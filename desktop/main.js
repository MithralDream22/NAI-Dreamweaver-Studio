// NAI Dreamweaver Studio — desktop shell (Electron).
// Serves the web app from a private app:// origin, so IndexedDB, localStorage and ES modules work
// exactly as on the web, and adds native file saving.

const { app, BrowserWindow, protocol, net, shell, session, ipcMain, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const APP_NAME = 'NAI Dreamweaver Studio';
app.setName(APP_NAME);

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ window state

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return { width: 1440, height: 920 }; }
}
function saveState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized(), lastDir: prefs.lastDir, downloadDir: prefs.downloadDir }));
  } catch { /* ignore */ }
}
const prefs = { lastDir: null, downloadDir: null };
function savePrefs() { try { const st = loadState(); fs.writeFileSync(stateFile(), JSON.stringify({ ...st, lastDir: prefs.lastDir, downloadDir: prefs.downloadDir })); } catch { /* ignore */ } }

// ------------------------------------------------------------------ log (crashes, errors, generation timeline)
const logFile = () => path.join(app.getPath('userData'), 'dreamweaver.log');
function log(...parts) {
  try {
    const f = logFile();
    try { if (fs.statSync(f).size > 1_000_000) fs.renameSync(f, f + '.old'); } catch { /* no log yet */ }
    fs.appendFileSync(f, `[${new Date().toISOString()}] ${parts.join(' ')}\n`);
  } catch { /* ignore */ }
}
let lastCrash = null;
app.on('child-process-gone', (_e, d) => { log('child process gone:', d.type, d.reason, 'exit', d.exitCode, d.name || ''); if (d.type === 'GPU') lastCrash = lastCrash || { reason: 'GPU process ' + d.reason, at: Date.now(), gpu: true }; });
ipcMain.handle('last-crash', () => { const c = lastCrash; lastCrash = null; return c ? { ...c, log: logFile() } : null; });
ipcMain.handle('log', (_e, msg) => log('app:', String(msg).slice(0, 2000)));
ipcMain.handle('open-log', () => { log('log opened'); return shell.showItemInFolder(logFile()); });

let win = null;
function createWindow() {
  const st = loadState();
  prefs.lastDir = st.lastDir || null;
  prefs.downloadDir = st.downloadDir || null;
  win = new BrowserWindow({
    x: st.x, y: st.y, width: st.width || 1440, height: st.height || 920, minWidth: 760, minHeight: 520,
    title: APP_NAME,
    icon: path.join(ROOT, 'icons', 'icon-512.png'),
    backgroundColor: '#1B2A5E',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => saveState(win));

  // links (wikis, NovelAI, GitHub) open in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });

  // keep a trail of what went wrong, and come back by itself if the page crashes (blank window)
  win.webContents.on('console-message', (e, ...old) => {
    const level = e.level ?? old[0], msg = e.message ?? old[1];
    if (level === 'error' || level === 'warning' || level === 3 || level === 2) log('renderer', level, msg, `(${e.sourceId ?? old[3] ?? ''}:${e.lineNumber ?? old[2] ?? ''})`);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    log('RENDERER GONE:', d.reason, 'exit', d.exitCode);
    if (d.reason === 'clean-exit') return;
    lastCrash = { reason: d.reason, exitCode: d.exitCode, at: Date.now() };
    setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 300);
  });
  win.webContents.on('unresponsive', () => log('renderer unresponsive'));
  win.webContents.on('responsive', () => log('renderer responsive again'));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log('load failed:', code, desc, url));
  log('start', app.getVersion(), process.versions.electron, process.platform);

  win.loadURL('app://studio/index.html');
}

// ------------------------------------------------------------------ menu (hidden; Alt shows it)

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'Open download folder', click: () => { const d = downloadDir(); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); } }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [{ label: 'Project page', click: () => shell.openExternal('https://github.com/MithralDream22/NAI-Dreamweaver-Studio') }] },
  ]));
}

// ------------------------------------------------------------------ native saving

const imagesDir = () => path.join(app.getPath('pictures'), APP_NAME);
const safeName = (n) => String(n || 'image.png').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').slice(0, 180) || 'image.png';

/** The folder downloads go to: chosen in Settings, otherwise ~/Pictures/NAI Dreamweaver Studio. */
const downloadDir = () => prefs.downloadDir || imagesDir();
/** "name.png" -> "name (2).png" when the file already exists, so nothing is overwritten. */
function uniquePath(dir, file) {
  let target = path.join(dir, file);
  const ext = path.extname(file), stem = file.slice(0, file.length - ext.length);
  for (let i = 2; fs.existsSync(target) && i < 10000; i++) target = path.join(dir, `${stem} (${i})${ext}`);
  return target;
}

ipcMain.handle('save-file', async (_e, { name, data, ask }) => {
  const file = safeName(name);
  let target;
  if (ask) {
    const ext = path.extname(file).slice(1).toLowerCase();
    const res = await dialog.showSaveDialog(win, {
      defaultPath: path.join(prefs.lastDir || downloadDir(), file),
      filters: [ext === 'xcf' ? { name: 'Layered project (GIMP XCF)', extensions: ['xcf'] } : { name: 'Images', extensions: ['png', 'webp', 'jpg'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
    prefs.lastDir = path.dirname(target);
  } else {
    fs.mkdirSync(downloadDir(), { recursive: true });
    target = uniquePath(downloadDir(), file);
  }
  await fs.promises.writeFile(target, Buffer.from(data));
  return target;
});
ipcMain.handle('open-images-folder', () => { const d = downloadDir(); fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); });
ipcMain.handle('get-download-dir', () => ({ dir: downloadDir(), custom: !!prefs.downloadDir }));
ipcMain.handle('choose-download-dir', async () => {
  const res = await dialog.showOpenDialog(win, { title: 'Download folder', defaultPath: downloadDir(), properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths?.[0]) return null;
  prefs.downloadDir = res.filePaths[0];
  savePrefs();
  return prefs.downloadDir;
});
ipcMain.handle('reset-download-dir', () => { prefs.downloadDir = null; savePrefs(); return imagesDir(); });
ipcMain.handle('open-file', async (_e, { extensions }) => {
  const res = await dialog.showOpenDialog(win, { defaultPath: prefs.lastDir || downloadDir(), properties: ['openFile'], filters: [{ name: 'Projects and images', extensions }] });
  if (res.canceled || !res.filePaths?.[0]) return null;
  const f = res.filePaths[0];
  prefs.lastDir = path.dirname(f);
  return { name: path.basename(f), data: await fs.promises.readFile(f) };
});

// ------------------------------------------------------------------ memory (the history is culled when it runs low)
/** Free system memory (MB, what Linux calls "available") and the window's own memory use (MB). */
ipcMain.handle('memory-info', (e) => {
  let availMB = require('node:os').freemem() / 1048576;
  if (process.platform === 'linux') {
    try { const m = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8')); if (m) availMB = +m[1] / 1024; } catch { /* keep freemem */ }
  }
  const pid = e.sender.getOSProcessId();
  const me = app.getAppMetrics().find((p) => p.pid === pid);
  return { availMB: Math.round(availMB), totalMB: Math.round(require('node:os').totalmem() / 1048576), rendererMB: me ? Math.round(me.memory.workingSetSize / 1024) : null };
});

// ------------------------------------------------------------------ AI Atelier link
// AI Atelier (the image library) writes link.json into its data folder while it runs: port + token.
// Dreamweaver asks it for its projects and tells it how to tag the images you download.
function atelierDataDir() {
  if (process.env.ATELIER_DATA) return process.env.ATELIER_DATA;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || app.getPath('appData'), 'AI Atelier');
  if (process.platform === 'darwin') return path.join(app.getPath('home'), 'Library', 'Application Support', 'AI Atelier');
  return path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share'), 'ai-atelier');
}
function atelierLink() {
  try {
    const l = JSON.parse(fs.readFileSync(path.join(atelierDataDir(), 'link.json'), 'utf8'));
    return l && l.port && l.token ? l : null;
  } catch { return null; }
}
/** GET/POST /api/link/<route>. binary=true returns the raw bytes (thumbnails, files). */
function atelierRequest(method, route, body, binary = false) {
  const l = atelierLink();
  if (!l) return Promise.resolve({ running: false });
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = require('node:http').request({
      host: '127.0.0.1', port: l.port, path: '/api/link/' + route, method, timeout: binary ? 30000 : 4000,
      headers: { 'X-Atelier-Token': l.token, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (binary) return resolve(res.statusCode === 200 ? { running: true, status: 200, type: res.headers['content-type'] || '', data: new Uint8Array(buf) } : { running: true, status: res.statusCode });
        try { resolve({ running: true, status: res.statusCode, ...JSON.parse(buf.toString('utf8')) }); } catch { resolve({ running: true, status: res.statusCode, error: 'bad answer' }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ running: false, error: e.message }));   // link.json left over, or not answering
    if (data) req.write(data);
    req.end();
  });
}
const okRoute = (r) => /^[a-z/0-9?=&.,%_-]+$/i.test(r || '');
ipcMain.handle('atelier', (_e, { method = 'GET', route, body }) => (okRoute(route) ? atelierRequest(method, route, body) : { running: false, error: 'bad route' }));
ipcMain.handle('atelier-bytes', (_e, route) => (okRoute(route) ? atelierRequest('GET', route, null, true) : { running: false }));

// ------------------------------------------------------------------ startup

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // clipboard image paste in the canvas
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  buildMenu();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
