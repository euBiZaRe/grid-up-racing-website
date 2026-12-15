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
        b.pairing_nonce = 'initial-test-nonce-123456'
        b.pairing_pin = '123456'
        b.pairing_pin_expiry = time.time() + 120
        b.pairing_failed_attempts = 0
        b.pairing_cooldown_until = 0.0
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

    def test_06_07_08_real_pairing_pin_expiry_ratelimit_and_replacement(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            b = self._make_bare_bridge(tmpdir)
            b.save_config = MagicMock()
            b.sync_telemetry_routing = MagicMock()
            b.retry_pending_uploads = MagicMock()

            # Capture the actual PairingHandler created inside start_pairing_listener
            captured_server = {}

            class CapturingHTTPServer:
                def __init__(self, addr, handler_cls):
                    from http.server import HTTPServer
                    self._srv = HTTPServer(('127.0.0.1', 0), handler_cls)
                    captured_server['srv'] = self._srv
                    captured_server['port'] = self._srv.server_address[1]
                def serve_forever(self):
                    self._srv.serve_forever()

            with patch.object(bridge_logic, 'HTTPServer', CapturingHTTPServer):
                b.start_pairing_listener()
                for _ in range(50):
                    if 'port' in captured_server:
                        break
                    time.sleep(0.02)

            port = captured_server['port']
            try:
                c = http.client.HTTPConnection('127.0.0.1', port)

                # 1. Unauthenticated GET without Origin -> 403
                c.request('GET', '/')
                self.assertEqual(c.getresponse().status, 403)

                # 2. Spoofed/untrusted Origin -> 403
                c.request('GET', '/nonce', headers={'Origin': 'https://evil.example'})
                self.assertEqual(c.getresponse().status, 403)

                # 3. Trusted Origin GET /status does not leak streamKey or PIN
                c.request('GET', '/status', headers={'Origin': 'https://gridup.online'})
                r_st = c.getresponse()
                self.assertEqual(r_st.status, 200)
                st_json = json.loads(r_st.read().decode())
                self.assertNotIn('streamKey', st_json)
                self.assertNotIn('pin', st_json)

                # 4. Trusted Origin GET /nonce issues nonce and notifies UI with PIN (never logged)
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                r_n = c.getresponse()
                self.assertEqual(r_n.status, 200)
                nonce = json.loads(r_n.read().decode())['nonce']
                pin = b.pairing_pin
                self.assertEqual(len(pin), 6)
                self.assertNotIn(pin, '\n'.join(b.log_messages))

                # 5. Simulated local process spoofs Origin and brute-forces wrong PINs -> locked out at 3rd attempt (429)
                for attempt in range(3):
                    c.request('POST', '/pair', body=json.dumps({
                        'uid': 'attacker', 'nonce': nonce, 'pin': f'00000{attempt}'
                    }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                    resp = c.getresponse()
                    resp.read()
                    expected_code = 429 if attempt == 2 else 403
                    self.assertEqual(resp.status, expected_code)

                # Cooldown blocks subsequent /nonce and /pair
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                self.assertEqual(c.getresponse().status, 429)

                # 6. Clear cooldown and test PIN expiry (2-min TTL)
                b.pairing_cooldown_until = 0.0
                b.pairing_failed_attempts = 0
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                nonce2 = json.loads(c.getresponse().read().decode())['nonce']
                pin2 = b.pairing_pin
                b.pairing_pin_expiry = time.time() - 1
                c.request('POST', '/pair', body=json.dumps({
                    'uid': 'uid-driver-1', 'nonce': nonce2, 'pin': pin2
                }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                self.assertEqual(c.getresponse().status, 403)

                # 7. Account replacement protection: declined -> 403 and preserves existing uid
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                nonce3 = json.loads(c.getresponse().read().decode())['nonce']
                pin3 = b.pairing_pin
                b.confirm_account_replacement = MagicMock(return_value=False)
                b.config['firebaseRefreshToken'] = 'existing-refresh'
                c.request('POST', '/pair', body=json.dumps({
                    'uid': 'uid-NEW-USER', 'driverName': 'New', 'nonce': nonce3, 'pin': pin3, 'refreshToken': 'new-ref'
                }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                self.assertEqual(c.getresponse().status, 403)
                b.confirm_account_replacement.assert_called_once()
                self.assertEqual(b.config['driverUid'], 'uid-driver-1')
                self.assertEqual(b.config['firebaseRefreshToken'], 'existing-refresh')

                # 8. Approved account replacement -> 200, single-use replay -> 403
                c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
                nonce4 = json.loads(c.getresponse().read().decode())['nonce']
                pin4 = b.pairing_pin
                b.confirm_account_replacement = MagicMock(return_value=True)
                c.request('POST', '/pair', body=json.dumps({
                    'uid': 'uid-NEW-USER', 'driverName': 'New', 'nonce': nonce4, 'pin': pin4, 'refreshToken': 'new-ref'
                }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                self.assertEqual(c.getresponse().status, 200)
                self.assertEqual(b.config['driverUid'], 'uid-NEW-USER')

                # Replay same nonce4+pin4 -> 403
                c.request('POST', '/pair', body=json.dumps({
                    'uid': 'uid-NEW-USER', 'nonce': nonce4, 'pin': pin4
                }), headers={'Origin': 'https://gridup.online', 'Content-Type': 'application/json'})
                self.assertEqual(c.getresponse().status, 403)
                self.assertNotIn(pin2, '\n'.join(b.log_messages))
                self.assertNotIn(pin3, '\n'.join(b.log_messages))
                self.assertNotIn(pin4, '\n'.join(b.log_messages))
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

    def test_12_13_disk_recovery_corrupt_queue_and_403_manual_retry(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            app_dir = os.path.join(tmpdir, 'AppData')
            logs_dir = os.path.join(tmpdir, 'race_logs')
            os.makedirs(logs_dir, exist_ok=True)
            cfg_file = os.path.join(app_dir, 'config.json')
            pending_file = os.path.join(app_dir, 'pending_uploads.json')
            uploaded_file = os.path.join(app_dir, 'uploaded_sessions.json')

            # Create 2 valid session files + 1 already uploaded + 1 unreadable corrupt file
            s_valid = os.path.join(logs_dir, 'session_501.json')
            with open(s_valid, 'w', encoding='utf-8') as f:
                json.dump({'uid': 'u1', 'session_info': {'sid': 501}, 'laps': [{'lap_num': 1}]}, f)
            s_done = os.path.join(logs_dir, 'session_500.json')
            with open(s_done, 'w', encoding='utf-8') as f:
                json.dump({'uid': 'u1', 'session_info': {'sid': 500}, 'laps': [{'lap_num': 1}]}, f)
            s_corrupt = os.path.join(logs_dir, 'session_bad.json')
            with open(s_corrupt, 'w', encoding='utf-8') as f:
                f.write('{broken json')

            # Write corrupt pending_uploads.json and pre-mark 500 as uploaded
            os.makedirs(app_dir, exist_ok=True)
            with open(pending_file, 'w', encoding='utf-8') as f:
                f.write('{corrupt queue')
            with open(uploaded_file, 'w', encoding='utf-8') as f:
                json.dump(['500'], f)

            with patch.object(bridge_logic, 'BASE_DIR', tmpdir), \
                 patch.object(bridge_logic, 'APP_DATA_DIR', app_dir), \
                 patch.object(bridge_logic, 'CONFIG_FILE', cfg_file), \
                 patch.object(bridge_logic, 'PENDING_UPLOADS_FILE', pending_file), \
                 patch.object(bridge_logic, 'UPLOADED_SESSIONS_FILE', uploaded_file):
                b = self._make_bare_bridge(tmpdir)
                b._load_uploaded_sessions()
                b._load_pending_uploads()

                # Corrupt queue backed up; 501 recovered; 500 skipped; corrupt file preserved
                self.assertTrue(os.path.exists(pending_file + '.corrupt'))
                self.assertTrue(os.path.exists(s_corrupt))
                self.assertIn('501', b.pending_race_logs)
                self.assertNotIn('500', b.pending_race_logs)

                # Simulate 403 -> requires_action, then manual retry -> pending
                b.pending_race_logs['501']['status'] = 'requires_action'
                b.pending_race_logs['501']['last_status'] = 403
                b._save_pending_uploads()
                b.retry_pending_uploads(include_action_required=True)
                self.assertEqual(b.pending_race_logs['501']['status'], 'pending')

                # Bounded retry on URLError
                b._firebase_id_token = 'tok'
                b._firebase_token_expiry = 9999999999
                with patch('time.sleep', return_value=None), \
                     patch('urllib.request.urlopen', side_effect=urllib.error.URLError('offline')) as m_open:
                    ok, status, _ = b._http_request_with_retry(
                        lambda _t: 'https://example.com/test?auth=secret-tok',
                        method='PATCH',
                        max_retries=2,
                        use_bearer=True
                    )
                self.assertFalse(ok)
                self.assertEqual(status, 0)
                self.assertEqual(m_open.call_count, 3)
                self.assertNotIn('secret-tok', '\n'.join(b.log_messages))


if __name__ == '__main__':
    unittest.main()
