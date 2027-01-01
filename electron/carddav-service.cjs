'use strict';

const { DAVClient } = require('tsdav');
const store = require('./account-store.cjs');
const oauth = require('./oauth-service.cjs');
const { resolveServerCredentials } = require('./account-config.cjs');
const {
  createDavFetch,
  normalizedDavUrl,
  parseSyncCollectionResponses,
} = require('./caldav-service.cjs');
const { createAccountQueue } = require('./account-queue.cjs');

const MICROSOFT_GRAPH_CONTACTS_URL = 'https://graph.microsoft.com/v1.0/me/contacts';
const MICROSOFT_GRAPH_CONTACT_FOLDERS_URL =
  'https://graph.microsoft.com/v1.0/me/contactFolders';

const exclusive = createAccountQueue();

function requireCarddavAccount(account) {
  if (!account) throw new Error('Connect an email account first.');
  if (!account.carddav || !account.carddav.url) {
    throw new Error('Add a CardDAV address in Account settings first.');
  }
  return account;
}

async function loadContactsCache(accountId) {
  const cache = await store.readCacheAsync(accountId, 'contacts.json', null);
  if (!cache || typeof cache !== 'object') return { addressBooks: [], contacts: [], bookCards: {} };
  if (!Array.isArray(cache.addressBooks)) cache.addressBooks = [];
  if (!Array.isArray(cache.contacts)) cache.contacts = [];
  if (!cache.bookCards || typeof cache.bookCards !== 'object') cache.bookCards = {};
  return cache;
}

async function saveContactsCache(accountId, cache) {
  await store.writeCacheAsync(accountId, 'contacts.json', cache);
}

async function connectCardDav(account) {
  const useOAuth = account.auth === 'oauth';
  if (useOAuth && account.provider !== 'google') {
    throw new Error('The address book is not available with Microsoft sign-in.');
  }
  const credentials = useOAuth
    ? { accessToken: await oauth.getAccessToken(account) }
    : (() => {
        const signIn = resolveServerCredentials(account, 'carddav');
        return { username: signIn.username, password: signIn.password };
      })();
  const client = new DAVClient({
    serverUrl: account.carddav.url,
    credentials,
    authMethod: useOAuth ? 'Bearer' : 'Basic',
    defaultAccountType: 'carddav',
    fetch: createDavFetch(Boolean(account.allowSelfSigned), 'address book'),
  });
  try {
    await client.login();
  } catch (error) {
    const raw = String((error && error.message) || '');
    if (useOAuth && /401|403|invalid credentials|cannot find principalUrl|unauthorized|forbidden/i.test(raw)) {
      throw new Error(
        'Google Contacts did not accept the sign-in. Open Account settings and sign in again with Google. If using a custom Google Cloud project, turn on the CardDAV API.',
      );
    }
    throw error;
  }
  return client;
}

function addressBookName(book) {
  const name = book && book.displayName && String(book.displayName).trim();
  if (name) return name;
  try {
    const tail = new URL(book.url).pathname.replace(/\/+$/, '').split('/').pop();
    return tail ? decodeURIComponent(tail) : 'Address Book';
  } catch {
    return 'Address Book';
  }
}

function toStoredAddressBook(book) {
  return {
    url: book.url,
    displayName: book.displayName || '',
    ctag: book.ctag || '',
    syncToken: book.syncToken || '',
    reports: Array.isArray(book.reports) ? book.reports : [],
  };
}

function decodeQuotedPrintable(text, charset) {
  const input = String(text).replace(/=\r?\n/g, '');
  const bytes = [];
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '=' && /^[0-9A-Fa-f]{2}$/.test(input.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(input.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      for (const byte of Buffer.from(char, 'utf8')) bytes.push(byte);
    }
  }
  const buffer = Buffer.from(bytes);
  if (charset) {
    try {
      return new TextDecoder(charset).decode(buffer);
    } catch {
      // Use UTF-8 when the charset is unknown.
    }
  }
  return buffer.toString('utf8');
}

function decodeVcardValue(value, params = '') {
  let decoded = String(value || '');
  const charsetMatch = String(params).match(/CHARSET=([^;:]+)/i);
  if (/ENCODING=QUOTED-PRINTABLE/i.test(params)) {
    decoded = decodeQuotedPrintable(decoded, charsetMatch ? charsetMatch[1].replace(/^"|"$/g, '') : '');
  }
  // One pass, so an escaped backslash before "n" does not become a line break.
  return decoded
    .replace(/\\([nN,;\\])/g, (_match, char) => (/n/i.test(char) ? '\n' : char))
    .trim();
}

function splitVcardStructured(value) {
  const parts = [];
  let current = '';
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === '\\' && index + 1 < value.length) {
      current += char + value[index + 1];
      index += 1;
    } else if (char === ';') {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

function parseVCardBlock(lines) {
  let fn = '';
  let structuredName = '';
  let org = '';
  const emails = [];

  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    const rawValue = line.slice(colon + 1);
    const semicolon = head.indexOf(';');
    let name = semicolon >= 0 ? head.slice(0, semicolon) : head;
    const params = semicolon >= 0 ? head.slice(semicolon + 1) : '';
    name = name.split('.').pop().toUpperCase();

    if (name === 'FN') {
      fn = decodeVcardValue(rawValue, params);
    } else if (name === 'N') {
      const parts = splitVcardStructured(rawValue).map((part) =>
        decodeVcardValue(part, params),
      );
      const [family = '', given = '', additional = '', prefix = '', suffix = ''] = parts;
      structuredName = [prefix, given, additional, family, suffix]
        .map((part) => part.trim())
        .filter(Boolean)
        .join(' ');
    } else if (name === 'ORG') {
      const parts = splitVcardStructured(rawValue).map((part) =>
        decodeVcardValue(part, params),
      );
      org = parts.filter(Boolean).join(', ');
    } else if (name === 'EMAIL') {
      const email = decodeVcardValue(rawValue, params).trim();
      if (/^[^@\s]+@[^@\s]+$/.test(email)) emails.push(email);
    }
  }

  const name = fn || structuredName || org || '';
  return emails.map((email) => ({ name: name || email, email }));
}

function parseVCards(data) {
  if (typeof data !== 'string' || !data.trim()) return [];
  const lines = data
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
  const contacts = [];
  let inCard = false;
  let block = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      inCard = true;
      block = [];
      continue;
    }
    if (/^END:VCARD$/i.test(trimmed)) {
      if (inCard) contacts.push(...parseVCardBlock(block));
      inCard = false;
      block = [];
      continue;
    }
    if (inCard) block.push(line);
  }
  return contacts;
}

function sortContacts(contacts) {
  return contacts.slice().sort((a, b) => {
    const nameCompare = (a.name || a.email).localeCompare(b.name || b.email, undefined, {
      sensitivity: 'base',
    });
    if (nameCompare !== 0) return nameCompare;
    return a.email.localeCompare(b.email, undefined, { sensitivity: 'base' });
  });
}

function addContact(byEmail, contacts, contact) {
  const email = String((contact && contact.email) || '').trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return;
  const key = email.toLowerCase();
  const name = String((contact && contact.name) || '').trim() || email;
  const existing = byEmail.get(key);
  if (!existing) {
    const added = { name, email };
    byEmail.set(key, added);
    contacts.push(added);
  } else if ((!existing.name || existing.name === existing.email) && name !== email) {
    existing.name = name;
  }
}

function graphFetch(url, accessToken) {
  return fetch(url, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(30000),
  });
}

async function requestGraph(url, accessToken) {
  let response;
  try {
    response = await graphFetch(url, accessToken);
  } catch {
    throw new Error('Could not reach Microsoft Contacts. Check the internet connection and try again.');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        'Microsoft Contacts did not accept the sign-in. Open Account settings and sign in again with Microsoft.',
      );
    }
    const detail =
      data && data.error && data.error.message
        ? ` ${String(data.error.message).slice(0, 180)}`
        : '';
    throw new Error(`Microsoft Contacts returned an error (${response.status}).${detail}`);
  }
  return data;
}

async function fetchGraphPages(url, accessToken) {
  const items = [];
  const seen = new Set();
  let deltaLink = '';
  let next = url;
  for (let page = 0; next; page += 1) {
    if (page >= 1000) throw new Error('Microsoft Contacts returned too many pages.');
    if (seen.has(next)) throw new Error('Microsoft Contacts returned a repeating page address.');
    if (!next.startsWith('https://graph.microsoft.com/v1.0/')) {
      throw new Error('Microsoft Contacts returned an unexpected page address.');
    }
    seen.add(next);
    const data = await requestGraph(next, accessToken);
    if (Array.isArray(data.value)) items.push(...data.value);
    if (
      typeof data['@odata.deltaLink'] === 'string' &&
      data['@odata.deltaLink'].startsWith('https://graph.microsoft.com/v1.0/')
    ) {
      deltaLink = data['@odata.deltaLink'];
    }
    next = typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : '';
  }
  return { items, deltaLink };
}

function graphItemContacts(item) {
  if (!item || typeof item !== 'object') return [];
  const displayName = typeof item.displayName === 'string' ? item.displayName.trim() : '';
  const emails = Array.isArray(item.emailAddresses) ? item.emailAddresses : [];
  const out = [];
  for (const entry of emails) {
    if (!entry || typeof entry !== 'object') continue;
    const address = typeof entry.address === 'string' ? entry.address.trim() : '';
    const entryName = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!address) continue;
    out.push({ name: displayName || entryName || address, email: address });
  }
  return out;
}

function applyGraphItems(items, baseCards) {
  const cards = { ...baseCards };
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const key = typeof item.id === 'string' ? item.id : '';
    if (!key) continue;
    if (item['@removed']) delete cards[key];
    else cards[key] = graphItemContacts(item);
  }
  return cards;
}

async function fetchGraphCollection(baseUrl, accessToken, previousBook, previousCards) {
  const previousToken = previousBook && typeof previousBook.syncToken === 'string' ? previousBook.syncToken : '';
  const hasPreviousCards = Boolean(
    previousCards && typeof previousCards === 'object' && !Array.isArray(previousCards),
  );
  if (previousToken && hasPreviousCards) {
    try {
      const result = await fetchGraphPages(previousToken, accessToken);
      return {
        cards: applyGraphItems(result.items, previousCards),
        syncToken: result.deltaLink || previousToken,
      };
    } catch (error) {
      console.warn(
        'Daymail will reload Microsoft contacts after an incremental sync error:',
        error && error.message,
      );
    }
  }
  // First sync, or an expired delta token: read the full list and get a new token.
  const result = await fetchGraphPages(
    `${baseUrl}/delta?$select=displayName,emailAddresses`,
    accessToken,
  );
  return { cards: applyGraphItems(result.items, {}), syncToken: result.deltaLink || '' };
}

async function fetchMicrosoftContacts(account, previousCache = null) {
  const accessToken = await oauth.getAccessToken(account, 'contacts');
  const contacts = [];
  const byEmail = new Map();
  const addressBooks = [];
  const bookCards = {};
  const previousBooks = new Map(
    ((previousCache && previousCache.addressBooks) || [])
      .filter((book) => book && book.url)
      .map((book) => [book.url, book]),
  );
  const previousBookCards = (previousCache && previousCache.bookCards) || {};

  const storeCollection = (book, cards) => {
    bookCards[book.url] = cards;
    for (const entries of Object.values(cards)) {
      for (const contact of entries) addContact(byEmail, contacts, contact);
    }
    addressBooks.push(book);
  };
  const addCollection = async (baseUrl, displayName) => {
    const result = await fetchGraphCollection(
      baseUrl,
      accessToken,
      previousBooks.get(baseUrl),
      previousBookCards[baseUrl],
    );
    storeCollection(
      { url: baseUrl, displayName, ctag: '', syncToken: result.syncToken || '' },
      result.cards,
    );
  };
  // A folder that cannot be read right now keeps its contacts from the last sync.
  const keepPreviousCollection = (baseUrl) => {
    const book = previousBooks.get(baseUrl);
    const cards = previousBookCards[baseUrl];
    if (book && cards) storeCollection(book, cards);
  };

  await addCollection(MICROSOFT_GRAPH_CONTACTS_URL, 'Microsoft Contacts');

  let folders = [];
  try {
    folders = (
      await fetchGraphPages(
        `${MICROSOFT_GRAPH_CONTACT_FOLDERS_URL}?$select=displayName&$top=100`,
        accessToken,
      )
    ).items;
  } catch (error) {
    console.warn('Daymail could not list Microsoft contact folders:', error && error.message);
    for (const url of previousBooks.keys()) {
      if (url !== MICROSOFT_GRAPH_CONTACTS_URL) keepPreviousCollection(url);
    }
  }
  for (const folder of folders) {
    if (!folder || typeof folder !== 'object' || typeof folder.id !== 'string' || !folder.id) {
      continue;
    }
    const folderUrl = `${MICROSOFT_GRAPH_CONTACT_FOLDERS_URL}/${encodeURIComponent(folder.id)}/contacts`;
    try {
      await addCollection(
        folderUrl,
        typeof folder.displayName === 'string' && folder.displayName.trim()
          ? folder.displayName.trim()
          : 'Contacts',
      );
    } catch (error) {
      console.warn(
        `Daymail could not load Microsoft contact folder ${folder.displayName || folder.id}:`,
        error && error.message,
      );
      keepPreviousCollection(folderUrl);
    }
  }
  return { addressBooks, contacts: sortContacts(contacts), bookCards };
}

async function syncBookCards(client, book, previousBook, previousCards) {
  const responses = await client.syncCollection({
    url: book.url,
    props: { 'd:getetag': {} },
    syncLevel: 1,
    syncToken: previousBook.syncToken,
  });
  const { changed, deleted, syncToken } = parseSyncCollectionResponses(responses, book.url);
  const cards = { ...previousCards };
  for (const url of [...changed, ...deleted]) {
    delete cards[normalizedDavUrl(url, book.url)];
  }
  if (changed.length > 0) {
    const fetched = await client.fetchVCards({ addressBook: book, objectUrls: changed });
    for (const card of fetched || []) {
      if (!card || typeof card.url !== 'string' || typeof card.data !== 'string') continue;
      cards[normalizedDavUrl(card.url, book.url)] = card.data;
    }
  }
  return { cards, syncToken: syncToken || previousBook.syncToken || '' };
}

async function fetchAllContacts(client, account, previousCache = null) {
  const rawBooks = await client.fetchAddressBooks();
  let books = (rawBooks || []).filter((book) => book && book.url).map(toStoredAddressBook);
  if (
    books.length === 0 &&
    account &&
    account.auth === 'oauth' &&
    account.provider === 'google' &&
    account.email
  ) {
    // Google can omit the address book marker from its home listing. Fall back
    // to the default address book for the signed-in Google account.
    books = [
      {
        url: `https://www.googleapis.com/carddav/v1/principals/${encodeURIComponent(
          account.email,
        )}/lists/default/`,
        displayName: 'Google Contacts',
        ctag: '',
        syncToken: '',
        reports: [],
      },
    ];
  }
  const previousBooks = new Map(
    ((previousCache && previousCache.addressBooks) || [])
      .filter((book) => book && book.url)
      .map((book) => [book.url, book]),
  );
  const previousBookCards = (previousCache && previousCache.bookCards) || {};
  const nextBooks = [];
  const nextBookCards = {};
  const contacts = [];
  const byEmail = new Map();
  let failures = 0;
  let firstError = null;

  const storeBook = (book, cards) => {
    nextBooks.push(book);
    nextBookCards[book.url] = cards;
    for (const data of Object.values(cards)) {
      for (const contact of parseVCards(data)) addContact(byEmail, contacts, contact);
    }
  };

  for (const book of books) {
    const previousBook = previousBooks.get(book.url);
    const previousCards = previousBookCards[book.url];
    const hasPreviousCards = Boolean(
      previousCards && typeof previousCards === 'object' && !Array.isArray(previousCards),
    );
    try {
      let cards = null;
      let syncToken = book.syncToken || (previousBook && previousBook.syncToken) || '';
      if (
        previousBook &&
        book.ctag &&
        previousBook.ctag &&
        book.ctag === previousBook.ctag &&
        hasPreviousCards
      ) {
        cards = previousCards;
      } else {
        if (
          previousBook &&
          // Without a token the server lists what exists, not what was deleted.
          previousBook.syncToken &&
          hasPreviousCards &&
          Array.isArray(book.reports) &&
          book.reports.includes('syncCollection')
        ) {
          try {
            const delta = await syncBookCards(client, book, previousBook, previousCards);
            cards = delta.cards;
            syncToken = delta.syncToken;
          } catch (error) {
            syncToken = '';
            console.warn(
              `Daymail will reload address book ${addressBookName(book)} after an incremental sync error:`,
              error && error.message,
            );
          }
        }
        if (!cards) {
          const fetched = await client.fetchVCards({ addressBook: book });
          cards = {};
          for (const card of fetched || []) {
            if (!card || typeof card.url !== 'string' || typeof card.data !== 'string') continue;
            cards[normalizedDavUrl(card.url, book.url)] = card.data;
          }
        }
      }
      storeBook({ ...book, syncToken }, cards);
    } catch (error) {
      failures += 1;
      if (!firstError) firstError = error;
      console.warn(
        `Daymail could not load address book ${addressBookName(book)}:`,
        error && error.message,
      );
      // Keep the contacts and version from the last sync, so the next one retries.
      if (previousBook && hasPreviousCards) storeBook(previousBook, previousCards);
    }
  }

  if (books.length > 0 && failures === books.length && firstError) throw firstError;
  return {
    addressBooks: nextBooks,
    contacts: sortContacts(contacts),
    bookCards: nextBookCards,
  };
}

async function fetchContactsForAccount(account, previousCache = null) {
  if (account.auth === 'oauth' && account.provider === 'microsoft') {
    return fetchMicrosoftContacts(account, previousCache);
  }
  const client = await connectCardDav(account);
  return fetchAllContacts(client, account, previousCache);
}

async function syncContactsUnlocked(account) {
  requireCarddavAccount(account);
  const previous = await loadContactsCache(account.id);
  const result = await fetchContactsForAccount(account, previous);
  const nextCache = {
    addressBooks: result.addressBooks,
    contacts: result.contacts,
  };
  if (result.bookCards) nextCache.bookCards = result.bookCards;
  await saveContactsCache(account.id, nextCache);
  return result.contacts;
}

async function getCachedContacts(accountId) {
  return (await loadContactsCache(accountId || store.getActiveId())).contacts;
}

async function testCarddavConnection(config) {
  if (!config.carddav || !config.carddav.url) throw new Error('Enter the CardDAV address.');
  const result = await fetchContactsForAccount(config);
  const count = result.contacts.length;
  return `${count} ${count === 1 ? 'contact' : 'contacts'} found`;
}

module.exports = {
  syncContacts: (accountId) => {
    const id = accountId || store.getActiveId();
    return exclusive(id, () => {
      const account = store.getFullAccount(id);
      if (!account) throw new Error('Connect an email account first.');
      return syncContactsUnlocked(account);
    });
  },
  syncContactsFor: (accountId) =>
    exclusive(accountId, () => {
      const account = store.getFullAccount(accountId);
      if (!account) throw new Error('That account is no longer connected.');
      return syncContactsUnlocked(account);
    }),
  getCachedContacts,
  testCarddavConnection,
};
