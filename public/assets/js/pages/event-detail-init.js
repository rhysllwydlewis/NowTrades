'use strict';
(function () {
  let currentEvent = null;
  let boundAccount = null;
  let generation = 0;
  let invalidated = false;
  let activeModal = null;
  let draft = null;
  let cacheSuspended = false;
  const pendingWrites = new Set();
  let reportReceipt = null;
  const pendingReports = new Set();
  const confirmedReports = new Set();

  function stale() {
    return Object.assign(new Error('Your session changed. Reload this event.'), { stale: true });
  }

  function requireCurrent(version) {
    if (invalidated || version !== generation) {
      throw stale();
    }
  }

  function esc(value) {
    return String(value || '').replace(
      /[&<>"']/g,
      char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
    );
  }

  async function csrfToken(refresh) {
    if (!refresh) {
      for (const key of ['csrf', 'csrfToken']) {
        const pair = document.cookie
          .split(';')
          .map(item => item.trim())
          .find(item => item.startsWith(`${key}=`));
        if (pair) {
          try {
            const value = decodeURIComponent(pair.slice(key.length + 1));
            if (value) {
              return value;
            }
          } catch {
            // An unreadable cookie must not prevent a fresh server token.
          }
        }
      }
    }
    const response = await fetch('/api/v1/csrf-token', requestOptions());
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.csrfToken !== 'string' || !data.csrfToken) {
      throw new Error('Unable to verify this action. Try again.');
    }
    return data.csrfToken;
  }

  function formatDate(iso) {
    const date = new Date(iso);
    return Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/London',
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZoneName: 'short',
        }).format(date)
      : 'Date to be confirmed';
  }

  function safeUrl(value) {
    if (typeof value !== 'string' || !value.trim()) {
      return '';
    }
    try {
      const url = new URL(value, location.origin);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
        ? url.href
        : '';
    } catch {
      return '';
    }
  }

  function ticketPriceLabel(event) {
    if (
      !['paid', 'donation'].includes(event.priceType) ||
      event.ticketPrice === null ||
      event.ticketPrice === undefined ||
      String(event.ticketPrice).trim() === '' ||
      !['string', 'number'].includes(typeof event.ticketPrice)
    ) {
      return '';
    }
    const price = Number(event.ticketPrice);
    return Number.isFinite(price) && price >= 0
      ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(price)
      : '';
  }

  function locationSummary(event) {
    return (
      [
        event.venueName,
        event.addressLine1,
        event.addressLine2,
        event.townCity,
        event.county,
        event.postcode,
      ]
        .filter(Boolean)
        .join(', ') ||
      event.location ||
      (event.isOnline ? 'Online event' : '')
    );
  }

  function setMeta(name, content) {
    let meta = document.querySelector(`meta[name="${name}"]`);
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = name;
      document.head.appendChild(meta);
    }
    meta.content = content || '';
  }

  function setProperty(name, content) {
    let meta = document.querySelector(`meta[property="${name}"]`);
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('property', name);
      document.head.appendChild(meta);
    }
    meta.content = content || '';
  }

  function showToast(text, type) {
    document.querySelectorAll('.event-detail-toast').forEach(el => el.remove());
    const div = document.createElement('div');
    div.setAttribute('role', type === 'error' ? 'alert' : 'status');
    div.textContent = text;
    div.className = 'event-detail-toast';
    document.body.appendChild(div);
    setTimeout(() => div.remove(), 3500);
  }

  function requestOptions() {
    return { credentials: 'same-origin', cache: 'no-store', redirect: 'error' };
  }

  async function readAccount() {
    const response = await fetch('/api/v1/auth/me', requestOptions());
    const body = await response.json().catch(() => null);
    if (response.ok && body && Object.hasOwn(body, 'user')) {
      if (body.user === null) {
        return 'guest';
      }
      if (typeof body.user?.id === 'string' && body.user.id.trim()) {
        return body.user.id;
      }
    }
    throw new Error('Unable to verify your session. Try again.');
  }

  function resetEvent() {
    currentEvent = null;
    activeModal?.();
    document.getElementById('event-title').textContent = 'Event details';
    document.title = 'Event details | NowTrades';
    document.getElementById('event-panel').replaceChildren();
    for (const node of document.querySelectorAll(
      '#event-client-schema, #event-structured-data, #event-jsonld, meta[name="ef-server-seo"]'
    )) {
      node.remove();
    }
    for (const meta of document.querySelectorAll(
      'meta[property^="og:"], meta[name^="twitter:"], meta[name="description"]'
    )) {
      meta.content = '';
    }
    document.querySelector('link[rel="canonical"]')?.removeAttribute('href');
    document.querySelectorAll('.event-detail-toast').forEach(el => el.remove());
  }

  function message(title, detail, retry = false) {
    const panel = document.getElementById('event-panel');
    document.getElementById('event-title').textContent = title;
    document.title = `${title} | NowTrades`;
    const body = document.createElement('div');
    body.className = 'event-body event-status';
    const text = document.createElement('p');
    text.textContent = detail;
    body.append(text);
    if (retry) {
      const reload = document.createElement('button');
      reload.className = 'ef-btn ef-btn-primary';
      reload.type = 'button';
      reload.textContent = typeof retry === 'function' ? 'Retry session check' : 'Reload event';
      reload.addEventListener(
        'click',
        typeof retry === 'function' ? retry : () => window.location.reload()
      );
      body.append(reload);
    }
    const back = document.createElement('a');
    back.className = 'ef-btn ef-btn-secondary';
    back.href = '/public-calendar';
    back.textContent = 'Back to trade calendar';
    body.append(back);
    panel.replaceChildren(body);
  }

  function invalidate() {
    if (invalidated) {
      return;
    }
    invalidated = true;
    generation++;
    boundAccount = null;
    draft = null;
    reportReceipt = null;
    confirmedReports.clear();
    resetEvent();
    message('Session changed', 'Reload to view this event with your current account.', true);
  }

  async function verifyAccount(version) {
    requireCurrent(version);
    const account = await readAccount();
    requireCurrent(version);
    if (boundAccount !== null && boundAccount !== account) {
      invalidate();
      throw stale();
    }
    return account;
  }

  function sessionUnavailable() {
    message(
      'Session unavailable',
      'We couldn’t verify your account. Please try again.',
      revalidate
    );
  }

  // Settlement and presentation are distinct. A confirmed report must not be
  // offered for submission again merely because a later identity read failed.
  function showReportReceipt(eventId) {
    if (reportReceipt?.account === boundAccount && reportReceipt.eventId === eventId) {
      reportReceipt = null;
      showToast('Event reported.', 'success');
    }
  }

  function trackWrite(promise) {
    const record = { account: boundAccount, settled: promise.catch(() => null) };
    pendingWrites.add(record);
    record.settled.then(() => pendingWrites.delete(record));
    return promise;
  }

  function requireSuccessfulResponse(response, data, account) {
    if (
      (response.status === 409 && data?.code === 'CALENDAR_ACCOUNT_CHANGED') ||
      (response.status === 401 && account !== 'guest') ||
      (response.status === 403 && ['ACCOUNT_BANNED', 'ACCOUNT_SUSPENDED'].includes(data?.code))
    ) {
      invalidate();
      throw stale();
    }
    if (!response.ok || data?.ok !== true) {
      throw Object.assign(
        new Error(data?.message || data?.error || 'Unable to complete this request.'),
        {
          status: response.status,
          data,
        }
      );
    }
  }

  async function verifyAfterMutation(version) {
    try {
      await verifyAccount(version);
    } catch (error) {
      if (!error.stale && version === generation) {
        conceal();
        sessionUnavailable();
      }
      throw stale();
    }
  }

  async function apiFetch(url, version, { onAcknowledged, ...options } = {}) {
    const mutation = (options.method || 'GET') !== 'GET';
    requireCurrent(version);
    const account = boundAccount;
    if (!account) {
      throw stale();
    }
    if (mutation) {
      await verifyAccount(version);
      if (account === 'guest') {
        throw Object.assign(new Error('Sign in to continue.'), { status: 401 });
      }
    }
    async function send(refresh) {
      const headers = { 'X-Public-Calendar-Account': account };
      if (mutation) {
        headers['Content-Type'] = 'application/json';
        headers['X-CSRF-Token'] = await csrfToken(refresh);
      }
      requireCurrent(version);
      const response = await fetch(url, { ...requestOptions(), ...options, headers });
      return { response, data: await response.json().catch(() => null) };
    }
    let { response, data } = await send(false);
    if (
      mutation &&
      response.status === 403 &&
      data?.errorType === 'CSRFError' &&
      data.canRetry === true
    ) {
      await verifyAccount(version);
      ({ response, data } = await send(true));
    }
    if (response.ok && data?.ok === true && !invalidated && account === boundAccount) {
      onAcknowledged?.(data);
    }
    requireCurrent(version);
    requireSuccessfulResponse(response, data, account);
    if (mutation) {
      await verifyAfterMutation(version);
    }
    return data;
  }

  function updateSeo(event, image) {
    document.title = `${event.title} | NowTrades`;
    document.getElementById('event-title').textContent = event.title;
    if (document.querySelector('meta[name="ef-server-seo"][content="event"]')) {
      return;
    }
    setMeta('description', (event.description || `Public event: ${event.title}`).slice(0, 160));
    setProperty('og:title', event.title);
    setProperty(
      'og:description',
      (event.description || 'View this public event on NowTrades.').slice(0, 180)
    );
    setMeta('twitter:card', image ? 'summary_large_image' : 'summary');
    if (image) {
      setProperty('og:image', image);
    }
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) {
      canonical.href = location.origin + location.pathname;
    }

    const schema = {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: event.title,
      startDate: event.startDate,
      endDate: event.endDate,
      eventStatus:
        event.status === 'cancelled'
          ? 'https://schema.org/EventCancelled'
          : 'https://schema.org/EventScheduled',
      location: {
        '@type': event.isOnline ? 'VirtualLocation' : 'Place',
        name: locationSummary(event),
        url: safeUrl(event.onlineUrl) || undefined,
      },
      description: event.description,
      image: image ? [image] : undefined,
      organizer: {
        '@type': 'Organization',
        name: event.organiserName || 'NowTrades trade business',
      },
    };
    const script = document.createElement('script');
    document.getElementById('event-client-schema')?.remove();
    script.id = 'event-client-schema';
    script.type = 'application/ld+json';
    script.textContent = JSON.stringify(schema);
    document.head.appendChild(script);
  }

  function reportKey(account, eventId) {
    return JSON.stringify([account, eventId]);
  }

  function updateReportAction() {
    if (!currentEvent || !boundAccount) {
      return;
    }
    const button = document.querySelector('[data-event-action="report"]');
    if (!button) {
      return;
    }
    const key = reportKey(boundAccount, currentEvent.id);
    const confirmed = confirmedReports.has(key);
    const pending = pendingReports.has(key);
    button.disabled = confirmed || pending;
    button.textContent = confirmed
      ? 'Report submitted'
      : pending
        ? 'Reporting event…'
        : 'Report this event';
  }

  function renderEvent(event) {
    currentEvent = event;
    const panel = document.getElementById('event-panel');
    const image = safeUrl(event.featuredImageUrl) || safeUrl(event.imageUrl);
    const bookingUrl = safeUrl(event.externalBookingUrl);
    const saveLabel = event.savedByMe ? 'Remove from calendar' : 'Add to calendar';
    const saveAction = event.savedByMe ? 'unsave' : 'save';
    const cancelled = event.status === 'cancelled';

    updateSeo(event, image);
    panel.innerHTML = `
      ${image ? `<img class="event-image" src="${esc(image)}" alt="${esc(`${event.title} event image`)}" loading="eager" decoding="async">` : '<div class="event-image">📅</div>'}
      <div class="event-body">
        ${cancelled ? `<div class="event-cancelled">This event has been cancelled${event.cancelledReason ? `: ${esc(event.cancelledReason)}` : ''}.</div>` : ''}
        <div class="event-badges">
          <span class="event-badge">${esc(event.eventType || event.category || 'Event')}</span>
          ${event.priceType === 'free' ? '<span class="event-badge">Free</span>' : ''}
          ${event.bookingRequired ? '<span class="event-badge">Booking required</span>' : ''}
        </div>
        <div class="event-grid">
          <div>
            <!-- title intentionally omitted: the hero <h1> above already
                 shows event.title, and repeating it read as a duplicate -->
            <p><strong>When:</strong> ${esc(formatDate(event.startDate))}${event.endDate ? ` – ${esc(formatDate(event.endDate))}` : ''}</p>
            <p><strong>Where:</strong> ${esc(locationSummary(event))}</p>
            ${event.description ? `<p>${esc(event.description)}</p>` : ''}
            ${event.accessibilityNotes ? `<p><strong>Accessibility:</strong> ${esc(event.accessibilityNotes)}</p>` : ''}
            ${event.parkingInfo ? `<p><strong>Parking:</strong> ${esc(event.parkingInfo)}</p>` : ''}
            <div class="event-actions">
              ${cancelled ? '' : `<button class="ef-btn ef-btn-primary" type="button" data-event-action="${saveAction}">${saveLabel}</button>`}
              <a class="ef-btn ef-btn-secondary" href="/api/v1/public-calendar/events/${encodeURIComponent(event.id)}/ics">Download calendar file (.ics)</a>
              ${bookingUrl ? `<a class="ef-btn ef-btn-secondary" href="${esc(bookingUrl)}" target="_blank" rel="noopener noreferrer">Book / more info</a>` : ''}
              <button class="ef-btn ef-btn-secondary" type="button" data-event-action="report">Report this event</button>
            </div>
            ${cancelled ? '<p>This is a one-off calendar file. Update or remove previously imported entries in your calendar yourself.</p>' : ''}
          </div>
          <aside class="event-side">
            <p><strong>Organiser</strong></p>
            <p>${esc(event.organiserName || 'NowTrades trade business')}</p>
            ${event.contactEmail ? `<p>${esc(event.contactEmail)}</p>` : ''}
            ${event.contactPhone ? `<p>${esc(event.contactPhone)}</p>` : ''}
            ${ticketPriceLabel(event) ? `<p><strong>${event.priceType === 'donation' ? 'Suggested donation' : 'Ticket price'}:</strong> ${esc(ticketPriceLabel(event))}</p>` : ''}
          </aside>
        </div>
      </div>`;
    updateReportAction();
    panel.querySelectorAll('[data-event-action]').forEach(button => {
      button.addEventListener('click', () => handleEventAction(button));
    });
  }

  async function handleEventAction(button) {
    if (!currentEvent) {
      return;
    }
    const action = button.dataset.eventAction;
    const version = generation;
    if (boundAccount === 'guest') {
      window.location.assign(`/auth?redirect=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    if (action === 'report') {
      reportEvent(version);
      return;
    }
    button.disabled = true;
    const operation = apiFetch(
      `/api/v1/public-calendar/events/${encodeURIComponent(currentEvent.id)}/save`,
      version,
      {
        method: action === 'save' ? 'POST' : 'DELETE',
        body: '{}',
      }
    );
    try {
      await trackWrite(operation);
      requireCurrent(version);
      currentEvent.savedByMe = action === 'save';
      showToast(
        action === 'save'
          ? 'Saved to your planning calendar'
          : 'Removed from your planning calendar',
        'success'
      );
      renderEvent(currentEvent);
    } catch (err) {
      if (err.stale || version !== generation) {
        return;
      }
      if (err.status === 401) {
        window.location.href = `/auth?redirect=${encodeURIComponent(window.location.pathname)}`;
        return;
      }
      showToast(err.data?.error || 'Unable to update saved event', 'error');
      button.disabled = false;
    }
  }

  function reportEvent(version, restoredDraft = null) {
    if (!currentEvent || !boundAccount || version !== generation) {
      return;
    }
    const eventId = currentEvent.id;
    const account = boundAccount;
    const key = reportKey(account, eventId);
    if (pendingReports.has(key) || confirmedReports.has(key)) {
      return;
    }
    activeModal?.();
    const overlay = document.createElement('dialog');
    overlay.className = 'event-report-modal event-report-overlay';
    overlay.setAttribute('aria-labelledby', 'event-report-title');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
        <form class="event-report-card" id="event-report-form">
          <h2 id="event-report-title">Report this event</h2>
          <div class="event-report-field">
            <label for="event-report-reason">Reason</label>
            <select id="event-report-reason" required>
              <option>Incorrect information</option>
              <option>Spam or advertising</option>
              <option>Event no longer exists</option>
              <option>Inappropriate content</option>
              <option>Duplicate event</option>
              <option>Other</option>
            </select>
          </div>
          <div class="event-report-field">
            <label for="event-report-notes">Notes for admin <span style="color:#64748b;font-weight:500;">(optional)</span></label>
            <textarea id="event-report-notes" rows="4" maxlength="500" placeholder="Add any helpful details…"></textarea>
          </div>
          <div class="event-report-actions">
            <button type="button" class="ef-btn ef-btn-secondary" data-report-cancel>Cancel</button>
            <button type="submit" class="ef-btn ef-btn-primary">Submit report</button>
          </div>
        </form>`;
    if (restoredDraft) {
      overlay.querySelector('#event-report-reason').value = restoredDraft.reason;
      overlay.querySelector('#event-report-notes').value = restoredDraft.notes;
    }
    document.body.appendChild(overlay);
    const close = () => {
      activeModal = null;
      overlay.close();
      overlay.remove();
    };
    activeModal = close;
    overlay.addEventListener('cancel', event => {
      event.preventDefault();
      close();
    });
    overlay.showModal();
    overlay.addEventListener('click', event => {
      if (event.target === overlay) {
        close();
      }
    });
    overlay.querySelector('[data-report-cancel]').addEventListener('click', () => close());
    const submit = overlay.querySelector('[type="submit"]');
    const feedback = document.createElement('p');
    feedback.setAttribute('role', 'alert');
    feedback.hidden = true;
    submit.parentElement.before(feedback);
    overlay.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault();
      if (
        submit.disabled ||
        version !== generation ||
        pendingReports.has(key) ||
        confirmedReports.has(key)
      ) {
        return;
      }
      const report = {
        reason: overlay.querySelector('#event-report-reason').value,
        notes: overlay.querySelector('#event-report-notes').value || '',
      };
      pendingReports.add(key);
      updateReportAction();
      submit.disabled = true;
      feedback.hidden = true;
      try {
        const data = await trackWrite(
          apiFetch(
            `/api/v1/public-calendar/events/${encodeURIComponent(eventId)}/report`,
            version,
            {
              method: 'POST',
              body: JSON.stringify(report),
              onAcknowledged: receipt => {
                if (receipt.ticketId || receipt.report?.id) {
                  confirmedReports.add(key);
                  reportReceipt = { account, eventId };
                }
              },
            }
          )
        );
        if (!data.ticketId && !data.report?.id) {
          throw new Error('No report confirmation was received.');
        }
        if (activeModal === close) {
          close();
        }
        showReportReceipt(eventId);
      } catch (error) {
        if (error.stale || version !== generation) {
          return;
        }
        const reason =
          error.data?.details?.[0] ||
          error.data?.error ||
          error.message ||
          'Unable to report event.';
        if (overlay.isConnected) {
          feedback.textContent = reason;
          feedback.hidden = false;
          submit.disabled = false;
        } else {
          showToast(reason, 'error');
        }
      } finally {
        pendingReports.delete(key);
        updateReportAction();
      }
    });
    overlay.querySelector('#event-report-reason').focus();
  }

  // Remove the previous viewer's page before any asynchronous account check.
  // Form fields are retained only in this document's memory, never in storage.
  function conceal() {
    generation++;
    const form = document.getElementById('event-report-form');
    if (form && currentEvent && !form.querySelector('[type="submit"]').disabled) {
      draft = {
        account: boundAccount,
        eventId: currentEvent.id,
        reason: form.querySelector('#event-report-reason').value,
        notes: form.querySelector('#event-report-notes').value,
      };
    }
    resetEvent();
    message('Checking session', 'Checking which account can view this event.');
  }

  async function init() {
    if (invalidated || cacheSuspended || !document.getElementById('event-panel')) {
      return;
    }
    const version = ++generation;
    let verified = false;
    try {
      const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
      const account = await verifyAccount(version);
      requireCurrent(version);
      boundAccount = account;
      verified = true;
      const outstanding = [...pendingWrites].filter(record => record.account === account);
      if (outstanding.length) {
        message('Updating event', 'Waiting for your previous action to finish.');
        await Promise.all(outstanding.map(record => record.settled));
        requireCurrent(version);
      }
      const data = await apiFetch(
        `/api/v1/public-calendar/events/${encodeURIComponent(slug)}`,
        version
      );
      requireCurrent(version);
      if (
        typeof data.event?.id !== 'string' ||
        !data.event.id ||
        typeof data.event.title !== 'string' ||
        !data.event.title.trim()
      ) {
        throw new Error('Unexpected event response');
      }
      renderEvent(data.event);
      showReportReceipt(data.event.id);
      if (draft && draft.account === account && draft.eventId === data.event.id) {
        reportEvent(version, draft);
      }
      draft = null;
    } catch (err) {
      if (err.stale || version !== generation) {
        return;
      }
      resetEvent();
      if (!verified) {
        sessionUnavailable();
      } else if (err.status === 404) {
        draft = null;
        message('Event not found', 'This event is unavailable or no longer public.');
      } else {
        message('Event unavailable', 'We couldn’t load this event. Please try again.', true);
      }
    }
  }

  function revalidate() {
    if (invalidated || !document.getElementById('event-panel')) {
      return;
    }
    conceal();
    if (!document.hidden && !cacheSuspended) {
      init();
    }
  }

  window.addEventListener('storage', event => {
    if (event.key === null || ['eventflow_logout', 'user', 'ef_auth_hint'].includes(event.key)) {
      revalidate();
    }
  });
  window.addEventListener('eventflow-logout-confirmed', invalidate);
  window.addEventListener('pagehide', event => {
    // The back-forward cache can preserve private DOM after a session change.
    if (event.persisted && !invalidated) {
      cacheSuspended = true;
      conceal();
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && cacheSuspended && !invalidated) {
      cacheSuspended = false;
      init();
    }
  });
  document.addEventListener('visibilitychange', revalidate);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
