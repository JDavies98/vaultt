import { h, Fragment, useState, useEffect, useRef, useLayoutEffect, call, st, set, useStore, on, toast, guard, play as playItem, T, img, clock, dur, Icon, IBtn, Btn, Pic, native, saveSettings, recordNow, hue, prog, Step, Toggle, Seg, dayName, useMemo } from './lib.jsx';
import { FFEngine, NativeEngine, caps, parseSubs } from './engine.js';
const CH = { mono: 'Mono', stereo: 'Stereo', 5.1: '5.1', 7.1: '7.1' }; let names; try { names = new Intl.DisplayNames(['en'], { type: 'language' }); } catch {}
const lang = l => { try { return l ? names.of(l) : ''; } catch { return l; } }, trk = (x, i) => [x.title || lang(x.lang) || `Track ${i + 1}`, x.title && lang(x.lang), CH[x.ch] || x.ch, x.codec?.toUpperCase().replace('SUBRIP', '').replace('MOV_TEXT', '')].filter(Boolean).join(' · ');

const epLabel = e => `S${String(e.s).padStart(2, '0')} E${String(e.e).padStart(2, '0')}`;
export function Player({ req }) {
  const s = useStore(), vr = useRef(), fr = useRef(), box = useRef(), R = useRef({ off: 0, cues: [], tries: 0, sess: 0 }).current;
  const [ui, setUi] = useState({ load: true }), up = p => setUi(o => ({ ...o, ...p })), [bar, setBar] = useState(true), [panel, setPanel] = useState(''), [, tick] = useState(0), [info, setInfo] = useState(null), [cue, setCue] = useState(''), [fs, setFs] = useState(false), [fit, setFit] = useState('contain'), [rate, setRate] = useState(1), [delay, setDelay] = useState(0), [num, setNum] = useState(''), [nextEp, setNext] = useState(null), [detail, setDetail] = useState(null), [progs, setProgs] = useState([]), [meta, setMeta] = useState(null), [vars, setVars] = useState([]), [own, setOwn] = useState(null), [mute, setMute] = useState(false), [extra, setExtra] = useState([]), [act, setAct] = useState(0), [pipOn, setPipOn] = useState(false);
  const it = req.item, live = !!req.live, S = s.settings, v = () => vr.current, pos = () => R.off + (v()?.currentTime ?? R.cur ?? 0), total = () => R.total || 0;
  const label = req.epTitle ? `${req.label} · ${req.epTitle}` : req.label;

  const save = (force) => { if (!R.ready || req.job && !req.item.key) return; if (live) return; if (req.cu || it.kind === 'file' || !it.key) return; const p = pos(); if (p > 5 || force) call('progress', it.key, req.ep || '', req.label || '', p, total(), R.next && { id: R.next.id, label: epLabel(R.next), dur: R.next.dur }).catch(() => {}); };
  const kill = () => { R.sess++; clearTimeout(R.zap); clearInterval(R.wait); R.eng?.destroy(); R.eng = null; const x = v(); if (x) { x.pause(); x.removeAttribute('src'); x.load(); } };

  async function loadProgs(off = () => false) { try { const t = Math.floor(Date.now() / 1000), g = await call('guide', { keys: [it.key], from: t - 60, to: t + 12 * 3600 }); let L = Object.values(g.epg)[0] || []; if (!L.some(p => p.stop > t)) L = (await call('programmes', it.key)).filter(p => p.stop > t); if (!off()) setProgs(L); } catch {} }
  // open or reopen the stream. o: {start, audio, sub, trans, engine}
  async function open(o = {}) {
    const fz = fr.current, v0 = v(); if (o.start != null && v0?.videoWidth && v0.readyState >= 2) { fz.width = v0.videoWidth; fz.height = v0.videoHeight; fz.getContext('2d').drawImage(v0, 0, 0); fz.hidden = false; } else if (o.start == null || !R.played) fz.hidden = true;
    kill(); const me = R.sess, x = v(); R.ready = false; R.cues = R.ext || []; R.off = o.start || 0; R.last = { ...R.last, ...o }; up({ load: true, err: '' });
    const eng = o.engine || R.engine || (S.player === 'native' ? 'native' : 'ff'); R.engine = eng;
    try {
      const r = await call('open', { key: it.key, ep: req.ep, cu: req.cu, job: req.job, part: R.part, start: eng === 'ff' ? Math.floor((o.start || 0) * 10) / 10 : 0, audio: R.audio, sub: R.sub, trans: o.trans || R.trans, caps: caps(), engine: eng, known: o.start != null && R.info ? { video: R.info.video, audio: R.info.audio, subs: R.info.subs, dur: R.info.dur } : undefined });
      if (me !== R.sess) return void call('close', r.sid).catch(() => {});
      R.sid = r.sid; R.start = eng === 'ff' ? o.start || 0 : 0; R.off = R.start; if (r.dur) R.total = r.dur; R.live = r.live;
      const cb = { live: r.live, ext: r.ext, onError: e => me === R.sess && fail(e), onEnd: () => me === R.sess && ended() };
      R.eng = eng === 'ff' ? new FFEngine(x, r.ff, cb) : new NativeEngine(x, r.raw, cb); x.playbackRate = rate; x.volume = S.volume; const want = eng === 'native' ? o.start : 0; let t0 = Date.now(), prev = 0;
      if (want) x.addEventListener('loadedmetadata', () => { x.currentTime = want; }, { once: true });
      R.wait = setInterval(() => { // hold until the chosen buffer is filled, or the stream has stopped getting ahead of us
        if (me !== R.sess) return; const a = R.eng.ahead(), slow = Date.now() - t0 > 1500 + S.buffer * 1500; if (a > 0.4 && (a >= S.buffer || R.eng.finished || slow || (x.readyState === 4 && eng === 'native'))) { clearInterval(R.wait); if (!R.hold) x.play().catch(() => {}); R.ready = true; up({ load: false }); setTimeout(() => { if (me === R.sess && fr.current) fr.current.hidden = true; }, 60); if (eng === 'native') check(me); } prev = a; if (Date.now() - t0 > 30000) { clearInterval(R.wait); fail(new Error('timeout')); }
      }, 80);
    } catch (e) { if (me === R.sess) up({ load: false, err: e.message }); }
  }
  // the built-in engine can silently drop sound or picture it does not support
  function check(me) { setTimeout(() => { const x = v(); if (me !== R.sess || !x || x.paused) return; if (S.fallback && x.currentTime > 1.5 && (!x.webkitAudioDecodedByteCount || !x.videoWidth)) { R.tried = { ...R.tried, native: 1 }; if (!R.tried.ff) open({ engine: 'ff', start: live ? undefined : pos() }); } }, 3500); }
  function fail(e) {
    if (e.why) R.err = e.why;
    if (e.codec && !R.trans) { R.trans = true; return open({ ...R.last, start: live ? undefined : pos() }); }
    R.tried = { ...R.tried, [R.engine]: 1 }; const other = R.engine === 'ff' ? 'native' : 'ff', msg = R.err || 'This stream can’t be played right now.'; const refused = /refused this stream|does not exist|moved or deleted/.test(msg);
    if (S.fallback && !R.tried[other] && !refused && !R.played) return open({ engine: other, start: live ? undefined : pos() });
    if (R.played && R.tries < 6) { R.tries++; up({ load: true, note: 'Reconnecting' }); const me = R.sess; return void setTimeout(() => me === R.sess && open({ start: live ? undefined : pos() }), Math.min(8000, 700 * 2 ** R.tries)); }
    kill(); if (fr.current) fr.current.hidden = true; up({ load: false, err: msg });
  }
  function ended() {
    if (R.live) { const me = R.sess; const w = setInterval(() => { if (me !== R.sess) return clearInterval(w); if (!R.eng || R.eng.ahead() < .5) { clearInterval(w); R.played ? fail(new Error('ended')) : fail(new Error('empty')); } }, 300); return; }
    const me = R.sess, w = setInterval(() => { if (me !== R.sess) return clearInterval(w); const x = v(); if (x.ended || (R.eng?.finished && R.eng.ahead() < .15)) { clearInterval(w); if (total() && total() - pos() > 20) { if (R.tries++ < 6) return open({ start: pos() }); return up({ err: R.err || 'The stream stopped early.' }); } done(); } }, 200);
  }
  function done() { if (req.parts && (R.part || 0) + 1 < req.parts.length) { R.part = (R.part || 0) + 1; R.info = null; R.total = 0; return open({}); } save(true); if (nextEp && S.autoNext) goNext(); else if (st.play?.mini) close(); else { up({ over: true }); setBar(true); } }
  const goNext = () => { save(true); playItem({ item: it, ep: nextEp.id, label: epLabel(nextEp), epTitle: nextEp.t }); };

  // ---- start, and restart whenever something new is chosen
  useEffect(() => {
    Object.assign(R, { tries: 0, tried: {}, played: false, engine: null, trans: false, info: null, audio: undefined, sub: undefined, total: 0, err: '', ext: null, part: 0, hold: false, last: {} }); setInfo(null); setCue(''); setNext(null); R.next = null; setPanel(p => live ? p : ''); setDelay(0); up({ load: true, err: '', over: false, note: '' }); setBar(true); poke(); if (!live) setRate(1);
    let off = false; (async () => {
      let start = req.startAt || 0; if (!start && !live && it.key && !req.job) { try { const H = await call('history', it.key), x = H[req.ep || '']; if (req.resume && x && x.pos > 15 && !(x.dur && x.pos / x.dur > .93)) start = Math.max(0, x.pos - 3); } catch {} }
      if (off) return; const zap = live && R.zapped ? Math.max(S.zapDelay, 180) : 0; R.zapped = true; kill(); R.zap = setTimeout(() => open(start ? { start } : {}), zap);
      if (it.kind === 'series' && req.ep) call('nextEpisode', it.key, req.ep).then(n => { if (!off) { R.next = n; setNext(n); } }).catch(() => {});
      setProgs([]); setMeta(null); setVars([]); setDetail(null); if (!live) { setExtra([]); setAct(0); } if (!it.key || it.kind === 'file') return;
      call('byKeys', [it.key]).then(l => !off && l[0] && setDetail(l[0])).catch(() => {});
      call('variants', it.key).then(l => !off && setVars(l)).catch(() => {}); if (live) loadProgs(() => off); else call('detail', it.key).then(d => !off && setMeta(d)).catch(() => {});
      if (live && (req.list || []).length < 2 && it.pl) call('items', { pl: it.pl, kind: 'live', cat: it.cat, limit: 1000, count: false }).then(r => !off && setOwn(r.list)).catch(() => {});
    })();
    if ('mediaSession' in navigator) { navigator.mediaSession.metadata = new MediaMetadata({ title: T(it), artist: label || '' }); const a = { play: toggle, pause: toggle, nexttrack: () => live ? zap(1) : nextEp && goNext(), previoustrack: () => live && zap(-1) }; for (const k in a) try { navigator.mediaSession.setActionHandler(k, a[k]); } catch {} }
    return () => { off = true; save(); clearTimeout(R.zap); };
  }, [req.n]);
  useEffect(() => { native?.keepAwake(true); return () => { kill(); if (R.sid) call('close', R.sid).catch(() => {}); native?.keepAwake(false); native?.fullscreen(false); native?.pip(false); }; }, []);
  useEffect(() => on((t, d) => {
    if (t === 'epg' && live && !d.busy) loadProgs(); if (t === 'fav' && it.key) call('byKeys', [it.key]).then(l => l[0] && setDetail(l[0])).catch(() => {});
    if (!d || d.sid !== R.sid) return; if (t === 'stream') { R.info = { ...d }; if (d.dur && !R.total) R.total = d.dur; if (R.audio == null) R.audio = undefined; setInfo({ ...d }); } if (t === 'stream-error') R.err = d.error; if (t === 'cue') R.cues.push({ a: d.a + R.start, b: d.b + R.start, t: d.t }); if (t === 't0') R.off = R.start + d.off;
  }), [req.n]);
  useEffect(() => { const i = setInterval(() => { // clock, subtitles, progress and stall watch
    const x = v(); if (!x) return; R.cur = x.currentTime; const p = pos(); if (R.ready && !x.paused && x.currentTime > 2 && !R.played) { R.played = true; R.tried = {}; if (live) call('progress', it.key, '', '', 0, 0).then(() => {}).catch(() => {}); } if (R.engine === 'native' && isFinite(x.duration) && x.duration > 0 && !live) R.total = x.duration;
    const c = R.ext || (R.info && R.info.subIdx >= 0) ? R.cues.filter(c => p >= c.a + R.delay && p < c.b + R.delay).slice(-3).map(c => c.t).join('\n') : ''; setCue(o => o === c ? o : c);
    if (R.ready && !x.paused && !R.eng?.finished) { if (x.currentTime !== R.lt) { R.lt = x.currentTime; R.stall = Date.now(); setUi(o => o.note || o.load ? { ...o, note: '', load: false } : o); if (Date.now() - (R.good || 0) > 60000) { R.good = Date.now(); if (x.currentTime > 60) R.tries = 0; } } else if (Date.now() - R.stall > 1200) { setUi(o => o.load ? o : { ...o, load: true }); if (Date.now() - R.stall > 14000) { R.stall = Date.now(); fail(new Error('stall')); } } } else R.stall = Date.now();
    tick(n => (n + 1) % 1e6); if (Date.now() - (R.saved || 0) > 10000 && !x.paused) { R.saved = Date.now(); save(); }
  }, 250); return () => clearInterval(i); }, [req.n]);
  R.delay = delay;

  // ---- controls
  const poke = () => { setBar(true); clearTimeout(R.hide); R.hide = setTimeout(() => { if (!v()?.paused && !R.panel) setBar(false); }, 3200); };
  R.panel = panel; const toggle = () => { const x = v(); if (!x) return; if (ui.over) { up({ over: false }); return open({}); } if (x.paused) { R.hold = false; x.play().catch(() => {}); } else { x.pause(); R.hold = true; } poke(); tick(n => n + 1); };
  const seek = t => { if (live) return; t = Math.max(0, total() ? Math.min(total() - 2, t) : t); up({ over: false }); const x = v(), l = t - R.off; R.saved = 0; if (R.eng?.canSeek(l)) { x.currentTime = l; tick(n => n + 1); } else open({ start: t }); poke(); };
  const list = (req.list || []).length > 1 ? req.list : own || []; const zap = d => { if (!live || list.length < 2) return; const i = list.findIndex(x => x.key === it.key), n = list[(i + d + list.length) % list.length]; if (n) playItem({ item: n, live: true, list }); };
  const close = () => { set({ play: null }); }, full = () => { if (pipOn) native.pip(false); const n = !fs; if (native) native.fullscreen(n); else n ? box.current.requestFullscreen?.() : document.exitFullscreen?.(); setFs(n); };
  const fav = () => guard(call('fav', it.key, !detail?.fav));
  useEffect(() => { if (v()) v().muted = mute || act !== 0; }, [mute, act, req.n]);
  useEffect(() => native?.onFullscreen(setFs), []);
  useEffect(() => native?.onPip(v => v === 'close' ? set({ play: null }) : setPipOn(v)), []);
  // the small window can be dragged by the picture itself
  const grab = e => { if (!pipOn || e.button || e.target.closest('button')) return; const sx = e.screenX, sy = e.screenY, ox = window.screenX, oy = window.screenY; R.moved = false; const mv = m => { const dx = m.screenX - sx, dy = m.screenY - sy; if (!R.moved && Math.abs(dx) + Math.abs(dy) < 5) return; R.moved = true; native.pipMove(ox + dx, oy + dy); }, up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); }; try { e.target.setPointerCapture(e.pointerId); } catch {} window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); }; const setPip = on => { setPanel(''); if (on && st.play?.mini) mini(false); if (on) setFs(false); native?.pip(on); }, pip = () => setPip(!pipOn);
  const vol = x => { x = Math.round(Math.min(1, Math.max(0, x)) * 100) / 100; v().volume = x; setMute(false); clearTimeout(R.vt); set({ settings: { ...st.settings, volume: x } }); R.vt = setTimeout(() => saveSettings({ volume: x }), 500); poke(); };
  const mini = m => { set({ play: { ...st.play, mini: m } }); if (m) { native?.fullscreen(false); setPanel(''); } };
  const setTrack = p => { Object.assign(R, p); if (R.engine !== 'ff') R.engine = 'ff'; R.ext = 'sub' in p ? null : R.ext; open(live ? {} : { start: pos() }); setPanel(''); };
  const loadSub = async () => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.srt,.vtt'; i.onchange = async () => { const f = i.files[0]; if (!f) return; const c = parseSubs(await f.text()); if (!c.length) return toast('No subtitles found in that file'); R.ext = R.cues = c; setPanel(''); toast(`Using ${f.name}`); }; i.click(); };
  const digit = d => { const n = (R.num || '') + d; R.num = n; setNum(n); clearTimeout(R.nt); R.nt = setTimeout(() => { R.num = ''; setNum(''); const c = list.find(x => x.num === +n); c ? playItem({ item: c, live: true, list }) : toast(`No channel ${n} in this list`); }, 1300); };
  useEffect(() => { const f = e => {
    if (st.modal || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return; const m = st.play?.mini; if (m && e.key !== 'MediaPlayPause') return; const k = e.key; let hit = true;
    if (k === ' ' && e.target.tagName === 'BUTTON' && e.target.matches(':focus-visible')) return; if (k === ' ' || k === 'k') toggle(); else if (k === 'f' || k === 'F11') full(); else if (k === 'Escape') { if (pipOn) setPip(false); else if (panel) setPanel(''); else if (fs) full(); else close(); } else if (k === 'm') { setMute(m => !m); poke(); } else if (k === 'p') pip(); else if (k === 'ArrowLeft' && !live) seek(pos() - 10); else if (k === 'ArrowRight' && !live) seek(pos() + 30); else if (live && (k === 'ArrowUp' || k === 'PageUp')) zap(-1); else if (live && (k === 'ArrowDown' || k === 'PageDown')) zap(1); else if (k === 'ArrowUp') vol(S.volume + .05); else if (k === 'ArrowDown') vol(S.volume - .05); else if (k === '+' || k === '=') vol(S.volume + .05); else if (k === '-') vol(S.volume - .05); else if (live && /^\d$/.test(k)) digit(k); else if (k === 'h' && it.key && it.kind !== 'file') fav(); else if (k === 'c' && live) setPanel(panel === 'list' ? '' : 'list'); else if (k === 'Tab' || k === 'Enter') { poke(); hit = false; } else hit = false;
    if (hit) { e.preventDefault(); e.stopPropagation(); } }; window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); });
  const x = v(), p = pos(), tot = total(), T0 = Date.now() / 1000, now = live ? progs.find(g => g.start <= T0 && g.stop > T0) : null, nxt = live ? progs.find(g => g.start >= (now ? now.stop - 60 : T0)) : null, V = info?.video?.[0], rem = tot - p, showNext = nextEp && S.showNext && tot > 90 && rem < 35 && rem > 0 && !live, sel = info?.audioIdx ?? 0;
  const ep = meta?.seasons?.flatMap(e => e.eps).find(e => e.id === req.ep), P = s.playlists.find(q => q.id === it.pl), real = V?.h ? V.h >= 2000 ? '4K' : V.h >= 1000 ? 'FHD' : V.h >= 700 ? 'HD' : 'SD' : '', q = detail?.q || real, late = live && R.eng?.ahead() > 25, cuOk = now && detail?.catchup > 0;
  const big = live ? now?.title || T(it) : req.cu ? req.label : req.epTitle || T(it), small = T(it) !== big ? T(it) : '', desc = live ? now?.descr : ep?.plot || meta?.plot;
  const tags = [P?.name, !live && !req.cu && req.label, R.engine === 'native' ? 'Built-in' : 'FFmpeg', V?.h > 0 && V.h + 'p', V?.fps > 45 && Math.round(V.fps) + ' fps', V?.hdr && 'HDR', info?.trans && 'Converting', mute && 'Muted'].filter(Boolean);
  const [hovT, setHov] = useState(null), pop = k => setPanel(panel === k ? '' : k), hov = e => { const b = e.currentTarget.getBoundingClientRect(); setHov(Math.min(1, Math.max(0, (e.clientX - b.left) / b.width))); };
  const setQ = y => { setPanel(''); if (y.key === it.key) return; playItem(live ? { item: y, live: true, list: list.map(o => o.key === it.key ? y : o) } : { ...req, item: { ...it, ...y }, startAt: p }); };
  const over = t => playItem({ item: it, label: now.title, cu: { start: Math.floor(t), stop: Math.min(now.stop, Math.floor(T0)) } });
  // multi-view: where each picture sits
  const n = req.mini ? 1 : 1 + extra.length, at = i => n === 1 ? null : n === 2 ? { left: i * 50 + '%', top: '0', width: '50%', height: '100%' } : n === 3 ? i === 0 ? { left: '0', top: '0', width: '66.66%', height: '100%' } : { left: '66.66%', top: (i - 1) * 50 + '%', width: '33.34%', height: '50%' } : { left: i % 2 * 50 + '%', top: (i > 1 ? 50 : 0) + '%', width: '50%', height: '50%' };
  const vfit = { objectFit: fit === 'zoom' ? 'cover' : fit, ...at(0) };
  const shown = bar || x?.paused && !ui.load || !!ui.err; useEffect(() => { if (pipOn) native?.pipBar(shown); }, [pipOn, shown]);
  return <div class={'player' + (pipOn ? ' pip' : '') + (bar || x?.paused && !ui.load || panel || ui.err ? '' : ' idle') + (req.mini ? ' mini' : '') + (fs ? ' fs' : '')} ref={box} onPointerDown={grab} onMouseMove={poke} onContextMenu={e => e.preventDefault()}>
    <video ref={vr} style={vfit} onClick={() => pipOn ? R.moved ? (R.moved = false) : (R.ct = setTimeout(toggle, 210)) : req.mini ? mini(false) : panel ? setPanel('') : act ? setAct(0) : (R.ct = setTimeout(toggle, 210))} onDblClick={() => { clearTimeout(R.ct); clearTimeout(R.ct - 1); if (pipOn) setPip(false); else if (!req.mini) full(); }} disablePictureInPicture onWheel={e => !req.mini && vol(S.volume + (e.deltaY < 0 ? .05 : -.05))} onError={() => R.eng && R.ready !== null && v().error && fail(new Error('media'))} playsInline />
    <canvas ref={fr} hidden class="freeze" style={vfit} />
    {!req.mini && extra.map((y, i) => <Tile key={y.key} item={y} slot={'mv' + y.slot} box={at(i + 1)} on={act === i + 1} muted={mute || act !== i + 1} volume={S.volume} max={P?.max} pick={() => { panel ? setPanel('') : setAct(i + 1); poke(); }} close={() => { setExtra(extra.filter(o => o !== y)); setAct(0); }} />)}
    {n > 1 && <i class="mvsel" style={at(act)} />}
    {cue && <div class={'subs ' + S.subBg} style={{ fontSize: `calc(${S.subSize / 100} * clamp(11px, 3.1vw, 54px))`, color: S.subColor, bottom: bar && !req.mini && !pipOn ? `max(${S.subPos}%, 250px)` : `${S.subPos}%` }}>{cue.replace(/<[^>]+>|\{\\[^}]+\}/g, '').split('\n').map(l => <span>{l}</span>)}</div>}
    {ui.load && !ui.err && <div class="pload" style={at(0)}>{live && <Pic src={it.logo} title={T(it)} />}<span class="spin big" />{ui.note && <p>{ui.note}…</p>}</div>}
    {ui.err && <div class="perr" role="alert" style={at(0)}><h2>{T(it)} isn’t playing</h2><p>{ui.err}</p><div class="acts"><Btn kind="pri" icon="refresh" onClick={() => { R.tried = {}; R.tries = 0; R.err = ''; open(live ? {} : { start: p > 5 ? p : 0 }); }}>Try again</Btn>{live && list.length > 1 && <Btn icon="next" onClick={() => zap(1)}>Next channel</Btn>}<Btn onClick={close}>Close</Btn></div></div>}
    {num && <div class="num">{num}</div>}
    {pipOn ? <div class="pipui"><i class="pipdrag" /><div class="pipt"><b>{T(it)}</b><small>{live ? now?.title : label}</small></div>
      <div class="pipc">{live && list.length > 1 ? <IBtn n="prev" s={22} label="Previous channel" onClick={() => zap(-1)} /> : !live && <IBtn n="back10" s={22} label="Back 10 seconds" onClick={() => seek(p - 10)} />}<IBtn cls="pp" n={x?.paused ? 'play' : 'pause'} s={28} label={x?.paused ? 'Play' : 'Pause'} onClick={toggle} />{live && list.length > 1 ? <IBtn n="next" s={22} label="Next channel" onClick={() => zap(1)} /> : !live && <IBtn n="fwd30" s={22} label="Forward 30 seconds" onClick={() => seek(p + 30)} />}</div>
      <div class="pipb"><span class="bar"><i style={{ transform: `scaleX(${live ? now ? (T0 - now.start) / (now.stop - now.start) : 1 : tot ? Math.min(1, p / tot) : 0})` }} /></span><IBtn n={mute ? 'mute' : 'vol'} s={18} label={mute ? 'Unmute' : 'Mute'} onClick={() => setMute(!mute)} /><IBtn n="full" s={18} label="Back to the app" onClick={() => setPip(false)} /></div></div>
      : req.mini ? <div class="mctl"><IBtn n="mini" label="Back to full player" onClick={() => mini(false)} /><IBtn n={x?.paused ? 'play' : 'pause'} label={x?.paused ? 'Play' : 'Pause'} onClick={toggle} /><IBtn n="x" label="Close player" onClick={close} /></div> : <>
      <i class="pdrag" />
      <header class="ptop"><IBtn cls="gl" n="left" s={22} label="Close player" onClick={close} /><span class="sp" />
        {q && <button class="gl qual" aria-label={`Quality: ${q}`} aria-expanded={panel === 'qual'} onClick={() => pop('qual')}>{q}<Icon n="chev" s={15} /></button>}
        <div class="gl volg"><IBtn n={mute || !S.volume ? 'mute' : 'vol'} s={22} label={mute ? 'Unmute' : 'Mute'} onClick={() => setMute(!mute)} /><input type="range" min="0" max="1" step=".01" aria-label="Volume" value={mute ? 0 : S.volume} style={{ '--v': (mute ? 0 : S.volume) * 100 + '%' }} onInput={e => vol(+e.target.value)} /></div>
        <IBtn cls="gl" n="pip" s={22} label="Picture-in-picture" onClick={pip} />
        {live && <IBtn cls={'gl' + (panel === 'list' ? ' act' : '')} n="guide" s={22} label="Channels and schedule" onClick={() => pop('list')} />}
        <IBtn cls={'gl' + (fs ? ' act' : '')} n="full" s={22} label={fs ? 'Leave full screen' : 'Full screen'} onClick={full} /><IBtn cls={'gl' + (panel === 'more' ? ' act' : '')} n="dots" s={22} label="More" onClick={() => pop('more')} /></header>
      {showNext && !panel && <button class="nextep" onClick={goNext}><small>Next episode{S.autoNext ? ` in ${Math.ceil(rem)}s` : ''}</small><b>{nextEp.e}. {nextEp.t}</b></button>}
      {ui.over && <div class="perr over"><h2>{T(it)}</h2><div class="acts">{nextEp && <Btn kind="pri" icon="next" onClick={goNext}>Next episode</Btn>}<Btn icon="refresh" onClick={() => { up({ over: false }); open({}); }}>Watch again</Btn><Btn onClick={close}>Close</Btn></div></div>}
      <footer class="pbar"><div class="prw"><div class="pinfo">{live && <div class="cl" style={{ '--h': hue(T(it)) }}><Pic src={it.logo} title={T(it)} /></div>}{small && <b>{small}{live && detail?.num ? <span class="n">{detail.num}</span> : null}</b>}<h2>{big}</h2>{desc && <p>{desc}</p>}<div class="ptags">{tags.map(t => <em>{t}</em>)}</div></div>
        <div class="pctl">{!live && <IBtn cls="gl" n="back10" s={22} label="Back 10 seconds" onClick={() => seek(p - 10)} />}<IBtn cls="gl" s={26} n={x?.paused ? 'play' : 'pause'} label={x?.paused ? 'Play' : 'Pause'} onClick={toggle} />{!live && <IBtn cls="gl" n="fwd30" s={22} label="Forward 30 seconds" onClick={() => seek(p + 30)} />}{nextEp && <IBtn cls="gl" n="next" s={22} label="Next episode" onClick={goNext} />}
          <div class="gl pill">{it.key && it.kind !== 'file' && <IBtn n={detail?.fav ? 'heartf' : 'heart'} s={23} cls={detail?.fav ? 'act' : ''} label={detail?.fav ? 'Remove from favourites' : 'Add to favourites'} onClick={fav} />}{live && <IBtn n="multi" s={23} cls={panel === 'multi' || extra.length ? 'act' : ''} label="Add a channel alongside" onClick={() => extra.length >= 3 ? toast('You can watch up to four channels at once') : pop('multi')} />}<IBtn n="bubble" s={23} cls={panel === 'subs' ? 'act' : ''} label="Subtitles" onClick={() => pop('subs')} /><IBtn n="wave" s={23} cls={panel === 'audio' ? 'act' : ''} label="Audio" onClick={() => pop('audio')} /></div></div></div>
        {live ? <LiveLine {...{ now, nxt, T0, late, cuOk, hovT, setHov, hov, over }} golive={() => open({})} />
          : <div class="tl vod"><div class="cur"><div class="sk" onMouseMove={hov} onMouseLeave={() => setHov(null)}><span class="bar"><i class="buf" style={{ transform: `scaleX(${tot ? Math.min(1, (p + (R.eng?.ahead() || 0)) / tot) : 0})` }} /><i style={{ transform: `scaleX(${tot ? Math.min(1, p / tot) : 0})` }} /></span>{tot > 0 && <span class="knob" style={{ left: Math.min(1, p / tot) * 100 + '%' }} />}{hovT != null && tot > 0 && <em style={{ left: hovT * 100 + '%' }}>{dur(hovT * tot)}</em>}<input type="range" min="0" max={tot || 1} step="1" value={p} disabled={!tot} aria-label="Position" aria-valuetext={dur(p)} onInput={e => { const t = +e.target.value; clearTimeout(R.sk); R.sk = setTimeout(() => seek(t), 90); }} /></div><div class="tt"><span class="at">{dur(p)}</span><span>{tot ? '−' + dur(tot - p) : ''}</span></div></div></div>}</footer>
      {panel === 'list' && <ChanPanel list={list} cur={it.key} item={detail || it} pick={y => playItem({ item: y, live: true, list })} />}
      {panel === 'multi' && <MultiPick pl={it.pl} title={P?.max > 0 && P.max < extra.length + 2 ? `Your provider allows ${P.max} stream${P.max > 1 ? 's' : ''} at once, so another may be refused.` : 'Choose a channel to watch alongside'} skip={[it.key, ...extra.map(o => o.key)]} pick={y => { const slot = [1, 2, 3].find(k => !extra.some(o => o.slot === k)); setExtra([...extra, { ...y, slot }]); setPanel(''); }} />}
      {panel === 'qual' && <div class="ppop top scroll"><h3>Quality</h3>{vars.length > 1 ? vars.map(y => <Opt on={y.key === it.key} f={() => setQ(y)}><span>{y.q || 'Standard'}<small>{y.name}</small></span></Opt>) : <p class="dim">This is the only version in your playlist{V?.h ? `. It plays at ${V.w} × ${V.h}` : ''}.</p>}</div>}
      {panel === 'audio' && <div class="ppop scroll"><h3>Audio</h3>{info?.audio?.length ? info.audio.map((a, i) => <Opt on={i === sel} f={() => setTrack({ audio: i, sub: info.subIdx })}>{trk(a, i)}</Opt>) : <p class="dim">{R.engine === 'native' ? 'Track choice needs the FFmpeg engine. ' : 'No audio found'}{R.engine === 'native' && <button class="lnk" onClick={() => setTrack({})}>Switch now</button>}</p>}<h3>Sound</h3><div class="prow"><span>Even out volume</span><Toggle label="Even out volume" on={S.normalize} set={async on => { await saveSettings({ normalize: on }); open(live ? {} : { start: p }); }} /></div></div>}
      {panel === 'subs' && <div class="ppop scroll"><h3>Subtitles</h3><Opt on={!R.ext && !(info?.subIdx >= 0)} f={() => { R.ext = null; info?.subIdx >= 0 ? setTrack({ sub: -1, audio: sel }) : setPanel(''); }}>Off</Opt>{info?.subs?.map((a, i) => <Opt on={!R.ext && info.subIdx === i} f={() => setTrack({ sub: i, audio: sel })}>{trk(a, i)}</Opt>)}<Opt on={!!R.ext} icon={R.ext ? 'check' : 'folder'} f={loadSub}>Load a subtitle file</Opt><div class="prow"><span>Delay</span><Step label="Subtitle delay" v={delay} set={setDelay} min={-30} max={30} step={.5} fmt={x => (x > 0 ? '+' : '') + x + 's'} /></div><div class="prow"><span>Size</span><Step label="Subtitle size" v={S.subSize} set={n => saveSettings({ subSize: n })} min={50} max={250} step={10} fmt={x => x + '%'} /></div></div>}
      {panel === 'more' && <div class="ppop top scroll">{live && <Opt icon="rec" f={() => { setPanel(''); recordNow({ ...it, now }); }}>Record</Opt>}{cuOk && <Opt icon="history" f={() => over(now.start)}>Watch from the start</Opt>}{live && list.length > 1 && <><Opt icon="prev" f={() => zap(-1)}>Previous channel</Opt><Opt icon="next" f={() => zap(1)}>Next channel</Opt></>}<Opt icon="mini" f={() => mini(true)}>Keep playing in the corner</Opt><h3>Picture</h3>{[['contain', 'Fit'], ['zoom', 'Zoom to fill'], ['fill', 'Stretch']].map(([k, t]) => <Opt on={fit === k} f={() => setFit(k)}>{t}</Opt>)}{!live && <><h3>Speed</h3><div class="spd">{[.5, .75, 1, 1.25, 1.5, 2].map(r => <button class={rate === r ? 'on' : ''} onClick={() => { setRate(r); v().playbackRate = r; }}>{r}×</button>)}</div></>}<h3>Video engine</h3>{[['ff', 'FFmpeg (plays everything)'], ['native', 'Built-in']].map(([k, t]) => <Opt on={R.engine === k} f={() => { R.tried = {}; R.engine = k; R.info = k === 'ff' ? R.info : null; if (k === 'native') setInfo(null); open({ engine: k, ...(live ? {} : { start: p }) }); setPanel(''); }}>{t}</Opt>)}</div>}
    </>}</div>;
}
const Opt = ({ on, f, children, icon }) => <button class={on ? 'on' : ''} onClick={f}><Icon n={icon || (on ? 'check' : '')} s={18} />{children}</button>;
function LiveLine({ now, nxt, T0, late, cuOk, hovT, setHov, hov, over, golive }) { // the programme so far, where live is, and what is next
  const len = now ? now.stop - now.start : 1, f = now ? Math.min(1, (T0 - now.start) / len) : 1;
  const click = e => { const b = e.currentTarget.getBoundingClientRect(), t = now.start + (e.clientX - b.left) / b.width * len; if (t < T0 - 60) over(t); };
  return <div class="tl"><div class="cur"><div class={'lb' + (cuOk ? ' can' : '')} onMouseMove={cuOk ? hov : undefined} onMouseLeave={() => setHov(null)} onClick={cuOk ? click : undefined}><span class="bar"><i style={{ transform: `scaleX(${f})` }} /></span><span class="knob" style={{ left: f * 100 + '%' }} />{cuOk && hovT != null && hovT < f && <em style={{ left: hovT * 100 + '%' }}>Watch from {clock(now.start + hovT * len)}</em>}</div>
    <div class="tt"><span>{now ? clock(now.start) : 'No guide information'}</span><button class={'lv' + (late ? ' late' : '')} style={{ left: `clamp(225px, ${f * 100}%, 100%)` }} onClick={golive} title="Jump to live"><i />LIVE <b>{clock(T0)}</b></button>{now && !nxt && f < .85 && <span>{clock(now.stop)}</span>}</div></div>
    {now && nxt && <div class="nx"><div class="lb"><span class="bar" /></div><div class="tt"><span title={nxt.title}>{clock(nxt.start)} - {nxt.title}</span></div></div>}</div>;
}
// one extra channel in multi-view: its own stream, silent unless chosen
function Tile({ item, slot, box, on, muted, volume, pick, close, max }) {
  const r = useRef(), [err, setErr] = useState(''), [load, setLoad] = useState(true), [go, again] = useState(0);
  useEffect(() => {
    let dead = false, eng = null, sid = '', tries = 0, last = -1, still = Date.now(), tm = 0;
    const bad = e => { if (dead) return; eng?.destroy(); if (tries++ < 3 && !/refused|does not exist/.test(e.why || '')) { setLoad(true); tm = setTimeout(start, 800 * tries); return; } setLoad(false); setErr(e.why || 'This stream can’t be played right now.'); };
    async function start() {
      try {
        const o = await call('open', { key: item.key, slot, caps: caps(), engine: 'ff' }); if (dead) return void call('close', o.sid).catch(() => {}); sid = o.sid; still = Date.now();
        eng = new FFEngine(r.current, o.ff.replace(/^http:\/\/[^/]+/, new URL(st.imgBase).origin), { live: true, onError: bad, onEnd: () => bad({}) });
      } catch (e) { bad({ why: e.message }); }
    }
    setErr(''); setLoad(true); start();
    const i = setInterval(() => { const x = r.current; if (!eng || eng.dead || !x) return; if (x.paused && eng.ahead() > .5) x.play().catch(() => {}); if (x.currentTime !== last) { last = x.currentTime; still = Date.now(); if (last > .1) setLoad(false); if (last > 30) tries = 0; } else if (Date.now() - still > 14000) { still = Date.now(); bad({}); } }, 400);
    return () => { dead = true; clearInterval(i); clearTimeout(tm); eng?.destroy(); if (sid) call('close', sid).catch(() => {}); };
  }, [go]);
  useEffect(() => { r.current.muted = muted; r.current.volume = volume; }, [muted, volume]);
  return <div class={'tile' + (on ? ' on' : '')} style={box} onClick={pick}><video ref={r} playsInline />{load && !err && <span class="spin big" />}{err && <div class="terr" role="alert"><b>{T(item)} isn’t playing</b><small>{err}{max === 1 ? ' Your provider allows one stream at a time.' : ''}</small><Btn onClick={e => { e.stopPropagation(); again(go + 1); }}>Try again</Btn></div>}<div class="tcap"><b>{T(item)}</b><IBtn n="x" s={16} label={`Close ${T(item)}`} onClick={e => { e.stopPropagation(); close(); }} /></div></div>;
}
function Schedule({ x }) {
  const [L, setL] = useState(null), [st2, setSt] = useState(null), r = useRef(), t = Date.now() / 1000; let day = '';
  const load = () => call('programmes', x.key).then(async l => { setSt(l.length ? null : await call('epgStatus')); setL(l); }).catch(e => { setSt({ err: e.message }); setL([]); });
  useEffect(() => { setL(null); load(); return on((k, d) => { if (k === 'epg' && !d.busy) load(); }); }, [x.key]);
  useLayoutEffect(() => { const b = r.current, n = b?.querySelector('.on') || [...(b?.querySelectorAll('button') || [])].find(n => !n.classList.contains('past')); if (n) b.scrollTop = n.offsetTop - b.offsetTop - b.clientHeight / 3; }, [L]);
  const why = st2 && (st2.err || st2.list?.find(s => s.pl === x.pl)?.error);
  return <div class="plist scroll" ref={r}>{!L ? <span class="spin" /> : !L.length ? <div class="nosch">{st2?.busy ? <><span class="spin" /><p>The TV guide is still loading. The schedule will appear here when it’s ready.</p></> : <><Icon n="guide" s={34} /><p>{why ? `The guide couldn’t be loaded: ${why}` : 'Your provider has no schedule for this channel.'}</p><Btn icon="refresh" onClick={() => call('epgRefresh', 'pl:' + x.pl)}>Refresh guide</Btn></>}</div> : L.map(p => { const d = dayName(p.start), hd = d !== day; day = d; const can = p.stop > t || x.catchup > 0 && t - p.start < x.catchup * 86400; return <Fragment key={p.start}>{hd && <h3>{d}</h3>}<button class={(p.start <= t && p.stop > t ? 'on' : '') + (can ? '' : ' past')} onClick={() => set({ modal: { name: 'programme', item: x, p } })}><time>{clock(p.start)}</time><span>{p.title}</span>{p.stop <= t && can && <Icon n="history" s={15} />}</button></Fragment>; })}</div>;
}
function MultiPick({ pl, title, skip, pick }) { // any channel in the playlist, with a filter
  const [q, setQ] = useState(''), [L, setL] = useState(null);
  useEffect(() => { let off = false; const t = setTimeout(() => call('items', { pl, kind: 'live', q: q.trim() || undefined, limit: 2000, count: false }).then(r => !off && setL(r.list)).catch(() => !off && setL([])), q ? 160 : 0); return () => { off = true; clearTimeout(t); }; }, [q]);
  const S = L?.filter(x => !skip.includes(x.key));
  return <div class="cpanel"><p class="dim">{title}</p><input class="inp" placeholder="Search channels" aria-label="Search channels" value={q} spellcheck={false} onInput={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Escape' && (q ? setQ('') : e.target.blur())} />{!S ? <span class="spin" /> : S.length ? <ChanList key={q} list={S} pick={pick} /> : <p class="dim">No channels found.</p>}</div>;
}
function ChanPanel({ list, cur, item, pick }) {
  const [tab, setTab] = useState('ch');
  return <div class="cpanel"><Seg label="Panel" v={tab} set={setTab} opts={[['ch', 'Channels'], ['sc', 'Schedule']]} />{tab === 'sc' ? <Schedule x={item} /> : <ChanList list={list} cur={cur} pick={pick} />}</div>;
}
function ChanList({ list, cur, pick }) {
  const i0 = list.findIndex(x => x.key === cur), r = useRef(), [sc, setSc] = useState(Math.max(0, i0 * 64 - 200)), [m, setM] = useState({}); useLayoutEffect(() => { r.current.scrollTop = sc; }, []); const a = Math.max(0, Math.floor(sc / 64) - 4), b = Math.min(list.length, a + 24), ks = list.slice(a, b).map(x => x.key).join();
  const twins = useMemo(() => { const seen = new Set(), two = new Set(); for (const x of list) { const k = T(x) + x.q; seen.has(k) ? two.add(k) : seen.add(k); } return two; }, [list.length, list[0]?.key]); // same name and quality: show the playlist's full name
  useEffect(() => { const t = setTimeout(() => call('byKeys', ks.split(',')).then(L => setM(o => ({ ...o, ...Object.fromEntries(L.map(x => [x.key, x])) }))).catch(() => {}), 120); return () => clearTimeout(t); }, [ks]);
  return <div class="clst scroll" ref={r} onScroll={e => setSc(e.target.scrollTop)}><div style={{ height: list.length * 64 }}>{list.slice(a, b).map((x0, j) => { const x = m[x0.key] || x0; return <button key={x.key} class={x.key === cur ? 'on' : ''} style={{ top: (a + j) * 64 }} onClick={() => pick(x)}><div class="cl" style={{ '--h': hue(T(x)) }}><Pic src={x.logo} title={T(x)} /></div><div><b><span>{T(x)}</span>{x.q && <em>{x.q}</em>}</b><small>{twins.has(T(x) + x.q) ? x.name + (x.now ? ' · ' + x.now.title : '') : x.now?.title || x.catName}</small></div></button>; })}</div></div>;
}
