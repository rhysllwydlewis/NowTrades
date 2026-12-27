'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { randomBytes, timingSafeEqual } = require('crypto');
const { authRequired, getUserFromCookie } = require('../middleware/auth');
const { getToken } = require('../middleware/csrf');
const { hasRecentOtp, hasCurrentOtpAccount } = require('../middleware/exchangeSession');
const {
  localPreviewRequestAllowed,
  localPreviewSameOriginRequest,
  localPreviewIdentity,
} = require('../middleware/exchangeLocalPreview');
const {
  hostedBoundaryRequired,
  hostedPreviewReady,
  hostedPreviewOrigin,
  exchangeSandboxEnabled,
  hostedPreviewRequestAllowed,
  hostedPreviewUserAllowed,
  hostedPreviewIdentity,
} = require('../middleware/exchangeHostedPreview');
const docs = require('../services/exchange/documents');
const { createStore } = require('../services/exchange/store');
// Load domain only for active sandboxes; core auth and static site remain isolated.
const model = () => require('../services/exchange/service');
const envIds = key =>
  String(process.env[key] || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
const KNOWN_SCOPES = new Set([
  'verify',
  'match',
  'review',
  'escrow',
  'support',
  'audit',
  'rules',
  'access',
  'finance',
]);
function configuredScopes(id) {
  try {
    const value = JSON.parse(process.env.EXCHANGE_ADMIN_SCOPES || '{}');
    return Object.hasOwn(value, id) && Array.isArray(value[id])
      ? value[id].filter(s => KNOWN_SCOPES.has(s))
      : [];
  } catch {
    return [];
  }
}
function getMode() {
  return exchangeSandboxEnabled() ? 'sandbox' : 'disabled';
}
function normalAuth(req, res, next) {
  const signed = getUserFromCookie(req);
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    return res
      .status(503)
      .json({ code: 'AUTH_UNAVAILABLE', error: 'Secure session configuration required.' });
  }
  if (!signed || signed.requires2FA || signed.purpose || typeof signed.id !== 'string') {
    return res
      .status(401)
      .json({ code: 'AUTH_REQUIRED', error: 'Sign in with a completed session.' });
  }
  req.exchangeMfa = hasRecentOtp(signed);
  return authRequired(req, res, async () => {
    // Invite claims are bound to the current verified account email, not a stale
    // login-time claim after an address change.
    try {
      const user = await require('../db-unified').findOne('users', { id: req.user.id });
      if (!user || user.verified !== true) {
        return res.status(403).json({
          code: 'VERIFIED_EMAIL_REQUIRED',
          error: 'A verified account email is required.',
        });
      }
      if (user.twoFactorEnabled !== true) {
        return res.status(403).json({
          code: 'MFA_REQUIRED',
          error: 'Two-factor authentication must still be enabled.',
        });
      }
      const { getAccountRestriction, restrictionBody } = require('../utils/accountRestriction');
      const restriction = getAccountRestriction(user);
      if (restriction) {
        return res.status(403).json(restrictionBody(restriction));
      }
      if (hostedBoundaryRequired() && !hostedPreviewUserAllowed(user)) {
        return res.status(403).json({
          code: 'SANDBOX_ACCESS_REQUIRED',
          error: 'This account does not have access to the Exchange sandbox.',
        });
      }
      req.exchangeMfa = hasCurrentOtpAccount(signed, user);
      req.user.role = user.role;
      req.user.email = user.email;
      return next();
    } catch {
      return res
        .status(503)
        .json({ code: 'AUTH_UNAVAILABLE', error: 'Could not verify the account.' });
    }
  });
}
function checkCsrf(req, res, next) {
  const cookie = req.cookies?.csrf,
    header = req.get('X-CSRF-Token');
  const origin = req.get('Origin');
  if (origin) {
    let match = false;
    try {
      if (hostedBoundaryRequired()) {
        // The HTTPS staging gateway terminates TLS before Express. Compare
        // with the pinned canonical origin rather than trusting proxy headers.
        match = origin === hostedPreviewOrigin()?.origin && hostedPreviewRequestAllowed(req);
      } else {
        const parsedOrigin = new URL(origin);
        match =
          ['http:', 'https:'].includes(parsedOrigin.protocol) &&
          parsedOrigin.host === req.get('host') &&
          parsedOrigin.protocol === `${req.protocol}:`;
      }
    } catch {
      /* Not a valid origin. */
    }
    if (!match) {
      return res
        .status(403)
        .json({ error: 'Same-origin request required.', code: 'INVALID_ORIGIN' });
    }
  }
  if (
    req.get('Sec-Fetch-Site') === 'cross-site' ||
    typeof cookie !== 'string' ||
    typeof header !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(cookie) ||
    !/^[a-f0-9]{64}$/u.test(header) ||
    !timingSafeEqual(Buffer.from(header), Buffer.from(cookie))
  ) {
    return res
      .status(403)
      .json({ error: 'Reload the page to refresh your security token.', code: 'CSRF_REQUIRED' });
  }
  return next();
}
// A stale tab must not accidentally create an order or upload evidence under
// a different logged-in account merely because the shared browser cookie changed.
function checkExpectedActor(req, res, next) {
  const expected = req.get('X-Exchange-Actor');
  if (
    (expected !== undefined || req.get('Sec-Fetch-Mode')) &&
    expected !== req.exchangeIdentity.id
  ) {
    return res.status(409).json({
      code: 'SESSION_CHANGED',
      error: 'The signed-in account changed. Reload Exchange before making changes.',
    });
  }
  return next();
}
function createExchangeRouter(options = {}) {
  const router = express.Router(),
    mode = options.getMode || getMode,
    auth = options.authenticate || normalAuth;
  const ordinaryStore = options.store || createStore();
  let hostedStore = null;
  const selectStore = () => {
    if (!hostedBoundaryRequired()) {
      return ordinaryStore;
    }
    if (!hostedPreviewReady()) {
      throw Error('Hosted Exchange store unavailable');
    }
    hostedStore ||= require('../services/exchange/hosted-store').createHostedStore();
    return hostedStore;
  };
  const store = {
    read: () => selectStore().read(),
    change: transform => selectStore().change(transform),
  };
  const now = () => {
    const value = options.now?.() ?? Date.now();
    return new Date(value).toISOString();
  };
  const token = (req, res) => {
    if (!/^[a-f0-9]{64}$/u.test(req.cookies?.csrf || '')) {
      if (req.cookies) {
        delete req.cookies.csrf;
        delete req.cookies.csrfToken;
      }
    }
    return getToken(req, res);
  };
  const run = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
  const inviteeRecord =
    options.lookupInvitee || (id => require('../db-unified').findOne('users', { id }));
  async function recheckInvitee(identity, command) {
    if (
      command.type !== 'APPROVE_MEMBER' ||
      !identity.isStaff ||
      !identity.scopes.includes('verify')
    ) {
      return;
    }
    const stored = await store.read();
    const invitation = stored.extras.invites.find(
      i => i.id === command.payload.inviteId && i.status === 'awaiting-approval'
    );
    if (!invitation?.claimedBy) {
      return;
    }
    const id = invitation.claimedBy;
    const members = options.memberUserIds || envIds('EXCHANGE_SANDBOX_USER_IDS');
    const admins = options.adminUserIds || envIds('EXCHANGE_ADMIN_USER_IDS');
    const account = await inviteeRecord(id);
    if (
      !account ||
      account.id !== id ||
      !members.includes(id) ||
      (account.role === 'admin' && admins.includes(id)) ||
      account.verified !== true ||
      account.twoFactorEnabled !== true ||
      require('../utils/accountRestriction').getAccountRestriction(account) ||
      typeof account.email !== 'string' ||
      (hostedBoundaryRequired() && hostedPreviewUserAllowed(account) !== '/exchange')
    ) {
      return;
    }
    identity.invitee = { id, email: account.email.toLowerCase(), eligible: true };
  }
  const getIdentity = req => {
    const id = req.user?.id;
    const admins = options.adminUserIds || envIds('EXCHANGE_ADMIN_USER_IDS'),
      members = options.memberUserIds || envIds('EXCHANGE_SANDBOX_USER_IDS');
    if (!id) {
      return null;
    }
    const isStaff = req.user.role === 'admin' && admins.includes(id);
    if (!isStaff && !members.includes(id)) {
      return null;
    }
    const scopes = isStaff ? options.adminScopes?.[id] || configuredScopes(id) : [];
    return { id, isStaff, scopes, mfa: req.exchangeMfa === true, email: req.user.email };
  };
  router.use((req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    res.vary('Cookie');
    next();
  });
  // The public signal contains no identity, configuration or workspace data.
  router.get('/availability', (req, res) => {
    const valid = hostedBoundaryRequired()
      ? hostedPreviewRequestAllowed(req)
      : localPreviewRequestAllowed(req) && localPreviewSameOriginRequest(req);
    return res
      .status(valid ? 200 : 404)
      .json({ available: Boolean(valid && mode() === 'sandbox') });
  });
  // This endpoint reveals no identity, organisation, scopes or workspace data.
  // It is solely an explicitly isolated preview navigation hint, not an authentication or
  // authorisation bypass. Server-rendered pages and normal API routes still
  // independently require their ordinary current OTP session.
  router.get(
    '/navigation',
    run(async (req, res) => {
      const isHosted = hostedBoundaryRequired();
      const valid = isHosted
        ? hostedPreviewRequestAllowed(req)
        : localPreviewRequestAllowed(req) && localPreviewSameOriginRequest(req);
      if (!valid) {
        return res.status(404).json({ eligible: false });
      }
      try {
        const identity = await (isHosted ? hostedPreviewIdentity(req) : localPreviewIdentity(req));
        if (!identity || !['/exchange', '/exchange-admin'].includes(identity.target)) {
          return res.status(404).json({ eligible: false });
        }
        return res.json({
          eligible: true,
          target: identity.target,
          requiresReauth: !hasCurrentOtpAccount(identity.claims, identity.user),
        });
      } catch {
        // Fail closed without disclosing database details.
        return res.status(503).json({ eligible: false });
      }
    })
  );
  router.use((req, res, next) => {
    if (hostedBoundaryRequired()) {
      return hostedPreviewRequestAllowed(req)
        ? next()
        : res.status(404).json({ code: 'NOT_FOUND', error: 'Exchange route not found.' });
    }
    if (process.env.EXCHANGE_LOCAL_PREVIEW !== 'true') {
      return next();
    }
    // Development CORS is deliberately permissive for the rest of NowTrades.
    // Local Exchange reads and writes must independently be same-origin. In
    // particular, a sibling loopback port shares host-only session cookies.
    return localPreviewRequestAllowed(req) && localPreviewSameOriginRequest(req)
      ? next()
      : res.status(404).json({ code: 'NOT_FOUND', error: 'Exchange route not found.' });
  });
  router.get('/session', (req, res, next) => {
    if (mode() !== 'sandbox') {
      return res.json({ mode: 'disabled', authenticated: false, actor: null, capabilities: [] });
    }
    if (!options.authenticate && !req.cookies?.token) {
      return res.json({
        mode: 'sandbox',
        authenticated: false,
        actor: null,
        capabilities: [],
        csrfToken: token(req, res),
      });
    }
    return next();
  });
  router.use((req, res, next) =>
    mode() === 'sandbox'
      ? next()
      : res
          .status(503)
          .json({ mode: 'disabled', code: 'EXCHANGE_DISABLED', error: 'The Exchange is not open.' })
  );
  router.use(auth);
  router.use((req, res, next) => {
    req.exchangeIdentity = getIdentity(req);
    if (!req.exchangeIdentity) {
      return res.status(403).json({
        error: 'This account does not have access to the Exchange sandbox.',
        code: 'SANDBOX_ACCESS_REQUIRED',
      });
    }
    if (!req.exchangeIdentity.mfa) {
      return res.status(403).json({
        error: 'Sign in again with two-factor authentication to enter the Exchange sandbox.',
        code: 'MFA_REQUIRED',
      });
    }
    return next();
  });
  router.get(
    '/session',
    run(async (req, res) => {
      const data = await store.read(),
        actor = model().actorFor(data.extras, req.exchangeIdentity);
      return res.json({
        mode: 'sandbox',
        authenticated: true,
        actor,
        csrfToken: token(req, res),
        capabilities: ['sandbox'],
      });
    })
  );
  router.get(
    '/workspace',
    run(async (req, res) => {
      const data = await store.read(),
        actor = model().actorFor(data.extras, req.exchangeIdentity);
      return res.json(model().projected(data, actor, now()));
    })
  );
  router.get('/document-samples/evidence.:ext', (req, res) => {
    const sample = docs.safeSample(req.params.ext);
    return res.attachment(`evidence.${req.params.ext}`).type(sample.type).send(sample.bytes);
  });
  router.get(
    '/documents/:id',
    run(async (req, res) => {
      const data = await store.read(),
        initialActor = model().actorFor(data.extras, req.exchangeIdentity);
      const id = req.params.id,
        file = id.startsWith('evidence-')
          ? docs.download(data, initialActor, id, now())
          : {
              type: 'text/plain',
              name: `exchange-${id}.txt`,
              bytes: model().exportDocument(data, initialActor, id, now()),
            };
      // Recheck authorisation in the same CAS snapshot as the access log.
      const audit = await store.change(input => {
        const actor = model().actorFor(input.extras, req.exchangeIdentity);
        const final = id.startsWith('evidence-')
          ? docs.download(input, actor, id, now())
          : {
              type: 'text/plain',
              name: file.name,
              bytes: model().exportDocument(input, actor, id, now()),
            };
        const next = structuredClone(input);
        next.extras.audit.push({
          id: randomBytes(12).toString('hex'),
          actorId: actor.id,
          orgId: actor.orgId,
          type: 'DOCUMENT_DOWNLOADED',
          resourceId: id,
          createdAt: now(),
        });
        return { data: next, result: final };
      });
      return res
        .attachment(audit.result.name)
        .type(audit.result.type)
        .send(Buffer.from(audit.result.bytes));
    })
  );
  const writes = rateLimit({
    windowMs: 60000,
    max: 50,
    keyGenerator: req => req.exchangeIdentity.id,
    standardHeaders: true,
    legacyHeaders: false,
    message: { code: 'RATE_LIMITED', error: 'Too many changes. Please wait a minute.' },
  });
  router.post(
    '/documents',
    writes,
    checkExpectedActor,
    checkCsrf,
    express.json({ limit: '96kb' }),
    run(async (req, res) => {
      if (!req.is('application/json')) {
        return res.status(415).json({ code: 'JSON_REQUIRED', error: 'Use application/json.' });
      }
      if (
        Number(req.get('Content-Length')) > 96 * 1024 ||
        Buffer.byteLength(JSON.stringify(req.body || {})) > 96 * 1024
      ) {
        return res
          .status(413)
          .json({ code: 'REQUEST_TOO_LARGE', error: 'Request exceeds the size limit.' });
      }
      const fields = docs.validateUpload(req.body);
      const { data, result } = await store.change(input =>
        docs.storeUpload(input, model().actorFor(input.extras, req.exchangeIdentity), fields, now())
      );
      return res.json({
        result,
        workspace: model().projected(
          data,
          model().actorFor(data.extras, req.exchangeIdentity),
          now()
        ),
      });
    })
  );
  router.post(
    '/commands',
    writes,
    checkExpectedActor,
    checkCsrf,
    express.json({ limit: '16kb' }),
    run(async (req, res) => {
      if (!req.is('application/json')) {
        return res.status(415).json({ code: 'JSON_REQUIRED', error: 'Use application/json.' });
      }
      if (
        Number(req.get('Content-Length')) > 16384 ||
        Buffer.byteLength(JSON.stringify(req.body || {})) > 16384
      ) {
        return res
          .status(413)
          .json({ code: 'REQUEST_TOO_LARGE', error: 'Request exceeds the size limit.' });
      }
      const command = model().parseCommand(req.body);
      await recheckInvitee(req.exchangeIdentity, command);
      const { data, result } = await store.change(prev =>
        model().execute(prev, req.exchangeIdentity, command, now())
      );
      return res.json({
        result,
        workspace: model().projected(
          data,
          model().actorFor(data.extras, req.exchangeIdentity),
          now()
        ),
      });
    })
  );
  router.use((_req, res) =>
    res.status(404).json({ code: 'NOT_FOUND', error: 'Exchange route not found.' })
  );
  router.use((err, _req, res, _next) => {
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({
        code: typeof err.code === 'string' ? err.code : 'INVALID_REQUEST',
        error: err.code ? err.message : 'Invalid request.',
      });
    }
    const reference = randomBytes(6).toString('hex');
    require('../utils/logger').error('Exchange operation unavailable', {
      reference,
      kind: err.name || 'Error',
    });
    return res.status(503).json({
      code: 'EXCHANGE_UNAVAILABLE',
      error: 'Exchange temporarily unavailable.',
      reference,
    });
  });
  return router;
}
module.exports = createExchangeRouter();
module.exports.createExchangeRouter = createExchangeRouter;
module.exports.getMode = getMode;
