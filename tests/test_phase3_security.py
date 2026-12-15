import http.client
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'telemetry-app'))

import bridge_logic


class TestPhase3SecurityAndReliability(unittest.TestCase):
    def _make_bare_bridge(self, tmpdir):
        b = object.__new__(bridge_logic.TelemetryBridge)
        b.has_firebase = False
        b.db_fs = None
        b._pairing_lock = threading.Lock()
        b._approval_lock = threading.Lock()
        b._approval_in_progress = False
        b.pairing_nonce = 'initial-test-nonce-123456'
        b.pairing_pin = '123456'
        b.pairing_pin_expiry = time.time() + 120
        b.pairing_failed_attempts = 0
        b.pairing_cooldown_until = 0.0
        b.pairing_last_ui_notify_ts = 0.0
        b.pairing_nonce_req_window_start = 0.0
        b.pairing_nonce_req_count = 0
        b.auth_state = 'OK'
        b.auth_error_msg = ''
        b.pending_race_logs = {}
        b.uploaded_sessions = set()
        b.status_callback = MagicMock()
        b.log_messages = []
        b.log = lambda msg: b.log_messages.append(str(msg))
        b.config = {
            'teamId': 'solo',
            'driverName': 'Test Driver',
            'streamKey': 'stream-secret-xyz',
            'driverUid': 'uid-driver-1',
            'machineId': 'TEST-MACHINE-01',
        }
        b.is_safe_websocket_origin = lambda origin: origin in (
            'https://gridup.online',
            'https://www.gridup.online',
            'http://localhost:8000',
        )
        return b

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI test requires Windows')
    def test_03_dpapi_token_encryption_and_decryption(self):
        secret = 'AMf-vBx-super-secret-refresh-token-12345'
        enc = bridge_logic.dpapi_encrypt(secret)
        self.assertTrue(enc.startswith('dpapi:'))
        self.assertNotIn(secret, enc)
        self.assertEqual(bridge_logic.dpapi_decrypt(enc), secret)

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI test requires Windows')
    def test_04_legacy_config_migration_and_scrubbing(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            app_dir = os.path.join(tmpdir, 'LocalAppData', 'GRiD UP')
            cfg_file = os.path.join(app_dir, 'config.json')
            legacy_file = os.path.join(tmpdir, 'legacy_config.json')
            pending_file = os.path.join(app_dir, 'pending_uploads.json')

            with open(legacy_file, 'w', encoding='utf-8') as f:
                json.dump({
                    'teamId': 'team_red',
                    'driverName': 'Matty Roberts',
                    'streamKey': 'key-abc',
                    'driverUid': 'uid-1',
                    'firebaseRefreshToken': 'plaintext-refresh-999',
                    'firebaseApiKey': 'public-web-key',
                }, f)

            with patch.object(bridge_logic, 'APP_DATA_DIR', app_dir), \
                 patch.object(bridge_logic, 'CONFIG_FILE', cfg_file), \
                 patch.object(bridge_logic, 'LEGACY_CONFIG_FILE', legacy_file), \
                 patch.object(bridge_logic, 'PENDING_UPLOADS_FILE', pending_file):
                b = self._make_bare_bridge(tmpdir)
                b.load_config()

                self.assertEqual(b.config['teamId'], 'team_red')
                self.assertEqual(b.config['driverName'], 'Matty Roberts')
                self.assertEqual(b.config['firebaseRefreshToken'], 'plaintext-refresh-999')

                with open(cfg_file, 'r', encoding='utf-8') as f:
                    saved = json.load(f)
                self.assertTrue(saved['firebaseRefreshToken'].startswith('dpapi:'))
                self.assertNotIn('plaintext-refresh-999', json.dumps(saved))

                with open(legacy_file, 'r', encoding='utf-8') as f:
                    scrubbed = json.load(f)
                self.assertNotIn('firebaseRefreshToken', scrubbed)
                self.assertEqual(scrubbed['teamId'], 'team_red')

    def test_05_token_revocation_triggers_repair_without_losing_settings(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg_file = os.path.join(tmpdir, 'config.json')
            with patch.object(bridge_logic, 'CONFIG_FILE', cfg_file):
                b = self._make_bare_bridge(tmpdir)
                b.config['firebaseRefreshToken'] = 'revoked-refresh-tok'
                b.config['firebaseApiKey'] = 'api-key'

                err_body = io.BytesIO(json.dumps({'error': {'message': 'TOKEN_EXPIRED'}}).encode('utf-8'))
                http_err = urllib.error.HTTPError(
                    'https://securetoken.googleapis.com/v1/token',
                    400, 'Bad Request', {}, err_body
                )
                with patch('urllib.request.urlopen', side_effect=http_err):
                    tok = b.ensure_id_token()

                self.assertIsNone(tok)
                self.assertEqual(b.auth_state, 'REPAIR_REQUIRED')
                self.assertEqual(b.config['firebaseRefreshToken'], '')
                self.assertEqual(b.config['driverName'], 'Test Driver')
                self.assertEqual(b.config['teamId'], 'solo')
                b.status_callback.assert_called()
                self.assertNotIn('revoked-refresh-tok', '\n'.join(b.log_messages))

    def test_06_07_08_real_pairing_pin_coalescing_concurrency_and_timeout(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            b = self._make_bare_bridge(tmpdir)
            b.save_config = MagicMock()
            b.sync_telemetry_routing = MagicMock()
            b.retry_pending_uploads = MagicMock()

            captured_server = {}

            class CapturingHTTPServer:
                def __init__(self, addr, handler_cls):
                    from http.server import ThreadingHTTPServer
                    self._srv = ThreadingHTTPServer(('127.0.0.1', 0), handler_cls)
                    captured_server['srv'] = self._srv
                    captured_server['port'] = self._srv.server_address[1]
                def serve_forever(self):
                    self._srv.serve_forever()

            with patch.object(bridge_logic, 'ThreadingHTTPServer', CapturingHTTPServer):
                b.start_pairing_listener()
                for _ in range(50):
                    if 'port' in captured_server:
                        break
                    time.sleep(0.02)

            port = captured_server['port']
            try:
                c = http.client.HTTPConnection('127.0.0.1', port)

                # Unauthenticated GET without Origin -> 403
                c.request('GET', '/')
                self.assertEqual(c.getresponse().status, 403)

                # Untrusted Origin -> 403
                c.request('GET', '/nonce', headers={'Origin': 'https://evil.example'})
                self.assertEqual(c.getresponse().status, 403)

                # Repeated /nonce coalesces PIN & suppresses UI spam, then rate-limits >5 in 30s
                b.status_callback.reset_mock()
                nonces = []
                for i in range(6):
                    c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                    r = c.getresponse()
                    body = r.read().decode()
                    if i < 5:
                        self.assertEqual(r.status, 200)
                        nonces.append(json.loads(body)['nonce'])
                    else:
                        self.assertEqual(r.status, 429)
                self.assertEqual(len(set(nonces)), 1)
                self.assertEqual(b.status_callback.call_count, 1)

                # Reset /nonce window and test concurrent /pair attempts (only 1 succeeds)
                b.pairing_nonce_req_count = 0
                nonce_c = nonces[0]
                pin_c = b.pairing_pin
                statuses = []
                lock = threading.Lock()

                def send_pair():
                    hc = http.client.HTTPConnection('127.0.0.1', port)
                    hc.request('POST', '/pair', body=json.dumps({
                        'uid': 'uid-driver-1', 'nonce': nonce_c, 'pin': pin_c,
                        'idToken': 'stub-tok', 'apiKey': 'stub-key'
                    }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                    st = hc.getresponse().status
                    hc.close()
                    with lock:
                        statuses.append(st)

                b.verify_pairing_credentials = MagicMock(return_value={'sub': 'uid-driver-1'})
                t1 = threading.Thread(target=send_pair)
                t2 = threading.Thread(target=send_pair)
                t1.start(); t2.start(); t1.join(); t2.join()
                self.assertEqual(sorted(statuses), [200, 403])

                # Brute-force 3 wrong PINs -> 429 cooldown
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                nonce_bf = json.loads(c.getresponse().read().decode())['nonce']
                for attempt in range(3):
                    c.request('POST', '/pair', body=json.dumps({
                        'uid': 'attacker', 'nonce': nonce_bf, 'pin': f'00000{attempt}',
                        'idToken': 'stub-tok', 'apiKey': 'stub-key'
                    }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                    resp = c.getresponse()
                    resp.read()
                    self.assertEqual(resp.status, 429 if attempt == 2 else 403)

                # Approval timeout -> returns False without blocking or overwriting
                b.pairing_cooldown_until = 0.0
                b.pairing_failed_attempts = 0
                b.pairing_nonce_req_count = 0
                with patch.object(b, '_prompt_account_replacement_dialog', side_effect=lambda *a: time.sleep(0.25) or True):
                    self.assertFalse(b.confirm_account_replacement('uid-driver-1', 'Old', 'uid-NEW', 'New', timeout=0.05))
                self.assertEqual(b.config['driverUid'], 'uid-driver-1')

                # Declined replacement preserves existing credentials
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                nonce_dec = json.loads(c.getresponse().read().decode())['nonce']
                pin_dec = b.pairing_pin
                b.confirm_account_replacement_status = MagicMock(return_value='declined')
                b.config['firebaseRefreshToken'] = 'existing-refresh'
                c.request('POST', '/pair', body=json.dumps({
                    'uid': 'uid-NEW', 'driverName': 'New', 'nonce': nonce_dec, 'pin': pin_dec,
                    'refreshToken': 'new-ref', 'idToken': 'stub-tok', 'apiKey': 'stub-key'
                }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                self.assertEqual(c.getresponse().status, 403)
                self.assertEqual(b.config['driverUid'], 'uid-driver-1')
                self.assertEqual(b.config['firebaseRefreshToken'], 'existing-refresh')

                # Approved replacement -> 200
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                nonce_ok = json.loads(c.getresponse().read().decode())['nonce']
                pin_ok = b.pairing_pin
                b.confirm_account_replacement_status = MagicMock(return_value='approved')
                c.request('POST', '/pair', body=json.dumps({
                    'uid': 'uid-NEW', 'driverName': 'New', 'nonce': nonce_ok, 'pin': pin_ok,
                    'refreshToken': 'new-ref', 'idToken': 'stub-tok', 'apiKey': 'stub-key'
                }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                self.assertEqual(c.getresponse().status, 200)
                self.assertEqual(b.config['driverUid'], 'uid-NEW')
                self.assertNotIn(pin_c, '\n'.join(b.log_messages))
                self.assertNotIn(pin_dec, '\n'.join(b.log_messages))
                self.assertNotIn(pin_ok, '\n'.join(b.log_messages))
            finally:
                captured_server['srv'].shutdown()
                captured_server['srv'].server_close()

    def test_11_driver_registration_ownership_protection(self):
        b = self._make_bare_bridge('.')
        b.rtdb_patch = MagicMock(return_value=True)

        b.rtdb_get = MagicMock(return_value=None)
        self.assertTrue(b.register_driver_machine('MID-1', 'Driver One', 'uid-A'))
        self.assertEqual(b.rtdb_patch.call_args[0][1]['ownerUid'], 'uid-A')

        b.rtdb_patch.reset_mock()
        b.rtdb_get = MagicMock(return_value={'ownerUid': 'uid-OTHER', 'name': 'Someone Else'})
        self.assertFalse(b.register_driver_machine('MID-1', 'Hijacker', 'uid-A'))
        b.rtdb_patch.assert_not_called()

    def test_12_13_unconditional_recovery_legacy_migration_and_readonly_basedir(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            ro_base = os.path.join(tmpdir, 'ProgramFiles_ReadOnly')
            legacy_logs = os.path.join(ro_base, 'race_logs')
            app_dir = os.path.join(tmpdir, 'LocalAppData', 'GRiD UP')
            race_logs_dir = os.path.join(app_dir, 'race_logs')
            os.makedirs(legacy_logs, exist_ok=True)
            os.makedirs(race_logs_dir, exist_ok=True)

            cfg_file = os.path.join(app_dir, 'config.json')
            pending_file = os.path.join(app_dir, 'pending_uploads.json')
            uploaded_file = os.path.join(app_dir, 'uploaded_sessions.json')

            # Legacy file to migrate (601), existing collision file (602) must NOT be overwritten
            with open(os.path.join(legacy_logs, 'session_601.json'), 'w', encoding='utf-8') as f:
                json.dump({'uid': 'u1', 'session_info': {'sid': 601}, 'laps': [{'lap_num': 1}]}, f)
            with open(os.path.join(legacy_logs, 'session_602.json'), 'w', encoding='utf-8') as f:
                json.dump({'uid': 'old', 'session_info': {'sid': 602}, 'laps': [{'lap_num': 1}]}, f)
            with open(os.path.join(race_logs_dir, 'session_602.json'), 'w', encoding='utf-8') as f:
                json.dump({'uid': 'new-kept', 'session_info': {'sid': 602}, 'laps': [{'lap_num': 2}]}, f)

            # Session 603 saved right before crash while pending_uploads.json ALREADY exists with 602 metadata
            with open(os.path.join(race_logs_dir, 'session_603.json'), 'w', encoding='utf-8') as f:
                json.dump({'uid': 'u1', 'session_info': {'sid': 603}, 'laps': [{'lap_num': 1}]}, f)
            # Session 600 already uploaded -> must NOT be re-queued
            with open(os.path.join(race_logs_dir, 'session_600.json'), 'w', encoding='utf-8') as f:
                json.dump({'uid': 'u1', 'session_info': {'sid': 600}, 'laps': [{'lap_num': 1}]}, f)

            with open(pending_file, 'w', encoding='utf-8') as f:
                json.dump({'602': {'file': os.path.join(race_logs_dir, 'session_602.json'), 'attempts': 4, 'status': 'pending', 'next_retry_ts': 999}}, f)
            with open(uploaded_file, 'w', encoding='utf-8') as f:
                json.dump(['600'], f)

            with patch.object(bridge_logic, 'BASE_DIR', ro_base), \
                 patch.object(bridge_logic, 'APP_DATA_DIR', app_dir), \
                 patch.object(bridge_logic, 'RACE_LOGS_DIR', race_logs_dir), \
                 patch.object(bridge_logic, 'LEGACY_RACE_LOGS_DIR', legacy_logs), \
                 patch.object(bridge_logic, 'CONFIG_FILE', cfg_file), \
                 patch.object(bridge_logic, 'PENDING_UPLOADS_FILE', pending_file), \
                 patch.object(bridge_logic, 'UPLOADED_SESSIONS_FILE', uploaded_file):
                b = self._make_bare_bridge(tmpdir)
                b._load_uploaded_sessions()
                b._load_pending_uploads()

                # Legacy 601 migrated; 602 destination preserved; 603 unconditionally recovered; 600 skipped
                self.assertTrue(os.path.exists(os.path.join(race_logs_dir, 'session_601.json')))
                with open(os.path.join(race_logs_dir, 'session_602.json'), 'r', encoding='utf-8') as f:
                    self.assertEqual(json.load(f)['uid'], 'new-kept')
                self.assertIn('601', b.pending_race_logs)
                self.assertIn('603', b.pending_race_logs)
                self.assertNotIn('600', b.pending_race_logs)
                # Existing queue metadata for 602 preserved
                self.assertEqual(b.pending_race_logs['602']['attempts'], 4)
                # Running recovery again does not duplicate
                self.assertEqual(b.recover_pending_race_logs_from_disk(), 0)

                # Simulate save_race_log when BASE_DIR is unwritable -> writes to RACE_LOGS_DIR cleanly
                b.race_log = {'uid': 'u1', 'session_info': {'sid': 604}, 'laps': [{'lap_num': 1, 'lap_time': 90.0, 'fuel_used': 2.0}]}
                b.current_stint_laps = []
                b.has_cloud_auth = lambda: False
                b.save_race_log()
                self.assertTrue(os.path.exists(os.path.join(race_logs_dir, 'session_604.json')))
                self.assertIn('604', b.pending_race_logs)



class TestPhase371PairingUXAndCompatibility(unittest.TestCase):
    def _make_bridge(self):
        b = object.__new__(bridge_logic.TelemetryBridge)
        b.has_firebase = False
        b.db_fs = None
        b._pairing_lock = threading.Lock()
        b._approval_lock = threading.Lock()
        b._approval_in_progress = False
        b.pairing_nonce = 'n1'
        b.pairing_pin = '123456'
        b.pairing_pin_expiry = time.time() + 120
        b.pairing_failed_attempts = 0
        b.pairing_cooldown_until = 0.0
        b.pairing_last_ui_notify_ts = 0.0
        b.pairing_nonce_req_window_start = 0.0
        b.pairing_nonce_req_count = 0
        b.auth_state = 'OK'
        b.auth_error_msg = ''
        b.pending_race_logs = {}
        b.uploaded_sessions = set()
        b.status_callback = MagicMock()
        b.log_messages = []
        b.log = lambda msg: b.log_messages.append(str(msg))
        b.sync_telemetry_routing = MagicMock()
        b.retry_pending_uploads = MagicMock()
        b.config = {
            'teamId': 'team_red',
            'driverName': 'Existing Driver',
            'streamKey': 'existing-stream',
            'driverUid': 'uid-existing',
            'machineId': 'TEST-MID-01',
            'firebaseRefreshToken': 'existing-refresh-tok',
            'firebaseApiKey': 'api-key-1',
        }
        b.is_safe_websocket_origin = lambda o: o == 'https://gridup.online'
        return b

    @unittest.skipUnless(os.name == 'nt', 'Windows DPAPI test requires Windows')
    def test_existing_paired_user_retains_credentials_across_restart(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            app_dir = os.path.join(tmpdir, 'GRiD UP')
            cfg_file = os.path.join(app_dir, 'config.json')
            legacy_file = os.path.join(tmpdir, 'none.json')
            with patch.object(bridge_logic, 'APP_DATA_DIR', app_dir),                  patch.object(bridge_logic, 'CONFIG_FILE', cfg_file),                  patch.object(bridge_logic, 'LEGACY_CONFIG_FILE', legacy_file):
                b1 = self._make_bridge()
                b1.save_config()

                b2 = self._make_bridge()
                b2.config = {'teamId': 'solo', 'driverName': 'GRiD UP Driver', 'streamKey': '', 'driverUid': ''}
                b2.load_config()
                self.assertEqual(b2.config['driverUid'], 'uid-existing')
                self.assertEqual(b2.config['firebaseRefreshToken'], 'existing-refresh-tok')
                self.assertEqual(b2.config['driverName'], 'Existing Driver')

    def test_distinct_error_codes_and_credential_preservation(self):
        b = self._make_bridge()
        b.save_config = MagicMock()
        captured = {}

        class CapturingServer:
            def __init__(self, addr, handler_cls):
                from http.server import ThreadingHTTPServer
                self._srv = ThreadingHTTPServer(('127.0.0.1', 0), handler_cls)
                captured['srv'] = self._srv
                captured['port'] = self._srv.server_address[1]
            def serve_forever(self):
                self._srv.serve_forever()

        with patch.object(bridge_logic, 'ThreadingHTTPServer', CapturingServer):
            b.start_pairing_listener()
            for _ in range(50):
                if 'port' in captured:
                    break
                time.sleep(0.02)

        port = captured['port']
        b.verify_pairing_credentials = MagicMock(return_value={'sub': 'uid-new'})
        try:
            c = http.client.HTTPConnection('127.0.0.1', port)

            # Wrong PIN -> 403 INVALID_PIN, credentials untouched
            c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
            nonce = json.loads(c.getresponse().read().decode())['nonce']
            c.request('POST', '/pair', body=json.dumps({
                'uid': 'uid-new', 'nonce': nonce, 'pin': '000000', 'idToken': 'stub-tok', 'apiKey': 'stub-key'
            }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
            r = c.getresponse()
            self.assertEqual(r.status, 403)
            self.assertEqual(json.loads(r.read().decode())['code'], 'INVALID_PIN')
            self.assertEqual(b.config['driverUid'], 'uid-existing')

            # Expired PIN -> 403 PIN_EXPIRED, credentials untouched
            b.pairing_failed_attempts = 0
            b.pairing_pin_expiry = time.time() - 5
            c.request('POST', '/pair', body=json.dumps({
                'uid': 'uid-new', 'nonce': nonce, 'pin': b.pairing_pin, 'idToken': 'stub-tok', 'apiKey': 'stub-key'
            }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
            r = c.getresponse()
            self.assertEqual(r.status, 403)
            self.assertEqual(json.loads(r.read().decode())['code'], 'PIN_EXPIRED')
            self.assertEqual(b.config['driverUid'], 'uid-existing')

            # Timed-out replacement -> 408 REPLACEMENT_TIMEOUT, credentials untouched
            b.pairing_nonce_req_count = 0
            c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
            nonce2 = json.loads(c.getresponse().read().decode())['nonce']
            pin2 = b.pairing_pin
            b.confirm_account_replacement_status = MagicMock(return_value='timeout')
            c.request('POST', '/pair', body=json.dumps({
                'uid': 'uid-new', 'nonce': nonce2, 'pin': pin2, 'refreshToken': 'new-tok',
                'idToken': 'stub-tok', 'apiKey': 'stub-key'
            }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
            r = c.getresponse()
            self.assertEqual(r.status, 408)
            self.assertEqual(json.loads(r.read().decode())['code'], 'REPLACEMENT_TIMEOUT')
            self.assertEqual(b.config['driverUid'], 'uid-existing')
            self.assertEqual(b.config['firebaseRefreshToken'], 'existing-refresh-tok')

            # Declined replacement -> 403 REPLACEMENT_DECLINED, credentials untouched
            c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
            nonce3 = json.loads(c.getresponse().read().decode())['nonce']
            pin3 = b.pairing_pin
            b.confirm_account_replacement_status = MagicMock(return_value='declined')
            c.request('POST', '/pair', body=json.dumps({
                'uid': 'uid-new', 'nonce': nonce3, 'pin': pin3, 'refreshToken': 'new-tok',
                'idToken': 'stub-tok', 'apiKey': 'stub-key'
            }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
            r = c.getresponse()
            self.assertEqual(r.status, 403)
            self.assertEqual(json.loads(r.read().decode())['code'], 'REPLACEMENT_DECLINED')
            self.assertEqual(b.config['driverUid'], 'uid-existing')
        finally:
            captured['srv'].shutdown()
            captured['srv'].server_close()

    def test_profile_html_timeout_and_error_mapping(self):
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
        with open(os.path.join(root, 'profile.html'), 'r', encoding='utf-8') as f:
            html = f.read()
        self.assertIn('55000', html)
        for code in ['COOLDOWN_ACTIVE', 'REPLACEMENT_TIMEOUT', 'APPROVAL_IN_PROGRESS', 'PIN_EXPIRED', 'INVALID_PIN', 'INVALID_NONCE', 'REPLACEMENT_DECLINED']:
            self.assertIn(code, html)


class TestPhase381StagingIsolation(unittest.TestCase):
    def test_staging_requires_explicit_config_and_rejects_production(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            # Missing staging config -> fail closed
            with self.assertRaises(RuntimeError):
                bridge_logic.resolve_firebase_environment(staging_mode=True, base_dir=tmpdir, environ={})

            # Production projectId rejected in staging mode
            with self.assertRaises(RuntimeError):
                bridge_logic.resolve_firebase_environment(
                    staging_mode=True,
                    base_dir=tmpdir,
                    environ={
                        'GRIDUP_STAGING_PROJECT_ID': 'grid-up',
                        'GRIDUP_STAGING_RTDB_URL': 'https://gridup-staging-default-rtdb.europe-west1.firebasedatabase.app',
                    },
                )

            # Production RTDB URL rejected in staging mode
            with self.assertRaises(RuntimeError):
                bridge_logic.resolve_firebase_environment(
                    staging_mode=True,
                    base_dir=tmpdir,
                    environ={
                        'GRIDUP_STAGING_PROJECT_ID': 'gridup-staging',
                        'GRIDUP_STAGING_RTDB_URL': bridge_logic.PROD_RTDB_URL,
                    },
                )

            # Valid staging_config.json works and isolates AppData dir
            with open(os.path.join(tmpdir, 'staging_config.json'), 'w', encoding='utf-8') as f:
                json.dump({
                    'projectId': 'gridup-staging',
                    'rtdbUrl': 'https://gridup-staging-default-rtdb.europe-west1.firebasedatabase.app',
                    'storageBucket': 'gridup-staging.firebasestorage.app',
                }, f)

            env_cfg = bridge_logic.resolve_firebase_environment(staging_mode=True, base_dir=tmpdir, environ={})
            self.assertEqual(env_cfg['mode'], 'staging')
            self.assertEqual(env_cfg['project_id'], 'gridup-staging')
            self.assertEqual(env_cfg['app_data_dir_name'], 'GRiD UP Staging')

    def test_staging_bridge_endpoints_reject_prod_storage(self):
        b = object.__new__(bridge_logic.TelemetryBridge)
        b.has_firebase = False
        b.db_fs = None
        b.is_staging_build = True
        b.firebase_project_id = 'gridup-staging'
        b.rtdb_base_url = 'https://gridup-staging-default-rtdb.europe-west1.firebasedatabase.app'
        b.storage_buckets = ('gridup-staging.firebasestorage.app',)
        b._firebase_id_token = 'tok-staging'
        b._firebase_token_expiry = 9999999999
        b.config = {}

        rtdb_url = b._rtdb_url('teams/solo/streams/s1')
        self.assertTrue(rtdb_url.startswith('https://gridup-staging-default-rtdb.europe-west1.firebasedatabase.app/'))
        self.assertNotIn('grid-up-racedash', rtdb_url)

        # Production Firebase Storage URL must be rejected by staging build
        self.assertFalse(b.is_safe_download_url('https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/x.sto'))

        # Staging Firestore URL used on REST write
        captured_urls = []
        def fake_retry(url_builder, **kwargs):
            captured_urls.append(url_builder('tok-staging'))
            return True, 200, b'{}'
        b._http_request_with_retry = fake_retry
        ok, st = b.firestore_set_document_detailed('race_logs', '101', {'uid': 'u1'})
        self.assertTrue(ok)
        self.assertIn('/projects/gridup-staging/', captured_urls[0])
        self.assertNotIn('/projects/grid-up/', captured_urls[0])

if __name__ == '__main__':
    unittest.main()
