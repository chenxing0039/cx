import { app, BrowserWindow, dialog, ipcMain, Menu, screen } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

let mainWin: BrowserWindow | null = null;
let allowClose = false;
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

  mainWin.on('close', (e) => {
    if (!allowClose && mainWin && !mainWin.isDestroyed()) {
      e.preventDefault();
      mainWin.webContents.send('starmap:request-close');
    }
  });

  mainWin.on('closed', () => {
    mainWin = null;
  });
}

ipcMain.handle('starmap:save-file', async (_e, payload: { title: string; defaultName: string; ext: string; dataBase64: string }) => {
  try {
    const extClean = (payload.ext || 'png').replace(/^\./, '');
    const res = await dialog.showSaveDialog(mainWin || (undefined as unknown as BrowserWindow), {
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
    const res = await dialog.showOpenDialog(mainWin || (undefined as unknown as BrowserWindow), {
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

ipcMain.handle('starmap:save-project', async (_e, payload: { filePath?: string | null; defaultName: string; data: string }) => {
  try {
    let targetPath = payload.filePath || '';
    if (!targetPath) {
      const def = (payload.defaultName || '未命名工程.starmap').endsWith('.starmap')
        ? payload.defaultName
        : `${payload.defaultName}.starmap`;
      const res = await dialog.showSaveDialog(mainWin || (undefined as unknown as BrowserWindow), {
        title: '保存 StarMap 工程',
        defaultPath: path.join(getLastDir(), def),
        filters: [
          { name: 'SVP StarMap 工程 (*.starmap)', extensions: ['starmap'] },
          { name: 'JSON 文件', extensions: ['json'] }
        ]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      targetPath = res.filePath;
    }
    lastSaveDir = path.dirname(targetPath);
    fs.writeFileSync(targetPath, payload.data, 'utf8');
    return { ok: true, filePath: targetPath };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle('starmap:open-project', async () => {
  try {
    const res = await dialog.showOpenDialog(mainWin || (undefined as unknown as BrowserWindow), {
      title: '打开 StarMap 工程',
      defaultPath: getLastDir(),
      properties: ['openFile'],
      filters: [
        { name: 'SVP StarMap 工程 (*.starmap)', extensions: ['starmap', 'json'] }
      ]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
    const filePath = res.filePaths[0];
    lastSaveDir = path.dirname(filePath);
    const data = fs.readFileSync(filePath, 'utf8');
    return { ok: true, filePath, data };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle('starmap:ask-unsaved-close', async (_e, projectName: string) => {
  const res = await dialog.showMessageBox(mainWin || (undefined as unknown as BrowserWindow), {
    type: 'warning',
    title: '保存更改',
    message: `工程「${projectName || '未命名工程.starmap'}」尚未保存，是否在关闭前保存？`,
    buttons: ['保存并关闭', '不保存直接关闭', '取消'],
    defaultId: 0,
    cancelId: 2
  });
  if (res.response === 0) return 'save';
  if (res.response === 1) return 'discard';
  return 'cancel';
});

ipcMain.handle('starmap:confirm-close', () => {
  allowClose = true;
  if (mainWin && !mainWin.isDestroyed()) mainWin.close();
  else app.quit();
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
