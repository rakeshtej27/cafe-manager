const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('admin', {
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s)), status: call('status'),
  start: call('start'), stop: call('stop'), restart: call('restart'), openConsole: call('open-console'), copy: call('copy'),
  makeCert: call('make-cert'), backup: call('backup'), openFolder: call('open-folder'), set: call('set')
});
