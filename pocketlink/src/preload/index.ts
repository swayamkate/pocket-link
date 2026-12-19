import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AppSettings, AppStateSnapshot, PocketLinkAPI } from '../shared/types';

const api: PocketLinkAPI = {
  getState: () => ipcRenderer.invoke('pocketlink:get-state'),
  onStateChange: (callback: (state: AppStateSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AppStateSnapshot) => {
      callback(state);
    };
    ipcRenderer.on('pocketlink:state', listener);
    return () => {
      ipcRenderer.removeListener('pocketlink:state', listener);
    };
  },
  rotateToken: () => ipcRenderer.invoke('pocketlink:rotate-token'),
  disconnectDevice: (deviceId: string) =>
    ipcRenderer.invoke('pocketlink:disconnect-device', deviceId),
  sendText: (text: string) => ipcRenderer.invoke('pocketlink:send-text', text),
  sendClipboard: () => ipcRenderer.invoke('pocketlink:send-clipboard'),
  shareFiles: (filePaths: string[]) => ipcRenderer.invoke('pocketlink:share-files', filePaths),
  pickAndShareFiles: () => ipcRenderer.invoke('pocketlink:pick-and-share-files'),
  unshareFile: (fileId: string) => ipcRenderer.invoke('pocketlink:unshare-file', fileId),
  copyText: (text: string) => ipcRenderer.invoke('pocketlink:copy-text', text),
  openExternalUrl: (url: string) => ipcRenderer.invoke('pocketlink:open-external-url', url),
  revealInboxFile: (itemId: string) => ipcRenderer.invoke('pocketlink:reveal-inbox-file', itemId),
  clearInbox: () => ipcRenderer.invoke('pocketlink:clear-inbox'),
  updateSettings: (
    patch: Partial<Pick<AppSettings, 'controlEnabled' | 'clipboardSync' | 'launchAtLogin'>>
  ) => ipcRenderer.invoke('pocketlink:update-settings', patch),
  chooseDownloadDir: () => ipcRenderer.invoke('pocketlink:choose-download-dir'),
  openDownloadDir: () => ipcRenderer.invoke('pocketlink:open-download-dir'),
  getPathForFile: (file: File) => webUtils.getPathForFile(file)
};

contextBridge.exposeInMainWorld('pocketlink', api);
