const $ = (id) => document.getElementById(id);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const state = {
  cursor: new Date(),
  todayIso: '',
  selected: null,
  entries: [],
  summary: null,
  user: null,
  editing: null,
  saving: false,
};

function localIso(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function formatDays(value) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function friendly(error) {
  if (!error || error.message === 'Failed to fetch') return 'Network error. Check your connection.';
  return error.message || 'Something went wrong.';
}

function flash(message) {
  const status = $('status');
  status.textContent = message;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => {
    if (status.textContent === message) status.textContent = '';
  }, 3200);
}

function showEntryError(message) {
  const box = $('entry-error');
  box.hidden = !message;
  box.textContent = message || '';
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    location.href = '/login';
    throw new Error('Sign in required');
  }
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function visibleRange(cursor) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = new Date(first);
  start.setDate(1 - first.getDay());
  const end = new Date(start);
  end.setDate(start.getDate() + 41);
  return { start, end, from: localIso(start), to: localIso(end) };
}

function longDate(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return {
    weekday: WEEKDAYS[date.getDay()],
    label: `${day} ${MONTHS[month - 1]} ${year}`,
  };
}

function checked(name) {
  return document.querySelector(`input[name="${name}"]:checked`).value;
}

function setChecked(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) input.checked = true;
}

function syncKindFields() {
  const kind = checked('kind');
  const portion = checked('portion');
  $('leave-fields').hidden = kind !== 'leave';
  $('half-fields').hidden = kind !== 'leave' || portion !== 'half';
  const label = $('body-label');
  const body = $('body');
  if (kind === 'holiday') {
    label.textContent = 'Holiday name';
    body.placeholder = 'For example, office closed';
    body.required = true;
    body.maxLength = 80;
  } else if (kind === 'leave') {
    label.textContent = 'Reason, optional';
    body.placeholder = 'For example, family visit';
    body.required = false;
    body.maxLength = 500;
  } else {
    label.textContent = 'Note';
    body.placeholder = 'Write the note for this day';
    body.required = true;
    body.maxLength = 2000;
  }
}

function resetForm() {
  state.editing = null;
  setChecked('kind', 'note');
  setChecked('portion', 'full');
  setChecked('halfDay', 'morning');
  $('body').value = '';
  $('entry-submit').textContent = 'Add to this day';
  $('entry-cancel').hidden = true;
  showEntryError('');
  syncKindFields();
}

function chipText(entry) {
  if (entry.kind === 'leave') {
    if (entry.portion === 'half') {
      const half = entry.halfDay === 'afternoon' ? 'PM' : 'AM';
      return entry.body ? `½ ${half} ${entry.body}` : `½ ${half}`;
    }
    return entry.body ? `Leave ${entry.body}` : 'Leave';
  }
  return entry.body;
}

function kicker(entry) {
  if (entry.kind === 'leave' && entry.portion === 'half') {
    return entry.halfDay === 'afternoon' ? 'Half day · Afternoon' : 'Half day · Morning';
  }
  if (entry.kind === 'leave') return 'Full day leave';
  if (entry.kind === 'holiday') return 'Holiday';
  return 'Note';
}

function leaveLabel(entry) {
  const length = entry.portion === 'half'
    ? `Half day · ${entry.halfDay === 'afternoon' ? 'Afternoon' : 'Morning'}`
    : 'Full day';
  return entry.body ? `${length} · ${entry.body}` : length;
}

function syncHeader() {
  const month = String(state.cursor.getMonth());
  const year = String(state.cursor.getFullYear());
  if ($('month').value !== month) $('month').value = month;
  if (document.activeElement !== $('year') && $('year').value !== year) $('year').value = year;
}

function renderBalance() {
  const summary = state.summary;
  const year = state.cursor.getFullYear();
  $('balance-kicker').textContent = `Leave ${year}`;
  const value = $('balance-value');
  value.classList.remove('is-over');
  if (!summary) {
    value.textContent = '…';
    $('balance-caption').textContent = 'Loading';
    $('balance-meta').textContent = '';
    $('month-count').textContent = '';
    return;
  }

  if (summary.allowance === null) {
    value.textContent = formatDays(summary.used);
    $('balance-caption').textContent = summary.used === 1 ? 'leave day marked' : 'leave days marked';
    $('balance-bar').hidden = true;
    $('allowance-label').textContent = 'How many leave days do you have this year?';
  } else {
    value.textContent = formatDays(summary.remaining);
    value.classList.toggle('is-over', summary.remaining < 0);
    $('balance-caption').textContent = summary.remaining < 0 ? 'days over allowance' : 'days left';
    $('balance-bar').hidden = false;
    const ratio = summary.allowance === 0
      ? (summary.used > 0 ? 100 : 0)
      : Math.min(100, (summary.used / summary.allowance) * 100);
    $('balance-bar-fill').style.width = `${ratio}%`;
    $('balance-bar-fill').classList.toggle('is-over', summary.remaining < 0);
    $('allowance-label').textContent = 'Leave days you have this year';
  }
  $('balance-meta').textContent = summary.allowance === null
    ? `${summary.fullDays} full · ${summary.halfDays} half`
    : `${formatDays(summary.used)} used of ${formatDays(summary.allowance)} · ${summary.fullDays} full · ${summary.halfDays} half`;

  const monthUsed = summary.months[state.cursor.getMonth()];
  $('month-count').textContent = monthUsed === 1
    ? '1 leave day this month'
    : monthUsed === 0
      ? 'No leave marked this month'
      : `${formatDays(monthUsed)} leave days this month`;
}

function renderAgenda() {
  const list = $('agenda');
  list.replaceChildren();
  const year = state.cursor.getFullYear();
  const month = String(state.cursor.getMonth() + 1).padStart(2, '0');
  const items = state.entries
    .filter((entry) => entry.date.startsWith(`${year}-${month}`) && (entry.kind === 'leave' || entry.kind === 'holiday'))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  $('agenda-empty').hidden = items.length !== 0;
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `agenda-item ${item.kind}`;
    button.dataset.date = item.date;
    const when = document.createElement('span');
    when.textContent = String(Number(item.date.slice(8, 10)));
    const label = document.createElement('span');
    label.textContent = item.kind === 'leave' ? leaveLabel(item) : item.body;
    button.append(when, label);
    list.append(button);
  }
}

function renderGrid() {
  const grid = $('grid');
  grid.replaceChildren();
  const { start } = visibleRange(state.cursor);
  const byDate = new Map();
  for (const entry of state.entries) {
    if (!byDate.has(entry.date)) byDate.set(entry.date, []);
    byDate.get(entry.date).push(entry);
  }
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + index);
    const iso = localIso(date);
    const mine = byDate.get(iso) || [];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'day';
    button.dataset.date = iso;
    button.setAttribute('role', 'gridcell');
    if (date.getMonth() !== state.cursor.getMonth()) button.classList.add('is-outside');
    if (iso === state.todayIso) button.classList.add('is-today');
    if (iso === state.selected) button.classList.add('is-selected');
    button.setAttribute('aria-pressed', iso === state.selected ? 'true' : 'false');
    const described = longDate(iso);
    const summary = mine.length ? `${mine.length} item${mine.length === 1 ? '' : 's'}` : 'empty';
    button.setAttribute('aria-label', `${described.weekday} ${described.label}, ${summary}`);

    const number = document.createElement('span');
    number.className = `num${iso === state.todayIso ? ' is-today' : ''}`;
    number.textContent = String(date.getDate());
    const marks = document.createElement('span');
    marks.className = 'marks';
    for (const entry of mine.slice(0, 3)) {
      const chip = document.createElement('span');
      chip.className = `chip ${entry.kind}${entry.portion === 'half' ? ' half' : ''}`;
      chip.textContent = chipText(entry);
      marks.append(chip);
    }
    if (mine.length > 3) {
      const more = document.createElement('span');
      more.className = 'more';
      more.textContent = `+${mine.length - 3}`;
      marks.append(more);
    }
    button.append(number, marks);
    grid.append(button);
  }
  $('grid-status').hidden = true;
  grid.hidden = false;
}

function renderPanel() {
  const selected = state.selected;
  $('day-placeholder').hidden = Boolean(selected);
  $('day-body').hidden = !selected;
  if (!selected) {
    $('entry-list').replaceChildren();
    return;
  }
  const described = longDate(selected);
  $('day-weekday').textContent = described.weekday;
  $('day-heading').textContent = described.label;
  const list = $('entry-list');
  list.replaceChildren();
  const mine = state.entries.filter((entry) => entry.date === selected);
  $('entry-empty').hidden = mine.length !== 0;
  for (const entry of mine) {
    const row = document.createElement('article');
    row.className = `entry${state.editing === entry.id ? ' is-editing' : ''}`;
    const main = document.createElement('div');
    const kind = document.createElement('p');
    kind.className = 'kicker';
    kind.textContent = kicker(entry);
    main.append(kind);
    if (entry.body) {
      const text = document.createElement('p');
      text.textContent = entry.body;
      main.append(text);
    }
    const actions = document.createElement('div');
    actions.className = 'entry-actions';
    for (const [action, text] of [['edit', 'Edit'], ['delete', 'Delete']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = action;
      button.dataset.id = String(entry.id);
      button.textContent = text;
      if (action === 'delete') button.className = 'danger';
      actions.append(button);
    }
    row.append(main, actions);
    list.append(row);
  }
}

function render() {
  syncHeader();
  renderBalance();
  renderAgenda();
  renderGrid();
  renderPanel();
  document.body.classList.toggle('day-open', Boolean(state.selected));
}

let requestId = 0;

async function refresh() {
  const id = ++requestId;
  const year = state.cursor.getFullYear();
  const { from, to } = visibleRange(state.cursor);
  const [entries, summary] = await Promise.all([
    api(`/api/entries?from=${from}&to=${to}`),
    api(`/api/summary?year=${year}`),
  ]);
  if (id !== requestId) return;
  state.entries = entries.entries;
  state.summary = summary;
  render();
}

async function setCursor(year, month, selectIso = null) {
  state.cursor = new Date(year, month, 1);
  state.selected = selectIso;
  resetForm();
  await refresh();
}

function currentPayload() {
  const kind = checked('kind');
  const payload = { kind, body: $('body').value };
  if (kind === 'leave') {
    payload.portion = checked('portion');
    payload.halfDay = payload.portion === 'half' ? checked('halfDay') : null;
  }
  return payload;
}

function editEntry(entry) {
  state.editing = entry.id;
  setChecked('kind', entry.kind);
  setChecked('portion', entry.portion || 'full');
  setChecked('halfDay', entry.halfDay || 'morning');
  $('body').value = entry.body || '';
  $('entry-submit').textContent = 'Save changes';
  $('entry-cancel').hidden = false;
  showEntryError('');
  syncKindFields();
  renderPanel();
  $('entry-form').scrollIntoView({ block: 'nearest' });
}

async function removeEntry(entry) {
  if (!window.confirm(`Remove this ${entry.kind}?`)) return;
  try {
    await api(`/api/entries/${entry.id}`, { method: 'DELETE' });
    if (state.editing === entry.id) resetForm();
    await refresh();
    flash('Removed.');
  } catch (error) {
    if (error.message === 'Sign in required') return;
    showEntryError(friendly(error));
  }
}

function fillMonthSelect() {
  const select = $('month');
  MONTHS.forEach((name, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = name;
    select.append(option);
  });
}

function bind() {
  $('prev').addEventListener('click', () => {
    const next = new Date(state.cursor.getFullYear(), state.cursor.getMonth() - 1, 1);
    setCursor(next.getFullYear(), next.getMonth()).catch(showLoadError);
  });
  $('next').addEventListener('click', () => {
    const next = new Date(state.cursor.getFullYear(), state.cursor.getMonth() + 1, 1);
    setCursor(next.getFullYear(), next.getMonth()).catch(showLoadError);
  });
  $('today').addEventListener('click', () => {
    const now = new Date();
    setCursor(now.getFullYear(), now.getMonth(), state.todayIso).catch(showLoadError);
  });
  $('month').addEventListener('change', () => {
    setCursor(state.cursor.getFullYear(), Number($('month').value)).catch(showLoadError);
  });
  $('year').addEventListener('change', () => {
    const year = Number($('year').value);
    if (!Number.isInteger(year) || year < 1970 || year > 2100) {
      $('year').value = String(state.cursor.getFullYear());
      return;
    }
    setCursor(year, state.cursor.getMonth()).catch(showLoadError);
  });
  $('grid').addEventListener('click', (event) => {
    const day = event.target.closest('.day');
    if (!day) return;
    openDay(day.dataset.date);
  });
  $('agenda').addEventListener('click', (event) => {
    const item = event.target.closest('.agenda-item');
    if (!item) return;
    openDay(item.dataset.date);
  });
  $('close-day').addEventListener('click', closeDay);
  $('scrim').addEventListener('click', closeDay);
  $('entry-list').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const entry = state.entries.find((item) => item.id === Number(button.dataset.id));
    if (!entry) return;
    if (button.dataset.action === 'edit') editEntry(entry);
    if (button.dataset.action === 'delete') removeEntry(entry);
  });
  document.querySelectorAll('input[name="kind"], input[name="portion"]').forEach((input) => {
    input.addEventListener('change', syncKindFields);
  });
  $('entry-cancel').addEventListener('click', () => {
    resetForm();
    renderPanel();
  });
  $('entry-form').addEventListener('submit', submitEntry);
  $('allowance-form').addEventListener('submit', saveAllowance);
  $('account-open').addEventListener('click', openAccount);
  $('account-cancel').addEventListener('click', () => $('account-dialog').close());
  $('account-form').addEventListener('submit', saveAccount);
  $('sign-out').addEventListener('click', signOut);
  $('account-dialog').addEventListener('click', (event) => {
    if (event.target === $('account-dialog')) $('account-dialog').close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if ($('account-dialog').open) return;
      if (state.selected) closeDay();
      return;
    }
    if (event.target.closest('input, textarea, select, dialog')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      const next = new Date(state.cursor.getFullYear(), state.cursor.getMonth() + delta, 1);
      setCursor(next.getFullYear(), next.getMonth()).catch(showLoadError);
    }
  });
}

function openDay(iso) {
  state.selected = iso;
  resetForm();
  render();
  $('day-heading').focus();
}

function closeDay() {
  state.selected = null;
  resetForm();
  render();
}

async function submitEntry(event) {
  event.preventDefault();
  if (!state.selected || state.saving) return;
  state.saving = true;
  $('entry-submit').disabled = true;
  showEntryError('');
  try {
    const payload = currentPayload();
    if (state.editing) {
      await api(`/api/entries/${state.editing}`, { method: 'PATCH', body: payload });
      flash('Saved.');
    } else {
      await api('/api/entries', { method: 'POST', body: { ...payload, date: state.selected } });
      flash('Added.');
    }
    resetForm();
    await refresh();
  } catch (error) {
    if (error.message !== 'Sign in required') showEntryError(friendly(error));
  } finally {
    state.saving = false;
    $('entry-submit').disabled = false;
  }
}

async function saveAllowance(event) {
  event.preventDefault();
  const raw = $('allowance').value.trim();
  if (raw === '' || Number.isNaN(Number(raw))) {
    flash('Enter the number of leave days you have.');
    return;
  }
  try {
    const data = await api('/api/me', { method: 'PATCH', body: { leaveAllowance: Number(raw) } });
    state.user = data.user;
    $('allowance').value = data.user.leaveAllowance === null ? '' : String(data.user.leaveAllowance);
    await refresh();
    flash('Leave allowance saved.');
  } catch (error) {
    if (error.message !== 'Sign in required') flash(friendly(error));
  }
}

function openAccount() {
  $('account-name').value = state.user?.name || '';
  $('account-email').textContent = state.user?.email || '';
  $('current-password').value = '';
  $('new-password').value = '';
  $('account-error').hidden = true;
  $('account-dialog').showModal();
}

async function saveAccount(event) {
  event.preventDefault();
  const box = $('account-error');
  box.hidden = true;
  const payload = { name: $('account-name').value };
  const nextPassword = $('new-password').value;
  if (nextPassword) {
    payload.newPassword = nextPassword;
    payload.currentPassword = $('current-password').value;
  }
  try {
    const data = await api('/api/me', { method: 'PATCH', body: payload });
    state.user = data.user;
    $('user-name').textContent = data.user.name;
    $('account-dialog').close();
    flash('Account saved.');
  } catch (error) {
    if (error.message === 'Sign in required') return;
    box.hidden = false;
    box.textContent = friendly(error);
  }
}

async function signOut() {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  } finally {
    location.href = '/login';
  }
}

function showLoadError(error) {
  if (!error || error.message === 'Sign in required') return;
  $('grid-status').hidden = false;
  $('grid-status').textContent = friendly(error);
}

async function boot() {
  const me = await api('/api/me');
  state.user = me.user;
  $('user-name').textContent = me.user.name;
  $('user-email').textContent = me.user.email;
  if (me.user.leaveAllowance !== null) $('allowance').value = String(me.user.leaveAllowance);
  const now = new Date();
  state.todayIso = localIso(now);
  state.cursor = new Date(now.getFullYear(), now.getMonth(), 1);
  fillMonthSelect();
  bind();
  syncKindFields();
  await refresh();
}

boot().catch(showLoadError);
