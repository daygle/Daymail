'use strict';

/**
 * Run tasks in order per account. Tasks for different accounts can run at the
 * same time. A task that touches two accounts waits for both account queues
 * and blocks both until it finishes.
 */
function createAccountQueue() {
  const tails = new Map();

  function exclusive(accountIds, task) {
    const raw = Array.isArray(accountIds) ? accountIds : [accountIds];
    const keys = [...new Set(raw.filter((key) => typeof key === 'string' && key))].sort();
    if (keys.length === 0) keys.push('__global__');
    const previous = keys.map((key) => tails.get(key) || Promise.resolve());
    const ready = Promise.all(previous).then(() => undefined);
    const run = ready.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    for (const key of keys) tails.set(key, tail);
    tail.then(() => {
      for (const key of keys) {
        if (tails.get(key) === tail) tails.delete(key);
      }
    });
    return run;
  }

  return exclusive;
}

module.exports = { createAccountQueue };
