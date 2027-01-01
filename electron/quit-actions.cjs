'use strict';

const store = require('./account-store.cjs');
const settingsStore = require('./settings-store.cjs');
const mail = require('./mail-service.cjs');

const QUIT_TRASH_TIMEOUT_MS = 12000;
const FOLDER_LABELS = { trash: 'Trash', spam: 'Spam' };

/**
 * Empty Trash and/or Spam for every saved account. Each account and folder
 * gets its own try/catch so one offline server does not stop the others. The
 * whole task has a time limit so a slow server cannot hold the app open.
 */
async function emptyFoldersForExit(folders, { timeoutMs = QUIT_TRASH_TIMEOUT_MS } = {}) {
  const accounts = store.listAccounts();
  const results = [];
  const combined = folders.length > 1;
  let timedOut = false;

  const work = (async () => {
    for (const account of accounts) {
      if (timedOut) break;
      const row = { accountId: account.id, emptied: 0 };
      if (combined) {
        row.trashEmptied = 0;
        row.spamEmptied = 0;
      }
      let started = false;
      for (const folder of folders) {
        if (timedOut) break;
        started = true;
        const label = FOLDER_LABELS[folder] || folder;
        try {
          const result =
            folder === 'spam'
              ? await mail.emptySpamFor(account.id)
              : await mail.emptyTrashFor(account.id);
          const count = result && typeof result.emptied === 'number' ? result.emptied : 0;
          row.emptied += count;
          if (combined) row[folder === 'spam' ? 'spamEmptied' : 'trashEmptied'] = count;
        } catch (error) {
          console.warn(
            `Daymail could not empty ${label} for ${account.email} on exit:`,
            error && error.message,
          );
          row.error = true;
        }
      }
      if (started) results.push(row);
    }
  })();

  let timer = null;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      const names = folders.map((folder) => FOLDER_LABELS[folder] || folder).join(' and ');
      console.warn(`Daymail stopped emptying ${names} on exit at the time limit.`);
      resolve();
    }, timeoutMs);
  });
  await Promise.race([work, limit]);
  if (timer) clearTimeout(timer);
  return results;
}

async function emptyAllTrashForExit(options) {
  return emptyFoldersForExit(['trash'], options);
}

async function emptyAllSpamForExit(options) {
  return emptyFoldersForExit(['spam'], options);
}

async function runQuitCleanup(options) {
  const settings = settingsStore.getSettings();
  const folders = [];
  if (settings.emptyTrashOnExit) folders.push('trash');
  if (settings.emptySpamOnExit) folders.push('spam');
  if (folders.length === 0) return null;
  return emptyFoldersForExit(folders, options);
}

module.exports = {
  runQuitCleanup,
  emptyAllTrashForExit,
  emptyAllSpamForExit,
  emptyFoldersForExit,
  QUIT_TRASH_TIMEOUT_MS,
};
