import { contextBridge, ipcRenderer } from 'electron';

const svpApi = {
  getEnv: () => ipcRenderer.invoke('svp:get-env'),
  importMediaFiles: () => ipcRenderer.invoke('svp:import-media-files'),
  importMediaFolder: () => ipcRenderer.invoke('svp:import-media-folder'),
  revealInFolder: (filePath: string) => ipcRenderer.invoke('svp:reveal-in-folder', filePath),
  saveProject: (payload: { filePath?: string | null; data: string; forceDialog?: boolean }) =>
    ipcRenderer.invoke('svp:save-project', payload),
  autosaveProject: (payload: { projectName: string; data: string }) =>
    ipcRenderer.invoke('svp:autosave-project', payload),
  openProject: () => ipcRenderer.invoke('svp:open-project'),
  openOutputs: (screens: unknown[]) => ipcRenderer.invoke('svp:open-outputs', screens),
  closeOutputs: () => ipcRenderer.invoke('svp:close-outputs'),
  syncOutputs: (sceneState: unknown) => ipcRenderer.send('svp:sync-outputs', sceneState),
  onOutputState: (cb: (sceneState: unknown) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: unknown) => cb(data);
    ipcRenderer.on('svp:output-state', listener);
    return () => ipcRenderer.removeListener('svp:output-state', listener);
  },
  savePng: (payload: { defaultName: string; dataUrl: string }) => ipcRenderer.invoke('svp:save-png', payload),
  captureScreenOutput: (screenId: string) => ipcRenderer.invoke('svp:capture-screen-output', screenId),
  configureBackup: (cfg: { role: 'master' | 'backup' | 'off'; targetIp: string; port: number }) =>
    ipcRenderer.invoke('svp:backup-configure', cfg),
  sendBackupPacket: (packet: Record<string, unknown>) => ipcRenderer.send('svp:backup-send', packet),
  onBackupPacket: (cb: (packet: unknown) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: unknown) => cb(data);
    ipcRenderer.on('svp:backup-packet', listener);
    return () => ipcRenderer.removeListener('svp:backup-packet', listener);
  },
  replaceMediaFile: () => ipcRenderer.invoke('svp:replace-media-file'),
  winMinimize: () => ipcRenderer.invoke('svp:win-minimize'),
  winMaximize: () => ipcRenderer.invoke('svp:win-maximize'),
  winClose: () => ipcRenderer.invoke('svp:win-close')
};

contextBridge.exposeInMainWorld('svpApi', svpApi);
