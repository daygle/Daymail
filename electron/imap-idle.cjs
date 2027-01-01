'use strict';

const mail = require('./mail-service.cjs');

// Keep the live connection alive and detect dead sockets without waiting for
// the normal sync timeout. ImapFlow restarts IDLE itself at maxIdleTime.
const WATCHER_CLIENT_OPTIONS = {
  disableAutoIdle: true,
  socketTimeout: 10 * 60 * 1000,
  maxIdleTime: 5 * 60 * 1000,
};

const RECONNECT_DELAYS_MS = [2000, 5000, 10000, 30000, 60000];

function supportsIdle(client) {
  const capabilities = client && client.capabilities;
  if (!capabilities || typeof capabilities.has !== 'function') return false;
  if (capabilities.has('IDLE')) return true;
  // RFC 9051 folds IDLE into IMAP4rev2.
  return capabilities.has('IMAP4rev2') && !capabilities.has('IMAP4rev1');
}

/**
 * Keep one IMAP connection in IDLE on the account's Inbox folder. Calls
 * onNewMail when the server reports more messages in that folder. Reconnects
 * after connection loss. If the server does not support IDLE, reports
 * supported: false and stops; the normal check interval still syncs mail.
 */
function startInboxWatcher(account, handlers = {}) {
  const label = account && (account.email || account.name) ? account.email || account.name : 'account';
  const state = {
    accountId: account.id,
    connected: false,
    supported: true,
    reconnecting: false,
  };
  let stopped = false;
  let unsupported = false;
  let client = null;
  let reconnectTimer = null;
  let attempt = 0;
  let lastCount = null;
  let watchPath =
    account && account.folderRoles && account.folderRoles.inbox
      ? String(account.folderRoles.inbox)
      : 'INBOX';

  const emitState = (patch) => {
    if (stopped || unsupported) return;
    Object.assign(state, patch);
    if (typeof handlers.onState === 'function') {
      try {
        handlers.onState({ ...state });
      } catch {
        // Ignore state listener errors.
      }
    }
  };

  const announceNewMail = (count, prevCount) => {
    if (typeof handlers.onNewMail !== 'function') return;
    try {
      handlers.onNewMail({ accountId: account.id, count, prevCount });
    } catch (error) {
      console.warn('Daymail instant mail handler failed:', error && error.message);
    }
  };

  const markUnsupported = () => {
    if (unsupported) return;
    unsupported = true;
    state.connected = false;
    state.supported = false;
    state.reconnecting = false;
    if (typeof handlers.onState === 'function') {
      try {
        handlers.onState({ ...state });
      } catch {
        // Ignore state listener errors.
      }
    }
  };

  const closeClient = (target) => {
    if (!target) return Promise.resolve();
    return mail.closeImap(target).catch(() => undefined);
  };

  const scheduleReconnect = (resetAttempt) => {
    if (stopped || unsupported || reconnectTimer) return;
    if (resetAttempt) attempt = 0;
    const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
    attempt += 1;
    emitState({ connected: false, reconnecting: true });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
    if (reconnectTimer && typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
  };

  async function connect() {
    if (stopped || unsupported) return;
    let next;
    try {
      const source =
        typeof handlers.resolveAccount === 'function' ? handlers.resolveAccount() : account;
      if (!source) {
        markUnsupported();
        return;
      }
      watchPath =
        source.folderRoles && source.folderRoles.inbox
          ? String(source.folderRoles.inbox)
          : 'INBOX';
      next = await mail.createImapClient(source, WATCHER_CLIENT_OPTIONS);
    } catch (error) {
      if (!stopped && !unsupported) {
        if (attempt === 0) {
          console.warn(`Daymail instant mail failed for ${label}:`, error && error.message);
        }
        scheduleReconnect(false);
      }
      return;
    }
    if (stopped || unsupported) {
      await closeClient(next);
      return;
    }

    client = next;
    let done = false;
    let established = false;
    let lastError = null;

    const handleLost = (error, wasEstablished) => {
      if (done) return;
      done = true;
      if (client === next) client = null;
      if (stopped || unsupported) {
        void closeClient(next);
        return;
      }
      if (error && (wasEstablished || attempt === 0)) {
        console.warn(`Daymail instant mail failed for ${label}:`, error && error.message);
      }
      void closeClient(next);
      scheduleReconnect(wasEstablished);
    };

    next.on('error', (error) => {
      lastError = error;
    });
    next.on('close', () => {
      handleLost(lastError, established);
    });

    try {
      await next.connect();
      if (stopped || unsupported || done) {
        await closeClient(next);
        return;
      }
      const box = await next.mailboxOpen(watchPath);
      if (stopped || unsupported || done) {
        await closeClient(next);
        return;
      }
      if (!supportsIdle(next)) {
        done = true;
        markUnsupported();
        void closeClient(next);
        return;
      }

      const initialCount = typeof box.exists === 'number' ? box.exists : 0;
      if (lastCount != null && initialCount > lastCount) {
        announceNewMail(initialCount, lastCount);
      }
      lastCount = initialCount;
      established = true;
      attempt = 0;
      emitState({ connected: true, supported: true, reconnecting: false });

      next.on('exists', (data) => {
        if (stopped || unsupported || done) return;
        if (!data || String(data.path || '').toLowerCase() !== watchPath.toLowerCase()) return;
        const previous = typeof data.prevCount === 'number' ? data.prevCount : lastCount;
        if (typeof data.count === 'number') lastCount = data.count;
        if (typeof data.count === 'number' && (previous == null || data.count > previous)) {
          announceNewMail(data.count, previous);
        }
      });

      while (!stopped && !unsupported && !done && next.usable) {
        const result = await next.idle();
        if (stopped || unsupported || done) break;
        if (result === false) {
          if (next.skipIdle) {
            done = true;
            markUnsupported();
            void closeClient(next);
          } else {
            handleLost(new Error('IMAP IDLE failed'), true);
          }
          break;
        }
      }
      if (!stopped && !unsupported && !done) {
        handleLost(lastError, established);
      }
    } catch (error) {
      if (!stopped && !unsupported && !done) {
        handleLost(error, established);
      } else if (!stopped && !unsupported) {
        void closeClient(next);
      }
    }
  }

  void connect();

  return {
    accountId: account.id,
    stop() {
      if (stopped) return;
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const active = client;
      client = null;
      if (active) void closeClient(active);
    },
    isStopped() {
      return stopped;
    },
    isConnected() {
      return Boolean(client && client.usable && state.connected);
    },
  };
}

module.exports = { startInboxWatcher, WATCHER_CLIENT_OPTIONS, RECONNECT_DELAYS_MS };
