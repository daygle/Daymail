'use strict';

const crypto = require('node:crypto');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');
const store = require('./account-store.cjs');
const oauth = require('./oauth-service.cjs');
const settingsStore = require('./settings-store.cjs');
const { cleanFolderRoles, resolveServerCredentials } = require('./account-config.cjs');
const { createAccountQueue } = require('./account-queue.cjs');

const ROLE_IDS = ['sent', 'drafts', 'archive', 'spam', 'trash'];
const ROLE_LABELS = {
  inbox: 'Inbox',
  starred: 'Starred',
  sent: 'Sent',
  drafts: 'Drafts',
  archive: 'Archive',
  spam: 'Spam',
  trash: 'Trash',
};
const SPECIAL_USE = {
  sent: '\\sent',
  drafts: '\\drafts',
  archive: '\\archive',
  spam: '\\junk',
  trash: '\\trash',
};
const NAME_FALLBACKS = {
  sent: ['sent', 'sent items', 'sent messages', 'sent mail'],
  drafts: ['drafts', 'draft'],
  archive: ['archive', 'archives', 'all mail'],
  spam: ['junk', 'junk e-mail', 'junk email', 'spam', 'bulk mail'],
  trash: ['trash', 'deleted', 'deleted items', 'deleted messages', 'bin'],
};
const CREATABLE_FOLDERS = { archive: 'Archive', sent: 'Sent', drafts: 'Drafts' };
const DOWNLOAD_RANGE_MONTHS = { '1m': 1, '2m': 2, '3m': 3, '6m': 6 };
const RANGE_FETCH_BATCH = 200;
const OLDER_PAGE_SIZE = 30;
const SEARCH_FETCH_LIMIT = 60;
const SEARCH_PER_FOLDER = 60;

const MAX_ATTACHMENT_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = Math.floor(2.5 * 1024 * 1024);
const MAX_ATTACHMENTS = 50;
const MAX_INLINE_IMAGE_BYTES = 512 * 1024;
const MAX_INLINE_IMAGE_TOTAL_BYTES = 2 * 1024 * 1024;

const exclusive = createAccountQueue();

function payloadWithAccountId(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const accountId =
    typeof source.accountId === 'string' && source.accountId ? source.accountId : store.getActiveId();
  return accountId ? { ...source, accountId } : source;
}

function queueMailTask(task, payload) {
  // Capture the selected account when the request arrives, not when the queue runs.
  const nextPayload = payloadWithAccountId(payload);
  return exclusive(nextPayload && nextPayload.accountId, () => task(nextPayload));
}

function newId() {
  return `m-${crypto.randomUUID()}`;
}

function getDownloadRange() {
  const value = settingsStore.getSettings().mailDownloadRange;
  return value === 'all' || Object.prototype.hasOwnProperty.call(DOWNLOAD_RANGE_MONTHS, value)
    ? value
    : '1m';
}

function cutoffForDownloadRange(range, now = Date.now()) {
  const months = DOWNLOAD_RANGE_MONTHS[range];
  if (!months) return null;
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() - months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date;
}

async function searchRangeUids(client, range, cutoff, exists) {
  if (exists <= 0) return [];
  const query = range === 'all' ? { all: true } : { since: cutoff };
  const found = await client.search(query, { uid: true });
  return Array.isArray(found)
    ? found.filter((uid) => typeof uid === 'number').sort((a, b) => a - b)
    : [];
}

async function fetchMetasByUids(client, uids) {
  const metas = [];
  for (let index = 0; index < uids.length; index += RANGE_FETCH_BATCH) {
    const chunk = uids.slice(index, index + RANGE_FETCH_BATCH);
    for await (const message of client.fetch(
      chunk.join(','),
      { uid: true, flags: true, internalDate: true, size: true },
      { uid: true },
    )) {
      metas.push(message);
    }
  }
  return metas;
}

function requireAccount(accountId) {
  const specific = typeof accountId === 'string' && accountId;
  const account = specific ? store.getFullAccount(accountId) : store.getFullAccount();
  if (!account) {
    throw new Error(
      specific ? 'That account is no longer connected.' : 'Connect an email account first.',
    );
  }
  return account;
}

const EMAIL_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const searchBodyTextCache = new Map();

async function loadMailCache(accountId) {
  const cache = await store.readCacheAsync(accountId, 'mail.json', null);
  if (!cache || typeof cache !== 'object') return { emails: {}, folderMap: null, folderState: {} };
  if (!cache.emails || typeof cache.emails !== 'object') cache.emails = {};
  if (!cache.folderMap || typeof cache.folderMap !== 'object') cache.folderMap = null;
  if (!cache.folderState || typeof cache.folderState !== 'object') cache.folderState = {};
  return cache;
}

function bodyCacheName(emailId) {
  return EMAIL_ID_PATTERN.test(emailId) ? `bodies/${emailId}.html` : '';
}

async function readEmailBody(accountId, emailId) {
  const name = bodyCacheName(emailId);
  if (!name) return '';
  const stored = await store.readCacheFile(accountId, name, null);
  if (typeof stored === 'string') return stored;
  return '';
}

async function saveMailCache(accountId, cache) {
  // Message HTML lives in one small file per message. The index file stays small
  // so list updates and cache reads do not carry full message bodies.
  const bodyWrites = [];
  const bodyNames = [];
  for (const [id, record] of Object.entries(cache.emails || {})) {
    if (!record || typeof record !== 'object') continue;
    const name = bodyCacheName(id);
    if (name) bodyNames.push(name.slice('bodies/'.length));
    if (typeof record.body === 'string' && record.body) {
      if (!name) continue;
      bodyWrites.push(store.writeCacheFile(accountId, name, record.body));
      searchBodyTextCache.delete(`${accountId}\u0000${id}`);
    }
    delete record.body;
  }
  if (bodyWrites.length > 0) await Promise.all(bodyWrites);
  await store.pruneCacheFiles(accountId, 'bodies', bodyNames);
  await store.writeCacheAsync(accountId, 'mail.json', cache);
}

// ---------------------------------------------------------------------------
// Folder mapping
// ---------------------------------------------------------------------------

function folderPathParent(item, pathsById) {
  const delimiter = item.delimiter || '/';
  let parentPath = typeof item.parentPath === 'string' ? item.parentPath : '';
  if (!parentPath && Array.isArray(item.parent) && item.parent.length > 0) {
    const parts = String(item.path || '').split(delimiter);
    parts.pop();
    parentPath = parts.join(delimiter);
  }
  while (parentPath) {
    const parentId = pathsById.get(parentPath) || pathsById.get(parentPath.toLowerCase());
    if (parentId) return parentId;
    const index = parentPath.lastIndexOf(delimiter);
    if (index <= 0) break;
    parentPath = parentPath.slice(0, index);
  }
  return undefined;
}

function friendlyFolderPath(path, delimiter = '/') {
  const raw = String(path || '');
  if (raw.toUpperCase() === 'INBOX') return ROLE_LABELS.inbox;
  const parts = raw
    .split(delimiter || '/')
    .filter(Boolean)
    .map((part) => (part.toUpperCase() === 'INBOX' ? ROLE_LABELS.inbox : part));
  return parts.join(' / ') || raw;
}

function folderChoicesFromMap(map) {
  if (!map) return [];
  if (Array.isArray(map.choices) && map.choices.length > 0) {
    return map.choices.filter((choice) => choice && choice.path && choice.label);
  }
  const seen = new Set();
  const out = [];
  const add = (path) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    out.push({ path, label: friendlyFolderPath(path) });
  };
  for (const role of ['inbox', ...ROLE_IDS]) {
    if (map[role]) add(map[role]);
  }
  for (const custom of map.custom || []) add(custom.path);
  return out.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}

function buildFolderMap(list, folderRoles) {
  const usable = (list || []).filter(
    (item) =>
      item &&
      !item.flags?.has('\\Noselect') &&
      !item.flags?.has('\\NonExistent') &&
      item.path,
  );
  const byPath = new Map(usable.map((item) => [item.path, item]));
  const delimiter =
    (usable.find((item) => typeof item.delimiter === 'string' && item.delimiter) || {})
      .delimiter || '/';
  const overrides = cleanFolderRoles(folderRoles);
  const map = {
    delimiter,
    custom: [],
    overrides,
    choices: usable
      .map((item) => ({
        path: item.path,
        label: friendlyFolderPath(item.path, item.delimiter || '/'),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
  };
  const claimed = new Set();
  const inbox = usable.find((item) => item.path.toUpperCase() === 'INBOX');
  const inboxOverride = overrides.inbox && byPath.has(overrides.inbox) ? overrides.inbox : '';
  if (inboxOverride) {
    map.inbox = inboxOverride;
    claimed.add(map.inbox);
  } else {
    map.inbox = inbox ? inbox.path : 'INBOX';
    if (inbox) claimed.add(map.inbox);
  }

  for (const role of ROLE_IDS) {
    const chosen = overrides[role];
    if (chosen && byPath.has(chosen) && !claimed.has(chosen)) {
      map[role] = chosen;
      claimed.add(chosen);
    }
  }

  for (const role of ROLE_IDS) {
    if (map[role]) continue;
    const bySpecialUse = usable.find((item) => {
      if (claimed.has(item.path)) return false;
      const special = (item.specialUse || '').toLowerCase();
      if (special === SPECIAL_USE[role]) return true;
      if (role === 'archive' && special === '\\all') return true;
      return false;
    });
    const byName = usable.find((item) => {
      if (claimed.has(item.path) || item.specialUse) return false;
      return NAME_FALLBACKS[role].includes(String(item.name || '').toLowerCase());
    });
    const match = bySpecialUse || byName;
    if (match) {
      map[role] = match.path;
      claimed.add(match.path);
    }
  }

  const pathsById = new Map();
  pathsById.set(map.inbox, 'inbox');
  if (map.inbox) pathsById.set(map.inbox.toLowerCase(), 'inbox');
  for (const role of ROLE_IDS) {
    if (map[role]) pathsById.set(map[role], role);
  }

  const customItems = [];
  for (const item of usable) {
    if (claimed.has(item.path)) continue;
    if (item.path.toUpperCase() === 'INBOX') continue;
    if (item.specialUse) continue;
    const delimiter = item.delimiter || '/';
    const name =
      item.name || String(item.path).split(delimiter).filter(Boolean).pop() || item.path;
    const id = `box:${item.path}`;
    customItems.push({ item, id, name });
    pathsById.set(item.path, id);
  }

  for (const { item, id, name } of customItems) {
    const parent = folderPathParent(item, pathsById);
    const parentParts =
      Array.isArray(item.parent) && item.parent.length > 0
        ? item.parent.map((part) =>
            String(part).toUpperCase() === 'INBOX' ? ROLE_LABELS.inbox : part,
          )
        : [];
    const label = parentParts.length > 0 ? `${parentParts.join(' / ')} / ${name}` : name;
    map.custom.push({
      id,
      path: item.path,
      label,
      name,
      ...(parent ? { parent } : {}),
    });
  }
  return map;
}

function allFoldersFromMap(map) {
  const folders = [
    { id: 'inbox', label: ROLE_LABELS.inbox },
    { id: 'starred', label: ROLE_LABELS.starred },
  ];
  for (const role of ROLE_IDS) {
    if (map && map[role]) folders.push({ id: role, label: ROLE_LABELS[role] });
  }
  for (const custom of (map && map.custom) || []) {
    folders.push({
      id: custom.id,
      label: custom.label,
      ...(custom.name ? { name: custom.name } : {}),
      ...(custom.parent ? { parent: custom.parent } : {}),
    });
  }
  return folders;
}

function folderServerTotal(cache, folderId) {
  const state =
    cache && cache.folderState && typeof cache.folderState === 'object'
      ? cache.folderState[folderId]
      : null;
  if (
    state &&
    typeof state.serverTotal === 'number' &&
    Number.isFinite(state.serverTotal) &&
    state.serverTotal >= 0
  ) {
    return Math.floor(state.serverTotal);
  }
  return null;
}

function setFolderServerTotal(cache, folderId, total) {
  if (!cache || typeof folderId !== 'string' || !folderId) return;
  if (!cache.folderState || typeof cache.folderState !== 'object') cache.folderState = {};
  const value = Math.max(0, Math.floor(Number(total) || 0));
  cache.folderState[folderId] = {
    ...(cache.folderState[folderId] || {}),
    serverTotal: value,
  };
}

function adjustFolderServerTotal(cache, folderId, delta) {
  const current = folderServerTotal(cache, folderId);
  if (current == null) return;
  setFolderServerTotal(cache, folderId, current + delta);
}

function foldersFromMap(map, cache) {
  const all = allFoldersFromMap(map);
  if (cache) {
    for (let index = 0; index < all.length; index += 1) {
      const folder = all[index];
      if (!folder || folder.id === 'starred') continue;
      const total = folderServerTotal(cache, folder.id);
      if (total != null) all[index] = { ...folder, total };
    }
  }
  if (!map || !Array.isArray(map.syncFolders)) return all;
  const available = new Set(
    all.filter((folder) => folder.id !== 'starred').map((folder) => folder.id),
  );
  const selected = new Set(
    map.syncFolders.filter((id) => typeof id === 'string' && available.has(id)),
  );
  selected.add('inbox');
  const byId = new Map(all.map((folder) => [folder.id, folder]));
  for (const folder of all) {
    if (!selected.has(folder.id)) continue;
    let parentId = folder.parent;
    while (parentId && available.has(parentId) && !selected.has(parentId)) {
      selected.add(parentId);
      parentId = byId.get(parentId)?.parent;
    }
  }
  return all.filter((folder) => folder.id === 'starred' || selected.has(folder.id));
}

function folderIdForPath(path, map) {
  if (!map) return path && path.toUpperCase() === 'INBOX' ? 'inbox' : `box:${path}`;
  for (const role of ['inbox', ...ROLE_IDS]) {
    if (map[role] === path) return role;
  }
  return `box:${path}`;
}

function pathForFolderId(folderId, map) {
  if (!map) return folderId === 'inbox' ? 'INBOX' : null;
  if (folderId === 'inbox') return map.inbox || 'INBOX';
  if (ROLE_IDS.includes(folderId)) return map[folderId] || null;
  const custom = (map.custom || []).find((item) => item.id === folderId);
  if (custom) return custom.path;
  if (typeof folderId === 'string' && folderId.startsWith('box:')) return folderId.slice(4);
  return null;
}

async function refreshFolderMap(client, cache, account) {
  const list = await client.list();
  const map = buildFolderMap(list, account && account.folderRoles);
  map.syncFolders =
    account && Array.isArray(account.syncFolders) ? [...account.syncFolders] : null;
  cache.folderMap = map;
  return map;
}

async function resolveTargetPath(client, cache, map, target, allowCreate) {
  if (target === 'starred') throw new Error('Choose a real folder for this action.');
  if (target === 'inbox') return { path: map.inbox || 'INBOX', created: false };
  if (ROLE_IDS.includes(target)) {
    if (map[target]) return { path: map[target], created: false };
    if (allowCreate && CREATABLE_FOLDERS[target]) {
      try {
        await client.mailboxCreate(CREATABLE_FOLDERS[target]);
      } catch (error) {
        // The folder may already exist from another client; a fresh LIST decides.
        console.warn('Could not create folder, checking again:', error.message);
      }
      const freshMap = buildFolderMap(await client.list(), map.overrides || {});
      freshMap.syncFolders = Array.isArray(map.syncFolders) ? [...map.syncFolders] : null;
      Object.assign(map, freshMap);
      cache.folderMap = map;
      if (map[target]) return { path: map[target], created: true };
    }
    const messages = {
      sent: 'This mail server has no Sent folder.',
      drafts: 'This mail server has no Drafts folder.',
      archive: 'This mail server has no Archive folder, and Daymail could not create one.',
      spam: 'This mail server has no Junk folder.',
      trash: 'This mail server has no Trash folder.',
    };
    throw new Error(messages[target] || 'That folder is not on this mail server.');
  }
  const custom = (map.custom || []).find((item) => item.id === target);
  if (!custom) throw new Error('That folder is no longer on the server.');
  return { path: custom.path, created: false };
}

function folderPathFromMap(map, folderId) {
  if (!folderId || folderId === 'starred') return '';
  if (folderId === 'inbox') return map.inbox || 'INBOX';
  if (ROLE_IDS.includes(folderId)) {
    const rolePath = map[folderId];
    if (!rolePath) throw new Error('That parent folder is no longer on the mail server.');
    return rolePath;
  }
  const custom = (map.custom || []).find((item) => item.id === folderId);
  if (!custom) throw new Error('That parent folder is no longer on the mail server.');
  return custom.path;
}

function validateFolderName(rawName, delimiter) {
  const name = String(rawName == null ? '' : rawName).trim();
  if (!name) throw new Error('Enter a folder name.');
  if (name.length > 100) throw new Error('Folder names can be up to 100 characters.');
  if (name === '.' || name === '..') throw new Error('Choose a different folder name.');
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Folder names cannot include control characters.');
  }
  const separator = delimiter || '/';
  if (name.includes(separator)) {
    throw new Error(`Folder names cannot include "${separator}".`);
  }
  return name;
}

function customFolderFromMap(map, folderId, unavailable = 'renamed or moved') {
  const custom = (map.custom || []).find((item) => item.id === folderId);
  if (custom) return custom;
  if (typeof folderId === 'string' && folderId.startsWith('box:')) {
    throw new Error('That folder is no longer on the mail server.');
  }
  throw new Error(`Only folders you created can be ${unavailable}.`);
}

function folderPathsOnServer(map) {
  const paths = new Set();
  if (!map) return [];
  for (const choice of map.choices || []) {
    if (choice && choice.path) paths.add(choice.path);
  }
  for (const role of ['inbox', ...ROLE_IDS]) {
    const path = role === 'inbox' ? map.inbox : map[role];
    if (path) paths.add(path);
  }
  for (const custom of map.custom || []) {
    if (custom.path) paths.add(custom.path);
  }
  return [...paths];
}

function folderIdForPathInsensitive(path, map) {
  const lower = String(path || '').toLowerCase();
  for (const role of ['inbox', ...ROLE_IDS]) {
    const candidate = role === 'inbox' ? map.inbox : map[role];
    if (candidate && candidate.toLowerCase() === lower) return role;
  }
  const custom = (map.custom || []).find((item) => item.path.toLowerCase() === lower);
  if (custom) return custom.id;
  return `box:${path}`;
}

function replaceFolderPathPrefix(path, oldPrefix, newPrefix, delimiter) {
  const text = String(path || '');
  const lower = text.toLowerCase();
  const oldLower = String(oldPrefix || '').toLowerCase();
  if (!oldLower) return null;
  if (lower === oldLower) return newPrefix;
  if (lower.startsWith(`${oldLower}${String(delimiter || '/').toLowerCase()}`)) {
    return `${newPrefix}${text.slice(oldPrefix.length)}`;
  }
  return null;
}

function folderPathIsWithin(path, ancestor, delimiter) {
  const lower = String(path || '').toLowerCase();
  const ancestorLower = String(ancestor || '').toLowerCase();
  if (!ancestorLower) return false;
  return (
    lower === ancestorLower ||
    lower.startsWith(`${ancestorLower}${String(delimiter || '/').toLowerCase()}`)
  );
}

function assertFolderPathFree(map, targetPath, delimiter, ignorePath) {
  const needle = targetPath.toLowerCase();
  const ignored = ignorePath ? ignorePath.toLowerCase() : '';
  const conflict = folderPathsOnServer(map).some((path) => {
    const lower = path.toLowerCase();
    return lower === needle && lower !== ignored;
  });
  if (conflict) {
    const name = targetPath.split(delimiter).filter(Boolean).pop() || targetPath;
    throw new Error(`A folder named “${name}” already exists here.`);
  }
}

function folderActionError(error, verb, name) {
  const raw = [
    error && error.message,
    error && error.responseText,
    error && error.serverResponseCode,
    error && error.code,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (raw.includes('alreadyexist') || raw.includes('already exists')) {
    return new Error(`A folder named “${name}” already exists here.`);
  }
  if (raw.includes('nonexistent') || raw.includes('does not exist')) {
    return new Error('That folder is no longer on the mail server.');
  }
  if (raw.includes('noperm') || raw.includes('permission') || raw.includes('denied')) {
    return new Error(`The mail server did not allow Daymail to ${verb} this folder.`);
  }
  if (raw.includes('haschildren') || raw.includes('has children')) {
    return new Error('Delete or move the folders inside this folder first.');
  }
  const detail = String((error && (error.responseText || error.message)) || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  return new Error(
    detail
      ? `The mail server could not ${verb} the folder: ${detail}`
      : `The mail server could not ${verb} the folder.`,
  );
}

function reconcileRenamedFolder(cache, oldMap, newMap, oldPath, newPath, delimiter) {
  const renamed = {};
  for (const path of folderPathsOnServer(oldMap)) {
    const nextPath = replaceFolderPathPrefix(path, oldPath, newPath, delimiter);
    if (!nextPath) continue;
    const oldId = folderIdForPathInsensitive(path, oldMap);
    const newId = folderIdForPathInsensitive(nextPath, newMap);
    if (newId !== oldId) renamed[oldId] = newId;
  }
  for (const record of Object.values(cache.emails || {})) {
    if (!record || typeof record !== 'object') continue;
    const loc = record._loc;
    if (loc && typeof loc.path === 'string') {
      const nextPath = replaceFolderPathPrefix(loc.path, oldPath, newPath, delimiter);
      if (!nextPath) continue;
      loc.path = nextPath;
      record.folder = renamed[record.folder] || folderIdForPathInsensitive(nextPath, newMap);
    } else if (renamed[record.folder]) {
      record.folder = renamed[record.folder];
    }
  }
  const nextState = {};
  for (const [folderId, state] of Object.entries(cache.folderState || {})) {
    nextState[renamed[folderId] || folderId] = state;
  }
  cache.folderState = nextState;
  return renamed;
}

function folderMutationResult(accountId, cache, extra = {}) {
  return {
    folders: cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [],
    emails: sortedUiEmails(cache),
    hasOlder: hasOlderMap(cache),
    account: store.getPublicAccount(accountId),
    ...extra,
  };
}

async function createFolderUnlocked(payload = {}) {
  const account = requireAccount(payload.accountId);
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const beforeList = await client.list();
    const beforeMap = buildFolderMap(beforeList, account.folderRoles);
    const delimiter = beforeMap.delimiter || '/';
    const name = validateFolderName(payload.name, delimiter);
    const parentId = payload.parentId || '';
    const parentPath = parentId ? folderPathFromMap(beforeMap, parentId) : '';
    const targetPath = parentPath ? `${parentPath}${delimiter}${name}` : name;
    assertFolderPathFree(beforeMap, targetPath, delimiter);
    let info;
    try {
      info = await client.mailboxCreate(targetPath);
    } catch (error) {
      throw folderActionError(error, 'create', name);
    }
    if (info && info.created === false) {
      throw new Error(`A folder named “${name}” already exists here.`);
    }
    const actualPath = info && info.path ? info.path : targetPath;
    const freshList = await client.list();
    const map = buildFolderMap(freshList, account.folderRoles);
    const created =
      (map.custom || []).find((item) => item.path.toLowerCase() === actualPath.toLowerCase()) ||
      (map.custom || []).find((item) => item.name === name && item.path.toLowerCase().endsWith(`${delimiter}${name}`.toLowerCase()));
    if (!created) {
      throw new Error('The folder was created, but Daymail could not find it. Sync the account to refresh folders.');
    }
    let updatedAccount = store.getPublicAccount(account.id);
    if (Array.isArray(account.syncFolders) && !account.syncFolders.includes(created.id)) {
      updatedAccount = store.updateSyncFolders(account.id, [...account.syncFolders, created.id]);
    }
    map.syncFolders = Array.isArray(updatedAccount.syncFolders)
      ? [...updatedAccount.syncFolders]
      : null;
    cache.folderMap = map;
    setFolderServerTotal(cache, created.id, 0);
    await saveMailCache(account.id, cache);
    return folderMutationResult(account.id, cache, {
      account: updatedAccount,
      folderId: created.id,
    });
  } finally {
    await closeImap(client);
  }
}

async function renameFolderUnlocked(payload = {}) {
  const account = requireAccount(payload.accountId);
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const beforeList = await client.list();
    const oldMap = buildFolderMap(beforeList, account.folderRoles);
    oldMap.syncFolders = Array.isArray(account.syncFolders) ? [...account.syncFolders] : null;
    const delimiter = oldMap.delimiter || '/';
    const custom = customFolderFromMap(oldMap, payload.id);
    const name = validateFolderName(payload.name, delimiter);
    if (name === custom.name) throw new Error('Enter a different folder name.');
    const parentPath = custom.parent ? folderPathFromMap(oldMap, custom.parent) : '';
    const targetPath = parentPath ? `${parentPath}${delimiter}${name}` : name;
    assertFolderPathFree(oldMap, targetPath, delimiter, custom.path);
    let info;
    try {
      info = await client.mailboxRename(custom.path, targetPath);
    } catch (error) {
      throw folderActionError(error, 'rename', name);
    }
    const actualPath = info && info.newPath ? info.newPath : targetPath;
    const freshList = await client.list();
    const newMap = buildFolderMap(freshList, account.folderRoles);
    const renamedFolders = reconcileRenamedFolder(
      cache,
      oldMap,
      newMap,
      custom.path,
      actualPath,
      delimiter,
    );
    const updatedAccount = store.updateFolderReferences(
      account.id,
      custom.path,
      actualPath,
      delimiter,
    );
    newMap.syncFolders = Array.isArray(updatedAccount.syncFolders)
      ? [...updatedAccount.syncFolders]
      : null;
    cache.folderMap = newMap;
    await saveMailCache(account.id, cache);
    return folderMutationResult(account.id, cache, {
      account: updatedAccount,
      folderId: renamedFolders[custom.id] || folderIdForPathInsensitive(actualPath, newMap),
      renamedFolders,
    });
  } finally {
    await closeImap(client);
  }
}

async function moveFolderUnlocked(payload = {}) {
  const account = requireAccount(payload.accountId);
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const beforeList = await client.list();
    const oldMap = buildFolderMap(beforeList, account.folderRoles);
    oldMap.syncFolders = Array.isArray(account.syncFolders) ? [...account.syncFolders] : null;
    const delimiter = oldMap.delimiter || '/';
    const custom = customFolderFromMap(oldMap, payload.id);
    const parentId = payload.parentId || '';
    const parentPath = parentId ? folderPathFromMap(oldMap, parentId) : '';
    if (parentPath && folderPathIsWithin(parentPath, custom.path, delimiter)) {
      throw new Error('A folder cannot be moved into itself or one of its subfolders.');
    }
    const targetPath = parentPath ? `${parentPath}${delimiter}${custom.name}` : custom.name;
    if (targetPath.toLowerCase() === custom.path.toLowerCase()) {
      throw new Error('The folder is already in that location.');
    }
    assertFolderPathFree(oldMap, targetPath, delimiter, custom.path);
    let info;
    try {
      info = await client.mailboxRename(custom.path, targetPath);
    } catch (error) {
      throw folderActionError(error, 'move', custom.name);
    }
    const actualPath = info && info.newPath ? info.newPath : targetPath;
    const freshList = await client.list();
    const newMap = buildFolderMap(freshList, account.folderRoles);
    const renamedFolders = reconcileRenamedFolder(
      cache,
      oldMap,
      newMap,
      custom.path,
      actualPath,
      delimiter,
    );
    const updatedAccount = store.updateFolderReferences(
      account.id,
      custom.path,
      actualPath,
      delimiter,
    );
    newMap.syncFolders = Array.isArray(updatedAccount.syncFolders)
      ? [...updatedAccount.syncFolders]
      : null;
    cache.folderMap = newMap;
    await saveMailCache(account.id, cache);
    return folderMutationResult(account.id, cache, {
      account: updatedAccount,
      folderId: renamedFolders[custom.id] || folderIdForPathInsensitive(actualPath, newMap),
      renamedFolders,
    });
  } finally {
    await closeImap(client);
  }
}

async function deleteFolderUnlocked(payload = {}) {
  const account = requireAccount(payload.accountId);
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const beforeList = await client.list();
    const oldMap = buildFolderMap(beforeList, account.folderRoles);
    oldMap.syncFolders = Array.isArray(account.syncFolders) ? [...account.syncFolders] : null;
    const delimiter = oldMap.delimiter || '/';
    const custom = customFolderFromMap(oldMap, payload.id, 'deleted');
    const hasChildren = folderPathsOnServer(oldMap).some(
      (path) =>
        path.toLowerCase() !== custom.path.toLowerCase() &&
        folderPathIsWithin(path, custom.path, delimiter),
    );
    if (hasChildren) throw new Error('Delete or move the folders inside this folder first.');
    let messageCount = 0;
    try {
      const status = await client.status(custom.path, { messages: true });
      if (status && typeof status.messages === 'number') {
        messageCount = status.messages;
      } else {
        const lock = await client.getMailboxLock(custom.path);
        try {
          messageCount =
            client.mailbox && typeof client.mailbox.exists === 'number' ? client.mailbox.exists : 0;
        } finally {
          lock.release();
        }
      }
    } catch (error) {
      throw folderActionError(error, 'delete', custom.name);
    }
    if (messageCount > 0) {
      throw new Error(
        'Only empty folders can be deleted. Move or delete the messages in this folder first.',
      );
    }
    try {
      await client.mailboxDelete(custom.path);
    } catch (error) {
      throw folderActionError(error, 'delete', custom.name);
    }
    const freshList = await client.list();
    const newMap = buildFolderMap(freshList, account.folderRoles);
    const updatedAccount = store.removeFolderReferences(account.id, custom.path, delimiter);
    newMap.syncFolders = Array.isArray(updatedAccount.syncFolders)
      ? [...updatedAccount.syncFolders]
      : null;
    cache.folderMap = newMap;
    const isDeletedPath = (path) =>
      typeof path === 'string' && folderPathIsWithin(path, custom.path, delimiter);
    for (const [emailId, record] of Object.entries(cache.emails || {})) {
      if (!record || typeof record !== 'object') continue;
      const locPath = record._loc && typeof record._loc.path === 'string' ? record._loc.path : '';
      const folderPath = pathForFolderId(record.folder, oldMap);
      const idPath =
        typeof record.folder === 'string' && record.folder.startsWith('box:')
          ? record.folder.slice(4)
          : '';
      if (isDeletedPath(locPath) || isDeletedPath(folderPath) || isDeletedPath(idPath)) {
        delete cache.emails[emailId];
      }
    }
    for (const folderId of Object.keys(cache.folderState || {})) {
      const folderPath = pathForFolderId(folderId, oldMap);
      const idPath =
        typeof folderId === 'string' && folderId.startsWith('box:') ? folderId.slice(4) : '';
      if (isDeletedPath(folderPath) || isDeletedPath(idPath)) delete cache.folderState[folderId];
    }
    await saveMailCache(account.id, cache);
    return folderMutationResult(account.id, cache, {
      account: updatedAccount,
      folderId: custom.id,
    });
  } finally {
    await closeImap(client);
  }
}

// ---------------------------------------------------------------------------
// Message formatting
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function textToHtml(text) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return '';
  return clean
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function htmlToText(html) {
  return stripHtml(String(html || '').replace(/<br\s*\/?>/gi, '\n'))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function makeSnippet(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= 150) return clean;
  return `${clean.slice(0, 149).trimEnd()}…`;
}

function addressList(value) {
  if (!value) return [];
  const groups = Array.isArray(value) ? value : [value];
  const out = [];
  for (const group of groups) {
    for (const entry of group.value || []) {
      const email = String(entry.address || '').trim();
      if (!email) continue;
      out.push({ name: entry.name || '', email });
    }
  }
  return out;
}

function firstAddress(value) {
  return addressList(value)[0] || { name: '', email: '' };
}

function pickTimestamp(date, fallback) {
  const primary = date instanceof Date ? date : new Date(date);
  if (!Number.isNaN(primary.getTime())) return primary.toISOString();
  const secondary = fallback instanceof Date ? fallback : new Date(fallback);
  if (!Number.isNaN(secondary.getTime())) return secondary.toISOString();
  return new Date().toISOString();
}

function parsedHeaderText(parsed, name) {
  try {
    if (!parsed || !parsed.headers || typeof parsed.headers.get !== 'function') return '';
    const value = parsed.headers.get(name);
    if (value == null) return '';
    if (Array.isArray(value)) {
      return value
        .map((item) =>
          item && typeof item === 'object' && item.value != null ? String(item.value) : String(item),
        )
        .join(', ');
    }
    if (typeof value === 'object' && value.value != null) return String(value.value);
    return String(value);
  } catch {
    return '';
  }
}

function isAutomatedMessage(parsed) {
  const autoSubmitted = parsedHeaderText(parsed, 'auto-submitted').trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return true;
  const precedence = parsedHeaderText(parsed, 'precedence').trim().toLowerCase();
  if (['bulk', 'list', 'junk'].includes(precedence)) return true;
  const headerNames = new Set(
    (Array.isArray(parsed.headerLines) ? parsed.headerLines : [])
      .map((item) => String((item && item.key) || '').trim().toLowerCase())
      .filter(Boolean),
  );
  for (const name of [
    'list-unsubscribe',
    'list-id',
    'x-auto-response-suppress',
    'x-autoreply',
    'x-autorespond',
    'x-loop',
  ]) {
    if (headerNames.has(name)) return true;
  }
  const contentType = parsedHeaderText(parsed, 'content-type').trim().toLowerCase();
  return contentType.includes('multipart/report');
}

function inlineCidImages(html, attachments) {
  if (!html || !Array.isArray(attachments) || attachments.length === 0) return html;
  const images = new Map();
  let totalBytes = 0;
  for (const attachment of attachments) {
    const contentId = String(attachment.contentId || attachment.cid || '')
      .replace(/^<|>$/g, '')
      .trim()
      .toLowerCase();
    const mime = String(attachment.contentType || '').toLowerCase();
    const inline =
      attachment.related || String(attachment.contentDisposition || '').toLowerCase() === 'inline';
    if (!contentId || !inline || !mime.startsWith('image/') || !attachment.content) continue;
    const size = attachment.content.length || 0;
    if (size > MAX_INLINE_IMAGE_BYTES || totalBytes + size > MAX_INLINE_IMAGE_TOTAL_BYTES) {
      continue;
    }
    totalBytes += size;
    images.set(contentId, `data:${mime};base64,${attachment.content.toString('base64')}`);
  }
  if (images.size === 0) return html;
  return html.replace(/cid:([^"'\s)>]+)/gi, (match, rawCid) => {
    let key = rawCid;
    try {
      key = decodeURIComponent(rawCid);
    } catch {
      // Keep the raw value when it is not URL encoded.
    }
    return images.get(key.replace(/^<|>$/g, '').toLowerCase()) || match;
  });
}

async function parseRaw(raw) {
  const parsed = await simpleParser(raw, { keepCidLinks: true });
  const html = inlineCidImages(parsed.html ? String(parsed.html) : '', parsed.attachments || []);
  const text = parsed.text || '';
  const body = html || textToHtml(text) || '<p class="email-empty">This message has no content.</p>';
  const snippet = makeSnippet(text || stripHtml(html)) || '(no preview)';
  const attachments = (parsed.attachments || [])
    .map((attachment, index) => ({ attachment, index }))
    .filter(
      ({ attachment }) =>
        !attachment.related && String(attachment.contentDisposition || '').toLowerCase() !== 'inline',
    )
    .map(({ attachment, index }) => ({
      id: `att-${index}`,
      name: attachment.filename || `attachment-${index + 1}`,
      size: attachment.size || (attachment.content ? attachment.content.length : 0),
      mime: attachment.contentType || 'application/octet-stream',
    }));
  return {
    subject: parsed.subject || '',
    from: firstAddress(parsed.from),
    to: addressList(parsed.to),
    cc: addressList(parsed.cc),
    bcc: addressList(parsed.bcc),
    date: parsed.date,
    messageId: parsed.messageId || '',
    body,
    snippet,
    attachments,
    automated: isAutomatedMessage(parsed),
  };
}

function makeRecord({
  id,
  parsed,
  folderId,
  path,
  uid,
  uidValidity,
  read,
  starred,
  timestamp,
  messageId,
}) {
  const record = {
    id,
    folder: folderId,
    from: parsed.from,
    to: parsed.to,
    subject: parsed.subject,
    snippet: parsed.snippet,
    body: parsed.body,
    timestamp,
    read: Boolean(read),
    starred: Boolean(starred),
    labels: [],
    attachments: parsed.attachments,
    _loc: {
      path,
      uid: typeof uid === 'number' ? uid : null,
      uidValidity: uidValidity || null,
    },
    _messageId: parsed.messageId || messageId || '',
  };
  if (parsed.automated) record._automated = true;
  if (parsed.cc.length > 0) record.cc = parsed.cc;
  if (parsed.bcc.length > 0) record.bcc = parsed.bcc;
  return record;
}

async function buildRecordFromSource(raw, meta) {
  const parsed = await parseRaw(raw);
  return makeRecord({
    id: meta.id || newId(),
    parsed,
    folderId: meta.folderId,
    path: meta.path,
    uid: meta.uid,
    uidValidity: meta.uidValidity,
    read: meta.read,
    starred: meta.starred,
    timestamp: pickTimestamp(parsed.date, meta.timestamp),
    messageId: meta.messageId,
  });
}

function toUiEmail(record) {
  const email = {
    id: record.id,
    folder: record.folder,
    from: record.from,
    to: record.to || [],
    subject: record.subject || '',
    snippet: record.snippet || '',
    // The body is loaded from disk only when a message is opened.
    body: '',
    timestamp: record.timestamp,
    read: Boolean(record.read),
    starred: Boolean(record.starred),
    labels: record.labels || [],
    attachments: record.attachments || [],
  };
  if (record.cc && record.cc.length > 0) email.cc = record.cc;
  if (record.bcc && record.bcc.length > 0) email.bcc = record.bcc;
  return email;
}

function sortedUiEmails(cache) {
  return Object.values(cache.emails)
    .map(toUiEmail)
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

// ---------------------------------------------------------------------------
// IMAP connection helpers
// ---------------------------------------------------------------------------

async function resolveAuth(account, smtp) {
  if (account.auth !== 'oauth') {
    const { username, password } = resolveServerCredentials(account, smtp ? 'smtp' : 'imap');
    return { user: username, pass: password };
  }
  const accessToken = await oauth.getAccessToken(account);
  return smtp
    ? { type: 'OAuth2', user: account.email, accessToken }
    : { user: account.email, accessToken };
}

async function createImapClient(account, overrides = {}) {
  const secure = Boolean(account.imap.secure);
  const options = {
    host: account.imap.host,
    port: account.imap.port,
    secure,
    // Plain IMAP is never allowed. A server that does not offer STARTTLS must fail.
    ...(!secure ? { doSTARTTLS: true } : {}),
    auth: await resolveAuth(account, false),
    logger: false,
    disableAutoIdle: true,
    clientInfo: { name: 'Daymail', version: '1.0.0' },
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 60000,
  };
  if (account.allowSelfSigned) {
    options.tls = { rejectUnauthorized: false };
  }
  return new ImapFlow({ ...options, ...(overrides || {}) });
}

async function closeImap(client) {
  if (!client) return;
  try {
    await client.logout();
  } catch {
    try {
      client.close();
    } catch {
      // Ignore close errors after a failed connection.
    }
  }
}

async function createSmtpTransport(account) {
  return nodemailer.createTransport({
    host: account.smtp.host,
    port: account.smtp.port,
    secure: Boolean(account.smtp.secure),
    requireTLS: !account.smtp.secure,
    auth: await resolveAuth(account, true),
    ...(account.allowSelfSigned ? { tls: { rejectUnauthorized: false } } : {}),
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 45000,
    logger: false,
    debug: false,
  });
}

async function searchUid(client, messageId) {
  if (!messageId) return null;
  try {
    const result = await client.search({ header: { 'message-id': messageId } }, { uid: true });
    if (Array.isArray(result) && result.length > 0) return result[result.length - 1];
  } catch (error) {
    console.warn('Daymail could not search by Message-ID:', error.message);
  }
  return null;
}

async function findUidByMessageId(client, path, messageId) {
  const lock = await client.getMailboxLock(path);
  try {
    const uid = await searchUid(client, messageId);
    if (uid == null) return null;
    return {
      uid,
      uidValidity:
        client.mailbox && client.mailbox.uidValidity != null
          ? client.mailbox.uidValidity.toString()
          : null,
    };
  } finally {
    lock.release();
  }
}

/**
 * Map cached records to live UIDs in the currently selected mailbox.
 * Falls back to a Message-ID search when a locator is missing or stale.
 */
async function resolveUids(client, cache, records, path) {
  const mailbox = client.mailbox;
  const liveUidValidity =
    mailbox && mailbox.uidValidity != null ? mailbox.uidValidity.toString() : null;
  const items = [];
  for (const record of records) {
    const loc = record._loc;
    const usable =
      loc &&
      typeof loc.uid === 'number' &&
      (!loc.uidValidity || !liveUidValidity || loc.uidValidity === liveUidValidity);
    if (usable) {
      items.push({ record, uid: loc.uid });
      continue;
    }
    if (!record._messageId) {
      throw new Error('This message is out of sync with the server. Sync the mailbox and try again.');
    }
    const uid = await searchUid(client, record._messageId);
    if (uid == null) {
      throw new Error('This message is no longer on the server. Sync the mailbox to refresh it.');
    }
    record._loc = { path, uid, uidValidity: liveUidValidity };
    items.push({ record, uid });
  }
  return items;
}

function pickRecords(cache, ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  return Object.values(cache.emails).filter((record) => wanted.has(record.id));
}

async function deleteRecordOnServer(client, cache, record) {
  const path = record._loc?.path || pathForFolderId(record.folder, cache.folderMap || {});
  if (!path) throw new Error('The folder for this message is not known.');
  const lock = await client.getMailboxLock(path);
  try {
    const items = await resolveUids(client, cache, [record], path);
    await client.messageDelete(String(items[0].uid), { uid: true });
  } finally {
    lock.release();
  }
}

async function appendRaw(client, path, raw, flags) {
  const result = await client.append(path, raw, flags);
  return {
    uid: result && typeof result.uid === 'number' ? result.uid : null,
    uidValidity:
      result && result.uidValidity != null ? result.uidValidity.toString() : null,
  };
}

// ---------------------------------------------------------------------------
// Outgoing message helpers
// ---------------------------------------------------------------------------

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([^,]*),(.*)$/s);
  if (!match) return null;
  const header = match[1];
  const payload = match[2];
  if (/;base64$/i.test(header)) return Buffer.from(payload, 'base64');
  try {
    return Buffer.from(decodeURIComponent(payload), 'utf8');
  } catch {
    return Buffer.from(payload, 'utf8');
  }
}

function hasMissingAttachmentData(payload) {
  return (payload.attachments || []).some((attachment) => !parseDataUrl(attachment.dataUrl));
}

async function loadAttachmentContents(account, emailId, existingClient) {
  const cache = await loadMailCache(account.id);
  const record = cache.emails[emailId];
  if (!record) return [];
  const ownClient = !existingClient;
  const client = existingClient || (await createImapClient(account));
  try {
    if (ownClient) await client.connect();
    const path = record._loc?.path || pathForFolderId(record.folder, cache.folderMap || {});
    if (!path) return [];
    const lock = await client.getMailboxLock(path);
    try {
      const items = await resolveUids(client, cache, [record], path);
      const message = await client.fetchOne(String(items[0].uid), { source: true }, { uid: true });
      if (!message || !message.source) return [];
      const parsed = await simpleParser(message.source, { keepCidLinks: true });
      return (parsed.attachments || []).map((attachment, index) => ({
        id: `att-${index}`,
        name: attachment.filename || `attachment-${index + 1}`,
        mime: attachment.contentType || 'application/octet-stream',
        content: attachment.content,
      }));
    } finally {
      lock.release();
    }
  } finally {
    if (ownClient) await closeImap(client);
  }
}

async function resolveOutgoingAttachments(account, payload, client) {
  const rawAttachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  if (rawAttachments.length === 0) return [];
  if (rawAttachments.length > MAX_ATTACHMENTS) {
    throw new Error(`Attach up to ${MAX_ATTACHMENTS} files to one message.`);
  }
  let draftAttachments = null;
  let totalBytes = 0;
  const out = [];
  for (const attachment of rawAttachments) {
    if (!attachment || typeof attachment !== 'object') continue;
    const name = String(attachment.name || 'attachment').slice(0, 255);
    let content = parseDataUrl(attachment.dataUrl);
    if (!content && payload.draftId) {
      if (!draftAttachments) {
        draftAttachments = await loadAttachmentContents(account, payload.draftId, client);
      }
      const match =
        draftAttachments.find((item) => item.id === attachment.id) ||
        draftAttachments.find((item) => item.name === attachment.name);
      if (match) content = match.content;
    }
    if (!content) {
      throw new Error(
        `Attachment "${name}" is not available. Remove it and attach the file again.`,
      );
    }
    if (content.length > MAX_ATTACHMENT_FILE_BYTES) {
      throw new Error(`Attachment "${name}" is larger than 1 MB. Choose a smaller file.`);
    }
    totalBytes += content.length;
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error('Attachments can total up to 2.5 MB per message. Remove a file or choose smaller files.');
    }
    out.push({
      name,
      mime: attachment.mime || 'application/octet-stream',
      content,
    });
  }
  return out;
}

function contactsToMailbox(contacts) {
  return (Array.isArray(contacts) ? contacts : [])
    .filter((contact) => contact && contact.email)
    .map((contact) => ({ name: contact.name || '', address: contact.email }));
}

async function buildRawMessage(account, payload, { includeBcc, messageId, client }) {
  const builder = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'unix',
  });
  const attachments = await resolveOutgoingAttachments(account, payload, client);
  const message = {
    from: { name: account.name || account.email, address: account.email },
    to: contactsToMailbox(payload.to),
    subject: payload.subject || '',
    html: payload.html || '<p></p>',
    text: htmlToText(payload.html || ''),
    messageId,
  };
  const cc = contactsToMailbox(payload.cc);
  const bcc = contactsToMailbox(payload.bcc);
  if (cc.length > 0) message.cc = cc;
  if (includeBcc && bcc.length > 0) message.bcc = bcc;
  if (attachments.length > 0) {
    message.attachments = attachments.map((item) => ({
      filename: item.name,
      content: item.content,
      contentType: item.mime,
    }));
  }
  const info = await builder.sendMail(message);
  return { raw: info.message, messageId: info.messageId || messageId };
}

function generateMessageId(account) {
  const domain = String(account.email || '').split('@')[1] || 'daymail.local';
  return `<${crypto.randomUUID()}@${domain}>`;
}

// ---------------------------------------------------------------------------
// Public operations: sync, cache, flags, move, delete, attachments
// ---------------------------------------------------------------------------

function hasOlderMap(cache) {
  const map = {};
  for (const [folderId, state] of Object.entries(cache.folderState || {})) {
    if (state && typeof state.hasOlder === 'boolean') map[folderId] = state.hasOlder;
  }
  return map;
}

function findMatchingRule(rules, record) {
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!rule || typeof rule !== 'object') continue;
    const needle = typeof rule.contains === 'string' ? rule.contains.trim().toLowerCase() : '';
    if (!needle) continue;
    let text = '';
    if (rule.field === 'from') {
      text = `${record.from?.name || ''} ${record.from?.email || ''}`;
    } else if (rule.field === 'subject') {
      text = String(record.subject || '');
    } else if (rule.field === 'to') {
      text = (record.to || [])
        .map((contact) => `${contact.name || ''} ${contact.email || ''}`)
        .join(' ');
    } else {
      continue;
    }
    if (text.toLowerCase().includes(needle)) return rule;
  }
  return null;
}

async function storeNewMetas(client, cache, { folderId, path, uidValidity }, metas) {
  const added = [];
  const byMessageId = new Map();
  for (const item of Object.values(cache.emails)) {
    if (!item || !item._messageId || item.folder !== folderId) continue;
    if (!byMessageId.has(item._messageId)) byMessageId.set(item._messageId, item);
  }
  for (let index = 0; index < metas.length; index += 8) {
    const chunk = metas.slice(index, index + 8);
    const found = new Map();
    try {
      for await (const full of client.fetch(
        chunk.map((message) => message.uid).join(','),
        { uid: true, source: true },
        { uid: true },
      )) {
        if (full.source) found.set(full.uid, full.source);
      }
    } catch (error) {
      console.warn(`Daymail could not download messages in ${path}:`, error.message);
    }
    for (const meta of chunk) {
      const source = found.get(meta.uid);
      if (!source) continue;
      const flags = meta.flags || new Set();
      let record;
      try {
        record = await buildRecordFromSource(source, {
          folderId,
          path,
          uid: meta.uid,
          uidValidity,
          read: flags.has('\\Seen'),
          starred: flags.has('\\Flagged'),
          timestamp: meta.internalDate,
        });
      } catch (error) {
        console.warn('Daymail could not parse a message:', error.message);
        continue;
      }
      // The same message may already be cached after an APPEND, MOVE, or search.
      const duplicate = record._messageId ? byMessageId.get(record._messageId) : null;
      if (duplicate) {
        duplicate._loc = record._loc;
        duplicate.read = record.read;
        duplicate.starred = record.starred;
      } else {
        cache.emails[record.id] = record;
        if (record._messageId) byMessageId.set(record._messageId, record);
        added.push(record);
      }
    }
  }
  return added;
}


async function syncMailUnlocked(account) {
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const previousMap = cache.folderMap;
    const map = await refreshFolderMap(client, cache, account);
    if (
      previousMap &&
      ['inbox', ...ROLE_IDS].some((role) => (previousMap[role] || '') !== (map[role] || ''))
    ) {
      cache.emails = {};
      cache.folderState = {};
      delete cache.inboxUnread;
    }
    const folders = foldersFromMap(map, cache);
    const downloadRange = getDownloadRange();
    const cutoff = cutoffForDownloadRange(downloadRange);
    const targets = folders
      .filter((folder) => folder.id !== 'starred')
      .map((folder) => ({
        id: folder.id,
        path:
          folder.id === 'inbox'
            ? map.inbox || 'INBOX'
            : map[folder.id] || pathForFolderId(folder.id, map),
      }))
      .filter((target) => Boolean(target.path));

    const newInbox = [];
    for (const target of targets) {
      let lock;
      try {
        lock = await client.getMailboxLock(target.path);
      } catch (error) {
        console.warn(`Daymail skipped folder ${target.path}:`, error.message);
        continue;
      }
      try {
        const mailbox = client.mailbox;
        const uidValidity = mailbox.uidValidity != null ? mailbox.uidValidity.toString() : '';
        const exists = mailbox.exists || 0;
        const serverTotal = Math.max(0, Math.floor(exists));
        const previousState = cache.folderState[target.id];
        cache.folderState[target.id] = {
          ...(previousState && typeof previousState === 'object' ? previousState : {}),
          serverTotal,
        };
        const sameValidity = Boolean(previousState && previousState.uidValidity === uidValidity);
        const previousMax =
          previousState && typeof previousState.windowMaxUid === 'number'
            ? previousState.windowMaxUid
            : null;
        const previousMin =
          previousState && typeof previousState.windowMinUid === 'number'
            ? previousState.windowMinUid
            : null;
        const sameRange = Boolean(previousState && previousState.downloadRange === downloadRange);
        const wasEmpty =
          Boolean(previousState) &&
          sameRange &&
          previousMax == null &&
          previousMin == null &&
          previousState.cursorUid == null;

        // Drop cached records whose UIDVALIDITY changed for this mailbox path.
        for (const [id, record] of Object.entries(cache.emails)) {
          const loc = record._loc;
          if (
            loc &&
            loc.path === target.path &&
            loc.uidValidity &&
            uidValidity &&
            loc.uidValidity !== uidValidity
          ) {
            delete cache.emails[id];
          }
        }

        let rangeUids = [];
        try {
          rangeUids = await searchRangeUids(client, downloadRange, cutoff, exists);
        } catch (error) {
          console.warn(`Daymail could not list messages in ${target.path}:`, error.message);
          continue;
        }
        let metas = [];
        if (rangeUids.length > 0) {
          try {
            metas = await fetchMetasByUids(client, rangeUids);
          } catch (error) {
            console.warn(`Daymail could not read messages in ${target.path}:`, error.message);
            continue;
          }
        }

        const byLoc = new Map();
        for (const record of Object.values(cache.emails)) {
          const loc = record._loc;
          if (loc && loc.path === target.path && typeof loc.uid === 'number') {
            byLoc.set(`${loc.uidValidity || uidValidity}\u0000${loc.uid}`, record.id);
          }
        }
        const liveUids = new Set(metas.map((message) => message.uid));
        let windowMinUid = null;
        let windowMaxUid = null;
        for (const meta of metas) {
          if (typeof meta.uid !== 'number') continue;
          if (windowMinUid == null || meta.uid < windowMinUid) windowMinUid = meta.uid;
          if (windowMaxUid == null || meta.uid > windowMaxUid) windowMaxUid = meta.uid;
        }

        // Remove cached messages that are missing on the server or outside the
        // saved download range. Older mail stays on the server.
        for (const [id, record] of Object.entries(cache.emails)) {
          const loc = record._loc;
          if (!loc || loc.path !== target.path) continue;
          if (loc.uidValidity && uidValidity && loc.uidValidity !== uidValidity) continue;
          if (typeof loc.uid === 'number' && !liveUids.has(loc.uid)) {
            delete cache.emails[id];
          }
        }

        const newMessages = [];
        for (const meta of metas) {
          const flags = meta.flags || new Set();
          const existingId = byLoc.get(`${uidValidity}\u0000${meta.uid}`);
          const existing = existingId ? cache.emails[existingId] : null;
          if (existing) {
            existing.folder = target.id;
            existing.read = flags.has('\\Seen');
            existing.starred = flags.has('\\Flagged');
            existing._loc = { path: target.path, uid: meta.uid, uidValidity };
          } else {
            newMessages.push(meta);
          }
        }

        const addedRecords = await storeNewMetas(
          client,
          cache,
          { folderId: target.id, path: target.path, uidValidity },
          newMessages,
        );
        if (target.id === 'inbox' && sameValidity && previousState) {
          const arrivalRecords = [];
          for (const record of addedRecords) {
            const uid =
              record && record._loc && typeof record._loc.uid === 'number' ? record._loc.uid : null;
            if (uid == null) continue;
            const isNewArrival = previousMax != null ? uid > previousMax : wasEmpty;
            if (isNewArrival) arrivalRecords.push(record);
          }
          const movedIds = new Set();
          const rules = Array.isArray(account.rules) ? account.rules : [];
          if (rules.length > 0 && arrivalRecords.length > 0) {
            const groups = [];
            for (const record of arrivalRecords) {
              const rule = findMatchingRule(rules, record);
              if (!rule) continue;
              let group = groups.find((item) => item.rule.id === rule.id);
              if (!group) {
                group = { rule, records: [] };
                groups.push(group);
              }
              group.records.push(record);
            }
            for (const group of groups) {
              const records = group.records.filter(
                (record) =>
                  record &&
                  record._loc &&
                  typeof record._loc.uid === 'number' &&
                  record.folder === 'inbox',
              );
              if (records.length === 0) continue;
              let destination;
              try {
                destination = await resolveTargetPath(
                  client,
                  cache,
                  map,
                  group.rule.target,
                  false,
                );
              } catch (error) {
                console.warn(
                  `Daymail skipped rule "${group.rule.contains}" for ${account.email}:`,
                  error.message,
                );
                continue;
              }
              const destinationFolder = folderIdForPath(destination.path, map);
              if (!destination.path || destinationFolder === 'inbox') continue;
              try {
                const result = await client.messageMove(
                  records.map((record) => record._loc.uid).join(','),
                  destination.path,
                  { uid: true },
                );
                const movedValidity =
                  result && result.uidValidity != null ? result.uidValidity.toString() : null;
                const uidMap = result && result.uidMap ? result.uidMap : null;
                for (const record of records) {
                  const oldUid = record._loc.uid;
                  const mappedUid = uidMap ? uidMap.get(oldUid) : undefined;
                  record._loc = {
                    path: destination.path,
                    uid: typeof mappedUid === 'number' ? mappedUid : null,
                    uidValidity: typeof mappedUid === 'number' ? movedValidity : null,
                  };
                  record.folder = destinationFolder;
                  movedIds.add(record.id);
                }
                await saveMailCache(account.id, cache);
              } catch (error) {
                console.warn(
                  `Daymail could not move new mail by rule "${group.rule.contains}" to ${destination.path}:`,
                  error.message,
                );
              }
            }
          }
          for (const record of arrivalRecords) {
            if (!record.read && !movedIds.has(record.id)) newInbox.push(record);
          }
        }

        cache.folderState[target.id] = {
          uidValidity,
          cursorUid: windowMinUid,
          windowMinUid,
          windowMaxUid,
          hasOlder: false,
          downloadRange,
          serverTotal,
        };
      } finally {
        lock.release();
      }
    }

    const validFolderIds = new Set(folders.map((folder) => folder.id));
    for (const [id, record] of Object.entries(cache.emails)) {
      if (!validFolderIds.has(record.folder)) delete cache.emails[id];
    }
    for (const id of Object.keys(cache.folderState)) {
      if (!validFolderIds.has(id)) delete cache.folderState[id];
    }
    // Store the server's total unseen count for Inbox, including messages outside
    // the synced window, so account badges count older unread mail too.
    try {
      const inboxStatus = await client.status(map.inbox || 'INBOX', { unseen: true });
      if (inboxStatus && typeof inboxStatus.unseen === 'number' && Number.isFinite(inboxStatus.unseen)) {
        cache.inboxUnread = Math.max(0, Math.floor(inboxStatus.unseen));
      }
    } catch (error) {
      console.warn('Daymail could not read the inbox unread count from the server:', error.message);
    }
    await saveMailCache(account.id, cache);
    const newInboxMessages = newInbox
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .map((record) => ({
        id: record.id,
        from: record.from || { name: '', email: '' },
        subject: record.subject || '',
        timestamp: record.timestamp || '',
      }));
    return {
      folders: foldersFromMap(map, cache),
      emails: sortedUiEmails(cache),
      hasOlder: hasOlderMap(cache),
      newInbox: newInboxMessages,
    };
  } finally {
    await closeImap(client);
  }
}

async function getEmailBodyUnlocked({ emailId, accountId } = {}) {
  const account = requireAccount(accountId);
  const id = typeof emailId === 'string' ? emailId : '';
  const cache = await loadMailCache(account.id);
  const record = cache.emails[id];
  if (!record) throw new Error('That message is no longer in the local cache. Sync and try again.');
  let body = await readEmailBody(account.id, id);
  // Old caches stored the body inside the index file. Return it until the next save moves it.
  if (!body && typeof record.body === 'string') body = record.body;
  return { body };
}

async function getCachedMail(accountId) {
  const cache = await loadMailCache(accountId || store.getActiveId());
  return {
    folders: cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [],
    emails: sortedUiEmails(cache),
    hasOlder: hasOlderMap(cache),
  };
}

function adjustInboxUnread(cache, delta) {
  if (typeof cache.inboxUnread !== 'number' || !Number.isFinite(cache.inboxUnread)) return;
  cache.inboxUnread = Math.max(0, Math.floor(cache.inboxUnread + delta));
}

async function getCachedFolders(accountId) {
  const cache = await loadMailCache(accountId);
  return cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [];
}

async function getFolderChoices(accountId) {
  const id = accountId || store.getActiveId();
  const cache = await loadMailCache(id);
  return folderChoicesFromMap(cache.folderMap);
}

async function getSyncFolderChoices(accountId) {
  const id = accountId || store.getActiveId();
  const cache = await loadMailCache(id);
  if (!cache.folderMap) return [];
  return allFoldersFromMap(cache.folderMap)
    .filter((folder) => folder.id !== 'starred')
    .map((folder) => ({
      id: folder.id,
      label: folder.label,
      ...(folder.parent ? { parent: folder.parent } : {}),
      required: folder.id === 'inbox',
    }));
}

async function getUnreadCount(accountId) {
  const cache = await loadMailCache(accountId);
  if (
    typeof cache.inboxUnread === 'number' &&
    Number.isFinite(cache.inboxUnread) &&
    cache.inboxUnread >= 0
  ) {
    return Math.floor(cache.inboxUnread);
  }
  let count = 0;
  for (const record of Object.values(cache.emails)) {
    if (record && record.folder === 'inbox' && !record.read) count += 1;
  }
  return count;
}

async function getFolderCounts(accountId) {
  const cache = await loadMailCache(accountId);
  const counts = {};
  for (const record of Object.values(cache.emails)) {
    if (!record || typeof record.folder !== 'string') continue;
    counts[record.folder] = (counts[record.folder] || 0) + 1;
    if (record.starred && record.folder !== 'trash' && record.folder !== 'spam') {
      counts.starred = (counts.starred || 0) + 1;
    }
  }
  for (const folder of cache.folderMap ? foldersFromMap(cache.folderMap, cache) : []) {
    if (!folder || folder.id === 'starred') continue;
    if (typeof folder.total === 'number') counts[folder.id] = folder.total;
    else if (typeof counts[folder.id] !== 'number') counts[folder.id] = 0;
  }
  return counts;
}

async function cachedSearchBodyText(accountId, record) {
  if (typeof record.body === 'string' && record.body) return htmlToText(record.body);
  const key = `${accountId}\u0000${record.id}`;
  const saved = searchBodyTextCache.get(key);
  if (saved !== undefined) return saved;
  const body = await readEmailBody(accountId, record.id);
  const text = body ? htmlToText(body) : '';
  if (searchBodyTextCache.size >= 2000) {
    const oldest = searchBodyTextCache.keys().next().value;
    if (oldest !== undefined) searchBodyTextCache.delete(oldest);
  }
  searchBodyTextCache.set(key, text);
  return text;
}

async function matchCachedEmails(accountId, cache, query) {
  const needle = String(query || '').trim().toLowerCase();
  const matchedIds = [];
  if (!needle) return matchedIds;
  for (const record of Object.values(cache.emails)) {
    if (!record || record.folder === 'trash' || record.folder === 'spam') continue;
    const bodyText = await cachedSearchBodyText(accountId, record);
    const haystack =
      `${record.subject || ''} ${record.from?.name || ''} ${record.from?.email || ''} ${record.snippet || ''} ${(record.labels || []).join(' ')} ${bodyText}`.toLowerCase();
    if (haystack.includes(needle)) matchedIds.push(record.id);
  }
  return matchedIds;
}

async function loadOlderUnlocked({ folder, accountId } = {}) {
  const account = requireAccount(accountId);
  const cache = await loadMailCache(account.id);
  const listResult = () => ({
    folders: cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [],
    emails: sortedUiEmails(cache),
    hasOlder: hasOlderMap(cache),
  });
  if (!folder || folder === 'starred') return listResult();
  const map = cache.folderMap;
  const path = folder === 'inbox' ? (map?.inbox || 'INBOX') : pathForFolderId(folder, map);
  if (!path) throw new Error('That folder is no longer on the server.');
  const downloadRange = getDownloadRange();
  const cutoff = cutoffForDownloadRange(downloadRange);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(path);
    try {
      const mailbox = client.mailbox;
      const uidValidity = mailbox.uidValidity != null ? mailbox.uidValidity.toString() : '';
      const exists = mailbox.exists || 0;
      const serverTotal = Math.max(0, Math.floor(exists));
      const state = cache.folderState[folder];
      const sameValidity = Boolean(state && state.uidValidity === uidValidity);
      let cursorUid = sameValidity && typeof state.cursorUid === 'number' ? state.cursorUid : null;

      if (!sameValidity) {
        // Drop records from a mailbox with another UIDVALIDITY.
        for (const [id, record] of Object.entries(cache.emails)) {
          const loc = record._loc;
          if (
            loc &&
            loc.path === path &&
            loc.uidValidity &&
            uidValidity &&
            loc.uidValidity !== uidValidity
          ) {
            delete cache.emails[id];
          }
        }
      }
      if (cursorUid == null) {
        // Fallback for a cache made before paging state existed.
        const localUids = Object.values(cache.emails)
          .filter(
            (record) =>
              record._loc &&
              record._loc.path === path &&
              typeof record._loc.uid === 'number' &&
              (!record._loc.uidValidity ||
                !uidValidity ||
                record._loc.uidValidity === uidValidity),
          )
          .map((record) => record._loc.uid);
        if (localUids.length > 0) cursorUid = Math.min(...localUids);
      }
      if (cursorUid == null) {
        cache.folderState[folder] = {
          uidValidity,
          cursorUid: null,
          windowMinUid:
            sameValidity && typeof state.windowMinUid === 'number' ? state.windowMinUid : null,
          windowMaxUid:
            sameValidity && typeof state.windowMaxUid === 'number' ? state.windowMaxUid : null,
          hasOlder: false,
          downloadRange,
          serverTotal,
        };
        await saveMailCache(account.id, cache);
        return listResult();
      }

      const serverUids = await searchRangeUids(client, downloadRange, cutoff, exists);
      const cachedUids = new Set();
      for (const record of Object.values(cache.emails)) {
        const loc = record._loc;
        if (!loc || loc.path !== path) continue;
        if (loc.uidValidity && uidValidity && loc.uidValidity !== uidValidity) continue;
        if (typeof loc.uid === 'number') cachedUids.add(loc.uid);
      }

      const missing = serverUids.filter((uid) => uid < cursorUid && !cachedUids.has(uid));
      const batch = missing.slice(-OLDER_PAGE_SIZE);
      const hasOlder = missing.length > batch.length;
      let nextCursor = cursorUid;
      if (batch.length > 0) {
        nextCursor = batch[0];
        const metas = [];
        for await (const meta of client.fetch(
          batch.join(','),
          { uid: true, flags: true, internalDate: true, size: true },
          { uid: true },
        )) {
          metas.push(meta);
        }
        metas.sort((a, b) => a.uid - b.uid);
        await storeNewMetas(
          client,
          cache,
          { folderId: folder, path, uidValidity },
          metas,
        );
      }
      cache.folderState[folder] = {
        uidValidity,
        cursorUid: nextCursor,
        windowMinUid:
          sameValidity && typeof state.windowMinUid === 'number' ? state.windowMinUid : null,
        windowMaxUid:
          sameValidity && typeof state.windowMaxUid === 'number' ? state.windowMaxUid : null,
        hasOlder,
        downloadRange,
        serverTotal,
      };
      await saveMailCache(account.id, cache);
      return listResult();
    } finally {
      lock.release();
    }
  } finally {
    await closeImap(client);
  }
}

async function searchMailUnlocked({ query, accountId } = {}) {
  const account = requireAccount(accountId);
  const cache = await loadMailCache(account.id);
  const text = String(query || '').trim();
  const cachedResult = async (extraIds = []) => ({
    folders: cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [],
    emails: sortedUiEmails(cache),
    hasOlder: hasOlderMap(cache),
    matchedIds: [...new Set([...(await matchCachedEmails(account.id, cache, text)), ...extraIds])],
  });
  if (!text) return cachedResult();
  const client = await createImapClient(account);
  await client.connect();
  try {
    const map = await refreshFolderMap(client, cache, account);
    const folders = foldersFromMap(map);
    const targets = folders
      .filter((folder) => folder.id !== 'starred' && folder.id !== 'trash' && folder.id !== 'spam')
      .map((folder) => ({
        folderId: folder.id,
        path:
          folder.id === 'inbox' ? map.inbox || 'INBOX' : pathForFolderId(folder.id, map),
      }))
      .filter((target) => Boolean(target.path));

    const cachedKeys = new Set();
    for (const record of Object.values(cache.emails)) {
      const loc = record._loc;
      if (loc && loc.path && typeof loc.uid === 'number') {
        cachedKeys.add(`${loc.path}\u0000${loc.uidValidity || ''}\u0000${loc.uid}`);
      }
    }

    const candidates = [];
    let searchedFolders = 0;
    let lastError = null;
    for (const target of targets) {
      let lock;
      try {
        lock = await client.getMailboxLock(target.path);
      } catch (error) {
        lastError = error;
        console.warn(`Daymail skipped search in ${target.path}:`, error.message);
        continue;
      }
      try {
        const mailbox = client.mailbox;
        const uidValidity = mailbox.uidValidity != null ? mailbox.uidValidity.toString() : '';
        setFolderServerTotal(cache, target.folderId, mailbox.exists || 0);
        if (!mailbox.exists) {
          searchedFolders += 1;
          continue;
        }
        let found;
        try {
          found = await client.search({ text }, { uid: true });
          searchedFolders += 1;
        } catch (error) {
          lastError = error;
          console.warn(`Daymail could not search ${target.path}:`, error.message);
          continue;
        }
        const uids = Array.isArray(found)
          ? found.filter((uid) => typeof uid === 'number').sort((a, b) => b - a)
          : [];
        let added = 0;
        for (const uid of uids) {
          if (added >= SEARCH_PER_FOLDER) break;
          if (cachedKeys.has(`${target.path}\u0000${uidValidity}\u0000${uid}`)) continue;
          candidates.push({ ...target, uidValidity, uid });
          added += 1;
        }
      } finally {
        lock.release();
      }
    }

    if (searchedFolders === 0) {
      const detail = lastError && lastError.message ? `: ${lastError.message}` : '.';
      throw new Error(`Could not search the mail server${detail}`);
    }

    // Fetch light metadata for server matches, then download only the newest ones.
    const byFolder = new Map();
    for (const candidate of candidates) {
      if (!byFolder.has(candidate.folderId)) {
        byFolder.set(candidate.folderId, {
          folderId: candidate.folderId,
          path: candidate.path,
          uidValidity: candidate.uidValidity,
          uids: [],
        });
      }
      byFolder.get(candidate.folderId).uids.push(candidate.uid);
    }
    const metas = [];
    for (const group of byFolder.values()) {
      let lock;
      try {
        lock = await client.getMailboxLock(group.path);
      } catch (error) {
        console.warn(`Daymail skipped search results in ${group.path}:`, error.message);
        continue;
      }
      try {
        const uidValidity =
          client.mailbox && client.mailbox.uidValidity != null
            ? client.mailbox.uidValidity.toString()
            : '';
        if (uidValidity && uidValidity !== group.uidValidity) continue;
        for await (const meta of client.fetch(
          group.uids.join(','),
          { uid: true, flags: true, internalDate: true, size: true },
          { uid: true },
        )) {
          metas.push({
            folderId: group.folderId,
            path: group.path,
            uidValidity: group.uidValidity,
            meta,
          });
        }
      } catch (error) {
        console.warn(`Daymail could not read search results in ${group.path}:`, error.message);
      } finally {
        lock.release();
      }
    }
    metas.sort(
      (a, b) =>
        new Date(b.meta.internalDate || 0).getTime() - new Date(a.meta.internalDate || 0).getTime(),
    );
    const chosen = metas.slice(0, SEARCH_FETCH_LIMIT);
    const chosenByFolder = new Map();
    for (const item of chosen) {
      if (!chosenByFolder.has(item.folderId)) {
        chosenByFolder.set(item.folderId, {
          folderId: item.folderId,
          path: item.path,
          uidValidity: item.uidValidity,
          metas: [],
        });
      }
      chosenByFolder.get(item.folderId).metas.push(item.meta);
    }
    const addedRecords = [];
    for (const group of chosenByFolder.values()) {
      let lock;
      try {
        lock = await client.getMailboxLock(group.path);
      } catch (error) {
        console.warn(`Daymail skipped saving search results in ${group.path}:`, error.message);
        continue;
      }
      try {
        const uidValidity =
          client.mailbox && client.mailbox.uidValidity != null
            ? client.mailbox.uidValidity.toString()
            : '';
        if (uidValidity && uidValidity !== group.uidValidity) continue;
        addedRecords.push(...(await storeNewMetas(client, cache, group, group.metas)));
      } finally {
        lock.release();
      }
    }
    await saveMailCache(account.id, cache);
    return cachedResult(addedRecords.map((record) => record.id));
  } finally {
    await closeImap(client);
  }
}

async function setFlagsUnlocked({ ids, read, starred, accountId }) {
  const account = requireAccount(accountId);
  const cache = await loadMailCache(account.id);
  const records = pickRecords(cache, ids);
  if (records.length === 0) return { ok: true };
  const client = await createImapClient(account);
  await client.connect();
  try {
    const groups = new Map();
    for (const record of records) {
      const path = record._loc?.path || pathForFolderId(record.folder, cache.folderMap || {});
      if (!path) throw new Error('The folder for this message is not known.');
      if (!groups.has(path)) groups.set(path, []);
      groups.get(path).push(record);
    }
    for (const [path, group] of groups) {
      const lock = await client.getMailboxLock(path);
      try {
        const items = await resolveUids(client, cache, group, path);
        const uidSet = items.map((item) => item.uid).join(',');
        if (typeof read === 'boolean') {
          if (read) await client.messageFlagsAdd(uidSet, ['\\Seen'], { uid: true });
          else await client.messageFlagsRemove(uidSet, ['\\Seen'], { uid: true });
        }
        if (typeof starred === 'boolean') {
          if (starred) await client.messageFlagsAdd(uidSet, ['\\Flagged'], { uid: true });
          else await client.messageFlagsRemove(uidSet, ['\\Flagged'], { uid: true });
        }
        let unreadDelta = 0;
        for (const { record } of items) {
          if (typeof read === 'boolean') {
            if (record.folder === 'inbox' && Boolean(record.read) !== read) {
              unreadDelta += read ? -1 : 1;
            }
            record.read = read;
          }
          if (typeof starred === 'boolean') record.starred = starred;
        }
        if (unreadDelta !== 0) adjustInboxUnread(cache, unreadDelta);
        await saveMailCache(account.id, cache);
      } finally {
        lock.release();
      }
    }
    return { ok: true };
  } finally {
    await closeImap(client);
  }
}

async function moveMessagesUnlocked({ ids, target, accountId }) {
  const account = requireAccount(accountId);
  const cache = await loadMailCache(account.id);
  const records = pickRecords(cache, ids);
  if (records.length === 0) return { folders: cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [] };
  const client = await createImapClient(account);
  await client.connect();
  try {
    const map = await refreshFolderMap(client, cache, account);
    const { path: destination } = await resolveTargetPath(client, cache, map, target, true);
    const groups = new Map();
    for (const record of records) {
      const path = record._loc?.path || pathForFolderId(record.folder, map);
      if (!path) throw new Error('The folder for this message is not known.');
      if (path === destination) {
        record.folder = folderIdForPath(destination, map);
        continue;
      }
      if (!groups.has(path)) groups.set(path, []);
      groups.get(path).push(record);
    }
    for (const [path, group] of groups) {
      const lock = await client.getMailboxLock(path);
      try {
        const items = await resolveUids(client, cache, group, path);
        const result = await client.messageMove(
          items.map((item) => item.uid).join(','),
          destination,
          { uid: true },
        );
        const uidValidity =
          result && result.uidValidity != null ? result.uidValidity.toString() : null;
        const uidMap = result && result.uidMap ? result.uidMap : null;
        const destinationFolder = folderIdForPath(destination, map);
        const sourceFolder = folderIdForPath(path, map);
        if (sourceFolder !== destinationFolder) {
          adjustFolderServerTotal(cache, sourceFolder, -items.length);
          adjustFolderServerTotal(cache, destinationFolder, items.length);
        }
        let unreadDelta = 0;
        for (const { record, uid } of items) {
          const mappedUid = uidMap ? uidMap.get(uid) : undefined;
          record._loc = {
            path: destination,
            uid: typeof mappedUid === 'number' ? mappedUid : null,
            uidValidity: typeof mappedUid === 'number' ? uidValidity : null,
          };
          const wasInbox = record.folder === 'inbox';
          const isInbox = destinationFolder === 'inbox';
          if (wasInbox !== isInbox && !record.read) unreadDelta += isInbox ? 1 : -1;
          record.folder = destinationFolder;
        }
        if (unreadDelta !== 0) adjustInboxUnread(cache, unreadDelta);
        await saveMailCache(account.id, cache);
      } finally {
        lock.release();
      }
    }
    await saveMailCache(account.id, cache);
    return { folders: foldersFromMap(map, cache) };
  } finally {
    await closeImap(client);
  }
}

async function removeTargetCopies(client, path, items) {
  const uids = items
    .map((item) => item.targetUid)
    .filter((uid) => typeof uid === 'number');
  if (uids.length === 0) return;
  try {
    const lock = await client.getMailboxLock(path);
    try {
      await client.messageDelete(uids.join(','), { uid: true });
    } finally {
      lock.release();
    }
  } catch (error) {
    console.warn('Daymail could not remove copied messages from the target account:', error.message);
  }
}

async function saveCrossAccountRecords({
  sourceId,
  sourceCache,
  targetId,
  targetCache,
  targetPath,
  targetFolderId,
  items,
}) {
  let sourceUnreadDelta = 0;
  let targetUnreadDelta = 0;
  for (const item of items) {
    const source = item.record;
    const body =
      (typeof source.body === 'string' && source.body) ||
      (await readEmailBody(sourceId, source.id));
    const bodyName = bodyCacheName(source.id);
    if (body && bodyName) await store.writeCacheFile(targetId, bodyName, body);
    delete sourceCache.emails[source.id];
    if (source.folder && source.folder !== 'starred') {
      adjustFolderServerTotal(sourceCache, source.folder, -1);
    }
    adjustFolderServerTotal(targetCache, targetFolderId, 1);
    if (source.folder === 'inbox' && !source.read) sourceUnreadDelta -= 1;
    const targetRecord = {
      ...source,
      folder: targetFolderId,
      read: item.read,
      starred: item.starred,
      _loc: {
        path: targetPath,
        uid: typeof item.targetUid === 'number' ? item.targetUid : null,
        uidValidity: item.targetUidValidity || null,
      },
    };
    targetCache.emails[targetRecord.id] = targetRecord;
    if (targetFolderId === 'inbox' && !targetRecord.read) targetUnreadDelta += 1;
  }
  if (sourceUnreadDelta !== 0) adjustInboxUnread(sourceCache, sourceUnreadDelta);
  if (targetUnreadDelta !== 0) adjustInboxUnread(targetCache, targetUnreadDelta);
  await saveMailCache(sourceId, sourceCache);
  await saveMailCache(targetId, targetCache);
}

async function moveMessagesBetweenAccountsUnlocked({
  sourceAccountId,
  targetAccountId,
  ids,
  target,
} = {}) {
  const sourceId = typeof sourceAccountId === 'string' ? sourceAccountId : '';
  const targetId = typeof targetAccountId === 'string' ? targetAccountId : '';
  if (!sourceId || !targetId) throw new Error('Choose a source and target account.');
  if (sourceId === targetId) throw new Error('Choose another account for this move.');
  if (target === 'starred') throw new Error('Choose a real folder for this action.');
  const sourceAccount = store.getFullAccount(sourceId);
  if (!sourceAccount) throw new Error('The source account is no longer connected.');
  const targetAccount = store.getFullAccount(targetId);
  if (!targetAccount) throw new Error('The target account is no longer connected.');
  const sourceCache = await loadMailCache(sourceId);
  const targetCache = await loadMailCache(targetId);
  const records = pickRecords(sourceCache, ids);
  if (records.length === 0) {
    return { folders: sourceCache.folderMap ? foldersFromMap(sourceCache.folderMap, sourceCache) : [] };
  }
  const sourceClient = await createImapClient(sourceAccount);
  const targetClient = await createImapClient(targetAccount);
  try {
    await sourceClient.connect();
    await targetClient.connect();
    const sourceMap = await refreshFolderMap(sourceClient, sourceCache, sourceAccount);
    const targetMap = await refreshFolderMap(targetClient, targetCache, targetAccount);
    const { path: targetPath } = await resolveTargetPath(
      targetClient,
      targetCache,
      targetMap,
      target,
      true,
    );
    const targetFolderId = folderIdForPath(targetPath, targetMap);

    const sourceGroups = new Map();
    for (const record of records) {
      const path = record._loc?.path || pathForFolderId(record.folder, sourceMap);
      if (!path) throw new Error('The folder for this message is not known.');
      if (!sourceGroups.has(path)) sourceGroups.set(path, []);
      sourceGroups.get(path).push(record);
    }

    const prepared = [];
    for (const [path, group] of sourceGroups) {
      const lock = await sourceClient.getMailboxLock(path);
      try {
        const items = await resolveUids(sourceClient, sourceCache, group, path);
        for (const { record, uid } of items) {
          const message = await sourceClient.fetchOne(
            String(uid),
            { source: true, flags: true },
            { uid: true },
          );
          if (!message || !message.source) {
            throw new Error(
              `The message "${record.subject || 'Untitled'}" is no longer on the server. Sync the mailbox and try again.`,
            );
          }
          const flags = message.flags instanceof Set ? message.flags : new Set();
          const read = flags.has('\\Seen');
          const starred = flags.has('\\Flagged');
          const appendFlags = [];
          if (read) appendFlags.push('\\Seen');
          if (starred) appendFlags.push('\\Flagged');
          if (flags.has('\\Answered')) appendFlags.push('\\Answered');
          if (targetFolderId === 'drafts') appendFlags.push('\\Draft');
          prepared.push({
            record,
            sourcePath: path,
            sourceUid: uid,
            raw: message.source,
            flags: appendFlags,
            read,
            starred,
          });
        }
      } finally {
        lock.release();
      }
    }

    const appended = [];
    try {
      for (const item of prepared) {
        const result = await appendRaw(targetClient, targetPath, item.raw, item.flags);
        let targetUid = result.uid;
        let targetUidValidity = result.uidValidity;
        if (targetUid == null) {
          const messageId = item.record._messageId;
          if (messageId) {
            const found = await findUidByMessageId(targetClient, targetPath, messageId);
            if (found) {
              targetUid = found.uid;
              targetUidValidity = found.uidValidity;
            }
          }
        }
        appended.push({ ...item, targetUid, targetUidValidity });
      }
    } catch (error) {
      await removeTargetCopies(targetClient, targetPath, appended);
      throw error;
    }

    const moved = [];
    try {
      for (const path of sourceGroups.keys()) {
        const items = appended.filter((item) => item.sourcePath === path);
        if (items.length === 0) continue;
        const lock = await sourceClient.getMailboxLock(path);
        try {
          await sourceClient.messageDelete(
            items.map((item) => item.sourceUid).join(','),
            { uid: true },
          );
        } finally {
          lock.release();
        }
        moved.push(...items);
      }
    } catch (error) {
      const movedIds = new Set(moved.map((item) => item.record.id));
      const notMoved = appended.filter((item) => !movedIds.has(item.record.id));
      await removeTargetCopies(targetClient, targetPath, notMoved);
      if (moved.length > 0) {
        await saveCrossAccountRecords({
          sourceId,
          sourceCache,
          targetId,
          targetCache,
          targetPath,
          targetFolderId,
          items: moved,
        });
        const remaining = appended.length - moved.length;
        throw new Error(
          `${moved.length} ${moved.length === 1 ? 'message was' : 'messages were'} moved, but ${remaining} could not be moved. Sync both accounts to check.`,
        );
      }
      throw error;
    }

    await saveCrossAccountRecords({
      sourceId,
      sourceCache,
      targetId,
      targetCache,
      targetPath,
      targetFolderId,
      items: appended,
    });
    return {
      folders: foldersFromMap(sourceMap, sourceCache),
      targetFolders: foldersFromMap(targetMap, targetCache),
    };
  } finally {
    await closeImap(targetClient);
    await closeImap(sourceClient);
  }
}

async function deleteMessagesUnlocked({ ids, permanent, accountId }) {
  if (!permanent) return moveMessagesUnlocked({ ids, target: 'trash', accountId });
  const account = requireAccount(accountId);
  const cache = await loadMailCache(account.id);
  const records = pickRecords(cache, ids);
  if (records.length === 0) return { folders: cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [] };
  const client = await createImapClient(account);
  await client.connect();
  try {
    const map = await refreshFolderMap(client, cache, account);
    const groups = new Map();
    for (const record of records) {
      const path = record._loc?.path || pathForFolderId(record.folder, map);
      if (!path) throw new Error('The folder for this message is not known.');
      if (!groups.has(path)) groups.set(path, []);
      groups.get(path).push(record);
    }
    for (const [path, group] of groups) {
      const lock = await client.getMailboxLock(path);
      try {
        const items = await resolveUids(client, cache, group, path);
        await client.messageDelete(items.map((item) => item.uid).join(','), { uid: true });
        adjustFolderServerTotal(cache, folderIdForPath(path, map), -items.length);
        let unreadDelta = 0;
        for (const { record } of items) {
          if (record.folder === 'inbox' && !record.read) unreadDelta -= 1;
          delete cache.emails[record.id];
        }
        if (unreadDelta !== 0) adjustInboxUnread(cache, unreadDelta);
        await saveMailCache(account.id, cache);
      } finally {
        lock.release();
      }
    }
    return { folders: foldersFromMap(map, cache) };
  } finally {
    await closeImap(client);
  }
}

async function emptyFolderUnlocked(accountId, folderId) {
  const account =
    typeof accountId === 'string' && accountId ? store.getFullAccount(accountId) : null;
  if (!account) {
    throw new Error(accountId ? 'That account is no longer connected.' : 'Connect an email account first.');
  }
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const map = await refreshFolderMap(client, cache, account);
    const folderPath =
      folderId === 'trash' ? map.trash || null : folderId === 'spam' ? map.spam || null : null;
    let emptied = 0;
    if (folderPath) {
      const lock = await client.getMailboxLock(folderPath);
      try {
        const mailbox = client.mailbox;
        const uidValidity =
          mailbox && mailbox.uidValidity != null ? mailbox.uidValidity.toString() : '';
        const found =
          mailbox && mailbox.exists > 0
            ? await client.search({ all: true }, { uid: true })
            : [];
        const uids = Array.isArray(found)
          ? found.filter((uid) => typeof uid === 'number')
          : [];
        for (let index = 0; index < uids.length; index += 500) {
          const chunk = uids.slice(index, index + 500);
          await client.messageDelete(chunk.join(','), { uid: true });
          emptied += chunk.length;
        }
        cache.folderState[folderId] = {
          uidValidity,
          cursorUid: null,
          windowMinUid: null,
          windowMaxUid: null,
          hasOlder: false,
          serverTotal: 0,
        };
      } finally {
        lock.release();
      }
    } else {
      delete cache.folderState[folderId];
    }
    for (const [id, record] of Object.entries(cache.emails)) {
      if (!record) continue;
      if (
        record.folder === folderId ||
        (folderPath && record._loc && record._loc.path === folderPath)
      ) {
        delete cache.emails[id];
      }
    }
    await saveMailCache(account.id, cache);
    return { emptied, folders: foldersFromMap(map, cache) };
  } finally {
    await closeImap(client);
  }
}

async function emptyTrashUnlocked(accountId) {
  return emptyFolderUnlocked(accountId, 'trash');
}

async function emptySpamUnlocked(accountId) {
  return emptyFolderUnlocked(accountId, 'spam');
}

async function getSourceUnlocked(payload) {
  const emailId =
    payload && typeof payload.emailId === 'string' && payload.emailId.trim()
      ? payload.emailId.trim()
      : '';
  if (!emailId) throw new Error('Choose a message to view its source.');
  const account = requireAccount(payload && payload.accountId);
  const cache = await loadMailCache(account.id);
  const record = cache.emails[emailId];
  if (!record) throw new Error('This message is no longer available. Sync the mailbox.');
  const path = record._loc?.path || pathForFolderId(record.folder, cache.folderMap || {});
  if (!path) throw new Error('The folder for this message is not known.');
  const client = await createImapClient(account);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(path);
    try {
      const items = await resolveUids(client, cache, [record], path);
      const message = await client.fetchOne(String(items[0].uid), { source: true }, { uid: true });
      if (!message || !message.source) {
        throw new Error('This message is no longer on the mail server.');
      }
      const source = Buffer.isBuffer(message.source)
        ? message.source.toString('utf8')
        : String(message.source);
      await saveMailCache(account.id, cache);
      return { source };
    } finally {
      lock.release();
    }
  } finally {
    await closeImap(client);
  }
}

async function downloadAttachmentUnlocked({ emailId, attachmentId, accountId }) {
  const account = requireAccount(accountId);
  const cache = await loadMailCache(account.id);
  const record = cache.emails[emailId];
  if (!record) throw new Error('This message is no longer available. Sync the mailbox.');
  const path = record._loc?.path || pathForFolderId(record.folder, cache.folderMap || {});
  if (!path) throw new Error('The folder for this message is not known.');
  const client = await createImapClient(account);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(path);
    try {
      const items = await resolveUids(client, cache, [record], path);
      const message = await client.fetchOne(String(items[0].uid), { source: true }, { uid: true });
      if (!message || !message.source) throw new Error('This message is no longer on the server.');
      const parsed = await simpleParser(message.source, { keepCidLinks: true });
      const index = Number.parseInt(String(attachmentId || '').replace(/^att-/, ''), 10);
      const attachment = Number.isFinite(index) ? parsed.attachments[index] : null;
      if (!attachment || !attachment.content) {
        throw new Error('That attachment is no longer part of this message.');
      }
      const mime = attachment.contentType || 'application/octet-stream';
      return {
        attachment: {
          id: attachmentId,
          name: attachment.filename || `attachment-${index + 1}`,
          size: attachment.size || attachment.content.length,
          mime,
          dataUrl: `data:${mime};base64,${attachment.content.toString('base64')}`,
        },
      };
    } finally {
      lock.release();
    }
  } finally {
    await closeImap(client);
  }
}

// ---------------------------------------------------------------------------
// Sending and drafts
// ---------------------------------------------------------------------------

async function sendMailUnlocked(payload) {
  const account = requireAccount(payload && payload.accountId);
  const cache = await loadMailCache(account.id);
  const recipients = [...(payload.to || []), ...(payload.cc || []), ...(payload.bcc || [])]
    .map((contact) => contact && contact.email)
    .filter(Boolean);
  if (recipients.length === 0) throw new Error('Add at least one recipient before sending.');

  let client = null;
  let connected = false;
  const missingAttachmentData = hasMissingAttachmentData(payload);
  try {
    client = await createImapClient(account);
    try {
      await client.connect();
      connected = true;
    } catch (error) {
      if (missingAttachmentData) throw error;
      await closeImap(client);
      client = null;
    }

    const messageId = generateMessageId(account);
    const { raw } = await buildRawMessage(account, payload, {
      includeBcc: false,
      messageId,
      client: connected ? client : null,
    });

    const transporter = await createSmtpTransport(account);
    try {
      await transporter.sendMail({
        envelope: { from: account.email, to: recipients },
        raw,
      });
    } finally {
      transporter.close();
    }

    let warning = null;
    let sentEmail = null;
    let folders = cache.folderMap ? foldersFromMap(cache.folderMap, cache) : [];
    try {
      if (!connected) {
        client = await createImapClient(account);
        await client.connect();
        connected = true;
      }
      const map = await refreshFolderMap(client, cache, account);
      folders = foldersFromMap(map, cache);
      const { path: sentPath } = await resolveTargetPath(client, cache, map, 'sent', true);
      folders = foldersFromMap(map, cache);
      const appended = await appendRaw(client, sentPath, raw, ['\\Seen']);
      adjustFolderServerTotal(cache, 'sent', 1);
      let uid = appended.uid;
      let uidValidity = appended.uidValidity;
      if (uid == null) {
        const found = await findUidByMessageId(client, sentPath, messageId);
        if (found) {
          uid = found.uid;
          uidValidity = found.uidValidity;
        }
      }
      let record;
      try {
        record = await buildRecordFromSource(raw, {
          folderId: 'sent',
          path: sentPath,
          uid,
          uidValidity,
          read: true,
          starred: false,
          messageId,
        });
      } catch (error) {
        console.warn('Daymail could not parse the sent message:', error.message);
      }
      if (payload.draftId) {
        const draft = cache.emails[payload.draftId];
        if (draft) {
          try {
            await deleteRecordOnServer(client, cache, draft);
            adjustFolderServerTotal(cache, draft.folder, -1);
          } catch (error) {
            console.warn('Daymail could not remove the sent draft:', error.message);
          }
          delete cache.emails[draft.id];
        }
      }
      if (record) {
        cache.emails[record.id] = record;
        sentEmail = toUiEmail(record);
      }
      await saveMailCache(account.id, cache);
      folders = foldersFromMap(map, cache);
    } catch (error) {
      warning = `The message was sent, but it could not be saved to the Sent folder. ${error && error.message ? error.message : ''}`.trim();
      console.warn('Daymail could not save the sent copy:', error.message);
    }
    return { sentEmail, warning, folders };
  } finally {
    if (connected) await closeImap(client);
  }
}

async function sendAutoReplyUnlocked(accountId, reply) {
  const account = requireAccount(accountId);
  const to = String(reply && reply.to ? reply.to : '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!to || !to.includes('@')) throw new Error('The auto-reply address is not valid.');
  const rawHtml = String(reply && reply.html ? reply.html : '').trim();
  const text =
    String(reply && reply.text ? reply.text : '').trim() || (rawHtml ? htmlToText(rawHtml) : '');
  if (!text) throw new Error('The out-of-office message is empty.');
  const subject =
    String(reply && reply.subject ? reply.subject : '')
      .replace(/[\r\n]+/g, ' ')
      .trim() || 'Out of office';
  const inReplyTo = String(reply && reply.inReplyTo ? reply.inReplyTo : '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const toName = String(reply && reply.toName ? reply.toName : '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const messageId = generateMessageId(account);
  const builder = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'unix',
  });
  const headers = {
    'Auto-Submitted': 'auto-replied',
    'X-Auto-Response-Suppress': 'All',
    ...(inReplyTo ? { 'In-Reply-To': inReplyTo, References: inReplyTo } : {}),
  };
  const info = await builder.sendMail({
    from: { name: account.name || account.email, address: account.email },
    to: [{ name: toName, address: to }],
    subject,
    text,
    html: rawHtml || textToHtml(text),
    messageId,
    headers,
  });
  const transporter = await createSmtpTransport(account);
  try {
    await transporter.sendMail({
      envelope: { from: account.email, to: [to] },
      raw: info.message,
    });
  } finally {
    transporter.close();
  }
  return { to, subject };
}

async function saveDraftUnlocked(payload) {
  const account = requireAccount(payload && payload.accountId);
  const cache = await loadMailCache(account.id);
  const client = await createImapClient(account);
  await client.connect();
  try {
    const map = await refreshFolderMap(client, cache, account);
    const { path: draftsPath } = await resolveTargetPath(client, cache, map, 'drafts', true);
    const messageId = generateMessageId(account);
    const { raw } = await buildRawMessage(account, payload, {
      includeBcc: true,
      messageId,
      client,
    });
    const oldRecord = payload.draftId ? cache.emails[payload.draftId] : null;

    const appended = await appendRaw(client, draftsPath, raw, ['\\Draft', '\\Seen']);
    adjustFolderServerTotal(cache, 'drafts', 1);
    let uid = appended.uid;
    let uidValidity = appended.uidValidity;
    if (uid == null) {
      const found = await findUidByMessageId(client, draftsPath, messageId);
      if (found) {
        uid = found.uid;
        uidValidity = found.uidValidity;
      }
    }

    if (oldRecord) {
      try {
        await deleteRecordOnServer(client, cache, oldRecord);
        adjustFolderServerTotal(cache, oldRecord.folder, -1);
      } catch (error) {
        console.warn('Daymail could not remove the old draft:', error.message);
      }
      delete cache.emails[oldRecord.id];
    }

    const record = await buildRecordFromSource(raw, {
      id: oldRecord ? oldRecord.id : undefined,
      folderId: 'drafts',
      path: draftsPath,
      uid,
      uidValidity,
      read: true,
      starred: oldRecord ? Boolean(oldRecord.starred) : false,
      messageId,
    });
    record.timestamp = new Date().toISOString();
    cache.emails[record.id] = record;
    await saveMailCache(account.id, cache);
    return { email: toUiEmail(record), folders: foldersFromMap(cache.folderMap, cache) };
  } finally {
    await closeImap(client);
  }
}

// ---------------------------------------------------------------------------
// Connection tests
// ---------------------------------------------------------------------------

async function testImapConnection(config) {
  const client = await createImapClient(config);
  await client.connect();
  try {
    const list = await client.list();
    return `${list.length} ${list.length === 1 ? 'folder' : 'folders'} found`;
  } finally {
    await closeImap(client);
  }
}

async function testSmtpConnection(config) {
  const transporter = await createSmtpTransport(config);
  try {
    await transporter.verify();
    return 'Connection and sign-in work';
  } finally {
    transporter.close();
  }
}

module.exports = {
  syncMail: (accountId) => {
    const id = accountId || store.getActiveId();
    return exclusive(id, () => {
      const account = requireAccount(id);
      return syncMailUnlocked(account);
    });
  },
  syncMailFor: (accountId) =>
    exclusive(accountId, () => {
      const account = store.getFullAccount(accountId);
      if (!account) throw new Error('That account is no longer connected.');
      return syncMailUnlocked(account);
    }),
  getCachedMail,
  getCachedFolders,
  getFolderChoices,
  getSyncFolderChoices,
  getUnreadCount,
  getFolderCounts,
  getEmailBody: (payload) => getEmailBodyUnlocked(payload || {}),
  loadOlder: (payload) => queueMailTask(loadOlderUnlocked, payload),
  search: (payload) => queueMailTask(searchMailUnlocked, payload),
  setFlags: (payload) => queueMailTask(setFlagsUnlocked, payload),
  createFolder: (payload) => queueMailTask(createFolderUnlocked, payload),
  renameFolder: (payload) => queueMailTask(renameFolderUnlocked, payload),
  moveFolder: (payload) => queueMailTask(moveFolderUnlocked, payload),
  deleteFolder: (payload) => queueMailTask(deleteFolderUnlocked, payload),
  moveMessages: (payload) => queueMailTask(moveMessagesUnlocked, payload),
  moveMessagesBetweenAccounts: (payload) => {
    const sourceId = (payload && payload.sourceAccountId) || store.getActiveId();
    const targetId = (payload && payload.targetAccountId) || store.getActiveId();
    return exclusive([sourceId, targetId], () =>
      moveMessagesBetweenAccountsUnlocked(payload || {}),
    );
  },
  deleteMessages: (payload) => queueMailTask(deleteMessagesUnlocked, payload),
  emptyTrashFor: (accountId) => {
    const id = accountId || store.getActiveId();
    return exclusive(id, () => emptyTrashUnlocked(id));
  },
  emptySpamFor: (accountId) => {
    const id = accountId || store.getActiveId();
    return exclusive(id, () => emptySpamUnlocked(id));
  },
  getSource: (payload) => queueMailTask(getSourceUnlocked, payload),
  downloadAttachment: (payload) => queueMailTask(downloadAttachmentUnlocked, payload),
  sendMail: (payload) => queueMailTask(sendMailUnlocked, payload),
  sendAutoReply: (accountId, reply) =>
    exclusive(accountId, () => sendAutoReplyUnlocked(accountId, reply)),
  saveDraft: (payload) => queueMailTask(saveDraftUnlocked, payload),
  testImapConnection,
  testSmtpConnection,
  createImapClient,
  closeImap,
};
