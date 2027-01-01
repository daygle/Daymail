'use strict';

const fs = require('node:fs');
const { writeFileAtomic } = require('./atomic-file.cjs');
const path = require('node:path');
const { app } = require('electron');

const SETTINGS_FILE = 'settings.json';
const DEFAULTS = Object.freeze({
  closeToTray: true,
  startWithWindows: false,
  emptyTrashOnExit: false,
  emptySpamOnExit: false,
  accentColor: 'blue',
  mailCheckInterval: 60,
  instantMail: true,
  mailListPreviewLines: 2,
  mailDownloadRange: '1m',
  maxAttachmentMb: 20,
  undoSendSeconds: 10,
  dateFormat: 'mdy-abbr',
  timeFormat: '12h',
  replyInNewWindow: false,
  showFolderCounts: false,
  starredEmails: false,
  contactCircles: true,
  spellCheck: true,
  spellCheckLanguage: 'system',
  hiddenMailButtons: [],
  hiddenComposeButtons: [],
});
const BOOLEAN_KEYS = [
  'closeToTray',
  'startWithWindows',
  'emptyTrashOnExit',
  'emptySpamOnExit',
  'instantMail',
  'replyInNewWindow',
  'showFolderCounts',
  'starredEmails',
  'contactCircles',
  'spellCheck',
];
const ACCENT_COLORS = ['ember', 'blue', 'teal', 'violet', 'rose'];
// Mail check intervals in seconds. Zero means manual checks only.
const MAIL_CHECK_INTERVALS = [0, 15, 30, 60, 300, 900, 1800, 3600];
// Lines of message text in the mail list. Zero hides the preview text.
const MAIL_LIST_PREVIEW_LINES = [0, 1, 2, 3];
// How far back Daymail downloads mail for each synced folder.
const MAIL_DOWNLOAD_RANGES = ['1m', '2m', '3m', '6m', 'all'];
// Size limit for all attachments of one message together, in MB.
const MAX_ATTACHMENT_MB = [5, 10, 20, 25, 50, 100];
// How long a message waits before it is sent. Zero means that it is sent at once.
const UNDO_SEND_SECONDS = [0, 5, 10, 20, 30];
// Date orders and styles, and 12-hour or 24-hour clock styles.
const DATE_FORMATS = [
  'mdy-abbr',
  'mdy-full',
  'mdy-slash',
  'mdy-nopad',
  'mdy-short',
  'dmy-abbr',
  'dmy-full',
  'dmy-slash',
  'dmy-nopad',
  'dmy-short',
  'ymd-dash',
  'ymd-slash',
];
const TIME_FORMATS = ['12h', '12h-pad', '24h', '24h-nopad'];
const MAIL_VIEW_BUTTONS = [
  'reply',
  'replyAll',
  'forward',
  'archive',
  'spam',
  'restore',
  'move',
  'read',
  'star',
  'download',
  'source',
  'delete',
];
const COMPOSE_BUTTONS = [
  'bold',
  'italic',
  'underline',
  'bulletList',
  'numberList',
  'link',
  'attach',
  'saveDraft',
];

function normalizeButtonIds(value, allowed) {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter((item) => typeof item === 'string' && allowed.includes(item)));
  return allowed.filter((id) => wanted.has(id));
}

function settingsPath() {
  return path.join(app.getPath('userData'), SETTINGS_FILE);
}

function normalize(raw) {
  const out = { ...DEFAULTS };
  if (raw && typeof raw === 'object') {
    for (const key of BOOLEAN_KEYS) {
      if (typeof raw[key] === 'boolean') out[key] = raw[key];
    }
    if (typeof raw.accentColor === 'string' && ACCENT_COLORS.includes(raw.accentColor)) {
      out.accentColor = raw.accentColor;
    }
    if (typeof raw.mailCheckInterval === 'number' && MAIL_CHECK_INTERVALS.includes(raw.mailCheckInterval)) {
      out.mailCheckInterval = raw.mailCheckInterval;
    }
    if (
      typeof raw.mailListPreviewLines === 'number' &&
      MAIL_LIST_PREVIEW_LINES.includes(raw.mailListPreviewLines)
    ) {
      out.mailListPreviewLines = raw.mailListPreviewLines;
    }
    if (typeof raw.mailDownloadRange === 'string' && MAIL_DOWNLOAD_RANGES.includes(raw.mailDownloadRange)) {
      out.mailDownloadRange = raw.mailDownloadRange;
    }
    if (MAX_ATTACHMENT_MB.includes(raw.maxAttachmentMb)) {
      out.maxAttachmentMb = raw.maxAttachmentMb;
    }
    if (UNDO_SEND_SECONDS.includes(raw.undoSendSeconds)) {
      out.undoSendSeconds = raw.undoSendSeconds;
    }
    if (typeof raw.dateFormat === 'string' && DATE_FORMATS.includes(raw.dateFormat)) {
      out.dateFormat = raw.dateFormat;
    }
    if (typeof raw.timeFormat === 'string' && TIME_FORMATS.includes(raw.timeFormat)) {
      out.timeFormat = raw.timeFormat;
    }
    // "system", or a code such as "en-AU". A code without a dictionary acts as "system".
    if (
      typeof raw.spellCheckLanguage === 'string' &&
      /^[a-z]{2,8}(-[a-z0-9]{1,8}){0,3}$/i.test(raw.spellCheckLanguage)
    ) {
      out.spellCheckLanguage = raw.spellCheckLanguage;
    }
  }
  out.hiddenMailButtons = normalizeButtonIds(raw && raw.hiddenMailButtons, MAIL_VIEW_BUTTONS);
  out.hiddenComposeButtons = normalizeButtonIds(raw && raw.hiddenComposeButtons, COMPOSE_BUTTONS);
  return out;
}

function readSettingsFile(filePath) {
  try {
    return normalize(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return null;
  }
}

function getSettings() {
  const saved = readSettingsFile(settingsPath());
  if (saved) return saved;
  let exists = true;
  try {
    fs.accessSync(settingsPath());
  } catch {
    exists = false;
  }
  if (exists) {
    const backup = readSettingsFile(`${settingsPath()}.bak`);
    if (backup) return backup;
  }
  return { ...DEFAULTS };
}

function updateSettings(input) {
  const next = normalize({
    ...getSettings(),
    ...(input && typeof input === 'object' ? input : {}),
  });
  try {
    writeFileAtomic(settingsPath(), JSON.stringify(next, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
      backup: true,
    });
  } catch (error) {
    console.warn('Daymail could not save its settings:', error.message);
    throw new Error('Daymail could not save the settings. Try again.');
  }
  return next;
}

module.exports = {
  getSettings,
  updateSettings,
  normalizeSettings: normalize,
  DATE_FORMATS,
  TIME_FORMATS,
};
