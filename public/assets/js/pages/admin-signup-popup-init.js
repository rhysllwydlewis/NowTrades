'use strict';
(function () {
  const evidence = window.AdminSettingsEvidence;
  const MODES = ['disabled', 'popup', 'banner'];
  const endpoint = '/api/admin/settings/signup-popup';
  const modeInput = document.getElementById('signupPopupMode');
  const delayInput = document.getElementById('signupPopupDelay');
  const saveButton = document.getElementById('saveSignupPopup');
  const modeButtons = Array.from(document.querySelectorAll('.signup-popup-mode-btn'));
  const status = document.getElementById('signupPopupStatus');
  const retry = document.getElementById('retrySignupPopup');
  if (!modeInput || !delayInput || !saveButton || !status || !retry || !modeButtons.length) {
    return;
  }

  let loaded = false,
    saving = false,
    reading = false;
  function enableEditor(enabled) {
    [...modeButtons, delayInput, saveButton].forEach(control => {
      control.disabled = !enabled;
    });
  }
  function selectMode(mode) {
    modeInput.value = MODES.includes(mode) ? mode : '';
    modeButtons.forEach(button => {
      const selected = button.dataset.mode === modeInput.value;
      button.setAttribute('aria-pressed', String(selected));
      button.classList.toggle('is-selected', selected);
    });
  }
  function apply(value) {
    selectMode(value.mode);
    delayInput.value = String(value.delaySeconds);
  }
  async function loadSettings() {
    if (reading || saving) {
      return;
    }
    reading = true;
    loaded = false;
    enableEditor(false);
    evidence.showRetry(retry, false);
    status.textContent = 'Loading sign-up popup settings…';
    try {
      const value = await AdminShared.adminFetch(endpoint, { method: 'GET' });
      if (!evidence.validSignup(value)) {
        throw new Error('Sign-up popup configuration unavailable.');
      }
      apply(value);
      loaded = true;
      enableEditor(true);
      status.textContent = '';
      document.dispatchEvent(new Event('settingsControlReady'));
    } catch (error) {
      AdminShared.debugError('Failed to load signup popup settings:', error);
      status.textContent = 'Sign-up popup settings unavailable.';
      evidence.showRetry(retry, true);
    } finally {
      reading = false;
    }
  }
  retry.addEventListener('click', loadSettings);
  modeButtons.forEach(button =>
    button.addEventListener('click', () => {
      if (!loaded || saving) {
        return;
      }
      selectMode(button.dataset.mode);
      status.textContent = 'Unsaved changes.';
    })
  );
  delayInput.addEventListener('input', () => {
    if (loaded && !saving) {
      status.textContent = 'Unsaved changes.';
    }
  });
  saveButton.addEventListener('click', async () => {
    if (!loaded || saving || saveButton.disabled) {
      return;
    }
    const rawDelay = delayInput.value.trim();
    const delaySeconds = Number(rawDelay);
    const mode = modeInput.value;
    if (
      !MODES.includes(mode) ||
      rawDelay === '' ||
      !Number.isInteger(delaySeconds) ||
      delaySeconds < 0 ||
      delaySeconds > 300
    ) {
      AdminShared.showToast('Delay must be a whole number of seconds between 0 and 300', 'error');
      return;
    }
    const draft = { mode, delaySeconds };
    saving = true;
    status.textContent = 'Saving sign-up popup settings…';
    try {
      await AdminShared.safeAction(
        saveButton,
        async () => {
          [...modeButtons, delayInput].forEach(control => {
            control.disabled = true;
          });
          await AdminShared.fetchCSRFToken();
          const result = await AdminShared.adminFetch(endpoint, { method: 'PUT', body: draft });
          if (result?.success !== true || !evidence.matchesSignup(result.signupPopup, draft)) {
            throw new Error('Sign-up popup save not confirmed. Draft retained.');
          }
          const current = await AdminShared.adminFetch(endpoint, { method: 'GET' });
          if (!evidence.matchesSignup(current, draft)) {
            throw new Error('Sign-up popup current settings differ. Draft retained.');
          }
          apply(current);
          status.textContent = 'Sign-up popup settings saved.';
          return result;
        },
        {
          loadingText: 'Saving...',
          successMessage: 'Sign-up popup settings updated',
          errorMessage: 'Failed to update sign-up popup settings',
        }
      );
    } catch {
      loaded = false;
      status.textContent = 'Save not confirmed. Draft retained; reload current settings to review.';
      evidence.showRetry(retry, true, 'Reload current settings');
    } finally {
      saving = false;
      enableEditor(loaded);
    }
  });
  selectMode('');
  loadSettings();
})();
