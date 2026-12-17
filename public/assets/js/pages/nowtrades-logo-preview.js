(() => {
  'use strict';

  // This homepage preview is opt-in; default navigation keeps the approved lockup.
  const route = window.location.pathname.replace(/\/$/, '') || '/';
  if (
    !/^\/(?:index(?:\.html)?|home-v[23](?:\.html)?)?$/.test(route) ||
    new URLSearchParams(window.location.search).get('logo') !== 'materials'
  ) {
    return;
  }
  const logo = document.querySelector('.ef-header .ef-brand img.nt-brand-image');
  if (!logo) {
    return;
  }

  const original = logo.getAttribute('src');
  const still = original;
  if (!still) {
    return;
  }
  const preferences = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  logo.addEventListener(
    'error',
    () => {
      if (original) {
        logo.setAttribute('src', original);
      }
    },
    { once: true }
  );
  logo.src =
    !preferences || preferences.matches
      ? still
      : '/assets/nowtrades/logo-navbar-materials.svg?v=af26ec3a23d6';
  preferences?.addEventListener?.('change', event => {
    if (event.matches) {
      logo.src = still;
    }
  });
})();
