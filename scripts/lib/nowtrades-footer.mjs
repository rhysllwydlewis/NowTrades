// Shared visitor navigation, rendered into HTML so it is available on first paint.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const publicRoot = new URL('../../public/', import.meta.url);
const content = path => readFileSync(new URL(path, publicRoot), 'utf8');

export const SITE_FOOTER = content('partials/nowtrades-footer.html').trim();
const HOME_FOOTER = content('partials/nowtrades-home-footer.html').trim();
export const SITE_FOOTER_PATTERN =
  /<footer\b(?=[^>]*(?:data-nowtrades-footer\b|class=["'](?:footer|nt-footer)["']))[^>]*>[\s\S]*?<\/footer>/i;

export function footerAsset(ref) {
  const fingerprint = createHash('sha256')
    .update(content(ref.slice(1)))
    .digest('hex')
    .slice(0, 12);
  return `${ref}?v=${fingerprint}`;
}

export const SITE_FOOTER_CSS = footerAsset('/assets/css/nowtrades-footer.css');
export const SITE_NEWSLETTER_JS = footerAsset('/assets/js/components/eventflow-footer.js');

export function applySiteFooterAssets(html) {
  const link = `<link rel="stylesheet" href="${SITE_FOOTER_CSS}">`;
  const oldLink = /<link\b[^>]*href=["']\/assets\/css\/nowtrades-footer\.css\?v=[^"']+["'][^>]*>/i;
  const output = oldLink.test(html)
    ? html.replace(oldLink, link)
    : html.replace(/<\/head>/i, `  ${link}\n</head>`);
  const withNewsletter = output.replace(
    /\/assets\/js\/components\/eventflow-footer\.js(?:\?v=[^"']+)?(?=["'])/g,
    SITE_NEWSLETTER_JS
  );
  if (withNewsletter.includes('/assets/js/cookie-consent.js')) {
    return withNewsletter;
  }
  const cookieScript = footerAsset('/assets/js/cookie-consent.js');
  return withNewsletter.replace(
    /<\/body>/i,
    `  <script src="${cookieScript}" defer></script>\n</body>`
  );
}

export function applySiteFooter(html, file, { insert = false } = {}) {
  const footer = ['index.html', 'home-v2.html', 'home-v3.html'].includes(file)
    ? HOME_FOOTER
    : SITE_FOOTER;
  if (SITE_FOOTER_PATTERN.test(html)) {
    return applySiteFooterAssets(html.replace(SITE_FOOTER_PATTERN, () => footer));
  }
  if (insert && /<\/main>/i.test(html)) {
    return applySiteFooterAssets(html.replace(/<\/main>/i, `</main>\n${footer}`));
  }
  throw new Error(`${file}: expected a site footer or approved main section`);
}
