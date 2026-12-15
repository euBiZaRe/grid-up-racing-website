import datetime
import http.client
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import MagicMock, patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
import jwt as pyjwt

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402


def _make_rsa_cert_and_key():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "securetoken.system.gserviceaccount.com")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    cert_pem = cert.public_bytes(serialization.Encoding.PEM).decode("ascii")
    return key, cert_pem


def _sign_firebase_jwt(key, kid, project_id, sub, exp_offset=3600, iss_override=None):
    now = int(time.time())
    payload = {
        "iss": iss_override or f"https://securetoken.google.com/{project_id}",
        "aud": project_id,
        "auth_time": now - 10,
        "user_id": sub,
        "sub": sub,
        "iat": now - 10,
        "exp": now + exp_offset,
        "firebase": {"sign_in_provider": "password"},
    }
    return pyjwt.encode(payload, key, algorithm="RS256", headers={"kid": kid})


class TestPhase383StagingIsolation(unittest.TestCase):
    def test_immutable_build_identity_ignores_filename_env_cli_and_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Staging build_environment remains staging even if exe looks like production
            staging_mod = types.SimpleNamespace(BUILD_MODE="staging")
            with patch.object(bridge_logic, "_build_environment", staging_mod), \
                 patch.object(bridge_logic.sys, "executable", r"C:\Apps\GridUpTelemetryRecorder.exe"), \
                 patch.object(bridge_logic.sys, "argv", ["GridUpTelemetryRecorder.exe"]), \
                 patch.dict(os.environ, {"GRIDUP_TEST_BUILD": "0"}, clear=False):
                self.assertTrue(bridge_logic.is_staging_runtime())

            # Production build_environment remains production even with _TEST filename, --staging, env var, and staging_config.json
            with open(os.path.join(tmp, "staging_config.json"), "w", encoding="utf-8") as f:
                json.dump({"projectId": "gridup-staging", "rtdbUrl": "https://gridup-staging-default-rtdb.firebasedatabase.app"}, f)
            prod_mod = types.SimpleNamespace(BUILD_MODE="production")
            with patch.object(bridge_logic, "_build_environment", prod_mod), \
                 patch.object(bridge_logic, "BASE_DIR", tmp), \
                 patch.object(bridge_logic.sys, "executable", r"C:\Apps\GridUpTelemetryRecorder_TEST_STAGING.exe"), \
                 patch.object(bridge_logic.sys, "argv", ["GridUpTelemetryRecorder_TEST.exe", "--staging"]), \
                 patch.dict(os.environ, {"GRIDUP_TEST_BUILD": "1"}, clear=False):
                self.assertFalse(bridge_logic.is_staging_runtime())
                env = bridge_logic.resolve_firebase_environment(base_dir=tmp)
                self.assertEqual(env["mode"], "production")
                self.assertEqual(env["project_id"], bridge_logic.PROD_PROJECT_ID)

            # Missing or invalid build identity fails closed
            with patch.object(bridge_logic, "_build_environment", None):
                with self.assertRaises(RuntimeError):
                    bridge_logic.get_build_mode()
            with patch.object(bridge_logic, "_build_environment", types.SimpleNamespace(BUILD_MODE="invalid")):
                with self.assertRaises(RuntimeError):
                    bridge_logic.get_build_mode()

    def test_staging_config_validation_rejects_malformed_external_and_mismatched(self):
        invalid_envs = [
            {"GRIDUP_STAGING_PROJECT_ID": "grid-up", "GRIDUP_STAGING_RTDB_URL": "https://grid-up-default-rtdb.firebasedatabase.app"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging/../prod", "GRIDUP_STAGING_RTDB_URL": "https://gridup-staging-default-rtdb.firebasedatabase.app"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "http://gridup-staging-default-rtdb.firebasedatabase.app"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "https://evil.example.com/steal"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "https://user:pass@gridup-staging-default-rtdb.firebasedatabase.app"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "https://gridup-staging-default-rtdb.firebasedatabase.app?auth=1"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "https://other-project-default-rtdb.firebasedatabase.app"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "https://gridup-staging-default-rtdb.firebasedatabase.app", "GRIDUP_STAGING_STORAGE_BUCKET": "grid-up.firebasestorage.app"},
            {"GRIDUP_STAGING_PROJECT_ID": "gridup-staging", "GRIDUP_STAGING_RTDB_URL": "https://gridup-staging-default-rtdb.firebasedatabase.app", "GRIDUP_STAGING_STORAGE_BUCKET": "other-bucket.firebasestorage.app"},
        ]
        for env in invalid_envs:
            with self.assertRaises(RuntimeError, msg=f"Should reject {env}"):
                bridge_logic.resolve_firebase_environment(staging_mode=True, base_dir=r"C:\nonexistent", environ=env)

        # Valid regional RTDB and valid US firebaseio.com RTDB succeed
        ok_regional = bridge_logic.resolve_firebase_environment(
            staging_mode=True,
            base_dir=r"C:\nonexistent",
            environ={
                "GRIDUP_STAGING_PROJECT_ID": "grid-up-staging",
                "GRIDUP_STAGING_RTDB_URL": "https://grid-up-staging-default-rtdb.europe-west1.firebasedatabase.app/",
                "GRIDUP_STAGING_STORAGE_BUCKET": "grid-up-staging.firebasestorage.app",
            },
        )
        self.assertEqual(ok_regional["rtdb_url"], "https://grid-up-staging-default-rtdb.europe-west1.firebasedatabase.app")
        self.assertEqual(ok_regional["storage_buckets"], ("grid-up-staging.firebasestorage.app",))

    def test_init_firebase_uses_staging_rtdb_url_not_global_prod(self):
        b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
        b.status_callback = None
        b.is_staging_build = True
        b.firebase_project_id = "gridup-staging"
        b.rtdb_base_url = "https://gridup-staging-default-rtdb.europe-west1.firebasedatabase.app"
        b.fb_env = {"rtdb_url": b.rtdb_base_url}
        b.log = MagicMock()

        fake_sa = json.dumps({"type": "service_account", "project_id": "gridup-staging"})
        with patch.dict(os.environ, {"FIREBASE_SERVICE_ACCOUNT": fake_sa}, clear=False), \
             patch.object(bridge_logic.firebase_admin, "_apps", {}), \
             patch.object(bridge_logic.credentials, "Certificate", return_value="CERT"), \
             patch.object(bridge_logic.firebase_admin, "initialize_app") as mock_init, \
             patch.object(bridge_logic.firestore, "client", return_value="FS"):
            b.init_firebase()
            mock_init.assert_called_once_with("CERT", {"databaseURL": b.rtdb_base_url})
            self.assertNotEqual(mock_init.call_args[0][1]["databaseURL"], bridge_logic.PROD_RTDB_URL)

    def test_cryptographic_jwt_verification_and_pair_rejection_preserves_config(self):
        from google.oauth2 import id_token as google_id_token
        key, cert_pem = _make_rsa_cert_and_key()
        other_key, _ = _make_rsa_cert_and_key()
        kid = "test-kid-1"

        b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
        b.is_staging_build = True
        b.firebase_project_id = "gridup-staging"
        b.rtdb_base_url = "https://gridup-staging-default-rtdb.firebasedatabase.app"

        def verify_with_test_certs(tok, proj):
            return google_id_token.verify_firebase_token(
                tok,
                MagicMock(),
                audience=proj,
            )

        with patch("google.oauth2.id_token._fetch_certs", return_value={kid: cert_pem}):
            # 1. Valid staging token + matching API key -> accepted
            valid_tok = _sign_firebase_jwt(key, kid, "gridup-staging", "uid-stage-1")
            claims = b.verify_pairing_credentials(
                valid_tok,
                "AIzaStagingKey",
                "uid-stage-1",
                token_verifier=verify_with_test_certs,
                api_key_verifier=lambda api_key, tok, sub: api_key == "AIzaStagingKey" and sub == "uid-stage-1",
            )
            self.assertEqual(claims["sub"], "uid-stage-1")

            # 2. Valid production token (aud/iss = grid-up) -> rejected by staging
            prod_tok = _sign_firebase_jwt(key, kid, "grid-up", "uid-stage-1")
            with self.assertRaises(Exception):
                b.verify_pairing_credentials(prod_tok, "AIzaProdKey", "uid-stage-1", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: True)

            # 3. Invalid signature -> rejected
            bad_sig_tok = _sign_firebase_jwt(other_key, kid, "gridup-staging", "uid-stage-1")
            with self.assertRaises(Exception):
                b.verify_pairing_credentials(bad_sig_tok, "AIzaStagingKey", "uid-stage-1", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: True)

            # 4. Incorrect issuer -> rejected
            bad_iss_tok = _sign_firebase_jwt(key, kid, "gridup-staging", "uid-stage-1", iss_override="https://evil.example.com/gridup-staging")
            with self.assertRaises(Exception):
                b.verify_pairing_credentials(bad_iss_tok, "AIzaStagingKey", "uid-stage-1", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: True)

            # 5. Expired token -> rejected
            exp_tok = _sign_firebase_jwt(key, kid, "gridup-staging", "uid-stage-1", exp_offset=-120)
            with self.assertRaises(Exception):
                b.verify_pairing_credentials(exp_tok, "AIzaStagingKey", "uid-stage-1", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: True)

            # 6. UID mismatch -> rejected
            with self.assertRaises(PermissionError):
                b.verify_pairing_credentials(valid_tok, "AIzaStagingKey", "uid-other", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: True)

            # 7. Invalid API key/project combination -> rejected
            with self.assertRaises(PermissionError):
                b.verify_pairing_credentials(valid_tok, "AIzaWrongProjectKey", "uid-stage-1", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: False)

            # 8. Identity Toolkit lookup HTTP failure -> rejected
            with patch.object(bridge_logic.urllib.request, "urlopen", side_effect=bridge_logic.urllib.error.HTTPError("https://identitytoolkit.googleapis.com", 400, "Bad Request", {}, None)):
                with self.assertRaises(PermissionError):
                    b.verify_pairing_credentials(valid_tok, "AIzaOtherProjKey", "uid-stage-1", token_verifier=verify_with_test_certs)

            # 9. Missing token -> rejected
            with self.assertRaises(ValueError):
                b.verify_pairing_credentials("", "AIzaStagingKey", "uid-stage-1", token_verifier=verify_with_test_certs)

            # 10. Malformed token -> rejected
            with self.assertRaises(Exception):
                b.verify_pairing_credentials("not.a.valid.jwt.token", "AIzaStagingKey", "uid-stage-1", token_verifier=verify_with_test_certs, api_key_verifier=lambda *a: True)

    def test_build_recorder_restores_production_identity_on_failure(self):
        import build_recorder
        env_path = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            "telemetry-app",
            "build_environment.py",
        )
        with open(env_path, "r", encoding="utf-8") as f:
            before = f.read()
        with patch.object(build_recorder.subprocess, "run", return_value=types.SimpleNamespace(returncode=2)), \
             self.assertRaises(SystemExit):
            build_recorder.build(mode="staging", output_dir=tempfile.gettempdir())
        with open(env_path, "r", encoding="utf-8") as f:
            after = f.read()
        self.assertEqual(before, after)
        self.assertIn('BUILD_MODE = "production"', after)

    def test_production_mode_preserves_legacy_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            prod_dir = os.path.join(tmp, "GRiD UP")
            base_dir = os.path.join(tmp, "app_base")
            os.makedirs(prod_dir, exist_ok=True)
            os.makedirs(os.path.join(base_dir, "race_logs"), exist_ok=True)
            with open(os.path.join(base_dir, "race_logs", "session_123.json"), "w", encoding="utf-8") as f:
                json.dump({"session_info": {"sid": "123"}, "laps": [{"lap": 1}]}, f)

            b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
            b.status_callback = None
            b.is_staging_build = False
            b.pending_race_logs = {}
            b.uploaded_sessions = set()
            b.log = MagicMock()
            b._save_pending_uploads = MagicMock()

            with patch.object(bridge_logic, "RACE_LOGS_DIR", os.path.join(prod_dir, "race_logs")), \
                 patch.object(bridge_logic, "LEGACY_RACE_LOGS_DIR", os.path.join(base_dir, "race_logs")):
                migrated = b.migrate_legacy_race_logs()
                self.assertEqual(migrated, 1)
                self.assertTrue(os.path.exists(os.path.join(prod_dir, "race_logs", "session_123.json")))

    def test_http_pair_rejects_prod_token_and_preserves_existing_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
            b.status_callback = None
            b.is_staging_build = True
            b.firebase_project_id = "gridup-staging"
            b.rtdb_base_url = "https://gridup-staging-default-rtdb.firebasedatabase.app"
            b.config = {
                "driverUid": "existing-stage-uid",
                "driverName": "Existing Stage Driver",
                "firebaseRefreshToken": "existing-stage-refresh",
                "firebaseApiKey": "AIzaStageExisting",
            }
            b._pairing_lock = threading.Lock()
            b._approval_lock = threading.Lock()
            b._approval_in_progress = False
            b.pairing_nonce = ""
            b.pairing_pin = ""
            b.pairing_pin_expiry = 0.0
            b.pairing_failed_attempts = 0
            b.pairing_cooldown_until = 0.0
            b.pairing_last_ui_notify_ts = 0.0
            b.pairing_nonce_req_window_start = 0.0
            b.pairing_nonce_req_count = 0
            b.save_config = MagicMock()
            b.log = MagicMock()
            b._show_pairing_pin_popup = MagicMock()

            captured = {}
            from http.server import ThreadingHTTPServer

            class CapturingServer:
                def __init__(self, addr, handler_cls):
                    self._srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
                    captured["srv"] = self._srv
                    captured["port"] = self._srv.server_address[1]

                def serve_forever(self):
                    self._srv.serve_forever()

            with patch.object(bridge_logic, "ThreadingHTTPServer", CapturingServer):
                b.start_pairing_listener()
                for _ in range(50):
                    if "port" in captured:
                        break
                    time.sleep(0.02)

            try:
                c = http.client.HTTPConnection("127.0.0.1", captured["port"])
                c.request("GET", "/nonce", headers={"Origin": "https://gridup.online"})
                nonce = json.loads(c.getresponse().read().decode())["nonce"]
                pin = b.pairing_pin

                with patch.object(
                    b,
                    "verify_pairing_credentials",
                    side_effect=PermissionError("PROJECT_MISMATCH: Token does not belong to configured project 'gridup-staging'."),
                ):
                    c.request(
                        "POST",
                        "/pair",
                        body=json.dumps({
                            "uid": "prod-uid",
                            "driverName": "Prod Driver",
                            "idToken": "prod-jwt",
                            "apiKey": "AIzaProdKey",
                            "refreshToken": "prod-refresh",
                            "nonce": nonce,
                            "pin": pin,
                        }),
                        headers={"Origin": "https://gridup.online", "Content-Type": "application/json"},
                    )
                    resp = c.getresponse()
                    body = json.loads(resp.read().decode())
                    self.assertEqual(resp.status, 403)
                    self.assertEqual(body["code"], "PROJECT_MISMATCH")
                    # Existing config must remain completely untouched
                    self.assertEqual(b.config["driverUid"], "existing-stage-uid")
                    self.assertEqual(b.config["firebaseRefreshToken"], "existing-stage-refresh")
                    b.save_config.assert_not_called()
            finally:
                captured["srv"].shutdown()
                captured["srv"].server_close()

    def test_ota_and_local_data_isolation_in_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            prod_dir = os.path.join(tmp, "GRiD UP")
            stage_dir = os.path.join(tmp, "GRiD UP Staging")
            base_dir = os.path.join(tmp, "app_base")
            os.makedirs(prod_dir, exist_ok=True)
            os.makedirs(stage_dir, exist_ok=True)
            os.makedirs(os.path.join(base_dir, "race_logs"), exist_ok=True)

            # Create legacy production files in BASE_DIR that staging must NEVER migrate or touch
            with open(os.path.join(base_dir, "config.json"), "w", encoding="utf-8") as f:
                json.dump({"driverUid": "prod-uid", "firebaseRefreshToken": "prod-refresh"}, f)
            with open(os.path.join(base_dir, "race_logs", "session_999.json"), "w", encoding="utf-8") as f:
                json.dump({"session_info": {"sid": "999"}, "laps": [{"lap": 1}]}, f)

            b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
            b.status_callback = None
            b.is_staging_build = True
            b.firebase_project_id = "gridup-staging"
            b.config = {"driverUid": "", "teamId": "solo"}
            b.pending_race_logs = {}
            b.uploaded_sessions = set()
            b.save_config = MagicMock()
            b._save_pending_uploads = MagicMock()

            with patch.object(bridge_logic, "BASE_DIR", base_dir), \
                 patch.object(bridge_logic, "APP_DATA_DIR", stage_dir), \
                 patch.object(bridge_logic, "CONFIG_FILE", os.path.join(stage_dir, "config.json")), \
                 patch.object(bridge_logic, "LEGACY_CONFIG_FILE", os.path.join(base_dir, "config.json")), \
                 patch.object(bridge_logic, "RACE_LOGS_DIR", os.path.join(stage_dir, "race_logs")), \
                 patch.object(bridge_logic, "LEGACY_RACE_LOGS_DIR", os.path.join(base_dir, "race_logs")):
                b.load_config()
                self.assertEqual(b.config["driverUid"], "")
                self.assertEqual(b.migrate_legacy_race_logs(), 0)
                self.assertEqual(b.recover_pending_race_logs_from_disk(), 0)
                self.assertEqual(b.pending_race_logs, {})

                # Staging log writes to stage_dir, NOT base_dir
                b.log("staging isolation check")
                self.assertTrue(os.path.exists(os.path.join(stage_dir, "telemetry_recorder.log")))
                self.assertFalse(os.path.exists(os.path.join(base_dir, "telemetry_recorder.log")))

            # Staging OTA updater does not fetch production manifest
            with patch.object(bridge_logic.urllib.request, "urlopen") as mock_url:
                b.check_and_apply_remote_update()
                mock_url.assert_not_called()


if __name__ == "__main__":
    unittest.main()
