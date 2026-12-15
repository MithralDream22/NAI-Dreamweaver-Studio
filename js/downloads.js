// Downloads go straight into a folder chosen in Settings.
//  * Desktop app: a real folder on disk (default ~/Pictures/NAI Dreamweaver Studio); files never overwrite.
//  * Browser: Chrome / Edge can write into a chosen folder (File System Access API); the folder is
//    remembered, the browser may ask once per session to allow writing. Other browsers use their normal
//    download folder.

import { h, toast } from './util.js';
import { state } from './state.js';
import { kvGet, kvSet } from './db.js';

export const canPickFolder = () => !!window.desktop?.chooseDownloadDir || 'showDirectoryPicker' in window;

let webDir = null, webDirLoaded = false;
async function webFolder() {
  if (!webDirLoaded) { webDirLoaded = true; webDir = await kvGet('downloadDir', null).catch(() => null); }
  return webDir;
}

/** Name of the current download folder, for Settings. */
export async function folderLabel() {
  if (window.desktop?.getDownloadDir) { const r = await window.desktop.getDownloadDir(); return { label: r.dir, custom: r.custom }; }
  const d = await webFolder();
  return d ? { label: d.name, custom: true } : { label: 'the browser’s download folder', custom: false };
}
export async function chooseFolder() {
  if (window.desktop?.chooseDownloadDir) return window.desktop.chooseDownloadDir();
  if (!('showDirectoryPicker' in window)) { toast('This browser can’t write into a chosen folder — files go to its download folder.'); return null; }
  try {
    const d = await window.showDirectoryPicker({ id: 'ndws-downloads', mode: 'readwrite' });
    webDir = d; webDirLoaded = true;
    await kvSet('downloadDir', d);
    return d.name;
  } catch (e) { if (e.name !== 'AbortError') toast('Could not use that folder: ' + e.message, { kind: 'error' }); return null; }
}
export async function resetFolder() {
  if (window.desktop?.resetDownloadDir) return window.desktop.resetDownloadDir();
  webDir = null; webDirLoaded = true; await kvSet('downloadDir', null);
  return null;
}

async function uniqueWebName(dir, name) {
  const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  let n = name;
  for (let i = 2; i < 10000; i++) {
    try { await dir.getFileHandle(n); n = `${stem} (${i})${ext}`; } catch { return n; }
  }
  return n;
}
function anchorDownload(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
let permWarned = false;

/**
 * Save a file. Default: straight into the download folder. ask=true (or the "ask every time" setting)
 * shows a save dialog instead. auto=true is for automatic saves (no success toast).
 * Resolves to the saved path / name, or null.
 */
export async function saveDownload(blob, name, { auto = false, ask = false } = {}) {
  const askNow = ask || (!auto && state.settings.askWhereToSave);
  if (window.desktop?.saveFile) {
    try {
      const path = await window.desktop.saveFile(name, await blob.arrayBuffer(), askNow);
      if (path && !auto) toast('Saved to ' + path, { kind: 'ok' });
      return path;
    } catch (e) { toast('Could not save: ' + e.message, { kind: 'error' }); return null; }
  }
  if (askNow && 'showSaveFilePicker' in window) {
    try {
      const ext = name.split('.').pop();
      const fh = await window.showSaveFilePicker({ suggestedName: name, id: 'ndws-save', types: [{ description: ext.toUpperCase() + ' file', accept: { [blob.type || 'application/octet-stream']: ['.' + ext] } }] });
      const w = await fh.createWritable(); await w.write(blob); await w.close();
      if (!auto) toast('Saved ' + fh.name, { kind: 'ok' });
      return fh.name;
    } catch (e) { if (e.name === 'AbortError') return null; }
  }
  const dir = await webFolder();
  if (dir) {
    try {
      let perm = await dir.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') perm = await dir.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        const n = await uniqueWebName(dir, name);
        const fh = await dir.getFileHandle(n, { create: true });
        const w = await fh.createWritable(); await w.write(blob); await w.close();
        if (!auto) toast(`Saved to ${dir.name}/${n}`, { kind: 'ok' });
        return n;
      }
    } catch (e) { console.warn('folder save failed', e); }
    if (!permWarned) { permWarned = true; toast(`The browser didn’t allow writing to “${dir.name}” yet — click a download button once to allow it. This file went to the normal download folder.`, { ms: 7000 }); }
  }
  anchorDownload(blob, name);
  return name;
}
