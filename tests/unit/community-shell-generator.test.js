/**
 * The community HTML shells are generated from one template
 * (`scripts/generate-community-pages.mjs`) and committed. Nothing enforced that
 * the two stayed in step, and they did not: the template kept emitting the
 * pre-redesign hero band for `/community` long after the committed shell had
 * been rebuilt around the `.efc-stage` composition. Running the generator would
 * have silently reverted the redesign, and the only signal would have been the
 * next person wondering where the homepage went.
 *
 * `--check` regenerates in memory and compares, so drift fails here instead.
 */

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const { createHash } = require('node:crypto');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const GENERATOR = path.join(ROOT, 'scripts/generate-community-pages.mjs');
const PUBLIC = path.join(ROOT, 'public');

/**
 * Every page this generator produces.
 * @returns {Array<{name: string, html: string}>} The committed pages.
 */
function generatedPages() {
  return fs
    .readdirSync(PUBLIC)
    .filter(name => /^(community|admin-community)/.test(name) && name.endsWith('.html'))
    .sort()
    .map(name => ({ name, html: fs.readFileSync(path.join(PUBLIC, name), 'utf8') }));
}

describe('the committed community shells match their template', () => {
  it('reports no drift', () => {
    let output = '';
    let failed = false;
    try {
      output = execFileSync('node', [GENERATOR, '--check'], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      failed = true;
      output = `${error.stdout || ''}${error.stderr || ''}`;
    }
    expect(failed ? output : '').toBe('');
    expect(output).toContain('match the template');
  });

  it('does not write anything in --check mode', () => {
    const target = path.join(ROOT, 'public/community.html');
    const before = fs.readFileSync(target, 'utf8');
    execFileSync('node', [GENERATOR, '--check'], { cwd: ROOT, stdio: 'ignore' });
    expect(fs.readFileSync(target, 'utf8')).toBe(before);
  });

  it('loads the exact tab-fit stylesheet only on the generated admin community shell', () => {
    const asset = '/assets/css/admin-tab-fit.css';
    const version = createHash('sha256')
      .update(fs.readFileSync(path.join(PUBLIC, asset)))
      .digest('hex')
      .slice(0, 12);
    for (const page of generatedPages()) {
      if (page.name === 'admin-community.html') {
        expect(page.html).toContain(`<link rel="stylesheet" href="${asset}?v=${version}" />`);
      } else {
        expect(page.html).not.toContain(asset);
      }
    }
  });

  it('keeps the redesigned hero in the template, not just in the committed file', () => {
    // The specific regression this suite exists for. If someone reverts the
    // template to the shared `hero()` band, the drift check above catches it —
    // but this says plainly which markup is load-bearing.
    const template = fs.readFileSync(GENERATOR, 'utf8');
    expect(template).toContain('efc-stage__card');
    expect(template).toContain('efc-catstrip');
  });
});

describe('the notification bell every community page renders actually opens something', () => {
  // Every public page here renders #ef-notification-btn in its header. Before
  // this, none of them loaded notifications.js or carried a
  // #notification-dropdown for it to open — the same dead-button bug the 34
  // guide articles had (see article-chrome.mjs) — so clicking it did nothing.
  //
  // admin-community.html is the exception: it renders the shared admin navbar
  // client-side (like the other 29 admin-*.html pages), which mounts its own
  // already-functional notification bell (#adminNotifBadge / #adminNotifPanel
  // in admin-navbar.js) rather than the public one, so it's checked separately
  // below for the markup that mounts *that* bell instead.
  const pages = generatedPages().filter(page => page.name !== 'admin-community.html');
  const adminPage = generatedPages().find(page => page.name === 'admin-community.html');

  it('has pages to check', () => {
    expect(pages.length).toBeGreaterThanOrEqual(11);
    expect(adminPage).toBeDefined();
  });

  test.each(pages.map(page => [page.name, page.html]))(
    '%s renders the bell, the dropdown it opens, and the script that runs it',
    (_name, html) => {
      expect(html).toContain('id="ef-notification-btn"');
      expect(html).toContain('id="notification-dropdown"');
      expect(html).toMatch(
        /<script src="\/assets\/js\/notifications\.js\?v=[\d.]+" defer><\/script>/
      );
    }
  );

  test.each(pages.map(page => [page.name, page.html]))(
    '%s renders exactly one notification dropdown',
    (_name, html) => {
      expect((html.match(/id="notification-dropdown"/g) || []).length).toBe(1);
    }
  );

  it('admin-community.html mounts the shared admin navbar and its own notification bell', () => {
    expect(adminPage.html).toContain('id="adminNavbarMount"');
    const asset = '/assets/js/admin-navbar.js';
    const version = createHash('sha256')
      .update(fs.readFileSync(path.join(PUBLIC, asset)))
      .digest('hex')
      .slice(0, 12);
    expect(adminPage.html).toContain(`<script src="${asset}?v=${version}" defer></script>`);
    // The public bell/dropdown must not also be present — that would be a
    // second, dead notification button alongside the real one.
    expect(adminPage.html).not.toContain('id="ef-notification-btn"');
    expect(adminPage.html).not.toContain('id="notification-dropdown"');
  });
});

describe('community moderation support routes', () => {
  it('links directly to the public reporting section and the appeal contact form', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'community-help.html'), 'utf8');
    const legal = fs.readFileSync(path.join(PUBLIC, 'legal.html'), 'utf8');
    const contact = fs.readFileSync(path.join(PUBLIC, 'contact.html'), 'utf8');
    expect(html).toContain('href="/legal#illegal-content">report illegal content');
    expect(legal).toContain('id="illegal-content"');
    expect(html).toContain('href="/contact?subject=Community%20moderation%20appeal#contact-form"');
    expect(contact).toMatch(/id=["']contact-form["']/);
    expect(html).not.toContain('tick the option to report the whole series');
    expect(html).toContain('id="efc-member" data-own-appeals');
    expect(html).toMatch(/community\/appeals\.js\?v=[a-f0-9]{12}/);
    expect(html).not.toContain('You can appeal from that notification');
    expect(html).not.toContain('reviews every appeal');
  });

  it('sets the context for Exchange preview enquiries without submitting them', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'exchange-info.html'), 'utf8');
    expect(html).toContain('href="/contact?subject=Exchange%20preview%20enquiry#contact-form"');
  });
});
