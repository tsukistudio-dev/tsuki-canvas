const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tsuki', {
  pickFile: (opts) => ipcRenderer.invoke('pick-file', opts),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  saveImage: (url, name) => ipcRenderer.invoke('save-image', { url, name }),
  isDesktop: true,
});
