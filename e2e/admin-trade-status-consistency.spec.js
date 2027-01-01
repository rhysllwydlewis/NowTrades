import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';

const origin = 'https://trade-status.test';
const id = 'fixture-trade';
const base = {
  id,
  name: 'Fixture Trade',
  email: 'fixture@example.invalid',
  category: 'Building',
  publicProfilePath: '/supplier/fixture-trade--0123456789abcdef',
  calendarPublishing: {
    override: null,
    defaultCanPublish: false,
    canPublish: false,
    updatedAt: null,
  },
  reviewMetrics: { publishedCount: 0, averageRating: null },
};
const approved = {
  ...base,
  approved: true,
  verified: true,
  verificationStatus: 'approved',
  healthScore: 61,
};
const suspended = {
  ...base,
  approved: false,
  verified: false,
  verificationStatus: 'suspended',
  healthScore: 61,
};
function deferred() {
  let release;
  const promise = new Promise(resolve => {
    release = resolve;
  });
  return { promise, release };
}
const scriptPaths = [
  '/assets/js/pages/admin-supplier-detail-init.js',
  '/assets/js/pages/admin-supplier-trust-consistency.js',
];

async function fixture(page, initial) {
  const state = {
    detail: initial,
    detailStatus: 200,
    audit: [],
    auditStatus: 200,
    detailCalls: 0,
    auditCalls: 0,
    writes: 0,
  };
  const detailPlans = new Map();
  const auditPlans = new Map();
  await page.addInitScript(() => {
    window.fixtureSettled = {};
    window.AdminShared = {
      api: async path => {
        try {
          const response = await fetch(path);
          if (!response.ok) throw new Error('Fixture unavailable');
          return await response.json();
        } finally {
          setTimeout(() => {
            window.fixtureSettled[path] = (window.fixtureSettled[path] || 0) + 1;
          }, 0);
        }
      },
      escapeHtml(value) {
        const el = document.createElement('div');
        el.textContent = String(value);
        return el.innerHTML;
      },
      showToast: () => {},
    };
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') {
      state.writes++;
      return route.abort();
    }
    const p = url.pathname;
    if (p === '/admin-supplier-detail')
      return route.fulfill({ path: 'public/admin-supplier-detail.html', contentType: 'text/html' });
    if (scriptPaths.includes(p) || (p.endsWith('.css') && existsSync('public' + p)))
      return route.fulfill({ path: 'public' + p });
    if (p.endsWith('.js'))
      return route.fulfill({ body: '', contentType: 'application/javascript' });
    if (p === '/api/admin/suppliers/' + id) {
      const plan = detailPlans.get(++state.detailCalls);
      if (plan) {
        await plan.promise;
        return route.fulfill({ status: plan.status, json: { supplier: plan.detail } });
      }
      return route.fulfill({ status: state.detailStatus, json: { supplier: state.detail } });
    }
    if (p === '/api/admin/suppliers/' + id + '/audit') {
      const plan = auditPlans.get(++state.auditCalls);
      if (plan) {
        await plan.promise;
        return route.fulfill({ status: plan.status, json: { audit: plan.audit } });
      }
      return route.fulfill({ status: state.auditStatus, json: { audit: state.audit } });
    }
    return route.fulfill({ json: { items: [], packages: [], photos: [], reviews: [] } });
  });
  state.holdDetail = (count, detail, status = 200) => {
    const gate = deferred();
    detailPlans.set(count, { ...gate, detail, status });
    return gate.release;
  };
  state.holdAudit = (count, audit, status = 200) => {
    const gate = deferred();
    auditPlans.set(count, { ...gate, audit, status });
    return gate.release;
  };
  state.goto = () => page.goto(origin + '/admin-supplier-detail?id=' + id);
  state.refresh = () =>
    page.evaluate(() => {
      window.refreshDashboardData();
    });
  state.settled = async (path, count) =>
    expect
      .poll(() => page.evaluate(path => window.fixtureSettled[path] || 0, path))
      .toBeGreaterThanOrEqual(count);
  return state;
}
const status = page => page.locator('#supplierStatus');
const trustCard = page => page.locator('#adminSupplierTrustSafety');
const profileApproval = page =>
  trustCard(page).getByText('Profile approval', { exact: true }).locator('..');

test('one record shows listing flag and verification mismatch without contradictory approval labels', async ({
  page,
}) => {
  const state = await fixture(page, {
    ...base,
    approved: false,
    verified: true,
    verificationStatus: 'approved',
  });
  await state.goto();
  await expect(status(page)).toContainText('Listing not approved');
  await expect(status(page)).toContainText('Verification mismatch');
  await expect(status(page)).not.toContainText('Listing approved');
  await expect(page.locator('#verifySupplierBtn')).toHaveText('Verification recorded');
  await expect(profileApproval(page)).toContainText('Not approved');
  await expect(profileApproval(page)).toContainText('Record mismatch');
  await expect(trustCard(page)).toContainText('Confirm reviewed evidence only');
  await expect(trustCard(page).getByRole('link', { name: 'Open public profile' })).toHaveAttribute(
    'href',
    base.publicProfilePath + '?preview=true'
  );
  expect(state.detailCalls).toBe(1);
  await page.getByText('Record details', { exact: true }).click();
  await expect(page.locator('#supplierMeta')).toContainText('Identity verified: Yes');
  await expect(page.locator('#supplierMeta')).toContainText(
    'Verification status: Approved (record mismatch)'
  );
  await expect(page.locator('#supplierMeta')).toContainText('Quality Score: —');
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [1440, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(text => {
      document.documentElement.style.fontSize = text + '%';
    }, text);
    expect(await status(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    const cardLayout = await trustCard(page).evaluate(el => ({
      width: el.clientWidth,
      scrollWidth: el.scrollWidth,
      overflow: [...el.querySelectorAll('*')]
        .filter(child => child.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)
        .map(child => [child.tagName, child.className, child.textContent.slice(0, 60)]),
    }));
    expect(
      cardLayout.scrollWidth,
      `trust card at ${width}px/${text}%: ${JSON.stringify(cardLayout)}`
    ).toBeLessThanOrEqual(cardLayout.width + 1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(2);
  }
  expect(state.writes).toBe(0);
});

test('confirmed, conflicting, legacy and unknown states update both views from each single read', async ({
  page,
}) => {
  const state = await fixture(page, approved);
  await state.goto();
  await expect(status(page)).toContainText('Listing approved');
  await expect(status(page)).toContainText('Verification: Approved');
  await expect(profileApproval(page)).toContainText('Approved');
  await expect(profileApproval(page)).not.toContainText('Record mismatch');
  await expect(page.locator('#approveBtn')).toBeDisabled();
  await expect(page.locator('#suspendBtn')).toBeEnabled();
  state.detail = { ...base, approved: true, verified: false, verificationStatus: 'rejected' };
  await state.refresh();
  await expect(status(page)).toContainText('Listing approved');
  await expect(status(page)).toContainText('Verification mismatch');
  await expect(status(page)).not.toContainText('Listing Active');
  await expect(profileApproval(page)).toContainText('Record mismatch');
  await expect(profileApproval(page)).toContainText('other eligibility checks still apply');
  state.detail = { ...base, approved: true, verified: true, verificationStatus: 'verified' };
  await state.refresh();
  await expect(status(page)).toContainText('Verification: Approved');
  await expect(profileApproval(page)).not.toContainText('Record mismatch');
  state.detail = { ...base, approved: 'yes', verified: 'yes', verificationStatus: ['approved'] };
  await state.refresh();
  await expect(status(page)).toContainText('Listing approval unknown');
  await expect(status(page)).toContainText('Verification: Unknown');
  await expect(profileApproval(page)).toContainText('Unknown');
  await expect(status(page)).not.toContainText('Listing approved');
  expect(state.detailCalls).toBe(4);
  expect(state.writes).toBe(0);
});

test('loading, stale audit and failed refresh never retain a previously confirmed approval or trust view', async ({
  page,
}) => {
  const state = await fixture(page, approved);
  const first = state.holdDetail(1, approved);
  await state.goto();
  await expect.poll(() => state.detailCalls).toBe(1);
  await expect(status(page)).toContainText('Loading approval and verification');
  await expect(trustCard(page)).toContainText('Loading trust and safety');
  await expect(page.locator('#verifySupplierBtn')).toBeDisabled();
  first();
  await expect(status(page)).toContainText('Listing approved');
  const oldAudit = state.holdAudit(1, [
    { action: 'supplier_approved', actor: 'Fixture', details: { notes: 'Old confirmation' } },
  ]);
  await page.locator('[data-tab="verification"]').click();
  await expect.poll(() => state.auditCalls).toBe(1);
  const refreshed = state.holdDetail(2, suspended);
  state.audit = [
    { action: 'supplier_suspended', actor: 'Fixture', details: { notes: 'Current suspension' } },
  ];
  await state.refresh();
  await expect.poll(() => state.detailCalls).toBe(2);
  await expect(status(page)).toContainText('Loading approval and verification');
  await expect(page.locator('#verificationTimeline')).toContainText('Loading verification history');
  await expect(trustCard(page)).toContainText('Loading trust and safety');
  await expect(trustCard(page).locator('[data-trust-badge]')).toHaveCount(0);
  refreshed();
  await expect(status(page)).toContainText('Verification: Suspended');
  await expect(status(page)).toContainText('Listing not approved');
  await expect(profileApproval(page)).toContainText('Not approved');
  await expect(page.locator('#verificationTimeline')).toContainText('Current suspension');
  oldAudit();
  await state.settled('/api/admin/suppliers/' + id + '/audit', 2);
  await expect(page.locator('#verificationTimeline')).not.toContainText('Old confirmation');
  state.detailStatus = 503;
  await state.refresh();
  await expect(status(page)).toContainText('Approval and verification unavailable');
  await expect(trustCard(page)).toContainText('Trust and safety unavailable');
  await expect(page.locator('#verificationTimeline')).toContainText(
    'Verification history unavailable'
  );
  await expect(page.locator('#approveBtn')).toBeDisabled();
  await expect(page.locator('#supplierStatus')).not.toContainText('Listing approved');
  state.detailStatus = 200;
  state.detail = approved;
  state.audit = [];
  await page.locator('#retryLoadSupplierBtn').click();
  await expect(status(page)).toContainText('Listing approved');
  await expect(profileApproval(page)).toContainText('Approved');
  await expect(page.locator('#verificationTimeline')).toContainText(
    'No verification events recorded yet.'
  );
  expect(state.detailCalls).toBe(4);
  expect(state.writes).toBe(0);
});

test('older trade read arrival cannot replace a newer current header or trust card', async ({
  page,
}) => {
  const state = await fixture(page, approved);
  await state.goto();
  await expect(status(page)).toContainText('Listing approved');
  const older = state.holdDetail(2, { ...suspended, name: 'Older trade state' });
  await state.refresh();
  await expect.poll(() => state.detailCalls).toBe(2);
  const newest = state.holdDetail(3, { ...approved, name: 'Current trade state' });
  await state.refresh();
  await expect.poll(() => state.detailCalls).toBe(3);
  newest();
  await expect(page.locator('#supplierName')).toHaveText('Current trade state');
  await expect(status(page)).toContainText('Listing approved');
  await expect(profileApproval(page)).toContainText('Approved');
  older();
  await state.settled('/api/admin/suppliers/' + id, 3);
  await expect(page.locator('#supplierName')).toHaveText('Current trade state');
  await expect(status(page)).toContainText('Listing approved');
  await expect(profileApproval(page)).not.toContainText('Not approved');
  expect(state.writes).toBe(0);
});
