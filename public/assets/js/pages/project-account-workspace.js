'use strict';

(function () {
  const byId = id => document.getElementById(id);
  const LIMITS = { contacts: 100, tasks: 200 };
  const text = value => (typeof value === 'string' ? value : '');
  const accountSection = () => byId('account-workspace');
  const forms = { contacts: 'account-contact-form', tasks: 'account-task-form' };

  function element(tag, label = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = label;
    if (className) {
      node.className = className;
    }
    return node;
  }

  function button(label, callback, description = label) {
    const node = element('button', label, 'cta secondary');
    node.type = 'button';
    node.setAttribute('aria-label', description);
    node.addEventListener('click', callback);
    return node;
  }

  function status(state, message = '', warning = false) {
    const node = byId('account-workspace-status');
    node.textContent = message;
    node.classList.toggle('pw-load-error', warning);
    state.notice = message;
  }

  function isDirty(state) {
    return Boolean(
      state.draft &&
      state.snapshot &&
      JSON.stringify(state.draft) !== JSON.stringify(state.snapshot)
    );
  }

  function hasFormInput(state) {
    return Boolean(state.formPending.contacts || state.formPending.tasks);
  }

  function syncDraftControls(state, busy, dirty, pending) {
    byId('account-workspace-save').disabled =
      busy || state.conflict || !dirty || pending || !state.verified;
    byId('account-workspace-discard').disabled = busy || (!dirty && !pending);
    byId('account-workspace-export').disabled = busy || !(dirty || pending || state.conflict);
    byId('account-workspace-reload').hidden = !state.conflict;
    byId('account-workspace-reload').disabled = busy;
    byId('account-import-open').disabled = busy || pending || state.conflict;
  }

  function syncEntryControls(state, busy) {
    for (const key of Object.keys(forms)) {
      const form = byId(forms[key]);
      form.querySelectorAll('button,input,textarea').forEach(control => {
        control.disabled = busy;
      });
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = busy || (!state.editing[key] && state.draft[key].length >= LIMITS[key]);
    }
    accountSection()
      .querySelectorAll('.pw-account-row button,.pw-account-row input')
      .forEach(control => {
        control.disabled = busy;
      });
  }

  function syncControls(state) {
    const accountUnconfirmed = state.sessionChanged || state.revalidating;
    const busy = state.loading || state.saving || accountUnconfirmed;
    const dirty = isDirty(state);
    const pending = hasFormInput(state);
    const editorReady = Boolean(state.draft) && !accountUnconfirmed;
    byId('account-project-select').disabled = busy || dirty || pending || state.conflict;
    byId('account-project-select').hidden = accountUnconfirmed;
    byId('device-worksheet-panel').hidden = accountUnconfirmed;
    byId('account-workspace-editor').hidden = !editorReady;
    syncDraftControls(state, busy, dirty, pending);
    if (editorReady) {
      syncEntryControls(state, busy);
    }
  }

  function invalidateImport(state) {
    state.importPreview = null;
    byId('account-import-preview').hidden = true;
    byId('account-import-rows').replaceChildren();
  }

  function markDirty(state) {
    state.epoch++;
    invalidateImport(state);
    if (!state.conflict) {
      status(
        state,
        !state.verified
          ? 'Verify your email address before saving account project changes.'
          : isDirty(state)
            ? 'Unsaved changes to this account project.'
            : 'All account changes are saved.',
        !state.verified
      );
    }
    syncControls(state);
  }

  function stopForSessionChange(state) {
    state.sessionChanged = true;
    state.requestVersion++;
    state.loading = false;
    state.saving = false;
    state.snapshot = null;
    state.draft = null;
    state.projects = [];
    state.version = '';
    state.planId = '';
    state.editing = { contacts: null, tasks: null };
    state.formPending = { contacts: false, tasks: false };
    byId('account-task-count').textContent = '';
    byId('account-project-pdf').removeAttribute('href');
    byId('account-project-select').replaceChildren(new Option('Account changed'));
    byId('account-contact-list').replaceChildren();
    byId('account-task-list').replaceChildren();
    Object.values(forms).forEach(id => byId(id).reset());
    invalidateImport(state);
    const dialog = byId('account-workspace-confirm');
    if (dialog.open) {
      dialog.close('cancel');
    }
    // The device worksheet is scoped to the earlier account as well; keep
    // its original local data intact, but remove it from this stale tab.
    byId('device-worksheet-panel').hidden = true;
    byId('account-project-retry').hidden = true;
    byId('account-auth-retry').hidden = true;
    byId('account-project-create').hidden = true;
    status(
      state,
      'Your signed-in account changed. Reload to open the current account projects.',
      true
    );
    syncControls(state);
  }

  async function csrf(force = false) {
    if (!force && window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    const response = await fetch('/api/v1/csrf-token', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await response.json();
    const token = data.csrfToken || data.token;
    if (!response.ok || typeof token !== 'string' || !token) {
      throw Error('Could not obtain a security token');
    }
    window.__CSRF_TOKEN__ = token;
    return token;
  }

  async function api(state, url, body) {
    if (state.sessionChanged) {
      throw Error('Account changed');
    }
    async function send(force) {
      const headers = { 'X-Project-Account': state.userId };
      const options = { credentials: 'include', cache: 'no-store', headers };
      if (body !== undefined) {
        options.method = 'PUT';
        options.body = JSON.stringify(body);
        headers['Content-Type'] = 'application/json';
        headers['X-CSRF-Token'] = await csrf(force);
        if (state.sessionChanged) {
          throw Error('Account changed');
        }
      }
      return fetch(url, options);
    }
    let response = await send(false);
    let data = await response.json().catch(() => null);
    if (
      body !== undefined &&
      response.status === 403 &&
      data?.errorType === 'CSRFError' &&
      data?.canRetry === true
    ) {
      response = await send(true);
      data = await response.json().catch(() => null);
    }
    if (
      response.status === 401 ||
      (response.status === 409 && data?.code === 'SESSION_CHANGED') ||
      ['ACCOUNT_BANNED', 'ACCOUNT_SUSPENDED'].includes(data?.code)
    ) {
      stopForSessionChange(state);
    }
    if (!response.ok || !data || state.sessionChanged) {
      throw Object.assign(new Error(data?.error || 'Could not complete your request'), {
        code: data?.code,
        status: response.status,
      });
    }
    return data;
  }

  function workspaceUrl(state) {
    return `/api/v1/me/plans/${encodeURIComponent(state.planId)}/workspace`;
  }

  function validateResponse(data, planId) {
    const workspace = data?.workspace;
    if (
      data?.ok !== true ||
      workspace?.planId !== planId ||
      typeof workspace.version !== 'string' ||
      !Array.isArray(workspace.contacts) ||
      !Array.isArray(workspace.tasks) ||
      workspace.contacts.some(
        row => !row || typeof row.id !== 'string' || typeof row.name !== 'string'
      ) ||
      workspace.tasks.some(
        row =>
          !row ||
          typeof row.id !== 'string' ||
          typeof row.label !== 'string' ||
          typeof row.done !== 'boolean'
      )
    ) {
      throw Error('Project workspace response could not be verified');
    }
    return workspace;
  }

  function adoptWorkspace(state, workspace) {
    state.version = workspace.version;
    byId('account-project-pdf').href =
      `/api/me/plans/${encodeURIComponent(workspace.planId)}/export`;
    state.snapshot = { contacts: workspace.contacts, tasks: workspace.tasks };
    state.draft = structuredClone(state.snapshot);
    state.conflict = false;
    resetForm(state, 'contacts');
    resetForm(state, 'tasks');
    invalidateImport(state);
    renderRows(state);
    status(
      state,
      state.verified
        ? 'All account changes are saved.'
        : 'Verify your email address before saving account project changes.',
      !state.verified
    );
  }

  function updateUrl(id) {
    const url = new URL(window.location.href);
    if (id) {
      url.searchParams.set('plan', id);
    } else {
      url.searchParams.delete('plan');
    }
    window.history.replaceState(null, '', url);
  }

  async function loadWorkspace(state, planId) {
    if (state.sessionChanged) {
      return;
    }
    const sequence = ++state.requestVersion;
    state.loading = true;
    state.planId = planId;
    state.snapshot = null;
    state.draft = null;
    state.conflict = false;
    byId('account-project-retry').hidden = true;
    updateUrl(planId);
    if (!planId) {
      state.loading = false;
      status(state, 'Choose a project to open its contacts and checklist.');
      syncControls(state);
      return;
    }
    status(state, 'Loading project contacts and checklist…');
    syncControls(state);
    try {
      const data = await api(state, workspaceUrl(state));
      if (sequence !== state.requestVersion || state.sessionChanged) {
        return;
      }
      const workspace = validateResponse(data, planId);
      adoptWorkspace(state, workspace);
      byId('device-worksheet-panel').open = false;
    } catch (error) {
      if (sequence === state.requestVersion && !state.sessionChanged) {
        status(state, error.message || 'Could not load this project.', true);
        byId('account-project-retry').hidden = false;
      }
    } finally {
      if (sequence === state.requestVersion) {
        state.loading = false;
        syncControls(state);
      }
    }
  }

  async function loadProjects(state) {
    if (state.sessionChanged) {
      return;
    }
    state.loading = true;
    status(state, 'Loading your account projects…');
    byId('account-project-retry').hidden = true;
    syncControls(state);
    try {
      const data = await api(state, '/api/v1/me/plans');
      if (!Array.isArray(data.plans)) {
        throw Error('Could not verify your project list');
      }
      state.projects = data.plans.filter(plan => typeof plan?.id === 'string' && plan.id);
      const picker = byId('account-project-select');
      picker.replaceChildren(new Option('Choose a project', ''));
      state.projects.forEach(plan =>
        picker.append(new Option(plan.name || plan.eventName || 'Unnamed project', plan.id))
      );
      byId('account-project-create').hidden = state.projects.length > 0;
      const requested = new URLSearchParams(location.search).get('plan');
      if (requested && state.projects.some(plan => plan.id === requested)) {
        picker.value = requested;
        await loadWorkspace(state, requested);
      } else {
        status(
          state,
          requested
            ? 'The requested project is not available to this account.'
            : state.projects.length
              ? 'Choose a project to open its contacts and checklist.'
              : 'No account projects yet. Create one to save contacts and tasks across devices.',
          Boolean(requested)
        );
      }
    } catch (error) {
      if (!state.sessionChanged) {
        status(state, error.message || 'Could not load projects.', true);
        byId('account-project-retry').hidden = false;
      }
    } finally {
      state.loading = false;
      syncControls(state);
    }
  }

  function editRow(state, key, row) {
    const form = byId(forms[key]);
    resetForm(state, key);
    state.editing[key] = row.id;
    if (key === 'contacts') {
      form.elements.name.value = row.name;
      form.elements.role.value = row.role || '';
      form.elements.notes.value = row.notes || '';
    } else {
      form.elements.label.value = row.label;
      form.elements.dueDate.value = row.dueDate || '';
      form.elements.done.checked = row.done;
    }
    form.querySelector('[type="submit"]').textContent =
      key === 'contacts' ? 'Update contact' : 'Update task';
    form.querySelector('[data-account-cancel]').hidden = false;
    state.formPending[key] = true;
    invalidateImport(state);
    status(state, 'Finish or cancel the current edit before saving or changing projects.');
    syncControls(state);
    form.querySelector('input')?.focus();
  }

  function removeRow(state, key, id) {
    state.draft[key] = state.draft[key].filter(row => row.id !== id);
    if (state.editing[key] === id) {
      resetForm(state, key);
    }
    markDirty(state);
    renderRows(state);
    byId(forms[key]).querySelector('input')?.focus();
  }

  function rowActions(state, key, row, label) {
    const actions = element('div', '', 'pw-actions pw-account-actions');
    actions.append(button('Edit', () => editRow(state, key, row), `Edit ${label}`));
    actions.append(button('Remove', () => removeRow(state, key, row.id), `Remove ${label}`));
    return actions;
  }

  function renderContact(state, row) {
    const item = element('li', '', 'pw-account-row');
    const detail = element('div', '', 'pw-account-row-detail');
    detail.append(element('strong', row.name));
    if (row.role) {
      detail.append(element('span', row.role, 'pw-help'));
    }
    if (row.notes) {
      detail.append(element('p', row.notes, 'pw-account-notes'));
    }
    item.append(detail, rowActions(state, 'contacts', row, row.name));
    return item;
  }

  function renderTask(state, row) {
    const item = element('li', '', 'pw-account-row');
    const detail = element('div', '', 'pw-account-row-detail');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = row.done;
    checkbox.setAttribute('aria-label', `Complete ${row.label}`);
    checkbox.addEventListener('change', () => {
      row.done = checkbox.checked;
      markDirty(state);
      updateTaskCount(state);
    });
    const label = element('label', '', 'pw-account-task-title');
    label.append(checkbox, element('span', row.label));
    detail.append(label);
    if (row.dueDate) {
      detail.append(
        element(
          'span',
          `Due ${new Date(`${row.dueDate}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC' })}`,
          'pw-help'
        )
      );
    }
    item.append(detail, rowActions(state, 'tasks', row, row.label));
    return item;
  }

  function updateTaskCount(state) {
    byId('account-task-count').textContent =
      `${state.draft.tasks.filter(row => row.done).length} of ${state.draft.tasks.length} tasks complete`;
  }

  function renderRows(state) {
    if (!state.draft) {
      return;
    }
    const contacts = byId('account-contact-list');
    contacts.replaceChildren(...state.draft.contacts.map(row => renderContact(state, row)));
    if (!state.draft.contacts.length) {
      contacts.append(element('li', 'No project contacts yet.', 'plan-list-empty'));
    }
    const tasks = byId('account-task-list');
    tasks.replaceChildren(...state.draft.tasks.map(row => renderTask(state, row)));
    if (!state.draft.tasks.length) {
      tasks.append(element('li', 'No checklist tasks yet.', 'plan-list-empty'));
    }
    updateTaskCount(state);
    syncControls(state);
  }

  function resetForm(state, key) {
    const form = byId(forms[key]);
    form.reset();
    state.editing[key] = null;
    state.formPending[key] = false;
    form.querySelector('[type="submit"]').textContent =
      key === 'contacts' ? 'Add contact' : 'Add task';
    form.querySelector('[data-account-cancel]').hidden = true;
  }

  function makeRow(state, key, form) {
    const id = state.editing[key] || crypto.randomUUID();
    if (key === 'contacts') {
      return {
        id,
        name: form.elements.name.value.trim(),
        role: form.elements.role.value.trim(),
        notes: form.elements.notes.value.trim(),
      };
    }
    return {
      id,
      label: form.elements.label.value.trim(),
      dueDate: form.elements.dueDate.value || null,
      done: form.elements.done.checked,
    };
  }

  function bindForm(state, key) {
    const form = byId(forms[key]);
    form.addEventListener('input', () => {
      state.formPending[key] = Boolean(
        state.editing[key] ||
        Array.from(form.querySelectorAll('input,textarea')).some(node =>
          node.type === 'checkbox' ? node.checked : node.value.trim()
        )
      );
      form.querySelector('[data-account-cancel]').hidden = !state.formPending[key];
      if (state.formPending[key]) {
        invalidateImport(state);
        if (!state.conflict) {
          status(state, 'Finish or cancel the current form before saving.');
        }
      } else if (!state.conflict) {
        status(
          state,
          isDirty(state)
            ? 'Unsaved changes to this account project.'
            : 'All account changes are saved.'
        );
      }
      syncControls(state);
    });
    form.querySelector('[data-account-cancel]').addEventListener('click', () => {
      resetForm(state, key);
      if (!state.conflict) {
        status(
          state,
          isDirty(state)
            ? 'Unsaved changes to this account project.'
            : 'All account changes are saved.'
        );
      }
      syncControls(state);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!state.draft || state.saving || !form.reportValidity()) {
        return;
      }
      const row = makeRow(state, key, form);
      const required = form.querySelector('[required]');
      if (!row[required.name]) {
        required.setCustomValidity('Enter a value.');
        required.reportValidity();
        required.addEventListener('input', () => required.setCustomValidity(''), { once: true });
        return;
      }
      if (state.editing[key]) {
        state.draft[key] = state.draft[key].map(item => (item.id === row.id ? row : item));
      } else if (state.draft[key].length < LIMITS[key]) {
        state.draft[key].push(row);
      }
      resetForm(state, key);
      markDirty(state);
      renderRows(state);
      form.querySelector('input').focus();
    });
  }

  async function save(state) {
    if (
      !isDirty(state) ||
      !state.verified ||
      state.revalidating ||
      hasFormInput(state) ||
      state.conflict ||
      state.saving ||
      state.sessionChanged
    ) {
      return;
    }
    state.saving = true;
    invalidateImport(state);
    syncControls(state);
    status(state, 'Saving contacts and checklist to this account project…');
    try {
      const data = await api(state, workspaceUrl(state), {
        baseVersion: state.version,
        ...state.draft,
      });
      if (state.sessionChanged) {
        return;
      }
      adoptWorkspace(state, validateResponse(data, state.planId));
    } catch (error) {
      if (!state.sessionChanged) {
        if (error.code === 'WORKSPACE_CHANGED') {
          state.conflict = true;
          status(
            state,
            'This project changed elsewhere. Your unsaved draft is still here. Export it or reload before continuing.',
            true
          );
        } else {
          status(
            state,
            error.status === 400 || error.status === 403
              ? error.message
              : 'Save not confirmed. Your edits are still here; try saving again.',
            true
          );
        }
      }
    } finally {
      state.saving = false;
      syncControls(state);
    }
  }

  function confirm(message) {
    const dialog = byId('account-workspace-confirm');
    if (dialog.open) {
      return Promise.resolve(false);
    }
    byId('account-workspace-confirm-message').textContent = message;
    dialog.returnValue = 'cancel';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {
        once: true,
      });
      dialog.showModal();
    });
  }

  async function discard(state, reload = false) {
    if (
      (isDirty(state) || hasFormInput(state)) &&
      !(await confirm(
        'Discard the unsaved draft in this tab? Saved account data will not be changed.'
      ))
    ) {
      return;
    }
    if (state.sessionChanged) {
      return;
    }
    if (reload || state.conflict) {
      await loadWorkspace(state, state.planId);
      return;
    }
    adoptWorkspace(state, { planId: state.planId, version: state.version, ...state.snapshot });
  }

  function exportDraft(state) {
    const pending = {};
    Object.keys(forms).forEach(key => {
      if (state.formPending[key]) {
        pending[key] = {
          targetId: state.editing[key],
          fields: Object.fromEntries(new FormData(byId(forms[key]))),
        };
      }
    });
    const content = JSON.stringify(
      {
        projectId: state.planId,
        baseVersion: state.version,
        ...state.draft,
        pendingForm: pending,
        notice: 'Unsaved account project draft; not proof of persistence',
      },
      null,
      2
    );
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = element('a');
    link.href = url;
    link.download = 'nowtrades-project-draft.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function normalizedLocalText(value, max, required = false, multiline = false) {
    if (typeof value !== 'string') {
      return !required && (value === undefined || value === null) ? '' : null;
    }
    const cleaned = value.trim();
    const invalid = Array.from(cleaned).some(char => {
      const code = char.codePointAt(0);
      return (code < 32 || code === 127) && !(multiline && [9, 10, 13].includes(code));
    });
    return invalid || cleaned.length > max || (required && !cleaned) ? null : cleaned;
  }

  function copyContact(row) {
    const name = normalizedLocalText(row?.name, 150, true);
    const role = normalizedLocalText(row?.role, 100);
    const notes = normalizedLocalText(row?.notes, 1000, false, true);
    return [name, role, notes].includes(null)
      ? null
      : { id: crypto.randomUUID(), name, role, notes };
  }

  function copyTask(row) {
    const label = normalizedLocalText(row?.label, 180, true);
    const raw = row?.due;
    let dueDate = null;
    if (raw !== undefined && raw !== null && raw !== '') {
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(raw)) {
        return null;
      }
      const date = new Date(`${raw}T00:00:00Z`);
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
        return null;
      }
      dueDate = raw;
    }
    if (label === null || typeof row?.done !== 'boolean') {
      return null;
    }
    return { id: crypto.randomUUID(), label, dueDate, done: row.done };
  }

  function dedupeKey(key, row) {
    return JSON.stringify(
      key === 'contacts'
        ? [row.name.toLowerCase(), row.role.toLowerCase()]
        : [row.label.toLowerCase(), row.dueDate]
    );
  }

  function previewRows(key, source, convert, current) {
    const existing = new Set(current.map(row => dedupeKey(key, row)));
    const result = { included: [], skipped: [] };
    source.forEach(row => {
      const label = text(key === 'contacts' ? row?.name : row?.label) || 'Unnamed item';
      const copied = convert(row);
      if (!copied) {
        result.skipped.push(`${label}: invalid or unsupported fields; stays on this device.`);
        return;
      }
      const identity = dedupeKey(key, copied);
      if (existing.has(identity) || current.length + result.included.length >= LIMITS[key]) {
        result.skipped.push(`${label}: duplicate or project limit reached; stays on this device.`);
        return;
      }
      existing.add(identity);
      result.included.push(copied);
    });
    return result;
  }

  function renderImportPreview(preview) {
    const container = byId('account-import-rows');
    container.replaceChildren();
    for (const [key, title] of [
      ['contacts', 'Contacts'],
      ['tasks', 'Tasks'],
    ]) {
      const result = preview[key];
      container.append(element('h3', `${title}: ${result.included.length} ready to copy`));
      const list = element('ul');
      result.included.forEach(row =>
        list.append(
          element(
            'li',
            key === 'contacts'
              ? [row.name, row.role, row.notes].filter(Boolean).join(' · ')
              : [row.label, row.dueDate, row.done ? 'Complete' : 'Open'].filter(Boolean).join(' · ')
          )
        )
      );
      result.skipped.forEach(message => list.append(element('li', message, 'pw-help')));
      if (!list.children.length) {
        list.append(element('li', 'Nothing to copy from this device.'));
      }
      container.append(list);
    }
    byId('account-import-preview').hidden = false;
    byId('account-import-copy').disabled =
      preview.contacts.included.length + preview.tasks.included.length === 0;
  }

  function readDeviceWorksheet(userId) {
    const raw = localStorage.getItem(`nowtrades_plan_v2:${userId}`);
    const local = raw ? JSON.parse(raw) : {};
    if (
      !local ||
      typeof local !== 'object' ||
      Array.isArray(local) ||
      (local.guests !== undefined && !Array.isArray(local.guests)) ||
      (local.tasks !== undefined && !Array.isArray(local.tasks))
    ) {
      throw Error('Malformed device worksheet');
    }
    return { raw, local };
  }

  function previewImport(state) {
    if (!state.draft || state.conflict || state.sessionChanged || hasFormInput(state)) {
      return;
    }
    try {
      const { raw, local } = readDeviceWorksheet(state.userId);
      state.importPreview = {
        raw,
        epoch: state.epoch,
        contacts: previewRows('contacts', local.guests || [], copyContact, state.draft.contacts),
        tasks: previewRows('tasks', local.tasks || [], copyTask, state.draft.tasks),
      };
      renderImportPreview(state.importPreview);
    } catch {
      invalidateImport(state);
      status(
        state,
        'The device worksheet could not be read safely. Nothing was copied or changed.',
        true
      );
    }
  }

  function copyImport(state) {
    const preview = state.importPreview;
    if (!preview || state.sessionChanged || state.conflict || state.saving || hasFormInput(state)) {
      return;
    }
    try {
      if (
        preview.epoch !== state.epoch ||
        localStorage.getItem(`nowtrades_plan_v2:${state.userId}`) !== preview.raw
      ) {
        previewImport(state);
        status(
          state,
          'The device or project draft changed. Review the updated copy preview.',
          true
        );
        return;
      }
      state.draft.contacts.push(...preview.contacts.included);
      state.draft.tasks.push(...preview.tasks.included);
      markDirty(state);
      renderRows(state);
      status(
        state,
        'Copied into this project draft. Choose Save to upload these contacts and tasks. The local worksheet is unchanged.'
      );
    } catch {
      status(state, 'Could not copy the device data. Nothing was uploaded.', true);
    }
  }

  function confirmAccount(state, user) {
    state.verified = user.verified === true || user.emailVerified === true;
    state.revalidating = false;
    byId('account-auth-retry').hidden = true;
    if (!state.draft || state.saving) {
      return;
    }
    if (state.conflict) {
      status(
        state,
        'This project changed elsewhere. Your unsaved draft is still here. Export it or reload before continuing.',
        true
      );
      return;
    }
    status(
      state,
      !state.verified
        ? 'Verify your email address before saving account project changes.'
        : isDirty(state) || hasFormInput(state)
          ? 'Your unsaved draft is still in this tab.'
          : 'All account changes are saved.',
      !state.verified
    );
  }

  const accountStorageKeys = new Set([
    'user',
    'ef_auth_hint',
    'eventflow_logout',
    'eventflow_device_data_owner',
    null,
  ]);

  function concealAccount(state) {
    state.revalidating = true;
    state.authSequence++;
    const dialog = byId('account-workspace-confirm');
    if (dialog.open) {
      dialog.close('cancel');
    }
    syncControls(state);
  }

  async function currentCustomer() {
    const response = await fetch('/api/v1/auth/me', {
      credentials: 'include',
      cache: 'no-store',
    });
    if (response.headers.get('X-EF-Dashboard-Fallback')) {
      throw Error('Account check unavailable');
    }
    if (response.status === 401 || response.status === 403) {
      return null;
    }
    if (!response.ok) {
      throw Error('Account check unavailable');
    }
    return (await response.json()).user || null;
  }

  async function revalidateAccount(state) {
    if (state.sessionChanged) {
      return;
    }
    concealAccount(state);
    const sequence = state.authSequence;
    try {
      const user = await currentCustomer();
      if (sequence !== state.authSequence || state.sessionChanged) {
        return;
      }
      if (user?.id !== state.userId || user?.role !== 'customer') {
        stopForSessionChange(state);
        return;
      }
      confirmAccount(state, user);
    } catch {
      if (sequence !== state.authSequence || state.sessionChanged) {
        return;
      }
      status(
        state,
        'Could not re-check your account. Retry before reopening the private project workspace.',
        true
      );
      byId('account-auth-retry').hidden = false;
    }
    syncControls(state);
  }

  function bindEvents(state) {
    Object.keys(forms).forEach(key => bindForm(state, key));
    byId('account-auth-retry').addEventListener('click', () => {
      state.revalidating = false;
      revalidateAccount(state);
    });
    byId('account-project-select').addEventListener('change', event =>
      loadWorkspace(state, event.target.value)
    );
    byId('account-project-retry').addEventListener('click', () =>
      state.planId ? loadWorkspace(state, state.planId) : loadProjects(state)
    );
    byId('account-workspace-save').addEventListener('click', () => save(state));
    byId('account-workspace-discard').addEventListener('click', () => discard(state));
    byId('account-workspace-reload').addEventListener('click', () => discard(state, true));
    byId('account-workspace-export').addEventListener('click', () => exportDraft(state));
    byId('account-import-open').addEventListener('click', () => previewImport(state));
    byId('account-import-copy').addEventListener('click', () => copyImport(state));
    byId('account-import-cancel').addEventListener('click', () => invalidateImport(state));
    window.addEventListener('storage', event => {
      if (accountStorageKeys.has(event.key)) {
        revalidateAccount(state);
      }
    });
    window.AuthStateManager?.subscribe?.(({ user, state: authStatus }) => {
      if (authStatus !== 'loading' && (user?.id !== state.userId || user?.role !== 'customer')) {
        revalidateAccount(state);
      }
    });
    window.addEventListener('pagehide', event => {
      if (event.persisted && !state.sessionChanged) {
        concealAccount(state);
      }
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) {
        revalidateAccount(state);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        revalidateAccount(state);
      }
    });
    window.addEventListener('beforeunload', event => {
      if (!state.sessionChanged && (isDirty(state) || hasFormInput(state))) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  async function init(user) {
    if (user?.role !== 'customer' || typeof user.id !== 'string' || !user.id) {
      return;
    }
    const state = {
      userId: user.id,
      verified: user.verified === true || user.emailVerified === true,
      planId: '',
      projects: [],
      snapshot: null,
      draft: null,
      version: '',
      loading: false,
      saving: false,
      conflict: false,
      sessionChanged: false,
      revalidating: false,
      requestVersion: 0,
      authSequence: 0,
      editing: { contacts: null, tasks: null },
      formPending: { contacts: false, tasks: false },
      importPreview: null,
      epoch: 0,
    };
    accountSection().hidden = false;
    bindEvents(state);
    await loadProjects(state);
  }

  async function start(worksheet) {
    const message = byId('worksheet-access-message');
    let user = null;
    try {
      user = await currentCustomer();
    } catch {
      message.replaceChildren(
        document.createTextNode('Could not verify your account. '),
        button('Try again', () => {
          message.textContent = 'Checking your account…';
          start(worksheet);
        })
      );
      return;
    }
    await Promise.all([init(user), worksheet.init(user)]);
  }

  window.NTAccountProjectWorkspace = { init, start };
})();
