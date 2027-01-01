'use strict';
const { canonicalAdminTabPath } = require('../../utils/adminLegacyRedirect');

describe('canonical legacy admin tab bookmarks', () => {
  test.each(['/admin-campaigns', '/admin-campaigns.html'])(
    'sets only canonical tab for %s',
    path => {
      expect(canonicalAdminTabPath(path, '/admin-emails', 'campaigns')).toBe(
        '/admin-emails?tab=campaigns'
      );
      expect(
        canonicalAdminTabPath(
          `${path}?tab=activity&x=1&tab=&id=case-1&%74ab=wrong`,
          '/admin-emails',
          'campaigns'
        )
      ).toBe('/admin-emails?x=1&id=case-1&tab=campaigns');
    }
  );
  test('keeps encoded values and duplicate non-tab filters semantically intact', () => {
    const path = canonicalAdminTabPath(
      '/admin-photos?tag=a&tag=b&recipient=fixture%2Btag%40example.test&tab=unknown',
      '/admin-moderation',
      'photos'
    );
    const url = new URL(path, 'http://fixture.test');
    expect(url.pathname).toBe('/admin-moderation');
    expect(url.searchParams.getAll('tab')).toEqual(['photos']);
    expect(url.searchParams.getAll('tag')).toEqual(['a', 'b']);
    expect(url.searchParams.get('recipient')).toBe('fixture+tag@example.test');
  });
});
