'use strict';

const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const WINDOWS_PROG_ID = 'Daymail.mailto';
const MAX_SUBJECT_LENGTH = 2000;
const MAX_BODY_LENGTH = 200000;

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeAddresses(values) {
  const seen = new Set();
  const addresses = [];
  for (const value of values) {
    for (const part of String(value || '').split(/[,;]/)) {
      const address = part.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      if (!address) continue;
      const key = address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      addresses.push(address);
    }
  }
  return addresses.join(', ');
}

function parseMailtoUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!/^mailto:/i.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== 'mailto:') return null;

  const to = [];
  const cc = [];
  const bcc = [];
  let subject = '';
  let body = '';

  const pathValue = safeDecode(parsed.pathname || '');
  if (pathValue.trim()) to.push(pathValue);

  const query = parsed.search.startsWith('?') ? parsed.search.slice(1) : parsed.search;
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const equals = pair.indexOf('=');
    const rawKey = equals >= 0 ? pair.slice(0, equals) : pair;
    const rawValue = equals >= 0 ? pair.slice(equals + 1) : '';
    const key = safeDecode(rawKey).toLowerCase();
    const value = safeDecode(rawValue);
    if (key === 'to') to.push(value);
    else if (key === 'cc') cc.push(value);
    else if (key === 'bcc') bcc.push(value);
    else if (key === 'subject') subject = value;
    else if (key === 'body') body = value;
  }

  return {
    to: normalizeAddresses(to),
    cc: normalizeAddresses(cc),
    bcc: normalizeAddresses(bcc),
    subject: subject.replace(/[\r\n]+/g, ' ').slice(0, MAX_SUBJECT_LENGTH).trim(),
    body: body.replace(/\r\n?/g, '\n').slice(0, MAX_BODY_LENGTH),
  };
}

function extractMailtoArg(argv) {
  if (!Array.isArray(argv)) return '';
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const value = arg.trim().replace(/^"+|"+$/g, '');
    if (/^mailto:/i.test(value)) return value;
  }
  return '';
}

function windowsMailRegistrationEntries(execPath) {
  const executable = `"${execPath}"`;
  const icon = `${executable},0`;
  const command = `${executable} "%1"`;
  const progKey = `HKCU\\Software\\Classes\\${WINDOWS_PROG_ID}`;
  const clientKey = 'HKCU\\Software\\Clients\\Mail\\Daymail';
  const capabilitiesKey = `${clientKey}\\Capabilities`;
  return [
    { key: progKey, name: '', data: 'URL:Daymail MailTo Protocol' },
    { key: progKey, name: 'URL Protocol', data: '' },
    { key: progKey, name: 'AppUserModelID', data: 'studio.daymail.app' },
    { key: `${progKey}\\DefaultIcon`, name: '', data: icon },
    { key: `${progKey}\\shell\\open\\command`, name: '', data: command },
    { key: clientKey, name: '', data: 'Daymail' },
    { key: `${clientKey}\\DefaultIcon`, name: '', data: icon },
    { key: `${clientKey}\\shell\\open\\command`, name: '', data: command },
    { key: capabilitiesKey, name: 'ApplicationName', data: 'Daymail' },
    { key: capabilitiesKey, name: 'ApplicationDescription', data: 'Daymail mail and calendar' },
    { key: capabilitiesKey, name: 'ApplicationIcon', data: icon },
    { key: `${capabilitiesKey}\\StartMenu`, name: 'Mail', data: 'Daymail' },
    { key: `${capabilitiesKey}\\URLAssociations`, name: 'mailto', data: WINDOWS_PROG_ID },
    {
      key: 'HKCU\\Software\\RegisteredApplications',
      name: 'Daymail',
      data: 'Software\\Clients\\Mail\\Daymail\\Capabilities',
    },
  ];
}

function regExePath() {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(systemRoot, 'System32', 'reg.exe');
}

function addRegistryValue(entry) {
  return new Promise((resolve, reject) => {
    const args = ['add', entry.key];
    if (entry.name) args.push('/v', entry.name);
    else args.push('/ve');
    args.push('/t', 'REG_SZ', '/d', entry.data, '/f');
    execFile(regExePath(), args, { windowsHide: true }, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message || 'Registry update failed').trim()));
        return;
      }
      resolve();
    });
  });
}

function registryHasValue(entry) {
  return new Promise((resolve) => {
    const args = ['query', entry.key, ...(entry.name ? ['/v', entry.name] : ['/ve'])];
    execFile(regExePath(), args, { windowsHide: true }, (error, stdout) => {
      resolve(!error && String(stdout || '').includes(entry.data));
    });
  });
}

/**
 * Windows offers apps for email links only if it knows the link type. A new
 * Windows without any mail app does not. This names the type and no app for it.
 */
const MAILTO_TYPE_ENTRIES = [
  { key: 'HKCU\\Software\\Classes\\mailto', name: '', data: 'URL:MailTo Protocol' },
  { key: 'HKCU\\Software\\Classes\\mailto', name: 'URL Protocol', data: '' },
];

/**
 * Register Daymail as a mail app for the current Windows user. With
 * `onlyIfChanged`, skip the writes when this copy of the app is registered
 * already, because every value needs its own reg.exe process.
 */
async function registerWindowsMailClient({
  execPath = process.execPath,
  onlyIfChanged = false,
} = {}) {
  if (process.platform !== 'win32') return false;
  if (!(await registryHasValue({ key: 'HKCR\\mailto', name: 'URL Protocol', data: '' }))) {
    for (const entry of MAILTO_TYPE_ENTRIES) await addRegistryValue(entry);
  }
  const entries = windowsMailRegistrationEntries(execPath);
  if (onlyIfChanged) {
    // The command holds the app path, and the last value proves the run finished.
    const command = entries.find((entry) => entry.key.endsWith('\\shell\\open\\command'));
    const last = entries[entries.length - 1];
    if ((await registryHasValue(command)) && (await registryHasValue(last))) return true;
  }
  for (const entry of entries) {
    await addRegistryValue(entry);
  }
  return true;
}

/** The id of the Store package, which its install folder name contains. */
function storeAppId(execPath) {
  const match = /\\WindowsApps\\([^\\_]+)_[^\\]*_([^\\_]+)\\/i.exec(execPath);
  return match ? `${match[1]}_${match[2]}!Daymail` : '';
}

/** Windows 11 can open the page of one app. Windows 10 shows the whole list. */
function windowsDefaultAppsUrl({
  storeApp = false,
  execPath = process.execPath,
  release = os.release(),
} = {}) {
  const page = 'ms-settings:defaultapps';
  const build = Number(String(release).split('.')[2]);
  if (!(build >= 22000)) return page;
  if (!storeApp) return `${page}?registeredAppUser=Daymail`;
  const appId = storeAppId(execPath);
  return appId ? `${page}?registeredAUMID=${encodeURIComponent(appId)}` : page;
}

module.exports = {
  parseMailtoUrl,
  extractMailtoArg,
  windowsMailRegistrationEntries,
  registerWindowsMailClient,
  windowsDefaultAppsUrl,
};
