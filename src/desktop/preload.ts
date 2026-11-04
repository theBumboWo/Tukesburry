/** Exposes a small, explicit native bridge to the editor (window.tkDesktop). */
import { contextBridge, ipcRenderer } from 'electron';

const version = (process.argv.find((a) => a.startsWith('--tk-version=')) ?? '').split('=')[1] ?? '';

contextBridge.exposeInMainWorld('tkDesktop', {
  pickFolder: (defaultPath?: string) => ipcRenderer.invoke('tk:pickFolder', defaultPath),
  pickFiles: () => ipcRenderer.invoke('tk:pickFiles'),
  reveal: (path: string) => ipcRenderer.send('tk:reveal', String(path)),
  openExternal: (url: string) => ipcRenderer.send('tk:openExternal', String(url)),
  toggleDevTools: () => ipcRenderer.send('tk:devtools'),
  quit: () => ipcRenderer.send('tk:quit'),
  version,
});
