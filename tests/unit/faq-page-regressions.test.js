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
