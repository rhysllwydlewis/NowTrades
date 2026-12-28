'use strict';

const { randomUUID } = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const local = process.env.CUSTOMER_PROJECT_TEST_POSTGRES === '1' ? test : test.skip;

local(
  'legacy unversioned timeline can be changed once and cannot later overwrite a versioned schedule on PostgreSQL',
  async () => {
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const db = require('../../db');
    const unified = require('../../db-unified');
    const userId = `timeline-qa-${randomUUID()}`;
    const planId = `${userId}-plan`;
    const app = express()
      .use(express.json())
      .use(cookieParser())
      .use('/api/me/plans', require('../../routes/plans'));
    const token = jwt.sign(
      { id: userId, role: 'customer', email: `${userId}@example.invalid` },
      process.env.JWT_SECRET,
      { expiresIn: '5m' }
    );
    const patch = body =>
      request(app)
        .patch(`/api/me/plans/${planId}`)
        .set('Cookie', `token=${token}`)
        .set('X-Project-Account', userId)
        .send(body);
    try {
      await unified.insertOne(
        'users',
        { id: userId, email: `${userId}@example.invalid`, role: 'customer', verified: true },
        { throwOnError: true }
      );
      await unified.insertOne(
        'plans',
        {
          id: planId,
          userId,
          name: 'Synthetic schedule fixture',
          eventType: 'Plumbing',
          timeline: [{ title: 'Before' }],
        },
        { throwOnError: true }
      );
      const results = await Promise.all(
        ['A', 'B', 'C', 'D'].map(title => patch({ timeline: [{ title }] }))
      );
      expect(results.map(response => response.status).sort()).toEqual([200, 409, 409, 409]);
      const winning = results.find(response => response.status === 200).body.plan;
      const saved = await unified.findOne('plans', { id: planId, userId }, { throwOnError: true });
      expect(saved.timeline).toEqual(winning.timeline);
      expect(saved.timelineVersion).toBe(winning.timelineVersion);
      await patch({ timeline: [{ title: 'Unsafe stale edit' }] }).expect(409);
      const canonical = await patch({
        timeline: [{ title: 'Latest valid change' }],
        timelineBaseVersion: winning.timelineVersion,
      }).expect(200);
      expect(canonical.body.plan.timelineVersion).not.toBe(winning.timelineVersion);
      await patch({ timeline: [], timelineBaseVersion: winning.timelineVersion }).expect(409);
      expect(
        (await unified.findOne('plans', { id: planId, userId }, { throwOnError: true })).timeline
      ).toEqual([{ title: 'Latest valid change' }]);
    } finally {
      await unified.deleteMany('plans', { userId }, { throwOnError: true });
      await unified.deleteMany('users', { id: userId }, { throwOnError: true });
      await db.close();
    }
  },
  60000
);
