'use strict';

/**
 * Content regressions on the legal pages are silent: a policy that describes
 * behaviour the product no longer has still renders perfectly. These tests pin
 * the claims that were found to have drifted from the implementation, so a
 * future product change breaks a test rather than a promise to visitors.
 *
 * See docs/legal-review-2026-09.md for the review that produced them.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

const legal = read('public/legal.html');
const privacy = read('public/privacy.html');
const terms = read('public/terms.html');
const consentScript = read('public/assets/js/cookie-consent.js');
const adsScript = read('public/assets/js/google-ads-tag.js');
const legalStyles = read('public/assets/css/legal-pages.css');

describe('minimum service age', () => {
  it('states the same 18+ eligibility in the Legal Hub, Terms and Privacy Notice', () => {
    expect(legal).toContain('NowTrades is restricted to users aged 18 years or older.');
    expect(terms).toContain('NowTrades services are restricted to users aged 18 years or older.');
    expect(terms).toContain('<a href="/privacy">Privacy Notice</a>');

    const ageSection = privacy
      .split("Age Eligibility and Children's Privacy")[1]
      ?.split('13. Changes')[0];
    expect(ageSection).toContain('NowTrades is for people aged 18 or over');
    expect(ageSection).toContain('<a href="/terms">Terms of Service</a>');
    expect(ageSection).toContain('someone under 18');
    expect(ageSection).toContain('<a href="/contact#contact-form">the contact form</a>');
    expect(ageSection?.replace(/\s+/g, ' ')).toContain(
      'We will investigate promptly and take steps to delete the personal data as soon as possible if we have no valid basis to keep it.'
    );
    expect(ageSection).not.toMatch(/under (?:the age of )?16|parental consent/i);
  });
});

describe('legal trades terminology', () => {
  it('describes the age rule and directory listings in terms of trades', () => {
    const rationale = legal
      .split('Why Age Restrictions Apply')[1]
      ?.split('Registration Requirements')[0];
    expect(rationale).toContain('arrange work and buy or sell goods');
    expect(rationale).not.toMatch(/event planning|venues/i);
    expect(terms).toContain('suitability for a particular project');
  });
});

describe('advertising disclosure', () => {
  it('does not claim the site is free of advertising cookies', () => {
    // True until the Google Ads tag landed; false from that day on.
    expect(legal).not.toMatch(/do not use advertising cookies/i);
  });

  it('discloses the Google Ads tag wherever a visitor would look for it', () => {
    expect(legal).toMatch(/Google Ads conversion tag/);
    expect(privacy).toMatch(/<strong>Google Ads:<\/strong>/);
    // The international-transfer table has to list it too.
    expect(privacy).toMatch(/Google Ads \(Consented Advertising\)/);
  });

  it('describes advertising as a consent choice separate from analytics', () => {
    expect(legal).toMatch(/Advertising Cookies \(With Your Consent\)/);
    expect(legal).toMatch(/separate choice from analytics/i);
    expect(privacy).toMatch(/Analytics and advertising are separate choices/);
  });

  it('keeps the advertising tag gated on the marketing category in code', () => {
    // A page that promises a separate advertising choice is only accurate while
    // the tag reads `marketing` rather than `analytics`.
    expect(adsScript).toMatch(/getConsent\(\)\?\.marketing/);
    expect(adsScript).not.toMatch(/consent\?\.analytics/);
    expect(consentScript).toMatch(/cookie-pref-marketing/);
  });
});

describe('unclaimed supplier listings', () => {
  it('has a Legal Hub section reachable from the sidebar', () => {
    expect(legal).toContain('id="unclaimed-listings"');
    expect(legal).toContain('href="#unclaimed-listings"');
  });

  it('gives the Article 14 transparency information in the Privacy Notice', () => {
    expect(privacy).toContain('id="supplier-public-sources"');
    expect(privacy).toMatch(/Article 14 UK GDPR/);
    // Source, lawful basis and the objection route are the parts a business
    // needs; none of them can quietly disappear.
    expect(privacy).toMatch(/business's own public website/);
    expect(privacy).toMatch(/Article 6\(1\)\(f\) UK GDPR/);
    expect(privacy).toMatch(/object to the processing and ask us to remove it/);
  });

  it('states in the Terms that an unclaimed listing creates no contract or fee', () => {
    expect(terms).toMatch(/does not create a contract between NowTrades and the business/);
    expect(terms).toMatch(/gives rise to no fee or subscription/);
    expect(terms).toMatch(/Nothing in these Terms binds a business that has not registered/);
  });

  it('cross-links the hub, Terms and Privacy Notice to each other', () => {
    expect(legal).toContain('href="/privacy#supplier-public-sources"');
    expect(terms).toContain('href="/legal#unclaimed-listings"');
    expect(terms).toContain('href="/privacy#supplier-public-sources"');
  });
});

describe('dated external references', () => {
  it('does not send consumers to the closed EU ODR platform', () => {
    // The platform ceased operating on 20 July 2025.
    expect(legal).not.toMatch(/<a href="https:\/\/ec\.europa\.eu\/consumers\/odr"/);
    expect(legal).toMatch(/ceased operating on 20 July 2025/);
  });

  it('does not classify a UK sole trader under the EU Digital Services Act', () => {
    expect(legal).not.toMatch(/as defined by Digital Services Act/);
    expect(legal).toMatch(/Electronic Commerce \(EC Directive\) Regulations 2002/);
  });
});

describe('policy page rendering', () => {
  const PAGES = [
    'public/legal.html',
    'public/terms.html',
    'public/privacy.html',
    'public/data-rights.html',
  ];

  it('carries no mis-decoded characters', () => {
    // A UTF-8 sequence read back as Latin-1 leaves a stray U+00C2/U+00C3/U+00E2
    // lead byte in front of a continuation byte. The hub's Community section
    // had one where an arrow should have been.
    const mojibake = /[\u00c2\u00c3\u00e2][\u0080-\u00bf]/;
    PAGES.forEach(page => {
      expect(read(page)).not.toMatch(mojibake);
    });
  });

  it('loads the shared legal reading enhancements', () => {
    PAGES.forEach(page => {
      const source = read(page);
      expect(source).toContain('/assets/css/legal-pages.css');
      expect(source).toContain('/assets/js/legal-pages.js');
    });
  });

  it('never truncates legal text on small screens', () => {
    // mobile-optimizations.css clamps `.card p` to three lines below 768px, and
    // the policy documents are a single `.card` — so every clause was cut off
    // mid-sentence on a phone until this override. A legal document that will
    // not show its own words is worse than one that is out of date.
    expect(read('public/assets/css/mobile-optimizations.css')).toContain('-webkit-line-clamp: 3');
    expect(legalStyles).toMatch(/-webkit-line-clamp: none !important/);

    const unclampBlock = legalStyles.slice(
      legalStyles.indexOf('Legal text must never be truncated'),
      legalStyles.indexOf('Print', legalStyles.indexOf('Legal text must never be truncated'))
    );

    // legal-pages.js moves the card into `.legal-doc-layout`, so both shapes have
    // to be covered: the structural one for a reader with JavaScript disabled,
    // the wrapper one for everyone else.
    expect(unclampBlock).toMatch(/main \.container > \.card p,/);
    expect(unclampBlock).toMatch(/\.legal-doc-layout > \.card p,/);
    expect(unclampBlock).toMatch(/\.legal-section p \{/);

    // `display: block` on a list item drops its marker, and nothing clamps `li`
    // in the first place, so the reset must not reach them. Comments are stripped
    // first — the rationale above naturally mentions `li`.
    const selectorsOnly = unclampBlock.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(selectorsOnly).not.toMatch(/\bli\b/);
  });

  it('keeps the Legal Hub sidebar able to stick', () => {
    // `overflow-x: hidden` on the root turns it into a scroll container and
    // silently disables `position: sticky` for the sidebar; `clip` does not.
    expect(legalStyles).toMatch(/overflow-x: hidden;\n {2}overflow-x: clip;/);
  });
});

describe('legal brand and request channels', () => {
  it.each([
    ['legal', legal],
    ['privacy', privacy],
    ['terms', terms],
    ['data-rights', read('public/data-rights.html')],
    ['partner terms', read('public/partner/terms.html')],
  ])('keeps %s on the confirmed NowTrades and VEXI identity with a first-party form', (_, html) => {
    expect(html).toMatch(/NowTrades/);
    expect(html).toMatch(/VEXI/);
    expect(html).not.toMatch(/event-flow\.co\.uk|mailto:\{\{[A-Z_]+_EMAIL\}\}/i);
    expect(html).toMatch(/href="\/contact(?:\?subject=[^"#]+)?#contact-form"/);
  });

  it('exposes the existing self-service deletion path and keeps assisted requests', () => {
    const dataRights = read('public/data-rights.html');
    expect(dataRights).toContain('Delete your account in <a href="/settings">Settings</a>');
    expect(dataRights).toContain('/contact?subject=Account%20Deletion%20Request#contact-form');
    expect(dataRights).toContain('may be anonymised rather than erased');
    expect(dataRights).toContain('contact us if media remains after deletion');
    expect(dataRights).not.toContain('A complete export of your data in JSON or CSV format');
    expect(legal).toContain(
      'Delete your account in <a href="/settings" rel="nofollow">Settings</a>'
    );
  });

  it('distinguishes data and illegal-content requests without changing their policy rules', () => {
    const dataRights = read('public/data-rights.html');
    for (const subject of [
      'Data Access Request',
      'Account Deletion Request',
      'Data Portability Request',
    ]) {
      expect(dataRights).toContain(`/contact?subject=${encodeURIComponent(subject)}#contact-form`);
    }
    expect(legal).toContain('/contact?subject=Report%20illegal%20content#contact-form');
    expect(read('public/contact.html')).toContain('id="contact-form"');
  });
});
