import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { orderedFaqRows, publicFaqRows } from '../services/publicFaq.service.js';
import { renderFaqPage } from '../utils/public-faq-render.js';

const origin = 'https://faq-render-fixture.test';
const content = {
  faqs: [
    {
      id: 'later',
      question: 'Which tools can I use?',
      answer: 'Read the tool guidance.',
      category: 'Tools',
      order: 12,
    },
    {
      id: 'earlier',
      question: 'How should I plan the job?',
      answer: 'Plan the work first.',
      category: 'Planning',
      order: 1,
    },
    {
      id: 'middle',
      question: 'Where can I find tools?',
      answer: 'Approved suppliers.',
      category: 'Tools',
      order: 7,
    },
  ],
};
const html = renderFaqPage(fs.readFileSync('public/faq.html', 'utf8'), publicFaqRows(content));

for (const width of [320, 1440]) {
  test(`confirmed FAQ remains ordered, navigable and filterable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 820 });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/faq') return route.fulfill({ contentType: 'text/html', body: html });
      if (
        url.pathname === '/assets/js/pages/nowtrades-faq.js' ||
        (/^\/assets\/css\/[a-zA-Z0-9_.-]+\.css$/.test(url.pathname) &&
          fs.existsSync('public' + url.pathname))
      ) {
        return route.fulfill({ path: 'public' + url.pathname });
      }
      return route.abort();
    });
    await page.goto(origin + '/faq', { waitUntil: 'domcontentloaded' });
    const items = page.locator('#nt-faq-questions .faq-item');
    const expected = orderedFaqRows(content).map(row => row.question);
    await expect(items.locator('summary')).toHaveText(expected);
    const schema = await page.locator('script[type="application/ld+json"]').textContent();
    expect(JSON.parse(schema).mainEntity.map(item => item.name)).toEqual(expected);
    await items.first().locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(items.first().locator('p')).toBeVisible();
    await page.locator('#faq-topic').selectOption('Tools');
    await expect(page.locator('#nt-faq-questions .faq-item:not([hidden])')).toHaveCount(2);
    await page.locator('#faq-search').fill('where');
    await expect(page.locator('#nt-faq-questions .faq-item:not([hidden])')).toHaveCount(1);
    await expect(
      page.locator('#nt-faq-questions .faq-item:not([hidden])').locator('summary')
    ).toContainText('Where');
    await expect(page.locator('#faq-results')).toHaveText('1 question found');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
  });
}
