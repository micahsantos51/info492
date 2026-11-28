import { analyzeDescriptionEvidence } from './jev-evidence.js?v=20261127-timeline';
import { normalizeRfiRecords, validDate } from './demo3-core.js?v=20261127-timeline';
import { workspaceApiOrigin } from './workspace-api-core.js?v=20261127-timeline';

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));
const STORAGE_KEY = 'info492.demo5.test.v1';
const factorLabels = { cost: 'Cost impact', schedule: 'Schedule impact', work: 'Work impact', safety: 'Safety / compliance' };
const priorityRank = { high: 0, mid: 1, low: 2, lacking_info: 3, pending: 4, unclassified: 4 };
const priorityText = (value) => ({ lacking_info: 'Lacking info', pending: 'Not evaluated', unclassified: 'Not evaluated' }[value] || (value ? value[0].toUpperCase() + value.slice(1) : 'Not evaluated'));
let backend = '';
let records = [];
let state = {};
let activeId = '';
let highlightedId = '';
let draggingId = '';
let busy = false;
let timelineStart = '';
let timelineEnd = '';
let timelineMode = 'current';

function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function say(message) { $('status').textContent = message; }
function evaluationFor(record) { return state[record.rfi_id]?.evaluation; }
function categoryFor(record) { return record ? evaluationFor(record)?.category || 'pending' : 'pending'; }
function dateOrdinal(date) { return validDate(date) ? Date.parse(`${date}T00:00:00Z`) : Number.POSITIVE_INFINITY; }
function dueLabel(record) { return record.due_date ? `Due ${record.due_date}` : 'Due date not provided'; }
function dueIsPast(record) { return validDate(record.due_date) && record.due_date < localToday(); }
function currentFlags(record) { return analyzeDescriptionEvidence(record.description); }
function flaggedPills(record) {
  return currentFlags(record).filter((factor) => factor.status !== 'not_stated')
    .map((factor) => `<span class="factor-flag">${esc(factorLabels[factor.key])}</span>`).join('');
}

function compareRecords(a, b, sortMode = 'priority') {
  if (sortMode === 'due') return dateOrdinal(a.due_date) - dateOrdinal(b.due_date) || a.rfi_id.localeCompare(b.rfi_id);
  const aCategory = categoryFor(a);
  const bCategory = categoryFor(b);
  const rankDiff = (priorityRank[aCategory] ?? 4) - (priorityRank[bCategory] ?? 4);
  if (rankDiff) return rankDiff;
  const manualOrder = Array.isArray(state._order) ? state._order : [];
  const aOrder = manualOrder.indexOf(a.rfi_id);
  const bOrder = manualOrder.indexOf(b.rfi_id);
  if (aCategory === bCategory && aOrder >= 0 && bOrder >= 0 && aOrder !== bOrder) return aOrder - bOrder;
  return dateOrdinal(a.due_date) - dateOrdinal(b.due_date) || a.rfi_id.localeCompare(b.rfi_id);
}

function card(record, reviewed = false) {
  const category = categoryFor(record);
  const completedClass = reviewed ? 'reviewed' : category;
  const priority = reviewed ? 'Reviewed' : priorityText(category);
  const dueClass = !record.due_date ? 'no-date' : dueIsPast(record) ? 'overdue' : '';
  const meta = `<span class="due-pill ${dueClass}">${esc(dueLabel(record))}</span><span class="priority-pill ${esc(completedClass)}"><i class="priority-dot ${esc(completedClass)}"></i>${esc(priority)}</span>`;
  if (reviewed) {
    return `<button class="done-card${highlightedId === record.rfi_id ? ' is-highlighted' : ''}" type="button" data-id="${esc(record.rfi_id)}" aria-label="Open reviewed RFI ${esc(record.rfi_id)}">
      <span class="done-copy"><span class="done-title">${esc(record.title)}</span><span class="done-meta"><span class="due-text">${esc(dueLabel(record))}</span><span class="priority-pill ${esc(category)} done-priority"><i class="priority-dot ${esc(category)}"></i>${esc(priorityText(category))}</span></span></span>
    </button>`;
  }
  return `<button class="rfi-card${highlightedId === record.rfi_id ? ' is-highlighted' : ''}" type="button" draggable="true" data-id="${esc(record.rfi_id)}" aria-label="Open RFI ${esc(record.rfi_id)} details. ${esc(priority)} priority. ${esc(dueLabel(record))}">
    <span class="grip" aria-hidden="true">⠿</span><span class="card-copy"><span class="card-id">${esc(record.rfi_id)}</span><span class="card-title">${esc(record.title)}</span><span class="card-meta">${meta}</span><span class="factor-flags">${flaggedPills(record)}</span></span>
  </button>`;
}

function chooseTimelineStart() {
  const today = localToday();
  const dates = records.map((record) => record.due_date).filter(validDate);
  if (!dates.length) return { start: today, mode: 'current' };
  const todayOrdinal = dateOrdinal(today);
  const soon = dates.filter((date) => dateOrdinal(date) >= todayOrdinal && dateOrdinal(date) <= todayOrdinal + 6 * 86400000);
  if (soon.length) return { start: today, mode: 'current' };
  const future = dates.filter((date) => dateOrdinal(date) > todayOrdinal).sort();
  if (future.length) return { start: future[0], mode: 'upcoming' };
  const candidates = [...new Set(dates)].sort();
  let best = { start: candidates[0], count: -1 };
  for (const start of candidates) {
    const end = dateOrdinal(start) + 6 * 86400000;
    const count = dates.filter((date) => dateOrdinal(date) >= dateOrdinal(start) && dateOrdinal(date) <= end).length;
    if (count > best.count || (count === best.count && start > best.start)) best = { start, count };
  }
  return { start: best.start, mode: 'historical' };
}

function isoOffset(date, offset) {
  return new Date(dateOrdinal(date) + offset * 86400000).toISOString().slice(0, 10);
}

function rangeDayCount(start = timelineStart, end = timelineEnd) {
  return Math.floor((dateOrdinal(end) - dateOrdinal(start)) / 86400000) + 1;
}

function shortDay(date) {
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

function shortDate(date) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

function timelineDot(record) {
  const reviewed = Boolean(state[record.rfi_id]?.reviewed_at);
  const category = categoryFor(record);
  const tone = reviewed ? 'completed' : category;
  const description = reviewed ? 'reviewed' : `${priorityText(category).toLowerCase()} priority`;
  return `<button class="timeline-dot ${esc(tone)}${highlightedId === record.rfi_id ? ' is-selected' : ''}" type="button" data-id="${esc(record.rfi_id)}" aria-label="${esc(record.rfi_id)}, ${esc(description)}, due ${esc(record.due_date)}"><i class="timeline-dot-mark" aria-hidden="true"></i></button>`;
}

function renderTimeline() {
  if (!timelineStart) {
    const selected = chooseTimelineStart();
    timelineStart = selected.start;
    timelineEnd = isoOffset(timelineStart, 6);
    timelineMode = selected.mode;
  }
  const days = Array.from({ length: rangeDayCount() }, (_, index) => isoOffset(timelineStart, index));
  const current = timelineMode === 'current' && days.length === 7;
  $('timeline-title').textContent = current ? 'Next 7 days' : timelineMode === 'historical' ? 'Sample due-date window' : `${days.length}-day timeline`;
  $('timeline-help').textContent = 'Select a dot to jump to its RFI in the list.';
  $('timeline-from').value = timelineStart;
  $('timeline-to').value = timelineEnd;
  $('timeline-week').style.setProperty('--timeline-day-count', String(days.length));
  $('timeline-week').setAttribute('aria-label', `RFI due dates from ${timelineStart} through ${timelineEnd}`);
  $('timeline-week').innerHTML = days.map((date) => {
    const dueRecords = records.filter((record) => record.due_date === date);
    const count = dueRecords.length;
    const countLabel = `${count} ${count === 1 ? 'RFI' : 'RFIs'}`;
    return `<div class="timeline-day${date === localToday() ? ' is-current' : ''}" data-date="${date}">
      <div class="day-label"><span class="day-name">${shortDay(date)}</span><span class="day-date">${shortDate(date)}</span></div>
      <span class="day-count">${countLabel}</span><div class="dot-stack">${dueRecords.map(timelineDot).join('')}</div>
    </div>`;
  }).join('');
  const undated = records.filter((record) => !validDate(record.due_date)).length;
  const outOfWindow = records.filter((record) => validDate(record.due_date) && !days.includes(record.due_date)).length;
  const notes = [];
  if (timelineMode === 'historical') notes.push('This sample set has no upcoming due dates, so the busiest seven-day period in its historical dates is shown.');
  else if (timelineMode === 'upcoming') notes.push('Showing the seven-day window beginning with the next dated RFI.');
  if (!records.some((record) => record.due_date && days.includes(record.due_date))) notes.push('No RFIs are due in this date range.');
  if (outOfWindow) notes.push(`${outOfWindow} other RFIs fall outside this seven-day window.`);
  if (undated) notes.push(`${undated} RFIs have no due date.`);
  $('timeline-note').textContent = notes.join(' ');
}

function applyTimelineRange() {
  const start = $('timeline-from').value;
  const end = $('timeline-to').value;
  if (!validDate(start) || !validDate(end)) {
    $('timeline-note').textContent = 'Choose both a start date and an end date.';
    return;
  }
  const length = rangeDayCount(start, end);
  if (length < 1) {
    $('timeline-note').textContent = 'The end date must be on or after the start date.';
    $('timeline-to').focus();
    return;
  }
  if (length > 366) {
    $('timeline-note').textContent = 'Choose a date range of one year or less.';
    $('timeline-to').focus();
    return;
  }
  timelineStart = start;
  timelineEnd = end;
  timelineMode = 'selected';
  $('timeline-viewport').scrollLeft = 0;
  renderTimeline();
}

function shiftTimeline(direction) {
  const length = rangeDayCount();
  timelineStart = isoOffset(timelineStart, direction * length);
  timelineEnd = isoOffset(timelineEnd, direction * length);
  timelineMode = 'selected';
  $('timeline-viewport').scrollLeft = 0;
  renderTimeline();
}

function render() {
  const query = $('search').value.trim().toLocaleLowerCase();
  const impact = selectedFilter('impact-filter');
  const priorityFilter = selectedFilter('priority-filter');
  const sortMode = selectedFilter('sort-mode');
  const matches = (record) => {
    if (!`${record.rfi_id} ${record.title}`.toLocaleLowerCase().includes(query)) return false;
    if (priorityFilter !== 'all' && categoryFor(record) !== priorityFilter) return false;
    if (impact === 'all') return true;
    const detected = currentFlags(record).filter((factor) => factor.status !== 'not_stated');
    return impact === 'none' ? detected.length === 0 : detected.some((factor) => factor.key === impact);
  };
  const open = records.filter((record) => !state[record.rfi_id]?.reviewed_at).sort((a, b) => compareRecords(a, b, sortMode));
  const done = records.filter((record) => state[record.rfi_id]?.reviewed_at).sort((a, b) => compareRecords(a, b, sortMode));
  const visibleOpen = open.filter(matches);
  const visibleDone = done.filter(matches);
  $('today-list').innerHTML = visibleOpen.map((record) => card(record)).join('') || '<p class="empty-note">No RFIs match these search and impact filters.</p>';
  $('done-list').innerHTML = visibleDone.map((record) => card(record, true)).join('') || '<p class="empty-note">No reviewed RFIs match these filters.</p>';
  const filtered = Boolean(query) || priorityFilter !== 'all' || impact !== 'all';
  $('open-count').textContent = filtered
    ? `${visibleOpen.length} of ${open.length} ${open.length === 1 ? 'RFI' : 'RFIs'}`
    : `${open.length} ${open.length === 1 ? 'RFI' : 'RFIs'}`;
  $('reviewed-count').textContent = `${done.length} ${done.length === 1 ? 'RFI' : 'RFIs'}`;
  updateFilterButton();
  renderTimeline();
}

function persist() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }

function selectedFilter(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value || (name === 'sort-mode' ? 'priority' : 'all');
}

function setFilter(name, value) {
  const option = document.querySelector(`input[name="${name}"][value="${CSS.escape(value)}"]`);
  if (option) option.checked = true;
}

function updateFilterButton() {
  const active = [selectedFilter('priority-filter') !== 'all', selectedFilter('impact-filter') !== 'all', selectedFilter('sort-mode') !== 'priority'].filter(Boolean).length;
  $('active-filter-count').hidden = active === 0;
  $('active-filter-count').textContent = String(active);
  $('open-filters').classList.toggle('has-active-filters', active > 0);
  $('open-filters').setAttribute('aria-label', active ? `Open filters, ${active} active` : 'Open filters');
}

function openFilters() {
  const sidebar = $('filter-sidebar');
  $('filter-backdrop').hidden = false;
  sidebar.removeAttribute('inert');
  sidebar.setAttribute('aria-hidden', 'false');
  document.querySelector('.site-header').inert = true;
  document.querySelector('main').inert = true;
  document.body.classList.add('filters-open');
  $('open-filters').setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => {
    sidebar.classList.add('is-open');
    sidebar.querySelector('input:checked')?.focus();
  });
}

function closeFilters(restoreFocus = true) {
  const sidebar = $('filter-sidebar');
  sidebar.classList.remove('is-open');
  sidebar.setAttribute('aria-hidden', 'true');
  sidebar.setAttribute('inert', '');
  $('filter-backdrop').hidden = true;
  document.querySelector('.site-header').inert = false;
  document.querySelector('main').inert = false;
  document.body.classList.remove('filters-open');
  $('open-filters').setAttribute('aria-expanded', 'false');
  if (restoreFocus) $('open-filters').focus();
}

function impactPills(factors) {
  return factors.map((factor) => `<span class="impact-pill${factor.status === 'not_stated' ? '' : ' is-found'}">${esc(factorLabels[factor.key])} · ${factor.status === 'not_stated' ? 'not stated' : 'found'}</span>`).join('');
}

function showDetails(id) {
  const record = records.find((item) => item.rfi_id === id);
  if (!record) return;
  activeId = id;
  const evaluation = evaluationFor(record);
  const reviewedAt = state[id]?.reviewed_at;
  const factors = currentFlags(record);
  $('detail-id').textContent = record.rfi_id;
  $('detail-title').textContent = record.title;
  $('detail-body').innerHTML = `
    <div class="detail-field"><span class="field-label">Priority</span><span class="priority-pill ${esc(reviewedAt ? 'reviewed' : categoryFor(record))}"><i class="priority-dot ${esc(reviewedAt ? 'reviewed' : categoryFor(record))}"></i>${esc(reviewedAt ? 'Reviewed' : priorityText(categoryFor(record)))}</span></div>
    <div class="detail-field"><span class="field-label">Due date</span><span class="due-pill ${dueIsPast(record) ? 'overdue' : ''}">${esc(record.due_date || 'Not provided')}</span></div>
    <div class="detail-field"><span class="field-label">Submitted</span><span class="detail-value">${esc(record.submitted_date || 'Not provided')}</span></div>
    <div class="detail-field"><span class="field-label">Project</span><span class="detail-value">${esc(record.package_id || 'Not provided')}</span></div>
    <section class="impact-section"><h3 class="impact-heading">Impact flags</h3><div class="impact-pills">${impactPills(factors)}</div><p class="impact-explanation">Colored flags mark an explicit statement detected in the RFI description.</p></section>
    <div class="detail-field"><span class="field-label">RFI description</span><span class="detail-value">${esc(record.description)}</span></div>
    <div class="detail-field"><span class="field-label">Sender contact</span><span class="detail-value">${esc(record.sender_name || record.assigned_reviewer || 'Not provided')}${record.sender_email ? ` · <a href="mailto:${esc(record.sender_email)}">${esc(record.sender_email)}</a>` : ''}${record.sender_phone ? ` · ${esc(record.sender_phone)}` : ''}</span></div>
    <div class="evidence-list"><span class="field-label">Evidence details</span>${factors.map((factor) => `<section class="evidence-item"><h4>${esc(factorLabels[factor.key])}</h4><p>${esc(factor.summary)}</p>${factor.excerpts.map((excerpt) => `<blockquote>${esc(excerpt)}</blockquote>`).join('')}</section>`).join('')}</div>
    ${reviewedAt ? `<p class="reviewed-label">Marked reviewed ${esc(reviewedAt)}</p>` : ''}`;
  $('note').value = state[id]?.note || '';
  $('classify').textContent = evaluation ? 'Reclassify with Jev' : 'Evaluate with Jev';
  $('mark-reviewed').textContent = reviewedAt ? 'Return to Today' : 'Mark reviewed';
  $('detail-status').textContent = '';
  if (!$('detail').open) $('detail').showModal();
}

async function api(path, body) {
  const response = await fetch(`${backend}/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({ error: 'The service returned an unreadable response.' }));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function evaluationInput(record) {
  return { submitted_date: record.submitted_date, due_date: record.due_date, description: record.description };
}

async function classify(record, button = $('classify')) {
  if (busy) return;
  busy = true;
  button.disabled = true;
  $('detail-status').textContent = 'Jev is evaluating this RFI…';
  try {
    const result = await api('jev/classify', { rfi_id: record.rfi_id, evaluation_input: evaluationInput(record) });
    state[record.rfi_id] ??= {};
    state[record.rfi_id].evaluation = result.evaluation;
    persist();
    render();
    showDetails(record.rfi_id);
    say(`${record.rfi_id} evaluated by Jev. The queue has been updated.`);
  } catch (error) {
    $('detail-status').textContent = `Evaluation failed: ${error.message}`;
  } finally {
    busy = false;
    button.disabled = false;
  }
}

async function evaluatePending() {
  const pending = records.filter((record) => !evaluationFor(record) || evaluationFor(record).category === 'pending');
  for (let index = 0; index < pending.length; index += 1) {
    const record = pending[index];
    say(`Jev is evaluating ${record.rfi_id} (${index + 1} of ${pending.length})…`);
    try {
      const result = await api('jev/classify', { rfi_id: record.rfi_id, evaluation_input: evaluationInput(record) });
      state[record.rfi_id] ??= {};
      state[record.rfi_id].evaluation = result.evaluation;
      persist();
      render();
    } catch (error) {
      say(`${record.rfi_id} could not be evaluated: ${error.message}`);
      if (/limit|429/i.test(error.message)) break;
    }
  }
  say('Automatic evaluation complete.');
}

function reorderWithinPriority(sourceId, targetId, afterTarget = false) {
  const source = records.find((record) => record.rfi_id === sourceId);
  const target = records.find((record) => record.rfi_id === targetId);
  if (!source || !target || sourceId === targetId || categoryFor(source) !== categoryFor(target)) return;
  const items = records.filter((record) => !state[record.rfi_id]?.reviewed_at && categoryFor(record) === categoryFor(source)).sort(compareRecords);
  const ids = items.map((record) => record.rfi_id);
  ids.splice(ids.indexOf(sourceId), 1);
  const targetIndex = ids.indexOf(targetId);
  ids.splice(targetIndex + (afterTarget ? 1 : 0), 0, sourceId);
  const oldOrder = Array.isArray(state._order) ? state._order : [];
  state._order = [...oldOrder.filter((id) => !ids.includes(id)), ...ids];
  persist();
  render();
}

document.addEventListener('click', (event) => {
  const dot = event.target.closest('.timeline-dot');
  if (dot) {
    highlightedId = dot.dataset.id;
    $('search').value = '';
    setFilter('priority-filter', 'all');
    setFilter('impact-filter', 'all');
    render();
    const row = document.querySelector(`[data-id="${CSS.escape(highlightedId)}"].rfi-card, [data-id="${CSS.escape(highlightedId)}"].done-card`);
    row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row?.focus({ preventScroll: true });
    return;
  }
  const row = event.target.closest('.rfi-card, .done-card');
  if (row) showDetails(row.dataset.id);
});

document.addEventListener('dragstart', (event) => {
  const row = event.target.closest('.rfi-card');
  if (!row) return;
  draggingId = row.dataset.id;
  row.classList.add('is-dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggingId);
});
document.addEventListener('dragend', (event) => {
  event.target.closest('.rfi-card')?.classList.remove('is-dragging');
  draggingId = '';
  document.querySelectorAll('.rfi-card.is-drop-target').forEach((row) => row.classList.remove('is-drop-target'));
});
document.addEventListener('dragover', (event) => {
  const row = event.target.closest('.rfi-card');
  if (!row || !draggingId || categoryFor(records.find((record) => record.rfi_id === draggingId)) !== categoryFor(records.find((record) => record.rfi_id === row.dataset.id))) return;
  event.preventDefault();
  row.classList.add('is-drop-target');
  event.dataTransfer.dropEffect = 'move';
});
document.addEventListener('dragleave', (event) => event.target.closest('.rfi-card')?.classList.remove('is-drop-target'));
document.addEventListener('drop', (event) => {
  const target = event.target.closest('.rfi-card');
  if (!target || !draggingId) return;
  event.preventDefault();
  const afterTarget = event.clientY > target.getBoundingClientRect().top + target.offsetHeight / 2;
  reorderWithinPriority(draggingId, target.dataset.id, afterTarget);
});

$('search').addEventListener('input', render);
$('timeline-apply').addEventListener('click', applyTimelineRange);
$('timeline-from').addEventListener('keydown', (event) => { if (event.key === 'Enter') applyTimelineRange(); });
$('timeline-to').addEventListener('keydown', (event) => { if (event.key === 'Enter') applyTimelineRange(); });
$('timeline-prev').addEventListener('click', () => shiftTimeline(-1));
$('timeline-next').addEventListener('click', () => shiftTimeline(1));
document.querySelectorAll('#filter-sidebar input[type="radio"]').forEach((input) => input.addEventListener('change', render));
$('open-filters').addEventListener('click', openFilters);
$('close-filters').addEventListener('click', () => closeFilters());
$('filter-backdrop').addEventListener('click', () => closeFilters());
$('apply-filters').addEventListener('click', () => closeFilters());
$('clear-filters').addEventListener('click', () => {
  setFilter('priority-filter', 'all');
  setFilter('impact-filter', 'all');
  setFilter('sort-mode', 'priority');
  $('search').value = '';
  render();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('open-filters').getAttribute('aria-expanded') === 'true') closeFilters();
});
$('close').addEventListener('click', () => $('detail').close());
$('detail').addEventListener('click', (event) => {
  const bounds = $('detail').getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) $('detail').close();
});
$('save-note').addEventListener('click', () => {
  state[activeId] ??= {};
  state[activeId].note = $('note').value.trim();
  persist();
  render();
  $('detail-status').textContent = 'Notes saved in this browser.';
});
$('mark-reviewed').addEventListener('click', () => {
  state[activeId] ??= {};
  let message;
  if (state[activeId].reviewed_at) {
    delete state[activeId].reviewed_at;
    message = 'RFI returned to Today.';
  } else {
    state[activeId].reviewed_at = localToday();
    message = 'RFI marked reviewed.';
  }
  persist();
  render();
  showDetails(activeId);
  $('detail-status').textContent = message;
});
$('classify').addEventListener('click', () => {
  const record = records.find((item) => item.rfi_id === activeId);
  if (record) classify(record);
});

async function load() {
  try {
    const [configResponse, dataResponse] = await Promise.all([
      fetch('data/workspace-config.json', { cache: 'no-store' }),
      fetch('data/realData/answerTest.json', { cache: 'no-store' }),
    ]);
    if (!configResponse.ok) throw new Error('Workspace configuration could not be loaded.');
    if (!dataResponse.ok) throw new Error('The sample RFI file could not be loaded.');
    const config = await configResponse.json();
    const payload = await dataResponse.json();
    records = normalizeRfiRecords(payload.records);
    try { state = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { state = {}; }
    if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
    backend = workspaceApiOrigin({ hostname: location.hostname, origin: location.origin }, config.backend_origin);
    render();
    const service = await api('jev/config');
    $('connection-dot').classList.toggle('offline', !service.configured);
    if (service.configured) {
      await evaluatePending();
    } else {
      say('Jev is not configured on the service. RFIs are available for review and manual evaluation when configured.');
    }
  } catch (error) {
    say(error.message);
    $('connection-dot').classList.add('offline');
  }
}

load();
