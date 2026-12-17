(() => {
  'use strict';

  const home = document.body;
  if (!home?.classList.contains('nt-home') || typeof window.matchMedia !== 'function') {
    return;
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const selector = '[data-nt-reveal]';
  const activeClass = 'nt-motion-in';
  const linkedClass = 'nt-scroll-linked';
  const durations = { services: 760, postcode: 1100, journey: 3000 };
  const phases = new Map();
  const replays = new Map();
  const pending = new Set();
  const oneShotTimers = new Map();
  const replayButtons = [];
  const bottomNav = home.querySelector('.ef-bottom-nav');
  let frame = 0;
  let focusFrame = 0;
  let observer;
  let featuredObserver;
  let layoutObserver;
  let consentObserver;
  let enabled = false;

  const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

  for (const node of home.querySelectorAll(selector)) {
    const kind = node.getAttribute('data-nt-reveal');
    if (Object.prototype.hasOwnProperty.call(durations, kind)) {
      phases.set(node, { kind, duration: durations[kind], sample: null, heldScroll: null });
    }
  }

  function resetSample(node, phase) {
    node.classList.remove(linkedClass);
    node.style.removeProperty('--nt-scroll-time');
    node.removeAttribute('data-nt-scroll-progress');
    phase.sample = null;
  }

  function writeSample(node, phase, progress) {
    const sample = progress.toFixed(3);
    if (phase.sample !== sample) {
      node.style.setProperty('--nt-scroll-time', `-${Math.round(progress * phase.duration)}ms`);
      node.setAttribute('data-nt-scroll-progress', sample);
      phase.sample = sample;
    }
    if (!node.classList.contains(linkedClass)) {
      node.classList.add(linkedClass);
    }
  }

  function measureProgress(rect, kind, height, bottomInset, scrollTop) {
    const safeBottom = height - bottomInset;
    const safeTop = clamp(height * 0.12, 65, 112);
    const available = safeBottom - safeTop;
    const travel =
      kind === 'services'
        ? clamp(available * 0.42, 180, 292)
        : kind === 'postcode'
          ? clamp(available * 0.36, 165, 265)
          : clamp(available * 0.55, 190, 350);
    // Short frames start mostly in view. Tall grids start with their first rows,
    // not when the entire section fits (which never happens on some phones).
    const entry =
      kind === 'services'
        ? Math.min(rect.height * 0.34, 112)
        : kind === 'postcode'
          ? Math.min(rect.height * 0.62, available * 0.28)
          : clamp(rect.height - 60, rect.height * 0.37, available * 0.63);
    const naturalStart = safeBottom - entry;
    // Even if Services is already visible in a tall window, start after some actual scrolling.
    const start =
      kind === 'services' ? Math.min(naturalStart, rect.top + scrollTop - 16) : naturalStart;
    const end = Math.max(safeTop + 10, start - travel);
    return clamp((start - rect.top) / Math.max(1, start - end), 0, 1);
  }

  function paint() {
    frame = 0;
    if (!enabled) {
      return;
    }
    const height = Math.min(
      window.innerHeight || document.documentElement.clientHeight,
      window.visualViewport?.height || Infinity
    );
    const nav = bottomNav?.getBoundingClientRect();
    const bottomInset =
      (nav && nav.height > 0 && nav.top < height ? Math.max(0, height - nav.top) : 0) + 22;
    const consentOpen =
      home.classList.contains('ef-cookie-banner-open') ||
      home.classList.contains('cookie-prefs-open');
    const currentScroll = window.scrollY;
    const focused = document.activeElement;
    // Read geometry once per region, all before the per-region writes.
    const measurements = [...phases].map(([node, phase]) => ({
      node,
      phase,
      rect: node.getBoundingClientRect(),
    }));
    for (const { node, phase, rect } of measurements) {
      if (consentOpen || node.contains(focused) || !rect.height || replays.has(node)) {
        if (phase.sample !== null) {
          resetSample(node, phase);
        }
        continue;
      }
      if (phase.heldScroll !== null && Math.abs(currentScroll - phase.heldScroll) > 1) {
        phase.heldScroll = null;
      }
      const progress =
        phase.heldScroll !== null || height < 240
          ? 1
          : measureProgress(rect, phase.kind, height, bottomInset, currentScroll);
      writeSample(node, phase, progress);
    }
  }

  function schedule() {
    if (enabled && !frame) {
      frame = window.requestAnimationFrame(paint);
    }
  }

  function cancelReplay(node, holdFinal) {
    const replay = replays.get(node);
    if (!replay) {
      return;
    }
    window.cancelAnimationFrame(replay.raf);
    window.clearTimeout(replay.timer);
    replays.delete(node);
    node.classList.remove(activeClass);
    phases.get(node).heldScroll = holdFinal ? window.scrollY : null;
    schedule();
  }

  for (const button of home.querySelectorAll('[data-nt-journey-replay]')) {
    const demo = button.closest('.nt-journey')?.querySelector('[data-nt-journey-demo]');
    if (!phases.has(demo) || demo.contains(button)) {
      continue;
    }
    replayButtons.push(button);
    button.addEventListener('click', () => {
      if (!enabled) {
        return;
      }
      cancelReplay(demo, false);
      resetSample(demo, phases.get(demo));
      const replay = { raf: 0, timer: 0 };
      replays.set(demo, replay);
      replay.raf = window.requestAnimationFrame(() => {
        replay.raf = window.requestAnimationFrame(() => {
          demo.classList.add(activeClass);
          replay.timer = window.setTimeout(() => cancelReplay(demo, true), durations.journey);
        });
      });
    });
  }

  function clearOneShot(node) {
    window.clearTimeout(oneShotTimers.get(node));
    oneShotTimers.delete(node);
    node.classList.remove(activeClass);
  }

  function unwatch(node) {
    if (pending.delete(node)) {
      observer?.unobserve(node);
    }
  }

  function observeOneShot(node, includeVisible = false) {
    const rect = node.getBoundingClientRect();
    if (
      observer &&
      !node.contains(document.activeElement) &&
      rect.width > 0 &&
      rect.height > 0 &&
      (includeVisible ? rect.bottom > 0 : rect.top >= window.innerHeight)
    ) {
      pending.add(node);
      observer.observe(node);
    }
  }

  function observeFeatured() {
    const cards = document.querySelectorAll('#nt-featured > .nt-profile');
    if (!cards.length) {
      return false;
    }
    featuredObserver?.disconnect();
    for (const card of cards) {
      card.setAttribute('data-nt-reveal', 'featured');
      observeOneShot(card, true);
    }
    return true;
  }

  function start() {
    if (enabled || reducedMotion.matches) {
      return;
    }
    enabled = true;
    for (const button of replayButtons) {
      button.hidden = false;
    }
    if (typeof window.IntersectionObserver === 'function') {
      observer = new window.IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (!enabled || !isIntersecting || !pending.has(target)) {
            continue;
          }
          unwatch(target);
          if (!target.contains(document.activeElement)) {
            target.classList.add(activeClass);
            oneShotTimers.set(
              target,
              window.setTimeout(() => clearOneShot(target), 850)
            );
          }
        }
      });
      for (const node of home.querySelectorAll(selector)) {
        if (!phases.has(node) && node.getAttribute('data-nt-reveal') !== 'featured') {
          observeOneShot(node);
        }
      }
      const featured = document.getElementById('nt-featured');
      if (featured && !observeFeatured() && typeof window.MutationObserver === 'function') {
        featuredObserver = new window.MutationObserver(observeFeatured);
        featuredObserver.observe(featured, { childList: true });
      }
    }
    if (typeof window.ResizeObserver === 'function') {
      layoutObserver = new window.ResizeObserver(schedule);
      layoutObserver.observe(home);
    }
    if (typeof window.MutationObserver === 'function') {
      consentObserver = new window.MutationObserver(schedule);
      consentObserver.observe(home, { attributes: true, attributeFilter: ['class'] });
    }
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('pageshow', schedule);
    window.visualViewport?.addEventListener('resize', schedule, { passive: true });
    schedule();
  }

  function stop() {
    if (!enabled) {
      return;
    }
    enabled = false;
    window.cancelAnimationFrame(frame);
    frame = 0;
    window.cancelAnimationFrame(focusFrame);
    focusFrame = 0;
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('pageshow', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
    observer?.disconnect();
    featuredObserver?.disconnect();
    layoutObserver?.disconnect();
    consentObserver?.disconnect();
    pending.clear();
    for (const node of oneShotTimers.keys()) {
      clearOneShot(node);
    }
    for (const [node, phase] of phases) {
      cancelReplay(node, false);
      phase.heldScroll = null;
      resetSample(node, phase);
    }
    for (const button of replayButtons) {
      button.hidden = true;
    }
  }

  home.addEventListener('focusin', event => {
    let node = event.target.closest?.(selector);
    while (enabled && node && home.contains(node)) {
      if (phases.has(node)) {
        cancelReplay(node, false);
        resetSample(node, phases.get(node));
      } else {
        unwatch(node);
        clearOneShot(node);
      }
      node = node.parentElement?.closest(selector);
    }
  });
  home.addEventListener('focusout', () => {
    window.cancelAnimationFrame(focusFrame);
    if (enabled) {
      focusFrame = window.requestAnimationFrame(schedule);
    }
  });
  home.addEventListener('animationend', event => {
    if (event.animationName === 'nt-reveal-enter' && oneShotTimers.has(event.target)) {
      clearOneShot(event.target);
    }
  });

  const updateMotionPreference = event => {
    if (event.matches) {
      stop();
    } else {
      start();
    }
  };
  if (typeof reducedMotion.addEventListener === 'function') {
    reducedMotion.addEventListener('change', updateMotionPreference);
  } else if (typeof reducedMotion.addListener === 'function') {
    reducedMotion.addListener(updateMotionPreference);
  }
  start();
})();
