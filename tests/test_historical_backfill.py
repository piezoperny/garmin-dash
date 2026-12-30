"""
tests/test_historical_backfill.py
Unit tests for full-history discovery, GPX XML parsing, raw_YYYY.zip GPS extraction,
Garmin API GPS backfill, gps_checked caching, and graceful rate-limit checkpointing.
"""

from __future__ import annotations

import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from src.ingestion.garmin_client import GarminRateLimitError
from src.ingestion.sync import (
    SyncManifest,
    backfill_historical_activities_and_gps,
    parse_gpx_bytes,
)


SAMPLE_GPX = b"""<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Garmin" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>Mountain Hike</name>
    <trkseg>
      <trkpt lat="45.80010" lon="8.80020"><ele>410.5</ele></trkpt>
      <trkpt lat="45.80500" lon="8.80500"><ele>520.0</ele></trkpt>
      <trkpt lat="45.81000" lon="8.81000"><ele>640.2</ele></trkpt>
    </trkseg>
  </trk>
</gpx>
"""


class _FakeVault:
    def __init__(self, work_dir: Path, stream_years: Optional[List[str]] = None):
        self.work_dir = work_dir
        self.storage_client = None
        self._years = stream_years or []

    def list_remote_stream_years(self) -> List[str]:
        return list(self._years)

    def local_raw_zip_path(self, year: str) -> Path:
        return self.work_dir / f"raw_{year}.zip"


class _FakeGarmin:
    def __init__(
        self,
        all_activities: Optional[List[Dict[str, Any]]] = None,
        details_by_id: Optional[Dict[str, Dict[str, Any]]] = None,
        gpx_by_id: Optional[Dict[str, bytes]] = None,
        rate_limit_on_id: Optional[str] = None,
    ):
        self._all = all_activities or []
        self._details = details_by_id or {}
        self._gpx = gpx_by_id or {}
        self._rate_limit_on_id = rate_limit_on_id
        self.detail_calls: List[str] = []

    def get_all_activities(self) -> List[Dict[str, Any]]:
        return list(self._all)

    def get_activity_details(
        self,
        activity_id: str,
        include_extended_details: bool = True,
        gps_only: bool = False,
    ) -> Optional[Dict[str, Any]]:
        if self._rate_limit_on_id and str(activity_id) == str(self._rate_limit_on_id):
            raise GarminRateLimitError("429 Too Many Requests")
        self.detail_calls.append(str(activity_id))
        return self._details.get(str(activity_id), {})

    def download_gpx_file(self, activity_id: str) -> Optional[bytes]:
        return self._gpx.get(str(activity_id))


class TestHistoricalBackfill(unittest.TestCase):
    def test_parse_gpx_bytes_valid_and_invalid(self):
        track = parse_gpx_bytes(SAMPLE_GPX)
        self.assertIsNotNone(track)
        assert track is not None
        self.assertEqual(len(track["points"]), 3)
        self.assertAlmostEqual(track["points"][0][0], 45.8001, places=4)
        self.assertAlmostEqual(track["points"][0][2], 410.5, places=1)
        self.assertTrue(isinstance(track["polyline"], str) and len(track["polyline"]) > 4)
        self.assertEqual(len(track["bounds"]), 2)

        self.assertIsNone(parse_gpx_bytes(b""))
        self.assertIsNone(parse_gpx_bytes(b"<gpx><trk><trkseg></trkseg></trk></gpx>"))
        self.assertIsNone(parse_gpx_bytes(b"not xml at all"))

    def test_backfill_discovers_missing_history_and_enriches_gps_from_zip_and_api(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            local_streams = tmp_path / "streams"
            local_streams.mkdir(parents=True, exist_ok=True)

            # Create raw_2025.zip containing GPX for act_zip
            with zipfile.ZipFile(tmp_path / "raw_2025.zip", "w") as zf:
                zf.writestr("act_zip.gpx", SAMPLE_GPX)

            vault = _FakeVault(tmp_path, stream_years=["2025"])
            manifest = SyncManifest(synced_activity_ids=["act_zip", "act_api", "act_indoor", "act_checked"])

            existing_acts_map: Dict[str, Dict[str, Any]] = {
                "act_zip": {
                    "id": "act_zip",
                    "start_time": "2025-06-10T08:00:00Z",
                    "sport": "hiking",
                    "distance_meters": 12000.0,
                    "duration_seconds": 7200,
                },
                "act_api": {
                    "id": "act_api",
                    "start_time": "2025-05-12T08:00:00Z",
                    "sport": "cycling",
                    "distance_meters": 45000.0,
                    "duration_seconds": 5400,
                },
                "act_nogps": {
                    "id": "act_nogps",
                    "start_time": "2025-04-01T08:00:00Z",
                    "sport": "running",
                    "distance_meters": 5000.0,
                    "duration_seconds": 1500,
                },
                "act_indoor": {
                    "id": "act_indoor",
                    "start_time": "2025-03-01T08:00:00Z",
                    "sport": "strength",
                    "raw_activity_type": "strength_training",
                    "distance_meters": 0.0,
                    "duration_seconds": 3600,
                },
                "act_checked": {
                    "id": "act_checked",
                    "start_time": "2025-02-01T08:00:00Z",
                    "sport": "running",
                    "distance_meters": 6000.0,
                    "duration_seconds": 1800,
                },
            }

            streams_by_year: Dict[str, Dict[str, Any]] = {
                "2025": {
                    "act_zip": {"id": "act_zip", "gps_track": None},
                    "act_api": {"id": "act_api", "gps_track": None},
                    "act_nogps": {"id": "act_nogps", "gps_track": None},
                    "act_checked": {"id": "act_checked", "gps_track": None, "gps_checked": True},
                }
            }
            dirty_years: Set[str] = set()

            def _get_year(yr: str) -> Dict[str, Any]:
                return streams_by_year.setdefault(yr, {})

            garmin = _FakeGarmin(
                all_activities=[
                    {
                        "activityId": "act_2023_old",
                        "activityName": "Old 2023 Peak",
                        "activityType": {"typeKey": "hiking"},
                        "startTimeGMT": "2023-08-15 07:30:00",
                        "duration": 10800,
                        "distance": 15000.0,
                        "elevationGain": 1100,
                    }
                ],
                details_by_id={
                    "act_2023_old": {
                        "geoPolylineDTO": {
                            "polyline": [
                                {"lat": 46.01, "lon": 9.21, "altitude": 800.0},
                                {"lat": 46.02, "lon": 9.22, "altitude": 1100.0},
                            ]
                        }
                    },
                    "act_api": {
                        "geoPolylineDTO": {
                            "polyline": [
                                {"lat": 45.60, "lon": 8.85, "altitude": 210.0},
                                {"lat": 45.62, "lon": 8.87, "altitude": 240.0},
                            ]
                        }
                    },
                    "act_nogps": {},
                },
            )

            stats = backfill_historical_activities_and_gps(
                garmin_client=garmin,
                parquet_vault=vault,
                manifest=manifest,
                existing_acts_map=existing_acts_map,
                streams_by_year=streams_by_year,
                dirty_years=dirty_years,
                local_streams_dir=local_streams,
                get_vault_year_streams=_get_year,
                backfill_history=True,
                backfill_gps=True,
                batch_limit=50,
                throttle_seconds=0.0,
            )

            self.assertEqual(stats["discovered_new"], 1)
            self.assertEqual(stats["gps_enriched_zip"], 1)
            self.assertEqual(stats["gps_enriched_api"], 1)
            self.assertEqual(stats["confirmed_no_gps"], 1)

            # Old 2023 activity discovered and indexed with GPS
            self.assertIn("act_2023_old", existing_acts_map)
            self.assertIn("2023", dirty_years)
            self.assertIsNotNone(streams_by_year["2023"]["act_2023_old"]["gps_track"])

            # Zip activity enriched with 0 Garmin API calls
            self.assertNotIn("act_zip", garmin.detail_calls)
            self.assertIsNotNone(streams_by_year["2025"]["act_zip"]["gps_track"])

            # API activity enriched
            self.assertIn("act_api", garmin.detail_calls)
            self.assertIsNotNone(streams_by_year["2025"]["act_api"]["gps_track"])

            # GPS-less activity marked gps_checked=True so future runs skip it
            self.assertTrue(streams_by_year["2025"]["act_nogps"].get("gps_checked"))

            # Indoor and already-checked activities were skipped
            self.assertNotIn("act_indoor", garmin.detail_calls)
            self.assertNotIn("act_checked", garmin.detail_calls)

    def test_backfill_gracefully_checkpoints_on_rate_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            local_streams = tmp_path / "streams"
            local_streams.mkdir(parents=True, exist_ok=True)
            vault = _FakeVault(tmp_path, stream_years=["2025"])
            manifest = SyncManifest()

            existing_acts_map = {
                "a1": {"id": "a1", "start_time": "2025-10-02T08:00:00Z", "sport": "running", "distance_meters": 5000.0},
                "a2": {"id": "a2", "start_time": "2025-10-01T08:00:00Z", "sport": "running", "distance_meters": 5000.0},
            }
            streams_by_year = {
                "2025": {
                    "a1": {"id": "a1", "gps_track": None},
                    "a2": {"id": "a2", "gps_track": None},
                }
            }
            dirty_years: Set[str] = set()
            garmin = _FakeGarmin(
                details_by_id={
                    "a1": {
                        "geoPolylineDTO": {
                            "polyline": [
                                {"lat": 45.60, "lon": 8.85},
                                {"lat": 45.61, "lon": 8.86},
                            ]
                        }
                    }
                },
                rate_limit_on_id="a2",
            )

            stats = backfill_historical_activities_and_gps(
                garmin_client=garmin,
                parquet_vault=vault,
                manifest=manifest,
                existing_acts_map=existing_acts_map,
                streams_by_year=streams_by_year,
                dirty_years=dirty_years,
                local_streams_dir=local_streams,
                get_vault_year_streams=lambda yr: streams_by_year.setdefault(yr, {}),
                backfill_history=False,
                backfill_gps=True,
                batch_limit=50,
                throttle_seconds=0.0,
            )

            self.assertEqual(stats["rate_limited"], 1)
            self.assertEqual(stats["gps_enriched_api"], 1)
            self.assertEqual(stats["remaining_missing_gps"], 1)
            self.assertIsNotNone(streams_by_year["2025"]["a1"]["gps_track"])
            self.assertIn("2025", dirty_years)


if __name__ == "__main__":
    unittest.main()
