'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomicAsync } = require('./atomic-file.cjs');

const FILE_NAME = /^[0-9a-f-]{36}\.json$/;

/**
 * Messages that wait a few seconds before they are sent, so that the user can
 * take them back. Each message is also kept in a file until it is sent or open
 * in the editor again. After a crash, it then goes to Drafts and is not lost.
 */
function createOutbox({ directory, sendMail, saveDraft, hasAccount, delaySeconds, notify }) {
  const entries = new Map();
  let restoring = null;

  const filePath = (id) => path.join(directory(), `${id}.json`);

  const describe = ({ id, accountId, label }) => ({ id, accountId, label });

  const payloadOf = ({ accountId, message, compose }) => ({
    ...message,
    accountId,
    attachments: compose.attachments,
  });

  async function removeFile(entry) {
    await entry.saved;
    await fs.promises.rm(filePath(entry.id), { force: true }).catch((error) => {
      console.warn('Daymail could not remove a sent message from its outbox:', error.message);
    });
  }

  function start(entry) {
    clearTimeout(entry.timer);
    entry.state = 'sending';
    notify({ status: 'sending', ...describe(entry) });
    entry.work = (async () => {
      try {
        const result = await sendMail(payloadOf(entry));
        // Remove the file first. If Daymail quits before that, the message looks unsent.
        await removeFile(entry);
        entries.delete(entry.id);
        notify({ status: 'sent', ...describe(entry), draftId: entry.message.draftId, result });
      } catch (error) {
        entry.state = 'returned';
        notify({
          status: 'failed',
          ...describe(entry),
          compose: entry.compose,
          error: (error && error.message) || 'The message could not be sent.',
        });
      }
    })();
    return entry.work;
  }

  /** Take a message. It is sent after the time that the user chose in Settings. */
  async function add({ accountId, label, message, compose } = {}) {
    if (!accountId || !message || !compose || !Array.isArray(compose.attachments)) {
      throw new Error('Daymail could not read the message.');
    }
    const entry = {
      id: crypto.randomUUID(),
      accountId,
      label: String(label || ''),
      message,
      compose,
      state: 'waiting',
    };
    entry.saved = (async () => {
      try {
        await writeFileAtomicAsync(
          filePath(entry.id),
          JSON.stringify({ accountId, label: entry.label, message, compose }),
          { encoding: 'utf8', mode: 0o600 },
        );
      } catch (error) {
        console.warn('Daymail could not save a message in its outbox:', error.message);
      }
    })();
    entries.set(entry.id, entry);
    await entry.saved;
    const seconds = delaySeconds();
    if (seconds > 0) {
      notify({ status: 'waiting', ...describe(entry), seconds });
      entry.timer = setTimeout(() => void start(entry), seconds * 1000);
    } else {
      void start(entry);
    }
    return { id: entry.id };
  }

  /** Take a message back. Returns null when Daymail is sending it already. */
  function undo(id) {
    const entry = entries.get(id);
    if (!entry || entry.state !== 'waiting') return null;
    clearTimeout(entry.timer);
    entry.state = 'returned';
    return { ...describe(entry), compose: entry.compose };
  }

  /** The message is open in the editor again, so the outbox does not need it. */
  async function release(id) {
    const entry = entries.get(id);
    if (!entry || entry.state !== 'returned') return;
    entries.delete(id);
    await removeFile(entry);
  }

  /** Send the waiting messages now, because Daymail quits. */
  async function flush(timeoutMs = 30000) {
    const work = [];
    for (const entry of entries.values()) {
      if (entry.state === 'waiting') work.push(start(entry));
      else if (entry.state === 'sending') work.push(entry.work);
    }
    if (work.length === 0) return;
    let timer = null;
    const limit = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([Promise.all(work), limit]);
    clearTimeout(timer);
  }

  const isBusy = () =>
    [...entries.values()].some(({ state }) => state === 'waiting' || state === 'sending');

  async function restoreFiles() {
    const names = await fs.promises.readdir(directory()).catch(() => []);
    const results = [];
    for (const name of names.filter((item) => FILE_NAME.test(item))) {
      if (entries.has(name.slice(0, -5))) continue;
      const file = path.join(directory(), name);
      let item;
      try {
        item = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      } catch (error) {
        console.warn('Daymail could not read a message in its outbox:', error.message);
        continue;
      }
      if (!hasAccount(item.accountId)) {
        await fs.promises.rm(file, { force: true }).catch(() => undefined);
        continue;
      }
      try {
        await saveDraft(payloadOf(item));
        await fs.promises.rm(file, { force: true });
        results.push({ label: item.label, accountId: item.accountId, saved: true });
      } catch (error) {
        console.warn('Daymail could not move an unsent message to Drafts:', error.message);
        results.push({ label: item.label, accountId: item.accountId, saved: false });
      }
    }
    return results;
  }

  /** Move messages that were left by a crash or a failed quit to Drafts. */
  function restore() {
    restoring ??= restoreFiles().finally(() => {
      restoring = null;
    });
    return restoring;
  }

  return { add, undo, release, flush, isBusy, restore };
}

module.exports = { createOutbox };
