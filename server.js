'use strict';

if (require.main === module) {
  const { runStandaloneWeb } = require('./utils/webProcessSupervisor');
  runStandaloneWeb(require.resolve('./server-runtime'), { argv: process.argv.slice(2) });
} else {
  // Existing Express importers (tests, preview gateway) do not start processes.
  module.exports = require('./server-runtime');
}
