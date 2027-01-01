/* NowTrades Exchange: restricted operations desk. No client-side role grants,
 * provider-event controls, invented rows or live money movement. */
'use strict';
(() => {
  const by = id => document.getElementById(id);
  const main = by('main'),
    dialog = by('modal'),
    nav = by('nav'),
    base = '/api/exchange/v1';
  let session = null,
    workspace = null,
    view = 'overview',
    recordId = '',
    noticeTimer = null,
    noticeRoute = '',
    opener = null,
    mutationBusy = false,
    dialogSerial = 0,
    loadEpoch = 0;
  const filters = {};
  const routes = [
    ['overview', 'Overview', 'grid', null],
    ['verification', 'Verification', 'shield', 'verify'],
    ['deals', 'Deal reviews', 'bag', ['review', 'match', 'escrow', 'verify']],
    ['disputes', 'Disputes', 'help', ['support', 'review']],
    ['reconciliation', 'Reconciliation', 'card', 'escrow'],
    ['commission', 'Commission', 'file', 'finance'],
    ['rules', 'Scheme rules', 'calendar', 'rules'],
    ['audit', 'Audit log', 'audit', 'audit'],
    ['access', 'Access control', 'lock', 'access'],
  ];
  const paths = {
    grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    shield: 'M12 2 21 6v6c0 5-5 8-9 10-4-2-9-5-9-10V6z M8 12l3 3 5-6',
    bag: 'M3 7h18v14H3z M8 7V5l2-2h4l2 2v2 M3 12h18 M10 12v2h4v-2',
    help: 'M12 3a9 9 0 1 0 .1 0 M9.5 9a2.5 2.5 0 1 1 4.5 1.5c-1.5 1-2 1.6-2 3 M12 17h.01',
    card: 'M3 5h18v14H3z M3 9h18 M6 15h4',
    file: 'M6 2h8l5 5v15H6z M14 2v6h5 M9 12h7 M9 16h7',
    calendar: 'M3 5h18v16H3z M3 10h18 M7 3v4 M17 3v4',
    audit: 'M5 3h14v18H5z M8 8h8 M8 12h6 M8 16h5',
    lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
    bell: 'M4 16c3-3 2-5 3-9a5 5 0 0 1 10 0c1 4 0 6 3 9z M10 19a2 2 0 0 0 4 0',
    clock: 'M12 3a9 9 0 1 0 .01 0 M12 7v5l3 2',
    check: 'm4 12 5 5L20 6',
    warn: 'M12 2 22 21H2z M12 8v6 M12 17h.01',
  };
  function icon(k) {
    const svgNamespace = 'http://www.w3.org/2000/svg',
      svg = document.createElementNS(svgNamespace, 'svg'),
      path = document.createElementNS(svgNamespace, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', paths[k] || paths.file);
    svg.append(path);
    return svg;
  }
  function h(tag, attrs = {}, ...children) {
    const element = document.createElement(tag);
    for (const [attribute, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) {
        continue;
      }
      if (attribute === 'class') {
        element.className = value;
      } else if (attribute.startsWith('on')) {
        element.addEventListener(attribute.slice(2), value);
      } else if (attribute === 'checked' || attribute === 'disabled' || attribute === 'required') {
        element[attribute] = Boolean(value);
      } else {
        element.setAttribute(attribute, value === true ? '' : String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child !== null && child !== undefined && child !== false) {
        element.append(child instanceof Node ? child : document.createTextNode(String(child)));
      }
    }
    return element;
  }
  const arr = x => (Array.isArray(x) ? x : []),
    orgs = () => arr(workspace?.organisations),
    deals = () => arr(workspace?.deals),
    orders = () => arr(workspace?.orders),
    cases = () => arr(workspace?.cases),
    gov = k => arr(workspace?.governance?.[k]),
    find = (l, id) => l.find(x => x.id === id);
  const scoped = rule =>
    !rule ||
    (Array.isArray(rule) ? rule : [rule]).some(s =>
      arr(workspace?.actor?.scopes || session?.actor?.scopes).includes(s)
    );
  const lbl = x =>
    ({
      participant: 'Scheme participant',
      certificateHolder: 'Certificate holder',
      reviewed_not_active: 'Reviewed · inactive',
      reviewed_not_granted: 'Reviewed · not granted',
      awaiting_approval: 'Awaiting approval',
    })[x] ||
    String(x ?? 'Not recorded')
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/^./, c => c.toUpperCase());
  const date = value => {
    const parsedDate = new Date(value);
    return value && !Number.isNaN(parsedDate.getTime())
      ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/London' }).format(
          parsedDate
        )
      : 'Not recorded';
  };
  const datetime = value => {
    const parsedDate = new Date(value);
    return value && !Number.isNaN(parsedDate.getTime())
      ? new Intl.DateTimeFormat('en-GB', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'UTC',
        }).format(parsedDate)
      : 'Not recorded';
  };
  const money = v =>
    Number.isSafeInteger(v)
      ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(v / 100)
      : '—';
  const qty = q => (Number.isSafeInteger(q) ? (q / 2).toLocaleString('en-GB') : '—');
  // References are display labels only. Commands and URLs use the complete ID.
  function displayRef(id, viewName) {
    const raw = String(id || '');
    const uuid = raw.match(
      /(?:^|-)([a-f0-9]{8})-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
    );
    if (!uuid) {
      return raw || '—';
    }
    const prefix = raw.startsWith('org-')
      ? 'VER'
      : raw.startsWith('deal-')
        ? 'EX'
        : raw.startsWith('sandbox-escrow-')
          ? 'ESC'
          : viewName === 'disputes'
            ? 'DSP'
            : viewName === 'verification'
              ? 'VER'
              : null;
    return prefix ? `${prefix}-${uuid[1].toUpperCase()}` : raw;
  }
  const idlink = (v, id, txt) =>
    h(
      'a',
      { class: 'row-link ref', href: `#${v}/${encodeURIComponent(id)}`, title: txt || id },
      txt || displayRef(id, v)
    );
  const ref = id => h('span', { class: 'ref', title: id }, displayRef(id));
  const button = (label, fn, kind = '') =>
    h('button', { type: 'button', class: `btn ${kind}`, onclick: fn }, label);
  const goto = (v, id) => {
    location.hash = v + (id ? `/${encodeURIComponent(id)}` : '');
  };
  const text = (str, cls = 'hint') => h('p', { class: cls }, str);
  function chip(s) {
    const value = String(s || 'not recorded'),
      key = value.toLowerCase(),
      tone =
        /hold|disput|mismatch|failed|reject|suspend|discrepanc|reconciliation_required|expired|unavailable/.test(
          key
        )
          ? 'bad'
          : /verified|complete|settled|^approved$|^protected$|confirmed|refunded/.test(key)
            ? 'ok'
            : /pending|review|submit|await|draft|request|offered|open/.test(key)
              ? 'warn'
              : '';
    return h('span', { class: `chip ${tone}` }, lbl(value));
  }
  function panel(title, ...items) {
    return h('section', { class: 'panel tall' }, h('h2', {}, title), items);
  }
  function table(head, rows, empty) {
    return h(
      'div',
      { class: 'table-wrap', role: 'region', 'aria-label': head.join(', '), tabindex: '0' },
      h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            head.map(t => h('th', { scope: 'col' }, t))
          )
        ),
        h(
          'tbody',
          {},
          rows.length
            ? rows.map(row =>
                h(
                  'tr',
                  {},
                  row.map(c => h('td', {}, c))
                )
              )
            : h(
                'tr',
                {},
                h('td', { colspan: head.length, class: 'empty' }, empty || 'No matching records.')
              )
        )
      )
    );
  }
  function field(label, name, kind = 'text', opts = {}) {
    let control = null;
    if (kind === 'select') {
      control = h(
        'select',
        { name, required: opts.required !== false, 'aria-label': label },
        (opts.choices || []).map(([v, t]) => h('option', { value: v }, t))
      );
      if (opts.value !== null && opts.value !== undefined) {
        control.value = opts.value;
      }
    } else if (kind === 'check') {
      return h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', name, required: opts.required !== false }),
        label
      );
    } else if (kind === 'textarea') {
      control = h(
        'textarea',
        {
          name,
          required: opts.required !== false,
          maxlength: opts.maxlength || 1200,
          placeholder: opts.placeholder,
        },
        opts.value || ''
      );
    } else {
      control = h('input', {
        name,
        type: kind,
        required: opts.required !== false,
        value: opts.value,
        placeholder: opts.placeholder,
        min: opts.min,
        max: opts.max,
        step: opts.step,
        maxlength: opts.maxlength || 220,
        pattern: opts.pattern,
      });
    }
    if (kind === 'date') {
      // The native widget format depends on the operating system. Show the
      // selected day in unambiguous British wording alongside the same value.
      const datePreview = h('small', { class: 'date-preview', 'aria-live': 'polite' });
      const previewDate = () => {
        datePreview.textContent = control.value ? `Selected: ${date(control.value)}` : '';
      };
      control.addEventListener('input', previewDate);
      previewDate();
      return h(
        'div',
        { class: 'field' },
        h('label', { class: 'field' }, label, control),
        datePreview
      );
    }
    return h('label', { class: 'field' }, label, control);
  }
  function kv(pairs) {
    return h(
      'dl',
      { class: 'kv' },
      pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v ?? 'Not recorded')])
    );
  }
  function block(title, detail, k) {
    return h(
      'div',
      { class: 'block' },
      icon(k),
      h('div', {}, h('strong', {}, title), text(detail))
    );
  }
  function cards(data) {
    return h(
      'div',
      { class: 'cards' },
      data.map(([label, value, detail, ic]) =>
        h(
          'div',
          { class: 'metric' },
          h(
            'div',
            {},
            h('div', { class: 'metric-label' }, label),
            h('strong', {}, value),
            h('small', {}, detail)
          ),
          h('span', { class: 'icon-tile' }, icon(ic))
        )
      )
    );
  }
  function heading(title, sub, action) {
    document.title = `${title} | NowTrades Exchange`;
    return h(
      'div',
      { class: 'heading' },
      h('div', {}, h('h1', {}, title), text(sub, 'subtitle')),
      action
    );
  }
  function crumb(group) {
    return h(
      'div',
      { class: 'crumb' },
      h('a', { href: '/exchange' }, 'Exchange'),
      '›',
      h('strong', {}, group)
    );
  }
  function notice(msg) {
    clearTimeout(noticeTimer);
    noticeRoute = location.hash;
    by('notices').replaceChildren(h('div', { class: 'notice' }, msg));
    noticeTimer = setTimeout(() => by('notices').replaceChildren(), 4500);
  }
  async function api(url, opt = {}) {
    const response = await fetch(base + url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...opt,
      headers: { Accept: 'application/json', ...opt.headers },
    });
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    if (!response.ok) {
      throw Object.assign(
        new Error(
          typeof data.error === 'string' ? data.error : 'The request could not be completed.'
        ),
        { status: response.status, code: data.code }
      );
    }
    return data;
  }
  function endDialog() {
    if (dialog.open) {
      dialogSerial++;
      dialog.close();
    }
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) {
      return;
    }
    dialog.replaceChildren();
    if (opener?.isConnected) {
      opener.focus();
    } else {
      main.focus({ preventScroll: true });
    }
  });
  function modal(title, desc, body) {
    endDialog();
    dialogSerial++;
    opener = document.activeElement;
    dialog.replaceChildren(
      h(
        'header',
        {},
        h(
          'div',
          { class: 'modal-title' },
          h('span', { class: 'modal-title-icon' }, icon('help')),
          h('h2', { id: 'modal-heading' }, title)
        ),
        h(
          'button',
          { class: 'square', type: 'button', 'aria-label': 'Close dialog', onclick: endDialog },
          '×'
        )
      ),
      h('div', { class: 'body' }, desc ? text(desc) : null, body)
    );
    dialog.showModal();
  }
  function info(title, desc, items) {
    modal(title, desc, h('div', {}, items, h('footer', {}, button('Close', endDialog))));
  }
  async function send(type, payload, key) {
    if (mutationBusy) {
      throw new Error('Another update is in progress.');
    }
    mutationBusy = true;
    const epoch = loadEpoch,
      requestedActor = session.actor.id,
      csrfToken = session.csrfToken;
    try {
      const result = await api('/commands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'X-Exchange-Actor': requestedActor,
        },
        body: JSON.stringify({ type, payload, requestId: key }),
      });
      if (result.workspace?.actor?.id !== requestedActor || session?.actor?.id !== requestedActor) {
        if (session?.actor?.id === requestedActor) {
          gate('signedout');
        }
        throw new Error('The signed-in account changed. Sign in again before reviewing records.');
      }
      if (epoch === loadEpoch && session) {
        workspace = result.workspace || (await api('/workspace'));
      } else if (session) {
        // Navigation may already have loaded a snapshot from before this change.
        await load();
      }
      return result.result || {};
    } catch (e) {
      const changed = ['ACTOR_CHANGED', 'SESSION_CHANGED'].includes(e.code);
      if (
        e.status === 401 ||
        e.code === 'MFA_REQUIRED' ||
        e.code === 'SANDBOX_ACCESS_REQUIRED' ||
        changed
      ) {
        if (epoch === loadEpoch || session?.actor?.id === requestedActor) {
          gate(
            e.status === 401 || changed
              ? 'signedout'
              : e.code === 'MFA_REQUIRED'
                ? 'mfa'
                : 'forbidden'
          );
        }
      }
      throw e;
    } finally {
      mutationBusy = false;
    }
  }
  function commandDialog({
    title,
    desc,
    fields = [],
    action = 'Save',
    type,
    build,
    done,
    success,
  }) {
    const form = h('form', {}, h('div', { class: 'stack' }, fields)),
      error = h('p', { class: 'form-error', role: 'alert' }),
      submit = h('button', { type: 'submit', class: 'btn primary' }, action);
    form.append(error, h('footer', {}, button('Cancel', endDialog), submit));
    let key = crypto.randomUUID(),
      fingerprint = null;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (submit.disabled || !form.reportValidity()) {
        return;
      }
      submit.disabled = true;
      error.textContent = '';
      const submittedRoute = location.hash,
        submittedSerial = dialogSerial;
      try {
        const formData = new FormData(form),
          payload = build(formData);
        if (fingerprint !== null && fingerprint !== JSON.stringify(payload)) {
          key = crypto.randomUUID();
        }
        fingerprint = JSON.stringify(payload);
        const outcome = await send(type, payload, key);
        if (session && workspace) {
          // A slow response must not close another dialog or change a newer route.
          if (dialog.open && submittedSerial === dialogSerial && submittedRoute === location.hash) {
            endDialog();
            render();
            if (done) {
              done(outcome);
            }
          } else if (!dialog.open && submittedRoute === location.hash) {
            render();
          }
          notice(success || 'Saved.');
        }
      } catch (err) {
        const message = err.message || 'Could not save. Try again.';
        if (dialog.open && submittedSerial === dialogSerial) {
          error.textContent = message;
        } else if (session) {
          notice(message);
        }
      } finally {
        submit.disabled = false;
      }
    });
    modal(title, desc, form);
  }
  function num(fd, name, factor) {
    const rawValue = String(fd.get(name) || '');
    if (!/^\d+(?:\.\d{1,2})?$/.test(rawValue)) {
      throw new Error('Enter a valid non-negative number.');
    }
    const [whole, fraction = ''] = rawValue.split('.');
    const hundred = BigInt(whole) * 100n + BigInt(`${fraction}00`.slice(0, 2));
    const product = hundred * BigInt(factor);
    if (product % 100n !== 0n || product / 100n > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('The amount or credit quantity is not supported.');
    }
    return Number(product / 100n);
  }
  const tokenField = (label, name) =>
    field(label, name, 'text', { pattern: '[a-zA-Z0-9][a-zA-Z0-9_.:@\\/\\-]*', maxlength: 150 });
  const reviewsFor = o => gov('reviews').find(r => r.orgId === o.id);
  const verificationCurrent = o =>
    o.status === 'VERIFIED' &&
    (typeof o.verificationCurrent === 'boolean'
      ? o.verificationCurrent
      : typeof o.verification?.current === 'boolean'
        ? o.verification.current
        : Date.parse(o.verification?.expiresAt) > Date.now());
  const orgStatus = o => {
    const review = reviewsFor(o);
    return o.status === 'VERIFIED' &&
      !verificationCurrent(o) &&
      review?.status !== 'awaiting_approval'
      ? 'verification_expired'
      : review?.status || o.status;
  };
  const isHold = d =>
    ['DISPUTED', 'COMPLIANCE_HOLD', 'RECONCILIATION_REQUIRED', 'REFUND_PENDING'].includes(d.status);
  const isDone = d => ['SETTLED', 'ARCHIVED'].includes(d.status);
  function fundingLabel(deal) {
    if (!deal) {
      return scoped(['review', 'escrow']) ? 'Unknown' : 'Restricted';
    }
    // A missing or redacted escrow object is not evidence of zero funds.
    // Verification may receive the status alone, but never infer amounts.
    const status = deal.escrow?.status;
    if (
      !scoped(['review', 'escrow']) &&
      !(
        scoped('verify') &&
        deal.restricted &&
        deal.status === 'FUNDED_PROTECTED' &&
        status === 'PROTECTED'
      )
    ) {
      return 'Restricted';
    }
    switch (status) {
      case 'PROPOSED':
        return 'Proposal · funding unconfirmed';
      case 'ACCEPTED':
        return 'Funding pending';
      case 'DECLINED':
        return deal.escrow.closedAt &&
          deal.escrow.closureReference &&
          ['BOTH_PARTIES', 'INDEPENDENT_REFEREE'].includes(deal.escrow.closureAuthority)
          ? 'Confirmed unfunded'
          : 'Declined · funding unconfirmed';
      case 'PROTECTED':
        return 'Protected';
      case 'RELEASE_PENDING':
        return 'Release pending';
      case 'SETTLED':
        return 'Settled';
      case 'REFUNDED':
        return 'Refunded';
      default:
        return 'Unknown';
    }
  }
  function gate(state, reason) {
    endDialog();
    loadEpoch++;
    session = null;
    workspace = null;
    nav.replaceChildren();
    by('account-tools').replaceChildren();
    by('restricted').replaceChildren();
    clearTimeout(noticeTimer);
    by('notices').replaceChildren();
    for (const name of Object.keys(filters)) {
      delete filters[name];
    }
    document.title = 'Exchange administration | NowTrades';
    const gates = {
        signedout: [
          'Sign in to Exchange administration',
          'Use your authorised NowTrades staff account.',
        ],
        mfa: [
          'Verify your sign-in',
          'Verify your account with two-factor authentication before opening restricted records.',
        ],
        forbidden: ['Restricted access', 'This account does not have Exchange operations access.'],
        disabled: [
          'Exchange administration is unavailable',
          'The Exchange is not enabled in this environment.',
        ],
        error: [
          'Could not load the operations desk',
          reason || 'Check your connection and try again.',
        ],
      },
      [title, sub] = gates[state];
    main.replaceChildren(
      h(
        'section',
        { class: 'gate' },
        h('h1', {}, title),
        text(sub),
        ['signedout', 'mfa'].includes(state)
          ? h(
              'a',
              {
                class: 'btn primary',
                href: `/auth?redirect=%2Fexchange-admin${state === 'mfa' ? '&reauth=exchange' : ''}`,
              },
              'Sign in'
            )
          : state === 'error'
            ? button('Try again', load, 'primary')
            : h('a', { class: 'btn', href: '/exchange-info' }, 'Back to Exchange')
      )
    );
  }
  async function load() {
    const epoch = ++loadEpoch;
    try {
      const nextSession = await api('/session');
      if (epoch !== loadEpoch) {
        return;
      }
      if (nextSession.mode !== 'sandbox') {
        gate('disabled');
        return;
      }
      if (!nextSession.authenticated) {
        gate('signedout');
        return;
      }
      if (nextSession.actor?.role !== 'admin') {
        gate('forbidden');
        return;
      }
      const fresh = await api('/workspace');
      if (epoch !== loadEpoch) {
        return;
      }
      session = nextSession;
      workspace = fresh;
      if (
        workspace.mode !== 'sandbox' ||
        workspace.actor?.role !== 'admin' ||
        workspace.actor?.id !== nextSession.actor.id
      ) {
        gate('forbidden');
        return;
      }
      render();
    } catch (e) {
      if (epoch !== loadEpoch) {
        return;
      }
      gate(
        e.status === 401
          ? 'signedout'
          : e.code === 'MFA_REQUIRED'
            ? 'mfa'
            : e.status === 403
              ? 'forbidden'
              : e.status === 503
                ? 'disabled'
                : 'error',
        e.message
      );
    }
  }
  async function checkSession() {
    if (!session || !workspace || mutationBusy || document.visibilityState !== 'visible') {
      return;
    }
    const epoch = loadEpoch,
      prior = session;
    try {
      const next = await api('/session');
      if (epoch !== loadEpoch || prior !== session) {
        return;
      }
      if (next.mode !== 'sandbox') {
        gate('disabled');
      } else if (!next.authenticated || next.actor?.id !== prior.actor?.id) {
        gate('signedout');
      } else if (next.actor?.role !== 'admin') {
        gate('forbidden');
      } else if (
        JSON.stringify(arr(next.actor.scopes).slice().sort()) !==
        JSON.stringify(arr(prior.actor.scopes).slice().sort())
      ) {
        gate('signedout');
        await load();
      } else {
        session = next;
      }
    } catch (error) {
      if (epoch === loadEpoch && prior === session) {
        gate(
          error.status === 401 || error.code === 'SESSION_CHANGED'
            ? 'signedout'
            : error.code === 'MFA_REQUIRED'
              ? 'mfa'
              : error.status === 403
                ? 'forbidden'
                : error.status === 503
                  ? 'disabled'
                  : 'error'
        );
      }
    }
  }
  async function staffSignOut(event) {
    if (mutationBusy) {
      return;
    }
    const trigger = event.currentTarget;
    mutationBusy = true;
    trigger.disabled = true;
    try {
      await window.ExchangeSessionActions.logout(session?.csrfToken);
      gate('signedout');
      location.replace(window.ExchangeSessionActions.signInTarget);
    } catch (error) {
      endDialog();
      notice(error.message || 'Sign-out could not be confirmed. Please try again.');
    } finally {
      mutationBusy = false;
      trigger.disabled = false;
    }
  }
  function staffSessionDialog() {
    modal(
      'Staff session',
      '',
      h(
        'div',
        {},
        kv([
          ['Account', workspace.actor.id],
          ['Environment', 'Sandbox'],
          ['Operational scopes', arr(workspace.actor.scopes).join(', ') || 'None'],
        ]),
        h('footer', {}, button('Close', endDialog), button('Sign out', staffSignOut, 'danger'))
      )
    );
  }
  function shell() {
    nav.replaceChildren(
      ...[routes.slice(0, 6), routes.slice(6)].map((group, i) =>
        h(
          'nav',
          { 'aria-label': i ? 'Governance' : 'Operations' },
          h('p', { class: 'nav-heading' }, i ? 'Governance' : 'Operations'),
          group
            .filter(r => scoped(r[3]))
            .map(([key, label, ic]) =>
              h(
                'a',
                {
                  class: 'nav-link',
                  href: `#${key}`,
                  'aria-current': key === view ? 'page' : null,
                },
                icon(ic),
                label
              )
            )
        )
      )
    );
    nav.append(
      h(
        'nav',
        { 'aria-label': 'NowTrades' },
        h('a', { class: 'nav-link', href: '/admin' }, 'Back to admin overview')
      )
    );
    by('restricted').replaceChildren(icon('shield'), 'Restricted access');
    by('account-tools').replaceChildren(
      scoped('audit')
        ? h(
            'button',
            {
              type: 'button',
              class: 'square',
              'aria-label': 'Operations notifications',
              onclick: notifications,
            },
            icon('bell')
          )
        : '',
      h(
        'button',
        {
          type: 'button',
          class: 'avatar',
          'aria-label': 'AD, staff session details',
          onclick: staffSessionDialog,
        },
        'AD'
      )
    );
  }
  function notifications() {
    const events = gov('events').slice(-8).reverse();
    const read = new Set(gov('read'));
    const markRead = e =>
      commandDialog({
        title: 'Mark notification as read',
        desc: 'This updates only your own read state.',
        type: 'MARK_ADMIN_NOTIFICATION_READ',
        action: 'Mark as read',
        build: () => ({ notificationId: e.id }),
        done: notifications,
      });
    info(
      'Operations notifications',
      'Latest administrative changes.',
      events.length
        ? h(
            'ul',
            { class: 'timeline' },
            events.map(e =>
              h(
                'li',
                {},
                icon('audit'),
                h(
                  'div',
                  {},
                  h('strong', {}, lbl(e.type)),
                  text(e.reference),
                  read.has(e.id)
                    ? text('Read')
                    : button('Mark as read', () => markRead(e), 'compact')
                ),
                h('small', {}, datetime(e.createdAt))
              )
            )
          )
        : text('No events recorded.')
    );
  }
  function overview() {
    const pending = scoped('verify')
        ? orgs().filter(o => !['VERIFIED', 'approved', 'rejected'].includes(orgStatus(o)))
        : [],
      appointments = scoped('verify')
        ? arr(workspace.invitations).filter(i => i.status === 'awaiting-approval')
        : [],
      exception = scoped(['review', 'match', 'escrow', 'support']) ? deals().filter(isHold) : [],
      recon = scoped('escrow') ? exception.filter(d => d.status === 'RECONCILIATION_REQUIRED') : [],
      openCases = scoped('support') ? cases().filter(c => c.status !== 'closed') : [],
      revisions = scoped('rules') ? gov('rules').filter(r => r.status === 'awaiting_approval') : [],
      accessRequests = scoped('access')
        ? gov('accessRequests').filter(r => r.status === 'awaiting_approval')
        : [];
    const queueLink = (route, label) => h('a', { class: 'row-link', href: `#${route}` }, label);
    const rows = [
      ...pending.map(o => [
        idlink('verification', o.id),
        'Organisation verification',
        chip(orgStatus(o)),
        reviewsFor(o)?.reviewerId || 'Unassigned',
      ]),
      ...appointments.map(i => [
        queueLink('verification', displayRef(i.id, 'verification')),
        'Member appointment',
        chip(i.status),
        'Unassigned',
      ]),
      ...exception.map(d => [
        idlink(scoped(['review', 'match', 'escrow', 'verify']) ? 'deals' : 'disputes', d.id),
        'Deal exception',
        chip(d.status),
        'Review team',
      ]),
      ...openCases.map(c => [
        idlink('disputes', c.id),
        'Support case',
        chip(c.status),
        caseOwner(c),
      ]),
      ...revisions.map(r => [
        idlink('rules', r.id, r.version),
        'Rule revision',
        chip(r.status),
        'Independent reviewer',
      ]),
      ...accessRequests.map(r => [
        queueLink('access', displayRef(r.id)),
        'Access request',
        chip(r.status),
        'Independent reviewer',
      ]),
    ];
    const reviewQueues = routes.filter(
      ([route, , , rule]) =>
        ['verification', 'deals', 'disputes', 'reconciliation', 'rules', 'access'].includes(
          route
        ) && scoped(rule)
    );
    const action = scoped('verify')
      ? button('Review queue', () => goto('verification'), 'primary')
      : null;
    return [
      heading('Exchange administration', 'Operational review and exception management.', action),
      cards([
        [
          'Verification queue',
          scoped('verify') ? pending.length + appointments.length : '—',
          'Applications and appointments',
          'shield',
        ],
        [
          'Deal exceptions',
          scoped(['review', 'match', 'escrow', 'support']) ? exception.length : '—',
          'Recorded holds',
          'bag',
        ],
        [
          'Reconciliation',
          scoped('escrow') ? recon.length : '—',
          'Provider status mismatch',
          'card',
        ],
      ]),
      h(
        'div',
        { class: 'cols' },
        h(
          'section',
          { class: 'panel mid' },
          h('h2', {}, 'Priority work'),
          rows.length
            ? table(['Case', 'Category', 'Status', 'Assigned'], rows)
            : text(
                reviewQueues.length
                  ? 'No priority items in this summary. Open a review queue for other work.'
                  : 'No priority review queues are available for this role.'
              ),
          reviewQueues.length
            ? h(
                'nav',
                { class: 'priority-links', 'aria-label': 'Authorised review queues' },
                reviewQueues.map(([route, label]) => queueLink(route, label))
              )
            : null
        ),
        h(
          'section',
          { class: 'panel mid' },
          h('h2', {}, 'Operating controls'),
          h(
            'div',
            { class: 'stack' },
            block('Registry evidence', integrationLabel('registry'), 'file'),
            block('Payment provider', integrationLabel('provider'), 'card'),
            block('Access permissions', 'Restricted operational roles', 'shield')
          ),
          text('No customer-fund release controls.', 'note')
        )
      ),
    ];
  }
  function integrationLabel(kind) {
    const name = kind === 'provider' ? 'Provider simulation' : 'Registry simulation';
    return workspace.integrationStatus?.[kind] === 'unavailable'
      ? `${name} unavailable; dependent steps blocked`
      : `${name}; no live integration`;
  }
  function filteredTable({
    group,
    title,
    searchLabel,
    placeholder,
    statusLabel = 'Filter status',
    items,
    searchText,
    stat,
    headers,
    row,
    empty,
  }) {
    const state = filters[group] || (filters[group] = { q: '', s: '' }),
      query = field(searchLabel, 'search', 'search', {
        required: false,
        placeholder,
        value: state.q,
      }),
      status = field(statusLabel, 'status', 'select', {
        choices: [
          ['', `All ${statusLabel === 'Event type' ? 'types' : 'statuses'}`],
          ...[...new Set(items.map(stat).filter(Boolean))].sort().map(v => [v, lbl(v)]),
        ],
        value: state.s,
        required: false,
      }),
      out = h('div');
    const update = () => {
      const searchTerm = state.q.trim().toLowerCase(),
        filtered = items.filter(
          x =>
            (!state.s || stat(x) === state.s) &&
            (!searchTerm || searchText(x).toLowerCase().includes(searchTerm))
        );
      out.replaceChildren(table(headers, filtered.map(row), empty));
    };
    query.lastChild.addEventListener('input', e => {
      state.q = e.target.value;
      update();
    });
    status.lastChild.addEventListener('change', e => {
      state.s = e.target.value;
      update();
    });
    update();
    return panel(title, h('div', { class: 'filterbar' }, query, status), out);
  }
  function memberInvitations() {
    const pending = arr(workspace.invitations).filter(i => i.status === 'awaiting-approval');
    if (!pending.length) {
      return null;
    }
    const approve = i =>
      commandDialog({
        title: 'Review organisation membership',
        desc: 'Check the organisation appointment independently before approving the claimed role.',
        fields: [
          kv([
            ['Organisation', i.orgId],
            ['Member', i.email],
            ['Role', lbl(i.role)],
          ]),
          tokenField('Independent authority reference', 'ref'),
          field('I checked the authorised appointment.', 'checked', 'check'),
        ],
        action: 'Approve membership',
        type: 'APPROVE_MEMBER',
        build: f => ({ inviteId: i.id, reference: f.get('ref') }),
      });
    return h(
      'section',
      { class: 'panel section-gap' },
      h('h2', {}, 'Pending member appointments'),
      table(
        ['Organisation', 'Member', 'Role', 'Action'],
        pending.map(i => [
          ref(i.orgId),
          i.email,
          lbl(i.role),
          button('Review', () => approve(i), 'compact'),
        ])
      )
    );
  }
  function verification() {
    if (recordId) {
      const organisation = find(orgs(), recordId);
      return organisation ? orgDetail(organisation) : missing('organisation', 'verification');
    }
    return [
      heading('Verification queue', 'Review organisations and authorised representatives.'),
      filteredTable({
        group: 'org',
        title: 'Applications',
        searchLabel: 'Search organisation',
        placeholder: 'Enter an organisation or reference',
        items: orgs(),
        searchText: o =>
          [o.id, displayRef(o.id, 'verification'), o.legalName, o.registryId].join(' '),
        stat: orgStatus,
        headers: ['Reference', 'Organisation', 'Requested role', 'Status', 'Assigned', 'Action'],
        row: o => [
          idlink('verification', o.id),
          o.legalName,
          lbl(o.eligibility),
          chip(orgStatus(o)),
          reviewsFor(o)?.reviewerId || 'Unassigned',
          idlink('verification', o.id, 'Open'),
        ],
        empty: 'No applications match this view.',
      }),
      memberInvitations(),
    ].filter(Boolean);
  }
  function orgDetail(o) {
    const profile = arr(workspace.profiles).find(x => x.orgId === o.id) || {},
      review = reviewsFor(o),
      approved = verificationCurrent(o) && !review?.blocked,
      decision = review?.status === 'awaiting_approval',
      self = review?.reviewerId === workspace.actor.id;
    const details = [
      ['Legal entity', o.legalName, profile.companyNumber],
      ['Official CHMM account', o.registryId, profile.evidenceRef],
      ['Authorised officer', profile.representative, profile.jobTitle],
      ['Business contact', profile.contactEmail, profile.country],
      [
        'Evidence dates',
        `Submitted ${date(o.submittedAt)}`,
        o.verification?.checkedAt ? `Checked ${date(o.verification.checkedAt)}` : null,
      ],
    ];
    const checks = [
      field('Verified company legal identity.', 'legalChecked', 'check'),
      field('Verified CHMM eligibility.', 'eligibilityChecked', 'check'),
      field('Confirmed authority and evidence.', 'authorityChecked', 'check'),
    ];
    const further = () =>
      commandDialog({
        title: 'Request further evidence',
        desc: 'The organisation will see the requested evidence and response date in its workspace.',
        fields: [
          field('Evidence required', 'e', 'textarea'),
          field('Response deadline', 'd', 'date', { min: new Date().toISOString().slice(0, 10) }),
        ],
        action: 'Send request',
        type: 'REQUEST_ORG_EVIDENCE',
        build: f => ({ orgId: o.id, requestedEvidence: f.get('e'), responseDeadline: f.get('d') }),
      });
    const hold = () =>
      commandDialog({
        title: 'Place verification on hold',
        desc: 'New trading and dependent review actions will be blocked until a separate review clears this case.',
        fields: [field('Reason for hold', 'reason', 'textarea')],
        action: 'Place on hold',
        type: 'HOLD_ORG',
        build: f => ({ orgId: o.id, reason: f.get('reason') }),
      });
    const form = h(
      'form',
      {},
      field('Reviewer notes', 'notes', 'textarea', {
        placeholder: 'Record the evidence you checked.',
        value: review?.notes || '',
      }),
      tokenField('Independent evidence reference', 'reference'),
      ...checks
    );
    const primary = h('button', { class: 'btn primary', type: 'submit' }, 'Submit for approval'),
      error = h('p', { class: 'form-error', role: 'alert' });
    form.append(h('div', { class: 'actions' }, primary), error);
    let key = crypto.randomUUID(),
      fingerprint = null;
    form.onsubmit = async e => {
      e.preventDefault();
      const formData = new FormData(form);
      primary.disabled = true;
      const submittedRoute = location.hash;
      try {
        const payload = {
          orgId: o.id,
          notes: formData.get('notes'),
          reference: formData.get('reference'),
          legalChecked: formData.has('legalChecked'),
          eligibilityChecked: formData.has('eligibilityChecked'),
          authorityChecked: formData.has('authorityChecked'),
        };
        if (fingerprint !== null && fingerprint !== JSON.stringify(payload)) {
          key = crypto.randomUUID();
        }
        fingerprint = JSON.stringify(payload);
        await send('SUBMIT_ORG_REVIEW', payload, key);
        if (session && workspace) {
          if (submittedRoute === location.hash && !dialog.open) {
            render();
          }
          notice('Submitted for independent approval.');
        }
      } catch (err) {
        error.textContent = err.message;
      } finally {
        primary.disabled = false;
      }
    };
    const second = () =>
      commandDialog({
        title: 'Confirm independent review',
        desc: 'Confirm that you checked the registry and reviewed the first officer’s findings.',
        fields: [
          tokenField('Independent confirmation reference', 'reference'),
          field('I independently verified the evidence.', 'confirmed', 'check'),
        ],
        action: 'Approve organisation',
        type: 'VERIFY_ORG',
        build: f => ({ orgId: o.id, approved: true, reference: f.get('reference') }),
      });
    const reject = () =>
      commandDialog({
        title: 'Reject organisation',
        desc: 'Record independent rejection evidence. This prevents trading and holds dependent deals. It does not transfer money or credits.',
        fields: [
          tokenField('Independent rejection reference', 'reference'),
          field('I independently confirmed the grounds for rejection.', 'confirmed', 'check'),
        ],
        action: 'Reject organisation',
        type: 'VERIFY_ORG',
        build: f => ({ orgId: o.id, approved: false, reference: f.get('reference') }),
      });
    const holding = () =>
      commandDialog({
        title: 'Record credit holding',
        desc: 'Use a current official balance record. This is a sandbox inventory check, not a transfer.',
        fields: [
          field('Scheme year', 'year', 'text', {
            value: workspace.schemeRule?.schemeYear || '2026/27',
          }),
          field('Full-credit equivalent', 'quantity', 'number', { min: 0, step: '0.5' }),
          tokenField('Official evidence reference', 'ref'),
        ],
        action: 'Record holding',
        type: 'VERIFY_HOLDING',
        build: f => ({
          orgId: o.id,
          schemeYear: f.get('year'),
          quantityHalfUnits: num(f, 'quantity', 2),
          reference: f.get('ref'),
        }),
      });
    return [
      heading(
        `Verification case ${displayRef(o.id, 'verification')}`,
        `${o.legalName} · ${lbl(o.eligibility)}`
      ),
      h(
        'div',
        { class: 'cols' },
        panel(
          'Verification evidence',
          details.map(([label, d, e]) =>
            h(
              'div',
              { class: 'detail-row' },
              h(
                'div',
                {},
                h('strong', {}, label),
                text([d, e].filter(Boolean).join(' · ') || 'Not supplied')
              ),
              chip(d ? 'supplied' : 'not supplied')
            )
          ),
          documentLink(profile.evidenceRef),
          arr(o.holdings).map(x =>
            block(
              `${qty(x.quantityHalfUnits)} credits · ${x.schemeYear}`,
              `Checked ${date(x.checkedAt)} · Expires ${date(x.expiresAt)}`,
              'file'
            )
          )
        ),
        panel(
          'Decision',
          decision
            ? h(
                'div',
                { class: 'stack' },
                chip(review.status),
                text(review.notes),
                kv([
                  ['First reviewer', review.reviewerId],
                  ['Evidence reference', review.reference],
                ]),
                self
                  ? text('A different officer must confirm this review.')
                  : [
                      button('Review for approval', second, 'primary'),
                      button('Reject organisation', reject),
                    ]
              )
            : approved
              ? h(
                  'div',
                  { class: 'stack' },
                  chip('verified'),
                  text(`Verification valid until ${date(o.verification?.expiresAt)}.`),
                  button('Record credit holding', holding)
                )
              : h(
                  'div',
                  {},
                  orgStatus(o) === 'verification_expired'
                    ? text(
                        'Verification has expired. A renewed independent review is required.',
                        'note'
                      )
                    : null,
                  form
                ),
          review?.status === 'evidence_requested'
            ? text(
                `Requested: ${review.requestedEvidence} · Due ${date(review.responseDeadline)}`,
                'note'
              )
            : null,
          review?.status === 'on_hold' ? text(review.holdReason, 'note') : null,
          h(
            'div',
            { class: 'actions' },
            button('Request further evidence', further),
            button('Place on hold', hold)
          )
        )
      ),
    ];
  }
  function missing(noun, v) {
    return [
      heading(
        'Record not available',
        `This ${noun} is outside your current view or no longer exists.`
      ),
      button(`Back to ${routes.find(x => x[0] === v)[1]}`, () => goto(v)),
    ];
  }
  function recordMatch() {
    // These private order limits are returned only to the scoped matching desk.
    // An offer to either participant contains the agreed proposed price, not
    // the counterparty's underlying request limits.
    const priceLimit = o =>
      o.side === 'buy' && o.unitPricePence === null
        ? 'Open to offers'
        : Number.isSafeInteger(o.unitPricePence)
          ? `${o.side === 'buy' ? 'Max' : 'Min'} ${money(o.unitPricePence)}/credit`
          : 'Price limit not supplied';
    const choices = side =>
      orders()
        .filter(o => o.side === side && o.status === 'OPEN' && o.availableHalfUnits > 0)
        .map(o => [
          o.id,
          [
            displayRef(o.orgId || o.id),
            `${qty(o.availableHalfUnits)} available`,
            Number.isSafeInteger(o.minLotHalfUnits)
              ? `Min lot ${qty(o.minLotHalfUnits)} credits`
              : 'Min lot not supplied',
            priceLimit(o),
            o.schemeYear,
          ].join(' · '),
        ]);
    const buy = choices('buy'),
      sell = choices('sell');
    if (!buy.length || !sell.length) {
      info(
        'Match requests',
        'A match needs an open buy request and an open selling offer with available credits.',
        text('No compatible pair is currently available.')
      );
      return;
    }
    commandDialog({
      title: 'Match private requests',
      desc: 'Compare the private request limits and minimum lots. Both parties must accept the proposed sandbox terms. Creating a match does not transfer credits or funds.',
      fields: [
        field('Buy request', 'buy', 'select', { choices: buy }),
        field('Selling offer', 'sell', 'select', { choices: sell }),
        field('Credit quantity', 'q', 'number', { min: 0.5, step: '0.5' }),
        field('Price per full credit (£)', 'p', 'number', { min: 0.01, step: '0.01' }),
        field('Quoted external escrow fee (£)', 'e', 'number', { min: 0, step: '0.01' }),
      ],
      action: 'Create private match',
      type: 'MATCH',
      build: f => ({
        buyOrderId: f.get('buy'),
        sellOrderId: f.get('sell'),
        quantityHalfUnits: num(f, 'q', 2),
        unitPricePence: num(f, 'p', 100),
        escrowFeePence: num(f, 'e', 100),
      }),
      done: r => goto('deals', r.id),
    });
  }
  function dealQueue() {
    if (recordId) {
      const deal = find(deals(), recordId);
      return deal ? dealDetail(deal) : missing('deal', 'deals');
    }
    return [
      heading(
        'Deal review queue',
        'Review official evidence and exception states.',
        scoped('match') ? button('Match requests', recordMatch, 'primary') : null
      ),
      panel(
        'Transactions requiring review',
        table(
          ['Deal', 'Credits', 'Protected funds', 'Registry status', 'Review state', 'Action'],
          deals().map(d => [
            idlink('deals', d.id),
            qty(d.quantityHalfUnits),
            fundingLabel(d),
            registryStatus(d),
            chip(d.status),
            idlink('deals', d.id, 'Open review'),
          ]),
          'No transactions to review.'
        ),
        h('h3', { class: 'section-gap' }, 'Settlement authority'),
        text(
          'The payment provider controls fund release under the signed agreement. Review actions record evidence and do not transfer money.'
        )
      ),
    ];
  }
  function registryStatus(d) {
    if (
      [
        'OFFICIAL_TRANSFER_CONFIRMED',
        'RELEASE_PENDING',
        'SELLER_PAID',
        'SETTLED',
        'ARCHIVED',
      ].includes(d.status)
    ) {
      return 'Transfer confirmed';
    }
    if (d.status === 'RECONCILIATION_REQUIRED') {
      return 'Requires reconciliation';
    }
    if (isHold(d) && arr(d.statusHistory).some(e => e.status === 'OFFICIAL_TRANSFER_CONFIRMED')) {
      return 'Previously confirmed · on hold';
    }
    if (d.restricted === true || d.evidence === undefined) {
      return 'Restricted';
    }
    if (d.evidence?.seller && d.evidence?.buyer) {
      return 'Both records received';
    }
    if (d.evidence?.seller || d.evidence?.buyer) {
      return 'One record received';
    }
    return 'Not yet recorded';
  }
  function documentLink(id) {
    return typeof id === 'string' &&
      id.startsWith('evidence-') &&
      arr(workspace.documents).some(doc => doc.id === id)
      ? h(
          'a',
          {
            class: 'btn compact',
            href: `${base}/documents/${encodeURIComponent(id)}`,
            download: '',
          },
          'Download restricted file'
        )
      : null;
  }
  function showEvidence(d, side) {
    const record = d.evidence[side];
    commandDialog({
      title: 'Open restricted evidence record',
      desc: 'Access to this submitted record is logged.',
      action: 'Open record',
      type: 'RECORD_EVIDENCE_VIEW',
      build: () => ({ dealId: d.id, side }),
      success: 'Access recorded.',
      done: () =>
        info(`${lbl(side)} evidence record`, `Submitted ${datetime(record.at)} UTC.`, [
          kv([
            ['Registry transfer', record.registryReference],
            ['Evidence reference', record.evidenceRef],
            ['Submitted seller registry ID', record.sellerRegistryId],
            ['Submitted buyer registry ID', record.buyerRegistryId],
            ['Scheme year', record.schemeYear],
            ['Credits', qty(record.quantityHalfUnits)],
          ]),
          documentLink(record.evidenceRef),
        ]),
    });
  }
  function dealEvidenceCards(deal, evidenceAccess) {
    const evidence = deal.evidence || {};
    return evidenceAccess
      ? ['seller', 'buyer'].map(side => {
          const record = evidence[side];
          return h(
            'div',
            { class: 'record' },
            h(
              'div',
              { class: 'record-title' },
              h('h3', {}, `${lbl(side)} record`),
              chip(record ? 'submitted' : 'pending')
            ),
            record
              ? [
                  text(`Reference: ${record.registryReference || 'Restricted'}`),
                  text(
                    `Quantity: ${qty(record.quantityHalfUnits)} · Year: ${record.schemeYear || 'Not recorded'}`
                  ),
                  scoped('review')
                    ? button('Open restricted record', () => showEvidence(deal, side), 'compact')
                    : null,
                ]
              : text('No official evidence recorded.')
          );
        })
      : [
          text(
            scoped(['escrow', 'verify'])
              ? 'Detailed evidence is restricted to independent deal reviewers.'
              : 'Registry evidence is not available with your current operational scope.'
          ),
        ];
  }
  function dealActionButtons(deal) {
    const evidence = deal.evidence || {},
      both = evidence.buyer && evidence.seller;
    const compare = [
      field('Recipient, transfer, year and quantity match.', 'match', 'check'),
      field('Official result independently verified.', 'official', 'check'),
    ];
    const review = () =>
      commandDialog({
        title: 'Record evidence review',
        desc: 'Each reviewer must use a separate official confirmation reference. No cash release is authorised.',
        fields: [...compare, tokenField('Independent verification reference', 'ref')],
        action: 'Record review',
        type: 'REVIEW_TRANSFER',
        build: f => ({ dealId: deal.id, reference: f.get('ref') }),
      });
    const hold = () =>
      commandDialog({
        title: 'Place deal on hold',
        desc: 'Record the discrepancy. Holding this deal does not reverse a registry transfer or move money.',
        fields: [field('Reason for hold', 'reason', 'textarea', { maxlength: 600 })],
        action: 'Place on hold',
        type: 'DISPUTE',
        build: f => ({ dealId: deal.id, reason: f.get('reason') }),
      });
    const recheck = () =>
      commandDialog({
        title: 'Recheck seller holding',
        desc: 'Use the current official holder balance, not the quantity on the listing.',
        fields: [
          kv([
            [
              'Seller registry account',
              deal.holdingAccount?.registryId || deal.identities?.seller?.registryId,
            ],
            [
              'Seller organisation',
              deal.holdingAccount?.legalName || deal.identities?.seller?.legalName,
            ],
          ]),
          field('Verified full-credit equivalent', 'q', 'number', { min: 0, step: '0.5' }),
          tokenField('Official balance reference', 'ref'),
        ],
        action: 'Record holding',
        type: 'RECHECK_HOLDING',
        build: f => ({
          dealId: deal.id,
          quantityHalfUnits: num(f, 'q', 2),
          reference: f.get('ref'),
        }),
      });
    const escrow = () =>
      commandDialog({
        title: 'Prepare sandbox escrow proposal',
        desc: 'Records a sandbox proposal against the signed terms. No real provider account or payment is opened.',
        action: 'Create sandbox proposal',
        type: 'OPEN_ESCROW',
        build: () => ({ dealId: deal.id, termsVersion: deal.termsVersion }),
      });
    const safeDisposition = (title, desc, type, reasonRequired = true) =>
      commandDialog({
        title,
        desc,
        fields: [
          ...(reasonRequired
            ? [
                field('Reason', 'reason', 'textarea', {
                  maxlength: type === 'REQUEST_REFUND' ? 150 : 600,
                }),
              ]
            : []),
          field('I confirm this administrative action.', 'confirm', 'check'),
        ],
        action: title,
        type,
        build: f => ({
          dealId: deal.id,
          ...(reasonRequired ? { reason: f.get('reason') } : {}),
        }),
      });
    const closure = () =>
      commandDialog({
        title: 'Review unpaid contract closure',
        desc: 'Record independent authority for closing this unpaid, undelivered sandbox contract. A separate officer must confirm the same authority before closure. No payment or credit transfer occurs.',
        fields: [
          field('Resolution authority', 'authority', 'select', {
            choices: [
              ['BOTH_PARTIES', 'Both parties'],
              ['INDEPENDENT_REFEREE', 'Independent referee'],
            ],
          }),
          tokenField('Independent authority reference', 'ref'),
          field('Closure reason', 'reason', 'textarea', { maxlength: 150 }),
          field(
            'I verified that no proposal, payment or delivery has started.',
            'checked',
            'check'
          ),
        ],
        action: 'Record closure review',
        type: 'REVIEW_UNFUNDED_CLOSURE',
        build: f => ({
          dealId: deal.id,
          authority: f.get('authority'),
          reference: f.get('ref'),
          reason: f.get('reason'),
        }),
      });
    const actions = [];
    const allowed = type => arr(deal.actions).includes(type);
    if (allowed('REVIEW_TRANSFER') && both) {
      actions.push(
        arr(deal.reviews).some(item => item.reviewerId === workspace.actor.id)
          ? text('A different officer must record the second review.')
          : button('Record evidence review', review, 'primary')
      );
    }
    if (allowed('OPEN_ESCROW')) {
      actions.push(button('Prepare sandbox proposal', escrow, 'primary'));
    }
    if (allowed('RECHECK_HOLDING')) {
      actions.push(button('Recheck credit balance', recheck, 'primary'));
    }
    if (allowed('DISPUTE') && !isHold(deal)) {
      actions.push(button('Place deal on hold', hold));
    }
    if (allowed('CANCEL')) {
      actions.push(
        button('Cancel unbound deal', () =>
          safeDisposition(
            'Cancel unbound deal',
            'Release the reserved lot before a binding transaction. No money is moved and no success fee is recognised.',
            'CANCEL'
          )
        )
      );
    }
    if (allowed('EXPIRE')) {
      actions.push(
        button('Expire reservation', () =>
          safeDisposition(
            'Expire reservation',
            'Record the elapsed reservation and return the unused credits to available inventory. This will not change a protected payment.',
            'EXPIRE',
            false
          )
        )
      );
    }
    if (allowed('REQUEST_REFUND')) {
      actions.push(
        button('Request provider refund', () =>
          safeDisposition(
            'Request provider refund',
            'Record a refund request only. The independent sandbox provider must confirm the refund. This is not a payout or a completed refund.',
            'REQUEST_REFUND'
          )
        )
      );
    }
    if (allowed('REVIEW_UNFUNDED_CLOSURE')) {
      actions.push(button('Review unpaid contract closure', closure, 'primary'));
    }
    if (allowed('ARCHIVE')) {
      actions.push(
        button('Archive settlement', () =>
          safeDisposition(
            'Archive settlement',
            'Retain the completed settlement and its audit records. Archiving does not alter the payment.',
            'ARCHIVE',
            false
          )
        )
      );
    }
    return actions;
  }
  function dealConfirmationRows(deal, evidenceAccess) {
    return [
      ['Expected credit quantity', qty(deal.quantityHalfUnits)],
      ['Scheme year', deal.schemeYear],
      ...(deal.holdingAccount
        ? [
            ['Seller registry account', deal.holdingAccount.registryId],
            ['Seller organisation', deal.holdingAccount.legalName],
          ]
        : []),
      ...(evidenceAccess
        ? [
            ['Expected seller registry ID', deal.identities?.seller?.registryId],
            ['Expected buyer registry ID', deal.identities?.buyer?.registryId],
            ['Recorded reviews', `${String(deal.reviewCount || 0)} / 2`],
            ...(Number.isInteger(deal.closureReviewCount) && deal.closureReviewCount > 0
              ? [['Unpaid closure reviews', `${deal.closureReviewCount} / 2`]]
              : []),
          ]
        : []),
    ];
  }
  function dealDetail(deal) {
    const evidenceAccess = scoped('review'),
      evidenceCards = dealEvidenceCards(deal, evidenceAccess),
      actions = dealActionButtons(deal);
    return [
      heading('Official evidence review', `${displayRef(deal.id)} · Reviewer permissions only`),
      h(
        'div',
        { class: 'cols detail-cols' },
        panel(
          'Evidence comparison',
          h('div', { class: 'stack' }, evidenceCards),
          h('h3', { class: 'section-gap' }, 'Independent confirmation'),
          kv(dealConfirmationRows(deal, evidenceAccess))
        ),
        panel(
          'Reviewer decision',
          h(
            'div',
            { class: 'stack' },
            block(
              `Funding: ${fundingLabel(deal)}`,
              'Source: independent provider record.',
              'shield'
            ),
            block(
              registryStatus(deal),
              deal.hold?.reason || 'Source: official transfer evidence.',
              'file'
            )
          ),
          h(
            'div',
            { class: 'actions' },
            actions.length
              ? actions
              : text('No administrative action is available for your role at this stage.')
          ),
          workspace.integrationStatus?.provider === 'unavailable'
            ? text(integrationLabel('provider'), 'note')
            : null,
          workspace.integrationStatus?.registry === 'unavailable'
            ? text(integrationLabel('registry'), 'note')
            : null,
          text('This records evidence only. It does not instruct release of escrow funds.', 'note')
        )
      ),
    ];
  }
  function caseOwner(c) {
    return (
      gov('caseActions')
        .filter(x => x.caseId === c.id && x.type === 'ASSIGN_CASE')
        .at(-1)?.authorId || 'Unassigned'
    );
  }
  function caseStatus(supportCase, linkedDeal) {
    return linkedDeal && isHold(linkedDeal)
      ? h(
          'div',
          { class: 'case-state' },
          chip(linkedDeal.status),
          text(`Case ${lbl(supportCase.status).toLowerCase()}`)
        )
      : chip(supportCase.status);
  }
  function disputes() {
    if (recordId) {
      const supportCase = find(cases(), recordId);
      if (supportCase) {
        return caseDetail(supportCase);
      }
      const heldDeal = find(deals(), recordId);
      if (heldDeal && isHold(heldDeal)) {
        return holdDetail(heldDeal);
      }
      return missing('case', 'disputes');
    }
    const cRows = cases()
      .filter(c => c.status !== 'closed')
      .map(c => {
        const linkedDeal = find(deals(), c.dealId);
        return [
          idlink('disputes', c.id),
          linkedDeal && scoped(['review', 'match', 'escrow', 'verify'])
            ? idlink('deals', linkedDeal.id)
            : ref(c.dealId),
          c.subject,
          c.dealId ? fundingLabel(linkedDeal) : 'Not linked',
          caseStatus(c, linkedDeal),
          caseOwner(c),
        ];
      });
    const hRows = deals()
      .filter(d => isHold(d) && !cases().some(c => c.dealId === d.id && c.status !== 'closed'))
      .map(d => [
        idlink('disputes', d.id),
        ref(d.id),
        d.hold?.reason || 'Transaction exception',
        fundingLabel(d),
        chip(d.status),
        'Unassigned',
      ]);
    return [
      heading(
        'Disputes and holds',
        'Resolve transaction exceptions with the agreed independent provider process.'
      ),
      panel(
        'Open cases',
        table(
          ['Case', 'Deal', 'Issue', 'Funds', 'Status', 'Owner'],
          [...cRows, ...hRows],
          'There are no open cases or recorded holds.'
        ),
        cases().some(c => c.status === 'closed')
          ? h(
              'details',
              { class: 'section-gap' },
              h('summary', {}, 'Closed cases'),
              table(
                ['Case', 'Issue', 'Status'],
                cases()
                  .filter(c => c.status === 'closed')
                  .map(c => [idlink('disputes', c.id), c.subject, chip(c.status)])
              )
            )
          : null
      ),
    ];
  }
  function timeline(items) {
    return items.length
      ? h(
          'ol',
          { class: 'timeline' },
          items
            .slice()
            .sort((a, b) => new Date(a.at) - new Date(b.at))
            .map(i =>
              h(
                'li',
                {},
                icon('clock'),
                h('div', {}, h('strong', {}, i.title), text(i.message || '')),
                h('small', {}, `${datetime(i.at)} UTC`)
              )
            )
        )
      : text('No events recorded.');
  }
  function issueTimeline(events) {
    const preparation = new Set([
      'OFFERED',
      'PROVISIONALLY_ACCEPTED',
      'IDENTITY_REVEALED',
      'CONTRACT_SIGNED',
      'ESCROW_READY',
      'ESCROW_PROPOSED',
      'FUNDING_PENDING',
    ]);
    const earlier = events.filter(event => preparation.has(event.status)),
      issues = events.filter(event => !preparation.has(event.status));
    return [
      earlier.length
        ? h(
            'details',
            { class: 'earlier-activity' },
            h('summary', {}, `Earlier deal activity (${earlier.length})`),
            timeline(earlier)
          )
        : null,
      timeline(issues),
    ];
  }
  function caseDetail(c) {
    const linkedDeal = find(deals(), c.dealId),
      open = c.status !== 'closed',
      caseActions = gov('caseActions').filter(x => x.caseId === c.id),
      events = [
        ...arr(linkedDeal?.statusHistory).map(e => ({
          title: lbl(e.status),
          at: e.at,
          status: e.status,
        })),
        ...arr(c.messages).map(x => ({
          title: `Message · ${x.actorId}`,
          message: x.message,
          at: x.createdAt,
        })),
        ...caseActions.map(x => ({
          title: lbl(x.type),
          at: x.createdAt,
          message: [x.reference, x.notes, x.authorId].filter(Boolean).join(' · '),
        })),
      ];
    const action = (title, type, fields, build, desc) => () =>
      commandDialog({
        title,
        type,
        fields,
        build: f => ({ caseId: c.id, ...build(f) }),
        desc,
        action: title,
      });
    return [
      heading(`Dispute ${displayRef(c.id, 'disputes')}`, c.subject),
      h(
        'div',
        { class: 'cols detail-cols' },
        panel('Issue timeline', issueTimeline(events)),
        panel(
          'Case action',
          caseStatus(c, linkedDeal),
          c.internal === true &&
            text(
              'Internal operations case. Messages are visible only to authorised support staff.',
              'note'
            ),
          text(linkedDeal?.hold?.reason || 'Case decisions do not release escrow funds.', 'note'),
          kv([
            ['Assigned to', caseOwner(c)],
            ['Deal reference', c.dealId ? displayRef(c.dealId) : 'Not linked'],
            ['Funds', c.dealId ? fundingLabel(linkedDeal) : 'Not linked'],
          ]),
          c.resolution ? text(`Resolution: ${c.resolution}`, 'note') : null,
          open && scoped('support')
            ? h(
                'div',
                { class: 'actions' },
                button(
                  'Assign to me',
                  action(
                    'Assign case',
                    'ASSIGN_CASE',
                    [],
                    () => ({}),
                    'Take ownership of this support case.'
                  )
                ),
                button(
                  'Record external referral',
                  action(
                    'Record referral',
                    'REFER_CASE',
                    [
                      field('Provider / referee reference', 'ref'),
                      field('Referral notes', 'notes', 'textarea'),
                    ],
                    f => ({ reference: f.get('ref'), notes: f.get('notes') }),
                    'Record a referral already made through the agreed provider or referee process. This does not contact anyone.'
                  ),
                  'primary'
                ),
                button(
                  c.internal !== true ? 'Request evidence' : 'Add internal note',
                  action(
                    c.internal !== true ? 'Request evidence' : 'Add internal note',
                    'REPLY_CASE',
                    [
                      field(
                        c.internal !== true ? 'Evidence required' : 'Internal note',
                        'message',
                        'textarea'
                      ),
                    ],
                    f => ({ message: f.get('message') }),
                    c.internal !== true
                      ? 'Your request will be visible to the applicant or organisation in its case thread.'
                      : 'This records a private operations note and does not contact the parties.'
                  )
                ),
                button(
                  'Record resolution',
                  action(
                    'Record resolution',
                    'CLOSE_CASE',
                    [
                      field('Resolution and independent authority', 'resolution', 'textarea', {
                        maxlength: 1000,
                      }),
                    ],
                    f => ({ resolution: f.get('resolution') }),
                    'Closes the support case only. It does not lift a deal hold, move funds or reverse an official transfer.'
                  )
                )
              )
            : null
        )
      ),
    ];
  }
  function holdDetail(d) {
    const open = () =>
      commandDialog({
        title: 'Open internal support case',
        type: 'OPEN_CASE',
        desc: 'Attach an internal operations case to this held deal. It does not contact or reveal information to either party. The deal remains on hold.',
        fields: [
          field('Issue', 'subject', 'text', {
            value: d.hold?.reason || 'Deal exception',
            maxlength: 160,
          }),
          field('Case notes', 'message', 'textarea'),
        ],
        action: 'Open case',
        build: f => ({ dealId: d.id, subject: f.get('subject'), message: f.get('message') }),
        done: r => goto('disputes', r.id),
      });
    return [
      heading('Deal hold', displayRef(d.id)),
      h(
        'div',
        { class: 'cols' },
        panel(
          'Issue timeline',
          timeline(arr(d.statusHistory).map(e => ({ title: lbl(e.status), at: e.at })))
        ),
        panel(
          'Case action',
          chip(d.status),
          text(d.hold?.reason || 'Provider or registry reconciliation is required.', 'note'),
          kv([['Funds', fundingLabel(d)]]),
          h(
            'div',
            { class: 'actions' },
            scoped('support') ? button('Open linked case', open, 'primary') : null,
            scoped(['review', 'match', 'escrow', 'verify'])
              ? button('Review deal', () => goto('deals', d.id))
              : null
          )
        )
      ),
    ];
  }
  const reportRows = () =>
    Array.isArray(workspace.financeTransactions) ? workspace.financeTransactions : deals();
  function download(filename, headers, rows) {
    const safe = v => {
      let safeValue = String(v ?? '');
      if (/^[\s]*[=+@-]/.test(safeValue) || /^[\t\r\n]/.test(safeValue)) {
        safeValue = `'${safeValue}`;
      }
      return `"${safeValue.replaceAll('"', '""')}"`;
    };
    const csv = `\uFEFF${[headers, ...rows].map(r => r.map(safe).join(',')).join('\r\n')}`,
      url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const downloadLink = h('a', { href: url, download: filename });
    document.body.append(downloadLink);
    downloadLink.click();
    downloadLink.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function exp(report, headers, rows, label) {
    return button(
      label,
      () =>
        commandDialog({
          title: label,
          desc: 'Download the records in this view to a CSV file. This restricted export is logged.',
          type: 'RECORD_REPORT_EXPORT',
          action: 'Download CSV',
          build: () => ({ report }),
          done: () =>
            download(
              `exchange-${report}-${new Date().toISOString().slice(0, 10)}.csv`,
              headers,
              rows()
            ),
          success: 'Export prepared.',
        }),
      'primary'
    );
  }
  function reconciliation() {
    const transactions = deals().filter(d => d.escrow),
      headers = [
        'Deal',
        'Provider reference',
        'Original buyer quote',
        'Seller paid',
        'Commission received',
        'Refund confirmed',
        'External charge retained',
        'Status',
      ],
      values = d => [
        d.id,
        d.escrow.reference,
        money(d.escrow.expectedPence ?? d.quote?.buyerTotalPence),
        money(d.settlement?.sellerPaidPence),
        money(d.settlement?.commissionReceivedPence),
        money(d.escrow.refundedPence),
        money(d.escrow.providerChargePence),
        lbl(d.status),
      ];
    return [
      heading(
        'Payment reconciliation',
        'Independent provider records versus expected settlement.',
        exp('reconciliation', headers, () => transactions.map(values), 'Export report')
      ),
      cards([
        ['Reconciled deals', transactions.filter(isDone).length, 'Period to date', 'check'],
        [
          'Pending payout',
          transactions.filter(d => d.status === 'RELEASE_PENDING').length,
          'Awaiting callback',
          'clock',
        ],
        ['Discrepancies', transactions.filter(isHold).length, 'Manual review', 'warn'],
      ]),
      workspace.integrationStatus?.provider === 'unavailable'
        ? text(integrationLabel('provider'), 'note')
        : null,
      panel(
        'Provider settlement records',
        table(
          headers,
          transactions.map(d => [
            idlink('deals', d.id),
            ref(d.escrow.reference),
            ...values(d).slice(2, -1),
            chip(d.status),
          ]),
          'No provider settlement records.'
        ),
        text(
          'Original buyer quotes are historic amounts, not current payment instructions. Refunds and charges are shown only when the provider confirms them. Reconciliation is read-only with respect to customer funds.',
          'note'
        )
      ),
    ];
  }
  function commission() {
    const transactions = reportRows().filter(
        d => isDone(d) || d.settlement?.sellerPaidPence > 0 || isHold(d)
      ),
      settled = transactions.filter(isDone),
      total = settled.reduce((t, d) => t + BigInt(d.settlement?.commissionReceivedPence || 0), 0n);
    const headers = [
        'Remittance',
        'Deal',
        'Buyer fee',
        'Seller fee',
        'Total fee received',
        'Status',
      ],
      values = d => [
        d.settlement?.remittanceRef || '—',
        d.id,
        money(isDone(d) ? d.quote?.buyerFeePence : 0),
        money(isDone(d) ? d.quote?.sellerFeePence : 0),
        money(isDone(d) ? d.settlement?.commissionReceivedPence : 0),
        lbl(d.status),
      ];
    const totalFmt = p =>
      `£${(p / 100n).toLocaleString('en-GB')}.${String(p % 100n).padStart(2, '0')}`;
    return [
      heading(
        'Marketplace commission',
        'Completed settlement fees only; customer funds are separate.',
        exp('commission', headers, () => transactions.map(values), 'Export fee records')
      ),
      cards([
        ['Confirmed income', totalFmt(total), 'Settled marketplace fees', 'card'],
        ['Remitted', totalFmt(total), 'Provider confirmed', 'check'],
        [
          'Awaiting remittance',
          totalFmt(
            transactions
              .filter(d => d.status === 'SELLER_PAID')
              .reduce((t, d) => t + BigInt(d.quote?.platformFeePence || 0), 0n)
          ),
          'Not earned income',
          'clock',
        ],
      ]),
      panel(
        'Fee receipts and invoices',
        table(
          headers,
          transactions.map(d => [
            ref(d.settlement?.remittanceRef),
            ref(d.id),
            ...values(d).slice(2, 5),
            chip(d.status),
          ]),
          'No settlement fee records.'
        ),
        text(
          'Fees are calculated separately: 2.5% buyer and 2.5% seller. External escrow charges are not commission.',
          'note'
        )
      ),
    ];
  }
  const officialUrl = v => {
    try {
      const parsedUrl = new URL(v);
      return parsedUrl.protocol === 'https:' &&
        !parsedUrl.username &&
        !parsedUrl.password &&
        !parsedUrl.port &&
        (parsedUrl.hostname === 'gov.uk' || parsedUrl.hostname.endsWith('.gov.uk'))
        ? parsedUrl.href
        : null;
    } catch {
      return null;
    }
  };
  function rules() {
    const cur = workspace.schemeRule || {},
      drafts = gov('rules'),
      selectedDraft = recordId ? find(drafts, recordId) : null;
    if (recordId && !selectedDraft) {
      return missing('rule', 'rules');
    }
    const create = () =>
      commandDialog({
        title: 'New rule draft',
        desc: 'A draft does not change eligibility, fees or transfer deadlines.',
        fields: [
          field('Rule version', 'version', 'text', { maxlength: 64 }),
          field('Scheme year', 'year', 'text', { placeholder: '2027/28' }),
          field('Official source URL', 'url', 'url', {
            placeholder: 'https://www.gov.uk/…',
            maxlength: 500,
          }),
          field('Change summary', 'summary', 'textarea'),
        ],
        type: 'CREATE_RULE_DRAFT',
        action: 'Save draft',
        build: f => ({
          version: f.get('version'),
          schemeYear: f.get('year'),
          sourceUrl: f.get('url'),
          summary: f.get('summary'),
        }),
        done: res => goto('rules', res.id),
      });
    const submit = () =>
      commandDialog({
        title: 'Submit rule revision for review',
        desc: 'This version remains inactive. An independent officer must review the official authority.',
        fields: [
          h(
            'label',
            { class: 'field' },
            'Rule version',
            h('input', { value: selectedDraft.version, readonly: true })
          ),
          h(
            'label',
            { class: 'field' },
            'Source reference',
            h('input', { value: selectedDraft.sourceUrl, readonly: true })
          ),
        ],
        type: 'SUBMIT_RULE_DRAFT',
        action: 'Submit draft',
        build: () => ({ ruleId: selectedDraft.id }),
      });
    const review = () =>
      commandDialog({
        title: 'Review rule revision',
        desc: 'Reviewing this draft will not enable it. Activation requires a separate controlled release.',
        fields: [
          field('Decision', 'decision', 'select', {
            choices: [
              ['approve', 'Reviewed: keep inactive'],
              ['reject', 'Reject revision'],
            ],
          }),
          field('Review notes', 'notes', 'textarea'),
        ],
        type: 'REVIEW_RULE_DRAFT',
        action: 'Record decision',
        build: f => ({
          ruleId: selectedDraft.id,
          approved: f.get('decision') === 'approve',
          notes: f.get('notes'),
        }),
      });
    const source = officialUrl(selectedDraft?.sourceUrl || cur.officialSource);
    const history = () =>
      info(
        'Approval history',
        'Administrative review events for this version.',
        selectedDraft
          ? timeline([
              {
                title: 'Draft created',
                message: selectedDraft.authorId,
                at: selectedDraft.createdAt,
              },
              ...(selectedDraft.submittedAt
                ? [
                    {
                      title: 'Submitted for independent review',
                      message: selectedDraft.authorId,
                      at: selectedDraft.submittedAt,
                    },
                  ]
                : []),
              ...(selectedDraft.status === 'draft' ||
              (selectedDraft.status === 'awaiting_approval' && selectedDraft.submittedAt)
                ? []
                : [
                    {
                      title: lbl(selectedDraft.status),
                      message:
                        [selectedDraft.reviewerId, selectedDraft.reviewNotes]
                          .filter(Boolean)
                          .join(' · ') || 'Sent for independent review',
                      at: selectedDraft.reviewedAt || selectedDraft.updatedAt,
                    },
                  ]),
            ])
          : text(
              `Current sandbox rule version: ${
                cur.version || 'not supplied'
              }. Rule publication is controlled outside this console.`
            )
      );
    return [
      heading(
        'Scheme rules',
        'Versioned official CHMM rules and effective dates.',
        button('New rule draft', create, 'primary')
      ),
      h(
        'div',
        { class: 'cols' },
        panel(
          'Rule versions',
          table(
            ['Version', 'Scheme year', 'Status', 'Effective'],
            [
              ...(cur.version
                ? [
                    [
                      h('a', { href: '#rules' }, cur.version),
                      cur.schemeYear,
                      chip('sandbox rule'),
                      date(cur.opensAt),
                    ],
                  ]
                : []),
              ...drafts.map(x => [
                idlink('rules', x.id, x.version),
                x.schemeYear,
                chip(x.status),
                'Not active',
              ]),
            ],
            'No rule versions available.'
          ),
          h('h3', { class: 'section-gap' }, 'Rule changes require independent approval.'),
          text('Proposals do not change live eligibility or transfer cut-offs.')
        ),
        panel(
          selectedDraft ? 'Draft rule detail' : 'Current rule detail',
          selectedDraft
            ? kv([
                ['Version', selectedDraft.version],
                ['Vintage', selectedDraft.schemeYear],
                ['Status', chip(selectedDraft.status)],
                ['Author', selectedDraft.authorId],
                ['Change summary', selectedDraft.summary],
              ])
            : kv([
                ['Vintage', cur.schemeYear],
                ['Rule version', cur.version],
                ...(Number.isInteger(cur.targetBasisPoints)
                  ? [['Target rate', `${cur.targetBasisPoints / 100}%`]]
                  : []),
                ...(Number.isInteger(cur.paymentInLieuPence)
                  ? [['Payment in lieu per full credit', money(cur.paymentInLieuPence)]]
                  : []),
                ['Transfer opens', date(cur.opensAt)],
                [
                  'Transfer closes',
                  cur.closesAt ? date(new Date(new Date(cur.closesAt) - 1)) : null,
                ],
                ['Source', 'Official regulations'],
              ]),
          h(
            'div',
            { class: 'actions' },
            source
              ? h(
                  'a',
                  { class: 'btn', href: source, target: '_blank', rel: 'noopener noreferrer' },
                  'Open official source'
                )
              : null,
            button('View approval history', history),
            selectedDraft?.status === 'draft' && selectedDraft.authorId === workspace.actor.id
              ? button('Submit revision for review', submit, 'primary')
              : null,
            selectedDraft?.status === 'awaiting_approval' &&
              selectedDraft.authorId !== workspace.actor.id
              ? button('Review draft', review, 'primary')
              : null
          )
        )
      ),
    ];
  }
  function allEvents() {
    const events = [
      ...arr(workspace.audit).map(e => ({
        at: e.at,
        actor: e.actorId,
        type: e.type,
        ref: e.ref,
        result: e.status,
      })),
      ...gov('events').map(e => ({
        at: e.createdAt,
        actor: e.actorId,
        type: e.type,
        ref: e.reference,
        result: e.result,
      })),
      ...arr(workspace.supportAudit).map(e => ({
        at: e.createdAt || e.at,
        actor: e.actorId,
        type: e.type,
        ref: e.reference || e.ref || e.resourceId,
        result: e.status || 'Recorded',
      })),
    ];
    const seen = new Set();
    return events
      .filter(e => {
        const key = JSON.stringify([e.at, e.actor, e.type, e.ref]);
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      })
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  function audit() {
    const events = allEvents(),
      headers = ['Timestamp (UTC)', 'Actor', 'Action', 'Reference', 'Result'],
      values = x => [datetime(x.at), x.actor, lbl(x.type), x.ref || '—', lbl(x.result)];
    const selected = () => {
      const filter = filters.audit || {};
      return events
        .filter(
          x =>
            (!filter.s || x.type === filter.s) &&
            (!filter.q ||
              [x.ref, displayRef(x.ref), x.actor, x.type]
                .join(' ')
                .toLowerCase()
                .includes(filter.q.trim().toLowerCase()))
        )
        .map(values);
    };
    return [
      heading(
        'Audit log',
        'Restricted, attributable operations and deal events.',
        exp('audit', headers, selected, 'Export audit')
      ),
      filteredTable({
        group: 'audit',
        title: 'Security and transaction events',
        searchLabel: 'Search case or deal',
        statusLabel: 'Event type',
        placeholder: 'Reference or actor',
        items: events,
        searchText: x => [x.ref, displayRef(x.ref), x.actor, x.type].join(' '),
        stat: x => x.type,
        headers,
        row: x => [datetime(x.at), ref(x.actor), lbl(x.type), ref(x.ref), chip(x.result)],
        empty: 'No audit events match this view.',
      }),
    ];
  }
  function access() {
    const requests = gov('accessRequests');
    const create = () =>
      commandDialog({
        title: 'Request staff access',
        desc: 'Record a staff access proposal. This does not send an invitation or grant permissions.',
        fields: [
          field('Staff account ID', 'staffId', 'text', { maxlength: 90 }),
          field('Requested scope', 'scope', 'select', {
            choices: [
              'Verification review',
              'Private matching',
              'Deal review',
              'Reconciliation',
              'Commission reporting',
              'Support',
              'Audit',
              'Scheme rules',
              'Staff access reviews',
            ].map(v => [v, v]),
          }),
          field('Business justification', 'reason', 'textarea', { maxlength: 1000 }),
        ],
        type: 'REQUEST_STAFF_ACCESS',
        action: 'Submit request',
        build: f => ({ staffId: f.get('staffId'), scope: f.get('scope'), reason: f.get('reason') }),
      });
    const review = r =>
      commandDialog({
        title: 'Review access request',
        desc: 'Permission changes are applied separately by authorised deployment administrators.',
        fields: [
          kv([
            ['Staff account', r.staffId],
            ['Requested scope', r.scope],
            ['Reason', r.reason],
          ]),
          field('Decision', 'd', 'select', {
            choices: [
              ['approve', 'Approve request only'],
              ['reject', 'Reject request'],
            ],
          }),
          field('Review notes', 'notes', 'textarea', { maxlength: 1000 }),
        ],
        type: 'REVIEW_STAFF_ACCESS',
        action: 'Record decision',
        build: f => ({ accessId: r.id, approved: f.get('d') === 'approve', notes: f.get('notes') }),
      });
    const staff =
      Array.isArray(workspace.staff) && workspace.staff.length
        ? workspace.staff
        : [workspace.actor];
    return [
      heading(
        'Administrative access',
        'Least privilege and separation of duties.',
        button('Request staff access', create, 'primary')
      ),
      panel(
        'Staff permissions',
        table(
          ['User', 'Role', 'Scope', 'MFA', 'Status'],
          staff.map(a => [
            ref(a.id),
            a.id === workspace.actor.id ? 'Your staff account' : 'Staff',
            arr(a.scopes).join(', ') || 'None',
            a.mfaVerified === true ? 'Verified' : 'Not reported',
            chip('authorised'),
          ])
        ),
        requests.length
          ? h(
              'div',
              { class: 'section-gap' },
              h('h3', {}, 'Access requests'),
              table(
                ['Account', 'Scope', 'Status', 'Action'],
                requests.map(r => [
                  ref(r.staffId),
                  r.scope,
                  chip(r.status),
                  r.status === 'awaiting_approval' &&
                  ![r.authorId, r.staffId].includes(workspace.actor.id)
                    ? button('Review', () => review(r), 'compact')
                    : '—',
                ])
              )
            )
          : null,
        h('h3', { class: 'section-gap' }, 'Restricted actions'),
        text(
          'No staff role may release customer funds. Approving an access request does not itself grant a role.'
        )
      ),
    ];
  }
  function render() {
    if (!workspace) {
      return;
    }
    let hash = '';
    try {
      hash = location.hash.slice(1) || 'overview';
      const [routeName, encodedId] = hash.split('/');
      view = routeName;
      recordId = encodedId ? decodeURIComponent(encodedId) : '';
    } catch {
      view = 'invalid';
      recordId = '';
    }
    shell();
    const route = routes.find(r => r[0] === view);
    if (!route || !scoped(route[3])) {
      main.replaceChildren(
        heading(
          'View not available',
          'This page is not available with your current operations permissions.'
        ),
        button('Back to overview', () => goto('overview'))
      );
      return;
    }
    const builders = {
      overview,
      verification,
      deals: dealQueue,
      disputes,
      reconciliation,
      commission,
      rules,
      audit,
      access,
    };
    const title =
      view === 'overview'
        ? 'Admin overview'
        : `Admin / ${
            { deals: 'Deal reviews', rules: 'Governance', access: 'Permissions' }[view] || route[1]
          }`;
    main.replaceChildren(
      crumb(title),
      ...builders[view]().filter(item => item !== null && item !== undefined && item !== false)
    );
  }
  function closeMenu() {
    by('side').classList.remove('open');
    by('menu-toggle').setAttribute('aria-expanded', 'false');
  }
  by('menu-toggle').addEventListener('click', () => {
    const open = by('side').classList.toggle('open');
    by('menu-toggle').setAttribute('aria-expanded', String(open));
  });
  window.addEventListener('hashchange', () => {
    endDialog();
    closeMenu();
    if (noticeRoute !== location.hash) {
      clearTimeout(noticeTimer);
      by('notices').replaceChildren();
    }
    main.replaceChildren(h('p', { role: 'status' }, 'Loading workspace…'));
    load();
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && by('side').classList.contains('open')) {
      closeMenu();
      by('menu-toggle').focus();
    }
  });
  document.addEventListener('click', e => {
    if (
      by('side').classList.contains('open') &&
      !by('side').contains(e.target) &&
      !by('menu-toggle').contains(e.target)
    ) {
      closeMenu();
    }
  });
  // Prevent a restored sensitive workspace from bypassing a fresh session check.
  window.addEventListener('storage', event => {
    if (event.key === 'eventflow_logout') {
      gate('signedout');
    }
  });
  window.addEventListener('pagehide', () => gate('signedout'));
  window.addEventListener('pageshow', e => {
    if (e.persisted) {
      gate('signedout');
      load();
    }
  });
  document.addEventListener('visibilitychange', checkSession);
  setInterval(checkSession, 45000);
  load();
})();
