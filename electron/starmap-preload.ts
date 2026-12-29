import { contextBridge, ipcRenderer } from 'electron';

const starmapNative = {
  isDesktop: true,
  saveFile: (payload: { title: string; defaultName: string; ext: string; dataBase64: string }) =>
    ipcRenderer.invoke('starmap:save-file', payload),
  saveFilesToDir: (payload: { title: string; files: Array<{ name: string; dataBase64: string }> }) =>
    ipcRenderer.invoke('starmap:save-files-to-dir', payload)
};

contextBridge.exposeInMainWorld('starmapNative', starmapNative);
