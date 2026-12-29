import { test, expect } from '@playwright/test';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const owner = {
  id: 'account-project-owner',
  role: 'customer',
  name: 'Alex Morgan',
  verified: true,
  emailVerified: true,
};
const planA = { id: 'project-kitchen', name: 'Kitchen renovation' };
const planB = { id: 'project-loft', name: 'Loft insulation' };
const fresh = planId => ({ planId, version: '', contacts: [], tasks: [] });
const localKey = 'nowtrades_plan_v2:' + owner.id;
const contact = (name, role = 'Builder') => ({ id: randomUUID(), name, role, notes: '' });
const task = (label, dueDate = null, done = false) => ({ id: randomUUID(), label, dueDate, done });

async function setup(page, baseURL, options = {}) {
  const origin = new URL(baseURL).origin;
  const stores = new Map([
    [planA.id, options.initialA || fresh(planA.id)],
    [planB.id, fresh(planB.id)],
  ]);
  const state = {
    stores,
    writes: 0,
    loseNextWrite: false,
    sessionChanged: false,
    authFailure: false,
    authFallback: false,
    user: owner,
  };
  await page.context().addCookies([
    { name: 'eventflow_cookie_consent', value: 'rejected', url: origin },
    { name: 'test_auth', value: 'owner', url: origin },
  ]);
  if (options.localRaw) {
    await page.addInitScript(
      ({ key, raw }) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
      },
      { key: localKey, raw: options.localRaw }
    );
  }
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
  await page.route(
    url => url.pathname === '/plan',
    route => route.fulfill({ path: path.resolve('public/plan.html') })
  );
  await page.route('**/api/**', route => {
    const req = route.request(),
      endpoint = new URL(req.url()).pathname;
    if (endpoint.endsWith('/auth/me')) {
      if (state.authFailure) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      return route.fulfill({
        headers: state.authFallback ? { 'X-EF-Dashboard-Fallback': 'timeout' } : {},
        json: { user: state.user },
      });
    }
    if (endpoint.includes('/csrf-token'))
      return route.fulfill({ json: { csrfToken: 'synthetic-token' } });
    if (endpoint.endsWith('/shortlist'))
      return route.fulfill({ json: { success: true, data: { items: [] } } });
    if (endpoint.endsWith('/me/plans')) {
      expect(req.headers()['x-project-account']).toBe(owner.id);
      return route.fulfill({ json: { ok: true, plans: [planA, planB], limit: 3 } });
    }
    if (endpoint.endsWith('/workspace')) {
      expect(req.headers()['x-project-account']).toBe(owner.id);
      const id = endpoint.split('/').at(-2);
      const current = stores.get(id);
      if (!current) return route.fulfill({ status: 404, json: { error: 'Not found' } });
      if (state.sessionChanged)
        return route.fulfill({
          status: 409,
          json: { code: 'SESSION_CHANGED', error: 'Current account changed' },
        });
      if (req.method() === 'GET') return route.fulfill({ json: { ok: true, workspace: current } });
      state.writes++;
      expect(req.method()).toBe('PUT');
      expect(req.headers()['x-csrf-token']).toBeTruthy();
      const desired = req.postDataJSON();
      const same =
        JSON.stringify(current.contacts) === JSON.stringify(desired.contacts) &&
        JSON.stringify(current.tasks) === JSON.stringify(desired.tasks);
      if (same)
        return route.fulfill({
          json: { ok: true, workspace: current, replayed: desired.baseVersion !== current.version },
        });
      if (desired.baseVersion !== current.version)
        return route.fulfill({
          status: 409,
          json: { code: 'WORKSPACE_CHANGED', error: 'Changed elsewhere' },
        });
      const workspace = {
        planId: id,
        version: randomUUID(),
        contacts: desired.contacts,
        tasks: desired.tasks,
      };
      stores.set(id, workspace);
      if (state.loseNextWrite) {
        state.loseNextWrite = false;
        return route.abort();
      }
      return route.fulfill({ json: { ok: true, workspace, replayed: false } });
    }
    return route.fulfill({ json: { items: [], data: [], notifications: [], unreadCount: 0 } });
  });
  return state;
}

async function choose(page, id = planA.id) {
  await page.locator('#account-project-select').selectOption(id);
  await expect(page.locator('#account-workspace-editor')).toBeVisible();
}

async function addContact(page, name, role = 'Builder', notes = '') {
  await page.locator('#account-contact-name').fill(name);
  await page.locator('#account-contact-role').fill(role);
  await page.locator('#account-contact-notes').fill(notes);
  await page.locator('#account-contact-form [type=submit]').click();
  await expect(page.locator('#account-contact-list')).toContainText(name);
}

async function addTask(page, label, due = '2027-06-21') {
  await page.locator('#account-task-label').fill(label);
  await page.locator('#account-task-due').fill(due);
  await page.locator('#account-task-form [type=submit]').click();
  await expect(page.locator('#account-task-list')).toContainText(label);
}

test('select a real account project, edit contacts and checklist, save/reload, keep other project independent and fit every viewport', async ({
  page,
  baseURL,
}, testInfo) => {
  const state = await setup(page, baseURL);
  await page.goto('/plan');
  await expect(page.locator('#account-project-select')).toBeEnabled();
  await expect(page.locator('#account-workspace-editor')).toBeHidden();
  await choose(page);
  await expect(page.locator('#account-project-pdf')).toHaveAttribute(
    'href',
    '/api/me/plans/project-kitchen/export'
  );
  await page.locator('#account-contact-name').fill('Pending entry');
  await expect(page.locator('#account-project-select')).toBeDisabled();
  await expect(page.locator('#account-workspace-save')).toBeDisabled();
  await page.locator('#account-contact-form [data-account-cancel]').click();
  await expect(page.locator('#account-contact-name')).toHaveValue('');
  await addContact(page, 'Morgan Jones', 'Electrician', 'Access the rear extension.');
  await addTask(page, 'Confirm measurements');
  await page.getByRole('checkbox', { name: 'Complete Confirm measurements' }).check();
  await expect(page.locator('#account-task-count')).toHaveText('1 of 1 tasks complete');
  expect(state.writes).toBe(0);
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toHaveText(
    'All account changes are saved.'
  );
  expect(state.writes).toBe(1);
  await expect(page.locator('#account-project-select')).toBeEnabled();
  await choose(page, planB.id);
  await expect(page.locator('#account-contact-list')).toContainText('No project contacts');
  await expect(page.locator('#account-task-list')).toContainText('No checklist tasks');
  await addContact(page, 'Other project contact');
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toHaveText(
    'All account changes are saved.'
  );
  await choose(page, planA.id);
  await expect(page.locator('#account-contact-list')).not.toContainText('Other project contact');
  await expect(page.getByRole('checkbox', { name: 'Complete Confirm measurements' })).toBeChecked();
  await page.getByRole('button', { name: 'Edit Morgan Jones' }).click();
  await page.locator('#account-contact-role').fill('Electrical engineer');
  await page.locator('#account-contact-form [type=submit]').click();
  await expect(page.locator('#account-contact-list')).toContainText('Electrical engineer');
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toHaveText(
    'All account changes are saved.'
  );
  await page.reload();
  await expect(page.locator('#account-project-select')).toHaveValue(planA.id);
  await expect(page.locator('#account-contact-list')).toContainText('Morgan Jones');
  await expect(page.locator('#account-contact-list')).toContainText('Electrical engineer');
  await expect(page.getByRole('checkbox', { name: 'Complete Confirm measurements' })).toBeChecked();
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Overflow at ${width}`
    ).toBe(true);
    const clipped = await page.locator('.pw-account-row button').evaluateAll(
      buttons =>
        buttons.filter(button => {
          const r = button.getBoundingClientRect();
          return r.width && (r.left < 0 || r.right > innerWidth);
        }).length
    );
    expect(clipped).toBe(0);
    if ([390, 1440].includes(width))
      await testInfo.attach(`account-workspace-${width}`, {
        body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
        contentType: 'image/png',
      });
  }
  await page.getByRole('button', { name: 'Remove Morgan Jones' }).click();
  await page.getByRole('button', { name: 'Remove Confirm measurements' }).click();
  await expect(page.locator('#account-contact-list')).toContainText('No project contacts');
  await expect(page.locator('#account-task-list')).toContainText('No checklist tasks');
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toHaveText(
    'All account changes are saved.'
  );
  await page.reload();
  await expect(page.locator('#account-contact-list')).toContainText('No project contacts');
  await expect(page.locator('#account-task-list')).toContainText('No checklist tasks');
  expect(state.stores.get(planA.id).contacts).toEqual([]);
  expect(state.stores.get(planA.id).tasks).toEqual([]);
  expect(state.stores.get(planB.id).contacts[0].name).toBe('Other project contact');
});

test('explicit import preview skips duplicate or ambiguous local rows, retains local data, safely retries and resolves stale draft', async ({
  page,
  baseURL,
}) => {
  const duplicate = contact('Existing contact', 'Builder');
  const existingTask = task('Existing task');
  const raw = JSON.stringify({
    version: 2,
    guests: [
      { id: 'local1', name: 'New local contact', role: 'Plumber', notes: 'Existing local note' },
      { id: 'local2', name: 'Existing contact', role: 'Builder', notes: 'Different old note' },
    ],
    tasks: [
      { id: 'localtask1', label: 'New local task', due: '2027-07-02', done: true },
      { id: 'localtask2', label: 'Needs clear date', due: 'next Monday', done: false },
      { id: 'localtask3', label: 'Existing task', due: '', done: true },
    ],
    timeline: [],
    budgetItems: [],
    notes: 'Local only',
  });
  const initialA = {
    planId: planA.id,
    version: randomUUID(),
    contacts: [duplicate],
    tasks: [existingTask],
  };
  const state = await setup(page, baseURL, { initialA, localRaw: raw });
  await page.goto('/plan?plan=' + planA.id);
  await expect(page.locator('#account-contact-list')).toContainText('Existing contact');
  await expect(page.locator('#account-contact-list')).not.toContainText('New local contact');
  expect(state.writes).toBe(0);
  await page.locator('#account-import-open').click();
  const preview = page.locator('#account-import-preview');
  await expect(preview).toContainText('Contacts: 1 ready to copy');
  await expect(preview).toContainText('Tasks: 1 ready to copy');
  await expect(preview).toContainText('Needs clear date: invalid or unsupported fields');
  expect(state.writes).toBe(0);
  await page.locator('#account-import-copy').click();
  await expect(page.locator('#account-contact-list')).toContainText('New local contact');
  await expect(page.getByRole('checkbox', { name: 'Complete New local task' })).toBeChecked();
  expect(state.writes).toBe(0);
  expect(await page.evaluate(key => localStorage.getItem(key), localKey)).toBe(raw);
  state.loseNextWrite = true;
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toContainText('Save not confirmed');
  expect(state.stores.get(planA.id).contacts).toHaveLength(2);
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toHaveText(
    'All account changes are saved.'
  );
  expect(state.writes).toBe(2);
  expect(state.stores.get(planA.id).contacts).toHaveLength(2);
  await addContact(page, 'Unsaved stale draft');
  const current = state.stores.get(planA.id);
  state.stores.set(planA.id, {
    ...current,
    version: randomUUID(),
    contacts: [...current.contacts, contact('Changed elsewhere')],
  });
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toContainText('changed elsewhere');
  await expect(page.locator('#account-contact-list')).toContainText('Unsaved stale draft');
  await expect(page.locator('#account-workspace-save')).toBeDisabled();
  const download = page.waitForEvent('download');
  await page.locator('#account-workspace-export').click();
  const draft = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(draft.contacts.some(row => row.name === 'Unsaved stale draft')).toBe(true);
  await page.locator('#account-workspace-reload').click();
  await page
    .getByRole('dialog', { name: 'Confirm discard' })
    .getByRole('button', { name: 'Discard draft' })
    .click();
  await expect(page.locator('#account-contact-list')).toContainText('Changed elsewhere');
  await expect(page.locator('#account-contact-list')).not.toContainText('Unsaved stale draft');
  expect(await page.evaluate(key => localStorage.getItem(key), localKey)).toBe(raw);
});

test('account change invalidates project and device panels before stale draft can be written', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL, {
    initialA: {
      planId: planA.id,
      version: randomUUID(),
      contacts: [contact('Private original')],
      tasks: [],
    },
  });
  await page.goto('/plan?plan=' + planA.id);
  await expect(page.locator('#account-contact-list')).toContainText('Private original');
  await addContact(page, 'Stale draft');
  state.sessionChanged = true;
  await page.locator('#account-workspace-save').click();
  await expect(page.locator('#account-workspace-status')).toContainText('account changed');
  await expect(page.locator('#account-workspace-editor')).toBeHidden();
  await expect(page.locator('#device-worksheet-panel')).toBeHidden();
  expect(state.writes).toBe(0);
});

test('a returned private tab requires current account confirmation and clears both panels on cross-tab logout', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL, {
    initialA: {
      ...fresh(planA.id),
      version: randomUUID(),
      contacts: [contact('Original private contact')],
    },
  });
  await page.goto('/plan?plan=' + planA.id);
  await expect(page.locator('#account-contact-list')).toContainText('Original private contact');
  await addContact(page, 'Still unsaved');
  state.authFailure = true;
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  );
  await expect(page.locator('#account-auth-retry')).toBeVisible();
  await expect(page.locator('#account-project-select')).toBeHidden();
  await expect(page.locator('#account-workspace-editor')).toBeHidden();
  await expect(page.locator('#device-worksheet-panel')).toBeHidden();
  expect(state.writes).toBe(0);
  state.authFailure = false;
  await page.locator('#account-auth-retry').click();
  await expect(page.locator('#account-project-select')).toBeVisible();
  await expect(page.locator('#account-contact-list')).toContainText('Still unsaved');
  await expect(page.locator('#device-worksheet-panel')).toBeVisible();
  await page.locator('#account-workspace-discard').click();
  await expect(page.getByRole('dialog', { name: 'Confirm discard' })).toBeVisible();
  const tab = await page.context().newPage();
  // The second tab only sends the real browser storage event. It does
  // not need another full project dashboard or access to the fixture API.
  await tab.route('**/workspace-peer', route =>
    route.fulfill({ contentType: 'text/html', body: 'Other tab' })
  );
  await tab.goto(new URL('/workspace-peer', baseURL).href);
  state.authFallback = true;
  await tab.evaluate(() => localStorage.setItem('eventflow_logout', 'logout-not-confirmed'));
  await expect(page.locator('#account-auth-retry')).toBeVisible();
  await expect(page.locator('#device-worksheet-panel')).toBeHidden();
  state.authFallback = false;
  await tab.evaluate(() => localStorage.setItem('ef_auth_hint', 'customer-checked-again'));
  await expect(page.locator('#account-workspace-editor')).toBeVisible();
  await expect(page.locator('#account-contact-list')).toContainText('Still unsaved');
  state.user = { id: 'different-customer', role: 'customer' };
  await tab.evaluate(() =>
    localStorage.setItem('eventflow_device_data_owner', 'different-customer')
  );
  await expect(page.getByRole('dialog', { name: 'Confirm discard' })).toBeHidden();
  await expect(page.locator('#account-workspace-status')).toContainText('account changed');
  await expect(page.locator('#account-workspace-editor')).toBeHidden();
  await expect(page.locator('#device-worksheet-panel')).toBeHidden();
  await expect(page.locator('#account-contact-list')).toBeEmpty();
  expect(state.writes).toBe(0);
  await tab.close();
});

test('an initial cached auth fallback cannot open the account or device worksheet', async ({
  page,
  baseURL,
}) => {
  const state = await setup(page, baseURL);
  state.authFallback = true;
  await page.goto('/plan?plan=' + planA.id);
  await expect(page.locator('#worksheet-access-message')).toContainText('Could not verify');
  await expect(page.locator('#account-workspace')).toBeHidden();
  await expect(page.locator('#worksheet-content')).toBeHidden();
  state.authFallback = false;
  await page
    .locator('#worksheet-access-message')
    .getByRole('button', { name: 'Try again' })
    .click();
  await expect(page.locator('#account-workspace-editor')).toBeVisible();
});
