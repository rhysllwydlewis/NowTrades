'use strict';

const fs = require('node:fs');
const path = require('node:path');

const credentialForms = {
  'auth.html': [
    'login-form',
    'register-form',
    'login-twofactor-form',
    'login-enrolment-form',
    'exchange-reset-form',
  ],
  'forgot-password.html': ['forgot-form'],
  'reset-password.html': ['reset-form'],
  'settings.html': ['change-password-form'],
};
const otherPasswordForms = {
  'partner/index.html': ['partner-login-form', 'partner-signup-form'],
  'partner/dashboard.html': ['partner-password-form'],
  'admin-debug.html': ['sc-form-fixpw', 'sc-form-login'],
};

function credentialFormHtml(file, id) {
  const page = fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8');
  const form = page.match(new RegExp(`<form\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</form>`, 'i'));
  expect(form).not.toBeNull();
  return form[0];
}

describe('credential forms are safe even without their submit JavaScript', () => {
  for (const [file, forms] of Object.entries({ ...credentialForms, ...otherPasswordForms })) {
    test.each(forms)('%s uses an explicit same-origin POST without URL credentials', id => {
      const openingTag = credentialFormHtml(file, id).split('>')[0];
      expect(openingTag).toMatch(/\bmethod="post"/);
      expect(openingTag).toMatch(/\baction="\/(?!\/)[a-z0-9/-]+"/i);
    });
  }

  for (const [file, forms] of Object.entries(credentialForms)) {
    test.each(forms)('%s cannot be used before its submit controller is installed', id => {
      const form = credentialFormHtml(file, id);
      const openingTag = form.split('>')[0];
      expect(openingTag).toMatch(/\binert\b/);
      expect(openingTag).toContain('aria-busy="true"');
      expect(form).toMatch(
        /<button\b(?=[^>]*\btype="submit")(?=[^>]*\bdisabled\b)[^>]*\bdata-credential-pending\b/
      );
    });
  }
});
