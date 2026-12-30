'use strict';

const t = process.env.MARKETPLACE_TEST_POSTGRES === '1' ? test : test.skip;

t(
  'actual app PostgreSQL marketplace category policy preserves existing owner records and saved references',
  async () => {
    const url = new URL(process.env.DATABASE_URL);
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.CI).toBe('true');
    expect(process.env.NOWTRADES_LOCAL_ACCEPTANCE).toBe('true');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const { randomUUID } = require('node:crypto');
    const request = require('supertest');
    const bcrypt = require('bcryptjs');
    const speakeasy = require('speakeasy');
    const { encrypt } = require('../../utils/encryption');
    const db = require('../../db');
    const dbUnified = require('../../db-unified');
    const id = `mkt-cat-qa-${randomUUID().slice(0, 12)}`;
    const ids = { seller: `${id}-seller`, buyer: `${id}-buyer`, admin: `${id}-admin` };
    const base = '/api/v1/marketplace';
    const records = [];
    const active = [
      'tools',
      'materials',
      'plumbing',
      'electrical',
      'garden',
      'fixtures',
      'workwear',
    ];
    const retired = ['attire', 'decor', 'av-equipment', 'photography', 'party-supplies', 'florals'];
    const input = {
      title: 'Synthetic drill fixture',
      description: 'Synthetic trade tool only',
      price: 20,
      condition: 'good',
    };
    await dbUnified.initializeDatabase();
    const app = require('../../server');
    const sessions = {};
    const tokens = {};
    try {
      for (const [role, userId] of Object.entries(ids)) {
        const password = `${randomUUID()}!Q1`;
        const secret = speakeasy.generateSecret().base32;
        const email = `${userId}@example.invalid`;
        await dbUnified.insertOne('users', {
          id: userId,
          name: `QA ${role}`,
          email,
          role: role === 'admin' ? 'admin' : 'customer',
          verified: true,
          passwordHash: await bcrypt.hash(password, 4),
          twoFactorEnabled: true,
          twoFactorSecret: encrypt(secret),
          createdAt: new Date().toISOString(),
        });
        const agent = request.agent(app);
        const challenge = await agent.post('/api/v1/auth/login').send({ email, password });
        expect(challenge.status).toBe(200);
        expect(challenge.body.requires2FA).toBe(true);
        const login = await agent.post('/api/v1/auth/login-2fa').send({
          tempToken: challenge.body.tempToken,
          token: speakeasy.totp({ secret, encoding: 'base32' }),
        });
        expect(login.status).toBe(200);
        sessions[role] = agent;
        tokens[role] = (await agent.get('/api/v1/csrf-token')).body.csrfToken;
      }
      const write = (role, method, endpoint, body) =>
        sessions[role][method](endpoint).set('X-CSRF-Token', tokens[role]).send(body);
      const seed = async (category, status = 'active') => {
        const listing = {
          ...input,
          id: `${id}-listing-${records.length}`,
          userId: ids.seller,
          category,
          approved: status !== 'pending',
          status,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        records.push(listing.id);
        await dbUnified.insertOne('marketplace_listings', listing);
        return listing;
      };
      const legacy = await seed('attire');
      const sold = await seed('decor', 'sold');
      const other = await seed('unknown-category');
      const activeCategorySold = await seed('tools', 'sold');
      const pendingLegacy = await seed('florals', 'pending');
      const save = {
        id: `${id}-old-save`,
        userId: ids.buyer,
        listingId: legacy.id,
        savedAt: new Date().toISOString(),
      };
      await dbUnified.insertOne('marketplace_saved_items', save);
      const soldSave = {
        id: `${id}-sold-save`,
        userId: ids.buyer,
        listingId: activeCategorySold.id,
        savedAt: save.savedAt,
      };
      expect(await dbUnified.insertOne('marketplace_saved_items', soldSave)).toBeTruthy();
      for (const category of [...retired, 'unknown-category']) {
        const response = await write('seller', 'post', `${base}/listings`, { ...input, category });
        expect(response.status).toBe(400);
      }
      for (const category of active) {
        const response = await write('seller', 'post', `${base}/listings`, { ...input, category });
        expect(response.status).toBe(200);
        expect(response.body.listing.category).toBe(category);
        records.push(response.body.listing.id);
      }
      const publicList = await request(app).get(`${base}/listings`);
      expect(publicList.status).toBe(200);
      const publicStats = await request(app).get('/api/v1/public/stats');
      expect(publicStats.status).toBe(200);
      expect(publicStats.body.marketplaceListingsActive).toBe(publicList.body.listings.length);
      expect(
        publicList.body.listings
          .filter(l => records.includes(l.id))
          .map(l => l.category)
          .sort()
      ).toEqual([...active].sort());
      expect((await request(app).get(`${base}/listings?category=attire`)).body.listings).toEqual(
        []
      );
      expect((await request(app).get(`${base}/listings/${legacy.id}`)).status).toBe(404);
      expect((await request(app).get(`${base}/listings/${other.id}`)).status).toBe(404);
      const tool = records[5];
      expect(
        (
          await write('admin', 'post', `/api/admin/marketplace/listings/${tool}/approve`, {
            approved: true,
          })
        ).status
      ).toBe(200);
      expect((await request(app).get(`${base}/listings/${tool}`)).status).toBe(200);
      expect((await write('buyer', 'post', `${base}/saved/${legacy.id}`, {})).status).toBe(404);
      expect((await write('buyer', 'post', `${base}/saved/${tool}`, {})).status).toBe(201);
      const saved = await sessions.buyer.get(`${base}/saved`);
      expect(saved.body.savedItems.find(item => item.id === legacy.id)).toEqual({
        id: legacy.id,
        savedAt: save.savedAt,
        listing: null,
      });
      expect(saved.body.savedItems.find(item => item.id === activeCategorySold.id)).toEqual({
        id: activeCategorySold.id,
        savedAt: soldSave.savedAt,
        listing: { title: activeCategorySold.title, status: 'sold' },
      });
      expect(
        (await dbUnified.findOne('marketplace_saved_items', { id: soldSave.id })).listingId
      ).toBe(activeCategorySold.id);
      expect(saved.body.savedItems.find(item => item.id === tool).listing.id).toBe(tool);
      expect((await request(app).get(`${base}/listings/${activeCategorySold.id}`)).status).toBe(
        404
      );
      const retiredSoldSave = {
        id: `${id}-retired-sold-save`,
        userId: ids.buyer,
        listingId: sold.id,
        savedAt: soldSave.savedAt,
      };
      expect(await dbUnified.insertOne('marketplace_saved_items', retiredSoldSave)).toBeTruthy();
      expect(
        await dbUnified.updateOne(
          'marketplace_listings',
          { id: activeCategorySold.id },
          { $set: { approved: false } }
        )
      ).toBeTruthy();
      const unavailable = (await sessions.buyer.get(`${base}/saved`)).body.savedItems;
      expect(unavailable.find(item => item.id === sold.id).listing).toBeNull();
      expect(unavailable.find(item => item.id === activeCategorySold.id).listing).toBeNull();
      expect(
        (await write('buyer', 'delete', `${base}/saved/${activeCategorySold.id}`, {})).status
      ).toBe(200);

      expect((await sessions.buyer.get(`${base}/my-listings/${legacy.id}`)).status).toBe(403);
      const pendingEdit = await write('admin', 'put', `${base}/listings/${pendingLegacy.id}`, {
        category: 'garden',
        status: 'pending',
      });
      expect(pendingEdit.status).toBe(200);
      expect(pendingEdit.body.listing).toMatchObject({
        category: 'garden',
        status: 'pending',
        approved: false,
      });
      expect((await request(app).get(`${base}/listings/${pendingLegacy.id}`)).status).toBe(404);
      expect(
        (
          await write(
            'admin',
            'post',
            `/api/admin/marketplace/listings/${pendingLegacy.id}/approve`,
            { approved: true }
          )
        ).status
      ).toBe(200);
      expect((await request(app).get(`${base}/listings/${pendingLegacy.id}`)).status).toBe(200);
      const owner = await sessions.seller.get(`${base}/my-listings/${legacy.id}`);
      expect(owner.body.listing.category).toBe('attire');
      expect(
        (await sessions.admin.get('/api/admin/marketplace/listings')).body.listings.some(
          l => l.id === legacy.id
        )
      ).toBe(true);
      expect(
        (
          await write('admin', 'post', `/api/admin/marketplace/listings/${sold.id}/approve`, {
            approved: true,
          })
        ).status
      ).toBe(400);
      expect(
        (await write('seller', 'put', `${base}/listings/${sold.id}`, { status: 'active' })).status
      ).toBe(400);
      expect(
        (await write('seller', 'put', `${base}/listings/${legacy.id}`, { category: 'florals' }))
          .status
      ).toBe(400);
      expect(
        (
          await write('seller', 'put', `${base}/listings/${legacy.id}`, {
            category: 'attire',
            title: 'Retained item',
          })
        ).status
      ).toBe(200);
      expect(
        (await write('seller', 'put', `${base}/listings/${legacy.id}`, { status: 'removed' }))
          .status
      ).toBe(200);
      expect(
        (await write('seller', 'put', `${base}/listings/${legacy.id}`, { status: 'active' })).status
      ).toBe(400);
      expect(
        (
          await write('seller', 'put', `${base}/listings/${legacy.id}`, {
            category: 'tools',
            status: 'active',
          })
        ).status
      ).toBe(200);
      expect((await request(app).get(`${base}/listings/${legacy.id}`)).body.listing.title).toBe(
        'Retained item'
      );
      expect((await dbUnified.findOne('marketplace_listings', { id: sold.id })).status).toBe(
        'sold'
      );
      expect((await dbUnified.findOne('marketplace_listings', { id: other.id })).category).toBe(
        'unknown-category'
      );
      expect((await dbUnified.findOne('marketplace_saved_items', { id: save.id })).listingId).toBe(
        legacy.id
      );
      expect((await write('buyer', 'delete', `${base}/saved/${legacy.id}`, {})).status).toBe(200);
    } finally {
      for (const listingId of records) {
        await dbUnified.deleteOne('marketplace_listings', { id: listingId });
      }
      for (const userId of Object.values(ids)) {
        const saved = await dbUnified.find('marketplace_saved_items', { userId });
        for (const entry of saved) {
          await dbUnified.deleteOne('marketplace_saved_items', { id: entry.id });
        }
        await dbUnified.deleteOne('users', { id: userId });
      }
      await db.close();
    }
  },
  120000
);
