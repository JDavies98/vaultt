import { h, Fragment, options } from 'preact';
import { useState, useEffect, useRef, useLayoutEffect, useCallback, useMemo } from 'preact/hooks';
export { h, Fragment, useState, useEffect, useRef, useLayoutEffect, useCallback, useMemo };
// plain numbers in style objects mean pixels, whatever the Preact version does
const ov = options.vnode; options.vnode = v => { const y = typeof v.type === 'string' && v.props?.style; if (y && typeof y === 'object') for (const k in y) if (typeof y[k] === 'number' && k[0] !== '-' && !/opacity|zIndex|flex|fontWeight|lineHeight/.test(k)) y[k] += 'px'; ov?.(v); };
export const native = window.vaultt || null;
export async function call(m, ...a) {
  const r = await fetch('../api/' + m, { method: 'POST', body: JSON.stringify(a) }), j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error), { needPw: j.needPw }); return j.ok;
}
const subs = new Set();
export const on = f => (subs.add(f), () => subs.delete(f));
new EventSource('../events').onmessage = e => { const m = JSON.parse(e.data); for (const f of [...subs]) f(m.type, m.data); };
export const useEvent = (f, deps = []) => useEffect(() => on(f), deps);
// one small global store
export const st = { settings: {}, playlists: [], profiles: [], profile: '', page: { name: 'home' }, detail: null, play: null, modal: null, toasts: [], menu: null, importing: {}, sync: {} };
const ls = new Set();
export const set = p => { Object.assign(st, p); for (const f of [...ls]) f(); };
export function useStore() { const [, r] = useState(0); useEffect(() => { const f = () => r(n => n + 1); ls.add(f); return () => ls.delete(f); }, []); return st; }
let tid = 0;
export function toast(text, act) { const id = ++tid; set({ toasts: [...st.toasts.slice(-2), { id, text, act }] }); setTimeout(() => set({ toasts: st.toasts.filter(t => t.id !== id) }), act ? 7000 : 4200); }
export const guard = p => Promise.resolve(p).catch(e => { toast(e.message); return undefined; });
export const saveSettings = p => { set({ settings: { ...st.settings, ...p } }); return guard(call('settings', p)); };
// reload with the progress window open
export const reload = id => { set({ sync: { ...st.sync, [id]: null }, modal: { name: 'sync', id }, menu: null }); return guard(call('refreshPlaylist', id)); };
export const go = page => { set({ page, detail: null, menu: null }); };
export const openDetail = x => set({ detail: x.key, menu: null });
export const play = p => set({ play: { ...p, n: (st.play?.n || 0) + 1, mini: false }, menu: null });
export function openItem(x, list) { if (x.kind === 'live') play({ item: x, live: true, list }); else openDetail(x); }
export const T = x => !x ? '' : st.settings.cleanNames ? x.title : x.name;
export const img = u => u ? st.imgBase + encodeURIComponent(u) : '';
export const clock = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const dayName = t => { const d = new Date(t * 1000), n = new Date(), k = Math.round((new Date(d).setHours(0, 0, 0, 0) - n.setHours(0, 0, 0, 0)) / 864e5); return k === 0 ? 'Today' : k === 1 ? 'Tomorrow' : k === -1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }); };
export const dur = s => { s = Math.max(0, Math.floor(s || 0)); const H = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0'); return H ? `${H}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
export const mins = s => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ' ' + m % 60 + 'm' : ''}` : `${m}m`; };
export const size = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(0) + ' MB' : Math.round(b / 1e3) + ' KB';
export const hue = s => { let n = 7; for (const c of String(s)) n = (n * 31 + c.charCodeAt(0)) >>> 0; return n % 360; };
const P = {
  home: 'M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z', heart: 'M12 20S4 15 4 9.2A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 8 2.2C20 15 12 20 12 20z', live: 'M12 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM8 15.5a5.5 5.5 0 0 1 0-8M16 7.500a5.5 5.5 0 0 1 0 8M5 18.500a10 10 0 0 1 0-14M19 4.500a10 10 0 0 1 0 14M12 13v7', series: 'M4 6h16v10H4zM9 20h6', movie: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9.500h4M4 14.500h4M16 9.500h4M16 14.500h4', guide: 'M4 6h16v14H4zM4 10.500h16M8 3v4M16 3v4M8 14h4', down: 'M12 4v11M7.500 11 12 15.500 16.500 11M5 20h14', rec: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M18.400 5.600l-2.100 2.100M7.700 16.300l-2.100 2.100', plus: 'M12 5v14M5 12h14', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.500 16.500 21 21', chev: 'm9 5 7 7-7 7', left: 'm15 5-7 7 7 7', x: 'M6 6l12 12M18 6 6 18', dots: 'M5 12h.01M12 12h.01M19 12h.01', side: 'M4 5h16v14H4zM9.500 5v14', check: 'm5 12.500 4.500 4.500L19 7.500', refresh: 'M20 12a8 8 0 1 1-2.500-5.800M20 4v4.500h-4.500', edit: 'M5 19h3.500L19 8.500 15.500 5 5 15.500z', trash: 'M5 7h14M10 4h4M7 7l1 13h8l1-13', eye: 'M3 12s3.500-6 9-6 9 6 9 6-3.500 6-9 6-9-6-9-6zM12 14.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z', user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500a7.500 7.500 0 0 1 15 0', tv: 'M4 7h16v12H4zM8 3l4 4 4-4', sport: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 4c3 4.500 3 11.500 0 16M12 4c-3 4.500-3 11.500 0 16M4 12h16', globe: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM4 12h16', star: 'm12 4 2.500 5.200 5.700.8-4.100 4 1 5.700L12 17l-5.100 2.700 1-5.700-4.100-4 5.700-.8z', bolt: 'M13 3 5 14h6l-1 7 8-11h-6z', moon: 'M19 14.500A8 8 0 0 1 9.500 5 8 8 0 1 0 19 14.500z', server: 'M5 4h14v6H5zM5 14h14v6H5zM8.500 7h.01M8.500 17h.01', film: 'M4 5h16v14H4zM10 9.500v5l4.500-2.500z', vol: 'M4 10v4h3.500L12 18V6l-4.500 4zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11', mute: 'M4 10v4h3.500L12 18V6l-4.500 4zM16 9.500l5 5M21 9.500l-5 5', cc: 'M4 6h16v12H4zM10.500 10.500a2 2 0 1 0 0 3M17 10.500a2 2 0 1 0 0 3', full: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5', pip: 'M4 5h16v14H4zM12 12h5v4h-5z', mini: 'M20 10h-6V4M4 14h6v6M14 10l6-6M10 14l-6 6', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', aspect: 'M4 6h16v12H4zM8 10v4M16 10v4', speed: 'M4 16a8 8 0 1 1 16 0M12 16l4-5', folder: 'M4 6h6l2 2h8v11H4z', info: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 11v5M12 8h.01', cloud: 'M7 18a4 4 0 0 1-.5-8A5.500 5.500 0 0 1 17 9.500 4.300 4.300 0 0 1 17 18z', sliders: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM8 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z', link: 'M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.700 5.700l1-1', back10: 'M12 6a7 7 0 1 1-6.500 4.500M12 2.500 8.500 6 12 9.500', fwd30: 'M12 6a7 7 0 1 0 6.500 4.500M12 2.500 15.500 6 12 9.500', multi: 'M7 8V5h14v10h-3M3 8h15v11H3zM10.500 11v5M8 13.500h5', bubble: 'M4 5h16v11H11l-4 4v-4H4zM8 9h4M14.500 9H16M8 12.500h2M12.500 12.500H16', wave: 'M4 10.500v3M8 7v10M12 4v16M16 8v8M20 10.500v3', history: 'M4.500 9A8 8 0 1 1 4 12.500M4 5v4.500h4.500M12 8v4.500l3 2'
};
const F = { play: 'M8 5.200v13.600a.8.8 0 0 0 1.200.7l11-6.800a.8.8 0 0 0 0-1.400l-11-6.800a.8.8 0 0 0-1.200.7z', pause: 'M7 5h3.500v14H7zM13.500 5H17v14h-3.500z', next: 'M5 5.500v13l10-6.500zM16.500 5.500H19v13h-2.500z', stop: 'M6 6h12v12H6z', heartf: P.heart, dot: 'M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z', prev: 'M19 5.500v13L9 12zM5 5.500h2.500v13H5z' };
export const Icon = ({ n, s = 20 }) => F[n] ? <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={F[n]} /></svg> : <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={n === 'dots' ? 3 : 1.8} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{n && <path d={P[n] || P.tv} />}</svg>;
export const PL_ICONS = ['tv', 'live', 'sport', 'movie', 'series', 'globe', 'star', 'bolt', 'moon', 'server'];
export const COLORS = ['#D1D1D6', '#FFB938', '#FF7A59', '#F25F7A', '#5BC8AF', '#58B4F0', '#9DB65A', '#C49BE0'];
export const Logo = ({ s = 22 }) => <img src="logo.svg" width={s} height={s} alt="" draggable={false} />;
export const Badge = ({ p, s = 28 }) => <span class="plbadge" style={{ background: p.color, width: s, height: s }}><Icon n={p.icon} s={s * .62} /></span>;

// ---- shared controls
export const Btn = ({ icon, children, kind = '', ...p }) => <button class={`btn ${kind}`} {...p}>{icon && <Icon n={icon} s={19} />}{children && <span>{children}</span>}</button>;
export const IBtn = ({ n, label, s, cls = '', ...p }) => <button class={'ibtn ' + cls} aria-label={label} title={label} {...p}><Icon n={n} s={s} /></button>;
export const Toggle = ({ on, set, label }) => <button role="switch" aria-checked={!!on} aria-label={label} class={'tgl' + (on ? ' on' : '')} onClick={() => set(!on)}><i /></button>;
export const Row = ({ label, hint, children }) => <div class="row"><div class="rt"><b>{label}</b>{hint && <small>{hint}</small>}</div><div class="rc">{children}</div></div>;
export const Seg = ({ v, set, opts, label }) => <div class="seg" role="radiogroup" aria-label={label}>{opts.map(([k, t]) => <button role="radio" aria-checked={v === k} class={v === k ? 'on' : ''} onClick={() => set(k)}>{t}</button>)}</div>;
export const Step = ({ v, set, min, max, step = 1, fmt = x => x, label }) => <div class="step" aria-label={label}><button aria-label="Less" disabled={v <= min} onClick={() => set(Math.max(min, v - step))}>−</button><output>{fmt(v)}</output><button aria-label="More" disabled={v >= max} onClick={() => set(Math.min(max, v + step))}>+</button></div>;
export const Pick = ({ v, set, opts, label }) => <select class="pick" aria-label={label} value={v} onChange={e => set(e.target.value)}>{opts.map(([k, t]) => <option value={k}>{t}</option>)}</select>;
export function Modal({ title, close, children, wide }) {
  const r = useRef(), prev = useRef(document.activeElement);
  useEffect(() => { (r.current.querySelector('[autofocus]') || r.current).focus(); return () => prev.current?.focus?.(); }, []);
  return <div class="scrim" onMouseDown={e => e.target === e.currentTarget && close()}><div class={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={r} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } if (e.key === 'Tab') { const F = [...r.current.querySelectorAll('button:not(:disabled),input,select,textarea,a[href]')], a = document.activeElement; if (e.shiftKey ? a === F[0] || a === r.current : a === F.at(-1)) { e.preventDefault(); (e.shiftKey ? F.at(-1) : F[0])?.focus(); } } }}><header><h2>{title}</h2><IBtn n="x" label="Close" onClick={close} /></header><div class="mbody">{children}</div></div></div>;
}
export const confirmBox = (title, text, yes, fn) => set({ modal: { name: 'confirm', title, text, yes, fn } });
export const Empty = ({ icon, logo, title, children }) => <div class="empty">{logo ? <Logo s={120} /> : <Icon n={icon} s={44} />}<h2>{title}</h2><div>{children}</div></div>;
export const menuAt = (e, items) => { e.preventDefault(); e.stopPropagation(); let x = e.clientX, y = e.clientY; if (!x && !y) { const b = e.currentTarget.getBoundingClientRect(); x = b.left + 12; y = b.bottom; } set({ menu: { x, y, items: items.filter(Boolean) } }); };

// ---- images fade in, and fall back to a lettered tile
export function Pic({ src, alt = '', cls = '', title }) {
  const [ok, setOk] = useState(0); const r = useRef();
  useLayoutEffect(() => { setOk(r.current?.complete && r.current.naturalWidth ? 1 : 0); }, [src]);
  return <div class={'pic ' + cls} style={ok === 1 ? null : { '--h': hue(title || '') }}>{src && ok >= 0 && <img ref={r} class={ok ? 'in' : ''} src={img(src)} alt={alt} loading="lazy" decoding="async" draggable={false} onLoad={() => setOk(1)} onError={() => setOk(-1)} />}{(!src || ok < 0) && title && <span class="ph">{title}</span>}</div>;
}
export const itemMenu = (x, extra = []) => [
  x.kind !== 'live' && { t: 'Details', i: 'info', f: () => openDetail(x) },
  { t: x.fav ? 'Remove from favourites' : 'Add to favourites', i: x.fav ? 'heartf' : 'heart', f: () => guard(call('fav', x.key, !x.fav)) },
  x.kind === 'movie' && { t: 'Download', i: 'down', f: async () => { if (await guard(call('download', x.key, '', ''))) toast('Added to downloads', { t: 'View', f: () => go({ name: 'downloads' }) }); } },
  x.kind === 'live' && { t: 'Record now', i: 'rec', f: () => recordNow(x) }, x.kind === 'live' && { t: 'Programme list', i: 'guide', f: () => set({ modal: { name: 'programmes', item: x } }) },
  x.pos != null && { t: 'Remove from Continue watching', i: 'x', f: () => guard(call('unwatch', x.key)) }, ...extra];
export async function recordNow(x) { const p = x.now; const id = await guard(call('record', x.key, p ? { stop: p.stop, title: p.title } : {})); if (id) toast(p ? `Recording ${p.title} until ${clock(p.stop + st.settings.padAfter * 60)}` : 'Recording started', { t: 'View', f: () => go({ name: 'recordings' }) }); }
export const Poster = ({ x, w }) => <button class="poster" style={w && { width: w }} onClick={() => openItem(x)} onContextMenu={e => menuAt(e, itemMenu(x))}><Pic src={x.logo} title={T(x)} /><div class="tags">{x.q === '4K' && <em>4K</em>}{x.rating > 0 && <em>{x.rating.toFixed(1)}</em>}{x.n > 1 && <em>{x.n} versions</em>}</div>{!!x.fav && <i class="fv"><Icon n="heartf" s={13} /></i>}<b>{T(x)}</b><small>{[st.settings.cleanNames && x.year || '', x.catName].filter(Boolean).join(' · ')}</small></button>;
export const prog = x => x.kind === 'live' ? x.now ? (Date.now() / 1000 - x.now.start) / (x.now.stop - x.now.start) : 0 : x.dur ? x.pos / x.dur : 0;
export function Wide({ x, list, w }) {
  const p = prog(x), live = x.kind === 'live';
  const f = () => live ? openItem(x, list) : play({ item: x, ep: x.ep, label: x.label, resume: true });
  return <button class="wide" style={w && { width: w }} onClick={f} onContextMenu={e => menuAt(e, itemMenu(x))}><div class={'wpic' + (live ? ' ch' : '')} style={live ? { '--h': hue(T(x)) } : null}><Pic src={x.logo} title={T(x)} />{p > 0 && <span class="bar"><i style={{ transform: `scaleX(${Math.min(1, p)})` }} /></span>}<span class="go"><Icon n="play" s={22} /></span></div>{!!x.fav && <i class="fv"><Icon n="heartf" s={13} /></i>}<b>{live && x.now ? x.now.title : T(x)}</b><small>{live ? x.now ? T(x) : x.catName : [x.label, x.dur > x.pos && mins(x.dur - x.pos) + ' left'].filter(Boolean).join(' · ') || x.catName}</small></button>;
}
export function Shelf({ title, all, children, count }) {
  const r = useRef(), [e, setE] = useState([0, 0]); const up = () => { const n = r.current; if (n) { const v = [n.scrollLeft > 4, n.scrollLeft + n.clientWidth < n.scrollWidth - 4]; setE(o => o[0] === v[0] && o[1] === v[1] ? o : v); } };
  useLayoutEffect(() => { up(); const o = new ResizeObserver(up); o.observe(r.current); return () => o.disconnect(); }, [count]);
  const mv = d => r.current.scrollBy({ left: d * r.current.clientWidth * .85, behavior: 'smooth' });
  return <section class="shelf"><header><h2>{title}</h2>{all && <button class="lnk" onClick={all}>View all</button>}</header><div class="sw">{e[0] ? <button tabIndex={-1} aria-hidden="true" class="arr l" onClick={() => mv(-1)}><Icon n="left" /></button> : null}<div class="strip" ref={r} onScroll={up}>{children}</div>{e[1] ? <button tabIndex={-1} aria-hidden="true" class="arr r" onClick={() => mv(1)}><Icon n="chev" /></button> : null}</div></section>;
}
// ---- grid that only renders what is on screen, so 100,000-item libraries scroll like 100
export function VGrid({ load, dep, minW, rowH, render, gap = 18, onTotal, empty }) {
  const r = useRef(), pages = useRef({}), [total, setTotal] = useState(-1), [v, setV] = useState({ cols: 6, a: 0, b: 6 }), [, tick] = useState(0), gen = useRef(0); const N = 120;
  const need = p => { if (pages.current[p] !== undefined) return; pages.current[p] = null; const g = gen.current; load(p * N, N).then(x => { if (g !== gen.current) return; pages.current[p] = x.list; if (p === 0) { setTotal(x.total); onTotal?.(x.total); } tick(n => n + 1); }).catch(e => { delete pages.current[p]; toast(e.message); }); };
  useLayoutEffect(() => { gen.current++; pages.current = {}; setTotal(-1); need(0); }, [dep]);
  useLayoutEffect(() => {
    const sc = r.current.closest('.scroll'); let raf = 0;
    const calc = () => { raf = 0; if (!r.current) return; const w = r.current.clientWidth, cols = Math.max(1, Math.floor((w + gap) / (minW + gap))), top = sc.getBoundingClientRect().top - r.current.getBoundingClientRect().top, a = Math.max(0, Math.floor(top / rowH) - 2), b = Math.ceil((top + sc.clientHeight) / rowH) + 2; setV(o => o.cols === cols && o.a === a && o.b === b ? o : { cols, a, b }); };
    const q = () => raf ||= requestAnimationFrame(calc); calc(); sc.addEventListener('scroll', q, { passive: true }); const o = new ResizeObserver(q); o.observe(r.current); return () => { sc.removeEventListener('scroll', q); o.disconnect(); cancelAnimationFrame(raf); };
  }, [minW, rowH, total < 0]);
  const rows = Math.ceil(Math.max(0, total) / v.cols), out = [], all = Object.keys(pages.current).flatMap(p => pages.current[p] || []);
  useEffect(() => { if (total > 0) for (let p = Math.floor(v.a * v.cols / N); p <= Math.floor(Math.min(total - 1, v.b * v.cols) / N); p++) need(p); }, [v, total]);
  if (total > 0) for (let i = v.a * v.cols; i < Math.min(total, v.b * v.cols); i++) { const x = pages.current[Math.floor(i / N)]?.[i % N], c = i % v.cols; out.push(<div key={i} class="cell" style={{ width: `calc((100% - ${gap * (v.cols - 1)}px) / ${v.cols})`, left: `calc((100% + ${gap}px) / ${v.cols} * ${c})`, transform: `translateY(${Math.floor(i / v.cols) * rowH}px)`, height: rowH - gap }}>{x ? render(x, all) : <div class="skel" />}</div>); }
  return <div class="vgrid" ref={r} style={{ height: total < 0 ? rowH * 2 : rows * rowH }}>{total === 0 ? empty || <Empty icon="search" title="Nothing here" /> : total < 0 ? <div class="skels">{[...Array(v.cols * 2)].map(() => <div class="skel" style={{ height: rowH - gap }} />)}</div> : out}</div>;
}
