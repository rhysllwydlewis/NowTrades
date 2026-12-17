'use strict';

const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');

const cookieName = 'eventflow_cookie_consent';

async function runScenario({ initialCookie, bannerButton, preferences, focusOutside }) {
  const { window } = new JSDOM(
    '<!doctype html><a id="skip-link" class="ef-skip-link" href="#main">Skip to content</a>' +
      '<main id="main"><button id="page-action">Page action</button></main>',
    { runScripts: 'outside-only', url: 'https://nowtrades.test/', pretendToBeVisual: true }
  );
  try {
    const { document } = window;
    if (document.readyState === 'loading') {
      await new Promise(resolve =>
        document.addEventListener('DOMContentLoaded', resolve, { once: true })
      );
    }
    if (initialCookie) {
      document.cookie = `${cookieName}=${initialCookie}; Path=/; Secure; SameSite=Lax`;
    }
    const dispatched = [];
    window.addEventListener('cookieConsentChanged', event => dispatched.push(event.detail));
    window.eval(readFileSync('public/assets/js/cookie-consent.js', 'utf8'));

    if (bannerButton) {
      const button = document.getElementById(bannerButton);
      (focusOutside ? document.getElementById('page-action') : button).focus();
      button.click();
    }
    if (preferences) {
      window.CookieConsent.openPreferences();
      for (const [toggleId, checked] of Object.entries(preferences)) {
        document.getElementById(toggleId).checked = checked;
      }
      document.getElementById('cookie-prefs-save').click();
    }

    const entry = document.cookie.split('; ').find(cookie => cookie.startsWith(`${cookieName}=`));
    return {
      consent: window.CookieConsent.getConsent(),
      hasConsent: window.CookieConsent.hasConsent(),
      cookie: entry ? JSON.parse(decodeURIComponent(entry.slice(cookieName.length + 1))) : null,
      focus: document.activeElement.id,
      dispatched,
    };
  } finally {
    window.close();
  }
}

runScenario(JSON.parse(process.argv[2]))
  .then(result => process.stdout.write(JSON.stringify(result)))
  .catch(error => {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
  });
