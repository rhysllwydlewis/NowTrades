'use strict';

// Exercise the Redis command path against an inert map, not a real shared queue.
test('only the original logical attempt can retry the same content in the Redis path', async () => {
  const previous = process.env.REDIS_URL;
  process.env.REDIS_URL = 'redis://127.0.0.1:1';
  const fields = new Map();
  const redis = {
    on: jest.fn(),
    expire: jest.fn().mockResolvedValue(1),
    async hsetnx(key, field, value) {
      const id = JSON.stringify([key, field]);
      if (fields.has(id)) {
        return 0;
      }
      fields.set(id, value);
      return 1;
    },
    hget: async (key, field) => fields.get(JSON.stringify([key, field])) ?? null,
  };
  try {
    jest.resetModules();
    jest.doMock('ioredis', () => jest.fn(() => redis));
    const { checkDuplicate } = require('../../services/spamDetection');
    const check = attempt => checkDuplicate('synthetic-sender', 'the same text', 5, attempt);
    expect(await check('original-attempt')).toBe(false);
    expect(await check('other-attempt')).toBe(true);
    expect(await check('other-attempt')).toBe(true);
    expect(await check('original-attempt')).toBe(false);
    expect(await check(null)).toBe(true);
    expect(redis.expire).toHaveBeenCalledWith('spam:dup:synthetic-sender', 50);
    expect(await checkDuplicate('other-synthetic-sender', 'the same text', 5, null)).toBe(false);
    expect(await checkDuplicate('other-synthetic-sender', 'the same text', 5, null)).toBe(true);
  } finally {
    if (previous === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = previous;
    }
    jest.dontMock('ioredis');
    jest.resetModules();
  }
});
