import json
import os
import sys
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, patch

import irsdk

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402


class FakeIRSDK:
    def __init__(self, vars_dict=None, weekend=None, driver_info=None, session_info_dict=None, connected=True):
        self.is_connected = connected
        self._vars = dict(vars_dict or {})
        self._weekend = weekend if weekend is not None else {}
        self._driver_info = driver_info if driver_info is not None else {"Drivers": []}
        self.session_info_dict = session_info_dict if session_info_dict is not None else {"SessionInfo": {"Sessions": []}}

    @property
    def var_headers_names(self):
        return list(self._vars.keys())

    def startup(self):
        return self.is_connected

    def shutdown(self):
        self.is_connected = False

    def freeze_var_buffer_latest(self):
        pass

    def __getitem__(self, key):
        if key == "WeekendInfo":
            return self._weekend
        if key == "DriverInfo":
            return self._driver_info
        if key == "CarSetup":
            return None
        return self._vars.get(key)

    def __contains__(self, key):
        return key in ("WeekendInfo", "DriverInfo") or key in self._vars


def _new_test_bridge():
    b = bridge_logic.TelemetryBridge.__new__(bridge_logic.TelemetryBridge)
    b.status_callback = None
    b.is_staging_build = False
    b.config = {
        "driverUid": "uid-test-1",
        "machineId": "MID-TEST-1",
        "driverName": "Test Driver",
        "teamId": "solo",
    }
    b.pending_race_logs = {}
    b.uploaded_sessions = set()
    b.last_session_id = -1
    b._active_session_key = None
    b._offline_session_id = None
    b._offline_session_meta_key = None
    b._in_pits_state = False
    b.last_processed_lap = -1
    b.is_on_track = False
    b.stint_lap_count = 0
    b.stint_start_time = 0.0
    b.accum_throttle = []
    b.accum_brake = []
    b.accum_lock = threading.Lock()
    b.current_lap_points = []
    b.last_lap_point_time = 0.0
    b.has_firebase = False
    b.log = MagicMock()
    b.send_local_post = MagicMock()
    b.broadcast = MagicMock()
    b.get_car_setup_snapshot = MagicMock(return_value=None)
    b.has_cloud_auth = MagicMock(return_value=False)
    b.save_config = MagicMock()
    b._save_pending_uploads = MagicMock()
    b._save_uploaded_sessions = MagicMock()
    return b


class TestPhase3101DataIntegrity(unittest.TestCase):
    def test_pit_and_stint_detection_uses_trkloc_correctly(self):
        b = _new_test_bridge()
        b.ir = FakeIRSDK({
            "PlayerCarIdx": 0,
            "CarIdxTrackSurface": [irsdk.TrkLoc.on_track],
            "CarIdxOnPitRoad": [False],
        })
        b.race_log = {"session_info": {"sid": "100"}, "laps": [], "stints": [], "events": [], "summary": {}}
        b.stint_start_lap = 1
        b.stint_start_fuel = 100.0
        b.stint_start_time = 10.0
        b.current_stint_laps = []
        b.active_driver_name = "Test Driver"

        # 1. Continuous OnTrack across multiple laps -> NO stint closure
        for lap_num in range(1, 6):
            b.log_completed_lap(lap_num, 138.0, {"lap": lap_num, "fuel": 100.0 - (lap_num * 3.0), "fuel_data_valid": True})
            b.check_stint_transition({"lap": lap_num, "playerLap": lap_num, "fuel": 85.0, "fuel_data_valid": True})
        self.assertEqual(len(b.race_log["stints"]), 0)
        self.assertEqual(len(b.current_stint_laps), 5)

        # 2. Approaching pits (2) without CarIdxOnPitRoad=True -> NO stint closure
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.aproaching_pits]
        b.ir._vars["CarIdxOnPitRoad"] = [False]
        b.check_stint_transition({"lap": 6, "playerLap": 6, "fuel": 82.0, "fuel_data_valid": True})
        self.assertEqual(len(b.race_log["stints"]), 0)

        # 3. Missing/invalid pit telemetry (-1 / None) -> preserves state
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.not_in_world]
        b.ir._vars["CarIdxOnPitRoad"] = [None]
        b.check_stint_transition({"lap": 6, "playerLap": 6, "fuel": 82.0, "fuel_data_valid": True})
        self.assertFalse(b._in_pits_state)
        self.assertEqual(len(b.race_log["stints"]), 0)

        # 4. Entering pit road + duplicate frames -> closes stint ONCE
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.aproaching_pits]
        b.ir._vars["CarIdxOnPitRoad"] = [True]
        b.check_stint_transition({"lap": 6, "playerLap": 6, "fuel": 82.0, "fuel_data_valid": True})
        b.check_stint_transition({"lap": 6, "playerLap": 6, "fuel": 82.0, "fuel_data_valid": True})
        self.assertEqual(len(b.race_log["stints"]), 1)
        self.assertEqual(b.race_log["stints"][0]["total_laps"], 5)

        # 5. Entering pit stall (1) while still in pits -> no duplicate closure
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.in_pit_stall]
        b.check_stint_transition({"lap": 6, "playerLap": 6, "fuel": 100.0, "fuel_data_valid": True})
        self.assertEqual(len(b.race_log["stints"]), 1)

        # 6. Returning to track -> opens stint 2, multiple laps, then second pit stop
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.on_track]
        b.ir._vars["CarIdxOnPitRoad"] = [False]
        b.check_stint_transition({"lap": 6, "playerLap": 6, "fuel": 100.0, "fuel_data_valid": True})
        self.assertEqual(b.stint_start_lap, 6)
        b.log_completed_lap(6, 140.0, {"lap": 6, "fuel": 97.0, "fuel_data_valid": True})
        b.log_completed_lap(7, 138.0, {"lap": 7, "fuel": 94.0, "fuel_data_valid": True})

        b.ir._vars["CarIdxOnPitRoad"] = [True]
        b.check_stint_transition({"lap": 8, "playerLap": 8, "fuel": 91.0, "fuel_data_valid": True})
        self.assertEqual(len(b.race_log["stints"]), 2)
        self.assertEqual(b.race_log["stints"][1]["start_lap"], 6)
        self.assertEqual(b.race_log["stints"][1]["end_lap"], 7)

    def test_session_transitions_and_disconnect_clear_stale_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = _new_test_bridge()
            with patch.object(bridge_logic, "RACE_LOGS_DIR", tmp):
                # Practice (SessionNum=0) and Qualifying (SessionNum=1) and Race (SessionNum=2) sharing SubSessionID=55555
                b.ir = FakeIRSDK(
                    vars_dict={"PlayerCarIdx": 0, "CamCarIdx": 0, "IsOnTrack": True, "SessionNum": 0, "Lap": 12, "FuelLevel": 45.0, "CarIdxLap": [12]},
                    weekend={"SubSessionID": 55555, "TrackID": 163, "TrackName": "Spa"},
                    driver_info={"Drivers": [{"CarIdx": 0, "UserName": "Test Driver", "CarScreenName": "Ferrari 296 GT3", "CarNumber": "64", "CarClassID": 2523, "CarClassShortName": "GT3", "CarClassColor": 0xFF0000}]},
                    session_info_dict={"SessionInfo": {"Sessions": [
                        {"SessionType": "Practice"},
                        {"SessionType": "Lone Qualify"},
                        {"SessionType": "Race"},
                    ]}},
                )
                tel_p, ses_p = b.get_telemetry_data()
                b.check_session_init(ses_p["sid"], tel_p, ses_p)
                # Duplicate init call is a no-op
                b.check_session_init(ses_p["sid"], tel_p, ses_p)
                self.assertEqual(ses_p["sid"], "55555_s0")
                b.log_completed_lap(12, 138.0, tel_p)
                b.last_processed_lap = 12
                b.current_lap_points = [{"pct": 0.5}]

                # Transition to Qualifying (same SubSessionID, lap resets to 1)
                b.ir._vars["SessionNum"] = 1
                b.ir._vars["Lap"] = 1
                b.ir._vars["CarIdxLap"] = [1]
                tel_q, ses_q = b.get_telemetry_data()
                b.check_session_init(ses_q["sid"], tel_q, ses_q)
                self.assertEqual(ses_q["sid"], "55555_s1")
                self.assertEqual(b.last_processed_lap, -1)
                self.assertEqual(b.current_lap_points, [])
                self.assertEqual(len(b.race_log["laps"]), 0)
                self.assertTrue(os.path.exists(os.path.join(tmp, "session_55555_s0.json")))

                # Transition to Race (same SubSessionID) -> Race keeps canonical "55555" sid
                b.log_completed_lap(1, 137.0, tel_q)
                b.ir._vars["SessionNum"] = 2
                tel_r, ses_r = b.get_telemetry_data()
                b.check_session_init(ses_r["sid"], tel_r, ses_r)
                self.assertEqual(ses_r["sid"], "55555")
                self.assertEqual(b.race_log["session_info"]["subsessionId"], 55555)
                self.assertTrue(os.path.exists(os.path.join(tmp, "session_55555_s1.json")))

    def test_offline_and_ai_sessions_never_collide_on_999901(self):
        with tempfile.TemporaryDirectory() as tmp:
            b = _new_test_bridge()
            with patch.object(bridge_logic, "RACE_LOGS_DIR", tmp):
                b.ir = FakeIRSDK(
                    vars_dict={"PlayerCarIdx": 0, "CamCarIdx": 0, "IsOnTrack": True, "SessionNum": 0, "Lap": 1, "FuelLevel": 50.0, "CarIdxLap": [1]},
                    weekend={"SubSessionID": -1, "TrackID": 163, "TrackName": "Spa"},
                    driver_info={"Drivers": [{"CarIdx": 0, "UserName": "Test Driver", "CarScreenName": "Ferrari 296 GT3", "CarNumber": "64", "CarClassID": 2523, "CarClassShortName": "GT3", "CarClassColor": 0xFF0000}]},
                    session_info_dict={"SessionInfo": {"Sessions": [{"SessionType": "Offline Testing"}]}},
                )
                tel1, ses1 = b.get_telemetry_data()
                sid1 = ses1["sid"]
                self.assertNotEqual(str(sid1), "999901")
                self.assertTrue(str(sid1).startswith("offline_"))
                # Stable across ticks in same session
                _, ses1_again = b.get_telemetry_data()
                self.assertEqual(ses1_again["sid"], sid1)

                b.check_session_init(sid1, tel1, ses1)
                b.log_completed_lap(1, 138.0, tel1)
                b.save_race_log()

                # Simulate disconnect + second offline session on same track
                b.reset_session_telemetry_state()
                b._active_session_key = None
                b._offline_session_id = None
                b._offline_session_meta_key = None

                tel2, ses2 = b.get_telemetry_data()
                sid2 = ses2["sid"]
                self.assertNotEqual(sid1, sid2)
                b.check_session_init(sid2, tel2, ses2)
                b.log_completed_lap(1, 139.0, tel2)
                b.save_race_log()

                self.assertTrue(os.path.exists(os.path.join(tmp, f"session_{sid1}.json")))
                self.assertTrue(os.path.exists(os.path.join(tmp, f"session_{sid2}.json")))

                # Recovery still works for both offline and legacy session files
                with open(os.path.join(tmp, "session_legacy_1234.json"), "w", encoding="utf-8") as lf:
                    json.dump({"session_info": {"sid": "legacy_1234"}, "laps": [{"lap_num": 1}]}, lf)
                b.pending_race_logs = {}
                b.uploaded_sessions = {sid1}
                recovered = b.recover_pending_race_logs_from_disk()
                self.assertIn(sid2, b.pending_race_logs)
                self.assertIn("legacy_1234", b.pending_race_logs)
                self.assertNotIn(sid1, b.pending_race_logs)
                self.assertEqual(recovered, 2)

    def test_spectator_mode_never_fabricates_fuel_or_records_player_laps(self):
        b = _new_test_bridge()
        b.ir = FakeIRSDK(
            vars_dict={
                "PlayerCarIdx": 0,
                "CamCarIdx": 1,  # Watching car 1 (not player)
                "IsOnTrack": False,
                "SessionNum": 0,
                "Lap": 3,
                "LapLastLapTime": 138.5,
                "FuelLevel": 0.0,  # Masked in spectator
                "FuelLevelPct": 0.0,
                "CarIdxLap": [3, 14],
                "CarIdxLastLapTime": [138.5, 136.2],
            },
            weekend={"SubSessionID": 77777, "TrackID": 163, "TrackName": "Spa"},
            driver_info={"Drivers": [
                {"CarIdx": 0, "UserName": "Test Driver", "CarScreenName": "Ferrari 296 GT3", "CarNumber": "64", "CarClassID": 2523, "CarClassShortName": "GT3", "CarClassColor": 0xFF0000},
                {"CarIdx": 1, "UserName": "Other Driver", "CarScreenName": "Ferrari 296 GT3", "CarNumber": "99", "CarClassID": 2523, "CarClassShortName": "GT3", "CarClassColor": 0xFF0000},
            ]},
            session_info_dict={"SessionInfo": {"Sessions": [{"SessionType": "Race"}]}},
        )
        tel, ses = b.get_telemetry_data()
        self.assertTrue(tel["isSpectating"])
        self.assertFalse(tel["fuel_data_valid"])
        self.assertIsNone(tel["fuel"])
        self.assertIsNone(tel["fuel_laps_rem"])
        self.assertIsNone(tel["fuel_time_rem"])
        self.assertEqual(tel["avg_lap_time"], 136.2)

        # Missing lap-time data -> 0.0 (never fabricated 90.0 or 125.0)
        b.ir._vars["CarIdxLastLapTime"] = [138.5, -1.0]
        b.driver_fuel_trackers = {}
        tel_nolap, _ = b.get_telemetry_data()
        self.assertEqual(tel_nolap["avg_lap_time"], 0.0)

        # log_completed_lap must reject spectator frames
        b.check_session_init(ses["sid"], tel, ses)
        b.log_completed_lap(14, 136.2, tel)
        self.assertEqual(len(b.race_log["laps"]), 0)

        # Returning to player car on track resumes real player lap recording
        b.ir._vars["CamCarIdx"] = 0
        b.ir._vars["IsOnTrack"] = True
        b.ir._vars["FuelLevel"] = 64.5
        tel_p, _ = b.get_telemetry_data()
        self.assertFalse(tel_p["isSpectating"])
        self.assertTrue(tel_p["fuel_data_valid"])
        self.assertEqual(tel_p["fuel"], 64.5)
        b.log_completed_lap(3, 138.5, tel_p)
        self.assertEqual(len(b.race_log["laps"]), 1)


if __name__ == "__main__":
    unittest.main()
