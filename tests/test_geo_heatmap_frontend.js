/**
 * tests/test_geo_heatmap_frontend.js
 *
 * Unit & Simulated E2E Test Suite for StatsHunters-Style Geographic Heatmap & Explorer Tiles:
 * 1. Client-side Max Cluster (4-neighbor interior tile connected component) & Max Square (2D DP)
 * 2. Unvisited cardinal neighbor tile detection
 * 3. Web Mercator Z14 tile <-> lat/lon math round-trip
 * 4. Sport taxonomy preset filtering (Hiking & Trail, Hiking, Running, Cycling, All),
 *    date/year range filtering, and minimum elevation gain filtering
 * 5. Polyline decoding with >2 km gap_indices splitting
 * 6. Lazy encrypted shard fetching, off-thread decryption (DEK + AAD), and caching
 * 7. Simulated E2E map rendering with Leaflet Canvas renderer, basemap switching, and scouting popup
 */

import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { webcrypto } from 'node:crypto';
import {
  computeExplorerStats,
  computeUnvisitedNeighbors,
  tileToLatLngBounds,
  latLngToTileXY,
  matchesExploreSportFilter,
  filterGeoActivities,
  decodeActivitySegments,
  findActivitiesNearPixel,
  loadGeoHeatmapShard,
  clearGeoHeatmapCache,
  renderExploreHeatmapView,
  DEFAULT_GEO_AAD,
  TRACK_HIT_TOLERANCE_PX
} from '../frontend/src/charts/geo_heatmap.js';

if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = webcrypto;
}

// ============================================================================
// 1. Explorer Tiles: Max Cluster & Max Square Algorithms
// ============================================================================

// Empty set
{
  const stats = computeExplorerStats([]);
  assert.equal(stats.totalTiles, 0);
  assert.equal(stats.maxClusterSize, 0);
  assert.equal(stats.maxSquareSize, 0);
  assert.equal(stats.maxSquare, null);
}

// 3x3 contiguous square -> 9 tiles, 1 center cluster tile, 3x3 max square
{
  const tiles3x3 = [];
  for (let x = 100; x <= 102; x++) {
    for (let y = 200; y <= 202; y++) {
      tiles3x3.push([x, y]);
    }
  }
  const stats = computeExplorerStats(tiles3x3);
  assert.equal(stats.totalTiles, 9);
  assert.equal(stats.maxClusterSize, 1);
  assert.ok(stats.maxCluster.has('101,201'));
  assert.equal(stats.maxSquareSize, 3);
  assert.deepEqual(stats.maxSquare, { size: 3, minX: 100, minY: 200, maxX: 102, maxY: 202 });
}

// 5x5 block minus one corner (104, 204) -> 24 tiles, Max Square = 4x4, Max Cluster = 8
{
  const tiles = [];
  for (let x = 100; x <= 104; x++) {
    for (let y = 200; y <= 204; y++) {
      if (x === 104 && y === 204) continue;
      tiles.push([x, y]);
    }
  }
  const stats = computeExplorerStats(tiles);
  assert.equal(stats.totalTiles, 24);
  assert.equal(stats.maxSquareSize, 4);
  // All 9 interior tiles (101..103, 201..203) still have all 4 cardinal neighbors!
  assert.equal(stats.maxClusterSize, 9);
}

// Two disconnected clusters (size 1 vs size 3) -> Max Cluster picks size 3
{
  const tiles = [];
  // Cluster A: 3x3 at (10..12, 10..12) -> 1 cluster tile at (11, 11)
  for (let x = 10; x <= 12; x++) {
    for (let y = 10; y <= 12; y++) tiles.push([x, y]);
  }
  // Cluster B: 5x3 at (50..54, 50..52) -> 3 connected cluster tiles at (51,51), (52,51), (53,51)
  for (let x = 50; x <= 54; x++) {
    for (let y = 50; y <= 52; y++) tiles.push([x, y]);
  }
  const stats = computeExplorerStats(tiles);
  assert.equal(stats.maxClusterSize, 3);
  assert.equal(stats.maxSquareSize, 3);
}

// Unvisited cardinal neighbors
{
  const visited = new Set(['10,10']);
  const neighbors = computeUnvisitedNeighbors(visited);
  assert.equal(neighbors.length, 4);
  const keys = new Set(neighbors.map(([x, y]) => `${x},${y}`));
  assert.ok(keys.has('11,10') && keys.has('9,10') && keys.has('10,11') && keys.has('10,9'));
}

// ============================================================================
// 2. Web Mercator Z14 Tile Math Round-Trip
// ============================================================================
{
  const [tx, ty] = latLngToTileXY(45.9237, 6.8694, 14);
  assert.equal(tx, 8504);
  assert.equal(ty, 5833);
  const [[south, west], [north, east]] = tileToLatLngBounds(tx, ty, 14);
  assert.ok(south < 45.9237 && north > 45.9237);
  assert.ok(west < 6.8694 && east > 6.8694);
  const midLat = (south + north) / 2;
  const midLng = (west + east) / 2;
  assert.deepEqual(latLngToTileXY(midLat, midLng, 14), [tx, ty]);
}

// ============================================================================
// 3. Sport Taxonomy, Date Range, and Elevation Filtering
// ============================================================================
{
  const acts = [
    { id: '1', name: 'Alpine Summit Hike', sport_type: 'hiking', start_time: '2026-09-01T07:00:00Z', elevation_gain_m: 1200 },
    { id: '2', name: 'Ridge Trail Run', sport_type: 'running', start_time: '2026-10-15T08:00:00Z', elevation_gain_m: 600 },
    { id: '3', name: 'Track 5K Intervals', sport_type: 'running', start_time: '2026-10-18T08:00:00Z', elevation_gain_m: 30 },
    { id: '4', name: 'Weekend Endurance Ride', sport_type: 'cycling', start_time: '2025-07-10T09:00:00Z', elevation_gain_m: 950 }
  ];

  // Hiking & Trail preset includes hiking + trail/ridge/mountain running, excludes flat track run & cycling
  assert.equal(matchesExploreSportFilter(acts[0], 'hiking_trail'), true);
  assert.equal(matchesExploreSportFilter(acts[1], 'hiking_trail'), true);
  assert.equal(matchesExploreSportFilter(acts[2], 'hiking_trail'), false);
  assert.equal(matchesExploreSportFilter(acts[3], 'hiking_trail'), false);

  const hikingOnly = filterGeoActivities(acts, { sport: 'hiking' });
  assert.deepEqual(hikingOnly.map((a) => a.id), ['1']);

  const year2025 = filterGeoActivities(acts, { sport: 'all', year: '2025' });
  assert.deepEqual(year2025.map((a) => a.id), ['4']);

  const last30d = filterGeoActivities(acts, { sport: 'all', year: '30d' });
  assert.deepEqual(last30d.map((a) => a.id), ['2', '3']);

  const highClimbs = filterGeoActivities(acts, { sport: 'all', minElevationM: 800 });
  assert.deepEqual(highClimbs.map((a) => a.id), ['1', '4']);
}

// ============================================================================
// 4. Gap-Aware Polyline Decoding
// ============================================================================
{
  // Simple encoded polyline with 4 points
  const sampleAct = {
    // 4 points around (38.5, -120.2)
    polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@_p~iF~ps|U',
    gap_indices: [2]
  };
  const segs = decodeActivitySegments(sampleAct);
  assert.equal(segs.length, 2, 'Should split into 2 contiguous segments at gap_indices=[2]');
  assert.equal(segs[0].length, 2);
  assert.equal(segs[1].length, 2);
}

// ============================================================================
// 5. Lazy Encrypted Shard Loading & Round-Trip Decryption
// ============================================================================
async function encryptGeoShard(payloadObj, dekBytes, aadStr) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await webcrypto.subtle.importKey('raw', dekBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payloadObj), 'utf8'));
  const ct = new Uint8Array(
    await webcrypto.subtle.encrypt(
      { name: 'AES-GCM', iv, tagLength: 128, additionalData: new TextEncoder().encode(aadStr) },
      key,
      gz
    )
  );
  const wire = new Uint8Array(16 + 12 + ct.length);
  wire.set(salt, 0);
  wire.set(iv, 16);
  wire.set(ct, 28);
  return wire;
}

{
  clearGeoHeatmapCache();
  const dekBytes = webcrypto.getRandomValues(new Uint8Array(32));
  const dekB64 = Buffer.from(dekBytes).toString('base64');
  const samplePayload = {
    version: 1,
    zoom: 14,
    total_unique_tiles: 9,
    activities: [
      {
        id: 'hike_01',
        name: 'Mont Blanc Balcony Hike',
        start_time: '2026-09-05T07:00:00Z',
        sport_type: 'hiking',
        distance_m: 14500,
        elevation_gain_m: 920,
        bbox: [45.91, 6.85, 45.94, 6.89],
        polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
        z14_tiles: [
          [8503, 5815], [8504, 5815], [8505, 5815],
          [8503, 5816], [8504, 5816], [8505, 5816],
          [8503, 5817], [8504, 5817], [8505, 5817]
        ]
      }
    ]
  };
  const encWire = await encryptGeoShard(samplePayload, dekBytes, DEFAULT_GEO_AAD);

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls += 1;
    assert.ok(String(url).includes('geo_heatmap.enc'));
    return { ok: true, arrayBuffer: async () => encWire.buffer };
  };

  const meta = {
    version: 1,
    file: 'geo_heatmap.enc',
    dek: dekB64,
    aad: DEFAULT_GEO_AAD,
    activity_count: 1,
    tile_count: 9,
    sha256: 'abc1234567890def'
  };

  const dec1 = await loadGeoHeatmapShard(meta, { fetchImpl: mockFetch, rawKey: dekB64 });
  assert.equal(fetchCalls, 1, 'First open must fetch geo_heatmap.enc once');
  assert.equal(dec1.activities.length, 1);
  assert.equal(dec1.activities[0].name, 'Mont Blanc Balcony Hike');

  // Second call hits in-memory cache with 0 network fetches
  const dec2 = await loadGeoHeatmapShard(meta, { fetchImpl: mockFetch, rawKey: dekB64 });
  assert.equal(fetchCalls, 1, 'Second open must reuse cached shard without re-fetching');
  assert.equal(dec2.activities[0].id, 'hike_01');

  // ============================================================================
  // 6. Simulated E2E: renderExploreHeatmapView with mock Leaflet & DOM
  // ============================================================================
  const domElements = {};
  const makeEl = (id) => ({
    id,
    textContent: '',
    innerHTML: '',
    value: 'all',
    className: '',
    classList: {
      _set: new Set(),
      add(...cls) { cls.forEach((c) => this._set.add(c)); },
      remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
      contains(c) { return this._set.has(c); }
    },
    addEventListener() {},
    getAttribute() { return null; }
  });
  [
    'explore-leaflet-map', 'explore-map-status', 'explore-year-filter', 'explore-elev-filter',
    'explore-stat-activities', 'explore-stat-distance', 'explore-stat-elevation',
    'explore-stat-tiles', 'explore-stat-cluster', 'explore-stat-square',
    'explore-toggle-waymarked', 'explore-toggle-tiles'
  ].forEach((id) => { domElements[id] = makeEl(id); });

  let polylinesRendered = 0;
  let rectanglesRendered = 0;
  let tileLayersAdded = 0;
  let fitBoundsCalled = false;
  let contextMenuHandler = null;
  let popupOpenedHtml = '';

  const mockLayerGroup = () => {
    const layers = [];
    return {
      addTo() { return this; },
      clearLayers() { layers.length = 0; },
      addLayer(l) { layers.push(l); return this; },
      _layers: layers
    };
  };

  const mockL = {
    canvas: () => ({ _isCanvas: true }),
    map: () => ({
      addLayer() { return this; },
      removeLayer() { return this; },
      fitBounds() { fitBoundsCalled = true; return this; },
      invalidateSize() {},
      remove() {},
      getZoom: () => 12,
      getBounds: () => ({
        getNorthWest: () => ({ lat: 45.96, lng: 6.82 }),
        getSouthEast: () => ({ lat: 45.88, lng: 6.94 })
      }),
      on(ev, fn) {
        if (ev === 'contextmenu') contextMenuHandler = fn;
      }
    }),
    layerGroup: mockLayerGroup,
    tileLayer: () => ({
      addTo() { tileLayersAdded += 1; return this; },
      bringToBack() { return this; }
    }),
    polyline: () => ({
      addTo(grp) { polylinesRendered += 1; grp.addLayer(this); return this; },
      on() { return this; }
    }),
    rectangle: () => ({
      addTo(grp) { rectanglesRendered += 1; grp.addLayer(this); return this; }
    }),
    popup: () => ({
      setLatLng() { return this; },
      setContent(html) { popupOpenedHtml = html; return this; },
      openOn() { return this; }
    })
  };

  globalThis.window = { L: mockL };
  globalThis.document = {
    head: { appendChild() {} },
    getElementById: (id) => domElements[id] || null,
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => ({ id: '', textContent: '' })
  };

  const rendered = await renderExploreHeatmapView({ geo_heatmap_meta: meta, activities: [] }, { unit: 'km' });
  assert.ok(rendered);
  assert.equal(tileLayersAdded, 1, 'Default OpenTopoMap basemap should be added');
  assert.ok(polylinesRendered >= 2, 'Heatmap glow mode should render outer + inner polylines');
  assert.ok(rectanglesRendered >= 10, 'Should render visited tiles + Max Square frame + unvisited neighbors');
  assert.equal(fitBoundsCalled, true, 'Should fit viewport to filtered tracks');
  assert.equal(domElements['explore-stat-activities'].textContent, '1');
  assert.equal(domElements['explore-stat-tiles'].textContent, '9');
  assert.equal(domElements['explore-stat-cluster'].textContent, '1');
  assert.equal(domElements['explore-stat-square'].textContent, '3×3');

  // Verify right-click scouting popup renders coordinates + Google Maps / OSM links
  assert.equal(typeof contextMenuHandler, 'function');
  contextMenuHandler({ latlng: { lat: 45.9237, lng: 6.8694 } });
  assert.ok(popupOpenedHtml.includes('45.92370, 6.86940'));
  assert.ok(popupOpenedHtml.includes('google.com/maps'));
  assert.ok(popupOpenedHtml.includes('openstreetmap.org'));

  clearGeoHeatmapCache();
}

// ============================================================================
// 7. Yearly Immutable Shards Loading & Caching (mode: 'yearly')
// ============================================================================
{
  clearGeoHeatmapCache();
  const dek2024 = webcrypto.getRandomValues(new Uint8Array(32));
  const dek2026 = webcrypto.getRandomValues(new Uint8Array(32));
  const wire2024 = await encryptGeoShard(
    { version: 2, year: '2024', activities: [{ id: 'y24_1', name: '2024 Hike', sport_type: 'hiking', start_time: '2024-06-01T08:00:00Z', distance_m: 8000, elevation_gain_m: 600, bbox: [45.9, 6.8, 45.95, 6.9], polyline: '_p~iF~ps|U_ulLnnqC', z14_tiles: [[8504, 5833]] }] },
    dek2024,
    'garmin-dash:v1:geo:2024'
  );
  const wire2026 = await encryptGeoShard(
    { version: 2, year: '2026', activities: [{ id: 'y26_1', name: '2026 Ride', sport_type: 'cycling', start_time: '2026-09-01T08:00:00Z', distance_m: 42000, elevation_gain_m: 1100, bbox: [45.9, 6.8, 45.95, 6.9], polyline: '_p~iF~ps|U_ulLnnqC', z14_tiles: [[8505, 5833]] }] },
    dek2026,
    'garmin-dash:v1:geo:2026'
  );

  let yearlyFetches = 0;
  const mockYearlyFetch = async (url) => {
    yearlyFetches += 1;
    if (String(url).includes('geo_2024.enc')) return { ok: true, arrayBuffer: async () => wire2024.buffer };
    if (String(url).includes('geo_2026.enc')) return { ok: true, arrayBuffer: async () => wire2026.buffer };
    return { ok: false };
  };

  const yearlyMeta = {
    version: 2,
    mode: 'yearly',
    activity_count: 2,
    tile_count: 2,
    years: {
      '2024': { file: 'geo/geo_2024.enc', dek: Buffer.from(dek2024).toString('base64'), aad: 'garmin-dash:v1:geo:2024', activity_count: 1, sha256: 'sha2024fixed', immutable: true },
      '2026': { file: 'geo/geo_2026.enc', dek: Buffer.from(dek2026).toString('base64'), aad: 'garmin-dash:v1:geo:2026', activity_count: 1, sha256: 'sha2026cur', immutable: false }
    }
  };

  const merged = await loadGeoHeatmapShard(yearlyMeta, { fetchImpl: mockYearlyFetch, rawKey: 'dummy' });
  assert.equal(yearlyFetches, 2);
  assert.equal(merged.activities.length, 2);

  // Subsequent load with updated 2026 sha only re-fetches 2026, reusing cached 2024!
  const updatedMeta = {
    ...yearlyMeta,
    years: {
      ...yearlyMeta.years,
      '2026': { ...yearlyMeta.years['2026'], sha256: 'sha2026updated' }
    }
  };
  await loadGeoHeatmapShard(updatedMeta, { fetchImpl: mockYearlyFetch, rawKey: 'dummy' });
  assert.equal(yearlyFetches, 3, 'Immutable 2024 shard must stay cached while only 2026 re-fetches');
  clearGeoHeatmapCache();
}

// ============================================================================
// 8. 14px Hitbox & Overlapping-Track Proximity Picker
// ============================================================================
{
  assert.equal(TRACK_HIT_TOLERANCE_PX, 14);
  const mockMap = {
    latLngToContainerPoint: ([lat, lng]) => ({ x: lng * 100, y: lat * 100 })
  };
  const a1 = { id: 'ov1', start_time: '2026-08-01T08:00:00Z' };
  const a2 = { id: 'ov2', start_time: '2026-09-01T08:00:00Z' };
  const a3 = { id: 'far', start_time: '2026-09-05T08:00:00Z' };
  const segMap = {
    ov1: [[[1.0, 1.0], [1.0, 2.0]]],     // y=100, x=100..200
    ov2: [[[1.05, 1.0], [1.05, 2.0]]],   // y=105, x=100..200 (5px away)
    far: [[[2.0, 1.0], [2.0, 2.0]]]      // y=200 (100px away)
  };
  const hits = findActivitiesNearPixel(mockMap, { x: 150, y: 110 }, [a1, a2, a3], (a) => segMap[a.id], 14);
  assert.equal(hits.length, 2, 'Both overlapping tracks within 14px must be returned');
  assert.equal(hits[0].activity.id, 'ov2');
  assert.equal(hits[1].activity.id, 'ov1');
}

console.log('test_geo_heatmap_frontend.js: ALL PASS');
