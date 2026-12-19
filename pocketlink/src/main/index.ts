import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray
} from 'electron';
import QRCode from 'qrcode';
import type {
  AppSettings,
  AppStateSnapshot,
  ConnectedDevice,
  InboxItem,
  PairingInfo
} from '../shared/types';
import { InputController } from './input';
import { getLanIp } from './network';
import { PocketLinkServer } from './server';
import { SettingsStore } from './store';

const MAX_INBOX_ITEMS = 100;
const MAX_CLIPBOARD_LENGTH = 100_000;
const CLIPBOARD_POLL_MS = 1000;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

let store: SettingsStore;
let server: PocketLinkServer;
let inputController: InputController;

let pairingInfo: PairingInfo = {
  url: '',
  qrDataUrl: '',
  ip: '127.0.0.1',
  port: 0,
  token: ''
};

let inbox: InboxItem[] = [];
const inboxFilePaths = new Map<string, string>();
let lastClip = '';
let clipboardTimer: NodeJS.Timeout | null = null;

function resolveResourcePath(folderName: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, folderName);
  }
  return path.join(app.getAppPath(), folderName);
}

function getLinuxAutostartPath(): string {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'autostart', 'pocketlink.desktop');
}

function applyAutoLaunch(enabled: boolean): void {
  if (!app.isPackaged) {
    return;
  }

  if (process.platform === 'linux') {
    const desktopFile = getLinuxAutostartPath();
    try {
      if (enabled) {
        fs.mkdirSync(path.dirname(desktopFile), { recursive: true });
        const execPath = process.env.APPIMAGE || process.execPath;
        const content = [
          '[Desktop Entry]',
          'Type=Application',
          'Version=1.0',
          'Name=PocketLink',
          'Comment=Connect your phone and PC over Wi-Fi',
          `Exec="${execPath}" --hidden`,
          'Terminal=false',
          'X-GNOME-Autostart-enabled=true',
          ''
        ].join('\n');
        fs.writeFileSync(desktopFile, content, 'utf8');
      } else if (fs.existsSync(desktopFile)) {
        fs.unlinkSync(desktopFile);
      }
    } catch {
      // Non-fatal if autostart directory is unavailable
    }
    return;
  }

  app.setLoginItemSettings({
    openAtLogin: enabled,
    openAsHidden: true,
    args: ['--hidden']
  });
}

async function refreshPairingInfo(): Promise<void> {
  const ip = getLanIp();
  const port = server.getPort();
  const token = server.getToken();
  const url = `http://${ip}:${port}/?t=${encodeURIComponent(token)}`;
  const qrDataUrl = await QRCode.toDataURL(url, {
    width: 240,
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  });
  pairingInfo = { url, qrDataUrl, ip, port, token };
}

function buildStateSnapshot(): AppStateSnapshot {
  return {
    pairing: pairingInfo,
    devices: server.getConnectedDevices(),
    sharedFiles: server.getSharedFiles(),
    inbox: [...inbox],
    settings: store.getSettings(),
    inputAvailable: inputController.isAvailable(),
    inputError: inputController.getError(),
    isPackaged: app.isPackaged,
    platform: process.platform
  };
}

function pushStateToRenderer(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pocketlink:state', buildStateSnapshot());
  }
  updateTrayMenu();
}

function addInboxItem(item: Omit<InboxItem, 'id' | 'timestamp'>, filePath?: string): void {
  const entry: InboxItem = {
    ...item,
    id: crypto.randomBytes(10).toString('base64url'),
    timestamp: Date.now()
  };
  if (filePath) {
    inboxFilePaths.set(entry.id, filePath);
  }

  inbox.unshift(entry);
  if (inbox.length > MAX_INBOX_ITEMS) {
    const removed = inbox.splice(MAX_INBOX_ITEMS);
    for (const old of removed) {
      inboxFilePaths.delete(old.id);
    }
  }

  pushStateToRenderer();
}

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function updateTrayMenu(): void {
  if (!tray) return;
  const settings = store.getSettings();
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open PocketLink',
      click: () => showMainWindow()
    },
    { type: 'separator' },
    {
      label: 'Allow remote control',
      type: 'checkbox',
      checked: settings.controlEnabled,
      click: (menuItem) => {
        applySettingsPatch({ controlEnabled: menuItem.checked });
      }
    },
    {
      label: 'Sync clipboard to phone',
      type: 'checkbox',
      checked: settings.clipboardSync,
      click: (menuItem) => {
        applySettingsPatch({ clipboardSync: menuItem.checked });
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray(): void {
  const iconPath = path.join(resolveResourcePath('assets'), 'icon.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (!icon.isEmpty()) {
    icon = icon.resize({ width: 18, height: 18 });
  }
  tray = new Tray(icon);
  tray.setToolTip('PocketLink');
  tray.on('click', () => {
    if (mainWindow && mainWindow.isVisible()) {
      mainWindow.focus();
    } else {
      showMainWindow();
    }
  });
  updateTrayMenu();
}

function applySettingsPatch(
  patch: Partial<Pick<AppSettings, 'controlEnabled' | 'clipboardSync' | 'launchAtLogin'>>
): void {
  const updated = store.updateSettings(patch);
  inputController.setEnabled(updated.controlEnabled);
  server.setFlags({
    controlEnabled: updated.controlEnabled,
    clipboardSync: updated.clipboardSync
  });

  if (typeof patch.launchAtLogin === 'boolean') {
    applyAutoLaunch(patch.launchAtLogin);
  }

  pushStateToRenderer();
}

async function promptForDeviceApproval(device: ConnectedDevice): Promise<boolean> {
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'PocketLink — Device Connection Request',
    message: `Allow ${device.name} to connect?`,
    detail:
      `Device IP: ${device.ip}\n\n` +
      'Approved devices can send files, access clipboard sync, and control your mouse and keyboard. ' +
      'Only allow devices you own and trust.',
    buttons: ['Deny', 'Allow'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };

  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);

  const approved = result.response === 1;
  if (approved) {
    store.approveDevice(device.id, device.name);
  }
  return approved;
}

function startClipboardWatcher(): void {
  lastClip = clipboard.readText();
  clipboardTimer = setInterval(() => {
    const current = clipboard.readText();
    if (current === lastClip) {
      return;
    }
    lastClip = current;

    const settings = store.getSettings();
    if (settings.clipboardSync && current.length > 0 && current.length <= MAX_CLIPBOARD_LENGTH) {
      server.broadcastClipboard(current);
    }
  }, CLIPBOARD_POLL_MS);
}

function setupSecurityHeaders(): void {
  const isDev = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL);
  const csp = isDev
    ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://localhost:* http://localhost:*"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    });
  });
}

function createWindow(startHidden: boolean): void {
  const iconPath = path.join(resolveResourcePath('assets'), 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1020,
    height: 740,
    minWidth: 780,
    minHeight: 580,
    show: !startHidden,
    title: 'PocketLink',
    icon: iconPath,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // Block navigation (e.g. from dragging files onto the window) and external popups
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('pocketlink:get-state', () => buildStateSnapshot());

  ipcMain.handle('pocketlink:rotate-token', async () => {
    server.rotateToken();
    await refreshPairingInfo();
    pushStateToRenderer();
  });

  ipcMain.handle('pocketlink:disconnect-device', (_event, deviceId: string) => {
    if (typeof deviceId === 'string') {
      server.disconnectDevice(deviceId);
      pushStateToRenderer();
    }
  });

  ipcMain.handle('pocketlink:send-text', (_event, text: string) => {
    if (typeof text === 'string' && text.trim().length > 0) {
      server.broadcastText(text);
    }
  });

  ipcMain.handle('pocketlink:send-clipboard', () => {
    const text = clipboard.readText();
    if (!text) {
      return { ok: false, error: 'Clipboard is empty' };
    }
    if (text.length > MAX_CLIPBOARD_LENGTH) {
      return { ok: false, error: 'Clipboard text exceeds 100,000 characters' };
    }
    lastClip = text;
    server.broadcastClipboard(text);
    return { ok: true };
  });

  ipcMain.handle('pocketlink:share-files', (_event, filePaths: string[]) => {
    if (!Array.isArray(filePaths)) return;
    for (const filePath of filePaths) {
      if (typeof filePath === 'string' && filePath.length > 0) {
        server.addSharedFile(filePath);
      }
    }
    pushStateToRenderer();
  });

  ipcMain.handle('pocketlink:pick-and-share-files', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Select files to share with your phone',
      properties: ['openFile', 'multiSelections']
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);

    if (!result.canceled && result.filePaths.length > 0) {
      for (const filePath of result.filePaths) {
        server.addSharedFile(filePath);
      }
      pushStateToRenderer();
    }
  });

  ipcMain.handle('pocketlink:unshare-file', (_event, fileId: string) => {
    if (typeof fileId === 'string') {
      server.removeSharedFile(fileId);
      pushStateToRenderer();
    }
  });

  ipcMain.handle('pocketlink:copy-text', (_event, text: string) => {
    if (typeof text === 'string') {
      lastClip = text;
      clipboard.writeText(text);
    }
  });

  ipcMain.handle('pocketlink:open-external-url', async (_event, rawUrl: string) => {
    if (typeof rawUrl !== 'string') return;
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        await shell.openExternal(parsed.toString());
      }
    } catch {
      // Ignore invalid or non-http(s) URLs
    }
  });

  ipcMain.handle('pocketlink:reveal-inbox-file', (_event, itemId: string) => {
    if (typeof itemId !== 'string') return;
    const realPath = inboxFilePaths.get(itemId);
    if (realPath && fs.existsSync(realPath)) {
      shell.showItemInFolder(realPath);
    }
  });

  ipcMain.handle('pocketlink:clear-inbox', () => {
    inbox = [];
    inboxFilePaths.clear();
    pushStateToRenderer();
  });

  ipcMain.handle(
    'pocketlink:update-settings',
    (
      _event,
      patch: Partial<Pick<AppSettings, 'controlEnabled' | 'clipboardSync' | 'launchAtLogin'>>
    ) => {
      if (!patch || typeof patch !== 'object') return;
      const cleanPatch: Partial<
        Pick<AppSettings, 'controlEnabled' | 'clipboardSync' | 'launchAtLogin'>
      > = {};
      if (typeof patch.controlEnabled === 'boolean') {
        cleanPatch.controlEnabled = patch.controlEnabled;
      }
      if (typeof patch.clipboardSync === 'boolean') {
        cleanPatch.clipboardSync = patch.clipboardSync;
      }
      if (typeof patch.launchAtLogin === 'boolean') {
        cleanPatch.launchAtLogin = patch.launchAtLogin;
      }
      applySettingsPatch(cleanPatch);
    }
  );

  ipcMain.handle('pocketlink:choose-download-dir', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Choose folder for received files',
      defaultPath: store.getSettings().downloadDir,
      properties: ['openDirectory', 'createDirectory']
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);

    if (!result.canceled && result.filePaths[0]) {
      store.updateSettings({ downloadDir: result.filePaths[0] });
      pushStateToRenderer();
    }
  });

  ipcMain.handle('pocketlink:open-download-dir', async () => {
    const dir = store.getSettings().downloadDir;
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  void app.whenReady().then(async () => {
    setupSecurityHeaders();

    const defaultDownloadDir = path.join(app.getPath('downloads'), 'PocketLink');
    store = new SettingsStore(app.getPath('userData'), defaultDownloadDir);
    const settings = store.getSettings();

    inputController = new InputController();
    inputController.setEnabled(settings.controlEnabled);
    await inputController.init();

    server = new PocketLinkServer({
      phoneDir: resolveResourcePath('phone'),
      getDownloadDir: () => store.getSettings().downloadDir,
      isDeviceTrusted: (deviceId) => store.isDeviceApproved(deviceId),
      requestApproval: (device) => promptForDeviceApproval(device),
      getClipboardText: () => clipboard.readText(),
      onDevicesChanged: () => pushStateToRenderer(),
      onControl: (_device, payload) => {
        void inputController.handleControl(payload);
      },
      onClip: (device, text) => {
        lastClip = text;
        clipboard.writeText(text);
        addInboxItem({
          kind: 'clipboard',
          deviceId: device.id,
          deviceName: device.name,
          text
        });
      },
      onText: (device, text) => {
        addInboxItem({
          kind: 'text',
          deviceId: device.id,
          deviceName: device.name,
          text
        });
      },
      onFileReceived: (device, file) => {
        addInboxItem(
          {
            kind: 'file',
            deviceId: device.id,
            deviceName: device.name,
            fileName: file.fileName,
            fileSize: file.size
          },
          file.filePath
        );
      }
    });

    server.setFlags({
      controlEnabled: settings.controlEnabled,
      clipboardSync: settings.clipboardSync
    });

    await server.start();
    await refreshPairingInfo();

    const startHidden =
      process.argv.includes('--hidden') ||
      (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAsHidden);

    registerIpcHandlers();
    createWindow(startHidden);
    createTray();
    startClipboardWatcher();

    app.on('activate', () => {
      if (!mainWindow) {
        createWindow(false);
      } else {
        showMainWindow();
      }
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (clipboardTimer) {
      clearInterval(clipboardTimer);
      clipboardTimer = null;
    }
    if (server) {
      void server.stop();
    }
  });

  app.on('window-all-closed', () => {
    // Keep running in the system tray until user chooses Quit
  });
}
