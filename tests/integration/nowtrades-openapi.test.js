'use strict';

const request = require('supertest');
const app = require('../../server');
const spec = require('../../docs/swagger');

test('mounted Swagger uses the NowTrades title and a same-origin OpenAPI target', async () => {
  const html = await request(app).get('/api-docs/').expect(200);
  expect(html.text).toContain('<title>NowTrades API Documentation</title>');
  expect(html.text).toContain('./swagger-ui-init.js');

  const script = await request(app).get('/api-docs/swagger-ui-init.js').expect(200);
  expect(script.text).toMatch(/"title": "NowTrades API"/);
  expect(script.text).toMatch(/"servers": \[\s*\{\s*"url": "\/"/);
  expect(script.text).not.toMatch(
    /eventflow\.com|localhost:3000|Wedding Package|Elite Photography/i
  );

  expect(spec.components.securitySchemes.cookieAuth).toMatchObject({
    type: 'apiKey',
    in: 'cookie',
    name: 'token',
  });
  expect(spec.components.schemas.Supplier.properties.category.example).toBe('Plumbing');
  expect(spec.components.schemas.Review.properties.eventType.example).toBe('Bathroom renovation');
  expect(spec.components.schemas.Package.properties.price_display.example).toBe('£2,500');
});

test('documented operations retain their methods, role values and response schema references', () => {
  expect(
    Object.fromEntries(Object.entries(spec.paths).map(([path, op]) => [path, Object.keys(op)]))
  ).toEqual({
    '/api/v1/auth/register': ['post'],
    '/api/v1/auth/login': ['post'],
    '/api/v1/discovery/trending': ['get'],
    '/api/v1/discovery/new': ['get'],
    '/api/v1/discovery/popular-packages': ['get'],
  });
  const registration =
    spec.paths['/api/v1/auth/register'].post.requestBody.content['application/json'].schema;
  expect(registration.properties.role.enum).toEqual(['customer', 'supplier']);
  for (const [route, key, model] of [
    ['trending', 'suppliers', 'Supplier'],
    ['new', 'suppliers', 'Supplier'],
    ['popular-packages', 'packages', 'Package'],
  ]) {
    const response = spec.paths['/api/v1/discovery/' + route].get.responses['200'];
    expect(response.content['application/json'].schema.properties[key].items).toEqual({
      $ref: '#/components/schemas/' + model,
    });
  }
});
