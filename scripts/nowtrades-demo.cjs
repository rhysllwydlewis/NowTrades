'use strict';

// Publicly accessible, isolated demonstration of the restored EventFlow application.
// Do not use this launcher for production or actual customer data.
const http = require('node:http');
const crypto = require('node:crypto');
const {
  previewReadiness,
  checkWithCleanup,
  closeFailedPreview,
  runPreviewChecks,
} = require('./nowtrades-preview-readiness.cjs');
const { checkMarketplaceListing } = require('./nowtrades-preview-marketplace.cjs');
const { enforcePreviewResponse } = require('./nowtrades-preview-response.cjs');
const { demoAccountEmails, findDemoAccount } = require('../utils/preview-demo-accounts.cjs');
if (!process.env.DATABASE_URL) throw Error('DATABASE_URL is required');
if (process.env.MONGODB_URI || process.env.MONGODB_LOCAL_URI)
  throw new Error('Database connection is forbidden in this preview');
process.env.NODE_ENV = 'development';
process.env.NOWTRADES_PRIVATE_DEMO = 'true';
process.env.JWT_SECRET = process.env.DEMO_JWT_SECRET || crypto.randomBytes(48).toString('hex');
process.env.OWNER_EMAIL = 'private-owner@example.invalid';
process.env.OWNER_PASSWORD =
  process.env.DEMO_OWNER_PASSWORD || crypto.randomBytes(32).toString('hex');
process.env.ADMIN_DOMAINS = '';
// Existing Render preview and future isolated Railway preview share this launcher.
const demoOrigin = new URL(
  process.env.DEMO_BASE_URL ||
    (process.env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
      : 'https://nowtrades-demo.onrender.com')
);
if (
  demoOrigin.protocol !== 'https:' ||
  demoOrigin.username ||
  demoOrigin.password ||
  demoOrigin.pathname !== '/' ||
  demoOrigin.search ||
  demoOrigin.hash ||
  ['nowtrades.com', 'www.nowtrades.com'].includes(demoOrigin.hostname)
) {
  throw Error('A non-production canonical HTTPS demo origin is required');
}
process.env.BASE_URL = demoOrigin.origin;
process.env.CANONICAL_BASE_URL = process.env.BASE_URL;
process.env.EMAIL_ENABLED = 'false';
process.env.WEBSOCKET_MODE = 'off';
// This compatibility backend supports actual PostgreSQL transactions.
process.env.MONGO_REPLICA_SET = 'true';
process.env.ALTCHA_HMAC_KEY = crypto
  .createHmac('sha256', process.env.JWT_SECRET)
  .update('private-preview-altcha')
  .digest('hex');
for (const key of Object.keys(process.env)) {
  if (/^(POSTMARK_|STRIPE_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_)/.test(key))
    delete process.env[key];
}
const port = Number(process.env.PORT || 3000);
// Rotate known seed-account passwords before serving the open demo.
const testPasswords = Object.fromEntries(
  ['admin', 'customer', 'supplier'].map(role => [
    role,
    `${crypto.randomBytes(32).toString('hex')}!aA1`,
  ])
);
const previewRoles = {};
const configuredSecrets = {
  admin: process.env.DEMO_FIXTURE_ADMIN_PASSWORD,
  customer: process.env.DEMO_CUSTOMER_PASSWORD,
  supplier: process.env.DEMO_TRADE_PASSWORD,
};
const selectedSecrets = new Set([process.env.DEMO_OWNER_PASSWORD]);
for (const [role, secret] of Object.entries(configuredSecrets)) {
  if (!secret) continue;
  if (secret.length < 20 || Buffer.byteLength(secret) > 72 || selectedSecrets.has(secret)) {
    throw new Error('Demo role passwords must be distinct and 20–72 bytes long');
  }
  selectedSecrets.add(secret);
  testPasswords[role] = secret;
}
let app = null;
let ready = false;
let exchangeHostedPreviewReady = false;
const gateway = http.createServer((req, res) => {
  enforcePreviewResponse(res);
  const [pathname] = req.url.split('?', 1);
  if (pathname === '/api/ready') {
    res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(previewReadiness(ready, process.env.RENDER_GIT_COMMIT)));
    return;
  }
  if (!app) {
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('Original application initializing.');
    return;
  }
  // Before the development app's permissive CORS middleware, block foreign
  // origins from all staging routes (including ordinary login/session APIs).
  if (
    process.env.EXCHANGE_HOSTED_PREVIEW === 'true' &&
    !ready &&
    !require('./exchange-hosted-preview.cjs').gatewayInternalCheck(req, process.env.BASE_URL, port)
  ) {
    res.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('Private demo checks in progress.');
    return;
  }
  if (
    process.env.EXCHANGE_HOSTED_PREVIEW === 'true' &&
    !require('./exchange-hosted-preview.cjs').gatewayRequestAllowed(req, process.env.BASE_URL, port)
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('Same-origin request required.');
    return;
  }
  // Preserve the isolated fictional-data policy; the app's own auth still applies.
  req.privateDemoAuthorized = true;
  req.exchangeHostedPreviewReady = exchangeHostedPreviewReady && ready;
  req.nowTradesDemoLoginRoles = previewRoles;
  if (pathname === '/assets/js/config/canonical-base.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end('window.EF_CANONICAL_BASE = window.location.origin;');
    return;
  }
  // Do not allow real external integrations or webhook calls through this preview.
  if (
    /^\/(?:internal\/|api\/(?:v[12]\/)?(?:webhooks\/|payments\/webhook|integrations\/))/.test(
      req.url
    )
  ) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'External integrations disabled in private demo' }));
    return;
  }
  // Preserve app cookies while ensuring that even development-mode cookies
  // are only sent over HTTPS by the browser.
  const originalSetHeader = res.setHeader.bind(res);
  res.setHeader = (name, value) => {
    if (name.toLowerCase() === 'set-cookie') {
      const secure = cookie => (/;\s*secure(?:;|$)/i.test(cookie) ? cookie : `${cookie}; Secure`);
      value = Array.isArray(value) ? value.map(secure) : secure(String(value));
    }
    return originalSetHeader(name, value);
  };
  app(req, res);
});
gateway.on('upgrade', (req, socket) => socket.destroy());
gateway.listen(port, '0.0.0.0', () => console.log('Private demo gateway listening'));
function extendedChecks(sessions) {
  const base = `http://127.0.0.1:${port}`;
  const headers = { origin: process.env.BASE_URL };
  async function request(url, opts = {}) {
    const res = await fetch(base + url, {
      ...opts,
      headers: { ...headers, ...opts.headers },
      redirect: 'manual',
    });
    const type = res.headers.get('content-type') || '';
    const body = type.includes('json') ? await res.json() : await res.text();
    return { res, body, cookies: res.headers.getSetCookie().map(c => c.split(';')[0]) };
  }
  async function login(email, password) {
    const result = await request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!result.res.ok || !result.body.user) throw Error(`HTTP ${result.res.status} login`);
    return result.cookies.join('; ');
  }
  async function csrf(cookie) {
    const result = await request('/api/v1/csrf-token', { headers: { cookie } });
    if (!result.res.ok || !result.body.csrfToken) throw Error(`CSRF endpoint ${result.res.status}`);
    return {
      cookie: [cookie, ...result.cookies].filter(Boolean).join('; '),
      'x-csrf-token': result.body.csrfToken,
      'content-type': 'application/json',
    };
  }
  return runPreviewChecks(async check => {
    await check('original public page routes', async () => {
      for (const url of [
        '/suppliers',
        '/marketplace',
        '/public-calendar',
        '/categories',
        '/locations',
        '/pricing',
        '/faq',
        '/auth',
      ]) {
        const result = await request(url);
        if (!result.res.ok) throw Error(`${url} HTTP ${result.res.status}`);
      }
    });
    await check('admin authentication and original admin route', async () => {
      const cookie = await login(process.env.OWNER_EMAIL, process.env.OWNER_PASSWORD);
      const result = await request('/admin', { headers: { cookie } });
      if (!result.res.ok) throw Error(`HTTP ${result.res.status}`);
      if (previewRoles.admin) {
        const fixtureCookie = await login(previewRoles.admin, testPasswords.admin);
        const fixtureAdmin = await request('/admin', { headers: { cookie: fixtureCookie } });
        if (!fixtureAdmin.res.ok) {
          throw Error(`Configured fixture admin dashboard HTTP ${fixtureAdmin.res.status}`);
        }
      }
    });
    await check('trade search API excludes fictional suppliers', async () => {
      const result = await request('/api/v2/search/suppliers?limit=10');
      if (
        !result.res.ok ||
        !Array.isArray(result.body?.data?.results) ||
        result.body.data.results.some(s => s.isTest === true || s.demoOnly === true)
      )
        throw Error(
          `HTTP ${result.res.status} results ${result.body?.data?.results?.length ?? 'missing'}`
        );
    });
    await check('package search API', async () => {
      const result = await request('/api/v2/search/packages?limit=10');
      if (!result.res.ok || !Array.isArray(result.body?.data?.results))
        throw Error(`HTTP ${result.res.status}`);
    });
    await check('marketplace API', async () => {
      const result = await request('/api/v1/marketplace/listings');
      if (!result.res.ok) throw Error(`HTTP ${result.res.status}`);
    });
    await check('original customer plan create/read/delete', async () => {
      const requestHeaders = await csrf(sessions.customer);
      const result = await request('/api/v1/me/plans', {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({
          name: 'Private preview automated test',
          eventType: 'General renovation',
          location: 'Cardiff',
        }),
      });
      const id = result.body?.plan?.id || result.body?.id;
      if (!result.res.ok || !id)
        throw Error(
          `create HTTP ${result.res.status} response keys ${Object.keys(result.body || {}).join(',')}`
        );
      await checkWithCleanup(
        async () => {
          const response = await request(`/api/v1/me/plans/${id}`, { headers: requestHeaders });
          if (!response.res.ok) throw Error(`read HTTP ${response.res.status}`);
        },
        async () => {
          const response = await request(`/api/v1/me/plans/${id}`, {
            method: 'DELETE',
            headers: requestHeaders,
          });
          if (!response.res.ok) throw Error(`delete HTTP ${response.res.status}`);
        }
      );
    });
    await check('original calendar create/read/delete', async () => {
      const requestHeaders = await csrf(sessions.customer);
      const result = await request('/api/v1/me/calendar-entries', {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({
          title: 'Private preview automated test',
          type: 'meeting',
          date: new Date(Date.now() + 86400000 * 7).toISOString().slice(0, 10),
          time: '10:00',
        }),
      });
      const id = result.body?.entry?.id;
      if (!result.res.ok || !id) throw Error(`create HTTP ${result.res.status}`);
      await checkWithCleanup(
        async () => {
          const response = await request('/api/v1/me/calendar-entries', {
            headers: requestHeaders,
          });
          if (!response.res.ok) throw Error(`read HTTP ${response.res.status}`);
        },
        async () => {
          const response = await request(`/api/v1/me/calendar-entries/${id}`, {
            method: 'DELETE',
            headers: requestHeaders,
          });
          if (!response.res.ok) throw Error(`delete HTTP ${response.res.status}`);
        }
      );
    });
    await check('marketplace listing create/read/update/delete', async () => {
      const requestHeaders = await csrf(sessions.customer);
      await checkMarketplaceListing(request, requestHeaders, id =>
        require('../db-unified').findOne('marketplace_listings', { id })
      );
    });
    await check('original signup route creates a fictional customer account', async () => {
      const requestHeaders = await csrf('');
      const email = `check-${crypto.randomBytes(6).toString('hex')}@example.invalid`;
      const password = `Demo-${crypto.randomBytes(12).toString('hex')}!`;
      try {
        const result = await request('/api/v1/auth/register', {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify({
            firstName: 'Demo',
            lastName: 'Check',
            email,
            password,
            role: 'customer',
            location: 'Cardiff',
            captchaToken: 'private-demo',
          }),
        });
        if (result.res.status !== 201 || !result.body?.user?.id)
          throw Error(`HTTP ${result.res.status} ${String(result.body?.error || '')}`);
        const cookie = result.cookies.join('; ');
        const me = await request('/api/v1/auth/me', { headers: { cookie } });
        if (!me.res.ok || me.body?.user?.id !== result.body.user.id)
          throw Error('signup authenticated session failed');
        const signedIn = await login(email, password);
        const dash = await request('/dashboard/customer', { headers: { cookie: signedIn } });
        if (!dash.res.ok) throw Error(`signup dashboard HTTP ${dash.res.status}`);
        console.log('Extended check PASS: new fictional account login/session/dashboard');
        await check('messenger create/send/recipient-read', async () => {
          const messageHeaders = await csrf(signedIn);
          const supplier = await findDemoAccount(require('../db-unified'), 'supplier');
          const conv = await request('/api/v4/messenger/conversations', {
            method: 'POST',
            headers: messageHeaders,
            body: JSON.stringify({ type: 'direct', participantIds: [supplier.id] }),
          });
          const id = conv.body?.conversation?._id;
          if (!conv.res.ok || typeof id !== 'string')
            throw Error(`conversation HTTP ${conv.res.status} ${String(conv.body?.error || '')}`);
          const mongoCompat = await require('../db').getDb();
          const { ObjectId } = require('mongodb');
          const oid = new ObjectId(id);
          const message = `Fictional preview check ${crypto.randomBytes(6).toString('hex')}`;
          try {
            const sent = await request(`/api/v4/messenger/conversations/${id}/messages`, {
              method: 'POST',
              headers: messageHeaders,
              body: JSON.stringify({
                type: 'text',
                content: message,
                clientMessageId: crypto.randomUUID(),
              }),
            });
            if (!sent.res.ok || !sent.body?.message?._id)
              throw Error(`send HTTP ${sent.res.status} ${String(sent.body?.error || '')}`);
            const received = await request(`/api/v4/messenger/conversations/${id}/messages`, {
              headers: { cookie: sessions.supplier },
            });
            if (!received.res.ok || !received.body?.messages?.some(m => m.content === message))
              throw Error(`recipient read HTTP ${received.res.status}`);
          } finally {
            await mongoCompat.collection('chat_messages_v4').deleteMany({ conversationId: oid });
            await mongoCompat.collection('conversation_counters').deleteOne({ _id: oid });
            await mongoCompat.collection('conversations_v4').deleteOne({ _id: oid });
            await mongoCompat.collection('notifications').deleteMany({
              $or: [
                { conversationId: id },
                { 'data.conversationId': id },
                { 'metadata.conversationId': id },
              ],
            });
          }
        });
      } finally {
        const db = require('../db-unified');
        await db.deleteOne('users', { email });
      }
    });
  });
}
async function selfCheck() {
  const base = `http://127.0.0.1:${port}`;
  const headers = { origin: process.env.BASE_URL };
  const anon = await fetch(`${base}/api/v1/auth/me`);
  if (!anon.ok || (await anon.json()).user !== null)
    throw Error('Anonymous session must not be authenticated');
  const expectedHomeHero = '<h1>Find Local Trades, <em>Now.</em></h1>';
  const browserHome = await fetch(`${base}/?utm_source=chatgpt.com`);
  if (!browserHome.ok || !(await browserHome.text()).includes(expectedHomeHero))
    throw Error('Anonymous homepage check failed');
  const privateAdmin = await fetch(`${base}/admin`, { redirect: 'manual' });
  if (privateAdmin.ok) throw Error('Anonymous admin route unexpectedly accessible');
  console.log('Verified password-free homepage and anonymous admin protection');
  const home = await fetch(`${base}/`, { headers });
  if (!home.ok || !(await home.text()).includes(expectedHomeHero))
    throw new Error('Original homepage check failed');
  const auth = await fetch(`${base}/auth`, { headers });
  const authPage = await auth.text();
  if (!auth.ok || !authPage.includes('demo-login-title')) {
    throw new Error('Preview login chooser was not rendered');
  }
  for (const [role, secret] of Object.entries(configuredSecrets)) {
    if (secret && (!authPage.includes(previewRoles[role]) || authPage.includes(secret))) {
      throw new Error(`Configured ${role} preview login choice was not rendered safely`);
    }
  }
  const sessions = {};
  for (const role of ['customer', 'supplier']) {
    const account = await findDemoAccount(require('../db-unified'), role);
    if (!account) throw Error(`Missing seeded ${role} account`);
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ email: account.email, password: testPasswords[role] }),
    });
    const data = await login.json();
    if (!login.ok || data.user?.role !== role)
      throw new Error(`Original ${role} login failed: HTTP ${login.status}`);
    const cookie = login.headers
      .getSetCookie()
      .map(c => c.split(';')[0])
      .join('; ');
    if (!cookie.includes('token=')) throw new Error('Original login cookie missing');
    sessions[role] = cookie;
    const me = await fetch(`${base}/api/v1/auth/me`, { headers: { ...headers, cookie } });
    const current = await me.json();
    if (!me.ok || current.user?.role !== role)
      throw new Error(`Original ${role} session check failed`);
    const dashboard = await fetch(`${base}/dashboard/${role}`, {
      headers: { ...headers, cookie },
      redirect: 'manual',
    });
    if (!dashboard.ok)
      throw new Error(`Original ${role} dashboard check failed: HTTP ${dashboard.status}`);
    console.log(`Verified original ${role} login, session and dashboard route`);
  }
  return sessions;
}
/** Verify a real disposable write and read-back before exposing the preview. */
async function verifyDatabaseWrites() {
  const connection = await require('../db').getDb();
  const probe = connection.collection('preview_write_probe');
  const probeId = `startup-${crypto.randomBytes(6).toString('hex')}`;
  try {
    await probe.insertOne({ id: probeId, n: 1, items: [] });
    const changed = await probe.updateOne(
      { id: probeId },
      { $set: { verified: true }, $inc: { n: 2 }, $push: { items: 'checked' } }
    );
    const record = await probe.findOne({ id: probeId });
    if (
      changed.modifiedCount !== 1 ||
      record.n !== 3 ||
      record.verified !== true ||
      record.items[0] !== 'checked'
    )
      throw Error('PostgreSQL update/read-back test failed');
    console.log('PostgreSQL persisted write/read-back check passed');
  } finally {
    await probe.deleteOne({ id: probeId });
  }
}
/** Add only missing preview trade categories and preserve existing fixture IDs. */
async function syncTradeCategories(db) {
  const categoryRegistry =
    require('../public/assets/js/utils/category-link.js').CATEGORY_DEFINITIONS;
  const currentCategories = await db.read('categories');
  for (const [order, category] of categoryRegistry.entries()) {
    if (currentCategories.some(c => c.slug === category.slug)) continue;
    const pictured = [
      'plumbing',
      'electrical',
      'roofing',
      'carpentry',
      'decorating',
      'heating-gas',
      'landscaping',
      'tiling',
      'handyman',
    ].includes(category.slug);
    await db.insertOne('categories', {
      id: `cat_nt_${category.slug}`,
      name: category.name,
      slug: category.slug,
      description: `Find local ${category.name.toLowerCase()} services.`,
      heroImage: pictured ? `/assets/nowtrades/${category.slug}.webp` : '',
      icon: '',
      order: 100 + order,
      visible: true,
    });
  }
}
/** Replace public seed credentials before the isolated demo accepts traffic. */
async function secureDemoAccounts(db) {
  const ownerPassword = process.env.DEMO_OWNER_PASSWORD;
  if (!ownerPassword || ownerPassword.length < 20)
    throw Error('Demo owner password not configured');
  const bcrypt = require('bcryptjs');
  const admin = await db.findOne('users', { email: process.env.OWNER_EMAIL });
  if (!admin) throw Error('Demo owner was not seeded');
  if (!(await bcrypt.compare(ownerPassword, admin.passwordHash))) {
    await db.updateOne(
      'users',
      admin.id,
      { passwordHash: await bcrypt.hash(ownerPassword, 10) },
      { throwOnError: true }
    );
    const refreshed = await db.findOne('users', { id: admin.id }, { throwOnError: true });
    if (!refreshed || !(await bcrypt.compare(ownerPassword, refreshed.passwordHash)))
      throw Error('Demo admin password could not be configured');
  }
  // Default seed credentials are public in the repository. Replace them before
  // accepting public traffic; do not expose a shared privileged/demo login.
  for (const [role, secret] of Object.entries(testPasswords)) {
    const seeded = await findDemoAccount(db, role);
    if (!seeded || seeded.role !== role || !demoAccountEmails(role).includes(seeded.email)) {
      throw Error(`Missing expected synthetic ${role} account`);
    }
    if (configuredSecrets[role]) previewRoles[role] = seeded.email;
    await db.updateOne(
      'users',
      seeded.id,
      { passwordHash: await bcrypt.hash(secret, 10) },
      { throwOnError: true }
    );
    const updated = await db.findOne('users', { id: seeded.id }, { throwOnError: true });
    if (!updated || !(await bcrypt.compare(secret, updated.passwordHash)))
      throw Error(`Could not protect seeded ${role} account`);
  }
}
/** Mark only known synthetic seed records as preview-only inventory. */
async function markDemoInventory(db) {
  // Existing seed fixtures remain explicitly fictional.
  const supplierUser = await findDemoAccount(db, 'supplier');
  const supplierIds = ['sup_xmkgxc6kd04f', 'sup_suj0sb6kd04f', 'sup_5n2run6kd04f'];
  for (const [i, id] of supplierIds.entries()) {
    const fixture = await db.findOne('suppliers', { id });
    if (!fixture?.isTest) continue;
    const fields = { demoOnly: true, email: `supplier${i + 1}@example.invalid`, phone: '' };
    if (i === 0 && supplierUser && !fixture.ownerUserId) {
      const existing = await db.findOne('suppliers', { ownerUserId: supplierUser.id });
      if (!existing) fields.ownerUserId = supplierUser.id;
    }
    await db.updateOne('suppliers', id, fields);
  }
  for (const id of ['pkg_pk1uq76kd04h', 'pkg_3e3fdh6kd04h', 'pkg_8b6fmw6kd04h']) {
    const fixture = await db.findOne('packages', { id });
    if (fixture?.isTest) await db.updateOne('packages', id, { demoOnly: true });
  }
}
/** Bring up the isolated preview and advertise readiness after all checks pass. */
async function startDemo() {
  // The original server exports the real Express app; its production launcher
  // remains untouched and is never started in this isolated preview.
  const db = require('../db-unified');
  const backend = await db.initializeDatabase();
  if (backend !== 'mongodb') throw new Error('Expected PostgreSQL document compatibility backend');
  console.log('PostgreSQL database connected');
  await verifyDatabaseWrites();
  await require('../seed').seed({
    skipIfExists: false,
    seedUsers: true,
    seedSuppliers: true,
    seedPackages: true,
    autoMigrateFromLocal: false,
  });
  await syncTradeCategories(db);
  await secureDemoAccounts(db);
  await markDemoInventory(db);
  if (process.env.EXCHANGE_HOSTED_PREVIEW === 'true') {
    try {
      exchangeHostedPreviewReady =
        await require('./exchange-hosted-preview.cjs').prepareHostedPreview(db);
    } catch {
      // Preserve the existing website when hosted preview provisioning fails.
      // The API/page gates remain closed; never expose connection/auth secrets.
      process.env.EXCHANGE_MODE = 'disabled';
      console.error(
        'Hosted Exchange preview unavailable: dedicated database or fixture configuration failed'
      );
    }
  }
  app = require('../server');
  const sessions = await selfCheck();
  await extendedChecks(sessions);
  ready = true;
  console.log('Original application routes and test login verified; public isolated demo ready');
}

startDemo().catch(async error => {
  process.exitCode = 1;
  console.error('Private demo startup check failed:', error.message);
  try {
    await closeFailedPreview(gateway, () => require('../db').close());
  } catch (cleanupError) {
    console.error('Private demo shutdown after startup failure:', cleanupError.message);
  }
});
