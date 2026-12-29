import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, screen, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as http from 'http';
import * as dgram from 'dgram';
import * as crypto from 'crypto';
import { execFile, spawn, ChildProcess } from 'child_process';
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

// Pure Native C++ GPU Engine background child process (svp-engine.exe + libmpv-2.dll)
let nativeEngineProc: ChildProcess | null = null;
let nativeEngineReady: Record<string, unknown> | null = null;
let nativeStdoutBuf = '';

function resolveEngineBinary(): string | null {
  const exeName = process.platform === 'win32' ? 'svp-engine.exe' : 'svp-engine';
  const candidates = [
    path.join(process.resourcesPath || '', 'engine', exeName),
    path.join(__dirname, '..', 'resources', 'engine', exeName),
    path.join(__dirname, '..', 'native-core', 'build', 'Release', exeName),
    path.join(__dirname, '..', 'native-core', 'build', exeName)
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function startNativeEngineProcess() {
  if (nativeEngineProc && !nativeEngineProc.killed) return;
  const bin = resolveEngineBinary();
  if (!bin) return;
  const cwd = path.dirname(bin);
  if (process.platform === 'darwin') {
    try { fs.chmodSync(bin, 0o755); } catch { /* ignore */ }
  }
  nativeEngineProc = spawn(bin, [], {
    cwd,
    env: process.platform === 'darwin'
      ? { ...process.env, DYLD_LIBRARY_PATH: `${cwd}${process.env.DYLD_LIBRARY_PATH ? `:${process.env.DYLD_LIBRARY_PATH}` : ''}` }
      : process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  nativeStdoutBuf = '';
  nativeEngineProc.stdout?.on('data', (chunk: Buffer) => {
    nativeStdoutBuf += chunk.toString('utf8');
    let nl = nativeStdoutBuf.indexOf('\n');
    while (nl !== -1) {
      const line = nativeStdoutBuf.slice(0, nl).trim();
      nativeStdoutBuf = nativeStdoutBuf.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.type === 'ready') nativeEngineReady = msg;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('svp:engine-event', msg);
          }
        } catch { /* ignore non-JSON line */ }
      }
      nl = nativeStdoutBuf.indexOf('\n');
    }
  });
  nativeEngineProc.on('exit', () => {
    nativeEngineProc = null;
  });
}

function sendNativeEngineCmd(cmd: Record<string, unknown>) {
  if (!nativeEngineProc || !nativeEngineProc.stdin || nativeEngineProc.stdin.destroyed) return;
  try {
    nativeEngineProc.stdin.write(JSON.stringify(cmd) + '\n');
  } catch { /* ignore */ }
}

function stopNativeEngineProcess() {
  if (!nativeEngineProc) return;
  sendNativeEngineCmd({ cmd: 'quit' });
  const proc = nativeEngineProc;
  nativeEngineProc = null;
  setTimeout(() => {
    try { if (!proc.killed) proc.kill(); } catch { /* ignore */ }
  }, 300);
}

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
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const initW = Math.min(1440, Math.max(960, wa.width - 40));
  const initH = Math.min(900, Math.max(600, wa.height - 40));
  mainWindow = new BrowserWindow({
    width: initW,
    height: initH,
    minWidth: 960,
    minHeight: 600,
    resizable: true,
    maximizable: true,
    minimizable: true,
    fullscreenable: true,
    backgroundColor: '#0a0a0c',
    title: 'Stage Visual Player',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: isMac ? { x: 12, y: 12 } : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  if (isMac) {
    const sendAct = (act: string) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('svp:menu-action', act);
      }
    };
    const macMenu = Menu.buildFromTemplate([
      {
        label: 'Stage Visual Player',
        submenu: [
          { label: '关于 Stage Visual Player', click: () => sendAct('help.about') },
          { type: 'separator' },
          { label: '偏好设置…', accelerator: 'CmdOrCtrl+,', click: () => sendAct('help.prefs') },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 Stage Visual Player' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { label: '退出 Stage Visual Player', accelerator: 'CmdOrCtrl+Q', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); } }
        ]
      },
      {
        label: '文件',
        submenu: [
          { label: '新建工程', accelerator: 'CmdOrCtrl+N', click: () => sendAct('file.new') },
          { label: '打开工程…', accelerator: 'CmdOrCtrl+O', click: () => sendAct('file.open') },
          { label: '保存工程', accelerator: 'CmdOrCtrl+S', click: () => sendAct('file.save') },
          { label: '导出工程 (.svp)…', accelerator: 'Shift+CmdOrCtrl+S', click: () => sendAct('file.export') },
          { type: 'separator' },
          { label: '导入媒体文件…', accelerator: 'CmdOrCtrl+I', click: () => sendAct('file.import') },
          { label: '导入整个文件夹…', click: () => sendAct('file.importdir') },
          { type: 'separator' },
          { label: '关闭工程并保存', click: () => sendAct('file.close_save') }
        ]
      },
      {
        label: '编辑',
        submenu: [
          { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => sendAct('edit.undo') },
          { label: '复制', accelerator: 'CmdOrCtrl+C', click: () => sendAct('edit.copy') },
          { label: '粘贴', accelerator: 'CmdOrCtrl+V', click: () => sendAct('edit.paste') }
        ]
      },
      {
        label: '视图',
        submenu: [
          { label: '显示/隐藏 时间码', click: () => sendAct('view.timecode') },
          { type: 'separator' },
          { label: '显示/隐藏 属性面板', click: () => sendAct('view.inspector') },
          { label: '显示/隐藏 CueList Pro', click: () => sendAct('view.cuelist') },
          { label: '显示/隐藏 播放状态', click: () => sendAct('view.status') },
          { type: 'separator' },
          { label: '保存当前窗口布局', click: () => sendAct('view.save_layout') },
          { label: '恢复默认窗口布局', click: () => sendAct('view.reset_layout') }
        ]
      },
      {
        label: '舞台',
        submenu: [
          { label: '添加视频 Layer', click: () => sendAct('stage.add_video') },
          { label: '添加标签图层', click: () => sendAct('stage.add_label') },
          { label: '添加 Audio 图层', click: () => sendAct('stage.add_audio') },
          { label: '添加屏幕', click: () => sendAct('stage.add_screen') },
          { label: '添加 Cue', click: () => sendAct('stage.add_cue') }
        ]
      },
      {
        label: '播放',
        submenu: [
          { label: '播放 / 暂停', click: () => sendAct('play.toggle') },
          { label: '触发下一 Cue', click: () => sendAct('play.next') },
          { label: '重置当前 Cue', click: () => sendAct('play.reset') },
          { label: '全部停止', click: () => sendAct('play.stop') }
        ]
      },
      {
        label: '时间码',
        submenu: [
          { label: '时间码监视与输入…', click: () => sendAct('tc.monitor') },
          { label: '内部 LTC 发生器…', click: () => sendAct('tc.ltc') }
        ]
      },
      {
        label: '输出',
        submenu: [
          { label: '启用输出', accelerator: 'CmdOrCtrl+Shift+O', click: () => sendAct('out.enable') },
          { label: '关闭输出', accelerator: 'CmdOrCtrl+Alt+O', click: () => sendAct('out.disable') },
          { type: 'separator' },
          { label: '导出屏幕截图…', click: () => sendAct('out.cap_screen') },
          { label: '导出舞台截图…', click: () => sendAct('out.cap_stage') },
          { type: 'separator' },
          { label: 'SVP StarMap Studio 对位图…', click: () => sendAct('out.starmap') }
        ]
      },
      {
        label: '帮助',
        submenu: [
          { label: '偏好设置…', click: () => sendAct('help.prefs') },
          { type: 'separator' },
          { label: '关于 Stage Visual Player', click: () => sendAct('help.about') }
        ]
      }
    ]);
    Menu.setApplicationMenu(macMenu);
  } else {
    mainWindow.setMenu(null);
  }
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
      thickFrame: false,
      roundedCorners: false,
      autoHideMenuBar: true,
      useContentSize: true,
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

    win.setMenuBarVisibility(false);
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
  startNativeEngineProcess();

  // Register custom svp-media:// protocol with full HTTP Range streaming support (Electron 25+ & Electron 22 fallback)
  const protoAny = protocol as unknown as {
    handle?: (scheme: string, handler: (req: { url: string; headers?: unknown }) => unknown) => void;
    registerFileProtocol: typeof protocol.registerFileProtocol;
  };
  const netAny = net as unknown as { fetch?: (url: string, init?: { headers?: unknown }) => unknown };
  if (typeof protoAny.handle === 'function' && typeof netAny.fetch === 'function') {
    protoAny.handle('svp-media', (request: { url: string; headers?: unknown }) => {
      const filePath = decodeURIComponent(request.url.replace(/^svp-media:\/\//, ''));
      return netAny.fetch!(pathToFileURL(filePath).href, {
        headers: request.headers
      });
    });
  } else {
    protoAny.registerFileProtocol('svp-media', (request, callback) => {
      const filePath = decodeURIComponent(request.url.replace(/^svp-media:\/\//, ''));
      callback({ path: filePath });
    });
  }

  createMainWindow();
  startSvpBridgeServer();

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
  const audioDirs = [
    path.join(process.resourcesPath || '', 'builtin-audio'),
    path.join(__dirname, '..', 'resources', 'builtin-audio')
  ];
  const findAudio = (fn: string) => {
    for (const d of audioDirs) {
      const p = path.join(d, fn);
      if (d && fs.existsSync(p)) {
        let sizeBytes = 0;
        try { sizeBytes = fs.statSync(p).size; } catch { /* ignore */ }
        return { path: p, mediaUrl: `svp-media://${encodeURIComponent(p)}`, sizeBytes };
      }
    }
    return null;
  };
  const builtinAudio = {
    lrTest: findAudio('lr_channel_test.wav'),
    soundcheck: findAudio('stage_soundcheck_ambient.wav'),
    groove: findAudio('stage_electronic_pulse.wav')
  };
  return { platform: process.platform, displays, engineInfo, builtinAudio };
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

function getFfmpegBinary(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const raw: string | null = require('ffmpeg-static');
    if (!raw) return null;
    const unpacked = raw.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) return unpacked;
    if (fs.existsSync(raw)) return raw;
  } catch { /* ignore */ }
  return null;
}

function scanProFourCC(filePath: string): { codec: string; hasAlpha: boolean; needsDecode: boolean } | null {
  try {
    const st = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    const chunk = 2 * 1024 * 1024;
    const readPart = (pos: number, len: number) => {
      const buf = Buffer.alloc(Math.max(0, Math.min(len, st.size - pos)));
      if (buf.length > 0) fs.readSync(fd, buf, 0, buf.length, pos);
      return buf;
    };
    const head = readPart(0, Math.min(chunk, st.size));
    const tail = st.size > chunk ? readPart(Math.max(0, st.size - chunk), chunk) : Buffer.alloc(0);
    fs.closeSync(fd);

    const hasTag = (tag: string) => head.includes(tag) || tail.includes(tag);
    if (hasTag('HapM')) return { codec: 'HAP Q Alpha', hasAlpha: true, needsDecode: true };
    if (hasTag('Hap5') || hasTag('HapA')) return { codec: 'HAP Alpha', hasAlpha: true, needsDecode: true };
    if (hasTag('HapY')) return { codec: 'HAP Q', hasAlpha: false, needsDecode: true };
    if (hasTag('Hap1')) return { codec: 'HAP', hasAlpha: false, needsDecode: true };
    if (hasTag('DXDA') || hasTag('DXD5')) return { codec: 'DXV3 Alpha', hasAlpha: true, needsDecode: true };
    if (hasTag('DXDI') || hasTag('DXD3') || hasTag('DXD1')) return { codec: 'DXV3', hasAlpha: false, needsDecode: true };
  } catch { /* ignore */ }
  return null;
}

function probeLocalFile(filePath: string) {
  const ext = path.extname(filePath).toLowerCase();
  const isAudio = ['.wav', '.mp3', '.flac', '.aac'].includes(ext);
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  const type = isAudio ? 'audio' : isImage ? 'image' : 'video';

  let probe: NativeProbeResult | null = null;
  if (nativeEngine) {
    try { probe = nativeEngine.probeMediaFile(filePath); } catch { probe = null; }
  }
  const proScan = type === 'video' ? scanProFourCC(filePath) : null;
  const rawCodec = proScan?.codec || (probe?.codec && probe.codec !== 'UNKNOWN' ? probe.codec : '');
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
  const isProCodec = !!proScan?.needsDecode || /^(HAP|DXV)/i.test(codec);
  const hasAlpha = proScan?.hasAlpha ?? probe?.hasAlpha ?? false;

  let sizeBytes = 0;
  try { sizeBytes = fs.statSync(filePath).size; } catch { /* ignore */ }
  const format = ext.slice(1).toUpperCase() || 'FILE';

  return {
    name: path.basename(filePath),
    path: filePath,
    mediaUrl: `svp-media://${encodeURIComponent(filePath)}`,
    type,
    codec,
    format,
    sizeBytes,
    hasAlpha,
    needsDecode: false,
    pipeline: isProCodec ? 'Native C++ libmpv HAP/DXV3 Direct' : (probe?.pipeline || 'GPU Hardware Decode'),
    width: probe?.width || 1920,
    height: probe?.height || 1080,
    duration: probe?.durationSec || (isImage ? 0 : 60)
  };
}

ipcMain.handle('svp:prepare-pro-media', async (_e, payload: { filePath: string; hasAlpha: boolean }) => {
  const ffmpeg = getFfmpegBinary();
  if (!ffmpeg || !payload?.filePath || !fs.existsSync(payload.filePath)) {
    return { ok: false, error: 'FFmpeg decoder unavailable' };
  }
  try {
    const st = fs.statSync(payload.filePath);
    const hash = crypto.createHash('md5').update(`v2|${payload.filePath}|${st.size}|${st.mtimeMs}|${payload.hasAlpha}`).digest('hex');
    const cacheDir = path.join(app.getPath('userData'), 'decode-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const outExt = payload.hasAlpha ? '.webm' : '.mp4';
    const outFile = path.join(cacheDir, `${hash}${outExt}`);
    const thumbFile = path.join(cacheDir, `${hash}.jpg`);

    if (!fs.existsSync(outFile)) {
      const args = payload.hasAlpha
        ? ['-y', '-i', payload.filePath, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-g', '30', '-keyint_min', '30', '-deadline', 'realtime', '-cpu-used', '6', '-crf', '24', '-b:v', '0', '-c:a', 'libopus', outFile]
        : ['-y', '-i', payload.filePath, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-keyint_min', '30', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '192k', outFile];
      await new Promise<void>((resolve, reject) => {
        execFile(ffmpeg, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }
    if (!fs.existsSync(thumbFile)) {
      await new Promise<void>((resolve) => {
        execFile(ffmpeg, ['-y', '-ss', '0.5', '-i', payload.filePath, '-vframes', '1', '-vf', 'scale=160:-1', thumbFile], { windowsHide: true }, () => resolve());
      });
    }
    return {
      ok: true,
      mediaUrl: `svp-media://${encodeURIComponent(outFile)}`,
      thumbUrl: fs.existsSync(thumbFile) ? `svp-media://${encodeURIComponent(thumbFile)}` : undefined
    };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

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

ipcMain.on('svp:engine-cmd', (_e, cmd: Record<string, unknown>) => {
  if (!nativeEngineProc) startNativeEngineProcess();
  sendNativeEngineCmd(cmd);
});

ipcMain.handle('svp:engine-ready', () => {
  if (!nativeEngineProc) startNativeEngineProcess();
  return nativeEngineReady;
});

function parseFfmpegMetadata(stderr: string, filePath: string, sizeBytes: number) {
  const ext = path.extname(filePath).toLowerCase();
  const format = ext.slice(1).toUpperCase() || 'FILE';
  let duration = 0;
  let totalBitrateKbps = 0;
  let width = 0;
  let height = 0;
  let videoCodec = '';
  let videoBitrateKbps = 0;
  let audioCodec = '';
  let audioBitrateKbps = 0;
  let hasAudio = false;

  const durM = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durM) {
    duration = parseInt(durM[1], 10) * 3600 + parseInt(durM[2], 10) * 60 + parseFloat(durM[3]);
  }
  const totalBrM = stderr.match(/Duration:[^\n]*bitrate:\s*(\d+)\s*kb\/s/i);
  if (totalBrM) totalBitrateKbps = parseInt(totalBrM[1], 10);

  const lines = stderr.split(/\r?\n/);
  for (const line of lines) {
    if (!videoCodec && /Stream\s+#\d+:\d+.*Video:/i.test(line)) {
      const vcM = line.match(/Video:\s*([a-zA-Z0-9_.-]+)(?:\s*\(([^)]+)\))?/i);
      if (vcM) {
        const raw = (vcM[1] || '').toLowerCase();
        const tag = (vcM[2] || '').toLowerCase();
        if (raw === 'hap' || tag.includes('hap')) {
          if (tag.includes('hapm')) videoCodec = 'HAP Q Alpha';
          else if (tag.includes('hap5') || tag.includes('hapa')) videoCodec = 'HAP Alpha';
          else if (tag.includes('hapy')) videoCodec = 'HAP Q';
          else videoCodec = 'HAP';
        } else if (raw === 'dxv' || tag.includes('dxd')) {
          videoCodec = (tag.includes('dxda') || tag.includes('dxd5')) ? 'DXV3 Alpha' : 'DXV3';
        } else if (raw === 'h264') videoCodec = 'H.264';
        else if (raw === 'hevc' || raw === 'h265') videoCodec = 'HEVC';
        else if (raw === 'prores') videoCodec = 'ProRes';
        else if (raw === 'vp9') videoCodec = 'VP9';
        else if (raw === 'av1') videoCodec = 'AV1';
        else videoCodec = raw.toUpperCase();
      }
      const resM = line.match(/,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[|$)/);
      if (resM) {
        width = parseInt(resM[1], 10);
        height = parseInt(resM[2], 10);
      }
      const vbrM = line.match(/,\s*(\d+)\s*kb\/s/i);
      if (vbrM) videoBitrateKbps = parseInt(vbrM[1], 10);
    } else if (!hasAudio && /Stream\s+#\d+:\d+.*Audio:/i.test(line)) {
      hasAudio = true;
      const acM = line.match(/Audio:\s*([a-zA-Z0-9_.-]+)/i);
      if (acM) {
        const raw = (acM[1] || '').toLowerCase();
        if (raw.startsWith('pcm')) audioCodec = 'PCM';
        else if (raw === 'aac') audioCodec = 'AAC';
        else if (raw === 'mp3' || raw === 'mp3float') audioCodec = 'MP3';
        else if (raw === 'flac') audioCodec = 'FLAC';
        else if (raw === 'opus') audioCodec = 'Opus';
        else if (raw === 'ac3') audioCodec = 'AC3';
        else audioCodec = raw.toUpperCase();
      }
      const abrM = line.match(/,\s*(\d+)\s*kb\/s/i);
      if (abrM) {
        audioBitrateKbps = parseInt(abrM[1], 10);
      } else if (audioCodec === 'PCM') {
        const srM = line.match(/(\d+)\s*Hz/i);
        const sr = srM ? parseInt(srM[1], 10) : 48000;
        const ch = /mono/i.test(line) ? 1 : 2;
        const bits = /24/i.test(line) ? 24 : /32/i.test(line) ? 32 : 16;
        audioBitrateKbps = Math.round((sr * ch * bits) / 1000);
      }
    }
  }

  if (!videoBitrateKbps && totalBitrateKbps > 0) {
    videoBitrateKbps = Math.max(0, totalBitrateKbps - audioBitrateKbps);
  }
  if (!videoBitrateKbps && duration > 0 && sizeBytes > 0) {
    videoBitrateKbps = Math.max(0, Math.round((sizeBytes * 8) / 1000 / duration) - audioBitrateKbps);
  }

  return {
    format,
    sizeBytes,
    duration,
    width,
    height,
    videoCodec,
    videoBitrateKbps,
    hasAudio,
    audioCodec,
    audioBitrateKbps
  };
}

ipcMain.handle('svp:extract-thumb', async (_e, filePath: string) => {
  const ffmpeg = getFfmpegBinary();
  if (!filePath || !fs.existsSync(filePath)) return { ok: false };
  try {
    const st = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
    const isAudio = ['.wav', '.mp3', '.flac', '.aac'].includes(ext);
    let stderrText = '';
    let thumbUrl: string | undefined = isImage ? `svp-media://${encodeURIComponent(filePath)}` : undefined;

    if (ffmpeg) {
      const hash = crypto.createHash('md5').update(`thumb|${filePath}|${st.size}|${st.mtimeMs}`).digest('hex');
      const cacheDir = path.join(app.getPath('userData'), 'thumb-cache');
      fs.mkdirSync(cacheDir, { recursive: true });
      const thumbFile = path.join(cacheDir, `${hash}.jpg`);

      if (!isImage && !isAudio && !fs.existsSync(thumbFile)) {
        stderrText = await new Promise<string>((resolve) => {
          execFile(
            ffmpeg,
            ['-y', '-ss', '0.5', '-i', filePath, '-vframes', '1', '-vf', 'scale=160:-1', thumbFile],
            { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
            (_err, _stdout, stderr) => resolve(stderr || '')
          );
        });
      } else {
        // Fast metadata-only probe (~20ms)
        stderrText = await new Promise<string>((resolve) => {
          execFile(
            ffmpeg,
            ['-i', filePath],
            { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
            (_err, _stdout, stderr) => resolve(stderr || '')
          );
        });
      }
      if (!isImage && !isAudio && fs.existsSync(thumbFile)) {
        thumbUrl = `svp-media://${encodeURIComponent(thumbFile)}`;
      }
    }

    const meta = parseFfmpegMetadata(stderrText, filePath, st.size);
    return {
      ok: true,
      thumbUrl,
      ...meta
    };
  } catch { /* ignore */ }
  return { ok: false };
});

// ===================== DECOUPLED LOCAL SVP BRIDGE (127.0.0.1:19420) =====================
let svpBridgeServer: http.Server | null = null;
let latestBridgeLayout: Record<string, unknown> = { projectName: '未命名演出工程', screens: [], layers: [] };

ipcMain.on('svp:bridge-sync-layout', (_e, layout: Record<string, unknown>) => {
  if (layout && typeof layout === 'object') latestBridgeLayout = layout;
});

function startSvpBridgeServer() {
  if (svpBridgeServer) return;
  try {
    svpBridgeServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      if (req.method === 'GET' && req.url === '/api/ping') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, app: 'Stage Visual Player', version: '3.0.0' }));
        return;
      }

      if (req.method === 'GET' && req.url === '/api/layout') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...latestBridgeLayout }));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/media/import') {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= 120 * 1024 * 1024) chunks.push(chunk);
        });
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { name?: string; dataBase64?: string };
            if (!body.dataBase64) { res.writeHead(400); res.end(JSON.stringify({ ok: false })); return; }
            const dir = path.join(app.getPath('userData'), 'starmap-media');
            fs.mkdirSync(dir, { recursive: true });
            const rawName = (body.name || `StarMap_${Date.now()}.png`).replace(/[<>:"/\\|?*]+/g, '_');
            const finalName = rawName.toLowerCase().endsWith('.png') ? rawName : `${rawName}.png`;
            const filePath = path.join(dir, finalName);
            fs.writeFileSync(filePath, Buffer.from(body.dataBase64, 'base64'));
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('svp:bridge-import-media', { name: finalName, filePath });
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, filePath }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: String(err) }));
          }
        });
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });
    svpBridgeServer.on('error', () => { /* ignore port-in-use */ });
    svpBridgeServer.listen(19420, '127.0.0.1');
  } catch { /* ignore */ }
}

ipcMain.handle('starmap:launch-external', () => {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    if (localApp) candidates.push(path.join(localApp, 'Programs', 'SVP StarMap Studio', 'SVP StarMap Studio.exe'));
    candidates.push(path.join(progFiles, 'SVP StarMap Studio', 'SVP StarMap Studio.exe'));
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/SVP StarMap Studio.app');
  }
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) return { ok: false, notFound: true };
  try {
    if (process.platform === 'darwin') {
      shell.openPath(found);
    } else {
      const child = spawn(found, [], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    return { ok: true };
  } catch {
    return { ok: false, notFound: true };
  }
});

ipcMain.handle('svp:confirm-quit', () => {
  allowQuit = true;
  if (svpBridgeServer) { try { svpBridgeServer.close(); } catch { /* ignore */ } svpBridgeServer = null; }
  closeAllOutputWindows();
  stopNativeEngineProcess();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  else app.quit();
});
