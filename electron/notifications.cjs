'use strict';

const { Notification } = require('electron');

// Keep a reference while a notification is on screen, so its click handler is
// not garbage collected.
const activeNotifications = new Set();

function cleanLine(value, maxLength) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Show one desktop notification. `kind` names it in log messages. Returns false
 * when there is nothing to show or the system does not support notifications.
 */
function showNotification(formatted, kind, options = {}) {
  const NotificationClass = options.NotificationClass || Notification;
  if (!formatted || !NotificationClass) return false;
  if (typeof NotificationClass.isSupported === 'function' && !NotificationClass.isSupported()) {
    return false;
  }
  let notification = null;
  try {
    notification = new NotificationClass({
      title: formatted.title,
      body: formatted.body,
      ...(options.icon ? { icon: options.icon } : {}),
    });
    notification.on('click', () => {
      if (typeof options.onClick === 'function') options.onClick();
    });
    notification.on('close', () => {
      activeNotifications.delete(notification);
    });
    notification.on('failed', (_event, error) => {
      activeNotifications.delete(notification);
      console.warn(`Daymail could not show a ${kind}:`, error);
    });
    activeNotifications.add(notification);
    notification.show();
    return true;
  } catch (error) {
    if (notification) activeNotifications.delete(notification);
    console.warn(`Daymail could not show a ${kind}:`, error && error.message);
    return false;
  }
}

module.exports = { cleanLine, showNotification };
