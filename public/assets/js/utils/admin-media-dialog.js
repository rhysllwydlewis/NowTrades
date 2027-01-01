/* Shared lifecycle for the persistent Media Centre preview and assignment dialogs. */
'use strict';
(function () {
  const focusSelector =
    'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), video[controls], [tabindex]:not([tabindex="-1"])';
  let active = null;

  function canFocus(element) {
    return (
      element instanceof HTMLElement &&
      element.isConnected &&
      !element.matches(':disabled') &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      element.getClientRects().length > 0
    );
  }

  function create({ overlay, panel, initialFocus, reveal, conceal, fallbackFocus, onClose }) {
    let opener = null;
    let previousOverflow = '';
    function controls() {
      return [...panel.querySelectorAll(focusSelector)].filter(
        element => element.tabIndex >= 0 && canFocus(element)
      );
    }
    function focusInitial() {
      const target = canFocus(initialFocus) ? initialFocus : controls()[0] || panel;
      target.focus();
    }
    function handleFocus(event) {
      if (active === controller && !panel.contains(event.target)) {
        focusInitial();
      }
    }
    function handleKey(event) {
      if (active !== controller) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'Tab') {
        const items = controls();
        const first = items[0];
        const last = items.at(-1);
        const current = document.activeElement;
        if (
          !items.length ||
          !items.includes(current) ||
          current === (event.shiftKey ? first : last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last || panel : first || panel).focus();
        }
      }
    }
    function preventPageShortcuts(event) {
      // Let the selected form control process normal keys, but not page-wide admin shortcuts.
      if (active === controller) {
        event.stopPropagation();
      }
    }
    function open(trigger = document.activeElement) {
      if (active) {
        return false;
      }
      opener = trigger;
      previousOverflow = document.body.style.overflow;
      overlay.setAttribute('aria-hidden', 'false');
      reveal();
      document.body.style.overflow = 'hidden';
      active = controller;
      document.addEventListener('keydown', handleKey, true);
      document.addEventListener('focusin', handleFocus, true);
      overlay.addEventListener('keydown', preventPageShortcuts);
      focusInitial();
      return true;
    }
    function close({ restoreFocus = true } = {}) {
      if (active !== controller) {
        return null;
      }
      const previousOpener = opener;
      opener = null;
      active = null;
      document.removeEventListener('keydown', handleKey, true);
      document.removeEventListener('focusin', handleFocus, true);
      overlay.removeEventListener('keydown', preventPageShortcuts);
      conceal();
      document.body.style.overflow = previousOverflow;
      if (restoreFocus) {
        const target = canFocus(previousOpener) ? previousOpener : fallbackFocus;
        if (canFocus(target)) {
          target.focus();
        }
      }
      overlay.setAttribute('aria-hidden', 'true');
      if (onClose) {
        onClose();
      }
      return previousOpener;
    }

    panel.tabIndex = -1;
    overlay.setAttribute('aria-hidden', 'true');
    const controller = { open, close };
    return controller;
  }
  window.AdminMediaDialog = { create };
})();
