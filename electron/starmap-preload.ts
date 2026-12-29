import { contextBridge, ipcRenderer } from 'electron';

const starmapNative = {
  isDesktop: true,
  saveFile: (payload: { title: string; defaultName: string; ext: string; dataBase64: string }) =>
    ipcRenderer.invoke('starmap:save-file', payload),
  saveFilesToDir: (payload: { title: string; files: Array<{ name: string; dataBase64: string }> }) =>
    ipcRenderer.invoke('starmap:save-files-to-dir', payload),
  saveProject: (payload: { filePath?: string | null; defaultName: string; data: string }) =>
    ipcRenderer.invoke('starmap:save-project', payload),
  openProject: () => ipcRenderer.invoke('starmap:open-project'),
  askUnsavedClose: (projectName: string) => ipcRenderer.invoke('starmap:ask-unsaved-close', projectName),
  confirmClose: () => ipcRenderer.invoke('starmap:confirm-close'),
  onRequestClose: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('starmap:request-close', listener);
    return () => ipcRenderer.removeListener('starmap:request-close', listener);
  }
};

contextBridge.exposeInMainWorld('starmapNative', starmapNative);
