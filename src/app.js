import * as rules from './domain.js';
import { openRepository, readBackup, serializeBackup, storageScope } from './repository.js';
import { defaultModel, parseTaskWithGemini, providers, testGeminiConnection } from './ai.js';
import { translate } from './i18n.js';
import { checkBackupImages, compressPhoto, croppedPhoto, decodePhoto, defaultCrop, drawCrop } from './photo.js';
import { geminiPortrait, imageModel, localPortrait, outfitBadgeMarkup, squirrelDrawing } from './avatar.js';
import { calendarFile, defaultReminderTime, reminderDay, reminderFile, validReminderTime } from './calendar.js';
import { svgIcon } from './icons.js';
import { animateRoomProp, LIGHTING_MODES, playFeedAnimation, renderPetRoomScene, showRoomBubble } from './scene.js';
import { createOp, freshSyncState, hashDataUrl, reconcileReplica, resetSyncAfterRestore } from './sync-engine.js';
import { runSyncCycle, supabaseRefresh, supabaseSignIn, validateEndpoint } from './sync-client.js';
import { parseQuickInput, smartLocalParse } from './quick-parse.js';

const main = document.querySelector('main');
const dialog = document.querySelector('dialog');
const status = document.querySelector('#status');
const useEnglish = /^en\b/i.test(navigator.language);
let repository, state = rules.freshState(), syncState = freshSyncState();
const sessionKeyName = 'acornly-gemini-key:' + storageScope;
let page = 'board', aiMode = 'manual', apiKey = '', rememberKeyInSession = false;
try {
  const savedKey = isSecureContext ? (sessionStorage.getItem(sessionKeyName) || '') : '';
  if (savedKey) { apiKey = savedKey; rememberKeyInSession = true; aiMode = 'gemini'; }
} catch {}
function persistSessionKey() {
  try {
    if (rememberKeyInSession && isSecureContext && apiKey) sessionStorage.setItem(sessionKeyName, apiKey);
    else sessionStorage.removeItem(sessionKeyName);
  } catch {}
}
let aiModel = defaultModel;
let portraitModel = imageModel;
let roomLighting = 'auto';
const syncSessionKey = 'acornly-sync-session:' + storageScope;
function loadSyncSession() {
  try { return JSON.parse(localStorage.getItem(syncSessionKey) || 'null') || {}; } catch { return {}; }
}
function saveSyncSession(session) {
  syncAccessToken = session?.accessToken || '';
  syncRefreshToken = session?.refreshToken || '';
  syncTokenExpiresAt = Number(session?.expiresAt || 0);
  try {
    if (syncAccessToken || syncRefreshToken) {
      localStorage.setItem(syncSessionKey, JSON.stringify({
        accessToken: syncAccessToken, refreshToken: syncRefreshToken, expiresAt: syncTokenExpiresAt,
      }));
    } else localStorage.removeItem(syncSessionKey);
  } catch {}
}
const savedSession = loadSyncSession();
let syncAccessToken = savedSession.accessToken || '';
let syncRefreshToken = savedSession.refreshToken || '';
let syncTokenExpiresAt = Number(savedSession.expiresAt || 0);
let syncPassword = '';
let syncing = false, syncLastError = false, syncLastDetail = '', syncBackoffMs = 2000, syncRetryTimer = null;
let syncConfigChain = Promise.resolve();
let busy = false, offlineReady = false, workerFailed = false, readingImport = false;
let cancelDialogWork = null;
let lastDialogTrigger = null;
let pendingUndo = null;
let undoTimer = null;
let draggingTaskId = null;
let quickDraft = '';
let viewDate = rules.localDate();
let historyPeriod = 'all';
const filters = { search: '', tag: '' };
const sync = typeof BroadcastChannel === 'function' ? new BroadcastChannel(storageScope) : null;

const lang = () => state.language ?? (useEnglish ? 'en' : 'zh-Hant');
const t = (key, args) => translate(lang(), key, args);
const esc = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const errors = new Set([
  'titleError', 'badDate', 'needDate', 'badDays', 'missingEvent', 'locked', 'needFood', 'needFragments',
  'invalidBackup', 'unsupportedVersion', 'importChanged', 'storageLimit', 'storageUnavailable',
  'photoSize', 'aiFormat', 'aiNetwork', 'aiNoKey', 'aiTimeout', 'aiModel',
  'petNameError', 'petLookError', 'imageNetwork', 'imageReply', 'imageTimeout', 'secureKey', 'calendarDate', 'invalidTags',
  'syncBadEndpoint', 'syncAuthFailed', 'syncFailed',
]);
const errorText = error => {
  const base = t(errors.has(error?.message) ? error.message : 'genericError');
  return error?.detail ? base + ' (' + error.detail + ')' : base;
};
const labelDate = day => day ? new Intl.DateTimeFormat(lang(), {
  timeZone: 'UTC', dateStyle: 'medium',
}).format(rules.dayNumber(day) * rules.DAY_MS) : t('noDate');
const addDays = (baseDay, delta) => {
  const num = rules.dayNumber(baseDay) + delta;
  return new Date(num * rules.DAY_MS).toISOString().slice(0, 10);
};
const nextMonday = baseDay => {
  const num = rules.dayNumber(baseDay);
  const weekday = new Date(num * rules.DAY_MS).getUTCDay(); // 0=Sun..6=Sat
  const offset = ((8 - weekday) % 7) || 7;
  return addDays(baseDay, offset);
};
const formatBytes = bytes => bytes < 1024 ? bytes + ' B' :
  bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / (1024 * 1024)).toFixed(2) + ' MB';
const currentEvent = id => state.events.find(item => item.id === id);
const picture = photo => photo ? '<img class="record-photo" alt="' + t('photoAlt') + '" src="' + esc(photo) + '">' : '';
const icon = (kind, size = 16) => svgIcon(kind, { size });
const syncEnabled = () => syncState?.config?.mode && syncState.config.mode !== 'off';

function button(action, label, options = {}) {
  const { id, value, kind = 'secondary', disabled = false, iconName = '', iconOnly = false, kbd = '' } = options;
  const text = t(label);
  return '<button type="button" class="' + kind + '" data-action="' + action + '"' +
    (id ? ' data-id="' + esc(id) + '"' : '') + (value ? ' data-value="' + esc(value) + '"' : '') +
    (disabled ? ' aria-disabled="true"' : '') +
    (iconOnly ? ' aria-label="' + esc(text) + '" title="' + esc(text) + '"' : '') + '>' +
    (iconName ? icon(iconName, iconOnly ? 16 : 15) : '') +
    (iconOnly ? '' : '<span>' + text + '</span>') +
    (kbd ? '<kbd aria-hidden="true">' + esc(kbd) + '</kbd>' : '') + '</button>';
}

function say(message, args, undoAction = null) {
  clearTimeout(undoTimer);
  pendingUndo = undoAction;
  status.classList.remove('error');
  const text = typeof message === 'string' && message.startsWith('raw:') ? message.slice(4) : t(message, args);
  if (undoAction) {
    status.innerHTML = '<span>' + esc(text) + '</span>' +
      '<button type="button" class="undo-btn" data-action="undo">' + icon('undo', 14) + '<span>' + t('undo') + '</span></button>';
    undoTimer = setTimeout(() => {
      pendingUndo = null;
      status.querySelector('.undo-btn')?.remove();
    }, 6500);
  } else {
    status.textContent = text;
  }
}

function report(error, target = status) {
  if (target === status) { clearTimeout(undoTimer); pendingUndo = null; }
  target.textContent = errorText(error);
  if (target === status) status.classList.add('error');
}

function updateOffline() {
  document.querySelector('#offline-state').textContent = t(!navigator.onLine ? 'offline' :
    offlineReady ? 'offlineReady' : workerFailed ? 'offlineUnavailable' : 'offlinePending');
  updateStorageFooter();
}

function updateNavBadges() {
  const progress = rules.totals(state);
  const conflicts = syncState.conflicts?.length ?? 0;
  const setBadge = (pageName, count, alert = false) => {
    const btn = document.querySelector('#navigation [data-page="' + pageName + '"]');
    if (!btn) return;
    let badge = btn.querySelector('.nav-badge');
    if (count > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'nav-badge';
        badge.setAttribute('aria-hidden', 'true');
        btn.append(badge);
      }
      badge.className = 'nav-badge' + (alert ? ' is-alert' : '');
      badge.textContent = count > 99 ? '99+' : String(count);
    } else if (badge) {
      badge.remove();
    }
  };
  setBadge('pet', progress.foods, false);
  setBadge('settings', conflicts, true);
}

function updateStorageFooter() {
  const el = document.querySelector('#storage-state');
  if (!el) return;
  if (!syncEnabled()) {
    el.textContent = t('localFooter');
    return;
  }
  const conflicts = syncState.conflicts?.length ?? 0;
  const pendingOps = syncState.outbox?.length ?? 0;
  if (conflicts > 0) {
    el.innerHTML = icon('alert', 14) + '<span>' + esc(t('syncConflictCount', { n: conflicts })) + '</span>' +
      '<button type="button" class="footer-sync-btn has-conflict" data-action="open-conflicts">' + t('syncResolve') + '</button>';
  } else if (syncing) {
    el.innerHTML = icon('sync', 14) + '<span>' + esc(t('syncSyncing')) + '</span>';
  } else if (syncLastError) {
    el.innerHTML = icon('cloudOff', 14) + '<span>' + esc(t('syncErrorBadge')) + '</span>';
  } else if (!navigator.onLine && pendingOps > 0) {
    el.innerHTML = icon('cloudOff', 14) + '<span>' + esc(t('syncOfflineQueued', { n: pendingOps })) + '</span>';
  } else if (pendingOps > 0) {
    el.innerHTML = icon('cloud', 14) + '<span>' + esc(t('syncPending', { n: pendingOps })) + '</span>';
  } else if (!syncState.lastSyncedAt) {
    el.innerHTML = icon('cloud', 14) + '<span>' + esc(t('syncNotYet')) + '</span>';
  } else {
    el.innerHTML = icon('cloud', 14) + '<span>' + esc(t('syncSynced')) + '</span>';
  }
}

function render() {
  document.documentElement.lang = lang();
  document.title = t('brand') + '｜' + t('subtitle');
  document.querySelectorAll('[data-t]').forEach(el => {
    if (el.id === 'storage-state' && syncEnabled()) return;
    el.textContent = t(el.dataset.t);
  });
  document.querySelectorAll('[data-aria]').forEach(el => el.setAttribute('aria-label', t(el.dataset.aria)));
  const language = document.querySelector('#language');
  language.textContent = lang() === 'en' ? '中文' : 'EN';
  language.setAttribute('aria-label', lang() === 'en' ? '繁體中文' : 'English');
  document.querySelectorAll('[data-page]').forEach(el => {
    if (el.dataset.page === page) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  updateNavBadges();
  updateOffline();
  renderPage();
}

function renderPage() {
  const active = document.activeElement;
  const focusId = active?.id && ['quick-capture', 'task-search', 'sync-endpoint', 'sync-account', 'sync-anon-key', 'sync-email'].includes(active.id) ? active.id : null;
  const selStart = focusId && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = focusId && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
  viewDate = rules.localDate();
  if (page === 'settings') main.innerHTML = settingsView();
  else if (page === 'history') main.innerHTML = historyView();
  else if (page === 'pet') main.innerHTML = petView();
  else main.innerHTML = boardView();
  syncAiFields();
  syncCloudFields();
  if (page === 'board' && quickDraft) renderQuickPreview(quickDraft);
  if (focusId) {
    const nextEl = document.getElementById(focusId);
    if (nextEl) {
      nextEl.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null && typeof nextEl.setSelectionRange === 'function') {
        try { nextEl.setSelectionRange(selStart, selEnd); } catch {}
      }
    }
  }
}

function actButton(action, label, id, kind = 'secondary', extra = {}) {
  return button(action, label, { id, kind, ...extra });
}

function taskTags(task, interactive = false) {
  return task.tags.length ? '<ul class="task-tags" aria-label="' + t('tags') + '">' +
    task.tags.map(tag => '<li>' + (interactive
      ? '<button type="button" class="task-tag-btn" data-action="quick-tag" data-value="' + esc(rules.tagKey(tag)) + '">' + esc(tag) + '</button>'
      : '<span class="task-tag-btn">' + esc(tag) + '</span>') + '</li>').join('') + '</ul>' : '';
}

const repeatLabelKey = repeat => ({
  daily: 'repeatDaily', weekly: 'repeatWeekly', biweekly: 'repeatBiweekly', monthly: 'repeatMonthly',
})[repeat] ?? 'repeatNone';

function taskCard(task, draggable = false) {
  const isOverdue = Boolean(task.due && task.due < viewDate);
  const isToday = task.due === viewDate;
  const overdueDelta = isOverdue ? rules.dayNumber(viewDate) - rules.dayNumber(task.due) : 0;
  const dateText = isOverdue
    ? t('overdueDays', { n: overdueDelta }) + ' · ' + labelDate(task.due)
    : isToday ? t('dayOfDue')
    : task.due ? t('dueLabel', { date: labelDate(task.due) }) : t('noDate');
  const dateClass = isOverdue ? 'task-date is-overdue-date' : isToday ? 'task-date is-today-date' : 'task-date';
  const repeatChip = task.repeat
    ? '<span class="repeat-chip">' + icon('repeat', 12) + esc(t(repeatLabelKey(task.repeat))) + '</span>'
    : '';
  const deferLabel = (isOverdue || isToday) ? 'deferTomorrow' : 'deferOneDay';
  const grip = draggable
    ? '<span class="task-drag-grip" draggable="true" title="' + esc(t('dragMove')) + '" aria-hidden="true">⋮⋮</span>'
    : '';
  return '<li class="task' + (isOverdue ? ' is-overdue' : '') + '" data-swipe-id="' + esc(task.id) + '"' +
    (draggable ? ' data-task-id="' + esc(task.id) + '"' : '') + '>' +
    '<div class="task-swipe-bg is-trash" aria-hidden="true"><span class="task-swipe-label">' +
    icon('trash', 16) + '<span class="task-swipe-trash-text">' + esc(t('swipeTrash')) + '</span></span></div>' +
    '<div class="task-swipe-bg is-done" aria-hidden="true"><span class="task-swipe-label">' +
    icon('check', 16) + '<span class="task-swipe-text">' + esc(t('swipeComplete')) + '</span></span></div>' +
    '<div class="task-surface' + (draggable ? ' has-grip' : '') + '">' + grip +
    '<div class="task-body">' +
    '<button type="button" class="task-title-btn" data-action="view" data-id="' + esc(task.id) + '">' + esc(task.title) + '</button>' +
    '<div class="task-meta"><small class="' + dateClass + '">' +
    (isOverdue ? icon('alert', 13) : '') + esc(dateText) + '</small>' + repeatChip + taskTags(task, true) + '</div>' +
    '</div><div class="actions">' +
    (task.due ? actButton('defer', deferLabel, task.id, 'icon-btn', { iconName: 'defer', iconOnly: true }) : '') +
    (task.due ? actButton('calendar-options', 'calendarAdd', task.id, 'icon-btn', { iconName: 'calendar', iconOnly: true }) : '') +
    actButton('edit', 'edit', task.id, 'icon-btn', { iconName: 'edit', iconOnly: true }) +
    actButton('complete', 'complete', task.id, 'done compact', { iconName: 'check' }) + '</div></div></li>';
}

function heroHeadline(tasks) {
  const overdueCount = tasks.open.filter(item => item.due && item.due < viewDate).length;
  const priorityCount = tasks.open.filter(item => item.due && item.due <= viewDate).length;
  if (!tasks.open.length) return t('heroHeadlineEmpty');
  if (overdueCount > 0) return t('heroHeadlineOverdue', { overdue: overdueCount });
  if (priorityCount > 0) return t('heroHeadlinePriority', { n: priorityCount });
  return t('heroHeadlineCalm');
}

function openTagOptions(openEvents) {
  const options = new Map();
  for (const event of openEvents) {
    for (const label of event.tags) {
      const key = rules.tagKey(label);
      if (!options.has(key)) options.set(key, label);
    }
  }
  if (filters.tag && !options.has(filters.tag)) options.set(filters.tag, filters.tag);
  return [...options].sort((a, b) => a[1].localeCompare(b[1], lang()));
}

function boardView() {
  const tasks = rules.boardTasks(state.events, viewDate, filters);
  const progress = rules.totals(state);
  const sortedTags = openTagOptions(tasks.open);
  const optionMarkup = sortedTags.map(([key, label]) =>
    '<option value="' + esc(key) + '"' + (key === filters.tag ? ' selected' : '') + '>' + esc(label) + '</option>').join('');
  const quickTagChips = sortedTags.length ? '<div class="tag-quick-bar" aria-label="' + esc(t('quickTagLabel')) + '">' +
    '<span class="tag-quick-label">' + t('quickTagLabel') + '</span>' +
    sortedTags.slice(0, 8).map(([key, label]) =>
      '<button type="button" class="chip-btn" data-action="quick-tag" data-value="' + esc(key) +
      '" aria-pressed="' + (filters.tag === key) + '">' + esc(label) + '</button>').join('') + '</div>' : '';
  const hasFilter = Boolean(filters.search.trim() || filters.tag);

  return '<section class="hero">' +
    '<div class="hero-text">' +
    '<div class="hero-meta"><span>' + esc(labelDate(viewDate)) + '</span><span class="hero-pill">' + esc(t('activeCount', { n: tasks.open.length })) + '</span></div>' +
    '<h1>' + esc(heroHeadline(tasks)) + '</h1>' +
    '<div class="hero-actions">' + button('new', 'newEvent', { kind: 'primary', iconName: 'plus', kbd: 'N' }) + '</div>' +
    '</div>' +
    '<div class="hero-art">' +
    petArt(state.pet, { animate: true }) +
    '<div class="hero-companion-info">' +
    '<div class="hero-companion-top"><strong class="pet-caption">' + esc(petName(state.pet)) + '</strong>' +
    '<span class="level-chip">Lv.' + progress.level + '</span></div>' +
    '<div class="hero-resources">' +
    '<span class="hero-resource acorn-res">' + icon('food', 15) + ' ' + progress.foods + '</span>' +
    '<span class="hero-resource">' + icon('fragment', 15) + ' ' + progress.pieces + '/5</span>' +
    '</div>' +
    '<button type="button" class="hero-room-link' + (progress.foods > 0 ? ' has-acorns' : '') + '" data-page="pet">' +
    esc(progress.foods > 0 ? t('heroGoFeed', { n: progress.foods }) : t('heroGoRoom')) + ' ' + icon('arrowRight', 13) +
    '</button></div></div></section>' +
    '<section class="quick-capture-card"><form id="quick-capture-form" class="quick-capture-form" novalidate>' +
    '<div class="quick-capture-input-wrap"><label class="sr-only" for="quick-capture">' + t('quickCaptureLabel') + '</label>' +
    icon('bolt', 15) + '<input id="quick-capture" type="text" maxlength="160" autocomplete="off" value="' + esc(quickDraft) + '" placeholder="' +
    esc(t('quickCapturePlaceholder')) + '"></div>' +
    '<button type="submit" class="primary compact">' + icon('plus', 14) + '<span>' + t('quickCaptureSubmit') + '</span></button>' +
    '<button type="button" class="secondary compact ai-parse-btn" data-action="ai-quick-parse">' + icon('bolt', 14) + '<span>' + t('aiQuickParse') + '</span></button>' +
    '</form><div id="quick-preview" class="quick-preview" aria-live="polite"></div>' +
    '<div class="quick-templates" aria-label="' + esc(t('quickTemplatesLabel')) + '">' +
    '<span class="tag-quick-label">' + t('quickTemplatesLabel') + '</span>' +
    [
      ['tplReport', lang() === 'en' ? 'Assignment #school +3d !' : '課業報告 #課業 3天後 !'],
      ['tplQuiz', lang() === 'en' ? 'Weekly quiz #school tomorrow ! @weekly' : '每週小考 #課業 明天 ! @每週'],
      ['tplErrand', lang() === 'en' ? 'Errand #life tomorrow' : '生活採買 #生活 明天'],
      ['tplAdmin', lang() === 'en' ? 'Email / admin #admin today' : '寄信／行政 #行政 今天'],
    ].map(([key, text]) => '<button type="button" class="chip-btn" data-action="use-template" data-value="' + esc(text) + '">' + esc(t(key)) + '</button>').join('') +
    '</div></section>' +
    '<div class="board-filters-wrap"><div class="board-filters" role="search" aria-label="' + t('findTasks') + '"><div><label for="task-search">' +
    t('searchTasks') + '</label><div class="search-input-wrap">' + icon('search', 15) +
    '<input id="task-search" type="search" maxlength="120" placeholder="' + t('searchHint') +
    '" value="' + esc(filters.search) + '"></div></div><div><label for="tag-filter">' + t('filterTag') +
    '</label><select id="tag-filter"><option value="">' + t('allTags') + '</option>' + optionMarkup +
    '</select></div>' + button('clear-filters', 'clearFilters', { disabled: !hasFilter }) + '</div>' +
    quickTagChips + '</div><p id="board-count" class="muted filter-count" role="status">' +
    boardCount(tasks) + '</p><div id="board-results">' + boardResults(tasks) + '</div>';
}

function boardCount({ open, matches }) {
  return filters.search.trim() || filters.tag ? t('searchCount', { matches: matches.length, total: open.length }) :
    t('activeCount', { n: open.length });
}

function boardResults({ matches, priority }) {
  const filtered = Boolean(filters.search.trim() || filters.tag);
  const groups = Object.fromEntries([...rules.quadrants, 'overdue'].map(key => [key, []]));
  for (const event of matches) groups[rules.placement(event, viewDate)].push(event);
  const group = key => '<section class="quadrant ' + key + '"' +
    (key === 'overdue' ? '' : ' data-drop-quadrant="' + key + '"') +
    '><div class="quadrant-head"><div><h3>' + t(key) +
    '</h3>' + (key === 'overdue' ? '' : '<small>' + t(key + 'Hint') + '</small>') +
    '</div><div class="quadrant-head-right">' +
    (key === 'overdue' ? '' : '<button type="button" class="q-add-btn" data-action="new-in" data-value="' + key +
      '" aria-label="' + esc(t('quickAddHere', { quadrant: t(key) })) + '" title="' + esc(t('quickAddHere', { quadrant: t(key) })) + '">' +
      icon('plus', 14) + '</button>') +
    '<span class="count">' + groups[key].length + '</span></div></div>' +
    (groups[key].length ? '<ul class="task-list">' + groups[key].map(task => taskCard(task, true)).join('') + '</ul>' :
      '<p class="empty">' + t('emptyTasks') + '</p>') + '</section>';
  const overduePriority = priority.filter(task => task.due < viewDate);
  const todayPriority = priority.filter(task => task.due === viewDate);
  const priorityGroup = (title, tasks, cls) => tasks.length ? '<div class="priority-group ' + cls + '"><h3>' +
    (cls === 'is-overdue' ? icon('alert', 13) : '') + t(title) +
    '</h3><ul class="task-list">' + tasks.map(task => taskCard(task)).join('') + '</ul></div>' : '';
  const prioritySection = priority.length
    ? '<section class="priority panel"><div class="priority-head"><h2>' + t('priority') + '</h2>' +
      '<div class="priority-badges">' +
      (overduePriority.length ? '<span class="badge overdue-badge">' + icon('alert', 12) + ' ' + t('overdue') + ' ' + overduePriority.length + '</span>' : '') +
      (todayPriority.length ? '<span class="badge due-badge">' + t('dayOfDue') + ' ' + todayPriority.length + '</span>' : '') +
      '</div></div><div class="priority-body">' +
      priorityGroup('overdue', overduePriority, 'is-overdue') +
      priorityGroup('dayOfDue', todayPriority, 'is-today') + '</div></section>'
    : '<section class="priority panel is-clear"><h2>' + icon('check', 15) + ' ' + t('priority') + '</h2>' +
      '<p class="priority-empty">' + t(filtered ? 'noPriorityMatches' : 'noPriority') + '</p></section>';
  return (filtered && !matches.length ? '<p class="no-matches">' + t('noMatches') + '</p>' : '') +
    prioritySection + '<div class="section-heading"><h2>' + t('matrix') + '</h2></div><div class="matrix">' +
    rules.quadrants.map(group).join('') + '</div>' + (groups.overdue.length ? group('overdue') : '');
}

function refreshBoardFilters() {
  const tasks = rules.boardTasks(state.events, viewDate, filters);
  const hasFilter = Boolean(filters.search.trim() || filters.tag);
  main.querySelector('#board-count').textContent = boardCount(tasks);
  main.querySelector('#board-results').innerHTML = boardResults(tasks);
  const clearBtn = main.querySelector('[data-action="clear-filters"]');
  if (clearBtn) {
    if (hasFilter) clearBtn.removeAttribute('aria-disabled');
    else clearBtn.setAttribute('aria-disabled', 'true');
  }
  main.querySelectorAll('.tag-quick-bar .chip-btn').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.value === filters.tag));
  });
}

const petName = look => look.name.trim() || t('petDefaultName');
const portraitLabel = look => look.portrait?.source === 'gemini' ? 'portraitGeminiLabel' : 'portraitLocalLabel';

function petArt(look, { animate = false } = {}) {
  if (look.portrait) {
    const pin = look.outfit !== 'plain'
      ? '<svg class="costume-badge" viewBox="94 38 42 42" aria-hidden="true">' + outfitBadgeMarkup(look.outfit) + '</svg>'
      : '';
    return '<div class="pet-art" aria-hidden="true"><img class="generated-pet" src="' + esc(look.portrait.image) + '" alt="">' + pin + '</div>';
  }
  return '<div class="pet-art" aria-hidden="true">' + squirrelDrawing(look.fur, look.face, look.outfit, { animate }) + '</div>';
}

function quantity(kind, n) {
  return '<div class="quantity' + (kind === 'food' ? ' is-acorn' : '') + '" aria-label="' + esc(t('quantity', { label: t(kind), n })) + '">' +
    icon(kind, 16) + '<span>' + t(kind) + '</span><strong>' + n + '</strong></div>';
}

function petView() {
  const progress = rules.totals(state);
  const outfit = state.pet.outfit;
  const outfitButtons = Object.entries(rules.styles).map(([kind, level]) => {
    const description = outfit === kind ? t('equipped') : progress.level < level ?
      t('unlockLevel', { n: level }) : t(kind);
    return '<button type="button" class="outfit" data-action="outfit" data-value="' + kind +
      '" aria-pressed="' + (outfit === kind) + '"' + (progress.level < level ? ' aria-disabled="true"' : '') +
      ' aria-label="' + esc(t(kind) + ' · ' + description) + '">' + icon(kind, 22) + '<strong>' + t(kind) +
      '</strong><small>' + (description === t(kind) ? '' : description) + '</small></button>';
  }).join('');
  const milestones = [
    [1, 'deskPropJar', 'food', 'jar'],
    [2, 'deskPropNotebook', 'board', 'notebook'],
    [3, 'deskPropMug', 'sparkles', 'mug'],
    [5, 'deskPropFrame', 'star', 'frame'],
  ].map(([lv, key, ic, prop]) => {
    const unlocked = progress.level >= lv;
    const needed = Math.max(0, (lv - 1) * 3 - state.pet.feeds);
    return '<button type="button" class="milestone-chip' + (unlocked ? ' unlocked' : '') + '"' +
      (unlocked ? ' data-action="inspect-prop" data-value="' + prop + '"' : ' aria-disabled="true"') +
      ' title="' + esc(unlocked ? t(key) : t('milestoneNeedFeeds', { n: needed })) + '">' +
      icon(ic, 14) + '<span>' + t(key) + (unlocked ? '' : '<small style="display:block;font-weight:400">' +
      esc(t('milestoneNeedFeeds', { n: needed })) + '</small>') + '</span></button>';
  }).join('');
  const growthSteps = [1, 2, 3].map(step =>
    '<span class="growth-step' + (progress.experienced >= step ? ' filled' : '') + '"></span>').join('');
  return '<header class="page-intro"><h1>' + t('petTitle') + '</h1><p>' + t('petCopy') + '</p></header>' +
    '<section class="pet-room"><div class="pet-portrait">' +
    renderPetRoomScene({ pet: state.pet, progress, lightingMode: roomLighting, esc, t }) +
    '</div><div class="pet-progress"><div><div class="pet-progress-head"><h2>' + t('level', { n: progress.level }) +
    '</h2><span class="badge soft-green">' + esc(t('growth', { n: progress.experienced })) + '</span></div>' +
    '<div class="growth-steps" aria-hidden="true">' + growthSteps + '</div>' +
    '<progress class="sr-only" id="growth" max="3" value="' + progress.experienced + '" aria-label="' + esc(t('growth', { n: progress.experienced })) + '"></progress>' +
    '<div class="quantities">' + quantity('food', progress.foods) + quantity('fragment', progress.pieces) +
    '</div><div class="actions">' + button('feed', 'feed', { kind: 'primary', disabled: !progress.foods, iconName: 'food' }) +
    button('exchange', 'exchange', { disabled: progress.pieces < 5, iconName: 'fragment' }) +
    button('customize', 'petCustomize', { iconName: 'edit' }) + '</div></div>' +
    '<p class="muted help">' + t('rewardGuide') + '</p></div></section>' +
    '<section class="panel"><h2>' + t('outfits') + '</h2><div class="outfits">' + outfitButtons + '</div></section>' +
    '<section class="panel"><h2>' + t('deskPropsTitle') + '</h2><div class="desk-milestones">' + milestones + '</div></section>';
}

function setRoomLighting(mode) {
  roomLighting = LIGHTING_MODES.includes(mode) ? mode : 'auto';
  const lightKey = {
    auto: 'roomLightAuto', morning: 'roomLightMorning', afternoon: 'roomLightAfternoon', evening: 'roomLightEvening',
  }[roomLighting];
  renderPage();
  showRoomBubble(main.querySelector('.pet-portrait'), t(lightKey), 'info');
}

function handleRoomProp(prop) {
  const progress = rules.totals(state);
  const openTasks = rules.boardTasks(state.events, viewDate).priority.length;
  const stageContainer = main.querySelector('.pet-portrait');
  if (!stageContainer) return;
  if (prop === 'window') {
    const nextIdx = (LIGHTING_MODES.indexOf(roomLighting) + 1) % LIGHTING_MODES.length;
    setRoomLighting(LIGHTING_MODES[nextIdx]);
    return;
  }
  animateRoomProp(stageContainer, prop);
  if (prop === 'pet') {
    if (progress.foods > 0) showRoomBubble(stageContainer, t('roomPetHasFood', { n: progress.foods }), 'info');
    else if (openTasks > 0) showRoomBubble(stageContainer, t('roomPetBusy', { n: openTasks }), 'info');
    else showRoomBubble(stageContainer, t('roomPetCalm'), 'info');
  } else if (prop === 'jar') {
    showRoomBubble(stageContainer, progress.foods > 0 ? t('roomJarStock', { n: progress.foods }) : t('roomJarEmpty'), 'info');
  } else if (prop === 'notebook') {
    const totalDone = progress.onTime + progress.late + progress.undated;
    const rate = totalDone ? Math.round(((progress.onTime + progress.undated) / totalDone) * 100) : 100;
    showRoomBubble(stageContainer, t('roomNotebookNote', { done: totalDone, rate }), 'info');
  } else if (prop === 'mug') {
    showRoomBubble(stageContainer, t('roomMugNote'), 'info');
  } else if (prop === 'plant') {
    showRoomBubble(stageContainer, t('roomPlantNote', { n: progress.level }), 'info');
  } else if (prop === 'frame') {
    showRoomBubble(stageContainer, t('roomFrameNote', { level: progress.level, feeds: state.pet.feeds }), 'info');
  }
}

function smallStat(label, value, { cls = '', ratio = null } = {}) {
  return '<div class="stat' + (cls ? ' ' + cls : '') + '"><dt>' + t(label) + '</dt><dd>' + value + '</dd>' +
    (ratio === null ? '' : '<div class="stat-bar" aria-hidden="true"><span style="width:' + Math.round(ratio * 100) + '%"></span></div>') +
    '</div>';
}

function historyView() {
  const week = historyPeriod === 'all' ? null : rules.weekBounds(viewDate, historyPeriod === 'lastWeek' ? 1 : 0);
  const finished = rules.completedHistory(state.events, week);
  const progress = rules.completionStats(finished);
  const totalFinished = Math.max(1, finished.length);
  const rate = finished.length ? Math.round(((progress.onTime + progress.undated) / finished.length) * 100) : null;
  return '<header class="page-intro"><h1>' + t('historyTitle') + '</h1><p>' + t('historyCopy') + '</p></header>' +
    '<div class="history-toolbar"><div class="history-period"><div><label for="history-period">' + t('historyPeriod') + '</label><select id="history-period">' +
    ['all', 'thisWeek', 'lastWeek'].map(period => '<option value="' + period + '"' +
      (period === historyPeriod ? ' selected' : '') + '>' + t(period === 'all' ? 'allHistory' : period) + '</option>').join('') +
    '</select></div>' + (week ? '<p class="help muted history-range">' +
      esc(t('weekRange', { start: labelDate(week.start), end: labelDate(week.end) })) + '</p>' : '') + '</div>' +
    (rate !== null ? '<span class="badge soft-green">' + esc(t('onTimeRate', { rate })) + '</span>' : '') + '</div>' +
    '<dl class="stats">' + smallStat('finished', finished.length, { cls: 'stat-accent' }) +
    smallStat('onTime', progress.onTime) + smallStat('late', progress.late, { cls: 'stat-overdue' }) +
    smallStat('undated', progress.undated, { cls: 'stat-q4' }) + '</dl>' +
    '<section class="panel"><h2>' + t('distribution') + '</h2><dl class="stats distribution">' +
    Object.entries(progress.distribution).map(([key, n]) =>
      smallStat(key, n, { cls: 'stat-' + key, ratio: finished.length ? n / totalFinished : 0 })).join('') +
    '</dl><h2>' + t('rewardsEarned') + '</h2><div class="quantities">' + quantity('food', progress.full) +
    quantity('fragment', progress.fragments) + '</div></section><section class="panel"><h2>' + t(week ? 'weeklyHistory' : 'allHistory') +
    '</h2>' + (finished.length ? '<ul class="rows">' + finished.map(event => {
      const { completion } = event;
      const thumb = event.photo
        ? '<button type="button" class="photo-zoom-btn" data-action="zoom-photo" data-id="' + esc(event.id) +
          '" aria-label="' + esc(t('photoZoomAria')) + '">' + picture(event.photo) + '</button>'
        : '';
      return '<li><div><strong>' + esc(event.title) + '</strong><div class="history-meta">' +
        '<span>' + esc(t('completionDate', { date: labelDate(completion.day) })) + '</span>' +
        '<span class="badge soft-muted">' + t(completion.place) + '</span>' +
        '<span class="badge ' + (completion.reward === 'food' ? 'soft-terracotta' : 'soft-muted') + '">' +
        icon(completion.reward, 13) + ' ' + t(completion.reward) + '</span></div>' + thumb +
        '</div><div class="actions">' + actButton('duplicate', 'duplicateTask', event.id, 'quiet compact', { iconName: 'plus' }) +
        actButton('edit', 'edit', event.id, 'quiet compact', { iconName: 'edit' }) +
        actButton('photo', 'managePhoto', event.id, 'secondary compact', { iconName: 'photo' }) + '</div></li>';
    }).join('') + '</ul>' : '<p class="muted">' + t('historyEmpty') + '</p>') + '</section>';
}

function noticeMessage(notice) {
  if (notice.reason === 'needFood') return t('syncRejectedFeed');
  if (notice.reason === 'alreadyCompleted') return t('syncRejectedComplete');
  if (notice.reason === 'deleted') return t('syncRejectedDeleted');
  return t('syncFailed');
}

function syncSettingsPanel() {
  const cfg = syncState.config ?? { mode: 'off', endpoint: '', anonKey: '', account: '', email: '' };
  const mode = cfg.mode || 'off';
  const pendingOps = syncState.outbox?.length ?? 0;
  const pendingMedia = Object.values(syncState.media ?? {}).filter(m => !m.uploaded).length;
  const conflicts = syncState.conflicts?.length ?? 0;
  const notices = syncState.notices ?? [];
  const badgeText = mode === 'off' ? t('syncOff') : syncing ? t('syncSyncing') :
    conflicts > 0 ? t('syncConflictCount', { n: conflicts }) :
    syncLastError ? t('syncErrorBadge') :
    pendingOps > 0 ? t('syncPending', { n: pendingOps }) :
    !syncState.lastSyncedAt ? t('syncNotYet') : t('syncSynced');
  const badgeCls = mode === 'off' ? 'soft-muted' : (conflicts > 0 || syncLastError) ? 'overdue-badge' : pendingOps > 0 ? 'soft-terracotta' : syncState.lastSyncedAt ? 'soft-green' : 'soft-muted';
  const lastSyncStr = syncState.lastSyncedAt
    ? new Intl.DateTimeFormat(lang(), { dateStyle: 'short', timeStyle: 'short' }).format(new Date(syncState.lastSyncedAt))
    : '';

  return '<section class="panel" id="sync-panel"><div class="section-heading"><h2>' + t('syncTitle') + '</h2>' +
    '<span class="badge ' + badgeCls + '">' + esc(badgeText) + '</span></div>' +
    '<p class="muted">' + t('syncIntro') + '</p>' +
    '<label for="sync-mode">' + t('syncProvider') + '</label><select id="sync-mode">' +
    [['off', 'syncOff'], ['supabase', 'syncSupabase'], ['custom', 'syncCustom']].map(([val, lbl]) =>
      '<option value="' + val + '"' + (mode === val ? ' selected' : '') + '>' + t(lbl) + '</option>').join('') +
    '</select>' +
    (mode !== 'off' ? (
      '<div class="sync-grid"><div><label for="sync-endpoint">' + t('syncEndpoint') + '</label>' +
      '<input id="sync-endpoint" type="url" autocomplete="off" spellcheck="false" placeholder="' +
      (mode === 'supabase' ? 'https://your-project.supabase.co' : location.origin) + '"></div>' +
      '<div><label for="sync-account">' + t('syncAccount') + '</label>' +
      '<input id="sync-account" type="text" maxlength="80" autocomplete="off" spellcheck="false" placeholder="default"></div></div>' +
      '<label for="sync-anon-key">' + t('syncAnonKey') + '</label>' +
      '<input id="sync-anon-key" type="password" autocomplete="off" spellcheck="false">' +
      (mode === 'supabase' ? (
        '<div class="sync-grid"><div><label for="sync-email">' + t('syncEmail') + '</label>' +
        '<input id="sync-email" type="email" autocomplete="username"></div>' +
        '<div><label for="sync-password">' + t('syncPassword') + '</label>' +
        '<input id="sync-password" type="password" autocomplete="current-password"></div></div>'
      ) : '') +
      '<div class="sync-status-row">' +
      '<span class="badge soft-muted">' + esc(t('syncPending', { n: pendingOps })) + '</span>' +
      '<span class="badge soft-muted">' + esc(t('syncMediaPending', { n: pendingMedia })) + '</span>' +
      '<span class="badge soft-muted">' + esc(t('syncDeviceShort', { id: String(syncState.deviceId || '').slice(0, 8) })) + '</span>' +
      (lastSyncStr ? '<span class="badge soft-green">' + esc(t('syncLastTime', { time: lastSyncStr })) + '</span>' : '') +
      (conflicts > 0 ? button('open-conflicts', 'syncResolve', { kind: 'primary compact', iconName: 'alert' }) : '') +
      '</div>' + (syncLastDetail ? '<p class="form-error" role="status">' + esc(syncLastDetail) + '</p>' : '') +
      '<div class="actions sync-actions">' +
      (mode === 'supabase'
        ? (syncAccessToken
          ? button('sync-now', 'syncNow', { kind: 'primary', iconName: 'sync', disabled: syncing }) +
            button('sync-signin', 'syncSignIn', { iconName: 'cloud', disabled: syncing })
          : button('sync-signin', 'syncSignIn', { kind: 'primary', iconName: 'cloud', disabled: syncing }))
        : button('sync-now', 'syncNow', { kind: 'primary', iconName: 'sync', disabled: syncing })) +
      button('sync-copy-link', 'syncCopyLink', { kind: 'secondary', iconName: 'cloud' }) +
      button('sync-disconnect', 'syncDisconnect', { kind: 'quiet' }) +
      '</div>'
    ) : '') +
    (notices.length ? '<div style="margin-top:14px"><div class="section-heading"><h3>' + t('syncNoticesTitle') + '</h3>' +
      button('sync-clear-notices', 'syncNoticeClear', { kind: 'quiet compact' }) + '</div><ul class="sync-notices">' +
      notices.map(n => '<li>' + esc(labelDate(n.at.slice(0, 10))) + ' · ' + esc(noticeMessage(n)) + '</li>').join('') +
      '</ul></div>' : '') +
    '</section>';
}

function settingsView() {
  const trashed = state.events.filter(event => event.trashedAt)
    .sort((a, b) => b.trashedAt.localeCompare(a.trashedAt));
  const usedBytes = new Blob([JSON.stringify(state)]).size;
  const pct = Math.min(100, Math.round((usedBytes / rules.MAX_BACKUP_BYTES) * 100));
  const barCls = pct >= 85 ? 'high' : pct >= 60 ? 'warn' : '';
  return '<header class="page-intro"><h1>' + t('settings') + '</h1></header>' +
    syncSettingsPanel() +
    '<section class="panel"><div class="section-heading"><h2>' + t('ai') + '</h2>' +
    '<span class="badge ' + (aiMode === 'gemini' ? 'soft-terracotta' : aiMode === 'demo' ? 'soft-green' : 'soft-muted') + '">' +
    esc(t(aiMode)) + '</span></div><p class="muted">' + t('aiIntro') +
    '</p><label for="ai-mode">' + t('aiMode') + '</label><select id="ai-mode">' +
    ['manual', 'demo', 'gemini'].map(mode => '<option value="' + mode + '"' +
      (mode === aiMode ? ' selected' : '') + '>' + t(mode) + '</option>').join('') + '</select>' +
    (aiMode === 'gemini' && !isSecureContext ? '<p class="help">' + t('secureKey') + '</p>' : '') +
    (aiMode === 'gemini' && isSecureContext ? '<label for="api-key">' + t('apiKey') + '</label><input id="api-key" type="password"' +
      ' autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="key-note">' +
      '<label class="checkbox-row"><input id="api-key-session" type="checkbox"' + (rememberKeyInSession ? ' checked' : '') +
      '><span>' + t('rememberKeySession') + '</span></label>' +
      '<p id="key-note" class="muted help">' + t('keyHint') + '</p><div class="actions">' +
      button('ai-test', 'aiTestBtn', { kind: 'secondary compact', iconName: 'bolt' }) +
      button('key-clear', 'clearKey', { kind: 'quiet compact' }) + '</div>' +
      '<p id="ai-test-result" class="help muted" role="status"></p>' +
      '<label for="ai-model">' + t('aiModelLabel') + '</label><input id="ai-model" type="text" maxlength="79"' +
      ' autocapitalize="none" spellcheck="false" placeholder="' + defaultModel + '">' +
      '<label for="portrait-model">' + t('imageModelLabel') + '</label><input id="portrait-model" type="text" maxlength="79"' +
      ' autocapitalize="none" spellcheck="false" placeholder="' + imageModel + '">' : '') +
    '</section><section class="panel"><h2>' + t('backup') + '</h2><p class="muted">' + t('backupInfo') +
    '</p><div class="storage-meter"><div class="storage-meter-head"><span>' + t('storageUsage') + '</span><span>' +
    esc(formatBytes(usedBytes)) + ' / 16 MB (' + pct + '%)</span></div>' +
    '<div class="storage-meter-bar" aria-hidden="true"><span class="' + barCls + '" style="width:' + Math.max(2, pct) + '%"></span></div></div>' +
    '<div class="actions" style="margin-top:12px">' + button('export', 'export') + '<label class="secondary file-label">' + t('import') +
    '<input type="file" id="backup-file" accept=".json,application/json" aria-label="' + t('import') +
    '"></label></div></section><section class="panel"><div class="section-heading"><h2>' + t('trash') + '</h2>' +
    (trashed.length ? button('empty-trash', 'emptyTrash', { kind: 'quiet danger', iconName: 'trash' }) : '') +
    '</div><p class="muted">' + t('trashInfo') + '</p>' + (trashed.length ? '<ul class="rows">' +
      trashed.map(event => '<li><strong>' + esc(event.title) + '</strong><div class="actions">' +
        actButton('restore', 'restore', event.id) + actButton('delete', 'delete', event.id, 'quiet danger') +
        '</div></li>').join('') + '</ul>' : '<p class="muted">' + t('trashEmpty') + '</p>') + '</section>';
}

function syncAiFields() {
  const keyField = document.querySelector('#api-key');
  const modelField = document.querySelector('#ai-model');
  const portraitField = document.querySelector('#portrait-model');
  if (keyField) keyField.value = apiKey;
  if (modelField) modelField.value = aiModel;
  if (portraitField) portraitField.value = portraitModel;
}

function syncCloudFields() {
  const cfg = syncState.config ?? {};
  const ep = document.querySelector('#sync-endpoint');
  const acc = document.querySelector('#sync-account');
  const key = document.querySelector('#sync-anon-key');
  const em = document.querySelector('#sync-email');
  const pw = document.querySelector('#sync-password');
  if (ep) ep.value = cfg.endpoint || '';
  if (acc) acc.value = cfg.account || '';
  if (key) key.value = cfg.anonKey || '';
  if (em) em.value = cfg.email || '';
  if (pw) pw.value = syncPassword;
}

function openDialog(title, content) {
  if (!dialog.open && document.activeElement instanceof HTMLElement) {
    lastDialogTrigger = document.activeElement;
  }
  cancelDialogWork?.();
  cancelDialogWork = null;
  dialog.innerHTML = '<header class="dialog-head"><h2 id="dialog-title">' + t(title) +
    '</h2><button class="quiet close" type="button" data-action="dismiss" aria-label="' + t('close') +
    '">×</button></header>' + content;
  if (!dialog.open) dialog.showModal();
  fitDialogToViewport();
  dialog.querySelector('.dialog-body')?.scrollTo(0, 0);
  dialog.querySelector('[data-initial-focus]')?.focus();
}

function fitDialogToViewport() {
  const viewport = window.visualViewport;
  if (!viewport || !dialog.open || viewport.scale !== 1 || viewport.height >= window.innerHeight - 80) {
    dialog.classList.remove('keyboard-shown');
    return;
  }
  dialog.style.setProperty('--visible-height', Math.floor(viewport.height) + 'px');
  dialog.style.setProperty('--visible-top', Math.round(viewport.offsetTop) + 'px');
  dialog.classList.add('keyboard-shown');
}

window.visualViewport?.addEventListener('resize', fitDialogToViewport);
window.visualViewport?.addEventListener('scroll', fitDialogToViewport);

function dismiss(restoreFocus = true) {
  cancelDialogWork?.();
  cancelDialogWork = null;
  dialog.close();
  dialog.replaceChildren();
  if (restoreFocus && lastDialogTrigger?.isConnected) {
    lastDialogTrigger.focus({ preventScroll: true });
  }
  lastDialogTrigger = null;
}

dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) dismiss(); });

function messageSlot() {
  return '<p class="form-error" role="alert"></p>';
}

function dialogActions(primary, extra = '') {
  return '<div class="dialog-actions">' + extra + button('dismiss', 'cancel') +
    '<button class="primary" type="submit">' + t(primary) + '</button></div>';
}

function openPhotoLightbox(task) {
  if (!task?.photo) return;
  openDialog('photoZoomTitle', '<div class="dialog-body"><h3 class="event-heading">' + esc(task.title) +
    '</h3><img class="lightbox-img" alt="' + esc(t('photoAlt')) + '" src="' + esc(task.photo) +
    '"></div><div class="dialog-actions">' + button('dismiss', 'close') + '</div>');
}

function openConflictsDialog() {
  const conflicts = syncState.conflicts ?? [];
  if (!conflicts.length) return;
  const items = conflicts.map(c => {
    if (c.kind === 'reschedule') {
      return '<div class="conflict-card" data-conflict-id="' + esc(c.id) + '"><p>' +
        esc(t('syncConflictDateDesc', { title: c.title })) + '</p><div class="actions">' +
        '<button type="button" class="primary compact" data-action="resolve-date" data-id="' + esc(c.id) + '" data-value="local">' +
        esc(t('syncKeepLocal', { due: labelDate(c.local.due), days: c.local.days })) + '</button>' +
        '<button type="button" class="secondary compact" data-action="resolve-date" data-id="' + esc(c.id) + '" data-value="remote">' +
        esc(t('syncKeepRemote', { due: labelDate(c.remote.due), days: c.remote.days })) + '</button></div></div>';
    }
    const imgUrl = syncState.media?.[c.photoRef?.hash]?.dataUrl ?? null;
    return '<div class="conflict-card" data-conflict-id="' + esc(c.id) + '"><p>' +
      esc(t('syncConflictPhotoDesc', { title: c.title })) + '</p>' + picture(imgUrl) +
      '<div class="actions" style="margin-top:8px">' +
      '<button type="button" class="primary compact" data-action="resolve-photo" data-id="' + esc(c.id) + '" data-value="attach">' +
      esc(t('syncAttachPhoto')) + '</button>' +
      '<button type="button" class="quiet compact" data-action="resolve-photo" data-id="' + esc(c.id) + '" data-value="skip">' +
      esc(t('syncDiscardPhoto')) + '</button></div></div>';
  }).join('');
  openDialog('syncConflictTitle', '<div class="dialog-body">' + items + messageSlot() + '</div>' +
    '<div class="dialog-actions">' + button('dismiss', 'close') + '</div>');
}

async function resolveDateConflict(conflictId, choice) {
  const conflict = (syncState.conflicts ?? []).find(c => c.id === conflictId);
  if (!conflict) return;
  const chosen = choice === 'local' ? conflict.local : conflict.remote;
  await commitSynced(
    data => {
      const ev = data.events.find(item => item.id === conflict.eventId);
      if (!ev) return;
      rules.saveEvent(data, ev.id, {
        title: ev.title, details: ev.details, important: ev.important,
        due: chosen.due, days: chosen.days, tagText: ev.tags.join(', '),
      });
    },
    ({ syncState: s }) => {
      s.conflicts = (s.conflicts ?? []).filter(c => c.id !== conflictId);
      if (s.config?.mode !== 'off') {
        s.outbox.push(createOp({
          deviceId: s.deviceId, kind: 'event.update', entityId: conflict.eventId,
          baseRev: conflict.currentRev,
          payload: { due: chosen.due, days: chosen.days, forceResolve: true },
        }));
      }
    },
    'syncConflictResolved',
    dialog.querySelector('.form-error'),
  );
  if (syncState.conflicts.length) openConflictsDialog();
}

async function resolvePhotoConflict(conflictId, choice) {
  const conflict = (syncState.conflicts ?? []).find(c => c.id === conflictId);
  if (!conflict) return;
  const dataUrl = syncState.media?.[conflict.photoRef?.hash]?.dataUrl ?? null;
  await commitSynced(
    data => {
      if (choice === 'attach' && dataUrl) {
        const ev = data.events.find(item => item.id === conflict.eventId);
        if (ev?.completion) rules.putPhoto(data, ev.id, dataUrl);
      }
    },
    ({ syncState: s }) => {
      s.conflicts = (s.conflicts ?? []).filter(c => c.id !== conflictId);
      if (choice === 'attach' && s.config?.mode !== 'off') {
        s.outbox.push(createOp({
          deviceId: s.deviceId, kind: 'event.photo', entityId: conflict.eventId,
          baseRev: s.revs?.[conflict.eventId]?.rev ?? 0,
          payload: { photoRef: conflict.photoRef },
        }));
      }
    },
    'syncConflictResolved',
    dialog.querySelector('.form-error'),
  );
  if (syncState.conflicts.length) openConflictsDialog();
}

function lookChanged(saved, draft) {
  return saved.name !== draft.name || saved.fur !== draft.fur || saved.face !== draft.face ||
    saved.outfit !== draft.outfit || JSON.stringify(saved.portrait) !== JSON.stringify(draft.portrait);
}

function editPet() {
  const { name, fur, face, outfit, portrait } = state.pet;
  const savedLook = { name, fur, face, outfit, portrait };
  let look = { name, fur, face, outfit, portrait };
  let reference = null;
  let crop = defaultCrop();
  let generated = false;
  let work = null;
  const level = rules.totals(state).level;
  const palette = { cream: 'cream', peach: 'peach', slate: 'slate' };
  const choices = (field, keys) => '<fieldset><legend>' + t(field === 'outfit' ? 'outfits' : field) +
    '</legend><div class="segments">' + keys.map(key => {
      const locked = field === 'outfit' && rules.styles[key] > level;
      return '<label><input type="radio" name="' + field + '" value="' + key + '"' +
        (locked ? ' disabled' : '') + '><span>' +
        (field === 'fur' ? '<i class="fur-swatch ' + palette[key] + '" aria-hidden="true"></i>' : '') +
        (field === 'outfit' ? icon(key, 15) : '') +
        t(key) + (locked ? '<small>' + t('unlockLevel', { n: rules.styles[key] }) + '</small>' : '') +
        '</span></label>';
    }).join('') + '</div></fieldset>';
  openDialog('petCustomize', '<form id="pet-editor" novalidate><div class="dialog-body pet-editor-layout">' +
    '<div class="pet-preview"><div class="pet-preview-inner">' +
    '<span class="preview-state saved" role="status">' + t('petSavedBadge') + '</span>' +
    '<div class="preview-art"></div>' +
    '<strong class="pet-caption"></strong><small class="portrait-source"></small></div>' +
    '<details class="portrait-comparison" hidden><summary>' + t('portraitCompare') + '</summary>' +
    '<div class="compare-looks"><div class="saved-look">' + petArt(savedLook) +
    '<small>' + t('portraitSaved') + '</small></div><div class="new-look"><div></div><small>' +
    t('portraitDraft') + '</small></div></div>' +
    '</details></div>' +
    '<div class="pet-controls"><label for="pet-name">' + t('petName') + '</label><input id="pet-name" name="name" type="text" maxlength="32"' +
    ' placeholder="' + t('petDefaultName') + '"><div class="built-in-controls">' + choices('fur', rules.furColors) + choices('face', rules.faces) +
    '</div>' + choices('outfit', Object.keys(rules.styles)) +
    '<div class="portrait-help"><p class="help muted">' + t('portraitControls') + '</p>' + button('remove-portrait', 'portraitRemove') + '</div>' +
    '<section class="photo-studio"><h3>' + t('photoStudio') + '</h3><p class="help muted">' + t('photoStudioIntro') + '</p>' +
    '<label class="secondary file-label">' + t('portraitFile') +
    '<input type="file" accept="image/*" aria-label="' + t('portraitFile') + '"></label>' +
    '<div class="crop-editor" hidden><canvas class="crop-preview" width="264" height="264" role="img" aria-label="' +
    t('cropTitle') + '"></canvas><fieldset><legend>' + t('cropTitle') + '</legend>' +
    [['zoom', 'cropZoom', 100, 300], ['x', 'cropHorizontal', 0, 100], ['y', 'cropVertical', 0, 100]]
      .map(([key, title, min, max]) => '<label for="crop-' + key + '">' + t(title) +
        '</label><input id="crop-' + key + '" name="crop-' + key + '" type="range" min="' + min +
        '" max="' + max + '" value="' + crop[key] + '">').join('') +
    button('crop-reset', 'cropReset', { kind: 'quiet' }) + '</fieldset></div>' +
    '<p class="help muted">' + t('portraitLocalHelp') + '</p><p class="help muted">' +
    t(isSecureContext ? 'portraitCloudHelp' : 'secureKey') + '</p><div class="actions">' +
    button('portrait-local', 'portraitLocal') + button('portrait-gemini', 'portraitGemini') +
    button('portrait-stop', 'portraitStop') + button('portrait-discard', 'portraitDiscard', { kind: 'quiet' }) +
    '</div><p class="portrait-status help" role="status"></p></section>' +
    '<div class="actions look-tools">' + button('reset-pet', 'petReset', { kind: 'quiet' }) +
    button('random-pet', 'petRandom', { kind: 'quiet' }) + '</div>' + messageSlot() + '</div></div>' +
    dialogActions('save') + '</form>');
  const form = dialog.querySelector('form');
  const input = form.querySelector('input[type="file"]');
  const cropEditor = form.querySelector('.crop-editor');
  const cropCanvas = form.querySelector('.crop-preview');
  const comparison = form.querySelector('.portrait-comparison');
  const notice = form.querySelector('.portrait-status');
  const stateBadge = form.querySelector('.preview-state');
  const control = action => form.querySelector('[data-action="' + action + '"]');
  const pending = () => Boolean(work);
  function refresh() {
    const dirty = lookChanged(savedLook, look);
    stateBadge.textContent = t(dirty ? 'petUnsaved' : 'petSavedBadge');
    stateBadge.className = 'preview-state ' + (dirty ? 'unsaved' : 'saved');
    form.querySelector('.preview-art').innerHTML = petArt(look);
    form.querySelector('.pet-caption').textContent = petName(look);
    form.querySelector('.portrait-source').textContent = look.portrait ? t(portraitLabel(look)) : '';
    form.querySelector('.portrait-help').hidden = !look.portrait;
    form.querySelector('.built-in-controls').hidden = Boolean(look.portrait);
    cropEditor.hidden = !reference;
    cropEditor.querySelector('fieldset').disabled = pending();
    comparison.hidden = !generated;
    if (generated) comparison.querySelector('.new-look > div').innerHTML = petArt(look);
    control('portrait-discard').hidden = !generated || pending();
    control('portrait-local').disabled = !reference || pending();
    control('portrait-gemini').disabled = !reference || pending() || !isSecureContext;
    control('portrait-stop').hidden = !pending();
    form.querySelector('button[type="submit"]').disabled = pending();
  }
  function syncControls() {
    form.elements.name.value = look.name;
    for (const field of ['fur', 'face', 'outfit']) form.elements[field].value = look[field];
    refresh();
  }
  function stop() {
    work?.abort();
    work = null;
  }
  function refreshCrop() {
    for (const key of ['x', 'y', 'zoom']) form.elements['crop-' + key].value = crop[key];
    if (reference) drawCrop(cropCanvas, reference, crop);
  }
  cancelDialogWork = stop;
  form.addEventListener('input', event => {
    const { name: field, value } = event.target;
    if (['name', 'fur', 'face', 'outfit'].includes(field)) { look[field] = value; refresh(); }
    if (field?.startsWith('crop-') && reference && !pending()) {
      crop[field.slice(5)] = Number(value);
      refreshCrop();
      if (generated) notice.textContent = t('cropChanged');
    }
  });
  control('crop-reset').addEventListener('click', () => {
    crop = defaultCrop();
    refreshCrop();
    if (generated) notice.textContent = t('cropChanged');
  });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    stop();
    const request = new AbortController();
    work = request;
    reference = null;
    notice.textContent = t('photoLoading');
    refresh();
    try {
      const photo = await decodePhoto(await compressPhoto(file));
      if (work === request) {
        reference = photo;
        crop = defaultCrop();
        refreshCrop();
        notice.textContent = t(generated ? 'cropChanged' : 'photoReady');
      }
    } catch (error) {
      if (work === request) notice.textContent = t(error.message === 'photoSize' ? 'photoSize' : 'photoProblem');
    } finally {
      if (work === request) { work = null; refresh(); }
    }
  });
  async function generate(cloud) {
    if (!reference || pending() || busy || (cloud && !isSecureContext)) return;
    if (cloud && !apiKey) { notice.textContent = t('aiNoKey'); return; }
    const request = new AbortController();
    work = request;
    notice.textContent = t('portraitWorking');
    refresh();
    const timer = cloud ? setTimeout(() => request.abort(), 60_000) : null;
    try {
      const square = croppedPhoto(reference, crop);
      const image = await (cloud ? geminiPortrait({ reference: square, apiKey, model: portraitModel || imageModel, signal: request.signal })
        : localPortrait(square));
      if (request.signal.aborted) throw new Error('imageTimeout');
      if (work === request) { look.portrait = image; generated = true; notice.textContent = t('portraitReady'); }
    } catch (error) {
      if (work === request) notice.textContent = request.signal.aborted ? t('imageTimeout') :
        cloud ? (errors.has(error.message) ? errorText(error) : t('imageNetwork')) : t('photoProblem');
    } finally {
      clearTimeout(timer);
      if (work === request) { work = null; refresh(); }
    }
  }
  control('portrait-local').addEventListener('click', () => generate(false));
  control('portrait-gemini').addEventListener('click', () => generate(true));
  control('portrait-stop').addEventListener('click', () => { stop(); notice.textContent = t('portraitCancelled'); refresh(); });
  control('portrait-discard').addEventListener('click', () => {
    look.portrait = portrait;
    generated = false;
    comparison.open = false;
    notice.textContent = t('portraitDiscarded');
    refresh();
  });
  control('remove-portrait').addEventListener('click', () => {
    stop(); look.portrait = null; generated = false; comparison.open = false; notice.textContent = ''; refresh();
  });
  control('reset-pet').addEventListener('click', () => {
    stop(); reference = null; generated = false; comparison.open = false;
    look = rules.defaultLook(); notice.textContent = ''; syncControls();
  });
  control('random-pet').addEventListener('click', () => {
    if (pending()) return;
    const pick = options => options[Math.floor(Math.random() * options.length)];
    look.fur = pick(rules.furColors);
    look.face = pick(rules.faces);
    look.outfit = pick(Object.keys(rules.styles).filter(key => rules.styles[key] <= level));
    look.portrait = null;
    generated = false;
    comparison.open = false;
    notice.textContent = '';
    syncControls();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending() || busy) return;
    const portraitRef = look.portrait?.image ? { source: look.portrait.source, ref: await hashDataUrl(look.portrait.image) } : null;
    commitSynced(
      data => rules.customizePet(data, look),
      ({ after, syncState: s }) => {
        if (s.config?.mode === 'off') return;
        if (portraitRef?.ref && !s.media[portraitRef.ref.hash]) {
          s.media[portraitRef.ref.hash] = { dataUrl: look.portrait.image, ...portraitRef.ref, uploaded: false };
        }
        s.outbox.push(createOp({
          deviceId: s.deviceId, kind: 'pet.look',
          payload: { name: after.pet.name, fur: after.pet.fur, face: after.pet.face, outfit: after.pet.outfit, portraitRef },
        }));
      },
      'petSaved',
      form.querySelector('.form-error'),
    );
  });
  syncControls();
}

function readEditor(form) {
  const data = new FormData(form);
  return {
    title: String(data.get('title')), details: String(data.get('details')), due: String(data.get('due')),
    important: data.get('important') === 'yes',
    days: data.get('days') === '' ? NaN : Number(data.get('days')), tagText: String(data.get('tags')),
    repeat: String(data.get('repeat') || 'none'),
  };
}

function allUsedTags() {
  const map = new Map();
  for (const ev of state.events) {
    if (ev.trashedAt) continue;
    for (const label of ev.tags) {
      const k = rules.tagKey(label);
      if (!map.has(k)) map.set(k, label);
    }
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b, lang())).slice(0, 8);
}

function editEvent(task, preset = null, template = null, parseNotice = null) {
  const today = rules.localDate();
  const defaults = preset === 'q1' ? { important: true, due: today, days: 3 }
    : preset === 'q2' ? { important: true, due: addDays(today, 7), days: 3 }
    : preset === 'q3' ? { important: false, due: today, days: 3 }
    : { important: false, due: '', days: 3 };
  const old = task ?? (template ? {
    title: template.title, details: template.details, important: template.important,
    due: template.keepDue ? (template.due || '') : '', days: template.days, tags: [...template.tags], repeat: template.repeat ?? 'none', changes: [],
  } : { title: '', details: '', ...defaults, changes: [], tags: [] });
  const changes = old.changes.length ? '<details class="changes"><summary>' + t('changes') + '</summary><ul>' +
    old.changes.slice().reverse().map(change => '<li>' + esc(labelDate(change.at.slice(0, 10))) + ' · ' +
      esc(t('changeLine', {
        oldDue: labelDate(change.oldDue), due: labelDate(change.due), oldDays: change.oldDays, days: change.days,
      })) + '</li>').join('') + '</ul></details>' : '';
  const ai = aiMode === 'manual' ? '' : '<div class="ai-box"><div class="ai-box-head"><strong>' + t(aiMode) + '</strong>' +
    '<span class="badge ' + (aiMode === 'gemini' ? 'soft-terracotta' : 'soft-green') + '">' + esc(t(aiMode)) + '</span></div>' +
    (aiMode === 'gemini' ? '<p class="muted help">' + t('aiConsent') + '</p>' : '') + button('ask-ai', 'aiButton') +
    '<div class="ai-result" role="status" aria-live="polite"></div></div>';
  const existingTags = allUsedTags();
  const tagSuggestions = existingTags.length
    ? '<div class="quick-chips">' + existingTags.map(lbl =>
      '<button type="button" class="chip-btn" data-add-tag="' + esc(lbl) + '">+ ' + esc(lbl) + '</button>').join('') + '</div>'
    : '';
  const datePresets = '<div class="quick-chips">' + [
    [today, 'presetToday'],
    [addDays(today, 1), 'presetTomorrow'],
    [addDays(today, 3), 'presetPlus3'],
    [nextMonday(today), 'presetNextMon'],
    ['', 'presetClear'],
  ].map(([val, key]) => '<button type="button" class="chip-btn" data-set-due="' + esc(val) + '">' + esc(t(key)) + '</button>').join('') + '</div>';

  const parseBanner = parseNotice
    ? '<div class="reward-preview ' + (parseNotice.source === 'gemini' ? 'is-acorn' : 'is-fragment') + '">' +
      icon('bolt', 15) + '<span><strong>' + esc(t(parseNotice.labelKey)) + '</strong>' +
      (parseNotice.reason ? ' · ' + esc(parseNotice.reason) : '') + '</span></div>'
    : '';
  openDialog(task ? 'edit' : 'newEvent',
    '<form id="event-form" novalidate><div class="dialog-body">' + parseBanner + '<label for="task-title">' + t('title') +
    '</label><input id="task-title" name="title" value="' + esc(old.title) + '" maxlength="120" required placeholder="' +
    t('titlePlaceholder') + '" data-initial-focus><label for="task-details">' + t('details') +
    '</label><textarea id="task-details" name="details" maxlength="1000" rows="2">' + esc(old.details) +
    '</textarea><label for="task-tags">' + t('tags') + '</label><input id="task-tags" name="tags" maxlength="130"' +
    ' aria-describedby="tag-hint" value="' + esc(old.tags.join(', ')) + '">' + tagSuggestions +
    '<p id="tag-hint" class="help muted">' + t('tagHint') +
    '</p><fieldset><legend>' + t('importance') + '</legend><div class="segments">' +
    ['yes', 'no'].map(choice => '<label><input type="radio" name="important" value="' + choice + '"' +
      (old.important === (choice === 'yes') ? ' checked' : '') + '><span>' + t(choice === 'yes' ? 'important' : 'notImportant') +
      '</span></label>').join('') + '</div></fieldset><div class="form-grid"><div><label for="task-due">' + t('due') +
    '</label><input type="date" id="task-due" name="due" value="' + esc(old.due) +
    '"></div><div><label for="task-days">' + t('days') + '</label><input type="number" name="days" id="task-days"' +
    ' min="0" max="365" step="1" inputmode="numeric" aria-describedby="days-note" value="' + old.days +
    '"></div></div>' + datePresets + '<p id="days-note" class="help muted">' + t('daysHint') +
    '</p><label for="task-repeat">' + t('repeatLabel') + '</label><select id="task-repeat" name="repeat">' +
    rules.repeatRules.map(rule => '<option value="' + rule + '"' +
      ((old.repeat ?? 'none') === rule ? ' selected' : '') + '>' + t(repeatLabelKey(rule)) + '</option>').join('') +
    '</select><p class="help muted">' + t('repeatHint') +
    '</p><p class="placement" role="status"></p>' +
    (task?.due ? '<div class="actions calendar-link">' + actButton('calendar', 'calendarExport', task.id) +
      '<small class="muted">' + t('calendarHelp') + '</small></div>' : '') + ai + changes + messageSlot() + '</div>' +
    dialogActions('save', task && !task.completion ? actButton('trash', 'moveTrash', task.id, 'quiet danger') : '') + '</form>');
  const form = dialog.querySelector('form');
  const feedback = form.querySelector('.form-error');
  const date = form.elements.due;
  const preview = () => updatePlacement(form);
  if (aiMode !== 'manual') setupAi(form, preview);
  form.addEventListener('click', event => {
    const dueBtn = event.target.closest('[data-set-due]');
    if (dueBtn) {
      date.value = dueBtn.dataset.setDue;
      preview();
      return;
    }
    const tagBtn = event.target.closest('[data-add-tag]');
    if (tagBtn) {
      const label = tagBtn.dataset.addTag;
      const current = form.elements.tags.value.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
      const seen = new Set(current.map(rules.tagKey));
      if (!seen.has(rules.tagKey(label)) && current.length < rules.MAX_TAGS) {
        current.push(label);
        form.elements.tags.value = current.join(', ');
      }
    }
  });
  form.addEventListener('input', preview);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (date.validity.badInput || !date.validity.valid && date.value) { report(new Error('badDate'), feedback); return; }
    const fields = readEditor(form);
    commitSynced(
      data => rules.saveEvent(data, task?.id, fields),
      ({ after, syncState: s }) => {
        if (s.config?.mode === 'off') return;
        const saved = task?.id ? after.events.find(e => e.id === task.id) : after.events.at(-1);
        if (!saved) return;
        if (!task?.id) {
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.create', entityId: saved.id, baseRev: 0, at: saved.createdAt,
            payload: {
              id: saved.id, title: saved.title, details: saved.details, important: saved.important,
              due: saved.due, days: saved.days, tags: saved.tags, createdAt: saved.createdAt,
              ...(saved.repeat ? { repeat: saved.repeat } : {}),
            },
          }));
        } else {
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.update', entityId: saved.id,
            baseRev: s.revs?.[saved.id]?.rev ?? 0,
            payload: {
              title: saved.title, details: saved.details, important: saved.important,
              due: saved.due, days: saved.days, tags: saved.tags,
              repeat: saved.repeat ?? 'none',
            },
          }));
        }
      },
      'eventSaved',
      feedback,
    );
  });
  preview();
}

function viewTask(task) {
  const repeatText = task.repeat ? ' · ' + t(repeatLabelKey(task.repeat)) : '';
  openDialog('viewTask', '<div class="dialog-body"><h3 class="event-heading">' + esc(task.title) +
    '</h3><p class="muted">' + esc(labelDate(task.due)) + ' · ' + t(rules.placement(task)) + esc(repeatText) + '</p>' +
    taskTags(task) + (task.details ? '<p class="task-description">' + esc(task.details) + '</p>' : '') +
    '</div><div class="dialog-actions">' + button('dismiss', 'close') +
    (task.due ? actButton('calendar-options', 'calendarAdd', task.id) : '') + actButton('edit', 'edit', task.id) +
    actButton('complete', 'complete', task.id, 'primary') + '</div>');
}

function updatePlacement(form) {
  const fields = readEditor(form);
  const date = form.elements.due;
  const el = form.querySelector('.placement');
  const needsDue = fields.important || (fields.repeat && fields.repeat !== 'none');
  date.required = Boolean(needsDue);
  const valid = Number.isInteger(fields.days) && fields.days >= 0 && fields.days <= 365 &&
    !date.validity.badInput && (!fields.due || Number.isFinite(rules.dayNumber(fields.due)));
  if (!valid) { el.textContent = ''; el.className = 'placement'; return; }
  if (needsDue && !fields.due) {
    el.textContent = t('needDate');
    el.className = 'placement is-warn';
    return;
  }
  const place = rules.placement(fields);
  el.textContent = t('preview') + ' · ' + t(place);
  el.className = 'placement is-' + place;
}

function setupAi(form, preview) {
  let request = null;
  const ask = form.querySelector('[data-action="ask-ai"]');
  const result = form.querySelector('.ai-result');
  function cancel() {
    request?.abort();
    request = null;
    ask.disabled = false;
  }
  cancelDialogWork = cancel;
  form.addEventListener('input', () => {
    if (request || result.firstChild) {
      cancel();
      result.textContent = t('aiEdit');
    }
  });
  ask.addEventListener('click', async () => {
    if (busy) return;
    const { title, due } = readEditor(form);
    if (!title.trim()) { result.textContent = t('titleError'); return; }
    const mode = aiMode;
    const controller = new AbortController();
    request = controller;
    ask.disabled = true;
    result.textContent = t('aiLooking');
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const suggestion = await providers[mode]({
        title: title.trim(), due, today: rules.localDate(), language: lang(), apiKey, model: aiModel || defaultModel, signal: controller.signal,
      });
      if (request !== controller || !dialog.open) return;
      const { important, days, reason } = suggestion;
      const heading = document.createElement('strong');
      heading.textContent = t('aiResult', { type: t(mode), importance: t(important ? 'important' : 'notImportant'), days });
      const description = document.createElement('p');
      description.textContent = reason + (important && !due ? ' ' + t('aiNewDate') : '');
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'secondary';
      apply.textContent = t('aiApply');
      apply.addEventListener('click', () => {
        form.elements.important.value = important ? 'yes' : 'no';
        form.elements.days.value = days;
        result.textContent = t('aiApplied');
        preview();
        form.querySelector('button[type="submit"]').focus();
      });
      result.replaceChildren(heading, description, apply);
    } catch (error) {
      if (request === controller && dialog.open) result.textContent = errorText(error);
    } finally {
      clearTimeout(timer);
      if (request === controller) { request = null; ask.disabled = false; }
    }
  });
}

function quickTrashTask(task) {
  if (!task || task.completion || task.trashedAt || busy) return;
  const trashedId = task.id;
  commitSynced(
    data => rules.moveToTrash(data, trashedId),
    ({ after, syncState: s }) => {
      if (s.config?.mode === 'off') return;
      const ev = after.events.find(e => e.id === trashedId);
      s.outbox.push(createOp({
        deviceId: s.deviceId, kind: 'event.trash', entityId: trashedId,
        baseRev: s.revs?.[trashedId]?.rev ?? 0,
        payload: { trashedAt: ev?.trashedAt },
      }));
    },
    'trashed',
    undefined,
    undefined,
    () => () => {
      commitSynced(
        data => rules.restoreEvent(data, trashedId),
        ({ syncState: s }) => {
          if (s.config?.mode === 'off') return;
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.restore', entityId: trashedId,
            baseRev: s.revs?.[trashedId]?.rev ?? 0,
          }));
        },
        'restored',
      );
    },
  );
}

function quickCompleteTask(task) {
  if (!task || task.completion || task.trashedAt || busy) return;
  let spawned = null;
  commitSynced(
    data => {
      const reward = rules.completeEvent(data, task.id, null);
      if (reward) {
        const doneEv = data.events.find(item => item.id === task.id);
        spawned = rules.spawnNextOccurrence(data, doneEv);
      }
      return reward;
    },
    ({ after, result, syncState: s }) => {
      if (s.config?.mode === 'off' || !result) return;
      const ev = after.events.find(item => item.id === task.id);
      if (!ev?.completion) return;
      s.outbox.push(createOp({
        deviceId: s.deviceId, kind: 'event.complete', entityId: task.id,
        baseRev: s.revs?.[task.id]?.rev ?? 0,
        payload: { completion: ev.completion, photoRef: null },
      }));
      if (spawned) {
        s.outbox.push(createOp({
          deviceId: s.deviceId, kind: 'event.create', entityId: spawned.id, baseRev: 0, at: spawned.createdAt,
          payload: {
            id: spawned.id, title: spawned.title, details: spawned.details, important: spawned.important,
            due: spawned.due, days: spawned.days, tags: spawned.tags, createdAt: spawned.createdAt,
            repeat: spawned.repeat,
          },
        }));
      }
    },
    reward => {
      const baseKey = reward === 'food' ? 'earnedFood' : reward === 'fragment' ? 'earnedFragment' : 'alreadyDone';
      if (spawned) return 'raw:' + t(baseKey) + ' ' + t('repeatSpawned', { date: labelDate(spawned.due) });
      return baseKey;
    },
  );
}

function managePhoto(task, finishing) {
  const isOverdue = finishing && Boolean(task.due && task.due < rules.localDate());
  const nextDue = finishing && task.repeat ? rules.nextRepeatDue(task.due, task.repeat) : '';
  const rewardBanner = finishing
    ? '<div class="reward-preview ' + (isOverdue ? 'is-fragment' : 'is-acorn') + '">' +
      icon(isOverdue ? 'fragment' : 'food', 16) + '<span>' +
      t(isOverdue ? 'rewardPreviewFragment' : 'rewardPreviewAcorn') +
      (nextDue ? ' ' + t('repeatNextPreview', { date: labelDate(nextDue) }) : '') + '</span></div>'
    : '';
  openDialog(finishing ? 'confirmFinish' : 'managePhoto',
    '<form id="photo-form"><div class="dialog-body"><h3 class="event-heading">' + esc(task.title) + '</h3>' +
    (finishing ? '<p class="muted">' + t('finishHint') + '</p>' : '') +
    rewardBanner +
    '<p class="help muted">' + t('optionalPhoto') + '</p><div class="actions">' +
    '<label class="secondary file-label">' + t('choosePhoto') + '<input type="file" accept="image/*" aria-label="' +
    t('choosePhoto') + '"></label><label class="secondary file-label">' + t('takePhoto') +
    '<input type="file" accept="image/*" capture="environment" aria-label="' + t('takePhoto') + '"></label>' +
    button('remove-photo', 'removePhoto', { kind: 'quiet danger' }) +
    '</div><p class="photo-status" role="status"></p><div class="photo-preview"></div>' + messageSlot() +
    '</div>' + dialogActions(finishing ? 'confirmFinish' : 'save') + '</form>');
  const form = dialog.querySelector('form');
  const note = form.querySelector('.photo-status');
  const remove = form.querySelector('[data-action="remove-photo"]');
  let photo = task.photo, operation = 0, pending = false;
  const refresh = () => {
    form.querySelector('.photo-preview').innerHTML = picture(photo);
    remove.hidden = !photo && !pending;
    form.querySelector('button[type="submit"]').disabled = pending;
  };
  cancelDialogWork = () => { operation++; };
  refresh();
  remove.addEventListener('click', () => { if (busy) return; operation++; pending = false; photo = null; note.textContent = ''; refresh(); });
  form.querySelectorAll('input[type="file"]').forEach(input => input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file || busy) return;
    const own = ++operation;
    pending = true;
    note.textContent = t('photoLoading');
    refresh();
    try {
      const encoded = await compressPhoto(file);
      if (own === operation) { photo = encoded; note.textContent = t('photoReady'); }
    } catch (error) {
      if (own === operation) note.textContent = t(error.message === 'photoSize' ? 'photoSize' : 'photoProblem');
    } finally {
      if (own === operation) { pending = false; refresh(); }
    }
  }));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const error = form.querySelector('.form-error');
    const photoRef = photo ? await hashDataUrl(photo) : null;
    if (finishing) {
      let spawned = null;
      commitSynced(
        data => {
          const reward = rules.completeEvent(data, task.id, photo);
          if (reward) {
            const doneEv = data.events.find(item => item.id === task.id);
            spawned = rules.spawnNextOccurrence(data, doneEv);
          }
          return reward;
        },
        ({ after, result, syncState: s }) => {
          if (s.config?.mode === 'off' || !result) return;
          const ev = after.events.find(item => item.id === task.id);
          if (!ev?.completion) return;
          if (photoRef && !s.media[photoRef.hash]) {
            s.media[photoRef.hash] = { dataUrl: photo, ...photoRef, uploaded: false };
          }
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.complete', entityId: task.id,
            baseRev: s.revs?.[task.id]?.rev ?? 0,
            payload: { completion: ev.completion, photoRef },
          }));
          if (spawned) {
            s.outbox.push(createOp({
              deviceId: s.deviceId, kind: 'event.create', entityId: spawned.id, baseRev: 0, at: spawned.createdAt,
              payload: {
                id: spawned.id, title: spawned.title, details: spawned.details, important: spawned.important,
                due: spawned.due, days: spawned.days, tags: spawned.tags, createdAt: spawned.createdAt,
                repeat: spawned.repeat,
              },
            }));
          }
        },
        reward => {
          const baseKey = reward === 'food' ? 'earnedFood' : reward === 'fragment' ? 'earnedFragment' : 'alreadyDone';
          if (spawned) return 'raw:' + t(baseKey) + ' ' + t('repeatSpawned', { date: labelDate(spawned.due) });
          return baseKey;
        },
        error,
      );
    } else {
      commitSynced(
        data => rules.putPhoto(data, task.id, photo),
        ({ syncState: s }) => {
          if (s.config?.mode === 'off') return;
          if (photoRef && !s.media[photoRef.hash]) {
            s.media[photoRef.hash] = { dataUrl: photo, ...photoRef, uploaded: false };
          }
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.photo', entityId: task.id,
            baseRev: s.revs?.[task.id]?.rev ?? 0,
            payload: { photoRef },
          }));
        },
        'photoSaved',
        error,
      );
    }
  });
}

function confirmAction(title, text, action, enqueueOps, done, name = '') {
  openDialog(title, '<form><div class="dialog-body">' + (name ? '<h3 class="event-heading">' + esc(name) +
    '</h3>' : '') + '<p>' + esc(text) + '</p>' + messageSlot() + '</div>' + dialogActions(title) + '</form>');
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    commitSynced(action, enqueueOps, done, dialog.querySelector('.form-error'));
  });
}

async function mutate(run, feedback, apply) {
  if (busy || !repository) return;
  busy = true;
  if (dialog.open) dialog.setAttribute('aria-busy', 'true');
  try {
    const res = await run();
    if (res.state) state = res.state;
    if (res.syncState) syncState = res.syncState;
    apply(res.result);
    sync?.postMessage('updated');
  } catch (error) {
    report(error, feedback);
  } finally {
    busy = false;
    dialog.removeAttribute('aria-busy');
  }
}

function commitSynced(action, enqueueOps, done, feedback, afterRender, undoFactory = null) {
  return mutate(() => repository.commitSynced(action, enqueueOps), feedback, result => {
    const active = document.activeElement;
    if (feedback) dismiss(false);
    render();
    afterRender?.(result);
    if (feedback || active?.closest('main')) {
      const matching = !feedback && active?.dataset.action
        ? Array.from(main.querySelectorAll('[data-action]')).find(el => el.dataset.action === active.dataset.action &&
          el.dataset.id === active.dataset.id && el.dataset.value === active.dataset.value)
        : null;
      (matching ?? main).focus({ preventScroll: true });
    }
    const undoFn = typeof undoFactory === 'function' ? undoFactory(result) : undoFactory;
    if (done) say(typeof done === 'function' ? done(result) : done, undefined, undoFn);
    else status.textContent = '';
    if (syncEnabled() && navigator.onLine) triggerSync(false);
  });
}

function renderQuickPreview(raw) {
  const preview = main.querySelector('#quick-preview');
  if (!preview) return;
  const parsed = parseQuickInput(raw, viewDate);
  if (!parsed) { preview.innerHTML = ''; return; }
  const place = rules.placement(parsed, viewDate);
  preview.innerHTML = '<span class="quick-preview-title">' + esc(parsed.title) + '</span>' +
    '<span class="placement is-' + place + '" style="margin-top:0;padding:2px 7px;font-size:0.75rem">' + esc(t(place)) + '</span>' +
    (parsed.due ? '<span class="badge soft-muted">' + esc(labelDate(parsed.due)) + '</span>' : '') +
    (parsed.repeat !== 'none' ? '<span class="repeat-chip">' + icon('repeat', 11) + esc(t(repeatLabelKey(parsed.repeat))) + '</span>' : '') +
    parsed.tags.map(tag => '<span class="task-tag-btn">' + esc(tag) + '</span>').join('');
}

async function runQuickAiParse() {
  const input = main.querySelector('#quick-capture');
  const btn = main.querySelector('[data-action="ai-quick-parse"]');
  if (!input || busy) return;
  const raw = input.value.trim();
  if (!raw) { report(new Error('titleError')); input.focus(); return; }
  const today = rules.localDate();
  const useCloud = aiMode === 'gemini' && Boolean(apiKey) && navigator.onLine;
  if (btn) { btn.disabled = true; btn.querySelector('span').textContent = t('aiQuickParsing'); }
  try {
    let parsed = null;
    let notice = null;
    if (useCloud) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        parsed = await parseTaskWithGemini({
          text: raw, today, language: lang(), apiKey, model: aiModel || defaultModel, signal: controller.signal,
        });
        notice = { source: 'gemini', labelKey: 'aiParsedGemini', reason: parsed.reason };
      } catch (err) {
        parsed = smartLocalParse(raw, today, lang());
        const detail = err?.detail || (err?.message === 'aiTimeout' ? 'timeout' : '');
        notice = { source: 'fallback', labelKey: 'aiParsedFallback', reason: (parsed?.reason || '') + (detail ? ' [' + detail + ']' : '') };
      } finally {
        clearTimeout(timer);
      }
    } else {
      parsed = smartLocalParse(raw, today, lang());
      notice = { source: 'local', labelKey: 'aiParsedLocal', reason: parsed?.reason || '' };
    }
    if (!parsed) { report(new Error('titleError')); return; }
    quickDraft = '';
    input.value = '';
    renderQuickPreview('');
    editEvent(null, null, { ...parsed, keepDue: true }, notice);
  } finally {
    if (btn && btn.isConnected) { btn.disabled = false; btn.querySelector('span').textContent = t('aiQuickParse'); }
  }
}

function submitQuickCapture() {
  const input = main.querySelector('#quick-capture');
  if (!input || busy) return;
  const parsed = parseQuickInput(input.value, viewDate);
  if (!parsed) { report(new Error('titleError')); input.focus(); return; }
  quickDraft = '';
  let createdId = null;
  commitSynced(
    data => {
      rules.saveEvent(data, null, parsed);
      createdId = data.events.at(-1)?.id ?? null;
    },
    ({ after, syncState: s }) => {
      if (s.config?.mode === 'off' || !createdId) return;
      const saved = after.events.find(e => e.id === createdId);
      if (!saved) return;
      s.outbox.push(createOp({
        deviceId: s.deviceId, kind: 'event.create', entityId: saved.id, baseRev: 0, at: saved.createdAt,
        payload: {
          id: saved.id, title: saved.title, details: saved.details, important: saved.important,
          due: saved.due, days: saved.days, tags: saved.tags, createdAt: saved.createdAt,
          ...(saved.repeat ? { repeat: saved.repeat } : {}),
        },
      }));
    },
    () => 'raw:' + t('quickCaptureAdded', { title: parsed.title }),
    undefined,
    () => { main.querySelector('#quick-capture')?.focus(); },
    () => createdId ? () => {
      const idToUndo = createdId;
      commitSynced(
        data => rules.moveToTrash(data, idToUndo),
        ({ after, syncState: s }) => {
          if (s.config?.mode === 'off') return;
          const ev = after.events.find(e => e.id === idToUndo);
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.trash', entityId: idToUndo,
            baseRev: s.revs?.[idToUndo]?.rev ?? 0,
            payload: { trashedAt: ev?.trashedAt },
          }));
        },
        'undone',
      );
    } : null,
  );
}

function deferTask(task) {
  if (!task?.due || task.completion || task.trashedAt) return;
  const prevDue = task.due;
  const prevImportant = task.important;
  const nextDue = task.due <= viewDate ? addDays(viewDate, 1) : addDays(task.due, 1);
  commitSynced(
    data => rules.saveEvent(data, task.id, {
      title: task.title, details: task.details, important: task.important,
      due: nextDue, days: task.days, tagText: task.tags.join(', '), repeat: task.repeat ?? 'none',
    }),
    ({ syncState: s }) => {
      if (s.config?.mode === 'off') return;
      s.outbox.push(createOp({
        deviceId: s.deviceId, kind: 'event.update', entityId: task.id,
        baseRev: s.revs?.[task.id]?.rev ?? 0,
        payload: { due: nextDue, days: task.days },
      }));
    },
    () => 'raw:' + t('deferredTo', { title: task.title, date: labelDate(nextDue) }),
    undefined,
    undefined,
    () => () => {
      commitSynced(
        data => {
          const ev = rules.requireEvent(data, task.id);
          ev.due = prevDue;
          ev.important = prevImportant;
          if (ev.changes.length) ev.changes.pop();
        },
        ({ syncState: s }) => {
          if (s.config?.mode === 'off') return;
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.update', entityId: task.id,
            baseRev: s.revs?.[task.id]?.rev ?? 0,
            payload: { due: prevDue, important: prevImportant, forceResolve: true },
          }));
        },
        'undone',
      );
    },
  );
}

function moveTaskToQuadrant(taskId, targetQ) {
  const task = currentEvent(taskId);
  if (!task || task.completion || task.trashedAt || !rules.quadrants.includes(targetQ)) return;
  if (rules.placement(task, viewDate) === targetQ) return;
  const prevDue = task.due;
  const prevImportant = task.important;
  const wantImportant = targetQ === 'q1' || targetQ === 'q2';
  const wantUrgent = targetQ === 'q1' || targetQ === 'q3';
  let nextDue = task.due;
  const remaining = nextDue ? rules.dayNumber(nextDue) - rules.dayNumber(viewDate) : Infinity;
  if (wantUrgent) {
    if (!nextDue || remaining > task.days || remaining < 0) nextDue = viewDate;
  } else {
    if (wantImportant && (!nextDue || remaining <= task.days)) {
      nextDue = addDays(viewDate, Math.max(task.days + 1, 7));
    } else if (!wantImportant && nextDue && remaining <= task.days) {
      nextDue = addDays(viewDate, Math.max(task.days + 1, 7));
    }
  }
  commitSynced(
    data => rules.saveEvent(data, task.id, {
      title: task.title, details: task.details, important: wantImportant,
      due: nextDue, days: task.days, tagText: task.tags.join(', '), repeat: task.repeat ?? 'none',
    }),
    ({ syncState: s }) => {
      if (s.config?.mode === 'off') return;
      s.outbox.push(createOp({
        deviceId: s.deviceId, kind: 'event.update', entityId: task.id,
        baseRev: s.revs?.[task.id]?.rev ?? 0,
        payload: { important: wantImportant, due: nextDue, days: task.days },
      }));
    },
    () => 'raw:' + t('movedQuadrant', { title: task.title, quadrant: t(targetQ) }),
    undefined,
    undefined,
    () => () => {
      commitSynced(
        data => {
          const ev = rules.requireEvent(data, task.id);
          ev.important = prevImportant;
          if (ev.due !== prevDue && ev.changes.length) ev.changes.pop();
          ev.due = prevDue;
        },
        ({ syncState: s }) => {
          if (s.config?.mode === 'off') return;
          s.outbox.push(createOp({
            deviceId: s.deviceId, kind: 'event.update', entityId: task.id,
            baseRev: s.revs?.[task.id]?.rev ?? 0,
            payload: { important: prevImportant, due: prevDue, forceResolve: true },
          }));
        },
        'undone',
      );
    },
  );
}

async function triggerSync(interactive = false) {
  await syncConfigChain;
  if (!repository || !syncEnabled() || syncing || !navigator.onLine) return;
  clearTimeout(syncRetryTimer);
  syncing = true;
  syncLastError = false;
  updateStorageFooter();
  if (interactive && page === 'settings') renderPage();
  let shouldRerenderSettings = interactive;
  try {
    const [{ state: curState }, { syncState: curSync }] = await Promise.all([repository.read(), repository.readSync()]);
    if (curSync.config?.mode === 'supabase') {
      if ((!syncAccessToken || (syncTokenExpiresAt && Date.now() >= syncTokenExpiresAt)) && syncRefreshToken) {
        try {
          const refreshed = await supabaseRefresh({
            endpoint: curSync.config.endpoint, anonKey: curSync.config.anonKey, refreshToken: syncRefreshToken,
          });
          saveSyncSession(refreshed);
        } catch {
          saveSyncSession(null);
        }
      }
      if (!syncAccessToken) {
        if (interactive) report(new Error('syncAuthFailed'));
        return;
      }
    }
    const sentOpIds = new Set((curSync.outbox ?? []).map(op => op.opId));
    let result;
    try {
      result = await runSyncCycle({ state: curState, syncState: curSync, accessToken: syncAccessToken });
    } catch (err) {
      if (err?.message === 'syncAuthFailed' && curSync.config?.mode === 'supabase' && syncRefreshToken) {
        const refreshed = await supabaseRefresh({
          endpoint: curSync.config.endpoint, anonKey: curSync.config.anonKey, refreshToken: syncRefreshToken,
        });
        saveSyncSession(refreshed);
        result = await runSyncCycle({ state: curState, syncState: curSync, accessToken: syncAccessToken });
      } else {
        throw err;
      }
    }

    // Atomically merge any local outbox ops / media created while the network sync was in flight
    let hadInFlight = false;
    const saved = await repository.applyReconciled(result.state, result.syncState, latestSync => {
      const inFlightOps = (latestSync.outbox ?? []).filter(op => !sentOpIds.has(op.opId));
      if (!inFlightOps.length) return { state: result.state, syncState: result.syncState };
      hadInFlight = true;
      const mergedMedia = { ...(result.syncState.media ?? {}), ...(latestSync.media ?? {}) };
      const mergedSync = {
        ...result.syncState,
        media: mergedMedia,
        outbox: [...(result.syncState.outbox ?? []), ...inFlightOps],
      };
      return reconcileReplica({
        confirmedState: mergedSync.confirmedState,
        syncState: mergedSync,
        pullEntries: [],
        pushResults: [],
        mediaMap: mergedMedia,
      });
    });

    state = saved.state;
    syncState = saved.syncState;
    syncLastError = false;
    syncLastDetail = '';
    syncBackoffMs = 2000;
    shouldRerenderSettings = interactive || result.changed || hadInFlight;
    if ((result.changed || hadInFlight || interactive) && !dialog.open) render();
    sync?.postMessage('updated');
    if (interactive) say(syncState.conflicts.length ? 'syncConflictCount' : 'syncDone', { n: syncState.conflicts.length });
    if (hadInFlight && navigator.onLine) {
      setTimeout(() => triggerSync(false), 50);
    }
  } catch (error) {
    syncLastError = true;
    syncLastDetail = error?.detail || (errors.has(error?.message) ? '' : (error?.message || String(error)));
    console.error('[Acornly sync]', error, syncLastDetail);
    shouldRerenderSettings = interactive;
    if (interactive) report(error);
    const jitter = Math.floor(Math.random() * 600);
    syncRetryTimer = setTimeout(() => triggerSync(false), syncBackoffMs + jitter);
    syncBackoffMs = Math.min(30_000, syncBackoffMs * 2);
  } finally {
    syncing = false;
    updateNavBadges();
    updateStorageFooter();
    const editingField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (shouldRerenderSettings && page === 'settings' && !dialog.open && !editingField) renderPage();
  }
}

function saveSyncConfigPatch(patch, resetCursor = false) {
  syncState.config = { ...(syncState.config ?? {}), ...patch };
  if (resetCursor) {
    syncState.lastSyncedAt = null;
    syncLastError = false;
  }
  syncConfigChain = syncConfigChain.then(async () => {
    const { syncState: next } = await repository.writeSync(s => {
      s.config = { ...(s.config ?? {}), ...patch };
      if (resetCursor) {
        s.cursor = 0;
        s.lastSyncedAt = null;
        s.confirmedState = null;
        s.outbox = [];
        s.revs = {};
        s.tombstones = {};
        s.appliedOps = [];
        s.conflicts = [];
      }
    });
    syncState = next;
    updateNavBadges();
    updateStorageFooter();
  });
  return syncConfigChain;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const file = document.createElement('a');
  file.href = url;
  file.download = name;
  document.body.append(file);
  file.click();
  file.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function downloadCalendar(contents, name) {
  download(new Blob([contents], { type: 'text/calendar;charset=utf-8' }), name);
}

function calendarOptions(task) {
  const day = reminderDay(task);
  openDialog('calendarAdd', '<form id="calendar-form"><div class="dialog-body"><h3>' + esc(task.title) +
    '</h3><fieldset class="calendar-choices"><legend>' + t('calendarType') +
    '</legend><div class="segments"><label><input type="radio" name="kind" value="deadline" checked><span>' +
    t('calendarDeadline') + '</span></label><label><input type="radio" name="kind" value="reminder"' +
    (day ? '' : ' disabled') + '><span>' + t('calendarReminder') + '</span></label></div></fieldset>' +
    '<div class="calendar-time" hidden><label for="reminder-time">' + t('reminderTime') + '</label>' +
    '<input type="time" id="reminder-time" name="time" value="' + defaultReminderTime + '" required disabled></div>' +
    '<p class="calendar-preview" role="status"></p><p class="muted help">' + t('calendarImportHelp') + '</p>' +
    messageSlot() + '</div>' + dialogActions('calendarDownload') + '</form>');
  const form = dialog.querySelector('#calendar-form');
  const time = form.elements.time;
  const preview = form.querySelector('.calendar-preview');
  const feedback = form.querySelector('.form-error');
  const reminderSelected = () => form.elements.kind.value === 'reminder';
  function updatePreview() {
    const reminder = reminderSelected();
    time.disabled = !reminder;
    time.closest('.calendar-time').hidden = !reminder;
    preview.textContent = reminder ?
      t('reminderPreview', { date: labelDate(day), time: validReminderTime(time.value) ? time.value : '—' }) :
      t('deadlinePreview', { date: labelDate(task.due) });
    feedback.textContent = '';
  }
  form.addEventListener('input', updatePreview);
  form.addEventListener('change', updatePreview);
  form.addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (reminderSelected()) downloadCalendar(reminderFile(task, time.value), 'task-bunny-urgent-reminder.ics');
      else downloadCalendar(calendarFile(task), 'task-bunny-deadline.ics');
      dismiss();
      say('calendarDownloaded');
    } catch (error) { report(error, feedback); }
  });
  updatePreview();
}

function exportBackup() {
  refreshFromStorage(false).then(latest => {
    downloadBackup(latest);
    say('exported');
  }).catch(reportError => report(reportError));
}

function downloadBackup(data, prefix = 'pet-quadrant-') {
  download(serializeBackup(data), prefix + rules.localDate() + '.json');
}

function backupComparison(current, incoming) {
  function summary(data) {
    return [
      data.events.length,
      data.events.filter(event => event.completion).length,
      data.events.filter(event => event.photo).length + Number(Boolean(data.pet.portrait)),
      petName(data.pet),
      rules.totals(data).level,
    ];
  }
  const local = summary(current);
  const saved = summary(incoming);
  const labels = ['backupTaskCount', 'finished', 'backupPhotoCount', 'petName', 'backupPetLevel'];
  return '<table class="backup-comparison"><caption>' + t('backupComparison') +
    '</caption><thead><tr><th scope="col">' + t('backupField') + '</th><th scope="col">' +
    t('backupDevice') + '</th><th scope="col">' + t('backupFile') + '</th></tr></thead><tbody>' +
    labels.map((key, index) => '<tr><th scope="row">' + t(key) + '</th><td>' +
      esc(local[index]) + '</td><td>' + esc(saved[index]) + '</td></tr>').join('') + '</tbody></table>';
}

async function importBackup(file) {
  if (readingImport || !file || !repository) return;
  readingImport = true;
  try {
    if (file.size > rules.MAX_BACKUP_BYTES) throw new Error('invalidBackup');
    const incoming = readBackup(await file.text());
    await checkBackupImages(incoming);
    if (dialog.open || page !== 'settings') return;
    const { state: current } = await repository.read();
    if (dialog.open || page !== 'settings') return;
    const expected = JSON.stringify(current);
    openDialog('verifyImport', '<form id="backup-restore"><div class="dialog-body"><p class="backup-filename">' +
      esc(t('backupFilename', { name: file.name })) + '</p>' + backupComparison(current, incoming) +
      '<p class="muted help">' + t('importHint') + '</p>' +
      '<div class="actions backup-tools">' + button('save-before-restore', 'backupBeforeRestore') + '</div>' +
      '<p class="backup-download-status help" role="status"></p>' + messageSlot() +
      '</div>' + dialogActions('replace') + '</form>');
    const form = dialog.querySelector('#backup-restore');
    const feedback = form.querySelector('.form-error');
    form.querySelector('[data-action="save-before-restore"]').addEventListener('click', async event => {
      if (busy) return;
      const save = event.currentTarget;
      save.disabled = true;
      try {
        const { state: latest } = await repository.read();
        if (!form.isConnected || busy) return;
        downloadBackup(latest, 'pet-quadrant-before-restore-');
        form.querySelector('.backup-download-status').textContent = t('exported');
      } catch (error) { report(error, feedback); }
      finally { save.disabled = false; }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (form.querySelector('[data-action="save-before-restore"]').disabled) return;
      mutate(async () => {
        const replaced = await repository.replace(incoming, expected);
        // Safely reset sync cursor & stale outbox so old pre-restore ops never overwrite restored data
        const { syncState: resetSync } = await repository.writeSync(s => ({ replacement: resetSyncAfterRestore(s) }));
        return { ...replaced, syncState: resetSync };
      }, feedback, () => {
        dismiss(false); render(); say('imported');
      });
    });
  } catch (error) {
    report(error);
  } finally {
    readingImport = false;
  }
}

function handleAction(action, task, value, idAttr) {
  switch (action) {
    case 'new': editEvent(); break;
    case 'new-in': editEvent(null, value); break;
    case 'ai-quick-parse': runQuickAiParse(); break;
    case 'duplicate': if (task) editEvent(null, null, task); break;
    case 'use-template': {
      quickDraft = value || '';
      const qInput = main.querySelector('#quick-capture');
      if (qInput) {
        qInput.value = quickDraft;
        renderQuickPreview(quickDraft);
        qInput.focus();
        try { qInput.setSelectionRange(quickDraft.length, quickDraft.length); } catch {}
      }
      break;
    }
    case 'view': if (task && !task.trashedAt && !task.completion) viewTask(task); break;
    case 'quick-tag': {
      filters.tag = filters.tag === value ? '' : value;
      const sel = main.querySelector('#tag-filter');
      if (sel) sel.value = filters.tag;
      refreshBoardFilters();
      break;
    }
    case 'clear-filters':
      filters.search = filters.tag = '';
      main.querySelector('#task-search').value = '';
      main.querySelector('#tag-filter').value = '';
      refreshBoardFilters();
      main.querySelector('#task-search').focus();
      break;
    case 'edit': if (task) editEvent(task); break;
    case 'defer': if (task) deferTask(task); break;
    case 'undo':
      if (pendingUndo) {
        const fn = pendingUndo;
        pendingUndo = null;
        clearTimeout(undoTimer);
        fn();
      }
      break;
    case 'complete': if (task && !task.completion) managePhoto(task, true); break;
    case 'photo': if (task?.completion) managePhoto(task, false); break;
    case 'zoom-photo': if (task?.photo) openPhotoLightbox(task); break;
    case 'dismiss': dismiss(); break;
    case 'room-light': setRoomLighting(value); break;
    case 'inspect-prop':
      main.querySelector('.pet-portrait')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      handleRoomProp(value);
      break;
    case 'trash':
      if (task) {
        const trashedId = task.id;
        commitSynced(
          data => rules.moveToTrash(data, trashedId),
          ({ after, syncState: s }) => {
            if (s.config?.mode === 'off') return;
            const ev = after.events.find(e => e.id === trashedId);
            s.outbox.push(createOp({
              deviceId: s.deviceId, kind: 'event.trash', entityId: trashedId,
              baseRev: s.revs?.[trashedId]?.rev ?? 0,
              payload: { trashedAt: ev?.trashedAt },
            }));
          },
          'trashed',
          dialog.querySelector('.form-error'),
          undefined,
          () => () => {
            commitSynced(
              data => rules.restoreEvent(data, trashedId),
              ({ syncState: s }) => {
                if (s.config?.mode === 'off') return;
                s.outbox.push(createOp({
                  deviceId: s.deviceId, kind: 'event.restore', entityId: trashedId,
                  baseRev: s.revs?.[trashedId]?.rev ?? 0,
                }));
              },
              'restored',
            );
          },
        );
      }
      break;
    case 'restore':
      if (task) {
        commitSynced(
          data => rules.restoreEvent(data, task.id),
          ({ syncState: s }) => {
            if (s.config?.mode === 'off') return;
            s.outbox.push(createOp({
              deviceId: s.deviceId, kind: 'event.restore', entityId: task.id,
              baseRev: s.revs?.[task.id]?.rev ?? 0,
            }));
          },
          'restored',
        );
      }
      break;
    case 'delete':
      if (task) {
        confirmAction(
          'delete', t('deleteHint'),
          data => rules.emptyTrash(data, task.id),
          ({ syncState: s }) => {
            if (s.config?.mode === 'off') return;
            s.outbox.push(createOp({
              deviceId: s.deviceId, kind: 'event.delete', entityId: task.id,
              baseRev: s.revs?.[task.id]?.rev ?? 0,
            }));
          },
          'deleted', task.title,
        );
      }
      break;
    case 'empty-trash': {
      const trashIds = state.events.filter(e => e.trashedAt).map(e => e.id);
      confirmAction(
        'emptyTrash', t('clearHint'),
        data => rules.emptyTrash(data),
        ({ syncState: s }) => {
          if (s.config?.mode === 'off') return;
          for (const tid of trashIds) {
            s.outbox.push(createOp({
              deviceId: s.deviceId, kind: 'event.delete', entityId: tid,
              baseRev: s.revs?.[tid]?.rev ?? 0,
            }));
          }
        },
        'deleted',
      );
      break;
    }
    case 'feed': {
      const prevLevel = rules.totals(state).level;
      commitSynced(
        rules.feedPet,
        ({ syncState: s }) => {
          if (s.config?.mode !== 'off') s.outbox.push(createOp({ deviceId: s.deviceId, kind: 'pet.feed' }));
        },
        'fed',
        undefined,
        () => {
          const nextLevel = rules.totals(state).level;
          playFeedAnimation(main.querySelector('.pet-portrait'), nextLevel > prevLevel, t, nextLevel);
        },
      );
      break;
    }
    case 'exchange':
      commitSynced(
        rules.exchangeFood,
        ({ syncState: s }) => {
          if (s.config?.mode !== 'off') s.outbox.push(createOp({ deviceId: s.deviceId, kind: 'pet.exchange' }));
        },
        'exchanged',
      );
      break;
    case 'outfit':
      commitSynced(
        data => rules.changeOutfit(data, value),
        ({ syncState: s }) => {
          if (s.config?.mode !== 'off') s.outbox.push(createOp({ deviceId: s.deviceId, kind: 'pet.outfit', payload: { outfit: value } }));
        },
        'outfitChanged',
      );
      break;
    case 'customize': editPet(); break;
    case 'calendar-options': if (task?.due && !task.completion && !task.trashedAt) calendarOptions(task); break;
    case 'calendar':
      if (task) {
        const feedback = dialog.querySelector('.form-error');
        try {
          downloadCalendar(calendarFile(task), 'task-bunny-deadline.ics');
          if (feedback) feedback.textContent = '';
        } catch (error) { report(error, feedback ?? status); }
      }
      break;
    case 'export': exportBackup(); break;
    case 'ai-test':
      (async () => {
        const out = main.querySelector('#ai-test-result');
        if (out) { out.className = 'help muted'; out.textContent = t('aiTesting'); }
        const renderModelChips = models => {
          if (!out || !models?.length) return;
          const wrap = document.createElement('div');
          wrap.className = 'quick-chips';
          models.forEach(m => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chip-btn';
            b.textContent = m;
            b.addEventListener('click', () => {
              aiModel = m;
              syncAiFields();
              main.querySelector('[data-action="ai-test"]')?.click();
            });
            wrap.append(b);
          });
          out.append(wrap);
        };
        try {
          const res = await testGeminiConnection({ apiKey, model: aiModel || defaultModel });
          if (out) {
            out.className = 'help';
            out.textContent = t('aiTestOk', { ms: res.ms, model: res.model });
            renderModelChips(res.flashModels);
          }
        } catch (error) {
          if (out) {
            out.className = 'help form-error';
            out.textContent = errorText(error);
            renderModelChips(error.flashModels);
          }
        }
      })();
      break;
    case 'key-clear': apiKey = ''; rememberKeyInSession = false; persistSessionKey(); syncAiFields(); renderPage(); say('keyCleared'); break;
    case 'sync-copy-link':
      (async () => {
        try {
          const link = encodePairingLink(syncState.config);
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(link);
          else window.prompt(t('syncCopyLink'), link);
          say('syncLinkCopied');
        } catch (error) { report(error); }
      })();
      break;
    case 'open-conflicts': openConflictsDialog(); break;
    case 'resolve-date': resolveDateConflict(idAttr, value); break;
    case 'resolve-photo': resolvePhotoConflict(idAttr, value); break;
    case 'sync-now':
      try {
        validateEndpoint(syncState.config.endpoint);
        triggerSync(true);
      } catch (error) { report(error); }
      break;
    case 'sync-signin':
      (async () => {
        try {
          const domEndpoint = main.querySelector('#sync-endpoint')?.value.trim();
          const domAnonKey = main.querySelector('#sync-anon-key')?.value.trim();
          const domEmail = main.querySelector('#sync-email')?.value.trim();
          const domPassword = main.querySelector('#sync-password')?.value || '';
          const patch = {};
          if (domEndpoint && domEndpoint !== syncState.config?.endpoint) patch.endpoint = domEndpoint;
          if (domAnonKey && domAnonKey !== syncState.config?.anonKey) patch.anonKey = domAnonKey;
          if (domEmail && domEmail !== syncState.config?.email) patch.email = domEmail;
          if (Object.keys(patch).length) await saveSyncConfigPatch(patch, Boolean(patch.endpoint));
          const cfg = syncState.config;
          const pwd = domPassword || syncPassword;
          if (!pwd && (syncAccessToken || syncRefreshToken)) {
            await triggerSync(true);
            return;
          }
          const auth = await supabaseSignIn({
            endpoint: cfg.endpoint, anonKey: cfg.anonKey, email: cfg.email, password: pwd,
          });
          saveSyncSession(auth);
          syncLastDetail = '';
          syncPassword = '';
          if (!cfg.account) await saveSyncConfigPatch({ account: auth.userId }, false);
          await triggerSync(true);
        } catch (error) {
          syncLastError = true;
          syncLastDetail = error?.detail || (errors.has(error?.message) ? '' : (error?.message || String(error)));
          console.error('[Acornly sync signin]', error, syncLastDetail);
          report(error);
          if (page === 'settings' && !dialog.open) renderPage();
        }
      })();
      break;
    case 'sync-disconnect':
      clearTimeout(syncRetryTimer);
      saveSyncSession(null);
      syncLastError = false;
      syncLastDetail = '';
      syncPassword = '';
      saveSyncConfigPatch({ mode: 'off' }, true).then(() => { render(); say('localFooter'); });
      break;
    case 'sync-clear-notices':
      repository.writeSync(s => { s.notices = []; }).then(({ syncState: next }) => {
        syncState = next;
        renderPage();
      });
      break;
  }
}

function switchPage(nextPage) {
  if (!nextPage) return;
  const changed = page !== nextPage;
  page = nextPage;
  render();
  if (changed) {
    main.classList.remove('page-enter');
    void main.offsetWidth;
    main.classList.add('page-enter');
  }
  status.textContent = '';
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

document.addEventListener('click', event => {
  const propTarget = event.target.closest('[data-prop]');
  if (propTarget && page === 'pet' && !busy && !dialog.open) {
    handleRoomProp(propTarget.dataset.prop);
    return;
  }
  const target = event.target.closest('button');
  if (!target || !repository || busy || target.getAttribute('aria-disabled') === 'true') return;
  if (target.id === 'language') {
    const nextLang = lang() === 'en' ? 'zh-Hant' : 'en';
    commitSynced(
      data => { data.language = nextLang; },
      ({ syncState: s }) => {
        if (s.config?.mode !== 'off') s.outbox.push(createOp({ deviceId: s.deviceId, kind: 'language.set', payload: { language: nextLang } }));
      },
    );
  }
  if (target.dataset.page) switchPage(target.dataset.page);
  if (target.dataset.action) handleAction(target.dataset.action, currentEvent(target.dataset.id), target.dataset.value, target.dataset.id);
});

document.addEventListener('keydown', event => {
  if (busy || !repository) return;
  if ((event.key === 'Enter' || event.key === ' ') && page === 'pet' && !dialog.open) {
    const propTarget = event.target.closest('[data-prop]');
    if (propTarget) {
      event.preventDefault();
      handleRoomProp(propTarget.dataset.prop);
      return;
    }
  }
  if (dialog.open || event.ctrlKey || event.metaKey || event.altKey) return;
  const tag = event.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
  if (event.key === 'n' || event.key === 'N') {
    event.preventDefault();
    editEvent();
  } else if ((event.key === 'q' || event.key === 'Q') && page === 'board') {
    event.preventDefault();
    main.querySelector('#quick-capture')?.focus();
  } else if (event.key === '/' && page === 'board') {
    event.preventDefault();
    main.querySelector('#task-search')?.focus();
  } else if (['1', '2', '3', '4'].includes(event.key)) {
    const map = { 1: 'board', 2: 'pet', 3: 'history', 4: 'settings' };
    switchPage(map[event.key]);
  }
});

main.addEventListener('submit', event => {
  if (event.target.id === 'quick-capture-form') {
    event.preventDefault();
    submitQuickCapture();
  }
});

// Bidirectional swipe gestures on task cards: left = quick complete, right = move to trash (with 6.5s Undo)
let swipeState = null;
let suppressSwipeClickUntil = 0;

main.addEventListener('pointerdown', event => {
  if (busy || dialog.open || (event.pointerType === 'mouse' && event.button !== 0)) return;
  if (event.target.closest('.task-drag-grip, input, textarea, select')) return;
  const li = event.target.closest('.task[data-swipe-id]');
  if (!li) return;
  const surface = li.querySelector('.task-surface');
  if (!surface) return;
  swipeState = {
    pointerId: event.pointerId,
    li,
    surface,
    doneLabel: li.querySelector('.task-swipe-text'),
    trashLabel: li.querySelector('.task-swipe-trash-text'),
    taskId: li.dataset.swipeId,
    startX: event.clientX,
    startY: event.clientY,
    dx: 0,
    dir: null,
    locked: false,
    aborted: false,
    width: li.getBoundingClientRect().width || 280,
  };
});

main.addEventListener('pointermove', event => {
  if (!swipeState || event.pointerId !== swipeState.pointerId || swipeState.aborted) return;
  const dx = event.clientX - swipeState.startX;
  const dy = event.clientY - swipeState.startY;
  if (!swipeState.locked) {
    if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
      swipeState.aborted = true;
      return;
    }
    if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      swipeState.locked = true;
      swipeState.dir = dx < 0 ? 'left' : 'right';
      swipeState.li.classList.add('is-swiping', swipeState.dir === 'left' ? 'is-swiping-left' : 'is-swiping-right');
      try { swipeState.surface.setPointerCapture(event.pointerId); } catch {}
    } else {
      return;
    }
  }
  const clamped = swipeState.dir === 'left'
    ? Math.min(0, Math.max(-swipeState.width, dx))
    : Math.max(0, Math.min(swipeState.width, dx));
  swipeState.dx = clamped;
  swipeState.surface.style.transform = 'translateX(' + Math.round(clamped) + 'px)';
  const threshold = Math.max(96, swipeState.width * 0.45);
  const ready = Math.abs(clamped) >= threshold;
  swipeState.li.classList.toggle('is-swipe-ready', ready);
  if (swipeState.dir === 'left' && swipeState.doneLabel) {
    swipeState.doneLabel.textContent = t(ready ? 'swipeRelease' : 'swipeComplete');
  } else if (swipeState.dir === 'right' && swipeState.trashLabel) {
    swipeState.trashLabel.textContent = t(ready ? 'swipeTrashRelease' : 'swipeTrash');
  }
});

function endSwipe(event, cancelled = false) {
  if (!swipeState || event.pointerId !== swipeState.pointerId) return;
  const cur = swipeState;
  swipeState = null;
  if (!cur.locked) return;
  suppressSwipeClickUntil = Date.now() + 260;
  cur.li.classList.remove('is-swiping');
  const threshold = Math.max(96, cur.width * 0.45);
  const triggered = !cancelled && Math.abs(cur.dx) >= threshold;
  if (triggered) {
    cur.li.classList.add('is-swipe-committing');
    cur.surface.style.transform = cur.dir === 'left' ? 'translateX(-100%)' : 'translateX(100%)';
    const targetTask = currentEvent(cur.taskId);
    setTimeout(() => {
      if (!targetTask) return;
      if (cur.dir === 'left') quickCompleteTask(targetTask);
      else quickTrashTask(targetTask);
    }, 170);
  } else {
    cur.li.classList.remove('is-swipe-ready', 'is-swiping-left', 'is-swiping-right');
    cur.surface.style.transform = '';
    if (cur.doneLabel) cur.doneLabel.textContent = t('swipeComplete');
    if (cur.trashLabel) cur.trashLabel.textContent = t('swipeTrash');
  }
}

main.addEventListener('pointerup', event => endSwipe(event, false));
main.addEventListener('pointercancel', event => endSwipe(event, true));
main.addEventListener('click', event => {
  if (Date.now() < suppressSwipeClickUntil) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);

main.addEventListener('dragstart', event => {
  const li = event.target.closest('.task[data-task-id]');
  if (!li || busy) return;
  draggingTaskId = li.dataset.taskId;
  li.classList.add('is-dragging');
  event.dataTransfer?.setData('text/plain', draggingTaskId);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
});

main.addEventListener('dragover', event => {
  if (!draggingTaskId) return;
  const quad = event.target.closest('[data-drop-quadrant]');
  if (!quad) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  main.querySelectorAll('.quadrant.drag-over').forEach(el => { if (el !== quad) el.classList.remove('drag-over'); });
  quad.classList.add('drag-over');
});

main.addEventListener('dragleave', event => {
  const quad = event.target.closest('[data-drop-quadrant]');
  if (quad && !quad.contains(event.relatedTarget)) quad.classList.remove('drag-over');
});

main.addEventListener('drop', event => {
  const quad = event.target.closest('[data-drop-quadrant]');
  main.querySelectorAll('.quadrant.drag-over').forEach(el => el.classList.remove('drag-over'));
  const taskId = draggingTaskId || event.dataTransfer?.getData('text/plain');
  draggingTaskId = null;
  if (!quad || !taskId || busy) return;
  event.preventDefault();
  moveTaskToQuadrant(taskId, quad.dataset.dropQuadrant);
});

main.addEventListener('dragend', () => {
  draggingTaskId = null;
  main.querySelectorAll('.is-dragging').forEach(el => el.classList.remove('is-dragging'));
  main.querySelectorAll('.quadrant.drag-over').forEach(el => el.classList.remove('drag-over'));
});

main.addEventListener('input', event => {
  if (event.target.id === 'quick-capture') { quickDraft = event.target.value; renderQuickPreview(quickDraft); }
  if (event.target.id === 'task-search') { filters.search = event.target.value; refreshBoardFilters(); }
  if (event.target.id === 'api-key' && isSecureContext) { apiKey = event.target.value.trim(); persistSessionKey(); }
  if (event.target.id === 'ai-model') aiModel = event.target.value.trim();
  if (event.target.id === 'portrait-model') portraitModel = event.target.value.trim();
  if (event.target.id === 'sync-endpoint') saveSyncConfigPatch({ endpoint: event.target.value.trim() }, true);
  if (event.target.id === 'sync-account') saveSyncConfigPatch({ account: event.target.value.trim() }, true);
  if (event.target.id === 'sync-anon-key') saveSyncConfigPatch({ anonKey: event.target.value.trim() });
  if (event.target.id === 'sync-email') saveSyncConfigPatch({ email: event.target.value.trim() });
  if (event.target.id === 'sync-password') syncPassword = event.target.value;
});

main.addEventListener('change', event => {
  if (event.target.id === 'history-period') {
    historyPeriod = event.target.value;
    renderPage();
    document.querySelector('#history-period')?.focus({ preventScroll: true });
  }
  if (event.target.id === 'tag-filter') { filters.tag = event.target.value; refreshBoardFilters(); }
  if (event.target.id === 'api-key-session') {
    rememberKeyInSession = Boolean(event.target.checked);
    persistSessionKey();
  }
  if (event.target.id === 'ai-mode') {
    aiMode = event.target.value;
    if (aiMode !== 'gemini') { apiKey = ''; rememberKeyInSession = false; persistSessionKey(); }
    renderPage();
    document.querySelector('#ai-mode')?.focus();
  }
  if (event.target.id === 'sync-mode') {
    const mode = event.target.value;
    const defaultEp = mode === 'custom' && !syncState.config?.endpoint ? location.origin : (syncState.config?.endpoint || '');
    saveSyncConfigPatch({ mode, endpoint: defaultEp }, mode === 'off').then(() => {
      renderPage();
      document.querySelector('#sync-mode')?.focus();
    });
  }
  if (event.target.id === 'backup-file') {
    const file = event.target.files[0];
    event.target.value = '';
    importBackup(file);
  }
});

async function refreshFromStorage(update = true) {
  if (!repository) throw new Error('storageUnavailable');
  const [{ state: latest }, { syncState: latestSync }] = await Promise.all([repository.read(), repository.readSync()]);
  if (update && !busy && !dialog.open && (JSON.stringify(state) !== JSON.stringify(latest) || JSON.stringify(syncState) !== JSON.stringify(latestSync))) {
    const focusId = document.activeElement?.id;
    state = latest;
    syncState = latestSync;
    render();
    if (['api-key', 'ai-model', 'portrait-model', 'task-search', 'tag-filter', 'history-period',
      'sync-endpoint', 'sync-account', 'sync-anon-key', 'sync-email'].includes(focusId)) {
      document.getElementById(focusId)?.focus();
    }
  }
  return latest;
}

function whenVisible() {
  if (document.hidden || busy || dialog.open || !repository) return;
  refreshFromStorage().then(() => {
    if ((page === 'board' || page === 'history') && !dialog.open && !busy && viewDate !== rules.localDate()) renderPage();
    if (syncEnabled() && navigator.onLine) triggerSync(false);
  }).catch(error => report(error));
}

function encodePairingLink(cfg) {
  const endpoint = validateEndpoint(cfg?.endpoint);
  const payload = {
    mode: cfg.mode === 'supabase' ? 'supabase' : 'custom',
    endpoint,
    account: cfg.account || '',
    anonKey: cfg.anonKey || '',
    email: cfg.email || '',
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.origin + location.pathname + '#sync=' + b64;
}

async function consumePairingHash() {
  if (!location.hash.startsWith('#sync=')) return false;
  const raw = location.hash.slice(6);
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  try {
    const pad = raw.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(pad + '==='.slice((pad.length + 3) % 4));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!['supabase', 'custom'].includes(parsed?.mode)) return false;
    const endpoint = validateEndpoint(parsed.endpoint);
    await saveSyncConfigPatch({
      mode: parsed.mode,
      endpoint,
      account: typeof parsed.account === 'string' ? parsed.account.trim().slice(0, 80) : '',
      anonKey: typeof parsed.anonKey === 'string' ? parsed.anonKey.trim() : '',
      email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
    }, true);
    page = 'settings';
    render();
    say('syncLinkApplied');
    const focusTarget = parsed.mode === 'supabase' ? '#sync-password' : '[data-action="sync-now"]';
    main.querySelector(focusTarget)?.focus();
    return true;
  } catch {
    return false;
  }
}

function flushPendingSync() {
  if (!repository || busy || syncing || !syncEnabled() || !navigator.onLine) return;
  if (!syncState.outbox?.length) return;
  triggerSync(false);
}

sync?.addEventListener('message', whenVisible);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushPendingSync();
  else whenVisible();
});
window.addEventListener('pagehide', flushPendingSync);
window.addEventListener('focus', whenVisible);
dialog.addEventListener('close', whenVisible);
setInterval(() => {
  if (document.hidden || busy) return;
  if (dialog.open) {
    const form = dialog.querySelector('#event-form');
    if (form && viewDate !== rules.localDate()) updatePlacement(form);
  } else if ((page === 'board' || page === 'history') && viewDate !== rules.localDate()) renderPage();
}, 10_000);

// Lightweight foreground auto-pull every 3s when cloud sync is enabled & verified
setInterval(() => {
  if (document.hidden || busy || dialog.open || syncing || !syncEnabled() || !navigator.onLine) return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  if (!syncState.lastSyncedAt && !syncState.outbox?.length) return;
  triggerSync(false);
}, 3_000);

window.addEventListener('offline', updateOffline);
window.addEventListener('online', () => {
  updateOffline();
  if (syncEnabled()) triggerSync(false);
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => { workerFailed = true; updateOffline(); });
  navigator.serviceWorker.ready.then(() => { offlineReady = true; updateOffline(); });
} else { workerFailed = true; updateOffline(); }

try {
  repository = await openRepository();
  const [{ state: initial }, { syncState: initialSync }] = await Promise.all([repository.read(), repository.readSync()]);
  state = initial;
  syncState = initialSync;
  render();
  const paired = await consumePairingHash();
  if (!paired && syncEnabled() && navigator.onLine) triggerSync(false);
} catch {
  repository = null;
  main.textContent = t('storageUnavailable');
}
