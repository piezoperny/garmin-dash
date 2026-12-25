"""
tests/test_geo_heatmap_backend.py

Unit & integration tests for StatsHunters-style Geographic Heatmap & Explorer Tiles backend:
- Web Mercator Z14 tile math (lat_lon_to_tile_xy)
- Pre-simplification exact Z14 tile traversal
- >2 km GPS gap detection (does not falsely claim intermediate tiles, splits segments)
- Iterative Ramer-Douglas-Peucker (RDP) simplification (~12 m tolerance)
- ParquetVault.extract_geo_heatmap_payload() integration
- Encrypted geo_heatmap.enc shard round-trip decryption & AAD enforcement
"""

import base64
import gzip
import json
import tempfile
import unittest
from pathlib import Path

from src.encryption.crypto_engine import decrypt_payload, decrypt_with_key
from src.encryption.encrypt import build_and_encrypt_rollup
from src.geo.heatmap_index import (
    GEO_HEATMAP_AAD,
    build_geo_heatmap_payload,
    compute_z14_tiles,
    haversine_meters,
    lat_lon_to_tile_xy,
    rdp_simplify,
    split_track_on_gaps,
)

try:
    from src.storage.parquet_vault import ParquetVault
    DUCKDB_AVAILABLE = True
except ImportError:
    ParquetVault = None  # type: ignore[assignment]
    DUCKDB_AVAILABLE = False


class TestGeoHeatmapBackend(unittest.TestCase):
    def test_lat_lon_to_tile_xy_known_coords(self):
        """Web Mercator Z14 coordinates match Slippy Map / StatsHunters grid."""
        # Prime meridian / Equator -> exact center of Z14 grid (8192, 8192)
        self.assertEqual(lat_lon_to_tile_xy(0.0, 0.0, zoom=14), (8192, 8192))

        # Chamonix (45.9237, 6.8694) at Z14
        x, y = lat_lon_to_tile_xy(45.9237, 6.8694, zoom=14)
        self.assertEqual((x, y), (8504, 5833))

        # Polar clamping must stay within [0, 2^14 - 1]
        _, y_north = lat_lon_to_tile_xy(89.9, 0.0, zoom=14)
        _, y_south = lat_lon_to_tile_xy(-89.9, 0.0, zoom=14)
        self.assertGreaterEqual(y_north, 0)
        self.assertLessEqual(y_south, (1 << 14) - 1)

    def test_rdp_simplification_straight_line_and_switchback(self):
        """RDP collapses collinear points while preserving mountain switchback vertices."""
        # Nearly straight line along longitude (~1 km)
        straight = [(45.9200, 6.8600 + i * 0.0005) for i in range(25)]
        simplified_straight = rdp_simplify(straight, epsilon_meters=12.0)
        self.assertEqual(len(simplified_straight), 2)
        self.assertEqual(simplified_straight[0], straight[0])
        self.assertEqual(simplified_straight[-1], straight[-1])

        # Sharp peak detour (~250 m perpendicular deviation) must be preserved
        switchback = [
            (45.9200, 6.8600),
            (45.9200, 6.8650),
            (45.9225, 6.8700),  # apex (~278 m north)
            (45.9200, 6.8750),
            (45.9200, 6.8800),
        ]
        simplified_sb = rdp_simplify(switchback, epsilon_meters=12.0)
        self.assertIn((45.9225, 6.8700), simplified_sb)
        self.assertGreaterEqual(len(simplified_sb), 3)

        # Iterative implementation handles large tracks without RecursionError
        large_track = [(45.92 + (i % 2) * 0.00001, 6.86 + i * 0.00005) for i in range(4000)]
        simp_large = rdp_simplify(large_track, epsilon_meters=12.0)
        self.assertEqual(len(simp_large), 2)

    def test_gps_gap_detection_ignores_segments_over_2km(self):
        """Consecutive GPS points > 2 km apart must NOT falsely claim intermediate tiles."""
        # Segment A in Chamonix, then 15 km jump east (car transfer), then Segment B
        p1 = (45.9237, 6.8694)
        p2 = (45.9250, 6.8720)
        # ~15 km east
        p3 = (45.9237, 7.0650)
        p4 = (45.9250, 7.0680)

        self.assertGreater(haversine_meters(p2[0], p2[1], p3[0], p3[1]), 2000.0)

        tiles = compute_z14_tiles([p1, p2, p3, p4], zoom=14, gap_threshold_m=2000.0)
        t_p2 = lat_lon_to_tile_xy(p2[0], p2[1], zoom=14)
        t_p3 = lat_lon_to_tile_xy(p3[0], p3[1], zoom=14)

        # Midpoint tile halfway across the 15 km gap MUST NOT be claimed
        mid_x = (t_p2[0] + t_p3[0]) // 2
        self.assertNotIn([mid_x, t_p2[1]], tiles)
        # Endpoint tiles themselves ARE present
        self.assertIn([t_p2[0], t_p2[1]], tiles)
        self.assertIn([t_p3[0], t_p3[1]], tiles)

        # Gap splitting produces 2 separate segments
        segs = split_track_on_gaps([p1, p2, p3, p4], gap_threshold_m=2000.0)
        self.assertEqual(len(segs), 2)
        self.assertEqual(len(segs[0]), 2)
        self.assertEqual(len(segs[1]), 2)

    def test_exact_tiles_computed_before_simplification(self):
        """A short 10 m excursion across a tile boundary is captured in z14_tiles even if RDP removes it."""
        # Find a tile boundary latitude near Chamonix
        tx, ty = lat_lon_to_tile_xy(45.9237, 6.8694, zoom=14)
        # Compute exact north edge latitude of tile (tx, ty)
        import math

        n = float(1 << 14)
        north_lat = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * ty / n))))
        # Place start and end slightly south of boundary, and midpoint 5 m north of boundary
        # (5 m < 12 m RDP epsilon, so RDP drops midpoint, yet pre-simplification tile calc MUST capture ty - 1)
        lon_a = 6.8680
        lon_mid = 6.8700
        lon_b = 6.8720
        pts = [
            (north_lat - 0.00004, lon_a),
            (north_lat + 0.00004, lon_mid),
            (north_lat - 0.00004, lon_b),
        ]
        act = {
            "id": "boundary_test",
            "name": "Boundary Hike",
            "sport": "hiking",
            "start_time": "2026-09-10T08:00:00Z",
            "distance_meters": 500.0,
            "elevation_gain_meters": 40.0,
            "gps_track": {"points": [[p[0], p[1], 1200.0, 130] for p in pts]},
        }
        payload = build_geo_heatmap_payload([act], epsilon_meters=12.0)
        self.assertEqual(len(payload["activities"]), 1)
        rec = payload["activities"][0]
        self.assertIn([tx, ty - 1], rec["z14_tiles"])
        self.assertIn([tx, ty], rec["z14_tiles"])

    @unittest.skipUnless(DUCKDB_AVAILABLE, "duckdb not installed in this environment")
    def test_parquet_vault_extract_geo_heatmap_payload(self):
        """ParquetVault.extract_geo_heatmap_payload extracts tracks from streams_YYYY.parquet."""
        with tempfile.TemporaryDirectory() as tmpdir:
            vault = ParquetVault(work_dir=Path(tmpdir))
            acts = [
                {
                    "id": "hike_1",
                    "name": "Chamonix Ridge",
                    "sport": "hiking",
                    "start_time": "2026-08-15T07:00:00Z",
                    "distance_meters": 8200.0,
                    "elevation_gain_meters": 620.0,
                }
            ]
            vault.save_activities(acts, push_remote=False)
            vault.save_year_streams(
                "2026",
                {
                    "hike_1": {
                        "gps_track": {
                            "points": [
                                [45.9237, 6.8694, 1035.0, 125],
                                [45.9280, 6.8740, 1250.0, 145],
                                [45.9320, 6.8800, 1655.0, 152],
                            ]
                        }
                    }
                },
                push_remote=False,
            )
            geo = vault.extract_geo_heatmap_payload(pull_remote=False)
            vault.close()

            self.assertEqual(len(geo["activities"]), 1)
            self.assertEqual(geo["activities"][0]["id"], "hike_1")
            self.assertEqual(geo["activities"][0]["sport_type"], "hiking")
            self.assertGreater(len(geo["activities"][0]["z14_tiles"]), 0)

    def test_encrypted_geo_heatmap_shard_roundtrip_and_aad(self):
        """build_and_encrypt_rollup creates yearly encrypted geo/geo_YYYY.enc shards and compact metadata in data.enc."""
        with tempfile.TemporaryDirectory() as tmpdir:
            out_enc = Path(tmpdir) / "data.enc"
            passphrase = "unit-test-geo-passphrase!"
            build_and_encrypt_rollup(
                passphrase=passphrase,
                output_file=out_enc,
                mock=True,
                seed=42,
                verify=True,
                purge_input=False,
                iterations=1000,
                compress=True,
            )

            geo_dir = Path(tmpdir) / "geo"
            self.assertTrue(out_enc.exists())
            self.assertTrue(geo_dir.is_dir())
            self.assertTrue((geo_dir / "geo_keys.enc").exists())

            # Decrypt data.enc and verify compact yearly geo_heatmap_meta
            raw_rollup = decrypt_payload(out_enc.read_bytes(), passphrase=passphrase, iterations=1000)
            if raw_rollup[:2] == b"\x1f\x8b":
                raw_rollup = gzip.decompress(raw_rollup)
            rollup = json.loads(raw_rollup.decode("utf-8"))

            meta = rollup.get("geo_heatmap_meta")
            self.assertIsInstance(meta, dict)
            self.assertEqual(meta["mode"], "yearly")
            self.assertGreater(meta["activity_count"], 30)
            self.assertGreater(meta["tile_count"], 50)
            self.assertIsInstance(meta["years"], dict)
            self.assertGreaterEqual(len(meta["years"]), 1)

            total_decrypted = 0
            for yr, ymeta in meta["years"].items():
                geo_enc_path = Path(tmpdir) / ymeta["file"]
                self.assertTrue(geo_enc_path.exists())
                self.assertGreaterEqual(geo_enc_path.stat().st_size, 44)

                dek = base64.b64decode(ymeta["dek"])
                dec_geo = decrypt_with_key(
                    geo_enc_path.read_bytes(),
                    key=dek,
                    aad=ymeta["aad"].encode("utf-8"),
                )
                if dec_geo[:2] == b"\x1f\x8b":
                    dec_geo = gzip.decompress(dec_geo)
                geo_obj = json.loads(dec_geo.decode("utf-8"))

                self.assertEqual(len(geo_obj["activities"]), ymeta["activity_count"])
                total_decrypted += len(geo_obj["activities"])
                sample = geo_obj["activities"][0]
                for required_key in (
                    "id", "name", "start_time", "sport_type",
                    "distance_m", "elevation_gain_m", "bbox", "polyline", "z14_tiles",
                ):
                    self.assertIn(required_key, sample)

                # Wrong AAD must fail GCM authentication
                with self.assertRaises(Exception):
                    decrypt_with_key(
                        geo_enc_path.read_bytes(),
                        key=dek,
                        aad=b"wrong-aad",
                    )

            self.assertEqual(total_decrypted, meta["activity_count"])

    def test_past_year_geo_shard_reused_verbatim(self):
        """Past-year (< current_year) geo_YYYY.enc shards are immutable and reused verbatim across syncs."""
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            staging_rollup = tmp / "dashboard_rollup.json"
            out_enc = tmp / "public" / "data.enc"
            passphrase = "immutable-year-test!"

            rollup_doc = {
                "activities": [
                    {
                        "id": "old_2024",
                        "name": "2024 Alpine Hike",
                        "sport": "hiking",
                        "start_time": "2024-07-15T08:00:00Z",
                        "distance_meters": 10000.0,
                        "elevation_gain_meters": 800.0,
                        "gps_track": {
                            "points": [
                                [45.9237, 6.8694, 1035.0, 130],
                                [45.9300, 6.8750, 1450.0, 148],
                                [45.9360, 6.8820, 1835.0, 155],
                            ]
                        },
                    },
                    {
                        "id": "cur_2026",
                        "name": "2026 Ridge Hike",
                        "sport": "hiking",
                        "start_time": "2026-10-01T08:00:00Z",
                        "distance_meters": 9000.0,
                        "elevation_gain_meters": 700.0,
                        "gps_track": {
                            "points": [
                                [45.9100, 6.9100, 1520.0, 135],
                                [45.9160, 6.9180, 1880.0, 150],
                            ]
                        },
                    },
                ]
            }
            staging_rollup.write_text(json.dumps(rollup_doc), encoding="utf-8")

            build_and_encrypt_rollup(
                passphrase=passphrase,
                input_file=staging_rollup,
                output_file=out_enc,
                mock=False,
                verify=True,
                purge_input=False,
                iterations=1000,
                compress=True,
            )
            geo_2024_bytes_first = (out_enc.parent / "geo" / "geo_2024.enc").read_bytes()

            # Second sync: 2024 unchanged -> geo_2024.enc MUST be reused verbatim (byte-for-byte identical)
            build_and_encrypt_rollup(
                passphrase=passphrase,
                input_file=staging_rollup,
                output_file=out_enc,
                mock=False,
                verify=True,
                purge_input=False,
                iterations=1000,
                compress=True,
            )
            geo_2024_bytes_second = (out_enc.parent / "geo" / "geo_2024.enc").read_bytes()
            self.assertEqual(geo_2024_bytes_first, geo_2024_bytes_second)


if __name__ == "__main__":
    unittest.main()
