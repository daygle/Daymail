'use strict';

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { DAVClient } = require('tsdav');
const ICAL = require('ical.js');
const store = require('./account-store.cjs');
const oauth = require('./oauth-service.cjs');
const { resolveServerCredentials } = require('./account-config.cjs');
const { createAccountQueue } = require('./account-queue.cjs');

const PALETTE = ['#4F7DF3', '#F2643D', '#2BA88A', '#9B6BF2', '#E2A43B', '#E05B8C'];
const EXPAND_PAST_DAYS = 365;
const EXPAND_FUTURE_DAYS = 730;
// Occurrences kept per series, and a limit on the steps to reach the shown dates.
const MAX_OCCURRENCES = 3000;
const MAX_EXPANSION_STEPS = 100000;
const MAX_REMINDER_MINUTES = 30 * 24 * 60;

const exclusive = createAccountQueue();

function requireAccount(accountId) {
  const account = store.getFullAccount(accountId);
  if (!account) throw new Error('Connect an email account first.');
  if (!account.caldav || !account.caldav.url) {
    throw new Error('Add a CalDAV address in Account settings first.');
  }
  return account;
}

async function loadCalendarCache(accountId) {
  const cache = await store.readCacheAsync(accountId, 'calendar.json', null);
  if (!cache || typeof cache !== 'object') return { calendars: [], events: [] };
  if (!Array.isArray(cache.calendars)) cache.calendars = [];
  if (!Array.isArray(cache.events)) cache.events = [];
  return cache;
}

async function saveCalendarCache(accountId, cache) {
  await store.writeCacheAsync(accountId, 'calendar.json', cache);
}

// ---------------------------------------------------------------------------
// HTTP layer for tsdav (lets the account trust its own self-signed certificate)
// ---------------------------------------------------------------------------

const MAX_DAV_RESPONSE_BYTES = 25 * 1024 * 1024;

function createDavFetch(allowSelfSigned, serviceLabel = 'calendar') {
  return (url, init = {}) =>
    new Promise((resolve, reject) => {
      let target;
      try {
        target = new URL(url);
      } catch {
        reject(new Error(`The ${serviceLabel} server address is not valid.`));
        return;
      }
      const lib = target.protocol === 'https:' ? https : http;
      const headers = {};
      new Headers(init.headers || {}).forEach((value, key) => {
        headers[key] = value;
      });
      headers['user-agent'] = 'Daymail/1.0';
      const body =
        init.body == null
          ? null
          : Buffer.isBuffer(init.body)
            ? init.body
            : Buffer.from(String(init.body), 'utf8');
      if (body && !headers['content-length']) headers['content-length'] = body.length;

      const requestOptions = {
        method: init.method || 'GET',
        headers,
      };
      if (target.protocol === 'https:') {
        requestOptions.rejectUnauthorized = !allowSelfSigned;
      }
      const request = lib.request(target, requestOptions, (response) => {
        const chunks = [];
        let totalBytes = 0;
        let tooLarge = false;
        response.on('data', (chunk) => {
          if (tooLarge) return;
          totalBytes += chunk.length;
          if (totalBytes > MAX_DAV_RESPONSE_BYTES) {
            tooLarge = true;
            chunks.length = 0;
            const error = new Error(`The ${serviceLabel} server sent too much data.`);
            error.code = 'ERESPONSETOOLARGE';
            request.destroy(error);
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (tooLarge) return;
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) value.forEach((item) => responseHeaders.append(key, item));
            else if (value != null) responseHeaders.set(key, value);
          }
          const noBody =
            response.statusCode === 204 || response.statusCode === 205 || response.statusCode === 304;
          resolve(
            new Response(noBody ? null : Buffer.concat(chunks), {
              status: response.statusCode || 500,
              statusText: response.statusMessage || '',
              headers: responseHeaders,
            }),
          );
        });
        response.on('error', reject);
      });
      request.setTimeout(30000, () => {
        const error = new Error(`The ${serviceLabel} server did not answer in time.`);
        error.code = 'ETIMEDOUT';
        request.destroy(error);
      });
      request.on('error', reject);
      if (body) request.write(body);
      request.end();
    });
}

async function connectDav(account) {
  const useOAuth = account.auth === 'oauth';
  if (useOAuth && account.provider !== 'google') {
    throw new Error('Calendar is not available with Microsoft sign-in.');
  }
  const credentials = useOAuth
    ? { accessToken: await oauth.getAccessToken(account) }
    : (() => {
        const signIn = resolveServerCredentials(account, 'caldav');
        return { username: signIn.username, password: signIn.password };
      })();
  const client = new DAVClient({
    serverUrl: account.caldav.url,
    credentials,
    authMethod: useOAuth ? 'Bearer' : 'Basic',
    defaultAccountType: 'caldav',
    fetch: createDavFetch(Boolean(account.allowSelfSigned)),
  });
  try {
    await client.login();
  } catch (error) {
    const raw = String((error && error.message) || '');
    if (useOAuth && /401|403|invalid credentials|cannot find principalUrl|unauthorized|forbidden/i.test(raw)) {
      throw new Error(
        'Google Calendar did not accept the sign-in. Open Account settings and sign in again with Google. If using a custom Google Cloud project, turn on the CalDAV API.',
      );
    }
    throw error;
  }
  return client;
}

// ---------------------------------------------------------------------------
// Calendar helpers
// ---------------------------------------------------------------------------

function fallbackColor(seed) {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

function normalizeColor(value, seed) {
  if (typeof value === 'string') {
    const match = value.trim().match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
    if (match) return `#${match[1].toUpperCase()}`;
  }
  return fallbackColor(seed || 'daymail');
}

function calendarName(calendar) {
  const name = calendar.displayName && String(calendar.displayName).trim();
  if (name) return name;
  try {
    const path = new URL(calendar.url).pathname.replace(/\/+$/, '');
    const tail = decodeURIComponent(path.split('/').pop() || '');
    if (tail) return tail;
  } catch {
    // Fall through to the generic name.
  }
  return 'Calendar';
}

function toStoredCalendar(calendar) {
  return {
    url: calendar.url,
    displayName: calendar.displayName || '',
    calendarColor: calendar.calendarColor || '',
    ctag: calendar.ctag || '',
    syncToken: calendar.syncToken || '',
    components: Array.isArray(calendar.components) ? calendar.components : [],
    timezone: calendar.timezone || '',
    description: calendar.description || '',
    reports: Array.isArray(calendar.reports) ? calendar.reports : [],
  };
}

function toUiCalendar(stored) {
  return {
    id: stored.url,
    name: calendarName(stored),
    color: normalizeColor(stored.calendarColor, stored.url),
  };
}

async function listVeventCalendars(client) {
  const calendars = await client.fetchCalendars();
  return (calendars || []).filter((calendar) => {
    if (!calendar || !calendar.url) return false;
    const components = Array.isArray(calendar.components) ? calendar.components : [];
    if (components.length === 0) return true;
    return components.some((component) => String(component).toUpperCase() === 'VEVENT');
  });
}

// ---------------------------------------------------------------------------
// iCalendar parsing
// ---------------------------------------------------------------------------

function pad(value, length = 2) {
  return String(value).padStart(length, '0');
}

function timeKey(time) {
  try {
    return String(time.toJSDate().getTime());
  } catch {
    return `${time.year}-${time.month}-${time.day}-${time.hour}-${time.minute}`;
  }
}

function dateStringFromTime(time) {
  return `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
}

function addMinutesToClock(time, minutes) {
  const [hour, minute] = String(time || '00:00').split(':').map(Number);
  const total = Math.min(23 * 60 + 59, (hour || 0) * 60 + (minute || 0) + minutes);
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

function isSameLocalDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Turn event times into the values the calendar shows. A timed event that ends
 * on a later day shows 23:59 as its end, so this value must not be saved back
 * without checking keptTimes first.
 */
function timingFromTimes(start, end) {
  if (start.isDate) {
    const date = dateStringFromTime(start);
    let endDate = date;
    if (end && end.isDate) {
      const startUtc = Date.UTC(start.year, start.month - 1, start.day);
      const endUtc = Date.UTC(end.year, end.month - 1, end.day);
      if (Number.isFinite(startUtc) && Number.isFinite(endUtc) && endUtc > startUtc) {
        const last = new Date(endUtc - 86400000);
        endDate = `${pad(last.getUTCFullYear(), 4)}-${pad(last.getUTCMonth() + 1)}-${pad(last.getUTCDate())}`;
      }
    }
    return { date, endDate, startTime: '', endTime: '', allDay: true };
  }
  const startJs = start.toJSDate();
  let endJs = end && !end.isDate ? end.toJSDate() : new Date(startJs.getTime() + 60 * 60 * 1000);
  if (Number.isNaN(endJs.getTime()) || endJs.getTime() <= startJs.getTime()) {
    endJs = new Date(startJs.getTime() + 60 * 60 * 1000);
  }
  const date = `${startJs.getFullYear()}-${pad(startJs.getMonth() + 1)}-${pad(startJs.getDate())}`;
  const startTime = `${pad(startJs.getHours())}:${pad(startJs.getMinutes())}`;
  let endTime = isSameLocalDay(startJs, endJs) ? `${pad(endJs.getHours())}:${pad(endJs.getMinutes())}` : '23:59';
  if (endTime <= startTime) endTime = addMinutesToClock(startTime, 30);
  return { date, startTime, endTime, allDay: false };
}

function cleanGuest(value) {
  const email = String(value || '').replace(/^mailto:/i, '').trim();
  return email.includes('@') ? email : '';
}

/** The email address of an ATTENDEE, or an empty string for other addresses. */
function attendeeEmail(property) {
  try {
    return cleanGuest(property.getFirstValue());
  } catch {
    return '';
  }
}

function eventGuests(event) {
  const guests = event.component.getAllProperties('attendee').map(attendeeEmail);
  return [...new Set(guests.filter(Boolean))];
}

function reminderMinutesFromComponent(component) {
  if (!component || typeof component.getAllSubcomponents !== 'function') return null;
  let alarms = [];
  try {
    alarms = component.getAllSubcomponents('valarm') || [];
  } catch {
    alarms = [];
  }
  for (const alarm of alarms) {
    let action = '';
    try {
      action = String(alarm.getFirstPropertyValue('action') || '').trim().toUpperCase();
    } catch {
      action = '';
    }
    if (action && action !== 'DISPLAY') continue;
    let trigger = null;
    try {
      trigger = alarm.getFirstProperty('trigger');
    } catch {
      trigger = null;
    }
    if (!trigger) continue;
    try {
      const related = trigger.getParameter('related');
      if (related && String(related).trim().toUpperCase() === 'END') continue;
    } catch {
      // A missing RELATED parameter means the start time.
    }
    let value = null;
    try {
      value = trigger.getFirstValue();
    } catch {
      value = null;
    }
    if (!value || typeof value !== 'object' || typeof value.toSeconds !== 'function') continue;
    let seconds = NaN;
    try {
      seconds = value.toSeconds();
    } catch {
      seconds = NaN;
    }
    if (!Number.isFinite(seconds) || seconds > 0) continue;
    const minutes = Math.round(-seconds / 60);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_REMINDER_MINUTES) continue;
    return minutes === 0 ? 0 : minutes;
  }
  return null;
}

function baseEventFromIcal(event, calendarId, id, recurring = false) {
  let end = null;
  try {
    end = event.endDate;
  } catch {
    end = null;
  }
  const timing = timingFromTimes(event.startDate, end);
  return {
    id,
    title: event.summary || '(no title)',
    ...timing,
    calendarId,
    location: event.location || '',
    notes: event.description || '',
    guests: eventGuests(event),
    reminderMinutes: reminderMinutesFromComponent(event.component),
    ...(recurring ? { recurring: true } : {}),
  };
}

function collectExdates(component) {
  const set = new Set();
  for (const property of component.getAllProperties('exdate')) {
    let values = [];
    try {
      values = property.getValues() || [];
    } catch {
      values = [];
    }
    for (const value of values) {
      if (value && typeof value.toJSDate === 'function') set.add(timeKey(value));
    }
  }
  return set;
}

function parseCalendarObject(object, calendarId) {
  const data = String(object.data || '');
  if (!data.trim()) return [];
  let vcal;
  try {
    vcal = new ICAL.Component(ICAL.parse(data));
  } catch (error) {
    console.warn('Daymail skipped an invalid calendar object:', error.message);
    return [];
  }
  if (String(vcal.name).toLowerCase() !== 'vcalendar') return [];
  const vevents = vcal.getAllSubcomponents('vevent');
  if (vevents.length === 0) return [];

  const masters = [];
  const overrides = new Map();
  for (const component of vevents) {
    let event;
    try {
      event = new ICAL.Event(component);
    } catch {
      continue;
    }
    if (!event.uid) event.uid = crypto.randomUUID();
    if (event.recurrenceId) {
      if (!overrides.has(event.uid)) overrides.set(event.uid, []);
      overrides.get(event.uid).push(event);
    } else {
      masters.push(event);
    }
  }

  const now = Date.now();
  const windowStart = now - EXPAND_PAST_DAYS * 86400000;
  const windowEnd = now + EXPAND_FUTURE_DAYS * 86400000;
  const resourceUrl = object.url;
  const out = [];
  const masterUids = new Set();

  for (const master of masters) {
    masterUids.add(master.uid);
    const exceptions = overrides.get(master.uid) || [];
    const exceptionKeys = new Set(exceptions.map((item) => timeKey(item.recurrenceId)));
    let recurring = false;
    try {
      recurring = master.isRecurring();
    } catch {
      recurring = false;
    }

    if (recurring) {
      const exdates = collectExdates(master.component);
      let expansion = null;
      try {
        expansion = new ICAL.RecurExpansion({
          component: master.component,
          dtstart: master.startDate,
        });
      } catch (error) {
        console.warn('Daymail could not read a repeating event:', error.message);
      }
      if (expansion) {
        let steps = 0;
        let shown = 0;
        let occurrence = null;
        try {
          while ((occurrence = expansion.next())) {
            steps += 1;
            if (steps > MAX_EXPANSION_STEPS) break;
            let ms = NaN;
            try {
              ms = occurrence.toJSDate().getTime();
            } catch {
              ms = NaN;
            }
            if (!Number.isFinite(ms)) continue;
            if (ms > windowEnd + 86400000) break;
            if (ms < windowStart - 86400000) continue;
            const key = timeKey(occurrence);
            if (exceptionKeys.has(key) || exdates.has(key)) continue;
            shown += 1;
            if (shown > MAX_OCCURRENCES) break;
            const fallbackDuration = occurrence.isDate
              ? ICAL.Duration.fromSeconds(86400)
              : ICAL.Duration.fromSeconds(3600);
            const end = occurrence.clone();
            try {
              end.addDuration(master.duration || fallbackDuration);
            } catch {
              end.addDuration(fallbackDuration);
            }
            out.push(
              baseEventFromIcal(
                { startDate: occurrence, endDate: end, summary: master.summary, location: master.location, description: master.description, component: master.component },
                calendarId,
                `${resourceUrl}#o${ms}`,
                true,
              ),
            );
          }
        } catch (error) {
          console.warn('Daymail stopped expanding a repeating event:', error.message);
        }
      }
    } else {
      out.push(baseEventFromIcal(master, calendarId, resourceUrl));
    }

    for (const exception of exceptions) {
      const key = timeKey(exception.recurrenceId);
      out.push(baseEventFromIcal(exception, calendarId, `${resourceUrl}#r${key}`, true));
    }
  }

  for (const [uid, exceptions] of overrides) {
    if (masterUids.has(uid)) continue;
    for (const exception of exceptions) {
      const key = timeKey(exception.recurrenceId);
      out.push(baseEventFromIcal(exception, calendarId, `${resourceUrl}#r${key}`));
    }
  }

  return out;
}

function sortEvents(events) {
  return [...events].sort((a, b) => {
    const left = `${a.date} ${a.allDay ? '00:00' : a.startTime}`;
    const right = `${b.date} ${b.allDay ? '00:00' : b.startTime}`;
    return left.localeCompare(right);
  });
}

// Servers choose the names of event files. The library default skips every name
// that has no ".ics" in it.
const isEventResource = (url) => Boolean(url) && !url.endsWith('/');

async function fetchCalendarEvents(client, storedCalendar) {
  const objects = await client.fetchCalendarObjects({
    calendar: storedCalendar,
    urlFilter: isEventResource,
  });
  const events = [];
  for (const object of objects || []) {
    if (!object || !object.url || typeof object.data !== 'string') continue;
    events.push(...parseCalendarObject(object, storedCalendar.url));
  }
  return events;
}

async function fetchSingleObject(client, calendar, resourceUrl) {
  let objects = [];
  try {
    objects = await client.fetchCalendarObjects({
      calendar,
      objectUrls: [resourceUrl],
      urlFilter: isEventResource,
    });
  } catch {
    objects = await client.fetchCalendarObjects({ calendar, urlFilter: isEventResource });
  }
  return (objects || []).find((object) => object.url === resourceUrl) || null;
}

// ---------------------------------------------------------------------------
// iCalendar writing
// ---------------------------------------------------------------------------

function parseIsoDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error('Choose a valid date for the event.');
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function parseClock(value) {
  const match = String(value || '00:00').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return { hour: 0, minute: 0 };
  return {
    hour: Math.min(23, Number(match[1])),
    minute: Math.min(59, Number(match[2])),
  };
}

function floatingTime(year, month, day, hour, minute) {
  return new ICAL.Time({
    year,
    month,
    day,
    hour: hour || 0,
    minute: minute || 0,
    second: 0,
    isDate: false,
  });
}

function uiToIcalTime(dateValue, clockValue, allDay, templateStart) {
  const { year, month, day } = parseIsoDate(dateValue);
  if (allDay) {
    return new ICAL.Time({ year, month, day, isDate: true });
  }
  const { hour, minute } = parseClock(clockValue);
  const js = new Date(year, month - 1, day, hour, minute, 0, 0);
  const utc = ICAL.Time.fromJSDate(js, true);
  const zone = templateStart && !templateStart.isDate ? templateStart.zone : null;
  const tzid = zone && zone.tzid;
  if (templateStart && !templateStart.isDate) {
    if (tzid && tzid !== 'UTC' && tzid !== 'floating') {
      return utc.convertToZone(zone);
    }
    if (!tzid || tzid === 'floating') {
      return floatingTime(year, month, day, hour, minute);
    }
  }
  return utc;
}

function setTimeProperty(component, name, time) {
  const existing = component.getFirstProperty(name);
  const zone = time.zone;
  const tzid = !time.isDate && zone && zone.tzid;
  if (existing) {
    existing.setValue(time);
    if (tzid && tzid !== 'UTC' && tzid !== 'floating') existing.setParameter('tzid', tzid);
    else existing.removeParameter('tzid');
    return;
  }
  const property = new ICAL.Property(name, null, 'vevent');
  property.setValue(time);
  if (tzid && tzid !== 'UTC' && tzid !== 'floating') property.setParameter('tzid', tzid);
  component.addProperty(property);
}

function allDayEndTime(input) {
  let endDateValue =
    typeof input.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.endDate)
      ? input.endDate
      : input.date;
  if (endDateValue < input.date) endDateValue = input.date;
  let parsedEnd;
  try {
    parsedEnd = parseIsoDate(endDateValue);
  } catch {
    parsedEnd = parseIsoDate(input.date);
  }
  const next = new Date(Date.UTC(parsedEnd.year, parsedEnd.month - 1, parsedEnd.day + 1));
  return new ICAL.Time({
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
    isDate: true,
  });
}

function reminderMinutesFromInput(value) {
  if (value === null || value === '') return null;
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  return Math.min(minutes, MAX_REMINDER_MINUTES);
}

function applyReminder(component, value, title) {
  const minutes = reminderMinutesFromInput(value);
  // The form shows one reminder. When it did not change, keep every alarm as it
  // is, including alarms the form cannot show.
  if (minutes === reminderMinutesFromComponent(component)) return;
  for (const alarm of [...component.getAllSubcomponents('valarm')]) {
    let action = '';
    try {
      action = String(alarm.getFirstPropertyValue('action') || '').trim().toUpperCase();
    } catch {
      action = '';
    }
    if (!action || action === 'DISPLAY') component.removeSubcomponent(alarm);
  }
  if (minutes === null) return;
  const alarm = new ICAL.Component(['valarm', [], []]);
  alarm.updatePropertyWithValue('action', 'DISPLAY');
  alarm.updatePropertyWithValue('description', String(title || '').trim() || 'Reminder');
  alarm.updatePropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60));
  component.addSubcomponent(alarm);
}

/**
 * Add and remove guests. A guest who stays keeps the original ATTENDEE line with
 * the name, role, and reply. Attendees without an email address are not shown in
 * the form, so they stay too.
 */
function applyGuests(component, guests) {
  const wanted = new Map();
  for (const guest of Array.isArray(guests) ? guests : []) {
    const email = cleanGuest(guest);
    if (email) wanted.set(email.toLowerCase(), email);
  }
  const present = new Set();
  for (const property of component.getAllProperties('attendee')) {
    const key = attendeeEmail(property).toLowerCase();
    if (!key) continue;
    if (wanted.has(key)) present.add(key);
    else component.removeProperty(property);
  }
  for (const [key, email] of wanted) {
    if (!present.has(key)) component.addPropertyWithValue('attendee', `mailto:${email}`);
  }
}

function applyEventContent(component, input) {
  component.updatePropertyWithValue('summary', String(input.title || '').trim() || '(no title)');
  if (input.location && String(input.location).trim()) {
    component.updatePropertyWithValue('location', String(input.location).trim());
  } else {
    component.removeAllProperties('location');
  }
  if (input.notes && String(input.notes).trim()) {
    component.updatePropertyWithValue('description', String(input.notes).trim());
  } else {
    component.removeAllProperties('description');
  }
  applyGuests(component, input.guests);
  if (input.reminderMinutes !== undefined) {
    applyReminder(component, input.reminderMinutes, input.title);
  }
  if (!component.getFirstPropertyValue('dtstamp')) {
    component.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  }
  if (!component.getFirstPropertyValue('status')) {
    component.updatePropertyWithValue('status', 'CONFIRMED');
  }
}

function timesFromComponent(component) {
  if (!component || !component.getFirstProperty('dtstart')) return null;
  const event = new ICAL.Event(component);
  return { start: event.startDate, end: event.endDate };
}

/** The start and end of one occurrence, from its own override when it has one. */
function occurrenceTimes(master, overrideComponent, recurrenceId) {
  const own = timesFromComponent(overrideComponent);
  if (own) return own;
  const end = recurrenceId.clone();
  end.addDuration(master.duration);
  return { start: recurrenceId, end };
}

/**
 * Compare a timed edit with the times the event had before. The form cannot show
 * an end on a later day, so the saved end must come from the event itself.
 * Returns what to keep: `all` when no time changed, or `duration` when only the
 * start of an event that ends on a later day changed.
 */
function keptTimes(input, original) {
  const none = { all: false, duration: false };
  if (!original || input.allDay || original.start.isDate || !original.end || original.end.isDate) {
    return none;
  }
  const startJs = original.start.toJSDate();
  const endJs = original.end.toJSDate();
  if (!(endJs.getTime() > startJs.getTime())) return none;
  const shown = timingFromTimes(original.start, original.end);
  if (input.endTime !== shown.endTime) return none;
  return {
    all: input.date === shown.date && input.startTime === shown.startTime,
    duration: !isSameLocalDay(startJs, endJs),
  };
}

function applyEventTimes(component, input, templateStart, original) {
  const kept = keptTimes(input, original);
  let start;
  let end;
  if (kept.all) {
    ({ start, end } = original);
  } else {
    start = uiToIcalTime(input.date, input.startTime, Boolean(input.allDay), templateStart);
    if (input.allDay) {
      end = allDayEndTime(input);
    } else if (kept.duration) {
      end = start.clone();
      end.addDuration(original.end.subtractDateTz(original.start));
    } else {
      end = uiToIcalTime(input.date, input.endTime, false, templateStart);
      if (!(end.toJSDate().getTime() > start.toJSDate().getTime())) {
        end.addDuration(ICAL.Duration.fromSeconds(1800));
      }
    }
  }
  setTimeProperty(component, 'dtstart', start);
  setTimeProperty(component, 'dtend', end);
  component.removeAllProperties('duration');
}

/**
 * Write the form values to an event. `original` has the times the form was
 * filled from, when the event exists already.
 */
function applyEventFields(component, input, templateStart, original = null) {
  if (!component.getFirstPropertyValue('uid')) {
    component.updatePropertyWithValue('uid', `${crypto.randomUUID()}@daymail`);
  }
  applyEventTimes(component, input, templateStart, original);
  applyEventContent(component, input);
}

function wallClockMs(time) {
  return Date.UTC(
    time.year,
    time.month - 1,
    time.day,
    time.hour || 0,
    time.minute || 0,
    time.second || 0,
  );
}

function timeFromWallClockMs(template, ms) {
  const date = new Date(ms);
  return new ICAL.Time(
    {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      isDate: false,
    },
    template.zone,
  );
}

function recurrenceIdFromMs(ms, masterStart) {
  const js = new Date(ms);
  if (masterStart.isDate) {
    return new ICAL.Time({
      year: js.getFullYear(),
      month: js.getMonth() + 1,
      day: js.getDate(),
      isDate: true,
    });
  }
  const zone = masterStart.zone;
  const tzid = zone && zone.tzid;
  if (tzid && tzid !== 'UTC' && tzid !== 'floating') {
    return ICAL.Time.fromJSDate(js, true).convertToZone(zone);
  }
  if (tzid === 'UTC') return ICAL.Time.fromJSDate(js, true);
  return floatingTime(
    js.getFullYear(),
    js.getMonth() + 1,
    js.getDate(),
    js.getHours(),
    js.getMinutes(),
  );
}

function addRecurrenceIdProperty(component, recurrenceId) {
  const property = new ICAL.Property('recurrence-id', null, 'vevent');
  property.setValue(recurrenceId);
  const tzid = !recurrenceId.isDate && recurrenceId.zone && recurrenceId.zone.tzid;
  if (tzid && tzid !== 'UTC' && tzid !== 'floating') property.setParameter('tzid', tzid);
  component.addProperty(property);
}

function addExdate(component, time) {
  const property = new ICAL.Property('exdate', null, 'vevent');
  property.setValue(time);
  const tzid = !time.isDate && time.zone && time.zone.tzid;
  if (tzid && tzid !== 'UTC' && tzid !== 'floating') property.setParameter('tzid', tzid);
  component.addProperty(property);
}

function parseEventId(id) {
  if (typeof id !== 'string' || !id.includes('#')) {
    return { resourceUrl: id || null, kind: null, key: null };
  }
  const index = id.lastIndexOf('#');
  const resourceUrl = id.slice(0, index);
  const token = id.slice(index + 1);
  if (token.startsWith('o')) return { resourceUrl, kind: 'o', key: token.slice(1) };
  if (token.startsWith('r')) return { resourceUrl, kind: 'r', key: token.slice(1) };
  return { resourceUrl: id, kind: null, key: null };
}

function findOverrideComponent(components, masterComponent, key) {
  return (
    components.find((component) => {
      if (component === masterComponent) return false;
      try {
        const candidate = new ICAL.Event(component);
        return Boolean(candidate.recurrenceId && timeKey(candidate.recurrenceId) === key);
      } catch {
        return false;
      }
    }) || null
  );
}

/**
 * Apply an edit to the whole repeating series. The clicked occurrence is used to
 * find the series anchor. If its date or time changed, the series shifts by the
 * same amount so the repeat pattern stays the same. Existing exceptions keep
 * their own times and get the new title, notes, location, and guests.
 */
function applySeriesEdit(components, masterComponent, master, input, parsedId) {
  const recurrenceId = occurrenceRecurrenceId(master, parsedId);
  const key = parsedId.kind === 'r' ? parsedId.key : timeKey(recurrenceId);
  const existingOverride = findOverrideComponent(components, masterComponent, key);
  const original = occurrenceTimes(master, existingOverride, recurrenceId);
  const originalStart = original.start;
  const inputAllDay = Boolean(input.allDay);
  let seriesInput = { ...input };

  if (inputAllDay !== Boolean(originalStart.isDate)) {
    // Changing between an all-day event and a timed event starts a new series shape.
    applyEventFields(masterComponent, seriesInput, master.startDate);
  } else if (inputAllDay) {
    let deltaDays = 0;
    try {
      const inputStart = parseIsoDate(input.date);
      const originalDate = parseIsoDate(dateStringFromTime(originalStart));
      deltaDays = Math.round(
        (Date.UTC(inputStart.year, inputStart.month - 1, inputStart.day) -
          Date.UTC(originalDate.year, originalDate.month - 1, originalDate.day)) /
          86400000,
      );
    } catch {
      deltaDays = 0;
    }
    let spanDays = 0;
    try {
      const startDate = parseIsoDate(input.date);
      const rawEnd =
        typeof input.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.endDate)
          ? input.endDate
          : input.date;
      const endDate = parseIsoDate(rawEnd >= input.date ? rawEnd : input.date);
      spanDays = Math.max(
        0,
        Math.round(
          (Date.UTC(endDate.year, endDate.month - 1, endDate.day) -
            Date.UTC(startDate.year, startDate.month - 1, startDate.day)) /
            86400000,
        ),
      );
    } catch {
      spanDays = 0;
    }
    const masterStartUtc =
      Date.UTC(master.startDate.year, master.startDate.month - 1, master.startDate.day) +
      deltaDays * 86400000;
    const newStart = new Date(masterStartUtc);
    const newEnd = new Date(masterStartUtc + spanDays * 86400000);
    const formatUtcDate = (js) =>
      `${pad(js.getUTCFullYear(), 4)}-${pad(js.getUTCMonth() + 1)}-${pad(js.getUTCDate())}`;
    seriesInput = {
      ...input,
      allDay: true,
      date: formatUtcDate(newStart),
      endDate: formatUtcDate(newEnd),
      startTime: '',
      endTime: '',
    };
    applyEventFields(masterComponent, seriesInput, master.startDate);
  } else if (master.startDate.isDate) {
    // A timed override on an all-day master starts a new timed series shape.
    applyEventFields(masterComponent, seriesInput, master.startDate);
  } else if (keptTimes(input, original).all) {
    applyEventContent(masterComponent, input);
  } else {
    // Shift calendar days and wall-clock minutes in the series time zone. Using
    // absolute milliseconds here would add or remove an hour when the shifted
    // series crosses a daylight-saving change, so future occurrences would drift.
    let deltaMs = 0;
    let durationMs = 3600000;
    try {
      const originalSeriesStart = recurrenceIdFromMs(
        originalStart.toJSDate().getTime(),
        master.startDate,
      );
      const inputStart = uiToIcalTime(input.date, input.startTime, false, master.startDate);
      const inputEnd = uiToIcalTime(input.date, input.endTime, false, master.startDate);
      const deltaValue = wallClockMs(inputStart) - wallClockMs(originalSeriesStart);
      if (Number.isFinite(deltaValue)) deltaMs = deltaValue;
      const durationValue = keptTimes(input, original).duration
        ? original.end.subtractDateTz(original.start).toSeconds() * 1000
        : wallClockMs(inputEnd) - wallClockMs(inputStart);
      if (Number.isFinite(durationValue) && durationValue > 0) durationMs = durationValue;
    } catch {
      deltaMs = 0;
      durationMs = 3600000;
    }
    if (!Number.isFinite(deltaMs)) deltaMs = 0;
    if (!Number.isFinite(durationMs) || durationMs <= 0) durationMs = 3600000;
    const masterWallMs = wallClockMs(master.startDate);
    if (Number.isFinite(masterWallMs)) {
      const newStart = timeFromWallClockMs(master.startDate, masterWallMs + deltaMs);
      const newEnd = timeFromWallClockMs(master.startDate, masterWallMs + deltaMs + durationMs);
      setTimeProperty(masterComponent, 'dtstart', newStart);
      setTimeProperty(masterComponent, 'dtend', newEnd);
      masterComponent.removeAllProperties('duration');
    }
    applyEventContent(masterComponent, input);
  }

  for (const component of components) {
    if (component === masterComponent) continue;
    try {
      const candidate = new ICAL.Event(component);
      if (!candidate.recurrenceId) continue;
    } catch {
      continue;
    }
    applyEventContent(component, input);
  }
}

function occurrenceRecurrenceId(master, parsedId) {
  const occurrenceMs = Number(parsedId.key);
  if (!Number.isFinite(occurrenceMs)) throw new Error('This repeating event is not valid.');
  return recurrenceIdFromMs(occurrenceMs, master.startDate);
}

/** Take one occurrence out of a series: drop its override and add an EXDATE. */
function excludeOccurrence(vcal, masterComponent, recurrenceId) {
  const key = timeKey(recurrenceId);
  const components = vcal.getAllSubcomponents('vevent');
  const override = findOverrideComponent(components, masterComponent, key);
  if (override) vcal.removeSubcomponent(override);
  if (!collectExdates(masterComponent).has(key)) addExdate(masterComponent, recurrenceId);
}

/** Add an override for one occurrence, as a copy of the series it belongs to. */
function addOverride(vcal, masterComponent, recurrenceId) {
  const override = new ICAL.Component(structuredClone(masterComponent.toJSON()));
  for (const name of ['rrule', 'rdate', 'exrule', 'exdate']) override.removeAllProperties(name);
  addRecurrenceIdProperty(override, recurrenceId);
  override.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  // Add it first: times in a named zone need the zone definitions of the file.
  vcal.addSubcomponent(override);
  return override;
}

function findCalendarForResource(calendars, resourceUrl) {
  let match = null;
  for (const calendar of calendars) {
    if (resourceUrl.startsWith(calendar.url)) {
      if (!match || calendar.url.length > match.url.length) match = calendar;
    }
  }
  return match;
}

function isOkStatus(status) {
  const code = Number.parseInt(String(status || ''), 10);
  return Number.isFinite(code) && code >= 200 && code < 300;
}

function responseOk(response) {
  if (!response) return false;
  if (typeof response.ok === 'boolean') return response.ok;
  return isOkStatus(response.status);
}

// ---------------------------------------------------------------------------
// Public operations
// ---------------------------------------------------------------------------

function normalizedDavUrl(value, base) {
  try {
    const parsed = new URL(String(value || ''), base);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return String(value || '').replace(/\/+$/, '');
  }
}

function eventResourceUrl(event) {
  const id = String((event && event.id) || '');
  const hash = id.indexOf('#');
  return hash >= 0 ? id.slice(0, hash) : id;
}

function syncTokenFromResponse(response) {
  const raw = response && response.raw;
  const multistatus = raw && typeof raw === 'object' ? raw.multistatus : null;
  const node = multistatus && multistatus.syncToken;
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  const text = node && typeof node === 'object' ? node._cdata ?? node._text ?? '' : '';
  return typeof text === 'string' ? text : '';
}

function parseSyncCollectionResponses(responses, collectionUrl) {
  const collectionKey = normalizedDavUrl(collectionUrl, collectionUrl);
  const changed = [];
  const deleted = [];
  let syncToken = '';
  for (const response of responses || []) {
    if (!response) continue;
    const token = syncTokenFromResponse(response);
    if (token) syncToken = token;
    const href =
      typeof response.href === 'string' && response.href.trim()
        ? new URL(response.href, collectionUrl).href
        : '';
    const isObject = Boolean(href) && normalizedDavUrl(href, collectionUrl) !== collectionKey;
    const status = Number(response.status || 0);
    if (isObject && status === 404) {
      deleted.push(href);
      continue;
    }
    // tsdav returns a failed request as one entry for the collection itself.
    // Without this check it would look like "nothing changed".
    if (status >= 400 || !(response.raw && response.raw.multistatus)) {
      throw new Error('The server refused the change list.');
    }
    if (isObject) changed.push(href);
  }
  return { changed, deleted, syncToken };
}

async function syncCalendarChanges(client, storedCalendar, previousCalendar, previousEvents) {
  const responses = await client.syncCollection({
    url: storedCalendar.url,
    props: { 'd:getetag': {} },
    syncLevel: 1,
    syncToken: previousCalendar.syncToken,
  });
  const { changed, deleted, syncToken } = parseSyncCollectionResponses(responses, storedCalendar.url);
  const replaced = new Set([...changed, ...deleted].map((url) => normalizedDavUrl(url, storedCalendar.url)));
  const kept = (previousEvents || []).filter(
    (event) => !replaced.has(normalizedDavUrl(eventResourceUrl(event), storedCalendar.url)),
  );
  const added = [];
  if (changed.length > 0) {
    const objects = await client.fetchCalendarObjects({
      calendar: storedCalendar,
      objectUrls: changed,
      urlFilter: isEventResource,
    });
    for (const object of objects || []) {
      if (!object || !object.url || typeof object.data !== 'string') continue;
      added.push(...parseCalendarObject(object, storedCalendar.url));
    }
  }
  return {
    events: [...kept, ...added],
    syncToken: syncToken || previousCalendar.syncToken || '',
  };
}

async function syncCalendarUnlocked(account) {
  if (!account.caldav || !account.caldav.url) return { calendars: [], events: [], warnings: [] };
  const previousCache = await loadCalendarCache(account.id);
  const previousCalendars = new Map(
    previousCache.calendars.filter((calendar) => calendar && calendar.url).map((calendar) => [calendar.url, calendar]),
  );
  const client = await connectDav(account);
  const rawCalendars = await listVeventCalendars(client);
  const stored = rawCalendars.map(toStoredCalendar);
  const calendars = stored.map(toUiCalendar);
  const events = [];
  const nextStored = [];
  const warnings = [];
  let failures = 0;
  let firstError = null;
  for (let index = 0; index < stored.length; index += 1) {
    const calendar = stored[index];
    const previous = previousCalendars.get(calendar.url);
    const previousEvents = previousCache.events.filter(
      (event) => event && event.calendarId === calendar.url,
    );
    let calendarEvents = null;
    const nextCalendar = {
      ...calendar,
      syncToken: calendar.syncToken || (previous && previous.syncToken) || '',
    };
    if (previous && calendar.ctag && previous.ctag && calendar.ctag === previous.ctag) {
      calendarEvents = previousEvents;
    } else if (
      previous &&
      // Without a token the server lists what exists, not what was deleted.
      previous.syncToken &&
      Array.isArray(calendar.reports) &&
      calendar.reports.includes('syncCollection')
    ) {
      try {
        const delta = await syncCalendarChanges(client, calendar, previous, previousEvents);
        calendarEvents = delta.events;
        nextCalendar.syncToken = delta.syncToken;
      } catch (error) {
        nextCalendar.syncToken = '';
        console.warn(
          `Daymail will reload calendar ${calendars[index].name} after an incremental sync error:`,
          error.message,
        );
      }
    }
    try {
      if (calendarEvents === null) {
        calendarEvents = await fetchCalendarEvents(client, calendar);
      }
      events.push(...calendarEvents);
      nextStored.push(nextCalendar);
    } catch (error) {
      failures += 1;
      if (!firstError) firstError = error;
      warnings.push(`Could not load “${calendars[index].name}”: ${error.message || 'unknown error'}`);
      console.warn(`Daymail could not load calendar ${calendars[index].name}:`, error.message);
      if (previous) {
        // Keep the old version too, so the next sync tries this calendar again.
        events.push(...previousEvents);
        nextStored.push(previous);
      }
    }
  }
  if (stored.length > 0 && failures === stored.length && firstError) throw firstError;
  await saveCalendarCache(account.id, { calendars: nextStored, events });
  return { calendars, events: sortEvents(events), warnings };
}

async function getCachedCalendar(accountId) {
  const cache = await loadCalendarCache(accountId || store.getActiveId());
  return {
    calendars: cache.calendars.map(toUiCalendar),
    events: cache.events,
  };
}

async function createEventObject(client, calendar, input, original = null) {
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  vcal.updatePropertyWithValue('prodid', '-//Daymail//EN');
  vcal.updatePropertyWithValue('version', '2.0');
  vcal.updatePropertyWithValue('calscale', 'GREGORIAN');
  const component = new ICAL.Component(['vevent', [], []]);
  component.updatePropertyWithValue('uid', `${crypto.randomUUID()}@daymail`);
  component.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  component.updatePropertyWithValue('status', 'CONFIRMED');
  applyEventFields(component, input, null, original);
  vcal.addSubcomponent(component);
  const filename = `${crypto.randomUUID()}.ics`;
  const response = await client.createCalendarObject({
    calendar,
    iCalString: vcal.toString(),
    filename,
  });
  if (!responseOk(response)) {
    throw new Error(
      `The calendar server refused to save the event${response ? ` (status ${response.status})` : ''}.`,
    );
  }
}

/**
 * Combine a fresh calendar list with the cached one. Only calendars whose events
 * were just loaded get the new version. The others keep the cached version, so
 * the next sync still loads changes made elsewhere.
 */
function mergeCalendarVersions(freshCalendars, cachedCalendars, loadedUrls) {
  const cached = new Map(cachedCalendars.map((calendar) => [calendar.url, calendar]));
  return freshCalendars.map((calendar) => {
    if (loadedUrls.includes(calendar.url)) return calendar;
    const { ctag = '', syncToken = '' } = cached.get(calendar.url) || {};
    return { ...calendar, ctag, syncToken };
  });
}

/** Reload the calendars an edit changed and save them to the cache. */
async function refreshAfterChange(client, calendars, affectedUrls, accountId) {
  let freshCalendars = null;
  try {
    freshCalendars = (await listVeventCalendars(client)).map(toStoredCalendar);
  } catch (error) {
    console.warn('Daymail could not refresh calendar versions:', error.message);
  }
  const source = freshCalendars || calendars;
  const events = [];
  for (const calendar of source.filter((item) => affectedUrls.includes(item.url))) {
    events.push(...(await fetchCalendarEvents(client, calendar)));
  }
  const cache = await loadCalendarCache(accountId);
  const remaining = cache.events.filter((event) => !affectedUrls.includes(event.calendarId));
  cache.events = sortEvents([...remaining, ...events]);
  if (freshCalendars) {
    cache.calendars = mergeCalendarVersions(freshCalendars, cache.calendars, affectedUrls);
  }
  await saveCalendarCache(accountId, cache);
  return { events: sortEvents(events), calendarIds: affectedUrls };
}

async function saveEventUnlocked(input) {
  const event = input && typeof input === 'object' ? input : {};
  const account = requireAccount(event.accountId);
  const client = await connectDav(account);
  const rawCalendars = await listVeventCalendars(client);
  const storedAll = rawCalendars.map(toStoredCalendar);
  const targetCalendar = storedAll.find((calendar) => calendar.url === event.calendarId);
  if (!targetCalendar) throw new Error('That calendar is no longer on the server. Sync and try again.');

  const parsedId = parseEventId(event.id);
  let oldCalendar = null;
  let object = null;
  if (parsedId.resourceUrl) {
    oldCalendar = findCalendarForResource(storedAll, parsedId.resourceUrl);
    if (oldCalendar) {
      object = await fetchSingleObject(client, oldCalendar, parsedId.resourceUrl);
      if (!object) throw new Error('This event is no longer on the server. Sync and try again.');
    }
  }

  if (!object) {
    // New event (or an event id that does not exist on the server any more).
    await createEventObject(client, targetCalendar, event);
    return refreshAfterChange(client, storedAll, [targetCalendar.url], account.id);
  }

  const movingCalendar = oldCalendar.url !== targetCalendar.url;
  const scope = event.scope === 'series' ? 'series' : 'single';

  const vcal = new ICAL.Component(ICAL.parse(String(object.data)));
  const components = vcal.getAllSubcomponents('vevent');
  if (components.length === 0) throw new Error('This event is not valid on the server.');
  const masterComponent = components.find((component) => !new ICAL.Event(component).recurrenceId);
  if (!masterComponent) throw new Error('This event is not valid on the server.');
  const master = new ICAL.Event(masterComponent);
  const recurringInstance = parsedId.kind === 'o' || parsedId.kind === 'r';

  if (movingCalendar && recurringInstance && scope === 'single') {
    // Move one occurrence to another calendar: exclude it from the series and
    // create a separate event in the target calendar.
    const recurrenceId = occurrenceRecurrenceId(master, parsedId);
    const originalData = String(object.data);
    const times = occurrenceTimes(
      master,
      findOverrideComponent(components, masterComponent, timeKey(recurrenceId)),
      recurrenceId,
    );
    // The new file has no zone definitions, so the times go over in UTC.
    const originalTimes = times.start.isDate
      ? null
      : {
          start: ICAL.Time.fromJSDate(times.start.toJSDate(), true),
          end: ICAL.Time.fromJSDate(times.end.toJSDate(), true),
        };
    excludeOccurrence(vcal, masterComponent, recurrenceId);
    object.data = vcal.toString();
    const updateResponse = await client.updateCalendarObject({ calendarObject: object });
    if (!responseOk(updateResponse)) {
      throw new Error('The calendar server refused to change the repeating event.');
    }
    try {
      await createEventObject(client, targetCalendar, event, originalTimes);
    } catch (error) {
      try {
        object.data = originalData;
        await client.updateCalendarObject({ calendarObject: object });
      } catch (rollbackError) {
        console.warn(
          'Daymail could not restore the repeating event after a failed move:',
          rollbackError.message,
        );
      }
      throw error;
    }
    return refreshAfterChange(
      client,
      storedAll,
      [oldCalendar.url, targetCalendar.url],
      account.id,
    );
  }

  if (!recurringInstance) {
    const original = timesFromComponent(masterComponent);
    applyEventFields(masterComponent, event, original && original.start, original);
  } else if (scope === 'series') {
    applySeriesEdit(components, masterComponent, master, event, parsedId);
  } else if (parsedId.kind === 'o') {
    const recurrenceId = occurrenceRecurrenceId(master, parsedId);
    const override =
      findOverrideComponent(components, masterComponent, timeKey(recurrenceId)) ||
      addOverride(vcal, masterComponent, recurrenceId);
    const original = occurrenceTimes(
      master,
      components.includes(override) ? override : null,
      recurrenceId,
    );
    applyEventFields(override, event, original.start, original);
  } else {
    const override = findOverrideComponent(components, masterComponent, parsedId.key);
    if (!override) throw new Error('This event is no longer on the server. Sync and try again.');
    const original = timesFromComponent(override);
    applyEventFields(override, event, original ? original.start : master.startDate, original);
  }

  if (movingCalendar) {
    // Move a non-recurring event or a whole repeating series to another calendar:
    // create the new resource, then remove the old one.
    const filename = decodeURIComponent(String(object.url).split('/').pop() || `${crypto.randomUUID()}.ics`);
    const createResponse = await client.createCalendarObject({
      calendar: targetCalendar,
      iCalString: vcal.toString(),
      filename: filename.endsWith('.ics') ? filename : `${filename}.ics`,
    });
    if (!responseOk(createResponse)) {
      throw new Error('The calendar server refused to move the event.');
    }
    const deleteResponse = await client.deleteCalendarObject({ calendarObject: object });
    if (!responseOk(deleteResponse)) {
      throw new Error('The event was copied to the new calendar, but the old copy could not be removed.');
    }
    return refreshAfterChange(
      client,
      storedAll,
      [oldCalendar.url, targetCalendar.url],
      account.id,
    );
  }

  object.data = vcal.toString();
  const updateResponse = await client.updateCalendarObject({ calendarObject: object });
  if (!responseOk(updateResponse)) {
    throw new Error(
      `The calendar server refused to update the event${updateResponse ? ` (status ${updateResponse.status})` : ''}.`,
    );
  }
  return refreshAfterChange(client, storedAll, [targetCalendar.url], account.id);
}

async function deleteEventUnlocked({ id, scope, accountId } = {}) {
  const account = requireAccount(accountId);
  const client = await connectDav(account);
  const rawCalendars = await listVeventCalendars(client);
  const storedAll = rawCalendars.map(toStoredCalendar);
  const parsedId = parseEventId(id);
  if (!parsedId.resourceUrl) throw new Error('This event cannot be deleted here.');
  const calendar = findCalendarForResource(storedAll, parsedId.resourceUrl);
  if (!calendar) throw new Error('This event is no longer in a connected calendar.');
  const object = await fetchSingleObject(client, calendar, parsedId.resourceUrl);
  if (!object) throw new Error('This event is no longer on the server. Sync and try again.');

  if (parsedId.kind === null || scope === 'series') {
    const response = await client.deleteCalendarObject({ calendarObject: object });
    if (!responseOk(response)) throw new Error('The calendar server refused to delete the event.');
  } else if (parsedId.kind === 'o' || parsedId.kind === 'r') {
    const vcal = new ICAL.Component(ICAL.parse(String(object.data)));
    const components = vcal.getAllSubcomponents('vevent');
    const masterComponent = components.find((component) => !new ICAL.Event(component).recurrenceId);
    if (!masterComponent) throw new Error('This repeating event is not valid on the server.');
    const master = new ICAL.Event(masterComponent);
    excludeOccurrence(vcal, masterComponent, occurrenceRecurrenceId(master, parsedId));
    object.data = vcal.toString();
    const response = await client.updateCalendarObject({ calendarObject: object });
    if (!responseOk(response)) {
      throw new Error('The calendar server refused to change the repeating event.');
    }
  } else {
    throw new Error('This event cannot be deleted here.');
  }
  return refreshAfterChange(client, storedAll, [calendar.url], account.id);
}

async function createCalendarUnlocked({ name, color, accountId }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Give the calendar a name.');
  const account = requireAccount(accountId);
  const client = await connectDav(account);
  const home = client.account && client.account.homeUrl;
  if (!home) throw new Error('The calendar server did not report a calendar home folder.');
  const existing = await listVeventCalendars(client);
  const base = home.endsWith('/') ? home : `${home}/`;
  const taken = new Set(existing.map((calendar) => calendar.url));
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'calendar';
  let url = `${base}${slug}/`;
  let counter = 2;
  while (taken.has(url) && counter < 1000) {
    url = `${base}${slug}-${counter}/`;
    counter += 1;
  }
  const hex = /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? String(color).toUpperCase() : PALETTE[0];
  const responses = await client.makeCalendar({
    url,
    props: {
      'd:displayname': cleanName,
      'ca:calendar-color': `${hex}FF`,
      'c:supported-calendar-component-set': { 'c:comp': { _attributes: { name: 'VEVENT' } } },
    },
  });
  if (!Array.isArray(responses) || !responses.some((response) => isOkStatus(response.status))) {
    throw new Error('The calendar server refused to create the calendar.');
  }
  const rawCalendars = await listVeventCalendars(client);
  const stored = rawCalendars.map(toStoredCalendar);
  const calendars = stored.map(toUiCalendar);
  const created =
    calendars.find((calendar) => calendar.id === url) ||
    calendars.find((calendar) => calendar.name === cleanName) ||
    null;
  if (!created) throw new Error('The calendar was created, but Daymail could not find it. Sync and try again.');
  const cache = await loadCalendarCache(account.id);
  cache.calendars = mergeCalendarVersions(stored, cache.calendars, []);
  await saveCalendarCache(account.id, cache);
  return { calendar: created, calendars };
}

async function testCaldavConnection(config) {
  if (!config.caldav || !config.caldav.url) throw new Error('Enter the CalDAV address.');
  const client = await connectDav(config);
  const calendars = await listVeventCalendars(client);
  return `${calendars.length} ${calendars.length === 1 ? 'calendar' : 'calendars'} found`;
}

function withAccountId(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const accountId =
    typeof source.accountId === 'string' && source.accountId ? source.accountId : store.getActiveId();
  return accountId ? { ...source, accountId } : source;
}

module.exports = {
  syncCalendar: (accountId) => {
    const id = accountId || store.getActiveId();
    return exclusive(id, () => {
      const account = store.getFullAccount(id);
      if (!account) throw new Error('Connect an email account first.');
      return syncCalendarUnlocked(account);
    });
  },
  syncCalendarFor: (accountId) =>
    exclusive(accountId, () => {
      const account = store.getFullAccount(accountId);
      if (!account) throw new Error('That account is no longer connected.');
      return syncCalendarUnlocked(account);
    }),
  getCachedCalendar,
  saveEvent: (event) => {
    const next = withAccountId(event);
    return exclusive(next.accountId, () => saveEventUnlocked(next));
  },
  deleteEvent: (payload) => {
    const next = withAccountId(payload);
    return exclusive(next.accountId, () => deleteEventUnlocked(next));
  },
  createCalendar: (payload) => {
    const next = withAccountId(payload);
    return exclusive(next.accountId, () => createCalendarUnlocked(next));
  },
  testCaldavConnection,
  createDavFetch,
  normalizedDavUrl,
  parseSyncCollectionResponses,
};
