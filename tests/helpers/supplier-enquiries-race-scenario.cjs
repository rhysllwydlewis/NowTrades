'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');
const markup = fs.readFileSync('public/dashboard-supplier.html', 'utf8');
const source = fs.readFileSync('public/assets/js/pages/supplier-dashboard-enquiries.js', 'utf8');
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0));
};
const deferred = () => {
  let release;
  const wait = new Promise(r => (release = r));
  return { wait, release };
};
(async () => {
  const dom = new JSDOM(markup, {
    url: 'https://nowtrades.test/dashboard/supplier',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window,
    d = w.document;
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
    this.dispatchEvent(new w.Event('close'));
  };
  const A = {
    id: 'a',
    customerName: 'Alice',
    email: 'alice@example.invalid',
    message: 'Alice private',
    source: 'quote_request',
    status: 'new',
    createdAt: '2026-12-27T10:00:00Z',
  };
  const B = {
    id: 'b',
    customerName: 'Bob',
    email: 'bob@example.invalid',
    message: 'Bob private',
    source: 'contact_form',
    status: 'new',
    createdAt: '2026-12-27T11:00:00Z',
  };
  const state = { a: A, b: B };
  const patchGate = deferred();
  const cardGate = deferred();
  const listGate = deferred();
  const oldDetail = deferred();
  const sends = [];
  let replyCount = 0;
  let holdPatch = true,
    holdDetail = false,
    details = 0,
    holdList = false,
    listCalls = 0,
    holdCard = false;
  const counts = () => ({
    total: 2,
    new: state.a.status === 'new' ? 2 : 1,
    bySource: { quoteRequests: 1, contactForm: 1 },
  });
  let cardSnapshot = null;
  const api = {
    getContext: () => ({ noProfile: false, model: { verification: { approved: true } } }),
    getJson: async path => {
      if (path.includes('?')) {
        const params = new URL(path, 'https://nowtrades.test').searchParams;
        if (params.get('limit') === '3') {
          if (holdCard && !cardSnapshot) {
            cardSnapshot = counts();
            await cardGate.wait;
            return {
              status: 200,
              data: {
                enquiries: [{ ...A }, { ...B }],
                counts: cardSnapshot,
                pagination: { page: 1, totalPages: 1 },
              },
            };
          }
        } else if (holdList && ++listCalls === 1) await listGate.wait;
        return {
          status: 200,
          data: {
            enquiries: [{ ...state.a }, { ...state.b }],
            counts: counts(),
            pagination: { page: 1, totalPages: 1 },
          },
        };
      }
      const id = path.split('/').at(-1);
      const snapshot = { ...state[id] };
      if (holdDetail && id === 'a' && ++details === 1) await oldDetail.wait;
      return { status: 200, data: { enquiry: snapshot } };
    },
    sendJson: async (path, method, body) => {
      const id = path.split('/')[4];
      sends.push([id, method, body]);
      if (method === 'PATCH') {
        if (holdPatch) await patchGate.wait;
        state[id] = { ...state[id], status: body.status };
        return { ok: true, data: { enquiry: { ...state[id] } } };
      }
      replyCount++;
      if (replyCount === 1) throw new TypeError('Synthetic connection reset');
      if (replyCount === 2) return { ok: false, status: 409, data: { code: 'REPLY_IN_PROGRESS' } };
      state[id] = {
        ...state[id],
        status: 'handled',
        replies: [{ message: body.message, sentAt: '2026-12-27T12:00:00Z' }],
      };
      return { ok: true, data: { enquiry: { ...state[id] } } };
    },
    toast: () => {},
  };
  w.SupplierDashboardHome = api;
  w.eval(source);
  await settle();
  d.dispatchEvent(new w.Event('sdh:rendered'));
  await settle();
  const click = selector => {
    const node = d.querySelector(selector);
    if (node) node.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  };
  const selected = () => d.querySelector('#sdh-enquiry-title')?.textContent || '';
  const row = id => click('#sdh-enquiries-list [data-enquiry-id="' + id + '"]');
  const open = () => d.dispatchEvent(new w.Event('sdh:open-enquiries'));
  open();
  await settle();
  row('a');
  await settle();
  const oldForm = d.querySelector('#sdh-enquiry-reply-form');
  click('#sdh-enquiries-detail [data-status="handled"]');
  await settle();
  const locked = d.querySelector('#sdh-enquiry-reply-form button[type="submit"]').disabled;
  // Programmatic second click on the same button is ignored too.
  click('#sdh-enquiries-detail [data-status="handled"]');
  await settle();
  row('b');
  await settle();
  const before = selected();
  oldForm.elements.message.value = 'Private for Alice';
  oldForm.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  patchGate.release();
  holdPatch = false;
  await settle();
  const after = selected();
  const form = d.querySelector('#sdh-enquiry-reply-form');
  const label = form?.querySelector('label')?.textContent || '';
  form.elements.message.value = 'For the displayed customer';
  form.elements.message.dispatchEvent(new w.Event('input', { bubbles: true }));
  const nativeSubmit = () =>
    d.querySelector('#sdh-enquiry-reply-form button[type="submit"]').click();
  nativeSubmit();
  await settle();
  const transportNotice =
    d
      .querySelector('#sdh-enquiry-reply-status')
      ?.textContent.includes('could not confirm whether') || false;
  const lockedDraft =
    d.querySelector('#sdh-enquiry-reply').readOnly &&
    d.querySelector('#sdh-enquiry-reply').value === 'For the displayed customer';
  nativeSubmit();
  await settle();
  const pendingNotice =
    d.querySelector('#sdh-enquiry-reply-status')?.textContent.includes('still being processed') ||
    false;
  nativeSubmit();
  await settle();
  const acknowledgedOnce = d.querySelectorAll('.sdh-enq__replies .sdh-enq__reply').length === 1;
  const replyPosts = sends.filter(row => row[1] === 'POST');
  const sameIntent =
    replyPosts.length === 3 &&
    replyPosts.every(
      row =>
        row[0] === 'b' &&
        row[2].message === 'For the displayed customer' &&
        row[2].idempotencyKey === replyPosts[0][2].idempotencyKey
    );
  // A->B->A with a held A detail cannot overwrite the later A update.
  holdDetail = true;
  row('a');
  await settle();
  row('b');
  await settle();
  row('a');
  await settle();
  const newer = selected();
  // A has an updated status; first A detail response froze older state before this operation.
  click('#sdh-enquiries-detail [data-status="new"]');
  await settle();
  const updated = d.querySelector('#sdh-enquiries-detail').textContent;
  oldDetail.release();
  await settle();
  const final = d.querySelector('#sdh-enquiries-detail').textContent;
  // Closing during a list request triggered from a card and reopening is a new drawer.
  click('#sdh-enquiries-close');
  await settle();
  holdList = true;
  click('#sdh-enquiries-body [data-enquiry-id="a"]');
  await settle();
  click('#sdh-enquiries-close');
  await settle();
  open();
  await settle();
  listGate.release();
  await settle();
  const noOldSelection = !d.querySelector('#sdh-enquiry-title');
  // Hold an older card refresh while a newer refresh sees changed counts.
  click('#sdh-enquiries-close');
  await settle();
  holdCard = true;
  open();
  await settle();
  click('#sdh-enquiries-close');
  await settle();
  state.a = { ...state.a, status: 'read' };
  open();
  await settle();
  click('#sdh-enquiries-close');
  await settle();
  const latestCard = d.querySelector('#sdh-enquiries-body').textContent;
  cardGate.release();
  await settle();
  const staleCardIgnored = d.querySelector('#sdh-enquiries-body').textContent === latestCard;
  const result = {
    before,
    after,
    label,
    locked,
    transportNotice,
    lockedDraft,
    pendingNotice,
    acknowledgedOnce,
    sameIntent,
    staleCardIgnored,
    patchCount: sends.filter(r => r[1] === 'PATCH').length,
    firstPatch: sends.find(r => r[1] === 'PATCH')?.[0],
    replyTo: sends.find(r => r[1] === 'POST')?.[0],
    newer,
    updated: updated.includes('Status: New'),
    staleDetailIgnored: final === updated,
    noOldSelection,
    aliceTextAbsentAfterB: label.includes('Bob'),
  };
  console.log(JSON.stringify(result));
  dom.window.close();
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
