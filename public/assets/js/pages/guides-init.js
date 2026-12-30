window.__EF_PAGE__ = 'guides';

document.addEventListener('DOMContentLoaded', () => {
  let articles = [];
  let catalogueReady = false;

  const categoryEmoji = {
    Hiring: '🛠️',
    Renovation: '🏠',
    Planning: '📋',
    Budget: '💷',
    Marketplace: '🛠️',
  };

  function escHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let activeFilter = '';
  let searchQuery = '';
  let sortOrder = 'newest';
  let showAllGuides = false;
  const INITIAL_GUIDE_LIMIT = 23;

  const searchInput = document.getElementById('guides-search-input');
  const searchClear = document.getElementById('guides-search-clear');
  const guidesGrid = document.getElementById('guides-grid');
  const guidesLoading = document.getElementById('guides-loading');
  const guidesEmpty = document.getElementById('guides-empty');
  const chipsWrap = document.getElementById('guides-chips');
  const sortSelect = document.getElementById('guides-sort');
  const guidesNoJsList = document.getElementById('guides-nojs-list');
  const clearAllBtn = document.getElementById('guides-clear-all');
  const resultsCount = document.getElementById('guides-results-count');

  function formatGuideDate(value) {
    if (!value) {
      return 'Updated recently';
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return 'Updated recently';
    }
    return `Updated ${date.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}`;
  }

  function trackGuideEvent(eventName, params) {
    if (window.EFAnalytics && typeof window.EFAnalytics.track === 'function') {
      window.EFAnalytics.track(eventName, params);
    }
  }

  function buildSideCardHTML(article, eager) {
    return `
      <a href="${escHtml(article.link)}" class="hero-side-card" data-analytics-event="guide_card_click" data-guide-slug="${escHtml(article.slug)}" data-guide-title="${escHtml(article.title)}">
        <div class="hero-side-card__image-wrap">
          <img src="${escHtml(article.image)}" alt="" class="hero-side-card__image" loading="${eager ? 'eager' : 'lazy'}" width="400" height="260">
          <div class="hero-side-card__overlay" aria-hidden="true"></div>
        </div>
        <div class="hero-side-card__body">
          <span class="hero-side-card__category">${categoryEmoji[article.category] || ''} ${escHtml(article.category)}</span>
          <p class="hero-side-card__title">${escHtml(article.title)}</p>
          <span class="hero-side-card__footer">
            <span class="hero-side-card__meta">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              ${article.readTime} min read
            </span>
            <span class="hero-side-card__cta">Read guide <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg></span>
          </span>
        </div>
      </a>`;
  }

  function buildDots(count, activeIdx, dotsEl) {
    if (!dotsEl) {
      return;
    }
    dotsEl.innerHTML = '';
    for (let i = 0; i < count; i += 1) {
      const dot = document.createElement('span');
      dot.className = `hero-carousel-dot${i === activeIdx ? ' active' : ''}`;
      dotsEl.appendChild(dot);
    }
  }

  function initHeroCarousel() {
    const leftWrap = document.getElementById('hero-card-left');
    const rightWrap = document.getElementById('hero-card-right');
    const dotsLeft = document.getElementById('hero-dots-left');
    const dotsRight = document.getElementById('hero-dots-right');
    const nextButton = document.getElementById('hero-guides-next');
    const pairStatus = document.getElementById('hero-guides-status');
    if (!leftWrap || !rightWrap) {
      return;
    }

    const featured = articles
      .filter(a => a.featured)
      .sort((a, b) => a.featuredOrder - b.featuredOrder);
    if (featured.length < 2) {
      return;
    }

    let idx = 0;
    function showPair(isFirst) {
      const leftIdx = idx % featured.length;
      const rightIdx = (idx + 1) % featured.length;
      const left = featured[leftIdx];
      const right = featured[rightIdx];

      leftWrap.innerHTML = buildSideCardHTML(left, isFirst);
      rightWrap.innerHTML = buildSideCardHTML(right, isFirst);
      buildDots(featured.length, leftIdx, dotsLeft);
      buildDots(featured.length, rightIdx, dotsRight);
      if (!isFirst && pairStatus) {
        pairStatus.textContent = `Featured guides: ${left.title} and ${right.title}.`;
      }
      idx = (idx + 2) % featured.length;
    }

    // Only change articles in response to an explicit visitor action. Replacing
    // a focused link on a timer loses keyboard focus and makes the destination
    // unpredictable. The complete guide list remains available below.
    showPair(true);
    if (nextButton && featured.length > 2) {
      nextButton.hidden = false;
      nextButton.addEventListener('click', () => showPair(false));
    }
  }

  function buildChips() {
    if (!chipsWrap) {
      return;
    }
    const categories = [...new Set(articles.map(a => a.category).filter(Boolean))].sort();
    let html =
      '<button class="guides-chip active" data-filter="" role="radio" aria-checked="true">All guides</button>';
    categories.forEach(cat => {
      const em = categoryEmoji[cat] || '';
      html += `<button class="guides-chip" data-filter="${escHtml(cat)}" role="radio" aria-checked="false"><span class="guides-chip__icon" aria-hidden="true">${escHtml(em)}</span> ${escHtml(cat)}</button>`;
    });
    chipsWrap.innerHTML = html;
    chipsWrap.querySelectorAll('.guides-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        activeFilter = btn.dataset.filter || '';
        chipsWrap.querySelectorAll('.guides-chip').forEach(b => {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-checked', isActive ? 'true' : 'false');
        });
        showAllGuides = false;
        updateClearBtn();
        renderGrid();
      });
    });
  }

  function handleSearch() {
    searchQuery = searchInput ? searchInput.value.trim().toLowerCase() : '';
    if (searchClear) {
      searchClear.classList.toggle('visible', searchQuery.length > 0);
    }
    updateClearBtn();
    showAllGuides = false;
    renderGrid();
  }

  function scrollToGuides() {
    const section = document.getElementById('all-guides');
    if (section) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function clearSearch() {
    if (searchInput) {
      searchInput.value = '';
    }
    searchQuery = '';
    if (searchClear) {
      searchClear.classList.remove('visible');
    }
    updateClearBtn();
    showAllGuides = false;
    renderGrid();
  }

  function resetAll() {
    activeFilter = '';
    searchQuery = '';
    sortOrder = 'newest';
    showAllGuides = false;
    if (searchInput) {
      searchInput.value = '';
    }
    if (sortSelect) {
      sortSelect.value = 'newest';
    }
    if (searchClear) {
      searchClear.classList.remove('visible');
    }
    if (chipsWrap) {
      chipsWrap.querySelectorAll('.guides-chip').forEach(b => {
        const isAll = b.dataset.filter === '';
        b.classList.toggle('active', isAll);
        b.setAttribute('aria-checked', isAll ? 'true' : 'false');
      });
    }
    updateClearBtn();
    renderGrid();
  }

  function updateClearBtn() {
    if (!clearAllBtn) {
      return;
    }
    clearAllBtn.classList.toggle('visible', activeFilter !== '' || searchQuery !== '');
  }

  function getFiltered() {
    let list = articles.filter(a => {
      const matchCat = !activeFilter || a.category === activeFilter;
      const matchSearch =
        !searchQuery ||
        a.title.toLowerCase().includes(searchQuery) ||
        a.summary.toLowerCase().includes(searchQuery) ||
        a.primaryTag.toLowerCase().includes(searchQuery) ||
        a.excerpt.toLowerCase().includes(searchQuery) ||
        a.category.toLowerCase().includes(searchQuery) ||
        a.tags.some(t => t.toLowerCase().includes(searchQuery));
      return matchCat && matchSearch;
    });

    if (sortOrder === 'az') {
      list = list.slice().sort((a, b) => a.title.localeCompare(b.title));
    } else if (sortOrder === 'za') {
      list = list.slice().sort((a, b) => b.title.localeCompare(a.title));
    } else if (sortOrder === 'category') {
      list = list.slice().sort((a, b) => a.category.localeCompare(b.category));
    } else {
      list = list
        .slice()
        .sort((a, b) => new Date(b.publishedDate || 0) - new Date(a.publishedDate || 0));
    }
    return list;
  }

  function showNotice(title, allowReset = false) {
    if (!guidesEmpty) {
      return;
    }
    const heading = document.createElement('h3');
    heading.className = 'guides-empty__title';
    heading.textContent = title;
    guidesEmpty.replaceChildren(heading);
    if (allowReset) {
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.id = 'guides-reset-btn';
      reset.className = 'ef-cta guides-empty__reset';
      reset.textContent = 'Reset filters';
      reset.addEventListener('click', () => {
        resetAll();
        searchInput?.focus();
      });
      guidesEmpty.appendChild(reset);
    }
    guidesEmpty.hidden = false;
    guidesEmpty.classList.add('visible');
  }

  function renderGrid() {
    if (!guidesGrid || !catalogueReady) {
      return;
    }
    const list = getFiltered();
    guidesGrid.querySelectorAll('.guide-card').forEach(c => c.remove());
    if (guidesLoading) {
      guidesLoading.style.display = 'none';
    }

    if (!list.length) {
      showNotice(
        articles.length ? 'No matching guides' : 'No guides available',
        articles.length > 0
      );
      if (resultsCount) {
        resultsCount.innerHTML = '';
      }
      return;
    }

    if (guidesEmpty) {
      guidesEmpty.classList.remove('visible');
      guidesEmpty.hidden = true;
    }
    const totalLabel = list.length === 1 ? '1 guide' : `${list.length} guides`;
    const filterLabel = activeFilter ? ` in <strong>${escHtml(activeFilter)}</strong>` : '';
    const searchLabel =
      searchQuery && searchInput
        ? ` matching "<strong>${escHtml(searchInput.value)}</strong>"`
        : '';
    if (resultsCount) {
      resultsCount.innerHTML = `Showing <strong>${escHtml(totalLabel)}</strong>${filterLabel}${searchLabel}`;
    }

    const shouldCollapse = list.length > INITIAL_GUIDE_LIMIT && !showAllGuides;
    const visibleList = shouldCollapse ? list.slice(0, INITIAL_GUIDE_LIMIT) : list;

    visibleList.forEach((article, i) => {
      const card = document.createElement('article');
      card.className = 'guide-card animate-in';
      card.style.animationDelay = `${Math.min(i * 0.05, 0.3)}s`;
      card.innerHTML = `
        <div class="guide-card__image-wrap">
          <img src="${escHtml(article.image)}" alt="" class="guide-card__image" loading="${i < 4 ? 'eager' : 'lazy'}" width="640" height="360">
        </div>
        <div class="guide-card__body">
          <span class="guide-card__category">${escHtml(article.category)}</span>
          <h3 class="guide-card__title">${escHtml(article.title)}</h3>
          <p class="guide-card__excerpt">${escHtml(article.summary)}</p>
          <div class="guide-card__meta" aria-label="Guide details">
            <span class="guide-card__meta-item"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>${article.readTime} min read</span>
            ${article.difficulty && article.difficulty !== 'Beginner' ? `<span class="guide-card__meta-item">${escHtml(article.difficulty)}</span>` : ''}
            <span class="guide-card__meta-item">${escHtml(formatGuideDate(article.lastUpdated))}</span>
            ${article.affiliate ? '<span class="guide-card__partner-badge">Partner</span>' : ''}
          </div>
          <div class="guide-card__cta-row">
            <a href="${escHtml(article.link)}" class="guide-card__cta" data-analytics-event="guide_card_click" data-guide-slug="${escHtml(article.slug)}" data-guide-title="${escHtml(article.title)}" aria-label="Read guide: ${escHtml(article.title)}">Read guide <span class="guide-card__cta-arrow" aria-hidden="true">→</span></a>
            ${article.tool ? `<a href="${escHtml(article.tool.href)}" class="guide-card__tool-link" aria-label="${escHtml(article.tool.label)}">${escHtml(article.tool.label)}</a>` : ''}
          </div>
        </div>`;
      // Whole-card click-through: the image, title, description and meta row
      // have no link of their own. The "Read guide"/tool links
      // keep their own click behavior (excluded below) — including their
      // own guide_card_click tracking via the delegated listener below, so
      // fire the same event here too or a whole-card click would go
      // silently untracked.
      card.addEventListener('click', e => {
        if (e.target.closest('a')) {
          return;
        }
        trackGuideEvent('guide_card_click', {
          guide_slug: article.slug || '',
          guide_title: article.title,
          location: 'guides_grid',
        });
        window.location.href = article.link;
      });
      guidesGrid.appendChild(card);
    });

    if (shouldCollapse) {
      const remainingCount = list.length - INITIAL_GUIDE_LIMIT;
      const moreCard = document.createElement('article');
      moreCard.className = 'guide-card guide-card--more animate-in';
      moreCard.style.animationDelay = '0.3s';
      moreCard.innerHTML = `
        <div class="guide-card--more__inner">
          <span class="guide-card--more__eyebrow">More guides</span>
          <h3 class="guide-card--more__title">${remainingCount} more ${remainingCount === 1 ? 'guide' : 'guides'} ready for you</h3>
          <p class="guide-card--more__text">Explore more NowTrades guides to hiring tradespeople, planning work and comparing quotes.</p>
          <button class="guide-card--more__button" type="button">View all ${list.length} guides</button>
        </div>`;
      const moreButton = moreCard.querySelector('button');
      moreButton.addEventListener('click', () => {
        showAllGuides = true;
        renderGrid();
        requestAnimationFrame(() => {
          const firstRevealedCard = guidesGrid.children[INITIAL_GUIDE_LIMIT];
          if (firstRevealedCard) {
            firstRevealedCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
      });
      guidesGrid.appendChild(moreCard);
    }
  }

  async function fetchJson(url, required) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to load ${url}`);
      }
      const data = await response.json();
      return Array.isArray(data) ? data : [];
    } catch (error) {
      if (required) {
        throw error;
      }
      return [];
    }
  }

  function guideDiscoveryFields(guide) {
    const tags = Array.isArray(guide.tags) ? guide.tags : [];
    const link = guide.href || guide.link || '';
    const category = guide.category || '';
    return {
      category,
      tags,
      link,
      slug: link.replace('/articles/', ''),
      primaryTag: guide.primaryTag || tags[0] || category,
    };
  }

  function guidePublicationFields(guide) {
    const publishedDate = guide.publishedDate || '';
    return {
      readTime: guide.readingMins || guide.readTime || 0,
      publishedDate,
      lastUpdated: guide.lastUpdated || publishedDate,
      featured: guide.featured || false,
      featuredOrder: guide.featuredOrder || 999,
    };
  }

  function normaliseGuide(guide) {
    const excerpt = guide.excerpt || guide.description || '';
    return {
      id: guide.id,
      title: guide.title || '',
      excerpt,
      image: guide.image || '',
      summary: guide.summary || excerpt,
      difficulty: guide.difficulty || 'Beginner',
      affiliate: guide.affiliate || false,
      tool: guide.tool || null,
      ...guideDiscoveryFields(guide),
      ...guidePublicationFields(guide),
    };
  }

  async function loadGuides() {
    try {
      const baseGuides = await fetchJson('/assets/data/guides.json', true);
      const byHref = new Map();
      baseGuides.forEach(guide => {
        if (guide && (guide.href || guide.link)) {
          byHref.set(guide.href || guide.link, guide);
        }
      });
      articles = Array.from(byHref.values()).map(normaliseGuide);
      if (!articles.length && guidesNoJsList?.querySelector('a')) {
        throw new Error('Guide index is empty');
      }
      initHeroCarousel();
      buildChips();
      catalogueReady = true;
      renderGrid();
      if (guidesNoJsList) {
        guidesNoJsList.hidden = articles.length > 0;
      }
    } catch {
      if (guidesLoading) {
        guidesLoading.style.display = 'none';
      }
      catalogueReady = false;
      showNotice('Guide search is unavailable');
    }
  }

  if (searchInput) {
    searchInput.addEventListener('input', handleSearch);
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        clearSearch();
      }
      if (e.key === 'Enter') {
        handleSearch();
        scrollToGuides();
      }
    });
  }

  if (searchClear) {
    searchClear.addEventListener('click', clearSearch);
  }
  const searchBtn = document.getElementById('guides-search-btn');
  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      handleSearch();
      scrollToGuides();
    });
  }
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      sortOrder = sortSelect.value;
      showAllGuides = false;
      renderGrid();
    });
  }
  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', resetAll);
  }

  document.addEventListener('click', event => {
    const target = event.target.closest('[data-analytics-event="guide_card_click"]');
    if (!target) {
      return;
    }
    trackGuideEvent('guide_card_click', {
      guide_slug: target.dataset.guideSlug || '',
      guide_title: target.dataset.guideTitle || target.textContent.trim(),
      location: target.classList.contains('hero-side-card') ? 'guides_hero' : 'guides_grid',
    });
  });

  (function bindAuthGate() {
    const authModal = document.getElementById('guides-auth-modal');
    const authModalClose = document.getElementById('guides-auth-modal-close');
    const authModalBg = document.getElementById('guides-auth-modal-backdrop');
    const authModalSkip = document.getElementById('guides-auth-modal-skip');
    const authModalLogin = document.getElementById('guides-auth-modal-login');
    const authModalReg = document.getElementById('guides-auth-modal-register');
    if (!authModal) {
      return;
    }
    let opener = null;
    let priorOverflow = '';

    function openAuthModal(targetHref, trigger) {
      const redirect = encodeURIComponent(targetHref);
      if (authModalLogin) {
        authModalLogin.href = `/auth?redirect=${redirect}`;
      }
      if (authModalReg) {
        authModalReg.href = `/auth?action=register&redirect=${redirect}`;
      }
      if (authModal.hidden) {
        opener = trigger;
        priorOverflow = document.body.style.overflow;
        authModal.hidden = false;
      }
      document.body.style.overflow = 'hidden';
      if (authModalClose) {
        authModalClose.focus();
      }
    }

    function closeAuthModal() {
      if (authModal.hidden) {
        return;
      }
      authModal.hidden = true;
      document.body.style.overflow = priorOverflow;
      if (opener?.isConnected) {
        opener.focus();
      }
      opener = null;
    }

    if (authModalClose) {
      authModalClose.addEventListener('click', closeAuthModal);
    }
    if (authModalBg) {
      authModalBg.addEventListener('click', closeAuthModal);
    }
    if (authModalSkip) {
      authModalSkip.addEventListener('click', closeAuthModal);
    }
    document.addEventListener('keydown', e => {
      if (authModal.hidden) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAuthModal();
      } else if (e.key === 'Tab') {
        const focusable = [...authModal.querySelectorAll('a[href], button:not([disabled])')];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (
          (!authModal.contains(document.activeElement) || document.activeElement === first) &&
          e.shiftKey
        ) {
          e.preventDefault();
          last?.focus();
        } else if (
          !e.shiftKey &&
          (!authModal.contains(document.activeElement) || document.activeElement === last)
        ) {
          e.preventDefault();
          first?.focus();
        }
      }
    });

    document.querySelectorAll('.guides-tool-card, .guides-tools__cta-btn').forEach(el => {
      el.addEventListener('click', async e => {
        const href = el.getAttribute('href') || '/';
        // Search, marketplace and the project brief are public; only saved-account tools need sign-in.
        if (!['/budget', '/timeline'].includes(href)) {
          return;
        }
        e.preventDefault();
        if (window.AuthStateManager) {
          try {
            await window.AuthStateManager.init();
          } catch {
            /* ignore */
          }
          if (window.AuthStateManager.user) {
            window.location.href = href;
            return;
          }
        }
        openAuthModal(href, el);
      });
    });
  })();

  // Guide card images use local trade artwork; if one fails (network,
  // missing image) swap to a local placeholder instead of showing
  // a broken-image glyph. Two layers: a capture-phase error listener for
  // late failures, plus periodic sweeps that catch images which rendered
  // (or re-rendered) into a broken state regardless of event ordering.
  const GUIDE_IMG_SELECTOR = '.guide-card__image, .hero-side-card__image';
  const GUIDE_IMG_FALLBACK = '/assets/nowtrades/fallback.svg';

  function applyGuideImageFallback(img) {
    if (!img || img.dataset.fallbackApplied === 'done') {
      return;
    }
    img.dataset.fallbackApplied = 'done';
    img.setAttribute('src', GUIDE_IMG_FALLBACK);
  }

  document.addEventListener(
    'error',
    e => {
      const img = e.target;
      if (img?.tagName === 'IMG' && img.matches?.(GUIDE_IMG_SELECTOR)) {
        applyGuideImageFallback(img);
      }
    },
    true
  );

  function sweepBrokenGuideImages() {
    document.querySelectorAll(GUIDE_IMG_SELECTOR).forEach(img => {
      if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
        applyGuideImageFallback(img);
      }
    });
  }

  window.addEventListener('load', sweepBrokenGuideImages);
  [1500, 4000].forEach(ms => setTimeout(sweepBrokenGuideImages, ms));

  loadGuides();
});
