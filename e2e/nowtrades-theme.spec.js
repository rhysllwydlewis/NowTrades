import { test, expect } from '@playwright/test';
import {
  cleanupBackendFixtures,
  createRunId,
  loginAs,
  seedBackendFixtures,
} from './helpers/backend-fixtures.js';

const NAVY = [16, 40, 58];
const GOLD = [255, 176, 32];
const HERO_CANVAS = [4, 27, 45];
const LINK = [147, 73, 0];

// Representative route inventory; the checks below prove only the selected
// painted roles, widths and interactions, not every page or state.
const publicSurfaces = [
  ['/start', '#nt-save-project', 'primary'],
  ['/auth', '#login-form button[type="submit"]', 'primary'],
  ['/public-calendar', '#pc-filter-btn', 'primary'],
  ['/guides', '.guide-card__cta', 'link'],
  ['/community', '.efc-searchbtn', 'primary'],
];
const privateSurfaces = [
  ['customer', '/dashboard/customer', '#nt-project-tools', 'ink'],
  ['supplier', '/dashboard/supplier', '#calendar-heading', 'ink'],
  ['customer', '/settings', '#profile-save-btn', 'primary'],
  ['admin', '/admin', '#adhPrimary', 'primary'],
];

function luminance(color) {
  const weights = [0.2126, 0.7152, 0.0722];
  return color.reduce((total, byte, index) => {
    const value = byte / 255;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return total + linear * weights[index];
  }, 0);
}

function contrast(a, b) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function paintedStyle(locator) {
  return locator.evaluate(element => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = value => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const overlay = (top, below) => {
      const fraction = top[3] / 255;
      return below.map((value, index) => top[index] * fraction + value * (1 - fraction));
    };
    const layers = start => {
      const colours = [];
      let hasImage = false;
      for (let item = start; item; item = item.parentElement) {
        const style = getComputedStyle(item);
        const background = rgba(style.backgroundColor);
        colours.push(background);
        hasImage ||= style.backgroundImage !== 'none';
        if (background[3] === 255) {
          break;
        }
      }
      return {
        rgb: colours.reduceRight((below, top) => overlay(top, below), [255, 255, 255]),
        hasImage,
      };
    };
    const style = getComputedStyle(element);
    const inside = layers(element);
    const outside = layers(element.parentElement);
    return {
      text: overlay(rgba(style.color), inside.rgb),
      background: inside.rgb,
      hasImage: inside.hasImage,
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      outline: overlay(rgba(style.outlineColor), outside.rgb),
      surroundings: outside.rgb,
    };
  });
}

async function checkPaint(locator, role, label) {
  await expect(locator, label).toBeVisible();
  const { text, background, hasImage } = await paintedStyle(locator);
  const ink = role === 'hero' ? [6, 29, 47] : NAVY;
  expect(text, label + ' foreground').toEqual(role === 'link' ? LINK : ink);
  if (role === 'hero') {
    expect(background, label + ' search surface').toEqual([255, 176, 13]);
  }
  if (role === 'primary') {
    expect(background, label + ' primary surface').toEqual(GOLD);
  }
  // Exact conformance on image/gradient backdrops requires a separate pixel
  // or manual audit; this test proves contrast only for solid backgrounds.
  if (!hasImage) {
    expect(contrast(text, background), label + ' text contrast').toBeGreaterThanOrEqual(4.5);
  }
}

async function setup(page, context, baseURL, width) {
  const origin = new URL(baseURL).origin;
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: origin }]);
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route(
    url => url.origin !== origin,
    route => route.abort()
  );
}

async function visit(page, route) {
  const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
  expect(response?.ok(), route + ' HTTP').toBe(true);
  expect(new URL(page.url()).pathname, route + ' unexpectedly redirected').toBe(route);
  await expect(page.getByRole('main').first(), route + ' main landmark').toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow, route + ' horizontal overflow').toBeLessThanOrEqual(4);
}

test.describe('NowTrades representative public theme', () => {
  test.skip(process.env.E2E_MODE === 'full', 'Public theme matrix uses the static fixture server');

  for (const width of [320, 768, 1440]) {
    test(`homepage reference roles at ${width}px`, async ({ page, context, baseURL }) => {
      await setup(page, context, baseURL, width);
      await visit(page, '/');
      await checkPaint(page.locator('#nt-search button[type="submit"]'), 'hero', 'Home search');
      await checkPaint(page.locator('#trade-categories .nt-text-link'), 'ink', 'Home browse link');
      const hero = await paintedStyle(page.locator('.nt-hero'));
      expect(hero.background, 'Home hero canvas').toEqual(HERO_CANVAS);
    });

    for (const [route, selector, role] of publicSurfaces) {
      test(`${route} public theme at ${width}px`, async ({ page, context, baseURL }) => {
        await setup(page, context, baseURL, width);
        await visit(page, route);
        await checkPaint(page.locator(selector).first(), role, route);
        if (route === '/community') {
          const start = page.getByRole('link', { name: 'Start a discussion', exact: true });
          await checkPaint(start, 'primary', 'Community start a discussion');
          await expect(start).toHaveAttribute('href', '/community/new');
        }
      });
    }
  }

  test('marketplace uses the homepage primary treatment on desktop filter search', async ({
    page,
    context,
    baseURL,
  }) => {
    await setup(page, context, baseURL, 1440);
    await visit(page, '/marketplace');
    await checkPaint(page.locator('#marketplace-search-btn'), 'primary', 'Marketplace search');
  });

  for (const width of [375, 430, 1024, 1280, 1920]) {
    test(`homepage and marketplace navigation at ${width}px`, async ({
      page,
      context,
      baseURL,
    }) => {
      await setup(page, context, baseURL, width);
      for (const route of ['/', '/marketplace']) {
        await visit(page, route);
        const openMenu = page.getByRole('button', { name: /^(Open|Toggle) menu$/i }).first();
        const desktopNavigation = page.getByRole('navigation', { name: 'Main navigation' });
        if (await openMenu.isVisible()) {
          const toggle = page.locator('#' + (await openMenu.getAttribute('id')));
          await toggle.focus();
          await page.keyboard.press('Enter');
          await expect(toggle).toHaveAttribute('aria-expanded', 'true');
          const mobileNavigation = page.getByRole('navigation', { name: 'Primary navigation' });
          await expect(
            mobileNavigation.getByRole('link', { name: 'Find Trades', exact: true })
          ).toHaveAttribute('href', '/suppliers');
          await page.keyboard.press('Escape');
          await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        } else {
          const directory = desktopNavigation.getByRole('link', {
            name: 'Find Trades',
            exact: true,
          });
          await expect(directory).toBeVisible();
          await expect(directory).toHaveAttribute('href', '/suppliers');
        }
      }
    });
  }

  test('homepage search has a visible keyboard focus ring and submits to the directory', async ({
    page,
    context,
    baseURL,
  }) => {
    await setup(page, context, baseURL, 390);
    await visit(page, '/');
    await page.locator('#nt-category').selectOption('Plumbing');
    await page.locator('#nt-location').fill('CF10 1AA');
    const submit = page.locator('#nt-search button[type="submit"]');
    await page.locator('#nt-location').focus();
    await page.keyboard.press('Tab');
    await expect(submit).toBeFocused();
    const style = await paintedStyle(submit);
    expect(style.outlineStyle).not.toBe('none');
    expect(style.outlineWidth).toBeGreaterThanOrEqual(2);
    expect(contrast(style.outline, style.surroundings)).toBeGreaterThanOrEqual(3);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/suppliers\?/);
    expect(new URL(page.url()).searchParams.get('category')).toBe('Plumbing');
  });
});

test.describe('NowTrades representative authenticated theme @backend', () => {
  test.skip(process.env.E2E_MODE !== 'full', 'Uses disposable backend accounts');
  const runId = createRunId('nt-theme');
  let fixtures = null;
  test.beforeAll(async ({ request }) => {
    fixtures = await seedBackendFixtures(request, runId);
  });
  test.afterAll(async ({ request }) => {
    await cleanupBackendFixtures(request, runId);
  });

  for (const [role, route, selector, paint] of privateSurfaces) {
    for (const width of [390, 1440]) {
      test(`${role} ${route} theme at ${width}px`, async ({ page, context, baseURL }) => {
        await setup(page, context, baseURL, width);
        const user = fixtures.users[role];
        await loginAs(page, user);
        const me = await page.request.get('/api/v1/auth/me');
        expect((await me.json()).user).toMatchObject({ id: user.id, role });
        await visit(page, route);
        await checkPaint(page.locator(selector), paint, role + ' ' + route);
        if (route === '/settings' && width === 390) {
          // Only the disposable customer fixture is changed. A real save
          // must retain accessible green success feedback, not blanket amber.
          await expect(page.locator('#profile-email')).toHaveValue(user.email);
          const notifications = page.getByRole('switch', { name: /Email notifications/i });
          const next = !(await notifications.isChecked());
          await notifications.setChecked(next);
          const saved = page.waitForResponse(
            response =>
              new URL(response.url()).pathname === '/api/me/settings' &&
              response.request().method() === 'POST'
          );
          await page.getByRole('button', { name: 'Save preferences' }).click();
          expect((await saved).ok()).toBe(true);
          const status = page.locator('#settings-status');
          await expect(status).toHaveText('Preferences saved');
          await expect(status).toHaveAttribute('data-state', 'success');
          const confirmation = await paintedStyle(status);
          const [r, g, b] = confirmation.text;
          expect(g).toBeGreaterThan(Math.max(r, b));
          expect(contrast(confirmation.text, confirmation.background)).toBeGreaterThanOrEqual(4.5);
          const readback = await page.request.get('/api/me/settings');
          expect((await readback.json()).notify).toBe(next);
        }
        if (route === '/dashboard/supplier' && width < 768) {
          const summary = page.locator('#availability-calendar summary');
          await expect(summary).toHaveText('Show calendar');
          await summary.focus();
          await page.keyboard.press('Enter');
          await expect(summary).toHaveText('Hide calendar');
          await expect(summary.locator('..')).toHaveAttribute('open', '');
        } else if (route === '/dashboard/supplier') {
          await expect(page.locator('#availability-calendar summary')).toHaveCount(0);
          await expect(page.locator('#supplier-cal-cta')).toBeVisible();
        }
      });
    }
  }
});
