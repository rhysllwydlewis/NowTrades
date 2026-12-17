'use strict';

/**
 * Consent categories are a legal statement as much as a code one: the Cookie
 * Policy at /legal#cookies tells visitors that advertising is a separate choice
 * from analytics, that "Accept All" grants every optional category, and that
 * withdrawing advertising consent takes effect. These tests hold the runtime to
 * those promises.
 *
 * Run the production script and its actual controls in a standalone JSDOM
 * window so cookie, event and focus behavior use real DOM APIs.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '../..');
const CONSENT_SOURCE = fs.readFileSync(
  path.join(ROOT, 'public/assets/js/cookie-consent.js'),
  'utf8'
);

// JSDOM's newer transitive ES modules are loaded by native Node rather than
// Jest's CommonJS transform. The helper uses the real production script.
function runConsent(options = {}) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(ROOT, 'tests/helpers/cookie-consent-dom-scenario.js'), JSON.stringify(options)],
      { cwd: ROOT, encoding: 'utf8', timeout: 5000 }
    )
  );
}

describe('cookie consent categories', () => {
  it('exposes four categories, all optional ones denied before a decision', () => {
    const { consent, hasConsent } = runConsent();

    expect(consent).toEqual({
      essential: true,
      functional: false,
      analytics: false,
      marketing: false,
    });
    expect(hasConsent).toBe(false);
  });

  it('grants every optional category from the banner’s Accept All', () => {
    const { cookie } = runConsent({ bannerButton: 'cookie-consent-accept' });

    expect(cookie).toMatchObject({
      essential: true,
      functional: true,
      analytics: true,
      marketing: true,
    });
  });

  it('denies every optional category from the banner’s Reject', () => {
    const { cookie } = runConsent({ bannerButton: 'cookie-consent-reject' });

    expect(cookie).toMatchObject({
      functional: false,
      analytics: false,
      marketing: false,
    });
  });

  it('keeps advertising separate from analytics in the preferences dialog', () => {
    const { cookie } = runConsent({
      preferences: {
        'cookie-pref-functional': true,
        'cookie-pref-analytics': true,
        'cookie-pref-marketing': false,
      },
    });

    // Consenting to measurement must not switch advertising on.
    expect(cookie).toMatchObject({
      functional: true,
      analytics: true,
      marketing: false,
    });
  });

  it('records an advertising-only choice', () => {
    const { cookie } = runConsent({
      preferences: {
        'cookie-pref-functional': false,
        'cookie-pref-analytics': false,
        'cookie-pref-marketing': true,
      },
    });

    expect(cookie).toMatchObject({
      functional: false,
      analytics: false,
      marketing: true,
    });
  });

  it('treats a record written before advertising existed as no advertising consent', () => {
    const legacy = encodeURIComponent(
      JSON.stringify({ v: 1, essential: true, functional: true, analytics: true })
    );
    const { consent } = runConsent({ initialCookie: legacy });

    expect(consent).toEqual({
      essential: true,
      functional: true,
      analytics: true,
      marketing: false,
    });
  });

  it('migrates the legacy string values without granting advertising', () => {
    expect(runConsent({ initialCookie: 'accepted' }).consent).toEqual({
      essential: true,
      functional: true,
      analytics: false,
      marketing: false,
    });
    expect(runConsent({ initialCookie: 'rejected' }).consent).toEqual({
      essential: true,
      functional: false,
      analytics: false,
      marketing: false,
    });
  });

  it('publishes the marketing decision on the consent change event', () => {
    const { dispatched } = runConsent({ bannerButton: 'cookie-consent-accept' });

    expect(dispatched[0]).toMatchObject({ analytics: true, marketing: true });
  });

  it('returns focus to site navigation after a focused banner choice', () => {
    const { focus } = runConsent({ bannerButton: 'cookie-consent-reject' });

    expect(focus).toBe('skip-link');
  });

  it('does not steal focus if the visitor has already moved on', () => {
    const { focus, cookie } = runConsent({
      bannerButton: 'cookie-consent-reject',
      focusOutside: true,
    });

    expect(focus).toBe('page-action');
    expect(cookie).toMatchObject({ analytics: false, marketing: false });
  });

  it('does not describe analytics as unused', () => {
    // The dialog told visitors analytics was "currently unused" long after
    // PostHog and the Google Ads tag were live.
    expect(CONSENT_SOURCE).not.toMatch(/currently unused/i);
  });
});
