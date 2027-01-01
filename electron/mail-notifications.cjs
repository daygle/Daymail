'use strict';

const { cleanLine, showNotification } = require('./notifications.cjs');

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
  return showNotification(
    formatMailNotification(account, messages),
    'new mail notification',
    options,
  );
}

module.exports = { formatMailNotification, showMailNotification };
