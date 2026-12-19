import json
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402


def _new_bridge():
    b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
    b.status_callback = None
    b.is_staging_build = False
    b.config = {
        "driverUid": "uid-test",
        "machineId": "MID-TEST",
        "driverName": "Test Driver",
        "teamId": "team_red",
    }
    b.pending_race_logs = {}
    b.uploaded_sessions = set()
    b._queue_lock = threading.RLock()
    b._log_lock = threading.Lock()
    b._file_logger = None
    b._file_logger_dir = None
    b.has_firebase = False
    b.log = MagicMock()
    b.send_local_post = MagicMock()
    b.broadcast = MagicMock()
    b.has_cloud_auth = MagicMock(return_value=False)
    b.get_car_setup_snapshot = MagicMock(return_value=None)
    b._save_pending_uploads = MagicMock()
    b._save_uploaded_sessions = MagicMock()
    b.ir = MagicMock()
    b.ir.is_connected = True
    b.get_safe = lambda k, d=0: d
    return b


class TestPhase3102FuelPayloadConcurrency(unittest.TestCase):
    def test_fuel_accounting_refuel_missing_and_multi_pit_stint(self):
        b = _new_bridge()
        b.race_log = {
            "uid": "uid-test",
            "machineId": "MID-TEST",
            "session_info": {"schemaVersion": 2, "sid": "5001"},
            "car_setup": None,
            "laps": [],
            "stints": [],
            "events": [],
            "summary": {},
        }
        b.stint_start_lap = 1
        b.stint_start_fuel = 100.0
        b._last_logged_fuel = 100.0
        b.stint_start_time = time.time() - 300
        b.current_stint_laps = []
        b.active_driver_name = "Test Driver"
        b._in_pits_state = False

        # Lap 1: normal consumption 3.2L
        b.log_completed_lap(1, 138.0, {"fuel": 96.8, "fuel_data_valid": True})
        # Lap 2: normal consumption 3.1L
        b.log_completed_lap(2, 138.2, {"fuel": 93.7, "fuel_data_valid": True})
        # Lap 3: refuelled mid-stint (+20.0L) -> fuel_used must be 0.0 (never negative), fuel_added == 20.0
        b.log_completed_lap(3, 165.0, {"fuel": 113.7, "fuel_data_valid": True, "lap_had_pit": True})
        # Lap 4: normal consumption 3.0L after refuel
        b.log_completed_lap(4, 138.1, {"fuel": 110.7, "fuel_data_valid": True})
        # Lap 5: missing fuel telemetry -> fuel_level=None, fuel_valid=False, fuel_used=0.0
        b.log_completed_lap(5, 139.0, {"fuel": None, "fuel_data_valid": False})

        laps = b.race_log["laps"]
        self.assertEqual(laps[0]["fuel_used"], 3.2)
        self.assertEqual(laps[1]["fuel_used"], 3.1)
        self.assertEqual(laps[2]["fuel_used"], 0.0)
        self.assertEqual(laps[2]["fuel_added"], 20.0)
        self.assertTrue(laps[2]["is_pit_lap"])
        self.assertEqual(laps[3]["fuel_used"], 3.0)
        self.assertIsNone(laps[4]["fuel_level"])
        self.assertFalse(laps[4]["fuel_valid"])
        self.assertEqual(laps[4]["fuel_used"], 0.0)

        b.close_current_stint(reason="Pit Stop")
        stint = b.race_log["stints"][0]
        # Stint fuel_used = 3.2 + 3.1 + 0.0 + 3.0 + 0.0 = 9.3L (NOT 100 - 110.7 = -10.7!)
        self.assertAlmostEqual(stint["fuel_used"], 9.3, places=2)
        self.assertAlmostEqual(stint["fuel_added"], 20.0, places=2)

    def test_compact_v2_setup_deduplication_and_firestore_payload_caps(self):
        b = _new_bridge()
        setup_a = {"setupName": "Spa_Qualy", "isModified": False, "garageYaml": {"Chassis": {"RideHeight": 50}}}
        setup_b = {"setupName": "Spa_Race", "isModified": True, "garageYaml": {"Chassis": {"RideHeight": 55}}}
        b.get_car_setup_snapshot = MagicMock(side_effect=[setup_a, setup_a, setup_b])
        b.get_setup_engineer_sync_payload = MagicMock(return_value={})

        b.race_log = {
            "uid": "uid-test",
            "machineId": "MID-TEST",
            "session_info": {"schemaVersion": 2, "sid": "6001"},
            "car_setup": None,
            "laps": [],
            "stints": [],
            "events": [],
            "summary": {},
        }
        b.stint_start_lap = 1
        b.stint_start_fuel = 100.0
        b._last_logged_fuel = 100.0
        b.stint_start_time = time.time()
        b.current_stint_laps = []
        b.active_driver_name = "Test Driver"

        b.log_completed_lap(1, 138.0, {"fuel": 97.0, "fuel_data_valid": True})
        b.log_completed_lap(2, 138.0, {"fuel": 94.0, "fuel_data_valid": True})
        b.log_completed_lap(3, 138.0, {"fuel": 91.0, "fuel_data_valid": True})

        # Setup registry stores only 2 unique setups; laps reference setup_id without repeating garageYaml
        self.assertEqual(len(b.race_log["car_setup"]["setups"]), 2)
        for lap in b.race_log["laps"]:
            self.assertNotIn("car_setup", lap)
            self.assertIn(lap["setup_id"], b.race_log["car_setup"]["setups"])
        self.assertEqual(b.race_log["laps"][0]["setup_id"], b.race_log["laps"][1]["setup_id"])
        self.assertNotEqual(b.race_log["laps"][1]["setup_id"], b.race_log["laps"][2]["setup_id"])

        # Endurance payload capping (>1000 laps, >500 events) preserves limits without altering local doc
        big_doc = json.loads(json.dumps(b.race_log))
        big_doc["laps"] = [{"lap_num": i, "lap_time": 138.0, "fuel_used": 3.0} for i in range(1, 1205)]
        big_doc["events"] = [{"type": "overtake", "lap_num": i} for i in range(600)]
        cloud_doc = bridge_logic.TelemetryBridge._prepare_firestore_race_log_payload(big_doc)
        self.assertEqual(len(cloud_doc["laps"]), 1000)
        self.assertEqual(len(cloud_doc["events"]), 500)
        self.assertTrue(cloud_doc["summary"]["laps_truncated"])
        self.assertTrue(cloud_doc["summary"]["events_truncated"])
        self.assertEqual(len(big_doc["laps"]), 1204)

    def test_queue_thread_safety_and_nonblocking_network_upload(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = _new_bridge()
            b.has_cloud_auth = MagicMock(return_value=True)
            lock_free_during_network = []

            def slow_upload(col, doc_id, data, merge=False):
                # Another thread must be able to acquire _queue_lock while network upload runs
                acquired = b._get_queue_lock().acquire(blocking=False)
                lock_free_during_network.append(acquired)
                if acquired:
                    b._get_queue_lock().release()
                return True, 200

            b.firestore_set_document_detailed = slow_upload
            b.race_log = {
                "uid": "uid-test",
                "machineId": "MID-TEST",
                "session_info": {"schemaVersion": 2, "sid": "7001"},
                "car_setup": None,
                "laps": [{"lap_num": 1, "lap_time": 138.0, "fuel_level": 97.0, "fuel_used": 3.0, "fuel_added": 0.0}],
                "stints": [],
                "events": [],
                "summary": {},
            }
            b.current_stint_laps = []

            with patch.object(bridge_logic, "RACE_LOGS_DIR", os.path.join(tmp, "race_logs")), \
                 patch.object(bridge_logic, "PENDING_UPLOADS_FILE", os.path.join(tmp, "pending_uploads.json")), \
                 patch.object(bridge_logic, "UPLOADED_SESSIONS_FILE", os.path.join(tmp, "uploaded_sessions.json")):
                b.save_race_log()
                self.assertEqual(lock_free_during_network, [True])
                self.assertIn("7001", b.uploaded_sessions)

                # Concurrent mutations + retries across threads without RuntimeError
                errors = []

                def mutator(idx):
                    try:
                        for j in range(15):
                            with b._get_queue_lock():
                                b.pending_race_logs[f"s_{idx}_{j}"] = {"status": "pending", "attempts": 0, "next_retry_ts": 0}
                            b.retry_pending_uploads(include_action_required=True)
                    except Exception as exc:
                        errors.append(exc)

                threads = [threading.Thread(target=mutator, args=(i,)) for i in range(4)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()
                self.assertEqual(errors, [])

    def test_rotating_file_logger_writes_under_app_data_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
            b.status_callback = None
            b._log_lock = threading.Lock()
            b._file_logger = None
            b._file_logger_dir = None

            with patch.object(bridge_logic, "APP_DATA_DIR", tmp):
                b.log("rotation test line 1")
                self.assertIsNotNone(b._file_logger)
                handler = b._file_logger.handlers[0]
                self.assertEqual(handler.maxBytes, 5 * 1024 * 1024)
                self.assertEqual(handler.backupCount, 3)
                log_path = os.path.join(tmp, "telemetry_recorder.log")
                self.assertTrue(os.path.exists(log_path))
                for h in list(b._file_logger.handlers):
                    h.close()
                    b._file_logger.removeHandler(h)


if __name__ == "__main__":
    unittest.main()
