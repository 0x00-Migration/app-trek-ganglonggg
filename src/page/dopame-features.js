// Dopame OS features for TREK (none of these exist in TREK itself):
//
//  1. App menus and keyboard shortcuts: Trip (new trip, my trips, quick switcher, import a map file) and
//     Go (Plan / Bookings / Costs / Lists / Files of the open trip), in the system menu bar.
//  2. Quick switcher (Ctrl/Cmd+K): search every trip and every place across trips, jump there.
//  3. Open GPX / KML / KMZ files from the system (file manager, other apps, or the menu): pick a trip and
//     the file's places land in it (TREK's own import endpoints).
//  4. Trip files: save a whole trip (places, day plan, bookings, expenses) as <title>.trek.json and open
//     such a file to recreate the trip, on this or another machine.
//
// Plus a compatibility fix: TREK's exports (CSV, calendar .ics, PDF) download through <a download href=blob:>,
// which the Dopame web view ignores. They are saved into the user's Downloads folder instead.
import { window as self } from 'acde:window';
import { fs } from 'acde:fs';

// ---------------------------------------------------------------------------------------------------------
// i18n: TREK sets <html lang>. English and Chinese; anything else falls back to English.
const STRINGS = {
  en: {
    trip: 'Trip', go: 'Go', newTrip: 'New Trip', myTrips: 'My Trips', quick: 'Quick Switcher…', importFile: 'Import GPX/KML/KMZ File…',
    plan: 'Plan', bookings: 'Bookings', costs: 'Costs', lists: 'Lists', files: 'Files',
    quickTitle: 'Go to a trip or place', quickPlaceholder: 'Search trips and places', quickEmpty: 'Nothing found', quickLoading: 'Loading…',
    tripKind: 'Trip', placeKind: 'Place in', pickTitle: 'Import “{name}” into which trip?', import: 'Import', cancel: 'Cancel',
    importing: 'Importing “{name}”…', imported: 'Imported {count} place(s) from “{name}” into “{trip}”.', importFailed: 'Import failed: {msg}',
    unsupported: 'TREK can import GPX, KML and KMZ files. “{name}” is none of these.', noTrips: 'Create a trip first, then open the file again.',
    saved: 'Saved to Downloads: {name}', open: 'Open', saveFailed: 'Could not save {name}: {msg}', close: 'Close',
    saveTrip: 'Save Trip as File…', openTrip: 'Open Trip File…', notTripFile: '“{name}” is not a TREK trip file.',
    tripImporting: 'Creating “{title}” from “{name}”…', tripImported: 'Created “{title}”: {places} place(s), {plan} day plan item(s), {res} booking(s), {costs} expense(s).',
    tripImportFailed: 'Could not open the trip file: {msg}',
  },
  zh: {
    trip: '行程', go: '前往', newTrip: '新建行程', myTrips: '我的行程', quick: '快速跳转…', importFile: '导入 GPX/KML/KMZ 文件…',
    plan: '规划', bookings: '预订', costs: '费用', lists: '清单', files: '文件',
    quickTitle: '跳转到行程或地点', quickPlaceholder: '搜索行程和地点', quickEmpty: '没有找到', quickLoading: '加载中…',
    tripKind: '行程', placeKind: '地点 · ', pickTitle: '把“{name}”导入哪个行程？', import: '导入', cancel: '取消',
    importing: '正在导入“{name}”…', imported: '已从“{name}”导入 {count} 个地点到“{trip}”。', importFailed: '导入失败：{msg}',
    unsupported: 'TREK 能导入 GPX、KML、KMZ 文件，“{name}”不是这几种。', noTrips: '请先新建一个行程，再打开这个文件。',
    saved: '已保存到“下载”：{name}', open: '打开', saveFailed: '无法保存 {name}：{msg}', close: '关闭',
    saveTrip: '将行程存为文件…', openTrip: '打开行程文件…', notTripFile: '“{name}”不是 TREK 行程文件。',
    tripImporting: '正在根据“{name}”创建“{title}”…', tripImported: '已创建“{title}”：{places} 个地点、{plan} 个每日安排、{res} 个预订、{costs} 笔费用。',
    tripImportFailed: '无法打开行程文件：{msg}',
  },
};
const L = () => STRINGS[(document.documentElement.lang || navigator.language || 'en').slice(0, 2)] || STRINGS.en;
const tr = (key, vars = {}) => L()[key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

// ---------------------------------------------------------------------------------------------------------
// helpers
async function api(path, init) {
  const r = await fetch('/api' + path, { credentials: 'include', ...init });
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!r.ok) throw new Error((body && (body.error || body.message)) || `HTTP ${r.status}`);
  return body;
}
const tripsOf = (j) => (Array.isArray(j) ? j : j.trips || []);
const placesOf = (j) => (Array.isArray(j) ? j : j.places || []);

/** Client-side navigation: TREK's router follows history + popstate, so the app does not reload. */
function navigate(path) {
  if (location.pathname + location.search === path) return;
  // An entry shaped like React Router's own ({ usr, key, idx }), so its popstate listener takes it as a move.
  const idx = (history.state && typeof history.state.idx === 'number' ? history.state.idx : 0) + 1;
  const state = { usr: null, key: Math.random().toString(36).slice(2, 10), idx };
  history.pushState(state, '', path);
  dispatchEvent(new PopStateEvent('popstate', { state }));
}
const currentTripId = () => (location.pathname.match(/^\/trips\/(\d+)/) || [])[1] || null;


function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'role') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...children.filter((c) => c != null));
  return e;
}

const SURFACE = 'background:var(--bg-card,#fff);color:var(--text-primary,#111);box-shadow:0 24px 60px rgba(0,0,0,.28);border-radius:14px;font:14px/1.5 system-ui,sans-serif';
const BACKDROP = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-start;justify-content:center;padding-top:12vh;background:rgba(9,9,11,.4)';

/** A modal dialog that closes on Escape / backdrop click and gives focus back. */
function modal(label, build) {
  const prev = document.activeElement;
  const backdrop = el('div', { style: BACKDROP, 'data-dopame-modal': '' });
  const box = el('div', { role: 'dialog', 'aria-modal': 'true', 'aria-label': label, style: SURFACE + ';width:min(560px,calc(100% - 40px));padding:14px' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    prev?.focus?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey, true);
  build(box, close);
  backdrop.append(box);
  document.body.append(backdrop);
  return close;
}

function toast(message, action) {
  const box = el('div', {
    role: 'status', 'aria-live': 'polite',
    style: SURFACE + ';position:fixed;z-index:2147483001;inset-inline-end:20px;bottom:96px;max-width:420px;padding:12px 14px;display:flex;gap:12px;align-items:center',
  }, el('span', { style: 'flex:1' }, message));
  if (action) box.append(el('button', { type: 'button', style: 'padding:6px 12px;border-radius:8px;border:0;background:#111827;color:#fff;cursor:pointer', onclick: () => { action.run(); box.remove(); } }, action.label));
  box.append(el('button', { type: 'button', 'aria-label': tr('close'), style: 'border:0;background:none;cursor:pointer;font-size:16px;color:inherit', onclick: () => box.remove() }, '×'));
  document.body.append(box);
  setTimeout(() => box.remove(), 8000);
}

// ---------------------------------------------------------------------------------------------------------
// 1. menus + shortcuts
// TREK's own deep links, independent of the UI language: /dashboard?create=1 opens "New Trip",
// /trips/:id?tab=<id> opens a section of the trip.
const TABS = ['plan', 'bookings', 'costs', 'lists', 'files'];
const TAB_IDS = { plan: 'plan', bookings: 'buchungen', costs: 'finanzplan', lists: 'listen', files: 'dateien' };

const ACTIONS = {
  newTrip: () => { location.pathname === '/dashboard' ? (navigate('/dashboard'), navigate('/dashboard?create=1')) : navigate('/dashboard?create=1'); },
  myTrips: () => navigate('/dashboard'),
  quick: () => quickSwitcher(),
  importFile: () => importFromPicker(),
  saveTrip: () => { const id = currentTripId(); if (id) saveTripFile(id); },
  openTrip: () => openTripFromPicker(),
  ...Object.fromEntries(TABS.map((t) => [t, () => { const id = currentTripId(); if (id) navigate(`/trips/${id}?tab=${TAB_IDS[t]}`); }])),
};
const KEYS = { newTrip: 'mod+alt+n', myTrips: 'mod+shift+h', quick: 'mod+k', importFile: 'mod+o', saveTrip: 'mod+shift+s', openTrip: 'mod+shift+o', plan: 'mod+1', bookings: 'mod+2', costs: 'mod+3', lists: 'mod+4', files: 'mod+5' };

function setMenus() {
  const inTrip = !!currentTripId();
  const needsTrip = (id) => TABS.includes(id) || id === 'saveTrip';
  const item = (id) => ({ id, label: tr(id), shortcut: KEYS[id], disabled: needsTrip(id) && !inTrip, onSelect: () => ACTIONS[id]() });
  self.setMenus([
    { id: 'trip', label: tr('trip'), items: [item('newTrip'), item('myTrips'), { type: 'separator' }, item('quick'), item('importFile'), { type: 'separator' }, item('saveTrip'), item('openTrip')] },
    { id: 'go', label: tr('go'), items: TABS.map(item) },
  ]);
}

// In the Dopame desktop a menu shortcut is only displayed; the page handles the key while TREK is focused.
// (Run on its own, the runtime binds them to the menu items and the page gets no keydown for them.)
const isMac = /Mac/.test(navigator.platform);
document.addEventListener('keydown', (e) => {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod) return;
  const key = e.key.toLowerCase();
  const combo = `mod+${e.altKey ? 'alt+' : ''}${e.shiftKey ? 'shift+' : ''}${key}`;
  const id = Object.keys(KEYS).find((k) => KEYS[k] === combo);
  if (!id || ((TABS.includes(id) || id === 'saveTrip') && !currentTripId())) return;
  e.preventDefault();
  ACTIONS[id]();
});

let lastPath = '';
let lastLang = '';
setInterval(() => {
  if (location.pathname !== lastPath || document.documentElement.lang !== lastLang) {
    lastPath = location.pathname;
    lastLang = document.documentElement.lang;
    setMenus();
  }
}, 400);

// ---------------------------------------------------------------------------------------------------------
// 2. quick switcher
async function loadIndex() {
  const trips = tripsOf(await api('/trips'));
  const entries = trips.map((t) => ({ kind: 'trip', label: t.title || t.name || `#${t.id}`, trip: t, href: `/trips/${t.id}` }));
  const perTrip = await Promise.all(trips.map((t) => api(`/trips/${t.id}/places`).then(placesOf).catch(() => [])));
  perTrip.forEach((places, i) => {
    for (const p of places) entries.push({ kind: 'place', label: p.name, trip: trips[i], href: `/trips/${trips[i].id}` });
  });
  return entries;
}

function quickSwitcher() {
  if (document.querySelector('[data-dopame-modal]')) return;
  modal(tr('quickTitle'), (box, close) => {
    const listId = 'dopame-qs-list';
    const input = el('input', {
      type: 'search', role: 'combobox', 'aria-label': tr('quickPlaceholder'), 'aria-controls': listId, 'aria-expanded': 'true',
      'aria-autocomplete': 'list', placeholder: tr('quickPlaceholder'),
      style: 'width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid rgba(0,0,0,.15);border-radius:10px;font:inherit;background:transparent;color:inherit',
    });
    const list = el('ul', { id: listId, role: 'listbox', 'aria-label': tr('quickTitle'), style: 'list-style:none;margin:10px 0 0;padding:0;max-height:50vh;overflow:auto' });
    const status = el('div', { role: 'status', style: 'padding:8px 4px;opacity:.7' }, tr('quickLoading'));
    box.append(input, list, status);
    let entries = [];
    let shown = [];
    let active = 0;
    const choose = (entry) => { close(); navigate(entry.href); };
    const render = () => {
      const q = input.value.trim().toLowerCase();
      shown = (q ? entries.filter((e) => e.label.toLowerCase().includes(q) || (e.trip.title || '').toLowerCase().includes(q)) : entries).slice(0, 50);
      active = Math.min(active, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.map((e, i) => {
        const id = `dopame-qs-${i}`;
        const li = el('li', {
          id, role: 'option', 'aria-selected': String(i === active),
          style: `padding:8px 10px;border-radius:8px;cursor:pointer;display:flex;justify-content:space-between;gap:12px;${i === active ? 'background:rgba(99,102,241,.14)' : ''}`,
          onmousedown: (ev) => { ev.preventDefault(); choose(e); },
        }, el('span', {}, e.label), el('span', { style: 'opacity:.6;font-size:12px' }, e.kind === 'trip' ? tr('tripKind') : `${tr('placeKind')} ${e.trip.title || ''}`));
        return li;
      }));
      input.setAttribute('aria-activedescendant', shown.length ? `dopame-qs-${active}` : '');
      status.textContent = entries.length && !shown.length ? tr('quickEmpty') : '';
    };
    input.addEventListener('input', () => { active = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, shown.length - 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); render(); }
      else if (e.key === 'Enter' && shown[active]) { e.preventDefault(); choose(shown[active]); }
    });
    loadIndex().then((all) => { entries = all; render(); }, (err) => { status.textContent = String(err.message || err); });
    setTimeout(() => input.focus(), 0);
  });
}

// ---------------------------------------------------------------------------------------------------------
// 3. open GPX / KML / KMZ files
function chooseTrip(fileName) {
  return new Promise(async (resolve) => {
    let trips = [];
    try { trips = tripsOf(await api('/trips')); } catch { /* shown as "no trips" */ }
    if (!trips.length) { toast(tr('noTrips')); return resolve(null); }
    const preferred = currentTripId();
    modal(tr('pickTitle', { name: fileName }), (box, close) => {
      const done = (v) => { close(); resolve(v); };
      const heading = el('h2', { style: 'margin:2px 4px 10px;font-size:16px' }, tr('pickTitle', { name: fileName }));
      const select = el('select', { 'aria-label': tr('trip'), style: 'width:100%;padding:9px 10px;border-radius:10px;border:1px solid rgba(0,0,0,.15);font:inherit;background:transparent;color:inherit' },
        ...trips.map((t) => el('option', { value: String(t.id), selected: String(t.id) === preferred }, t.title || `#${t.id}`)));
      const row = el('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:14px' },
        el('button', { type: 'button', style: 'padding:8px 14px;border-radius:8px;border:1px solid rgba(0,0,0,.15);background:transparent;color:inherit;cursor:pointer', onclick: () => done(null) }, tr('cancel')),
        el('button', { type: 'button', style: 'padding:8px 14px;border-radius:8px;border:0;background:#111827;color:#fff;cursor:pointer', onclick: () => done(trips.find((t) => String(t.id) === select.value)) }, tr('import')));
      box.append(heading, select, row);
      // closing with Escape / backdrop resolves as cancelled
      const obs = new MutationObserver(() => { if (!box.isConnected) { obs.disconnect(); resolve(null); } });
      obs.observe(document.body, { childList: true });
      setTimeout(() => select.focus(), 0);
    });
  });
}

/** Import one map file into a trip the user picks. Exposed for the menu, system requests and tests. */
async function importMapFile(file) {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
  if (!['gpx', 'kml', 'kmz'].includes(ext)) { toast(tr('unsupported', { name: file.name })); return null; }
  const trip = await chooseTrip(file.name);
  if (!trip) return null;
  toast(tr('importing', { name: file.name }));
  const fd = new FormData();
  fd.append('file', file, file.name);
  try {
    const res = await api(`/trips/${trip.id}/places/import/${ext === 'gpx' ? 'gpx' : 'map'}`, { method: 'POST', body: fd });
    const count = res.count ?? (res.places || res.imported || []).length;
    const message = tr('imported', { count, name: file.name, trip: trip.title });
    // Reopen the trip so TREK loads the new places; the message is shown again after a reload.
    if (currentTripId() === String(trip.id)) {
      // sessionStorage does not survive a reload in this web view; localStorage with a short expiry does.
      localStorage.setItem('dopame-toast', JSON.stringify({ message, at: Date.now() }));
      location.reload();
    } else {
      toast(message);
      navigate(`/trips/${trip.id}`);
    }
    return { trip: trip.id, count };
  } catch (err) {
    toast(tr('importFailed', { msg: err.message || String(err) }));
    return null;
  }
}
window.__dopameImportMapFile = importMapFile;

async function importFromPicker() {
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'GPX / KML / KMZ', accept: { 'application/gpx+xml': ['.gpx'], 'application/vnd.google-earth.kml+xml': ['.kml'], 'application/vnd.google-earth.kmz': ['.kmz'] } }],
    });
    if (handle) await importMapFile(await handle.getFile());
  } catch (err) {
    if (err?.name !== 'AbortError') toast(tr('importFailed', { msg: err.message || String(err) }));
  }
}

// Files opened with TREK from the system arrive as requests (acde.config.jsonc lists the MIME types).
self.on('request', async (request) => {
  if (request?.kind === 'open-file' && request.handle?.kind === 'file') {
    const file = await request.handle.getFile();
    if (/\.trek\.json$/i.test(file.name)) await openTripFile(file);
    else await importMapFile(file);
  }
});

// ---------------------------------------------------------------------------------------------------------
// 4. trip files: save a whole trip as <title>.trek.json, open one to recreate the trip.
// On Dopame OS each TREK keeps its data on its own machine; a file is how a trip travels to someone else.
const TRIP_FORMAT = 'trek-trip';
const TRIP_VERSION = 1;
const PLACE_FIELDS = ['name', 'description', 'lat', 'lng', 'address', 'price', 'currency', 'place_time', 'end_time', 'duration_minutes', 'notes', 'image_url', 'website', 'phone', 'email', 'opening_hours', 'transport_mode', 'google_place_id', 'osm_id'];
const RESERVATION_FIELDS = ['title', 'type', 'status', 'reservation_time', 'reservation_end_time', 'location', 'confirmation_number', 'notes', 'url'];
const BUDGET_FIELDS = ['name', 'category', 'total_price', 'currency', 'exchange_rate', 'persons', 'days', 'note', 'expense_date'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '').map((k) => [k, o[k]]));
const listOf = (j, key) => (Array.isArray(j) ? j : j[key] || []);

async function buildTripFile(tripId) {
  const [tripRes, daysRes, placesRes, resRes, budgetRes] = await Promise.all([
    api(`/trips/${tripId}`), api(`/trips/${tripId}/days`), api(`/trips/${tripId}/places`),
    api(`/trips/${tripId}/reservations`), api(`/trips/${tripId}/budget`),
  ]);
  const trip = tripRes.trip || tripRes;
  const days = listOf(daysRes, 'days');
  const places = listOf(placesRes, 'places');
  const dayNumber = new Map(days.map((d) => [d.id, d.day_number]));
  return {
    format: TRIP_FORMAT,
    version: TRIP_VERSION,
    exported_at: new Date().toISOString(),
    generator: 'TREK for Dopame OS',
    trip: { ...pick(trip, ['title', 'description', 'start_date', 'end_date', 'currency']), day_count: days.length },
    places: places.map((p) => ({ key: `p${p.id}`, ...pick(p, PLACE_FIELDS) })),
    days: days.map((d) => ({
      day_number: d.day_number,
      ...pick(d, ['date', 'title', 'notes']),
      plan: (d.assignments || [])
        .slice()
        .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
        .map((a) => ({ place: `p${a.place_id ?? a.place?.id}`, ...pick(a, ['notes', 'assignment_time', 'assignment_end_time']) })),
    })),
    reservations: listOf(resRes, 'reservations').map((r) => ({
      ...pick(r, RESERVATION_FIELDS),
      ...(r.day_id != null && dayNumber.has(r.day_id) ? { day_number: dayNumber.get(r.day_id) } : {}),
      ...(r.place_id != null ? { place: `p${r.place_id}` } : {}),
    })),
    expenses: listOf(budgetRes, 'items').map((b) => pick(b, BUDGET_FIELDS)),
  };
}

async function saveTripFile(tripId) {
  try {
    const data = await buildTripFile(tripId);
    const name = `${(data.trip.title || 'trip').trim()}.trek.json`;
    return await saveBytes(name, new TextEncoder().encode(JSON.stringify(data, null, 2)));
  } catch (err) {
    toast(tr('saveFailed', { name: 'trip', msg: err.message || String(err) }));
    return null;
  }
}
window.__dopameSaveTripFile = saveTripFile;

const postJson = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Recreate a trip from a .trek.json file. Returns the new trip id. */
async function openTripFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { data = null; }
  if (!data || data.format !== TRIP_FORMAT || !data.trip?.title) { toast(tr('notTripFile', { name: file.name })); return null; }
  if (data.version > TRIP_VERSION) { toast(tr('tripImportFailed', { msg: `version ${data.version}` })); return null; }
  const title = data.trip.title;
  toast(tr('tripImporting', { title, name: file.name }));
  try {
    const created = await postJson('/trips', {
      title,
      ...pick(data.trip, ['description', 'start_date', 'end_date', 'currency']),
      ...(!data.trip.start_date && data.trip.day_count ? { day_count: data.trip.day_count } : {}),
    });
    const tripId = (created.trip || created).id;
    const days = listOf(await api(`/trips/${tripId}/days`), 'days');
    const dayByNumber = new Map(days.map((d) => [d.day_number, d.id]));

    const placeIds = new Map();
    for (const p of data.places || []) {
      const res = await postJson(`/trips/${tripId}/places`, pick(p, PLACE_FIELDS));
      placeIds.set(p.key, (res.place || res).id);
    }
    let plan = 0;
    for (const d of data.days || []) {
      const dayId = dayByNumber.get(d.day_number);
      if (!dayId) continue;
      for (const a of d.plan || []) {
        const placeId = placeIds.get(a.place);
        if (!placeId) continue;
        await postJson(`/trips/${tripId}/days/${dayId}/assignments`, { place_id: placeId, ...pick(a, ['notes']) });
        plan++;
      }
    }
    let res = 0;
    for (const r of data.reservations || []) {
      await postJson(`/trips/${tripId}/reservations`, {
        ...pick(r, RESERVATION_FIELDS),
        ...(r.day_number && dayByNumber.has(r.day_number) ? { day_id: dayByNumber.get(r.day_number) } : {}),
        ...(r.place && placeIds.has(r.place) ? { place_id: placeIds.get(r.place) } : {}),
      });
      res++;
    }
    let costs = 0;
    for (const b of data.expenses || []) {
      await postJson(`/trips/${tripId}/budget`, pick(b, BUDGET_FIELDS));
      costs++;
    }
    toast(tr('tripImported', { title, places: placeIds.size, plan, res, costs }));
    navigate(`/trips/${tripId}`);
    return tripId;
  } catch (err) {
    toast(tr('tripImportFailed', { msg: err.message || String(err) }));
    return null;
  }
}
window.__dopameOpenTripFile = openTripFile;

async function openTripFromPicker() {
  try {
    const [handle] = await window.showOpenFilePicker({ types: [{ description: 'TREK trip', accept: { 'application/json': ['.json'] } }] });
    if (handle) await openTripFile(await handle.getFile());
  } catch (err) {
    if (err?.name !== 'AbortError') toast(tr('tripImportFailed', { msg: err.message || String(err) }));
  }
}

// ---------------------------------------------------------------------------------------------------------
// compatibility: <a download href="blob:…"> -> Downloads folder
async function uniqueName(name) {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 0; i < 100; i++) {
    const candidate = i ? `${base} (${i})${ext}` : name;
    try { await fs.stat('downloads', candidate); } catch { return candidate; }
  }
  return `${base} ${Date.now()}${ext}`;
}

async function saveDownload(href, suggested) {
  const name = suggested || decodeURIComponent(new URL(href, location.href).pathname.split('/').pop() || '') || 'download';
  try {
    return await saveBytes(name, new Uint8Array(await (await fetch(href)).arrayBuffer()));
  } catch (err) {
    toast(tr('saveFailed', { name, msg: err.message || String(err) }));
    return null;
  }
}

async function saveBytes(rawName, data) {
  const name = rawName.replace(/[\\/:*?"<>|]+/g, '_');
  try {
    const finalName = await uniqueName(name);
    await fs.writeFile('downloads', finalName, data);
    // (Opening it from here would need fs.openPath, which only system apps may use; the file manager shows it.)
    toast(tr('saved', { name: finalName }));
    return finalName;
  } catch (err) {
    toast(tr('saveFailed', { name, msg: err.message || String(err) }));
    return null;
  }
}
window.__dopameSaveDownload = saveDownload;

document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[download]') : null;
  if (!a) return;
  const href = a.getAttribute('href') || '';
  if (!/^(blob:|data:)/.test(href) && new URL(href, location.href).origin !== location.origin) return;
  e.preventDefault();
  e.stopPropagation();
  saveDownload(href, a.getAttribute('download'));
}, true);

setMenus();
try {
  const pending = JSON.parse(localStorage.getItem('dopame-toast') || 'null');
  localStorage.removeItem('dopame-toast');
  if (pending && Date.now() - pending.at < 30_000) setTimeout(() => toast(pending.message), 300);
} catch { localStorage.removeItem('dopame-toast'); }
