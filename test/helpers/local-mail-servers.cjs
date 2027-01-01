'use strict';

/**
 * Local IMAP and SMTP servers for the Daymail regression suite.
 * They listen only on 127.0.0.1 and use dynamic ports.
 */

const fs = require('node:fs');
const path = require('node:path');
const hoodiecrow = require('hoodiecrow-imap');
const { SMTPServer } = require('smtp-server');

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const SMTP_KEY = fs.readFileSync(path.join(FIXTURES, 'smtp-key.pem'));
const SMTP_CERT = fs.readFileSync(path.join(FIXTURES, 'smtp-cert.pem'));

function rawMail({ from, to, subject, date, messageId, text, headers = {} }) {
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${new Date(date).toUTCString()}`,
    `Message-ID: <${messageId}@test.local>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ];
  for (const [name, value] of Object.entries(headers || {})) {
    if (value != null && String(value).trim() !== '') lines.push(`${name}: ${value}`);
  }
  lines.push('', text, '');
  return lines.join('\r\n');
}

function makeMailStorage({ inbox = [], sent = [], trash = [] } = {}) {
  return {
    INBOX: {
      messages: inbox.map((message) => ({
        raw: rawMail(message),
        flags: message.flags || [],
        internaldate: message.date instanceof Date ? message.date : new Date(message.date || Date.now()),
      })),
    },
    '': {
      separator: '/',
      folders: {
        Sent: {
          'special-use': '\\Sent',
          messages: sent.map((message) => ({
            raw: rawMail(message),
            flags: message.flags || ['\\Seen'],
            internaldate:
              message.date instanceof Date ? message.date : new Date(message.date || Date.now()),
          })),
        },
        Drafts: { 'special-use': '\\Drafts', messages: [] },
        Archive: { 'special-use': '\\Archive', messages: [] },
        Junk: { 'special-use': '\\Junk', messages: [] },
        Trash: {
          'special-use': '\\Trash',
          messages: trash.map((message) => ({
            raw: rawMail(message),
            flags: message.flags || [],
            internaldate:
              message.date instanceof Date ? message.date : new Date(message.date || Date.now()),
          })),
        },
      },
    },
  };
}

function startImapServer({ user, password, users, storage, plugins }) {
  const serverUsers = {};
  if (users && typeof users === 'object') {
    for (const [name, secret] of Object.entries(users)) {
      if (typeof secret === 'string') serverUsers[name] = { password: secret };
      else if (secret && typeof secret === 'object') serverUsers[name] = { ...secret };
    }
  } else if (user) {
    serverUsers[user] = { password };
  }
  const defaultUser = user || Object.keys(serverUsers)[0] || '';
  const imap = hoodiecrow({
    users: serverUsers,
    storage,
    plugins: [
      ...new Set([
        ...(Array.isArray(plugins)
          ? plugins
          : ['SPECIAL-USE', 'MOVE', 'UIDPLUS', 'IDLE', 'ID']),
        'STARTTLS',
      ]),
    ],
  });
  const appendTo = (path, message = {}) => {
    const mailbox = imap.getMailbox(path);
    if (!mailbox) throw new Error(`The test server has no ${path} folder.`);
    const date = message.date instanceof Date ? message.date : new Date();
    const raw = rawMail({
      from: message.from || 'Sender <sender@example.org>',
      to: message.to || defaultUser,
      subject: message.subject || 'Test message',
      date,
      messageId: message.messageId || `${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`,
      text: message.text || 'Test message body.',
      headers: message.headers || {},
    });
    return imap.appendMessage(
      mailbox,
      Array.isArray(message.flags) ? message.flags : [],
      date,
      raw,
      null,
    );
  };
  const appendInbox = (message = {}) => appendTo('INBOX', message);
  const messageCount = (path) => {
    const mailbox = imap.getMailbox(path);
    return mailbox && Array.isArray(mailbox.messages) ? mailbox.messages.length : 0;
  };
  const hasMailbox = (path) => Boolean(imap.getMailbox(path));
  /** Answer NO to these commands, as a server does when a rule or quota blocks them. */
  const refuse = (...commands) => {
    for (const command of commands) {
      imap.setCommandHandler(command, (connection, parsed, data, done) => {
        connection.sendStatus(parsed, data, 'NO', 'Refused by the test server', null, 'REFUSED');
        done();
      });
    }
  };
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    imap.server.once('error', onError);
    imap.listen(0, '127.0.0.1', () => {
      imap.server.removeListener('error', onError);
      resolve({
        port: imap.server.address().port,
        appendInbox,
        appendTo,
        messageCount,
        hasMailbox,
        refuse,
        close: () =>
          new Promise((done) => {
            imap.close(() => done());
          }),
      });
    });
  });
}

function startSmtpServer({ user, password, users, size }) {
  const messages = [];
  const credentials = {};
  if (users && typeof users === 'object') Object.assign(credentials, users);
  else if (user) credentials[user] = password;
  const server = new SMTPServer({
    secure: false,
    size,
    key: SMTP_KEY,
    cert: SMTP_CERT,
    authMethods: ['PLAIN', 'LOGIN'],
    banner: 'Daymail test SMTP',
    onAuth(auth, _session, callback) {
      if (
        Object.prototype.hasOwnProperty.call(credentials, auth.username) &&
        credentials[auth.username] === auth.password
      ) {
        return callback(null, { user: auth.username });
      }
      return callback(new Error('Invalid username or password'));
    },
    onData(stream, session, callback) {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => {
        messages.push({
          raw: Buffer.concat(chunks).toString('utf8'),
          from: session.envelope.mailFrom && session.envelope.mailFrom.address,
          to: (session.envelope.rcptTo || []).map((item) => item.address),
        });
        callback();
      });
    },
  });
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve({
        port: server.server.address().port,
        messages,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = {
  rawMail,
  makeMailStorage,
  startImapServer,
  startSmtpServer,
};
