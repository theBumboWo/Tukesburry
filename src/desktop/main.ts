/**
 * Desktop app (Electron). Runs the engine host in-process and shows the
 * editor in a native window. MCP agents connect to the same host at
 * http://127.0.0.1:<port>/mcp while the app is open.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeBrowser } from '../host/browser';
import { type Host, startHost } from '../host/server';

const here = dirname(fileURLToPath(import.meta.url));
let host: Host | null = null;
let win: BrowserWindow | null = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(boot).catch((e) => {
    dialog.showErrorBox('Tukesburry could not start', String(e?.stack ?? e));
    app.exit(1);
  });
}

async function boot() {
  Menu.setApplicationMenu(null);
  const projectsRoot = join(app.getPath('documents'), 'Tukesburry Projects');
  mkdirSync(projectsRoot, { recursive: true });
  const dataDir = app.getPath('userData');
  const log = (...a: unknown[]) => console.log('[tukesburry]', ...a);
  const port = Number(process.env.TK_PORT ?? 7777);
  try {
    host = await startHost({ port, projectsRoot, dataDir, autosaveSeconds: 60, log });
  } catch {
    // another instance or app owns the port: pick any free one (agents see it in Help ▸ Connect an AI Agent)
    host = await startHost({ port: 0, projectsRoot, dataDir, autosaveSeconds: 60, log });
  }
  log(`engine host on ${host.url}`);

  ipcMain.handle('tk:pickFolder', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath: defaultPath && existsSync(defaultPath) ? defaultPath : projectsRoot });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('tk:pickFiles', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.on('tk:reveal', (_e, p: string) => {
    try {
      if (existsSync(p) && statSync(p).isDirectory()) shell.openPath(p);
      else shell.showItemInFolder(p);
    } catch {
      /* ignore */
    }
  });
  ipcMain.on('tk:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  ipcMain.on('tk:devtools', () => win?.webContents.toggleDevTools());
  ipcMain.on('tk:quit', () => {
    quitting = true;
    app.quit();
  });
  createWindow();
}

function createWindow() {
  const icon = join(here, '..', '..', 'build', 'icon.png');
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#161616',
    title: 'Tukesburry',
    icon: existsSync(icon) ? icon : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      additionalArguments: [`--tk-version=${app.getVersion()}`],
    },
  });
  win.once('ready-to-show', () => {
    win!.maximize();
    win!.show();
  });
  // links that leave the editor open in the user's browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (host && !url.startsWith(host.url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win?.webContents.toggleDevTools();
  });
  win.on('close', (e) => {
    if (quitting || !host) return;
    const s = host.session;
    if (s.dir && s.engine.dirty) {
      const choice = dialog.showMessageBoxSync(win!, {
        type: 'question',
        buttons: ['Save', "Don't Save", 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        title: 'Unsaved changes',
        message: `Save changes to "${s.engine.project.name}" before closing?`,
      });
      if (choice === 2) {
        e.preventDefault();
        return;
      }
      if (choice === 0) {
        e.preventDefault();
        s.save().finally(() => {
          quitting = true;
          win?.close();
        });
      }
    }
  });
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(`${host!.url}/`);
}

app.on('window-all-closed', async () => {
  try {
    await host?.close();
    await closeBrowser();
  } finally {
    app.quit();
  }
});
