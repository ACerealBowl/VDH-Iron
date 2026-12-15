/* Background (non-persistent) script: detects media per tab, parses manifests, keeps the toolbar badge.
   Per-tab state lives in storage.session because Safari unloads this script when idle. */
const api = globalThis.browser ?? globalThis.chrome;
const store = api.storage.session ?? api.storage.local;

const AD_HOST = /(doubleclick|googlesyndication|googleadservices|imasdk|adservice|adsystem|adnxs|moatads|freewheel|pubmatic|rubiconproject|serving-sys|innovid|spotxchange|2mdn|adform|smartadserver|teads|criteo)\./i;
const AD_PATH = /(\/ads?\/|\/adserver|\/vast[\/.?]|\/vmap|\/preroll|\/midroll|[?&]ad_?(unit|type|id)=)/i;
const NOT_MEDIA = /\.(ts|m4s|m4f|aac|cmfv|cmfa|cmft|vtt|webvtt|srt|key|jpe?g|png|gif|webp|svg|ico|js|css|json)$/i;
const INIT_SEGMENT = /(^|[\/_.-])(init|header)[^\/]*\.mp4$/i;
const QUICK = /\.(m3u8|mpd|mp4|m4v|webm|mov)(?:[?#]|$)/i;
const VOLATILE = /^(token|expires?|exp|e|st|sig|signature|hmac|hdnts?|hdnea|policy|key-pair-id|x-amz-.*|auth.*|t|ts|time|_|rnd|random|cb|nocache|session.*|sid|range|bytestart|byteend)$/i;
const MIN_FILE_BYTES = 300 * 1024;
const MIN_DURATION = 30;

/* User settings (popup > Settings), remembered across restarts of this non-persistent script */
const DEFAULTS = { thumbs: true, autoCollapse: false, notify: true, paused: false };
let settingsCache = null;
async function getSettings() {
  if (!settingsCache) {
    try { settingsCache = { ...DEFAULTS, ...((await api.storage.local.get('settings')).settings || {}) }; }
    catch (e) { settingsCache = { ...DEFAULTS }; }
  }
  return settingsCache;
}
async function setSettings(patch) {
  settingsCache = { ...(await getSettings()), ...patch };
  try { await api.storage.local.set({ settings: settingsCache }); } catch (e) {}
  return settingsCache;
}

/* ---------- state ---------- */
const tabs = new Map();
let chain = Promise.resolve();
function locked(fn) {               // serialise all state changes (events can interleave across awaits)
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}
async function getTab(id) {
  if (tabs.has(id)) return tabs.get(id);
  const k = 'tab:' + id;
  let t;
  try { t = (await store.get(k))[k]; } catch (e) {}
  t = t || { id, items: {}, claimed: [], title: '', pageUrl: '' };
  tabs.set(id, t);
  return t;
}
const persist = t => Promise.resolve(store.set({ ['tab:' + t.id]: t })).catch(() => {});

/* ---------- classification ---------- */
function classify(url, contentType) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const p = u.pathname.toLowerCase(), ct = (contentType || '').toLowerCase();
  if (p.endsWith('.m3u8') || /mpegurl/.test(ct)) return 'hls';
  if (p.endsWith('.mpd') || /dash\+xml/.test(ct)) return 'dash';
  if (NOT_MEDIA.test(p) || INIT_SEGMENT.test(p)) return null;
  if (/\.(mp4|m4v|webm|mov)$/.test(p) || /^video\/(mp4|webm|quicktime|x-m4v)/.test(ct)) return 'file';
  return null;
}

// Identity of a stream ignoring rotating tokens and byte-range parameters.
function stableKey(url) {
  const u = new URL(url);
  const keep = [...u.searchParams].filter(([k]) => !VOLATILE.test(k)).sort(([a], [b]) => (a < b ? -1 : 1));
  return u.origin + u.pathname + (keep.length ? '?' + new URLSearchParams(keep) : '');
}
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function suspects(it) {
  const r = [];
  try {
    const u = new URL(it.url);
    if (AD_HOST.test(u.hostname) || AD_PATH.test(u.pathname + u.search)) r.push('ad');
  } catch (e) {}
  if (it.size && it.size < MIN_FILE_BYTES) r.push('tiny');
  if (it.duration && it.duration < MIN_DURATION && !it.live) r.push('short');
  return r;
}

function refreshBadge(t) {
  const n = Object.values(t.items).filter(i => !suspects(i).length).length;
  try {
    api.action.setBadgeText({ tabId: t.id, text: n ? String(n) : '' });
    api.action.setBadgeBackgroundColor({ tabId: t.id, color: '#0f766e' });
  } catch (e) {}
}

/* ---------- ingest ---------- */
async function ingest(tabId, url, info = {}) {
  if (!(tabId >= 0) || !url || (await getSettings()).paused) return;
  const kind = classify(url, info.contentType);
  if (!kind) return;
  const key = stableKey(url);
  let analyse = false;
  await locked(async () => {
    const t = await getTab(tabId);
    if (t.claimed.includes(key)) return;                  // media playlist already owned by a master
    let it = t.items[key], changed = false;
    if (!it) {
      it = t.items[key] = { id: hash(key), key, kind, url, added: Date.now(), variants: [], parsed: false };
      analyse = kind !== 'file';
      changed = true;
    }
    if (it.url !== url) { it.url = url; changed = true; }
    if (info.size > (it.size || 0)) { it.size = info.size; changed = true; }
    if (changed) { await persist(t); refreshBadge(t); }
  });
  if (analyse) analyseManifest(tabId, key, kind, url);
}

async function fetchText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { credentials: 'include', cache: 'no-store', signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (await r.text()).slice(0, 4e6);
  } finally { clearTimeout(timer); }
}

async function analyseManifest(tabId, key, kind, url) {
  let info = {}, claim = [];
  try {
    const text = await fetchText(url);
    if (kind === 'hls') {
      const p = VDH.parseHls(text, url);
      if (p && p.kind === 'master' && p.variants.length) {
        p.variants.forEach((v, i) => (v.id = 'v' + i));
        claim = p.allUrls.map(stableKey);
        info = { parsed: true, variants: p.variants, protected: p.protected };
        try {                                              // peek at one media playlist for duration / live / key type
          const m = VDH.parseHls(await fetchText(p.variants[0].url), p.variants[0].url);
          if (m && m.kind === 'media') Object.assign(info, { duration: m.duration, live: m.live, protected: info.protected || m.protected });
        } catch (e) {}
      } else if (p && p.kind === 'media') {
        info = { parsed: true, duration: p.duration, live: p.live, protected: p.protected };
      }
    } else {
      const p = VDH.parseMpd(text);
      p.variants.forEach((v, i) => (v.id = 'v' + i));
      info = { parsed: true, variants: p.variants, duration: p.duration, live: p.live, protected: p.protected };
    }
  } catch (e) { /* unparsed: the popup offers "Best available" */ }

  await locked(async () => {
    const t = await getTab(tabId);
    const it = t.items[key];
    if (!it) return;
    Object.assign(it, info);
    for (const k of claim) {
      if (!t.claimed.includes(k)) t.claimed.push(k);
      if (k !== key) delete t.items[k];
    }
    await persist(t);
    refreshBadge(t);
  });
}

/* ---------- popup API ---------- */
async function getItems(tabId) {
  const t = await locked(() => getTab(tabId));
  let tab = null;
  try { tab = await api.tabs.get(tabId); } catch (e) {}
  const items = Object.values(t.items)
    .map(it => ({ ...it, suspect: suspects(it) }))
    .sort((a, b) => b.added - a.added);
  const settings = await getSettings();
  return {
    settings,
    thumb: settings.thumbs ? (t.thumb || '') : '',
    title: t.title || (tab && tab.title) || '',
    pageUrl: t.pageUrl || (tab && tab.url) || '',
    userAgent: navigator.userAgent,
    items
  };
}

api.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg) return false;
  if (msg.type === 'page') {
    const tabId = sender.tab && sender.tab.id;
    if (!(tabId >= 0)) return false;
    (async () => {
      if (msg.title || msg.pageUrl) {
        await locked(async () => {
          const t = await getTab(tabId);
          if (msg.title) t.title = msg.title;
          if (msg.pageUrl) t.pageUrl = msg.pageUrl;
          await persist(t);
        });
      }
      for (const u of msg.urls || []) await ingest(tabId, u);
    })();
    return false;
  }
  if (msg.type === 'getItems') { getItems(msg.tabId).then(respond); return true; }
  if (msg.type === 'getSettings') { getSettings().then(respond); return true; }
  if (msg.type === 'setSettings') { setSettings(msg.patch || {}).then(respond); return true; }
  if (msg.type === 'thumb') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId >= 0 && typeof msg.thumb === 'string' && msg.thumb.length < 60000) {
      (async () => {
        if (!(await getSettings()).thumbs) return;
        await locked(async () => {
          const t = await getTab(tabId);
          if ((msg.rank || 0) > (t.thumbRank || 0)) { t.thumb = msg.thumb; t.thumbRank = msg.rank; await persist(t); }
        });
      })();
    }
    return false;
  }
  return false;
});

/* ---------- network interception (listeners must be registered synchronously) ---------- */
if (api.webRequest) {
  api.webRequest.onBeforeRequest.addListener(d => {
    if (d.type === 'main_frame') {                          // new page in this tab: forget the old one
      locked(async () => {
        tabs.delete(d.tabId);
        try { await store.remove('tab:' + d.tabId); } catch (e) {}
        try { api.action.setBadgeText({ tabId: d.tabId, text: '' }); } catch (e) {}
      });
      return;
    }
    if (QUICK.test(d.url)) ingest(d.tabId, d.url);
  }, { urls: ['<all_urls>'] });

  api.webRequest.onHeadersReceived.addListener(d => {
    const h = {};
    for (const x of d.responseHeaders || []) h[x.name.toLowerCase()] = x.value;
    const ct = h['content-type'] || '';
    if (!QUICK.test(d.url) && !/video\/|mpegurl|dash\+xml/i.test(ct)) return;
    let size = 0;
    const range = /\/(\d+)\s*$/.exec(h['content-range'] || '');
    if (range) size = +range[1];
    else if (d.statusCode !== 206) size = +h['content-length'] || 0;
    ingest(d.tabId, d.url, { contentType: ct, size });
  }, { urls: ['<all_urls>'] }, ['responseHeaders']);
}

api.tabs.onRemoved.addListener(id => locked(async () => {
  tabs.delete(id);
  try { await store.remove('tab:' + id); } catch (e) {}
}));
