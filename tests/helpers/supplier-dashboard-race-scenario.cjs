'use strict';

const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const script = fs.readFileSync('public/assets/js/pages/supplier-dashboard-home.js', 'utf8');
const page = fs.readFileSync('public/dashboard-supplier.html', 'utf8');
const body = page
  .slice(page.indexOf('<body'), page.indexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/gi, '');
const pause = (delay = 0) => new Promise(resolve => setTimeout(resolve, delay));
async function flush(turns = 12) {
  for (let turn = 0; turn < turns; turn++) {
    await pause();
  }
}

function payload(days, plan = 'pro', status = 'active', total = 30) {
  return {
    window: { days, requestedDays: days, maxDays: 90 },
    verification: { approved: true, emailVerified: true, status: 'approved' },
    profile: {
      name: 'Synthetic trade',
      topProfileId: 's1',
      publicProfilePath: '/supplier/synthetic',
    },
    packages: { total: 1, active: 1, limit: 50, countedTowardsLimit: 1 },
    messages: { unreadMessages: 0, conversationsWithUnread: 0 },
    enquiries: { newThisPeriod: 2 },
    views: {
      days,
      total,
      daily: [
        { date: '2026-12-26', views: 1 },
        { date: '2026-12-27', views: 2 },
      ],
    },
    reviews: { approvedCount: 0 },
    subscription: { plan, status, limits: { maxPackages: 50 } },
  };
}

function billingRecord(plan, last4) {
  return {
    subscription: { plan, status: 'active' },
    paymentMethodBrand: 'visa',
    paymentMethodLast4: last4,
  };
}

async function create(hash, scenario) {
  const dom = new JSDOM(`<!doctype html><html><head></head>${body}</body></html>`, {
    url: `https://nowtrades.test/dashboard/supplier${hash}`,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  const { document } = window;
  const scrolled = [];
  window.matchMedia = () => ({ matches: false });
  window.Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this.id);
  };
  window.console.log = () => {};
  window.console.error = () => {};
  window.HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  window.HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };

  const reply = (data, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  });
  window.fetch = async url => {
    const target = new URL(String(url), 'https://nowtrades.test');
    if (target.pathname === '/api/supplier/dashboard-summary') {
      return scenario.summary(Number(target.searchParams.get('days')), reply);
    }
    if (target.pathname === '/api/v1/auth/me') {
      return reply({ user: { id: 't1', name: 'Synthetic trade', verified: true } });
    }
    if (target.pathname === '/api/v2/subscriptions/me') {
      return reply(scenario.billing ? await scenario.billing() : { plan: 'free', status: 'free' });
    }
    return reply({});
  };

  let clicked = 0;
  const toggle = document.getElementById('toggle-profile-form');
  const dialog = document.getElementById('sdh-profile-dialog');
  document.getElementById('sup-photo-drop').tabIndex = 0;
  toggle.addEventListener('click', () => {
    clicked++;
    dialog.setAttribute('open', '');
  });
  window.SupplierDashboardOverlays = { isOpen: () => dialog.hasAttribute('open') };
  window.eval(script);

  await flush(3);
  document.dispatchEvent(
    new window.CustomEvent('sdh:suppliers', { detail: { suppliers: [{ id: 's1' }] } })
  );
  await flush();
  return {
    dom,
    window,
    document,
    toggle,
    dialog,
    scrolled,
    get clicked() {
      return clicked;
    },
  };
}

function getText(fixture, id) {
  return fixture.document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
}

async function periodRace() {
  const held = new Map();
  const fixture = await create('', {
    summary: (days, reply) =>
      days === 30
        ? reply(payload(days))
        : new Promise(resolve =>
            held.set(days, () => resolve(reply(payload(days, 'pro', 'active', days))))
          ),
  });
  try {
    const { document } = fixture;
    document.querySelector('[data-sdh-days="7"]').click();
    document.querySelector('[data-sdh-days="90"]').click();
    await flush(2);
    held.get(90)();
    await flush();
    held.get(7)();
    await flush();
    return {
      pressed: document.querySelector('[data-sdh-days][aria-pressed="true"]')?.dataset.sdhDays,
      subtitle: getText(fixture, 'sdh-performance-sub'),
      busy: document.getElementById('supplier-performance-chart').getAttribute('aria-busy'),
      funnel: document.querySelector('.sdh-funnel')?.textContent,
    };
  } finally {
    fixture.dom.window.close();
  }
}

async function deepLink(cancel) {
  const fixture = await create('#photos', { summary: (days, reply) => reply(payload(days)) });
  try {
    const before = fixture.clicked;
    if (cancel) {
      fixture.window.location.hash = '#sdh-support';
      await flush();
    }
    fixture.toggle.disabled = false;
    await pause(250);
    await flush();
    // Merely re-enabling an already-open toggle must not replay the deep link.
    fixture.toggle.disabled = true;
    fixture.toggle.disabled = false;
    await flush();
    return {
      before,
      after: fixture.clicked,
      open: fixture.dialog.hasAttribute('open'),
      scrolledToPhotos: fixture.scrolled.includes('sup-photo-drop'),
    };
  } finally {
    fixture.dom.window.close();
  }
}

async function billingRefresh(stale) {
  let updated = false;
  let releaseOld = null;
  const fixture = await create('', {
    summary: (days, reply) => reply(payload(days, updated ? 'pro_plus' : 'pro')),
    billing: () => {
      if (stale && !updated) {
        return new Promise(resolve => {
          releaseOld = () => resolve(billingRecord('pro', '1111'));
        });
      }
      return updated ? billingRecord('pro_plus', '2222') : billingRecord('pro', '1111');
    },
  });
  try {
    const original = getText(fixture, 'supplier-subscription-card');
    updated = true;
    fixture.document.dispatchEvent(new fixture.window.CustomEvent('sdh:changed'));
    await flush();
    if (releaseOld) {
      releaseOld();
      await flush();
    }
    return { original, updated: getText(fixture, 'supplier-subscription-card') };
  } finally {
    fixture.dom.window.close();
  }
}

async function missingPaymentRecord() {
  const fixture = await create('', {
    summary: (days, reply) => reply(payload(days, 'free', 'past_due')),
    billing: () => ({}),
  });
  try {
    return {
      plan: getText(fixture, 'supplier-subscription-card'),
      tile: getText(fixture, 'sdh-summary-grid'),
    };
  } finally {
    fixture.dom.window.close();
  }
}

async function knownSourceBreakdown() {
  const fixture = await create('', {
    summary: (days, reply) => {
      const data = payload(days);
      data.enquiries.sources = { quoteRequests: 0, contactForm: 2 };
      return reply(data);
    },
  });
  try {
    return fixture.document.querySelector('.sdh-funnel')?.textContent;
  } finally {
    fixture.dom.window.close();
  }
}

async function main() {
  const result = {
    race: await periodRace(),
    link: await deepLink(false),
    cancelledLink: await deepLink(true),
    billing: await billingRefresh(false),
    staleBilling: await billingRefresh(true),
    pastDue: await missingPaymentRecord(),
    knownBreakdown: await knownSourceBreakdown(),
  };
  process.stdout.write(JSON.stringify(result));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
