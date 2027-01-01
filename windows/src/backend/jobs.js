// Downloads (resumable) and recordings (scheduled or live)
const fs = require('fs'), path = require('path'), { spawn } = require('child_process'), net = require('./net');
module.exports = function ({ S, ff, src, log, emit, dirs, reason, item }) {
  const act = new Map(); const now = () => Math.floor(Date.now() / 1000);
  const safe = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120).replace(/^(con|prn|aux|nul|com\d|lpt\d)$/i, '_$1') || 'video';
  const set = (id, o) => { const k = Object.keys(o); S.run(`UPDATE jobs SET ${k.map(x => x + '=?').join(',')} WHERE id=?`, ...Object.values(o), id); emit('jobs', { id, ...o }); };
  const free = p => { const e = path.extname(p), b = p.slice(0, -e.length); let q = p, i = 2; while (fs.existsSync(q) || fs.existsSync(q + '.part') || S.get('SELECT 1 x FROM jobs WHERE file=?', q)) q = `${b} (${i++})${e}`; return q; };
  const get = id => S.get('SELECT * FROM jobs WHERE id=?', id);
  const dir = k => { const d = S.settings[k + 'Dir'] || path.join(dirs.videos, 'Vaultt', k === 'record' ? 'Recordings' : 'Downloads'); fs.mkdirSync(d, { recursive: true }); return d; };

  async function download(key, ep, label) {
    const it = item(key); const ex = S.get("SELECT * FROM jobs WHERE type='download' AND key=? AND ep=? AND state<>'error'", key, ep || ''); if (ex) return ex.id;
    const r = await src.resolve(it, ep), id = S.id(), hls = /m3u8/i.test(r.ext), title = it.title + (it.year ? ` (${it.year})` : '');
    const file = free(path.join(dir('download'), safe(title + (label ? ' ' + label : '')) + '.' + (hls ? 'mkv' : r.ext || 'mp4')));
    S.run('INSERT INTO jobs(id,type,key,ep,title,sub,logo,file,state,ts) VALUES(?,?,?,?,?,?,?,?,?,?)', id, 'download', key, ep || '', it.title, label || String(it.year || ''), it.logo, file, 'queued', Date.now());
    emit('jobs', { id }); next(); return id;
  }
  function next() { if ([...act.values()].some(a => a.type === 'download')) return; const j = S.get("SELECT * FROM jobs WHERE type='download' AND state='queued' ORDER BY ts"); if (j) run(j); }
  async function run(j) {
    const a = { type: 'download', ac: new AbortController() }; act.set(j.id, a); set(j.id, { state: 'active', error: '' });
    try {
      const r = await src.resolve(item(j.key), j.ep), part = j.file + '.part';
      if (/m3u8/i.test(r.ext)) await grab(j, a, r, 0);
      else for (let t = 0; ; t++) {
        let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
        try {
          const res = await net.open(r.url, { headers: { ...r.headers, ...(have ? { Range: `bytes=${have}-` } : {}) }, signal: a.ac.signal });
          if (res.statusCode === 416 && have) { res.resume(); break; }
          if (res.statusCode >= 400) { res.resume(); throw Object.assign(new Error(net.httpMsg(res.statusCode)), { fatal: res.statusCode < 500 }); }
          if (/text\/html/.test(res.headers['content-type'] || '')) { res.resume(); throw Object.assign(new Error('The server sent a web page instead of a video'), { fatal: true }); }
          if (res.statusCode !== 206) have = 0; const total = have + (+res.headers['content-length'] || 0);
          const w = fs.createWriteStream(part, { flags: have ? 'a' : 'w' }); let n = have, last = 0, ln = have;
          await new Promise((ok, no) => {
            res.on('data', c => { n += c.length; const t = Date.now(); if (t - last > 500) { S.run('UPDATE jobs SET done=?,total=? WHERE id=?', n, total, j.id); emit('jobs', { id: j.id, done: n, total, speed: last ? (n - ln) / (t - last) * 1000 : 0 }); last = t; ln = n; } });
            res.on('aborted', () => no(new Error('The connection dropped'))); res.on('error', no); w.on('error', e => no(Object.assign(e.code === 'ENOSPC' ? new Error('The disk is full') : e, { fatal: true }))); w.on('close', () => { if (w.writableFinished) ok(); }); res.pipe(w); a.ac.signal.addEventListener('abort', () => { w.destroy(); no(new Error('Cancelled')); });
          });
          if (total && n < total) throw new Error('The connection dropped');
          set(j.id, { done: n, total: n }); break;
        } catch (e) { if (a.ac.signal.aborted || e.fatal || t >= 5) throw e; log('download retry', e.message); await new Promise(r => setTimeout(r, 1000 * 2 ** t)); if (a.ac.signal.aborted) throw e; }
      }
      for (let i = 0; fs.existsSync(part); i++) try { fs.renameSync(part, j.file); } catch (e) { if (i > 10) throw e; await new Promise(r => setTimeout(r, 300)); } // antivirus may hold it briefly
      act.delete(j.id); set(j.id, { state: 'done' }); emit('notify', { title: 'Download finished', body: j.title });
    } catch (e) { act.delete(j.id); const cur = get(j.id); if (cur && !a.ac.signal.aborted) set(j.id, { state: 'error', error: e.message }); }
    next();
  }

  // ---- recordings
  function record(key, o) { // o: {start, stop, title}
    const it = item(key), t = now(), s = S.settings, start = o.start ? o.start - (o.exact ? 0 : s.padBefore * 60) : t, stop = o.stop ? o.stop + (o.exact ? 0 : s.padAfter * 60) : t + 4 * 3600;
    if (stop <= t) throw new Error('That programme has already finished');
    const dup = S.get("SELECT id FROM jobs WHERE type='record' AND key=? AND start=? AND state IN('scheduled','active')", key, start); if (dup) return dup.id;
    const d = new Date((o.start || t) * 1000), p = x => String(x).padStart(2, '0'), id = S.id(), title = o.title || it.title;
    const file = free(path.join(dir('record'), safe(`${title} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`) + '.mkv'));
    S.run('INSERT INTO jobs(id,type,key,ep,title,sub,logo,file,state,start,stop,ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, 'record', key, '', title, it.title, it.logo, file, 'scheduled', start, stop, Date.now());
    emit('jobs', { id }); check(); return id;
  }
  // -c copy keeps the original quality and uses almost no CPU
  function grab(j, a, r, secs, file = j.file) {
    return new Promise((ok, no) => {
      const h = { ...r.headers }, ua = h['User-Agent'] || net.ua(); delete h['User-Agent'];
      const args = ['-hide_banner', '-loglevel', 'warning', '-stats', '-stats_period', '1', '-y', ...(/^https?:/i.test(r.url) ? ['-user_agent', ua, '-rw_timeout', '20000000', '-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '10', ...(Object.keys(h).length ? ['-headers', Object.entries(h).map(([k, v]) => `${k}: ${v}\r\n`).join('')] : [])] : []), '-fflags', '+genpts+discardcorrupt', '-i', r.url, '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', ...(secs ? ['-t', String(secs)] : []), '-f', 'matroska', file];
      const p = a.proc = spawn(ff, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }); let tail = []; p.stdin.on('error', () => {});
      p.stderr.setEncoding('utf8'); p.stderr.on('data', d => { const m = [...d.matchAll(/size=\s*(\d+)(KiB|kB)/g)].pop(); if (m) { const done = m[1] * 1024; S.run('UPDATE jobs SET done=? WHERE id=?', done, j.id); emit('jobs', { id: j.id, done }); } else { tail.push(...d.split('\n')); tail = tail.slice(-10); } });
      p.on('error', no); p.on('close', c => { a.proc = null; let n = 0; try { n = fs.statSync(file).size; } catch {} n > 2000 ? ok(n) : no(new Error(reason(tail))); });
    });
  }
  async function rec(j) {
    const a = { type: 'record' }; act.set(j.id, a); set(j.id, { state: 'active', error: '' }); const files = []; let err = '';
    while (!a.stop) { // if the provider drops out, carry on in a new part until the end time
      const cur = get(j.id), left = cur ? cur.stop - now() : 0; if (left <= 1) break;
      const f = files.length ? j.file.replace(/\.mkv$/, ` part ${files.length + 1}.mkv`) : j.file;
      try { const r = await src.resolve(item(j.key)); await grab(j, a, r, left, f); files.push(f); err = ''; } catch (e) { err = e.message; log('record', err); }
      if (!a.stop && get(j.id)?.stop - now() > 5) await new Promise(r => { a.wake = r; setTimeout(r, 4000); }); else break;
    }
    act.delete(j.id); if (!get(j.id)) return;
    set(j.id, files.length ? { state: 'done', stop: Math.min(get(j.id).stop, now()), json: JSON.stringify({ files }) } : { state: 'error', error: err || 'Nothing was recorded' });
    emit('notify', files.length ? { title: 'Recording finished', body: j.title } : { title: 'Recording failed', body: `${j.title}: ${err}` });
  }
  const stopRec = id => { const a = act.get(id); if (!a) return; a.stop = true; a.wake?.(); if (a.proc) { const p = a.proc; try { p.stdin.write('q'); } catch {} setTimeout(() => { if (p.exitCode == null) p.kill(); }, 5000); } };
  function check() { const t = now(); for (const j of S.all("SELECT * FROM jobs WHERE type='record' AND state='scheduled' AND start<=?", t)) { if (act.has(j.id)) continue; if (j.stop <= t) set(j.id, { state: 'error', error: 'The app was not running at the time' }); else rec(j).catch(e => { act.delete(j.id); set(j.id, { state: 'error', error: e.message }); }); } }
  const timer = setInterval(check, 1000);
  function pause(id) { const a = act.get(id); set(id, { state: 'paused' }); a?.ac?.abort(); a?.proc?.kill(); }
  function resume(id) { set(id, { state: 'queued', error: '' }); next(); }
  function remove(id, del) { const j = get(id); if (!j) return; const a = act.get(id); if (a) { if (a.ac) a.ac.abort(); a.stop = true; a.wake?.(); a.proc?.kill(); } S.run('DELETE FROM jobs WHERE id=?', id); const F = [j.file + '.part', ...(del ? [j.file, ...(JSON.parse(j.json).files || [])] : [])]; const rm = () => F.forEach(f => fs.rm(f, { force: true, maxRetries: 8, retryDelay: 250 }, () => {})); setTimeout(rm, a ? 600 : 0); emit('jobs', { id, gone: true }); }
  function boot() { for (const j of S.all("SELECT * FROM jobs WHERE state='active'")) S.run('UPDATE jobs SET state=? WHERE id=?', j.type === 'download' ? 'queued' : 'scheduled', j.id); check(); next(); }
  const busy = () => ({ active: act.size, scheduled: S.get("SELECT count(*) n FROM jobs WHERE type='record' AND state='scheduled'").n });
  return { download, record, pause, resume, remove, stopRec, boot, busy, dir, list: t => S.all('SELECT * FROM jobs WHERE type=? ORDER BY CASE state WHEN \'active\' THEN 0 WHEN \'queued\' THEN 1 WHEN \'scheduled\' THEN 1 ELSE 2 END, CASE WHEN state=\'scheduled\' THEN start ELSE -ts END', t), get, async shutdown() { clearInterval(timer); const r = [...act].filter(([, a]) => a.type === 'record'); r.forEach(([id]) => stopRec(id)); act.forEach(a => a.ac?.abort()); if (r.length) await new Promise(r => setTimeout(r, 1500)); } };
};
