import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'telemetry-app'))

from bridge_logic import (
    FLAG_CAUTION,
    FLAG_CAUTION_WAVING,
    resolve_fuel_capacity,
    update_driver_fuel_tracker,
)


def make_tracker(
    *,
    last_lap=1,
    last_fuel=100.0,
    fuel_is_estimated=False,
    is_on_pit_road=False,
    lap_consumptions=None,
):
    return {
        'car_idx': 0,
        'car_num': '64',
        'driver_name': 'Test Driver',
        'last_fuel': last_fuel,
        'estimated_fuel': last_fuel,
        'fuel_is_estimated': fuel_is_estimated,
        'last_lap': last_lap,
        'last_lap_time': 138.0,
        'stint_start_lap': last_lap,
        'is_on_pit_road': is_on_pit_road,
        'lap_had_pit': bool(is_on_pit_road),
        'lap_had_caution': False,
        'lap_consumptions': list(lap_consumptions) if lap_consumptions is not None else [],
        'lap_times': [],
        'refuel_events': [],
        'last_update_ts': 0.0,
    }


class TestTelemetryFuel(unittest.TestCase):
    def test_tank_capacity_uses_driver_info_first(self):
        cap = resolve_fuel_capacity(
            {'DriverCarFuelMaxLtr': 104.0},
            target_car_str='ferrari 296 gt3',
            car_setup_snap={'fuel_capacity': 115.0},
            is_spectating=False,
        )
        self.assertEqual(cap, 104.0)

        # Fallback to class heuristic when spectating or DriverCarFuelMaxLtr absent
        cap_spec = resolve_fuel_capacity(
            {'DriverCarFuelMaxLtr': 104.0},
            target_car_str='dallara p217 lmp2',
            car_setup_snap=None,
            is_spectating=True,
        )
        self.assertEqual(cap_spec, 75.0)

    def test_normal_racing_records_clean_laps_only(self):
        tr = make_tracker(last_lap=1, last_fuel=100.0, fuel_is_estimated=False)
        for idx, (lap, fuel) in enumerate([(2, 96.8), (3, 93.7), (4, 90.5)], start=1):
            res = update_driver_fuel_tracker(
                tr,
                target_lap=lap,
                target_fuel=fuel,
                target_last_lap=138.2,
                fuel_capacity=104.0,
                default_burn=3.0,
                fuel_is_estimated=False,
                fuel_data_valid=True,
                is_on_pit_road=False,
                session_flags=0,
                now_ts=100.0 + idx,
            )
            self.assertEqual(res, fuel)

        self.assertEqual(tr['lap_consumptions'], [3.2, 3.1, 3.2])
        self.assertEqual(len(tr['lap_times']), 3)

    def test_drive_through_does_not_overwrite_live_fuel_or_pollute_avg(self):
        tr = make_tracker(
            last_lap=5,
            last_fuel=60.0,
            fuel_is_estimated=False,
            lap_consumptions=[3.1, 3.2, 3.1],
        )
        # Enter pit road on lap 5
        update_driver_fuel_tracker(
            tr,
            target_lap=5,
            target_fuel=58.5,
            target_last_lap=138.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=True,
            session_flags=0,
        )
        # Exit pit road on lap 6 without refueling
        res = update_driver_fuel_tracker(
            tr,
            target_lap=6,
            target_fuel=56.2,
            target_last_lap=154.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
            session_flags=0,
        )
        self.assertEqual(res, 56.2)
        self.assertEqual(tr['last_fuel'], 56.2)
        self.assertEqual(tr['stint_start_lap'], 6)
        self.assertEqual(tr['lap_consumptions'], [3.1, 3.2, 3.1])

    def test_splash_and_dash_records_refuel_without_full_tank_overwrite(self):
        tr = make_tracker(
            last_lap=10,
            last_fuel=24.5,
            fuel_is_estimated=False,
            lap_consumptions=[3.1, 3.2, 3.1],
        )
        # Enter pit road
        update_driver_fuel_tracker(
            tr,
            target_lap=10,
            target_fuel=22.0,
            target_last_lap=138.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=True,
            session_flags=0,
        )
        # Exit pit road with +18L splash (42.5L total, NOT 104L)
        res = update_driver_fuel_tracker(
            tr,
            target_lap=11,
            target_fuel=42.5,
            target_last_lap=162.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
            session_flags=0,
        )
        self.assertEqual(res, 42.5)
        self.assertEqual(len(tr['refuel_events']), 1)
        self.assertEqual(tr['refuel_events'][0]['added'], 18.0)
        self.assertEqual(tr['lap_consumptions'], [3.1, 3.2, 3.1])

    def test_fcy_caution_lap_excluded_from_rolling_avg(self):
        tr = make_tracker(
            last_lap=7,
            last_fuel=70.0,
            fuel_is_estimated=False,
            lap_consumptions=[3.1, 3.2, 3.1],
        )
        # Caution waved mid-lap 7
        update_driver_fuel_tracker(
            tr,
            target_lap=7,
            target_fuel=69.2,
            target_last_lap=138.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
            session_flags=FLAG_CAUTION,
        )
        # Lap 8 completes under green after FCY
        update_driver_fuel_tracker(
            tr,
            target_lap=8,
            target_fuel=68.4,
            target_last_lap=185.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
            session_flags=0,
        )
        self.assertEqual(tr['lap_consumptions'], [3.1, 3.2, 3.1])

        # Also check waving caution flag
        update_driver_fuel_tracker(
            tr,
            target_lap=8,
            target_fuel=67.8,
            target_last_lap=185.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
            session_flags=FLAG_CAUTION_WAVING,
        )
        update_driver_fuel_tracker(
            tr,
            target_lap=9,
            target_fuel=66.8,
            target_last_lap=180.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
            session_flags=0,
        )
        self.assertEqual(tr['lap_consumptions'], [3.1, 3.2, 3.1])

    def test_spectator_mode_resets_estimated_fuel_on_pit_exit(self):
        tr = make_tracker(
            last_lap=12,
            last_fuel=15.0,
            fuel_is_estimated=True,
            is_on_pit_road=True,
            lap_consumptions=[2.8],
        )
        res = update_driver_fuel_tracker(
            tr,
            target_lap=13,
            target_fuel=0.0,
            target_last_lap=150.0,
            fuel_capacity=75.0,
            default_burn=2.8,
            fuel_is_estimated=True,
            fuel_data_valid=False,
            is_on_pit_road=False,
            session_flags=0,
        )
        # Pit exit resets to 75.0, then lap 12->13 transition deducts 2.8L
        self.assertEqual(res, 72.2)
        self.assertEqual(tr['estimated_fuel'], 72.2)

    def test_zero_lap_and_missed_lap_guard(self):
        tr = make_tracker(last_lap=0, last_fuel=0.0, fuel_is_estimated=False)
        update_driver_fuel_tracker(
            tr,
            target_lap=0,
            target_fuel=104.0,
            target_last_lap=-1.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
        )
        self.assertEqual(tr['last_fuel'], 104.0)
        self.assertEqual(tr['lap_consumptions'], [])

        # Jump from lap 0 -> 1 initializes last_lap=1 cleanly, then 1 -> 3 (tow/missed lap) ignored
        tr['last_lap'] = 1
        update_driver_fuel_tracker(
            tr,
            target_lap=3,
            target_fuel=97.0,
            target_last_lap=300.0,
            fuel_capacity=104.0,
            default_burn=3.0,
            fuel_is_estimated=False,
            fuel_data_valid=True,
            is_on_pit_road=False,
        )
        self.assertEqual(tr['lap_consumptions'], [])


if __name__ == '__main__':
    unittest.main()
