'use strict';

const fs = require('node:fs');
const path = require('node:path');

jest.mock('../../config/content-config', () => ({
  getPlaceholders: () => ({ ADMIN_EMAIL: 'fixture-owner@example.test' }),
}));

const { replacePlaceholders } = require('../../utils/template-renderer');

test('admin settings documents the owner configuration token without disclosing its value', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../public/admin-settings.html'), 'utf8');
  const output = replacePlaceholders(source);
  expect(output).toContain('<code>&#123;&#123;ADMIN_EMAIL&#125;&#125;</code>');
  expect(output).not.toContain('fixture-owner@example.test');
  expect(replacePlaceholders('<span>{{ADMIN_EMAIL}}</span>')).toBe(
    '<span>fixture-owner@example.test</span>'
  );
});
