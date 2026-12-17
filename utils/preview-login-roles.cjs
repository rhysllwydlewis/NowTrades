'use strict';

const { demoAccountEmails } = require('./preview-demo-accounts.cjs');

function renderPreviewLoginRoles(html, roles) {
  if (!roles) return html;
  const choices = [
    ['customer', 'Customer', demoAccountEmails('customer')],
    ['supplier', 'Trade', demoAccountEmails('supplier')],
    ['admin', 'Admin', demoAccountEmails('admin')],
  ]
    .map(([role, title, addresses]) => {
      const email = roles[role];
      if (!addresses.includes(email)) {
        return `<li>${title}: not configured</li>`;
      }
      return `<li><button class="cta secondary" type="button" data-preview-login-email="${email}">${title}</button></li>`;
    })
    .join('');
  return html.replace(
    '<!-- PRIVATE_DEMO_LOGIN_ROLES -->',
    `<section class="auth-preview-roles" aria-labelledby="demo-login-title">
      <h2 id="demo-login-title">Preview accounts</h2>
      <p class="small">Choose a role, then enter its private preview password. These dashboards use fictional data.</p>
      <ul>${choices}</ul>
    </section>`
  );
}

module.exports = { renderPreviewLoginRoles };
