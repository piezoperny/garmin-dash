"""
src/ingestion/sync.py
High-water mark incremental ingestion coordinator, Hetzner SFTP archival orchestrator,
and pipeline CLI.
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import logging
import math
import os
import re
import shutil
import statistics
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple, Union

from pydantic import BaseModel, Field

from src.ingestion.cleanup import purge_directory, purge_raw_staging, purge_rollup, verify_clean_workspace
from src.ingestion.garmin_client import (
    GarminAPIError,
    GarminAuthError,
    GarminClient,
    GarminClientProtocol,
    GarminCredentials,
    GarminRateLimitError,
    LiveGarminClient,
    MockGarminClient,
    SecretRedactionFilter,
    SFTPTokenStore,
    normalize_daily_wellness,
)
from src.ingestion.mock_generator import (
    SyntheticDatasetGenerator,
    compile_dashboard_rollup,
    compile_rollup,
    decode_polyline,
    encode_polyline,
)
from src.ingestion.gdrive_client import (
    GDriveConfig,
    get_storage_client,
)
from src.ingestion.sftp_client import (
    HetznerSFTPClient,
    MockSFTPClient,
    SFTPArchivalError,
    SFTPClientProtocol,
    SFTPConfig,
    get_sftp_client,
)

logger = logging.getLogger("src.ingestion.sync")

REMOTE_MANIFEST_PATH = "garmin_archive/metadata/sync_manifest.json"
REMOTE_CANONICAL_PATH = "garmin_archive/metadata/canonical_activities.json"
REMOTE_INDEX_PATH = "garmin_archive/metadata/activities_index.json"
REMOTE_WELLNESS_PATH = "garmin_archive/metadata/wellness_history.json"
REMOTE_RAW_WELLNESS_DIR = "garmin_archive/raw_wellness"
REMOTE_STREAMS_DIR = "garmin_archive/streams"
REMOTE_SESSION_PATH = "garmin_archive/.session/garmin_oauth.json"


def apply_wellness_intraday_retention(
    records: List[Dict[str, Any]],
    retention_days: int = 14,
) -> List[Dict[str, Any]]:
    """
    Keep intraday_body_battery and intraday_stress only on records within the most recent
    `retention_days` calendar days anchored to the max valid date in `records`
    (falling back to UTC today). Strips those intraday keys from older records.
    """
    if not records:
        return []

    parsed_dates = []
    for rec in records:
        if isinstance(rec, dict) and rec.get("date"):
            try:
                parsed_dates.append(datetime.strptime(str(rec["date"])[:10], "%Y-%m-%d").date())
            except Exception:
                pass

    anchor_date = max(parsed_dates) if parsed_dates else datetime.now(timezone.utc).date()
    cutoff_date = anchor_date - timedelta(days=retention_days)

    retained: List[Dict[str, Any]] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        copy_rec = dict(rec)
        keep_intraday = False
        if copy_rec.get("date"):
            try:
                rec_date = datetime.strptime(str(copy_rec["date"])[:10], "%Y-%m-%d").date()
                keep_intraday = rec_date > cutoff_date
            except Exception:
                keep_intraday = False
        if not keep_intraday:
            copy_rec.pop("intraday_body_battery", None)
            copy_rec.pop("intraday_stress", None)
        retained.append(copy_rec)
    return retained


def build_current_wellness_snapshot(
    retained_wellness: List[Dict[str, Any]],
    max_lookback_records: int = 3,
) -> Dict[str, Any]:
    """
    Build the `wellness.current` snapshot from the latest record, backfilling
    any null daily-lagged metrics (HRV, Sleep, RHR, Body Battery) from the most
    recent non-null record within `max_lookback_records` days, without mutating
    `wellness.daily`.
    """
    if not retained_wellness:
        return {}
    latest = dict(retained_wellness[-1]) if isinstance(retained_wellness[-1], dict) else {}
    if not latest:
        return {}
    lookback = [
        r for r in reversed(retained_wellness[:-1])
        if isinstance(r, dict)
    ][:max_lookback_records]
    backfill_keys = (
        "hrv_last_night_avg", "hrv_ms", "hrv_weekly_avg", "hrv_7d_avg",
        "hrv_status", "hrv_baseline", "sleep_seconds", "sleep_score",
        "sleep_quality", "resting_hr", "resting_heart_rate",
        "body_battery", "body_battery_high", "body_battery_low",
        "body_battery_charged", "body_battery_drained", "charged", "drained",
    )
    for k in backfill_keys:
        if latest.get(k) is None:
            for prev in lookback:
                if prev.get(k) is not None:
                    latest[k] = prev[k]
                    break
    return latest


def _safe_listdir(storage_client: Any, remote_dir: str) -> List[str]:
    """Safely list a remote directory across SFTP/GDrive/Mock clients without crashing on missing dirs."""
    try:
        entries = storage_client.listdir(remote_dir)
        return sorted(str(e) for e in entries) if entries else []
    except Exception as e:
        logger.debug(f"Directory listing skipped for {remote_dir}: {e}")
        return []


SPORT_TAXONOMY_MAP: Dict[str, str] = {
    # Cycling
    "cycling": "cycling", "cycle": "cycling", "biking": "cycling", "road": "cycling",
    "road_biking": "cycling", "mountain_biking": "cycling", "gravel_cycling": "cycling",
    "virtual_ride": "cycling", "indoor_cycling": "cycling", "handcycling": "cycling", "bmx": "cycling",
    
    # Strength
    "strength": "strength", "weights": "strength", "strength_training": "strength",
    "weight": "strength", "fitness_equipment": "strength", "gym": "strength",
    "functional_strength_training": "strength",
    
    # Running
    "running": "running", "run": "running", "trail_running": "running",
    "treadmill_running": "running", "track_running": "running", "ultra_run": "running",
    "street_running": "running",
    
    # Hiking
    "hiking": "hiking", "hike": "hiking", "mountaineering": "hiking", "backpacking": "hiking",
    
    # Walking
    "walking": "walking", "walk": "walking", "speed_walking": "walking",
    "casual_walking": "walking", "strolling": "walking",
    
    # Swimming
    "swimming": "swimming", "swim": "swimming", "lap_swimming": "swimming",
    "open_water_swimming": "swimming",
    
    # Rowing & Paddling
    "rowing": "rowing", "row": "rowing", "indoor_rowing": "rowing",
    "paddling": "rowing", "kayaking": "rowing", "canoeing": "rowing",
    "stand_up_paddleboarding": "rowing", "sup": "rowing",
    
    # Yoga & Mobility
    "yoga": "yoga", "pilates": "yoga", "stretching": "yoga", "mobility": "yoga",
    
    # Cardio / Fitness
    "cardio": "cardio", "cardio_training": "cardio", "aerobic": "cardio",
    "hiit": "cardio", "elliptical": "cardio", "stair_climbing": "cardio", "floor_climbing": "cardio",

    # Climbing
    "indoor_climbing": "indoor_climbing", "rock_climbing": "indoor_climbing",
    
    # Winter sports
    "skiing": "skiing", "resort_skiing": "skiing", "cross_country_skiing": "skiing",
    "snowboarding": "snowboarding", "ice_skating": "ice_skating",
}


def resolve_sport_taxonomy(summary_or_type: Any, default: str = "other") -> str:
    """Standardize raw Garmin activity types into canonical sport keys while preserving dynamic sports."""
    if isinstance(summary_or_type, dict):
        raw = (
            summary_or_type.get("activityType", {}).get("typeKey")
            if isinstance(summary_or_type.get("activityType"), dict)
            else summary_or_type.get("activityType")
            or summary_or_type.get("sport")
            or summary_or_type.get("typeKey")
            or ""
        )
    else:
        raw = str(summary_or_type or "")

    raw_clean = re.sub(r"[^a-zA-Z0-9_]+", "_", str(raw).strip().lower()).strip("_")
    if not raw_clean or raw_clean == "unknown" or raw_clean.startswith("unknownenumvalue"):
        return default

    if raw_clean in SPORT_TAXONOMY_MAP:
        return SPORT_TAXONOMY_MAP[raw_clean]

    # Keyword heuristic resolution
    if any(k in raw_clean for k in ("strength", "weight", "fitness_equipment", "gym")):
        return "strength"
    if any(k in raw_clean for k in ("cycl", "biking", "ride", "gravel")):
        return "cycling"
    if any(k in raw_clean for k in ("running", "trail_run", "treadmill")):
        return "running"
    if raw_clean == "run" or raw_clean.endswith("_run") or raw_clean.startswith("run_"):
        return "running"
    if any(k in raw_clean for k in ("hiking", "mountaineer", "backpack")):
        return "hiking"
    if raw_clean == "hike" or raw_clean.endswith("_hike") or raw_clean.startswith("hike_"):
        return "hiking"
    if any(k in raw_clean for k in ("walking", "stroll")):
        return "walking"
    if raw_clean == "walk" or raw_clean.endswith("_walk") or raw_clean.startswith("walk_"):
        return "walking"
    if any(k in raw_clean for k in ("swim", "swimming", "pool")):
        return "swimming"
    if any(k in raw_clean for k in ("rowing", "paddl", "kayak", "canoe", "paddleboard")):
        return "rowing"
    if any(k in raw_clean for k in ("yoga", "pilates", "stretch")):
        return "yoga"
    if any(k in raw_clean for k in ("ski", "snowboard")):
        return "skiing"

    # Preserve dynamic sport identifier
    return raw_clean


def compute_activity_tss(
    sport: str,
    dur_sec: int,
    avg_hr: int,
    elev_m: int = 0,
    avg_power: Optional[float] = None,
    ftp: float = 280.0,
    lthr: float = 168.0,
) -> float:
    """Calculate sport-specific Training Stress Score (TSS) with calibrated factors."""
    if dur_sec <= 0:
        return 0.0
    dur_h = dur_sec / 3600.0
    eff_ftp = ftp if ftp and ftp > 0 else 280.0
    eff_lthr = lthr if lthr and lthr > 0 else 168.0
    if sport in ("cycling", "cycle") and avg_power is not None and avg_power > 0:
        return round(dur_h * ((avg_power / eff_ftp) ** 2) * 100.0, 1)

    hr_val = avg_hr if avg_hr > 0 else 130
    if sport in ("cycling", "cycle"):
        hr_factor = (hr_val / eff_lthr) ** 2
        return round(dur_h * hr_factor * 60.0, 1)
    elif sport in ("hiking", "hike"):
        hr_factor = (hr_val / eff_lthr) ** 2
        elev_factor = (elev_m / 100.0) * 4.0
        return round(dur_h * hr_factor * 55.0 + elev_factor, 1)
    elif sport in ("running", "run"):
        hr_factor = (hr_val / eff_lthr) ** 2
        return round(dur_h * hr_factor * 65.0, 1)
    elif sport in ("walking", "walk"):
        hr_factor = (hr_val / eff_lthr) ** 2
        return round(dur_h * hr_factor * 35.0, 1)
    elif sport in ("strength", "weights"):
        hr_factor = (hr_val / eff_lthr) ** 2
        return round(dur_h * hr_factor * 55.0, 1)
    else:
        hr_factor = (hr_val / eff_lthr) ** 2
        return round(dur_h * hr_factor * 55.0, 1)


def reprocess_canonical_activities(
    canonical_acts: List[Dict[str, Any]],
    raw_summaries_getter: Optional[Callable[[str], Optional[Dict[str, Any]]]] = None,
) -> List[Dict[str, Any]]:
    """
    Retroactively reprocess and re-normalize canonical activities.
    Corrects past activities that defaulted to 'hiking' when they were not true hikes,
    re-applies the sport taxonomy, and recalculates TSS / metrics.
    """
    reprocessed: List[Dict[str, Any]] = []
    for act in canonical_acts:
        if not isinstance(act, dict):
            continue
        act_id = str(act.get("id"))

        # Check raw summary if available
        raw_summary: Optional[Dict[str, Any]] = None
        if raw_summaries_getter:
            try:
                raw_summary = raw_summaries_getter(act_id)
            except Exception:
                raw_summary = None

        raw_type = (
            (raw_summary.get("activityType", {}).get("typeKey") if isinstance(raw_summary.get("activityType"), dict) else raw_summary.get("activityType"))
            if raw_summary
            else act.get("raw_activity_type")
            or act.get("activityType")
            or act.get("raw_type")
        )

        curr_sport = str(act.get("sport") or "")

        # If we have a raw type, resolve it with 'other' default
        if raw_type:
            new_sport = resolve_sport_taxonomy(raw_type, default="other")
        else:
            # If current sport is 'hiking' but title suggests walking/cardio/strength/generic, fix fallback
            title_lower = str(act.get("title") or "").lower()
            if curr_sport == "hiking":
                if any(w in title_lower for w in ("walk", "stroll")):
                    new_sport = "walking"
                elif any(w in title_lower for w in ("gym", "weight", "strength", "workout")):
                    new_sport = "strength"
                elif any(w in title_lower for w in ("cardio", "fitness", "aerobic")):
                    new_sport = "other"
                elif "hike" in title_lower or "trail" in title_lower or "alpine" in title_lower:
                    new_sport = "hiking"
                else:
                    new_sport = "other"
            else:
                new_sport = resolve_sport_taxonomy(curr_sport, default="other")

        dur_sec = int(float(act.get("duration_seconds") or 0))
        moving_sec = int(float(act.get("moving_time_seconds") or 0))
        dist_m = 0.0 if new_sport in ("strength", "weights") else float(act.get("distance_meters") or 0.0)
        avg_hr_val = safe_int(act.get("avg_hr"))
        elev_m = 0 if new_sport in ("strength", "weights", "swimming") else int(float(act.get("elevation_gain_meters") or 0))
        avg_power = act.get("avg_power")

        pace_dur = moving_sec if moving_sec > 0 else dur_sec
        if new_sport in ("hiking", "running", "walking") and dist_m > 0 and pace_dur > 0:
            avg_pace_sec_km = round(pace_dur / (dist_m / 1000.0), 1)
        else:
            avg_pace_sec_km = None

        existing_tss = safe_float(act.get("tss") or act.get("training_stress_score"))
        raw_atl_load = safe_float(raw_summary.get("activityTrainingLoad")) if isinstance(raw_summary, dict) else None
        has_garmin_tss_source = (
            act.get("tss_source") == "garmin"
            or act.get("activityTrainingLoad") is not None
            or (raw_atl_load is not None and raw_atl_load > 0)
        )
        if has_garmin_tss_source and existing_tss is not None and existing_tss > 0:
            calc_tss = round(existing_tss, 1)
            act["tss_source"] = "garmin"
        else:
            calc_tss = compute_activity_tss(
                sport=new_sport,
                dur_sec=dur_sec,
                avg_hr=avg_hr_val if avg_hr_val is not None else 0,
                elev_m=elev_m,
                avg_power=avg_power,
            )

        act["sport"] = new_sport
        act["distance_meters"] = dist_m
        act["elevation_gain_meters"] = elev_m
        act["avg_pace_sec_km"] = avg_pace_sec_km
        act["tss"] = calc_tss
        act["training_stress_score"] = calc_tss
        if raw_type and not act.get("raw_activity_type"):
            act["raw_activity_type"] = raw_type

        if new_sport in ("strength", "weights"):
            for forbidden_key in ("weight", "kg", "load_kg", "tonnage", "weight_kg", "exercise_sets"):
                act.pop(forbidden_key, None)
            act["gps_track"] = None
            act["summary_polyline"] = None
            tel = act.get("telemetry_stream")
            if isinstance(tel, dict) and isinstance(tel.get("hr"), list) and len(tel["hr"]) > 0:
                act["telemetry_stream"] = {
                    "time": list(tel.get("time") or list(range(len(tel["hr"])))),
                    "hr": list(tel["hr"]),
                }
                act["has_streams"] = True
            else:
                act["telemetry_stream"] = None
                act["has_streams"] = False
        else:
            if not act.get("summary_polyline") and isinstance(act.get("gps_track"), dict):
                act["summary_polyline"] = (
                    act["gps_track"].get("polyline")
                    or act["gps_track"].get("encoded_polyline")
                    or None
                )
            if act.get("gps_track") or act.get("telemetry_stream"):
                act["has_streams"] = True
            elif act.get("has_streams") is None:
                act["has_streams"] = False

        reprocessed.append(act)

    return reprocessed


def normalize_splits(
    raw_splits: List[Dict[str, Any]],
    sport: str = "other",
    default_hr: int = 130,
    default_cadence: int = 0,
) -> List[Dict[str, Any]]:
    """Normalize raw Garmin lapDTOs or splits into canonical split objects."""
    if not isinstance(raw_splits, list):
        return []

    is_strength = sport in ("strength", "weights")
    zero_indexed = any(isinstance(r, dict) and r.get("lapIndex") == 0 for r in raw_splits)

    normalized: List[Dict[str, Any]] = []
    for idx, raw in enumerate(raw_splits):
        if not isinstance(raw, dict):
            continue

        # 1. split_number (1-indexed)
        if raw.get("split_number") is not None:
            split_num = int(raw["split_number"])
        elif raw.get("lapIndex") is not None:
            lap_val = int(raw["lapIndex"])
            split_num = (lap_val + 1) if zero_indexed else (lap_val if lap_val >= 1 else idx + 1)
        elif raw.get("km") is not None:
            split_num = int(raw["km"])
        elif raw.get("lap") is not None:
            split_num = int(raw["lap"])
        elif raw.get("lap_number") is not None:
            split_num = int(raw["lap_number"])
        elif raw.get("splitNumber") is not None:
            split_num = int(raw["splitNumber"])
        else:
            split_num = idx + 1

        # 2. duration_seconds & split_sec
        dur = float(
            raw.get("duration")
            or raw.get("elapsedDuration")
            or raw.get("movingDuration")
            or raw.get("sumDuration")
            or raw.get("durationInSeconds")
            or raw.get("durationSeconds")
            or raw.get("duration_seconds")
            or raw.get("split_sec")
            or 0.0
        )
        duration_sec = int(round(dur))

        # 3. distance_meters
        if is_strength:
            dist_m = 0.0
        else:
            dist_m = float(
                raw.get("distance")
                or raw.get("sumDistance")
                or raw.get("directDistance")
                or raw.get("distanceInMeters")
                or raw.get("distance_meters")
                or raw.get("distanceM")
                or 0.0
            )

        # 4. avg_hr
        hr_val = (
            raw.get("averageHR")
            or raw.get("averageHeartRateInBeatsPerMinute")
            or raw.get("avg_hr")
            or raw.get("avgHr")
            or raw.get("avgHR")
            or default_hr
            or 0
        )
        avg_hr = int(round(float(hr_val)))

        # 5. avg_cadence
        if is_strength:
            avg_cadence = 0
        elif sport == "cycling":
            cad_val = (
                raw.get("averageBikingCadenceInRevPerMinute")
                or raw.get("averageBikeCadence")
                or raw.get("averageCadence")
                or raw.get("avg_cadence")
                or raw.get("avgCadence")
                or default_cadence
                or 0
            )
            avg_cadence = int(round(float(cad_val)))
        else:
            cad_val = (
                raw.get("averageRunCadenceInStepsPerMinute")
                or raw.get("averageRunningCadenceInStepsPerMinute")
                or raw.get("averageRunCadence")
                or raw.get("averageCadence")
                or raw.get("avg_cadence")
                or raw.get("avgCadence")
                or default_cadence
                or 0
            )
            avg_cadence = int(round(float(cad_val)))

        # 6. elevation_diff
        if is_strength:
            elevation_diff = 0
        elif "elevation_diff" in raw:
            elevation_diff = int(round(float(raw["elevation_diff"])))
        elif "elevationGain" in raw or "elevationLoss" in raw or "totalElevationGain" in raw or "totalElevationLoss" in raw:
            gain = float(raw.get("elevationGain") or raw.get("totalElevationGain") or 0.0)
            loss = float(raw.get("elevationLoss") or raw.get("totalElevationLoss") or 0.0)
            elevation_diff = int(round(gain - loss))
        elif "elevation_gain_meters" in raw or "elevation_gain" in raw:
            elevation_diff = int(round(float(raw.get("elevation_gain_meters") or raw.get("elevation_gain") or 0.0)))
        else:
            elevation_diff = 0

        # 7. speed_mps
        raw_speed = (
            raw.get("averageSpeed")
            or raw.get("averageSpeedInMetersPerSecond")
            or raw.get("speed_mps")
            or raw.get("speed")
        )
        if raw_speed is not None and float(raw_speed) > 0:
            speed_mps: Optional[float] = round(float(raw_speed), 2)
        elif dist_m > 0 and duration_sec > 0:
            speed_mps = round(dist_m / duration_sec, 2)
        else:
            speed_mps = None if is_strength else 0.0

        canonical_split = {
            "km": split_num,
            "split_number": split_num,
            "distance_meters": round(dist_m, 1),
            "duration_seconds": duration_sec,
            "split_sec": duration_sec,
            "avg_hr": avg_hr,
            "avg_cadence": avg_cadence,
            "elevation_diff": elevation_diff,
            "speed_mps": speed_mps,
        }
        normalized.append(canonical_split)

    return normalized


def safe_float(val: Any, default: Optional[float] = None) -> Optional[float]:
    """Safely convert a metric value to float, handling null strings, NaN, and invalid types."""
    if val is None:
        return default
    if isinstance(val, (int, float)):
        import math
        return float(val) if not math.isnan(val) else default
    if isinstance(val, str):
        val_s = val.strip().lower()
        if val_s in ("null", "none", "n/a", "na", "", "nan"):
            return default
        try:
            f = float(val_s)
            import math
            return f if not math.isnan(f) else default
        except (ValueError, TypeError):
            return default
    return default


def safe_int(val: Any, default: Optional[int] = None) -> Optional[int]:
    """Safely convert a metric value to int, handling null strings, NaN, and invalid types."""
    f = safe_float(val)
    if f is None:
        return default
    try:
        return int(round(f))
    except (ValueError, TypeError, OverflowError):
        return default


def _extract_num(d: Dict[str, Any], keys: Tuple[str, ...], conv: Callable[[Any], Any], default: Any) -> Any:
    """Return the first non-None value from keys that converts cleanly via conv, preserving 0/0.0."""
    for k in keys:
        if k in d and d[k] is not None:
            val = conv(d[k])
            if val is not None:
                return val
    return default


def parse_garmin_activity_detail_metrics(
    details: Any,
    dur_sec: int = 0,
    avg_hr: int = 0,
) -> Optional[Dict[str, Any]]:
    """Parse Garmin metricDescriptors and activityDetailMetrics into telemetry_stream dict."""
    if not isinstance(details, dict):
        return None

    descriptors = details.get("metricDescriptors")
    raw_metrics = details.get("activityDetailMetrics")
    if not isinstance(descriptors, list) or not isinstance(raw_metrics, list) or not raw_metrics:
        return None

    key_to_idx: Dict[str, int] = {}
    for d in descriptors:
        if isinstance(d, dict):
            idx = d.get("metricsIndex") if d.get("metricsIndex") is not None else d.get("metricIndex", d.get("index"))
            k = str(d.get("key") or d.get("descriptorKey") or d.get("metricDescriptorKey") or "")
            if idx is not None and k:
                try:
                    key_to_idx[k.lower()] = int(idx)
                except (ValueError, TypeError):
                    pass

    def find_idx(*candidates: str) -> Optional[int]:
        for c in candidates:
            if c.lower() in key_to_idx:
                return key_to_idx[c.lower()]
        return None

    t_idx = find_idx("directtimestamp", "timestamp", "directtime", "time")
    elev_idx = find_idx("directelevation", "elevation", "directaltitude", "altitude")
    hr_idx = find_idx("directheartrate", "heartrate", "directheartratebpm", "hr")
    speed_idx = find_idx("directspeed", "speed")
    cad_idx = find_idx("directruncadence", "directbikecadence", "directcadence", "cadence")
    power_idx = find_idx("directpower", "power", "directwatts", "watts")
    dist_idx = find_idx("directdistance", "distance", "directsumdistance")
    lat_idx = find_idx("directlatitude", "latitude", "lat")
    lon_idx = find_idx("directlongitude", "longitude", "lon")

    time_stream: List[int] = []
    elev_stream: List[float] = []
    hr_stream: List[int] = []
    speed_stream: List[float] = []
    cad_stream: List[int] = []
    power_stream: List[float] = []
    dist_stream: List[float] = []
    geo_pts: List[List[float]] = []

    first_t: Optional[float] = None
    last_valid_dist: float = 0.0
    has_any_dist: bool = False
    has_any_power: bool = False
    metric_count = len(raw_metrics)

    for i, item in enumerate(raw_metrics):
        vals = item.get("metrics") if isinstance(item, dict) else (item if isinstance(item, list) else None)
        if not vals or not isinstance(vals, list):
            continue

        def get_metric(idx: Optional[int], default: Any = None) -> Any:
            if idx is not None and 0 <= idx < len(vals):
                val = vals[idx]
                return val if val is not None else default
            return default

        # Timestamp
        raw_t = get_metric(t_idx)
        t_f = safe_float(raw_t)
        if t_f is not None:
            if first_t is None:
                first_t = t_f
            if t_f > 10_000_000_000:  # ms epoch
                t_sec = int((t_f - first_t) / 1000.0)
            elif t_f > 1_000_000_000:  # s epoch
                t_sec = int(t_f - first_t)
            else:
                t_sec = int(t_f)
        else:
            t_sec = int((i / max(1, metric_count - 1)) * dur_sec) if dur_sec > 0 else i
        time_stream.append(t_sec)

        # Elevation
        raw_e = get_metric(elev_idx)
        e_f = safe_float(raw_e)
        elev_stream.append(round(e_f, 1) if e_f is not None else 0.0)

        # Heart Rate
        raw_h = get_metric(hr_idx)
        h_i = safe_int(raw_h)
        hr_stream.append(h_i if h_i is not None else (avg_hr or 0))

        # Speed
        raw_s = get_metric(speed_idx)
        s_f = safe_float(raw_s)
        speed_stream.append(round(s_f, 2) if s_f is not None else 0.0)

        # Cadence
        raw_c = get_metric(cad_idx)
        c_i = safe_int(raw_c)
        cad_stream.append(c_i if c_i is not None else 0)

        # Power
        if power_idx is not None:
            raw_p = get_metric(power_idx)
            p_f = safe_float(raw_p)
            if p_f is not None:
                has_any_power = True
                power_stream.append(round(p_f, 1))
            else:
                power_stream.append(0.0)

        # Distance (carry forward last valid sample on None)
        if dist_idx is not None:
            raw_d = get_metric(dist_idx)
            d_f = safe_float(raw_d)
            if d_f is not None:
                last_valid_dist = round(d_f, 1)
                has_any_dist = True
            dist_stream.append(last_valid_dist)

        # Lat / Lon
        raw_lat = get_metric(lat_idx)
        raw_lon = get_metric(lon_idx)
        lat_f = safe_float(raw_lat)
        lon_f = safe_float(raw_lon)
        if lat_f is not None and lon_f is not None and (abs(lat_f) > 0.001 or abs(lon_f) > 0.001):
            geo_pts.append([lat_f, lon_f, elev_stream[-1], hr_stream[-1]])

    if not time_stream:
        return None

    stream_res: Dict[str, Any] = {
        "time": time_stream,
        "elevation": elev_stream,
        "hr": hr_stream,
        "speed": speed_stream,
        "cadence": cad_stream,
    }
    if has_any_power and len(power_stream) == len(time_stream):
        stream_res["power"] = power_stream
    if has_any_dist and len(dist_stream) == len(time_stream):
        stream_res["distance"] = dist_stream

    if geo_pts:
        stream_res["_geo_points"] = geo_pts

    return stream_res


def parse_gpx_bytes(gpx_bytes: Optional[bytes]) -> Optional[Dict[str, Any]]:
    """
    Parse a GPX XML payload into a canonical gps_track dict:
    {polyline, points: [[lat, lon, elev, hr], ...], bounds: [[min_lat, min_lon], [max_lat, max_lon]]}.
    Returns None if fewer than 2 valid coordinates are present.
    """
    if not gpx_bytes or not isinstance(gpx_bytes, (bytes, bytearray)):
        return None
    try:
        root = ET.fromstring(gpx_bytes)
    except Exception:
        return None

    pts_full: List[List[float]] = []
    lat_lon_pairs: List[Tuple[float, float]] = []
    for elem in root.iter():
        tag = elem.tag.rsplit("}", 1)[-1].lower() if isinstance(elem.tag, str) else ""
        if tag not in ("trkpt", "rtept"):
            continue
        raw_lat = elem.attrib.get("lat")
        raw_lon = elem.attrib.get("lon")
        if raw_lat is None or raw_lon is None:
            continue
        try:
            lat_f = float(raw_lat)
            lon_f = float(raw_lon)
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
            continue
        if lat_f < -90.0 or lat_f > 90.0 or lon_f < -180.0 or lon_f > 180.0:
            continue
        if abs(lat_f) < 0.001 and abs(lon_f) < 0.001:
            continue
        ele_f = 0.0
        for child in elem:
            ctag = child.tag.rsplit("}", 1)[-1].lower() if isinstance(child.tag, str) else ""
            if ctag == "ele" and child.text:
                try:
                    ev = float(child.text.strip())
                    if math.isfinite(ev):
                        ele_f = round(ev, 1)
                except (TypeError, ValueError):
                    pass
                break
        pts_full.append([lat_f, lon_f, ele_f, 0])
        lat_lon_pairs.append((lat_f, lon_f))

    if len(lat_lon_pairs) < 2:
        return None

    min_lat = min(p[0] for p in lat_lon_pairs)
    max_lat = max(p[0] for p in lat_lon_pairs)
    min_lon = min(p[1] for p in lat_lon_pairs)
    max_lon = max(p[1] for p in lat_lon_pairs)
    return {
        "polyline": encode_polyline(lat_lon_pairs),
        "points": pts_full,
        "bounds": [[min_lat, min_lon], [max_lat, max_lon]],
    }


def normalize_garmin_activity(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize a raw Garmin summary+details payload into canonical rollup format."""
    if not isinstance(payload, dict):
        payload = {}
    summary = payload.get("summary") or payload
    if not isinstance(summary, dict):
        summary = {}
    details = payload.get("details")
    if not isinstance(details, dict):
        details = {}

    raw_activity_type = (
        summary.get("activityType", {}).get("typeKey")
        if isinstance(summary.get("activityType"), dict)
        else summary.get("activityType")
        or summary.get("sport")
        or summary.get("typeKey")
        or summary.get("raw_activity_type")
        or summary.get("raw_type")
        or ""
    )
    sport = resolve_sport_taxonomy(summary)

    act_id = str(summary.get("activityId") or summary.get("id") or int(time.time()))
    start_str = (
        summary.get("startTimeGMT")
        or summary.get("startTimeLocal")
        or summary.get("date")
        or datetime.now(timezone.utc).isoformat()
    )
    if " " in start_str and "T" not in start_str:
        start_str = start_str.replace(" ", "T") + "Z"

    dur_sec = _extract_num(summary, ("duration", "durationInSeconds", "duration_seconds"), safe_int, 0)
    moving_sec = _extract_num(summary, ("movingDuration", "movingDurationInSeconds", "moving_time_seconds"), safe_int, dur_sec)
    dist_m = 0.0 if sport in ("strength", "weights") else _extract_num(summary, ("distance", "distanceInMeters", "distance_meters"), safe_float, 0.0)
    avg_hr = _extract_num(summary, ("averageHR", "averageHeartRateInBeatsPerMinute", "avg_hr"), safe_int, None)
    max_hr = _extract_num(summary, ("maxHR", "maxHeartRateInBeatsPerMinute", "max_hr"), safe_int, None)
    hr_fallback = avg_hr if avg_hr is not None else 0
    elev_m = 0 if sport in ("strength", "weights", "swimming") else _extract_num(summary, ("elevationGain", "totalElevationGainInMeters", "elevation_gain_meters"), safe_int, 0)
    avg_power = None if sport != "cycling" else _extract_num(summary, ("avgPower", "averagePower", "averagePowerInWatts", "avg_power"), safe_float, None)

    if sport in ("strength", "weights"):
        avg_cadence = 0
    elif sport == "cycling":
        avg_cadence = _extract_num(summary, ("averageBikingCadenceInRevPerMinute", "avg_cadence"), safe_int, 0)
    else:
        avg_cadence = _extract_num(
            summary,
            ("averageRunCadenceInStepsPerMinute", "averageRunningCadenceInStepsPerMinute", "avg_cadence"),
            safe_int,
            0,
        )

    tss_raw = _extract_num(summary, ("activityTrainingLoad", "trainingStressScore", "tss"), safe_float, None)
    tss_source = "garmin" if (tss_raw is not None and tss_raw > 0) else "computed"
    tss = float(
        tss_raw
        if (tss_raw is not None and tss_raw > 0)
        else compute_activity_tss(
            sport=sport,
            dur_sec=dur_sec,
            avg_hr=hr_fallback,
            elev_m=elev_m,
            avg_power=avg_power,
        )
    )

    pace_dur = moving_sec if moving_sec > 0 else dur_sec
    if sport in ("hiking", "running", "walking") and dist_m > 0 and pace_dur > 0:
        avg_pace_sec_km = round(pace_dur / (dist_m / 1000.0), 1)
    else:
        avg_pace_sec_km = None

    raw_splits = (
        details.get("splits")
        or details.get("lapDTOs")
        or summary.get("splits")
        or summary.get("lapDTOs")
        or []
    )
    raw_laps = (
        details.get("laps")
        or details.get("lapDTOs")
        or summary.get("laps")
        or summary.get("lapDTOs")
        or []
    )

    if not raw_splits and raw_laps:
        raw_splits = raw_laps
    if not raw_laps and raw_splits:
        raw_laps = raw_splits

    canonical_splits = normalize_splits(raw_splits, sport=sport, default_hr=hr_fallback, default_cadence=avg_cadence)
    canonical_laps = normalize_splits(raw_laps, sport=sport, default_hr=hr_fallback, default_cadence=avg_cadence)

    # Live GPS & Telemetry extraction
    gps_track = details.get("gps_track")
    telemetry_stream = details.get("telemetry_stream")

    # Ingest metricDescriptors & activityDetailMetrics if available
    if not telemetry_stream and "metricDescriptors" in details and "activityDetailMetrics" in details:
        parsed_stream = parse_garmin_activity_detail_metrics(details, dur_sec=dur_sec, avg_hr=hr_fallback)
        if parsed_stream:
            geo_pts = parsed_stream.pop("_geo_points", None)
            telemetry_stream = parsed_stream
            if not gps_track and geo_pts:
                min_lat = min(p[0] for p in geo_pts)
                max_lat = max(p[0] for p in geo_pts)
                min_lon = min(p[1] for p in geo_pts)
                max_lon = max(p[1] for p in geo_pts)
                gps_track = {
                    "polyline": encode_polyline([(p[0], p[1]) for p in geo_pts]),
                    "points": geo_pts,
                    "bounds": [[min_lat, min_lon], [max_lat, max_lon]],
                }

    if not gps_track and "geoPolylineDTO" in details and isinstance(details["geoPolylineDTO"], dict):
        poly_raw = details["geoPolylineDTO"].get("polyline")
        if isinstance(poly_raw, str) and poly_raw:
            pts = decode_polyline(poly_raw)
            if pts:
                min_lat = min(p[0] for p in pts)
                max_lat = max(p[0] for p in pts)
                min_lon = min(p[1] for p in pts)
                max_lon = max(p[1] for p in pts)
                pts_with_telemetry = []
                for idx_p, p in enumerate(pts):
                    e_val = 0.0
                    h_val = hr_fallback
                    if telemetry_stream:
                        elevs = telemetry_stream.get("elevation") or []
                        hrs = telemetry_stream.get("hr") or []
                        if elevs:
                            s_idx = int((idx_p / max(1, len(pts) - 1)) * (len(elevs) - 1))
                            e_val = elevs[s_idx]
                        if hrs:
                            s_idx = int((idx_p / max(1, len(pts) - 1)) * (len(hrs) - 1))
                            h_val = hrs[s_idx]
                    pts_with_telemetry.append([p[0], p[1], e_val, h_val])

                gps_track = {
                    "polyline": poly_raw,
                    "points": pts_with_telemetry,
                    "bounds": [[min_lat, min_lon], [max_lat, max_lon]],
                }
        elif isinstance(poly_raw, list) and poly_raw:
            pts_full: List[List[float]] = []
            lat_lon_pairs: List[Tuple[float, float]] = []
            time_stream: List[int] = []
            elev_stream: List[float] = []
            hr_stream: List[int] = []
            for idx_pt, pt in enumerate(poly_raw):
                lat_raw = None
                lon_raw = None
                alt_raw = 0.0
                hr_raw = hr_fallback
                if isinstance(pt, dict):
                    lat_raw = pt.get("lat") if pt.get("lat") is not None else pt.get("latitude")
                    lon_raw = pt.get("lon") if pt.get("lon") is not None else pt.get("longitude")
                    alt_raw = pt.get("altitude") or pt.get("elevation") or 0.0
                    hr_raw = pt.get("hr") or pt.get("heartRate") or hr_fallback
                elif isinstance(pt, (list, tuple)) and len(pt) >= 2:
                    lat_raw, lon_raw = pt[0], pt[1]
                    if len(pt) >= 3 and pt[2] is not None:
                        alt_raw = pt[2]
                    if len(pt) >= 4 and pt[3] is not None:
                        hr_raw = pt[3]
                if lat_raw is not None and lon_raw is not None:
                    try:
                        lat_f = float(lat_raw)
                        lon_f = float(lon_raw)
                    except (TypeError, ValueError):
                        continue
                    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
                        continue
                    if abs(lat_f) < 0.001 and abs(lon_f) < 0.001:
                        continue
                    alt_f = round(float(alt_raw or 0.0), 1)
                    hr_i = int(float(hr_raw or hr_fallback))
                    pts_full.append([lat_f, lon_f, alt_f, hr_i])
                    lat_lon_pairs.append((lat_f, lon_f))
                    t_sec = int((idx_pt / max(1, len(poly_raw) - 1)) * dur_sec)
                    time_stream.append(t_sec)
                    elev_stream.append(alt_f)
                    hr_stream.append(hr_i)
            if pts_full:
                min_lat = min(p[0] for p in pts_full)
                max_lat = max(p[0] for p in pts_full)
                min_lon = min(p[1] for p in pts_full)
                max_lon = max(p[1] for p in pts_full)
                gps_track = {
                    "polyline": encode_polyline(lat_lon_pairs),
                    "points": pts_full,
                    "bounds": [[min_lat, min_lon], [max_lat, max_lon]],
                }
                if not telemetry_stream:
                    telemetry_stream = {
                        "time": time_stream,
                        "elevation": elev_stream,
                        "hr": hr_stream,
                    }

    if not gps_track and payload.get("gpx_bytes"):
        gps_track = parse_gpx_bytes(payload.get("gpx_bytes"))

    # If no splits (or only empty 0-duration/0-distance splits) were returned by Garmin, synthesize clean per-km splits
    has_valid_splits = any(
        (s.get("duration_seconds") or 0) > 0 or (s.get("distance_meters") or 0) > 0
        for s in canonical_splits
    )
    if (not canonical_splits or not has_valid_splits) and dur_sec > 0:
        if sport in ("strength", "weights") or dist_m <= 0:
            block_count = max(1, min(6, dur_sec // 600))
            block_dur = dur_sec // block_count
            canonical_splits = [
                {
                    "km": i + 1,
                    "split_number": i + 1,
                    "distance_meters": 0.0,
                    "duration_seconds": block_dur,
                    "split_sec": block_dur,
                    "avg_hr": hr_fallback,
                    "avg_cadence": 0,
                    "elevation_diff": 0,
                    "speed_mps": None,
                }
                for i in range(block_count)
            ]
        else:
            km_count = max(1, min(50, int(round(dist_m / 1000.0))))
            split_dist = dist_m / km_count
            split_dur = int(round(dur_sec / km_count))
            split_elev = int(round(elev_m / km_count))
            split_speed = round(split_dist / max(1, split_dur), 2)
            canonical_splits = [
                {
                    "km": i + 1,
                    "split_number": i + 1,
                    "distance_meters": round(split_dist, 1),
                    "duration_seconds": split_dur,
                    "split_sec": split_dur,
                    "avg_hr": hr_fallback,
                    "avg_cadence": avg_cadence,
                    "elevation_diff": split_elev,
                    "speed_mps": split_speed,
                }
                for i in range(km_count)
            ]
        canonical_laps = list(canonical_splits)

    if sport in ("strength", "weights"):
        gps_track = None
        summary_polyline = None
        if isinstance(telemetry_stream, dict) and isinstance(telemetry_stream.get("hr"), list) and len(telemetry_stream["hr"]) > 0:
            telemetry_stream = {
                "time": list(telemetry_stream.get("time") or list(range(len(telemetry_stream["hr"])))),
                "hr": list(telemetry_stream["hr"]),
            }
            has_streams = True
        else:
            telemetry_stream = None
            has_streams = False
    else:
        summary_polyline = (
            (gps_track.get("polyline") or gps_track.get("encoded_polyline"))
            if isinstance(gps_track, dict)
            else None
        ) or details.get("summary_polyline") or summary.get("summary_polyline") or None
        has_streams = bool(gps_track or telemetry_stream)

    return {
        "id": act_id,
        "date": start_str,
        "start_time": start_str,
        "sport": sport,
        "title": summary.get("activityName") or summary.get("title") or sport.replace("_", " ").title(),
        "distance_meters": dist_m,
        "duration_seconds": dur_sec,
        "moving_time_seconds": moving_sec,
        "calories": _extract_num(summary, ("calories", "activeKilocalories"), safe_int, round(dur_sec * 0.18)),
        "avg_hr": avg_hr,
        "max_hr": max_hr,
        "avg_pace_sec_km": avg_pace_sec_km,
        "avg_cadence": avg_cadence,
        "avg_power": safe_int(avg_power) if avg_power is not None else None,
        "avg_power_watts": safe_int(avg_power) if avg_power is not None else None,
        "elevation_gain_meters": elev_m,
        "tss": round(tss, 1),
        "training_stress_score": round(tss, 1),
        "tss_source": tss_source,
        "splits": canonical_splits,
        "laps": canonical_laps,
        "hr_zones": details.get("hr_zones") or summary.get("hr_zones") or {},
        "summary_polyline": summary_polyline,
        "has_streams": has_streams,
        "gps_track": gps_track,
        "telemetry_stream": telemetry_stream,
        "raw_activity_type": raw_activity_type,
    }


# ---------------------------------------------------------------------------
# Sync Manifest Models
# ---------------------------------------------------------------------------

class SyncHistoryEntry(BaseModel):
    timestamp: int
    datetime_utc: str
    activities_synced: int
    duration_seconds: float


class SyncManifest(BaseModel):
    """Remote sync manifest persisted to Hetzner SFTP at garmin_archive/metadata/sync_manifest.json."""
    version: str = "1.1.0"
    last_sync_timestamp: int = Field(default=0, description="Epoch seconds of high-water mark")
    last_sync_datetime: str = Field(default="1970-01-01T00:00:00Z")
    total_synced_activities: int = Field(default=0)
    synced_activity_ids: List[str] = Field(default_factory=list)
    activities_by_year: Dict[str, int] = Field(default_factory=dict)
    formats_backed_up: Dict[str, int] = Field(default_factory=lambda: {"fit": 0, "gpx": 0, "json": 0})
    archival_health: str = Field(default="healthy", description="'healthy' | 'warning' | 'error'")
    integrity_verified: bool = Field(default=True)
    history: List[SyncHistoryEntry] = Field(default_factory=list)

    def is_synced(self, activity_id: str) -> bool:
        return str(activity_id) in set(self.synced_activity_ids)

    def record_activity(
        self,
        activity_id: str,
        year: Optional[str] = None,
        formats: Optional[List[str]] = None,
    ) -> None:
        act_str = str(activity_id)
        if act_str not in self.synced_activity_ids:
            self.synced_activity_ids.append(act_str)
            self.total_synced_activities = len(self.synced_activity_ids)

            if year:
                year_key = str(year)
                self.activities_by_year[year_key] = self.activities_by_year.get(year_key, 0) + 1

            if formats:
                for fmt in formats:
                    fmt_key = fmt.lower().strip()
                    self.formats_backed_up[fmt_key] = self.formats_backed_up.get(fmt_key, 0) + 1

    def to_json(self) -> str:
        if hasattr(self, "model_dump_json"):
            return self.model_dump_json(indent=2)
        return self.json(indent=2)

    @classmethod
    def from_json(cls, text: str) -> SyncManifest:
        if hasattr(cls, "model_validate_json"):
            return cls.model_validate_json(text)
        return cls.parse_raw(text)


def verify_archive_integrity(
    sftp_client: Any,
    manifest: SyncManifest,
    base_dir: str = "garmin_archive",
) -> bool:
    """
    Reconciles remote SFTP archive inventory against manifest tracking.
    Updates manifest.archival_health and manifest.integrity_verified.
    """
    try:
        if hasattr(sftp_client, "scan_archive_inventory"):
            inv = sftp_client.scan_archive_inventory(base_dir=base_dir)
            total_inv_acts = inv.get("total_activities", 0)
        else:
            total_inv_acts = manifest.total_synced_activities

        if total_inv_acts < manifest.total_synced_activities:
            logger.warning(
                f"Archive inventory mismatch: remote has {total_inv_acts} activities, "
                f"manifest expects {manifest.total_synced_activities}."
            )
            manifest.archival_health = "warning"
            manifest.integrity_verified = False
            return False

        manifest.archival_health = "healthy"
        manifest.integrity_verified = True
        return True
    except Exception as e:
        logger.error(f"Error during archive integrity verification: {e}")
        manifest.archival_health = "warning"
        manifest.integrity_verified = False
        return False


# ---------------------------------------------------------------------------
# Remote Manifest Management
# ---------------------------------------------------------------------------

def load_remote_manifest(sftp_client: Any) -> SyncManifest:
    """Load sync manifest from SFTP or initialize a fresh one."""
    if sftp_client.file_exists(REMOTE_MANIFEST_PATH):
        try:
            content = sftp_client.read_text(REMOTE_MANIFEST_PATH)
            if content:
                logger.info(f"Loaded existing sync manifest from SFTP ({REMOTE_MANIFEST_PATH}).")
                return SyncManifest.from_json(content)
        except Exception as e:
            logger.warning(f"Failed to read sync manifest from SFTP: {e}. Starting fresh.")
    logger.info("Initializing new SyncManifest.")
    return SyncManifest()


def save_remote_manifest(sftp_client: Any, manifest: SyncManifest) -> None:
    """Persist updated manifest to SFTP atomically."""
    sftp_client.write_text_atomic(REMOTE_MANIFEST_PATH, manifest.to_json())
    logger.info(f"Updated sync manifest on SFTP: {manifest.total_synced_activities} activities tracked.")


# ---------------------------------------------------------------------------
# Incremental Pull Engine
# ---------------------------------------------------------------------------

def _normalize_iso_minute_utc(ts_val: Any) -> str:
    """Normalize timestamp string to UTC ISO minute precision (YYYY-MM-DDTHH:MM)."""
    if ts_val is None:
        return ""
    s = str(ts_val).strip()
    if not s:
        return ""
    if " " in s and "T" not in s:
        s = s.replace(" ", "T")
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone(timezone.utc)
        return dt.strftime("%Y-%m-%dT%H:%M")
    except Exception:
        return s[:16]


def _has_activity_summary_changed(summary: Dict[str, Any], existing_act: Dict[str, Any]) -> bool:
    """Compare a Garmin activity summary against an existing canonical activity record."""
    raw_start = _normalize_iso_minute_utc(
        summary.get("startTimeGMT") or summary.get("startTimeLocal") or summary.get("date")
    )
    raw_name = str(summary.get("activityName") or "").strip()
    raw_dist = round(float(summary.get("distance") or summary.get("distanceInMeters") or 0.0), 1)
    raw_dur = round(float(summary.get("duration") or summary.get("durationInSeconds") or summary.get("movingDuration") or 0.0))

    ex_start = _normalize_iso_minute_utc(existing_act.get("start_time") or existing_act.get("date"))
    ex_name = str(existing_act.get("name") or existing_act.get("title") or "").strip()
    ex_dist = round(float(existing_act.get("distance_meters") or 0.0), 1)
    ex_dur = round(float(existing_act.get("duration_seconds") or existing_act.get("moving_time_seconds") or 0.0))

    return (
        raw_start != ex_start
        or raw_name != ex_name
        or abs(raw_dist - ex_dist) > 1.0
        or abs(raw_dur - ex_dur) > 2
    )


def execute_incremental_pull(
    garmin_client: GarminClientProtocol,
    sftp_client: Any,
    manifest: SyncManifest,
    staging_dir: Path,
    lookback_days: int = 90,
    force_refresh: bool = False,
    reconcile_days: int = 14,
    existing_acts_map: Optional[Dict[str, Dict[str, Any]]] = None,
    archive_individual_files: bool = True,
    raw_files_out: Optional[Dict[str, Dict[str, bytes]]] = None,
) -> Tuple[List[Dict[str, Any]], int]:
    """
    Incremental activity pull using high-water mark:
    1. Determine query window: [min(last_sync, now) - reconcile_days, now] (or now - lookback_days if initial/forced).
    2. Query activity summaries via garmin_client.
    3. Filter out unchanged activities already recorded in manifest (unless force_refresh is True).
    4. Detect retroactive deletions within [start_ts + 86400, end_ts].
    5. For each new/modified activity:
       - Fetch detail JSON & download .FIT binary.
       - Stage files in .raw_staging/activities/{YYYY}/{MM}/.
       - Upload to Hetzner SFTP and verify remote file size.
       - Update manifest tracked IDs.
    """
    now = int(time.time())

    if manifest.last_sync_timestamp > 0 and not force_refresh:
        start_ts = max(0, min(manifest.last_sync_timestamp, now) - (reconcile_days * 86400))
    else:
        start_ts = max(0, now - (lookback_days * 86400))

    end_ts = now
    logger.info(
        f"Querying Garmin activities in range {start_ts} to {end_ts} "
        f"(lookback={lookback_days}d, reconcile={reconcile_days}d, force={force_refresh})."
    )

    summaries = garmin_client.get_activities(start_ts, end_ts)
    logger.info(f"Retrieved {len(summaries)} activity candidates from Garmin API.")

    synced_id_set = set(manifest.synced_activity_ids)
    new_summaries = [
        s for s in summaries
        if force_refresh
        or str(s.get("activityId")) not in synced_id_set
        or (
            existing_acts_map is not None
            and str(s.get("activityId")) in existing_acts_map
            and _has_activity_summary_changed(s, existing_acts_map[str(s.get("activityId"))])
        )
    ]
    logger.info(f"Found {len(new_summaries)} new or modified activities requiring ingestion and archival.")

    # Detect retroactive deletions within safe window [start_ts + 86400, end_ts]
    if isinstance(summaries, list) and existing_acts_map is not None and not force_refresh:
        returned_ids = {str(s.get("activityId")) for s in summaries if s.get("activityId") is not None}
        safe_del_start = start_ts + 86400
        for act_id, ex_act in list(existing_acts_map.items()):
            ts_str = str(ex_act.get("start_time") or ex_act.get("date") or "")
            if not ts_str:
                continue
            try:
                dt = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                ex_ts = int(dt.timestamp())
            except Exception:
                continue
            if safe_del_start <= ex_ts <= end_ts and act_id not in returned_ids:
                logger.info(
                    f"Retroactive deletion detected: removing activity {act_id} ({ex_act.get('date')}) "
                    "no longer present in Garmin Connect."
                )
                del existing_acts_map[act_id]
                if act_id in manifest.synced_activity_ids:
                    manifest.synced_activity_ids.remove(act_id)
                manifest.total_synced_activities = len(manifest.synced_activity_ids)

    activities_dir = staging_dir / "activities"
    activities_dir.mkdir(parents=True, exist_ok=True)

    synced_count = 0
    all_current_activities: List[Dict[str, Any]] = []

    for summary in new_summaries:
        activity_id = str(summary.get("activityId"))
        start_time_str = summary.get("startTimeLocal") or summary.get("startTimeGMT") or ""

        # Determine year/month partitioning
        try:
            dt = datetime.fromisoformat(start_time_str.replace("Z", "+00:00"))
            year_str = f"{dt.year:04d}"
            month_str = f"{dt.month:02d}"
        except Exception:
            year_str = datetime.now(timezone.utc).strftime("%Y")
            month_str = datetime.now(timezone.utc).strftime("%m")

        local_subfolder = activities_dir / year_str / month_str
        local_subfolder.mkdir(parents=True, exist_ok=True)
        remote_subfolder = f"garmin_archive/activities/{year_str}/{month_str}"

        # 1. Fetch details
        try:
            sig = inspect.signature(garmin_client.get_activity_details)
            if "include_extended_details" in sig.parameters or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
            ):
                details = garmin_client.get_activity_details(
                    activity_id, include_extended_details=archive_individual_files
                )
            else:
                details = garmin_client.get_activity_details(activity_id)
        except (TypeError, ValueError):
            details = garmin_client.get_activity_details(activity_id)
        combined_payload = {"summary": summary, "details": details}
        backed_up_formats = ["json"]

        # 2. Stage & Upload JSON summary (legacy mode only)
        if archive_individual_files:
            local_json_path = local_subfolder / f"{activity_id}_summary.json"
            with open(local_json_path, "w", encoding="utf-8") as f:
                json.dump(combined_payload, f, indent=2)

            remote_json_path = f"{remote_subfolder}/{activity_id}_summary.json"
            sftp_client.put_file(local_json_path, remote_json_path)

        # 3. Download, Stage & Upload .FIT file
        fit_bytes = garmin_client.download_fit_file(activity_id)
        if fit_bytes:
            if archive_individual_files:
                local_fit_path = local_subfolder / f"{activity_id}.fit"
                with open(local_fit_path, "wb") as f:
                    f.write(fit_bytes)

                remote_fit_path = f"{remote_subfolder}/{activity_id}.fit"
                sftp_client.put_file(local_fit_path, remote_fit_path)
            elif raw_files_out is not None:
                raw_files_out.setdefault(year_str, {})[f"{activity_id}.fit"] = fit_bytes
            backed_up_formats.append("fit")

        # 4. Download, Stage & Upload .GPX file (outdoor activities)
        sport_resolved = resolve_sport_taxonomy(summary)
        raw_type_key = (
            summary.get("activityType", {}).get("typeKey")
            if isinstance(summary.get("activityType"), dict)
            else summary.get("activityType")
            or summary.get("typeKey")
            or ""
        )
        raw_type_lower = str(raw_type_key).strip().lower()
        indoor_types = {"indoor_cycling", "treadmill_running", "strength_training", "yoga"}
        has_polyline = bool(summary.get("hasPolyline"))
        skip_gpx = (
            sport_resolved in ("strength", "weights")
            or raw_type_lower in indoor_types
        ) and not has_polyline

        gpx_bytes = None
        if not skip_gpx:
            if hasattr(garmin_client, "download_gpx_file"):
                gpx_bytes = garmin_client.download_gpx_file(activity_id)
            elif hasattr(garmin_client, "fetch_gpx_file"):
                gpx_bytes = garmin_client.fetch_gpx_file(activity_id)

        if gpx_bytes:
            combined_payload["gpx_bytes"] = gpx_bytes
            if archive_individual_files:
                local_gpx_path = local_subfolder / f"{activity_id}.gpx"
                with open(local_gpx_path, "wb") as f:
                    f.write(gpx_bytes)

                remote_gpx_path = f"{remote_subfolder}/{activity_id}.gpx"
                sftp_client.put_file(local_gpx_path, remote_gpx_path)
            elif raw_files_out is not None:
                raw_files_out.setdefault(year_str, {})[f"{activity_id}.gpx"] = gpx_bytes
            backed_up_formats.append("gpx")

        # 5. Mark synced in manifest with multi-year and format accounting
        manifest.record_activity(activity_id, year=year_str, formats=backed_up_formats)
        synced_count += 1
        all_current_activities.append(combined_payload)

    # Bump high-water mark timestamp
    manifest.last_sync_timestamp = end_ts
    manifest.last_sync_datetime = datetime.now(timezone.utc).isoformat()
    return all_current_activities, synced_count


INDOOR_NON_GPS_TYPES: Set[str] = {
    "indoor_cycling",
    "virtual_ride",
    "treadmill_running",
    "indoor_running",
    "indoor_rowing",
    "elliptical",
    "stair_climbing",
    "floor_climbing",
    "strength_training",
    "functional_strength_training",
    "yoga",
    "pilates",
    "stretching",
    "mobility",
    "lap_swimming",
    "indoor_climbing",
    "breathwork",
    "meditation",
    "indoor_cardio",
    "hiit",
    "cardio_training",
    "fitness_equipment",
}


def _is_outdoor_gps_candidate(act: Dict[str, Any]) -> bool:
    """Return True if an activity could plausibly have outdoor GPS coordinates."""
    sport = str(act.get("sport") or "").strip().lower()
    if sport in ("strength", "weights", "yoga"):
        return False
    raw_type = str(act.get("raw_activity_type") or "").strip().lower()
    if raw_type in INDOOR_NON_GPS_TYPES:
        return False
    dist_m = safe_float(act.get("distance_meters")) or 0.0
    if dist_m > 10.0:
        return True
    return sport in ("hiking", "running", "cycling", "walking", "skiing", "snowboarding", "rowing")


def _shard_has_valid_gps(act: Dict[str, Any], shard: Optional[Dict[str, Any]]) -> bool:
    """Return True if either the stream shard or activity already contains a usable GPS track."""
    if isinstance(shard, dict):
        gt = shard.get("gps_track")
        if isinstance(gt, dict):
            pts = gt.get("points")
            if isinstance(pts, list) and len(pts) >= 2:
                return True
            poly = gt.get("polyline") or gt.get("encoded_polyline")
            if isinstance(poly, str) and len(poly) >= 2:
                return True
    sp = act.get("summary_polyline")
    if isinstance(sp, str) and len(sp) >= 2:
        return True
    return False


def _call_get_activity_details(
    garmin_client: Any,
    activity_id: str,
    include_extended_details: bool = False,
    gps_only: bool = False,
) -> Optional[Dict[str, Any]]:
    """Invoke garmin_client.get_activity_details while staying compatible with custom/mock signatures."""
    try:
        sig = inspect.signature(garmin_client.get_activity_details)
        has_varkw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
        kwargs: Dict[str, Any] = {}
        if has_varkw or "include_extended_details" in sig.parameters:
            kwargs["include_extended_details"] = include_extended_details
        if has_varkw or "gps_only" in sig.parameters:
            kwargs["gps_only"] = gps_only
        return garmin_client.get_activity_details(activity_id, **kwargs)
    except (TypeError, ValueError):
        return garmin_client.get_activity_details(activity_id)


def _extract_gpx_from_raw_zip(
    parquet_vault: Any,
    year_str: str,
    activity_id: str,
    zip_cache: Dict[str, Optional[Path]],
) -> Optional[Dict[str, Any]]:
    """Attempt zero-API GPS extraction from archived raw_YYYY.zip if {activity_id}.gpx exists."""
    if year_str not in zip_cache:
        local_zip = parquet_vault.local_raw_zip_path(year_str)
        if not local_zip.exists() and parquet_vault.storage_client is not None:
            try:
                parquet_vault._pull_file(f"raw_{year_str}.zip", local_zip)
            except Exception:
                pass
        zip_cache[year_str] = local_zip if local_zip.exists() else None

    zpath = zip_cache.get(year_str)
    if zpath is None or not zpath.exists():
        return None
    member_name = f"{activity_id}.gpx"
    try:
        with zipfile.ZipFile(zpath, "r") as zf:
            if member_name in zf.namelist():
                return parse_gpx_bytes(zf.read(member_name))
    except Exception:
        return None
    return None


def backfill_historical_activities_and_gps(
    garmin_client: Any,
    parquet_vault: Any,
    manifest: SyncManifest,
    existing_acts_map: Dict[str, Dict[str, Any]],
    streams_by_year: Dict[str, Dict[str, Any]],
    dirty_years: Set[str],
    local_streams_dir: Path,
    get_vault_year_streams: Callable[[str], Dict[str, Any]],
    backfill_history: bool = False,
    backfill_gps: bool = False,
    batch_limit: int = 400,
    max_wall_seconds: float = 900.0,
    throttle_seconds: float = 0.15,
) -> Dict[str, int]:
    """
    Resumable historical activity discovery & missing GPS track backfill:
    1. When `backfill_history=True`, enumerates the full Garmin Connect activity catalog
       (bypassing the 90-day lookback cap) and ingests any missing historical activities.
    2. When `backfill_gps=True` (or `backfill_history=True`), scans all outdoor activities in
       the vault lacking a GPS track and enriches them from `raw_YYYY.zip` (0 API calls) or
       lightweight Garmin Connect GPS calls, marking confirmed GPS-less activities with
       `gps_checked=True` so future runs never re-query them.
    Gracefully checkpoints on GarminRateLimitError or wall-clock budget exhaustion.
    """
    t0 = time.monotonic()
    stats = {
        "discovered_new": 0,
        "gps_enriched_zip": 0,
        "gps_enriched_api": 0,
        "confirmed_no_gps": 0,
        "remaining_missing_activities": 0,
        "remaining_missing_gps": 0,
        "rate_limited": 0,
    }
    api_calls_used = 0

    def _budget_exceeded() -> bool:
        if batch_limit > 0 and api_calls_used >= batch_limit:
            return True
        if max_wall_seconds > 0 and (time.monotonic() - t0) >= max_wall_seconds:
            return True
        return False

    # Phase 1: Discover and ingest missing historical activities from Garmin Connect
    if backfill_history and garmin_client is not None:
        all_summaries: List[Dict[str, Any]] = []
        try:
            if hasattr(garmin_client, "get_all_activities"):
                all_summaries = garmin_client.get_all_activities()
            else:
                all_summaries = garmin_client.get_activities(0, int(time.time()))
        except GarminRateLimitError as e:
            logger.warning(f"Rate limited while enumerating full Garmin history: {e}")
            stats["rate_limited"] = 1
        except Exception as e:
            logger.warning(f"Could not enumerate full Garmin history: {e}")

        missing_summaries = [
            s for s in all_summaries
            if isinstance(s, dict)
            and s.get("activityId") is not None
            and str(s.get("activityId")) not in existing_acts_map
        ]
        logger.info(
            f"Historical discovery: Garmin Connect returned {len(all_summaries)} total activities; "
            f"{len(missing_summaries)} missing from vault."
        )

        for idx, summary in enumerate(missing_summaries):
            if _budget_exceeded():
                stats["remaining_missing_activities"] = len(missing_summaries) - idx
                logger.info(
                    f"Historical discovery budget reached after {stats['discovered_new']} new activities; "
                    f"{stats['remaining_missing_activities']} remaining for next run."
                )
                break

            aid = str(summary.get("activityId"))
            try:
                details = _call_get_activity_details(
                    garmin_client, aid, include_extended_details=False, gps_only=False
                ) or {}
                api_calls_used += 1
            except GarminRateLimitError as e:
                logger.warning(f"Rate limit hit during historical activity discovery at {aid}: {e}")
                stats["rate_limited"] = 1
                stats["remaining_missing_activities"] = len(missing_summaries) - idx
                break
            except Exception as e:
                logger.warning(f"Skipping historical activity {aid} due to fetch error: {e}")
                continue

            combined: Dict[str, Any] = {"summary": summary, "details": details}
            norm_act = normalize_garmin_activity(combined)

            # Fallback to GPX download if outdoor activity still has no GPS track
            if (
                _is_outdoor_gps_candidate(norm_act)
                and not _shard_has_valid_gps(norm_act, {"gps_track": norm_act.get("gps_track")})
                and hasattr(garmin_client, "download_gpx_file")
            ):
                try:
                    gpx_bytes = garmin_client.download_gpx_file(aid)
                    if gpx_bytes:
                        gpx_track = parse_gpx_bytes(gpx_bytes)
                        if gpx_track:
                            norm_act["gps_track"] = gpx_track
                            norm_act["summary_polyline"] = gpx_track.get("polyline")
                            norm_act["has_streams"] = True
                except GarminRateLimitError as e:
                    logger.warning(f"Rate limit hit downloading GPX for {aid}: {e}")
                    stats["rate_limited"] = 1
                    break
                except Exception:
                    pass

            date_str = str(norm_act.get("start_time") or norm_act.get("date") or "")
            year_str = date_str[:4] if len(date_str) >= 4 and date_str[:4].isdigit() else "unknown"
            shard_obj: Dict[str, Any] = {
                "id": aid,
                "gps_track": norm_act.get("gps_track"),
                "telemetry_stream": norm_act.get("telemetry_stream"),
                "splits": norm_act.get("splits", []),
                "laps": norm_act.get("laps", []),
                "hr_zones": norm_act.get("hr_zones", {}),
            }
            if not _shard_has_valid_gps(norm_act, shard_obj):
                shard_obj["gps_checked"] = True

            existing_acts_map[aid] = norm_act
            y_map = get_vault_year_streams(year_str)
            y_map[aid] = shard_obj
            dirty_years.add(year_str)
            (local_streams_dir / f"{aid}.json").write_text(
                json.dumps(shard_obj, separators=(",", ":")), encoding="utf-8"
            )
            manifest.record_activity(aid, year=year_str, formats=["json"])
            stats["discovered_new"] += 1

            if throttle_seconds > 0:
                time.sleep(throttle_seconds)

    # Phase 2: Backfill missing GPS tracks on already-synced outdoor activities
    if (backfill_gps or backfill_history) and not stats["rate_limited"]:
        # Ensure all existing stream years are loaded so we can inspect gps_track & gps_checked
        for yr in parquet_vault.list_remote_stream_years():
            get_vault_year_streams(yr)

        candidates: List[Tuple[str, str, Dict[str, Any], Dict[str, Any]]] = []
        for aid, act in existing_acts_map.items():
            if not isinstance(act, dict) or not _is_outdoor_gps_candidate(act):
                continue
            date_str = str(act.get("start_time") or act.get("date") or "")
            year_str = date_str[:4] if len(date_str) >= 4 and date_str[:4].isdigit() else "unknown"
            y_map = get_vault_year_streams(year_str)
            shard = y_map.get(aid)
            if isinstance(shard, dict) and shard.get("gps_checked"):
                continue
            if _shard_has_valid_gps(act, shard):
                continue
            candidates.append((date_str, year_str, act, shard if isinstance(shard, dict) else {"id": aid}))

        # Process newest-first so recent seasons fill in immediately
        candidates.sort(key=lambda item: item[0], reverse=True)
        logger.info(f"GPS backfill: found {len(candidates)} outdoor activities missing GPS tracks across vault.")

        zip_cache: Dict[str, Optional[Path]] = {}
        processed_count = 0
        for idx, (_date_str, year_str, act, shard) in enumerate(candidates):
            aid = str(act.get("id") or "")
            if not aid:
                continue

            # 1. Free local/archived raw_YYYY.zip GPX extraction (0 API calls)
            gpx_track = _extract_gpx_from_raw_zip(parquet_vault, year_str, aid, zip_cache)
            if gpx_track is not None:
                shard["gps_track"] = gpx_track
                shard.pop("gps_checked", None)
                act["summary_polyline"] = gpx_track.get("polyline")
                act["has_streams"] = True
                y_map = get_vault_year_streams(year_str)
                y_map[aid] = shard
                dirty_years.add(year_str)
                (local_streams_dir / f"{aid}.json").write_text(
                    json.dumps(shard, separators=(",", ":")), encoding="utf-8"
                )
                stats["gps_enriched_zip"] += 1
                processed_count += 1
                continue

            if garmin_client is None:
                continue

            if _budget_exceeded():
                stats["remaining_missing_gps"] = len(candidates) - idx
                logger.info(
                    f"GPS backfill budget reached (zip={stats['gps_enriched_zip']}, "
                    f"api={stats['gps_enriched_api']}, no_gps={stats['confirmed_no_gps']}); "
                    f"{stats['remaining_missing_gps']} remaining for next run."
                )
                break

            # 2. Lightweight Garmin API fetch (gps_only=True -> 1 API call)
            try:
                details = _call_get_activity_details(
                    garmin_client, aid, include_extended_details=False, gps_only=True
                ) or {}
                api_calls_used += 1
            except GarminRateLimitError as e:
                logger.warning(f"Rate limit hit during GPS backfill at activity {aid}: {e}")
                stats["rate_limited"] = 1
                stats["remaining_missing_gps"] = len(candidates) - idx
                break
            except Exception as e:
                logger.warning(f"Transient error fetching GPS for {aid}: {e}")
                continue

            probe_norm = normalize_garmin_activity({
                "summary": {
                    "activityId": aid,
                    "activityType": {"typeKey": act.get("raw_activity_type") or act.get("sport") or "other"},
                    "duration": act.get("duration_seconds") or 0,
                    "distance": act.get("distance_meters") or 0,
                    "averageHR": act.get("avg_hr"),
                },
                "details": details,
            })
            fetched_gps = probe_norm.get("gps_track")

            # 3. Fallback to GPX download if details lacked geoPolylineDTO
            if fetched_gps is None and hasattr(garmin_client, "download_gpx_file"):
                try:
                    gpx_bytes = garmin_client.download_gpx_file(aid)
                    if gpx_bytes:
                        fetched_gps = parse_gpx_bytes(gpx_bytes)
                except GarminRateLimitError as e:
                    logger.warning(f"Rate limit hit downloading GPX during backfill for {aid}: {e}")
                    stats["rate_limited"] = 1
                    stats["remaining_missing_gps"] = len(candidates) - idx
                    break
                except Exception:
                    pass

            y_map = get_vault_year_streams(year_str)
            if fetched_gps is not None:
                shard["gps_track"] = fetched_gps
                shard.pop("gps_checked", None)
                if not shard.get("telemetry_stream") and probe_norm.get("telemetry_stream"):
                    shard["telemetry_stream"] = probe_norm.get("telemetry_stream")
                act["summary_polyline"] = fetched_gps.get("polyline")
                act["has_streams"] = True
                stats["gps_enriched_api"] += 1
            else:
                shard["gps_checked"] = True
                stats["confirmed_no_gps"] += 1

            y_map[aid] = shard
            dirty_years.add(year_str)
            (local_streams_dir / f"{aid}.json").write_text(
                json.dumps(shard, separators=(",", ":")), encoding="utf-8"
            )
            processed_count += 1

            if processed_count % 50 == 0:
                logger.info(
                    f"GPS backfill progress: {processed_count}/{len(candidates)} processed "
                    f"(enriched_api={stats['gps_enriched_api']}, enriched_zip={stats['gps_enriched_zip']}, "
                    f"no_gps={stats['confirmed_no_gps']})."
                )

            if throttle_seconds > 0:
                time.sleep(throttle_seconds)

    logger.info(
        f"Historical backfill summary: discovered_new={stats['discovered_new']}, "
        f"gps_enriched_zip={stats['gps_enriched_zip']}, gps_enriched_api={stats['gps_enriched_api']}, "
        f"confirmed_no_gps={stats['confirmed_no_gps']}, "
        f"remaining_missing_activities={stats['remaining_missing_activities']}, "
        f"remaining_missing_gps={stats['remaining_missing_gps']}."
    )
    return stats


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _resolve_storage_provider(storage_client: Any) -> str:
    if storage_client is None:
        return "Hetzner Storage Box"
    cls_name = type(storage_client).__name__
    if "GDrive" in cls_name or "Drive" in cls_name:
        return "Google Drive"
    if "Composite" in cls_name:
        return "Google Drive + Hetzner Storage Box"
    return "Hetzner Storage Box"


def _best_20min_power(power_stream: List[Any], time_stream: Optional[List[Any]] = None, dur_sec: int = 0) -> Optional[float]:
    if not power_stream:
        return None
    powers = [float(p or 0.0) for p in power_stream]
    n = len(powers)
    if time_stream and len(time_stream) == n:
        times = [float(t or 0.0) for t in time_stream]
        total_span = times[-1] - times[0]
        if total_span >= 1200.0:
            best = 0.0
            left = 0
            window_sum = 0.0
            for right in range(n):
                window_sum += powers[right]
                while left + 1 < right and (times[right] - times[left + 1]) >= 1200.0:
                    window_sum -= powers[left]
                    left += 1
                if (times[right] - times[left]) >= 1200.0:
                    count = right - left + 1
                    best = max(best, window_sum / count)
            return best if best > 0 else None
    elif dur_sec >= 1200 and n > 0:
        samples_per_20m = max(1, int(round(n * (1200.0 / dur_sec))))
        if samples_per_20m <= n:
            window_sum = sum(powers[:samples_per_20m])
            best = window_sum / samples_per_20m
            for idx in range(samples_per_20m, n):
                window_sum += powers[idx] - powers[idx - samples_per_20m]
                best = max(best, window_sum / samples_per_20m)
            return best if best > 0 else None
    return None


def derive_athlete_profile(
    activities: List[Dict[str, Any]],
    wellness_daily: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Derive live athlete_profile strictly from real wellness (30d median resting_hr, latest vo2max)
    and activities (99.5th percentile max_hr, best 20-min power * 0.95 for ftp).
    Returns None for any metric absent from real data rather than inventing hardcoded defaults.
    """
    rest_hr: Optional[int] = None
    vo2max: Optional[float] = None
    if wellness_daily:
        sorted_w = sorted(
            [w for w in wellness_daily if isinstance(w, dict) and w.get("date")],
            key=lambda w: str(w.get("date"))[:10],
        )
        recent_30 = sorted_w[-30:]
        rhrs = [
            float(w.get("resting_hr") if w.get("resting_hr") is not None else w.get("resting_heart_rate"))
            for w in recent_30
            if (w.get("resting_hr") is not None or w.get("resting_heart_rate") is not None)
            and float(w.get("resting_hr") if w.get("resting_hr") is not None else w.get("resting_heart_rate")) > 0
        ]
        if rhrs:
            rest_hr = int(round(statistics.median(rhrs)))

        for w in reversed(sorted_w):
            v_run = w.get("vo2max_running")
            v_cyc = w.get("vo2max_cycling")
            cand_v = v_run if v_run is not None else v_cyc
            if cand_v is not None and float(cand_v) > 0:
                vo2max = round(float(cand_v), 1)
                break

    max_hrs = sorted(
        float(a["max_hr"])
        for a in activities
        if isinstance(a, dict) and a.get("max_hr") is not None and float(a["max_hr"]) > 0
    )
    if max_hrs:
        idx = 0.995 * (len(max_hrs) - 1)
        lo = int(math.floor(idx))
        hi = int(math.ceil(idx))
        p995 = max_hrs[lo] + (max_hrs[hi] - max_hrs[lo]) * (idx - lo)
        max_hr: Optional[int] = int(round(p995))
    else:
        max_hr = None

    best_20m: Optional[float] = None
    for a in activities:
        if not isinstance(a, dict):
            continue
        if str(a.get("sport") or "").lower() not in ("cycling", "cycle"):
            continue
        dur_s = int(a.get("duration_seconds") or 0)
        tel = a.get("telemetry_stream")
        if isinstance(tel, dict) and isinstance(tel.get("power"), list) and tel["power"]:
            cand_20 = _best_20min_power(tel["power"], tel.get("time"), dur_s)
            if cand_20 is not None and (best_20m is None or cand_20 > best_20m):
                best_20m = cand_20
        elif dur_s >= 1200:
            avg_p = safe_float(a.get("avg_power") or a.get("avg_power_watts"))
            if avg_p is not None and avg_p > 0:
                if best_20m is None or avg_p > best_20m:
                    best_20m = avg_p

    ftp: Optional[int] = int(round(best_20m * 0.95)) if best_20m is not None and best_20m > 0 else None
    lthr: Optional[int] = int(round(max_hr * 0.875)) if max_hr is not None else None

    return {
        "vo2max": vo2max,
        "cycling_ftp": ftp,
        "ftp": ftp,
        "lthr": lthr,
        "max_hr": max_hr,
        "rest_hr": rest_hr,
    }


# ---------------------------------------------------------------------------
# Main Sync Pipeline Runner
# ---------------------------------------------------------------------------

def run_sync_pipeline(
    mock_mode: bool = False,
    force_refresh: bool = False,
    reprocess_archive: bool = False,
    lookback_days: int = 90,
    reconcile_days: int = 14,
    fast_sync: bool = True,
    backfill_history: bool = False,
    backfill_gps: bool = False,
    backfill_batch_limit: int = 400,
    staging_dir: Union[Path, str] = Path(".raw_staging"),
    output_rollup: Union[Path, str] = Path(".staging/dashboard_rollup.json"),
    sftp_client: Optional[Any] = None,
    garmin_client: Optional[GarminClientProtocol] = None,
    storage_backend: Optional[str] = None,
) -> int:
    """
    Main ingestion execution coordinator:
    1. Initialize SFTP/GDrive and Garmin clients (Live or Mock based on mode/credentials).
    2. Detect storage backend ('parquet' DuckDB/Parquet vault vs 'legacy' JSON archive).
    3. Execute incremental activity pull and archival (or offline archive walk when reprocess_archive=True).
    4. Invoke Rollup Compiler to generate dashboard_rollup.json.
    5. Guarantee complete purging of .raw_staging/ and .vault_work/ in finally block.
    """
    start_time = time.time()
    staging_dir_path = Path(staging_dir).resolve()
    staging_dir_path.mkdir(parents=True, exist_ok=True)
    output_rollup_path = Path(output_rollup).resolve()
    vault_work_path = (staging_dir_path.parent / ".vault_work").resolve()

    # Determine execution mode
    credentials = GarminCredentials.from_env()
    sftp_config = SFTPConfig.from_env()
    gdrive_config = GDriveConfig.from_env()
    has_storage = (sftp_client is not None) or (sftp_config is not None) or (gdrive_config is not None)
    is_mock = mock_mode or (not has_storage) or (
        credentials is None and not reprocess_archive and garmin_client is None
    )

    resolved_backend = (storage_backend or os.environ.get("STORAGE_BACKEND", "auto")).strip().lower()

    owns_sftp = sftp_client is None
    active_garmin: Optional[GarminClientProtocol] = None

    if is_mock:
        logger.info("Operating in MOCK MODE: utilizing synthetic generator and in-memory mock SFTP.")
        active_sftp = sftp_client if sftp_client is not None else MockSFTPClient()
        token_store = SFTPTokenStore(active_sftp, REMOTE_SESSION_PATH)
        active_garmin = (
            garmin_client
            if garmin_client is not None
            else MockGarminClient(seed=42, token_store=token_store)
        )
    else:
        logger.info("Operating in LIVE MODE: connecting to storage (Google Drive / Hetzner SFTP).")
        active_sftp = sftp_client if sftp_client is not None else get_storage_client(force_mock=False)
        if reprocess_archive:
            logger.info("Offline archive reprocessing enabled: skipping LiveGarminClient initialization.")
            active_garmin = None
        else:
            token_store = SFTPTokenStore(active_sftp, REMOTE_SESSION_PATH)
            active_garmin = (
                garmin_client
                if garmin_client is not None
                else LiveGarminClient(api_key_or_credentials=credentials, token_store=token_store)
            )

    try:
        from src.storage.parquet_vault import ParquetVault, VaultManifest

        parquet_vault: Optional[ParquetVault] = None
        use_parquet_vault = False
        if not is_mock and resolved_backend != "legacy":
            candidate_vault = ParquetVault(work_dir=vault_work_path, storage_client=active_sftp)
            if resolved_backend == "parquet" or candidate_vault.has_remote_vault():
                use_parquet_vault = True
                parquet_vault = candidate_vault
                logger.info("Using DuckDB + ZSTD Parquet vault backend (garmin_archive/vault/).")

        if use_parquet_vault and parquet_vault is not None:
            v_manifest = VaultManifest() if force_refresh else parquet_vault.load_manifest()
            manifest = SyncManifest(
                last_sync_timestamp=v_manifest.last_sync_timestamp,
                last_sync_datetime=v_manifest.last_sync_datetime or "",
                total_synced_activities=v_manifest.total_synced_activities,
                synced_activity_ids=list(v_manifest.synced_activity_ids),
            )

            existing_acts_map: Dict[str, Dict[str, Any]] = {}
            if not force_refresh:
                for item in parquet_vault.load_activities(pull_remote=True):
                    if isinstance(item, dict) and item.get("id") is not None:
                        existing_acts_map[str(item["id"])] = item

            raw_files_by_year: Dict[str, Dict[str, bytes]] = {}
            if reprocess_archive:
                new_activities, count = [], 0
            else:
                new_activities, count = execute_incremental_pull(
                    garmin_client=active_garmin,
                    sftp_client=active_sftp,
                    manifest=manifest,
                    staging_dir=staging_dir_path,
                    lookback_days=lookback_days,
                    force_refresh=force_refresh,
                    reconcile_days=reconcile_days,
                    existing_acts_map=existing_acts_map,
                    archive_individual_files=False,
                    raw_files_out=raw_files_by_year,
                )

            # Archive newly downloaded .fit/.gpx into yearly raw_YYYY.zip
            for yr_str, files_map in sorted(raw_files_by_year.items()):
                if files_map:
                    _, total_members = parquet_vault.append_raw_files(yr_str, files_map)
                    v_manifest.raw_zip_years[yr_str] = total_members

            local_streams_dir = output_rollup_path.parent / "streams"
            if reprocess_archive and local_streams_dir.exists():
                shutil.rmtree(local_streams_dir, ignore_errors=True)
            local_streams_dir.mkdir(parents=True, exist_ok=True)

            streams_by_year: Dict[str, Dict[str, Any]] = {}
            dirty_years: Set[str] = set()

            def _get_vault_year_streams(y_str: str) -> Dict[str, Any]:
                if y_str not in streams_by_year:
                    streams_by_year[y_str] = parquet_vault.load_year_streams(y_str, pull_remote=True)
                return streams_by_year[y_str]

            for payload in new_activities:
                norm_act = normalize_garmin_activity(payload)
                act_id_str = str(norm_act["id"])
                existing_acts_map[act_id_str] = norm_act
                shard_obj = {
                    "id": act_id_str,
                    "gps_track": norm_act.get("gps_track"),
                    "telemetry_stream": norm_act.get("telemetry_stream"),
                    "splits": norm_act.get("splits", []),
                    "laps": norm_act.get("laps", []),
                    "hr_zones": norm_act.get("hr_zones", {}),
                }
                (local_streams_dir / f"{act_id_str}.json").write_text(
                    json.dumps(shard_obj, separators=(",", ":")), encoding="utf-8"
                )
                date_str = str(norm_act.get("start_time") or norm_act.get("date") or "")
                year_str = date_str[:4] if len(date_str) >= 4 and date_str[:4].isdigit() else "unknown"
                y_map = _get_vault_year_streams(year_str)
                y_map[act_id_str] = shard_obj
                dirty_years.add(year_str)

            if (backfill_history or backfill_gps) and not reprocess_archive:
                backfill_historical_activities_and_gps(
                    garmin_client=active_garmin,
                    parquet_vault=parquet_vault,
                    manifest=manifest,
                    existing_acts_map=existing_acts_map,
                    streams_by_year=streams_by_year,
                    dirty_years=dirty_years,
                    local_streams_dir=local_streams_dir,
                    get_vault_year_streams=_get_vault_year_streams,
                    backfill_history=backfill_history,
                    backfill_gps=backfill_gps,
                    batch_limit=backfill_batch_limit,
                )

            canonical_acts = reprocess_canonical_activities(list(existing_acts_map.values()))

            # Always stage ALL stream years from the Parquet vault so encrypt.py packs
            # every year with the exact same salt/key as data.enc and indexes 100% of activities.
            all_stream_years = sorted(set(dirty_years) | set(parquet_vault.list_remote_stream_years()))
            stream_index_by_id: Dict[str, Dict[str, Any]] = {}
            for y_str in all_stream_years:
                y_map = _get_vault_year_streams(y_str)
                for aid_s, shard_obj in y_map.items():
                    stream_index_by_id[aid_s] = shard_obj
                    local_shard = local_streams_dir / f"{aid_s}.json"
                    if not local_shard.exists():
                        local_shard.write_text(
                            json.dumps(shard_obj, separators=(",", ":")), encoding="utf-8"
                        )

            vault_hashes = getattr(v_manifest, "content_hashes", None)
            if not isinstance(vault_hashes, dict):
                vault_hashes = getattr(v_manifest, "file_hashes", None)

            def _push_if_hash_changed(filename: str, local_path: Path) -> None:
                if isinstance(vault_hashes, dict) and local_path.exists():
                    new_h = _file_sha256(local_path)
                    if vault_hashes.get(filename) == new_h:
                        logger.debug(f"Parquet {filename} unchanged (sha256={new_h[:12]}); skipping upload.")
                        return
                    parquet_vault._push_file(local_path, filename)
                    vault_hashes[filename] = new_h

            for y_str in sorted(dirty_years):
                use_hash_check = isinstance(vault_hashes, dict)
                cnt = parquet_vault.save_year_streams(
                    y_str, streams_by_year[y_str], push_remote=not use_hash_check
                )
                if use_hash_check:
                    _push_if_hash_changed(f"streams_{y_str}.parquet", parquet_vault.local_streams_path(y_str))
                v_manifest.stream_years[y_str] = cnt

            # Ensure has_streams and summary_polyline are preserved on canonical_acts before saving/compiling
            for act in canonical_acts:
                aid_s = str(act.get("id") or "")
                is_str_act = act.get("sport") in ("strength", "weights")
                shard_obj = stream_index_by_id.get(aid_s)
                if is_str_act:
                    for forbidden_key in ("weight", "kg", "load_kg", "tonnage", "weight_kg", "exercise_sets"):
                        act.pop(forbidden_key, None)
                    act["summary_polyline"] = None
                    act["has_streams"] = bool(
                        isinstance(shard_obj, dict) and shard_obj.get("telemetry_stream")
                    )
                else:
                    gps_val = act.get("gps_track") or (shard_obj.get("gps_track") if isinstance(shard_obj, dict) else None)
                    if not act.get("summary_polyline") and isinstance(gps_val, dict):
                        act["summary_polyline"] = (
                            gps_val.get("polyline") or gps_val.get("encoded_polyline") or None
                        )
                    act["has_streams"] = bool(
                        act.get("has_streams")
                        or act.get("gps_track")
                        or act.get("telemetry_stream")
                        or (isinstance(shard_obj, dict) and (shard_obj.get("gps_track") or shard_obj.get("telemetry_stream")))
                    )

            use_hash_check = isinstance(vault_hashes, dict)
            parquet_vault.save_activities(canonical_acts, push_remote=not use_hash_check)
            if use_hash_check:
                _push_if_hash_changed("activities.parquet", parquet_vault.local_activities_path)

            # Wellness in Parquet
            wellness_by_date: Dict[str, Dict[str, Any]] = {}
            if not force_refresh:
                for w_rec in parquet_vault.load_wellness(pull_remote=True):
                    if isinstance(w_rec, dict) and w_rec.get("date"):
                        wellness_by_date[str(w_rec["date"])[:10]] = w_rec

            if active_garmin is not None and (
                hasattr(active_garmin, "get_wellness_range_bundles")
                or hasattr(active_garmin, "get_raw_daily_wellness_bundle")
                or hasattr(active_garmin, "get_daily_wellness")
            ):
                today_dt = datetime.now(timezone.utc).date()
                wellness_days = min(max(7, lookback_days), 30) if not force_refresh else min(lookback_days, 90)
                dates_needed = [
                    (today_dt - timedelta(days=d_offset)).isoformat()
                    for d_offset in range(wellness_days)
                    if force_refresh
                    or (today_dt - timedelta(days=d_offset)).isoformat() not in wellness_by_date
                    or d_offset <= 2
                ]
                if dates_needed and hasattr(active_garmin, "get_wellness_range_bundles"):
                    try:
                        range_bundles = active_garmin.get_wellness_range_bundles(
                            min(dates_needed), max(dates_needed), max_workers=4
                        )
                        needed_set = set(dates_needed)
                        for cdate, raw_bundle in range_bundles.items():
                            if cdate in needed_set and isinstance(raw_bundle, dict) and raw_bundle:
                                wellness_by_date[cdate] = normalize_daily_wellness(cdate, raw_bundle)
                    except Exception as e:
                        logger.warning(f"Failed batch fetching wellness range bundles: {e}")
                else:
                    has_raw_bundle_fn = hasattr(active_garmin, "get_raw_daily_wellness_bundle")
                    for cdate in dates_needed:
                        try:
                            if has_raw_bundle_fn:
                                raw_bundle = active_garmin.get_raw_daily_wellness_bundle(cdate)
                                if isinstance(raw_bundle, dict) and raw_bundle:
                                    wellness_by_date[cdate] = normalize_daily_wellness(cdate, raw_bundle)
                            elif hasattr(active_garmin, "get_daily_wellness"):
                                w_day = active_garmin.get_daily_wellness(cdate)
                                if isinstance(w_day, dict):
                                    wellness_by_date[cdate] = w_day
                        except Exception as e:
                            logger.warning(f"Failed fetching daily wellness for {cdate}: {e}")

            sorted_wellness = [wellness_by_date[k] for k in sorted(wellness_by_date.keys())]
            retained_wellness = apply_wellness_intraday_retention(sorted_wellness, retention_days=14)
            v_manifest.total_wellness_days = parquet_vault.save_wellness(
                retained_wellness, push_remote=not use_hash_check
            )
            if use_hash_check:
                _push_if_hash_changed("wellness.parquet", parquet_vault.local_wellness_path)

            elapsed = time.time() - start_time
            v_manifest.last_sync_timestamp = manifest.last_sync_timestamp
            v_manifest.last_sync_datetime = manifest.last_sync_datetime
            v_manifest.synced_activity_ids = list(manifest.synced_activity_ids)
            v_manifest.total_synced_activities = len(v_manifest.synced_activity_ids)
            yr_map: Dict[str, List[str]] = {}
            for a in canonical_acts:
                aid = str(a.get("id") or "")
                ds = str(a.get("start_time") or a.get("date") or "")
                yr = ds[:4] if len(ds) >= 4 and ds[:4].isdigit() else "unknown"
                if aid:
                    yr_map.setdefault(yr, []).append(aid)
            v_manifest.activity_years = yr_map
            manifest.activities_by_year = {yr: len(ids) for yr, ids in yr_map.items()}
            manifest.total_synced_activities = len(canonical_acts)
            v_manifest.history.append({
                "timestamp": int(time.time()),
                "datetime_utc": datetime.now(timezone.utc).isoformat(),
                "activities_synced": count,
                "duration_seconds": round(elapsed, 2),
            })
            parquet_vault.save_manifest(v_manifest)

            latest_wellness = build_current_wellness_snapshot(retained_wellness)
            wellness_payload = {"current": latest_wellness, "daily": retained_wellness}
            derived_profile = derive_athlete_profile(canonical_acts, retained_wellness)
            rollup_dict = compile_rollup(
                canonical_acts,
                athlete_profile=derived_profile,
                sync_manifest=manifest,
                wellness=wellness_payload,
                storage_provider=_resolve_storage_provider(active_sftp),
            )
            src_by_id = {str(a.get("id")): a for a in canonical_acts if isinstance(a, dict)}
            for act_item in rollup_dict.get("activities", []):
                if isinstance(act_item, dict):
                    src_act = src_by_id.get(str(act_item.get("id")), {})
                    if not act_item.get("summary_polyline") and src_act.get("summary_polyline"):
                        act_item["summary_polyline"] = src_act.get("summary_polyline")
                    act_item["has_streams"] = bool(act_item.get("has_streams") or src_act.get("has_streams"))
                    act_item["gps_track"] = None
                    act_item["telemetry_stream"] = None

            output_rollup_path.parent.mkdir(parents=True, exist_ok=True)
            with open(output_rollup_path, "w", encoding="utf-8") as f:
                json.dump(rollup_dict, f, indent=2)
            logger.info(
                f"Successfully compiled dashboard rollup from Parquet vault to {output_rollup_path} "
                f"({len(rollup_dict.get('activities', []))} activities)."
            )
            return 0

        if force_refresh and not is_mock:
            manifest = SyncManifest()
        else:
            manifest = load_remote_manifest(active_sftp)

        existing_acts_map = {}
        if not is_mock and not force_refresh:
            for path_candidate in (REMOTE_INDEX_PATH, REMOTE_CANONICAL_PATH):
                if active_sftp.file_exists(path_candidate):
                    try:
                        raw_existing = active_sftp.read_text(path_candidate)
                        if raw_existing:
                            for item in json.loads(raw_existing):
                                act_key = str(item.get("id"))
                                existing_acts_map[act_key] = item
                            break
                    except Exception as e:
                        logger.warning(f"Could not read existing activities from {path_candidate}: {e}")

        if not is_mock and reprocess_archive:
            new_activities, count = [], 0
        else:
            new_activities, count = execute_incremental_pull(
                garmin_client=active_garmin,
                sftp_client=active_sftp,
                manifest=manifest,
                staging_dir=staging_dir_path,
                lookback_days=lookback_days,
                force_refresh=force_refresh,
                reconcile_days=reconcile_days,
                existing_acts_map=existing_acts_map if not is_mock else None,
            )

        # Compile Rollup Payload
        logger.info("Compiling dashboard_rollup.json from ingested dataset...")
        wellness_payload: Optional[Dict[str, Any]] = None

        if is_mock:
            verify_archive_integrity(active_sftp, manifest)
            elapsed = time.time() - start_time
            manifest.history.append(
                SyncHistoryEntry(
                    timestamp=int(time.time()),
                    datetime_utc=datetime.now(timezone.utc).isoformat(),
                    activities_synced=count,
                    duration_seconds=round(elapsed, 2),
                )
            )
            save_remote_manifest(active_sftp, manifest)

            gen = SyntheticDatasetGenerator(seed=42)
            canonical_acts = gen.generate_activities()
            if reprocess_archive:
                canonical_acts = reprocess_canonical_activities(canonical_acts)
        else:
            local_streams_dir = output_rollup_path.parent / "streams"
            if reprocess_archive and local_streams_dir.exists():
                shutil.rmtree(local_streams_dir, ignore_errors=True)
            local_streams_dir.mkdir(parents=True, exist_ok=True)

            streams_by_year: Dict[str, Dict[str, Any]] = {}
            dirty_years: Set[str] = set()

            def _get_year_streams(y_str: str) -> Dict[str, Any]:
                if y_str not in streams_by_year:
                    bundle_path = f"{REMOTE_STREAMS_DIR}/streams_{y_str}.json"
                    loaded: Dict[str, Any] = {}
                    try:
                        if active_sftp.file_exists(bundle_path):
                            raw_b = active_sftp.read_text(bundle_path)
                            if raw_b:
                                parsed_b = json.loads(raw_b)
                                if isinstance(parsed_b, dict):
                                    loaded = parsed_b
                    except Exception as e:
                        logger.warning(f"Could not read stream bundle {bundle_path}: {e}")
                    streams_by_year[y_str] = loaded
                return streams_by_year[y_str]

            payloads_to_process: List[Dict[str, Any]] = list(new_activities)
            if reprocess_archive:
                for y_dir in _safe_listdir(active_sftp, "garmin_archive/activities"):
                    if not (len(y_dir) == 4 and y_dir.isdigit()):
                        continue
                    for m_dir in _safe_listdir(active_sftp, f"garmin_archive/activities/{y_dir}"):
                        if not m_dir.isdigit():
                            continue
                        month_remote_dir = f"garmin_archive/activities/{y_dir}/{m_dir}"
                        for fname in _safe_listdir(active_sftp, month_remote_dir):
                            if not fname.lower().endswith("_summary.json"):
                                continue
                            remote_sum_path = f"{month_remote_dir}/{fname}"
                            try:
                                raw_sum_txt = active_sftp.read_text(remote_sum_path)
                                if not raw_sum_txt:
                                    continue
                                parsed_payload = json.loads(raw_sum_txt)
                                if not isinstance(parsed_payload, dict):
                                    continue
                                payloads_to_process.append(parsed_payload)
                                sum_obj = parsed_payload.get("summary") if isinstance(parsed_payload.get("summary"), dict) else parsed_payload
                                raw_id = (
                                    sum_obj.get("activityId")
                                    or sum_obj.get("id")
                                    or re.sub(r"_summary\.json$", "", fname, flags=re.IGNORECASE)
                                )
                                manifest.record_activity(str(raw_id), year=y_dir, formats=["json"])
                                count += 1
                            except Exception as e:
                                logger.warning(f"Could not reprocess archived activity {remote_sum_path}: {e}")

            for payload in payloads_to_process:
                norm_act = normalize_garmin_activity(payload)
                act_id_str = str(norm_act["id"])
                existing_acts_map[act_id_str] = norm_act

                shard_obj = {
                    "id": act_id_str,
                    "gps_track": norm_act.get("gps_track"),
                    "telemetry_stream": norm_act.get("telemetry_stream"),
                    "splits": norm_act.get("splits", []),
                    "laps": norm_act.get("laps", []),
                    "hr_zones": norm_act.get("hr_zones", {}),
                }
                shard_json = json.dumps(shard_obj, separators=(",", ":"))
                (local_streams_dir / f"{act_id_str}.json").write_text(shard_json, encoding="utf-8")

                date_str = str(norm_act.get("start_time") or norm_act.get("date") or "")
                year_str = date_str[:4] if len(date_str) >= 4 and date_str[:4].isdigit() else "unknown"
                y_map = _get_year_streams(year_str)
                y_map[act_id_str] = shard_obj
                dirty_years.add(year_str)

            verify_archive_integrity(active_sftp, manifest)
            elapsed = time.time() - start_time
            manifest.history.append(
                SyncHistoryEntry(
                    timestamp=int(time.time()),
                    datetime_utc=datetime.now(timezone.utc).isoformat(),
                    activities_synced=count,
                    duration_seconds=round(elapsed, 2),
                )
            )
            save_remote_manifest(active_sftp, manifest)

            canonical_acts = list(existing_acts_map.values())
            canonical_acts = reprocess_canonical_activities(canonical_acts)

            # Stage any previously archived stream shards so dist/streams/ is complete on static deploy
            changed_act_ids = {
                str((p.get("summary") or {}).get("activityId") or p.get("id") or "")
                for p in payloads_to_process
            }
            for act in canonical_acts:
                act_id_str = str(act.get("id") or "")
                if not act_id_str:
                    continue
                is_str_act = act.get("sport") in ("strength", "weights")
                local_shard_file = local_streams_dir / f"{act_id_str}.json"
                if (
                    fast_sync
                    and not force_refresh
                    and not reprocess_archive
                    and act_id_str not in changed_act_ids
                    and (
                        (Path("public/streams") / f"{act_id_str}.enc").exists()
                        or (Path("dist/streams") / f"{act_id_str}.enc").exists()
                    )
                ):
                    continue
                date_str = str(act.get("start_time") or act.get("date") or "")
                year_str = date_str[:4] if len(date_str) >= 4 and date_str[:4].isdigit() else "unknown"
                month_str = date_str[5:7] if len(date_str) >= 7 and date_str[5:7].isdigit() else "01"
                if not local_shard_file.exists():
                    if act.get("gps_track") or act.get("telemetry_stream"):
                        shard_obj = {
                            "id": act_id_str,
                            "gps_track": act.get("gps_track"),
                            "telemetry_stream": act.get("telemetry_stream"),
                            "splits": act.get("splits", []),
                            "laps": act.get("laps", []),
                            "hr_zones": act.get("hr_zones", {}),
                        }
                        shard_json = json.dumps(shard_obj, separators=(",", ":"))
                        local_shard_file.write_text(shard_json, encoding="utf-8")
                        y_map = _get_year_streams(year_str)
                        if act_id_str not in y_map:
                            y_map[act_id_str] = shard_obj
                            dirty_years.add(year_str)
                        if not is_str_act:
                            act["has_streams"] = True
                            if not act.get("summary_polyline") and isinstance(shard_obj.get("gps_track"), dict):
                                act["summary_polyline"] = (
                                    shard_obj["gps_track"].get("polyline")
                                    or shard_obj["gps_track"].get("encoded_polyline")
                                    or None
                                )
                    else:
                        y_map = _get_year_streams(year_str)
                        if act_id_str in y_map:
                            shard_obj = y_map[act_id_str]
                            local_shard_file.write_text(
                                json.dumps(shard_obj, separators=(",", ":")),
                                encoding="utf-8",
                            )
                            if not is_str_act and isinstance(shard_obj, dict):
                                act["has_streams"] = bool(
                                    shard_obj.get("gps_track") or shard_obj.get("telemetry_stream")
                                )
                                if not act.get("summary_polyline") and isinstance(shard_obj.get("gps_track"), dict):
                                    act["summary_polyline"] = (
                                        shard_obj["gps_track"].get("polyline")
                                        or shard_obj["gps_track"].get("encoded_polyline")
                                        or None
                                    )
                        else:
                            remote_shard_path = f"{REMOTE_STREAMS_DIR}/{year_str}/{act_id_str}.json"
                            recovered = False
                            try:
                                if active_sftp.file_exists(remote_shard_path):
                                    raw_shard = active_sftp.read_text(remote_shard_path)
                                    if raw_shard:
                                        local_shard_file.write_text(raw_shard, encoding="utf-8")
                                        shard_obj = json.loads(raw_shard)
                                        y_map[act_id_str] = shard_obj
                                        dirty_years.add(year_str)
                                        recovered = True
                                        if not is_str_act and isinstance(shard_obj, dict):
                                            act["has_streams"] = bool(
                                                shard_obj.get("gps_track") or shard_obj.get("telemetry_stream")
                                            )
                                            if not act.get("summary_polyline") and isinstance(shard_obj.get("gps_track"), dict):
                                                act["summary_polyline"] = (
                                                    shard_obj["gps_track"].get("polyline")
                                                    or shard_obj["gps_track"].get("encoded_polyline")
                                                    or None
                                                )
                            except Exception:
                                pass

                            # Fallback: recover full GPS & telemetry directly from archived raw *_summary.json
                            if not recovered and year_str != "unknown":
                                candidate_ym: List[Tuple[str, str]] = [(year_str, month_str)]
                                try:
                                    base_dt = datetime.strptime(date_str[:10], "%Y-%m-%d")
                                    for delta in (1, -1):
                                        adj_dt = base_dt + timedelta(days=delta)
                                        pair = (f"{adj_dt.year:04d}", f"{adj_dt.month:02d}")
                                        if pair not in candidate_ym:
                                            candidate_ym.append(pair)
                                except Exception:
                                    pass
                                raw_summary_path = f"garmin_archive/activities/{year_str}/{month_str}/{act_id_str}_summary.json"
                                try:
                                    matched_path = None
                                    for cand_y, cand_m in candidate_ym:
                                        cand_path = f"garmin_archive/activities/{cand_y}/{cand_m}/{act_id_str}_summary.json"
                                        if active_sftp.file_exists(cand_path):
                                            matched_path = cand_path
                                            break
                                    if matched_path:
                                        raw_summary_path = matched_path
                                        raw_sum_txt = active_sftp.read_text(raw_summary_path)
                                        if raw_sum_txt:
                                            re_norm = normalize_garmin_activity(json.loads(raw_sum_txt))
                                            shard_obj = {
                                                "id": act_id_str,
                                                "gps_track": re_norm.get("gps_track"),
                                                "telemetry_stream": re_norm.get("telemetry_stream"),
                                                "splits": re_norm.get("splits", []),
                                                "laps": re_norm.get("laps", []),
                                                "hr_zones": re_norm.get("hr_zones", {}),
                                            }
                                            shard_json = json.dumps(shard_obj, separators=(",", ":"))
                                            local_shard_file.write_text(shard_json, encoding="utf-8")
                                            y_map[act_id_str] = shard_obj
                                            dirty_years.add(year_str)
                                            if is_str_act:
                                                tel = re_norm.get("telemetry_stream")
                                                act["has_streams"] = bool(
                                                    isinstance(tel, dict)
                                                    and isinstance(tel.get("hr"), list)
                                                    and len(tel["hr"]) > 0
                                                )
                                                act["summary_polyline"] = None
                                            else:
                                                act["has_streams"] = bool(
                                                    re_norm.get("gps_track") or re_norm.get("telemetry_stream")
                                                )
                                                if not act.get("summary_polyline") and re_norm.get("summary_polyline"):
                                                    act["summary_polyline"] = re_norm.get("summary_polyline")
                                except Exception as e:
                                    logger.warning(f"Could not recover stream from {raw_summary_path}: {e}")

            for y_str in sorted(dirty_years):
                bundle_path = f"{REMOTE_STREAMS_DIR}/streams_{y_str}.json"
                try:
                    active_sftp.write_text_atomic(
                        bundle_path,
                        json.dumps(streams_by_year[y_str], separators=(",", ":")),
                    )
                except Exception as e:
                    logger.warning(f"Could not save stream bundle {bundle_path}: {e}")

            # Save lightweight index (without heavy per-second streams) to REMOTE_INDEX_PATH
            index_acts = []
            for act in canonical_acts:
                idx_copy = dict(act)
                is_str_act = idx_copy.get("sport") in ("strength", "weights")
                if is_str_act:
                    for forbidden_key in ("weight", "kg", "load_kg", "tonnage", "weight_kg", "exercise_sets"):
                        idx_copy.pop(forbidden_key, None)
                    idx_copy["summary_polyline"] = None
                    tel = idx_copy.get("telemetry_stream")
                    idx_copy["has_streams"] = bool(
                        idx_copy.get("has_streams")
                        or (isinstance(tel, dict) and isinstance(tel.get("hr"), list) and len(tel["hr"]) > 0)
                    )
                else:
                    gps_val = idx_copy.get("gps_track")
                    if not idx_copy.get("summary_polyline") and isinstance(gps_val, dict):
                        idx_copy["summary_polyline"] = (
                            gps_val.get("polyline") or gps_val.get("encoded_polyline") or None
                        )
                    idx_copy["has_streams"] = bool(
                        idx_copy.get("gps_track")
                        or idx_copy.get("telemetry_stream")
                        or idx_copy.get("has_streams")
                    )
                idx_copy.pop("gps_track", None)
                idx_copy.pop("telemetry_stream", None)
                index_acts.append(idx_copy)
            active_sftp.write_text_atomic(REMOTE_INDEX_PATH, json.dumps(index_acts, indent=2))

            # Fetch genuine daily wellness history (zero synthetic estimation)
            wellness_by_date: Dict[str, Dict[str, Any]] = {}
            if not force_refresh and active_sftp.file_exists(REMOTE_WELLNESS_PATH):
                try:
                    raw_w = active_sftp.read_text(REMOTE_WELLNESS_PATH)
                    if raw_w:
                        for w_rec in json.loads(raw_w):
                            if isinstance(w_rec, dict) and w_rec.get("date"):
                                wellness_by_date[str(w_rec["date"])] = w_rec
                except Exception as e:
                    logger.warning(f"Could not read existing wellness history: {e}")

            raw_wellness_by_year: Dict[str, Dict[str, Any]] = {}
            dirty_wellness_years: Set[str] = set()

            def _get_raw_wellness_year(y_str: str) -> Dict[str, Any]:
                if y_str not in raw_wellness_by_year:
                    raw_path = f"{REMOTE_RAW_WELLNESS_DIR}/raw_wellness_{y_str}.json"
                    loaded: Dict[str, Any] = {}
                    try:
                        if active_sftp.file_exists(raw_path):
                            raw_txt = active_sftp.read_text(raw_path)
                            if raw_txt:
                                parsed = json.loads(raw_txt)
                                if isinstance(parsed, dict):
                                    loaded = parsed
                    except Exception as e:
                        logger.warning(f"Could not read raw wellness bundle {raw_path}: {e}")
                    raw_wellness_by_year[y_str] = loaded
                return raw_wellness_by_year[y_str]

            if reprocess_archive:
                for fname in _safe_listdir(active_sftp, REMOTE_RAW_WELLNESS_DIR):
                    if not re.fullmatch(r"raw_wellness_(\d{4})\.json", fname):
                        continue
                    raw_w_path = f"{REMOTE_RAW_WELLNESS_DIR}/{fname}"
                    try:
                        raw_w_txt = active_sftp.read_text(raw_w_path)
                        if not raw_w_txt:
                            continue
                        year_bundle = json.loads(raw_w_txt)
                        if not isinstance(year_bundle, dict):
                            continue
                        for cdate, raw_bundle in year_bundle.items():
                            if isinstance(raw_bundle, dict):
                                norm_w = normalize_daily_wellness(str(cdate), raw_bundle)
                                wellness_by_date[str(norm_w["date"])] = norm_w
                    except Exception as e:
                        logger.warning(f"Could not reprocess raw wellness archive {raw_w_path}: {e}")
            elif active_garmin is not None and (
                hasattr(active_garmin, "get_wellness_range_bundles")
                or hasattr(active_garmin, "get_raw_daily_wellness_bundle")
                or hasattr(active_garmin, "get_daily_wellness")
            ):
                today_dt = datetime.now(timezone.utc).date()
                wellness_days = min(max(7, lookback_days), 30) if not force_refresh else min(lookback_days, 90)
                dates_needed: List[str] = []
                for d_offset in range(wellness_days):
                    cdate = (today_dt - timedelta(days=d_offset)).isoformat()
                    yyyy = cdate[:4]
                    y_raw = _get_raw_wellness_year(yyyy)
                    if not force_refresh and cdate in wellness_by_date and cdate in y_raw and d_offset > 2:
                        continue
                    dates_needed.append(cdate)

                if dates_needed and hasattr(active_garmin, "get_wellness_range_bundles"):
                    try:
                        range_bundles = active_garmin.get_wellness_range_bundles(
                            min(dates_needed), max(dates_needed), max_workers=4
                        )
                        needed_set = set(dates_needed)
                        for cdate, raw_bundle in range_bundles.items():
                            if cdate in needed_set and isinstance(raw_bundle, dict) and raw_bundle:
                                yyyy = cdate[:4]
                                y_raw = _get_raw_wellness_year(yyyy)
                                y_raw[cdate] = raw_bundle
                                dirty_wellness_years.add(yyyy)
                                wellness_by_date[cdate] = normalize_daily_wellness(cdate, raw_bundle)
                    except Exception as e:
                        logger.warning(f"Failed batch fetching wellness range bundles: {e}")
                else:
                    has_raw_bundle_fn = hasattr(active_garmin, "get_raw_daily_wellness_bundle")
                    for cdate in dates_needed:
                        yyyy = cdate[:4]
                        y_raw = _get_raw_wellness_year(yyyy)
                        try:
                            if has_raw_bundle_fn:
                                raw_bundle = active_garmin.get_raw_daily_wellness_bundle(cdate)
                                if isinstance(raw_bundle, dict) and raw_bundle:
                                    y_raw[cdate] = raw_bundle
                                    dirty_wellness_years.add(yyyy)
                                    wellness_by_date[cdate] = normalize_daily_wellness(cdate, raw_bundle)
                            elif hasattr(active_garmin, "get_daily_wellness"):
                                w_day = active_garmin.get_daily_wellness(cdate)
                                if isinstance(w_day, dict):
                                    wellness_by_date[cdate] = w_day
                        except Exception as e:
                            logger.warning(f"Failed fetching daily wellness for {cdate}: {e}")

                for y_str in sorted(dirty_wellness_years):
                    raw_path = f"{REMOTE_RAW_WELLNESS_DIR}/raw_wellness_{y_str}.json"
                    try:
                        active_sftp.write_text_atomic(
                            raw_path,
                            json.dumps(raw_wellness_by_year[y_str], separators=(",", ":"), sort_keys=True),
                        )
                    except Exception as e:
                        logger.warning(f"Could not save raw wellness bundle {raw_path}: {e}")

            sorted_wellness = [wellness_by_date[k] for k in sorted(wellness_by_date.keys())]
            retained_wellness = apply_wellness_intraday_retention(sorted_wellness, retention_days=14)
            try:
                active_sftp.write_text_atomic(REMOTE_WELLNESS_PATH, json.dumps(retained_wellness, indent=2))
            except Exception as e:
                logger.warning(f"Could not save wellness history: {e}")

            latest_wellness = build_current_wellness_snapshot(retained_wellness)
            wellness_payload = {
                "current": latest_wellness,
                "daily": retained_wellness,
            }

        derived_profile = (
            derive_athlete_profile(canonical_acts, wellness_payload.get("daily") if isinstance(wellness_payload, dict) else None)
            if not is_mock
            else None
        )
        rollup_dict = compile_rollup(
            canonical_acts,
            athlete_profile=derived_profile,
            sync_manifest=manifest,
            wellness=wellness_payload,
            storage_provider=_resolve_storage_provider(active_sftp),
        )

        # In live sharded mode, strip heavy gps_track and telemetry_stream from index rollup_dict["activities"]
        # since they are encrypted into individual streams/<id>.enc shards, while preserving summary_polyline and accurate has_streams
        if not is_mock:
            src_by_id = {str(a.get("id")): a for a in canonical_acts if isinstance(a, dict)}
            for act_item in rollup_dict.get("activities", []):
                if isinstance(act_item, dict):
                    src_act = src_by_id.get(str(act_item.get("id")), {})
                    is_str_act = act_item.get("sport") in ("strength", "weights")
                    if is_str_act:
                        for forbidden_key in ("weight", "kg", "load_kg", "tonnage", "weight_kg", "exercise_sets"):
                            act_item.pop(forbidden_key, None)
                        act_item["summary_polyline"] = None
                        tel = act_item.get("telemetry_stream") or src_act.get("telemetry_stream")
                        act_item["has_streams"] = bool(
                            act_item.get("has_streams")
                            or src_act.get("has_streams")
                            or (isinstance(tel, dict) and isinstance(tel.get("hr"), list) and len(tel["hr"]) > 0)
                        )
                    else:
                        gps_val = act_item.get("gps_track") or src_act.get("gps_track")
                        if not act_item.get("summary_polyline"):
                            if isinstance(gps_val, dict):
                                act_item["summary_polyline"] = (
                                    gps_val.get("polyline") or gps_val.get("encoded_polyline") or None
                                )
                            elif src_act.get("summary_polyline"):
                                act_item["summary_polyline"] = src_act.get("summary_polyline")
                        act_item["has_streams"] = bool(
                            act_item.get("has_streams")
                            or src_act.get("has_streams")
                            or act_item.get("gps_track")
                            or act_item.get("telemetry_stream")
                            or src_act.get("gps_track")
                            or src_act.get("telemetry_stream")
                        )
                    act_item["gps_track"] = None
                    act_item["telemetry_stream"] = None

        output_rollup_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_rollup_path, "w", encoding="utf-8") as f:
            json.dump(rollup_dict, f, indent=2)
        logger.info(f"Successfully compiled dashboard rollup to {output_rollup_path} ({len(rollup_dict.get('activities', []))} activities).")

        return 0

    finally:
        # CRITICAL HYGIENE: Guarantee complete unlinking of raw staging & transient vault files
        logger.info(f"Purging temporary staging directory: {staging_dir_path}")
        purge_raw_staging(staging_dir_path)
        purge_directory(vault_work_path, remove_dir=True)
        if owns_sftp and hasattr(active_sftp, "close"):
            try:
                active_sftp.close()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Coordinator Class
# ---------------------------------------------------------------------------

class IngestionCoordinator:
    """Class coordinator wrapping ingestion, archival, and rollup compilation."""

    def __init__(
        self,
        garmin_client: Optional[GarminClientProtocol] = None,
        sftp_client: Optional[Any] = None,
        staging_dir: Union[Path, str] = Path(".raw_staging"),
        output_rollup: Union[Path, str] = Path(".staging/dashboard_rollup.json"),
        lookback_days: int = 90,
        reconcile_days: int = 14,
        fast_sync: bool = True,
        storage_backend: Optional[str] = None,
    ):
        self.garmin_client = garmin_client
        self.sftp_client = sftp_client
        self.staging_dir = Path(staging_dir)
        self.output_rollup = Path(output_rollup)
        self.lookback_days = lookback_days
        self.reconcile_days = reconcile_days
        self.fast_sync = fast_sync
        self.storage_backend = storage_backend

    def run_sync(self, force_refresh: bool = False, mock_mode: bool = False, reprocess_archive: bool = False) -> int:
        return run_sync_pipeline(
            mock_mode=mock_mode,
            force_refresh=force_refresh,
            reprocess_archive=reprocess_archive,
            lookback_days=self.lookback_days,
            reconcile_days=self.reconcile_days,
            fast_sync=self.fast_sync,
            staging_dir=self.staging_dir,
            output_rollup=self.output_rollup,
            sftp_client=self.sftp_client,
            garmin_client=self.garmin_client,
            storage_backend=self.storage_backend,
        )


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description="Garmin Ingestion, SFTP Archival, and Rollup Pipeline")
    parser.add_argument("--mock", action="store_true", help="Force synthetic mock mode (offline)")
    parser.add_argument("--force-refresh", action="store_true", help="Ignore high-water mark; re-sync full lookback window")
    parser.add_argument("--recalculate", "--reprocess-archive", dest="reprocess_archive", action="store_true", help="Retroactively reprocess and re-normalize all archived activities")
    parser.add_argument("--lookback-days", type=int, default=90, help="Initial lookback window in days (default: 90)")
    parser.add_argument("--reconcile-days", type=int, default=None, help="Retroactive reconciliation window in days (default: 14 or RECONCILE_DAYS)")
    parser.add_argument("--fast-sync", action="store_true", default=None, help="Fast incremental delta sync (only new/edited activities & last 3 days wellness)")
    parser.add_argument("--backfill-history", action="store_true", help="Enumerate full Garmin Connect history and backfill missing activities & GPS tracks")
    parser.add_argument("--backfill-gps", action="store_true", help="Backfill missing GPS tracks for already-synced outdoor activities")
    parser.add_argument("--backfill-batch-limit", type=int, default=None, help="Max Garmin API calls per backfill run (default: 400 or BACKFILL_BATCH_LIMIT; 0=unlimited)")
    parser.add_argument("--storage-backend", choices=["auto", "parquet", "legacy"], default=None, help="Remote vault backend (default: auto)")
    parser.add_argument("--staging-dir", type=Path, default=Path(".raw_staging"), help="Temporary raw staging directory")
    parser.add_argument("--output-rollup", type=Path, default=Path(".staging/dashboard_rollup.json"), help="Output path for compiled rollup JSON")
    parser.add_argument("-v", "--verbose", action="store_true", help="Enable verbose debug logging")

    args = parser.parse_args()

    log_level = logging.DEBUG if args.verbose else logging.INFO
    logging.basicConfig(
        level=log_level,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    for handler in logging.root.handlers:
        handler.addFilter(SecretRedactionFilter())

    env_mock = os.environ.get("FORCE_MOCK", "").lower() in ("true", "1", "yes") or args.mock
    env_force = os.environ.get("FORCE_REFRESH", "").lower() in ("true", "1", "yes") or args.force_refresh
    env_reprocess = os.environ.get("REPROCESS_ARCHIVE", "").lower() in ("true", "1", "yes") or args.reprocess_archive
    env_reconcile_days = args.reconcile_days if args.reconcile_days is not None else int(os.environ.get("RECONCILE_DAYS", "14"))
    env_backfill_history = os.environ.get("BACKFILL_HISTORY", "").lower() in ("true", "1", "yes") or args.backfill_history
    env_backfill_gps = os.environ.get("BACKFILL_GPS", "").lower() in ("true", "1", "yes") or args.backfill_gps
    env_backfill_limit = (
        args.backfill_batch_limit
        if args.backfill_batch_limit is not None
        else int(os.environ.get("BACKFILL_BATCH_LIMIT", "400") or "400")
    )
    env_fast_sync_str = os.environ.get("FAST_SYNC", "").lower()
    if args.fast_sync is not None:
        env_fast_sync = args.fast_sync
    elif env_fast_sync_str in ("false", "0", "no"):
        env_fast_sync = False
    else:
        env_fast_sync = True

    exit_code = run_sync_pipeline(
        mock_mode=env_mock,
        force_refresh=env_force,
        reprocess_archive=env_reprocess,
        lookback_days=args.lookback_days,
        reconcile_days=env_reconcile_days,
        fast_sync=env_fast_sync,
        backfill_history=env_backfill_history,
        backfill_gps=env_backfill_gps,
        backfill_batch_limit=env_backfill_limit,
        staging_dir=args.staging_dir,
        output_rollup=args.output_rollup,
        storage_backend=args.storage_backend,
    )
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
