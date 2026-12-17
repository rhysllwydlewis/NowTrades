'use strict';

const { renderPreviewLoginRoles } = require('../../utils/preview-login-roles.cjs');

const source = '<main><!-- PRIVATE_DEMO_LOGIN_ROLES --><form id="login-form"></form></main>';

describe('private preview login role labels', () => {
  test('ordinary rendering contains no role UI or fixture emails', () => {
    expect(renderPreviewLoginRoles(source)).toBe(source);
  });

  test('renders only approved synthetic emails; omits all private secrets', () => {
    const html = renderPreviewLoginRoles(source, {
      customer: 'customer@nowtrades.local',
      supplier: 'supplier@eventflow.local',
      admin: 'admin@nowtrades.local',
      password: 'not-in-the-markup',
    });
    expect(html.match(/data-preview-login-email=/g)).toHaveLength(3);
    expect(html).toContain('supplier@eventflow.local');
    expect(html).toContain('private preview password');
    expect(html).not.toContain('not-in-the-markup');
    expect(html).not.toContain('type="submit"');
  });

  test('does not trust a missing, unexpected or cross-role email', () => {
    const html = renderPreviewLoginRoles(source, {
      customer: 'customer@example.test',
      admin: 'supplier@nowtrades.local',
    });
    expect(html).not.toContain('data-preview-login-email');
    expect(html).toContain('Customer: not configured');
    expect(html).toContain('Trade: not configured');
    expect(html).toContain('Admin: not configured');
  });
});
