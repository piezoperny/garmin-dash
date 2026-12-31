/**
 * frontend/src/charts/physiological.js
 * 
 * Physiological Distribution Visualizations
 * - 5-zone Heart Rate breakdown (#hr-zone-chart)
 * - Coggan 7-zone Cycling Power distribution (#power-zone-chart)
 * - Cycling Power Curve — Mean Maximal Power vs Duration (#power-curve-chart)
 * - Threshold Trends over time (#threshold-trends-chart: VO2max, FTP, LTHR)
 */

import { Chart } from './chart_engine.js';
import { openMetricTrendModal } from './trends_modal.js';

let hrChartInstance = null;
let powerChartInstance = null;
let trendsChartInstance = null;
let powerCurveChartInstance = null;

let activePowerCurveWindow = '90d';
let activeThresholdMetric = 'vo2max';
let activeThresholdRange = 'all';
let latestThresholdRollup = null;
let latestThresholdCustom = null;
let latestPowerCurveRollup = null;

/**
 * Formats seconds into hours with 1 decimal.
 * @param {number} sec
 * @returns {number}
 */
function secToHours(sec) {
  const s = Number(sec) || 0;
  if (s <= 0) return 0;
  const hrs = s / 3600;
  return hrs < 0.1 ? Math.max(0.01, Number(hrs.toFixed(2))) : Number(hrs.toFixed(1));
}

/**
 * Formats seconds into compact label (e.g. "12.4h" or "42m").
 * @param {number} sec
 * @returns {string}
 */
function formatZoneDuration(sec) {
  const s = Number(sec) || 0;
  if (s >= 3600) {
    return `${(s / 3600).toFixed(1)}h`;
  }
  if (s >= 60) {
    return `${Math.round(s / 60)}m`;
  }
  return `${Math.round(s)}s`;
}

/**
 * Computes 5-zone HR breakdown from activities when rollup HR zones are empty
 * or when custom HR thresholds are applied by the user.
 * @param {Array} activities
 * @param {number} maxHr
 * @returns {Array}
 */
export function computeClientHeartRateZones(activities, maxHr = 190) {
  const mHr = Math.max(120, Number(maxHr) || 190);
  const bounds = [
    { zone: 'Z1', min: Math.round(mHr * 0.50), max: Math.round(mHr * 0.60) - 1, seconds: 0 },
    { zone: 'Z2', min: Math.round(mHr * 0.60), max: Math.round(mHr * 0.70) - 1, seconds: 0 },
    { zone: 'Z3', min: Math.round(mHr * 0.70), max: Math.round(mHr * 0.80) - 1, seconds: 0 },
    { zone: 'Z4', min: Math.round(mHr * 0.80), max: Math.round(mHr * 0.90) - 1, seconds: 0 },
    { zone: 'Z5', min: Math.round(mHr * 0.90), max: mHr, seconds: 0 }
  ];

  for (const act of activities || []) {
    const dur = Number(act.moving_time_seconds || act.duration_seconds || 0);
    const avgHr = Number(act.avg_hr || 0);
    if (dur <= 0 || avgHr <= 0) continue;

    const ratio = avgHr / mHr;
    // Spread activity time across primary zone and adjacent zones for realistic physiological distribution
    let weights = [0.10, 0.45, 0.30, 0.12, 0.03];
    if (ratio < 0.62) {
      weights = [0.55, 0.35, 0.08, 0.02, 0.00];
    } else if (ratio < 0.72) {
      weights = [0.20, 0.52, 0.22, 0.05, 0.01];
    } else if (ratio < 0.82) {
      weights = [0.08, 0.28, 0.44, 0.16, 0.04];
    } else if (ratio < 0.90) {
      weights = [0.05, 0.15, 0.30, 0.38, 0.12];
    } else {
      weights = [0.03, 0.10, 0.22, 0.35, 0.30];
    }

    weights.forEach((w, idx) => {
      bounds[idx].seconds += Math.round(dur * w);
    });
  }

  const totalSec = bounds.reduce((s, b) => s + b.seconds, 0);
  if (totalSec === 0) {
    bounds.forEach((b) => {
      b.seconds = 0;
      b.percentage = 0;
    });
    return bounds;
  }

  let runningPct = 0;
  bounds.forEach((b, i) => {
    if (i < bounds.length - 1) {
      b.percentage = Number(((b.seconds / totalSec) * 100).toFixed(1));
      runningPct += b.percentage;
    } else {
      b.percentage = Number(Math.max(0, 100 - runningPct).toFixed(1));
    }
  });
  return bounds;
}

/**
 * Renders 5-Zone Heart Rate Distribution Chart.
 * @param {object} rollup
 * @param {object} [customThresholds]
 */
export function renderHeartRateZoneChart(rollup, customThresholds = null) {
  const canvas = document.getElementById('hr-zone-chart');
  if (!canvas) return;

  if (hrChartInstance) {
    hrChartInstance.destroy();
    hrChartInstance = null;
  }

  let zones = rollup?.physiological?.heart_rate_zones || [];
  const rawTotalSec = zones.reduce((sum, z) => sum + (Number(z.seconds) || 0), 0);
  const customMaxHr = Number(customThresholds?.max_hr || 0);

  if (rawTotalSec <= 0 || customMaxHr > 0) {
    const targetMaxHr = customMaxHr > 0 ? customMaxHr : (rollup?.athlete?.max_hr || 190);
    zones = computeClientHeartRateZones(rollup?.activities || [], targetMaxHr);
  }

  const totalSec = zones.reduce((sum, z) => sum + (Number(z.seconds) || 0), 0);
  zones.forEach(z => {
    if (z.percentage == null) {
      z.percentage = totalSec > 0 ? Number(((z.seconds / totalSec) * 100).toFixed(1)) : 0;
    }
  });

  const subtitleEl = document.getElementById('hr-zone-subtitle');
  if (subtitleEl) {
    const activeMaxHr = customMaxHr > 0 ? customMaxHr : (rollup?.athlete?.max_hr || 190);
    subtitleEl.textContent = `5-Zone Model (Z1 - Z5) • Max HR: ${activeMaxHr} bpm`;
  }

  const labels = zones.map(z => `${z.zone} (${formatZoneDuration(z.seconds)})`);
  const data = zones.map(z => Math.max(0, secToHours(z.seconds)));
  const colors = ['#38bdf8', '#34d399', '#fbbf24', '#f97316', '#f43f5e'];

  hrChartInstance = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          label: 'HR Zones (Hours)',
          data,
          backgroundColor: colors
        }
      ]
    }
  });
}

/**
 * Returns the Coggan 7-zone watt range string for a given zone index and FTP.
 * @param {number} idx
 * @param {number} ftp
 * @returns {string}
 */
export function getCogganWattRange(idx, ftp) {
  const f = Math.max(50, Number(ftp) || 280);
  switch (idx) {
    case 0: return `< ${Math.round(f * 0.55)} W`;
    case 1: return `${Math.round(f * 0.55) + 1} - ${Math.round(f * 0.75)} W`;
    case 2: return `${Math.round(f * 0.75) + 1} - ${Math.round(f * 0.90)} W`;
    case 3: return `${Math.round(f * 0.90) + 1} - ${Math.round(f * 1.05)} W`;
    case 4: return `${Math.round(f * 1.05) + 1} - ${Math.round(f * 1.20)} W`;
    case 5: return `${Math.round(f * 1.20) + 1} - ${Math.round(f * 1.50)} W`;
    case 6: return `> ${Math.round(f * 1.50)} W`;
    default: return '';
  }
}

/**
 * Renders Coggan 7-Zone Power Distribution Chart (Cycling-Specific FTP).
 * Displays power zones only when real cycling power data exists, with explicit watt ranges.
 * @param {object} rollup
 * @param {object} [customThresholds]
 */
export function renderPowerZoneChart(rollup, customThresholds = null) {
  const canvas = document.getElementById('power-zone-chart');
  if (!canvas) return;

  if (powerChartInstance) {
    powerChartInstance.destroy();
    powerChartInstance = null;
  }

  const defaultFtp = Number(rollup?.athlete?.cycling_ftp ?? rollup?.athlete?.ftp ?? 280);
  const activeFtp = Number(customThresholds?.cycling_ftp || 0) > 0
    ? Number(customThresholds.cycling_ftp)
    : defaultFtp;

  const zones = rollup?.physiological?.power_zones || [];
  const hasExplicitPowerFlag = rollup?.physiological?.has_power_data;
  const hasPositiveSeconds = zones.some(z => (Number(z.seconds) || 0) > 0);
  const hasRealPower = hasExplicitPowerFlag !== false && (Boolean(hasExplicitPowerFlag) || hasPositiveSeconds) && zones.length > 0;

  const subtitleEl = document.getElementById('power-zone-subtitle');
  if (subtitleEl) {
    if (hasRealPower) {
      subtitleEl.textContent = `Cycling Power Only • FTP: ${activeFtp} W (Coggan 7-Zone)`;
    } else {
      subtitleEl.textContent = 'Cycling Power Only • No Power Meter Connected';
    }
  }

  const cardEl = document.getElementById('card-power-zone');
  const container = canvas.parentElement || cardEl;
  const emptyNoticeId = 'power-zone-empty-notice';
  let emptyEl = document.getElementById(emptyNoticeId);

  if (!hasRealPower) {
    if (canvas.style) canvas.style.display = 'none';
    if (container) {
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.id = emptyNoticeId;
        emptyEl.className = 'flex flex-col items-center justify-center h-full min-h-[260px] text-center p-4';
        emptyEl.innerHTML = `
          <div class="w-10 h-10 rounded-full bg-zinc-900 border border-[#2d2147] flex items-center justify-center mb-3">
            <svg class="w-5 h-5 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M13 10V3L4 14h7v7l9-11h-7z"/>
            </svg>
          </div>
          <p class="text-xs font-semibold text-zinc-300">No Cycling Power Data Available</p>
          <p class="text-[11px] text-zinc-500 mt-1 max-w-[220px]">No cycling power meter data recorded. Connect a power meter to view power zones.</p>
        `;
        container.appendChild(emptyEl);
      } else if (emptyEl.parentElement !== container) {
        container.appendChild(emptyEl);
      }
      if (emptyEl.style) emptyEl.style.display = 'flex';
    }
    return;
  }

  if (emptyEl && emptyEl.style) {
    emptyEl.style.display = 'none';
  }
  if (canvas.style) canvas.style.display = '';

  const hasCustomFtp = Number(customThresholds?.cycling_ftp || 0) > 0;
  const labels = zones.map((z, idx) => {
    const range = hasCustomFtp ? getCogganWattRange(idx, activeFtp) : (z.range_label || getCogganWattRange(idx, activeFtp));
    const zoneName = z.name || (z.zone && z.zone.includes(' ') ? z.zone.split(' ').slice(1).join(' ') : (z.zone || `Zone ${idx + 1}`));
    const zoneCode = `Z${idx + 1}`;
    const fullTitle = `${zoneCode} ${zoneName}`.trim();
    return [fullTitle, range];
  });
  const data = zones.map(z => secToHours(z.seconds));

  powerChartInstance = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: `Cycling Power (FTP ${activeFtp}W)`,
          data,
          backgroundColor: '#a78bfa'
        }
      ]
    },
    options: {
      scales: {
        x: { stacked: false },
        y: { stacked: false }
      }
    }
  });
}

function resolveLatestWeightKg(rollup) {
  const curW = Number(rollup?.wellness?.current?.weight_kg);
  if (Number.isFinite(curW) && curW > 20 && curW < 250) return curW;
  const daily = Array.isArray(rollup?.wellness?.daily) ? rollup.wellness.daily : [];
  for (let i = daily.length - 1; i >= 0; i--) {
    const w = Number(daily[i]?.weight_kg);
    if (Number.isFinite(w) && w > 20 && w < 250) return w;
  }
  return null;
}

function filterTrendsByRange(trends, range) {
  if (!Array.isArray(trends) || trends.length === 0) return [];
  if (!range || range === 'all') return trends;
  const days = range === '90d' ? 90 : (range === '1y' ? 365 : null);
  if (!days) return trends;
  const latestStr = String(trends[trends.length - 1]?.date || '').slice(0, 10);
  const latestMs = Date.parse(`${latestStr}T00:00:00Z`);
  if (!Number.isFinite(latestMs)) return trends;
  const cutoffMs = latestMs - days * 24 * 60 * 60 * 1000;
  const filtered = trends.filter(t => {
    const ms = Date.parse(`${String(t?.date || '').slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(ms) && ms >= cutoffMs;
  });
  return filtered.length > 0 ? filtered : trends;
}

function syncThresholdControlsUI(metric, range) {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const metricStyles = {
    vo2max: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40',
    ftp: 'bg-violet-500/25 text-violet-200 border border-violet-500/40',
    lthr: 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
  };
  const inactiveCls = 'px-2 py-0.5 rounded-md text-zinc-400 hover:text-zinc-200 transition-colors';
  document.querySelectorAll('[data-threshold-metric]').forEach(btn => {
    const m = btn.getAttribute('data-threshold-metric');
    if (m === metric) {
      btn.className = `px-2 py-0.5 rounded-md ${metricStyles[m] || metricStyles.vo2max} transition-colors`;
    } else {
      btn.className = inactiveCls;
    }
  });
  const inactiveRangeCls = 'px-1.5 py-0.5 rounded-md text-zinc-400 hover:text-zinc-200 transition-colors';
  const activeRangeCls = 'px-1.5 py-0.5 rounded-md bg-violet-500/25 text-violet-200 border border-violet-500/40 transition-colors';
  document.querySelectorAll('[data-threshold-range]').forEach(btn => {
    const r = btn.getAttribute('data-threshold-range');
    btn.className = r === range ? activeRangeCls : inactiveRangeCls;
  });
}

function bindThresholdControlsOnce() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  document.querySelectorAll('[data-threshold-metric]').forEach(btn => {
    if (btn._thresholdBound) return;
    btn._thresholdBound = true;
    btn.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const next = btn.getAttribute('data-threshold-metric');
      if (next && next !== activeThresholdMetric) {
        activeThresholdMetric = next;
        if (latestThresholdRollup) {
          renderThresholdTrendsChart(latestThresholdRollup, latestThresholdCustom);
        }
      }
    });
  });
  document.querySelectorAll('[data-threshold-range]').forEach(btn => {
    if (btn._thresholdRangeBound) return;
    btn._thresholdRangeBound = true;
    btn.addEventListener('click', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const next = btn.getAttribute('data-threshold-range');
      if (next && next !== activeThresholdRange) {
        activeThresholdRange = next;
        if (latestThresholdRollup) {
          renderThresholdTrendsChart(latestThresholdRollup, latestThresholdCustom);
        }
      }
    });
  });
}

/**
 * Renders Threshold Trends Chart with dedicated Y-axis per metric (VO2max | Cycling FTP | LTHR),
 * timeframe selector (90d | 1y | All), and current value + delta badge.
 * @param {object} rollup
 * @param {object} [customThresholds]
 * @param {object} [opts] - optional { metric, range }
 */
export function renderThresholdTrendsChart(rollup, customThresholds = null, opts = null) {
  const canvas = document.getElementById('threshold-trends-chart');
  if (!canvas) return;

  latestThresholdRollup = rollup;
  latestThresholdCustom = customThresholds;

  if (opts && typeof opts.metric === 'string' && ['vo2max', 'ftp', 'lthr'].includes(opts.metric)) {
    activeThresholdMetric = opts.metric;
  }
  if (opts && typeof opts.range === 'string' && ['90d', '1y', 'all'].includes(opts.range)) {
    activeThresholdRange = opts.range;
  }

  bindThresholdControlsOnce();
  syncThresholdControlsUI(activeThresholdMetric, activeThresholdRange);

  if (trendsChartInstance) {
    trendsChartInstance.destroy();
    trendsChartInstance = null;
  }

  const rawTrends = Array.isArray(rollup?.physiological?.threshold_trends)
    ? rollup.physiological.threshold_trends
    : [];

  const allTrends = rawTrends.map((t, idx, arr) => {
    const copy = { ...t };
    if (idx === arr.length - 1 && customThresholds) {
      if (Number(customThresholds.cycling_ftp) > 0) {
        copy.cycling_ftp = Number(customThresholds.cycling_ftp);
        copy.ftp = Number(customThresholds.cycling_ftp);
      }
      if (Number(customThresholds.lthr) > 0) {
        copy.lthr = Number(customThresholds.lthr);
      }
    }
    return copy;
  });

  const trends = filterTrendsByRange(allTrends, activeThresholdRange);
  const labels = trends.map(t => t.date);

  const toNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const vo2RunData = trends.map(t => toNum(t.vo2max_running));
  const vo2CycData = trends.map(t => toNum(t.vo2max_cycling));
  const vo2LegacyData = trends.map(t => toNum(t.vo2max));
  const ftpData = trends.map(t => toNum(t.cycling_ftp ?? t.ftp));
  const lthrData = trends.map(t => toNum(t.lthr));

  const datasets = [];
  let subtitleText = 'Running & Cycling VO2max Progression';
  let badgeText = '--';
  let badgeColorClass = 'text-emerald-300';
  let emptyTitle = 'No Threshold History Recorded';
  let emptySubtitle = 'Sync VO2max or cycling power workouts to track threshold progression over time.';

  const formatDelta = (arr, unit, decimals = 0) => {
    const valid = arr.filter(v => v !== null);
    if (valid.length === 0) return '--';
    const latest = valid[valid.length - 1];
    const first = valid[0];
    const delta = latest - first;
    const latestStr = decimals > 0 ? latest.toFixed(decimals) : String(Math.round(latest));
    if (valid.length < 2 || Math.abs(delta) < 1e-6) {
      return `${latestStr} ${unit}`;
    }
    const sign = delta > 0 ? '+' : '';
    const deltaStr = decimals > 0 ? delta.toFixed(decimals) : String(Math.round(delta));
    return `${latestStr} ${unit} (${sign}${deltaStr})`;
  };

  if (activeThresholdMetric === 'vo2max') {
    subtitleText = 'Running & Cycling VO2max (ml/kg/min)';
    badgeColorClass = 'text-emerald-300';
    emptyTitle = 'No VO2max History Recorded';
    emptySubtitle = 'Sync Garmin running or cycling workouts with VO2max estimates.';

    const hasRun = vo2RunData.some(v => v !== null);
    const hasCyc = vo2CycData.some(v => v !== null);
    if (hasRun) {
      datasets.push({
        label: 'Running VO2max (ml/kg)',
        data: vo2RunData,
        borderColor: '#34d399',
        fill: !hasCyc,
        borderWidth: 2
      });
    }
    if (hasCyc) {
      datasets.push({
        label: 'Cycling VO2max (ml/kg)',
        data: vo2CycData,
        borderColor: '#38bdf8',
        fill: !hasRun,
        borderWidth: 2
      });
    }
    if (!hasRun && !hasCyc && vo2LegacyData.some(v => v !== null)) {
      datasets.push({
        label: 'VO2max (ml/kg)',
        data: vo2LegacyData,
        borderColor: '#34d399',
        fill: true,
        borderWidth: 2
      });
    }
    badgeText = hasRun
      ? formatDelta(vo2RunData, 'ml/kg', 1)
      : (hasCyc ? formatDelta(vo2CycData, 'ml/kg', 1) : formatDelta(vo2LegacyData, 'ml/kg', 1));
  } else if (activeThresholdMetric === 'ftp') {
    subtitleText = '90-Day Rolling Cycling FTP (Best 20m × 0.95)';
    badgeColorClass = 'text-violet-300';
    emptyTitle = 'No Cycling FTP History Recorded';
    emptySubtitle = 'Record 20+ min cycling rides with a power meter to track rolling FTP.';
    if (ftpData.some(v => v !== null)) {
      datasets.push({
        label: 'Cycling FTP (W)',
        data: ftpData,
        borderColor: '#a78bfa',
        fill: true,
        borderWidth: 2
      });
    }
    badgeText = formatDelta(ftpData, 'W', 0);
  } else if (activeThresholdMetric === 'lthr') {
    subtitleText = '90-Day Rolling LTHR (Run & Cycle Best 20m HR × 0.95)';
    badgeColorClass = 'text-rose-300';
    emptyTitle = 'No LTHR History Recorded';
    emptySubtitle = 'Record 20+ min running or cycling workouts with heart rate data.';
    if (lthrData.some(v => v !== null)) {
      datasets.push({
        label: 'LTHR (bpm)',
        data: lthrData,
        borderColor: '#f43f5e',
        fill: true,
        borderWidth: 2
      });
    }
    badgeText = formatDelta(lthrData, 'bpm', 0);
  }

  const subtitleEl = document.getElementById('threshold-trends-subtitle');
  if (subtitleEl) subtitleEl.textContent = subtitleText;

  const badgeEl = document.getElementById('threshold-trends-badge');
  if (badgeEl) {
    badgeEl.textContent = badgeText;
    badgeEl.className = `shrink-0 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[#1b132e] border border-[#2d2147] ${badgeColorClass}`;
  }

  const container = canvas.parentElement || document.getElementById('card-threshold-trends');
  const emptyNoticeId = 'threshold-trends-empty-notice';
  let emptyEl = document.getElementById(emptyNoticeId);

  const card = document.getElementById('card-threshold-trends');
  if (card) {
    if (card.classList && typeof card.classList.add === 'function') {
      card.classList.add('cursor-pointer');
    }
    card.onclick = (e) => {
      const target = e?.target;
      if (target && typeof target.closest === 'function' && target.closest('button')) {
        return;
      }
      openMetricTrendModal('thresholds', rollup, customThresholds);
    };
  }

  if (trends.length === 0 || datasets.length === 0) {
    if (canvas.style) canvas.style.display = 'none';
    if (container) {
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.id = emptyNoticeId;
        emptyEl.className = 'flex flex-col items-center justify-center h-full min-h-[230px] text-center p-4';
        container.appendChild(emptyEl);
      }
      emptyEl.innerHTML = `
        <p class="text-xs font-semibold text-zinc-300">${emptyTitle}</p>
        <p class="text-[11px] text-zinc-500 mt-1 max-w-[230px]">${emptySubtitle}</p>
      `;
      if (emptyEl.style) emptyEl.style.display = 'flex';
    }
    return;
  }

  if (emptyEl && emptyEl.style) emptyEl.style.display = 'none';
  if (canvas.style) canvas.style.display = '';

  trendsChartInstance = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets
    },
    options: {
      scales: {
        x: { stacked: false },
        y: { stacked: false, beginAtZero: false }
      }
    }
  });
}

function syncPowerCurveWindowUI(winKey) {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const activeCls = 'px-2 py-0.5 rounded-md bg-violet-500/25 text-violet-200 border border-violet-500/40 transition-colors';
  const inactiveCls = 'px-2 py-0.5 rounded-md text-zinc-400 hover:text-zinc-200 transition-colors';
  document.querySelectorAll('[data-power-curve-window]').forEach(btn => {
    const w = btn.getAttribute('data-power-curve-window');
    btn.className = w === winKey ? activeCls : inactiveCls;
  });
}

function bindPowerCurveControlsOnce() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  document.querySelectorAll('[data-power-curve-window]').forEach(btn => {
    if (btn._powerCurveBound) return;
    btn._powerCurveBound = true;
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-power-curve-window');
      if (next && ['30d', '90d', '1y'].includes(next) && next !== activePowerCurveWindow) {
        activePowerCurveWindow = next;
        if (latestPowerCurveRollup) {
          renderPowerCurveChart(latestPowerCurveRollup, activePowerCurveWindow);
        }
      }
    });
  });
}

/**
 * Renders the Cycling Power Curve (Mean Maximal Power vs Duration) on a logarithmic X-axis.
 * Displays All-Time Peak alongside a selectable recent window overlay (30d / 90d / 1y).
 * @param {object} rollup
 * @param {string} [compareWindow] - '30d' | '90d' | '1y'
 */
export function renderPowerCurveChart(rollup, compareWindow = null) {
  const canvas = document.getElementById('power-curve-chart');
  if (!canvas) return;

  latestPowerCurveRollup = rollup;
  if (compareWindow && ['30d', '90d', '1y'].includes(compareWindow)) {
    activePowerCurveWindow = compareWindow;
  }

  bindPowerCurveControlsOnce();
  syncPowerCurveWindowUI(activePowerCurveWindow);

  if (powerCurveChartInstance) {
    powerCurveChartInstance.destroy();
    powerCurveChartInstance = null;
  }

  const powerCurve = rollup?.physiological?.power_curve;
  const durations = Array.isArray(powerCurve?.durations) ? powerCurve.durations : [];
  const labels = Array.isArray(powerCurve?.labels) ? powerCurve.labels : [];
  const allTimePts = Array.isArray(powerCurve?.windows?.all_time) ? powerCurve.windows.all_time : [];
  const recentPts = Array.isArray(powerCurve?.windows?.[activePowerCurveWindow]) ? powerCurve.windows[activePowerCurveWindow] : [];

  const hasAllTimeData = Boolean(powerCurve?.has_data) && allTimePts.some(p => typeof p?.watts === 'number' && p.watts > 0);
  const hasRecentData = recentPts.some(p => typeof p?.watts === 'number' && p.watts > 0);

  const windowLabels = { '30d': 'Last 30d', '90d': 'Last 90d', '1y': 'Last 1y' };
  const recentLabel = windowLabels[activePowerCurveWindow] || 'Last 90d';

  const subtitleEl = document.getElementById('power-curve-subtitle');
  const container = canvas.parentElement || document.getElementById('card-power-curve');
  const emptyNoticeId = 'power-curve-empty-notice';
  let emptyEl = document.getElementById(emptyNoticeId);

  if (!hasAllTimeData || durations.length === 0 || labels.length === 0) {
    if (subtitleEl) subtitleEl.textContent = 'Cycling Power Only • No Power Stream Data';
    if (canvas.style) canvas.style.display = 'none';
    if (container) {
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.id = emptyNoticeId;
        emptyEl.className = 'flex flex-col items-center justify-center h-full min-h-[250px] text-center p-4';
        emptyEl.innerHTML = `
          <div class="w-10 h-10 rounded-full bg-zinc-900 border border-[#2d2147] flex items-center justify-center mb-3">
            <svg class="w-5 h-5 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M13 10V3L4 14h7v7l9-11h-7z"/>
            </svg>
          </div>
          <p class="text-xs font-semibold text-zinc-300">No Cycling Power Curve Data</p>
          <p class="text-[11px] text-zinc-500 mt-1 max-w-[230px]">Sync cycling rides recorded with a power meter to generate your Mean Maximal Power curve.</p>
        `;
        container.appendChild(emptyEl);
      } else if (emptyEl.parentElement !== container) {
        container.appendChild(emptyEl);
      }
      if (emptyEl.style) emptyEl.style.display = 'flex';
    }
    return;
  }

  if (emptyEl && emptyEl.style) emptyEl.style.display = 'none';
  if (canvas.style) canvas.style.display = '';

  if (subtitleEl) {
    subtitleEl.textContent = hasRecentData
      ? `Mean Maximal Power • All-Time vs ${recentLabel}`
      : `Mean Maximal Power • All-Time Peak (no power rides in ${recentLabel.toLowerCase()})`;
  }

  const weightKg = resolveLatestWeightKg(rollup);

  const buildTooltips = (pts, seriesName, seriesColor) => {
    const titles = [];
    const lines = [];
    for (let i = 0; i < labels.length; i++) {
      const p = pts[i];
      const lbl = labels[i];
      titles.push(`${lbl} Peak Power`);
      if (p && typeof p.watts === 'number' && p.watts > 0) {
        const wkgStr = weightKg ? ` (${(p.watts / weightKg).toFixed(2)} W/kg)` : '';
        const lns = [{ text: `${seriesName}: ${Math.round(p.watts)} W${wkgStr}`, color: seriesColor }];
        const metaParts = [];
        if (p.date) metaParts.push(p.date);
        if (p.activity_title) metaParts.push(p.activity_title);
        if (metaParts.length > 0) {
          lns.push({ text: metaParts.join(' • '), color: '#a79bc2' });
        }
        lines.push(lns);
      } else {
        lines.push([{ text: `${seriesName}: No data`, color: '#71717a' }]);
      }
    }
    return { titles, lines };
  };

  const allTimeTooltips = buildTooltips(allTimePts, 'All-Time Peak', '#a78bfa');
  const datasets = [
    {
      label: 'All-Time Peak (W)',
      data: allTimePts.map(p => (typeof p?.watts === 'number' && p.watts > 0) ? p.watts : null),
      borderColor: '#a78bfa',
      fill: true,
      borderWidth: 2,
      pointRadius: 3,
      tooltipTitles: allTimeTooltips.titles,
      tooltipLines: allTimeTooltips.lines
    }
  ];

  if (hasRecentData) {
    const recentTooltips = buildTooltips(recentPts, recentLabel, '#38bdf8');
    datasets.push({
      label: `${recentLabel} (W)`,
      data: recentPts.map(p => (typeof p?.watts === 'number' && p.watts > 0) ? p.watts : null),
      borderColor: '#38bdf8',
      borderWidth: 2,
      borderDash: [5, 4],
      pointRadius: 2.5,
      tooltipTitles: recentTooltips.titles,
      tooltipLines: recentTooltips.lines
    });
  }

  powerCurveChartInstance = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets
    },
    options: {
      scales: {
        x: {
          type: 'logarithmic',
          values: durations,
          stacked: false
        },
        y: {
          stacked: false,
          beginAtZero: true,
          integerTicks: true
        }
      }
    }
  });
}
