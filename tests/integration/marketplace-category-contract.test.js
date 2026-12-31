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
            {
              approved: true,
              expectedStatus: 'pending',
              expectedUpdatedAt: pendingEdit.body.listing.updatedAt,
            }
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
      // Only a current pending revision may be approved; restoration is explicit.
      const pending = await seed('tools', 'pending');
      const soldTrade = await seed('tools', 'sold');
      const removedTrade = await seed('tools', 'removed');
      const decision = listing => ({
        expectedStatus: listing.status,
        expectedUpdatedAt: listing.updatedAt,
      });
      const approve = listing =>
        write('admin', 'post', `/api/admin/marketplace/listings/${listing.id}/approve`, {
          approved: true,
          ...decision(listing),
        });
      expect((await approve(soldTrade)).status).toBe(409);
      expect((await approve(removedTrade)).status).toBe(409);
      expect(
        (await write('admin', 'put', `${base}/listings/${pending.id}`, { status: 'active' })).status
      ).toBe(409);
      expect(
        (await write('seller', 'put', `${base}/listings/${pending.id}`, { status: 'active' }))
          .status
      ).toBe(409);
      const changed = await write('admin', 'put', `${base}/listings/${pending.id}`, {
        title: 'Edited but awaiting review',
      });
      expect(changed.status).toBe(200);
      expect(changed.body.listing).toMatchObject({ status: 'pending', approved: false });
      expect((await approve(pending)).status).toBe(409);
      expect((await approve(changed.body.listing)).status).toBe(200);
      expect((await request(app).get(`${base}/listings/${pending.id}`)).status).toBe(200);
      expect(
        (await sessions.seller.get(`${base}/my-listings/${pending.id}`)).body.listing
      ).toMatchObject({ status: 'active', approved: true });
      expect(
        (await write('admin', 'put', `${base}/listings/${soldTrade.id}`, { status: 'active' }))
          .status
      ).toBe(409);
      const restored = await write(
        'admin',
        'post',
        `/api/admin/marketplace/listings/${removedTrade.id}/restore`,
        decision(removedTrade)
      );
      expect(restored.status).toBe(200);
      expect(restored.body.listing).toMatchObject({ status: 'active', approved: true });
      expect((await request(app).get(`${base}/listings/${removedTrade.id}`)).status).toBe(200);
      expect((await request(app).get(`${base}/listings/${soldTrade.id}`)).status).toBe(404);

      const deleteTarget = await seed('tools');
      const otherTarget = await seed('tools');
      for (const listing of [deleteTarget, otherTarget]) {
        expect(
          await dbUnified.insertOne('marketplace_images', {
            id: `${listing.id}-fixture-photo`,
            listingId: listing.id,
            userId: ids.seller,
            variant: 'optimized',
          })
        ).toBeTruthy();
      }
      const deleteUrl = `/api/admin/marketplace/listings/${deleteTarget.id}`;
      const readBack = async listing => ({
        listing: await dbUnified.findOne(
          'marketplace_listings',
          { id: listing.id },
          { throwOnError: true }
        ),
        images: await dbUnified.find(
          'marketplace_images',
          { listingId: listing.id },
          { throwOnError: true }
        ),
      });
      const mediaFailure = jest
        .spyOn(dbUnified, 'deleteMany')
        .mockRejectedValueOnce(new Error('Synthetic media storage failure'));
      try {
        expect((await write('admin', 'delete', deleteUrl, {})).status).toBe(500);
      } finally {
        mediaFailure.mockRestore();
      }
      expect(await readBack(deleteTarget)).toMatchObject({
        listing: { id: deleteTarget.id },
        images: [{ listingId: deleteTarget.id }],
      });
      const insert = dbUnified.insertOne.bind(dbUnified);
      const auditFailure = jest
        .spyOn(dbUnified, 'insertOne')
        .mockImplementation((name, ...args) =>
          name === 'audit_logs' ? Promise.resolve(null) : insert(name, ...args)
        );
      try {
        expect((await write('admin', 'delete', deleteUrl, {})).status).toBe(503);
      } finally {
        auditFailure.mockRestore();
      }
      expect(await readBack(deleteTarget)).toMatchObject({
        listing: { id: deleteTarget.id },
        images: [{ listingId: deleteTarget.id }],
      });
      const deleted = await write('admin', 'delete', deleteUrl, {});
      expect(deleted.status).toBe(200);
      expect(deleted.body).toMatchObject({ ok: true, deletedImageCount: 1 });
      expect(await readBack(deleteTarget)).toEqual({ listing: null, images: [] });
      expect(await readBack(otherTarget)).toMatchObject({
        listing: { id: otherTarget.id },
        images: [{ listingId: otherTarget.id }],
      });
      expect(
        (
          await dbUnified.find('audit_logs', {
            targetId: deleteTarget.id,
            action: 'marketplace_listing_deleted',
          })
        ).length
      ).toBe(1);
      // An in-flight attachment and a deletion share the same ordered locks.
      // If deletion happens second it removes every committed image; if it
      // happens first, the upload cannot create any images for a missing row.
      const { persistMarketplacePhoto } = require('../../services/marketplaceLifecycle.service');
      const photoTarget = await seed('tools');
      const syntheticImage = await require('sharp')({
        create: { width: 640, height: 480, channels: 3, background: '#447799' },
      })
        .jpeg()
        .toBuffer();
      const photo = await require('../../photo-upload').processAndSaveMarketplaceImage(
        syntheticImage,
        'fixture.jpg',
        photoTarget.id,
        ids.seller,
        0,
        'customer'
      );
      expect(
        await dbUnified.find('marketplace_images', { listingId: photoTarget.id })
      ).toHaveLength(4);
      expect((await readBack(photoTarget)).listing.images).toContain(photo.optimized);
      const raceTarget = await seed('tools');
      let entered, release;
      const enteredWrite = new Promise(resolve => {
        entered = resolve;
      });
      const heldWrite = new Promise(resolve => {
        release = resolve;
      });
      const upload = persistMarketplacePhoto(dbUnified, {
        id: raceTarget.id,
        actor: { id: ids.seller, role: 'customer' },
        saveVariants: async () => {
          await dbUnified.insertOne(
            'marketplace_images',
            { id: `${raceTarget.id}-held-photo`, listingId: raceTarget.id, userId: ids.seller },
            { throwOnError: true }
          );
          entered();
          await heldWrite;
          return { optimized: '/api/photos/synthetic-held-photo' };
        },
      });
      await enteredWrite;
      let deletionDone = false;
      const racedDeletion = write(
        'admin',
        'delete',
        `/api/admin/marketplace/listings/${raceTarget.id}`,
        {}
      ).then(result => {
        deletionDone = true;
        return result;
      });
      try {
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(deletionDone).toBe(false);
      } finally {
        release();
      }
      await expect(upload).resolves.toMatchObject({
        optimized: '/api/photos/synthetic-held-photo',
      });
      expect((await racedDeletion).status).toBe(200);
      expect(await readBack(raceTarget)).toEqual({ listing: null, images: [] });
      const shouldNotSave = jest.fn();
      await expect(
        persistMarketplacePhoto(dbUnified, {
          id: raceTarget.id,
          actor: { id: ids.seller, role: 'customer' },
          saveVariants: shouldNotSave,
        })
      ).rejects.toMatchObject({ status: 404 });
      expect(shouldNotSave).not.toHaveBeenCalled();
    } finally {
      for (const listingId of records) {
        await dbUnified.deleteMany('marketplace_images', { listingId });
        await dbUnified.deleteMany('audit_logs', { targetId: listingId });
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
