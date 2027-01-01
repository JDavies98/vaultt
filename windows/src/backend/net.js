// Lenient HTTP client: IPTV panels often send slightly malformed headers, so Node's strict parser is relaxed.
const http = require('http'), https = require('https'), zlib = require('zlib');
let UA = 'VLC/3.0.20 LibVLC/3.0.20';
exports.setUA = v => { UA = v || 'VLC/3.0.20 LibVLC/3.0.20'; };
exports.ua = () => UA;

function open(url, o = {}, hops = 0) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch { return reject(new Error('That address is not a valid URL')); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('Only http and https addresses are supported'));
    const lib = u.protocol === 'https:' ? https : http;
    const headers = { 'User-Agent': UA, Accept: '*/*', ...(o.headers || {}) };
    if (o.body && !headers['Content-Length']) headers['Content-Length'] = Buffer.byteLength(o.body);
    if (u.username) headers.Authorization = 'Basic ' + Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password)).toString('base64');
    const req = lib.request(u, { method: o.method || 'GET', headers, insecureHTTPParser: true }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops > 7) return reject(new Error('Too many redirects'));
        const next = new URL(res.headers.location, u);
        const h = { ...(o.headers || {}) };
        if (next.host !== u.host) { delete h.Authorization; delete h['X-Plex-Token']; delete h['X-Emby-Token']; }
        const keep = res.statusCode >= 307;
        return open(next.href, { ...o, headers: h, method: keep ? o.method : 'GET', body: keep ? o.body : undefined }, hops + 1).then(resolve, reject);
      }
      res.finalUrl = u.href; resolve(res);
    });
    req.setTimeout(o.timeout || 30000, () => req.destroy(new Error('The server took too long to answer')));
    req.on('error', e => reject(nice(e, u)));
    if (o.signal) { if (o.signal.aborted) req.destroy(new Error('Cancelled')); else o.signal.addEventListener('abort', () => req.destroy(new Error('Cancelled')), { once: true }); }
    req.end(o.body);
  });
}
function nice(e, u) {
  const m = { ENOTFOUND: `Can't find ${u.hostname}. Check the address`, ECONNREFUSED: `${u.host} refused the connection`, ECONNRESET: `${u.host} dropped the connection`, EAI_AGAIN: 'No internet connection, or DNS is not answering', ETIMEDOUT: `${u.host} did not answer` }[e.code];
  return m ? Object.assign(new Error(m), { code: e.code }) : e;
}
function decoded(res) {
  const enc = res.headers['content-encoding'];
  if (enc === 'gzip' || enc === 'x-gzip') return res.pipe(zlib.createGunzip());
  if (enc === 'deflate') return res.pipe(zlib.createInflate());
  if (enc === 'br') return res.pipe(zlib.createBrotliDecompress());
  return res;
}
async function text(url, o = {}) {
  const res = await open(url, { ...o, headers: { 'Accept-Encoding': 'gzip', ...(o.headers || {}) } });
  const s = decoded(res), chunks = [];
  await new Promise((ok, no) => { s.on('data', c => chunks.push(c)); s.on('end', ok); s.on('error', no); res.on('error', no); res.on('aborted', () => no(new Error('The server closed the connection early'))); });
  const body = Buffer.concat(chunks).toString('utf8');
  if (res.statusCode >= 400) throw Object.assign(new Error(httpMsg(res.statusCode)), { status: res.statusCode, body });
  return body;
}
function httpMsg(c) {
  if (c === 401) return 'The server rejected the username or password (401)';
  if (c === 403) return 'The server refused access (403)';
  if (c === 404) return 'Nothing found at that address (404)';
  return `The server answered with an error (${c})`;
}
async function json(url, o) {
  const t = await text(url, o);
  try { return JSON.parse(t); } catch { throw new Error('The server sent something unexpected instead of data'); }
}
Object.assign(exports, { open, text, json, decoded, httpMsg });
