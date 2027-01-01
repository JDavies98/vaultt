const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const net = require('./net'), { gkey, clean } = require('./names');
module.exports = async function start(cfg) { // cfg: {dir, key, ff, uiDir, videos, notify, port}
  const S = require('./db')(cfg.dir, Buffer.from(cfg.key, 'hex')), token = crypto.randomBytes(24).toString('hex');
  let port = 0, iport = 0; const base = () => `http://127.0.0.1:${port}/${token}`, clients = new Set(), logs = [];
  const emit = (type, data) => { const m = `data: ${JSON.stringify({ type, data })}\n\n`; for (const c of clients) c.write(m); if (type === 'notify') cfg.notify?.(data); };
  const mask = s => { for (const p of S.all('SELECT username,secret FROM playlists')) for (const v of [p.username, S.dec(p.secret)]) if (v && v.length > 2) s = s.split(v).join('•••').split(encodeURIComponent(v)).join('•••'); return s; };
  const log = (...a) => { const l = `${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${mask(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('  '))}`; logs.push(l); if (logs.length > 2000) logs.shift(); };
  net.setUA(S.settings.userAgent);
  const src = require('./sources')(S, log), epg = require('./epg')(S, src, log, emit), sync = require('./sync')(S, log, emit);
  const item = k => { const r = S.get('SELECT * FROM items WHERE key=?', k); if (!r) throw new Error('That is no longer in the playlist'); return r; };
  const media = require('./media')({ S, ff: cfg.ff, cacheDir: cfg.dir, base, log, emit, imgHeaders: src.imgHeaders });
  const jobs = require('./jobs')({ S, ff: cfg.ff, src, log, emit, dirs: { videos: cfg.videos }, reason: media.reason, item });
  let prof = S.kv('profile') || 'me'; if (!S.get('SELECT 1 x FROM profiles WHERE id=?', prof)) prof = S.get('SELECT id FROM profiles ORDER BY pos').id;

  const COLS = `i.key,i.pl,i.kind,i.sid,i.name,i.title,i.year,i.q,i.cat,i.logo,i.rating,i.num,i.catchup,i.added,CASE WHEN i.ech<>'' THEN i.ech ELSE lower(trim(i.epg)) END AS ch`;
  const VIS = `NOT EXISTS(SELECT 1 FROM cats h WHERE h.pl=i.pl AND h.kind=i.kind AND h.cid=i.cat AND h.hidden=1)`;
  const CN = `(SELECT name FROM cats c WHERE c.pl=i.pl AND c.kind=i.kind AND c.cid=i.cat) AS catName`;
  const FAV = `EXISTS(SELECT 1 FROM favs f WHERE f.profile='@P' AND f.key=i.key AND f.del=0) AS fav`;
  const sel = () => `SELECT ${COLS},${CN},${FAV.replace('@P', prof)}`;
  const SORT = { default: 'i.pos', added: 'i.added DESC,i.pos', name: 'i.title COLLATE NOCASE', rating: 'i.rating DESC,i.pos', year: 'i.year DESC,i.pos', num: 'i.num' };
  const running = new Map();
  const touch = () => { clearTimeout(touch.t); touch.t = setTimeout(() => sync.sync(), 15000); touch.t.unref?.(); };

  async function refreshPl(id) {
    if (running.has(id)) return running.get(id);
    const p = (async () => {
      // every step the reload window shows is reported from here as it really happens
      const steps = [], at = () => steps.at(-1), send = o => emit('import', { id, msg: at()?.t || 'Connecting', steps, ...o });
      const say = t => { if (at()?.s === 'run') at().s = 'done'; steps.push({ t, s: 'run' }); send(); }; say.count = n => { at().n = n; send(); }; say.fail = why => { at().s = 'fail'; at().why = why; send(); };
      try { const P = src.full(id), r = await src.import(P, say); S.run('UPDATE playlists SET updated=?,error=? WHERE id=?', Date.now(), r.warn || '', id); S.run('DELETE FROM details WHERE key LIKE ?', id + '|%'); if (at()?.s === 'run') at().s = 'done'; send({ done: true, counts: r.counts, warn: r.warn }); if (S.settings.epgAuto && r.counts.live) epg.refresh('pl:' + id).catch(() => {}); return r.counts; }
      catch (e) { log('import', e.message); if (S.get('SELECT 1 x FROM playlists WHERE id=?', id)) S.run('UPDATE playlists SET error=? WHERE id=?', e.message, id); if (at()?.s === 'run') { at().s = 'fail'; at().why = e.message; } send({ done: true, error: e.message }); throw e; }
    })().finally(() => running.delete(id)); running.set(id, p); return p;
  }
  const attach = L => { const t = Math.floor(Date.now() / 1000), live = L.filter(x => x.kind === 'live' && x.ch); const R = live.length ? epg.range(live.map(x => x.ch), t, t + 1) : {}; for (const x of live) { const p = R[x.ch]?.[0]; if (p) x.now = { title: p.title, start: p.start, stop: p.stop }; } return L; };
  const byKeys = keys => { const m = new Map(); for (const k of keys) { const r = S.get(`${sel()} FROM items i WHERE i.key=?`, k); if (r) m.set(k, r); } return keys.map(k => m.get(k)).filter(Boolean); };

  const api = {
    boot: () => ({ settings: S.settings, playlists: api.playlists(), profiles: api.profiles(), profile: prof, epgBusy: epg.busy(), imgBase: `http://127.0.0.1:${iport}/${token}/img?u=` }),
    settings: p => { if (p) { const o = S.settings, n = S.set(p); S.kv('setTs', Date.now()); if ('userAgent' in p) net.setUA(p.userAgent); if ('hwEncode' in p) media.resetEncoder(); if ('consoleOn' in p || 'consolePort' in p) con.start(); if ('epgSources' in p) epg.refresh().catch(() => {}); if ('updateHours' in p) auto(); touch(); emit('settings', n); } return S.settings; },
    playlists: () => S.all('SELECT * FROM playlists ORDER BY pos,rowid').map(r => { const m = JSON.parse(r.meta); return { id: r.id, name: r.name, type: r.type, icon: r.icon, color: r.color, url: r.url, username: r.username, updated: r.updated, error: r.error, file: m.fileName, exp: m.exp, max: m.max, epgOverride: m.epgOverride || '', busy: running.has(r.id), n: Object.fromEntries(S.all('SELECT kind,count(*) n FROM items WHERE pl=? GROUP BY kind', r.id).map(x => [x.kind, x.n])) }; }),
    async addPlaylist(o) {
      if (!['m3u', 'xtream', 'plex', 'jellyfin', 'emby'].includes(o.type)) throw new Error('Choose a playlist type');
      const id = S.id(), meta = {}; if (o.fileText) { meta.file = path.join(cfg.dir, `playlist-${id}.m3u`); meta.fileName = o.fileName || 'playlist.m3u'; fs.writeFileSync(meta.file, o.fileText); }
      const r = { id, name: (o.name || '').trim() || 'My playlist', type: o.type, url: (o.url || '').trim(), username: (o.username || '').trim(), password: (o.password || '').trim(), meta };
      await src.test(r);
      S.run('INSERT INTO playlists(id,name,type,icon,color,url,username,secret,meta,pos,mod) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, r.name, r.type, o.icon || 'tv', o.color || '#D1D1D6', r.url, r.username, S.enc(r.password), JSON.stringify(meta), S.get('SELECT count(*) n FROM playlists').n, Date.now());
      emit('playlists'); refreshPl(id).catch(() => {}); touch(); return id;
    },
    async updatePlaylist(id, o) {
      const c = S.get('SELECT * FROM playlists WHERE id=?', id), m = JSON.parse(c.meta), pw = o.password ? o.password.trim() : S.dec(c.secret);
      const moved = (o.url != null && o.url.trim() !== c.url) || (o.username != null && o.username.trim() !== c.username) || !!o.password;
      if (o.epgOverride != null) m.epgOverride = o.epgOverride.trim(); const n = { ...c, ...o, url: (o.url ?? c.url).trim(), username: (o.username ?? c.username).trim() };
      if (moved) await src.test({ ...n, password: pw, meta: m });
      S.run('UPDATE playlists SET name=?,icon=?,color=?,url=?,username=?,secret=?,meta=?,mod=? WHERE id=?', n.name, n.icon, n.color, n.url, n.username, S.enc(pw), JSON.stringify(m), Date.now(), id);
      emit('playlists'); if (moved) refreshPl(id).catch(() => {}); else if (o.epgOverride != null) epg.refresh('pl:' + id).catch(() => {}); touch();
    },
    movePlaylist(id, d) { const L = S.all('SELECT id FROM playlists ORDER BY pos,rowid').map(r => r.id), i = L.indexOf(id), j = i + d; if (j < 0 || j >= L.length) return; [L[i], L[j]] = [L[j], L[i]]; S.tx(() => L.forEach((x, n) => S.run('UPDATE playlists SET pos=?,mod=? WHERE id=?', n, Date.now(), x))); emit('playlists'); touch(); },
    async removePlaylist(id) { await running.get(id)?.catch(() => {}); const m = JSON.parse(S.get('SELECT meta FROM playlists WHERE id=?', id)?.meta || '{}'); if (m.file) try { fs.unlinkSync(m.file); } catch {} S.tx(() => { for (const t of ['items', 'cats']) S.run(`DELETE FROM ${t} WHERE pl=?`, id); S.run('DELETE FROM details WHERE key LIKE ?', id + '|%'); S.run('DELETE FROM epg WHERE src IN(?,?)', 'pl:' + id, 'pl:' + id + ':ch'); S.run('DELETE FROM playlists WHERE id=?', id); }); S.kv('gone', { ...S.kv('gone'), [id]: Date.now() }); emit('playlists'); touch(); },
    refreshPlaylist: id => { refreshPl(id).catch(() => {}); },
    cats: (pl, kind, all) => S.all(`SELECT cid,name,hidden,(SELECT count(*) FROM items i WHERE i.pl=c.pl AND i.kind=c.kind AND i.cat=c.cid) n FROM cats c WHERE pl=? AND kind=? ${all ? '' : 'AND hidden=0'} ORDER BY pos`, pl, kind).filter(c => c.n),
    hideCat: (pl, kind, cid, h) => { if (cid === '*') S.run('UPDATE cats SET hidden=? WHERE pl=? AND kind=?', h ? 1 : 0, pl, kind); else S.run('UPDATE cats SET hidden=? WHERE pl=? AND kind=? AND cid=?', h ? 1 : 0, pl, kind, cid); },
    items(o) {
      const w = [VIS], a = [], grp = S.settings.groupSimilar && o.kind !== 'live' && !o.flat;
      if (o.pl) { w.push('i.pl=?'); a.push(o.pl); } if (o.kind) { w.push('i.kind=?'); a.push(o.kind); } if (o.cat != null) { w.push('i.cat=?'); a.push(String(o.cat)); }
      if (o.q) for (const t of o.q.trim().split(/\s+/)) { w.push("(i.title LIKE ? ESCAPE '\\' OR i.name LIKE ? ESCAPE '\\')"); const l = '%' + t.replace(/[%_\\]/g, '\\$&') + '%'; a.push(l, l); }
      if (o.fav) w.push(`EXISTS(SELECT 1 FROM favs f WHERE f.profile='${prof}' AND f.key=i.key AND f.del=0)`);
      const W = 'FROM items i WHERE ' + w.join(' AND '), sort = o.q && !o.sort ? `CASE WHEN i.title LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, i.rating DESC, i.title` : SORT[o.sort] || SORT.default;
      const total = o.count === false ? 0 : S.get(`SELECT count(${grp ? "DISTINCT i.gkey||i.pl" : '*'}) n ${W}`, ...a).n;
      const extra = o.q && !o.sort ? [o.q.trim().replace(/[%_\\]/g, '\\$&') + '%'] : [];
      const list = S.all(`${sel()}${grp ? ',count(*) n' : ''} ${W} ${grp ? 'GROUP BY i.pl,i.gkey' : ''} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...a, ...extra, o.limit || 100, o.offset || 0);
      return { total, list: attach(list) };
    },
    search(q, pl, kind) { if (!q.trim()) return {}; return Object.fromEntries((kind ? [kind] : ['live', 'movie', 'series']).map(k => [k, api.items({ q, pl, kind: k, limit: kind ? 400 : 40 })])); },
    byKeys: keys => attach(byKeys(keys)),
    favorites: kind => attach(byKeys(S.all(`SELECT f.key FROM favs f WHERE f.profile=? AND f.del=0 ${kind ? "AND f.key LIKE '%|" + kind.replace(/\W/g, '') + "|%'" : ''} ORDER BY ts DESC`, prof).map(r => r.key))),
    fav(key, on) { S.run('INSERT INTO favs VALUES(?,?,?,?) ON CONFLICT(profile,key) DO UPDATE SET ts=excluded.ts,del=excluded.del', prof, key, Date.now(), on ? 0 : 1); emit('fav', { key, on: !!on }); touch(); },
    progress(key, ep, label, pos, dur, next) { const ts = Date.now(); S.run('INSERT INTO hist VALUES(?,?,?,?,?,?,?,0) ON CONFLICT(profile,key,ep) DO UPDATE SET label=excluded.label,pos=excluded.pos,dur=excluded.dur,ts=excluded.ts,del=0', prof, key, ep || '', label || '', pos || 0, dur || 0, ts);
      if (next && dur && pos / dur > .93) S.run('INSERT INTO hist VALUES(?,?,?,?,0,?,?,0) ON CONFLICT(profile,key,ep) DO UPDATE SET label=excluded.label,pos=CASE WHEN del=1 OR pos>.93*dur THEN 0 ELSE pos END,ts=excluded.ts,del=0', prof, key, next.id, next.label, next.dur || 0, ts + 1); touch(); },
    history: key => Object.fromEntries(S.all('SELECT ep,pos,dur,ts FROM hist WHERE profile=? AND key=? AND del=0 ORDER BY ts', prof, key).map(r => [r.ep, r])),
    unwatch(key, ep) { if (ep == null) S.run('UPDATE hist SET del=1,ts=? WHERE profile=? AND key=?', Date.now(), prof, key); else S.run('UPDATE hist SET del=1,ts=? WHERE profile=? AND key=? AND ep=?', Date.now(), prof, key, ep); emit('hist'); touch(); },
    markWatched(key, ep, label, dur) { api.progress(key, ep, label, dur || 1, dur || 1); emit('hist'); },
    continue(pl, kind) {
      const R = S.all(`SELECT key,ep,label,pos,dur,max(ts) ts FROM hist WHERE profile=? AND del=0 ${pl ? 'AND key LIKE ?' : ''} GROUP BY key ORDER BY ts DESC LIMIT 60`, ...[prof, ...(pl ? [`${pl}|${kind || ''}%`] : [])]);
      const m = new Map(byKeys(R.map(r => r.key)).map(x => [x.key, x])); return attach(R.filter(r => m.has(r.key)).map(r => ({ ...m.get(r.key), ep: r.ep, label: r.label, pos: r.pos, dur: r.dur })).filter(x => x.kind === 'live' || !(x.dur && x.pos / x.dur > 0.93)).slice(0, 30));
    },
    async detail(key) { const it = item(key), d = await src.detail(it), r = byKeys([key])[0]; const v = it.kind === 'movie' ? S.all('SELECT key,name,q,ext FROM items WHERE pl=? AND kind=? AND gkey=?', it.pl, it.kind, it.gkey) : []; return { ...r, ...d, versions: v, hist: api.history(key) }; },
    async hero() {
      const f = S.all("SELECT i.key FROM favs f JOIN items i ON i.key=f.key WHERE f.profile=? AND f.del=0 AND i.kind<>'live' ORDER BY f.ts DESC LIMIT 4", prof), n = S.all(`SELECT i.key FROM items i WHERE i.kind IN('movie','series') AND i.logo<>'' AND ${VIS} ORDER BY i.added DESC LIMIT 60`).filter((x, i) => i % 5 === 0);
      const F = new Set(f.map(x => x.key)), out = []; for (const k of [...F, ...n.map(x => x.key).filter(k => !F.has(k))].slice(0, 12)) { if (out.length >= 7) break; try { const it = item(k), d = await src.detail(it); if (d.bg) out.push({ ...byKeys([k])[0], bg: d.bg, plot: d.plot, genre: d.genre, tag: F.has(k) ? 'Favourite' : 'New' }); } catch {} } return out;
    },
    guide(o) { // o: {pl,cat,fav,keys,from,to,offset,limit}
      const r = o.keys ? { total: o.keys.length, list: byKeys(o.keys) } : o.fav ? (L => ({ total: L.length, list: L.slice(o.offset, o.offset + o.limit) }))(api.favorites('live')) : api.items({ pl: o.pl, cat: o.cat, kind: 'live', offset: o.offset, limit: o.limit, q: o.q });
      const E = epg.range(r.list.map(x => x.ch), o.from, o.to), t = Date.now() / 1000; if (!epg.busy() && o.to > t) for (const x of r.list) if (!E[x.ch]?.some(p => p.stop > t)) epg.fill(item(x.key));
      return { total: r.total, list: r.list, epg: E };
    },
    async programmes(key) { const it = byKeys([key])[0], t = Date.now() / 1000; if (!it) return []; let L = it.ch ? epg.range([it.ch], t - 7 * 86400, t + 8 * 86400)[it.ch] : []; if (!L.some(p => p.stop > t)) { const F = await epg.fill(item(key), true); if (F.length) L = F; } return L; },
    epgStatus: () => ({ busy: epg.busy(), list: epg.status() }), epgRefresh: id => { epg.refresh(id).catch(() => {}); }, epgClear: () => epg.clear(),
    profiles: () => S.all('SELECT id,name,color FROM profiles ORDER BY pos,rowid'),
    useProfile(id) { if (!S.get('SELECT 1 x FROM profiles WHERE id=?', id)) throw new Error('That profile no longer exists'); prof = id; S.kv('profile', id); return id; },
    saveProfile(p) { const id = p.id || S.id(); if (!p.name?.trim()) throw new Error('Give the profile a name'); S.run('INSERT INTO profiles VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,mod=excluded.mod', id, p.name.trim(), p.color, S.get('SELECT count(*) n FROM profiles').n, Date.now()); emit('profiles'); touch(); return id; },
    removeProfile(id) { if (S.get('SELECT count(*) n FROM profiles').n < 2) throw new Error('Keep at least one profile'); for (const t of ['favs', 'hist']) S.run(`DELETE FROM ${t} WHERE profile=?`, id); S.run('DELETE FROM profiles WHERE id=?', id); S.kv('gone', { ...S.kv('gone'), [id]: Date.now() }); if (prof === id) api.useProfile(S.get('SELECT id FROM profiles ORDER BY pos').id); emit('profiles'); touch(); },
    async open(o) { // o: {key, ep, start, audio, sub, trans, caps, cu, job, slot, engine, known}
      let r, title;
      if (o.job) { const j = jobs.get(o.job); if (!j) throw new Error('That file is no longer in the list'); const f = o.part ? JSON.parse(j.json).files[o.part] : j.file; if (!fs.existsSync(f)) throw new Error('The file has been moved or deleted'); r = { url: f, headers: {}, live: false, ext: path.extname(f).slice(1) }; }
      else { const it = item(o.key); const dl = !o.cu && S.get("SELECT file FROM jobs WHERE type='download' AND state='done' AND key=? AND ep=?", o.key, o.ep || ''); r = dl && fs.existsSync(dl.file) ? { url: dl.file, headers: {}, live: false, ext: path.extname(dl.file).slice(1), local: true } : await src.resolve(it, o.ep, o.cu); }
      const s = media.create({ url: r.url, headers: r.headers, ext: r.ext, live: r.live, dur: r.dur, start: o.start || 0, audio: o.audio, sub: o.sub, trans: o.trans, caps: o.caps || {}, slot: o.slot || 'main', known: o.known });
      log('open', o.engine || 'auto', r.live ? 'live' : 'file', r.ext);
      return { sid: s.id, live: r.live, ext: r.ext, dur: r.dur || 0, cu: !!r.cu, ff: `${base()}/ff/${s.id}`, raw: `${base()}/raw/${s.id}` };
    },
    close: sid => media.stop(media.get(sid)), closeSlot: k => media.stopSlot(k),
    variants(key) { const it = item(key); return it.kind === 'series' ? [] : S.all("SELECT i.key FROM items i WHERE i.pl=? AND i.kind=? AND i.gkey=? ORDER BY CASE i.q WHEN '4K' THEN 0 WHEN 'FHD' THEN 1 WHEN 'HD' THEN 2 WHEN 'SD' THEN 4 ELSE 3 END,i.pos LIMIT 12", it.pl, it.kind, it.gkey).flatMap(r => byKeys([r.key])); },
    async nextEpisode(key, ep) { const d = await src.detail(item(key)), L = d.seasons.flatMap(s => s.eps), i = L.findIndex(e => e.id === ep); return i >= 0 ? L[i + 1] || null : null; },
    download: (key, ep, label) => jobs.download(key, ep, label), record: (key, o) => jobs.record(key, o || {}), jobs: t => jobs.list(t), pauseJob: jobs.pause, resumeJob: jobs.resume, removeJob: jobs.remove, stopRecord: jobs.stopRec, jobsBusy: jobs.busy, jobFile: id => jobs.get(id)?.file, jobDirs: () => ({ record: jobs.dir('record'), download: jobs.dir('download') }),
    backupExport: pw => sync.export(pw), async backupImport(t, pw) { const f = sync.import(t, pw); emit('playlists'); emit('profiles'); emit('settings', S.settings); for (const id of f) if (S.get("SELECT 1 x FROM playlists WHERE id=? AND url<>''", id)) refreshPl(id).catch(() => {}); return f.length; },
    syncSetup(dir, pw) { if (!dir) { S.set({ syncOn: false }); return; } if (!pw || pw.length < 6) throw new Error('Use a sync password of at least 6 characters'); if (!fs.existsSync(dir)) throw new Error('That folder does not exist'); const f = path.join(dir, 'vaultt-sync.json'); const old = { ...S.settings }; sync.setPw(pw); S.set({ syncDir: dir, syncOn: true }); const fresh = sync.sync(); if (sync.status().error) { const e = sync.status().error; S.set({ syncOn: false, syncDir: old.syncDir }); throw new Error(e === 'Wrong backup password' ? 'That folder already has a sync file with a different password' : e); } emit('playlists'); emit('settings', S.settings); for (const id of fresh) refreshPl(id).catch(() => {}); return fresh.length; },
    syncNow() { const f = sync.sync(); emit('playlists'); for (const id of f) refreshPl(id).catch(() => {}); return sync.status(); }, syncStatus: () => sync.status(),
    console: () => con.info(), newPin() { S.set({ consolePin: '' }); con.start(); return con.info(); },
    cacheSize: () => media.cacheSize(), cacheClear: () => { S.run('DELETE FROM details'); return media.cacheClear(); }, logs: () => logs.slice(-600),
    stats: () => ({ encoder: S.settings.hwEncode })
  };
  const con = require('./webconsole')(S, api, log);
  let at; function auto() { clearInterval(at); const h = S.settings.updateHours; const go = () => { const h = S.settings.updateHours; if (h) for (const p of S.all('SELECT id,updated FROM playlists')) if (Date.now() - p.updated > h * 36e5) refreshPl(p.id).catch(() => {}); if (S.settings.epgAuto) for (const e of epg.status()) if (Date.now() - e.ts > 12 * 36e5) { epg.refresh().catch(() => {}); break; } }; at = setInterval(go, 10 * 60e3); setTimeout(go, 4000); }

  const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png' };
  const handle = (q, r) => {
    const u = new URL(q.url, 'http://127.0.0.1'), [, tk, a, ...rest] = u.pathname.split('/');
    // Host + token checks keep web pages in a normal browser from reaching this server
    if ((q.headers.host !== `127.0.0.1:${port}` && q.headers.host !== `127.0.0.1:${iport}`) || tk !== token) { r.writeHead(403); return r.end(); }
    const b = rest.join('/');
    if (a === 'app') { const f = path.join(cfg.uiDir, b || 'index.html'); if (!f.startsWith(cfg.uiDir)) { r.writeHead(403); return r.end(); } return fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': TYPES[path.extname(f).slice(1)] || 'application/octet-stream' }); r.end(d); }); }
    if (a === 'img') return media.img(u.searchParams.get('u') || '', q, r);
    if (a === 'ff') r.setHeader('Access-Control-Allow-Origin', `http://127.0.0.1:${port}`); // extra multi-view tiles stream from the second port
    if (a === 'ff') return media.serve(b, q, r);
    if (a === 'src') return media.relay(b, q, r);
    if (a === 'raw') return media.raw(b, u.searchParams.get('u'), q, r);
    if (a === 'sub') return media.subs(b, q, r);
    if (a === 't0') return media.t0(b, q, r);
    if (a === 'events') { r.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); r.write(':\n\n'); clients.add(r); return r.on('close', () => clients.delete(r)); }
    if (a === 'api' && q.method === 'POST') { const c = []; q.on('data', d => c.push(d)); return q.on('end', async () => { let out; try { if (!Object.hasOwn(api, b)) throw new Error('Unknown request'); out = { ok: await api[b](...JSON.parse(Buffer.concat(c).toString() || '[]')) ?? null }; } catch (e) { if (S.settings.debug) log('api', b, e.stack || e.message); out = { error: e.message, needPw: e.needPw }; } r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(out)); }); }
    r.writeHead(404); r.end();
  };
  // posters get their own port: Chromium allows six connections per address, and slow artwork must not hold up video
  const srv = http.createServer(handle), isrv = http.createServer(handle); await new Promise(ok => isrv.listen(0, '127.0.0.1', ok)); iport = isrv.address().port;
  srv.keepAliveTimeout = 60000; await new Promise(ok => srv.listen(cfg.port || 0, '127.0.0.1', ok)); port = srv.address().port;
  jobs.boot(); con.start(); auto(); if (S.settings.syncOn) setTimeout(() => api.syncNow(), 1500); media.prune().catch(() => {});
  return { url: base() + '/app/index.html', base: base(), api, async stop() { media.stopSlot('main'); media.stopSlot('preview'); await jobs.shutdown(); if (S.settings.syncOn) sync.sync(); con.stop(); for (const x of [srv, isrv]) { x.closeAllConnections(); x.close(); } S.close(); } };
};
