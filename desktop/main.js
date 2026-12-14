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
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized(), lastDir: prefs.lastDir }));
  } catch { /* ignore */ }
}
const prefs = { lastDir: null };

let win = null;
function createWindow() {
  const st = loadState();
  prefs.lastDir = st.lastDir || null;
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

  win.loadURL('app://studio/index.html');
}

// ------------------------------------------------------------------ menu (hidden; Alt shows it)

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'Open images folder', click: () => { const d = imagesDir(); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); } }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Help', submenu: [{ label: 'Project page', click: () => shell.openExternal('https://github.com/MithralDream22/NAI-Dreamweaver-Studio') }] },
  ]));
}

// ------------------------------------------------------------------ native saving

const imagesDir = () => path.join(app.getPath('pictures'), APP_NAME);
const safeName = (n) => String(n || 'image.png').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').slice(0, 180) || 'image.png';

ipcMain.handle('save-file', async (_e, { name, data, ask }) => {
  const file = safeName(name);
  let target;
  if (ask) {
    const res = await dialog.showSaveDialog(win, {
      defaultPath: path.join(prefs.lastDir || imagesDir(), file),
      filters: [{ name: 'Images', extensions: ['png', 'webp', 'jpg'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
    prefs.lastDir = path.dirname(target);
  } else {
    fs.mkdirSync(imagesDir(), { recursive: true });
    target = path.join(imagesDir(), file);
  }
  await fs.promises.writeFile(target, Buffer.from(data));
  return target;
});
ipcMain.handle('open-images-folder', () => { const d = imagesDir(); fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); });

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
