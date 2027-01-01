'use strict';

/**
 * OAuth 2.0 helpers for Gmail (Google) and Outlook (Microsoft).
 * This file has no Electron dependency so it can be tested on its own.
 * Flow: authorization code with PKCE and a loopback redirect (RFC 8252).
 */

const crypto = require('node:crypto');
const http = require('node:http');
const { escapeHtml } = require('./html-text.cjs');

const PROVIDER_IDS = ['google', 'microsoft'];

const MICROSOFT_MAIL_SCOPES = [
  'offline_access',
  'openid',
  'profile',
  'email',
  'https://outlook.office.com/IMAP.AccessAsUser.All',
  'https://outlook.office.com/SMTP.Send',
];
const MICROSOFT_CONTACTS_SCOPE = 'https://graph.microsoft.com/Contacts.Read';

/**
 * Provider endpoints, scopes, and server presets. Client IDs come from the
 * environment when the build supplies them; otherwise the user adds them in
 * Account settings.
 */
function providerDefinition(provider, env = process.env) {
  if (provider === 'google') {
    return {
      id: 'google',
      label: 'Google',
      emailHint: 'you@gmail.com',
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      revokeUrl: 'https://oauth2.googleapis.com/revoke',
      scopes: [
        'openid',
        'email',
        'profile',
        'https://mail.google.com/',
        'https://www.googleapis.com/auth/calendar',
        'https://www.googleapis.com/auth/carddav',
      ],
      needsSecret: true,
      loopbackHost: '127.0.0.1',
      extraAuthParams: { access_type: 'offline', prompt: 'consent' },
      clientId: String(env.DAYMAIL_GOOGLE_CLIENT_ID || '').trim(),
      clientSecret: String(env.DAYMAIL_GOOGLE_CLIENT_SECRET || '').trim(),
      imap: { host: 'imap.gmail.com', port: 993, secure: true },
      smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
      caldavUrl: 'https://apidata.googleusercontent.com/caldav/v2/',
      carddavUrl: 'https://www.googleapis.com/',
      jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    };
  }
  if (provider === 'microsoft') {
    const tenant = String(env.DAYMAIL_MICROSOFT_TENANT || 'common').trim() || 'common';
    const tenantBase = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}`;
    const base = `${tenantBase}/oauth2/v2.0`;
    return {
      id: 'microsoft',
      label: 'Microsoft',
      emailHint: 'you@outlook.com',
      authUrl: `${base}/authorize`,
      tokenUrl: `${base}/token`,
      revokeUrl: '',
      scopes: [...MICROSOFT_MAIL_SCOPES, MICROSOFT_CONTACTS_SCOPE],
      // The user approves every scope at once, but a Microsoft access token works
      // for one service only, so mail and contacts each ask for their own token.
      tokenScopes: {
        mail: MICROSOFT_MAIL_SCOPES,
        contacts: ['offline_access', MICROSOFT_CONTACTS_SCOPE],
      },
      needsSecret: false,
      loopbackHost: 'localhost',
      extraAuthParams: { response_mode: 'query', prompt: 'select_account' },
      clientId: String(env.DAYMAIL_MICROSOFT_CLIENT_ID || '').trim(),
      clientSecret: '',
      imap: { host: 'outlook.office365.com', port: 993, secure: true },
      smtp: { host: 'smtp.office365.com', port: 587, secure: false },
      caldavUrl: '',
      carddavUrl: 'https://graph.microsoft.com/v1.0/me/contacts',
      jwksUrl: `${tenantBase}/discovery/v2.0/keys`,
    };
  }
  throw new Error('Choose Google or Microsoft sign-in.');
}

function asDefinition(provider) {
  return typeof provider === 'string' ? providerDefinition(provider) : provider;
}

function base64url(buffer) {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createPkcePair() {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function buildAuthorizationUrl(provider, { clientId, redirectUri, state, codeChallenge }) {
  const def = asDefinition(provider);
  const url = new URL(def.authUrl);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', def.scopes.join(' '));
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  for (const [key, value] of Object.entries(def.extraAuthParams || {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function oauthErrorText(provider, error, description) {
  const def = asDefinition(provider);
  switch (String(error || '')) {
    case 'access_denied':
    case 'consent_required':
    case 'interaction_required':
      return 'The sign-in was canceled.';
    case 'invalid_client':
    case 'unauthorized_client':
      return `The ${def.label} app sign-in details are not correct. Check the client ID${
        def.needsSecret ? ' and client secret' : ''
      }.`;
    case 'invalid_grant':
      return `${def.label} did not accept the sign-in. It may have expired or been revoked. Try again.`;
    case 'invalid_request':
      return `${def.label} rejected the sign-in request. Check the app sign-in setup and try again.`;
    default:
      return `${def.label} sign-in failed${description ? `: ${String(description).slice(0, 180)}` : '.'}`;
  }
}

async function requestTokens(def, params, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  let response;
  try {
    response = await doFetch(def.tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error(
      `Could not reach ${def.label} to finish the sign-in. Check the internet connection and try again.`,
    );
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data || data.error || !data.access_token) {
    const code = data && data.error ? String(data.error) : '';
    const error = new Error(
      oauthErrorText(def, code || 'token_request_failed', data && (data.error_description || data.error)),
    );
    error.oauthCode = code;
    throw error;
  }
  return {
    accessToken: String(data.access_token),
    refreshToken: data.refresh_token ? String(data.refresh_token) : '',
    expiresAt: Date.now() + (Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600) * 1000,
    idToken: data.id_token ? String(data.id_token) : '',
  };
}

async function exchangeAuthorizationCode({
  provider,
  code,
  codeVerifier,
  redirectUri,
  clientId,
  clientSecret,
  fetchImpl,
}) {
  const def = asDefinition(provider);
  const params = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
  };
  if (clientSecret) params.client_secret = clientSecret;
  if (def.tokenScopes) params.scope = def.tokenScopes.mail.join(' ');
  return requestTokens(def, params, fetchImpl);
}

async function refreshAccessToken({
  provider,
  refreshToken,
  clientId,
  clientSecret,
  resource = 'mail',
  fetchImpl,
}) {
  const def = asDefinition(provider);
  if (!refreshToken) {
    throw new Error(
      `${def.label} sign-in has expired or was revoked. Open Account settings and sign in again.`,
    );
  }
  const params = {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  };
  if (clientSecret) params.client_secret = clientSecret;
  if (def.tokenScopes) params.scope = def.tokenScopes[resource].join(' ');
  try {
    return await requestTokens(def, params, fetchImpl);
  } catch (error) {
    if (error && error.oauthCode === 'invalid_grant') {
      throw new Error(
        `${def.label} sign-in has expired or was revoked. Open Account settings and sign in again.`,
      );
    }
    throw error;
  }
}

/**
 * Ask the provider to revoke a token. Returns true when the provider accepted it.
 * Providers without a revocation endpoint (Microsoft) return false.
 */
async function revokeToken({ provider, token, fetchImpl }) {
  const def = asDefinition(provider);
  if (!def.revokeUrl || !token) return false;
  const doFetch = fetchImpl || fetch;
  const response = await doFetch(def.revokeUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
    signal: AbortSignal.timeout(8000),
  });
  return response.ok;
}

function validIssuer(provider, issuer) {
  const value = String(issuer || '');
  if (provider === 'google') {
    return value === 'https://accounts.google.com' || value === 'accounts.google.com';
  }
  if (provider === 'microsoft') {
    return (
      /^https:\/\/login\.microsoftonline\.com\/[^/]+\/v2\.0$/i.test(value) ||
      value === 'https://sts.windows.net/' ||
      /^https:\/\/sts\.windows\.net\/[^/]+\/$/i.test(value)
    );
  }
  return false;
}

function decodeIdToken(idToken, options = {}) {
  try {
    const parts = String(idToken || '').split('.');
    if (parts.length < 2 || !parts[1]) return null;
    let header = null;
    try {
      header = JSON.parse(
        Buffer.from(parts[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'),
      );
    } catch {
      header = null;
    }
    if (!header || typeof header.alg !== 'string' || !header.alg || header.alg === 'none') {
      return null;
    }
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp !== undefined && (!Number.isFinite(Number(parsed.exp)) || Number(parsed.exp) <= now)) {
      return null;
    }
    if (parsed.nbf !== undefined && Number(parsed.nbf) > now + 60) return null;
    if (options.provider && !validIssuer(options.provider, parsed.iss)) return null;
    if (options.clientId) {
      const audience = Array.isArray(parsed.aud) ? parsed.aud : [parsed.aud];
      if (!audience.includes(options.clientId)) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const jwksCache = new Map();

async function loadJwks(provider, fetchImpl) {
  const def = asDefinition(provider);
  const cached = jwksCache.get(def.id);
  if (cached && cached.jwksUrl === def.jwksUrl && cached.expiresAt > Date.now()) {
    return cached.keys;
  }
  const doFetch = fetchImpl || fetch;
  let response;
  try {
    response = await doFetch(def.jwksUrl, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error(
      `Could not check the ${def.label} sign-in certificate. Check the internet connection and try again.`,
    );
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data || !Array.isArray(data.keys)) {
    throw new Error(`Could not check the ${def.label} sign-in certificate. Try again.`);
  }
  jwksCache.set(def.id, {
    jwksUrl: def.jwksUrl,
    keys: data.keys,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });
  return data.keys;
}

async function verifyIdToken(idToken, options = {}) {
  const def = asDefinition(options.provider);
  const claims = decodeIdToken(idToken, { provider: def.id, clientId: options.clientId });
  if (!claims) return null;
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) return null;
  let header = null;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const alg = header && String(header.alg || '');
  const digest = alg === 'RS512' ? 'sha512' : alg === 'RS384' ? 'sha384' : alg === 'RS256' ? 'sha256' : '';
  if (!digest) return null;
  const keys = await loadJwks(def, options.fetchImpl);
  const candidates = keys.filter(
    (key) =>
      key &&
      typeof key === 'object' &&
      key.kty === 'RSA' &&
      (!header.kid || !key.kid || key.kid === header.kid),
  );
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  let signature;
  try {
    signature = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  for (const key of candidates) {
    try {
      const publicKey = crypto.createPublicKey({ key, format: 'jwk' });
      if (crypto.verify(digest, signed, publicKey, signature)) return claims;
    } catch {
      // Try the next key in the key set.
    }
  }
  return null;
}

function profileFromClaims(claims) {
  const raw = claims && typeof claims === 'object' ? claims : {};
  const emailCandidates = [raw.email, raw.preferred_username, raw.upn];
  let email = '';
  for (const candidate of emailCandidates) {
    const value = String(candidate || '').trim();
    if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) {
      email = value;
      break;
    }
  }
  return { email, name: String(raw.name || '').trim() };
}

function page(title, message) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:48px 24px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:#f3f1ec;color:#1c1f2a;">
<div style="max-width:440px;margin:0 auto;background:#fff;border-radius:18px;padding:28px 30px;box-shadow:0 18px 50px -24px rgba(8,12,24,.35);">
<h1 style="margin:0 0 10px;font-size:20px;font-weight:700;">${escapeHtml(title)}</h1>
<p style="margin:0;font-size:14px;line-height:1.55;color:#5b6170;">${escapeHtml(message)}</p>
</div></body></html>`;
}

/**
 * Start a loopback listener + browser sign-in.
 * Returns { promise, cancel }. The promise resolves with { tokens, profile }.
 */
function createLoopbackFlow({
  provider,
  clientId,
  clientSecret,
  openUrl,
  fetchImpl,
  timeoutMs = 300000,
}) {
  const def = asDefinition(provider);
  const pkce = createPkcePair();
  const state = base64url(crypto.randomBytes(24));
  let redirectUri = '';
  let server = null;
  let timer = null;
  let settled = false;
  let codeReceived = false;
  let resolveFlow;
  let rejectFlow;

  const promise = new Promise((resolve, reject) => {
    resolveFlow = resolve;
    rejectFlow = reject;
  });

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (server) {
      const current = server;
      server = null;
      try {
        current.close();
      } catch {
        // The listener may already be closed.
      }
    }
  };

  const finish = (error, value) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (error) rejectFlow(error);
    else resolveFlow(value);
  };

  const cancel = () => finish(new Error('The sign-in was canceled.'));

  server = http.createServer(async (req, res) => {
    const respond = (status, title, message) => {
      if (res.writableEnded) return;
      res.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(page(title, message));
    };

    if (req.method !== 'GET') {
      respond(405, 'Bad request', 'Invalid request.');
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      respond(400, 'Bad request', 'Invalid request.');
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const returnedState = url.searchParams.get('state') || '';
    if (!error && !code) {
      respond(400, 'Bad request', 'Daymail did not get a sign-in code. Return to Daymail and try again.');
      return;
    }
    if (returnedState !== state) {
      respond(400, 'Sign-in blocked', 'The sign-in response did not match this request. Return to Daymail and try again.');
      // Any web page can send a request to this port. Only the browser response
      // that carries the right state may end the sign-in.
      return;
    }
    if (codeReceived) {
      respond(200, 'Sign-in received', 'You can close this window and return to Daymail.');
      return;
    }
    if (error) {
      const text = oauthErrorText(def, error, url.searchParams.get('error_description'));
      respond(200, 'Sign-in not completed', text);
      finish(new Error(text));
      return;
    }
    codeReceived = true;
    try {
      const tokens = await exchangeAuthorizationCode({
        provider: def,
        code,
        codeVerifier: pkce.verifier,
        redirectUri,
        clientId,
        clientSecret,
        fetchImpl,
      });
      const profile = profileFromClaims(
        await verifyIdToken(tokens.idToken, { provider: def.id, clientId, fetchImpl }),
      );
      if (!profile.email) {
        respond(200, 'Sign-in problem', 'Daymail could not read the email address. Return to Daymail and try again.');
        finish(
          new Error(
            `Daymail could not read the email address from the ${def.label} sign-in response. Try again.`,
          ),
        );
        return;
      }
      respond(200, 'Daymail is connected', 'You can close this window and return to Daymail.');
      finish(null, { tokens, profile });
    } catch (exchangeError) {
      const message = exchangeError && exchangeError.message ? exchangeError.message : 'Sign-in failed.';
      respond(200, 'Sign-in problem', message);
      finish(exchangeError instanceof Error ? exchangeError : new Error(message));
    }
  });

  server.on('error', () => {
    finish(new Error('Could not start the sign-in listener. Close Daymail and try again.'));
  });

  server.listen(0, def.loopbackHost, () => {
    if (settled) return;
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    if (!port) {
      finish(new Error('Could not start the sign-in listener. Close Daymail and try again.'));
      return;
    }
    redirectUri = `http://${def.loopbackHost}:${port}`;
    const authUrl = buildAuthorizationUrl(def, {
      clientId,
      redirectUri,
      state,
      codeChallenge: pkce.challenge,
    });
    timer = setTimeout(() => {
      finish(new Error('The sign-in timed out. Try again.'));
    }, timeoutMs);
    try {
      Promise.resolve(openUrl(authUrl)).catch(() => {
        finish(new Error('Could not open the web browser for sign-in. Check that a browser is installed.'));
      });
    } catch {
      finish(new Error('Could not open the web browser for sign-in. Check that a browser is installed.'));
    }
  });

  return { promise, cancel };
}

module.exports = {
  PROVIDER_IDS,
  providerDefinition,
  buildAuthorizationUrl,
  refreshAccessToken,
  revokeToken,
  createLoopbackFlow,
};
