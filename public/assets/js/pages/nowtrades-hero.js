'use strict';

(() => {
  // The server replaces this picture with an admin-selected photo or video when configured.
  const hero = document.querySelector('.nt-hero:not(.nt-managed-hero)');
  const art = hero?.querySelector('.nt-hero-art');
  const first = art?.querySelector('picture img');
  const controls = hero?.querySelector('.nt-hero-controls');
  if (!first || !controls) {
    return;
  }

  const scenes = [
    '01-electrician',
    '02-plumber',
    '03-carpenter',
    '04-joiner',
    '05-bricklayer',
    '06-stonemason',
    '07-decorator',
    '08-roofer',
    '09-landscaper',
    '10-plasterer',
  ];
  const [previous, toggle, next] = controls.querySelectorAll('button');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const saveData = navigator.connection?.saveData;
  let playing = !reduced.matches && !saveData;
  let visible = !('IntersectionObserver' in window);
  let current = 0;
  let timer = null;
  let generation = 0;
  let start = null;
  let warmed = null;
  let transition = null;

  function canRotate() {
    return playing && visible && !document.hidden && !hero.querySelector('form:focus-within');
  }

  function load(index) {
    const image = new Image(1536, 1024);
    const stem = `/assets/nowtrades/trades-v3/${scenes[index]}`;
    image.alt = '';
    image.decoding = 'async';
    image.fetchPriority = 'low';
    image.sizes = first.sizes;
    image.srcset = `${stem}-768.webp 768w, ${stem}.webp 1536w`;
    image.src = `${stem}.webp`;
    return { index, image };
  }

  function schedule() {
    clearTimeout(timer);
    if (canRotate()) {
      // Keep at most one upcoming panel in memory and give the LCP image priority.
      timer = setTimeout(() => {
        warmed = load((current + 1) % scenes.length);
        timer = setTimeout(() => advance(1, true), 2000);
      }, 3500);
    }
  }

  function setPlaying(value) {
    playing = value;
    toggle.setAttribute('aria-label', playing ? 'Pause slideshow' : 'Play slideshow');
    toggle.classList.toggle('is-paused', !playing);
    schedule();
  }

  function reveal(image, direction) {
    // Finish a rapid second swipe without replaying the first panel's entrance.
    transition?.finish();
    const outgoing = art.lastElementChild;
    if (art.firstElementChild !== outgoing) {
      art.firstElementChild.remove();
    }
    art.append(image);
    if (!reduced.matches && image.animate) {
      // Sweep parallel to the sloping amber edge, then settle at the exact approved crop.
      const from =
        direction > 0
          ? 'polygon(130% 0, 130% 0, 100% 100%, 100% 100%)'
          : 'polygon(0 0, 0 0, -30% 100%, -30% 100%)';
      const to = 'polygon(0 0, 130% 0, 100% 100%, -30% 100%)';
      transition = image.animate(
        [
          { clipPath: from, transform: 'scale(1.035)' },
          { clipPath: to, transform: 'scale(1.006)', offset: 0.78 },
          { clipPath: to, transform: 'scale(1)' },
        ],
        { duration: 960, easing: 'cubic-bezier(0.4, 0, 0.15, 1)' }
      );
      transition.onfinish = () => outgoing.remove();
    } else {
      outgoing.remove();
    }
  }

  async function advance(direction, automatic = false) {
    if (!automatic) {
      setPlaying(false);
    }
    const request = ++generation;
    for (let step = 1; step < scenes.length; step++) {
      const index = (current + step * direction + scenes.length) % scenes.length;
      const { image } = warmed?.index === index ? warmed : load(index);
      warmed = null;
      try {
        await image.decode();
      } catch {
        if (request !== generation || (automatic && !canRotate())) {
          return;
        }
        continue;
      }
      if (request !== generation || (automatic && !canRotate())) {
        return;
      }
      current = index;
      reveal(image, direction);
      schedule();
      return;
    }
    // Keep the last good frame if the network goes away.
    setPlaying(false);
  }

  previous.addEventListener('click', () => advance(-1));
  next.addEventListener('click', () => advance(1));
  toggle.addEventListener('click', () => setPlaying(!playing));
  controls.addEventListener('keydown', event => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      advance(event.key === 'ArrowRight' ? 1 : -1);
    }
  });
  art.addEventListener('pointerdown', event => {
    start = event.isPrimary ? event : null;
  });
  art.addEventListener('pointerup', event => {
    if (start?.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - start.clientX;
    const dy = event.clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(42, Math.abs(dy) * 1.5)) {
      advance(dx < 0 ? 1 : -1);
    }
  });
  reduced.addEventListener('change', () => {
    if (reduced.matches) {
      setPlaying(false);
      transition?.finish();
    }
  });
  document.addEventListener('visibilitychange', schedule);
  hero.addEventListener('focusin', schedule);
  hero.addEventListener('focusout', () => queueMicrotask(schedule));
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    observer.observe(art);
  }
  controls.hidden = false;
  setPlaying(playing);
  if (!first.complete) {
    first.addEventListener('error', () => advance(1), { once: true });
  } else if (!first.naturalWidth) {
    advance(1);
  }
})();
