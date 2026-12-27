'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadExchangePreviewEnvironment } = require('../../utils/exchangePreviewStartup');

const root = path.resolve(__dirname, '../..');
const runtime = path.join(root, 'server-runtime.js');
const telemetry = path.join(root, 'services/backgroundJobTelemetryBridge.js');

function runImport(filename, env, cwd) {
  return spawnSync(process.execPath, ['-e', `require(${JSON.stringify(filename)})`], {
    cwd,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'development',
      JWT_SECRET: 'synthetic-startup-fixture-only-not-a-live-secret',
      ...env,
    },
    encoding: 'utf8',
    timeout: 5000,
  });
}

function expectRefusal(result, message) {
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
  expect(result.stdout).not.toContain('HTTP listener started');
}

describe('dedicated local Exchange startup boundary', () => {
  test('only an explicit true marker bypasses dotenv; ordinary settings preserve existing env precedence', () => {
    const forbiddenDotenv = jest.fn();
    expect(
      loadExchangePreviewEnvironment({ EXCHANGE_LOCAL_PREVIEW: 'true' }, forbiddenDotenv)
    ).toBe(true);
    expect(forbiddenDotenv).not.toHaveBeenCalled();
    const ordinary = { NODE_ENV: 'production', BASE_URL: 'https://site.example.invalid' };
    const load = jest.fn(({ processEnv }) => {
      processEnv.EXCHANGE_LOCAL_PREVIEW = 'false';
      processEnv.DUMMY_SETTING = 'ordinary fixture';
    });
    expect(loadExchangePreviewEnvironment(ordinary, load)).toBe(false);
    expect(ordinary).toEqual({
      NODE_ENV: 'production',
      BASE_URL: 'https://site.example.invalid',
      EXCHANGE_LOCAL_PREVIEW: 'false',
      DUMMY_SETTING: 'ordinary fixture',
    });
  });

  test('dotenv cannot activate local mode or apply a malformed marker and side settings', () => {
    for (const marker of ['true', '1', 'TRUE', ' ']) {
      const ordinary = { NODE_ENV: 'development' };
      expect(() =>
        loadExchangePreviewEnvironment(ordinary, ({ processEnv }) => {
          processEnv.EXCHANGE_LOCAL_PREVIEW = marker;
          processEnv.DUMMY_SETTING = 'do not apply this';
        })
      ).toThrow(/Local Exchange preview|EXCHANGE_LOCAL_PREVIEW/);
      expect(ordinary).toEqual({ NODE_ENV: 'development' });
    }
  });

  test('real dotenv files cannot activate preview before either server runtime or telemetry preload', () => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'exchange-startup-boundary-'));
    try {
      fs.writeFileSync(
        path.join(temporary, '.env'),
        'EXCHANGE_LOCAL_PREVIEW=true\nEXCHANGE_MODE=sandbox\n'
      );
      for (const filename of [runtime, telemetry]) {
        expectRefusal(runImport(filename, {}, temporary), 'not enabled by a .env file');
      }
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  });

  test('actual startup rejects malformed markers, production and unisolated local modes before opening HTTP', () => {
    expectRefusal(
      runImport(runtime, { EXCHANGE_LOCAL_PREVIEW: '1' }, root),
      'exact value true, false, or unset'
    );
    expectRefusal(
      runImport(runtime, { EXCHANGE_LOCAL_PREVIEW: 'true', NODE_ENV: 'production' }, root),
      'dedicated loopback development launcher'
    );
    const local = {
      EXCHANGE_LOCAL_PREVIEW: 'true',
      EXCHANGE_MODE: 'sandbox',
      NOWTRADES_PRIVATE_DEMO: 'true',
      EXCHANGE_SIMULATOR: 'disabled',
      WEBSOCKET_MODE: 'off',
      TRUST_PROXY: 'false',
      EMAIL_ENABLED: 'false',
      PORT: '34567',
      BASE_URL: 'http://127.0.0.1:34567',
    };
    for (const bad of [
      { WEBSOCKET_MODE: 'v2' },
      { EXCHANGE_SIMULATOR: 'enabled' },
      { TRUST_PROXY: 'true' },
      { NOWTRADES_PRIVATE_DEMO: 'false' },
      { EMAIL_ENABLED: 'true' },
      { BASE_URL: 'http://0.0.0.0:34567' },
    ]) {
      expectRefusal(
        runImport(runtime, { ...local, ...bad }, root),
        'dedicated loopback development launcher'
      );
    }
    // No database is configured, so even complete loopback app settings stop
    // at the pre-connect isolation validation rather than attaching anywhere.
    expectRefusal(runImport(runtime, local, root), 'DATABASE_URL is required');
  }, 15000);
});
