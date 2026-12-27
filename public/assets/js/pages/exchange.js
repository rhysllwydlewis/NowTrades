/* Private workspace: HTTP session and scoped server projections are the only authority. */
(() => {
  'use strict';
  const V = window.ExchangeViews,
    bar = document.querySelector('#bar'),
    rail = document.querySelector('#rail'),
    main = document.querySelector('#content'),
    dialog = document.querySelector('#dialog'),
    live = document.querySelector('#announce');
  const api = '/api/exchange/v1',
    pending = new Map();
  const blank = () => ({
    organisation: null,
    organisations: [],
    orders: [],
    deals: [],
    cases: [],
    documents: [],
    notifications: [],
    savedOfferIds: [],
    invitations: [],
    preferences: {},
  });
  const C = {
    s: { mode: 'unknown', authenticated: false },
    w: blank(),
    draft: {},
    year: '2026/27',
    deadline: '30 Sep 2027',
  };
  const publicKeys = new Set(['landing', 'fees', 'signin', 'reset', 'mfa']);
  const unverifiedKeys = new Set([
    'application',
    'evidence',
    'review',
    'pending',
    'verification',
    'team',
    'support',
    'case',
    'preferences',
    'security',
    'profile',
    'documents',
    'deals',
    'deal',
  ]);
  let focused = null,
    previousKey = '',
    openDialog = null,
    busy = false,
    loadProblem = '',
    message = '',
    loaded = false;
  let sessionEpoch = 0,
    navigationEpoch = 0;
  const mutations = new Set();
  const context = () => ({
    session: sessionEpoch,
    navigation: navigationEpoch,
    hash: location.hash,
    actor: C.s.actor?.id,
    dialog: openDialog,
  });
  const sameSession = ctx => ctx.session === sessionEpoch && ctx.actor === C.s.actor?.id;
  const sameView = ctx =>
    sameSession(ctx) &&
    ctx.navigation === navigationEpoch &&
    ctx.hash === location.hash &&
    ctx.dialog === openDialog;
  function clearSession(code) {
    sessionEpoch++;
    mutations.clear();
    pending.clear();
    C.draft = {};
    C.w = blank();
    C.s = {
      mode:
        code === 'MFA_REQUIRED' ? 'sandbox' : code === 'EXCHANGE_DISABLED' ? 'disabled' : 'unknown',
      authenticated: false,
    };
    loadProblem = code === 'EXCHANGE_DISABLED' ? '' : code;
    closeModal();
    dialog.replaceChildren();
    paint();
  }
  const say = t => {
    live.textContent = t;
  };
  const byId = (set, id) => set.find(x => String(x.id) === String(id));
  function route() {
    const raw = location.hash.slice(1);
    const [key, encodedId = ''] = raw.split('/');
    let id;
    try {
      id = decodeURIComponent(encodedId);
    } catch {
      return ['missing', ''];
    }
    return [key || (C.s.authenticated ? 'overview' : 'landing'), id];
  }
  function go(key, id) {
    const next = V.href(key, id);
    if (location.hash !== next) {
      location.hash = next;
    } else {
      paint();
    }
  }
  function normalized(data) {
    const n = { ...blank(), ...data };
    for (const key of [
      'orders',
      'deals',
      'cases',
      'documents',
      'notifications',
      'savedOfferIds',
      'invitations',
      'organisations',
    ]) {
      if (!Array.isArray(n[key])) {
        n[key] = [];
      }
    }
    n.preferences ||= {};
    n.organisation ||= n.organisations.find(o => o.id === C.s.actor?.orgId) || null;
    return n;
  }
  const draftKeys = [
    'legalName',
    'companyNumber',
    'country',
    'eligibility',
    'registryId',
    'contactEmail',
    'representative',
    'jobTitle',
    'evidenceRef',
  ];
  const applicationDetailsComplete = a =>
    draftKeys
      .filter(key => key !== 'evidenceRef')
      .every(key => typeof a?.[key] === 'string' && a[key].trim()) &&
    ['participant', 'certificateHolder'].includes(a.eligibility) &&
    a.authority === 'on';
  const copyDraft = a =>
    Object.fromEntries(
      draftKeys.filter(k => typeof a?.[k] === 'string').map(k => [k, a[k].trim()])
    );
  function setWorkspace(data) {
    if (data.actor) {
      C.s.actor = data.actor;
    }
    C.w = normalized(data);
    if (C.w.organisation) {
      C.draft = {};
    } else if (C.w.applicationDraft) {
      C.draft = { ...copyDraft(C.w.applicationDraft.fields || C.w.applicationDraft), ...C.draft };
    }
    if (!canOrder()) {
      for (const deal of C.w.deals) {
        if (Array.isArray(deal.actions)) {
          deal.actions = deal.actions.filter(
            k => !['COUNTER', 'ACCEPT_TERMS', 'CONSENT_INTRO'].includes(k)
          );
        }
      }
    }
    const r = data.schemeRule;
    if (r?.schemeYear) {
      C.year = r.schemeYear;
    }
    if (r?.closesAt && Number.isFinite(Date.parse(r.closesAt))) {
      C.deadline = new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: r.timeZone || 'Europe/London',
      })
        .format(new Date(Date.parse(r.closesAt) - 1))
        .replace('Sept', 'Sep');
    }
  }
  async function json(path, init = {}) {
    const res = await fetch(api + path, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      ...init,
    });
    let body;
    try {
      body = await res.json();
    } catch {
      throw Object.assign(new Error('Exchange returned an unreadable response.'), {
        code: 'INVALID_RESPONSE',
        status: res.status,
      });
    }
    if (!res.ok) {
      throw Object.assign(new Error(body.error || 'The request could not be completed.'), {
        code: body.code,
        status: res.status,
      });
    }
    return body;
  }
  async function reload(force = false) {
    if (!force && (busy || mutations.size)) {
      return;
    }
    busy = true;
    const generation = ++sessionEpoch;
    const former = C.s.actor?.id;
    C.draft = {};
    loadProblem = '';
    try {
      const s = await json('/session');
      if (generation !== sessionEpoch) {
        return;
      }
      C.s = s;
      if (former && former !== s.actor?.id) {
        C.draft = {};
        pending.clear();
      }
      C.w = blank();
      if (s.mode === 'sandbox' && s.authenticated && s.actor?.role === 'member') {
        const data = await json('/workspace');
        if (generation !== sessionEpoch) {
          return;
        }
        if (data.actor?.id !== s.actor.id) {
          throw Object.assign(new Error('The sign-in changed. Refresh securely.'), {
            code: 'SESSION_CHANGED',
          });
        }
        setWorkspace(data);
      }
    } catch (e) {
      if (generation !== sessionEpoch) {
        return;
      }
      loadProblem = e.code || 'OFFLINE';
      C.s = { mode: e.code === 'MFA_REQUIRED' ? 'sandbox' : 'unknown', authenticated: false };
      C.w = blank();
      C.draft = {};
      pending.clear();
    } finally {
      if (generation === sessionEpoch) {
        busy = false;
        loaded = true;
        paint();
      }
    }
  }
  function closeModal() {
    if (dialog.open) {
      dialog.close();
    }
    openDialog = null;
  }
  function showModal(title, body, key = '', id = '') {
    if (!dialog.open) {
      focused = document.activeElement;
    }
    const shown = byId(C.w.deals, id);
    openDialog = { key, id, version: shown?.termsVersion, hash: shown?.contract?.documentHash };
    dialog.classList.toggle('popover', key === 'notifications');
    dialog.innerHTML = `<div class="panel-title"><h2 id="dialog-title">${V.esc(
      title
    )}</h2><button class="icon-btn" type="button" aria-label="Close dialog" data-act="close">${V.icon(
      'close'
    )}</button></div><div class="spaced">${body}</div>`;
    if (!dialog.open) {
      dialog.showModal();
    }
    const first = dialog.querySelector('input:not([type=hidden]),textarea,button');
    if (first) {
      first.focus();
    }
  }
  function modal(k, id) {
    const content = V.dialogContent(C, k, id);
    if (content) {
      showModal(content.title, content.body, k, id);
    } else {
      message = 'This action is not available in the current state.';
      paint();
    }
  }
  const safeActivity = () =>
    C.s.authenticated && C.s.mode === 'sandbox' && C.s.actor?.role === 'member';
  const confirmed = () => {
    const o = C.w.organisation;
    return (
      o?.status === 'VERIFIED' &&
      (!o.verification?.expiresAt || Date.parse(o.verification.expiresAt) > Date.now())
    );
  };
  const canOrder = () =>
    !C.s.actor?.readOnly && ['owner', 'originator'].includes(C.s.actor?.membershipRole);
  function gate(k) {
    if (publicKeys.has(k)) {
      return null;
    }
    if (C.s.actor?.role === 'admin') {
      return (
        V.head('Staff workspace') +
        V.panel(
          'Operations',
          V.empty(
            'Open the staff console',
            'Staff accounts are separate from participant accounts.',
            V.link('Open operations', '/exchange-admin', 'primary'),
            'shield'
          )
        )
      );
    }
    if (loadProblem === 'MFA_REQUIRED') {
      return V.auth('mfa');
    }
    if (loadProblem === 'AUTH_REQUIRED') {
      return V.auth(k === 'application' ? 'applicant-signin' : 'signin');
    }
    if (loadProblem === 'SANDBOX_ACCESS_REQUIRED') {
      return (
        V.head('Access is restricted') +
        V.panel(
          'Exchange sandbox',
          V.empty(
            'This account is not invited',
            'Sign in with an approved sandbox account or contact the verification team.',
            V.link('NowTrades support', '/support'),
            'lock'
          )
        )
      );
    }
    if (loadProblem) {
      return V.access(C, 'unavailable');
    }
    if (C.s.mode === 'disabled') {
      return (
        V.head('Exchange is not open') +
        V.panel(
          'Private workspace',
          V.empty(
            'Live trading is disabled',
            'Applications, offers, payments and transfers are not being accepted.',
            V.link('How the exchange works', '#fees'),
            'lock'
          )
        )
      );
    }
    if (!safeActivity()) {
      return V.auth(k === 'application' ? 'applicant-signin' : 'signin');
    }
    if (!confirmed() && !unverifiedKeys.has(k)) {
      return V.access(
        C,
        C.w.organisation
          ? C.w.organisation.status === 'PENDING'
            ? 'pending'
            : 'restricted'
          : 'required'
      );
    }
    if (
      ['buy', 'sell', 'edit'].includes(k) &&
      (!canOrder() || (k === 'buy' && C.w.organisation?.eligibility !== 'participant'))
    ) {
      return (
        V.head('Request not available') +
        V.panel(
          'Request permissions',
          V.empty(
            'Order authority required',
            'Only eligible authorised order originators may change requests.',
            V.link('Back to requests', '#requests'),
            'lock'
          )
        )
      );
    }
    return null;
  }
  function view(k, id) {
    const denial = gate(k);
    if (denial) {
      return denial;
    }
    const d = byId(C.w.deals, id);
    const o = byId(C.w.orders, id);
    if (d && !d.restricted && ['deal', 'evidence-upload', 'balance'].includes(k)) {
      const adapter = C.w.integrationStatus || {};
      const unavailable =
        adapter.provider === 'unavailable' &&
        [
          'ESCROW_READY',
          'ESCROW_PROPOSED',
          'FUNDING_PENDING',
          'OFFICIAL_TRANSFER_CONFIRMED',
          'RELEASE_PENDING',
          'SELLER_PAID',
          'REFUND_PENDING',
        ].includes(d.status)
          ? 'provider'
          : adapter.registry === 'unavailable' &&
              ['FUNDED_PROTECTED', 'CREDITS_REVERIFIED', 'TRANSFER_PENDING'].includes(d.status)
            ? 'registry'
            : null;
      if (unavailable) {
        const provider = unavailable === 'provider';
        return (
          V.head(
            provider ? 'Provider status unavailable' : 'Registry unavailable',
            provider
              ? 'Escrow confirmation is paused. Do not send payment.'
              : 'Credit verification is paused. Do not transfer credits.',
            '',
            'My deals'
          ) +
          V.panel(
            'Integration status',
            V.notice(
              `The sandbox ${
                unavailable
              } is unavailable. No action will be inferred from a missing response.`
            ) +
              V.lines([
                ['Deal', d.publicReference || d.id],
                ['Last recorded status', V.status(d.status)],
              ]) +
              V.click('Check again', 'refresh', '', 'primary') +
              V.link('Contact support', '#support')
          )
        );
      }
    }
    switch (k) {
      case 'landing':
        return V.landing();
      case 'fees':
        return V.fees();
      case 'signin':
      case 'mfa':
      case 'reset':
        return V.auth(k);
      case 'application':
      case 'evidence':
      case 'review':
        if (C.w.organisation) {
          return V.verification(C);
        }
        return V.application(
          C,
          k === 'application' || !applicationDetailsComplete(C.draft)
            ? 1
            : k === 'evidence' || !C.draft.evidenceRef || C.draft.evidenceChecked !== 'on'
              ? 2
              : 3
        );
      case 'pending':
      case 'verification':
        return V.verification(C);
      case 'overview':
        return V.overview(C);
      case 'matches':
      case 'saved':
        return V.matches(C, k, id);
      case 'buy':
      case 'sell':
        return V.orderForm(C, k);
      case 'edit':
        return o &&
          o.status === 'OPEN' &&
          !o.reservedHalfUnits &&
          o.remainingHalfUnits === o.quantityHalfUnits &&
          Date.parse(o.expiresAt) > Date.now()
          ? V.orderForm(C, o.side, o)
          : V.missing('Request');
      case 'requests':
        return V.orders(C, id || 'all');
      case 'order':
        return V.order(C, o);
      case 'deals':
        return (
          V.head('My deals', 'Your organisation’s private transactions.', '', 'My deals') +
          V.dealList(C, C.w.deals, 'All deals')
        );
      case 'balance':
      case 'contract':
      case 'evidence-upload':
      case 'deal':
        if (d?.restricted) {
          return (
            V.head('Deal under review', d.id, '', 'My deals') +
            V.panel(
              'Restricted deal record',
              V.badge(d.status) +
                V.empty(
                  'Trading actions are restricted',
                  'No private terms or counterparty details are available during this review.',
                  V.link('Contact support', '#support'),
                  'lock'
                )
            )
          );
        }
        return V.dealView(C, d, k);
      case 'documents':
        return V.documents(C);
      case 'profile':
      case 'team':
      case 'security':
      case 'preferences':
        return V.settings(C, k);
      case 'support':
        return V.cases(C);
      case 'case':
        return V.caseView(C, byId(C.w.cases, id));
      default:
        return V.missing('Page');
    }
  }
  function paint() {
    if (!loaded) {
      return;
    }
    const [k, id] = route();
    const pendingReview =
      ['verification', 'pending', 'application', 'evidence', 'review'].includes(k) &&
      C.w.organisation?.status === 'PENDING';
    const app =
      !pendingReview &&
      !publicKeys.has(k) &&
      safeActivity() &&
      (!['application', 'evidence', 'review'].includes(k) || !!C.w.organisation);
    const h = V.shell(C, k, app);
    bar.innerHTML = h.top;
    rail.innerHTML = app ? h.rail : '';
    rail.hidden = !app;
    rail.classList.remove('open');
    main.className = app
      ? ''
      : pendingReview || (publicKeys.has(k) && ['signin', 'mfa', 'reset'].includes(k))
        ? 'public auth'
        : ['application', 'evidence', 'review'].includes(k)
          ? 'public narrow'
          : 'public';
    main.dataset.view = k;
    const content = view(k, id);
    const mode =
      C.s.mode === 'sandbox'
        ? 'Sandbox · Synthetic records only. No live funds or credits.'
        : C.s.mode === 'disabled'
          ? 'Exchange is not open for live transactions.'
          : '';
    main.innerHTML =
      (message ? `<p class="notice" role="status">${V.esc(message)}</p>` : '') +
      content +
      (mode ? `<p class="mode">${V.esc(mode)}</p>` : '');
    const title = main.querySelector('h1')?.textContent || 'Exchange';
    document.title = `${title} | NowTrades Exchange`;
    if (previousKey && previousKey !== k) {
      window.scrollTo(0, 0);
      main.focus({ preventScroll: true });
    }
    previousKey = k;
    message = '';
    if (['buy', 'sell', 'edit'].includes(k)) {
      const f = main.querySelector('form');
      if (f) {
        updateEstimate(f);
      }
    }
  }
  function uuid() {
    return crypto.randomUUID();
  }
  async function command(type, payload, ctx = context()) {
    if (!safeActivity()) {
      throw new Error('This Exchange workspace is not available.');
    }
    if (!C.s.csrfToken) {
      throw new Error('Reload Exchange to refresh your security token.');
    }
    if (busy || mutations.size) {
      throw new Error('Wait for the previous update to finish.');
    }
    if (!sameSession(ctx)) {
      throw Object.assign(new Error('The sign-in changed.'), { code: 'SESSION_CHANGED' });
    }
    const operation = Symbol();
    const key = JSON.stringify([type, payload]),
      id = pending.get(key) || uuid();
    pending.set(key, id);
    mutations.add(operation);
    try {
      const result = await json('/commands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': C.s.csrfToken,
          'X-Exchange-Actor': ctx.actor,
        },
        body: JSON.stringify({ type, payload, requestId: id }),
      });
      if (!result.workspace) {
        throw new Error('The server did not confirm the change. Refresh the workspace.');
      }
      if (!sameSession(ctx) || result.workspace.actor?.id !== ctx.actor) {
        throw Object.assign(new Error('The sign-in changed. Refresh securely.'), {
          code: 'SESSION_CHANGED',
        });
      }
      setWorkspace(result.workspace);
      pending.delete(key);
      return result.result || {};
    } catch (e) {
      if (e.status >= 400 && e.status < 500 && e.status !== 429) {
        pending.delete(key);
      }
      throw e;
    } finally {
      mutations.delete(operation);
    }
  }
  function updateEstimate(f) {
    const dest = document.getElementById('estimate');
    if (!dest || !f.elements.quantity || !f.elements.price) {
      return;
    }
    try {
      dest.innerHTML = V.estimate(
        half(f.elements.quantity.value),
        f.elements.side?.value === 'buy' && !f.elements.price.value.trim()
          ? null
          : pence(f.elements.price.value),
        f.elements.side?.value
      );
    } catch {
      dest.innerHTML = V.estimate(0, 0, '');
    }
  }
  function ukExpiry(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      throw new Error('Choose a valid expiry date.');
    }
    const [year, month, date] = day.split('-').map(Number),
      start = Date.UTC(year, month - 1, date);
    if (new Date(start).toISOString().slice(0, 10) !== day) {
      throw new Error('Choose a valid expiry date.');
    }
    const wall = Date.UTC(year, month - 1, date + 1),
      formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    let instant = wall;
    for (let iteration = 0; iteration < 3; iteration++) {
      const parts = Object.fromEntries(
        formatter.formatToParts(new Date(instant)).map(({ type, value }) => [type, Number(value)])
      );
      const local = Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second
      );
      instant += wall - local;
    }
    return new Date(instant - 1).toISOString();
  }
  function half(v) {
    if (!/^(?:\d+(?:\.[05]0*)?|\.50*)$/.test(String(v))) {
      throw new Error('Enter credits in whole or half units.');
    }
    const n = Number(v) * 2;
    if (!Number.isSafeInteger(n) || n < 0 || n > 20000000) {
      throw new Error('Credit quantity is outside the supported range.');
    }
    return n;
  }
  function pence(v) {
    if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(String(v))) {
      throw new Error('Enter the price in pounds and pence (up to two decimal places).');
    }
    const [a, b = ''] = String(v).split('.');
    const n = Number(a || 0) * 100 + Number(b.padEnd(2, '0'));
    if (!Number.isSafeInteger(n) || n < 1 || n > 1000000000) {
      throw new Error('Price is outside the supported range.');
    }
    return n;
  }
  function feedback(f, msg) {
    const el = f.querySelector('.feedback');
    if (el) {
      el.textContent = msg;
      el.focus();
    }
    say(msg);
  }
  function complete(key, id, msg, ctx = context()) {
    if (!sameSession(ctx)) {
      return;
    }
    if (!sameView(ctx)) {
      say(msg);
      const notice = document.createElement('p');
      notice.className = 'notice';
      notice.setAttribute('role', 'status');
      notice.textContent = msg;
      main.prepend(notice);
      return;
    }
    closeModal();
    message = msg;
    say(msg);
    go(key, id);
  }
  async function submit(f) {
    if (f.dataset.busy || f.dataset.uploading) {
      return;
    }
    const ctx = context();
    if (busy || mutations.size) {
      feedback(f, 'Wait for the previous update to finish.');
      return;
    }
    const k = f.dataset.form,
      id = f.dataset.id || '',
      d = byId(C.w.deals, id),
      v = Object.fromEntries(new FormData(f));
    if (!f.reportValidity()) {
      return;
    }
    f.dataset.busy = 'yes';
    const locked = [...f.elements].filter(el => !el.disabled);
    locked.forEach(el => {
      el.disabled = true;
    });
    try {
      let dest = 'overview',
        nextId = '',
        summary = 'Saved.',
        type = '',
        payload = {};
      if (k === 'application-1' || k === 'application-2') {
        C.draft = { ...C.draft, ...v };
        go(k === 'application-1' ? 'evidence' : 'review');
        return;
      }
      if (k === 'application-3') {
        const a = C.draft;
        if (
          !applicationDetailsComplete(a) ||
          !a.evidenceRef?.trim() ||
          a.evidenceChecked !== 'on'
        ) {
          throw new Error(
            'Complete every required application field and evidence reference before submitting.'
          );
        }
        type = 'APPLY_ORG';
        for (const key of [
          'legalName',
          'companyNumber',
          'country',
          'eligibility',
          'registryId',
          'contactEmail',
          'representative',
          'jobTitle',
          'evidenceRef',
        ]) {
          payload[key] = a[key];
        }
        payload.privacyConsent = v.privacyConsent === 'on';
        dest = 'pending';
        summary = 'Application submitted for verification.';
      } else if (k === 'create-order' || k === 'edit-order') {
        const edit = k === 'edit-order';
        type = edit ? 'EDIT_ORDER' : 'CREATE_ORDER';
        payload = {
          ...(edit ? { orderId: id } : { side: v.side }),
          schemeYear: v.schemeYear,
          quantityHalfUnits: half(v.quantity),
          minLotHalfUnits: half(v.minimum),
          unitPricePence: v.side === 'buy' && !v.price.trim() ? null : pence(v.price),
        };
        if (payload.minLotHalfUnits > payload.quantityHalfUnits) {
          throw new Error('Minimum lot cannot exceed the credit quantity.');
        }
        const original = edit ? byId(C.w.orders, id)?.expiresAt : null;
        if (v.expiry && (!original || v.expiry !== V.londonDate(original))) {
          payload.expiresAt = ukExpiry(v.expiry);
          if (
            C.w.schemeRule?.closesAt &&
            Date.parse(payload.expiresAt) >= Date.parse(C.w.schemeRule.closesAt)
          ) {
            throw new Error('Choose an expiry on or before the official transfer closing date.');
          }
        }
        dest = 'requests';
        summary = edit
          ? 'Request updated.'
          : v.side === 'buy'
            ? 'Buying request created.'
            : 'Selling offer created.';
      } else if (k === 'withdraw') {
        type = 'WITHDRAW_ORDER';
        payload = { orderId: id };
        dest = 'requests';
        summary = 'Request withdrawn.';
      } else if (['counter', 'accept', 'consent', 'sign', 'quote'].includes(k)) {
        type = {
          counter: 'COUNTER',
          accept: 'ACCEPT_TERMS',
          consent: 'CONSENT_INTRO',
          sign: 'SIGN_CONTRACT',
          quote: 'ACCEPT_QUOTE',
        }[k];
        if (!d) {
          throw new Error('This deal is no longer available.');
        }
        if (!openDialog || openDialog.id !== id || openDialog.version !== d.termsVersion) {
          throw new Error('These terms have changed. Reopen the deal before continuing.');
        }
        payload = { dealId: id, termsVersion: openDialog.version };
        if (k === 'counter') {
          payload.unitPricePence = pence(v.price);
        }
        if (k === 'sign') {
          payload.contractHash = openDialog.hash;
        }
        dest = 'deal';
        nextId = id;
        summary = {
          counter: 'Private counteroffer submitted.',
          accept: 'Your organisation accepted the terms.',
          consent: 'Your introduction consent was recorded.',
          sign: 'Sandbox signature recorded.',
          quote: 'Your quote approval was recorded.',
        }[k];
      } else if (k === 'registry') {
        type = 'SUBMIT_EVIDENCE';
        payload = {
          dealId: id,
          registryReference: v.registryReference,
          evidenceRef: v.evidenceRef,
          quantityHalfUnits: half(v.quantity),
          schemeYear: v.schemeYear,
          sellerRegistryId: v.sellerRegistryId,
          buyerRegistryId: v.buyerRegistryId,
        };
        dest = 'deal';
        nextId = id;
        summary = 'Evidence received for independent review.';
      } else if (k === 'cancel' || k === 'dispute') {
        type = k === 'cancel' ? 'CANCEL' : 'DISPUTE';
        payload = { dealId: id, reason: v.reason };
        dest = 'deal';
        nextId = id;
        summary = k === 'cancel' ? 'Agreement cancelled.' : 'Dispute opened.';
      } else if (k === 'profile') {
        type = 'UPDATE_ORG_PROFILE';
        payload = { contactEmail: v.contactEmail };
        dest = 'profile';
        summary = 'Organisation contact saved.';
      } else if (k === 'preferences') {
        type = 'UPDATE_PREFERENCES';
        payload = Object.fromEntries(
          ['emailUpdates', 'dealUpdates', 'supportUpdates', 'deadlineUpdates'].map(key => [
            key,
            v[key] === 'on',
          ])
        );
        dest = 'preferences';
        summary = 'Notification preferences saved.';
      } else if (k === 'invite') {
        type = 'INVITE_MEMBER';
        payload = { role: v.role, email: v.email };
        dest = 'team';
        summary = 'Sandbox invitation created. No email was sent.';
      } else if (k === 'discard-draft') {
        type = 'DISCARD_APPLICATION_DRAFT';
        payload = {};
        dest = 'application';
        summary = 'Saved application draft discarded.';
      } else if (k === 'withdraw-invite') {
        type = 'WITHDRAW_INVITE';
        payload = { inviteId: id };
        dest = 'team';
        summary = 'Team invitation withdrawn.';
      } else if (k === 'accept-invite') {
        type = 'ACCEPT_INVITE';
        payload = { inviteId: v.inviteId };
        dest = 'team';
        summary = 'Invitation submitted for independent approval.';
      } else if (k === 'ticket' || k === 'balance') {
        type = 'OPEN_CASE';
        payload =
          k === 'balance'
            ? {
                subject: 'Credit balance verification',
                message: `Synthetic evidence: ${v.reference}; scheme year: ${
                  v.schemeYear
                }; credits: ${v.quantity}`,
                dealId: id,
              }
            : { subject: v.subject, message: v.message };
        dest = 'case';
        summary = 'Case opened.';
      } else if (k === 'reply') {
        type = 'REPLY_CASE';
        payload = { caseId: id, message: v.message };
        dest = 'case';
        nextId = id;
        summary = 'Reply added.';
      } else {
        throw new Error('This action is not available.');
      }
      const result = await command(type, payload, ctx);
      if (!sameSession(ctx)) {
        return;
      }
      if (type === 'OPEN_CASE') {
        nextId = result.id;
      }
      if (type === 'APPLY_ORG' || type === 'DISCARD_APPLICATION_DRAFT') {
        C.draft = {};
      }
      if (type === 'INVITE_MEMBER') {
        summary += ` Reference: ${result.id}`;
      }
      complete(dest, nextId, summary, ctx);
    } catch (e) {
      reportFailure(e, f, ctx);
    } finally {
      delete f.dataset.busy;
      locked.forEach(el => {
        el.disabled = false;
      });
    }
  }
  const errors = {
    HOLDING_UNVERIFIED: [
      'Verified balance required',
      'A current holding check is required before this seller can offer credits.',
    ],
    INSUFFICIENT_HOLDING: [
      'Insufficient credits',
      'Reduce the quantity or submit a current balance reference.',
    ],
    REQUEST_UNAVAILABLE: [
      'Reservation conflict',
      'That lot is no longer available. Refresh the affected request or choose a different quantity.',
    ],
    RESERVED: [
      'Reservation conflict',
      'The request is now reserved. Refresh to review what remains available.',
    ],
    RESERVATION_CONFLICT: [
      'Reservation conflict',
      'The available quantity changed. Review the current terms before trying again.',
    ],
    OFFER_EXPIRED: [
      'Offer expired',
      'This quote can no longer be accepted. Request a new private match.',
    ],
    STALE_TERMS: ['Quote changed', 'Review the revised terms and both fees before approving.'],
    STALE_CONTRACT: ['Contract changed', 'Reopen the current contract before signing.'],
    ACCESS_REQUIRED: ['Verification required', 'Review your organisation’s Exchange access.'],
    MFA_REQUIRED: [
      'Two-factor sign-in required',
      'Sign in again with two-factor authentication before continuing.',
    ],
    PROVIDER_OUTAGE: [
      'Provider status unavailable',
      'Do not fund or release. The provider must confirm its status.',
    ],
    REGISTRY_OUTAGE: ['Registry unavailable', 'Do not rely on an unconfirmed M-CHMM record.'],
    EXCHANGE_UNAVAILABLE: [
      'Exchange unavailable',
      'The request could not be confirmed. Its status is unknown. Refresh before retrying.',
    ],
  };
  function reportFailure(e, f, ctx = context()) {
    if (!sameSession(ctx)) {
      return;
    }
    if (
      [
        'MFA_REQUIRED',
        'AUTH_REQUIRED',
        'SANDBOX_ACCESS_REQUIRED',
        'SEPARATION_REQUIRED',
        'EXCHANGE_DISABLED',
        'SESSION_CHANGED',
      ].includes(e.code) ||
      e.status === 401
    ) {
      clearSession(e.code || 'AUTH_REQUIRED');
      if (e.code === 'SESSION_CHANGED') {
        void reload(true);
      }
      return;
    }
    if (!sameView(ctx)) {
      say(e.message || 'The action could not be completed.');
      return;
    }
    const hint = errors[e.code];
    if (hint) {
      showModal(
        hint[0],
        V.notice(hint[1]) +
          V.click('Refresh workspace', 'refresh', '', 'primary') +
          (e.code === 'MFA_REQUIRED'
            ? V.link('Sign in again', '/auth?redirect=%2Fexchange&reauth=exchange')
            : '') +
          V.link('Contact support', '#support')
      );
      say(hint[0]);
      return;
    }
    if (f) {
      feedback(f, e.message || 'Unable to complete this action.');
    } else {
      showModal(
        'Action not completed',
        V.notice(e.message || 'Try again after refreshing.') +
          V.click('Refresh workspace', 'refresh', '', 'primary')
      );
    }
  }
  async function exportPack(id, ctx = context()) {
    const docs = C.w.documents.filter(
      d => (d.resourceId === id || d.dealId === id) && d.kind !== 'evidence'
    );
    if (!docs.length) {
      throw new Error('There are no available documents for this deal.');
    }
    const blocks = [];
    for (const doc of docs) {
      const r = await fetch(`${api}/documents/${V.enc(doc.id)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!r.ok || !r.headers.get('content-type')?.includes('text/plain')) {
        throw new Error('A document was not available. No incomplete pack was downloaded.');
      }
      blocks.push(await r.text());
      if (!sameView(ctx)) {
        return;
      }
    }
    const url = URL.createObjectURL(
        new Blob(
          blocks.map(t => `${t}\n\n`),
          { type: 'text/plain;charset=utf-8' }
        )
      ),
      a = document.createElement('a');
    a.href = url;
    a.download = `NowTrades-Exchange-${String(id).replace(/[^A-Za-z0-9_-]/g, '')}-pack.txt`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say('Transaction pack downloaded.');
  }
  async function uploadSample(input) {
    const f = input.closest('form'),
      file = input.files?.[0],
      out = f?.querySelector('.upload-result');
    if (!f || !file || !safeActivity()) {
      return;
    }
    const submitButton = f.querySelector('[type=submit]');
    const evidenceField = f.elements.evidenceRef || f.elements.reference;
    const priorReference = evidenceField?.value;
    const ctx = context();
    if (busy || mutations.size) {
      out.textContent = 'Wait for the previous update to finish.';
      input.value = '';
      return;
    }
    const operation = Symbol();
    mutations.add(operation);
    let key = null;
    try {
      if (file.size > 65536 || file.size < 1) {
        throw new Error('Select the provided synthetic PDF or PNG sample (up to 64 KiB).');
      }
      const mime = file.name.toLowerCase().endsWith('.pdf')
        ? 'application/pdf'
        : file.name.toLowerCase().endsWith('.png')
          ? 'image/png'
          : '';
      if (!mime) {
        throw new Error('Select the supplied sample PDF or PNG.');
      }
      f.dataset.uploading = 'true';
      if (submitButton) {
        submitButton.disabled = true;
      }
      input.disabled = true;
      out.textContent = 'Checking and attaching sample…';
      const extension = mime === 'application/pdf' ? 'pdf' : 'png';
      const sample = await fetch(`${api}/document-samples/evidence.${extension}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!sample.ok) {
        throw new Error('The trusted sample is unavailable. No document was sent.');
      }
      const safe = new Uint8Array(await sample.arrayBuffer());
      if (safe.length !== file.size || !safe.length || safe.length > 65536) {
        throw new Error('This is not the supplied sandbox sample. Nothing was uploaded.');
      }
      const selected = new Uint8Array(await file.arrayBuffer());
      if (!safe.every((v, i) => v === selected[i])) {
        throw new Error('This is not the supplied sandbox sample. Nothing was uploaded.');
      }
      let binary = '';
      for (let i = 0; i < safe.length; i += 8192) {
        binary += String.fromCharCode(...safe.subarray(i, i + 8192));
      }
      const purpose = input.dataset.upload;
      const payload = {
        fileName: `evidence.${extension}`,
        mimeType: mime,
        base64: btoa(binary),
        purpose,
        ...(purpose === 'transfer' && f.dataset.id ? { dealId: f.dataset.id } : {}),
      };
      key = JSON.stringify(['upload', payload]);
      const requestId = pending.get(key) || uuid();
      pending.set(key, requestId);
      if (!sameSession(ctx) || !sameView(ctx)) {
        return;
      }
      const r = await json('/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': C.s.csrfToken,
          'X-Exchange-Actor': ctx.actor,
        },
        body: JSON.stringify({ ...payload, requestId }),
      });
      if (!r.result?.id) {
        throw new Error('The server did not return a document reference.');
      }
      if (!sameSession(ctx) || r.workspace?.actor?.id !== ctx.actor) {
        throw Object.assign(new Error('The sign-in changed.'), { code: 'SESSION_CHANGED' });
      }
      setWorkspace(r.workspace);
      pending.delete(key);
      if (!sameView(ctx)) {
        return;
      }
      const ref = f.elements.evidenceRef || f.elements.reference;
      if (ref && ref.value === priorReference) {
        ref.value = r.result.id;
        out.textContent = 'Attached. The reference is filled in below.';
      } else {
        out.textContent = `Attached. Reference: ${r.result.id} (your typed reference was preserved).`;
      }
    } catch (e) {
      if (key && e.status >= 400 && e.status < 500 && e.status !== 429) {
        pending.delete(key);
      }
      if (!sameSession(ctx)) {
        return;
      }
      if (
        [
          'MFA_REQUIRED',
          'AUTH_REQUIRED',
          'SANDBOX_ACCESS_REQUIRED',
          'SEPARATION_REQUIRED',
          'EXCHANGE_DISABLED',
          'SESSION_CHANGED',
        ].includes(e.code) ||
        e.status === 401
      ) {
        reportFailure(e, f, ctx);
        return;
      }
      out.textContent = e.message || 'Could not attach sample.';
      input.value = '';
    } finally {
      mutations.delete(operation);
      delete f.dataset.uploading;
      input.disabled = false;
      if (submitButton) {
        submitButton.disabled = false;
      }
    }
  }
  document.addEventListener('change', e => {
    const filters = e.target.closest('#order-filters');
    if (filters) {
      C.orderFilters = {
        year: filters.querySelector('[name=year]').value,
        status: filters.querySelector('[name=status]').value,
      };
      paint();
      const keep = main.querySelector(`#order-filters select[name=${e.target.name}]`);
      keep?.focus();
      return;
    }
    if (e.target.matches('input[data-upload]')) {
      void uploadSample(e.target);
    }
  });
  document.addEventListener(
    'invalid',
    e => {
      const input = e.target;
      if (!input.matches('input,select,textarea') || !input.form?.dataset.form) {
        return;
      }
      input.setAttribute('aria-invalid', 'true');
      let desc = input.parentElement.querySelector('.field-error');
      if (!desc) {
        desc = document.createElement('small');
        desc.className = 'field-error';
        desc.id = `issue-${input.name}`;
        input.parentElement.append(desc);
      }
      desc.textContent = input.validationMessage;
      input.setAttribute('aria-describedby', desc.id);
    },
    true
  );
  document.addEventListener('submit', e => {
    if (e.target.matches('form[data-form]')) {
      e.preventDefault();
      void submit(e.target);
    }
  });
  document.addEventListener('input', e => {
    if (e.target.hasAttribute('aria-invalid') && e.target.validity?.valid) {
      e.target.removeAttribute('aria-invalid');
      e.target.removeAttribute('aria-describedby');
      e.target.parentElement.querySelector('.field-error')?.remove();
    }
    const calculator = e.target.closest('#calculator');
    if (calculator) {
      const read = k => calculator.querySelector(`[name="${k}"]`).value;
      try {
        const fee = read('escrow');
        calculator.querySelector('#calc-result').innerHTML = V.calculation(
          half(read('quantity')),
          pence(read('price')),
          /^0(?:[.]0{1,2})?$/.test(fee) ? 0 : pence(fee)
        );
      } catch {
        calculator.querySelector('#calc-result').textContent =
          'Enter valid amounts in half credits and whole pence.';
      }
      return;
    }
    const f = e.target.closest('form[data-form]');
    if (f && ['edit-order', 'create-order'].includes(f.dataset.form)) {
      updateEstimate(f);
    }
  });
  document.addEventListener('click', async e => {
    const node = e.target.closest('[data-act]');
    if (!node) {
      return;
    }
    const k = node.dataset.act,
      id = node.dataset.id || '';
    if (k === 'close') {
      closeModal();
      return;
    }
    if (k === 'menu') {
      const on = rail.classList.toggle('open');
      node.setAttribute('aria-expanded', String(on));
      return;
    }
    if (k === 'save-draft') {
      const f = node.closest('form[data-form]');
      if (!f || f.dataset.busy || f.dataset.uploading) {
        return;
      }
      if (busy || mutations.size) {
        feedback(f, 'Wait for the previous update to finish.');
        return;
      }
      node.disabled = true;
      f.dataset.busy = 'yes';
      const ctx = context();
      const current = Object.fromEntries(new FormData(f));
      C.draft = { ...C.draft, ...current };
      try {
        await command('SAVE_APPLICATION_DRAFT', copyDraft(C.draft), ctx);
        if (!sameView(ctx)) {
          return;
        }
        say('Application draft saved.');
        let note = f.querySelector('.draft-status');
        if (!note) {
          note = document.createElement('p');
          note.className = 'hint draft-status';
          note.setAttribute('role', 'status');
          f.querySelector('.form-foot').before(note);
        }
        note.textContent = 'Draft saved to your account.';
        if (!f.querySelector('[data-act=discard-draft]') && C.w.applicationDraft) {
          const discard = document.createElement('button');
          discard.type = 'button';
          discard.className = 'btn danger';
          discard.dataset.act = 'discard-draft';
          discard.textContent = 'Discard draft';
          node.after(discard);
        }
      } catch (e) {
        reportFailure(e, f, ctx);
      } finally {
        delete f.dataset.busy;
        node.disabled = false;
      }
      return;
    }
    if (k === 'refresh') {
      if (busy || mutations.size) {
        say('Wait for the previous update to finish.');
        return;
      }
      closeModal();
      await reload();
      return;
    }
    if (k === 'save' || k === 'unsave' || k === 'export-pack') {
      if (node.disabled) {
        return;
      }
      node.disabled = true;
      const ctx = context();
      try {
        if (k === 'save' || k === 'unsave') {
          const saved = !C.w.savedOfferIds.includes(id);
          await command('SAVE_OFFER', { dealId: id, saved }, ctx);
          complete(
            k === 'unsave' ? 'saved' : 'deal',
            k === 'unsave' ? '' : id,
            saved ? 'Offer saved.' : 'Offer removed from saved.',
            ctx
          );
        } else {
          await exportPack(id, ctx);
        }
      } catch (e) {
        reportFailure(e, undefined, ctx);
      } finally {
        node.disabled = false;
      }
      return;
    }
    modal(k, id);
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) {
      return;
    }
    openDialog = null;
    if (focused?.isConnected) {
      focused.focus();
    }
    focused = null;
  });
  dialog.addEventListener('click', e => {
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        closeModal();
      }
    }
  });
  window.addEventListener('hashchange', () => {
    navigationEpoch++;
    closeModal();
    paint();
  });
  // Waiting deals update without interpreting silence as funding or completion.
  // Never repaint an in-progress form, modal, or the keyboard focus during a quiet check.
  let checking = false,
    epoch = 0;
  async function refreshWaiting() {
    if (
      checking ||
      busy ||
      mutations.size ||
      document.hidden ||
      dialog.open ||
      !safeActivity() ||
      main.querySelector('form') ||
      document.activeElement?.closest('main a, main button') ||
      ![
        'deal',
        'deals',
        'matches',
        'overview',
        'requests',
        'verification',
        'pending',
        'documents',
      ].includes(route()[0])
    ) {
      return;
    }
    const current = route().join('/'),
      old = C.w,
      actorId = C.s.actor.id,
      generation = sessionEpoch,
      navigation = navigationEpoch,
      seq = ++epoch;
    checking = true;
    try {
      const next = await json('/workspace');
      if (
        seq !== epoch ||
        generation !== sessionEpoch ||
        navigation !== navigationEpoch ||
        busy ||
        mutations.size ||
        main.querySelector('form') ||
        document.activeElement?.closest('main a, main button') ||
        C.w !== old ||
        !safeActivity() ||
        dialog.open ||
        current !== route().join('/')
      ) {
        return;
      }
      if (next.actor?.id !== actorId) {
        await reload();
        return;
      }
      const before = JSON.stringify(old);
      setWorkspace(next);
      if (before !== JSON.stringify(C.w)) {
        paint();
      }
    } catch (e) {
      if (generation === sessionEpoch && (e.status === 401 || e.status === 403)) {
        closeModal();
        await reload();
      }
    } finally {
      checking = false;
    }
  }
  let checkingSession = false;
  async function verifySessionAndRefresh() {
    if (checkingSession || busy || mutations.size || document.hidden || !safeActivity()) {
      return;
    }
    checkingSession = true;
    const generation = sessionEpoch,
      previousActor = C.s.actor;
    try {
      const current = await json('/session');
      if (generation !== sessionEpoch || busy || mutations.size) {
        return;
      }
      if (
        !current.authenticated ||
        current.mode !== 'sandbox' ||
        JSON.stringify(current.actor) !== JSON.stringify(previousActor)
      ) {
        clearSession(current.mode === 'disabled' ? 'EXCHANGE_DISABLED' : 'SESSION_CHANGED');
        await reload(true);
        return;
      }
      C.s.csrfToken = current.csrfToken;
      await refreshWaiting();
    } catch (error) {
      if (generation === sessionEpoch && !busy && !mutations.size) {
        if (error.status === 401 || error.status === 403) {
          clearSession(error.code || 'AUTH_REQUIRED');
        } else {
          say('Session could not be rechecked. Refresh before continuing.');
        }
      }
    } finally {
      checkingSession = false;
    }
  }
  window.setInterval(() => void verifySessionAndRefresh(), 45000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void verifySessionAndRefresh();
    }
  });
  window.addEventListener('pageshow', e => {
    if (e.persisted) {
      void reload(true);
    }
  });
  window.addEventListener('pagehide', () => {
    sessionEpoch++;
    navigationEpoch++;
    mutations.clear();
    busy = false;
    C.draft = {};
    pending.clear();
    C.w = blank();
    C.s = { mode: 'unknown', authenticated: false };
    closeModal();
    dialog.replaceChildren();
    main.innerHTML = '<p role="status">Opening Exchange…</p>';
    rail.innerHTML = '';
    bar.innerHTML = '';
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && rail.classList.contains('open')) {
      rail.classList.remove('open');
      const trigger = bar.querySelector('[data-act=menu]');
      trigger?.setAttribute('aria-expanded', 'false');
      trigger?.focus();
    }
  });
  void reload();
})();
