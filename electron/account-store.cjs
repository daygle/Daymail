'use strict';

const { app, safeStorage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic, writeFileAtomicAsync } = require('./atomic-file.cjs');
const {
  cleanFolderRoles,
  cleanSyncFolders,
  cleanSignature,
  cleanSignatureHtml,
  cleanSignatureFormat,
  cleanFavoriteFolders,
  cleanRules,
  cleanOutOfOffice,
} = require('./account-config.cjs');

const ACCOUNTS_FILE = 'accounts.json';
const LEGACY_ACCOUNT_FILE = 'account.json';
const CACHE_DIR = 'account-cache';
const STORE_VERSION = 3;
const CACHE_FILE_PATTERN = /^[A-Za-z0-9_-]+$/;
const CACHE_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;

function dataDir() {
  return app.getPath('userData');
}

function accountsPath() {
  return path.join(dataDir(), ACCOUNTS_FILE);
}

function legacyAccountPath() {
  return path.join(dataDir(), LEGACY_ACCOUNT_FILE);
}

function cacheRoot() {
  return path.join(dataDir(), CACHE_DIR);
}

function newAccountId() {
  return `acc-${crypto.randomUUID()}`;
}

function encryptSecret(plain) {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return {
        scheme: 'safeStorage',
        value: safeStorage.encryptString(plain).toString('base64'),
      };
    }
  } catch (error) {
    console.warn('Daymail could not use the system key store:', error.message);
  }
  // Last resort for systems without a key store. The file stays private to the user.
  return { scheme: 'base64', value: Buffer.from(plain, 'utf8').toString('base64') };
}

function decryptSecret(secret, label = 'password') {
  if (!secret || typeof secret.value !== 'string') return '';
  try {
    if (secret.scheme === 'safeStorage') {
      return safeStorage.decryptString(Buffer.from(secret.value, 'base64'));
    }
    return Buffer.from(secret.value, 'base64').toString('utf8');
  } catch (error) {
    throw new Error(
      `Daymail could not unlock the saved ${label}. Open Account settings and enter it again.`,
    );
  }
}

function endpointHasPassword(password) {
  if (typeof password === 'string') return Boolean(password);
  return Boolean(password && typeof password === 'object' && password.value);
}

function publicEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') return endpoint;
  const { password, hasPassword: _hasPassword, ...rest } = endpoint;
  return endpointHasPassword(password) ? { ...rest, hasPassword: true } : rest;
}

function decodeEndpoint(endpoint, label) {
  if (!endpoint || typeof endpoint !== 'object') return endpoint;
  const { password: secret, hasPassword: _hasPassword, ...rest } = endpoint;
  if (typeof secret === 'string') return { ...rest, ...(secret ? { password: secret } : {}) };
  if (secret && typeof secret === 'object' && typeof secret.value === 'string') {
    return secret.value ? { ...rest, password: decryptSecret(secret, label) } : rest;
  }
  return rest;
}

function encodeEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') return endpoint;
  const { password, hasPassword: _hasPassword, ...rest } = endpoint;
  const out = { ...rest };
  if (typeof password === 'string' && password) out.password = encryptSecret(password);
  return out;
}

function normalizeStoredEndpoint(endpoint, extra = {}) {
  const source = endpoint && typeof endpoint === 'object' ? endpoint : {};
  const out = { ...source, ...extra };
  delete out.hasPassword;
  if (typeof out.username === 'string') {
    const username = out.username.trim();
    if (username) out.username = username;
    else delete out.username;
  } else {
    delete out.username;
  }
  const secret = out.password;
  if (
    !secret ||
    typeof secret !== 'object' ||
    typeof secret.value !== 'string' ||
    !secret.value
  ) {
    delete out.password;
  }
  return out;
}

function publicAccount(full) {
  if (!full) return null;
  const { password: _password, oauth: _oauth, ...rest } = full;
  const auth = rest.auth === 'oauth' ? 'oauth' : 'password';
  const out = { ...rest, auth };
  if (auth !== 'oauth') delete out.provider;
  for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
    if (out[key]) out[key] = publicEndpoint(out[key]);
  }
  return out;
}

function decodeAccount(stored) {
  const { password: secret, oauth: storedOAuth, ...rest } = stored;
  const auth = rest.auth === 'oauth' ? 'oauth' : 'password';
  const full = {
    ...rest,
    auth,
    password: secret ? decryptSecret(secret, 'password') : '',
  };
  if (auth !== 'oauth') delete full.provider;
  full.imap = decodeEndpoint(rest.imap, 'IMAP password');
  full.smtp = decodeEndpoint(rest.smtp, 'SMTP password');
  full.caldav = decodeEndpoint(rest.caldav, 'CalDAV password');
  full.carddav = decodeEndpoint(rest.carddav, 'CardDAV password');
  if (storedOAuth && typeof storedOAuth === 'object') {
    full.oauth = { ...storedOAuth };
    if (storedOAuth.refreshToken) {
      full.oauth.refreshToken = decryptSecret(storedOAuth.refreshToken, 'sign-in token');
    } else {
      delete full.oauth.refreshToken;
    }
    if (storedOAuth.accessToken) {
      try {
        full.oauth.accessToken = decryptSecret(storedOAuth.accessToken, 'sign-in token');
      } catch {
        delete full.oauth.accessToken;
      }
    } else {
      delete full.oauth.accessToken;
    }
    delete full.oauth.idToken;
  }
  return full;
}

function encodeAccount(account) {
  const { password, oauth, id: _id, ...rest } = account;
  const stored = { ...rest, auth: rest.auth === 'oauth' ? 'oauth' : 'password' };
  if (stored.auth !== 'oauth') delete stored.provider;
  stored.imap = encodeEndpoint(rest.imap);
  stored.smtp = encodeEndpoint(rest.smtp);
  stored.caldav = encodeEndpoint(rest.caldav);
  stored.carddav = encodeEndpoint(rest.carddav);
  if (typeof password === 'string' && password) {
    stored.password = encryptSecret(password);
  }
  if (oauth && typeof oauth === 'object') {
    const storedOAuth = { ...oauth };
    delete storedOAuth.idToken;
    if (storedOAuth.refreshToken) storedOAuth.refreshToken = encryptSecret(storedOAuth.refreshToken);
    else delete storedOAuth.refreshToken;
    if (storedOAuth.accessToken) storedOAuth.accessToken = encryptSecret(storedOAuth.accessToken);
    else delete storedOAuth.accessToken;
    stored.oauth = storedOAuth;
  }
  return stored;
}

function emptyStore() {
  return { version: STORE_VERSION, activeId: null, accounts: [] };
}

function normalizeStoredAccount(account) {
  const stored = { ...account };
  const auth = stored.auth === 'oauth' ? 'oauth' : 'password';
  stored.auth = auth;
  if (auth !== 'oauth') delete stored.provider;
  if (typeof stored.id !== 'string' || !stored.id) stored.id = newAccountId();
  if (stored.folderRoles !== undefined) {
    const folderRoles = cleanFolderRoles(stored.folderRoles);
    if (Object.keys(folderRoles).length > 0) stored.folderRoles = folderRoles;
    else delete stored.folderRoles;
  }
  if (stored.syncFolders !== undefined) {
    const syncFolders = cleanSyncFolders(stored.syncFolders);
    if (syncFolders) stored.syncFolders = syncFolders;
    else delete stored.syncFolders;
  }
  if (stored.signature !== undefined) {
    const signature = cleanSignature(stored.signature);
    if (signature) stored.signature = signature;
    else delete stored.signature;
  }
  if (stored.signatureHtml !== undefined) {
    const signatureHtml = cleanSignatureHtml(stored.signatureHtml);
    if (signatureHtml) stored.signatureHtml = signatureHtml;
    else delete stored.signatureHtml;
  }
  if (stored.signatureFormat !== undefined) {
    const signatureFormat = cleanSignatureFormat(stored.signatureFormat);
    if (signatureFormat === 'html' && (stored.signature || stored.signatureHtml)) {
      stored.signatureFormat = 'html';
    } else {
      delete stored.signatureFormat;
    }
  }
  if (stored.favoriteFolders !== undefined) {
    const favoriteFolders = cleanFavoriteFolders(stored.favoriteFolders);
    if (favoriteFolders.length > 0) stored.favoriteFolders = favoriteFolders;
    else delete stored.favoriteFolders;
  }
  if (stored.rules !== undefined) {
    const rules = cleanRules(stored.rules);
    if (rules.length > 0) stored.rules = rules;
    else delete stored.rules;
  }
  if (stored.outOfOffice !== undefined) {
    const outOfOffice = cleanOutOfOffice(stored.outOfOffice);
    if (outOfOffice) stored.outOfOffice = outOfOffice;
    else delete stored.outOfOffice;
  }
  stored.imap = normalizeStoredEndpoint(stored.imap);
  stored.smtp = normalizeStoredEndpoint(stored.smtp);
  stored.caldav = normalizeStoredEndpoint(stored.caldav, {
    url: stored.caldav && typeof stored.caldav.url === 'string' ? stored.caldav.url : '',
  });
  stored.carddav = normalizeStoredEndpoint(stored.carddav, {
    url: stored.carddav && typeof stored.carddav.url === 'string' ? stored.carddav.url : '',
  });
  return stored;
}

function normalizeStore(parsed) {
  const accounts = Array.isArray(parsed.accounts)
    ? parsed.accounts
        .filter((item) => item && typeof item === 'object')
        .map(normalizeStoredAccount)
    : [];
  let activeId = typeof parsed.activeId === 'string' ? parsed.activeId : null;
  if (!accounts.some((item) => item.id === activeId)) {
    activeId = accounts.length > 0 ? accounts[0].id : null;
  }
  return { version: STORE_VERSION, activeId, accounts };
}

function writeStore(data) {
  writeFileAtomic(accountsPath(), JSON.stringify(data, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
    backup: true,
  });
}

/**
 * Move the old single-account file (account.json) and its cache files into the
 * multi-account format. Runs once, on the first read after an update.
 */
function migrateLegacyAccount() {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(legacyAccountPath(), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('Daymail could not read the old account file:', error.message);
    }
    return null;
  }
  if (!parsed || !parsed.account || typeof parsed.account !== 'object') return null;
  const stored = normalizeStoredAccount(parsed.account);
  const data = { version: STORE_VERSION, activeId: stored.id, accounts: [stored] };
  try {
    writeStore(data);
    const root = cacheRoot();
    const targetDir = path.join(root, stored.id);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const name of ['mail.json', 'calendar.json']) {
      const from = path.join(root, name);
      try {
        if (fs.existsSync(from)) fs.renameSync(from, path.join(targetDir, name));
      } catch (error) {
        console.warn('Daymail could not move an old cache file:', error.message);
      }
    }
    fs.rmSync(legacyAccountPath(), { force: true });
  } catch (error) {
    console.warn('Daymail could not move the account file:', error.message);
  }
  return data;
}

function parseStoredAccounts(raw) {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.accounts)) return normalizeStore(parsed);
  } catch {
    return null;
  }
  return null;
}

function readStore() {
  let raw = null;
  try {
    raw = fs.readFileSync(accountsPath(), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('Daymail could not read the accounts file:', error.message);
    }
  }
  const parsed = parseStoredAccounts(raw);
  if (parsed) return parsed;
  if (raw !== null) {
    console.warn('Daymail could not read the accounts file. Trying the backup.');
    try {
      const backup = parseStoredAccounts(fs.readFileSync(`${accountsPath()}.bak`, 'utf8'));
      if (backup) return backup;
    } catch {
      // No usable backup.
    }
  }
  return migrateLegacyAccount() || emptyStore();
}

function findStored(data, id) {
  if (id) return data.accounts.find((item) => item.id === id) || null;
  return data.accounts.find((item) => item.id === data.activeId) || null;
}

function listAccounts() {
  return readStore().accounts.map((stored) => publicAccount(stored));
}

function getActiveId() {
  return readStore().activeId;
}

function getPublicAccount(id) {
  const stored = findStored(readStore(), id);
  return stored ? publicAccount(stored) : null;
}

function getFullAccount(id) {
  const stored = findStored(readStore(), id);
  return stored ? decodeAccount(stored) : null;
}

function findPublicAccountByEmail(email) {
  const needle = String(email || '').trim().toLowerCase();
  if (!needle) return null;
  const stored = readStore().accounts.find(
    (item) => String(item.email || '').trim().toLowerCase() === needle,
  );
  return stored ? publicAccount(stored) : null;
}

function setActiveAccount(id) {
  if (typeof id !== 'string' || !id) throw new Error('Choose an account to switch to.');
  const data = readStore();
  const stored = findStored(data, id);
  if (!stored) throw new Error('That account is no longer connected.');
  if (data.activeId !== id) {
    data.activeId = id;
    try {
      writeStore(data);
    } catch (error) {
      console.warn('Daymail could not save the active account:', error.message);
      throw new Error('Daymail could not switch accounts. Try again.');
    }
  }
  return publicAccount(stored);
}

function addAccount(account) {
  const data = readStore();
  const id = newAccountId();
  const stored = { ...encodeAccount(account), id };
  data.accounts.push(stored);
  data.activeId = id;
  writeStore(data);
  clearCache(id);
  return publicAccount(stored);
}

function updateAccount(id, account) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === id);
  if (index < 0) throw new Error('That account is no longer connected.');
  const stored = { ...encodeAccount(account), id };
  data.accounts[index] = stored;
  if (!data.activeId || !data.accounts.some((item) => item.id === data.activeId)) {
    data.activeId = id;
  }
  writeStore(data);
  clearCache(id);
  return publicAccount(stored);
}

/**
 * Save the folder each standard mail role uses, without clearing the account
 * password, tokens, or current mail cache. The mail service resets its cache
 * when the next sync sees a different folder map.
 */
function updateFolderRoles(accountId, folderRoles) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const cleaned = cleanFolderRoles(folderRoles);
  if (Object.keys(cleaned).length > 0) next.folderRoles = cleaned;
  else delete next.folderRoles;
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the mail folder choice:', error.message);
    throw new Error('Daymail could not save the mail folder choice. Try again.');
  }
  return publicAccount(next);
}

/**
 * Save which folder ids stay in sync for an account. Null or an empty list
 * removes the limit so every folder syncs again.
 */
function updateSyncFolders(accountId, syncFolders) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const cleaned = cleanSyncFolders(syncFolders);
  if (cleaned) next.syncFolders = cleaned;
  else delete next.syncFolders;
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the sync folder choice:', error.message);
    throw new Error('Daymail could not save the sync folder choice. Try again.');
  }
  return publicAccount(next);
}

/**
 * Save the plain-text and HTML signatures for an account. Empty values are
 * removed. The HTML flag chooses which format Daymail adds to messages.
 */
function updateSignature(accountId, signature, extra = {}) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const cleaned = cleanSignature(signature);
  if (cleaned) next.signature = cleaned;
  else delete next.signature;
  if (extra && Object.prototype.hasOwnProperty.call(extra, 'signatureHtml')) {
    const cleanedHtml = cleanSignatureHtml(extra.signatureHtml);
    if (cleanedHtml) next.signatureHtml = cleanedHtml;
    else delete next.signatureHtml;
  }
  const format = cleanSignatureFormat(
    extra && extra.signatureFormat !== undefined
      ? extra.signatureFormat
      : next.signatureFormat,
  );
  if (format === 'html' && (next.signature || next.signatureHtml)) {
    next.signatureFormat = 'html';
  } else {
    delete next.signatureFormat;
  }
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the signature:', error.message);
    throw new Error('Daymail could not save the signature. Try again.');
  }
  return publicAccount(next);
}

/**
 * Save the folder ids shown in the favourites list at the top of the sidebar.
 */
function updateFavoriteFolders(accountId, favoriteFolders) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const cleaned = cleanFavoriteFolders(favoriteFolders);
  if (cleaned.length > 0) next.favoriteFolders = cleaned;
  else delete next.favoriteFolders;
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the favourite folders:', error.message);
    throw new Error('Daymail could not save the favourite folders. Try again.');
  }
  return publicAccount(next);
}

/**
 * Save the email rules for an account. An empty list removes all rules.
 */
function updateRules(accountId, rules) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const cleaned = cleanRules(rules);
  if (cleaned.length > 0) next.rules = cleaned;
  else delete next.rules;
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the email rules:', error.message);
    throw new Error('Daymail could not save the email rules. Try again.');
  }
  return publicAccount(next);
}

/**
 * Save the out-of-office auto-reply settings for one account. Empty disabled
 * settings remove the saved value.
 */
function updateOutOfOffice(accountId, outOfOffice) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const cleaned = cleanOutOfOffice(outOfOffice);
  if (cleaned) next.outOfOffice = cleaned;
  else delete next.outOfOffice;
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the out-of-office settings:', error.message);
    throw new Error('Daymail could not save the out-of-office settings. Try again.');
  }
  return publicAccount(next);
}

/**
 * Remove one account (the active one by default) and its cache. If other
 * accounts remain, the first one becomes active.
 */
function removeAccount(id) {
  const data = readStore();
  const target = findStored(data, id);
  if (!target) return;
  data.accounts = data.accounts.filter((item) => item.id !== target.id);
  if (data.activeId === target.id) {
    data.activeId = data.accounts.length > 0 ? data.accounts[0].id : null;
  }
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not update the accounts file:', error.message);
    throw new Error('Daymail could not remove the account. Try again.');
  }
  clearCache(target.id);
}

/**
 * Replace the stored OAuth tokens after a refresh, without clearing the cache.
 */
function updateOAuthTokens(accountId, tokens) {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) return;
  const account = data.accounts[index];
  if (account.auth !== 'oauth' || !account.oauth || typeof account.oauth !== 'object') return;
  const next = { ...account.oauth };
  if (tokens.accessToken) next.accessToken = encryptSecret(tokens.accessToken);
  if (tokens.refreshToken) next.refreshToken = encryptSecret(tokens.refreshToken);
  if (typeof tokens.expiresAt === 'number') next.expiresAt = tokens.expiresAt;
  data.accounts[index] = { ...account, oauth: next };
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not save the new sign-in token:', error.message);
  }
}

function cacheDirFor(accountId) {
  if (typeof accountId !== 'string' || !CACHE_FILE_PATTERN.test(accountId)) return null;
  return path.join(cacheRoot(), accountId);
}

function clearCache(accountId) {
  try {
    const dir = cacheDirFor(accountId);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.warn('Daymail could not clear its cache:', error.message);
  }
}

function readCache(accountId, name, fallback) {
  const dir = cacheDirFor(accountId);
  if (!dir) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeCache(accountId, name, value) {
  const dir = cacheDirFor(accountId);
  if (!dir) return;
  try {
    writeFileAtomic(path.join(dir, name), JSON.stringify(value), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    console.warn('Daymail could not save its cache:', error.message);
  }
}

function cacheRelativePath(name) {
  if (typeof name !== 'string' || !name) return null;
  const parts = name.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || !CACHE_NAME_PATTERN.test(part))) {
    return null;
  }
  return path.join(...parts);
}

async function readCacheAsync(accountId, name, fallback) {
  const dir = cacheDirFor(accountId);
  const relative = cacheRelativePath(name);
  if (!dir || !relative) return fallback;
  try {
    const parsed = JSON.parse(await fs.promises.readFile(path.join(dir, relative), 'utf8'));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

async function writeCacheAsync(accountId, name, value) {
  const dir = cacheDirFor(accountId);
  const relative = cacheRelativePath(name);
  if (!dir || !relative) return;
  try {
    await writeFileAtomicAsync(path.join(dir, relative), JSON.stringify(value), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    console.warn('Daymail could not save its cache:', error.message);
  }
}

async function readCacheFile(accountId, name, fallback) {
  const dir = cacheDirFor(accountId);
  const relative = cacheRelativePath(name);
  if (!dir || !relative) return fallback;
  try {
    return await fs.promises.readFile(path.join(dir, relative), 'utf8');
  } catch {
    return fallback;
  }
}

async function writeCacheFile(accountId, name, data) {
  const dir = cacheDirFor(accountId);
  const relative = cacheRelativePath(name);
  if (!dir || !relative) return;
  try {
    await writeFileAtomicAsync(path.join(dir, relative), data, {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    console.warn('Daymail could not save its cache:', error.message);
  }
}

async function pruneCacheFiles(accountId, directory, keepNames) {
  const dir = cacheDirFor(accountId);
  const relative = cacheRelativePath(directory);
  if (!dir || !relative) return;
  const keep = new Set(Array.isArray(keepNames) ? keepNames : []);
  try {
    const entries = await fs.promises.readdir(path.join(dir, relative));
    await Promise.all(
      entries
        .filter((name) => name.endsWith('.html') && !keep.has(name))
        .map((name) => fs.promises.unlink(path.join(dir, relative, name)).catch(() => undefined)),
    );
  } catch {
    // The directory does not exist until the first message body is saved.
  }
}

async function getCacheMtimeAsync(accountId, name) {
  const dir = cacheDirFor(accountId);
  const relative = cacheRelativePath(name);
  if (!dir || !relative) return '';
  try {
    const stat = await fs.promises.stat(path.join(dir, relative));
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  } catch {
    return '';
  }
}

function remapFolderPath(path, oldPath, newPath, delimiter) {
  if (typeof path !== 'string' || !path) return path;
  const lower = path.toLowerCase();
  const oldLower = String(oldPath || '').toLowerCase();
  if (!oldLower) return path;
  if (lower === oldLower) return newPath;
  if (lower.startsWith(`${oldLower}${String(delimiter || '/').toLowerCase()}`)) {
    return `${newPath}${path.slice(oldPath.length)}`;
  }
  return path;
}

function remapFolderId(id, oldPath, newPath, delimiter) {
  if (typeof id !== 'string' || !id.startsWith('box:')) return id;
  const path = id.slice(4);
  const mapped = remapFolderPath(path, oldPath, newPath, delimiter);
  return mapped === path ? id : `box:${mapped}`;
}

/**
 * Update saved favourite folders, sync folders, rules, and folder role paths
 * after a custom folder is renamed or moved on the mail server.
 */
function updateFolderReferences(accountId, oldPath, newPath, delimiter = '/') {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  if (Array.isArray(next.favoriteFolders)) {
    const mapped = [];
    for (const id of next.favoriteFolders) {
      const value = remapFolderId(id, oldPath, newPath, delimiter);
      if (!mapped.includes(value)) mapped.push(value);
    }
    const cleaned = cleanFavoriteFolders(mapped);
    if (cleaned.length > 0) next.favoriteFolders = cleaned;
    else delete next.favoriteFolders;
  }
  if (Array.isArray(next.syncFolders)) {
    const mapped = [];
    for (const id of next.syncFolders) {
      const value = remapFolderId(id, oldPath, newPath, delimiter);
      if (!mapped.includes(value)) mapped.push(value);
    }
    const cleaned = cleanSyncFolders(mapped);
    if (cleaned) next.syncFolders = cleaned;
    else delete next.syncFolders;
  }
  if (Array.isArray(next.rules)) {
    const mapped = next.rules.map((rule) => ({
      ...rule,
      target: remapFolderId(rule.target, oldPath, newPath, delimiter),
    }));
    const cleaned = cleanRules(mapped);
    if (cleaned.length > 0) next.rules = cleaned;
    else delete next.rules;
  }
  if (next.folderRoles && typeof next.folderRoles === 'object') {
    const mapped = {};
    for (const [role, value] of Object.entries(next.folderRoles)) {
      mapped[role] = remapFolderPath(value, oldPath, newPath, delimiter);
    }
    const cleaned = cleanFolderRoles(mapped);
    if (Object.keys(cleaned).length > 0) next.folderRoles = cleaned;
    else delete next.folderRoles;
  }
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not update the saved folder links:', error.message);
    throw new Error('Daymail could not update the saved folder links. Try again.');
  }
  return publicAccount(next);
}

function folderReferenceIsWithin(id, folderPath, delimiter) {
  if (typeof id !== 'string' || !id.startsWith('box:')) return false;
  const lower = id.slice(4).toLowerCase();
  const target = String(folderPath || '').toLowerCase();
  if (!target) return false;
  return lower === target || lower.startsWith(`${target}${String(delimiter || '/').toLowerCase()}`);
}

/**
 * Remove saved favourite folders, sync folders, rules, and folder role paths
 * that point at a custom folder after the folder is deleted.
 */
function removeFolderReferences(accountId, folderPath, delimiter = '/') {
  const data = readStore();
  const index = data.accounts.findIndex((item) => item.id === accountId);
  if (index < 0) throw new Error('That account is no longer connected.');
  const next = { ...data.accounts[index] };
  const isRemoved = (id) => folderReferenceIsWithin(id, folderPath, delimiter);
  if (Array.isArray(next.favoriteFolders)) {
    const cleaned = cleanFavoriteFolders(next.favoriteFolders.filter((id) => !isRemoved(id)));
    if (cleaned.length > 0) next.favoriteFolders = cleaned;
    else delete next.favoriteFolders;
  }
  if (Array.isArray(next.syncFolders)) {
    const cleaned = cleanSyncFolders(next.syncFolders.filter((id) => !isRemoved(id)));
    if (cleaned) next.syncFolders = cleaned;
    else delete next.syncFolders;
  }
  if (Array.isArray(next.rules)) {
    const cleaned = cleanRules(next.rules.filter((rule) => !isRemoved(rule && rule.target)));
    if (cleaned.length > 0) next.rules = cleaned;
    else delete next.rules;
  }
  if (next.folderRoles && typeof next.folderRoles === 'object') {
    const remaining = {};
    for (const [role, value] of Object.entries(next.folderRoles)) {
      if (isRemoved(`box:${value}`)) continue;
      remaining[role] = value;
    }
    const cleaned = cleanFolderRoles(remaining);
    if (Object.keys(cleaned).length > 0) next.folderRoles = cleaned;
    else delete next.folderRoles;
  }
  data.accounts[index] = next;
  try {
    writeStore(data);
  } catch (error) {
    console.warn('Daymail could not update the saved folder links:', error.message);
    throw new Error('Daymail could not update the saved folder links. Try again.');
  }
  return publicAccount(next);
}

module.exports = {
  listAccounts,
  getActiveId,
  getPublicAccount,
  getFullAccount,
  findPublicAccountByEmail,
  setActiveAccount,
  addAccount,
  updateAccount,
  updateFolderRoles,
  updateSyncFolders,
  updateFolderReferences,
  removeFolderReferences,
  updateSignature,
  updateFavoriteFolders,
  updateRules,
  updateOutOfOffice,
  removeAccount,
  updateOAuthTokens,
  encryptSecret,
  decryptSecret,
  readCache,
  writeCache,
  readCacheAsync,
  writeCacheAsync,
  readCacheFile,
  writeCacheFile,
  pruneCacheFiles,
  getCacheMtimeAsync,
};
