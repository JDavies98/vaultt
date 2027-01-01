const { DatabaseSync } = require('node:sqlite'), crypto = require('crypto'), path = require('path');
const DEFAULTS = {
  updateHours: 0, userAgent: '', remoteUrls: false, streamFormat: 'ts', debug: false,
  askProfile: false, homeSections: [['hero', 1], ['continue', 1], ['guide', 1], ['favorites', 1], ['newMovies', 1], ['newSeries', 1]],
  launch: 'home', groupSimilar: false, cleanNames: true, showFavorites: true, expandSections: true,
  theme: 'dark', accent: 'silver', epgStyle: 'color', epgLayout: 'list', epgAuto: true, epgSources: [],
  player: 'auto', buffer: 1, zapDelay: 0, autoNext: true, showNext: true, fallback: true, autoFirst: false,
  hwEncode: true, deinterlace: true, audioLang: '', audioChannels: 'stereo', volume: 1, normalize: false,
  subLang: '', subsOn: false, subSize: 100, subColor: '#ffffff', subBg: 'shadow', subPos: 8,
  recordDir: '', downloadDir: '', padBefore: 1, padAfter: 3, closeToTray: true, sidebar: true,
  consoleOn: false, consolePort: 8787, consolePin: '', syncDir: '', syncOn: false, sort: {}
};
module.exports = function (dir, key) {
  const db = new DatabaseSync(path.join(dir, 'library.db'));
  db.exec(`PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-32000;
  CREATE TABLE IF NOT EXISTS playlists(id TEXT PRIMARY KEY,name TEXT,type TEXT,icon TEXT,color TEXT,url TEXT,username TEXT,secret TEXT,meta TEXT DEFAULT '{}',updated INT DEFAULT 0,pos INT DEFAULT 0,mod INT DEFAULT 0,error TEXT DEFAULT '');
  CREATE TABLE IF NOT EXISTS cats(pl TEXT,kind TEXT,cid TEXT,name TEXT,pos INT,hidden INT DEFAULT 0,gen INT,PRIMARY KEY(pl,kind,cid));
  CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,key TEXT UNIQUE,pl TEXT,kind TEXT,sid TEXT,name TEXT,title TEXT,year INT,q TEXT,gkey TEXT,cat TEXT,logo TEXT,rating REAL,added INT,ext TEXT,url TEXT,epg TEXT,ech TEXT,num INT,catchup INT DEFAULT 0,extra TEXT,pos INT,gen INT);
  CREATE INDEX IF NOT EXISTS i1 ON items(pl,kind,cat,pos); CREATE INDEX IF NOT EXISTS i2 ON items(pl,kind,added); CREATE INDEX IF NOT EXISTS i3 ON items(pl,kind,gkey); CREATE INDEX IF NOT EXISTS i4 ON items(pl,kind,pos);
  CREATE TABLE IF NOT EXISTS details(key TEXT PRIMARY KEY,ts INT,json TEXT);
  CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,name TEXT,color TEXT,pos INT,mod INT DEFAULT 0);
  CREATE TABLE IF NOT EXISTS favs(profile TEXT,key TEXT,ts INT,del INT DEFAULT 0,PRIMARY KEY(profile,key));
  CREATE TABLE IF NOT EXISTS hist(profile TEXT,key TEXT,ep TEXT DEFAULT '',label TEXT,pos REAL,dur REAL,ts INT,del INT DEFAULT 0,PRIMARY KEY(profile,key,ep));
  CREATE TABLE IF NOT EXISTS epg(src TEXT,ch TEXT,start INT,stop INT,title TEXT,sub TEXT,descr TEXT,cat TEXT,gen INT);
  CREATE INDEX IF NOT EXISTS e1 ON epg(ch,start); CREATE INDEX IF NOT EXISTS e2 ON epg(src,gen); CREATE INDEX IF NOT EXISTS e3 ON epg(start);
  CREATE TABLE IF NOT EXISTS epgsrc(src TEXT PRIMARY KEY,ts INT,count INT,error TEXT);
  CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,type TEXT,key TEXT,ep TEXT,title TEXT,sub TEXT,logo TEXT,file TEXT,state TEXT,done INT DEFAULT 0,total INT DEFAULT 0,start INT DEFAULT 0,stop INT DEFAULT 0,error TEXT DEFAULT '',ts INT,json TEXT DEFAULT '{}');
  CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);`);
  const cache = new Map();
  const q = sql => { let s = cache.get(sql); if (!s) cache.set(sql, s = db.prepare(sql)); return s; };
  const S = {
    db, all: (s, ...a) => q(s).all(...a), get: (s, ...a) => q(s).get(...a), run: (s, ...a) => q(s).run(...a),
    tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    kv(k, v) { if (v === undefined) { const r = S.get('SELECT v FROM kv WHERE k=?', k); return r ? JSON.parse(r.v) : undefined; } S.run('INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v)); },
    settings: null, where: { dir, key: key.toString('hex') },
    set(p) { S.settings = { ...S.settings, ...p }; S.kv('settings', S.settings); return S.settings; },
    enc(t) { if (!t) return ''; const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv); const b = Buffer.concat([c.update(t, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64'); },
    dec(t) { if (!t) return ''; try { const b = Buffer.from(t, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return d.update(b.subarray(28), undefined, 'utf8') + d.final('utf8'); } catch { return ''; } },
    id: () => crypto.randomBytes(8).toString('hex'), close: () => db.close()
  };
  S.settings = { ...DEFAULTS, ...(S.kv('settings') || {}) };
  if (!S.get('SELECT 1 x FROM profiles')) S.run('INSERT INTO profiles VALUES(?,?,?,0,?)', 'me', 'Me', '#D1D1D6', 0);
  if (!S.kv('look12')) { S.kv('look12', 1); if (S.kv('settings')) S.set({ theme: 'dark', accent: 'silver' }); S.run("UPDATE profiles SET color='#D1D1D6' WHERE id='me' AND color='#FFB938'"); } // moves early test builds to the black and silver look
  S.DEFAULTS = DEFAULTS;
  return S;
};
