'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const indexPath = path.join(ROOT, 'public/index.html');
const enhancementPath = path.join(ROOT, 'public/assets/js/pages/homepage-approved-lower.js');
const footerPath = path.join(ROOT, 'public/assets/js/components/eventflow-footer.js');
const stylesheetPath = path.join(ROOT, 'public/assets/css/homepage-approved-lower.css');

describe('approved homepage lower-section implementation', () => {
  const index = fs.readFileSync(indexPath, 'utf8');
  const enhancement = fs.readFileSync(enhancementPath, 'utf8');
  const footer = fs.readFileSync(footerPath, 'utf8');
  const stylesheet = fs.readFileSync(stylesheetPath, 'utf8');

  test('loads the trade homepage renderer and layout with versions', () => {
    expect(index).toMatch(/nowtrades-home[.]css[?]v=[a-f0-9]{12}/);
    expect(index).toMatch(/nowtrades-home[.]js[?]v=[a-f0-9]{12}/);
    expect(index).not.toMatch(/homepage-approved-lower.js/);
  });

  test('targets the production homepage rather than the home-v2 preview', () => {
    expect(enhancement).toContain("document.querySelector('.home-category-section')");
    expect(enhancement).toContain("document.getElementById('marketplace-preview-section')");
    expect(enhancement).toContain("document.getElementById('guides-section')");
    expect(enhancement).not.toContain('.hv2-overview');
  });

  test('renders trade categories, information, recruitment and footer routes', () => {
    for (const id of ['trade-categories', 'launch-section', 'featured-trades', 'about']) {
      expect(index).toContain(`id="${id}"`);
    }
    expect(index.match(/data-trade-category=/g)).toHaveLength(9);
    expect(index).toContain('href="/start"');
    expect(index).toContain('href="/for-suppliers"');
    const liveFooter = index.match(/<footer\b[^>]*data-nowtrades-footer[^>]*>[\s\S]+?<\/footer>/)[0];
    for (const url of [
      '/suppliers',
      '/categories',
      '/locations',
      '/faq',
      '/pricing',
      '/contact',
      '/guides',
      '/marketplace',
      '/privacy',
    ]) {
      expect(liveFooter).toContain(`href="${url}"`);
    }
    expect(liveFooter).not.toMatch(/plan amazing events/i);
  });

  test('uses live marketplace data and the published guide data source', () => {
    expect(enhancement).toContain('/api/v1/marketplace/listings?limit=12');
    expect(enhancement).toContain('/assets/data/guides.json');
    expect(enhancement).not.toContain('/articles/wedding-catering-trends-guide');
    expect(enhancement).not.toContain('/articles/event-photography-guide');
    expect(enhancement).not.toContain('images.pexels.com');
  });

  test('keeps the visual treatment scoped to the production homepage', () => {
    expect(stylesheet).toContain('body.ef-approved-lower-home');
    expect(stylesheet).toContain('.ef-approved-category-icon');
    expect(stylesheet).toContain('.ef-approved-home-footer .ef-nl-card');
  });

  test('does not introduce unsupported supplier, event or rating claims', () => {
    expect(enhancement).not.toMatch(/1,?000\+|5,?000\+|4\.9/);
  });
});
