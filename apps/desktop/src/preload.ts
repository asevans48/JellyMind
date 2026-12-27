import { contextBridge, ipcRenderer } from 'electron';
import { CALLS } from './api.ts';

const listen = (channel: string) => (f: (...args: unknown[]) => void) => {
  const handler = (_: unknown, ...args: unknown[]) => f(...args);
  ipcRenderer.on(channel, handler);
  return () => void ipcRenderer.off(channel, handler);
};

contextBridge.exposeInMainWorld('jellymind', {
  ...Object.fromEntries(CALLS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(name, ...args)])),
  onStatus: listen('status'),
  onLibraryChanged: listen('library-changed'),
  onHomeChanged: listen('home-changed'),
  onIndex: listen('index'),
  onDesk: listen('desk'),
  onCues: listen('cues'),
});
