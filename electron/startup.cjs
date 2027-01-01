'use strict';

const path = require('node:path');

const LOGIN_ITEM_NAME = 'Daymail';
const SHORTCUT_FILE_NAME = 'Daymail.lnk';
const APP_USER_MODEL_ID = 'studio.daymail.app';

/**
 * True in the Microsoft Store package. Windows keeps its registry writes private
 * to the package, so startup and mailto come from the package manifest instead.
 */
function isStoreApp() {
  return Boolean(process.windowsStore);
}

function normalizeAppPath(argv, platform) {
  const raw = Array.isArray(argv) && argv[1] ? String(argv[1]) : '';
  if (!raw) return '';
  return platform === 'win32' ? path.win32.resolve(raw) : path.resolve(raw);
}

function buildLoginItemSettings({
  enabled,
  isPackaged = false,
  defaultApp = false,
  execPath = process.execPath,
  argv = process.argv,
  platform = process.platform,
  appPath = '',
} = {}) {
  const settings = {
    openAtLogin: Boolean(enabled),
    name: LOGIN_ITEM_NAME,
  };
  if (execPath) settings.path = execPath;
  if (!isPackaged && defaultApp) {
    const entry = appPath || normalizeAppPath(argv, platform);
    if (entry) settings.args = [entry];
  }
  return settings;
}

function applyStartWithWindows(app, enabled, options = {}) {
  const platform = options.platform || process.platform;
  const storeApp = options.storeApp !== undefined ? options.storeApp : isStoreApp();
  if (platform !== 'win32' || storeApp) return { supported: false, applied: false };
  if (!app || typeof app.setLoginItemSettings !== 'function') {
    throw new Error('Daymail could not change the Windows startup setting.');
  }
  const settings = buildLoginItemSettings({
    enabled,
    platform,
    isPackaged:
      options.isPackaged !== undefined ? options.isPackaged : Boolean(app.isPackaged),
    defaultApp:
      options.defaultApp !== undefined ? options.defaultApp : Boolean(process.defaultApp),
    execPath: options.execPath !== undefined ? options.execPath : process.execPath,
    argv: options.argv || process.argv,
    appPath: options.appPath,
  });
  app.setLoginItemSettings(settings);
  return { supported: true, applied: true, settings };
}

function desktopShortcutPath(app, platform = process.platform) {
  if (platform !== 'win32') return '';
  let desktop = '';
  try {
    desktop = app && typeof app.getPath === 'function' ? app.getPath('desktop') : '';
  } catch {
    desktop = '';
  }
  if (!desktop) return '';
  return path.win32.join(desktop, SHORTCUT_FILE_NAME);
}

function shortcutExists(shell, linkPath) {
  if (!linkPath || !shell || typeof shell.readShortcutLink !== 'function') return false;
  try {
    shell.readShortcutLink(linkPath);
    return true;
  } catch {
    return false;
  }
}

function getDesktopShortcutStatus({
  app,
  shell,
  platform = process.platform,
  storeApp = isStoreApp(),
} = {}) {
  if (platform !== 'win32' || storeApp) return { supported: false, exists: false, path: '' };
  const linkPath = desktopShortcutPath(app, platform);
  return {
    supported: true,
    exists: shortcutExists(shell, linkPath),
    path: linkPath,
  };
}

function createDesktopShortcut({
  app,
  shell,
  platform = process.platform,
  execPath = process.execPath,
  isPackaged,
  defaultApp = false,
  argv = process.argv,
  appPath = '',
  storeApp = isStoreApp(),
} = {}) {
  if (platform !== 'win32' || storeApp) {
    return { supported: false, created: false, exists: false, path: '' };
  }
  if (!app || typeof app.getPath !== 'function' || !shell || typeof shell.writeShortcutLink !== 'function') {
    throw new Error('Daymail could not create the desktop shortcut.');
  }
  const linkPath = desktopShortcutPath(app, platform);
  if (!linkPath) throw new Error('Daymail could not find the Desktop folder.');
  const packaged = isPackaged !== undefined ? isPackaged : Boolean(app.isPackaged);
  const target = execPath || process.execPath;
  if (!target) throw new Error('Daymail could not find its application file.');
  const details = {
    target,
    cwd: path.win32.dirname(target),
    description: 'Daymail mail and calendar',
    icon: target,
    iconIndex: 0,
    appUserModelId: APP_USER_MODEL_ID,
  };
  if (!packaged && (defaultApp || (Array.isArray(argv) && argv[1]))) {
    const entry = appPath || normalizeAppPath(argv, platform);
    if (entry) details.args = `"${entry}"`;
  }
  const operation = shortcutExists(shell, linkPath) ? 'replace' : 'create';
  const ok = shell.writeShortcutLink(linkPath, operation, details);
  if (!ok) throw new Error('Daymail could not create the desktop shortcut.');
  return { supported: true, created: true, exists: true, path: linkPath };
}

module.exports = {
  isStoreApp,
  buildLoginItemSettings,
  applyStartWithWindows,
  getDesktopShortcutStatus,
  createDesktopShortcut,
};
