'use strict';

(() => {
  const endpoint = '/api/v2/admin/billing/closure-cases';
  const reasons = {
    awaiting_local_closure: 'Awaiting the account change; do not cancel manually',
    ownership_review: 'Check the account and provider references',
    provider_unavailable: 'Provider check unavailable',
    provider_still_open: 'Subscription is still open at the provider',
    provider_unconfirmed: 'End of billing not confirmed',
  };
  function start() {
    const panel = document.getElementById('closure-billing');
    if (!panel || panel.dataset.started) {
      return;
    }
    panel.dataset.started = '1';
    const status = document.getElementById('closure-billing-status');
    const list = document.getElementById('closure-billing-list');
    const refresh = document.getElementById('closure-billing-refresh');
    const next = document.getElementById('closure-billing-next');
    let offset = 0;
    let busy = false;

    async function load(requestOffset) {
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
      list.replaceChildren(...data.cases.map(caseItem));
      status.textContent = data.cases.length
        ? `Showing ${requestOffset + 1}–${requestOffset + data.cases.length} awaiting provider confirmation.`
        : 'No pending billing cases on this page.';
      offset = requestOffset;
      next.hidden = !data.more;
    }

    function caseItem(row) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${row.stripeSubscriptionId}: ${reasons[row.reason] || 'Review needed'} `;
      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'btn';
      check.textContent = 'Recheck provider';
      check.addEventListener('click', () =>
        perform(async () => {
          check.disabled = true;
          try {
            const result = await window.AdminShared.api(
              `${endpoint}/${encodeURIComponent(row.id)}/recheck`,
              'POST'
            );
            await load(0);
            if (!panel.hidden) {
              const outcome =
                result.state === 'confirmed'
                  ? 'Provider confirmed billing ended.'
                  : `Still pending: ${reasons[result.reason] || 'Review needed'}.`;
              status.textContent = `${outcome} ${status.textContent}`;
            }
          } finally {
            check.disabled = false;
          }
        }, true)
      );
      item.append(label, check);
      return item;
    }

    async function perform(action, restoreFocus = false) {
      if (busy) {
        return;
      }
      busy = true;
      refresh.disabled = true;
      next.disabled = true;
      try {
        await action();
      } catch {
        panel.hidden = false;
        list.replaceChildren();
        next.hidden = true;
        status.textContent = 'Could not check billing cases. Refresh to try again.';
      } finally {
        busy = false;
        refresh.disabled = false;
        next.disabled = false;
        if (restoreFocus && !panel.hidden) {
          refresh.focus();
        }
      }
    }
    refresh.addEventListener('click', () => perform(() => load(0)));
    next.addEventListener('click', () => perform(() => load(offset + 50)));
    perform(() => load(0));
  }
  window.AdminClosureBilling = { start };
})();
