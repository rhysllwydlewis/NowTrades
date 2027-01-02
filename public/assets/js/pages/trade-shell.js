'use strict';

(() => {
  const footer = document.querySelector('[data-nowtrades-footer]');
  const year = footer?.querySelector('.nt-site-footer-meta > span:first-child');
  if (year) {
    year.textContent = `© ${new Date().getFullYear()} NowTrades`;
  }
  // All links are expanded without JS and when the viewport grows.
  const compact = window.matchMedia('(max-width: 720px)');
  for (const group of footer?.querySelectorAll('nav') || []) {
    const title = group.querySelector('h2');
    const list = group.querySelector('ul');
    if (!title || !list) {
      continue;
    }
    const name = title.textContent;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    function expand(open) {
      list.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    }
    function layout() {
      title.replaceChildren(compact.matches ? button : name);
      expand(!compact.matches || list.contains(document.activeElement));
    }
    button.addEventListener('click', () => expand(list.hidden));
    compact.addEventListener('change', layout);
    layout();
  }

  function compactCookies() {
    const text = document.getElementById('cookie-consent-description');
    if (text && text.querySelector('strong')) {
      text.textContent = 'We use essential cookies. Optional cookies remember preferences and measure site use and advertising.';
    }
    const preferences = document.getElementById('cookie-consent-manage');
    if (preferences && preferences.textContent !== 'Manage') {
      preferences.textContent = 'Manage';
    }
  }
  const observer = new MutationObserver(compactCookies);
  observer.observe(document.body, { childList: true });
  compactCookies();
})();
