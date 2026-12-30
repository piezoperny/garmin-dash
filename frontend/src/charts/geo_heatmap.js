/**
 * frontend/src/charts/geo_heatmap.js
 *
 * StatsHunters-Style Geographic Heatmap & Explorer Tiles View
 * - Lazily fetches, decrypts (off-thread via crypto_worker.js), and caches (via shard_cache.js)
 *   yearly immutable encrypted geo shards (`geo/geo_YYYY.enc`, with v1 `geo_heatmap.enc` fallback).
 * - Full-screen locked 100vh Leaflet Canvas map (`L.canvas({ tolerance: 14 })`) for 60 fps pan/zoom
 *   and generous 14px track click/hover hitboxes.
 * - High-contrast StatsHunters visuals: CartoDB Dark Matter + vivid crimson tracks by default,
 *   contrast-muted OpenTopoMap + dark-cased trails, Satellite view, and Waymarked Hiking Trails overlay.
 * - Explorer Tiles (Web Mercator Z14): Visited tiles, Max Cluster (4-neighbor connected interior tiles),
 *   Max Square (N x N via 2D dynamic programming), and zoomed-in unvisited neighbor grid outlines.
 * - Overlapping-track click picker (1 / N switcher), hover preview glow, Fit to Tracks, and
 *   right-click coordinate scouting.
 */

import { decodePolyline, ensureLeafletLoaded } from './route_map.js';
import { decryptChunkOffThread } from '../crypto.js';
import { getStoredKey } from '../session.js';
import { getCachedChunk, putCachedChunk } from '../shard_cache.js';
import { escapeHtml } from './activities.js';

export const DEFAULT_GEO_ZOOM = 14;
export const DEFAULT_GEO_AAD = 'garmin-dash:v1:geo_heatmap';
export const TRACK_HIT_TOLERANCE_PX = 14;

export const BASEMAP_CONFIGS = {
  dark: {
    id: 'dark',
    label: 'Dark Map',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      maxZoom: 19,
      className: 'explore-dark-tiles',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }
  },
  opentopomap: {
    id: 'opentopomap',
    label: 'Muted Topo',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    options: {
      maxZoom: 17,
      className: 'explore-topo-muted',
      attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | Style: &copy; OpenTopoMap (CC-BY-SA)'
    }
  },
  satellite: {
    id: 'satellite',
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    options: {
      maxZoom: 18,
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics'
    }
  }
};

const BASEMAP_CYCLE_ORDER = ['dark', 'opentopomap', 'satellite'];

export const WAYMARKED_HIKING_URL = 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png';

const SPORT_LINE_COLORS = {
  hiking: '#10b981',   // emerald-500
  running: '#ff2a4b',  // vivid crimson-rose
  cycling: '#38bdf8',  // sky-400
  walking: '#c084fc',  // purple-400
  skiing: '#22d3ee',   // cyan-400
  other: '#f472b6'     // pink-400
};

// Module state
let cachedGeoPayload = null;
let cachedGeoFingerprint = null;
let cachedYearShards = new Map(); // `${year}:${sha}` -> payload
let inFlightGeoLoad = null;

let exploreMap = null;
let canvasRenderer = null;
let activeBasemapLayer = null;
let waymarkedOverlayLayer = null;
let tracksLayerGroup = null;
let hoverLayerGroup = null;
let highlightLayerGroup = null;
let tilesLayerGroup = null;
let unvisitedTilesLayerGroup = null;
let scoutingPopup = null;

let currentRollupRef = null;
let currentUnit = 'km';
let onOpenActivityCallback = null;
let decodedTrackCache = new Map(); // actId -> Array<Array<[lat, lng]>>
let lastFilteredActivities = [];
let lastRenderedStats = null;

// Active overlapping selection popup state
let activeOverlapSelection = {
  activities: [],
  index: 0,
  latlng: null
};

const filterState = {
  sport: 'all',           // 'all' | 'hiking_trail' | 'hiking' | 'running' | 'cycling'
  year: 'all',            // 'all' | '30d' | '90d' | '365d' | 'YYYY'
  minElevationM: 0,
  displayMode: 'heatmap', // 'heatmap' | 'lines'
  basemap: 'dark',        // 'dark' | 'opentopomap' | 'satellite'
  showWaymarked: false,
  showTiles: true,
  drawerOpen: false
};

// ============================================================================
// Pure Web Mercator Z14 Math & Explorer Tiles Algorithms (Unit-Testable)
// ============================================================================

/**
 * Converts a Web Mercator tile (x, y) at zoom z to geographic [[south, west], [north, east]] bounds.
 * @param {number} x
 * @param {number} y
 * @param {number} [zoom=14]
 * @returns {[[number, number], [number, number]]}
 */
export function tileToLatLngBounds(x, y, zoom = DEFAULT_GEO_ZOOM) {
  const n = Math.pow(2, zoom);
  const west = (x / n) * 360.0 - 180.0;
  const east = ((x + 1) / n) * 360.0 - 180.0;
  const northRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const southRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n)));
  const north = (northRad * 180.0) / Math.PI;
  const south = (southRad * 180.0) / Math.PI;
  return [[south, west], [north, east]];
}

/**
 * Converts (lat, lon) to integer Web Mercator tile (x, y) at zoom z.
 * @param {number} lat
 * @param {number} lon
 * @param {number} [zoom=14]
 * @returns {[number, number]}
 */
export function latLngToTileXY(lat, lon, zoom = DEFAULT_GEO_ZOOM) {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, Number(lat)));
  const n = Math.pow(2, zoom);
  const x = ((Math.floor(((Number(lon) + 180.0) / 360.0) * n) % n) + n) % n;
  const latRad = (clampedLat * Math.PI) / 180.0;
  const yRaw = Math.floor(((1.0 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2.0) * n);
  const y = Math.max(0, Math.min(n - 1, yRaw));
  return [x, y];
}

function tileKey(x, y) {
  return `${x},${y}`;
}

function parseTileKey(key) {
  const idx = key.indexOf(',');
  return [Number(key.slice(0, idx)), Number(key.slice(idx + 1))];
}

/**
 * Computes StatsHunters / VeloViewer Explorer Tile statistics:
 * - Total unique visited tiles
 * - Cluster tiles (visited tiles where all 4 cardinal neighbors N, S, E, W are also visited)
 * - Max Cluster (largest 4-connected component of cluster tiles)
 * - Max Square (largest contiguous N x N square of visited tiles via 2D DP)
 *
 * @param {Iterable<[number, number]>} tilePairs
 */
export function computeExplorerStats(tilePairs) {
  const visitedSet = new Set();
  const coords = [];

  if (tilePairs) {
    for (const pair of tilePairs) {
      if (!pair || pair.length < 2) continue;
      const x = Math.trunc(Number(pair[0]));
      const y = Math.trunc(Number(pair[1]));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const k = tileKey(x, y);
      if (!visitedSet.has(k)) {
        visitedSet.add(k);
        coords.push([x, y, k]);
      }
    }
  }

  if (coords.length === 0) {
    return {
      totalTiles: 0,
      visitedSet,
      clusterTiles: new Set(),
      maxCluster: new Set(),
      maxClusterSize: 0,
      maxSquare: null,
      maxSquareSize: 0
    };
  }

  // 1. Identify all "cluster tiles" (visited tile with all 4 cardinal neighbors visited)
  const clusterTiles = new Set();
  for (const [x, y, k] of coords) {
    if (
      visitedSet.has(tileKey(x + 1, y)) &&
      visitedSet.has(tileKey(x - 1, y)) &&
      visitedSet.has(tileKey(x, y + 1)) &&
      visitedSet.has(tileKey(x, y - 1))
    ) {
      clusterTiles.add(k);
    }
  }

  // 2. Find largest 4-connected component among clusterTiles (Max Cluster)
  const seenCluster = new Set();
  let maxCluster = new Set();
  for (const startKey of clusterTiles) {
    if (seenCluster.has(startKey)) continue;
    const component = new Set();
    const queue = [startKey];
    seenCluster.add(startKey);
    let head = 0;

    while (head < queue.length) {
      const cur = queue[head++];
      component.add(cur);
      const [cx, cy] = parseTileKey(cur);
      const neighbors = [
        tileKey(cx + 1, cy),
        tileKey(cx - 1, cy),
        tileKey(cx, cy + 1),
        tileKey(cx, cy - 1)
      ];
      for (const nk of neighbors) {
        if (clusterTiles.has(nk) && !seenCluster.has(nk)) {
          seenCluster.add(nk);
          queue.push(nk);
        }
      }
    }

    if (component.size > maxCluster.size) {
      maxCluster = component;
    }
  }

  // 3. Compute Max Square (N x N contiguous visited tiles) via sparse 2D DP
  coords.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const dp = new Map();
  let bestSize = 0;
  let bestX = 0;
  let bestY = 0;

  for (const [x, y, k] of coords) {
    const left = dp.get(tileKey(x - 1, y)) || 0;
    const up = dp.get(tileKey(x, y - 1)) || 0;
    const diag = dp.get(tileKey(x - 1, y - 1)) || 0;
    const size = 1 + Math.min(left, up, diag);
    dp.set(k, size);
    if (size > bestSize) {
      bestSize = size;
      bestX = x;
      bestY = y;
    }
  }

  const maxSquare = bestSize > 0
    ? {
        size: bestSize,
        minX: bestX - bestSize + 1,
        minY: bestY - bestSize + 1,
        maxX: bestX,
        maxY: bestY
      }
    : null;

  return {
    totalTiles: visitedSet.size,
    visitedSet,
    clusterTiles,
    maxCluster,
    maxClusterSize: maxCluster.size,
    maxSquare,
    maxSquareSize: bestSize
  };
}

/**
 * Computes the 1-ring of unvisited cardinal neighbor tiles adjacent to visited tiles,
 * optionally constrained to a tile bounding box [minX, minY, maxX, maxY].
 */
export function computeUnvisitedNeighbors(visitedSet, tileBounds = null) {
  if (!visitedSet || visitedSet.size === 0) return [];
  const unvisited = new Set();
  const out = [];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  for (const k of visitedSet) {
    const [x, y] = parseTileKey(k);
    if (tileBounds) {
      if (x < tileBounds.minX - 1 || x > tileBounds.maxX + 1 || y < tileBounds.minY - 1 || y > tileBounds.maxY + 1) {
        continue;
      }
    }
    for (const [dx, dy] of dirs) {
      const nx = x + dx;
      const ny = y + dy;
      if (tileBounds) {
        if (nx < tileBounds.minX || nx > tileBounds.maxX || ny < tileBounds.minY || ny > tileBounds.maxY) {
          continue;
        }
      }
      const nk = tileKey(nx, ny);
      if (!visitedSet.has(nk) && !unvisited.has(nk)) {
        unvisited.add(nk);
        out.push([nx, ny]);
      }
    }
  }
  return out;
}

// ============================================================================
// Client-Side Filtering & Pixel-Space Proximity Hit Testing
// ============================================================================

export function matchesExploreSportFilter(act, sportFilter) {
  if (!sportFilter || sportFilter === 'all') return true;
  const sp = String(act?.sport_type || act?.sport || '').toLowerCase().trim();
  const name = String(act?.name || act?.title || '').toLowerCase();

  if (sportFilter === 'hiking_trail') {
    if (sp === 'hiking' || sp === 'hike' || sp === 'mountaineering' || sp === 'backpacking') {
      return true;
    }
    if (sp === 'running' && (name.includes('trail') || name.includes('mountain') || name.includes('alpine') || name.includes('ridge'))) {
      return true;
    }
    return false;
  }
  if (sportFilter === 'hiking') {
    return sp === 'hiking' || sp === 'hike' || sp === 'mountaineering' || sp === 'backpacking';
  }
  if (sportFilter === 'running') {
    return sp === 'running' || sp === 'run' || sp === 'trail_running';
  }
  if (sportFilter === 'cycling') {
    return sp === 'cycling' || sp === 'cycle' || sp === 'mountain_biking' || sp === 'gravel_cycling';
  }
  return sp === sportFilter;
}

export function filterGeoActivities(activities, filters = {}) {
  const list = Array.isArray(activities) ? activities : [];
  const sport = filters.sport || 'all';
  const year = filters.year || 'all';
  const minElev = Number(filters.minElevationM || 0);

  let anchorMs = filters.referenceDate instanceof Date ? filters.referenceDate.getTime() : 0;
  if (!anchorMs && (year === '30d' || year === '90d' || year === '365d')) {
    for (const a of list) {
      const t = Date.parse(a?.start_time || '');
      if (Number.isFinite(t) && t > anchorMs) anchorMs = t;
    }
    if (!anchorMs) anchorMs = Date.now();
  }

  let cutoffMs = null;
  if (year === '30d') cutoffMs = anchorMs - 30 * 86400 * 1000;
  else if (year === '90d') cutoffMs = anchorMs - 90 * 86400 * 1000;
  else if (year === '365d') cutoffMs = anchorMs - 365 * 86400 * 1000;

  return list.filter((act) => {
    if (!matchesExploreSportFilter(act, sport)) return false;

    const elev = Number(act?.elevation_gain_m ?? act?.elevation_gain_meters ?? 0);
    if (minElev > 0 && elev < minElev) return false;

    if (year && year !== 'all') {
      const startStr = String(act?.start_time || '');
      if (cutoffMs !== null) {
        const ts = Date.parse(startStr);
        if (!Number.isFinite(ts) || ts < cutoffMs) return false;
      } else if (/^\d{4}$/.test(year)) {
        if (!startStr.startsWith(year)) return false;
      }
    }

    return true;
  });
}

export function decodeActivitySegments(geoAct) {
  if (!geoAct || typeof geoAct.polyline !== 'string' || !geoAct.polyline) return [];
  const pts = decodePolyline(geoAct.polyline);
  if (pts.length < 2) return [];

  const gaps = Array.isArray(geoAct.gap_indices) && geoAct.gap_indices.length > 0
    ? new Set(geoAct.gap_indices.map(Number))
    : null;

  if (!gaps) return [pts];

  const segments = [];
  let current = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (gaps.has(i)) {
      if (current.length >= 2) segments.push(current);
      current = [pts[i]];
    } else {
      current.push(pts[i]);
    }
  }
  if (current.length >= 2) segments.push(current);
  return segments;
}

function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Finds all filtered activities whose rendered polyline passes within `maxPixels` of `clickPoint`.
 * Returns matches sorted by closest distance (ties broken by most recent start_time first).
 *
 * @param {object} map - Leaflet map with latLngToContainerPoint()
 * @param {{ x: number, y: number }} clickPoint - Container pixel point
 * @param {Array<object>} activities
 * @param {Function} getSegmentsFn
 * @param {number} [maxPixels=14]
 * @returns {Array<{ activity: object, distPx: number }>}
 */
export function findActivitiesNearPixel(map, clickPoint, activities, getSegmentsFn, maxPixels = TRACK_HIT_TOLERANCE_PX) {
  if (!map || typeof map.latLngToContainerPoint !== 'function' || !clickPoint || !Array.isArray(activities)) {
    return [];
  }
  const maxDistSq = maxPixels * maxPixels;
  const hits = [];

  for (const act of activities) {
    // Quick bbox screen-space reject
    if (Array.isArray(act.bbox) && act.bbox.length === 4) {
      const sw = map.latLngToContainerPoint([act.bbox[0], act.bbox[1]]);
      const ne = map.latLngToContainerPoint([act.bbox[2], act.bbox[3]]);
      const minX = Math.min(sw.x, ne.x) - maxPixels;
      const maxX = Math.max(sw.x, ne.x) + maxPixels;
      const minY = Math.min(sw.y, ne.y) - maxPixels;
      const maxY = Math.max(sw.y, ne.y) + maxPixels;
      if (clickPoint.x < minX || clickPoint.x > maxX || clickPoint.y < minY || clickPoint.y > maxY) {
        continue;
      }
    }

    const segments = getSegmentsFn(act);
    let bestSq = Infinity;
    for (const seg of segments) {
      if (!seg || seg.length < 2) continue;
      let prev = map.latLngToContainerPoint(seg[0]);
      for (let i = 1; i < seg.length; i++) {
        const cur = map.latLngToContainerPoint(seg[i]);
        const dSq = pointToSegmentDistSq(clickPoint.x, clickPoint.y, prev.x, prev.y, cur.x, cur.y);
        if (dSq < bestSq) bestSq = dSq;
        prev = cur;
      }
    }

    if (bestSq <= maxDistSq) {
      hits.push({ activity: act, distPx: Math.sqrt(bestSq) });
    }
  }

  hits.sort((a, b) => {
    const diff = a.distPx - b.distPx;
    if (Math.abs(diff) > 2.5) return diff;
    return String(b.activity.start_time || '').localeCompare(String(a.activity.start_time || ''));
  });
  return hits;
}

// ============================================================================
// Lazy Yearly Immutable Encrypted Shard Fetching & IndexedDB Caching
// ============================================================================

async function fetchEncryptedBytes(filename, fetchFn) {
  const clean = String(filename || '').replace(/^\/+/, '');
  const candidates = [`./${clean}`, clean, `/${clean}`];
  for (const url of candidates) {
    try {
      const resp = await fetchFn(url, { cache: 'no-store' });
      if (resp && resp.ok) {
        const buf = await resp.arrayBuffer();
        if (buf && buf.byteLength >= 44) {
          return new Uint8Array(buf);
        }
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function buildMetaFingerprint(meta) {
  if (!meta || typeof meta !== 'object') return '';
  if (meta.mode === 'yearly' && meta.years && typeof meta.years === 'object') {
    return Object.keys(meta.years)
      .sort()
      .map((yr) => `${yr}:${meta.years[yr]?.sha256 || ''}`)
      .join('|');
  }
  return `v1:${meta.sha256 || 'default'}`;
}

/**
 * Fetches, decrypts (via crypto_worker.js), and caches yearly immutable geo shards (`geo/geo_YYYY.enc`)
 * or legacy v1 `geo_heatmap.enc` on demand.
 *
 * @param {object|null} meta - `rollup.geo_heatmap_meta`
 * @param {{ fetchImpl?: Function, rawKey?: string }} [options]
 * @returns {Promise<object|null>}
 */
export async function loadGeoHeatmapShard(meta, options = null) {
  if (!meta || typeof meta !== 'object') return null;

  const fingerprint = buildMetaFingerprint(meta);
  if (cachedGeoPayload && cachedGeoFingerprint === fingerprint) {
    return cachedGeoPayload;
  }

  if (inFlightGeoLoad) {
    return inFlightGeoLoad;
  }

  const rawKey = options?.rawKey || getStoredKey();
  const fetchFn = options?.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!rawKey || !fetchFn) return null;

  const loadPromise = (async () => {
    try {
      // Mode 2 (Recommended): Yearly immutable encrypted shards (geo/geo_YYYY.enc)
      if (meta.mode === 'yearly' && meta.years && typeof meta.years === 'object') {
        const yearKeys = Object.keys(meta.years).sort();
        const yearResults = await Promise.all(
          yearKeys.map(async (yr) => {
            const ymeta = meta.years[yr];
            if (!ymeta || !ymeta.file) return [];
            const sha = String(ymeta.sha256 || 'default');
            const memKey = `${yr}:${sha}`;
            if (cachedYearShards.has(memKey)) {
              return cachedYearShards.get(memKey);
            }

            const idbKey = `geo_year:v2:${yr}:${sha}`;
            const cached = await getCachedChunk(idbKey);
            if (cached && typeof cached === 'object' && Array.isArray(cached.activities)) {
              cachedYearShards.set(memKey, cached.activities);
              return cached.activities;
            }

            const encBytes = await fetchEncryptedBytes(ymeta.file, fetchFn);
            if (!encBytes) return [];

            const decrypted = await decryptChunkOffThread(encBytes, rawKey, {
              dek: ymeta.dek || null,
              aad: ymeta.aad || `garmin-dash:v1:geo:${yr}`
            });
            if (!decrypted || typeof decrypted !== 'object' || !Array.isArray(decrypted.activities)) {
              return [];
            }

            cachedYearShards.set(memKey, decrypted.activities);
            await putCachedChunk(idbKey, decrypted);
            return decrypted.activities;
          })
        );

        const mergedActivities = [];
        for (const list of yearResults) {
          if (Array.isArray(list)) mergedActivities.push(...list);
        }
        const mergedPayload = {
          version: 2,
          mode: 'yearly',
          zoom: DEFAULT_GEO_ZOOM,
          activities: mergedActivities
        };
        cachedGeoPayload = mergedPayload;
        cachedGeoFingerprint = fingerprint;
        return mergedPayload;
      }

      // Legacy v1 single geo_heatmap.enc fallback
      const sha = String(meta.sha256 || 'default');
      const cacheKey = `geo_heatmap:v${meta.version || 1}:${sha}`;
      const cached = await getCachedChunk(cacheKey);
      if (cached && typeof cached === 'object' && Array.isArray(cached.activities)) {
        cachedGeoPayload = cached;
        cachedGeoFingerprint = fingerprint;
        return cached;
      }

      const encBytes = await fetchEncryptedBytes(meta.file || 'geo_heatmap.enc', fetchFn);
      if (!encBytes) return null;

      const decrypted = await decryptChunkOffThread(encBytes, rawKey, {
        dek: meta.dek || null,
        aad: meta.aad || DEFAULT_GEO_AAD
      });

      if (!decrypted || typeof decrypted !== 'object' || !Array.isArray(decrypted.activities)) {
        return null;
      }

      cachedGeoPayload = decrypted;
      cachedGeoFingerprint = fingerprint;
      await putCachedChunk(cacheKey, decrypted);
      return decrypted;
    } catch (err) {
      console.error('[garmin-dash] Failed loading geo_heatmap shard:', err);
      return null;
    } finally {
      inFlightGeoLoad = null;
    }
  })();

  inFlightGeoLoad = loadPromise;
  return loadPromise;
}

/**
 * Clears in-memory geo heatmap caches and destroys map instance (called on Lock Vault).
 */
export function clearGeoHeatmapCache() {
  cachedGeoPayload = null;
  cachedGeoFingerprint = null;
  cachedYearShards.clear();
  inFlightGeoLoad = null;
  currentRollupRef = null;
  decodedTrackCache.clear();
  lastFilteredActivities = [];
  lastRenderedStats = null;
  activeOverlapSelection = { activities: [], index: 0, latlng: null };
  destroyExploreMap();
}

export function destroyExploreMap() {
  if (exploreMap) {
    try {
      exploreMap.remove();
    } catch {
      // ignore
    }
  }
  exploreMap = null;
  canvasRenderer = null;
  activeBasemapLayer = null;
  waymarkedOverlayLayer = null;
  tracksLayerGroup = null;
  hoverLayerGroup = null;
  highlightLayerGroup = null;
  tilesLayerGroup = null;
  unvisitedTilesLayerGroup = null;
  scoutingPopup = null;
}

// ============================================================================
// UI Formatting & Map Rendering
// ============================================================================

function formatDistance(meters, unit = 'km') {
  const m = Number(meters || 0);
  if (unit === 'mi') {
    return `${((m / 1000.0) * 0.621371).toFixed(1)} mi`;
  }
  return `${(m / 1000.0).toFixed(1)} km`;
}

function formatDateShort(isoStr) {
  if (!isoStr) return '—';
  return String(isoStr).slice(0, 10);
}

function getDecodedSegments(act) {
  const key = String(act.id);
  if (!decodedTrackCache.has(key)) {
    decodedTrackCache.set(key, decodeActivitySegments(act));
  }
  return decodedTrackCache.get(key);
}

function setExploreStatus(text, isError = false) {
  const statusEl = document.getElementById('explore-map-status');
  if (!statusEl) return;
  if (!text) {
    statusEl.classList.add('hidden');
    statusEl.textContent = '';
    return;
  }
  statusEl.textContent = text;
  statusEl.classList.remove('hidden');
  if (isError) {
    statusEl.classList.add('text-rose-300', 'border-rose-500/30', 'bg-rose-500/10');
    statusEl.classList.remove('text-zinc-200', 'border-[#2d2147]', 'bg-[#130d21]/95');
  } else {
    statusEl.classList.remove('text-rose-300', 'border-rose-500/30', 'bg-rose-500/10');
    statusEl.classList.add('text-zinc-200', 'border-[#2d2147]', 'bg-[#130d21]/95');
  }
}

function setDrawerOpen(open) {
  filterState.drawerOpen = Boolean(open);
  const drawer = document.getElementById('explore-filter-drawer');
  if (!drawer) return;
  if (filterState.drawerOpen) {
    drawer.classList.remove('hidden');
  } else {
    drawer.classList.add('hidden');
  }
}

function populateYearFilterOptions(activities) {
  const select = document.getElementById('explore-year-filter');
  if (!select) return;
  const yearsSet = new Set();
  for (const act of activities || []) {
    const yr = String(act?.start_time || '').slice(0, 4);
    if (/^\d{4}$/.test(yr)) yearsSet.add(yr);
  }
  const years = Array.from(yearsSet).sort((a, b) => Number(b) - Number(a));
  const currentVal = filterState.year;

  const opts = [
    `<option value="all">All Time</option>`,
    `<option value="30d">Last 30 Days</option>`,
    `<option value="90d">Last 90 Days</option>`,
    `<option value="365d">Last 365 Days</option>`,
    ...years.map((yr) => `<option value="${yr}">${yr}</option>`)
  ];
  select.innerHTML = opts.join('');
  select.value = years.includes(currentVal) || ['all', '30d', '90d', '365d'].includes(currentVal)
    ? currentVal
    : 'all';
}

function updateStatsBar(filteredActs, explorerStats) {
  const countEl = document.getElementById('explore-stat-activities');
  const distEl = document.getElementById('explore-stat-distance');
  const elevEl = document.getElementById('explore-stat-elevation');
  const tilesEl = document.getElementById('explore-stat-tiles');
  const clusterEl = document.getElementById('explore-stat-cluster');
  const squareEl = document.getElementById('explore-stat-square');

  const totalDistM = filteredActs.reduce((acc, a) => acc + Number(a.distance_m || 0), 0);
  const totalElevM = filteredActs.reduce((acc, a) => acc + Number(a.elevation_gain_m || 0), 0);

  if (countEl) countEl.textContent = String(filteredActs.length);
  if (distEl) distEl.textContent = formatDistance(totalDistM, currentUnit);
  if (elevEl) elevEl.textContent = `+${Math.round(totalElevM).toLocaleString()} m`;
  if (tilesEl) tilesEl.textContent = String(explorerStats.totalTiles);
  if (clusterEl) clusterEl.textContent = String(explorerStats.maxClusterSize);
  if (squareEl) {
    const n = explorerStats.maxSquareSize;
    squareEl.textContent = n > 0 ? `${n}×${n}` : '0×0';
  }
}

function applyBasemapLayer(L) {
  if (!exploreMap || !L) return;
  const cfg = BASEMAP_CONFIGS[filterState.basemap] || BASEMAP_CONFIGS.dark;
  if (activeBasemapLayer) {
    exploreMap.removeLayer(activeBasemapLayer);
    activeBasemapLayer = null;
  }
  activeBasemapLayer = L.tileLayer(cfg.url, cfg.options).addTo(exploreMap);
  if (typeof activeBasemapLayer.bringToBack === 'function') {
    activeBasemapLayer.bringToBack();
  }
}

function applyWaymarkedOverlay(L) {
  if (!exploreMap || !L) return;
  if (waymarkedOverlayLayer) {
    exploreMap.removeLayer(waymarkedOverlayLayer);
    waymarkedOverlayLayer = null;
  }
  if (filterState.showWaymarked) {
    waymarkedOverlayLayer = L.tileLayer(WAYMARKED_HIKING_URL, {
      maxZoom: 18,
      opacity: 0.9,
      attribution: 'Hiking routes: &copy; Waymarked Trails'
    }).addTo(exploreMap);
  }
}

function getFilteredBounds(filteredActs) {
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;

  for (const act of filteredActs) {
    if (Array.isArray(act.bbox) && act.bbox.length === 4) {
      if (act.bbox[0] < minLat) minLat = act.bbox[0];
      if (act.bbox[1] < minLon) minLon = act.bbox[1];
      if (act.bbox[2] > maxLat) maxLat = act.bbox[2];
      if (act.bbox[3] > maxLon) maxLon = act.bbox[3];
    }
  }

  if (!Number.isFinite(minLat) || !Number.isFinite(minLon)) return null;
  if (minLat === maxLat) {
    minLat -= 0.01;
    maxLat += 0.01;
  }
  if (minLon === maxLon) {
    minLon -= 0.01;
    maxLon += 0.01;
  }
  return [[minLat, minLon], [maxLat, maxLon]];
}

function renderUnvisitedNeighborTiles(L) {
  if (!exploreMap || !L || !unvisitedTilesLayerGroup) return;
  unvisitedTilesLayerGroup.clearLayers();
  if (!filterState.showTiles || !lastRenderedStats || lastRenderedStats.totalTiles === 0) return;

  const zoom = typeof exploreMap.getZoom === 'function' ? exploreMap.getZoom() : 0;
  if (zoom < 11) return;

  const mapBounds = typeof exploreMap.getBounds === 'function' ? exploreMap.getBounds() : null;
  if (!mapBounds) return;

  const nw = mapBounds.getNorthWest();
  const se = mapBounds.getSouthEast();
  const [minX, minY] = latLngToTileXY(nw.lat, nw.lng, DEFAULT_GEO_ZOOM);
  const [maxX, maxY] = latLngToTileXY(se.lat, se.lng, DEFAULT_GEO_ZOOM);

  if ((maxX - minX) * (maxY - minY) > 1600) return;

  const unvisited = computeUnvisitedNeighbors(lastRenderedStats.visitedSet, {
    minX: Math.min(minX, maxX),
    maxX: Math.max(minX, maxX),
    minY: Math.min(minY, maxY),
    maxY: Math.max(minY, maxY)
  });

  for (const [ux, uy] of unvisited) {
    const bounds = tileToLatLngBounds(ux, uy, DEFAULT_GEO_ZOOM);
    L.rectangle(bounds, {
      renderer: canvasRenderer,
      color: filterState.basemap === 'dark' ? '#94a3b8' : '#cbd5e1',
      weight: 1,
      opacity: 0.45,
      dashArray: '3, 4',
      fill: false,
      interactive: false
    }).addTo(unvisitedTilesLayerGroup);
  }
}

function renderExplorerTileOverlay(L, stats) {
  if (!exploreMap || !L || !tilesLayerGroup) return;
  tilesLayerGroup.clearLayers();
  if (unvisitedTilesLayerGroup) unvisitedTilesLayerGroup.clearLayers();
  lastRenderedStats = stats;

  if (!filterState.showTiles || !stats || stats.totalTiles === 0) return;

  const maxSq = stats.maxSquare;
  const isInMaxSquare = (x, y) => (
    maxSq &&
    x >= maxSq.minX && x <= maxSq.maxX &&
    y >= maxSq.minY && y <= maxSq.maxY
  );

  for (const k of stats.visitedSet) {
    const [tx, ty] = parseTileKey(k);
    const bounds = tileToLatLngBounds(tx, ty, DEFAULT_GEO_ZOOM);
    const inCluster = stats.maxCluster.has(k);
    const inSquare = isInMaxSquare(tx, ty);

    // Crisp StatsHunters-style colored grid with strong contrast on dark & muted topo
    let strokeColor = '#38bdf8'; // vivid sky-400 visited border
    let fillColor = '#0284c7';
    let fillOpacity = 0.08;
    let weight = 1.4;
    let opacity = 0.78;

    if (inCluster) {
      strokeColor = '#10b981'; // emerald-500 max cluster
      fillColor = '#10b981';
      fillOpacity = 0.18;
      weight = 1.6;
      opacity = 0.88;
    }
    if (inSquare) {
      strokeColor = '#fb7185'; // rose-400 inside max square
      fillColor = '#f43f5e';
      fillOpacity = 0.16;
      weight = 1.5;
      opacity = 0.88;
    }

    L.rectangle(bounds, {
      renderer: canvasRenderer,
      color: strokeColor,
      weight,
      opacity,
      fillColor,
      fillOpacity,
      interactive: false
    }).addTo(tilesLayerGroup);
  }

  // Bold gold outer frame for Max Square (N x N)
  if (maxSq && maxSq.size >= 1) {
    const nwBounds = tileToLatLngBounds(maxSq.minX, maxSq.minY, DEFAULT_GEO_ZOOM);
    const seBounds = tileToLatLngBounds(maxSq.maxX, maxSq.maxY, DEFAULT_GEO_ZOOM);
    const sqBounds = [
      [seBounds[0][0], nwBounds[0][1]],
      [nwBounds[1][0], seBounds[1][1]]
    ];
    L.rectangle(sqBounds, {
      renderer: canvasRenderer,
      color: '#fbbf24', // amber-400 bold border
      weight: 3.2,
      opacity: 0.98,
      fill: false,
      interactive: false
    }).addTo(tilesLayerGroup);
  }

  renderUnvisitedNeighborTiles(L);
}

function renderSelectedActivityPopup(L) {
  if (!exploreMap || !L || !highlightLayerGroup) return;
  const { activities, index, latlng } = activeOverlapSelection;
  if (!activities || activities.length === 0 || !latlng) return;

  const safeIdx = ((index % activities.length) + activities.length) % activities.length;
  activeOverlapSelection.index = safeIdx;
  const geoAct = activities[safeIdx];

  highlightLayerGroup.clearLayers();
  const segments = getDecodedSegments(geoAct);
  for (const seg of segments) {
    L.polyline(seg, {
      renderer: canvasRenderer,
      color: '#ffffff',
      weight: 7,
      opacity: 0.95,
      interactive: false
    }).addTo(highlightLayerGroup);
    L.polyline(seg, {
      renderer: canvasRenderer,
      color: '#38bdf8',
      weight: 3.5,
      opacity: 1.0,
      interactive: false
    }).addTo(highlightLayerGroup);
  }

  const sportLabel = escapeHtml((geoAct.sport_type || 'other').replace(/_/g, ' '));
  const titleHtml = escapeHtml(geoAct.name || `Activity ${geoAct.id}`);
  const dateHtml = escapeHtml(formatDateShort(geoAct.start_time));
  const distHtml = escapeHtml(formatDistance(geoAct.distance_m, currentUnit));
  const elevHtml = `+${Math.round(Number(geoAct.elevation_gain_m || 0)).toLocaleString()} m`;
  const tileCount = Array.isArray(geoAct.z14_tiles) ? geoAct.z14_tiles.length : 0;
  const actIdSafe = escapeHtml(String(geoAct.id));

  const overlapNavHtml = activities.length > 1
    ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;margin-bottom:7px;border-radius:6px;background:#1b132e;border:1px solid #2d2147;font-size:11px;color:#e2e8f0;">
        <button type="button" data-explore-overlap-dir="-1" style="padding:2px 7px;border-radius:4px;background:#2d2147;color:#fff;border:none;cursor:pointer;font-weight:700;">◀</button>
        <span style="font-family:ui-monospace,monospace;font-size:10px;color:#cbd5e1;">${safeIdx + 1} / ${activities.length} overlapping</span>
        <button type="button" data-explore-overlap-dir="1" style="padding:2px 7px;border-radius:4px;background:#2d2147;color:#fff;border:none;cursor:pointer;font-weight:700;">▶</button>
      </div>
    `
    : '';

  const popupHtml = `
    <div style="min-width:225px;font-family:system-ui,-apple-system,sans-serif;">
      ${overlapNavHtml}
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:0.06em;padding:2px 6px;border-radius:999px;background:#2d2147;color:#fda4af;font-weight:600;">${sportLabel}</span>
        <span style="font-size:11px;color:#94a3b8;">${dateHtml}</span>
      </div>
      <div style="font-size:13px;font-weight:700;color:#f8fafc;margin-bottom:6px;">${titleHtml}</div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;font-size:11px;color:#cbd5e1;margin-bottom:8px;">
        <div><div style="color:#94a3b8;font-size:10px;">Distance</div><b>${distHtml}</b></div>
        <div><div style="color:#94a3b8;font-size:10px;">Elev Gain</div><b>${elevHtml}</b></div>
        <div><div style="color:#94a3b8;font-size:10px;">Z14 Tiles</div><b>${tileCount}</b></div>
      </div>
      <button type="button" data-explore-open-activity="${actIdSafe}" style="width:100%;padding:6px 10px;border-radius:8px;background:#e11d48;color:#ffffff;font-size:11px;font-weight:600;border:none;cursor:pointer;">
        Open Activity Details →
      </button>
    </div>
  `;

  L.popup({ className: 'garmin-explore-popup', maxWidth: 290 })
    .setLatLng(latlng)
    .setContent(popupHtml)
    .openOn(exploreMap);
}

function handleActivityOrMapClick(L, ev, fallbackAct = null) {
  if (!exploreMap || !L || !ev?.latlng) return;
  let matches = [];
  if (ev.containerPoint && typeof exploreMap.latLngToContainerPoint === 'function') {
    matches = findActivitiesNearPixel(
      exploreMap,
      ev.containerPoint,
      lastFilteredActivities,
      getDecodedSegments,
      TRACK_HIT_TOLERANCE_PX
    ).map((h) => h.activity);
  }
  if (matches.length === 0 && fallbackAct) {
    matches = [fallbackAct];
  }
  if (matches.length === 0) return;

  activeOverlapSelection = {
    activities: matches,
    index: 0,
    latlng: ev.latlng
  };
  renderSelectedActivityPopup(L);
}

function showHoverPreview(L, geoAct) {
  if (!hoverLayerGroup || !L || !geoAct) return;
  hoverLayerGroup.clearLayers();
  const segments = getDecodedSegments(geoAct);
  for (const seg of segments) {
    L.polyline(seg, {
      renderer: canvasRenderer,
      color: '#ffffff',
      weight: 5,
      opacity: 0.75,
      interactive: false
    }).addTo(hoverLayerGroup);
  }
}

function clearHoverPreview() {
  if (hoverLayerGroup) hoverLayerGroup.clearLayers();
}

function renderFilteredTracksAndTiles(L, fitBounds = false) {
  if (!cachedGeoPayload || !Array.isArray(cachedGeoPayload.activities)) return;

  const filteredActs = filterGeoActivities(cachedGeoPayload.activities, {
    sport: filterState.sport,
    year: filterState.year,
    minElevationM: filterState.minElevationM
  });
  lastFilteredActivities = filteredActs;

  const allTilePairs = [];
  for (const act of filteredActs) {
    if (Array.isArray(act.z14_tiles)) {
      for (const pair of act.z14_tiles) {
        allTilePairs.push(pair);
      }
    }
  }
  const stats = computeExplorerStats(allTilePairs);
  updateStatsBar(filteredActs, stats);

  if (!exploreMap || !L || !tracksLayerGroup) return;

  tracksLayerGroup.clearLayers();
  if (hoverLayerGroup) hoverLayerGroup.clearLayers();
  if (highlightLayerGroup) highlightLayerGroup.clearLayers();

  // Render Explorer Tiles underneath tracks
  renderExplorerTileOverlay(L, stats);

  const isHeatmap = filterState.displayMode === 'heatmap';
  const needsDarkCasing = filterState.basemap === 'opentopomap' || filterState.basemap === 'satellite';

  for (const act of filteredActs) {
    const segments = getDecodedSegments(act);
    if (segments.length === 0) continue;

    const tipText = `${escapeHtml(act.name || act.id)} (${formatDateShort(act.start_time)})`;

    if (isHeatmap) {
      // Bold StatsHunters crimson/hot-red palette with dark casing on Topo/Satellite
      const glowColor = '#dc2626';  // red-600 outer glow
      const coreColor = '#ff2a3c';  // vivid crimson core

      for (const seg of segments) {
        if (needsDarkCasing) {
          L.polyline(seg, {
            renderer: canvasRenderer,
            color: '#090612',
            weight: 5.4,
            opacity: 0.85,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
          }).addTo(tracksLayerGroup);
        } else {
          L.polyline(seg, {
            renderer: canvasRenderer,
            color: glowColor,
            weight: 6.5,
            opacity: 0.28,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
          }).addTo(tracksLayerGroup);
        }

        const coreLine = L.polyline(seg, {
          renderer: canvasRenderer,
          color: coreColor,
          weight: needsDarkCasing ? 3.0 : 2.6,
          opacity: needsDarkCasing ? 0.94 : 0.82,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: true
        }).addTo(tracksLayerGroup);

        if (typeof coreLine.bindTooltip === 'function') {
          coreLine.bindTooltip(tipText, { sticky: true, direction: 'top', className: 'garmin-explore-tooltip' });
        }
        coreLine.on('mouseover', () => showHoverPreview(L, act));
        coreLine.on('mouseout', () => clearHoverPreview());
        coreLine.on('click', (ev) => {
          if (ev?.originalEvent && typeof L.DomEvent?.stopPropagation === 'function') {
            L.DomEvent.stopPropagation(ev);
          }
          handleActivityOrMapClick(L, ev, act);
        });
      }
    } else {
      const color = SPORT_LINE_COLORS[act.sport_type] || SPORT_LINE_COLORS.other;
      for (const seg of segments) {
        if (needsDarkCasing) {
          L.polyline(seg, {
            renderer: canvasRenderer,
            color: '#090612',
            weight: 5.2,
            opacity: 0.85,
            lineCap: 'round',
            lineJoin: 'round',
            interactive: false
          }).addTo(tracksLayerGroup);
        }

        const line = L.polyline(seg, {
          renderer: canvasRenderer,
          color,
          weight: 3.0,
          opacity: 0.92,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: true
        }).addTo(tracksLayerGroup);

        if (typeof line.bindTooltip === 'function') {
          line.bindTooltip(tipText, { sticky: true, direction: 'top', className: 'garmin-explore-tooltip' });
        }
        line.on('mouseover', () => showHoverPreview(L, act));
        line.on('mouseout', () => clearHoverPreview());
        line.on('click', (ev) => {
          if (ev?.originalEvent && typeof L.DomEvent?.stopPropagation === 'function') {
            L.DomEvent.stopPropagation(ev);
          }
          handleActivityOrMapClick(L, ev, act);
        });
      }
    }
  }

  if (fitBounds) {
    const bounds = getFilteredBounds(filteredActs);
    if (bounds) {
      exploreMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    }
  }
}

function handleMapContextMenu(L, ev) {
  if (!exploreMap || !L || !ev?.latlng) return;
  const lat = Number(ev.latlng.lat);
  const lng = Number(ev.latlng.lng);
  const latStr = lat.toFixed(5);
  const lngStr = lng.toFixed(5);
  const coordStr = `${latStr}, ${lngStr}`;
  const [tx, ty] = latLngToTileXY(lat, lng, DEFAULT_GEO_ZOOM);
  const visited = lastRenderedStats?.visitedSet?.has(tileKey(tx, ty)) || false;
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coordStr)}`;
  const osmUrl = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(latStr)}&mlon=${encodeURIComponent(lngStr)}#map=15/${encodeURIComponent(latStr)}/${encodeURIComponent(lngStr)}`;

  const html = `
    <div style="min-width:210px;font-family:system-ui,-apple-system,sans-serif;">
      <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.06em;color:#94a3b8;margin-bottom:3px;">
        Scouting Point • Z14 (${tx}, ${ty})
      </div>
      <div style="font-family:ui-monospace,monospace;font-size:12px;color:#f8fafc;margin-bottom:4px;">${coordStr}</div>
      <div style="font-size:11px;margin-bottom:8px;color:${visited ? '#34d399' : '#fbbf24'};">
        ${visited ? '✓ Tile already visited' : '○ Unexplored tile — great target!'}
      </div>
      <div style="display:flex;gap:6px;margin-bottom:6px;">
        <button type="button" data-explore-copy-coords="${escapeHtml(coordStr)}" style="flex:1;padding:5px 8px;border-radius:6px;background:#2d2147;color:#f8fafc;font-size:11px;font-weight:600;border:1px solid #4c1d95;cursor:pointer;">
          Copy Coords
        </button>
      </div>
      <div style="display:flex;gap:8px;font-size:11px;">
        <a href="${gmapsUrl}" target="_blank" rel="noopener noreferrer" style="color:#38bdf8;text-decoration:underline;">Google Maps ↗</a>
        <a href="${osmUrl}" target="_blank" rel="noopener noreferrer" style="color:#34d399;text-decoration:underline;">OpenStreetMap ↗</a>
      </div>
    </div>
  `;

  scoutingPopup = L.popup({ className: 'garmin-explore-popup', maxWidth: 260 })
    .setLatLng(ev.latlng)
    .setContent(html)
    .openOn(exploreMap);
}

function syncFilterControlStyles() {
  const sportBtns = document.querySelectorAll ? document.querySelectorAll('[data-explore-sport]') : [];
  sportBtns.forEach((btn) => {
    const val = btn.getAttribute('data-explore-sport');
    if (val === filterState.sport) {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-600 text-white border border-rose-400/50 shadow-sm transition';
    } else {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-medium bg-[#18102b] text-zinc-300 hover:text-white border border-[#2d2147] transition';
    }
  });

  const modeBtns = document.querySelectorAll ? document.querySelectorAll('[data-explore-mode]') : [];
  modeBtns.forEach((btn) => {
    const val = btn.getAttribute('data-explore-mode');
    if (val === filterState.displayMode) {
      btn.className = 'px-2.5 py-1.5 rounded-md text-xs font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 transition';
    } else {
      btn.className = 'px-2.5 py-1.5 rounded-md text-xs font-medium text-zinc-400 hover:text-white transition';
    }
  });

  const basemapBtns = document.querySelectorAll ? document.querySelectorAll('[data-explore-basemap]') : [];
  basemapBtns.forEach((btn) => {
    const val = btn.getAttribute('data-explore-basemap');
    if (val === filterState.basemap) {
      btn.className = 'px-2 py-1.5 rounded-md text-xs font-semibold bg-[#2d2147] text-white border border-purple-500/40 transition';
    } else {
      btn.className = 'px-2 py-1.5 rounded-md text-xs font-medium text-zinc-400 hover:text-white transition';
    }
  });

  const waymarkedBtn = document.getElementById('explore-toggle-waymarked');
  if (waymarkedBtn) {
    waymarkedBtn.className = filterState.showWaymarked
      ? 'w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition'
      : 'w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium bg-[#18102b] text-zinc-400 hover:text-white border border-[#2d2147] transition';
    const stateSpan = waymarkedBtn.querySelector ? waymarkedBtn.querySelector('[data-waymarked-state]') : null;
    if (stateSpan) stateSpan.textContent = filterState.showWaymarked ? 'ON' : 'OFF';
  }

  const tilesFloatBtn = document.getElementById('explore-toggle-tiles');
  if (tilesFloatBtn) {
    tilesFloatBtn.className = filterState.showTiles
      ? 'w-9 h-9 rounded-lg bg-sky-500/25 text-sky-300 border border-sky-400/50 shadow-lg flex items-center justify-center transition'
      : 'w-9 h-9 rounded-lg bg-[#130d21]/95 hover:bg-[#221738] text-zinc-400 hover:text-white border border-[#2d2147] shadow-lg flex items-center justify-center transition';
  }

  const tilesDrawerBtn = document.getElementById('explore-toggle-tiles-drawer');
  if (tilesDrawerBtn) {
    tilesDrawerBtn.className = filterState.showTiles
      ? 'w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/40 transition'
      : 'w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium bg-[#18102b] text-zinc-400 hover:text-white border border-[#2d2147] transition';
    const stateSpan = tilesDrawerBtn.querySelector ? tilesDrawerBtn.querySelector('[data-tiles-state]') : null;
    if (stateSpan) stateSpan.textContent = filterState.showTiles ? 'ON' : 'OFF';
  }

  const basemapCycleBtn = document.getElementById('explore-basemap-cycle-btn');
  if (basemapCycleBtn) {
    const cfg = BASEMAP_CONFIGS[filterState.basemap] || BASEMAP_CONFIGS.dark;
    basemapCycleBtn.title = `Basemap: ${cfg.label} (click to switch)`;
  }
}

function ensureExplorePopupStyles() {
  if (typeof document === 'undefined' || !document.head || document.getElementById('explore-map-popup-style')) return;
  const styleEl = document.createElement('style');
  styleEl.id = 'explore-map-popup-style';
  styleEl.textContent = `
    .garmin-explore-popup .leaflet-popup-content-wrapper,
    .garmin-explore-popup .leaflet-popup-tip {
      background: #130d21;
      color: #f5f3ff;
      border: 1px solid #2d2147;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
    }
    .garmin-explore-popup .leaflet-popup-close-button {
      color: #94a3b8;
    }
    .garmin-explore-tooltip {
      background: rgba(14, 9, 25, 0.92);
      color: #f8fafc;
      border: 1px solid #2d2147;
      border-radius: 6px;
      font-size: 11px;
      padding: 3px 7px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
    }
    .explore-dark-tiles {
      filter: invert(100%) hue-rotate(180deg) brightness(78%) contrast(105%) grayscale(75%);
    }
    .explore-topo-muted {
      filter: brightness(0.76) contrast(1.12) saturate(0.45);
    }
    #explore-leaflet-map {
      background: #0b0714;
    }
    #explore-leaflet-map .leaflet-control-zoom {
      border: 1px solid #2d2147 !important;
      border-radius: 8px;
      overflow: hidden;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
    }
    #explore-leaflet-map .leaflet-control-zoom a {
      background: rgba(19, 13, 33, 0.95);
      color: #e4e4e7;
      border-bottom-color: #2d2147;
      width: 34px;
      height: 34px;
      line-height: 34px;
    }
    #explore-leaflet-map .leaflet-control-zoom a:hover {
      background: #221738;
      color: #ffffff;
    }
  `;
  document.head.appendChild(styleEl);
}

let controlsBound = false;

function bindExploreControls() {
  if (controlsBound || typeof document === 'undefined') return;
  controlsBound = true;

  document.addEventListener('click', (e) => {
    const target = e?.target;
    if (!target || typeof target.closest !== 'function') return;

    if (target.closest('#explore-drawer-toggle-btn') || target.closest('#explore-top-filter-btn')) {
      setDrawerOpen(!filterState.drawerOpen);
      return;
    }

    if (target.closest('#explore-drawer-close-btn')) {
      setDrawerOpen(false);
      return;
    }

    if (target.closest('#explore-basemap-cycle-btn')) {
      const idx = BASEMAP_CYCLE_ORDER.indexOf(filterState.basemap);
      filterState.basemap = BASEMAP_CYCLE_ORDER[(idx + 1) % BASEMAP_CYCLE_ORDER.length];
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      applyBasemapLayer(L);
      renderFilteredTracksAndTiles(L, false);
      return;
    }

    const sportBtn = target.closest('[data-explore-sport]');
    if (sportBtn) {
      filterState.sport = sportBtn.getAttribute('data-explore-sport') || 'all';
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      renderFilteredTracksAndTiles(L, false);
      return;
    }

    const modeBtn = target.closest('[data-explore-mode]');
    if (modeBtn) {
      filterState.displayMode = modeBtn.getAttribute('data-explore-mode') || 'heatmap';
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      renderFilteredTracksAndTiles(L, false);
      return;
    }

    const basemapBtn = target.closest('[data-explore-basemap]');
    if (basemapBtn) {
      filterState.basemap = basemapBtn.getAttribute('data-explore-basemap') || 'dark';
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      applyBasemapLayer(L);
      renderFilteredTracksAndTiles(L, false);
      return;
    }

    if (target.closest('#explore-toggle-waymarked')) {
      filterState.showWaymarked = !filterState.showWaymarked;
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      applyWaymarkedOverlay(L);
      return;
    }

    if (target.closest('#explore-toggle-tiles') || target.closest('#explore-toggle-tiles-drawer')) {
      filterState.showTiles = !filterState.showTiles;
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      renderFilteredTracksAndTiles(L, false);
      return;
    }

    if (target.closest('#explore-fit-bounds-btn')) {
      if (exploreMap && cachedGeoPayload) {
        const filtered = filterGeoActivities(cachedGeoPayload.activities, {
          sport: filterState.sport,
          year: filterState.year,
          minElevationM: filterState.minElevationM
        });
        const bounds = getFilteredBounds(filtered);
        if (bounds) {
          exploreMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
        }
      }
      return;
    }

    const overlapDirBtn = target.closest('[data-explore-overlap-dir]');
    if (overlapDirBtn) {
      const delta = Number(overlapDirBtn.getAttribute('data-explore-overlap-dir') || 0);
      if (delta !== 0 && activeOverlapSelection.activities.length > 1) {
        activeOverlapSelection.index += delta;
        const L = typeof window !== 'undefined' ? window.L : null;
        renderSelectedActivityPopup(L);
      }
      return;
    }

    const openActBtn = target.closest('[data-explore-open-activity]');
    if (openActBtn) {
      const actId = openActBtn.getAttribute('data-explore-open-activity');
      if (actId && typeof onOpenActivityCallback === 'function') {
        const fullAct = (currentRollupRef?.activities || []).find((a) => String(a.id) === String(actId));
        if (fullAct) {
          onOpenActivityCallback(fullAct);
        }
      }
      return;
    }

    const copyBtn = target.closest('[data-explore-copy-coords]');
    if (copyBtn) {
      const coordsText = copyBtn.getAttribute('data-explore-copy-coords') || '';
      if (coordsText && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(coordsText).then(() => {
          copyBtn.textContent = 'Copied ✓';
          setTimeout(() => { copyBtn.textContent = 'Copy Coords'; }, 1500);
        }).catch(() => {});
      }
    }
  });

  const yearSelect = document.getElementById('explore-year-filter');
  if (yearSelect) {
    yearSelect.addEventListener('change', () => {
      filterState.year = yearSelect.value || 'all';
      const L = typeof window !== 'undefined' ? window.L : null;
      renderFilteredTracksAndTiles(L, false);
    });
  }

  const elevSelect = document.getElementById('explore-elev-filter');
  if (elevSelect) {
    elevSelect.addEventListener('change', () => {
      filterState.minElevationM = Number(elevSelect.value || 0);
      const L = typeof window !== 'undefined' ? window.L : null;
      renderFilteredTracksAndTiles(L, false);
    });
  }
}

/**
 * Opens and initializes the Explore / Geo Heatmap view, lazily loading and decrypting
 * yearly immutable geo shards (`geo/geo_YYYY.enc`) on first open.
 *
 * @param {object} rollup - Decrypted dashboard rollup
 * @param {{ unit?: string, onOpenActivity?: Function }} [options]
 * @returns {Promise<object|null>}
 */
export async function renderExploreHeatmapView(rollup, options = {}) {
  currentRollupRef = rollup || null;
  currentUnit = options.unit || currentUnit || 'km';
  if (typeof options.onOpenActivity === 'function') {
    onOpenActivityCallback = options.onOpenActivity;
  }

  bindExploreControls();
  syncFilterControlStyles();

  const meta = rollup?.geo_heatmap_meta;
  if (!meta) {
    setExploreStatus('No geographic GPS track shard available for this dataset.', false);
    updateStatsBar([], computeExplorerStats([]));
    return null;
  }

  setExploreStatus('Decrypting GPS tracks & Z14 Explorer Tiles...', false);

  const [geoPayload, L] = await Promise.all([
    loadGeoHeatmapShard(meta),
    ensureLeafletLoaded()
  ]);

  if (!geoPayload || !Array.isArray(geoPayload.activities) || geoPayload.activities.length === 0) {
    setExploreStatus('Could not decrypt geo shards or no outdoor GPS tracks found.', true);
    updateStatsBar([], computeExplorerStats([]));
    return null;
  }

  setExploreStatus('', false);
  populateYearFilterOptions(geoPayload.activities);

  const mapEl = document.getElementById('explore-leaflet-map');
  if (!L || !mapEl) {
    const filtered = filterGeoActivities(geoPayload.activities, {
      sport: filterState.sport,
      year: filterState.year,
      minElevationM: filterState.minElevationM
    });
    const tiles = [];
    for (const a of filtered) {
      if (Array.isArray(a.z14_tiles)) tiles.push(...a.z14_tiles);
    }
    updateStatsBar(filtered, computeExplorerStats(tiles));
    return geoPayload;
  }

  ensureExplorePopupStyles();

  if (!exploreMap) {
    canvasRenderer = L.canvas({ padding: 0.5, tolerance: TRACK_HIT_TOLERANCE_PX });
    // Safe coarse Alpine default center (<= 2 decimals for static secret hygiene compliance)
    exploreMap = L.map(mapEl, {
      center: [46.0, 7.0],
      zoom: 11,
      preferCanvas: true,
      zoomControl: false,
      attributionControl: true
    });

    if (L.control && typeof L.control.zoom === 'function') {
      L.control.zoom({ position: 'topright' }).addTo(exploreMap);
    }

    tilesLayerGroup = L.layerGroup().addTo(exploreMap);
    unvisitedTilesLayerGroup = L.layerGroup().addTo(exploreMap);
    tracksLayerGroup = L.layerGroup().addTo(exploreMap);
    hoverLayerGroup = L.layerGroup().addTo(exploreMap);
    highlightLayerGroup = L.layerGroup().addTo(exploreMap);

    applyBasemapLayer(L);
    applyWaymarkedOverlay(L);

    exploreMap.on('click', (ev) => handleActivityOrMapClick(L, ev, null));
    exploreMap.on('contextmenu', (ev) => handleMapContextMenu(L, ev));
    exploreMap.on('zoomend moveend', () => renderUnvisitedNeighborTiles(L));

    // Mobile long-press (~550ms without drag) to scout coordinates & explorer tile
    if (mapEl && typeof mapEl.addEventListener === 'function' && typeof exploreMap.mouseEventToLatLng === 'function') {
      let lpTimer = null;
      let lpStart = null;
      const cancelLongPress = () => {
        if (lpTimer) {
          clearTimeout(lpTimer);
          lpTimer = null;
        }
        lpStart = null;
      };
      mapEl.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) {
          cancelLongPress();
          return;
        }
        const t = e.touches[0];
        lpStart = { x: t.clientX, y: t.clientY };
        lpTimer = setTimeout(() => {
          lpTimer = null;
          if (!exploreMap || !lpStart) return;
          try {
            const latlng = exploreMap.mouseEventToLatLng({ clientX: lpStart.x, clientY: lpStart.y });
            if (latlng) handleMapContextMenu(L, { latlng });
          } catch {
            // ignore
          }
        }, 550);
      }, { passive: true });
      mapEl.addEventListener('touchmove', (e) => {
        if (!lpStart || !e.touches || e.touches.length !== 1) {
          cancelLongPress();
          return;
        }
        const t = e.touches[0];
        if (Math.hypot(t.clientX - lpStart.x, t.clientY - lpStart.y) > 10) {
          cancelLongPress();
        }
      }, { passive: true });
      mapEl.addEventListener('touchend', cancelLongPress, { passive: true });
      mapEl.addEventListener('touchcancel', cancelLongPress, { passive: true });
    }
  }

  renderFilteredTracksAndTiles(L, true);

  setTimeout(() => {
    if (exploreMap && typeof exploreMap.invalidateSize === 'function') {
      exploreMap.invalidateSize();
    }
  }, 100);

  return geoPayload;
}

export function setExploreUnit(unit) {
  currentUnit = unit || 'km';
  if (cachedGeoPayload) {
    const L = typeof window !== 'undefined' ? window.L : null;
    renderFilteredTracksAndTiles(L, false);
  }
}

export function invalidateExploreMapSize() {
  if (exploreMap && typeof exploreMap.invalidateSize === 'function') {
    try {
      exploreMap.invalidateSize();
    } catch {
      // ignore
    }
  }
}
