'use strict';

(() => {
  const link = document.getElementById('adhExchangeLink');
  if (!link) {
    return;
  }
  let pending = null;
  let signedOut = false;

  function hide() {
    const focused = document.activeElement === link;
    pending?.abort();
    pending = null;
    link.hidden = true;
    link.removeAttribute('href');
    if (focused && !document.hidden) {
      document.getElementById('refreshBtn')?.focus();
    }
  }

  async function read(path, signal) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal,
    });
    return response.ok ? response.json() : null;
  }

  function staffUser(response) {
    const user = response?.user || response;
    return user?.role === 'admin' && typeof user.id === 'string' && user.id ? user.id : null;
  }

  // Navigation discoverability only: every Exchange page and API continues
  // applying its own existing eligibility and current OTP gate.
  async function refresh() {
    hide();
    if (document.hidden || signedOut) {
      return;
    }
    const controller = new AbortController();
    pending = controller;
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const actor = staffUser(await read('/api/v1/auth/me', controller.signal));
      if (!actor || pending !== controller) {
        return;
      }
      const available = await read('/api/exchange/v1/availability', controller.signal);
      if (available?.available !== true || pending !== controller) {
        return;
      }
      const nav = await read('/api/exchange/v1/navigation', controller.signal);
      if (nav?.eligible !== true || nav.target !== '/exchange-admin' || pending !== controller) {
        return;
      }
      const current = staffUser(await read('/api/v1/auth/me', controller.signal));
      if (
        current === actor &&
        pending === controller &&
        !controller.signal.aborted &&
        !document.hidden &&
        !signedOut
      ) {
        link.href = '/exchange-admin';
        link.textContent =
          nav.requiresReauth === true ? 'Verify and open Exchange' : 'Exchange workspace';
        link.hidden = false;
      }
    } catch {
      // No verified positive navigation hint, no link.
    } finally {
      clearTimeout(timer);
      if (pending === controller) {
        pending = null;
      }
    }
  }

  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      refresh();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hide();
    } else {
      refresh();
    }
  });
  window.addEventListener('storage', event => {
    if (event.key === 'eventflow_logout' && event.newValue !== null) {
      signedOut = true;
      hide();
    } else if (['user', 'ef_auth_hint', 'eventflow_device_data_owner', null].includes(event.key)) {
      refresh();
    }
  });
  window.addEventListener('eventflow-logout-confirmed', () => {
    signedOut = true;
    hide();
  });
  document.getElementById('refreshBtn')?.addEventListener('click', refresh);
  refresh();
})();
