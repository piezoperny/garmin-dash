import unittest
from src.ingestion.mock_generator import (
    POWER_CURVE_DURATIONS,
    compile_rollup,
    compute_power_curve,
    compute_threshold_trends,
)


class TestPowerCurveAndThresholdTrends(unittest.TestCase):
    def test_power_curve_variable_intervals_and_pause_zeroing(self):
        # Ride 1: 120s long with 1s sampling, strong 5s sprint (800W) and 60s effort (400W)
        times_1 = list(range(0, 121))
        power_1 = [200.0] * 121
        for i in range(10, 70):
            power_1[i] = 400.0
        for i in range(20, 25):
            power_1[i] = 800.0

        # Ride 2: 1800s long with 2s sampling + a 60s coffee-stop pause (dt=60s > 15s)
        times_2 = []
        power_2 = []
        t = 0
        for _ in range(450):  # 0..900s at 300W
            times_2.append(t)
            power_2.append(300.0)
            t += 2
        t += 60  # 60-second recording pause -> should be 0W, not 300W
        for _ in range(450):  # 960..1860s at 300W
            times_2.append(t)
            power_2.append(300.0)
            t += 2

        # Ride 3: Summary-only cycling ride without telemetry_stream.power (must be ignored by power curve)
        acts = [
            {
                "id": "r1",
                "date": "2026-12-20T08:00:00Z",
                "start_time": "2026-12-20T08:00:00Z",
                "sport": "cycling",
                "title": "Sprint Intervals",
                "duration_seconds": 120,
                "avg_power": 300,
                "telemetry_stream": {"time": times_1, "power": power_1},
            },
            {
                "id": "r2",
                "date": "2026-08-01T08:00:00Z",
                "start_time": "2026-08-01T08:00:00Z",
                "sport": "cycling",
                "title": "Summer Tempo",
                "duration_seconds": 1860,
                "avg_power": 300,
                "telemetry_stream": {"time": times_2, "power": power_2},
            },
            {
                "id": "r3",
                "date": "2026-12-21T08:00:00Z",
                "start_time": "2026-12-21T08:00:00Z",
                "sport": "cycling",
                "title": "Summary Only Ride",
                "duration_seconds": 3600,
                "avg_power": 999,
            },
        ]

        pc = compute_power_curve(acts)
        self.assertTrue(pc["has_data"])
        self.assertEqual(pc["durations"], [d for d, _ in POWER_CURVE_DURATIONS])
        self.assertEqual(pc["labels"], [lbl for _, lbl in POWER_CURVE_DURATIONS])

        all_map = {p["label"]: p for p in pc["windows"]["all_time"]}
        w30_map = {p["label"]: p for p in pc["windows"]["30d"]}

        # 5s peak from Sprint Intervals = 800W
        self.assertEqual(all_map["5s"]["watts"], 800)
        self.assertEqual(all_map["5s"]["activity_title"], "Sprint Intervals")
        self.assertEqual(all_map["5s"]["date"], "2026-12-20")

        # 1m peak from Sprint Intervals = (5*800 + 55*400) / 60 = 433.3 -> 433W
        self.assertEqual(all_map["1m"]["watts"], 433)

        # 20m (1200s) peak from Summer Tempo includes the 62s pause (898..960s @ 0W)
        # Best 1200s window covers 1138s @ 300W + 62s @ 0W => 284.5W -> 284W
        self.assertEqual(all_map["20m"]["watts"], 284)
        self.assertEqual(all_map["20m"]["activity_title"], "Summer Tempo")

        # 1h peak must be None (no stream >= 3600s; summary-only ride r3 is ignored)
        self.assertIsNone(all_map["1h"]["watts"])

        # 30d window includes r1 (2026-12-20) but not r2 (2026-08-01)
        self.assertEqual(w30_map["5s"]["watts"], 800)
        self.assertIsNone(w30_map["20m"]["watts"])

    def test_rolling_threshold_trends_evolve_over_time(self):
        # Two cycling rides 100 days apart with increasing power, plus marathon run with higher HR
        acts = [
            {
                "id": "c_early",
                "date": "2026-08-01T08:00:00Z",
                "sport": "cycling",
                "duration_seconds": 3600,
                "avg_power": 240,
                "avg_hr": 160,
            },
            {
                "id": "run_marathon",
                "date": "2026-11-01T08:00:00Z",
                "sport": "running",
                "duration_seconds": 12000,
                "avg_hr": 176,
            },
            {
                "id": "c_recent",
                "date": "2026-12-15T08:00:00Z",
                "sport": "cycling",
                "duration_seconds": 3600,
                "avg_power": 290,
                "avg_hr": 168,
            },
        ]
        wellness = {
            "daily": [
                {"date": "2026-08-01", "vo2max_running": 51.0, "vo2max_cycling": 48.0},
                {"date": "2026-11-01", "vo2max_running": 55.2, "vo2max_cycling": 49.5},
                {"date": "2026-12-15", "vo2max_running": 55.0, "vo2max_cycling": 53.4},
            ],
            "current": {"weight_kg": 72.0},
        }

        trends = compute_threshold_trends(acts, wellness=wellness)
        self.assertGreater(len(trends), 5)

        first = trends[0]
        last = trends[-1]

        # FTP evolved from ~228W (240*0.95) to ~276W (290*0.95)
        self.assertEqual(first["cycling_ftp"], 228)
        self.assertEqual(last["cycling_ftp"], 276)
        self.assertGreater(last["cycling_ftp"], first["cycling_ftp"])

        # Unified LTHR evolved from ~152 bpm (160*0.95) to ~167 bpm (176*0.95 from marathon)
        self.assertEqual(first["lthr"], 152)
        self.assertEqual(last["lthr"], 167)
        self.assertGreater(last["lthr"], first["lthr"])

        # Running and Cycling VO2max are tracked separately
        self.assertEqual(first["vo2max_running"], 51.0)
        self.assertEqual(first["vo2max_cycling"], 48.0)
        self.assertEqual(last["vo2max_running"], 55.0)
        self.assertEqual(last["vo2max_cycling"], 53.4)

    def test_compile_rollup_excludes_pace_zones_and_includes_power_curve(self):
        rollup = compile_rollup(
            [
                {
                    "id": "c1",
                    "date": "2026-12-15T08:00:00Z",
                    "start_time": "2026-12-15T08:00:00Z",
                    "sport": "cycling",
                    "title": "Threshold Ride",
                    "duration_seconds": 1800,
                    "moving_time_seconds": 1800,
                    "distance_meters": 15000.0,
                    "avg_hr": 165,
                    "max_hr": 182,
                    "avg_power": 270,
                    "telemetry_stream": {
                        "time": list(range(0, 1801, 5)),
                        "power": [270.0] * 361,
                        "hr": [165] * 361,
                    },
                }
            ],
            wellness={"daily": [{"date": "2026-12-15", "vo2max_cycling": 53.0}], "current": {"weight_kg": 70.0}},
        )
        physio = rollup["physiological"]
        self.assertNotIn("pace_zones", physio)
        self.assertNotIn("pace_zones_estimated", physio)
        self.assertIn("power_curve", physio)
        self.assertTrue(physio["power_curve"]["has_data"])
        self.assertIn("threshold_trends", physio)
        self.assertGreaterEqual(len(physio["threshold_trends"]), 1)
        self.assertEqual(physio["threshold_trends"][-1]["vo2max_cycling"], 53.0)


if __name__ == "__main__":
    unittest.main()
