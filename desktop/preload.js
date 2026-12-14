// Exposes a small, safe API to the web app (window.desktop).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  /** Save bytes to disk. ask=true shows a save dialog, otherwise writes to ~/Pictures/NAI Dreamweaver Studio. */
  saveFile: (name, data, ask = true) => ipcRenderer.invoke('save-file', { name, data, ask }),
  openImagesFolder: () => ipcRenderer.invoke('open-images-folder'),
});
