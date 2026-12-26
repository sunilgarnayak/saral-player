'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listeners = new Map();

ipcRenderer.on('saral:event', (_event, msg) => {
  if (!msg || !msg.channel) return;
  for (const cb of listeners.get(msg.channel) || []) {
    try { cb(msg.payload); } catch (e) { console.error('[preload listener]', e); }
  }
});

contextBridge.exposeInMainWorld('saral', {
  platform: process.platform,
  invoke: (action, body) => ipcRenderer.invoke('saral:action', { action: String(action), body: body ?? {} }),
  on: (channel, cb) => {
    const ch = String(channel);
    if (!listeners.has(ch)) listeners.set(ch, new Set());
    const set = listeners.get(ch);
    set.add(cb);
    return () => set.delete(cb);
  },
  // Electron 32+ removes File.path; this is the supported way to resolve dropped files.
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
});
