'use strict';

const { BrowserWindow } = require('electron');
const store = require('./account-store.cjs');
const settingsStore = require('./settings-store.cjs');
const mail = require('./mail-service.cjs');
const calendar = require('./caldav-service.cjs');
const contacts = require('./carddav-service.cjs');
const mailNotifications = require('./mail-notifications.cjs');
const calendarReminders = require('./calendar-reminders.cjs');
const calendarNotifications = require('./calendar-notifications.cjs');
const outOfOffice = require('./out-of-office.cjs');
const { startInboxWatcher } = require('./imap-idle.cjs');

const FIRST_SYNC_DELAY_MS = 5000;

let started = false;
let sessionToken = 0;
let pollTimer = null;
let pollGeneration = 0;
let currentIntervalMs = null;
let firstSyncDelayMs = FIRST_SYNC_DELAY_MS;
let running = false;
let injectedNotifier = null;
let injectedCalendarNotifier = null;
let onMailStateChange = null;
let onNewMail = null;
let openWindow = null;
let reminderTimer = null;
let reminderCheckRunning = false;
let reminderIntervalMs = calendarReminders.REMINDER_CHECK_INTERVAL_MS;
let calendarNotifiedKeys = new Set();
let calendarNotifiedAccounts = new Set();
const liveWatchers = new Map();
const liveStates = new Map();
const pendingLiveAccountIds = new Set();
let liveQueueRunning = false;

function notify(accountId) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send('sync:updated', { accountId });
    } catch (error) {
      console.warn('Daymail could not tell the window about a background sync:', error.message);
    }
  }
  if (onMailStateChange) {
    try {
      onMailStateChange(accountId);
    } catch (error) {
      console.warn('Daymail could not update the tray icon after a background sync:', error.message);
    }
  }
}

function focusExistingWindow() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win || win.isDestroyed()) continue;
    if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore();
    if (typeof win.show === 'function') win.show();
    if (typeof win.focus === 'function') win.focus();
    return;
  }
}

function showNewMailNotification(account, messages, options) {
  const notifier =
    options && typeof options.notifyNewMail === 'function' ? options.notifyNewMail : injectedNotifier;
  if (notifier) {
    notifier(account, messages);
    return;
  }
  mailNotifications.showMailNotification(account, messages, {
    onClick: openWindow || focusExistingWindow,
  });
}

/**
 * Show calendar reminders that are due from the cached events of all connected
 * accounts. Each event occurrence is shown once, even after a restart.
 * Shown reminder keys are saved per account. Returns the reminders that were
 * due in this check.
 */
async function checkCalendarRemindersInternal(options, isActive) {
  const opts = options && typeof options === 'object' ? options : {};
  const alive = typeof isActive === 'function' ? isActive : () => true;
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const notifier =
    typeof opts.notifyCalendarReminder === 'function'
      ? opts.notifyCalendarReminder
      : injectedCalendarNotifier;
  const accounts = Array.isArray(opts.accounts) ? opts.accounts : store.listAccounts();
  const persist = !(opts.notifiedKeys instanceof Set);
  const notifiedKeys = persist ? calendarNotifiedKeys : opts.notifiedKeys;
  const notifiedAccounts = calendarNotifiedAccounts;
  const entries = await calendarReminders.loadReminderEntries(accounts);
  if (!alive()) return [];
  if (persist) {
    for (const account of accounts) {
      if (!account || !account.id) continue;
      if (notifiedAccounts.has(account.id)) continue;
      const savedKeys = await calendarReminders.loadShownReminderKeys(account.id);
      if (!alive()) return [];
      for (const key of savedKeys) {
        notifiedKeys.add(key);
      }
      notifiedAccounts.add(account.id);
    }
  }
  const due = calendarReminders.collectDueReminders(entries, {
    now,
    graceMs: opts.graceMs,
    notifiedKeys,
  });
  if (persist && due.length > 0) {
    const keysByAccount = new Map();
    for (const item of due) {
      const accountId = item.account && item.account.id ? String(item.account.id) : '';
      if (!accountId) continue;
      if (!keysByAccount.has(accountId)) keysByAccount.set(accountId, []);
      keysByAccount.get(accountId).push(item.key);
    }
    for (const [accountId, keys] of keysByAccount) {
      if (!alive()) return [];
      try {
        await calendarReminders.appendShownReminderKeys(accountId, keys);
      } catch (error) {
        console.warn('Daymail could not save shown reminders:', error && error.message);
      }
    }
  }
  if (!alive()) return [];
  const settings = settingsStore.getSettings();
  for (const item of due) {
    try {
      const formatted = calendarNotifications.formatCalendarNotification(
        item.account,
        item.event,
        {
          calendarName: item.calendarName,
          now,
          dateFormat: settings.dateFormat,
          timeFormat: settings.timeFormat,
        },
      );
      if (!formatted) continue;
      if (notifier) {
        notifier(item.account, item.event, {
          calendarName: item.calendarName,
          key: item.key,
          reminderAt: item.reminderAt,
          title: formatted.title,
          body: formatted.body,
        });
      } else {
        calendarNotifications.showCalendarNotification(item.account, item.event, {
          calendarName: item.calendarName,
          now,
          dateFormat: settings.dateFormat,
          timeFormat: settings.timeFormat,
          onClick: openWindow || focusExistingWindow,
        });
      }
    } catch (error) {
      console.warn('Daymail could not show a calendar reminder:', error && error.message);
    }
  }
  return due;
}

async function checkCalendarReminders(options = {}) {
  return checkCalendarRemindersInternal(options, null);
}

function clearReminderTimer() {
  if (reminderTimer) {
    clearInterval(reminderTimer);
    reminderTimer = null;
  }
}

function runCalendarReminderCheck(options = {}) {
  if (!started || reminderCheckRunning) return;
  reminderCheckRunning = true;
  const token = sessionToken;
  checkCalendarRemindersInternal(options, () => started && token === sessionToken)
    .catch((error) => {
      console.warn('Daymail could not check calendar reminders:', error && error.message);
    })
    .finally(() => {
      if (token === sessionToken) reminderCheckRunning = false;
    });
}

function startReminderTimer() {
  clearReminderTimer();
  if (!started) return;
  reminderTimer = setInterval(() => {
    if (!started) return;
    runCalendarReminderCheck({});
  }, reminderIntervalMs);
  if (reminderTimer && typeof reminderTimer.unref === 'function') reminderTimer.unref();
}

async function syncAccount(account, options = {}) {
  let updated = false;
  let newInbox = [];
  try {
    const result = await mail.syncMailFor(account.id);
    newInbox = result && Array.isArray(result.newInbox) ? result.newInbox : [];
    updated = true;
  } catch (error) {
    console.warn(`Daymail background mail sync failed for ${account.email}:`, error && error.message);
  }
  if (newInbox.length > 0) {
    try {
      await outOfOffice.processNewInbox(account.id, newInbox);
    } catch (error) {
      console.warn(
        `Daymail could not send out-of-office replies for ${account.email}:`,
        error && error.message,
      );
    }
  }
  if (account.caldav && account.caldav.url) {
    try {
      await calendar.syncCalendarFor(account.id);
      updated = true;
    } catch (error) {
      console.warn(
        `Daymail background calendar sync failed for ${account.email}:`,
        error && error.message,
      );
    }
  }
  if (account.carddav && account.carddav.url) {
    try {
      await contacts.syncContactsFor(account.id);
      updated = true;
    } catch (error) {
      console.warn(
        `Daymail background address book sync failed for ${account.email}:`,
        error && error.message,
      );
    }
  }
  const stillConnected = store.getPublicAccount(account.id);
  if (newInbox.length > 0 && stillConnected) {
    if (onNewMail) onNewMail();
    try {
      showNewMailNotification(stillConnected, newInbox, options);
    } catch (error) {
      console.warn('Daymail could not show a new mail notification:', error && error.message);
    }
  }
  if (updated && stillConnected) notify(account.id);
}

/**
 * Sync every saved account once, one after another. Errors stay in the log so a
 * server that is offline does not show a toast every minute. The active account
 * still shows errors when the user presses sync.
 */
async function runOnce(options = {}) {
  if (running) return;
  running = true;
  try {
    for (const account of store.listAccounts()) {
      await syncAccount(account, options);
    }
  } catch (error) {
    console.warn('Daymail background sync stopped early:', error && error.message);
  } finally {
    running = false;
  }
}

function enqueueLiveSync(accountId) {
  if (!started || !accountId) return;
  pendingLiveAccountIds.add(accountId);
  if (liveQueueRunning) return;
  liveQueueRunning = true;
  const token = sessionToken;
  void (async () => {
    try {
      while (started && token === sessionToken && pendingLiveAccountIds.size > 0) {
        const nextId = pendingLiveAccountIds.values().next().value;
        pendingLiveAccountIds.delete(nextId);
        const account = store.getPublicAccount(nextId);
        if (!account) continue;
        await syncAccount(account, {});
      }
    } finally {
      if (token === sessionToken) {
        liveQueueRunning = false;
        if (started && pendingLiveAccountIds.size > 0) {
          enqueueLiveSync(pendingLiveAccountIds.values().next().value);
        }
      }
    }
  })().catch((error) => {
    console.warn('Daymail could not sync new mail:', error && error.message);
  });
}

function setWatcherState(state) {
  if (!started || !state || !state.accountId) return;
  liveStates.set(state.accountId, state);
}

function stopWatcherFor(accountId) {
  const watcher = liveWatchers.get(accountId);
  if (watcher) {
    watcher.stop();
    liveWatchers.delete(accountId);
  }
  liveStates.delete(accountId);
}

function startWatcherFor(account) {
  if (!started || liveWatchers.has(account.id)) return;
  liveStates.set(account.id, {
    accountId: account.id,
    connected: false,
    supported: true,
    reconnecting: false,
  });
  const watcher = startInboxWatcher(account, {
    resolveAccount: () => store.getFullAccount(account.id),
    onNewMail: (event) => enqueueLiveSync((event && event.accountId) || account.id),
    onState: setWatcherState,
  });
  liveWatchers.set(account.id, watcher);
}

function reconcileWatchers() {
  if (!started) return;
  const settings = settingsStore.getSettings();
  if (!settings.instantMail) {
    for (const id of [...liveWatchers.keys()]) stopWatcherFor(id);
    return;
  }
  let accounts;
  try {
    accounts = store.listAccounts();
  } catch (error) {
    // Keep the current watchers. The next account or settings change tries again.
    console.warn('Daymail could not update instant mail:', error && error.message);
    return;
  }
  const currentIds = new Set(accounts.map((account) => account.id));
  for (const id of [...liveWatchers.keys()]) {
    if (!currentIds.has(id)) stopWatcherFor(id);
  }
  for (const account of accounts) {
    if (!liveWatchers.has(account.id)) startWatcherFor(account);
  }
}

function clearPollTimer() {
  pollGeneration += 1;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function schedulePoll(delayMs) {
  if (!started) return;
  if (pollTimer) clearTimeout(pollTimer);
  const generation = ++pollGeneration;
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    if (!started || generation !== pollGeneration) return;
    await runOnce();
    if (!started || generation !== pollGeneration) return;
    const settings = settingsStore.getSettings();
    if (settings.mailCheckInterval > 0) schedulePoll(settings.mailCheckInterval * 1000);
  }, delayMs);
  if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
}

function applyPollingSettings(initial) {
  const settings = settingsStore.getSettings();
  const nextIntervalMs = settings.mailCheckInterval * 1000;
  if (currentIntervalMs === nextIntervalMs) return;
  const wasActive = currentIntervalMs != null && currentIntervalMs > 0;
  currentIntervalMs = nextIntervalMs;
  clearPollTimer();
  if (nextIntervalMs > 0) {
    const delay = initial || !wasActive ? firstSyncDelayMs : nextIntervalMs;
    schedulePoll(delay);
  }
}

/**
 * Apply saved settings and account changes without a restart. The polling
 * timer changes only when the interval changes. Watchers start, stop, or
 * restart to match the connected accounts and the Instant Mail setting.
 */
function refreshBackgroundSync(options = {}) {
  if (!started) return;
  if (options && options.restartWatchers) {
    for (const id of [...liveWatchers.keys()]) stopWatcherFor(id);
  }
  applyPollingSettings(false);
  reconcileWatchers();
}

function startBackgroundSync(options = {}) {
  if (started) return;
  started = true;
  sessionToken += 1;
  firstSyncDelayMs =
    options && typeof options.firstSyncDelayMs === 'number' && options.firstSyncDelayMs >= 0
      ? options.firstSyncDelayMs
      : FIRST_SYNC_DELAY_MS;
  injectedNotifier =
    options && typeof options.notifyNewMail === 'function' ? options.notifyNewMail : null;
  injectedCalendarNotifier =
    options && typeof options.notifyCalendarReminder === 'function'
      ? options.notifyCalendarReminder
      : null;
  onMailStateChange =
    options && typeof options.onMailStateChange === 'function' ? options.onMailStateChange : null;
  onNewMail = options && typeof options.onNewMail === 'function' ? options.onNewMail : null;
  reminderIntervalMs =
    options &&
    Number.isFinite(options.calendarReminderIntervalMs) &&
    options.calendarReminderIntervalMs > 0
      ? Math.max(10, Math.floor(options.calendarReminderIntervalMs))
      : calendarReminders.REMINDER_CHECK_INTERVAL_MS;
  calendarNotifiedKeys = new Set();
  calendarNotifiedAccounts = new Set();
  reminderCheckRunning = false;
  openWindow =
    options && typeof options.onNotificationClick === 'function'
      ? options.onNotificationClick
      : null;
  currentIntervalMs = null;
  pendingLiveAccountIds.clear();
  liveQueueRunning = false;
  liveStates.clear();
  for (const id of [...liveWatchers.keys()]) stopWatcherFor(id);
  clearPollTimer();
  clearReminderTimer();
  applyPollingSettings(true);
  reconcileWatchers();
  startReminderTimer();
  runCalendarReminderCheck({});
}

function stopBackgroundSync() {
  started = false;
  sessionToken += 1;
  reminderCheckRunning = false;
  clearPollTimer();
  clearReminderTimer();
  for (const id of [...liveWatchers.keys()]) stopWatcherFor(id);
  liveWatchers.clear();
  liveStates.clear();
  pendingLiveAccountIds.clear();
  liveQueueRunning = false;
  currentIntervalMs = null;
  firstSyncDelayMs = FIRST_SYNC_DELAY_MS;
  injectedNotifier = null;
  injectedCalendarNotifier = null;
  onMailStateChange = null;
  openWindow = null;
  reminderIntervalMs = calendarReminders.REMINDER_CHECK_INTERVAL_MS;
  calendarNotifiedKeys = new Set();
  calendarNotifiedAccounts = new Set();
}

function getBackgroundSyncState() {
  const settings = settingsStore.getSettings();
  return {
    started,
    intervalMs: currentIntervalMs || 0,
    instantMail: Boolean(settings.instantMail),
    watchers: [...liveWatchers.entries()].map(([accountId, watcher]) => ({
      connected: false,
      supported: true,
      reconnecting: false,
      ...(liveStates.get(accountId) || {}),
      accountId,
      stopped: typeof watcher.isStopped === 'function' ? watcher.isStopped() : false,
    })),
  };
}

async function refreshMailAccount(accountId) {
  if (!accountId) return;
  const account = store.getPublicAccount(accountId);
  if (!account) return;
  try {
    const result = await mail.syncMailFor(accountId);
    if (result && Array.isArray(result.newInbox) && result.newInbox.length > 0) {
      try {
        await outOfOffice.processNewInbox(accountId, result.newInbox);
      } catch (error) {
        console.warn(
          `Daymail could not send out-of-office replies for ${account.email}:`,
          error && error.message,
        );
      }
    }
  } catch (error) {
    console.warn(
      `Daymail could not refresh mail for ${account.email} after a folder change:`,
      error && error.message,
    );
  }
  if (store.getPublicAccount(accountId)) notify(accountId);
}

function getInstantMailStatus() {
  const settings = settingsStore.getSettings();
  const enabled = Boolean(settings.instantMail);
  return {
    enabled,
    accounts: store.listAccounts().map((account) => {
      const watcher = liveWatchers.get(account.id);
      const state = liveStates.get(account.id) || {};
      let status = 'off';
      if (enabled) {
        if (!started || !watcher) status = 'connecting';
        else if (state.supported === false) status = 'unsupported';
        else if (state.connected) status = 'connected';
        else if (state.reconnecting) status = 'reconnecting';
        else status = 'connecting';
      }
      return {
        accountId: account.id,
        name: account.name || account.email,
        email: account.email,
        status,
      };
    }),
  };
}

module.exports = {
  startBackgroundSync,
  stopBackgroundSync,
  refreshBackgroundSync,
  runOnce,
  getBackgroundSyncState,
  getInstantMailStatus,
  refreshMailAccount,
  checkCalendarReminders,
};
