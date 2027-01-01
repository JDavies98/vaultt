const net = require('./net'), sax = require('sax'), zlib = require('zlib'), fs = require('fs'), crypto = require('crypto'), { norm } = require('./names');
const { once } = require('events'), { Worker } = require('worker_threads'), path = require('path');
function time(s) { const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*([+-]\d{4})?/.exec(s || ''); if (!m) return 0; let t = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000; if (m[7]) t -= (m[7][0] === '-' ? -1 : 1) * (+m[7].slice(1, 3) * 3600 + +m[7].slice(3) * 60); return t; }
module.exports = function (S, src, log, emit) {
  let busy = null, again;
  function wanted() { // only keep guide data for channels the user actually has
    const ids = new Map(), names = new Map();
    for (const r of S.all("SELECT id,epg,title,name FROM items WHERE kind='live'")) { if (r.epg.trim()) { const k = r.epg.trim().toLowerCase(); (ids.get(k) || ids.set(k, []).get(k)).push(r.id); } for (const n of new Set([norm(r.title), norm(r.name)])) if (n) (names.get(n) || names.set(n, []).get(n)).push(r.id); }
    return { ids, names };
  }
  async function load(srcId, url, W, back) {
    const gen = Date.now(); let input, res;
    if (/^https?:/i.test(url)) { res = await net.open(url, { timeout: 120000, headers: { 'Accept-Encoding': 'gzip' } }); if (res.statusCode >= 400) { res.resume(); throw new Error(net.httpMsg(res.statusCode)); } input = net.decoded(res); }
    else input = fs.createReadStream(url.replace(/^file:\/\/(\/(?=[a-z]:))?/i, ''));
    const it = input[Symbol.asyncIterator](); const first = await it.next(); if (first.done) throw new Error('The guide file is empty');
    let feed = async function* () { yield first.value; for (;;) { const n = await it.next(); if (n.done) return; yield n.value; } }();
    if (first.value[0] === 0x1f && first.value[1] === 0x8b) { const gz = zlib.createGunzip(), f = feed; (async () => { try { for await (const c of f) if (!gz.write(c)) await once(gz, 'drain'); gz.end(); } catch (e) { gz.destroy(e); } })(); feed = gz; }
    const p = sax.parser(false, { lowercase: true, trim: true }), now = Date.now() / 1000, lo = now - back * 86400, hi = now + 8 * 86400;
    const map = new Map(), named = new Map(), filled = new Set(); let cut = '', ch = null, pr = null, txt = '', rows = [], n = 0, any = false;
    const chan = id => { if (map.has(id)) return map.get(id); const k = id.trim().toLowerCase(), v = W.ids.has(k) ? k : null; if (v) map.set(id, v); return v; };
    p.onerror = () => { p.error = null; p.resume(); };
    p.onopentag = t => { txt = ''; if (t.name === 'channel') { any = true; ch = { id: t.attributes.id || '', names: [] }; } else if (t.name === 'programme') { any = true; const a = t.attributes, c = chan(a.channel || ''); pr = null; if (c) { const s = time(a.start), e = time(a.stop) || s + 1800; if (e > lo && s < hi) pr = { c, s, e, title: '', sub: '', d: '', cat: '' }; } } };
    p.ontext = p.oncdata = t => { txt += t; };
    p.onclosetag = t => {
      if (ch && t === 'display-name') ch.names.push(txt);
      else if (t === 'channel' && ch) { const id = ch.id.trim().toLowerCase(); if (W.ids.has(id)) map.set(ch.id, id); for (const nm of ch.names) { const k = norm(nm); if (W.names.has(k)) { map.set(ch.id, id); (named.get(k) || named.set(k, new Set()).get(k)).add(id); } } ch = null; }
      else if (pr) { if (t === 'title' && !pr.title) pr.title = txt; else if (t === 'sub-title') pr.sub = txt; else if (t === 'desc') pr.d = txt.slice(0, 1200); else if (t === 'category' && !pr.cat) pr.cat = txt; else if (t === 'programme') { rows.push(pr); pr = null; } }
      txt = '';
    };
    const flush = () => { const r = rows; rows = []; n += r.length; S.tx(() => { for (const x of r) { filled.add(x.c); S.run('INSERT INTO epg VALUES(?,?,?,?,?,?,?,?,?)', srcId, x.c, x.s, x.e, x.title || 'Untitled', x.sub, x.d, x.cat, gen); } }); };
    const td = new (require('string_decoder').StringDecoder)('utf8');
    try { for await (const c of feed) { for (let i = 0; i < c.length; i += 65536) { p.write(td.write(c.subarray(i, i + 65536))); if (rows.length > 1500) flush(); await new Promise(r => setImmediate(r)); } } }
    catch (e) { // a dropped download keeps whatever arrived, unless the previous guide was fuller
      flush(); const old = S.get('SELECT count(*) n FROM epg WHERE src=? AND gen<>?', srcId, gen).n; if (!n || n < old) { await sweep('src=? AND gen=?', srcId, gen); throw e; } cut = e.message; }
    flush(); if (!any) throw new Error('That address did not return a TV guide');
    await sweep('src=? AND gen<>?', srcId, gen);
    // point each channel at a guide entry that really has programmes: its own ID first, then the same name
    const has = c => c && !!S.get('SELECT 1 x FROM epg WHERE ch=? AND stop>? LIMIT 1', c, Math.floor(now)), rowsL = S.all("SELECT id,epg,ech,title,name FROM items WHERE kind='live'");
    for (let i = 0; i < rowsL.length; i += 1000) { S.tx(() => { for (const r of rowsL.slice(i, i + 1000)) { const own = r.epg.trim().toLowerCase(), cur = r.ech || own; if (cur[0] !== '~' && has(cur)) { if (!r.ech && r.epg !== own) S.run('UPDATE items SET ech=? WHERE id=?', own, r.id); continue; } let to = filled.has(own) ? own : ''; if (!to) for (const k of [norm(r.title), norm(r.name)]) for (const c of named.get(k) || []) if (!to && filled.has(c)) to = c; if (to) S.run('UPDATE items SET ech=? WHERE id=?', to, r.id); } }); await new Promise(r => setImmediate(r)); }
    if (cut) throw Object.assign(new Error('The guide download stopped early, so some programmes may be missing'), { n });
    return n;
  }
  function sources() { const L = []; for (const r of S.all('SELECT * FROM playlists ORDER BY pos')) for (const u of src.epgUrls(r)) L.push({ id: 'pl:' + r.id, name: r.name, url: u, pl: r.id }); for (const e of S.settings.epgSources) L.push({ id: 'x:' + e.id, name: e.name, url: e.url }); return L; }
  // delete in small bites so other work never waits long
  async function sweep(where, ...a) { while (S.run(`DELETE FROM epg WHERE rowid IN(SELECT rowid FROM epg WHERE ${where} LIMIT 4000)`, ...a).changes) await new Promise(r => setImmediate(r)); }
  // a million-programme guide takes a while to read, so it happens on its own thread
  function refresh(only) {
    if (busy) { again = again === undefined || again === only ? only || '' : ''; return busy; } // remember it and run straight after
    emit('epg', { busy: true });
    return busy = new Promise(ok => { const w = new Worker(path.join(__dirname, 'epgworker.js'), { workerData: { ...S.where, only, ua: net.ua() } }); w.on('message', m => log(...m)); w.on('error', e => log('epg', e.message)); w.on('exit', ok); }).finally(() => { busy = null; if (again !== undefined) { const o = again; again = undefined; return refresh(o || undefined); } emit('epg', { busy: false }); });
  }
  // channels the guide file misses: ask the provider for that one channel and keep the answer
  const asked = new Map(), line = []; let open = 0;
  function fill(it, now) {
    const k = it.key; if (Date.now() - (asked.get(k)?.t || 0) < 2 * 36e5) return asked.get(k).p;
    const p = new Promise(done => { line[now ? 'unshift' : 'push'](async () => {
      let L = []; try { L = await src.shortEpg(it); } catch (e) { log('channel guide', e.message); asked.set(k, { t: Date.now() - 2 * 36e5 + 6e4, p: Promise.resolve([]) }); }
      if (L.length) { const ch = '~' + k, gen = Date.now(); S.tx(() => { S.run('DELETE FROM epg WHERE ch=?', ch); for (const x of L) S.run('INSERT INTO epg VALUES(?,?,?,?,?,?,?,?,?)', 'pl:' + it.pl + ':ch', ch, x.start, x.stop, x.title || 'Untitled', '', x.descr || '', '', gen); S.run('UPDATE items SET ech=? WHERE key=?', ch, k); }); clearTimeout(fill.t); fill.t = setTimeout(() => emit('epg', { busy: !!busy, rows: true }), 250); }
      done(L);
    }); });
    asked.set(k, { t: Date.now(), p }); if (line.length > 60) line.length = 60; const next = async () => { if (open >= 2 || !line.length) return; open++; try { await line.shift()(); } finally { open--; next(); } }; next(); return p;
  }
  async function work(only) {
      const W = wanted(), back = Math.min(7, Math.max(1, S.get("SELECT max(catchup) m FROM items WHERE kind='live'")?.m || 0));
      const L = sources(); S.tx(() => { const ids = new Set(L.map(l => l.id)); for (const r of S.all('SELECT src FROM epgsrc')) if (!ids.has(r.src)) { S.run('DELETE FROM epg WHERE src=?', r.src); S.run('DELETE FROM epgsrc WHERE src=?', r.src); } });
      for (const s of L) { if (only && s.id !== only) continue; let n = 0, err = ''; try { n = await load(s.id, s.url, W, back); } catch (e) { err = e.message; n = e.n || 0; log('epg', s.name, err); } S.run('INSERT INTO epgsrc VALUES(?,?,?,?) ON CONFLICT(src) DO UPDATE SET ts=excluded.ts,count=CASE WHEN excluded.error=\'\' OR excluded.count>0 THEN excluded.count ELSE count END,error=excluded.error', s.id, Date.now(), n, err); }
      await sweep('start<?', Math.floor(Date.now() / 1000 - 8 * 86400));
  }
  // two sources can cover one channel; the first listing for a time slot wins
  function range(chs, from, to) { const out = {}; for (const c of new Set(chs)) { if (!c) continue; let end = 0; out[c] = S.all('SELECT start,stop,title,sub,descr,cat FROM epg WHERE ch=? AND stop>? AND start<? AND start>? ORDER BY start,rowid', c, from, to, from - 86400).filter(p => p.start >= end - 60 ? (end = p.stop, true) : false); } return out; }
  const status = () => sources().map(s => ({ ...s, url: s.pl ? '' : s.url, ...(S.get('SELECT ts,count,error FROM epgsrc WHERE src=?', s.id) || { ts: 0, count: 0, error: '' }) }));
  const clear = () => { S.db.exec('DELETE FROM epg; DELETE FROM epgsrc;'); asked.clear(); emit('epg', { busy: false }); };
  return { refresh, work, fill, range, status, clear, busy: () => !!busy, time };
};
