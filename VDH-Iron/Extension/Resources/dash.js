/* Lightweight MPEG-DASH manifest reader (regex based, because background contexts have no DOMParser).
   It only reads the first Period. videoIndex/audioIndex are positions among video/audio
   representations in document order, which is how ffmpeg's dash demuxer numbers them for `-map 0:v:N`. */
(function (g) {
  const VDH = (g.VDH = g.VDH || {});
  const attr = (s, n) => { const m = new RegExp('\\b' + n + '="([^"]*)"').exec(s); return m ? m[1] : ''; };

  function isoDuration(s) {
    const m = /T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?/.exec(s || '');
    return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  }

  function frameRate(s) {
    const [n, d] = (s || '').split('/').map(Number);
    return n ? n / (d || 1) : 0;
  }

  VDH.parseMpd = function (text) {
    const head = (/<MPD\b[^>]*>/.exec(text) || [''])[0];
    const live = attr(head, 'type') === 'dynamic';
    const duration = isoDuration(attr(head, 'mediaPresentationDuration'));
    const period = (/<Period\b[\s\S]*?<\/Period>/.exec(text) || [text])[0];
    const drm = /<ContentProtection\b/i.test(period);

    const video = [], audio = [];
    const setRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g;
    let s;
    while ((s = setRe.exec(period))) {
      const sa = s[1], body = s[2];
      const repRe = /<Representation\b([^>]*?)\/?>/g;
      let r;
      while ((r = repRe.exec(body))) {
        const ra = r[1];
        const mime = attr(ra, 'mimeType') || attr(sa, 'mimeType');
        const type = attr(sa, 'contentType') || mime.split('/')[0];
        const rep = {
          bandwidth: +attr(ra, 'bandwidth') || 0,
          width: +(attr(ra, 'width') || attr(sa, 'width')) || 0,
          height: +(attr(ra, 'height') || attr(sa, 'height')) || 0,
          fps: frameRate(attr(ra, 'frameRate') || attr(sa, 'frameRate')),
          codecs: attr(ra, 'codecs') || attr(sa, 'codecs'),
          lang: attr(sa, 'lang')
        };
        if (type === 'video') { rep.videoIndex = video.length; video.push(rep); }
        else if (type === 'audio') { rep.audioIndex = audio.length; audio.push(rep); }
      }
    }

    // Default audio: highest bitrate within the first audio language listed.
    let bestAudio = null;
    for (const a of audio) {
      if (a.lang !== (audio[0] || {}).lang) continue;
      if (!bestAudio || a.bandwidth > bestAudio.bandwidth) bestAudio = a;
    }
    const audioIndex = bestAudio ? bestAudio.audioIndex : null;

    const variants = VDH.dedupeVariants(video).map(v => ({
      videoIndex: v.videoIndex, audioIndex,
      bandwidth: v.bandwidth, height: v.height, width: v.width, codecs: v.codecs, label: v.label
    }));
    return { kind: 'mpd', variants, duration, live, protected: drm };
  };
})(typeof self !== 'undefined' ? self : globalThis);
