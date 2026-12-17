'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { startProduction } = require('../../scripts/start-production');
const { supervise } = require('../../utils/webProcessSupervisor');

const fixture = path.join(__dirname, 'supervised-web-child.cjs');
const [workerMode] = process.argv.slice(2);

startProduction({
  workerGraceMs: 250,
  superviseWeb: (_entry, options) =>
    supervise(fixture, {
      ...options,
      argv: ['graceful'],
      execArgv: [],
      startupMs: 1500,
      shutdownMs: 500,
    }),
  spawnProcess: (exe, _args, options) => spawn(exe, [fixture, workerMode], options),
});
