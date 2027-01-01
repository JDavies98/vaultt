const { spawn, spawnSync, execFile } = require('child_process'), fs = require('fs'), path = require('path'), crypto = require('crypto'), net = require('./net');
const LOCAL = u => !/^https?:/i.test(u);
const BITMAP = /pgs|dvd_sub|dvb_sub|xsub|hdmv/i;

module.exports = function ({ S, ff, cacheDir, base, log, emit, imgHeaders }) {
  const sessions = new Map(); let enc = null;
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // Pick a hardware H.264 encoder by actually encoding a frame with it, since a listed encoder may have no driver
  function encoder() {
    if (!S.settings.hwEncode) return Promise.resolve('libx264');
    return enc ||= (async () => {
      for (const e of process.platform === 'win32' ? ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf'] : []) {
        const ok = await new Promise(r => execFile(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=1280x720:r=25:d=0.4', '-pix_fmt', 'yuv420p', '-c:v', e, '-f', 'null', '-'], { timeout: 8000, windowsHide: true }, x => r(!x)));
        if (ok) { log('encoder', e); return e; }
      }
      return 'libx264';
    })();
  }
  const encArgs = e => ({ h264_nvenc: ['-preset', 'p4', '-tune', 'll', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-maxrate', '25M', '-bufsize', '50M'], h264_qsv: ['-preset', 'fast', '-global_quality', '21'], h264_amf: ['-quality', 'balanced', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22'], h264_mf: ['-b:v', '12M'], libx264: ['-preset', 'superfast', '-crf', '20', '-tune', 'zerolatency', '-threads', '0'] }[e]);

  function parse(line, I) {
    let m;
    if ((m = line.match(/Duration: (\d+):(\d+):([\d.]+)/))) I.dur = +m[1] * 3600 + +m[2] * 60 + +m[3];
    if ((m = line.match(/^\s*Stream #0:(\d+)(?:\[[^\]]*\])?(?:\((\w+)\))?: (Video|Audio|Subtitle): (\w+)(.*)$/))) {
      const [, , lang, type, codec, rest] = m, o = { codec, lang: lang === 'und' ? '' : lang || '', def: /\(default\)/.test(rest) };
      if (type === 'Video') { if (/attached pic|\bmjpeg\b|\bpng\b/.test(codec + rest)) return; const s = rest.match(/(\d{2,5})x(\d{2,5})/), f = rest.match(/([\d.]+) fps/); I.video.push({ ...o, w: s ? +s[1] : 0, h: s ? +s[2] : 0, fps: f ? +f[1] : 0, ten: /p10|10le/.test(rest), hdr: /smpte2084|arib-std-b67/.test(rest), il: /top first|bottom first|top coded|bottom coded/.test(rest) }); I.last = I.video.at(-1); }
      if (type === 'Audio') { const c = rest.match(/Hz, (mono|stereo|[\d.]+(?:\(\w+\))?|\d+ channels)/); I.audio.push(I.last = { ...o, ch: c ? c[1].replace(/\(.*/, '') : '' }); }
      if (type === 'Subtitle') I.subs.push(I.last = { ...o, bitmap: BITMAP.test(codec) });
    } else if ((m = line.match(/^\s+title\s*: (.+)$/)) && I.last && !I.done) I.last.title = m[1].trim();
  }

  const viaRelay = s => !LOCAL(s.url) && !/m3u8/i.test(s.ext || '') && !/\.m3u8/i.test(s.url);
  function args(s, plan) {
    const a = ['-hide_banner', '-nostdin', '-loglevel', 'info', '-stats_period', '5'], L = LOCAL(s.url), st = S.settings;
    if (!L) { const h = viaRelay(s) ? {} : { ...s.headers }, ua = h['User-Agent'] || net.ua(); delete h['User-Agent']; a.push('-user_agent', ua, '-rw_timeout', '20000000', '-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '4'); if (s.live) a.push('-reconnect_streamed', '1'); if (Object.keys(h).length) a.push('-headers', Object.entries(h).map(([k, v]) => `${k}: ${v}\r\n`).join('')); }
    a.push('-fflags', '+genpts+discardcorrupt', '-err_detect', 'ignore_err', '-analyzeduration', s.live ? '1500000' : '4000000', '-probesize', s.live ? '1500000' : '8000000');
    if (plan.trans) a.push('-hwaccel', 'auto'); else a.push('-noaccurate_seek');
    if (s.start > 0) a.push('-ss', String(s.start));
    a.push('-i', viaRelay(s) ? `${base()}/src/${s.id}` : s.url);
    const v = s.info.video[0] || {}, sub = s.info.subs[plan.sub], burn = plan.trans && sub?.bitmap;
    if (plan.trans) {
      const f = []; if (v.il && st.deinterlace) f.push('bwdif=mode=send_field'); const lim = v.h > 1080 ? 1080 : 0;
      if (v.hdr) f.push(`zscale=w=-2:h=${lim || v.h}:t=linear:npl=100`, 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv'); else if (lim) f.push('scale=-2:1080');
      f.push('format=yuv420p');
      if (burn) a.push('-filter_complex', `[0:v:0][0:s:${plan.sub}]overlay=eof_action=pass[b];[b]${f.join(',')}[v]`, '-map', '[v]'); else a.push('-map', '0:v:0?', '-vf', f.join(','));
      a.push('-c:v', plan.enc, ...encArgs(plan.enc), '-g', '100', '-bf', '0');
    } else a.push('-map', '0:v:0?', '-c:v', 'copy');
    a.push('-map', `0:a:${plan.audio}?`, '-c:a', 'aac', '-b:a', st.audioChannels === 'surround' ? '384k' : '192k', '-ar', '48000');
    if (st.audioChannels !== 'surround') a.push('-ac', '2');
    a.push('-af', 'aresample=async=1000' + (st.normalize ? ',dynaudnorm=f=250:g=15' : ''), '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-max_muxing_queue_size', '2048', '-avoid_negative_ts', 'make_zero', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000', '-f', 'mp4', 'pipe:1');
    if (sub && !sub.bitmap) a.push('-map', `0:s:${plan.sub}`, '-c:s', 'webvtt', '-flush_packets', '1', '-f', 'webvtt', '-method', 'POST', `${base()}/sub/${s.id}`);
    // A copied stream starts on the keyframe before the seek point; this one-frame probe says exactly where
    if (s.start > 0 && !plan.trans) a.push('-map', '0:v:0?', '-c', 'copy', '-frames:v', '1', '-f', 'framecrc', '-method', 'POST', `${base()}/t0/${s.id}`);
    return a;
  }

  const canCopy = (s, v) => !v || v.codec === 'h264' || s.caps[v.codec] || (v.codec === 'vp8' || v.codec === 'vp9');
  async function pump(s, res) {
    const st = S.settings, langs = { en: 'eng', fr: 'fre|fra', de: 'ger|deu', es: 'spa', it: 'ita', pt: 'por', nl: 'dut|nld', pl: 'pol', tr: 'tur', ar: 'ara', sv: 'swe', hi: 'hin' };
    const pick = (list, want) => want ? list.findIndex(x => new RegExp(`^(${langs[want] || want}|${want})$`, 'i').test(x.lang)) : -1;
    let plan = { trans: !!s.trans, audio: s.audio ?? 0, sub: s.sub ?? -1, enc: s.trans ? await encoder() : '' };
    if (s.known) { s.info = s.known; }
    for (let go = 0; go < 3 && !s.dead; go++) {
      const known = s.known || go > 0; if (!known) s.info = { video: [], audio: [], subs: [], dur: 0 };
      const outcome = await new Promise(done => {
        const I = known ? { video: [], audio: [], subs: [], dur: 0 } : s.info; let line = '', sent = false, replanned = false, tail = [];
        const p = s.proc = spawn(ff, args(s, plan), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        const decide = () => {
          I.done = true; if (known) return;
          const n = { ...plan }, v = I.video[0];
          if (s.audio == null) { const i = pick(I.audio, st.audioLang); if (i > 0) n.audio = i; }
          if (s.sub == null && st.subsOn) { const i = pick(I.subs, st.subLang); n.sub = i >= 0 ? i : I.subs.length ? 0 : -1; }
          if (!canCopy(s, v) || (v?.il && st.deinterlace) || I.subs[n.sub]?.bitmap) n.trans = true;
          if (n.audio !== plan.audio || n.sub !== plan.sub || (n.sub >= 0 && I.subs[n.sub]) || n.trans !== plan.trans) { replanned = true; plan = n; p.kill('SIGKILL'); }
        };
        p.stderr.setEncoding('utf8');
        p.stderr.on('data', d => { line += d; const L = line.split(/\r?\n|\r/); line = L.pop(); for (const x of L) { if (!I.done) { if (/^(Stream mapping|Output #0|Press \[q\])/.test(x)) decide(); else parse(x, I); } if (!/^frame=|^\s*$/.test(x)) { tail.push(x); if (tail.length > 14) tail.shift(); if (st.debug) log('ffmpeg', x); } } });
        p.stdout.on('data', c => {
          if (replanned || s.dead) return;
          if (!sent) { sent = true; if (!I.done) decide(); if (replanned) return; res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' }); s.plan = plan; emit('stream', { sid: s.id, ...s.info, last: undefined, audioIdx: plan.audio, subIdx: plan.sub, trans: plan.trans, enc: plan.enc, dur: s.info.dur || s.dur || 0 }); }
          if (!res.write(c)) { p.stdout.pause(); res.once('drain', () => p.stdout.resume()); }
        });
        p.on('error', e => done({ err: 'The video engine could not start: ' + e.message }));
        p.on('close', code => done(replanned ? { again: true } : { sent, code, tail }));
      });
      s.proc = null;
      if (outcome.again) { if (plan.trans) plan.enc = await encoder(); if (!LOCAL(s.url)) await wait(250); continue; }
      if (outcome.sent) { emit('stream-end', { sid: s.id, code: outcome.code }); return res.end(); }
      if (s.dead) return res.end();
      const err = outcome.err || reason(outcome.tail || []); log('play failed', err, (outcome.tail || []).slice(-4).join(' / ')); emit('stream-error', { sid: s.id, error: err });
      if (!res.headersSent) res.writeHead(502); return res.end(err);
    }
    if (!res.headersSent) res.writeHead(502); res.end();
  }
  function reason(t) {
    const x = t.join('\n').replace(/https?:\/\/\S+/g, '').replace(/0x[0-9a-f]+/gi, ''); // addresses can contain digits that look like error codes
    if (/\b40[13]\b|Unauthorized|Forbidden/.test(x)) return 'The provider refused this stream. It may be in use on another device, or not part of your plan.';
    if (/\b404\b/.test(x)) return 'This stream is offline: the server says it does not exist.';
    if (/\b504\b/.test(x)) return 'The stream server can’t be reached.';
    if (/Server returned 5|5XX/.test(x)) return 'The provider’s server had an error with this stream.';
    if (/timed out|timeout/i.test(x)) return 'The stream did not answer in time.';
    if (/resolve|refused|reset|unreachable|Network/i.test(x)) return 'The stream server can’t be reached.';
    if (/Invalid data|could not find codec|does not contain any stream/i.test(x)) return 'The stream sent no playable video. It may be offline.';
    if (/No such file/.test(x)) return 'The file has been moved or deleted.';
    return 'This stream can’t be played right now.';
  }
  function stop(s) { if (!s || s.dead) return; s.dead = true; sessions.delete(s.id); if (s.proc) s.proc.kill('SIGKILL'); s.up?.end(); }

  function create(o) {
    for (const s of [...sessions.values()]) if (s.slot === (o.slot || 'main')) stop(s); // many accounts allow a single connection
    const s = { id: crypto.randomBytes(8).toString('hex'), slot: 'main', caps: {}, info: { video: [], audio: [], subs: [] }, start: 0, ...o }; sessions.set(s.id, s); return s;
  }
  function serve(id, req, res) {
    const s = sessions.get(id); if (!s || s.used) { res.writeHead(410); return res.end(); }
    s.used = true; req.on('close', () => {}); res.on('close', () => stop(s)); pump(s, res).catch(e => { log('pump', e.message); if (!res.headersSent) res.writeHead(500); res.end(); });
  }
  const cueTime = t => t.split(':').reduce((a, b) => a * 60 + parseFloat(b), 0);
  function subs(id, req, res) {
    const s = sessions.get(id); let buf = ''; req.setEncoding('utf8');
    const eat = end => { buf = buf.replace(/\r/g, ''); let i; while ((i = buf.indexOf('\n\n')) >= 0 || (end && buf.trim())) { const b = i >= 0 ? buf.slice(0, i) : buf; buf = i >= 0 ? buf.slice(i + 2) : ''; const m = b.match(/([\d:.]+) --> ([\d:.]+).*\n([\s\S]+)/); if (m && s) emit('cue', { sid: id, a: cueTime(m[1]), b: cueTime(m[2]), t: m[3].trim() }); if (i < 0) break; } if (/-->[^\n]*\n[^\n]+[\s\S]*\n$/.test(buf)) { const b = buf; buf = ''; const m = b.match(/([\d:.]+) --> ([\d:.]+).*\n([\s\S]+)/); if (m && s) emit('cue', { sid: id, a: cueTime(m[1]), b: cueTime(m[2]), t: m[3].trim() }); } };
    req.on('data', d => { buf += d; eat(); }); req.on('end', () => { eat(true); res.end(); }); req.on('error', () => {});
  }
  function t0(id, req, res) {
    const s = sessions.get(id); let b = ''; req.on('data', d => b += d); req.on('error', () => {});
    req.on('end', () => { res.end(); const tb = b.match(/#tb 0: (\d+)\/(\d+)/), row = b.match(/^0,\s*(-?\d+),\s*(-?\d+)/m); if (s && tb && row) emit('t0', { sid: id, off: +row[2] * +tb[1] / +tb[2] }); });
  }

  // ---- pass-through with range support, used by the built-in engine and by local files
  const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', ts: 'video/mp2t', mov: 'video/quicktime' };
  function file(p, req, res) {
    let st; try { st = fs.statSync(p); } catch { res.writeHead(404); return res.end(); }
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ''); let a = 0, b = st.size - 1;
    if (m) { a = m[1] ? +m[1] : st.size - +m[2]; b = m[1] && m[2] ? Math.min(+m[2], b) : b; } if (a > b) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(m ? 206 : 200, { 'Content-Type': MIME[path.extname(p).slice(1).toLowerCase()] || 'application/octet-stream', 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${a}-${b}/${st.size}` } : {}) });
    const r = fs.createReadStream(p, { start: a, end: b }); r.pipe(res); res.on('close', () => r.destroy()); r.on('error', () => res.destroy());
  }
  async function raw(id, u, req, res) {
    const s = sessions.get(id); if (!s) { res.writeHead(410); return res.end(); }
    const url = u || s.url; if (LOCAL(url)) return u ? (res.writeHead(403), res.end()) : file(s.url, req, res);
    if (!u && s.ext && !/m3u8?/i.test(s.ext)) return relay(id, req, res); // keep to one connection here too
    const ac = new AbortController(); res.on('close', () => ac.abort());
    try {
      const r = await net.open(url, { headers: { ...s.headers, ...(req.headers.range ? { Range: req.headers.range } : {}) }, signal: ac.signal, timeout: 20000 });
      const ct = r.headers['content-type'] || '', h = { 'Cache-Control': 'no-store' };
      if (r.statusCode < 400 && (/mpegurl/i.test(ct) || /\.m3u8?(\?|$)/i.test(r.finalUrl))) {
        let t = ''; for await (const c of net.decoded(r)) t += c;
        const wrap = x => `${base()}/raw/${id}?u=${encodeURIComponent(new URL(x, r.finalUrl).href)}`;
        t = t.split(/\r?\n/).map(l => !l ? l : l[0] === '#' ? l.replace(/URI="([^"]+)"/g, (m, x) => /^data:/.test(x) ? m : `URI="${wrap(x)}"`) : wrap(l.trim())).join('\n');
        res.writeHead(200, { ...h, 'Content-Type': 'application/vnd.apple.mpegurl' }); return res.end(t);
      }
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (r.headers[k]) h[k] = r.headers[k];
      res.writeHead(r.statusCode, h); r.pipe(res); r.on('error', () => res.destroy()); r.on('aborted', () => res.destroy());
    } catch (e) { if (!res.headersSent) { res.writeHead(502); res.end(e.message); } else res.destroy(); }
  }

  // ---- relay between the provider and FFmpeg. Guarantees one provider connection at a time: a seek closes the old
  // connection before opening the new one, and a refusal right after closing is retried while the provider catches up.
  let lastClose = 0;
  async function relay(id, req, res) {
    const s = sessions.get(id); if (!s) { res.writeHead(410); return res.end(); }
    if (s.up) { const u = s.up; s.up = null; u.end(); await wait(60); }
    const ac = new AbortController(); let up = null, over = false; const me = s.up = { end() { if (over) return; over = true; ac.abort(); up?.destroy(); lastClose = Date.now(); } };
    res.on('close', () => { me.end(); if (s.up === me) s.up = null; });
    try {
      for (let i = 0; ; i++) {
        up = await net.open(s.url, { headers: { ...s.headers, ...(req.headers.range ? { Range: req.headers.range } : {}) }, signal: ac.signal, timeout: 20000 });
        if ([401, 403, 423, 429, 458, 503].includes(up.statusCode) && i < 5 && Date.now() - lastClose < 6000) { up.resume(); await wait(350 + i * 250); if (over) return; continue; } break;
      }
      if (over) return up.destroy();
      if (up.statusCode < 400 && (/mpegurl/i.test(up.headers['content-type'] || '') || /\.m3u8(\?|$)/i.test(up.finalUrl))) { const to = up.finalUrl; me.end(); res.writeHead(302, { Location: to }); return res.end(); }
      const h = {}; for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (up.headers[k]) h[k] = up.headers[k];
      res.writeHead(up.statusCode, h); up.pipe(res); up.on('error', () => res.destroy()); up.on('aborted', () => res.destroy());
    } catch (e) { if (over) return res.destroy(); log('relay', e.message); if (!res.headersSent) { res.writeHead(504); res.end(); } else res.destroy(); }
  }

  // ---- posters and logos, cached on disk
  const idir = path.join(cacheDir, 'img'); fs.mkdirSync(idir, { recursive: true });
  let slots = 24; const queue = [], bad = new Map(), inflight = new Map();
  const slot = () => slots > 0 ? (slots--, Promise.resolve()) : new Promise(r => queue.push(r)), free = () => queue.length ? queue.pop()() : slots++;
  const sniff = b => b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x89 ? 'image/png' : b.subarray(0, 3).toString() === 'GIF' ? 'image/gif' : b.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : b.subarray(4, 12).toString().startsWith('ftypavif') ? 'image/avif' : /^\s*(<\?xml|<svg)/.test(b.subarray(0, 200).toString()) ? 'image/svg+xml' : '';
  async function img(u, req, res) {
    const f = path.join(idir, crypto.createHash('sha1').update(u).digest('hex'));
    const send = b => { res.writeHead(200, { 'Content-Type': sniff(b), 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }); res.end(b); };
    const fail = () => { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); };
    try { const b = await fs.promises.readFile(f); return send(b); } catch {}
    if (Date.now() - (bad.get(u) || 0) < 6e5 || !/^https?:/i.test(u)) return fail();
    try {
      if (!inflight.has(u)) inflight.set(u, (async () => {
        await slot(); try { const r = await net.open(u, { timeout: 12000, headers: imgHeaders(u) }); if (r.statusCode >= 400) { r.resume(); throw 0; } const c = []; let n = 0; for await (const x of net.decoded(r)) { c.push(x); if ((n += x.length) > 12e6) { r.destroy(); throw 0; } } const b = Buffer.concat(c); if (!sniff(b)) throw 0; fs.promises.writeFile(f, b).catch(() => {}); return b; } finally { free(); }
      })().finally(() => inflight.delete(u)));
      send(await inflight.get(u));
    } catch { bad.set(u, Date.now()); fail(); }
  }
  async function cacheSize() { let n = 0; for (const f of await fs.promises.readdir(idir)) n += (await fs.promises.stat(path.join(idir, f)).catch(() => ({ size: 0 }))).size; return n; }
  async function cacheClear() { for (const f of await fs.promises.readdir(idir)) await fs.promises.unlink(path.join(idir, f)).catch(() => {}); bad.clear(); }
  async function prune(max = 800e6) { const L = []; for (const f of await fs.promises.readdir(idir)) { const p = path.join(idir, f), s = await fs.promises.stat(p).catch(() => 0); if (s) L.push([p, s.size, s.mtimeMs]); } let n = L.reduce((a, x) => a + x[1], 0); for (const x of L.sort((a, b) => a[2] - b[2])) { if (n < max) break; await fs.promises.unlink(x[0]).catch(() => {}); n -= x[1]; } }
  return { create, stop, stopSlot: k => { for (const s of [...sessions.values()]) if (s.slot === k) stop(s); }, serve, relay, subs, t0, raw, img, file, cacheSize, cacheClear, prune, encoder, resetEncoder: () => { enc = null; }, get: id => sessions.get(id), reason };
};
