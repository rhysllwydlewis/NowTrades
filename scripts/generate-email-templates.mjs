/**
 * Generates every file in `email-templates/`.
 *
 * All 26 emails share the same brand strip, header, hero, footer, dark-mode
 * styles and button, so they are built from one shell rather than copied by hand
 * and left to drift. That copying is how the footers ended up with three
 * different copyright lines, two different link sets and two different header
 * layouts. The generated files are committed (the runtime loader reads them from
 * disk); re-run this script after changing anything here and commit the result.
 *
 * Templates keep their `{{placeholder}}` tokens: `utils/postmark.js` fills them
 * in at send time, so nothing in this file knows about real recipients.
 *
 * Usage:
 *   node scripts/generate-email-templates.mjs          write email-templates/*.html
 *   node scripts/generate-email-templates.mjs --check  fail if committed files differ
 */

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  EMAIL_ASSET_VERSION,
  COLORS: C,
  renderEmailButton,
  renderDetailRow,
} = require('../utils/emailComponents.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'email-templates');

const ASSET_BASE = '{{baseUrl}}/assets/email';
/** Absolute, cache-versioned URL for a logo under public/assets/email. */
const asset = file => `${ASSET_BASE}/${file}?v=${EMAIL_ASSET_VERSION}`;

// ── Tones ───────────────────────────────────────────────────────────────────
// Light values are inlined on the element; the dark values are applied by the
// class rules in CSS below for clients that honour prefers-color-scheme.

const PANEL = {
  brand: {
    bg: C.cream,
    bd: '#EBCB9B',
    fg: '#743A00',
    dbg: '#302618',
    dbd: '#705126',
    dfg: '#FFCF76',
  },
  amber: {
    bg: '#FFF8E6',
    bd: '#F6E3A8',
    fg: '#7A4F00',
    dbg: '#2E2610',
    dbd: '#5A4A1A',
    dfg: '#F3D58A',
  },
  red: {
    bg: '#FEF1EF',
    bd: '#F7CFC9',
    fg: '#8A1C14',
    dbg: '#3A1816',
    dbd: '#6B2A25',
    dfg: '#FFB4AA',
  },
  grey: {
    bg: '#F5F8FA',
    bd: '#DCE4EA',
    fg: '#334155',
    dbg: '#1B394F',
    dbd: '#355269',
    dfg: '#CEDCE7',
  },
};

const PILL = {
  brand: { bg: C.cream, fg: C.link, dbg: '#302618', dfg: '#FFCF76' },
  success: { bg: '#D1FAE5', fg: '#065F46', dbg: '#0F3B2C', dfg: '#8DF0C4' },
  warn: { bg: '#FDEFC7', fg: '#7A4F00', dbg: '#3A2E10', dfg: '#F3D58A' },
  danger: { bg: '#FDE2DE', fg: '#A4261B', dbg: '#431B18', dfg: '#FFB4AA' },
  neutral: { bg: '#E8EEF1', fg: '#334155', dbg: '#1B3640', dfg: '#CEDCE7' },
};

const STRIP = `linear-gradient(90deg,${C.brandDark} 0%,${C.brandLight} 100%)`;

/** Dark-mode class rules for one tone map (`.pn-*` panels, `.pl-*` pills). */
const toneCss = (map, cls, bgKey, fgKey, bdKey) =>
  Object.entries(map)
    .map(([name, swatch]) => {
      const rules = [`background-color:${swatch[bgKey]} !important`];
      if (bdKey) {
        rules.push(`border-color:${swatch[bdKey]} !important`);
      }
      return `    .${cls}-${name} { ${rules.join(';')}; }\n    .${cls}t-${name} { color:${swatch[fgKey]} !important; }`;
    })
    .join('\n');

const CSS = `
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { border: 0; outline: none; text-decoration: none; -ms-interpolation-mode: bicubic; }
    .logo-dark { display: none; max-height: 0; overflow: hidden; mso-hide: all; }
    .msg p { margin: 0 0 14px; }
    .msg ul, .msg ol { margin: 0 0 14px; padding-left: 22px; }
    .msg li { margin-bottom: 6px; }
    .msg a { color: ${C.link}; font-weight: 600; }
    .msg h2, .msg h3 { margin: 18px 0 8px; color: ${C.ink}; line-height: 1.3; }

    @media only screen and (max-width: 600px) {
      .card { border-radius: 0 !important; border-left: 0 !important; border-right: 0 !important; }
      .page-pad { padding: 0 0 24px !important; }
      .pad { padding-left: 24px !important; padding-right: 24px !important; }
      .hero-h1 { font-size: 26px !important; }
      .btn { width: 100% !important; }
    }

    @media (prefers-color-scheme: dark) {
      .page { background-color: #091C2B !important; }
      .card { background-color: #142E42 !important; border-color: #2E495D !important; }
      .hero { background: #142E42 !important; }
      .h1 { color: #F3F7FB !important; }
      .txt { color: #CEDCE7 !important; }
      .muted { color: #ACBFCE !important; }
      .rule { border-color: #2E495D !important; }
      .soft { background-color: #1B394F !important; border-color: #355269 !important; }
      .refbox { background: #302618 !important; border-color: #705126 !important; }
      .refcode { color: #FFCF76 !important; }
      .lnk, .msg a { color: #FFCF76 !important; }
      .msg h2, .msg h3 { color: #F3F7FB !important; }
      .logo-light { display: none !important; }
      .logo-dark { display: block !important; max-height: none !important; }
${toneCss(PANEL, 'pn', 'dbg', 'dfg', 'dbd')}
${toneCss(PILL, 'pl', 'dbg', 'dfg')}
    }
`;

// ── Components ──────────────────────────────────────────────────────────────

/** A body paragraph. `tone` is `txt` (body colour) or `muted` (captions). */
const para = (html, { mb = 16, size = 15, tone = 'txt', extra = '' } = {}) => {
  const color = tone === 'muted' ? C.muted : C.body;
  return `<p class="${tone}" style="margin:0 0 ${mb}px;font-size:${size}px;line-height:1.7;color:${color};${extra}">${html}</p>`;
};

/** An inline brand-coloured link. */
const link = (href, label) =>
  `<a class="lnk" href="${href}" style="color:${C.link};text-decoration:underline;font-weight:600;">${label}</a>`;

/** Bold text in the heading ink colour. */
const strong = html => `<strong class="h1" style="color:${C.ink};">${html}</strong>`;

/** The small uppercase label above a hero heading. */
const pill = (text, tone = 'brand') => {
  const swatch = PILL[tone];
  return `<span class="pl-${tone} plt-${tone}" style="display:inline-block;padding:6px 14px;background-color:${swatch.bg};color:${swatch.fg};border-radius:999px;font-size:11px;font-weight:700;letter-spacing:1.4px;line-height:1.2;text-transform:uppercase;">${text}</span>`;
};

/** The shared call-to-action button (see utils/emailComponents.js). */
const button = (href, label) => renderEmailButton({ href, label });

/** A centred button in its own full-width block with a bottom margin. */
const buttonBlock = (href, label, { mb = 24 } = {}) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ${mb}px;"><tr><td align="center">${button(href, label)}</td></tr></table>`;

/** A tinted notice box. `tone` is `brand`, `amber`, `red` or `grey`. */
const panel = (tone, html, { mb = 24 } = {}) => {
  const swatch = PANEL[tone];
  return `<table class="pn-${tone}" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ${mb}px;background-color:${swatch.bg};border:1px solid ${swatch.bd};border-radius:12px;"><tr><td class="pnt-${tone}" style="padding:16px 20px;font-size:14px;line-height:1.6;color:${swatch.fg};">${html}</td></tr></table>`;
};

/** A small uppercase caption used inside cards. */
const label = text =>
  `<p class="muted" style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${C.muted};">${text}</p>`;

/** Key/value details card. `rows` is pre-rendered `<tr>` markup (may include a `{{token}}`). */
const detailsCard = (title, rows, { mb = 24 } = {}) =>
  `<table class="soft" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ${mb}px;background-color:#F5F8FA;border:1px solid #DCE4EA;border-radius:12px;"><tr><td style="padding:18px 22px 10px;">${label(title)}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table></td></tr></table>`;

/** Render `[label, value]` pairs as detail rows; a `['raw', html]` pair is passed through. */
const rows = pairs => pairs.map(([k, v]) => (k === 'raw' ? v : renderDetailRow(k, v))).join('');

/** Numbered steps, separated by hairlines. */
const steps = items =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;">${items
    .map(([title, text], i) => {
      const rule = i === items.length - 1 ? '' : `border-bottom:1px solid ${C.line};`;
      return `<tr><td class="rule" width="52" valign="top" style="padding:18px 0;${rule}"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="36" height="36" align="center" valign="middle" bgcolor="${C.brandDark}" style="width:36px;height:36px;border-radius:18px;background-color:${C.brandDark};background:linear-gradient(135deg,${C.brandDark},${C.brandMid});color:#ffffff;font-size:15px;font-weight:800;">${i + 1}</td></tr></table></td><td class="rule" valign="top" style="padding:18px 0;${rule}"><p class="h1" style="margin:2px 0 3px;font-size:16px;font-weight:700;color:${C.ink};">${title}</p><p class="txt" style="margin:0;font-size:14px;line-height:1.6;color:${C.body};">${text}</p></td></tr>`;
    })
    .join('')}</table>`;

/** A list of ticked items. */
const checklist = (items, { mb = 28 } = {}) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ${mb}px;">${items
    .map(
      text =>
        `<tr><td width="32" valign="top" style="padding:7px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="pl-brand plt-brand" width="20" height="20" align="center" valign="middle" style="width:20px;height:20px;border-radius:10px;background-color:${PILL.brand.bg};color:${PILL.brand.fg};font-size:12px;font-weight:800;line-height:20px;">&#10003;</td></tr></table></td><td class="txt" valign="top" style="padding:7px 0;font-size:14px;line-height:1.5;color:${C.body};">${text}</td></tr>`
    )
    .join('')}</table>`;

/** Labelled block quoting a reply or message. */
const quote = (title, html, { mb = 24 } = {}) =>
  `<table class="soft" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 ${mb}px;background-color:#F5F8FA;border:1px solid #DCE4EA;border-radius:12px;"><tr><td style="padding:18px 22px;">${title ? label(title) : ''}<div class="txt" style="font-size:15px;line-height:1.7;color:${C.body};">${html}</div></td></tr></table>`;

/** A label and a bold value, separated from what follows by a hairline. */
const subjectBlock = (title, valueHtml) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;"><tr><td class="rule" style="padding:0 0 16px;border-bottom:1px solid ${C.line};">${label(title)}<p class="h1" style="margin:0;font-size:17px;font-weight:700;line-height:1.4;color:${C.ink};">${valueHtml}</p></td></tr></table>`;

/** "Button not working?" text plus the raw link in a copyable box. */
const fallbackLink = token =>
  `${para('Button not working? Copy and paste this link into your browser:', { mb: 8, size: 13, tone: 'muted' })}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="soft lnk" style="background-color:#F5F8FA;border:1px solid #DCE4EA;border-radius:10px;padding:12px 16px;font-size:12px;line-height:1.5;color:${C.brandDark};word-break:break-all;">${token}</td></tr></table>`;

/** A centred muted help line at the end of a body. */
const supportLine = html =>
  para(html, { mb: 0, size: 13, tone: 'muted', extra: 'text-align:center;' });

const FOOTER_LINKS = [
  ['Privacy', '/privacy'],
  ['Terms', '/terms'],
  ['Help centre', '/faq'],
  ['Contact', '/contact'],
];

/** Label pill, heading and optional intro line at the top of the card. */
const hero = ({ pill: pillSpec, h1, sub }) =>
  `<div style="padding:40px 0 0;">${pill(pillSpec[0], pillSpec[1])}</div>
          <h1 class="h1 hero-h1" style="margin:18px 0 ${sub ? 12 : 8}px;font-size:30px;line-height:1.2;font-weight:800;letter-spacing:-0.6px;color:${C.ink};">${h1}</h1>${
            sub
              ? `
          <p class="txt" style="margin:0 auto 26px;max-width:460px;font-size:16px;line-height:1.6;color:${C.body};">${sub}</p>`
              : ''
          }`;

/** A small note paragraph inside the dark footer. */
const footerNote = html =>
  `<p style="margin:0 0 18px;font-size:12px;line-height:1.7;color:#DAE4EC;">${html}</p>`;

/** A link styled for the dark footer. */
const footerLink = (href, text, color = '#FFCF76') =>
  `<a href="${href}" style="color:${color};text-decoration:none;">${text}</a>`;

/**
 * Wrap a hero and body in the shared email shell.
 * @param {Object} options
 * @param {string} options.title - Document title
 * @param {string} [options.strip] - CSS `background` for the 6px brand strip
 * @param {Object} options.heroSpec - `{ pill: [text, tone], h1, sub? }`
 * @param {string} options.body - Body markup
 * @param {string[]} [options.footerNotes] - Note paragraphs for the footer
 * @param {string} [options.footerExtra] - Extra markup after the copyright line
 * @returns {string} Complete HTML document
 */
function shell({ title, strip = STRIP, heroSpec, body, footerNotes = [], footerExtra = '' }) {
  const links = FOOTER_LINKS.map(([text, route]) => footerLink(`{{baseUrl}}${route}`, text)).join(
    '\n            <span style="color:#8FA6B8;">&nbsp;&nbsp;|&nbsp;&nbsp;</span>\n            '
  );
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${title}</title>
  <style>${CSS}  </style>
</head>
<body style="margin:0;padding:0;background-color:#EAF0F2;font-family:Inter,system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table class="page" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#EAF0F2;">
    <tr>
      <td class="page-pad" align="center" style="padding:28px 12px 36px;">
        <table class="email-container card" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #DCE4EA;border-radius:20px;overflow:hidden;box-shadow:0 12px 40px rgba(16,40,58,0.10);">

          <!-- ── Brand strip ─────────────────────────────────── -->
          <tr>
            <td height="6" bgcolor="${C.brandLight}" style="height:6px;line-height:6px;font-size:0;background-color:${C.brandLight};background-image:${strip};">&nbsp;</td>
          </tr>

          <!-- ── Logo + hero ─────────────────────────────────── -->
          <tr>
            <td class="email-header hero pad" align="center" style="background-color:${C.cream};background-image:linear-gradient(180deg,${C.cream} 0%,#FFFFFF 100%);padding:34px 40px 8px;">
              <a href="{{baseUrl}}" style="text-decoration:none;">
                <img class="logo-light" src="${asset('nowtrades-wordmark.png')}" width="247" height="52" alt="NowTrades" style="display:block;margin:0 auto;width:247px;height:auto;font-size:24px;font-weight:800;line-height:30px;color:${C.brandDark};">
                <img class="logo-dark" src="${asset('nowtrades-wordmark-white.png')}" width="247" height="52" alt="NowTrades" style="display:none;margin:0 auto;width:247px;height:auto;font-size:24px;font-weight:800;line-height:30px;color:#ffffff;">
              </a>
              ${hero(heroSpec)}
            </td>
          </tr>

          <!-- ── Body ────────────────────────────────────────── -->
          <tr>
            <td class="email-body pad" style="padding:8px 40px 40px;">
              ${body}
            </td>
          </tr>

          <!-- ── Footer ──────────────────────────────────────── -->
          <tr>
            <td class="email-footer pad" align="center" style="background-color:${C.brandDark};padding:34px 40px 30px;">
              <img src="${asset('nowtrades-mark-white.png')}" width="44" height="44" alt="" style="display:block;margin:0 auto 14px;width:44px;height:auto;">
              <p style="margin:0 0 4px;font-size:14px;font-weight:600;color:#ffffff;letter-spacing:0.1px;">Find local tradespeople. Plan your project.</p>
              <p style="margin:0 0 20px;font-size:12px;color:#C2D0DD;">NowTrades &middot; Operated by VEXI</p>
              ${footerNotes.map(footerNote).join('\n              ')}
              <p style="margin:0 0 18px;font-size:13px;line-height:1.9;">
            ${links}
              </p>
              <p style="margin:0;font-size:12px;line-height:1.7;color:#C2D0DD;">&copy; 2025&ndash;{{year}} NowTrades. All rights reserved.<br>${footerLink('{{baseUrl}}', 'nowtrades.com', '#C2D0DD').replace('text-decoration:none', 'text-decoration:underline')}</p>${footerExtra}
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;
}

// ── Template definitions ────────────────────────────────────────────────────

const HELP_LINE = supportLine(
  `Need help? Visit our ${link('{{baseUrl}}/faq', 'help centre')} or use our contact page`
);
const BILLING_HELP = supportLine(
  `Need help? ${link('{{baseUrl}}/contact', 'Contact support')} or use our contact page`
);

const NEWSLETTER_BENEFITS = [
  'New trade businesses joining the platform',
  'Home improvement and project planning tips',
  'Exclusive offers and early access to new features',
  'Platform updates and improvements',
];

/** A tip box; amber by default. */
const TIP = (html, tone = 'amber') => panel(tone, html, { mb: 24 });

const TEMPLATES = {
  verification: () =>
    shell({
      title: 'Verify Your Email - NowTrades',
      heroSpec: {
        pill: ['One quick step', 'brand'],
        h1: 'Verify your email address',
        sub: 'Hi {{name}}, thanks for creating your NowTrades account. Verify your email address to complete your registration and unlock all features.',
      },
      body: [
        buttonBlock('{{verificationLink}}', 'Verify email address', { mb: 28 }),
        panel(
          'brand',
          '<strong>Security note.</strong> This link expires in 24 hours. If you didn’t create a NowTrades account, you can safely ignore this email.',
          { mb: 26 }
        ),
        fallbackLink('{{verificationLink}}'),
      ].join('\n              '),
    }),

  'password-reset': () =>
    shell({
      title: 'Reset Your Password - NowTrades',
      heroSpec: {
        pill: ['Account security', 'brand'],
        h1: 'Reset your password',
        sub: 'Hi {{name}}, we received a request to reset the password for your NowTrades account. Use the button below to choose a new one.',
      },
      body: [
        buttonBlock('{{resetLink}}', 'Reset password', { mb: 28 }),
        panel(
          'amber',
          `<strong>This link expires in 1 hour.</strong> If you didn’t request a password reset, ignore this email or ${link('{{baseUrl}}/contact', 'contact support')} if you’re concerned.`,
          { mb: 26 }
        ),
        fallbackLink('{{resetLink}}'),
      ].join('\n              '),
    }),

  'password-reset-confirmation': () =>
    shell({
      title: 'Password Changed - NowTrades',
      heroSpec: {
        pill: ['Password updated', 'success'],
        h1: 'Password successfully changed',
        sub: 'Hi {{name}}, your NowTrades password was changed. You can now log in with your new password.',
      },
      body: [
        para('Changed at {{resetTime}}. If that wasn’t you, see the notice below.', {
          mb: 24,
          size: 13,
          tone: 'muted',
          extra: 'text-align:center;',
        }),
        buttonBlock('{{baseUrl}}/auth', 'Log in now', { mb: 28 }),
        panel(
          'amber',
          `<strong>Didn’t make this change?</strong> Contact our support team immediately at ${link('{{baseUrl}}/contact', 'contact support')}. Your account security is our priority.`,
          { mb: 0 }
        ),
      ].join('\n              '),
    }),

  welcome: () =>
    shell({
      title: 'Welcome to NowTrades!',
      heroSpec: {
        pill: ['Welcome aboard', 'brand'],
        h1: 'Welcome to NowTrades',
        sub: 'Hi {{name}}, your account is ready. You’re all set to start planning your next project.',
      },
      body: [
        steps([
          [
            'Discover tradespeople',
            'Find nearby builders, electricians, plumbers and other tradespeople.',
          ],
          [
            'Build your plan',
            'Create your project checklist, track tasks and manage your budget all in one place.',
          ],
          [
            'Message tradespeople',
            'Request quotes, ask questions and manage conversations without leaving the platform.',
          ],
        ]),
        buttonBlock('{{baseUrl}}/start', 'Start planning', { mb: 28 }),
        HELP_LINE,
      ].join('\n              '),
    }),

  'welcome-customer': () =>
    shell({
      title: 'Welcome to NowTrades',
      heroSpec: {
        pill: ['Welcome aboard', 'brand'],
        h1: 'Let’s plan something great',
        sub: 'Hi {{name}}, your account is ready. Here are the quickest ways to go from ideas to a shortlist of tradespeople.',
      },
      body: [
        steps([
          [
            'Discover tradespeople',
            'Compare trade businesses by location and the services they offer.',
          ],
          [
            'Build your plan',
            'Keep tasks, deadlines and spending in one clear timeline so your project stays on track.',
          ],
          [
            'Message tradespeople',
            'Contact shortlisted businesses and keep track of replies in your dashboard.',
          ],
        ]),
        buttonBlock('{{baseUrl}}/dashboard/customer', 'Start planning your project', { mb: 18 }),
        `<p style="margin:0 0 28px;text-align:center;font-size:14px;font-weight:600;">${link('{{baseUrl}}/suppliers', 'Browse tradespeople &rarr;')}<span style="color:#B4C6D6;">&nbsp;&nbsp;&nbsp;</span>${link('{{baseUrl}}/plan', 'Open checklist &rarr;')}</p>`,
        TIP(
          '<strong>Pro tip.</strong> Include the location, scope and preferred start date when requesting a quote.'
        ),
        HELP_LINE,
      ].join('\n              '),
    }),

  'welcome-supplier': () =>
    shell({
      title: 'Welcome to NowTrades Trade Hub',
      heroSpec: {
        pill: ['Trade hub', 'brand'],
        h1: 'Welcome aboard, {{name}}',
        sub: 'Your trade account is live. Complete these steps to start receiving project enquiries.',
      },
      body: [
        steps([
          [
            'Complete your profile',
            'Add services, pricing, portfolio and availability so customers can confidently shortlist your business.',
          ],
          [
            'Manage enquiries',
            'Respond quickly with saved answers and keep all conversations organised in your dashboard.',
          ],
          [
            'Grow your business',
            'Monitor profile performance and reviews to improve conversion and secure more bookings.',
          ],
        ]),
        buttonBlock('{{baseUrl}}/dashboard/supplier', 'Go to your dashboard', { mb: 28 }),
        TIP(
          '<strong>Pro tip.</strong> Describe your services and add photos of completed projects so customers can see your work.',
          'brand'
        ),
        supportLine(
          `Need support? Visit our ${link('{{baseUrl}}/faq', 'help centre')} or email ${link('{{baseUrl}}/contact', 'contact support')}`
        ),
      ].join('\n              '),
    }),

  'partner-welcome': () =>
    shell({
      title: 'Welcome to the NowTrades Partner Programme',
      heroSpec: {
        pill: ['Partner programme', 'brand'],
        h1: 'Welcome to the Partner Programme, {{name}}',
        sub: 'You now have everything you need to start referring businesses to NowTrades and earn rewards for each one who joins.',
      },
      body: [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;"><tr><td class="refbox" align="center" style="background-color:${C.cream};background-image:linear-gradient(135deg,${C.cream},#FFE7C2);border:1px solid #EBCB9B;border-radius:14px;padding:22px 28px;text-align:center;">${label('Your referral code')}<p class="refcode" style="margin:0 0 16px;font-size:28px;font-weight:800;color:${C.brandDark};letter-spacing:3px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;">{{refCode}}</p>${label('Your unique referral link')}<p style="margin:0;font-size:13px;font-weight:600;word-break:break-all;"><a class="lnk" href="{{refLink}}" style="color:${C.brandDark};text-decoration:none;">{{refLink}}</a></p></td></tr></table>`,
        buttonBlock('{{dashboardLink}}', 'Open Partner Dashboard', { mb: 32 }),
        `<h2 class="h1" style="margin:0 0 4px;font-size:18px;font-weight:800;letter-spacing:-0.2px;color:${C.ink};">How the programme works</h2>`,
        steps([
          [
            'Share your referral link',
            'Share your personal referral link with any trade business you’d like to invite to NowTrades.',
          ],
          [
            'They sign up and join',
            'When they register using your code, they’re linked to your partner account automatically.',
          ],
          [
            'Track referrals and rewards',
            'View your referred businesses and any earned rewards directly in your partner dashboard.',
          ],
        ]),
        supportLine(
          `Questions about the programme? Contact us at ${link('{{baseUrl}}/contact', 'contact support')}`
        ),
      ].join('\n              '),
    }),

  'newsletter-confirm': () =>
    shell({
      title: 'Confirm Your Newsletter Subscription - NowTrades',
      heroSpec: {
        pill: ['Newsletter', 'brand'],
        h1: 'Confirm your subscription',
        sub: 'Thanks for subscribing to the NowTrades newsletter. Confirm below to stay up to date with:',
      },
      body: [
        checklist([
          'New trade businesses',
          'Home improvement tips and guides',
          'Exclusive offers and early access',
          'Platform updates and new features',
        ]),
        buttonBlock('{{confirmLink}}', 'Confirm subscription', { mb: 28 }),
        panel(
          'brand',
          '<strong>Note.</strong> This confirmation link expires in 24 hours. If you didn’t subscribe to our newsletter, you can safely ignore this email.',
          { mb: 0 }
        ),
      ].join('\n              '),
    }),

  'newsletter-welcome': () =>
    shell({
      title: 'Welcome to the NowTrades Newsletter!',
      heroSpec: {
        pill: ['You’re in', 'success'],
        h1: 'You’re subscribed',
        sub: 'You’re now part of the NowTrades community. Here’s what you’ll receive:',
      },
      body: [
        checklist(NEWSLETTER_BENEFITS),
        para('Ready to get started? Browse local tradespeople and begin planning your project.', {
          mb: 24,
          extra: 'text-align:center;',
        }),
        buttonBlock('{{baseUrl}}/suppliers', 'Browse tradespeople', { mb: 28 }),
        supportLine(
          `Changed your mind? ${link('{{unsubscribeLink}}', 'Unsubscribe')} at any time.`
        ),
      ].join('\n              '),
    }),

  marketing: () =>
    shell({
      title: '{{title}} — NowTrades',
      heroSpec: { pill: ['From NowTrades', 'brand'], h1: '{{title}}' },
      body: [
        para('Hi {{name}},', { mb: 16 }),
        `<div class="msg txt" style="margin:0 0 28px;font-size:15px;line-height:1.7;color:${C.body};">
                {{message}}
              </div>`,
        para(
          'You’re receiving this email because you opted in to marketing communications from NowTrades. We respect your inbox: emails are infrequent and relevant.',
          { mb: 0, size: 13, tone: 'muted' }
        ),
      ].join('\n              '),
      footerExtra: `
              <p style="margin:18px 0 0;font-size:12px;"><a href="{{unsubscribeLink}}" style="color:#DAE4EC;text-decoration:underline;">Unsubscribe from marketing emails</a></p>`,
    }),

  notification: () =>
    shell({
      title: '{{title}} - NowTrades',
      heroSpec: { pill: ['Account update', 'brand'], h1: '{{title}}' },
      body: [
        para('Hi {{name}},', { mb: 16 }),
        quote('', '{{message}}', { mb: 28 }),
        '<!-- CTA button: only rendered when ctaSection is provided by the backend -->\n              {{ctaSection}}',
        para(
          `You received this email because notifications are enabled for your account. Manage your preferences in ${link('{{baseUrl}}/settings', 'account settings')}.`,
          { mb: 0, size: 13, tone: 'muted' }
        ),
      ].join('\n              '),
    }),

  'new-message': () =>
    shell({
      title: 'New message on NowTrades',
      heroSpec: { pill: ['New message', 'brand'], h1: 'You have a new message' },
      body: [
        para(`${strong('{{senderName}}')} sent you a message{{contextSuffix}}:`, { mb: 18 }),
        quote('', '{{previewHtml}}', { mb: 28 }),
        buttonBlock('{{conversationUrl}}', 'Reply', { mb: 0 }),
      ].join('\n              '),
      footerNotes: [
        `Manage your notification preferences in ${footerLink('{{baseUrl}}/settings', 'account settings')}.`,
      ],
    }),

  'new-enquiry': () =>
    shell({
      title: 'New enquiry on NowTrades',
      heroSpec: { pill: ['New enquiry', 'brand'], h1: 'You have a new enquiry' },
      body: [
        para(
          `${strong('{{senderName}}')} sent you {{enquiryLabel}} through your NowTrades profile:`,
          { mb: 18 }
        ),
        quote('', '{{previewHtml}}', { mb: 28 }),
        buttonBlock('{{enquiryUrl}}', 'View enquiry', { mb: 0 }),
      ].join('\n              '),
      footerNotes: [
        'You are receiving this because a customer contacted your business on NowTrades. Reply to them directly using the contact details in the enquiry.',
      ],
    }),

  'supplier-enquiry-reply': () =>
    shell({
      title: 'A tradesperson replied to your enquiry — NowTrades',
      heroSpec: { pill: ['Trade business reply', 'brand'], h1: '{{supplierName}} replied' },
      body: [
        para(
          `Hi {{customerName}}, ${strong('{{supplierName}}')} has replied to your enquiry on NowTrades:`,
          { mb: 18 }
        ),
        quote('', '{{replyMessageHtml}}', { mb: 28 }),
        para('Reply to this email to answer {{supplierName}} directly.', {
          mb: 0,
          size: 14,
          tone: 'muted',
          extra: 'text-align:center;',
        }),
      ].join('\n              '),
      footerNotes: [
        'You are receiving this because this email address was used to contact {{supplierName}} through NowTrades. If that was not you, you can ignore this email. Replying to it goes to {{supplierName}}.',
      ],
    }),

  'support-ticket-reply': () =>
    shell({
      title: 'We’ve replied to your support ticket — NowTrades',
      heroSpec: {
        pill: ['Support', 'brand'],
        h1: 'We’ve replied to your support ticket',
        sub: 'Hi {{name}}, a member of the NowTrades Support Team has replied to your ticket.',
      },
      body: [
        subjectBlock('Ticket subject', '{{ticketSubject}}'),
        quote('Reply from support', '{{replyMessageHtml}}', { mb: 28 }),
        buttonBlock('{{ticketUrl}}', 'View your ticket', { mb: 28 }),
        fallbackLink('{{ticketUrl}}'),
        para('The NowTrades Support Team', { mb: 0, size: 14, extra: 'margin-top:24px;' }),
      ].join('\n              '),
      footerNotes: [
        `Need more help? Email ${footerLink('mailto:{{supportEmail}}', '{{supportEmail}}')}`,
      ],
    }),

  'contact-enquiry-reply': () =>
    shell({
      title: 'We’ve replied to your enquiry — NowTrades',
      heroSpec: {
        pill: ['Enquiry reply', 'brand'],
        h1: 'We’ve replied to your enquiry',
        sub: 'Hi {{name}}, thank you for contacting NowTrades. A member of our team has replied to your enquiry.',
      },
      body: [
        subjectBlock('Your enquiry', '{{enquirySubject}}'),
        quote('Reply from NowTrades', '{{replyMessageHtml}}', { mb: 24 }),
        para('If you have any further questions, feel free to get in touch again.', {
          mb: 24,
          size: 14,
        }),
        buttonBlock('{{baseUrl}}/contact', 'Contact us again', { mb: 24 }),
        para('The NowTrades Team', { mb: 0, size: 14 }),
      ].join('\n              '),
      footerNotes: [
        `Need more help? Email ${footerLink('mailto:{{supportEmail}}', '{{supportEmail}}')}`,
      ],
    }),

  'review-request': () =>
    shell({
      title: 'Review request from {{supplierName}} — NowTrades',
      heroSpec: {
        pill: ['Review request', 'brand'],
        h1: 'How was your experience with {{supplierName}}?',
        sub: 'Hi {{name}}, {{supplierName}} has invited you to leave an honest review on NowTrades. Your feedback helps future customers choose with confidence.',
      },
      body: [
        buttonBlock('{{reviewLink}}', 'Leave a review', { mb: 28 }),
        panel(
          'brand',
          'This secure link expires in {{expiresInDays}} days and is intended for the email address that received it. You may be asked to sign in or create a NowTrades account before submitting your review.',
          { mb: 20 }
        ),
        para(
          'Only leave a review if you have genuine experience with this tradesperson. NowTrades may moderate reviews to protect customers and suppliers.',
          { mb: 0, size: 13, tone: 'muted' }
        ),
      ].join('\n              '),
      footerNotes: [
        'This message was sent because {{supplierName}} entered your email address when requesting customer feedback. If you were not expecting it, you can ignore this email.',
      ],
    }),

  'action-prompts': () =>
    shell({
      title: 'Your NowTrades Profile — Action Required',
      heroSpec: {
        pill: ['Profile check', 'brand'],
        h1: 'Hi {{name}}',
        sub: 'We’ve done a quick check on your NowTrades trade profile and put together a summary below. A few minutes spent on these items can noticeably improve how often customers discover and choose your business.',
      },
      body: [
        '<!-- RAG summary injected by the backend -->\n              {{actionsHtml}}',
        buttonBlock('{{loginUrl}}', 'Go to my dashboard &rarr;', { mb: 28 }),
        panel(
          'grey',
          `Control which emails you receive in your ${link('{{managePrefsUrl}}', 'account settings')}.{{unsubscribeSection}}`,
          { mb: 0 }
        ),
      ].join('\n              '),
    }),

  'supplier-verification-status': () =>
    shell({
      title: '{{statusTitle}} — NowTrades',
      strip: '{{headerGradient}}',
      heroSpec: { pill: ['Trade business verification', 'brand'], h1: '{{statusTitle}}' },
      body: [
        para('Hi {{name}},', { mb: 8 }),
        para('{{statusMessage}}', { mb: 24 }),
        '<!-- Optional notes from admin -->\n              {{notesSection}}',
        buttonBlock('{{dashboardUrl}}', '{{ctaText}}', { mb: 28 }),
        supportLine(
          `Questions? Contact our team at ${link('mailto:{{supportEmail}}', '{{supportEmail}}')}`
        ),
      ].join('\n              '),
    }),

  'subscription-activated': () =>
    shell({
      title: 'Subscription Activated - NowTrades',
      heroSpec: {
        pill: ['Subscription active', 'success'],
        h1: 'Subscription activated',
        sub: 'Hi {{name}}, your {{planName}} subscription is active. Thank you for choosing NowTrades.',
      },
      body: [
        detailsCard(
          'Subscription details',
          rows([
            ['Plan', '{{planName}}'],
            ['Status', '{{status}}'],
            ['raw', '{{trialRow}}'],
            ['Renews on', '{{renewalDate}}'],
            ['Amount', '£{{amount}}/{{billingCycle}}'],
          ])
        ),
        para('Your premium features are now active:', { mb: 8 }),
        `<ul class="txt" style="margin:0 0 28px;padding-left:20px;font-size:14px;line-height:1.9;color:${C.body};">{{features}}</ul>`,
        buttonBlock('{{baseUrl}}/dashboard/supplier', 'View your dashboard', { mb: 28 }),
        BILLING_HELP,
      ].join('\n              '),
    }),

  'subscription-cancelled': () =>
    shell({
      title: 'Subscription Cancelled - NowTrades',
      heroSpec: {
        pill: ['Subscription cancelled', 'warn'],
        h1: 'Your subscription has been cancelled',
        sub: 'Hi {{name}}, we’re sorry to see you go. Your {{planName}} subscription has been cancelled as requested.',
      },
      body: [
        panel(
          'amber',
          '<strong>You’ll retain access to premium features until {{endDate}}.</strong>'
        ),
        detailsCard(
          'What happens next',
          rows([
            ['Plan', '{{planName}}'],
            ['Access until', '{{endDate}}'],
            ['Next billing', 'None, cancelled'],
          ])
        ),
        para(
          'We’d love to have you back. You can reactivate your subscription at any time to continue without interruption.',
          { mb: 24 }
        ),
        buttonBlock('{{baseUrl}}/supplier/subscription', 'Reactivate subscription', { mb: 28 }),
        supportLine(
          `Want to share feedback? ${link('{{baseUrl}}/contact?subject=Subscription%20Feedback', 'Let us know')}`
        ),
      ].join('\n              '),
    }),

  'subscription-upgraded': () =>
    shell({
      title: 'Plan Upgraded - NowTrades',
      heroSpec: {
        pill: ['Plan upgraded', 'success'],
        h1: 'Your plan has been upgraded',
        sub: 'Hi {{name}}, your NowTrades subscription has been upgraded from {{previousPlan}} to {{newPlan}}. Your new features are now active.',
      },
      body: [
        detailsCard(
          'Upgrade details',
          rows([
            ['Previous plan', '{{previousPlan}}'],
            ['New plan', '{{newPlan}}'],
            ['Status', 'Active'],
            ['Effective date', '{{effectiveDate}}'],
            ['Amount', '£{{amount}}/{{billingCycle}}'],
          ])
        ),
        para('Your new features are now active:', { mb: 8 }),
        `<ul class="txt" style="margin:0 0 28px;padding-left:20px;font-size:14px;line-height:1.9;color:${C.body};">{{features}}</ul>`,
        buttonBlock('{{baseUrl}}/dashboard/supplier', 'View your dashboard', { mb: 28 }),
        BILLING_HELP,
      ].join('\n              '),
    }),

  'subscription-downgrade-scheduled': () =>
    shell({
      title: 'Plan Change Scheduled - NowTrades',
      heroSpec: {
        pill: ['Plan change scheduled', 'warn'],
        h1: 'Your plan change has been scheduled',
        sub: 'Hi {{name}}, your NowTrades plan will change from {{currentPlan}} to {{newPlan}} on {{effectiveDate}}.',
      },
      body: [
        panel(
          'amber',
          '<strong>You’ll retain full access to your {{currentPlan}} features until {{effectiveDate}}.</strong>'
        ),
        detailsCard(
          'Plan change details',
          rows([
            ['Current plan', '{{currentPlan}}'],
            ['New plan (from {{effectiveDate}})', '{{newPlan}}'],
            ['Access until', '{{effectiveDate}}'],
            ['Current billing', '£{{currentAmount}}/{{billingCycle}}'],
            ['New billing', '£{{newAmount}}/{{billingCycle}}'],
          ])
        ),
        para(
          'You can upgrade at any time before this date to keep your current features. If you change your mind, simply upgrade from your subscription page.',
          { mb: 24 }
        ),
        buttonBlock('{{baseUrl}}/supplier/subscription', 'Manage subscription', { mb: 28 }),
        BILLING_HELP,
      ].join('\n              '),
    }),

  'subscription-payment-failed': () =>
    shell({
      title: 'Payment Failed - NowTrades',
      heroSpec: {
        pill: ['Action required', 'danger'],
        h1: 'Payment failed',
        sub: 'Hi {{name}}, we couldn’t process your payment for your {{planName}} subscription, so your account has already reverted to Starter access.',
      },
      body: [
        panel(
          'red',
          '<strong>Update your payment method.</strong> Your premium features are paused right now. Update your card to restore {{planName}} straight away. We’ll also automatically retry the charge on {{nextRetryDate}}, so updating first means you won’t need to do anything else.'
        ),
        detailsCard(
          'Payment details',
          rows([
            ['Plan', '{{planName}}'],
            ['Amount', '£{{amount}}'],
            ['Attempted', '{{attemptDate}}'],
            ['Next automatic retry', '{{nextRetryDate}}'],
          ]),
          { mb: 28 }
        ),
        buttonBlock('{{baseUrl}}/supplier/subscription', 'Update payment method', { mb: 28 }),
        supportLine(
          `Having trouble? ${link('{{baseUrl}}/contact', 'Contact support')} or use our contact page`
        ),
      ].join('\n              '),
    }),

  'subscription-renewal-reminder': () =>
    shell({
      title: 'Subscription Renewal Reminder - NowTrades',
      heroSpec: {
        pill: ['Renewal reminder', 'brand'],
        h1: 'Your subscription renews soon',
        sub: 'Hi {{name}}, this is a friendly reminder that your {{planName}} subscription will renew in {{daysUntilRenewalLabel}}.',
      },
      body: [
        detailsCard(
          'Renewal details',
          rows([
            ['Plan', '{{planName}}'],
            ['Renewal date', '{{renewalDate}}'],
            ['Amount', '£{{amount}}'],
            ['Auto-renew', '{{autoRenew}}'],
          ])
        ),
        para('{{renewalMessage}}', { mb: 24 }),
        buttonBlock('{{baseUrl}}/supplier/subscription', '{{ctaText}}', { mb: 0 }),
      ].join('\n              '),
    }),

  'subscription-trial-ending': () =>
    shell({
      title: 'Your Trial is Ending Soon - NowTrades',
      heroSpec: {
        pill: ['Trial ending', 'warn'],
        h1: 'Your trial is ending soon',
        sub: 'Hi {{name}}, your {{trialDays}}-day free trial of {{planName}} ends in {{daysLeftLabel}}, on {{trialEndDate}}.',
      },
      body: [
        panel(
          'brand',
          '<strong>After your trial ends, your paid subscription will begin automatically.</strong> No action is needed if you’d like to continue.'
        ),
        detailsCard(
          'Subscription details',
          rows([
            ['Plan', '{{planName}}'],
            ['Trial ends', '{{trialEndDate}}'],
            ['Next billing', '£{{amount}}/{{billingCycle}}'],
          ])
        ),
        para('Don’t want to continue? You can cancel before {{trialEndDate}} at no charge.', {
          mb: 24,
        }),
        buttonBlock('{{baseUrl}}/dashboard/supplier', 'View dashboard', { mb: 18 }),
        `<p style="margin:0;text-align:center;font-size:14px;font-weight:600;">${link('{{baseUrl}}/supplier/subscription', 'Manage subscription &rarr;')}</p>`,
      ].join('\n              '),
    }),
};

const names = Object.keys(TEMPLATES).sort();

/** Names of committed templates that differ from what the generator would write. */
async function drift() {
  const declared = new Set(names.map(name => `${name}.html`));
  const stale = (await readdir(outDir))
    .filter(file => file.endsWith('.html') && !declared.has(file))
    .map(file => `email-templates/${file} (not declared in generator)`);
  for (const name of names) {
    const file = path.join(outDir, `${name}.html`);
    const current = await readFile(file, 'utf8').catch(() => null);
    if (current !== TEMPLATES[name]()) {
      stale.push(`email-templates/${name}.html`);
    }
  }
  return stale;
}

/** Write the templates, or with `--check` report any that have drifted. */
async function main() {
  if (process.argv.includes('--check')) {
    const stale = await drift();
    if (stale.length) {
      process.stderr.write(
        `The committed email templates differ from the generator:\n  ${stale.join('\n  ')}\n` +
          'Either re-run scripts/generate-email-templates.mjs and commit the result, or update the generator to match.\n'
      );
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`All ${names.length} email templates match the generator\n`);
    return;
  }

  await Promise.all(
    names.map(name => writeFile(path.join(outDir, `${name}.html`), TEMPLATES[name](), 'utf8'))
  );
  process.stdout.write(`Generated ${names.length} email templates\n`);
}

main().catch(error => {
  process.stderr.write(`${error.stack}\n`);
  process.exitCode = 1;
});
