'use strict';

/**
 * Small local CalDAV server for the Daymail regression suite.
 *
 * It supports only what Daymail and tsdav use: Basic/Bearer sign-in,
 * calendar and address book discovery, query, multiget, and sync-collection
 * reports, and create, update, and delete objects. Data stays in memory.
 */

const http = require('node:http');

const DAV_NS = [
  'xmlns:d="DAV:"',
  'xmlns:c="urn:ietf:params:xml:ns:caldav"',
  'xmlns:ca="http://apple.com/ns/ical/"',
  'xmlns:cs="http://calendarserver.org/ns/"',
  'xmlns:card="urn:ietf:params:xml:ns:carddav"',
].join(' ');

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function encodeSegment(value) {
  return encodeURIComponent(String(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendXml(res, status, xml) {
  const body = Buffer.from(xml, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function empty(res, status, headers = {}) {
  res.writeHead(status, headers);
  res.end();
}

function responseXml(href, props, status = 'HTTP/1.1 200 OK') {
  return [
    '<d:response>',
    `<d:href>${escapeXml(href)}</d:href>`,
    '<d:propstat>',
    `<d:prop>${props}</d:prop>`,
    `<d:status>${status}</d:status>`,
    '</d:propstat>',
    '</d:response>',
  ].join('');
}

function deletedResponseXml(href) {
  return `<d:response><d:href>${escapeXml(href)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
}

function multistatus(responses, syncToken = '') {
  const token = syncToken ? `<d:sync-token>${escapeXml(syncToken)}</d:sync-token>` : '';
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus ${DAV_NS}>${responses.join('')}${token}</d:multistatus>`;
}

async function startCaldavServer({ users = {}, bearerUser = 'oauth@daymail.test' } = {}) {
  const credentials = new Map(Object.entries(users));
  const bearerTokens = new Set();
  const calendars = new Map();
  const addressBooks = new Map();
  const requests = [];
  let counter = 0;

  const nextTag = () => `ctag-${++counter}`;

  function recordChange(collection, filename, deleted) {
    collection.syncSeq += 1;
    collection.history.push({ seq: collection.syncSeq, filename, deleted });
    collection.ctag = nextTag();
  }

  function syncCollection(res, body, { base, objects, history, syncSeq }) {
    const match = body.match(/<(?:[a-z0-9]+:)?sync-token(?:\s*\/>|>([^<]*)<\/(?:[a-z0-9]+:)?sync-token>)/i);
    const requested = match ? String(match[1] || '').trim() : '';
    let since = null;
    if (requested) {
      const version = /^sync-(\d+)$/.exec(requested);
      if (!version || Number(version[1]) > syncSeq) {
        sendXml(
          res,
          403,
          '<?xml version="1.0" encoding="utf-8"?><d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>',
        );
        return;
      }
      since = Number(version[1]);
    }
    let names;
    if (since === null) {
      names = [...objects.keys()];
    } else {
      const latest = new Map();
      for (const change of history) {
        if (change.seq > since) latest.set(change.filename, change.deleted);
      }
      names = [...latest.keys()];
    }
    const responses = names.map((filename) => {
      const href = `${base}${encodeSegment(filename)}`;
      const object = objects.get(filename);
      return object
        ? responseXml(href, `<d:getetag>${escapeXml(object.etag)}</d:getetag>`)
        : deletedResponseXml(href);
    });
    sendXml(res, 207, multistatus(responses, `sync-${syncSeq}`));
  }

  function calendarKey(user, slug) {
    return `${user}\u0000${slug}`;
  }

  function addressBookKey(user, slug) {
    return `${user}\u0000${slug}`;
  }

  function addCalendar(user, { slug, displayName, color = '#2F80EDFF', events = {} }) {
    if (!credentials.has(user)) credentials.set(user, '');
    const calendar = {
      slug,
      displayName: displayName || slug,
      color,
      ctag: nextTag(),
      objects: new Map(),
      syncSeq: 0,
      history: [],
    };
    for (const [name, data] of Object.entries(events)) {
      calendar.objects.set(name, { data, etag: nextTag() });
    }
    calendars.set(calendarKey(user, slug), calendar);
    return calendar;
  }

  function setEvent(user, slug, filename, data) {
    const calendar = calendars.get(calendarKey(user, slug));
    if (!calendar) throw new Error(`Unknown test calendar ${user}/${slug}`);
    calendar.objects.set(filename, { data, etag: nextTag() });
    recordChange(calendar, filename, false);
  }

  function removeEvent(user, slug, filename) {
    const calendar = calendars.get(calendarKey(user, slug));
    if (!calendar) throw new Error(`Unknown test calendar ${user}/${slug}`);
    calendar.objects.delete(filename);
    recordChange(calendar, filename, true);
  }

  function getEvents(user, slug) {
    const calendar = calendars.get(calendarKey(user, slug));
    if (!calendar) return {};
    return Object.fromEntries(
      [...calendar.objects.entries()].map(([name, object]) => [name, object.data]),
    );
  }

  function addAddressBook(user, { slug, displayName, contacts = {} }) {
    if (!credentials.has(user)) credentials.set(user, '');
    const addressBook = {
      slug,
      displayName: displayName || slug,
      ctag: nextTag(),
      contacts: new Map(),
      syncSeq: 0,
      history: [],
    };
    for (const [name, data] of Object.entries(contacts)) {
      addressBook.contacts.set(name, { data, etag: nextTag() });
    }
    addressBooks.set(addressBookKey(user, slug), addressBook);
    return addressBook;
  }

  function setContact(user, slug, filename, data) {
    const addressBook = addressBooks.get(addressBookKey(user, slug));
    if (!addressBook) throw new Error(`Unknown test address book ${user}/${slug}`);
    addressBook.contacts.set(filename, { data, etag: nextTag() });
    recordChange(addressBook, filename, false);
  }

  function removeContact(user, slug, filename) {
    const addressBook = addressBooks.get(addressBookKey(user, slug));
    if (!addressBook) throw new Error(`Unknown test address book ${user}/${slug}`);
    addressBook.contacts.delete(filename);
    recordChange(addressBook, filename, true);
  }

  function getContacts(user, slug) {
    const addressBook = addressBooks.get(addressBookKey(user, slug));
    if (!addressBook) return {};
    return Object.fromEntries(
      [...addressBook.contacts.entries()].map(([name, object]) => [name, object.data]),
    );
  }

  function allowBearer(token, user = bearerUser) {
    bearerTokens.add(token);
    credentials.set(user, credentials.get(user) || '');
  }

  function authenticate(req) {
    const header = String(req.headers.authorization || '');
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const split = decoded.indexOf(':');
      if (split < 0) return null;
      const user = decoded.slice(0, split);
      const password = decoded.slice(split + 1);
      if (credentials.get(user) === password) return user;
      return null;
    }
    if (header.startsWith('Bearer ')) {
      const token = header.slice(7);
      if (bearerTokens.has(token)) return bearerUser;
    }
    return null;
  }

  function findObject(path) {
    const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts.length !== 4 || parts[0] !== 'calendars') return null;
    const [, user, slug, filename] = parts;
    const calendar = calendars.get(calendarKey(user, slug));
    if (!calendar) return null;
    const object = calendar.objects.get(filename);
    if (!object) return null;
    return { user, slug, filename, calendar, object };
  }

  function findContact(path) {
    const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts.length !== 4 || parts[0] !== 'addressbooks') return null;
    const [, user, slug, filename] = parts;
    const addressBook = addressBooks.get(addressBookKey(user, slug));
    if (!addressBook) return null;
    const contact = addressBook.contacts.get(filename);
    if (!contact) return null;
    return { user, slug, filename, addressBook, contact };
  }

  function calendarProps(calendar) {
    return [
      '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
      `<d:displayname>${escapeXml(calendar.displayName)}</d:displayname>`,
      `<ca:calendar-color>${escapeXml(calendar.color)}</ca:calendar-color>`,
      '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>',
      `<cs:getctag>${escapeXml(calendar.ctag)}</cs:getctag>`,
      `<d:sync-token>sync-${calendar.syncSeq}</d:sync-token>`,
      '<d:supported-report-set><d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report><d:supported-report><d:report><c:calendar-query/></d:report></d:supported-report><d:supported-report><d:report><c:calendar-multiget/></d:report></d:supported-report></d:supported-report-set>',
    ].join('');
  }

  function calendarHref(owner, slug) {
    return `/calendars/${encodeSegment(owner)}/${encodeSegment(slug)}/`;
  }

  function homeHref(owner) {
    return `/calendars/${encodeSegment(owner)}/`;
  }

  function addressBookHref(owner, slug) {
    return `/addressbooks/${encodeSegment(owner)}/${encodeSegment(slug)}/`;
  }

  function addressBookHomeHref(owner) {
    return `/addressbooks/${encodeSegment(owner)}/`;
  }

  function addressBookProps(addressBook) {
    return [
      '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>',
      `<d:displayname>${escapeXml(addressBook.displayName)}</d:displayname>`,
      `<cs:getctag>${escapeXml(addressBook.ctag)}</cs:getctag>`,
      `<d:sync-token>sync-${addressBook.syncSeq}</d:sync-token>`,
      '<d:supported-report-set><d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report><d:supported-report><d:report><card:addressbook-query/></d:report></d:supported-report><d:supported-report><d:report><card:addressbook-multiget/></d:report></d:supported-report></d:supported-report-set>',
    ].join('');
  }

  function propfindProps(path, currentUser) {
    const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts.length === 0) {
      return responseXml('/', [
        `<d:current-user-principal><d:href>/principals/${encodeSegment(currentUser)}/</d:href></d:current-user-principal>`,
        '<d:resourcetype><d:collection/></d:resourcetype>',
      ].join(''));
    }
    if (parts[0] === 'principals' && parts.length === 2) {
      if (parts[1] !== currentUser) return responseXml(path, '', 'HTTP/1.1 403 Forbidden');
      return responseXml(`/principals/${encodeSegment(currentUser)}/`, [
        `<c:calendar-home-set><d:href>${escapeXml(homeHref(currentUser))}</d:href></c:calendar-home-set>`,
        `<card:addressbook-home-set><d:href>${escapeXml(addressBookHomeHref(currentUser))}</d:href></card:addressbook-home-set>`,
        '<d:resourcetype><d:collection/></d:resourcetype>',
      ].join(''));
    }
    if (parts[0] === 'addressbooks' && parts.length === 2) {
      if (parts[1] !== currentUser) return responseXml(path, '', 'HTTP/1.1 403 Forbidden');
      return responseXml(addressBookHomeHref(currentUser), '<d:resourcetype><d:collection/></d:resourcetype>');
    }
    if (parts[0] === 'addressbooks' && parts.length === 3) {
      if (parts[1] !== currentUser) return responseXml(path, '', 'HTTP/1.1 403 Forbidden');
      const addressBook = addressBooks.get(addressBookKey(parts[1], parts[2]));
      if (!addressBook) return responseXml(path, '', 'HTTP/1.1 404 Not Found');
      return responseXml(addressBookHref(parts[1], parts[2]), addressBookProps(addressBook));
    }
    if (parts[0] === 'addressbooks' && parts.length === 4) {
      if (parts[1] !== currentUser) return responseXml(path, '', 'HTTP/1.1 403 Forbidden');
      const contact = findContact(path);
      if (!contact) return responseXml(path, '', 'HTTP/1.1 404 Not Found');
      return responseXml(path, `<d:getetag>${escapeXml(contact.contact.etag)}</d:getetag>`);
    }
    if (parts[0] === 'calendars' && parts.length === 2) {
      if (parts[1] !== currentUser) return responseXml(path, '', 'HTTP/1.1 403 Forbidden');
      return responseXml(homeHref(currentUser), '<d:resourcetype><d:collection/></d:resourcetype>');
    }
    if (parts[0] === 'calendars' && parts.length === 3) {
      if (parts[1] !== currentUser) return responseXml(path, '', 'HTTP/1.1 403 Forbidden');
      const calendar = calendars.get(calendarKey(parts[1], parts[2]));
      if (!calendar) return responseXml(path, '', 'HTTP/1.1 404 Not Found');
      return responseXml(calendarHref(parts[1], parts[2]), calendarProps(calendar));
    }
    return responseXml(path, '', 'HTTP/1.1 404 Not Found');
  }

  let reportsFail = false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const body = method === 'PUT' || method === 'REPORT' || method === 'PROPFIND' || method === 'MKCALENDAR'
      ? await readBody(req)
      : '';
    const user = authenticate(req);
    requests.push({
      method,
      path,
      body,
      authorization: String(req.headers.authorization || ''),
      user,
    });

    if (path === '/.well-known/caldav' || path === '/.well-known/carddav') {
      empty(res, 301, { Location: '/' });
      return;
    }
    if (!user) {
      empty(res, 401, { 'WWW-Authenticate': 'Basic realm="Daymail Test"' });
      return;
    }
    if (method === 'REPORT' && reportsFail) {
      empty(res, 500);
      return;
    }
    if (method === 'OPTIONS') {
      empty(res, 200, { Allow: 'OPTIONS, PROPFIND, REPORT, GET, PUT, DELETE, MKCALENDAR' });
      return;
    }
    if (method === 'PROPFIND') {
      const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      const depth = String(req.headers.depth || '0');
      const responses = [propfindProps(path, user)];
      if (parts[0] === 'calendars' && parts.length === 2 && depth !== '0') {
        const owner = parts[1];
        if (owner !== user) {
          sendXml(res, 207, multistatus([responseXml(path, '', 'HTTP/1.1 403 Forbidden')]));
          return;
        }
        responses.length = 0;
        responses.push(
          responseXml(homeHref(owner), '<d:resourcetype><d:collection/></d:resourcetype>'),
        );
        for (const [key, calendar] of calendars) {
          const [calendarOwner, slug] = key.split('\u0000');
          if (calendarOwner === owner) {
            responses.push(responseXml(calendarHref(owner, slug), calendarProps(calendar)));
          }
        }
      }
      if (parts[0] === 'addressbooks' && parts.length === 2 && depth !== '0') {
        const owner = parts[1];
        if (owner !== user) {
          sendXml(res, 207, multistatus([responseXml(path, '', 'HTTP/1.1 403 Forbidden')]));
          return;
        }
        responses.length = 0;
        responses.push(
          responseXml(addressBookHomeHref(owner), '<d:resourcetype><d:collection/></d:resourcetype>'),
        );
        for (const [key, addressBook] of addressBooks) {
          const [bookOwner, slug] = key.split('\u0000');
          if (bookOwner === owner) {
            responses.push(
              responseXml(addressBookHref(owner, slug), addressBookProps(addressBook)),
            );
          }
        }
      }
      if (parts[0] === 'addressbooks' && parts.length === 3 && depth !== '0') {
        const [, owner, slug] = parts;
        if (owner !== user) {
          sendXml(res, 207, multistatus([responseXml(path, '', 'HTTP/1.1 403 Forbidden')]));
          return;
        }
        const addressBook = addressBooks.get(addressBookKey(owner, slug));
        if (!addressBook) {
          sendXml(res, 207, multistatus([responseXml(path, '', 'HTTP/1.1 404 Not Found')]));
          return;
        }
        responses.length = 0;
        responses.push(
          responseXml(addressBookHref(owner, slug), addressBookProps(addressBook)),
        );
        const base = addressBookHref(owner, slug);
        for (const [filename, contact] of addressBook.contacts) {
          responses.push(
            responseXml(
              `${base}${encodeSegment(filename)}`,
              `<d:getetag>${escapeXml(contact.etag)}</d:getetag><d:resourcetype/>`,
            ),
          );
        }
      }
      sendXml(res, 207, multistatus(responses));
      return;
    }
    if (method === 'REPORT') {
      const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      if (parts[0] === 'addressbooks' && parts.length === 3) {
        const addressBook = addressBooks.get(addressBookKey(parts[1], parts[2]));
        if (!addressBook) {
          empty(res, 404);
          return;
        }
        if (/sync-collection/i.test(body)) {
          syncCollection(res, body, {
            base: addressBookHref(parts[1], parts[2]),
            objects: addressBook.contacts,
            history: addressBook.history,
            syncSeq: addressBook.syncSeq,
          });
          return;
        }
        const responses = [];
        if (/addressbook-multiget/i.test(body)) {
          const hrefs = [...body.matchAll(/<(?:[a-z0-9]+:)?href[^>]*>([^<]+)<\/(?:[a-z0-9]+:)?href>/gi)].map(
            (match) => match[1].trim(),
          );
          for (const href of hrefs) {
            let contact;
            try {
              contact = findContact(new URL(href, 'http://127.0.0.1').pathname);
            } catch {
              contact = null;
            }
            if (!contact || contact.user !== parts[1] || contact.slug !== parts[2]) continue;
            responses.push(
              responseXml(
                href,
                `<d:getetag>${escapeXml(contact.contact.etag)}</d:getetag><card:address-data><![CDATA[${contact.contact.data}]]></card:address-data>`,
              ),
            );
          }
        } else {
          for (const [filename, contact] of addressBook.contacts) {
            responses.push(
              responseXml(
                `${addressBookHref(parts[1], parts[2])}${encodeSegment(filename)}`,
                `<d:getetag>${escapeXml(contact.etag)}</d:getetag><card:address-data><![CDATA[${contact.data}]]></card:address-data>`,
              ),
            );
          }
        }
        sendXml(res, 207, multistatus(responses));
        return;
      }
      if (parts[0] !== 'calendars' || parts.length !== 3) {
        empty(res, 404);
        return;
      }
      const calendar = calendars.get(calendarKey(parts[1], parts[2]));
      if (!calendar) {
        empty(res, 404);
        return;
      }
      const base = `/calendars/${encodeSegment(parts[1])}/${encodeSegment(parts[2])}/`;
      if (/sync-collection/i.test(body)) {
        syncCollection(res, body, {
          base,
          objects: calendar.objects,
          history: calendar.history,
          syncSeq: calendar.syncSeq,
        });
        return;
      }
      const responses = [];
      if (/calendar-multiget/i.test(body)) {
        const hrefs = [...body.matchAll(/<(?:[a-z0-9]+:)?href[^>]*>([^<]+)<\/(?:[a-z0-9]+:)?href>/gi)].map(
          (match) => match[1].trim(),
        );
        for (const href of hrefs) {
          let objectInfo;
          try {
            objectInfo = findObject(new URL(href, 'http://127.0.0.1').pathname);
          } catch {
            objectInfo = null;
          }
          if (!objectInfo || objectInfo.user !== parts[1] || objectInfo.slug !== parts[2]) continue;
          responses.push(
            responseXml(
              href,
              `<d:getetag>${escapeXml(objectInfo.object.etag)}</d:getetag><c:calendar-data><![CDATA[${objectInfo.object.data}]]></c:calendar-data>`,
            ),
          );
        }
      } else {
        for (const [filename, object] of calendar.objects) {
          responses.push(
            responseXml(
              `${base}${encodeSegment(filename)}`,
              `<d:getetag>${escapeXml(object.etag)}</d:getetag>`,
            ),
          );
        }
      }
      sendXml(res, 207, multistatus(responses));
      return;
    }
    if (method === 'GET') {
      const objectInfo = findObject(path);
      if (!objectInfo) {
        empty(res, 404);
        return;
      }
      const payload = Buffer.from(objectInfo.object.data, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Length': payload.length,
        ETag: objectInfo.object.etag,
      });
      res.end(payload);
      return;
    }
    if (method === 'PUT') {
      const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      if (parts[0] !== 'calendars' || parts.length !== 4) {
        empty(res, 409);
        return;
      }
      const [, owner, slug, filename] = parts;
      const calendar = calendars.get(calendarKey(owner, slug));
      if (!calendar) {
        empty(res, 404);
        return;
      }
      const existing = calendar.objects.get(filename);
      if (existing && String(req.headers['if-none-match'] || '') === '*') {
        empty(res, 412);
        return;
      }
      const etag = nextTag();
      calendar.objects.set(filename, { data: body, etag });
      recordChange(calendar, filename, false);
      empty(res, existing ? 204 : 201, { ETag: etag });
      return;
    }
    if (method === 'DELETE') {
      const objectInfo = findObject(path);
      if (!objectInfo) {
        empty(res, 404);
        return;
      }
      objectInfo.calendar.objects.delete(objectInfo.filename);
      recordChange(objectInfo.calendar, objectInfo.filename, true);
      empty(res, 204);
      return;
    }
    if (method === 'MKCALENDAR') {
      const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      if (parts[0] !== 'calendars' || parts.length !== 3) {
        empty(res, 409);
        return;
      }
      const [, owner, slug] = parts;
      if (calendars.has(calendarKey(owner, slug))) {
        empty(res, 405);
        return;
      }
      const nameMatch = body.match(/<d:displayname>([^<]*)<\/d:displayname>/i);
      const colorMatch = body.match(/<ca:calendar-color>([^<]*)<\/ca:calendar-color>/i);
      addCalendar(owner, {
        slug,
        displayName: nameMatch ? nameMatch[1] : slug,
        color: colorMatch ? colorMatch[1] : '#2F80EDFF',
      });
      empty(res, 201);
      return;
    }
    empty(res, 405, { Allow: 'OPTIONS, PROPFIND, REPORT, GET, PUT, DELETE, MKCALENDAR' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;

  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    requests,
    addUser(user, password) {
      credentials.set(user, password);
    },
    addCalendar,
    setEvent,
    removeEvent,
    getEvents,
    addAddressBook,
    setContact,
    removeContact,
    getContacts,
    allowBearer,
    failReports: (fail) => {
      reportsFail = Boolean(fail);
    },
    close: () => new Promise((done) => server.close(() => done())),
  };
}

module.exports = { startCaldavServer };
