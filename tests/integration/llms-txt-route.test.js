'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db-unified', () => ({
  read: jest.fn(),
}));
jest.mock('../../sitemap', () => ({
  generateSitemap: jest.fn().mockResolvedValue('<urlset></urlset>'),
  generateRobotsTxt: jest.fn().mockReturnValue('User-agent: *'),
  generateLlmsTxt: jest.fn().mockReturnValue('# NowTrades\n'),
}));
jest.mock('../../middleware/rateLimits', () => ({
  authLimiter: (_req, _res, next) => next(),
  apiLimiter: (_req, _res, next) => next(),
}));
jest.mock('../../utils/logger', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
}));
jest.mock('../../utils/sentry', () => ({
  captureException: jest.fn(),
}));

const { generateLlmsTxt, generateRobotsTxt, generateSitemap } = require('../../sitemap');
const logger = require('../../utils/logger');
const sentry = require('../../utils/sentry');
const staticRoutes = require('../../routes/static');

function createApp() {
  const app = express();
  app.use(staticRoutes);
  app.use((req, res) => res.status(204).send());
  return app;
}

describe('GET /llms.txt', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('serves the generated llms.txt as plain text', async () => {
    generateLlmsTxt.mockReturnValue('# NowTrades\n\n> A UK trade services marketplace.\n');

    const response = await request(createApp()).get('/llms.txt').expect(200);

    expect(response.headers['content-type']).toMatch(/text\/plain/);
    expect(response.text).toBe('# NowTrades\n\n> A UK trade services marketplace.\n');
    expect(generateLlmsTxt).toHaveBeenCalledWith(expect.any(String));
  });

  test('returns 500 and reports to sentry if generation fails', async () => {
    const boom = new Error('boom');
    generateLlmsTxt.mockImplementation(() => {
      throw boom;
    });

    await request(createApp()).get('/llms.txt').expect(500);

    expect(logger.error).toHaveBeenCalledWith('Error generating llms.txt:', boom);
    expect(sentry.captureException).toHaveBeenCalledWith(boom);
  });
});


describe('preview discovery routes', () => {
  const previousPreview = process.env.NOWTRADES_PRIVATE_DEMO;
  const previousBaseUrl = process.env.BASE_URL;
  const origin = 'https://nowtrades.com';

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BASE_URL = origin;
    generateLlmsTxt.mockReturnValue('# NowTrades\n');
    generateRobotsTxt.mockImplementation((baseUrl, { preview } = {}) =>
      preview ? 'User-agent: *\nAllow: /\n' : `Sitemap: ${baseUrl}/sitemap.xml`
    );
  });

  afterEach(() => {
    if (previousPreview === undefined) delete process.env.NOWTRADES_PRIVATE_DEMO;
    else process.env.NOWTRADES_PRIVATE_DEMO = previousPreview;
    if (previousBaseUrl === undefined) delete process.env.BASE_URL;
    else process.env.BASE_URL = previousBaseUrl;
  });

  test('isolated preview neither generates nor advertises discovery documents', async () => {
    process.env.NOWTRADES_PRIVATE_DEMO = 'true';
    const app = createApp();
    for (const url of ['/sitemap.xml', '/llms.txt', '/sitemap.xml?preview=1']) {
      const response = await request(app).get(url).expect(404);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
      expect(response.text).not.toContain(origin);
    }
    expect(generateSitemap).not.toHaveBeenCalled();
    expect(generateLlmsTxt).not.toHaveBeenCalled();

    const robots = await request(app).get('/robots.txt').expect(200);
    expect(robots.headers['cache-control']).toBe('no-store');
    expect(robots.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
    expect(robots.text).toContain('Allow: /');
    expect(robots.text).not.toMatch(/^Sitemap:/m);
    expect(generateRobotsTxt).toHaveBeenCalledWith(origin, { preview: true });
  });

  test('ordinary public routes continue to generate sitemap, robots and llms', async () => {
    delete process.env.NOWTRADES_PRIVATE_DEMO;
    const app = createApp();
    const sitemap = await request(app).get('/sitemap.xml').expect(200);
    expect(sitemap.headers['content-type']).toMatch(/application\/xml/);
    expect(sitemap.headers['x-robots-tag']).toBeUndefined();
    expect(generateSitemap).toHaveBeenCalledWith(origin);
    const robots = await request(app).get('/robots.txt').expect(200);
    expect(robots.text).toContain(`Sitemap: ${origin}/sitemap.xml`);
    expect(generateRobotsTxt).toHaveBeenCalledWith(origin, { preview: false });
    await request(app).get('/llms.txt').expect(200);
    expect(generateLlmsTxt).toHaveBeenCalledWith(origin);
  });
});
