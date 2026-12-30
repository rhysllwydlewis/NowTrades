'use strict';
(function () {
  const E = window.EFCommunity;
  if (!E) {
    return;
  }
  const base = '/api/v1/admin/community/appeals/';
  function reviewForm({ appeal, context, independent }) {
    if (appeal.status !== 'open') {
      return `<p>${E.esc(appeal.decisionReason || 'No reason recorded.')}</p>`;
    }
    if (!context) {
      return '<p>This case has no verifiable decision link. Leave it open for manual review.</p>';
    }
    if (!independent) {
      return '<p>Another senior moderator must review this decision.</p>';
    }
    const lift = context.kind === 'restriction' && !context.reversed;
    return `<form data-review-form class="efc-side__card">
      <p><strong>${E.esc(appeal.notice?.title || 'Moderation decision')}</strong></p>
      <p>${E.esc(appeal.notice?.reason || '')}</p>
      <p class="efc-meta">${E.esc(context.kind)} · ${E.esc(context.id)} · Original action: ${E.esc(context.action)} · Current state: ${E.esc(context.state)}</p>
      <p class="efc-meta">Original moderator: ${E.esc(context.originalReviewer)}</p>
      ${context.text && context.text !== appeal.notice?.reason ? `<p>${E.esc(context.text)}</p>` : ''}
      <div class="efc-field"><label for="appeal-outcome-${E.esc(appeal.id)}">Outcome</label><select id="appeal-outcome-${E.esc(appeal.id)}" name="status" required><option value="">Choose an outcome</option>
      <option value="upheld">Keep the original decision</option>
      <option value="overturned"${!lift && !context.reversed ? ' disabled' : ''}>Reverse the decision</option></select></div>
      ${lift ? '<div data-lift-control hidden><label><input type="checkbox" name="lift" disabled> Lift this restriction on the member’s account</label></div>' : ''}
      ${!lift && !context.reversed ? '<p class="efc-meta">To reverse a content decision, review and correct the original item first, then reopen this case.</p>' : ''}
      <div class="efc-field"><label for="appeal-review-reason-${E.esc(appeal.id)}">Reason shown to the member (10 to 1,000 characters)</label>
      <textarea id="appeal-review-reason-${E.esc(appeal.id)}" name="reason" required minlength="10" maxlength="1000"></textarea></div>
      <button type="submit" class="btn btn-primary">Record decision</button>
      <p role="status" data-review-feedback></p></form>`;
  }

  async function open(button, saved) {
    const holder = button.parentElement.querySelector('[data-case-detail]');
    const url = base + encodeURIComponent(button.dataset.openAppeal);
    button.disabled = true;
    try {
      const data = await E.api(url);
      holder.innerHTML = reviewForm(data);
      const form = holder.querySelector('[data-review-form]');
      if (!form) {
        return;
      }
      const status = form.elements.status;
      const lift = form.elements.lift;
      status.focus();
      if (lift) {
        status.addEventListener('change', () => {
          const enabled = status.value === 'overturned';
          form.querySelector('[data-lift-control]').hidden = !enabled;
          lift.disabled = !enabled;
          lift.required = enabled;
          if (!enabled) {
            lift.checked = false;
          }
        });
      }
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const submit = form.querySelector('button[type="submit"]');
        if (submit.disabled) {
          return;
        }
        submit.disabled = true;
        try {
          await E.api(url, {
            method: 'PATCH',
            body: {
              status: status.value,
              decisionReason: form.elements.reason.value,
              liftRestriction: lift?.checked === true,
            },
          });
          E.announce('Decision recorded.');
          saved();
        } catch (error) {
          form.querySelector('[data-review-feedback]').textContent = error.message;
          submit.disabled = false;
        }
      });
    } catch (error) {
      holder.textContent = error.message;
      button.disabled = false;
    }
  }

  window.EFOpenAppealReview = open;
})();
