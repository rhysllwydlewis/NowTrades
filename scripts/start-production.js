'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { supervise } = require('../utils/webProcessSupervisor');

const SHUTDOWN_GRACE_MS = 10_000;

function workerHealthPort(env = process.env) {
  const webPort = Number(env.PORT || 3000);
  const configuredPort = Number(env.EVENTFLOW_WORKER_HEALTH_PORT || 0);
  const port = configuredPort || (webPort < 65_535 ? webPort + 1 : webPort - 1);

  if (!Number.isInteger(port) || port < 1 || port > 65_535 || port === webPort) {
    throw new Error('EVENTFLOW_WORKER_HEALTH_PORT must be a valid port distinct from PORT');
  }
  return String(port);
}

function startProduction({
  env = process.env,
  spawnProcess = spawn,
  superviseWeb = supervise,
  workerGraceMs = SHUTDOWN_GRACE_MS,
} = {}) {
  const workerPort = workerHealthPort(env);
  const web = superviseWeb(path.resolve('server-runtime.js'), {
    env: { ...env, EVENTFLOW_PROCESS_TYPE: 'web' },
    execArgv: ['-r', './services/deploymentMetadataPreload.js'],
    // The deployed web/worker launcher already has this stricter signal cap.
    shutdownMs: SHUTDOWN_GRACE_MS,
  });
  const children = new Map([['web', web.child]]);
  const running = new Set(['web', 'worker']);
  const signalHandlers = new Map();
  let stopping = false;
  let finalExitCode = 0;
  let workerDeadline = null;

  const finish = () => {
    if (running.size !== 0) {
      return;
    }
    clearTimeout(workerDeadline);
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }
    process.exitCode = finalExitCode;
  };

  const stop = (reason, code, signal = 'SIGTERM') => {
    finalExitCode = Math.max(finalExitCode, code);
    if (!stopping) {
      stopping = true;
      console.info(`[production] stopping web and worker processes (${reason})`);
      web.stop(signal);
      if (running.has('worker')) {
        const worker = children.get('worker');
        worker.kill(signal);
        workerDeadline = setTimeout(() => {
          finalExitCode = 1;
          console.error('[production] worker shutdown deadline exceeded');
          worker.kill('SIGKILL');
        }, workerGraceMs);
      }
    }
    finish();
  };

  function childExited(name, code) {
    if (!running.delete(name)) {
      return;
    }
    if (name === 'worker') {
      clearTimeout(workerDeadline);
    }
    if (stopping) {
      finalExitCode = Math.max(finalExitCode, code);
      finish();
    } else {
      stop(`${name} exited unexpectedly`, code || 1);
    }
  }

  for (const signal of ['SIGTERM', 'SIGINT']) {
    const handler = () => stop(signal, 0, signal);
    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }
  web.done.then(({ code }) => childExited('web', code));

  try {
    const worker = spawnProcess(process.execPath, ['scripts/worker.js'], {
      cwd: process.cwd(),
      env: { ...env, EVENTFLOW_PROCESS_TYPE: 'worker', PORT: workerPort },
      stdio: 'inherit',
    });
    children.set('worker', worker);
    worker.once('error', error => {
      console.error('[production] worker process error', error.code || error.name);
      if (worker.pid) {
        stop('worker process error', 1);
      } else {
        childExited('worker', 1);
      }
    });
    worker.once('exit', (code, signal) => childExited('worker', signal ? 1 : (code ?? 1)));
  } catch (error) {
    console.error('[production] worker launch failed', error.code || error.name);
    childExited('worker', 1);
  }

  return children;
}

if (require.main === module) {
  if (process.env.NODE_ENV !== 'production') {
    console.error('[production] Refusing to start without NODE_ENV=production');
    process.exitCode = 1;
  } else {
    startProduction();
  }
}

module.exports = { startProduction, workerHealthPort };
