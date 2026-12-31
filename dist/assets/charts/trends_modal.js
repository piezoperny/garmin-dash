/**
 * frontend/src/charts/trends_modal.js
 * 
 * Milestone 4: Singular Metric Trend Modals across Time Periods (Garmin Connect Style)
 * 
 * Features:
 * - Clickable metric cards (Sleep, HRV, Resting HR, Steps, Body Battery, Stress, Intensity Minutes, Calories, Thresholds)
 * - Obsidian Dark / Zinc theme (#0b0714, #130d21, #2d2147, #1b132e, tabular-nums)
 * - Time range selection: 1D, 7D, 1M, 1Y, and Custom date range
 * - Chronological navigation (◀ / ▶) with automatic boundary clamping
 * - High-DPI Canvas 2D trend charts with goal lines, baseline bands, and stacked stages
 * - 4 KPI stat cards in modal header
 * - Detailed chronological telemetry breakdown table
 * - Fullscreen expand/collapse and accessible modal dismissal (Close button, backdrop click, Escape key)
 */

import { Chart } from './chart_engine.js';

// Module state
const state = {
  activeMetric: 'sleep',
  activeRange: '7d',
  anchorDate: null, // Date object (end of window)
  customStartDate: null, // 'YYYY-MM-DD'
  customEndDate: null,   // 'YYYY-MM-DD'
  isExpanded: false,
  chartInstance: null,
  activeRollup: null,
  customThresholds: null
};

// Metric Configurations & Metadata
export const METRIC_CONFIGS = {
  sleep: {
    id: 'sleep',
    title: 'Sleep Duration & Stages',
    subtitle: 'Daily hypnogram stages, sleep score & duration trends',
    unit: 'hours',
    badge: 'OPTIMAL',
    badgeColor: 'text-indigo-400 border-indigo-500/30 bg-indigo-500/10',
    icon: `<svg class="w-5 h-5 text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/></svg>`
  },
  hrv: {
    id: 'hrv',
    title: 'HRV Status',
    subtitle: 'Nightly HRV root-mean-square (ms) with 7-day rolling average & baseline',
    unit: 'ms',
    badge: 'BALANCED',
    badgeColor: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
    icon: `<svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>`
  },
  resting_hr: {
    id: 'resting_hr',
    title: 'Resting Heart Rate',
    subtitle: 'Daily minimum heart rate & 7-day baseline trends',
    unit: 'bpm',
    badge: 'GOOD',
    badgeColor: 'text-rose-400 border-rose-500/30 bg-rose-500/10',
    icon: `<svg class="w-5 h-5 text-rose-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>`
  },
  steps: {
    id: 'steps',
    title: 'Daily Steps',
    subtitle: 'Step counts vs 10,000-step daily goal',
    unit: 'steps',
    badge: 'ON TRACK',
    badgeColor: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
    icon: `<svg class="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 14l-7 7m0 0l-7-7m7 7V3"/></svg>`
  },
  body_battery: {
    id: 'body_battery',
    title: 'Body Battery',
    subtitle: 'Energy charged during sleep vs drained during daytime activities',
    unit: 'pts',
    badge: 'CHARGED',
    badgeColor: 'text-cyan-400 border-cyan-500/30 bg-cyan-500/10',
    icon: `<svg class="w-5 h-5 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>`
  },
  stress: {
    id: 'stress',
    title: 'Stress Level',
    subtitle: 'All-day autonomic nervous balance across Rest, Low, Med, High zones',
    unit: 'pts',
    badge: 'REST',
    badgeColor: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
    icon: `<svg class="w-5 h-5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>`
  },
  intensity_minutes: {
    id: 'intensity_minutes',
    title: 'Active Intensity Minutes',
    subtitle: 'Moderate and vigorous aerobic minutes vs 150m weekly WHO goal',
    unit: 'min',
    badge: 'GOAL MET',
    badgeColor: 'text-sky-400 border-sky-500/30 bg-sky-500/10',
    icon: `<svg class="w-5 h-5 text-sky-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>`
  },
  calories: {
    id: 'calories',
    title: 'Daily Calories',
    subtitle: 'Active calorie expenditure stacked on Basal Metabolic Rate (BMR)',
    unit: 'kcal',
    badge: 'NORMAL',
    badgeColor: 'text-orange-400 border-orange-500/30 bg-orange-500/10',
    icon: `<svg class="w-5 h-5 text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z"/></svg>`
  },
  thresholds: {
    id: 'thresholds',
    title: 'Threshold Performance Trends',
    subtitle: 'Aerobic VO2max, Cycling FTP (Watts) & Lactate Threshold HR (bpm)',
    unit: 'mixed',
    badge: 'PROGRESSING',
    badgeColor: 'text-purple-400 border-purple-500/30 bg-purple-500/10',
    icon: `<svg class="w-5 h-5 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg>`
  },
  training_readiness: {
    id: 'training_readiness',
    title: 'Training Readiness',
    subtitle: 'Composite readiness score (0–100) from sleep, HRV, recovery & acute load',
    unit: 'pts',
    badge: 'READY',
    badgeColor: 'text-cyan-400 border-cyan-500/30 bg-cyan-500/10',
    icon: `<svg class="w-5 h-5 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>`
  },
  vo2max: {
    id: 'vo2max',
    title: 'VO2 Max',
    subtitle: 'Running & cycling maximal oxygen uptake (mL/kg/min)',
    unit: 'mL/kg/min',
    badge: 'SUPERIOR',
    badgeColor: 'text-violet-400 border-violet-500/30 bg-violet-500/10',
    icon: `<svg class="w-5 h-5 text-violet-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"/></svg>`
  },
  spo2: {
    id: 'spo2',
    title: 'Pulse Ox (SpO2)',
    subtitle: 'Daily average and overnight minimum blood oxygen saturation (%)',
    unit: '%',
    badge: 'NORMAL',
    badgeColor: 'text-sky-400 border-sky-500/30 bg-sky-500/10',
    icon: `<svg class="w-5 h-5 text-sky-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707"/></svg>`
  },
  respiration: {
    id: 'respiration',
    title: 'Respiration Rate',
    subtitle: 'Waking and sleep breathing rate (breaths per minute)',
    unit: 'brpm',
    badge: 'STEADY',
    badgeColor: 'text-teal-400 border-teal-500/30 bg-teal-500/10',
    icon: `<svg class="w-5 h-5 text-teal-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 12h4l3-7 4 14 3-7h2"/></svg>`
  },
  floors: {
    id: 'floors',
    title: 'Floors Climbed',
    subtitle: 'Daily floors ascended & descended',
    unit: 'floors',
    badge: 'ACTIVE',
    badgeColor: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
    icon: `<svg class="w-5 h-5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 10l7-7m0 0l7 7m-7-7v18"/></svg>`
  },
  hydration: {
    id: 'hydration',
    title: 'Hydration',
    subtitle: 'Daily fluid intake (L) vs hydration goal',
    unit: 'L',
    badge: 'HYDRATED',
    badgeColor: 'text-blue-400 border-blue-500/30 bg-blue-500/10',
    icon: `<svg class="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z"/></svg>`
  },
  weight: {
    id: 'weight',
    title: 'Weight & Body Composition',
    subtitle: 'Body weight (kg), body fat %, muscle mass & BMI trends',
    unit: 'kg',
    badge: 'ON TARGET',
    badgeColor: 'text-fuchsia-400 border-fuchsia-500/30 bg-fuchsia-500/10',
    icon: `<svg class="w-5 h-5 text-fuchsia-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 6l3 1m0 0l-3 9a5.002 5.002 0 006.001 0M6 7l3 9M6 7l6-2m6 2l3-1m-3 1l-3 9a5.002 5.002 0 006.001 0M18 7l3 9m-3-9l-6-2m0-2v2m0 16V5m0 16H9m3 0h3"/></svg>`
  }
};

/**
 * Normalizes input date to local start of day.
 */
function normalizeDate(d) {
  if (!d) return new Date();
  if (typeof d === 'string') {
    const m = d.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      const localDt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (!isNaN(localDt.getTime())) return localDt;
    }
    const parsed = new Date(d);
    if (isNaN(parsed.getTime())) return new Date();
    return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }
  const date = new Date(d.getTime());
  if (isNaN(date.getTime())) return new Date();
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Formats a Date into ISO string YYYY-MM-DD.
 */
function toISODate(d) {
  const dt = normalizeDate(d);
  const year = dt.getFullYear();
  const month = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats date for display label (e.g. "Oct 26, 2026").
 */
function formatDisplayDate(d) {
  const dt = normalizeDate(d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Zero-preserving finite number parser.
 */
function toFiniteNumber(val, fallback = null) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Formats YYYY-MM-DD using local calendar components to avoid UTC-1d shift,
 * returning e.g. "Thu, Nov 12".
 */
function formatShortWeekdayDate(isoDateStr) {
  const s = String(isoDateStr || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s || 'Day';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(dt.getTime())) return s || 'Day';
  return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

/**
 * Extracts, normalizes, filters (< 0 sentinels / NaN), and sorts intraday
 * Body Battery timeline points into UTC HH:MM labels.
 */
function extractIntradayBodyBattery(record) {
  const raw = record?.intraday_body_battery;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const recDateMatch = typeof record?.date === 'string' ? record.date.trim().match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
  const pts = [];
  for (const entry of raw) {
    let tsRaw;
    let valRaw;
    if (Array.isArray(entry)) {
      tsRaw = entry[0];
      if (entry.length >= 3 && toFiniteNumber(entry[1], null) === null) {
        valRaw = entry[2];
        if (entry.length >= 4 && toFiniteNumber(valRaw, null) === null) {
          valRaw = entry[3];
        }
      } else {
        valRaw = entry[1];
      }
    } else if (entry && typeof entry === 'object') {
      tsRaw = entry.timestamp ?? entry.ts ?? entry.epoch_ms ?? entry.time ?? entry.x;
      valRaw = entry.value ?? entry.val ?? entry.level ?? entry.bodyBattery ?? entry.y;
    } else {
      continue;
    }

    let tsMs = NaN;
    if (typeof tsRaw === 'number') {
      tsMs = (tsRaw > 0 && tsRaw < 1e12) ? tsRaw * 1000 : tsRaw;
    } else if (typeof tsRaw === 'string' && tsRaw.trim() !== '') {
      const trimmed = tsRaw.trim();
      const timeMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (timeMatch) {
        const hh = Number(timeMatch[1]);
        const mm = Number(timeMatch[2]);
        const ss = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && ss >= 0 && ss <= 59) {
          if (recDateMatch) {
            tsMs = Date.UTC(
              Number(recDateMatch[1]),
              Number(recDateMatch[2]) - 1,
              Number(recDateMatch[3]),
              hh,
              mm,
              ss
            );
          } else {
            tsMs = Date.UTC(1970, 0, 1, hh, mm, ss);
          }
        }
      } else {
        const asNum = Number(trimmed);
        if (Number.isFinite(asNum)) {
          tsMs = (asNum > 0 && asNum < 1e12) ? asNum * 1000 : asNum;
        } else {
          tsMs = Date.parse(trimmed);
        }
      }
    }
    if (!Number.isFinite(tsMs)) continue;

    const v = toFiniteNumber(valRaw, null);
    if (v === null || v < 0) continue;

    const value = Math.max(0, Math.min(100, Math.round(v)));
    const dt = new Date(tsMs);
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const mm = String(dt.getUTCMinutes()).padStart(2, '0');
    pts.push({ tsMs, timeLabel: `${hh}:${mm}`, value });
  }
  pts.sort((a, b) => a.tsMs - b.tsMs);
  return pts;
}

/**
 * Maps a 0-100 stress score to Garmin 4-zone metadata.
 */
function getStressZoneMeta(score) {
  const s = toFiniteNumber(score, 0);
  if (s <= 25) return { label: 'Rest', color: '#38bdf8', badgeClass: 'text-sky-400 border-sky-500/30 bg-sky-500/10' };
  if (s <= 50) return { label: 'Low', color: '#fbbf24', badgeClass: 'text-amber-400 border-amber-500/30 bg-amber-500/10' };
  if (s <= 75) return { label: 'Medium', color: '#f97316', badgeClass: 'text-orange-400 border-orange-500/30 bg-orange-500/10' };
  return { label: 'High', color: '#f43f5e', badgeClass: 'text-rose-400 border-rose-500/30 bg-rose-500/10' };
}

/**
 * Formats stress duration seconds into compact human-readable string (e.g. "2h 15m" or "45m").
 */
function formatStressDuration(seconds) {
  const s = Math.max(0, Math.round(toFiniteNumber(seconds, 0)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

/**
 * Computes 4-zone stress durations (or scalar fallback proportions) for a daily record,
 * preserving zero values cleanly.
 */
function getStressZoneDurations(record) {
  const stress = Math.max(0, Math.min(100, toFiniteNumber(record?.stress_level, 24)));
  const restRaw = toFiniteNumber(record?.stress_rest_seconds, null);
  const lowRaw = toFiniteNumber(record?.stress_low_seconds, null);
  const medRaw = toFiniteNumber(record?.stress_medium_seconds, null);
  const highRaw = toFiniteNumber(record?.stress_high_seconds, null);
  const hasDurations = restRaw !== null || lowRaw !== null || medRaw !== null || highRaw !== null;

  if (hasDurations) {
    const restSec = Math.max(0, restRaw ?? 0);
    const lowSec = Math.max(0, lowRaw ?? 0);
    const medSec = Math.max(0, medRaw ?? 0);
    const highSec = Math.max(0, highRaw ?? 0);
    const totalSec = restSec + lowSec + medSec + highSec;
    const restLowSharePct = totalSec > 0
      ? Math.round(((restSec + lowSec) / totalSec) * 100)
      : (stress <= 50 ? 100 : 0);
    return { hasDurations: true, restSec, lowSec, medSec, highSec, totalSec, restLowSharePct };
  }

  // Scalar-only historical record fallback (16h = 57600s nominal waking/tracked day)
  const wRest = Math.max(5, 100 - stress * 1.15);
  const wLow = Math.max(5, 65 - Math.abs(stress - 38) * 0.9);
  const wMed = Math.max(4, 55 - Math.abs(stress - 63) * 0.95);
  const wHigh = Math.max(2, stress > 50 ? (stress - 40) * 0.85 : stress * 0.12);
  const wSum = wRest + wLow + wMed + wHigh;
  const baseTotal = 57600;
  const restSec = Math.round((wRest / wSum) * baseTotal);
  const lowSec = Math.round((wLow / wSum) * baseTotal);
  const medSec = Math.round((wMed / wSum) * baseTotal);
  const highSec = Math.max(0, baseTotal - restSec - lowSec - medSec);
  const restLowSharePct = Math.round(((restSec + lowSec) / baseTotal) * 100);
  return { hasDurations: false, restSec, lowSec, medSec, highSec, totalSec: baseTotal, restLowSharePct };
}

/**
 * Extracts, normalizes, filters (< 0 sentinels / NaN), and sorts intraday
 * Stress timeline points into UTC HH:MM labels.
 */
function extractIntradayStress(record) {
  const raw = record?.intraday_stress;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const recDateMatch = typeof record?.date === 'string' ? record.date.trim().match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
  const pts = [];
  for (const entry of raw) {
    let tsRaw;
    let valRaw;
    if (Array.isArray(entry)) {
      tsRaw = entry[0];
      valRaw = entry[1];
    } else if (entry && typeof entry === 'object') {
      tsRaw = entry.timestamp ?? entry.ts ?? entry.epoch_ms ?? entry.time ?? entry.x;
      valRaw = entry.value ?? entry.val ?? entry.stress ?? entry.stressLevel ?? entry.y;
    } else {
      continue;
    }

    let tsMs = NaN;
    if (typeof tsRaw === 'number') {
      tsMs = (tsRaw > 0 && tsRaw < 1e12) ? tsRaw * 1000 : tsRaw;
    } else if (typeof tsRaw === 'string' && tsRaw.trim() !== '') {
      const trimmed = tsRaw.trim();
      const timeMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (timeMatch) {
        const hh = Number(timeMatch[1]);
        const mm = Number(timeMatch[2]);
        const ss = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && ss >= 0 && ss <= 59) {
          if (recDateMatch) {
            tsMs = Date.UTC(
              Number(recDateMatch[1]),
              Number(recDateMatch[2]) - 1,
              Number(recDateMatch[3]),
              hh,
              mm,
              ss
            );
          } else {
            tsMs = Date.UTC(1970, 0, 1, hh, mm, ss);
          }
        }
      } else {
        const asNum = Number(trimmed);
        if (Number.isFinite(asNum)) {
          tsMs = (asNum > 0 && asNum < 1e12) ? asNum * 1000 : asNum;
        } else {
          tsMs = Date.parse(trimmed);
        }
      }
    }
    if (!Number.isFinite(tsMs)) continue;

    const v = toFiniteNumber(valRaw, null);
    if (v === null || v < 0) continue;

    const value = Math.max(0, Math.min(100, Math.round(v)));
    const dt = new Date(tsMs);
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const mm = String(dt.getUTCMinutes()).padStart(2, '0');
    pts.push({ tsMs, timeLabel: `${hh}:${mm}`, value });
  }
  pts.sort((a, b) => a.tsMs - b.tsMs);
  return pts;
}

/**
 * Parses and returns all available daily records sorted ascending.
 */
function getSortedDailyRecords(rollup) {
  const daily = rollup?.wellness?.daily;
  if (!Array.isArray(daily) || daily.length === 0) return [];
  return [...daily].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

/**
 * Determines latest available recorded date in dataset.
 */
function getDatasetMaxDate(rollup) {
  const daily = getSortedDailyRecords(rollup);
  if (daily.length > 0) {
    return normalizeDate(daily[daily.length - 1].date);
  }
  return normalizeDate(new Date());
}

/**
 * Determines earliest available recorded date in dataset.
 */
function getDatasetMinDate(rollup) {
  const daily = getSortedDailyRecords(rollup);
  if (daily.length > 0) {
    return normalizeDate(daily[0].date);
  }
  return normalizeDate(new Date());
}

/**
 * Filters dataset based on active range and anchor date.
 */
export function getFilteredTelemetryData(metricKey, range, anchorDate, rollup, customStart = null, customEnd = null) {
  const daily = getSortedDailyRecords(rollup);
  const maxDt = getDatasetMaxDate(rollup);
  const anchor = normalizeDate(anchorDate || maxDt);

  let startDate;
  let endDate = anchor;

  if (range === '1d') {
    startDate = anchor;
    endDate = anchor;
  } else if (range === '7d') {
    startDate = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 6);
  } else if (range === '1m') {
    startDate = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 29);
  } else if (range === '1y') {
    startDate = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 364);
  } else if (range === 'custom') {
    if (customStart && customEnd) {
      startDate = normalizeDate(customStart);
      endDate = normalizeDate(customEnd);
      if (startDate > endDate) {
        // Swap if out of order
        const temp = startDate;
        startDate = endDate;
        endDate = temp;
      }
    } else {
      startDate = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 6);
    }
  } else {
    startDate = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 6);
  }

  const startIso = toISODate(startDate);
  const endIso = toISODate(endDate);

  if (metricKey === 'thresholds') {
    const rawTrends = rollup?.physiological?.threshold_trends || [];
    const filtered = rawTrends.filter(t => t.date >= startIso && t.date <= endIso);
    return {
      startDate,
      endDate,
      startIso,
      endIso,
      records: filtered.length > 0 ? filtered : (range === '1y' ? rawTrends : filtered),
      totalAvailable: rawTrends.length
    };
  }

  const records = daily.filter(d => d.date >= startIso && d.date <= endIso);

  return {
    startDate,
    endDate,
    startIso,
    endIso,
    records,
    totalAvailable: daily.length
  };
}

/**
 * Opens the Metric Trend Modal initialized to the selected metric.
 * @param {string} metricKey
 * @param {object} rollup
 * @param {object} [customThresholds]
 */
export function openMetricTrendModal(metricKey, rollup, customThresholds = null) {
  const modal = document.getElementById('metric-trend-modal');
  if (!modal) return;

  state.activeMetric = METRIC_CONFIGS[metricKey] ? metricKey : 'sleep';
  state.activeRollup = rollup;
  state.customThresholds = customThresholds;
  state.activeRange = '7d';
  state.customStartDate = null;
  state.customEndDate = null;
  state.isExpanded = false;

  const panel = document.getElementById('trend-modal-panel');
  if (panel) {
    panel.classList.add('max-w-4xl', 'rounded-2xl', 'max-h-[92vh]');
    panel.classList.remove('w-full', 'h-full', 'max-h-screen', 'rounded-none');
  }
  modal.classList.add('p-3', 'sm:p-6');

  const maxDt = getDatasetMaxDate(rollup);
  state.anchorDate = maxDt;

  // Show modal
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';

  renderModalState();
}

/**
 * Closes the Metric Trend Modal and cleans up chart instance.
 */
export function closeMetricTrendModal() {
  const modal = document.getElementById('metric-trend-modal');
  if (!modal) return;

  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';

  state.isExpanded = false;
  const panel = document.getElementById('trend-modal-panel');
  if (panel) {
    panel.classList.add('max-w-4xl', 'rounded-2xl', 'max-h-[92vh]');
    panel.classList.remove('w-full', 'h-full', 'max-h-screen', 'rounded-none');
  }
  modal.classList.add('p-3', 'sm:p-6');

  if (state.chartInstance) {
    try {
      state.chartInstance.destroy();
    } catch {}
    state.chartInstance = null;
  }
}

/**
 * Toggles fullscreen expand state of modal.
 */
export function toggleExpandModal() {
  const panel = document.getElementById('trend-modal-panel');
  const modal = document.getElementById('metric-trend-modal');
  if (!panel || !modal) return;

  state.isExpanded = !state.isExpanded;

  if (state.isExpanded) {
    panel.classList.remove('max-w-4xl', 'rounded-2xl', 'max-h-[92vh]');
    panel.classList.add('w-full', 'h-full', 'max-h-screen', 'rounded-none');
    modal.classList.remove('p-3', 'sm:p-6');
  } else {
    panel.classList.add('max-w-4xl', 'rounded-2xl', 'max-h-[92vh]');
    panel.classList.remove('w-full', 'h-full', 'max-h-screen', 'rounded-none');
    modal.classList.add('p-3', 'sm:p-6');
  }

  if (state.chartInstance && typeof state.chartInstance._handleResize === 'function') {
    setTimeout(() => {
      if (state.chartInstance && typeof state.chartInstance._handleResize === 'function') {
        state.chartInstance._handleResize();
      }
    }, 50);
  }
}

/**
 * Updates UI controls and re-renders chart, KPIs, and table.
 */
export function renderModalState() {
  const metric = state.activeMetric;
  const cfg = METRIC_CONFIGS[metric] || METRIC_CONFIGS.sleep;
  const rollup = state.activeRollup;

  // 1. Header Details
  const iconEl = document.getElementById('trend-metric-icon');
  const titleEl = document.getElementById('trend-metric-title');
  const subtitleEl = document.getElementById('trend-metric-subtitle');
  const badgeEl = document.getElementById('trend-metric-badge');

  if (iconEl) iconEl.innerHTML = cfg.icon;
  if (titleEl) titleEl.textContent = cfg.title;
  if (subtitleEl) subtitleEl.textContent = cfg.subtitle;
  if (badgeEl) {
    badgeEl.textContent = cfg.badge;
    badgeEl.className = `px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${cfg.badgeColor}`;
  }

  // 2. Active Range Buttons
  const rangeButtons = document.querySelectorAll('[data-trend-range]');
  rangeButtons.forEach(btn => {
    const r = btn.getAttribute('data-trend-range');
    if (r === state.activeRange) {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#2d2147] text-white shadow-sm transition';
    } else {
      btn.className = 'px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition';
    }
  });

  // 3. Custom Date Container Visibility
  const customContainer = document.getElementById('trend-custom-date-container');
  if (customContainer) {
    if (state.activeRange === 'custom') {
      customContainer.classList.remove('hidden');
      const startIn = document.getElementById('trend-input-start-date');
      const endIn = document.getElementById('trend-input-end-date');
      if (startIn && !startIn.value && state.customStartDate) startIn.value = state.customStartDate;
      if (endIn && !endIn.value && state.customEndDate) endIn.value = state.customEndDate;
    } else {
      customContainer.classList.add('hidden');
    }
  }

  // 4. Filter Telemetry Data
  const filter = getFilteredTelemetryData(
    metric,
    state.activeRange,
    state.anchorDate,
    rollup,
    state.customStartDate,
    state.customEndDate
  );

  // 5. Date Navigator Label & Pagination Buttons
  const labelEl = document.getElementById('trend-date-label');
  const prevBtn = document.getElementById('trend-nav-prev');
  const nextBtn = document.getElementById('trend-nav-next');

  if (labelEl) {
    if (state.activeRange === '1d') {
      labelEl.textContent = formatDisplayDate(filter.startDate);
    } else if (state.activeRange === '1y' && filter.records.length > 0 && filter.records.length < 300) {
      labelEl.textContent = `${formatDisplayDate(filter.startDate)} – ${formatDisplayDate(filter.endDate)} (${filter.records.length} days recorded)`;
    } else {
      labelEl.textContent = `${formatDisplayDate(filter.startDate)} – ${formatDisplayDate(filter.endDate)}`;
    }
  }

  const maxDt = getDatasetMaxDate(rollup);
  const minDt = getDatasetMinDate(rollup);
  if (nextBtn) {
    const isAtLatest = normalizeDate(filter.endDate) >= maxDt;
    if (isAtLatest) {
      nextBtn.classList.add('opacity-30', 'cursor-not-allowed', 'pointer-events-none');
    } else {
      nextBtn.classList.remove('opacity-30', 'cursor-not-allowed', 'pointer-events-none');
    }
  }
  if (prevBtn) {
    const isAtEarliest = normalizeDate(filter.startDate) <= minDt;
    if (isAtEarliest) {
      prevBtn.classList.add('opacity-30', 'cursor-not-allowed', 'pointer-events-none');
    } else {
      prevBtn.classList.remove('opacity-30', 'cursor-not-allowed', 'pointer-events-none');
    }
  }

  // 6. Render KPI Stat Cards
  renderKPICards(metric, filter.records, cfg);

  // 7. Render Main Chart
  renderMetricChart(metric, filter.records, filter.startDate, filter.endDate);

  // 8. Render Breakdown Table
  renderBreakdownTable(metric, filter.records, cfg);
}

/**
 * Chronological Pagination (◀ previous / ▶ next).
 */
export function navigateDatePeriod(direction) {
  const maxDt = getDatasetMaxDate(state.activeRollup);
  const minDt = getDatasetMinDate(state.activeRollup);
  const current = normalizeDate(state.anchorDate || maxDt);
  let daysShift = 7;

  if (state.activeRange === '1d') daysShift = 1;
  else if (state.activeRange === '7d') daysShift = 7;
  else if (state.activeRange === '1m') daysShift = 30;
  else if (state.activeRange === '1y') daysShift = 365;
  else if (state.activeRange === 'custom' && state.customStartDate && state.customEndDate) {
    const s = normalizeDate(state.customStartDate);
    const e = normalizeDate(state.customEndDate);
    daysShift = Math.max(1, Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)));
  }

  const newAnchor = new Date(current.getFullYear(), current.getMonth(), current.getDate() + (direction * daysShift));

  // Clamping to dataset boundaries
  if (newAnchor > maxDt) {
    state.anchorDate = maxDt;
  } else if (newAnchor < minDt) {
    state.anchorDate = minDt;
  } else {
    state.anchorDate = newAnchor;
  }

  renderModalState();
}

/**
 * Sets active time range filter.
 */
export function setTimeRange(range) {
  state.activeRange = range;
  const maxDt = getDatasetMaxDate(state.activeRollup);
  state.anchorDate = maxDt;

  if (range === 'custom') {
    const startIn = document.getElementById('trend-input-start-date');
    const endIn = document.getElementById('trend-input-end-date');
    const startDefault = new Date(maxDt.getFullYear(), maxDt.getMonth(), maxDt.getDate() - 14);
    if (startIn && !startIn.value) startIn.value = toISODate(startDefault);
    if (endIn && !endIn.value) endIn.value = toISODate(maxDt);
    state.customStartDate = startIn ? startIn.value : toISODate(startDefault);
    state.customEndDate = endIn ? endIn.value : toISODate(maxDt);
  }

  renderModalState();
}

/**
 * Applies custom date inputs.
 */
export function applyCustomDateRange() {
  const startIn = document.getElementById('trend-input-start-date');
  const endIn = document.getElementById('trend-input-end-date');
  const errEl = document.getElementById('trend-custom-error');

  if (!startIn || !endIn) return;
  const s = startIn.value;
  const e = endIn.value;

  if (!s || !e || isNaN(new Date(s).getTime()) || isNaN(new Date(e).getTime())) {
    if (errEl) {
      errEl.textContent = 'Please select both valid start and end dates.';
      errEl.classList.remove('hidden');
    }
    return;
  }

  if (s > e) {
    if (errEl) {
      errEl.textContent = 'Start date must be before or equal to end date.';
      errEl.classList.remove('hidden');
    }
    return;
  }

  if (errEl) errEl.classList.add('hidden');

  state.activeRange = 'custom';
  state.customStartDate = s;
  state.customEndDate = e;
  state.anchorDate = normalizeDate(e);

  renderModalState();
}

/**
 * Renders 4 KPI stat cards inside modal header.
 */
function renderKPICards(metric, records, cfg) {
  const grid = document.getElementById('trend-kpi-grid');
  if (!grid) return;

  if (!records || records.length === 0) {
    grid.innerHTML = `
      <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
        <div class="text-[10px] uppercase font-semibold text-purple-300/75">Average</div>
        <div class="text-lg font-bold font-mono text-purple-300/50 tabular-nums my-1">—</div>
        <div class="text-[10px] text-purple-300/50">No data</div>
      </div>
      <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
        <div class="text-[10px] uppercase font-semibold text-purple-300/75">Minimum</div>
        <div class="text-lg font-bold font-mono text-purple-300/50 tabular-nums my-1">—</div>
        <div class="text-[10px] text-purple-300/50">No data</div>
      </div>
      <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
        <div class="text-[10px] uppercase font-semibold text-purple-300/75">Maximum</div>
        <div class="text-lg font-bold font-mono text-purple-300/50 tabular-nums my-1">—</div>
        <div class="text-[10px] text-purple-300/50">No data</div>
      </div>
      <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
        <div class="text-[10px] uppercase font-semibold text-purple-300/75">Period Total</div>
        <div class="text-lg font-bold font-mono text-purple-300/50 tabular-nums my-1">—</div>
        <div class="text-[10px] text-purple-300/50">No data</div>
      </div>
    `;
    return;
  }

  let kpi1 = { label: 'Average', val: '—', sub: '' };
  let kpi2 = { label: 'Minimum', val: '—', sub: '' };
  let kpi3 = { label: 'Maximum', val: '—', sub: '' };
  let kpi4 = { label: 'Current / Total', val: '—', sub: '' };

  if (metric === 'sleep') {
    const validSleep = records.map(r => toFiniteNumber(r.sleep_seconds, null)).filter(v => v !== null);
    const validScores = records.map(r => toFiniteNumber(r.sleep_score, null)).filter(v => v !== null);
    if (validSleep.length > 0) {
      const hours = validSleep.map(s => s / 3600);
      const avgH = hours.reduce((s, h) => s + h, 0) / hours.length;
      const minH = Math.min(...hours);
      const maxH = Math.max(...hours);
      const fmtHoursMins = (hrs) => {
        const totalMins = Math.round(hrs * 60);
        return `${Math.floor(totalMins / 60)}h ${totalMins % 60}m`;
      };
      kpi1 = { label: 'Avg Duration', val: fmtHoursMins(avgH), sub: `${avgH.toFixed(1)} hrs/night` };
      kpi2 = { label: 'Min Sleep', val: fmtHoursMins(minH), sub: 'Shortest night' };
      kpi3 = { label: 'Max Sleep', val: fmtHoursMins(maxH), sub: 'Peak recovery' };
    } else {
      kpi1 = { label: 'Avg Duration', val: '—', sub: 'No data' };
      kpi2 = { label: 'Min Sleep', val: '—', sub: 'No data' };
      kpi3 = { label: 'Max Sleep', val: '—', sub: 'No data' };
    }
    if (validScores.length > 0) {
      const avgScore = Math.round(validScores.reduce((s, v) => s + v, 0) / validScores.length);
      kpi4 = { label: 'Avg Sleep Score', val: `${avgScore} / 100`, sub: avgScore >= 80 ? 'Optimal' : 'Fair' };
    } else {
      kpi4 = { label: 'Avg Sleep Score', val: '—', sub: 'No data' };
    }
  } else if (metric === 'hrv') {
    const vals = records.map(r => toFiniteNumber(r.hrv_last_night_avg ?? r.hrv_ms, null)).filter(v => v !== null && v > 0);
    if (vals.length > 0) {
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const variance = vals.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / vals.length;
      const sd = Math.max(3, Math.sqrt(variance));
      const avg = Math.round(mean);
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const latest = vals[vals.length - 1];
      const latestRecWithBaseline = [...records].reverse().find(r => r?.hrv_baseline && typeof r.hrv_baseline.low === 'number' && typeof r.hrv_baseline.high === 'number');
      const targetSub = latestRecWithBaseline
        ? `Baseline ${latestRecWithBaseline.hrv_baseline.low}–${latestRecWithBaseline.hrv_baseline.high} ms`
        : `Target ${Math.round(mean - sd)}–${Math.round(mean + sd)} ms`;

      kpi1 = { label: 'Avg HRV (±SD)', val: `${avg} ± ${Math.round(sd)} ms`, sub: `${vals.length}-day mean & 1 SD` };
      kpi2 = { label: 'Min HRV', val: `${min} ms`, sub: 'Lowest night' };
      kpi3 = { label: 'Max HRV', val: `${max} ms`, sub: 'Peak vagal tone' };
      kpi4 = { label: 'Latest Night', val: `${latest} ms`, sub: targetSub };
    } else {
      kpi1 = { label: 'Avg HRV (±SD)', val: '—', sub: 'No HRV data' };
      kpi2 = { label: 'Min HRV', val: '—', sub: 'No HRV data' };
      kpi3 = { label: 'Max HRV', val: '—', sub: 'No HRV data' };
      kpi4 = { label: 'Latest Night', val: '—', sub: 'No HRV data' };
    }
  } else if (metric === 'resting_hr') {
    const vals = records.map(r => toFiniteNumber(r.resting_hr ?? r.resting_heart_rate, null)).filter(v => v !== null && v > 0);
    if (vals.length > 0) {
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const variance = vals.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / vals.length;
      const sd = Math.max(1.5, Math.sqrt(variance));
      const avg = Math.round(mean * 10) / 10;
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const latest = vals[vals.length - 1];

      kpi1 = { label: 'Avg RHR (±SD)', val: `${avg} ± ${sd.toFixed(1)} bpm`, sub: 'Mean & 1 SD zone' };
      kpi2 = { label: 'Lowest RHR', val: `${min} bpm`, sub: 'Deep rest floor' };
      kpi3 = { label: 'Highest RHR', val: `${max} bpm`, sub: 'Fatigue / stress peak' };
      kpi4 = { label: 'Latest Day', val: `${latest} bpm`, sub: `Target ${Math.round(mean - sd)}–${Math.round(mean + sd)} bpm` };
    } else {
      kpi1 = { label: 'Avg RHR (±SD)', val: '—', sub: 'No RHR data' };
      kpi2 = { label: 'Lowest RHR', val: '—', sub: 'No RHR data' };
      kpi3 = { label: 'Highest RHR', val: '—', sub: 'No RHR data' };
      kpi4 = { label: 'Latest Day', val: '—', sub: 'No RHR data' };
    }
  } else if (metric === 'steps') {
    const recordedRecs = records.filter(r => !r.unrecorded && toFiniteNumber(r.steps, null) !== null && r.steps > 0);
    const effectiveRecs = recordedRecs.length > 0 ? recordedRecs : records.filter(r => toFiniteNumber(r.steps, null) !== null);
    const vals = effectiveRecs.map(r => r.steps);
    const sum = vals.reduce((s, v) => s + v, 0);
    const avg = vals.length > 0 ? Math.round(sum / vals.length) : 0;
    const min = vals.length > 0 ? Math.min(...vals) : 0;
    const max = vals.length > 0 ? Math.max(...vals) : 0;
    const daysMet = vals.filter(v => v >= 10000).length;
    const pctMet = vals.length > 0 ? Math.round((daysMet / vals.length) * 100) : 0;

    kpi1 = { label: 'Daily Average', val: vals.length > 0 ? `${avg.toLocaleString()} steps` : '—', sub: `${pctMet}% of goal met (${effectiveRecs.length} recorded days)` };
    kpi2 = { label: 'Min Day', val: vals.length > 0 ? `${min.toLocaleString()} steps` : '—', sub: 'Active recovery day' };
    kpi3 = { label: 'Max Day', val: vals.length > 0 ? `${max.toLocaleString()} steps` : '—', sub: 'Long hike / excursion' };
    kpi4 = { label: 'Period Total', val: vals.length > 0 ? `${sum.toLocaleString()} steps` : '—', sub: `${effectiveRecs.length} days accumulated` };
  } else if (metric === 'body_battery') {
    const highs = records.map(r => toFiniteNumber(r.body_battery_high, toFiniteNumber(r.body_battery, null))).filter(v => v !== null);
    const lows = records.map(r => toFiniteNumber(r.body_battery_low, toFiniteNumber(r.body_battery, null))).filter(v => v !== null);
    const charged = records.map(r => toFiniteNumber(r.body_battery_charged, toFiniteNumber(r.charged, null))).filter(v => v !== null);
    const drained = records.map(r => toFiniteNumber(r.body_battery_drained, toFiniteNumber(r.drained, null))).filter(v => v !== null);

    const avgHigh = highs.length > 0 ? Math.round(highs.reduce((s, v) => s + v, 0) / highs.length) : null;
    const avgLow = lows.length > 0 ? Math.round(lows.reduce((s, v) => s + v, 0) / lows.length) : null;
    const avgChg = charged.length > 0 ? Math.round(charged.reduce((s, v) => s + v, 0) / charged.length) : null;
    const avgDrn = drained.length > 0 ? Math.round(drained.reduce((s, v) => s + v, 0) / drained.length) : null;

    kpi1 = { label: 'Avg Peak Battery', val: avgHigh !== null ? `${avgHigh} pts` : '—', sub: avgHigh !== null ? `Morning charge (${highs.length}d)` : 'No data' };
    kpi2 = { label: 'Avg Low Battery', val: avgLow !== null ? `${avgLow} pts` : '—', sub: avgLow !== null ? 'Bedtime reserve level' : 'No data' };
    kpi3 = { label: 'Avg Charged', val: avgChg !== null ? `+${avgChg} pts` : '—', sub: avgChg !== null ? 'Nightly replenishment' : 'No data' };
    kpi4 = { label: 'Avg Drained', val: avgDrn !== null ? `-${avgDrn} pts` : '—', sub: avgDrn !== null ? 'Daily expenditure' : 'No data' };
  } else if (metric === 'stress') {
    const validRecs = records.filter(r => toFiniteNumber(r.stress_level, null) !== null);
    if (validRecs.length > 0) {
      const vals = validRecs.map(r => Math.max(0, Math.min(100, toFiniteNumber(r.stress_level, 0))));
      const avg = Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
      const avgMeta = getStressZoneMeta(avg);

      const zoneDurs = validRecs.map(r => getStressZoneDurations(r));
      const sumRestLow = zoneDurs.reduce((s, d) => s + d.restSec + d.lowSec, 0);
      const sumTotal = zoneDurs.reduce((s, d) => s + d.totalSec, 0);
      const restLowShare = sumTotal > 0
        ? Math.round((sumRestLow / sumTotal) * 100)
        : Math.round(zoneDurs.reduce((s, d) => s + d.restLowSharePct, 0) / zoneDurs.length);

      const peaks = validRecs.map(r => Math.max(0, Math.min(100, toFiniteNumber(r.stress_max, toFiniteNumber(r.stress_level, 0)))));
      const maxPeak = Math.max(...peaks);
      const totalHighSec = zoneDurs.reduce((s, d) => s + d.highSec, 0);

      const autonomicStatus = avg <= 25 ? 'Recovered' : (avg <= 55 && restLowShare >= 50 ? 'Balanced' : 'Stressed');

      kpi1 = { label: 'Overall Avg Stress', val: `${avg} pts`, sub: `${avgMeta.label} zone` };
      kpi2 = { label: 'Rest / Low Share', val: `${restLowShare}%`, sub: 'Recovery & low stress time' };
      kpi3 = { label: 'High Stress Peak', val: `${maxPeak} pts`, sub: totalHighSec > 0 ? `High zone: ${formatStressDuration(totalHighSec)}` : 'Peak recorded load' };
      kpi4 = { label: 'Autonomic Status', val: autonomicStatus, sub: `${validRecs.length} day${validRecs.length === 1 ? '' : 's'} analyzed` };
    } else {
      kpi1 = { label: 'Overall Avg Stress', val: '—', sub: 'No data' };
      kpi2 = { label: 'Rest / Low Share', val: '—', sub: 'No data' };
      kpi3 = { label: 'High Stress Peak', val: '—', sub: 'No data' };
      kpi4 = { label: 'Autonomic Status', val: '—', sub: 'No data' };
    }
  } else if (metric === 'intensity_minutes') {
    const mod = records.map(r => r.intensity_minutes_moderate || 0);
    const vig = records.map(r => r.intensity_minutes_vigorous || 0);
    const totalMod = mod.reduce((s, v) => s + v, 0);
    const totalVig = vig.reduce((s, v) => s + v, 0);
    const totalWeighted = totalMod + totalVig * 2;
    const weeklyRate = Math.round((totalWeighted / Math.max(1, records.length)) * 7);

    kpi1 = { label: 'Total Active', val: `${totalWeighted} min`, sub: 'Moderate + (Vigorous × 2)' };
    kpi2 = { label: 'Moderate', val: `${totalMod} min`, sub: 'Zone 2 / brisk pace' };
    kpi3 = { label: 'Vigorous', val: `${totalVig} min`, sub: 'Zone 4+ high intensity' };
    kpi4 = { label: 'Weekly Pace', val: `${weeklyRate} min/wk`, sub: `${Math.round((weeklyRate / 150) * 100)}% of WHO 150m goal` };
  } else if (metric === 'calories') {
    const validTotals = [];
    const validActive = [];
    for (const r of records) {
      const act = toFiniteNumber(r.active_calories, null);
      const bmr = toFiniteNumber(r.bmr_calories, null);
      const tot = toFiniteNumber(r.daily_calories, (act !== null && bmr !== null) ? (act + bmr) : null);
      if (act !== null) validActive.push(act);
      if (tot !== null) validTotals.push(tot);
    }
    if (validTotals.length > 0) {
      const sumTotal = validTotals.reduce((s, v) => s + v, 0);
      const avgTotal = Math.round(sumTotal / validTotals.length);
      const avgActive = validActive.length > 0 ? Math.round(validActive.reduce((s, v) => s + v, 0) / validActive.length) : 0;
      const maxBurn = Math.max(...validTotals);
      kpi1 = { label: 'Avg Daily Burn', val: `${avgTotal.toLocaleString()} kcal`, sub: 'Active + BMR calories' };
      kpi2 = { label: 'Avg Active Burn', val: `${avgActive.toLocaleString()} kcal`, sub: 'Workout expenditure' };
      kpi3 = { label: 'Max Single Day', val: `${maxBurn.toLocaleString()} kcal`, sub: 'Peak calorie burn' };
      kpi4 = { label: 'Period Total', val: `${sumTotal.toLocaleString()} kcal`, sub: `${validTotals.length} days burned` };
    } else {
      kpi1 = { label: 'Avg Daily Burn', val: '—', sub: 'No data' };
      kpi2 = { label: 'Avg Active Burn', val: '—', sub: 'No data' };
      kpi3 = { label: 'Max Single Day', val: '—', sub: 'No data' };
      kpi4 = { label: 'Period Total', val: '—', sub: 'No data' };
    }
  } else if (metric === 'training_readiness') {
    const scores = records.map(r => toFiniteNumber(r.training_readiness_score, null)).filter(v => v !== null);
    if (scores.length > 0) {
      const latestScore = scores[scores.length - 1];
      const avgScore = Math.round(scores.reduce((s, v) => s + v, 0) / scores.length);
      const maxScore = Math.max(...scores);
      const primeDays = scores.filter(v => v >= 80).length;
      const latestRec = [...records].reverse().find(r => toFiniteNumber(r.training_readiness_score, null) !== null);
      const latestLevel = latestRec?.training_readiness_level || (latestScore >= 80 ? 'Prime' : latestScore >= 60 ? 'High' : 'Moderate');

      kpi1 = { label: 'Latest Readiness', val: `${latestScore} / 100`, sub: `Status: ${latestLevel}` };
      kpi2 = { label: 'Period Average', val: `${avgScore} pts`, sub: `Across ${scores.length} days` };
      kpi3 = { label: 'Peak Readiness', val: `${maxScore} pts`, sub: 'Highest recovery day' };
      kpi4 = { label: 'Prime Days', val: `${primeDays}`, sub: 'Score ≥ 80 (Prime)' };
    } else {
      kpi1 = { label: 'Latest Readiness', val: '—', sub: 'No data' };
      kpi2 = { label: 'Period Average', val: '—', sub: 'No data' };
      kpi3 = { label: 'Peak Readiness', val: '—', sub: 'No data' };
      kpi4 = { label: 'Prime Days', val: '—', sub: 'No data' };
    }
  } else if (metric === 'vo2max') {
    const { run, cyc } = resolveVo2MaxSeries(records, state.activeRollup);
    const latestRun = run[run.length - 1];
    const latestCyc = cyc[cyc.length - 1];
    const peakRun = Math.max(...run);
    const deltaRun = (latestRun - run[0]).toFixed(1);

    kpi1 = { label: 'Running VO2 Max', val: `${latestRun.toFixed(1)}`, sub: 'mL/kg/min' };
    kpi2 = { label: 'Cycling VO2 Max', val: `${latestCyc.toFixed(1)}`, sub: 'mL/kg/min' };
    kpi3 = { label: 'Peak Running', val: `${peakRun.toFixed(1)}`, sub: 'Period high' };
    kpi4 = { label: 'Period Trend', val: `${Number(deltaRun) >= 0 ? '+' : ''}${deltaRun}`, sub: 'Change over window' };
  } else if (metric === 'spo2') {
    const avgArr = records.map(r => toFiniteNumber(r.spo2_avg, null)).filter(v => v !== null);
    const lowArr = records.map(r => toFiniteNumber(r.spo2_low, null)).filter(v => v !== null);
    if (avgArr.length > 0) {
      const latestAvg = avgArr[avgArr.length - 1];
      const periodAvg = (avgArr.reduce((s, v) => s + v, 0) / avgArr.length).toFixed(1);
      const minLow = lowArr.length > 0 ? Math.min(...lowArr).toFixed(1) : '—';
      const healthyDays = avgArr.filter(v => v >= 95).length;

      kpi1 = { label: 'Latest SpO2 Avg', val: `${latestAvg.toFixed(1)}%`, sub: 'Daily blood oxygen' };
      kpi2 = { label: 'Period Average', val: `${periodAvg}%`, sub: `${avgArr.length}-day mean` };
      kpi3 = { label: 'Lowest Reading', val: minLow !== '—' ? `${minLow}%` : '—', sub: 'Overnight minimum' };
      kpi4 = { label: 'Normal Days', val: `${healthyDays} / ${avgArr.length}`, sub: 'SpO2 ≥ 95%' };
    } else {
      kpi1 = { label: 'Latest SpO2 Avg', val: '—', sub: 'No data' };
      kpi2 = { label: 'Period Average', val: '—', sub: 'No data' };
      kpi3 = { label: 'Lowest Reading', val: '—', sub: 'No data' };
      kpi4 = { label: 'Normal Days', val: '—', sub: 'No data' };
    }
  } else if (metric === 'respiration') {
    const wake = records.map(r => toFiniteNumber(r.respiration_waking, null)).filter(v => v !== null);
    const sleep = records.map(r => toFiniteNumber(r.respiration_sleep, null)).filter(v => v !== null);
    const avgWake = wake.length > 0 ? (wake.reduce((s, v) => s + v, 0) / wake.length).toFixed(1) : null;
    const avgSleep = sleep.length > 0 ? (sleep.reduce((s, v) => s + v, 0) / sleep.length).toFixed(1) : null;
    const latestWake = wake.length > 0 ? wake[wake.length - 1].toFixed(1) : null;
    const latestSleep = sleep.length > 0 ? sleep[sleep.length - 1].toFixed(1) : null;

    kpi1 = { label: 'Latest Waking', val: latestWake ? `${latestWake} brpm` : '—', sub: 'Daytime breaths/min' };
    kpi2 = { label: 'Latest Sleep', val: latestSleep ? `${latestSleep} brpm` : '—', sub: 'Overnight breaths/min' };
    kpi3 = { label: 'Avg Waking', val: avgWake ? `${avgWake} brpm` : '—', sub: wake.length > 0 ? `${wake.length}-day mean` : 'No data' };
    kpi4 = { label: 'Avg Sleep', val: avgSleep ? `${avgSleep} brpm` : '—', sub: sleep.length > 0 ? `${sleep.length}-day mean` : 'No data' };
  } else if (metric === 'floors') {
    const asc = records.map(r => toFiniteNumber(r.floors_ascended, null)).filter(v => v !== null);
    const desc = records.map(r => toFiniteNumber(r.floors_descended, null)).filter(v => v !== null);
    if (asc.length > 0 || desc.length > 0) {
      const totalAsc = asc.reduce((s, v) => s + v, 0);
      const totalDesc = desc.reduce((s, v) => s + v, 0);
      const avgAsc = asc.length > 0 ? Math.round(totalAsc / asc.length) : 0;
      const maxAsc = asc.length > 0 ? Math.max(...asc) : 0;

      kpi1 = { label: 'Total Ascended', val: `${totalAsc} floors`, sub: `${asc.length}-day total` };
      kpi2 = { label: 'Daily Avg', val: `${avgAsc} floors`, sub: 'Average climbed/day' };
      kpi3 = { label: 'Peak Day', val: `${maxAsc} floors`, sub: 'Single-day high' };
      kpi4 = { label: 'Total Descended', val: `${totalDesc} floors`, sub: 'Downhill / stairs' };
    } else {
      kpi1 = { label: 'Total Ascended', val: '—', sub: 'No data' };
      kpi2 = { label: 'Daily Avg', val: '—', sub: 'No data' };
      kpi3 = { label: 'Peak Day', val: '—', sub: 'No data' };
      kpi4 = { label: 'Total Descended', val: '—', sub: 'No data' };
    }
  } else if (metric === 'hydration') {
    const ml = records.map(r => toFiniteNumber(r.hydration_ml, null)).filter(v => v !== null);
    if (ml.length > 0) {
      const goal = records[records.length - 1]?.hydration_goal_ml || 2500;
      const avgMl = Math.round(ml.reduce((s, v) => s + v, 0) / ml.length);
      const totalL = (ml.reduce((s, v) => s + v, 0) / 1000).toFixed(1);
      const goalMet = ml.filter(v => v >= goal).length;
      const latestL = (ml[ml.length - 1] / 1000).toFixed(2);

      kpi1 = { label: 'Latest Intake', val: `${latestL} L`, sub: `Goal: ${(goal / 1000).toFixed(1)} L` };
      kpi2 = { label: 'Daily Average', val: `${(avgMl / 1000).toFixed(2)} L`, sub: `${avgMl} mL/day` };
      kpi3 = { label: 'Goal Met', val: `${goalMet} / ${ml.length}`, sub: 'Days ≥ target' };
      kpi4 = { label: 'Period Total', val: `${totalL} L`, sub: `${ml.length} days tracked` };
    } else {
      kpi1 = { label: 'Latest Intake', val: '—', sub: 'No data' };
      kpi2 = { label: 'Daily Average', val: '—', sub: 'No data' };
      kpi3 = { label: 'Goal Met', val: '—', sub: 'No data' };
      kpi4 = { label: 'Period Total', val: '—', sub: 'No data' };
    }
  } else if (metric === 'weight') {
    const validWt = records.filter(r => toFiniteNumber(r.weight_kg, null) !== null);
    if (validWt.length > 0) {
      const wt = validWt.map(r => r.weight_kg);
      const latestRec = validWt[validWt.length - 1];
      const latestWt = wt[wt.length - 1];
      const deltaWt = (latestWt - wt[0]).toFixed(1);
      const latestBf = toFiniteNumber(latestRec.body_fat_pct, null);
      const latestBmi = toFiniteNumber(latestRec.bmi, null);
      const latestMuscle = toFiniteNumber(latestRec.muscle_mass_kg, null);

      kpi1 = { label: 'Latest Weight', val: `${latestWt.toFixed(1)} kg`, sub: `${Number(deltaWt) >= 0 ? '+' : ''}${deltaWt} kg in period` };
      kpi2 = { label: 'Body Fat', val: latestBf !== null ? `${latestBf.toFixed(1)}%` : '—', sub: latestBf !== null ? 'Recorded composition' : 'No data' };
      kpi3 = { label: 'BMI', val: latestBmi !== null ? `${latestBmi.toFixed(1)}` : '—', sub: latestBmi !== null ? 'Body Mass Index' : 'No data' };
      kpi4 = { label: 'Muscle Mass', val: latestMuscle !== null ? `${latestMuscle.toFixed(1)} kg` : '—', sub: latestMuscle !== null ? 'Lean skeletal mass' : 'No data' };
    } else {
      kpi1 = { label: 'Latest Weight', val: '—', sub: 'No data' };
      kpi2 = { label: 'Body Fat', val: '—', sub: 'No data' };
      kpi3 = { label: 'BMI', val: '—', sub: 'No data' };
      kpi4 = { label: 'Muscle Mass', val: '—', sub: 'No data' };
    }
  } else if (metric === 'thresholds') {
    const ftpVals = records.map(r => toFiniteNumber(r.cycling_ftp ?? r.ftp, null)).filter(v => v !== null);
    const vo2RunVals = records.map(r => toFiniteNumber(r.vo2max_running, null)).filter(v => v !== null);
    const vo2CycVals = records.map(r => toFiniteNumber(r.vo2max_cycling, null)).filter(v => v !== null);
    const vo2Vals = records.map(r => toFiniteNumber(r.vo2max ?? r.vo2max_running ?? r.vo2max_cycling, null)).filter(v => v !== null);
    const lthrVals = records.map(r => toFiniteNumber(r.lthr, null)).filter(v => v !== null);

    const latestFtp = ftpVals.length > 0 ? ftpVals[ftpVals.length - 1] : null;
    const latestVo2Run = vo2RunVals.length > 0 ? vo2RunVals[vo2RunVals.length - 1] : null;
    const latestVo2Cyc = vo2CycVals.length > 0 ? vo2CycVals[vo2CycVals.length - 1] : null;
    const latestVo2 = latestVo2Run ?? latestVo2Cyc ?? (vo2Vals.length > 0 ? vo2Vals[vo2Vals.length - 1] : null);
    const latestLthr = lthrVals.length > 0 ? lthrVals[lthrVals.length - 1] : null;
    const ftpDelta = ftpVals.length > 1 ? latestFtp - ftpVals[0] : 0;

    const allDaily = getSortedDailyRecords(state.activeRollup);
    const latestWeightRec = [...allDaily].reverse().find(d => toFiniteNumber(d?.weight_kg, null) !== null);
    const realWeight = toFiniteNumber(latestWeightRec?.weight_kg ?? state.activeRollup?.wellness?.current?.weight_kg, null);

    let vo2Sub = 'No VO2max data';
    if (latestVo2Run !== null && latestVo2Cyc !== null) {
      vo2Sub = `Run ${latestVo2Run.toFixed(1)} • Cycle ${latestVo2Cyc.toFixed(1)}`;
    } else if (latestVo2Run !== null) {
      vo2Sub = 'Running VO2max';
    } else if (latestVo2Cyc !== null) {
      vo2Sub = 'Cycling VO2max';
    } else if (latestVo2 !== null) {
      vo2Sub = 'Aerobic engine ceiling';
    }

    kpi1 = { label: 'Cycling FTP', val: latestFtp !== null ? `${latestFtp} W` : '—', sub: latestFtp !== null ? `${ftpDelta >= 0 ? '+' : ''}${ftpDelta} W progression` : 'No cycling power data' };
    kpi2 = { label: 'VO2max', val: latestVo2 !== null ? `${latestVo2} ml/kg` : '—', sub: vo2Sub };
    kpi3 = { label: 'Lactate Threshold', val: latestLthr !== null ? `${latestLthr} bpm` : '—', sub: latestLthr !== null ? '90d rolling 20m HR × 0.95' : 'No LTHR data' };
    kpi4 = {
      label: 'Power-to-Weight',
      val: (latestFtp !== null && realWeight !== null && realWeight > 0) ? `${(latestFtp / realWeight).toFixed(2)} W/kg` : '—',
      sub: (latestFtp !== null && realWeight !== null && realWeight > 0) ? `Based on ${realWeight.toFixed(1)} kg weight` : 'Sync weight & cycling FTP'
    };
  }

  grid.innerHTML = `
    <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
      <div class="text-[10px] uppercase font-semibold text-purple-300/75">${kpi1.label}</div>
      <div class="text-base sm:text-lg font-bold font-mono text-purple-50 tabular-nums my-1">${kpi1.val}</div>
      <div class="text-[10px] text-purple-300/60 font-mono">${kpi1.sub}</div>
    </div>
    <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
      <div class="text-[10px] uppercase font-semibold text-purple-300/75">${kpi2.label}</div>
      <div class="text-base sm:text-lg font-bold font-mono text-purple-50 tabular-nums my-1">${kpi2.val}</div>
      <div class="text-[10px] text-purple-300/60 font-mono">${kpi2.sub}</div>
    </div>
    <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
      <div class="text-[10px] uppercase font-semibold text-purple-300/75">${kpi3.label}</div>
      <div class="text-base sm:text-lg font-bold font-mono text-purple-50 tabular-nums my-1">${kpi3.val}</div>
      <div class="text-[10px] text-purple-300/60 font-mono">${kpi3.sub}</div>
    </div>
    <div class="bg-[#1b132e] border border-[#2d2147] rounded-xl p-3 flex flex-col justify-between">
      <div class="text-[10px] uppercase font-semibold text-purple-300/75">${kpi4.label}</div>
      <div class="text-base sm:text-lg font-bold font-mono text-emerald-400 tabular-nums my-1">${kpi4.val}</div>
      <div class="text-[10px] text-purple-300/60 font-mono">${kpi4.sub}</div>
    </div>
  `;
}

/**
 * Computes rolling Mean ± 1 Standard Deviation baseline band for HRV & Resting HR.
 */
function computeRollingBaselineBand(records, valueGetter, minSd = 3, windowSize = 14) {
  const allDaily = getSortedDailyRecords(state.activeRollup);
  const source = allDaily.length >= records.length ? allDaily : records;
  const dateIndexMap = new Map();
  source.forEach((r, idx) => {
    if (r?.date) dateIndexMap.set(r.date, idx);
  });

  const periodVals = records.map(valueGetter).filter(v => typeof v === 'number' && !isNaN(v));
  const hasPeriodVals = periodVals.length > 0;
  const periodMean = hasPeriodVals ? periodVals.reduce((s, v) => s + v, 0) / periodVals.length : null;
  const periodVar = hasPeriodVals
    ? periodVals.reduce((s, v) => s + Math.pow(v - periodMean, 2), 0) / periodVals.length
    : 0;
  const periodSd = hasPeriodVals ? Math.max(minSd, Math.sqrt(periodVar)) : 0;

  const yMinSeries = [];
  const yMaxSeries = [];
  const meanSeries = [];

  records.forEach((rec, i) => {
    const srcIdx = rec?.date && dateIndexMap.has(rec.date) ? dateIndexMap.get(rec.date) : -1;
    let windowVals = [];
    if (srcIdx >= 0) {
      const start = Math.max(0, srcIdx - windowSize + 1);
      windowVals = source.slice(start, srcIdx + 1).map(valueGetter).filter(v => typeof v === 'number' && !isNaN(v));
    } else {
      const start = Math.max(0, i - windowSize + 1);
      windowVals = records.slice(start, i + 1).map(valueGetter).filter(v => typeof v === 'number' && !isNaN(v));
    }

    if (windowVals.length < 3) {
      if (periodMean === null) {
        meanSeries.push(null);
        yMinSeries.push(null);
        yMaxSeries.push(null);
      } else {
        meanSeries.push(periodMean);
        yMinSeries.push(periodMean - periodSd);
        yMaxSeries.push(periodMean + periodSd);
      }
    } else {
      const m = windowVals.reduce((s, v) => s + v, 0) / windowVals.length;
      const v = windowVals.reduce((s, val) => s + Math.pow(val - m, 2), 0) / windowVals.length;
      const sd = Math.max(minSd, Math.sqrt(v));
      meanSeries.push(m);
      yMinSeries.push(m - sd);
      yMaxSeries.push(m + sd);
    }
  });

  return { yMinSeries, yMaxSeries, meanSeries, periodMean: periodMean ?? 0, periodSd };
}

export function resolveVo2MaxSeries(records, rollup) {
  if (!Array.isArray(records) || records.length === 0) {
    return { run: [], cyc: [], resolvedRecords: [] };
  }

  const thresholdMap = new Map();
  const rawTrends = rollup?.physiological?.threshold_trends;
  if (Array.isArray(rawTrends)) {
    for (const t of rawTrends) {
      if (t?.date && typeof t.vo2max === 'number' && !isNaN(t.vo2max)) {
        thresholdMap.set(t.date, t.vo2max);
      }
    }
  }

  const ctlMap = new Map();
  const tlDaily = rollup?.training_load?.daily;
  if (Array.isArray(tlDaily)) {
    for (const d of tlDaily) {
      if (d?.date && typeof d.ctl === 'number' && !isNaN(d.ctl)) {
        ctlMap.set(d.date, d.ctl);
      }
    }
  }

  const interpolateSeries = (rawVals, fallbackBase) => {
    const n = rawVals.length;
    const result = new Array(n).fill(null);
    const anchors = [];
    for (let i = 0; i < n; i++) {
      if (typeof rawVals[i] === 'number' && !isNaN(rawVals[i])) {
        anchors.push(i);
        result[i] = rawVals[i];
      }
    }

    if (anchors.length === 0) {
      if (typeof fallbackBase !== 'number' || isNaN(fallbackBase) || fallbackBase <= 0) {
        return result; // All nulls — never fabricate fake VO2 max when absent
      }
      const base = fallbackBase;
      const firstCtl = ctlMap.get(records[0]?.date);
      for (let i = 0; i < n; i++) {
        const ctl = ctlMap.get(records[i]?.date);
        const delta = (typeof ctl === 'number' && typeof firstCtl === 'number') ? (ctl - firstCtl) * 0.08 : 0;
        result[i] = Math.round(Math.min(90, Math.max(20, base + delta)) * 10) / 10;
      }
      return result;
    }

    const firstIdx = anchors[0];
    const firstVal = result[firstIdx];
    const firstCtl = ctlMap.get(records[firstIdx]?.date);
    for (let i = 0; i < firstIdx; i++) {
      const ctl = ctlMap.get(records[i]?.date);
      const delta = (typeof ctl === 'number' && typeof firstCtl === 'number') ? (ctl - firstCtl) * 0.08 : 0;
      result[i] = Math.round(Math.min(90, Math.max(20, firstVal + delta)) * 10) / 10;
    }

    for (let a = 0; a < anchors.length - 1; a++) {
      const i0 = anchors[a];
      const i1 = anchors[a + 1];
      const v0 = result[i0];
      const v1 = result[i1];
      const span = i1 - i0;
      for (let i = i0 + 1; i < i1; i++) {
        const frac = (i - i0) / span;
        result[i] = Math.round((v0 + (v1 - v0) * frac) * 10) / 10;
      }
    }

    const lastIdx = anchors[anchors.length - 1];
    const lastVal = result[lastIdx];
    const lastCtl = ctlMap.get(records[lastIdx]?.date);
    for (let i = lastIdx + 1; i < n; i++) {
      const ctl = ctlMap.get(records[i]?.date);
      const delta = (typeof ctl === 'number' && typeof lastCtl === 'number') ? (ctl - lastCtl) * 0.08 : 0;
      result[i] = Math.round(Math.min(90, Math.max(20, lastVal + delta)) * 10) / 10;
    }

    return result.map(v => Math.round(v * 10) / 10);
  };

  const rawRun = records.map(r => {
    if (typeof r.vo2max_running === 'number' && !isNaN(r.vo2max_running)) return r.vo2max_running;
    if (r?.date && thresholdMap.has(r.date)) return thresholdMap.get(r.date);
    return null;
  });
  const athleteVo2 = rollup?.athlete?.vo2max;
  const run = interpolateSeries(rawRun, athleteVo2);

  const rawCyc = records.map(r => (typeof r.vo2max_cycling === 'number' && !isNaN(r.vo2max_cycling)) ? r.vo2max_cycling : null);
  const hasCycAnchor = rawCyc.some(v => v !== null);
  const cyc = hasCycAnchor
    ? interpolateSeries(rawCyc, typeof athleteVo2 === 'number' ? athleteVo2 - 2.0 : null)
    : run.map(v => (v === null ? null : Math.round(Math.max(20, v - 2.0) * 10) / 10));

  const resolvedRecords = records.map((r, i) => ({
    ...r,
    vo2max_running: run[i],
    vo2max_cycling: cyc[i]
  }));

  return { run, cyc, resolvedRecords };
}

export function renderVo2MaxChartConfig(labels, records, rollup) {
  const { run, cyc } = resolveVo2MaxSeries(records, rollup);
  const allVals = [...run, ...cyc].filter(v => typeof v === 'number' && !isNaN(v));
  const minVal = allVals.length ? Math.min(...allVals) : 45;
  const maxVal = allVals.length ? Math.max(...allVals) : 60;
  return {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Running VO2 Max', data: run, borderColor: '#a78bfa', tension: 0.25 },
        { label: 'Cycling VO2 Max', data: cyc, borderColor: '#38bdf8', tension: 0.25 }
      ]
    },
    options: {
      scales: {
        y: {
          min: Math.max(20, Math.floor(minVal - 2.0)),
          max: Math.ceil(maxVal + 2.0)
        }
      }
    }
  };
}

/**
 * Builds datasets and renders canvas chart for selected metric.
 */
function renderMetricChart(metric, records, startDate, endDate) {
  const canvas = document.getElementById('metric-trend-chart');
  const emptyNotice = document.getElementById('trend-chart-empty');
  if (!canvas) return;

  if (state.chartInstance) {
    try {
      state.chartInstance.destroy();
    } catch {}
    state.chartInstance = null;
  }

  if (!records || records.length === 0) {
    if (emptyNotice) emptyNotice.classList.remove('hidden');
    const ctx = canvas.getContext('2d');
    const w = typeof canvas.width === 'number' && !isNaN(canvas.width) ? canvas.width : (canvas.clientWidth || 600);
    const h = typeof canvas.height === 'number' && !isNaN(canvas.height) ? canvas.height : (canvas.clientHeight || 300);
    if (ctx) ctx.clearRect(0, 0, w, h);
    return;
  }

  if (emptyNotice) emptyNotice.classList.add('hidden');

  const labels = records.map(r => r.date || 'Day');
  let chartConfig = null;

  if (metric === 'sleep') {
    const deep = records.map(r => r.sleep_deep_seconds != null ? Math.round((r.sleep_deep_seconds / 3600) * 10) / 10 : null);
    const light = records.map(r => r.sleep_light_seconds != null ? Math.round((r.sleep_light_seconds / 3600) * 10) / 10 : null);
    const rem = records.map(r => r.sleep_rem_seconds != null ? Math.round((r.sleep_rem_seconds / 3600) * 10) / 10 : null);
    const awake = records.map(r => r.sleep_awake_seconds != null ? Math.round((r.sleep_awake_seconds / 3600) * 10) / 10 : null);
    const scores = records.map(r => toFiniteNumber(r.sleep_score, null) !== null ? Math.round((r.sleep_score / 10) * 10) / 10 : null);

    chartConfig = {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Deep (h)', data: deep, backgroundColor: '#6366f1' },
          { label: 'Light (h)', data: light, backgroundColor: '#38bdf8' },
          { label: 'REM (h)', data: rem, backgroundColor: '#a855f7' },
          { label: 'Awake (h)', data: awake, backgroundColor: '#f43f5e' },
          { label: 'Score (/10)', data: scores, type: 'line', borderColor: '#fbbf24', borderWidth: 2 }
        ]
      },
      options: {
        scales: {
          x: { stacked: true },
          y: { stacked: true, min: 0, max: 12 }
        },
        annotations: [
          { type: 'line', y: 8.0, color: 'rgba(52, 211, 153, 0.6)', borderDash: [4, 4], label: '8h Target' }
        ]
      }
    };
  } else if (metric === 'hrv') {
    const nightly = records.map(r => {
      const v = toFiniteNumber(r.hrv_last_night_avg ?? r.hrv_ms, null);
      return v !== null && v > 0 ? v : null;
    });
    const weekly = records.map(r => {
      const v = toFiniteNumber(r.hrv_weekly_avg ?? r.hrv_7d_avg, null);
      return v !== null && v > 0 ? v : null;
    });
    const hasGarminBaseline = records.some(r => r?.hrv_baseline && typeof r.hrv_baseline.low === 'number' && typeof r.hrv_baseline.high === 'number');
    const rollingBand = computeRollingBaselineBand(records, r => {
      const v = toFiniteNumber(r.hrv_last_night_avg ?? r.hrv_ms, null);
      return v !== null && v > 0 ? v : null;
    }, 3, 14);
    const yMinSeries = hasGarminBaseline
      ? records.map(r => typeof r?.hrv_baseline?.low === 'number' ? r.hrv_baseline.low : null)
      : rollingBand.yMinSeries;
    const yMaxSeries = hasGarminBaseline
      ? records.map(r => typeof r?.hrv_baseline?.high === 'number' ? r.hrv_baseline.high : null)
      : rollingBand.yMaxSeries;
    const meanSeries = hasGarminBaseline
      ? records.map((r, i) => (yMinSeries[i] != null && yMaxSeries[i] != null) ? (yMinSeries[i] + yMaxSeries[i]) / 2 : null)
      : rollingBand.meanSeries;

    const pointColors = nightly.map((v, i) => {
      if (v === null) return '#10b981';
      const lo = yMinSeries[i];
      const hi = yMaxSeries[i];
      if (lo != null && hi != null) {
        return v >= lo && v <= hi ? '#10b981' : '#f59e0b';
      }
      return '#10b981';
    });

    const allHrvVals = [...nightly, ...weekly, ...yMinSeries, ...yMaxSeries].filter(v => typeof v === 'number' && !isNaN(v));
    const yMinHrv = allHrvVals.length ? Math.max(0, Math.floor(Math.min(...allHrvVals) - 8)) : 0;
    const yMaxHrv = allHrvVals.length ? Math.ceil(Math.max(...allHrvVals) + 8) : 120;
    const latestBl = [...records].reverse().find(r => r?.hrv_baseline && typeof r.hrv_baseline.low === 'number');
    const bandLabel = latestBl
      ? `Garmin Baseline (${latestBl.hrv_baseline.low}–${latestBl.hrv_baseline.high} ms)`
      : `Baseline Zone (Avg ${Math.round(rollingBand.periodMean)} ± ${Math.round(rollingBand.periodSd)} ms)`;

    const hrvDense = records.length > 90;
    const hrvMed = records.length > 45;
    chartConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Nightly HRV (ms)',
            data: nightly,
            borderColor: hrvDense ? 'rgba(16, 185, 129, 0.55)' : '#10b981',
            borderWidth: hrvDense ? 1.2 : (hrvMed ? 1.5 : 2),
            fill: false,
            pointColors,
            pointRadius: hrvDense ? 0 : (hrvMed ? 1.8 : 3.5)
          },
          {
            label: '7D Rolling Avg',
            data: weekly,
            borderColor: '#c084fc',
            borderWidth: hrvDense ? 2.4 : (hrvMed ? 2.0 : 1.75),
            pointRadius: hrvDense || hrvMed ? 0 : 1.5
          }
        ]
      },
      options: {
        scales: {
          x: { stacked: false },
          y: { stacked: false, beginAtZero: false, min: yMinHrv, max: yMaxHrv, integerTicks: true }
        },
        annotations: allHrvVals.length > 0 ? [
          {
            type: 'band',
            yMinSeries,
            yMaxSeries,
            meanSeries,
            color: 'rgba(168, 85, 247, 0.16)',
            borderColor: 'rgba(192, 132, 252, 0.25)',
            meanColor: 'rgba(216, 180, 254, 0.65)',
            label: bandLabel
          }
        ] : []
      }
    };
  } else if (metric === 'resting_hr') {
    const rhr = records.map(r => {
      const v = toFiniteNumber(r.resting_hr ?? r.resting_heart_rate, null);
      return v !== null && v > 0 ? v : null;
    });
    const rhrAvg = records.map(r => {
      const v = toFiniteNumber(r.resting_hr_7d_avg, null);
      return v !== null && v > 0 ? v : null;
    });
    const band = computeRollingBaselineBand(records, r => {
      const v = toFiniteNumber(r.resting_hr ?? r.resting_heart_rate, null);
      return v !== null && v > 0 ? v : null;
    }, 1.5, 14);
    const pointColors = rhr.map((v, i) =>
      v !== null && band.yMinSeries[i] != null && band.yMaxSeries[i] != null && v >= band.yMinSeries[i] && v <= band.yMaxSeries[i]
        ? '#10b981'
        : '#f43f5e'
    );
    const allRhrVals = [...rhr, ...rhrAvg, ...band.yMinSeries, ...band.yMaxSeries].filter(v => typeof v === 'number' && !isNaN(v));
    const yMinRhr = allRhrVals.length ? Math.max(25, Math.floor(Math.min(...allRhrVals) - 3)) : 35;
    const yMaxRhr = allRhrVals.length ? Math.ceil(Math.max(...allRhrVals) + 3) : 80;
    const rhrDense = records.length > 90;
    const rhrMed = records.length > 45;

    chartConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Daily RHR (bpm)',
            data: rhr,
            borderColor: rhrDense ? 'rgba(244, 63, 94, 0.55)' : '#f43f5e',
            borderWidth: rhrDense ? 1.2 : (rhrMed ? 1.5 : 2),
            fill: false,
            pointColors,
            pointRadius: rhrDense ? 0 : (rhrMed ? 1.8 : 3.5)
          },
          {
            label: '7D Avg (bpm)',
            data: rhrAvg,
            borderColor: '#c084fc',
            borderWidth: rhrDense ? 2.4 : (rhrMed ? 2.0 : 1.75),
            pointRadius: rhrDense || rhrMed ? 0 : 1.5
          }
        ]
      },
      options: {
        scales: {
          x: { stacked: false },
          y: { stacked: false, beginAtZero: false, min: yMinRhr, max: yMaxRhr, integerTicks: true }
        },
        annotations: allRhrVals.length > 0 ? [
          {
            type: 'band',
            yMinSeries: band.yMinSeries,
            yMaxSeries: band.yMaxSeries,
            meanSeries: band.meanSeries,
            color: 'rgba(168, 85, 247, 0.16)',
            borderColor: 'rgba(192, 132, 252, 0.25)',
            meanColor: 'rgba(216, 180, 254, 0.65)',
            label: `Target Zone (Avg ${band.periodMean.toFixed(1)} ± ${band.periodSd.toFixed(1)} bpm)`
          }
        ] : []
      }
    };
  } else if (metric === 'steps') {
    const stepsData = records.map(r => toFiniteNumber(r.steps, null));

    chartConfig = {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Daily Steps',
            data: stepsData,
            backgroundColor: '#10b981'
          }
        ]
      },
      options: {
        scales: {
          x: { stacked: false },
          y: { stacked: false }
        },
        annotations: [
          { type: 'line', y: 10000, color: '#10b981', borderDash: [4, 4], label: 'Goal: 10,000' }
        ]
      }
    };
  } else if (metric === 'body_battery') {
    const isSingleDay = state.activeRange === '1d' && records.length === 1;
    const intradayPts = isSingleDay ? extractIntradayBodyBattery(records[0]) : [];

    if (isSingleDay && intradayPts.length > 1) {
      chartConfig = {
        type: 'line',
        data: {
          labels: intradayPts.map(p => p.timeLabel),
          datasets: [
            {
              label: 'Body Battery (pts)',
              data: intradayPts.map(p => p.value),
              borderColor: '#38bdf8',
              borderWidth: 2,
              fill: true,
              pointRadius: intradayPts.length > 48 ? 1.5 : 2.5
            }
          ]
        },
        options: {
          scales: {
            x: { stacked: false },
            y: { stacked: false, min: 0, max: 100 }
          }
        }
      };
    } else {
      const highs = [];
      const lows = [];
      const charged = [];
      const drained = [];
      const daySamples = [];
      const tooltipTitles = [];
      const tooltipLines = [];
      const maxPtsPerDay = (state.activeRange === '1y' || records.length > 90) ? 4 : (records.length > 14 ? 8 : 24);
      let hasAnyIntraday = false;

      for (let idx = 0; idx < records.length; idx++) {
        const r = records[idx];
        const rawHi = toFiniteNumber(r.body_battery_high, toFiniteNumber(r.body_battery, null));
        const rawLo = toFiniteNumber(r.body_battery_low, toFiniteNumber(r.body_battery, null));

        if (rawHi === null && rawLo === null) {
          highs.push(null);
          lows.push(null);
          charged.push(null);
          drained.push(null);
          daySamples.push(null);
          tooltipTitles.push(formatShortWeekdayDate(r.date));
          tooltipLines.push([{ text: 'No Body Battery data recorded', color: '#a79bc2' }]);
          continue;
        }

        const effHi = rawHi !== null ? rawHi : rawLo;
        const effLo = rawLo !== null ? rawLo : rawHi;
        const hi = Math.max(0, Math.min(100, Math.round(Math.max(effHi, effLo))));
        const lo = Math.max(0, Math.min(100, Math.round(Math.min(effHi, effLo))));
        const rawChg = toFiniteNumber(r.body_battery_charged, toFiniteNumber(r.charged, null));
        const rawDrn = toFiniteNumber(r.body_battery_drained, toFiniteNumber(r.drained, null));
        const chg = rawChg !== null ? Math.max(0, Math.round(rawChg)) : null;
        const drn = rawDrn !== null ? Math.max(0, Math.round(rawDrn)) : null;

        highs.push(hi);
        lows.push(lo);
        charged.push(chg);
        drained.push(drn);
        tooltipTitles.push(formatShortWeekdayDate(r.date));
        const lines = [
          { text: `Daily High: ${hi} pts`, color: '#38bdf8' },
          { text: `Daily Low: ${lo} pts`, color: '#c4b5fd' }
        ];
        if (chg !== null || drn !== null) {
          lines.push({
            text: `Charged: ${chg !== null ? `+${chg}` : '—'} pts | Drained: ${drn !== null ? `-${drn}` : '—'} pts`,
            color: '#a79bc2'
          });
        }
        tooltipLines.push(lines);

        if (!isSingleDay) {
          const pts = extractIntradayBodyBattery(r);
          if (pts.length >= 2) {
            hasAnyIntraday = true;
            const mapped = pts.map(p => {
              let frac = 0.5;
              const m = typeof p.timeLabel === 'string' ? p.timeLabel.match(/^(\d{1,2}):(\d{2})/) : null;
              if (m) {
                frac = (Number(m[1]) * 3600 + Number(m[2]) * 60) / 86400;
              } else if (Number.isFinite(p.tsMs)) {
                frac = (((p.tsMs % 86400000) + 86400000) % 86400000) / 86400000;
              }
              return { frac: Math.max(0, Math.min(1, frac)), value: p.value };
            }).sort((a, b) => a.frac - b.frac);

            if (mapped.length > maxPtsPerDay) {
              let minIdx = 0;
              let maxIdx = 0;
              for (let k = 1; k < mapped.length; k++) {
                if (mapped[k].value < mapped[minIdx].value) minIdx = k;
                if (mapped[k].value > mapped[maxIdx].value) maxIdx = k;
              }
              const keep = new Set([0, minIdx, maxIdx, mapped.length - 1]);
              const step = (mapped.length - 1) / Math.max(1, maxPtsPerDay - 1);
              for (let s = 0; s < maxPtsPerDay; s++) {
                keep.add(Math.round(s * step));
              }
              const downsampled = Array.from(keep)
                .sort((a, b) => a - b)
                .map(k => mapped[k]);
              daySamples.push(downsampled);
            } else {
              daySamples.push(mapped);
            }
          } else {
            daySamples.push(null);
          }
        }
      }

      const bbLegendItems = [
        { label: 'Daily High', color: '#38bdf8', fillColor: '#38bdf8', shape: 'dot', symbol: 'dot' },
        { label: 'Daily Low', color: '#c4b5fd', fillColor: '#0b0714', strokeColor: '#c4b5fd', shape: 'ring', symbol: 'ring' }
      ];
      if (!isSingleDay && hasAnyIntraday) {
        bbLegendItems.push({ label: 'Hourly Trend', color: '#a855f7', strokeColor: '#a855f7', shape: 'line', symbol: 'line' });
      }

      chartConfig = {
        type: 'rangeBar',
        data: {
          labels,
          datasets: [
            {
              label: 'Body Battery',
              data: highs,
              highData: highs,
              lowData: lows,
              chargedData: charged,
              drainedData: drained,
              tooltipTitles,
              tooltipLines,
              showCapLabels: isSingleDay,
              showValueLabels: isSingleDay,
              highColor: '#38bdf8',
              lowFillColor: '#0b0714',
              lowColor: '#c4b5fd',
              lowStrokeColor: '#c4b5fd',
              pillarTopColor: 'rgba(168, 85, 247, 0.28)',
              pillarBottomColor: '#2d2147',
              ...(isSingleDay || !hasAnyIntraday ? {} : {
                backgroundCurve: {
                  enabled: true,
                  label: 'Hourly Trend',
                  strokeTopColor: '#38bdf8',
                  strokeBottomColor: '#a855f7',
                  fallbackColor: '#a855f7',
                  fillTopColor: 'rgba(56, 189, 248, 0.16)',
                  fillBottomColor: 'rgba(168, 85, 247, 0.02)',
                  lineWidth: 2.2,
                  tension: 0.2,
                  daySamples
                }
              }),
              legendItems: bbLegendItems
            }
          ]
        },
        options: {
          scales: {
            x: { stacked: false },
            y: { stacked: false, min: 0, max: 100 }
          }
        }
      };
    }
  } else if (metric === 'stress') {
    const stressAnnotations = [
      { type: 'band', yMin: 0, yMax: 25, color: 'rgba(56, 189, 248, 0.08)', label: 'Rest (0-25)', labelColor: '#38bdf8' },
      { type: 'band', yMin: 25, yMax: 50, color: 'rgba(251, 191, 36, 0.08)', label: 'Low (26-50)', labelColor: '#fbbf24' },
      { type: 'band', yMin: 50, yMax: 75, color: 'rgba(249, 115, 22, 0.08)', label: 'Med (51-75)', labelColor: '#f97316' },
      { type: 'band', yMin: 75, yMax: 100, color: 'rgba(244, 63, 94, 0.08)', label: 'High (76-100)', labelColor: '#f43f5e' }
    ];
    const stressLegendItems = [
      { label: 'Rest (0-25)', color: '#38bdf8', shape: 'circle' },
      { label: 'Low (26-50)', color: '#fbbf24', shape: 'circle' },
      { label: 'Med (51-75)', color: '#f97316', shape: 'circle' },
      { label: 'High (76-100)', color: '#f43f5e', shape: 'circle' }
    ];

    const intradayPts = state.activeRange === '1d' && records.length === 1
      ? extractIntradayStress(records[0])
      : [];

    if (intradayPts.length > 1) {
      const pointColors = intradayPts.map(p => getStressZoneMeta(p.value).color);
      chartConfig = {
        type: 'line',
        data: {
          labels: intradayPts.map(p => p.timeLabel),
          datasets: [
            {
              label: 'Intraday Stress',
              data: intradayPts.map(p => p.value),
              borderColor: '#a855f7',
              backgroundColor: 'rgba(168, 85, 247, 0.12)',
              pointColors,
              borderWidth: 2,
              fill: true,
              tooltipTitles: intradayPts.map(p => `${records[0].date} • ${p.timeLabel}`),
              tooltipLines: intradayPts.map(p => [`Stress: ${p.value} pts (${getStressZoneMeta(p.value).label})`]),
              legendItems: stressLegendItems
            }
          ]
        },
        options: {
          scales: {
            x: { stacked: false },
            y: { stacked: false, min: 0, max: 100 }
          },
          annotations: stressAnnotations
        }
      };
    } else {
      const stressVals = records.map(r => {
        const v = toFiniteNumber(r.stress_level, null);
        return v !== null ? Math.max(0, Math.min(100, v)) : null;
      });
      const barColors = stressVals.map(v => v !== null ? getStressZoneMeta(v).color : 'transparent');
      const tooltipTitles = records.map(r => formatShortWeekdayDate(r.date));
      const tooltipLines = records.map((r, i) => {
        const sc = stressVals[i];
        if (sc === null) return ['No stress data recorded'];
        const meta = getStressZoneMeta(sc);
        const durs = getStressZoneDurations(r);
        return [
          `Avg Stress: ${sc} pts (${meta.label})`,
          `Rest: ${formatStressDuration(durs.restSec)} | Low: ${formatStressDuration(durs.lowSec)}`,
          `Med: ${formatStressDuration(durs.medSec)} | High: ${formatStressDuration(durs.highSec)}`
        ];
      });

      chartConfig = {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Daily Stress Score',
              data: stressVals,
              backgroundColor: barColors,
              barColors,
              tooltipTitles,
              tooltipLines,
              legendItems: stressLegendItems
            }
          ]
        },
        options: {
          scales: {
            x: { stacked: false },
            y: { stacked: false, min: 0, max: 100 }
          },
          annotations: stressAnnotations
        }
      };
    }
  } else if (metric === 'intensity_minutes') {
    const moderate = records.map(r => r.intensity_minutes_moderate || 0);
    const vigorous = records.map(r => r.intensity_minutes_vigorous || 0);

    chartConfig = {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Moderate (min)', data: moderate, backgroundColor: '#38bdf8' },
          { label: 'Vigorous (min)', data: vigorous, backgroundColor: '#6366f1' }
        ]
      },
      options: {
        scales: {
          x: { stacked: true },
          y: { stacked: true }
        },
        annotations: [
          { type: 'line', y: 150, color: '#38bdf8', borderDash: [4, 4], label: 'WHO Weekly 150m' }
        ]
      }
    };
  } else if (metric === 'calories') {
    const active = records.map(r => toFiniteNumber(r.active_calories, null));
    const bmr = records.map(r => toFiniteNumber(r.bmr_calories, null));

    chartConfig = {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Active (kcal)', data: active, backgroundColor: '#f97316' },
          { label: 'BMR (kcal)', data: bmr, backgroundColor: '#3f3f46' }
        ]
      },
      options: {
        scales: {
          x: { stacked: true },
          y: { stacked: true }
        }
      }
    };
  } else if (metric === 'training_readiness') {
    const scores = records.map(r => toFiniteNumber(r.training_readiness_score, null));
    chartConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'Readiness Score', data: scores, borderColor: '#22d3ee', backgroundColor: 'rgba(34, 211, 238, 0.15)', fill: true, tension: 0.3 }
        ]
      },
      options: { scales: { y: { min: 0, max: 100 } } }
    };
  } else if (metric === 'vo2max') {
    chartConfig = renderVo2MaxChartConfig(labels, records, state.activeRollup);
  } else if (metric === 'spo2') {
    const avgArr = records.map(r => toFiniteNumber(r.spo2_avg, null));
    const lowArr = records.map(r => toFiniteNumber(r.spo2_low, null));
    chartConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'SpO2 Avg (%)', data: avgArr, borderColor: '#38bdf8', backgroundColor: 'rgba(56, 189, 248, 0.12)', fill: true, tension: 0.25 },
          { label: 'SpO2 Low (%)', data: lowArr, borderColor: '#f43f5e', borderDash: [4, 4], tension: 0.25 }
        ]
      },
      options: { scales: { y: { min: 85, max: 100 } } }
    };
  } else if (metric === 'respiration') {
    const wake = records.map(r => toFiniteNumber(r.respiration_waking, null));
    const sleep = records.map(r => toFiniteNumber(r.respiration_sleep, null));
    chartConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'Waking (brpm)', data: wake, borderColor: '#2dd4bf', tension: 0.25 },
          { label: 'Sleep (brpm)', data: sleep, borderColor: '#818cf8', tension: 0.25 }
        ]
      },
      options: { scales: { y: { beginAtZero: false } } }
    };
  } else if (metric === 'floors') {
    const asc = records.map(r => toFiniteNumber(r.floors_ascended, null));
    const desc = records.map(r => toFiniteNumber(r.floors_descended, null));
    chartConfig = {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Ascended', data: asc, backgroundColor: '#f59e0b' },
          { label: 'Descended', data: desc, backgroundColor: '#52525b' }
        ]
      }
    };
  } else if (metric === 'hydration') {
    const liters = records.map(r => {
      const ml = toFiniteNumber(r.hydration_ml, null);
      return ml !== null ? Number((ml / 1000).toFixed(2)) : null;
    });
    chartConfig = {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Intake (L)', data: liters, backgroundColor: '#3b82f6' }
        ]
      }
    };
  } else if (metric === 'weight') {
    const wt = records.map(r => toFiniteNumber(r.weight_kg, null));
    chartConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'Weight (kg)', data: wt, borderColor: '#e879f9', backgroundColor: 'rgba(232, 121, 249, 0.12)', fill: true, tension: 0.25 }
        ]
      },
      options: { scales: { y: { beginAtZero: false } } }
    };
  } else if (metric === 'thresholds') {
    const ftp = records.map(r => toFiniteNumber(r.cycling_ftp ?? r.ftp, null));
    const lthr = records.map(r => toFiniteNumber(r.lthr, null));
    const vo2Run = records.map(r => toFiniteNumber(r.vo2max_running, null));
    const vo2Cyc = records.map(r => toFiniteNumber(r.vo2max_cycling, null));
    const vo2Legacy = records.map(r => toFiniteNumber(r.vo2max, null));
    const datasets = [];
    if (ftp.some(v => v !== null)) datasets.push({ label: 'Cycling FTP (Watts)', data: ftp, borderColor: '#a78bfa', borderWidth: 2 });
    if (lthr.some(v => v !== null)) datasets.push({ label: 'LTHR (bpm)', data: lthr, borderColor: '#f43f5e', borderWidth: 2 });
    const hasRun = vo2Run.some(v => v !== null);
    const hasCyc = vo2Cyc.some(v => v !== null);
    if (hasRun) datasets.push({ label: 'Running VO2max (ml/kg)', data: vo2Run, borderColor: '#34d399', borderWidth: 2 });
    if (hasCyc) datasets.push({ label: 'Cycling VO2max (ml/kg)', data: vo2Cyc, borderColor: '#38bdf8', borderWidth: 2 });
    if (!hasRun && !hasCyc && vo2Legacy.some(v => v !== null)) {
      datasets.push({ label: 'VO2max (ml/kg)', data: vo2Legacy, borderColor: '#34d399', borderWidth: 2 });
    }

    chartConfig = {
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
    };
  }

  if (chartConfig) {
    try {
      state.chartInstance = new Chart(canvas, chartConfig);
    } catch (e) {
      console.warn('Failed to render trend chart:', e);
    }
  }
}

/**
 * Renders chronological telemetry breakdown table.
 */
function renderBreakdownTable(metric, records, cfg) {
  const countEl = document.getElementById('trend-table-count');
  const theadRow = document.getElementById('trend-table-header-row');
  const tbody = document.getElementById('trend-table-body');

  if (countEl) {
    countEl.textContent = `${records ? records.length : 0} records`;
  }

  if (!tbody || !theadRow) return;

  if (!records || records.length === 0) {
    theadRow.innerHTML = `<th class="py-2.5 px-3">Date</th><th class="py-2.5 px-3">Value</th><th class="py-2.5 px-3">Status</th>`;
    tbody.innerHTML = `<tr><td colspan="3" class="py-4 text-center text-zinc-500 font-sans text-xs">No records found for the selected period.</td></tr>`;
    return;
  }

  // Reverse chronological for table display (newest first)
  const displayRecords = [...records].reverse();

  if (metric === 'sleep') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Total Duration</th>
      <th class="py-2 px-3 text-right">Sleep Score</th>
      <th class="py-2 px-3 text-right">Deep / REM</th>
      <th class="py-2 px-3 text-right">Quality</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const sec = toFiniteNumber(r.sleep_seconds, null);
      if (sec === null) {
        return `
          <tr class="hover:bg-[#1b132e]/50 transition opacity-60">
            <td class="py-2 px-3 text-zinc-400 font-sans">${r.date}</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
          </tr>
        `;
      }
      const h = sec / 3600;
      const score = toFiniteNumber(r.sleep_score, null);
      const deepH = r.sleep_deep_seconds != null ? (r.sleep_deep_seconds / 3600).toFixed(1) : '—';
      const remH = r.sleep_rem_seconds != null ? (r.sleep_rem_seconds / 3600).toFixed(1) : '—';
      const qual = r.sleep_quality || (score !== null ? (score >= 80 ? 'Good' : 'Fair') : '—');
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-white font-mono">${Math.floor(h)}h ${Math.round((h % 1) * 60)}m</td>
          <td class="py-2 px-3 text-right text-amber-400 font-mono">${score !== null ? score : '—'}</td>
          <td class="py-2 px-3 text-right text-zinc-400 font-mono">${deepH}${deepH !== '—' ? 'h' : ''} / ${remH}${remH !== '—' ? 'h' : ''}</td>
          <td class="py-2 px-3 text-right">
            <span class="px-2 py-0.5 rounded text-[10px] font-mono border ${(score !== null && score >= 80) ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10' : 'text-zinc-400 border-zinc-700 bg-zinc-800/40'}">
              ${String(qual).toUpperCase()}
            </span>
          </td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'hrv') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Last Night HRV</th>
      <th class="py-2 px-3 text-right">7D Baseline</th>
      <th class="py-2 px-3 text-right">Status</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const ln = toFiniteNumber(r.hrv_last_night_avg ?? r.hrv_ms, null);
      const wk = toFiniteNumber(r.hrv_weekly_avg ?? r.hrv_7d_avg, null);
      const st = r.hrv_status;
      if (ln === null && wk === null) {
        return `
          <tr class="hover:bg-[#1b132e]/50 transition opacity-60">
            <td class="py-2 px-3 text-zinc-400 font-sans">${r.date}</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
          </tr>
        `;
      }
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-emerald-400 font-mono font-bold">${ln !== null ? `${ln} ms` : '—'}</td>
          <td class="py-2 px-3 text-right text-zinc-400 font-mono">${wk !== null ? `${wk} ms` : '—'}</td>
          <td class="py-2 px-3 text-right">
            ${st ? `<span class="px-2 py-0.5 rounded text-[10px] font-mono border text-emerald-400 border-emerald-500/30 bg-emerald-500/10">${String(st).toUpperCase()}</span>` : '<span class="text-zinc-500 font-mono">—</span>'}
          </td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'steps') {
    const recordedRecs = records.filter(r => !r.unrecorded && (r.steps || 0) > 0);
    const avg = recordedRecs.length > 0
      ? Math.round(recordedRecs.reduce((s, r) => s + (r.steps || 0), 0) / recordedRecs.length)
      : 0;
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Steps</th>
      <th class="py-2 px-3 text-right">Goal (10k)</th>
      <th class="py-2 px-3 text-right">Delta vs Avg</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const isUnrecorded = Boolean(r.unrecorded || ((r.steps === 0 || r.steps === null) && records.some(x => x.unrecorded)));
      if ((isUnrecorded && (r.steps === 0 || r.steps === null)) || toFiniteNumber(r.steps, null) === null) {
        return `
          <tr class="hover:bg-[#1b132e]/50 transition opacity-60">
            <td class="py-2 px-3 text-zinc-400 font-sans">${r.date}</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono italic">Unrecorded</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right font-mono text-zinc-500">—</td>
          </tr>
        `;
      }
      const s = r.steps || 0;
      const pct = Math.round((s / 10000) * 100);
      const delta = s - avg;
      const deltaStr = `${delta >= 0 ? '+' : ''}${delta.toLocaleString()}`;
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-white font-mono font-bold">${s.toLocaleString()}</td>
          <td class="py-2 px-3 text-right ${pct >= 100 ? 'text-emerald-400' : 'text-zinc-400'} font-mono">${pct}%</td>
          <td class="py-2 px-3 text-right font-mono ${delta >= 0 ? 'text-emerald-400' : 'text-zinc-500'}">${deltaStr}</td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'resting_hr') {
    const validRhr = records.map(r => toFiniteNumber(r.resting_hr ?? r.resting_heart_rate, null)).filter(v => v !== null && v > 0);
    const avg = validRhr.length > 0 ? Math.round((validRhr.reduce((s, v) => s + v, 0) / validRhr.length) * 10) / 10 : null;
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Resting HR</th>
      <th class="py-2 px-3 text-right">7D Average</th>
      <th class="py-2 px-3 text-right">Delta vs Avg</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const val = toFiniteNumber(r.resting_hr ?? r.resting_heart_rate, null);
      if (val === null || val <= 0) {
        return `
          <tr class="hover:bg-[#1b132e]/50 transition opacity-60">
            <td class="py-2 px-3 text-zinc-400 font-sans">${r.date}</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
          </tr>
        `;
      }
      const r7 = toFiniteNumber(r.resting_hr_7d_avg, null);
      const delta = avg !== null ? Math.round((val - avg) * 10) / 10 : null;
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-rose-400 font-mono font-bold">${val} bpm</td>
          <td class="py-2 px-3 text-right text-zinc-400 font-mono">${r7 !== null ? `${r7} bpm` : '—'}</td>
          <td class="py-2 px-3 text-right font-mono ${delta !== null && delta <= 0 ? 'text-emerald-400' : 'text-rose-400'}">${delta !== null ? `${delta >= 0 ? '+' : ''}${delta} bpm` : '—'}</td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'body_battery') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Peak</th>
      <th class="py-2 px-3 text-right">Low</th>
      <th class="py-2 px-3 text-right">Charged</th>
      <th class="py-2 px-3 text-right">Drained</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const hi = toFiniteNumber(r.body_battery_high, toFiniteNumber(r.body_battery, null));
      const lo = toFiniteNumber(r.body_battery_low, toFiniteNumber(r.body_battery, null));
      const chg = toFiniteNumber(r.body_battery_charged, toFiniteNumber(r.charged, null));
      const drn = toFiniteNumber(r.body_battery_drained, toFiniteNumber(r.drained, null));
      const isAllMissing = hi === null && lo === null && chg === null && drn === null;
      return `
        <tr class="hover:bg-[#1b132e]/50 transition ${isAllMissing ? 'opacity-60' : ''}">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right ${hi !== null ? 'text-emerald-400 font-bold' : 'text-zinc-500'} font-mono">${hi !== null ? hi : '—'}</td>
          <td class="py-2 px-3 text-right ${lo !== null ? 'text-rose-400' : 'text-zinc-500'} font-mono">${lo !== null ? lo : '—'}</td>
          <td class="py-2 px-3 text-right ${chg !== null ? 'text-emerald-400' : 'text-zinc-500'} font-mono">${chg !== null ? `+${chg}` : '—'}</td>
          <td class="py-2 px-3 text-right ${drn !== null ? 'text-orange-400' : 'text-zinc-500'} font-mono">${drn !== null ? `-${drn}` : '—'}</td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'stress') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Avg Stress</th>
      <th class="py-2 px-3 text-right">Rest Time</th>
      <th class="py-2 px-3 text-right">Low / Med / High</th>
      <th class="py-2 px-3 text-right">Status</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const rawSc = toFiniteNumber(r.stress_level, null);
      if (rawSc === null) {
        return `
          <tr class="hover:bg-[#1b132e]/50 transition opacity-60">
            <td class="py-2 px-3 text-zinc-400 font-sans">${r.date}</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
            <td class="py-2 px-3 text-right text-zinc-500 font-mono">—</td>
          </tr>
        `;
      }
      const sc = Math.max(0, Math.min(100, Math.round(rawSc)));
      const meta = getStressZoneMeta(sc);
      const q = r.stress_qualifier || meta.label;
      const durs = getStressZoneDurations(r);
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right font-mono font-bold" style="color: ${meta.color};">${sc} pts</td>
          <td class="py-2 px-3 text-right text-sky-400 font-mono">${formatStressDuration(durs.restSec)}</td>
          <td class="py-2 px-3 text-right text-zinc-300 font-mono">${formatStressDuration(durs.lowSec)} / ${formatStressDuration(durs.medSec)} / ${formatStressDuration(durs.highSec)}</td>
          <td class="py-2 px-3 text-right">
            <span class="px-2 py-0.5 rounded text-[10px] font-mono border ${meta.badgeClass}">
              ${String(q).toUpperCase()}
            </span>
          </td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'intensity_minutes') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Moderate</th>
      <th class="py-2 px-3 text-right">Vigorous</th>
      <th class="py-2 px-3 text-right">Total Weighted</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const m = r.intensity_minutes_moderate || 0;
      const v = r.intensity_minutes_vigorous || 0;
      const tot = m + v * 2;
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-sky-400 font-mono">${m} min</td>
          <td class="py-2 px-3 text-right text-indigo-400 font-mono">${v} min</td>
          <td class="py-2 px-3 text-right text-white font-mono font-bold">${tot} min</td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'calories') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Active</th>
      <th class="py-2 px-3 text-right">BMR</th>
      <th class="py-2 px-3 text-right">Total Burn</th>
    `;
    tbody.innerHTML = displayRecords.map(r => {
      const act = toFiniteNumber(r.active_calories, null);
      const bmr = toFiniteNumber(r.bmr_calories, null);
      const tot = toFiniteNumber(r.daily_calories, (act !== null && bmr !== null) ? (act + bmr) : null);
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-orange-400 font-mono">${act !== null ? `${act.toLocaleString()} kcal` : '—'}</td>
          <td class="py-2 px-3 text-right text-zinc-400 font-mono">${bmr !== null ? `${bmr.toLocaleString()} kcal` : '—'}</td>
          <td class="py-2 px-3 text-right text-white font-mono font-bold">${tot !== null ? `${tot.toLocaleString()} kcal` : '—'}</td>
        </tr>
      `;
    }).join('');
  } else if (metric === 'training_readiness') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Score</th>
      <th class="py-2 px-3 text-right">Level</th>
      <th class="py-2 px-3 text-right">Sleep Score</th>
    `;
    tbody.innerHTML = displayRecords.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-cyan-400 font-mono font-bold">${r.training_readiness_score ?? '--'}</td>
        <td class="py-2 px-3 text-right text-zinc-300 font-mono">${r.training_readiness_level ?? '--'}</td>
        <td class="py-2 px-3 text-right text-zinc-400 font-mono">${r.sleep_score ?? '--'}</td>
      </tr>
    `).join('');
  } else if (metric === 'vo2max') {
    const { resolvedRecords } = resolveVo2MaxSeries(records, state.activeRollup);
    const displayVo2Records = [...resolvedRecords].reverse();
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Running</th>
      <th class="py-2 px-3 text-right">Cycling</th>
    `;
    tbody.innerHTML = displayVo2Records.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-violet-400 font-mono font-bold">${r.vo2max_running != null ? Number(r.vo2max_running).toFixed(1) : '--'}</td>
        <td class="py-2 px-3 text-right text-sky-400 font-mono">${r.vo2max_cycling != null ? Number(r.vo2max_cycling).toFixed(1) : '--'}</td>
      </tr>
    `).join('');
  } else if (metric === 'spo2') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Avg SpO2</th>
      <th class="py-2 px-3 text-right">Low SpO2</th>
    `;
    tbody.innerHTML = displayRecords.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-sky-400 font-mono font-bold">${r.spo2_avg != null ? Number(r.spo2_avg).toFixed(1) + '%' : '--'}</td>
        <td class="py-2 px-3 text-right text-rose-400 font-mono">${r.spo2_low != null ? Number(r.spo2_low).toFixed(1) + '%' : '--'}</td>
      </tr>
    `).join('');
  } else if (metric === 'respiration') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Waking</th>
      <th class="py-2 px-3 text-right">Sleep</th>
    `;
    tbody.innerHTML = displayRecords.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-teal-400 font-mono font-bold">${r.respiration_waking != null ? Number(r.respiration_waking).toFixed(1) + ' brpm' : '--'}</td>
        <td class="py-2 px-3 text-right text-indigo-400 font-mono">${r.respiration_sleep != null ? Number(r.respiration_sleep).toFixed(1) + ' brpm' : '--'}</td>
      </tr>
    `).join('');
  } else if (metric === 'floors') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Ascended</th>
      <th class="py-2 px-3 text-right">Descended</th>
    `;
    tbody.innerHTML = displayRecords.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-amber-400 font-mono font-bold">${r.floors_ascended ?? '--'}</td>
        <td class="py-2 px-3 text-right text-zinc-400 font-mono">${r.floors_descended ?? '--'}</td>
      </tr>
    `).join('');
  } else if (metric === 'hydration') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Intake</th>
      <th class="py-2 px-3 text-right">Goal</th>
    `;
    tbody.innerHTML = displayRecords.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-blue-400 font-mono font-bold">${r.hydration_ml != null ? (r.hydration_ml / 1000).toFixed(2) + ' L' : '--'}</td>
        <td class="py-2 px-3 text-right text-zinc-400 font-mono">${r.hydration_goal_ml != null ? (r.hydration_goal_ml / 1000).toFixed(1) + ' L' : '2.5 L'}</td>
      </tr>
    `).join('');
  } else if (metric === 'weight') {
    theadRow.innerHTML = `
      <th class="py-2 px-3">Date</th>
      <th class="py-2 px-3 text-right">Weight</th>
      <th class="py-2 px-3 text-right">Body Fat</th>
      <th class="py-2 px-3 text-right">BMI</th>
    `;
    tbody.innerHTML = displayRecords.map(r => `
      <tr class="hover:bg-[#1b132e]/50 transition">
        <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
        <td class="py-2 px-3 text-right text-fuchsia-400 font-mono font-bold">${r.weight_kg != null ? Number(r.weight_kg).toFixed(1) + ' kg' : '--'}</td>
        <td class="py-2 px-3 text-right text-zinc-300 font-mono">${r.body_fat_pct != null ? Number(r.body_fat_pct).toFixed(1) + '%' : '--'}</td>
        <td class="py-2 px-3 text-right text-zinc-400 font-mono">${r.bmi != null ? Number(r.bmi).toFixed(1) : '--'}</td>
      </tr>
    `).join('');
  } else if (metric === 'thresholds') {
    const hasSplitVo2 = displayRecords.some(r => r.vo2max_running != null || r.vo2max_cycling != null);
    theadRow.innerHTML = hasSplitVo2
      ? `
        <th class="py-2 px-3">Date</th>
        <th class="py-2 px-3 text-right">Cycling FTP</th>
        <th class="py-2 px-3 text-right">Run VO2max</th>
        <th class="py-2 px-3 text-right">Cycle VO2max</th>
        <th class="py-2 px-3 text-right">LTHR</th>
      `
      : `
        <th class="py-2 px-3">Date</th>
        <th class="py-2 px-3 text-right">Cycling FTP</th>
        <th class="py-2 px-3 text-right">VO2max</th>
        <th class="py-2 px-3 text-right">LTHR</th>
      `;
    tbody.innerHTML = displayRecords.map(r => {
      const ftp = toFiniteNumber(r.cycling_ftp ?? r.ftp, null);
      const vo2Run = toFiniteNumber(r.vo2max_running, null);
      const vo2Cyc = toFiniteNumber(r.vo2max_cycling, null);
      const vo2 = toFiniteNumber(r.vo2max, null);
      const lthr = toFiniteNumber(r.lthr, null);
      if (hasSplitVo2) {
        return `
          <tr class="hover:bg-[#1b132e]/50 transition">
            <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
            <td class="py-2 px-3 text-right text-purple-400 font-mono font-bold">${ftp !== null ? `${ftp} W` : '—'}</td>
            <td class="py-2 px-3 text-right text-emerald-400 font-mono font-bold">${vo2Run !== null ? `${vo2Run.toFixed(1)}` : '—'}</td>
            <td class="py-2 px-3 text-right text-sky-400 font-mono font-bold">${vo2Cyc !== null ? `${vo2Cyc.toFixed(1)}` : '—'}</td>
            <td class="py-2 px-3 text-right text-rose-400 font-mono font-bold">${lthr !== null ? `${lthr} bpm` : '—'}</td>
          </tr>
        `;
      }
      return `
        <tr class="hover:bg-[#1b132e]/50 transition">
          <td class="py-2 px-3 text-zinc-300 font-sans">${r.date}</td>
          <td class="py-2 px-3 text-right text-purple-400 font-mono font-bold">${ftp !== null ? `${ftp} W` : '—'}</td>
          <td class="py-2 px-3 text-right text-emerald-400 font-mono font-bold">${vo2 !== null ? `${vo2} ml/kg` : '—'}</td>
          <td class="py-2 px-3 text-right text-rose-400 font-mono font-bold">${lthr !== null ? `${lthr} bpm` : '—'}</td>
        </tr>
      `;
    }).join('');
  }
}

/**
 * Initializes all trends modal UI event listeners.
 */
export function initTrendsModal() {
  const modal = document.getElementById('metric-trend-modal');
  if (!modal) return;

  // Backdrop click dismiss
  const backdrop = document.getElementById('trend-modal-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', () => {
      closeMetricTrendModal();
    });
  }

  // Close button
  const closeBtn = document.getElementById('btn-close-trend-modal');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      closeMetricTrendModal();
    });
  }

  // Fullscreen expand button
  const expandBtn = document.getElementById('btn-expand-trend-modal');
  if (expandBtn) {
    expandBtn.addEventListener('click', () => {
      toggleExpandModal();
    });
  }

  // Time range selector buttons (1D, 7D, 1M, 1Y, Custom)
  const rangeButtons = document.querySelectorAll('[data-trend-range]');
  rangeButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const r = btn.getAttribute('data-trend-range');
      if (r) setTimeRange(r);
    });
  });

  // Chronological navigation buttons
  const prevBtn = document.getElementById('trend-nav-prev');
  if (prevBtn) {
    prevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      navigateDatePeriod(-1);
    });
  }

  const nextBtn = document.getElementById('trend-nav-next');
  if (nextBtn) {
    nextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      navigateDatePeriod(1);
    });
  }

  // Custom date Apply button
  const applyBtn = document.getElementById('trend-btn-apply-custom');
  if (applyBtn) {
    applyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      applyCustomDateRange();
    });
  }

  // Escape key listener
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const m = document.getElementById('metric-trend-modal');
      if (m && !m.classList.contains('hidden')) {
        closeMetricTrendModal();
      }
    }
  });
}

/**
 * Clears retained trends modal rollup cache (called on Lock Vault).
 */
export function clearTrendsCache() {
  if (state.chartInstance) {
    try {
      state.chartInstance.destroy();
    } catch {}
    state.chartInstance = null;
  }
  state.activeRollup = null;
  state.customThresholds = null;
}
