import * as electron from 'electron';
const { contextBridge, ipcRenderer } = electron;

const svpApi = {
  getEnv: () => ipcRenderer.invoke('svp:get-env'),
  importMediaFiles: () => ipcRenderer.invoke('svp:import-media-files'),
  importMediaFolder: () => ipcRenderer.invoke('svp:import-media-folder'),
  probeDroppedPaths: (paths: string[]) => ipcRenderer.invoke('svp:probe-dropped-paths', paths),
  prepareProMedia: (payload: { filePath: string; hasAlpha: boolean }) => ipcRenderer.invoke('svp:prepare-pro-media', payload),
  getPathForFile: (file: File) => {
    try {
      const wu = (electron as unknown as { webUtils?: { getPathForFile?: (f: File) => string } }).webUtils;
      if (wu && typeof wu.getPathForFile === 'function') {
        return wu.getPathForFile(file);
      }
    } catch { /* ignore */ }
    return (file as File & { path?: string }).path || '';
  },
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
  winClose: () => ipcRenderer.invoke('svp:win-close'),
  onRequestClose: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('svp:request-close', listener);
    return () => ipcRenderer.removeListener('svp:request-close', listener);
  },
  confirmQuit: () => ipcRenderer.invoke('svp:confirm-quit'),
  engineCmd: (cmd: Record<string, unknown>) => ipcRenderer.send('svp:engine-cmd', cmd),
  getEngineReady: () => ipcRenderer.invoke('svp:engine-ready'),
  onEngineEvent: (cb: (ev: Record<string, unknown>) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: Record<string, unknown>) => cb(data);
    ipcRenderer.on('svp:engine-event', listener);
    return () => ipcRenderer.removeListener('svp:engine-event', listener);
  },
  extractThumb: (filePath: string) => ipcRenderer.invoke('svp:extract-thumb', filePath),
  onMenuAction: (cb: (action: string) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on('svp:menu-action', listener);
    return () => ipcRenderer.removeListener('svp:menu-action', listener);
  },
  setBridgeEnabled: (enabled: boolean) => ipcRenderer.invoke('svp:bridge-set-enabled', enabled),
  getBridgeStatus: () => ipcRenderer.invoke('svp:bridge-get-status'),
  syncBridgeLayout: (layout: unknown) => ipcRenderer.send('svp:bridge-sync-layout', layout),
  onBridgeImportMedia: (cb: (item: { name: string; filePath: string }) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: { name: string; filePath: string }) => cb(data);
    ipcRenderer.on('svp:bridge-import-media', listener);
    return () => ipcRenderer.removeListener('svp:bridge-import-media', listener);
  }
};

contextBridge.exposeInMainWorld('svpApi', svpApi);
