import os
import sys
import unittest

import irsdk

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "telemetry-app"))
import bridge_logic  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__))))
from test_phase3_10_1_data_integrity import FakeIRSDK, _new_test_bridge  # noqa: E402


def _make_ir(
    *,
    lap=1,
    fuel=100.0,
    on_pit_road=False,
    surface=irsdk.TrkLoc.on_track,
    session_flags=0,
    subsession_id=99001,
    session_num=0,
    session_type="Race",
    player_idx=0,
    cam_idx=0,
    is_on_track=True,
    last_lap_time=138.0,
):
    return FakeIRSDK(
        vars_dict={
            "PlayerCarIdx": player_idx,
            "CamCarIdx": cam_idx,
            "IsOnTrack": is_on_track,
            "SessionNum": session_num,
            "Lap": lap,
            "FuelLevel": fuel,
            "LapLastLapTime": last_lap_time,
            "CarIdxLap": [lap, lap],
            "CarIdxOnPitRoad": [on_pit_road, False],
            "CarIdxTrackSurface": [surface, irsdk.TrkLoc.on_track],
            "SessionFlags": session_flags,
        },
        weekend={"SubSessionID": subsession_id, "TrackID": 163, "TrackName": "Spa"},
        driver_info={
            "Drivers": [
                {
                    "CarIdx": 0,
                    "UserName": "Test Driver",
                    "CarScreenName": "Ferrari 296 GT3",
                    "CarNumber": "64",
                    "CarClassID": 2523,
                    "CarClassShortName": "GT3",
                    "CarClassColor": 0xFF0000,
                },
                {
                    "CarIdx": 1,
                    "UserName": "Other Driver",
                    "CarScreenName": "Ferrari 296 GT3",
                    "CarNumber": "65",
                    "CarClassID": 2523,
                    "CarClassShortName": "GT3",
                    "CarClassColor": 0x00FF00,
                },
            ]
        },
        session_info_dict={"SessionInfo": {"Sessions": [{"SessionType": session_type}]}},
    )


class TestPhase31023LapClassification(unittest.TestCase):
    def test_valid_fuel_at_lap_crossing(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=100.0)
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)

        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        b.ir._vars["FuelLevel"] = 97.0
        tel2, _ = b.get_telemetry_data()
        self.assertTrue(tel2["fuel_data_valid"])
        self.assertTrue(tel2["pit_caution_valid"])
        self.assertFalse(tel2["lap_had_pit"])
        self.assertFalse(tel2["lap_had_caution"])
        b.log_completed_lap(1, 138.0, tel2)
        self.assertEqual(len(b.race_log["laps"]), 1)
        self.assertEqual(b.race_log["laps"][0]["fuel_used"], 3.0)
        self.assertFalse(b.race_log["laps"][0]["is_pit_lap"])
        self.assertFalse(b.race_log["laps"][0]["is_caution_lap"])

    def test_missing_fuel_at_lap_crossing_and_fuel_returning_after(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=100.0)
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)

        # Lap 1 had pit road, then fuel drops out at lap 2 crossing
        b.ir._vars["CarIdxOnPitRoad"] = [True, False]
        b.get_telemetry_data()
        b.ir._vars["CarIdxOnPitRoad"] = [False, False]
        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        b.ir._vars["FuelLevel"] = None
        tel2, _ = b.get_telemetry_data()
        self.assertFalse(tel2["fuel_data_valid"])
        self.assertIsNone(tel2["fuel"])
        self.assertTrue(tel2["pit_caution_valid"])
        self.assertTrue(tel2["lap_had_pit"])
        self.assertFalse(tel2["lap_had_caution"])
        b.log_completed_lap(1, 145.0, tel2)
        self.assertTrue(b.race_log["laps"][0]["is_pit_lap"])
        self.assertFalse(b.race_log["laps"][0]["fuel_valid"])
        self.assertIsNone(b.race_log["laps"][0]["fuel_level"])

        # Fuel returns immediately after lap 2 crossing (still on lap 2), under caution for lap 2
        b.ir._vars["FuelLevel"] = 94.0
        b.ir._vars["SessionFlags"] = bridge_logic.FLAG_CAUTION
        tel2_ret, _ = b.get_telemetry_data()
        # Completed lap 1 flags must remain unchanged; lap 2 caution accumulates for lap 2
        self.assertTrue(tel2_ret["lap_had_pit"])
        self.assertFalse(tel2_ret["lap_had_caution"])

        # Crossing to lap 3 with valid fuel -> lap 2 gets caution=True, pit=False, and no bogus 2-lap consumption
        b.ir._vars["SessionFlags"] = 0
        b.ir._vars["Lap"] = 3
        b.ir._vars["CarIdxLap"] = [3, 3]
        b.ir._vars["FuelLevel"] = 91.0
        tel3, _ = b.get_telemetry_data()
        self.assertFalse(tel3["lap_had_pit"])
        self.assertTrue(tel3["lap_had_caution"])
        b.log_completed_lap(2, 160.0, tel3)
        self.assertFalse(b.race_log["laps"][1]["is_pit_lap"])
        self.assertTrue(b.race_log["laps"][1]["is_caution_lap"])
        tracker = next(iter(b.driver_fuel_trackers.values()))
        self.assertEqual(tracker["lap_consumptions"], [])

    def test_missing_fuel_over_multiple_consecutive_laps(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=None)
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)

        # Lap 1: caution, missing fuel
        b.ir._vars["SessionFlags"] = bridge_logic.FLAG_CAUTION
        b.get_telemetry_data()
        b.ir._vars["SessionFlags"] = 0
        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        tel2, _ = b.get_telemetry_data()
        b.log_completed_lap(1, 155.0, tel2)

        # Lap 2: pit, missing fuel
        b.ir._vars["CarIdxOnPitRoad"] = [True, False]
        b.get_telemetry_data()
        b.ir._vars["CarIdxOnPitRoad"] = [False, False]
        b.ir._vars["Lap"] = 3
        b.ir._vars["CarIdxLap"] = [3, 3]
        tel3, _ = b.get_telemetry_data()
        b.log_completed_lap(2, 165.0, tel3)

        # Lap 3: clean green, missing fuel
        b.ir._vars["Lap"] = 4
        b.ir._vars["CarIdxLap"] = [4, 4]
        tel4, _ = b.get_telemetry_data()
        b.log_completed_lap(3, 138.0, tel4)

        laps = b.race_log["laps"]
        self.assertEqual([l["lap_num"] for l in laps], [1, 2, 3])
        self.assertEqual([(l["is_pit_lap"], l["is_caution_lap"], l["fuel_valid"], l["fuel_level"]) for l in laps], [
            (False, True, False, None),
            (True, False, False, None),
            (False, False, False, None),
        ])

    def test_pit_approach_lane_stall_exit_with_missing_fuel(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=None, on_pit_road=False, surface=irsdk.TrkLoc.on_track)
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)

        # Pit approach (TrkLoc.aproaching_pits == 2) is NOT pit lane / stall
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.aproaching_pits, irsdk.TrkLoc.on_track]
        tel_app, _ = b.get_telemetry_data()
        self.assertFalse(tel_app["lap_had_pit"])

        # Cross lap 1 -> 2 clean after pit approach only
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.on_track, irsdk.TrkLoc.on_track]
        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        tel2, _ = b.get_telemetry_data()
        self.assertFalse(tel2["lap_had_pit"])
        b.log_completed_lap(1, 139.0, tel2)
        self.assertFalse(b.race_log["laps"][0]["is_pit_lap"])

        # Pit entry coinciding with missing fuel -> pit lane then pit stall then pit exit
        b.ir._vars["CarIdxOnPitRoad"] = [True, False]
        b.get_telemetry_data()
        b.ir._vars["CarIdxOnPitRoad"] = [False, False]
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.in_pit_stall, irsdk.TrkLoc.on_track]
        b.get_telemetry_data()
        b.ir._vars["CarIdxTrackSurface"] = [irsdk.TrkLoc.on_track, irsdk.TrkLoc.on_track]
        b.get_telemetry_data()

        tracker = next(iter(b.driver_fuel_trackers.values()))
        self.assertEqual(tracker["stint_start_lap"], 2)

        b.ir._vars["Lap"] = 3
        b.ir._vars["CarIdxLap"] = [3, 3]
        tel3, _ = b.get_telemetry_data()
        self.assertTrue(tel3["lap_had_pit"])
        b.log_completed_lap(2, 172.0, tel3)
        self.assertTrue(b.race_log["laps"][1]["is_pit_lap"])

    def test_caution_ending_at_lap_crossing(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=80.0, session_flags=0)
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)

        # Caution active during lap 1
        b.ir._vars["SessionFlags"] = bridge_logic.FLAG_CAUTION_WAVING
        b.get_telemetry_data()

        # Caution ends on exact lap 2 crossing tick
        b.ir._vars["SessionFlags"] = 0
        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        b.ir._vars["FuelLevel"] = 78.5
        tel2, _ = b.get_telemetry_data()
        self.assertTrue(tel2["lap_had_caution"])
        b.log_completed_lap(1, 162.0, tel2)
        self.assertTrue(b.race_log["laps"][0]["is_caution_lap"])

        # Lap 3 green crossing must be clean
        b.ir._vars["Lap"] = 3
        b.ir._vars["CarIdxLap"] = [3, 3]
        b.ir._vars["FuelLevel"] = 75.5
        tel3, _ = b.get_telemetry_data()
        self.assertFalse(tel3["lap_had_caution"])
        b.log_completed_lap(2, 138.0, tel3)
        self.assertFalse(b.race_log["laps"][1]["is_caution_lap"])

    def test_duplicate_telemetry_frames_record_each_lap_once(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=None, session_flags=0)
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)

        b.ir._vars["SessionFlags"] = bridge_logic.FLAG_CAUTION
        b.get_telemetry_data()

        b.ir._vars["SessionFlags"] = 0
        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        for _ in range(3):
            tel_dup, _ = b.get_telemetry_data()
            self.assertTrue(tel_dup["lap_had_caution"])
            b.log_completed_lap(1, 150.0, tel_dup)

        self.assertEqual(len(b.race_log["laps"]), 1)
        self.assertEqual(b.race_log["laps"][0]["lap_num"], 1)
        self.assertTrue(b.race_log["laps"][0]["is_caution_lap"])

    def test_session_transition_during_missing_fuel(self):
        b = _new_test_bridge()
        b.ir = _make_ir(lap=1, fuel=None, on_pit_road=True, subsession_id=99001, session_num=0, session_type="Practice")
        tel1, ses1 = b.get_telemetry_data()
        b.check_session_init(ses1["sid"], tel1, ses1)
        self.assertTrue(tel1["lap_had_pit"])

        # Transition to Race session while fuel is still missing
        b.ir = _make_ir(lap=1, fuel=None, on_pit_road=False, subsession_id=99001, session_num=1, session_type="Race")
        tel2, ses2 = b.get_telemetry_data()
        b.check_session_init(ses2["sid"], tel2, ses2)

        # Trackers were reset on session init; evaluate fresh frame in new session
        tel2_fresh, _ = b.get_telemetry_data()
        self.assertFalse(tel2_fresh["lap_had_pit"])
        self.assertFalse(tel2_fresh["lap_had_caution"])
        self.assertEqual(b.race_log["laps"], [])

    def test_spectator_mode_isolated_and_does_not_log_laps(self):
        b = _new_test_bridge()
        # Spectator: CamCarIdx != PlayerCarIdx (and player not on track)
        b.ir = _make_ir(lap=1, fuel=None, on_pit_road=True, session_flags=bridge_logic.FLAG_CAUTION, player_idx=0, cam_idx=1, is_on_track=False)
        tel, ses = b.get_telemetry_data()
        b.check_session_init(ses["sid"], tel, ses)
        self.assertTrue(tel["isSpectating"])
        self.assertFalse(tel["lap_had_pit"])
        self.assertFalse(tel["lap_had_caution"])
        self.assertFalse(tel["pit_caution_valid"])

        b.ir._vars["Lap"] = 2
        b.ir._vars["CarIdxLap"] = [2, 2]
        tel2, _ = b.get_telemetry_data()
        b.log_completed_lap(1, 140.0, tel2)
        self.assertEqual(b.race_log["laps"], [])


if __name__ == "__main__":
    unittest.main()
