/**
 * Unit tests for routes/admin-campaigns.js collectRecipients()
 *
 * Regression coverage for a bug where account-level marketing consent
 * (`users.notify_marketing`/`marketingOptIn`) and newsletter consent
 * (`newsletterSubscribers.status`) were checked independently — so
 * unsubscribing via one store did not suppress sends sourced from the
 * other store for the same email address.
 */

'use strict';

jest.mock('../../db-unified', () => ({
  read: jest.fn(),
}));

const dbUnified = require('../../db-unified');
jest.mock('../../utils/postmark', () => ({
  generateUnsubscribeToken: jest.fn(() => 'fixture-token'),
  sendMail: jest.fn(async () => ({ messageId: 'fixture-only' })),
}));
const postmark = require('../../utils/postmark');
const { collectRecipients, sendCampaign } = require('../../routes/admin-campaigns');

function setupDb({ users = [], newsletterSubscribers = [] }) {
  dbUnified.read.mockImplementation(async collection => {
    if (collection === 'users') {
      return users;
    }
    if (collection === 'newsletterSubscribers') {
      return newsletterSubscribers;
    }
    return [];
  });
}

describe('collectRecipients', () => {
  afterEach(() => jest.clearAllMocks());

  it('excludes a newsletter-unsubscribed address from the marketing audience', async () => {
    setupDb({
      users: [{ id: 'u1', email: 'dual@example.com', name: 'Dual', notify_marketing: true }],
      newsletterSubscribers: [{ email: 'dual@example.com', status: 'unsubscribed' }],
    });

    const recipients = await collectRecipients('marketing');
    expect(recipients).toHaveLength(0);
  });

  it('excludes an account-unsubscribed address from the newsletter audience', async () => {
    setupDb({
      users: [{ id: 'u1', email: 'dual@example.com', emailUnsubscribed: true }],
      newsletterSubscribers: [{ email: 'dual@example.com', status: 'active' }],
    });

    const recipients = await collectRecipients('newsletter');
    expect(recipients).toHaveLength(0);
  });

  it('still includes an address that opted in on one store and has no record in the other', async () => {
    setupDb({
      users: [{ id: 'u1', email: 'marketing-only@example.com', notify_marketing: true }],
      newsletterSubscribers: [],
    });

    const recipients = await collectRecipients('both');
    expect(recipients.map(r => r.email)).toEqual(['marketing-only@example.com']);
  });

  it('deduplicates an address opted in on both stores without double-suppressing it', async () => {
    setupDb({
      users: [{ id: 'u1', email: 'both@example.com', notify_marketing: true }],
      newsletterSubscribers: [{ email: 'both@example.com', status: 'active' }],
    });

    const recipients = await collectRecipients('both');
    expect(recipients).toHaveLength(1);
    expect(recipients[0].email).toBe('both@example.com');
  });
});

describe('marketing consent integrity', () => {
  afterEach(() => jest.clearAllMocks());

  it('fails closed instead of interpreting a missing consent source as empty', async () => {
    dbUnified.read.mockImplementation(async collection => {
      if (collection === 'newsletterSubscribers') {
        throw new Error('Unavailable');
      }
      return [{ email: 'fixture@example.test', marketingOptIn: true }];
    });
    await expect(collectRecipients('marketing')).rejects.toThrow('Unavailable');
    await expect(sendCampaign({ audience: 'marketing' })).rejects.toThrow('Unavailable');
    expect(postmark.sendMail).not.toHaveBeenCalled();
    expect(dbUnified.read).toHaveBeenCalledWith('newsletterSubscribers', {
      throwOnError: true,
      requireCurrent: true,
    });
  });

  it('excludes suspended, conflicting aliases and case-insensitive global opt-outs; deduplicates opted-in addresses', async () => {
    setupDb({
      users: [
        { email: ' Good@example.test ', notify_marketing: true },
        { email: 'good@example.test', marketingOptIn: true },
        { email: 'conflict@example.test', notify_marketing: false, marketingOptIn: true },
        { email: 'Suspended@example.test', marketingOptIn: true, suspended: true },
        { email: 'optout@example.test', marketingOptIn: true },
        { email: 'OPTOUT@example.test', emailUnsubscribed: true },
      ],
      newsletterSubscribers: [
        { email: 'suspended@example.test', status: 'active' },
        { email: ' good@EXAMPLE.test ', status: 'active' },
      ],
    });
    expect(await collectRecipients('marketing')).toEqual([
      { email: 'good@example.test', name: 'Subscriber' },
    ]);
    expect(await collectRecipients('both')).toEqual([
      { email: 'good@example.test', name: 'Subscriber' },
    ]);
  });

  it('uses effective restrictions and counts expired timed suspensions as restored', async () => {
    setupDb({
      users: [
        {
          email: 'restored@example.test',
          marketingOptIn: true,
          suspended: true,
          suspensionExpiresAt: '2001-01-01T00:00:00Z',
        },
        {
          email: 'held@example.test',
          marketingOptIn: true,
          suspended: true,
          suspensionExpiresAt: '2099-01-01T00:00:00Z',
        },
        { email: 'banned@example.test', marketingOptIn: true, banned: true },
      ],
    });
    expect((await collectRecipients('both')).map(x => x.email)).toEqual(['restored@example.test']);
  });

  it('honours a suppression added after the initial audience read but before provider handoff', async () => {
    const users = [{ email: 'fixture@example.test', marketingOptIn: true }];
    dbUnified.read.mockImplementation(async collection =>
      collection === 'users' ? users : [{ email: 'fixture@example.test', status: 'unsubscribed' }]
    );
    dbUnified.read.mockResolvedValueOnce(users).mockResolvedValueOnce([]);
    const result = await sendCampaign({ audience: 'marketing', subject: 'Fixture' });
    expect(result).toEqual({ sent: 0, failed: 1, total: 1 });
    expect(postmark.sendMail).not.toHaveBeenCalled();
  });

  it('skips remaining recipients if the immediate pre-handoff read is unavailable', async () => {
    dbUnified.read
      .mockResolvedValueOnce([{ email: 'fixture@example.test', marketingOptIn: true }])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce([]);
    expect(await sendCampaign({ audience: 'marketing', subject: 'Fixture' })).toEqual({
      sent: 0,
      failed: 1,
      total: 1,
    });
    expect(postmark.sendMail).not.toHaveBeenCalled();
  });
});
