'use strict';
(function () {
  const E = window.EFCommunity;
  const root = document.querySelector('[data-own-appeals]');
  if (!E || !root) {
    return;
  }
  const labels = {
    open: 'Awaiting review',
    upheld: 'Original decision stands',
    overturned: 'Decision reversed',
    withdrawn: 'Withdrawn',
  };

  function history(items) {
    if (!items.length) {
      return '';
    }
    const rows = items
      .map(
        item => `<li class="efc-discussion efc-discussion--stacked">
      <strong>${E.esc(labels[item.status] || item.status)}</strong>
      <p class="efc-meta">${E.esc(item.notice?.title || 'Moderation decision')} · ${E.esc(E.shortDate(item.createdAt))}</p>
      <p>${E.esc(item.message)}</p>${item.decisionReason ? `<p><strong>Reason:</strong> ${E.esc(item.decisionReason)}</p>` : ''}
    </li>`
      )
      .join('');
    return `<h3>Your recent appeals</h3><ul class="efc-list">${rows}</ul>`;
  }

  function formHtml(notices) {
    if (!notices.length) {
      return '<p>No decisions available to appeal here.</p>';
    }
    return `<form class="efc-side__card" data-submit-appeal>
      <div class="efc-field"><label for="appeal-decision">Decision to appeal</label>
      <select id="appeal-decision" name="noticeId" required><option value="">Choose a decision</option>${notices
        .map(
          n =>
            `<option value="${E.esc(n.id)}">${E.esc(n.title)} · ${E.esc(E.shortDate(n.date))}</option>`
        )
        .join('')}</select></div>
      <p class="efc-meta" data-notice-reason></p>
      <div class="efc-field"><label for="appeal-reason">Why should this decision change?</label>
      <textarea name="message" id="appeal-reason" required minlength="20" maxlength="1500" aria-describedby="appeal-help"></textarea>
      <p class="efc-meta" id="appeal-help">20 to 1,500 characters.</p></div>
      <button type="submit" class="btn btn-primary">Submit appeal</button>
      <p role="status" data-form-status></p></form>`;
  }

  async function load(feedback = '') {
    const viewer = await E.me();
    if (!viewer || !viewer.emailVerified) {
      root.innerHTML = viewer
        ? '<p>Verify your email to appeal a decision here.</p>'
        : '<p><a href="/auth?redirect=%2Fcommunity%2Fhelp">Log in</a> to appeal a decision or check its outcome.</p>';
      return;
    }
    const data = await E.api('me/appeals');
    root.innerHTML = `<p role="status" tabindex="-1" data-appeal-result>${E.esc(feedback)}</p>${formHtml(data.notices)}${history(data.appeals)}`;
    if (feedback) {
      root.querySelector('[data-appeal-result]').focus();
    }
    const form = root.querySelector('[data-submit-appeal]');
    if (!form) {
      return;
    }
    form.elements.noticeId.addEventListener('change', () => {
      const notice = data.notices.find(item => item.id === form.elements.noticeId.value);
      form.querySelector('[data-notice-reason]').textContent = notice?.reason || '';
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button');
      if (button.disabled) {
        return;
      }
      button.disabled = true;
      try {
        await E.api('me/appeals', {
          method: 'POST',
          body: {
            noticeId: form.elements.noticeId.value,
            message: form.elements.message.value,
          },
        });
      } catch (error) {
        form.querySelector('[data-form-status]').textContent = error.message;
        button.disabled = false;
        return;
      }
      form.reset();
      form.querySelector('[data-form-status]').textContent = 'Appeal submitted.';
      load('Appeal submitted.').catch(() => {
        form.querySelector('[data-form-status]').textContent =
          'Appeal submitted. Reload to see its status.';
      });
    });
  }

  load().catch(() => {
    root.textContent = 'Your appeals could not be loaded. Reload or use the support link below.';
  });
})();
