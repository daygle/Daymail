'use strict';

const path = require('node:path');
const { app, ipcMain, session, shell } = require('electron');
const store = require('./account-store.cjs');
const {
  resolveAccountConfig,
  cleanFolderRoles,
  cleanSyncFolders,
  cleanSignature,
  cleanSignatureHtml,
  cleanSignatureFormat,
  cleanFavoriteFolders,
  cleanRules,
  cleanOutOfOffice,
} = require('./account-config.cjs');
const { describeError } = require('./errors.cjs');
const mail = require('./mail-service.cjs');
const { createOutbox } = require('./outbox.cjs');
const { createEventDeletes } = require('./event-deletes.cjs');
const calendar = require('./caldav-service.cjs');
const contacts = require('./carddav-service.cjs');
const oauth = require('./oauth-service.cjs');
const settingsStore = require('./settings-store.cjs');
const backgroundSync = require('./background-sync.cjs');
const outOfOffice = require('./out-of-office.cjs');
const { registerWindowsMailClient, windowsDefaultAppsUrl } = require('./mailto.cjs');
const startup = require('./startup.cjs');
const { applySpellCheck, spellCheckLanguages } = require('./spell-check.cjs');

function serviceFor(channel) {
  if (channel.startsWith('account:')) return 'account';
  if (channel.startsWith('calendar:')) return 'CalDAV';
  if (channel.startsWith('contacts:')) return 'CardDAV';
  return 'mail';
}

let stateChangeListener = null;
let authorizeSender = null;

function senderIsAllowed(event, channel) {
  if (typeof authorizeSender === 'function') {
    try {
      return authorizeSender(event, channel) === true;
    } catch {
      return false;
    }
  }
  // Tests call captured handlers directly with a synthetic event and no sender.
  return !event || !event.sender;
}

function accountIdFrom(payload) {
  return payload && typeof payload.accountId === 'string' ? payload.accountId : '';
}

function accountInputSecrets(input) {
  const secrets = [];
  if (!input || typeof input !== 'object') return secrets;
  if (typeof input.password === 'string' && input.password) secrets.push(input.password);
  for (const key of ['imap', 'smtp', 'caldav', 'carddav']) {
    const endpoint = input[key];
    if (
      endpoint &&
      typeof endpoint === 'object' &&
      typeof endpoint.password === 'string' &&
      endpoint.password
    ) {
      secrets.push(endpoint.password);
    }
  }
  return secrets;
}

function handle(channel, task, secretPicker) {
  ipcMain.handle(channel, async (event, payload) => {
    if (!senderIsAllowed(event, channel)) {
      return { ok: false, error: 'This request is not allowed.' };
    }
    try {
      const data = await task(payload);
      if (
        stateChangeListener &&
        (channel.startsWith('mail:') || channel.startsWith('account:'))
      ) {
        try {
          stateChangeListener(channel);
        } catch (error) {
          console.warn('Daymail could not update the tray icon:', error && error.message);
        }
      }
      return { ok: true, data: data === undefined ? null : data };
    } catch (error) {
      if (!error || !error.reported) {
        console.warn(`Daymail: ${channel} failed:`, error && (error.message || error));
      }
      const secrets = [];
      if (secretPicker) {
        try {
          const picked = secretPicker(payload);
          if (Array.isArray(picked)) {
            for (const item of picked) {
              if (item) secrets.push(item);
            }
          } else if (picked) {
            secrets.push(picked);
          }
        } catch {
          // Ignore secret lookup errors.
        }
      }
      return { ok: false, error: describeError(error, serviceFor(channel), secrets) };
    }
  });
}

async function runConnectionTests(config) {
  const results = {
    imap: { ok: false, error: 'Not tested.' },
    smtp: { ok: false, error: 'Not tested.' },
    caldav: { ok: true, skipped: true, detail: 'No CalDAV address entered.' },
    carddav: { ok: true, skipped: true, detail: 'No CardDAV address entered.' },
  };
  const password = [
    config.password,
    config.imap && config.imap.password,
    config.smtp && config.smtp.password,
    config.caldav && config.caldav.password,
    config.carddav && config.carddav.password,
  ];
  const tasks = [
    mail
      .testImapConnection(config)
      .then((detail) => {
        results.imap = { ok: true, detail };
      })
      .catch((error) => {
        results.imap = { ok: false, error: describeError(error, 'IMAP', password) };
      }),
    mail
      .testSmtpConnection(config)
      .then((detail) => {
        results.smtp = { ok: true, detail };
      })
      .catch((error) => {
        results.smtp = { ok: false, error: describeError(error, 'SMTP', password) };
      }),
  ];
  if (config.caldav && config.caldav.url) {
    results.caldav = { ok: false, error: 'Not tested.' };
    tasks.push(
      calendar
        .testCaldavConnection(config)
        .then((detail) => {
          results.caldav = { ok: true, detail };
        })
        .catch((error) => {
          results.caldav = { ok: false, error: describeError(error, 'CalDAV', password) };
        }),
    );
  }
  if (config.carddav && config.carddav.url) {
    results.carddav = { ok: false, error: 'Not tested.' };
    tasks.push(
      contacts
        .testCarddavConnection(config)
        .then((detail) => {
          results.carddav = { ok: true, detail };
        })
        .catch((error) => {
          results.carddav = { ok: false, error: describeError(error, 'CardDAV', password) };
        }),
    );
  }
  await Promise.all(tasks);
  return results;
}

function registerIpcHandlers(options = {}) {
  stateChangeListener =
    options && typeof options.onStateChanged === 'function' ? options.onStateChanged : null;
  authorizeSender =
    options && typeof options.authorizeSender === 'function' ? options.authorizeSender : null;
  const outbox = createOutbox({
    directory: () => path.join(app.getPath('userData'), 'outbox'),
    sendMail: (payload) =>
      mail.sendMail(payload).catch((error) => {
        console.warn('Daymail could not send a message:', error && error.message);
        throw new Error(describeError(error, 'mail', []));
      }),
    saveDraft: mail.saveDraft,
    hasAccount: (accountId) => Boolean(store.getPublicAccount(accountId)),
    delaySeconds: () => settingsStore.getSettings().undoSendSeconds,
    notify: (change) => {
      if (options && typeof options.onOutboxChanged === 'function') options.onOutboxChanged(change);
    },
  });
  handle('outbox:send', (message) => outbox.add(message || {}));
  handle('outbox:undo', (payload) => outbox.undo(payload && payload.id));
  handle('outbox:release', (payload) => outbox.release(payload && payload.id));
  handle('outbox:restore', () => outbox.restore());

  handle('account:get', () => store.getPublicAccount());
  handle('account:list', async () =>
    Promise.all(
      store.listAccounts().map(async (account) => ({
        ...account,
        unread: await mail.getUnreadCount(account.id),
        folderCounts: await mail.getFolderCounts(account.id),
        folders: await mail.getCachedFolders(account.id),
      })),
    ),
  );

  handle('account:switch', (payload) => store.setActiveAccount(payload && payload.id));

  handle('account:folder-choices', async (payload) => {
    const accountId = accountIdFrom(payload) || store.getActiveId();
    if (!accountId || !store.getPublicAccount(accountId)) {
      throw new Error('That account is no longer connected.');
    }
    return mail.getFolderChoices(accountId);
  });

  handle('account:folder-roles', async (payload) => {
    const accountId = accountIdFrom(payload);
    if (!accountId) throw new Error('Choose an account to change its mail folders.');
    const saved = store.updateFolderRoles(
      accountId,
      cleanFolderRoles(payload && payload.folderRoles),
    );
    backgroundSync.refreshBackgroundSync({ restartWatchers: true });
    await backgroundSync.refreshMailAccount(accountId);
    return saved;
  });

  handle('account:sync-folder-choices', async (payload) => {
    const accountId = accountIdFrom(payload) || store.getActiveId();
    if (!accountId || !store.getPublicAccount(accountId)) {
      throw new Error('That account is no longer connected.');
    }
    return mail.getSyncFolderChoices(accountId);
  });

  handle('account:sync-folders', async (payload) => {
    const accountId = accountIdFrom(payload);
    if (!accountId) throw new Error('Choose an account to change its sync folders.');
    const saved = store.updateSyncFolders(
      accountId,
      cleanSyncFolders(payload && payload.syncFolders),
    );
    backgroundSync.refreshBackgroundSync();
    await backgroundSync.refreshMailAccount(accountId);
    return saved;
  });

  handle('account:signature', (payload) => {
    const accountId = accountIdFrom(payload);
    if (!accountId) throw new Error('Choose an account to change its signature.');
    return store.updateSignature(accountId, cleanSignature(payload && payload.signature), {
      ...(payload && payload.signatureHtml !== undefined
        ? { signatureHtml: cleanSignatureHtml(payload.signatureHtml) }
        : {}),
      ...(payload && payload.signatureFormat !== undefined
        ? { signatureFormat: cleanSignatureFormat(payload.signatureFormat) }
        : {}),
    });
  });

  handle('account:favorite-folders', (payload) => {
    const accountId = accountIdFrom(payload);
    if (!accountId) throw new Error('Choose an account to change its favourite folders.');
    return store.updateFavoriteFolders(
      accountId,
      cleanFavoriteFolders(payload && payload.favoriteFolders),
    );
  });

  handle('account:rules', (payload) => {
    const accountId = accountIdFrom(payload);
    if (!accountId) throw new Error('Choose an account to change its rules.');
    return store.updateRules(accountId, cleanRules(payload && payload.rules));
  });

  handle('account:out-of-office', async (payload) => {
    const accountId = accountIdFrom(payload);
    if (!accountId) throw new Error('Choose an account to change its out-of-office reply.');
    const existing = store.getPublicAccount(accountId);
    if (!existing) throw new Error('That account is no longer connected.');
    const cleaned = cleanOutOfOffice(payload && payload.outOfOffice, { strict: true });
    const saved = store.updateOutOfOffice(accountId, cleaned);
    const wasEnabled = Boolean(existing.outOfOffice && existing.outOfOffice.enabled);
    const nowEnabled = Boolean(saved.outOfOffice && saved.outOfOffice.enabled);
    if (!nowEnabled || !wasEnabled) await outOfOffice.resetState(accountId);
    return saved;
  });

  handle(
    'account:test',
    async (input) => {
      const existing = input && input.id ? store.getEditableAccount(input.id) : null;
      const config = resolveAccountConfig(input, existing);
      return runConnectionTests(config);
    },
    accountInputSecrets,
  );

  handle(
    'account:save',
    async (input) => {
      const editingId = input && typeof input.id === 'string' && input.id ? input.id : '';
      const existing = editingId ? store.getEditableAccount(editingId) : null;
      if (editingId && !existing) {
        const error = new Error('That account is no longer connected. Close Account settings and try again.');
        error.reported = true;
        throw error;
      }
      const config = resolveAccountConfig(input, existing);
      const duplicate = store.findPublicAccountByEmail(config.email);
      if (duplicate && (!existing || duplicate.id !== existing.id)) {
        const error = new Error('This account is already connected. Open Account settings to change it.');
        error.reported = true;
        throw error;
      }
      const results = await runConnectionTests(config);
      const failures = [];
      if (!results.imap.ok) failures.push(`IMAP: ${results.imap.error}`);
      if (!results.smtp.ok) failures.push(`SMTP: ${results.smtp.error}`);
      if (!results.caldav.skipped && !results.caldav.ok) {
        failures.push(`CalDAV: ${results.caldav.error}`);
      }
      if (!results.carddav.skipped && !results.carddav.ok) {
        failures.push(`CardDAV: ${results.carddav.error}`);
      }
      if (failures.length > 0) {
        const error = new Error(failures.join(' '));
        error.reported = true;
        throw error;
      }
      const saved = existing ? store.updateAccount(existing.id, config) : store.addAccount(config);
      backgroundSync.refreshBackgroundSync({ restartWatchers: true });
      return saved;
    },
    accountInputSecrets,
  );

  handle('account:disconnect', async (payload) => {
    const accountId = accountIdFrom(payload);
    const account = store.getEditableAccount(accountId);
    if (accountId && !account) throw new Error('That account is no longer connected.');
    const { revoked } = account ? await oauth.revoke(account) : { revoked: false };
    if (account) store.removeAccount(account.id);
    backgroundSync.refreshBackgroundSync();
    return { disconnected: true, revoked };
  });

  handle('oauth:apps', () => oauth.getPublicApps());
  handle(
    'oauth:save-app',
    (input) => oauth.saveApp(input || {}),
    (input) => (input && typeof input.clientSecret === 'string' ? input.clientSecret : ''),
  );
  handle('oauth:connect', (input) => oauth.connect(input || {}));
  handle('oauth:cancel', () => oauth.cancel());

  handle('app:version', () => app.getVersion());
  handle('settings:get', () => settingsStore.getSettings());
  handle('settings:save', (input) => {
    const current = settingsStore.getSettings();
    const candidate = settingsStore.normalizeSettings({
      ...current,
      ...(input && typeof input === 'object' ? input : {}),
    });
    startup.applyStartWithWindows(app, candidate.startWithWindows);
    const saved = settingsStore.updateSettings(candidate);
    applySpellCheck({ app, session: session.defaultSession, settings: saved });
    backgroundSync.refreshBackgroundSync();
    return saved;
  });
  handle('settings:spell-check-languages', () =>
    spellCheckLanguages({ app, session: session.defaultSession }),
  );
  handle('settings:desktop-shortcut-status', () =>
    startup.getDesktopShortcutStatus({ app, shell }),
  );
  handle('settings:create-desktop-shortcut', () =>
    startup.createDesktopShortcut({ app, shell }),
  );

  handle('settings:open-startup-apps', async () => {
    if (process.platform !== 'win32') return false;
    await shell.openExternal('ms-settings:startupapps');
    return true;
  });

  // isDefaultProtocolClient() does not see what the user chose in Windows Settings.
  handle(
    'mailto:is-default',
    () =>
      process.platform === 'win32' && app.getApplicationNameForProtocol('mailto:') === 'Daymail',
  );

  handle('mailto:set-default', async () => {
    if (process.platform !== 'win32') return { settingsOpened: false };
    const storeApp = startup.isStoreApp();
    // The manifest registers the Store package. A development run would register
    // the plain electron.exe.
    if (app.isPackaged && !storeApp) await registerWindowsMailClient();
    try {
      await shell.openExternal(windowsDefaultAppsUrl({ storeApp }));
      return { settingsOpened: true };
    } catch (error) {
      console.warn('Daymail could not open Windows default app settings:', error.message);
      return { settingsOpened: false };
    }
  });

  handle('mail:cached', (payload) => mail.getCachedMail(payload && payload.accountId));
  handle('mail:get-body', (payload) => mail.getEmailBody(payload || {}));
  handle('mail:sync', async (payload) => {
    const accountId = accountIdFrom(payload) || store.getActiveId();
    const result = await mail.syncMailFor(accountId);
    if (accountId && result && Array.isArray(result.newInbox) && result.newInbox.length > 0) {
      try {
        await outOfOffice.processNewInbox(accountId, result.newInbox);
      } catch (error) {
        console.warn('Daymail could not check out-of-office replies:', error && error.message);
      }
    }
    return result;
  });
  handle('mail:search', (payload) => mail.search(payload || {}));
  handle('mail:set-flags', (payload) => mail.setFlags(payload || {}));
  handle('mail:create-folder', (payload) => mail.createFolder(payload || {}));
  handle('mail:rename-folder', (payload) => mail.renameFolder(payload || {}));
  handle('mail:move-folder', (payload) => mail.moveFolder(payload || {}));
  handle('mail:delete-folder', (payload) => mail.deleteFolder(payload || {}));
  handle('mail:move', (payload) => mail.moveMessages(payload || {}));
  handle('mail:move-between-accounts', (payload) =>
    mail.moveMessagesBetweenAccounts(payload || {}),
  );
  handle('mail:delete', (payload) => mail.deleteMessages(payload || {}));
  handle('mail:empty-trash', (payload) => mail.emptyTrashFor(payload && payload.accountId));
  handle('mail:empty-spam', (payload) => mail.emptySpamFor(payload && payload.accountId));
  handle('mail:get-source', (payload) => mail.getSource(payload || {}));
  handle('mail:download-attachment', (payload) => mail.downloadAttachment(payload || {}));
  handle('mail:save-draft', (payload) => mail.saveDraft(payload || {}));

  handle('calendar:cached', (payload) =>
    calendar.getCachedCalendar(payload && payload.accountId),
  );
  handle('calendar:sync', (payload) =>
    calendar.syncCalendar(payload && payload.accountId),
  );
  const eventDeletes = createEventDeletes({
    deleteEvent: (payload) =>
      calendar.deleteEvent(payload).catch((error) => {
        console.warn('Daymail could not delete an event:', error && error.message);
        throw new Error(describeError(error, 'CalDAV', []));
      }),
    delayMs: 7000,
    notify: (change) => {
      if (options && typeof options.onEventDelete === 'function') options.onEventDelete(change);
    },
  });
  handle('calendar:save-event', async (event) => {
    // A change to a series can move the occurrence that waits to be deleted.
    await eventDeletes.flush();
    return calendar.saveEvent(event || {});
  });
  handle('calendar:delete-event', (payload) => eventDeletes.add(payload || {}));
  handle('calendar:undo-delete', (payload) => eventDeletes.undo(payload && payload.id));
  handle('calendar:create', (payload) => calendar.createCalendar(payload || {}));
  handle('contacts:cached', (payload) =>
    contacts.getCachedContacts(payload && payload.accountId),
  );
  handle('contacts:sync', (payload) => contacts.syncContacts(payload && payload.accountId));
  handle('sync:instant-status', () => backgroundSync.getInstantMailStatus());

  /** Finish what still waits for Undo before Daymail quits. */
  return {
    isBusy: () => outbox.isBusy() || eventDeletes.isBusy(),
    flush: async (timeoutMs = 30000) => {
      let timer = null;
      const limit = new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      await Promise.race([Promise.all([outbox.flush(), eventDeletes.flush()]), limit]);
      clearTimeout(timer);
    },
  };
}

module.exports = { registerIpcHandlers };
