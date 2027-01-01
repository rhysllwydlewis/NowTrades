'use strict';
(function () {
  const categories = ['users', 'suppliers', 'packages', 'tickets', 'reports'];
  const activeFilters = new Set(categories);
  let searchToken = 0;
  // What is on screen now, so "Show more" can add the next 10 of one category
  let currentResults = {};
  let currentTotals = {};
  let currentQuery = '';
  // Categories whose "Show more" is still loading; their buttons stay disabled across re-draws
  const loadingMore = new Set();
  const PAGE = 10;
  const status = document.getElementById('adminSearchStatus');
  const searchButton = document.getElementById('globalSearchBtn');
  const badgeClass = value => String(value || '').replace(/[^a-z0-9_-]/gi, '');
  function destination(path, id, label) {
    return typeof id === 'string' && id.trim()
      ? `<a href="${path}${encodeURIComponent(id)}" data-search-destination class="btn-sm btn-secondary">${label}</a>`
      : '<span class="small">Record link unavailable</span>';
  }

  function serviceState(service) {
    const approval =
      service.approved === true
        ? 'Approved'
        : service.approved === false
          ? 'Not approved'
          : 'Approval unknown';
    return service.status ? `${approval} · Status: ${service.status}` : approval;
  }

  // Retain only search controls and the number of loaded results in this history entry.
  // Returning to the page re-reads current records; no account/case content is cached.
  function rememberSearch() {
    const shown = Object.fromEntries(
      categories.map(type => [type, currentResults[type]?.length || 0])
    );
    try {
      history.replaceState(
        {
          ...history.state,
          adminSearch: {
            query: currentQuery,
            types: [...activeFilters],
            shown,
            scroll: window.scrollY,
          },
        },
        ''
      );
    } catch {
      // Browser history can be unavailable. The destination link still works.
    }
  }

  function clearRememberedSearch() {
    if (history.state?.adminSearch) {
      try {
        const state = { ...history.state };
        delete state.adminSearch;
        history.replaceState(state, '');
      } catch {
        // A restricted history does not prevent performing a search.
      }
    }
  }

  async function restorePages(data, restoration, token, term) {
    for (const type of activeFilters) {
      let shown = data.results[type]?.length || 0;
      const requested = restoration.shown?.[type];
      if (!Number.isSafeInteger(requested) || requested <= shown) {
        continue;
      }
      const target = Math.min(requested, data.totals[type] || 0);
      while (shown < target) {
        if (token !== searchToken) {
          return;
        }
        const limit = Math.min(100, target - shown);
        const more = await AdminShared.api(
          `/api/admin/search?q=${encodeURIComponent(term)}&types=${type}&limit=${limit}&offset=${shown}`
        );
        if (token !== searchToken) {
          return;
        }
        const rows = more.results[type] || [];
        data.results[type] = [...(data.results[type] || []), ...rows];
        data.totals[type] = more.totals[type];
        if (!rows.length) {
          break;
        }
        shown += rows.length;
      }
    }
  }

  function restoreSearch() {
    const restoration = history.state?.adminSearch;
    if (
      !restoration ||
      typeof restoration.query !== 'string' ||
      restoration.query.trim().length < 2 ||
      !Array.isArray(restoration.types)
    ) {
      return;
    }
    const types = categories.filter(type => restoration.types.includes(type));
    if (!types.length) {
      return;
    }
    activeFilters.clear();
    types.forEach(type => activeFilters.add(type));
    document.querySelectorAll('.search-filter-chip').forEach(chip => {
      const active = activeFilters.has(chip.dataset.type);
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    document.getElementById('globalSearchInput').value = restoration.query;
    performSearch(restoration);
  }

  // Toggle filter chips
  document.querySelectorAll('.search-filter-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const type = chip.dataset.type;
      if (activeFilters.has(type)) {
        activeFilters.delete(type);
        chip.classList.remove('active');
      } else {
        activeFilters.add(type);
        chip.classList.add('active');
      }
      chip.setAttribute('aria-pressed', String(activeFilters.has(type)));
      if (!activeFilters.size) {
        searchToken++;
        clearRememberedSearch();
        loadingMore.clear();
        searchButton.disabled = false;
        status.textContent = 'Select at least one category to search.';
        document.getElementById('searchResultsContainer').innerHTML = '';
      }
      if (
        document.getElementById('globalSearchInput').value.trim().length >= 2 &&
        activeFilters.size
      ) {
        performSearch();
      }
    });
  });

  async function performSearch(restoration = null) {
    const term = document.getElementById('globalSearchInput').value.trim();
    if (term.length < 2) {
      status.textContent = 'Enter at least two characters to search.';
      return;
    }
    if (activeFilters.size === 0) {
      status.textContent = 'Select at least one category to search.';
      return;
    }

    if (!restoration) {
      clearRememberedSearch();
    }
    const container = document.getElementById('searchResultsContainer');
    const token = ++searchToken;
    loadingMore.clear();
    searchButton.disabled = true;
    status.textContent = 'Searching…';
    container.replaceChildren();

    try {
      const types = Array.from(activeFilters).join(',');
      const data = await AdminShared.api(
        `/api/admin/search?q=${encodeURIComponent(term)}&types=${encodeURIComponent(types)}`
      );
      if (token !== searchToken) {
        return;
      }
      if (restoration) {
        await restorePages(data, restoration, token, term);
        if (token !== searchToken) {
          return;
        }
      }
      renderResults(data.results, term, data.totals);
      if (restoration && Number.isFinite(restoration.scroll)) {
        window.requestAnimationFrame(() => {
          if (token === searchToken) {
            window.scrollTo(0, restoration.scroll);
          }
        });
      }
    } catch {
      if (token !== searchToken) {
        return;
      }
      status.textContent = 'Search unavailable. Select Search to try again.';
      container.replaceChildren();
    } finally {
      if (token === searchToken) {
        searchButton.disabled = false;
      }
    }
  }

  function countLabel(type) {
    const shown = (currentResults[type] || []).length;
    const total = currentTotals[type];
    return total > shown ? `${shown} of ${total}` : String(shown);
  }

  function moreButton(type) {
    const shown = (currentResults[type] || []).length;
    const total = currentTotals[type] || 0;
    if (total <= shown) {
      return '';
    }
    const busy = loadingMore.has(type) ? ' disabled' : '';
    const next = Math.min(PAGE, total - shown);
    return `<button type="button" class="btn btn-secondary btn-sm search-show-more" data-more="${type}"${busy}>Show ${next} more (${total - shown} not shown)</button>`;
  }

  function renderResults(results, query, totals) {
    currentResults = results || {};
    currentTotals = totals || {};
    currentQuery = query;
    const container = document.getElementById('searchResultsContainer');
    const sections = [];
    const count = Object.values(results || {}).reduce(
      (sum, items) => sum + (Array.isArray(items) ? items.length : 0),
      0
    );
    const matches = Object.keys(currentResults).reduce(
      (sum, type) => sum + (currentTotals[type] ?? (currentResults[type] || []).length),
      0
    );
    status.textContent =
      matches > count
        ? `Showing ${count} of ${matches} matches for “${query}”`
        : `${count} result${count === 1 ? '' : 's'} for “${query}”`;

    if (results.users && results.users.length > 0) {
      sections.push(`
        <div class="card search-results-section">
          <h3>Users (${countLabel('users')})</h3>
          ${results.users
            .map(
              u => `
            <div class="search-result-item">
              <div>
                <div class="search-result-primary">${AdminShared.escapeHtml(u.name || 'Unknown')}</div>
                <div class="search-result-secondary" style="display:flex;align-items:center;gap:0.4rem;">${AdminShared.escapeHtml(u.email)} ${AdminShared.getRoleBadge(u.role)}</div>
              </div>
              <div class="search-result-meta">
                ${destination('/admin-user-detail?id=', u.id, 'View user')}
              </div>
            </div>`
            )
            .join('')}
          ${moreButton('users')}
        </div>`);
    }

    if (results.suppliers && results.suppliers.length > 0) {
      sections.push(`
        <div class="card search-results-section">
          <h3>Trade businesses (${countLabel('suppliers')})</h3>
          ${results.suppliers
            .map(
              s => `
            <div class="search-result-item">
              <div>
                <div class="search-result-primary">${AdminShared.escapeHtml(s.businessName || 'Unknown')}</div>
                <div class="search-result-secondary">${AdminShared.escapeHtml(s.email || '')} · ${AdminShared.escapeHtml(s.category || '')} · ${AdminShared.escapeHtml(s.verificationStatus || 'Unknown')}</div>
              </div>
              <div class="search-result-meta">
                ${destination('/admin-supplier-detail?id=', s.id, 'View trade')}
              </div>
            </div>`
            )
            .join('')}
          ${moreButton('suppliers')}
        </div>`);
    }

    if (results.packages && results.packages.length > 0) {
      sections.push(`
        <div class="card search-results-section">
          <h3>Services (${countLabel('packages')})</h3>
          ${results.packages
            .map(
              p => `
            <div class="search-result-item">
              <div>
                <div class="search-result-primary">${AdminShared.escapeHtml(p.title || 'Unknown')}</div>
                <div class="search-result-secondary">${AdminShared.escapeHtml(p.supplierName || '')} ${window.EFPackagePrice && EFPackagePrice.label(p) ? `· ${AdminShared.escapeHtml(EFPackagePrice.label(p))}` : ''}</div>
              </div>
              <div class="search-result-meta">
                <span class="badge">${AdminShared.escapeHtml(serviceState(p))}</span>
                ${destination('/admin-packages?id=', p.id, 'Open service')}
              </div>
            </div>`
            )
            .join('')}
          ${moreButton('packages')}
        </div>`);
    }

    if (results.tickets && results.tickets.length > 0) {
      sections.push(`
        <div class="card search-results-section">
          <h3>Tickets (${countLabel('tickets')})</h3>
          ${results.tickets
            .map(
              t => `
            <div class="search-result-item">
              <div>
                <div class="search-result-primary">${AdminShared.escapeHtml(t.subject || 'No subject')}</div>
                <div class="search-result-secondary">${AdminShared.escapeHtml(t.senderEmail || '')} · ${AdminShared.formatDate ? AdminShared.formatDate(t.createdAt) : t.createdAt || ''}</div>
              </div>
              <div class="search-result-meta">
                <span class="badge badge-${badgeClass(t.status || 'unknown')}">${AdminShared.escapeHtml(t.status || 'unknown')}</span>
                <span class="badge badge-${badgeClass(t.priority || 'unknown')}">${AdminShared.escapeHtml(t.priority || 'unknown')}</span>
                ${destination('/admin-tickets?ticket=', t.id, 'View ticket')}
              </div>
            </div>`
            )
            .join('')}
          ${moreButton('tickets')}
        </div>`);
    }

    if (results.reports && results.reports.length > 0) {
      sections.push(`
        <div class="card search-results-section">
          <h3>Reports (${countLabel('reports')})</h3>
          ${results.reports
            .map(
              r => `
            <div class="search-result-item">
              <div>
                <div class="search-result-primary">${AdminShared.escapeHtml(r.type || 'unknown')} — ${AdminShared.escapeHtml(r.reason || '')}</div>
                <div class="search-result-secondary">Case: ${AdminShared.escapeHtml(r.id || 'unknown')}</div>
              </div>
              <div class="search-result-meta">
                <span class="badge badge-${badgeClass(r.status || 'unknown')}">${AdminShared.escapeHtml(r.status || 'unknown')}</span>
                ${destination('/admin-moderation?tab=reports&report=', r.id, 'View case')}
              </div>
            </div>`
            )
            .join('')}
          ${moreButton('reports')}
        </div>`);
    }

    if (sections.length === 0) {
      container.innerHTML = `
        <div class="search-empty-state">
          <p>No results found for <strong>"${AdminShared.escapeHtml(query)}"</strong>. Try a different search term.</p>
        </div>`;
    } else {
      container.innerHTML = sections.join('');
    }
  }

  // "Show more": ask for the next 10 of one category and add them to what is on screen
  document.getElementById('searchResultsContainer').addEventListener('click', async event => {
    if (event.target.closest('[data-search-destination]')) {
      rememberSearch();
      return;
    }
    const button = event.target.closest('[data-more]');
    if (!button) {
      return;
    }
    const type = button.getAttribute('data-more');
    if (loadingMore.has(type)) {
      return;
    }
    // A new search, or a change to the chosen categories, makes this answer out of date
    const token = searchToken;
    const query = currentQuery;
    const offset = (currentResults[type] || []).length;
    loadingMore.add(type);
    button.disabled = true;
    try {
      const data = await AdminShared.api(
        `/api/admin/search?q=${encodeURIComponent(query)}&types=${type}&limit=${PAGE}&offset=${offset}`
      );
      if (token !== searchToken) {
        return;
      }
      const results = {
        ...currentResults,
        [type]: [...currentResults[type], ...(data.results[type] || [])],
      };
      loadingMore.delete(type);
      renderResults(results, query, { ...currentTotals, ...data.totals });
    } catch {
      if (token === searchToken) {
        status.textContent = 'More results unavailable. Select Show more to try again.';
      }
    } finally {
      loadingMore.delete(type);
      if (token === searchToken) {
        const again = document.querySelector(`[data-more="${type}"]`);
        if (again) {
          again.disabled = false;
        }
      }
    }
  });

  document.getElementById('globalSearchForm').addEventListener('submit', e => {
    e.preventDefault();
    performSearch();
  });
  document.getElementById('backToDashboard')?.addEventListener('click', () => {
    window.location.href = '/admin';
  });
  restoreSearch();
})();
