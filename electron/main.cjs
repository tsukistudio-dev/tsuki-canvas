const { app, BrowserWindow, shell, dialog, ipcMain, Menu } = require('electron');
const path = require('node:path');

let win;
let started;

async function startCore() {
  const { listen } = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'core', 'server.js')).href);
  return listen({ port: 0, host: '127.0.0.1' });
}

async function createWindow() {
  started = await startCore();
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 640,
    backgroundColor: '#14141a', title: 'Tsuki Canvas', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'ui', 'icon.png'),
    titleBarStyle: 'default',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL(`http://127.0.0.1:${started.port}/`);
  if (process.env.TSUKI_SMOKE) {
    // CI smoke test: prove the packaged app opens a window and renders the UI, then save a screenshot.
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      try {
        const title = await win.webContents.executeJavaScript("document.querySelectorAll('#nav button').length + ':' + (document.querySelector('.side h2')||{}).textContent");
        const img = await win.webContents.capturePage();
        require('node:fs').writeFileSync(process.env.TSUKI_SMOKE, img.toPNG());
        console.log('SMOKE_OK ' + title);
        app.exit(title.startsWith('7:Create') ? 0 : 3);
      } catch (e) { console.log('SMOKE_FAIL ' + e.message); app.exit(2); }
    }, 5000));
    setTimeout(() => app.exit(4), 60000);
  }
}

ipcMain.handle('pick-file', async (_e, opts) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: opts?.filters });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
ipcMain.handle('save-image', async (_e, { url, name }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled) return false;
  const res = await fetch(`http://127.0.0.1:${started.port}${url}`);
  require('node:fs').writeFileSync(r.filePath, Buffer.from(await res.arrayBuffer()));
  return r.filePath;
});

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
