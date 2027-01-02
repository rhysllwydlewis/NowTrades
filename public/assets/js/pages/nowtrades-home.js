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
  function unavailable() {
    const retry = el('button', 'Try again', 'nt-button');
    retry.type = 'button';
    retry.addEventListener('click', load);
    featured.replaceChildren(el('p', 'Businesses could not load.'), retry);
    featured.closest('section').hidden = false;
  }

  async function showReviews(trades) {
    const section = document.getElementById('nt-reviews');
    const grid = section.querySelector('.nt-feedback');
    for (const trade of trades) {
      try {
        const reviews = await fetchList(
          `/api/v1/suppliers/${encodeURIComponent(trade.id)}/reviews?perPage=1`,
          body => body.reviews, 5000
        );
        const review = reviews[0];
        const comment = review?.comment?.trim();
        if (!comment || review.approved === false || review.isTest) {
          continue;
        }
        const href = window.EventFlowSupplierLink.supplierProfileHref(trade);
        const quote = el('blockquote');
        const excerpt = comment.length > 240 ? `${comment.slice(0, 237).trimEnd()}…` : comment;
        quote.append(el('p', `“${excerpt}”`), link(trade.name, `${href}#sp-section-reviews`));
        grid.append(quote);
        section.hidden = false;
      } catch {
        // Do not substitute example comments or fail the business cards.
      }
    }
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
        link(`★ ${rating.toFixed(1)} (${count} ${count === 1 ? 'review' : 'reviews'})`, `${href}#sp-section-reviews`, 'nt-rating')
      );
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
      // The ranked directory strips the approval flag from eligible public records.
      (s.approved === true || (s.approved === undefined && s.publicProfilePath)) &&
      !s.isTest &&
      s.ownershipStatus !== 'unclaimed' &&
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
  function appendCards(trades, cards, seen, promoted, rated) {
    for (const supplier of trades) {
      if (cards.length === 3) {
        break;
      }
      if (!validTrade(supplier, seen)) {
        continue;
      }
      const promotion = promoted ? supplier.promotedService : null;
      if (promoted && (supplier.approved !== true || !validPromotion(promotion))) {
        continue;
      }
      const item = card(supplier, promotion);
      if (!item) {
        continue;
      }
      if (supplier.reviewCount > 0) {
        rated.push(supplier);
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
    const rated = [];
    if (promoted.status === 'fulfilled') {
      appendCards(promoted.value, cards, seen, true, rated);
    }
    if (organic.status === 'fulfilled') {
      appendCards(organic.value, cards, seen, false, rated);
    }
    if (cards.length) {
      featured.replaceChildren(...cards);
      featured.closest('section').hidden = false;
      if (rated.length) {
        showReviews(rated);
      }
    } else if (organic.status === 'fulfilled') {
      featured.closest('section').hidden = true;
    } else {
      unavailable();
    }
  }
  const form = document.getElementById('nt-search');
  if (form) {
    const input = form.elements.location;
    const quickLinks = document.querySelectorAll('[data-quick-trade], [data-trade-category]');
    const refreshQuickLinks = () =>
      quickLinks.forEach(a => {
        a.href = searchHref(a.dataset.quickTrade || a.dataset.tradeCategory, input.value);
      });
    let locationVersion = 0;
    input.addEventListener('input', () => {
      locationVersion++;
      refreshQuickLinks();
    });
    window.addEventListener('pageshow', refreshQuickLinks);
    refreshQuickLinks();
    const recentKey = 'nt-recent-towns';
    const areaLinks = document.querySelector('.nt-location-links');
    const feedback = document.getElementById('nt-place-feedback');
    const nearby = document.getElementById('nt-nearby');
    const allowed = () => window.CookieConsent?.getConsent()?.functional;
    const defaults = Array.from(areaLinks.children, a => a.textContent);
    function recent() {
      try {
        const towns = allowed() && JSON.parse(sessionStorage.getItem(recentKey));
        return Array.isArray(towns) ? towns.filter(t => typeof t === 'string').slice(0,3) : [];
      } catch {
        return [];
      }
    }
    let nearbyTowns = [];
    function suggestions() {
      const places = nearbyTowns.length
        ? nearbyTowns.slice(0, 5)
        : Array.from(new Set([...recent(), ...defaults])).slice(0, 5);
      areaLinks.replaceChildren(...places.map(town => link(town, searchHref(form.elements.category.value,town))));
    }
    function remember(town) {
      if (!allowed() || !/^[\p{L} .’'-]{2,50}$/u.test(town)) {
        return;
      }
      try {
        sessionStorage.setItem(recentKey,JSON.stringify([...new Set([town,...recent()])].slice(0,3)));
      } catch {
        // Optional storage must never block a search.
      }
    }
    window.addEventListener('cookieConsentChanged',event => {
      if (!event.detail.functional) {
        try {
          sessionStorage.removeItem(recentKey);
        } catch {
          // Storage is disabled.
        }
        suggestions();
      }
    });
    window.addEventListener('pageshow', () => suggestions());
    form.elements.category.addEventListener('change', () => suggestions());
    areaLinks.addEventListener('click', event => {
      const town = event.target.closest('a')?.textContent;
      if (town) {
        remember(town);
      }
    });
    nearby.hidden = false;
    nearby.addEventListener('click', async () => {
      const startedAt = locationVersion;
      nearby.disabled = true;
      feedback.textContent = 'Looking for nearby towns…';
      try {
        const {coords} = await new Promise((resolve,reject) => {
          navigator.geolocation.getCurrentPosition(resolve,reject,{timeout:10000,maximumAge:300000});
        });
        const places = await fetchList('/api/v2/search/places',body => body.places,8000);
        const scale = Math.cos(coords.latitude * Math.PI / 180);
        const distance = place => Math.hypot(place.latitude - coords.latitude,
          (place.longitude - coords.longitude) * scale) * 69;
        const local = places.filter(place => distance(place) <= 35).sort((a,b)=>distance(a)-distance(b));
        const covered = local.filter(place => place.listed);
        if (!local.length) {
          nearbyTowns = [];
          suggestions();
          feedback.textContent = 'Enter a town or postcode above to search your area.';
          return;
        }
        const matches = [...covered, ...local.filter(place => !place.listed)];
        nearbyTowns = matches.map(place => place.name);
        suggestions();
        // A typed search takes priority over a slow permission prompt or network response.
        if (startedAt === locationVersion) {
          input.value = matches[0].name;
          refreshQuickLinks();
        }
        feedback.textContent = covered.length
          ? 'Nearby towns with listings shown first. Select a town to search.'
          : 'No nearby towns with listings found. You can still search by postcode.';
      } catch {
        nearbyTowns = [];
        suggestions();
        feedback.textContent = 'Location unavailable. Enter your town or postcode in the search above.';
      } finally {
        nearby.disabled = false;
      }
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      remember(input.value.trim());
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
