/** @jest-environment node */
'use strict';

const http = require('http');
const jwt = require('jsonwebtoken');
const { io: connect } = require('socket.io-client');
const { ObjectId } = require('mongodb');

const mockLookup = jest.fn();
jest.mock('../../db-unified', () => ({
  findOne: async (_collection, { id }) => mockLookup(id),
}));
const WebSocketV1 = require('../../websocket-server');
const WebSocketV2 = require('../../websocket-server-v2');

const secret = 'socket-current-account-regression-only-32chars';
const issued = 1700000000000;
const timestamp = (id, changes = {}) => ({
  id,
  role: 'customer',
  ...changes,
});
const token = (identity = { id: 'customer-synthetic' }, overrides = {}) =>
  jwt.sign({ ...identity, auth_time: issued / 1000, auth_time_ms: issued, ...overrides }, secret, {
    expiresIn: '5m',
  });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const event = (socket, name, timeout = 2000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No ${name}`)), timeout);
    socket.once(name, payload => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

describe.each([
  ['V1', WebSocketV1],
  ['V2', WebSocketV2],
])('%s real Socket.IO session credential boundary', (name, SocketServer) => {
  let server;
  let ws;
  let port;
  const clients = [];
  let user;
  const participantId = new ObjectId().toHexString();
  const originalSecret = process.env.JWT_SECRET;
  beforeEach(async () => {
    delete process.env.REDIS_URL;
    process.env.JWT_SECRET = secret;
    user = timestamp('customer-synthetic');
    mockLookup.mockImplementation(async id => (id === user?.id ? user : null));
    server = http.createServer();
    ws = new SocketServer(server);
    if (name === 'V2') {
      ws.db = {
        collection: collection => ({
          findOne:
            collection === 'users'
              ? ({ id }) => mockLookup(id)
              : async query =>
                  query._id.toString() === participantId &&
                  query.participants.$elemMatch.userId === user.id
                    ? { _id: query._id }
                    : null,
        }),
      };
    }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  afterEach(async () => {
    clients.splice(0).forEach(client => client.close());
    if (name === 'V2') {
      await ws.shutdown();
    } else {
      await new Promise(resolve => ws.io.close(resolve));
    }
    if (server.listening) {
      await new Promise(resolve => server.close(resolve));
    }
    if (originalSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalSecret;
    }
    jest.clearAllMocks();
  });

  async function clientFor(credential, transport, expected, authAfterConnect) {
    const client = connect(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      autoConnect: false,
      ...(transport === 'cookie' ? { extraHeaders: { Cookie: `token=${credential}` } } : {}),
    });
    clients.push(client);
    const connected = event(client, 'connect');
    client.connect();
    await connected;
    if (authAfterConnect) {
      authAfterConnect();
    }
    const response = event(client, expected);
    client.emit(
      'auth',
      transport === 'cookie' ? { userId: 'customer-synthetic' } : { token: credential }
    );
    expect(await response).toEqual(expect.any(Object));
    return client;
  }

  async function assertNoPrivateNotifications(client) {
    const heard = jest.fn();
    client.on('notification:new', heard);
    ws.emitToUser('customer-synthetic', 'notification:new', { id: 'private-synthetic' });
    await delay(60);
    expect(heard).not.toHaveBeenCalled();
    expect(ws.isUserOnline('customer-synthetic')).toBe(false);
  }

  it.each(['cookie', 'token'])(
    'drops connected %s, rejects reused credential, accepts a new login',
    async transport => {
      const oldToken = token();
      const client = await clientFor(oldToken, transport, 'auth:success');
      const heard = event(client, 'notification:new');
      ws.emitToUser(user.id, 'notification:new', { id: 'allowed' });
      expect(await heard).toEqual({ id: 'allowed' });

      user = timestamp(user.id, { passwordChangedAt: new Date(issued + 1000).toISOString() });
      const disconnected = event(client, 'disconnect');
      ws.disconnectUser(user.id);
      await disconnected;
      const stale = await clientFor(oldToken, transport, 'auth:error');
      await assertNoPrivateNotifications(stale);
      stale.close();

      const fresh = token(
        { id: user.id },
        { auth_time: issued / 1000 + 2, auth_time_ms: issued + 2000 }
      );
      await clientFor(fresh, transport, 'auth:success');
      expect(ws.isUserOnline(user.id)).toBe(true);
    }
  );

  it('rechecks cookie proof at explicit authentication, not just handshake', async () => {
    const stale = await clientFor(token(), 'cookie', 'auth:error', () => {
      user = timestamp(user.id, { twoFactorChangedAt: new Date(issued + 1000).toISOString() });
    });
    await assertNoPrivateNotifications(stale);
  });

  it.each(['deleted', 'suspended', 'database failure', 'challenge'])(
    'rejects a %s account/credential',
    async kind => {
      let credential = token();
      if (kind === 'deleted') {
        user = null;
      }
      if (kind === 'suspended') {
        user.suspended = true;
      }
      if (kind === 'database failure') {
        mockLookup.mockRejectedValue(new Error('disconnected store'));
      }
      if (kind === 'challenge') {
        credential = token({ id: user.id }, { requires2FA: true });
      }
      const guest = await clientFor(credential, 'token', 'auth:error');
      await assertNoPrivateNotifications(guest);
    }
  );

  it('retains current legacy identity aliases, while private V4 joins stay participant scoped', async () => {
    const valid = await clientFor(token({ sub: user.id }), 'token', 'auth:success');
    if (name === 'V2') {
      valid.emit('messenger:v4:join-conversation', { conversationId: participantId });
      const until = Date.now() + 2000;
      const room = `conversation:v4:${participantId}`;
      while (!ws.io.sockets.adapter.rooms.get(room)?.has(valid.id) && Date.now() < until) {
        await delay(10);
      }
      expect(ws.io.sockets.adapter.rooms.get(room)?.has(valid.id)).toBe(true);
      const delivered = event(valid, 'messenger:v4:new-message');
      ws.emitToRoom(room, 'messenger:v4:new-message', { conversationId: participantId });
      expect(await delivered).toEqual({ conversationId: participantId });
      const disallowedId = new ObjectId().toHexString();
      const denied = event(valid, 'messenger:v4:join-error');
      valid.emit('messenger:v4:join-conversation', { conversationId: disallowedId });
      expect(await denied).toEqual(expect.objectContaining({ conversationId: disallowedId }));
    } else {
      const denied = event(valid, 'messenger:join-error');
      valid.emit('messenger:join', { conversationId: participantId });
      expect(await denied).toEqual({ conversationId: participantId, error: 'upgrade_required' });
    }
  });
});
