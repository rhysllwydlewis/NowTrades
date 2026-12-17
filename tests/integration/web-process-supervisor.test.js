/** @jest-environment node */
'use strict';

const path = require('node:path');
const { spawn, fork } = require('node:child_process');
const { once } = require('node:events');
const { supervise, HARD_LIMIT_MS } = require('../../utils/webProcessSupervisor');

const root = path.resolve(__dirname, '../..');
const fixture = path.join(root, 'tests/fixtures/supervised-web-child.cjs');

function launch(mode, overrides) {
  return supervise(fixture, {
    argv: [mode],
    startupMs: 1500,
    shutdownMs: 350,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    log: () => undefined,
    ...overrides,
  });
}

function waitForFixture(child) {
  return new Promise((resolve, reject) => {
    const exited = () => {
      child.off('message', mounted);
      reject(Error('Child exited before the fixture mounted'));
    };
    const mounted = message => {
      if (message.type === 'fixture-mounted') {
        child.off('message', mounted);
        child.off('exit', exited);
        resolve(message);
      }
    };
    child.on('message', mounted);
    child.once('exit', exited);
  });
}

test.each(['blocked-before-listener', 'blocked-startup'])(
  'startup hard deadline terminates a real child with a frozen JS event loop (%s)',
  async mode => {
    const { child, done } = launch(mode, { startupMs: 1200 });
    await waitForFixture(child);
    expect(await done).toEqual({ code: 1, forced: true, signal: 'SIGKILL', phase: 'startup' });
  }
);

test.each([
  ['graceful', 0],
  ['fatal-overlap', 1],
])('verified HTTP child drains naturally and preserves status for %s', async (mode, code) => {
  const { child, stop, done } = launch(mode);
  const { port } = await waitForFixture(child);
  const response = await fetch(`http://127.0.0.1:${port}`);
  expect(await response.text()).toBe('isolated lifecycle fixture');
  stop('SIGTERM');
  stop('SIGINT');
  expect(await done).toEqual({ code, forced: false, signal: null, phase: 'draining' });
});

test('shutdown deadline still terminates a child whose drain freezes its JS thread', async () => {
  const { child, stop, done } = launch('blocked-drain');
  await waitForFixture(child);
  stop('SIGTERM');
  expect(await done).toEqual({ code: 1, forced: true, signal: 'SIGKILL', phase: 'draining' });
  expect(HARD_LIMIT_MS).toBe(30000);
});

test('owner still bounds a frozen child that unexpectedly loses private IPC', async () => {
  const { child, done } = launch('blocked-after-ready');
  await waitForFixture(child);
  child.disconnect();
  expect(await done).toEqual({ code: 1, forced: true, signal: 'SIGKILL', phase: 'draining' });
});

test('a failed rollback cannot regain admission or extend its earlier deadline', async () => {
  const { child, stop, done } = launch('rollback', { startupMs: 1200, shutdownMs: 2500 });
  await waitForFixture(child);
  stop('SIGINT');
  expect(await done).toEqual({ code: 1, forced: true, signal: 'SIGKILL', phase: 'rollback' });
});

test('internal runtime cannot be launched directly without an owning supervisor', async () => {
  const child = spawn(process.execPath, ['server-runtime.js'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', data => {
    logs += data.toString();
  });
  child.stderr.on('data', data => {
    logs += data.toString();
  });
  const [code, signal] = await once(child, 'close');
  expect(code).toBe(1);
  expect(signal).toBeNull();
  expect(logs).toContain('Launch the NowTrades web server with node server.js');
  expect(logs).not.toContain('Server is now accepting requests');
});

test('the raw runtime rejects a plain fork with a mismatched process identity', async () => {
  const child = fork(path.join(root, 'server-runtime.js'), [], {
    env: { ...process.env, NOWTRADES_WEB_SUPERVISOR_PID: '0' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const chunks = [];
  child.stderr.on('data', data => chunks.push(data));
  const [code, signal] = await once(child, 'close');
  expect(code).toBe(1);
  expect(signal).toBeNull();
  expect(Buffer.concat(chunks).toString()).toContain(
    'Launch the NowTrades web server with node server.js'
  );
});

test.each([
  ['graceful', 'SIGINT', 0, 'Synthetic worker exited on signal'],
  ['blocked-worker', 'SIGTERM', 1, 'worker shutdown deadline exceeded'],
  ['worker-exits', null, 5, 'worker exited unexpectedly'],
])('production parent reaps both children: %s', async (mode, signal, expected, evidence) => {
  const child = spawn(
    process.execPath,
    ['tests/fixtures/production-supervisor-children.cjs', mode],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let output = '';
  let sent = false;
  const collect = data => {
    output += data.toString();
    if (
      signal &&
      !sent &&
      ['web', 'worker'].every(name => output.includes(`Synthetic ${name} mounted`))
    ) {
      sent = child.kill(signal);
    }
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const [code, signalCode] = await once(child, 'close');
  expect(signalCode).toBeNull();
  expect(code).toBe(expected);
  expect(output).toContain(evidence);
  if (signal) {
    expect(sent).toBe(true);
    expect(output).toContain('Synthetic web exited on signal');
  }
});
