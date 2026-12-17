window.__EF_PAGE__ = 'timeline';

document.addEventListener('DOMContentLoaded', async () => {
  // A local draft is only safe when we know which customer it belongs to.
  let planId = null;

  async function getCsrfToken() {
    if (window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    try {
      const r = await fetch('/api/csrf-token', { credentials: 'include' });
      if (r.ok) {
        const d = await r.json();
        const t = d.csrfToken || d.token || '';
        if (t) {
          window.__CSRF_TOKEN__ = t;
        }
        return t;
      }
    } catch (_) {
      /* ignore */
    }
    const m = document.cookie.match(/(?:^|;\s*)(?:csrf|csrfToken)=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  const container = document.getElementById('timeline-builder');
  const status = document.getElementById('schedule-status');
  const retry = document.getElementById('schedule-retry');
  let events = [];
  let draftKey;
  try {
    const response = await fetch('/api/v1/me/plans', { credentials: 'include' });
    if (!response.ok) {
      throw new Error('Could not load projects');
    }
    const { plans } = await response.json();
    if (!Array.isArray(plans)) {
      throw new Error('Unexpected project response');
    }
    const wanted = new URLSearchParams(window.location.search).get('plan');
    const project = wanted ? plans.find(plan => plan.id === wanted) : plans[0];
    if (wanted && !project) {
      status.textContent = 'Project unavailable. Choose another project from your dashboard.';
      return;
    }
    if (project) {
      planId = project.id;
      const picker = document.getElementById('schedule-project');
      plans.forEach((plan, index) => {
        picker.add(new Option(plan.name || `Project ${index + 1}`, plan.id));
      });
      picker.value = planId;
      picker.parentElement.hidden = false;
      picker.addEventListener('change', () => {
        window.location.assign(`/timeline?plan=${encodeURIComponent(picker.value)}`);
      });
      events = Array.isArray(project.timeline) ? project.timeline : [];
      status.textContent = 'Changes are saved to the selected project.';
    } else {
      const state = await window.AuthStateManager.init();
      if (!state.user?.id) {
        throw new Error('No active account');
      }
      draftKey = `nowtrades_timeline:${state.user.id}`;
      events = JSON.parse(localStorage.getItem(draftKey) || '[]');
      if (!Array.isArray(events)) {
        throw new Error('Invalid timeline');
      }
      status.textContent = 'No project selected. This schedule is saved only in this browser.';
    }
  } catch {
    status.textContent = 'Could not load your schedule. Refresh to try again.';
    return;
  }

  let queue = Promise.resolve();
  let version = 0;
  const timeline = new TimelineBuilder({
    showTitle: false,
    container,
    events,
    editable: true,
    onEventAdd: saveTimeline,
    onEventUpdate: saveTimeline,
    onEventDelete: saveTimeline,
    onEventMove: saveTimeline,
  });

  function saveTimeline() {
    const revision = ++version;
    const snapshot = JSON.stringify(timeline.getData());
    status.textContent = 'Saving schedule…';
    retry.hidden = true;
    const picker = document.getElementById('schedule-project');
    picker.disabled = true;
    queue = queue.then(async () => {
      try {
        if (planId) {
          const token = await getCsrfToken();
          if (!token) {
            throw new Error('Missing session token');
          }
          const response = await fetch(`/api/v1/me/plans/${encodeURIComponent(planId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            credentials: 'include',
            body: JSON.stringify({ timeline: JSON.parse(snapshot) }),
          });
          if (!response.ok || !(await response.json()).success) {
            throw new Error('Update failed');
          }
        } else {
          localStorage.setItem(draftKey, snapshot);
        }
        if (version === revision) {
          status.textContent = planId
            ? 'Schedule saved to project.'
            : 'Saved in this browser only.';
          picker.disabled = false;
        }
      } catch {
        if (version === revision) {
          status.textContent = 'Not saved. Retry before leaving this page.';
          retry.hidden = false;
        }
      }
    });
  }
  retry.addEventListener('click', saveTimeline);

  // Show notification bell for logged-in users
  const authState = window.__authState || window.AuthStateManager;
  if (authState) {
    authState.onchange(user => {
      // Support both old and new notification bell IDs
      const notificationBell =
        document.getElementById('ef-notification-btn') ||
        document.getElementById('notification-bell');
      if (notificationBell) {
        if (user) {
          notificationBell.classList.remove('is-hidden');
        } else {
          notificationBell.classList.add('is-hidden');
        }
      }
    });
  }
});
