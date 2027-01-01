const {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  screen,
  session,
  shell,
  Tray,
  nativeImage,
} = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerIpcHandlers } = require('./ipc-handlers.cjs');
const { startBackgroundSync, stopBackgroundSync, runOnce } = require('./background-sync.cjs');
const settingsStore = require('./settings-store.cjs');
const { applySpellCheck, attachTextMenu } = require('./spell-check.cjs');
const startup = require('./startup.cjs');
const trayStatus = require('./tray-status.cjs');
const accountStore = require('./account-store.cjs');
const mail = require('./mail-service.cjs');
const { runQuitCleanup } = require('./quit-actions.cjs');
const {
  parseMailtoUrl,
  extractMailtoArg,
  registerWindowsMailClient,
} = require('./mailto.cjs');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let quitPhase = 'idle';
let undoable = null;
let trayHintShown = false;
let rendererReady = false;
const pendingMailto = [];
const composeWindows = new Map();
let trayImages = null;
let overlayImages = null;
let trayUnreadCount = -1;
// Mail has arrived since the main window was last in front.
let hasNewMail = false;

const APP_ID = 'studio.daymail.app';
const BUILD_DIR = path.join(__dirname, '..', 'build');
// An .ico file holds a sharp image for every screen scale, but only Windows reads it.
const ICON_TYPE = process.platform === 'win32' ? 'ico' : 'png';
const APP_ICON = path.join(BUILD_DIR, `icon.${ICON_TYPE}`);
const isSafeExternal = (url) => /^(https?:|mailto:)/i.test(url || '');
const COMPOSE_IPC_CHANNELS = new Set([
  'outbox:send',
  'mail:save-draft',
  'settings:get',
  'contacts:cached',
]);

const RENDERER_PAGE = path.join(__dirname, '..', 'dist', 'index.html');

function rendererDevServerUrl() {
  return app.isPackaged ? '' : process.env.VITE_DEV_SERVER_URL || '';
}

function isAllowedRendererUrl(rawUrl) {
  const devServerUrl = rendererDevServerUrl();
  try {
    if (devServerUrl) return new URL(rawUrl).origin === new URL(devServerUrl).origin;
    const pageUrl = pathToFileURL(RENDERER_PAGE).toString();
    return String(rawUrl || '').split(/[?#]/)[0] === pageUrl;
  } catch {
    return false;
  }
}

function trustedWindowKind(event) {
  const contents = event && event.sender;
  const frame = event && event.senderFrame;
  if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) return '';
  if (!frame || !contents.mainFrame || contents.mainFrame !== frame) return '';
  if (!isAllowedRendererUrl(frame.url)) return '';
  const id = contents.id;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === id) return 'main';
  if (composeWindows.has(id)) return 'compose';
  return '';
}

function authorizeIpcSender(event, channel) {
  const kind = trustedWindowKind(event);
  if (kind === 'main') return true;
  if (kind === 'compose') return COMPOSE_IPC_CHANNELS.has(channel);
  return false;
}

function openExternal(url) {
  if (!isSafeExternal(url)) return;
  shell.openExternal(url).catch((error) => {
    console.error('Daymail could not open an external link:', error);
  });
}

/** Open links in the system browser. The window itself never leaves the app. */
function keepLinksOutside(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url === win.webContents.getURL()) return;
    event.preventDefault();
    openExternal(url);
  });
}

function loadRenderer(win, query = {}) {
  const devServerUrl = rendererDevServerUrl();
  if (!devServerUrl) return win.loadFile(RENDERER_PAGE, { query });
  const url = new URL(devServerUrl);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return win.loadURL(url.toString());
}

function showTrayHintOnce() {
  if (process.platform !== 'win32' || !tray || trayHintShown) return;
  trayHintShown = true;
  try {
    tray.displayBalloon({
      title: 'Daymail is still running',
      content: 'Daymail keeps checking for mail here. Right-click this icon to quit.',
    });
  } catch (error) {
    console.warn('Daymail could not show the notification area hint:', error.message);
  }
}

function hideToTray(win) {
  win.hide();
  showTrayHintOnce();
}

function flushMailtoQueue() {
  if (!mainWindow || mainWindow.isDestroyed() || !rendererReady) return;
  const queued = pendingMailto.splice(0);
  for (const item of queued) mainWindow.webContents.send('mailto:open', item);
}

function queueMailto(url) {
  const link = parseMailtoUrl(url);
  if (!link) return false;
  pendingMailto.push(link);
  flushMailtoQueue();
  return true;
}

function queueMailtoFromArgv(argv) {
  const url = extractMailtoArg(argv);
  return url ? queueMailto(url) : false;
}

function showMainWindow() {
  if (isQuitting) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady()) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  flushMailtoQueue();
}

function loadTrayImages() {
  if (trayImages) return trayImages;
  const load = (name) => {
    const image = nativeImage.createFromPath(path.join(BUILD_DIR, `${name}.${ICON_TYPE}`));
    return ICON_TYPE === 'ico' || image.isEmpty() ? image : image.resize({ width: 22, height: 22 });
  };
  trayImages = {
    normal: load('icon'),
    unread: load('tray-unread'),
    newMail: load('tray-newmail'),
  };
  return trayImages;
}

function loadOverlayImages() {
  if (overlayImages) return overlayImages;
  const loaded = {};
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9plus']) {
    const image = nativeImage.createFromPath(path.join(BUILD_DIR, `overlay-${key}.png`));
    if (!image.isEmpty()) loaded[`overlay-${key}`] = image;
  }
  overlayImages = loaded;
  return overlayImages;
}

async function getTotalUnreadCount() {
  try {
    const counts = await Promise.all(
      accountStore.listAccounts().map((account) =>
        mail.getUnreadCount(account.id).catch(() => 0),
      ),
    );
    return trayStatus.totalUnreadCount(counts);
  } catch (error) {
    console.warn('Daymail could not read the unread count for the tray icon:', error.message);
    return 0;
  }
}

function buildTrayContextMenu(count) {
  return Menu.buildFromTemplate(
    trayStatus.buildTrayMenuTemplate(count, {
      onOpen: () => showMainWindow(),
      onCheck: () => {
        void runOnce();
      },
      onQuit: () => app.quit(),
    }),
  );
}

let trayUpdateSeq = 0;

async function updateTrayStatus(options = {}) {
  const seq = (trayUpdateSeq += 1);
  const force = Boolean(options && typeof options === 'object' && options.force);
  const count = await getTotalUnreadCount();
  if (seq !== trayUpdateSeq) return trayUnreadCount;
  if (!force && count === trayUnreadCount) return count;
  trayUnreadCount = count;
  if (count === 0) hasNewMail = false;
  trayStatus.applyTrayStatus({
    count,
    newMail: hasNewMail,
    tray,
    win: mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
    dock: process.platform === 'darwin' && app.dock ? app.dock : null,
    platform: process.platform,
    images: loadTrayImages(),
    windowIcons: { normal: APP_ICON, newMail: path.join(BUILD_DIR, 'icon-newmail.ico') },
    overlayImages: process.platform === 'win32' ? loadOverlayImages() : {},
    contextMenu: tray ? buildTrayContextMenu(count) : null,
  });
  return count;
}

/** Change the icons when mail arrives, and change them back once the user looks. */
function setNewMail(value) {
  if (value && mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return;
  if (hasNewMail === value) return;
  hasNewMail = value;
  void updateTrayStatus({ force: true });
}

function createTray() {
  if (tray) return tray;
  try {
    tray = new Tray(loadTrayImages().normal);
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
    void updateTrayStatus({ force: true });
  } catch (error) {
    console.warn('Daymail could not add the notification area icon:', error.message);
    tray = null;
  }
  return tray;
}

function configureApplicationMenu() {
  if (process.platform !== 'darwin') {
    // The window is frameless. Remove the default File/Edit/View menu bar.
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

function initialWindowSize() {
  const { workAreaSize } = screen.getPrimaryDisplay();
  return {
    width: Math.min(1440, Math.max(1024, workAreaSize.width - 80)),
    height: Math.min(900, Math.max(700, workAreaSize.height - 80)),
  };
}

function createWindow() {
  const { width, height } = initialWindowSize();
  const win = new BrowserWindow({
    width,
    height,
    minWidth: 1024,
    minHeight: 700,
    center: true,
    frame: false,
    show: false,
    backgroundColor: '#f3f1ec',
    title: 'Daymail',
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  mainWindow = win;
  rendererReady = false;
  void updateTrayStatus({ force: true });

  const showWindow = () => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  };

  win.on('page-title-updated', (event) => {
    event.preventDefault();
  });
  win.once('ready-to-show', showWindow);
  win.webContents.once('did-finish-load', showWindow);
  // Also after a reload. Email links wait until the page can take them.
  win.webContents.on('did-finish-load', () => {
    if (mainWindow !== win) return;
    rendererReady = true;
    void updateTrayStatus({ force: true });
    flushMailtoQueue();
  });
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace && mainWindow === win) rendererReady = false;
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    console.error(`Daymail failed to load ${validatedURL}: ${errorDescription} (${errorCode})`);
    showWindow();
  });

  win.on('focus', () => setNewMail(false));
  // Windows makes a new taskbar button for a window that was hidden, without the badge.
  win.on('show', () => {
    void updateTrayStatus({ force: true });
  });
  win.on('maximize', () => {
    win.webContents.send('window:maximized', true);
  });
  win.on('unmaximize', () => {
    win.webContents.send('window:maximized', false);
  });
  win.on('close', (event) => {
    if (isQuitting) return;
    if (settingsStore.getSettings().closeToTray && tray) {
      event.preventDefault();
      hideToTray(win);
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  keepLinksOutside(win);
  attachTextMenu(win);

  loadRenderer(win).catch((error) => {
    console.error('Daymail could not load its window:', error);
  });
}

function composeWindowTitle(compose) {
  return compose && compose.mode === 'replyAll' ? 'Reply All — Daymail' : 'Reply — Daymail';
}

function createComposeWindow(payload) {
  const compose =
    payload && payload.compose && typeof payload.compose === 'object' ? payload.compose : null;
  if (!compose || (compose.mode !== 'reply' && compose.mode !== 'replyAll')) {
    throw new Error('Daymail could not prepare the reply window.');
  }
  const win = new BrowserWindow({
    width: 780,
    height: 780,
    minWidth: 620,
    minHeight: 520,
    center: true,
    show: false,
    backgroundColor: '#f3f1ec',
    title: composeWindowTitle(compose),
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'compose-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  const wcId = win.webContents.id;
  const entry = {
    state: {
      compose,
      accountId: payload && typeof payload.accountId === 'string' ? payload.accountId : '',
    },
    allowClose: false,
    loaded: false,
  };
  composeWindows.set(wcId, entry);

  const showWindow = () => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  };
  win.once('ready-to-show', showWindow);
  win.webContents.once('did-finish-load', () => {
    entry.loaded = true;
    showWindow();
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    console.error(
      `Daymail failed to load its reply window ${validatedURL}: ${errorDescription} (${errorCode})`,
    );
    showWindow();
  });
  win.on('close', (event) => {
    if (entry.allowClose || isQuitting || !entry.loaded || win.webContents.isDestroyed()) return;
    event.preventDefault();
    win.webContents.send('compose:request-close');
  });
  win.on('closed', () => {
    composeWindows.delete(wcId);
  });
  keepLinksOutside(win);
  attachTextMenu(win);

  loadRenderer(win, { composeWindow: '1' }).catch((error) => {
    console.error('Daymail could not load its reply window:', error);
  });
  return win;
}

const fromSender = (event) => BrowserWindow.fromWebContents(event.sender);

ipcMain.on('window:minimize', (event) => {
  if (trustedWindowKind(event) !== 'main') return;
  fromSender(event)?.minimize();
});
ipcMain.on('window:toggle-maximize', (event) => {
  if (trustedWindowKind(event) !== 'main') return;
  const win = fromSender(event);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on('window:close', (event) => {
  if (trustedWindowKind(event) !== 'main') return;
  fromSender(event)?.close();
});
ipcMain.handle('window:is-maximized', (event) => {
  if (trustedWindowKind(event) !== 'main') return false;
  return Boolean(fromSender(event)?.isMaximized());
});
ipcMain.on('app:open-external', (event, url) => {
  if (trustedWindowKind(event) !== 'main') return;
  openExternal(url);
});
ipcMain.handle('compose:open-window', (event, payload) => {
  if (trustedWindowKind(event) !== 'main') {
    return { ok: false, error: 'This request is not allowed.' };
  }
  try {
    createComposeWindow(payload || {});
    return { ok: true, data: true };
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'Daymail could not open the reply window.',
    };
  }
});
ipcMain.handle('compose:get-state', (event) => {
  if (trustedWindowKind(event) !== 'compose') {
    return { ok: false, error: 'This request is not allowed.' };
  }
  const entry = composeWindows.get(event.sender.id);
  if (!entry) return { ok: false, error: 'This reply window is no longer ready.' };
  return { ok: true, data: entry.state };
});
ipcMain.handle('compose:close-window', (event) => {
  if (trustedWindowKind(event) !== 'compose') {
    return { ok: false, error: 'This request is not allowed.' };
  }
  const win = fromSender(event);
  const entry = composeWindows.get(event.sender.id);
  if (entry) entry.allowClose = true;
  if (win && !win.isDestroyed()) {
    setImmediate(() => {
      if (!win.isDestroyed()) win.close();
    });
  }
  return { ok: true, data: true };
});
ipcMain.handle('compose:notify-updated', (event, payload) => {
  if (trustedWindowKind(event) !== 'compose') {
    return { ok: false, error: 'This request is not allowed.' };
  }
  const accountId = payload && typeof payload.accountId === 'string' ? payload.accountId : '';
  const message = payload && typeof payload.message === 'string' ? payload.message : '';
  const tone =
    payload && ['success', 'error', 'info'].includes(payload.tone) ? payload.tone : 'success';
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sync:updated', { accountId });
    mainWindow.webContents.send('compose:completed', { message, tone });
  }
  return { ok: true, data: true };
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  queueMailtoFromArgv(process.argv);

  app.on('second-instance', (_event, argv) => {
    queueMailtoFromArgv(argv);
    showMainWindow();
    flushMailtoQueue();
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    queueMailto(url);
    if (app.isReady()) {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
      else showMainWindow();
      flushMailtoQueue();
    }
  });

  app
    .whenReady()
    .then(() => {
      if (process.platform === 'win32') {
        // The Store package has its own id. Another id would stop its notifications.
        if (!startup.isStoreApp()) app.setAppUserModelId(APP_ID);
        try {
          startup.applyStartWithWindows(app, settingsStore.getSettings().startWithWindows);
        } catch (error) {
          console.warn('Daymail could not apply the Windows startup setting:', error.message);
        }
        // An unpacked copy has no installer, so the app registers at start. A
        // development run would register the plain electron.exe instead.
        if (app.isPackaged && !startup.isStoreApp()) {
          void registerWindowsMailClient({ onlyIfChanged: true }).catch((error) => {
            console.warn('Daymail could not register as a Windows mail app:', error.message);
          });
        }
      }
      configureApplicationMenu();
      // Before the first window, so that a dictionary that is not wanted is not downloaded.
      applySpellCheck({
        app,
        session: session.defaultSession,
        settings: settingsStore.getSettings(),
      });
      undoable = registerIpcHandlers({
        onEventDelete: (change) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('calendar:delete-changed', change);
          }
        },
        onOutboxChanged: (change) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          mainWindow.webContents.send('outbox:changed', change);
          // The message opens again in the window, so show it.
          if (change.status === 'failed' && !mainWindow.isVisible()) showMainWindow();
        },
        onStateChanged: () => {
          void updateTrayStatus();
        },
        authorizeSender: authorizeIpcSender,
      });
      createTray();
      createWindow();
      startBackgroundSync({
        onNotificationClick: showMainWindow,
        onNewMail: () => setNewMail(true),
        onMailStateChange: () => {
          void updateTrayStatus();
        },
      });
      app.on('activate', () => {
        showMainWindow();
      });
    })
    .catch((error) => {
      console.error('Daymail failed to start:', error);
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    stopBackgroundSync();
    if (quitPhase === 'ready') return;
    if (quitPhase === 'cleaning') {
      event.preventDefault();
      return;
    }
    const quitSettings = settingsStore.getSettings();
    const waiting = Boolean(undoable && undoable.isBusy());
    if (!waiting && !quitSettings.emptyTrashOnExit && !quitSettings.emptySpamOnExit) return;
    event.preventDefault();
    quitPhase = 'cleaning';
    void (waiting ? undoable.flush() : Promise.resolve())
      .then(() => runQuitCleanup())
      .catch((error) => {
        console.warn('Daymail could not empty Trash or Spam on exit:', error && error.message);
      })
      .finally(() => {
        quitPhase = 'ready';
        app.quit();
      });
  });

  app.on('will-quit', () => {
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}
