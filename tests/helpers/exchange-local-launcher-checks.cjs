'use strict';

// CLI-only lifecycle regression; never mounts fixture credentials or reads an
// existing account/database. The caller creates an owner-private scratch dir.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const speakeasy = require('speakeasy');

const root = path.resolve(__dirname, '../..');
const launcher = path.join(root, 'scripts/exchange-local-preview.cjs');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = value => createHash('sha256').update(value).digest('hex');

function safeFixture(filename) {
  const stat = fs.lstatSync(filename);
  assert(
    stat.isFile() && (process.platform === 'win32' || (stat.mode & 0o077) === 0),
    'fixture permissions'
  );
  const data = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const origin = new URL(data.origin);
  assert(
    origin.protocol === 'http:' &&
      origin.hostname === '127.0.0.1' &&
      origin.port &&
      origin.origin === data.origin,
    'explicit local origin'
  );
  assert(
    Array.isArray(data.accounts) && data.accounts.length === 8,
    'all synthetic accounts seeded'
  );
  assert(
    data.accounts.every(
      a =>
        a.email.endsWith('.invalid') &&
        typeof a.password === 'string' &&
        typeof a.totpSecret === 'string'
    ),
    'synthetic accounts only'
  );
  return data;
}

function secretlessLog(filename, data, sessionTokens = []) {
  const text = fs.readFileSync(filename, 'utf8');
  // Do not print the raw log, assertions, or credentials, even when a test
  // fails. The fixture is synthetic but still not intended for artifacts.
  assert(
    !data.accounts.some(a => text.includes(a.password) || text.includes(a.totpSecret)),
    'synthetic secrets leaked to launcher log'
  );
  assert(
    !sessionTokens.some(token => token && text.includes(token)),
    'local session token leaked to launcher log'
  );
  assert(
    !/postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/iu.test(text),
    'database credential-shaped URL leaked to launcher log'
  );
}

function snapshot(data) {
  return {
    initialDealId: data.initialDealId,
    accounts: data.accounts.map(a => ({
      key: a.key,
      id: a.id,
      passwordHash: digest(a.password),
      totpHash: digest(a.totpSecret),
    })),
  };
}

function isolatedEnvironment(directory) {
  const allowed =
    /^(?:PATH|HOME|USER|LOGNAME|LANG|LC_[A-Z_]+|TZ|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT)$/iu;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))),
    TMPDIR: directory,
    TMP: directory,
    TEMP: directory,
  };
}

function runtimeDirectories(directory) {
  return fs.readdirSync(directory).filter(name => name.startsWith('nowtrades-exchange-local-'));
}

async function preflight(directory, pgBin) {
  assert(fs.statSync(directory).isDirectory(), 'private test directory required');
  const env = isolatedEnvironment(directory);
  const pgArgs = pgBin ? ['--pg-bin', pgBin] : [];
  const run = (args, extras = {}) =>
    spawnSync(process.execPath, [launcher, ...args], {
      cwd: root,
      env: { ...env, ...extras },
      encoding: 'utf8',
      timeout: 90000,
    });
  const secret = 'synthetic-do-not-log-preflight-value';
  const dirty = run(['--check'], {
    DATABASE_URL: `postgresql://fictional:${secret}@127.0.0.1:9999/never_connect`,
  });
  assert(dirty.status !== 0 && dirty.status !== null, 'dirty environment refused');
  assert(!String(dirty.stdout + dirty.stderr).includes(secret), 'inherited value leaked');
  assert(/inherited configuration/i.test(dirty.stdout + dirty.stderr), 'dirty environment reason');
  const missing = run(['--pg-bin', path.join(directory, 'nonexistent-tools')]);
  assert(
    missing.status !== 0 &&
      missing.status !== null &&
      /missing PostgreSQL executable/i.test(missing.stdout + missing.stderr),
    'missing tools rejected'
  );
  const ambiguous = run(['--check', '--setup']);
  assert(
    ambiguous.status !== 0 &&
      ambiguous.status !== null &&
      /must be run separately/i.test(ambiguous.stdout + ambiguous.stderr),
    'ambiguous setup rejected'
  );
  assert.deepEqual(runtimeDirectories(directory), [], 'no runtime created on preflight rejection');

  const existing = path.join(directory, 'existing-manifest.json');
  fs.writeFileSync(existing, 'never overwrite owner file', { mode: 0o600, flag: 'wx' });
  const duplicate = run([...pgArgs, '--qa-manifest', existing]);
  assert(duplicate.status !== 0 && duplicate.status !== null, 'existing manifest refused');
  assert(
    /manifest/i.test(duplicate.stdout + duplicate.stderr) &&
      /exist|already|overwrite/i.test(duplicate.stdout + duplicate.stderr),
    'existing manifest rejection reason'
  );
  assert.equal(
    fs.readFileSync(existing, 'utf8'),
    'never overwrite owner file',
    'existing manifest unchanged'
  );
  assert.deepEqual(
    runtimeDirectories(directory),
    [],
    'failed startup cleans its disposable runtime'
  );
  fs.unlinkSync(existing);
  if (process.platform !== 'win32') {
    const ownerFile = path.join(directory, 'owner-manifest-sentinel');
    const link = path.join(directory, 'linked-manifest.json');
    fs.writeFileSync(ownerFile, 'unchanged owner sentinel', { mode: 0o600, flag: 'wx' });
    fs.symlinkSync(ownerFile, link);
    const result = run([...pgArgs, '--qa-manifest', link]);
    assert(result.status !== 0 && result.status !== null, 'linked manifest refused');
    assert(fs.lstatSync(link).isSymbolicLink(), 'existing manifest link preserved');
    assert.equal(
      fs.readFileSync(ownerFile, 'utf8'),
      'unchanged owner sentinel',
      'manifest link target preserved'
    );
    assert.deepEqual(
      runtimeDirectories(directory),
      [],
      'linked manifest failure leaves no runtime'
    );
    fs.unlinkSync(link);
    fs.unlinkSync(ownerFile);
  }

  // Inject a deliberately slow initdb executable. It does no database work.
  // The real launcher must terminate and await this owned subprocess on SIGTERM.
  if (process.platform !== 'win32') {
    const bin = fs.mkdtempSync(path.join(directory, 'slow-init-'));
    const marker = path.join(bin, 'pid');
    const escaped = text => `'${text.replace(/'/g, `'"'"'`)}'`;
    fs.writeFileSync(
      path.join(bin, 'initdb'),
      `#!/bin/sh\nprintf '%s' "$$" > ${escaped(marker)}\nexec ${escaped(process.execPath)} -e 'setTimeout(() => {}, 120000)' -- ${escaped(marker)}\n`,
      { mode: 0o700 }
    );
    for (const name of ['postgres', 'pg_ctl'])
      fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
    const interruptedManifest = path.join(directory, 'interrupted.json');
    const child = spawn(
      process.execPath,
      [launcher, '--pg-bin', bin, '--qa-manifest', interruptedManifest],
      { cwd: root, env, stdio: 'ignore' }
    );
    const exited = once(child, 'exit');
    let initPid;
    try {
      for (let i = 0; i < 300; i += 1) {
        if (fs.existsSync(marker) && fs.statSync(marker).size) break;
        assert(
          child.exitCode === null && child.signalCode === null,
          'launcher exited before interrupt injection'
        );
        await pause(100);
      }
      assert(fs.existsSync(marker) && fs.statSync(marker).size, 'slow initialization started');
      initPid = Number(fs.readFileSync(marker, 'utf8'));
      assert(Number.isInteger(initPid) && initPid > 1, 'owned init pid');
      child.kill('SIGTERM');
      const stopped = await Promise.race([
        exited,
        new Promise(resolve => setTimeout(() => resolve(null), 20000).unref()),
      ]);
      assert(stopped, 'interrupted launcher exited');
      let alive = true;
      for (let i = 0; i < 50; i += 1) {
        try {
          process.kill(initPid, 0);
        } catch (error) {
          if (error.code === 'ESRCH') {
            alive = false;
            break;
          }
          throw error;
        }
        await pause(100);
      }
      assert(!alive, 'interrupted initialization subprocess was not reaped');
      assert(!fs.existsSync(interruptedManifest), 'interrupted startup published no manifest');
      assert.deepEqual(runtimeDirectories(directory), [], 'interrupted startup cleans its runtime');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      // Clean up ONLY our unique injected sleeper if the launcher failed to reap it.
      if (initPid && process.platform === 'linux') {
        try {
          if (fs.readFileSync(`/proc/${initPid}/cmdline`, 'utf8').includes(marker))
            process.kill(initPid, 'SIGKILL');
        } catch {
          /* already reaped */
        }
      }
      fs.rmSync(bin, { recursive: true, force: true });
    }
  }
  console.log(
    'PASS: launcher refusal, existing file preservation and interrupted startup lifecycle'
  );
}

async function openWorkspace(data) {
  const buyer = data.accounts.find(a => a.key === 'buyer');
  const cookies = new Map();
  const call = async (endpoint, options = {}) => {
    assert(endpoint.startsWith('/api/'), 'local API calls only');
    const response = await fetch(data.origin + endpoint, {
      method: options.method || 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
        ...options.headers,
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    response.headers.getSetCookie().forEach(header => {
      const pair = header.split(';')[0];
      const equal = pair.indexOf('=');
      cookies.set(pair.slice(0, equal), pair.slice(equal + 1));
    });
    assert.equal(response.status, 200, 'fresh synthetic local API response');
    return response.json();
  };
  const challenge = await call('/api/v1/auth/login', {
    method: 'POST',
    body: { email: buyer.email, password: buyer.password },
  });
  assert(challenge.requires2FA && challenge.tempToken, 'genuine fresh password challenge');
  const csrf = await call('/api/v1/csrf-token');
  const loggedIn = await call('/api/v1/auth/login-2fa', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf.csrfToken },
    body: {
      tempToken: challenge.tempToken,
      token: speakeasy.totp({ secret: buyer.totpSecret, encoding: 'base32' }),
    },
  });
  assert.equal(loggedIn.ok, true, 'genuine fresh OTP completion');
  const workspace = await call('/api/exchange/v1/workspace');
  assert.equal(workspace.mode, 'sandbox', 'disposable sandbox mode');
  assert(cookies.get('token'), 'actual local session cookie');
  return { workspace, token: cookies.get('token') };
}

async function freshWorkspace(data, prior) {
  // Same host, different port can still receive host-only cookies. A prior
  // local instance's actual session must fail against the fresh JWT key.
  const oldCookie = { Cookie: `token=${prior.sessionToken}` };
  const previousWorkspace = await fetch(data.origin + '/api/exchange/v1/workspace', {
    headers: oldCookie,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  assert([401, 403].includes(previousWorkspace.status), 'previous instance session denied');
  const previousNav = await fetch(data.origin + '/api/exchange/v1/navigation', {
    headers: oldCookie,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(previousNav.status, 404, 'previous instance navigation denied');
  const { workspace, token } = await openWorkspace(data);
  assert.equal(
    workspace.orders.length,
    2,
    'previous created request is gone; fresh initial orders only'
  );
  assert.equal(workspace.deals.length, 2, 'fresh initial deals only');
  assert(
    workspace.deals.some(d => d.id === data.initialDealId) &&
      workspace.deals.every(d => d.id !== prior.initialDealId),
    'old deal not retained'
  );
  return token;
}

async function main() {
  const [mode, first, second, third] = process.argv.slice(2);
  if (mode === 'preflight') return preflight(first, second);
  const data = safeFixture(first);
  secretlessLog(second, data);
  if (mode === 'snapshot') {
    const { workspace, token } = await openWorkspace(data);
    assert.equal(workspace.orders.length, 3, 'actual browser-created order persists before reset');
    secretlessLog(second, data, [token]);
    fs.writeFileSync(third, JSON.stringify({ ...snapshot(data), sessionToken: token }), {
      mode: 0o600,
      flag: 'wx',
    });
    console.log('PASS: launcher manifest and log keep generated credentials private');
    return;
  }
  assert.equal(mode, 'reset');
  const prior = JSON.parse(fs.readFileSync(third, 'utf8'));
  const current = snapshot(data);
  assert(current.initialDealId !== prior.initialDealId, 'new seed deal identity');
  for (const account of current.accounts) {
    const previous = prior.accounts.find(a => a.key === account.key);
    assert(
      previous &&
        previous.id !== account.id &&
        previous.passwordHash !== account.passwordHash &&
        previous.totpHash !== account.totpHash,
      'each fixture identity and authenticator regenerated'
    );
  }
  const token = await freshWorkspace(data, prior);
  secretlessLog(second, data, [prior.sessionToken, token]);
  console.log(
    'PASS: second actual launch regenerates every account and seed; new buyer sees only fresh records'
  );
}

// Never dump assertion values, stack traces or test credential material.
main().catch(error => {
  console.error(
    'Local launcher lifecycle verification failed: ' +
      (error instanceof assert.AssertionError
        ? error.message.split('\n')[0]
        : 'unexpected local test error')
  );
  process.exitCode = 1;
});
