'use strict';

// Disposable, single-computer development preview. Never reuse a database,
// credential, runtime checkout or public network listener.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const {
  installLocalNetworkBoundary,
  blocksIntegrationTarget,
  protectResponses,
} = require('./exchange-local-network.cjs');

const SOURCE = path.resolve(__dirname, '..');
const HOST = '127.0.0.1';
const DB_NAME = 'nowtrades_exchange_local';
const DB_USER = 'nt_exchange_local';
const PG_VERSION = '17.12.0-beta.19';
const RANDOM = () => crypto.randomBytes(32).toString('hex');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const PLATFORM = `${process.platform}-${process.arch}`;
const PLATFORMS = new Set(['win32-x64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64']);
const CACHE = path.join(os.homedir(), '.nowtrades-exchange-tools', PG_VERSION, PLATFORM);
const BINARY_PACKAGE = `@embedded-postgres/${process.platform === 'win32' ? `windows-${process.arch}` : PLATFORM}`;
const PROGRAM_EXTENSION = process.platform === 'win32' ? '.exe' : '';
const RUNTIME_DIRS = [
  'config',
  'docs',
  'email-templates',
  'errors',
  'functions',
  'lib',
  'middleware',
  'models',
  'public',
  'routes',
  'scripts',
  'services',
  'src',
  'templates',
  'utils',
  'webhooks',
];
const RUNTIME_FILES = [
  'cache.js',
  'data-access-sync.js',
  'data-access.js',
  'db-init.js',
  'db-unified.js',
  'db-utils.js',
  'db.js',
  'package.json',
  'photo-upload.js',
  'reviews.js',
  'search.js',
  'seed.js',
  'server-runtime.js',
  'server.js',
  'sitemap.js',
  'store.js',
  'websocket-server-v2.js',
  'websocket-server.js',
];

function parseArgs(args) {
  const result = { setup: false, check: false, pgBin: null, manifest: null };
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (option === '--setup' || option === '--check') {
      const key = option.slice(2);
      if (result[key]) {
        throw new Error(`Duplicate option: ${option}`);
      }
      result[key] = true;
      continue;
    }
    if (
      !['--pg-bin', '--qa-manifest'].includes(option) ||
      !args[index + 1] ||
      args[index + 1].startsWith('--')
    ) {
      throw new Error(
        'Usage: node scripts/exchange-local-preview.cjs [--check] [--setup] [--pg-bin PATH] [--qa-manifest PATH]'
      );
    }
    const key = option === '--pg-bin' ? 'pgBin' : 'manifest';
    if (result[key]) {
      throw new Error(`Duplicate option: ${option}`);
    }
    result[key] = path.resolve(args[++index]);
  }
  if (
    (result.setup || result.check) &&
    (result.pgBin || result.manifest || (result.setup && result.check))
  ) {
    throw new Error('--check and --setup must be run separately.');
  }
  return result;
}

function rejectInheritedCredentials() {
  const blocked =
    /^(?:DATABASE_URL|DATABASE_URI|MONGO(?:DB)?(?:_|$)|PG[A-Z0-9_]*$|EXCHANGE_|JWT_SECRET|SESSION_SECRET|ENCRYPTION_KEY|OWNER_PASSWORD|DEMO_|STRIPE_|POSTMARK_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_|SMTP_|NPM_TOKEN|NODE_AUTH_TOKEN|NODE_OPTIONS|NODE_PATH)/i;
  const found = Object.keys(process.env).filter(key => blocked.test(key) && process.env[key]);
  if (found.length) {
    throw new Error(`Use a clean terminal. Remove inherited configuration: ${found.join(', ')}`);
  }
  const envFiles = fs
    .readdirSync(SOURCE)
    .filter(name => /^\.env(?:$|\.)/i.test(name) && name !== '.env.example');
  if (envFiles.length || fs.existsSync(path.join(SOURCE, '.npmrc'))) {
    throw new Error(
      'Use a clean source checkout without local .env or .npmrc files. No existing settings will be read.'
    );
  }
}

function childEnvironment() {
  const allowed =
    /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|PATHEXT|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|HOMEDRIVE|HOMEPATH|TEMP|TMP|TMPDIR|USERNAME|USER|LOGNAME|LANG|LC_[A-Z_]+|TZ)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
}

function executable(bin, name) {
  const file = path.join(bin, name + PROGRAM_EXTENSION);
  if (!fs.existsSync(file)) {
    throw new Error(`Missing PostgreSQL executable: ${name}`);
  }
  return file;
}

function defaultBin() {
  return path.join(CACHE, 'node_modules', BINARY_PACKAGE, 'native', 'bin');
}

function npmCommand() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(
      path.dirname(process.execPath),
      '..',
      'lib',
      'node_modules',
      'npm',
      'bin',
      'npm-cli.js'
    ),
  ].filter(Boolean);
  const cli = candidates.find(
    candidate => path.basename(candidate) === 'npm-cli.js' && fs.existsSync(candidate)
  );
  if (cli) {
    return { command: process.execPath, prefix: [cli] };
  }
  if (process.platform === 'win32') {
    throw new Error(
      'Could not locate npm-cli.js. Install the official Node.js 22 distribution with npm.'
    );
  }
  return { command: 'npm', prefix: [] };
}

function run(command, args, env, options = {}) {
  return new Promise((resolve, reject) => {
    const privateGroup = options.privateGroup === true && process.platform !== 'win32';
    const child = spawn(command, args, {
      env,
      cwd: options.cwd,
      detached: privateGroup,
      windowsHide: true,
      stdio: options.stdio || 'ignore',
    });
    const label = options.label || 'Command';
    let failure = null;
    let escalationTimer = null;
    let completed = false;
    const signal = options.signal;
    function signalChild(kind) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      try {
        if (privateGroup) {
          process.kill(-child.pid, kind);
        } else {
          child.kill(kind);
        }
      } catch (error) {
        if (error.code !== 'ESRCH') {
          failure ||= new Error(`${label} could not be interrupted.`);
        }
      }
    }
    function terminate(reason, waitOnWindows = false) {
      failure ||= new Error(label + reason);
      // initdb on Windows can hold a bootstrap child. On ordinary user
      // cancellation, wait for it to finish rather than remove its data below it.
      if (waitOnWindows && process.platform === 'win32') {
        return;
      }
      signalChild('SIGTERM');
      if (!escalationTimer) {
        escalationTimer = setTimeout(() => signalChild('SIGKILL'), 5000);
      }
    }
    const cancelled = () => terminate(' cancelled.', options.waitOnWindowsCancel);
    const timer = setTimeout(() => terminate(' timed out.'), options.timeout || 120000);
    signal?.addEventListener('abort', cancelled, { once: true });
    child.once('error', error => {
      failure ||= new Error(`${label}: ${error.code || error.name}`);
    });
    child.once('close', code => {
      if (completed) {
        return;
      }
      completed = true;
      clearTimeout(timer);
      clearTimeout(escalationTimer);
      signal?.removeEventListener('abort', cancelled);
      if (failure) {
        reject(failure);
      } else if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} failed (exit ${code}).`));
      }
    });
    if (signal?.aborted) {
      cancelled();
    }
  });
}

function bundledBinReady() {
  try {
    const packageDirectory = path.join(CACHE, 'node_modules', BINARY_PACKAGE);
    const metadata = JSON.parse(
      fs.readFileSync(path.join(packageDirectory, 'package.json'), 'utf8')
    );
    return (
      metadata.name === BINARY_PACKAGE &&
      metadata.version === PG_VERSION &&
      ['initdb', 'postgres', 'pg_ctl'].every(name =>
        fs.statSync(path.join(defaultBin(), name + PROGRAM_EXTENSION)).isFile()
      )
    );
  } catch (error) {
    // Missing or incomplete tools are not a valid cached installation.
    if (['ENOENT', 'ENOTDIR'].includes(error.code) || error instanceof SyntaxError) {
      return false;
    }
    throw error;
  }
}

async function setup(env) {
  if (!PLATFORMS.has(PLATFORM)) {
    throw new Error(
      `Unsupported embedded PostgreSQL platform: ${
        PLATFORM
      }. On Windows ARM, use the official x64 Node.js 22 under x64 emulation, or specify a compatible local --pg-bin.`
    );
  }
  if (bundledBinReady()) {
    console.log('Local PostgreSQL tools already installed.');
    return;
  }
  fs.mkdirSync(CACHE, { recursive: true, mode: 0o700 });
  if (fs.existsSync(path.join(CACHE, '.npmrc'))) {
    throw new Error(
      'The dedicated PostgreSQL tools cache must not contain an npm configuration file.'
    );
  }
  const npm = npmCommand();
  const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nowtrades-preview-npm-'));
  const userConfig = path.join(configDirectory, 'user.npmrc');
  const globalConfig = path.join(configDirectory, 'global.npmrc');
  try {
    // Ignore any user's authenticated/private registry settings for this public
    // pinned tool download. npm validates the published tarball integrity.
    fs.writeFileSync(
      userConfig,
      'registry=https://registry.npmjs.org/\n@embedded-postgres:registry=https://registry.npmjs.org/\n',
      { mode: 0o600 }
    );
    fs.writeFileSync(globalConfig, '', { mode: 0o600 });
    console.log(
      'Installing free pinned PostgreSQL tools from the public npm registry. This is the setup step only.'
    );
    await run(
      npm.command,
      [
        ...npm.prefix,
        'install',
        '--prefix',
        CACHE,
        '--no-save',
        '--no-package-lock',
        '--no-audit',
        '--no-fund',
        '--registry',
        'https://registry.npmjs.org',
        '--userconfig',
        userConfig,
        '--globalconfig',
        globalConfig,
        `${BINARY_PACKAGE}@${PG_VERSION}`,
      ],
      env,
      { cwd: CACHE, stdio: 'inherit', label: 'PostgreSQL tools setup', timeout: 600000 }
    );
    if (!bundledBinReady()) {
      throw new Error('The pinned local PostgreSQL tools installation is incomplete.');
    }
    console.log('Setup complete. Run the preview; it needs no downloads or external services.');
  } finally {
    fs.rmSync(configDirectory, { recursive: true, force: true });
  }
}

async function freshPort() {
  const server = net.createServer();
  server.listen(0, HOST);
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

function copyRuntime(directory) {
  fs.mkdirSync(directory, { mode: 0o700 });
  // Copy source and assets into a fresh writable workspace, not the original
  // checkout with its data/uploads/logs. Never follow user-created symlinks.
  const safe = source => {
    const stat = fs.lstatSync(source);
    const name = path.basename(source);
    return (
      !stat.isSymbolicLink() &&
      !name.startsWith('.') &&
      !['node_modules', 'uploads', 'outbox', 'logs', 'coverage'].includes(name) &&
      !/\.(?:pem|key|pfx|p12|sqlite|sqlite3|db)$/i.test(name)
    );
  };
  for (const name of [...RUNTIME_DIRS, ...RUNTIME_FILES]) {
    const source = path.join(SOURCE, name);
    if (fs.existsSync(source) && safe(source)) {
      fs.cpSync(source, path.join(directory, name), { recursive: true, filter: safe });
    }
  }
  const data = path.join(directory, 'data');
  fs.mkdirSync(data, { mode: 0o700 });
  for (const name of ['location-heroes.json', 'uk-cities.json']) {
    const source = path.join(SOURCE, 'data', name);
    if (fs.existsSync(source) && safe(source)) {
      fs.copyFileSync(source, path.join(data, name));
    }
  }
  const dependencies = path.join(SOURCE, 'node_modules');
  if (!fs.existsSync(path.join(dependencies, 'pg', 'package.json'))) {
    throw new Error('NowTrades dependencies missing. Run npm ci first.');
  }
  fs.symlinkSync(
    dependencies,
    path.join(directory, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
}

function installRuntimeEnv(clean, runtime, dbUrl, origin) {
  for (const key of Object.keys(process.env)) {
    delete process.env[key];
  }
  Object.assign(process.env, clean, {
    NODE_ENV: 'development',
    EXCHANGE_MODE: 'sandbox',
    EXCHANGE_LOCAL_PREVIEW: 'true',
    EXCHANGE_SIMULATOR: 'disabled',
    NOWTRADES_PRIVATE_DEMO: 'true',
    DATABASE_URL: dbUrl,
    JWT_SECRET: RANDOM(),
    ENCRYPTION_KEY: RANDOM(),
    SESSION_SECRET: RANDOM(),
    ALTCHA_HMAC_KEY: RANDOM(),
    BASE_URL: origin,
    CANONICAL_BASE_URL: origin,
    PORT: new URL(origin).port,
    EMAIL_ENABLED: 'false',
    WEBSOCKET_MODE: 'off',
    TRUST_PROXY: 'false',
    MONGO_REPLICA_SET: 'true',
    OWNER_EMAIL: 'local-preview-owner@example.invalid',
    OWNER_PASSWORD: RANDOM(),
    NODE_PATH: '',
  });
  process.chdir(runtime);
}

async function waitForPg(port, password, expectedDirectory, child, signal) {
  const { Client } = require('pg');
  let lastFailure = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw new Error('Local startup cancelled.');
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Fresh PostgreSQL stopped during startup.');
    }
    const client = new Client({
      host: HOST,
      port,
      user: DB_USER,
      password,
      database: 'postgres',
      ssl: false,
      connectionTimeoutMillis: 1000,
      query_timeout: 15000,
      statement_timeout: 15000,
    });
    try {
      await client.connect();
      const result = await client.query('SHOW data_directory');
      if (fs.realpathSync(result.rows[0].data_directory) !== fs.realpathSync(expectedDirectory)) {
        throw new Error('PostgreSQL directory ownership could not be confirmed.');
      }
      await client.query('CREATE DATABASE nowtrades_exchange_local');
      return;
    } catch (error) {
      lastFailure = error;
      if (!['ECONNREFUSED', 'ECONNRESET', '57P03'].includes(error.code)) {
        throw new Error('Fresh PostgreSQL database refused an initialization check.');
      }
    } finally {
      try {
        await client.end();
      } catch (error) {
        if (!['ECONNREFUSED', 'ECONNRESET', '57P03'].includes(error.code)) {
          console.error('Could not close the private startup database probe cleanly.');
        }
      }
    }
    await pause(250);
  }
  throw new Error(`Fresh PostgreSQL did not become ready (${lastFailure?.code || 'timeout'}).`);
}

function localRequestAllowed(req, expectedPort, sharedAllowed) {
  return (
    req.socket.localAddress === HOST &&
    req.socket.remoteAddress === HOST &&
    req.socket.localPort === expectedPort &&
    req.headers.host === `${HOST}:${expectedPort}` &&
    sharedAllowed(req)
  );
}

function checkManifestPath(filename) {
  if (!filename) {
    return;
  }
  try {
    fs.lstatSync(filename);
    throw new Error('The private QA manifest path already exists; use a new path.');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  fs.accessSync(path.dirname(filename), fs.constants.W_OK);
}

function publishCredentials(filename, manifest) {
  // Write inside a fresh private staging folder, then create the final name
  // atomically without replacing another file. A failed/partial write cannot
  // expose a half-written manifest or leave an output file to be mistaken for ready.
  const staging = fs.mkdtempSync(path.join(path.dirname(filename), '.exchange-qa-stage-'));
  const file = path.join(staging, 'fixture.json');
  let identity = null;
  let failure = null;
  let published = false;
  try {
    const descriptor = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(manifest), 'utf8');
      fs.fsyncSync(descriptor);
      identity = fs.fstatSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.linkSync(file, filename);
    published = true;
  } catch (error) {
    failure = error;
  }
  try {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    if (published) {
      removeOwnManifest(filename, identity);
    }
    console.error(`Could not remove a private temporary QA staging directory: ${staging}`);
    failure ||= error;
  }
  if (failure) {
    throw failure;
  }
  return identity;
}

function writeCredentials(options, manifest) {
  if (options.manifest) {
    return publishCredentials(options.manifest, manifest);
  }
  console.log('\nPrivate local synthetic accounts (new credentials every launch):');
  for (const account of manifest.accounts) {
    console.log(
      `\n${account.label || account.role || account.id}\nEmail: ${account.email}\nPassword: ${
        account.password
      }\nAuthenticator setup key: ${account.totpSecret}`
    );
  }
  console.log(
    '\nAdd the relevant setup key to an authenticator as time-based OTP; use the current six-digit code.'
  );
  return null;
}

function removeOwnManifest(filename, identity) {
  if (!filename || !identity) {
    return;
  }
  try {
    const current = fs.lstatSync(filename);
    if (
      current.dev === identity.dev &&
      current.ino === identity.ino &&
      current.birthtimeMs === identity.birthtimeMs &&
      current.mtimeMs === identity.mtimeMs &&
      current.size === identity.size &&
      current.isFile()
    ) {
      fs.unlinkSync(filename);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Could not remove the private QA fixture manifest.');
    }
  }
}

// Resolve when an operation has settled or the outer cleanup deadline expires.
// A rejected operation has still finished; only a timeout indicates live work.
function waitBounded(operation, milliseconds) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ settled: false }), milliseconds);
    Promise.resolve(operation).then(
      () => {
        clearTimeout(timer);
        resolve({ settled: true });
      },
      error => {
        clearTimeout(timer);
        resolve({ settled: true, error });
      }
    );
  });
}

async function main() {
  if (process.versions.node.split('.')[0] !== '22') {
    throw new Error(
      'Install and use Node.js 22 (the current project prerequisite), then launch again.'
    );
  }
  const options = parseArgs(process.argv.slice(2));
  rejectInheritedCredentials();
  if (options.check) {
    console.log('Clean local preview prerequisites verified.');
    return;
  }
  const clean = childEnvironment();
  if (options.setup) {
    await setup(clean);
    return;
  }
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    throw new Error(
      'Run as a normal local user, not root. PostgreSQL will not be installed or started as root.'
    );
  }
  checkManifestPath(options.manifest);
  if (!options.pgBin && !bundledBinReady()) {
    throw new Error('Pinned PostgreSQL tools are missing or incomplete. Run --setup first.');
  }
  const bin = options.pgBin || defaultBin();
  const initdb = executable(bin, 'initdb');
  const postgres = executable(bin, 'postgres');
  const pgCtl = executable(bin, 'pg_ctl');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'nowtrades-exchange-local-'));
  const runtime = path.join(temporary, 'checkout');
  const data = path.join(temporary, 'postgres');
  const pwfile = path.join(temporary, 'init-password');
  const password = RANDOM();
  const abort = new AbortController();
  let child = null;
  let listener = null;
  let manifestIdentity = null;
  let stopping = null;
  let startupTask = null;
  let databaseConnected = false;
  let childClosed = false;

  async function startup(operation) {
    startupTask = operation;
    try {
      return await operation;
    } finally {
      if (startupTask === operation) {
        startupTask = null;
      }
    }
  }

  function postgresActive() {
    return Boolean(
      child?.pid && !childClosed && child.exitCode === null && child.signalCode === null
    );
  }

  async function finishShutdown(code) {
    let exitCode = code;
    let startupFinished = true;
    abort.abort();
    if (startupTask) {
      // initdb cancellation owns its child process group and waits for close;
      // on Windows it waits if the bootstrap child may still be writing.
      const completion = await waitBounded(startupTask, 135000);
      startupFinished = completion.settled;
      if (!startupFinished) {
        console.error('Local startup did not stop within its cleanup deadline.');
        exitCode = 1;
      }
    }
    if (listener) {
      const closed = new Promise(resolve =>
        listener.close(error => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') {
            exitCode = 1;
          }
          resolve();
        })
      );
      listener.closeAllConnections();
      if (!(await waitBounded(closed, 3000)).settled) {
        exitCode = 1;
        console.error('Local web listener did not close within its cleanup deadline.');
      }
    }
    if (databaseConnected) {
      const closed = await waitBounded(
        Promise.resolve().then(() => require(path.join(runtime, 'db.js')).close()),
        3000
      );
      if (!closed.settled || closed.error) {
        console.error(
          'The local database connection did not close cleanly; stopping the dedicated server.'
        );
        exitCode = 1;
      }
    }
    if (postgresActive()) {
      try {
        await run(pgCtl, ['-D', data, '-m', 'fast', '-w', '-t', '15', 'stop'], clean, {
          label: 'PostgreSQL shutdown',
          timeout: 20000,
        });
      } catch (error) {
        if (postgresActive()) {
          console.error(
            'Dedicated PostgreSQL stop command did not confirm; requesting direct shutdown.'
          );
          child.kill('SIGTERM');
          exitCode = 1;
        }
      }
      if (postgresActive()) {
        await waitBounded(once(child, 'exit'), 5000);
      }
      if (postgresActive()) {
        console.error(
          'Dedicated PostgreSQL did not stop in time; retaining the isolated workspace.'
        );
        child.kill('SIGKILL');
        await waitBounded(once(child, 'exit'), 5000);
        exitCode = 1;
      }
    }
    removeOwnManifest(options.manifest, manifestIdentity);
    if (!postgresActive() && startupFinished && !fs.existsSync(path.join(data, 'postmaster.pid'))) {
      try {
        process.chdir(SOURCE);
        fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
        console.log('Local Exchange stopped; synthetic database and temporary workspace removed.');
      } catch (error) {
        console.error(`Could not remove the isolated temporary directory: ${temporary}`);
        exitCode = 1;
      }
    } else {
      console.error(`Local workspace retained for safe cleanup: ${temporary}`);
      exitCode = 1;
    }
    process.exitCode = exitCode;
  }

  function stop(code) {
    if (!stopping) {
      stopping = finishShutdown(code);
    }
    return stopping;
  }

  function reportShutdownFailure() {
    console.error(
      `Local preview shutdown did not complete; review the private temporary directory: ${
        temporary
      }`
    );
    process.exitCode = 1;
  }

  process.once('SIGINT', () => {
    stop(0).catch(reportShutdownFailure);
  });
  process.once('SIGTERM', () => {
    stop(0).catch(reportShutdownFailure);
  });
  try {
    // Clear all application/PG environment inherited from the parent before
    // constructing even the first local PostgreSQL Client.
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    Object.assign(process.env, clean);
    console.log(
      'Creating a fresh isolated local Exchange workspace. No site or production database is used.'
    );
    copyRuntime(runtime);
    let pgPort = await freshPort();
    while (pgPort === 5432) {
      pgPort = await freshPort();
    }
    let webPort = await freshPort();
    while (webPort === pgPort) {
      webPort = await freshPort();
    }
    if (stopping) {
      await stopping;
      return;
    }
    fs.writeFileSync(pwfile, `${password}\n`, { mode: 0o600, flag: 'wx' });
    try {
      await startup(
        run(
          initdb,
          [
            '-D',
            data,
            '-U',
            DB_USER,
            '-A',
            'scram-sha-256',
            `--pwfile=${pwfile}`,
            '--encoding=UTF8',
            '--no-locale',
          ],
          clean,
          {
            label: 'Fresh PostgreSQL initialization',
            signal: abort.signal,
            privateGroup: true,
            waitOnWindowsCancel: true,
          }
        )
      );
    } finally {
      fs.rmSync(pwfile, { force: true });
    }
    if (stopping) {
      await stopping;
      return;
    }
    child = spawn(
      postgres,
      ['-D', data, '-h', HOST, '-p', String(pgPort), '-c', 'unix_socket_directories='],
      {
        env: clean,
        windowsHide: true,
        stdio: 'ignore',
      }
    );
    child.once('error', () => {
      stop(1).catch(reportShutdownFailure);
    });
    child.once('close', () => {
      childClosed = true;
      if (!stopping) {
        stop(1).catch(reportShutdownFailure);
      }
    });
    await startup(waitForPg(pgPort, password, data, child, abort.signal));
    if (stopping) {
      await stopping;
      return;
    }
    const origin = `http://${HOST}:${webPort}`;
    const dbUrl = `postgresql://${DB_USER}:${password}@${HOST}:${pgPort}/${DB_NAME}`;
    installRuntimeEnv(clean, runtime, dbUrl, origin);
    installLocalNetworkBoundary(pgPort, webPort);
    const db = require(path.join(runtime, 'db-unified.js'));
    databaseConnected = true;
    if ((await startup(db.initializeDatabase())) !== 'mongodb') {
      throw new Error('PostgreSQL initialization was not confirmed.');
    }
    if (stopping) {
      await stopping;
      return;
    }
    const fixture = await startup(
      require(path.join(runtime, 'scripts', 'exchange-local-seed.cjs')).seedExchangeLocal()
    );
    if (stopping) {
      await stopping;
      return;
    }
    const { localPreviewRequestAllowed } = require(
      path.join(runtime, 'middleware', 'exchangeLocalPreview.js')
    );
    const app = require(path.join(runtime, 'server.js'));
    listener = http.createServer((req, res) => {
      protectResponses(res);
      if (!localRequestAllowed(req, webPort, localPreviewRequestAllowed)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Loopback preview requests only.');
        return;
      }
      if (blocksIntegrationTarget(req.url)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'External integrations disabled in this local preview.' }));
        return;
      }
      app(req, res);
    });
    listener.on('upgrade', (_req, socket) => socket.destroy());
    listener.listen(webPort, HOST);
    await once(listener, 'listening');
    if (stopping) {
      await stopping;
      return;
    }
    const manifest = { origin, accounts: fixture.accounts, initialDealId: fixture.initialDealId };
    manifestIdentity = writeCredentials(options, manifest);
    console.log(`\nNowTrades Exchange local preview: ${origin}/exchange`);
    console.log(`Exchange reviewers / staff: ${origin}/exchange-admin`);
    console.log(`Homepage / burger menu: ${origin}/`);
    console.log('Keep this window open. Press Ctrl+C to stop and delete the disposable database.');
  } catch (error) {
    if (stopping) {
      await stopping;
      return;
    }
    const message = String(error.message || 'Unknown startup error').replace(
      /postgres(?:ql)?:\/\/[^\s]+/gi,
      '[private connection]'
    );
    console.error(`Local preview failed: ${message}`);
    await stop(1);
  }
}

main().catch(error => {
  console.error(String(error.message || 'Could not start the local preview.'));
  process.exitCode = 1;
});
