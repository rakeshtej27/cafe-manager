const { contextBridge, ipcRenderer } = require('electron');
const on = (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d));
contextBridge.exposeInMainWorld('cafe', {
  onState: (fn) => on('state', fn), onTick: (fn) => on('tick', fn), onToast: (fn) => on('toast', fn), onDesktopFocus: (fn) => on('desktop-focus', fn),
  login: (username, password, accepted) => ipcRenderer.invoke('login', { username, password, accepted: accepted === true }),
  adminLogin: (username, password) => ipcRenderer.invoke('admin-login', { username, password }),
  logout: () => ipcRenderer.invoke('logout'),
  widgetMove: (x, y, done) => ipcRenderer.invoke('widget-move', x, y, !!done),
  widgetOpen: (o) => ipcRenderer.invoke('widget-open', !!o),
  focusDesktop: () => ipcRenderer.invoke('focus-desktop'),
  launch: (id) => ipcRenderer.invoke('launch', id),
  order: (items, paymentMethod) => ipcRenderer.invoke('order', items, paymentMethod),
  topup: (amount) => ipcRenderer.invoke('topup', amount)
});
