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
  const counter = controls.querySelector('.home-count');
  function updateCounter(index) {
    if (counter) {
      counter.firstElementChild.textContent = String(index + 1).padStart(2, '0');
      counter.lastElementChild.textContent = String(scenes.length).padStart(2, '0');
      counter.style.setProperty('--position', `${((index + 1) / scenes.length) * 100}%`);
    }
  }
  updateCounter(0);
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  controls.append(status);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const saveData = navigator.connection?.saveData;
  let playing = !reduced.matches && !saveData;
  let visible = !('IntersectionObserver' in window);
  let current = 0;
  let manualTarget = null;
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
    const revision = scenes[index] === '03-carpenter' ? '?v=ccd56f7c56ad' : '';
    image.alt = '';
    image.decoding = 'async';
    image.fetchPriority = 'low';
    image.sizes = first.sizes;
    image.srcset = `${stem}-768.webp${revision} 768w, ${stem}.webp${revision} 1536w`;
    image.src = `${stem}.webp${revision}`;
    return { index, image };
  }

  function stepFrom(index, direction) {
    return (index + direction + scenes.length) % scenes.length;
  }

  function schedule() {
    clearTimeout(timer);
    if (canRotate() && manualTarget === null) {
      // Keep at most one upcoming panel in memory and give the LCP image priority.
      timer = setTimeout(() => {
        const index = stepFrom(current, 1);
        if (warmed?.index !== index) {
          warmed = load(index);
        }
        timer = setTimeout(() => advance(1, 'autoplay'), 2000);
      }, 3500);
    }
  }

  function setPlaying(value) {
    if (playing && !value && manualTarget === null) {
      generation++;
      transition?.finish();
    }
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

  async function decodePanel(image) {
    // A stalled request must not leave the slideshow waiting indefinitely.
    let deadline = null;
    const timeout = new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Trade image timed out')), 10000);
    });
    try {
      await Promise.race([image.decode(), timeout]);
    } finally {
      clearTimeout(deadline);
    }
  }

  async function advance(direction, reason = 'manual') {
    // Count every press, including taps received while an earlier panel is decoding.
    let index = stepFrom(manualTarget ?? current, direction);
    if (reason === 'manual') {
      setPlaying(false);
      manualTarget = index;
    }
    const request = ++generation;
    const stale = () => request !== generation || (reason === 'autoplay' && !canRotate());
    if (index === current) {
      manualTarget = null;
      return;
    }
    while (index !== current) {
      const { image } = warmed?.index === index ? warmed : load(index);
      warmed = null;
      try {
        await decodePanel(image);
      } catch {
        if (stale()) {
          return;
        }
        index = stepFrom(index, direction);
        continue;
      }
      if (stale()) {
        return;
      }
      current = index;
      updateCounter(current);
      manualTarget = null;
      reveal(image, direction);
      // The artwork is decorative. Announce button and swipe results, never autoplay.
      if (reason === 'manual') {
        const trade = scenes[current].split('-')[1];
        status.textContent = `Image ${current + 1} of ${scenes.length}, ${trade}`;
      }
      schedule();
      return;
    }
    // Keep the last good frame if the network goes away.
    manualTarget = null;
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
  art.addEventListener('pointercancel', () => {
    start = null;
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

  function recoverFirst() {
    if (current === 0 && manualTarget === null && first.isConnected) {
      advance(1, 'recovery');
    }
  }
  if (!first.complete) {
    first.addEventListener('error', recoverFirst, { once: true });
  } else if (!first.naturalWidth) {
    recoverFirst();
  }
})();
