const { expect, test } = require('@playwright/test');

for (const [width, density, van] of [
  [390, 1, 640],
  [390, 2, 1280],
  [1440, 1, 1280],
  [1440, 2, 1280],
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
      const categories = ['plumbing', 'electrical-work', 'roofing-work', 'carpentry-work'];
      await page.goto('/', { waitUntil: 'load' });
      const images = page.locator('.home-card > img, .home-van > img');
      await expect(images).toHaveCount(categories.length + 1);
      for (const [i, stem] of [...categories, 'local-work'].entries()) {
        const image = images.nth(i);
        await image.scrollIntoViewIfNeeded();
        await image.evaluate(el => el.decode());
        const expected = stem === 'local-work' ? van : 320 * density;
        expect(await image.evaluate(el => new URL(el.currentSrc).pathname))
          .toBe(`/assets/nowtrades/home/${stem}-${expected}.webp`);
      }
    } finally {
      await context.close();
    }
  });
}

for (const width of [390, 1440]) {
  test(`trade homepage choices and featured-photo fallbacks at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/v2/search/suppliers?limit=20&sortBy=rating', route =>
      route.fulfill({
        json: {
          data: {
            results: [
              {
                id: 'fixture-photo',
                name: 'Fixture Plumbing',
                category: 'Plumbing',
                approved: true,
                publicProfilePath: '/supplier/fixture-photo--0123456789abcdef',
                profilePhotoUrl: '/api/photos/fixture-photo',
              },
            ],
          },
        },
      })
    );
    await page.route('**/api/photos/fixture-photo?w=160', route =>
      route.fulfill({ status: 404, body: 'Photo unavailable' })
    );
    const loaded = page.waitForResponse(response =>
      response.url().includes('/api/photos/fixture-photo?w=160')
    );
    await page.goto('/');
    const reject = page.locator('#cookie-consent-reject');
    if (await reject.isVisible()) {
      await reject.click();
    }
    await page.locator('#featured-trades').scrollIntoViewIfNeeded();
    expect((await loaded).status()).toBe(404);
    const avatar = page.getByRole('link', { name: 'View Fixture Plumbing profile' });
    await expect(avatar).toHaveText('FP');
    await expect(avatar.locator('img')).toHaveCount(0);
    await page.getByRole('link', { name: 'See pricing' }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    await page.goto('/');
    if (width <= 720) {
      await page.getByRole('button', { name: 'Find a trade' }).click();
    }
    await page.locator('footer').getByRole('link', { name: 'Project guides', exact: true }).click();
    await expect(page).toHaveURL(/\/guides$/);
    await page.goto('/');
    await page.locator('.nt-quick-search').getByRole('link', { name: 'Plumbers' }).click();
    await expect(page).toHaveURL(/\/suppliers\?category=Plumbing$/);
  });
}

test('the configured sign-up banner can be dismissed and opens account creation', async ({
  page,
}) => {
  // A configured marketing prompt applies only to confirmed signed-out visitors.
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: null } }));
  await page.route('**/api/v1/public/signup-popup', route =>
    route.fulfill({ json: { mode: 'banner', delaySeconds: 0 } })
  );
  await page.goto('/');
  // This journey checks durable dismissal, so deliberately allow only functional
  // preferences. The separate guest-preference spec covers declining storage.
  await page.locator('#cookie-consent-manage').click();
  await page.locator('label[aria-label="Toggle functional cookies"]').click();
  await expect(page.locator('#cookie-pref-functional')).toBeChecked();
  await expect(page.locator('#cookie-pref-analytics')).not.toBeChecked();
  await expect(page.locator('#cookie-pref-marketing')).not.toBeChecked();
  await page.locator('#cookie-prefs-save').click();
  await expect.poll(() => page.evaluate(() => window.efMayKeepFunctionalStorage())).toBe(true);
  const banner = page.locator('.signup-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('ef_signup_popup_dismissed')))
    .toBe('1');
  await page.reload();
  await expect(banner).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('ef_signup_popup_dismissed'))).toBe('1');
  await page.evaluate(() => localStorage.removeItem('ef_signup_popup_dismissed'));
  await page.reload();
  await banner.getByRole('button', { name: 'Log in / create account' }).click();
  await expect(page).toHaveURL(/\/auth\?tab=create$/);
});

test('optional home controls leave area links and essential search guidance visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const heroes = page.locator('.nt-hero');
  const quick = heroes.locator('.nt-quick-search');
  const trust = page.locator('.home-trust strong').first();
  const note = page.locator('#nt-search-note');
  const area = page.locator('#trade-locations').getByRole('link', { name: 'Browse locations', exact: true });
  await expect(quick).toBeVisible();
  await expect(trust).toBeVisible();

  // Simulate the body classes emitted by the server for each independent setting.
  await page.evaluate(() => document.body.classList.remove('ef-home-quicklinks'));
  await expect(quick).toBeHidden();
  await expect(trust).toBeVisible();
  await expect(area).toBeVisible();
  await expect(note).toBeVisible();
  await expect(area).toHaveAttribute('href', '/locations');

  await page.evaluate(() => {
    document.body.classList.add('ef-home-quicklinks');
    document.body.classList.remove('ef-home-guidance');
  });
  await expect(quick).toBeVisible();
  await expect(trust).toBeHidden();
  await expect(area).toBeVisible();
  await expect(note).toBeVisible();
});

for (const width of [320, 390, 1440]) {
  test(`trade photographs and compact links at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('.home-card')).toHaveCount(4);
    const links = page.locator('.home-list a');
    await expect(links).toHaveCount(8);
    await expect(links.filter({ hasText: 'Handyman' })).toHaveAttribute('href', '/suppliers?category=Handyman');
    for (const item of await links.evaluateAll(elements =>
      elements.map(link => {
        const icon = link.querySelector('svg').getBoundingClientRect();
        const frame = link.getBoundingClientRect();
        return {
          offset: Math.abs(icon.top + icon.height / 2 - frame.top - frame.height / 2),
          trade: link.dataset.tradeCategory,
          category: new URL(link.href).searchParams.get('category'),
        };
      })
    )) {
      expect(item.offset).toBeLessThan(1);
      expect(item.category).toBe(item.trade);
    }
  });
}

for (const width of [320, 375, 390, 412, 768, 1024, 1440]) {
  test(`homepage headline and trade names fit one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('.nt-hero h1')).toHaveText('Find Local Trades, Now.');
    await expect(page.locator('#trade-categories h2')).toHaveText('Popular trades');
    await page.evaluate(() => document.fonts.ready);
    // A system-ui font differs between operating systems. Exercise both
    // the native production stack and the wider Linux fallback explicitly.
    for (const family of [null, 'DejaVu Sans, sans-serif']) {
      if (family) {
        await page.evaluate(font => {
          document.body.style.fontFamily = font;
        }, family);
        await page.evaluate(() => document.fonts.ready);
      }
      const geometry = await page.evaluate(() => {
        function measureText(element) {
          const rect = element.getBoundingClientRect();
          const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const parts = [];
          while (walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(walker.currentNode);
            parts.push(...Array.from(range.getClientRects()).filter(box => box.width > 0));
          }
          const centers = parts.map(box => box.top + box.height / 2);
          return {
            text: element.textContent.trim(),
            lines: Math.round(rect.height / lineHeight),
            oneTextLine:
              centers.length > 0 && Math.max(...centers) - Math.min(...centers) < lineHeight / 2,
            left: Math.min(...parts.map(box => box.left)),
            right: Math.max(...parts.map(box => box.right)),
          };
        }
        const headline = document.querySelector('.nt-hero h1');
        const headlineColumn = headline.parentElement.getBoundingClientRect();
        return {
          headline: {
            ...measureText(headline),
            min: headlineColumn.left,
            max: headlineColumn.right,
          },
          categories: Array.from(
            document.querySelectorAll('#trade-categories [data-trade-category]'),
            card => {
              const rect = card.getBoundingClientRect();
              const label = card.querySelector('.home-label');
              const icon = card.querySelector(':scope > svg')?.getBoundingClientRect();
              return {
                ...measureText(label),
                min: rect.left,
                max: rect.right,
                iconRight: icon?.right ?? rect.left,
                height: rect.height,
              };
            }
          ),
          lowerCtas: Array.from(document.querySelectorAll('.home-how .home-btn, .home-words .home-link'), button => ({
            ...measureText(button),
            min: button.getBoundingClientRect().left,
            max: button.getBoundingClientRect().right,
          })),
          searchHeight: document.querySelector('.nt-search').getBoundingClientRect().height,
          searchControls: Array.from(
            document.querySelectorAll('.nt-search select, .nt-search input, .nt-search button'),
            control => control.getBoundingClientRect().height
          ),
          sectionHeaderHeight: document
            .querySelector('#trade-categories .home-row')
            .getBoundingClientRect().height,
          documentWidth: document.documentElement.scrollWidth,
        };
      });
      expect(geometry.headline.lines).toBe(1);
      expect(geometry.headline.oneTextLine).toBe(true);
      expect(geometry.headline.left).toBeGreaterThanOrEqual(geometry.headline.min - 1);
      expect(geometry.headline.right).toBeLessThanOrEqual(geometry.headline.max + 1);
      expect(geometry.categories).toHaveLength(12);
      for (const card of geometry.categories) {
        expect(card.lines, card.text).toBe(1);
        expect(card.oneTextLine, card.text).toBe(true);
        expect(card.left, card.text).toBeGreaterThanOrEqual(card.iconRight - 1);
        expect(card.right, card.text).toBeLessThanOrEqual(card.max - 4);
        expect(card.height, card.text).toBeGreaterThanOrEqual(44);
      }
      expect(geometry.lowerCtas.map(cta => cta.text)).toEqual(['Request quotes', 'List your business', 'See pricing']);
      for (const cta of geometry.lowerCtas) {
        expect(cta.oneTextLine, cta.text).toBe(true);
        expect(cta.left, cta.text).toBeGreaterThanOrEqual(cta.min);
        expect(cta.right, cta.text).toBeLessThanOrEqual(cta.max);
      }
      if (width <= 412) {
        expect(geometry.searchHeight).toBeLessThanOrEqual(245);
        expect(geometry.searchControls.every(height => height >= 44)).toBe(true);
        expect(geometry.sectionHeaderHeight).toBeLessThanOrEqual(56);
      }
      expect(geometry.documentWidth).toBeLessThanOrEqual(width + 1);
    }
  });
}

for (const width of [320, 390, 768]) {
  test(`home hero and categories remain readable at 200% text size and ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const reject = page.locator('#cookie-consent-reject');
    await reject.waitFor({ state: 'visible', timeout: 6000 }).catch(() => undefined);
    if (await reject.isVisible()) {
      await reject.click();
      await expect(reject).toBeHidden();
    }
    const normal = await page.evaluate(() => ({
      root: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      headline: Number.parseFloat(getComputedStyle(document.querySelector('.nt-hero h1')).fontSize),
      categoryFonts: Array.from(
        document.querySelectorAll('#trade-categories .home-label'),
        label => Number.parseFloat(getComputedStyle(label).fontSize)
      ),
    }));
    // Simulate the user's text-only sizing override rather than a value that
    // can be superseded by the author's mobile styles. Wait for actual root
    // font size and container-query layout, not just assignment to CSSOM.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('font-size', '200%', 'important');
    });
    await expect
      .poll(() =>
        page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize))
      )
      .toBeCloseTo(normal.root * 2);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    await expect
      .poll(() =>
        page.locator('.nt-hero h1').evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize))
      )
      .toBeGreaterThan(normal.headline);
    const result = await page.evaluate(() => {
      function isContained(element, container) {
        const bounds = container.getBoundingClientRect();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(walker.currentNode);
          for (const rect of range.getClientRects()) {
            if (rect.width > 0 && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
              return false;
            }
          }
        }
        return true;
      }
      const headline = document.querySelector('.nt-hero h1');
      return {
        headline: isContained(headline, headline.parentElement),
        headlineFont: Number.parseFloat(getComputedStyle(headline).fontSize),
        categories: Array.from(
          document.querySelectorAll('#trade-categories [data-trade-category]'),
          card => ({
            label: card.querySelector('.home-label').textContent.trim(),
            contained: isContained(card.querySelector('.home-label'), card),
            font: Number.parseFloat(
              getComputedStyle(card.querySelector('.home-label')).fontSize
            ),
          })
        ),
      };
    });
    expect(result.headline).toBe(true);
    expect(result.headlineFont).toBeGreaterThanOrEqual(40);
    for (const [index, category] of result.categories.entries()) {
      expect(category.contained, category.label).toBe(true);
      expect(category.font, category.label).toBeGreaterThanOrEqual(24);
      expect(category.font, category.label).toBeGreaterThan(normal.categoryFonts[index]);
    }
  });
}

for (const width of [320, 390, 720, 721, 768, 1280, 1440, 1920]) {
  test(`breakout hero keeps the complete panel and search at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const photo = page.locator('.nt-hero-art img');
    await photo.evaluate(image => image.decode());
    await page.evaluate(() => document.fonts.ready);
    const box = await photo.boundingBox();
    if (width > 720 && width <= 950) {
      const hero = await page.locator('.nt-hero-grid').boundingBox();
      expect(box.y).toBeCloseTo(hero.y, 0);
      expect(box.height).toBeCloseTo(hero.height, 0);
      await expect(page.locator('.nt-hero .nt-quick-search')).toBeHidden();
    } else {
      expect(box.width / box.height).toBeCloseTo(1.5, 2);
    }
    expect(box.x + box.width).toBeCloseTo(width, 0);
    expect(box.width).toBeCloseTo(width * (width <= 720 ? 0.87 : 0.516), 0);
    const form = await page.locator('#nt-search').boundingBox();
    if (width <= 720) {
      expect(form.y + form.height).toBeLessThan(box.y);
    } else {
      expect(form.x + form.width).toBeLessThan(box.x + box.width * 0.02);
    }
    const checkLabels = async () => {
      const metrics = await page.locator('#nt-search label').evaluateAll(async labels => {
        await document.fonts.ready;
        return labels.map(label => {
          const field = label.querySelector('select, input');
          const style = getComputedStyle(field);
          const placeholder = field.matches(':placeholder-shown');
          const face = placeholder ? getComputedStyle(field, '::placeholder') : style;
          // Use the browser's layout engine with the actual placeholder or selection face.
          const probe = document.createElement('span');
          probe.style.cssText = 'position:fixed;visibility:hidden;white-space:pre;width:max-content';
          for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'fontStyle']) {
            probe.style[key] = face[key];
          }
          probe.textContent = field.selectedOptions?.[0].text ?? (field.value || field.placeholder);
          document.body.append(probe);
          const needed = probe.getBoundingClientRect().width;
          probe.remove();
          const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
          // Use the outer box so search inputs never count their padding twice.
          const border = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
          const available = field.getBoundingClientRect().width - padding - border;
          return { text: probe.textContent, needed, available };
        });
      });
      expect(metrics).toHaveLength(2);
      for (const { text, needed, available } of metrics) {
        expect(needed, text).toBeGreaterThan(0);
        expect(needed, text).toBeLessThanOrEqual(available + 1);
      }
    };
    await checkLabels();
    const trade = page.locator('#nt-category');
    const location = page.locator('#nt-location');
    await trade.selectOption('Windows & Doors');
    await location.focus();
    await checkLabels();
    await location.fill('SW1A 1AA');
    await checkLabels();
    expect(await location.evaluate(el => el.scrollLeft)).toBe(0);
    await location.fill('');
    await location.blur();
    await trade.selectOption('');
    await page.evaluate(() =>
      document.documentElement.style.setProperty('font-size', '200%', 'important')
    );
    await checkLabels();
    // Text resizing can scroll the focused field. Compare both rectangles in one layout frame.
    const clearance = await page.evaluate(() => {
      const links = document.querySelector('.nt-hero .nt-quick-search');
      const above = links.getClientRects().length ? links : document.querySelector('#nt-search');
      const controls = document.querySelector('.nt-hero-controls');
      return controls.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
    });
    expect(clearance).toBeGreaterThanOrEqual(0);
    // The padded text column must not intercept pointer events over the album controls.
    const next = page.getByRole('button', { name: 'Next trade image' });
    const number = page.locator('.home-count span').first();
    await next.click();
    await expect(number).toHaveText('02');
    await next.click();
    await expect(number).toHaveText('03');
    await expect(page.locator('.nt-hero-art img')).toHaveAttribute('src', /03-carpenter/);
    await page.getByRole('button', { name: 'Previous trade image' }).click();
    await expect(number).toHaveText('02');
  });
}

test('trade slideshow starts still with reduced motion and cycles through ten panels', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const images = new Set();
  page.on('request', request => {
    if (request.url().includes('/trades-v3/') && request.resourceType() === 'image') {
      images.add(request.url());
    }
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Play slideshow' })).toBeVisible();
  expect(images.size).toBe(1);
  const next = page.getByRole('button', { name: 'Next trade image' });
  const image = page.locator('.nt-hero-art img');
  for (let position = 2; position <= 11; position++) {
    await next.click();
    const number = String(position === 11 ? 1 : position).padStart(2, '0');
    await expect(page.locator('.home-count span').first()).toHaveText(number);
    await expect(image).toHaveAttribute('src', new RegExp(`/trades-v3/${number}-`));
  }
  await next.press('ArrowLeft');
  await expect(image).toHaveAttribute('src', /10-plasterer/);
  expect(images.size).toBe(10);
});

test('trade slideshow skips unavailable artwork and preserves the active form', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.route('**/trades-v3/02-plumber*.webp', route => route.abort());
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await page.locator('#nt-category').selectOption('Plumbing');
  await page.locator('#nt-location').fill('Plymouth');
  await page.getByRole('button', { name: 'Next trade image' }).click();
  await expect(page.locator('.nt-hero-art img').last()).toHaveAttribute('src', /03-carpenter/);
  await expect(page.locator('.nt-hero-art img')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Play slideshow' })).toBeVisible();
  await expect(page.locator('#nt-location')).toHaveValue('Plymouth');
  await expect(page.locator('#nt-category')).toHaveValue('Plumbing');
});

test('rapid slideshow actions honour the latest destination before decoding finishes', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const controls = page.locator('.nt-hero-controls');
  const photo = page.locator('.nt-hero-art img');
  const status = controls.getByRole('status');
  // Dispatch in one task so that no intermediate decode can finish, even from cache.
  await controls.evaluate(group => {
    const [previous, , next] = group.querySelectorAll('button');
    next.click();
    next.click();
    previous.click();
    next.click();
  });
  await expect(photo).toHaveAttribute('src', /03-carpenter/);
  await expect(status).toHaveText('Image 3 of 10, carpenter');
  await controls.evaluate(group => {
    const previous = group.querySelector('button');
    previous.click();
    previous.click();
    previous.click();
  });
  await expect(photo).toHaveAttribute('src', /10-plasterer/);
  await expect(status).toHaveText('Image 10 of 10, plasterer');
});

for (const motion of ['reduce', 'no-preference']) {
  test(`trade slideshow preserves ${motion} after an initial image failure`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await page.route('**/trades-v3/01-electrician*.webp', route => route.abort());
    await page.goto('/');
    await expect(page.locator('.nt-hero-art img').last()).toHaveAttribute('src', /02-plumber/);
    const name = motion === 'reduce' ? 'Play slideshow' : 'Pause slideshow';
    await expect(page.getByRole('button', { name })).toBeVisible();
    await expect(page.locator('.nt-hero-controls [role="status"]')).toBeEmpty();
  });
}

test('nearby links use the closest listed towns without transmitting the visitor coordinates', async ({
  page, context,
}) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 50.3763, longitude: -4.1436 });
  const calls = [];
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    calls.push(url.href);
    if (url.pathname.endsWith('/places')) {
      return route.fulfill({ json: { places: [
        { name: 'Browse locations', latitude: 51.48, longitude: -3.18, listed: true },
        { name: 'Saltash', latitude: 50.41, longitude: -4.21, listed: false },
        { name: 'Plymouth', latitude: 50.38, longitude: -4.14, listed: true },
      ] } });
    }
    return route.fulfill({ json: { data: { results: [] }, items: [] } });
  });
  await page.goto('/');
  const reject = page.locator('#cookie-consent-reject');
  if (await reject.isVisible()) {
    await reject.click();
  }
  expect(calls.some(path => path.endsWith('/places'))).toBe(false);
  await page.locator('#nt-nearby').click();
  await expect(page.locator('#nt-location')).toHaveValue('Plymouth');
  await expect(page.locator('.nt-location-links a').first()).toHaveAttribute('href', '/suppliers?location=Plymouth');
  await expect(page.locator('#featured-trades')).toBeHidden();
  expect(calls.some(path => path.endsWith('/places'))).toBe(true);
  expect(calls.join(' ')).not.toMatch(/50\.3763|-4\.1436/);
});

test('homepage questions and trade actions work without changing the current search', async ({ page }) => {
  await page.goto('/');
  await page.locator('#nt-location').fill('Plymouth');
  await expect(page.locator('#quotes-info p')).toBeVisible();
  await page.locator('#listing-standards summary').click();
  await expect(page.locator('#listing-standards p')).toContainText('qualifications');
  await expect(page.locator('#nt-location')).toHaveValue('Plymouth');
  await expect(page.locator('.home-words .home-btn')).toHaveAttribute('href', '/auth?tab=create&role=supplier');
  await expect(page.locator('.home-how .home-btn')).toHaveAttribute('href', '#request-quotes');
});

test('footer clears the mobile rail and enlarged desktop navigation stays on screen', async ({
  page, context, baseURL,
}) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [721, 767, 1152, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.setProperty('font-size', '200%', 'important');
    });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width < 768) {
      // The text and footer can reflow after changing viewport or font size.
      await expect.poll(() => page.evaluate(async () => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rail = document.querySelector('.ef-bottom-nav').getBoundingClientRect();
        const row = document.querySelector('.home-end').getBoundingClientRect();
        const prefs = document.querySelector('footer [data-cookie-prefs]').getBoundingClientRect();
        return row.top >= 0 && row.bottom <= rail.top && rail.height > 0 &&
          prefs.height > 0 && prefs.top >= 0 && prefs.bottom <= rail.top;
      })).toBe(true);
      await expect(page.locator('footer [data-cookie-prefs]')).toBeInViewport();
    } else {
      await expect(page.locator('.ef-header .nt-join-link')).toBeInViewport();
    }
  }
});

test('homepage trade links retain a typed postcode even when nearby towns arrive late', async ({
  page, context, baseURL,
}) => {
  await context.addCookies([{ name: 'eventflow_cookie_consent', value: 'rejected', url: baseURL }]);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 50.3763, longitude: -4.1436 });
  let finishLookup;
  const delay = new Promise(resolve => { finishLookup = resolve; });
  await page.route('**/api/v2/search/places', async route => {
    await delay;
    await route.fulfill({ json: { places: [
      { name: 'Plymouth', latitude: 50.38, longitude: -4.14, listed: true },
      { name: 'Saltash', latitude: 50.41, longitude: -4.21, listed: false },
    ] } });
  });
  await page.goto('/');
  const lookup = page.waitForRequest('**/api/v2/search/places');
  await page.locator('#nt-nearby').click();
  await lookup;
  const input = page.locator('#nt-location');
  await input.fill('cf101aa');
  finishLookup();
  await expect(page.locator('.nt-location-links a')).toHaveText(['Plymouth', 'Saltash']);
  await expect(input).toHaveValue('cf101aa');
  const tiles = page.locator('[data-trade-category]');
  await expect(tiles).toHaveCount(12);
  for (const [name, href] of await tiles.evaluateAll(links =>
    links.map(link => [link.dataset.tradeCategory, link.href])
  )) {
    expect(Object.fromEntries(new URL(href).searchParams)).toEqual({
      category: name, postcode: 'CF10 1AA', maxDistance: '25', sort: 'distance',
    });
  }
  await input.fill('Cardiff');
  await expect(tiles.first()).toHaveAttribute('href', '/suppliers?category=Plumbing&location=Cardiff');
  await input.clear();
  await expect(tiles.first()).toHaveAttribute('href', '/suppliers?category=Plumbing');
});

test('homepage and directory keep navigation on screen with enlarged text', async ({ page }) => {
  for (const url of ['/', '/suppliers']) {
    await page.goto(url);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('font-size', '200%', 'important');
      return document.fonts.ready;
    });
    for (const width of [1024, 1151, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const header = page.locator('.ef-header-content');
      await expect(header).toBeVisible();
      expect(await header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
});
