'use strict';

function normalizeUnreadCount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
}

function totalUnreadCount(counts) {
  if (!Array.isArray(counts)) return 0;
  let total = 0;
  for (const value of counts) total += normalizeUnreadCount(value);
  return total;
}

function unreadDescription(count) {
  const unread = normalizeUnreadCount(count);
  if (unread === 0) return 'No unread messages';
  if (unread === 1) return '1 unread message';
  return `${unread} unread messages`;
}

function trayTooltip(count) {
  const unread = normalizeUnreadCount(count);
  if (unread === 0) return 'Daymail — mail and calendar';
  return `Daymail — ${unreadDescription(unread)}`;
}

function windowTitle(count) {
  const unread = normalizeUnreadCount(count);
  return unread > 0 ? `Daymail (${unread} unread)` : 'Daymail';
}

function overlayAssetName(count) {
  const unread = normalizeUnreadCount(count);
  if (unread === 0) return null;
  if (unread > 9) return 'overlay-9plus';
  return `overlay-${unread}`;
}

function overlayDescription(count) {
  return normalizeUnreadCount(count) > 0 ? unreadDescription(count) : '';
}

function dockBadge(count) {
  const unread = normalizeUnreadCount(count);
  if (unread === 0) return '';
  return unread > 99 ? '99+' : String(unread);
}

function buildTrayMenuTemplate(count, actions = {}) {
  const unread = normalizeUnreadCount(count);
  const menuActions = actions && typeof actions === 'object' ? actions : {};
  return [
    { label: unreadDescription(unread), enabled: false },
    { type: 'separator' },
    { label: 'Open Daymail', click: menuActions.onOpen },
    { label: 'Check for New Mail', click: menuActions.onCheck },
    { type: 'separator' },
    { label: 'Quit Daymail', click: menuActions.onQuit },
  ];
}

/**
 * Show the mail state on the notification area icon, the window and its taskbar
 * button (Windows), and the Dock badge (macOS). `newMail` is true while mail has
 * arrived that the user has not looked at yet. Returns the clean unread count.
 */
function applyTrayStatus({
  count,
  newMail = false,
  tray,
  win,
  dock,
  platform,
  images = {},
  windowIcons = {},
  overlayImages,
  contextMenu,
} = {}) {
  const unread = normalizeUnreadCount(count);
  const isNew = newMail && unread > 0;
  if (tray) {
    const image = isNew ? images.newMail : unread > 0 ? images.unread : images.normal;
    if (image) tray.setImage(image);
    tray.setToolTip(trayTooltip(unread));
    if (contextMenu) tray.setContextMenu(contextMenu);
  }
  if (win) {
    win.setTitle(windowTitle(unread));
    if (platform === 'win32') {
      const icon = isNew ? windowIcons.newMail : windowIcons.normal;
      if (icon) win.setIcon(icon);
      const assetName = overlayAssetName(unread);
      const overlay = assetName && overlayImages ? overlayImages[assetName] : null;
      win.setOverlayIcon(overlay || null, overlayDescription(unread));
      // The taskbar button stays highlighted until the user opens the window.
      win.flashFrame(isNew);
    }
  }
  if (platform === 'darwin' && dock) dock.setBadge(dockBadge(unread));
  return unread;
}

module.exports = {
  normalizeUnreadCount,
  totalUnreadCount,
  unreadDescription,
  trayTooltip,
  windowTitle,
  overlayAssetName,
  overlayDescription,
  dockBadge,
  buildTrayMenuTemplate,
  applyTrayStatus,
};
