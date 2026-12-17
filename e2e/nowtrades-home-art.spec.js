const { expect, test } = require('@playwright/test');

for (const [width, density, selected] of [
  [390, 1, [320, 320, 180, 180, 768]],
  [390, 2, [640, 640, 360, 360, 1280]],
  [1440, 1, [320, 320, 180, 180, 1280]],
  [1440, 2, [640, 640, 360, 360, 1920]],
]) {
  test(`homepage uses the right artwork at ${width}px and ${density}x`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      deviceScaleFactor: density,
      baseURL,
    });
    try {
      const page = await context.newPage();
      const stems = ['roofing', 'landscaping', 'homeowner', 'tradesperson', 'recruitment-van'];
      const names = new Set();
      page.on('response', response => {
        if (response.ok()) {
          names.add(new URL(response.url()).pathname.split('/').at(-1));
        }
      });
      await page.goto('/', { waitUntil: 'load' });
      await expect
        .poll(() => stems.every((stem, i) => names.has(`${stem}-home-${selected[i]}.webp`)))
        .toBe(true);
      for (const stem of stems) {
        expect(names.has(`${stem}.webp`)).toBe(false);
      }
    } finally {
      await context.close();
    }
  });
}
