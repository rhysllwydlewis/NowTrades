'use strict';

const express = require('express');
const request = require('supertest');

const mockGetForUser = jest.fn(async () => ({
  notifications: [],
  pagination: { total: 0, limit: 50, skip: 0, hasMore: false },
  unreadCount: 0,
}));
const mockGetUnreadCount = jest.fn(async () => 0);
const mockMarkAsRead = jest.fn(async () => true);
const mockMarkAllAsRead = jest.fn(async () => 1);
const mockDismiss = jest.fn(async () => true);
const mockDelete = jest.fn(async () => true);
const mockDeleteAll = jest.fn(async () => 1);

jest.mock('../../services/notification.service', () =>
  jest.fn().mockImplementation(() => ({
    getForUser: mockGetForUser,
    getUnreadCount: mockGetUnreadCount,
    markAsRead: mockMarkAsRead,
    markAllAsRead: mockMarkAllAsRead,
    dismiss: mockDismiss,
    delete: mockDelete,
    deleteAll: mockDeleteAll,
  }))
);

const notificationsRouter = require('../../routes/notifications');

function buildApp() {
  notificationsRouter.initializeDependencies({
    authRequired: (req, res, next) => {
      req.user = { id: 'user-1' };
      next();
    },
    logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
    mongoDb: { getDb: async () => ({ collection: jest.fn() }) },
    getWebSocketServer: () => null,
    csrfProtection: (req, res, next) => next(),
  });

  const app = express();
  app.use('/api/notifications', notificationsRouter);
  return app;
}

describe('GET /api/notifications — admin-category exclusion wiring', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetForUser.mockResolvedValue({
      notifications: [],
      pagination: { total: 0, limit: 50, skip: 0, hasMore: false },
      unreadCount: 0,
    });
    mockGetUnreadCount.mockResolvedValue(0);
    app = buildApp();
  });

  it('passes excludeCategories: ["admin"] through to getForUser', async () => {
    const res = await request(app).get('/api/notifications');

    expect(res.status).toBe(200);
    expect(mockGetForUser).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ excludeCategories: ['admin'] })
    );
  });

  it('requests actual read-only pagination and rejects contradictory filters', async () => {
    await request(app).get('/api/notifications?readOnly=true&limit=20&skip=20').expect(200);
    expect(mockGetForUser).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ readOnly: true, unreadOnly: false, skip: 20, limit: 20 })
    );
    await request(app).get('/api/notifications?readOnly=true&unreadOnly=true').expect(400);
  });
  it('ordinary read, dismiss and delete writes cannot target admin-only records', async () => {
    await request(app).put('/api/notifications/n1/read').expect(200);
    await request(app).put('/api/notifications/n1/dismiss').expect(200);
    await request(app).put('/api/notifications/mark-all-read').expect(200);
    await request(app).delete('/api/notifications/n1').expect(200);
    await request(app).delete('/api/notifications').expect(200);
    for (const method of [mockMarkAsRead, mockDismiss, mockDelete]) {
      expect(method).toHaveBeenCalledWith('n1', 'user-1', { excludeCategories: ['admin'] });
    }
    expect(mockMarkAllAsRead).toHaveBeenCalledWith('user-1', { excludeCategories: ['admin'] });
    expect(mockDeleteAll).toHaveBeenCalledWith('user-1', { excludeCategories: ['admin'] });
  });
  it('an old tab cannot delete all notifications belonging to a different signed-in account', async () => {
    await request(app)
      .delete('/api/notifications')
      .set('X-Notification-Account', 'user-2')
      .expect(409);
    expect(mockDeleteAll).not.toHaveBeenCalled();
  });

  it('passes excludeCategories: ["admin"] through to getUnreadCount', async () => {
    const res = await request(app).get('/api/notifications/unread-count');

    expect(res.status).toBe(200);
    expect(mockGetUnreadCount).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ excludeCategories: ['admin'] })
    );
  });
});
