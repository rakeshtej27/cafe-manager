const { contextBridge, ipcRenderer } = require('electron');
const call = (name, ...a) => ipcRenderer.invoke('admin:' + name, ...a);
contextBridge.exposeInMainWorld('admin', {
  info: () => call('info'), openTools: () => call('open-tools'), tools: () => call('tools'), tool: (id) => call('tool', id),
  search: (q) => call('search', q), install: (id) => call('install', id), refresh: () => call('refresh'),
  run: (cmd) => call('run', cmd), download: (url) => call('download', url), runDownloaded: (t) => call('run-downloaded', t),
  power: (k) => call('power', k), exit: () => call('exit')
});
