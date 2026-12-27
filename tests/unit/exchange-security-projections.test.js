'use strict';

const assert = require('node:assert/strict');
const suite = globalThis.describe || require('node:test').describe;
const testCase = globalThis.it || require('node:test').it;
const domain = require('../../lib/exchange-domain');
const {
  projected,
  exportDocument,
  actorFor,
  parseCommand,
  execute,
} = require('../../services/exchange/service');

const orgs = ['synthetic-a', 'synthetic-b'];
function example() {
  let state = domain.createState();
  for (const id of orgs) {
    const actor = { role: 'member', id: `uid-${id}`, orgId: id };
    state = domain.applyCommand(
      state,
      actor,
      {
        type: 'APPLY_ORG',
        legalName: `Example ${id}`,
        registryId: `ID-${id}`,
        eligibility: 'participant',
      },
      { now: '2026-12-20T12:00:00Z' }
    ).state;
  }
  return {
    domain: state,
    extras: {
      memberships: orgs.map(orgId => ({ userId: `uid-${orgId}`, orgId, role: 'owner' })),
      profiles: orgs.map(orgId => ({ orgId, contactEmail: `${orgId}@example.invalid` })),
      cases: orgs.map(orgId => ({
        id: `case-${orgId}`,
        orgId,
        openedBy: `uid-${orgId}`,
        messages: [{ message: `private message ${orgId}` }],
      })),
      invites: orgs.map(orgId => ({
        id: `invite-${orgId}`,
        orgId,
        email: `invite-${orgId}@example.invalid`,
      })),
      saved: [],
      preferences: [],
      requests: [],
      audit: [{ resourceId: 'ledger-only-reference' }],
    },
  };
}
suite('Exchange support, documents and staff projections', () => {
  testCase(
    'ordinary member sees only their own application document, profiles, cases and invitations',
    () => {
      const data = example(),
        id = orgs[0];
      const a = actorFor(data.extras, { id: `uid-${id}`, mfa: true });
      const p = projected(data, a);
      const ownDoc = `application-${id}`;
      assert.ok(p.documents.some(d => d.id === ownDoc));
      assert.match(exportDocument(data, a, ownDoc), /Synthetic record/);
      assert.ok(!JSON.stringify(p).includes(orgs[1]));
      assert.throws(
        () => exportDocument(data, a, `application-${orgs[1]}`),
        e => e.status === 404
      );
    }
  );

  testCase(
    'support-only and unscoped staff cannot use applications, verification contacts or audit',
    () => {
      const data = example();
      const who = scopes =>
        actorFor(data.extras, { id: 'staff', isStaff: true, scopes, mfa: true });
      const support = projected(data, who(['support']));
      assert.equal(support.cases.length, 2);
      assert.equal(support.profiles, undefined);
      assert.equal(support.supportAudit, undefined);
      assert.equal(support.invitations.length, 0);
      assert.throws(
        () => exportDocument(data, who(['support']), `application-${orgs[0]}`),
        e => e.status === 404
      );
      const restricted = projected(data, who([]));
      assert.equal(restricted.cases.length, 0);
      for (const privateValue of [...orgs, 'ledger-only-reference']) {
        assert.ok(!JSON.stringify(restricted).includes(privateValue));
      }
      assert.throws(() =>
        actorFor(data.extras, { id: `uid-${orgs[0]}`, isStaff: true, scopes: ['review'] })
      );
    }
  );

  testCase(
    'commands allow only explicit scalar fields and never accept staff or provider authority through JSON',
    () => {
      const id = 'unique-fixture-key';
      const parse = (type, payload) => parseCommand({ type, requestId: id, payload });
      assert.throws(() =>
        parse('OPEN_CASE', { subject: 'question', message: 'note', role: 'admin' })
      );
      assert.throws(() => parse('CREATE_ORDER', { orgId: orgs[1] }));
      assert.throws(() => parse('CREATE_ORDER', { quantityHalfUnits: { value: 2 } }));
      assert.throws(() => parse('PROVIDER_SETTLED', {}));
      assert.throws(() => parse('OPEN_BANK_ACCOUNT', {}));
    }
  );
});

suite('Exchange evidence sample handling', () => {
  const files = require('../../services/exchange/documents');
  testCase(
    'accepts only supplied sample bytes and stores neither input filename nor arbitrary content',
    () => {
      const d = example(),
        orgId = orgs[0],
        a = actorFor(d.extras, { id: `uid-${orgId}`, mfa: true });
      const input = {
        fileName: 'example-filename.pdf',
        purpose: 'application',
        mimeType: 'application/pdf',
        base64: files.safeSample('pdf').bytes.toString('base64'),
        requestId: 'sample-request-id',
      };
      assert.throws(
        () =>
          files.validateUpload({
            ...input,
            base64: Buffer.from('ordinary unrelated text').toString('base64'),
          }),
        e => e.code === 'SYNTHETIC_FILE_REQUIRED'
      );
      const fields = files.validateUpload(input);
      const { data, result } = files.storeUpload(d, a, fields, '2026-12-20T12:00:00.000Z');
      const row = data.extras.files.find(f => f.id === result.id);
      assert.equal(row.ext, 'pdf');
      assert.ok(!JSON.stringify(data).includes(input.fileName));
      assert.ok(!JSON.stringify(data).includes(input.base64));
      assert.equal(files.list(data, a).length, 1);
      const other = actorFor(data.extras, { id: `uid-${orgs[1]}`, mfa: true });
      assert.equal(files.list(data, other).length, 0);
      assert.throws(
        () => files.download(data, other, result.id),
        e => e.status === 404
      );
      assert.throws(
        () =>
          files.download(data, { role: 'admin', id: 'case-help', scopes: ['support'] }, result.id),
        e => e.status === 404
      );
    }
  );
});

suite('Private application drafts, invitation authority and notification preferences', () => {
  const now = '2026-12-20T12:00:00.000Z';
  const identities = {
    newcomer: { id: 'newcomer-a', mfa: true, email: 'newcomer-a@example.invalid' },
    other: { id: 'newcomer-b', mfa: true, email: 'newcomer-b@example.invalid' },
    owner: { id: 'uid-synthetic-a', mfa: true, email: 'owner-a@example.invalid' },
    otherOwner: { id: 'uid-synthetic-b', mfa: true, email: 'owner-b@example.invalid' },
    verifier: { id: 'independent-verifier', isStaff: true, scopes: ['verify'], mfa: true },
  };
  function scenario() {
    let data = example(),
      count = 0;
    // Pure domain test fixture: eligible owner is already independently verified.
    for (const orgId of orgs) {
      data.domain = domain.applyCommand(
        data.domain,
        {
          role: 'admin',
          id: 'fixture-reviewer',
          scopes: ['verify'],
        },
        { type: 'VERIFY_ORG', orgId, approved: true, reference: 'fixture-only-ref' },
        { now }
      ).state;
    }
    function act(who, type, payload, at = now) {
      const { data: next, result } = execute(
        data,
        who,
        parseCommand({
          type,
          payload,
          requestId: `fixture-command-${++count}`,
        }),
        at
      );
      data = next;
      return result;
    }
    function view(who, at = now) {
      return projected(data, actorFor(data.extras, who), at);
    }
    return { act, view, state: () => data };
  }

  testCase(
    'drafts never appear to staff or unrelated users; privacy consent cannot be saved as a draft field',
    () => {
      const { act, view, state } = scenario();
      const { newcomer, other, owner, verifier } = identities;
      act(newcomer, 'SAVE_APPLICATION_DRAFT', {
        legalName: 'Draft fixture only',
        contactEmail: 'draft-only@example.invalid',
      });
      const before = JSON.stringify(state());
      assert.throws(() =>
        act(newcomer, 'SAVE_APPLICATION_DRAFT', { evidenceRef: 'evidence-nonexistent' })
      );
      assert.throws(() => act(newcomer, 'SAVE_APPLICATION_DRAFT', { privacyConsent: true }));
      assert.equal(JSON.stringify(state()), before);
      assert.equal(view(newcomer).applicationDraft.legalName, 'Draft fixture only');
      for (const viewer of [other, owner, verifier]) {
        assert.ok(!JSON.stringify(view(viewer)).includes('draft-only@example.invalid'));
        assert.equal(view(viewer).applicationDraft, null);
      }
      act(other, 'DISCARD_APPLICATION_DRAFT', {});
      assert.ok(view(newcomer).applicationDraft);
      act(newcomer, 'SAVE_APPLICATION_DRAFT', { contactEmail: null });
      assert.equal(view(newcomer).applicationDraft.contactEmail, undefined);
      act(newcomer, 'DISCARD_APPLICATION_DRAFT', {});
      assert.equal(view(newcomer).applicationDraft, null);
      assert.ok(!JSON.stringify(state()).includes('draft-only@example.invalid'));
    }
  );

  testCase(
    'withdrawal freezes a claimed invitation and cannot be done by an owner from a different organisation',
    () => {
      const { owner, otherOwner, newcomer, verifier } = identities;
      const { act, view, state } = scenario();
      const { id } = act(owner, 'INVITE_MEMBER', { email: newcomer.email, role: 'signatory' });
      act(newcomer, 'ACCEPT_INVITE', { inviteId: id });
      const before = JSON.stringify(state());
      assert.throws(() => act(otherOwner, 'WITHDRAW_INVITE', { inviteId: id }));
      assert.equal(JSON.stringify(state()), before);
      act(owner, 'WITHDRAW_INVITE', { inviteId: id });
      assert.throws(() =>
        act(verifier, 'APPROVE_MEMBER', { inviteId: id, reference: 'synthetic-approval' })
      );
      assert.equal(view(newcomer).actor.orgId, null);
      assert.equal(view(newcomer).actor.canSign, false);
      const second = act(owner, 'INVITE_MEMBER', { email: newcomer.email, role: 'signatory' });
      assert.throws(() =>
        act(newcomer, 'ACCEPT_INVITE', { inviteId: second.id }, '2026-12-27T12:00:00.000Z')
      );
      assert.equal(view(newcomer).actor.orgId, null);
    }
  );

  testCase(
    'independent approval requires fresh trusted nominee eligibility and clears the nominee draft',
    () => {
      const { owner, newcomer, verifier } = identities;
      const { act, view, state } = scenario();
      act(newcomer, 'SAVE_APPLICATION_DRAFT', { legalName: 'Discard when membership approved' });
      const { id } = act(owner, 'INVITE_MEMBER', { email: newcomer.email, role: 'signatory' });
      act(newcomer, 'ACCEPT_INVITE', { inviteId: id });
      const before = JSON.stringify(state());
      const payload = { inviteId: id, reference: 'synthetic-approval' };
      const candidate = { id: newcomer.id, email: newcomer.email, eligible: true };
      for (const invitee of [
        undefined,
        { ...candidate, eligible: false },
        { ...candidate, id: 'not-this-nominee' },
        { ...candidate, email: 'changed@example.invalid' },
      ]) {
        assert.throws(
          () => act({ ...verifier, invitee }, 'APPROVE_MEMBER', payload),
          e => e.code === 'INVITEE_RECHECK_REQUIRED'
        );
        assert.equal(JSON.stringify(state()), before);
      }
      act({ ...verifier, invitee: candidate }, 'APPROVE_MEMBER', payload);
      assert.equal(view(newcomer).actor.canSign, true);
      assert.equal(view(newcomer).applicationDraft, null);
      assert.ok(!JSON.stringify(state()).includes('Discard when membership approved'));
    }
  );
  testCase(
    'optional notification preferences are private and cannot suppress scoped case status notices',
    () => {
      const { act, view } = scenario();
      const { owner, otherOwner } = identities;
      const before = view(owner).notifications.map(n => n.id);
      assert.ok(before.length > 0);
      act(owner, 'UPDATE_PREFERENCES', {
        emailUpdates: false,
        dealUpdates: false,
        supportUpdates: false,
        deadlineUpdates: false,
      });
      assert.equal(
        JSON.stringify(view(owner).notifications.map(n => n.id)),
        JSON.stringify(before)
      );
      assert.ok(!view(otherOwner).notifications.some(n => before.includes(n.id)));
      act(owner, 'UPDATE_PREFERENCES', { emailUpdates: true });
      assert.equal(view(owner).preferences.emailUpdates, true);
      assert.equal(view(otherOwner).preferences.emailUpdates, false);
      assert.throws(() => act(owner, 'UPDATE_PREFERENCES', { mandatoryNotices: false }));
      assert.throws(() => act(owner, 'UPDATE_PREFERENCES', { emailUpdates: 'no' }));
    }
  );
});
