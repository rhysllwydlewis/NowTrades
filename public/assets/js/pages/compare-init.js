window.__EF_PAGE__ = 'compare';

document.addEventListener('DOMContentLoaded', () => {
  const key = 'supplier-comparison';
  const canRemember = () => window.CookieConsent?.getConsent?.().functional === true;
  let suppliers = [];
  try {
    if (canRemember()) {
      suppliers = JSON.parse(localStorage.getItem(key) || '[]');
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    /* Unavailable storage or an old damaged selection; start in memory. */
  }
  const save = selection => {
    try {
      if (canRemember() && selection.length) {
        localStorage.setItem(key, JSON.stringify(selection));
      } else {
        localStorage.removeItem(key);
      }
    } catch {
      /* The comparison still works without persistence. */
    }
  };
  const comparison = new SupplierComparison({
    showTitle: false,
    container: '#supplier-comparison',
    suppliers,
    maxSuppliers: 3,
    onSupplierAdd: save,
    onSupplierRemove: save,
  });
  window.addEventListener('cookieConsentChanged', () => save(comparison.getSuppliers()));
  const authState = window.__authState || window.AuthStateManager;
  authState?.onchange?.(user => {
    const bell =
      document.getElementById('ef-notification-btn') ||
      document.getElementById('notification-bell');
    bell?.classList.toggle('is-hidden', !user);
  });
});
