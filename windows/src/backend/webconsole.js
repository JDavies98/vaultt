// Optional page on the home network for adding playlists from a phone or laptop. Off by default, PIN protected.
const http = require('http'), os = require('os'), crypto = require('crypto');
module.exports = function (S, api, log) {
  let srv = null, tokens = new Set(), fails = [], error = '';
  const ips = () => Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
  const allow = { playlists: 1, addPlaylist: 1, removePlaylist: 1, refreshPlaylist: 1 };
  const page = `<!doctype html><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1"><title>Vaultt console</title><style>:root{color-scheme:dark}*{box-sizing:border-box}body{font:16px/1.5 "Segoe UI",system-ui,sans-serif;background:#12151b;color:#edf0f5;margin:0 auto;max-width:520px;padding:24px 18px}h1{font-size:24px}h2{font-size:17px;margin:28px 0 8px;color:#9aa4b5}input,select,button{font:inherit;width:100%;padding:13px 15px;border-radius:12px;border:1px solid #2b3240;background:#1b2029;color:inherit;margin:5px 0}button{background:#ffb938;color:#201600;font-weight:650;border:0;cursor:pointer}.r{display:flex;gap:10px;align-items:center;background:#1b2029;border-radius:12px;padding:10px 14px;margin:6px 0}.r span{flex:1}.r button{width:auto;padding:7px 12px;background:#2b3240;color:#edf0f5}#m{min-height:24px;color:#ffb938}</style><h1>Vaultt console</h1><div id=a></div><p id=m role=status></p><script>
let T='';const $=s=>document.querySelector(s),esc=s=>String(s).replace(/[&<>"]/g,c=>'&#'+c.charCodeAt()+';');const call=async(m,...a)=>{const r=await fetch('/api/'+m,{method:'POST',headers:{'x-t':T,'content-type':'application/json'},body:JSON.stringify(a)});const j=await r.json();if(j.error)throw Error(j.error);return j.ok};const say=t=>$('#m').textContent=t;
function login(){$('#a').innerHTML='<form><label>PIN shown in the app<input id=p inputmode=numeric autocomplete=off></label><button>Open</button></form>';$('form').onsubmit=async e=>{e.preventDefault();try{T=await call('login',$('#p').value.trim());say('');main()}catch(x){say(x.message)}}}
async function main(){const L=await call('playlists');$('#a').innerHTML='<h2>Playlists</h2>'+(L.map(p=>'<div class=r><span>'+esc(p.name)+'</span><button data-f="'+p.id+'">Refresh</button><button data-d="'+p.id+'">Remove</button></div>').join('')||'<p>None yet.</p>')+'<h2>Add a playlist</h2><form><select id=t><option value=xtream>Xtream<option value=m3u>M3U<option value=jellyfin>Jellyfin<option value=emby>Emby<option value=plex>Plex</select><input id=n placeholder=Name required><input id=u placeholder="Server or playlist address" required><input id=s placeholder=Username class=c><input id=w type=password placeholder=Password class=c><button>Add playlist</button></form>';
const sw=()=>{const t=$('#t').value;$('#s').hidden=t=='m3u'||t=='plex';$('#w').hidden=t=='m3u';$('#w').placeholder=t=='plex'?'Plex token':'Password'};$('#t').onchange=sw;sw();
$('form').onsubmit=async e=>{e.preventDefault();say('Checking…');try{await call('addPlaylist',{type:$('#t').value,name:$('#n').value,url:$('#u').value,username:$('#s').value,password:$('#w').value});say('Added. It is loading on your PC now.');main()}catch(x){say(x.message)}};
$('#a').onclick=async e=>{const d=e.target.dataset;try{if(d.f){await call('refreshPlaylist',d.f);say('Refreshing')}if(d.d&&confirm('Remove this playlist?')){await call('removePlaylist',d.d);main()}}catch(x){say(x.message)}}}login()</script>`;
  function start() {
    stop(); if (!S.settings.consoleOn) return; if (!S.settings.consolePin) S.set({ consolePin: String(crypto.randomInt(100000, 1000000)) });
    srv = http.createServer((q, r) => {
      const js = o => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(o)); };
      if (q.method === 'GET') { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }); return r.end(page); }
      let b = ''; q.on('data', d => { b += d; if (b.length > 1e5) q.destroy(); }); q.on('end', async () => {
        try {
          if (!/json/.test(q.headers['content-type'] || '')) throw new Error('Bad request');
          const m = q.url.replace('/api/', ''), a = JSON.parse(b || '[]');
          if (m === 'login') { const t = Date.now(); fails = fails.filter(x => t - x < 3e5); if (fails.length >= 8) throw new Error('Too many tries. Wait five minutes.'); if (String(a[0]) !== S.settings.consolePin) { fails.push(t); throw new Error('That PIN is not right'); } const k = crypto.randomBytes(18).toString('hex'); tokens.add(k); return js({ ok: k }); }
          if (!tokens.has(q.headers['x-t']) || !allow[m]) throw new Error('Sign in again');
          js({ ok: await api[m](...a) ?? true });
        } catch (e) { js({ error: e.message }); }
      });
    });
    error = ''; srv.on('error', e => { error = e.code === 'EADDRINUSE' ? 'Another program is using that port' : e.message; log('console', error); }); srv.listen(S.settings.consolePort, '0.0.0.0');
  }
  function stop() { srv?.close(); srv?.closeAllConnections?.(); srv = null; tokens.clear(); }
  return { start, stop, info: () => ({ on: !!srv && !error, error, urls: ips().map(i => `http://${i}:${S.settings.consolePort}`), pin: S.settings.consolePin }) };
};
