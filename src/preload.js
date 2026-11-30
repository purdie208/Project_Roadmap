'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (state) => ipcRenderer.send('state:save', state),

  saveImageData: (bytes, ext, name) => ipcRenderer.invoke('images:saveData', { bytes, ext, name }),
  importImagePaths: (paths) => ipcRenderer.invoke('images:importPaths', paths),
  pickImages: () => ipcRenderer.invoke('images:pick'),
  pasteClipboardImage: () => ipcRenderer.invoke('images:clipboard'),
  openImage: (file) => ipcRenderer.invoke('images:open', file),
  pathForFile: (file) => webUtils.getPathForFile(file),

  getInfo: () => ipcRenderer.invoke('app:info'),
  openDataFolder: () => ipcRenderer.invoke('data:openFolder'),
  exportBackup: () => ipcRenderer.invoke('data:export'),
  importBackup: () => ipcRenderer.invoke('data:import'),
  testNotification: () => ipcRenderer.invoke('notify:test'),

  syncStatus: () => ipcRenderer.invoke('sync:status'),
  syncSetClient: (clientId, clientSecret) => ipcRenderer.invoke('sync:setClient', { clientId, clientSecret }),
  syncSignIn: (kind) => ipcRenderer.invoke('sync:signIn', kind),
  syncSignOut: (kind) => ipcRenderer.invoke('sync:signOut', kind),
  syncNow: () => ipcRenderer.invoke('sync:now'),
  backupNow: () => ipcRenderer.invoke('backup:now'),
  openBackupFolder: () => ipcRenderer.invoke('backup:openFolder'),
  onSyncStatus: (cb) => ipcRenderer.on('sync:status', (_e, s) => cb(s)),
  onStateReplace: (cb) => ipcRenderer.on('state:replace', (_e, s) => cb(s)),

  onOpenItem: (cb) => ipcRenderer.on('open-item', (_e, id) => cb(id)),
  onNewItem: (cb) => ipcRenderer.on('new-item', () => cb()),
});
