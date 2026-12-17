'use strict';

const path = require('node:path');
const { runStandaloneWeb } = require('../utils/webProcessSupervisor');

const root = path.join(__dirname, '..');
runStandaloneWeb(path.join(root, 'server-runtime.js'), {
  argv: process.argv.slice(2),
  execArgv: [
    ...process.execArgv,
    '-r',
    path.join(root, 'services/backgroundJobTelemetryBridge.js'),
  ],
});
