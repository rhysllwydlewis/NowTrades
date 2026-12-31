'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => ({
  authRequired(req, _res, next) {
    req.user = { id: 'fixture-admin', role: 'admin' };
    next();
  },
  roleRequired: () => (_req, _res, next) => next(),
}));
jest.mock('../../middleware/opsBotHmac', () => ({
  verifyOpsBotHmac: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/rateLimits', () => ({
  apiLimiter: (_req, _res, next) => next(),
  writeLimiter: (_req, _res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));
jest.mock('../../db-unified', () => ({
  read: jest.fn(),
}));
const db = require('../../db-unified');
const app = express();
app.use('/admin', require('../../routes/admin'));
app.use('/ops', require('../../routes/ops-bot'));

const summary = {
  id: 'fixture-case',
  type: 'message',
  reason: 'harassment',
  status: 'resolved',
  reportedBy: 'fixture-reporter',
  resolvedBy: 'fixture-moderator',
  resolution: 'valid',
  createdAt: '2026-12-20T12:00:00.000Z',
  resolvedAt: '2026-12-21T12:00:00.000Z',
};
const privateMarker = 'synthetic-private-marker';
const report = {
  ...summary,
  targetId: 'fixture-private-target',
  targetData: {
    content: privateMarker,
    attachment: 'https://private.example.invalid/fixture',
  },
  reporterEmail: 'synthetic-reporter@example.invalid',
  resolvedByEmail: 'synthetic-moderator@example.invalid',
  details: privateMarker,
  resolutionNotes: privateMarker,
};

beforeEach(() => {
  db.read.mockReset();
  db.read.mockResolvedValue([report]);
});

it('returns only the common case summary in the Ops Bot report list', async () => {
  const res = await request(app).get('/ops/content-reports?status=all&type=message').expect(200);
  expect(res.body).toEqual({ ok: true, reports: [summary], total: 1 });
});

it('returns only the common case summary for admin global report search', async () => {
  const res = await request(app).get('/admin/search?q=message&types=reports').expect(200);
  expect(res.body.results.reports).toEqual([summary]);
  expect(res.body.totals).toEqual({ reports: 1 });
});

it('labels report search results by case reference rather than contact address', () => {
  const script = fs.readFileSync(
    path.join(__dirname, '../../public/assets/js/pages/admin-search-init.js'),
    'utf8'
  );
  const reportSection = script.slice(script.indexOf('if (results.reports'));
  expect(reportSection).toContain("Case: ${AdminShared.escapeHtml(r.id || 'unknown')}");
  expect(reportSection).not.toContain('r.reporterEmail');
});
