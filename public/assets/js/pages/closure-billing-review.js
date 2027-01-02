'use strict';

(() => {
  const endpoint = '/api/v2/admin/billing/closure-cases';
  const pageSize = 50;
  const reasons = {
    awaiting_local_closure: 'Awaiting the account change; do not cancel manually',
    ownership_review: 'Check the account and provider references',
    provider_unavailable: 'Provider check unavailable',
    provider_still_open: 'Subscription is still open at the provider',
    provider_unconfirmed: 'End of billing not confirmed',
  };
  const dateTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  function formatDate(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? dateTime.format(time) : null;
  }

  function caseAge(value) {
    const time = Date.parse(value);
    const minutes = Math.floor((Date.now() - time) / 60000);
    if (!Number.isFinite(minutes) || minutes < 0) {
      return 'Age unavailable';
    }
    if (minutes < 60) {
      return `${minutes} min old`;
    }
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours} hr old` : `${Math.floor(hours / 24)} days old`;
  }

  function start() {
    const panel = document.getElementById('closure-billing');
    if (!panel || panel.dataset.started) {
      return;
    }
    panel.dataset.started = '1';
    const status = document.getElementById('closure-billing-status');
    const list = document.getElementById('closure-billing-list');
    const refresh = document.getElementById('closure-billing-refresh');
    const previous = document.getElementById('closure-billing-previous');
    const next = document.getElementById('closure-billing-next');
    let offset = 0;
    let busy = false;

    async function load(requestOffset, attemptedPrevious = false) {
      const response = await fetch(`${endpoint}?offset=${requestOffset}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (response.status === 403 || response.status === 401) {
        list.replaceChildren();
        panel.hidden = true;
        return;
      }
      panel.hidden = false;
      if (!response.ok) {
        throw new Error('Review unavailable');
      }
      const data = await response.json();
      if (!Array.isArray(data.cases) || typeof data.more !== 'boolean') {
        throw new Error('Review unavailable');
      }
      // A confirmed last case may leave this page empty; return to the nearest prior page.
      if (!data.cases.length && requestOffset > 0) {
        await load(attemptedPrevious ? 0 : Math.max(0, requestOffset - pageSize), true);
        return;
      }
      list.replaceChildren(...data.cases.map(caseItem));
      status.textContent = data.cases.length
        ? `Showing ${requestOffset + 1}–${requestOffset + data.cases.length} awaiting provider confirmation.`
        : 'No pending billing cases.';
      offset = requestOffset;
      previous.hidden = offset === 0;
      next.hidden = !data.more;
    }

    function caseItem(row) {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = `${row.stripeSubscriptionId}: ${reasons[row.reason] || 'Review needed'}`;
      const timing = document.createElement('p');
      timing.className = 'small';
      timing.textContent = `Requested: ${formatDate(row.requestedAt) || 'Unavailable'} · ${caseAge(row.requestedAt)} · Last checked: ${row.checkedAt ? formatDate(row.checkedAt) || 'Unavailable' : 'Not recorded'}`;
      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'btn';
      check.dataset.caseId = row.id;
      check.textContent = 'Recheck provider';
      check.addEventListener('click', () =>
        perform(async () => {
          const result = await window.AdminShared.api(
            `${endpoint}/${encodeURIComponent(row.id)}/recheck`,
            'POST'
          );
          if (result?.id !== row.id || !['confirmed', 'pending'].includes(result.state)) {
            throw new Error('Unconfirmed review receipt');
          }
          await load(offset);
          if (!panel.hidden) {
            const outcome =
              result.state === 'confirmed'
                ? 'Provider confirmed billing ended.'
                : `Still pending: ${reasons[result.reason] || 'Review needed'}.`;
            status.textContent = `${outcome} ${status.textContent}`;
          }
        }, row.id)
      );
      item.append(label, timing, check);
      return item;
    }

    async function perform(action, focusCase = null) {
      if (busy) {
        return;
      }
      busy = true;
      refresh.disabled = true;
      previous.disabled = true;
      next.disabled = true;
      list.querySelectorAll('button').forEach(button => {
        button.disabled = true;
      });
      try {
        await action();
      } catch {
        panel.hidden = false;
        list.replaceChildren();
        previous.hidden = true;
        next.hidden = true;
        status.textContent = 'Could not check billing cases. Refresh to try again.';
      } finally {
        busy = false;
        refresh.disabled = false;
        previous.disabled = false;
        next.disabled = false;
        if (focusCase && !panel.hidden) {
          const target = [...list.querySelectorAll('button')].find(
            button => button.dataset.caseId === focusCase
          );
          (target || refresh).focus();
        }
      }
    }
    refresh.addEventListener('click', () => perform(() => load(offset)));
    previous.addEventListener('click', () => perform(() => load(Math.max(0, offset - pageSize))));
    next.addEventListener('click', () => perform(() => load(offset + pageSize)));
    perform(() => load(0));
  }
  window.AdminClosureBilling = { start };
})();
