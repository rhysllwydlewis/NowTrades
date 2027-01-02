'use strict';

(() => {
  const workspace = document.querySelector('.settings-workspace');
  if (!workspace) {
    return;
  }
  const links = Array.from(workspace.querySelectorAll('[data-settings-group]'));
  const panels = Array.from(workspace.querySelectorAll('[data-settings-panel]'));
  if (!links.length || links.length !== panels.length) {
    return;
  }

  function currentTarget() {
    try {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const element = document.getElementById(id);
      return element && workspace.contains(element) ? element : null;
    } catch {
      return null;
    }
  }

  function focusTask(active, target) {
    const heading = active.querySelector('.settings-task-heading');
    const directTarget = target !== active && active.contains(target) ? target : null;
    // Legacy control fragments should continue at that control, not a distant heading.
    if (
      directTarget instanceof HTMLElement &&
      directTarget.getClientRects().length &&
      !directTarget.matches(':disabled, [type="hidden"]')
    ) {
      if (directTarget.tabIndex < 0 && !directTarget.hasAttribute('tabindex')) {
        directTarget.tabIndex = -1;
      }
      directTarget.focus({ preventScroll: true });
    }
    if (!directTarget || document.activeElement !== directTarget) {
      heading?.focus({ preventScroll: true });
      // Keep the compact task navigation visible whenever there is room for it.
      workspace.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    const focused = document.activeElement;
    if (focused !== heading && focused !== directTarget) {
      return;
    }
    const bounds = focused.getBoundingClientRect();
    const headerBottom =
      document.querySelector('.admin-top-navbar')?.getBoundingClientRect().bottom || 0;
    // Large text may make the navigation itself taller than the viewport.
    if (bounds.top < headerBottom || bounds.bottom > window.innerHeight) {
      focused.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }

  function displayFromLocation({ moveFocus = false } = {}) {
    const target = currentTarget();
    const active = target?.closest('[data-settings-panel]') || panels[0];
    panels.forEach(panel => {
      panel.hidden = panel !== active;
    });
    links.forEach(link => {
      if (link.dataset.settingsGroup === active.dataset.settingsPanel) {
        link.setAttribute('aria-current', 'location');
      } else {
        link.removeAttribute('aria-current');
      }
    });
    if ((moveFocus || target) && getComputedStyle(workspace).visibility === 'visible') {
      focusTask(active, target);
    }
  }

  links.forEach(link =>
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      if (location.hash !== link.hash) {
        window.history.pushState(null, '', link.hash);
      }
      displayFromLocation({ moveFocus: true });
    })
  );

  function focusReadyControl() {
    const target = currentTarget();
    const active = target?.closest('[data-settings-panel]');
    if (!target || !active || target === active) {
      return;
    }
    const canFocus =
      document.activeElement === document.body ||
      (document.activeElement === active.querySelector('.settings-task-heading') &&
        !target.matches(':disabled'));
    if (canFocus && getComputedStyle(workspace).visibility === 'visible') {
      focusTask(active, target);
    }
  }
  document.addEventListener('settingsControlReady', () =>
    window.requestAnimationFrame(focusReadyControl)
  );

  window.addEventListener('hashchange', () => displayFromLocation({ moveFocus: true }));
  // Back/forward also fires hashchange when the fragment changes.
  displayFromLocation();

  // The dashboard guard can still be hiding the workspace when deferred scripts run.
  // Reveal the correct panel immediately, but wait for the existing auth-state event
  // before focusing its deep link. Never take focus back after the user navigates.
  if (currentTarget() && getComputedStyle(workspace).visibility !== 'visible') {
    const initialHash = location.hash;
    const afterReveal = () => {
      window.requestAnimationFrame(() => {
        if (getComputedStyle(workspace).visibility !== 'visible') {
          return;
        }
        window.removeEventListener('auth-state-changed', afterReveal);
        if (location.hash === initialHash) {
          if (document.activeElement === document.body) {
            displayFromLocation({ moveFocus: true });
          } else {
            focusReadyControl();
          }
        }
      });
    };
    window.addEventListener('auth-state-changed', afterReveal);
  }
})();
