'use strict';

const { execFileSync } = require('node:child_process');
const run = source =>
  execFileSync(process.execPath, ['-e', `const expect = require('expect').expect; ${source}`], {
    encoding: 'utf8',
  });

describe('NowTrades FAQ search and metadata', () => {
  test('published questions remain usable without JavaScript and match the schema', () => {
    run(String.raw`
    const fs = require('node:fs');
    const { JSDOM } = require('jsdom');
    const { document } = new JSDOM(fs.readFileSync('public/faq.html', 'utf8')).window;
    const questions = [...document.querySelectorAll('.faq-item')];
    const schema = JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent);
    expect(schema['@type']).toBe('FAQPage');
    expect(questions).toHaveLength(6);
    expect(questions.every(item => !item.hidden)).toBe(true);
    expect(document.getElementById('nt-faq-tools').hidden).toBe(true);
    expect(schema.mainEntity.map(item => [item.name, item.acceptedAnswer.text])).toEqual(
      questions.map(item => [
        item.querySelector('summary').textContent,
        item.querySelector('p').textContent,
      ])
    );
    expect(questions.map(item => item.querySelector('a').getAttribute('href'))).toEqual([
      '/suppliers',
      '/#request-quotes',
      '/#listing-standards',
      '/auth?tab=create&role=supplier',
      '/auth',
      '/contact',
    ]);
    `);
  });

  test('combines topic and text, announces empty results and restores every question', () => {
    run(String.raw`
    const fs = require('node:fs');
    const { JSDOM } = require('jsdom');
    const { window } = new JSDOM(fs.readFileSync('public/faq.html', 'utf8'), {
      runScripts: 'outside-only',
    });
    window.eval(fs.readFileSync('public/assets/js/pages/nowtrades-faq.js', 'utf8'));
    const { document } = window;
    const search = document.querySelector('#faq-search');
    const topic = document.querySelector('#faq-topic');
    const results = document.querySelector('[role="status"]#faq-results');
    const visible = () => [...document.querySelectorAll('.faq-item:not([hidden])')];
    const input = text => {
      search.value = text;
      search.dispatchEvent(new window.Event('input'));
    };
    const select = value => {
      topic.value = value;
      topic.dispatchEvent(new window.Event('change'));
    };
    expect(results.textContent).toBe('6 questions found');
    select('hiring');
    expect(visible()).toHaveLength(3);
    input('request quote');
    expect(visible().map(item => item.querySelector('summary').textContent)).toEqual([
      'How do I request a quote?',
    ]);
    select('account');
    expect(visible()).toHaveLength(0);
    expect(document.querySelector('#faq-no-results').hidden).toBe(false);
    expect(results.textContent).toBe('0 questions found');
    input('');
    expect(visible()).toHaveLength(3);
    expect(visible().every(item => item.dataset.category === 'account')).toBe(true);
    select('');
    expect(visible()).toHaveLength(6);
    `);
  });
});

describe('Canonical FAQ source', () => {
  test('initial CMS matches shipped FAQ questions, links and order', () => {
    run(String.raw`
      const fs = require('node:fs');
      const { JSDOM } = require('jsdom');
      const { publicFaqRows } = require('./services/publicFaq.service');
      const { renderFaqPage } = require('./utils/public-faq-render');
      const staticPage = fs.readFileSync('public/faq.html', 'utf8');
      const original = new JSDOM(staticPage).window.document;
      const rendered = new JSDOM(renderFaqPage(staticPage, publicFaqRows({}))).window.document;
      const inspect = document => [...document.querySelectorAll('.faq-item')].map(el => [
        el.dataset.category, el.querySelector('summary').textContent, el.querySelector('p').textContent,
        el.querySelector('a').getAttribute('href')
      ]);
      expect(inspect(rendered)).toEqual(inspect(original));
    `);
  });

  test('uses the confirmed order and topics; explicit empty stays empty', () => {
    run(String.raw`
      const fs = require('node:fs');
      const { JSDOM } = require('jsdom');
      const { publicFaqRows, orderedFaqRows } = require('./services/publicFaq.service');
      const { renderFaqPage } = require('./utils/public-faq-render');
      const page = fs.readFileSync('public/faq.html', 'utf8');
      const content = { faqs: [
        { id: 'b', question: 'Tools?', answer: 'Oak & ash <wood>', category: 'Materials', order: 10, createdBy: 'fixture@example.invalid' },
        { id: 'a', question: 'When?', answer: 'First answer.', category: 'Scheduling', order: 2 },
        { id: 'c', question: 'More tools?', answer: 'Another answer.', category: 'Materials', order: 10 }
      ] };
      const rows = publicFaqRows(content);
      expect(orderedFaqRows(content).map(r => r.id)).toEqual(['a', 'b', 'c']);
      const html = renderFaqPage(page, rows);
      const { window } = new JSDOM(html, {runScripts: 'outside-only'});
      const { document } = window;
      const items = [...document.querySelectorAll('.faq-item')];
      expect(items.map(el => el.querySelector('summary').textContent)).toEqual(['When?', 'Tools?', 'More tools?']);
      expect(JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent).mainEntity.map(e => [e.name,e.acceptedAnswer.text]))
        .toEqual(items.map(el => [el.querySelector('summary').textContent, el.querySelector('p').textContent]));
      expect(html).not.toContain('fixture@example.invalid');
      expect(document.querySelector('wood')).toBeNull();
      window.eval(fs.readFileSync('public/assets/js/pages/nowtrades-faq.js', 'utf8'));
      const topic = document.getElementById('faq-topic');
      expect([...topic.options].map(o => o.value)).toEqual(['', 'Scheduling', 'Materials']);
      topic.value = 'Materials';
      topic.dispatchEvent(new window.Event('change'));
      expect(items.filter(el => !el.hidden)).toHaveLength(2);
      const empty = new JSDOM(renderFaqPage(page, publicFaqRows({faqs: []}))).window.document;
      expect(empty.querySelectorAll('.faq-item')).toHaveLength(0);
      expect(empty.querySelector('script[type="application/ld+json"]')).toBeNull();
      expect(empty.getElementById('nt-faq-questions').textContent).toContain('No FAQs have been published');
    `);
  });
});
