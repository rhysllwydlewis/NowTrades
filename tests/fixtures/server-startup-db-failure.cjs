// This preload never starts a database connection. It substitutes only the
// connect/close methods to verify actual server startup and teardown.
const db = require('../../db');
db.connect = () =>
  new Promise((_, reject) =>
    setTimeout(
      () => reject(Object.assign(new Error('synthetic failure'), { code: 'FIXTURE_DB_DOWN' })),
      100
    )
  );
// The historic aliases close over the original connect function. Mock them as
// well so import-time index/queue probes cannot reach a database or DNS.
db.getDb = db.connect;
db.getCollection = db.connect;
db.close = async () => {
  if (process.env.FIXTURE_SIGNAL_DURING_ROLLBACK) {
    process.stdout.write('Synthetic database cleanup started\n');
    process.kill(process.pid, process.env.FIXTURE_SIGNAL_DURING_ROLLBACK);
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  process.stdout.write('Synthetic database cleanup completed\n');
};
