'use strict';

const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const run = promisify(execFile);
const local = process.env.CUSTOMER_PROJECT_TEST_POSTGRES === '1' ? test : test.skip;

local(
  'independent PostgreSQL processes cannot create a fourth project despite racing requests',
  async () => {
    // Explicit isolated test database only. Never write to a normal app database.
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const db = require('../../db');
    const unified = require('../../db-unified');
    const id = `project-qa-${randomUUID()}`;
    const userId = id;
    const helper = path.resolve(__dirname, '../helpers/customer-project-postgres-request.cjs');
    try {
      await unified.insertOne(
        'users',
        { id, email: `${id}@example.invalid`, role: 'customer', verified: true },
        { throwOnError: true }
      );
      for (const index of [1, 2]) {
        await unified.insertOne(
          'plans',
          {
            id: `${id}-${index}`,
            userId,
            name: `Synthetic project ${index}`,
            eventType: 'Plumbing',
          },
          { throwOnError: true }
        );
      }
      await unified.insertOne(
        'plans',
        { id: `${id}-legacy`, userId, supplierId: 'synthetic-legacy-shortlist' },
        { throwOnError: true }
      );
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          run(process.execPath, [helper], {
            cwd: path.resolve(__dirname, '../..'),
            env: { ...process.env, CUSTOMER_PROJECT_FIXTURE_USER: id },
            timeout: 30000,
            maxBuffer: 1024 * 1024,
          })
        )
      );
      const statuses = results.map(result =>
        Number(/PROJECT_QA_STATUS=(\d+)/u.exec(result.stdout)?.[1])
      );
      expect(statuses.sort()).toEqual([200, 403, 403, 403]);
      const owned = await require('../../services/customerProjects').ownedProjects(unified, id);
      expect(owned).toHaveLength(3);
      expect(await unified.count('plans', { userId }, { throwOnError: true })).toBe(4);
      await db.close();
      expect(
        await require('../../services/customerProjects').ownedProjects(unified, id)
      ).toHaveLength(3);
    } finally {
      await unified.deleteMany('plans', { userId }, { throwOnError: true });
      await unified.deleteMany('users', { id }, { throwOnError: true });
      await db.close();
    }
  },
  60000
);
