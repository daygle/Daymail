'use strict';

const { Notification } = require('electron');

const activeNotifications = new Set();

function cleanLine(value, maxLength) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function formatMailNotification(account, messages) {
  const list = (Array.isArray(messages) ? messages : []).filter((item) => item && typeof item === 'object');
  if (list.length === 0) return null;
  const accountLabel = cleanLine(account && (account.email || account.name), 120) || 'Daymail';
  if (list.length === 1) {
    const message = list[0];
    const from = message.from && typeof message.from === 'object' ? message.from : {};
    const sender = cleanLine(from.name, 80) || cleanLine(from.email, 120) || 'Unknown sender';
    const subject = cleanLine(message.subject, 140) || '(no subject)';
    return {
      title: `New mail from ${sender}`,
      body: `${subject} — ${accountLabel}`,
    };
  }
  const subjects = list
    .slice(0, 2)
    .map((message) => cleanLine(message.subject, 90) || '(no subject)');
  const remaining = list.length - subjects.length;
  return {
    title: `${list.length} new messages`,
    body: `${accountLabel}: ${subjects.join('; ')}${remaining > 0 ? `; +${remaining} more` : ''}`,
  };
}

function showMailNotification(account, messages, options = {}) {
  const list = (Array.isArray(messages) ? messages : []).filter((item) => item && typeof item === 'object');
  const formatted = formatMailNotification(account, list);
  if (!formatted) return false;
  const NotificationClass = options.NotificationClass || Notification;
  if (!NotificationClass) return false;
  if (
    typeof NotificationClass.isSupported === 'function' &&
    !NotificationClass.isSupported()
  ) {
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
      console.warn('Daymail could not show a new mail notification:', error);
    });
    activeNotifications.add(notification);
    notification.show();
    return true;
  } catch (error) {
    if (notification) activeNotifications.delete(notification);
    console.warn('Daymail could not show a new mail notification:', error && error.message);
    return false;
  }
}

module.exports = { formatMailNotification, showMailNotification };
