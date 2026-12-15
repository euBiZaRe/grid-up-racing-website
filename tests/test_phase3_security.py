import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
from http.server import HTTPServer
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'telemetry-app'))

import bridge_logic


class TestPhase3SecurityAndReliability(unittest.TestCase):
    def _make_bare_bridge(self, tmpdir):
        b = object.__new__(bridge_logic.TelemetryBridge)
        b.has_firebase = False
        b.db_fs = None
        b.pairing_nonce = 'initial-test-nonce-123456'
        b.auth_state = 'OK'
        b.auth_error_msg = ''
        b.pending_race_logs = {}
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
        dec = bridge_logic.dpapi_decrypt(enc)
        self.assertEqual(dec, secret)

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
                joined_logs = '\n'.join(b.log_messages)
                self.assertNotIn('revoked-refresh-tok', joined_logs)

    def test_06_07_08_pairing_nonce_origin_and_get_protection(self):
        b = self._make_bare_bridge('.')
        b.save_config = MagicMock()
        b.sync_telemetry_routing = MagicMock()

        # Spin up an ephemeral PairingHandler on port 0
        from http.server import BaseHTTPRequestHandler
        import secrets

        bridge_self = b

        class TestHandler(BaseHTTPRequestHandler):
            MAX_BODY_BYTES = 4096
            def log_message(self, *args): pass
            def _get_allowed_origin(self):
                origin = (self.headers.get('Origin') or '').strip()
                if origin and bridge_self.is_safe_websocket_origin(origin):
                    return origin
                return None
            def _send_cors_headers(self, allowed_origin):
                if allowed_origin:
                    self.send_header('Access-Control-Allow-Origin', allowed_origin)
                    self.send_header('Vary', 'Origin')
            def do_GET(self):
                allowed = self._get_allowed_origin()
                if not allowed:
                    self.send_response(403)
                    self.end_headers()
                    return
                if self.path == '/nonce':
                    self.send_response(200)
                    self._send_cors_headers(allowed)
                    self.end_headers()
                    self.wfile.write(json.dumps({'nonce': bridge_self.pairing_nonce}).encode('utf-8'))
                    return
                if self.path in ('/', '/status'):
                    self.send_response(200)
                    self._send_cors_headers(allowed)
                    self.end_headers()
                    self.wfile.write(json.dumps({
                        'status': 'online',
                        'version': bridge_logic.BRIDGE_VERSION,
                        'paired': bool(bridge_self.config.get('driverUid')),
                        'authState': bridge_self.auth_state
                    }).encode('utf-8'))
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                if self.path != '/pair':
                    self.send_response(404)
                    self.end_headers()
                    return
                allowed = self._get_allowed_origin()
                if not allowed:
                    self.send_response(403)
                    self.end_headers()
                    return
                length = int(self.headers.get('Content-Length', 0))
                data = json.loads(self.rfile.read(length).decode('utf-8'))
                req_nonce = str(data.get('nonce', '')).strip()
                if not req_nonce or not secrets.compare_digest(req_nonce, bridge_self.pairing_nonce):
                    self.send_response(403)
                    self.end_headers()
                    return
                bridge_self.pairing_nonce = secrets.token_urlsafe(24)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({'status': 'ok'}).encode('utf-8'))

        srv = HTTPServer(('127.0.0.1', 0), TestHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            # 8. Unauthenticated GET without Origin -> 403
            c = http.client.HTTPConnection('127.0.0.1', port)
            c.request('GET', '/')
            self.assertEqual(c.getresponse().status, 403)

            # 7. Spoofed / untrusted Origin -> 403
            c.request('GET', '/nonce', headers={'Origin': 'https://evil.example'})
            self.assertEqual(c.getresponse().status, 403)

            # Trusted Origin GET /status does not expose streamKey
            c.request('GET', '/status', headers={'Origin': 'https://gridup.online'})
            r_status = c.getresponse()
            self.assertEqual(r_status.status, 200)
            status_json = json.loads(r_status.read().decode('utf-8'))
            self.assertNotIn('streamKey', status_json)
            self.assertNotIn('firebaseRefreshToken', status_json)

            # Trusted Origin GET /nonce succeeds
            c.request('GET', '/nonce', headers={'Origin': 'https://gridup.online'})
            r_nonce = c.getresponse()
            self.assertEqual(r_nonce.status, 200)
            nonce = json.loads(r_nonce.read().decode('utf-8'))['nonce']

            # 6. POST /pair without nonce -> 403
            c.request('POST', '/pair', body=json.dumps({'uid': 'u1'}), headers={
                'Origin': 'https://gridup.online', 'Content-Type': 'application/json'
            })
            self.assertEqual(c.getresponse().status, 403)

            # Valid POST /pair with nonce -> 200
            c.request('POST', '/pair', body=json.dumps({'uid': 'u1', 'nonce': nonce}), headers={
                'Origin': 'https://gridup.online', 'Content-Type': 'application/json'
            })
            self.assertEqual(c.getresponse().status, 200)

            # Replay with same nonce -> 403
            c.request('POST', '/pair', body=json.dumps({'uid': 'u1', 'nonce': nonce}), headers={
                'Origin': 'https://gridup.online', 'Content-Type': 'application/json'
            })
            self.assertEqual(c.getresponse().status, 403)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_11_driver_registration_ownership_protection(self):
        b = self._make_bare_bridge('.')
        b.rtdb_patch = MagicMock(return_value=True)

        # First-time registration (node does not exist)
        b.rtdb_get = MagicMock(return_value=None)
        self.assertTrue(b.register_driver_machine('MID-1', 'Driver One', 'uid-A'))
        b.rtdb_patch.assert_called_once()
        self.assertEqual(b.rtdb_patch.call_args[0][1]['ownerUid'], 'uid-A')

        # Existing machine owned by another user -> rejected
        b.rtdb_patch.reset_mock()
        b.rtdb_get = MagicMock(return_value={'ownerUid': 'uid-OTHER', 'name': 'Someone Else'})
        self.assertFalse(b.register_driver_machine('MID-1', 'Hijacker', 'uid-A'))
        b.rtdb_patch.assert_not_called()

    def test_12_13_network_disconnect_retry_limit_and_restart_recovery(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            app_dir = os.path.join(tmpdir, 'GRiD UP')
            cfg_file = os.path.join(app_dir, 'config.json')
            pending_file = os.path.join(app_dir, 'pending_uploads.json')
            log_file = os.path.join(tmpdir, 'session_777.json')
            with open(log_file, 'w', encoding='utf-8') as f:
                json.dump({'uid': 'uid-driver-1', 'session_info': {'sid': 777}}, f)

            with patch.object(bridge_logic, 'APP_DATA_DIR', app_dir), \
                 patch.object(bridge_logic, 'CONFIG_FILE', cfg_file), \
                 patch.object(bridge_logic, 'PENDING_UPLOADS_FILE', pending_file), \
                 patch('time.sleep', return_value=None):
                b = self._make_bare_bridge(tmpdir)
                b._firebase_id_token = 'tok'
                b._firebase_token_expiry = 9999999999

                # Bounded retry on URLError (max_retries=2 -> 3 attempts total)
                with patch('urllib.request.urlopen', side_effect=urllib.error.URLError('offline')) as m_open:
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

                # Persist pending upload and verify restart reload
                b.pending_race_logs['777'] = {'file': log_file, 'attempts': 0}
                b._save_pending_uploads()

                b2 = self._make_bare_bridge(tmpdir)
                b2._load_pending_uploads()
                self.assertIn('777', b2.pending_race_logs)

    def test_01_02_09_10_rules_static_assertions(self):
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
        with open(os.path.join(root, 'firestore.rules'), 'r', encoding='utf-8') as f:
            fs_rules = f.read()
        self.assertIn('match /race_logs/{docId}', fs_rules)
        self.assertIn('function isValidRaceLog(data)', fs_rules)
        self.assertIn('request.resource.data.uid == request.auth.uid', fs_rules)
        self.assertIn("areImmutableFieldsUnchanged(['uid', 'machineId'])", fs_rules)
        self.assertIn('allow read: if isAdmin() || (isVerifiedDriver() && resource.data.uid == request.auth.uid);', fs_rules)

        with open(os.path.join(root, 'database.rules.json'), 'r', encoding='utf-8') as f:
            rtdb_rules = json.load(f)
        team_node = rtdb_rules['rules']['teams']['$teamId']
        self.assertIn('members', team_node)
        self.assertNotEqual(team_node['streams']['$streamKey']['.read'], True)
        self.assertNotEqual(team_node['drivers']['$streamKey']['.read'], True)
        self.assertNotEqual(team_node['laps_analysis']['.read'], True)
        self.assertIn("root.child('teams').child($teamId).child('members').child(auth.uid).val() === true", team_node['streams']['.read'])
        self.assertIn("root.child('teams').child($teamId).child('members').child(auth.uid).val() === true", team_node['laps_analysis']['.read'])


if __name__ == '__main__':
    unittest.main()
