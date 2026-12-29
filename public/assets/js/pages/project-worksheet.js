'use strict';

(function () {
  const byId = id => document.getElementById(id);
  const collections = {
    budgetItems: {
      host: 'plan-budget',
      singular: 'budget line',
      empty: 'Add a budget line to compare an estimate with the actual cost.',
      remove: 'data-remove-budget',
      columns: [
        ['Item', 'label'],
        ['Estimate', 'estimate'],
        ['Actual', 'actual'],
        ['Notes', 'notes'],
      ],
    },
    guests: {
      host: 'plan-guests',
      singular: 'contact',
      empty: 'Keep track of the people responsible for your project.',
      remove: 'data-remove-guest',
      columns: [
        ['Name', 'name'],
        ['Role', 'role'],
        ['Notes', 'notes'],
      ],
    },
    tasks: {
      host: 'plan-tasks',
      singular: 'task',
      empty: 'Add a task and tick it off when complete.',
      remove: 'data-remove-task',
      columns: [
        ['Done', 'done'],
        ['Task', 'label'],
        ['Due', 'due'],
      ],
    },
    timeline: {
      host: 'plan-timeline',
      singular: 'schedule activity',
      empty: 'Add an activity or date to this device worksheet.',
      remove: 'data-remove-timeline',
      columns: [
        ['Date or time', 'time'],
        ['Activity', 'item'],
        ['Who', 'owner'],
      ],
    },
  };

  const text = value => (value === null || value === undefined ? '' : String(value));
  const empty = () => ({
    version: 2,
    budgetItems: [],
    guests: [],
    tasks: [],
    timeline: [],
    notes: '',
  });

  function element(tag, label = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = label;
    if (className) {
      node.className = className;
    }
    return node;
  }

  function validRows(value) {
    if (!Array.isArray(value)) {
      return false;
    }
    const ids = new Set();
    return value.every(row => {
      if (!row || typeof row.id !== 'string' || !row.id || ids.has(row.id) || Array.isArray(row)) {
        return false;
      }
      ids.add(row.id);
      return true;
    });
  }

  function parseWorksheet(raw) {
    if (!raw) {
      return empty();
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid worksheet');
    }
    const plan = { ...empty(), ...parsed };
    if (
      Object.keys(collections).some(key => !validRows(plan[key])) ||
      typeof plan.notes !== 'string'
    ) {
      throw new Error('Invalid worksheet');
    }
    return plan;
  }

  function download(content, filename, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const link = element('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function updateStorageStatus(message, warning = false) {
    const status = byId('cloud-status');
    status.textContent = message;
    status.classList.toggle('pw-status--warning', warning);
  }

  function createWorkspace(user) {
    const key = `nowtrades_plan_v2:${user.id}`;
    let lastStored = null;
    let readable = true;
    try {
      lastStored = localStorage.getItem(key);
    } catch {
      readable = false;
    }
    const plan = parseWorksheet(lastStored);
    const workspace = {
      userId: user.id,
      plan,
      storageConflict: false,
      savedTrades: [],
      savedTradesKnown: false,
      save() {
        if (workspace.storageConflict) {
          updateStorageStatus(
            'Another tab changed this device worksheet. Your changes remain in this tab only. Export before reloading.',
            true
          );
          return false;
        }
        try {
          if (!readable || localStorage.getItem(key) !== lastStored) {
            workspace.storageConflict = readable;
            throw new Error('Storage changed or unavailable');
          }
          const next = JSON.stringify(plan);
          localStorage.setItem(key, next);
          lastStored = next;
          updateStorageStatus('Saved in this browser. Not synced to an account project.');
          return true;
        } catch {
          const message = workspace.storageConflict
            ? 'Another tab changed this device worksheet. Your changes remain in this tab only. Export before reloading.'
            : 'Not saved. Browser storage is unavailable. Export your changes before leaving.';
          updateStorageStatus(message, true);
          return false;
        }
      },
    };
    if (readable) {
      updateStorageStatus(
        lastStored
          ? 'Saved worksheet on this device. Not synced to an account project.'
          : 'New worksheet. Changes are saved on this device only.'
      );
    } else {
      updateStorageStatus(
        'Browser storage is unavailable. This worksheet is held in this tab only; export before leaving.',
        true
      );
    }
    window.addEventListener('storage', event => {
      if (event.key === key && event.newValue !== lastStored) {
        workspace.storageConflict = true;
        updateStorageStatus(
          'Another tab changed this device worksheet. Reload to view the new version or export this tab’s copy.',
          true
        );
      }
    });
    return workspace;
  }

  function disableWorkspace(message) {
    byId('worksheet-access').hidden = false;
    byId('worksheet-access-message').textContent = message;
    byId('worksheet-content').hidden = true;
  }

  function recoverRawWorksheet(user) {
    disableWorkspace(
      'Saved worksheet data could not be read safely. It has not been changed. Download the original copy before seeking help.'
    );
    const backup = byId('worksheet-raw-backup');
    backup.hidden = false;
    backup.addEventListener('click', () => {
      try {
        const raw = localStorage.getItem(`nowtrades_plan_v2:${user.id}`);
        if (raw !== null) {
          download(raw, 'nowtrades-worksheet-backup.txt', 'text/plain;charset=utf-8');
        }
      } catch {
        byId('worksheet-access-message').textContent =
          'Browser storage is unavailable. The backup could not be read.';
      }
    });
  }

  function rowControl(workspace, collectionKey, row) {
    const config = collections[collectionKey];
    const action = element('button', 'Remove', 'cta secondary pw-remove');
    action.type = 'button';
    action.setAttribute(config.remove, row.id);
    action.setAttribute(
      'aria-label',
      `Remove ${config.singular}: ${row.label || row.name || row.item || row.id}`
    );
    action.addEventListener('click', () => {
      workspace.plan[collectionKey] = workspace.plan[collectionKey].filter(
        item => item.id !== row.id
      );
      workspace.save();
      renderCollection(workspace, collectionKey);
      updateProgress(workspace);
      const form = byId(`worksheet-${collectionKey}-form`);
      form?.querySelector('input')?.focus();
    });
    return action;
  }

  function renderCell(workspace, collectionKey, row, [label, key]) {
    const cell = element('td');
    cell.dataset.label = label;
    if (collectionKey === 'tasks' && key === 'done') {
      const checked = element('input');
      checked.type = 'checkbox';
      checked.checked = row.done === true;
      checked.setAttribute('aria-label', `Complete ${text(row.label)}`);
      checked.setAttribute('data-toggle-task', row.id);
      checked.addEventListener('change', () => {
        row.done = checked.checked;
        workspace.save();
        updateProgress(workspace);
      });
      cell.append(checked);
    } else {
      cell.textContent = text(row[key]);
    }
    return cell;
  }

  function renderCollection(workspace, collectionKey) {
    const config = collections[collectionKey];
    const host = byId(config.host);
    const rows = workspace.plan[collectionKey];
    if (!rows.length) {
      host.replaceChildren(element('p', config.empty, 'plan-list-empty'));
      return;
    }
    const panel = element('div', '', 'plan-list-block');
    const table = element('table');
    const thead = element('thead');
    const header = element('tr');
    config.columns.forEach(([label]) => {
      const th = element('th', label);
      th.scope = 'col';
      header.append(th);
    });
    header.append(element('th', 'Actions'));
    thead.append(header);
    const tbody = element('tbody');
    rows.forEach(row => {
      const tr = element('tr');
      config.columns.forEach(column =>
        tr.append(renderCell(workspace, collectionKey, row, column))
      );
      const actions = element('td');
      actions.append(rowControl(workspace, collectionKey, row));
      tr.append(actions);
      tbody.append(tr);
    });
    table.append(thead, tbody);
    panel.append(table);
    host.replaceChildren(panel);
  }

  function readTradeName(value) {
    const entities = {
      '&amp;': '&',
      '&quot;': '"',
      '&#x27;': "'",
      '&lt;': '<',
      '&gt;': '>',
      '&#x2F;': '/',
    };
    return text(value).replace(/&(?:amp|quot|#x27|lt|gt|#x2F);/g, match => entities[match]);
  }

  function safeTradePath(item) {
    const path = item.href || window.EventFlowSupplierLink?.supplierProfileHref(item);
    return /^\/supplier\/[a-z0-9-]+--[a-f0-9]{16}$/u.test(text(path))
      ? path
      : '/suppliers?filter=saved';
  }

  function renderTrades(host, trades) {
    host.replaceChildren();
    if (!trades.length) {
      host.append(element('p', 'No saved trades to display.', 'plan-list-empty'));
      return;
    }
    const list = element('ul', '', 'pw-trade-list');
    trades.forEach(item => {
      const row = element('li');
      const link = element('a', readTradeName(item.name || item.businessName || 'Trade business'));
      link.href = safeTradePath(item);
      row.append(link);
      if (item.category || item.location) {
        row.append(
          element(
            'p',
            [item.category, item.location].filter(Boolean).map(readTradeName).join(' · ')
          )
        );
      }
      list.append(row);
    });
    host.append(list);
  }

  async function fetchTrades(workspace, legacy = false) {
    const response = await fetch(legacy ? '/api/v1/plan' : '/api/v1/shortlist', {
      credentials: 'include',
      cache: 'no-store',
      headers: legacy
        ? { 'X-Project-Account': workspace.userId }
        : { 'X-Shortlist-Account': workspace.userId },
    });
    if (!response.ok) {
      throw new Error('Saved trades unavailable');
    }
    const data = await response.json();
    const rows = legacy ? data.items : data.data?.items;
    if (!Array.isArray(rows)) {
      throw new Error('Saved trades unavailable');
    }
    return rows.filter(
      row => row && typeof row.id === 'string' && (legacy || row.type === 'supplier')
    );
  }

  function updateProgress(workspace) {
    const { plan, savedTrades, savedTradesKnown } = workspace;
    const allTasks = plan.tasks.length;
    const done = plan.tasks.filter(task => task.done === true).length;
    const checks = [
      [savedTradesKnown ? savedTrades.length > 0 : null, 'Tradesperson saved'],
      [plan.guests.length > 0, 'Project contact added'],
      [plan.timeline.length > 0, 'Worksheet schedule started'],
      [
        allTasks > 0 && done === allTasks,
        allTasks ? `Tasks: ${done}/${allTasks} complete` : 'Checklist completed',
      ],
    ];
    const known = checks.filter(([passed]) => passed === true).length;
    const progress = byId('plan-progress-percent');
    progress.textContent = savedTradesKnown
      ? `${known * 25}% complete`
      : `${known} of 4 checks confirmed`;
    const breakdown = byId('plan-progress-breakdown');
    breakdown.replaceChildren(
      ...checks.map(([passed, label]) =>
        element(
          'li',
          passed === null ? 'Saved trades unavailable' : label,
          passed ? 'pw-check-done' : 'pw-check-open'
        )
      )
    );
  }

  async function loadTrades(workspace, legacy = false) {
    const host = byId(legacy ? 'older-plan-list' : 'plan-list');
    const button = byId(legacy ? 'older-plan-load' : 'worksheet-saved-retry');
    button.disabled = true;
    host.replaceChildren(element('p', 'Loading saved trades…', 'plan-list-empty'));
    try {
      const rows = await fetchTrades(workspace, legacy);
      if (!legacy) {
        workspace.savedTrades = rows;
        workspace.savedTradesKnown = true;
        updateProgress(workspace);
      }
      renderTrades(host, rows);
      button.hidden = true;
    } catch {
      if (!legacy) {
        workspace.savedTrades = [];
        workspace.savedTradesKnown = false;
        updateProgress(workspace);
      }
      host.replaceChildren(
        element('p', 'Could not load this saved-trades list. Try again.', 'pw-load-error')
      );
      button.hidden = false;
    } finally {
      button.disabled = false;
    }
  }

  function makeRow(form) {
    const fields = Object.fromEntries(
      Array.from(new FormData(form), ([key, value]) => [key, text(value).trim()])
    );
    return { ...fields, id: crypto.randomUUID() };
  }

  function bindCollection(workspace, key) {
    const form = byId(`worksheet-${key}-form`);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!form.reportValidity()) {
        return;
      }
      const row = makeRow(form);
      const required = form.querySelector('[required]');
      if (required && !row[required.name]) {
        required.setCustomValidity('Enter a value before adding this item.');
        required.reportValidity();
        required.addEventListener('input', () => required.setCustomValidity(''), { once: true });
        return;
      }
      if (key === 'tasks') {
        row.done = false;
      }
      workspace.plan[key].push(row);
      workspace.save();
      form.reset();
      renderCollection(workspace, key);
      updateProgress(workspace);
      form.querySelector('input').focus();
    });
    renderCollection(workspace, key);
  }

  function csvCell(value) {
    const raw = text(value);
    const safe = /^\s*[=+@-]/u.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/gu, '""')}"`;
  }

  function exportWorksheet(workspace) {
    const { plan, savedTrades, savedTradesKnown } = workspace;
    const tradeRows = savedTradesKnown
      ? savedTrades.map(item => [
          'Saved trades (account)',
          readTradeName(item.name),
          readTradeName(item.category),
          '',
          '',
          readTradeName(item.location),
        ])
      : [['Saved trades (account)', 'Unavailable at export', '', '', '', '']];
    const rows = [
      ['Section', 'Name', 'Role or due date', 'Estimate', 'Actual', 'Notes'],
      ...tradeRows,
      ...plan.budgetItems.map(row => [
        'Device budget',
        row.label,
        '',
        row.estimate,
        row.actual,
        row.notes,
      ]),
      ...plan.guests.map(row => ['Device contact', row.name, row.role, '', '', row.notes]),
      ...plan.tasks.map(row => [
        'Device task',
        row.label,
        row.due,
        '',
        '',
        row.done ? 'Done' : 'Open',
      ]),
      ...plan.timeline.map(row => ['Device schedule', row.item, row.time, '', '', row.owner]),
      ['Device notes', '', '', '', '', plan.notes],
    ];
    download(
      `\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}`,
      'nowtrades-project.csv',
      'text/csv;charset=utf-8'
    );
  }

  function bindNotes(workspace) {
    const notes = byId('plan-notes');
    notes.value = workspace.plan.notes;
    const save = () => {
      workspace.plan.notes = notes.value;
      byId('notes-status').textContent = workspace.save()
        ? 'Saved on this device'
        : 'Unsaved in this tab';
    };
    notes.addEventListener('input', save);
    byId('save-notes').addEventListener('click', save);
  }

  async function init(user) {
    if (!user || user.role !== 'customer' || typeof user.id !== 'string' || !user.id) {
      disableWorkspace('Sign in with a customer account to open your private device worksheet.');
      byId('worksheet-sign-in').hidden = false;
      return;
    }
    let workspace = null;
    try {
      workspace = createWorkspace(user);
    } catch {
      recoverRawWorksheet(user);
      return;
    }
    byId('worksheet-access').hidden = true;
    byId('worksheet-content').hidden = false;
    Object.keys(collections).forEach(key => bindCollection(workspace, key));
    bindNotes(workspace);
    updateProgress(workspace);
    byId('worksheet-saved-retry').addEventListener('click', () => loadTrades(workspace));
    byId('older-plan-load').addEventListener('click', () => loadTrades(workspace, true));
    byId('print-plan').addEventListener('click', () => window.print());
    byId('export-csv').addEventListener('click', () => exportWorksheet(workspace));
    await loadTrades(workspace);
  }

  window.NTWorksheet = { init };
})();
