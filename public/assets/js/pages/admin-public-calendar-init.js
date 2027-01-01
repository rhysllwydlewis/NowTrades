'use strict';
(function () {
  const API_BASE = '/api/v1/public-calendar';
  let events = [];
  let requests = [];
  let featureFlags = null;
  let editingEvent = null;
  let eventOffset = 0;
  let eventTotal = 0;
  let eventLoadToken = 0;
  let modalTrigger = null;
  let formBaseline = '';
  let savingEvent = false;
  let confirmingClose = false;
  const UK_DATE_TIME = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const PAGE_SIZE = 25;
  const LOCATION_INPUTS = {
    venueName: 'eventFormVenue',
    addressLine1: 'eventFormAddress1',
    addressLine2: 'eventFormAddress2',
    townCity: 'eventFormTown',
    county: 'eventFormCounty',
    postcode: 'eventFormPostcode',
  };

  function structuredLocation(event) {
    return Object.keys(LOCATION_INPUTS)
      .map(field => event[field])
      .filter(Boolean)
      .join(', ');
  }

  function locationFormFields() {
    return Object.fromEntries(
      Object.entries(LOCATION_INPUTS).map(([field, id]) => [
        field,
        document.getElementById(id).value.trim(),
      ])
    );
  }

  function syncLocationInput() {
    document.getElementById('eventFormLocation').disabled = Boolean(
      structuredLocation(locationFormFields())
    );
  }

  function syncTicketPrice() {
    const input = document.getElementById('eventFormTicketPrice');
    input.disabled = !['paid', 'donation'].includes(
      document.getElementById('eventFormPriceType').value
    );
    if (input.disabled) {
      input.value = '';
    }
  }

  function esc(value) {
    return AdminShared.escapeHtml(value || '');
  }

  function formatDate(iso) {
    return iso ? AdminShared.formatDate(iso) : '—';
  }

  function toDatetimeLocal(iso) {
    if (iso === null || iso === undefined || iso === '') {
      return '';
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const parts = Object.fromEntries(
      UK_DATE_TIME.formatToParts(date).map(part => [part.type, part.value])
    );
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }

  // Send new wall times to the server as UK local values. Preserve the exact
  // stored instant for an unchanged field, including an explicit autumn DST fold.
  function calendarDateInput(id, original) {
    const value = document.getElementById(id).value;
    if (!value) {
      return { value: '', instant: null };
    }
    if (original && value === toDatetimeLocal(original)) {
      return { value: original, instant: Date.parse(original) };
    }
    const utc = Date.parse(`${value}:00Z`);
    const matches = [utc, utc - 3600000].filter(
      candidate => Number.isFinite(candidate) && toDatetimeLocal(candidate) === value
    );
    return { value, instant: matches.length === 1 ? matches[0] : null };
  }

  function snapshotEventForm() {
    return JSON.stringify(
      Array.from(
        document.querySelectorAll(
          '#adminCalendarEventForm input, #adminCalendarEventForm select, #adminCalendarEventForm textarea'
        )
      ).map(control => [control.id, control.type === 'checkbox' ? control.checked : control.value])
    );
  }

  function badge(value) {
    const safe = esc(value || 'unknown');
    const statusClass = String(value || 'unknown').replace(/[^a-z_]/g, '');
    return `<span class="calendar-admin-badge calendar-admin-badge--${statusClass}">${safe.replace(/_/g, ' ')}</span>`;
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  }

  function showLoading(containerId, message) {
    const container = document.getElementById(containerId);
    if (container) {
      container.innerHTML = `<div class="calendar-admin-empty">${esc(message || 'Loading…')}</div>`;
    }
  }

  function showToast(message, type = 'success') {
    if (AdminShared.showToast) {
      AdminShared.showToast(message, type);
    }
  }

  function api(url, method = 'GET', body = null) {
    return AdminShared.api(url, method, body);
  }

  function buildEventQuery() {
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(eventOffset),
      status: document.getElementById('eventStatusFilter')?.value || 'all',
      includePast: document.getElementById('eventIncludePastFilter')?.value || 'true',
    });
    const q = document.getElementById('eventSearchFilter')?.value.trim();
    const eventType = document.getElementById('eventTypeFilter')?.value.trim();
    const county = document.getElementById('eventCountyFilter')?.value.trim();
    if (q) {
      params.set('q', q);
    }
    if (eventType) {
      params.set('eventType', eventType);
    }
    if (county) {
      params.set('location', county);
    }
    return params;
  }

  async function loadStats() {
    try {
      const [allData, publishedData, requestsData] = await Promise.all([
        api(`${API_BASE}/events?status=all&includePast=true&limit=1`),
        api(`${API_BASE}/events?status=published&includePast=true&limit=1`),
        api(`${API_BASE}/publisher-requests?status=pending`),
      ]);
      document.getElementById('adminCalendarTotalEvents').textContent = allData.total || 0;
      document.getElementById('adminCalendarPublishedEvents').textContent =
        publishedData.total || 0;
      document.getElementById('adminCalendarPendingRequests').textContent = requestsData.total || 0;
    } catch (err) {
      console.warn('Failed to load calendar stats:', err.message);
      [
        'adminCalendarTotalEvents',
        'adminCalendarPublishedEvents',
        'adminCalendarPendingRequests',
      ].forEach(id => {
        document.getElementById(id).textContent = '—';
      });
    }
  }

  async function loadEvents() {
    const token = ++eventLoadToken;
    showLoading('adminCalendarEventsContainer', 'Loading calendar events…');
    try {
      const data = await api(`${API_BASE}/events?${buildEventQuery()}`);
      if (token !== eventLoadToken) {
        return;
      }
      events = data.events || [];
      eventTotal = Number(data.total) || 0;
      if (eventOffset >= eventTotal && eventOffset > 0) {
        eventOffset = Math.max(0, Math.ceil(eventTotal / PAGE_SIZE) - 1) * PAGE_SIZE;
        await loadEvents();
        return;
      }
      renderEvents();
    } catch (err) {
      if (token !== eventLoadToken) {
        return;
      }
      document.getElementById('adminCalendarEventsContainer').innerHTML =
        '<div class="calendar-admin-empty" role="alert">Failed to load calendar events. Please try refreshing.</div>';
      document.getElementById('adminCalendarResultCount').textContent = '';
      document.getElementById('adminCalendarPagination').replaceChildren();
    }
  }

  function renderEvents() {
    const container = document.getElementById('adminCalendarEventsContainer');
    document.getElementById('adminCalendarResultCount').textContent = eventTotal
      ? `Showing ${eventOffset + 1}–${eventOffset + events.length} of ${eventTotal} events`
      : '0 events';
    const pagination = document.getElementById('adminCalendarPagination');
    pagination.replaceChildren();
    if (eventTotal > PAGE_SIZE) {
      const previous = document.createElement('button');
      previous.type = 'button';
      previous.textContent = 'Previous';
      previous.disabled = eventOffset === 0;
      previous.addEventListener('click', () => {
        eventOffset -= PAGE_SIZE;
        loadEvents();
      });
      const label = document.createElement('span');
      label.textContent = `Page ${Math.floor(eventOffset / PAGE_SIZE) + 1} of ${Math.ceil(eventTotal / PAGE_SIZE)}`;
      const next = document.createElement('button');
      next.type = 'button';
      next.textContent = 'Next';
      next.disabled = eventOffset + PAGE_SIZE >= eventTotal;
      next.addEventListener('click', () => {
        eventOffset += PAGE_SIZE;
        loadEvents();
      });
      pagination.append(previous, label, next);
    }
    if (!events.length) {
      container.innerHTML =
        '<div class="calendar-admin-empty">No events match these filters. Try all dates or clear the filters.</div>';
      return;
    }

    container.innerHTML = `
      <table class="calendar-admin-table">
        <thead><tr><th>Event</th><th>Date</th><th>Type</th><th>Status</th><th>Location</th><th>Saves</th><th>Actions</th></tr></thead>
        <tbody>
          ${events
            .map(
              event => `
                <tr>
                  <td><strong>${esc(event.title)}</strong><div class="small">${esc(event.organiserName || event.supplierId || '—')}</div></td>
                  <td>${formatDate(event.startDate)}</td>
                  <td>${esc(event.eventType || event.category || 'Other')}</td>
                  <td>${badge(event.status || 'published')}</td>
                  <td>${esc(structuredLocation(event) || event.location || '—')}</td>
                  <td>${Number(event.savesCount || 0)}</td>
                  <td><div class="calendar-admin-actions-inline">
                    <button class="ef-cta btn-sm" data-event-action="edit" data-id="${esc(event.id)}">Edit</button>
                    ${['published', 'cancelled'].includes(event.status) ? `<a class="ef-cta btn-sm" href="/events/${encodeURIComponent(event.slug || event.id)}" target="_blank" rel="noopener noreferrer">View</a>` : ''}
                    <a class="ef-cta btn-sm" href="${API_BASE}/events/${encodeURIComponent(event.id)}/ics">ICS</a>
                    ${event.status !== 'published' ? `<button class="ef-cta btn-sm btn-success" data-event-action="status" data-status="published" data-id="${esc(event.id)}">Publish</button>` : `<button class="ef-cta btn-sm" data-event-action="status" data-status="draft" data-id="${esc(event.id)}">Unpublish</button>`}
                    ${event.status !== 'cancelled' ? `<button class="ef-cta btn-sm btn-danger" data-event-action="status" data-status="cancelled" data-id="${esc(event.id)}">Cancel</button>` : ''}
                    <button class="ef-cta btn-sm btn-danger" data-event-action="delete" data-id="${esc(event.id)}">Delete</button>
                  </div></td>
                </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
    container.querySelectorAll('[data-event-action]').forEach(button => {
      button.addEventListener('click', () => handleEventAction(button));
    });
  }

  async function loadRequests() {
    const container = document.getElementById('adminCalendarRequestsContainer');
    container.innerHTML = '<div class="calendar-admin-empty">Loading publishing requests…</div>';
    try {
      const data = await api(`${API_BASE}/publisher-requests?status=pending`);
      requests = data.requests || [];
      renderRequests();
    } catch (err) {
      container.innerHTML =
        '<div class="calendar-admin-empty" style="color:#dc2626;">Failed to load publishing requests.</div>';
    }
  }

  function renderRequests() {
    const container = document.getElementById('adminCalendarRequestsContainer');
    if (!requests.length) {
      container.innerHTML =
        '<div class="calendar-admin-empty">No pending publishing access requests.</div>';
      return;
    }
    container.innerHTML = requests
      .map(
        request => `
          <article class="cal-request-card">
            <div class="cal-request-card__header">
              <div>
                <h3 class="calendar-admin-panel__title">${esc(request.supplierName || request.supplierId)}</h3>
                <p class="calendar-admin-panel__subtitle">${esc(request.supplierCategory || 'Unknown category')} · ${formatDate(request.createdAt)}</p>
              </div>
              ${badge(request.status || 'pending')}
            </div>
            <p class="cal-request-card__reason">${esc(request.reason)}</p>
            <p class="small"><strong>Event types:</strong> ${esc(request.eventTypes || 'Not specified')} · <strong>Example:</strong> ${esc(request.exampleEventTitle || 'Not specified')} · <strong>Frequency:</strong> ${esc(request.expectedFrequency || 'Not specified')}</p>
            <div class="calendar-admin-actions-inline">
              <button class="ef-cta btn-sm btn-success" data-request-action="approve" data-id="${esc(request.id)}">Approve</button>
              <button class="ef-cta btn-sm btn-danger" data-request-action="reject" data-id="${esc(request.id)}">Reject</button>
              ${safeUrl(request.supportingUrl) ? `<a class="ef-cta btn-sm" href="${esc(safeUrl(request.supportingUrl))}" target="_blank" rel="noopener noreferrer">Supporting URL ↗</a>` : ''}
            </div>
          </article>`
      )
      .join('');
    container.querySelectorAll('[data-request-action]').forEach(button => {
      button.addEventListener('click', () => handleRequestAction(button));
    });
  }

  async function handleEventAction(button) {
    const id = button.dataset.id;
    const action = button.dataset.eventAction;
    const event = events.find(item => item.id === id);
    if (!event) {
      return;
    }
    if (action === 'edit') {
      openEventModal(event);
      return;
    }
    if (action === 'delete') {
      const confirmed = await AdminShared.showConfirmModal({
        title: 'Delete public event?',
        message: `Delete “${event.title}”? This also removes saves for this event.`,
        confirmText: 'Delete event',
        type: 'danger',
      });
      if (!confirmed) {
        return;
      }
      button.disabled = true;
      try {
        const receipt = await api(`${API_BASE}/events/${encodeURIComponent(id)}`, 'DELETE', {
          expectedUpdatedAt: event.updatedAt ?? null,
        });
        if (receipt?.ok !== true) {
          throw new Error('Event deletion could not be confirmed.');
        }
        showToast('Event deleted', 'success');
        await refreshAll();
      } catch (err) {
        showToast(err.message || 'Failed to delete event', 'error');
        button.disabled = false;
        if (/changed/i.test(err.message)) {
          await refreshAll();
        }
      }
      return;
    }
    if (action === 'status') {
      const status = button.dataset.status;
      const body = { status, expectedUpdatedAt: event.updatedAt ?? null };
      if (status === 'cancelled') {
        const result = await AdminShared.showInputModal({
          title: 'Cancel event',
          message:
            'Add an optional public cancellation reason. This does not remove previously imported entries from external calendars.',
          label: 'Cancellation reason',
          required: false,
          confirmText: 'Cancel event',
          type: 'textarea',
        });
        if (!result.confirmed) {
          return;
        }
        body.cancelledReason = result.value || '';
      }
      button.disabled = true;
      try {
        const receipt = await api(`${API_BASE}/events/${encodeURIComponent(id)}`, 'PUT', body);
        if (
          receipt?.ok !== true ||
          receipt.event?.id !== id ||
          receipt.event.status !== status ||
          !receipt.event.updatedAt
        ) {
          throw new Error('Event status could not be confirmed.');
        }
        showToast(`Event moved to ${status.replace(/_/g, ' ')}`, 'success');
        await refreshAll();
      } catch (err) {
        showToast(err.message || 'Failed to update event', 'error');
        button.disabled = false;
        if (/changed/i.test(err.message)) {
          await refreshAll();
        }
      }
    }
  }

  function openEventModal(event = null) {
    if (!document.getElementById('adminCalendarEventModal').hidden) {
      return;
    }
    editingEvent = event;
    document.getElementById('adminCalendarReviewLatest').hidden = true;
    document.getElementById('adminCalendarLatestSummary').hidden = true;
    document.getElementById('adminCalendarKeepDraft').hidden = true;
    modalTrigger = document.activeElement;
    document.getElementById('adminCalendarEventModalTitle').textContent = event
      ? 'Edit event'
      : 'Create event';
    document.getElementById('eventFormId').value = event?.id || '';
    document.getElementById('eventFormTitle').value = event?.title || '';
    document.getElementById('eventFormStatus').value = event?.status || 'published';
    document.getElementById('eventFormStart').value = toDatetimeLocal(event?.startDate);
    document.getElementById('eventFormEnd').value = toDatetimeLocal(event?.endDate);
    document.getElementById('eventFormType').value = event?.eventType || 'Other';
    for (const [field, id] of Object.entries(LOCATION_INPUTS)) {
      document.getElementById(id).value = event?.[field] || '';
    }
    document.getElementById('eventFormLocation').value =
      event && !structuredLocation(event) ? event.location || '' : '';
    syncLocationInput();
    document.getElementById('eventFormPriceType').value = event?.priceType || 'unknown';
    document.getElementById('eventFormTicketPrice').value = event?.ticketPrice ?? '';
    syncTicketPrice();
    document.getElementById('eventFormBookingRequired').value = event?.bookingRequired
      ? 'true'
      : 'false';
    document.getElementById('eventFormBookingUrl').value =
      event?.externalBookingUrl || event?.externalUrl || '';
    document.getElementById('eventFormImageUrl').value =
      event?.featuredImageUrl || event?.imageUrl || '';
    document.getElementById('eventFormDescription').value = event?.description || '';
    document.getElementById('eventFormCancelledReason').value = event?.cancelledReason || '';
    document.getElementById('adminCalendarEventFormError').style.display = 'none';
    formBaseline = snapshotEventForm();
    document.getElementById('adminCalendarEventModal').hidden = false;
    document.body.style.overflow = 'hidden';
    document.getElementById('eventFormTitle').focus();
  }

  function closeEventModal() {
    document.getElementById('adminCalendarEventModal').hidden = true;
    document.body.style.overflow = '';
    editingEvent = null;
    formBaseline = '';
    modalTrigger?.focus();
    modalTrigger = null;
  }

  async function requestCloseEventModal() {
    const modal = document.getElementById('adminCalendarEventModal');
    if (modal.hidden || savingEvent || confirmingClose) {
      return;
    }
    if (snapshotEventForm() === formBaseline) {
      closeEventModal();
      return;
    }
    if (typeof AdminShared.showConfirmModal !== 'function') {
      return;
    }
    confirmingClose = true;
    modal.setAttribute('aria-modal', 'false');
    try {
      const discard = await AdminShared.showConfirmModal({
        title: 'Discard unsaved event?',
        message: 'Your changes have not been saved.',
        confirmText: 'Discard',
        cancelText: 'Keep editing',
        type: 'warning',
      });
      if (discard) {
        closeEventModal();
      }
    } finally {
      confirmingClose = false;
      modal.setAttribute('aria-modal', 'true');
    }
  }

  function eventFormBody(start, end) {
    const locationFields = locationFormFields();
    const eventType = document.getElementById('eventFormType').value;
    return {
      title: document.getElementById('eventFormTitle').value,
      status: document.getElementById('eventFormStatus').value,
      startDate: start.value,
      endDate: end.value,
      eventType,
      category: eventType,
      ...locationFields,
      ...(structuredLocation(locationFields)
        ? {}
        : { location: document.getElementById('eventFormLocation').value }),
      priceType: document.getElementById('eventFormPriceType').value,
      ticketPrice: document.getElementById('eventFormTicketPrice').value || null,
      bookingRequired: document.getElementById('eventFormBookingRequired').value === 'true',
      externalBookingUrl: document.getElementById('eventFormBookingUrl').value,
      externalUrl: document.getElementById('eventFormBookingUrl').value,
      featuredImageUrl: document.getElementById('eventFormImageUrl').value,
      imageUrl: document.getElementById('eventFormImageUrl').value,
      description: document.getElementById('eventFormDescription').value,
      cancelledReason: document.getElementById('eventFormCancelledReason').value,
    };
  }

  async function submitEventForm(e) {
    e.preventDefault();
    if (savingEvent || confirmingClose) {
      return;
    }
    const errorEl = document.getElementById('adminCalendarEventFormError');
    const submitBtn = document.getElementById('adminCalendarEventSave');
    const modal = document.getElementById('adminCalendarEventModal');
    errorEl.style.display = 'none';
    const start = calendarDateInput('eventFormStart', editingEvent?.startDate);
    const end = calendarDateInput('eventFormEnd', editingEvent?.endDate);
    if (!Number.isFinite(start.instant) || (end.value && !Number.isFinite(end.instant))) {
      errorEl.textContent =
        'Choose a valid UK start and end time outside the repeated or skipped clock-change hour.';
      errorEl.style.display = 'block';
      document
        .getElementById(!Number.isFinite(start.instant) ? 'eventFormStart' : 'eventFormEnd')
        .focus();
      return;
    }
    if (end.value && end.instant < start.instant) {
      errorEl.textContent = 'End must be on or after the start date and time.';
      errorEl.style.display = 'block';
      document.getElementById('eventFormEnd').focus();
      return;
    }
    const body = eventFormBody(start, end);
    savingEvent = true;
    modal.setAttribute('aria-busy', 'true');
    const controls = Array.from(
      modal.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)'
      )
    );
    controls.forEach(control => {
      control.disabled = true;
    });
    submitBtn.textContent = 'Saving…';
    try {
      const wasEditing = Boolean(editingEvent);
      const original = editingEvent;
      if (original) {
        body.expectedUpdatedAt = original.updatedAt ?? null;
      }
      const receipt = original
        ? await api(`${API_BASE}/events/${encodeURIComponent(original.id)}`, 'PUT', body)
        : await api(`${API_BASE}/events`, 'POST', body);
      if (
        receipt?.ok !== true ||
        !receipt.event?.id ||
        (original && receipt.event.id !== original.id) ||
        receipt.event.status !== body.status ||
        typeof receipt.event.title !== 'string' ||
        !receipt.event.title ||
        !receipt.event.updatedAt
      ) {
        throw new Error('Event save could not be confirmed. Your draft is kept.');
      }
      closeEventModal();
      showToast(wasEditing ? 'Event updated' : 'Event created', 'success');
      await refreshAll();
    } catch (err) {
      errorEl.textContent = err.message || 'Failed to save event';
      if (editingEvent && /changed/i.test(err.message)) {
        errorEl.textContent +=
          ' Your draft is kept. Review the current event before deciding again.';
        document.getElementById('adminCalendarReviewLatest').hidden = false;
      }
      errorEl.style.display = 'block';
    } finally {
      savingEvent = false;
      modal.setAttribute('aria-busy', 'false');
      controls.forEach(control => {
        control.disabled = false;
      });
      submitBtn.textContent = 'Save event';
    }
  }

  async function reviewLatestEvent() {
    const original = editingEvent;
    if (!original) {
      return;
    }
    const review = document.getElementById('adminCalendarReviewLatest');
    const summary = document.getElementById('adminCalendarLatestSummary');
    const keep = document.getElementById('adminCalendarKeepDraft');
    review.disabled = true;
    keep.hidden = true;
    try {
      const receipt = await api(`${API_BASE}/events/${encodeURIComponent(original.id)}`);
      if (editingEvent !== original) {
        return;
      }
      const latest = receipt.event;
      if (
        receipt.ok !== true ||
        latest?.id !== original.id ||
        !Object.hasOwn(latest, 'updatedAt')
      ) {
        throw new Error('Current event could not be confirmed.');
      }
      const fields = [
        'title',
        'status',
        'startDate',
        'endDate',
        'eventType',
        'venueName',
        'addressLine1',
        'addressLine2',
        'location',
        'townCity',
        'county',
        'postcode',
        'priceType',
        'ticketPrice',
        'bookingRequired',
        'externalBookingUrl',
        'featuredImageUrl',
        'description',
        'cancelledReason',
      ];
      const changes = fields
        .filter(key => (latest[key] ?? '') !== (original[key] ?? ''))
        .map(key => `${key}: ${String(latest[key] ?? '—')}`);
      summary.textContent = `Current saved changes: ${changes.length ? changes.join(' | ') : 'Revision changed; listed event fields are unchanged.'}`;
      summary.hidden = false;
      keep.hidden = false;
      keep.onclick = () => {
        if (editingEvent !== original) {
          return;
        }
        editingEvent = latest;
        summary.textContent = 'Latest revision selected. Review your retained draft before saving.';
        keep.hidden = true;
        review.hidden = true;
        document.getElementById('adminCalendarEventFormError').style.display = 'none';
      };
    } catch (err) {
      if (editingEvent === original) {
        summary.textContent = err.message || 'Could not load current event.';
        summary.hidden = false;
      }
    } finally {
      review.disabled = false;
    }
  }

  async function handleRequestAction(button) {
    const id = button.dataset.id;
    const action = button.dataset.requestAction;
    const request = requests.find(item => item.id === id);
    if (!request) {
      return;
    }
    let reason = 'Approved for shared calendar publishing';
    if (action === 'reject') {
      const result = await AdminShared.showInputModal({
        title: 'Reject publishing request',
        message: 'Add an optional note for the supplier and audit trail.',
        label: 'Rejection reason',
        required: false,
        confirmText: 'Reject request',
        type: 'textarea',
      });
      if (!result.confirmed) {
        return;
      }
      reason = result.value || '';
    }
    button.disabled = true;
    try {
      const receipt = await api(
        `${API_BASE}/publisher-requests/${encodeURIComponent(id)}/${action}`,
        'POST',
        {
          reason,
          expectedUpdatedAt: request.updatedAt ?? null,
        }
      );
      const status = action === 'approve' ? 'approved' : 'rejected';
      if (
        receipt?.ok !== true ||
        receipt.request?.id !== id ||
        receipt.request.status !== status ||
        typeof receipt.changed !== 'boolean' ||
        typeof receipt.canPublish !== 'boolean'
      ) {
        throw new Error('Publishing decision could not be confirmed.');
      }
      showToast(
        `${receipt.changed ? 'Publishing request' : 'Request already'} ${status}. Current permission: ${receipt.canPublish ? 'can publish' : 'read-only'}.`,
        'success'
      );
      await refreshAll();
    } catch (err) {
      showToast(err.message || 'Failed to update request', 'error');
      button.disabled = false;
      await loadRequests();
    }
  }

  function updateApprovalSettingUi() {
    const toggle = document.getElementById('adminCalendarRequireApproval');
    const status = document.getElementById('adminCalendarApprovalStatus');
    const mode = document.getElementById('adminCalendarApprovalMode');
    if (!toggle || !status || !featureFlags) {
      return;
    }
    const manualApproval = featureFlags.requirePublicCalendarApproval === true;
    toggle.checked = manualApproval;
    toggle.disabled = false;
    status.textContent = manualApproval
      ? 'Manual approval is ON — new supplier-created public events are held as pending review until an admin publishes them.'
      : 'Auto-publish is ON — authorised suppliers can publish public events immediately.';
    if (mode) {
      mode.textContent = manualApproval ? 'Manual approval mode' : 'Auto-publish mode';
      mode.classList.toggle('calendar-admin-mode-pill--manual', manualApproval);
      mode.classList.toggle('calendar-admin-mode-pill--auto', !manualApproval);
    }
  }

  async function loadApprovalSetting() {
    const status = document.getElementById('adminCalendarApprovalStatus');
    try {
      featureFlags = await api('/api/admin/settings/features');
      updateApprovalSettingUi();
    } catch (err) {
      if (status) {
        status.textContent = 'Failed to load approval setting.';
      }
      document.getElementById('adminCalendarApprovalMode').textContent = 'Setting unavailable';
      document.getElementById('adminCalendarRequireApproval').disabled = true;
    }
  }

  async function handleApprovalToggle(e) {
    const toggle = e.currentTarget;
    const nextValue = toggle.checked;
    const previousValue = featureFlags?.requirePublicCalendarApproval === true;
    const status = document.getElementById('adminCalendarApprovalStatus');
    const mode = document.getElementById('adminCalendarApprovalMode');
    toggle.disabled = true;
    if (status) {
      status.textContent = 'Saving approval setting…';
    }
    if (mode) {
      mode.textContent = 'Saving mode…';
    }
    try {
      if (!featureFlags) {
        featureFlags = await api('/api/admin/settings/features');
      }
      const result = await api('/api/admin/settings/features', 'PUT', {
        requirePublicCalendarApproval: nextValue,
      });
      featureFlags = result.features || {
        ...featureFlags,
        requirePublicCalendarApproval: nextValue,
      };
      updateApprovalSettingUi();
      showToast(nextValue ? 'Manual event approval enabled' : 'Auto-publish enabled', 'success');
    } catch (err) {
      toggle.checked = previousValue;
      updateApprovalSettingUi();
      if (status) {
        status.textContent = 'Failed to save approval setting. Please try again.';
      }
      showToast(err.message || 'Failed to save approval setting', 'error');
    } finally {
      toggle.disabled = false;
    }
  }

  async function refreshAll() {
    await Promise.all([loadStats(), loadEvents(), loadRequests(), loadApprovalSetting()]);
  }

  function setupListeners() {
    document
      .getElementById('adminCalendarCreateBtn')
      ?.addEventListener('click', () => openEventModal());
    document.getElementById('adminCalendarRefreshEvents')?.addEventListener('click', loadEvents);
    document
      .getElementById('adminCalendarRefreshRequests')
      ?.addEventListener('click', loadRequests);
    document.getElementById('adminCalendarFilters')?.addEventListener('submit', e => {
      e.preventDefault();
      eventOffset = 0;
      loadEvents();
    });
    document.getElementById('adminCalendarClearFilters')?.addEventListener('click', () => {
      document.getElementById('adminCalendarFilters').reset();
      eventOffset = 0;
      loadEvents();
    });
    document
      .getElementById('adminCalendarRequireApproval')
      ?.addEventListener('change', handleApprovalToggle);
    document.getElementById('adminCalendarEventForm')?.addEventListener('submit', submitEventForm);
    Object.values(LOCATION_INPUTS).forEach(id =>
      document.getElementById(id)?.addEventListener('input', syncLocationInput)
    );
    document.getElementById('eventFormPriceType')?.addEventListener('change', syncTicketPrice);
    document
      .getElementById('adminCalendarReviewLatest')
      ?.addEventListener('click', reviewLatestEvent);
    document
      .getElementById('adminCalendarEventModalClose')
      ?.addEventListener('click', requestCloseEventModal);
    document
      .getElementById('adminCalendarEventCancel')
      ?.addEventListener('click', requestCloseEventModal);
    document.getElementById('adminCalendarEventModal')?.addEventListener('click', e => {
      if (e.target.id === 'adminCalendarEventModal') {
        requestCloseEventModal();
      }
    });
    document.addEventListener(
      'keydown',
      e => {
        const modal = document.getElementById('adminCalendarEventModal');
        if (
          modal.hidden ||
          confirmingClose ||
          document.querySelector('.admin-modal-overlay[aria-modal="true"]')
        ) {
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          requestCloseEventModal();
          return;
        }
        if (e.key !== 'Tab') {
          return;
        }
        const focusable = [
          ...modal.querySelectorAll(
            'button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
          ),
        ].filter(control => control.tabIndex >= 0 && control.getClientRects().length);
        if (!focusable.length) {
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      },
      true
    );
  }

  async function init() {
    setupListeners();
    await refreshAll();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
