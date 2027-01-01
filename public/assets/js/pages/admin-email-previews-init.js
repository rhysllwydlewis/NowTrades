'use strict';
(function () {
  let templates = [];
  let activeTemplate = null;
  let defaultTestEmail = '';
  let listState = 'idle';

  function escapeHtml(value) {
    return String(value || '').replace(
      /[&<>"']/g,
      ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[ch]
    );
  }

  function setStatus(message, type) {
    const el = document.getElementById('emailPreviewStatus');
    if (!el) {
      return;
    }
    el.textContent = message || '';
    el.className = `campaigns-status${type ? ` campaigns-status--${type}` : ''}`;
  }

  function writeFrame(frame, html) {
    const doc = frame.contentDocument || frame.contentWindow.document;
    doc.open();
    doc.write(html || '<p>Preview unavailable.</p>');
    doc.close();
  }

  function renderCategories() {
    const select = document.getElementById('emailPreviewCategory');
    const previous = select.value;
    const seen = new Map();
    templates.forEach(t => seen.set(t.category, t.categoryLabel));
    select.innerHTML = `<option value="">All categories</option>${Array.from(seen.entries())
      .map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`)
      .join('')}`;
    if (seen.has(previous)) {
      select.value = previous;
    }
  }

  function filteredTemplates() {
    const query = (document.getElementById('emailPreviewSearch').value || '').toLowerCase();
    const category = document.getElementById('emailPreviewCategory').value;
    return templates.filter(t => {
      const haystack = `${t.name} ${t.categoryLabel} ${t.purpose}`.toLowerCase();
      return (!category || t.category === category) && (!query || haystack.includes(query));
    });
  }

  function hasHtml(template) {
    return typeof template?.html === 'string' && Boolean(template.html.trim());
  }

  function templateExceptions(template) {
    const warnings = [];
    if (typeof template.preheader !== 'string' || !template.preheader.trim()) {
      warnings.push('Preheader missing');
    }
    if (typeof template.textPreview !== 'string' || !template.textPreview.trim()) {
      warnings.push('Text fallback missing');
    }
    if (!hasHtml(template)) {
      warnings.push('HTML preview unavailable');
    }
    return warnings.join(' · ');
  }

  function templateDetails(template) {
    const path = typeof template.filePath === 'string' ? template.filePath.trim() : '';
    const variables = Array.isArray(template.variables) ? template.variables.join(', ') : '';
    if (!path && !Array.isArray(template.variables)) {
      return '';
    }
    return `<details class="email-preview-card-details"><summary>Template details</summary>
      ${path ? `<p>${escapeHtml(path)}</p>` : ''}
      ${Array.isArray(template.variables) ? `<p><strong>Variables:</strong> ${escapeHtml(variables || 'none')}</p>` : ''}
      </details>`;
  }

  function renderGrid() {
    if (listState !== 'confirmed') {
      return;
    }
    const grid = document.getElementById('emailPreviewGrid');
    const visible = filteredTemplates();
    if (!visible.length) {
      grid.textContent = templates.length
        ? 'No templates match your filters.'
        : 'No templates available.';
      return;
    }
    grid.innerHTML = visible
      .map(
        t => `
      <article class="email-preview-card" data-template="${escapeHtml(t.name)}">
        <div class="email-preview-card-head">
          <h3>${escapeHtml(t.name)}</h3>
          <p>${escapeHtml(t.purpose)}</p>
          <p class="email-preview-meta small">${escapeHtml(t.categoryLabel)}</p>
          ${templateExceptions(t) ? `<p class="email-preview-warning">${escapeHtml(templateExceptions(t))}</p>` : ''}
          ${templateDetails(t)}
        </div>
        <div class="email-preview-frame-wrap"><iframe class="email-preview-frame" title="${escapeHtml(t.name)} email preview" sandbox="allow-same-origin"></iframe></div>
        <div class="email-preview-actions">
          <button class="btn btn-primary" type="button" data-action="open"${hasHtml(t) ? '' : ' disabled'}>Large preview</button>
          <button class="btn btn-secondary" type="button" data-action="copy"${hasHtml(t) ? '' : ' disabled'}>Copy HTML</button>
          <div class="email-preview-test">
            <input type="email" value="${escapeHtml(defaultTestEmail)}" placeholder="admin@example.com" aria-label="Test recipient for ${escapeHtml(t.name)}">
            <button class="btn btn-secondary" type="button" data-action="test">Send test</button>
          </div>
        </div>
      </article>`
      )
      .join('');

    grid.querySelectorAll('.email-preview-card').forEach(card => {
      const name = card.getAttribute('data-template');
      const template = templates.find(t => t.name === name);
      writeFrame(card.querySelector('iframe'), template && template.html);
      card.addEventListener('click', event => {
        const action = event.target && event.target.getAttribute('data-action');
        if (!action) {
          return;
        }
        if (action === 'open') {
          openDialog(template);
        }
        if (action === 'copy') {
          copyHtml(template);
        }
        if (action === 'test') {
          sendTest(template, card.querySelector('input'));
        }
      });
    });
  }

  function openDialog(template) {
    if (!hasHtml(template)) {
      return;
    }
    activeTemplate = template;
    setDialogStatus('');
    document.getElementById('emailPreviewDialogTitle').textContent = template.name;
    document.getElementById('emailPreviewDialogMeta').textContent = template.categoryLabel;
    writeFrame(document.getElementById('emailPreviewDialogFrame'), template.html);
    document.getElementById('emailPreviewDialog').showModal();
  }

  async function copyHtml(template) {
    if (!hasHtml(template)) {
      return;
    }
    try {
      await navigator.clipboard.writeText(template.html);
      setStatus(`Copied ${template.name} HTML to clipboard.`, 'success');
    } catch {
      setStatus('Could not copy HTML. Open the large preview to download it instead.', 'error');
    }
  }

  function downloadHtml() {
    if (!activeTemplate) {
      return;
    }
    const blob = new Blob([activeTemplate.html || ''], { type: 'text/html' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${activeTemplate.name}-preview.html`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function setDialogStatus(message) {
    document.getElementById('emailPreviewDialogStatus').textContent = message;
  }

  function isolatedPreview(template) {
    return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src about:; style-src 'unsafe-inline'; img-src 'self' https: data:; font-src data:">
      <title>${escapeHtml(template.name)} email preview</title>
      <style>html,body{height:100%;margin:0}iframe{display:block;width:100%;height:100%;border:0}</style>
      </head><body><iframe sandbox="" title="${escapeHtml(template.name)} email preview"
      srcdoc="${escapeHtml(template.html)}"></iframe></body></html>`;
  }

  function openWindow() {
    if (!activeTemplate || !hasHtml(activeTemplate)) {
      return;
    }
    // A noopener feature string returns null even on a successful open in many
    // browsers. Isolate the empty document before writing anything to it.
    let previewWindow = null;
    try {
      previewWindow = window.open('', '_blank');
      if (!previewWindow) {
        setDialogStatus('Your browser blocked the preview. Use Download HTML instead.');
        return;
      }
      previewWindow.opener = null;
      previewWindow.document.open();
      previewWindow.document.write(isolatedPreview(activeTemplate));
      previewWindow.document.close();
      setDialogStatus('Opened the selected preview in a new tab.');
    } catch {
      previewWindow?.close();
      setDialogStatus('Could not open the preview. Use Download HTML instead.');
    }
  }

  async function sendTest(template, input) {
    const to = input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      setStatus('Enter one valid test email address.', 'error');
      return;
    }
    setStatus(`Sending ${template.name} test…`, '');
    try {
      await AdminShared.api(
        `/api/admin/email-previews/${encodeURIComponent(template.name)}/test-send`,
        'POST',
        { to }
      );
      setStatus(`Test email sent to ${to}.`, 'success');
    } catch (err) {
      setStatus(err && err.message ? err.message : 'Test send failed.', 'error');
    }
  }

  function validTemplateList(data) {
    return (
      data?.ok === true &&
      Array.isArray(data.templates) &&
      data.templates.every(
        template => template && typeof template.name === 'string' && template.name.trim()
      ) &&
      new Set(data.templates.map(template => template.name)).size === data.templates.length
    );
  }

  async function loadPreviews() {
    if (listState === 'loading') {
      return;
    }
    listState = 'loading';
    const grid = document.getElementById('emailPreviewGrid');
    const refresh = document.getElementById('emailPreviewRefresh');
    refresh.disabled = true;
    refresh.textContent = 'Refresh previews';
    grid.setAttribute('aria-busy', 'true');
    grid.replaceChildren();
    setStatus('Loading email previews…', '');
    try {
      const data = await AdminShared.api('/api/admin/email-previews', 'GET');
      if (!validTemplateList(data)) {
        throw new Error('Template list not confirmed');
      }
      defaultTestEmail = data.defaultTestEmail || '';
      templates = data.templates;
      listState = 'confirmed';
      renderCategories();
      renderGrid();
      setStatus(`${templates.length} templates.`, 'success');
    } catch {
      listState = 'unavailable';
      templates = [];
      grid.replaceChildren();
      setStatus('Could not load email previews. Select Retry previews to try again.', 'error');
      refresh.textContent = 'Retry previews';
    } finally {
      grid.setAttribute('aria-busy', 'false');
      refresh.disabled = false;
    }
  }

  // The template previews are the Templates tab of the Email Centre; they load when the tab is first opened.
  let started = false;

  function start() {
    if (started) {
      return;
    }
    started = true;
    document.getElementById('emailPreviewSearch').addEventListener('input', renderGrid);
    document.getElementById('emailPreviewCategory').addEventListener('change', renderGrid);
    document.getElementById('emailPreviewRefresh').addEventListener('click', loadPreviews);
    document
      .getElementById('emailPreviewDialogClose')
      .addEventListener('click', () => document.getElementById('emailPreviewDialog').close());
    document.getElementById('emailPreviewDownload').addEventListener('click', downloadHtml);
    document.getElementById('emailPreviewOpenWindow').addEventListener('click', openWindow);
    AdminShared.fetchCSRFToken()
      .catch(() => null)
      .then(loadPreviews);
  }

  window.AdminEmailPreviews = { start };
})();
