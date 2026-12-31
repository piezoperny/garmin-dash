import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createMockDOM() {
  const elements = new Map();
  const makeEl = (tag, id = '') => {
    const attrs = new Map();
    const listeners = {};
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      innerHTML: '',
      style: {},
      children: [],
      parentElement: null,
      classList: {
        _set: new Set(),
        add(...cls) { cls.forEach(c => this._set.add(c)); },
        remove(...cls) { cls.forEach(c => this._set.delete(c)); },
        contains(c) { return this._set.has(c); }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        if (child.id) elements.set(child.id, child);
        return child;
      },
      addEventListener(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      removeEventListener(ev, fn) {
        if (!listeners[ev]) return;
        listeners[ev] = listeners[ev].filter(f => f !== fn);
      },
      click(evt = {}) {
        let stopped = false;
        const e = { ...evt, target: el, stopPropagation() { stopped = true; } };
        (listeners.click || []).forEach(fn => fn(e));
        if (!stopped && typeof el.onclick === 'function') el.onclick(e);
        return stopped;
      },
      closest(sel) {
        if (sel === 'button' && this.tagName === 'BUTTON') return this;
        return null;
      },
      getBoundingClientRect() {
        return { width: 420, height: 260, left: 0, top: 0, right: 420, bottom: 260 };
      }
    };
    if (id) elements.set(id, el);
    return el;
  };

  const makeCanvas = (id) => {
    const c = makeEl('canvas', id);
    c.width = 420;
    c.height = 260;
    const drawOps = [];
    const ctx = {
      font: '10px sans-serif',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textAlign: 'left',
      textBaseline: 'top',
      save() {},
      restore() {},
      scale() {},
      rect() {},
      clip() {},
      clearRect() { drawOps.push({ op: 'clearRect' }); },
      beginPath() {},
      closePath() {},
      moveTo(x, y) { drawOps.push({ op: 'moveTo', x, y }); },
      lineTo(x, y) { drawOps.push({ op: 'lineTo', x, y }); },
      bezierCurveTo(a, b, c1, d, x, y) { drawOps.push({ op: 'bezier', x, y }); },
      arc(x, y, r) { drawOps.push({ op: 'arc', x, y, r }); },
      stroke() { drawOps.push({ op: 'stroke', color: this.strokeStyle }); },
      fill() { drawOps.push({ op: 'fill', color: this.fillStyle }); },
      setLineDash(arr) { drawOps.push({ op: 'setLineDash', arr }); },
      fillText(text, x, y) { drawOps.push({ op: 'fillText', text: String(text), x, y }); },
      measureText(text) { return { width: String(text).length * 6 }; },
      createLinearGradient() { return { addColorStop() {} }; }
    };
    c.getContext = () => ctx;
    c._drawOps = drawOps;
    return c;
  };

  const queryButtons = [];
  const doc = {
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => makeEl(tag),
    querySelectorAll: (sel) => {
      if (sel === '[data-threshold-metric]') return queryButtons.filter(b => b.getAttribute('data-threshold-metric'));
      if (sel === '[data-threshold-range]') return queryButtons.filter(b => b.getAttribute('data-threshold-range'));
      if (sel === '[data-power-curve-window]') return queryButtons.filter(b => b.getAttribute('data-power-curve-window'));
      return [];
    }
  };

  return { doc, elements, makeEl, makeCanvas, queryButtons };
}

async function run() {
  const { doc, elements, makeEl, makeCanvas, queryButtons } = createMockDOM();
  global.document = doc;
  global.window = { devicePixelRatio: 1, innerWidth: 1280, addEventListener() {}, removeEventListener() {} };

  // Build Power Curve DOM
  const cardPC = makeEl('div', 'card-power-curve');
  const pcSub = makeEl('p', 'power-curve-subtitle');
  const pcWrap = makeEl('div', 'pc-wrap');
  const pcCanvas = makeCanvas('power-curve-chart');
  cardPC.appendChild(pcSub);
  cardPC.appendChild(pcWrap);
  pcWrap.appendChild(pcCanvas);

  for (const w of ['30d', '90d', '1y']) {
    const b = makeEl('button', `btn-pc-${w}`);
    b.setAttribute('data-power-curve-window', w);
    queryButtons.push(b);
  }

  // Build Threshold Trends DOM
  const cardTT = makeEl('div', 'card-threshold-trends');
  const ttSub = makeEl('p', 'threshold-trends-subtitle');
  const ttBadge = makeEl('span', 'threshold-trends-badge');
  const ttWrap = makeEl('div', 'tt-wrap');
  const ttCanvas = makeCanvas('threshold-trends-chart');
  cardTT.appendChild(ttSub);
  cardTT.appendChild(ttBadge);
  cardTT.appendChild(ttWrap);
  ttWrap.appendChild(ttCanvas);

  for (const m of ['vo2max', 'ftp', 'lthr']) {
    const b = makeEl('button', `btn-tt-${m}`);
    b.setAttribute('data-threshold-metric', m);
    queryButtons.push(b);
  }
  for (const r of ['90d', '1y', 'all']) {
    const b = makeEl('button', `btn-ttr-${r}`);
    b.setAttribute('data-threshold-range', r);
    queryButtons.push(b);
  }

  const physPath = pathToFileURL(path.join(__dirname, '../frontend/src/charts/physiological.js')).href;
  const phys = await import(physPath);

  assert.strictEqual(typeof phys.renderPowerCurveChart, 'function', 'renderPowerCurveChart must be exported');
  assert.strictEqual(phys.renderPaceZoneChart, undefined, 'renderPaceZoneChart must be removed');

  const rollup = {
    wellness: { current: { weight_kg: 70.0 }, daily: [{ date: '2026-12-20', weight_kg: 70.0 }] },
    physiological: {
      power_curve: {
        durations: [5, 60, 300, 1200, 3600],
        labels: ['5s', '1m', '5m', '20m', '1h'],
        has_data: true,
        windows: {
          all_time: [
            { duration_sec: 5, label: '5s', watts: 900, date: '2026-10-10', activity_title: 'Sprint' },
            { duration_sec: 60, label: '1m', watts: 480, date: '2026-10-10', activity_title: 'Sprint' },
            { duration_sec: 300, label: '5m', watts: 360, date: '2026-11-05', activity_title: 'Climb' },
            { duration_sec: 1200, label: '20m', watts: 300, date: '2026-11-05', activity_title: 'Climb' },
            { duration_sec: 3600, label: '1h', watts: 265, date: '2026-11-05', activity_title: 'Climb' }
          ],
          '90d': [
            { duration_sec: 5, label: '5s', watts: 860, date: '2026-12-10', activity_title: 'Winter Ride' },
            { duration_sec: 60, label: '1m', watts: 460, date: '2026-12-10', activity_title: 'Winter Ride' },
            { duration_sec: 300, label: '5m', watts: 350, date: '2026-12-10', activity_title: 'Winter Ride' },
            { duration_sec: 1200, label: '20m', watts: 295, date: '2026-12-10', activity_title: 'Winter Ride' },
            { duration_sec: 3600, label: '1h', watts: null, date: null, activity_title: null }
          ],
          '30d': [
            { duration_sec: 5, label: '5s', watts: null, date: null, activity_title: null },
            { duration_sec: 60, label: '1m', watts: null, date: null, activity_title: null },
            { duration_sec: 300, label: '5m', watts: null, date: null, activity_title: null },
            { duration_sec: 1200, label: '20m', watts: null, date: null, activity_title: null },
            { duration_sec: 3600, label: '1h', watts: null, date: null, activity_title: null }
          ]
        }
      },
      threshold_trends: [
        { date: '2026-09-01', vo2max: 51.0, vo2max_running: 51.0, vo2max_cycling: 49.0, cycling_ftp: 250, lthr: 164 },
        { date: '2026-11-01', vo2max: 53.5, vo2max_running: 53.5, vo2max_cycling: 51.0, cycling_ftp: 268, lthr: 168 },
        { date: '2026-12-20', vo2max: 55.0, vo2max_running: 55.0, vo2max_cycling: 53.2, cycling_ftp: 282, lthr: 171 }
      ]
    }
  };

  // 1. Power Curve renders with All-Time + 90d dashed overlay on log X-axis
  phys.renderPowerCurveChart(rollup, '90d');
  assert.ok(pcSub.textContent.includes('All-Time vs Last 90d'), `Unexpected subtitle: ${pcSub.textContent}`);
  const dashedOps = pcCanvas._drawOps.filter(o => o.op === 'setLineDash' && o.arr.length > 0);
  assert.ok(dashedOps.length > 0, 'Recent window overlay should use dashed stroke');

  // Verify logarithmic X spacing: gap(5s->60s) is log10(12)=1.08, gap(60s->300s) is log10(5)=0.70
  const arcs = pcCanvas._drawOps.filter(o => o.op === 'arc').slice(0, 5);
  assert.strictEqual(arcs.length, 5, 'Should draw 5 all-time points');
  const d01 = arcs[1].x - arcs[0].x;
  const d12 = arcs[2].x - arcs[1].x;
  assert.ok(d01 > d12, `Log axis expected 5s->1m (${d01}) > 1m->5m (${d12})`);

  // 2. Empty recent window (30d) hides overlay gracefully and notes it in subtitle
  phys.renderPowerCurveChart(rollup, '30d');
  assert.ok(pcSub.textContent.includes('no power rides in last 30d'), `Expected graceful empty window note, got: ${pcSub.textContent}`);

  // 3. Threshold Trends: VO2max tab shows delta badge and separate Run/Cycle lines
  phys.renderThresholdTrendsChart(rollup, null, { metric: 'vo2max', range: 'all' });
  assert.ok(ttBadge.textContent.includes('55.0 ml/kg (+4.0)'), `Unexpected VO2 badge: ${ttBadge.textContent}`);

  // 4. Switching to FTP pill stops propagation and updates badge
  const ftpBtn = elements.get('btn-tt-ftp');
  const stopped = ftpBtn.click();
  assert.strictEqual(stopped, true, 'Clicking metric pill must stopPropagation so modal does not open');
  assert.ok(ttBadge.textContent.includes('282 W (+32)'), `Unexpected FTP badge: ${ttBadge.textContent}`);

  // 5. Switching to LTHR pill updates badge
  const lthrBtn = elements.get('btn-tt-lthr');
  lthrBtn.click();
  assert.ok(ttBadge.textContent.includes('171 bpm (+7)'), `Unexpected LTHR badge: ${ttBadge.textContent}`);

  console.log('PASS: Power Curve & Threshold Performance Trends frontend tests succeeded!');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
