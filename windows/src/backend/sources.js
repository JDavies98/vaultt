const net = require('./net'), fs = require('fs'), { clean, gkey } = require('./names');
const arr = v => Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : [];
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
const tick = () => new Promise(r => setImmediate(r));
const day = v => Math.floor((Date.parse(v) || 0) / 1000);

function xtBase(url) {
  let u = String(url || '').trim(); if (!u) throw new Error('Enter the server address');
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  const p = new URL(u);
  return (p.origin + p.pathname).replace(/\/(player_api|get|xmltv|panel_api)\.php.*$/i, '').replace(/\/(c|index\.html?)?\/?$/i, '');
}
const xt = (P, a, extra = '') => `${P.base}/player_api.php?username=${encodeURIComponent(P.username)}&password=${encodeURIComponent(P.password)}${a ? '&action=' + a : ''}${extra}`;

module.exports = function (S, log) {
  function full(pl) {
    const r = typeof pl === 'string' ? S.get('SELECT * FROM playlists WHERE id=?', pl) : pl;
    if (!r) throw new Error('That playlist no longer exists');
    const P = { ...r, meta: typeof r.meta === 'string' ? JSON.parse(r.meta || '{}') : r.meta || {}, password: r.password ?? S.dec(r.secret) };
    P.base = r.type === 'xtream' ? xtBase(r.url) : String(r.url || '').trim().replace(/\/+$/, '');
    if (['plex', 'jellyfin', 'emby'].includes(r.type) && !/^https?:/i.test(P.base)) P.base = 'http://' + P.base;
    return P;
  }
  const saveMeta = P => S.run('UPDATE playlists SET meta=? WHERE id=?', JSON.stringify(P.meta), P.id);

  // ---- import plumbing: rows go in under a new generation, old rows are swept only once everything arrived
  function writer(P) {
    const gen = Date.now(); let buf = [], pos = 0; const counts = { live: 0, movie: 0, series: 0 };
    const flush = async () => {
      const b = buf; buf = [];
      S.tx(() => { for (const r of b) S.run(`INSERT INTO items(key,pl,kind,sid,name,title,year,q,gkey,cat,logo,rating,added,ext,url,epg,num,catchup,extra,pos,gen) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET name=excluded.name,title=excluded.title,year=excluded.year,q=excluded.q,gkey=excluded.gkey,cat=excluded.cat,logo=excluded.logo,rating=excluded.rating,added=excluded.added,ext=excluded.ext,url=excluded.url,epg=excluded.epg,num=excluded.num,catchup=excluded.catchup,extra=excluded.extra,pos=excluded.pos,gen=excluded.gen`, ...r); });
      await tick();
    };
    return {
      cat(kind, cid, name, i) { S.run('INSERT INTO cats(pl,kind,cid,name,pos,gen) VALUES(?,?,?,?,?,?) ON CONFLICT(pl,kind,cid) DO UPDATE SET name=excluded.name,pos=excluded.pos,gen=excluded.gen', P.id, kind, String(cid), String(name || 'Other'), i, gen); },
      async add(kind, o) {
        const c = clean(o.name, kind), year = num(o.year) | 0 || c.year; counts[kind]++;
        buf.push([`${P.id}|${kind}|${o.sid}`, P.id, kind, String(o.sid), String(o.name || 'Untitled'), c.title, year, c.q, gkey(c.title, year), String(o.cat ?? ''), String(o.logo || ''), num(o.rating), num(o.added) | 0, String(o.ext || ''), String(o.url || ''), String(o.epg || ''), num(o.num) | 0, num(o.catchup) | 0, o.extra ? JSON.stringify(o.extra) : '', pos++, gen]);
        if (buf.length >= 1500) await flush();
      },
      async done(kinds, say) { say('Saving your library'); await tick(); await flush(); for (const k of kinds) { S.run('DELETE FROM items WHERE pl=? AND kind=? AND gen<>?', P.id, k, gen); S.run('DELETE FROM cats WHERE pl=? AND kind=? AND gen<>?', P.id, k, gen); } return counts; }
    };
  }

  // ---- Xtream
  async function xtreamLogin(P) {
    const a = await net.json(xt(P));
    if (!a || !a.user_info) throw new Error('This does not look like an Xtream server');
    if (String(a.user_info.auth) === '0') throw new Error('The server rejected the username or password');
    if (a.user_info.status && !/active|trial/i.test(a.user_info.status)) throw new Error(`This account is ${String(a.user_info.status).toLowerCase()}`);
    return a;
  }
  async function xtream(P, say) {
    say('Checking the server'); const a = await xtreamLogin(P), si = a.server_info || {}, ui = a.user_info;
    P.meta = { ...P.meta, tz: si.timezone || '', exp: num(ui.exp_date), max: num(ui.max_connections), formats: arr(ui.allowed_output_formats), remote: si.url ? `${si.server_protocol || 'http'}://${String(si.url).replace(/^https?:\/\//, '')}:${si.server_protocol === 'https' ? si.https_port || 443 : si.port || 80}` : '' };
    saveMeta(P);
    const W = writer(P), ok = [], errs = [];
    for (const [kind, cAct, sAct, label, one] of [['live', 'get_live_categories', 'get_live_streams', 'channels', 'channel'], ['movie', 'get_vod_categories', 'get_vod_streams', 'movies', 'movie'], ['series', 'get_series_categories', 'get_series', 'series', 'series']]) {
      try {
        say(`Loading ${one} categories`); const cats = arr(await net.json(xt(P, cAct), { timeout: 60000 })); say.count(cats.length);
        say(`Loading ${label}`); const list = arr(await net.json(xt(P, sAct), { timeout: 180000 })); say.count(list.length);
        S.tx(() => cats.forEach((c, i) => W.cat(kind, c.category_id, c.category_name, i)));
        const known = new Set(cats.map(c => String(c.category_id)));
        let other = false;
        for (const s of list) {
          let cat = String(s.category_id ?? arr(s.category_ids)[0] ?? ''); if (!known.has(cat)) { cat = '~other'; if (!other) { other = true; W.cat(kind, cat, 'Other', 9999); } }
          if (kind === 'live') await W.add(kind, { sid: s.stream_id, name: s.name, cat, logo: s.stream_icon, epg: s.epg_channel_id, num: s.num, added: s.added, catchup: +s.tv_archive ? num(s.tv_archive_duration) || 1 : 0 });
          else if (kind === 'movie') await W.add(kind, { sid: s.stream_id, name: s.name, cat, logo: s.stream_icon, rating: s.rating, added: s.added, ext: s.container_extension || 'mp4', year: s.year });
          else await W.add(kind, { sid: s.series_id, name: s.name, cat, logo: s.cover, rating: s.rating, added: s.last_modified, year: String(s.releaseDate || s.release_date || s.year || '').slice(0, 4), extra: { plot: s.plot, bg: arr(s.backdrop_path)[0] || '', genre: s.genre } });
        }
        ok.push(kind);
      } catch (e) { say.fail(e.message); errs.push(`${label}: ${e.message}`); log('import', label, e.message); }
    }
    if (!ok.length) throw new Error(errs[0]);
    return { counts: await W.done(ok, say), warn: errs.join('. ') };
  }

  // ---- M3U
  async function readM3U(P) {
    if (P.meta.file) return { t: fs.readFileSync(P.meta.file, 'utf8'), base: '' };
    if (/^[a-z]:\\|^\\\\|^\/(?!\/)/i.test(P.url) || /^file:/.test(P.url)) return { t: fs.readFileSync(/^file:/.test(P.url) ? new URL(P.url) : P.url, 'utf8'), base: '' };
    let u = P.url; if (!/^https?:/i.test(u)) u = 'http://' + u;
    return { t: await net.text(u, { timeout: 180000 }), base: u };
  }
  async function m3u(P, say) {
    say('Downloading the playlist');
    const { t, base } = await readM3U(P);
    if (!/#EXTM3U|#EXTINF/.test(t.slice(0, 4000))) throw new Error('That address did not return an M3U playlist');
    say('Sorting channels, movies and series');
    const W = writer(P), cats = { live: new Map(), movie: new Map(), series: new Map() }, shows = new Map(), seen = new Set();
    const attrs = s => { const o = {}; for (const m of s.matchAll(/([\w-]+)="([^"]*)"/g)) o[m[1].toLowerCase()] = m[2]; return o; };
    const cat = (kind, name) => { name = name || 'Other'; const m = cats[kind]; if (!m.has(name)) { W.cat(kind, name, name, m.size); m.set(name, 1); } return name; };
    let cur = null, grp = '', hdr = {}, n = 0, l = 0;
    for (let line of t.split(/\r?\n/)) {
      if (++l % 20000 === 0) await tick();
      line = line.trim(); if (!line) continue;
      if (line.startsWith('#EXTM3U')) { const a = attrs(line); P.meta.epg = a['url-tvg'] || a['x-tvg-url'] || ''; continue; }
      if (line.startsWith('#EXTINF')) { const a = attrs(line); let nm = line.replace(/([\w-]+)="[^"]*"/g, ''); nm = nm.slice(nm.indexOf(',') + 1).trim(); cur = { a, name: nm || a['tvg-name'] || 'Untitled' }; grp = ''; hdr = {}; continue; }
      if (line.startsWith('#EXTGRP:')) { grp = line.slice(8).trim(); continue; }
      let m; if ((m = line.match(/^#EXTVLCOPT:http-(user-agent|referrer|origin)=(.*)$/i))) { hdr[{ 'user-agent': 'User-Agent', referrer: 'Referer', origin: 'Origin' }[m[1].toLowerCase()]] = m[2]; continue; }
      if (line[0] === '#' || !cur) continue;
      let url = line; const pipe = url.indexOf('|'); if (pipe > 0) { new URLSearchParams(url.slice(pipe + 1)).forEach((v, k) => hdr[k] = v); url = url.slice(0, pipe); }
      if (base && !/^[a-z]+:\/\//i.test(url)) url = new URL(url, base).href;
      const { a, name } = cur, g = a['group-title'] || grp, ext = (url.split('?')[0].match(/\.(\w{2,4})$/) || [])[1]?.toLowerCase() || '';
      const h = Object.keys(hdr).length ? { headers: hdr } : undefined; cur = null; n++;
      const se = name.match(/^(.*?)[\s\-._]*S(\d{1,2})\s*[ ._-]?E(\d{1,3})(.*)$/i), vod = /^(mp4|mkv|avi|mov|m4v|wmv|flv|mpg|webm)$/.test(ext);
      if (/\/series\//.test(url) && se || vod && se) {
        const show = se[1].replace(/[\s\-|:]+$/, '') || name, k = gkey(clean(show, 'series').title) + '|' + g;
        if (!shows.has(k)) shows.set(k, { name: show, cat: cat('series', g), logo: a['tvg-logo'], eps: [] });
        shows.get(k).eps.push({ s: +se[2], e: +se[3], t: se[4].replace(/^[\s\-:.]+/, ''), url, ext, logo: a['tvg-logo'], headers: h?.headers });
      } else {
        const kind = vod || /\/movie\//.test(url) ? 'movie' : 'live';
        let sid = (a['tvg-id'] || '') + '~' + gkey(name) + '~' + ext, i = 2; const s0 = sid; while (seen.has(kind + sid)) sid = s0 + i++; seen.add(kind + sid);
        const cu = a.catchup || a['catchup-type'];
        await W.add(kind, { sid, name, cat: cat(kind, g), logo: a['tvg-logo'], url, ext, epg: a['tvg-id'] || a['tvg-name'], num: a['tvg-chno'], added: 0, catchup: cu || a['catchup-source'] ? num(a['catchup-days']) || 3 : 0, extra: (h || cu) ? { ...h, cu, cus: a['catchup-source'] } : undefined });
      }
    }
    if (!n) throw new Error('The playlist is empty');
    for (const [k, s] of shows) await W.add('series', { sid: k, name: s.name, cat: s.cat, logo: s.logo, extra: { eps: s.eps } });
    say.count(n); saveMeta(P);
    return { counts: await W.done(['live', 'movie', 'series'], say) };
  }

  // ---- Jellyfin / Emby
  const DEVICE = `MediaBrowser Client="Vaultt", Device="Windows PC", DeviceId="vaultt-${require('os').hostname().replace(/[^\w-]/g, '')}", Version="1.0.0"`;
  const jh = P => ({ Authorization: DEVICE + (P.meta.token ? `, Token="${S.dec(P.meta.token)}"` : ''), 'X-Emby-Authorization': DEVICE + (P.meta.token ? `, Token="${S.dec(P.meta.token)}"` : ''), ...(P.meta.token ? { 'X-Emby-Token': S.dec(P.meta.token) } : {}), Accept: 'application/json' });
  async function jfLogin(P) {
    P.meta.token = '';
    let r; try { r = await net.json(P.base + '/Users/AuthenticateByName', { method: 'POST', headers: { ...jh(P), 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: P.username, Pw: P.password }) }); }
    catch (e) { if (e.status === 404 && P.type === 'emby' && !/\/emby$/.test(P.base)) { P.base += '/emby'; P.meta.sub = '/emby'; return jfLogin(P); } throw e; }
    P.meta.token = S.enc(r.AccessToken); P.meta.uid = r.User.Id; return r;
  }
  const jbase = P => P.meta.sub && !P.base.endsWith(P.meta.sub) ? P.base + P.meta.sub : P.base;
  const ticks = t => Math.round((t || 0) / 1e7);
  const jimg = (P, id, type = 'Primary', tag = '') => `${jbase(P)}/Items/${id}/Images/${type}?maxHeight=${type === 'Primary' ? 600 : 1080}${tag ? '&tag=' + tag : ''}`;
  async function jelly(P, say) {
    say('Signing in'); await jfLogin(P); saveMeta(P); const W = writer(P);
    for (const [kind, T] of [['movie', 'Movie'], ['series', 'Series']]) {
      say(`Loading ${kind === 'movie' ? 'movies' : 'series'}`); const cats = new Map(); let i = 0;
      for (;;) {
        const r = await net.json(`${jbase(P)}/Users/${P.meta.uid}/Items?IncludeItemTypes=${T}&Recursive=true&SortBy=SortName&Fields=Genres,Overview,DateCreated,MediaSources&StartIndex=${i}&Limit=500`, { headers: jh(P), timeout: 60000 });
        for (const x of r.Items || []) {
          const g = x.Genres?.[0] || 'Other'; if (!cats.has(g)) { W.cat(kind, g, g, cats.size); cats.set(g, 1); }
          await W.add(kind, { sid: x.Id, name: x.Name, cat: g, year: x.ProductionYear, rating: x.CommunityRating, added: day(x.DateCreated), logo: x.ImageTags?.Primary ? jimg(P, x.Id, 'Primary', x.ImageTags.Primary) : '', ext: (x.MediaSources?.[0]?.Container || x.Container || 'mkv').split(',')[0], extra: { plot: x.Overview, bg: x.BackdropImageTags?.length ? jimg(P, x.Id, 'Backdrop/0') : '', dur: ticks(x.RunTimeTicks) } });
        }
        i += (r.Items || []).length; say.count(i); if (!r.Items?.length || i >= r.TotalRecordCount) break;
      }
    }
    return { counts: await W.done(['live', 'movie', 'series'], say) };
  }

  // ---- Plex (password field holds the token)
  const ph = P => ({ 'X-Plex-Token': P.password, Accept: 'application/json', 'X-Plex-Client-Identifier': 'vaultt-windows', 'X-Plex-Product': 'Vaultt' });
  const pimg = (P, p) => p ? P.base + p : '';
  async function plex(P, say) {
    say('Reading libraries'); const W = writer(P), secs = (await net.json(P.base + '/library/sections', { headers: ph(P) })).MediaContainer.Directory || [];
    const cats = { movie: new Map(), series: new Map() };
    for (const s of secs.filter(x => x.type === 'movie' || x.type === 'show')) {
      const kind = s.type === 'movie' ? 'movie' : 'series'; let i = 0; say(`Loading ${s.title}`);
      for (;;) {
        const mc = (await net.json(`${P.base}/library/sections/${s.key}/all?type=${s.type === 'movie' ? 1 : 2}&X-Plex-Container-Start=${i}&X-Plex-Container-Size=500`, { headers: ph(P), timeout: 60000 })).MediaContainer, L = mc.Metadata || [];
        for (const x of L) {
          const g = x.Genre?.[0]?.tag || s.title; if (!cats[kind].has(g)) { W.cat(kind, g, g, cats[kind].size); cats[kind].set(g, 1); }
          await W.add(kind, { sid: x.ratingKey, name: x.title, cat: g, year: x.year, rating: x.rating || x.audienceRating, added: x.addedAt, logo: pimg(P, x.thumb), ext: x.Media?.[0]?.container || 'mkv', url: x.Media?.[0]?.Part?.[0]?.key || '', extra: { plot: x.summary, bg: pimg(P, x.art), dur: Math.round((x.duration || 0) / 1000) } });
        }
        i += L.length; say.count(i); if (!L.length || i >= (mc.totalSize ?? mc.size)) break;
      }
    }
    return { counts: await W.done(['live', 'movie', 'series'], say) };
  }

  async function test(P0) {
    const P = full({ ...P0, meta: P0.meta || {} });
    if (P.type === 'xtream') await xtreamLogin(P);
    else if (P.type === 'plex') { if (!P.password) throw new Error('Enter your Plex token'); await net.json(P.base + '/library/sections', { headers: ph(P) }); }
    else if (P.type === 'm3u') { if (!P.url && !P.meta.file) throw new Error('Enter the playlist address or choose a file'); }
    else await jfLogin(P);
  }
  const imp = { xtream, m3u, jellyfin: jelly, emby: jelly, plex };

  // ---- details, cached for a day
  async function detail(it) {
    const c = S.get('SELECT * FROM details WHERE key=?', it.key), ex = it.extra ? JSON.parse(it.extra) : {};
    if (c && Date.now() - c.ts < (it.kind === 'series' ? 6 : 72) * 36e5) return JSON.parse(c.json);
    const P = full(it.pl); let d = { plot: ex.plot || '', bg: ex.bg || '', genre: ex.genre || '', dur: ex.dur || 0, cast: '', director: '', trailer: '', seasons: [] };
    const group = eps => { const m = new Map(); for (const e of eps.sort((a, b) => a.s - b.s || a.e - b.e)) { if (!m.has(e.s)) m.set(e.s, []); m.get(e.s).push(e); } return [...m].map(([n, eps]) => ({ n, name: n ? `Season ${n}` : 'Specials', eps })); };
    try {
      if (P.type === 'xtream' && it.kind === 'movie') {
        const r = await net.json(xt(P, 'get_vod_info', '&vod_id=' + encodeURIComponent(it.sid))), i = Array.isArray(r.info) ? {} : r.info || {};
        d = { ...d, plot: i.plot || i.description || d.plot, bg: arr(i.backdrop_path)[0] || d.bg, genre: i.genre || '', dur: num(i.duration_secs), cast: i.cast || i.actors || '', director: i.director || '', trailer: i.youtube_trailer || '', date: i.releasedate || i.release_date || '' };
      } else if (P.type === 'xtream') {
        const r = await net.json(xt(P, 'get_series_info', '&series_id=' + encodeURIComponent(it.sid))), i = Array.isArray(r.info) ? {} : r.info || {}, eps = [];
        for (const [sn, L] of Object.entries(r.episodes || {})) for (const e of arr(L)) { const ei = Array.isArray(e.info) ? {} : e.info || {}; eps.push({ id: String(e.id), s: num(e.season ?? sn), e: num(e.episode_num), t: String(e.title || '').replace(/^.*?S\d+\s*E\d+[\s\-:.]*/i, '') || `Episode ${e.episode_num}`, ext: e.container_extension || 'mp4', plot: ei.plot || '', logo: ei.movie_image || '', dur: num(ei.duration_secs) }); }
        d = { ...d, plot: i.plot || d.plot, bg: arr(i.backdrop_path)[0] || d.bg, genre: i.genre || d.genre, cast: i.cast || '', director: i.director || '', trailer: i.youtube_trailer || '', seasons: group(eps) };
      } else if (P.type === 'm3u' && it.kind === 'series') d.seasons = group((ex.eps || []).map((e, n) => ({ ...e, id: `s${e.s}e${e.e}-${n}`, t: e.t || `Episode ${e.e}` })));
      else if (P.type === 'jellyfin' || P.type === 'emby') {
        const r = await net.json(`${jbase(P)}/Users/${P.meta.uid}/Items/${it.sid}`, { headers: jh(P) });
        d.genre = (r.Genres || []).join(', '); d.cast = (r.People || []).filter(x => x.Type === 'Actor').slice(0, 8).map(x => x.Name).join(', '); d.director = (r.People || []).filter(x => x.Type === 'Director').map(x => x.Name).join(', ');
        if (it.kind === 'series') d.seasons = group(((await net.json(`${jbase(P)}/Shows/${it.sid}/Episodes?UserId=${P.meta.uid}&Fields=Overview,MediaSources`, { headers: jh(P) })).Items || []).map(e => ({ id: e.Id, s: e.ParentIndexNumber || 0, e: e.IndexNumber || 0, t: e.Name, plot: e.Overview || '', dur: ticks(e.RunTimeTicks), logo: e.ImageTags?.Primary ? jimg(P, e.Id, 'Primary', e.ImageTags.Primary) : '', ext: (e.MediaSources?.[0]?.Container || 'mkv').split(',')[0] })));
      } else if (P.type === 'plex') {
        const x = (await net.json(`${P.base}/library/metadata/${it.sid}`, { headers: ph(P) })).MediaContainer.Metadata[0];
        d.genre = (x.Genre || []).map(g => g.tag).join(', '); d.cast = (x.Role || []).slice(0, 8).map(g => g.tag).join(', '); d.director = (x.Director || []).map(g => g.tag).join(', ');
        if (it.kind === 'series') d.seasons = group(((await net.json(`${P.base}/library/metadata/${it.sid}/allLeaves`, { headers: ph(P) })).MediaContainer.Metadata || []).map(e => ({ id: String(e.ratingKey), s: e.parentIndex || 0, e: e.index || 0, t: e.title, plot: e.summary || '', dur: Math.round((e.duration || 0) / 1000), logo: pimg(P, e.thumb), ext: e.Media?.[0]?.container || 'mkv', url: e.Media?.[0]?.Part?.[0]?.key })));
      }
    } catch (e) { log('detail', e.message); if (c) return JSON.parse(c.json); d.error = e.message; return d; }
    S.run('INSERT INTO details VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET ts=excluded.ts,json=excluded.json', it.key, Date.now(), JSON.stringify(d));
    return d;
  }

  // ---- turning a library entry into something playable
  const stamp = (sec, tz) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(sec * 1000)).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}:${p.hour}-${p.minute}`; };
  async function resolve(it, epId, cu) {
    const P = full(it.pl), ex = it.extra ? JSON.parse(it.extra) : {}, headers = ex.headers || {};
    const ep = epId ? (await detail(it)).seasons.flatMap(s => s.eps).find(e => e.id === epId) : null;
    if (it.kind === 'series' && !ep) throw new Error('That episode is no longer available');
    const x = ep || it, ext = x.ext;
    if (P.type === 'xtream') {
      const b = S.settings.remoteUrls && P.meta.remote || P.base, up = `${encodeURIComponent(P.username)}/${encodeURIComponent(P.password)}`;
      if (it.kind === 'live') {
        if (cu) { let tz = P.meta.tz; try { stamp(0, tz); } catch { tz = 'UTC'; } return { url: `${b}/timeshift/${up}/${Math.ceil((cu.stop - cu.start) / 60)}/${stamp(cu.start, tz)}/${it.sid}.ts`, headers, live: false, ext: 'ts', dur: cu.stop - cu.start, cu: true }; }
        const f = S.settings.streamFormat; return { url: `${b}/live/${up}/${it.sid}.${f}`, headers, live: true, ext: f };
      }
      return { url: `${b}/${it.kind === 'movie' ? 'movie' : 'series'}/${up}/${ep ? ep.id : it.sid}.${ext}`, headers, live: false, ext, dur: ep?.dur };
    }
    if (P.type === 'm3u') {
      let url = ep ? ep.url : it.url;
      if (cu) {
        const now = Math.floor(Date.now() / 1000), v = { start: cu.start, utc: cu.start, end: cu.stop, utcend: cu.stop, timestamp: now, lutc: now, duration: cu.stop - cu.start, offset: now - cu.start };
        const src = ex.cus || (ex.cu === 'shift' || !ex.cu ? '?utc={utc}&lutc={lutc}' : ex.cu === 'flussonic' || ex.cu === 'fs' ? null : '?utc={utc}&lutc={lutc}');
        if (src === null) url = url.replace(/\/(index|video|mpegts)?(\.m3u8)?$/, '') + `/archive-${cu.start}-${cu.stop - cu.start}.m3u8`;
        else { const f = src.replace(/\$?\{(\w+)(?::\w+)?\}/g, (m, k) => v[k] ?? m); url = /^https?:/.test(f) ? f : url + (url.includes('?') ? f.replace(/^\?/, '&') : f); }
      }
      return { url, headers: ep?.headers || headers, live: it.kind === 'live' && !cu, ext: (url.split('?')[0].match(/\.(\w{2,4})$/) || [])[1] || '', dur: cu ? cu.stop - cu.start : 0, cu: !!cu };
    }
    if (P.type === 'plex') return { url: P.base + (ep ? ep.url : it.url), headers: { 'X-Plex-Token': P.password }, live: false, ext, dur: ep?.dur || ex.dur };
    return { url: `${jbase(P)}/Videos/${ep ? ep.id : it.sid}/stream?static=true`, headers: { 'X-Emby-Token': S.dec(P.meta.token) }, live: false, ext, dur: ep?.dur || ex.dur };
  }
  // image addresses for private servers need the token added at fetch time, never stored in the library
  function imgHeaders(url) { for (const r of S.all("SELECT * FROM playlists WHERE type IN ('plex','jellyfin','emby')")) { const P = full(r); if (url.startsWith(P.base)) return P.type === 'plex' ? { 'X-Plex-Token': P.password } : { 'X-Emby-Token': S.dec(P.meta.token) }; } return {}; }
  const epgUrls = r => { const P = full(r); if (P.meta.epgOverride) return [P.meta.epgOverride]; if (P.type === 'xtream') return [`${P.base}/xmltv.php?username=${encodeURIComponent(P.username)}&password=${encodeURIComponent(P.password)}`]; return (P.meta.epg || '').split(',').map(s => s.trim()).filter(Boolean); };
  async function shortEpg(it) { // for channels the XMLTV guide does not cover
    const P = full(it.pl); if (P.type !== 'xtream') return [];
    const get = (a, x = '') => net.json(xt(P, a, `&stream_id=${encodeURIComponent(it.sid)}${x}`), { timeout: 12000 }).then(r => arr(r?.epg_listings));
    let L = []; try { L = await get('get_simple_data_table'); } catch {} if (!L.length) L = await get('get_short_epg', '&limit=40');
    const b = s => { try { return Buffer.from(s || '', 'base64').toString('utf8'); } catch { return ''; } };
    // some panels only give wall-clock times in the server's own time zone
    const wall = s => { const t = Date.parse(String(s || '').replace(' ', 'T') + 'Z') / 1000; if (!t) return 0; try { const z = stamp(t, P.meta.tz).match(/\d+/g).map(Number); return t - (Date.UTC(z[0], z[1] - 1, z[2], z[3], z[4]) / 1000 - Math.floor(t / 60) * 60); } catch { return t; } };
    return L.map(e => ({ start: num(e.start_timestamp) || wall(e.start), stop: num(e.stop_timestamp || e.end_timestamp) || wall(e.end || e.stop), title: b(e.title), descr: b(e.description) })).filter(e => e.start && e.stop > e.start).sort((a, b) => a.start - b.start);
  }
  return { full, test, import: (P, say) => imp[P.type](P, say), detail, resolve, imgHeaders, epgUrls, shortEpg };
};
