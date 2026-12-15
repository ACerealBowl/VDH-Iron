const api = globalThis.browser ?? globalThis.chrome;
const APP_ID = 'application.id';   // Safari ignores the id and talks to this extension's own native handler
const $ = s => document.querySelector(s);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}

const ctx = { tabId: null, title: '', pageUrl: '', userAgent: '', items: [], thumb: '', showHidden: false };
let settings = { thumbs: true, autoCollapse: false, notify: true, paused: false };
const selected = {};          // item id -> chosen variant id
const dismissed = new Set();  // removed locally so entries don't flash back before the app deletes them
const jobRows = new Map();    // job id -> { el, ...parts }: rows are updated in place, never rebuilt
let jobThumbs = {};           // job id -> preview image, remembered across popup opens
let lastJobs = [];
let lastSig = '';

const native = msg => api.runtime.sendNativeMessage(APP_ID, msg);
const send = msg => api.runtime.sendMessage(msg);
const isActive = j => j.state === 'running' || j.state === 'queued';

/* ---------- formatting ---------- */
function fmtTime(s) {
  s = Math.round(s);
  const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
  return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0');
}
const fmtSize = b => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(b >= 1e8 ? 0 : 1) + ' MB');
const hostOf = u => { try { return new URL(u).hostname; } catch (e) { return ''; } };
const sanitize = s => (s || 'video').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'video';
function formatBadge(it) {
  if (it.kind === 'hls') return 'HLS';
  if (it.kind === 'dash') return 'DASH';
  return /\.webm(?:$|[?#])/i.test(new URL(it.url).pathname) ? 'WEBM' : 'MP4';
}
function thumbImg(src) {
  const img = h('img', { class: 'thumb', alt: '', src, referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => (img.hidden = true));
  return img;
}

/* ---------- Available Downloads ---------- */
function renderItem(it) {
  const variants = it.variants || [];
  const name = ctx.title || hostOf(it.url);
  let btnLabel = 'Download', blocked = false;
  if (it.protected) { btnLabel = 'DRM protected'; blocked = true; }
  else if (it.live) { btnLabel = 'Live stream'; blocked = true; }

  const select = variants.length
    ? h('select', { 'aria-label': 'Quality', onchange: e => (selected[it.id] = e.target.value) },
        variants.map(v => h('option', { value: v.id, selected: selected[it.id] === v.id }, v.label)))
    : h('span', { class: 'grow meta' }, it.kind === 'file' ? 'Original file' : 'Best available');
  const btn = h('button', { class: 'primary', disabled: blocked, onclick: () => start(it, btn) }, btnLabel);

  return h('div', { class: 'card' },
    h('div', { class: 'row' },
      settings.thumbs && ctx.thumb ? thumbImg(ctx.thumb) : null,
      h('div', { class: 'grow' },
        h('div', { class: 'title', title: name }, name),
        h('div', { class: 'meta' },
          h('span', {}, hostOf(it.url)),
          it.duration ? h('span', {}, fmtTime(it.duration)) : null,
          it.size ? h('span', {}, fmtSize(it.size)) : null)),
      h('span', { class: 'badge' + (it.protected ? ' drm' : it.live ? ' live' : '') }, formatBadge(it))),
    h('div', { class: 'row actions' }, select, btn));
}

function renderFound() {
  const visible = ctx.items.filter(i => !i.suspect.length);
  const hidden = ctx.items.filter(i => i.suspect.length);
  const list = ctx.showHidden ? ctx.items : visible;
  $('#found-count').textContent = visible.length ? String(visible.length) : '';
  $('#found').replaceChildren(...(list.length
    ? list.map(renderItem)
    : [h('div', { class: 'empty' }, 'No videos found yet. Press play on the page and this list fills in.')]));
  const t = $('#toggle-hidden');
  t.hidden = !hidden.length;
  t.textContent = ctx.showHidden ? 'Hide ads and fragments' : `Show ${hidden.length} filtered as likely ads or fragments`;
}

// Only redraw when something visible changed; redrawing on a timer interrupts scrolling.
const signature = () => JSON.stringify([ctx.title, ctx.thumb, ctx.showHidden, settings.thumbs,
  ctx.items.map(i => [i.id, i.size, i.duration, (i.variants || []).length, i.live, i.protected, i.suspect])]);
function redraw(force) {
  const s = signature();
  if (force || s !== lastSig) { lastSig = s; renderFound(); }
}

async function refreshItems() {
  const r = await send({ type: 'getItems', tabId: ctx.tabId });
  if (!r) return;
  Object.assign(ctx, { title: r.title, pageUrl: r.pageUrl, userAgent: r.userAgent, items: r.items, thumb: r.thumb });
  settings = r.settings || settings;
  applySettings();
  redraw(false);
}

/* ---------- settings, pause, collapse ---------- */
function applySettings() {
  $('#set-thumbs').checked = settings.thumbs;
  $('#set-collapse').checked = settings.autoCollapse;
  $('#set-notify').checked = settings.notify;
  $('#pause').textContent = settings.paused ? 'Resume detection' : 'Pause detection';
  $('#found-body').classList.toggle('dim', !!settings.paused);
}
async function change(patch) {
  settings = (await send({ type: 'setSettings', patch })) || settings;
  applySettings();
  redraw(true);
  renderJobs(lastJobs);
}
function setCollapsed(collapsed) {
  $('#found-head').setAttribute('aria-expanded', String(!collapsed));
  $('#found-body').hidden = collapsed;
}

/* ---------- starting a download ---------- */
async function cookieLines(urls) {
  const seen = new Set(), lines = [];
  for (const url of urls.filter(Boolean)) {
    let list = [];
    try { list = await api.cookies.getAll({ url }); } catch (e) {}
    for (const c of list) {
      const key = c.domain + c.path + c.name;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${c.name}=${c.value}; path=${c.path}; domain=${c.domain};`);
    }
  }
  return lines;
}

async function start(it, btn) {
  btn.disabled = true;
  btn.textContent = 'Sending';
  try {
    const v = (it.variants || []).find(x => x.id === (selected[it.id] || (it.variants[0] || {}).id));
    const mediaUrl = v && v.url ? v.url : it.url;
    const ext = formatBadge(it) === 'WEBM' ? 'webm' : 'mp4';
    let origin = '';
    try { origin = new URL(ctx.pageUrl).origin; } catch (e) {}
    const job = {
      id: crypto.randomUUID(),
      kind: it.kind,
      url: mediaUrl,
      audioUrl: (v && v.audioUrl) || null,
      videoIndex: v && v.videoIndex != null ? v.videoIndex : null,
      audioIndex: v && v.audioIndex != null ? v.audioIndex : null,
      title: ctx.title || hostOf(it.url),
      quality: v ? v.label : '',
      filename: sanitize(ctx.title || hostOf(it.url)) + (v ? ` [${v.label}]` : '') + '.' + ext,
      referer: ctx.pageUrl,
      origin,
      userAgent: ctx.userAgent,
      notify: !!settings.notify,
      cookies: await cookieLines([mediaUrl, v && v.audioUrl, it.url, ctx.pageUrl])
    };
    const r = await native({ cmd: 'enqueue', job });
    if (!r || !r.ok) throw new Error((r && r.error) || 'The Mac app did not accept the job');

    if (ctx.thumb) {
      jobThumbs[job.id] = ctx.thumb;
      const keys = Object.keys(jobThumbs);
      for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete jobThumbs[k];
      try { await api.storage.local.set({ jobThumbs }); } catch (e) {}
    }
    btn.textContent = 'Queued';
    if (settings.autoCollapse) setCollapsed(true);
    pollNative();
  } catch (e) {
    btn.textContent = 'Failed';
    setStatus(String(e.message || e), 'bad');
  }
  setTimeout(() => { btn.disabled = false; btn.textContent = 'Download'; }, 1800);
}

/* ---------- download list (updated in place) ---------- */
function actionButtons(j) {
  const active = isActive(j);
  return [
    active ? h('button', { class: 'small', onclick: () => native({ cmd: 'cancel', id: j.id }) }, 'Cancel') : null,
    j.state === 'done' ? h('button', { class: 'small', onclick: () => native({ cmd: 'reveal', id: j.id }) }, 'Show in Finder') : null,
    active ? null : h('button', { class: 'small x', title: 'Remove from list', 'aria-label': 'Remove from list', onclick: () => dismiss(j.id) }, '×')
  ];
}

function createRow() {
  const r = { state: null, imgFailed: false };
  r.img = h('img', { class: 'thumb', alt: '', referrerpolicy: 'no-referrer' });
  r.img.addEventListener('error', () => { r.imgFailed = true; r.img.hidden = true; });
  r.nameEl = h('div', { class: 'title' });
  r.labelEl = h('span');
  r.bar = h('progress', { max: 1 });
  r.errEl = h('div', { class: 'error' });
  r.actions = h('div', { class: 'job-actions' });
  r.el = h('div', { class: 'card' },
    h('div', { class: 'row' }, r.img, h('div', { class: 'grow' }, r.nameEl, h('div', { class: 'meta' }, r.labelEl))),
    r.bar, r.errEl, r.actions);
  return r;
}

function updateRow(r, j) {
  const active = isActive(j);
  r.nameEl.textContent = j.filename;
  r.nameEl.title = j.filename;
  r.labelEl.textContent = {
    queued: 'Waiting',
    running: j.progress != null ? Math.round(j.progress * 100) + '%' + (j.speed ? ' at ' + j.speed : '') : 'Downloading',
    done: 'Saved to Downloads', failed: 'Failed', cancelled: 'Cancelled'
  }[j.state] || j.state;
  r.bar.hidden = !active;
  if (j.progress != null) r.bar.value = j.progress; else r.bar.removeAttribute('value');
  r.errEl.hidden = !(j.state === 'failed' && j.error);
  r.errEl.textContent = j.error || '';
  const thumb = settings.thumbs && jobThumbs[j.id];
  r.img.hidden = !thumb || r.imgFailed;
  if (thumb && r.img.getAttribute('src') !== thumb) { r.imgFailed = false; r.img.setAttribute('src', thumb); }
  if (r.state !== j.state) { r.state = j.state; r.actions.replaceChildren(...actionButtons(j)); }
}

function renderJobs(all) {
  lastJobs = all;
  const jobs = all.filter(j => !dismissed.has(j.id)).slice(0, 8);
  $('#dl-heading').hidden = !jobs.length;
  $('#clear-all').hidden = !jobs.some(j => !isActive(j));
  const box = $('#downloads'), keep = new Set();
  jobs.forEach((j, i) => {
    let r = jobRows.get(j.id);
    if (!r) { r = createRow(); jobRows.set(j.id, r); }
    updateRow(r, j);
    keep.add(j.id);
    if (box.children[i] !== r.el) box.insertBefore(r.el, box.children[i] || null);
  });
  for (const [id, r] of jobRows) if (!keep.has(id)) { r.el.remove(); jobRows.delete(id); }
}

function dismiss(id) {
  dismissed.add(id);
  renderJobs(lastJobs);
  native({ cmd: 'remove', id }).catch(() => {});
}
function clearFinished() {
  for (const j of lastJobs) if (!isActive(j)) dismissed.add(j.id);
  renderJobs(lastJobs);
  native({ cmd: 'clear' }).catch(() => {});
}

/* ---------- Mac app status ---------- */
function setStatus(text, cls) { const s = $('#app-status'); s.textContent = text; s.className = 'status ' + cls; }

let polling = false;
async function pollNative() {
  if (polling) return;
  polling = true;
  try {
    const r = await native({ cmd: 'status' });
    if (!r || !r.ok) throw new Error((r && r.error) || 'No reply');
    setStatus(r.appRunning ? 'Mac app ready' : 'Mac app not running', r.appRunning ? 'ok' : 'warn');
    // Stable order: newest first by creation time, so running jobs don't jump around as they update.
    renderJobs((r.jobs || []).sort((a, b) => (b.createdAt ?? b.updatedAt) - (a.createdAt ?? a.updatedAt)));
  } catch (e) {
    setStatus('Mac app not reachable', 'bad');
  }
  polling = false;
}

/* ---------- init ---------- */
(async function init() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  ctx.tabId = tab && tab.id;
  try { jobThumbs = (await api.storage.local.get('jobThumbs')).jobThumbs || {}; } catch (e) {}

  $('#found-head').addEventListener('click', () => setCollapsed($('#found-body').hidden === false));
  $('#toggle-hidden').addEventListener('click', () => { ctx.showHidden = !ctx.showHidden; redraw(true); });
  $('#clear-all').addEventListener('click', clearFinished);
  $('#pause').addEventListener('click', () => change({ paused: !settings.paused }));
  $('#quit-app').addEventListener('click', () => native({ cmd: 'quit' }).then(pollNative).catch(() => {}));
  $('#settings-btn').addEventListener('click', () => {
    const opening = $('#settings').hidden;
    $('#settings').hidden = !opening;
    $('#main').hidden = opening;
    $('#settings-btn').textContent = opening ? 'Back' : 'Settings';
  });
  for (const [id, key] of [['set-thumbs', 'thumbs'], ['set-collapse', 'autoCollapse'], ['set-notify', 'notify']]) {
    $('#' + id).addEventListener('change', e => change({ [key]: e.target.checked }));
  }

  await refreshItems().catch(() => {});
  redraw(true);
  pollNative();
  setInterval(() => refreshItems().catch(() => {}), 2000);
  setInterval(pollNative, 900);
})();
