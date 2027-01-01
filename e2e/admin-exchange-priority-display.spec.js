import { test, expect } from '@playwright/test';

const origin = 'https://exchange-priority-fixture.test';
const allScopes = [
  'verify',
  'match',
  'review',
  'escrow',
  'support',
  'audit',
  'rules',
  'access',
  'finance',
];

function workspace(scopes) {
  const has = scope => scopes.includes(scope);
  const finance = has('review') || has('escrow');
  const commercial = finance || has('match');
  const held = commercial || has('support');
  const actor = { id: 'fixture-staff', role: 'admin', scopes, mfaVerified: true };
  const deal = (id, status, escrow) => ({
    id,
    status,
    escrow,
    restricted: !commercial,
    statusHistory: [],
    actions: [],
  });
  const deals = [
    ...(held ? [deal('fixture-held-unknown', 'DISPUTED', null)] : []),
    ...(held
      ? [
          deal(
            'fixture-held-protected',
            'RECONCILIATION_REQUIRED',
            finance ? { status: 'PROTECTED' } : null
          ),
        ]
      : []),
    ...(commercial
      ? [
          deal(
            'fixture-closed-unfunded',
            'PROVIDER_DECLINED',
            finance
              ? {
                  status: 'DECLINED',
                  closureReference: 'synthetic-closure',
                  closedAt: '2026-12-30T08:00:00Z',
                  closureAuthority: 'BOTH_PARTIES',
                }
              : null
          ),
        ]
      : []),
    ...(commercial
      ? [deal('fixture-proposal', 'ESCROW_PROPOSED', finance ? { status: 'PROPOSED' } : null)]
      : []),
    ...(has('verify') && !commercial
      ? [deal('fixture-verifier-protected', 'FUNDED_PROTECTED', { status: 'PROTECTED' })]
      : []),
  ];
  const supportCase = (id, dealId) => ({
    id,
    dealId,
    subject: 'Synthetic case',
    status: 'open',
    messages: [],
    internal: true,
  });
  return {
    mode: 'sandbox',
    actor,
    organisations: has('verify')
      ? [
          {
            id: 'fixture-pending-org',
            legalName: 'Synthetic organisation name',
            status: 'PENDING_VERIFICATION',
          },
        ]
      : [],
    invitations: has('verify')
      ? [
          {
            id: 'fixture-member-appointment',
            orgId: 'fixture-pending-org',
            email: 'synthetic-member@example.invalid',
            status: 'awaiting-approval',
          },
        ]
      : [],
    deals,
    orders: [],
    cases: has('support')
      ? [
          supportCase('fixture-open-case', 'fixture-held-unknown'),
          supportCase('fixture-confirmed-case', 'fixture-closed-unfunded'),
          supportCase('fixture-unlinked-case', null),
          supportCase('fixture-protected-case', 'fixture-held-protected'),
        ]
      : [],
    governance: {
      reviews: [],
      rules: has('rules')
        ? [{ id: 'fixture-rule', version: 'synthetic-rules-v1', status: 'awaiting_approval' }]
        : [],
      accessRequests: has('access')
        ? [
            {
              id: 'fixture-access-request',
              staffId: 'synthetic-staff-identity',
              scope: 'review',
              status: 'awaiting_approval',
            },
          ]
        : [],
      caseActions: [],
      events: [],
      read: [],
    },
    integrationStatus: { provider: 'available', registry: 'available' },
  };
}

async function routeFixture(page, scopes, overrides = {}) {
  const data = { ...workspace(scopes), ...overrides };
  const blocked = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') {
      blocked.push(route.request().method());
      return route.abort();
    }
    if (url.pathname === '/exchange-admin')
      return route.fulfill({ path: 'public/exchange-admin.html', contentType: 'text/html' });
    if (url.pathname.startsWith('/assets/'))
      return route.fulfill({ path: `public${url.pathname}` });
    if (url.pathname.endsWith('/session'))
      return route.fulfill({ json: { mode: 'sandbox', authenticated: true, actor: data.actor } });
    if (url.pathname.endsWith('/workspace')) return route.fulfill({ json: data });
    return route.fulfill({ status: 404, json: {} });
  });
  return blocked;
}

for (const scope of allScopes) {
  test(`priority overview respects the individual ${scope} scope`, async ({ page }) => {
    const blocked = await routeFixture(page, [scope]);
    await page.goto(`${origin}/exchange-admin#overview`);
    const panel = page
      .locator('main .panel')
      .filter({ has: page.getByRole('heading', { name: 'Priority work' }) });
    await expect(panel).toBeVisible();
    await expect(page.locator('#nav').getByRole('link', { name: 'Back to admin overview' })).toHaveAttribute('href', '/admin');
    const categories = {
      'Organisation verification': scope === 'verify',
      'Member appointment': scope === 'verify',
      'Deal exception': ['review', 'match', 'escrow', 'support'].includes(scope),
      'Support case': scope === 'support',
      'Rule revision': scope === 'rules',
      'Access request': scope === 'access',
    };
    for (const [label, visible] of Object.entries(categories)) {
      await expect(panel.getByRole('cell', { name: label, exact: true })).toHaveCount(
        visible ? (label === 'Deal exception' ? 2 : label === 'Support case' ? 4 : 1) : 0
      );
    }
    for (const privateValue of [
      'synthetic-member@example.invalid',
      'synthetic-staff-identity',
      'Synthetic organisation name',
    ]) {
      await expect(panel).not.toContainText(privateValue);
    }
    if (scope === 'finance' || scope === 'audit') {
      await expect(panel).toContainText('No priority review queues are available for this role.');
    }
    expect(blocked.filter(method => method !== 'GET')).toEqual([]);
  });
}

test('combined restricted staff priorities and funding evidence remain honest across screen sizes', async ({
  page,
}) => {
  await routeFixture(page, ['verify', 'support', 'access']);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${origin}/exchange-admin#overview`);
    const panel = page
      .locator('main .panel')
      .filter({ has: page.getByRole('heading', { name: 'Priority work' }) });
    await expect(panel.getByRole('cell', { name: 'Member appointment', exact: true })).toHaveCount(
      1
    );
    await expect(panel.getByRole('cell', { name: 'Support case', exact: true })).toHaveCount(4);
    await expect(panel.getByRole('cell', { name: 'Access request', exact: true })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true
    );
    const link = panel.getByRole('link', { name: 'fixture-open-case', exact: true });
    await link.focus();
    await expect(link).toBeFocused();
    await link.press('Enter');
    await expect(page.getByRole('heading', { name: 'Dispute fixture-open-case' })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('Restricted');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true
    );
  }
});

test('authorised review distinguishes missing, confirmed unfunded, protected and proposal evidence', async ({
  page,
}) => {
  await routeFixture(page, ['review', 'support']);
  await page.goto(`${origin}/exchange-admin#disputes`);
  const cases = page.getByRole('region', { name: 'Case, Deal, Issue, Funds, Status, Owner' });
  await expect(cases.getByRole('row').filter({ hasText: 'fixture-open-case' })).toContainText(
    'Unknown'
  );
  await expect(cases.getByRole('row').filter({ hasText: 'fixture-confirmed-case' })).toContainText(
    'Confirmed unfunded'
  );
  await expect(cases.getByRole('row').filter({ hasText: 'fixture-protected-case' })).toContainText(
    'Protected'
  );
  await expect(cases.getByRole('row').filter({ hasText: 'fixture-unlinked-case' })).toContainText(
    'Not linked'
  );
  await page.goto(`${origin}/exchange-admin#deals`);
  await expect(page.getByRole('row').filter({ hasText: 'fixture-proposal' })).toContainText(
    'Proposal · funding unconfirmed'
  );
  await expect(page.getByRole('row').filter({ hasText: 'fixture-held-unknown' })).toContainText(
    'Unknown'
  );
});

test('empty overview summary preserves compact tablet panel and names omitted review work honestly', async ({
  page,
}) => {
  await routeFixture(page, allScopes, {
    organisations: [],
    invitations: [],
    deals: [{ id: 'fixture-offered', status: 'OFFERED', escrow: null }],
    cases: [],
    governance: {
      reviews: [],
      rules: [],
      accessRequests: [],
      caseActions: [],
      events: [],
      read: [],
    },
  });
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(`${origin}/exchange-admin#overview`);
  const panel = page
    .locator('main .panel')
    .filter({ has: page.getByRole('heading', { name: 'Priority work' }) });
  await expect(panel).toContainText('No priority items in this summary.');
  await expect(panel.getByRole('link', { name: 'Deal reviews', exact: true })).toBeVisible();
  expect((await panel.boundingBox()).height).toBeLessThan(250);
});
