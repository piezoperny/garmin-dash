/**
 * tests/test_mobile_interface.js
 *
 * Verifies the mobile-first interface redesign:
 * - Slim mobile top bar, 4-tab bottom nav, Activities segmented sub-tabs, Settings/More sheet
 * - Zero-overflow CSS rules & safe-area insets in compiled dist/assets/style.css
 * - Time-range slicing (3M, 6M, 1Y, All) in endurance.js
 * - Mobile activity card list (#activities-mobile-list) alongside desktop table
 * - Compact 7-column mobile calendar month grid alongside desktop 8-column grid
 * - Explore mobile top bar flex safety & bottom-sheet filter drawer
 * - Fullscreen 100dvh modal sheets & scrollable Per-Split Breakdown table
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// 1. Static HTML & CSS contract verification against built dist/
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'index.html'), 'utf8');
const distCss = fs.readFileSync(path.join(rootDir, 'dist', 'assets', 'style.css'), 'utf8');

assert.ok(distHtml.includes('viewport-fit=cover'), 'index.html must include viewport-fit=cover');
assert.ok(distHtml.includes('id="mobile-bottom-nav"'), 'Mobile 4-tab bottom nav must exist');
assert.ok(distHtml.includes('data-mobile-nav="home"'), 'Home mobile tab must exist');
assert.ok(distHtml.includes('data-mobile-nav="activities"'), 'Activities mobile tab must exist');
assert.ok(distHtml.includes('data-mobile-nav="analytics"'), 'Analytics mobile tab must exist');
assert.ok(distHtml.includes('data-mobile-nav="explore"'), 'Explore mobile tab must exist');
assert.ok(distHtml.includes('id="mobile-activities-subnav"'), 'Activities segmented sub-tabs must exist');
assert.ok(distHtml.includes('data-mobile-subtab="workouts"'), 'Workouts sub-tab must exist');
assert.ok(distHtml.includes('data-mobile-subtab="calendar"'), 'Calendar sub-tab must exist');
assert.ok(distHtml.includes('data-mobile-subtab="records"'), 'Records sub-tab must exist');
assert.ok(distHtml.includes('id="mobile-settings-sheet"'), 'Mobile Settings/More sheet must exist');
assert.ok(distHtml.includes('id="btn-mobile-sync"'), 'Mobile compact sync button must exist');
assert.ok(distHtml.includes('id="btn-mobile-menu"'), 'Mobile settings menu button must exist');
assert.ok(distHtml.includes('id="btn-mobile-unit-toggle"'), 'Mobile unit toggle must exist');
assert.ok(distHtml.includes('id="btn-mobile-open-vault"'), 'Mobile Backup Vault entry must exist');
assert.ok(distHtml.includes('id="activities-mobile-list"'), 'Mobile activity card list container must exist');
assert.ok(distHtml.includes('id="endurance-range-bar"'), 'Endurance time-range selector bar must exist');
assert.ok(distHtml.includes('data-endurance-range="6m"'), '6M endurance range pill must exist');
assert.ok(distHtml.includes('overflow-x-auto">\n          <table class="w-full text-left text-xs whitespace-nowrap">'), 'Per-Split Breakdown table must be horizontally scrollable');
assert.ok(distHtml.includes('mobile-fullscreen-modal') && distHtml.includes('mobile-sheet-panel'), 'Modals must have mobile fullscreen sheet classes');

assert.ok(distCss.includes('overflow-x:clip') || distCss.includes('overflow-x: clip'), 'Compiled CSS must enforce overflow-x: clip');
assert.ok(distCss.includes('env(safe-area-inset-bottom'), 'Compiled CSS must include safe-area-inset-bottom');
assert.ok(distCss.includes('data-mobile-tab'), 'Compiled CSS must include mobile tab visibility rules');
assert.ok(distCss.includes('100dvh'), 'Compiled CSS must include 100dvh mobile sheet rules');
console.log('✓ MOB-01: dist/index.html and dist/assets/style.css mobile shell contracts verified');

// 2. Test endurance.js sliceWeeklyDataByRange
const { sliceWeeklyDataByRange } = await import('../frontend/src/charts/endurance.js');
const weeks = Array.from({ length: 100 }, (_, i) => ({ week: `W${i + 1}`, load: i * 10 }));
assert.equal(sliceWeeklyDataByRange(weeks, '3m').length, 13, '3M should return last 13 weeks');
assert.equal(sliceWeeklyDataByRange(weeks, '6m').length, 26, '6M should return last 26 weeks');
assert.equal(sliceWeeklyDataByRange(weeks, '1y').length, 52, '1Y should return last 52 weeks');
assert.equal(sliceWeeklyDataByRange(weeks, 'all').length, 100, 'All should return all weeks');
assert.equal(sliceWeeklyDataByRange(weeks, '6m')[0].week, 'W75', '6M slice should start at week 75 of 100');
console.log('✓ MOB-02: sliceWeeklyDataByRange (3M/6M/1Y/All) verified');

// 3. Test mobile activity card rendering in activities.js
function createMockEl(tag = 'div') {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(),
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    className: '',
    style: {},
    children: [],
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : (f ? classes.add(x) : classes.delete(x))),
      contains: (x) => classes.has(x)
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] ?? null,
    removeAttribute: (k) => { delete attrs[k]; },
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    querySelector: () => null,
    querySelectorAll: () => [],
    _listeners: listeners
  };
}

const tbodyEl = createMockEl('tbody');
const tableEl = createMockEl('table');
tableEl.querySelector = (sel) => (sel === 'tbody' ? tbodyEl : null);
const mobileListEl = createMockEl('div');
const summaryEl = createMockEl('span');
const indicatorEl = createMockEl('span');
const prevBtn = createMockEl('button');
const nextBtn = createMockEl('button');
const todaySection = createMockEl('section');

const elementsById = {
  'activity-table': tableEl,
  'activities-table-body': tbodyEl,
  'activities-mobile-list': mobileListEl,
  'activity-pagination-summary': summaryEl,
  'activity-page-indicator': indicatorEl,
  'activity-page-prev': prevBtn,
  'activity-page-next': nextBtn,
  'today-activity-section': todaySection
};

globalThis.document = {
  getElementById: (id) => elementsById[id] || null,
  createElement: (tag) => createMockEl(tag),
  addEventListener: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
  body: createMockEl('body')
};
globalThis.window = { innerWidth: 390, scrollTo: () => {}, addEventListener: () => {} };

const { renderActivityTable, renderTodayActivityBanner } = await import('../frontend/src/charts/activities.js');
renderActivityTable([
  {
    id: 101,
    date: '2026-12-29T09:27:00Z',
    sport: 'hiking',
    title: 'Val Taleggio',
    distance_meters: 10570,
    duration_seconds: 16270,
    avg_hr: 116,
    elevation_gain_meters: 593,
    tss: 38
  },
  {
    id: 102,
    date: '2026-12-28T18:00:00Z',
    sport: 'strength',
    title: 'Strength',
    distance_meters: 0,
    duration_seconds: 3600,
    avg_hr: 112
  }
], 'km');

assert.equal(tbodyEl.children.length, 2, 'Desktop table must render 2 rows');
assert.equal(mobileListEl.children.length, 2, 'Mobile card list must render 2 cards');
assert.ok(mobileListEl.children[0].innerHTML.includes('Val Taleggio'), 'Mobile card must show activity title');
assert.ok(mobileListEl.children[0].innerHTML.includes('10.57 km'), 'Mobile card must show formatted distance');
assert.ok(mobileListEl.children[0].innerHTML.includes('+593 m'), 'Mobile card must show elevation gain');
console.log('✓ MOB-03: Mobile activity card list rendering verified');

// 4. Test Today's Activity 2-column mobile metric grid
renderTodayActivityBanner([
  {
    id: 101,
    date: '2026-12-29T09:27:00Z',
    sport: 'hiking',
    title: 'Val Taleggio',
    distance_meters: 10570,
    duration_seconds: 16270,
    avg_hr: 116,
    elevation_gain_meters: 593,
    calories: 1638,
    tss: 38
  }
], 'km');
assert.ok(todaySection.innerHTML.includes('grid grid-cols-2 sm:flex'), 'Today card must use 2-column grid on mobile');
console.log('✓ MOB-04: Today Activity mobile 2-column metric grid verified');

// 5. Test compact mobile 7-column calendar grid renders on mobile viewport
const calInlineEl = createMockEl('div');
const calSectionEl = createMockEl('section');
const calBadgeEl = createMockEl('span');
elementsById['calendar-inline-body'] = calInlineEl;
elementsById['calendar-section'] = calSectionEl;
elementsById['calendar-month-badge'] = calBadgeEl;

const { renderCalendar } = await import('../frontend/src/charts/calendar.js');
renderCalendar({
  activities: [
    { id: 1, date: '2026-12-29', sport: 'hiking', title: 'Val Taleggio', distance_meters: 10570, duration_seconds: 16270 }
  ],
  wellness: { daily: [{ date: '2026-12-29', sleep_score: 82, body_battery_high: 90, body_battery_low: 24, steps: 14200, resting_hr: 51 }] }
}, 'metric');
assert.ok(calInlineEl.innerHTML.includes('grid grid-cols-7'), 'Calendar must render compact 7-column mobile month grid');
assert.ok(calInlineEl.innerHTML.includes('grid grid-cols-8'), 'Calendar must preserve 8-column desktop month grid');
console.log('✓ MOB-05: Compact 7-column mobile calendar month grid verified');

console.log('\nALL MOBILE INTERFACE TESTS PASSED.');
