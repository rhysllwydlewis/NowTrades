import { test, expect } from '@playwright/test';

/**
 * SEO Canonicals E2E Tests
 *
 * Tests that all public pages have:
 * - <link rel="canonical"> tag
 * - <meta property="og:url"> tag
 * - Both tags must match and use the correct canonical URL
 */

test.describe('SEO Canonicals', () => {
  const publicPages = [
    { path: '/', canonical: 'https://nowtrades.com/' },
    { path: '/guides', canonical: 'https://nowtrades.com/guides' },
    { path: '/suppliers', canonical: 'https://nowtrades.com/suppliers' },
    { path: '/marketplace', canonical: 'https://nowtrades.com/marketplace' },
    { path: '/pricing', canonical: 'https://nowtrades.com/pricing' },
    { path: '/start', canonical: 'https://nowtrades.com/start' },
    { path: '/for-suppliers', canonical: 'https://nowtrades.com/for-suppliers' },
    { path: '/faq', canonical: 'https://nowtrades.com/faq' },
    { path: '/contact', canonical: 'https://nowtrades.com/contact' },
    { path: '/privacy', canonical: 'https://nowtrades.com/privacy' },
    { path: '/terms', canonical: 'https://nowtrades.com/terms' },
  ];

  const articlePages = [
    'wedding-venue-selection-guide',
    'wedding-catering-trends-2024',
    'perfect-wedding-day-timeline-guide',
    'event-photography-complete-guide',
    'event-budget-management-guide',
    'sustainable-event-planning-guide',
    'corporate-event-planning-guide',
    'birthday-party-planning-guide',
  ].map(slug => ({
    path: `/articles/${slug}`,
    canonical: `https://nowtrades.com/articles/${slug}`,
  }));

  const allPages = [...publicPages, ...articlePages];

  for (const page of allPages) {
    test(`${page.path} should have canonical tag`, async ({ page: browserPage }) => {
      await browserPage.goto(page.path);

      // Check for canonical link tag
      const canonicalLink = browserPage.locator('link[rel="canonical"]');
      await expect(canonicalLink).toBeAttached();

      // Verify canonical URL
      const canonicalHref = await canonicalLink.getAttribute('href');
      expect(canonicalHref).toBe(page.canonical);
    });

    test(`${page.path} should have og:url meta tag`, async ({ page: browserPage }) => {
      await browserPage.goto(page.path);

      // Check for og:url meta tag
      const ogUrl = browserPage.locator('meta[property="og:url"]');
      await expect(ogUrl).toBeAttached();

      // Verify og:url matches canonical
      const ogUrlContent = await ogUrl.getAttribute('content');
      expect(ogUrlContent).toBe(page.canonical);
    });

    test(`${page.path} canonical and og:url should match`, async ({ page: browserPage }) => {
      await browserPage.goto(page.path);

      // Get both values
      const canonicalHref = await browserPage.locator('link[rel="canonical"]').getAttribute('href');
      const ogUrlContent = await browserPage
        .locator('meta[property="og:url"]')
        .getAttribute('content');

      // They must match exactly
      expect(canonicalHref).toBe(ogUrlContent);
      expect(canonicalHref).toBe(page.canonical);
    });
  }

  // Canonical URL redirect tests
  // These verify that non-canonical URLs (with .html) redirect to canonical versions
  const redirectTests = [
    { from: '/marketplace.html', to: '/marketplace', urlMatcher: '/marketplace.html' },
    { from: '/suppliers.html', to: '/suppliers', urlMatcher: '/suppliers.html' },
    { from: '/index.html', to: '/', urlMatcher: '/index.html' },
  ];

  for (const redirect of redirectTests) {
    test(`${redirect.from} should redirect to ${redirect.to}`, async ({ page }) => {
      // Track the initial redirect response
      let redirectStatus = null;
      page.on('response', response => {
        if (response.url().includes(redirect.urlMatcher)) {
          redirectStatus = response.status();
        }
      });

      await page.goto(redirect.from);

      // Should get a redirect response (301) - captured before following
      expect(redirectStatus).toBe(301);

      // Should end up at the canonical URL
      const finalUrl = page.url();
      if (redirect.to === '/') {
        expect(finalUrl.endsWith('/') || finalUrl === page.context()._options.baseURL).toBe(true);
      } else {
        expect(finalUrl).toContain(redirect.to);
      }
    });
  }
});
