'use strict';

const {
  buildHomepageV2Preview,
  buildHomepageV3Preview,
  injectHomepageManagerAdminScript,
  resolvePublicTemplatePath,
} = require('../../utils/template-renderer');

describe('homepage version template routing', () => {
  test('pins V1 preview independently of live version and stored legacy preview links', () => {
    const { buildHomepageManager } = require('../../utils/homepage-manager');
    const manager = buildHomepageManager({
      homepageManager: {
        activeVersion: 'v3',
        versions: { v1: { previewPath: '/' } },
      },
    });
    expect(manager.versions.v1.previewPath).toBe('/home-v1-preview');
    expect(resolvePublicTemplatePath(manager.versions.v1.previewPath, 'v3')).toBe('/index.html');
    expect(resolvePublicTemplatePath('/home-v1-preview.html', 'v2')).toBe('/index.html');
    expect(resolvePublicTemplatePath('/', 'v3')).toBe('/home-v3.html');
  });

  test('serves the real V2 file for V2 preview and live V2 root', () => {
    expect(resolvePublicTemplatePath('/home-v2-preview', null)).toBe('/home-v2.html');
    expect(resolvePublicTemplatePath('/home-v2-preview.html', null)).toBe('/home-v2.html');
    expect(resolvePublicTemplatePath('/', 'v2')).toBe('/home-v2.html');
  });

  test('keeps V1 at index and resolves V3 to its dedicated template', () => {
    expect(resolvePublicTemplatePath('/', 'v1')).toBe('/index.html');
    expect(resolvePublicTemplatePath('/', 'v3')).toBe('/home-v3.html');
    for (const route of [
      '/home-v3',
      '/home-v3.html',
      '/home-v3-preview',
      '/home-v3-preview.html',
    ]) {
      expect(resolvePublicTemplatePath(route, null)).toBe('/home-v3.html');
    }
  });

  test('rebuilt admin homepage does not receive the legacy injected manager', () => {
    const source = [
      '<html><body>',
      '<script src="/assets/js/pages/admin-homepage-rebuild.js?v=18.4.0" defer></script>',
      '</body></html>',
    ].join('');
    const rendered = injectHomepageManagerAdminScript(source);

    expect(rendered).toContain('/assets/js/pages/admin-homepage-rebuild.js');
    expect(rendered).not.toContain('/assets/js/pages/admin-homepage-manager.js');
  });

  test('legacy admin homepage content still receives the compatibility manager', () => {
    const source = '<html><body><main id="main-content"></main></body></html>';
    const rendered = injectHomepageManagerAdminScript(source);

    expect(rendered).toContain('/assets/js/pages/admin-homepage-manager.js?v=cac4c0c878f8');
  });

  test('V2 preview does not receive V3 video assets', () => {
    const source = '<html><body class="home-v2-page"><main>V2</main></body></html>';
    const rendered = buildHomepageV2Preview(source);

    expect(rendered).not.toContain('/assets/css/home-v3-video.css');
    expect(rendered).not.toContain('/assets/js/pages/home-v3-video.js');
    expect(rendered).not.toContain('data-hv3-pexels-video');
  });

  test('V3 keeps its own template without injecting legacy hero styles or scripts', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '../../public/home-v3.html'),
      'utf8'
    );
    const rendered = buildHomepageV3Preview(source);
    expect(rendered).toContain('Find Local Trades, <em>Now.</em>');
    expect(rendered).toMatch(/nowtrades-home\.css\?v=/);
    expect(rendered).toMatch(/nowtrades-home\.js\?v=/);
    expect(rendered).not.toContain('data-hv3-pexels-video');
    expect(rendered).not.toContain('/assets/css/home-v2.css');
    expect(buildHomepageV3Preview(rendered)).toBe(rendered);
  });
});
