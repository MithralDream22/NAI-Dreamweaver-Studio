// Exposes a small, safe API to the web app (window.desktop).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  /** Save bytes to disk. ask=true shows a save dialog, otherwise writes into the download folder (never overwriting). */
  saveFile: (name, data, ask = true) => ipcRenderer.invoke('save-file', { name, data, ask }),
  openImagesFolder: () => ipcRenderer.invoke('open-images-folder'),
  /** Download folder chosen in Settings: {dir, custom}. */
  getDownloadDir: () => ipcRenderer.invoke('get-download-dir'),
  chooseDownloadDir: () => ipcRenderer.invoke('choose-download-dir'),
  resetDownloadDir: () => ipcRenderer.invoke('reset-download-dir'),
  /** Native "open file" dialog; resolves {name, data: Uint8Array} or null. */
  openFile: (extensions) => ipcRenderer.invoke('open-file', { extensions }),
  /** Diagnostics: a line in the app log, the last crash (once), show the log file. */
  log: (msg) => ipcRenderer.invoke('log', msg),
  lastCrash: () => ipcRenderer.invoke('last-crash'),
  openLog: () => ipcRenderer.invoke('open-log'),
  /** {availMB, totalMB, rendererMB}: used to cull the history before memory runs out. */
  memoryInfo: () => ipcRenderer.invoke('memory-info'),
  /** AI Atelier link: atelier('GET', 'info') / atelier('POST', 'tag', {...}) → {running, ...answer}. */
  atelier: (method, route, body) => ipcRenderer.invoke('atelier', { method, route, body }),
  /** Raw bytes from AI Atelier ('thumb/<id>', 'file/<id>') → {running, status, type, data: Uint8Array}. */
  atelierBytes: (route) => ipcRenderer.invoke('atelier-bytes', route),
});
