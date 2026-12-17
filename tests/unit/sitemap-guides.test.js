'use strict';

jest.mock('../../db-unified', () => ({
  read: jest.fn(async collection => {
    if (collection === 'users') {
      return [{ id: 'fixture-owner' }];
    }
    if (collection === 'public_calendar_events') {
      return [
        {
          id: 'pce_test&show',
          title: 'Trade demonstration day',
          status: 'published',
          startDate: '2035-04-18T08:00:00Z',
          endDate: '2035-04-18T11:00:00Z',
          updatedAt: '2026-02-30',
          createdAt: '2026-02-20',
        },
      ];
    }
    if (collection === 'suppliers') {
      return [
        {
          id: 'supplier&one',
          approved: true,
          name: 'Supplier & One',
          category: 'Plumbing',
          ownerUserId: 'fixture-owner',
          location: 'Cardiff',
          description_short:
            'Domestic plumbing, heating, installations and repair work across South Wales.',
          updatedAt: '2026-04-10T00:00:00.000Z',
        },
      ];
    }
    if (collection === 'packages') {
      return [
        {
          id: 'pkg&one',
          supplierId: 'supplier&one',
          approved: true,
          title: 'Photo & Video',
          slug: 'photo-and-video',
          description:
            'A standard plumbing inspection and written repair estimate covering leaks, drains and fittings.',
          updatedAt: '2026-04-11T00:00:00.000Z',
        },
      ];
    }
    return [];
  }),
}));

jest.mock('../../utils/logger', () => ({
  error: jest.fn(),
}));

const guides = require('../../public/assets/data/guides.json');
const { buildPublicSupplierSlug } = require('../../services/publicSupplierSeo.service');
const { generateSitemap, loadGuideEntries, xmlEscape } = require('../../sitemap');

const sitemapSupplier = {
  id: 'supplier&one',
  approved: true,
  name: 'Supplier & One',
  updatedAt: '2026-04-10T00:00:00.000Z',
};

describe('dynamic sitemap guide mop-up', () => {
  test('loadGuideEntries mirrors guide lastUpdated metadata', () => {
    const entries = loadGuideEntries();
    expect(entries).toHaveLength(guides.length);
    expect(entries[0]).toEqual({
      slug: guides[0].href.replace('/articles/', ''),
      lastmod: guides[0].lastUpdated || guides[0].publishedDate,
    });
  });

  test('generateSitemap escapes dynamic URL values and uses genuine lastmod dates', async () => {
    const xml = await generateSitemap('https://nowtrades.com/');
    expect(xml).toContain('<loc>https://nowtrades.com/articles/choosing-a-tradesperson</loc>');
    expect(xml).toContain(`<lastmod>${new Date(guides[0].lastUpdated).toISOString()}</lastmod>`);
    expect(xml).toContain(
      `<loc>https://nowtrades.com/supplier/${buildPublicSupplierSlug(sitemapSupplier)}</loc>`
    );
    expect(xml).toContain('<loc>https://nowtrades.com/package/photo-and-video</loc>');
    expect(xml).toContain(
      '<loc>https://nowtrades.com/events/trade-demonstration-day-est&amp;show</loc>'
    );
    expect(xml).toContain('<lastmod>2026-02-20T00:00:00.000Z</lastmod>');
    expect(xml).not.toContain('<lastmod>2026-03-02T');
    expect(xml).not.toContain('/articles/wedding-venue-selection-guide');
    expect(xml).not.toContain('/package.html?');
    expect(xml).not.toContain('<priority>');
    expect(xml).not.toContain('<changefreq>');
  });

  test('xmlEscape protects sitemap XML text nodes', () => {
    expect(xmlEscape('https://example.test/a?x=1&name="wed"')).toBe(
      'https://example.test/a?x=1&amp;name=&quot;wed&quot;'
    );
  });
});
