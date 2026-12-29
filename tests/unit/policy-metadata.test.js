'use strict';

const fs = require('fs');
const path = require('path');

const {
  POLICY_METADATA,
  formatPolicyDate,
  getPolicyPlaceholders,
} = require('../../config/policyMetadata');
const { getPlaceholders } = require('../../config/content-config');

const ROOT = path.resolve(__dirname, '../..');
const POLICY_PAGES = [
  'public/legal.html',
  'public/terms.html',
  'public/privacy.html',
  'public/data-rights.html',
  'public/community-guidelines.html',
  'public/community-help.html',
];

function render(content) {
  return Object.entries(getPlaceholders()).reduce(
    (html, [key, value]) => html.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), value),
    content
  );
}

describe('reviewed policy metadata', () => {
  it('uses complete ISO dates and real source files for every policy', () => {
    Object.values(POLICY_METADATA).forEach(policy => {
      expect(policy.version).toMatch(/^\d+\.\d+$/);
      expect(policy.lastMaterialUpdate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(policy.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(policy.lastReviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(policy.lastReviewed >= policy.lastMaterialUpdate).toBe(true);
      expect(fs.existsSync(path.join(ROOT, policy.sourcePath))).toBe(true);
      expect(() => formatPolicyDate(policy.lastMaterialUpdate)).not.toThrow();
    });
  });

  it('provides separate updated, effective, reviewed and version placeholders', () => {
    const placeholders = getPolicyPlaceholders();

    // Every policy gets its own four placeholders, derived from its own metadata
    // rather than from one shared date.
    Object.entries(POLICY_METADATA).forEach(([key, policy]) => {
      const prefix = `POLICY_${key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}`;
      expect(placeholders[`${prefix}_LAST_UPDATED`]).toBe(
        formatPolicyDate(policy.lastMaterialUpdate)
      );
      expect(placeholders[`${prefix}_EFFECTIVE_DATE`]).toBe(formatPolicyDate(policy.effectiveFrom));
      expect(placeholders[`${prefix}_LAST_REVIEWED`]).toBe(formatPolicyDate(policy.lastReviewed));
      expect(placeholders[`${prefix}_VERSION`]).toBe(policy.version);
    });

    // A policy whose wording did not change keeps its own material-update date
    // even though it was re-reviewed, so a review cannot silently restate a
    // document as newer than it is.
    expect(placeholders.POLICY_ACCEPTABLE_USE_LAST_UPDATED).toBe('11 June 2026');
    expect(placeholders.POLICY_MARKETPLACE_TERMS_LAST_UPDATED).toBe('11 June 2026');
    expect(placeholders.POLICY_COMMUNITY_HELP_LAST_UPDATED).toBe('3 August 2026');
  });

  it('renders every public policy page without unresolved placeholders', () => {
    POLICY_PAGES.forEach(file => {
      const rendered = render(fs.readFileSync(path.join(ROOT, file), 'utf8'));
      expect(rendered).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
    });
  });

  it('does not use one shared legal date on distinct public policies', () => {
    POLICY_PAGES.forEach(file => {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toContain('{{LEGAL_LAST_UPDATED}}');
      expect(source).not.toContain('{{LEGAL_EFFECTIVE_DATE}}');
    });
  });

  it('keeps every Legal Hub navigation fragment connected to a section', () => {
    const source = fs.readFileSync(path.join(ROOT, 'public/legal.html'), 'utf8');
    // Scope this section-link contract to the contents navigation. The shared
    // footer uses HTML's special #top fragment, which does not need an element ID.
    const navStart = source.indexOf('<nav class="legal-toc"');
    expect(navStart).toBeGreaterThanOrEqual(0);
    const nav = source.slice(navStart, source.indexOf('</nav>', navStart));
    const fragments = [...nav.matchAll(/<a href="#([a-z0-9-]+)"/g)].map(match => match[1]);
    expect(fragments.length).toBeGreaterThan(10);
    expect(source).toContain('href="#top" class="nt-site-footer-top"');
    fragments.forEach(fragment => {
      expect(source).toContain(`id="${fragment}"`);
    });
    expect(source).not.toContain('href="#changelog"');
  });

  it('keeps the processor and storage inventory aligned with the implementation', () => {
    const privacy = fs.readFileSync(path.join(ROOT, 'public/privacy.html'), 'utf8');

    expect(privacy).toContain('<strong>Postmark:</strong>');
    expect(privacy).toContain('<strong>PostgreSQL database hosting:</strong>');
    expect(privacy).not.toContain('MongoDB');
    expect(privacy).toContain('production application requires a configured PostgreSQL database');
    expect(privacy).toContain('Where configured, transactional email delivery');
    expect(privacy).toContain('Where enabled, processes supplier subscription checkout');
    expect(privacy).toContain('/contact?subject=Privacy%20enquiry#contact-form');
    expect(privacy).not.toContain('Data Protection Officer:');
    expect(privacy).toContain('Legacy Planning Records:');
    expect(privacy).not.toMatch(
      /customers planning events|event-related services|Packages offered/
    );
    // The implementation remains PostgreSQL-only despite historical Mongo-style API names.
    const db = fs.readFileSync(path.join(ROOT, 'db.js'), 'utf8');
    expect(db).toContain("engine: 'postgresql'");
    expect(db).toContain('only the PostgreSQL compatibility interface is available');
    expect(privacy).toContain('<strong>Google Identity Services:</strong>');
    expect(privacy).toContain('<strong>Sign in with Apple:</strong>');
    expect(privacy).toContain('<strong>Facebook Login:</strong>');
    expect(privacy).not.toMatch(/AWS S3|AWS SES|SendGrid|Custom SMTP Servers/);
    expect(privacy).not.toContain('TLS 1.3');
  });
});

describe('runtime NowTrades branding and contact metadata', () => {
  const emailKeys = [
    'SUPPORT_EMAIL',
    'ADMIN_EMAIL',
    'ABUSE_EMAIL',
    'SALES_EMAIL',
    'PRIVACY_EMAIL',
    'SECURITY_EMAIL',
  ];

  function withContactEnv(overrides, check) {
    const envKeys = [...emailKeys, ...emailKeys.map(key => `PUBLIC_${key}`)];
    const original = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    try {
      for (const key of envKeys) {
        delete process.env[key];
      }
      Object.assign(process.env, overrides);
      jest.isolateModules(() => {
        const { getPlaceholders: placeholders } = require('../../config/content-config');
        check(placeholders());
      });
    } finally {
      for (const key of envKeys) {
        if (original[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = original[key];
        }
      }
    }
  }

  it('updates public branding and canonical URLs without altering legal identity or VAT', () => {
    const values = getPlaceholders();
    expect(values.COMPANY_NAME).toBe('NowTrades');
    expect(values.TRADING_NAME).toBe('NowTrades');
    expect(values.DOMAIN).toBe('nowtrades.com');
    expect(values.WEBSITE_URL).toBe('https://nowtrades.com');
    expect(values.LEGAL_HUB_URL).toBe('https://nowtrades.com/legal');
    expect(values.TERMS_URL).toBe('https://nowtrades.com/terms');
    expect(values.PRIVACY_URL).toBe('https://nowtrades.com/privacy');
    expect(values.COMPANY_NAME_LEGAL).toBe('VEXI (sole trader)');
    expect(values.COMPANY_LEGAL_NAME).toBe('VEXI (sole trader)');
    expect(values.VAT_NUMBER).toBe('[Not currently VAT registered]');
  });

  it('does not invent or reroute unconfigured role-specific mailboxes', () => {
    withContactEnv({}, values => {
      expect(values.SUPPORT_EMAIL).toBe('support@nowtrades.com');
      for (const key of emailKeys.slice(1)) {
        expect(values[key]).toBe('');
      }
    });
    withContactEnv(
      {
        PUBLIC_SUPPORT_EMAIL: 'support@example.test',
        PUBLIC_PRIVACY_EMAIL: 'privacy@example.test',
        ADMIN_EMAIL: 'private-admin@example.test',
        SUPPORT_EMAIL: 'private-support@example.test',
        PRIVACY_EMAIL: 'private-privacy@example.test',
      },
      values => {
        expect(values.SUPPORT_EMAIL).toBe('support@example.test');
        expect(values.PRIVACY_EMAIL).toBe('privacy@example.test');
        expect(values.ABUSE_EMAIL).toBe('');
        expect(values.SECURITY_EMAIL).toBe('');
        expect(values.ADMIN_EMAIL).toBe('');
        expect(values.SALES_EMAIL).toBe('');
      }
    );
    // The old marketplace article is archived, not an active mailto link.
    expect(
      fs.readFileSync(path.join(ROOT, 'middleware/nowtradesArchivedArticles.js'), 'utf8')
    ).toMatch(/["']marketplace-guide["']/);
    expect(fs.readFileSync(path.join(ROOT, 'public/.well-known/security.txt'), 'utf8')).toContain(
      '/contact?subject=Security%20Issue#contact-form'
    );
  });
});
