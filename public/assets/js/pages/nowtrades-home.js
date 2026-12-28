/* NowTrades homepage: all network operations are relative to the current origin. */
'use strict';

(() => {
  const featured = document.getElementById('nt-featured');
  const known = new Set(
    (window.EventFlowCategoryLink?.CATEGORY_DEFINITIONS || []).map(c => c.name)
  );
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text) {
      node.textContent = text;
    }
    if (cls) {
      node.className = cls;
    }
    return node;
  }
  function link(text, href, cls) {
    const anchor = el('a', text, cls);
    anchor.href = href;
    return anchor;
  }
  function searchHref(category, rawLocation) {
    const params = new URLSearchParams();
    const location = String(rawLocation || '')
      .trim()
      .replace(/\s+/g, ' ');
    if (category) {
      params.set('category', category);
    }
    const compact = location.replace(/\s/g, '').toUpperCase();
    if (/^(?:GIR0AA|[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2})$/.test(compact)) {
      params.set('postcode', `${compact.slice(0, -3)} ${compact.slice(-3)}`);
      params.set('maxDistance', '25');
      params.set('sort', 'distance');
    } else if (location) {
      params.set('location', location);
    }
    return params.size ? `/suppliers?${params.toString()}` : '/suppliers';
  }
  function empty(message, retry) {
    const box = el('div', '', 'nt-empty nt-panel');
    const content = el('div', '', 'nt-empty-copy');
    content.append(
      el('h3', retry ? 'Unable to load businesses' : 'Discover your next local trade'),
      el('p', message)
    );
    box.append(content);
    if (retry) {
      const retryButton = el('button', 'Try again', 'nt-button');
      retryButton.type = 'button';
      retryButton.addEventListener('click', load);
      box.append(retryButton);
    } else {
      const actions = el('div', '', 'nt-empty-actions');
      actions.append(
        link('Browse trades', '/suppliers', 'nt-button'),
        link('Join as a Trade', '/auth?tab=create&role=supplier', 'nt-text-link')
      );
      box.append(actions);
    }
    featured.replaceChildren(box);
  }
  function card(s, promotion = null) {
    const href = window.EventFlowSupplierLink?.supplierProfileHref(s);
    if (!href || href === '/suppliers') {
      return null;
    }
    const art = el('article', '', 'nt-profile');
    if (promotion) {
      art.append(el('small', 'Sponsored service'));
    }
    const top = el('div', '', 'nt-profile-top');
    const avatar = link(
      String(s.name)
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(x => x[0])
        .join('')
        .toUpperCase(),
      href,
      'nt-avatar'
    );
    avatar.setAttribute('aria-label', `${avatar.textContent} – View ${s.name} profile`);
    const photo = window.EFSupplierAvatar?.getSupplierPhotoUrl?.(s);
    if (photo) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      const initials = el('span', avatar.textContent, 'nt-avatar-initials');
      initials.setAttribute('aria-hidden', 'true');
      avatar.replaceChildren(initials, img);
      avatar.setAttribute('aria-label', `View ${s.name} profile`);
      img.addEventListener(
        'load',
        () => {
          initials.remove();
        },
        { once: true }
      );
      img.addEventListener(
        'error',
        () => {
          img.remove();
        },
        { once: true }
      );
      if (/^\/api\/photos\/[A-Za-z0-9_-]+$/.test(photo)) {
        img.sizes = '48px';
        img.src = `${photo}?w=160`;
      } else {
        img.src = photo;
      }
    }
    const text = el('div');
    const heading = el('h3');
    heading.append(link(s.name, href));
    text.append(heading);
    const rating = Number(s.averageRating || s.rating),
      count = Number(s.reviewCount);
    if (
      Number.isFinite(rating) &&
      rating > 0 &&
      rating <= 5 &&
      Number.isInteger(count) &&
      count > 0
    ) {
      text.append(
        link(`★ ${rating.toFixed(1)} (${count} reviews)`, `${href}#sp-section-reviews`, 'nt-rating')
      );
    } else {
      text.append(el('small', 'No published reviews yet'));
    }
    if (s.location) {
      text.append(
        link(String(s.location), `/suppliers?location=${encodeURIComponent(s.location)}`)
      );
    }
    top.append(avatar, text);
    art.append(top);
    if (s.description_short) {
      const description = String(s.description_short).trim();
      art.append(
        el(
          'p',
          description.length > 180 ? `${description.slice(0, 177).trimEnd()}…` : description,
          'nt-description'
        )
      );
    }
    if (promotion) {
      art.append(
        link(promotion.title, `/package/${encodeURIComponent(promotion.id)}`, 'nt-text-link')
      );
    }
    if (s.category) {
      art.append(
        link(s.category, `/suppliers?category=${encodeURIComponent(s.category)}`, 'nt-tag')
      );
    }
    art.append(link('View profile', href, 'nt-button nt-outline'));
    if (promotion ? s.canRequestQuote !== true : !s.ownerUserId) {
      return art;
    }
    const quote = el('button', 'Request a quote', 'nt-button');
    quote.type = 'button';
    quote.addEventListener('click', () => {
      if (!document.getElementById('quote-request-modal')) {
        const message = el(
          'p',
          'The quote form is unavailable. Please try again.',
          'nt-quote-error'
        );
        message.setAttribute('role', 'alert');
        art.querySelector('.nt-quote-error')?.remove();
        art.append(message);
        return;
      }
      window.dispatchEvent(
        new CustomEvent('openQuoteRequestModal', {
          detail: { items: [{ id: s.id, name: s.name, category: s.category }] },
        })
      );
    });
    art.append(quote);
    return art;
  }
  async function fetchList(url, read, timeout) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...(typeof AbortSignal.timeout === 'function'
        ? { signal: AbortSignal.timeout(timeout) }
        : {}),
    });
    if (!res.ok) {
      throw Error('Search failed');
    }
    const result = read(await res.json());
    if (!Array.isArray(result)) {
      throw Error('Unexpected response');
    }
    return result;
  }
  function validTrade(s, seen) {
    return (
      s?.id &&
      !seen.has(s.id) &&
      typeof s.name === 'string' &&
      s.name.trim() &&
      s.approved === true &&
      !s.isTest &&
      known.has(s.category)
    );
  }
  function validPromotion(promotion) {
    return (
      typeof promotion?.id === 'string' &&
      /^[A-Za-z0-9_-]{1,100}$/.test(promotion.id) &&
      typeof promotion.title === 'string' &&
      promotion.title.trim()
    );
  }
  function appendCards(trades, cards, seen, promoted) {
    for (const supplier of trades) {
      if (cards.length === 3) {
        break;
      }
      if (!validTrade(supplier, seen)) {
        continue;
      }
      const promotion = promoted ? supplier.promotedService : null;
      if (promoted && !validPromotion(promotion)) {
        continue;
      }
      const item = card(supplier, promotion);
      if (!item) {
        continue;
      }
      seen.add(supplier.id);
      cards.push(item);
    }
  }
  async function load() {
    if (!featured) {
      return;
    }
    featured.replaceChildren(el('p', 'Loading tradespeople…'));
    const [promoted, organic] = await Promise.allSettled([
      fetchList('/api/v1/public/homepage-featured', body => body?.items, 3500),
      fetchList(
        '/api/v2/search/suppliers?limit=20&sortBy=rating',
        body => body?.data?.results,
        12000
      ),
    ]);
    const seen = new Set();
    const cards = [];
    if (promoted.status === 'fulfilled') {
      appendCards(promoted.value, cards, seen, true);
    }
    if (organic.status === 'fulfilled') {
      appendCards(organic.value, cards, seen, false);
    }
    if (cards.length) {
      featured.replaceChildren(...cards);
    } else if (organic.status === 'fulfilled') {
      empty('No trade profiles are available yet. Be one of the first businesses to join.', false);
    } else {
      empty('We couldn’t load tradespeople just now.', true);
    }
  }
  const form = document.getElementById('nt-search');
  if (form) {
    const input = form.elements.location;
    const quickLinks = document.querySelectorAll('[data-quick-trade]');
    const refreshQuickLinks = () =>
      quickLinks.forEach(a => {
        a.href = searchHref(a.dataset.quickTrade, input.value);
      });
    input.addEventListener?.('input', refreshQuickLinks);
    window.addEventListener('pageshow', refreshQuickLinks);
    refreshQuickLinks();
    form.addEventListener('submit', e => {
      e.preventDefault();
      window.location.assign(searchHref(form.elements.category.value, input.value));
    });
  }
  for (const a of document.querySelectorAll(
    'a[href="#listing-standards"],a[href="#reviews-info"]'
  )) {
    a.addEventListener('click', () => {
      const disclosure = document.querySelector(a.getAttribute('href'));
      if (disclosure) {
        disclosure.open = true;
      }
    });
  }
  function revealHash() {
    const hash = window.location.hash;
    if (hash === '#listing-standards' || hash === '#reviews-info') {
      const target = document.querySelector(hash);
      if (target) {
        target.open = true;
      }
    }
  }
  window.addEventListener('hashchange', revealHash);
  revealHash();
  function updateSignup() {
    const user = window.__authState?.getUser?.();
    document.querySelectorAll('.nt-signup').forEach(a => {
      a.hidden = Boolean(user);
    });
  }
  window.addEventListener('__auth-state-updated', updateSignup);
  window.__authState?.subscribe?.(updateSignup);
  updateSignup();
  load();
})();
