'use strict';

const t = process.env.ADMIN_CONTENT_EDITOR_TEST_POSTGRES === '1' ? test : test.skip;
jest.mock('../../middleware/auth', () => ({
  authRequired: (req, res, next) => {
    req.user = {
      id: req.get('x-qa-actor') || 'fixture-admin',
      email: 'staff@example.invalid',
      role: 'admin',
    };
    next();
  },
  roleRequired: () => (req, res, next) => next(),
}));
jest.mock('../../middleware/csrf', () => ({ csrfProtection: (_req, _res, next) => next() }));

t(
  'PostgreSQL keeps concurrent FAQ and announcement edits, rejects stale versions and rolls back unidentified outcomes',
  async () => {
    const { Client } = require('pg');
    const { randomUUID } = require('node:crypto');
    const url = new URL(process.env.DATABASE_URL);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toBe('/nowtrades_e2e');
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    const schema = 'content_edit_' + randomUUID().replaceAll('-', '');
    const previous = process.env.PGOPTIONS;
    await client.connect();
    await client.query('CREATE SCHEMA ' + schema);
    process.env.PGOPTIONS = '-c search_path=' + schema;
    const db = require('../../db-unified');
    const express = require('express');
    const app = express().use(express.json()).use('/admin', require('../../routes/admin'));
    const req = require('supertest')(app);
    const base = '/admin/content/';
    const faq = base + 'faqs';
    const notice = base + 'announcements';
    const A = { requestId: randomUUID(), question: 'Question?', answer: 'Answer', order: 4 };
    const B = { requestId: randomUUID(), message: 'Private test draft', active: false };
    try {
      await db.initializeDatabase();
      const results = await Promise.all([req.post(faq).send(A), req.post(notice).send(B)]);
      expect(results.map(r => r.status)).toEqual([200, 200]);
      const f = results[0].body.faq,
        n = results[1].body.announcement;
      expect((await req.get(faq)).body.map(row => row.id)).toEqual([f.id]);
      expect((await req.get(notice)).body.map(row => row.id)).toEqual([n.id]);
      expect((await req.get(base + 'edit-receipts/' + A.requestId)).body.id).toBe(f.id);
      expect(
        (await req.get(base + 'edit-receipts/' + A.requestId).set('x-qa-actor', 'other-staff'))
          .status
      ).toBe(404);
      const duplicate = await req.post(faq).send(A);
      expect(duplicate.body).toMatchObject({ replayed: true, id: f.id });
      expect((await req.post(faq).send({ ...A, answer: 'different intent' })).status).toBe(409);
      const vA = { requestId: randomUUID(), expectedRevision: f.editRevision, answer: 'Revised' };
      const vB = {
        requestId: randomUUID(),
        expectedRevision: n.editRevision,
        message: 'Revised notice',
      };
      const [rf, rn] = await Promise.all([
        req.put(faq + '/' + f.id).send(vA),
        req.put(notice + '/' + n.id).send(vB),
      ]);
      expect([rf.status, rn.status]).toEqual([200, 200]);
      expect(
        (
          await req
            .put(faq + '/' + f.id)
            .send({ ...vA, requestId: randomUUID(), answer: 'Late revision' })
        ).status
      ).toBe(409);
      expect(
        (
          await req
            .delete(notice + '/' + n.id)
            .send({ requestId: randomUUID(), expectedRevision: n.editRevision })
        ).status
      ).toBe(409);
      const D = { requestId: randomUUID(), expectedRevision: rn.body.announcement.editRevision };
      const deleted = await req.delete(notice + '/' + n.id).send(D);
      expect(deleted.body.id).toBe(n.id);
      expect((await req.delete(notice + '/' + n.id).send(D)).body.replayed).toBe(true);
      expect((await req.get(faq + '/' + f.id)).body.answer).toBe('Revised');
      const doInsert = db.insertOne.bind(db);
      const rollback = jest
        .spyOn(db, 'insertOne')
        .mockImplementation((name, ...args) =>
          name === 'audit_logs' ? Promise.resolve(null) : doInsert(name, ...args)
        );
      const failed = {
        requestId: randomUUID(),
        expectedRevision: rf.body.faq.editRevision,
        question: 'Aborted',
      };
      try {
        expect((await req.put(faq + '/' + f.id).send(failed)).status).toBe(503);
      } finally {
        rollback.mockRestore();
      }
      expect((await req.get(faq + '/' + f.id)).body.question).toBe(A.question);
      expect((await req.get(base + 'edit-receipts/' + failed.requestId)).status).toBe(404);
      expect(await db.count('audit_logs', {}, { throwOnError: true })).toBe(5);
      expect(await db.count('admin_content_edit_receipts', {}, { throwOnError: true })).toBe(5);
    } finally {
      await require('../../db').close();
      try {
        await client.query('DROP SCHEMA ' + schema + ' CASCADE');
      } finally {
        await client.end();
      }
      if (previous === undefined) delete process.env.PGOPTIONS;
      else process.env.PGOPTIONS = previous;
    }
  },
  60000
);
