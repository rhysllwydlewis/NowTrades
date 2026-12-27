/**
 * Simple Burger Menu Implementation - Built from scratch
 * Minimal, focused, and reliable mobile menu toggle
 * With accessibility features: focus trap, ARIA attributes, and inert background
 */

'use strict';
(function () {
  // Debug flag - set to false to disable console logs
  const DEBUG = false;

  // Prevent double initialization
  if (window.__burgerMenuInitialized) {
    if (DEBUG) {
      console.log('🍔 Burger menu already initialized, skipping...');
    }
    return;
  }

  // Wait for DOM to be ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initBurgerMenu);
  } else {
    initBurgerMenu();
  }

  function initDesktopDisclosure() {
    const disclosure = document.querySelector('.ef-nav-more');
    const toggle = disclosure?.querySelector('summary');
    if (!toggle) {
      return;
    }

    function announceVisibility(open) {
      window.dispatchEvent(new CustomEvent('ef-menu-visibility-changed', { detail: { open } }));
    }

    function closeDisclosure() {
      disclosure.open = false;
      announceVisibility(false);
    }

    // The native toggle event is asynchronous. Invalidate any private links
    // synchronously before a summary click closes the disclosure.
    toggle.addEventListener('click', () => {
      if (disclosure.open) {
        announceVisibility(false);
      }
    });
    disclosure.addEventListener('toggle', () => announceVisibility(disclosure.open));
    document.addEventListener('click', event => {
      if (disclosure.open && (!disclosure.contains(event.target) || event.target.closest('a'))) {
        closeDisclosure();
      }
    });
    function isVisible(element) {
      return element.getClientRects().length && getComputedStyle(element).visibility === 'visible';
    }

    function hasVisibleOpacity(element) {
      for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).opacity === '0') {
          return false;
        }
      }
      return true;
    }

    function isActiveModal(element) {
      if (!isVisible(element) || element.closest('[aria-hidden="true"], [inert]')) {
        return false;
      }
      if (element.contains(document.activeElement)) {
        return true;
      }
      const bounds = element.getBoundingClientRect();
      // Some pre-rendered drawers advertise aria-modal but sit entirely off
      // screen (or are transparent) until opened. They do not own Escape.
      return (
        bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.right > 0 &&
        bounds.bottom > 0 &&
        bounds.left < window.innerWidth &&
        bounds.top < window.innerHeight &&
        hasVisibleOpacity(element)
      );
    }

    function dismissOnEscape(event) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        !disclosure.open ||
        !isVisible(toggle)
      ) {
        return;
      }
      // Focus within More owns its own keyboard dismissal. Only the document
      // fallback (after focus leaves More) yields to a genuinely active modal.
      if (
        !disclosure.contains(event.target) &&
        Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]')).some(isActiveModal)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggle.focus();
      closeDisclosure();
    }

    disclosure.addEventListener('keydown', dismissOnEscape);
    // Responsive CSS can hide a native open disclosure, dropping focus to the
    // body. When it becomes visible again, Escape must still dismiss it.
    document.addEventListener('keydown', dismissOnEscape);
  }

  function initBurgerMenu() {
    if (DEBUG) {
      console.log('🍔 Initializing burger menu...');
    }

    initDesktopDisclosure();

    // Get DOM elements
    const mobileToggle = document.getElementById('ef-mobile-toggle');
    const mobileMenu = document.getElementById('ef-mobile-menu');
    const bottomMenuBtn = document.getElementById('ef-bottom-menu');
    const mainContent = document.querySelector('main');

    if (!mobileToggle || !mobileMenu) {
      if (DEBUG) {
        console.warn('Burger menu elements not found');
      }
      return;
    }

    if (DEBUG) {
      console.log('✅ Burger menu elements found');
    }

    // Mark as initialized
    window.__burgerMenuInitialized = true;

    // State
    let isOpen = false;
    let transition = 0;
    let lastFocusedElement = null;

    function updateToggleA11yState(open) {
      const label = open ? 'Close menu' : 'Open menu';
      mobileToggle.setAttribute('aria-label', label);
      mobileToggle.setAttribute('title', label);
      if (bottomMenuBtn) {
        bottomMenuBtn.setAttribute('aria-label', label);
      }
    }

    // Create backdrop element for click-outside detection
    let backdrop = document.getElementById('ef-menu-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'ef-menu-backdrop';
      backdrop.className = 'ef-menu-backdrop';
      backdrop.style.cssText = 'display: none;';
      document.body.appendChild(backdrop);
    }

    // Get all focusable elements within the menu
    function getFocusableElements() {
      return Array.from(
        mobileMenu.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter(element =>
        element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
      );
    }

    // Focus trap handler
    function handleFocusTrap(event) {
      if (!isOpen) {
        return;
      }

      const focusableElements = getFocusableElements();
      if (focusableElements.length === 0) {
        return;
      }

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      // Tab key
      if (event.key === 'Tab') {
        // Shift + Tab (backwards)
        if (event.shiftKey) {
          if (document.activeElement === firstElement) {
            event.preventDefault();
            lastElement.focus();
          }
        }
        // Tab (forwards)
        else {
          if (document.activeElement === lastElement) {
            event.preventDefault();
            firstElement.focus();
          }
        }
      }
    }

    // Toggle function
    function toggleMenu(event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }

      isOpen = !isOpen;
      transition += 1;
      const opening = transition;

      if (DEBUG) {
        console.log(`🔄 Menu ${isOpen ? 'opening' : 'closing'}...`);
      }

      if (isOpen) {
        // Keep the actual opener, even if another page widget briefly moved
        // focus while the pointer was activating the toggle.
        lastFocusedElement = event?.currentTarget || mobileToggle;

        // Open menu
        mobileMenu.classList.add('open');
        mobileToggle.setAttribute('aria-expanded', 'true');
        mobileMenu.setAttribute('aria-hidden', 'false');
        updateToggleA11yState(true);
        document.body.classList.add('ef-menu-open');

        // Show backdrop
        backdrop.style.display = 'block';

        if (bottomMenuBtn) {
          bottomMenuBtn.setAttribute('aria-expanded', 'true');
        }

        // Make background inert (or use aria-hidden as fallback)
        if (mainContent) {
          if ('inert' in mainContent) {
            mainContent.inert = true;
          } else {
            mainContent.setAttribute('aria-hidden', 'true');
          }
        }

        // Focus first menu link using requestAnimationFrame for better timing
        const focusableElements = getFocusableElements();
        if (focusableElements.length > 0) {
          // Use requestAnimationFrame to ensure DOM is fully updated
          requestAnimationFrame(() => {
            setTimeout(() => {
              // A quick Escape must not let a delayed callback move focus
              // back inside the closed menu, even after another open.
              if (isOpen && opening === transition) {
                focusableElements[0].focus();
              }
            }, 100);
          });
        }

        // Add focus trap listener
        document.addEventListener('keydown', handleFocusTrap);
      } else {
        // Restore focus before hiding the currently focused drawer link.
        const opener = lastFocusedElement?.getClientRects().length ? lastFocusedElement : mobileToggle;
        opener.focus();
        // Close menu
        mobileMenu.classList.remove('open');
        mobileToggle.setAttribute('aria-expanded', 'false');
        mobileMenu.setAttribute('aria-hidden', 'true');
        updateToggleA11yState(false);
        document.body.classList.remove('ef-menu-open');

        // Hide backdrop
        backdrop.style.display = 'none';

        if (bottomMenuBtn) {
          bottomMenuBtn.setAttribute('aria-expanded', 'false');
        }

        // Restore background
        if (mainContent) {
          if ('inert' in mainContent) {
            mainContent.inert = false;
          } else {
            mainContent.removeAttribute('aria-hidden');
          }
        }

        // Remove focus trap listener
        document.removeEventListener('keydown', handleFocusTrap);

        // Return focus to the button that opened the menu
        if (lastFocusedElement) {
          lastFocusedElement.focus();
        } else {
          mobileToggle.focus();
        }
      }
      window.dispatchEvent(
        new CustomEvent('ef-menu-visibility-changed', { detail: { open: isOpen } })
      );
    }

    // Attach click handlers
    updateToggleA11yState(false);
    mobileToggle.addEventListener('click', toggleMenu);
    if (DEBUG) {
      console.log('✅ Click handler attached to mobile toggle');
    }

    if (bottomMenuBtn) {
      bottomMenuBtn.addEventListener('click', toggleMenu);
      if (DEBUG) {
        console.log('✅ Click handler attached to bottom menu button');
      }
    }

    // Close menu when clicking on links
    mobileMenu.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (isOpen && link?.getAttribute('href') && link.getAttribute('href') !== '#') {
        if (DEBUG) {
          console.log('📍 Closing menu after link click');
        }
        toggleMenu();
      }
    });

    // Close on Escape key and return focus
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && isOpen) {
        if (DEBUG) {
          console.log('⎋ Closing menu with Escape key');
        }
        toggleMenu();
        // Return focus to the element that opened the menu
        if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
          requestAnimationFrame(() => {
            if (!isOpen && lastFocusedElement) {
              lastFocusedElement.focus();
            }
          });
        }
      }
    });

    // Ensure menu is closed when switching to desktop layout
    window.addEventListener('resize', () => {
      if (isOpen && window.getComputedStyle(mobileToggle).display === 'none') {
        toggleMenu();
      }
    });

    // Close when clicking on backdrop
    backdrop.addEventListener('click', e => {
      if (isOpen) {
        if (DEBUG) {
          console.log('🖱️ Closing menu - clicked on backdrop');
        }
        e.preventDefault();
        e.stopPropagation();
        toggleMenu();
      }
    });

    // Close when clicking outside (keep as fallback)
    document.addEventListener('click', e => {
      if (
        isOpen &&
        !mobileMenu.contains(e.target) &&
        !mobileToggle.contains(e.target) &&
        (!bottomMenuBtn || !bottomMenuBtn.contains(e.target)) &&
        e.target !== backdrop
      ) {
        if (DEBUG) {
          console.log('🖱️ Closing menu - clicked outside');
        }
        toggleMenu();
      }
    });

    if (DEBUG) {
      console.log('🎉 Burger menu initialization complete!');
    }
  }
})();
