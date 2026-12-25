"""
src/geo/heatmap_index.py

StatsHunters-style Geographic Heatmap & Explorer Tiles backend indexing:
- Extracts full-resolution GPS tracks from canonical activities, stream shards, or ParquetVault.
- Computes exact Web Mercator Zoom-14 (x, y) tiles crossed by each track BEFORE simplification,
  using continuous tile-space DDA grid traversal.
- Applies GPS gap detection (>2,000 m between consecutive points) so car transfers or paused
  watches never falsely claim intermediate tiles or draw straight-line artifacts.
- Simplifies tracks using iterative Ramer-Douglas-Peucker (~12 m tolerance) and encodes them
  compactly as Google Encoded Polylines (1e5 precision).
"""

from __future__ import annotations

import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from src.ingestion.mock_generator import decode_polyline, encode_polyline

EARTH_RADIUS_M = 6371008.8
MAX_MERCATOR_LAT = 85.05112877980659
DEFAULT_TILE_ZOOM = 14
DEFAULT_GAP_THRESHOLD_M = 2000.0
DEFAULT_RDP_TOLERANCE_M = 12.0
GEO_HEATMAP_AAD = "garmin-dash:v1:geo_heatmap"


def _is_valid_coord(lat: Any, lon: Any) -> bool:
    """Validate latitude/longitude and reject NaN, Inf, out-of-range, and Null Island (0, 0)."""
    try:
        la = float(lat)
        lo = float(lon)
    except (TypeError, ValueError):
        return False
    if not (math.isfinite(la) and math.isfinite(lo)):
        return False
    if la < -90.0 or la > 90.0 or lo < -180.0 or lo > 180.0:
        return False
    if abs(la) < 1e-4 and abs(lo) < 1e-4:
        return False
    return True


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance between two WGS-84 coordinates in meters."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi * 0.5) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam * 0.5) ** 2
    return 2.0 * EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def lat_lon_to_tile_float(lat: float, lon: float, zoom: int = DEFAULT_TILE_ZOOM) -> Tuple[float, float]:
    """Convert (lat, lon) to continuous Web Mercator tile coordinates (fx, fy) at given zoom."""
    clamped_lat = max(-MAX_MERCATOR_LAT, min(MAX_MERCATOR_LAT, float(lat)))
    n = float(1 << zoom)
    fx = ((float(lon) + 180.0) / 360.0) * n
    lat_rad = math.radians(clamped_lat)
    fy = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) * 0.5 * n
    return fx, fy


def lat_lon_to_tile_xy(lat: float, lon: float, zoom: int = DEFAULT_TILE_ZOOM) -> Tuple[int, int]:
    """Convert (lat, lon) to integer Web Mercator Slippy Map tile indices (x, y)."""
    n = 1 << zoom
    fx, fy = lat_lon_to_tile_float(lat, lon, zoom=zoom)
    tx = int(math.floor(fx)) % n
    ty = max(0, min(n - 1, int(math.floor(fy))))
    return tx, ty


def _traverse_tile_segment(
    fx0: float,
    fy0: float,
    fx1: float,
    fy1: float,
    zoom: int = DEFAULT_TILE_ZOOM,
) -> Set[Tuple[int, int]]:
    """
    Exact 2D DDA grid traversal (Amanatides-Woo) between continuous tile coordinates
    (fx0, fy0) and (fx1, fy1), returning every integer tile crossed by the segment.
    """
    n = 1 << zoom
    x = int(math.floor(fx0))
    y = int(math.floor(fy0))
    x_end = int(math.floor(fx1))
    y_end = int(math.floor(fy1))

    tiles: Set[Tuple[int, int]] = {(x % n, max(0, min(n - 1, y)))}
    if x == x_end and y == y_end:
        return tiles

    dx = fx1 - fx0
    dy = fy1 - fy0

    step_x = 1 if dx > 0 else (-1 if dx < 0 else 0)
    step_y = 1 if dy > 0 else (-1 if dy < 0 else 0)

    if step_x != 0:
        next_x = (x + 1) if step_x > 0 else x
        t_max_x = (next_x - fx0) / dx
        t_delta_x = abs(1.0 / dx)
    else:
        t_max_x = float("inf")
        t_delta_x = float("inf")

    if step_y != 0:
        next_y = (y + 1) if step_y > 0 else y
        t_max_y = (next_y - fy0) / dy
        t_delta_y = abs(1.0 / dy)
    else:
        t_max_y = float("inf")
        t_delta_y = float("inf")

    max_steps = abs(x_end - x) + abs(y_end - y) + 4
    for _ in range(max_steps):
        if x == x_end and y == y_end:
            break
        if t_max_x < t_max_y:
            if t_max_x > 1.0 + 1e-12:
                break
            x += step_x
            t_max_x += t_delta_x
        elif t_max_y < t_max_x:
            if t_max_y > 1.0 + 1e-12:
                break
            y += step_y
            t_max_y += t_delta_y
        else:
            if t_max_x > 1.0 + 1e-12:
                break
            x += step_x
            y += step_y
            t_max_x += t_delta_x
            t_max_y += t_delta_y
        tiles.add((x % n, max(0, min(n - 1, y))))

    tiles.add((x_end % n, max(0, min(n - 1, y_end))))
    return tiles


def compute_z14_tiles(
    points: Sequence[Tuple[float, float]],
    zoom: int = DEFAULT_TILE_ZOOM,
    gap_threshold_m: float = DEFAULT_GAP_THRESHOLD_M,
) -> List[List[int]]:
    """
    Compute sorted unique Web Mercator Z14 [x, y] tiles crossed by a full-resolution GPS track.

    GPS gap detection:
    - Any consecutive point pair separated by > `gap_threshold_m` (default 2,000 m) is treated
      as a recording gap (paused watch, tunnel/car transfer, etc.). We do NOT interpolate or
      claim intermediate tiles along that straight line.
    """
    clean_pts = [(float(p[0]), float(p[1])) for p in points if len(p) >= 2 and _is_valid_coord(p[0], p[1])]
    if not clean_pts:
        return []

    visited: Set[Tuple[int, int]] = set()
    prev_lat, prev_lon = clean_pts[0]
    visited.add(lat_lon_to_tile_xy(prev_lat, prev_lon, zoom=zoom))

    for lat, lon in clean_pts[1:]:
        dist_m = haversine_meters(prev_lat, prev_lon, lat, lon)
        if dist_m > gap_threshold_m:
            # GPS gap: record endpoint tile without claiming intermediate tiles
            visited.add(lat_lon_to_tile_xy(lat, lon, zoom=zoom))
        else:
            fx0, fy0 = lat_lon_to_tile_float(prev_lat, prev_lon, zoom=zoom)
            fx1, fy1 = lat_lon_to_tile_float(lat, lon, zoom=zoom)
            # Handle antimeridian wrap conservatively
            n = float(1 << zoom)
            if abs(fx1 - fx0) > n * 0.5:
                visited.add(lat_lon_to_tile_xy(lat, lon, zoom=zoom))
            else:
                visited.update(_traverse_tile_segment(fx0, fy0, fx1, fy1, zoom=zoom))
        prev_lat, prev_lon = lat, lon

    return [[tx, ty] for tx, ty in sorted(visited)]


def _perpendicular_distance_meters(
    pt: Tuple[float, float],
    seg_start: Tuple[float, float],
    seg_end: Tuple[float, float],
) -> float:
    """
    Fast local-tangent equirectangular perpendicular distance in meters from `pt`
    to line segment `(seg_start, seg_end)`.
    """
    ref_lat = (seg_start[0] + seg_end[0]) * 0.5
    cos_lat = math.cos(math.radians(ref_lat))
    m_per_deg_lat = 111320.0
    m_per_deg_lon = 111320.0 * max(1e-6, cos_lat)

    px = (pt[1] - seg_start[1]) * m_per_deg_lon
    py = (pt[0] - seg_start[0]) * m_per_deg_lat
    dx = (seg_end[1] - seg_start[1]) * m_per_deg_lon
    dy = (seg_end[0] - seg_start[0]) * m_per_deg_lat

    seg_len_sq = dx * dx + dy * dy
    if seg_len_sq <= 1e-9:
        return math.hypot(px, py)

    t = max(0.0, min(1.0, (px * dx + py * dy) / seg_len_sq))
    proj_x = t * dx
    proj_y = t * dy
    return math.hypot(px - proj_x, py - proj_y)


def rdp_simplify(
    points: Sequence[Tuple[float, float]],
    epsilon_meters: float = DEFAULT_RDP_TOLERANCE_M,
) -> List[Tuple[float, float]]:
    """
    Iterative Ramer-Douglas-Peucker polyline simplification with tolerance in meters.
    Avoids recursion limits on long multi-hour GPS tracks.
    """
    n = len(points)
    if n <= 2 or epsilon_meters <= 0:
        return [(float(p[0]), float(p[1])) for p in points]

    pts = [(float(p[0]), float(p[1])) for p in points]
    keep = [False] * n
    keep[0] = True
    keep[-1] = True

    stack: List[Tuple[int, int]] = [(0, n - 1)]
    while stack:
        start_idx, end_idx = stack.pop()
        if end_idx <= start_idx + 1:
            continue

        seg_start = pts[start_idx]
        seg_end = pts[end_idx]
        max_dist = -1.0
        max_idx = -1

        for i in range(start_idx + 1, end_idx):
            d = _perpendicular_distance_meters(pts[i], seg_start, seg_end)
            if d > max_dist:
                max_dist = d
                max_idx = i

        if max_dist > epsilon_meters and max_idx != -1:
            keep[max_idx] = True
            stack.append((start_idx, max_idx))
            stack.append((max_idx, end_idx))

    return [pts[i] for i in range(n) if keep[i]]


def split_track_on_gaps(
    points: Sequence[Tuple[float, float]],
    gap_threshold_m: float = DEFAULT_GAP_THRESHOLD_M,
) -> List[List[Tuple[float, float]]]:
    """Split a cleaned GPS point sequence into contiguous segments separated by > `gap_threshold_m`."""
    if not points:
        return []
    segments: List[List[Tuple[float, float]]] = [[points[0]]]
    for pt in points[1:]:
        prev = segments[-1][-1]
        if haversine_meters(prev[0], prev[1], pt[0], pt[1]) > gap_threshold_m:
            segments.append([pt])
        else:
            segments[-1].append(pt)
    return segments


def extract_track_points(
    activity: Dict[str, Any],
    stream_shard: Optional[Dict[str, Any]] = None,
) -> List[Tuple[float, float]]:
    """
    Extract full-resolution (lat, lon) pairs from an activity and/or its stream shard.
    Prefers high-resolution `gps_track.points`, falling back to `gps_track.polyline`
    or `activity.summary_polyline`.
    """
    gps_track = None
    if isinstance(stream_shard, dict) and isinstance(stream_shard.get("gps_track"), dict):
        gps_track = stream_shard["gps_track"]
    elif isinstance(activity.get("gps_track"), dict):
        gps_track = activity["gps_track"]

    raw_pts: List[Tuple[float, float]] = []
    if isinstance(gps_track, dict):
        pts = gps_track.get("points")
        if isinstance(pts, list) and pts:
            for p in pts:
                if isinstance(p, (list, tuple)) and len(p) >= 2 and _is_valid_coord(p[0], p[1]):
                    raw_pts.append((float(p[0]), float(p[1])))
        if not raw_pts:
            poly = gps_track.get("polyline") or gps_track.get("encoded_polyline")
            if isinstance(poly, str) and poly:
                for lat, lon in decode_polyline(poly):
                    if _is_valid_coord(lat, lon):
                        raw_pts.append((float(lat), float(lon)))

    if not raw_pts:
        summary_poly = activity.get("summary_polyline")
        if isinstance(summary_poly, str) and summary_poly:
            for lat, lon in decode_polyline(summary_poly):
                if _is_valid_coord(lat, lon):
                    raw_pts.append((float(lat), float(lon)))

    return raw_pts


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def build_geo_heatmap_payload(
    activities: Iterable[Dict[str, Any]],
    streams_dir: Optional[Path] = None,
    streams_by_id: Optional[Dict[str, Dict[str, Any]]] = None,
    epsilon_meters: float = DEFAULT_RDP_TOLERANCE_M,
    gap_threshold_m: float = DEFAULT_GAP_THRESHOLD_M,
    zoom: int = DEFAULT_TILE_ZOOM,
) -> Dict[str, Any]:
    """
    Build the compact StatsHunters-style geographic heatmap payload for all outdoor activities
    containing GPS coordinates.

    For each activity with >= 2 valid GPS points:
    1. Computes exact Z14 tiles on the FULL-RESOLUTION track (ignoring >2 km GPS gaps).
    2. Splits on >2 km gaps, simplifies each segment via RDP (~12 m), and encodes into a single
       Google Encoded Polyline plus `gap_indices` so the renderer cleanly breaks lines across gaps.
    3. Emits compact record:
       {id, name, start_time, sport_type, distance_m, elevation_gain_m, bbox, polyline, gap_indices, z14_tiles}
    """
    geo_activities: List[Dict[str, Any]] = []
    all_tiles: Set[Tuple[int, int]] = set()

    for act in activities:
        if not isinstance(act, dict):
            continue
        act_id = str(act.get("id") or "")
        if not act_id:
            continue

        shard: Optional[Dict[str, Any]] = None
        if streams_by_id and act_id in streams_by_id:
            shard = streams_by_id[act_id]
        elif streams_dir is not None:
            shard_path = Path(streams_dir) / f"{act_id}.json"
            if shard_path.exists() and shard_path.is_file():
                try:
                    shard = json.loads(shard_path.read_text(encoding="utf-8"))
                except Exception:
                    shard = None

        full_pts = extract_track_points(act, shard)
        if len(full_pts) < 2:
            continue

        # 1. Exact Explorer Tile computation BEFORE simplification
        z14_tiles = compute_z14_tiles(full_pts, zoom=zoom, gap_threshold_m=gap_threshold_m)
        for tx, ty in z14_tiles:
            all_tiles.add((tx, ty))

        # 2. Gap-aware RDP simplification & compact polyline encoding
        segments = split_track_on_gaps(full_pts, gap_threshold_m=gap_threshold_m)
        simplified_pts: List[Tuple[float, float]] = []
        gap_indices: List[int] = []
        for seg_idx, seg in enumerate(segments):
            simp_seg = rdp_simplify(seg, epsilon_meters=epsilon_meters)
            if not simp_seg:
                continue
            if seg_idx > 0 and simplified_pts:
                gap_indices.append(len(simplified_pts))
            simplified_pts.extend(simp_seg)

        if len(simplified_pts) < 2:
            continue

        polyline = encode_polyline(simplified_pts)
        lats = [p[0] for p in simplified_pts]
        lons = [p[1] for p in simplified_pts]
        bbox = [
            round(min(lats), 5),
            round(min(lons), 5),
            round(max(lats), 5),
            round(max(lons), 5),
        ]

        sport_type = str(act.get("sport") or act.get("sport_type") or "other").lower().strip()
        name = str(act.get("name") or act.get("title") or f"Activity {act_id}")
        start_time = str(act.get("start_time") or act.get("date") or "")
        distance_m = round(_safe_float(act.get("distance_meters", act.get("distance_m")), 0.0), 1)
        elevation_gain_m = round(
            _safe_float(act.get("elevation_gain_meters", act.get("elevation_gain_m")), 0.0), 1
        )

        record: Dict[str, Any] = {
            "id": act_id,
            "name": name,
            "start_time": start_time,
            "sport_type": sport_type,
            "distance_m": distance_m,
            "elevation_gain_m": elevation_gain_m,
            "bbox": bbox,
            "polyline": polyline,
            "z14_tiles": z14_tiles,
        }
        if gap_indices:
            record["gap_indices"] = gap_indices

        geo_activities.append(record)

    return {
        "version": 1,
        "zoom": zoom,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "total_unique_tiles": len(all_tiles),
        "activities": geo_activities,
    }


def geo_year_aad(year: str) -> str:
    """Canonical AES-GCM Additional Authenticated Data string for a yearly geo shard."""
    return f"garmin-dash:v1:geo:{year}"


def build_yearly_geo_heatmap_payloads(
    activities: Iterable[Dict[str, Any]],
    streams_dir: Optional[Path] = None,
    streams_by_id: Optional[Dict[str, Dict[str, Any]]] = None,
    epsilon_meters: float = DEFAULT_RDP_TOLERANCE_M,
    gap_threshold_m: float = DEFAULT_GAP_THRESHOLD_M,
    zoom: int = DEFAULT_TILE_ZOOM,
) -> Tuple[Dict[str, Dict[str, Any]], int]:
    """
    Partition GPS heatmap activities by calendar year ('YYYY' or 'unknown') so past years
    can be sealed as immutable encrypted shards (`geo/geo_YYYY.enc`) and cached permanently
    in browser IndexedDB.

    Returns:
        (payloads_by_year, total_unique_tiles_across_all_years)
    """
    full = build_geo_heatmap_payload(
        activities=activities,
        streams_dir=streams_dir,
        streams_by_id=streams_by_id,
        epsilon_meters=epsilon_meters,
        gap_threshold_m=gap_threshold_m,
        zoom=zoom,
    )
    by_year_acts: Dict[str, List[Dict[str, Any]]] = {}
    for rec in full.get("activities", []):
        st = str(rec.get("start_time") or "")
        yr = st[:4] if len(st) >= 4 and st[:4].isdigit() else "unknown"
        by_year_acts.setdefault(yr, []).append(rec)

    payloads_by_year: Dict[str, Dict[str, Any]] = {}
    for yr in sorted(by_year_acts.keys()):
        yr_acts = sorted(by_year_acts[yr], key=lambda r: (str(r.get("start_time") or ""), str(r.get("id") or "")))
        yr_tiles: Set[Tuple[int, int]] = set()
        for r in yr_acts:
            for tx, ty in r.get("z14_tiles", []):
                yr_tiles.add((tx, ty))
        payloads_by_year[yr] = {
            "version": 2,
            "year": yr,
            "zoom": zoom,
            "total_unique_tiles": len(yr_tiles),
            "activities": yr_acts,
        }

    return payloads_by_year, int(full.get("total_unique_tiles", 0))

