'use strict';

const fs = require('fs');
const path = require('path');
const {
  productionTargets,
  publicPageContract,
} = require('../../utils/productionSyntheticContract');

const root = path.resolve(__dirname, '../..');
const headers = { get: name => (name === 'content-type' ? 'text/html; charset=utf-8' : null) };

test('production monitor only accepts its explicit HTTPS pair', () => {
  expect(productionTargets()).toEqual({
    canonicalBaseUrl: 'https://nowtrades.com',
    alternateBaseUrl: 'https://www.nowtrades.com',
  });
  for (const bad of [
    'https://event-flow.co.uk',
    'http://nowtrades.com',
    'https://nowtrades.com.invalid',
    'https://nowtrades-demo.onrender.com',
    'https://user@nowtrades.com',
    'https://nowtrades.com/?q=1',
  ]) {
    expect(() => productionTargets(bad)).toThrow(/first-party/);
  }
  expect(() => productionTargets(undefined, 'https://other.invalid')).toThrow(/first-party/);
});

test.each([
  ['/', 'index.html'],
  ['/marketplace', 'marketplace.html'],
  ['/pricing', 'pricing.html'],
  ['/suppliers', 'suppliers.html'],
])('requires the actual %s page and rejects generic HTML', (route, file) => {
  const expected = `https://nowtrades.com${route}`;
  const html = fs.readFileSync(path.join(root, 'public', file), 'utf8');
  expect(publicPageContract(html, expected, headers)).toBe(true);
  expect(
    publicPageContract(
      '<html><title>NowTrades</title>Domain is parked free</html>',
      expected,
      headers
    )
  ).toBe(false);
  expect(
    publicPageContract(
      `<html><title>NowTrades</title><meta name="description" content="Generic"><link rel="canonical" href="${
        expected
      }"></html>`,
      expected,
      headers
    )
  ).toBe(false);
  expect(publicPageContract(html, expected, { get: () => 'text/plain' })).toBe(false);
});
