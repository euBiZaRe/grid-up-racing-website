import json
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

import irsdk

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from test_phase3_10_1_data_integrity import FakeIRSDK, _new_test_bridge  # noqa: E402


class TestPhase31021Corrections(unittest.TestCase):
    def test_upload_completeness_partial_restart_and_no_overwrite_complete(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            pend_file = os.path.join(tmp, "pending_uploads.json")
            up_file = os.path.join(tmp, "uploaded_sessions.json")
            os.makedirs(race_dir, exist_ok=True)

            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir), \
                 patch.object(bridge_logic, "PENDING_UPLOADS_FILE", pend_file), \
                 patch.object(bridge_logic, "UPLOADED_SESSIONS_FILE", up_file), \
                 patch.object(bridge_logic, "LEGACY_RACE_LOGS_DIR", os.path.join(tmp, "nonexistent_legacy")):

                # 1. Complete upload (<1000 laps, <500 events) -> added to uploaded_sessions
                b = _new_test_bridge()
                b._save_pending_uploads = bridge_logic.TelemetryBridge._save_pending_uploads.__get__(b, bridge_logic.TelemetryBridge)
                b._save_uploaded_sessions = bridge_logic.TelemetryBridge._save_uploaded_sessions.__get__(b, bridge_logic.TelemetryBridge)
                b.has_cloud_auth = MagicMock(return_value=True)
                b.firestore_set_document_detailed = MagicMock(return_value=(True, 200))
                b.firestore_get_document = MagicMock(return_value=None)
                b.current_stint_laps = []
                b.race_log = {
                    "uid": "u1", "machineId": "m1",
                    "session_info": {"schemaVersion": 2, "sid": "complete_1"},
                    "car_setup": None,
                    "laps": [{"lap_num": i, "lap_time": 138.0, "fuel_level": 80.0, "fuel_used": 3.0, "fuel_added": 0.0} for i in range(1, 11)],
                    "stints": [], "events": [], "summary": {},
                }
                b.save_race_log()
                self.assertIn("complete_1", b.uploaded_sessions)
                self.assertNotIn("complete_1", b.pending_race_logs)

                # 2. Partial upload (>1000 laps & >500 events) -> NOT in uploaded_sessions, stored as 'partial'
                b.race_log = {
                    "uid": "u1", "machineId": "m1",
                    "session_info": {"schemaVersion": 2, "sid": "partial_1"},
                    "car_setup": None,
                    "laps": [{"lap_num": i, "lap_time": 138.0, "fuel_level": 80.0, "fuel_used": 3.0, "fuel_added": 0.0} for i in range(1, 1050)],
                    "stints": [],
                    "events": [{"type": "overtake", "lap_num": 1} for _ in range(550)],
                    "summary": {},
                }
                b.save_race_log()
                self.assertNotIn("partial_1", b.uploaded_sessions)
                self.assertEqual(b.pending_race_logs["partial_1"]["status"], "partial")
                self.assertTrue(b.pending_race_logs["partial_1"]["laps_truncated"])
                self.assertTrue(b.pending_race_logs["partial_1"]["events_truncated"])
                # Full local JSON remains intact
                with open(os.path.join(race_dir, "session_partial_1.json"), "r", encoding="utf-8") as f:
                    local_saved = json.load(f)
                self.assertEqual(len(local_saved["laps"]), 1049)
                self.assertEqual(len(local_saved["events"]), 550)

                # 3. Restart preserves partial status and default retry does not re-queue it
                b2 = _new_test_bridge()
                b2.current_stint_laps = []
                b2._save_pending_uploads = bridge_logic.TelemetryBridge._save_pending_uploads.__get__(b2, bridge_logic.TelemetryBridge)
                b2._save_uploaded_sessions = bridge_logic.TelemetryBridge._save_uploaded_sessions.__get__(b2, bridge_logic.TelemetryBridge)
                b2._load_uploaded_sessions()
                b2._load_pending_uploads()
                self.assertNotIn("partial_1", b2.uploaded_sessions)
                self.assertEqual(b2.pending_race_logs["partial_1"]["status"], "partial")
                b2.retry_pending_uploads(include_action_required=True, include_partial=False)
                self.assertEqual(b2.pending_race_logs["partial_1"]["status"], "partial")
                b2.retry_pending_uploads(include_action_required=True, include_partial=True)
                self.assertEqual(b2.pending_race_logs["partial_1"]["status"], "pending")

                # 4. Partial upload must NOT overwrite an existing complete cloud record
                b2.has_cloud_auth = MagicMock(return_value=True)
                b2.firestore_get_document = MagicMock(return_value={"summary": {"upload_completeness": "complete"}})
                b2.firestore_set_document_detailed = MagicMock(return_value=(True, 200))
                b2.race_log = local_saved
                b2.save_race_log()
                b2.firestore_set_document_detailed.assert_not_called()

                # 5. Network failure keeps upload recoverable as 'pending'
                b2.firestore_get_document = MagicMock(return_value=None)
                b2.firestore_set_document_detailed = MagicMock(return_value=(False, 503))
                b2.race_log = {
                    "uid": "u1", "machineId": "m1",
                    "session_info": {"schemaVersion": 2, "sid": "net_fail_1"},
                    "car_setup": None,
                    "laps": [{"lap_num": 1, "lap_time": 138.0, "fuel_level": 80.0, "fuel_used": 3.0, "fuel_added": 0.0}],
                    "stints": [], "events": [], "summary": {},
                }
                b2.save_race_log()
                self.assertEqual(b2.pending_race_logs["net_fail_1"]["status"], "pending")
                self.assertEqual(b2.pending_race_logs["net_fail_1"]["upload_completeness"], "pending")

    def test_pit_and_caution_flags_propagate_to_telemetry_and_race_log(self):
        b = _new_test_bridge()
        b.ir = FakeIRSDK(
            vars_dict={
                "PlayerCarIdx": 0, "CamCarIdx": 0, "IsOnTrack": True, "SessionNum": 0,
                "Lap": 1, "FuelLevel": 100.0, "CarIdxLap": [1],
                "CarIdxOnPitRoad": [False], "CarIdxTrackSurface": [irsdk.TrkLoc.on_track],
                "SessionFlags": 0,
            },
            weekend={"SubSessionID": 88888, "TrackID": 163, "TrackName": "Spa"},
            driver_info={"Drivers": [{"CarIdx": 0, "UserName": "Test Driver", "CarScreenName": "Ferrari 296 GT3", "CarNumber": "64", "CarClassID": 2523, "CarClassShortName": "GT3", "CarClassColor": 0xFF0000}]},
            session_info_dict={"SessionInfo": {"Sessions": [{"SessionType": "Race"}]}},
        )
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)
        self.assertFalse(tel1["lap_had_pit"])
        self.assertFalse(tel1["lap_had_caution"])
        self.assertTrue(tel1["pit_caution_valid"])

        # Approaching pits (2) without CarIdxOnPitRoad=True does NOT trigger lap_had_pit
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.aproaching_pits]
        tel_app, _ = b.get_telemetry_data()
        self.assertFalse(tel_app["lap_had_pit"])

        # Pit road + caution during lap 1, then cross line to lap 2 -> completed lap 1 flags preserved!
        b.ir._vars["CarIdxOnPitRoad"] = [True]
        b.ir._vars["SessionFlags"] = bridge_logic.FLAG_CAUTION
        b.get_telemetry_data()

        b.ir._vars["CarIdxOnPitRoad"] = [False]
        b.ir._vars["SessionFlags"] = 0
        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2]
        b.ir._vars["FuelLevel"] = 96.5
        tel2, _ = b.get_telemetry_data()
        self.assertTrue(tel2["lap_had_pit"])
        self.assertTrue(tel2["lap_had_caution"])
        b.log_completed_lap(1, 145.0, tel2)
        self.assertTrue(b.race_log["laps"][0]["is_pit_lap"])
        self.assertTrue(b.race_log["laps"][0]["is_caution_lap"])

        # Lap 3 clean green lap -> flags are False
        b.ir._vars["Lap"] = 3
        b.ir._vars["CarIdxLap"] = [3]
        b.ir._vars["FuelLevel"] = 93.3
        tel3, _ = b.get_telemetry_data()
        self.assertFalse(tel3["lap_had_pit"])
        self.assertFalse(tel3["lap_had_caution"])

    def test_small_pit_refuel_vs_jitter_and_logger_shutdown(self):
        b = _new_test_bridge()
        b.race_log = {
            "uid": "u1", "machineId": "m1",
            "session_info": {"schemaVersion": 2, "sid": "refuel_1"},
            "car_setup": None, "laps": [], "stints": [], "events": [], "summary": {},
        }
        b.stint_start_lap = 1
        b.stint_start_fuel = 50.0
        b._last_logged_fuel = 50.0
        b.stint_start_time = time.time()
        b.current_stint_laps = []
        b.active_driver_name = "Test Driver"

        # Small sensor jitter on track (+0.15L) -> ignored (fuel_added=0.0, fuel_used=0.0)
        b.log_completed_lap(1, 138.0, {"fuel": 50.15, "fuel_data_valid": True, "lap_had_pit": False})
        self.assertEqual(b.race_log["laps"][0]["fuel_added"], 0.0)
        self.assertEqual(b.race_log["laps"][0]["fuel_used"], 0.0)

        # Small splash-and-dash refuel on pit lap (+0.35L) -> recorded as fuel_added=0.35, fuel_used_is_partial=True
        b.log_completed_lap(2, 150.0, {"fuel": 50.50, "fuel_data_valid": True, "lap_had_pit": True})
        self.assertEqual(b.race_log["laps"][1]["fuel_added"], 0.35)
        self.assertEqual(b.race_log["laps"][1]["fuel_used"], 0.0)
        self.assertTrue(b.race_log["laps"][1]["fuel_used_is_partial"])

        # Logger lifecycle: repeated create + stop() closes handlers cleanly
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(bridge_logic, "APP_DATA_DIR", tmp):
                for idx in range(3):
                    bl = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
                    bl.status_callback = None
                    bl._log_lock = threading.Lock()
                    bl._file_logger = None
                    bl._file_logger_dir = None
                    bl.ir = MagicMock()
                    bl.send_local_post = MagicMock()
                    bl.race_log = None
                    bl.log(f"lifecycle check {idx}")
                    self.assertEqual(len(bl._file_logger.handlers), 1)
                    bl.stop()
                    self.assertIsNone(bl._file_logger)

    def test_race_report_html_has_incomplete_record_warning(self):
        root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        html_path = os.path.join(root_dir, "race-report.html")
        norm_path = os.path.join(root_dir, "js", "telemetry-normalizer.js")
        with open(html_path, "r", encoding="utf-8") as f:
            html = f.read()
        with open(norm_path, "r", encoding="utf-8") as f:
            norm_js = f.read()
        for token in ("incomplete-record-banner", "Partial Cloud Record", "q.lapsTruncated", "q.eventsTruncated", "q.setupYamlOmitted"):
            self.assertIn(token, html)
        for token in ("laps_truncated", "events_truncated", "setup_yaml_omitted_cloud"):
            self.assertIn(token, norm_js)


if __name__ == "__main__":
    unittest.main()
