/**
 * frontend/src/main.js
 * 
 * Application Entry Point, Authentication State Machine, and Dashboard Orchestrator.
 * 
 * Specifications:
 * - Native window.crypto.subtle in-browser decryption
 * - Session caching in sessionStorage (garmin_dash_session_key & garmin_vault_session)
 * - Reload bypass within active session
 * - Three core visualization sections:
 *   1. Endurance & Training Load
 *   2. Physiological Distribution
 *   3. Activity Drill-Down
 */

import { decryptRollupOffThread, terminateCryptoWorker } from './crypto.js';
import { clearIndexedDbCache } from './shard_cache.js';
import {
  saveSession,
  getStoredKey,
  getStoredPayload,
  clearSession
} from './session.js';
import {
  renderKPICards,
  renderWeeklyVolumeChart,
  renderTrainingLoadChart
} from './charts/endurance.js';
import {
  renderHeartRateZoneChart,
  renderPowerZoneChart,
  renderThresholdTrendsChart,
  renderPowerCurveChart
} from './charts/physiological.js';
import {
  renderActivityTable,
  renderTodayActivityBanner,
  setupActivityEventListeners,
  setActivitySportFilter,
  setStreamPackIndex,
  clearActivityCaches,
  openActivityDrawer
} from './charts/activities.js';
import {
  renderBackupVaultExplorer
} from './charts/backup_vault.js';
import {
  renderWellnessDashboard,
  loadWellnessLayout,
  saveWellnessLayout,
  setupWellnessEventListeners,
  clearWellnessCache,
  DEFAULT_WELLNESS_LAYOUT
} from './charts/wellness.js';
import {
  initTrendsModal,
  openMetricTrendModal,
  clearTrendsCache
} from './charts/trends_modal.js';
import {
  initCalendar,
  renderCalendar,
  openCalendarModal,
  closeCalendarModal,
  clearCalendarCache
} from './charts/calendar.js';
import {
  renderPRTrophyCase,
  renderConsistencyHeatmap
} from './charts/achievements.js';
import {
  renderExploreHeatmapView,
  clearGeoHeatmapCache,
  setExploreUnit,
  invalidateExploreMapSize
} from './charts/geo_heatmap.js';

export { openMetricTrendModal, initTrendsModal, openCalendarModal, closeCalendarModal, renderPRTrophyCase, renderConsistencyHeatmap };

const CUSTOMIZATION_STORAGE_KEY = 'garmin_dash_customization';

export const DEFAULT_SECTION_ORDER = [
  'today-activity-section',
  'calendar-section',
  'health-fitness-dashboard',
  'endurance-training-section',
  'physiological-distribution-section',
  'card-activities',
  'card-backup-vault'
];

const SECTION_LABELS = {
  'today-activity-section': "Today's Activities",
  'calendar-section': 'Training & Wellness Calendar',
  'health-fitness-dashboard': 'Health & Fitness',
  'endurance-training-section': 'Endurance & Training Load',
  'physiological-distribution-section': 'Physiological Distribution',
  'card-activities': 'Activity Drill-Down',
  'card-backup-vault': 'Hetzner Multi-Year Backup Vault'
};

function normalizeSectionOrder(order) {
  if (!Array.isArray(order)) return [...DEFAULT_SECTION_ORDER];
  const validSet = new Set(DEFAULT_SECTION_ORDER);
  const seen = new Set();
  const normalized = [];
  for (const id of order) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }
  for (const id of DEFAULT_SECTION_ORDER) {
    if (!seen.has(id)) {
      normalized.push(id);
    }
  }
  return normalized;
}

// Application State
let activeRollup = null;
let activeUnit = 'km'; // 'km' or 'mi'
let activeSportFilter = 'all'; // 'all', 'running', 'cycling', 'strength', etc.
let activeEnduranceRange = null; // null = auto ('6m' on mobile, 'all' on desktop)
let activeCustomization = {
  wellness_layout: JSON.parse(JSON.stringify(DEFAULT_WELLNESS_LAYOUT)),
  hidden_cards: [],
  section_order: [...DEFAULT_SECTION_ORDER],
  thresholds: {
    max_hr: null,
    lthr: null,
    cycling_ftp: null
  }
};

/**
 * Safely loads customization preferences from localStorage/sessionStorage.
 * @returns {object}
 */
export function loadCustomizationPreferences() {
  try {
    const store = typeof localStorage !== 'undefined' ? localStorage : (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
    if (!store) return activeCustomization;
    const raw = store.getItem(CUSTOMIZATION_STORAGE_KEY);
    if (!raw) return activeCustomization;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      activeCustomization = {
        wellness_layout: loadWellnessLayout(),
        hidden_cards: Array.isArray(parsed.hidden_cards) ? parsed.hidden_cards : [],
        section_order: normalizeSectionOrder(parsed.section_order),
        thresholds: {
          max_hr: Number(parsed.thresholds?.max_hr) > 0 ? Number(parsed.thresholds.max_hr) : null,
          lthr: Number(parsed.thresholds?.lthr) > 0 ? Number(parsed.thresholds.lthr) : null,
          cycling_ftp: Number(parsed.thresholds?.cycling_ftp) > 0 ? Number(parsed.thresholds.cycling_ftp) : null
        }
      };
    }
  } catch (e) {
    // Graceful recovery from corrupted localStorage
  }
  return activeCustomization;
}

/**
 * Saves customization preferences to localStorage/sessionStorage.
 */
function saveCustomizationPreferences() {
  try {
    const store = typeof localStorage !== 'undefined' ? localStorage : (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
    if (store) {
      store.setItem(CUSTOMIZATION_STORAGE_KEY, JSON.stringify(activeCustomization));
    }
  } catch (e) {
    // Ignore storage quota errors
  }
}

/**
 * Applies card visibility preferences to DOM elements without removing required DOM nodes.
 */
function applyCardVisibility() {
  const configurableCards = [
    'card-weekly-volume',
    'card-training-load',
    'card-hr-zone',
    'card-power-zone',
    'card-power-curve',
    'card-threshold-trends',
    'card-backup-vault'
  ];
  const hiddenSet = new Set(activeCustomization.hidden_cards || []);
  configurableCards.forEach(cardId => {
    const el = document.getElementById(cardId);
    if (!el) return;
    if (hiddenSet.has(cardId)) {
      el.classList.add('hidden');
    } else {
      el.classList.remove('hidden');
    }
  });
}

/**
 * Reorders direct child sections inside #dashboard-main according to activeCustomization.section_order
 * and applies section-level visibility.
 */
export function applySectionOrder() {
  const dashboardMain = document.getElementById('dashboard-main');
  if (!dashboardMain || typeof dashboardMain.appendChild !== 'function') return;

  const order = normalizeSectionOrder(activeCustomization.section_order);
  const hiddenSet = new Set(activeCustomization.hidden_cards || []);

  order.forEach(sectionId => {
    const el = document.getElementById(sectionId);
    if (!el) return;
    if (el.parentNode === dashboardMain) {
      dashboardMain.appendChild(el);
    }
    if (sectionId !== 'today-activity-section') {
      if (hiddenSet.has(sectionId)) {
        el.classList.add('hidden');
      } else {
        el.classList.remove('hidden');
      }
    }
  });
}

/**
 * Dynamically populates sport filter buttons for any additional sports present in activities.
 * @param {Array} activities
 */
function syncDynamicSportFilterButtons(activities) {
  const filterBar = document.getElementById('sport-filter-bar');
  if (!filterBar) return;

  // Remove previously injected dynamic sport buttons
  const existingDynamic = filterBar.querySelectorAll ? filterBar.querySelectorAll('[data-dynamic-sport]') : [];
  existingDynamic.forEach(btn => btn.remove());

  const coreSports = new Set([
    'all', 'cycling', 'cycle', 'running', 'run',
    'walking', 'walk', 'hiking', 'hike', 'strength', 'weights'
  ]);
  const extraSports = new Set();
  for (const act of activities || []) {
    const sp = String(act.sport || '').toLowerCase().trim();
    if (sp && !coreSports.has(sp) && !sp.startsWith('unknownenumvalue')) {
      extraSports.add(sp);
    }
  }

  Array.from(extraSports).sort().forEach(sp => {
    const btn = document.createElement('button');
    btn.id = `filter-btn-dyn-${sp}`;
    btn.setAttribute('data-dynamic-sport', sp);
    btn.className = 'shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition';
    btn.textContent = sp.charAt(0).toUpperCase() + sp.slice(1).replace(/_/g, ' ');
    btn.addEventListener('click', () => updateSportFilter(sp));
    filterBar.appendChild(btn);
  });
}

/**
 * Fetches the binary data.enc payload from static root.
 * @returns {Promise<ArrayBuffer>}
 */
async function fetchEncryptedData() {
  const candidates = ['./data.enc', 'data.enc', '/data.enc'];
  for (const url of candidates) {
    try {
      const resp = await fetch(url, { cache: 'no-store' });
      if (resp.ok) {
        return await resp.arrayBuffer();
      }
    } catch (e) {
      // Continue to next candidate
    }
  }
  throw new Error('Encrypted payload data.enc could not be retrieved from static host.');
}

/**
 * Renders all dashboard sections with the decrypted data.
 * @param {object} rollup
 */
function safeRender(sectionName, fn) {
  try {
    fn();
  } catch (err) {
    console.error(`[garmin-dash] Failed rendering ${sectionName}:`, err);
  }
}

let modalHeatmapRenderedForRollup = null;

function renderCalendarModalHeatmap() {
  if (!activeRollup || modalHeatmapRenderedForRollup === activeRollup) return;
  const modalHeatmapEl = document.getElementById('calendar-modal-heatmap-card');
  if (!modalHeatmapEl) return;
  modalHeatmapRenderedForRollup = activeRollup;
  renderConsistencyHeatmap(activeRollup, modalHeatmapEl, {
    onSelectDate: (dateStr) => {
      const calBtn = document.querySelector(`[data-cal-date="${dateStr}"]`);
      if (calBtn) calBtn.click();
    }
  });
}

function setupLazyModalHeatmapListener() {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  const triggerIds = ['btn-header-calendar', 'btn-open-calendar-modal'];
  triggerIds.forEach((id) => {
    const btn = document.getElementById(id);
    if (btn && !btn._lazyHeatmapBound) {
      btn._lazyHeatmapBound = true;
      btn.addEventListener('click', () => renderCalendarModalHeatmap());
    }
  });
  if (!document._lazyHeatmapClickBound) {
    document._lazyHeatmapClickBound = true;
    document.addEventListener('click', (e) => {
      if (e?.target && typeof e.target.closest === 'function' && e.target.closest('[data-open-calendar="true"]')) {
        renderCalendarModalHeatmap();
      }
    });
  }
}

function renderDashboard(rollup) {
  if (!rollup) return;
  activeRollup = rollup;
  modalHeatmapRenderedForRollup = null;

  // Register packed stream byte-range index, per-year DEKs, and AAD version
  setStreamPackIndex(rollup.stream_pack_index || {}, {
    stream_pack_keys: rollup.stream_pack_keys,
    aad_version: rollup.aad_version
  });

  safeRender('preferences', () => {
    loadCustomizationPreferences();
    applyCardVisibility();
    applySectionOrder();
    syncDynamicSportFilterButtons(rollup.activities || []);
  });

  // 0a. Today's / Latest Activity Hero Banner (top of homepage)
  safeRender('today-activity-banner', () => renderTodayActivityBanner(rollup.activities || [], activeUnit));

  // 0a-2. Training & Wellness Calendar (Inline + Modal)
  safeRender('calendar', () => {
    initCalendar({ onOpenMetricTrend: openMetricTrendModal });
    renderCalendar(rollup, activeUnit);
  });

  // 0a-3. Personal Records Trophy Case & 365-Day Consistency Heatmap (render modal heatmap lazily)
  safeRender('achievements', () => {
    renderPRTrophyCase(rollup, activeUnit);
    renderConsistencyHeatmap(rollup, null, {
      onSelectDate: (dateStr) => {
        const calBtn = document.querySelector(`[data-cal-date="${dateStr}"]`);
        if (calBtn) calBtn.click();
      }
    });
    const calModal = document.getElementById('calendar-modal');
    if (calModal && !calModal.classList.contains('hidden')) {
      renderCalendarModalHeatmap();
    }
  });

  // 0b. Health & Fitness Dashboard (Garmin Connect Web Layout: In Focus & At a Glance)
  safeRender('wellness-dashboard', () => renderWellnessDashboard(rollup));

  // 1. KPI Cards (reacts to active unit and sport filter)
  safeRender('kpi-cards', () => renderKPICards(rollup, activeUnit, activeSportFilter));

  // 2. Endurance & Training Load
  safeRender('endurance-charts', () => {
    const range = getEffectiveEnduranceRange();
    syncEnduranceRangeUI(range);
    renderWeeklyVolumeChart(rollup, activeUnit, activeSportFilter, range);
    renderTrainingLoadChart(rollup, range);
  });

  // 3. Physiological Distribution (respecting custom HR / Cycling FTP thresholds)
  safeRender('physiological-charts', () => {
    renderHeartRateZoneChart(rollup, activeCustomization.thresholds);
    renderPowerZoneChart(rollup, activeCustomization.thresholds);
    renderThresholdTrendsChart(rollup, activeCustomization.thresholds);
    renderPowerCurveChart(rollup);
  });

  // 4. Activity Drill-Down
  safeRender('activity-table', () => {
    renderActivityTable(rollup.activities || [], activeUnit);
    setActivitySportFilter(activeSportFilter);
  });

  // 5. Multi-Year Hetzner Backup Vault Explorer
  safeRender('backup-vault', () => {
    renderBackupVaultExplorer(rollup, year => {
      if (isMobileViewport()) {
        setMobileActivitiesSubtab('workouts');
        setMobileTab('activities');
      }
      const searchInput = document.getElementById('activity-search');
      if (searchInput) {
        searchInput.value = String(year);
        searchInput.dispatchEvent(new Event('input'));
        const tableEl = document.getElementById('card-activities') || document.getElementById('activity-table');
        if (tableEl && typeof tableEl.scrollIntoView === 'function') {
          tableEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  });
}

/**
 * Transitions UI into unlocked state and displays dashboard.
 * @param {object} rollup
 */
function showDashboard(rollup) {
  const modal = document.getElementById('passphrase-modal');
  const dashboard = document.getElementById('dashboard-content');
  const errorBanner = document.getElementById('auth-error-message');

  if (modal) {
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
  }

  if (errorBanner) {
    errorBanner.classList.add('hidden');
  }

  if (dashboard) {
    dashboard.classList.remove('hidden');
    dashboard.setAttribute('aria-hidden', 'false');
  }

  renderDashboard(rollup);
}

/**
 * Transitions UI into locked state and displays password modal.
 */
function showModal() {
  const modal = document.getElementById('passphrase-modal');
  const dashboard = document.getElementById('dashboard-content');
  const input = document.getElementById('passphrase-input');
  const errorBanner = document.getElementById('auth-error-message');

  if (dashboard) {
    dashboard.classList.add('hidden');
    dashboard.setAttribute('aria-hidden', 'true');
  }

  if (errorBanner) {
    errorBanner.classList.add('hidden');
  }

  if (modal) {
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    modal.classList.remove('shake');
  }

  if (input) {
    input.value = '';
    input.removeAttribute('aria-invalid');
    input.focus();
  }
}

/**
 * Displays authentication error with shake animation.
 * @param {string} msg
 */
function showAuthError(msg) {
  const modal = document.getElementById('passphrase-modal');
  const modalContainer = modal ? modal.querySelector('.modal-card') || modal : null;
  const errorBanner = document.getElementById('auth-error-message');
  const input = document.getElementById('passphrase-input');

  if (errorBanner) {
    errorBanner.textContent = msg || 'Authentication failed. Invalid passphrase or corrupted data.';
    errorBanner.classList.remove('hidden');
  }

  if (input) {
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    input.select();
  }

  if (modalContainer) {
    modalContainer.classList.remove('shake');
    // Force DOM reflow to re-trigger animation
    void modalContainer.offsetWidth;
    modalContainer.classList.add('shake');
  }
}

/**
 * Handles Passphrase Submission.
 * @param {Event} e
 */
async function handlePassphraseSubmit(e) {
  if (e) e.preventDefault();

  const input = document.getElementById('passphrase-input');
  const submitBtn = document.getElementById('passphrase-submit');
  const passphrase = input ? input.value : '';

  if (!passphrase) {
    showAuthError('Please enter master passphrase.');
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Decrypting...';
  }

  try {
    const wireData = await fetchEncryptedData();
    const { payload, rawKeyBase64 } = await decryptRollupOffThread(wireData, passphrase);

    // Save session in sessionStorage
    saveSession(rawKeyBase64, payload);

    // Display dashboard
    showDashboard(payload);
  } catch (err) {
    console.error('Decryption failed:', err);
    showAuthError('Authentication failed. Invalid passphrase or corrupted data.');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Unlock Vault';
    }
  }
}

let isExploreViewOpen = false;
let activeMobileTab = 'home';
let lastNonExploreMobileTab = 'home';
let activeMobileActivitiesSubtab = 'workouts';

export function isMobileViewport() {
  return typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 768;
}

function updateMobileNavUI(tab) {
  if (typeof document === 'undefined') return;
  const nav = document.getElementById('mobile-bottom-nav');
  if (!nav || !nav.querySelectorAll) return;
  nav.querySelectorAll('[data-mobile-nav]').forEach(btn => {
    const t = btn.getAttribute('data-mobile-nav');
    const isActive = t === tab;
    const indicator = btn.querySelector ? btn.querySelector('.mobile-nav-indicator') : null;
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
      btn.classList.remove('text-zinc-400');
      btn.classList.add(t === 'explore' ? 'text-amber-300' : 'text-purple-300');
      if (indicator) indicator.classList.remove('hidden');
    } else {
      btn.removeAttribute('aria-current');
      btn.classList.remove('text-purple-300', 'text-amber-300');
      btn.classList.add('text-zinc-400');
      if (indicator) indicator.classList.add('hidden');
    }
  });
}

export function setMobileActivitiesSubtab(subtab) {
  const valid = ['workouts', 'calendar', 'records'].includes(subtab) ? subtab : 'workouts';
  activeMobileActivitiesSubtab = valid;
  if (typeof document !== 'undefined' && document.body) {
    document.body.setAttribute('data-mobile-activities-subtab', valid);
    const subnav = document.getElementById('mobile-activities-subnav');
    if (subnav && subnav.querySelectorAll) {
      subnav.querySelectorAll('[data-mobile-subtab]').forEach(btn => {
        const isAct = btn.getAttribute('data-mobile-subtab') === valid;
        btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
        if (isAct) {
          btn.className = 'min-h-[40px] rounded-lg text-xs font-semibold bg-[#2d2147] text-white border border-purple-500/40 transition';
        } else {
          btn.className = 'min-h-[40px] rounded-lg text-xs font-medium text-zinc-400 transition';
        }
      });
    }
  }
  if (valid === 'calendar' && activeRollup) {
    const inlineBody = document.getElementById('calendar-inline-body');
    if (inlineBody && (!inlineBody.innerHTML || inlineBody.innerHTML.trim() === '')) {
      renderCalendar(activeRollup, activeUnit);
    }
  }
}

export function setMobileTab(tab) {
  const valid = ['home', 'activities', 'analytics', 'explore', 'vault'].includes(tab) ? tab : 'home';
  activeMobileTab = valid;
  if (valid !== 'explore') {
    lastNonExploreMobileTab = valid;
  }

  if (typeof document !== 'undefined' && document.body) {
    document.body.setAttribute('data-mobile-tab', valid === 'explore' ? lastNonExploreMobileTab : valid);
  }
  updateMobileNavUI(valid === 'vault' ? 'home' : valid);

  if (valid === 'explore') {
    openExploreView();
    return;
  }

  if (isExploreViewOpen) {
    closeExploreView(true);
  }

  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }

  if (valid === 'analytics' && activeRollup) {
    const rerenderAnalytics = () => {
      const range = getEffectiveEnduranceRange();
      syncEnduranceRangeUI(range);
      safeRender('endurance-charts', () => {
        renderWeeklyVolumeChart(activeRollup, activeUnit, activeSportFilter, range);
        renderTrainingLoadChart(activeRollup, range);
      });
      safeRender('physiological-charts', () => {
        renderHeartRateZoneChart(activeRollup, activeCustomization.thresholds);
        renderPowerZoneChart(activeRollup, activeCustomization.thresholds);
        renderThresholdTrendsChart(activeRollup, activeCustomization.thresholds);
        renderPowerCurveChart(activeRollup);
      });
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(rerenderAnalytics);
    } else {
      rerenderAnalytics();
    }
  }
}

export function getEffectiveEnduranceRange() {
  if (activeEnduranceRange) return activeEnduranceRange;
  return isMobileViewport() ? '6m' : 'all';
}

function syncEnduranceRangeUI(range) {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('endurance-range-bar');
  if (!bar || !bar.querySelectorAll) return;
  bar.querySelectorAll('[data-endurance-range]').forEach(btn => {
    const isAct = btn.getAttribute('data-endurance-range') === range;
    if (isAct) {
      btn.className = 'px-2.5 py-1.5 sm:py-1 rounded-lg text-xs font-semibold bg-[#2d2147] text-white border border-purple-500/40 shadow-sm transition';
    } else {
      btn.className = 'px-2.5 py-1.5 sm:py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition';
    }
  });
}

export function updateEnduranceRange(range) {
  const valid = ['3m', '6m', '1y', 'all'].includes(range) ? range : 'all';
  activeEnduranceRange = valid;
  syncEnduranceRangeUI(valid);
  if (activeRollup) {
    renderWeeklyVolumeChart(activeRollup, activeUnit, activeSportFilter, valid);
    renderTrainingLoadChart(activeRollup, valid);
  }
}

export function openMobileSettingsSheet() {
  const sheet = document.getElementById('mobile-settings-sheet');
  if (!sheet) return;
  sheet.classList.remove('hidden');
  sheet.setAttribute('aria-hidden', 'false');
  if (typeof document !== 'undefined' && document.body && document.body.style) {
    document.body.style.overflow = 'hidden';
  }
}

export function closeMobileSettingsSheet() {
  const sheet = document.getElementById('mobile-settings-sheet');
  if (!sheet) return;
  sheet.classList.add('hidden');
  sheet.setAttribute('aria-hidden', 'true');
  if (typeof document !== 'undefined' && document.body && document.body.style && !isExploreViewOpen) {
    document.body.style.overflow = '';
  }
}

/**
 * Switches to the Explore / Geo Heatmap view and lazily decrypts geo_heatmap.enc on demand.
 */
export async function openExploreView() {
  const dashboardMain = document.getElementById('dashboard-main');
  const exploreView = document.getElementById('explore-map-view');
  const exploreBtn = document.getElementById('btn-header-explore');

  isExploreViewOpen = true;
  updateMobileNavUI('explore');
  if (dashboardMain) dashboardMain.classList.add('hidden');
  if (exploreView) exploreView.classList.remove('hidden');
  if (typeof document !== 'undefined' && document.body && document.body.style) {
    document.body.style.overflow = 'hidden';
  }
  if (exploreBtn) {
    exploreBtn.classList.add('border-amber-500/50', 'bg-amber-500/15', 'text-amber-200');
  }

  if (activeRollup) {
    await renderExploreHeatmapView(activeRollup, {
      unit: activeUnit,
      onOpenActivity: (act) => openActivityDrawer(act, activeUnit)
    });
    invalidateExploreMapSize();
  }
}

/**
 * Returns from the Explore / Geo Heatmap view back to the main dashboard.
 */
export function closeExploreView(skipTabRestore = false) {
  const dashboardMain = document.getElementById('dashboard-main');
  const exploreView = document.getElementById('explore-map-view');
  const exploreBtn = document.getElementById('btn-header-explore');

  isExploreViewOpen = false;
  if (exploreView) exploreView.classList.add('hidden');
  if (dashboardMain) dashboardMain.classList.remove('hidden');
  if (typeof document !== 'undefined' && document.body && document.body.style) {
    document.body.style.overflow = '';
  }
  if (exploreBtn) {
    exploreBtn.classList.remove('border-amber-500/50', 'bg-amber-500/15', 'text-amber-200');
  }
  if (!skipTabRestore) {
    activeMobileTab = lastNonExploreMobileTab || 'home';
    if (typeof document !== 'undefined' && document.body) {
      document.body.setAttribute('data-mobile-tab', activeMobileTab);
    }
    updateMobileNavUI(activeMobileTab === 'vault' ? 'home' : activeMobileTab);
  }
}

/**
 * Locks the dashboard and clears all session state, in-memory caches, worker, and IndexedDB.
 */
export async function handleLockVault() {
  clearSession();
  activeRollup = null;
  modalHeatmapRenderedForRollup = null;
  closeMobileSettingsSheet();
  closeExploreView();
  clearGeoHeatmapCache();
  clearActivityCaches();
  clearWellnessCache();
  clearCalendarCache();
  clearTrendsCache();
  terminateCryptoWorker();
  renderTodayActivityBanner([], activeUnit);
  showModal();
  await clearIndexedDbCache();
}

/**
 * Updates sport filter styling and re-renders relevant sections.
 * @param {string} sport
 */
function updateSportFilter(sport) {
  activeSportFilter = sport;

  const buttonMap = [
    { id: 'filter-btn-all', match: ['all'] },
    { id: 'filter-btn-cycling', match: ['cycling', 'cycle'] },
    { id: 'filter-btn-running', match: ['running', 'run'] },
    { id: 'filter-btn-walking', match: ['walking', 'walk'] },
    { id: 'filter-btn-hiking', match: ['hiking', 'hike'] },
    { id: 'filter-btn-strength', match: ['strength', 'weights'] },
    { id: 'filter-btn-weights', match: ['strength', 'weights'] }
  ];

  const normalized = (sport || 'all').toLowerCase();

  buttonMap.forEach(({ id, match }) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const isAlias = id === 'filter-btn-weights';
    if (isAlias) {
      btn.className = 'hidden';
      return;
    }
    if (match.includes(normalized)) {
      btn.className = 'shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#2d2147] text-white border border-purple-500/40 shadow-sm';
    } else {
      btn.className = 'shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-medium text-purple-300/75 hover:text-white transition-colors';
    }
  });

  const filterBar = document.getElementById('sport-filter-bar');
  if (filterBar && filterBar.querySelectorAll) {
    filterBar.querySelectorAll('[data-dynamic-sport]').forEach(btn => {
      const sp = btn.getAttribute('data-dynamic-sport');
      if (sp === normalized) {
        btn.className = 'shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#2d2147] text-white border border-purple-500/40 shadow-sm';
      } else {
        btn.className = 'shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-medium text-purple-300/75 hover:text-white transition-colors';
      }
    });
  }

  if (activeRollup) {
    renderKPICards(activeRollup, activeUnit, activeSportFilter);
    renderWeeklyVolumeChart(activeRollup, activeUnit, activeSportFilter, getEffectiveEnduranceRange());
    setActivitySportFilter(activeSportFilter);
  }
}

/**
 * Sets up the Customize Dashboard & Thresholds modal interactions.
 */
function setupCustomizationModalListeners() {
  const openBtn = document.getElementById('btn-customize-dashboard');
  const closeBtn = document.getElementById('btn-close-customize');
  const saveBtn = document.getElementById('btn-save-customize');
  const resetBtn = document.getElementById('btn-reset-customize');
  const modal = document.getElementById('customize-modal');

  if (!modal) return;

  const syncModalFields = () => {
    loadCustomizationPreferences();
    const hiddenSet = new Set(activeCustomization.hidden_cards || []);
    if (modal.querySelectorAll) {
      modal.querySelectorAll('[data-card-target]').forEach(cb => {
        const cardId = cb.getAttribute('data-card-target');
        cb.checked = !hiddenSet.has(cardId);
      });

      const layout = activeCustomization.wellness_layout || loadWellnessLayout();
      modal.querySelectorAll('[data-wellness-select]').forEach(sel => {
        const metric = sel.getAttribute('data-wellness-select');
        if (layout.in_focus?.includes(metric)) {
          sel.value = 'in_focus';
        } else if (layout.hidden?.includes(metric)) {
          sel.value = 'hidden';
        } else {
          sel.value = 'at_a_glance';
        }
      });
    }
    const maxHrInput = document.getElementById('input-custom-max-hr');
    const lthrInput = document.getElementById('input-custom-lthr');
    const ftpInput = document.getElementById('input-custom-ftp');

    if (maxHrInput) maxHrInput.value = activeCustomization.thresholds?.max_hr || '';
    if (lthrInput) lthrInput.value = activeCustomization.thresholds?.lthr || '';
    if (ftpInput) ftpInput.value = activeCustomization.thresholds?.cycling_ftp || '';

    const sectionOrderList = document.getElementById('customize-section-order-list');
    if (sectionOrderList) {
      let draftOrder = normalizeSectionOrder(activeCustomization.section_order);
      const hiddenDraft = new Set(activeCustomization.hidden_cards || []);

      const renderSectionOrderRows = () => {
        sectionOrderList.innerHTML = '';
        draftOrder.forEach((sectionId, idx) => {
          const row = document.createElement('div');
          row.className = 'flex items-center justify-between p-2 rounded-lg bg-[#1b132e]/60 border border-[#2d2147]';
          row.setAttribute('data-section-id', sectionId);

          const label = document.createElement('label');
          label.className = 'flex items-center space-x-2.5 cursor-pointer flex-1';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.setAttribute('data-section-visible', sectionId);
          cb.checked = !hiddenDraft.has(sectionId);
          cb.className = 'rounded border-zinc-700 bg-zinc-900 text-emerald-500';
          cb.addEventListener('change', () => {
            if (cb.checked) hiddenDraft.delete(sectionId);
            else hiddenDraft.add(sectionId);
          });
          const span = document.createElement('span');
          span.className = 'text-zinc-200';
          span.textContent = SECTION_LABELS[sectionId] || sectionId;
          label.appendChild(cb);
          label.appendChild(span);

          const btns = document.createElement('div');
          btns.className = 'flex items-center space-x-1';

          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.textContent = '↑';
          upBtn.disabled = idx === 0;
          upBtn.className = 'px-2 py-0.5 rounded bg-[#130d21] border border-[#3b2b5e] text-zinc-300 hover:text-white disabled:opacity-30';
          upBtn.addEventListener('click', () => {
            if (idx > 0) {
              [draftOrder[idx - 1], draftOrder[idx]] = [draftOrder[idx], draftOrder[idx - 1]];
              renderSectionOrderRows();
            }
          });

          const downBtn = document.createElement('button');
          downBtn.type = 'button';
          downBtn.textContent = '↓';
          downBtn.disabled = idx === draftOrder.length - 1;
          downBtn.className = 'px-2 py-0.5 rounded bg-[#130d21] border border-[#3b2b5e] text-zinc-300 hover:text-white disabled:opacity-30';
          downBtn.addEventListener('click', () => {
            if (idx < draftOrder.length - 1) {
              [draftOrder[idx], draftOrder[idx + 1]] = [draftOrder[idx + 1], draftOrder[idx]];
              renderSectionOrderRows();
            }
          });

          btns.appendChild(upBtn);
          btns.appendChild(downBtn);
          row.appendChild(label);
          row.appendChild(btns);
          sectionOrderList.appendChild(row);
        });
      };

      renderSectionOrderRows();
    }
  };

  const openCustomizeModal = (event) => {
    if (event?.defaultPrevented) return;
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    syncModalFields();
    modal.classList.remove('hidden');
  };

  if (openBtn) {
    openBtn.addEventListener('click', openCustomizeModal);
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('garmin-dash:open-customize', openCustomizeModal);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('garmin-dash:open-customize', openCustomizeModal);
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      modal.classList.add('hidden');
    });
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', () => {
      const hidden = [];
      if (modal.querySelectorAll) {
        modal.querySelectorAll('[data-card-target]').forEach(cb => {
          const cardId = cb.getAttribute('data-card-target');
          if (!cb.checked && cardId) {
            hidden.push(cardId);
          }
        });
      }

      const newWellnessLayout = { in_focus: [], at_a_glance: [], hidden: [] };
      if (modal.querySelectorAll) {
        modal.querySelectorAll('[data-wellness-select]').forEach(sel => {
          const metric = sel.getAttribute('data-wellness-select');
          const val = sel.value;
          if (metric && newWellnessLayout[val]) {
            newWellnessLayout[val].push(metric);
          }
        });
      }
      if (newWellnessLayout.in_focus.length === 0 && newWellnessLayout.at_a_glance.length === 0) {
        newWellnessLayout.in_focus = activeCustomization.wellness_layout?.in_focus || [...DEFAULT_WELLNESS_LAYOUT.in_focus];
        newWellnessLayout.at_a_glance = activeCustomization.wellness_layout?.at_a_glance || [...DEFAULT_WELLNESS_LAYOUT.at_a_glance];
      }

      const maxHrVal = Number(document.getElementById('input-custom-max-hr')?.value || 0);
      const lthrVal = Number(document.getElementById('input-custom-lthr')?.value || 0);
      const ftpVal = Number(document.getElementById('input-custom-ftp')?.value || 0);

      const sectionOrderList = document.getElementById('customize-section-order-list');
      const newSectionOrder = [];
      if (sectionOrderList && sectionOrderList.querySelectorAll) {
        sectionOrderList.querySelectorAll('[data-section-id]').forEach(row => {
          const sid = row.getAttribute('data-section-id');
          if (sid) newSectionOrder.push(sid);
        });
        sectionOrderList.querySelectorAll('[data-section-visible]').forEach(cb => {
          const sid = cb.getAttribute('data-section-visible');
          if (!cb.checked && sid && !hidden.includes(sid)) {
            hidden.push(sid);
          }
        });
      }

      activeCustomization = {
        wellness_layout: newWellnessLayout,
        hidden_cards: hidden,
        section_order: newSectionOrder.length > 0 ? normalizeSectionOrder(newSectionOrder) : normalizeSectionOrder(activeCustomization.section_order),
        thresholds: {
          max_hr: maxHrVal >= 120 ? maxHrVal : null,
          lthr: lthrVal >= 100 ? lthrVal : null,
          cycling_ftp: ftpVal >= 50 ? ftpVal : null
        }
      };
      saveCustomizationPreferences();
      saveWellnessLayout(newWellnessLayout);
      modal.classList.add('hidden');
      if (activeRollup) {
        renderDashboard(activeRollup);
      } else {
        applyCardVisibility();
        applySectionOrder();
      }
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      activeCustomization = {
        wellness_layout: JSON.parse(JSON.stringify(DEFAULT_WELLNESS_LAYOUT)),
        hidden_cards: [],
        section_order: [...DEFAULT_SECTION_ORDER],
        thresholds: { max_hr: null, lthr: null, cycling_ftp: null }
      };
      saveCustomizationPreferences();
      saveWellnessLayout(activeCustomization.wellness_layout);
      syncModalFields();
      if (activeRollup) {
        renderDashboard(activeRollup);
      } else {
        applyCardVisibility();
        applySectionOrder();
      }
    });
  }
}

/**
 * Toggles distance unit between kilometers and miles.
 */
function toggleDistanceUnit() {
  activeUnit = activeUnit === 'km' ? 'mi' : 'km';
  const toggleBtn = document.getElementById('unit-toggle-btn');
  if (toggleBtn) {
    toggleBtn.textContent = activeUnit.toUpperCase();
  }
  const mobileUnitBtn = document.getElementById('btn-mobile-unit-toggle');
  if (mobileUnitBtn) {
    mobileUnitBtn.textContent = activeUnit.toUpperCase();
  }

  setExploreUnit(activeUnit);

  if (activeRollup) {
    renderDashboard(activeRollup);
  }
}

/**
 * Initializes Application and checks for reload bypass.
 */
export async function initApp() {
  loadCustomizationPreferences();
  applySectionOrder();
  setupActivityEventListeners();
  setupCustomizationModalListeners();
  setupWellnessEventListeners();
  setupLazyModalHeatmapListener();
  initTrendsModal();

  // Attach Mobile Bottom Tab Bar & Activities Sub-Tabs
  const mobileBottomNav = document.getElementById('mobile-bottom-nav');
  if (mobileBottomNav && mobileBottomNav.querySelectorAll) {
    mobileBottomNav.querySelectorAll('[data-mobile-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetTab = btn.getAttribute('data-mobile-nav');
        if (targetTab) setMobileTab(targetTab);
      });
    });
  }
  const mobileActivitiesSubnav = document.getElementById('mobile-activities-subnav');
  if (mobileActivitiesSubnav && mobileActivitiesSubnav.querySelectorAll) {
    mobileActivitiesSubnav.querySelectorAll('[data-mobile-subtab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const subtab = btn.getAttribute('data-mobile-subtab');
        if (subtab) setMobileActivitiesSubtab(subtab);
      });
    });
  }

  // Attach Mobile Settings / More Sheet Controls
  const mobileMenuBtn = document.getElementById('btn-mobile-menu');
  if (mobileMenuBtn) {
    mobileMenuBtn.addEventListener('click', () => openMobileSettingsSheet());
  }
  const closeMobileSettingsBtn = document.getElementById('btn-close-mobile-settings');
  if (closeMobileSettingsBtn) {
    closeMobileSettingsBtn.addEventListener('click', () => closeMobileSettingsSheet());
  }
  const mobileUnitBtn = document.getElementById('btn-mobile-unit-toggle');
  if (mobileUnitBtn) {
    mobileUnitBtn.addEventListener('click', toggleDistanceUnit);
  }
  const mobileCustomizeBtn = document.getElementById('btn-mobile-customize');
  if (mobileCustomizeBtn) {
    mobileCustomizeBtn.addEventListener('click', () => {
      closeMobileSettingsSheet();
      if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('garmin-dash:open-customize'));
      }
    });
  }
  const mobileOpenVaultBtn = document.getElementById('btn-mobile-open-vault');
  if (mobileOpenVaultBtn) {
    mobileOpenVaultBtn.addEventListener('click', () => {
      closeMobileSettingsSheet();
      setMobileTab('vault');
    });
  }
  const mobileVaultBackBtn = document.getElementById('btn-mobile-vault-back');
  if (mobileVaultBackBtn) {
    mobileVaultBackBtn.addEventListener('click', () => setMobileTab('home'));
  }
  const mobileLockBtn = document.getElementById('btn-mobile-lock-vault');
  if (mobileLockBtn) {
    mobileLockBtn.addEventListener('click', handleLockVault);
  }

  // Attach Explore / Geo Heatmap view toggles
  const exploreHeaderBtn = document.getElementById('btn-header-explore');
  if (exploreHeaderBtn) {
    exploreHeaderBtn.addEventListener('click', () => {
      if (isExploreViewOpen) {
        closeExploreView();
      } else {
        openExploreView();
      }
    });
  }
  const exploreBackBtn = document.getElementById('btn-explore-back-dashboard');
  if (exploreBackBtn) {
    exploreBackBtn.addEventListener('click', () => closeExploreView());
  }

  // Attach submit listeners
  const form = document.getElementById('passphrase-form');
  if (form) {
    form.addEventListener('submit', handlePassphraseSubmit);
  }

  const submitBtn = document.getElementById('passphrase-submit');
  if (submitBtn && !form) {
    submitBtn.addEventListener('click', handlePassphraseSubmit);
  }

  // Attach Lock Vault listener
  const lockBtn = document.getElementById('btn-lock-dashboard');
  if (lockBtn) {
    lockBtn.addEventListener('click', handleLockVault);
  }

  // Attach Unit toggle listener
  const unitBtn = document.getElementById('unit-toggle-btn');
  if (unitBtn) {
    unitBtn.addEventListener('click', toggleDistanceUnit);
  }

  // Attach Header Garmin Sync Modal & Workflow Dispatch
  const GH_TOKEN_STORAGE_KEY = 'garmin_dash_gh_pat';
  const headerSyncBtns = [
    document.getElementById('btn-header-reprocess'),
    document.getElementById('btn-header-sync'),
    document.getElementById('btn-mobile-sync'),
    document.getElementById('btn-mobile-sheet-sync')
  ].filter(Boolean);
  const syncModal = document.getElementById('garmin-sync-modal');
  const closeSyncBtn = document.getElementById('btn-close-sync-modal');
  const triggerSyncBtn = document.getElementById('btn-trigger-garmin-sync');
  const reloadVaultBtn = document.getElementById('btn-reload-vault-data');
  const clearTokenBtn = document.getElementById('btn-clear-gh-token');
  const tokenInput = document.getElementById('input-gh-sync-token');
  const forceCheck = document.getElementById('checkbox-sync-force');
  const syncStatusEl = document.getElementById('garmin-sync-status');

  const setSyncStatus = (msg, tone = 'info') => {
    if (!syncStatusEl) return;
    syncStatusEl.classList.remove('hidden');
    syncStatusEl.textContent = msg;
    syncStatusEl.className = `rounded-xl p-3 text-xs border font-mono ${
      tone === 'error'
        ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
        : tone === 'success'
        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
        : 'border-[#2d2147] bg-[#1b132e] text-purple-200'
    }`;
  };

  headerSyncBtns.forEach(btn => {
    if (!syncModal) return;
    btn.addEventListener('click', () => {
      closeMobileSettingsSheet();
      try {
        const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(GH_TOKEN_STORAGE_KEY) : '';
        if (tokenInput && saved) tokenInput.value = saved;
      } catch {}
      syncModal.classList.remove('hidden');
      syncModal.setAttribute('aria-hidden', 'false');
    });
  });

  if (closeSyncBtn && syncModal) {
    closeSyncBtn.addEventListener('click', () => {
      syncModal.classList.add('hidden');
      syncModal.setAttribute('aria-hidden', 'true');
    });
  }

  if (clearTokenBtn && tokenInput) {
    clearTokenBtn.addEventListener('click', () => {
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(GH_TOKEN_STORAGE_KEY);
      } catch {}
      tokenInput.value = '';
      setSyncStatus('Saved GitHub token cleared.', 'info');
    });
  }

  if (reloadVaultBtn) {
    reloadVaultBtn.addEventListener('click', async () => {
      reloadVaultBtn.disabled = true;
      setSyncStatus('Fetching latest encrypted vault (data.enc)...', 'info');
      try {
        const ok = await reloadEncryptedVault();
        if (ok) {
          setSyncStatus('✓ Vault reloaded with latest data.', 'success');
        } else {
          setSyncStatus('Session key missing. Please unlock the vault again.', 'error');
        }
      } catch (err) {
        setSyncStatus(`Reload failed: ${err?.message || err}`, 'error');
      } finally {
        reloadVaultBtn.disabled = false;
      }
    });
  }

  if (triggerSyncBtn) {
    triggerSyncBtn.addEventListener('click', async () => {
      const token = (tokenInput?.value || '').trim();
      if (!token) {
        setSyncStatus('Enter a GitHub PAT (Actions: Read & Write) to dispatch sync.', 'error');
        return;
      }
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(GH_TOKEN_STORAGE_KEY, token);
      } catch {}

      const forceRefresh = Boolean(forceCheck?.checked);
      triggerSyncBtn.disabled = true;
      try {
        await runFastGarminSync({
          forceRefresh,
          onProgress: ({ pct, stage }) => {
            setSyncStatus(`${stage} (${pct}%)`, pct === 100 ? 'success' : 'info');
          }
        });
      } catch (err) {
        setSyncStatus(`Sync error: ${err?.message || err}`, 'error');
      } finally {
        triggerSyncBtn.disabled = false;
      }
    });
  }

  // Attach Sport filter buttons
  const sportButtons = [
    { id: 'filter-btn-all', sport: 'all' },
    { id: 'filter-btn-cycling', sport: 'cycling' },
    { id: 'filter-btn-running', sport: 'running' },
    { id: 'filter-btn-walking', sport: 'walking' },
    { id: 'filter-btn-hiking', sport: 'hiking' },
    { id: 'filter-btn-strength', sport: 'strength' },
    { id: 'filter-btn-weights', sport: 'strength' }
  ];

  sportButtons.forEach(({ id, sport }) => {
    const btn = document.getElementById(id);
    if (btn) {
      btn.addEventListener('click', () => updateSportFilter(sport));
    }
  });

  // Attach Endurance time-range selector buttons (3M · 6M · 1Y · All)
  const enduranceRangeBar = document.getElementById('endurance-range-bar');
  if (enduranceRangeBar && enduranceRangeBar.querySelectorAll) {
    enduranceRangeBar.querySelectorAll('[data-endurance-range]').forEach(btn => {
      btn.addEventListener('click', () => {
        const range = btn.getAttribute('data-endurance-range');
        if (range) updateEnduranceRange(range);
      });
    });
    syncEnduranceRangeUI(getEffectiveEnduranceRange());
  }

  // Check for existing session (Reload bypass — always fetch fresh data.enc if raw key is cached)
  const cachedKey = getStoredKey();
  const cachedPayload = getStoredPayload();

  if (cachedKey) {
    try {
      const wireData = await fetchEncryptedData();
      const { payload } = await decryptRollupOffThread(wireData, { rawKeyBase64: cachedKey });
      saveSession(cachedKey, payload);
      showDashboard(payload);
      return;
    } catch (err) {
      console.warn('Cached session key invalid or payload modified. Resetting session.', err);
      clearSession();
    }
  } else if (cachedPayload) {
    showDashboard(cachedPayload);
    return;
  }

  // Default: present locked password modal
  showModal();
}

async function reloadEncryptedVault() {
  const cachedKey = getStoredKey();
  if (!cachedKey) {
    return false;
  }
  const wireData = await fetchEncryptedData();
  const { payload } = await decryptRollupOffThread(wireData, { rawKeyBase64: cachedKey });
  saveSession(cachedKey, payload);
  showDashboard(payload);
  return true;
}

function updateSyncProgressUI(pct, stage) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const container = document.getElementById('garmin-sync-progress-container');
  const fill = document.getElementById('garmin-sync-progress-fill');
  const pctEl = document.getElementById('garmin-sync-progress-pct');
  const stageEl = document.getElementById('garmin-sync-progress-stage');

  if (container) container.classList.remove('hidden');
  if (fill) fill.style.width = `${clamped}%`;
  if (pctEl) pctEl.textContent = `${clamped}%`;
  if (stageEl) stageEl.textContent = stage;

  const headerBar = document.getElementById('header-sync-progress-bar');
  const headerLabel = document.getElementById('header-sync-label');
  const mobileBar = document.getElementById('mobile-sync-progress-bar');
  const tableBar = document.getElementById('table-sync-progress-bar');
  const tableLabel = document.getElementById('table-sync-label');

  if (headerBar) headerBar.style.width = `${clamped}%`;
  if (mobileBar) mobileBar.style.width = `${clamped}%`;
  if (tableBar) tableBar.style.width = `${clamped}%`;

  if (clamped > 0 && clamped < 100) {
    if (headerLabel) headerLabel.textContent = `Syncing ${clamped}%...`;
    if (tableLabel) tableLabel.textContent = `Syncing ${clamped}%...`;
  } else if (clamped === 100) {
    if (headerLabel) headerLabel.textContent = 'Synced ✓';
    if (tableLabel) tableLabel.textContent = 'Synced ✓';
  }
}

function resetSyncButtonsUI() {
  const headerBar = document.getElementById('header-sync-progress-bar');
  const headerLabel = document.getElementById('header-sync-label');
  const mobileBar = document.getElementById('mobile-sync-progress-bar');
  const tableBar = document.getElementById('table-sync-progress-bar');
  const tableLabel = document.getElementById('table-sync-label');
  if (headerBar) headerBar.style.width = '0%';
  if (mobileBar) mobileBar.style.width = '0%';
  if (tableBar) tableBar.style.width = '0%';
  if (headerLabel) headerLabel.textContent = 'Sync Activities';
  if (tableLabel) tableLabel.textContent = 'Reprocess';
}

export async function runFastGarminSync({ forceRefresh = false, onProgress } = {}) {
  const token = (typeof localStorage !== 'undefined' ? localStorage.getItem('garmin_dash_gh_pat') : '') || '';
  if (!token.trim()) {
    throw new Error('GitHub PAT missing. Please enter your token in the Sync modal.');
  }

  const report = (pct, stage) => {
    updateSyncProgressUI(pct, stage);
    if (typeof onProgress === 'function') {
      onProgress({ pct, stage });
    }
  };

  try {
    report(5, 'Dispatching fast delta sync to GitHub Actions...');
    const dispatchAt = Date.now();
    const dispResp = await fetch(
      'https://api.github.com/repos/piezoperny/garmin-dash/actions/workflows/sync.yml/dispatches',
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token.trim()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ref: 'main',
          inputs: { force_refresh: forceRefresh, fast_sync: !forceRefresh, mock_mode: false }
        })
      }
    );

    if (!dispResp.ok) {
      const errText = await dispResp.text().catch(() => '');
      throw new Error(`GitHub API ${dispResp.status}: ${errText || dispResp.statusText}`);
    }

    report(15, 'Queued — acquiring runner...');

    let completed = false;
    for (let attempt = 0; attempt < 48; attempt++) {
      await new Promise(r => setTimeout(r, 5000));
      const runsResp = await fetch(
        'https://api.github.com/repos/piezoperny/garmin-dash/actions/workflows/sync.yml/runs?event=workflow_dispatch&per_page=3',
        {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token.trim()}`
          }
        }
      );
      if (!runsResp.ok) continue;
      const runsJson = await runsResp.json();
      const run = (runsJson.workflow_runs || []).find(
        r => new Date(r.created_at).getTime() >= dispatchAt - 15000
      ) || runsJson.workflow_runs?.[0];

      if (!run) continue;

      if (run.status === 'queued' || run.status === 'waiting') {
        report(22, 'Queued — acquiring runner...');
        continue;
      }

      if (run.status === 'in_progress') {
        let pct = 35;
        let stage = 'Initializing environment...';
        try {
          const jobsResp = await fetch(
            `https://api.github.com/repos/piezoperny/garmin-dash/actions/runs/${run.id}/jobs`,
            {
              headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${token.trim()}`
              }
            }
          );
          if (jobsResp.ok) {
            const jobsJson = await jobsResp.json();
            const steps = jobsJson.jobs?.[0]?.steps || [];
            const activeStep = steps.find(s => s.status === 'in_progress') || steps[steps.length - 1];
            const stepNum = activeStep?.number || 1;
            if (stepNum >= 11) {
              pct = 88;
              stage = 'Publishing updated data.enc...';
            } else if (stepNum >= 7) {
              pct = 75;
              stage = 'Encrypting delta vault (AES-256-GCM)...';
            } else if (stepNum >= 6) {
              pct = 55;
              stage = 'Syncing new & edited Garmin activities (14d window)...';
            } else {
              pct = 35;
              stage = 'Initializing environment...';
            }
          }
        } catch {
          pct = 45;
          stage = 'Syncing Garmin data (in progress)...';
        }
        report(pct, stage);
        continue;
      }

      if (run.status === 'completed') {
        if (run.conclusion === 'success') {
          report(90, 'Decrypting & hot-reloading dashboard in memory...');
          await new Promise(r => setTimeout(r, 2500));
          await reloadEncryptedVault();
          report(100, '✓ Synced! Dashboard updated.');
          completed = true;
          break;
        }
        throw new Error(`Workflow finished with status: ${run.conclusion}`);
      }
    }

    if (!completed) {
      report(88, 'Sync is still running on GitHub Actions. Click "Reload Vault" once it finishes.');
    } else {
      setTimeout(resetSyncButtonsUI, 2500);
    }
    return completed;
  } catch (err) {
    resetSyncButtonsUI();
    throw err;
  }
}

// Bootstrap on DOM ready
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
}
