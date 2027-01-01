'use strict';

const { cleanLine, showNotification } = require('./notifications.cjs');

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MONTHS_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TIME_FORMATS = ['12h', '12h-pad', '24h', '24h-nopad'];
const DATE_FORMAT_PATTERNS = {
  'mdy-abbr': 'MMM d, yyyy',
  'mdy-full': 'MMMM d, yyyy',
  'mdy-slash': 'MM/dd/yyyy',
  'mdy-nopad': 'M/d/yyyy',
  'mdy-short': 'MM/dd/yy',
  'dmy-abbr': 'd MMM yyyy',
  'dmy-full': 'd MMMM yyyy',
  'dmy-slash': 'dd/MM/yyyy',
  'dmy-nopad': 'd/M/yyyy',
  'dmy-short': 'dd/MM/yy',
  'ymd-dash': 'yyyy-MM-dd',
  'ymd-slash': 'yyyy/MM/dd',
};

function pad(value) {
  return String(value).padStart(2, '0');
}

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

function cleanClock(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return '';
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return '';
  return `${pad(hour)}:${pad(minute)}`;
}

function formatPatternDate(date, pattern) {
  const month = MONTH_NAMES[date.month - 1];
  const monthFull = MONTHS_FULL[date.month - 1];
  const day = date.day;
  const year = date.year;
  const yearShort = String(year).slice(-2).padStart(2, '0');
  const tokens = {
    MMMM: monthFull,
    MMM: month,
    MM: pad(date.month),
    M: String(date.month),
    dd: pad(day),
    d: String(day),
    yyyy: String(year),
    yy: yearShort,
  };
  return pattern.replace(/MMMM|MMM|MM|M|dd|d|yyyy|yy/g, (token) => tokens[token]);
}

function formatTimeLabel(clock, timeFormat) {
  const [hour, minuteText] = clock.split(':').map(Number);
  const minutes = pad(minuteText);
  if (timeFormat === '24h') return `${pad(hour)}:${minutes}`;
  if (timeFormat === '24h-nopad') return `${hour}:${minutes}`;
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const value = timeFormat === '12h-pad' ? pad(hour12) : String(hour12);
  return `${value}:${minutes} ${suffix}`;
}

function describeWhen(event, date, nowMs, options) {
  const now = new Date(nowMs);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const eventStart = new Date(date.year, date.month - 1, date.day).getTime();
  const dayOffset = Math.round((eventStart - todayStart) / 86400000);
  const dateFormat = Object.hasOwn(DATE_FORMAT_PATTERNS, options.dateFormat || '') ? options.dateFormat : '';
  const timeFormat = TIME_FORMATS.includes(options.timeFormat) ? options.timeFormat : '24h';
  let dateLabel;
  if (dateFormat) {
    dateLabel = formatPatternDate(date, DATE_FORMAT_PATTERNS[dateFormat]);
  } else {
    const weekday = WEEKDAY_NAMES[new Date(date.year, date.month - 1, date.day).getDay()];
    const yearText = date.year !== now.getFullYear() ? `, ${date.year}` : '';
    dateLabel = `${weekday}, ${MONTH_NAMES[date.month - 1]} ${date.day}${yearText}`;
  }
  if (event.allDay) {
    if (dayOffset === 0) return 'All day today';
    if (dayOffset === 1) return 'All day tomorrow';
    return `All day on ${dateLabel}`;
  }
  const clock = cleanClock(event.startTime);
  const timeText = clock
    ? ` at ${options.timeFormat ? formatTimeLabel(clock, timeFormat) : clock}`
    : '';
  if (dayOffset === 0) return `Today${timeText}`;
  if (dayOffset === 1) return `Tomorrow${timeText}`;
  return `${dateLabel}${timeText}`;
}

function formatCalendarNotification(account, event, options = {}) {
  if (!event || typeof event !== 'object') return null;
  const nowMs = options && Number.isFinite(options.now) ? options.now : Date.now();
  const title = cleanLine(event.title, 120) || 'Calendar reminder';
  const source =
    cleanLine(options && options.calendarName, 80) ||
    cleanLine(account && (account.email || account.name), 120) ||
    'Daymail';
  const date = parseDateKey(event.date);
  const when = date ? describeWhen(event, date, nowMs, options || {}) : '';
  return {
    title,
    body: when ? `${when} — ${source}` : source,
  };
}

function showCalendarNotification(account, event, options = {}) {
  return showNotification(
    formatCalendarNotification(account, event, options),
    'calendar reminder',
    options,
  );
}

module.exports = { formatCalendarNotification, showCalendarNotification };
