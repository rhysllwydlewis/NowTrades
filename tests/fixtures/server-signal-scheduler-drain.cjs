// Drive the actual HTTP server and node-schedule lifecycle with no real data,
// senders, or external credentials. Explicitly trigger the first badge tick.
const db = require('../../db');
const data = require('../../db-unified');
const schedule = require('node-schedule');
const badges = require('../../utils/badgeManagement');
const actionPrompts = require('../../services/actionPromptScheduler');
const startupWork = require('../../utils/startupWork');
const note = text => process.stdout.write(text + '\n');
process.once('beforeExit', code => note('Event loop drained naturally: ' + code));
const syntheticUnavailable = async () => {
  throw new Error('No real database in lifecycle test');
};
db.getDb = syntheticUnavailable;
db.connect = syntheticUnavailable;
data.initializeDatabase = async () => 'mongodb';
data.getStatus = async () => ({ backend: 'mongodb', engine: 'postgresql', connected: true });
require('../../seed').seed = async () => {};
require('../../utils/profileViewRetention').startProfileViewExpiryBackfill = () => {};

// When explicitly requested, verify both migration stages against only synthetic records.
if (process.env.FIXTURE_VERIFY_LEGACY_MIGRATION === 'true') {
  const store = require('../../store');
  const originalRead = store.read;
  store.read = name => {
    if (name === 'threads') {
      return [
        { id: 'existing-thread' },
        { id: 'new-thread', customerId: 'customer', recipientId: 'trader' },
      ];
    }
    if (name === 'messages') {
      return [
        { id: 'existing-message' },
        { id: 'new-message', fromUserId: 'trader', text: 'Synthetic message' },
      ];
    }
    return originalRead(name);
  };
  db.getDb = async () => ({
    collection: name => ({
      findOne: async ({ id }) => (id.startsWith('existing-') ? { id } : null),
      insertOne: async doc => note('Synthetic legacy insert ' + name + ' ' + JSON.stringify(doc)),
    }),
  });
}

let finishBadge;
let finishJob;
let releaseStartupWork;
let badgeTimer;
const interval = global.setInterval;
const clear = global.clearInterval;
global.setInterval = (fn, ms, ...args) => {
  const timer = interval(fn, ms, ...args);
  if (ms === 97 * 60 * 60 * 1000 && !badgeTimer) {
    badgeTimer = timer;
    queueMicrotask(() => fn(...args));
  }
  return timer;
};
global.clearInterval = timer => {
  if (timer === badgeTimer && badgeTimer) note('Tracked badge timer cleared');
  return clear(timer);
};

badges.initializeDefaultBadges = async () => {};
badges.evaluateAllSupplierBadges = () =>
  new Promise(resolve => {
    finishBadge = resolve;
    note('Badge evaluation entered');
    startupWork.enqueueStartupWork('synthetic-startup-work', async () => {
      note('Synthetic startup work entered');
      await new Promise(resolveWork => {
        releaseStartupWork = resolveWork;
      });
      note('Synthetic startup work completed');
    });
    schedule.scheduleJob('synthetic-drain-job', new Date(Date.now() + 30), async () => {
      note('Real scheduled job entered');
      await new Promise(done => {
        finishJob = done;
        process.kill(process.pid, 'SIGTERM');
        process.kill(process.pid, 'SIGINT');
      });
      note('Real scheduled job completed');
    });
  });

const drainJobs = schedule.gracefulShutdown;
schedule.gracefulShutdown = async () => {
  note('Global scheduled job drain started');
  const result = drainJobs();
  if (process.env.FIXTURE_THROW_DURING_DRAIN === 'true') {
    setImmediate(() => {
      throw Error('Synthetic uncaught error during drain');
    });
  }
  setImmediate(() => {
    note('Badge evaluation released');
    finishBadge();
    finishJob();
  });
  await result;
  note('Global scheduled job drain completed');
  releaseStartupWork();
};

const stopActionPrompts = actionPrompts.stopActionPromptScheduling;
actionPrompts.stopActionPromptScheduling = async () => {
  note('Action prompt drain started');
  await stopActionPrompts();
};

const stopStartupWork = startupWork.stopStartupWork;
startupWork.stopStartupWork = () => {
  note('Startup registry drain started');
  const drain = stopStartupWork();
  const admitted = startupWork.enqueueStartupWork('unexpected-after-shutdown', () => {
    note('Unexpected startup work after shutdown');
  });
  note('Startup registry admitted after shutdown: ' + admitted);
  return drain;
};

db.close = async () => note('Database cleanup started');
const cache = require('../../cache');
cache.close = async () => note('Cache cleanup started');
