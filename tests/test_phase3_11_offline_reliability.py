import json
import os
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import irsdk

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from test_phase3_10_1_data_integrity import FakeIRSDK, _new_test_bridge  # noqa: E402


def _synthetic_ir(
    *,
    lap=1,
    fuel=80.0,
    on_pit=False,
    surface=irsdk.TrkLoc.on_track,
    flags=0,
    sub_id=55001,
    snum=0,
    stype="Race",
    driver="Synthetic Test Driver",
    cam_idx=0,
    player_idx=0,
    is_on_track=True,
):
    return FakeIRSDK(
        vars_dict={
            "PlayerCarIdx": player_idx,
            "CamCarIdx": cam_idx,
            "IsOnTrack": is_on_track,
            "SessionNum": snum,
            "Lap": lap,
            "FuelLevel": fuel,
            "LapLastLapTime": 138.0,
            "CarIdxLap": [lap, lap],
            "CarIdxOnPitRoad": [on_pit, False],
            "CarIdxTrackSurface": [surface, irsdk.TrkLoc.on_track],
            "SessionFlags": flags,
        },
        weekend={"SubSessionID": sub_id, "TrackID": 163, "TrackName": "Spa-Francorchamps"},
        driver_info={
            "Drivers": [
                {
                    "CarIdx": 0,
                    "UserName": driver,
                    "CarScreenName": "Ferrari 296 GT3",
                    "CarNumber": "64",
                    "CarClassID": 2523,
                    "CarClassShortName": "GT3",
                    "CarClassColor": 0xFF0000,
                },
                {
                    "CarIdx": 1,
                    "UserName": "Other Car Driver",
                    "CarScreenName": "Porsche 911 GT3 R (992)",
                    "CarNumber": "99",
                    "CarClassID": 2523,
                    "CarClassShortName": "GT3",
                    "CarClassColor": 0x00FF00,
                },
            ]
        },
        session_info_dict={"SessionInfo": {"Sessions": [{"SessionType": stype}]}},
    )


def _mark_synthetic(bridge, tag="phase3_11_synthetic"):
    if getattr(bridge, "race_log", None) and isinstance(bridge.race_log.get("session_info"), dict):
        bridge.race_log["session_info"]["synthetic"] = True
        bridge.race_log["session_info"]["syntheticFixture"] = tag


class TestPhase311OfflineReliability(unittest.TestCase):
    def test_fuel_conservation_and_edge_cases(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            os.makedirs(race_dir, exist_ok=True)
            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir):
                b = _new_test_bridge()
                b.is_staging_build = True
                b.is_local_only = True
                b.ir = _synthetic_ir(lap=1, fuel=60.0, sub_id=55101)
                t0, s0 = b.get_telemetry_data()
                b.check_session_init(s0["sid"], t0, s0)
                _mark_synthetic(b, "fuel_conservation")
                b.get_telemetry_data()

                # Laps 1..3: normal burn (3.0 L/lap -> 57, 54, 51)
                for lap_num, f in [(1, 57.0), (2, 54.0), (3, 51.0)]:
                    b.ir._vars["Lap"] = lap_num + 1
                    b.ir._vars["CarIdxLap"] = [lap_num + 1, lap_num + 1]
                    b.ir._vars["FuelLevel"] = f
                    t, _ = b.get_telemetry_data()
                    b.log_completed_lap(lap_num, 138.0, t)

                # Lap 4: small sensor jitter on track (+0.2L -> 51.2L) ignored as refuel and 0 burn
                b.ir._vars["Lap"] = 5
                b.ir._vars["CarIdxLap"] = [5, 5]
                b.ir._vars["FuelLevel"] = 51.2
                t4, _ = b.get_telemetry_data()
                b.log_completed_lap(4, 138.5, t4)

                # Lap 5: pit entry + refuel (+30.0L -> 81.2L) + pit exit
                b.ir._vars["CarIdxOnPitRoad"] = [True, False]
                b.get_telemetry_data()
                b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.in_pit_stall, irsdk.TrkLoc.on_track]
                b.ir._vars["FuelLevel"] = 81.2
                b.get_telemetry_data()
                b.ir._vars["CarIdxOnPitRoad"] = [False, False]
                b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.on_track, irsdk.TrkLoc.on_track]
                b.ir._vars["Lap"] = 6
                b.ir._vars["CarIdxLap"] = [6, 6]
                t5, _ = b.get_telemetry_data()
                b.log_completed_lap(5, 165.0, t5)

                # Lap 6: missing fuel (None)
                b.ir._vars["Lap"] = 7
                b.ir._vars["CarIdxLap"] = [7, 7]
                b.ir._vars["FuelLevel"] = None
                t6, _ = b.get_telemetry_data()
                b.log_completed_lap(6, 139.0, t6)

                # Lap 7: recovery (75.2L -> 6.0L over laps 6+7)
                b.ir._vars["Lap"] = 8
                b.ir._vars["CarIdxLap"] = [8, 8]
                b.ir._vars["FuelLevel"] = 75.2
                t7, _ = b.get_telemetry_data()
                b.log_completed_lap(7, 138.2, t7)

                b.save_race_log()
                with open(os.path.join(race_dir, "session_55101.json"), "r", encoding="utf-8") as f:
                    doc = json.load(f)

                self.assertTrue(doc["session_info"]["synthetic"])
                self.assertEqual(doc["summary"]["total_laps"], 7)
                self.assertAlmostEqual(doc["summary"]["fuel_used"], 15.0, places=2)
                self.assertAlmostEqual(doc["summary"]["fuel_added"], 30.0, places=2)
                self.assertTrue(doc["laps"][4]["is_pit_lap"])
                self.assertFalse(doc["laps"][5]["fuel_valid"])
                self.assertIsNone(doc["laps"][5]["fuel_level"])

    def test_trkloc_all_values_and_session_separation(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            os.makedirs(race_dir, exist_ok=True)
            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir):
                b = _new_test_bridge()
                b.is_staging_build = True
                b.is_local_only = True
                b.ir = _synthetic_ir(lap=1, fuel=50.0, sub_id=55201, snum=0, stype="Practice")
                t0, s0 = b.get_telemetry_data()
                b.check_session_init(s0["sid"], t0, s0)
                self.assertEqual(s0["sid"], "55201_s0")

                # Test every documented TrkLoc value without CarIdxOnPitRoad:
                # -1 (not_in_world), 0 (off_track), 2 (aproaching_pits), 3 (on_track) -> NOT pit
                for loc in (
                    irsdk.TrkLoc.not_in_world,
                    irsdk.TrkLoc.off_track,
                    irsdk.TrkLoc.aproaching_pits,
                    irsdk.TrkLoc.on_track,
                ):
                    b.ir._vars["CarIdxTrackSurface"] = [loc, irsdk.TrkLoc.on_track]
                    tl, _ = b.get_telemetry_data()
                    self.assertFalse(tl["lap_had_pit"], f"TrkLoc {loc} must not trigger lap_had_pit")

                # 1 (in_pit_stall) -> IS pit
                b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.in_pit_stall, irsdk.TrkLoc.on_track]
                tpit, _ = b.get_telemetry_data()
                self.assertTrue(tpit["lap_had_pit"])

                # Transition to Qualify (snum=1) and Race (snum=2) -> distinct session IDs
                b.ir._vars["SessionNum"] = 1
                b.ir.session_info_dict["SessionInfo"]["Sessions"] = [
                    {"SessionType": "Practice"},
                    {"SessionType": "Qualify"},
                    {"SessionType": "Race"},
                ]
                _, sq = b.get_telemetry_data()
                self.assertEqual(sq["sid"], "55201_s1")
                b.ir._vars["SessionNum"] = 2
                _, sr = b.get_telemetry_data()
                self.assertEqual(sr["sid"], "55201")

    def test_progressive_scale_and_stress_100_to_5000_laps(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            pend_file = os.path.join(tmp, "pending_uploads.json")
            up_file = os.path.join(tmp, "uploaded_sessions.json")
            os.makedirs(race_dir, exist_ok=True)
            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir), \
                 patch.object(bridge_logic, "PENDING_UPLOADS_FILE", pend_file), \
                 patch.object(bridge_logic, "UPLOADED_SESSIONS_FILE", up_file):
                for n_laps in (100, 500, 1000, 2000, 5000):
                    b = _new_test_bridge()
                    b.is_staging_build = True
                    b.is_local_only = True
                    b.current_stint_laps = []
                    b._save_pending_uploads = bridge_logic.TelemetryBridge._save_pending_uploads.__get__(b, bridge_logic.TelemetryBridge)
                    b._save_uploaded_sessions = bridge_logic.TelemetryBridge._save_uploaded_sessions.__get__(b, bridge_logic.TelemetryBridge)

                    sid = f"stress_{n_laps}"
                    laps = [
                        {
                            "lap_num": i,
                            "lap_time": 138.0 + (i % 5) * 0.1,
                            "fuel_level": round(100.0 - (i % 30) * 2.5, 2),
                            "fuel_used": 2.5,
                            "fuel_added": 75.0 if i % 30 == 0 else 0.0,
                            "fuel_valid": True,
                            "is_pit_lap": (i % 30 == 0),
                            "is_caution_lap": False,
                            "setup_id": "abc123def456",
                        }
                        for i in range(1, n_laps + 1)
                    ]
                    b.race_log = {
                        "uid": "",
                        "machineId": "m_synth",
                        "session_info": {
                            "schemaVersion": 2,
                            "sid": sid,
                            "sessionType": "Race",
                            "driverName": "Synthetic Driver",
                            "synthetic": True,
                            "syntheticFixture": f"stress_{n_laps}",
                        },
                        "car_setup": {"activeSetupId": "abc123def456", "setups": {"abc123def456": {"setupName": "Endurance.sto", "rawYaml": "x: 1\n" * 50}}},
                        "laps": laps,
                        "stints": [],
                        "events": [{"lap_num": i, "type": "overtake", "description": "Synthetic"} for i in range(1, min(n_laps, 600) + 1)],
                        "summary": {},
                    }

                    t_start = time.perf_counter()
                    b.save_race_log()
                    save_elapsed = time.perf_counter() - t_start

                    local_path = os.path.join(race_dir, f"session_{sid}.json")
                    self.assertTrue(os.path.exists(local_path))
                    with open(local_path, "r", encoding="utf-8") as f:
                        saved = json.load(f)
                    # Full local JSON must never be truncated
                    self.assertEqual(len(saved["laps"]), n_laps)
                    self.assertEqual(saved["laps"][0]["lap_num"], 1)
                    self.assertEqual(saved["laps"][-1]["lap_num"], n_laps)

                    # Cloud payload truncation check
                    cloud_payload = b._prepare_firestore_race_log_payload(saved)
                    if n_laps > 1000:
                        self.assertEqual(len(cloud_payload["laps"]), 1000)
                        self.assertTrue(cloud_payload["summary"]["laps_truncated"])
                        self.assertEqual(cloud_payload["summary"]["upload_completeness"], "partial")
                    else:
                        self.assertEqual(len(cloud_payload["laps"]), n_laps)
                        self.assertFalse(cloud_payload["summary"].get("laps_truncated", False))

                    self.assertLess(save_elapsed, 5.0, f"Save for {n_laps} laps took too long: {save_elapsed:.3f}s")

                # Measure queue recovery across all 5 large logs
                t_rec = time.perf_counter()
                b_rec = _new_test_bridge()
                b_rec.is_staging_build = True
                b_rec.is_local_only = True
                b_rec._save_pending_uploads = bridge_logic.TelemetryBridge._save_pending_uploads.__get__(b_rec, bridge_logic.TelemetryBridge)
                b_rec._load_pending_uploads()
                rec_elapsed = time.perf_counter() - t_rec
                self.assertEqual(len(b_rec.pending_race_logs), 5)
                self.assertLess(rec_elapsed, 5.0)

    def test_installation_upgrade_corrupt_queue_and_dpapi_preservation(self):
        with tempfile.TemporaryDirectory() as tmp:
            app_dir = os.path.join(tmp, "GRiD UP")
            leg_dir = os.path.join(tmp, "Legacy")
            os.makedirs(app_dir, exist_ok=True)
            os.makedirs(leg_dir, exist_ok=True)
            cfg_file = os.path.join(app_dir, "config.json")
            leg_cfg = os.path.join(leg_dir, "config.json")
            pend_file = os.path.join(app_dir, "pending_uploads.json")

            # Legacy plaintext refresh token migrated to DPAPI on load
            with open(leg_cfg, "w", encoding="utf-8") as f:
                json.dump({"teamId": "team_alpha", "driverName": "Matty", "firebaseRefreshToken": "tok_secret_123"}, f)
            with open(pend_file, "w", encoding="utf-8") as f:
                f.write("{CORRUPT_QUEUE")

            with patch.object(bridge_logic, "APP_DATA_DIR", app_dir), \
                 patch.object(bridge_logic, "CONFIG_FILE", cfg_file), \
                 patch.object(bridge_logic, "LEGACY_CONFIG_FILE", leg_cfg), \
                 patch.object(bridge_logic, "PENDING_UPLOADS_FILE", pend_file), \
                 patch.object(bridge_logic, "RACE_LOGS_DIR", os.path.join(app_dir, "race_logs")), \
                 patch.object(bridge_logic, "LEGACY_RACE_LOGS_DIR", os.path.join(leg_dir, "race_logs")):
                b = _new_test_bridge()
                b.is_staging_build = False
                b.load_config = bridge_logic.TelemetryBridge.load_config.__get__(b, bridge_logic.TelemetryBridge)
                b.save_config = bridge_logic.TelemetryBridge.save_config.__get__(b, bridge_logic.TelemetryBridge)
                b._load_pending_uploads = bridge_logic.TelemetryBridge._load_pending_uploads.__get__(b, bridge_logic.TelemetryBridge)
                b._save_pending_uploads = bridge_logic.TelemetryBridge._save_pending_uploads.__get__(b, bridge_logic.TelemetryBridge)
                b.load_config()
                b._load_pending_uploads()

                self.assertEqual(b.config["firebaseRefreshToken"], "tok_secret_123")
                with open(cfg_file, "r", encoding="utf-8") as f:
                    saved_cfg = json.load(f)
                self.assertTrue(str(saved_cfg["firebaseRefreshToken"]).startswith("dpapi:"))
                self.assertEqual(b.pending_race_logs, {})


if __name__ == "__main__":
    unittest.main()
