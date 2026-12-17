'use strict';
(function () {
  const form = document.getElementById('nt-project-form');
  if (!form) return;
  const button = document.getElementById('nt-save-project');
  const status = document.getElementById('nt-project-status');
  const key = 'nowtrades-project-draft-v1';
  function readDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (!draft || Date.now() - draft.savedAt > 86400000) return;
      for (const [name, value] of Object.entries(draft.data || {})) {
        const field = form.elements.namedItem(name);
        if (field && typeof value === 'string') field.value = value;
      }
      status.textContent = 'Draft restored. Select Save project when ready.';
    } catch (_) { /* Storage may be unavailable. */ }
  }
  function saveDraft(data) {
    try { sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data })); }
    catch (_) { status.textContent = 'Your browser could not retain this draft. Please sign in first.'; return false; }
    return true;
  }
  async function readJson(response) { return response.json().catch(() => ({})); }
  readDraft();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled || !form.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form));
    data.name = data.name.trim();
    if (!data.name) { status.textContent = 'Enter a project name.'; return; }
    button.disabled = true;
    status.textContent = 'Saving project…';
    try {
      const me = await fetch('/api/v1/auth/me', { credentials: 'include' });
      if (me.status === 401) {
        if (saveDraft(data)) location.assign('/auth?redirect=' + encodeURIComponent('/start'));
        return;
      }
      if (!me.ok) throw new Error('Could not confirm your account. Please try again.');
      const user = (await readJson(me)).user;
      if (!user) { if (saveDraft(data)) location.assign('/auth?redirect=' + encodeURIComponent('/start')); return; }
      if (user.role !== 'customer') throw new Error('Sign in with a customer account to save a home project.');
      const tokenResponse = await fetch('/api/v1/csrf-token', { credentials: 'include' });
      const token = (await readJson(tokenResponse)).csrfToken;
      if (!tokenResponse.ok || !token) throw new Error('Could not prepare a secure save. Please try again.');
      const result = await fetch('/api/v1/me/plans', { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(data) });
      if (result.status === 401) { if (saveDraft(data)) location.assign('/auth?redirect=' + encodeURIComponent('/start')); return; }
      const payload = await readJson(result);
      if (!result.ok || !payload.plan?.id) throw new Error(payload.message || payload.error || 'Could not save your project.');
      try { sessionStorage.removeItem(key); } catch (_) { /* Saved on server. */ }
      status.textContent = 'Project saved.';
      location.assign('/dashboard/customer');
    } catch (error) { status.textContent = error.message || 'Could not save project. Please try again.'; }
    finally { button.disabled = false; }
  });
})();
