/* Presentation only. Server authentication and redirect checks remain authoritative. */
'use strict';
(() => {
  const queryParameters = new URLSearchParams(window.location.search);
  const target = queryParameters.get('redirect') || queryParameters.get('return');
  if (!['/exchange', '/exchange-admin'].includes(target)) {
    return;
  }
  document.documentElement.classList.add('exchange-auth-mode');
  if (queryParameters.get('reset') === 'exchange') {
    document.documentElement.classList.add('exchange-auth-reset-mode');
  }
  document.title =
    queryParameters.get('reset') === 'exchange'
      ? 'Reset your password | NowTrades Exchange'
      : 'Sign in to Exchange | NowTrades';
})();
