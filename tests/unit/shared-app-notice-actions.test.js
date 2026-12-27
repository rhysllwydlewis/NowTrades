'use strict';

// Execute the exact shared browser code with synthetic responses. Neither the
// supplier nor administrative destructive endpoint is contacted in this suite.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../public/assets/js/app.js'), 'utf8');
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) {
    throw new Error(`Missing tested source: ${start}`);
  }
  return source.slice(from, to);
};
const profile = [
  section('function efConfirm(options) {', '/** Message shown in #pkg-status'),
  section('let profileDeletionPending = false;', '// Make functions globally accessible'),
  'this.invoke = deleteProfile;',
].join('\n');
const reset = section(
  "  const resetBtn = document.getElementById('reset-demo');",
  '  // Helper function to add CSRF token to requests'
);
const plan = section(
  "    container.querySelectorAll('[data-add]').forEach",
  "    container.querySelectorAll('[data-add-local]')"
);
const chart = section(
  'let adminMetricsChart = null;',
  "document.addEventListener('DOMContentLoaded'"
);

function run(code, context) {
  vm.createContext(context);
  vm.runInContext(code, context);
}

describe('Shared app destructive actions and confirmation', () => {
  test.each([
    ['cancelled', false, false, []],
    ['unavailable confirmation', undefined, false, ['error']],
    ['server error', true, false, ['fetch', 'error']],
    ['successful delete', true, true, ['fetch', 'success', 'delay', 'reload']],
  ])('supplier profile deletion: %s', async (_label, approved, ok, expected) => {
    const events = [];
    const context = {
      console: { error() {} },
      window: {
        setTimeout: callback => {
          events.push('delay');
          callback();
        },
      },
      location: { reload: () => events.push('reload') },
      efSay: (_message, tone) => events.push(tone),
      fetch: async (url, options) => {
        expect(url).toBe('/api/v1/me/suppliers/test%2Fid');
        expect(options.method).toBe('DELETE');
        events.push('fetch');
        return { ok, json: async () => ({ error: 'synthetic rejection' }) };
      },
    };
    if (approved !== undefined) {
      context.window.SupplierDashboardHome = {
        confirm: async options => {
          expect(options.message).toMatch(/cannot be undone/);
          return approved;
        },
      };
    }
    run(profile, context);
    await context.invoke('test/id');
    expect(events).toEqual(expected);
  });

  test.each([
    ['unavailable confirmation', undefined, false, ['error']],
    ['cancelled', false, false, []],
    ['server error', true, false, ['fetch', 'error']],
    ['successful reset', true, true, ['fetch', 'success', 'delay', 'reload']],
  ])('admin demo reset: %s', async (_label, approved, ok, expected) => {
    const events = [];
    const button = {
      disabled: false,
      textContent: 'Reset demo',
      addEventListener: (_type, handler) => {
        button.click = handler;
      },
    };
    const context = {
      document: { getElementById: () => button },
      showToast: (_message, tone) => events.push(tone),
      window: {
        location: { reload: () => events.push('reload') },
        setTimeout: callback => {
          events.push('delay');
          callback();
        },
      },
      fetch: async (url, options) => {
        expect(url).toBe('/api/v1/admin/reset-demo');
        expect(options.method).toBe('POST');
        events.push('fetch');
        return { ok, status: ok ? 200 : 500 };
      },
    };
    if (approved !== undefined) {
      context.window.AdminShared = {
        showConfirmModal: async options => {
          expect(options.type).toBe('danger');
          expect(button.disabled).toBe(true);
          return approved;
        },
      };
    }
    run(reset, context);
    await button.click();
    expect(events).toEqual(expected);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('Reset demo');
  });
});

describe('Shared app save action failures and admin chart lifecycle', () => {
  test.each([
    ['unauthorized', false, 401],
    ['server error', false, 500],
    ['successful save', true, 200],
    ['network failure', false, 0],
  ])('customer plan: %s', async (_label, ok, status) => {
    const button = {
      disabled: false,
      textContent: 'Add',
      getAttribute: () => 'test-id',
      addEventListener: (_type, handler) => {
        button.click = handler;
      },
    };
    const showToast = jest.fn();
    run(plan, {
      container: { querySelectorAll: () => [button] },
      showToast,
      window: {},
      fetch: async () => {
        if (!status) {
          throw new Error('network');
        }
        return { ok, status };
      },
    });
    await button.click();
    expect(button.disabled).toBe(ok);
    expect(button.textContent).toBe(ok ? 'Added' : 'Add');
    if (ok) {
      expect(showToast).not.toHaveBeenCalled();
    } else {
      expect(showToast).toHaveBeenCalledWith(expect.any(String), 'error');
      expect(showToast.mock.calls[0][0].startsWith('Sign in')).toBe(status === 401);
    }
  });

  test('bundled chart library loads and old instance is destroyed before replacement', async () => {
    const events = [];
    const root = {
      after: element => {
        root.canvas = element;
        element.isConnected = true;
      },
    };
    const document = {
      querySelector: () => root,
      getElementById: () => root.canvas,
      createElement(type) {
        return type === 'canvas'
          ? { isConnected: false, setAttribute() {}, getContext: () => ({}) }
          : {
              addEventListener(event, handler) {
                if (event === 'load') {
                  root.loaded = handler;
                }
              },
            };
      },
      body: {
        appendChild(element) {
          expect(element.src).toBe('/assets/vendor/chart.umd.js');
          events.push('bundle');
        },
      },
    };
    const context = {
      document,
      console: { warn() {} },
      window: {},
      fetch: async () => ({
        ok: true,
        json: async () => ({ days: ['Today'], pageviews: [1], signups: [2], messages: [3] }),
      }),
    };
    run(`${chart}\nthis.invoke = adminCharts;`, context);
    await context.invoke();
    expect(events).toEqual(['bundle']);
    context.window.Chart = class {
      constructor(_context, settings) {
        expect(settings.data.datasets).toHaveLength(3);
        events.push('created');
      }
      destroy() {
        events.push('destroyed');
      }
    };
    root.loaded();
    await context.invoke();
    expect(events).toEqual(['bundle', 'created', 'destroyed', 'created']);
  });
});
