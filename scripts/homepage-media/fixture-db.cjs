'use strict';

const { execFile } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const net = require('node:net');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { Client, Pool } = require('pg');

const run = promisify(execFile);
const CI_URL = 'postgresql://nowtrades_ci:disposable_ci_password@127.0.0.1:5432/nowtrades_e2e';

function ciConfig(env) {
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.CI !== 'true' ||
    env.NODE_ENV !== 'test' ||
    env.E2E_MODE !== 'full' ||
    env.NOWTRADES_LOCAL_ACCEPTANCE !== 'true' ||
    env.DATABASE_URL !== CI_URL ||
    Object.entries(env).some(([k, v]) => /^PG[A-Z_]/.test(k) && v)
  ) {
    throw new Error('Refusing a non-fixture PostgreSQL service.');
  }
  return {
    host: '127.0.0.1',
    port: 5432,
    user: 'nowtrades_ci',
    password: 'disposable_ci_password',
    database: 'nowtrades_e2e',
    ssl: false,
  };
}

async function localCluster(root) {
  // Each native run owns its cluster, random password and high loopback port.
  // No public listener, shared server, supplied DATABASE_URL or PG* overrides.
  const data = path.join(root, 'pg');
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(0, '127.0.0.1', resolve)
  );
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => (error ? reject(error) : resolve())));
  if (port < 1024 || port === 5432) {
    throw new Error('Refusing a non-disposable fixture port.');
  }
  const password = randomBytes(32).toString('hex');
  const passFile = path.join(root, 'fixture-init-password');
  const env = { PATH: process.env.PATH, HOME: root, LC_ALL: 'C' };
  const ctl = (...args) => run('pg_ctl', ['-D', data, ...args], { env, timeout: 45000 });
  await fs.writeFile(passFile, password, { flag: 'wx', mode: 0o600 });
  try {
    await run(
      'initdb',
      [
        '--no-locale',
        '--encoding=UTF8',
        '--auth=scram-sha-256',
        '--pwfile',
        passFile,
        '-U',
        'nt_media_fixture',
        '-D',
        data,
      ],
      { env, timeout: 45000 }
    );
  } finally {
    await fs.unlink(passFile);
  }
  await fs.appendFile(
    path.join(data, 'postgresql.conf'),
    `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nunix_socket_directories = ''\n`
  );
  const log = path.join(root, 'fixture-pg.log');
  try {
    await ctl('-l', log, '-w', 'start');
  } catch (error) {
    const diagnostics = (await fs.readFile(log, 'utf8').catch(() => '')).slice(-1800);
    throw new Error(
      `Could not launch the private fixture database: ${diagnostics || error.message}`
    );
  }
  return {
    config: {
      host: '127.0.0.1',
      port,
      user: 'nt_media_fixture',
      password,
      database: 'postgres',
      ssl: false,
    },
    data,
    stop: () => ctl('-m', 'fast', '-w', 'stop'),
    restart: () => ctl('-l', path.join(root, 'fixture-pg.log'), '-m', 'fast', '-w', 'restart'),
  };
}

async function fixtureDb(root) {
  const ciMode = process.env.MEDIA_REGISTRY_CI_SERVICE === '1';
  if (
    !ciMode &&
    (process.env.NODE_ENV === 'production' ||
      process.env.DATABASE_URL ||
      Object.entries(process.env).some(([k, v]) => /^PG[A-Z_]/.test(k) && v))
  ) {
    throw new Error('Do not supply application/PG configuration to the private fixture.');
  }
  const cluster = ciMode ? { config: ciConfig(process.env) } : await localCluster(root);
  const schema = `media_fixture_${randomUUID().replaceAll('-', '')}`;
  async function controlQuery(sql) {
    const control = new Client({
      ...cluster.config,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
    });
    await control.connect();
    try {
      return await control.query(sql);
    } finally {
      await control.end();
    }
  }
  // Use the private schema's search path on every independent pool connection, not just one client.
  const newPool = () =>
    new Pool({
      ...cluster.config,
      options: `-c search_path=${schema},pg_catalog`,
      max: 8,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
    });
  let created = false;
  async function close() {
    try {
      if (created) {
        await controlQuery(`DROP SCHEMA "${schema}" CASCADE`);
      }
    } finally {
      if (cluster.stop) {
        await cluster.stop();
      }
    }
  }
  try {
    const result = await controlQuery(
      "SELECT current_database() AS db, current_user AS usr, current_setting('server_version_num')::int AS ver, host(inet_server_addr()) AS addr,current_setting('data_directory') AS dir"
    );
    const { db, usr, ver, addr, dir } = result.rows[0];
    // A Docker-published loopback service may see its internal bridge address. The
    // CI client configuration is fixed to loopback; the native fixture must identify its exact new data directory.
    if (
      db !== cluster.config.database ||
      usr !== cluster.config.user ||
      ver < 160000 ||
      (ciMode && ver >= 170000) ||
      (!ciMode && (addr !== '127.0.0.1' || dir !== cluster.data))
    ) {
      throw new Error('Wrong fixture database identity.');
    }
    await controlQuery(`CREATE SCHEMA "${schema}"`);
    created = true;
    const setup = newPool();
    try {
      await setup.query(await fs.readFile(path.join(__dirname, 'registry-schema.sql'), 'utf8'));
    } finally {
      await setup.end();
    }
    return { newPool, close, restart: cluster.restart, version: ver };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { fixtureDb, ciConfig };
