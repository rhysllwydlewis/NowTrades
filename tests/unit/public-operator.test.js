'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { renderPublicOperator } = require('../../config/publicOperator');

const publicDir = path.join(__dirname, '../../public');
const legal = fs.readFileSync(path.join(publicDir, 'legal.html'), 'utf8');
const env = {
  NODE_ENV: 'production',
  BASE_URL: 'https://nowtrades.com',
  PUBLIC_OPERATOR_TYPE: 'sole-trader',
  PUBLIC_OPERATOR_DETAILS_APPROVED: 'true',
  PUBLIC_OPERATOR_LEGAL_NAME: "Example O'Test & Co",
  PUBLIC_OPERATOR_BUSINESS_ADDRESS_LINE1: '42 Example Road',
  PUBLIC_OPERATOR_BUSINESS_CITY: 'Example City',
  PUBLIC_OPERATOR_BUSINESS_POSTCODE: 'EX1 1AA',
  PUBLIC_OPERATOR_BUSINESS_EMAIL: 'operator@no-mail-ci.nowtrades.com',
};

describe('operator details in the public legal notice', () => {
  it.each([
    { NODE_ENV: 'development' },
    { NODE_ENV: 'test' },
    { BASE_URL: 'https://nowtrades-demo.onrender.com' },
    { NOWTRADES_PRIVATE_DEMO: 'true' },
    { EXCHANGE_HOSTED_PREVIEW: 'true' },
    { EXCHANGE_LOCAL_PREVIEW: 'true' },
    { PUBLIC_OPERATOR_DETAILS_APPROVED: 'false' },
    { PUBLIC_OPERATOR_TYPE: 'limited-company' },
    { PUBLIC_OPERATOR_LEGAL_NAME: '' },
    { PUBLIC_OPERATOR_BUSINESS_ADDRESS_LINE1: '' },
  ])('shows no partial details in preview or without approval: %j', override => {
    const html = renderPublicOperator(legal, { ...env, ...override });
    expect(html).toContain('VEXI (sole trader)');
    expect(html).not.toMatch(
      /42 Example Road|operator@no-mail-ci\.nowtrades\.com|Business address:<\/strong>/i
    );
    expect(html).not.toContain('nowtrades-public-operator');
  });

  it('renders the complete, explicitly approved public record safely in the legal section only', () => {
    const html = renderPublicOperator(legal, env);
    expect(html).toContain('Example O&#39;Test &amp; Co, trading as VEXI');
    expect(html).toContain('42 Example Road, Example City, EX1 1AA, United Kingdom');
    expect(html).toContain('operator@no-mail-ci.nowtrades.com');
    expect(renderPublicOperator('<p>Other page</p>', env)).toBe('<p>Other page</p>');
  });

  it('never substitutes legacy private data, even when all other settings are present', () => {
    const html = renderPublicOperator(legal, {
      ...env,
      PUBLIC_OPERATOR_BUSINESS_ADDRESS_LINE1: '',
      BUSINESS_ADDRESS_LINE1: 'PRIVATE-SENTINEL',
      REGISTERED_OFFICE: 'PRIVATE-SENTINEL',
    });
    expect(html).not.toContain('PRIVATE-SENTINEL');
    expect(html).not.toContain('operator@no-mail-ci.nowtrades.com');
  });

  it('links from public terms and privacy; no country-only address or raw address tokens', () => {
    for (const file of ['terms.html', 'privacy.html']) {
      const html = fs.readFileSync(path.join(publicDir, file), 'utf8');
      expect(html).toContain('href="/legal#company-info"');
      expect(html).not.toMatch(
        /<strong>Address:<\/strong> VEXI|\{\{(?:COMPANY_ADDRESS|REGISTERED_OFFICE)/
      );
    }
    expect(legal).not.toMatch(/42 Example Road|\{\{(?:COMPANY_ADDRESS|REGISTERED_OFFICE)/);
  });
});

describe('rendered operator notice at the legal routes', () => {
  const { templateMiddleware, clearCache } = require('../../utils/template-renderer');
  const request = require('supertest');
  const express = require('express');
  const app = express();
  app.use(templateMiddleware());

  afterEach(() => {
    jest.restoreAllMocks();
    clearCache();
  });

  it('keeps approval outside the template cache and never leaks into preview', async () => {
    const settings = { ...process.env, ...env };
    delete settings.NOWTRADES_PRIVATE_DEMO;
    jest.replaceProperty(process, 'env', settings);
    for (const url of ['/legal', '/legal.html']) {
      const result = await request(app).get(url).expect(200);
      expect(result.text).toContain('42 Example Road');
      expect(result.headers['cache-control']).toContain('no-store');
    }
    settings.PUBLIC_OPERATOR_DETAILS_APPROVED = 'false';
    const withdrawn = await request(app).get('/legal').expect(200);
    expect(withdrawn.text).not.toContain('42 Example Road');
    settings.PUBLIC_OPERATOR_DETAILS_APPROVED = 'true';
    settings.NODE_ENV = 'development';
    settings.NOWTRADES_PRIVATE_DEMO = 'true';
    const preview = await request(app).get('/legal').expect(200);
    expect(preview.text).not.toContain('42 Example Road');
    expect(preview.text).toContain('VEXI (sole trader)');
  });
});
