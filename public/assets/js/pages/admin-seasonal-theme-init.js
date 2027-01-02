'use strict';
/**
 * Admin > System Settings > Seasonal Navbar Theme.
 *
 * Reads and saves GET/PUT /api/admin/settings/seasonal-theme. The server owns
 * the rule (services/seasonalTheme.service.js); this card only edits the
 * settings and reports what the server says is live.
 */
(function () {
  const ENDPOINT = '/api/admin/settings/seasonal-theme';
  const evidence = window.AdminSettingsEvidence;

  const autoInput = document.getElementById('seasonalAuto');
  const statusBox = document.getElementById('seasonalStatus');
  const manualBox = document.getElementById('seasonalManual');
  const themeSelect = document.getElementById('seasonalManualTheme');
  const returnInput = document.getElementById('seasonalReturn');
  const occasionList = document.getElementById('seasonalOccasionList');
  const tableNote = document.getElementById('seasonalTableNote');
  const saveButton = document.getElementById('saveSeasonalTheme');
  const retry = document.getElementById('retrySeasonalTheme');

  if (
    !autoInput ||
    !statusBox ||
    !manualBox ||
    !themeSelect ||
    !returnInput ||
    !occasionList ||
    !saveButton ||
    !retry
  ) {
    return;
  }

  let state = null;
  let loading = false;
  let saving = false;
  function enableEditor(enabled) {
    [
      autoInput,
      themeSelect,
      returnInput,
      saveButton,
      ...occasionList.querySelectorAll('input[data-occasion]'),
    ].forEach(control => {
      control.disabled = !enabled;
    });
  }

  const parseDate = iso => {
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(year, month - 1, day);
  };

  const longDate = iso =>
    parseDate(iso)
      .toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
      .replace(',', '');

  const shortDate = iso =>
    parseDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  const nameOf = key => {
    const occasion = state?.occasions.find(item => item.key === key);
    return occasion ? occasion.name : null;
  };

  const windowText = occasion =>
    occasion.start
      ? `${shortDate(occasion.start)} to ${shortDate(occasion.end)}`
      : 'no dates available';

  function describeLive() {
    const { resolved, next, ukDate, settings } = state;
    statusBox.textContent = '';

    const live = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = resolved.theme ? nameOf(resolved.theme) : 'No theme (normal site)';
    const source = {
      auto: 'automatic',
      manual: 'set manually',
      returned: 'back on the auto schedule',
    }[resolved.source];
    live.append('Live now: ', strong, ` (${source}). `);
    live.append(
      next
        ? `Next change: ${longDate(next.date)} at 00:00, ${next.theme ? `switching to ${nameOf(next.theme)}` : 'back to the normal site'}.`
        : 'Nothing will change by itself.'
    );
    statusBox.appendChild(live);

    if (resolved.source === 'manual' && resolved.theme) {
      const occasion = state.occasions.find(item => item.key === resolved.theme);
      const inWindow = occasion?.start && ukDate >= occasion.start && ukDate <= occasion.end;
      if (!inWindow) {
        const warning = document.createElement('span');
        warning.className = 'seasonal-warning';
        warning.textContent = `${nameOf(resolved.theme)} usually runs ${windowText(occasion)}, so it stays on until ${
          settings.returnToAutoOn ? `${longDate(settings.returnToAutoOn)}` : 'you change it'
        }.`;
        statusBox.appendChild(warning);
      }
    }
  }

  function renderForm() {
    const { settings, occasions } = state;
    autoInput.checked = settings.auto;
    manualBox.hidden = settings.auto;

    themeSelect.textContent = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'None (normal site)';
    themeSelect.appendChild(none);
    occasions.forEach(occasion => {
      const option = document.createElement('option');
      option.value = occasion.key;
      option.textContent = occasion.name;
      themeSelect.appendChild(option);
    });
    themeSelect.value = settings.manualTheme || '';
    returnInput.value = settings.returnToAutoOn || '';

    occasionList.textContent = '';
    occasions.forEach(occasion => {
      const label = document.createElement('label');
      label.className = 'checkbox-label-right';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.occasion = occasion.key;
      box.checked = !settings.excluded.includes(occasion.key);
      const text = document.createElement('span');
      text.textContent = occasion.name;
      const dates = document.createElement('span');
      dates.className = 'seasonal-dates';
      dates.textContent = `${windowText(occasion)}${occasion.moves ? ' · moves yearly' : ''}`;
      label.append(box, text, dates);
      occasionList.appendChild(label);
    });

    const year = Number(state.ukDate.slice(0, 4));
    if (tableNote) {
      tableNote.hidden = year < state.chineseNewYearTableEndsIn - 2;
      tableNote.textContent = `Chinese New Year dates are built in up to ${state.chineseNewYearTableEndsIn}. Ask a developer to extend them before then.`;
    }
  }

  function render() {
    renderForm();
    describeLive();
  }

  async function load() {
    if (loading || saving) {
      return;
    }
    loading = true;
    state = null;
    enableEditor(false);
    autoInput.indeterminate = true;
    evidence.showRetry(retry, false);
    statusBox.textContent = 'Loading…';
    try {
      const result = await AdminShared.adminFetch(ENDPOINT, { method: 'GET' });
      if (!evidence.validSeasonal(result)) {
        throw new Error('Seasonal theme settings unavailable.');
      }
      state = result;
      render();
      autoInput.indeterminate = false;
      enableEditor(true);
      document.dispatchEvent(new Event('settingsControlReady'));
    } catch (error) {
      AdminShared.debugError('Failed to load seasonal theme settings:', error);
      state = null;
      statusBox.textContent = 'Seasonal theme settings unavailable.';
      evidence.showRetry(retry, true);
    } finally {
      loading = false;
    }
  }
  retry.addEventListener('click', load);

  autoInput.addEventListener('change', () => {
    if (!state || saving) {
      return;
    }
    manualBox.hidden = autoInput.checked;
    // Turning auto off keeps whatever is live now, so nothing jumps.
    if (!autoInput.checked && !themeSelect.value && state?.resolved.theme) {
      themeSelect.value = state.resolved.theme;
    }
  });

  saveButton.addEventListener('click', async () => {
    if (!state || saving || saveButton.disabled) {
      return;
    }
    const excluded = Array.from(occasionList.querySelectorAll('input[data-occasion]'))
      .filter(box => !box.checked)
      .map(box => box.dataset.occasion);
    const draft = {
      auto: autoInput.checked,
      manualTheme: themeSelect.value || null,
      returnToAutoOn: returnInput.value || null,
      excluded,
    };
    saving = true;
    statusBox.textContent = 'Saving seasonal theme settings…';
    try {
      await AdminShared.safeAction(
        saveButton,
        async () => {
          [
            autoInput,
            themeSelect,
            returnInput,
            ...occasionList.querySelectorAll('input[data-occasion]'),
          ].forEach(control => {
            control.disabled = true;
          });
          await AdminShared.fetchCSRFToken();
          const result = await AdminShared.adminFetch(ENDPOINT, { method: 'PUT', body: draft });
          if (result?.success !== true || !evidence.matchesSeasonal(result, draft)) {
            throw new Error('Seasonal theme save not confirmed. Draft retained.');
          }
          state = result;
          render();
          return result;
        },
        {
          loadingText: 'Saving...',
          successMessage: 'Seasonal theme settings updated',
          errorMessage: 'Failed to update seasonal theme settings',
        }
      );
    } catch {
      state = null;
      statusBox.textContent =
        'Save not confirmed. Draft retained; reload current settings to review.';
      evidence.showRetry(retry, true, 'Reload current settings');
    } finally {
      saving = false;
      enableEditor(Boolean(state));
      autoInput.indeterminate = !state;
    }
  });

  load();
})();
