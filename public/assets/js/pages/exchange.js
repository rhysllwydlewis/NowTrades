/* Private workspace: HTTP session and scoped server projections are the only authority. */
'use strict';
(() => {
  const views = window.ExchangeViews,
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
  const workspaceContext = {
    s: { mode: 'unknown', authenticated: false },
    w: blank(),
    draft: {},
    documentFilters: { kind: '', search: '' },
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
    actor: workspaceContext.s.actor?.id,
    dialog: openDialog,
  });
  const sameSession = ctx =>
    ctx.session === sessionEpoch && ctx.actor === workspaceContext.s.actor?.id;
  const sameView = ctx =>
    sameSession(ctx) &&
    ctx.navigation === navigationEpoch &&
    ctx.hash === location.hash &&
    ctx.dialog === openDialog;
  function clearViewFilters() {
    workspaceContext.documentFilters = { kind: '', search: '' };
    workspaceContext.orderFilters = {};
  }
  function clearSession(code) {
    sessionEpoch++;
    mutations.clear();
    pending.clear();
    workspaceContext.draft = {};
    clearViewFilters();
    workspaceContext.w = blank();
    workspaceContext.s = {
      mode:
        code === 'MFA_REQUIRED' ? 'sandbox' : code === 'EXCHANGE_DISABLED' ? 'disabled' : 'unknown',
      authenticated: false,
    };
    loadProblem = code === 'EXCHANGE_DISABLED' ? '' : code;
    closeModal();
    dialog.replaceChildren();
    paint();
  }
  const say = messageText => {
    live.textContent = messageText;
  };
  const byId = (set, id) => set.find(record => String(record.id) === String(id));
  function route() {
    const raw = location.hash.slice(1);
    const [key, encodedId = ''] = raw.split('/');
    let id = '';
    try {
      id = decodeURIComponent(encodedId);
    } catch {
      return ['missing', ''];
    }
    return [key || (workspaceContext.s.authenticated ? 'overview' : 'landing'), id];
  }
  function go(key, id) {
    const next = views.href(key, id);
    if (location.hash !== next) {
      location.hash = next;
    } else {
      paint();
    }
  }
  function normalized(data) {
    const normalizedWorkspace = { ...blank(), ...data };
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
      if (!Array.isArray(normalizedWorkspace[key])) {
        normalizedWorkspace[key] = [];
      }
    }
    normalizedWorkspace.preferences ||= {};
    normalizedWorkspace.organisation ||=
      normalizedWorkspace.organisations.find(
        candidateOrganisation => candidateOrganisation.id === workspaceContext.s.actor?.orgId
      ) || null;
    return normalizedWorkspace;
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
  const applicationDetailsComplete = applicationDraft2 =>
    draftKeys
      .filter(key => key !== 'evidenceRef')
      .every(
        key => typeof applicationDraft2?.[key] === 'string' && applicationDraft2[key].trim()
      ) &&
    ['participant', 'certificateHolder'].includes(applicationDraft2.eligibility) &&
    applicationDraft2.authority === 'on';
  const copyDraft = applicationDraft2 =>
    Object.fromEntries(
      draftKeys
        .filter(routeKey => typeof applicationDraft2?.[routeKey] === 'string')
        .map(routeKey => [routeKey, applicationDraft2[routeKey].trim()])
    );
  const canOrder = () =>
    !workspaceContext.s.actor?.readOnly &&
    ['owner', 'originator'].includes(workspaceContext.s.actor?.membershipRole);
  function setWorkspace(data) {
    if (data.actor) {
      workspaceContext.s.actor = data.actor;
    }
    workspaceContext.w = normalized(data);
    if (
      workspaceContext.documentFilters.kind &&
      !workspaceContext.w.documents.some(
        item => item.kind === workspaceContext.documentFilters.kind
      )
    ) {
      workspaceContext.documentFilters.kind = '';
    }
    if (workspaceContext.w.organisation) {
      workspaceContext.draft = {};
    } else if (workspaceContext.w.applicationDraft) {
      workspaceContext.draft = {
        ...copyDraft(
          workspaceContext.w.applicationDraft.fields || workspaceContext.w.applicationDraft
        ),
        ...workspaceContext.draft,
      };
    }
    if (!canOrder()) {
      for (const deal of workspaceContext.w.deals) {
        if (Array.isArray(deal.actions)) {
          deal.actions = deal.actions.filter(
            actionName => !['COUNTER', 'ACCEPT_TERMS', 'CONSENT_INTRO'].includes(actionName)
          );
        }
      }
    }
    const schemeRule2 = data.schemeRule;
    if (schemeRule2?.schemeYear) {
      workspaceContext.year = schemeRule2.schemeYear;
    }
    if (schemeRule2?.closesAt && Number.isFinite(Date.parse(schemeRule2.closesAt))) {
      workspaceContext.deadline = new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: schemeRule2.timeZone || 'Europe/London',
      })
        .format(new Date(Date.parse(schemeRule2.closesAt) - 1))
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
    let body = {};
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
    const former = workspaceContext.s.actor?.id;
    workspaceContext.draft = {};
    loadProblem = '';
    try {
      const freshSession = await json('/session');
      if (generation !== sessionEpoch) {
        return;
      }
      workspaceContext.s = freshSession;
      if (former && former !== freshSession.actor?.id) {
        workspaceContext.draft = {};
        clearViewFilters();
        pending.clear();
      }
      workspaceContext.w = blank();
      if (
        freshSession.mode === 'sandbox' &&
        freshSession.authenticated &&
        freshSession.actor?.role === 'member'
      ) {
        const data = await json('/workspace');
        if (generation !== sessionEpoch) {
          return;
        }
        if (data.actor?.id !== freshSession.actor.id) {
          throw Object.assign(new Error('The sign-in changed. Refresh securely.'), {
            code: 'SESSION_CHANGED',
          });
        }
        setWorkspace(data);
      }
    } catch (failure) {
      if (generation !== sessionEpoch) {
        return;
      }
      loadProblem = failure.code || 'OFFLINE';
      workspaceContext.s = {
        mode: failure.code === 'MFA_REQUIRED' ? 'sandbox' : 'unknown',
        authenticated: false,
      };
      workspaceContext.w = blank();
      workspaceContext.draft = {};
      clearViewFilters();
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
    const shown = byId(workspaceContext.w.deals, id);
    openDialog = { key, id, version: shown?.termsVersion, hash: shown?.contract?.documentHash };
    dialog.classList.toggle('popover', key === 'notifications');
    dialog.innerHTML = `<div class="panel-title"><h2 id="dialog-title">${views.esc(
      title
    )}</h2><button class="icon-btn" type="button" aria-label="Close dialog" data-act="close">${views.icon(
      'close'
    )}</button></div><div class="spaced">${body}</div>`;
    const titleElement = dialog.querySelector('#dialog-title');
    if (key !== 'notifications') {
      titleElement.insertAdjacentHTML(
        'afterbegin',
        `<span class="dialog-status-icon" aria-hidden="true">${views.icon('help')}</span>`
      );
    }
    const footer = dialog.querySelector('form .form-foot');
    if (footer && !footer.querySelector('[data-act="close"], a, button[type="button"]')) {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn';
      cancel.dataset.act = 'close';
      cancel.textContent = 'Cancel';
      footer.prepend(cancel);
    }
    if (!dialog.open) {
      dialog.showModal();
    }
    const first = dialog.querySelector('input:not([type=hidden]),textarea,button');
    if (first) {
      first.focus();
    }
  }
  function modal(routeKey, id) {
    const content = views.dialogContent(workspaceContext, routeKey, id);
    if (content) {
      showModal(content.title, content.body, routeKey, id);
    } else {
      message = 'This action is not available in the current state.';
      paint();
    }
  }
  const safeActivity = () =>
    workspaceContext.s.authenticated &&
    workspaceContext.s.mode === 'sandbox' &&
    workspaceContext.s.actor?.role === 'member';
  const confirmed = () => views.verificationCurrent(workspaceContext.w.organisation);
  function gate(routeKey) {
    if (publicKeys.has(routeKey)) {
      return null;
    }
    if (workspaceContext.s.actor?.role === 'admin') {
      return (
        views.head('Staff workspace') +
        views.panel(
          'Operations',
          views.empty(
            'Open the staff console',
            'Staff accounts are separate from participant accounts.',
            views.link('Open operations', '/exchange-admin', 'primary'),
            'shield'
          )
        )
      );
    }
    if (loadProblem === 'MFA_REQUIRED') {
      return views.auth('mfa');
    }
    if (loadProblem === 'AUTH_REQUIRED') {
      return views.auth(routeKey === 'application' ? 'applicant-signin' : 'signin');
    }
    if (loadProblem === 'SANDBOX_ACCESS_REQUIRED') {
      return (
        views.head('Access is restricted') +
        views.panel(
          'Exchange sandbox',
          views.empty(
            'This account is not invited',
            'Sign in with an approved sandbox account or contact the verification team.',
            views.link('NowTrades support', '/support'),
            'lock'
          )
        )
      );
    }
    if (loadProblem) {
      return views.access(workspaceContext, 'unavailable');
    }
    if (workspaceContext.s.mode === 'disabled') {
      return (
        views.head('Exchange is not open') +
        views.panel(
          'Private workspace',
          views.empty(
            'Live trading is disabled',
            'Applications, offers, payments and transfers are not being accepted.',
            views.link('How the exchange works', '#fees'),
            'lock'
          )
        )
      );
    }
    if (!safeActivity()) {
      return views.auth(routeKey === 'application' ? 'applicant-signin' : 'signin');
    }
    if (!confirmed() && !unverifiedKeys.has(routeKey)) {
      return views.access(
        workspaceContext,
        workspaceContext.w.organisation
          ? workspaceContext.w.organisation.status === 'PENDING'
            ? 'pending'
            : 'restricted'
          : 'required'
      );
    }
    if (
      ['buy', 'sell', 'edit'].includes(routeKey) &&
      (!canOrder() ||
        (routeKey === 'buy' && workspaceContext.w.organisation?.eligibility !== 'participant'))
    ) {
      return (
        views.head('Request not available') +
        views.panel(
          'Request permissions',
          views.empty(
            'Order authority required',
            'Only eligible authorised order originators may change requests.',
            views.link('Back to requests', '#requests'),
            'lock'
          )
        )
      );
    }
    return null;
  }
  function unavailableIntegration(routeKey, dealRecord) {
    if (
      !dealRecord ||
      dealRecord.restricted ||
      !['deal', 'evidence-upload', 'balance'].includes(routeKey)
    ) {
      return null;
    }
    const adapter = workspaceContext.w.integrationStatus || {};
    if (
      adapter.provider === 'unavailable' &&
      [
        'ESCROW_READY',
        'ESCROW_PROPOSED',
        'FUNDING_PENDING',
        'OFFICIAL_TRANSFER_CONFIRMED',
        'RELEASE_PENDING',
        'SELLER_PAID',
        'REFUND_PENDING',
      ].includes(dealRecord.status)
    ) {
      return 'provider';
    }
    if (
      adapter.registry === 'unavailable' &&
      ['FUNDED_PROTECTED', 'CREDITS_REVERIFIED', 'TRANSFER_PENDING'].includes(dealRecord.status)
    ) {
      return 'registry';
    }
    return null;
  }
  function integrationHold(unavailable, dealRecord) {
    const provider = unavailable === 'provider';
    const { progress, frozen } = views.dealJourney(dealRecord);
    const hasProtectedRecord = dealRecord.escrow?.status === 'PROTECTED';
    const detail = provider
      ? 'Do not transfer credits or make additional payments until status is confirmed.'
      : hasProtectedRecord
        ? 'The last recorded escrow status is protected. No release is authorised without valid official evidence.'
        : 'Do not transfer credits or request release without valid official evidence.';
    return `${views.head(
      provider ? 'Provider temporarily unavailable' : 'Registry verification unavailable',
      provider
        ? 'Verified status cannot be retrieved. Transaction paused safely.'
        : 'Settlement paused until official transfer can be verified.',
      '',
      `My deals / ${dealRecord.publicReference || dealRecord.id}`
    )}<div class="outage-journey">${views.journey(progress, frozen)}</div>${views.panel(
      provider ? 'Payment status unavailable' : 'Official registry unavailable',
      views.empty(
        provider
          ? 'We cannot verify the latest payment status'
          : 'Transfer confirmation is unavailable',
        detail,
        `<p class="hint">Last recorded: ${views.esc(views.status(dealRecord.status))}</p>${
          provider
            ? views.click('Check status again', 'refresh', '', 'primary')
            : views.link('Review later', '#deals', 'primary')
        }`,
        provider ? 'clock' : 'lock'
      ),
      '',
      'outage-panel'
    )}`;
  }
  function applicationView(routeKey) {
    if (workspaceContext.w.organisation) {
      return views.verification(workspaceContext);
    }
    return views.application(
      workspaceContext,
      routeKey === 'application' || !applicationDetailsComplete(workspaceContext.draft)
        ? 1
        : routeKey === 'evidence' ||
            !workspaceContext.draft.evidenceRef ||
            workspaceContext.draft.evidenceChecked !== 'on'
          ? 2
          : 3
    );
  }
  function editOrderView(orderRecord) {
    return orderRecord &&
      views.orderStatus(orderRecord) === 'OPEN' &&
      !orderRecord.reservedHalfUnits &&
      orderRecord.remainingHalfUnits === orderRecord.quantityHalfUnits
      ? views.orderForm(workspaceContext, orderRecord.side, orderRecord)
      : views.missing('Request');
  }
  function participantDealView(routeKey, dealRecord) {
    if (dealRecord?.restricted) {
      return (
        views.head(
          'Deal under review',
          dealRecord.publicReference || dealRecord.id,
          '',
          'My deals'
        ) +
        views.panel(
          'Restricted deal record',
          views.badge(dealRecord.status) +
            views.empty(
              'Trading actions are restricted',
              'No private terms or counterparty details are available during this review.',
              views.link('Contact support', '#support'),
              'lock'
            )
        )
      );
    }
    return views.dealView(workspaceContext, dealRecord, routeKey);
  }
  function dealsView() {
    return (
      views.head('My deals', 'Your organisation’s private transactions.', '', 'My deals') +
      views.dealList(workspaceContext, workspaceContext.w.deals, 'All deals')
    );
  }
  function view(routeKey, id) {
    const denial = gate(routeKey);
    if (denial) {
      return denial;
    }
    const dealRecord = byId(workspaceContext.w.deals, id);
    const orderRecord = byId(workspaceContext.w.orders, id);
    const unavailable = unavailableIntegration(routeKey, dealRecord);
    if (unavailable) {
      return integrationHold(unavailable, dealRecord);
    }
    const renderers = {
      landing: () => views.landing(),
      fees: () => views.fees(),
      signin: () => views.auth(routeKey),
      mfa: () => views.auth(routeKey),
      reset: () => views.auth(routeKey),
      application: () => applicationView(routeKey),
      evidence: () => applicationView(routeKey),
      review: () => applicationView(routeKey),
      pending: () => views.verification(workspaceContext),
      verification: () => views.verification(workspaceContext),
      overview: () => views.overview(workspaceContext),
      matches: () => views.matches(workspaceContext, routeKey, id),
      saved: () => views.matches(workspaceContext, routeKey, id),
      buy: () => views.orderForm(workspaceContext, routeKey),
      sell: () => views.orderForm(workspaceContext, routeKey),
      edit: () => editOrderView(orderRecord),
      requests: () => views.orders(workspaceContext, id || 'all'),
      order: () => views.order(workspaceContext, orderRecord),
      deals: dealsView,
      balance: () => participantDealView(routeKey, dealRecord),
      contract: () => participantDealView(routeKey, dealRecord),
      'evidence-upload': () => participantDealView(routeKey, dealRecord),
      deal: () => participantDealView(routeKey, dealRecord),
      documents: () => views.documents(workspaceContext),
      profile: () => views.settings(workspaceContext, routeKey),
      team: () => views.settings(workspaceContext, routeKey),
      security: () => views.settings(workspaceContext, routeKey),
      preferences: () => views.settings(workspaceContext, routeKey),
      support: () => views.cases(workspaceContext),
      case: () => views.caseView(workspaceContext, byId(workspaceContext.w.cases, id)),
    };
    return Object.hasOwn(renderers, routeKey) ? renderers[routeKey]() : views.missing('Page');
  }
  function layoutForRoute(routeKey) {
    const pendingReview =
      ['verification', 'pending', 'application', 'evidence', 'review'].includes(routeKey) &&
      workspaceContext.w.organisation?.status === 'PENDING';
    const app =
      !pendingReview &&
      !publicKeys.has(routeKey) &&
      safeActivity() &&
      (!['application', 'evidence', 'review'].includes(routeKey) ||
        Boolean(workspaceContext.w.organisation));
    const className = app
      ? ''
      : pendingReview || (publicKeys.has(routeKey) && ['signin', 'mfa', 'reset'].includes(routeKey))
        ? 'public auth'
        : ['application', 'evidence', 'review'].includes(routeKey)
          ? 'public narrow'
          : 'public';
    return { app, className };
  }
  function paint() {
    if (!loaded) {
      return;
    }
    const [routeKey, id] = route();
    const { app, className } = layoutForRoute(routeKey);
    const shellHtml = views.shell(workspaceContext, routeKey, app);
    bar.innerHTML = shellHtml.top;
    rail.innerHTML = app ? shellHtml.rail : '';
    rail.hidden = !app;
    rail.classList.remove('open');
    main.className = className;
    main.dataset.view = routeKey;
    const content = view(routeKey, id);
    const mode =
      workspaceContext.s.mode === 'sandbox'
        ? 'Sandbox · Synthetic records only. No live funds or credits.'
        : workspaceContext.s.mode === 'disabled'
          ? 'Exchange is not open for live transactions.'
          : '';
    main.innerHTML =
      (message ? `<p class="notice" role="status">${views.esc(message)}</p>` : '') +
      content +
      (mode ? `<p class="mode">${views.esc(mode)}</p>` : '');
    const title = main.querySelector('h1')?.textContent || 'Exchange';
    document.title = `${title} | NowTrades Exchange`;
    if (previousKey && previousKey !== routeKey) {
      window.scrollTo(0, 0);
      main.focus({ preventScroll: true });
    }
    previousKey = routeKey;
    message = '';
    if (['buy', 'sell', 'edit'].includes(routeKey)) {
      const formElement = main.querySelector('form');
      if (formElement) {
        updateEstimate(formElement);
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
    if (!workspaceContext.s.csrfToken) {
      throw new Error('Reload Exchange to refresh your security token.');
    }
    if (busy || mutations.size) {
      throw new Error('Wait for the previous update to finish.');
    }
    if (!sameSession(ctx)) {
      throw Object.assign(new Error('The sign-in changed.'), { code: 'SESSION_CHANGED' });
    }
    const operation = Symbol('exchange-command');
    const key = JSON.stringify([type, payload]),
      id = pending.get(key) || uuid();
    pending.set(key, id);
    mutations.add(operation);
    try {
      const result = await json('/commands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': workspaceContext.s.csrfToken,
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
    } catch (failure) {
      if (failure.status >= 400 && failure.status < 500 && failure.status !== 429) {
        pending.delete(key);
      }
      throw failure;
    } finally {
      mutations.delete(operation);
    }
  }
  function updateEstimate(formElement) {
    const dest = document.getElementById('estimate');
    if (!dest || !formElement.elements.quantity || !formElement.elements.price) {
      return;
    }
    try {
      dest.innerHTML = views.estimate(
        half(formElement.elements.quantity.value),
        formElement.elements.side?.value === 'buy' && !formElement.elements.price.value.trim()
          ? null
          : pence(formElement.elements.price.value),
        formElement.elements.side?.value
      );
    } catch {
      dest.innerHTML = views.estimate(0, 0, '');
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
  function half(quantityText) {
    if (!/^(?:\d+(?:\.[05]0*)?|\.50*)$/.test(String(quantityText))) {
      throw new Error('Enter credits in whole or half units.');
    }
    const halfUnits = Number(quantityText) * 2;
    if (!Number.isSafeInteger(halfUnits) || halfUnits < 0 || halfUnits > 20000000) {
      throw new Error('Credit quantity is outside the supported range.');
    }
    return halfUnits;
  }
  function pence(priceText) {
    if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(String(priceText))) {
      throw new Error('Enter the price in pounds and pence (up to two decimal places).');
    }
    const [poundPart, fractionalPart = ''] = String(priceText).split('.');
    const amountPence = Number(poundPart || 0) * 100 + Number(fractionalPart.padEnd(2, '0'));
    if (!Number.isSafeInteger(amountPence) || amountPence < 1 || amountPence > 1000000000) {
      throw new Error('Price is outside the supported range.');
    }
    return amountPence;
  }
  function feedback(formElement, msg) {
    const el = formElement.querySelector('.feedback');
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
  function submission(type, payload, dest, summary, nextId = '') {
    return { type, payload, dest, summary, nextId };
  }
  function applicationSubmission(formValues) {
    const draftValues = workspaceContext.draft;
    if (
      !applicationDetailsComplete(draftValues) ||
      !draftValues.evidenceRef?.trim() ||
      draftValues.evidenceChecked !== 'on'
    ) {
      throw new Error(
        'Complete every required application field and evidence reference before submitting.'
      );
    }
    const payload = Object.fromEntries(draftKeys.map(key => [key, draftValues[key]]));
    payload.privacyConsent = formValues.privacyConsent === 'on';
    return submission('APPLY_ORG', payload, 'pending', 'Application submitted for verification.');
  }
  function orderSubmission(formKind, id, formValues) {
    const edit = formKind === 'edit-order';
    const payload = {
      ...(edit ? { orderId: id } : { side: formValues.side }),
      schemeYear: formValues.schemeYear,
      quantityHalfUnits: half(formValues.quantity),
      minLotHalfUnits: half(formValues.minimum),
      unitPricePence:
        formValues.side === 'buy' && !formValues.price.trim() ? null : pence(formValues.price),
    };
    if (payload.minLotHalfUnits > payload.quantityHalfUnits) {
      throw new Error('Minimum lot cannot exceed the credit quantity.');
    }
    const original = edit ? byId(workspaceContext.w.orders, id)?.expiresAt : null;
    if (formValues.expiry && (!original || formValues.expiry !== views.londonDate(original))) {
      payload.expiresAt = ukExpiry(formValues.expiry);
      if (
        workspaceContext.w.schemeRule?.closesAt &&
        Date.parse(payload.expiresAt) >= Date.parse(workspaceContext.w.schemeRule.closesAt)
      ) {
        throw new Error('Choose an expiry on or before the official transfer closing date.');
      }
    }
    return submission(
      edit ? 'EDIT_ORDER' : 'CREATE_ORDER',
      payload,
      'requests',
      edit
        ? 'Request updated.'
        : formValues.side === 'buy'
          ? 'Buying request created.'
          : 'Selling offer created.'
    );
  }
  function termsSubmission(formKind, id, dealRecord, formValues) {
    if (!dealRecord) {
      throw new Error('This deal is no longer available.');
    }
    if (!openDialog || openDialog.id !== id || openDialog.version !== dealRecord.termsVersion) {
      throw new Error('These terms have changed. Reopen the deal before continuing.');
    }
    const options = {
      counter: ['COUNTER', 'Private counteroffer submitted.'],
      accept: ['ACCEPT_TERMS', 'Your organisation accepted the terms.'],
      consent: ['CONSENT_INTRO', 'Your introduction consent was recorded.'],
      sign: ['SIGN_CONTRACT', 'Sandbox signature recorded.'],
      quote: ['ACCEPT_QUOTE', 'Your quote approval was recorded.'],
    };
    const payload = { dealId: id, termsVersion: openDialog.version };
    if (formKind === 'counter') {
      payload.unitPricePence = pence(formValues.price);
    }
    if (formKind === 'sign') {
      payload.contractHash = openDialog.hash;
    }
    const [type, summary] = options[formKind];
    return submission(type, payload, 'deal', summary, id);
  }
  function evidenceSubmission(id, formValues) {
    return submission(
      'SUBMIT_EVIDENCE',
      {
        dealId: id,
        registryReference: formValues.registryReference,
        evidenceRef: formValues.evidenceRef,
        quantityHalfUnits: half(formValues.quantity),
        schemeYear: formValues.schemeYear,
        sellerRegistryId: formValues.sellerRegistryId,
        buyerRegistryId: formValues.buyerRegistryId,
      },
      'deal',
      'Evidence received for independent review.',
      id
    );
  }
  function caseSubmission(formKind, id, formValues) {
    const payload =
      formKind === 'balance'
        ? {
            subject: 'Credit balance verification',
            message: `Synthetic evidence: ${formValues.reference}; scheme year: ${formValues.schemeYear}; credits: ${formValues.quantity}`,
            dealId: id,
          }
        : { subject: formValues.subject, message: formValues.message };
    if (formKind === 'ticket' && formValues.dealId) {
      const relatedDeal = byId(workspaceContext.w.deals, formValues.dealId);
      if (!relatedDeal) {
        throw new Error(
          'The related deal is no longer available. Refresh and choose one of your deals.'
        );
      }
      payload.dealId = relatedDeal.id;
    }
    return submission('OPEN_CASE', payload, 'case', 'Case opened.');
  }
  function prepareSubmission(formKind, id, dealRecord, formValues) {
    const actions = {
      'application-3': () => applicationSubmission(formValues),
      'create-order': () => orderSubmission(formKind, id, formValues),
      'edit-order': () => orderSubmission(formKind, id, formValues),
      withdraw: () =>
        submission('WITHDRAW_ORDER', { orderId: id }, 'requests', 'Request withdrawn.'),
      counter: () => termsSubmission(formKind, id, dealRecord, formValues),
      accept: () => termsSubmission(formKind, id, dealRecord, formValues),
      consent: () => termsSubmission(formKind, id, dealRecord, formValues),
      sign: () => termsSubmission(formKind, id, dealRecord, formValues),
      quote: () => termsSubmission(formKind, id, dealRecord, formValues),
      registry: () => evidenceSubmission(id, formValues),
      cancel: () =>
        submission(
          'CANCEL',
          { dealId: id, reason: formValues.reason },
          'deal',
          'Agreement cancelled.',
          id
        ),
      dispute: () =>
        submission(
          'DISPUTE',
          { dealId: id, reason: formValues.reason },
          'deal',
          'Dispute opened.',
          id
        ),
      profile: () =>
        submission(
          'UPDATE_ORG_PROFILE',
          { contactEmail: formValues.contactEmail },
          'profile',
          'Organisation contact saved.'
        ),
      preferences: () =>
        submission(
          'UPDATE_PREFERENCES',
          Object.fromEntries(
            ['emailUpdates', 'dealUpdates', 'supportUpdates', 'deadlineUpdates'].map(key => [
              key,
              formValues[key] === 'on',
            ])
          ),
          'preferences',
          'Notification preferences saved.'
        ),
      invite: () =>
        submission(
          'INVITE_MEMBER',
          { role: formValues.role, email: formValues.email },
          'team',
          'Sandbox invitation created. No email was sent.'
        ),
      'discard-draft': () =>
        submission(
          'DISCARD_APPLICATION_DRAFT',
          {},
          'application',
          'Saved application draft discarded.'
        ),
      'withdraw-invite': () =>
        submission('WITHDRAW_INVITE', { inviteId: id }, 'team', 'Team invitation withdrawn.'),
      'accept-invite': () =>
        submission(
          'ACCEPT_INVITE',
          { inviteId: formValues.inviteId },
          'team',
          'Invitation submitted for independent approval.'
        ),
      ticket: () => caseSubmission(formKind, id, formValues),
      balance: () => caseSubmission(formKind, id, formValues),
      reply: () =>
        submission(
          'REPLY_CASE',
          { caseId: id, message: formValues.message },
          'case',
          'Reply added.',
          id
        ),
    };
    if (!Object.hasOwn(actions, formKind)) {
      throw new Error('This action is not available.');
    }
    return actions[formKind]();
  }
  async function submit(formElement) {
    if (formElement.dataset.busy || formElement.dataset.uploading) {
      return;
    }
    const ctx = context();
    if (busy || mutations.size) {
      feedback(formElement, 'Wait for the previous update to finish.');
      return;
    }
    const formKind = formElement.dataset.form,
      id = formElement.dataset.id || '',
      dealRecord = byId(workspaceContext.w.deals, id),
      formValues = Object.fromEntries(new FormData(formElement));
    if (!formElement.reportValidity()) {
      return;
    }
    formElement.dataset.busy = 'yes';
    const locked = [...formElement.elements].filter(el => !el.disabled);
    locked.forEach(el => {
      el.disabled = true;
    });
    try {
      if (formKind === 'application-1' || formKind === 'application-2') {
        workspaceContext.draft = { ...workspaceContext.draft, ...formValues };
        go(formKind === 'application-1' ? 'evidence' : 'review');
        return;
      }
      const prepared = prepareSubmission(formKind, id, dealRecord, formValues);
      const { type, payload, dest } = prepared;
      let { nextId, summary } = prepared;
      const result = await command(type, payload, ctx);
      if (!sameSession(ctx)) {
        return;
      }
      if (type === 'OPEN_CASE') {
        nextId = result.id;
      }
      if (type === 'APPLY_ORG' || type === 'DISCARD_APPLICATION_DRAFT') {
        workspaceContext.draft = {};
      }
      if (type === 'INVITE_MEMBER') {
        summary += ` Reference: ${result.id}`;
      }
      complete(dest, nextId, summary, ctx);
    } catch (failure) {
      reportFailure(failure, formElement, ctx);
    } finally {
      delete formElement.dataset.busy;
      locked.forEach(el => {
        el.disabled = false;
      });
    }
  }
  const errors = {
    STALE_NOTIFICATION: [
      'New notification update',
      'The notification changed since you opened it. Refresh before marking the new update as read.',
    ],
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
  function runBackground(promise) {
    promise.catch(error =>
      say(error?.message || 'Exchange could not complete the background request.')
    );
  }
  function reportFailure(failure, formElement, ctx = context()) {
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
      ].includes(failure.code) ||
      failure.status === 401
    ) {
      clearSession(failure.code || 'AUTH_REQUIRED');
      if (failure.code === 'SESSION_CHANGED') {
        runBackground(reload(true));
      }
      return;
    }
    if (!sameView(ctx)) {
      say(failure.message || 'The action could not be completed.');
      return;
    }
    const hint = errors[failure.code];
    if (hint) {
      showModal(
        hint[0],
        views.notice(hint[1]) +
          views.click('Refresh workspace', 'refresh', '', 'primary') +
          (failure.code === 'MFA_REQUIRED'
            ? views.link('Sign in again', '/auth?redirect=%2Fexchange&reauth=exchange')
            : '') +
          views.link('Contact support', '#support')
      );
      say(hint[0]);
      return;
    }
    if (formElement) {
      feedback(formElement, failure.message || 'Unable to complete this action.');
    } else {
      showModal(
        'Action not completed',
        views.notice(failure.message || 'Try again after refreshing.') +
          views.click('Refresh workspace', 'refresh', '', 'primary')
      );
    }
  }
  async function exportPack(id, ctx = context()) {
    const docs = workspaceContext.w.documents.filter(
      documentRecord =>
        (documentRecord.resourceId === id || documentRecord.dealId === id) &&
        documentRecord.kind !== 'evidence'
    );
    if (!docs.length) {
      throw new Error('There are no available documents for this deal.');
    }
    const blocks = [];
    for (const doc of docs) {
      const documentResponse = await fetch(`${api}/documents/${views.enc(doc.id)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (
        !documentResponse.ok ||
        !documentResponse.headers.get('content-type')?.includes('text/plain')
      ) {
        throw new Error('A document was not available. No incomplete pack was downloaded.');
      }
      blocks.push(await documentResponse.text());
      if (!sameView(ctx)) {
        return;
      }
    }
    const url = URL.createObjectURL(
        new Blob(
          blocks.map(messageText => `${messageText}\n\n`),
          { type: 'text/plain;charset=utf-8' }
        )
      ),
      downloadLink = document.createElement('a');
    downloadLink.href = url;
    downloadLink.download = `NowTrades-Exchange-${String(id).replace(/[^A-Za-z0-9_-]/g, '')}-pack.txt`;
    document.body.append(downloadLink);
    downloadLink.click();
    downloadLink.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say('Transaction pack downloaded.');
  }
  function sampleMime(file) {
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
    return mime;
  }
  async function samplePayload(file, mime, input, formElement) {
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
    if (!safe.every((sampleByte, byteOffset) => sampleByte === selected[byteOffset])) {
      throw new Error('This is not the supplied sandbox sample. Nothing was uploaded.');
    }
    let binary = '';
    for (let byteOffset = 0; byteOffset < safe.length; byteOffset += 8192) {
      binary += String.fromCharCode(...safe.subarray(byteOffset, byteOffset + 8192));
    }
    const purpose = input.dataset.upload;
    const payload = {
      fileName: `evidence.${extension}`,
      mimeType: mime,
      base64: btoa(binary),
      purpose,
      ...(purpose === 'transfer' && formElement.dataset.id
        ? { dealId: formElement.dataset.id }
        : {}),
    };
    return payload;
  }
  async function postSample(payload, requestId, ctx) {
    const uploadResponse = await json('/documents', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': workspaceContext.s.csrfToken,
        'X-Exchange-Actor': ctx.actor,
      },
      body: JSON.stringify({ ...payload, requestId }),
    });
    if (!uploadResponse.result?.id) {
      throw new Error('The server did not return a document reference.');
    }
    if (!sameSession(ctx) || uploadResponse.workspace?.actor?.id !== ctx.actor) {
      throw Object.assign(new Error('The sign-in changed.'), { code: 'SESSION_CHANGED' });
    }
    setWorkspace(uploadResponse.workspace);
    return uploadResponse;
  }
  function displaySampleReference(formElement, out, priorReference, uploadResponse) {
    const ref = formElement.elements.evidenceRef || formElement.elements.reference;
    if (ref && ref.value === priorReference) {
      ref.value = uploadResponse.result.id;
      out.textContent = 'Attached. The reference is filled in below.';
    } else {
      out.textContent = `Attached. Reference: ${uploadResponse.result.id} (your typed reference was preserved).`;
    }
  }
  function handleUploadFailure(failure, formElement, out, input, key, ctx) {
    if (key && failure.status >= 400 && failure.status < 500 && failure.status !== 429) {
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
      ].includes(failure.code) ||
      failure.status === 401
    ) {
      reportFailure(failure, formElement, ctx);
      return;
    }
    out.textContent = failure.message || 'Could not attach sample.';
    input.value = '';
  }
  async function uploadSample(input) {
    const formElement = input.closest('form'),
      file = input.files?.[0],
      out = formElement?.querySelector('.upload-result');
    if (!formElement || !file || !safeActivity()) {
      return;
    }
    const submitButton = formElement.querySelector('[type=submit]');
    const evidenceField = formElement.elements.evidenceRef || formElement.elements.reference;
    const priorReference = evidenceField?.value;
    const ctx = context();
    if (busy || mutations.size) {
      out.textContent = 'Wait for the previous update to finish.';
      input.value = '';
      return;
    }
    const operation = Symbol('exchange-evidence-upload');
    mutations.add(operation);
    let key = null;
    try {
      const mime = sampleMime(file);
      formElement.dataset.uploading = 'true';
      if (submitButton) {
        submitButton.disabled = true;
      }
      input.disabled = true;
      out.textContent = 'Checking and attaching sample…';
      const payload = await samplePayload(file, mime, input, formElement);
      key = JSON.stringify(['upload', payload]);
      const requestId = pending.get(key) || uuid();
      pending.set(key, requestId);
      if (!sameSession(ctx) || !sameView(ctx)) {
        return;
      }
      const response = await postSample(payload, requestId, ctx);
      pending.delete(key);
      if (!sameView(ctx)) {
        return;
      }
      displaySampleReference(formElement, out, priorReference, response);
    } catch (failure) {
      handleUploadFailure(failure, formElement, out, input, key, ctx);
    } finally {
      mutations.delete(operation);
      delete formElement.dataset.uploading;
      input.disabled = false;
      if (submitButton) {
        submitButton.disabled = false;
      }
    }
  }
  function updateDocumentFilters(target) {
    const controls = target.closest('#document-filters');
    if (!controls || !['kind', 'search'].includes(target.name)) {
      return false;
    }
    workspaceContext.documentFilters = {
      kind: controls.querySelector('[name="kind"]').value,
      search: controls.querySelector('[name="search"]').value,
    };
    const template = document.createElement('template');
    template.innerHTML = views.documents(workspaceContext);
    const nextResults = template.content.querySelector('#document-results'),
      currentResults = main.querySelector('#document-results');
    if (currentResults && nextResults) {
      currentResults.replaceWith(nextResults);
    } else {
      // Keep focus and the search caret even if a future template changes its wrapper.
      const name = target.name,
        selection = name === 'search' ? [target.selectionStart, target.selectionEnd] : null;
      paint();
      const replacement = main.querySelector(`#document-filters [name=${name}]`);
      replacement?.focus({ preventScroll: true });
      if (replacement && selection?.every(Number.isInteger)) {
        replacement.setSelectionRange(...selection);
      }
    }
    return true;
  }
  async function markNotificationRead(node, routeKey, id) {
    if (node.disabled) {
      return;
    }
    const ctx = context();
    const wholeList = routeKey === 'mark-all-notifications-read';
    const note = wholeList ? null : byId(workspaceContext.w.notifications, id);
    const version = wholeList ? workspaceContext.w.notificationsVersion : note?.version;
    if (typeof version !== 'string' || (!wholeList && (!note || note.read === true))) {
      say('This notification is no longer unread. Refresh the workspace.');
      return;
    }
    node.disabled = true;
    try {
      await command(
        wholeList ? 'MARK_ALL_NOTIFICATIONS_READ' : 'MARK_NOTIFICATION_READ',
        wholeList
          ? { notificationVersion: version }
          : { notificationId: note.id, notificationVersion: version },
        ctx
      );
      if (!sameSession(ctx)) {
        return;
      }
      if (sameView(ctx)) {
        modal('notifications', '');
        const nextUnread = dialog.querySelector('[data-act="mark-notification-read"]');
        (nextUnread || dialog.querySelector('[data-act="close"]'))?.focus();
      }
      say(wholeList ? 'Notifications marked as read.' : 'Notification marked as read.');
    } catch (failure) {
      reportFailure(failure, undefined, ctx);
    } finally {
      node.disabled = false;
    }
  }
  document.addEventListener('change', event => {
    if (updateDocumentFilters(event.target)) {
      return;
    }
    const filters = event.target.closest('#order-filters');
    if (filters) {
      workspaceContext.orderFilters = {
        year: filters.querySelector('[name=year]').value,
        status: filters.querySelector('[name=status]').value,
      };
      paint();
      const keep = main.querySelector(`#order-filters select[name=${event.target.name}]`);
      keep?.focus();
      return;
    }
    if (event.target.matches('input[data-upload]')) {
      runBackground(uploadSample(event.target));
    }
  });
  document.addEventListener(
    'invalid',
    event => {
      const input = event.target;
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
      desc.textContent =
        input.validity.stepMismatch && ['quantity', 'minimum'].includes(input.name)
          ? 'Enter a whole or half number of credits.'
          : input.validationMessage;
      input.setAttribute('aria-describedby', desc.id);
    },
    true
  );
  document.addEventListener('submit', event => {
    if (event.target.matches('form[data-form]')) {
      event.preventDefault();
      runBackground(submit(event.target));
    }
  });
  document.addEventListener('input', event => {
    if (event.target.hasAttribute('aria-invalid') && event.target.validity?.valid) {
      event.target.removeAttribute('aria-invalid');
      event.target.removeAttribute('aria-describedby');
      event.target.parentElement.querySelector('.field-error')?.remove();
    }
    if (event.target.name === 'search' && updateDocumentFilters(event.target)) {
      return;
    }
    const calculator = event.target.closest('#calculator');
    if (calculator) {
      const read = routeKey => calculator.querySelector(`[name="${routeKey}"]`).value;
      try {
        const fee = read('escrow');
        calculator.querySelector('#calc-result').innerHTML = views.calculation(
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
    const formElement = event.target.closest('form[data-form]');
    if (formElement && ['edit-order', 'create-order'].includes(formElement.dataset.form)) {
      updateEstimate(formElement);
    }
  });
  async function saveDraftAction(node) {
    const formElement = node.closest('form[data-form]');
    if (!formElement || formElement.dataset.busy || formElement.dataset.uploading) {
      return;
    }
    if (busy || mutations.size) {
      feedback(formElement, 'Wait for the previous update to finish.');
      return;
    }
    node.disabled = true;
    formElement.dataset.busy = 'yes';
    const ctx = context();
    const current = Object.fromEntries(new FormData(formElement));
    workspaceContext.draft = { ...workspaceContext.draft, ...current };
    try {
      await command('SAVE_APPLICATION_DRAFT', copyDraft(workspaceContext.draft), ctx);
      if (!sameView(ctx)) {
        return;
      }
      say('Application draft saved.');
      let note = formElement.querySelector('.draft-status');
      if (!note) {
        note = document.createElement('p');
        note.className = 'hint draft-status';
        note.setAttribute('role', 'status');
        formElement.querySelector('.form-foot').before(note);
      }
      note.textContent = 'Draft saved to your account.';
      if (
        !formElement.querySelector('[data-act=discard-draft]') &&
        workspaceContext.w.applicationDraft
      ) {
        const discard = document.createElement('button');
        discard.type = 'button';
        discard.className = 'btn danger';
        discard.dataset.act = 'discard-draft';
        discard.textContent = 'Discard draft';
        node.after(discard);
      }
    } catch (failure) {
      reportFailure(failure, formElement, ctx);
    } finally {
      delete formElement.dataset.busy;
      node.disabled = false;
    }
  }
  async function signOut(node) {
    if (busy || mutations.size) {
      say('Wait for the previous update to finish.');
      return;
    }
    busy = true;
    node.disabled = true;
    try {
      await window.ExchangeSessionActions.logout(workspaceContext.s.csrfToken);
      clearSession('AUTH_REQUIRED');
      location.replace(window.ExchangeSessionActions.signInTarget);
    } catch (error) {
      message = error.message || 'Sign-out could not be confirmed. Please try again.';
      paint();
    } finally {
      busy = false;
      node.disabled = false;
    }
  }
  async function savedOfferAction(node, routeKey, id) {
    if (node.disabled) {
      return;
    }
    node.disabled = true;
    const ctx = context();
    try {
      if (routeKey === 'save' || routeKey === 'unsave') {
        const saved = !workspaceContext.w.savedOfferIds.includes(id);
        await command('SAVE_OFFER', { dealId: id, saved }, ctx);
        complete(
          routeKey === 'unsave' ? 'saved' : 'deal',
          routeKey === 'unsave' ? '' : id,
          saved ? 'Offer saved.' : 'Offer removed from saved.',
          ctx
        );
      } else {
        await exportPack(id, ctx);
      }
    } catch (failure) {
      reportFailure(failure, undefined, ctx);
    } finally {
      node.disabled = false;
    }
  }
  document.addEventListener('click', async event => {
    const node = event.target.closest('[data-act]');
    if (!node) {
      return;
    }
    const routeKey = node.dataset.act,
      id = node.dataset.id || '';
    if (routeKey === 'close') {
      closeModal();
      return;
    }
    if (routeKey === 'menu') {
      const on = rail.classList.toggle('open');
      node.setAttribute('aria-expanded', String(on));
      return;
    }
    if (routeKey === 'sign-out') {
      await signOut(node);
      return;
    }
    if (routeKey === 'save-draft') {
      await saveDraftAction(node);
      return;
    }
    if (routeKey === 'refresh') {
      if (busy || mutations.size) {
        say('Wait for the previous update to finish.');
        return;
      }
      closeModal();
      await reload();
      return;
    }
    if (['mark-notification-read', 'mark-all-notifications-read'].includes(routeKey)) {
      await markNotificationRead(node, routeKey, id);
      return;
    }
    if (['save', 'unsave', 'export-pack'].includes(routeKey)) {
      await savedOfferAction(node, routeKey, id);
      return;
    }
    modal(routeKey, id);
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
  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      const response2 = dialog.getBoundingClientRect();
      if (
        event.clientX < response2.left ||
        event.clientX > response2.right ||
        event.clientY < response2.top ||
        event.clientY > response2.bottom
      ) {
        closeModal();
      }
    }
  });
  function forwardExplicitAuth() {
    const paths = {
      '#signin': '/auth?redirect=%2Fexchange',
      '#mfa': '/auth?redirect=%2Fexchange&reauth=exchange',
      '#reset': '/auth?redirect=%2Fexchange&reset=exchange',
    };
    if (!Object.hasOwn(paths, location.hash)) {
      return false;
    }
    location.replace(paths[location.hash]);
    return true;
  }
  window.addEventListener('hashchange', () => {
    navigationEpoch++;
    closeModal();
    if (!forwardExplicitAuth()) {
      paint();
      // Recheck a newly opened read-only view instead of leaving an expired
      // offer or stale verification decision visible until the poll interval.
      runBackground(refreshWaiting());
    }
  });
  // Waiting deals update without interpreting silence as funding or completion.
  // Never repaint an in-progress form, modal, or the keyboard focus during a quiet check.
  let checking = false,
    epoch = 0;
  function workspaceInteractionOpen() {
    return (
      dialog.open ||
      Boolean(main.querySelector('form')) ||
      Boolean(
        document.activeElement?.closest(
          'main a, main button, main input, main select, main textarea'
        )
      )
    );
  }
  function waitingRefreshAllowed() {
    return !(
      checking ||
      busy ||
      mutations.size ||
      document.hidden ||
      workspaceInteractionOpen() ||
      !safeActivity() ||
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
    );
  }
  async function refreshWaiting() {
    if (!waitingRefreshAllowed()) {
      return;
    }
    const current = route().join('/'),
      old = workspaceContext.w,
      actorId = workspaceContext.s.actor.id,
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
        workspaceInteractionOpen() ||
        workspaceContext.w !== old ||
        !safeActivity() ||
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
      if (before !== JSON.stringify(workspaceContext.w)) {
        paint();
      }
    } catch (failure) {
      if (generation === sessionEpoch && (failure.status === 401 || failure.status === 403)) {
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
      previousActor = workspaceContext.s.actor;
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
      workspaceContext.s.csrfToken = current.csrfToken;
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
  window.setInterval(() => runBackground(verifySessionAndRefresh()), 45000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      runBackground(verifySessionAndRefresh());
    }
  });
  window.addEventListener('storage', event => {
    if (event.key === 'eventflow_logout') {
      clearSession('AUTH_REQUIRED');
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      runBackground(reload(true));
    }
  });
  window.addEventListener('pagehide', () => {
    sessionEpoch++;
    navigationEpoch++;
    mutations.clear();
    busy = false;
    workspaceContext.draft = {};
    clearViewFilters();
    pending.clear();
    workspaceContext.w = blank();
    workspaceContext.s = { mode: 'unknown', authenticated: false };
    closeModal();
    dialog.replaceChildren();
    main.innerHTML = '<p role="status">Opening Exchange…</p>';
    rail.innerHTML = '';
    bar.innerHTML = '';
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && rail.classList.contains('open')) {
      rail.classList.remove('open');
      const trigger = bar.querySelector('[data-act=menu]');
      trigger?.setAttribute('aria-expanded', 'false');
      trigger?.focus();
    }
  });
  if (!forwardExplicitAuth()) {
    runBackground(reload());
  }
})();
