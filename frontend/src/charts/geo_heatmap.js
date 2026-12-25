/**
 * frontend/src/charts/geo_heatmap.js
 *
 * StatsHunters-Style Geographic Heatmap & Explorer Tiles View
 * - Lazily fetches, decrypts (off-thread via crypto_worker.js), and caches (via shard_cache.js)
 *   the dedicated `geo_heatmap.enc` shard ONLY when the user opens the Explore view.
 * - High-performance Leaflet Canvas renderer (`L.canvas()`) for 60 fps pan/zoom across hundreds of tracks.
 * - Track display modes: Heatmap Glow (layered translucent strokes) & Individual Lines (sport-colored).
 * - Mountain-focused keyless basemaps: OpenTopoMap (default), CartoDB Dark Matter, Esri World Imagery,
 *   plus toggleable Waymarked Trails (Hiking) overlay.
 * - Explorer Tiles (Web Mercator Z14): Visited tiles, Max Cluster (4-neighbor connected interior tiles),
 *   Max Square (N x N via 2D dynamic programming), and zoomed-in unvisited neighbor grid outlines.
 * - Live client-side filtering (sport presets, year/date range, minimum elevation gain), live stats,
 *   activity click highlight & popup with detail drawer trigger, Fit to Tracks, and right-click scouting.
 */

import { decodePolyline, ensureLeafletLoaded } from './route_map.js';
import { decryptChunkOffThread } from '../crypto.js';
import { getStoredKey } from '../session.js';
import { getCachedChunk, putCachedChunk } from '../shard_cache.js';
import { escapeHtml } from './activities.js';

export const DEFAULT_GEO_ZOOM = 14;
export const DEFAULT_GEO_AAD = 'garmin-dash:v1:geo_heatmap';

export const BASEMAP_CONFIGS = {
  opentopomap: {
    id: 'opentopomap',
    label: 'OpenTopoMap',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    options: {
      maxZoom: 17,
      attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | Style: &copy; OpenTopoMap (CC-BY-SA)'
    }
  },
  dark: {
    id: 'dark',
    label: 'Dark Matter',
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    options: {
      maxZoom: 19,
      subdomains: 'abcd',
      attribution: '&copy; OpenStreetMap contributors &copy; CARTO'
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

export const WAYMARKED_HIKING_URL = 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png';

const SPORT_LINE_COLORS = {
  hiking: '#10b981',   // emerald-500
  running: '#f59e0b',  // amber-500
  cycling: '#38bdf8',  // sky-400
  walking: '#a855f7',  // purple-500
  skiing: '#22d3ee',   // cyan-400
  other: '#ec4899'     // pink-500
};

// Module state
let cachedGeoPayload = null;
let cachedGeoSha = null;
let inFlightGeoLoad = null;

let exploreMap = null;
let canvasRenderer = null;
let activeBasemapLayer = null;
let waymarkedOverlayLayer = null;
let tracksLayerGroup = null;
let highlightLayerGroup = null;
let tilesLayerGroup = null;
let unvisitedTilesLayerGroup = null;
let scoutingPopup = null;

let currentRollupRef = null;
let currentUnit = 'km';
let onOpenActivityCallback = null;
let decodedTrackCache = new Map(); // actId -> Array<Array<[lat, lng]>>

const filterState = {
  sport: 'all',          // 'all' | 'hiking_trail' | 'hiking' | 'running' | 'cycling'
  year: 'all',           // 'all' | '30d' | '90d' | '365d' | 'YYYY'
  minElevationM: 0,
  displayMode: 'heatmap', // 'heatmap' | 'lines'
  basemap: 'opentopomap', // 'opentopomap' | 'dark' | 'satellite'
  showWaymarked: false,
  showTiles: true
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
 * @returns {{
 *   totalTiles: number,
 *   visitedSet: Set<string>,
 *   clusterTiles: Set<string>,
 *   maxCluster: Set<string>,
 *   maxClusterSize: number,
 *   maxSquare: { size: number, minX: number, minY: number, maxX: number, maxY: number } | null,
 *   maxSquareSize: number
 * }}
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
  // Sort by (x asc, y asc) so (x-1, y), (x, y-1), (x-1, y-1) are always evaluated first.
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
 * @param {Set<string>} visitedSet
 * @param {{ minX: number, minY: number, maxX: number, maxY: number } | null} [tileBounds]
 * @returns {Array<[number, number]>}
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
// Client-Side Filtering (Reusing Repo Hiking / Trail Taxonomy)
// ============================================================================

/**
 * Checks whether a geo activity matches the selected sport filter pill.
 * Aligns with src/ingestion/sync.py SPORT_TAXONOMY_MAP.
 * @param {object} act
 * @param {string} sportFilter - 'hiking_trail' | 'hiking' | 'running' | 'cycling' | 'all'
 * @returns {boolean}
 */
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

/**
 * Filters geo heatmap activities by sport, year/date range, and minimum elevation gain.
 * @param {Array<object>} activities
 * @param {{ sport?: string, year?: string, minElevationM?: number, referenceDate?: Date }} filters
 * @returns {Array<object>}
 */
export function filterGeoActivities(activities, filters = {}) {
  const list = Array.isArray(activities) ? activities : [];
  const sport = filters.sport || 'all';
  const year = filters.year || 'all';
  const minElev = Number(filters.minElevationM || 0);

  // Determine anchor timestamp for relative date ranges (latest activity date or now)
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

/**
 * Decodes an activity polyline and splits it into contiguous sub-segments at `gap_indices`.
 * @param {object} geoAct
 * @returns {Array<Array<[number, number]>>}
 */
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

// ============================================================================
// Lazy Encrypted Shard Fetching, Off-Thread Decryption & IndexedDB Caching
// ============================================================================

/**
 * Fetches, decrypts (via crypto_worker.js), and caches `geo_heatmap.enc` on demand.
 * @param {object|null} meta - `rollup.geo_heatmap_meta`
 * @param {{ fetchImpl?: Function, rawKey?: string }} [options]
 * @returns {Promise<object|null>}
 */
export async function loadGeoHeatmapShard(meta, options = null) {
  if (!meta || typeof meta !== 'object') return null;

  const sha = String(meta.sha256 || 'default');
  if (cachedGeoPayload && cachedGeoSha === sha) {
    return cachedGeoPayload;
  }

  if (inFlightGeoLoad) {
    return inFlightGeoLoad;
  }

  const rawKey = options?.rawKey || getStoredKey();
  const fetchFn = options?.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!rawKey || !fetchFn) return null;

  const cacheKey = `geo_heatmap:v${meta.version || 1}:${sha}`;

  const loadPromise = (async () => {
    try {
      // 1. Check IndexedDB shard cache
      const cached = await getCachedChunk(cacheKey);
      if (cached && typeof cached === 'object' && Array.isArray(cached.activities)) {
        cachedGeoPayload = cached;
        cachedGeoSha = sha;
        return cached;
      }

      // 2. Fetch encrypted shard
      const filename = String(meta.file || 'geo_heatmap.enc');
      const candidates = [`./${filename}`, filename, `/${filename}`];
      let encBytes = null;
      for (const url of candidates) {
        try {
          const resp = await fetchFn(url, { cache: 'no-store' });
          if (resp && resp.ok) {
            const buf = await resp.arrayBuffer();
            if (buf && buf.byteLength >= 44) {
              encBytes = new Uint8Array(buf);
              break;
            }
          }
        } catch {
          // Try next candidate
        }
      }

      if (!encBytes) return null;

      // 3. Decrypt off-thread via crypto_worker.js (with main-thread fallback)
      const decrypted = await decryptChunkOffThread(encBytes, rawKey, {
        dek: meta.dek || null,
        aad: meta.aad || DEFAULT_GEO_AAD
      });

      if (!decrypted || typeof decrypted !== 'object' || !Array.isArray(decrypted.activities)) {
        return null;
      }

      cachedGeoPayload = decrypted;
      cachedGeoSha = sha;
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
  cachedGeoSha = null;
  inFlightGeoLoad = null;
  currentRollupRef = null;
  decodedTrackCache.clear();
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
  const d = String(isoStr).slice(0, 10);
  return d;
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
    statusEl.classList.remove('text-zinc-300', 'border-[#2d2147]', 'bg-[#130d21]/90');
  } else {
    statusEl.classList.remove('text-rose-300', 'border-rose-500/30', 'bg-rose-500/10');
    statusEl.classList.add('text-zinc-300', 'border-[#2d2147]', 'bg-[#130d21]/90');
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
  const cfg = BASEMAP_CONFIGS[filterState.basemap] || BASEMAP_CONFIGS.opentopomap;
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
      opacity: 0.85,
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

let lastRenderedStats = null;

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

  // Guard against overly wide viewports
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
      color: filterState.basemap === 'dark' ? '#94a3b8' : '#475569',
      weight: 1,
      opacity: 0.35,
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

    let strokeColor = '#60a5fa'; // sky/blue visited
    let fillColor = '#3b82f6';
    let fillOpacity = 0.08;
    let weight = 1;

    if (inCluster) {
      strokeColor = '#10b981'; // emerald max cluster
      fillColor = '#10b981';
      fillOpacity = 0.16;
      weight = 1.2;
    }
    if (inSquare) {
      strokeColor = '#f43f5e'; // rose highlight inside max square
      fillColor = '#f43f5e';
      fillOpacity = 0.15;
      weight = 1.2;
    }

    L.rectangle(bounds, {
      renderer: canvasRenderer,
      color: strokeColor,
      weight,
      opacity: 0.55,
      fillColor,
      fillOpacity,
      interactive: false
    }).addTo(tilesLayerGroup);
  }

  // Draw bold outer frame for Max Square (N x N)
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
      weight: 3,
      opacity: 0.95,
      fill: false,
      interactive: false
    }).addTo(tilesLayerGroup);
  }

  renderUnvisitedNeighborTiles(L);
}

function handleActivityClick(L, geoAct, latlng) {
  if (!exploreMap || !L || !highlightLayerGroup) return;
  highlightLayerGroup.clearLayers();

  const segments = getDecodedSegments(geoAct);
  for (const seg of segments) {
    L.polyline(seg, {
      renderer: canvasRenderer,
      color: '#ffffff',
      weight: 6,
      opacity: 0.95,
      interactive: false
    }).addTo(highlightLayerGroup);
    L.polyline(seg, {
      renderer: canvasRenderer,
      color: '#f97316',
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

  const popupHtml = `
    <div style="min-width:210px;font-family:system-ui,-apple-system,sans-serif;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:0.06em;padding:2px 6px;border-radius:999px;background:#2d2147;color:#c4b5fd;font-weight:600;">${sportLabel}</span>
        <span style="font-size:11px;color:#94a3b8;">${dateHtml}</span>
      </div>
      <div style="font-size:13px;font-weight:700;color:#f8fafc;margin-bottom:6px;">${titleHtml}</div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;font-size:11px;color:#cbd5e1;margin-bottom:8px;">
        <div><div style="color:#94a3b8;font-size:10px;">Distance</div><b>${distHtml}</b></div>
        <div><div style="color:#94a3b8;font-size:10px;">Elev Gain</div><b>${elevHtml}</b></div>
        <div><div style="color:#94a3b8;font-size:10px;">Z14 Tiles</div><b>${tileCount}</b></div>
      </div>
      <button type="button" data-explore-open-activity="${actIdSafe}" style="width:100%;padding:6px 10px;border-radius:8px;background:#7c3aed;color:#ffffff;font-size:11px;font-weight:600;border:none;cursor:pointer;">
        Open Activity Details →
      </button>
    </div>
  `;

  L.popup({ className: 'garmin-explore-popup', maxWidth: 280 })
    .setLatLng(latlng)
    .setContent(popupHtml)
    .openOn(exploreMap);
}

function renderFilteredTracksAndTiles(L, fitBounds = false) {
  if (!cachedGeoPayload || !Array.isArray(cachedGeoPayload.activities)) return;

  const filteredActs = filterGeoActivities(cachedGeoPayload.activities, {
    sport: filterState.sport,
    year: filterState.year,
    minElevationM: filterState.minElevationM
  });

  // Aggregate Z14 tiles across all filtered activities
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
  if (highlightLayerGroup) highlightLayerGroup.clearLayers();

  // Render Explorer Tiles first (underneath tracks)
  renderExplorerTileOverlay(L, stats);

  const isHeatmap = filterState.displayMode === 'heatmap';
  const isDarkBasemap = filterState.basemap === 'dark' || filterState.basemap === 'satellite';

  for (const act of filteredActs) {
    const segments = getDecodedSegments(act);
    if (segments.length === 0) continue;

    if (isHeatmap) {
      // Layered translucent glow: wide soft halo + bright hot core so repeated trails burn brighter
      const outerColor = isDarkBasemap ? '#f97316' : '#ea580c'; // orange-500 / orange-600
      const innerColor = isDarkBasemap ? '#fde047' : '#f59e0b'; // yellow-300 / amber-500

      for (const seg of segments) {
        L.polyline(seg, {
          renderer: canvasRenderer,
          color: outerColor,
          weight: 6.5,
          opacity: isDarkBasemap ? 0.22 : 0.28,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(tracksLayerGroup);

        const coreLine = L.polyline(seg, {
          renderer: canvasRenderer,
          color: innerColor,
          weight: 2.2,
          opacity: isDarkBasemap ? 0.68 : 0.78,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: true
        }).addTo(tracksLayerGroup);

        coreLine.on('click', (ev) => {
          handleActivityClick(L, act, ev.latlng);
        });
      }
    } else {
      const color = SPORT_LINE_COLORS[act.sport_type] || SPORT_LINE_COLORS.other;
      for (const seg of segments) {
        const line = L.polyline(seg, {
          renderer: canvasRenderer,
          color,
          weight: 3.0,
          opacity: 0.85,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: true
        }).addTo(tracksLayerGroup);

        line.on('click', (ev) => {
          handleActivityClick(L, act, ev.latlng);
        });
      }
    }
  }

  if (fitBounds) {
    const bounds = getFilteredBounds(filteredActs);
    if (bounds) {
      exploreMap.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });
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
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-purple-600 text-white border border-purple-400/50 shadow-sm transition';
    } else {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-medium bg-[#130d21] text-zinc-300 hover:text-white border border-[#2d2147] transition';
    }
  });

  const modeBtns = document.querySelectorAll ? document.querySelectorAll('[data-explore-mode]') : [];
  modeBtns.forEach((btn) => {
    const val = btn.getAttribute('data-explore-mode');
    if (val === filterState.displayMode) {
      btn.className = 'px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 transition';
    } else {
      btn.className = 'px-2.5 py-1 rounded-md text-xs font-medium text-zinc-400 hover:text-white transition';
    }
  });

  const basemapBtns = document.querySelectorAll ? document.querySelectorAll('[data-explore-basemap]') : [];
  basemapBtns.forEach((btn) => {
    const val = btn.getAttribute('data-explore-basemap');
    if (val === filterState.basemap) {
      btn.className = 'px-2.5 py-1 rounded-md text-xs font-semibold bg-[#2d2147] text-white border border-purple-500/40 transition';
    } else {
      btn.className = 'px-2.5 py-1 rounded-md text-xs font-medium text-zinc-400 hover:text-white transition';
    }
  });

  const waymarkedBtn = document.getElementById('explore-toggle-waymarked');
  if (waymarkedBtn) {
    waymarkedBtn.className = filterState.showWaymarked
      ? 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition'
      : 'px-2.5 py-1 rounded-lg text-xs font-medium bg-[#130d21] text-zinc-400 hover:text-white border border-[#2d2147] transition';
  }

  const tilesBtn = document.getElementById('explore-toggle-tiles');
  if (tilesBtn) {
    tilesBtn.className = filterState.showTiles
      ? 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/40 transition'
      : 'px-2.5 py-1 rounded-lg text-xs font-medium bg-[#130d21] text-zinc-400 hover:text-white border border-[#2d2147] transition';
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
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    }
    .garmin-explore-popup .leaflet-popup-close-button {
      color: #94a3b8;
    }
    #explore-leaflet-map {
      background: #0b0714;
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
      filterState.basemap = basemapBtn.getAttribute('data-explore-basemap') || 'opentopomap';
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

    if (target.closest('#explore-toggle-tiles')) {
      filterState.showTiles = !filterState.showTiles;
      syncFilterControlStyles();
      const L = typeof window !== 'undefined' ? window.L : null;
      renderFilteredTracksAndTiles(L, false);
      return;
    }

    if (target.closest('#explore-fit-bounds-btn')) {
      const L = typeof window !== 'undefined' ? window.L : null;
      if (exploreMap && cachedGeoPayload) {
        const filtered = filterGeoActivities(cachedGeoPayload.activities, {
          sport: filterState.sport,
          year: filterState.year,
          minElevationM: filterState.minElevationM
        });
        const bounds = getFilteredBounds(filtered);
        if (bounds) {
          exploreMap.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });
        }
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
 * `geo_heatmap.enc` on first open.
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
    setExploreStatus('Could not decrypt geo_heatmap.enc or no outdoor GPS tracks found.', true);
    updateStatsBar([], computeExplorerStats([]));
    return null;
  }

  setExploreStatus('', false);
  populateYearFilterOptions(geoPayload.activities);

  // If the default Hiking & Trail preset has 0 matches in a user's dataset, fall back to 'all'
  const initialHikingMatches = filterGeoActivities(geoPayload.activities, {
    sport: filterState.sport,
    year: filterState.year,
    minElevationM: filterState.minElevationM
  });
  if (initialHikingMatches.length === 0 && filterState.sport !== 'all') {
    filterState.sport = 'all';
    syncFilterControlStyles();
  }

  const mapEl = document.getElementById('explore-leaflet-map');
  if (!L || !mapEl) {
    // Headless / Node.js fallback: still compute and update stats cleanly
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
    canvasRenderer = L.canvas({ padding: 0.5 });
    // Safe coarse Alpine default center (<= 2 decimals for static secret hygiene compliance)
    exploreMap = L.map(mapEl, {
      center: [46.0, 7.0],
      zoom: 11,
      preferCanvas: true,
      zoomControl: true,
      attributionControl: true
    });

    tilesLayerGroup = L.layerGroup().addTo(exploreMap);
    unvisitedTilesLayerGroup = L.layerGroup().addTo(exploreMap);
    tracksLayerGroup = L.layerGroup().addTo(exploreMap);
    highlightLayerGroup = L.layerGroup().addTo(exploreMap);

    applyBasemapLayer(L);
    applyWaymarkedOverlay(L);

    exploreMap.on('contextmenu', (ev) => handleMapContextMenu(L, ev));
    exploreMap.on('zoomend moveend', () => renderUnvisitedNeighborTiles(L));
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
