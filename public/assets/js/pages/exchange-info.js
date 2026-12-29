'use strict';

(() => {
  const status = document.getElementById('exchange-preview-status');
  const entry = document.getElementById('exchange-preview-entry');
  if (!status || !entry) {
    return;
  }

  const auth = window.__authState || window.AuthStateManager;
  const closed = 'The preview is not yet open.';
  const unavailable = 'Preview access could not be verified. Please try again later.';
  let activeRequest = null;
  let paused = document.hidden;
  let logoutObserved = false;
  let logoutPending = false;
  let sessionCheck = 0;

  function show(message, link = null) {
    const restoreFocus = !link && entry === document.activeElement;
    status.textContent = message;
    if (link) {
      entry.setAttribute('href', link.href);
      entry.textContent = link.label;
      entry.hidden = false;
    } else {
      entry.hidden = true;
      entry.removeAttribute('href');
      entry.textContent = '';
      if (restoreFocus && !document.hidden) {
        status.focus();
      }
    }
  }

  function clearPreview(message = closed) {
    const previous = activeRequest;
    activeRequest = null;
    previous?.abort();
    show(message);
  }

  function isCurrent(request) {
    return (
      activeRequest === request && !paused && !logoutObserved && !logoutPending && !document.hidden
    );
  }

  function currentActor() {
    const user = auth?.getUser?.();
    return auth?.isAuthenticated?.() && user?.id ? { id: String(user.id), role: user.role } : null;
  }

  async function readCapability(path, request) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: request.signal,
      headers: { Accept: 'application/json' },
    });
    return { status: response.status, data: response.ok ? await response.json() : null };
  }

  async function updatePreview() {
    clearPreview();
    if (paused || logoutObserved || logoutPending || document.hidden) {
      return;
    }
    const request = new AbortController();
    activeRequest = request;
    try {
      const availability = await readCapability('/api/exchange/v1/availability', request);
      if (!isCurrent(request)) {
        return;
      }
      if (availability.data?.available !== true) {
        if (availability.status >= 500) {
          show(unavailable);
        }
        return;
      }
      // This affirmative public capability reveals only that the restricted
      // synthetic preview is enabled, never an organisation or transaction.
      if (!auth?.init) {
        show(unavailable);
        return;
      }
      await auth.init();
      if (!isCurrent(request)) {
        return;
      }
      const actor = currentActor();
      if (!actor) {
        if (auth.getState?.() === 'unauthenticated') {
          show('The preview is invitation-only. Sign in with your approved NowTrades account.', {
            href: '/auth?redirect=%2Fexchange-info',
            label: 'Sign in to preview',
          });
        } else {
          show(unavailable);
        }
        return;
      }
      const navigation = await readCapability('/api/exchange/v1/navigation', request);
      const latest = currentActor();
      if (!isCurrent(request) || latest?.id !== actor.id || latest?.role !== actor.role) {
        return;
      }
      const result = navigation.data;
      if (result?.eligible === true && ['/exchange', '/exchange-admin'].includes(result.target)) {
        const label = result.requiresReauth
          ? 'Verify and open preview'
          : result.target === '/exchange-admin'
            ? 'Open reviewer preview'
            : 'Open Exchange preview';
        show('Your account has restricted preview access. No live transactions are available.', {
          href: result.target,
          label,
        });
      } else if (navigation.status === 404 || result?.eligible === false) {
        show('Your account does not have preview access.');
      } else {
        show(unavailable);
      }
    } catch {
      if (isCurrent(request)) {
        show(unavailable);
      }
    } finally {
      if (activeRequest === request) {
        activeRequest = null;
      }
    }
  }

  async function recheckSession() {
    clearPreview();
    const check = ++sessionCheck;
    if (paused || logoutPending || document.hidden || !auth?.refresh) {
      return;
    }
    try {
      const verified = await auth.refresh();
      if (check !== sessionCheck || paused || logoutPending || document.hidden) {
        return;
      }
      if (logoutObserved) {
        const actor = currentActor();
        if (
          verified?.state !== 'authenticated' ||
          !actor ||
          actor.id !== String(verified.user?.id) ||
          actor.role !== verified.user?.role
        ) {
          return;
        }
        logoutObserved = false;
      }
      updatePreview();
    } catch {
      if (check === sessionCheck && !paused && !logoutPending && !logoutObserved) {
        show(unavailable);
      }
    }
  }

  // The account manager broadcasts actual server session changes, not the
  // remembered role used only to shape the site's first-paint navbar.
  if (auth?.onchange) {
    auth.onchange(updatePreview);
  } else {
    updatePreview();
  }

  window.addEventListener('pagehide', () => {
    paused = true;
    clearPreview();
  });
  window.addEventListener('pageshow', event => {
    paused = document.hidden;
    if (event.persisted) {
      recheckSession();
    }
  });
  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
    if (paused) {
      clearPreview();
    } else {
      recheckSession();
    }
  });
  window.addEventListener('storage', event => {
    if (
      ['user', 'ef_auth_hint', 'eventflow_device_data_owner', 'eventflow_logout', null].includes(
        event.key
      )
    ) {
      if (event.key === 'eventflow_logout' && event.newValue !== null) {
        logoutObserved = true;
      }
      recheckSession();
    }
  });
  window.addEventListener('logout-requested', () => {
    clearPreview();
    // Request intent alone does not prove that the session ended. The shared
    // navbar signals an actual in-flight request and its confirmed outcome.
    queueMicrotask(() => {
      if (!logoutPending) {
        recheckSession();
      }
    });
  });
  window.addEventListener('eventflow-logout-started', () => {
    logoutPending = true;
    clearPreview();
  });
  window.addEventListener('eventflow-logout-unconfirmed', () => {
    logoutPending = false;
    recheckSession();
  });
  window.addEventListener('eventflow-logout-confirmed', () => {
    ++sessionCheck;
    logoutObserved = true;
    logoutPending = false;
    clearPreview();
  });
})();
