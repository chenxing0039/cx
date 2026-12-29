import { app, BrowserWindow, dialog, ipcMain, Menu, screen } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

let mainWin: BrowserWindow | null = null;
let lastSaveDir = '';

function getLastDir(): string {
  if (lastSaveDir && fs.existsSync(lastSaveDir)) return lastSaveDir;
  return app.getPath('desktop');
}

function createStarMapWindow() {
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const w = Math.min(1560, Math.max(1080, wa.width - 40));
  const h = Math.min(960, Math.max(680, wa.height - 40));

  mainWin = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0b0e14',
    title: 'SVP StarMap Studio',
    icon: path.join(__dirname, '..', 'assets', 'starmap-icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'starmap-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  Menu.setApplicationMenu(null);

  const candidates = [
    path.join(__dirname, '..', 'dist', 'starmap', 'index.html'),
    path.join(__dirname, '..', 'public', 'starmap', 'index.html')
  ];
  const htmlFile = candidates.find((p) => fs.existsSync(p)) || candidates[0];
  mainWin.loadFile(htmlFile);

  mainWin.on('closed', () => {
    mainWin = null;
  });
}

ipcMain.handle('starmap:save-file', async (_e, payload: { title: string; defaultName: string; ext: string; dataBase64: string }) => {
  try {
    const extClean = (payload.ext || 'png').replace(/^\./, '');
    const res = await dialog.showSaveDialog(mainWin || undefined as unknown as BrowserWindow, {
      title: payload.title || '保存文件',
      defaultPath: path.join(getLastDir(), payload.defaultName || `StarMap.${extClean}`),
      filters: [
        { name: `${extClean.toUpperCase()} 文件`, extensions: [extClean] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    lastSaveDir = path.dirname(res.filePath);
    fs.writeFileSync(res.filePath, Buffer.from(payload.dataBase64, 'base64'));
    return { ok: true, filePath: res.filePath };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle('starmap:save-files-to-dir', async (_e, payload: { title: string; files: Array<{ name: string; dataBase64: string }> }) => {
  try {
    const res = await dialog.showOpenDialog(mainWin || undefined as unknown as BrowserWindow, {
      title: payload.title || '选择保存目录',
      defaultPath: getLastDir(),
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
    const dirPath = res.filePaths[0];
    lastSaveDir = dirPath;
    for (const f of payload.files || []) {
      fs.writeFileSync(path.join(dirPath, f.name), Buffer.from(f.dataBase64, 'base64'));
    }
    return { ok: true, dirPath };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

app.whenReady().then(() => {
  createStarMapWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createStarMapWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
