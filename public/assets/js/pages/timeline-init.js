window.__EF_PAGE__ = 'timeline';

document.addEventListener('DOMContentLoaded', async () => {
  // A local draft is only safe when we know which customer it belongs to.
  let planId = null;
  let timelineVersion = '';
  let accountId = null;

  async function getCsrfToken() {
    if (window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    try {
      const response = await fetch('/api/csrf-token', { credentials: 'include' });
      if (response.ok) {
        const payload = await response.json();
        const token = payload.csrfToken || payload.token || '';
        if (token) {
          window.__CSRF_TOKEN__ = token;
        }
        return token;
      }
    } catch {
      // A same-origin cookie can still supply the token while the endpoint is unavailable.
    }
    const cookie = document.cookie.match(/(?:^|;\s*)(?:csrf|csrfToken)=([^;]+)/);
    if (!cookie) {
      return '';
    }
    try {
      return decodeURIComponent(cookie[1]);
    } catch {
      return '';
    }
  }

  const container = document.getElementById('timeline-builder');
  const status = document.getElementById('schedule-status');
  const retry = document.getElementById('schedule-retry');
  const reload = document.getElementById('schedule-reload');
  const picker = document.getElementById('schedule-project');
  const notesForm = document.getElementById('project-notes-form');
  const notes = document.getElementById('project-notes');
  const notesStatus = document.getElementById('project-notes-status');
  let savingNotes = false;
  let savingSchedule = false;
  const syncPicker = () => {
    picker.disabled = savingNotes || savingSchedule;
  };
  async function patchProject(updates) {
    const send = token =>
      fetch(`/api/v1/me/plans/${encodeURIComponent(planId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': token,
          ...(accountId ? { 'X-Project-Account': accountId } : {}),
        },
        credentials: 'include',
        body: JSON.stringify(updates),
      });
    let response = await send(await getCsrfToken());
    if (response.status === 403) {
      window.__CSRF_TOKEN__ = '';
      response = await send(await getCsrfToken());
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(payload.error || 'Update failed'), {
        code: payload.code,
        status: response.status,
      });
    }
    const { success, plan } = payload;
    if (!success || plan?.id !== planId) {
      throw new Error('Project update unconfirmed');
    }
    return plan;
  }
  let events = [];
  let draftKey = null;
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
      timelineVersion = typeof project.timelineVersion === 'string' ? project.timelineVersion : '';
      accountId = typeof project.userId === 'string' ? project.userId : null;
      plans.forEach((plan, index) => {
        picker.add(new Option(plan.name || `Project ${index + 1}`, plan.id));
      });
      picker.value = planId;
      picker.parentElement.hidden = false;
      picker.addEventListener('change', () => {
        window.location.assign(`/timeline?plan=${encodeURIComponent(picker.value)}`);
      });
      notes.value = project.notes || '';
      notesForm.hidden = false;
      notesForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (savingNotes) {
          return;
        }
        const submit = notesForm.querySelector('button[type="submit"]');
        savingNotes = true;
        syncPicker();
        submit.disabled = true;
        notes.readOnly = true;
        notesStatus.textContent = 'Saving project notes…';
        try {
          const saved = await patchProject({ notes: notes.value });
          notes.value = saved.notes || '';
          notesStatus.textContent = 'Project notes saved.';
        } catch {
          notesStatus.textContent = 'Notes not saved. Your changes are still here. Try again.';
        } finally {
          savingNotes = false;
          syncPicker();
          submit.disabled = false;
          notes.readOnly = false;
        }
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
  let scheduleConflict = false;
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
    if (scheduleConflict) {
      status.textContent =
        'Schedule changed elsewhere. Your unsaved edits remain here; reload the latest schedule before continuing.';
      return;
    }
    const revision = ++version;
    const snapshot = JSON.stringify(timeline.getData());
    status.textContent = 'Saving schedule…';
    retry.hidden = true;
    savingSchedule = true;
    syncPicker();
    queue = queue.then(async () => {
      if (scheduleConflict) {
        return;
      }
      try {
        if (planId) {
          const saved = await patchProject({
            timeline: JSON.parse(snapshot),
            timelineBaseVersion: timelineVersion,
          });
          timelineVersion = typeof saved.timelineVersion === 'string' ? saved.timelineVersion : '';
        } else {
          localStorage.setItem(draftKey, snapshot);
        }
        if (version === revision) {
          status.textContent = planId
            ? 'Schedule saved to project.'
            : 'Saved in this browser only.';
          savingSchedule = false;
          syncPicker();
        }
      } catch (error) {
        if (error.code === 'SCHEDULE_CHANGED' || error.code === 'SESSION_CHANGED') {
          scheduleConflict = true;
          status.textContent =
            error.code === 'SESSION_CHANGED'
              ? 'The signed-in account changed. Your unsaved edits remain here; reopen the project.'
              : 'Schedule changed elsewhere. Your unsaved edits remain here; reload the latest schedule before continuing.';
          retry.hidden = true;
          if (reload) {
            reload.hidden = false;
          }
          return;
        }
        if (version === revision) {
          status.textContent = 'Not saved. Retry before leaving this page.';
          retry.hidden = false;
        }
      }
    });
  }
  retry.addEventListener('click', saveTimeline);
  reload?.addEventListener('click', () => window.location.reload());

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
