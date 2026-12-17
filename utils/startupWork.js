'use strict';

const logger = require('./logger');

// These tasks are not node-schedule invocations. Track their immediates and
// returned promises separately so dependencies can stay open through shutdown.
const pending = new Set();
const running = new Set();
let shutdown = null;

function enqueueStartupWork(name, run) {
  if (shutdown) {
    return false;
  }
  const immediate = setImmediate(() => {
    pending.delete(immediate);
    const task = Promise.resolve().then(run);
    running.add(task);
    return task.then(
      () => running.delete(task),
      error => {
        running.delete(task);
        logger.error('Startup background work failed', { task: name, type: error?.name });
      }
    );
  });
  pending.add(immediate);
  return true;
}

function stopStartupWork() {
  if (!shutdown) {
    for (const immediate of pending) {
      clearImmediate(immediate);
    }
    pending.clear();
    // No deadline here. The server owns the shared bounded drain and must
    // keep its DB, cache and queue available while the started work completes.
    shutdown = Promise.allSettled([...running]).then(() => undefined);
  }
  return shutdown;
}

module.exports = { enqueueStartupWork, stopStartupWork };
