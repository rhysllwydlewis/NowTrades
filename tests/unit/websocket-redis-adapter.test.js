/**
 * Covers the Socket.IO Redis adapter wiring in websocket-server-v2.js: when
 * REDIS_URL is set and @socket.io/redis-adapter is installed, both the pub
 * client and its duplicated sub client must have an 'error' listener attached
 * (ioredis logs "[ioredis] Unhandled error event" straight to stderr for any
 * connection with none), so a connection blip routes through the app logger
 * instead of raw stderr.
 */

'use strict';

const http = require('http');

describe('WebSocket Server v2 Redis adapter error handling', () => {
  const originalEnv = process.env;
  let mockPubClient;
  let mockSubClient;
  let loggerMock;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv, REDIS_URL: 'redis://redis.internal:6379' };

    mockSubClient = {
      on: jest.fn(),
      status: 'reconnecting',
      quit: jest.fn(),
      disconnect: jest.fn(),
    };
    mockPubClient = {
      on: jest.fn(),
      duplicate: jest.fn(() => mockSubClient),
      status: 'ready',
      quit: jest.fn().mockResolvedValue('OK'),
      disconnect: jest.fn(),
    };

    jest.doMock('ioredis', () => jest.fn().mockImplementation(() => mockPubClient));
    jest.doMock('@socket.io/redis-adapter', () => ({
      createAdapter: jest.fn(() => jest.fn()),
    }));

    loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    jest.doMock('../../utils/logger', () => loggerMock);
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.dontMock('ioredis');
    jest.dontMock('@socket.io/redis-adapter');
    jest.dontMock('../../utils/logger');
  });

  it('creates no connection on import and installs the publisher listener when started', () => {
    const WebSocketServerV2 = require('../../websocket-server-v2');
    expect(mockPubClient.on).not.toHaveBeenCalled();

    const ws = new WebSocketServerV2(http.createServer());
    expect(ws.redisPublisher).toBe(mockPubClient);

    expect(mockPubClient.on).toHaveBeenCalledWith('error', expect.any(Function));
    const handler = mockPubClient.on.mock.calls.find(call => call[0] === 'error')[1];
    handler(new Error('connect ECONNREFUSED 10.0.0.1:6379'));

    expect(loggerMock.warn).toHaveBeenCalledWith('WebSocket Redis client error', {
      error: 'connect ECONNREFUSED 10.0.0.1:6379',
    });
  });

  it('attaches an error listener to the duplicated sub client on server init', () => {
    const WebSocketServerV2 = require('../../websocket-server-v2');
    const server = http.createServer();

    // eslint-disable-next-line no-new
    new WebSocketServerV2(server, null, null);

    expect(mockPubClient.duplicate).toHaveBeenCalled();
    expect(mockSubClient.on).toHaveBeenCalledWith('error', expect.any(Function));
    const handler = mockSubClient.on.mock.calls.find(call => call[0] === 'error')[1];
    handler(new Error('connect ECONNREFUSED 10.0.0.1:6379'));

    expect(loggerMock.warn).toHaveBeenCalledWith('WebSocket Redis subscriber client error', {
      error: 'connect ECONNREFUSED 10.0.0.1:6379',
    });
  });
  it('awaits Socket.IO closure, closes both Redis clients once, and does not retry a disconnected client', async () => {
    const WebSocketServerV2 = require('../../websocket-server-v2');
    const ws = new WebSocketServerV2(http.createServer());
    let finishSocketClose;
    ws.io.close = jest.fn(
      () =>
        new Promise(resolve => {
          finishSocketClose = resolve;
        })
    );

    const shutdown = ws.shutdown();
    expect(ws.shutdown()).toBe(shutdown);
    expect(mockPubClient.quit).not.toHaveBeenCalled();
    expect(mockSubClient.disconnect).not.toHaveBeenCalled();

    finishSocketClose();
    await shutdown;
    expect(ws.io.close).toHaveBeenCalledTimes(1);
    expect(mockPubClient.quit).toHaveBeenCalledTimes(1);
    expect(mockPubClient.disconnect).toHaveBeenCalledTimes(1);
    expect(mockSubClient.quit).not.toHaveBeenCalled();
    expect(mockSubClient.disconnect).toHaveBeenCalledTimes(1);
  });
});
