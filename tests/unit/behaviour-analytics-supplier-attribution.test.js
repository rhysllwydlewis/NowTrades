'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildSummary } = require('../../utils/behaviourAnalytics');
const { buildEntityPerformance } = require('../../utils/behaviourAnalyticsDecision');

// Both bugs covered here share one root cause: canonical supplier profile
// URLs (/supplier/name--token) never carry an ?id= query string -- the slug
// token is a one-way hash of the real id, not the id itself (see
// services/publicSupplierSeo.service.js#supplierSlugToken). Any code that
// tried to recover the id by parsing the *current* location.search, or by
// parsing a *link's* href query string, silently got nothing on these URLs.
// public-supplier-avatar.js had the same class of bug (fixed alongside
// this); this file guards the two spots in behaviour-analytics.js that had
// it too: page-view attribution (currentEntityContext/currentPageSupplierId)
// and outbound-click attribution (linkEntityContext).

function makeCapturingTarget() {
  const listeners = {};
  return {
    addEventListener: jest.fn((type, handler) => {
      listeners[type] = listeners[type] || [];
      listeners[type].push(handler);
    }),
    removeEventListener: jest.fn(),
    listeners,
  };
}

function makeElement({ tagName = 'A', dataset = {}, href = '', textContent = '' } = {}) {
  const el = {
    tagName,
    dataset,
    href,
    textContent,
    value: '',
    style: {},
    closest(selector) {
      if (selector === 'a, button, [role="button"], input[type="submit"]') {
        return tagName === 'A' || tagName === 'BUTTON' ? el : null;
      }
      if (selector === '.ph-no-capture, [data-analytics-sensitive]') {
        return null;
      }
      if (selector === '[data-supplier-id]') {
        return dataset.supplierId ? el : null;
      }
      if (selector === '[data-package-id]') {
        return dataset.packageId ? el : null;
      }
      return null;
    },
  };
  return el;
}

function loadBehaviourAnalytics({
  pathname,
  search = '',
  supplierRoute,
  consent = () => true,
  posthog,
} = {}) {
  const code = fs.readFileSync(
    path.join(__dirname, '../../public/assets/js/behaviour-analytics.js'),
    'utf8'
  );

  const documentTarget = makeCapturingTarget();
  const windowTarget = makeCapturingTarget();
  const sessionStore = {};

  const sandbox = {
    window: {
      location: {
        pathname,
        search,
        href: `https://event-flow.co.uk${pathname}${search}`,
        origin: 'https://event-flow.co.uk',
        hostname: 'event-flow.co.uk',
      },
      EventFlowSupplierRoute: supplierRoute,
      CookieConsent: { getConsent: () => ({ analytics: consent() }) },
      posthog,
      crypto: { randomUUID: () => 'test-session-id' },
      sessionStorage: {
        getItem: key => (key in sessionStore ? sessionStore[key] : null),
        setItem: (key, value) => {
          sessionStore[key] = value;
        },
        removeItem: key => {
          delete sessionStore[key];
        },
      },
      innerWidth: 1200,
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      requestAnimationFrame: () => {},
      addEventListener: windowTarget.addEventListener,
      removeEventListener: windowTarget.removeEventListener,
    },
    document: {
      readyState: 'loading',
      visibilityState: 'hidden',
      hasFocus: () => false,
      referrer: '',
      documentElement: { clientWidth: 1200 },
      addEventListener: documentTarget.addEventListener,
      removeEventListener: documentTarget.removeEventListener,
    },
    navigator: {},
    performance: { now: () => 0 },
    URL,
    URLSearchParams,
    fetch: jest.fn(async url => {
      if (String(url).includes('/behaviour/config')) {
        return {
          ok: true,
          json: async () => ({
            enabled: true,
            heartbeatSeconds: 15,
            posthog: posthog ? { enabled: true, projectKey: 'fixture' } : { enabled: false },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
    module: { exports: {} },
  };

  vm.runInNewContext(code, sandbox);

  return { sandbox, documentListeners: documentTarget.listeners };
}

function collectedEvents(fetchMock) {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/behaviour/collect'))
    .flatMap(([, init]) => JSON.parse(init.body).events);
}

describe('behaviour-analytics supplier id attribution on canonical URLs', () => {
  test('attributes supplier_profile_view via window.EventFlowSupplierRoute, not the id-less canonical URL', async () => {
    const { sandbox } = loadBehaviourAnalytics({
      pathname: '/supplier/celtic-collection--0123456789abcdef',
      supplierRoute: { getSupplierId: () => 'sup_celtic' },
    });

    await sandbox.window.EFAnalytics.start();
    sandbox.window.EFAnalytics.flush();

    const events = collectedEvents(sandbox.fetch);
    const view = events.find(e => e.event === 'supplier_profile_view');
    expect(view).toBeDefined();
    expect(view.properties.supplierId).toBe('sup_celtic');
  });

  test('falls back to the query string when EventFlowSupplierRoute is unavailable (e.g. supplier.html?id=... directly)', async () => {
    const { sandbox } = loadBehaviourAnalytics({
      pathname: '/supplier.html',
      search: '?id=sup_legacy',
    });

    await sandbox.window.EFAnalytics.start();
    sandbox.window.EFAnalytics.flush();

    const events = collectedEvents(sandbox.fetch);
    const view = events.find(e => e.event === 'supplier_profile_view');
    expect(view).toBeDefined();
    expect(view.properties.supplierId).toBe('sup_legacy');
  });

  test('attributes a supplier-card click using the link’s data-supplier-id, not its id-less href', async () => {
    const { sandbox, documentListeners } = loadBehaviourAnalytics({ pathname: '/suppliers' });

    await sandbox.window.EFAnalytics.start();
    const clickHandler = documentListeners.click && documentListeners.click[0];
    expect(typeof clickHandler).toBe('function');

    const link = makeElement({
      tagName: 'A',
      dataset: { supplierId: 'sup_target', action: 'view-profile' },
      href: 'https://event-flow.co.uk/supplier/other-supplier--fedcba9876543210',
    });
    clickHandler({ target: link });
    sandbox.window.EFAnalytics.flush();

    const events = collectedEvents(sandbox.fetch);
    const clicked = events.find(e => e.event === 'result_clicked');
    expect(clicked).toBeDefined();
    expect(clicked.properties.resultType).toBe('supplier');
    expect(clicked.properties.supplierId).toBe('sup_target');
    expect(clicked.properties.resultId).toBe('sup_target');
  });
});

describe('first-party directory shortlist events', () => {
  test('ignores generic and explicitly labelled shortlist clicks, retains confirmed event schema and separate provider behavior', async () => {
    const posthog = { __SV: 1, init: jest.fn(), opt_in_capturing: jest.fn(), capture: jest.fn() };
    const { sandbox, documentListeners } = loadBehaviourAnalytics({
      pathname: '/suppliers',
      posthog,
    });
    await sandbox.window.EFAnalytics.start();
    const click = documentListeners.click[0];
    click({ target: makeElement({ tagName: 'BUTTON', textContent: 'Open shortlist' }) });
    click({
      target: makeElement({
        tagName: 'BUTTON',
        textContent: 'Saved',
        dataset: { analyticsEvent: 'shortlist_add' },
      }),
    });
    click({
      target: makeElement({
        tagName: 'BUTTON',
        textContent: 'Remove from shortlist',
        dataset: { analyticsEvent: 'shortlist_remove' },
      }),
    });
    const properties = {
      itemType: 'supplier',
      itemId: 'fixture-trade',
      supplierId: 'fixture-trade',
      source: 'suppliers',
    };
    expect(sandbox.window.EFAnalytics.trackFirstParty('shortlist_add', properties)).toBe(true);
    expect(sandbox.window.EFAnalytics.trackFirstParty('shortlist_remove', properties)).toBe(true);
    sandbox.window.EFAnalytics.track('result_clicked', {
      resultType: 'supplier',
      resultId: 'fixture-trade',
    });
    sandbox.window.EFAnalytics.flush();
    const events = collectedEvents(sandbox.fetch).filter(event =>
      event.event.startsWith('shortlist_')
    );
    expect(events.map(event => [event.event, event.properties])).toEqual([
      ['shortlist_add', properties],
      ['shortlist_remove', properties],
    ]);
    expect(posthog.capture).toHaveBeenCalledWith('result_clicked', expect.anything());
    expect(posthog.capture.mock.calls.map(([name]) => name)).not.toContain('shortlist_add');
    expect(posthog.capture.mock.calls.map(([name]) => name)).not.toContain('shortlist_remove');

    const preceding = ['search_performed', 'supplier_profile_view', 'package_view'].map(
      (event, index) => ({
        event,
        sessionIdHash: 'fixture-session',
        timestamp: new Date(Date.now() - (6 - index) * 1000).toISOString(),
        properties: {},
      })
    );
    const converted = [
      ...preceding,
      ...events.map(event => ({ ...event, sessionIdHash: 'fixture-session' })),
    ];
    expect(
      buildEntityPerformance(converted).suppliers.find(row => row.id === 'fixture-trade').saves
    ).toBe(1);
    expect(buildSummary(converted).funnel.find(row => row.key === 'save').sessions).toBe(1);
    const removedOnly = converted.filter(event => event.event !== 'shortlist_add');
    expect(buildSummary(removedOnly).funnel.find(row => row.key === 'save').sessions).toBe(0);
    expect(
      buildEntityPerformance(removedOnly).suppliers.find(row => row.id === 'fixture-trade').saves
    ).toBe(0);
  });

  test.each([
    ['/suppliers', 'Open shortlist', '', []],
    ['/suppliers', 'Save supplier', 'shortlist_add', []],
    ['/suppliers', 'Request quote', 'shortlist_remove', ['enquiry_started']],
    ['/suppliers', 'Add to my plan and shortlist', '', ['package_add_to_plan']],
    ['/suppliers', 'Save supplier', 'fixture_explicit', ['fixture_explicit']],
    [
      '/supplier/example',
      'Remove from shortlist',
      'shortlist_remove',
      ['shortlist_remove', 'shortlist_add'],
    ],
    ['/package/example', 'Save package', '', ['shortlist_add']],
    ['/suppliers', 'Checkout', '', ['checkout_started']],
  ])(
    'click classification preserves order and properties: %s / %s / %s',
    async (pathname, textContent, analyticsEvent, expected) => {
      const { sandbox, documentListeners } = loadBehaviourAnalytics({ pathname });
      await sandbox.window.EFAnalytics.start();
      sandbox.window.EFAnalytics.flush();
      const baseline = collectedEvents(sandbox.fetch).length;
      documentListeners.click[0]({
        target: makeElement({
          tagName: 'BUTTON',
          textContent,
          dataset: {
            analyticsEvent,
            analyticsLabel: 'fixture-label',
            analyticsItemType: 'fixture-kind',
            analyticsItemId: 'fixture-explicit-id',
            itemId: 'fixture-item',
            supplierId: 'fixture-trade',
            packageId: 'fixture-service',
          },
        }),
      });
      sandbox.window.EFAnalytics.flush();
      const events = collectedEvents(sandbox.fetch).slice(baseline);
      const source = pathname.startsWith('/suppliers')
        ? 'suppliers'
        : pathname.startsWith('/package')
          ? 'package'
          : 'supplier';
      const context = { supplierId: 'fixture-trade', packageId: 'fixture-service' };
      const properties = {
        fixture_explicit: {
          eventLabel: 'fixture-label',
          itemType: 'fixture-kind',
          itemId: 'fixture-explicit-id',
          ...context,
          source: 'delegated_click',
        },
        shortlist_remove: {
          eventLabel: 'fixture-label',
          itemType: 'fixture-kind',
          itemId: 'fixture-explicit-id',
          ...context,
          source: 'delegated_click',
        },
        shortlist_add: {
          itemType: source === 'package' ? 'package' : 'supplier',
          itemId: 'fixture-item',
          ...context,
          source,
        },
        enquiry_started: { ...context, source },
        package_add_to_plan: { ...context, source },
        checkout_started: { source },
      };
      expect(events.map(event => [event.event, event.properties])).toEqual(
        expected.map(name => [name, properties[name]])
      );
    }
  );

  test('first-party event still requires current consent even after starting analytics', async () => {
    let consent = true;
    const { sandbox, documentListeners } = loadBehaviourAnalytics({
      pathname: '/suppliers',
      consent: () => consent,
    });
    await sandbox.window.EFAnalytics.start();
    sandbox.window.EFAnalytics.flush();
    const baseline = collectedEvents(sandbox.fetch).length;
    consent = false;
    documentListeners.click[0]({
      target: makeElement({
        tagName: 'BUTTON',
        textContent: 'Request quote',
        dataset: { analyticsEvent: 'fixture_explicit' },
      }),
    });
    expect(
      sandbox.window.EFAnalytics.trackFirstParty('shortlist_add', {
        itemType: 'supplier',
        itemId: 'fixture-trade',
      })
    ).toBe(false);
    sandbox.window.EFAnalytics.flush();
    expect(collectedEvents(sandbox.fetch).slice(baseline)).toEqual([]);
  });
});
