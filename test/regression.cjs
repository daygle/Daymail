'use strict';

/**
 * Saved regression suite for Daymail account and sync flows.
 *
 * Starts local IMAP, SMTP, and CalDAV servers on 127.0.0.1 and uses the real
 * Electron main-process handlers and services. Covers:
 *   1. Migration from the old single-account file and caches.
 *   2. Account switching, mail and calendar sync, sending mail, and disconnect.
 *   3. OAuth token refresh, token storage, valid-token reuse, and OAuth disconnect.
 *   4. Repeating series date/time shifts across time zones and DST changes.
 *   5. Series edit/delete, occurrence moves, and multi-day all-day expansion.
 *   6. Background settings, manual Empty Trash, Empty Trash on quit, missing Trash folders,
 *      and the quit time limit.
 *   7. Moving messages to a custom folder on the server and undoing the move.
 *   8. Moving messages between two accounts on the server and undoing the move.
 *   9. Background sync across two accounts and active-account persistence after a restart,
 *      including a fresh Electron process that shares the same local profile.
 *  10. Mailto link parsing, argument detection, and Windows mail app registration entries.
 *  11. Background new-mail notifications, including notification text, click handling,
 *      hidden windows, read-mail filtering, and no repeat notifications.
 *
 * Run: npm test  (builds, runs the OAuth refresh check, then this suite)
 *      npm run test:regression  (this suite only)
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, nativeImage } = require('electron');
const { simpleParser } = require('mailparser');

const {
  makeMailStorage,
  startImapServer,
  startSmtpServer,
} = require('./helpers/local-mail-servers.cjs');
const { startCaldavServer } = require('./helpers/local-caldav-server.cjs');
const { captureIpcHandlers } = require('./helpers/capture-ipc-handlers.cjs');

const ELECTRON_DIR = path.join(__dirname, '..', 'electron');
const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'daymail-regression-'));
app.setPath('userData', DATA_ROOT);

process.env.DAYMAIL_GOOGLE_CLIENT_ID = 'regression-client-id';
process.env.DAYMAIL_GOOGLE_CLIENT_SECRET = 'regression-client-secret';
process.env.DAYMAIL_MICROSOFT_CLIENT_ID = 'regression-microsoft-client-id';

const CALENDAR_EVENT_DAY = 5;

function vcard({ fn, n, org, emails = [], extra = [] }) {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0'];
  if (fn) lines.push(`FN:${fn}`);
  if (n) lines.push(`N:${n}`);
  if (org) lines.push(`ORG:${org}`);
  for (const email of emails) lines.push(`EMAIL;TYPE=INTERNET:${email}`);
  lines.push(...extra, 'END:VCARD', '');
  return lines.join('\r\n');
}

function pad(value, length = 2) {
  return String(value).padStart(length, '0');
}

function utcDate(daysFromNow) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + daysFromNow);
  return date;
}

function icsDate(date) {
  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

function localDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localDayKey(daysFromNow = 0) {
  const now = new Date();
  return localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysFromNow));
}

function localClock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function icalAlarmTrigger(minutes) {
  if (minutes === 0) return 'PT0S';
  if (minutes % 1440 === 0) return `-P${minutes / 1440}D`;
  if (minutes % 60 === 0) return `-PT${minutes / 60}H`;
  return `-PT${minutes}M`;
}

function timedEventIcs({ uid, title, date, startTime, endTime, rrule, alarmMinutes }) {
  const day = date.replace(/-/g, '');
  const start = `${day}T${startTime.replace(':', '')}00`;
  const end = `${day}T${endTime.replace(':', '')}00`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daymail Regression//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20270101T000000Z',
    `DTSTART:${start}`,
    `DTEND:${end}`,
  ];
  if (rrule) lines.push(`RRULE:${rrule}`);
  lines.push(`SUMMARY:${title}`);
  if (typeof alarmMinutes === 'number') {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${title}`,
      `TRIGGER:${icalAlarmTrigger(alarmMinutes)}`,
      'END:VALARM',
    );
  }
  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

function calendarIcs(uid, title, daysFromNow = CALENDAR_EVENT_DAY) {
  const start = icsDate(utcDate(daysFromNow));
  const end = icsDate(utcDate(daysFromNow + 1));
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daymail Regression//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20270101T000000Z',
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${title}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

const VTIMEZONES = {
  'America/New_York': [
    'BEGIN:VTIMEZONE',
    'TZID:America/New_York',
    'BEGIN:STANDARD',
    'DTSTART:19701101T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'TZNAME:EST',
    'END:STANDARD',
    'BEGIN:DAYLIGHT',
    'DTSTART:19700308T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'TZNAME:EDT',
    'END:DAYLIGHT',
    'END:VTIMEZONE',
  ],
  'Europe/Berlin': [
    'BEGIN:VTIMEZONE',
    'TZID:Europe/Berlin',
    'BEGIN:STANDARD',
    'DTSTART:19701025T030000',
    'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
    'TZOFFSETFROM:+0200',
    'TZOFFSETTO:+0100',
    'TZNAME:CET',
    'END:STANDARD',
    'BEGIN:DAYLIGHT',
    'DTSTART:19700329T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    'TZOFFSETFROM:+0100',
    'TZOFFSETTO:+0200',
    'TZNAME:CEST',
    'END:DAYLIGHT',
    'END:VTIMEZONE',
  ],
};

function weeklySeriesIcs({ uid, title, timezone, start, end, count = 8, description, location }) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Daymail Regression//EN'];
  if (timezone) lines.push(...VTIMEZONES[timezone]);
  lines.push(
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20270101T000000Z',
    timezone ? `DTSTART;TZID=${timezone}:${start}` : `DTSTART:${start}`,
    timezone ? `DTEND;TZID=${timezone}:${end}` : `DTEND:${end}`,
    `RRULE:FREQ=WEEKLY;COUNT=${count}`,
    `SUMMARY:${title}`,
  );
  if (description) lines.push(`DESCRIPTION:${description}`);
  if (location) lines.push(`LOCATION:${location}`);
  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

function multiDayAllDayIcs({ uid, title, start, endExclusive }) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daymail Regression//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20270101T000000Z',
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${endExclusive}`,
    `SUMMARY:${title}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

function inboxMessage({ to, subject, messageId, hoursAgo, flags = [] }) {
  return {
    from: 'Sender <sender@example.org>',
    to,
    subject,
    date: new Date(Date.now() - hoursAgo * 3600 * 1000),
    messageId,
    text: `Message body for ${subject}.`,
    flags,
  };
}

function mailSubjects(mail) {
  return mail.emails.map((email) => email.subject);
}

function calendarTitles(calendar) {
  return calendar.events.map((event) => event.title);
}

function noPlaintext(file, values) {
  const text = fs.readFileSync(file, 'utf8');
  for (const value of values) {
    assert.ok(!text.includes(value), `plain text secret on disk: ${value}`);
  }
}

async function startServers() {
  const closers = [];
  const track = async (promise) => {
    const server = await promise;
    closers.push(server);
    return server;
  };
  const closeAll = async () => {
    for (const server of closers.reverse()) {
      try {
        await server.close();
      } catch {
        // The process is exiting; a stuck socket must not hide test results.
      }
    }
  };

  const caldav = await track(
    startCaldavServer({
      users: {
        'legacy@daymail.test': 'legacy-pass',
        'demo@daymail.test': 'demo-pass',
        'second@daymail.test': 'second-pass',
        'series@daymail.test': 'series-pass',
        'contacts@daymail.test': 'contacts-pass',
        'reminders@daymail.test': 'reminders-pass',
      },
    }),
  );
  caldav.addCalendar('legacy@daymail.test', {
    slug: 'legacy',
    displayName: 'Legacy Calendar',
    color: '#1F9D8BFF',
    events: {
      'legacy.ics': calendarIcs('legacy-event@test', 'Legacy calendar event'),
    },
  });
  caldav.addCalendar('demo@daymail.test', {
    slug: 'work',
    displayName: 'Work',
    color: '#1F9D8BFF',
    events: {
      'demo.ics': calendarIcs('demo-event@test', 'Demo team sync'),
    },
  });
  caldav.addCalendar('second@daymail.test', {
    slug: 'personal',
    displayName: 'Personal',
    color: '#2F80EDFF',
    events: {
      'second.ics': calendarIcs('second-event@test', 'Second account event'),
    },
  });
  caldav.addCalendar('series@daymail.test', {
    slug: 'series',
    displayName: 'Series',
    color: '#2BA88AFF',
    events: {
      'ny-spring.ics': weeklySeriesIcs({
        uid: 'ny-spring@test',
        title: 'New York spring series',
        timezone: 'America/New_York',
        start: '20270303T090000',
        end: '20270303T100000',
        count: 10,
      }),
      'ny-fall.ics': weeklySeriesIcs({
        uid: 'ny-fall@test',
        title: 'New York fall series',
        timezone: 'America/New_York',
        start: '20271027T090000',
        end: '20271027T100000',
        count: 6,
      }),
      'berlin-spring.ics': weeklySeriesIcs({
        uid: 'berlin-spring@test',
        title: 'Berlin spring series',
        timezone: 'Europe/Berlin',
        start: '20270317T180000',
        end: '20270317T190000',
        count: 8,
      }),
      'floating.ics': weeklySeriesIcs({
        uid: 'floating@test',
        title: 'Floating weekly series',
        timezone: null,
        start: '20270303T090000',
        end: '20270303T100000',
        count: 6,
      }),
      'editable.ics': weeklySeriesIcs({
        uid: 'editable-series@test',
        title: 'Weekly planning',
        timezone: null,
        start: '20270303T100000Z',
        end: '20270303T110000Z',
        count: 5,
        description: 'Original notes',
        location: 'Room A',
      }),
      'movable.ics': weeklySeriesIcs({
        uid: 'movable-series@test',
        title: 'Project sync',
        timezone: null,
        start: '20270407T090000Z',
        end: '20270407T100000Z',
        count: 4,
      }),
      'all-day.ics': multiDayAllDayIcs({
        uid: 'all-day@test',
        title: 'Company offsite',
        start: '20270510',
        endExclusive: '20270514',
      }),
    },
  });
  caldav.addCalendar('series@daymail.test', {
    slug: 'target',
    displayName: 'Series target',
    color: '#9B51E0FF',
    events: {},
  });
  caldav.addCalendar('oauth@daymail.test', {
    slug: 'oauth',
    displayName: 'OAuth Calendar',
    color: '#9B51E0FF',
    events: {
      'oauth.ics': calendarIcs('oauth-event@test', 'OAuth calendar event'),
    },
  });
  caldav.addAddressBook('contacts@daymail.test', {
    slug: 'personal',
    displayName: 'Personal Contacts',
    contacts: {
      'maya.vcf': ['BEGIN:VCARD', 'VERSION:3.0', 'FN:Maya', '  Chen', 'EMAIL;TYPE=INTERNET:maya@example.org', 'END:VCARD', ''].join('\r\n'),
      'sam.vcf': vcard({
        fn: 'Sam Rivera',
        emails: ['sam@example.org'],
      }),
      'no-email.vcf': vcard({ fn: 'No Email' }),
    },
  });
  caldav.addAddressBook('contacts@daymail.test', {
    slug: 'team',
    displayName: 'Team Contacts',
    contacts: {
      'maya-duplicate.vcf': vcard({
        fn: 'Maya Duplicate',
        emails: ['MAYA@example.org'],
      }),
      'lee.vcf': vcard({ n: 'Park;Lee;;;', emails: ['lee@example.org'] }),
      'rina.vcf': vcard({ n: 'Patel;Rina;;;', emails: ['rina@example.org'] }),
      'team.vcf': vcard({ org: 'Daymail Team', emails: ['team@example.org'] }),
    },
  });

  const legacyImap = await track(
    startImapServer({
      user: 'legacy@daymail.test',
      password: 'legacy-pass',
      storage: makeMailStorage({
        inbox: [
          inboxMessage({
            to: 'legacy@daymail.test',
            subject: 'Legacy inbox message',
            messageId: 'legacy-inbox-1',
            hoursAgo: 1,
          }),
        ],
      }),
    }),
  );
  const legacySmtp = await track(
    startSmtpServer({ user: 'legacy@daymail.test', password: 'legacy-pass' }),
  );

  // 42 Inbox messages with 2 older unread messages outside the default 1-month download range.
  const olderDemoInbox = [];
  for (let index = 0; index < 40; index += 1) {
    olderDemoInbox.push(
      inboxMessage({
        to: 'demo@daymail.test',
        subject: index < 2 ? `Demo older unread ${index + 1}` : `Demo older read ${index + 1}`,
        messageId: `demo-older-${index + 1}`,
        hoursAgo: 24 * 70 - index,
        flags: index < 2 ? [] : ['\\Seen'],
      }),
    );
  }
  const demoImap = await track(
    startImapServer({
      user: 'demo@daymail.test',
      password: 'demo-pass',
      storage: makeMailStorage({
        inbox: [
          ...olderDemoInbox,
          inboxMessage({
            to: 'demo@daymail.test',
            subject: 'Demo alpha unread',
            messageId: 'demo-inbox-1',
            hoursAgo: 1,
          }),
          inboxMessage({
            to: 'demo@daymail.test',
            subject: 'Demo beta read',
            messageId: 'demo-inbox-2',
            hoursAgo: 2,
            flags: ['\\Seen'],
          }),
        ],
        sent: [
          {
            from: 'Demo User <demo@daymail.test>',
            to: 'Maya <maya@example.org>',
            subject: 'Demo sent earlier',
            date: new Date(Date.now() - 5 * 3600 * 1000),
            messageId: 'demo-sent-1',
            text: 'Earlier sent message.',
            flags: ['\\Seen'],
          },
        ],
      }),
    }),
  );
  const demoSmtp = await track(startSmtpServer({ user: 'demo@daymail.test', password: 'demo-pass' }));

  const secondImap = await track(
    startImapServer({
      user: 'second@daymail.test',
      password: 'second-pass',
      storage: makeMailStorage({
        inbox: [
          inboxMessage({
            to: 'second@daymail.test',
            subject: 'Second hello one',
            messageId: 'second-inbox-1',
            hoursAgo: 1,
          }),
          inboxMessage({
            to: 'second@daymail.test',
            subject: 'Second hello two',
            messageId: 'second-inbox-2',
            hoursAgo: 2,
          }),
        ],
      }),
    }),
  );
  const secondSmtp = await track(
    startSmtpServer({ user: 'second@daymail.test', password: 'second-pass' }),
  );

  const seriesImap = await track(
    startImapServer({
      user: 'series@daymail.test',
      password: 'series-pass',
      storage: makeMailStorage(),
    }),
  );
  const seriesSmtp = await track(
    startSmtpServer({ user: 'series@daymail.test', password: 'series-pass' }),
  );

  return {
    caldav,
    legacyImap,
    legacySmtp,
    demoImap,
    demoSmtp,
    secondImap,
    secondSmtp,
    seriesImap,
    seriesSmtp,
    closeAll,
  };
}

function accountConfig({ name, email, password, imap, smtp, caldavUrl, carddavUrl = '' }) {
  return {
    name,
    email,
    password,
    imap: { host: '127.0.0.1', port: imap.port, secure: false },
    smtp: { host: '127.0.0.1', port: smtp.port, secure: false },
    caldav: { url: caldavUrl },
    carddav: { url: carddavUrl },
    allowSelfSigned: true,
  };
}

async function testMigration(call, servers, store) {
  const { caldav, legacyImap, legacySmtp } = servers;
  const cacheRoot = path.join(DATA_ROOT, 'account-cache');
  const legacyMailCache = path.join(cacheRoot, 'mail.json');
  const legacyCalendarCache = path.join(cacheRoot, 'calendar.json');
  const legacyCalendarId = `${caldav.url}calendars/${encodeURIComponent('legacy@daymail.test')}/legacy/`;
  const legacyMailId = 'm-legacy-cached-1';

  fs.mkdirSync(cacheRoot, { recursive: true });
  fs.writeFileSync(
    path.join(DATA_ROOT, 'account.json'),
    JSON.stringify({
      version: 1,
      account: {
        name: 'Legacy User',
        email: 'legacy@daymail.test',
        imap: { host: '127.0.0.1', port: legacyImap.port, secure: false },
        smtp: { host: '127.0.0.1', port: legacySmtp.port, secure: false },
        caldav: { url: caldav.url },
        allowSelfSigned: true,
        password: {
          scheme: 'base64',
          value: Buffer.from('legacy-pass', 'utf8').toString('base64'),
        },
      },
    }),
  );
  fs.writeFileSync(
    legacyMailCache,
    JSON.stringify({
      emails: {
        [legacyMailId]: {
          id: legacyMailId,
          folder: 'inbox',
          from: { name: 'Old Sender', email: 'old@example.org' },
          to: [{ name: '', email: 'legacy@daymail.test' }],
          subject: 'Old legacy cached mail',
          snippet: 'Old cache',
          body: '<p>Old cache</p>',
          timestamp: new Date().toISOString(),
          read: false,
          starred: false,
          attachments: [],
        },
      },
      folderMap: {
        custom: [],
        inbox: 'INBOX',
        sent: 'Sent',
        drafts: 'Drafts',
        archive: 'Archive',
        spam: 'Junk',
        trash: 'Trash',
      },
      folderState: {},
    }),
  );
  fs.writeFileSync(
    legacyCalendarCache,
    JSON.stringify({
      calendars: [
        {
          url: legacyCalendarId,
          displayName: 'Legacy Cached Calendar',
          calendarColor: '#1F9D8BFF',
          ctag: '',
          syncToken: '',
          components: ['VEVENT'],
          timezone: '',
          description: '',
        },
      ],
      events: [
        {
          id: `${legacyCalendarId}old.ics`,
          title: 'Old legacy cached event',
          date: '2027-01-05',
          startTime: '',
          endTime: '',
          allDay: true,
          calendarId: legacyCalendarId,
          location: '',
          notes: '',
          guests: [],
        },
      ],
    }),
  );

  // Reading the account list must migrate the old file before returning data.
  const accounts = await call('account:list');
  assert.equal(accounts.length, 1, 'old account must become one saved account');
  const legacy = accounts[0];
  assert.equal(legacy.email, 'legacy@daymail.test');
  assert.equal(legacy.auth, 'password');
  assert.equal(legacy.unread, 1, 'old mail cache must move with the account');
  assert.ok(legacy.id.startsWith('acc-'), 'migrated account must get an id');
  assert.ok(!('password' in legacy), 'account list must not expose the password');
  assert.ok(!('oauth' in legacy), 'account list must not expose tokens');

  const accountsPath = path.join(DATA_ROOT, 'accounts.json');
  const rawStore = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
  assert.equal(rawStore.version, 3);
  assert.equal(rawStore.activeId, legacy.id);
  assert.equal(rawStore.accounts.length, 1);
  assert.equal(rawStore.accounts[0].password.scheme, 'base64');
  noPlaintext(accountsPath, ['legacy-pass']);
  assert.ok(!fs.existsSync(path.join(DATA_ROOT, 'account.json')), 'old account file must be removed');
  assert.ok(!fs.existsSync(legacyMailCache), 'old mail cache location must be emptied');
  assert.ok(!fs.existsSync(legacyCalendarCache), 'old calendar cache location must be emptied');
  const movedMail = path.join(cacheRoot, legacy.id, 'mail.json');
  const movedCalendar = path.join(cacheRoot, legacy.id, 'calendar.json');
  assert.ok(fs.existsSync(movedMail), 'mail cache must move into the account folder');
  assert.ok(fs.existsSync(movedCalendar), 'calendar cache must move into the account folder');

  const full = store.getFullAccount(legacy.id);
  assert.equal(full.password, 'legacy-pass');
  assert.equal(full.email, 'legacy@daymail.test');

  const cachedMail = await call('mail:cached');
  assert.deepEqual(mailSubjects(cachedMail), ['Old legacy cached mail']);
  const cachedCalendar = await call('calendar:cached');
  assert.deepEqual(
    cachedCalendar.calendars.map((calendar) => calendar.name),
    ['Legacy Cached Calendar'],
  );
  assert.deepEqual(calendarTitles(cachedCalendar), ['Old legacy cached event']);

  // Test the migrated credentials on all three local servers with a blank password field.
  const tested = await call('account:test', {
    id: legacy.id,
    name: legacy.name,
    email: legacy.email,
    password: '',
    imap: legacy.imap,
    smtp: legacy.smtp,
    caldav: legacy.caldav,
    allowSelfSigned: legacy.allowSelfSigned,
  });
  assert.equal(tested.imap.ok, true, tested.imap.error || 'migrated IMAP test failed');
  assert.equal(tested.smtp.ok, true, tested.smtp.error || 'migrated SMTP test failed');
  assert.equal(tested.caldav.ok, true, tested.caldav.error || 'migrated CalDAV test failed');

  const syncedMail = await call('mail:sync');
  assert.ok(mailSubjects(syncedMail).includes('Legacy inbox message'));
  const syncedCalendar = await call('calendar:sync');
  assert.ok(calendarTitles(syncedCalendar).includes('Legacy calendar event'));
  assert.ok(fs.readFileSync(movedMail, 'utf8').includes('Legacy inbox message'));
  assert.ok(fs.readFileSync(movedCalendar, 'utf8').includes('Legacy calendar event'));

  const disconnected = await call('account:disconnect');
  assert.deepEqual(disconnected, { disconnected: true, revoked: false });
  assert.equal(await call('account:get'), null);
  assert.deepEqual(await call('account:list'), []);
  assert.ok(!fs.existsSync(path.join(cacheRoot, legacy.id)), 'disconnect must remove the account cache');
  assert.equal((await call('mail:cached')).emails.length, 0);
  assert.equal((await call('calendar:cached')).events.length, 0);
  console.log('MIGRATION_AND_DISCONNECT ok');
}

async function testAccountSwitchSyncDisconnect(call, servers, store) {
  const { caldav, demoImap, demoSmtp, secondImap, secondSmtp } = servers;
  const cacheRoot = path.join(DATA_ROOT, 'account-cache');

  const configA = accountConfig({
    name: 'Demo User',
    email: 'demo@daymail.test',
    password: 'demo-pass',
    imap: demoImap,
    smtp: demoSmtp,
    caldavUrl: caldav.url,
  });
  const configB = accountConfig({
    name: 'Second User',
    email: 'second@daymail.test',
    password: 'second-pass',
    imap: secondImap,
    smtp: secondSmtp,
    caldavUrl: caldav.url,
  });

  // Wrong passwords must fail on all three local servers.
  const bad = await call('account:test', { ...configA, password: 'wrong-password' });
  assert.equal(bad.imap.ok, false, 'IMAP must reject a wrong password');
  assert.equal(bad.smtp.ok, false, 'SMTP must reject a wrong password');
  assert.equal(bad.caldav.ok, false, 'CalDAV must reject a wrong password');

  const accountA = await call('account:save', configA);
  assert.ok(accountA.id.startsWith('acc-'));
  assert.ok(!('password' in accountA), 'saved public account must hide the password');
  assert.equal((await call('account:get')).email, 'demo@daymail.test');

  const mailA = await call('mail:sync');
  const mailASubjects = mailSubjects(mailA);
  for (const subject of ['Demo alpha unread', 'Demo beta read', 'Demo sent earlier']) {
    assert.ok(mailASubjects.includes(subject), `missing synced mail: ${subject}`);
  }
  assert.ok(!mailASubjects.includes('Demo older unread 1'), 'older unread mail stays outside the sync window');
  assert.ok(!mailASubjects.includes('Demo older unread 2'), 'older unread mail stays outside the sync window');
  assert.ok(
    mailA.emails.every((email) => email.body === ''),
    'mail list and sync responses must not carry full message bodies',
  );
  const calendarA = await call('calendar:sync');
  assert.deepEqual(calendarTitles(calendarA), ['Demo team sync']);
  const cachedA = await call('mail:cached');
  assert.equal(
    cachedA.emails.filter((email) => email.folder === 'inbox' && !email.read).length,
    1,
    'only one unread Inbox message is inside the sync window',
  );
  const listAfterA = await call('account:list');
  const accountRowA = listAfterA.find((item) => item.id === accountA.id);
  const folderCountsA = accountRowA.folderCounts;
  assert.ok(folderCountsA && typeof folderCountsA === 'object', 'account list must include folder counts');
  assert.equal(
    folderCountsA.inbox,
    demoImap.messageCount('INBOX'),
    'Inbox folder count must show the full server total including mail outside the sync window',
  );
  assert.ok(
    folderCountsA.inbox > cachedA.emails.filter((email) => email.folder === 'inbox').length,
    'Inbox folder count must include older server mail that is not saved on this PC',
  );
  assert.equal(
    accountRowA.folders.find((folder) => folder.id === 'inbox').total,
    folderCountsA.inbox,
    'folder metadata must include the full server Inbox total for the count pills',
  );
  assert.equal(
    folderCountsA.sent ?? 0,
    demoImap.messageCount('Sent'),
    'Sent folder count must show the full server total',
  );
  assert.equal(
    folderCountsA.drafts ?? 0,
    demoImap.messageCount('Drafts'),
    'Drafts folder count must show the full server total',
  );
  assert.equal(
    folderCountsA.starred ?? 0,
    cachedA.emails.filter(
      (email) => email.starred && email.folder !== 'trash' && email.folder !== 'spam',
    ).length,
    'folder counts must include Starred mail outside Trash and Spam',
  );
  assert.equal(
    listAfterA.find((item) => item.id === accountA.id).unread,
    3,
    'account unread must use the server total (2 older unread + 1 cached unread)',
  );

  // Marking the cached unread message read must update the server total after sync.
  const alphaUnread = cachedA.emails.find((email) => email.subject === 'Demo alpha unread');
  assert.ok(alphaUnread, 'cached unread message must exist');
  await call('mail:set-flags', { ids: [alphaUnread.id], read: true });
  await call('mail:sync');
  assert.equal(
    (await call('account:list')).find((item) => item.id === accountA.id).unread,
    2,
    'server unread total must drop after reading one message',
  );
  await call('mail:set-flags', { ids: [alphaUnread.id], read: false });
  assert.equal(
    (await call('account:list')).find((item) => item.id === accountA.id).unread,
    3,
    'marking the message unread again must raise the stored server total',
  );

  // Add the second account. It becomes active.
  const accountB = await call('account:save', configB);
  assert.notEqual(accountB.id, accountA.id);
  assert.equal((await call('account:get')).email, 'second@daymail.test');
  const listWithBoth = await call('account:list');
  assert.equal(listWithBoth.length, 2);
  assert.equal(listWithBoth.find((item) => item.id === accountA.id).unread, 3);
  assert.equal(listWithBoth.find((item) => item.id === accountB.id).unread, 0);
  for (const item of listWithBoth) {
    assert.ok(!('password' in item));
    assert.ok(!('oauth' in item));
  }

  const mailB = await call('mail:sync');
  assert.deepEqual(mailSubjects(mailB).sort(), ['Second hello one', 'Second hello two']);
  const calendarB = await call('calendar:sync');
  assert.deepEqual(calendarTitles(calendarB), ['Second account event']);

  // Send through the local SMTP server and save the copy in Sent.
  const sent = await sendMail({
    to: [{ name: '', email: 'friend@example.org' }],
    cc: [],
    bcc: [],
    subject: 'Regression sent mail',
    html: '<p>Hello from the local SMTP server.</p>',
    attachments: [],
  });
  assert.equal(sent.warning, null, sent.warning || 'send must not warn');
  assert.ok(sent.sentEmail, 'send must return the saved Sent copy');
  assert.equal(sent.sentEmail.subject, 'Regression sent mail');
  assert.equal(sent.sentEmail.folder, 'sent');
  assert.equal(secondSmtp.messages.length, 1);
  assert.equal(secondSmtp.messages[0].from, 'second@daymail.test');
  assert.deepEqual(secondSmtp.messages[0].to, ['friend@example.org']);
  assert.equal(demoSmtp.messages.length, 0, 'mail must go through the active account SMTP server');
  assert.ok(mailSubjects(await call('mail:cached')).includes('Regression sent mail'));

  // A reply window keeps its account even when the active account changes.
  const sentForA = await sendMail({
    accountId: accountA.id,
    to: [{ name: '', email: 'friend@example.org' }],
    cc: [],
    bcc: [],
    subject: 'Direct account send',
    html: '<p>Sent for the first account while the second account is active.</p>',
    attachments: [],
  });
  assert.equal(sentForA.warning, null, sentForA.warning || 'explicit account send must not warn');
  assert.equal(sentForA.sentEmail.folder, 'sent');
  assert.equal(demoSmtp.messages.length, 1, 'an explicit accountId must use that account SMTP server');
  assert.equal(demoSmtp.messages[0].from, 'demo@daymail.test');
  assert.deepEqual(demoSmtp.messages[0].to, ['friend@example.org']);
  assert.equal(secondSmtp.messages.length, 1, 'the other account SMTP server must not get this mail');
  const draftForA = await call('mail:save-draft', {
    accountId: accountA.id,
    to: [{ name: '', email: 'friend@example.org' }],
    cc: [],
    bcc: [],
    subject: 'Direct account draft',
    html: '<p>Draft for the first account while the second account is active.</p>',
    attachments: [],
  });
  assert.equal(draftForA.email.folder, 'drafts');
  assert.ok(
    !mailSubjects(await call('mail:cached')).includes('Direct account draft'),
    'a draft for another account must not appear in the active account cache',
  );
  await assert.rejects(
    sendMail({
      accountId: 'missing-account',
      to: [{ name: '', email: 'friend@example.org' }],
      cc: [],
      bcc: [],
      subject: 'Must not send',
      html: '<p>Must not send.</p>',
      attachments: [],
    }),
    /no longer connected/,
    'send with an unknown accountId must not fall back to the active account',
  );
  const listAfterSend = await call('account:list');
  assert.equal(listAfterSend.find((item) => item.id === accountA.id).unread, 3);
  assert.equal(listAfterSend.find((item) => item.id === accountB.id).unread, 2);
  const folderCountsAfterSendA = listAfterSend.find((item) => item.id === accountA.id).folderCounts;
  assert.equal(
    folderCountsAfterSendA.sent ?? 0,
    (folderCountsA.sent ?? 0) + 1,
    'folder counts for another account must update after a direct send',
  );
  assert.equal(
    folderCountsAfterSendA.drafts ?? 0,
    (folderCountsA.drafts ?? 0) + 1,
    'folder counts for another account must update after a direct draft save',
  );

  // Switch to the first account. Only its cached mail and calendar may show.
  await call('account:switch', { id: accountA.id });
  assert.equal((await call('account:get')).email, 'demo@daymail.test');
  const cachedMailA = await call('mail:cached');
  const cachedMailASubjects = mailSubjects(cachedMailA);
  for (const subject of [
    'Demo alpha unread',
    'Demo beta read',
    'Demo sent earlier',
    'Direct account send',
    'Direct account draft',
  ]) {
    assert.ok(cachedMailASubjects.includes(subject), `missing cached mail: ${subject}`);
  }
  assert.ok(!cachedMailASubjects.some((subject) => subject.startsWith('Second') || subject.includes('Regression')));
  const cachedCalendarA = await call('calendar:cached');
  assert.deepEqual(cachedCalendarA.calendars.map((calendar) => calendar.name), ['Work']);
  assert.deepEqual(calendarTitles(cachedCalendarA), ['Demo team sync']);

  // Each account keeps its own cache on disk.
  const diskA = JSON.parse(fs.readFileSync(path.join(cacheRoot, accountA.id, 'mail.json'), 'utf8'));
  const diskB = JSON.parse(fs.readFileSync(path.join(cacheRoot, accountB.id, 'mail.json'), 'utf8'));
  const diskAlpha = Object.values(diskA.emails).find(
    (email) => email.subject === 'Demo alpha unread',
  );
  assert.ok(diskAlpha);
  assert.ok(
    Object.values(diskA.emails).every((email) => !('body' in email)),
    'mail.json must store metadata without message bodies',
  );
  const alphaBodyPath = path.join(cacheRoot, accountA.id, 'bodies', `${diskAlpha.id}.html`);
  assert.ok(fs.existsSync(alphaBodyPath), 'message body must be saved in its own file');
  assert.ok(fs.readFileSync(alphaBodyPath, 'utf8').includes('Message body for Demo alpha unread.'));
  const loadedBody = await call('mail:get-body', { emailId: diskAlpha.id, accountId: accountA.id });
  assert.ok(loadedBody.body.includes('Message body for Demo alpha unread.'));
  const bodySearch = await call('mail:search', {
    query: 'Message body for Demo alpha unread',
    accountId: accountA.id,
  });
  assert.ok(
    bodySearch.matchedIds.includes(diskAlpha.id),
    'mail search must find text stored only in a message body file',
  );
  assert.ok(Object.values(diskB.emails).some((email) => email.subject === 'Second hello one'));
  assert.ok(Object.values(diskB.emails).some((email) => email.subject === 'Second hello one'));
  assert.ok(Object.values(diskB.emails).some((email) => email.subject === 'Regression sent mail'));
  assert.ok(!Object.values(diskB.emails).some((email) => email.subject === 'Demo alpha unread'));

  // Switch to the second account. Its cache must remain intact.
  await call('account:switch', { id: accountB.id });
  assert.equal((await call('account:get')).email, 'second@daymail.test');
  const cachedMailB = await call('mail:cached');
  assert.deepEqual(mailSubjects(cachedMailB).sort(), [
    'Regression sent mail',
    'Second hello one',
    'Second hello two',
  ]);
  const cachedCalendarB = await call('calendar:cached');
  assert.deepEqual(cachedCalendarB.calendars.map((calendar) => calendar.name), ['Personal']);
  assert.deepEqual(calendarTitles(cachedCalendarB), ['Second account event']);

  // A second sync must pick up a calendar change on the server for the active account.
  await call('account:switch', { id: accountA.id });
  const calendarChangeStart = caldav.requests.length;
  caldav.setEvent(
    'demo@daymail.test',
    'work',
    'demo.ics',
    calendarIcs('demo-event@test', 'Demo team sync updated'),
  );
  const calendarAUpdated = await call('calendar:sync');
  const calendarChangeRequests = caldav.requests.slice(calendarChangeStart);
  assert.ok(
    calendarChangeRequests.some(
      (request) => request.method === 'REPORT' && /sync-collection/i.test(request.body),
    ),
    'a changed CalDAV calendar must use a sync-collection report',
  );
  assert.ok(
    calendarChangeRequests.some(
      (request) => /sync-collection/i.test(request.body) && /sync-0/i.test(request.body),
    ),
    'CalDAV sync-collection must send the saved sync token',
  );
  assert.ok(
    calendarChangeRequests.some(
      (request) => request.method === 'REPORT' && /calendar-multiget/i.test(request.body),
    ),
    'only the changed calendar object must be loaded',
  );
  assert.ok(
    !calendarChangeRequests.some(
      (request) => request.method === 'REPORT' && /calendar-query/i.test(request.body),
    ),
    'a changed CalDAV calendar must not run a full calendar query',
  );
  assert.deepEqual(calendarTitles(calendarAUpdated), ['Demo team sync updated']);
  assert.deepEqual(calendarTitles(await call('calendar:cached')), ['Demo team sync updated']);

  // Disconnect the second account. The first account becomes active again.
  await call('account:switch', { id: accountB.id });
  const disconnectedB = await call('account:disconnect');
  assert.deepEqual(disconnectedB, { disconnected: true, revoked: false });
  const listAfterB = await call('account:list');
  assert.equal(listAfterB.length, 1);
  assert.equal(listAfterB[0].id, accountA.id);
  assert.equal(listAfterB[0].unread, 3);
  assert.equal((await call('account:get')).email, 'demo@daymail.test');
  assert.ok(!fs.existsSync(path.join(cacheRoot, accountB.id)), 'disconnect must remove only its cache');
  assert.ok(fs.existsSync(path.join(cacheRoot, accountA.id)), 'other account cache must remain');
  assert.ok(mailSubjects(await call('mail:cached')).includes('Demo alpha unread'));
  assert.deepEqual(calendarTitles(await call('calendar:cached')), ['Demo team sync updated']);
  assert.equal(secondSmtp.messages.length, 1, 'SMTP server must stay available');

  const calendarCachePath = path.join(cacheRoot, accountA.id, 'calendar.json');
  const calendarCacheBeforeDelete = JSON.parse(fs.readFileSync(calendarCachePath, 'utf8'));
  const storedCalendarToken = calendarCacheBeforeDelete.calendars[0].syncToken;
  assert.ok(
    storedCalendarToken && storedCalendarToken !== 'sync-0',
    'CalDAV sync must store the token returned by sync-collection',
  );
  const calendarDeleteStart = caldav.requests.length;
  caldav.removeEvent('demo@daymail.test', 'work', 'demo.ics');
  const calendarAfterDelete = await call('calendar:sync');
  const calendarDeleteRequests = caldav.requests.slice(calendarDeleteStart);
  assert.deepEqual(calendarTitles(calendarAfterDelete), []);
  assert.deepEqual(calendarTitles(await call('calendar:cached')), []);
  assert.ok(
    calendarDeleteRequests.some(
      (request) =>
        /sync-collection/i.test(request.body) && request.body.includes(storedCalendarToken),
    ),
    'the next CalDAV change must send the token saved from the previous report',
  );

  // Disconnect the last account.
  const disconnectedA = await call('account:disconnect');
  assert.deepEqual(disconnectedA, { disconnected: true, revoked: false });
  assert.equal(await call('account:get'), null);
  assert.deepEqual(await call('account:list'), []);
  assert.ok(!fs.existsSync(path.join(cacheRoot, accountA.id)));
  assert.equal((await call('mail:cached')).emails.length, 0);
  assert.equal((await call('calendar:cached')).events.length, 0);
  console.log('ACCOUNT_SWITCH_SYNC_DISCONNECT ok');
}

async function testTokenRefresh(call, servers, store) {
  const { caldav } = servers;
  const tokenRequests = [];
  const revokeRequests = [];
  const originalFetch = global.fetch;

  global.fetch = async (url, init = {}) => {
    const body = String(init && init.body ? init.body : '');
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      tokenRequests.push(Object.fromEntries(new URLSearchParams(body)));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'fresh-access-token',
          refresh_token: 'rotated-refresh-token',
          expires_in: 3600,
        }),
      };
    }
    if (String(url) === 'https://oauth2.googleapis.com/revoke') {
      revokeRequests.push(Object.fromEntries(new URLSearchParams(body)));
      return { ok: true, status: 200, json: async () => ({}) };
    }
    throw new Error(`Unexpected network request in regression test: ${url}`);
  };

  try {
    caldav.allowBearer('fresh-access-token', 'oauth@daymail.test');
    const oauthAccount = store.addAccount({
      name: 'OAuth User',
      email: 'oauth@daymail.test',
      auth: 'oauth',
      provider: 'google',
      password: '',
      imap: { host: '127.0.0.1', port: servers.demoImap.port, secure: false },
      smtp: { host: '127.0.0.1', port: servers.demoSmtp.port, secure: false },
      caldav: { url: caldav.url },
      allowSelfSigned: false,
      oauth: {
        accessToken: 'stale-access-token',
        refreshToken: 'old-refresh-token',
        expiresAt: Date.now() - 60000,
      },
    });
    assert.equal(oauthAccount.email, 'oauth@daymail.test');
    assert.equal(oauthAccount.auth, 'oauth');
    assert.ok(!('password' in oauthAccount), 'public OAuth account must not expose password');
    assert.ok(!('oauth' in oauthAccount), 'public OAuth account must not expose tokens');

    const accountsPath = path.join(DATA_ROOT, 'accounts.json');
    noPlaintext(accountsPath, ['stale-access-token', 'old-refresh-token']);
    const cacheRoot = path.join(DATA_ROOT, 'account-cache');

    // The expired token must refresh before CalDAV requests, then save both new tokens.
    const requestStart = caldav.requests.length;
    const synced = await call('calendar:sync');
    assert.ok(calendarTitles(synced).includes('OAuth calendar event'));
    assert.equal(tokenRequests.length, 1, 'expired token must trigger one refresh request');
    assert.equal(tokenRequests[0].grant_type, 'refresh_token');
    assert.equal(tokenRequests[0].refresh_token, 'old-refresh-token');
    assert.equal(tokenRequests[0].client_id, 'regression-client-id');
    assert.equal(tokenRequests[0].client_secret, 'regression-client-secret');

    const syncRequests = caldav.requests.slice(requestStart);
    assert.ok(syncRequests.length >= 3, 'calendar sync must contact the local CalDAV server');
    assert.ok(
      syncRequests.every((request) => request.authorization === 'Bearer fresh-access-token'),
      'every calendar request must use the refreshed access token',
    );
    assert.ok(
      !caldav.requests.some((request) => request.authorization.includes('stale-access-token')),
      'the expired token must never reach the calendar server',
    );
    assert.ok(
      syncRequests.some((request) => request.path.includes('oauth%40daymail.test')),
      'the refreshed token must reach the OAuth account calendar home',
    );

    const stored = store.getFullAccount(oauthAccount.id);
    assert.equal(stored.oauth.accessToken, 'fresh-access-token');
    assert.equal(stored.oauth.refreshToken, 'rotated-refresh-token');
    assert.ok(stored.oauth.expiresAt > Date.now() + 1000);
    noPlaintext(accountsPath, [
      'fresh-access-token',
      'rotated-refresh-token',
      'stale-access-token',
      'old-refresh-token',
    ]);
    assert.ok(fs.existsSync(path.join(cacheRoot, oauthAccount.id, 'calendar.json')));

    // A valid access token must be reused without a new refresh request.
    const beforeSecondSync = caldav.requests.length;
    const syncedAgain = await call('calendar:sync');
    assert.ok(calendarTitles(syncedAgain).includes('OAuth calendar event'));
    assert.equal(tokenRequests.length, 1, 'a valid token must not trigger another refresh');
    const secondRequests = caldav.requests.slice(beforeSecondSync);
    assert.ok(secondRequests.length > 0);
    assert.ok(
      secondRequests.every((request) => request.authorization === 'Bearer fresh-access-token'),
      'a valid token must be reused for calendar requests',
    );
    const cached = await call('calendar:cached');
    assert.deepEqual(cached.calendars.map((calendar) => calendar.name), ['OAuth Calendar']);
    assert.deepEqual(calendarTitles(cached), ['OAuth calendar event']);

    // Disconnect must revoke the rotated refresh token and remove the local account.
    const disconnected = await call('account:disconnect');
    assert.deepEqual(disconnected, { disconnected: true, revoked: true });
    assert.equal(revokeRequests.length, 1);
    assert.equal(revokeRequests[0].token, 'rotated-refresh-token');
    assert.equal(await call('account:get'), null);
    assert.deepEqual(await call('account:list'), []);
    assert.ok(!fs.existsSync(path.join(cacheRoot, oauthAccount.id)));
  } finally {
    global.fetch = originalFetch;
  }
  console.log('TOKEN_REFRESH ok');
}

function findSeriesOccurrence(events, filename, occurrenceMs) {
  const event = events.find(
    (item) =>
      item.id.includes(`${filename}#`) && item.id.endsWith(`#o${occurrenceMs}`),
  );
  assert.ok(event, `missing occurrence ${filename} at ${occurrenceMs}`);
  return event;
}

function findFloatingOccurrence(events, date, startTime) {
  const event = events.find(
    (item) =>
      item.id.includes('floating.ics#') && item.date === date && item.startTime === startTime,
  );
  assert.ok(event, `missing floating occurrence ${date} ${startTime}`);
  return event;
}

function addMinutesToLocal(dateValue, clockValue, minutes) {
  const [year, month, day] = dateValue.split('-').map(Number);
  const [hour, minute] = clockValue.split(':').map(Number);
  const value = new Date(year, month - 1, day, hour, minute + minutes, 0, 0);
  return {
    date: `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    time: `${pad(value.getHours())}:${pad(value.getMinutes())}`,
  };
}

async function shiftSeriesToOccurrence(call, clicked, target) {
  const result = await call('calendar:save-event', {
    ...clicked,
    date: target.date,
    startTime: target.startTime,
    endTime: target.endTime,
    allDay: false,
    scope: 'series',
  });
  return result.events;
}

async function testSeriesShiftTimeZones(call, servers) {
  const { caldav, seriesImap, seriesSmtp } = servers;
  await call('account:save', accountConfig({
    name: 'Series User',
    email: 'series@daymail.test',
    password: 'series-pass',
    imap: seriesImap,
    smtp: seriesSmtp,
    caldavUrl: caldav.url,
  }));
  const synced = await call('calendar:sync');
  const initialEvents = synced.events;
  const storedEvents = () => caldav.getEvents('series@daymail.test', 'series');

  // New York spring change: click the March 10 09:00 EST occurrence and move it
  // to the March 17 09:00 EDT occurrence's displayed date and time.
  const nySpringClicked = findSeriesOccurrence(
    initialEvents,
    'ny-spring.ics',
    Date.UTC(2027, 2, 10, 14, 0),
  );
  const nySpringTarget = findSeriesOccurrence(
    initialEvents,
    'ny-spring.ics',
    Date.UTC(2027, 2, 17, 13, 0),
  );
  const afterNySpring = await shiftSeriesToOccurrence(call, nySpringClicked, nySpringTarget);
  const nySpringIcs = storedEvents()['ny-spring.ics'];
  assert.ok(
    nySpringIcs.includes('DTSTART;TZID=America/New_York:20270310T090000\r\n'),
    'spring date shift must keep the New York wall time',
  );
  assert.ok(
    nySpringIcs.includes('DTEND;TZID=America/New_York:20270310T100000\r\n'),
    'spring date shift must keep the New York end time',
  );
  assert.ok(nySpringIcs.includes('BEGIN:VTIMEZONE'), 'series must keep its time zone definition');
  const nySpringMoved = findSeriesOccurrence(
    afterNySpring,
    'ny-spring.ics',
    Date.UTC(2027, 2, 17, 13, 0),
  );
  assert.equal(nySpringMoved.date, nySpringTarget.date);
  assert.equal(nySpringMoved.startTime, nySpringTarget.startTime);
  assert.equal(nySpringMoved.endTime, nySpringTarget.endTime);

  // Shift the clicked post-DST occurrence later by one hour.
  const timeTargetStart = addMinutesToLocal(nySpringMoved.date, nySpringMoved.startTime, 60);
  const timeTargetEnd = addMinutesToLocal(nySpringMoved.date, nySpringMoved.endTime, 60);
  const afterNyTime = await shiftSeriesToOccurrence(call, nySpringMoved, {
    date: timeTargetStart.date,
    startTime: timeTargetStart.time,
    endTime: timeTargetEnd.time,
  });
  const nySpringTimeIcs = storedEvents()['ny-spring.ics'];
  assert.ok(
    nySpringTimeIcs.includes('DTSTART;TZID=America/New_York:20270310T100000\r\n'),
    'time shift must add one hour in the New York time zone',
  );
  assert.ok(
    nySpringTimeIcs.includes('DTEND;TZID=America/New_York:20270310T110000\r\n'),
    'time shift must keep the one-hour duration',
  );
  assert.ok(
    afterNyTime.some(
      (event) =>
        event.id.includes('ny-spring.ics#') &&
        event.date === timeTargetStart.date &&
        event.startTime === timeTargetStart.time &&
        event.endTime === timeTargetEnd.time,
    ),
    'shifted occurrence must show the entered local date and time',
  );

  // New York fall change: the November 3 09:00 EDT occurrence moves to the
  // November 10 09:00 EST occurrence's displayed date and time.
  const nyFallClicked = findSeriesOccurrence(
    initialEvents,
    'ny-fall.ics',
    Date.UTC(2027, 10, 3, 13, 0),
  );
  const nyFallTarget = findSeriesOccurrence(
    initialEvents,
    'ny-fall.ics',
    Date.UTC(2027, 10, 10, 14, 0),
  );
  const afterNyFall = await shiftSeriesToOccurrence(call, nyFallClicked, nyFallTarget);
  const nyFallIcs = storedEvents()['ny-fall.ics'];
  assert.ok(
    nyFallIcs.includes('DTSTART;TZID=America/New_York:20271103T090000\r\n'),
    'fall date shift must keep the New York wall time',
  );
  assert.ok(
    nyFallIcs.includes('DTEND;TZID=America/New_York:20271103T100000\r\n'),
    'fall date shift must keep the end time',
  );
  const nyFallMoved = findSeriesOccurrence(
    afterNyFall,
    'ny-fall.ics',
    Date.UTC(2027, 10, 10, 14, 0),
  );
  assert.equal(nyFallMoved.date, nyFallTarget.date);
  assert.equal(nyFallMoved.startTime, nyFallTarget.startTime);

  // Berlin spring change: the March 24 18:00 CET occurrence moves to the
  // March 31 18:00 CEST occurrence's displayed date and time.
  const berlinClicked = findSeriesOccurrence(
    initialEvents,
    'berlin-spring.ics',
    Date.UTC(2027, 2, 24, 17, 0),
  );
  const berlinTarget = findSeriesOccurrence(
    initialEvents,
    'berlin-spring.ics',
    Date.UTC(2027, 2, 31, 16, 0),
  );
  const afterBerlin = await shiftSeriesToOccurrence(call, berlinClicked, berlinTarget);
  const berlinIcs = storedEvents()['berlin-spring.ics'];
  assert.ok(
    berlinIcs.includes('DTSTART;TZID=Europe/Berlin:20270324T180000\r\n'),
    'Berlin date shift must keep the Berlin wall time',
  );
  assert.ok(
    berlinIcs.includes('DTEND;TZID=Europe/Berlin:20270324T190000\r\n'),
    'Berlin date shift must keep the Berlin end time',
  );
  const berlinMoved = findSeriesOccurrence(
    afterBerlin,
    'berlin-spring.ics',
    Date.UTC(2027, 2, 31, 16, 0),
  );
  assert.equal(berlinMoved.date, berlinTarget.date);
  assert.equal(berlinMoved.startTime, berlinTarget.startTime);

  // Floating series: shifting one week across the host DST change must keep 09:00.
  const floatingClicked = findFloatingOccurrence(initialEvents, '2027-03-10', '09:00');
  const floatingTarget = findFloatingOccurrence(initialEvents, '2027-03-17', '09:00');
  const afterFloating = await shiftSeriesToOccurrence(call, floatingClicked, floatingTarget);
  const floatingIcs = storedEvents()['floating.ics'];
  assert.ok(
    floatingIcs.includes('DTSTART:20270310T090000\r\n'),
    'floating date shift must keep the local clock time',
  );
  assert.ok(
    floatingIcs.includes('DTEND:20270310T100000\r\n'),
    'floating date shift must keep the end clock time',
  );
  assert.ok(
    afterFloating.some(
      (event) =>
        event.id.includes('floating.ics#') &&
        event.date === '2027-03-17' &&
        event.startTime === '09:00' &&
        event.endTime === '10:00',
    ),
    'floating shifted occurrence must stay at 09:00',
  );

  const disconnected = await call('account:disconnect');
  assert.deepEqual(disconnected, { disconnected: true, revoked: false });
  console.log('SERIES_SHIFT_TIMEZONES ok');
}

async function loadCalendarExpansionHelpers() {
  const tempDir = fs.mkdtempSync(path.join(__dirname, '.calendar-check-'));
  try {
    for (const name of ['calendar.ts', 'utils.ts']) {
      let source = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', name), 'utf8');
      if (name === 'calendar.ts') source = source.replace("from './utils'", "from './utils.ts'");
      if (name === 'utils.ts') {
        source = source
          .replace("from '../types'", "from './types.ts'")
          .replace("from '../data/datetime'", "from './datetime.ts'");
      }
      fs.writeFileSync(path.join(tempDir, name), source);
    }
    const datetimeSource = fs
      .readFileSync(path.join(__dirname, '..', 'src', 'data', 'datetime.ts'), 'utf8')
      .replace("from '../types'", "from './types.ts'");
    fs.writeFileSync(path.join(tempDir, 'datetime.ts'), datetimeSource);
    fs.writeFileSync(path.join(tempDir, 'types.ts'), 'export {};\n');
    const calendarModule = await import(pathToFileURL(path.join(tempDir, 'calendar.ts')).href);
    return {
      expandEventDays: calendarModule.expandEventDays,
      groupEventsByDate: calendarModule.groupEventsByDate,
    };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // The temp folder can stay if a module file is still locked.
    }
  }
}

async function testEmailDownloadName() {
  const tempDir = fs.mkdtempSync(path.join(__dirname, '.download-check-'));
  try {
    const utilsSource = fs
      .readFileSync(path.join(__dirname, '..', 'src', 'lib', 'utils.ts'), 'utf8')
      .replace("from '../types'", "from './types.ts'")
      .replace("from '../data/datetime'", "from './datetime.ts'");
    fs.writeFileSync(path.join(tempDir, 'utils.ts'), utilsSource);
    const datetimeSource = fs
      .readFileSync(path.join(__dirname, '..', 'src', 'data', 'datetime.ts'), 'utf8')
      .replace("from '../types'", "from './types.ts'");
    fs.writeFileSync(path.join(tempDir, 'datetime.ts'), datetimeSource);
    fs.writeFileSync(path.join(tempDir, 'types.ts'), 'export {};\n');
    const { emailDownloadName } = await import(pathToFileURL(path.join(tempDir, 'utils.ts')).href);
    assert.equal(
      emailDownloadName('Quarterly report: Q1/Q2 review?'),
      'Quarterly report Q1 Q2 review.eml',
      'download file names must replace unsafe characters',
    );
    assert.equal(emailDownloadName('   '), 'email.eml', 'empty subjects need a fallback name');
    assert.equal(emailDownloadName('..\\ / hidden ..'), 'hidden.eml', 'leading and trailing dots must be removed');
    assert.equal(emailDownloadName('CON'), 'email.eml', 'Windows device names need a fallback name');
    assert.equal(emailDownloadName('con.txt'), 'email.eml', 'Windows device names with dots need a fallback name');
    assert.equal(emailDownloadName('a'.repeat(100) + '. '), `${'a'.repeat(80)}.eml`, 'long subjects must be cut cleanly');
    console.log('EMAIL_DOWNLOAD_NAME ok');
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // The temp folder can stay if a module file is still locked.
    }
  }
}

async function testSeriesEditMoveAllDay(call, servers) {
  const { caldav, seriesImap, seriesSmtp } = servers;
  await call('account:save', accountConfig({
    name: 'Series User',
    email: 'series@daymail.test',
    password: 'series-pass',
    imap: seriesImap,
    smtp: seriesSmtp,
    caldavUrl: caldav.url,
  }));
  const synced = await call('calendar:sync');
  const sourceCalendar = synced.calendars.find((calendar) => calendar.name === 'Series');
  const targetCalendar = synced.calendars.find((calendar) => calendar.name === 'Series target');
  assert.ok(sourceCalendar, 'source calendar must sync');
  assert.ok(targetCalendar, 'target calendar must sync');
  const sourceStored = () => caldav.getEvents('series@daymail.test', 'series');
  const targetStored = () => caldav.getEvents('series@daymail.test', 'target');

  // Edit the whole series: title, notes, and location change on every occurrence.
  assert.equal(synced.events.filter((event) => event.id.includes('editable.ics#')).length, 5);
  const editableClicked = findSeriesOccurrence(
    synced.events,
    'editable.ics',
    Date.UTC(2027, 2, 10, 10, 0),
  );
  assert.equal(editableClicked.title, 'Weekly planning');
  const edited = await call('calendar:save-event', {
    ...editableClicked,
    title: 'Weekly planning updated',
    notes: 'Updated notes',
    location: 'Room B',
    scope: 'series',
  });
  const editableAfter = edited.events.filter((event) => event.id.includes('editable.ics#'));
  assert.equal(editableAfter.length, 5, 'series edit must keep every occurrence');
  for (const event of editableAfter) {
    assert.equal(event.title, 'Weekly planning updated');
    assert.equal(event.notes, 'Updated notes');
    assert.equal(event.location, 'Room B');
  }
  const editedIcs = sourceStored()['editable.ics'];
  assert.ok(editedIcs.includes('RRULE:FREQ=WEEKLY;COUNT=5\r\n'), 'series edit must keep the repeat rule');
  assert.ok(editedIcs.includes('SUMMARY:Weekly planning updated\r\n'));
  assert.ok(editedIcs.includes('DESCRIPTION:Updated notes\r\n'));
  assert.ok(editedIcs.includes('LOCATION:Room B\r\n'));

  // Delete one occurrence: the series stays and gains one EXDATE.
  const deletedOccurrenceMs = Date.UTC(2027, 2, 17, 10, 0);
  const deleteTarget = findSeriesOccurrence(edited.events, 'editable.ics', deletedOccurrenceMs);
  const afterDeleteOne = await deleteEvent({
    id: deleteTarget.id,
    scope: 'single',
  });
  const editableAfterDelete = afterDeleteOne.events.filter((event) =>
    event.id.includes('editable.ics#'),
  );
  assert.equal(editableAfterDelete.length, 4, 'single delete must remove only one occurrence');
  assert.ok(!editableAfterDelete.some((event) => event.id.endsWith(`#o${deletedOccurrenceMs}`)));
  assert.ok(
    editableAfterDelete.some((event) => event.id.endsWith(`#o${Date.UTC(2027, 2, 10, 10, 0)}`)),
    'other occurrences must remain after a single delete',
  );
  const deletedIcs = sourceStored()['editable.ics'];
  assert.ok(deletedIcs.includes('EXDATE'), 'single delete must add EXDATE to the master');
  assert.ok(deletedIcs.includes('RRULE:FREQ=WEEKLY;COUNT=5\r\n'));

  // Delete the whole series: the server resource is removed.
  const remainingOccurrence = editableAfterDelete[0];
  const afterDeleteSeries = await deleteEvent({
    id: remainingOccurrence.id,
    scope: 'series',
  });
  assert.equal(
    afterDeleteSeries.events.filter((event) => event.id.includes('editable.ics#')).length,
    0,
    'series delete must remove all occurrences',
  );
  assert.ok(!('editable.ics' in sourceStored()), 'series delete must remove the server resource');
  assert.equal(
    (await call('calendar:cached')).events.filter((event) => event.id.includes('editable.ics#')).length,
    0,
  );

  // Move one occurrence to another calendar: exclude it from the old series and
  // save a separate event in the target calendar.
  const beforeMove = await call('calendar:sync');
  const movableClicked = findSeriesOccurrence(
    beforeMove.events,
    'movable.ics',
    Date.UTC(2027, 3, 14, 9, 0),
  );
  assert.equal(movableClicked.title, 'Project sync');
  const movedResult = await call('calendar:save-event', {
    ...movableClicked,
    calendarId: targetCalendar.id,
    scope: 'single',
  });
  const oldMovable = movedResult.events.filter((event) => event.id.includes('movable.ics#'));
  assert.equal(oldMovable.length, 3, 'moved occurrence must leave the old series');
  assert.ok(!oldMovable.some((event) => event.id.endsWith(`#o${Date.UTC(2027, 3, 14, 9, 0)}`)));
  for (const occurrenceMs of [
    Date.UTC(2027, 3, 7, 9, 0),
    Date.UTC(2027, 3, 21, 9, 0),
    Date.UTC(2027, 3, 28, 9, 0),
  ]) {
    assert.ok(
      oldMovable.some((event) => event.id.endsWith(`#o${occurrenceMs}`)),
      'other occurrences must remain in the old series',
    );
  }
  const targetEvents = movedResult.events.filter(
    (event) => event.calendarId === targetCalendar.id,
  );
  assert.equal(targetEvents.length, 1, 'moved occurrence must appear in the target calendar');
  const movedOccurrence = targetEvents[0];
  assert.equal(movedOccurrence.title, 'Project sync');
  assert.equal(movedOccurrence.date, movableClicked.date);
  assert.equal(movedOccurrence.startTime, movableClicked.startTime);
  assert.equal(movedOccurrence.endTime, movableClicked.endTime);
  assert.ok(!movedOccurrence.recurring, 'moved occurrence must be a single event');
  const movableIcs = sourceStored()['movable.ics'];
  assert.ok(movableIcs.includes('EXDATE'), 'moving one occurrence must add EXDATE to the old series');
  assert.ok(movableIcs.includes('RRULE:FREQ=WEEKLY;COUNT=4\r\n'));
  const targetEntries = Object.values(targetStored());
  assert.equal(targetEntries.length, 1, 'target calendar must store one moved event');
  assert.ok(targetEntries[0].includes('SUMMARY:Project sync'));

  // Multi-day all-day event: the server's exclusive end date shows as an inclusive
  // last day, and expands to one display item for each day in the range.
  const allDayEvent = beforeMove.events.find((event) => event.id.includes('all-day.ics'));
  assert.ok(allDayEvent, 'multi-day all-day event must sync');
  assert.equal(allDayEvent.allDay, true);
  assert.equal(allDayEvent.title, 'Company offsite');
  assert.equal(allDayEvent.date, '2027-05-10');
  assert.equal(allDayEvent.endDate, '2027-05-13');
  const { expandEventDays, groupEventsByDate } = await loadCalendarExpansionHelpers();
  const expectedDays = ['2027-05-10', '2027-05-11', '2027-05-12', '2027-05-13'];
  const expandedDays = expandEventDays(allDayEvent);
  assert.deepEqual(expandedDays.map((event) => event.date), expectedDays);
  assert.ok(expandedDays.every((event) => event.allDay && event.id === allDayEvent.id));
  const grouped = groupEventsByDate([allDayEvent], '2027-05-10', '2027-05-13');
  assert.deepEqual([...grouped.keys()].sort(), expectedDays);
  for (const day of expectedDays) {
    assert.equal(grouped.get(day)?.[0]?.title, 'Company offsite');
  }

  // Editing the Last day saves the next day as the exclusive DTEND date.
  const allDayEdited = await call('calendar:save-event', {
    ...allDayEvent,
    allDay: true,
    date: '2027-05-10',
    endDate: '2027-05-15',
    startTime: '',
    endTime: '',
  });
  const allDayIcs = sourceStored()['all-day.ics'];
  assert.ok(allDayIcs.includes('DTSTART;VALUE=DATE:20270510\r\n'));
  assert.ok(
    allDayIcs.includes('DTEND;VALUE=DATE:20270516\r\n'),
    'all-day Last day must save the next day as the exclusive end date',
  );
  const allDayAfter = allDayEdited.events.find((event) => event.id.includes('all-day.ics'));
  assert.ok(allDayAfter);
  assert.equal(allDayAfter.endDate, '2027-05-15');
  assert.deepEqual(expandEventDays(allDayAfter).map((event) => event.date), [
    '2027-05-10',
    '2027-05-11',
    '2027-05-12',
    '2027-05-13',
    '2027-05-14',
    '2027-05-15',
  ]);

  const disconnected = await call('account:disconnect');
  assert.deepEqual(disconnected, { disconnected: true, revoked: false });
  console.log('SERIES_EDIT_MOVE_ALL_DAY ok');
}

async function waitFor(check, timeoutMs, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  throw new Error('Timed out waiting for a background sync update.');
}

function stopChildProcess(child) {
  if (!child || child.pid == null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => {
      try {
        child.kill();
      } catch {
        // The process already exited.
      }
    });
    return;
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // The process already exited.
  }
}

function runFreshElectronRestartProbe() {
  const probePath = path.join(__dirname, 'restart-probe.cjs');
  return new Promise((resolve, reject) => {
    // Forward --no-sandbox so the suite also runs as root (containers, CI).
    const args = app.commandLine.hasSwitch('no-sandbox') ? ['--no-sandbox', probePath] : [probePath];
    const child = spawn(process.execPath, args, {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, DAYMAIL_TEST_PROFILE: DATA_ROOT },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      stopChildProcess(child);
      finish(new Error('Fresh Electron restart probe timed out.'));
    }, 30000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code, signal) => {
      if (code !== 0) {
        finish(
          new Error(
            `Fresh Electron restart probe exited with ${code} (${signal || 'no signal'}).\nstdout:\n${stdout.slice(-4000)}\nstderr:\n${stderr.slice(-4000)}`,
          ),
        );
        return;
      }
      const line = stdout
        .split(/\r?\n/)
        .find((item) => item.startsWith('DAYMAIL_RESTART_PROBE '));
      if (!line) {
        finish(
          new Error(
            `Fresh Electron restart probe returned no result.\nstdout:\n${stdout.slice(-4000)}\nstderr:\n${stderr.slice(-4000)}`,
          ),
        );
        return;
      }
      try {
        finish(null, JSON.parse(line.slice('DAYMAIL_RESTART_PROBE '.length)));
      } catch (error) {
        finish(new Error(`Fresh Electron restart probe returned invalid JSON: ${error.message}`));
      }
    });
  });
}

async function testSettingsAndEmptyTrash(call, servers, store) {
  const { demoImap, demoSmtp, secondImap, secondSmtp } = servers;
  const quitActions = require(path.join(ELECTRON_DIR, 'quit-actions.cjs'));

  demoImap.appendTo('Trash', {
    from: 'Demo User <demo@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Demo trash one',
    date: new Date(Date.now() - 6 * 3600 * 1000),
    messageId: 'demo-trash-1',
    text: 'First old trash message.',
  });
  demoImap.appendTo('Trash', {
    from: 'Demo User <demo@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Demo trash two',
    date: new Date(Date.now() - 7 * 3600 * 1000),
    messageId: 'demo-trash-2',
    text: 'Second old trash message.',
  });
  secondImap.appendTo('Trash', {
    from: 'Second User <second@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Second trash one',
    date: new Date(Date.now() - 8 * 3600 * 1000),
    messageId: 'second-trash-1',
    text: 'Second account trash message.',
  });
  demoImap.appendTo('Junk', {
    from: 'Spam Sender <spam@example.org>',
    to: 'demo@daymail.test',
    subject: 'Demo spam one',
    date: new Date(Date.now() - 9 * 3600 * 1000),
    messageId: 'demo-spam-1',
    text: 'First spam message.',
  });
  secondImap.appendTo('Junk', {
    from: 'Spam Sender <spam@example.org>',
    to: 'second@daymail.test',
    subject: 'Second spam one',
    date: new Date(Date.now() - 10 * 3600 * 1000),
    messageId: 'second-spam-1',
    text: 'Second account spam message.',
  });

  assert.deepEqual(
    await call('settings:get'),
    {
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
    },
    'settings must start with safe defaults',
  );
  const savedSettings = await call('settings:save', {
    closeToTray: false,
    startWithWindows: true,
    emptyTrashOnExit: false,
    emptySpamOnExit: false,
    accentColor: 'ember',
    mailCheckInterval: 30,
    instantMail: true,
    mailListPreviewLines: 3,
    mailDownloadRange: '3m',
    maxAttachmentMb: 50,
    undoSendSeconds: 30,
    dateFormat: 'dmy-slash',
    timeFormat: '24h',
    replyInNewWindow: true,
    showFolderCounts: true,
    starredEmails: true,
    contactCircles: false,
    spellCheck: false,
    spellCheckLanguage: 'en-AU',
    hiddenMailButtons: ['replyAll', 'archive', 'delete'],
    hiddenComposeButtons: ['link', 'saveDraft'],
    ignored: 'value',
  });
  assert.deepEqual(savedSettings, {
    closeToTray: false,
    startWithWindows: true,
    emptyTrashOnExit: false,
    emptySpamOnExit: false,
    accentColor: 'ember',
    mailCheckInterval: 30,
    instantMail: true,
    mailListPreviewLines: 3,
    mailDownloadRange: '3m',
    maxAttachmentMb: 50,
    undoSendSeconds: 30,
    dateFormat: 'dmy-slash',
    timeFormat: '24h',
    replyInNewWindow: true,
    showFolderCounts: true,
    starredEmails: true,
    contactCircles: false,
    spellCheck: false,
    spellCheckLanguage: 'en-AU',
    hiddenMailButtons: ['replyAll', 'archive', 'delete'],
    hiddenComposeButtons: ['link', 'saveDraft'],
  });
  assert.deepEqual(await call('settings:get'), savedSettings);
  const settingsOnDisk = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'settings.json'), 'utf8'));
  assert.deepEqual(settingsOnDisk, savedSettings, 'settings must be saved on disk');
  const hiddenDownload = await call('settings:save', {
    ...savedSettings,
    hiddenMailButtons: ['download'],
  });
  assert.deepEqual(
    hiddenDownload.hiddenMailButtons,
    ['download'],
    'the Download email button must be a valid mail action button',
  );
  await call('settings:save', savedSettings);
  const invalidSettings = await call('settings:save', {
    startWithWindows: 'yes',
    emptySpamOnExit: 'yes',
    accentColor: 'neon',
    mailCheckInterval: 7,
    instantMail: 'yes',
    mailListPreviewLines: 9,
    mailDownloadRange: '12m',
    maxAttachmentMb: 7,
    undoSendSeconds: 7,
    dateFormat: 'neon-date',
    timeFormat: '25h',
    replyInNewWindow: 'yes',
    showFolderCounts: 'yes',
    starredEmails: 'yes',
    contactCircles: 'yes',
    spellCheck: 'yes',
    spellCheckLanguage: '../en',
    hiddenMailButtons: ['delete', 'made-up', 'delete', 7],
    hiddenComposeButtons: 'all',
  });
  assert.equal(
    invalidSettings.accentColor,
    'blue',
    'an unknown accent colour must fall back to Blue',
  );
  assert.equal(invalidSettings.mailCheckInterval, 60, 'an unknown check interval must fall back');
  assert.equal(invalidSettings.maxAttachmentMb, 20, 'an unknown attachment limit must fall back');
  assert.equal(invalidSettings.undoSendSeconds, 10, 'an unknown undo time must fall back');
  assert.equal(invalidSettings.instantMail, true, 'a non-boolean Instant Mail value must fall back');
  assert.equal(
    invalidSettings.replyInNewWindow,
    false,
    'a non-boolean reply window value must fall back to off',
  );
  assert.equal(
    invalidSettings.showFolderCounts,
    false,
    'a non-boolean folder email count value must fall back to off',
  );
  assert.equal(
    invalidSettings.starredEmails,
    false,
    'a non-boolean starred emails value must fall back to off',
  );
  assert.equal(invalidSettings.contactCircles, true, 'a non-boolean circle value must fall back');
  assert.equal(invalidSettings.spellCheck, true, 'a non-boolean spell check value must fall back');
  assert.equal(
    invalidSettings.spellCheckLanguage,
    'system',
    'a value that is not a language code must fall back to the system language',
  );
  assert.equal(
    invalidSettings.startWithWindows,
    false,
    'a non-boolean Windows startup value must fall back to off',
  );
  assert.equal(
    invalidSettings.emptySpamOnExit,
    false,
    'a non-boolean empty Spam on exit value must fall back to off',
  );
  assert.deepEqual(
    invalidSettings.hiddenMailButtons,
    ['delete'],
    'hidden email buttons must keep only known ids once',
  );
  assert.deepEqual(
    invalidSettings.hiddenComposeButtons,
    [],
    'invalid hidden compose button values must fall back to an empty list',
  );
  assert.equal(
    invalidSettings.mailListPreviewLines,
    2,
    'an unknown email list preview line count must fall back to 2 lines',
  );
  assert.equal(
    invalidSettings.mailDownloadRange,
    '1m',
    'an unknown download range must fall back to one month',
  );
  assert.equal(
    invalidSettings.dateFormat,
    'mdy-abbr',
    'an unknown date format must fall back to the default date format',
  );
  assert.equal(
    invalidSettings.timeFormat,
    '12h',
    'an unknown time format must fall back to 12-hour time',
  );
  const settingsStore = require(path.join(ELECTRON_DIR, 'settings-store.cjs'));
  assert.equal(settingsStore.DATE_FORMATS.length, 12, 'Daymail must offer 12 date formats');
  assert.equal(settingsStore.TIME_FORMATS.length, 4, 'Daymail must offer 4 time formats');
  for (const dateFormat of settingsStore.DATE_FORMATS) {
    for (const timeFormat of settingsStore.TIME_FORMATS) {
      const combo = await call('settings:save', { dateFormat, timeFormat });
      assert.equal(combo.dateFormat, dateFormat, `date format ${dateFormat} must save`);
      assert.equal(combo.timeFormat, timeFormat, `time format ${timeFormat} must save`);
    }
  }
  const noPreviewSettings = await call('settings:save', { mailListPreviewLines: 0 });
  assert.equal(
    noPreviewSettings.mailListPreviewLines,
    0,
    'zero preview lines must hide the email list preview',
  );
  assert.deepEqual(await call('settings:save', savedSettings), savedSettings);
  const spamOnlySetting = await call('settings:save', {
    ...savedSettings,
    emptySpamOnExit: true,
  });
  assert.equal(spamOnlySetting.emptySpamOnExit, true, 'empty Spam on exit must save on its own');
  assert.equal(
    spamOnlySetting.emptyTrashOnExit,
    false,
    'empty Spam on exit must not turn on Empty Trash on exit',
  );
  assert.deepEqual(await call('settings:save', savedSettings), savedSettings);

  const accountA = await call(
    'account:save',
    accountConfig({
      name: 'Demo User',
      email: 'demo@daymail.test',
      password: 'demo-pass',
      imap: demoImap,
      smtp: demoSmtp,
      caldavUrl: '',
    }),
  );
  const firstSync = await call('mail:sync');
  assert.ok(mailSubjects(firstSync).includes('Demo trash one'));
  assert.ok(mailSubjects(firstSync).includes('Demo trash two'));
  assert.ok(mailSubjects(firstSync).includes('Demo spam one'));

  await assert.rejects(
    call('mail:empty-trash', { accountId: 'missing-account' }),
    /no longer connected/,
    'Empty Trash must not fall back to the active account',
  );
  await assert.rejects(
    call('mail:empty-spam', { accountId: 'missing-account' }),
    /no longer connected/,
    'Empty Spam must not fall back to the active account',
  );
  assert.equal(demoImap.messageCount('Trash'), 2);
  assert.equal(demoImap.messageCount('Junk'), 1);

  const emptiedA = await call('mail:empty-trash', { accountId: accountA.id });
  assert.equal(emptiedA.emptied, 2, 'Empty Trash must delete every message in the server Trash folder');
  assert.equal(demoImap.messageCount('Trash'), 0, 'the server Trash folder must be empty after Empty Trash');
  assert.ok(
    !mailSubjects(await call('mail:cached')).some((subject) => subject.startsWith('Demo trash')),
    'cached Trash messages must be removed',
  );
  const cacheAfterEmptyA = store.readCache(accountA.id, 'mail.json', null);
  assert.ok(!Object.values(cacheAfterEmptyA.emails).some((email) => email.folder === 'trash'));

  const accountB = await call(
    'account:save',
    accountConfig({
      name: 'Second User',
      email: 'second@daymail.test',
      password: 'second-pass',
      imap: secondImap,
      smtp: secondSmtp,
      caldavUrl: '',
    }),
  );
  await call('mail:sync');
  assert.ok(mailSubjects(await call('mail:cached')).includes('Second trash one'));
  assert.ok(mailSubjects(await call('mail:cached')).includes('Second spam one'));
  assert.equal((await call('account:get')).id, accountB.id);

  // With the option off, quit cleanup must not touch Trash.
  demoImap.appendTo('Trash', {
    from: 'Demo User <demo@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Demo trash on exit',
    messageId: 'demo-trash-exit',
    text: 'Added before exit.',
  });
  secondImap.appendTo('Trash', {
    from: 'Second User <second@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Second trash on exit',
    messageId: 'second-trash-exit',
    text: 'Added before exit.',
  });
  assert.equal(await quitActions.runQuitCleanup(), null, 'quit cleanup must do nothing when both options are off');
  assert.equal(demoImap.messageCount('Trash'), 1);
  assert.equal(secondImap.messageCount('Trash'), 2);
  assert.equal(demoImap.messageCount('Junk'), 1);
  assert.equal(secondImap.messageCount('Junk'), 1);

  // Spam cleanup is separate from Empty Trash on exit.
  await call('settings:save', { emptySpamOnExit: true, emptyTrashOnExit: false });
  const spamCleanup = await quitActions.runQuitCleanup();
  assert.equal(spamCleanup.length, 2);
  assert.equal(
    spamCleanup.find((item) => item.accountId === accountA.id).emptied,
    1,
    'Spam exit cleanup must empty the first account Spam folder',
  );
  assert.equal(
    spamCleanup.find((item) => item.accountId === accountB.id).emptied,
    1,
    'Spam exit cleanup must empty the second account Spam folder',
  );
  assert.equal(demoImap.messageCount('Junk'), 0);
  assert.equal(secondImap.messageCount('Junk'), 0);
  assert.equal(demoImap.messageCount('Trash'), 1, 'Spam exit cleanup must not empty Trash');
  assert.equal(secondImap.messageCount('Trash'), 2, 'Spam exit cleanup must not empty Trash');
  const spamCacheA = store.readCache(accountA.id, 'mail.json', null);
  const spamCacheB = store.readCache(accountB.id, 'mail.json', null);
  assert.ok(!Object.values(spamCacheA.emails).some((email) => email.folder === 'spam'));
  assert.ok(!Object.values(spamCacheB.emails).some((email) => email.folder === 'spam'));
  assert.ok(
    Object.values(spamCacheB.emails).some((email) => email.folder === 'trash'),
    'Spam exit cleanup must keep cached Trash mail',
  );

  // Empty Trash on exit must not clean Spam when the Spam setting is off.
  demoImap.appendTo('Junk', {
    from: 'Spam Sender <spam@example.org>',
    to: 'demo@daymail.test',
    subject: 'Demo spam kept on Trash cleanup',
    date: new Date(),
    messageId: 'demo-spam-keep-trash',
    text: 'Spam must stay.',
  });
  secondImap.appendTo('Junk', {
    from: 'Spam Sender <spam@example.org>',
    to: 'second@daymail.test',
    subject: 'Second spam kept on Trash cleanup',
    date: new Date(),
    messageId: 'second-spam-keep-trash',
    text: 'Spam must stay.',
  });

  await call('settings:save', { emptyTrashOnExit: true, emptySpamOnExit: false });
  const cleanup = await quitActions.runQuitCleanup();
  assert.equal(cleanup.length, 2);
  assert.equal(
    cleanup.find((item) => item.accountId === accountA.id).emptied,
    1,
    'quit cleanup must empty the new Trash message for the first account',
  );
  assert.equal(
    cleanup.find((item) => item.accountId === accountB.id).emptied,
    2,
    'quit cleanup must empty Trash for the second account',
  );
  assert.equal(demoImap.messageCount('Trash'), 0, 'quit cleanup must empty Trash for the first account');
  assert.equal(secondImap.messageCount('Trash'), 0, 'quit cleanup must empty Trash for the second account');
  assert.equal(demoImap.messageCount('Junk'), 1, 'Empty Trash on exit must not clean Spam');
  assert.equal(secondImap.messageCount('Junk'), 1, 'Empty Trash on exit must not clean Spam');
  const cacheA = store.readCache(accountA.id, 'mail.json', null);
  const cacheB = store.readCache(accountB.id, 'mail.json', null);
  assert.ok(!Object.values(cacheA.emails).some((email) => email.folder === 'trash'));
  assert.ok(!Object.values(cacheB.emails).some((email) => email.folder === 'trash'));
  assert.ok(Object.values(cacheA.emails).some((email) => email.folder === 'inbox'));
  assert.ok(Object.values(cacheB.emails).some((email) => email.folder === 'inbox'));

  // With both settings on, quit cleanup empties Trash and Spam for both accounts.
  demoImap.appendTo('Trash', {
    from: 'Demo User <demo@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Demo trash both on',
    date: new Date(),
    messageId: 'demo-trash-both',
    text: 'Trash before exit.',
  });
  secondImap.appendTo('Trash', {
    from: 'Second User <second@daymail.test>',
    to: 'Maya <maya@example.org>',
    subject: 'Second trash both on',
    date: new Date(),
    messageId: 'second-trash-both',
    text: 'Trash before exit.',
  });
  await call('settings:save', { emptyTrashOnExit: true, emptySpamOnExit: true });
  const bothCleanup = await quitActions.runQuitCleanup();
  assert.equal(bothCleanup.length, 2);
  const demoBoth = bothCleanup.find((item) => item.accountId === accountA.id);
  assert.equal(demoBoth.trashEmptied, 1, 'both settings must empty Trash');
  assert.equal(demoBoth.spamEmptied, 1, 'both settings must empty Spam');
  assert.equal(demoBoth.emptied, 2);
  assert.equal(demoImap.messageCount('Trash'), 0);
  assert.equal(demoImap.messageCount('Junk'), 0);
  assert.equal(secondImap.messageCount('Trash'), 0);
  assert.equal(secondImap.messageCount('Junk'), 0);
  console.log('SETTINGS_AND_EMPTY_TRASH ok');
  await call('settings:save', { emptyTrashOnExit: false, emptySpamOnExit: false });

  assert.equal((await call('account:disconnect')).disconnected, true);
  assert.equal((await call('account:disconnect')).disconnected, true);
  assert.deepEqual(await call('account:list'), []);

  // A server without a Trash folder must not fail Empty Trash or quit cleanup.
  const noTrashStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'notrash@daymail.test',
        subject: 'Still in Inbox',
        messageId: 'notrash-inbox-1',
        hoursAgo: 1,
      }),
    ],
  });
  delete noTrashStorage[''].folders.Trash;
  delete noTrashStorage[''].folders.Junk;
  const noTrashImap = await startImapServer({
    user: 'notrash@daymail.test',
    password: 'notrash-pass',
    storage: noTrashStorage,
  });
  const noTrashSmtp = await startSmtpServer({
    user: 'notrash@daymail.test',
    password: 'notrash-pass',
  });
  try {
    const noTrashAccount = await call(
      'account:save',
      accountConfig({
        name: 'No Trash User',
        email: 'notrash@daymail.test',
        password: 'notrash-pass',
        imap: { port: noTrashImap.port },
        smtp: { port: noTrashSmtp.port },
        caldavUrl: '',
      }),
    );
    const noTrashSync = await call('mail:sync');
    assert.ok(!noTrashSync.folders.some((folder) => folder.id === 'trash'));
    const emptyMissing = await call('mail:empty-trash', { accountId: noTrashAccount.id });
    assert.equal(emptyMissing.emptied, 0, 'Empty Trash must do nothing when the server has no Trash folder');
    assert.ok(mailSubjects(await call('mail:cached')).includes('Still in Inbox'));

    await call('settings:save', { emptyTrashOnExit: true });
    const noTrashCleanup = await quitActions.runQuitCleanup();
    assert.equal(noTrashCleanup.length, 1);
    assert.equal(noTrashCleanup[0].emptied, 0);
    assert.equal(noTrashCleanup[0].error, undefined);
    const noTrashCache = store.readCache(noTrashAccount.id, 'mail.json', null);
    assert.ok(
      Object.values(noTrashCache.emails).some((email) => email.folder === 'inbox'),
      'quit cleanup must keep Inbox mail on a server without a Trash folder',
    );

    await call('settings:save', { emptyTrashOnExit: false, emptySpamOnExit: true });
    const noSpamCleanup = await quitActions.runQuitCleanup();
    assert.equal(noSpamCleanup.length, 1);
    assert.equal(noSpamCleanup[0].emptied, 0);
    assert.equal(noSpamCleanup[0].error, undefined);
    const noSpamCache = store.readCache(noTrashAccount.id, 'mail.json', null);
    assert.ok(
      Object.values(noSpamCache.emails).some((email) => email.folder === 'inbox'),
      'quit cleanup must keep Inbox mail on a server without a Spam folder',
    );
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await noTrashImap.close();
    await noTrashSmtp.close();
  }
  assert.deepEqual(await call('account:list'), []);
  await call('settings:save', {
    closeToTray: true,
    emptyTrashOnExit: false,
    emptySpamOnExit: false,
  });
}

async function testMoveEmailsToFolderUndo(call) {
  const moveStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'move@daymail.test',
        subject: 'Move inbox one',
        messageId: 'move-inbox-1',
        hoursAgo: 1,
      }),
      inboxMessage({
        to: 'move@daymail.test',
        subject: 'Move inbox two',
        messageId: 'move-inbox-2',
        hoursAgo: 2,
      }),
    ],
    sent: [
      inboxMessage({
        to: 'someone@example.org',
        subject: 'Move sent one',
        messageId: 'move-sent-1',
        hoursAgo: 3,
        flags: ['\\Seen'],
      }),
    ],
  });
  moveStorage.INBOX.folders = { Work: { messages: [] } };
  moveStorage[''].folders.Projects = { messages: [], folders: { Alpha: { messages: [] } } };
  const moveImap = await startImapServer({
    user: 'move@daymail.test',
    password: 'move-pass',
    storage: moveStorage,
  });
  const moveSmtp = await startSmtpServer({
    user: 'move@daymail.test',
    password: 'move-pass',
  });
  try {
    await call(
      'account:save',
      accountConfig({
        name: 'Move User',
        email: 'move@daymail.test',
        password: 'move-pass',
        imap: { port: moveImap.port },
        smtp: { port: moveSmtp.port },
        caldavUrl: '',
      }),
    );
    const synced = await call('mail:sync');
    assert.ok(
      synced.folders.some((folder) => folder.id === 'box:Projects'),
      'custom server folders must be available as drop targets',
    );
    const inboxChild = synced.folders.find((folder) => folder.id === 'box:INBOX/Work');
    const projectsFolder = synced.folders.find((folder) => folder.id === 'box:Projects');
    const projectsChild = synced.folders.find((folder) => folder.id === 'box:Projects/Alpha');
    assert.ok(inboxChild, 'folders under Inbox must be listed');
    assert.equal(inboxChild.name, 'Work', 'a child folder must keep its own short name');
    assert.equal(inboxChild.parent, 'inbox', 'folders under Inbox must belong to the Inbox tree');
    assert.equal(inboxChild.label, 'Inbox / Work');
    assert.ok(projectsFolder, 'a parent folder with children must be listed');
    assert.equal(projectsFolder.parent, undefined, 'a top-level folder has no parent');
    assert.ok(projectsChild, 'a nested folder must be listed');
    assert.equal(projectsChild.name, 'Alpha');
    assert.equal(projectsChild.parent, 'box:Projects', 'nested folders must link to their parent folder');
    assert.equal(projectsChild.label, 'Projects / Alpha');
    const cached = await call('mail:cached');
    const bySubject = new Map(cached.emails.map((email) => [email.subject, email]));
    const inboxOne = bySubject.get('Move inbox one');
    const inboxTwo = bySubject.get('Move inbox two');
    const sentOne = bySubject.get('Move sent one');
    assert.ok(inboxOne && inboxTwo && sentOne, 'seed messages must be in the cache');
    assert.equal(moveImap.messageCount('INBOX'), 2);
    assert.equal(moveImap.messageCount('Sent'), 1);
    assert.equal(moveImap.messageCount('Projects'), 0);

    const source = await call('mail:get-source', { emailId: inboxOne.id });
    assert.equal(typeof source.source, 'string', 'message source must return raw text');
    assert.ok(source.source.includes('Subject: Move inbox one'), 'raw source must include the Subject header');
    assert.ok(source.source.includes('Message-ID: <move-inbox-1@test.local>'), 'raw source must include the Message-ID header');
    assert.ok(
      source.source.includes('Message body for Move inbox one.'),
      'raw source must include the original body text',
    );
    await assert.rejects(
      call('mail:get-source', { emailId: 'missing-message' }),
      /no longer available/,
      'View Source must report a message that is not in the cache',
    );

    await assert.rejects(
      call('mail:move', { ids: [inboxOne.id], target: 'starred' }),
      /real folder/,
      'a virtual folder must not be a move target',
    );

    // Mark as Spam moves the message to the Spam folder; Not Spam moves it back.
    const spammed = await call('mail:move', { ids: [inboxOne.id], target: 'spam' });
    assert.ok(spammed.folders.some((folder) => folder.id === 'spam'));
    assert.equal(
      moveImap.messageCount('INBOX'),
      1,
      'marking as spam must remove the message from Inbox on the server',
    );
    assert.equal(
      moveImap.messageCount('Junk'),
      1,
      'marking as spam must move the message to the Spam folder on the server',
    );
    const afterSpam = await call('mail:cached');
    assert.equal(
      afterSpam.emails.find((item) => item.id === inboxOne.id).folder,
      'spam',
      'the cached message must move to Spam',
    );
    const sourceInSpam = await call('mail:get-source', { emailId: inboxOne.id });
    assert.ok(
      sourceInSpam.source.includes('Subject: Move inbox one'),
      'View Source must still work after a message moves folders',
    );
    const notSpammed = await call('mail:move', { ids: [inboxOne.id], target: 'inbox' });
    assert.ok(notSpammed.folders.some((folder) => folder.id === 'inbox'));
    assert.equal(
      moveImap.messageCount('INBOX'),
      2,
      'Not Spam must put the message back in Inbox on the server',
    );
    assert.equal(moveImap.messageCount('Junk'), 0, 'Not Spam must remove the message from Spam');
    const afterNotSpam = await call('mail:cached');
    assert.equal(
      afterNotSpam.emails.find((item) => item.id === inboxOne.id).folder,
      'inbox',
      'the cached message must move back to Inbox',
    );

    // Bulk Not Spam moves several checked Spam messages back to Inbox at once.
    await call('mail:move', { ids: [inboxOne.id, inboxTwo.id], target: 'spam' });
    assert.equal(moveImap.messageCount('INBOX'), 0);
    assert.equal(moveImap.messageCount('Junk'), 2);
    const bulkNotSpammed = await call('mail:move', {
      ids: [inboxOne.id, inboxTwo.id],
      target: 'inbox',
    });
    assert.ok(bulkNotSpammed.folders.some((folder) => folder.id === 'inbox'));
    assert.equal(moveImap.messageCount('INBOX'), 2, 'bulk Not Spam must put all messages in Inbox');
    assert.equal(moveImap.messageCount('Junk'), 0, 'bulk Not Spam must remove all messages from Spam');
    const afterBulkNotSpam = await call('mail:cached');
    for (const id of [inboxOne.id, inboxTwo.id]) {
      assert.equal(
        afterBulkNotSpam.emails.find((item) => item.id === id).folder,
        'inbox',
        'bulk Not Spam must move every cached message back to Inbox',
      );
    }

    const moved = await call('mail:move', {
      ids: [inboxOne.id, inboxTwo.id, sentOne.id],
      target: 'box:Projects',
    });
    assert.ok(moved.folders.some((folder) => folder.id === 'box:Projects'));
    assert.equal(
      moveImap.messageCount('INBOX'),
      0,
      'moving to a custom folder must remove mail from Inbox on the server',
    );
    assert.equal(
      moveImap.messageCount('Sent'),
      0,
      'moving to a custom folder must remove mail from Sent on the server',
    );
    assert.equal(
      moveImap.messageCount('Projects'),
      3,
      'moving must store messages in the custom folder on the server',
    );
    const afterMove = await call('mail:cached');
    for (const email of afterMove.emails.filter((item) =>
      [inboxOne.id, inboxTwo.id, sentOne.id].includes(item.id),
    )) {
      assert.equal(email.folder, 'box:Projects');
    }

    // Undo moves each message back to its first folder on the server.
    await Promise.all([
      call('mail:move', { ids: [inboxOne.id, inboxTwo.id], target: 'inbox' }),
      call('mail:move', { ids: [sentOne.id], target: 'sent' }),
    ]);
    assert.equal(
      moveImap.messageCount('Projects'),
      0,
      'Undo must remove mail from the custom folder on the server',
    );
    assert.equal(moveImap.messageCount('INBOX'), 2, 'Undo must put Inbox mail back on the server');
    assert.equal(moveImap.messageCount('Sent'), 1, 'Undo must put Sent mail back on the server');
    const afterUndo = await call('mail:cached');
    assert.equal(afterUndo.emails.find((item) => item.id === inboxOne.id).folder, 'inbox');
    assert.equal(afterUndo.emails.find((item) => item.id === sentOne.id).folder, 'sent');
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await moveImap.close();
    await moveSmtp.close();
  }
  console.log('MOVE_TO_FOLDER_UNDO ok');
}

async function testFolderManagement(call) {
  const folderStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'folders@daymail.test',
        subject: 'Folder management mail one',
        messageId: 'folder-manage-1',
        hoursAgo: 1,
      }),
      inboxMessage({
        to: 'folders@daymail.test',
        subject: 'Folder management mail two',
        messageId: 'folder-manage-2',
        hoursAgo: 2,
        flags: ['\\Seen'],
      }),
    ],
  });
  folderStorage[''].folders.Projects = {
    messages: [],
    folders: {
      Alpha: { messages: [] },
    },
  };
  const folderImap = await startImapServer({
    user: 'folders@daymail.test',
    password: 'folders-pass',
    storage: folderStorage,
  });
  const folderSmtp = await startSmtpServer({
    user: 'folders@daymail.test',
    password: 'folders-pass',
  });
  try {
    const account = await call(
      'account:save',
      accountConfig({
        name: 'Folder Manager',
        email: 'folders@daymail.test',
        password: 'folders-pass',
        imap: { port: folderImap.port },
        smtp: { port: folderSmtp.port },
        caldavUrl: '',
      }),
    );
    const synced = await call('mail:sync');
    assert.ok(synced.folders.some((folder) => folder.id === 'box:Projects'));
    assert.ok(synced.folders.some((folder) => folder.id === 'box:Projects/Alpha'));
    const cached = await call('mail:cached');
    const firstMail = cached.emails.find((email) => email.subject === 'Folder management mail one');
    const secondMail = cached.emails.find((email) => email.subject === 'Folder management mail two');
    assert.ok(firstMail && secondMail, 'seed mail must be cached');

    // Create top-level and nested folders.
    const createdTop = await call('mail:create-folder', { name: 'Invoices' });
    assert.equal(createdTop.folderId, 'box:Invoices');
    assert.equal(createdTop.account.id, account.id);
    assert.ok(
      createdTop.folders.some(
        (folder) => folder.id === 'box:Invoices' && folder.label === 'Invoices' && folder.total === 0,
      ),
      'a new top-level folder must appear with a zero count',
    );
    assert.equal(folderImap.hasMailbox('Invoices'), true, 'CREATE must make the folder on the server');
    const createdNested = await call('mail:create-folder', {
      name: '2026',
      parentId: 'box:Projects',
    });
    assert.equal(createdNested.folderId, 'box:Projects/2026');
    const nestedFolder = createdNested.folders.find((folder) => folder.id === 'box:Projects/2026');
    assert.equal(nestedFolder.parent, 'box:Projects');
    assert.equal(nestedFolder.label, 'Projects / 2026');
    assert.equal(folderImap.hasMailbox('Projects/2026'), true, 'a child folder must be created on the server');

    // Invalid names, duplicate names, and missing parents must fail clearly.
    await assert.rejects(call('mail:create-folder', { name: '   ' }), /Enter a folder name/);
    await assert.rejects(call('mail:create-folder', { name: 'Bad/Name' }), /cannot include/);
    await assert.rejects(call('mail:create-folder', { name: 'Invoices' }), /already exists/);
    await assert.rejects(
      call('mail:create-folder', { name: 'Child', parentId: 'box:Missing' }),
      /parent folder is no longer/,
    );
    await assert.rejects(
      call('mail:create-folder', { name: '2026', parentId: 'box:Projects' }),
      /already exists/,
    );

    // Save favourite, rule, and sync-folder links so rename and move can update them.
    await call('account:favorite-folders', {
      accountId: account.id,
      favoriteFolders: ['inbox', 'box:Projects', 'box:Projects/Alpha', 'box:Projects/2026'],
    });
    await call('account:rules', {
      accountId: account.id,
      rules: [
        { id: 'folder-rule', field: 'subject', contains: 'invoice', target: 'box:Projects' },
      ],
    });
    await call('account:sync-folders', {
      accountId: account.id,
      syncFolders: ['inbox', 'box:Projects', 'box:Projects/Alpha', 'box:Projects/2026', 'box:Invoices'],
    });

    // Put cached mail into the custom folder and its child before the rename and move.
    await call('mail:move', { ids: [firstMail.id], target: 'box:Projects' });
    await call('mail:move', { ids: [secondMail.id], target: 'box:Projects/2026' });
    assert.equal(folderImap.messageCount('Projects'), 1);
    assert.equal(folderImap.messageCount('Projects/2026'), 1);

    // Rename the parent folder. Its children and all saved links must follow.
    await assert.rejects(
      call('mail:rename-folder', { id: 'sent', name: 'Outbox' }),
      /Only folders you created/,
    );
    await assert.rejects(
      call('mail:rename-folder', { id: 'box:Projects', name: 'Projects' }),
      /different folder name/,
    );
    await assert.rejects(
      call('mail:rename-folder', { id: 'box:Projects', name: 'Invoices' }),
      /already exists/,
    );
    const renamed = await call('mail:rename-folder', { id: 'box:Projects', name: 'Clients' });
    assert.equal(renamed.folderId, 'box:Clients');
    assert.equal(renamed.renamedFolders['box:Projects'], 'box:Clients');
    assert.equal(renamed.renamedFolders['box:Projects/Alpha'], 'box:Clients/Alpha');
    assert.equal(renamed.renamedFolders['box:Projects/2026'], 'box:Clients/2026');
    assert.ok(renamed.folders.some((folder) => folder.id === 'box:Clients' && folder.label === 'Clients'));
    assert.equal(
      renamed.folders.find((folder) => folder.id === 'box:Clients/Alpha')?.parent,
      'box:Clients',
      'a child folder must follow its renamed parent',
    );
    assert.equal(folderImap.hasMailbox('Clients'), true, 'RENAME must create the new folder path');
    assert.equal(folderImap.hasMailbox('Clients/Alpha'), true, 'RENAME must move child folders');
    assert.equal(folderImap.hasMailbox('Clients/2026'), true);
    assert.equal(folderImap.hasMailbox('Projects'), false, 'RENAME must remove the old folder path');
    assert.equal(folderImap.messageCount('Clients'), 1, 'RENAME must keep parent-folder messages');
    assert.equal(folderImap.messageCount('Clients/2026'), 1, 'RENAME must keep child-folder messages');
    const afterRenameMail = await call('mail:cached');
    assert.equal(
      afterRenameMail.emails.find((email) => email.id === firstMail.id).folder,
      'box:Clients',
      'cached mail must follow the renamed folder',
    );
    assert.equal(
      afterRenameMail.emails.find((email) => email.id === secondMail.id).folder,
      'box:Clients/2026',
      'cached mail in a child folder must follow the renamed parent',
    );
    assert.equal(
      renamed.account.favoriteFolders.includes('box:Clients'),
      true,
      'favourite folders must follow the renamed folder',
    );
    assert.equal(renamed.account.favoriteFolders.includes('box:Clients/Alpha'), true);
    assert.equal(renamed.account.favoriteFolders.includes('box:Projects'), false);
    assert.equal(renamed.account.rules[0].target, 'box:Clients', 'email rules must follow the renamed folder');
    assert.equal(renamed.account.syncFolders.includes('box:Clients'), true);
    assert.equal(renamed.account.syncFolders.includes('box:Clients/2026'), true);
    assert.deepEqual(
      renamed.account.favoriteFolders.filter((id) => !renamed.account.syncFolders.includes(id)),
      [],
      'favourites and sync folders must agree after the rename',
    );
    const renamedSource = await call('mail:get-source', { emailId: secondMail.id });
    assert.ok(renamedSource.source.includes('Subject: Folder management mail two'));

    // A folder cannot move into itself or one of its children.
    await assert.rejects(
      call('mail:move-folder', { id: 'box:Clients', parentId: 'box:Clients/Alpha' }),
      /cannot be moved into itself/,
    );
    await assert.rejects(
      call('mail:move-folder', { id: 'box:Clients', parentId: null }),
      /already in that location/,
    );
    await assert.rejects(
      call('mail:move-folder', { id: 'inbox', parentId: null }),
      /Only folders you created/,
    );
    await assert.rejects(
      call('mail:move-folder', { id: 'box:Clients/Alpha', parentId: 'box:Missing' }),
      /parent folder is no longer/,
    );

    // Move a child folder under Invoices.
    const movedChild = await call('mail:move-folder', {
      id: 'box:Clients/Alpha',
      parentId: 'box:Invoices',
    });
    assert.equal(movedChild.folderId, 'box:Invoices/Alpha');
    assert.equal(movedChild.renamedFolders['box:Clients/Alpha'], 'box:Invoices/Alpha');
    const alpha = movedChild.folders.find((folder) => folder.id === 'box:Invoices/Alpha');
    assert.ok(alpha, 'the moved folder must appear under its new parent');
    assert.equal(alpha.parent, 'box:Invoices');
    assert.equal(alpha.label, 'Invoices / Alpha');
    assert.equal(folderImap.hasMailbox('Invoices/Alpha'), true);
    assert.equal(folderImap.hasMailbox('Clients/Alpha'), false);
    assert.ok(movedChild.account.favoriteFolders.includes('box:Invoices/Alpha'));
    assert.ok(movedChild.account.syncFolders.includes('box:Invoices/Alpha'));
    assert.ok(!movedChild.account.favoriteFolders.includes('box:Clients/Alpha'));

    // Move a child folder with cached mail to the top level.
    const movedTop = await call('mail:move-folder', { id: 'box:Clients/2026', parentId: null });
    assert.equal(movedTop.folderId, 'box:2026');
    assert.equal(movedTop.folders.find((folder) => folder.id === 'box:2026')?.parent, undefined);
    assert.equal(folderImap.hasMailbox('2026'), true);
    assert.equal(folderImap.hasMailbox('Clients/2026'), false);
    assert.equal(folderImap.messageCount('2026'), 1);
    const afterMoveMail = await call('mail:cached');
    assert.equal(
      afterMoveMail.emails.find((email) => email.id === secondMail.id).folder,
      'box:2026',
      'cached mail in a moved child folder must follow the folder',
    );
    assert.ok(movedTop.account.favoriteFolders.includes('box:2026'));
    assert.ok(movedTop.account.syncFolders.includes('box:2026'));
    const movedSource = await call('mail:get-source', { emailId: secondMail.id });
    assert.ok(movedSource.source.includes('Subject: Folder management mail two'));

    // Create a folder while sync folders are limited: it must be added to the list.
    const createdLimited = await call('mail:create-folder', { name: 'Later', parentId: 'box:Clients' });
    assert.equal(createdLimited.folderId, 'box:Clients/Later');
    assert.ok(
      createdLimited.account.syncFolders.includes('box:Clients/Later'),
      'a new folder must join a limited sync folder list',
    );
    assert.ok(createdLimited.folders.some((folder) => folder.id === 'box:Clients/Later'));

    // Delete empty custom folders: reject built-in, folders with mail, and folders with children.
    await assert.rejects(
      call('mail:delete-folder', { id: 'inbox' }),
      /Only folders you created can be deleted/,
    );
    await assert.rejects(
      call('mail:delete-folder', { id: 'box:Missing' }),
      /no longer on the mail server/,
    );
    await assert.rejects(
      call('mail:delete-folder', { id: 'box:2026' }),
      /Only empty folders can be deleted/,
    );
    await assert.rejects(
      call('mail:delete-folder', { id: 'box:Invoices' }),
      /Delete or move the folders inside this folder first/,
    );
    assert.equal(folderImap.hasMailbox('2026'), true, 'a non-empty folder must stay on the server');
    assert.equal(
      folderImap.hasMailbox('Invoices/Alpha'),
      true,
      'a parent folder with children must stay on the server',
    );

    // Add a rule that points at the empty child folder, then delete it.
    await call('account:rules', {
      accountId: account.id,
      rules: [
        { id: 'folder-rule', field: 'subject', contains: 'invoice', target: 'box:Clients' },
        { id: 'alpha-rule', field: 'subject', contains: 'alpha', target: 'box:Invoices/Alpha' },
      ],
    });
    const deletedAlpha = await call('mail:delete-folder', { id: 'box:Invoices/Alpha' });
    assert.equal(deletedAlpha.folderId, 'box:Invoices/Alpha');
    assert.equal(
      folderImap.hasMailbox('Invoices/Alpha'),
      false,
      'DELETE must remove the folder on the server',
    );
    assert.equal(folderImap.hasMailbox('Invoices'), true, 'DELETE must keep the parent folder');
    assert.ok(!deletedAlpha.folders.some((folder) => folder.id === 'box:Invoices/Alpha'));
    assert.ok(
      deletedAlpha.folders.some((folder) => folder.id === 'box:Invoices'),
      'the parent folder must remain in the list',
    );
    assert.ok(
      !deletedAlpha.account.favoriteFolders.includes('box:Invoices/Alpha'),
      'favourites must drop the deleted folder',
    );
    assert.ok(
      !deletedAlpha.account.syncFolders.includes('box:Invoices/Alpha'),
      'sync folders must drop the deleted folder',
    );
    assert.ok(
      !deletedAlpha.account.rules.some((rule) => rule.target === 'box:Invoices/Alpha'),
      'rules must drop the deleted folder',
    );
    assert.equal(deletedAlpha.account.rules.length, 1, 'rules for other folders must stay');
    const afterDeleteCached = await call('mail:cached');
    assert.ok(
      !afterDeleteCached.folders.some((folder) => folder.id === 'box:Invoices/Alpha'),
      'cached folders must drop the deleted folder',
    );
    assert.ok(
      afterDeleteCached.emails.some((email) => email.id === firstMail.id),
      'cached mail in other folders must stay',
    );
    const afterDeleteAccount = await call('account:get');
    assert.ok(!afterDeleteAccount.favoriteFolders.includes('box:Invoices/Alpha'));
    assert.ok(!afterDeleteAccount.syncFolders.includes('box:Invoices/Alpha'));
    assert.ok(!afterDeleteAccount.rules.some((rule) => rule.target === 'box:Invoices/Alpha'));

    // Delete a folder from a limited sync folder list: Inbox stays and the list stays limited.
    const deletedLater = await call('mail:delete-folder', { id: 'box:Clients/Later' });
    assert.equal(folderImap.hasMailbox('Clients/Later'), false);
    assert.ok(
      Array.isArray(deletedLater.account.syncFolders),
      'a limited sync folder list must stay in effect',
    );
    assert.ok(deletedLater.account.syncFolders.includes('inbox'));
    assert.ok(!deletedLater.account.syncFolders.includes('box:Clients/Later'));
    assert.ok(!deletedLater.folders.some((folder) => folder.id === 'box:Clients/Later'));

    // A full sync must keep the final folder layout without errors.
    const resynced = await call('mail:sync');
    assert.ok(resynced.folders.some((folder) => folder.id === 'box:Invoices'));
    assert.ok(!resynced.folders.some((folder) => folder.id === 'box:Clients/Later'));
    assert.ok(!resynced.folders.some((folder) => folder.id === 'box:Invoices/Alpha'));
    assert.ok(!resynced.folders.some((folder) => folder.id === 'box:Projects'));
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await folderImap.close();
    await folderSmtp.close();
  }
  console.log('FOLDER_MANAGEMENT ok');
}

async function testMoveBetweenAccountsUndo(call, store) {
  const sourceStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'source@daymail.test',
        subject: 'Cross unread',
        messageId: 'cross-inbox-unread',
        hoursAgo: 1,
      }),
      inboxMessage({
        to: 'source@daymail.test',
        subject: 'Cross read starred',
        messageId: 'cross-inbox-read',
        hoursAgo: 2,
        flags: ['\\Seen', '\\Flagged'],
      }),
    ],
    sent: [
      inboxMessage({
        to: 'someone@example.org',
        subject: 'Cross sent',
        messageId: 'cross-sent',
        hoursAgo: 3,
        flags: ['\\Seen'],
      }),
    ],
  });
  const targetStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'target@daymail.test',
        subject: 'Target existing',
        messageId: 'target-existing',
        hoursAgo: 4,
      }),
    ],
  });
  targetStorage[''].folders.Projects = { messages: [] };
  const sourceImap = await startImapServer({
    user: 'source@daymail.test',
    password: 'source-pass',
    storage: sourceStorage,
  });
  const sourceSmtp = await startSmtpServer({
    user: 'source@daymail.test',
    password: 'source-pass',
  });
  const targetImap = await startImapServer({
    user: 'target@daymail.test',
    password: 'target-pass',
    storage: targetStorage,
  });
  const targetSmtp = await startSmtpServer({
    user: 'target@daymail.test',
    password: 'target-pass',
  });
  try {
    const source = await call(
      'account:save',
      accountConfig({
        name: 'Source User',
        email: 'source@daymail.test',
        password: 'source-pass',
        imap: { port: sourceImap.port },
        smtp: { port: sourceSmtp.port },
        caldavUrl: '',
      }),
    );
    await call('mail:sync');
    const sourceMail = await call('mail:cached');
    const bySubject = new Map(sourceMail.emails.map((email) => [email.subject, email]));
    const unread = bySubject.get('Cross unread');
    const readStarred = bySubject.get('Cross read starred');
    const sent = bySubject.get('Cross sent');
    assert.ok(unread && readStarred && sent, 'source messages must be in the cache');
    const sourceList = await call('account:list');
    assert.ok(
      sourceList.find((item) => item.id === source.id).folders.some((folder) => folder.id === 'inbox'),
      'the account list must include cached folders for drop targets',
    );

    const target = await call(
      'account:save',
      accountConfig({
        name: 'Target User',
        email: 'target@daymail.test',
        password: 'target-pass',
        imap: { port: targetImap.port },
        smtp: { port: targetSmtp.port },
        caldavUrl: '',
      }),
    );
    await call('mail:sync');
    const targetList = await call('account:list');
    assert.ok(
      targetList.find((item) => item.id === target.id).folders.some((folder) => folder.id === 'box:Projects'),
      'the target account must expose its custom folder',
    );
    assert.equal(store.readCache(target.id, 'mail.json', null).inboxUnread, 1);

    await assert.rejects(
      call('mail:move-between-accounts', {
        sourceAccountId: source.id,
        targetAccountId: source.id,
        ids: [unread.id],
        target: 'inbox',
      }),
      /another account/,
    );
    await assert.rejects(
      call('mail:move-between-accounts', {
        sourceAccountId: source.id,
        targetAccountId: target.id,
        ids: [unread.id],
        target: 'starred',
      }),
      /real folder/,
    );
    await assert.rejects(
      call('mail:move-between-accounts', {
        sourceAccountId: source.id,
        targetAccountId: target.id,
        ids: [unread.id],
        target: 'box:Missing',
      }),
      /no longer on the server/,
    );
    await assert.rejects(
      call('mail:move-between-accounts', {
        sourceAccountId: 'missing-account',
        targetAccountId: target.id,
        ids: [unread.id],
        target: 'inbox',
      }),
      /no longer connected/,
    );
    assert.equal(sourceImap.messageCount('INBOX'), 2);
    assert.equal(targetImap.messageCount('Projects'), 0);

    const moved = await call('mail:move-between-accounts', {
      sourceAccountId: source.id,
      targetAccountId: target.id,
      ids: [unread.id, readStarred.id, sent.id],
      target: 'box:Projects',
    });
    assert.ok(moved.folders.some((folder) => folder.id === 'inbox'));
    assert.equal(
      sourceImap.messageCount('INBOX'),
      0,
      'cross-account move must remove mail from the source Inbox on the server',
    );
    assert.equal(
      sourceImap.messageCount('Sent'),
      0,
      'cross-account move must remove mail from the source Sent folder on the server',
    );
    assert.equal(
      targetImap.messageCount('Projects'),
      3,
      'cross-account move must store mail in the target folder on the server',
    );
    assert.equal(targetImap.messageCount('INBOX'), 1, 'the target Inbox must stay unchanged');

    const sourceCache = store.readCache(source.id, 'mail.json', null);
    assert.ok(
      !Object.values(sourceCache.emails).some((email) =>
        [unread.id, readStarred.id, sent.id].includes(email.id),
      ),
      'the source cache must drop moved mail',
    );
    assert.equal(sourceCache.inboxUnread, 0, 'the source unread count must drop the moved unread mail');
    const targetCache = store.readCache(target.id, 'mail.json', null);
    for (const email of [unread, readStarred, sent]) {
      const record = targetCache.emails[email.id];
      assert.ok(record, `the target cache must hold ${email.subject}`);
      assert.equal(record.folder, 'box:Projects');
      assert.equal(record.subject, email.subject);
    }
    assert.equal(targetCache.emails[unread.id].read, false);
    assert.equal(targetCache.emails[readStarred.id].read, true);
    assert.equal(targetCache.emails[readStarred.id].starred, true);
    assert.equal(targetCache.emails[sent.id].read, true);
    assert.equal(targetCache.inboxUnread, 1, 'moving to a custom folder must not change target unread mail');

    // Sync the target account to prove flags and folder state round-trip on its server.
    await call('mail:sync');
    const syncedTarget = await call('mail:cached');
    const targetBySubject = new Map(syncedTarget.emails.map((email) => [email.subject, email]));
    assert.equal(targetBySubject.get('Cross unread').folder, 'box:Projects');
    assert.equal(targetBySubject.get('Cross unread').read, false);
    assert.equal(targetBySubject.get('Cross read starred').folder, 'box:Projects');
    assert.equal(targetBySubject.get('Cross read starred').read, true);
    assert.equal(targetBySubject.get('Cross read starred').starred, true);
    assert.equal(targetBySubject.get('Cross sent').folder, 'box:Projects');

    // Undo moves each message back to its first account and folder.
    await Promise.all([
      call('mail:move-between-accounts', {
        sourceAccountId: target.id,
        targetAccountId: source.id,
        ids: [unread.id, readStarred.id],
        target: 'inbox',
      }),
      call('mail:move-between-accounts', {
        sourceAccountId: target.id,
        targetAccountId: source.id,
        ids: [sent.id],
        target: 'sent',
      }),
    ]);
    assert.equal(sourceImap.messageCount('INBOX'), 2, 'Undo must put mail back in the source Inbox');
    assert.equal(sourceImap.messageCount('Sent'), 1, 'Undo must put mail back in the source Sent folder');
    assert.equal(targetImap.messageCount('Projects'), 0, 'Undo must remove mail from the target folder');
    assert.ok(
      !Object.values(store.readCache(target.id, 'mail.json', null).emails).some((email) =>
        [unread.id, readStarred.id, sent.id].includes(email.id),
      ),
      'Undo must remove moved mail from the target cache',
    );
    const restoredCache = store.readCache(source.id, 'mail.json', null);
    assert.equal(restoredCache.emails[unread.id].folder, 'inbox');
    assert.equal(restoredCache.emails[readStarred.id].folder, 'inbox');
    assert.equal(restoredCache.emails[sent.id].folder, 'sent');
    assert.equal(restoredCache.inboxUnread, 1, 'Undo must restore the source unread count');

    await call('account:switch', { id: source.id });
    await call('mail:sync');
    const restored = await call('mail:cached');
    const restoredBySubject = new Map(restored.emails.map((email) => [email.subject, email]));
    assert.equal(restoredBySubject.get('Cross unread').folder, 'inbox');
    assert.equal(restoredBySubject.get('Cross unread').read, false);
    assert.equal(restoredBySubject.get('Cross read starred').folder, 'inbox');
    assert.equal(restoredBySubject.get('Cross read starred').read, true);
    assert.equal(restoredBySubject.get('Cross read starred').starred, true);
    assert.equal(restoredBySubject.get('Cross sent').folder, 'sent');

    assert.equal((await call('account:disconnect')).disconnected, true);
    assert.equal((await call('account:disconnect')).disconnected, true);
    assert.deepEqual(await call('account:list'), []);
  } finally {
    await sourceImap.close();
    await sourceSmtp.close();
    await targetImap.close();
    await targetSmtp.close();
  }
  console.log('MOVE_BETWEEN_ACCOUNTS_UNDO ok');
}

async function testBackgroundSyncAndRestart(call, servers, store) {
  const { demoImap, demoSmtp, secondImap, secondSmtp } = servers;
  const accountA = await call('account:save', accountConfig({
    name: 'Demo User',
    email: 'demo@daymail.test',
    password: 'demo-pass',
    imap: demoImap,
    smtp: demoSmtp,
    caldavUrl: '',
  }));
  const accountB = await call('account:save', accountConfig({
    name: 'Second User',
    email: 'second@daymail.test',
    password: 'second-pass',
    imap: secondImap,
    smtp: secondSmtp,
    caldavUrl: '',
  }));
  assert.equal((await call('account:get')).id, accountB.id);

  // Sync both accounts once, then leave the second account active.
  await call('mail:sync');
  await call('account:switch', { id: accountA.id });
  await call('mail:sync');
  await call('account:switch', { id: accountB.id });
  assert.equal((await call('account:get')).id, accountB.id);
  const beforeA = store.readCache(accountA.id, 'mail.json', null);
  const beforeB = store.readCache(accountB.id, 'mail.json', null);
  assert.equal(beforeA.inboxUnread, 3);
  assert.equal(beforeB.inboxUnread, 2);

  // Add new mail to both local IMAP servers after the manual sync.
  demoImap.appendInbox({
    to: 'demo@daymail.test',
    subject: 'Background new for demo',
    messageId: 'bg-demo-new',
    date: new Date(),
    text: 'New demo background message.',
  });
  demoImap.appendInbox({
    to: 'demo@daymail.test',
    subject: 'Background seen copy',
    messageId: 'bg-demo-seen',
    date: new Date(),
    text: 'A new inbox message that was already read.',
    flags: ['\\Seen'],
  });
  secondImap.appendInbox({
    to: 'second@daymail.test',
    subject: 'Background new for second',
    messageId: 'bg-second-new',
    date: new Date(),
    text: 'New second background message.',
  });

  const backgroundSync = require(path.join(ELECTRON_DIR, 'background-sync.cjs'));
  const notifications = [];
  const mailNotifications = [];
  const trayUpdates = [];
  const originalGetAllWindows = BrowserWindow.getAllWindows;
  BrowserWindow.getAllWindows = () => [
    {
      isDestroyed: () => false,
      isVisible: () => false,
      webContents: {
        send: (channel, payload) => {
          if (channel === 'sync:updated') notifications.push(payload);
        },
      },
    },
  ];
  backgroundSync.startBackgroundSync({
    notifyNewMail: (account, messages) => mailNotifications.push({ account, messages }),
    onNotificationClick: () => undefined,
    onMailStateChange: (accountId) => trayUpdates.push(accountId),
  });
  try {
    await waitFor(
      () =>
        notifications.some((item) => item.accountId === accountA.id) &&
        notifications.some((item) => item.accountId === accountB.id) &&
        mailNotifications.some((item) => item.account.id === accountA.id) &&
        mailNotifications.some((item) => item.account.id === accountB.id) &&
        trayUpdates.includes(accountA.id) &&
        trayUpdates.includes(accountB.id),
      15000,
    );
  } finally {
    backgroundSync.stopBackgroundSync();
    BrowserWindow.getAllWindows = originalGetAllWindows;
  }
  assert.deepEqual(
    notifications.map((item) => item.accountId).sort(),
    [accountA.id, accountB.id].sort(),
    'background sync must notify both accounts',
  );
  assert.deepEqual(
    mailNotifications.map((item) => item.account.id).sort(),
    [accountA.id, accountB.id].sort(),
    'background sync must show a new-mail notification for both accounts, even when the window is hidden',
  );
  const noteA = mailNotifications.find((item) => item.account.id === accountA.id);
  const noteB = mailNotifications.find((item) => item.account.id === accountB.id);
  assert.equal(noteA.messages.length, 1, 'already-read inbox mail must not cause a notification');
  assert.equal(noteA.messages[0].subject, 'Background new for demo');
  assert.equal(noteA.messages[0].from.email, 'sender@example.org');
  assert.equal(noteB.messages.length, 1);
  assert.equal(noteB.messages[0].subject, 'Background new for second');
  assert.ok(
    trayUpdates.includes(accountA.id) && trayUpdates.includes(accountB.id),
    'background sync must refresh the tray icon for every account with new mail',
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  await backgroundSync.runOnce({
    notifyNewMail: (account, messages) => mailNotifications.push({ account, messages }),
  });
  assert.equal(mailNotifications.length, 2, 'a later background sync must not notify old mail again');

  const cacheA = store.readCache(accountA.id, 'mail.json', null);
  const cacheB = store.readCache(accountB.id, 'mail.json', null);
  assert.ok(
    Object.values(cacheA.emails).some((email) => email.subject === 'Background new for demo'),
    'background sync must update the first account cache',
  );
  assert.ok(
    Object.values(cacheB.emails).some((email) => email.subject === 'Background new for second'),
    'background sync must update the second account cache',
  );
  assert.ok(!Object.values(cacheA.emails).some((email) => email.subject === 'Background new for second'));
  assert.ok(!Object.values(cacheB.emails).some((email) => email.subject === 'Background new for demo'));
  assert.equal(cacheA.inboxUnread, 4, 'first account unread total must include old unread and new mail');
  assert.equal(cacheB.inboxUnread, 3, 'second account unread total must include new mail');
  const listAfterBackground = await call('account:list');
  assert.equal(listAfterBackground.find((item) => item.id === accountA.id).unread, 4);
  assert.equal(listAfterBackground.find((item) => item.id === accountB.id).unread, 3);
  assert.equal((await call('account:get')).id, accountB.id, 'background sync must keep the active account');
  console.log('BACKGROUND_SYNC_TWO_ACCOUNTS ok');

  // Prove persistence in a fresh Electron process that shares the same local profile.
  const probe = await runFreshElectronRestartProbe();
  assert.notEqual(probe.pid, process.pid, 'restart probe must run in a fresh Electron process');
  assert.equal(probe.activeId, accountB.id, 'saved active account id must survive a fresh process');
  assert.deepEqual(probe.active, { id: accountB.id, email: 'second@daymail.test' });
  assert.deepEqual(
    probe.accounts.map((item) => item.id).sort(),
    [accountA.id, accountB.id].sort(),
    'both accounts must survive a fresh process',
  );
  assert.equal(
    probe.accounts.find((item) => item.id === accountA.id).unread,
    4,
    'first account unread total must survive a fresh process',
  );
  assert.equal(
    probe.accounts.find((item) => item.id === accountB.id).unread,
    3,
    'second account unread total must survive a fresh process',
  );
  assert.ok(
    probe.subjects.includes('Background new for second'),
    'the active account cache must load in a fresh process',
  );
  assert.ok(
    !probe.subjects.includes('Background new for demo'),
    'the fresh process must load the active account cache only',
  );
  console.log('ACTIVE_ACCOUNT_RESTART ok');

  // Prove Instant Mail (IMAP IDLE) syncs new Inbox mail without a polling timer.
  await call('settings:save', { mailCheckInterval: 0, instantMail: true });
  const liveNotifications = [];
  const liveUpdates = [];
  const originalLiveGetAllWindows = BrowserWindow.getAllWindows;
  BrowserWindow.getAllWindows = () => [
    {
      isDestroyed: () => false,
      webContents: {
        send: (channel, payload) => {
          if (channel === 'sync:updated') liveUpdates.push(payload);
        },
      },
    },
  ];
  backgroundSync.startBackgroundSync({
    notifyNewMail: (account, messages) => liveNotifications.push({ account, messages }),
    onNotificationClick: () => undefined,
  });
  try {
    await waitFor(() => {
      const state = backgroundSync.getBackgroundSyncState();
      return (
        state.intervalMs === 0 &&
        state.instantMail &&
        state.watchers.length === 2 &&
        state.watchers.every((watcher) => watcher.connected && watcher.supported && !watcher.stopped)
      );
    }, 8000);
    const connectedStatus = await call('sync:instant-status');
    assert.equal(connectedStatus.enabled, true);
    assert.equal(connectedStatus.accounts.length, 2);
    for (const [account, email] of [
      [accountA, 'demo@daymail.test'],
      [accountB, 'second@daymail.test'],
    ]) {
      const row = connectedStatus.accounts.find((item) => item.accountId === account.id);
      assert.ok(row, 'Instant Mail status must list each connected account');
      assert.equal(row.email, email);
      assert.equal(row.status, 'connected', 'an active IMAP IDLE watcher must show Connected');
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    demoImap.appendInbox({
      to: 'demo@daymail.test',
      subject: 'Instant push for demo',
      messageId: 'instant-push-demo',
      date: new Date(),
      text: 'New demo message delivered by IMAP IDLE push.',
    });
    await waitFor(
      () =>
        liveNotifications.some(
          (item) =>
            item.account.id === accountA.id &&
            item.messages.some((message) => message.subject === 'Instant push for demo'),
        ),
      5000,
    );
  } finally {
    backgroundSync.stopBackgroundSync();
    BrowserWindow.getAllWindows = originalLiveGetAllWindows;
  }
  assert.equal(liveNotifications.length, 1, 'instant push must notify once for one new message');
  assert.ok(
    liveUpdates.some((item) => item.accountId === accountA.id),
    'instant push must tell the window to refresh the account',
  );
  const cacheInstant = store.readCache(accountA.id, 'mail.json', null);
  assert.ok(
    Object.values(cacheInstant.emails).some((email) => email.subject === 'Instant push for demo'),
    'instant push must save the new message to the cache',
  );
  assert.equal(cacheInstant.inboxUnread, 5);
  console.log('INSTANT_MAIL_IDLE_PUSH ok');

  // Prove the saved check interval controls polling and Instant Mail off stops watchers.
  await call('settings:save', { mailCheckInterval: 15, instantMail: false });
  const intervalNotifications = [];
  backgroundSync.startBackgroundSync({
    firstSyncDelayMs: 200,
    notifyNewMail: (account, messages) => intervalNotifications.push({ account, messages }),
    onNotificationClick: () => undefined,
  });
  try {
    const state = backgroundSync.getBackgroundSyncState();
    assert.equal(state.intervalMs, 15000, 'the saved interval must control the polling timer');
    assert.equal(state.instantMail, false);
    assert.equal(state.watchers.length, 0, 'Instant Mail off must stop IMAP push watchers');
    const offStatus = await call('sync:instant-status');
    assert.equal(offStatus.enabled, false);
    assert.ok(
      offStatus.accounts.every((item) => item.status === 'off'),
      'Instant Mail off must show Off for every account',
    );
    secondImap.appendInbox({
      to: 'second@daymail.test',
      subject: 'Interval check for second',
      messageId: 'interval-second-1',
      date: new Date(),
      text: 'New second message found by the configured check interval.',
    });
    await waitFor(
      () =>
        intervalNotifications.some(
          (item) =>
            item.account.id === accountB.id &&
            item.messages.some((message) => message.subject === 'Interval check for second'),
        ),
      5000,
    );
  } finally {
    backgroundSync.stopBackgroundSync();
  }
  assert.equal(intervalNotifications.length, 1);
  console.log('MAIL_CHECK_INTERVAL ok');
  await call('settings:save', {
    closeToTray: true,
    emptyTrashOnExit: false,
    mailCheckInterval: 60,
    instantMail: true,
  });

  const disconnectedB = await call('account:disconnect');
  assert.equal(disconnectedB.disconnected, true);
  assert.equal((await call('account:get')).id, accountA.id);
  const disconnectedA = await call('account:disconnect');
  assert.equal(disconnectedA.disconnected, true);
  assert.deepEqual(await call('account:list'), []);
}

async function testInstantMailStatus(call) {
  const noPushImap = await startImapServer({
    user: 'nopush@daymail.test',
    password: 'nopush-pass',
    storage: makeMailStorage({}),
    plugins: ['SPECIAL-USE', 'MOVE', 'UIDPLUS', 'ID'],
  });
  const noPushSmtp = await startSmtpServer({
    user: 'nopush@daymail.test',
    password: 'nopush-pass',
  });
  const backgroundSync = require(path.join(ELECTRON_DIR, 'background-sync.cjs'));
  try {
    const account = await call(
      'account:save',
      accountConfig({
        name: 'No Push User',
        email: 'nopush@daymail.test',
        password: 'nopush-pass',
        imap: { port: noPushImap.port },
        smtp: { port: noPushSmtp.port },
        caldavUrl: '',
      }),
    );
    await call('mail:sync');
    await call('settings:save', { mailCheckInterval: 0, instantMail: true });
    backgroundSync.startBackgroundSync({
      notifyNewMail: () => undefined,
      onNotificationClick: () => undefined,
    });
    try {
      await waitFor(async () => {
        const status = await call('sync:instant-status');
        const row = status.accounts.find((item) => item.accountId === account.id);
        return row && row.status === 'unsupported';
      }, 8000);
      const status = await call('sync:instant-status');
      assert.equal(status.enabled, true);
      assert.equal(status.accounts.length, 1);
      assert.deepEqual(status.accounts[0], {
        accountId: account.id,
        name: 'No Push User',
        email: 'nopush@daymail.test',
        status: 'unsupported',
      });
    } finally {
      backgroundSync.stopBackgroundSync();
    }
    assert.equal((await call('account:disconnect')).disconnected, true);
    await call('settings:save', { mailCheckInterval: 60, instantMail: true });
  } finally {
    await noPushImap.close();
    await noPushSmtp.close();
  }
  console.log('INSTANT_MAIL_STATUS ok');
}

async function testFolderRoles(call) {
  const roleStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'roles@daymail.test',
        subject: 'Default Inbox message',
        messageId: 'role-default-inbox',
        hoursAgo: 5,
      }),
    ],
    sent: [
      inboxMessage({
        to: 'roles@daymail.test',
        subject: 'Default Sent message',
        messageId: 'role-default-sent',
        hoursAgo: 5,
        flags: ['\\Seen'],
      }),
    ],
    trash: [
      inboxMessage({
        to: 'roles@daymail.test',
        subject: 'Default Trash message',
        messageId: 'role-default-trash',
        hoursAgo: 5,
      }),
    ],
  });
  for (const name of ['InboxAlt', 'SentAlt', 'DraftsAlt', 'ArchiveAlt', 'SpamAlt', 'TrashAlt']) {
    roleStorage[''].folders[name] = { messages: [] };
  }
  const roleImap = await startImapServer({
    user: 'roles@daymail.test',
    password: 'roles-pass',
    storage: roleStorage,
  });
  const roleSmtp = await startSmtpServer({
    user: 'roles@daymail.test',
    password: 'roles-pass',
  });
  const addAltMessage = (folder, subject, messageId) =>
    roleImap.appendTo(folder, {
      from: 'Alt Sender <alt@example.org>',
      to: 'roles@daymail.test',
      subject,
      messageId,
      date: new Date(),
      text: `Message body for ${subject}.`,
    });
  for (const [folder, subject, messageId] of [
    ['InboxAlt', 'Alt inbox message', 'role-alt-inbox'],
    ['SentAlt', 'Alt sent message', 'role-alt-sent'],
    ['DraftsAlt', 'Alt drafts message', 'role-alt-drafts'],
    ['ArchiveAlt', 'Alt archive message', 'role-alt-archive'],
    ['SpamAlt', 'Alt spam message', 'role-alt-spam'],
    ['SpamAlt', 'Alt spam two', 'role-alt-spam-2'],
    ['TrashAlt', 'Alt trash message', 'role-alt-trash'],
    ['Junk', 'Default spam message', 'role-default-spam'],
  ]) {
    addAltMessage(folder, subject, messageId);
  }

  const roleConfig = () =>
    accountConfig({
      name: 'Folder Role User',
      email: 'roles@daymail.test',
      password: 'roles-pass',
      imap: { port: roleImap.port },
      smtp: { port: roleSmtp.port },
      caldavUrl: '',
    });
  const backgroundSync = require(path.join(ELECTRON_DIR, 'background-sync.cjs'));
  try {
    const account = await call('account:save', roleConfig());
    const initial = await call('mail:sync');
    assert.ok(initial.folders.some((folder) => folder.id === 'inbox'));
    const choices = await call('account:folder-choices', { accountId: account.id });
    for (const folderPath of [
      'INBOX',
      'InboxAlt',
      'SentAlt',
      'DraftsAlt',
      'ArchiveAlt',
      'SpamAlt',
      'TrashAlt',
    ]) {
      assert.ok(
        choices.some((choice) => choice.path === folderPath),
        `folder choices must include ${folderPath}`,
      );
    }
    assert.equal(choices.find((choice) => choice.path === 'INBOX').label, 'Inbox');

    const overrides = {
      inbox: 'InboxAlt',
      sent: 'SentAlt',
      drafts: 'DraftsAlt',
      archive: 'ArchiveAlt',
      spam: 'SpamAlt',
      trash: 'TrashAlt',
    };
    const saved = await call('account:folder-roles', {
      accountId: account.id,
      folderRoles: overrides,
    });
    assert.deepEqual(saved.folderRoles, overrides);
    assert.deepEqual((await call('account:get')).folderRoles, overrides);
    assert.deepEqual(
      (await call('account:list'))[0].folderRoles,
      overrides,
      'account list must return the saved folder roles',
    );

    const mapped = await call('mail:cached');
    const bySubject = new Map(mapped.emails.map((email) => [email.subject, email]));
    for (const [subject, folderId] of [
      ['Alt inbox message', 'inbox'],
      ['Alt sent message', 'sent'],
      ['Alt drafts message', 'drafts'],
      ['Alt archive message', 'archive'],
      ['Alt spam message', 'spam'],
      ['Alt trash message', 'trash'],
    ]) {
      assert.equal(
        bySubject.get(subject)?.folder,
        folderId,
        `${subject} must load into the chosen ${folderId} folder`,
      );
    }
    assert.ok(!bySubject.has('Default Inbox message'));
    assert.ok(!mapped.folders.some((folder) => String(folder.id).startsWith('box:')));
    assert.deepEqual(
      mapped.folders.map((folder) => folder.id).sort(),
      ['archive', 'drafts', 'inbox', 'sent', 'spam', 'starred', 'trash'],
    );
    const listed = (await call('account:list'))[0];
    assert.equal(listed.unread, 1, 'the unread badge must count the chosen Inbox folder');

    const sent = await sendMail({
      to: [{ name: 'Friend', email: 'friend@example.org' }],
      cc: [],
      bcc: [],
      subject: 'Mapped sent test',
      html: '<p>Hello from mapped Sent.</p>',
      attachments: [],
    });
    assert.ok(sent.sentEmail);
    assert.equal(roleImap.messageCount('SentAlt'), 2, 'send must save the copy in the chosen Sent folder');
    assert.equal(roleImap.messageCount('Sent'), 1, 'send must not use the old Sent folder');

    const draft = await call('mail:save-draft', {
      to: [{ name: 'Friend', email: 'friend@example.org' }],
      cc: [],
      bcc: [],
      subject: 'Mapped draft test',
      html: '<p>Draft in mapped folder.</p>',
      attachments: [],
    });
    assert.equal(draft.email.folder, 'drafts');
    assert.equal(
      roleImap.messageCount('DraftsAlt'),
      2,
      'saving a draft must use the chosen Drafts folder',
    );

    const cachedForMove = await call('mail:cached');
    const spamMessage = cachedForMove.emails.find((email) => email.subject === 'Alt spam message');
    assert.ok(spamMessage);
    await call('mail:delete', { ids: [spamMessage.id], permanent: false });
    assert.equal(roleImap.messageCount('TrashAlt'), 2, 'delete must move mail to the chosen Trash folder');
    assert.equal(roleImap.messageCount('Trash'), 1, 'delete must not use the old Trash folder');
    const emptied = await call('mail:empty-trash', { accountId: account.id });
    assert.equal(emptied.emptied, 2);
    assert.equal(roleImap.messageCount('TrashAlt'), 0, 'Empty Trash must empty the chosen Trash folder');
    assert.equal(roleImap.messageCount('Trash'), 1, 'Empty Trash must not touch the old Trash folder');
    const emptiedSpam = await call('mail:empty-spam', { accountId: account.id });
    assert.equal(emptiedSpam.emptied, 1, 'Empty Spam must empty every message in Spam');
    assert.equal(roleImap.messageCount('SpamAlt'), 0, 'Empty Spam must empty the chosen Spam folder');
    assert.equal(roleImap.messageCount('Junk'), 1, 'Empty Spam must not touch the old Spam folder');
    assert.ok(
      !(await call('mail:cached')).emails.some((email) => email.folder === 'spam'),
      'cached Spam messages must be removed by Empty Spam',
    );

    const preserved = await call('account:save', { ...roleConfig(), id: account.id });
    assert.deepEqual(
      preserved.folderRoles,
      overrides,
      'editing account details must keep saved folder roles',
    );
    await call('mail:sync');

    await call('settings:save', { mailCheckInterval: 0, instantMail: true });
    const liveNotifications = [];
    backgroundSync.startBackgroundSync({
      notifyNewMail: (notified, messages) => liveNotifications.push({ notified, messages }),
      onNotificationClick: () => undefined,
    });
    try {
      await waitFor(() => {
        const state = backgroundSync.getBackgroundSyncState();
        return (
          state.intervalMs === 0 &&
          state.instantMail &&
          state.watchers.length === 1 &&
          state.watchers[0].connected &&
          state.watchers[0].supported
        );
      }, 8000);
      addAltMessage('InboxAlt', 'Mapped inbox push', 'role-alt-push');
      await waitFor(
        () =>
          liveNotifications.some((item) =>
            item.messages.some((message) => message.subject === 'Mapped inbox push'),
          ),
        5000,
      );
    } finally {
      backgroundSync.stopBackgroundSync();
    }
    assert.equal(roleImap.messageCount('INBOX'), 1, 'live push must watch the chosen Inbox folder');
    assert.equal(roleImap.messageCount('InboxAlt'), 2);
    await call('settings:save', { mailCheckInterval: 60, instantMail: true });

    const reset = await call('account:folder-roles', { accountId: account.id, folderRoles: {} });
    assert.equal(reset.folderRoles, undefined);
    const automatic = await call('mail:cached');
    const autoBySubject = new Map(automatic.emails.map((email) => [email.subject, email]));
    assert.equal(autoBySubject.get('Default Inbox message')?.folder, 'inbox');
    assert.equal(autoBySubject.get('Default Sent message')?.folder, 'sent');
    assert.equal(autoBySubject.get('Default Trash message')?.folder, 'trash');
    assert.equal(
      autoBySubject.get('Alt inbox message')?.folder,
      'box:InboxAlt',
      'folders no longer used for a role must return to the normal folder list',
    );
    assert.ok(automatic.folders.some((folder) => folder.id === 'box:InboxAlt'));

    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await call('settings:save', { mailCheckInterval: 60, instantMail: true });
    await roleImap.close();
    await roleSmtp.close();
  }
  console.log('FOLDER_ROLES ok');
}

async function testSyncFolderSelection(call) {
  const syncStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'sync-folders@daymail.test',
        subject: 'Sync Inbox message',
        messageId: 'sync-default-inbox',
        hoursAgo: 4,
      }),
    ],
    sent: [
      inboxMessage({
        to: 'sync-folders@daymail.test',
        subject: 'Sync Sent message',
        messageId: 'sync-default-sent',
        hoursAgo: 4,
        flags: ['\\Seen'],
      }),
    ],
  });
  for (const name of ['Work', 'Later']) {
    syncStorage[''].folders[name] = { messages: [] };
  }
  const syncImap = await startImapServer({
    user: 'sync-folders@daymail.test',
    password: 'sync-pass',
    storage: syncStorage,
  });
  const syncSmtp = await startSmtpServer({
    user: 'sync-folders@daymail.test',
    password: 'sync-pass',
  });
  for (const [folder, subject, messageId] of [
    ['Work', 'Work folder message', 'sync-work-message'],
    ['Later', 'Later folder message', 'sync-later-message'],
  ]) {
    syncImap.appendTo(folder, {
      from: 'Sync Sender <sync@example.org>',
      to: 'sync-folders@daymail.test',
      subject,
      messageId,
      date: new Date(),
      text: `Message body for ${subject}.`,
    });
  }
  const syncConfig = () =>
    accountConfig({
      name: 'Sync Folder User',
      email: 'sync-folders@daymail.test',
      password: 'sync-pass',
      imap: { port: syncImap.port },
      smtp: { port: syncSmtp.port },
      caldavUrl: '',
    });
  try {
    const account = await call('account:save', syncConfig());
    const initial = await call('mail:sync');
    for (const folderId of ['inbox', 'sent', 'box:Work', 'box:Later']) {
      assert.ok(
        initial.folders.some((folder) => folder.id === folderId),
        `all folders must sync by default: ${folderId}`,
      );
    }
    const initialSubjects = new Set(initial.emails.map((email) => email.subject));
    for (const subject of [
      'Sync Inbox message',
      'Sync Sent message',
      'Work folder message',
      'Later folder message',
    ]) {
      assert.ok(initialSubjects.has(subject), `default sync must cache ${subject}`);
    }

    const choices = await call('account:sync-folder-choices', { accountId: account.id });
    assert.equal(choices.find((choice) => choice.id === 'inbox')?.required, true);
    for (const [id, label] of [
      ['sent', 'Sent'],
      ['box:Work', 'Work'],
      ['box:Later', 'Later'],
    ]) {
      const choice = choices.find((item) => item.id === id);
      assert.equal(choice?.label, label, `sync choices must include ${id}`);
      assert.notEqual(choice?.required, true, `${id} must be optional`);
    }

    const saved = await call('account:sync-folders', {
      accountId: account.id,
      syncFolders: ['inbox', 'sent', 'box:Work'],
    });
    assert.deepEqual(saved.syncFolders, ['inbox', 'sent', 'box:Work']);
    assert.deepEqual(
      (await call('account:list'))[0].syncFolders,
      ['inbox', 'sent', 'box:Work'],
      'account list must return the saved sync folders',
    );
    const filtered = await call('mail:cached');
    const filteredIds = filtered.folders.map((folder) => folder.id);
    for (const folderId of ['inbox', 'sent', 'box:Work']) {
      assert.ok(filteredIds.includes(folderId), `selected folder must stay visible: ${folderId}`);
    }
    for (const folderId of ['drafts', 'archive', 'spam', 'trash', 'box:Later']) {
      assert.ok(!filteredIds.includes(folderId), `turned-off folder must be hidden: ${folderId}`);
    }
    const filteredSubjects = new Set(filtered.emails.map((email) => email.subject));
    assert.ok(filteredSubjects.has('Sync Inbox message'));
    assert.ok(filteredSubjects.has('Sync Sent message'));
    assert.ok(filteredSubjects.has('Work folder message'));
    assert.ok(!filteredSubjects.has('Later folder message'), 'turned-off folder cache must be removed');
    assert.equal(syncImap.messageCount('Later'), 1, 'turning off sync must keep server mail');

    await call('mail:sync');
    const afterSync = await call('mail:cached');
    assert.ok(!afterSync.folders.some((folder) => folder.id === 'box:Later'));
    assert.ok(!afterSync.emails.some((email) => email.subject === 'Later folder message'));

    const onlyLater = await call('account:sync-folders', {
      accountId: account.id,
      syncFolders: ['box:Later'],
    });
    assert.deepEqual(
      onlyLater.syncFolders,
      ['inbox', 'box:Later'],
      'Inbox must always stay in the sync folder list',
    );
    const swapped = await call('mail:cached');
    assert.deepEqual(
      swapped.folders.map((folder) => folder.id).sort(),
      ['box:Later', 'inbox', 'starred'],
    );
    const swappedSubjects = new Set(swapped.emails.map((email) => email.subject));
    assert.ok(swappedSubjects.has('Sync Inbox message'));
    assert.ok(swappedSubjects.has('Later folder message'));
    assert.ok(!swappedSubjects.has('Sync Sent message'));
    assert.ok(!swappedSubjects.has('Work folder message'));
    assert.equal(syncImap.messageCount('Work'), 1, 'server mail must stay after sync scope changes');

    const preserved = await call('account:save', { ...syncConfig(), id: account.id });
    assert.deepEqual(
      preserved.syncFolders,
      ['inbox', 'box:Later'],
      'editing account details must keep the sync folder choice',
    );

    const reset = await call('account:sync-folders', { accountId: account.id, syncFolders: null });
    assert.equal(reset.syncFolders, undefined, 'null must clear the limit to sync all folders');
    const restored = await call('mail:cached');
    const restoredIds = restored.folders.map((folder) => folder.id);
    for (const folderId of ['sent', 'box:Work', 'box:Later']) {
      assert.ok(restoredIds.includes(folderId), `cleared limit must sync ${folderId} again`);
    }
    const restoredSubjects = new Set(restored.emails.map((email) => email.subject));
    for (const subject of [
      'Sync Sent message',
      'Work folder message',
      'Later folder message',
    ]) {
      assert.ok(restoredSubjects.has(subject), `cleared limit must cache ${subject} again`);
    }

    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await syncImap.close();
    await syncSmtp.close();
  }
  console.log('SYNC_FOLDER_SELECTION ok');
}

async function testAccountSettingsManagement(call) {
  const imapA = await startImapServer({
    user: 'manage-a@daymail.test',
    password: 'manage-pass',
    storage: makeMailStorage({}),
  });
  const smtpA = await startSmtpServer({ user: 'manage-a@daymail.test', password: 'manage-pass' });
  const imapB = await startImapServer({
    user: 'manage-b@daymail.test',
    password: 'manage-pass',
    storage: makeMailStorage({}),
  });
  const smtpB = await startSmtpServer({ user: 'manage-b@daymail.test', password: 'manage-pass' });
  const configA = (name = 'Manage A') =>
    accountConfig({
      name,
      email: 'manage-a@daymail.test',
      password: 'manage-pass',
      imap: { port: imapA.port },
      smtp: { port: smtpA.port },
      caldavUrl: '',
    });
  const configB = (name = 'Manage B') =>
    accountConfig({
      name,
      email: 'manage-b@daymail.test',
      password: 'manage-pass',
      imap: { port: imapB.port },
      smtp: { port: smtpB.port },
      caldavUrl: '',
    });
  try {
    const accountA = await call('account:save', configA());
    const accountB = await call('account:save', configB());
    assert.equal((await call('account:get')).id, accountB.id);
    await call('account:switch', { id: accountA.id });
    assert.equal((await call('account:get')).id, accountA.id);

    const editedB = await call('account:save', {
      ...configB('Manage B Renamed'),
      id: accountB.id,
    });
    assert.equal(editedB.name, 'Manage B Renamed');
    assert.equal(
      (await call('account:get')).id,
      accountA.id,
      'editing an account that is not in use must keep the current account',
    );
    assert.equal((await call('account:list')).length, 2);

    const removedB = await call('account:disconnect', { accountId: editedB.id });
    assert.deepEqual(removedB, { disconnected: true, revoked: false });
    assert.equal((await call('account:get')).id, accountA.id);
    assert.deepEqual(
      (await call('account:list')).map((item) => item.id),
      [accountA.id],
      'removing another account must keep the current account',
    );

    const removedA = await call('account:disconnect', { accountId: accountA.id });
    assert.deepEqual(removedA, { disconnected: true, revoked: false });
    assert.equal(await call('account:get'), null);
    assert.deepEqual(await call('account:list'), []);
  } finally {
    await call('account:disconnect').catch(() => undefined);
    await imapA.close();
    await smtpA.close();
    await imapB.close();
    await smtpB.close();
  }
  console.log('ACCOUNT_SETTINGS_MANAGEMENT ok');
}

async function testAccountSignatures(call) {
  const imap = await startImapServer({
    user: 'signatures@daymail.test',
    password: 'signature-pass',
    storage: makeMailStorage({}),
  });
  const smtp = await startSmtpServer({
    user: 'signatures@daymail.test',
    password: 'signature-pass',
  });
  const config = (name = 'Signature User') =>
    accountConfig({
      name,
      email: 'signatures@daymail.test',
      password: 'signature-pass',
      imap: { port: imap.port },
      smtp: { port: smtp.port },
      caldavUrl: '',
    });
  try {
    const account = await call('account:save', config());
    assert.equal(account.signature, undefined, 'a new account must have no signature');

    const saved = await call('account:signature', {
      accountId: account.id,
      signature: '  Best regards,\r\nAlex Example\r\n\r\nAlex Example\r\nDaymail User  ',
    });
    const expected = 'Best regards,\nAlex Example\n\nAlex Example\nDaymail User';
    assert.equal(saved.signature, expected, 'signature must keep line breaks and trim ends');
    assert.equal((await call('account:get')).signature, expected);
    assert.equal((await call('account:list'))[0].signature, expected);

    const preserved = await call('account:save', {
      ...config('Signature User Edited'),
      id: account.id,
    });
    assert.equal(
      preserved.signature,
      expected,
      'editing account details must keep the saved signature',
    );

    const cleared = await call('account:signature', { accountId: account.id, signature: '   \n  ' });
    assert.equal(cleared.signature, undefined, 'an empty signature must remove it');

    const long = await call('account:signature', {
      accountId: account.id,
      signature: 'x'.repeat(2500),
    });
    assert.equal(long.signature.length, 2000, 'signatures must be limited to 2000 characters');

    await call('account:signature', {
      accountId: account.id,
      signature: 'Line one\nLine two',
    });
    const finalAccount = await call('account:get');
    assert.equal(finalAccount.signature, 'Line one\nLine two');

    const htmlSignature = '<p>Best regards,<br><strong>Alex Example</strong></p>';
    const htmlSaved = await call('account:signature', {
      accountId: account.id,
      signature: 'Line one\nLine two',
      signatureHtml: `  ${htmlSignature}\r\n`,
      signatureFormat: 'html',
    });
    assert.equal(htmlSaved.signatureHtml, htmlSignature, 'HTML signature must be saved');
    assert.equal(htmlSaved.signatureFormat, 'html', 'HTML signature format must be saved');
    assert.equal(htmlSaved.signature, 'Line one\nLine two', 'plain text signature must stay saved');
    assert.equal((await call('account:get')).signatureHtml, htmlSignature);
    assert.equal((await call('account:list'))[0].signatureFormat, 'html');

    const htmlPreserved = await call('account:save', {
      ...config('Signature User Edited Again'),
      id: account.id,
    });
    assert.equal(
      htmlPreserved.signatureHtml,
      htmlSignature,
      'editing account details must keep the saved HTML signature',
    );
    assert.equal(htmlPreserved.signatureFormat, 'html', 'editing account details must keep the format');

    const switchedToText = await call('account:signature', {
      accountId: account.id,
      signature: 'Line one\nLine two',
      signatureHtml: htmlSignature,
      signatureFormat: 'text',
    });
    assert.equal(switchedToText.signatureFormat, undefined, 'plain text is the default format');
    assert.equal(
      switchedToText.signatureHtml,
      htmlSignature,
      'switching format must keep the HTML signature',
    );

    const switchedBack = await call('account:signature', {
      accountId: account.id,
      signature: 'Line one\nLine two',
      signatureHtml: htmlSignature,
      signatureFormat: 'html',
    });
    assert.equal(switchedBack.signatureFormat, 'html');

    const longHtml = await call('account:signature', {
      accountId: account.id,
      signature: 'Line one\nLine two',
      signatureHtml: 'x'.repeat(11000),
      signatureFormat: 'html',
    });
    assert.equal(
      longHtml.signatureHtml.length,
      10000,
      'HTML signatures must be limited to 10000 characters',
    );

    const nested = await call('account:signature', {
      accountId: account.id,
      signature: 'Hi',
      signatureHtml: '<b>Hi</b><scr<script></script>ipt>alert(1)</script>',
      signatureFormat: 'html',
    });
    assert.ok(
      !/<script/i.test(nested.signatureHtml),
      'a tag that appears after the cleaning must be removed too',
    );

    const clearedAll = await call('account:signature', {
      accountId: account.id,
      signature: '   ',
      signatureHtml: '   ',
      signatureFormat: 'html',
    });
    assert.equal(clearedAll.signature, undefined, 'an empty plain signature must be removed');
    assert.equal(clearedAll.signatureHtml, undefined, 'an empty HTML signature must be removed');
    assert.equal(clearedAll.signatureFormat, undefined, 'the format must clear with both signatures');
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await imap.close();
    await smtp.close();
  }
  console.log('SIGNATURES ok');
}

async function testMailDownloadRange(call) {
  const now = Date.now();
  const dayMs = 24 * 3600 * 1000;
  const rangeMessage = (subject, daysAgo, messageId) => ({
    from: 'Range Sender <range@example.org>',
    to: 'range@daymail.test',
    subject,
    date: new Date(now - daysAgo * dayMs),
    messageId,
    text: `Body for ${subject}.`,
  });
  const rangeImap = await startImapServer({
    user: 'range@daymail.test',
    password: 'range-pass',
    storage: makeMailStorage({
      inbox: [
        rangeMessage('Range 250 days', 250, 'range-250'),
        rangeMessage('Range 150 days', 150, 'range-150'),
        rangeMessage('Range 75 days', 75, 'range-75'),
        rangeMessage('Range 40 days', 40, 'range-40'),
        rangeMessage('Range 5 days', 5, 'range-5'),
      ],
    }),
  });
  const rangeSmtp = await startSmtpServer({
    user: 'range@daymail.test',
    password: 'range-pass',
  });
  const config = accountConfig({
    name: 'Range User',
    email: 'range@daymail.test',
    password: 'range-pass',
    imap: { port: rangeImap.port },
    smtp: { port: rangeSmtp.port },
    caldavUrl: '',
  });
  const subjects = (mail) => mail.emails.map((email) => email.subject).sort();
  try {
    await call('settings:save', { mailDownloadRange: '1m' });
    const account = await call('account:save', config);

    const oneMonth = await call('mail:sync');
    assert.deepEqual(subjects(oneMonth), ['Range 5 days'], 'one month must download only recent mail');

    await call('settings:save', { mailDownloadRange: '2m' });
    const twoMonths = await call('mail:sync');
    assert.deepEqual(
      subjects(twoMonths),
      ['Range 40 days', 'Range 5 days'].sort(),
      'two months must include mail from 40 days ago',
    );
    assert.equal(
      twoMonths.newInbox.length,
      0,
      'older mail added by a wider range must not count as a new arrival',
    );

    rangeImap.appendInbox(rangeMessage('Range new arrival', 0, 'range-new'));
    const arrival = await call('mail:sync');
    assert.deepEqual(
      arrival.newInbox.map((message) => message.subject),
      ['Range new arrival'],
      'new mail inside the range must still count as a new arrival',
    );

    await call('settings:save', { mailDownloadRange: '3m' });
    const threeMonths = await call('mail:sync');
    assert.deepEqual(
      subjects(threeMonths),
      ['Range 40 days', 'Range 5 days', 'Range 75 days', 'Range new arrival'].sort(),
      'three months must include mail from 75 days ago',
    );

    await call('settings:save', { mailDownloadRange: '6m' });
    const sixMonths = await call('mail:sync');
    assert.deepEqual(
      subjects(sixMonths),
      ['Range 150 days', 'Range 40 days', 'Range 5 days', 'Range 75 days', 'Range new arrival'].sort(),
      'six months must include mail from 150 days ago',
    );
    assert.ok(!subjects(sixMonths).includes('Range 250 days'), 'mail beyond six months stays on server');

    await call('settings:save', { mailDownloadRange: 'all' });
    const allMail = await call('mail:sync');
    assert.deepEqual(
      subjects(allMail),
      [
        'Range 150 days',
        'Range 250 days',
        'Range 40 days',
        'Range 5 days',
        'Range 75 days',
        'Range new arrival',
      ].sort(),
      'All Emails must download every message in the mailbox',
    );

    await call('settings:save', { mailDownloadRange: '1m' });
    const shorter = await call('mail:sync');
    assert.deepEqual(
      subjects(shorter),
      ['Range 5 days', 'Range new arrival'].sort(),
      'a shorter range must remove older cached mail',
    );
    const cached = await call('mail:cached');
    assert.ok(
      !cached.emails.some((email) => email.subject === 'Range 40 days'),
      'cached mail outside the shorter range must be removed',
    );
    assert.equal(rangeImap.messageCount('INBOX'), 6, 'older mail must stay on the server');
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await call('settings:save', { mailDownloadRange: '1m' }).catch(() => undefined);
    await rangeImap.close();
    await rangeSmtp.close();
  }
  console.log('MAIL_DOWNLOAD_RANGE ok');
}

async function testFolderServerTotals(call) {
  const now = Date.now();
  const dayMs = 24 * 3600 * 1000;
  const totalMessage = (subject, daysAgo, messageId) => ({
    from: 'Total Sender <total@example.org>',
    to: 'totals@daymail.test',
    subject,
    date: new Date(now - daysAgo * dayMs),
    messageId,
    text: `Body for ${subject}.`,
  });
  const totalStorage = makeMailStorage({
    inbox: [
      totalMessage('Recent Inbox one', 1, 'total-inbox-recent-1'),
      totalMessage('Recent Inbox two', 2, 'total-inbox-recent-2'),
      totalMessage('Old Inbox one', 50, 'total-inbox-old-1'),
      totalMessage('Old Inbox two', 80, 'total-inbox-old-2'),
    ],
  });
  totalStorage[''].folders.Projects = { messages: [] };
  const totalImap = await startImapServer({
    user: 'totals@daymail.test',
    password: 'totals-pass',
    storage: totalStorage,
  });
  totalImap.appendTo('Projects', totalMessage('Recent project mail', 1, 'total-project-recent'));
  totalImap.appendTo('Projects', totalMessage('Old project mail one', 60, 'total-project-old-1'));
  totalImap.appendTo('Projects', totalMessage('Old project mail two', 90, 'total-project-old-2'));
  const totalSmtp = await startSmtpServer({
    user: 'totals@daymail.test',
    password: 'totals-pass',
  });
  try {
    await call('settings:save', { mailDownloadRange: '1m' });
    const account = await call(
      'account:save',
      accountConfig({
        name: 'Totals User',
        email: 'totals@daymail.test',
        password: 'totals-pass',
        imap: { port: totalImap.port },
        smtp: { port: totalSmtp.port },
        caldavUrl: '',
      }),
    );
    const synced = await call('mail:sync');
    const cachedInbox = synced.emails.filter((email) => email.folder === 'inbox').length;
    const cachedProjects = synced.emails.filter((email) => email.folder === 'box:Projects').length;
    assert.equal(cachedInbox, 2, 'only recent Inbox mail is saved on this PC');
    assert.equal(cachedProjects, 1, 'only recent project mail is saved on this PC');
    assert.equal(
      synced.folders.find((folder) => folder.id === 'inbox').total,
      4,
      'Inbox folder metadata must show the full server total',
    );
    assert.equal(
      synced.folders.find((folder) => folder.id === 'box:Projects').total,
      3,
      'custom folder metadata must show the full server total',
    );
    const list = await call('account:list');
    const row = list.find((item) => item.id === account.id);
    assert.equal(row.folderCounts.inbox, 4, 'Inbox count must show the full server total');
    assert.equal(
      row.folderCounts['box:Projects'],
      3,
      'custom folder count must show the full server total',
    );
    assert.equal(
      row.folders.find((folder) => folder.id === 'inbox').total,
      4,
      'other accounts must get the full server Inbox total for count pills',
    );

    // Local moves must keep the stored server totals correct before the next sync.
    const recentInbox = synced.emails.find((email) => email.subject === 'Recent Inbox one');
    const moved = await call('mail:move', { ids: [recentInbox.id], target: 'box:Projects' });
    assert.equal(
      moved.folders.find((folder) => folder.id === 'inbox').total,
      3,
      'moving a message must reduce the Inbox server total',
    );
    assert.equal(
      moved.folders.find((folder) => folder.id === 'box:Projects').total,
      4,
      'moving a message must increase the target folder server total',
    );
    const afterMove = (await call('account:list')).find((item) => item.id === account.id);
    assert.equal(afterMove.folderCounts.inbox, 3);
    assert.equal(afterMove.folderCounts['box:Projects'], 4);
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await call('settings:save', { mailDownloadRange: '1m' }).catch(() => undefined);
    await totalImap.close();
    await totalSmtp.close();
  }
  console.log('FOLDER_SERVER_TOTALS ok');
}

async function testFavoriteFolders(call) {
  const favStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: 'favourites@daymail.test',
        subject: 'Favourite Inbox message',
        messageId: 'favourite-inbox',
        hoursAgo: 3,
      }),
    ],
    sent: [
      inboxMessage({
        to: 'favourites@daymail.test',
        subject: 'Favourite Sent message',
        messageId: 'favourite-sent',
        hoursAgo: 3,
        flags: ['\\Seen'],
      }),
    ],
  });
  favStorage[''].folders.Projects = { messages: [] };
  const favImap = await startImapServer({
    user: 'favourites@daymail.test',
    password: 'favourite-pass',
    storage: favStorage,
  });
  const favSmtp = await startSmtpServer({
    user: 'favourites@daymail.test',
    password: 'favourite-pass',
  });
  favImap.appendTo('Projects', {
    from: 'Favourite Sender <favourite@example.org>',
    to: 'favourites@daymail.test',
    subject: 'Project favourite message',
    messageId: 'favourite-project',
    date: new Date(),
    text: 'Message in the favourite custom folder.',
  });
  const config = (name = 'Favourite User') =>
    accountConfig({
      name,
      email: 'favourites@daymail.test',
      password: 'favourite-pass',
      imap: { port: favImap.port },
      smtp: { port: favSmtp.port },
      caldavUrl: '',
    });
  try {
    const account = await call('account:save', config());
    const initial = await call('mail:sync');
    assert.equal(account.favoriteFolders, undefined, 'a new account must have no favourites');
    assert.ok(initial.folders.some((folder) => folder.id === 'box:Projects'));
    const initialCount = initial.emails.length;

    const saved = await call('account:favorite-folders', {
      accountId: account.id,
      favoriteFolders: ['sent', ' box:Projects ', 'inbox', 'sent', 'starred', '', 42],
    });
    const expected = ['sent', 'box:Projects', 'inbox'];
    assert.deepEqual(saved.favoriteFolders, expected, 'favourites must be clean and unique');
    assert.deepEqual((await call('account:get')).favoriteFolders, expected);
    assert.deepEqual((await call('account:list'))[0].favoriteFolders, expected);

    const cached = await call('mail:cached');
    for (const folderId of ['inbox', 'sent', 'box:Projects']) {
      assert.ok(
        cached.folders.some((folder) => folder.id === folderId),
        `favourites must not change synced folders: ${folderId}`,
      );
    }
    assert.equal(cached.emails.length, initialCount, 'favourites must not change cached mail');

    const preserved = await call('account:save', {
      ...config('Favourite User Edited'),
      id: account.id,
    });
    assert.deepEqual(
      preserved.favoriteFolders,
      expected,
      'editing account details must keep favourite folders',
    );

    const customOnly = await call('account:favorite-folders', {
      accountId: account.id,
      favoriteFolders: ['box:Projects'],
    });
    assert.deepEqual(customOnly.favoriteFolders, ['box:Projects']);
    assert.deepEqual((await call('account:get')).favoriteFolders, ['box:Projects']);

    const cleared = await call('account:favorite-folders', {
      accountId: account.id,
      favoriteFolders: [],
    });
    assert.equal(cleared.favoriteFolders, undefined, 'an empty list must clear favourites');

    const restored = await call('account:favorite-folders', {
      accountId: account.id,
      favoriteFolders: ['inbox', 'box:Projects'],
    });
    assert.deepEqual(restored.favoriteFolders, ['inbox', 'box:Projects']);
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await favImap.close();
    await favSmtp.close();
  }
  console.log('FAVOURITE_FOLDERS ok');
}

async function testEmailRules(call) {
  const ruleStorage = makeMailStorage({
    inbox: [
      inboxMessage({
        from: 'Boss <boss@example.com>',
        to: 'rules@daymail.test',
        subject: 'Old invoice',
        messageId: 'rule-old-invoice',
        hoursAgo: 2,
      }),
    ],
  });
  for (const name of ['Projects', 'Work']) ruleStorage[''].folders[name] = { messages: [] };
  const ruleImap = await startImapServer({
    user: 'rules@daymail.test',
    password: 'rules-pass',
    storage: ruleStorage,
  });
  const ruleSmtp = await startSmtpServer({
    user: 'rules@daymail.test',
    password: 'rules-pass',
  });
  const appendInbox = (message) =>
    ruleImap.appendTo('INBOX', {
      date: new Date(),
      text: `Message body for ${message.subject}.`,
      ...message,
    });
  const config = (name = 'Rule User') =>
    accountConfig({
      name,
      email: 'rules@daymail.test',
      password: 'rules-pass',
      imap: { port: ruleImap.port },
      smtp: { port: ruleSmtp.port },
      caldavUrl: '',
    });
  const cachedBySubject = async () => {
    const cached = await call('mail:cached');
    const map = new Map();
    for (const email of cached.emails) {
      if (!map.has(email.subject)) map.set(email.subject, []);
      map.get(email.subject).push(email);
    }
    return map;
  };
  try {
    const account = await call('account:save', config());
    const initial = await call('mail:sync');
    assert.equal(account.rules, undefined, 'a new account must have no rules');
    assert.equal(initial.emails.find((email) => email.subject === 'Old invoice')?.folder, 'inbox');

    const saved = await call('account:rules', {
      accountId: account.id,
      rules: [
        { id: 'rule-boss', field: 'from', contains: '  Boss@Example.com ', target: 'box:Projects' },
        { id: 'rule-invoice', field: 'subject', contains: 'invoice', target: 'archive' },
        { id: 'rule-team', field: 'to', contains: 'team@example.org', target: 'box:Work' },
        { id: 'rule-bad-field', field: 'body', contains: 'secret', target: 'box:Work' },
        { id: 'rule-empty', field: 'from', contains: '   ', target: 'box:Work' },
        { id: 'rule-starred', field: 'subject', contains: 'x', target: 'starred' },
        { id: 'rule-inbox', field: 'subject', contains: 'x', target: 'inbox' },
      ],
    });
    const expectedRules = [
      { id: 'rule-boss', field: 'from', contains: 'Boss@Example.com', target: 'box:Projects' },
      { id: 'rule-invoice', field: 'subject', contains: 'invoice', target: 'archive' },
      { id: 'rule-team', field: 'to', contains: 'team@example.org', target: 'box:Work' },
    ];
    assert.deepEqual(saved.rules, expectedRules, 'rules must be clean and keep their order');
    assert.deepEqual((await call('account:get')).rules, expectedRules);
    assert.deepEqual((await call('account:list'))[0].rules, expectedRules);

    // Adding a rule must not move mail that is already in Inbox.
    await call('mail:sync');
    assert.equal(ruleImap.messageCount('INBOX'), 1, 'old mail must stay in Inbox');
    assert.equal(ruleImap.messageCount('Projects'), 0);
    assert.equal(ruleImap.messageCount('Archive'), 0);
    assert.equal(ruleImap.messageCount('Work'), 0);
    let bySubject = await cachedBySubject();
    assert.equal(bySubject.get('Old invoice')?.[0]?.folder, 'inbox');

    appendInbox({
      from: 'Boss <boss@example.com>',
      to: 'rules@daymail.test',
      subject: 'Invoice from boss',
      messageId: 'rule-new-boss',
    });
    appendInbox({
      from: 'Accounts <accounts@example.org>',
      to: 'rules@daymail.test',
      subject: 'INVOICE 42',
      messageId: 'rule-new-invoice',
    });
    appendInbox({
      from: 'Person <person@example.org>',
      to: 'Team <team@example.org>',
      subject: 'Hello team',
      messageId: 'rule-new-team',
    });
    appendInbox({
      from: 'Friend <friend@example.org>',
      to: 'rules@daymail.test',
      subject: 'Lunch',
      messageId: 'rule-new-normal',
    });

    const afterRules = await call('mail:sync');
    assert.deepEqual(
      afterRules.newInbox.map((message) => message.subject),
      ['Lunch'],
      'only new Inbox mail that no rule moved must be reported as new Inbox mail',
    );
    assert.equal(ruleImap.messageCount('INBOX'), 2, 'Inbox must keep old mail and the unmatched new mail');
    assert.equal(ruleImap.messageCount('Projects'), 1, 'first matching rule must win and move to Projects');
    assert.equal(ruleImap.messageCount('Archive'), 1, 'Subject rule must move the invoice mail to Archive');
    assert.equal(ruleImap.messageCount('Work'), 1, 'To rule must move the team mail to Work');
    bySubject = await cachedBySubject();
    assert.equal(bySubject.get('Old invoice')?.[0]?.folder, 'inbox');
    assert.deepEqual(
      (bySubject.get('Invoice from boss') || []).map((email) => email.folder),
      ['box:Projects'],
      'case-insensitive From rule must win over the Subject rule and not duplicate the mail',
    );
    assert.deepEqual(
      (bySubject.get('INVOICE 42') || []).map((email) => email.folder),
      ['archive'],
    );
    assert.deepEqual(
      (bySubject.get('Hello team') || []).map((email) => email.folder),
      ['box:Work'],
    );
    assert.deepEqual((bySubject.get('Lunch') || []).map((email) => email.folder), ['inbox']);

    // A second sync must not move or duplicate the messages again.
    const secondSync = await call('mail:sync');
    assert.equal(secondSync.newInbox.length, 0);
    assert.equal(ruleImap.messageCount('INBOX'), 2);
    assert.equal(ruleImap.messageCount('Projects'), 1);
    assert.equal(ruleImap.messageCount('Archive'), 1);
    assert.equal(ruleImap.messageCount('Work'), 1);
    bySubject = await cachedBySubject();
    assert.equal(bySubject.get('Invoice from boss')?.length, 1);
    assert.equal(bySubject.get('Invoice from boss')?.[0]?.folder, 'box:Projects');

    // Reordering rules must change which rule runs first.
    const reordered = await call('account:rules', {
      accountId: account.id,
      rules: [expectedRules[1], expectedRules[0], expectedRules[2]],
    });
    assert.deepEqual(
      reordered.rules.map((rule) => rule.id),
      ['rule-invoice', 'rule-boss', 'rule-team'],
      'saved rules must keep the new order',
    );
    assert.deepEqual(
      (await call('account:get')).rules.map((rule) => rule.id),
      ['rule-invoice', 'rule-boss', 'rule-team'],
      'saved rule order must persist',
    );
    appendInbox({
      from: 'Boss <boss@example.com>',
      to: 'rules@daymail.test',
      subject: 'Invoice after reorder',
      messageId: 'rule-new-reordered',
    });
    await call('mail:sync');
    assert.equal(ruleImap.messageCount('Projects'), 1, 'moved rules must not run again');
    assert.equal(ruleImap.messageCount('Archive'), 2, 'the first rule in the new order must win');
    bySubject = await cachedBySubject();
    assert.deepEqual(
      (bySubject.get('Invoice after reorder') || []).map((email) => email.folder),
      ['archive'],
      'mail that matches two reordered rules must go to the first rule folder',
    );

    // Editing a rule in place must keep its id and position and use the new match.
    const editedRule = {
      ...expectedRules[0],
      field: 'from',
      contains: 'friend@example.org',
      target: 'box:Work',
    };
    const edited = await call('account:rules', {
      accountId: account.id,
      rules: [expectedRules[1], editedRule, expectedRules[2]],
    });
    assert.deepEqual(
      edited.rules.map((rule) => rule.id),
      ['rule-invoice', 'rule-boss', 'rule-team'],
      'editing a rule must keep its id and position',
    );
    assert.deepEqual(
      (await call('account:get')).rules[1],
      editedRule,
      'edited rule values must persist',
    );
    appendInbox({
      from: 'Friend <friend@example.org>',
      to: 'rules@daymail.test',
      subject: 'Updated rule message',
      messageId: 'rule-new-edited',
    });
    await call('mail:sync');
    assert.equal(ruleImap.messageCount('Work'), 2, 'an edited rule must move mail to its new folder');
    bySubject = await cachedBySubject();
    assert.deepEqual(
      (bySubject.get('Updated rule message') || []).map((email) => email.folder),
      ['box:Work'],
      'edited rule must match new text and move mail to the new folder',
    );

    // A missing target folder must leave the message in Inbox and not fail sync.
    await call('account:rules', {
      accountId: account.id,
      rules: [
        { id: 'rule-missing', field: 'subject', contains: 'MissingFolder', target: 'box:Missing' },
      ],
    });
    appendInbox({
      from: 'Friend <friend@example.org>',
      to: 'rules@daymail.test',
      subject: 'MissingFolder mail',
      messageId: 'rule-new-missing',
    });
    const missingSync = await call('mail:sync');
    assert.ok(missingSync.newInbox.some((message) => message.subject === 'MissingFolder mail'));
    bySubject = await cachedBySubject();
    assert.equal(bySubject.get('MissingFolder mail')?.[0]?.folder, 'inbox');
    assert.equal(ruleImap.messageCount('INBOX'), 3);

    // Clearing rules stops new moves.
    const cleared = await call('account:rules', { accountId: account.id, rules: [] });
    assert.equal(cleared.rules, undefined, 'an empty list must clear rules');
    appendInbox({
      from: 'Boss <boss@example.com>',
      to: 'rules@daymail.test',
      subject: 'After clear',
      messageId: 'rule-after-clear',
    });
    await call('mail:sync');
    bySubject = await cachedBySubject();
    assert.equal(bySubject.get('After clear')?.[0]?.folder, 'inbox');
    assert.equal(ruleImap.messageCount('INBOX'), 4);

    // Editing account details must keep saved rules.
    await call('account:rules', {
      accountId: account.id,
      rules: expectedRules.map((rule) => ({ ...rule })),
    });
    const preserved = await call('account:save', {
      ...config('Rule User Edited'),
      id: account.id,
    });
    assert.deepEqual(preserved.rules, expectedRules, 'account edits must keep rules');
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await ruleImap.close();
    await ruleSmtp.close();
  }
  console.log('EMAIL_RULES ok');
}

async function testPerServerCredentials(call, servers, store) {
  const { caldav } = servers;
  const sharedLogin = 'mixed@daymail.test';
  const sharedPass = 'shared-account-pass';
  const imapLogin = 'imap-login@daymail.test';
  const imapPass = 'imap-server-pass';
  const smtpLogin = 'smtp-login@daymail.test';
  const smtpPass = 'smtp-server-pass';
  const calLogin = 'caldav-login@daymail.test';
  const calPass = 'caldav-server-pass';
  const cardLogin = 'carddav-login@daymail.test';
  const cardPass = 'carddav-server-pass';

  caldav.addUser(sharedLogin, sharedPass);
  caldav.addUser(calLogin, calPass);
  caldav.addUser(cardLogin, cardPass);
  caldav.addCalendar(calLogin, {
    slug: 'mixed',
    displayName: 'Mixed Calendar',
    events: {
      'mixed.ics': calendarIcs('mixed-event@test', 'Per-server calendar event'),
    },
  });
  caldav.addCalendar(sharedLogin, {
    slug: 'shared',
    displayName: 'Shared Calendar',
    events: {
      'shared.ics': calendarIcs('shared-event@test', 'Default sign-in calendar event'),
    },
  });
  caldav.addAddressBook(cardLogin, {
    slug: 'mixed',
    displayName: 'Mixed Address Book',
    contacts: {
      'mixed.vcf': vcard({ fn: 'Per-Server Contact', emails: ['contact@example.org'] }),
    },
  });
  caldav.addAddressBook(sharedLogin, {
    slug: 'shared',
    displayName: 'Shared Address Book',
    contacts: {
      'shared.vcf': vcard({ fn: 'Default Contact', emails: ['default@example.org'] }),
    },
  });

  const storage = makeMailStorage({
    inbox: [
      inboxMessage({
        to: sharedLogin,
        subject: 'Per-server login inbox',
        messageId: 'per-server-inbox-1',
        hoursAgo: 1,
      }),
    ],
  });
  const imapServer = await startImapServer({
    user: sharedLogin,
    password: sharedPass,
    users: { [sharedLogin]: sharedPass, [imapLogin]: imapPass },
    storage,
  });
  const smtpServer = await startSmtpServer({
    user: sharedLogin,
    password: sharedPass,
    users: { [sharedLogin]: sharedPass, [smtpLogin]: smtpPass },
  });
  const config = {
    name: 'Mixed Login User',
    email: sharedLogin,
    password: sharedPass,
    imap: {
      host: '127.0.0.1',
      port: imapServer.port,
      secure: false,
      username: imapLogin,
      password: imapPass,
    },
    smtp: {
      host: '127.0.0.1',
      port: smtpServer.port,
      secure: false,
      username: smtpLogin,
      password: smtpPass,
    },
    caldav: { url: caldav.url, username: calLogin, password: calPass },
    carddav: { url: caldav.url, username: cardLogin, password: cardPass },
    allowSelfSigned: true,
  };
  try {
    const tested = await call('account:test', config);
    assert.equal(tested.imap.ok, true, tested.imap.error || 'per-server IMAP test failed');
    assert.equal(tested.smtp.ok, true, tested.smtp.error || 'per-server SMTP test failed');
    assert.equal(tested.caldav.ok, true, tested.caldav.error || 'per-server CalDAV test failed');
    assert.equal(tested.carddav.ok, true, tested.carddav.error || 'per-server CardDAV test failed');
    assert.equal(tested.caldav.detail, '1 calendar found');
    assert.equal(tested.carddav.detail, '1 contact found');

    const wrong = await call('account:test', {
      ...config,
      imap: { ...config.imap, password: 'wrong-imap' },
      smtp: { ...config.smtp, password: 'wrong-smtp' },
      caldav: { ...config.caldav, password: 'wrong-cal' },
      carddav: { ...config.carddav, password: 'wrong-card' },
    });
    assert.equal(wrong.imap.ok, false, 'IMAP must reject a wrong server password');
    assert.equal(wrong.smtp.ok, false, 'SMTP must reject a wrong server password');
    assert.equal(wrong.caldav.ok, false, 'CalDAV must reject a wrong server password');
    assert.equal(wrong.carddav.ok, false, 'CardDAV must reject a wrong server password');

    const fallback = await call('account:test', {
      ...config,
      imap: { ...config.imap, username: '', password: '' },
      smtp: { ...config.smtp, username: '', password: '' },
      caldav: { ...config.caldav, username: '', password: '' },
      carddav: { ...config.carddav, username: '', password: '' },
    });
    assert.equal(fallback.imap.ok, true, fallback.imap.error || 'blank IMAP fields must use the shared login');
    assert.equal(fallback.smtp.ok, true, fallback.smtp.error || 'blank SMTP fields must use the shared login');
    assert.equal(fallback.caldav.ok, true, fallback.caldav.error || 'blank CalDAV fields must use the shared login');
    assert.equal(fallback.carddav.ok, true, fallback.carddav.error || 'blank CardDAV fields must use the shared login');

    const saved = await call('account:save', config);
    assert.equal(saved.imap.username, imapLogin);
    assert.equal(saved.smtp.username, smtpLogin);
    assert.equal(saved.caldav.username, calLogin);
    assert.equal(saved.carddav.username, cardLogin);
    for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
      assert.ok(!('password' in saved[key]), `public ${key} settings must hide the server password`);
      assert.equal(saved[key].hasPassword, true, `${key} must say that a server password is saved`);
    }
    assert.ok(!('password' in saved), 'public account must hide the shared password');

    const accountsPath = path.join(DATA_ROOT, 'accounts.json');
    noPlaintext(accountsPath, [sharedPass, imapPass, smtpPass, calPass, cardPass]);
    const stored = JSON.parse(fs.readFileSync(accountsPath, 'utf8')).accounts.find(
      (item) => item.id === saved.id,
    );
    for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
      assert.equal(stored[key].username, config[key].username);
      assert.ok(
        stored[key].password && typeof stored[key].password === 'object',
        `${key} password must be encrypted in accounts.json`,
      );
      assert.notEqual(
        stored[key].password.value,
        config[key].password,
        `${key} password must not be stored as plain text`,
      );
    }
    const full = store.getFullAccount(saved.id);
    assert.equal(full.imap.password, imapPass);
    assert.equal(full.smtp.password, smtpPass);
    assert.equal(full.caldav.password, calPass);
    assert.equal(full.carddav.password, cardPass);

    const syncedMail = await call('mail:sync');
    assert.ok(mailSubjects(syncedMail).includes('Per-server login inbox'));
    const sent = await sendMail({
      to: [{ name: '', email: 'friend@example.org' }],
      cc: [],
      bcc: [],
      subject: 'Per-server SMTP send',
      html: '<p>Custom sign-in works.</p>',
      attachments: [],
    });
    assert.equal(sent.warning, null, sent.warning || 'SMTP send must use the server sign-in');
    assert.equal(smtpServer.messages.length, 1);
    assert.equal(smtpServer.messages[0].from, sharedLogin);
    const syncedCalendar = await call('calendar:sync');
    assert.deepEqual(calendarTitles(syncedCalendar), ['Per-server calendar event']);
    const syncedContacts = await call('contacts:sync');
    assert.deepEqual(syncedContacts, [
      { name: 'Per-Server Contact', email: 'contact@example.org' },
    ]);

    // Editing with an untouched password field must keep the saved server passwords.
    const preserved = await call('account:save', {
      ...config,
      id: saved.id,
      name: 'Mixed Login User Edited',
      imap: { host: config.imap.host, port: config.imap.port, secure: false, username: imapLogin },
      smtp: { host: config.smtp.host, port: config.smtp.port, secure: false, username: smtpLogin },
      caldav: { url: caldav.url, username: calLogin },
      carddav: { url: caldav.url, username: cardLogin },
    });
    for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
      assert.equal(preserved[key].hasPassword, true, `editing must keep the saved ${key} password`);
    }
    const fullPreserved = store.getFullAccount(saved.id);
    assert.equal(fullPreserved.imap.password, imapPass);
    assert.equal(fullPreserved.smtp.password, smtpPass);
    assert.equal(fullPreserved.caldav.password, calPass);
    assert.equal(fullPreserved.carddav.password, cardPass);
    assert.ok(mailSubjects(await call('mail:sync')).includes('Per-server login inbox'));

    // Empty fields on save must clear the server passwords and use the shared login.
    const cleared = await call('account:save', {
      ...config,
      id: saved.id,
      imap: { host: config.imap.host, port: config.imap.port, secure: false, username: '', password: '' },
      smtp: { host: config.smtp.host, port: config.smtp.port, secure: false, username: '', password: '' },
      caldav: { url: caldav.url, username: '', password: '' },
      carddav: { url: caldav.url, username: '', password: '' },
    });
    for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
      assert.equal(cleared[key].username, undefined, `empty ${key} username must use the email address`);
      assert.equal(cleared[key].hasPassword, undefined, `empty ${key} password must clear the saved server password`);
    }
    const fullCleared = store.getFullAccount(saved.id);
    for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
      assert.equal(fullCleared[key].username, undefined);
      assert.equal(fullCleared[key].password, undefined);
    }
    assert.ok(mailSubjects(await call('mail:sync')).includes('Per-server login inbox'));
    assert.ok(
      calendarTitles(await call('calendar:sync')).includes('Default sign-in calendar event'),
      'cleared CalDAV fields must use the shared login',
    );
    assert.deepEqual(await call('contacts:sync'), [
      { name: 'Default Contact', email: 'default@example.org' },
    ]);
    assert.equal((await call('account:disconnect')).disconnected, true);
  } finally {
    await imapServer.close();
    await smtpServer.close();
  }
  console.log('PER_SERVER_CREDENTIALS ok');
}

async function testAddressBookContacts(call, servers, store) {
  const { caldav } = servers;
  const contactsImap = await startImapServer({
    user: 'contacts@daymail.test',
    password: 'contacts-pass',
    storage: makeMailStorage(),
  });
  const contactsSmtp = await startSmtpServer({
    user: 'contacts@daymail.test',
    password: 'contacts-pass',
  });
  const expectedContacts = [
    { name: 'Daymail Team', email: 'team@example.org' },
    { name: 'Lee Park', email: 'lee@example.org' },
    { name: 'Maya Chen', email: 'maya@example.org' },
    { name: 'Rina Patel', email: 'rina@example.org' },
    { name: 'Sam Rivera', email: 'sam@example.org' },
  ];
  try {
    const config = accountConfig({
      name: 'Contacts User',
      email: 'contacts@daymail.test',
      password: 'contacts-pass',
      imap: contactsImap,
      smtp: contactsSmtp,
      caldavUrl: caldav.url,
      carddavUrl: caldav.url,
    });

    const tested = await call('account:test', config);
    assert.equal(tested.imap.ok, true, tested.imap.error || 'contacts IMAP test failed');
    assert.equal(tested.carddav.ok, true, tested.carddav.error || 'CardDAV test failed');
    assert.equal(tested.carddav.detail, '5 contacts found');

    const wrongPassword = await call('account:test', {
      ...config,
      password: 'wrong-password',
    });
    assert.equal(wrongPassword.carddav.ok, false, 'CardDAV must reject a wrong password');

    const account = await call('account:save', config);
    assert.equal(account.carddav.url, caldav.url, 'saved account must keep the CardDAV address');

    const synced = await call('contacts:sync');
    assert.deepEqual(synced, expectedContacts, 'CardDAV sync must parse, dedupe, and sort contacts');
    assert.deepEqual(await call('contacts:cached'), synced);

    const cachePath = path.join(DATA_ROOT, 'account-cache', account.id, 'contacts.json');
    assert.ok(fs.existsSync(cachePath), 'contact sync must write the address book cache');
    const cacheOnDisk = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    assert.deepEqual(cacheOnDisk.contacts, expectedContacts);
    assert.equal(cacheOnDisk.addressBooks.length, 2, 'both address books must be stored');

    const unchangedStart = caldav.requests.length;
    assert.deepEqual(await call('contacts:sync'), expectedContacts);
    assert.ok(
      !caldav.requests.slice(unchangedStart).some((request) => request.method === 'REPORT'),
      'an unchanged CardDAV address book must skip change reports',
    );

    const contactChangeStart = caldav.requests.length;
    caldav.setContact(
      'contacts@daymail.test',
      'personal',
      'maya.vcf',
      vcard({ fn: 'Maya Chen Updated', emails: ['maya@example.org'] }),
    );
    caldav.removeContact('contacts@daymail.test', 'team', 'lee.vcf');
    caldav.setContact(
      'contacts@daymail.test',
      'team',
      'new.vcf',
      vcard({ fn: 'New Person', emails: ['new@example.org'] }),
    );
    const changed = await call('contacts:sync');
    const contactChangeRequests = caldav.requests.slice(contactChangeStart);
    assert.ok(
      contactChangeRequests.some(
        (request) => /sync-collection/i.test(request.body) && /sync-0/i.test(request.body),
      ),
      'changed CardDAV address books must use sync-collection with the saved token',
    );
    assert.ok(
      contactChangeRequests.some(
        (request) => request.method === 'REPORT' && /addressbook-multiget/i.test(request.body),
      ),
      'CardDAV sync must load only changed vCards',
    );
    assert.ok(
      !contactChangeRequests.some(
        (request) => request.method === 'REPORT' && /addressbook-query/i.test(request.body),
      ),
      'changed CardDAV address books must not run a full address book query',
    );
    assert.ok(
      changed.some(
        (contact) => contact.name === 'Maya Chen Updated' && contact.email === 'maya@example.org',
      ),
      'a renamed vCard must update the cached contact',
    );
    assert.ok(
      !changed.some((contact) => contact.email === 'lee@example.org'),
      'a deleted vCard must disappear from the cache',
    );
    assert.ok(
      changed.some((contact) => contact.name === 'New Person' && contact.email === 'new@example.org'),
      'a new vCard must appear after sync',
    );

    const cacheAfterDelta = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const storedTeamToken = cacheAfterDelta.addressBooks.find(
      (book) => book.displayName === 'Team Contacts',
    ).syncToken;
    assert.ok(
      storedTeamToken && storedTeamToken !== 'sync-0',
      'CardDAV sync must store the token returned by sync-collection',
    );
    const secondContactStart = caldav.requests.length;
    caldav.setContact(
      'contacts@daymail.test',
      'team',
      'new.vcf',
      vcard({ fn: 'New Person Updated', emails: ['new@example.org'] }),
    );
    const secondChanged = await call('contacts:sync');
    const secondContactRequests = caldav.requests.slice(secondContactStart);
    assert.ok(
      secondContactRequests.some(
        (request) =>
          /sync-collection/i.test(request.body) && request.body.includes(storedTeamToken),
      ),
      'the next CardDAV change must send the token saved from the previous report',
    );
    assert.ok(
      secondChanged.some(
        (contact) => contact.name === 'New Person Updated' && contact.email === 'new@example.org',
      ),
      'the second CardDAV change must update the cached contact',
    );

    await assert.rejects(
      call('account:save', {
        ...config,
        id: account.id,
        carddav: { url: 'ftp://contacts.example.com/' },
      }),
      /valid CardDAV address/,
      'an invalid CardDAV address must be rejected',
    );

    const disconnected = await call('account:disconnect');
    assert.equal(disconnected.disconnected, true);
    assert.deepEqual(await call('contacts:cached'), [], 'disconnect must clear cached contacts');
    assert.ok(!fs.existsSync(path.join(DATA_ROOT, 'account-cache', account.id)));
  } finally {
    await contactsImap.close();
    await contactsSmtp.close();
  }
  console.log('ADDRESS_BOOK_CONTACTS ok');
}

async function testOAuthAddressBook(call, servers, store) {
  const { caldav } = servers;
  const oauthClient = require(path.join(ELECTRON_DIR, 'oauth-client.cjs'));
  const googleDef = oauthClient.providerDefinition('google', {});
  const microsoftDef = oauthClient.providerDefinition('microsoft', {});
  const authParams = { clientId: 'test-id', redirectUri: 'http://127.0.0.1', state: 's', codeChallenge: 'c' };
  const googleScopes = new URL(oauthClient.buildAuthorizationUrl(googleDef, authParams)).searchParams
    .get('scope')
    .split(' ');
  const microsoftScopes = new URL(
    oauthClient.buildAuthorizationUrl(microsoftDef, authParams),
  ).searchParams
    .get('scope')
    .split(' ');
  assert.ok(
    googleScopes.some((scope) => scope === 'https://www.googleapis.com/auth/carddav'),
    'Google sign-in must ask for the CardDAV contacts scope',
  );
  assert.equal(
    googleDef.carddavUrl,
    'https://www.googleapis.com/',
    'Google sign-in must use the Google CardDAV server',
  );
  assert.ok(
    microsoftScopes.includes('https://graph.microsoft.com/Contacts.Read'),
    'Microsoft sign-in must ask for the Contacts.Read scope',
  );
  assert.equal(
    microsoftDef.carddavUrl,
    'https://graph.microsoft.com/v1.0/me/contacts',
    'Microsoft sign-in must connect the Microsoft Contacts address book',
  );

  // Google sign-in must read Google Contacts through CardDAV with its Bearer token.
  caldav.addAddressBook('oauth@daymail.test', {
    slug: 'google',
    displayName: 'Google Contacts',
    contacts: {
      'maya.vcf': vcard({ fn: 'Google Maya', emails: ['google.maya@example.org'] }),
      'lee.vcf': vcard({ fn: 'Google Lee', emails: ['google.lee@example.org'] }),
    },
  });
  caldav.allowBearer('google-contacts-token', 'oauth@daymail.test');
  const googleAccount = store.addAccount({
    name: 'Google Contacts User',
    email: 'oauth@daymail.test',
    auth: 'oauth',
    provider: 'google',
    password: '',
    imap: { host: '127.0.0.1', port: servers.demoImap.port, secure: false },
    smtp: { host: '127.0.0.1', port: servers.demoSmtp.port, secure: false },
    caldav: { url: '' },
    carddav: { url: caldav.url },
    allowSelfSigned: true,
    oauth: {
      accessToken: 'google-contacts-token',
      refreshToken: '',
      expiresAt: Date.now() + 3600000,
    },
  });
  try {
    const before = caldav.requests.length;
    const synced = await call('contacts:sync');
    assert.deepEqual(synced, [
      { name: 'Google Lee', email: 'google.lee@example.org' },
      { name: 'Google Maya', email: 'google.maya@example.org' },
    ]);
    const googleRequests = caldav.requests.slice(before);
    assert.ok(googleRequests.length > 0, 'Google Contacts sync must contact the CardDAV server');
    assert.ok(
      googleRequests.every((request) => request.authorization === 'Bearer google-contacts-token'),
      'Google Contacts CardDAV requests must use the OAuth Bearer token',
    );
    const googleCache = JSON.parse(
      fs.readFileSync(path.join(DATA_ROOT, 'account-cache', googleAccount.id, 'contacts.json'), 'utf8'),
    );
    assert.deepEqual(googleCache.contacts, synced);
    assert.ok(
      googleCache.addressBooks.some((book) => book.displayName === 'Google Contacts'),
      'Google address book must be stored in the contacts cache',
    );
  } finally {
    store.removeAccount(googleAccount.id);
  }

  // Microsoft sign-in must read Outlook contacts through Microsoft Graph.
  const graphRequests = [];
  const jsonResponse = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  const originalFetch = global.fetch;
  const tokenRequests = [];
  global.fetch = async (url, init = {}) => {
    const text = String(url);
    if (text === microsoftDef.tokenUrl) {
      const params = Object.fromEntries(new URLSearchParams(String(init.body)));
      tokenRequests.push(params);
      return jsonResponse({
        access_token: 'microsoft-contacts-token',
        refresh_token: 'microsoft-refresh-2',
        expires_in: 3600,
      });
    }
    if (!text.startsWith('https://graph.microsoft.com/v1.0/')) {
      throw new Error(`Unexpected network request in OAuth address book test: ${text}`);
    }
    graphRequests.push({
      url: text,
      authorization: new Headers(init.headers || {}).get('authorization'),
    });
    if (text === 'https://graph.microsoft.com/v1.0/me/contacts/delta?$select=displayName,emailAddresses') {
      return jsonResponse({
        value: [
          { id: 'graph-contact', displayName: 'Graph Contact', emailAddresses: [{ address: 'graph@example.org' }] },
          { id: 'graph-no-email', displayName: 'No Email', emailAddresses: [{ name: 'No Email' }] },
          { id: 'graph-duplicate', displayName: 'Graph Duplicate', emailAddresses: [{ address: 'GRAPH@example.org' }] },
        ],
        '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/contacts/delta?$skiptoken=2',
      });
    }
    if (text === 'https://graph.microsoft.com/v1.0/me/contacts/delta?$skiptoken=2') {
      return jsonResponse({
        value: [
          { id: 'graph-second', displayName: 'Graph Second', emailAddresses: [{ address: 'second@example.org' }] },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/contacts/delta?$deltatoken=default',
      });
    }
    if (text.startsWith('https://graph.microsoft.com/v1.0/me/contactFolders/folder-work/contacts/delta')) {
      return jsonResponse({
        value: [
          {
            id: 'work-person',
            displayName: 'Work Person',
            emailAddresses: [{ address: 'work@example.org' }, { address: 'graph@example.org' }],
          },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/contactFolders/folder-work/contacts/delta?$deltatoken=work',
      });
    }
    if (text === 'https://graph.microsoft.com/v1.0/me/contacts/delta?$deltatoken=default') {
      return jsonResponse({
        value: [
          { id: 'graph-contact', displayName: 'Graph Contact Updated', emailAddresses: [{ address: 'graph@example.org' }] },
          { id: 'graph-second', '@removed': { reason: 'deleted' } },
        ],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/contacts/delta?$deltatoken=default2',
      });
    }
    if (text === 'https://graph.microsoft.com/v1.0/me/contactFolders/folder-work/contacts/delta?$deltatoken=work') {
      return jsonResponse({
        value: [],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/contactFolders/folder-work/contacts/delta?$deltatoken=work2',
      });
    }
    if (text === 'https://graph.microsoft.com/v1.0/me/contactFolders?$select=displayName&$top=100') {
      return jsonResponse({
        value: [
          { id: 'folder-work', displayName: 'Work' },
          { id: 'folder-bad', displayName: 'Broken' },
        ],
      });
    }
    if (text.startsWith('https://graph.microsoft.com/v1.0/me/contactFolders/folder-bad/contacts')) {
      return jsonResponse({ error: { message: 'Folder is not available.' } }, 500);
    }
    throw new Error(`Unexpected Microsoft Graph request: ${text}`);
  };
  const microsoftAccount = store.addAccount({
    name: 'Microsoft Contacts User',
    email: 'microsoft-contacts@daymail.test',
    auth: 'oauth',
    provider: 'microsoft',
    password: '',
    imap: { host: '127.0.0.1', port: servers.demoImap.port, secure: false },
    smtp: { host: '127.0.0.1', port: servers.demoSmtp.port, secure: false },
    caldav: { url: '' },
    carddav: { url: 'https://graph.microsoft.com/v1.0/me/contacts' },
    allowSelfSigned: false,
    oauth: {
      accessToken: 'microsoft-mail-token',
      refreshToken: 'microsoft-refresh-1',
      expiresAt: Date.now() + 3600000,
    },
  });
  try {
    const synced = await call('contacts:sync');
    assert.deepEqual(synced, [
      { name: 'Graph Contact', email: 'graph@example.org' },
      { name: 'Graph Second', email: 'second@example.org' },
      { name: 'Work Person', email: 'work@example.org' },
    ]);
    assert.ok(
      graphRequests.length >= 5,
      'Microsoft Contacts sync must fetch the default folder, pages, and contact folders',
    );
    assert.ok(
      graphRequests.every(
        (request) => request.authorization === 'Bearer microsoft-contacts-token',
      ),
      'Microsoft Graph contacts requests must use the contacts token, not the mail token',
    );
    assert.equal(tokenRequests.length, 1, 'one contacts token must serve the whole sync');
    assert.equal(tokenRequests[0].refresh_token, 'microsoft-refresh-1');
    assert.equal(
      tokenRequests[0].scope,
      'offline_access https://graph.microsoft.com/Contacts.Read',
      'the contacts token request must name only the contacts service',
    );
    const savedOAuth = store.getFullAccount(microsoftAccount.id).oauth;
    assert.equal(savedOAuth.accessToken, 'microsoft-mail-token', 'the mail token must stay saved');
    assert.equal(savedOAuth.refreshToken, 'microsoft-refresh-2', 'a rotated token must be saved');
    assert.ok(graphRequests.some((request) => request.url.includes('$skiptoken=2')));
    const microsoftCache = JSON.parse(
      fs.readFileSync(
        path.join(DATA_ROOT, 'account-cache', microsoftAccount.id, 'contacts.json'),
        'utf8',
      ),
    );
    assert.deepEqual(microsoftCache.contacts, synced);
    assert.ok(microsoftCache.addressBooks.some((book) => book.displayName === 'Work'));
    assert.ok(
      !microsoftCache.addressBooks.some((book) => book.url.includes('folder-bad')),
      'a broken contact folder must not be stored as an address book',
    );

    graphRequests.length = 0;
    const syncedDelta = await call('contacts:sync');
    assert.deepEqual(syncedDelta, [
      { name: 'Graph Contact Updated', email: 'graph@example.org' },
      { name: 'Work Person', email: 'work@example.org' },
    ]);
    assert.ok(
      graphRequests.some((request) => request.url.includes('$deltatoken=default')),
      'Microsoft Contacts sync must send the saved delta link',
    );
    assert.ok(
      graphRequests.some((request) => request.url.includes('$deltatoken=work')),
      'each contact folder must send its saved delta link',
    );
    assert.ok(
      !graphRequests.some(
        (request) =>
          request.url ===
          'https://graph.microsoft.com/v1.0/me/contacts/delta?$select=displayName,emailAddresses',
      ),
      'an incremental Microsoft Contacts sync must not read the full list',
    );
    assert.equal(tokenRequests.length, 1, 'a valid contacts token must be used again');

    graphRequests.length = 0;
    global.fetch = async () => jsonResponse({ error: { message: 'No access' } }, 401);
    await assert.rejects(
      call('contacts:sync'),
      /Microsoft Contacts did not accept the sign-in/,
      'a missing contacts permission must ask for Microsoft sign-in again',
    );
  } finally {
    store.removeAccount(microsoftAccount.id);
    global.fetch = originalFetch;
  }
  console.log('OAUTH_ADDRESS_BOOK ok');
}

async function testCalendarReminders(call, servers) {
  const { caldav } = servers;
  const remindersImap = await startImapServer({
    user: 'reminders@daymail.test',
    password: 'reminders-pass',
    storage: makeMailStorage({}),
  });
  const remindersSmtp = await startSmtpServer({
    user: 'reminders@daymail.test',
    password: 'reminders-pass',
  });
  try {
    const dayTen = localDayKey(10);
    const seriesDay = localDayKey(20);
    caldav.addCalendar('reminders@daymail.test', {
      slug: 'planning',
      displayName: 'Planning',
      color: '#F2643DFF',
      events: {
        'server-reminder.ics': timedEventIcs({
          uid: 'server-reminder@test',
          title: 'Server reminder event',
          date: dayTen,
          startTime: '14:00',
          endTime: '15:00',
          alarmMinutes: 30,
        }),
        'reminder-series.ics': timedEventIcs({
          uid: 'reminder-series@test',
          title: 'Reminder series',
          date: seriesDay,
          startTime: '10:00',
          endTime: '11:00',
          rrule: 'FREQ=WEEKLY;COUNT=3',
          alarmMinutes: 30,
        }),
      },
    });
    const account = await call('account:save', accountConfig({
      name: 'Reminder User',
      email: 'reminders@daymail.test',
      password: 'reminders-pass',
      imap: remindersImap,
      smtp: remindersSmtp,
      caldavUrl: caldav.url,
    }));
    const synced = await call('calendar:sync');
    const planning = synced.calendars.find((calendar) => calendar.name === 'Planning');
    assert.ok(planning, 'Planning calendar must sync');
    const storedPlanning = () => caldav.getEvents('reminders@daymail.test', 'planning');
    const storedForTitle = (title) =>
      Object.values(storedPlanning()).find((ics) => ics.includes(`SUMMARY:${title}`));

    const serverEvent = synced.events.find((event) => event.title === 'Server reminder event');
    assert.ok(serverEvent, 'server reminder event must sync');
    assert.equal(serverEvent.reminderMinutes, 30, 'sync must read a VALARM display trigger');
    const seriesEvents = synced.events.filter((event) =>
      event.id.includes('reminder-series.ics#'),
    );
    assert.equal(seriesEvents.length, 3, 'reminder series must expand to three events');
    for (const event of seriesEvents) {
      assert.equal(event.reminderMinutes, 30, 'series occurrences must keep the master reminder');
    }

    const created = await call('calendar:save-event', {
      id: 'evt-reminder-create',
      title: 'Reminder create test',
      date: localDayKey(12),
      startTime: '09:15',
      endTime: '10:15',
      allDay: false,
      calendarId: planning.id,
      location: '',
      notes: '',
      guests: [],
      reminderMinutes: 15,
    });
    const createdEvent = created.events.find((event) => event.title === 'Reminder create test');
    assert.ok(createdEvent, 'new event must sync after save');
    assert.equal(createdEvent.reminderMinutes, 15, 'new event must keep its reminder');
    let createIcs = storedForTitle('Reminder create test');
    assert.ok(createIcs.includes('BEGIN:VALARM'), 'reminder must write a VALARM');
    assert.ok(createIcs.includes('ACTION:DISPLAY'), 'reminder must be a display alarm');
    assert.ok(createIcs.includes('TRIGGER:-PT15M'), 'reminder must save the trigger minutes');

    const edited = await call('calendar:save-event', {
      ...createdEvent,
      reminderMinutes: 1440,
    });
    const editedEvent = edited.events.find((event) => event.id === createdEvent.id);
    assert.equal(editedEvent.reminderMinutes, 1440, 'edited reminder must sync back');
    createIcs = storedForTitle('Reminder create test');
    assert.ok(createIcs.includes('TRIGGER:-P1D'), 'one-day reminder must save as a one-day trigger');
    assert.equal(
      (createIcs.match(/BEGIN:VALARM/g) || []).length,
      1,
      'changing a reminder must replace its VALARM',
    );

    const atStart = await call('calendar:save-event', {
      ...editedEvent,
      reminderMinutes: 0,
    });
    const atStartEvent = atStart.events.find((event) => event.id === createdEvent.id);
    assert.equal(atStartEvent.reminderMinutes, 0, 'at-start reminder must sync as zero');
    createIcs = storedForTitle('Reminder create test');
    assert.ok(createIcs.includes('TRIGGER:PT0S'), 'at-start reminder must save a zero trigger');

    const cleared = await call('calendar:save-event', {
      ...atStartEvent,
      reminderMinutes: null,
    });
    const clearedEvent = cleared.events.find((event) => event.id === createdEvent.id);
    assert.equal(clearedEvent.reminderMinutes, null, 'No reminder must sync as no reminder');
    createIcs = storedForTitle('Reminder create test');
    assert.ok(!createIcs.includes('BEGIN:VALARM'), 'No reminder must remove the display alarm');

    const allDaySaved = await call('calendar:save-event', {
      id: 'evt-reminder-allday',
      title: 'All-day reminder',
      date: dayTen,
      endDate: dayTen,
      startTime: '',
      endTime: '',
      allDay: true,
      calendarId: planning.id,
      location: '',
      notes: '',
      guests: [],
      reminderMinutes: 1440,
    });
    assert.equal(
      allDaySaved.events.find((event) => event.title === 'All-day reminder').reminderMinutes,
      1440,
      'all-day event must keep its reminder',
    );
    assert.ok(storedForTitle('All-day reminder').includes('TRIGGER:-P1D'));

    const firstOccurrence = seriesEvents[0];
    const singleCleared = await call('calendar:save-event', {
      ...firstOccurrence,
      reminderMinutes: null,
      scope: 'single',
    });
    const afterSingle = singleCleared.events.filter((event) =>
      event.id.includes('reminder-series.ics#'),
    );
    assert.equal(afterSingle.length, 3, 'single reminder edit must keep every occurrence');
    const clearedOccurrence = afterSingle.find(
      (event) => event.date === firstOccurrence.date && event.startTime === firstOccurrence.startTime,
    );
    assert.ok(clearedOccurrence, 'edited occurrence must remain in the series');
    assert.equal(
      clearedOccurrence.reminderMinutes,
      null,
      'single edit must clear the reminder for one occurrence only',
    );
    assert.equal(
      afterSingle.filter((event) => event.reminderMinutes === 30).length,
      2,
      'other occurrences must keep the series reminder',
    );

    const seriesEdited = await call('calendar:save-event', {
      ...afterSingle[0],
      reminderMinutes: 60,
      scope: 'series',
    });
    const afterSeries = seriesEdited.events.filter((event) =>
      event.id.includes('reminder-series.ics#'),
    );
    assert.equal(afterSeries.length, 3, 'series reminder edit must keep every occurrence');
    for (const event of afterSeries) {
      assert.equal(event.reminderMinutes, 60, 'series edit must update every occurrence reminder');
    }
    const seriesIcs = storedPlanning()['reminder-series.ics'];
    const seriesAlarms = seriesIcs.match(/BEGIN:VALARM[\s\S]*?END:VALARM/g) || [];
    assert.equal(seriesAlarms.length, 2, 'series edit must update master and override alarms');
    assert.ok(
      seriesAlarms.every((alarm) => alarm.includes('TRIGGER:-PT1H')),
      'series edit must write the new trigger to master and override alarms',
    );

    const notifySaved = await call('calendar:save-event', {
      id: 'evt-reminder-notify',
      title: 'Notify me',
      date: dayTen,
      startTime: '16:00',
      endTime: '17:00',
      allDay: false,
      calendarId: planning.id,
      location: '',
      notes: '',
      guests: [],
      reminderMinutes: 15,
    });
    assert.ok(notifySaved.events.some((event) => event.title === 'Notify me'));
    const [year, month, day] = dayTen.split('-').map(Number);
    const targetNow = new Date(year, month - 1, day, 15, 45, 0, 0).getTime();
    const backgroundSync = require(path.join(ELECTRON_DIR, 'background-sync.cjs'));
    const dueNotes = [];
    const due = await backgroundSync.checkCalendarReminders({
      now: targetNow,
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        dueNotes.push({ notifiedAccount, notifiedEvent, details });
      },
    });
    assert.equal(due.length, 1, 'only the due reminder must fire');
    assert.equal(dueNotes.length, 1, 'due reminder must call the notifier once');
    assert.equal(dueNotes[0].notifiedAccount.id, account.id);
    assert.equal(dueNotes[0].notifiedEvent.title, 'Notify me');
    assert.equal(dueNotes[0].details.title, 'Notify me');
    assert.ok(
      dueNotes[0].details.body.includes('4:00 PM — Planning'),
      'calendar reminders must follow the default 12-hour time format',
    );
    assert.equal(dueNotes[0].details.calendarName, 'Planning');
    await backgroundSync.checkCalendarReminders({
      now: targetNow,
      notifyCalendarReminder: () => dueNotes.push({ repeated: true }),
    });
    assert.equal(dueNotes.length, 1, 'a shown reminder must not repeat');
    const stale = await backgroundSync.checkCalendarReminders({
      now: targetNow + 10 * 60 * 1000,
      notifiedKeys: new Set(),
      notifyCalendarReminder: () => dueNotes.push({ stale: true }),
    });
    assert.equal(stale.length, 0, 'reminders older than the grace window must not show');
    assert.equal(dueNotes.length, 1, 'stale reminders must not call the notifier');

    // The reminder timer must work when mail polling is off and show each reminder once.
    const dueStart = new Date(Date.now() + 15 * 60 * 1000);
    const dueEnd = new Date(dueStart.getTime() + 30 * 60 * 1000);
    const dueEndTime =
      localDateKey(dueEnd) === localDateKey(dueStart) ? localClock(dueEnd) : '23:59';
    await call('settings:save', { mailCheckInterval: 0, instantMail: false });
    const liveReminders = [];
    backgroundSync.startBackgroundSync({
      notifyNewMail: () => undefined,
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        liveReminders.push({ notifiedAccount, notifiedEvent, details });
      },
      onNotificationClick: () => undefined,
      calendarReminderIntervalMs: 50,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const dueSaved = await call('calendar:save-event', {
        id: 'evt-reminder-now',
        title: 'Timer reminder',
        date: localDateKey(dueStart),
        startTime: localClock(dueStart),
        endTime: dueEndTime,
        allDay: false,
        calendarId: planning.id,
        location: '',
        notes: '',
        guests: [],
        reminderMinutes: 15,
      });
      assert.ok(dueSaved.events.some((event) => event.title === 'Timer reminder'));
      await waitFor(
        () => liveReminders.some((item) => item.notifiedEvent.title === 'Timer reminder'),
        3000,
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      backgroundSync.stopBackgroundSync();
    }
    const timerNotes = liveReminders.filter((item) => item.notifiedEvent.title === 'Timer reminder');
    assert.equal(timerNotes.length, 1, 'the reminder timer must show one notification only');
    assert.equal(timerNotes[0].notifiedAccount.id, account.id);
    assert.equal(timerNotes[0].details.title, 'Timer reminder');
    assert.ok(timerNotes[0].details.body.includes(' — Planning'));

    // Shown reminders must stay saved per account so a restart does not show them again.
    const reminderStatePath = path.join(DATA_ROOT, 'account-cache', account.id, 'reminders.json');
    assert.ok(
      fs.existsSync(reminderStatePath),
      'shown reminders must be saved in the account cache',
    );
    const savedReminderState = JSON.parse(fs.readFileSync(reminderStatePath, 'utf8'));
    assert.ok(Array.isArray(savedReminderState.keys), 'saved reminders must contain a key list');
    assert.ok(
      savedReminderState.keys.includes(dueNotes[0].details.key),
      'saved reminder state must include an earlier shown reminder',
    );
    assert.ok(
      savedReminderState.keys.includes(timerNotes[0].details.key),
      'saved reminder state must include the timer reminder',
    );
    const restartNotes = [];
    const restartDue = await backgroundSync.checkCalendarReminders({
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        restartNotes.push({ notifiedAccount, notifiedEvent, details });
      },
    });
    assert.ok(
      !restartDue.some((item) => item.event.title === 'Timer reminder'),
      'a reminder shown before a restart must not be due again',
    );
    assert.equal(
      restartNotes.some((item) => item.notifiedEvent.title === 'Timer reminder'),
      false,
      'a reminder shown before a restart must not show again',
    );
    assert.equal(
      (
        await backgroundSync.checkCalendarReminders({
          now: targetNow,
          notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
            restartNotes.push({ notifiedAccount, notifiedEvent, details });
          },
        })
      ).length,
      0,
      'reminders shown in an earlier session must stay shown after a restart check',
    );
    assert.equal(
      restartNotes.some((item) => item.notifiedEvent.title === 'Notify me'),
      false,
      'an earlier shown reminder must not return after the process state resets',
    );

    const remindersModule = require(path.join(ELECTRON_DIR, 'calendar-reminders.cjs'));
    const originalLoadReminderEntries = remindersModule.loadReminderEntries;
    const saveDueReminder = async (id, title) => {
      const saved = await call('calendar:save-event', {
        id,
        title,
        date: localDateKey(dueStart),
        startTime: localClock(dueStart),
        endTime: dueEndTime,
        allDay: false,
        calendarId: planning.id,
        location: '',
        notes: '',
        guests: [],
        reminderMinutes: 15,
      });
      assert.ok(saved.events.some((event) => event.title === title));
    };

    // Stopping background sync must cancel a reminder check that is in flight.
    await saveDueReminder('evt-reminder-stop', 'Stopped reminder');
    const stoppedNotes = [];
    backgroundSync.startBackgroundSync({
      notifyNewMail: () => undefined,
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        stoppedNotes.push({ notifiedAccount, notifiedEvent, details });
      },
      onNotificationClick: () => undefined,
      calendarReminderIntervalMs: 60000,
    });
    backgroundSync.stopBackgroundSync();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      stoppedNotes.length,
      0,
      'stopping background sync must cancel an in-flight reminder check',
    );

    // Starting must check right away and still show a reminder skipped by the stopped session.
    const startupNotes = [];
    backgroundSync.startBackgroundSync({
      notifyNewMail: () => undefined,
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        startupNotes.push({ notifiedAccount, notifiedEvent, details });
      },
      onNotificationClick: () => undefined,
      calendarReminderIntervalMs: 60000,
    });
    try {
      await waitFor(
        () => startupNotes.some((item) => item.notifiedEvent.title === 'Stopped reminder'),
        2000,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      backgroundSync.stopBackgroundSync();
    }
    assert.equal(
      startupNotes.filter((item) => item.notifiedEvent.title === 'Stopped reminder').length,
      1,
      'startup must check reminders immediately and show each reminder once',
    );

    // Slow checks must not overlap when the timer fires again.
    await saveDueReminder('evt-reminder-overlap', 'Overlap reminder');
    let activeLoads = 0;
    let maxActiveLoads = 0;
    let loadCalls = 0;
    remindersModule.loadReminderEntries = async (accounts) => {
      loadCalls += 1;
      activeLoads += 1;
      maxActiveLoads = Math.max(maxActiveLoads, activeLoads);
      try {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return await originalLoadReminderEntries(accounts);
      } finally {
        activeLoads -= 1;
      }
    };
    const overlapNotes = [];
    backgroundSync.startBackgroundSync({
      notifyNewMail: () => undefined,
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        overlapNotes.push({ notifiedAccount, notifiedEvent, details });
      },
      onNotificationClick: () => undefined,
      calendarReminderIntervalMs: 40,
    });
    try {
      await waitFor(
        () => overlapNotes.some((item) => item.notifiedEvent.title === 'Overlap reminder'),
        3000,
      );
      await new Promise((resolve) => setTimeout(resolve, 220));
    } finally {
      backgroundSync.stopBackgroundSync();
      await waitFor(() => activeLoads === 0, 1000);
      remindersModule.loadReminderEntries = originalLoadReminderEntries;
    }
    assert.equal(maxActiveLoads, 1, 'reminder timer ticks must not overlap');
    assert.ok(loadCalls >= 2, 'the timer must keep checking after startup');
    assert.equal(
      overlapNotes.filter((item) => item.notifiedEvent.title === 'Overlap reminder').length,
      1,
      'overlapping timer ticks must not show a reminder twice',
    );

    // A failed reminder check must be logged and the timer must recover on the next tick.
    await saveDueReminder('evt-reminder-recovery', 'Recovery reminder');
    let failNextLoad = true;
    const recoveryWarnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => {
      if (String(args[0]).includes('could not check calendar reminders')) {
        recoveryWarnings.push(args.map(String).join(' '));
        return;
      }
      originalWarn(...args);
    };
    remindersModule.loadReminderEntries = async (accounts) => {
      if (failNextLoad) {
        failNextLoad = false;
        throw new Error('test reminder load failure');
      }
      return originalLoadReminderEntries(accounts);
    };
    const recoveryNotes = [];
    backgroundSync.startBackgroundSync({
      notifyNewMail: () => undefined,
      notifyCalendarReminder: (notifiedAccount, notifiedEvent, details) => {
        recoveryNotes.push({ notifiedAccount, notifiedEvent, details });
      },
      onNotificationClick: () => undefined,
      calendarReminderIntervalMs: 30,
    });
    try {
      await waitFor(
        () => recoveryNotes.some((item) => item.notifiedEvent.title === 'Recovery reminder'),
        3000,
      );
    } finally {
      backgroundSync.stopBackgroundSync();
      remindersModule.loadReminderEntries = originalLoadReminderEntries;
      console.warn = originalWarn;
    }
    assert.ok(
      recoveryWarnings.some((line) => line.includes('test reminder load failure')),
      'the timer must log a failed reminder check',
    );
    assert.equal(
      recoveryNotes.filter((item) => item.notifiedEvent.title === 'Recovery reminder').length,
      1,
      'the timer must recover after a failed reminder check',
    );

    await call('settings:save', { mailCheckInterval: 60, instantMail: true });
    const disconnected = await call('account:disconnect');
    assert.equal(disconnected.disconnected, true);
    assert.ok(
      !fs.existsSync(reminderStatePath),
      'disconnecting an account must remove its saved reminder state',
    );
  } finally {
    await remindersImap.close();
    await remindersSmtp.close();
  }
  console.log('CALENDAR_REMINDERS ok');
}

function testCalendarReminderTiming() {
  const reminders = require(path.join(ELECTRON_DIR, 'calendar-reminders.cjs'));
  const event = {
    id: 'timed-reminder',
    title: 'Meet',
    date: '2027-01-05',
    startTime: '12:15',
    endTime: '12:45',
    allDay: false,
    calendarId: 'cal',
    reminderMinutes: 15,
  };
  const now = new Date(2027, 0, 5, 12, 0, 0, 0).getTime();
  assert.equal(reminders.reminderAtMs(event), now, 'timed reminder must fire at start minus minutes');
  assert.equal(reminders.reminderAtMs({ ...event, reminderMinutes: null }), null);
  assert.equal(
    reminders.reminderAtMs({ ...event, reminderMinutes: 0 }),
    new Date(2027, 0, 5, 12, 15, 0, 0).getTime(),
    'at-start reminder must fire at the event start',
  );
  const allDay = {
    ...event,
    id: 'all-day-reminder',
    date: '2027-01-06',
    startTime: '',
    endTime: '',
    allDay: true,
    reminderMinutes: 1440,
  };
  assert.equal(
    reminders.reminderAtMs(allDay),
    new Date(2027, 0, 5, 9, 0, 0, 0).getTime(),
    'all-day reminder must use 09:00 on the event day',
  );
  const account = { id: 'acc-1', email: 'reminder@example.org' };
  assert.equal(
    reminders.reminderKey(account, event),
    reminders.reminderKey(account, { ...event, title: 'Changed', reminderMinutes: 60 }),
    'a reminder key must stay the same when only the title or reminder time changes',
  );
  const entries = [
    {
      account,
      calendars: [{ url: 'cal', displayName: 'Work' }],
      events: [
        { ...event, id: 'due-exact' },
        { ...event, id: 'due-recent', startTime: '12:04', reminderMinutes: 5 },
        { ...event, id: 'future', startTime: '12:31' },
        { ...event, id: 'stale', startTime: '12:09' },
        { ...event, id: 'none', reminderMinutes: null },
      ],
    },
  ];
  const notifiedKeys = new Set();
  const first = reminders.collectDueReminders(entries, { now, notifiedKeys });
  assert.deepEqual(
    first.map((item) => item.event.id).sort(),
    ['due-exact', 'due-recent'],
    'only reminders inside the grace window must be due',
  );
  assert.equal(first.find((item) => item.event.id === 'due-exact').calendarName, 'Work');
  assert.equal(first.find((item) => item.event.id === 'due-exact').reminderAt, now);
  assert.equal(notifiedKeys.size, 2);
  assert.equal(
    reminders.collectDueReminders(entries, { now, notifiedKeys }).length,
    0,
    'a shown reminder must not repeat',
  );
  const boundary = reminders.collectDueReminders(entries, {
    now,
    notifiedKeys: new Set(),
    graceMs: 0,
  });
  assert.deepEqual(
    boundary.map((item) => item.event.id),
    ['due-exact'],
    'a zero grace window must exclude reminders from earlier minutes',
  );
  const allDayNow = new Date(2027, 0, 5, 9, 0, 0, 0).getTime();
  const allDayDue = reminders.collectDueReminders(
    [{ account, calendars: [{ url: 'cal', displayName: 'Work' }], events: [allDay] }],
    { now: allDayNow, notifiedKeys: new Set() },
  );
  assert.equal(allDayDue.length, 1, 'all-day reminder at 09:00 the day before must be due');
  assert.equal(allDayDue[0].event.id, 'all-day-reminder');
  assert.equal(allDayDue[0].reminderAt, allDayNow);
  console.log('CALENDAR_REMINDER_TIMING ok');
}

async function testStartupAndShortcut(call) {
  const startup = require(path.join(ELECTRON_DIR, 'startup.cjs'));
  const app = {
    isPackaged: true,
    calls: [],
    getPath(name) {
      return name === 'desktop' ? 'C:\\Users\\Test\\Desktop' : '';
    },
    setLoginItemSettings(settings) {
      this.calls.push(settings);
    },
  };
  const enabled = startup.applyStartWithWindows(app, true, {
    platform: 'win32',
    execPath: 'C:\\Apps\\Daymail\\Daymail.exe',
    argv: ['Daymail.exe'],
    defaultApp: false,
    isPackaged: true,
  });
  assert.equal(enabled.supported, true);
  assert.equal(enabled.applied, true);
  assert.deepEqual(enabled.settings, {
    openAtLogin: true,
    name: 'Daymail',
    path: 'C:\\Apps\\Daymail\\Daymail.exe',
  });
  assert.deepEqual(app.calls, [enabled.settings], 'startup must register the packaged app');
  const disabled = startup.applyStartWithWindows(app, false, {
    platform: 'win32',
    execPath: 'C:\\Apps\\Daymail\\Daymail.exe',
    argv: ['Daymail.exe'],
    defaultApp: false,
    isPackaged: true,
  });
  assert.equal(disabled.settings.openAtLogin, false, 'turning startup off must remove the entry');
  const dev = startup.buildLoginItemSettings({
    enabled: true,
    platform: 'win32',
    execPath: 'C:\\Electron\\electron.exe',
    argv: ['electron.exe', 'C:\\work\\electron\\main.cjs'],
    defaultApp: true,
    isPackaged: false,
  });
  assert.deepEqual(dev, {
    openAtLogin: true,
    name: 'Daymail',
    path: 'C:\\Electron\\electron.exe',
    args: ['C:\\work\\electron\\main.cjs'],
  });
  const callsBefore = app.calls.length;
  assert.deepEqual(
    startup.applyStartWithWindows(app, true, { platform: 'linux' }),
    { supported: false, applied: false },
    'startup registration must do nothing outside Windows',
  );
  assert.deepEqual(
    startup.applyStartWithWindows(app, true, { platform: 'win32', storeApp: true }),
    { supported: false, applied: false },
    'the Store package starts through its manifest, not through a login item',
  );
  assert.equal(app.calls.length, callsBefore, 'startup must not call the login item API off Windows');
  assert.equal(
    startup.getDesktopShortcutStatus({ app, platform: 'win32', storeApp: true }).supported,
    false,
    'the Store package must not offer a Desktop shortcut',
  );

  const links = new Map();
  const writes = [];
  const shell = {
    readShortcutLink(linkPath) {
      if (!links.has(linkPath)) throw new Error('Missing shortcut');
      return links.get(linkPath);
    },
    writeShortcutLink(linkPath, operation, details) {
      writes.push({ linkPath, operation, details });
      links.set(linkPath, details);
      return true;
    },
  };
  const linkPath = 'C:\\Users\\Test\\Desktop\\Daymail.lnk';
  assert.deepEqual(
    startup.getDesktopShortcutStatus({ app, shell, platform: 'win32' }),
    { supported: true, exists: false, path: linkPath },
  );
  const created = startup.createDesktopShortcut({
    app,
    shell,
    platform: 'win32',
    execPath: 'C:\\Apps\\Daymail\\Daymail.exe',
    isPackaged: true,
  });
  assert.deepEqual(created, { supported: true, created: true, exists: true, path: linkPath });
  assert.equal(writes[0].linkPath, linkPath);
  assert.equal(writes[0].operation, 'create');
  assert.equal(writes[0].details.target, 'C:\\Apps\\Daymail\\Daymail.exe');
  assert.equal(writes[0].details.cwd, 'C:\\Apps\\Daymail');
  assert.equal(writes[0].details.icon, 'C:\\Apps\\Daymail\\Daymail.exe');
  assert.equal(writes[0].details.appUserModelId, 'studio.daymail.app');
  assert.deepEqual(
    startup.getDesktopShortcutStatus({ app, shell, platform: 'win32' }),
    { supported: true, exists: true, path: linkPath },
  );
  startup.createDesktopShortcut({
    app,
    shell,
    platform: 'win32',
    execPath: 'C:\\Apps\\Daymail\\Daymail.exe',
    isPackaged: true,
  });
  assert.equal(writes[1].operation, 'replace', 'an existing shortcut must update cleanly');
  assert.deepEqual(
    startup.getDesktopShortcutStatus({ app, shell, platform: 'linux' }),
    { supported: false, exists: false, path: '' },
  );
  assert.deepEqual(
    startup.createDesktopShortcut({ app, shell, platform: 'linux' }),
    { supported: false, created: false, exists: false, path: '' },
  );
  const shortcutStatus = await call('settings:desktop-shortcut-status');
  if (process.platform === 'win32') {
    // Creating one here would change the real Desktop.
    assert.equal(shortcutStatus.supported, true);
    assert.match(shortcutStatus.path, /\\Daymail\.lnk$/);
  } else {
    assert.deepEqual(shortcutStatus, { supported: false, exists: false, path: '' });
    assert.deepEqual(await call('settings:create-desktop-shortcut'), {
      supported: false,
      created: false,
      exists: false,
      path: '',
    });
  }
  console.log('STARTUP_AND_SHORTCUT ok');
}

function testCalendarNotifications() {
  const { formatCalendarNotification, showCalendarNotification } = require(
    path.join(ELECTRON_DIR, 'calendar-notifications.cjs')
  );
  const now = new Date(2027, 0, 5, 12, 0, 0, 0).getTime();
  const account = { name: 'Planning User', email: 'planning@daymail.test' };
  const timed = {
    title: 'Team sync',
    date: '2027-01-05',
    startTime: '14:30',
    endTime: '15:30',
    allDay: false,
  };
  assert.deepEqual(
    formatCalendarNotification(account, timed, { calendarName: 'Work', now }),
    { title: 'Team sync', body: 'Today at 14:30 — Work' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { ...timed, date: '2027-01-06', startTime: '09:05' },
      { calendarName: 'Work', now },
    ),
    { title: 'Team sync', body: 'Tomorrow at 09:05 — Work' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { ...timed, date: '2027-01-08', startTime: '10:00' },
      { calendarName: '', now },
    ),
    { title: 'Team sync', body: 'Fri, Jan 8 at 10:00 — planning@daymail.test' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { title: '', date: '2027-01-05', startTime: '', allDay: true },
      { calendarName: 'Work', now },
    ),
    { title: 'Calendar reminder', body: 'All day today — Work' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { ...timed, allDay: true, startTime: '', endTime: '', date: '2027-01-08' },
      { calendarName: 'Work', now },
    ),
    { title: 'Team sync', body: 'All day on Fri, Jan 8 — Work' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { ...timed, date: '2027-01-08', startTime: '14:30' },
      { calendarName: 'Work', now, dateFormat: 'dmy-slash', timeFormat: '24h' },
    ),
    { title: 'Team sync', body: '08/01/2027 at 14:30 — Work' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { ...timed, date: '2027-01-08', startTime: '09:05' },
      { calendarName: 'Work', now, dateFormat: 'ymd-dash', timeFormat: '12h-pad' },
    ),
    { title: 'Team sync', body: '2027-01-08 at 09:05 AM — Work' },
  );
  assert.deepEqual(
    formatCalendarNotification(
      account,
      { ...timed, allDay: true, startTime: '', endTime: '', date: '2027-01-08' },
      { calendarName: 'Work', now, dateFormat: 'mdy-full', timeFormat: '12h' },
    ),
    { title: 'Team sync', body: 'All day on January 8, 2027 — Work' },
  );
  assert.equal(formatCalendarNotification(account, null, { now }), null);

  class FakeNotification {
    static supported = true;
    static instances = [];
    static isSupported() {
      return FakeNotification.supported;
    }
    constructor(options) {
      this.options = options;
      this.events = new Map();
      this.shown = false;
      FakeNotification.instances.push(this);
    }
    on(event, callback) {
      this.events.set(event, callback);
      return this;
    }
    show() {
      this.shown = true;
    }
  }
  let clicked = 0;
  const shown = showCalendarNotification(account, timed, {
    calendarName: 'Work',
    now,
    NotificationClass: FakeNotification,
    onClick: () => {
      clicked += 1;
    },
  });
  assert.equal(shown, true);
  assert.equal(FakeNotification.instances.length, 1);
  assert.equal(FakeNotification.instances[0].options.title, 'Team sync');
  assert.equal(FakeNotification.instances[0].options.body, 'Today at 14:30 — Work');
  assert.equal(FakeNotification.instances[0].shown, true);
  FakeNotification.instances[0].events.get('click')();
  assert.equal(clicked, 1, 'selecting a calendar reminder must run its click handler');
  FakeNotification.instances[0].events.get('close')();
  FakeNotification.supported = false;
  assert.equal(
    showCalendarNotification(account, timed, {
      calendarName: 'Work',
      now,
      NotificationClass: FakeNotification,
    }),
    false,
  );
  console.log('CALENDAR_NOTIFICATIONS ok');
}

async function testOutOfOffice(call) {
  const oooImap = await startImapServer({
    user: 'ooo@daymail.test',
    password: 'ooo-pass',
    storage: makeMailStorage({
      inbox: [
        {
          from: 'Existing Person <existing@example.org>',
          to: 'ooo@daymail.test',
          subject: 'Existing mail',
          date: new Date(Date.now() - 2 * 3600 * 1000),
          messageId: 'ooo-old',
          text: 'Old mail that was already in Inbox.',
        },
      ],
    }),
  });
  const oooSmtp = await startSmtpServer({ user: 'ooo@daymail.test', password: 'ooo-pass' });
  const config = (name = 'Out of Office User') =>
    accountConfig({
      name,
      email: 'ooo@daymail.test',
      password: 'ooo-pass',
      imap: oooImap,
      smtp: oooSmtp,
      caldavUrl: '',
    });
  const appendInbox = (message) =>
    oooImap.appendInbox({
      to: 'ooo@daymail.test',
      date: new Date(),
      text: `Body for ${message.subject}.`,
      ...message,
    });
  const replies = () => oooSmtp.messages;
  try {
    const account = await call('account:save', config());
    assert.equal(account.outOfOffice, undefined, 'a new account must have no out-of-office reply');
    const today = localDayKey(0);
    const activeSettings = {
      enabled: true,
      subject: 'Away from the office',
      message: 'I am away and will reply when I return.',
      startDate: today,
      endDate: localDayKey(2),
    };
    const saved = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: activeSettings,
    });
    assert.deepEqual(saved.outOfOffice, activeSettings, 'out-of-office settings must save');
    assert.deepEqual((await call('account:get')).outOfOffice, activeSettings);
    assert.deepEqual((await call('account:list'))[0].outOfOffice, activeSettings);

    const initial = await call('mail:sync');
    assert.equal(initial.newInbox.length, 0);
    assert.equal(replies().length, 0, 'existing mail must not trigger an out-of-office reply');

    appendInbox({
      from: 'Alice <alice@example.org>',
      subject: 'Question for you',
      messageId: 'ooo-alice-1',
    });
    const afterAlice = await call('mail:sync');
    assert.deepEqual(
      afterAlice.newInbox.map((message) => message.subject),
      ['Question for you'],
    );
    assert.equal(replies().length, 1, 'new Inbox mail must get one out-of-office reply');
    const aliceReply = replies()[0];
    assert.equal(aliceReply.from, 'ooo@daymail.test');
    assert.deepEqual(aliceReply.to, ['alice@example.org']);
    assert.match(aliceReply.raw, /Auto-Submitted:\s*auto-replied/i);
    assert.match(aliceReply.raw, /X-Auto-Response-Suppress:\s*All/i);
    assert.match(aliceReply.raw, /Subject:\s*Away from the office/i);
    assert.match(aliceReply.raw, /In-Reply-To:\s*<ooo-alice-1@test\.local>/i);
    assert.ok(aliceReply.raw.includes('I am away and will reply when I return.'));
    const stateFile = path.join(DATA_ROOT, 'account-cache', account.id, 'out-of-office.json');
    assert.ok(fs.existsSync(stateFile), 'out-of-office state must be saved');
    assert.ok(
      JSON.parse(fs.readFileSync(stateFile, 'utf8')).sent['alice@example.org'],
      'out-of-office state must remember the replied sender',
    );

    appendInbox({
      from: 'Alice <alice@example.org>',
      subject: 'Second question',
      messageId: 'ooo-alice-2',
    });
    const afterAliceAgain = await call('mail:sync');
    assert.equal(afterAliceAgain.newInbox.length, 1, 'second message must still arrive');
    assert.equal(replies().length, 1, 'a sender must get one reply only');

    appendInbox({
      from: 'Bob <bob@example.org>',
      subject: 'Hello from Bob',
      messageId: 'ooo-bob-1',
    });
    await call('mail:sync');
    assert.equal(replies().length, 2, 'a different sender must get a reply');
    assert.deepEqual(replies()[1].to, ['bob@example.org']);

    appendInbox({
      from: 'Carol <carol@example.org>',
      subject: 'Automatic reply',
      messageId: 'ooo-carol-1',
      headers: { 'Auto-Submitted': 'auto-replied' },
    });
    appendInbox({
      from: 'Dan <dan@example.org>',
      subject: 'Newsletter',
      messageId: 'ooo-dan-1',
      headers: { 'List-Unsubscribe': '<mailto:unsubscribe@example.org>' },
    });
    appendInbox({
      from: 'Eve <eve@example.org>',
      subject: 'Bulk mail',
      messageId: 'ooo-eve-1',
      headers: { Precedence: 'bulk' },
    });
    appendInbox({
      from: 'Out of Office <ooo@daymail.test>',
      subject: 'Mail to myself',
      messageId: 'ooo-self-1',
    });
    appendInbox({
      from: 'No Reply <no-reply@example.org>',
      subject: 'Do not reply',
      messageId: 'ooo-noreply-1',
    });
    const afterSkipped = await call('mail:sync');
    assert.equal(afterSkipped.newInbox.length, 5, 'all new messages must still arrive');
    assert.equal(
      replies().length,
      2,
      'automated, own-address, and no-reply senders must not get a reply',
    );

    const future = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: {
        ...activeSettings,
        startDate: localDayKey(1),
        endDate: localDayKey(2),
      },
    });
    assert.equal(future.outOfOffice.startDate, localDayKey(1));
    appendInbox({
      from: 'Frank <frank@example.org>',
      subject: 'Before the trip',
      messageId: 'ooo-frank-1',
    });
    await call('mail:sync');
    assert.equal(replies().length, 2, 'reply must not send before the first day');

    const past = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: {
        ...activeSettings,
        startDate: localDayKey(-2),
        endDate: localDayKey(-1),
      },
    });
    assert.equal(past.outOfOffice.endDate, localDayKey(-1));
    appendInbox({
      from: 'Grace <grace@example.org>',
      subject: 'After the trip',
      messageId: 'ooo-grace-1',
    });
    await call('mail:sync');
    assert.equal(replies().length, 2, 'reply must not send after the last day');

    const disabled = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: { ...activeSettings, enabled: false },
    });
    assert.equal(disabled.outOfOffice.enabled, false);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(stateFile, 'utf8')).sent,
      {},
      'turning off out-of-office must clear replied senders',
    );
    appendInbox({
      from: 'Heidi <heidi@example.org>',
      subject: 'While off',
      messageId: 'ooo-heidi-1',
    });
    await call('mail:sync');
    assert.equal(replies().length, 2, 'turned-off out-of-office must not reply');

    const reenabled = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: activeSettings,
    });
    assert.equal(reenabled.outOfOffice.enabled, true);
    appendInbox({
      from: 'Alice <alice@example.org>',
      subject: 'Back again',
      messageId: 'ooo-alice-3',
    });
    await call('mail:sync');
    assert.equal(replies().length, 3, 'a new out-of-office period must reply to a sender again');
    assert.deepEqual(replies()[2].to, ['alice@example.org']);

    const htmlSettings = {
      enabled: true,
      subject: 'Away with HTML',
      format: 'html',
      message: '',
      messageHtml: '<p>I am <strong>away</strong>.<br>Back <em>soon</em>.</p>',
      startDate: today,
      endDate: localDayKey(2),
    };
    const htmlSaved = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: htmlSettings,
    });
    assert.equal(htmlSaved.outOfOffice.format, 'html', 'HTML out-of-office format must save');
    assert.equal(
      htmlSaved.outOfOffice.messageHtml,
      htmlSettings.messageHtml,
      'HTML out-of-office message must save',
    );
    assert.equal(
      htmlSaved.outOfOffice.message,
      'I am away.\nBack soon.',
      'HTML out-of-office message must make a plain-text version',
    );
    appendInbox({
      from: 'Judy <judy@example.org>',
      subject: 'HTML question',
      messageId: 'ooo-judy-1',
    });
    await call('mail:sync');
    assert.equal(replies().length, 4, 'HTML out-of-office settings must send a reply');
    const judyReply = replies()[3];
    const parsedJudy = await simpleParser(judyReply.raw);
    assert.match(judyReply.raw, /Content-Type:\s*text\/plain/i);
    assert.match(judyReply.raw, /Content-Type:\s*text\/html/i);
    assert.match(parsedJudy.html || '', /<strong>away<\/strong>/);
    assert.match(parsedJudy.html || '', /<em>soon<\/em>/);
    assert.match(parsedJudy.text || '', /I am away\./);
    assert.match(parsedJudy.text || '', /Back soon\./);

    const preserved = await call('account:save', {
      ...config('Out of Office User Edited'),
      id: account.id,
    });
    assert.deepEqual(
      preserved.outOfOffice,
      htmlSaved.outOfOffice,
      'editing account details must keep HTML out-of-office settings',
    );

    // Editing an account clears its cache, so take one fresh baseline sync first.
    await call('mail:sync');
    assert.equal(replies().length, 4, 'first sync after an account edit must stay quiet');
    const backgroundSync = require(path.join(ELECTRON_DIR, 'background-sync.cjs'));
    appendInbox({
      from: 'Ivan <ivan@example.org>',
      subject: 'Background message',
      messageId: 'ooo-ivan-1',
    });
    await backgroundSync.runOnce({
      notifyNewMail: () => undefined,
      onNotificationClick: () => undefined,
    });
    assert.equal(replies().length, 5, 'background sync must send out-of-office replies');
    assert.deepEqual(replies()[4].to, ['ivan@example.org']);
    assert.match(replies()[4].raw, /Subject:\s*Away with HTML/i);
    assert.match(replies()[4].raw, /Content-Type:\s*text\/html/i);

    await assert.rejects(
      call('account:out-of-office', {
        accountId: account.id,
        outOfOffice: { ...activeSettings, message: '   ' },
      }),
      /message for the out-of-office reply/,
    );
    await assert.rejects(
      call('account:out-of-office', {
        accountId: account.id,
        outOfOffice: { ...htmlSettings, message: '', messageHtml: '<p> </p>' },
      }),
      /message for the out-of-office reply/,
      'an HTML out-of-office message without text must not save',
    );
    await assert.rejects(
      call('account:out-of-office', {
        accountId: account.id,
        outOfOffice: {
          ...activeSettings,
          startDate: today,
          endDate: localDayKey(-1),
        },
      }),
      /end date must be on or after/,
    );
    await assert.rejects(
      call('account:out-of-office', {
        accountId: account.id,
        outOfOffice: { ...activeSettings, startDate: '2027-02-30' },
      }),
      /valid out-of-office start date/,
    );
    assert.deepEqual(
      (await call('account:get')).outOfOffice,
      htmlSaved.outOfOffice,
      'invalid saves must keep the old out-of-office settings',
    );

    const cleared = await call('account:out-of-office', {
      accountId: account.id,
      outOfOffice: { enabled: false, subject: '', message: '', startDate: '', endDate: '' },
    });
    assert.equal(cleared.outOfOffice, undefined, 'empty disabled settings must be removed');
    assert.equal((await call('account:get')).outOfOffice, undefined);
    const disconnected = await call('account:disconnect');
    assert.equal(disconnected.disconnected, true);
    assert.ok(!fs.existsSync(path.join(DATA_ROOT, 'account-cache', account.id)));
  } finally {
    await oooImap.close();
    await oooSmtp.close();
  }
  console.log('OUT_OF_OFFICE ok');
}

function testOutOfOfficeHelpers() {
  const ooo = require(path.join(ELECTRON_DIR, 'out-of-office.cjs'));
  const at = (day, hour = 12) => new Date(2027, 0, day, hour, 0, 0, 0).getTime();
  const settings = {
    enabled: true,
    subject: 'Out of office',
    message: 'I am away.',
    startDate: '2027-01-05',
    endDate: '2027-01-06',
  };
  assert.equal(ooo.isOutOfOfficeActive(settings, at(4, 23)), false, 'reply must start on the first day');
  assert.equal(ooo.isOutOfOfficeActive(settings, at(5, 0)), true, 'first day must be active');
  assert.equal(ooo.isOutOfOfficeActive(settings, at(6, 23)), true, 'last day must be active');
  assert.equal(ooo.isOutOfOfficeActive(settings, at(7, 0)), false, 'reply must end after the last day');
  assert.equal(ooo.isOutOfOfficeActive({ ...settings, enabled: false }, at(5)), false);
  assert.equal(ooo.isOutOfOfficeActive({ ...settings, message: '   ' }, at(5)), false);
  assert.equal(
    ooo.isOutOfOfficeActive(
      { ...settings, format: 'html', message: '', messageHtml: '<p>I am away.</p>' },
      at(5),
    ),
    true,
    'HTML out-of-office replies must be active',
  );
  assert.equal(
    ooo.isOutOfOfficeActive({ ...settings, startDate: '', endDate: '' }, at(5)),
    true,
    'empty dates must stay active while enabled',
  );
  const account = { email: 'ooo@daymail.test' };
  assert.equal(
    ooo.shouldAutoReply({ account, record: { from: { email: 'Alice@Example.org' } }, state: { sent: {} } })
      .sender,
    'alice@example.org',
    'sender addresses must be compared in lower case',
  );
  assert.equal(
    ooo.shouldAutoReply({ account, record: { from: { email: 'ooo@daymail.test' } }, state: { sent: {} } })
      .reason,
    'own-address',
  );
  assert.equal(
    ooo.shouldAutoReply({
      account,
      record: { from: { email: 'bob@example.org' }, _automated: true },
      state: { sent: {} },
    }).reason,
    'automated',
  );
  assert.equal(
    ooo.shouldAutoReply({ account, record: { from: { email: 'no-reply@example.org' } }, state: { sent: {} } })
      .reason,
    'no-reply',
  );
  assert.equal(
    ooo.shouldAutoReply({
      account,
      record: { from: { email: 'carol@example.org' } },
      state: { sent: { 'carol@example.org': '2027-01-05T12:00:00.000Z' } },
    }).reason,
    'already-replied',
  );
  console.log('OUT_OF_OFFICE_HELPERS ok');
}

async function testQuitTimeout(call, store) {
  const sockets = new Set();
  const hanging = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    // Accept the connection and never send an IMAP greeting.
  });
  await new Promise((resolve) => hanging.listen(0, '127.0.0.1', resolve));
  const port = hanging.address().port;
  const account = store.addAccount({
    name: 'Slow Server',
    email: 'slow@daymail.test',
    password: 'slow-pass',
    imap: { host: '127.0.0.1', port, secure: false },
    smtp: { host: '127.0.0.1', port, secure: false },
    caldav: { url: '' },
    allowSelfSigned: true,
  });
  try {
    await call('settings:save', { emptyTrashOnExit: true });
    const quitActions = require(path.join(ELECTRON_DIR, 'quit-actions.cjs'));
    const started = Date.now();
    const results = await quitActions.runQuitCleanup({ timeoutMs: 200 });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2000, `quit cleanup must stop at the time limit (took ${elapsed} ms)`);
    assert.deepEqual(results, [], 'a slow server must not block quit cleanup');
  } finally {
    store.removeAccount(account.id);
    await call('settings:save', {
      closeToTray: true,
      emptyTrashOnExit: false,
      emptySpamOnExit: false,
    });
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => hanging.close(resolve));
  }
  console.log('QUIT_TIMEOUT ok');
}

function testMailNotifications() {
  const { formatMailNotification, showMailNotification } = require(
    path.join(ELECTRON_DIR, 'mail-notifications.cjs')
  );
  const account = { name: 'Demo User', email: 'demo@daymail.test' };
  const one = formatMailNotification(account, [
    { from: { name: 'Maya', email: 'maya@example.org' }, subject: 'Quarterly plan' },
  ]);
  assert.deepEqual(one, {
    title: 'New mail from Maya',
    body: 'Quarterly plan — demo@daymail.test',
  });
  const unnamed = formatMailNotification(account, [
    { from: { name: '', email: 'no-reply@example.org' }, subject: '' },
  ]);
  assert.deepEqual(unnamed, {
    title: 'New mail from no-reply@example.org',
    body: '(no subject) — demo@daymail.test',
  });
  const many = formatMailNotification(account, [
    { from: { name: 'A' }, subject: 'First' },
    { from: { name: 'B' }, subject: 'Second' },
    { from: { name: 'C' }, subject: 'Third' },
  ]);
  assert.deepEqual(many, {
    title: '3 new messages',
    body: 'demo@daymail.test: First; Second; +1 more',
  });
  assert.equal(formatMailNotification(account, []), null);

  class FakeNotification {
    static supported = true;
    static instances = [];
    static isSupported() {
      return FakeNotification.supported;
    }
    constructor(options) {
      this.options = options;
      this.events = new Map();
      this.shown = false;
      FakeNotification.instances.push(this);
    }
    on(event, callback) {
      this.events.set(event, callback);
      return this;
    }
    show() {
      this.shown = true;
    }
  }
  let clicked = 0;
  const shown = showMailNotification(
    account,
    [{ from: { name: 'Maya' }, subject: 'Plan' }],
    {
      NotificationClass: FakeNotification,
      onClick: () => {
        clicked += 1;
      },
    },
  );
  assert.equal(shown, true);
  assert.equal(FakeNotification.instances.length, 1);
  assert.equal(FakeNotification.instances[0].options.title, 'New mail from Maya');
  assert.equal(FakeNotification.instances[0].shown, true);
  FakeNotification.instances[0].events.get('click')();
  assert.equal(clicked, 1, 'selecting the notification must run its click handler');
  FakeNotification.instances[0].events.get('close')();
  FakeNotification.supported = false;
  assert.equal(
    showMailNotification(account, [{ subject: 'Plan' }], { NotificationClass: FakeNotification }),
    false,
  );
  console.log('MAIL_NOTIFICATIONS ok');
}

async function testMailtoSupport(call) {
  const {
    parseMailtoUrl,
    extractMailtoArg,
    windowsMailRegistrationEntries,
    windowsDefaultAppsUrl,
  } = require(path.join(ELECTRON_DIR, 'mailto.cjs'));

  const basic = parseMailtoUrl(
    'mailto:maya@example.com?subject=Hello%20Daymail&body=Line%201%0ALine%202&cc=sam@example.com,lee@example.com&bcc=hidden@example.com',
  );
  assert.deepEqual(basic, {
    to: 'maya@example.com',
    cc: 'sam@example.com, lee@example.com',
    bcc: 'hidden@example.com',
    subject: 'Hello Daymail',
    body: 'Line 1\nLine 2',
  });

  const multi = parseMailtoUrl(
    'MAILTO:one@example.com,two@example.com?to=three@example.com&subject=Hi+there&body=1%2B1%3D2',
  );
  assert.equal(multi.to, 'one@example.com, two@example.com, three@example.com');
  assert.equal(multi.subject, 'Hi+there', 'plus must stay literal in mailto values');
  assert.equal(multi.body, '1+1=2');

  const encoded = parseMailtoUrl(
    'mailto:a@example.com?subject=Q%26A&body=Hello%0D%0AWorld%3Ffoo%3Dbar%26x%3D1',
  );
  assert.equal(encoded.subject, 'Q&A');
  assert.equal(encoded.body, 'Hello\nWorld?foo=bar&x=1');
  assert.equal(parseMailtoUrl('https://example.com'), null);
  assert.equal(parseMailtoUrl('not a url'), null);

  assert.equal(extractMailtoArg(['Daymail.exe', '--flag', 'mailto:a@example.com']), 'mailto:a@example.com');
  assert.equal(extractMailtoArg(['Daymail.exe', 'MAILTO:b@example.com']), 'MAILTO:b@example.com');
  assert.equal(extractMailtoArg(['Daymail.exe', '--flag']), '');

  const entries = windowsMailRegistrationEntries('C:\\Program Files\\Daymail\\Daymail.exe');
  const command = entries.find((entry) =>
    entry.key.endsWith('Daymail.mailto\\shell\\open\\command'),
  );
  assert.equal(command.data, '"C:\\Program Files\\Daymail\\Daymail.exe" "%1"');
  const association = entries.find((entry) => entry.key.endsWith('URLAssociations'));
  assert.equal(association.name, 'mailto');
  assert.equal(association.data, 'Daymail.mailto');
  assert.ok(
    entries.some((entry) => entry.key === 'HKCU\\Software\\RegisteredApplications' && entry.name === 'Daymail'),
    'Daymail must register its mail client capabilities',
  );
  assert.equal(windowsDefaultAppsUrl({ release: '10.0.19045' }), 'ms-settings:defaultapps');
  assert.equal(
    windowsDefaultAppsUrl({ release: '10.0.26100' }),
    'ms-settings:defaultapps?registeredAppUser=Daymail',
  );
  assert.equal(
    windowsDefaultAppsUrl({
      release: '10.0.26100',
      storeApp: true,
      execPath:
        'C:\\Program Files\\WindowsApps\\daygle.Daymail_1.0.0.0_x64__a1b2c3d4e5f6g\\app\\Daymail.exe',
    }),
    'ms-settings:defaultapps?registeredAUMID=daygle.Daymail_a1b2c3d4e5f6g!Daymail',
  );
  assert.equal(
    windowsDefaultAppsUrl({ release: '10.0.26100', storeApp: true, execPath: 'C:\\x\\Daymail.exe' }),
    'ms-settings:defaultapps',
  );

  if (process.platform !== 'win32') {
    assert.deepEqual(await call('mailto:set-default'), { settingsOpened: false });
    assert.equal(await call('mailto:is-default'), false);
  }
  assert.equal(await call('app:version'), app.getVersion());
  console.log('MAILTO_SUPPORT ok');
}

function testTrayStatus() {
  const trayStatus = require(path.join(ELECTRON_DIR, 'tray-status.cjs'));
  assert.equal(trayStatus.normalizeUnreadCount(-3), 0);
  assert.equal(trayStatus.normalizeUnreadCount('4'), 4);
  assert.equal(trayStatus.normalizeUnreadCount('bad'), 0);
  assert.equal(trayStatus.totalUnreadCount([2, 0, 3, '4', -1, Number.NaN]), 9);
  assert.equal(trayStatus.unreadDescription(0), 'No unread messages');
  assert.equal(trayStatus.unreadDescription(1), '1 unread message');
  assert.equal(trayStatus.unreadDescription(3), '3 unread messages');
  assert.equal(trayStatus.trayTooltip(0), 'Daymail — mail and calendar');
  assert.equal(trayStatus.trayTooltip(1), 'Daymail — 1 unread message');
  assert.equal(trayStatus.trayTooltip(12), 'Daymail — 12 unread messages');
  assert.equal(trayStatus.windowTitle(0), 'Daymail');
  assert.equal(trayStatus.windowTitle(2), 'Daymail (2 unread)');
  assert.equal(trayStatus.overlayAssetName(0), null);
  assert.equal(trayStatus.overlayAssetName(1), 'overlay-1');
  assert.equal(trayStatus.overlayAssetName(9), 'overlay-9');
  assert.equal(trayStatus.overlayAssetName(10), 'overlay-9plus');
  assert.equal(trayStatus.overlayAssetName(250), 'overlay-9plus');
  assert.equal(trayStatus.overlayDescription(0), '');
  assert.equal(trayStatus.overlayDescription(3), '3 unread messages');
  assert.equal(trayStatus.dockBadge(0), '');
  assert.equal(trayStatus.dockBadge(5), '5');
  assert.equal(trayStatus.dockBadge(120), '99+');

  const clicked = [];
  const menu = trayStatus.buildTrayMenuTemplate(2, {
    onOpen: () => clicked.push('open'),
    onCheck: () => clicked.push('check'),
    onQuit: () => clicked.push('quit'),
  });
  assert.equal(menu[0].label, '2 unread messages');
  assert.equal(menu[0].enabled, false);
  assert.equal(menu[1].type, 'separator');
  assert.equal(menu[2].label, 'Open Daymail');
  assert.equal(menu[3].label, 'Check for New Mail');
  assert.equal(menu[4].type, 'separator');
  assert.equal(menu[5].label, 'Quit Daymail');
  menu[2].click();
  menu[3].click();
  menu[5].click();
  assert.deepEqual(clicked, ['open', 'check', 'quit']);
  assert.equal(trayStatus.buildTrayMenuTemplate(0)[0].label, 'No unread messages');
  assert.equal(trayStatus.buildTrayMenuTemplate(1)[0].label, '1 unread message');

  const calls = { icon: [], flash: [], image: [], tooltip: [], menu: [], title: [], overlay: [], badge: [] };
  const tray = {
    setImage: (image) => calls.image.push(image),
    setToolTip: (text) => calls.tooltip.push(text),
    setContextMenu: (value) => calls.menu.push(value),
  };
  const win = {
    setTitle: (title) => calls.title.push(title),
    setIcon: (icon) => calls.icon.push(icon),
    flashFrame: (on) => calls.flash.push(on),
    setOverlayIcon: (image, description) => calls.overlay.push([image, description]),
  };
  const dock = { setBadge: (value) => calls.badge.push(value) };
  const images = { normal: 'normal-image', unread: 'unread-image', newMail: 'new-mail-image' };
  const windowIcons = { normal: 'normal-icon', newMail: 'new-mail-icon' };
  const overlayImages = {
    'overlay-3': 'overlay-3-image',
    'overlay-9plus': 'overlay-9plus-image',
  };
  const count = trayStatus.applyTrayStatus({
    count: 3,
    tray,
    win,
    dock,
    platform: 'win32',
    images,
    windowIcons,
    overlayImages,
    contextMenu: 'menu-3',
  });
  assert.equal(count, 3);
  assert.equal(calls.image.at(-1), 'unread-image');
  assert.equal(calls.icon.at(-1), 'normal-icon');
  assert.equal(calls.flash.at(-1), false);
  assert.equal(calls.tooltip.at(-1), 'Daymail — 3 unread messages');
  assert.equal(calls.menu.at(-1), 'menu-3');
  assert.equal(calls.title.at(-1), 'Daymail (3 unread)');
  assert.deepEqual(calls.overlay.at(-1), ['overlay-3-image', '3 unread messages']);
  assert.equal(calls.badge.length, 0, 'Dock badge must be macOS only');

  trayStatus.applyTrayStatus({
    count: 15,
    newMail: true,
    tray,
    win,
    dock,
    platform: 'win32',
    images,
    windowIcons,
    overlayImages,
    contextMenu: 'menu-15',
  });
  assert.equal(calls.image.at(-1), 'new-mail-image');
  assert.equal(calls.icon.at(-1), 'new-mail-icon');
  assert.equal(calls.flash.at(-1), true);
  assert.equal(calls.tooltip.at(-1), 'Daymail — 15 unread messages');
  assert.equal(calls.title.at(-1), 'Daymail (15 unread)');
  assert.deepEqual(calls.overlay.at(-1), ['overlay-9plus-image', '15 unread messages']);

  trayStatus.applyTrayStatus({
    count: 0,
    newMail: true,
    tray,
    win,
    dock,
    platform: 'win32',
    images,
    windowIcons,
    overlayImages,
    contextMenu: 'menu-0',
  });
  assert.equal(calls.image.at(-1), 'normal-image');
  assert.equal(calls.icon.at(-1), 'normal-icon');
  assert.equal(calls.flash.at(-1), false);
  assert.equal(calls.tooltip.at(-1), 'Daymail — mail and calendar');
  assert.equal(calls.title.at(-1), 'Daymail');
  assert.deepEqual(calls.overlay.at(-1), [null, '']);

  trayStatus.applyTrayStatus({
    count: 5,
    tray: null,
    win: null,
    dock,
    platform: 'darwin',
    images,
    overlayImages,
  });
  assert.equal(calls.badge.at(-1), '5');
  trayStatus.applyTrayStatus({ count: 0, dock, platform: 'darwin' });
  assert.equal(calls.badge.at(-1), '');

  const linuxOverlays = [];
  trayStatus.applyTrayStatus({
    count: 2,
    win: {
      setTitle: () => undefined,
      setOverlayIcon: (image, description) => linuxOverlays.push([image, description]),
    },
    platform: 'linux',
    images,
    overlayImages: { 'overlay-2': 'overlay-2-image' },
  });
  assert.equal(linuxOverlays.length, 0, 'taskbar overlay badges must be Windows only');

  const buildDir = path.join(__dirname, '..', 'build');
  for (const name of ['tray-unread', 'tray-newmail']) {
    const image = nativeImage.createFromPath(path.join(buildDir, `${name}.png`));
    assert.deepEqual(image.getSize(), { width: 64, height: 64 }, `${name} must be present`);
  }
  for (const name of ['icon', 'icon-newmail', 'tray-unread', 'tray-newmail']) {
    const file = path.join(buildDir, `${name}.ico`);
    assert.equal(fs.readFileSync(file).readUInt16LE(2), 1, `${name}.ico must be an icon file`);
    if (process.platform === 'win32') {
      assert.equal(nativeImage.createFromPath(file).isEmpty(), false, `${name}.ico must load`);
    }
  }
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9plus']) {
    const image = nativeImage.createFromPath(path.join(buildDir, `overlay-${key}.png`));
    assert.equal(image.isEmpty(), false, `overlay icon ${key} must be present`);
    assert.deepEqual(image.getSize(), { width: 32, height: 32 });
  }
  console.log('TRAY_STATUS ok');
}

function deleteEvent(payload) {
  return require(path.join(ELECTRON_DIR, 'caldav-service.cjs')).deleteEvent(payload);
}

function sendMail(payload) {
  return require(path.join(ELECTRON_DIR, 'mail-service.cjs')).sendMail(payload);
}

/** Messages that wait before they are sent: undo, failures, quitting, and a crash. */
async function testOutbox() {
  const { createOutbox } = require(path.join(ELECTRON_DIR, 'outbox.cjs'));
  const directory = path.join(DATA_ROOT, 'outbox-test');
  const files = () => (fs.existsSync(directory) ? fs.readdirSync(directory) : []);
  const sent = [];
  const drafts = [];
  let events = [];
  let seconds = 30;
  let failure = null;
  const create = () =>
    createOutbox({
      directory: () => directory,
      sendMail: async (payload) => {
        if (failure) throw new Error(failure);
        sent.push(payload);
        return { sentEmail: null, folders: [], warning: null };
      },
      saveDraft: async (payload) => {
        if (failure) throw new Error(failure);
        drafts.push(payload);
      },
      hasAccount: (id) => id === 'account-1',
      delaySeconds: () => seconds,
      notify: (event) => events.push(event),
    });
  const statuses = () => events.map((event) => event.status);
  const message = (subject, accountId = 'account-1') => ({
    accountId,
    label: 'Sam',
    message: { to: [{ name: '', email: 'sam@example.org' }], subject, html: '<p>Hi</p>' },
    compose: { subject, body: '<p>Hi</p>', attachments: [{ id: 'att-0', dataUrl: 'data:,x' }] },
  });

  // Undo gives the whole message back. It is never sent.
  let outbox = create();
  const first = await outbox.add(message('Undo'));
  assert.deepEqual(statuses(), ['waiting']);
  assert.equal(files().length, 1, 'a waiting message must be saved on disk');
  assert.ok(outbox.isBusy());
  assert.deepEqual(outbox.undo(first.id).compose, message('Undo').compose);
  assert.equal(outbox.undo(first.id), null, 'a message can only be taken back once');
  assert.equal(files().length, 1, 'the copy must stay until the editor has the message');
  await outbox.release(first.id);
  assert.deepEqual(files(), []);
  await outbox.flush();
  assert.equal(sent.length, 0, 'a message that was taken back must not be sent');

  // Quitting sends the messages that still wait, with their files.
  events = [];
  const second = await outbox.add(message('Quit'));
  await outbox.flush();
  assert.deepEqual(statuses(), ['waiting', 'sending', 'sent']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].accountId, 'account-1');
  assert.equal(sent[0].attachments.length, 1);
  assert.equal(outbox.undo(second.id), null, 'a sent message cannot be taken back');
  assert.deepEqual(files(), []);
  assert.ok(!outbox.isBusy());

  // When the delay is off, the message is sent at once.
  events = [];
  seconds = 0;
  await outbox.add(message('At once'));
  await outbox.flush();
  assert.deepEqual(statuses(), ['sending', 'sent']);

  // A message that could not be sent comes back with its text.
  events = [];
  failure = 'The server is not available.';
  const failed = await outbox.add(message('Refused'));
  await outbox.flush();
  assert.deepEqual(statuses(), ['sending', 'failed']);
  assert.equal(events[1].error, failure);
  assert.equal(events[1].compose.subject, 'Refused');
  assert.equal(files().length, 1);
  assert.deepEqual(await outbox.restore(), [], 'a message of this run must stay with the editor');

  // After a crash, the message goes to Drafts as soon as the server answers.
  outbox = create();
  assert.deepEqual(await outbox.restore(), [
    { label: 'Sam', accountId: 'account-1', saved: false },
  ]);
  assert.equal(files().length, 1, 'the message must be kept when the draft cannot be saved');
  failure = null;
  assert.deepEqual(await outbox.restore(), [{ label: 'Sam', accountId: 'account-1', saved: true }]);
  assert.equal(drafts[0].subject, 'Refused');
  assert.equal(drafts[0].attachments.length, 1);
  assert.deepEqual(files(), []);
  assert.equal(outbox.undo(failed.id), null);

  // A message of an account that was removed is deleted with it.
  seconds = 30;
  await outbox.add(message('Removed', 'account-2'));
  assert.deepEqual(await create().restore(), []);
  assert.deepEqual(files(), []);
}

/** Deleted events wait before the server deletes them, so that Undo can keep them. */
async function testEventDeletes() {
  const { createEventDeletes } = require(path.join(ELECTRON_DIR, 'event-deletes.cjs'));
  const deleted = [];
  const events = [];
  const create = (delayMs) =>
    createEventDeletes({
      deleteEvent: async (payload) => {
        if (payload.id === 'refused') throw new Error('The server refused.');
        deleted.push(payload);
        return { events: [], calendarIds: [] };
      },
      delayMs,
      notify: (event) => events.push(event),
    });
  const waiting = create(60000);
  const first = waiting.add({ id: 'first', scope: 'series', accountId: 'account-1' });
  assert.ok(waiting.isBusy());
  assert.equal(waiting.undo(first.id), true);
  assert.equal(waiting.undo(first.id), false, 'an event can only be kept once');
  await waiting.flush();
  assert.deepEqual(deleted, [], 'an event that was kept must not be deleted');

  waiting.add({ id: 'second', accountId: 'account-1' });
  waiting.add({ id: 'refused', accountId: 'account-1' });
  const last = waiting.add({ id: 'third', scope: 'series', accountId: 'account-1' });
  await waiting.flush();
  assert.deepEqual(deleted, [
    { id: 'second', scope: 'single', accountId: 'account-1' },
    { id: 'third', scope: 'series', accountId: 'account-1' },
  ]);
  assert.deepEqual(
    events.map((event) => event.status),
    ['deleted', 'failed', 'deleted'],
  );
  assert.equal(waiting.undo(last.id), false);
  assert.ok(!waiting.isBusy());

  const soon = create(10);
  soon.add({ id: 'timed', accountId: 'account-1' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(deleted.at(-1).id, 'timed', 'the event must be deleted after the wait');
  assert.throws(() => soon.add({ id: 'no-account' }), /could not find/);
}

async function run() {
  const servers = await startServers();
  try {
    const call = captureIpcHandlers();
    const store = require(path.join(ELECTRON_DIR, 'account-store.cjs'));
    await testMailtoSupport(call);
    await testOutbox();
    await testEventDeletes();
    testMailNotifications();
    testTrayStatus();
    testCalendarReminderTiming();
    testCalendarNotifications();
    testOutOfOfficeHelpers();
    await testEmailDownloadName();
    await testStartupAndShortcut(call);
    await testMigration(call, servers, store);
    await testAccountSwitchSyncDisconnect(call, servers, store);
    await testTokenRefresh(call, servers, store);
    await testSeriesShiftTimeZones(call, servers);
    await testSeriesEditMoveAllDay(call, servers);
    await testCalendarReminders(call, servers);
    await testSettingsAndEmptyTrash(call, servers, store);
    await testMoveEmailsToFolderUndo(call);
    await testFolderManagement(call);
    await testMoveBetweenAccountsUndo(call, store);
    await testBackgroundSyncAndRestart(call, servers, store);
    await testInstantMailStatus(call);
    await testFolderRoles(call);
    await testSyncFolderSelection(call);
    await testMailDownloadRange(call);
    await testFolderServerTotals(call);
    await testAccountSettingsManagement(call);
    await testAccountSignatures(call);
    await testFavoriteFolders(call);
    await testEmailRules(call);
    await testOutOfOffice(call);
    await testPerServerCredentials(call, servers, store);
    await testAddressBookContacts(call, servers, store);
    await testOAuthAddressBook(call, servers, store);
    await testQuitTimeout(call, store);
  } finally {
    await servers.closeAll();
  }
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    await run();
    console.log('ALL REGRESSION CHECKS PASSED');
  } catch (error) {
    code = 1;
    console.error('FAIL', (error && error.stack) || error);
  } finally {
    try {
      fs.rmSync(DATA_ROOT, { recursive: true, force: true });
    } catch {
      // The temp folder can stay if it is still locked on Windows.
    }
    app.exit(code);
  }
});
