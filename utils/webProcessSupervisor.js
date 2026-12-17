'use strict';

const { fork } = require('node:child_process');

const HARD_LIMIT_MS = 30_000;

function supervise(
  entry,
  {
    argv = [],
    execArgv = process.execArgv,
    env = process.env,
    startupMs = HARD_LIMIT_MS,
    shutdownMs = HARD_LIMIT_MS,
    stdio = ['ignore', 'inherit', 'inherit', 'ipc'],
    log = console.error,
  } = {}
) {
  const child = fork(entry, argv, {
    env: { ...env, NOWTRADES_WEB_SUPERVISOR_PID: String(process.pid) },
    execArgv,
    stdio,
  });
  let phase = 'startup';
  let desiredExitCode = 0;
  let timer = null;
  let deadlineAt = Infinity;
  let forwarded = false;
  let forced = false;
  let finished = false;
  const { promise: done, resolve: settle } = Promise.withResolvers();

  function arm(ms) {
    const candidate = performance.now() + ms;
    if (timer && candidate >= deadlineAt) {
      return;
    }
    clearTimeout(timer);
    deadlineAt = candidate;
    timer = setTimeout(() => {
      forced = true;
      desiredExitCode = 1;
      log(`[supervisor] ${phase} hard deadline exceeded; terminating the server`);
      child.kill('SIGKILL');
    }, ms);
  }

  function disarm() {
    clearTimeout(timer);
    timer = null;
    deadlineAt = Infinity;
  }

  function beginDrain(failed) {
    if (failed) {
      desiredExitCode = 1;
    }
    if (phase === 'startup') {
      phase = 'rollback'; // Keep the armed startup deadline instead of granting another 30 seconds.
    } else if (phase === 'running') {
      phase = 'draining';
      arm(shutdownMs);
    }
  }

  function stop(signal) {
    if (finished || forwarded) {
      return;
    }
    forwarded = true;
    beginDrain(phase === 'startup' || phase === 'rollback');
    // A production stop can shorten, but never extend, an earlier startup deadline.
    arm(shutdownMs);
    child.kill(signal);
  }

  function finish(rawCode, signal) {
    if (finished) {
      return;
    }
    finished = true;
    disarm();
    const interrupted = phase === 'startup' || phase === 'rollback';
    const code = Math.max(forced || interrupted ? 1 : desiredExitCode, rawCode ?? (signal ? 1 : 0));
    settle({ code, forced, signal, phase });
  }

  child.on('message', message => {
    if (message?.type === 'db-verified' && phase === 'startup') {
      phase = 'running';
      disarm();
    } else if (message?.type === 'drain-started') {
      beginDrain(message.failed === true);
    }
  });
  child.once('disconnect', () => {
    // An exit during a requested drain also disconnects IPC; do not turn
    // that ordinary lifecycle event into a failure. Losing IPC while live is
    // different: retain an independent bound if the server cannot drain.
    if (phase === 'running') {
      beginDrain(true);
    }
  });
  child.once('error', error => {
    log(`[supervisor] child error: ${error.code || error.name}`);
    desiredExitCode = 1;
    if (!child.pid) {
      finish(1, null);
    }
  });
  child.once('exit', finish);
  arm(startupMs);
  return { child, done, stop };
}

function isManagedWebChild() {
  return (
    process.connected === true &&
    typeof process.send === 'function' &&
    process.env.NOWTRADES_WEB_SUPERVISOR_PID === String(process.ppid)
  );
}

function publishWebLifecycle(message) {
  if (isManagedWebChild()) {
    process.send(message, error => {
      if (error) {
        console.error('[supervisor] web lifecycle message could not be delivered', error.code);
      }
    });
  }
}

function runStandaloneWeb(entry, options) {
  const { done, stop } = supervise(entry, options);
  const onTerm = () => stop('SIGTERM');
  const onInt = () => stop('SIGINT');
  process.on('SIGTERM', onTerm);
  process.on('SIGINT', onInt);
  return done.then(({ code }) => {
    process.off('SIGTERM', onTerm);
    process.off('SIGINT', onInt);
    process.exitCode = code;
  });
}

module.exports = {
  supervise,
  HARD_LIMIT_MS,
  isManagedWebChild,
  publishWebLifecycle,
  runStandaloneWeb,
};
