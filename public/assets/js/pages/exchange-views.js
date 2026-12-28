/* Server-scoped Exchange workspace templates. Never project a marketplace-wide order book. */
'use strict';

(() => {
  const esc = value =>
    String(value ?? '').replace(
      /[&<>"']/g,
      c =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[c]
    );
  const enc = value => encodeURIComponent(String(value ?? ''));
  const paths = {
    grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    match: 'M3 8h17m-5-5 5 5-5 5 M21 16H4m5 5-5-5 5-5',
    request: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
    deal: 'M3 7h18v13H3z M8 7V4h8v3 M3 12h18 M10 12v2h4v-2',
    document: 'M6 2h8l5 5v15H6z M14 2v6h5 M9 12h7 M9 16h7',
    org: 'M4 21V3h11v18 M15 9h5v12H3 M7 7h4 M7 11h4 M7 15h4',
    help: 'M10 9a2.4 2.4 0 1 1 3.2 2.3c-.8.4-1.2 1-1.2 2 M12 17v.1 M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
    settings: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    shield: 'm12 2 8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6z m-4 10 3 3 5-6',
    lock: 'M6 10h12v11H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
    check: 'm5 12 4 4L19 6',
    bank: 'M3 8 12 3l9 5z M5 11v7 M10 11v7 M14 11v7 M19 11v7 M3 21h18',
    credit: 'M3 5h18v14H3z M3 9h18 M6 14h5',
    clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 5v7l4 3',
    calendar: 'M3 5h18v16H3z M7 2v6 M17 2v6 M3 10h18',
    bell: 'M5 17h14c-1-2-2-2-2-7a5 5 0 0 0-10 0c0 5-1 5-2 7z M10 20a2 2 0 0 0 4 0',
    plus: 'M12 5v14 M5 12h14',
    menu: 'M3 6h18 M3 12h18 M3 18h18',
    close: 'M5 5l14 14 M19 5 5 19',
    arrow: 'm9 5 7 7-7 7',
    save: 'M5 3h14v18l-7-5-7 5z',
    user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21a8 8 0 0 1 16 0',
    alert: 'm12 3 10 18H2z M12 9v5 M12 17v1',
    download: 'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',
  };
  const icon = name =>
    `<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name] || paths.document}"/></svg>`;
  const money = n =>
    Number.isSafeInteger(n)
      ? (n / 100).toLocaleString('en-GB', {
          style: 'currency',
          currency: 'GBP',
        })
      : 'Not quoted';
  const units = n =>
    Number.isSafeInteger(n)
      ? (n / 2).toLocaleString('en-GB', {
          maximumFractionDigits: 1,
        })
      : '—';
  const date = v =>
    v && Number.isFinite(Date.parse(v))
      ? new Intl.DateTimeFormat('en-GB', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'Europe/London',
        }).format(new Date(v))
      : '—';
  const londonDate = value => {
    if (!value || !Number.isFinite(Date.parse(value))) {
      return '';
    }
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .formatToParts(new Date(value))
        .map(({ type, value: part }) => [type, part])
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  // The server projects verification and expiry at one authoritative instant.
  // Fallbacks are for older snapshots; a skewed browser clock must not
  // override an explicit server decision in a current workspace.
  const orderStatus = request =>
    request.effectiveStatus ||
    (request.status === 'OPEN' && Date.parse(request.expiresAt) <= Date.now()
      ? 'EXPIRED'
      : request.status);
  const verificationCurrent = organisation =>
    organisation?.status === 'VERIFIED' &&
    (typeof organisation.verificationCurrent === 'boolean'
      ? organisation.verificationCurrent
      : Date.parse(organisation.verification?.expiresAt) > Date.now());
  const quoteCurrent = deal =>
    typeof deal.quoteCurrent === 'boolean'
      ? deal.quoteCurrent
      : Date.parse(deal.quote?.expiresAt) > Date.now();
  const holdingCurrent = holding =>
    typeof holding.current === 'boolean'
      ? holding.current
      : Date.parse(holding.expiresAt) > Date.now();
  const status = value =>
    String(value || 'Pending')
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/^./, letter => letter.toUpperCase());
  const badge = v =>
    `<span class="badge ${/SETTLED|VERIFIED|CONFIRMED|ARCHIVED|REFUNDED/.test(v) ? 'good' : /SUSPENDED|DISPUTED|RECONCILIATION|DECLINED/.test(v) ? 'bad' : 'warm'}">${esc(status(v))}</span>`;
  const href = (k, id) => `#${k}${id ? `/${enc(id)}` : ''}`;
  const link = (label, to, cls = '', ic = '') =>
    `<a class="btn ${cls}" href="${esc(to)}">${ic ? icon(ic) : ''}${esc(label)}</a>`;
  const click = (label, act, id = '', cls = '', ic = '') =>
    `<button type="button" class="btn ${cls}" data-act="${esc(act)}" data-id="${esc(id)}">${ic ? icon(ic) : ''}${esc(label)}</button>`;
  const panel = (title, body, sub = '', cls = '') =>
    `<section class="panel ${cls}"><h2>${esc(title)}</h2>${sub ? `<p class="hint">${esc(sub)}</p>` : ''}${body}</section>`;
  const head = (title, sub = '', acts = '', crumb = '') =>
    `${crumb ? `<p class="crumb"><a href="#overview">Exchange</a><span aria-hidden="true">›</span><b>${esc(crumb)}</b></p>` : ''}<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}</div>${acts ? `<div class="actions">${acts}</div>` : ''}</div>`;
  const empty = (title, desc, act = '', ic = 'document') =>
    `<div class="empty">${icon(ic)}<h3>${esc(title)}</h3><p>${esc(desc)}</p>${act}</div>`;
  const line = (title, value) =>
    `<div class="line"><dt>${esc(title)}</dt><dd${typeof value === 'string' && /^-?£[\d,.]+$/u.test(value) ? ' class="money-value"' : ''}>${esc(value)}</dd></div>`;
  const lines = items => `<dl>${items.map(row => line(...row)).join('')}</dl>`;
  const list = items =>
    `<ul class="section-list">${items.map(([title, desc]) => `<li><b>${esc(title)}</b><small>${esc(desc)}</small></li>`).join('')}</ul>`;
  const notice = msg => `<p class="notice">${esc(msg)}</p>`;
  const metric = (label, val, sub, ic) =>
    `<div class="metric"><div><span class="caption">${esc(label)}</span><strong>${esc(val)}</strong><small>${esc(sub)}</small></div><span class="metric-icon">${icon(ic)}</span></div>`;
  const stageRows = [
    ['Verify', 'Organisation checked', 'shield'],
    ['Match & agree', 'Private negotiation', 'match'],
    ['Secure funds', 'Independent escrow', 'lock'],
    ['Transfer', 'Official M-CHMM', 'document'],
    ['Settle', 'Fees deducted', 'credit'],
  ];
  const journey = (at = 1, frozen = false) =>
    `<section class="walk"><h3>${frozen ? 'Recorded progress before transaction stopped' : 'Your transaction journey'}</h3><ol class="steps">${stageRows.map(([title, description, stageIcon], index) => `<li class="${index < at ? 'done' : index === at && !frozen ? 'current' : ''}"><i>${icon(index < at ? 'check' : stageIcon)}</i><span><b>${title}</b><small>${description}</small></span></li>`).join('')}</ol></section>`;
  const table = (cols, rows) =>
    `<div class="table-wrap"><table><thead><tr>${cols.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const upload = purpose =>
    `<div class="inset upload"><h3>Attach sandbox evidence</h3><p class="hint">Only the provided synthetic samples are accepted. Never upload real identity or registry records.</p><p class="actions"><a class="textlink" href="/api/exchange/v1/document-samples/evidence.pdf" download>Sample PDF</a> <a class="textlink" href="/api/exchange/v1/document-samples/evidence.png" download>Sample PNG</a></p><label class="field"><span>Sample file (optional if you already have a reference)</span><input type="file" name="sample" data-upload="${purpose}" accept=".pdf,.png,application/pdf,image/png"></label><p class="hint upload-result" role="status"></p></div>`;
  const inputField = (label, name, value = '', type = 'text', attrs = '') =>
    `<label class="field"><span>${esc(label)}</span><input type="${type}" name="${name}" value="${esc(value)}" ${attrs}></label>`;
  const select = (label, name, opts, val = '', extra = '') =>
    `<label class="field"><span>${esc(label)}</span><select name="${name}" ${extra}>${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  const area = (label, name, value = '', attrs = '') =>
    `<label class="field wide"><span>${esc(label)}</span><textarea name="${name}" ${attrs}>${esc(value)}</textarea></label>`;
  const check = (label, name, required = true, checked = false) =>
    `<label class="check"><input type="checkbox" name="${name}" ${required ? 'required ' : ''}${checked ? 'checked' : ''}><span>${esc(label)}</span></label>`;
  const form = (type, fields, label, id = '', back = '') =>
    `<form class="form" data-form="${type}" data-id="${esc(id)}">${fields}<p class="error feedback" role="alert"></p><div class="form-foot">${back}<button class="btn primary" type="submit">${esc(label)}</button></div></form>`;
  const info = (key, txt) => `<p class="fine">${esc(key)}: ${esc(txt)}</p>`;
  const canOriginate = c =>
    !c.s.actor?.readOnly && ['owner', 'originator'].includes(c.s.actor?.membershipRole);
  const buyActs = c =>
    canOriginate(c)
      ? link('Offer credits', '#sell', '', 'plus') +
        (c.w.organisation?.eligibility === 'participant'
          ? link('Request credits', '#buy', 'primary', 'plus')
          : '')
      : '';
  const pRef = d => {
    const id = String(d.publicReference || d.reference || d.alias || d.id || '');
    return /^deal-[a-f0-9-]{36}$/i.test(id) ? `NT-${id.slice(5, 13).toUpperCase()}` : id;
  };
  // Friendly labels wrap cleanly on narrow screens and match staff records.
  // Full identifiers remain in every link/command and in exported documents.
  const recordRef = (value, fallback = '') => {
    const raw = String(value || '');
    const match = raw.match(
      /(?:^|-)([a-f0-9]{8})-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu
    );
    const prefix = raw.startsWith('org-')
      ? 'VER'
      : raw.startsWith('deal-')
        ? 'EX'
        : raw.startsWith('request-')
          ? 'REQ'
          : fallback;
    return match && prefix ? `${prefix}-${match[1].toUpperCase()}` : raw || '—';
  };
  const refCell = (value, fallback = '') =>
    `<span title="${esc(value)}">${esc(recordRef(value, fallback))}</span>`;
  const terminalDeals = new Set([
    'CANCELLED',
    'EXPIRED',
    'PROVIDER_DECLINED',
    'REFUNDED',
    'SETTLED',
    'ARCHIVED',
  ]);
  const activeDeal = deal => !terminalDeals.has(deal.status);
  const pendingMatch = deal =>
    !deal.restricted &&
    quoteCurrent(deal) &&
    ['OFFERED', 'PROVISIONALLY_ACCEPTED'].includes(deal.status);
  const dealActivity = deal =>
    deal.updatedAt || deal.statusHistory?.at(-1)?.at || deal.createdAt || '';
  const sortDeals = ds =>
    ds
      .map((deal, index) => ({ deal, index }))
      .sort(
        (a, b) =>
          String(dealActivity(b.deal)).localeCompare(String(dealActivity(a.deal))) ||
          b.index - a.index
      )
      .map(({ deal }) => deal);
  const actionLabels = {
    ACCEPT_TERMS: 'Review offer',
    CONSENT_INTRO: 'Review introduction',
    SIGN_CONTRACT: 'Sign contract',
    ACCEPT_QUOTE: 'Review final quote',
    SUBMIT_EVIDENCE: 'Submit transfer evidence',
  };
  const attention = deal => deal.actions?.find(action => Object.hasOwn(actionLabels, action));
  const actionable = (d, k) => Array.isArray(d?.actions) && d.actions.includes(k);
  const cmdButton = (d, k, label, cls = '', action = k) =>
    actionable(d, k) ? click(label, action, d.id, cls) : '';
  function landing() {
    return `<div class="hero"><section><div class="kicker">CHMM credit exchange</div><h1>Trade heat pump credits with confidence.</h1><p class="sub">Private matching for eligible manufacturers. Find verified counterparties, agree a price and complete the credit transfer securely.</p><div class="actions">${link('Request access', '#application', 'primary')}${link('How it works', '#fees')}</div></section>${panel(
      'Your transaction',
      `<ol class="road">${[
        ['Verify organisation', 'Company and scheme checks', 'shield'],
        ['Agree terms', 'Private offer and contract', 'match'],
        ['Secure payment', 'Independent escrow', 'lock'],
        ['Transfer and settle', 'Official M-CHMM transfer', 'document'],
      ]
        .map(
          ([title, description, stageIcon], index) =>
            `<li><span class="iconbox">${icon(stageIcon)}</span><div><strong>${index + 1}. ${title}</strong><small>${description}</small></div></li>`
        )
        .join('')}</ol>`,
      'From listing to settlement'
    )}</div><h2>What you can do</h2><div class="cards">${[
      [
        'request',
        'Request credits',
        'Tell us what you need and match privately with eligible sellers.',
      ],
      ['match', 'Offer credits', 'Find eligible buyers for transferable credits.'],
      [
        'shield',
        'Complete securely',
        'Every deal uses independent escrow and an official credit transfer.',
      ],
    ]
      .map(
        ([i, t, d]) =>
          `<section class="panel">${icon(i)}<h3>${t}</h3><p class="hint">${d}</p></section>`
      )
      .join(
        ''
      )}</div><p><b>Success fees: 2.5% buyer + 2.5% seller</b></p><p class="hint">Escrow is quoted separately. No marketplace success fee on an unsuccessful transaction.</p>`;
  }
  function calculation(halfUnits, price, escrow) {
    if (
      ![halfUnits, price, escrow].every(Number.isSafeInteger) ||
      halfUnits < 1 ||
      price < 1 ||
      escrow < 0
    ) {
      return '<p class="hint">Enter a valid quantity, price and escrow estimate.</p>';
    }
    const grossPence = (BigInt(halfUnits) * BigInt(price) + 1n) / 2n,
      fee = (grossPence + 20n) / 40n,
      total = grossPence + fee + BigInt(escrow);
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
      return '<p class="hint">Amount exceeds the quoting range.</p>';
    }
    return lines([
      ['Credit purchase value', money(Number(grossPence))],
      ['Buyer success fee', money(Number(fee))],
      ['Seller success fee', money(Number(fee))],
      ['Buyer funds (including escrow)', money(Number(total))],
      ['Seller receives', money(Number(grossPence - fee))],
      ['Total marketplace fees', money(Number(fee * 2n))],
    ]);
  }
  function calculator() {
    return `<details class="calc"><summary>Try a fee example</summary><div id="calculator" class="form"><div class="fields">${inputField('Credits', 'quantity', '1', 'number', 'min=".5" step=".5"')}${inputField('Price per credit (£)', 'price', '300.00', 'number', 'min=".01" step=".01"')}${inputField('Estimated escrow charge (£)', 'escrow', '5.98', 'number', 'min="0" step=".01"')}</div><div id="calc-result" aria-live="polite">${calculation(2, 30000, 598)}</div><p class="hint">Illustration only, before tax. Enter your own assumed price and escrow charge.</p></div></details>`;
  }
  function fees() {
    return `${head('How it works & fees', 'Clear terms at every stage of the transaction.')}<div class="split">${panel(
      'How a transaction works',
      list([
        ['Verify', 'Confirm organisation, eligibility and authorised staff.'],
        ['Match', 'Agree price and quantity privately. Confirm before sharing legal identities.'],
        ['Secure funds', 'An independent provider holds the buyer’s payment.'],
        ['Transfer', 'Both parties complete the official M-CHMM steps.'],
        ['Settle', 'The provider releases seller proceeds and marketplace success fees.'],
      ])
    )}${panel(
      'Marketplace fees',
      `${lines([
        ['Buyer', '2.5%'],
        ['Seller', '2.5%'],
      ])}<hr class="divider"><p class="hint">Payable only when the transaction completes. The independent escrow fee is quoted separately. Any applicable VAT must be confirmed before acceptance.</p>${calculator()}`
    )}</div>${panel('Who can use the exchange', `<div class="split even spaced">${list([['Eligible buyers', 'Verified scheme participants authorised to acquire statutory CHMM credits.']])}${list([['Eligible sellers', 'Verified participants and certificate holders authorised to transfer their credits.']])}</div>`, '', 'spaced')}<div class="actions spaced">${link('Request access', '#application', 'primary')}${link('Back to Exchange', '#landing')}</div>`;
  }
  function auth(type) {
    const reset = type === 'reset',
      mfa = type === 'mfa';
    return `<section class="auth-box"><h1>${reset ? 'Reset your password' : mfa ? 'Two-factor authentication' : 'Sign in to Exchange'}</h1><p class="muted">${reset ? 'Request a reset link through your NowTrades account.' : mfa ? 'Complete your account security challenge in NowTrades.' : 'Use your organisation’s NowTrades account.'}</p>${link(reset ? 'Request reset link' : mfa ? 'Continue to account security' : 'Continue to sign in', reset ? '/auth?redirect=%2Fexchange&reset=exchange' : mfa ? '/auth?redirect=%2Fexchange&reauth=exchange' : '/auth?redirect=%2Fexchange', 'primary block')}${reset || mfa ? link('Back to sign in', '/auth?redirect=%2Fexchange', 'block') : link('Forgot password?', '/auth?redirect=%2Fexchange&reset=exchange', 'block')}<hr class="divider"><h3>New manufacturer?</h3>${link(type === 'applicant-signin' ? 'Contact the access team' : 'Request verified access', type === 'applicant-signin' ? '/support' : '#application', 'block')}</section>`;
  }
  function access(c, kind) {
    const isBlocked = kind === 'restricted',
      pending = kind === 'pending',
      unavailable = kind === 'unavailable';
    const title = unavailable
      ? 'Workspace unavailable'
      : isBlocked
        ? 'Account under review'
        : pending
          ? 'Verification pending'
          : 'Verification required';
    if (pending) {
      return `<section class="auth-box"><div class="empty">${icon('clock')}<h1>Application received</h1><p><strong>Verification pending</strong></p><p>Your application is with the verification team. You cannot trade until the review is complete.</p>${c.w.organisationReview?.requestedEvidence ? notice(`Evidence requested: ${c.w.organisationReview.requestedEvidence}${c.w.organisationReview.responseDeadline ? ` · Due ${date(c.w.organisationReview.responseDeadline)}` : ''}`) : ''}${link('Contact verification team', '#support', 'primary block')}${click('Check status', 'refresh', '', 'block')}</div></section>`;
    }
    return (
      head(title, '', '', title) +
      panel(
        isBlocked ? 'Account review' : 'Verification & access',
        empty(
          isBlocked
            ? 'New trading is temporarily restricted'
            : pending
              ? 'Application received'
              : unavailable
                ? 'The workspace could not be opened'
                : 'Organisation verification is required',
          unavailable
            ? 'No private information is shown. Try again to reconnect.'
            : isBlocked
              ? 'Existing deal records and support remain accessible.'
              : pending
                ? 'Your organisation cannot trade until the review is complete.'
                : 'Only verified and eligible organisations can access private matches.',
          unavailable
            ? click('Try again', 'refresh', '', 'primary')
            : pending || isBlocked
              ? (isBlocked ? link('View outstanding deals', '#deals', 'primary block') : '') +
                link('Contact verification team', '#support', 'block')
              : link('Request verified access', '#application', 'primary'),
          'lock'
        ) +
          (c.w.organisationReview?.requestedEvidence
            ? notice(
                `Evidence requested: ${c.w.organisationReview.requestedEvidence}${c.w.organisationReview.responseDeadline ? ` · Due ${date(c.w.organisationReview.responseDeadline)}` : ''}`
              )
            : ''),
        '',
        'empty-state-panel'
      )
    );
  }
  function application(c, n) {
    const draft = c.draft || {};
    const fields =
      n === 1
        ? `<div class="fields">${inputField('Legal company name *', 'legalName', draft.legalName, 'text', 'required maxlength="150" autocomplete="organization"')}${inputField('Company registration number *', 'companyNumber', draft.companyNumber, 'text', 'required maxlength="20"')}${inputField('Country of registration *', 'country', draft.country || 'United Kingdom', 'text', 'required maxlength="60"')}${select(
            'CHMM role *',
            'eligibility',
            [
              ['participant', 'Scheme participant'],
              ['certificateHolder', 'Certificate holder'],
            ],
            draft.eligibility
          )}${inputField('Official M-CHMM registration ID *', 'registryId', draft.registryId, 'text', 'required maxlength="120"')}${inputField('Business contact email *', 'contactEmail', draft.contactEmail, 'email', 'required maxlength="254"')}${inputField('Authorised representative *', 'representative', draft.representative, 'text', 'required maxlength="120"')}${inputField('Job title *', 'jobTitle', draft.jobTitle, 'text', 'required maxlength="80"')}</div>${check('I am authorised to request access for this organisation.', 'authority', true, draft.authority)}`
        : n === 2
          ? `<p class="hint">Use a synthetic reference only. Do not submit identity documents, passwords or banking details.</p><div class="inset spaced"><h3>CHMM registration evidence</h3>${lines(
              [
                ['Scheme registration', draft.registryId || 'Not entered'],
                ['Eligibility', draft.eligibility || 'Awaiting details'],
              ]
            )}<h3>Company registration and authority</h3>${lines([
              ['Registration', draft.companyNumber || 'Not entered'],
              ['Representative', draft.representative || 'Not entered'],
            ])}<h3>Business contact validation</h3>${lines([
              ['Contact', draft.contactEmail || 'Not entered'],
              ['Status', 'Awaiting independent verification'],
            ])}</div>${upload('application')}${inputField('Sandbox evidence reference *', 'evidenceRef', draft.evidenceRef, 'text', 'required maxlength="140" pattern="[A-Za-z0-9][A-Za-z0-9_.:@/\\-]*"')}${check('The reference identifies sandbox eligibility evidence for this organisation.', 'evidenceChecked', true, draft.evidenceChecked)}`
          : lines([
              ['Legal name', draft.legalName],
              ['Registration', draft.companyNumber],
              ['Country of registration', draft.country],
              ['Registry ID', draft.registryId],
              ['Scheme role', draft.eligibility],
              ['Representative', draft.representative],
              ['Job title', draft.jobTitle],
              ['Contact', draft.contactEmail],
              ['Evidence', draft.evidenceRef],
            ]) +
            check(
              'I confirm these sandbox details are accurate and agree to their review.',
              'privacyConsent'
            );
    const ts = ['Company information', 'Eligibility evidence', 'Review your application'];
    return (
      head(
        ['Request verified access', 'Verify eligibility', 'Review your application'][n - 1],
        ['Organisation details', 'Scheme eligibility', 'Review and submit'][n - 1]
      ) +
      panel(
        ts[n - 1],
        form(
          `application-${n}`,
          fields,
          n === 3 ? 'Submit application' : 'Continue',
          '',
          (n > 1 ? link('Back', n === 2 ? '#application' : '#evidence') : '') +
            (n < 3 ? click('Save draft', 'save-draft') : '') +
            (c.w.applicationDraft ? click('Discard draft', 'discard-draft', '', 'danger') : '')
        ),
        `Step ${n} of 3`
      )
    );
  }
  function quoteBox(q = {}, detail = '', side = 'buyer') {
    return `<div class="total-box"><strong>${units(q.quantityHalfUnits)} credits</strong><small>${money(q.unitPricePence)} each<br>Asking price</small></div>${lines(
      [
        ['Credit purchase value', money(q.grossPence)],
        ['Buyer marketplace fee (2.5%)', money(q.buyerFeePence)],
        ['Independent escrow estimate', money(q.escrowFeePence)],
      ]
    )}<div class="sum"><span>${side === 'seller' ? 'Buyer total to fund' : 'Your total to fund'}</span><strong>${money(q.buyerTotalPence)}</strong></div><p class="fine">Sandbox estimate; final escrow charges and VAT are unconfirmed.</p><div class="inset">${lines(
      [
        ['Seller marketplace fee (2.5%)', money(q.sellerFeePence)],
        ['Seller receives on settlement', money(q.sellerNetPence)],
      ]
    )}</div>${detail}`;
  }
  function dealList(context, deals, title = 'Recent deals') {
    const full = title === 'All deals';
    const held = ['DISPUTED', 'COMPLIANCE_HOLD', 'RECONCILIATION_REQUIRED', 'REFUND_PENDING'];
    const summary = full
      ? `<div class="stats">${metric('Active deals', deals.filter(activeDeal).length, 'Owned transactions', 'deal')}${metric('On hold', deals.filter(deal => held.includes(deal.status)).length, 'Requires independent review', 'lock')}${metric('Settled', deals.filter(deal => ['SETTLED', 'ARCHIVED'].includes(deal.status)).length, 'Reconciled settlements', 'check')}</div>`
      : '';
    return (
      summary +
      panel(
        title,
        deals.length
          ? table(
              ['Deal', 'Side', 'Credits', ...(full ? ['Gross value'] : []), 'Status', ''],
              (full ? sortDeals(deals) : sortDeals(deals).slice(0, 5)).map(deal => [
                esc(pRef(deal)),
                esc(status(deal.side)),
                units(deal.quote?.quantityHalfUnits ?? deal.quantityHalfUnits),
                ...(full ? [money(deal.quote?.grossPence)] : []),
                badge(deal.status),
                link('View deal', href('deal', deal.id), 'tiny'),
              ])
            )
          : empty(
              'No deals yet',
              'Matched deals will appear here.',
              link('View requests', '#requests'),
              'deal'
            )
      )
    );
  }
  function overview(c) {
    const workspace = c.w,
      ds = workspace.deals;
    return `${head('Exchange overview', workspace.organisation?.legalName || 'Your workspace', buyActs(c), 'Overview')}<div class="stats">${metric('Open requests', workspace.orders.filter(o => orderStatus(o) === 'OPEN').length, 'Live buying or selling', 'request')}${metric('Active deals', ds.filter(activeDeal).length, 'Private transactions', 'deal')}${metric('Upcoming deadline', c.deadline, 'Official transfer window', 'calendar')}</div><div class="split">${panel('Actions requiring attention', ds.some(attention) ? list(sortDeals(ds.filter(attention)).map(d => [pRef(d), actionLabels[attention(d)]])) + link('Review deals', '#deals') : empty('You’re up to date', 'New actions for your organisation will appear here.', '', 'check'))}${panel(
      'Scheme deadlines',
      `${lines([
        ['Scheme year', c.year],
        ['Transfer window closes', c.deadline],
      ])}<hr class="divider"><p class="hint">Your organisation is responsible for its official scheme submissions.</p>`
    )}</div><div class="spaced">${dealList(c, ds)}</div>`;
  }
  function savedOffers(c) {
    const saved = c.w.deals.filter(d => !d.restricted && c.w.savedOfferIds.includes(d.id));
    return `${
      head(
        'Saved offers',
        'Review saved private matches for your organisation.',
        '',
        'Find matches'
      ) +
      panel(
        'Saved private matches',
        saved.length
          ? table(
              [
                'Private counterparty',
                'Scheme year',
                'Quantity',
                'Price / credit',
                'Status',
                'Action',
              ],
              saved.map(d => [
                esc((d.side === 'buyer' ? 'Seller #' : 'Buyer #') + pRef(d)),
                esc(d.schemeYear),
                units(d.quantityHalfUnits ?? d.quote?.quantityHalfUnits),
                money(d.quote?.unitPricePence),
                badge(d.status),
                `${link('Review', href('deal', d.id), 'tiny')} ${click('Remove', 'unsave', d.id, 'tiny')}`,
              ])
            )
          : empty(
              'No saved offers',
              'Save a private offer from its detail page.',
              link('Find matches', '#matches'),
              'save'
            )
      )
    }<div class="actions spaced">${link('Find matches', '#matches')}</div>`;
  }
  function matchSideTabs(ds, seller) {
    if (!ds.some(deal => deal.side === 'buyer') || !ds.some(deal => deal.side === 'seller')) {
      return '';
    }
    const buyerMatch = ds.find(deal => deal.side === 'buyer'),
      sellerMatch = ds.find(deal => deal.side === 'seller');
    return `<nav class="tabs" aria-label="Match side"><a class="${seller ? '' : 'on'}" href="${href('matches', buyerMatch.id)}" ${seller ? '' : 'aria-current="page"'}>Buying matches</a><a class="${seller ? 'on' : ''}" href="${href('matches', sellerMatch.id)}" ${seller ? 'aria-current="page"' : ''}>Selling matches</a><a href="#saved">Saved offers</a></nav>`;
  }
  function sellerMatches(ds, selected, allMatches) {
    const quotation = selected?.quote || {};
    return `${head('Buyer requests', 'Private matches for your selling offers.', '', 'Find matches')}${matchSideTabs(allMatches, true) || `<div class="actions">${link('Saved offers', '#saved')}</div>`}<div class="split">${panel('Matched buyers', ds.length ? ds.map(d => `<article class="offer spaced ${d === selected ? 'selected' : ''}"><div class="icon-title"><span class="iconbox">${icon('lock')}</span><div><h3>Buyer #${esc(pRef(d))}</h3><p class="fine">Verified scheme participant · ${esc(d.schemeYear)}</p></div></div><div class="offer-amounts"><div><small>Quantity</small><strong>${units(d.quote?.quantityHalfUnits)}</strong></div><div><small>Proposed price</small><strong>${money(d.quote?.unitPricePence)}</strong></div>${link('Review offer', href('matches', d.id), 'tiny')}</div></article>`).join('') : empty('No private buyers yet', 'Compatible verified buyer requests appear here.', link('My offers', '#requests'), 'match'))}${panel(
      'Buyer offer preview',
      selected
        ? `<div class="total-box"><h3>Buyer #${esc(pRef(selected))}</h3></div>${lines([
            ['Credit sale consideration', money(quotation.grossPence)],
            ['Seller fee (2.5%)', money(quotation.sellerFeePence)],
          ])}<div class="sum"><span>Your net proceeds</span><strong>${money(quotation.sellerNetPence)}</strong></div><p class="hint spaced">Independent escrow is mandatory. The buyer pays the external escrow charge.</p><div class="spaced">${link('Review private offer', href('deal', selected.id), 'primary block')}${cmdButton(selected, 'COUNTER', 'Make counteroffer', 'block', 'counter')}</div>`
        : empty('No buyer selected', 'Select an available buyer match.', '', 'lock')
    )}</div>`;
  }
  function emptyMatches(context, seller) {
    return (
      head(
        seller ? 'Find buyers for your credits.' : 'Find the credits you need.',
        'Private matched offers for your current request.',
        buyActs(context),
        'Find matches'
      ) +
      panel(
        'Private matches',
        empty(
          'No matching offers yet',
          'When an eligible private match becomes available, it will appear here.',
          link(
            `Manage ${seller ? 'selling offers' : 'buying requests'}`,
            '#requests',
            'primary block'
          ),
          'match'
        ),
        '',
        'empty-state-panel'
      )
    );
  }
  function matches(c, route, id) {
    if (route === 'saved') {
      return savedOffers(c);
    }
    const workspace = c.w,
      onlySaved = route === 'saved',
      ds = workspace.deals.filter(pendingMatch),
      selected = ds.find(d => String(d.id) === String(id)) || ds[0],
      request = workspace.orders.find(o => o.side === 'buy' && orderStatus(o) === 'OPEN');
    const seller =
      selected?.side === 'seller' ||
      (!selected && workspace.organisation?.eligibility === 'certificateHolder');
    if (!selected) {
      return emptyMatches(c, seller);
    }
    if (seller) {
      return sellerMatches(
        ds.filter(d => d.side === 'seller'),
        selected,
        ds
      );
    }
    const title = onlySaved
      ? 'Saved private offers'
      : seller
        ? 'Find buyers for your credits.'
        : 'Find the credits you need.';
    const cards = ds
      .filter(deal => deal.side === 'buyer')
      .map(d => {
        const quotation = d.quote || {},
          sel = d === selected;
        return `<article class="offer ${sel ? 'selected' : ''}"><div class="row"><span class="iconbox ${sel ? 'amber' : ''}">${icon('lock')}</span><div><h3>${d.side === 'seller' ? 'Buyer' : 'Seller'} #${esc(pRef(d))}</h3><p class="fine">Anonymous manufacturer · CHMM ${esc(d.schemeYear || c.year)}</p></div><span class="who">${icon('shield')}Verified ${d.side === 'seller' ? 'buyer' : 'seller'}</span></div><div class="offer-amounts"><div><small>Offered quantity</small><strong>${units(quotation.quantityHalfUnits ?? d.quantityHalfUnits)}</strong></div><div><small>Asking price / credit</small><strong>${money(quotation.unitPricePence)}</strong></div><div><small>Minimum lot</small><strong>${units(d.minLotHalfUnits)}</strong></div>${link(sel ? 'Selected' : 'Review offer', href(route, d.id), 'tiny')}</div></article>`;
      })
      .join('');
    return `${head(title, 'Private, verified CHMM matching for eligible manufacturers.', buyActs(c), 'Find matches')}${matchSideTabs(ds, false)}<div class="stats">${metric('Your scheme year', c.year.replace('/', ' / '), 'CHMM credits', 'calendar')}${metric(request ? 'Your buy request' : 'Your open requests', request ? `${units(request.remainingHalfUnits ?? request.quantityHalfUnits)} credits` : workspace.orders.filter(o => orderStatus(o) === 'OPEN').length, request ? 'Private buying request' : 'Private matching', 'request')}${metric('Transfer deadline', c.deadline, 'Official scheme window', 'clock')}</div><div class="split">${panel('Private matches', `<div class="tabs"><a class="${!onlySaved ? 'on' : ''}" href="${href('matches', selected?.id)}">Matching offers <span class="count">${ds.filter(deal => deal.side === 'buyer').length}</span></a><a href="#requests">My ${seller ? 'selling' : 'buying'} requests</a><a class="${onlySaved ? 'on' : ''}" href="#saved">Saved</a></div>${cards || empty(onlySaved ? 'No saved offers' : 'No private matches yet', onlySaved ? 'Save a private offer from its detail page.' : 'When a compatible private offer is matched to your request, it will appear here.', link(onlySaved ? 'Find matches' : 'View my requests', onlySaved ? '#matches' : '#requests'), 'match')}`, `Offers matched to your ${seller ? 'selling' : 'buying'} request.`)}<section class="panel"><div class="panel-title"><h2>Deal preview</h2>${selected ? badge(selected.status) : ''}</div>${selected ? `<p class="hint">Private offer #${esc(pRef(selected))} · ${esc(selected.schemeYear)}</p>${quoteBox(selected.quote, link('Review and accept offer', href('deal', selected.id), 'primary block') + cmdButton(selected, 'COUNTER', 'Make a private counteroffer', 'block', 'counter'))}` : empty('No offer selected', 'Choose a private match to review its terms.', '', 'lock')}</section></div>${journey(1)}`;
  }
  function orders(c, filter = 'all') {
    const requestFilters = c.orderFilters || {};
    const rows = c.w.orders.filter(
      o =>
        (filter === 'all' || !['buy', 'sell'].includes(filter) || o.side === filter) &&
        (!requestFilters.status || orderStatus(o) === requestFilters.status) &&
        (!requestFilters.year || o.schemeYear === requestFilters.year)
    );
    const tabs = `<div class="tabs">${[
      ['all', 'All requests'],
      ['buy', 'Buying'],
      ['sell', 'Selling'],
    ]
      .map(
        ([r, l]) =>
          `<a class="${(filter || 'all') === r ? 'on' : ''}" href="${href('requests', r)}">${l}</a>`
      )
      .join('')}</div>`;
    const filters = `<div id="order-filters" class="fields">${select('Filter scheme year', 'year', [['', 'All scheme years'], ...[...new Set(c.w.orders.map(o => o.schemeYear))].map(y => [y, y])], requestFilters.year || '')}${select('Filter status', 'status', [['', 'All statuses'], ...[...new Set(c.w.orders.map(orderStatus))].map(v => [v, status(v)])], requestFilters.status || '')}</div>`;
    return (
      head(
        'My requests',
        'Manage your private buying requests and selling offers.',
        buyActs(c),
        'My requests'
      ) +
      panel(
        'Buying and selling requests',
        tabs +
          filters +
          (rows.length
            ? table(
                ['Reference', 'Type', 'Scheme year', 'Quantity', 'Price / credit', 'Status', ''],
                rows.map(o => [
                  refCell(o.id),
                  esc(status(o.side)),
                  esc(o.schemeYear),
                  units(o.quantityHalfUnits),
                  money(o.unitPricePence),
                  badge(orderStatus(o)),
                  link('Manage', href('order', o.id), 'tiny'),
                ])
              )
            : empty(
                c.w.orders.length ? 'No requests match these filters' : 'No requests yet',
                c.w.orders.length
                  ? 'Try another status, scheme year or request type.'
                  : 'Create a buying request or offer verified credits to start matching.',
                buyActs(c),
                'request'
              ))
      )
    );
  }
  function orderForm(c, side, o) {
    const edit = Boolean(o);
    const isBuy = side === 'buy';
    const label = edit
      ? `Edit ${isBuy ? 'buying request' : 'selling offer'}`
      : isBuy
        ? 'Request credits'
        : 'Offer credits';
    return `${head(label, isBuy ? 'Create a private request. Only eligible matching sellers can receive it.' : 'Offer verified credits privately to eligible buyers.', '', 'My requests')}<div class="split">${panel(isBuy ? 'Buying request' : 'Selling offer', form(edit ? 'edit-order' : 'create-order', `<input type="hidden" name="side" value="${isBuy ? 'buy' : 'sell'}"><div class="fields">${select('Scheme year *', 'schemeYear', [[c.year, c.year]], o?.schemeYear)}${inputField('Credit quantity *', 'quantity', o ? o.quantityHalfUnits / 2 : '', 'number', 'required step=".5" min=".5" max="10000000"')}${inputField('Minimum lot *', 'minimum', o?.minLotHalfUnits ? o.minLotHalfUnits / 2 : 0.5, 'number', 'required step=".5" min=".5" max="10000000"')}${inputField(isBuy ? 'Maximum price / credit (£) (optional)' : 'Asking price / credit (£) *', 'price', Number.isSafeInteger(o?.unitPricePence) ? (o.unitPricePence / 100).toFixed(2) : '', 'number', isBuy ? 'step=".01" min=".01" max="10000000"' : 'required step=".01" min=".01" max="10000000"')}${inputField('Offer valid until (optional)', 'expiry', londonDate(o?.expiresAt), 'date')}</div>${check(isBuy ? 'I confirm that my organisation is an eligible CHMM participant.' : 'I confirm that these credits are eligible and available.', 'confirmed')}`, edit ? 'Save changes' : isBuy ? 'Create request' : 'Create offer', o?.id || '', link('Cancel', '#requests')), 'Enter the terms for private matching.')}${panel('Fee estimate', `<div id="estimate">${estimate(0, 0, side)}</div>`, 'At 2.5% per side')}</div>`;
  }
  function estimate(q, p, side) {
    if (!Number.isSafeInteger(q) || !Number.isSafeInteger(p) || q <= 0 || p <= 0) {
      return side === 'buy' && q > 0 && p === null
        ? '<p class="hint spaced">No maximum price set. Your final price and fee will be shown before you approve a private offer.</p>'
        : '<p class="hint spaced">Enter the quantity and price per credit to see your marketplace fee.</p>';
    }
    const grossPence = (BigInt(q) * BigInt(p) + 1n) / 2n,
      fee = (grossPence + 20n) / 40n;
    if (grossPence + fee > BigInt(Number.MAX_SAFE_INTEGER)) {
      return '<p class="hint">Amount exceeds the quoting range.</p>';
    }
    return `${lines([
      ['Credit value', money(Number(grossPence))],
      [`${side === 'sell' ? 'Seller' : 'Buyer'} success fee (2.5%)`, money(Number(fee))],
      [
        side === 'sell' ? 'Seller proceeds before tax' : 'Subtotal before escrow / tax',
        money(Number(side === 'sell' ? grossPence - fee : grossPence + fee)),
      ],
      ['Independent escrow', 'Quoted per deal'],
    ])}<hr class="divider"><p class="hint">Illustrative only. Final charges are shown before both sides accept.</p>`;
  }
  function order(c, o) {
    if (!o) {
      return missing('Request');
    }
    const withdrawable = canOriginate(c) && o.status === 'OPEN' && !o.reservedHalfUnits;
    const edit =
      withdrawable && orderStatus(o) === 'OPEN' && o.remainingHalfUnits === o.quantityHalfUnits;
    const matchedDeals = c.w.deals.filter(d => d.ownOrderId === o.id && !d.restricted);
    if (o.side === 'sell') {
      return `${head(`Selling offer ${recordRef(o.id)}`, `${units(o.quantityHalfUnits)} credits · ${o.schemeYear}`, (edit ? link('Edit offer', href('edit', o.id), 'primary') : '') + (withdrawable ? click('Withdraw', 'withdraw', o.id) : ''), 'My requests')}<div class="stats">${metric('Offered', `${units(o.remainingHalfUnits)} credits`, 'Remaining quantity', 'request')}${metric('Reserved', `${units(o.reservedHalfUnits)} credits`, 'Pending transactions', 'lock')}${metric('Ask per credit', money(o.unitPricePence), 'Independently set', 'credit')}</div><div class="split">${panel(
        'Matched buying requests',
        matchedDeals.length
          ? table(
              ['Buyer ref', 'Quantity', 'Offer price', 'Status', ''],
              matchedDeals.map(d => [
                esc(`Buyer #${pRef(d)}`),
                units(d.quote?.quantityHalfUnits),
                money(d.quote?.unitPricePence),
                badge(d.status),
                link('Review', href('deal', d.id), 'tiny'),
              ])
            )
          : empty(
              'No buyers matched yet',
              'Private buyers matched to this offer will appear here.',
              link('View private matches', '#matches'),
              'match'
            )
      )}${panel(
        'Offer details',
        lines([
          ['Scheme year', o.schemeYear],
          ['Offer expires', date(o.expiresAt)],
          ['Minimum lot', units(o.minLotHalfUnits)],
          ['Eligibility status', status(c.w.organisation?.status)],
          ['Offer status', status(orderStatus(o))],
        ])
      )}</div>`;
    }
    return `${head('Buying request', recordRef(o.id), '', 'My requests')}<div class="split">${panel(
      'Request terms',
      `${lines([
        ['Scheme year', o.schemeYear],
        ['Quantity', units(o.quantityHalfUnits)],
        ['Available', units(o.availableHalfUnits ?? 0)],
        ['Minimum lot', units(o.minLotHalfUnits)],
        ['Price / credit', money(o.unitPricePence)],
        ['Offer validity', date(o.expiresAt)],
        ['Status', status(orderStatus(o))],
      ])}<div class="actions spaced">${edit ? link('Edit terms', href('edit', o.id), 'primary') : ''}${withdrawable ? click('Withdraw', 'withdraw', o.id) : ''}${link('Back to requests', '#requests')}</div>`
    )}${panel(
      'Private matches',
      matchedDeals.length
        ? table(
            ['Seller ref', 'Quantity', 'Offer price', 'Status', ''],
            matchedDeals.map(deal => [
              esc(`Seller #${pRef(deal)}`),
              units(deal.quote?.quantityHalfUnits),
              money(deal.quote?.unitPricePence),
              badge(deal.status),
              link('Review', href('deal', deal.id), 'tiny'),
            ])
          ) + link('Find matches', '#matches', 'spaced')
        : empty(
            'No sellers matched yet',
            'Private offers matched to this request will appear here.',
            link('Find matches', '#matches'),
            'match'
          )
    )}</div>`;
  }
  function missing(which) {
    return (
      head(`${which} unavailable`, '', '', 'My workspace') +
      panel(
        'Private workspace',
        empty(
          'No accessible record',
          'This item is not available to your organisation.',
          link('Back to overview', '#overview'),
          'lock'
        )
      )
    );
  }
  const phases = {
    OFFERED: [
      'Private offer',
      'Review the terms before accepting or negotiating.',
      'Offer details',
      1,
    ],
    PROVISIONALLY_ACCEPTED: [
      'Introduction consent',
      'Both organisations must agree before legal identities are disclosed.',
      'Introduction terms',
      1,
    ],
    IDENTITY_REVEALED: [
      'Private identity disclosure',
      'Both organisations have consented to the introduction.',
      'Counterparties',
      1,
    ],
    CONTRACT_SIGNED: [
      'Final checkout & fees',
      'Review the exact quote before the independent escrow stage.',
      'Final quote',
      2,
    ],
    ESCROW_READY: [
      'Independent escrow',
      'Both parties have approved this version of the quote.',
      'Escrow handoff',
      2,
    ],
    ESCROW_PROPOSED: [
      'Escrow onboarding',
      'The independent provider has not yet confirmed this proposal.',
      'Provider proposal',
      2,
    ],
    FUNDING_PENDING: [
      'Awaiting protected funds',
      'Do not transfer credits while funding is pending.',
      'Funding status',
      2,
    ],
    FUNDED_PROTECTED: [
      'Protected funds & credit recheck',
      'A fresh credit balance check is required before transfer.',
      'Credit recheck',
      2,
    ],
    CREDITS_REVERIFIED: [
      'Official transfer instructions',
      'Record both parties’ matching official M-CHMM evidence.',
      'Transfer checklist',
      3,
    ],
    TRANSFER_PENDING: [
      'Official transfer verification',
      'The transfer requires two-sided evidence and independent review.',
      'Evidence status',
      3,
    ],
    OFFICIAL_TRANSFER_CONFIRMED: [
      'Transfer confirmed',
      'Independent provider release is still pending.',
      'Release status',
      4,
    ],
    RELEASE_PENDING: [
      'Settlement pending',
      'The provider has not confirmed the final payment split.',
      'Payment status',
      4,
    ],
    SELLER_PAID: [
      'Seller payout recorded',
      'Marketplace commission and provider charges must still reconcile.',
      'Settlement reconciliation',
      4,
    ],
    SETTLED: [
      'Transaction settled',
      'Settlement has been reconciled against the agreed quote.',
      'Settlement receipt',
      5,
    ],
    ARCHIVED: ['Archived transaction', 'Read-only transaction record.', 'Settlement receipt', 5],
    CANCELLED: ['Transaction cancelled', 'No marketplace success fees are due.', 'Cancellation', 1],
    EXPIRED: ['Offer expired', 'This offer can no longer be accepted.', 'Offer validity', 1],
    PROVIDER_DECLINED: [
      'Escrow provider declined',
      'Do not transfer credits or send payment.',
      'Provider decision',
      2,
    ],
    REFUND_PENDING: [
      'Refund pending',
      'The provider has not confirmed the final refund.',
      'Refund status',
      2,
    ],
    REFUNDED: ['Refund completed', 'No marketplace success fees are due.', 'Refund receipt', 2],
    DISPUTED: [
      'Disputed deal on hold',
      'The transaction is paused while the dispute is reviewed.',
      'Dispute record',
      2,
    ],
    COMPLIANCE_HOLD: [
      'Deal under review',
      'Further evidence is required before this deal can progress.',
      'Review status',
      2,
    ],
    RECONCILIATION_REQUIRED: [
      'Transaction reconciliation required',
      'An official or provider record requires reconciliation. Do not proceed.',
      'Reconciliation required',
      2,
    ],
  };
  function approvals(flags) {
    return lines([
      ['Buyer', flags?.buyer ? 'Confirmed' : 'Not yet confirmed'],
      ['Seller', flags?.seller ? 'Confirmed' : 'Not yet confirmed'],
    ]);
  }
  function identities(deal) {
    if (!deal.identities) {
      return '<p class="hint spaced">Identities are not disclosed until both sides consent.</p>';
    }
    return `<div class="identity-cards fields">${['buyer', 'seller']
      .map(side => {
        const organisation = deal.identities[side];
        return `<section class="inset"><h3>${esc(side === 'buyer' ? 'Buyer organisation' : 'Seller organisation')}</h3><p><strong>${esc(organisation?.legalName || 'Not disclosed')}</strong></p>${lines([['Registry reference', organisation?.registryId || 'Not disclosed']])}<span class="badge good">Verified at introduction · identity disclosed by consent</span></section>`;
      })
      .join('')}</div>`;
  }
  function evidenceForm(d) {
    return form(
      'registry',
      `${upload('transfer')}<div class="fields">${inputField('Official transfer reference *', 'registryReference', '', 'text', 'required maxlength="140"')}${inputField('Synthetic evidence reference *', 'evidenceRef', '', 'text', 'required maxlength="140"')}${inputField('Credits transferred *', 'quantity', '', 'number', 'required min=".5" step=".5"')}${inputField('Scheme year *', 'schemeYear', d.schemeYear, 'text', 'required maxlength="12"')}${inputField('Seller registry ID *', 'sellerRegistryId', '', 'text', 'required maxlength="120"')}${inputField('Buyer registry ID *', 'buyerRegistryId', '', 'text', 'required maxlength="120"')}</div>${check('This is a synthetic transfer record. No real transfer has been made.', 'confirmed')}`,
      'Submit evidence',
      d.id,
      link('Back', href('deal', d.id))
    );
  }
  function contractClause(title, content) {
    return `<section class="agreement-clause"><h4>${esc(title)}</h4><p class="copy">${esc(content)}</p></section>`;
  }
  function contractRecordDetails(deal, quotation) {
    return `<details class="agreement-terms"><summary class="btn">View all terms and fingerprint</summary><div class="spaced">${lines(
      [
        ['Document template', deal.contract?.template || 'Not issued'],
        ['Contract version', String(deal.termsVersion)],
        ['Buyer registry ID', deal.identities?.buyer?.registryId || 'Not disclosed'],
        ['Seller registry ID', deal.identities?.seller?.registryId || 'Not disclosed'],
        ['Credit value', money(quotation.grossPence)],
        ['Buyer success fee', money(quotation.buyerFeePence)],
        ['Seller success fee', money(quotation.sellerFeePence)],
        ['Independent escrow estimate', money(quotation.escrowFeePence)],
        ['Buyer funding before tax', money(quotation.buyerTotalPence)],
        ['Seller proceeds before tax', money(quotation.sellerNetPence)],
        ['Quote expires', date(quotation.expiresAt)],
        ['Tax', 'Excluded and unconfirmed'],
      ]
    )}${info('Document fingerprint', deal.contract?.documentHash || 'Not issued')}</div></details>`;
  }
  function contract(deal, records) {
    const quotation = deal.quote || {};
    const issued = (deal.statusHistory || []).find(
      event => event.status === 'IDENTITY_REVEALED'
    )?.at;
    const document = records.find(
      record =>
        record.kind === 'contract' && (record.resourceId === deal.id || record.dealId === deal.id)
    );
    const buyer = deal.identities?.buyer?.legalName || 'Buyer identity not disclosed';
    const seller = deal.identities?.seller?.legalName || 'Seller identity not disclosed';
    const download = document
      ? `<a class="btn" href="/api/exchange/v1/documents/${enc(document.id)}" download>Download agreement</a>`
      : '';
    return `<p class="hint">Version ${esc(deal.termsVersion)} · ${esc(date(issued))}</p><article class="inset agreement-sheet"><h3>CHMM CREDIT TRANSFER AGREEMENT</h3><p class="hint">Non-binding sandbox agreement. No credits or money are transferred.</p><hr class="divider">${contractClause('1. Parties', `${buyer} (buyer) and ${seller} (seller).`)}${contractClause('2. Credit quantity and price', `${units(quotation.quantityHalfUnits)} CHMM credits for ${money(quotation.unitPricePence)} each; gross ${money(quotation.grossPence)}. Scheme year ${deal.schemeYear}.`)}${contractClause('3. Independent escrow', `The buyer funds the agreed consideration, buyer fee and escrow charge in the simulated independent escrow. Total before tax: ${money(quotation.buyerTotalPence)}.`)}${contractClause('4. Official transfer', 'Both parties independently record their M-CHMM notifications; full verified receipt is required before release. Do not make a real transfer in this sandbox.')}${contractClause('5. Success fees and disputes', `Each party pays 2.5% only on successful settlement. Seller proceeds before tax: ${money(quotation.sellerNetPence)}. Disputed or mismatched records are held for independent review.`)}</article><div class="actions spaced">${download}</div>${contractRecordDetails(deal, quotation)}`;
  }
  function contractApprovalSidebar(deal) {
    const canSign = actionable(deal, 'SIGN_CONTRACT');
    return panel(
      'Approvals',
      `<div class="agreement-approval">${['Buyer', 'Seller']
        .map(partyName => {
          const signed = Boolean(deal.contractSigned?.[partyName.toLowerCase()]);
          return `<p><span class="badge ${signed ? 'good' : 'warm'}">${partyName} ${signed ? 'signed' : 'approval pending'}</span></p>`;
        })
        .join(
          ''
        )}</div><p class="copy spaced">Each organisation’s independently authorised signatory must review and approve this exact non-binding sandbox version and fees.</p>${canSign ? cmdButton(deal, 'SIGN_CONTRACT', 'Sign sandbox agreement', 'primary block spaced', 'sign') : '<p class="hint spaced">Awaiting an independent signatory with approval authority.</p>'}<p class="hint spaced">Signing records your acceptance of this version and its server-recorded document fingerprint. It does not move credits or funds.</p>`
    );
  }
  function stoppedOrEvidenceAside(deal, mode, dealStatus, quotation, docList) {
    if (
      ['CANCELLED', 'EXPIRED', 'PROVIDER_DECLINED', 'REFUND_PENDING', 'REFUNDED'].includes(
        dealStatus
      )
    ) {
      return panel(
        'Next steps',
        `${lines([
          ['Marketplace success fees', '£0.00'],
          ['New payment required', 'No'],
        ])}<p class="hint spaced">${dealStatus === 'REFUND_PENDING' ? 'Final refund and any external charge will be recorded only when confirmed by the independent provider.' : dealStatus === 'REFUNDED' ? 'The recorded refund is final for this sandbox transaction. No further action is required.' : 'No credits or payment should be sent under these terms.'}</p>${link('Help & support', '#support', 'spaced')}`
      );
    }
    if (['DISPUTED', 'COMPLIANCE_HOLD', 'RECONCILIATION_REQUIRED'].includes(dealStatus)) {
      return panel(
        dealStatus === 'DISPUTED' ? 'Resolution process' : 'Transaction hold',
        notice('Do not send money or transfer credits.') +
          list([
            ['Payment and release', 'Paused pending independent review.'],
            ['Marketplace success fee', 'Not earned.'],
            ['Next step', 'Supply the requested evidence through the case team.'],
          ]) +
          link('Contact case team', '#support', 'spaced')
      );
    }
    if (['SETTLED', 'ARCHIVED'].includes(dealStatus)) {
      return panel(
        deal.side === 'seller' ? 'Sale record' : 'Transaction record',
        lines([
          ['Official transfer', 'Confirmed'],
          [
            'Settlement reference',
            deal.settlement?.remittanceRef || deal.escrow?.reference || 'Not recorded',
          ],
          ['Quantity', `${units(quotation.quantityHalfUnits)} credits`],
        ]) + docList
      );
    }
    if (mode === 'balance' || mode === 'evidence-upload') {
      return panel(
        'Evidence policy',
        list([
          [
            'Synthetic evidence only',
            'Use the supplied sample file or an existing scoped document reference.',
          ],
          [
            'Private handling',
            'Only authorised parties and verification staff may access applicable records.',
          ],
          ['Independent review', 'Uploading evidence does not confirm an official transfer.'],
        ])
      );
    }
    return null;
  }
  function approvalAside(deal, mode, dealStatus, quotation) {
    if (dealStatus === 'IDENTITY_REVEALED' && mode === 'contract') {
      return contractApprovalSidebar(deal);
    }
    if (dealStatus === 'IDENTITY_REVEALED') {
      return panel(
        'Next steps',
        list([
          ['Review identities', 'Check the disclosed legal names and registry identifiers.'],
          ['Review the contract', 'Only sign if the counterparty and terms match.'],
        ]) + link('Review contract', href('contract', deal.id), 'primary block spaced')
      );
    }
    if (dealStatus === 'CONTRACT_SIGNED') {
      return panel(
        'Final approvals',
        approvals(deal.quoteAccepted) +
          lines([['Quote expires', date(quotation.expiresAt)]]) +
          cmdButton(deal, 'ACCEPT_QUOTE', 'Review final quote', 'primary block spaced', 'quote')
      );
    }
    if (dealStatus === 'FUNDING_PENDING' || dealStatus === 'FUNDED_PROTECTED') {
      return panel(
        'Transaction checklist',
        `<div class="funding-checklist">${[
          ['Contract signed', 'Both parties approved.', true],
          [
            'Payment proposed',
            'Independent sandbox proposal recorded.',
            Boolean(deal.escrow?.reference),
          ],
          [
            'Funds protected',
            dealStatus === 'FUNDED_PROTECTED'
              ? 'Confirmed by the provider.'
              : 'Pending independent confirmation.',
            dealStatus === 'FUNDED_PROTECTED',
          ],
          ['Transfer credits', 'Wait for verified balance and registry checks.', false],
        ]
          .map(
            ([label, description, done]) =>
              `<div class="road"><span class="iconbox">${icon(done ? 'check' : 'lock')}</span><div><strong>${esc(label)}</strong><small>${esc(description)}</small></div></div>`
          )
          .join('')}</div>`
      );
    }
    return null;
  }
  function transferAside(deal, dealStatus) {
    if (
      [
        'CREDITS_REVERIFIED',
        'TRANSFER_PENDING',
        'OFFICIAL_TRANSFER_CONFIRMED',
        'RELEASE_PENDING',
        'SELLER_PAID',
      ].includes(dealStatus)
    ) {
      return panel(
        'Transfer status',
        lines([
          ['Funds protected', deal.escrow?.protectedAt ? 'Confirmed' : 'Not confirmed'],
          ['Seller notification', deal.evidence?.seller ? 'Received' : 'Pending'],
          ['Buyer notification', deal.evidence?.buyer ? 'Received' : 'Pending'],
          ['Independent reviews', String(deal.reviewCount || 0)],
          ['Provider release', status(deal.escrow?.status || 'Pending')],
        ])
      );
    }
    return null;
  }
  function settlementAside(deal, mode, atts, docs) {
    const dealStatus = deal.status,
      quotation = deal.quote || {},
      docList = docs.length
        ? `<ul class="section-list">${docs.map(doc => `<li><strong>${esc(doc.title || doc.kind)}</strong> ${docLink(doc)}</li>`).join('')}</ul>`
        : '<p class="hint spaced">No final documents have been issued.</p>';
    return (
      stoppedOrEvidenceAside(deal, mode, dealStatus, quotation, docList) ||
      approvalAside(deal, mode, dealStatus, quotation) ||
      transferAside(deal, dealStatus) ||
      panel(
        'Deal summary',
        quoteBox(quotation, atts, deal.side),
        `Private offer ${pRef(deal)} · ${deal.schemeYear}`
      )
    );
  }
  function modeDealDetails({ c: context, d: deal, mode, s: dealStatus, id: dealId }) {
    let body = '',
      title = null,
      section = null;
    if (mode === 'contract' && deal.contract) {
      title = 'Review credit transfer agreement';
      section = 'Credit transfer agreement';
      body = contract(deal, context.w.documents);
    } else if (mode === 'evidence-upload' && actionable(deal, 'SUBMIT_EVIDENCE')) {
      title = 'Submit transfer evidence';
      section = 'Official transfer record';
      body = `<p class="hint">Enter only synthetic references here. Do not upload identity documents or registry credentials.</p>${evidenceForm(deal)}`;
    } else if (mode === 'balance' && deal.side === 'seller' && dealStatus === 'FUNDED_PROTECTED') {
      title = 'Credit balance evidence';
      section = 'Sandbox reference';
      body = `<p class="hint">Provide a synthetic holding reference to the verification team. Only staff can confirm the balance.</p>${form('balance', upload('balance') + inputField('Holding evidence reference *', 'reference', '', 'text', 'required maxlength="140"') + inputField('Scheme year *', 'schemeYear', deal.schemeYear, 'text', 'required maxlength="12"') + inputField('Credit balance *', 'quantity', '', 'number', 'required step=".5" min="0"'), 'Send for review', dealId)}`;
    } else {
      return null;
    }
    return {
      body,
      title,
      section,
    };
  }
  function negotiationDealDetails({
    c: context,
    d: deal,
    q: quotation,
    s: dealStatus,
    id: dealId,
  }) {
    let body = '',
      title = null,
      atts = '';
    if (dealStatus === 'OFFERED') {
      title = `Private offer ${pRef(deal)}`;
      body = `${lines([
        ['Scheme year', deal.schemeYear],
        ['Available quantity', `${units(quotation.quantityHalfUnits)} credits`],
        ['Minimum lot', units(deal.minLotHalfUnits)],
        ['Asking price / credit', money(quotation.unitPricePence)],
        ['Offer validity', date(quotation.expiresAt)],
        ['Counterparty eligibility', 'Verified manufacturer'],
      ])}<hr class="divider"><h3>Transaction conditions</h3><p class="hint spaced">Independent escrow is mandatory. The official transfer must be confirmed. Legal identities stay private until you both agree to the introduction.</p><div class="actions spaced">${click(context.w.savedOfferIds.includes(dealId) ? 'Remove saved offer' : 'Save offer', 'save', dealId, '', 'save')}</div>`;
      if (!quoteCurrent(deal)) {
        atts = click('Review expired quote', 'expired-quote', dealId, 'block');
      } else {
        atts =
          cmdButton(deal, 'ACCEPT_TERMS', 'Review and accept', 'primary block', 'accept') +
          cmdButton(deal, 'COUNTER', 'Make a counteroffer', 'block', 'counter');
      }
    } else if (dealStatus === 'PROVISIONALLY_ACCEPTED') {
      body = `<p class="copy spaced">Both parties accepted these commercial terms. Review the introduction conditions before consenting.</p>${list(
        [
          [
            '1. Confidential introduction',
            'Only this matched counterparty receives the other organisation’s legal name and registry identifier after both consent.',
          ],
          [
            '2. Independent fees',
            'Buyer and seller each pay 2.5% only upon successful settlement; escrow is a separately disclosed external charge.',
          ],
          [
            '3. No transfer at this stage',
            'Consent does not sign the contract, transfer credits or move funds.',
          ],
        ]
      )}${approvals(deal.introConsents)}${cmdButton(deal, 'CONSENT_INTRO', 'Review introduction terms', 'primary', 'consent')}`;
    } else if (dealStatus === 'IDENTITY_REVEALED') {
      body = `${identities(deal)}<hr class="divider"><h3>Contract signatures</h3>${approvals(deal.contractSigned)}${link('Review contract', href('contract', dealId), 'primary')}`;
    } else if (dealStatus === 'CONTRACT_SIGNED') {
      body = lines([
        ['Agreed total', money(quotation.grossPence)],
        ['Fee schedule', quotation.feeVersion],
        ['Terms version', deal.termsVersion],
        ['Quote expires', date(quotation.expiresAt)],
        ['Tax', 'Excluded and unconfirmed'],
      ]);
    } else {
      return null;
    }
    return {
      body,
      title,
      atts,
    };
  }
  function fundingStatusBanner(title, detail, confirmed = false) {
    return `<div class="notice funding-banner ${confirmed ? 'good' : ''}"><span class="iconbox">${icon(confirmed ? 'check' : 'clock')}</span><div><h3>${esc(title)}</h3><p>${esc(detail)}</p></div></div>`;
  }
  function fundingDealDetails({ d: deal, q: quotation, s: dealStatus, id: dealId }) {
    const pending = dealStatus === 'FUNDING_PENDING';
    if (['ESCROW_READY', 'ESCROW_PROPOSED', 'FUNDING_PENDING'].includes(dealStatus)) {
      return {
        body: `${
          fundingStatusBanner(
            pending ? 'Awaiting provider confirmation' : 'Independent escrow required',
            pending
              ? 'A payment instruction is not confirmation of safeguarded funds.'
              : 'No live provider payment or bank transfer instructions are enabled.'
          ) +
          lines([
            ['Provider reference', deal.escrow?.reference || 'Awaiting proposal'],
            ['Expected amount', money(quotation.buyerTotalPence)],
            ['Protected funding confirmed', 'Not confirmed'],
            ['Quote expires', date(quotation.expiresAt)],
            ['Currency', 'GBP'],
          ])
        }<div class="actions spaced">${click('View escrow handoff', 'handoff', dealId, 'primary')}${link('Contact support', '#support')}</div>`,
      };
    }
    if (dealStatus === 'FUNDED_PROTECTED') {
      return {
        body:
          fundingStatusBanner(
            'Protected funds confirmed',
            'The sandbox provider separately confirmed the matched protected amount. Official transfer and independent holding review are still required.',
            true
          ) +
          lines([
            ['Protected amount', money(quotation.buyerTotalPence)],
            ['Funding confirmed', date(deal.escrow?.protectedAt)],
            ['Scheme year', deal.schemeYear],
            ['Required credits', units(quotation.quantityHalfUnits)],
          ]) +
          (deal.side === 'seller'
            ? link('Supply balance evidence', href('balance', dealId), 'primary')
            : '<p class="hint">Awaiting the seller’s holding evidence and verification.</p>'),
      };
    }
    return null;
  }
  function dealEvidenceRows(deal) {
    return ['buyer', 'seller']
      .map(side => {
        const record = deal.evidence?.[side],
          label = side === 'buyer' ? 'Buyer notification' : 'Seller notification';
        const details = record
          ? [
              ['Status', 'Received'],
              ['Received at', date(record.at)],
              ...(Number.isSafeInteger(record.quantityHalfUnits)
                ? [['Quantity', units(record.quantityHalfUnits)]]
                : []),
              ...(record.registryReference
                ? [['Official reference', record.registryReference]]
                : []),
            ]
          : [['Status', 'Awaiting evidence']];
        return `<section class="inset"><h3>${label}</h3>${lines(details)}</section>`;
      })
      .join('');
  }
  function transferDealDetails({ d: deal, q: quotation, s: dealStatus, id: dealId }) {
    if (['CREDITS_REVERIFIED', 'TRANSFER_PENDING'].includes(dealStatus)) {
      return {
        body: `${
          notice('Sandbox only: do not make a real M-CHMM transfer.') +
          identities(deal) +
          lines([
            ['Quantity', units(quotation.quantityHalfUnits)],
            ['Scheme year', deal.schemeYear],
            ['Independent reviews', String(deal.reviewCount || 0)],
          ])
        }<div class="fields spaced">${dealEvidenceRows(deal)}</div>${
          actionable(deal, 'SUBMIT_EVIDENCE')
            ? link('Submit transfer evidence', href('evidence-upload', dealId), 'primary')
            : ''
        }`,
      };
    }
    if (['OFFICIAL_TRANSFER_CONFIRMED', 'RELEASE_PENDING', 'SELLER_PAID'].includes(dealStatus)) {
      const reference = deal.evidence?.[deal.side]?.registryReference;
      return {
        body: `${
          fundingStatusBanner(
            'Official transfer confirmed',
            'Both scoped notifications were independently reviewed. Provider settlement is a separate step.',
            true
          ) +
          lines([
            ['Confirmed quantity', units(deal.quantityHalfUnits)],
            ['Scheme year', deal.schemeYear],
            ['Your official reference', reference || 'See verified record'],
            ['Independent reviews', String(deal.reviewCount || 0)],
            ['Provider reference', deal.escrow?.reference || 'Not issued'],
            ['Provider status', status(deal.escrow?.status || 'Pending')],
          ])
        }<div class="fields spaced">${dealEvidenceRows(deal)}</div>${link('Contact support', '#support', 'spaced')}`,
      };
    }
    return null;
  }
  function receiptDealDetails({ c: context, d: deal, q: quotation, s: dealStatus, id: dealId }) {
    let body = '',
      section = null;
    const records = context.w.documents.filter(
      record => record.resourceId === dealId || record.dealId === dealId
    );
    if (['SETTLED', 'ARCHIVED'].includes(dealStatus)) {
      const seller = deal.side === 'seller';
      section = seller ? 'Seller settlement receipt' : 'Buyer settlement receipt';
      body = `<div class="total-box"><div><span class="caption">${seller ? 'Net proceeds' : 'Buyer paid'}</span><br><strong>${money(seller ? deal.settlement?.sellerPaidPence : quotation.buyerTotalPence)}</strong></div>${icon('credit')}</div>${lines(
        [
          ['Gross credit value', money(quotation.grossPence)],
          ['Transferred quantity', units(quotation.quantityHalfUnits)],
          ['Price per credit', money(quotation.unitPricePence)],
          ['Buyer marketplace fee', money(quotation.buyerFeePence)],
          ['Seller marketplace fee', money(quotation.sellerFeePence)],
          ['Independent escrow charge', money(quotation.escrowFeePence)],
          ['Buyer paid', money(quotation.buyerTotalPence)],
          ['Seller received', money(deal.settlement?.sellerPaidPence)],
          ['Reconciled', date(deal.settlement?.reconciledAt)],
        ]
      )}${click('Download receipt', 'pack', dealId, 'primary')}${records
        .filter(record => record.kind === 'feeStatement')
        .map(record => downloadScopedRecord(record, 'Download success-fee statement'))
        .join('')}`;
    } else if (dealStatus === 'REFUNDED' || dealStatus === 'REFUND_PENDING') {
      body =
        lines([
          ['Provider reference', deal.escrow?.reference],
          ['Refund status', status(dealStatus)],
          [
            'Amount refunded',
            dealStatus === 'REFUNDED' ? money(deal.escrow?.refundedPence) : 'Not confirmed',
          ],
          [
            'Provider charge',
            dealStatus === 'REFUNDED' ? money(deal.escrow?.providerChargePence) : 'Not confirmed',
          ],
          ['Marketplace success fee', '£0.00'],
        ]) +
        (dealStatus === 'REFUNDED'
          ? records
              .filter(record => record.kind === 'refund')
              .map(record => downloadScopedRecord(record, 'Download refund record'))
              .join('')
          : '');
    } else {
      return null;
    }
    return {
      body,
      section,
    };
  }
  function downloadScopedRecord(record, label) {
    return `<a class="btn spaced" href="/api/exchange/v1/documents/${enc(record.id)}" download>${esc(label)}</a>`;
  }
  function fundingMismatchDetails(deal) {
    const observation = deal.fundingObservation;
    const comparable = value => (Number.isSafeInteger(value) ? money(value) : 'Not comparable');
    return (
      notice(
        'Payment reconciliation required. The recorded observation is not confirmation of cleared or safeguarded funds.'
      ) +
      lines([
        ['Expected buyer funds', comparable(observation.expectedPence)],
        ['Recorded amount (unprotected / unconfirmed)', comparable(observation.recordedPence)],
        ['Difference', comparable(observation.differencePence)],
        ['Reason', status(observation.reason)],
        ['Observed', date(observation.at)],
      ]) +
      link('Contact case team', '#support', 'primary')
    );
  }
  function fallbackDealDetails({ d: deal, s: dealStatus, p: phase }) {
    if (dealStatus === 'RECONCILIATION_REQUIRED' && deal.fundingObservation) {
      return { body: fundingMismatchDetails(deal) };
    }

    return {
      body:
        notice(phase[1]) +
        lines([
          ['Deal reference', pRef(deal)],
          ['Status', status(dealStatus)],
          ['Scheme year', deal.schemeYear],
          ['Provider reference', deal.escrow?.reference || 'Not issued'],
        ]) +
        link('Contact support', '#support'),
    };
  }
  function dealJourney(
    deal,
    dealStatus = deal.status,
    phase = phases[dealStatus] || [status(dealStatus), '', '', 1]
  ) {
    const frozen = [
      'DISPUTED',
      'COMPLIANCE_HOLD',
      'RECONCILIATION_REQUIRED',
      'REFUND_PENDING',
      'REFUNDED',
      'CANCELLED',
      'EXPIRED',
      'PROVIDER_DECLINED',
    ].includes(dealStatus);
    const progress = frozen
      ? Math.max(
          1,
          ...(deal.statusHistory || [])
            .filter(
              x =>
                ![
                  'DISPUTED',
                  'COMPLIANCE_HOLD',
                  'RECONCILIATION_REQUIRED',
                  'REFUND_PENDING',
                  'REFUNDED',
                  'CANCELLED',
                  'EXPIRED',
                  'PROVIDER_DECLINED',
                ].includes(x.status)
            )
            .map(x => phases[x.status]?.[3] || 1)
        )
      : phase[3];
    return {
      frozen,
      progress,
    };
  }
  function journeyForDeal(deal) {
    const { progress, frozen } = dealJourney(deal);
    return journey(progress, frozen);
  }
  function dealView(context, deal, mode = 'deal') {
    if (!deal) {
      return missing('Deal');
    }
    const quotation = deal.quote || {},
      dealStatus = deal.status,
      phase = phases[dealStatus] || [
        status(dealStatus),
        'Review the current deal record.',
        'Status',
        1,
      ],
      dealId = deal.id,
      subtitle =
        mode === 'contract' && deal.contract
          ? 'Both parties must approve the same contract version.'
          : phase[1];
    if (dealStatus === 'EXPIRED') {
      return (
        head(
          `Private offer ${pRef(deal)}`,
          'This offer is no longer available.',
          '',
          'Find matches'
        ) +
        panel(
          'Offer expired',
          `${empty(
            'This offer has expired',
            'The offer can no longer be accepted. No marketplace success fee is due.',
            link('Return to matches', '#matches', 'primary block'),
            'clock'
          )}<details class="spaced"><summary>View recorded history</summary>${list(
            (deal.statusHistory || [])
              .slice()
              .reverse()
              .map(record => [status(record.status), date(record.at)])
          )}</details>`,
          '',
          'empty-state-panel'
        )
      );
    }
    const args = {
      c: context,
      d: deal,
      mode,
      q: quotation,
      s: dealStatus,
      p: phase,
      id: dealId,
    };
    const details =
      modeDealDetails(args) ||
      negotiationDealDetails(args) ||
      fundingDealDetails(args) ||
      transferDealDetails(args) ||
      receiptDealDetails(args) ||
      fallbackDealDetails(args);
    let body = details.body || '';
    const title = details.title ?? phase[0],
      section = details.section ?? phase[2],
      atts = details.atts || '';
    if (dealStatus === 'CONTRACT_SIGNED') {
      body = quoteBox(quotation, '', deal.side) + body;
    }
    const docs = context.w.documents.filter(x => x.resourceId === dealId || x.dealId === dealId);
    const { frozen, progress } = dealJourney(deal, dealStatus, phase);
    // Reviewing a provider or official record should never depend on waiting
    // for the background poll. This read-only control cannot move funds.
    const statusCheck =
      mode === 'deal' &&
      ![
        'OFFERED',
        'CANCELLED',
        'EXPIRED',
        'PROVIDER_DECLINED',
        'REFUNDED',
        'SETTLED',
        'ARCHIVED',
      ].includes(dealStatus)
        ? click('Check status', 'refresh')
        : '';
    return `${head(title, subtitle, statusCheck, `My deals / ${pRef(deal)}`) + (!['OFFERED', 'PROVISIONALLY_ACCEPTED'].includes(dealStatus) ? journey(progress, frozen) : '')}<div class="split ${dealStatus !== 'OFFERED' ? 'spaced' : ''}">${panel(section, body)}${settlementAside(deal, mode, atts, docs)}</div><div class="split spaced">${panel(
      'Transaction record',
      list(
        (deal.statusHistory || [])
          .slice()
          .reverse()
          .map(v => [status(v.status), date(v.at)])
      ),
      pRef(deal)
    )}${panel('Documents & actions', `<div class="actions spaced">${docs.length ? click('Transaction pack', 'pack', dealId) : ''}${cmdButton(deal, 'DISPUTE', 'Raise a dispute', '', 'dispute')}${cmdButton(deal, 'CANCEL', 'Cancel agreement', 'danger', 'cancel')}${link('Back to deals', '#deals')}</div>`)}</div>`;
  }
  function docLink(doc) {
    return `<a class="btn tiny" href="/api/exchange/v1/documents/${enc(doc.id)}" download>Download ${doc.kind === 'evidence' ? (doc.mimeType === 'application/pdf' ? 'PDF' : 'PNG') : 'TXT'}</a>`;
  }
  function documents(context) {
    const all = context.w.documents,
      filters = context.documentFilters || {},
      search = String(filters.search || '')
        .trim()
        .toLowerCase();
    const filtered = all.filter(
      record =>
        (!filters.kind || record.kind === filters.kind) &&
        (!search ||
          [
            record.title,
            record.name,
            record.id,
            record.resourceId,
            recordRef(record.resourceId),
          ].some(value =>
            String(value || '')
              .toLowerCase()
              .includes(search)
          ))
    );
    const options = [
      ['', 'All document types'],
      ...[...new Set(all.map(record => record.kind))].map(kind => [kind, status(kind)]),
    ];
    const control = `<div class="fields" id="document-filters">${select('Document type', 'kind', options, filters.kind || '')}${inputField('Search documents', 'search', filters.search || '', 'search', 'placeholder="Title or reference"')}</div>`;
    return (
      head('Documents & invoices', 'Your organisation’s private records.', '', 'Documents') +
      panel(
        'Transaction documents',
        `${control}<div id="document-results">${
          filtered.length
            ? table(
                ['Document', 'Type', 'Record', ''],
                filtered.map(record => [
                  esc(record.title || record.name || record.id),
                  esc(status(record.kind)),
                  refCell(record.resourceId),
                  docLink(record) +
                    (context.w.deals.some(deal => !deal.restricted && deal.id === record.resourceId)
                      ? ` ${click('Transaction pack', 'pack', record.resourceId, 'tiny')}`
                      : ''),
                ])
              )
            : empty(
                all.length ? 'No matching documents' : 'No documents available',
                all.length
                  ? 'Change the document filter or search.'
                  : 'Documents appear as your application or deals progress.',
                '',
                'document'
              )
        }</div>`
      )
    );
  }
  function settingsTabs(k) {
    return `<div class="tabs">${[
      ['profile', 'Organisation'],
      ['team', 'Team permissions'],
      ['security', 'Account security'],
      ['preferences', 'Notifications'],
    ]
      .map(([route, l]) => `<a class="${k === route ? 'on' : ''}" href="#${route}">${l}</a>`)
      .join('')}</div>`;
  }
  function organisationSettings(context, organisation, profile) {
    return (
      lines([
        ['Legal organisation name', organisation.legalName || 'Not registered'],
        ['Company registration', profile.companyNumber || 'Not recorded'],
        ['Country of registration', profile.country || 'Not recorded'],
        ['Authorised representative', profile.representative || 'Not recorded'],
        ['Job title', profile.jobTitle || 'Not recorded'],
        ['Registry reference', organisation.registryId || '—'],
        ['Scheme role', organisation.eligibility || '—'],
        ['Verification', organisation.status ? status(organisation.status) : 'Not submitted'],
        ['Verification valid until', date(organisation.verification?.expiresAt)],
      ]) +
      (organisation.id && context.s.actor?.membershipRole === 'owner'
        ? form(
            'profile',
            inputField(
              'Business contact email *',
              'contactEmail',
              profile.contactEmail || '',
              'email',
              'required maxlength="254"'
            ),
            'Save contact details'
          )
        : organisation.id
          ? lines([['Business contact', profile.contactEmail || 'Not recorded']])
          : link('Apply for access', '#application'))
    );
  }
  function settings(c, k) {
    const organisation = c.w.organisation || {},
      profile = c.w.organisationProfile || {};
    const titles = {
      profile: 'Organisation profile',
      team: 'Team permissions',
      security: 'Account security',
      preferences: 'Notification preferences',
    };
    let body = '';
    if (k === 'profile') {
      body = organisationSettings(c, organisation, profile);
    }
    if (k === 'team') {
      const inv = c.w.invitations;
      body =
        notice(
          'Separate roles protect both organisations. An originator cannot sign a transaction they negotiated; a different independently authorised signatory is required.'
        ) +
        list([
          ['Current account', status(c.s.actor?.membershipRole || c.s.actor?.role || 'Member')],
          [
            'Signing authority',
            c.s.actor?.canSign ? 'Authorised signatory' : 'No signing authority',
          ],
        ]) +
        (c.s.actor?.membershipRole !== 'owner'
          ? ''
          : click('Request member invitation', 'invite', '', 'primary')) +
        (c.w.teamMembers?.length
          ? table(
              ['Member', 'Exchange role', 'Signing authority'],
              c.w.teamMembers.map(m => [
                esc(m.self ? 'You' : m.displayRef),
                esc(status(m.role)),
                m.canSign ? 'Authorised' : 'No',
              ])
            )
          : '') +
        (inv.length
          ? table(
              ['Invitation', 'Role', 'Status', 'Expires', 'Action'],
              inv.map(v => [
                esc(v.email || v.id),
                esc(status(v.role)),
                esc(status(v.status)),
                date(v.expiresAt),
                c.s.actor?.membershipRole === 'owner' &&
                ['pending-review', 'awaiting-approval'].includes(v.status)
                  ? click('Withdraw', 'withdraw-invite', v.id, 'tiny')
                  : '—',
              ])
            )
          : '') +
        (organisation.id
          ? ''
          : `<hr class="divider"><h3>Accept an invitation</h3>${form('accept-invite', inputField('Invitation reference', 'inviteId', '', 'text', 'required maxlength="160"'), 'Request approval')}`);
    }
    if (k === 'security') {
      body = `${lines([
        ['Sign-in', 'NowTrades account'],
        ['Exchange access', 'Requires a recent two-factor sign-in'],
        [
          'Signing role',
          c.s.actor?.canSign ? 'Permitted, subject to segregation of duties' : 'Not authorised',
        ],
      ])}<div class="actions spaced">${link('Open account settings', '/settings')}${link('Reset password', '/auth?redirect=%2Fexchange&reset=exchange')}${click('Sign out', 'sign-out', '', 'danger')}</div>`;
    }
    if (k === 'preferences') {
      const fields = [
        ['dealUpdates', 'Offer & transaction updates', 'Private offers, funding and settlement.'],
        [
          'supportUpdates',
          'Support case activity',
          'Replies and updates to your organisation’s cases.',
        ],
        ['deadlineUpdates', 'Scheme deadline reminders', 'Transfer and surrender dates.'],
        ['emailUpdates', 'News and product updates', 'Optional workspace announcements.'],
      ];
      return `${head('Notification preferences', 'Choose updates you receive about Exchange activity.', '', 'Account settings')}<div class="split">${panel('Notifications', settingsTabs(k) + form('preferences', fields.map(([key, label, desc]) => `<label class="pref-row"><div><b>${label}</b><small>${desc}</small></div><input type="checkbox" name="${key}" ${c.w.preferences[key] ? 'checked' : ''}></label>`).join(''), 'Save preferences'))}${panel('Required notices', '<p class="hint spaced">These preferences do not disable essential security, transaction or compliance notices. Preferences are saved in the sandbox; no emails are sent.</p>')}</div>`;
    }
    return (
      head(titles[k], 'Manage your organisation’s Exchange account.', '', 'Account settings') +
      panel(titles[k], settingsTabs(k) + body)
    );
  }
  function cases(c) {
    const supportCases = c.w.cases;
    const faq = `<section class="spaced"><h3>Frequently requested help</h3>${[
      [
        'How credit transfers work',
        'Both parties record their official M-CHMM steps. Exchange does not issue or hold credits.',
      ],
      [
        'Escrow funding and release',
        'Do not treat a payment instruction as protected funding. Release requires independent evidence.',
      ],
      [
        'Marketplace fees and invoices',
        'Listing is free. Buyer and seller each owe 2.5% only upon successful settlement; independent escrow charges are separate.',
      ],
    ]
      .map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`)
      .join('')}</section>`;
    return `${head('Help & support', 'Get help with a transaction, verification or technical issue.', click('Open support ticket', 'ticket', '', 'primary'), 'Help & support')}<div class="split">${panel(
      'Your support cases',
      (supportCases.length
        ? table(
            ['Reference', 'Subject', 'Status', ''],
            supportCases.map(t => [
              refCell(t.id, 'DSP'),
              esc(t.subject),
              badge(t.status),
              link('Review', href('case', t.id), 'tiny'),
            ])
          )
        : empty(
            'No open support cases',
            'Your organisation’s support conversations will appear here.',
            '',
            'help'
          )) + faq
    )}${panel('Need transaction help?', `<p class="hint spaced">If a transfer or payment appears wrong, do not send money or transfer credits. Open the deal record and raise a dispute.</p>${link('View my deals', '#deals', 'spaced')}`)}</div>`;
  }
  function caseView(context, incident) {
    if (!incident) {
      return missing('Case');
    }
    const messages = incident.messages || incident.replies || [];
    const related = context.w.deals.find(deal => deal.id === incident.dealId);
    const replyAllowed = !['CLOSED', 'RESOLVED'].includes(String(incident.status).toUpperCase());
    return `${head(
      `Support case ${recordRef(incident.id, 'DSP')}`,
      incident.subject,
      '',
      'Help & support'
    )}<div class="split">${panel(
      'Case correspondence',
      `<ol class="thread">${messages
        .map(message => {
          const label = message.authorLabel || message.role || 'Case update',
            staff = label === 'Exchange support';
          return `<li class="${staff ? 'thread-staff' : 'thread-member'}"><strong>${esc(label)}</strong><small> · ${date(message.at || message.createdAt)}</small><p>${esc(message.message || message.text || message.body)}</p></li>`;
        })
        .join(
          ''
        )}</ol>${replyAllowed ? form('reply', area('Your reply', 'message', '', 'required maxlength="2000"'), 'Post reply', incident.id) : ''}${link('All cases', '#support', 'spaced')}`
    )}
      ${panel('Case details', lines([['Status', status(incident.status)], ['Opened', date(incident.createdAt)], ['Related deal', related ? pRef(related) : 'No related deal'], ...(incident.category ? [['Category', incident.category]] : [])]) + (related ? link('View related deal', href('deal', related.id), 'block spaced') : '') + link('Back to support', '#support', 'spaced'))}</div>`;
  }
  function notifications(context) {
    const rows = context.w.notifications;
    if (!rows.length) {
      return empty('No new notifications', 'You’re up to date.', '', 'bell');
    }
    const unread = rows.some(notification => notification.read === false && notification.version);
    return `${unread ? click('Mark all as read', 'mark-all-notifications-read', '', 'tiny') : ''}<ul class="section-list">${rows
      .map(notification => {
        const route = context.w.deals.some(deal => deal.id === notification.resourceId)
          ? 'deal'
          : context.w.cases.some(record => record.id === notification.resourceId)
            ? 'case'
            : null;
        return `<li>${route ? `<a class="textlink" href="${esc(href(route, notification.resourceId))}">${esc(notification.title || 'Workspace update')}</a>` : esc(notification.title || 'Workspace update')}<small>${esc(notification.createdAt ? date(notification.createdAt) : notification.message || '')}${notification.read ? ' · Read' : ''}</small>${notification.read === false && notification.version ? click('Mark as read', 'mark-notification-read', notification.id, 'tiny') : ''}</li>`;
      })
      .join('')}</ul>`;
  }
  function verification(c) {
    const organisation = c.w.organisation;
    if (!organisation) {
      return access(c, 'required');
    }
    if (!verificationCurrent(organisation)) {
      return access(c, organisation.status === 'PENDING' ? 'pending' : 'restricted');
    }
    return (
      head('Verification & access', organisation.legalName, '', 'Verification & access') +
      panel(
        'Organisation verification',
        badge(organisation.status) +
          lines([
            ['Scheme role', organisation.eligibility],
            ['Registry ID', organisation.registryId],
            ['Verified on', date(organisation.verification?.checkedAt)],
            ['Valid until', date(organisation.verification?.expiresAt)],
          ]) +
          link('Contact verification team', '#support')
      ) +
      panel(
        'Credit holdings',
        organisation.holdings?.length
          ? table(
              ['Scheme year', 'Verified balance', 'Checked', 'Valid until'],
              organisation.holdings.map(v => [
                esc(v.schemeYear),
                units(v.quantityHalfUnits),
                date(v.checkedAt),
                date(v.expiresAt),
              ])
            ) +
              (organisation.holdings.some(holdingCurrent)
                ? ''
                : click('Submit refreshed holding reference', 'holding', '', 'spaced'))
          : empty(
              'No current holding evidence',
              'A verified holding is required before you can offer credits.',
              click('Submit a holding reference', 'holding'),
              'shield'
            ),
        '',
        'spaced'
      )
    );
  }
  function negotiationDialog({ c: context, k: dialogKey, id: recordId, d: deal, q: quotation }) {
    let title = '',
      body = '';
    if (dialogKey === 'notifications') {
      title = 'Notifications';
      body = notifications(context) + link('Notification preferences', '#preferences', 'block');
    } else if (dialogKey === 'expired-quote' && deal) {
      title = 'Quote expired';
      body =
        notice(
          'The previous quote is no longer valid. A new version and fresh approvals from both organisations are required.'
        ) +
        lines([
          ['Previous quote version', deal.termsVersion],
          ['Expired', date(quotation.expiresAt)],
        ]) +
        link('Find current matches', '#matches', 'primary') +
        link('Contact support', '#support');
    } else if (dialogKey === 'counter' && actionable(deal, 'COUNTER')) {
      title = 'Make a private counteroffer';
      body =
        lines([
          ['Current price / credit', money(quotation.unitPricePence)],
          ['Quantity', units(quotation.quantityHalfUnits)],
        ]) +
        form(
          'counter',
          `${inputField('New price / credit (£) *', 'price', (quotation.unitPricePence / 100).toFixed(2), 'number', 'required step=".01" min=".01" max="10000000"')}<p class="hint">Both sides will need to accept the revised terms.</p>`,
          'Send counteroffer',
          recordId
        );
    } else if (dialogKey === 'accept' && actionable(deal, 'ACCEPT_TERMS')) {
      title = 'Accept private offer?';
      body =
        lines([
          ['Quantity', units(quotation.quantityHalfUnits)],
          ['Price / credit', money(quotation.unitPricePence)],
          ['Trade value', money(quotation.grossPence)],
          ['Buyer success fee (2.5%)', money(quotation.buyerFeePence)],
          ['Seller success fee (2.5%)', money(quotation.sellerFeePence)],
          ['Independent escrow', money(quotation.escrowFeePence)],
          ['Buyer funds', money(quotation.buyerTotalPence)],
          ['Seller receives', money(quotation.sellerNetPence)],
        ]) +
        form(
          'accept',
          check('I accept these private terms. No money or credits are transferred.', 'confirmed'),
          'Accept offer',
          recordId
        );
    } else if (dialogKey === 'consent' && actionable(deal, 'CONSENT_INTRO')) {
      title = 'Introduction & fee terms';
      body =
        quoteBox(quotation, '', deal.side) +
        form(
          'consent',
          check(
            'I agree to the disclosed fees and to sharing our legal name and registry ID with this counterparty once both sides consent.',
            'confirmed'
          ),
          'Give consent',
          recordId
        );
    } else if (dialogKey === 'sign' && actionable(deal, 'SIGN_CONTRACT')) {
      title = 'Sign this sandbox contract?';
      body =
        info('Version', deal.termsVersion) +
        info('Document fingerprint', deal.contract?.documentHash) +
        form(
          'sign',
          check(
            'I am an authorised independent signatory and accept this exact non-binding sandbox contract.',
            'confirmed'
          ),
          'Sign sandbox contract',
          recordId
        );
    } else if (dialogKey === 'quote' && actionable(deal, 'ACCEPT_QUOTE')) {
      title = 'Accept final quote?';
      body =
        quoteBox(quotation, '', deal.side) +
        form(
          'quote',
          check(
            'I confirm both success fees, the separate escrow charge and the funding total for this sandbox quote.',
            'confirmed'
          ),
          'Approve quote',
          recordId
        );
    } else {
      return null;
    }
    return {
      title,
      body,
    };
  }
  function transactionDialog({
    c: context,
    k: dialogKey,
    id: recordId,
    d: deal,
    o: request,
    q: quotation,
  }) {
    let title = '',
      body = '';
    if (dialogKey === 'withdraw' && request) {
      title = 'Withdraw this request?';
      body = form(
        'withdraw',
        '<p>The request will leave private matching. A reserved request cannot be withdrawn.</p>',
        'Withdraw request',
        recordId
      );
    } else if (
      (dialogKey === 'cancel' && actionable(deal, 'CANCEL')) ||
      (dialogKey === 'dispute' && actionable(deal, 'DISPUTE'))
    ) {
      title = dialogKey === 'cancel' ? 'Cancel this agreement?' : 'Raise a dispute';
      body = form(
        dialogKey,
        area('Reason *', 'reason', '', 'required maxlength="140"') +
          check(
            dialogKey === 'cancel'
              ? 'I understand that this agreement will be cancelled.'
              : 'I understand that the transaction will be placed on hold for review.',
            'confirmed'
          ),
        dialogKey === 'cancel' ? 'Confirm cancellation' : 'Submit dispute',
        recordId
      );
    } else if (dialogKey === 'handoff' && deal) {
      title = 'Independent escrow handoff';
      body =
        lines([
          ['Deal', pRef(deal)],
          ['Buyer funding total', money(quotation.buyerTotalPence)],
          ['Independent escrow estimate', money(quotation.escrowFeePence)],
          ['Status', status(deal.status)],
        ]) +
        notice(
          'Sandbox only. There is no live escrow provider, payment link or bank transfer instruction.'
        ) +
        link('Transaction support', '#support');
    } else if (dialogKey === 'pack' && deal) {
      const docs = context.w.documents.filter(
        x => x.resourceId === recordId || x.dealId === recordId
      );
      title = 'Export transaction documents';
      body = docs.length
        ? `<p class="hint">Download scoped text records for this transaction.</p>${table(
            ['Document', ''],
            docs.map(x => [esc(x.title || x.id), docLink(x)])
          )}${docs.some(x => x.kind !== 'evidence') ? click('Download combined text pack', 'export-pack', recordId, 'primary spaced', 'download') : ''}`
        : empty(
            'No export available',
            'Documents become available when the relevant milestones are confirmed.'
          );
    } else {
      return null;
    }
    return {
      title,
      body,
    };
  }
  function accountDialog({ c: context, k: dialogKey, id: recordId }) {
    let title = '',
      body = '';
    if (dialogKey === 'ticket' || dialogKey === 'holding') {
      title = dialogKey === 'ticket' ? 'Open support ticket' : 'Submit holding reference';
      body = form(
        'ticket',
        `${inputField('Subject *', 'subject', dialogKey === 'holding' ? 'Credit balance evidence' : '', 'text', 'required maxlength="120"') + (dialogKey === 'ticket' ? select('Related transaction (optional)', 'dealId', [['', 'No specific transaction'], ...context.w.deals.map(deal => [deal.id, pRef(deal)])], '') : '') + area(dialogKey === 'holding' ? 'Synthetic reference, scheme year and balance *' : 'Message *', 'message', '', 'required maxlength="2000"')}<p class="hint">Do not include bank details, identity documents or registry credentials.</p>`,
        'Submit ticket'
      );
    } else if (dialogKey === 'discard-draft' && context.w.applicationDraft) {
      title = 'Discard application draft?';
      body = form(
        'discard-draft',
        '<p>Your saved application fields will be removed. No application will be submitted.</p>',
        'Discard saved draft'
      );
    } else if (
      dialogKey === 'withdraw-invite' &&
      context.s.actor?.membershipRole === 'owner' &&
      context.w.invitations.some(v => v.id === recordId)
    ) {
      title = 'Withdraw team invitation?';
      body = form(
        'withdraw-invite',
        '<p>This invitation can no longer be claimed or approved. Existing memberships are unaffected.</p>',
        'Withdraw invitation',
        recordId
      );
    } else if (dialogKey === 'invite') {
      title = 'Invite a team member';
      body = form(
        'invite',
        `${
          inputField('Business email *', 'email', '', 'email', 'required maxlength="254"') +
          select('Requested role', 'role', [
            ['auditor', 'Auditor'],
            ['originator', 'Originator'],
            ['signatory', 'Signatory'],
            ['finance', 'Finance'],
            ['compliance', 'Compliance'],
          ])
        }<p class="hint">Creates a sandbox invitation reference. No email is sent and access is not granted automatically.</p>`,
        'Create invitation'
      );
    } else {
      return null;
    }
    return {
      title,
      body,
    };
  }
  function dialogContent(context, dialogKey, recordId) {
    const deal = context.w.deals.find(x => x.id === recordId),
      request = context.w.orders.find(x => x.id === recordId),
      quotation = deal?.quote || {};
    const args = {
      c: context,
      k: dialogKey,
      id: recordId,
      d: deal,
      o: request,
      q: quotation,
    };
    return negotiationDialog(args) || transactionDialog(args) || accountDialog(args);
  }
  function shell(c, k, app) {
    const now = c.s?.authenticated,
      br =
        '<a href="/" aria-label="NowTrades home" class="brand"><img src="/assets/nowtrades/logo.svg" width="192" height="40" alt="NowTrades"></a><span class="wordmark">Exchange</span>';
    const initial = String(c.w.organisation?.legalName || 'Account')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map(v => v.charAt(0).toUpperCase())
      .join('');
    const top = `${(app ? `<button type="button" class="icon-btn mobile-nav" aria-label="Open workspace menu" aria-controls="rail" aria-expanded="false" data-act="menu">${icon('menu')}</button>` : '') + br}<nav class="top-nav" aria-label="Site navigation"><a href="/suppliers">Find trades</a><a href="#fees">How it works</a><a class="active" href="${now ? '#overview' : '#landing'}">Exchange</a><a href="${app ? '#verification' : '#fees'}">${app ? 'For manufacturers' : 'Fees'}</a></nav><div class="top-acts">${now ? `<button type="button" class="icon-btn" data-act="notifications" aria-label="Notifications">${icon('bell')}</button><a class="avatar" href="#profile" aria-label="${esc(initial)}, organisation profile">${esc(initial)}</a>` : link('Sign in', '/auth?redirect=%2Fexchange') + link('Request access', '#application', 'primary')}</div>`;
    const group = [
      ['overview', 'Overview', 'grid'],
      ['matches', 'Find matches', 'match'],
      ['requests', 'My requests', 'request'],
      ['deals', 'My deals', 'deal'],
      ['documents', 'Documents', 'document'],
      ['verification', 'Verification & access', 'org'],
      ['support', 'Help & support', 'help'],
      ['profile', 'Account settings', 'settings'],
    ];
    const active = key =>
      (
        ({
          matches: ['matches', 'saved'],
          requests: ['requests', 'buy', 'sell', 'order', 'edit'],
          deals: ['deals', 'deal', 'balance', 'evidence-upload', 'contract'],
          verification: ['verification', 'application', 'evidence', 'review', 'pending'],
          support: ['support', 'case'],
          profile: ['profile', 'team', 'preferences', 'security'],
        })[key] || [key]
      ).includes(k);
    const rail = `<p class="caption side-label">Exchange workspace</p><nav aria-label="Workspace">${group.map(([route, label, ic], n) => `${n === 5 ? '<hr class="side-sep"><p class="caption side-label">Organisation</p>' : ''}<a class="side-link ${active(route) ? 'active' : ''}" ${active(route) ? 'aria-current="page"' : ''} href="#${route}">${icon(ic)}${label}${route === 'matches' && c.w.deals.some(pendingMatch) ? `<span class="count">${c.w.deals.filter(pendingMatch).length}</span>` : ''}</a>`).join('')}</nav><div class="side-foot">${icon('shield')}Verified sellers only</div>`;
    return {
      top,
      rail,
    };
  }
  window.ExchangeViews = Object.freeze({
    esc,
    enc,
    icon,
    link,
    click,
    head,
    panel,
    empty,
    badge,
    form,
    f: inputField,
    href,
    notice,
    lines,
    money,
    status,
    units,
    landing,
    fees,
    auth,
    access,
    application,
    overview,
    matches,
    orders,
    orderForm,
    order,
    dealList,
    dealView,
    journey,
    dealJourney,
    journeyForDeal,
    documents,
    settings,
    cases,
    caseView,
    verification,
    dialogContent,
    shell,
    estimate,
    calculation,
    londonDate,
    missing,
    sortDeals,
    orderStatus,
    verificationCurrent,
  });
})();
