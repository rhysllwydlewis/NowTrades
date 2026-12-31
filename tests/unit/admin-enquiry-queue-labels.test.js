'use strict';

jest.mock('../../db-unified', () => ({
  read: jest.fn(),
  find: jest.fn(),
  getDatabaseType: jest.fn(),
}));
const db = require('../../db-unified');
const { getAdminQueueNotifications } = require('../../routes/admin-notification-work-queue');

const at = '2026-12-30T00:00:00.000Z';

beforeEach(() => {
  jest.resetAllMocks();
  db.getDatabaseType.mockReturnValue('mongodb');
  db.read.mockImplementation(async collection =>
    collection === 'tickets'
      ? []
      : [
          {
            id: 'site-1',
            senderType: 'external',
            senderName: 'Synthetic site visitor',
            subject: 'Site contact',
            status: 'new',
            createdAt: at,
          },
          { id: 'site-2', status: 'closed', createdAt: at },
        ]
  );
  db.find.mockResolvedValue([
    { id: 'partner-1', source: 'vexi', status: 'new', receivedAt: at },
    { id: 'partner-2', source: 'chlo', status: 'replied', receivedAt: at },
  ]);
});

test('separate contact form and partner queues carry their true labels, destinations and counts', async () => {
  const items = await getAdminQueueNotifications();
  expect(items).toHaveLength(2);
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'admin-queue-contact-enquiries',
        title: '1 new contact form enquiry',
        actionUrl: '/admin-tickets?tab=contacts',
        metadata: expect.objectContaining({ queueType: 'contact_enquiries', count: 1 }),
      }),
      expect.objectContaining({
        id: 'admin-queue-external-contacts',
        title: '1 new external enquiry',
        actionUrl: '/admin-tickets?tab=external',
        metadata: expect.objectContaining({ queueType: 'external_contacts', count: 1 }),
      }),
    ])
  );
  expect(db.find).toHaveBeenCalledWith(
    'external_contacts',
    { status: 'new' },
    { throwOnError: true, requireCurrent: true }
  );
});

test('offline store keeps the first-party queue without pretending external storage exists', async () => {
  db.getDatabaseType.mockReturnValue('local');
  const items = await getAdminQueueNotifications();
  expect(items).toEqual([
    expect.objectContaining({
      title: '1 new contact form enquiry',
      actionUrl: '/admin-tickets?tab=contacts',
    }),
  ]);
  expect(db.find).not.toHaveBeenCalled();
});

test('hosted external queue outage is not reported as a confirmed empty queue', async () => {
  db.find.mockRejectedValue(new Error('Synthetic unavailable queue'));
  await expect(getAdminQueueNotifications()).rejects.toThrow('Synthetic unavailable queue');
});
