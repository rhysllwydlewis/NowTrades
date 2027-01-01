import { test, expect } from '@playwright/test';

const origin = 'https://admin-content-fixture.test';
const allowed = new Set([
  '/assets/js/admin-shared.js',
  '/assets/js/utils/modal-a11y.js',
  '/assets/js/pages/admin-content-receipts.js',
  '/assets/js/pages/admin-content-init.js',
]);
async function fixture(page, kind, loseFirstBeforeSave = false) {
  const rows = [],
    receipts = new Map(),
    writes = [];
  const plural = kind === 'faq' ? 'faqs' : 'announcements';
  let loseFirst = true,
    stale = false;
  await page.addInitScript(() => {
    window.__EF_DASHBOARD_USER__ = { id: 'fixture-admin' };
    window.__CSRF_TOKEN__ = 'fixture-only';
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()),
      p = url.pathname,
      method = route.request().method();
    if (url.origin !== origin) return route.abort();
    if (p === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (allowed.has(p) || (p.startsWith('/assets/css/') && p.endsWith('.css')))
      return route.fulfill({ path: 'public' + p });
    if (p.startsWith('/api/admin/content/edit-receipts/')) {
      const found = receipts.get(p.split('/').pop());
      return route.fulfill({ status: found ? 200 : 404, json: found || { error: 'Not found' } });
    }
    const api = '/api/admin/content/' + plural;
    if (p === api && method === 'GET') return route.fulfill({ json: rows });
    if (p === api + '/fixture-id' && method === 'GET') return route.fulfill({ json: rows[0] });
    if (p.startsWith(api) && ['POST', 'PUT', 'DELETE'].includes(method)) {
      const body = route.request().postDataJSON();
      writes.push({ body, method });
      if (stale)
        return route.fulfill({
          status: 409,
          json: { error: 'This item has changed. Your changes were not applied.' },
        });
      if (loseFirst && loseFirstBeforeSave) {
        loseFirst = false;
        return route.abort('failed');
      }
      const prior = receipts.get(body.requestId);
      if (prior) return route.fulfill({ json: { ...prior, replayed: true } });
      const row = {
        ...body,
        id: 'fixture-id',
        editRevision: 'fixture-rev',
        publicationUnverified: false,
        ...(kind === 'announcement' ? { visibility: 'public-banner' } : {}),
      };
      if (method === 'POST') rows.push(row);
      const receipt = {
        success: true,
        requestId: body.requestId,
        kind,
        action: method === 'POST' ? 'create' : 'update',
        id: 'fixture-id',
        editRevision: 'fixture-rev',
      };
      receipts.set(body.requestId, receipt);
      if (loseFirst) {
        loseFirst = false;
        return route.abort('failed');
      }
      return route.fulfill({ json: { ...receipt, [kind]: row } });
    }
    return route.fulfill({ json: [] });
  });
  return {
    rows,
    writes,
    setStale: () => {
      stale = true;
    },
  };
}
async function start(page, kind) {
  await page.goto(origin + '/admin-content', { waitUntil: 'domcontentloaded' });
  if (kind === 'faq') await page.locator('[data-tab="faqs"]').click();
  await page.locator(kind === 'faq' ? '#addFAQBtn' : '#addAnnouncementBtn').click();
  if (kind === 'faq') {
    await page.locator('#faqQuestion').fill('Fixture question?');
    await page.locator('#faqAnswer').fill('Synthetic answer.');
  } else await page.locator('#announcementMessage').fill('Synthetic draft notice.');
  return page.locator(kind === 'faq' ? '#faqForm' : '#announcementForm');
}
for (const kind of ['faq', 'announcement']) {
  test(kind + ' checks a lost receipt after reload without sending again', async ({ page }) => {
    const state = await fixture(page, kind);
    const form = await start(page, kind);
    await form.locator('button[type=submit]').click();
    await expect.poll(() => state.writes.length).toBe(1);
    await expect(form).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => Object.keys(sessionStorage).filter(k => k.startsWith('nt-content-edit:')).length
        )
      )
      .toBe(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    if (kind === 'faq') await page.locator('[data-tab="faqs"]').click();
    await expect
      .poll(() =>
        page.evaluate(
          () => Object.keys(sessionStorage).filter(k => k.startsWith('nt-content-edit:')).length
        )
      )
      .toBe(0);
    expect(state.writes).toHaveLength(1);
    expect(state.rows).toHaveLength(1);
    const queue = page.locator(kind === 'faq' ? '#faqsList' : '#announcementsList');
    await expect(queue).toContainText(
      kind === 'faq' ? 'Fixture question?' : 'Synthetic draft notice.'
    );
  });
  test(
    kind + ' retries the same request; a stale update keeps the edited draft',
    async ({ page }) => {
      const state = await fixture(page, kind);
      const form = await start(page, kind);
      await form.locator('button[type=submit]').click();
      await expect.poll(() => state.writes.length).toBe(1);
      await expect(form.locator('button[type=submit]')).toBeEnabled();
      await form.locator('button[type=submit]').click();
      await expect(form).toBeHidden();
      expect(state.writes).toHaveLength(2);
      expect(state.writes[0].body.requestId).toBe(state.writes[1].body.requestId);
      expect(state.rows).toHaveLength(1);
      state.setStale();
      await page
        .locator(kind === 'faq' ? '#faqsList' : '#announcementsList')
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
      const edited = page.locator(kind === 'faq' ? '#faqAnswer' : '#announcementMessage');
      await edited.fill('My pending edit');
      await form.locator('button[type=submit]').click();
      await expect.poll(() => state.writes.length).toBe(3);
      expect(state.writes.at(-1).body.expectedRevision).toBe('fixture-rev');
      await expect(edited).toHaveValue('My pending edit');
      await expect(form).toBeVisible();
    }
  );
}

test('a different unresolved draft requires explicit confirmation and cancellation preserves it', async ({
  page,
}) => {
  const state = await fixture(page, 'faq', true);
  const form = await start(page, 'faq');
  const submit = form.locator('button[type=submit]');
  await submit.click();
  await expect.poll(() => state.writes.length).toBe(1);
  await expect(submit).toBeEnabled();
  const answer = page.locator('#faqAnswer');
  await answer.fill('Revised draft');
  await submit.click();
  const confirm = page.getByRole('dialog', { name: 'Submit a different change?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Keep draft' }).click();
  await expect(confirm).toBeHidden();
  await expect(answer).toHaveValue('Revised draft');
  await expect(submit).toBeEnabled();
  expect(state.writes).toHaveLength(1);
  await submit.click();
  await confirm.getByRole('button', { name: 'Submit change' }).click();
  await expect(form).toBeHidden();
  expect(state.writes).toHaveLength(2);
  expect(state.writes[0].body.requestId).not.toBe(state.writes[1].body.requestId);
  expect(state.writes[1].body.answer).toBe('Revised draft');
});

test('unavailable content lists show failure rather than an empty success', async ({ page }) => {
  await fixture(page, 'faq');
  await page.route(
    url =>
      url.origin === origin &&
      [
        '/api/admin/content/announcements',
        '/api/admin/content/faqs',
        '/api/admin/packages',
      ].includes(url.pathname),
    route => route.fulfill({ status: 503, json: { error: 'Unavailable fixture' } })
  );
  await page.goto(origin + '/admin-content', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#announcementsList')).toHaveText('Failed to load announcements');
  await page.locator('[data-tab="faqs"]').click();
  await expect(page.locator('#faqsList')).toHaveText('Failed to load FAQs');
  await page.locator('[data-tab="featured"]').click();
  await expect(page.locator('#featuredPackagesList')).toHaveText(
    'Failed to load featured services'
  );
});

test('manual review check preserves confirmed queue and identifies failed, skipped, partial and created receipts', async ({
  page,
}) => {
  const oldTask = {
    id: 'review-fixture',
    title: 'Existing review',
    status: 'open',
    description: 'Fixture review note',
  };
  const newTask = {
    id: 'new-fixture',
    title: 'New review',
    status: 'open',
    description: 'Synthetic task',
  };
  let tasks = [oldTask];
  let reads = 0;
  const replies = [
    { status: 503, json: { ok: false, outcome: 'failed', createdCount: null } },
    { json: { ok: false, error: 'legacy unsuccessful response' } },
    { json: { ok: true, outcome: 'skipped', createdCount: 0 } },
    { json: { ok: true, outcome: 'no_new_tasks', createdCount: 0, deploymentSkipped: true } },
    { json: { ok: false, outcome: 'partial', createdCount: 1 } },
    { json: { ok: true, outcome: 'created', createdCount: 1 } },
  ];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (
      allowed.has(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname === '/api/admin/content-reviews/run' && route.request().method() === 'POST') {
      const reply = replies.shift();
      if (reply.json.outcome === 'created') tasks = [oldTask, newTask];
      return route.fulfill(reply);
    }
    if (url.pathname === '/api/admin/content-reviews' && route.request().method() === 'GET') {
      reads++;
      return route.fulfill({
        json: { ok: true, tasks, settings: { emailDigestEnabled: false, enabled: true } },
      });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-content?tab=legalDates');
  const queue = page.locator('#reviewQueueContent');
  const status = page.locator('#reviewRunStatus');
  const run = page.locator('#reviewQueueRunBtn');
  await expect(queue).toContainText('Existing review');
  const draft = queue.locator('[data-review-note]');
  await draft.fill('Unsaved fixture evidence');
  const initialReads = reads;
  for (const expected of [
    'Review task check failed',
    'Review task check failed',
    'Check skipped',
    'No new monthly review tasks. Deployment review skipped.',
    'Check incomplete: deployment review unavailable.',
  ]) {
    await run.click();
    await expect(status).toContainText(expected);
    await expect(queue).toContainText('Existing review');
    await expect(draft).toHaveValue('Unsaved fixture evidence');
    await expect(run).toBeEnabled();
  }
  expect(reads).toBe(initialReads);
  await run.click();
  await expect(status).toContainText('1 new review task created');
  await expect(queue).toContainText('New review');
  expect(replies).toHaveLength(0);
});

test('review follow-up retains original review evidence and only closes after a confirmed separate receipt', async ({
  page,
}) => {
  const initialRevision = '2026-12-01T10:00:00Z';
  const review = {
    id: 'review-fixture',
    title: 'Policy wording review',
    status: 'open',
    description: 'Synthetic task',
    updatedAt: initialRevision,
  };
  const legacy = {
    id: 'legacy-fixture',
    title: 'Historic operational review',
    status: 'completed',
    outcome: 'operational_change_required',
    note: 'Earlier review',
    followUp: { id: 'legacy-fixture:follow-up', status: 'unrecorded', owner: null, dueDate: null },
  };
  let rejectAssignment = true;
  let releaseAssign;
  const assignPending = new Promise(resolve => {
    releaseAssign = resolve;
  });
  const writes = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (
      allowed.has(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname === '/api/admin/content-reviews' && method === 'GET')
      return route.fulfill({
        json: { ok: true, tasks: [review, legacy], settings: { emailDigestEnabled: false } },
      });
    if (url.pathname === '/api/admin/content-reviews/review-fixture' && method === 'PATCH') {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (body.expectedUpdatedAt !== review.updatedAt)
        return route.fulfill({ status: 409, json: { ok: false, error: 'Stale review' } });
      if (body.followUp?.operation === 'assign' && rejectAssignment) {
        rejectAssignment = false;
        return route.fulfill({
          status: 503,
          json: { ok: false, error: 'Fixture save unavailable' },
        });
      }
      if (body.followUp?.operation === 'assign') await assignPending;
      const timestamp = `2026-12-01T10:00:0${writes.length}Z`;
      if (!body.followUp)
        Object.assign(review, {
          status: 'completed',
          outcome: body.outcome,
          note: body.note.trim(),
          completedAt: timestamp,
          completedBy: 'fixture-admin',
          followUp: { id: 'review-fixture:follow-up', status: 'open', owner: null, dueDate: null },
        });
      else if (body.followUp.operation === 'assign')
        Object.assign(review.followUp, {
          owner: body.followUp.owner,
          dueDate: body.followUp.dueDate,
        });
      else if (body.followUp.operation === 'close')
        Object.assign(review.followUp, {
          status: 'closed',
          closureNote: body.followUp.note,
          closedAt: timestamp,
          closedBy: 'fixture-reviewer',
        });
      review.updatedAt = timestamp;
      return route.fulfill({ json: { ok: true, task: review } });
    }
    if (method !== 'GET') return route.abort('failed');
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-content?tab=legalDates');
  const queue = page.locator('#reviewQueueContent');
  const card = queue.locator('[data-review-task="review-fixture"]');
  await expect(queue).toContainText('Follow-up outcome unrecorded');
  await expect(queue).toContainText('Outstanding follow-up (1)');
  await card.locator('[data-review-outcome]').selectOption('policy_update_required');
  await card.locator('[data-review-note]').fill('Original review evidence');
  await card.locator('[data-review-complete]').click();
  await expect(queue).toContainText('Outstanding follow-up (2)');
  await expect(card).toContainText('Original review evidence');
  await expect(card).toContainText('Owner: Unassigned');
  await card.locator('[data-follow-up-owner]').fill('Fixture owner');
  await card.locator('[data-follow-up-due]').fill('2027-01-31');
  await card.locator('[data-follow-up-assign]').click();
  await expect.poll(() => writes.length).toBe(2);
  await expect(card.locator('[data-follow-up-assign]')).toBeEnabled();
  await expect(card.locator('[data-follow-up-owner]')).toHaveValue('Fixture owner');
  await expect(card.locator('[data-follow-up-due]')).toHaveValue('2027-01-31');
  await expect(card).toContainText('Owner: Unassigned');
  await card.locator('[data-follow-up-note]').fill('Unsent local closure evidence');
  await card.locator('[data-follow-up-assign]').click();
  await expect.poll(() => writes.length).toBe(3);
  await expect(card.locator('[data-follow-up-note]')).toBeDisabled();
  await expect(card.locator('[data-follow-up-owner]')).toBeDisabled();
  await expect(card.locator('[data-follow-up-due]')).toBeDisabled();
  releaseAssign();
  await expect(card).toContainText('Owner: Fixture owner');
  await expect(card.locator('[data-follow-up-note]')).toBeEnabled();
  await expect(card.locator('[data-follow-up-note]')).toHaveValue('Unsent local closure evidence');
  await card.locator('[data-follow-up-note]').fill('');
  await card.locator('[data-follow-up-close]').click();
  expect(writes).toHaveLength(3);
  await card.locator('[data-follow-up-owner]').fill('Unsaved new owner');
  await card.locator('[data-follow-up-due]').fill('2027-02-01');
  await card.locator('[data-follow-up-note]').fill('Confirmed follow-up evidence');
  await card.locator('[data-follow-up-close]').click();
  await expect(queue).toContainText('Outstanding follow-up (1)');
  const history = queue.locator('details').filter({ hasText: 'Completed reviews (1)' });
  await expect(history.locator('summary')).toContainText('Completed reviews (1)');
  await history.locator('summary').click();
  const recovery = queue
    .locator('details')
    .filter({ hasText: 'Unsaved drafts from changed reviews' });
  await recovery.locator('summary').click();
  await expect(recovery).toContainText('Unsaved new owner');
  await expect(recovery).toContainText('2027-02-01');
  await expect(recovery).not.toContainText('Confirmed follow-up evidence');
  await expect(history).toContainText('Original review evidence');
  await expect(history).toContainText('Confirmed follow-up evidence');
  await expect(history).toContainText('Fixture owner');
  await expect(history).toContainText('fixture-reviewer');
  expect(writes.map(body => body.expectedUpdatedAt)).toEqual([
    initialRevision,
    '2026-12-01T10:00:01Z',
    '2026-12-01T10:00:01Z',
    '2026-12-01T10:00:03Z',
  ]);
});

test('successful unrelated local review receipt preserves unsent fields on other exact cards', async ({
  page,
}) => {
  const baseline = '2027-01-01T00:00:00.000Z';
  const tasks = [
    { id: 'save-a', title: 'Fixture A', status: 'open', description: 'A', updatedAt: baseline },
    { id: 'draft-b', title: 'Fixture B', status: 'open', description: 'B', updatedAt: baseline },
    {
      id: 'draft-c',
      title: 'Fixture C',
      status: 'completed',
      outcome: 'policy_update_required',
      note: 'Earlier',
      completedAt: baseline,
      completedBy: 'fixture-staff',
      updatedAt: baseline,
      followUp: { id: 'draft-c:follow-up', status: 'open', owner: null, dueDate: null },
    },
  ];
  let releasePending;
  const pending = new Promise(resolve => {
    releasePending = resolve;
  });
  let pendingStarted = false;
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (u.pathname === '/assets/js/pages/admin-content-init.js')
      return route.fulfill({
        path: 'public/assets/js/pages/admin-content-init.js',
        contentType: 'application/javascript',
      });
    if (
      [
        '/assets/js/admin-shared.js',
        '/assets/js/utils/modal-a11y.js',
        '/assets/js/pages/admin-content-receipts.js',
      ].includes(u.pathname) ||
      u.pathname.endsWith('.css')
    )
      return route.fulfill({ path: 'public' + u.pathname });
    if (u.pathname === '/api/admin/content-reviews' && route.request().method() === 'GET')
      return route.fulfill({ json: { ok: true, tasks, settings: { emailDigestEnabled: false } } });
    if (
      u.pathname === '/api/admin/content-reviews/draft-b' &&
      route.request().method() === 'PATCH'
    ) {
      pendingStarted = true;
      await pending;
      return route.fulfill({ status: 503, json: { ok: false, error: 'Synthetic unavailable' } });
    }
    if (
      u.pathname === '/api/admin/content-reviews/save-a' &&
      route.request().method() === 'PATCH'
    ) {
      const body = route.request().postDataJSON();
      Object.assign(tasks[0], {
        status: 'completed',
        outcome: body.outcome,
        note: body.note,
        completedAt: '2027-01-01T00:00:01.000Z',
        completedBy: 'fixture-staff',
        updatedAt: '2027-01-01T00:00:01.000Z',
        followUp: null,
      });
      return route.fulfill({ json: { ok: true, task: tasks[0] } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-content?tab=legalDates');
  const a = page.locator('[data-review-task="save-a"]');
  const b = page.locator('[data-review-task="draft-b"]');
  const c = page.locator('[data-review-task="draft-c"]');
  await b.locator('[data-review-outcome]').selectOption('policy_update_required');
  await b.locator('[data-review-note]').fill('Unsaved B evidence');
  await c.locator('[data-follow-up-owner]').fill('Fixture owner');
  await c.locator('[data-follow-up-due]').fill('2027-01-10');
  await c.locator('[data-follow-up-note]').fill('Unsaved C evidence');
  await a.locator('[data-review-outcome]').selectOption('no_change');
  await a.locator('[data-review-note]').fill('Confirmed A evidence');
  await b.locator('[data-review-complete]').click();
  await expect.poll(() => pendingStarted).toBe(true);
  await a.locator('[data-review-complete]').click();
  await expect(page.locator('#reviewQueueContent summary')).toHaveText('Completed reviews (1)');
  expect(await b.locator('[data-review-outcome]').inputValue()).toBe('policy_update_required');
  expect(await b.locator('[data-review-note]').inputValue()).toBe('Unsaved B evidence');
  expect(await c.locator('[data-follow-up-owner]').inputValue()).toBe('Fixture owner');
  expect(await c.locator('[data-follow-up-due]').inputValue()).toBe('2027-01-10');
  expect(await c.locator('[data-follow-up-note]').inputValue()).toBe('Unsaved C evidence');
  await expect(b.locator('[data-review-complete]')).toBeDisabled();
  releasePending();
  await expect(b.locator('[data-review-complete]')).toBeEnabled();
  await expect(b.locator('[data-review-note]')).toHaveValue('Unsaved B evidence');
});

test('review digest displays only confirmed settings and disables retry after an unconfirmed receipt', async ({
  page,
}) => {
  let saved = false;
  let unavailable = true;
  let rejectFirst = true;
  const writes = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/admin-content')
      return route.fulfill({ path: 'public/admin-content.html', contentType: 'text/html' });
    if (
      allowed.has(url.pathname) ||
      (url.pathname.startsWith('/assets/css/') && url.pathname.endsWith('.css'))
    )
      return route.fulfill({ path: 'public' + url.pathname });
    if (url.pathname === '/api/admin/content-reviews' && method === 'GET') {
      return unavailable
        ? route.fulfill({ status: 503, json: { ok: false } })
        : route.fulfill({ json: { ok: true, tasks: [], settings: { emailDigestEnabled: saved } } });
    }
    if (url.pathname === '/api/admin/content-reviews/settings' && method === 'PUT') {
      const request = route.request().postDataJSON();
      writes.push(request);
      if (rejectFirst) {
        rejectFirst = false;
        return route.fulfill({ json: { ok: false, settings: { emailDigestEnabled: false } } });
      }
      saved = request.emailDigestEnabled;
      return route.fulfill({ json: { ok: true, settings: { emailDigestEnabled: saved } } });
    }
    if (method !== 'GET') return route.abort('failed');
    return route.fulfill({ json: {} });
  });
  await page.goto(origin + '/admin-content?tab=legalDates');
  const toggle = page.locator('#reviewEmailDigestToggle');
  const status = page.locator('#reviewDigestStatus');
  await expect(status).toHaveText('Unavailable');
  await expect(toggle).toBeDisabled();
  unavailable = false;
  await page.reload();
  await expect(status).toHaveText('Off');
  await expect(toggle).toBeEnabled();
  await toggle.evaluate(element => element.click());
  await expect(status).toHaveText('Last confirmed: Off');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeDisabled();
  await page.reload();
  await expect(status).toHaveText('Off');
  await expect(toggle).toBeEnabled();
  await toggle.evaluate(element => element.click());
  await expect(status).toHaveText('On');
  await expect(toggle).toBeChecked();
  expect(writes).toEqual([{ emailDigestEnabled: true }, { emailDigestEnabled: true }]);
});
