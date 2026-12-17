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
  const servicesMargin = Math.round(Math.min(165, Math.max(70, viewportHeight * 0.18)));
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
        window.setTimeout(() => target.classList.remove(activeClass), 850);
      }
    }
  };

  const observer = new IntersectionObserver(onIntersection);
  // Give the mostly offscreen services grid some breathing room before it reveals.
  // The shorter observer viewport does not change the page or how links receive focus.
  const servicesObserver = new IntersectionObserver(onIntersection, {
    rootMargin: `0px 0px -${servicesMargin}px 0px`,
  });

  for (const node of home.querySelectorAll(selector)) {
    const rect = node.getBoundingClientRect();
    const isServices = node.getAttribute('data-nt-reveal') === 'services';
    const triggerEdge = viewportHeight - (isServices ? servicesMargin : 0);
    if (
      rect.top <= triggerEdge ||
      rect.width <= 0 ||
      rect.height <= 0 ||
      node.contains(document.activeElement)
    ) {
      continue;
    }

    const watcher = isServices ? servicesObserver : observer;
    pending.set(node, watcher);
    watcher.observe(node);
  }

  if (!pending.size) {
    return;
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

    observer.disconnect();
    servicesObserver.disconnect();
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
