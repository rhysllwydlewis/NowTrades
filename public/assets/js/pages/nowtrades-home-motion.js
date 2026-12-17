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
  const journeyMargin = Math.round(Math.min(210, viewportHeight * 0.24));
  const pending = new Map();

  const onIntersection = entries => {
    for (const { target, isIntersecting } of entries) {
      const watcher = pending.get(target);
      if (!isIntersecting || !watcher) {
        continue;
      }

      pending.delete(target);
      watcher.unobserve(target);
      if (!reducedMotion.matches && !target.contains(document.activeElement)) {
        target.classList.add(activeClass);
        // Clear the marker after the longest descendant sequence, even if CSS is interrupted.
        window.setTimeout(
          () => target.classList.remove(activeClass),
          target.dataset.ntReveal === 'journey' ? 1150 : 850
        );
      }
    }
  };

  const observer = new IntersectionObserver(onIntersection);
  // Give the mostly offscreen services grid some breathing room before it reveals.
  // The shorter observer viewport does not change the page or how links receive focus.
  const servicesObserver = new IntersectionObserver(onIntersection, {
    rootMargin: `0px 0px -${servicesMargin}px 0px`,
  });

  // Start the walkthrough when its cards, not just its heading, are on screen.
  const journeyObserver = new IntersectionObserver(onIntersection, {
    rootMargin: `0px 0px -${journeyMargin}px 0px`,
  });

  for (const node of home.querySelectorAll(selector)) {
    const rect = node.getBoundingClientRect();
    const isServices = node.getAttribute('data-nt-reveal') === 'services';
    const isJourney = node.getAttribute('data-nt-reveal') === 'journey';
    const triggerEdge =
      viewportHeight - (isServices ? servicesMargin : isJourney ? journeyMargin : 0);
    if (
      rect.top <= triggerEdge ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      node.contains(document.activeElement)
    ) {
      continue;
    }

    const watcher = isServices ? servicesObserver : isJourney ? journeyObserver : observer;
    pending.set(node, watcher);
    watcher.observe(node);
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
      pending.set(card, observer);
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
      pending.get(target)?.unobserve(target);
      pending.delete(target);
      target.classList.remove(activeClass);
      target = target.parentElement?.closest(selector);
    }
  });

  home.addEventListener('animationend', event => {
    if (event.animationName === 'nt-reveal-enter') {
      event.target.classList.remove(activeClass);
    }
  });

  const stopOnReducedMotion = event => {
    if (!event.matches) {
      return;
    }

    featuredMountObserver?.disconnect();
    observer.disconnect();
    servicesObserver.disconnect();
    journeyObserver.disconnect();
    pending.clear();
    for (const element of home.querySelectorAll(`${selector}.${activeClass}`)) {
      element.classList.remove(activeClass);
    }
  };

  if (typeof reducedMotion.addEventListener === 'function') {
    reducedMotion.addEventListener('change', stopOnReducedMotion);
  } else if (typeof reducedMotion.addListener === 'function') {
    reducedMotion.addListener(stopOnReducedMotion);
  }
})();
