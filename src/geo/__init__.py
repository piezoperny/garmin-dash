"""
src/geo/__init__.py
Geographic heatmap track extraction, RDP simplification, and Web Mercator Z14 Explorer Tile indexing.
"""

from src.geo.heatmap_index import (
    DEFAULT_GAP_THRESHOLD_M,
    DEFAULT_RDP_TOLERANCE_M,
    DEFAULT_TILE_ZOOM,
    GEO_HEATMAP_AAD,
    build_geo_heatmap_payload,
    compute_z14_tiles,
    extract_track_points,
    haversine_meters,
    lat_lon_to_tile_xy,
    rdp_simplify,
)

__all__ = [
    "DEFAULT_GAP_THRESHOLD_M",
    "DEFAULT_RDP_TOLERANCE_M",
    "DEFAULT_TILE_ZOOM",
    "GEO_HEATMAP_AAD",
    "build_geo_heatmap_payload",
    "compute_z14_tiles",
    "extract_track_points",
    "haversine_meters",
    "lat_lon_to_tile_xy",
    "rdp_simplify",
]
