// Synchronise visitor site footers; admin console, redirects and app-only shells
// without site chrome intentionally don't gain a footer.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { applySiteFooter, SITE_FOOTER_PATTERN } from './lib/nowtrades-footer.mjs';

const publicRoot = new URL('../public/', import.meta.url);
const expanded = new Set([
  'event-detail.html',
  'partner/index.html',
  'partner/terms.html',
  'partner/media-pack.html',
  'partner/dashboard.html',
]);
const areas = ['', 'articles/', 'supplier/', 'partner/'];
// Protect known visitor shells even when a footer has accidentally been removed.
const requiredShells = new Set([
  'about.html',
  'auth.html',
  'budget.html',
  'category-directory.html',
  'category.html',
  'checkout.html',
  'community-category.html',
  'community-discussion.html',
  'community-discussions.html',
  'community-following.html',
  'community-guidelines.html',
  'community-help.html',
  'community-member.html',
  'community-new.html',
  'community-saved.html',
  'community-search.html',
  'community.html',
  'compare.html',
  'contact.html',
  'credits.html',
  'dashboard-customer.html',
  'dashboard-supplier.html',
  'data-rights.html',
  'event-detail.html',
  'faq.html',
  'for-suppliers.html',
  'forgot-password.html',
  'gallery.html',
  'guests.html',
  'guides.html',
  'home-v2.html',
  'home-v3.html',
  'index.html',
  'legal.html',
  'location.html',
  'locations.html',
  'marketplace.html',
  'my-marketplace-listings.html',
  'notifications.html',
  'package.html',
  'payment-cancel.html',
  'payment-success.html',
  'plan.html',
  'pricing.html',
  'privacy.html',
  'public-calendar.html',
  'reset-password.html',
  'settings.html',
  'start.html',
  'supplier.html',
  'suppliers.html',
  'support.html',
  'terms.html',
  'timeline.html',
  'unsubscribed-action-prompts.html',
  'verify.html',
  'supplier/marketplace-new-listing.html',
  'supplier/profile-customization.html',
  'supplier/subscription.html',
  'partner/dashboard.html',
  'partner/index.html',
  'partner/media-pack.html',
  'partner/terms.html',
]);

async function generate() {
  const check = process.argv.includes('--check');
  const stale = [];
  let counted = 0;

  for (const area of areas) {
    const names = (await readdir(new URL(area, publicRoot))).sort();
    for (const name of names) {
      if (!name.endsWith('.html') || name.startsWith('admin')) {
        continue;
      }
      const file = area + name;
      const target = new URL(file, publicRoot);
      const html = await readFile(target, 'utf8');
      const insert = expanded.has(file);
      const needsFooter = area === 'articles/' || requiredShells.has(file);
      if (!needsFooter && !insert && !SITE_FOOTER_PATTERN.test(html)) {
        continue;
      }
      counted++;
      const next = applySiteFooter(html, file, { insert });
      if (next !== html) {
        if (check) {
          stale.push(file);
        } else {
          await writeFile(target, next);
        }
      }
    }
  }

  if (stale.length > 0) {
    throw new Error(`Footer drift on: ${stale.join(', ')}. Run node scripts/generate-nowtrades-footer.mjs`);
  }
  console.log(`${counted} NowTrades visitor footers match the shared template.`);
}

generate().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
