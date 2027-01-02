import { expect, test } from '@playwright/test';
import { cleanupBackendFixtures, createRunId, loginAs, seedBackendFixtures } from './helpers/backend-fixtures.js';

const primary = ['/start', '/suppliers', '/marketplace', '/community', '/guides'];
const more = [
  '/exchange-info',
  '/public-calendar', '/pricing', '/for-suppliers', '/#launch-section',
  '/#request-quotes', '/categories', '/locations', '/faq',
];
const menu = [...primary, ...more];
const tradePrimary = ['/suppliers', '/#request-quotes', '/#launch-section', '/marketplace'];
const tradeMenu = [...tradePrimary, ...menu.filter(path => !tradePrimary.includes(path))];
const pages = [
  '/', '/suppliers', '/for-suppliers', '/pricing', '/guides', '/articles/choosing-a-tradesperson',
  '/marketplace', '/community', '/public-calendar', '/faq', '/legal', '/auth', '/exchange-info',
];
const footerLinks = [
  '/suppliers', '/#request-quotes', '/#launch-section', '/categories', '/locations',
  '/guides', '/marketplace', '/faq', '/community', '/public-calendar', '/for-suppliers',
  '/pricing', '/contact', '/terms', '/privacy', '/legal', '/data-rights',
];
const homepageFooterLinks = [
  '/categories', '/locations', '/#request-quotes', '/guides',
  '/auth?tab=create&role=supplier', '/pricing', '/contact', '/marketplace',
  '/#about', '/community', '/faq', '/contact', '/terms', '/privacy',
  '/data-rights', '/legal#illegal-content',
];
const guestBottom = ['/#request-quotes', '/suppliers', '/categories'];
const roleBottom = {
  customer: { publicLinks: ['/start', '/suppliers', '/guides'], dashboard: '/dashboard/customer' },
  supplier: { publicLinks: ['/dashboard/supplier#sdh-enquiries', '/suppliers', '/categories'], dashboard: '/dashboard/supplier' },
  admin: { publicLinks: guestBottom, dashboard: '/admin' },
};

function paths(locator) {
  return locator.evaluateAll(links => links.map(link => link.getAttribute('href')));
}

function footer(page) {
  return page.locator('footer[data-nowtrades-footer]');
}

function bottomNav(page) {
  return page.locator('.ef-bottom-nav');
}

async function arrange(page, context, baseURL, width) {
  await page.setViewportSize({ width, height: 880 });
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route(url => url.origin !== new URL(baseURL).origin, route => route.abort());
}

async function openPage(page, path) {
  const response = await page.goto(path);
  expect(response?.status()).toBe(200);
  expect(response.headers()['x-nowtrades-fixture-fallback']).toBeUndefined();
  expect(new URL(page.url()).pathname).toBe(path);
}

async function expectNoOverflow(page) {
  const { width, content } = await page.evaluate(() => ({
    width: window.innerWidth,
    content: document.documentElement.scrollWidth,
  }));
  expect(content).toBeLessThanOrEqual(width + 1);
}

for (const width of [320, 390, 768, 1440]) {
  test('guests can log in directly from the header at ' + width + ' pixels', async ({
    page, context, baseURL,
  }) => {
    await arrange(page, context, baseURL, width);
    await openPage(page, '/');
    const header = page.getByRole('banner');
    const login = header.getByRole('link', { name: 'Log in', exact: true });
    await expect(login).toHaveCount(1);
    await expect(login).toBeInViewport();
    await expect(login).toHaveAttribute('href', '/auth');
    const box = await login.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    const brand = await header.locator('.ef-brand').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(brand.x + brand.width - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await Promise.all([
      page.waitForURL(new URL('/auth', baseURL).href, { waitUntil: 'domcontentloaded' }),
      login.click(),
    ]);
    await expect(page.getByRole('tabpanel', { name: 'Log in', exact: true })).toBeVisible();
  });
}

test('desktop menus keep every destination and the footer order stays consistent', async ({
  page, context, baseURL,
}) => {
  await arrange(page, context, baseURL, 1440);
  let firstFooter = null;
  for (const path of pages) {
    await openPage(page, path);
    const desktop = page.getByRole('navigation', { name: 'Main navigation' });
    const disclosure = desktop.locator('.ef-nav-more');
    const trigger = disclosure.locator('summary');
    await expect(desktop).toBeVisible();
    await expect(trigger).toHaveText('More');
    const tradePage = path === '/' || path === '/suppliers';
    expect(await paths(desktop.locator('a[href]:visible'))).toEqual(tradePage ? tradePrimary : primary);
    await trigger.click();
    await expect(disclosure).toHaveAttribute('open', '');
    expect(await paths(desktop.locator('a[href]:visible'))).toEqual(tradePage ? tradeMenu : menu);
    await disclosure.getByRole('link', { name: 'Pricing', exact: true }).focus();
    await page.keyboard.press('Escape');
    await expect(disclosure).not.toHaveAttribute('open', '');
    await expect(trigger).toBeFocused();

    const sharedFooter = footer(page);
    await expect(sharedFooter).toHaveCount(1);
    const groups = path === '/'
      ? ['Find a trade', 'For tradespeople', 'NowTrades', 'Legal & safety']
      : ['For homeowners', 'For tradespeople', 'About NowTrades'];
    for (const heading of groups) {
      await expect(sharedFooter.getByRole('heading', { name: heading })).toBeVisible();
    }
    const foundFooter = await paths(sharedFooter.locator('a[href]:visible'));
    expect(foundFooter).toEqual(expect.arrayContaining(path === '/' ? homepageFooterLinks : footerLinks));
    expect(foundFooter).toContain('#top');
    if (path === '/') {
      expect(await paths(sharedFooter.locator('nav a[href]:visible'))).toEqual(homepageFooterLinks);
    } else {
      if (!firstFooter) firstFooter = foundFooter;
      expect(foundFooter).toEqual(firstFooter);
    }
    await expect(sharedFooter.getByRole('button', { name: 'Cookie preferences' })).toBeVisible();
    await expectNoOverflow(page);
  }
});

test('only the destination actually viewed is current, including same-page fragments and back', async ({
  page, context, baseURL,
}) => {
  await arrange(page, context, baseURL, 1440);
  await openPage(page, '/');
  const desktop = page.getByRole('navigation', { name: 'Main navigation' });
  const disclosure = desktop.locator('.ef-nav-more');
  await expect(desktop.locator('[aria-current]')).toHaveCount(0);

  for (const hash of ['#request-quotes', '#launch-section']) {
    await desktop.locator('a[href="/' + hash + '"]').click();
    await expect(page).toHaveURL(url => url.hash === hash);
    const current = desktop.locator('[aria-current]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAttribute('href', '/' + hash);
    await expect(current).toHaveAttribute('aria-current', 'location');
  }
  await page.goBack();
  await expect(page).toHaveURL(url => url.hash === '#request-quotes');
  await expect(desktop.locator('[aria-current]')).toHaveAttribute('href', '/#request-quotes');
  await page.goBack();
  await expect(page).toHaveURL(url => !url.hash && url.pathname === '/');
  await expect(desktop.locator('[aria-current]')).toHaveCount(0);

  if (!(await disclosure.evaluate(el => el.open))) await disclosure.locator('summary').click();
  await disclosure.getByRole('link', { name: 'Pricing', exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === '/pricing');
  const currentPage = desktop.locator('[aria-current]');
  await expect(currentPage).toHaveCount(1);
  await expect(currentPage).toHaveAttribute('href', '/pricing');
  await expect(currentPage).toHaveAttribute('aria-current', 'page');
});

for (const width of [320, 390, 768]) {
  test('narrow menu and footer remain usable at ' + width + ' pixels', async ({ page, context, baseURL }) => {
    await arrange(page, context, baseURL, width);
    for (const path of ['/', '/for-suppliers', '/pricing', '/legal']) {
      await openPage(page, path);
      await expect(page.locator('.ef-header-actions #ef-auth-link')).toBeInViewport();
      const launcher = width < 768 ? page.locator('#ef-bottom-menu') : page.locator('#ef-mobile-toggle');
      await expect(launcher).toBeVisible();
      await expect(page.locator('.ef-nav-desktop')).toBeHidden();
      const rail = bottomNav(page);
      if (width < 768) {
        await expect(rail).toBeVisible();
        expect(await paths(rail.locator('a.ef-bottom-link:visible'))).toEqual(guestBottom);
      } else {
        await expect(rail).toBeHidden();
      }
      await launcher.click();
      await expect(launcher).toHaveAttribute('aria-expanded', 'true');
      const drawer = page.locator('.ef-mobile-nav');
      await expect(drawer).toBeVisible();
      const visibleDrawerLinks = drawer.locator('a[href]:visible');
      const firstLink = visibleDrawerLinks.first();
      const lastFocusableLink = visibleDrawerLinks.last();
      await expect(firstLink).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(lastFocusableLink).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(firstLink).toBeFocused();
      const drawerPaths = await paths(visibleDrawerLinks);
      expect(drawerPaths.filter(href => menu.includes(href))).toEqual(menu);
      const lastLink = drawer.locator('a[href="/faq"]');
      await lastLink.scrollIntoViewIfNeeded();
      await expect(lastLink).toBeInViewport();
      await expectNoOverflow(page);
      await page.keyboard.press('Escape');
      await expect(launcher).toHaveAttribute('aria-expanded', 'false');
      await expect(launcher).toBeFocused();
      if (path === '/' && width <= 720) {
        await footer(page).getByRole('button', { name: 'For tradespeople' }).click();
      }
      const footerPricing = footer(page).getByRole('link', {
        name: path === '/' ? 'Membership & pricing' : 'Pricing', exact: true,
      });
      await footerPricing.scrollIntoViewIfNeeded();
      await expect(footerPricing).toBeInViewport();
      await expectNoOverflow(page);
    }
    await footer(page).getByRole('link', { name: 'Pricing', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === '/pricing');
  });
}

test('drawer and compact rail agree on the active mobile homepage fragment', async ({ page, context, baseURL }) => {
  await arrange(page, context, baseURL, 390);
  await openPage(page, '/');
  const rail = bottomNav(page);
  const drawer = page.locator('.ef-mobile-nav');
  await expect(rail.locator('[aria-current]')).toHaveCount(0);
  await rail.locator('a[href="/#request-quotes"]').click();
  await expect(page).toHaveURL(url => url.hash === '#request-quotes');
  await expect(rail.locator('[aria-current]')).toHaveCount(1);
  await expect(rail.locator('[aria-current="location"]')).toHaveAttribute('href', '/#request-quotes');
  await page.locator('#ef-bottom-menu').click();
  await expect(drawer.locator('[aria-current="location"]')).toHaveAttribute('href', '/#request-quotes');
  await drawer.locator('a[href="/#launch-section"]').click();
  await expect(page).toHaveURL(url => url.hash === '#launch-section');
  await expect(page.locator('#ef-bottom-menu')).toHaveAttribute('aria-expanded', 'false');
  await expect(rail.locator('[aria-current]')).toHaveCount(0);
  await page.goBack();
  await expect(rail.locator('[aria-current="location"]')).toHaveAttribute('href', '/#request-quotes');
});

test.describe('markup before JavaScript loads', () => {
  test.use({ javaScriptEnabled: false });
  test('public More disclosure remains native and footer links are server-visible', async ({ page, context, baseURL }) => {
    await arrange(page, context, baseURL, 1440);
    for (const path of ['/', '/suppliers', '/faq']) {
      await openPage(page, path);
      const desktop = page.getByRole('navigation', { name: 'Main navigation' });
      const tradePage = path === '/' || path === '/suppliers';
      expect(await paths(desktop.locator('a[href]:visible'))).toEqual(tradePage ? tradePrimary : primary);
      await desktop.locator('.ef-nav-more > summary').click();
      expect(await paths(desktop.locator('a[href]:visible'))).toEqual(tradePage ? tradeMenu : menu);
      expect(await paths(footer(page).locator('a[href]:visible'))).toEqual(expect.arrayContaining(path === '/' ? homepageFooterLinks : footerLinks));
    }
  });
});

for (const role of Object.keys(roleBottom)) {
  test('the compact rail keeps the ' + role + ' shortcuts on ordinary public pages @backend', async ({
    page, context, baseURL, request,
  }) => {
    test.skip(process.env.E2E_MODE !== 'full', 'Requires disposable authenticated fixtures');
    const runId = createRunId('nav-parity-' + role);
    try {
      const fixtures = await seedBackendFixtures(request, runId);
      await arrange(page, context, baseURL, 390);
      await loginAs(page, fixtures.users[role]);
      const expected = roleBottom[role];
      for (const path of ['/', '/pricing']) {
        await openPage(page, path);
        await expect(page.locator('.ef-header-actions #ef-auth-link')).toBeHidden();
        const rail = bottomNav(page);
        await expect(rail).toBeVisible();
        await expect(rail.locator('a.ef-bottom-link:visible')).toHaveCount(expected.publicLinks.length + 1);
        const railPaths = await paths(rail.locator('a.ef-bottom-link:visible'));
        expect(railPaths).toEqual([...expected.publicLinks, expected.dashboard]);
        await expect(rail.locator('#ef-bottom-menu')).toBeVisible();
        await expectNoOverflow(page);
      }
    } finally {
      await cleanupBackendFixtures(request, runId);
    }
  });
}

test('the real missing-page response preserves its status and normal visitor navigation @backend', async ({
  page,
  context,
  baseURL,
}) => {
  test.skip(process.env.E2E_MODE !== 'full', 'Requires the actual Express error route');
  await arrange(page, context, baseURL, 390);
  const missingPath = '/nowtrades-nav-does-not-exist';
  const missing = await page.goto(missingPath);
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(footer(page)).toHaveCount(1);
  await page.locator('#ef-bottom-menu').click();
  const drawer = page.locator('.ef-mobile-nav');
  expect((await paths(drawer.locator('a[href]:visible'))).filter(path => menu.includes(path))).toEqual(menu);
  await drawer.getByRole('link', { name: 'Pricing', exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === '/pricing');
});

test('optional newsletter stays in the NowTrades palette on hover and keyboard focus', async ({
  page, context, baseURL,
}) => {
  await arrange(page, context, baseURL, 1440);
  await openPage(page, '/about');
  const newsletter = page.getByRole('region', { name: 'Stay Updated newsletter signup' });
  const input = newsletter.getByRole('textbox', { name: 'Email address' });
  const subscribe = newsletter.getByRole('button', { name: 'Subscribe' });

  await expect(input).toBeVisible();
  await expect(newsletter.locator('.ef-nl-input-wrap')).toHaveCSS('border-top-color', 'rgb(138, 121, 94)');
  await expect(subscribe).toHaveCSS('background-color', 'rgb(255, 176, 32)');
  await expect(subscribe).toHaveCSS('color', 'rgb(16, 40, 58)');
  expect(await input.evaluate(el => getComputedStyle(el, '::placeholder').color))
    .toBe('rgb(82, 103, 121)');
  await subscribe.hover();
  await expect(subscribe).toHaveCSS('background-color', 'rgb(233, 156, 37)');

  await input.focus();
  await expect(newsletter.locator('.ef-nl-input-wrap')).toHaveCSS('outline-color', 'rgb(165, 100, 0)');
  await expect(newsletter.locator('.ef-nl-input-wrap')).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Tab');
  await expect(subscribe).toBeFocused();
  await expect(subscribe).toHaveCSS('outline-style', 'solid');
  await expect(subscribe).toHaveCSS('outline-color', 'rgb(165, 100, 0)');

  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const maxTransitionSeconds = await subscribe.evaluate(el => Math.max(
    ...getComputedStyle(el).transitionDuration.split(',').map(duration => Number.parseFloat(duration)),
  ));
  expect(maxTransitionSeconds).toBeLessThan(0.001);
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeInViewport();
  await expect(subscribe).toBeInViewport();
  await expectNoOverflow(page);
});

for (const width of [320, 390, 768]) {
  test(`footer text and email field reflow at ${width}px and 200% text @backend`, async ({ page, context, baseURL }) => {
    await arrange(page, context, baseURL, width);
    // The directory exposed a zero-width newsletter input at tablet size.
    await openPage(page, width === 768 ? '/suppliers' : '/pricing');
    const shared = footer(page);
    const newsletter = page.locator('.nt-site-newsletter');
    await expect(newsletter.getByRole('textbox', { name: 'Email address' })).toBeVisible();
    for (const scale of [1, 2]) {
      if (scale === 2) {
        const immediate = await page.evaluate(() => {
          const root = document.documentElement;
          const subscribe = document.querySelector('.nt-site-newsletter .ef-nl-btn');
          const before = parseFloat(getComputedStyle(subscribe).fontSize);
          root.style.setProperty('font-size', (parseFloat(getComputedStyle(root).fontSize) * 2) + 'px', 'important');
          const style = getComputedStyle(subscribe);
          return {
            before,
            root: parseFloat(getComputedStyle(root).fontSize),
            font: parseFloat(style.fontSize),
            properties: style.transitionProperty.split(',').map(property => property.trim()),
          };
        });
        // Text scaling must not be delayed by the global visual transition.
        expect(immediate.font).toBeGreaterThan(immediate.before);
        expect(immediate.font).toBeGreaterThanOrEqual(immediate.root);
        expect(immediate.properties).not.toContain('all');
        expect(immediate.properties).not.toContain('font-size');
      }
      const expectedColumns = width === 768 ? (scale === 1 ? 4 : 2) : (scale === 1 ? 2 : 1);
      await expect
        .poll(() => shared.locator('.nt-site-footer-inner').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length))
        .toBe(expectedColumns);
      for (const item of await shared.locator('nav h2, nav a, .nt-site-footer-meta a, button[data-cookie-prefs]').all()) {
        const layout = await item.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = [...range.getClientRects()];
          return {
            text: node.textContent.trim(),
            left: Math.min(...rects.map(rect => rect.left)),
            right: Math.max(...rects.map(rect => rect.right)),
            frame: node.getBoundingClientRect().toJSON(),
          };
        });
        expect(layout.left, layout.text).toBeGreaterThanOrEqual(0);
        expect(layout.right, layout.text).toBeLessThanOrEqual(width + 1);
        if (await item.evaluate(node => node.matches('a, button'))) {
          expect(layout.frame.height, layout.text).toBeGreaterThanOrEqual(44);
        }
      }
      const email = newsletter.getByRole('textbox', { name: 'Email address' });
      if (scale === 2) {
        const rootSize = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
        expect(await email.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(rootSize);
        expect(await newsletter.getByRole('button', { name: 'Subscribe', exact: true }).evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(rootSize);
      }
      const input = await email.evaluate(node => {
        const css = getComputedStyle(node);
        const canvas = document.createElement('canvas').getContext('2d');
        canvas.font = css.font;
        return { text: canvas.measureText(node.placeholder).width, available: node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight), left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right };
      });
      expect(input.left).toBeGreaterThanOrEqual(0);
      expect(input.right).toBeLessThanOrEqual(width);
      expect(input.text).toBeLessThanOrEqual(input.available);
      for (const text of await newsletter.locator('.ef-nl-copy h2, .ef-nl-copy p, .ef-nl-note').all()) {
        const bounds = await text.evaluate(node => {
          const r = document.createRange();
          r.selectNodeContents(node);
          const rects = [...r.getClientRects()];
          return { left: Math.min(...rects.map(rect => rect.left)), right: Math.max(...rects.map(rect => rect.right)) };
        });
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(width + 1);
      }
      const subscribe = newsletter.getByRole('button', { name: 'Subscribe', exact: true });
      const b = await subscribe.boundingBox();
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x+b.width).toBeLessThanOrEqual(width);
      expect(b.height).toBeGreaterThanOrEqual(44);
    }
  });
}
