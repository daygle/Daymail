'use strict';

const store = require('./account-store.cjs');
const mail = require('./mail-service.cjs');

const STATE_FILE = 'out-of-office.json';
const NO_REPLY_LOCAL_PART =
  /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)([+._-].*)?$/i;

function pad(value) {
  return String(value).padStart(2, '0');
}

function localDateKey(nowMs = Date.now()) {
  const date = new Date(nowMs);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function isOutOfOfficeActive(settings, nowMs = Date.now()) {
  if (!settings || typeof settings !== 'object' || !settings.enabled) return false;
  const hasText = typeof settings.message === 'string' && Boolean(settings.message.trim());
  const hasHtml =
    settings.format === 'html' &&
    typeof settings.messageHtml === 'string' &&
    Boolean(settings.messageHtml.trim());
  if (!hasText && !hasHtml) return false;
  const today = localDateKey(nowMs);
  if (settings.startDate && today < settings.startDate) return false;
  if (settings.endDate && today > settings.endDate) return false;
  return true;
}

function shouldAutoReply({ account, record, state } = {}) {
  const accountEmail = String(account && account.email ? account.email : '')
    .trim()
    .toLowerCase();
  const from = record && record.from && typeof record.from === 'object' ? record.from : {};
  const sender = String(from.email || '')
    .trim()
    .toLowerCase();
  if (!sender || !sender.includes('@')) return { ok: false, reason: 'invalid-sender' };
  if (sender === accountEmail) return { ok: false, reason: 'own-address' };
  if (record && record._automated) return { ok: false, reason: 'automated' };
  const localPart = sender.split('@')[0] || '';
  if (NO_REPLY_LOCAL_PART.test(localPart)) return { ok: false, reason: 'no-reply' };
  const sent = state && state.sent && typeof state.sent === 'object' ? state.sent : {};
  if (Object.prototype.hasOwnProperty.call(sent, sender)) {
    return { ok: false, reason: 'already-replied' };
  }
  return { ok: true, sender };
}

async function readState(accountId) {
  const raw = await store.readCacheAsync(accountId, STATE_FILE, null);
  const sent = {};
  if (raw && typeof raw === 'object' && raw.sent && typeof raw.sent === 'object') {
    for (const [key, value] of Object.entries(raw.sent)) {
      if (typeof key === 'string' && key.includes('@') && typeof value === 'string') {
        sent[key.toLowerCase()] = value;
      }
    }
  }
  return { sent };
}

async function saveState(accountId, state) {
  await store.writeCacheAsync(accountId, STATE_FILE, { sent: state.sent });
}

async function resetState(accountId) {
  if (!accountId) return;
  await store.writeCacheAsync(accountId, STATE_FILE, { sent: {} });
}

/**
 * Send out-of-office replies for new Inbox messages. Each sender gets one
 * reply until the out-of-office setting is turned off. Returns counts for
 * tests and logs.
 */
async function processNewInbox(accountId, newInbox, options = {}) {
  const result = { active: false, sent: 0, skipped: 0, failed: 0 };
  if (!accountId) return result;
  const account = store.getFullAccount(accountId);
  if (!account) return result;
  const settings = account.outOfOffice;
  const now = options && Number.isFinite(options.now) ? options.now : Date.now();
  if (!isOutOfOfficeActive(settings, now)) return result;
  result.active = true;
  const items = Array.isArray(newInbox) ? newInbox : [];
  if (items.length === 0) return result;
  const cache = await store.readCacheAsync(accountId, 'mail.json', null);
  const records =
    cache && cache.emails && typeof cache.emails === 'object' ? cache.emails : {};
  const state = await readState(accountId);
  const sendReply =
    options && typeof options.sendAutoReply === 'function'
      ? options.sendAutoReply
      : mail.sendAutoReply;
  const subject =
    (typeof settings.subject === 'string' ? settings.subject.trim() : '') || 'Out of office';
  const format = settings.format === 'html' ? 'html' : 'text';
  const text = typeof settings.message === 'string' ? settings.message.trim() : '';
  const messageHtml =
    format === 'html' && typeof settings.messageHtml === 'string'
      ? settings.messageHtml.trim()
      : '';
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const record = item.id && records[item.id] ? records[item.id] : { from: item.from || {} };
    const decision = shouldAutoReply({ account, record, state });
    if (!decision.ok) {
      result.skipped += 1;
      continue;
    }
    try {
      await sendReply(account.id, {
        to: decision.sender,
        toName: record.from && record.from.name ? record.from.name : '',
        subject,
        text,
        ...(messageHtml ? { html: messageHtml } : {}),
        inReplyTo: typeof record._messageId === 'string' ? record._messageId : '',
      });
      state.sent[decision.sender] = new Date(now).toISOString();
      await saveState(account.id, state);
      result.sent += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(
        `Daymail could not send an out-of-office reply to ${decision.sender}:`,
        error && error.message,
      );
    }
  }
  return result;
}

module.exports = {
  STATE_FILE,
  localDateKey,
  isOutOfOfficeActive,
  shouldAutoReply,
  readState,
  resetState,
  processNewInbox,
};
