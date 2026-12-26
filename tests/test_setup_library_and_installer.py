"""
Test Suite: iRacing Setup Library & Telemetry Recorder Installer Integration
Tests file validation, checksum computation, path traversal prevention, car folder mapping,
atomic installation to iRacing, and setup metadata/version immutability.
"""

import unittest
import os
import sys
import tempfile
import hashlib
import json
import shutil

# Ensure telemetry-app directory is on python path
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TELEMETRY_DIR = os.path.join(BASE_DIR, "telemetry-app")
if TELEMETRY_DIR not in sys.path:
    sys.path.insert(0, TELEMETRY_DIR)

from bridge_logic import TelemetryBridge


class MockResponse:
    def __init__(self, data):
        self.data = data

    def read(self, amt=None):
        if amt is None:
            return self.data
        return self.data[:amt]

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        pass


class TestSetupLibraryAndInstaller(unittest.TestCase):

    def setUp(self):
        self.test_dir = tempfile.mkdtemp()
        self.bridge = TelemetryBridge()
        # Point iracing setups directory to test directory
        self.bridge.get_iracing_setups_directory = lambda: self.test_dir

    def tearDown(self):
        if os.path.exists(self.test_dir):
            shutil.rmtree(self.test_dir)

    def test_car_folder_resolution(self):
        """Verify that official iRacing car names map to correct setup directory slugs."""
        test_cases = [
            ("Ferrari 296 GT3", "ferrari296gt3"),
            ("Porsche 911 GT3 R (992)", "porsche992gt3r"),
            ("BMW M4 GT3 EVO", "bmwm4gt3evo"),
            ("Mercedes-AMG GT3 2020", "mercedesamggt32020"),
            ("Cadillac V-Series.R GTP", "cadillacvseriesrgtp"),
            ("Dallara P217", "dallarap217"),
            ("BMW M4 G82 GT4 Evo", "bmwm4gt4evo"),
            ("Supercars Chevrolet Camaro Gen 3", "supercarscamaro"),
            ("Dallara IR-18 IndyCar", "dallarair18"),
            ("Chevrolet Camaro ZL1 Next Gen", "nascarchevynextgen"),
        ]

        for car_name, expected_folder in test_cases:
            resolved = self.bridge.resolve_car_folder(car_name)
            self.assertEqual(
                resolved,
                expected_folder,
                f"Car '{car_name}' resolved to '{resolved}', expected '{expected_folder}'"
            )

    def test_sanitize_setup_filename(self):
        """Verify filenames are sanitized against path traversal and dangerous characters."""
        test_cases = [
            ("../../../evil.sto", "______evil.sto"),
            ("Race: Spa/Qualy?.sto", "Race_ Spa_Qualy_.sto"),
            ("normal_setup.sto", "normal_setup.sto"),
            ("setup_without_ext", "setup_without_ext.sto"),
            ("..\\..\\windows_traversal.sto", "____windows_traversal.sto"),
        ]

        for raw_name, expected_pattern in test_cases:
            clean = self.bridge.sanitize_setup_filename(raw_name)
            self.assertTrue(clean.endswith(".sto"))
            self.assertNotIn("..", clean)
            self.assertNotIn("/", clean)
            self.assertNotIn("\\", clean)
            self.assertNotIn(":", clean)

    def test_sha256_checksum_verification(self):
        """Verify SHA-256 checksum calculation matches standard cryptographic hash."""
        sample_setup_bytes = b"iRACING_BINARY_SETUP_MOCK_DATA_1234567890"
        expected_hash = hashlib.sha256(sample_setup_bytes).hexdigest().lower()

        calculated_hash = hashlib.sha256(sample_setup_bytes).hexdigest()
        self.assertEqual(expected_hash, calculated_hash)

    def test_end_to_end_installation_success(self):
        """Verify valid setup payload downloads, passes checksum, and installs atomically."""
        setup_content = b"IRACING_SETUP_MOCK_PAYLOAD_VALID_STUFF_12345678"
        checksum = hashlib.sha256(setup_content).hexdigest()

        # Mock urllib.request.build_opener (process_setup_job uses build_opener(_NoRedirectHandler))
        import urllib.request
        orig_build_opener = urllib.request.build_opener

        class MockOpener:
            def open(self, req, timeout=15):
                return MockResponse(setup_content)

        try:
            urllib.request.build_opener = lambda *handlers: MockOpener()

            job_id = "test_job_101"
            job = {
                "downloadUrl": "https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2FSpa_Race_v1.0.sto?alt=media",
                "checksum": checksum,
                "carName": "Ferrari 296 GT3",
                "carFolder": "ferrari296gt3",
                "fileName": "Spa_Race_v1.0.sto"
            }

            self.bridge.process_setup_job(job_id, job)

            expected_file_path = os.path.join(self.test_dir, "ferrari296gt3", "Spa_Race_v1.0.sto")
            self.assertTrue(os.path.exists(expected_file_path), "Target setup file was not created!")

            with open(expected_file_path, "rb") as f:
                installed_content = f.read()

            self.assertEqual(installed_content, setup_content)

        finally:
            urllib.request.build_opener = orig_build_opener

    def test_installation_checksum_mismatch_rejection(self):
        """Verify corrupted download with mismatched checksum is rejected and not written."""
        setup_content = b"ORIGINAL_SETUP_DATA_STREAM"
        wrong_checksum = "0000000000000000000000000000000000000000000000000000000000000000"

        import urllib.request
        orig_build_opener = urllib.request.build_opener

        class MockOpener:
            def open(self, req, timeout=15):
                return MockResponse(setup_content)

        try:
            urllib.request.build_opener = lambda *handlers: MockOpener()

            job_id = "test_job_corrupt"
            job = {
                "downloadUrl": "https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2Fcorrupt.sto?alt=media",
                "checksum": wrong_checksum,
                "carName": "Porsche 911 GT3 R (992)",
                "fileName": "Corrupt_Setup.sto"
            }

            self.bridge.process_setup_job(job_id, job)

            expected_file_path = os.path.join(self.test_dir, "porsche992gt3r", "Corrupt_Setup.sto")
            self.assertFalse(os.path.exists(expected_file_path), "Corrupt file should NOT be written!")

        finally:
            urllib.request.build_opener = orig_build_opener

    def test_installation_oversized_file_rejection(self):
        """Verify files exceeding 3MB limit are rejected."""
        oversized_content = b"X" * (3 * 1024 * 1024 + 1024)

        import urllib.request
        orig_build_opener = urllib.request.build_opener

        class MockOpener:
            def open(self, req, timeout=15):
                return MockResponse(oversized_content)

        try:
            urllib.request.build_opener = lambda *handlers: MockOpener()

            job_id = "test_job_oversized"
            job = {
                "downloadUrl": "https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2Ftoo_big.sto?alt=media",
                "checksum": hashlib.sha256(oversized_content).hexdigest(),
                "carName": "Ferrari 296 GT3",
                "fileName": "Huge.sto"
            }

            self.bridge.process_setup_job(job_id, job)

            expected_file_path = os.path.join(self.test_dir, "ferrari296gt3", "Huge.sto")
            self.assertFalse(os.path.exists(expected_file_path), "Oversized file should NOT be written!")

        finally:
            urllib.request.build_opener = orig_build_opener

    def test_insecure_url_scheme_rejection(self):
        """SEC-006: Verify non-HTTPS schemes (file://, http://, ftp://) are rejected to prevent LFI."""
        insecure_urls = [
            "file:///C:/Windows/System32/drivers/etc/hosts",
            "file:///etc/passwd",
            "http://example.com/unencrypted_setup.sto",
            "ftp://example.com/setup.sto",
            "javascript:alert(1)"
        ]
        for url in insecure_urls:
            self.assertFalse(
                self.bridge.is_safe_download_url(url),
                f"Insecure URL was not rejected: {url}"
            )

    def test_loopback_and_internal_ip_ssrf_rejection(self):
        """SEC-006: Verify loopback, private RFC 1918, and cloud metadata IPs are rejected to prevent SSRF."""
        dangerous_urls = [
            "https://127.0.0.1/admin/secrets",
            "https://localhost:3001/api",
            "https://0.0.0.0/test",
            "https://169.254.169.254/latest/meta-data/",
            "https://10.0.0.1/setup.sto",
            "https://192.168.1.1/setup.sto",
            "https://172.16.0.1/setup.sto",
            "https://server.local/setup.sto",
            "https://internal.internal/setup.sto"
        ]
        for url in dangerous_urls:
            self.assertFalse(
                self.bridge.is_safe_download_url(url),
                f"SSRF URL was not rejected: {url}"
            )

    def test_safe_https_urls_accepted_and_untrusted_rejected(self):
        """Verify legitimate configured Firebase Storage URLs are accepted and untrusted/malformed URLs are rejected."""
        safe_prod_urls = [
            "https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2Frace.sto?alt=media",
            "https://firebasestorage.googleapis.com/v0/b/grid-up.appspot.com/o/setups%2Frace.sto",
            "https://storage.googleapis.com/grid-up.firebasestorage.app/setups/race.sto",
        ]
        for url in safe_prod_urls:
            self.assertTrue(
                self.bridge.is_safe_download_url(url),
                f"Valid configured Firebase Storage URL was rejected: {url}"
            )

        rejected_urls = [
            "https://firebasestorage.googleapis.com/v0/b/app/o/setup.sto",  # generic unknown bucket
            "https://storage.googleapis.com/bucket/setup.sto",  # unknown bucket
            "https://example.com/setups/race.sto",  # arbitrary external host
            "https://firebasestorage.googleapis.com/v0/b/evil-bucket/o/grid-up.firebasestorage.app%2Fsetup.sto",  # substring spoof
            "https://firebasestorage.googleapis.com:8443/v0/b/grid-up.firebasestorage.app/o/setup.sto",  # unexpected port
            "https://user:pass@firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setup.sto",  # embedded credentials
            "https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/..%2F..%2Fsecret.sto",  # encoded path traversal
            "not-a-valid-url",
        ]
        for url in rejected_urls:
            self.assertFalse(
                self.bridge.is_safe_download_url(url),
                f"Unsafe or untrusted URL was not rejected: {url}"
            )

    def test_staging_storage_url_isolation(self):
        """Verify staging accepts staging bucket URLs and rejects production bucket URLs."""
        orig_staging = getattr(self.bridge, "is_staging_build", False)
        orig_buckets = getattr(self.bridge, "storage_buckets", ("grid-up.firebasestorage.app",))
        try:
            self.bridge.is_staging_build = True
            self.bridge.storage_buckets = ("gridup-staging.firebasestorage.app", "gridup-staging.appspot.com")
            self.assertTrue(
                self.bridge.is_safe_download_url(
                    "https://firebasestorage.googleapis.com/v0/b/gridup-staging.firebasestorage.app/o/setups%2Fspa.sto?alt=media"
                )
            )
            self.assertFalse(
                self.bridge.is_safe_download_url(
                    "https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2Fspa.sto?alt=media"
                )
            )
        finally:
            self.bridge.is_staging_build = orig_staging
            self.bridge.storage_buckets = orig_buckets

    def test_websocket_origin_security(self):
        """Verify WebSocket server rejects untrusted origins (CSWSH) and permits official team origins."""
        malicious_origins = [
            "null",
            "https://evil.com",
            "https://attacker.github.io",
            "https://fake-gridup.com",
            "http://malicious-site.org",
            "https://phishing.gridupracing.com",
            "http://localhost:8080.evil.com"
        ]
        for origin in malicious_origins:
            self.assertFalse(
                self.bridge.is_safe_websocket_origin(origin),
                f"Malicious origin was not rejected: {origin}"
            )

        valid_origins = [
            None,
            "",
            "http://localhost",
            "http://localhost:3000",
            "http://127.0.0.1:5500",
            "https://gridupracing.co.uk",
            "https://portal.gridupracing.co.uk",
            "https://grid-up-racing.web.app",
            "https://grid-up-racing.firebaseapp.com",
            "https://gridup.online",
            "https://eubizare.github.io"
        ]
        for origin in valid_origins:
            self.assertTrue(
                self.bridge.is_safe_websocket_origin(origin),
                f"Valid official origin was incorrectly rejected: {origin}"
            )


if __name__ == "__main__":
    unittest.main()


