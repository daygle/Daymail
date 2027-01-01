'use strict';

const crypto = require('node:crypto');

/**
 * Calendar events that the user deleted. Each one waits a few seconds before it
 * is deleted on the server, so that Undo can keep the whole event.
 */
function createEventDeletes({ deleteEvent, delayMs, notify }) {
  const entries = new Map();

  function start(entry) {
    clearTimeout(entry.timer);
    const { id, accountId, eventId, scope } = entry;
    entry.work ??= (async () => {
      try {
        const result = await deleteEvent({ id: eventId, scope, accountId });
        notify({ status: 'deleted', id, accountId, result });
      } catch (error) {
        notify({
          status: 'failed',
          id,
          accountId,
          error: (error && error.message) || 'The event could not be deleted.',
        });
      } finally {
        entries.delete(id);
      }
    })();
    return entry.work;
  }

  function add({ id: eventId, scope, accountId } = {}) {
    if (!eventId || !accountId) throw new Error('Daymail could not find that event.');
    const entry = {
      id: crypto.randomUUID(),
      eventId,
      scope: scope === 'series' ? 'series' : 'single',
      accountId,
    };
    entries.set(entry.id, entry);
    entry.timer = setTimeout(() => void start(entry), delayMs);
    return { id: entry.id };
  }

  /** Keep the event. Returns false when the server is deleting it already. */
  function undo(id) {
    const entry = entries.get(id);
    if (!entry || entry.work) return false;
    clearTimeout(entry.timer);
    entries.delete(id);
    return true;
  }

  /** Delete the waiting events now, in the order in which the user deleted them. */
  async function flush() {
    for (const entry of [...entries.values()]) await start(entry);
  }

  return { add, undo, flush, isBusy: () => entries.size > 0 };
}

module.exports = { createEventDeletes };
