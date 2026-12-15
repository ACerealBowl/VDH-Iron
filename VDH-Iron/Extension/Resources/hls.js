/* HLS playlist parsing and variant de-duplication.
   Plain script (no modules) so it can be listed in manifest background.scripts. */
(function (g) {
  const VDH = (g.VDH = g.VDH || {});

  function attrs(line) {
    const out = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    const body = line.slice(line.indexOf(':') + 1);
    let m;
    while ((m = re.exec(body))) out[m[1]] = m[2].replace(/^"|"$/g, '');
    return out;
  }

  function abs(u, base) {
    try { return new URL(u, base).href; } catch (e) { return null; }
  }

  // AES-128 with an "identity" key is the standard, non-DRM case that ffmpeg can decrypt.
  // SAMPLE-AES and non-identity key formats (FairPlay, Widevine, PlayReady) need a license.
  function isProtectedKey(a) {
    const method = (a.METHOD || 'NONE').toUpperCase();
    if (method === 'NONE') return false;
    if (method !== 'AES-128') return true;
    return (a.KEYFORMAT || 'identity').toLowerCase() !== 'identity';
  }

  VDH.qualityLabel = function (v) {
    if (v.height) return v.height + 'p' + (v.fps > 30 ? Math.round(v.fps) : '');
    return v.bandwidth ? (v.bandwidth / 1e6).toFixed(1) + ' Mbps' : 'Auto';
  };

  function better(a, b) {
    const av = /avc1/.test(a.codecs || ''), bv = /avc1/.test(b.codecs || '');
    if (av !== bv) return av;                 // prefer H.264: plays everywhere and muxes cleanly into MP4
    return a.bandwidth > b.bandwidth;
  }

  /** One entry per resolution (frame-rate class), best first, with display labels. */
  VDH.dedupeVariants = function (list) {
    const best = new Map();
    for (const v of list) {
      const k = v.height
        ? 'h' + v.height + 'f' + (v.fps > 30 ? 60 : 30)
        : 'b' + Math.round((v.bandwidth || 0) / 2e5);
      const cur = best.get(k);
      if (!cur || better(v, cur)) best.set(k, v);
    }
    const out = [...best.values()].sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    out.forEach(v => (v.label = VDH.qualityLabel(v)));
    return out;
  };

  function parseMaster(lines, base) {
    const variants = [], audio = {}, allUrls = [];
    let drm = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('#EXT-X-MEDIA:')) {
        const a = attrs(l);
        if (a.TYPE === 'AUDIO' && a.URI) {
          const url = abs(a.URI, base);
          if (!url) continue;
          allUrls.push(url);
          (audio[a['GROUP-ID']] = audio[a['GROUP-ID']] || []).push({ url, def: a.DEFAULT === 'YES' });
        }
      } else if (l.startsWith('#EXT-X-SESSION-KEY:')) {
        if (isProtectedKey(attrs(l))) drm = true;
      } else if (l.startsWith('#EXT-X-STREAM-INF:')) {
        const a = attrs(l);
        let j = i + 1;
        while (j < lines.length && lines[j].startsWith('#')) j++;
        const url = lines[j] && abs(lines[j], base);
        if (!url) continue;
        allUrls.push(url);
        const [w, h] = (a.RESOLUTION || '').split('x').map(Number);
        const group = a.AUDIO && audio[a.AUDIO];
        variants.push({
          url,
          audioUrl: group ? (group.find(x => x.def) || group[0]).url : null,
          bandwidth: +a.BANDWIDTH || +a['AVERAGE-BANDWIDTH'] || 0,
          width: w || 0, height: h || 0,
          fps: +a['FRAME-RATE'] || 0,
          codecs: a.CODECS || ''
        });
      }
    }
    return { kind: 'master', variants: VDH.dedupeVariants(variants), allUrls, protected: drm };
  }

  function parseMedia(lines) {
    let duration = 0, endlist = false, drm = false;
    for (const l of lines) {
      if (l.startsWith('#EXTINF:')) duration += parseFloat(l.slice(8)) || 0;
      else if (l.startsWith('#EXT-X-ENDLIST')) endlist = true;
      else if (l.startsWith('#EXT-X-KEY:') && isProtectedKey(attrs(l))) drm = true;
    }
    return { kind: 'media', duration, live: !endlist, protected: drm };
  }

  VDH.parseHls = function (text, base) {
    text = text.replace(/^\uFEFF/, '');
    if (!text.startsWith('#EXTM3U')) return null;
    const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    return lines.some(l => l.startsWith('#EXT-X-STREAM-INF')) ? parseMaster(lines, base) : parseMedia(lines);
  };
})(typeof self !== 'undefined' ? self : globalThis);
