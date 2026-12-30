import { test, expect } from '@playwright/test';

test('member submission, explicit restriction review and outcome in the two appeals screens', async ({
  page,
  context,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin;
  const notice = {
    id: 'notice-fixture',
    title: 'Posting restricted',
    reason: 'Job enquiries only.',
    date: '2026-12-01',
  };
  const memberReason = 'This was a question about the posted job.';
  const decisionReason = 'We reviewed the job question and lifted this restriction.';
  const appeal = {
    id: 'case-fixture',
    notice,
    message: memberReason,
    createdAt: '2026-12-02',
    status: 'open',
  };
  let submitted = null;
  let reviewed = null;
  let staff = false;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const reply = json => route.fulfill({ json });
    if (url.pathname.endsWith('/auth/me'))
      return reply({
        user: { id: staff ? 'reviewer' : 'member', role: staff ? 'admin' : 'customer' },
      });
    if (url.pathname.endsWith('/csrf-token')) return reply({ csrfToken: 'fixture-csrf' });
    if (url.pathname === '/api/v1/community/me')
      return reply({ authenticated: true, emailVerified: true });
    if (url.pathname === '/api/v1/community/me/appeals') {
      if (req.method() === 'POST') {
        submitted = req.postDataJSON();
        return reply({ appealId: appeal.id, status: 'open' });
      }
      return reply({ notices: submitted ? [] : [notice], appeals: submitted ? [appeal] : [] });
    }
    if (url.pathname === '/api/v1/admin/community/appeals')
      return reply({ appeals: [appeal], pagination: { page: 1, total: 1 } });
    if (url.pathname.endsWith('/appeals/case-fixture')) {
      if (req.method() === 'PATCH') {
        reviewed = req.postDataJSON();
        Object.assign(appeal, { status: reviewed.status, decisionReason: reviewed.decisionReason });
        return reply({ appeal });
      }
      return reply({
        appeal,
        independent: true,
        context: {
          kind: 'restriction',
          action: 'read_only',
          id: 'restriction-fixture',
          state: 'Active',
          originalReviewer: 'original-moderator',
          reversed: false,
        },
      });
    }
    return reply({ ok: true, notices: [], notifications: [], items: [], counts: {} });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/community/help#appeals');
  await page.getByLabel('Decision to appeal').selectOption(notice.id);
  await expect(page.locator('[data-notice-reason]')).toHaveText(notice.reason);
  await page.getByLabel('Why should this decision change?').fill(memberReason);
  await page.getByRole('button', { name: 'Submit appeal' }).click();
  await expect(page.getByText('Awaiting review', { exact: true })).toBeVisible();
  expect(submitted).toEqual({ noticeId: notice.id, message: memberReason });
  staff = true;
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/admin-community.html#appeals');
  await page.getByRole('button', { name: 'Open case' }).click();
  await expect(page.locator('[data-review-form] [data-lift-control]')).toBeHidden();
  await page.getByLabel('Outcome', { exact: true }).selectOption('overturned');
  const lift = page.getByRole('checkbox', { name: /lift this restriction/i });
  await expect(lift).not.toBeChecked();
  await page.getByLabel(/reason shown to the member/i).fill(decisionReason);
  await page.getByRole('button', { name: 'Record decision' }).click();
  expect(reviewed).toBeNull();
  await lift.check();
  await page.getByRole('button', { name: 'Record decision' }).click();
  await expect(page.getByText(/overturned ·/)).toBeVisible();
  expect(reviewed).toEqual({ status: 'overturned', decisionReason, liftRestriction: true });
  staff = false;
  await page.goto('/community/help#appeals');
  await expect(page.getByText('Decision reversed', { exact: true })).toBeVisible();
  await expect(page.getByText(decisionReason, { exact: false })).toBeVisible();
});
