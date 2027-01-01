'use strict';

/**
 * Fresh Electron process probe for active-account persistence.
 *
 * Started by test/regression.cjs with DAYMAIL_TEST_PROFILE set to the same
 * profile folder. It reads the saved account through the real IPC handlers and
 * syncs the active account against the local test server.
 */

const path = require('node:path');
const { app } = require('electron');
const { captureIpcHandlers } = require('./helpers/capture-ipc-handlers.cjs');

const profile = process.env.DAYMAIL_TEST_PROFILE;
if (!profile) {
  console.error('DAYMAIL_RESTART_PROBE_ERROR missing DAYMAIL_TEST_PROFILE');
  process.exit(2);
}

app.setPath('userData', profile);

const ELECTRON_DIR = path.join(__dirname, '..', 'electron');

function writeOutput(stream, text) {
  return new Promise((resolve) => {
    stream.write(text, () => resolve());
  });
}

async function main() {
  const call = captureIpcHandlers();
  const store = require(path.join(ELECTRON_DIR, 'account-store.cjs'));
  const active = await call('account:get');
  await call('mail:sync');
  const list = await call('account:list');
  const cached = await call('mail:cached');

  return {
    pid: process.pid,
    activeId: store.getActiveId(),
    active: active ? { id: active.id, email: active.email } : null,
    accounts: list.map((item) => ({ id: item.id, email: item.email, unread: item.unread })),
    subjects: cached.emails.map((email) => email.subject),
  };
}

async function start() {
  try {
    const result = await main();
    await writeOutput(process.stdout, `DAYMAIL_RESTART_PROBE ${JSON.stringify(result)}\n`);
    app.exit(0);
  } catch (error) {
    await writeOutput(
      process.stderr,
      `DAYMAIL_RESTART_PROBE_ERROR ${(error && error.stack) || error}\n`,
    );
    app.exit(1);
  }
}

app.whenReady().then(start);
