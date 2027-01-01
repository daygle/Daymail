'use strict';

const store = require('./account-store.cjs');

const REMINDER_CHECK_INTERVAL_MS = 15000;
const REMINDER_GRACE_MS = 5 * 60 * 1000;
const ALL_DAY_REMINDER_HOUR = 9;
const MAX_REMINDER_MINUTES = 30 * 24 * 60;
const MAX_TRACKED_KEYS = 5000;
const REMINDER_STATE_FILE = 'reminders.json';

function parseDateKey(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function parseClock(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function eventStartMs(event) {
  if (!event || typeof event !== 'object') return null;
  const date = parseDateKey(event.date);
  if (!date) return null;
  if (event.allDay) {
    return new Date(
      date.year,
      date.month - 1,
      date.day,
      ALL_DAY_REMINDER_HOUR,
      0,
      0,
      0,
    ).getTime();
  }
  const clock = parseClock(event.startTime);
  if (!clock) return null;
  return new Date(
    date.year,
    date.month - 1,
    date.day,
    clock.hour,
    clock.minute,
    0,
    0,
  ).getTime();
}

function reminderAtMs(event) {
  if (!event || typeof event !== 'object') return null;
  const minutes = event.reminderMinutes;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return null;
  const start = eventStartMs(event);
  if (start === null || !Number.isFinite(start)) return null;
  const cleanMinutes = Math.min(Math.round(minutes), MAX_REMINDER_MINUTES);
  return start - cleanMinutes * 60 * 1000;
}

function reminderKey(account, event) {
  const accountKey =
    account && (account.id || account.email) ? String(account.id || account.email) : '';
  const eventKey = event && (event.id || event.title) ? String(event.id || event.title) : '';
  return [
    accountKey,
    eventKey,
    event && event.calendarId ? String(event.calendarId) : '',
    event && event.date ? String(event.date) : '',
    event && event.allDay ? 'all-day' : event && event.startTime ? String(event.startTime) : '',
  ].join('|');
}

/**
 * Return reminders that should show now. A reminder is due when its time has
 * passed, it is no more than the grace window old, and it was not shown before.
 * Collected reminders are marked as shown in the given Set.
 */
function collectDueReminders(entries, options = {}) {
  const now = options && Number.isFinite(options.now) ? options.now : Date.now();
  const graceMs =
    options && Number.isFinite(options.graceMs) && options.graceMs >= 0
      ? options.graceMs
      : REMINDER_GRACE_MS;
  const notifiedKeys =
    options && options.notifiedKeys instanceof Set ? options.notifiedKeys : new Set();
  const due = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object' || !entry.account) continue;
    const calendars = Array.isArray(entry.calendars) ? entry.calendars : [];
    const events = Array.isArray(entry.events) ? entry.events : [];
    const calendarNames = new Map();
    for (const calendar of calendars) {
      if (!calendar || typeof calendar !== 'object' || typeof calendar.url !== 'string') continue;
      const name = typeof calendar.displayName === 'string' ? calendar.displayName.trim() : '';
      if (name) calendarNames.set(calendar.url, name);
    }
    for (const event of events) {
      if (!event || typeof event !== 'object') continue;
      const reminderAt = reminderAtMs(event);
      if (reminderAt === null) continue;
      if (reminderAt > now) continue;
      if (now - reminderAt > graceMs) continue;
      const key = reminderKey(entry.account, event);
      if (!key || notifiedKeys.has(key)) continue;
      notifiedKeys.add(key);
      due.push({
        account: entry.account,
        event,
        calendarName: calendarNames.get(event.calendarId) || '',
        key,
        reminderAt,
      });
    }
  }
  if (notifiedKeys.size > MAX_TRACKED_KEYS) {
    for (const oldKey of notifiedKeys) {
      notifiedKeys.delete(oldKey);
      if (notifiedKeys.size <= MAX_TRACKED_KEYS / 2) break;
    }
  }
  return due;
}

function cleanReminderKeys(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  if (out.length > MAX_TRACKED_KEYS) return out.slice(out.length - MAX_TRACKED_KEYS);
  return out;
}

/**
 * Load reminder keys that were already shown for one account. The keys live
 * in that account's cache folder so they survive Daymail restarts and are
 * removed when the account is disconnected.
 */
async function loadShownReminderKeys(accountId) {
  if (!accountId) return [];
  const saved = await store.readCacheAsync(accountId, REMINDER_STATE_FILE, null);
  if (Array.isArray(saved)) return cleanReminderKeys(saved);
  if (saved && typeof saved === 'object' && Array.isArray(saved.keys)) {
    return cleanReminderKeys(saved.keys);
  }
  return [];
}

async function saveShownReminderKeys(accountId, keys) {
  if (!accountId) return [];
  const cleaned = cleanReminderKeys(keys);
  await store.writeCacheAsync(accountId, REMINDER_STATE_FILE, { version: 1, keys: cleaned });
  return cleaned;
}

async function appendShownReminderKeys(accountId, keys) {
  if (!accountId) return [];
  const added = cleanReminderKeys(keys);
  const existing = await loadShownReminderKeys(accountId);
  const addedSet = new Set(added);
  return saveShownReminderKeys(accountId, [
    ...existing.filter((key) => !addedSet.has(key)),
    ...added,
  ]);
}

const calendarEntryCache = new Map();

async function loadReminderEntries(accounts) {
  const list = Array.isArray(accounts) ? accounts : store.listAccounts();
  const entries = [];
  const currentIds = new Set();
  for (const account of list) {
    if (!account || !account.id) continue;
    if (!account.caldav || !account.caldav.url) continue;
    currentIds.add(account.id);
    const version = await store.getCacheMtimeAsync(account.id, 'calendar.json');
    const cached = calendarEntryCache.get(account.id);
    let cache = null;
    if (version && cached && cached.version === version) {
      cache = cached.cache;
    } else {
      cache = await store.readCacheAsync(account.id, 'calendar.json', null);
      if (version && cache && typeof cache === 'object') {
        calendarEntryCache.set(account.id, { version, cache });
      } else {
        calendarEntryCache.delete(account.id);
      }
    }
    if (!cache || typeof cache !== 'object') continue;
    const events = Array.isArray(cache.events) ? cache.events : [];
    if (events.length === 0) continue;
    entries.push({
      account,
      calendars: Array.isArray(cache.calendars) ? cache.calendars : [],
      events,
    });
  }
  for (const id of calendarEntryCache.keys()) {
    if (!currentIds.has(id)) calendarEntryCache.delete(id);
  }
  return entries;
}

module.exports = {
  REMINDER_CHECK_INTERVAL_MS,
  REMINDER_GRACE_MS,
  ALL_DAY_REMINDER_HOUR,
  MAX_REMINDER_MINUTES,
  MAX_TRACKED_KEYS,
  REMINDER_STATE_FILE,
  eventStartMs,
  reminderAtMs,
  reminderKey,
  collectDueReminders,
  loadReminderEntries,
  loadShownReminderKeys,
  saveShownReminderKeys,
  appendShownReminderKeys,
};
