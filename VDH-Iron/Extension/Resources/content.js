/* Content script: reports <video> sources and media URLs seen by the page's own Resource Timing,
   the page title, and one small preview image per page (poster, then a captured frame, then og:image). */
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const isTop = window.top === window;
  const MEDIA = /\.(m3u8|mpd|mp4|m4v|webm|mov)(?:[?#]|$)/i;
  const seen = new Set();
  const pending = new Set();
  let timer = null;
  let thumbRank = 0;          // 3 = poster, 2 = captured frame, 1 = og:image

  const title = () => {
    const og = document.querySelector('meta[property="og:title"]');
    return (og && og.content) || document.title || '';
  };

  function send(urls) {
    try {
      api.runtime.sendMessage({
        type: 'page', urls,
        title: isTop ? title() : undefined,
        pageUrl: isTop ? location.href : undefined
      });
    } catch (e) {}
  }
  function flush() { timer = null; const urls = [...pending]; pending.clear(); send(urls); }
  function schedule() { if (!timer) timer = setTimeout(flush, 400); }

  function add(u) {
    if (!u || typeof u !== 'string' || !/^https?:/i.test(u) || !MEDIA.test(u) || seen.has(u)) return;
    seen.add(u);
    pending.add(u);
    schedule();
  }

  /* ---------- preview image ---------- */
  function sendThumb(thumb, rank) {
    if (!thumb || rank <= thumbRank) return;
    thumbRank = rank;
    try { api.runtime.sendMessage({ type: 'thumb', thumb, rank }); } catch (e) {}
  }
  const absolute = u => { try { return new URL(u, location.href).href; } catch (e) { return ''; } };
  const okUrl = u => /^https?:/i.test(u) && u.length < 2000;

  function findThumbs() {
    if (thumbRank >= 3) return;
    for (const v of document.querySelectorAll('video[poster]')) {
      const u = absolute(v.getAttribute('poster'));
      if (okUrl(u)) { sendThumb(u, 3); return; }
    }
    if (isTop && thumbRank < 1) {
      const m = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
      const u = m && absolute(m.content);
      if (u && okUrl(u)) sendThumb(u, 1);
    }
  }

  function captureFrame(v) {
    if (thumbRank >= 2) return;
    try {
      if (v.readyState < 2 || v.videoWidth < 160) return;
      const w = 240, hgt = Math.round(w * v.videoHeight / v.videoWidth);
      const c = document.createElement('canvas');
      c.width = w; c.height = hgt;
      const g = c.getContext('2d');
      g.drawImage(v, 0, 0, w, hgt);
      const px = g.getImageData(0, 0, w, hgt).data;      // throws when a cross-origin video tainted the canvas
      let sum = 0, n = 0;
      for (let i = 0; i < px.length; i += 400) { sum += px[i] + px[i + 1] + px[i + 2]; n += 3; }
      if (sum / n < 14) return;                           // skip black frames
      sendThumb(c.toDataURL('image/jpeg', 0.6), 2);
    } catch (e) {}
  }

  /* ---------- discovery ---------- */
  function scan() {
    document.querySelectorAll('video, video source').forEach(el => add(el.currentSrc || el.src));
    findThumbs();
  }

  try {
    new PerformanceObserver(list => list.getEntries().forEach(e => add(e.name)))
      .observe({ type: 'resource', buffered: true });
  } catch (e) {}

  document.addEventListener('loadstart', e => {
    if (e.target && e.target.tagName === 'VIDEO') add(e.target.currentSrc || e.target.src);
  }, true);
  document.addEventListener('playing', e => {
    const v = e.target;
    if (v && v.tagName === 'VIDEO' && thumbRank < 2) {
      setTimeout(() => captureFrame(v), 1500);
      setTimeout(() => captureFrame(v), 5000);
    }
  }, true);

  let scanTimer = null;
  const rescan = () => { clearTimeout(scanTimer); scanTimer = setTimeout(() => { scan(); if (isTop) schedule(); }, 500); };
  new MutationObserver(rescan).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'poster'] });
  document.addEventListener('DOMContentLoaded', () => { scan(); schedule(); });
  window.addEventListener('load', () => { scan(); schedule(); });
})();
