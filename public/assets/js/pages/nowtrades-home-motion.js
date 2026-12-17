(() => {
  'use strict';

  const home = document.body;
  if (
    !home?.classList.contains('nt-home') ||
    typeof window.IntersectionObserver !== 'function' ||
    typeof window.matchMedia !== 'function'
  ) {
    return;
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reducedMotion.matches) {
    return;
  }

  const selector = '[data-nt-reveal]';
  const activeClass = 'nt-motion-in';
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const services = home.querySelector('[data-nt-reveal="services"]');
  const servicesMargin = Math.round(
    Math.min(
      viewportHeight * 0.8,
      Math.max(
        70,
        viewportHeight * 0.18,
        window.scrollY < 2 && services
          ? viewportHeight - services.getBoundingClientRect().top + 90
          : 0
      )
    )
  );
  const mapMargin = Math.round(Math.min(170, Math.max(105, viewportHeight * 0.17)));
  const journeyTopInset = Math.min(70, Math.round(viewportHeight * 0.14));
  const bottomNavHeight = home.querySelector('.ef-bottom-nav')?.getBoundingClientRect().height || 0;
  const journeyMargin = Math.min(
    Math.round(viewportHeight * 0.28),
    Math.max(78, Math.ceil(bottomNavHeight) + 32)
  );
  const journeyAvailableHeight = viewportHeight - journeyMargin - journeyTopInset;
  const journeyDuration = 2800;
  const pending = new Map();
  const replayFrames = new Map();
  const cleanupTimers = new Map();
  const replayButtons = home.querySelectorAll('[data-nt-journey-replay]');
  let lastServicesStart = -Infinity;
  const deferredDemos = new Set();
  let consentWatcher;
  let consentTimer;

  const cookieLayerOpen = () =>
    home.classList.contains('ef-cookie-banner-open') ||
    home.classList.contains('cookie-prefs-open');

  function deferBehindConsent(target) {
    deferredDemos.add(target);
    if (consentWatcher || typeof window.MutationObserver !== 'function') {
      return;
    }

    consentWatcher = new window.MutationObserver(() => {
      window.clearTimeout(consentTimer);
      if (cookieLayerOpen()) {
        return;
      }

      // Let the existing consent dialog finish its close transition first.
      consentTimer = window.setTimeout(() => {
        if (cookieLayerOpen() || reducedMotion.matches) {
          return;
        }
        for (const demo of deferredDemos) {
          const state = pending.get(demo);
          if (state) {
            state.watcher.unobserve(demo);
            state.watcher.observe(demo);
          }
        }
        deferredDemos.clear();
        consentWatcher.disconnect();
        consentWatcher = undefined;
      }, 330);
    });
    consentWatcher.observe(home, { attributes: true, attributeFilter: ['class'] });
  }

  function clearMotion(target) {
    window.cancelAnimationFrame(replayFrames.get(target));
    window.clearTimeout(cleanupTimers.get(target));
    replayFrames.delete(target);
    cleanupTimers.delete(target);
    if (target.classList.contains(activeClass)) {
      target.classList.remove(activeClass);
    }
  }

  function playMotion(target) {
    if (reducedMotion.matches || target.contains(document.activeElement)) {
      return;
    }

    clearMotion(target);
    const kind = target.getAttribute('data-nt-reveal');
    if (kind === 'services') {
      lastServicesStart = window.performance.now();
    }
    target.classList.add(activeClass);
    const duration = target.hasAttribute('data-nt-journey-demo')
      ? journeyDuration
      : kind === 'journey'
        ? 1150
        : 850;
    cleanupTimers.set(
      target,
      window.setTimeout(() => clearMotion(target), duration)
    );
  }

  function unwatch(target) {
    const state = pending.get(target);
    if (state) {
      window.clearTimeout(state.wait);
      state.watcher.unobserve(target);
      pending.delete(target);
    }
  }

  const onIntersection = entries => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      const state = pending.get(target);
      if (!isIntersecting || !state || intersectionRatio < state.ratio) {
        continue;
      }

      if (target.hasAttribute('data-nt-journey-demo') && cookieLayerOpen()) {
        deferBehindConsent(target);
        continue;
      }

      unwatch(target);
      playMotion(target);
    }
  };

  const observer = new IntersectionObserver(onIntersection);
  const servicesObserver = new IntersectionObserver(onIntersection, {
    rootMargin: `0px 0px -${servicesMargin}px 0px`,
  });
  // Wait until the map is properly on screen rather than starting at its first edge.
  const mapObserver = new IntersectionObserver(
    entries => {
      for (const { target, isIntersecting } of entries) {
        const state = pending.get(target);
        if (!isIntersecting || !state || state.wait) {
          continue;
        }

        const wait = Math.max(0, 220 - (window.performance.now() - lastServicesStart));
        if (!wait) {
          unwatch(target);
          playMotion(target);
          continue;
        }

        state.wait = window.setTimeout(() => {
          state.wait = 0;
          if (pending.get(target) !== state) {
            return;
          }

          const rect = target.getBoundingClientRect();
          if (rect.bottom > 0 && rect.top < viewportHeight - mapMargin) {
            unwatch(target);
            playMotion(target);
          }
        }, wait);
      }
    },
    { rootMargin: `0px 0px -${mapMargin}px 0px` }
  );
  // The demo frame needs room to play inside the viewport, not behind its lower edge.
  const journeyObserver = new IntersectionObserver(onIntersection, {
    rootMargin: `-${journeyTopInset}px 0px -${journeyMargin}px 0px`,
    threshold: [0.25, 0.4, 0.56, 0.94],
  });

  for (const node of home.querySelectorAll(selector)) {
    const rect = node.getBoundingClientRect();
    const kind = node.getAttribute('data-nt-reveal');
    const margin =
      kind === 'services'
        ? servicesMargin
        : kind === 'postcode'
          ? mapMargin
          : kind === 'journey'
            ? journeyMargin
            : 0;
    const triggerEdge = viewportHeight - margin;
    const usableRatio = journeyAvailableHeight / Math.max(1, rect.height);
    const ratio =
      kind !== 'journey'
        ? 0
        : usableRatio >= 0.98
          ? 0.94
          : usableRatio >= 0.6
            ? 0.56
            : usableRatio >= 0.44
              ? 0.4
              : 0.25;
    const initiallyVisible = Math.max(
      0,
      Math.min(rect.bottom, triggerEdge) -
        Math.max(kind === 'journey' ? journeyTopInset : 0, rect.top)
    );
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.bottom <= 0 ||
      (ratio ? initiallyVisible / rect.height >= ratio : rect.top <= triggerEdge) ||
      node.contains(document.activeElement)
    ) {
      continue;
    }

    const watcher =
      kind === 'services'
        ? servicesObserver
        : kind === 'postcode'
          ? mapObserver
          : kind === 'journey'
            ? journeyObserver
            : observer;
    pending.set(node, { watcher, ratio });
    watcher.observe(node);
  }

  for (const button of replayButtons) {
    const demo = button.closest('.nt-journey')?.querySelector('[data-nt-journey-demo]');
    if (!demo || demo.contains(button)) {
      continue;
    }

    button.hidden = false;
    button.addEventListener('click', () => {
      if (reducedMotion.matches) {
        return;
      }

      unwatch(demo);
      clearMotion(demo);
      // Let the browser paint the class removal so the CSS sequence can start again.
      replayFrames.set(
        demo,
        window.requestAnimationFrame(() => {
          replayFrames.set(
            demo,
            window.requestAnimationFrame(() => playMotion(demo))
          );
        })
      );
    });
  }

  // The grid is populated asynchronously: loading, empty and retry content
  // must stay static. Watch only until the renderer publishes approved cards.
  const featured = document.getElementById('nt-featured');
  let featuredMountObserver;
  const observeFeatured = () => {
    const cards = featured?.querySelectorAll(':scope > .nt-profile');
    if (!cards?.length || reducedMotion.matches) {
      return false;
    }

    featuredMountObserver?.disconnect();
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.bottom <= 0 ||
        card.contains(document.activeElement)
      ) {
        continue;
      }
      card.dataset.ntReveal = 'featured';
      pending.set(card, { watcher: observer, ratio: 0 });
      observer.observe(card);
    }
    return true;
  };

  if (featured && !observeFeatured() && typeof window.MutationObserver === 'function') {
    featuredMountObserver = new window.MutationObserver(observeFeatured);
    featuredMountObserver.observe(featured, { childList: true });
  }

  // Cancel pending or active motion as soon as someone enters a reveal region with focus.
  home.addEventListener('focusin', event => {
    let target = event.target.closest(selector);
    while (target && home.contains(target)) {
      unwatch(target);
      clearMotion(target);
      target = target.parentElement?.closest(selector);
    }
  });

  home.addEventListener('animationend', event => {
    if (event.animationName === 'nt-reveal-enter') {
      clearMotion(event.target);
    }
  });

  const stopOnReducedMotion = event => {
    if (!event.matches) {
      return;
    }

    featuredMountObserver?.disconnect();
    consentWatcher?.disconnect();
    window.clearTimeout(consentTimer);
    deferredDemos.clear();
    observer.disconnect();
    servicesObserver.disconnect();
    mapObserver.disconnect();
    journeyObserver.disconnect();
    for (const state of pending.values()) {
      window.clearTimeout(state.wait);
    }
    pending.clear();
    for (const target of replayFrames.keys()) {
      clearMotion(target);
    }
    for (const button of replayButtons) {
      button.hidden = true;
    }
    for (const element of home.querySelectorAll(`${selector}.${activeClass}`)) {
      clearMotion(element);
    }
  };

  if (typeof reducedMotion.addEventListener === 'function') {
    reducedMotion.addEventListener('change', stopOnReducedMotion);
  } else if (typeof reducedMotion.addListener === 'function') {
    reducedMotion.addListener(stopOnReducedMotion);
  }
})();
