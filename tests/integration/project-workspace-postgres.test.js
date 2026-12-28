'use strict';

const { randomUUID } = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const local = process.env.CUSTOMER_PROJECT_TEST_POSTGRES === '1' ? test : test.skip;

local(
  'account project workspace uses actual PostgreSQL row CAS, owner-private selected data and idempotent replay; existing budget and schedule untouched',
  async () => {
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const db = require('../../db');
    const unified = require('../../db-unified');
    const userId = `project-workspace-qa-${randomUUID()}`;
    const anotherId = `${userId}-other`;
    const planId = `${userId}-p1`;
    const otherPlan = `${userId}-p2`;
    const app = express()
      .use(express.json())
      .use(cookieParser())
      .use('/api/me/plans', require('../../routes/plans'));
    const token = id =>
      jwt.sign({ id, role: 'customer', email: `${id}@example.invalid` }, process.env.JWT_SECRET, {
        expiresIn: '5m',
      });
    const route = `/api/me/plans/${planId}/workspace`;
    const req = (method, path = route, actor = userId) =>
      request(app)
        [method](path)
        .set('Cookie', `token=${token(actor)}`)
        .set('X-Project-Account', actor);
    const data = label => ({
      baseVersion: '',
      contacts: [
        {
          id: randomUUID(),
          name: `Fixture contact ${label}`,
          role: 'Plumber',
          notes: 'Synthetic note',
        },
      ],
      tasks: [{ id: randomUUID(), label: `Task ${label}`, dueDate: '2027-06-15', done: false }],
    });
    const attempts = ['A', 'B', 'C', 'D'].map(data);
    try {
      for (const id of [userId, anotherId]) {
        await unified.insertOne(
          'users',
          { id, email: `${id}@example.invalid`, role: 'customer', verified: true },
          { throwOnError: true }
        );
      }
      await unified.insertOne(
        'plans',
        {
          id: planId,
          userId,
          name: 'Synthetic project',
          eventType: 'Plumbing',
          budget: '5000',
          timeline: [{ title: 'Keep original timeline' }],
        },
        { throwOnError: true }
      );
      await unified.insertOne(
        'plans',
        { id: otherPlan, userId: anotherId, name: 'Unrelated project', eventType: 'Plumbing' },
        { throwOnError: true }
      );
      await req('get', route, anotherId).expect(404);
      const responses = await Promise.all(attempts.map(body => req('put').send(body)));
      expect(responses.map(response => response.status).sort()).toEqual([200, 409, 409, 409]);
      const winner = responses.find(response => response.status === 200).body.workspace;
      const persisted = await unified.findOne(
        'plans',
        { id: planId, userId },
        { throwOnError: true }
      );
      expect(persisted.projectContacts).toEqual(winner.contacts);
      expect(persisted.projectChecklist).toEqual(winner.tasks);
      expect(persisted.detailsVersion).toBe(winner.version);
      expect(persisted.budget).toBe('5000');
      expect(persisted.timeline).toEqual([{ title: 'Keep original timeline' }]);
      const retry = attempts.find(body => body.contacts[0].id === winner.contacts[0].id);
      const replay = await req('put').send(retry).expect(200);
      expect(replay.body).toEqual({ ok: true, workspace: winner, replayed: true });
      await req('put', route, anotherId)
        .send({ ...data('Foreign'), baseVersion: winner.version })
        .expect(404);
      const all = await req('get', '/api/me/plans').expect(200);
      expect(all.body.plans[0].projectContacts).toBeUndefined();
      const changed = await req('put')
        .send({
          baseVersion: winner.version,
          contacts: [],
          tasks: [{ ...winner.tasks[0], done: true }],
        })
        .expect(200);
      expect(changed.body.workspace.contacts).toEqual([]);
      expect(changed.body.workspace.tasks[0].done).toBe(true);
      const pdf = await req('get', `/api/me/plans/${planId}/export`).expect(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
      expect(pdf.headers['cache-control']).toBe('private, no-store');
      // New database connection still reads the confirmed version, not a browser cache.
      await db.close();
      const reopened = await req('get').expect(200);
      expect(reopened.body.workspace).toEqual(changed.body.workspace);
      expect(
        (
          await unified.findOne(
            'plans',
            { id: otherPlan, userId: anotherId },
            { throwOnError: true }
          )
        ).projectContacts
      ).toBeUndefined();
    } finally {
      await unified.deleteMany('plans', { userId }, { throwOnError: true });
      await unified.deleteMany('plans', { userId: anotherId }, { throwOnError: true });
      await unified.deleteMany('users', { id: userId }, { throwOnError: true });
      await unified.deleteMany('users', { id: anotherId }, { throwOnError: true });
      await db.close();
    }
  },
  60000
);
