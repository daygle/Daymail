'use strict';

/**
 * Focused check: concurrent OAuth token refresh with two accounts.
 *
 * Runs the real account store, OAuth service, and OAuth client in Electron.
 * Only the Google token endpoint answer is stubbed. Two expired Google accounts
 * start a refresh at the same time; the answers come back in reverse order.
 * Each account must get its own tokens and save them to its own record.
 *
 * Run: npm run test:oauth-refresh
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');

const ELECTRON_DIR = path.join(__dirname, '..', 'electron');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'daymail-oauth-refresh-'));
app.setPath('userData', userData);

process.env.DAYMAIL_GOOGLE_CLIENT_ID = 'test-client-id';
process.env.DAYMAIL_GOOGLE_CLIENT_SECRET = 'test-client-secret';

function secret(value) {
  return { scheme: 'base64', value: Buffer.from(value, 'utf8').toString('base64') };
}

function oauthAccount(id, email, provider, accessToken, refreshToken, expiresAt) {
  return {
    id,
    name: id,
    email,
    auth: 'oauth',
    provider,
    imap: { host: '127.0.0.1', port: 1, secure: false },
    smtp: { host: '127.0.0.1', port: 1, secure: false },
    caldav: { url: '' },
    allowSelfSigned: false,
    oauth: {
      accessToken: secret(accessToken),
      refreshToken: secret(refreshToken),
      expiresAt,
    },
  };
}

const now = Date.now();
const accounts = [
  // Active account with a valid token. It must stay untouched and stay active.
  oauthAccount('acc-active', 'active@daymail.test', 'microsoft', 'active-access', 'active-refresh', now + 3600000),
  oauthAccount('acc-a', 'a@daymail.test', 'google', 'old-access-a', 'refresh-a', now - 60000),
  oauthAccount('acc-b', 'b@daymail.test', 'google', 'old-access-b', 'refresh-b', now - 60000),
  oauthAccount('acc-c', 'c@daymail.test', 'google', 'old-access-c', 'refresh-c', now - 60000),
];
fs.writeFileSync(
  path.join(userData, 'accounts.json'),
  JSON.stringify({ version: 3, activeId: 'acc-active', accounts }),
);

const calls = [];
const responders = new Map();

global.fetch = async (url, init) => {
  const params = Object.fromEntries(new URLSearchParams(String((init && init.body) || '')));
  calls.push({ url, params });
  if (url !== 'https://oauth2.googleapis.com/token') throw new Error(`Unexpected request: ${url}`);
  return new Promise((resolve) => {
    responders.set(params.refresh_token, (data) => {
      responders.delete(params.refresh_token);
      resolve({ ok: true, status: 200, json: async () => data });
    });
  });
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForResponder(refreshToken, timeoutMs = 3000) {
  const started = Date.now();
  while (!responders.has(refreshToken)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for the token request of ${refreshToken}`);
    }
    await sleep(5);
  }
  return responders.get(refreshToken);
}

function within(promise, label, timeoutMs = 3000) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), timeoutMs);
    }),
  ]);
}

async function run() {
  const store = require(path.join(ELECTRON_DIR, 'account-store.cjs'));
  const oauth = require(path.join(ELECTRON_DIR, 'oauth-service.cjs'));

  // 1. Two different accounts refresh at the same time. Answer B first, A second.
  const pendingA = oauth.getAccessToken(store.getFullAccount('acc-a'));
  const pendingB = oauth.getAccessToken(store.getFullAccount('acc-b'));
  const answerB = await waitForResponder('refresh-b');
  const answerA = await waitForResponder('refresh-a');
  assert.strictEqual(calls.length, 2, 'each account must send its own token request');

  answerB({ access_token: 'new-access-b', expires_in: 3600 });
  const tokenB = await within(pendingB, 'account B refresh');
  assert.strictEqual(tokenB, 'new-access-b', 'account B must get its own access token');

  answerA({ access_token: 'new-access-a', refresh_token: 'refresh-a-new', expires_in: 3600 });
  const tokenA = await within(pendingA, 'account A refresh');
  assert.strictEqual(tokenA, 'new-access-a', 'account A must get its own access token');

  const storedA = store.getFullAccount('acc-a');
  const storedB = store.getFullAccount('acc-b');
  assert.strictEqual(storedA.oauth.accessToken, 'new-access-a');
  assert.strictEqual(storedA.oauth.refreshToken, 'refresh-a-new');
  assert.strictEqual(storedB.oauth.accessToken, 'new-access-b');
  assert.strictEqual(storedB.oauth.refreshToken, 'refresh-b');
  console.log('TWO_ACCOUNTS_INTERLEAVED ok');

  // 2. Two calls for the same account share one request.
  const callsBeforeC = calls.length;
  const pendingC1 = oauth.getAccessToken(store.getFullAccount('acc-c'));
  const pendingC2 = oauth.getAccessToken(store.getFullAccount('acc-c'));
  const answerC = await waitForResponder('refresh-c');
  await sleep(20);
  assert.strictEqual(calls.length, callsBeforeC + 1, 'same account must share one token request');
  answerC({ access_token: 'new-access-c', expires_in: 3600 });
  const [tokenC1, tokenC2] = await Promise.all([
    within(pendingC1, 'account C refresh 1'),
    within(pendingC2, 'account C refresh 2'),
  ]);
  assert.strictEqual(tokenC1, 'new-access-c');
  assert.strictEqual(tokenC2, 'new-access-c');
  const storedC = store.getFullAccount('acc-c');
  assert.strictEqual(storedC.oauth.accessToken, 'new-access-c');
  assert.strictEqual(storedC.oauth.refreshToken, 'refresh-c');
  console.log('SAME_ACCOUNT_SINGLE_REQUEST ok');

  // 3. The finished refresh is cleared, so a later refresh starts a new request.
  const pendingB2 = oauth.getAccessToken({
    ...storedB,
    oauth: { ...storedB.oauth, expiresAt: 0 },
  });
  const answerB2 = await waitForResponder('refresh-b');
  answerB2({ access_token: 'newer-access-b', expires_in: 3600 });
  assert.strictEqual(await within(pendingB2, 'account B second refresh'), 'newer-access-b');
  assert.strictEqual(store.getFullAccount('acc-b').oauth.accessToken, 'newer-access-b');
  console.log('IN_FLIGHT_CLEARED_AFTER_REFRESH ok');

  // 4. Other account, active id, and encryption at rest are unchanged.
  assert.strictEqual(store.getActiveId(), 'acc-active');
  assert.strictEqual(store.getFullAccount('acc-active').oauth.accessToken, 'active-access');
  assert.strictEqual(store.getFullAccount('acc-active').oauth.refreshToken, 'active-refresh');
  const raw = fs.readFileSync(path.join(userData, 'accounts.json'), 'utf8');
  for (const value of [
    'new-access-a',
    'new-access-b',
    'newer-access-b',
    'new-access-c',
    'refresh-a-new',
    'active-access',
    'active-refresh',
    'old-access-a',
    'old-access-b',
    'old-access-c',
  ]) {
    assert.ok(!raw.includes(value), `plain text secret on disk: ${value}`);
  }
  assert.ok(calls.every((call) => call.url === 'https://oauth2.googleapis.com/token'));
  console.log('ACTIVE_ACCOUNT_AND_ENCRYPTION ok');
  console.log('ALL CONCURRENT OAUTH REFRESH CHECKS PASSED');
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    await run();
  } catch (error) {
    code = 1;
    console.error('FAIL', (error && error.stack) || error);
  } finally {
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch {
      // The temp folder can stay if it is still locked on Windows.
    }
    app.exit(code);
  }
});
