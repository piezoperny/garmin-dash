"""
tests/test_performance_formulas_backend.py

Regression test suite for backend performance parameter calculations:
1. _best_20min_power on non-1s (5s / 10s / irregular) telemetry streams
2. compute_activity_tss quadratic cycling HR-TSS without power meter & custom FTP/LTHR
3. avg_pace_sec_km using moving_time_seconds instead of elapsed duration
4. compile_rollup monthly volume/load exact float accumulation (no cumulative rounding drift)
"""

import unittest

from src.ingestion.mock_generator import compile_rollup
from src.ingestion.sync import (
    _best_20min_power,
    compute_activity_tss,
    normalize_garmin_activity,
    reprocess_canonical_activities,
)


class TestBackendPerformanceFormulas(unittest.TestCase):
    def test_best_20min_power_non_1s_sampling(self):
        """_best_20min_power must find valid 20-min windows on 5s, 10s, and irregular streams."""
        # 10-second sampled stream: 30 minutes (1800s) with 20-min effort at 260W
        times_10s = [i * 10 for i in range(181)]
        powers_10s = [260.0 if 20 <= i <= 150 else 150.0 for i in range(181)]
        best_10s = _best_20min_power(powers_10s, times_10s, dur_sec=1800)
        self.assertIsNotNone(best_10s)
        self.assertAlmostEqual(best_10s, 260.0, delta=0.5)

        # Irregular Garmin smart-recording timestamps (7s / 9s alternating)
        times_irreg = [0]
        for i in range(1, 250):
            times_irreg.append(times_irreg[-1] + (7 if i % 2 == 0 else 9))
        powers_irreg = [240.0 for _ in times_irreg]
        best_irreg = _best_20min_power(powers_irreg, times_irreg, dur_sec=times_irreg[-1])
        self.assertIsNotNone(best_irreg)
        self.assertAlmostEqual(best_irreg, 240.0, delta=0.1)

    def test_compute_activity_tss_cycling_no_power_is_quadratic(self):
        """Cycling without a power meter uses quadratic HR-TSS (not linear /145) and supports custom FTP/LTHR."""
        # 2h easy spin at 110 bpm: quadratic (110/168)^2 * 60 * 2 = 51.4 (not 83.4 linear)
        easy_tss = compute_activity_tss("cycling", 7200, avg_hr=110, avg_power=None)
        self.assertAlmostEqual(easy_tss, round(2.0 * ((110 / 168.0) ** 2) * 60.0, 1), places=1)
        self.assertLess(easy_tss, 60.0)

        # Custom FTP support
        power_tss = compute_activity_tss("cycling", 3600, avg_hr=155, avg_power=250.0, ftp=250.0)
        self.assertEqual(power_tss, 100.0)

    def test_avg_pace_uses_moving_time_not_elapsed(self):
        """Foot sport avg_pace_sec_km uses moving_time_seconds so rest stops don't distort pace."""
        # 10 km hike: 3h elapsed (10800s), 2h moving (7200s) -> 720.0 s/km (12:00/km), not 1080.0 s/km
        raw_payload = {
            "summary": {
                "activityId": "hike_pause_1",
                "activityType": {"typeKey": "hiking"},
                "startTimeGMT": "2026-09-10 08:00:00",
                "duration": 10800,
                "movingDuration": 7200,
                "distance": 10000.0,
                "averageHR": 135,
                "elevationGain": 700,
            }
        }
        norm = normalize_garmin_activity(raw_payload)
        self.assertEqual(norm["avg_pace_sec_km"], 720.0)

        reproc = reprocess_canonical_activities([norm])
        self.assertEqual(reproc[0]["avg_pace_sec_km"], 720.0)

    def test_monthly_rollup_no_cumulative_rounding_drift(self):
        """Monthly hours/km accumulate exact floats and round once (20 x 0.44h == 8.8h, not 8.0h)."""
        acts = [
            {
                "id": f"r_{i}",
                "sport": "running",
                "title": f"Run {i}",
                "start_time": f"2026-05-{(i % 28) + 1:02d}T08:00:00Z",
                "duration_seconds": 1584,  # exactly 0.44 hours
                "moving_time_seconds": 1584,
                "distance_meters": 4440.0,  # 4.44 km -> 20 * 4.44 = 88.8 km (not 88.0)
                "tss": 35.0,
                "avg_hr": 145,
            }
            for i in range(20)
        ]
        rollup = compile_rollup(acts)
        monthly = rollup["training_load"]["monthly"]
        self.assertEqual(len(monthly), 1)
        self.assertEqual(monthly[0]["running_hours"], 8.8)
        self.assertEqual(monthly[0]["run_km"], 88.8)

    def test_no_hardcoded_athlete_profile_or_zone_fabrication(self):
        """Empty/sensorless live data must return None/0 rather than hardcoded 48/54/192/280 or fake zone seconds."""
        from src.ingestion.sync import derive_athlete_profile

        profile = derive_athlete_profile([], [])
        self.assertIsNone(profile["rest_hr"])
        self.assertIsNone(profile["vo2max"])
        self.assertIsNone(profile["max_hr"])
        self.assertIsNone(profile["ftp"])
        self.assertIsNone(profile["cycling_ftp"])
        self.assertIsNone(profile["lthr"])

        # Activity with no HR, no power, no distance must not fabricate zone seconds
        sensorless_act = {
            "id": "no_sensors",
            "sport": "cycling",
            "title": "Unmonitored Spin",
            "start_time": "2026-06-01T08:00:00Z",
            "duration_seconds": 3600,
            "moving_time_seconds": 3600,
            "distance_meters": 0.0,
            "avg_hr": 0,
            "avg_power": None,
            "tss": 0.0,
        }
        rollup = compile_rollup([sensorless_act], athlete_profile=profile, wellness={"daily": [], "current": {}})
        self.assertIsNone(rollup["athlete"]["ftp"])
        self.assertIsNone(rollup["athlete"]["vo2max"])
        self.assertIsNone(rollup["athlete"]["max_hr"])
        self.assertEqual(sum(z["seconds"] for z in rollup["physiological"]["heart_rate_zones"]), 0)
        self.assertEqual(sum(z["seconds"] for z in rollup["physiological"]["power_zones"]), 0)
        self.assertNotIn("pace_zones", rollup["physiological"])
        self.assertFalse(rollup["physiological"]["power_curve"]["has_data"])


if __name__ == "__main__":
    unittest.main()
