// Start the real MongoDB replica set for CI without Docker Hub or a Docker action.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MongoClient } = require('mongodb');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const mongoUri = 'mongodb://127.0.0.1:27017/admin?replicaSet=rs0';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startServer() {
  const replica = await MongoMemoryReplSet.create({
    binary: { version: '7.0.24', checkMD5: true },
    replSet: {
      name: 'rs0',
      count: 1,
      ip: '127.0.0.1',
      storageEngine: 'wiredTiger',
    },
    instanceOpts: [{ port: 27017 }],
  });
  console.log('MongoDB replica set ready');
  // The replica's child process retains a live event-loop handle. On runner
  // shutdown, await real cleanup and allow Node to exit naturally.
  await new Promise((resolve, reject) => {
    function stop() {
      replica.stop().then(resolve, reject);
    }
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  });
}

async function waitForPrimary(child, logPath) {
  const deadline = Date.now() + 360000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      break;
    }
    const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 });
    try {
      await client.connect();
      const hello = await client.db('admin').command({ hello: 1 });
      if (hello.isWritablePrimary && hello.setName === 'rs0') {
        console.log('MongoDB rs0 primary is accepting connections on 127.0.0.1:27017');
        return;
      }
    } catch {
      // mongod is downloading or the primary election is in progress.
    } finally {
      await client.close();
    }
    await sleep(1000);
  }
  child.kill('SIGTERM');
  if (fs.existsSync(logPath)) {
    console.error(fs.readFileSync(logPath, 'utf8').slice(-16000));
  }
  throw new Error('MongoDB replica set failed to become ready');
}

async function main() {
  if (process.argv.includes('--serve')) {
    await startServer();
    return;
  }
  if (process.env.CI !== 'true') {
    throw new Error('This script is intended for isolated CI runners only');
  }
  const logDir = fs.mkdtempSync(
    path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'nowtrades-ci-mongo-')
  );
  const logPath = path.join(logDir, 'mongo.log');
  const log = fs.openSync(logPath, 'wx', 0o600);
  const child = spawn(process.execPath, [__filename, '--serve'], {
    detached: true,
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  child.unref();
  await waitForPrimary(child, logPath);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
