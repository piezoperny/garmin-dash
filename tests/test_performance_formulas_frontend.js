/**
 * tests/test_performance_formulas_frontend.js
 *
 * Regression tests for frontend performance parameter calculations:
 * 1. ACWR Training Status with genuine 0 ATL -> must be "Recovery" (not clobbered by 0 || 50)
 * 2. Custom Cycling FTP recalculates Coggan 7-Zone watt range labels even when z.range_label exists
 * 3. HRV Baseline bar marker maps [low, high] to [33%, 67%] (the green w-1/3 Balanced segment)
 * 4. RHR 7-day average computed dynamically from daily records (no hardcoded 49) & 0 vigorous min preserved
 * 5. Peak Cycling Power PR recognizes avg_power_watts
 * 6. formatPace exact mile conversion (1.609344)
 */

import assert from 'node:assert/strict';
import { renderKPICards } from '../frontend/src/charts/endurance.js';
import { getCogganWattRange, computeClientHeartRateZones } from '../frontend/src/charts/physiological.js';
import { renderWellnessDashboard, saveWellnessLayout } from '../frontend/src/charts/wellness.js';
import { resolveVo2MaxSeries } from '../frontend/src/charts/trends_modal.js';
import { computePersonalRecords } from '../frontend/src/charts/achievements.js';
import { formatPace } from '../frontend/src/charts/activities.js';

// 1. ACWR Training Status with genuine ATL = 0 -> Recovery (NOT Productive!)
{
  const dom = {
    'kpi-total-distance': { textContent: '' },
    'kpi-total-time': { textContent: '' },
    'kpi-weekly-load': { textContent: '' },
    'kpi-status': { textContent: '', className: '' }
  };
  globalThis.document = {
    getElementById: (id) => dom[id] || null
  };

  renderKPICards({
    activities: [],
    training_load: {
      daily: [{ date: '2026-12-20', atl: 0, ctl: 40, tsb: 40 }],
      weekly: [{ week: '2026-W51', load: 0, atl: 0, ctl: 40, tsb: 40 }]
    }
  });
  assert.equal(dom['kpi-status'].textContent, 'Recovery', 'Genuine ATL=0 must yield Recovery, not 50/40 Productive');
}

// 2. Coggan watt range helper for custom FTP = 320 W
{
  assert.equal(getCogganWattRange(0, 320), '< 176 W');
  assert.equal(getCogganWattRange(3, 320), '289 - 336 W');
  assert.equal(getCogganWattRange(6, 320), '> 480 W');
}

// 3 & 4. HRV Baseline bar marker [low, high] -> [33%, 67%], dynamic RHR 7d avg, and 0 vigorous min preserved
{
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };
  saveWellnessLayout({
    in_focus: ['hrv', 'resting_hr', 'intensity_minutes'],
    at_a_glance: ['steps']
  });

  const makeBox = () => ({
    innerHTML: '',
    className: '',
    id: '',
    querySelectorAll: () => [],
    addEventListener() {},
    appendChild() {}
  });
  const wDash = makeBox();
  const inFocus = makeBox();
  const atGlance = makeBox();
  const vitals = makeBox();
  const elMap = {
    'wellness-dashboard': wDash,
    'wellness-in-focus': inFocus,
    'wellness-at-a-glance': atGlance,
    'wellness-readiness-vitals': vitals
  };
  globalThis.document = {
    getElementById: (id) => elMap[id] || null,
    querySelectorAll: () => [],
    createElement: () => makeBox()
  };

  // Test at exact low edge (60 in [60, 80]) -> 33%
  renderWellnessDashboard({
    wellness: {
      current: {
        resting_hr: 54,
        hrv_weekly_avg: 60,
        hrv_last_night_avg: 60,
        hrv_status: 'Balanced',
        hrv_baseline: { low: 60, high: 80 },
        intensity_minutes_weekly: 90,
        intensity_minutes_moderate: 90,
        intensity_minutes_vigorous: 0
      },
      daily: [
        { date: '2026-12-19', resting_hr: 52 },
        { date: '2026-12-20', resting_hr: 54 },
        { date: '2026-12-21', resting_hr: 56 }
      ]
    }
  });
  const allHtml = `${wDash.innerHTML}\n${inFocus.innerHTML}\n${atGlance.innerHTML}`;
  assert.ok(allHtml.includes('left: calc(33% - 4px)'), 'HRV at baseline.low must align with 33% left edge of green band');
  assert.ok(allHtml.includes('54 bpm'), 'RHR 7-day avg must compute 54 bpm from daily records, not hardcoded 49');
  assert.ok(allHtml.includes('Vigorous (0m)'), 'Explicit 0 vigorous minutes must not be clobbered');
}

// 5. Peak Cycling Power PR recognizes avg_power_watts
{
  const prs = computePersonalRecords([
    { id: 'c1', sport: 'cycling', start_time: '2026-06-01T08:00:00Z', avg_power_watts: 295 }
  ]);
  const peak = prs.find((r) => r.id === 'peak_power');
  assert.equal(peak.value, 295);
  assert.equal(peak.format('km'), '295 W');
}

// 6. formatPace exact mile conversion (300 s/km * 1.609344 = 482.8032 -> 8:03/mi)
{
  assert.equal(formatPace(300, 'km'), '5:00/km');
  assert.equal(formatPace(300, 'mi'), '8:03/mi');
  assert.equal(formatPace(0, 'km'), '-');
}

// 7. Zero hardcoded data on empty/sparse inputs
{
  // Empty HR zones must be 0s (never fabricated 66-hour defaults [36000, 108000, ...])
  const emptyZones = computeClientHeartRateZones([], 190);
  assert.equal(emptyZones.reduce((s, z) => s + z.seconds, 0), 0);

  // Empty training_load must yield 'No Data' (never fake 50/50 Optimal)
  const dom = {
    'kpi-total-distance': { textContent: '' },
    'kpi-total-time': { textContent: '' },
    'kpi-weekly-load': { textContent: '' },
    'kpi-status': { textContent: '', className: '' }
  };
  globalThis.document = { getElementById: (id) => dom[id] || null };
  renderKPICards({ activities: [], training_load: { daily: [], weekly: [] } });
  assert.equal(dom['kpi-status'].textContent, 'No Data');

  // Empty VO2 max must return nulls (never fabricated 50.0)
  const vo2 = resolveVo2MaxSeries([{ date: '2026-12-20' }, { date: '2026-12-21' }], { athlete: { vo2max: null } });
  assert.deepEqual(vo2.run, [null, null]);
  assert.deepEqual(vo2.cyc, [null, null]);

  // Minimal wellness current object must NOT fabricate 7h 45m, 88, 2,410, 680, 78, 52, 48, or 24
  const makeBox = () => ({ innerHTML: '', className: '', id: '', querySelectorAll: () => [], addEventListener() {}, appendChild() {} });
  const elMap = {
    'wellness-dashboard': makeBox(),
    'wellness-in-focus': makeBox(),
    'wellness-at-a-glance': makeBox(),
    'wellness-readiness-vitals': makeBox()
  };
  globalThis.document = { getElementById: (id) => elMap[id] || null, querySelectorAll: () => [], createElement: () => makeBox() };
  saveWellnessLayout({
    in_focus: ['sleep', 'calories', 'stress', 'resting_hr', 'intensity_minutes'],
    at_a_glance: ['body_battery', 'hrv', 'steps']
  });
  renderWellnessDashboard({ wellness: { current: { date: '2026-12-25' }, daily: [] } });
  const combined = Object.values(elMap).map((b) => b.innerHTML).join('\n');
  for (const fake of ['7h 45m', '88/100', '2,410', '680', '>78<', '>52 ', '>48 ', '>24 ']) {
    assert.ok(!combined.includes(fake), `Wellness dashboard must not contain fabricated fallback ${fake}`);
  }
}

console.log('test_performance_formulas_frontend.js: ALL PASS');
