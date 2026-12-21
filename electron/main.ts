import { app, BrowserWindow, dialog, ipcMain, net, protocol, screen, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as dgram from 'dgram';
import { pathToFileURL } from 'url';

// Ensure video playback in secondary output windows is never blocked by Chromium autoplay policy
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'svp-media',
    privileges: {
      standard: false,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true
    }
  }
]);

// Optional native C++ N-API engine
interface NativeProbeResult {
  codec: string;
  fourcc: string;
  hasAlpha: boolean;
  pipeline: string;
  fileSizeBytes: number;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}

interface NativeEngineAddon {
  getEngineInfo: () => { version: string; backend: string; hapSupported: boolean; dxv3Supported: boolean; maxOutputs: number };
  probeMediaFile: (filePath: string) => NativeProbeResult;
}

let nativeEngine: NativeEngineAddon | null = null;
function loadNativeEngine() {
  const candidates = [
    path.join(__dirname, '..', 'native', 'build', 'Release', 'svp_native_engine.node'),
    path.join(process.resourcesPath || '', 'native', 'svp_native_engine.node')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        nativeEngine = require(p);
        break;
      } catch {
        nativeEngine = null;
      }
    }
  }
}

let mainWindow: BrowserWindow | null = null;
let allowQuit = false;
const outputWindows = new Map<string, BrowserWindow>();
let lastOutputState: unknown = null;
let udpSocket: dgram.Socket | null = null;
let backupConfig = { role: 'off' as 'master' | 'backup' | 'off', targetIp: '192.168.10.22', port: 9420 };

const isDev = !app.isPackaged && process.env.NODE_ENV !== 'production';

function getRendererUrl(hash = ''): string {
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    return `${process.env.VITE_DEV_SERVER_URL}${hash}`;
  }
  const indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
  return `file://${indexHtml}${hash}`;
}

function createMainWindow() {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#0a0a0c',
    title: 'Stage Visual Player',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  mainWindow.setMenu(null);
  mainWindow.loadURL(getRendererUrl());

  mainWindow.on('close', (e) => {
    if (!allowQuit && mainWindow && !mainWindow.isDestroyed()) {
      e.preventDefault();
      mainWindow.webContents.send('svp:request-close');
    }
  });

  mainWindow.on('closed', () => {
    closeAllOutputWindows();
    mainWindow = null;
  });
}

function closeAllOutputWindows() {
  outputWindows.forEach((win) => {
    if (!win.isDestroyed()) win.destroy();
  });
  outputWindows.clear();
}

function openOutputWindows(screensPayload: Array<{ id: string; name: string; displayId: number | null; x: number; y: number; w: number; h: number }>) {
  closeAllOutputWindows();
  const displays = screen.getAllDisplays();
  const maxOutputs = process.platform === 'darwin' ? 2 : 4;

  screensPayload.slice(0, maxOutputs).forEach((sc, idx) => {
    const targetDisplay = displays.find((d) => d.id === sc.displayId) || displays[Math.min(idx + 1, displays.length - 1)] || displays[0];
    if (!targetDisplay) return;

    const b = targetDisplay.bounds;
    const win = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      frame: false,
      resizable: false,
      movable: false,
      fullscreenable: false,
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      backgroundColor: '#000000',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: false,
        backgroundThrottling: false
      }
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.loadURL(getRendererUrl(`#output/${encodeURIComponent(sc.id)}`));
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setBounds(b);
      win.showInactive();
    });
    win.webContents.once('did-finish-load', () => {
      if (lastOutputState && !win.isDestroyed()) {
        win.webContents.send('svp:output-state', lastOutputState);
      }
    });
    win.on('closed', () => outputWindows.delete(sc.id));
    outputWindows.set(sc.id, win);
  });

  return outputWindows.size;
}

// UDP Main/Backup LAN sync (Windows)
function configureBackupSync(cfg: { role: 'master' | 'backup' | 'off'; targetIp: string; port: number }) {
  backupConfig = cfg;
  if (udpSocket) {
    try { udpSocket.close(); } catch { /* ignore */ }
    udpSocket = null;
  }
  if (cfg.role === 'off') return { ok: true };

  udpSocket = dgram.createSocket('udp4');
  udpSocket.on('message', (msg) => {
    if (backupConfig.role === 'backup' && mainWindow && !mainWindow.isDestroyed()) {
      try {
        const packet = JSON.parse(msg.toString('utf8'));
        mainWindow.webContents.send('svp:backup-packet', packet);
      } catch { /* ignore */ }
    }
  });
  udpSocket.on('error', () => { /* ignore */ });
  if (cfg.role === 'backup') {
    udpSocket.bind(cfg.port);
  }
  return { ok: true };
}

function sendBackupPacket(packet: Record<string, unknown>) {
  if (backupConfig.role !== 'master' || !udpSocket) return;
  const buf = Buffer.from(JSON.stringify({ ...packet, ts: Date.now() }), 'utf8');
  udpSocket.send(buf, backupConfig.port, backupConfig.targetIp);
}

app.whenReady().then(() => {
  loadNativeEngine();

  // Register custom svp-media:// protocol with full HTTP Range streaming support
  if (typeof protocol.handle === 'function') {
    protocol.handle('svp-media', (request) => {
      const filePath = decodeURIComponent(request.url.replace(/^svp-media:\/\//, ''));
      return net.fetch(pathToFileURL(filePath).href, {
        headers: request.headers
      });
    });
  } else {
    protocol.registerFileProtocol('svp-media', (request, callback) => {
      const filePath = decodeURIComponent(request.url.replace(/^svp-media:\/\//, ''));
      callback({ path: filePath });
    });
  }

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ==================== IPC HANDLERS ====================
ipcMain.handle('svp:get-env', () => {
  const displays = screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `Display ${i + 1} (${d.size.width}×${d.size.height})`,
    width: d.size.width,
    height: d.size.height,
    primary: d.id === screen.getPrimaryDisplay().id
  }));
  const engineInfo = nativeEngine
    ? nativeEngine.getEngineInfo()
    : {
        version: '3.0.0',
        backend: process.platform === 'darwin' ? 'Metal / VideoToolbox' : 'Direct3D 11 / NVDEC',
        hapSupported: true,
        dxv3Supported: true,
        maxOutputs: process.platform === 'darwin' ? 2 : 4
      };
  return { platform: process.platform, displays, engineInfo };
});

ipcMain.handle('svp:import-media-files', async () => {
  if (!mainWindow) return [];
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '导入媒体文件',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '所有支持媒体', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'png', 'jpg', 'jpeg', 'webp', 'wav', 'mp3', 'flac', 'aac'] },
      { name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi'] },
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
      { name: '音频', extensions: ['wav', 'mp3', 'flac', 'aac'] }
    ]
  });
  if (res.canceled) return [];
  return res.filePaths.map((fp) => probeLocalFile(fp));
});

const MEDIA_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.png', '.jpg', '.jpeg', '.webp', '.wav', '.mp3', '.flac', '.aac']);

function scanMediaDir(dir: string) {
  try {
    const entries = fs.readdirSync(dir).filter((f) => {
      const full = path.join(dir, f);
      try {
        return fs.statSync(full).isFile() && MEDIA_EXTS.has(path.extname(f).toLowerCase());
      } catch {
        return false;
      }
    });
    return entries.map((f) => probeLocalFile(path.join(dir, f)));
  } catch {
    return [];
  }
}

ipcMain.handle('svp:import-media-folder', async () => {
  if (!mainWindow) return { folderName: '', files: [] };
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '导入整个文件夹',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths[0]) return { folderName: '', files: [] };
  const dir = res.filePaths[0];
  return { folderName: path.basename(dir), files: scanMediaDir(dir) };
});

ipcMain.handle('svp:probe-dropped-paths', async (_e, paths: string[]) => {
  const files: ReturnType<typeof probeLocalFile>[] = [];
  const folders: Array<{ name: string; files: ReturnType<typeof probeLocalFile>[] }> = [];
  for (const p of paths || []) {
    if (!p || !fs.existsSync(p)) continue;
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        const scanned = scanMediaDir(p);
        folders.push({ name: path.basename(p), files: scanned });
      } else if (st.isFile() && MEDIA_EXTS.has(path.extname(p).toLowerCase())) {
        files.push(probeLocalFile(p));
      }
    } catch { /* ignore */ }
  }
  return { files, folders };
});

function probeLocalFile(filePath: string) {
  const ext = path.extname(filePath).toLowerCase();
  const isAudio = ['.wav', '.mp3', '.flac', '.aac'].includes(ext);
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  const type = isAudio ? 'audio' : isImage ? 'image' : 'video';

  let probe: NativeProbeResult | null = null;
  if (nativeEngine) {
    try { probe = nativeEngine.probeMediaFile(filePath); } catch { probe = null; }
  }
  const rawCodec = probe?.codec && probe.codec !== 'UNKNOWN' ? probe.codec : '';
  const fallbackCodec = isAudio
    ? ext.slice(1).toUpperCase()
    : isImage
      ? ext.slice(1).toUpperCase()
      : ext === '.mov'
        ? 'MOV'
        : ext === '.mp4'
          ? 'H.264'
          : ext.slice(1).toUpperCase();
  const codec = rawCodec || fallbackCodec;
  return {
    name: path.basename(filePath),
    path: filePath,
    mediaUrl: `svp-media://${encodeURIComponent(filePath)}`,
    type,
    codec,
    hasAlpha: probe?.hasAlpha ?? false,
    pipeline: probe?.pipeline || 'GPU Hardware Decode',
    width: probe?.width || 1920,
    height: probe?.height || 1080,
    duration: probe?.durationSec || (isImage ? 0 : 60)
  };
}

ipcMain.handle('svp:reveal-in-folder', (_e, filePath: string) => {
  if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
});

ipcMain.handle('svp:save-project', async (_e, payload: { filePath?: string | null; data: string; forceDialog?: boolean }) => {
  if (!mainWindow) return { canceled: true };
  let targetPath = payload.filePath;
  if (!targetPath || payload.forceDialog) {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '保存 SVP 工程',
      defaultPath: 'ShowProject.svp',
      filters: [{ name: 'Stage Visual Player 工程', extensions: ['svp'] }]
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    targetPath = res.filePath.endsWith('.svp') ? res.filePath : `${res.filePath}.svp`;
  }
  fs.writeFileSync(targetPath, payload.data, 'utf8');
  return { canceled: false, filePath: targetPath };
});

ipcMain.handle('svp:autosave-project', (_e, payload: { projectName: string; data: string }) => {
  const dir = path.join(app.getPath('userData'), 'autosave');
  fs.mkdirSync(dir, { recursive: true });
  const safeName = (payload.projectName || 'Untitled').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_');
  const file = path.join(dir, `${safeName}_autosave.svp`);
  fs.writeFileSync(file, payload.data, 'utf8');
  return { ok: true, filePath: file, time: new Date().toLocaleTimeString() };
});

ipcMain.handle('svp:open-project', async () => {
  if (!mainWindow) return { canceled: true };
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '打开 SVP 工程',
    properties: ['openFile'],
    filters: [{ name: 'Stage Visual Player 工程', extensions: ['svp', 'json'] }]
  });
  if (res.canceled || !res.filePaths[0]) return { canceled: true };
  const fp = res.filePaths[0];
  return { canceled: false, filePath: fp, data: fs.readFileSync(fp, 'utf8') };
});

ipcMain.handle('svp:open-outputs', (_e, screensPayload) => {
  const count = openOutputWindows(screensPayload);
  return { count };
});

ipcMain.handle('svp:close-outputs', () => {
  closeAllOutputWindows();
  return { ok: true };
});

ipcMain.on('svp:sync-outputs', (_e, sceneState) => {
  lastOutputState = sceneState;
  outputWindows.forEach((win) => {
    if (!win.isDestroyed()) win.webContents.send('svp:output-state', sceneState);
  });
});

ipcMain.handle('svp:save-png', async (_e, payload: { defaultName: string; dataUrl: string }) => {
  if (!mainWindow) return { canceled: true };
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '导出截图',
    defaultPath: payload.defaultName,
    filters: [{ name: 'PNG 图像', extensions: ['png'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  const base64 = payload.dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(res.filePath, Buffer.from(base64, 'base64'));
  return { canceled: false, filePath: res.filePath };
});

ipcMain.handle('svp:capture-screen-output', async (_e, screenId: string) => {
  const win = outputWindows.get(screenId);
  if (!win || win.isDestroyed()) return { ok: false };
  const img = await win.webContents.capturePage();
  return { ok: true, dataUrl: img.toDataURL() };
});

ipcMain.handle('svp:backup-configure', (_e, cfg) => configureBackupSync(cfg));
ipcMain.on('svp:backup-send', (_e, packet) => sendBackupPacket(packet));

ipcMain.handle('svp:replace-media-file', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '替换源文件',
    properties: ['openFile'],
    filters: [
      { name: '所有支持媒体', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'png', 'jpg', 'jpeg', 'webp', 'wav', 'mp3', 'flac', 'aac'] }
    ]
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return probeLocalFile(res.filePaths[0]);
});

ipcMain.handle('svp:win-minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.handle('svp:win-maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});

ipcMain.handle('svp:win-close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

ipcMain.handle('svp:confirm-quit', () => {
  allowQuit = true;
  closeAllOutputWindows();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  else app.quit();
});
