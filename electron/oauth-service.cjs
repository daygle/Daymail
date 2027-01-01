'use strict';

const { app, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const store = require('./account-store.cjs');
const { writeFileAtomic } = require('./atomic-file.cjs');
const oauthClient = require('./oauth-client.cjs');
const { describeError } = require('./errors.cjs');

const APPS_FILE = 'oauth-apps.json';

let activeFlow = null;
// One pending refresh per account and service, so two accounts never share a token.
const refreshInFlight = new Map();
// Microsoft Graph tokens for contacts. The saved access token is the mail token.
const contactsTokens = new Map();

function appsPath() {
  return path.join(app.getPath('userData'), APPS_FILE);
}

function readAppsFile(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    return null;
  }
  return null;
}

function readApps() {
  const saved = readAppsFile(appsPath());
  if (saved) return saved;
  try {
    fs.accessSync(appsPath());
    const backup = readAppsFile(`${appsPath()}.bak`);
    if (backup) return backup;
  } catch {
    // A missing file is normal before the first sign-in app setup.
  }
  return {};
}

/**
 * App credentials come from the environment when the build supplies them,
 * otherwise from the small file the user fills in Account settings.
 */
function resolveApp(provider) {
  const def = oauthClient.providerDefinition(provider);
  if (def.clientId) return { clientId: def.clientId, clientSecret: def.clientSecret || '' };
  const saved = readApps()[provider];
  if (saved && typeof saved === 'object' && saved.clientId) {
    let clientSecret = '';
    if (saved.clientSecret && typeof saved.clientSecret === 'object') {
      try {
        clientSecret = store.decryptSecret(saved.clientSecret, 'sign-in app secret');
      } catch {
        clientSecret = '';
      }
    }
    return { clientId: String(saved.clientId), clientSecret };
  }
  return { clientId: '', clientSecret: '' };
}

function getPublicApps() {
  const out = {};
  for (const provider of oauthClient.PROVIDER_IDS) {
    const def = oauthClient.providerDefinition(provider);
    const app = resolveApp(provider);
    out[provider] = {
      configured: Boolean(app.clientId) && (!def.needsSecret || Boolean(app.clientSecret)),
      clientId: def.clientId ? '' : app.clientId,
      hasSecret: Boolean(app.clientSecret),
    };
  }
  return out;
}

function saveApp(payload) {
  const provider = payload && payload.provider;
  if (!oauthClient.PROVIDER_IDS.includes(provider)) throw new Error('Choose Google or Microsoft sign-in.');
  const def = oauthClient.providerDefinition(provider);
  const clientId = String((payload && payload.clientId) || '').trim();
  const typedSecret = payload && typeof payload.clientSecret === 'string' ? payload.clientSecret : '';
  if (!clientId) throw new Error(`Enter the ${def.label} app client ID.`);
  const apps = readApps();
  const existing = apps[provider] && typeof apps[provider] === 'object' ? apps[provider] : {};
  let clientSecret = typedSecret;
  if (!clientSecret && existing.clientSecret && typeof existing.clientSecret === 'object') {
    try {
      clientSecret = store.decryptSecret(existing.clientSecret, 'sign-in app secret');
    } catch {
      clientSecret = '';
    }
  }
  if (def.needsSecret && !clientSecret) throw new Error(`Enter the ${def.label} app client secret.`);
  apps[provider] = {
    clientId,
    ...(clientSecret ? { clientSecret: store.encryptSecret(clientSecret) } : {}),
    savedAt: new Date().toISOString(),
  };
  writeFileAtomic(appsPath(), JSON.stringify(apps, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
    backup: true,
  });
  return getPublicApps();
}

/**
 * Refresh the tokens of an account for one service and save a changed refresh
 * token. Requests that arrive together share one refresh.
 */
async function refreshTokens(account, def, resource) {
  const oauth = account.oauth || {};
  if (!oauth.refreshToken) {
    throw new Error(
      `${def.label} sign-in has expired or was revoked. Open Account settings and sign in again.`,
    );
  }
  const appCreds = resolveApp(account.provider);
  if (!appCreds.clientId || (def.needsSecret && !appCreds.clientSecret)) {
    throw new Error(
      `Add the ${def.label} app client ID${def.needsSecret ? ' and client secret' : ''} in Account settings, then sign in again.`,
    );
  }
  const accountKey = account.id || `${account.provider}:${account.email || ''}`;
  const refreshKey = `${accountKey}\u0000${resource}`;
  let pending = refreshInFlight.get(refreshKey);
  if (!pending) {
    pending = oauthClient
      .refreshAccessToken({
        provider: def,
        refreshToken: oauth.refreshToken,
        clientId: appCreds.clientId,
        clientSecret: appCreds.clientSecret,
        resource,
      })
      .finally(() => {
        if (refreshInFlight.get(refreshKey) === pending) refreshInFlight.delete(refreshKey);
      });
    refreshInFlight.set(refreshKey, pending);
  }
  const tokens = await pending;
  return { ...tokens, refreshToken: tokens.refreshToken || oauth.refreshToken };
}

function isFresh(token) {
  return Boolean(
    token &&
      token.accessToken &&
      typeof token.expiresAt === 'number' &&
      token.expiresAt - 120000 > Date.now(),
  );
}

/**
 * Return a usable access token for an OAuth account. Refresh when the token is
 * near expiry and save the new tokens (Microsoft can rotate the refresh token).
 * Use the `contacts` resource for the address book: Microsoft needs a separate
 * token for it, while a Google token covers every service.
 */
async function getAccessToken(account, resource = 'mail') {
  if (!account || account.auth !== 'oauth' || !account.provider) {
    throw new Error('This account uses password sign-in.');
  }
  const def = oauthClient.providerDefinition(account.provider);
  if (resource === 'contacts' && def.tokenScopes) {
    const saved = contactsTokens.get(account.id);
    // A new sign-in changes the refresh token and makes this token outdated.
    const current =
      saved && account.oauth && saved.refreshToken === account.oauth.refreshToken ? saved : null;
    if (isFresh(current)) return current.accessToken;
    const tokens = await refreshTokens(account, def, 'contacts');
    contactsTokens.set(account.id, tokens);
    Object.assign(account.oauth, { refreshToken: tokens.refreshToken });
    store.updateOAuthTokens(account.id, { refreshToken: tokens.refreshToken });
    return tokens.accessToken;
  }
  if (isFresh(account.oauth)) return account.oauth.accessToken;
  const { accessToken, refreshToken, expiresAt } = await refreshTokens(account, def, 'mail');
  const next = { accessToken, refreshToken, expiresAt };
  Object.assign(account.oauth, next);
  store.updateOAuthTokens(account.id, next);
  return accessToken;
}

function friendlyConnectionError(error, service) {
  const text = describeError(error, service);
  if (/email address or password/i.test(text)) {
    return `The ${service} server did not accept the sign-in.`;
  }
  return text;
}

async function connect(payload) {
  const provider = payload && payload.provider;
  if (!oauthClient.PROVIDER_IDS.includes(provider)) throw new Error('Choose Google or Microsoft sign-in.');
  const def = oauthClient.providerDefinition(provider);
  const appCreds = resolveApp(provider);
  if (!appCreds.clientId) throw new Error(`Add the ${def.label} app client ID in Account settings first.`);
  if (def.needsSecret && !appCreds.clientSecret) {
    throw new Error(`Add the ${def.label} app client secret in Account settings first.`);
  }
  if (activeFlow) throw new Error('A sign-in is already in progress.');

  const flow = oauthClient.createLoopbackFlow({
    provider: def,
    clientId: appCreds.clientId,
    clientSecret: appCreds.clientSecret,
    openUrl: (url) => shell.openExternal(url),
  });
  activeFlow = flow;
  let result;
  try {
    result = await flow.promise;
  } finally {
    if (activeFlow === flow) activeFlow = null;
  }

  const { tokens, profile } = result;
  const { idToken: _idToken, ...storedTokens } = tokens;
  const caldavUrl = def.caldavUrl || '';
  const account = {
    name: profile.name || profile.email.split('@')[0],
    email: profile.email,
    auth: 'oauth',
    provider,
    password: '',
    imap: { ...def.imap },
    smtp: { ...def.smtp },
    caldav: { url: caldavUrl },
    carddav: { url: def.carddavUrl || '' },
    allowSelfSigned: false,
    oauth: { ...storedTokens },
  };

  // Sign-in worked. Now prove the mail servers (and calendar, when included) open before saving.
  const mail = require('./mail-service.cjs');
  const calendar = require('./caldav-service.cjs');
  const ok = { ok: true, error: '' };
  const checks = await Promise.all([
    mail
      .testImapConnection(account)
      .then(() => ok)
      .catch((error) => ({ ok: false, error: friendlyConnectionError(error, 'IMAP') })),
    mail
      .testSmtpConnection(account)
      .then(() => ok)
      .catch((error) => ({ ok: false, error: friendlyConnectionError(error, 'SMTP') })),
    caldavUrl
      ? calendar
          .testCaldavConnection(account)
          .then(() => ok)
          .catch((error) => ({ ok: false, error: friendlyConnectionError(error, 'CalDAV') }))
      : Promise.resolve(ok),
  ]);
  const failures = [];
  if (!checks[0].ok) failures.push(`IMAP: ${checks[0].error}`);
  if (!checks[1].ok) failures.push(`SMTP: ${checks[1].error}`);
  if (caldavUrl && !checks[2].ok) failures.push(`Calendar: ${checks[2].error}`);
  if (failures.length > 0) {
    let hint = '';
    if (!checks[0].ok) {
      hint =
        provider === 'google'
          ? ' For Gmail, turn on IMAP in Gmail settings, then try again.'
          : ' Check that IMAP is enabled for this mailbox.';
    } else if (caldavUrl && !checks[2].ok) {
      hint =
        ' Make sure the CalDAV API is turned on in the Google Cloud project (APIs & Services → Library), then try again.';
    } else if (provider !== 'google') {
      hint = ' Check that SMTP is enabled for this mailbox.';
    }
    const error = new Error(
      `The ${def.label} sign-in worked, but Daymail could not connect. ${failures.join(' ')}${hint}`,
    );
    error.reported = true;
    throw error;
  }

  const wantedId = payload && typeof payload.accountId === 'string' ? payload.accountId : '';
  const target = wantedId
    ? store.getPublicAccount(wantedId)
    : store.findPublicAccountByEmail(profile.email);
  if (wantedId && !target) {
    const error = new Error('That account is no longer connected. Close Account settings and try again.');
    error.reported = true;
    throw error;
  }
  if (target) {
    return store.updateAccount(target.id, {
      ...account,
      name: profile.name || target.name || profile.email.split('@')[0],
      ...(target.folderRoles ? { folderRoles: target.folderRoles } : {}),
      ...(target.syncFolders ? { syncFolders: target.syncFolders } : {}),
      ...(target.signature ? { signature: target.signature } : {}),
      ...(target.signatureHtml ? { signatureHtml: target.signatureHtml } : {}),
      ...(target.signatureFormat ? { signatureFormat: target.signatureFormat } : {}),
      ...(target.favoriteFolders ? { favoriteFolders: target.favoriteFolders } : {}),
      ...(target.rules ? { rules: target.rules } : {}),
      ...(target.outOfOffice ? { outOfOffice: target.outOfOffice } : {}),
      ...(provider === 'google' && target.carddav && target.carddav.url
        ? { carddav: target.carddav }
        : {}),
    });
  }
  return store.addAccount(account);
}

function cancel() {
  if (!activeFlow) return { canceled: false };
  const flow = activeFlow;
  activeFlow = null;
  flow.cancel();
  return { canceled: true };
}

/**
 * Ask the provider to revoke the account's sign-in token. A failure here never
 * blocks a disconnect; the local account is still removed.
 */
async function revoke(account) {
  if (!account || account.auth !== 'oauth' || !account.provider) return { revoked: false };
  const oauthTokens = account.oauth || {};
  const token = oauthTokens.refreshToken || oauthTokens.accessToken;
  if (!token) return { revoked: false };
  try {
    const revoked = await oauthClient.revokeToken({ provider: account.provider, token });
    return { revoked };
  } catch (error) {
    console.warn(
      'Daymail could not reach the provider to revoke the sign-in token:',
      error && error.message,
    );
    return { revoked: false };
  }
}

module.exports = {
  getPublicApps,
  saveApp,
  connect,
  cancel,
  revoke,
  getAccessToken,
};
