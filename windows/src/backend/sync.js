// Backup files and folder sync (for example through OneDrive). Same format for both; newest change wins on merge.
const crypto = require('crypto'), fs = require('fs'), path = require('path');
module.exports = function (S, log, emit) {
  function snapshot(secrets) {
    const { syncDir, syncOn, recordDir, downloadDir, consolePin, consoleOn, ...settings } = S.settings;
    return { v: 1, ts: Date.now(), settings, setTs: S.kv('setTs') || 0, gone: S.kv('gone') || {}, playlists: S.all('SELECT id,name,type,icon,color,url,username,secret,meta,pos,mod FROM playlists').map(p => { const m = JSON.parse(p.meta); return { ...p, secret: undefined, password: secrets ? S.dec(p.secret) : undefined, url: secrets || !/(password|token|username)=/i.test(p.url) ? p.url : '', meta: { epgOverride: m.epgOverride, hours: m.hours } }; }), profiles: S.all('SELECT * FROM profiles'), favs: S.all('SELECT * FROM favs'), hist: S.all('SELECT * FROM hist') };
  }
  function seal(o, pw) { const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), k = crypto.scryptSync(pw, salt, 32), c = crypto.createCipheriv('aes-256-gcm', k, iv), b = Buffer.concat([c.update(JSON.stringify(o)), c.final()]); return JSON.stringify({ vaultt: 1, enc: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: b.toString('base64') }); }
  function unseal(t, pw) {
    let o; try { o = JSON.parse(t); } catch { throw new Error('This is not a backup file'); }
    if (!o.vaultt && !o.wren) throw new Error('This is not a backup file');
    if (!o.enc) return o.data;
    if (!pw) throw Object.assign(new Error('This backup needs its password'), { needPw: true });
    try { const B = x => Buffer.from(x, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(pw, B(o.salt), 32), B(o.iv)); d.setAuthTag(B(o.tag)); return JSON.parse(d.update(B(o.data), undefined, 'utf8') + d.final('utf8')); } catch { throw new Error('Wrong backup password'); }
  }
  function merge(o) {
    const fresh = []; const gone = { ...(S.kv('gone') || {}) }; for (const [k, t] of Object.entries(o.gone || {})) gone[k] = Math.max(gone[k] || 0, t);
    S.tx(() => {
      for (const p of o.playlists || []) {
        if ((gone[p.id] || 0) > p.mod) continue; const c = S.get('SELECT * FROM playlists WHERE id=?', p.id);
        if (!c) { S.run('INSERT INTO playlists(id,name,type,icon,color,url,username,secret,meta,pos,mod) VALUES(?,?,?,?,?,?,?,?,?,?,?)', p.id, p.name, p.type, p.icon, p.color, p.url, p.username, S.enc(p.password || ''), JSON.stringify(p.meta || {}), p.pos, p.mod); fresh.push(p.id); }
        else if (p.mod > c.mod) { S.run('UPDATE playlists SET name=?,icon=?,color=?,url=?,username=?,secret=?,pos=?,mod=?,meta=? WHERE id=?', p.name, p.icon, p.color, p.url || c.url, p.username, p.password ? S.enc(p.password) : c.secret, p.pos, p.mod, JSON.stringify({ ...JSON.parse(c.meta), ...p.meta }), p.id); if (p.url && p.url !== c.url) fresh.push(p.id); }
      }
      for (const p of o.profiles || []) if ((gone[p.id] || 0) <= p.mod) S.run('INSERT INTO profiles VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,mod=excluded.mod WHERE excluded.mod>mod', p.id, p.name, p.color, p.pos, p.mod);
      for (const f of o.favs || []) S.run('INSERT INTO favs VALUES(?,?,?,?) ON CONFLICT(profile,key) DO UPDATE SET ts=excluded.ts,del=excluded.del WHERE excluded.ts>ts', f.profile, f.key, f.ts, f.del);
      for (const h of o.hist || []) S.run('INSERT INTO hist VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(profile,key,ep) DO UPDATE SET label=excluded.label,pos=excluded.pos,dur=excluded.dur,ts=excluded.ts,del=excluded.del WHERE excluded.ts>ts', h.profile, h.key, h.ep, h.label, h.pos, h.dur, h.ts, h.del);
      for (const [id, t] of Object.entries(gone)) { const p = S.get('SELECT mod FROM playlists WHERE id=?', id); if (p && t > p.mod) { for (const tb of ['items', 'cats']) S.run(`DELETE FROM ${tb} WHERE pl=?`, id); S.run('DELETE FROM playlists WHERE id=?', id); } if (id !== 'me' && S.get('SELECT 1 x FROM profiles WHERE id=? AND mod<?', id, t)) S.run('DELETE FROM profiles WHERE id=?', id); }
      S.kv('gone', gone);
      if ((o.setTs || 0) > (S.kv('setTs') || 0)) { const { syncDir, syncOn, recordDir, downloadDir, consolePin, consoleOn, ...rest } = S.settings; const inc = Object.fromEntries(Object.entries(o.settings || {}).filter(([k]) => k in rest)); S.set(inc); S.kv('setTs', o.setTs); }
    });
    return fresh;
  }
  const file = () => path.join(S.settings.syncDir, 'vaultt-sync.json'), pass = () => S.dec(S.kv('syncPw') || ''); let last = 0, lastErr = '';
  function sync() {
    if (!S.settings.syncOn || !S.settings.syncDir) return []; let fresh = [];
    try { const f = file(); if (fs.existsSync(f)) fresh = merge(unseal(fs.readFileSync(f, 'utf8'), pass())); const tmp = f + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, seal(snapshot(true), pass())); fs.renameSync(tmp, f); last = Date.now(); lastErr = ''; }
    catch (e) { lastErr = e.message; log('sync', e.message); }
    emit('sync', { last, error: lastErr }); return fresh;
  }
  return { export: pw => pw ? seal(snapshot(true), pw) : JSON.stringify({ vaultt: 1, data: snapshot(false) }), import: (t, pw) => merge(unseal(t, pw)), sync, setPw: pw => S.kv('syncPw', S.enc(pw)), status: () => ({ last, error: lastErr }) };
};
