/**
 * Unit tests for GET /api/public/auth-photos
 * Covers the public compatibility endpoint for trade imagery and local fallback.
 */

const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const express = require('express');

// ---------------------------------------------------------------------------
// Minimal mock setup — no real Pexels API calls in unit tests
// ---------------------------------------------------------------------------

const mockPexelsService = {
  isConfigured: jest.fn(() => false),
  searchPhotos: jest.fn(async () => ({ photos: [] })),
};

jest.mock('../../utils/pexels-service', () => ({
  getPexelsService: jest.fn(() => mockPexelsService),
}));

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createApp() {
  const app = express();
  app.use(express.json());
  const publicRouter = require('../../routes/public');
  app.use('/api/public', publicRouter);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GET /api/public/auth-photos', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    // Default: Pexels not configured — uses fallback
    mockPexelsService.isConfigured.mockReturnValue(false);
    mockPexelsService.searchPhotos.mockResolvedValue({ photos: [] });
    app = createApp();
  });

  it('returns 200 with fallback source when Pexels is not configured', async () => {
    const res = await request(app).get('/api/public/auth-photos');

    expect(res.status).toBe(200);
    expect(res.body.source).toBe('fallback');
    expect(Array.isArray(res.body.photos)).toBe(true);
    expect(res.body.photos.length).toBeGreaterThan(0);
  });

  it('returns 8 photos in fallback mode', async () => {
    const res = await request(app).get('/api/public/auth-photos');

    expect(res.status).toBe(200);
    expect(res.body.photos).toHaveLength(8);
  });

  it('all photos have required shape: url, photographer, photographerUrl, alt', async () => {
    const res = await request(app).get('/api/public/auth-photos');

    for (const photo of res.body.photos) {
      expect(photo).toHaveProperty('url');
      expect(photo).toHaveProperty('photographer');
      expect(photo).toHaveProperty('photographerUrl');
      expect(photo).toHaveProperty('alt');
      expect(typeof photo.url).toBe('string');
      const url = new URL(photo.url);
      expect(url.origin).toBe('https://nowtrades.com');
      expect(url.pathname).toMatch(/^\/assets\/nowtrades\/[^/]+\.webp$/);
      expect(fs.existsSync(path.join(__dirname, '../../public', url.pathname))).toBe(true);
      expect(photo.alt).not.toMatch(/wedding|party|reception/i);
      expect(photo.photographer).toBe('NowTrades artwork');
    }
  });

  it('returns Cache-Control: public, max-age=300 header', async () => {
    const res = await request(app).get('/api/public/auth-photos');

    expect(res.headers['cache-control']).toMatch(/public.*max-age=300/i);
  });

  it('requires no authentication (no 401/403 for unauthenticated request)', async () => {
    const res = await request(app).get('/api/public/auth-photos');

    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });

  it('uses trade photo queries and filters unsupported provider image hosts', async () => {
    mockPexelsService.isConfigured.mockReturnValue(true);
    mockPexelsService.searchPhotos.mockResolvedValue({
      photos: [
        {
          photographer: 'Fixture photographer',
          alt: 'Carpentry work',
          src: { portrait: 'https://images.pexels.com/photos/111/fixture.jpeg' },
        },
        {
          alt: 'Unrelated host',
          src: { portrait: 'https://photos.example.test/fixture.jpeg' },
        },
      ],
    });
    const res = await request(app).get('/api/public/auth-photos');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('pexels');
    expect(res.body.photos).toHaveLength(1);
    expect(res.body.photos[0].url).toBe('https://images.pexels.com/photos/111/fixture.jpeg');
    expect(mockPexelsService.searchPhotos).toHaveBeenCalledWith(
      expect.stringMatching(/carpenter|plumber|electrician|landscaper/),
      8,
      1,
      { orientation: 'portrait', size: 'large' }
    );
  });
});
