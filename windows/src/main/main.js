const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, safeStorage, utilityProcess, powerSaveBlocker, Notification, screen, session } = require('electron');
const path = require('path'), fs = require('fs'), crypto = require('crypto'), brand = require('../brand.json');
const TEST = process.env.VAULTT_TEST_DIR; app.setName(brand.name); app.setPath('userData', TEST || path.join(app.getPath('appData'), brand.name)); if (!process.windowsStore) app.setAppUserModelId(brand.id);
if (!TEST || process.env.VAULTT_OLD_DIR) { // early test builds were called Wren: bring their library along
  const old = process.env.VAULTT_OLD_DIR || path.join(app.getPath('appData'), 'Wren'), now = app.getPath('userData');
  try { if (fs.existsSync(path.join(old, 'library.db')) && !fs.existsSync(path.join(now, 'library.db'))) { fs.mkdirSync(now, { recursive: true }); for (const f of fs.readdirSync(old)) if (/^(library\.db(-wal)?|key\.bin|window\.json|Local State|playlist-.*\.m3u)$/.test(f)) fs.copyFileSync(path.join(old, f), path.join(now, f)); } } catch (e) { console.error('move', e.message); }
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
if (process.env.ELECTRON_RUN_AS_NODE) delete process.env.ELECTRON_RUN_AS_NODE;
let win, tray, back, url, quitting = false, block = null, info = { active: 0, scheduled: 0 }, closeToTray = true, seq = 0; const waits = new Map();
if (!app.requestSingleInstanceLock()) app.quit(); else {
  app.on('second-instance', show); app.whenReady().then(boot).catch(e => { dialog.showErrorBox(brand.name + ' could not start', String(e?.message || e)); app.exit(1); });
}
function show() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
const res = (...p) => path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../vendor'), ...p);
function key() { // the library key is itself protected by Windows (DPAPI) for this user account
  const f = path.join(app.getPath('userData'), 'key.bin'), can = safeStorage.isEncryptionAvailable();
  if (fs.existsSync(f)) { const b = fs.readFileSync(f); try { return b[0] === 1 ? safeStorage.decryptString(b.subarray(1)) : b.subarray(1).toString(); } catch { fs.renameSync(f, f + '.old'); } }
  const k = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, Buffer.concat([Buffer.from([can ? 1 : 0]), can ? safeStorage.encryptString(k) : Buffer.from(k)]), { mode: 0o600 }); return k;
}
const ask = (m, ...a) => new Promise(r => { const id = ++seq; waits.set(id, r); back.postMessage({ id, m, a }); setTimeout(() => { if (waits.delete(id)) r(null); }, 4000); });
async function startBackend(port) {
  const ff = process.env.VAULTT_FFMPEG || (process.platform === 'win32' ? app.isPackaged ? res('ffmpeg.exe') : res('win', 'ffmpeg.exe') : 'ffmpeg');
  const cfg = { dir: app.getPath('userData'), key: key(), ff, uiDir: path.join(app.getAppPath(), 'dist-ui'), videos: TEST ? path.join(TEST, 'Videos') : app.getPath('videos'), port };
  back = utilityProcess.fork(path.join(__dirname, '../backend/host.js'), [], { serviceName: 'Vaultt library', stdio: 'pipe' }); let errs = ''; back.stderr.on('data', d => { errs = (errs + d).slice(-3000); if (TEST) process.stderr.write(d); }); back.stdout.on('data', d => TEST && process.stdout.write(d));
  return new Promise((ok, no) => {
    back.on('message', m => { if (m.ready) ok(m.url); else if (m.fail) no(new Error(m.fail)); else if (m.notify) { if (Notification.isSupported()) { const n = new Notification({ ...m.notify, icon: path.join(__dirname, '../../build/icon.png') }); n.on('click', show); n.show(); } } else if (m.id) { waits.get(m.id)?.(m.r); waits.delete(m.id); } });
    back.on('exit', c => { no(new Error('The library service stopped (' + c + '). ' + errs.slice(-600))); if (!quitting && url) startBackend().then(u => { url = u; win?.loadURL(u); }).catch(e => { dialog.showErrorBox(brand.name, e.message); app.exit(1); }); });
    back.postMessage({ start: cfg });
  });
}
async function boot() {
  url = await startBackend();
  const sf = path.join(app.getPath('userData'), 'window.json'); let b = {}; try { b = JSON.parse(fs.readFileSync(sf)); } catch {} if (b.x != null && !screen.getAllDisplays().some(d => b.x < d.bounds.x + d.bounds.width - 80 && b.x + b.width > d.bounds.x + 80 && b.y >= d.bounds.y - 10 && b.y < d.bounds.y + d.bounds.height - 80)) b = {};
  win = new BrowserWindow({ width: b.width || 1440, height: b.height || 900, x: b.x, y: b.y, minWidth: 860, minHeight: 560, show: false, backgroundColor: '#000000', title: brand.name, icon: path.join(__dirname, '../../build/icon.png'), titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#a1a1a6', height: 44 }, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false } });
  if (b.max) win.maximize(); win.setMenuBarVisibility(false); Menu.setApplicationMenu(null);
  session.defaultSession.setSpellCheckerEnabled(false);
  session.defaultSession.setPermissionRequestHandler((w, p, cb) => cb(['fullscreen', 'clipboard-sanitized-write', 'mediaKeySystem'].includes(p)));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; }); win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(new URL(url).origin)) e.preventDefault(); });
  const save = () => { if (!win || win.isFullScreen()) return; const max = win.isMaximized(); fs.writeFileSync(sf, JSON.stringify({ ...(win.getNormalBounds()), max })); };
  win.on('enter-full-screen', () => win.webContents.send('fs', true)); win.on('leave-full-screen', () => win.webContents.send('fs', false));
  win.on('maximize', () => { if (pip) setImmediate(() => setPip(false)); }); // in the floating player, maximise means back to the app
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.on('close', async e => {
    if (quitting) return; e.preventDefault(); if (pip) { setPip(false); win.webContents.send('pip-close'); return; } save(); const j = await ask('jobsBusy') || {}, s = await ask('settings') || {};
    if (s.closeToTray && (j.scheduled || j.active)) { win.webContents.executeJavaScript('window.__app?.set({play:null})').catch(() => {}); win.hide(); if (!tray.told) { tray.told = true; tray.displayBalloon?.({ title: brand.name + ' is still running', content: 'It will stay in the tray until your recordings and downloads are done.' }); } return; }
    if (j.active) { const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Keep running', 'Stop and quit'], defaultId: 0, cancelId: 0, message: 'A recording or download is in progress', detail: 'Quitting now will stop it. Finished parts are kept.' }); if (r.response === 0) return; } quit();
  });
  win.webContents.on('render-process-gone', () => { if (!quitting) win.loadURL(url); });
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, '../../build/icon.png')).resize({ width: 16, height: 16 })); tray.setToolTip(brand.name); tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open ' + brand.name, click: show }, { type: 'separator' }, { label: 'Quit', click: quit }])); tray.on('click', show);
  await win.loadURL(url);
}
// Floating player: the window itself shrinks and stays on top, so the picture never restarts and no address is shown
let pip = null, pipAt = null, lightBar = false;
const bar = c => { try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: c, height: pip ? 34 : 44 }); } catch {} };
function setPip(on, back = true) {
  if (!win || !!pip === !!on) return;
  if (on) {
    if (win.isFullScreen()) win.setFullScreen(false); const max = win.isMaximized(); if (max) win.unmaximize(); pip = { b: win.getNormalBounds(), max };
    const a = screen.getDisplayMatching(pip.b).workArea, seen = pipAt && screen.getAllDisplays().some(d => { const w = d.workArea; return pipAt.x >= w.x - 40 && pipAt.y >= w.y - 10 && pipAt.x + 80 < w.x + w.width && pipAt.y + 40 < w.y + w.height; });
    win.setMinimumSize(300, 169); win.setAspectRatio(16 / 9); win.setAlwaysOnTop(true, 'floating'); win.setBounds(seen ? pipAt : { width: 480, height: 270, x: a.x + a.width - 504, y: a.y + a.height - 294 }); bar('#ffffff');
  } else {
    const { b, max } = pip; if (!win.isMaximized()) pipAt = win.getNormalBounds(); pip = null; if (win.isMaximized()) win.unmaximize();
    win.setAspectRatio(0); win.setAlwaysOnTop(false); win.setMinimumSize(860, 560); win.setBounds(b); if (max) win.maximize(); bar(lightBar ? '#3a3a3c' : '#a1a1a6'); if (back) win.focus();
  }
  win.webContents.send('pip', !!on);
}
async function quit() { if (quitting) return; quitting = true; const p = new Promise(r => back.once('exit', r)); back.postMessage({ stop: 1 }); await Promise.race([p, new Promise(r => setTimeout(r, 6000))]); app.exit(0); }
app.on('before-quit', e => { if (!quitting && back) { e.preventDefault(); quit(); } }); app.on('window-all-closed', () => {});
const from = f => (e, ...a) => { if (!url || !e.senderFrame?.url.startsWith(new URL(url).origin)) return; return f(...a); };
ipcMain.handle('pickFolder', from(async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0] || null));
ipcMain.handle('saveFile', from(async (name, text) => { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), path.basename(name)) }); if (r.canceled) return false; fs.writeFileSync(r.filePath, text); return true; }));
ipcMain.handle('openPath', from(p => { try { if (fs.statSync(p).isDirectory()) return shell.openPath(p); } catch {} })); ipcMain.handle('showItem', from(p => shell.showItemInFolder(path.normalize(p)))); ipcMain.handle('openExternal', from(u => /^https?:\/\//.test(u) && shell.openExternal(u)));
ipcMain.handle('fullscreen', from(v => win.setFullScreen(v ?? !win.isFullScreen())));
ipcMain.handle('keepAwake', from(v => { if (v && block == null) block = powerSaveBlocker.start('prevent-display-sleep'); else if (!v && block != null) { powerSaveBlocker.stop(block); block = null; } }));
ipcMain.handle('titlebar', from(light => { lightBar = light; if (!pip) bar(light ? '#3a3a3c' : '#a1a1a6'); try { win.setBackgroundColor(light ? '#f5f5f7' : '#000000'); } catch {} }));
ipcMain.handle('pip', from(on => setPip(on)));
ipcMain.handle('pipBar', from(show => pip && bar(show ? '#ffffff' : '#ffffff00')));
ipcMain.on('pipMove', (e, x, y) => { if (pip && Number.isFinite(x) && Number.isFinite(y)) { const b = win.getBounds(); win.setBounds({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height }); } });
