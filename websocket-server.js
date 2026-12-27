/**
 * EventFlow WebSocket Server (v1)
 * Real-time notifications and messaging system
 *
 * @deprecated WebSocket Server v1 is deprecated.
 * Use WebSocket Server v2 (websocket-server-v2.js) instead.
 *
 * v1 is maintained for backwards compatibility only.
 * Set WEBSOCKET_MODE=v2 (default) for enhanced features:
 * - Real-time messaging with typing indicators
 * - Read receipts and presence tracking
 * - Emoji reactions
 * - Redis adapter support for clustering
 *
 * v1 will be removed in a future major version.
 * @see websocket-server-v2.js
 * @see REALTIME_MESSAGING.md
 */

'use strict';
const logger = require('./utils/logger.js');

const { Server } = require('socket.io');
// eslint-disable-next-line node/no-unpublished-require, node/no-missing-require
const { getBaseUrl } = require('./utils/config');
const {
  socketClaimsFromCookie,
  socketClaimsFromToken,
  verifySocketSession,
} = require('./utils/wsAuth');

// Shared symbol for preventing duplicate Socket.IO servers across v1 and v2
// This prevents the "server.handleUpgrade() was called more than once" error
const WS_SERVER_INITIALIZED = Symbol.for('eventflow.wsServerInitialized');

class WebSocketServer {
  constructor(httpServer) {
    // Show deprecation warning
    logger.warn('⚠️  DEPRECATION WARNING: WebSocket Server v1 is deprecated');
    logger.warn('   Please migrate to v2 by setting WEBSOCKET_MODE=v2');
    logger.warn('   v1 will be removed in a future major version');
    logger.warn('   See REALTIME_MESSAGING.md for migration guide');

    // Guard against multiple instantiations on the same server (v1 or v2)
    if (httpServer[WS_SERVER_INITIALIZED]) {
      logger.warn('⚠️  WebSocket Server already initialized for this HTTP server');
      throw new Error('WebSocket Server already initialized for this HTTP server');
    }

    this.io = new Server(httpServer, {
      cors: {
        origin: getBaseUrl(),
        methods: ['GET', 'POST'],
        credentials: true,
      },
      pingTimeout: 60000,
      pingInterval: 25000,
      // Explicitly configure allowed transports
      transports: ['websocket', 'polling'],
    });

    // Mark server as having WebSocket initialized (shared guard with v2)
    httpServer[WS_SERVER_INITIALIZED] = true;

    // NOTE: In-memory Map for tracking user sockets
    // This will be cleared on server restart. For production environments
    // with multiple server instances, consider using Redis or another
    // persistent storage solution with Socket.IO Redis adapter
    this.userSockets = new Map(); // userId -> Set of socket IDs
    this.init();
  }

  init() {
    this.io.use(async (socket, next) => {
      const claims = socketClaimsFromCookie(socket.handshake.headers.cookie);
      if (await this.currentSocketIdentity(claims)) {
        socket.sessionClaims = claims;
      }
      next();
    });

    this.io.on('connection', socket => {
      logger.info(`WebSocket connected: ${socket.id}`);

      // Handle connection errors
      socket.on('error', error => {
        logger.error(`WebSocket error on socket ${socket.id}:`, error.message);
      });

      // No room access before a genuine current account is verified. The
      // explicit auth event rechecks cookie credentials as well as token auth.
      socket.on('auth', async data => {
        const claims = socket.sessionClaims || socketClaimsFromToken(data?.token);
        if (!claims) {
          socket.emit('auth:error', { error: 'Invalid or missing token' });
          return;
        }
        const identity = await this.currentSocketIdentity(claims);
        if (!identity || (socket.userId && socket.userId !== identity.id)) {
          socket.emit('auth:error', { error: 'This account is not allowed to connect' });
          if (socket.userId) {
            socket.disconnect(true);
          }
          socket.sessionClaims = null;
          return;
        }
        const userId = identity.id;
        socket.sessionClaims = claims;

        socket.userId = userId;

        if (!this.userSockets.has(userId)) {
          this.userSockets.set(userId, new Set());
        }
        this.userSockets.get(userId).add(socket.id);

        socket.join(`user:${userId}`);
        socket.emit('auth:success', { userId });

        logger.info(`User ${userId} authenticated on socket ${socket.id}`);
      });

      // Handle joining rooms (for suppliers, events, etc.)
      //
      // Security: `user:${userId}` rooms carry a user's private notifications/messages
      // (auto-joined on successful auth, above) — never let a client join one of those
      // rooms on request, or any unauthenticated socket join anything, or it becomes an
      // IDOR letting one user read another user's private realtime events.
      socket.on('join', room => {
        if (!socket.userId) {
          socket.emit('room:error', { error: 'unauthenticated' });
          return;
        }
        if (
          typeof room !== 'string' ||
          !/^(?:lobby|(?:supplier|event):[A-Za-z0-9_-]{1,128})$/u.test(room)
        ) {
          socket.emit('room:error', { room, error: 'forbidden' });
          logger.warn(`Socket ${socket.id} denied joining reserved/invalid room: ${room}`);
          return;
        }
        socket.join(room);
        logger.info(`Socket ${socket.id} joined room: ${room}`);
      });

      // Handle leaving rooms
      socket.on('leave', room => {
        socket.leave(room);
        logger.info(`Socket ${socket.id} left room: ${room}`);
      });

      // The legacy V1 private protocol had no participant or durable-message
      // authorization. No active V4 client uses it; reject rather than allow
      // arbitrary private-room subscriptions and recipient spoofing.
      // Current V2 implements the authenticated participant-aware protocol.
      socket.on('messenger:join', data => {
        const conversationId = data?.conversationId;
        if (typeof conversationId !== 'string' || !conversationId) {
          return;
        }
        socket.emit('messenger:join-error', {
          conversationId,
          error: socket.userId ? 'upgrade_required' : 'unauthenticated',
        });
      });

      [
        'message:send',
        'typing:start',
        'typing:stop',
        'reaction:updated',
        'messenger:leave',
        'messenger:typing',
        'messenger:message',
      ].forEach(event => {
        socket.on(event, () => {
          socket.emit('message:error', { error: 'upgrade_required' });
        });
      });

      // Handle disconnection
      socket.on('disconnect', () => {
        if (socket.userId) {
          const sockets = this.userSockets.get(socket.userId);
          if (sockets) {
            sockets.delete(socket.id);
            if (sockets.size === 0) {
              this.userSockets.delete(socket.userId);
            }
          }
        }
        logger.info(`WebSocket disconnected: ${socket.id}`);
      });
    });
  }

  currentSocketIdentity(claims) {
    return verifySocketSession(claims);
  }

  disconnectUser(userId) {
    const socketIds = [...(this.userSockets.get(userId) || [])];
    this.io.in(`user:${userId}`).disconnectSockets(true);
    return socketIds.length;
  }

  // Send notification to specific user
  sendNotification(userId, notification) {
    this.io.to(`user:${userId}`).emit('notification', notification);
  }

  // Send notification to all users in a room
  sendRoomNotification(room, notification) {
    this.io.to(room).emit('notification', notification);
  }

  // Broadcast to all connected clients
  broadcast(event, data) {
    this.io.emit(event, data);
  }

  // Check if user is online
  isUserOnline(userId) {
    return this.userSockets.has(userId);
  }

  // Get online users count
  getOnlineUsersCount() {
    return this.userSockets.size;
  }

  /**
   * Emit event to a specific user (all their sockets)
   * @param {string} userId - Target user ID
   * @param {string} event - Event name
   * @param {Object} data - Event data
   */
  emitToUser(userId, event, data) {
    this.io.to(`user:${userId}`).emit(event, data);
  }

  /**
   * Emit event to a room
   * @param {string} room - Room name
   * @param {string} event - Event name
   * @param {Object} data - Event data
   */
  emitToRoom(room, event, data) {
    this.io.to(room).emit(event, data);
  }
}

module.exports = WebSocketServer;
