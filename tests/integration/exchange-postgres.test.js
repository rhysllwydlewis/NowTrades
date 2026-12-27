'use strict';
const { randomUUID } = require('crypto');
const { createStore } = require('../../services/exchange/store');
const { execute } = require('../../services/exchange/service');
const t = process.env.EXCHANGE_TEST_POSTGRES === '1' ? test : test.skip;
t(
  'real PostgreSQL: two stores persist exactly one identical request across racing transactions, distinct writes survive pool reconnect',
  async () => {
    // Same fail-closed local CI gate used by the full-app acceptance test.
    // Never run even a namespaced mutating fixture against a remote database.
    expect(require('../../scripts/neon-adapter/config')().localAcceptance).toBe(true);
    const db = require('../../db');
    // Deliberately never target the shared running app's sandbox aggregate or real users.
    const namespace = `exchange_sandbox_qa_${randomUUID().replaceAll('-', '')}`;
    const store = () => createStore(() => db.getCollection(namespace));
    const a = store(),
      b = store(),
      id = { id: 'local-fixture', mfa: true, isStaff: false, email: 'fixture@example.invalid' },
      now = '2026-12-27T20:00:00Z';
    const save = (s, key, message) =>
      s.change(data =>
        execute(
          data,
          id,
          { type: 'OPEN_CASE', payload: { subject: 'Local durable QA', message }, requestId: key },
          now
        )
      );
    try {
      const receipts = await Promise.all(
        Array.from({ length: 4 }, (_, i) => save(i % 2 ? a : b, 'same-event', 'first'))
      );
      expect(new Set(receipts.map(r => r.result.id)).size).toBe(1);
      await Promise.all(
        Array.from({ length: 4 }, (_, i) => save(i % 2 ? a : b, `separate-${i}`, `entry ${i}`))
      );
      const before = await a.read();
      expect(before.extras.cases).toHaveLength(5);
      expect(before.extras.audit).toHaveLength(5);
      await db.close();
      const after = await store().read();
      expect(after).toEqual(before);
      expect((await save(store(), 'same-event', 'first')).result.id).toBe(receipts[0].result.id);
    } finally {
      await (await db.getCollection(namespace)).drop();
      await db.close();
    }
  },
  30000
);
