// Playback engines behind one small interface.
import Hls from 'hls.js/light';
import mpegts from 'mpegts.js';
const ok = c => { try { return MediaSource.isTypeSupported(`video/mp4; codecs="${c}"`); } catch { return false; } };
export const caps = () => ({ hevc: ok('hev1.1.6.L120.90') && ok('hvc1.2.4.L153.B0'), av1: ok('av01.0.08M.08'), h264: true });

// Reads the first fragment header to learn the exact codec strings MediaSource needs
export function codecsOf(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), hex = x => x.toString(16).padStart(2, '0'), at = s => { const c = [...s].map(x => x.charCodeAt(0)); outer: for (let i = 0; i < b.length - 4; i++) { for (let j = 0; j < 4; j++) if (b[i + j] !== c[j]) continue outer; return i; } return -1; };
  const out = []; let i;
  if ((i = at('avcC')) > 0) out.push(`avc1.${hex(b[i + 5])}${hex(b[i + 6])}${hex(b[i + 7])}`);
  else if ((i = at('hvcC')) > 0) { const g = b[i + 5], sp = ['', 'A', 'B', 'C'][g >> 6], tier = g & 32 ? 'H' : 'L', prof = g & 31; let f = dv.getUint32(i + 6), r = 0; for (let k = 0; k < 32; k++) { r = (r << 1 | f & 1) >>> 0; f >>>= 1; } const cons = []; for (let k = 0; k < 6; k++) cons.push(b[i + 10 + k]); while (cons.length && !cons.at(-1)) cons.pop(); out.push(`${at('hvc1') > 0 ? 'hvc1' : 'hev1'}.${sp}${prof}.${r.toString(16).toUpperCase()}.${tier}${b[i + 16]}${cons.map(x => '.' + x.toString(16).toUpperCase()).join('')}`); }
  else if ((i = at('av1C')) > 0) { const p = b[i + 5] >> 5, l = b[i + 5] & 31, t = b[i + 6] >> 7, hb = b[i + 6] >> 6 & 1; out.push(`av01.${p}.${String(l).padStart(2, '0')}${t ? 'H' : 'M'}.${hb ? '10' : '08'}`); }
  else if ((i = at('vpcC')) > 0) out.push(`vp09.${String(b[i + 8]).padStart(2, '0')}.${String(b[i + 9]).padStart(2, '0')}.${String(b[i + 10] >> 4).padStart(2, '0')}`);
  if (at('mp4a') > 0) out.push('mp4a.40.2');
  return out;
}
const moovEnd = b => { let p = 0; const dv = new DataView(b.buffer, b.byteOffset, b.byteLength); while (p + 8 <= b.length) { const n = dv.getUint32(p), t = String.fromCharCode(...b.subarray(p + 4, p + 8)); if (t === 'moov') return p + n <= b.length ? p + n : 0; if (n < 8) return 0; p += n; } return 0; };

export class FFEngine { // our local converter -> MediaSource
  constructor(video, url, { live, onError, onEnd }) {
    this.v = video; this.dead = false; this.live = live; this.ac = new AbortController(); this.ms = new MediaSource(); this.src = URL.createObjectURL(this.ms); video.src = this.src;
    this.ms.addEventListener('sourceopen', () => this.run(url).catch(e => { if (!this.dead) onError(e); }), { once: true }); this.onEnd = onEnd;
  }
  async run(url) {
    URL.revokeObjectURL(this.src); const r = await fetch(url, { signal: this.ac.signal }); if (!r.ok) throw Object.assign(new Error('engine'), { why: await r.text() }); const rd = r.body.getReader(); let head = new Uint8Array(0), sb = null;
    const settle = () => new Promise(ok => { if (!sb.updating) return ok(); sb.addEventListener('updateend', ok, { once: true }); });
    for (;;) {
      const { done, value } = await rd.read(); if (this.dead) return; if (done) break;
      let c = value;
      if (!sb) { const n = new Uint8Array(head.length + c.length); n.set(head); n.set(c, head.length); head = n; if (!moovEnd(head)) continue; const cs = codecsOf(head.subarray(0, moovEnd(head))), mime = `video/mp4; codecs="${cs.join(',')}"`; if (!cs.length || !MediaSource.isTypeSupported(mime)) throw Object.assign(new Error('codec'), { codec: true }); sb = this.sb = this.ms.addSourceBuffer(mime); c = head; }
      for (let t = 0; ; t++) {
        await settle(); if (this.dead) return;
        try { sb.appendBuffer(c); await settle(); break; } catch (e) { if (e.name !== 'QuotaExceededError' || t > 200) throw e; await this.evict(8); await new Promise(r => setTimeout(r, 300)); if (this.dead) return; }
      }
      if (this.v.error) return;
      const b = this.v.buffered; if (b.length && b.start(0) > 0.01 && this.v.currentTime < b.start(0)) this.v.currentTime = b.start(0) + .01;
      if (this.v.currentTime > 150) await this.evict(90);
      while (!this.dead && this.ahead() > (this.live ? 240 : 75)) await new Promise(r => setTimeout(r, 250));
    }
    if (sb) await settle(); if (this.ms.readyState === 'open') try { this.ms.endOfStream(); } catch {} this.finished = true; this.onEnd?.();
  }
  async evict(keep) { const s = this.sb, to = this.v.currentTime - keep; if (s && to > 0 && s.buffered.length && s.buffered.start(0) < to - 5 && !s.updating) { s.remove(0, to); await new Promise(r => s.addEventListener('updateend', r, { once: true })); } }
  ahead() { const b = this.v.buffered, t = this.v.currentTime; for (let i = 0; i < b.length; i++) if (t >= b.start(i) - .3 && t <= b.end(i) + .1) return b.end(i) - t; return 0; }
  canSeek(t) { const b = this.v.buffered; for (let i = 0; i < b.length; i++) if (t >= b.start(i) && t < b.end(i) - .3) return true; return false; }
  destroy() { this.dead = true; this.ac.abort(); }
}
export class NativeEngine { // Chromium's own decoders
  constructor(video, url, { live, ext, onError, onEnd }) {
    this.v = video; this.live = live; this.finished = false; const hls = /m3u8/i.test(ext), ts = !hls && (ext === 'ts' || (live && !['mp4', 'webm', 'mkv'].includes(ext)));
    if (hls) { this.h = new Hls({ enableWorker: true, backBufferLength: 60, maxBufferLength: 40 }); let tries = 0; this.h.on(Hls.Events.ERROR, (e, d) => { if (!d.fatal) return; if (d.type === Hls.ErrorTypes.MEDIA_ERROR && tries++ < 2) this.h.recoverMediaError(); else onError(new Error('hls')); }); this.h.loadSource(url); this.h.attachMedia(video); }
    else if (ts) { mpegts.LoggingControl.enableAll = false; this.m = mpegts.createPlayer({ type: 'mpegts', isLive: live, url }, { enableWorker: false, lazyLoad: false, autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 120, autoCleanupMinBackwardDuration: 60 }); this.m.on(mpegts.Events.ERROR, () => onError(new Error('ts'))); this.m.attachMediaElement(video); this.m.load(); }
    else video.src = url;
    this.end = () => { this.finished = true; onEnd?.(); }; video.addEventListener('ended', this.end);
  }
  ahead() { return FFEngine.prototype.ahead.call(this); }
  canSeek() { return !this.live; }
  destroy() { this.v.removeEventListener('ended', this.end); this.h?.destroy(); if (this.m) { try { this.m.pause(); this.m.unload(); this.m.detachMediaElement(); } catch {} const m = this.m; setTimeout(() => { try { m.destroy(); } catch {} }, 1500); } }
}
export function parseSubs(t) { // .srt and .vtt
  const tm = s => s.trim().replace(',', '.').split(':').reduce((a, b) => a * 60 + parseFloat(b), 0), out = [];
  for (const b of t.replace(/^\ufeff/, '').replace(/\r/g, '').split(/\n\s*\n/)) { const m = b.match(/((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)[^\n]*\n([\s\S]+)/); if (m) out.push({ a: tm(m[1]), b: tm(m[2]), t: m[3].trim() }); } return out;
}
