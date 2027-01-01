'use strict';

const crypto = require('node:crypto');

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const FOLDER_ROLE_KEYS = ['inbox', 'sent', 'drafts', 'archive', 'spam', 'trash'];
const MAX_SIGNATURE_LENGTH = 2000;
const MAX_SIGNATURE_HTML_LENGTH = 10000;
const RULE_FIELDS = ['from', 'subject', 'to'];
const MAX_RULES = 50;
const MAX_RULE_TEXT = 200;
const MAX_OOO_SUBJECT = 200;
const MAX_OOO_MESSAGE = 4000;
const MAX_OOO_HTML = 10000;

function cleanSignature(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').trim().slice(0, MAX_SIGNATURE_LENGTH);
}

function cleanLimitedHtml(value, maxLength) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<(script|style|iframe|object|embed|form|link|meta|base)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|form|link|meta|base)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2')
    .trim()
    .slice(0, maxLength);
}

function cleanSignatureHtml(value) {
  if (typeof value !== 'string') return '';
  return cleanLimitedHtml(value, MAX_SIGNATURE_HTML_LENGTH);
}

function cleanSignatureFormat(value) {
  return value === 'html' ? 'html' : 'text';
}

/**
 * Return the folder ids chosen as favourites, without duplicates. Starred is a
 * message view, not a real folder, so it cannot be a favourite.
 */
function cleanFavoriteFolders(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || id === 'starred' || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

function cleanFolderRoles(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const role of FOLDER_ROLE_KEYS) {
    const folderPath = typeof value[role] === 'string' ? value[role].trim() : '';
    if (folderPath) out[role] = folderPath;
  }
  return out;
}

/**
 * Return the selected folder ids for local sync, or null when every folder
 * should sync. Inbox is always included.
 */
function cleanSyncFolders(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || id === 'starred') continue;
    if (!out.includes(id)) out.push(id);
  }
  if (!out.includes('inbox')) out.unshift('inbox');
  return out;
}

/**
 * Return clean email rules. A rule checks one message field for text and moves
 * a new Inbox message to another folder.
 */
function cleanRules(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (out.length >= MAX_RULES) break;
    if (!item || typeof item !== 'object') continue;
    const field = RULE_FIELDS.includes(item.field) ? item.field : '';
    const contains =
      typeof item.contains === 'string' ? item.contains.trim().slice(0, MAX_RULE_TEXT) : '';
    const target = typeof item.target === 'string' ? item.target.trim().slice(0, 300) : '';
    if (!field || !contains || !target || target === 'starred' || target === 'inbox') continue;
    let id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 80)
        : `rule-${crypto.randomUUID()}`;
    while (seen.has(id)) id = `rule-${crypto.randomUUID()}`;
    seen.add(id);
    out.push({ id, field, contains, target });
  }
  return out;
}

function isValidDateKey(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/**
 * Clean the out-of-office auto-reply settings for one account. With strict
 * mode, bad dates, a reversed date range, or an enabled empty message throw a
 * short message for the settings form.
 */
function escapeHtmlText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function plainTextToHtml(value) {
  const clean = String(value || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return '';
  return clean
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtmlText(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function htmlToPlainText(value) {
  return String(value || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanOutOfOffice(value, options = {}) {
  const strict = Boolean(options && options.strict);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const enabled = Boolean(value.enabled);
  const format = value.format === 'html' ? 'html' : 'text';
  const subject =
    typeof value.subject === 'string'
      ? value.subject
          .replace(/[\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_OOO_SUBJECT)
      : '';
  let message =
    typeof value.message === 'string'
      ? value.message.replace(/\r\n?/g, '\n').trim().slice(0, MAX_OOO_MESSAGE)
      : '';
  let messageHtml =
    typeof value.messageHtml === 'string'
      ? cleanLimitedHtml(value.messageHtml, MAX_OOO_HTML)
      : '';
  if (format === 'html') {
    if (!messageHtml && message) messageHtml = plainTextToHtml(message);
    message = messageHtml ? htmlToPlainText(messageHtml).slice(0, MAX_OOO_MESSAGE) : '';
    if (!message) messageHtml = '';
  } else {
    messageHtml = '';
  }
  const rawStart = typeof value.startDate === 'string' ? value.startDate.trim() : '';
  const rawEnd = typeof value.endDate === 'string' ? value.endDate.trim() : '';
  if (strict) {
    if (rawStart && !isValidDateKey(rawStart)) {
      throw new Error('Enter a valid out-of-office start date.');
    }
    if (rawEnd && !isValidDateKey(rawEnd)) {
      throw new Error('Enter a valid out-of-office end date.');
    }
    if (rawStart && rawEnd && rawEnd < rawStart) {
      throw new Error('The out-of-office end date must be on or after the start date.');
    }
    if (enabled && !message) {
      throw new Error('Write a message for the out-of-office reply.');
    }
  }
  const startDate = isValidDateKey(rawStart) ? rawStart : '';
  const endDate = isValidDateKey(rawEnd) && (!startDate || rawEnd >= startDate) ? rawEnd : '';
  const cleaned = { enabled, subject, message, startDate, endDate };
  if (format === 'html' && messageHtml) {
    cleaned.format = 'html';
    cleaned.messageHtml = messageHtml;
  }
  if (!enabled && !subject && !message && !startDate && !endDate) return null;
  return cleaned;
}

function cleanHost(value) {
  return String(value || '')
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim();
}

function cleanPort(value, fallback) {
  const port = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(port) ? port : fallback;
}

function cleanCredentialUsername(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanCredentialPassword(value) {
  return typeof value === 'string' ? value : '';
}

function endpointCredentials(rawEndpoint, existingEndpoint) {
  const raw = rawEndpoint && typeof rawEndpoint === 'object' ? rawEndpoint : {};
  const existing = existingEndpoint && typeof existingEndpoint === 'object' ? existingEndpoint : {};
  const username =
    rawEndpoint && Object.prototype.hasOwnProperty.call(raw, 'username')
      ? cleanCredentialUsername(raw.username)
      : cleanCredentialUsername(existing.username);
  const password =
    rawEndpoint && Object.prototype.hasOwnProperty.call(raw, 'password')
      ? cleanCredentialPassword(raw.password)
      : cleanCredentialPassword(existing.password);
  return {
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  };
}

/**
 * Return the sign-in details for one server. An empty server username uses the
 * account email address. An empty server password uses the account password.
 */
function resolveServerCredentials(account, service) {
  const source = account && typeof account === 'object' ? account : {};
  const endpoint =
    source[service] && typeof source[service] === 'object' ? source[service] : {};
  const username = cleanCredentialUsername(endpoint.username) || String(source.email || '');
  const password = cleanCredentialPassword(endpoint.password) || String(source.password || '');
  return { username, password };
}

function cleanEndpoint(endpoint, defaultPort, existingEndpoint) {
  const raw = endpoint && typeof endpoint === 'object' ? endpoint : {};
  return {
    host: cleanHost(raw.host),
    port: cleanPort(raw.port, defaultPort),
    secure: Boolean(raw.secure),
    ...endpointCredentials(raw, existingEndpoint),
  };
}

function cleanDavUrl(value, label) {
  const text = String(value || '').trim();
  if (!text) return '';
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Enter a valid ${label} address that starts with http:// or https://.`);
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.toString();
}

function cleanCaldavUrl(value) {
  return cleanDavUrl(value, 'CalDAV');
}

function cleanCarddavUrl(value) {
  return cleanDavUrl(value, 'CardDAV');
}

/**
 * Merge form values with the stored password when the password field is left empty.
 * Throws a short, user-facing message when a field is missing.
 */
function resolveAccountConfig(input, existingFull) {
  const raw = input && typeof input === 'object' ? input : {};
  const existing = existingFull && typeof existingFull === 'object' ? existingFull : null;

  const email = String(raw.email || '').trim();
  if (!email) throw new Error('Enter an email address.');
  if (!EMAIL_PATTERN.test(email)) throw new Error('Enter a valid email address.');

  const imap = cleanEndpoint(raw.imap, 993, existing && existing.imap);
  if (!imap.host) throw new Error('Enter the IMAP server address.');
  if (imap.port < 1 || imap.port > 65535) throw new Error('The IMAP port must be between 1 and 65535.');

  const smtp = cleanEndpoint(raw.smtp, 465, existing && existing.smtp);
  if (!smtp.host) throw new Error('Enter the SMTP server address.');
  if (smtp.port < 1 || smtp.port > 65535) throw new Error('The SMTP port must be between 1 and 65535.');

  let caldavUrl = existing && existing.caldav && typeof existing.caldav.url === 'string'
    ? existing.caldav.url
    : '';
  if (raw.caldav !== undefined) {
    try {
      caldavUrl = cleanCaldavUrl(raw.caldav && raw.caldav.url);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new Error('Enter a valid CalDAV address that starts with http:// or https://.');
      }
      throw error;
    }
  }
  const caldavCredentials = endpointCredentials(raw.caldav, existing && existing.caldav);

  let carddavUrl = existing && existing.carddav && typeof existing.carddav.url === 'string'
    ? existing.carddav.url
    : '';
  if (raw.carddav !== undefined) {
    try {
      carddavUrl = cleanCarddavUrl(raw.carddav && raw.carddav.url);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new Error('Enter a valid CardDAV address that starts with http:// or https://.');
      }
      throw error;
    }
  }
  const carddavCredentials = endpointCredentials(raw.carddav, existing && existing.carddav);

  const typedPassword = typeof raw.password === 'string' ? raw.password : '';
  const password = typedPassword || (existing && existing.auth !== 'oauth' && existing.password) || '';
  if (!password) throw new Error('Enter the password for this account.');

  const folderRoles = cleanFolderRoles(
    raw.folderRoles !== undefined ? raw.folderRoles : existing && existing.folderRoles,
  );
  const syncFolders =
    raw.syncFolders !== undefined
      ? cleanSyncFolders(raw.syncFolders)
      : existing && Array.isArray(existing.syncFolders)
        ? cleanSyncFolders(existing.syncFolders)
        : null;
  const signature =
    raw.signature !== undefined
      ? cleanSignature(raw.signature)
      : existing && typeof existing.signature === 'string'
        ? cleanSignature(existing.signature)
        : '';
  const signatureHtml =
    raw.signatureHtml !== undefined
      ? cleanSignatureHtml(raw.signatureHtml)
      : existing && typeof existing.signatureHtml === 'string'
        ? cleanSignatureHtml(existing.signatureHtml)
        : '';
  const signatureFormat = cleanSignatureFormat(
    raw.signatureFormat !== undefined
      ? raw.signatureFormat
      : existing && existing.signatureFormat,
  );
  const favoriteFolders =
    raw.favoriteFolders !== undefined
      ? cleanFavoriteFolders(raw.favoriteFolders)
      : existing && Array.isArray(existing.favoriteFolders)
        ? cleanFavoriteFolders(existing.favoriteFolders)
        : [];
  const rules =
    raw.rules !== undefined
      ? cleanRules(raw.rules)
      : existing && Array.isArray(existing.rules)
        ? cleanRules(existing.rules)
        : [];
  const outOfOffice =
    raw.outOfOffice !== undefined
      ? cleanOutOfOffice(raw.outOfOffice)
      : existing && existing.outOfOffice
        ? cleanOutOfOffice(existing.outOfOffice)
        : null;

  return {
    name: String(raw.name || '').trim() || email.split('@')[0],
    email,
    password,
    auth: 'password',
    imap,
    smtp,
    caldav: { url: caldavUrl, ...caldavCredentials },
    carddav: { url: carddavUrl, ...carddavCredentials },
    allowSelfSigned: Boolean(raw.allowSelfSigned),
    ...(Object.keys(folderRoles).length > 0 ? { folderRoles } : {}),
    ...(syncFolders ? { syncFolders } : {}),
    ...(signature ? { signature } : {}),
    ...(signatureHtml ? { signatureHtml } : {}),
    ...(signatureFormat === 'html' && (signature || signatureHtml)
      ? { signatureFormat }
      : {}),
    ...(favoriteFolders.length > 0 ? { favoriteFolders } : {}),
    ...(rules.length > 0 ? { rules } : {}),
    ...(outOfOffice ? { outOfOffice } : {}),
  };
}

module.exports = {
  resolveAccountConfig,
  resolveServerCredentials,
  cleanCaldavUrl,
  cleanCarddavUrl,
  cleanFolderRoles,
  cleanSyncFolders,
  cleanSignature,
  cleanSignatureHtml,
  cleanSignatureFormat,
  cleanFavoriteFolders,
  cleanRules,
  cleanOutOfOffice,
  FOLDER_ROLE_KEYS,
  MAX_SIGNATURE_LENGTH,
  MAX_SIGNATURE_HTML_LENGTH,
  RULE_FIELDS,
  MAX_RULES,
  MAX_RULE_TEXT,
};
