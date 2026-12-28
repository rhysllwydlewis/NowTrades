'use strict';

// Real route in a distinct process/pool. Only callable under the isolated CI
// database acceptance configuration and only with a namespaced synthetic user.
const id = process.env.CUSTOMER_PROJECT_FIXTURE_USER;
if (
  !/^project-qa-[0-9a-f-]{36}$/u.test(id || '') ||
  !require('../../scripts/neon-adapter/config')().localAcceptance
) {
  throw Error('Isolated synthetic project test required');
}
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const db = require('../../db');
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/me/plans', require('../../routes/plans'));
(async () => {
  try {
    const token = jwt.sign(
      { id, role: 'customer', email: `${id}@example.invalid` },
      process.env.JWT_SECRET,
      { expiresIn: '5m' }
    );
    const response = await request(app)
      .post('/api/me/plans')
      .set('Cookie', `token=${token}`)
      .send({ name: `Concurrent synthetic project ${process.pid}`, eventType: 'Plumbing' });
    console.log(`PROJECT_QA_STATUS=${response.status}`);
  } finally {
    await db.close();
  }
})().catch(() => {
  process.exitCode = 1;
});
