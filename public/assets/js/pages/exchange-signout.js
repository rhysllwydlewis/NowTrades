/* Shared private Exchange account exit; uses the site's real CSRF-protected logout. */
'use strict';
(() => {
  const signInTarget = '/auth?redirect=%2Fexchange-info';
  async function currentToken() {
    const response = await fetch('/api/v1/csrf-token', {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'application/json' },
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !/^[a-f0-9]{64}$/u.test(data?.csrfToken || '')) {
      throw Error('Could not prepare a secure sign-out. Please try again.');
    }
    return data.csrfToken;
  }
  function submit(token) {
    return fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'application/json', 'X-CSRF-Token': token },
    });
  }
  function clearBrowserState() {
    try {
      for (const key of ['user', 'ef_auth_hint', 'ef_auth_hint_w', 'eventflow_onboarding_new']) {
        localStorage.removeItem(key);
      }
      localStorage.setItem('eventflow_logout', `${Date.now()}:${Math.random()}`);
    } catch {
      // The confirmed server logout is authoritative even if browser storage is blocked.
    }
    try {
      sessionStorage.clear();
    } catch {
      // No private workspace is retained by either controller after success.
    }
  }
  async function logout(csrfToken) {
    let response = await submit(
      /^[a-f0-9]{64}$/u.test(csrfToken || '') ? csrfToken : await currentToken()
    );
    // A different same-origin tab may have refreshed the CSRF cookie.
    if (response.status === 403) {
      response = await submit(await currentToken());
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.ok !== true) {
      throw Error('Sign-out could not be confirmed. Please try again.');
    }
    clearBrowserState();
  }
  window.ExchangeSessionActions = Object.freeze({ logout, signInTarget });
})();
