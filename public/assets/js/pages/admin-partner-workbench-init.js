'use strict';

(function () {
  const endpoint = '/api/admin/partner-abuse/workbench';
  const byId = id => document.getElementById(id);
  let started = false;

  function dateLabel(value) {
    const time = Date.parse(value);
    return Number.isFinite(time)
      ? new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/London',
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(time)
      : '—';
  }

  function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = String(value ?? '—');
    row.append(cell);
    return cell;
  }

  function start() {
    if (started) {
      return;
    }
    started = true;
    const kind = byId('prw-kind');
    const filter = byId('prw-status-filter');
    const queue = byId('prw-rows');
    const previous = byId('prw-previous');
    const next = byId('prw-next');
    const selected = byId('prw-selected');
    const form = byId('prw-form');
    const decision = byId('prw-decision');
    const note = byId('prw-note');
    const reviewStatus = byId('prw-review-status');
    let currentPage = 1;
    let loadVersion = 0;
    let detailVersion = 0;
    let appeal = null;
    let saving = false;
    let discarding = false;

    function setQueueStatus(message) {
      byId('prw-queue-status').textContent = message;
    }

    function showQueueMessage(message) {
      queue.replaceChildren();
      const row = document.createElement('tr');
      const cell = addCell(row, message);
      cell.colSpan = 4;
      queue.append(row);
    }

    function renderQueue(data, selectedKind) {
      queue.replaceChildren();
      if (!data.items.length) {
        showQueueMessage('No records found.');
      }
      for (const item of data.items) {
        const row = document.createElement('tr');
        addCell(row, item.id);
        addCell(row, item.status || 'Unknown');
        addCell(row, dateLabel(item.createdAt));
        const action = addCell(row, '');
        if (selectedKind === 'appeals' && typeof item.id === 'string' && item.id) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'ef-cta pcr-btn';
          button.textContent = 'Review';
          button.dataset.appealId = item.id;
          button.setAttribute('aria-label', `Review appeal ${item.id}`);
          button.addEventListener('click', () => openAppeal(item.id));
          action.append(button);
        } else if (selectedKind === 'overrides') {
          action.textContent = item.revokedAt
            ? `Revoked ${dateLabel(item.revokedAt)}`
            : `Expires ${dateLabel(item.expiresAt)}`;
        } else {
          action.textContent = 'Reference only';
        }
        queue.append(row);
      }
    }

    async function loadQueue(page = currentPage) {
      const version = ++loadVersion;
      const selectedKind = kind.value;
      previous.disabled = true;
      next.disabled = true;
      byId('prw-status-wrap').hidden = selectedKind !== 'appeals';
      setQueueStatus('Loading…');
      showQueueMessage('Loading…');
      const params = new URLSearchParams({ kind: selectedKind, page: String(page) });
      if (selectedKind === 'appeals' && filter.value) {
        params.set('status', filter.value);
      }
      try {
        const data = await AdminShared.api(`${endpoint}?${params}`);
        if (version !== loadVersion) {
          return;
        }
        if (
          !Array.isArray(data.items) ||
          !Number.isSafeInteger(data.total) ||
          !Number.isSafeInteger(data.page) ||
          !Number.isSafeInteger(data.totalPages)
        ) {
          throw new Error('Review queue unavailable.');
        }
        currentPage = data.page;
        previous.disabled = data.page <= 1;
        next.disabled = data.page >= data.totalPages;
        setQueueStatus(`Page ${data.page} of ${data.totalPages} · ${data.total} total`);
        renderQueue(data, selectedKind);
      } catch {
        if (version === loadVersion) {
          setQueueStatus('Review queue unavailable.');
          showQueueMessage('Could not load review records. Refresh to try again.');
        }
      }
    }

    async function canDiscard() {
      if (!appeal || (decision.value === appeal.status && note.value === appeal.internalNote)) {
        return true;
      }
      if (discarding) {
        return false;
      }
      discarding = true;
      try {
        return await AdminShared.showConfirmModal({
          title: 'Discard review draft?',
          message: 'Your notes have not been saved.',
          confirmText: 'Discard',
          cancelText: 'Keep editing',
        });
      } finally {
        discarding = false;
      }
    }

    function renderAppeal(record, related, count) {
      appeal = record;
      byId('prw-case-heading').textContent = `Appeal ${record.id}`;
      byId('prw-applicant').textContent =
        [record.name, record.email].filter(Boolean).join(' · ') || 'Applicant not recorded';
      byId('prw-message').textContent = record.message || 'No submission text recorded.';
      byId('prw-history').textContent =
        `Current status: ${record.status} · Submitted: ${dateLabel(record.createdAt)} · Last reviewed: ${dateLabel(record.reviewedAt)}${record.reviewedBy ? ` · Reviewer: ${record.reviewedBy}` : ''}`;
      const context = byId('prw-related');
      context.replaceChildren();
      const heading = document.createElement('p');
      heading.textContent = count
        ? `Linked event references: ${related.length} of ${count}`
        : 'No linked event references.';
      context.append(heading);
      for (const item of related) {
        const row = document.createElement('p');
        row.className = 'small';
        row.textContent = `${item.id} · ${item.status || 'Unknown'} · ${dateLabel(item.createdAt)}`;
        context.append(row);
      }
      decision.value = record.status;
      note.value = record.internalNote || '';
      form.hidden = false;
    }

    async function openAppeal(id) {
      if (saving || !(await canDiscard())) {
        return;
      }
      const version = ++detailVersion;
      appeal = null;
      form.hidden = true;
      selected.hidden = false;
      byId('prw-case-heading').textContent = 'Loading appeal…';
      byId('prw-applicant').textContent = '';
      byId('prw-message').textContent = '';
      byId('prw-history').textContent = '';
      byId('prw-related').replaceChildren();
      reviewStatus.textContent = '';
      try {
        const data = await AdminShared.api(`${endpoint}/appeals/${encodeURIComponent(id)}`);
        if (version !== detailVersion) {
          return;
        }
        if (
          data.appeal?.id !== id ||
          !Array.isArray(data.relatedEvents) ||
          !Number.isSafeInteger(data.relatedEventCount)
        ) {
          throw new Error('Appeal evidence unavailable.');
        }
        renderAppeal(data.appeal, data.relatedEvents, data.relatedEventCount);
        byId('prw-case-heading').focus();
      } catch {
        if (version === detailVersion) {
          byId('prw-case-heading').textContent = 'Appeal unavailable';
          reviewStatus.textContent = 'Could not confirm the selected appeal.';
        }
      }
    }

    async function closeCase() {
      if (saving || !(await canDiscard())) {
        return;
      }
      const id = appeal?.id;
      detailVersion++;
      appeal = null;
      note.value = '';
      byId('prw-applicant').textContent = '';
      byId('prw-message').textContent = '';
      byId('prw-history').textContent = '';
      byId('prw-related').replaceChildren();
      reviewStatus.textContent = '';
      selected.hidden = true;
      byId('prw-case-heading').textContent = 'Selected appeal';
      form.hidden = true;
      const trigger = [...queue.querySelectorAll('button')].find(
        button => button.dataset.appealId === id
      );
      (trigger || kind).focus();
    }

    async function recordDecision(event) {
      event.preventDefault();
      if (!appeal || saving) {
        return;
      }
      const record = appeal;
      const status = decision.value;
      const internalNote = note.value.trim();
      if (internalNote.length < 20 || internalNote.length > 1000) {
        reviewStatus.textContent = 'Enter a review note of 20–1000 characters.';
        return;
      }
      saving = true;
      const save = byId('prw-save');
      save.disabled = true;
      decision.disabled = true;
      note.disabled = true;
      try {
        const confirmed = await AdminShared.showConfirmModal({
          title: 'Record appeal review?',
          message: `Record the decision as ${status}. This does not alter account access.`,
          confirmText: 'Record review',
          cancelText: 'Keep editing',
        });
        if (!confirmed) {
          return;
        }
        const receipt = await AdminShared.api(
          `${endpoint}/appeals/${encodeURIComponent(record.id)}`,
          'PATCH',
          {
            status,
            internalNote,
            expectedStatus: record.status,
            expectedUpdatedAt: record.updatedAt,
          }
        );
        const current = receipt?.appeal;
        if (
          receipt?.ok !== true ||
          current?.id !== record.id ||
          current.status !== status ||
          current.internalNote !== internalNote ||
          !current.reviewedBy ||
          !current.updatedAt ||
          current.updatedAt === record.updatedAt
        ) {
          throw new Error('Review receipt could not be confirmed.');
        }
        appeal = current;
        note.value = current.internalNote;
        byId('prw-history').textContent =
          `Current status: ${current.status} · Submitted: ${dateLabel(current.createdAt)} · Last reviewed: ${dateLabel(current.reviewedAt)} · Reviewer: ${current.reviewedBy}`;
        reviewStatus.textContent = 'Review recorded.';
        await loadQueue();
      } catch (error) {
        reviewStatus.textContent = `${error.message || 'Review could not be confirmed.'} Draft kept; copy your notes before reopening the current case.`;
      } finally {
        saving = false;
        save.disabled = false;
        decision.disabled = false;
        note.disabled = false;
      }
    }

    kind.addEventListener('change', () => loadQueue(1));
    filter.addEventListener('change', () => loadQueue(1));
    previous.addEventListener('click', () => loadQueue(currentPage - 1));
    next.addEventListener('click', () => loadQueue(currentPage + 1));
    byId('prw-refresh').addEventListener('click', () => loadQueue());
    byId('prw-close').addEventListener('click', closeCase);
    form.addEventListener('submit', recordDecision);
    loadQueue();
    const linked = new URLSearchParams(window.location.search).get('appeal');
    if (linked) {
      openAppeal(linked);
    }
  }
  window.AdminPartnerWorkbench = { start };
})();
