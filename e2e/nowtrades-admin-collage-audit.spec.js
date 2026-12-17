import { expect, test } from '@playwright/test';
import {
  cleanupBackendFixtures, createRunId, loginAs, putWithCsrf, seedBackendFixtures,
} from './helpers/backend-fixtures.js';

test('a valid collage update is persisted and adds one requested-field audit record @backend', async ({
  page, request,
}) => {
  test.skip(process.env.NOWTRADES_COLLAGE_AUDIT_FIXTURE !== 'true',
    'Requires its own disposable database: this changes global fixture settings');
  const runId = createRunId('admin-collage-audit');
  const widgetPath = '/api/admin/homepage/collage-widget';
  const input = { enabled: false, source: 'pexels', mediaTypes: { photos: true, videos: false }, intervalSeconds: 12 };
  try {
    const { users } = await seedBackendFixtures(request, runId);
    await loginAs(page, users.admin);
    const auditQuery = new URLSearchParams({
      action: 'COLLAGE_WIDGET_UPDATED',
      adminId: users.admin.id,
      targetId: 'collage-widget',
    });
    const readAudit = async () => {
      const response = await page.request.get(`/api/admin/audit-logs?${auditQuery}`);
      expect(response.ok()).toBe(true);
      return (await response.json()).logs;
    };
    expect(await readAudit()).toEqual([]);

    const saved = await putWithCsrf(page, widgetPath, input);
    expect(saved.status(), await saved.text()).toBe(200);
    expect(await saved.json()).toMatchObject({ success: true, collageWidget: input });
    const persisted = await page.request.get(widgetPath);
    expect(persisted.ok()).toBe(true);
    expect(await persisted.json()).toMatchObject({ ...input, updatedBy: users.admin.email });
    await expect.poll(readAudit).toHaveLength(1);
    const [entry] = await readAudit();
    expect(entry).toMatchObject({
      action: 'COLLAGE_WIDGET_UPDATED',
      adminId: users.admin.id,
      targetType: 'homepage',
      targetId: 'collage-widget',
    });
    expect(entry.details).toEqual({
      enabled: input.enabled, source: input.source, mediaTypes: input.mediaTypes,
    });
  } finally {
    await cleanupBackendFixtures(request, runId);
  }
});
