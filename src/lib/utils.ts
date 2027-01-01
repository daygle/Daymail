import DOMPurify from 'dompurify';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { Attachment, Contact, DateFormat, TimeFormat } from '../types';
import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_TIME_FORMAT,
  getDateFormatChoice,
  getTimeFormatChoice,
} from '../data/datetime';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function uid(prefix = 'id'): string {
  const c = globalThis.crypto;
  const random =
    c && typeof c.randomUUID === 'function'
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return `rgba(79, 125, 243, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function initials(name: string, email = ''): string {
  const source = name.trim() || email.split('@')[0] || '?';
  const words = source.split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export function avatarTone(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 9973;
  }
  return hash % 8;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type AttachmentKind = 'pdf' | 'image' | 'sheet' | 'doc' | 'archive' | 'calendar' | 'file';

export function attachmentKind(name: string, mime = ''): AttachmentKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const type = mime.toLowerCase();
  if (type.includes('pdf') || ext === 'pdf') return 'pdf';
  if (type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
    return 'image';
  }
  if (['xls', 'xlsx', 'csv', 'numbers'].includes(ext) || type.includes('spreadsheet') || type.includes('csv')) {
    return 'sheet';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'archive';
  if (ext === 'ics' || type.includes('calendar')) return 'calendar';
  if (['doc', 'docx', 'txt', 'md', 'rtf', 'pages'].includes(ext) || type.startsWith('text/')) {
    return 'doc';
  }
  return 'file';
}

export function dateKey(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

export function fromDateKey(key: string): Date {
  return parseISO(key);
}

function clockParts(time: string): { hour: number; minute: number } | null {
  if (!time) return null;
  const [rawH, rawM] = time.split(':');
  const hour = Number(rawH);
  const minute = Number(rawM);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { hour, minute };
}

export function formatTime(
  time: string,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  const parts = clockParts(time);
  if (!parts) return time;
  const { hour, minute } = parts;
  const minutes = String(minute).padStart(2, '0');
  if (timeFormat === '24h') return `${String(hour).padStart(2, '0')}:${minutes}`;
  if (timeFormat === '24h-nopad') return `${hour}:${minutes}`;
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const hourText = timeFormat === '12h-pad' ? String(hour12).padStart(2, '0') : String(hour12);
  return `${hourText}:${minutes} ${suffix}`;
}

export function timeToMinutes(time: string): number {
  if (!time) return 0;
  const [rawH, rawM] = time.split(':');
  const h = Number(rawH);
  const m = Number(rawM);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

export function minutesToTime(total: number): string {
  const safe = Math.max(0, Math.min(24 * 60, total));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatEventRange(
  startTime: string,
  endTime: string,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  return `${formatTime(startTime, timeFormat)} – ${formatTime(endTime, timeFormat)}`;
}

export function compactTime(
  time: string,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  const parts = clockParts(time);
  if (!parts) return time;
  if (timeFormat === '24h' || timeFormat === '24h-nopad') {
    if (parts.minute === 0) {
      return timeFormat === '24h'
        ? String(parts.hour).padStart(2, '0')
        : String(parts.hour);
    }
    return formatTime(time, timeFormat);
  }
  return formatTime(time, timeFormat).replace(':00', '').replace(' AM', 'a').replace(' PM', 'p');
}

export function formatHourLabel(
  hour: number,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  if (timeFormat === '24h') return `${String(hour).padStart(2, '0')}:00`;
  if (timeFormat === '24h-nopad') return `${hour}:00`;
  const time = `${String(hour).padStart(2, '0')}:00`;
  return formatTime(time, timeFormat).replace(':00', '');
}

export function formatDate(
  date: Date | string,
  dateFormat: DateFormat = DEFAULT_DATE_FORMAT,
): string {
  const value = date instanceof Date ? date : new Date(date);
  return format(value, getDateFormatChoice(dateFormat).pattern);
}

export function formatDateShort(
  date: Date | string,
  dateFormat: DateFormat = DEFAULT_DATE_FORMAT,
): string {
  const value = date instanceof Date ? date : new Date(date);
  return format(value, getDateFormatChoice(dateFormat).shortPattern);
}

export function formatMonthYear(
  date: Date | string,
  dateFormat: DateFormat = DEFAULT_DATE_FORMAT,
): string {
  const value = date instanceof Date ? date : new Date(date);
  return format(value, getDateFormatChoice(dateFormat).monthPattern);
}

export function formatClockTime(
  date: Date | string,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  const value = date instanceof Date ? date : new Date(date);
  return format(value, getTimeFormatChoice(timeFormat).pattern);
}

export function formatListTime(
  iso: string,
  now = new Date(),
  dateFormat: DateFormat = DEFAULT_DATE_FORMAT,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  const date = new Date(iso);
  const diff = differenceInCalendarDays(now, date);
  if (diff <= 0) return formatClockTime(date, timeFormat);
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return format(date, 'EEE');
  if (date.getFullYear() === now.getFullYear()) return formatDateShort(date, dateFormat);
  return formatDate(date, dateFormat);
}

export function dateGroupLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const diff = differenceInCalendarDays(now, date);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return 'Earlier this week';
  return 'Older';
}

export function formatFullDate(
  iso: string,
  dateFormat: DateFormat = DEFAULT_DATE_FORMAT,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  const date = new Date(iso);
  return `${formatDate(date, dateFormat)} at ${formatClockTime(date, timeFormat)}`;
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Turn plain text into paragraphs. Single line breaks stay inside a paragraph. */
export function textToHtml(text: string, className = ''): string {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) return '';
  const open = className ? `<p class="${className}">` : '<p>';
  return clean
    .split(/\n{2,}/)
    .map((paragraph) => `${open}${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function htmlToText(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  doc.querySelectorAll('p, div, li, blockquote, h1, h2, h3, h4, tr').forEach((el) => {
    el.append('\n');
  });
  return (doc.body.textContent || '').replace(/\u00a0/g, ' ');
}

const FORBIDDEN_TAGS = [
  'style',
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'link',
  'meta',
  'base',
];

/** Open web and mail links outside the app, and turn off every other link. */
function secureLinks(doc: Document): void {
  doc.querySelectorAll('a').forEach((anchor) => {
    const href = anchor.getAttribute('href') || '';
    if (/^(https?:|mailto:)/i.test(href)) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer nofollow');
    } else {
      anchor.removeAttribute('href');
    }
  });
}

export function sanitizeSignatureHtml(html: string): string {
  const clean = DOMPurify.sanitize(html || '', {
    ADD_ATTR: ['target'],
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: ['onerror', 'onload', 'onclick'],
  });
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  doc.querySelectorAll('[style]').forEach((element) => {
    const style = element.getAttribute('style') || '';
    if (
      /url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|position\s*:\s*(fixed|sticky)/i.test(
        style,
      )
    ) {
      element.removeAttribute('style');
    }
  });
  secureLinks(doc);
  return doc.body.innerHTML;
}

export function signatureToHtml(
  signature?: string,
  signatureHtml?: string,
  signatureFormat?: string,
): string {
  if (signatureFormat === 'html' && typeof signatureHtml === 'string' && signatureHtml.trim()) {
    const clean = sanitizeSignatureHtml(signatureHtml);
    return clean ? `<div class="email-signature">${clean}</div>` : '';
  }
  return textToHtml(typeof signature === 'string' ? signature : '', 'email-signature');
}

/**
 * True when loading this address can contact another computer. The browser's own
 * URL parser decides, because it also accepts forms such as "https:/host",
 * "\\host", and addresses with a tab inside. The file base matches the page of
 * the installed app, where "//host/share" opens a Windows network share.
 */
function isRemoteUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value, 'file:///');
  } catch {
    return false;
  }
  if (url.protocol === 'file:') return url.host !== '';
  return !['data:', 'cid:', 'blob:', 'about:'].includes(url.protocol);
}

function srcsetUrls(value: string): string[] {
  // An address ends at a space. Commas are allowed inside it, as in data: images.
  return [...value.matchAll(/[\s,]*(\S+)(?:\s[^,]*)?(?:,|$)/g)].map((match) =>
    match[1].replace(/,+$/, ''),
  );
}

/** True when a style value such as fill="url(...)" can load something from outside. */
function styleValueIsRemote(value: string): boolean {
  // A backslash can hide the function name from this check.
  if (value.includes('\\')) return true;
  return /(?:url|src|image|image-set)\s*\((?!\s*["']?\s*#)/i.test(value);
}

function isRemoteAttribute(element: Element, { name, value }: Attr): boolean {
  switch (name.toLowerCase()) {
    case 'src':
    case 'poster':
    case 'background':
      return isRemoteUrl(value);
    case 'srcset':
      return srcsetUrls(value).some(isRemoteUrl);
    case 'href':
    case 'xlink:href':
      // A link loads nothing until the user clicks it.
      return !['a', 'area'].includes(element.tagName.toLowerCase()) && isRemoteUrl(value);
    default:
      // SVG accepts style values as plain attributes, such as fill and filter.
      return element.namespaceURI !== 'http://www.w3.org/1999/xhtml' && styleValueIsRemote(value);
  }
}

function remoteAttributes(doc: Document): { element: Element; name: string }[] {
  return [...doc.querySelectorAll('*')].flatMap((element) =>
    [...element.attributes]
      .filter((attribute) => isRemoteAttribute(element, attribute))
      .map((attribute) => ({ element, name: attribute.name })),
  );
}

const BLANK_IMAGE =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

/**
 * Clean the HTML of a received message. `hasRemoteContent` tells if the message
 * loads anything from the internet. That content is taken out unless
 * `allowRemoteImages` is set, because loading it tells the sender about the reader.
 */
export function prepareEmailHtml(
  html: string,
  options: { allowRemoteImages?: boolean } = {},
): { html: string; hasRemoteContent: boolean } {
  const clean = DOMPurify.sanitize(html || '', {
    ADD_ATTR: ['target'],
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick'],
  });
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  secureLinks(doc);
  const remote = remoteAttributes(doc);
  if (!options.allowRemoteImages) {
    for (const { element, name } of remote) {
      if (name === 'src' && element.tagName.toLowerCase() === 'img') {
        // Keep the image box and alt text without a broken icon.
        element.setAttribute('src', BLANK_IMAGE);
      } else {
        element.removeAttribute(name);
      }
    }
  }
  return { html: doc.body.innerHTML, hasRemoteContent: remote.length > 0 };
}

export const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function unquoteName(name: string): string {
  const quoted = name.match(/^"(.*)"$/s);
  if (quoted) return quoted[1].replace(/\\(.)/gs, '$1');
  return name.replace(/^["']|["']$/g, '');
}

export function parseAddressList(raw: string): { contacts: Contact[]; invalid: string[] } {
  const parts: string[] = [];
  let current = '';
  let inQuote = false;
  let inAngle = false;
  let escaped = false;

  for (const ch of raw) {
    if (inQuote && (escaped || ch === '\\')) {
      escaped = !escaped;
      current += ch;
      continue;
    }
    if (ch === '"' && !inAngle) inQuote = !inQuote;
    if (ch === '<' && !inQuote) inAngle = true;
    if (ch === '>' && !inQuote) inAngle = false;
    if ((ch === ',' || ch === ';') && !inQuote && !inAngle) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);

  const contacts: Contact[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  parts.forEach((rawPart) => {
    const part = rawPart.trim();
    if (!part) return;
    let name = '';
    let email = part;
    const bracket = part.match(/^(.*?)<([^<>]+)>$/);
    if (bracket) {
      name = unquoteName(bracket[1].trim());
      email = bracket[2].trim();
    }
    if (!EMAIL_PATTERN.test(email)) {
      invalid.push(part);
      return;
    }
    const key = email.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    contacts.push({ name, email });
  });

  return { contacts, invalid };
}

/** Show a person as text for reading. */
export function contactLabel(contact: Contact): string {
  return contact.name ? `${contact.name} <${contact.email}>` : contact.email;
}

/**
 * Write a person for a recipient field. Names with a comma or another special
 * character get quotes, so parseAddressList reads them back as one person.
 */
export function formatContact(contact: Contact): string {
  if (!contact.name || !/[",;:<>@()[\]\\]/.test(contact.name)) return contactLabel(contact);
  const name = contact.name.replace(/["\\]/g, '\\$&');
  return `"${name}" <${contact.email}>`;
}

function triggerDownload(href: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function downloadAttachment(attachment: Attachment): boolean {
  const href = attachment.dataUrl || attachment.url;
  if (!href) return false;
  triggerDownload(href, attachment.name);
  return true;
}

export function emailDownloadName(subject: string): string {
  const stem = String(subject || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const base = stem.split('.')[0];
  const safe =
    stem && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? stem : 'email';
  return `${safe}.eml`;
}

/** Save a message exactly as the server sent it. */
export function downloadEmail(bytes: Uint8Array<ArrayBuffer>, subject: string): boolean {
  if (!bytes || bytes.byteLength === 0) return false;
  const url = URL.createObjectURL(new Blob([bytes], { type: 'message/rfc822' }));
  triggerDownload(url, emailDownloadName(subject));
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}

