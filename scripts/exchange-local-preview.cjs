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
    /^(?:DATABASE_URL|DATABASE_URI|MONGO(?:DB)?(?:_|$)|PG(?:HOST|HOSTADDR|PORT|USER|PASSWORD|DATABASE|PASSFILE|SERVICE|SERVICEFILE|SSLMODE|OPTIONS)$|EXCHANGE_|JWT_SECRET|SESSION_SECRET|ENCRYPTION_KEY|OWNER_PASSWORD|DEMO_|STRIPE_|POSTMARK_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_|SMTP_|NODE_OPTIONS|NODE_PATH)/i;
  const found = Object.keys(process.env).filter(key => blocked.test(key) && process.env[key]);
  if (found.length) {
    throw new Error(`Use a clean terminal. Remove inherited configuration: ${found.join(', ')}`);
  }
  const envFiles = fs
    .readdirSync(SOURCE)
    .filter(name => /^\.env(?:$|\.)/i.test(name) && name !== '.env.example');
  if (envFiles.length) {
    throw new Error(
      'Use a clean source checkout without local .env files. No existing settings will be read.'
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
    const child = spawn(command, args, {
      env,
      windowsHide: true,
      stdio: options.stdio || 'ignore',
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${options.label || 'Command'} timed out.`));
    }, options.timeout || 120000);
    child.on('error', error => {
      clearTimeout(timer);
      reject(new Error(`${options.label || 'Command'}: ${error.code}`));
    });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${options.label || 'Command'} failed (exit ${code}).`));
      }
    });
  });
}

async function setup(env) {
  if (!PLATFORMS.has(PLATFORM)) {
    throw new Error(
      `Unsupported embedded PostgreSQL platform: ${
        PLATFORM
      }. On Windows ARM, use the official x64 Node.js 22 under x64 emulation, or specify a compatible local --pg-bin.`
    );
  }
  const bin = defaultBin();
  if (
    ['initdb', 'postgres', 'pg_ctl'].every(name =>
      fs.existsSync(path.join(bin, name + PROGRAM_EXTENSION))
    )
  ) {
    console.log('Local PostgreSQL tools already installed.');
    return;
  }
  fs.mkdirSync(CACHE, { recursive: true, mode: 0o700 });
  const npm = npmCommand();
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
      `${BINARY_PACKAGE}@${PG_VERSION}`,
    ],
    env,
    { stdio: 'inherit', label: 'PostgreSQL tools setup', timeout: 600000 }
  );
  for (const name of ['initdb', 'postgres', 'pg_ctl']) {
    executable(bin, name);
  }
  console.log('Setup complete. Run the preview; it needs no downloads or external services.');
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

async function waitForPg(port, password, expectedDirectory, child) {
  const { Client } = require('pg');
  let lastFailure;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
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
      await client.end().catch(() => {});
    }
    await pause(250);
  }
  throw new Error(`Fresh PostgreSQL did not become ready (${lastFailure?.code || 'timeout'}).`);
}

function localRequestAllowed(req, expectedPort) {
  return (
    req.socket.remoteAddress === HOST &&
    req.headers.host === `${HOST}:${expectedPort}` &&
    !Object.keys(req.headers).some(
      key => key === 'forwarded' || key === 'x-real-ip' || key.startsWith('x-forwarded-')
    )
  );
}

function protectResponses(res) {
  // A second CSP is enforced together with the app's existing CSP. This one
  // prevents preview pages from calling remote APIs, CDNs or tracking pixels.
  const strictLocal =
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-src 'self'; object-src 'none'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'";
  const original = res.setHeader.bind(res);
  original('X-Robots-Tag', 'noindex, nofollow, noarchive');
  original('Referrer-Policy', 'no-referrer');
  original('Cache-Control', 'no-store');
  original('Content-Security-Policy', strictLocal);
  res.setHeader = (name, value) => {
    const lower = name.toLowerCase();
    if (lower === 'content-security-policy') {
      return original(name, [...(Array.isArray(value) ? value : [value]), strictLocal]);
    }
    if (lower === 'cache-control') {
      return original(name, 'no-store');
    }
    if (lower === 'x-robots-tag') {
      return original(name, 'noindex, nofollow, noarchive');
    }
    if (lower === 'referrer-policy') {
      return original(name, 'no-referrer');
    }
    return original(name, value);
  };
}

function writeCredentials(options, manifest) {
  if (options.manifest) {
    // Explicit QA output only. Never overwrite a previous file or log secrets.
    const descriptor = fs.openSync(options.manifest, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(manifest), 'utf8');
      return fs.fstatSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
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
    if (current.dev === identity.dev && current.ino === identity.ino && current.isFile()) {
      fs.unlinkSync(filename);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Could not remove the private QA fixture manifest.');
    }
  }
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
    return setup(clean);
  }
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    throw new Error(
      'Run as a normal local user, not root. PostgreSQL will not be installed or started as root.'
    );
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
  let child = null;
  let listener = null;
  let manifestIdentity = null;
  let shuttingDown = false;
  let shutdownCode = 0;
  let databaseConnected = false;
  const stop = async code => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    shutdownCode = code;
    if (listener) {
      listener.close();
      listener.closeAllConnections();
    }
    if (databaseConnected) {
      await Promise.race([
        Promise.resolve()
          .then(() => require(path.join(runtime, 'db.js')).close())
          .catch(() => {}),
        pause(3000),
      ]);
    }
    let postgresStopped = !child || child.exitCode !== null || child.signalCode !== null;
    if (!postgresStopped) {
      try {
        await run(pgCtl, ['-D', data, '-m', 'fast', '-w', '-t', '15', 'stop'], clean, {
          label: 'PostgreSQL shutdown',
          timeout: 20000,
        });
      } catch {
        console.error(
          'PostgreSQL shutdown did not confirm; leaving the isolated temporary directory intact.'
        );
        shutdownCode ||= 1;
      }
      postgresStopped = child.exitCode !== null || child.signalCode !== null;
      if (!postgresStopped) {
        await Promise.race([once(child, 'exit').catch(() => {}), pause(1000)]);
        postgresStopped = child.exitCode !== null || child.signalCode !== null;
      }
    }
    removeOwnManifest(options.manifest, manifestIdentity);
    if (postgresStopped) {
      process.chdir(SOURCE);
      fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
      console.log('Local Exchange stopped; synthetic database and temporary workspace removed.');
    } else {
      console.error(`Use this dedicated PostgreSQL directory for cleanup only: ${data}`);
    }
    process.exit(shutdownCode);
  };
  process.once('SIGINT', () => {
    stop(0).catch(() => process.exit(1));
  });
  process.once('SIGTERM', () => {
    stop(0).catch(() => process.exit(1));
  });
  try {
    console.log(
      'Creating a fresh isolated local Exchange workspace. No site or production database is used.'
    );
    copyRuntime(runtime);
    const pgPort = await freshPort();
    let webPort = await freshPort();
    while (webPort === pgPort) {
      webPort = await freshPort();
    }
    fs.writeFileSync(pwfile, `${password}\n`, { mode: 0o600, flag: 'wx' });
    try {
      await run(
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
        { label: 'Fresh PostgreSQL initialization' }
      );
    } finally {
      fs.rmSync(pwfile, { force: true });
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
      stop(1).catch(() => process.exit(1));
    });
    child.once('exit', () => {
      if (!shuttingDown) {
        stop(1).catch(() => process.exit(1));
      }
    });
    await waitForPg(pgPort, password, data, child);
    const origin = `http://${HOST}:${webPort}`;
    const dbUrl = `postgresql://${DB_USER}:${password}@${HOST}:${pgPort}/${DB_NAME}`;
    installRuntimeEnv(clean, runtime, dbUrl, origin);
    databaseConnected = true;
    const db = require(path.join(runtime, 'db-unified.js'));
    if ((await db.initializeDatabase()) !== 'mongodb') {
      throw new Error('PostgreSQL initialization was not confirmed.');
    }
    const fixture = await require(
      path.join(runtime, 'scripts', 'exchange-local-seed.cjs')
    ).seedExchangeLocal();
    const app = require(path.join(runtime, 'server.js'));
    listener = http.createServer((req, res) => {
      if (!localRequestAllowed(req, webPort)) {
        res.writeHead(403, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' });
        res.end('Loopback preview requests only.');
        return;
      }
      protectResponses(res);
      if (
        /^\/(?:internal\/|api\/(?:v[12]\/)?(?:webhooks\/|payments\/webhook|integrations\/))/u.test(
          req.url
        )
      ) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'External integrations disabled in this local preview.' }));
        return;
      }
      app(req, res);
    });
    listener.on('upgrade', (_req, socket) => socket.destroy());
    listener.listen(webPort, HOST);
    await once(listener, 'listening');
    const manifest = { origin, accounts: fixture.accounts, initialDealId: fixture.initialDealId };
    manifestIdentity = writeCredentials(options, manifest);
    console.log(`\nNowTrades Exchange local preview: ${origin}/exchange`);
    console.log(`Exchange reviewers / staff: ${origin}/exchange-admin`);
    console.log(`Homepage / burger menu: ${origin}/`);
    console.log('Keep this window open. Press Ctrl+C to stop and delete the disposable database.');
  } catch (error) {
    // Never emit stack traces, environment contents or database URLs.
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
