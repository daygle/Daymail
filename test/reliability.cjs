'use strict';

/**
 * Checks for failures that lose data, leak data, or stop the app. Each check has
 * its own accounts on local test servers.
 *
 * Run: npm run test:reliability
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, session } = require('electron');
const { simpleParser } = require('mailparser');

const {
  makeMailStorage,
  startImapServer,
  startSmtpServer,
} = require('./helpers/local-mail-servers.cjs');
const { startCaldavServer } = require('./helpers/local-caldav-server.cjs');
const { captureIpcHandlers } = require('./helpers/capture-ipc-handlers.cjs');

const ROOT = path.join(__dirname, '..');
const ELECTRON_DIR = path.join(ROOT, 'electron');
const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'daymail-reliability-'));
app.setPath('userData', DATA_ROOT);

const PASSWORD = 'test-pass';
let call;
let store;

function inboxMessage(subject, messageId, extra = {}) {
  return {
    from: 'Sender <sender@example.org>',
    to: 'user@daymail.test',
    subject,
    date: new Date(Date.now() - 3600 * 1000),
    messageId,
    text: `Message body for ${subject}.`,
    ...extra,
  };
}

/** Connect an account to new local servers, run the check, and remove everything. */
async function withAccount(name, { inbox = [], folders = [], dav = null, plugins, smtpSize }, check) {
  const email = `${name}@daymail.test`;
  const storage = makeMailStorage({ inbox });
  for (const folder of folders) storage[''].folders[folder] = { messages: [] };
  const imap = await startImapServer({ user: email, password: PASSWORD, storage, plugins });
  const smtp = await startSmtpServer({ user: email, password: PASSWORD, size: smtpSize });
  let caldav = null;
  try {
    if (dav) {
      caldav = await startCaldavServer({ users: { [email]: PASSWORD } });
      dav(caldav, email);
    }
    const config = {
      name,
      email,
      password: PASSWORD,
      imap: { host: '127.0.0.1', port: imap.port, secure: false },
      smtp: { host: '127.0.0.1', port: smtp.port, secure: false },
      caldav: { url: caldav ? caldav.url : '' },
      carddav: { url: caldav ? caldav.url : '' },
      allowSelfSigned: true,
    };
    const account = await call('account:save', config);
    await check({ account, config, email, imap, smtp, caldav });
  } finally {
    for (const saved of store.listAccounts()) store.removeAccount(saved.id);
    await imap.close();
    await smtp.close();
    if (caldav) await caldav.close();
  }
}

function findEmail(mail, subject) {
  const email = mail.emails.find((item) => item.subject === subject);
  assert.ok(email, `the message "${subject}" must be in the list`);
  return email;
}

function ics(lines) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daymail Reliability//EN',
    'BEGIN:VEVENT',
    'DTSTAMP:20270101T000000Z',
    ...lines,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

function dayStamp(daysFromNow) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

const checks = {
  async 'a refused move keeps the message in its folder'() {
    await withAccount(
      'refused-move',
      { inbox: [inboxMessage('Stay here', 'stay-1')], folders: ['Work'] },
      async ({ imap }) => {
        const email = findEmail(await call('mail:sync'), 'Stay here');
        imap.refuse('MOVE', 'UID MOVE', 'COPY', 'UID COPY');
        await assert.rejects(call('mail:move', { ids: [email.id], target: 'archive' }));
        assert.equal(imap.messageCount('INBOX'), 1);
        assert.equal(findEmail(await call('mail:cached'), 'Stay here').folder, 'inbox');
      },
    );
  },

  async 'a refused delete keeps the message in the list'() {
    await withAccount(
      'refused-delete',
      { inbox: [inboxMessage('Keep me', 'keep-1')] },
      async ({ imap }) => {
        const email = findEmail(await call('mail:sync'), 'Keep me');
        imap.refuse('STORE', 'UID STORE');
        await assert.rejects(call('mail:delete', { ids: [email.id], permanent: true }));
        findEmail(await call('mail:cached'), 'Keep me');
      },
    );
  },

  async 'a large attachment is sent whole, up to the limit in the settings'() {
    const mail = require(path.join(ELECTRON_DIR, 'mail-service.cjs'));
    const megabyte = 1024 * 1024;
    await withAccount('attachments', { smtpSize: 24 * megabyte }, async ({ imap, smtp }) => {
      const bytes = crypto.randomBytes(12 * megabyte);
      const file = (content) => ({
        id: 'att-0',
        name: 'photos.zip',
        size: content.length,
        mime: 'application/zip',
        dataUrl: `data:application/zip;base64,${content.toString('base64')}`,
      });
      const message = (subject, attachments, draftId) => ({
        draftId,
        to: [{ name: '', email: 'sam@example.org' }],
        subject,
        html: '<p>Files</p>',
        attachments,
      });
      const received = async (index) =>
        (await simpleParser(smtp.messages[index].raw)).attachments[0].content;

      const { warning } = await mail.sendMail(message('Large', [file(bytes)]));
      assert.ok(!warning, warning);
      assert.ok(bytes.equals(await received(0)), 'the file must arrive unchanged');
      assert.equal(imap.messageCount('Sent'), 1);

      // A reopened draft has no file data in the window. It is read from the server.
      const { email: draft } = await call('mail:save-draft', message('Draft', [file(bytes)]));
      await mail.sendMail(message('Draft', draft.attachments, draft.id));
      assert.ok(bytes.equals(await received(1)), 'the file of a draft must arrive unchanged');

      await call('settings:save', { maxAttachmentMb: 10 });
      await assert.rejects(mail.sendMail(message('Over', [file(bytes)])), /larger than 10 MB/);
      await call('settings:save', { maxAttachmentMb: 20 });
      await assert.rejects(
        mail.sendMail(message('Refused', [file(crypto.randomBytes(19 * megabyte))])),
        /mail server did not accept .* about 17 MB/,
      );
      assert.equal(smtp.messages.length, 2);
    });
  },

  async 'a refused star change is reported'() {
    await withAccount(
      'refused-flag',
      { inbox: [inboxMessage('Star me', 'star-1')] },
      async ({ imap }) => {
        const email = findEmail(await call('mail:sync'), 'Star me');
        imap.refuse('STORE', 'UID STORE');
        await assert.rejects(call('mail:set-flags', { ids: [email.id], starred: true }));
      },
    );
  },

  async 'two messages with one Message-ID both stay in the list'() {
    await withAccount(
      'same-id',
      { inbox: [inboxMessage('Copy one', 'same'), inboxMessage('Copy two', 'same')] },
      async () => {
        const mail = await call('mail:sync');
        findEmail(mail, 'Copy one');
        findEmail(mail, 'Copy two');
        assert.equal((await call('mail:sync')).emails.length, 2);
      },
    );
  },

  async 'a downloaded message keeps every byte'() {
    await withAccount(
      'raw-bytes',
      { inbox: [inboxMessage('Bytes', 'bytes-1')] },
      async () => {
        const email = findEmail(await call('mail:sync'), 'Bytes');
        const { bytes } = await call('mail:get-source', { emailId: email.id, format: 'bytes' });
        assert.ok(bytes instanceof Uint8Array, 'the download must hold bytes, not decoded text');
        assert.match(Buffer.from(bytes).toString('latin1'), /\r\nSubject: Bytes\r\n/);
      },
    );
  },

  async 'a late sync does not bring back the cache of a removed account'() {
    await withAccount(
      'removed',
      { inbox: [inboxMessage('Private', 'private-1')] },
      async ({ account }) => {
        await call('mail:sync');
        store.removeAccount(account.id);
        await store.writeCacheAsync(account.id, 'mail', { emails: {} });
        const cacheDir = path.join(DATA_ROOT, 'account-cache', account.id);
        assert.ok(!fs.existsSync(cacheDir), 'the removed account must leave no cache on this PC');
      },
    );
  },

  async 'an unreadable accounts file is never treated as empty'() {
    const file = path.join(DATA_ROOT, 'accounts.json');
    for (const name of [file, `${file}.bak`]) fs.rmSync(name, { force: true });
    const storePath = require.resolve(path.join(ELECTRON_DIR, 'account-store.cjs'));
    const loaded = require.cache[storePath];
    delete require.cache[storePath];
    try {
      const fresh = require(storePath);
      // Reading a folder fails, the same as a file that another program locks.
      fs.mkdirSync(file);
      assert.throws(() => fresh.listAccounts(), /could not read the saved accounts/);
      fs.rmdirSync(file);
      fs.writeFileSync(file, '{"accounts":[{"id":"half');
      assert.deepEqual(fresh.listAccounts(), []);
      assert.match(fs.readFileSync(`${file}.damaged`, 'utf8'), /half$/, 'the damaged file must be kept');
    } finally {
      require.cache[storePath] = loaded;
      for (const name of [file, `${file}.damaged`]) fs.rmSync(name, { recursive: true, force: true });
    }
  },

  async 'editing an event keeps guest answers and the end day'() {
    const start = dayStamp(3);
    const end = dayStamp(5);
    await withAccount(
      'guests',
      {
        dav: (server, email) =>
          server.addCalendar(email, {
            slug: 'work',
            displayName: 'Work',
            color: '#1F9D8BFF',
            events: {
              'trip.ics': ics([
                'UID:trip@test',
                `DTSTART:${start}T220000`,
                `DTEND:${end}T060000`,
                'SUMMARY:Trip',
                'ATTENDEE;CN=Maya Chen;ROLE=CHAIR;PARTSTAT=ACCEPTED:mailto:maya@example.org',
              ]),
            },
          }),
      },
      async ({ caldav, email }) => {
        const synced = await call('calendar:sync');
        const trip = synced.events.find((event) => event.title === 'Trip');
        assert.ok(trip, 'the trip must sync');
        await call('calendar:save-event', { ...trip, title: 'Trip to Oslo' });
        const saved = caldav.getEvents(email, 'work')['trip.ics'].replace(/\r\n[ \t]/g, '');
        assert.match(saved, /SUMMARY:Trip to Oslo/);
        assert.match(saved, /PARTSTAT=ACCEPTED/, 'the answer of a guest must stay');
        assert.match(saved, /CN=Maya Chen/, 'the name of a guest must stay');
        assert.match(saved, new RegExp(`DTEND:${end}T060000`), 'the end day must stay');
      },
    );
  },

  async 'a calendar that fails to load keeps its saved events'() {
    await withAccount(
      'dav-failure',
      {
        dav: (server, email) => {
          for (const slug of ['first', 'second']) {
            server.addCalendar(email, {
              slug,
              displayName: slug,
              color: '#1F9D8BFF',
              events: {
                [`${slug}.ics`]: ics([
                  `UID:${slug}@test`,
                  `DTSTART:${dayStamp(2)}T100000`,
                  `DTEND:${dayStamp(2)}T110000`,
                  `SUMMARY:Event ${slug}`,
                ]),
              },
            });
          }
          server.addAddressBook(email, {
            slug: 'people',
            displayName: 'People',
            contacts: {
              'maya.vcf':
                'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Maya Chen\r\nEMAIL:maya@example.org\r\nEND:VCARD\r\n',
            },
          });
        },
      },
      async ({ caldav, email }) => {
        assert.equal((await call('calendar:sync')).events.length, 2);
        assert.equal((await call('contacts:sync')).length, 1);
        const changed = ics([
          'UID:second@test',
          `DTSTART:${dayStamp(2)}T120000`,
          `DTEND:${dayStamp(2)}T130000`,
          'SUMMARY:Event second changed',
        ]);
        caldav.setEvent(email, 'second', 'second.ics', changed);
        caldav.setContact(
          email,
          'people',
          'maya.vcf',
          'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Maya New\r\nEMAIL:maya@example.org\r\nEND:VCARD\r\n',
        );
        const requestsBefore = caldav.requests.length;
        caldav.failReports(true);
        const titles = (await call('calendar:sync')).events.map((event) => event.title).sort();
        assert.deepEqual(titles, ['Event first', 'Event second']);
        const reports = caldav.requests.slice(requestsBefore).filter((item) => item.method === 'REPORT');
        assert.ok(reports.length > 0, 'the check needs a report that fails');
        assert.equal((await call('contacts:sync').catch(() => call('contacts:cached'))).length, 1);

        caldav.failReports(false);
        const after = (await call('calendar:sync')).events.map((event) => event.title);
        assert.ok(after.includes('Event second changed'), 'the next sync must load the change');
        assert.equal((await call('contacts:sync'))[0].name, 'Maya New');
      },
    );
  },

  async 'a forged sign-in response does not end the sign-in'() {
    const { createLoopbackFlow } = require(path.join(ELECTRON_DIR, 'oauth-client.cjs'));
    let authUrl;
    let tokenRequests = 0;
    const opened = new Promise((resolve) => {
      authUrl = resolve;
    });
    const flow = createLoopbackFlow({
      provider: 'google',
      clientId: 'client',
      clientSecret: 'secret',
      openUrl: async (url) => authUrl(url),
      fetchImpl: async () => {
        tokenRequests += 1;
        throw new Error('offline');
      },
    });
    const outcome = flow.promise.then(
      () => 'resolved',
      (error) => error.message,
    );
    const url = new URL(await opened);
    const redirect = url.searchParams.get('redirect_uri');
    const visit = (query) =>
      new Promise((resolve, reject) => {
        http.get(`${redirect}/?${query}`, (res) => res.resume().on('end', resolve)).on('error', reject);
      });
    await visit('error=access_denied&state=forged');
    await visit('code=stolen&state=forged');
    await visit(`code=real&state=${encodeURIComponent(url.searchParams.get('state'))}`);
    assert.match(await outcome, /Could not reach Google/);
    assert.equal(tokenRequests, 1, 'only the real response may finish the sign-in');
  },

  async 'email display blocks remote content, and addresses and week hours are right'() {
    const { build } = await import('vite');
    const outDir = path.join(DATA_ROOT, 'renderer');
    await build({
      root: ROOT,
      configFile: false,
      logLevel: 'error',
      build: {
        outDir,
        lib: {
          entry: path.join(__dirname, 'fixtures', 'renderer-helpers.ts'),
          formats: ['iife'],
          name: 'helpers',
          fileName: () => 'helpers.js',
        },
      },
    });
    fs.writeFileSync(path.join(outDir, 'page.html'), '<!doctype html><meta charset="utf-8">');
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    const requested = [];
    win.webContents.session.webRequest.onBeforeRequest((details, done) => {
      const remote = !/^(file|data|blob|devtools):/.test(details.url);
      if (remote) requested.push(details.url);
      done({ cancel: remote });
    });
    try {
      await win.loadFile(path.join(outDir, 'page.html'));
      await win.webContents.executeJavaScript(
        `${fs.readFileSync(path.join(outDir, 'helpers.js'), 'utf8')}; window.helpers = helpers; true`,
      );
      const literal = (value) =>
        JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (char) =>
          `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
        );
      const run = (source) => win.webContents.executeJavaScript(`(async () => { ${source} })()`);

      const svg = (body) => `<svg width="50" height="50">${body}</svg>`;
      const samples = {
        'plain image': '<img src="https://t.test/a.png">',
        'one slash': '<img src="https:/t.test/a.png">',
        'no slash': '<img src="https:t.test/a.png">',
        'tab in scheme': '<img src="ht\ttps://t.test/a.png">',
        'no scheme': '<img src="//t.test/a.png">',
        'backslashes': '<img src="https:\\\\t.test/a.png">',
        'image set': '<img srcset="https://t.test/a.png 2x">',
        'table background': '<table background="https://t.test/a.png"><tr><td>x</td></tr></table>',
        'inline style': '<div style="background:url(https://t.test/a.png)">x</div>',
        'video poster': '<video poster="https://t.test/a.png"></video>',
        'svg image': svg('<image href="https://t.test/a.png" width="50" height="50"/>'),
        'svg fill': svg('<rect width="50" height="50" fill="url(https://t.test/a.svg#a)"/>'),
        'svg escaped fill': svg('<rect width="50" height="50" fill="u\\72l(https://t.test/a.svg#a)"/>'),
        'svg filter image': svg(
          '<filter id="f"><feImage href="https://t.test/a.png"/></filter><rect width="50" height="50" filter="url(#f)"/>',
        ),
      };
      for (const [name, html] of Object.entries(samples)) {
        requested.length = 0;
        const blocked = await run(`
          const result = helpers.prepareEmailHtml(${literal(html)}, { allowRemoteImages: false });
          document.body.innerHTML = result.html;
          await new Promise((resolve) => setTimeout(resolve, 120));
          return result.hasRemoteContent;`);
        assert.deepEqual(requested, [], `"${name}" must not contact a server`);
        if (name !== 'inline style') {
          assert.equal(blocked, true, `"${name}" must offer to show images`);
        }
      }
      requested.length = 0;
      await run(`
        document.body.innerHTML = helpers.prepareEmailHtml('<img src="https://t.test/a.png">', { allowRemoteImages: true }).html;
        await new Promise((resolve) => setTimeout(resolve, 200));`);
      assert.deepEqual(requested, ['https://t.test/a.png'], 'allowed images must load');

      const contacts = [
        { name: 'Doe, Jane', email: 'jane@example.org' },
        { name: 'The "Boss" \\ Co', email: 'boss@example.org' },
        { name: 'Sam Rivera', email: 'sam@example.org' },
      ];
      const parsed = await run(
        `return helpers.parseAddressList(${literal(contacts)}.map(helpers.formatContact).join(', '));`,
      );
      assert.deepEqual(parsed, { contacts, invalid: [] }, 'names with commas must survive editing');

      const hours = await run(`return helpers.weekHourRange([
        { allDay: false, date: '2027-03-01', startTime: '05:30', endTime: '06:00' },
        { allDay: false, date: '2027-03-01', startTime: '22:00', endTime: '23:30' },
      ]);`);
      assert.deepEqual(hours, { startHour: 5, endHour: 24 }, 'early and late events must be shown');
    } finally {
      win.destroy();
    }
  },

  'spell check follows the settings and offers corrections': async () => {
    const { attachTextMenu, spellCheckLanguages, textMenuItems } = require(
      path.join(ELECTRON_DIR, 'spell-check.cjs')
    );
    const checker = session.defaultSession;

    const systemFor = (...languages) =>
      spellCheckLanguages({
        app: { getPreferredSystemLanguages: () => languages, getLocale: () => 'en-US' },
        session: { availableSpellCheckerLanguages: ['de', 'en-AU', 'en-US', 'pt-BR'] },
      }).system;
    assert.equal(systemFor('en-AU'), 'en-AU');
    assert.equal(systemFor('de-AT'), 'de', 'a region without a dictionary must use its language');
    assert.equal(systemFor('ja-JP', 'pt-PT'), 'pt-BR', 'the next system language must be tried');

    await call('settings:save', { spellCheck: false });
    assert.equal(checker.isSpellCheckerEnabled(), false);
    assert.deepEqual(
      checker.getSpellCheckerLanguages(),
      [],
      'a listed language is downloaded even while spell check is off',
    );

    const editFlags = { canCut: false, canCopy: true, canPaste: true };
    const field = { isEditable: true, editFlags, misspelledWord: '', dictionarySuggestions: [] };
    const labels = (params) => textMenuItems(params, {}).map((item) => item.label || item.role);
    assert.ok(!labels(field).includes('Add to Dictionary'));
    assert.equal(labels({ ...field, misspelledWord: 'zzqx' })[0], 'No Suggestions');
    assert.deepEqual(labels({ isEditable: false, editFlags, selectionText: 'text' }), ['copy']);
    assert.deepEqual(labels({ isEditable: false, editFlags, selectionText: '' }), []);

    // The real checker needs its dictionary from the internet.
    const ready = new Promise((resolve) => {
      checker.once('spellcheck-dictionary-initialized', () => resolve(true));
      checker.once('spellcheck-dictionary-download-failure', () => resolve(false));
      setTimeout(() => resolve(false), 15000).unref();
    });
    await call('settings:save', { spellCheck: true, spellCheckLanguage: 'en-AU' });
    assert.equal(checker.isSpellCheckerEnabled(), true);
    assert.deepEqual(checker.getSpellCheckerLanguages(), ['en-AU']);
    if (!(await ready)) {
      console.log('NOTE the dictionary did not load, so no real word was checked');
      return;
    }

    const win = new BrowserWindow({ webPreferences: { sandbox: true, spellcheck: true } });
    const originalBuild = Menu.buildFromTemplate;
    let menu = null;
    Menu.buildFromTemplate = (items) => ({ popup: () => { menu = items; } });
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const click = (button) => {
      for (const type of ['mouseDown', 'mouseUp']) {
        win.webContents.sendInputEvent({ type, button, x: 25, y: 20, clickCount: 1 });
      }
    };
    try {
      attachTextMenu(win);
      await win.loadURL(
        'data:text/html,<body style="margin:0;font:30px sans-serif"><div id="box" contenteditable>',
      );
      win.focus();
      win.webContents.focus();
      click('left');
      await pause(300);
      for (const keyCode of 'wrold colour ') win.webContents.sendInputEvent({ type: 'char', keyCode });
      for (let attempt = 0; attempt < 20 && !(menu && menu[0].label); attempt += 1) {
        await pause(250);
        click('right');
        await pause(250);
      }
      const fix = menu && menu.find((item) => item.label === 'world');
      assert.ok(fix, `the menu must offer the right word: ${JSON.stringify(menu)}`);
      fix.click();
      await pause(300);
      const text = await win.webContents.executeJavaScript('box.textContent');
      assert.equal(text.replace(/\u00a0/g, ' ').trim(), 'world colour');
      console.log('NOTE a real word was corrected');
    } finally {
      Menu.buildFromTemplate = originalBuild;
      win.destroy();
    }
  },
};

app.on('window-all-closed', () => undefined);
app.whenReady().then(async () => {
  call = captureIpcHandlers();
  store = require(path.join(ELECTRON_DIR, 'account-store.cjs'));
  const failed = [];
  for (const [name, check] of Object.entries(checks)) {
    try {
      await check();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed.push(name);
      console.error(`FAIL ${name}\n${(error && error.stack) || error}`);
    }
  }
  console.log(
    failed.length === 0
      ? 'ALL RELIABILITY CHECKS PASSED'
      : `${failed.length} of ${Object.keys(checks).length} checks failed`,
  );
  try {
    fs.rmSync(DATA_ROOT, { recursive: true, force: true });
  } catch {
    // The temp folder can stay if it is still locked on Windows.
  }
  app.exit(failed.length === 0 ? 0 : 1);
});
