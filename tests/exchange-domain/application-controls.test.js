'use strict';
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const test = globalThis.it || require('node:test').test;
const { createStore } = require('../../services/exchange/store');
const { parseCommand, execute, projected, actorFor } = require('../../services/exchange/service');
const uploads = require('../../services/exchange/documents');

const at = '2026-12-27T20:00:00.000Z',
  day = 86400000;
const party = id => ({ id, email: `${id}@example.invalid`, isStaff: false, mfa: true });
const admin = id => ({ ...party(id), isStaff: true, scopes: ['verify'] });
const applicant = party('synthetic-owner'),
  invited = party('synthetic-signatory'),
  other = party('synthetic-other');
const reviewer = admin('synthetic-officer'),
  confirmer = admin('synthetic-confirmer');
const firstApplication = {
  legalName: 'Unsubmitted Draft Synthetic Limited',
  registryId: 'DRAFT-ORG-A',
  eligibility: 'participant',
};
const formal = {
  ...firstApplication,
  companyNumber: 'SIM-COMP',
  country: 'United Kingdom',
  representative: 'Synthetic Representative',
  jobTitle: 'Compliance officer',
  contactEmail: 'fixture@example.invalid',
  evidenceRef: 'SIM-EVIDENCE',
  privacyConsent: true,
};
const wire = v => JSON.parse(JSON.stringify(v));
const same = (actual, expected) => assert.equal(JSON.stringify(actual), JSON.stringify(expected));
function harness() {
  // Simulate the storage adapter's durable JSON round trip and CAS sequence.
  // Every operation uses a fresh service/store instance over the same row.
  let persisted = null,
    now = Date.parse(at);
  const collection = {
    async findOne() {
      return persisted && wire(persisted);
    },
    async insertIfAbsent(_q, row) {
      if (!persisted) {
        persisted = wire(row);
      }
      return { document: wire(persisted) };
    },
    async updateOne(q, up) {
      if (!persisted || persisted.seq !== q.seq) {
        return { matchedCount: 0 };
      }
      persisted = wire({ ...persisted, ...up.$set, seq: persisted.seq + up.$inc.seq });
      return { matchedCount: 1 };
    },
  };
  const store = () => createStore(async () => collection);
  const clock = () => new Date(now).toISOString();
  const cmd = async (a, type, payload = {}, requestId = randomUUID()) => {
    const c = parseCommand({ type, payload, requestId });
    // Trusted account lookup stub, not a request field.
    const actor =
      type === 'APPROVE_MEMBER' && a.invitee === undefined
        ? { ...a, invitee: { id: invited.id, email: invited.email, eligible: true } }
        : a;
    return (await store().change(state => execute(state, actor, c, clock()))).result;
  };
  const view = async a => {
    const d = await store().read();
    return projected(d, actorFor(d.extras, a), clock());
  };
  const enrol = async (a, p = formal) => {
    const r = await cmd(a, 'APPLY_ORG', p);
    await cmd(reviewer, 'SUBMIT_ORG_REVIEW', {
      orgId: r.id,
      reference: 'synthetic-review',
      notes: 'Synthetic organisation check',
      legalChecked: true,
      eligibilityChecked: true,
      authorityChecked: true,
    });
    await cmd(confirmer, 'VERIFY_ORG', {
      orgId: r.id,
      approved: true,
      reference: 'synthetic-second-review',
    });
    return r.id;
  };
  return {
    cmd,
    view,
    enrol,
    advance: ms => {
      now += ms;
    },
    seq: () => persisted?.seq ?? 0,
    read: () => store().read(),
    clock,
    store,
  };
}
const rejects = (func, code) => assert.rejects(func, e => e.code === code);
test('draft survives independent store reads without becoming a submitted/verified application; draft data is private', async () => {
  const h = harness();
  await h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', {
    ...firstApplication,
    representative: 'Private Synthetic Draft Representative',
  });
  const mine = await h.view(applicant),
    staff = await h.view(reviewer),
    stranger = await h.view(other);
  same(mine.applicationDraft, {
    ...firstApplication,
    representative: 'Private Synthetic Draft Representative',
  });
  assert.equal(staff.applicationDraft, null);
  assert.equal(stranger.applicationDraft, null);
  assert.deepEqual(staff.organisations, []);
  assert.ok(!JSON.stringify(staff).includes(firstApplication.legalName));
  assert.equal((await h.read()).domain.revision, 0);
  await h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', {
    representative: null,
    contactEmail: 'draft@example.invalid',
  });
  assert.equal((await h.view(applicant)).applicationDraft.representative, undefined);
  assert.equal((await h.view(applicant)).applicationDraft.legalName, firstApplication.legalName);
  await h.cmd(applicant, 'DISCARD_APPLICATION_DRAFT');
  assert.equal((await h.view(applicant)).applicationDraft, null);
});
test('draft mutation requires trusted applicant identity and MFA, rejects unauthorised/unsupported fields', async () => {
  const h = harness();
  // Invalid payload fails before persistent state is written.
  await rejects(
    () => h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', { ...firstApplication, privacyConsent: true }),
    'INVALID_FIELDS'
  );
  await rejects(
    () => h.cmd({ ...applicant, mfa: false }, 'SAVE_APPLICATION_DRAFT', firstApplication),
    'MFA_REQUIRED'
  );
  await rejects(() => h.cmd(reviewer, 'SAVE_APPLICATION_DRAFT', firstApplication), 'FORBIDDEN');
  await rejects(
    () => h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', { eligibility: 'consumer' }),
    'INVALID_ELIGIBILITY'
  );
  await rejects(
    () => h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', { evidenceRef: 'evidence-foreign' }),
    'NOT_FOUND'
  );
  await h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', firstApplication);
  await rejects(() => h.cmd(applicant, 'APPLY_ORG', firstApplication), 'CONSENT_REQUIRED');
  assert.equal((await h.view(applicant)).applicationDraft.registryId, firstApplication.registryId);
  await h.enrol(applicant);
  assert.equal((await h.view(applicant)).applicationDraft, null);
  assert.equal((await h.read()).extras.applicationDrafts.length, 0);
  await rejects(
    () => h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', { legalName: 'Wrong stage' }),
    'FORBIDDEN'
  );
});
test('claimed invite expires at its original seven-day deadline, cannot be approved stale; replacement is independent', async () => {
  const h = harness();
  await h.enrol(applicant);
  await h.cmd(invited, 'SAVE_APPLICATION_DRAFT', { legalName: 'Separate draft' });
  const i = await h.cmd(applicant, 'INVITE_MEMBER', { email: invited.email, role: 'signatory' });
  await rejects(() => h.cmd(other, 'ACCEPT_INVITE', { inviteId: i.id }), 'NOT_FOUND');
  h.advance(6 * day);
  await h.cmd(invited, 'ACCEPT_INVITE', { inviteId: i.id });
  await rejects(
    () => h.cmd(applicant, 'INVITE_MEMBER', { email: invited.email, role: 'originator' }),
    'INVITATION_EXISTS'
  );
  h.advance(day);
  const v = await h.view(applicant);
  assert.equal(v.invitations.find(r => r.id === i.id).status, 'expired');
  await rejects(
    () => h.cmd(reviewer, 'APPROVE_MEMBER', { inviteId: i.id, reference: 'late-ref' }),
    'INVITATION_EXPIRED'
  );
  assert.equal((await h.view(invited)).organisation, null);
  const replacement = await h.cmd(applicant, 'INVITE_MEMBER', {
    email: invited.email,
    role: 'signatory',
  });
  assert.notEqual(replacement.id, i.id);
  await h.cmd(invited, 'ACCEPT_INVITE', { inviteId: replacement.id });
  await h.cmd(reviewer, 'APPROVE_MEMBER', { inviteId: replacement.id, reference: 'approved-role' });
  const m = await h.view(invited);
  assert.equal(m.actor.canSign, true);
  assert.equal(m.applicationDraft, null);
  assert.equal((await h.read()).extras.applicationDrafts.length, 0);
});
test('withdrawal of a pending/claimed invitation prevents approval; another owner or admitted signatory cannot withdraw', async () => {
  const h = harness();
  await h.enrol(applicant);
  await h.enrol(other, { ...formal, registryId: 'OTHER-REG' });
  const first = await h.cmd(applicant, 'INVITE_MEMBER', {
    email: invited.email,
    role: 'signatory',
  });
  await rejects(() => h.cmd(other, 'WITHDRAW_INVITE', { inviteId: first.id }), 'NOT_FOUND');
  const requestId = randomUUID(),
    before = h.seq();
  const withdrawn = await h.cmd(applicant, 'WITHDRAW_INVITE', { inviteId: first.id }, requestId);
  same(await h.cmd(applicant, 'WITHDRAW_INVITE', { inviteId: first.id }, requestId), withdrawn);
  assert.equal(h.seq(), before + 1);
  await rejects(() => h.cmd(invited, 'ACCEPT_INVITE', { inviteId: first.id }), 'NOT_FOUND');
  const second = await h.cmd(applicant, 'INVITE_MEMBER', {
    email: invited.email,
    role: 'signatory',
  });
  await h.cmd(invited, 'ACCEPT_INVITE', { inviteId: second.id });
  await h.cmd(applicant, 'WITHDRAW_INVITE', { inviteId: second.id });
  await rejects(
    () => h.cmd(reviewer, 'APPROVE_MEMBER', { inviteId: second.id, reference: 'withdrawn-ref' }),
    'NOT_FOUND'
  );
  const third = await h.cmd(applicant, 'INVITE_MEMBER', {
    email: invited.email,
    role: 'signatory',
  });
  await h.cmd(invited, 'ACCEPT_INVITE', { inviteId: third.id });
  await h.cmd(reviewer, 'APPROVE_MEMBER', { inviteId: third.id, reference: 'new-role' });
  const pending = await h.cmd(applicant, 'INVITE_MEMBER', {
    email: 'pending@example.invalid',
    role: 'auditor',
  });
  await rejects(() => h.cmd(invited, 'WITHDRAW_INVITE', { inviteId: pending.id }), 'FORBIDDEN');
  await rejects(
    () => h.cmd(applicant, 'WITHDRAW_INVITE', { inviteId: third.id }),
    'INVITATION_CLOSED'
  );
});
test('notification categories default off, change independently and belong only to the acting account', async () => {
  const h = harness(),
    off = {
      emailUpdates: false,
      dealUpdates: false,
      supportUpdates: false,
      deadlineUpdates: false,
    };
  same((await h.view(applicant)).preferences, off);
  await h.cmd(applicant, 'UPDATE_PREFERENCES', { emailUpdates: true, dealUpdates: true });
  await h.cmd(applicant, 'UPDATE_PREFERENCES', { deadlineUpdates: true, emailUpdates: false });
  same((await h.view(applicant)).preferences, { ...off, dealUpdates: true, deadlineUpdates: true });
  same((await h.view(other)).preferences, off);
  await rejects(
    () => h.cmd(applicant, 'UPDATE_PREFERENCES', { supportUpdates: 'yes' }),
    'INVALID_FIELD'
  );
  await rejects(
    () => h.cmd(applicant, 'UPDATE_PREFERENCES', { actorId: other.id, emailUpdates: true }),
    'INVALID_FIELDS'
  );
});
test('pre-submission evidence and application draft remain private until final application authorisation', async () => {
  const h = harness();
  const evidenceId = 'evidence-fixture-private';
  const unselectedId = 'evidence-fixture-unselected';
  // A harmless known synthetic document receipt; exercise projection and download
  // scope rather than opening the third-party-controlled contents of a file.
  await h.store().change(d => {
    d.extras.files = [
      {
        id: evidenceId,
        uploader: applicant.id,
        orgId: null,
        purpose: 'application',
        ext: 'pdf',
        createdAt: h.clock(),
      },
    ];
    d.extras.files.push({ ...d.extras.files[0], id: unselectedId });
    return { data: d, result: {} };
  });
  await h.cmd(applicant, 'SAVE_APPLICATION_DRAFT', {
    ...firstApplication,
    evidenceRef: evidenceId,
  });
  assert.ok((await h.view(applicant)).documents.some(d => d.id === evidenceId));
  assert.ok(!(await h.view(reviewer)).documents.some(d => d.id === evidenceId));
  assert.ok(!(await h.view(other)).documents.some(d => d.id === evidenceId));
  const data = await h.read();
  assert.throws(
    () => uploads.download(data, actorFor(data.extras, reviewer), evidenceId, h.clock()),
    e => e.code === 'NOT_FOUND'
  );
  await h.cmd(applicant, 'APPLY_ORG', { ...formal, evidenceRef: evidenceId });
  const after = await h.view(reviewer);
  assert.ok(after.documents.some(d => d.id === evidenceId));
  assert.ok(!after.documents.some(d => d.id === unselectedId));
  assert.ok((await h.view(applicant)).documents.some(d => d.id === unselectedId));
});

test('fresh trusted invitee recheck blocks changed account address, identity or eligibility', async () => {
  const h = harness();
  await h.enrol(applicant);
  const invitation = await h.cmd(applicant, 'INVITE_MEMBER', {
    email: invited.email,
    role: 'signatory',
  });
  await h.cmd(invited, 'ACCEPT_INVITE', { inviteId: invitation.id });
  for (const nominee of [
    null,
    { id: invited.id, email: 'changed@example.invalid', eligible: true },
    { id: invited.id, email: invited.email, eligible: false },
    { id: other.id, email: invited.email, eligible: true },
  ]) {
    await rejects(
      () =>
        h.cmd({ ...reviewer, invitee: nominee }, 'APPROVE_MEMBER', {
          inviteId: invitation.id,
          reference: 'stale-nominee',
        }),
      'INVITEE_RECHECK_REQUIRED'
    );
    assert.equal((await h.view(invited)).actor.orgId, null);
  }
  await h.cmd(reviewer, 'APPROVE_MEMBER', { inviteId: invitation.id, reference: 'fresh-approved' });
  assert.equal((await h.view(invited)).actor.canSign, true);
});
