/**
 * EventFlow UK locations — admin publishing screen
 *
 * Lists every registry city with its editorial state, quality gate and
 * warnings, and lets an admin move a page through the workflow. The gate is
 * shown as the reasons a page is being held back, not just a score, so a
 * refusal to index is actionable.
 *
 * The editor is deliberately separate from the workflow buttons: saving copy
 * sends nothing but `seo` and `content`, so writing a paragraph can never
 * publish a page, request indexing or mark it reviewed by accident.
 */

'use strict';
(function () {
  const listEl = document.getElementById('efl-admin-list');
  const summaryEl = document.getElementById('efl-admin-summary');
  const filterEl = document.getElementById('efl-admin-filter');
  const searchEl = document.getElementById('efl-admin-search');
  const needsReviewEl = document.getElementById('efl-admin-needs-review');
  const unmappedDetailsEl = document.getElementById('efl-unmapped-suppliers');
  const unmappedListEl = document.getElementById('efl-unmapped-suppliers-list');
  const dialogEl = document.getElementById('efl-editor');
  const categoryDialog = document.getElementById('efl-category-register');
  const categoryListEl = document.getElementById('efl-category-list');
  const categoryStatusEl = document.getElementById('efl-category-status');

  if (!listEl) {
    return;
  }

  /** Field limits, replaced by the ones the API reports on first load. */
  let limits = {
    introMaxLength: 1200,
    sectionBodyMaxLength: 4000,
    sectionTitleMaxLength: 120,
    faqQuestionMaxLength: 200,
    faqAnswerMaxLength: 2000,
    maxSections: 8,
    maxFaqs: 10,
  };

  /** Every city the last load returned, so searching does not need another request. */
  let allItems = [];
  const PAGE_SIZE = 12;
  let currentPage = 1;
  let listRequest = 0;
  let loadingList = true;

  /** The summary line of the last load, before any search is described. */
  let summaryBase = '';

  /** Slug currently open in the editor, or null. */
  let editingSlug = null;

  /** City currently open in the editor, or null. */
  let editingCity = null;
  let editingCategorySlug = null;
  let categoryCity = null;
  let categoryItems = [];
  let categoryRequest = 0;
  let categoryLoading = false;
  let categoryActionPending = false;
  let savingEditor = false;
  let editorRequest = 0;

  /** URL whose attribution is currently held in the hidden hero fields. */
  let attributedHeroUrl = '';

  /** The live-composed introduction for the city currently open, if any. */
  let currentAutomaticIntro = '';

  /** Whether the editor holds changes that have not been saved. */
  let dirty = false;

  /** Cached CSRF token, fetched once per page load. */
  let csrfToken = null;

  const SEO_TITLE_MAX = 70;
  const SEO_DESCRIPTION_MAX = 160;
  const HERO_URL_MAX = 500;
  const HERO_ALT_MAX = 200;
  const HERO_CREDIT_MAX = 160;
  const HERO_SOURCE_URL_MAX = 500;
  const SOURCE_NAME_MAX = 120;
  const SOURCE_URL_MAX = 500;
  const SOURCE_DATE_MAX = 40;

  /**
   * Escape text for insertion into markup.
   * @param {string} value Raw value.
   * @returns {string} Escaped value.
   */
  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Ask the operator a yes/no question, in the page rather than in a browser
   * dialog — admin screens here never use native `confirm`.
   * @param {string} message Question to ask.
   * @param {string} [confirmLabel] Label for the affirmative button.
   * @returns {Promise<boolean>} True when confirmed.
   */
  function adminConfirm(message, confirmLabel) {
    const dialog = document.getElementById('efl-confirm');
    if (!dialog) {
      return Promise.resolve(true);
    }
    document.getElementById('efl-confirm-message').textContent = message;
    document.getElementById('efl-confirm-yes').textContent = confirmLabel || 'Confirm';

    return new Promise(resolve => {
      const finish = answer => {
        dialog.removeEventListener('click', onClick);
        dialog.removeEventListener('cancel', onCancel);
        if (typeof dialog.close === 'function' && dialog.open) {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
        resolve(answer);
      };
      function onClick(event) {
        const button = event.target.closest('button[data-confirm]');
        if (button) {
          finish(button.getAttribute('data-confirm') === 'yes');
        }
      }
      function onCancel(event) {
        event.preventDefault();
        finish(false);
      }

      dialog.addEventListener('click', onClick);
      dialog.addEventListener('cancel', onCancel);
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', 'open');
      }
    });
  }

  /**
   * The CSRF token for state-changing requests.
   *
   * The cookie is the source of truth, but it is only set once something has
   * asked for it, so fall back to the endpoint that mints one.
   * @returns {Promise<string>} Token, or an empty string.
   */
  async function getCsrfToken() {
    if (csrfToken) {
      return csrfToken;
    }
    const fromCookie = window.EventFlowCsrf ? window.EventFlowCsrf.get() : '';
    if (fromCookie) {
      csrfToken = fromCookie;
      return csrfToken;
    }
    try {
      const response = await fetch('/api/csrf-token', { credentials: 'same-origin' });
      const payload = await response.json();
      csrfToken = payload.csrfToken || payload.token || '';
    } catch (error) {
      csrfToken = '';
    }
    return csrfToken;
  }

  /**
   * Call the admin API.
   * @param {string} url Endpoint.
   * @param {Object} [options] Fetch options.
   * @returns {Promise<Object>} Response payload data.
   */
  async function api(url, options = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (options.method && options.method !== 'GET') {
      headers['X-CSRF-Token'] = await getCsrfToken();
    }
    const response = await fetch(url, {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const payload = await response.json();
    if (!response.ok || !payload.success) {
      throw new Error((payload && payload.error) || 'Request failed');
    }
    return payload.data;
  }

  /**
   * Render a details block, or nothing when the list is empty.
   * @param {string} summary Summary text.
   * @param {string[]} items List items.
   * @returns {string} HTML.
   */
  function renderDetails(summary, items) {
    if (!items || !items.length) {
      return '';
    }
    const listItems = items.map(item => `<li>${escapeHtml(item)}</li>`).join('');
    return `<details><summary>${escapeHtml(summary)}</summary><ul>${listItems}</ul></details>`;
  }

  /**
   * A one-line explanation of what a page's state means for the public.
   * @param {Object} item Admin row.
   * @returns {string} Explanation.
   */
  function describeState(item) {
    if (item.categorySlug && !item.parentVisible) {
      return 'The parent location is not public, so this trade page is not reachable.';
    }
    if (item.status === 'pilot') {
      return 'Pilot: publicly visible to anyone with the link, but noindex.';
    }
    if (item.status === 'published') {
      return item.indexable
        ? 'Published and indexable.'
        : 'Published and public, but held back from search engines by the gate.';
    }
    return `${item.status}: not reachable by the public.`;
  }

  /**
   * Render one city card.
   * @param {Object} item Admin row.
   * @returns {string} Card HTML.
   */
  function renderCard(item, parentSlug = null) {
    const reviewed = item.lastReviewedAt ? String(item.lastReviewedAt).slice(0, 10) : 'never';
    const publicPath = parentSlug ? `${encodeURIComponent(parentSlug)}/${encodeURIComponent(item.slug)}` : encodeURIComponent(item.slug);
    const reachable = parentSlug ? item.publicReachable === true : ['pilot', 'published'].includes(item.status);
    const blocked = parentSlug && !item.parentVisible ? ' disabled' : '';
    const publicPreview = reachable
        ? `<a class="efl-btn efl-btn--ghost" href="/locations/${escapeHtml(publicPath)}" target="_blank" rel="noopener">Public page</a>`
        : '';

    return `<div class="efl-card" data-slug="${escapeHtml(item.slug)}">
      <h3>${escapeHtml(item.name)}${item.type === 'county' ? ' <span class="efl-badge efl-badge--neutral" title="A county, not a single city">County</span>' : ''}</h3>
      <p class="efl-card__meta">
        <span class="efl-relationship">${escapeHtml(item.status)}</span>
        <span>Score ${escapeHtml(item.gate.score)}/${escapeHtml(item.gate.passMark)}</span>
        <span>${item.indexable ? 'Indexable' : 'Not indexable'}</span>
        ${item.managedBy === 'automation' ? '<span title="Published automatically once it had real supplier coverage. Saving here hands it to you.">Auto-published</span>' : ''}
        ${item.needsReview ? '<span class="efl-badge efl-badge--warn" title="Auto-published and no human has reviewed it yet">Needs review</span>' : ''}
      </p>
      <p>${escapeHtml(item.supplierCount)} suppliers · ${parentSlug ? '' : `${escapeHtml(item.categoryCount)} categories · `}reviewed ${escapeHtml(reviewed)}</p>
      <p class="efl-actions">
        <button type="button" class="efl-btn efl-btn--solid" data-action="edit">Edit</button>
        <button type="button" class="efl-btn efl-btn--ghost" data-action="draft-preview">Preview</button>
        ${publicPreview}
        ${parentSlug ? '' : '<button type="button" class="efl-btn efl-btn--ghost" data-action="trade-pages">Trade pages</button>'}
      </p>
      ${renderDetails('Why it cannot be indexed', item.gate.blockers)}
      ${renderDetails('Editorial warnings', item.warnings)}
      ${renderDetails(
        'Guides shown on this page',
        (item.guides || []).map(guide => guide.title)
      )}
      <details class="efl-admin-workflow">
        <summary aria-label="Publication actions for ${escapeHtml(item.name)}">Publication actions</summary>
        <p class="efl-note">${escapeHtml(describeState(item))}</p>
        <p class="efl-actions">
        <button type="button" class="efl-btn efl-btn--ghost" data-action="pilot"${blocked}>Pilot</button>
        <button type="button" class="efl-btn efl-btn--ghost" data-action="publish"${blocked}>Publish</button>
        ${
          item.status === 'pilot' || item.status === 'published'
            ? '<button type="button" class="efl-btn efl-btn--ghost" data-action="unpublish">Unpublish</button>'
            : ''
        }
        ${
          item.status === 'retired'
            ? '<button type="button" class="efl-btn efl-btn--ghost" data-action="restore">Restore as draft</button>'
            : '<button type="button" class="efl-btn efl-btn--ghost" data-action="retire">Retire</button>'
        }
        <button type="button" class="efl-btn efl-btn--ghost" data-action="index">${
          item.indexingRequested ? 'Stop requesting indexing' : 'Request indexing'
        }</button>
        <button type="button" class="efl-btn efl-btn--ghost" data-action="review">Mark reviewed</button>
        </p>
      </details>
    </div>`;
  }

  /**
   * Draw the cards that match the search box, and say how many that is.
   * @returns {void} Nothing.
   */
  function renderList() {
    const term = searchEl ? searchEl.value.trim().toLowerCase() : '';
    const shown = term
      ? allItems.filter(item =>
          [item.name, item.slug, item.region, item.nation, ...(item.alternateNames || [])]
            .some(value => String(value || '').toLowerCase().includes(term))
        )
      : allItems;
    const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
    currentPage = Math.max(1, Math.min(currentPage, totalPages));
    const offset = (currentPage - 1) * PAGE_SIZE;
    const visible = shown.slice(offset, offset + PAGE_SIZE);
    summaryEl.textContent = shown.length
      ? `${summaryBase} · Showing ${offset + 1}–${offset + visible.length} of ${shown.length}`
      : `${summaryBase} · No matching locations`;
    listEl.innerHTML = visible.length
      ? visible.map(item => renderCard(item)).join('')
      : '<p class="efl-note">No location matches these filters.</p>';

    document.querySelectorAll('.efl-admin-pager').forEach(pager => {
      pager.hidden = totalPages <= 1;
      pager.querySelector('[data-location-page-label]').textContent = `Page ${currentPage} of ${totalPages}`;
      pager.querySelector('[data-location-page="previous"]').disabled = currentPage === 1;
      pager.querySelector('[data-location-page="next"]').disabled = currentPage === totalPages;
    });
  }

  /**
   * Load and render the list.
   * @returns {Promise<void>} Resolves when rendered.
   */
  async function load() {
    const request = ++listRequest;
    loadingList = true;
    listEl.setAttribute('aria-busy', 'true');
    summaryEl.textContent = 'Loading location pages…';
    listEl.replaceChildren();
    renderUnmappedSuppliers([]);
    document.querySelectorAll('.efl-admin-pager').forEach(pager => { pager.hidden = true; });
    const params = new URLSearchParams();
    if (filterEl && filterEl.value) {
      params.set('status', filterEl.value);
    }
    if (needsReviewEl && needsReviewEl.checked) {
      params.set('needsReview', 'true');
    }
    const query = params.toString() ? `?${params.toString()}` : '';
    try {
      const data = await api(`/api/v1/admin/locations${query}`);
      if (request !== listRequest) { return; }
      if (data.limits) {
        limits = { ...limits, ...data.limits };
      }
      const needsReview = data.summary.needsReview
        ? ` · ${data.summary.needsReview} need review`
        : '';
      const unmapped = data.summary.unmappedSuppliers
        ? ` · ${data.summary.unmappedSuppliers} suppliers not yet placed on a city`
        : '';
      summaryBase = `${data.summary.total} locations · ${data.summary.published} published · ${data.summary.pilot} in pilot · ${data.summary.indexable} indexable${needsReview}${unmapped}`;
      allItems = data.items;
      renderList();
      renderUnmappedSuppliers(data.summary.unmappedSupplierList || []);
    } catch (error) {
      if (request !== listRequest) { return; }
      allItems = [];
      listEl.replaceChildren();
      document.querySelectorAll('.efl-admin-pager').forEach(pager => { pager.hidden = true; });
      summaryEl.textContent = `Could not load location pages: ${error.message}`;
    } finally {
      if (request === listRequest) {
        loadingList = false;
        listEl.setAttribute('aria-busy', 'false');
      }
    }
  }

  /**
   * Show the suppliers the registry could not place on any city page, so an
   * admin can see who they are without a database query.
   * @param {Object[]} suppliers Unmapped supplier summaries.
   * @returns {void} Nothing.
   */
  function renderUnmappedSuppliers(suppliers) {
    if (!unmappedDetailsEl || !unmappedListEl) {
      return;
    }
    if (!suppliers.length) {
      unmappedDetailsEl.hidden = true;
      unmappedListEl.innerHTML = '';
      return;
    }
    unmappedDetailsEl.hidden = false;
    unmappedListEl.innerHTML = suppliers
      .map(
        supplier =>
          `<li><strong>${escapeHtml(supplier.name)}</strong>${
            supplier.rawLocation ? ` — "${escapeHtml(supplier.rawLocation)}"` : ''
          }</li>`
      )
      .join('');
  }

  function categoryEndpoint(citySlug, categorySlug = '') {
    const base = `/api/v1/admin/locations/${encodeURIComponent(citySlug)}/categories`;
    return categorySlug ? `${base}/${encodeURIComponent(categorySlug)}` : base;
  }

  function categoryDisplay(record, city) {
    return { ...record, slug: record.categorySlug, name: `${record.categoryName} in ${city.name}` };
  }

  async function refreshCategoryRegistry() {
    if (!categoryCity) { return; }
    const city = categoryCity;
    const request = ++categoryRequest;
    categoryLoading = true;
    categoryListEl.setAttribute('aria-busy', 'true');
    categoryStatusEl.textContent = 'Loading trade pages…';
    categoryListEl.replaceChildren();
    try {
      const data = await api(categoryEndpoint(city.slug));
      if (request !== categoryRequest || categoryCity !== city) { return; }
      categoryItems = data.items || [];
      if (data.limits) { limits = { ...limits, ...data.limits }; }
      categoryStatusEl.textContent = categoryItems.length
        ? `${categoryItems.length} trade pages`
        : 'No trade pages with supplier coverage or saved content yet.';
      categoryListEl.innerHTML = categoryItems.map(item => renderCard(categoryDisplay(item, city), city.slug)).join('');
    } catch (error) {
      if (request !== categoryRequest || categoryCity !== city) { return; }
      categoryItems = [];
      categoryStatusEl.textContent = `Could not load trade pages: ${error.message}`;
    } finally {
      if (request === categoryRequest) {
        categoryLoading = false;
        categoryListEl.setAttribute('aria-busy', 'false');
      }
    }
  }

  async function openCategoryRegistry(slug) {
    const city = allItems.find(item => item.slug === slug);
    if (!city || categoryDialog.open) { return; }
    categoryCity = city;
    document.getElementById('efl-category-title').textContent = `Trade pages in ${city.name}`;
    categoryDialog.showModal();
    await refreshCategoryRegistry();
  }

  function closeCategoryRegistry() {
    if (categoryActionPending) { return; }
    const slug = categoryCity?.slug;
    categoryRequest++;
    categoryCity = null;
    categoryItems = [];
    categoryDialog.close();
    const card = [...listEl.querySelectorAll('[data-slug]')].find(item => item.dataset.slug === slug);
    (card?.querySelector('[data-action="trade-pages"]') || searchEl)?.focus();
  }

  // ─── Editor ────────────────────────────────────────────────────────────────

  /**
   * Mark the editor as holding unsaved work.
   * @param {boolean} value Whether there are unsaved changes.
   * @returns {void} Nothing.
   */
  function setDirty(value) {
    dirty = value;
    const note = document.getElementById('efl-editor-dirty');
    if (note) {
      note.textContent = value ? 'Unsaved changes' : '';
    }
  }

  /**
   * Show a character counter beneath a field.
   * @param {HTMLElement} noteEl Note element.
   * @param {HTMLElement} fieldEl Field element.
   * @param {number} max Maximum length.
   * @returns {void} Nothing.
   */
  function updateCounter(noteEl, fieldEl, max) {
    if (!noteEl || !fieldEl) {
      return;
    }
    const length = fieldEl.value.length;
    noteEl.textContent = `${length} / ${max}`;
    noteEl.classList.toggle('efl-field-note--over', length > max);
  }

  /**
   * Wire a field to its counter and to the dirty flag.
   * @param {HTMLElement} fieldEl Field element.
   * @param {HTMLElement} noteEl Note element.
   * @param {number} max Maximum length.
   * @returns {void} Nothing.
   */
  function bindField(fieldEl, noteEl, max) {
    if (!fieldEl) {
      return;
    }
    fieldEl.setAttribute('maxlength', String(max));
    const sync = () => {
      updateCounter(noteEl, fieldEl, max);
      if (fieldEl.id === 'efl-hero-url' && fieldEl.value.trim() !== attributedHeroUrl) {
        document.getElementById('efl-hero-credit').value = '';
        document.getElementById('efl-hero-source-url').value = '';
        attributedHeroUrl = '';
      }
      if (fieldEl.id === 'efl-hero-url' || fieldEl.id === 'efl-hero-alt') {
        updateHeroPreview();
      }
      if (fieldEl.id === 'efl-intro') {
        updateAutomaticIntroNote(currentAutomaticIntro);
      }
      setDirty(true);
    };
    fieldEl.addEventListener('input', sync);
    updateCounter(noteEl, fieldEl, max);
  }

  /**
   * Reflect the selected hero and its Pexels credit in the editor.
   * @returns {void} Nothing.
   */
  function updateHeroPreview() {
    const previewEl = document.getElementById('efl-hero-picker-preview');
    const imageEl = document.getElementById('efl-hero-picker-image');
    const creditEl = document.getElementById('efl-hero-picker-credit');
    const imageUrl = document.getElementById('efl-hero-url').value.trim();
    const alt = document.getElementById('efl-hero-alt').value.trim();
    const credit = document.getElementById('efl-hero-credit').value.trim();
    const sourceUrl = document.getElementById('efl-hero-source-url').value.trim();

    previewEl.hidden = !imageUrl;
    if (!imageUrl) {
      imageEl.removeAttribute('src');
      imageEl.alt = '';
      creditEl.replaceChildren();
      return;
    }

    imageEl.src = imageUrl;
    imageEl.alt = alt;
    creditEl.replaceChildren();
    if (credit && sourceUrl) {
      const link = document.createElement('a');
      link.href = sourceUrl;
      link.target = '_blank';
      link.rel = 'nofollow noopener';
      link.textContent = `Photo by ${credit} on Pexels`;
      creditEl.appendChild(link);
    } else {
      creditEl.textContent = credit ? `Photo by ${credit}` : 'Hero image preview';
    }
  }

  /**
   * Which hero-source radio is currently checked.
   * @returns {string} 'auto' or 'custom'.
   */
  function heroSource() {
    return document.getElementById('efl-hero-source-custom').checked ? 'custom' : 'auto';
  }

  /**
   * Reflect the selected hero source in the note beneath the toggle.
   * @returns {void} Nothing.
   */
  function updateHeroSourceNote() {
    const noteEl = document.getElementById('efl-hero-source-note');
    noteEl.textContent =
      heroSource() === 'custom'
        ? 'This city shows the image below. If it is ever removed or fails to load, the page falls back to the named-city placeholder.'
        : 'This city shows a curated or automatically resolved Pexels photo, refreshed on its own. Any image saved below is kept but not shown until you switch to Custom image.';
  }

  /**
   * Show, when relevant, that a city with no written introduction is not
   * actually blank to visitors — an automatic one is composed from real
   * supplier data. Hidden the moment the field holds anything a human wrote.
   * @param {string|null} automaticIntro The live-composed introduction, if any.
   * @returns {void} Nothing.
   */
  function updateAutomaticIntroNote(automaticIntro) {
    const noteEl = document.getElementById('efl-intro-automatic-note');
    const introEl = document.getElementById('efl-intro');
    const show = Boolean(automaticIntro) && !introEl.value.trim();
    noteEl.hidden = !show;
    if (show) {
      noteEl.textContent = `No introduction has been written. Visitors currently see this, generated automatically from real supplier data: "${automaticIntro}"`;
    }
  }

  /**
   * Offer the pre-cleared photograph for this city, when there is one.
   *
   * The suggestion is never applied on the editor's behalf: a photo only
   * reaches a public page once somebody has looked at it and saved.
   * @param {Object|null} suggestion Curated hero, when the city has one.
   * @returns {void} Nothing.
   */
  function showHeroSuggestion(suggestion) {
    const button = document.getElementById('efl-hero-suggested');
    const note = document.getElementById('efl-hero-suggested-note');
    const alreadyChosen =
      suggestion && document.getElementById('efl-hero-url').value.trim() === suggestion.url;

    button.hidden = !suggestion || alreadyChosen;
    note.hidden = button.hidden;
    if (!button.hidden) {
      note.textContent = `Suggested: ${suggestion.alt} — photo by ${suggestion.credit} on Pexels. Check it looks right before you save.`;
    }
  }

  /**
   * Apply the suggested photograph to the hero fields.
   * @returns {void} Nothing.
   */
  function useSuggestedHero() {
    const suggestion = editingCity && editingCity.suggestedHero;
    if (!suggestion) {
      return;
    }
    document.getElementById('efl-hero-url').value = suggestion.url;
    document.getElementById('efl-hero-alt').value = suggestion.alt;
    document.getElementById('efl-hero-credit').value = suggestion.credit;
    document.getElementById('efl-hero-source-url').value = suggestion.sourceUrl;
    attributedHeroUrl = suggestion.url;
    // Applying a specific photo only means something if it is actually shown.
    document.getElementById('efl-hero-source-custom').checked = true;
    updateHeroSourceNote();
    updateCounter(
      document.querySelector('[data-counter-for="efl-hero-url"]'),
      document.getElementById('efl-hero-url'),
      HERO_URL_MAX
    );
    updateHeroPreview();
    showHeroSuggestion(suggestion);
    setDirty(true);
  }

  /**
   * Open Pexels with a city-specific search and apply the selected photo.
   * @returns {void} Nothing.
   */
  function choosePexelsPhoto() {
    const errorsEl = document.getElementById('efl-editor-errors');
    if (!editingCity || typeof window.PexelsSelector !== 'function') {
      errorsEl.textContent = 'The Pexels photo chooser is unavailable. Refresh and try again.';
      return;
    }

    errorsEl.textContent = '';
    const selector = new window.PexelsSelector();
    const nation = editingCity.nation || 'United Kingdom';
    selector.open(
      (imageUrl, photo = {}) => {
        document.getElementById('efl-hero-url').value = imageUrl;
        document.getElementById('efl-hero-alt').value =
          photo.alt || `${editingCity.name} cityscape`;
        document.getElementById('efl-hero-credit').value = photo.photographer || 'Pexels';
        document.getElementById('efl-hero-source-url').value = photo.url || '';
        attributedHeroUrl = imageUrl;
        document.getElementById('efl-hero-source-custom').checked = true;
        updateHeroSourceNote();
        updateCounter(
          document.querySelector('[data-counter-for="efl-hero-url"]'),
          document.getElementById('efl-hero-url'),
          HERO_URL_MAX
        );
        updateHeroPreview();
        setDirty(true);
      },
      { searchTerm: `${editingCity.name} ${nation} city skyline landmark` }
    );
  }

  /**
   * Renumber the "Section 1 of 8" labels after any add, move or remove.
   * @param {HTMLElement} containerEl Repeatable container.
   * @param {string} noun Singular noun for the label.
   * @param {number} max Maximum entries allowed.
   * @returns {void} Nothing.
   */
  function renumber(containerEl, noun, max) {
    const items = [...containerEl.children];
    items.forEach((item, index) => {
      const label = item.querySelector('.efl-repeatable__label');
      if (label) {
        label.textContent = `${noun} ${index + 1} of ${items.length} (maximum ${max})`;
      }
      const up = item.querySelector('[data-move="up"]');
      const down = item.querySelector('[data-move="down"]');
      if (up) {
        up.disabled = index === 0;
      }
      if (down) {
        down.disabled = index === items.length - 1;
      }
    });
  }

  /**
   * Add one repeatable row.
   * @param {string} templateId Template element id.
   * @param {HTMLElement} containerEl Container element.
   * @param {Object} values Initial values keyed by `data-field`.
   * @param {Object} maxima Maximum length per field.
   * @returns {HTMLElement} The new row.
   */
  function addRow(templateId, containerEl, values, maxima) {
    const template = document.getElementById(templateId);
    const row = template.content.firstElementChild.cloneNode(true);

    Object.keys(maxima).forEach(field => {
      const fieldEl = row.querySelector(`[data-field="${field}"]`);
      if (!fieldEl) {
        return;
      }
      fieldEl.value = values[field] === null || values[field] === undefined ? '' : values[field];
      bindField(fieldEl, row.querySelector(`[data-counter="${field}"]`), maxima[field]);
    });

    containerEl.appendChild(row);
    return row;
  }

  const SECTION_MAXIMA = () => ({
    title: limits.sectionTitleMaxLength,
    body: limits.sectionBodyMaxLength,
    sourceName: SOURCE_NAME_MAX,
    sourceUrl: SOURCE_URL_MAX,
    sourceDate: SOURCE_DATE_MAX,
  });

  const FAQ_MAXIMA = () => ({
    question: limits.faqQuestionMaxLength,
    answer: limits.faqAnswerMaxLength,
  });

  /**
   * Read the repeatable rows back out of the DOM.
   * @param {HTMLElement} containerEl Container element.
   * @param {string[]} fields Field names.
   * @returns {Object[]} Row values.
   */
  function readRows(containerEl, fields) {
    return [...containerEl.children].map(row => {
      const values = {};
      fields.forEach(field => {
        const fieldEl = row.querySelector(`[data-field="${field}"]`);
        values[field] = fieldEl ? fieldEl.value.trim() : '';
      });
      return values;
    });
  }

  /**
   * Fill the editor with one city's record.
   * @param {Object} record Admin row from the API.
   * @returns {void} Nothing.
   */
  function populateEditor(record) {
    document.getElementById('efl-city-hero-fields').hidden = Boolean(editingCategorySlug);
    document.getElementById('efl-editor-title').textContent = `Edit ${record.name}`;
    document.getElementById('efl-editor-state').textContent =
      `${describeState(record)} Saving content here does not change that.`;

    const gateEl = document.getElementById('efl-editor-gate');
    gateEl.innerHTML = `${renderDetails('Why it cannot be indexed', record.gate.blockers)}${renderDetails(
      'Editorial warnings',
      record.warnings
    )}`;

    const seo = record.seo || {};
    const content = record.content || {};

    const fields = [
      ['efl-seo-title', seo.title, SEO_TITLE_MAX],
      ['efl-seo-description', seo.metaDescription, SEO_DESCRIPTION_MAX],
      ['efl-hero-url', content.heroImageUrl, HERO_URL_MAX],
      ['efl-hero-alt', content.heroImageAlt, HERO_ALT_MAX],
      ['efl-intro', content.intro, limits.introMaxLength],
    ];

    fields.forEach(([id, value, max]) => {
      const fieldEl = document.getElementById(id);
      fieldEl.value = value === null || value === undefined ? '' : value;
      bindField(fieldEl, document.querySelector(`[data-counter-for="${id}"]`), max);
    });

    currentAutomaticIntro = record.automaticIntro || '';
    updateAutomaticIntroNote(currentAutomaticIntro);

    document.getElementById('efl-hero-credit').value = content.heroImageCredit || '';
    document.getElementById('efl-hero-source-url').value = content.heroImageSourceUrl || '';
    attributedHeroUrl = content.heroImageUrl || '';
    const isCustomHero = content.heroSource === 'custom';
    document.getElementById('efl-hero-source-auto').checked = !isCustomHero;
    document.getElementById('efl-hero-source-custom').checked = isCustomHero;
    updateHeroSourceNote();
    updateHeroPreview();
    showHeroSuggestion(record.suggestedHero || null);

    const sectionsEl = document.getElementById('efl-sections');
    const faqsEl = document.getElementById('efl-faqs');
    sectionsEl.innerHTML = '';
    faqsEl.innerHTML = '';

    (content.planningSections || []).forEach(section => {
      addRow('efl-section-template', sectionsEl, section, SECTION_MAXIMA());
    });
    (content.faqs || []).forEach(faq => {
      addRow('efl-faq-template', faqsEl, faq, FAQ_MAXIMA());
    });

    document.getElementById('efl-sections-note').textContent =
      `Up to ${limits.maxSections} sections. A section needs both a title and a body to be saved.`;
    document.getElementById('efl-faqs-note').textContent =
      `Up to ${limits.maxFaqs} questions. A question needs both a question and an answer to be saved.`;

    renumber(sectionsEl, 'Section', limits.maxSections);
    renumber(faqsEl, 'Question', limits.maxFaqs);
    document.getElementById('efl-editor-errors').textContent = '';
    setDirty(false);
  }

  /**
   * Build the PATCH body.
   *
   * Only `seo` and `content` are ever sent. Publication state, the indexing
   * request and the reviewed stamp are the workflow buttons' business, and this
   * form must not be able to move them.
   * @returns {Object} PATCH body.
   */
  function collectPayload() {
    const sections = readRows(document.getElementById('efl-sections'), [
      'title',
      'body',
      'sourceName',
      'sourceUrl',
      'sourceDate',
    ]);
    const faqs = readRows(document.getElementById('efl-faqs'), ['question', 'answer']);

    return {
      seo: {
        title: document.getElementById('efl-seo-title').value.trim(),
        metaDescription: document.getElementById('efl-seo-description').value.trim(),
      },
      content: {
        ...(editingCategorySlug ? {} : {
          heroSource: heroSource(),
          heroImageUrl: document.getElementById('efl-hero-url').value.trim(),
          heroImageAlt: document.getElementById('efl-hero-alt').value.trim(),
          heroImageCredit: document.getElementById('efl-hero-credit').value.trim(),
          heroImageSourceUrl: document.getElementById('efl-hero-source-url').value.trim(),
        }),
        intro: document.getElementById('efl-intro').value.trim(),
        planningSections: sections,
        faqs,
      },
    };
  }

  /**
   * Problems that should stop or qualify a save.
   * @param {Object} payload Collected payload.
   * @returns {{blocking: string[], warnings: string[]}} Validation result.
   */
  function validate(payload) {
    const blocking = [];
    const warnings = [];

    const tooLong = (label, value, max) => {
      if (value && value.length > max) {
        blocking.push(`${label} is ${value.length} characters; the limit is ${max}.`);
      }
    };

    tooLong('Page title', payload.seo.title, SEO_TITLE_MAX);
    tooLong('Meta description', payload.seo.metaDescription, SEO_DESCRIPTION_MAX);
    tooLong('Hero image URL', payload.content.heroImageUrl, HERO_URL_MAX);
    tooLong('Hero image alt text', payload.content.heroImageAlt, HERO_ALT_MAX);
    tooLong('Hero image credit', payload.content.heroImageCredit, HERO_CREDIT_MAX);
    tooLong('Hero image source URL', payload.content.heroImageSourceUrl, HERO_SOURCE_URL_MAX);
    tooLong('Introduction', payload.content.intro, limits.introMaxLength);

    if (payload.content.heroImageUrl && !payload.content.heroImageAlt) {
      blocking.push('A hero image needs alt text.');
    }
    if (payload.content.heroSource === 'custom' && !payload.content.heroImageUrl) {
      warnings.push(
        'Custom image is selected but no image URL is set, so the automatic photo will show instead.'
      );
    }
    if (payload.content.heroImageUrl && !/^https?:\/\//i.test(payload.content.heroImageUrl)) {
      blocking.push('The hero image URL must start with http:// or https://.');
    }
    if (
      payload.content.heroImageSourceUrl &&
      !/^https?:\/\//i.test(payload.content.heroImageSourceUrl)
    ) {
      blocking.push('The hero image source URL must start with http:// or https://.');
    }

    payload.content.planningSections.forEach((section, index) => {
      const position = index + 1;
      tooLong(`Section ${position} title`, section.title, limits.sectionTitleMaxLength);
      tooLong(`Section ${position} body`, section.body, limits.sectionBodyMaxLength);
      if (section.sourceUrl && !/^https?:\/\//i.test(section.sourceUrl)) {
        blocking.push(`Section ${position} has a source URL that is not http:// or https://.`);
      }
      if (!section.title || !section.body) {
        warnings.push(
          `Section ${position} has no ${section.title ? 'body' : 'title'} and will be discarded.`
        );
      }
    });

    payload.content.faqs.forEach((faq, index) => {
      const position = index + 1;
      tooLong(`Question ${position}`, faq.question, limits.faqQuestionMaxLength);
      tooLong(`Answer ${position}`, faq.answer, limits.faqAnswerMaxLength);
      if (!faq.question || !faq.answer) {
        warnings.push(
          `Question ${position} has no ${faq.question ? 'answer' : 'question'} and will be discarded.`
        );
      }
    });

    if (payload.content.planningSections.length > limits.maxSections) {
      blocking.push(`Only ${limits.maxSections} planning sections are kept; remove some first.`);
    }
    if (payload.content.faqs.length > limits.maxFaqs) {
      blocking.push(`Only ${limits.maxFaqs} questions are kept; remove some first.`);
    }

    return { blocking, warnings };
  }

  /**
   * Open the editor for one city.
   * @param {string} slug City slug.
   * @returns {Promise<void>} Resolves when open.
   */
  async function openEditor(slug, categorySlug = null) {
    if (dialogEl.open || savingEditor) { return; }
    const request = ++editorRequest;
    const reviewedCategoryRequest = categoryRequest;
    try {
      const record = categorySlug
        ? await api(categoryEndpoint(slug, categorySlug))
        : await api(`/api/v1/admin/locations/${encodeURIComponent(slug)}`);
      if (request !== editorRequest) { return; }
      const matches = categorySlug ? record?.citySlug === slug && record?.categorySlug === categorySlug : record?.slug === slug;
      if (!matches || !Object.hasOwn(record, 'updatedAt') || (categorySlug && (categoryCity?.slug !== slug || categoryRequest !== reviewedCategoryRequest))) {
        throw new Error('The location review could not be confirmed. Try opening the editor again.');
      }
      if (record.limits) {
        limits = { ...limits, ...record.limits };
      }
      editingSlug = slug;
      editingCategorySlug = categorySlug;
      editingCity = categorySlug ? categoryDisplay(record, categoryCity) : record;
      if (categorySlug) { categoryDialog.close(); }
      populateEditor(editingCity);
      if (typeof dialogEl.showModal === 'function') {
        dialogEl.showModal();
      } else {
        dialogEl.setAttribute('open', 'open');
      }
    } catch (error) {
      if (request !== editorRequest) { return; }
      (categorySlug ? categoryStatusEl : summaryEl).textContent = `Could not open the editor: ${error.message}`;
    }
  }

  /**
   * Close the editor, asking first when there is unsaved work.
   * @returns {Promise<void>} Resolves when closed, or when the close is refused.
   */
  async function closeEditor() {
    if (savingEditor) { return; }
    if (dirty) {
      const discard = await adminConfirm(
        'Discard your unsaved changes to this page?',
        'Discard changes'
      );
      if (!discard) {
        return;
      }
    }
    const previousSlug = editingSlug;
    const previousCategory = editingCategorySlug;
    editingCategorySlug = null;
    editingSlug = null;
    editingCity = null;
    attributedHeroUrl = '';
    currentAutomaticIntro = '';
    setDirty(false);
    if (typeof dialogEl.close === 'function' && dialogEl.open) {
      dialogEl.close();
    } else {
      dialogEl.removeAttribute('open');
    }
    if (previousCategory && categoryCity) {
      categoryDialog.showModal();
      const matching = [...categoryListEl.querySelectorAll('[data-slug]')].find(card => card.dataset.slug === previousCategory);
      (matching?.querySelector('[data-action="edit"]') || document.getElementById('efl-category-close'))?.focus();
      return;
    }
    const matchingCard = [...listEl.querySelectorAll('[data-slug]')].find(card => card.dataset.slug === previousSlug);
    (matchingCard?.querySelector('[data-action="edit"]') || searchEl)?.focus();
  }

  /**
   * Save the editor's content.
   * @returns {Promise<void>} Resolves when saved.
   */
  async function save() {
    if (savingEditor || !editingCity) { return; }
    const errorsEl = document.getElementById('efl-editor-errors');
    const payload = collectPayload();
    const { blocking, warnings } = validate(payload);

    if (blocking.length) {
      errorsEl.textContent = blocking.join(' ');
      return;
    }
    const slug = editingSlug;
    const categorySlug = editingCategorySlug;
    const expectedUpdatedAt = editingCity.updatedAt;
    savingEditor = true;
    dialogEl.setAttribute('aria-busy', 'true');
    const controls = Array.from(dialogEl.querySelectorAll('input, textarea, select, button'))
      .filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });

    try {
      if (warnings.length) {
        const proceed = await adminConfirm(`${warnings.join(' ')} Save anyway?`, 'Save anyway');
        if (!proceed) { return; }
      }
      errorsEl.textContent = '';
      const endpoint = categorySlug ? categoryEndpoint(slug, categorySlug) : `/api/v1/admin/locations/${encodeURIComponent(slug)}`;
      const record = await api(endpoint, {
        method: 'PATCH',
        body: { ...payload, expectedUpdatedAt },
      });
      const matches = categorySlug ? record?.citySlug === slug && record?.categorySlug === categorySlug : record?.slug === slug;
      if (!matches || typeof record.updatedAt !== 'string' ||
          !Number.isFinite(Date.parse(record.updatedAt)) || record.updatedAt === expectedUpdatedAt) {
        throw new Error('The saved location revision could not be confirmed. Your draft is still here.');
      }
      editingCity = categorySlug ? categoryDisplay(record, categoryCity) : record;
      setDirty(false);
      populateEditor({ ...editingCity, limits });
      if (categorySlug) {
        await refreshCategoryRegistry();
      } else {
        summaryEl.textContent = `Saved ${record.name}.`;
        await load();
      }
    } catch (error) {
      errorsEl.textContent = `Save failed: ${error.message}`;
    } finally {
      savingEditor = false;
      dialogEl.setAttribute('aria-busy', 'false');
      controls.forEach(control => {
        if (control.isConnected) { control.disabled = false; }
      });
    }
  }

  const ACTIONS = {
    pilot: { status: 'pilot' },
    publish: { status: 'published' },
    unpublish: { status: 'draft' },
    retire: { status: 'retired' },
    restore: { status: 'draft' },
    review: { markReviewed: true },
  };

  /**
   * What to ask before an action that changes who can see a page.
   * @param {string} action Action name.
   * @param {string} name City name.
   * @returns {{message: string, label: string}|null} The question, or null when none is needed.
   */
  function confirmationFor(action, name) {
    const questions = {
      publish: {
        message: `Publish ${name}? It becomes public straight away for anyone with the link. Search engines only index it once the quality gate passes and indexing has been requested.`,
        label: 'Publish',
      },
      unpublish: {
        message: `Take ${name} off the public site? Visitors will no longer be able to open it, and it goes back to draft.`,
        label: 'Unpublish',
      },
      retire: {
        message: `Retire ${name}? It is removed from the public site and from search results. You can restore it as a draft later.`,
        label: 'Retire',
      },
    };
    return questions[action] || null;
  }

  if (searchEl) {
    searchEl.addEventListener('input', () => {
      currentPage = 1;
      if (!loadingList) { renderList(); }
    });
  }

  document.querySelectorAll('[data-location-page]').forEach(button => {
    button.addEventListener('click', () => {
      if (loadingList || button.disabled) { return; }
      currentPage += button.dataset.locationPage === 'next' ? 1 : -1;
      renderList();
      summaryEl.scrollIntoView?.({ block: 'start' });
      // Keep keyboard navigation on the corresponding visible pager control.
      const topPager = document.querySelector('.efl-admin-pager');
      const nextFocus = topPager.querySelector(`[data-location-page="${button.dataset.locationPage}"]`);
      if (nextFocus.disabled) {
        topPager.querySelector('[data-location-page]:not(:disabled)')?.focus();
      } else {
        nextFocus.focus();
      }
    });
  });

  listEl.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button || loadingList) {
      return;
    }
    const slug = button.closest('[data-slug]').getAttribute('data-slug');
    const action = button.getAttribute('data-action');

    if (action === 'trade-pages') {
      await openCategoryRegistry(slug);
      return;
    }
    if (action === 'edit') {
      await openEditor(slug);
      return;
    }
    if (action === 'draft-preview') {
      window.open(
        `/api/v1/admin/locations/${encodeURIComponent(slug)}/preview`,
        '_blank',
        'noopener'
      );
      return;
    }

    const body =
      action === 'index'
        ? { indexingRequested: button.textContent.indexOf('Stop') === -1 }
        : ACTIONS[action];
    if (!body) {
      return;
    }

    const question = confirmationFor(
      action,
      (allItems.find(item => item.slug === slug) || {}).name || slug
    );
    if (question && !(await adminConfirm(question.message, question.label))) {
      return;
    }

    button.disabled = true;
    try {
      await api(`/api/v1/admin/locations/${encodeURIComponent(slug)}`, { method: 'PATCH', body });
      await load();
    } catch (error) {
      summaryEl.textContent = `Update failed: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById('efl-category-close').addEventListener('click', closeCategoryRegistry);
  categoryDialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeCategoryRegistry();
  });
  categoryListEl.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled || categoryLoading || categoryActionPending || !categoryCity) { return; }
    const city = categoryCity;
    const categorySlug = button.closest('[data-slug]').dataset.slug;
    const item = categoryItems.find(candidate => candidate.categorySlug === categorySlug);
    if (!item) { return; }
    const action = button.dataset.action;
    const endpoint = categoryEndpoint(city.slug, categorySlug);
    if (action === 'edit') {
      await openEditor(city.slug, categorySlug);
      return;
    }
    if (action === 'draft-preview') {
      window.open(`${endpoint}/preview`, '_blank', 'noopener');
      return;
    }
    const body = action === 'index' ? { indexingRequested: !item.indexingRequested } : ACTIONS[action];
    if (!body) { return; }
    const name = `${item.categoryName} in ${city.name}`;
    const question = action === 'pilot'
      ? { message: `Make ${name} public with noindex?`, label: 'Pilot' }
      : confirmationFor(action, name);
    categoryActionPending = true;
    button.disabled = true;
    try {
      if (question && !(await adminConfirm(question.message, question.label))) { return; }
      const saved = await api(endpoint, { method: 'PATCH', body: { ...body, expectedUpdatedAt: item.updatedAt } });
      if (saved?.citySlug !== city.slug || saved?.categorySlug !== categorySlug ||
          typeof saved.updatedAt !== 'string' || !Number.isFinite(Date.parse(saved.updatedAt)) ||
          saved.updatedAt === item.updatedAt) {
        throw new Error('The trade page update could not be confirmed. Refresh and review it before trying again.');
      }
      await refreshCategoryRegistry();
    } catch (error) {
      categoryStatusEl.textContent = `Update failed: ${error.message}`;
    } finally {
      categoryActionPending = false;
      if (button.isConnected) {
        button.disabled = false;
        button.focus();
      } else if (categoryDialog.open) {
        const card = [...categoryListEl.querySelectorAll('[data-slug]')].find(row => row.dataset.slug === categorySlug);
        const workflow = card?.querySelector('.efl-admin-workflow');
        if (workflow) {
          workflow.open = true;
        }
        (workflow?.querySelector('summary') || document.getElementById('efl-category-close'))?.focus();
      }
    }
  });

  if (dialogEl) {
    dialogEl.addEventListener('change', event => {
      if (event.target && event.target.name === 'heroSource') {
        updateHeroSourceNote();
        setDirty(true);
      }
    });

    dialogEl.addEventListener('click', async event => {
      const moveButton = event.target.closest('button[data-move]');
      if (moveButton) {
        const item = moveButton.closest('[data-repeat]');
        const container = item.parentElement;
        const direction = moveButton.getAttribute('data-move');
        if (direction === 'up' && item.previousElementSibling) {
          container.insertBefore(item, item.previousElementSibling);
        } else if (direction === 'down' && item.nextElementSibling) {
          container.insertBefore(item.nextElementSibling, item);
        }
        renumber(
          container,
          container.id === 'efl-sections' ? 'Section' : 'Question',
          container.id === 'efl-sections' ? limits.maxSections : limits.maxFaqs
        );
        setDirty(true);
        return;
      }

      const removeButton = event.target.closest('button[data-remove]');
      if (removeButton) {
        const item = removeButton.closest('[data-repeat]');
        const container = item.parentElement;
        item.remove();
        renumber(
          container,
          container.id === 'efl-sections' ? 'Section' : 'Question',
          container.id === 'efl-sections' ? limits.maxSections : limits.maxFaqs
        );
        setDirty(true);
        return;
      }

      const actionButton = event.target.closest('button[data-editor-action]');
      if (!actionButton) {
        return;
      }
      const action = actionButton.getAttribute('data-editor-action');

      if (action === 'add-section') {
        const container = document.getElementById('efl-sections');
        if (container.children.length >= limits.maxSections) {
          document.getElementById('efl-editor-errors').textContent =
            `Only ${limits.maxSections} planning sections are kept.`;
          return;
        }
        addRow('efl-section-template', container, {}, SECTION_MAXIMA());
        renumber(container, 'Section', limits.maxSections);
        setDirty(true);
      } else if (action === 'choose-pexels') {
        choosePexelsPhoto();
      } else if (action === 'use-suggested-hero') {
        useSuggestedHero();
      } else if (action === 'add-faq') {
        const container = document.getElementById('efl-faqs');
        if (container.children.length >= limits.maxFaqs) {
          document.getElementById('efl-editor-errors').textContent =
            `Only ${limits.maxFaqs} questions are kept.`;
          return;
        }
        addRow('efl-faq-template', container, {}, FAQ_MAXIMA());
        renumber(container, 'Question', limits.maxFaqs);
        setDirty(true);
      } else if (action === 'save') {
        await save();
      } else if (action === 'preview') {
        // The preview renders what is stored, so offering it over unsaved work
        // would show the editor something other than what they are looking at.
        if (dirty) {
          document.getElementById('efl-editor-errors').textContent =
            'Save your changes first — the preview renders the saved page.';
          return;
        }
        document.getElementById('efl-editor-errors').textContent = '';
        window.open(
          editingCategorySlug
            ? `${categoryEndpoint(editingSlug, editingCategorySlug)}/preview`
            : `/api/v1/admin/locations/${encodeURIComponent(editingSlug)}/preview`,
          '_blank',
          'noopener'
        );
      } else if (action === 'close') {
        await closeEditor();
      }
    });

    // Escape closes a native dialog without going through our handler, so the
    // unsaved-changes question has to be asked here too.
    dialogEl.addEventListener('cancel', event => {
      event.preventDefault();
      closeEditor();
    });
  }

  window.addEventListener('beforeunload', event => {
    if (!dirty) {
      return undefined;
    }
    event.preventDefault();
    event.returnValue = '';
    return '';
  });

  if (filterEl) {
    filterEl.addEventListener('change', () => { currentPage = 1; load(); });
  }
  if (needsReviewEl) {
    needsReviewEl.addEventListener('change', () => { currentPage = 1; load(); });
  }

  load();
})();
