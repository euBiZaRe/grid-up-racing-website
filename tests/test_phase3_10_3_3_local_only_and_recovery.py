import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

import irsdk

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from test_phase3_10_1_data_integrity import FakeIRSDK, _new_test_bridge  # noqa: E402


def _make_ir(lap=1, fuel=80.0, subsession_id=77001, session_num=0, session_type="Race", track_id=163):
    return FakeIRSDK(
        vars_dict={
            "PlayerCarIdx": 0,
            "CamCarIdx": 0,
            "IsOnTrack": True,
            "SessionNum": session_num,
            "Lap": lap,
            "FuelLevel": fuel,
            "LapLastLapTime": 138.0,
            "CarIdxLap": [lap],
            "CarIdxOnPitRoad": [False],
            "CarIdxTrackSurface": [irsdk.TrkLoc.on_track],
            "SessionFlags": 0,
        },
        weekend={"SubSessionID": subsession_id, "TrackID": track_id, "TrackName": "Spa"},
        driver_info={
            "Drivers": [{
                "CarIdx": 0,
                "UserName": "Test Driver",
                "CarScreenName": "Ferrari 296 GT3",
                "CarNumber": "64",
                "CarClassID": 2523,
                "CarClassShortName": "GT3",
                "CarClassColor": 0xFF0000,
            }]
        },
        session_info_dict={"SessionInfo": {"Sessions": [{"SessionType": session_type}]}},
    )


class TestPhase31033LocalOnlyAndRecovery(unittest.TestCase):
    def test_local_only_env_resolution_and_production_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = os.path.join(tmp, "staging_config.json")
            with open(cfg, "w", encoding="utf-8") as f:
                json.dump({"localOnly": True}, f)

            # Staging mode honors localOnly without requiring Firebase credentials
            env_st = bridge_logic.resolve_firebase_environment(staging_mode=True, base_dir=tmp, environ={})
            self.assertEqual(env_st["mode"], "staging")
            self.assertTrue(env_st["local_only"])
            self.assertEqual(env_st["app_data_dir_name"], "GRiD UP Staging")

            # Production mode ignores localOnly completely
            env_prod = bridge_logic.resolve_firebase_environment(staging_mode=False, base_dir=tmp, environ={"GRIDUP_LOCAL_ONLY": "1"})
            self.assertEqual(env_prod["mode"], "production")
            self.assertFalse(env_prod["local_only"])

            # Non-boolean localOnly fails closed in staging
            with open(cfg, "w", encoding="utf-8") as f:
                json.dump({"localOnly": "yes"}, f)
            with self.assertRaises(RuntimeError):
                bridge_logic.resolve_firebase_environment(staging_mode=True, base_dir=tmp, environ={})

    def test_local_only_zero_outbound_network_calls_and_local_recording_works(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            pend_file = os.path.join(tmp, "pending_uploads.json")
            up_file = os.path.join(tmp, "uploaded_sessions.json")
            os.makedirs(race_dir, exist_ok=True)

            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir), \
                 patch.object(bridge_logic, "PENDING_UPLOADS_FILE", pend_file), \
                 patch.object(bridge_logic, "UPLOADED_SESSIONS_FILE", up_file), \
                 patch.object(bridge_logic.urllib.request, "urlopen", side_effect=AssertionError("Outbound network call attempted in local-only mode!")):
                b = _new_test_bridge()
                b.is_staging_build = True
                b.is_local_only = True
                b.firebase_project_id = "grid-up-staging-local"
                b.config["firebaseRefreshToken"] = "should_not_refresh"
                b.config["firebaseApiKey"] = "dummy_key"
                b.pending_race_logs = {"old_1": {"file": "x.json", "status": "pending", "attempts": 0, "next_retry_ts": 0}}
                b._save_pending_uploads = bridge_logic.TelemetryBridge._save_pending_uploads.__get__(b, bridge_logic.TelemetryBridge)
                b._save_uploaded_sessions = bridge_logic.TelemetryBridge._save_uploaded_sessions.__get__(b, bridge_logic.TelemetryBridge)

                # None of these may trigger urllib.request.urlopen
                b.init_firebase()
                self.assertFalse(b.has_cloud_auth())
                self.assertIsNone(b.ensure_id_token(force_refresh=True))
                b.sync_telemetry_routing()
                self.assertFalse(b.send_rtdb_payload("teams/solo/streams/x", {"a": 1}))
                self.assertIsNone(b.rtdb_get("teams/solo"))
                self.assertEqual(b.firestore_set_document_detailed("race_logs", "1", {}), (False, 0))
                self.assertIsNone(b.firestore_get_document("race_logs", "1"))
                b.check_and_apply_remote_update()
                self.assertFalse(b.process_setup_job("job_1", {"downloadUrl": "https://firebasestorage.googleapis.com/v0/b/x/o/y"}))
                self.assertEqual(b.retry_pending_uploads(), 0)

                # Local iRacing telemetry recording still works
                b.ir = _make_ir(lap=1, fuel=80.0, subsession_id=77001)
                t1, s1 = b.get_telemetry_data()
                b.check_session_init(s1["sid"], t1, s1)
                b.ir._vars["Lap"] = 2
                b.ir._vars["FuelLevel"] = 77.5
                t2, _ = b.get_telemetry_data()
                b.log_completed_lap(1, 138.0, t2)
                b.save_race_log()

                saved_file = os.path.join(race_dir, "session_77001.json")
                self.assertTrue(os.path.exists(saved_file))
                self.assertIn("77001", b.pending_race_logs)
                self.assertEqual(b.pending_race_logs["77001"]["status"], "pending")

    def test_mid_session_restart_preserves_laps_and_prevents_duplicates(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            os.makedirs(race_dir, exist_ok=True)
            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir):
                # Run 1: record laps 1 and 2, then stop
                b1 = _new_test_bridge()
                b1.ir = _make_ir(lap=1, fuel=80.0, subsession_id=88001, session_num=0, session_type="Race")
                t1, s1 = b1.get_telemetry_data()
                b1.check_session_init(s1["sid"], t1, s1)
                b1.ir._vars["Lap"] = 2
                b1.ir._vars["FuelLevel"] = 77.0
                t2, _ = b1.get_telemetry_data()
                b1.log_completed_lap(1, 138.0, t2)
                b1.ir._vars["Lap"] = 3
                b1.ir._vars["FuelLevel"] = 74.0
                t3, _ = b1.get_telemetry_data()
                b1.log_completed_lap(2, 137.5, t3)
                b1.save_race_log()

                # Run 2: restart recorder while same iRacing session is active on lap 3 -> lap 4
                b2 = _new_test_bridge()
                b2.ir = _make_ir(lap=3, fuel=74.0, subsession_id=88001, session_num=0, session_type="Race")
                t_res, s_res = b2.get_telemetry_data()
                b2.check_session_init(s_res["sid"], t_res, s_res)
                self.assertEqual([l["lap_num"] for l in b2.race_log["laps"]], [1, 2])

                # Duplicate lap 2 must not be added; lap 3 appends cleanly
                b2.log_completed_lap(2, 137.5, t_res)
                b2.ir._vars["Lap"] = 4
                b2.ir._vars["FuelLevel"] = 71.0
                t4, _ = b2.get_telemetry_data()
                b2.log_completed_lap(3, 137.0, t4)
                b2.save_race_log()

                with open(os.path.join(race_dir, "session_88001.json"), "r", encoding="utf-8") as f:
                    final_doc = json.load(f)
                self.assertEqual([l["lap_num"] for l in final_doc["laps"]], [1, 2, 3])
                self.assertEqual(final_doc["laps"][2]["fuel_used"], 3.0)

    def test_repeated_subsession_session_change_corrupt_and_v1_compatibility(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            os.makedirs(race_dir, exist_ok=True)
            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir):
                # 1. Repeated SubSessionID starting again at lap 1 -> preserves original and writes separate _rec_ file
                orig_path = os.path.join(race_dir, "session_99001.json")
                with open(orig_path, "w", encoding="utf-8") as f:
                    json.dump({
                        "session_info": {"schemaVersion": 2, "sid": "99001", "sessionNum": 0, "sessionType": "Race", "driverName": "Test Driver"},
                        "laps": [{"lap_num": 1, "lap_time": 138.0}, {"lap_num": 2, "lap_time": 137.0}],
                    }, f)
                b_rep = _new_test_bridge()
                b_rep.ir = _make_ir(lap=1, fuel=80.0, subsession_id=99001, session_num=0, session_type="Race")
                t, s = b_rep.get_telemetry_data()
                b_rep.check_session_init(s["sid"], t, s)
                self.assertEqual(b_rep.race_log["laps"], [])
                self.assertNotEqual(b_rep._active_race_log_file, orig_path)
                self.assertIn("_rec_", b_rep._active_race_log_file)

                # 2. Session number / type change uses distinct sid and never merges
                b_rep.ir = _make_ir(lap=1, fuel=80.0, subsession_id=99001, session_num=1, session_type="Qualify")
                tq, sq = b_rep.get_telemetry_data()
                self.assertEqual(sq["sid"], "99001_s1")

                # 3. Corrupt JSON preserved untouched; separate file created
                corrupt_path = os.path.join(race_dir, "session_99002.json")
                with open(corrupt_path, "w", encoding="utf-8") as f:
                    f.write("{CORRUPT_JSON")
                b_cor = _new_test_bridge()
                b_cor.ir = _make_ir(lap=2, fuel=77.0, subsession_id=99002, session_num=0, session_type="Race")
                tc, sc = b_cor.get_telemetry_data()
                b_cor.check_session_init(sc["sid"], tc, sc)
                b_cor.log_completed_lap(1, 139.0, tc)
                b_cor.save_race_log()
                with open(corrupt_path, "r", encoding="utf-8") as f:
                    self.assertEqual(f.read(), "{CORRUPT_JSON")

                # 4. Schema v1 compatibility (no schemaVersion or sessionNum)
                v1_path = os.path.join(race_dir, "session_99003.json")
                with open(v1_path, "w", encoding="utf-8") as f:
                    json.dump({
                        "session_info": {"sid": "99003", "sessionType": "Race", "driverName": "Test Driver"},
                        "laps": [{"lap_num": 1, "lap_time": 140.0, "fuel_level": 75.0, "fuel_used": 3.0}],
                    }, f)
                b_v1 = _new_test_bridge()
                b_v1.ir = _make_ir(lap=2, fuel=72.0, subsession_id=99003, session_num=0, session_type="Race")
                tv1, sv1 = b_v1.get_telemetry_data()
                b_v1.check_session_init(sv1["sid"], tv1, sv1)
                self.assertEqual(len(b_v1.race_log["laps"]), 1)

    def test_offline_ai_session_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            race_dir = os.path.join(tmp, "race_logs")
            os.makedirs(race_dir, exist_ok=True)
            with patch.object(bridge_logic, "RACE_LOGS_DIR", race_dir):
                b1 = _new_test_bridge()
                b1.ir = _make_ir(lap=1, fuel=80.0, subsession_id=-1, session_num=0, session_type="Practice", track_id=163)
                t1, s1 = b1.get_telemetry_data()
                b1.check_session_init(s1["sid"], t1, s1)
                b1.ir._vars["Lap"] = 2
                b1.ir._vars["FuelLevel"] = 77.0
                t2, _ = b1.get_telemetry_data()
                b1.log_completed_lap(1, 138.0, t2)
                b1.save_race_log()
                off_sid = s1["sid"]
                self.assertTrue(off_sid.startswith("offline_"))

                # Restart recorder during same offline session on lap 2 -> recovers same offline_sid
                b2 = _new_test_bridge()
                b2.ir = _make_ir(lap=2, fuel=77.0, subsession_id=-1, session_num=0, session_type="Practice", track_id=163)
                t_rec, s_rec = b2.get_telemetry_data()
                self.assertEqual(s_rec["sid"], off_sid)
                b2.check_session_init(s_rec["sid"], t_rec, s_rec)
                self.assertEqual([l["lap_num"] for l in b2.race_log["laps"]], [1])


if __name__ == "__main__":
    unittest.main()
