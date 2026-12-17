'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const mockLookupUser = jest.fn();
jest.mock('../../db-unified', () => ({
  findOne: (...arguments_) => mockLookupUser(...arguments_),
}));

const { JWT_SECRET } = require('../../middleware/auth');
const { adminPageProtectionMiddleware } = require('../../middleware/adminPages');
const activeAdmin = { id: 'admin_fixture', role: 'admin', email: 'admin@example.test' };
const customer = { id: 'customer_fixture', role: 'customer', email: 'customer@example.test' };
const suspendedAdmin = {
  id: 'suspended_fixture',
  role: 'admin',
  email: 'suspended@example.test',
  suspended: true,
};
const adminPages = ['/admin-settings', '/admin-partners', '/admin-media.html'];

function currentSession(user) {
  return `token=${jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '1h' })}`;
}

function buildPageApp() {
  const app = express();
  app.use(cookieParser());
  app.use(adminPageProtectionMiddleware());
  app.get(adminPages, (req, res) =>
    res.type('html').send(`<main>Admin fixture: ${req.user.id}</main>`)
  );
  app.get('/guides', (_req, res) => res.send('Public guides fixture'));
  return app;
}

describe('admin HTML access uses persisted account state', () => {
  beforeEach(() => {
    mockLookupUser.mockReset();
    mockLookupUser.mockImplementation(async (_table, { id }) =>
      [activeAdmin, customer, suspendedAdmin].find(user => user.id === id)
    );
  });

  test.each(adminPages)('a current administrator can open %s', async page => {
    const response = await request(buildPageApp())
      .get(page)
      .set('Cookie', currentSession(activeAdmin));
    expect(response.status).toBe(200);
    expect(response.text).toContain('Admin fixture: admin_fixture');
    expect(response.headers['cache-control']).toContain('no-store');
    expect(mockLookupUser).toHaveBeenCalledWith('users', { id: activeAdmin.id });
  });

  it('sends anonymous navigation to sign-in with its destination', async () => {
    const response = await request(buildPageApp()).get('/admin-partners?tab=report');
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(
      '/auth?reason=unauthenticated&next=%2Fadmin-partners%3Ftab%3Dreport'
    );
    expect(mockLookupUser).not.toHaveBeenCalled();
  });

  it('sends a regular customer to the admin-role notice', async () => {
    const response = await request(buildPageApp())
      .get('/admin-media.html')
      .set('Cookie', currentSession(customer));
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('/auth?reason=forbidden&required=admin');
    expect(response.text).not.toContain('Admin fixture:');
  });

  it('sends a suspended administrator to the account restriction notice', async () => {
    const response = await request(buildPageApp())
      .get('/admin-settings')
      .set('Cookie', currentSession(suspendedAdmin));
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('/auth?reason=suspended');
    expect(response.text).not.toContain('Admin fixture:');
  });

  it('does not serve the admin page if current account state cannot be checked', async () => {
    mockLookupUser.mockRejectedValueOnce(new Error('Synthetic account store unavailable'));
    const response = await request(buildPageApp())
      .get('/admin-settings')
      .set('Cookie', currentSession(activeAdmin));
    expect(response.status).toBe(503);
    expect(response.text).not.toContain('Admin fixture:');
  });

  it('leaves public page access unchanged', async () => {
    const response = await request(buildPageApp()).get('/guides');
    expect(response.status).toBe(200);
    expect(response.text).toBe('Public guides fixture');
    expect(mockLookupUser).not.toHaveBeenCalled();
  });
});
