'use strict';

// Local only: supply clean, dependency-installed baseline/candidate worktrees,
// their full SHAs, and a local PostgreSQL bin directory (initdb/postgres).
// This proves source-revision compatibility on a new disposable cluster,
// not a historical container build, a hosted preview or production rollback.

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createRequire } = require('node:module');

const LOOPBACK = '127.0.0.1';
const E2E_HEADERS = { 'x-eventflow-e2e': 'backend-suite' };
const PLAN_BODY = {
  name: 'Synthetic rollback project',
  eventType: 'Carpentry',
  location: 'Cardiff',
};
const START_COMMANDS = new Map([
  [
    'node -r ./services/backgroundJobTelemetryBridge.js server.js',
    ['-r', './services/backgroundJobTelemetryBridge.js', 'server.js'],
  ],
  ['node scripts/start-web.js', ['scripts/start-web.js']],
]);

function verifyCheckout(directory, revision) {
  const cwd = fs.realpathSync(directory);
  assert.match(revision || '', /^[a-f0-9]{40}$/, 'Supply a full Git revision');
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  assert.equal(git(['rev-parse', 'HEAD']), revision, 'Checkout does not match approved revision');
  assert.equal(
    git(['status', '--porcelain', '--untracked-files=no']),
    '',
    'Tracked source must be clean'
  );
  const expectedNode = fs.readFileSync(path.join(cwd, '.node-version'), 'utf8').trim();
  assert.equal(process.versions.node, expectedNode, 'Run with the checkout’s pinned Node version');
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  const command = START_COMMANDS.get(manifest.scripts.start);
  assert.ok(command, 'Unknown start command; do not execute arbitrary shell scripts');
  return { cwd, revision, command };
}

async function allocatePorts() {
  const servers = [net.createServer(), net.createServer()];
  try {
    await Promise.all(
      servers.map(
        server =>
          new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, LOOPBACK, resolve);
          })
      )
    );
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  }
}

function startChild(file, args, opts, log) {
  const fd = fs.openSync(log, 'w');
  const child = spawn(file, args, {
    ...opts,
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  const state = { child, log, result: null };
  child.once('error', error => {
    state.result = { code: 1, signal: error.code || error.name };
  });
  child.once('exit', (code, signal) => {
    state.result = { code, signal };
  });
  return state;
}

async function waitFor(action, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await action();
    if (result) {
      return result;
    }
    await delay(75);
  }
  throw Error(`Timed out waiting for ${label}`);
}

function signalOwnedGroup(state, signal) {
  if (!state?.child.pid) {
    return false;
  }
  try {
    return process.kill(-state.child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') {
      throw error;
    }
    return false;
  }
}

async function closeChild(state, signal = 'SIGTERM') {
  let drained = false;
  try {
    if (!state.result) {
      state.child.kill(signal);
    }
    const result = await waitFor(() => state.result, 12000, `shutdown: ${state.log}`);
    assert.deepEqual(result, { code: 0, signal: null }, `Unclean shutdown: ${state.log}`);
    await waitFor(() => !signalOwnedGroup(state, 0), 1000, `process group exit: ${state.log}`);
    drained = true;
  } finally {
    if (!drained) {
      // All processes in this group were started solely for this rehearsal.
      signalOwnedGroup(state, 'SIGKILL');
    }
  }
}

async function startDatabase(context) {
  const environment = { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH };
  execFileSync(
    path.join(context.pgBin, 'initdb'),
    ['-D', context.data, '-U', 'staging_fixture', '--locale=C', '-E', 'UTF8', '--auth=trust'],
    { env: environment, stdio: 'ignore' }
  );
  const pg = startChild(
    path.join(context.pgBin, 'postgres'),
    [
      '-D',
      context.data,
      '-h',
      LOOPBACK,
      '-p',
      String(context.pgPort),
      '-c',
      'unix_socket_directories=',
    ],
    { env: environment },
    path.join(context.scratch, 'postgres.log')
  );
  context.pg = pg;
  await waitFor(
    () => {
      assert.equal(pg.result, null, 'Disposable PostgreSQL stopped before startup');
      return fs.readFileSync(pg.log, 'utf8').includes('database system is ready');
    },
    10000,
    'disposable PostgreSQL'
  );
  const client = new context.Client({
    connectionString: context.databaseUrl.replace(/\/nowtrades_e2e$/, '/postgres'),
  });
  await client.connect();
  try {
    await client.query('CREATE DATABASE nowtrades_e2e');
    const result = await client.query('SHOW server_version');
    context.report.postgresql = result.rows[0].server_version;
  } finally {
    await client.end();
  }
}

function request(context, method, endpoint, options = {}) {
  // Keep local path validation and request construction within the rejection contract.
  return Promise.resolve().then(() => {
    const { body, cookie } = options;
    assert.ok(endpoint.startsWith('/') && !endpoint.startsWith('//'), 'Only synthetic local paths');
    return fetch(context.origin + endpoint, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      headers: {
        ...E2E_HEADERS,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  });
}

async function checked(context, method, endpoint, expected, options) {
  const response = await request(context, method, endpoint, options);
  assert.equal(response.status, expected, `${method} ${endpoint}`);
  return response;
}

async function signIn(context, users, role) {
  const { email, password } = users[role];
  assert.match(email, /@example\.test$/, 'Only synthetic accounts may sign in');
  const login = await checked(context, 'POST', '/api/auth/login', 200, {
    body: { email, password, remember: false },
  });
  const cookie = login.headers
    .getSetCookie()
    .map(item => item.split(';')[0])
    .join('; ');
  assert.match(cookie, /(?:^|; )token=/);
  const me = await checked(context, 'GET', '/api/auth/me', 200, { cookie });
  const session = await me.json();
  assert.equal(session.user.role, role);
  assert.equal(session.user.id, users[role].id);
  return cookie;
}

async function checkRoles(context, users, evidence) {
  const customer = await signIn(context, users, 'customer');
  const supplier = await signIn(context, users, 'supplier');
  await signIn(context, users, 'admin');
  evidence.roles = ['customer', 'supplier', 'admin'];
  return { customer, supplier };
}

function startWeb(context, stage, checkout) {
  return startChild(
    process.execPath,
    checkout.command,
    {
      cwd: checkout.cwd,
      // Do not pass through any real credentials, proxies or provider configuration.
      env: {
        PATH: process.env.PATH,
        HOME: context.scratch,
        NODE_ENV: 'test',
        NODE_OPTIONS: `--require=${JSON.stringify(__filename)}`,
        NOWTRADES_REHEARSAL_PORT: String(context.webPort),
        NOWTRADES_LOCAL_ACCEPTANCE: 'true',
        NOWTRADES_PRIVATE_DEMO: 'true',
        E2E_MODE: 'full',
        CI: 'true',
        DATABASE_URL: context.databaseUrl,
        BASE_URL: context.origin,
        PORT: String(context.webPort),
        JWT_SECRET: context.secret,
        EMAIL_ENABLED: 'false',
        WEBSOCKET_MODE: 'off',
        MONGO_REPLICA_SET: 'true',
      },
    },
    path.join(context.scratch, `${stage}.log`)
  );
}

async function runStage(context, stage, checkout, action) {
  const state = startWeb(context, stage, checkout);
  const evidence = { stage, revision: checkout.revision, readiness: null };
  context.report.stages.push(evidence);
  try {
    const ready = await waitFor(
      async () => {
        assert.equal(state.result, null, `Server exited before readiness: ${state.log}`);
        if (!fs.readFileSync(state.log, 'utf8').includes('Background initialization complete')) {
          return false;
        }
        const response = await request(context, 'GET', '/api/ready').catch(() => null);
        return response?.ok && (await response.json());
      },
      30000,
      `verified app readiness: ${stage}`
    );
    assert.equal(ready.status, 'ready');
    evidence.readiness = 200;
    await action(evidence);
  } finally {
    await closeChild(state);
  }
  evidence.cleanStop = true;
}

async function rehearse(context, baseline, candidate) {
  let fixtures = null;
  let plan = null;
  await runStage(context, 'baseline', baseline, async evidence => {
    const seeded = await checked(context, 'POST', '/__e2e/seed', 201, {
      body: { runId: `rollback-${randomUUID()}` },
    });
    fixtures = await seeded.json();
    const { customer, supplier } = await checkRoles(context, fixtures.users, evidence);
    const created = await checked(context, 'POST', '/api/v1/me/plans', 200, {
      body: PLAN_BODY,
      cookie: customer,
    });
    plan = (await created.json()).plan;
    assert.equal(plan.userId, fixtures.users.customer.id);
    await checked(context, 'GET', `/api/v1/me/plans/${plan.id}`, 404, { cookie: supplier });
    evidence.project = 'created, owner verified, supplier denied';
  });
  const notes = 'Synthetic candidate write retained across code rollback';
  await runStage(context, 'candidate', candidate, async evidence => {
    const { customer, supplier } = await checkRoles(context, fixtures.users, evidence);
    const endpoint = `/api/v1/me/plans/${plan.id}`;
    const existing = await checked(context, 'GET', endpoint, 200, { cookie: customer });
    assert.equal((await existing.json()).plan.name, PLAN_BODY.name);
    await checked(context, 'PATCH', endpoint, 200, { body: { notes }, cookie: customer });
    await checked(context, 'GET', endpoint, 404, { cookie: supplier });
    evidence.project = 'baseline data recognised, updated, supplier denied';
  });
  await runStage(context, 'rollback', baseline, async evidence => {
    const { customer, supplier } = await checkRoles(context, fixtures.users, evidence);
    const endpoint = `/api/v1/me/plans/${plan.id}`;
    const restored = await checked(context, 'GET', endpoint, 200, { cookie: customer });
    const retained = (await restored.json()).plan;
    assert.equal(retained.notes, notes);
    assert.equal(retained.userId, fixtures.users.customer.id);
    await checked(context, 'GET', endpoint, 404, { cookie: supplier });
    evidence.project = 'candidate data readable on baseline, owner retained, supplier denied';
  });
}

function pinListenerToLoopback(port) {
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function pinnedListen(...args) {
    if (String(args[0]) === port && args[1] === '0.0.0.0') {
      // Rehearsal safety only. The tracked listener code is not modified.
      const [, , ...rest] = args;
      return listen.call(this, Number(port), LOOPBACK, ...rest);
    }
    return listen.apply(this, args);
  };
}

async function main([baselineDir, baselineSha, candidateDir, candidateSha, pgBin]) {
  const baseline = verifyCheckout(baselineDir, baselineSha);
  const candidate = verifyCheckout(candidateDir, candidateSha);
  const [pgPort, webPort] = await allocatePorts();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nowtrades-rehearsal-'));
  const { Client } = createRequire(path.join(candidate.cwd, 'package.json'))('pg');
  const report = { scope: 'local synthetic code rollback', node: process.version, stages: [] };
  const context = {
    report,
    scratch,
    pgPort,
    webPort,
    Client,
    pg: null,
    pgBin: fs.realpathSync(pgBin),
    data: path.join(scratch, 'pgdata'),
    secret: randomUUID(),
    origin: `http://${LOOPBACK}:${webPort}`,
    databaseUrl: `postgresql://staging_fixture@${LOOPBACK}:${pgPort}/nowtrades_e2e`,
  };
  try {
    await startDatabase(context);
    await rehearse(context, baseline, candidate);
  } finally {
    if (context.pg) {
      await closeChild(context.pg, 'SIGINT');
    }
    if (fs.existsSync(context.data)) {
      fs.rmSync(context.data, { recursive: true, force: true });
    }
    console.error(`Synthetic process logs: ${scratch}`);
  }
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else if (/^\d+$/.test(process.env.NOWTRADES_REHEARSAL_PORT || '')) {
  pinListenerToLoopback(process.env.NOWTRADES_REHEARSAL_PORT);
}
