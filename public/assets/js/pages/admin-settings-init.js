(function () {
  const evidence = window.AdminSettingsEvidence;
  const siteForm = document.getElementById('siteConfigForm');
  const siteStatus = document.getElementById('siteConfigStatus');
  const siteRetry = document.getElementById('retrySiteConfig');
  const siteFields = {
    name: 'siteName',
    tagline: 'siteTagline',
    contactEmail: 'contactEmail',
    supportEmail: 'supportEmail',
  };
  let siteLoaded = false;
  let siteReading = false;
  let siteSaving = false;

  function enableSiteEditor(enabled) {
    siteForm.querySelectorAll('input, button[type="submit"]').forEach(control => {
      control.disabled =
        !enabled || (control.matches('button[type="submit"]') && !window.__CSRF_TOKEN__);
    });
  }
  function applySite(config) {
    Object.entries(siteFields).forEach(([key, id]) => {
      document.getElementById(id).value = config[key];
    });
  }
  async function loadSiteConfig() {
    if (siteReading || siteSaving) {
      return;
    }
    siteReading = true;
    siteLoaded = false;
    enableSiteEditor(false);
    evidence.showRetry(siteRetry, false);
    siteStatus.textContent = 'Loading site configuration…';
    try {
      const config = await AdminShared.adminFetch('/api/admin/settings/site', { method: 'GET' });
      if (!evidence.validSite(config)) {
        throw new Error('Site configuration unavailable.');
      }
      applySite(config);
      siteLoaded = true;
      enableSiteEditor(true);
      siteStatus.textContent = '';
      document.dispatchEvent(new Event('settingsControlReady'));
    } catch (err) {
      AdminShared.debugError('Failed to load site config:', err);
      siteStatus.textContent = 'Site configuration unavailable.';
      evidence.showRetry(siteRetry, true);
    } finally {
      siteReading = false;
    }
  }
  siteRetry.addEventListener('click', loadSiteConfig);
  siteForm.addEventListener('input', () => {
    if (siteLoaded && !siteSaving) {
      siteStatus.textContent = 'Unsaved changes.';
    }
  });

  // Save site configuration with the existing email validation and unchanged payload.
  siteForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!siteLoaded || siteSaving || !window.__CSRF_TOKEN__) {
      return;
    }
    const contactEmail = document.getElementById('contactEmail').value.trim();
    const supportEmail = document.getElementById('supportEmail').value.trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (contactEmail && !emailRegex.test(contactEmail)) {
      AdminShared.showToast('Invalid contact email address', 'error');
      return;
    }
    if (supportEmail && !emailRegex.test(supportEmail)) {
      AdminShared.showToast('Invalid support email address', 'error');
      return;
    }
    const data = {
      name: document.getElementById('siteName').value.trim(),
      tagline: document.getElementById('siteTagline').value.trim(),
      contactEmail,
      supportEmail,
    };
    const submitBtn = siteForm.querySelector('button[type="submit"]');
    if (submitBtn.disabled) {
      return;
    }
    siteSaving = true;
    siteStatus.textContent = 'Saving site configuration…';
    try {
      await AdminShared.safeAction(
        submitBtn,
        async () => {
          siteForm.querySelectorAll('input').forEach(control => {
            control.disabled = true;
          });
          const result = await AdminShared.adminFetch('/api/admin/settings/site', {
            method: 'PUT',
            body: data,
          });
          if (result?.success !== true || !evidence.matchesSite(result.site, data)) {
            throw new Error('Site save not confirmed. Draft retained.');
          }
          applySite(result.site);
          siteStatus.textContent = 'Site configuration saved.';
          return result;
        },
        {
          loadingText: 'Saving...',
          successMessage: 'Site configuration saved',
          errorMessage: 'Failed to save configuration',
        }
      );
    } catch {
      siteLoaded = false;
      siteStatus.textContent =
        'Save not confirmed. Draft retained; reload current settings to review.';
      evidence.showRetry(siteRetry, true, 'Reload current settings');
    } finally {
      siteSaving = false;
      enableSiteEditor(siteLoaded);
    }
  });

  // Feature flags: core features are deliberately locked on by the existing policy.
  let featureFlagsLoaded = false;
  let featureFlagsReading = false;
  let isSavingFeatureFlags = false;
  let originalFeatureFlags = {};
  const retryFeatureFlags = document.getElementById('retryFeatureFlags');
  const LOCKED_ON_FEATURE_IDS = new Set([
    'featureRegistration',
    'featureSupplierApply',
    'featureReviews',
    'featurePhotoUploads',
    'featureSupportTickets',
  ]);
  const editableFlagFields = {
    pexelsCollage: 'featurePexelsCollage',
    requirePackageApproval: 'featureRequirePackageApproval',
    requirePublicCalendarApproval: 'featureRequirePublicCalendarApproval',
    marketplaceAvailability: 'featureMarketplaceAvailability',
    quoteBooking: 'featureQuoteBooking',
    bookingPayments: 'featureBookingPayments',
  };
  const featureCheckboxIds = [...LOCKED_ON_FEATURE_IDS, ...Object.values(editableFlagFields)];
  function updateFeatureFlagsStatus(status, text) {
    const statusEl = document.getElementById('featureFlagsStatus');
    const statusTextEl = document.getElementById('featureFlagsStatusText');
    if (statusEl && statusTextEl) {
      statusEl.style.display = status === 'hidden' ? 'none' : 'block';
      statusTextEl.textContent = text || '';
      statusEl.className = `feature-flags-status feature-flags-status-${status}`;
    }
  }
  function setFeatureFlagsEnabled(enabled) {
    for (const id of featureCheckboxIds) {
      const checkbox = document.getElementById(id);
      if (!checkbox) {
        continue;
      }
      if (LOCKED_ON_FEATURE_IDS.has(id)) {
        checkbox.checked = true;
        checkbox.disabled = true;
        checkbox.setAttribute('aria-disabled', 'true');
      } else {
        checkbox.disabled = !enabled;
        checkbox.indeterminate = !featureFlagsLoaded;
      }
    }
    updatePexelsTestSection();
  }
  function getFeatureDraft() {
    const getCheckboxValue = id => document.getElementById(id)?.checked ?? false;
    return {
      registration: true,
      supplierApplications: true,
      reviews: true,
      photoUploads: true,
      supportTickets: true,
      pexelsCollage: getCheckboxValue('featurePexelsCollage'),
      requirePackageApproval: getCheckboxValue('featureRequirePackageApproval'),
      requirePublicCalendarApproval: getCheckboxValue('featureRequirePublicCalendarApproval'),
      marketplaceAvailability: getCheckboxValue('featureMarketplaceAvailability'),
      quoteBooking: getCheckboxValue('featureQuoteBooking'),
      bookingPayments: getCheckboxValue('featureBookingPayments'),
    };
  }
  function hasFeatureFlagsChanged() {
    return (
      featureFlagsLoaded &&
      JSON.stringify(getFeatureDraft()) !== JSON.stringify(originalFeatureFlags)
    );
  }
  function updateSaveButtonState() {
    const saveBtn = document.getElementById('saveFeatureFlags');
    if (saveBtn) {
      saveBtn.disabled = !(
        featureFlagsLoaded &&
        window.__CSRF_TOKEN__ &&
        hasFeatureFlagsChanged() &&
        !isSavingFeatureFlags
      );
    }
  }
  function renderFeatureUpdatedInfo(flags) {
    const updatedTimeEl = document.getElementById('featureUpdatedTime');
    const updatedByEl = document.getElementById('featureUpdatedBy');
    const lastUpdatedEl = document.getElementById('featureFlagsLastUpdated');
    if (updatedTimeEl && updatedByEl && lastUpdatedEl) {
      const valid =
        evidence.validInstant(flags.updatedAt) &&
        typeof flags.updatedBy === 'string' &&
        Boolean(flags.updatedBy.trim());
      updatedTimeEl.textContent = valid ? new Date(flags.updatedAt).toLocaleString() : 'Unknown';
      updatedByEl.textContent = valid ? flags.updatedBy : 'Unknown';
      lastUpdatedEl.style.display = 'block';
    }
  }
  function applyFeatureFlags(flags) {
    for (const [key, id] of Object.entries(editableFlagFields)) {
      const control = document.getElementById(id);
      if (control) {
        control.checked = flags[key];
      }
    }
    featureFlagsLoaded = true;
    originalFeatureFlags = getFeatureDraft();
    renderFeatureUpdatedInfo(flags);
    setFeatureFlagsEnabled(!isSavingFeatureFlags);
    updateSaveButtonState();
  }
  async function readFeatureFlags() {
    const flags = await AdminShared.adminFetch('/api/admin/settings/features', { method: 'GET' });
    if (!evidence.validFeatures(flags)) {
      throw new Error('Feature flags unavailable.');
    }
    return flags;
  }
  async function loadFeatureFlags() {
    if (featureFlagsReading || isSavingFeatureFlags) {
      return;
    }
    featureFlagsReading = true;
    featureFlagsLoaded = false;
    evidence.showRetry(retryFeatureFlags, false);
    updateFeatureFlagsStatus('loading', 'Loading feature flags…');
    setFeatureFlagsEnabled(false);
    updateSaveButtonState();
    document.getElementById('featureFlagsLastUpdated').style.display = 'none';
    try {
      applyFeatureFlags(await readFeatureFlags());
      updateFeatureFlagsStatus('hidden');
      document.dispatchEvent(new Event('settingsControlReady'));
    } catch (err) {
      featureFlagsLoaded = false;
      setFeatureFlagsEnabled(false);
      updateSaveButtonState();
      updateFeatureFlagsStatus('error', 'Feature flags unavailable.');
      evidence.showRetry(retryFeatureFlags, true);
      AdminShared.debugError('Failed to load feature flags:', err);
    } finally {
      featureFlagsReading = false;
    }
  }
  retryFeatureFlags.addEventListener('click', loadFeatureFlags);
  function initFeatureFlagChangeListeners() {
    featureCheckboxIds.forEach(id => {
      document.getElementById(id)?.addEventListener('change', () => {
        updateSaveButtonState();
        if (featureFlagsLoaded && !isSavingFeatureFlags) {
          updateFeatureFlagsStatus(
            hasFeatureFlagsChanged() ? 'loading' : 'hidden',
            'Unsaved changes.'
          );
        }
      });
    });
  }
  document.getElementById('saveFeatureFlags').addEventListener('click', async () => {
    const saveBtn = document.getElementById('saveFeatureFlags');
    if (
      !featureFlagsLoaded ||
      isSavingFeatureFlags ||
      !hasFeatureFlagsChanged() ||
      !window.__CSRF_TOKEN__ ||
      saveBtn.disabled
    ) {
      return;
    }
    const draft = getFeatureDraft();
    isSavingFeatureFlags = true;
    setFeatureFlagsEnabled(false);
    updateFeatureFlagsStatus('saving', 'Saving feature flags…');
    // safeAction owns the submit-button lock. Do not retry an ambiguous PUT.
    try {
      await AdminShared.safeAction(
        saveBtn,
        async () => {
          const result = await AdminShared.adminFetchWithTimeout('/api/admin/settings/features', {
            method: 'PUT',
            body: draft,
            timeout: 10000,
            retries: 0,
          });
          if (result?.success !== true || !evidence.matchesFeatures(result.features, draft)) {
            throw new Error('Feature flag save not confirmed. Draft retained.');
          }
          const current = await readFeatureFlags();
          if (!evidence.matchesFeatures(current, draft)) {
            throw new Error('Current feature flags differ. Draft retained.');
          }
          applyFeatureFlags(current);
          updateFeatureFlagsStatus('saved', 'Feature flags saved.');
          return result;
        },
        {
          loadingText: 'Saving...',
          successMessage: 'Feature flags updated',
          errorMessage: 'Failed to save feature flags',
        }
      );
    } catch (error) {
      featureFlagsLoaded = false;
      document.getElementById('featureFlagsLastUpdated').style.display = 'none';
      updateFeatureFlagsStatus(
        'error',
        'Save not confirmed. Draft retained; reload current settings to review.'
      );
      evidence.showRetry(retryFeatureFlags, true, 'Reload current settings');
      AdminShared.debugError('Feature flags save error:', error);
    } finally {
      isSavingFeatureFlags = false;
      setFeatureFlagsEnabled(featureFlagsLoaded);
      updateSaveButtonState();
    }
  });
  // Show/hide Pexels test section based on feature flag
  function updatePexelsTestSection() {
    const pexelsCheckbox = document.getElementById('featurePexelsCollage');
    const testSection = document.getElementById('pexelsTestSection');

    if (pexelsCheckbox && testSection) {
      testSection.style.display = featureFlagsLoaded && pexelsCheckbox.checked ? 'block' : 'none';
      const testButton = document.getElementById('testPexelsBtn');
      if (testButton) {
        testButton.disabled = !featureFlagsLoaded || isSavingFeatureFlags;
      }
    }
  }

  // Add listener to Pexels checkbox
  const pexelsCheckbox = document.getElementById('featurePexelsCollage');
  if (pexelsCheckbox) {
    pexelsCheckbox.addEventListener('change', updatePexelsTestSection);
  }

  function canTestPexels(btn, resultDiv) {
    return featureFlagsLoaded && !isSavingFeatureFlags && btn && !btn.disabled && resultDiv;
  }

  // Test Pexels Connection button
  document.getElementById('testPexelsBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('testPexelsBtn');
    const resultDiv = document.getElementById('pexelsTestResult');

    if (!canTestPexels(btn, resultDiv)) {
      return;
    }

    // Disable button and show loading state
    btn.disabled = true;
    btn.textContent = 'Testing...';
    resultDiv.style.display = 'block';
    resultDiv.innerHTML = '<div style="color: #566176;">Testing Pexels API connection...</div>';

    try {
      const result = await AdminShared.adminFetchWithTimeout('/api/pexels/test', {
        method: 'GET',
        timeout: 15000, // 15 second timeout for API test
      });

      // Determine status display based on mode
      if (result.mode === 'api' && result.success) {
        // ✅ API Connected
        resultDiv.style.background = '#d1fae5';
        resultDiv.style.color = '#065f46';
        resultDiv.innerHTML = `
          <div style="font-weight: 600; margin-bottom: 0.5rem;">✓ ${AdminShared.escapeHtml(result.message)}</div>
          ${
            result.details
              ? `
            <div style="font-size: 0.85rem; opacity: 0.9;">
              <strong>Mode:</strong> API Connected<br>
              Response time: ${result.details.responseTime}ms<br>
              API version: ${result.details.apiVersion || 'v1'}<br>
              Sample results available: ${result.details.totalResults ? 'Yes' : 'No'}
            </div>
          `
              : ''
          }
        `;
        AdminShared.showToast('Pexels API connection successful', 'success');
      } else if (result.mode === 'fallback') {
        // ⚠️ Using URL Fallback
        resultDiv.style.background = '#fef3c7';
        resultDiv.style.color = '#92400e';
        resultDiv.innerHTML = `
          <div style="font-weight: 600; margin-bottom: 0.5rem;">⚠︎ Using URL Fallback</div>
          <div style="font-size: 0.85rem; opacity: 0.9;">
            <strong>Mode:</strong> Fallback URLs<br>
            ${AdminShared.escapeHtml(result.message)}<br>
            ${
              result.fallback
                ? `
              Fallback photos: ${result.fallback.photosCount}<br>
              Fallback videos: ${result.fallback.videosCount}
            `
                : ''
            }
          </div>
          <div style="margin-top: 0.5rem; font-size: 0.85rem; opacity: 0.8;">
            Hardcoded URLs will be used. Configure PEXELS_API_KEY to use live API.
          </div>
        `;
        AdminShared.showToast('Using fallback mode', 'warning');
      } else {
        // ❌ Pexels Unavailable
        resultDiv.style.background = '#fee2e2';
        resultDiv.style.color = '#991b1b';
        resultDiv.innerHTML = `
          <div style="font-weight: 600; margin-bottom: 0.5rem;">✗ ${AdminShared.escapeHtml(result.message)}</div>
          ${
            result.details
              ? `
            <div style="font-size: 0.85rem; opacity: 0.9;">
              ${result.details.errorType ? `Error type: ${result.details.errorType}<br>` : ''}
              ${result.details.error ? `Details: ${AdminShared.escapeHtml(result.details.error)}` : ''}
            </div>
          `
              : ''
          }
          <div style="margin-top: 0.5rem; font-size: 0.85rem; opacity: 0.8;">
            Please check your PEXELS_API_KEY environment variable and ensure the API is accessible.
          </div>
        `;
        AdminShared.showToast('Pexels API test failed', 'error');
      }
    } catch (error) {
      resultDiv.style.background = '#fee2e2';
      resultDiv.style.color = '#991b1b';

      let errorMessage = 'Connection test failed';
      if (error.message && error.message.includes('timed out')) {
        errorMessage = 'Test timed out after 15 seconds';
      } else if (error.message) {
        errorMessage = error.message;
      }

      resultDiv.innerHTML = `
        <div style="font-weight: 600; margin-bottom: 0.5rem;">✗ ${AdminShared.escapeHtml(errorMessage)}</div>
        <div style="font-size: 0.85rem; opacity: 0.9;">
          Please check your PEXELS_API_KEY environment variable and ensure the API is accessible.
        </div>
      `;
      AdminShared.showToast('Failed to test Pexels connection', 'error');
      AdminShared.debugError('Pexels test error:', error);
    } finally {
      btn.disabled = !featureFlagsLoaded || isSavingFeatureFlags;
      btn.textContent = 'Test Connection';
    }
  });

  // Load maintenance mode
  let maintenanceCountdownInterval = null;
  let confirmedMaintenance = null;
  let maintenanceBusy = false;
  let maintenanceLoadGeneration = 0;

  function validMaintenanceTimestamp(value) {
    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ) {
      return false;
    }
    const day = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
    return (
      Number.isFinite(day) &&
      new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) &&
      Number.isFinite(Date.parse(value))
    );
  }

  function validMaintenanceRecord(record) {
    return !(
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      typeof record.enabled !== 'boolean' ||
      (record.message !== null &&
        record.message !== undefined &&
        typeof record.message !== 'string')
    );
  }

  function validMaintenanceTiming(record, duration, expiresAt, updatedAt) {
    const options = [...document.getElementById('maintenanceDuration').options].map(option =>
      option.value ? Number(option.value) : null
    );
    return !(
      !options.includes(duration) ||
      (expiresAt !== null && !validMaintenanceTimestamp(expiresAt)) ||
      (updatedAt !== null && !validMaintenanceTimestamp(updatedAt)) ||
      (record.enabled && (duration === null) !== (expiresAt === null))
    );
  }

  function normalizeMaintenance(record) {
    if (!validMaintenanceRecord(record)) {
      return null;
    }
    const rawDuration = record.duration ?? null;
    const duration =
      typeof rawDuration === 'string' && /^\d+$/.test(rawDuration)
        ? Number(rawDuration)
        : rawDuration;
    const expiresAt = record.expiresAt ?? null;
    const updatedAt = record.updatedAt ?? null;
    if (!validMaintenanceTiming(record, duration, expiresAt, updatedAt)) {
      return null;
    }
    return {
      enabled: record.enabled,
      message: record.message ?? '',
      duration,
      expiresAt,
      updatedAt,
    };
  }

  async function loadMaintenanceMode() {
    const generation = ++maintenanceLoadGeneration;
    try {
      const maintenance = await AdminShared.adminFetch('/api/admin/settings/maintenance', {
        method: 'GET',
      });
      if (generation !== maintenanceLoadGeneration) {
        return;
      }
      confirmedMaintenance = normalizeMaintenance(maintenance);
      if (!confirmedMaintenance) {
        stopMaintenanceCountdown();
        updateMaintenanceButton();
        return;
      }
      document.getElementById('maintenanceMode').checked = confirmedMaintenance.enabled;
      document.getElementById('maintenanceMessage').value = confirmedMaintenance.message;
      document.getElementById('maintenanceDuration').value = confirmedMaintenance.duration ?? '';

      updateMaintenanceButton();
      if (confirmedMaintenance.enabled && confirmedMaintenance.expiresAt) {
        startMaintenanceCountdown(confirmedMaintenance.expiresAt);
      } else {
        stopMaintenanceCountdown();
      }
    } catch (err) {
      if (generation === maintenanceLoadGeneration) {
        confirmedMaintenance = null;
        stopMaintenanceCountdown();
        updateMaintenanceButton();
      }
      AdminShared.debugError('Failed to load maintenance mode:', err);
    }
  }

  // Format time remaining
  function formatTimeRemaining(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) {
      return `${days}d ${hours % 24}h ${minutes % 60}m`;
    } else if (hours > 0) {
      return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  }

  // Start maintenance countdown
  function startMaintenanceCountdown(expiresAt) {
    stopMaintenanceCountdown(); // Clear any existing interval

    const countdownEl = document.getElementById('maintenanceCountdown');
    if (!countdownEl) {
      return;
    }

    function updateCountdown() {
      const now = new Date();
      const expires = new Date(expiresAt);
      const remaining = expires - now;

      if (remaining <= 0) {
        countdownEl.textContent = 'Maintenance mode has expired and will auto-disable shortly';
        countdownEl.style.background = '#fff3cd';
        countdownEl.style.color = '#856404';
        stopMaintenanceCountdown();
        updateMaintenanceButton();
        // Reload to reflect auto-disabled state
        setTimeout(() => loadMaintenanceMode(), 2000);
      } else {
        countdownEl.textContent = `Auto-disable in: ${formatTimeRemaining(remaining)}`;
        countdownEl.style.display = 'block';
      }
    }

    updateCountdown();
    maintenanceCountdownInterval = setInterval(updateCountdown, 1000);
  }

  // Stop maintenance countdown
  function stopMaintenanceCountdown() {
    if (maintenanceCountdownInterval) {
      clearInterval(maintenanceCountdownInterval);
      maintenanceCountdownInterval = null;
    }
    const countdownEl = document.getElementById('maintenanceCountdown');
    if (countdownEl) {
      countdownEl.style.display = 'none';
    }
  }

  function maintenanceDraft() {
    const durationValue = document.getElementById('maintenanceDuration').value;
    return {
      enabled: document.getElementById('maintenanceMode').checked,
      message: document.getElementById('maintenanceMessage').value,
      duration: durationValue ? Number(durationValue) : null,
    };
  }

  function maintenanceFormDirty(reviewed) {
    if (!reviewed) {
      return true;
    }
    const draft = maintenanceDraft();
    return (
      draft.enabled !== reviewed.enabled ||
      draft.message !== reviewed.message ||
      draft.duration !== reviewed.duration
    );
  }

  function currentMaintenanceReview(reviewed) {
    return (
      reviewed &&
      !(reviewed.enabled && reviewed.expiresAt && Date.parse(reviewed.expiresAt) <= Date.now())
    );
  }

  function validMaintenanceReceiptFields(current, data, message, newTimer) {
    return !(
      current.updatedAt === null ||
      current.enabled !== data.enabled ||
      current.message !== message ||
      current.duration !== data.duration ||
      (Object.hasOwn(data, 'retainExpiresAt') && current.expiresAt !== data.retainExpiresAt) ||
      (!data.enabled && current.expiresAt !== null) ||
      (newTimer &&
        Date.parse(current.expiresAt) - Date.parse(current.updatedAt) !== data.duration * 60000)
    );
  }

  function confirmedMaintenanceWrite(result, data) {
    const current = normalizeMaintenance(result?.maintenance);
    const message = data.message || "We're performing scheduled maintenance. We'll be back soon!";
    const newTimer =
      data.enabled && data.duration !== null && !Object.hasOwn(data, 'retainExpiresAt');
    if (
      result?.success !== true ||
      !current ||
      !validMaintenanceReceiptFields(current, data, message, newTimer)
    ) {
      throw new Error('Maintenance change could not be confirmed.');
    }
    return result;
  }

  // The action label follows the last confirmed record, never the unsaved form.
  function updateMaintenanceButton() {
    const btn = document.getElementById('quickToggleMaintenance');
    const text = document.getElementById('maintenanceStatusText');
    const hint = document.getElementById('maintenanceQuickHint');
    const reviewed = confirmedMaintenance;
    const usable = currentMaintenanceReview(reviewed);
    const dirty = maintenanceFormDirty(reviewed);
    const disabled = maintenanceBusy || !usable || !window.__CSRF_TOKEN__;
    ['maintenanceMode', 'maintenanceMessage', 'maintenanceDuration'].forEach(id => {
      document.getElementById(id).disabled = !usable;
    });
    document.getElementById('maintenanceMode').indeterminate = !usable;
    document.getElementById('saveMaintenanceMode').disabled = disabled;
    btn.disabled = disabled || dirty;
    if (!text) {
      // safeAction temporarily replaces the button markup while a request is pending.
      return;
    }
    if (usable) {
      btn.className = reviewed.enabled ? 'btn btn-danger' : 'btn btn-success';
      text.textContent = reviewed.enabled ? 'ON - Disable' : 'OFF - Enable';
    } else {
      btn.className = 'btn btn-secondary';
      text.textContent = 'Unavailable';
    }
    hint.textContent = usable
      ? 'Save or revert form changes to use the quick action.'
      : 'Current maintenance status is unavailable. Reload before saving.';
    hint.hidden = Boolean(usable && !dirty);
  }

  ['maintenanceMode', 'maintenanceMessage', 'maintenanceDuration'].forEach(id => {
    const control = document.getElementById(id);
    control.addEventListener('input', updateMaintenanceButton);
    control.addEventListener('change', updateMaintenanceButton);
  });

  function canStartQuickMaintenance(reviewed) {
    return !(
      maintenanceBusy ||
      !currentMaintenanceReview(reviewed) ||
      maintenanceFormDirty(reviewed) ||
      !window.__CSRF_TOKEN__
    );
  }

  function quickMaintenanceReviewChanged(reviewed) {
    return (
      reviewed !== confirmedMaintenance ||
      !currentMaintenanceReview(reviewed) ||
      maintenanceFormDirty(reviewed)
    );
  }

  // Quick toggle maintenance mode
  document.getElementById('quickToggleMaintenance').addEventListener('click', async () => {
    const reviewed = confirmedMaintenance;
    if (!canStartQuickMaintenance(reviewed)) {
      return;
    }
    const newState = !reviewed.enabled;
    maintenanceBusy = true;
    updateMaintenanceButton();
    try {
      const confirmed = await AdminShared.showConfirmModal({
        title: newState ? 'Enable Maintenance Mode?' : 'Disable Maintenance Mode?',
        message: newState
          ? `The site will be inaccessible to non-admin users. Timer: ${reviewed.duration ? `${reviewed.duration} minutes from save time` : 'manual disable'}.`
          : 'The site will become accessible to all users.',
        confirmText: newState ? 'Enable' : 'Disable',
        cancelText: 'Cancel',
        type: newState ? 'warning' : 'info',
      });

      if (!confirmed) {
        return;
      }
      if (quickMaintenanceReviewChanged(reviewed)) {
        AdminShared.showToast(
          'Maintenance settings changed. Review the current state first.',
          'error'
        );
        return;
      }

      const btn = document.getElementById('quickToggleMaintenance');
      try {
        btn.disabled = false; // The shared busy lock still disables the other action.
        await AdminShared.safeAction(
          btn,
          async () => {
            const data = {
              enabled: newState,
              message:
                reviewed.message || "We're performing scheduled maintenance. We'll be back soon!",
              duration: reviewed.duration,
              reviewedMaintenance: reviewed,
            };
            const result = await AdminShared.adminFetch('/api/admin/settings/maintenance', {
              method: 'PUT',
              body: data,
            });
            return confirmedMaintenanceWrite(result, data);
          },
          {
            loadingText: 'Updating...',
            successMessage: `Maintenance mode ${newState ? 'enabled' : 'disabled'}`,
            errorMessage: 'Failed to toggle maintenance mode',
          }
        );
      } catch {
        // safeAction shows the error; refresh the confirmed state rather than assuming it is unchanged.
      }
      await loadMaintenanceMode();
    } finally {
      maintenanceBusy = false;
      updateMaintenanceButton();
    }
  });

  function describeMaintenanceDeadline(value) {
    if (value === null) {
      return 'Manual disable';
    }
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) {
      return 'Unavailable';
    }
    const formatted = new Date(timestamp).toLocaleString('en-GB', {
      timeZone: 'UTC',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    return `${formatted} UTC`;
  }

  function maintenanceSaveConfirmation(reviewed, data) {
    const retain = reviewed.enabled && reviewed.duration === data.duration;
    const previousDeadline = describeMaintenanceDeadline(reviewed.expiresAt);
    const proposed = data.duration
      ? describeMaintenanceDeadline(new Date(Date.now() + data.duration * 60 * 1000).toISOString())
      : 'Manual disable';
    if (retain) {
      data.retainExpiresAt = reviewed.expiresAt;
    }
    let title = 'Enable Maintenance Mode?';
    let confirmText = 'Enable';
    let message = 'The site will be inaccessible to non-admin users.';
    if (retain) {
      title = 'Save Maintenance Settings?';
      confirmText = 'Save';
      message = `Existing end: ${previousDeadline}. This edit keeps the same deadline.`;
    } else if (reviewed.enabled) {
      title = 'Change Maintenance Timer?';
      confirmText = 'Change timer';
      message = `Current end: ${previousDeadline}. Proposed end: ${proposed}${data.duration ? ' (approximately, from save time)' : ''}.`;
    }
    return { title, message, confirmText, cancelText: 'Cancel', type: 'warning' };
  }

  // Save maintenance mode
  document.getElementById('saveMaintenanceMode').addEventListener('click', async () => {
    const reviewed = confirmedMaintenance;
    if (maintenanceBusy || !currentMaintenanceReview(reviewed) || !window.__CSRF_TOKEN__) {
      AdminShared.showToast('Maintenance settings are unavailable. Reload before saving.', 'error');
      return;
    }
    const draft = maintenanceDraft();
    const data = { ...draft, reviewedMaintenance: reviewed };
    maintenanceBusy = true;
    updateMaintenanceButton();
    try {
      if (
        data.enabled &&
        !(await AdminShared.showConfirmModal(maintenanceSaveConfirmation(reviewed, data)))
      ) {
        return;
      }
      const latestDraft = maintenanceDraft();
      if (
        reviewed !== confirmedMaintenance ||
        !currentMaintenanceReview(reviewed) ||
        Object.keys(draft).some(key => draft[key] !== latestDraft[key])
      ) {
        AdminShared.showToast(
          'Maintenance settings changed. Review the current state first.',
          'error'
        );
        return;
      }
      const saveBtn = document.getElementById('saveMaintenanceMode');
      saveBtn.disabled = false;
      try {
        await AdminShared.safeAction(
          saveBtn,
          async () => {
            const result = await AdminShared.adminFetch('/api/admin/settings/maintenance', {
              method: 'PUT',
              body: data,
            });
            return confirmedMaintenanceWrite(result, data);
          },
          {
            loadingText: 'Saving...',
            successMessage: 'Maintenance mode updated',
            errorMessage: 'Failed to update maintenance mode',
          }
        );
      } catch {
        // An unsuccessful reviewed save may have conflicted with another editor.
        // Preserve the typed draft and require a fresh review before any retry.
        confirmedMaintenance = null;
        stopMaintenanceCountdown();
        return;
      }
      await loadMaintenanceMode();
    } finally {
      maintenanceBusy = false;
      updateMaintenanceButton();
    }
  });

  // Load system info
  async function loadSystemInfo() {
    try {
      const info = await AdminShared.adminFetch('/api/admin/settings/system-info', {
        method: 'GET',
      });
      document.getElementById('systemVersion').textContent = info.version || 'Unavailable';
      document.getElementById('systemEnv').textContent = info.environment || 'Unavailable';
      document.getElementById('systemDB').textContent = info.database || 'Unavailable';
      document.getElementById('systemUptime').textContent = info.uptime || 'Unavailable';
    } catch (err) {
      AdminShared.debugError('Failed to load system info:', err);
      for (const id of ['systemVersion', 'systemEnv', 'systemDB', 'systemUptime']) {
        document.getElementById(id).textContent = 'Unavailable';
      }
    }
  }

  // Turn an audit entry's details object into plain "setting: value, other: value" text
  // (the raw JSON braces and quotes were hard to read).
  function describeAuditDetails(details) {
    if (!details) {
      return '';
    }
    if (typeof details !== 'object') {
      return String(details);
    }
    return Object.entries(details)
      .map(([key, value]) => {
        const label = key
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .replace(/[_-]+/g, ' ')
          .toLowerCase();
        const shown =
          value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
        return `${label}: ${shown}`;
      })
      .join(', ');
  }

  // Load audit logs
  async function loadAuditLogs() {
    try {
      const response = await AdminShared.adminFetch(
        '/api/admin/audit-logs?limit=20&targetType=features,settings,maintenance',
        { method: 'GET' }
      );
      const logs = response.logs || [];

      const container = document.getElementById('auditLogContainer');

      if (logs.length === 0) {
        container.innerHTML =
          '<div style="padding: 2rem; text-align: center; color: #566176;">No audit logs found</div>';
        return;
      }

      container.innerHTML = logs
        .map(log => {
          const date = new Date(log.timestamp || log.createdAt);
          const actionLabel = AdminShared.escapeHtml(
            String(log.action || '')
              .replace(/_/g, ' ')
              .toLowerCase()
          );
          const adminEmail = AdminShared.escapeHtml(log.adminEmail || 'Unknown');
          // log.details can contain admin-supplied free text (e.g. email
          // template subject, site tagline) — never inject it unescaped.
          const detailsPlain = describeAuditDetails(log.details);
          const detailsText = AdminShared.escapeHtml(
            detailsPlain.length > 140 ? `${detailsPlain.substring(0, 140)}…` : detailsPlain
          );
          return `
          <div style="padding: 0.75rem; border-bottom: 1px solid #eee; font-size: 0.9rem;">
            <div style="display: flex; justify-content: space-between; margin-bottom: 0.25rem;">
              <strong>${actionLabel}</strong>
              <span style="color: #566176;">${date.toLocaleString()}</span>
            </div>
            <div style="color: #666;">
              by ${adminEmail}
            </div>
            ${
              detailsText
                ? `<div style="color: #566176; font-size: 0.85rem; margin-top: 0.25rem;">
              ${detailsText}
            </div>`
                : ''
            }
          </div>
        `;
        })
        .join('');
    } catch (err) {
      AdminShared.debugError('Failed to load audit logs:', err);
      document.getElementById('auditLogContainer').innerHTML =
        '<div style="padding: 2rem; text-align: center; color: #c0392b;">Failed to load audit logs</div>';
    }
  }

  // Load database health
  async function loadDatabaseHealth() {
    try {
      const status = await AdminShared.adminFetch('/api/admin/db-status', { method: 'GET' });

      const statusEl = document.getElementById('dbConnectionStatus');
      const indicatorEl = document.getElementById('dbStatusIndicator');
      const backendEl = document.getElementById('dbBackendType');
      const lastOpEl = document.getElementById('dbLastOperation');

      // Check if all required elements exist
      if (!statusEl || !indicatorEl || !backendEl || !lastOpEl) {
        console.warn('Database health UI elements not found');
        return;
      }

      // A completed initialization alone does not establish a current connection.
      if (status.connected === true && status.state === 'completed') {
        statusEl.textContent = 'Connected';
        indicatorEl.style.background = '#27ae60';
      } else if (status.state === 'initializing') {
        statusEl.textContent = 'Initializing...';
        indicatorEl.style.background = '#f39c12';
      } else if (status.state === 'error') {
        statusEl.textContent = 'Error';
        indicatorEl.style.background = '#e74c3c';
      } else {
        statusEl.textContent = 'Disconnected';
        indicatorEl.style.background = '#e74c3c';
      }

      backendEl.textContent =
        status.engine === 'postgresql'
          ? 'PostgreSQL (compatibility adapter)'
          : status.dbType === 'mongodb'
            ? 'MongoDB (Primary)'
            : status.dbType === 'local'
              ? 'Local Files (Fallback)'
              : 'Unknown';

      const metrics = status.queryMetrics;
      if (metrics && metrics.totalQueries > 0) {
        const slowNote = metrics.slowQueries > 0 ? `, ${metrics.slowQueries} slow` : '';
        lastOpEl.textContent = `${metrics.totalQueries.toLocaleString()} queries — avg ${metrics.avgQueryTimeMs}ms${slowNote}`;
      } else {
        lastOpEl.textContent = 'No queries recorded yet this session';
      }
    } catch (err) {
      AdminShared.debugError('Failed to load database health:', err);
      const statusEl = document.getElementById('dbConnectionStatus');
      const indicatorEl = document.getElementById('dbStatusIndicator');
      const backendEl = document.getElementById('dbBackendType');
      const lastOpEl = document.getElementById('dbLastOperation');
      if (backendEl) {
        backendEl.textContent = 'Unavailable';
      }
      if (lastOpEl) {
        lastOpEl.textContent = 'Unavailable';
      }
      if (statusEl) {
        statusEl.textContent = 'Error checking status';
      }
      if (indicatorEl) {
        indicatorEl.style.background = '#e74c3c';
      }
    }
  }

  // Export settings
  document.getElementById('exportSettings').addEventListener('click', async () => {
    try {
      const settings = await AdminShared.adminFetch('/api/admin/settings/site', {
        method: 'GET',
      });
      const features = await AdminShared.adminFetch('/api/admin/settings/features', {
        method: 'GET',
      });
      const maintenance = await AdminShared.adminFetch('/api/admin/settings/maintenance', {
        method: 'GET',
      });

      const exportData = {
        exported: new Date().toISOString(),
        site: settings,
        features,
        maintenance,
      };

      const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const download = document.createElement('a');
      download.href = url;
      download.download = `ef-settings-${new Date().toISOString().split('T')[0]}.json`;
      download.click();
      URL.revokeObjectURL(url);

      AdminShared.showToast('Settings exported successfully', 'success');
    } catch (err) {
      AdminShared.debugError('Failed to export settings:', err);
      AdminShared.showToast('Failed to export settings', 'error');
    }
  });

  // Import settings
  document.getElementById('importSettings').addEventListener('click', () => {
    document.getElementById('importFileInput').click();
  });

  document.getElementById('importFileInput').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) {
      return;
    }

    try {
      const text = await file.text();
      const data = JSON.parse(text);

      const importsMaintenanceOn = Boolean(data.maintenance?.enabled);
      const confirmed = await AdminShared.showConfirmModal({
        title: 'Import Settings?',
        message: importsMaintenanceOn
          ? 'This will overwrite your current settings AND enable maintenance mode, taking the site offline for non-admins. Are you sure you want to continue?'
          : 'This will overwrite your current settings. Are you sure you want to continue?',
        confirmText: 'Import',
        cancelText: 'Cancel',
        type: 'warning',
      });

      if (!confirmed) {
        e.target.value = '';
        return;
      }

      // Import site settings
      if (data.site) {
        await AdminShared.adminFetch('/api/admin/settings/site', {
          method: 'PUT',
          body: data.site,
        });
      }

      // Import feature flags
      if (data.features) {
        await AdminShared.adminFetch('/api/admin/settings/features', {
          method: 'PUT',
          body: data.features,
        });
      }

      // Import maintenance settings — the confirmation above already warned
      // the admin explicitly if this would enable maintenance mode, so it's
      // safe to apply the imported value as-is (previously this silently
      // dropped the maintenance section whenever it was enabled, with no
      // indication to the admin that part of their import was skipped).
      if (data.maintenance) {
        await AdminShared.adminFetch('/api/admin/settings/maintenance', {
          method: 'PUT',
          body: data.maintenance,
        });
      }

      AdminShared.showToast('Settings imported successfully', 'success');

      // Reload all settings
      loadSiteConfig();
      loadFeatureFlags();
      loadMaintenanceMode();

      e.target.value = '';
    } catch (err) {
      AdminShared.debugError('Failed to import settings:', err);
      AdminShared.showToast(`Failed to import settings: ${err.message}`, 'error');
      e.target.value = '';
    }
  });

  // Initial load
  async function initializeSettings() {
    // The existing actions stay locked until a current review is available.
    updateMaintenanceButton();
    // Fetch CSRF token first
    await AdminShared.fetchCSRFToken();

    if (!window.__CSRF_TOKEN__) {
      // Every save button on this page stays permanently disabled without a
      // token — the admin needs to know why, not just see a greyed-out button.
      AdminShared.showToast(
        'Could not verify your session (CSRF token unavailable). Save buttons will stay disabled — try refreshing the page.',
        'error'
      );
    }

    // Initialize change listeners for feature flags
    initFeatureFlagChangeListeners();

    // Now load settings in parallel
    await Promise.all([
      loadSiteConfig(),
      loadFeatureFlags(),
      loadMaintenanceMode(),
      loadSystemInfo(),
      loadAuditLogs(),
      loadDatabaseHealth(),
    ]);
  }

  initializeSettings();

  // Refresh database health every 30 seconds
  setInterval(loadDatabaseHealth, 30000);

  // Local selected-data snapshots
  const createSnapshot = document.getElementById('createBackupBtn');
  const listSnapshots = document.getElementById('listBackupsBtn');
  const snapshotContainer = document.getElementById('backupsListContainer');
  const snapshotList = document.getElementById('backupsList');

  async function restoreSnapshot(filename, button) {
    try {
      if (
        !(await AdminShared.showConfirmModal({
          title: 'Replace selected test data?',
          message: `Replace all 21 selected collections in this isolated test database with "${filename}"?`,
          confirmText: 'Restore',
        }))
      ) {
        return;
      }
      button.disabled = true;
      await AdminShared.adminFetch('/api/admin/backup/restore', {
        method: 'POST',
        body: { filename, confirmedFilename: filename },
      });
      AdminShared.showToast('Selected collections restored', 'success');
      window.location.reload();
    } catch (error) {
      AdminShared.showToast(error.message || 'Could not restore snapshot', 'error');
    } finally {
      button.disabled = false;
    }
  }

  function snapshotRow(snapshot) {
    const row = document.createElement('li');
    const date = new Date(snapshot.createdAt).toLocaleString();
    const detail = document.createElement('span');
    detail.textContent = `${date} · ${(snapshot.size / 1024).toFixed(1)} KB`;
    row.append(detail);
    if (snapshot.restorable === true) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ef-cta btn btn-sm btn-secondary';
      button.textContent = 'Restore';
      button.setAttribute('aria-label', `Restore snapshot from ${date}`);
      button.addEventListener('click', () => restoreSnapshot(snapshot.filename, button));
      row.append(' ', button);
    } else {
      row.append(
        snapshot.legacy ? ' · Legacy (cannot verify)' : ' · Restore restricted to local tests'
      );
    }
    return row;
  }

  async function refreshSnapshots() {
    listSnapshots.disabled = true;
    snapshotList.replaceChildren();
    snapshotContainer.style.display = 'block';
    try {
      const { backups } = await AdminShared.adminFetch('/api/admin/backup/list', { method: 'GET' });
      if (!Array.isArray(backups)) {
        throw new Error('Could not load snapshots');
      }
      if (!backups.length) {
        snapshotList.textContent = 'No local snapshots yet';
        return;
      }
      const records = document.createElement('ul');
      records.append(...backups.map(snapshotRow));
      snapshotList.replaceChildren(records);
    } catch (error) {
      snapshotList.textContent = 'Snapshots unavailable';
      AdminShared.showToast(error.message || 'Could not load snapshots', 'error');
    } finally {
      listSnapshots.disabled = false;
    }
  }
  listSnapshots?.addEventListener('click', refreshSnapshots);
  createSnapshot?.addEventListener('click', async () => {
    try {
      if (
        !(await AdminShared.showConfirmModal({
          title: 'Create local snapshot',
          message: 'Save the 21 selected collections on this server?',
          confirmText: 'Create',
        }))
      ) {
        return;
      }
      createSnapshot.disabled = true;
      await AdminShared.adminFetch('/api/admin/backup/create', { method: 'POST' });
      AdminShared.showToast('Local snapshot saved', 'success');
      if (snapshotContainer.style.display !== 'none') {
        await refreshSnapshots();
      }
    } catch (error) {
      AdminShared.showToast(error.message || 'Could not save snapshot', 'error');
    } finally {
      createSnapshot.disabled = false;
    }
  });
})();

// ── Email Automation Settings ─────────────────────────────────────────────
(function () {
  const evidence = window.AdminSettingsEvidence;
  const emailAutoRetry = document.getElementById('retryEmailAutomation');
  const promptFields = {
    missingPackages: 'emailAutoMissingPackages',
    incompleteProfile: 'emailAutoIncompleteProfile',
    missingPhotos: 'emailAutoMissingPhotos',
    uncategorized: 'emailAutoUncategorized',
    packagesMissingPhotos: 'emailAutoPackagesMissingPhotos',
  };
  const emailFields = ['emailAutoEnabled', ...Object.values(promptFields), 'emailAutoCron'];
  let emailAutoLoaded = false;
  let emailAutoReading = false;
  let emailAutoBusy = false;
  let originalEmailAuto = {};
  let confirmedLastForceRunAt = null;

  function updateEmailAutoStatus(status, text) {
    const el = document.getElementById('emailAutomationStatus');
    const textEl = document.getElementById('emailAutomationStatusText');
    if (el && textEl) {
      el.style.display = status === 'hidden' ? 'none' : 'block';
      textEl.textContent = text || '';
      el.className = `feature-flags-status feature-flags-status-${status}`;
    }
  }
  function setEmailEditorEnabled(enabled) {
    for (const id of emailFields) {
      const control = document.getElementById(id);
      if (!control) {
        continue;
      }
      control.disabled = !enabled;
      if (control.type === 'checkbox') {
        control.indeterminate = !emailAutoLoaded;
      }
    }
    document.getElementById('emailAutoDryRun').disabled = !enabled || hasEmailAutoChanged();
  }
  function getEmailAutoValues() {
    return {
      enabled: document.getElementById('emailAutoEnabled')?.checked ?? false,
      cron: document.getElementById('emailAutoCron')?.value?.trim() ?? '',
      promptTypes: {
        missingPackages: document.getElementById('emailAutoMissingPackages')?.checked ?? true,
        incompleteProfile: document.getElementById('emailAutoIncompleteProfile')?.checked ?? true,
        missingPhotos: document.getElementById('emailAutoMissingPhotos')?.checked ?? true,
        uncategorized: document.getElementById('emailAutoUncategorized')?.checked ?? true,
        packagesMissingPhotos:
          document.getElementById('emailAutoPackagesMissingPhotos')?.checked ?? true,
      },
    };
  }
  function hasEmailAutoChanged() {
    return (
      emailAutoLoaded && JSON.stringify(getEmailAutoValues()) !== JSON.stringify(originalEmailAuto)
    );
  }
  function updateEmailAutoSaveBtn() {
    const btn = document.getElementById('saveEmailAutomation');
    if (btn) {
      btn.disabled = !(
        emailAutoLoaded &&
        !emailAutoBusy &&
        window.__CSRF_TOKEN__ &&
        Boolean(getEmailAutoValues().cron) &&
        hasEmailAutoChanged()
      );
    }
    const dry = document.getElementById('emailAutoDryRun');
    if (dry) {
      dry.disabled = !emailAutoLoaded || emailAutoBusy || hasEmailAutoChanged();
      dry.title = hasEmailAutoChanged() ? 'Save or revert changes before running current settings.' : '';
    }
    updateSendNowAvailability();
  }
  function hideUnconfirmedEmailEvidence() {
    ['emailAutoLastUpdated', 'emailAutoLastRun'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.style.display = 'none';
      }
    });
    const history = document.getElementById('emailAutoRunHistoryContainer');
    if (history) {
      history.textContent = 'Current email automation history unavailable.';
    }
  }
  function lockEmailReview(message, label = 'Retry') {
    emailAutoLoaded = false;
    setEmailEditorEnabled(false);
    updateEmailAutoSaveBtn();
    confirmedLastForceRunAt = null;
    updateSendNowAvailability();
    hideUnconfirmedEmailEvidence();
    updateEmailAutoStatus('error', message);
    evidence.showRetry(emailAutoRetry, true, label);
    document.dispatchEvent(new Event('settingsControlReady'));
  }
  async function readEmailAutoSettings() {
    const data = await AdminShared.adminFetch('/api/admin/settings/email-automation', {
      method: 'GET',
    });
    if (!evidence.validEmailRead(data)) {
      throw new Error('Email automation settings unavailable or invalid.');
    }
    return data;
  }
  function applyEmailAutoSettings(data) {
    document.getElementById('emailAutoEnabled').checked = data.enabled;
    for (const [key, id] of Object.entries(promptFields)) {
      document.getElementById(id).checked = data.promptTypes[key];
    }
    document.getElementById('emailAutoCron').value = data.cron;
    emailAutoLoaded = true;
    originalEmailAuto = getEmailAutoValues();
    confirmedLastForceRunAt = data.lastForceRunAt;
    const updatedAtEl = document.getElementById('emailAutoUpdatedTime');
    const updatedByEl = document.getElementById('emailAutoUpdatedBy');
    const lastUpdEl = document.getElementById('emailAutoLastUpdated');
    if (updatedAtEl && updatedByEl && lastUpdEl) {
      const valid =
        evidence.validInstant(data.updatedAt) &&
        typeof data.updatedBy === 'string' &&
        Boolean(data.updatedBy.trim());
      updatedAtEl.textContent = valid ? new Date(data.updatedAt).toLocaleString() : 'Unknown';
      updatedByEl.textContent = valid ? data.updatedBy : 'Unknown';
      lastUpdEl.style.display = 'block';
    }
    renderLastRun(data.lastRun);
    setEmailEditorEnabled(!emailAutoBusy);
    updateEmailAutoSaveBtn();
    updateSendNowAvailability();
    document.dispatchEvent(new Event('settingsControlReady'));
    document.dispatchEvent(new CustomEvent('emailAutoSettingsLoaded', { detail: data }));
  }
  async function loadEmailAutoSettings() {
    if (emailAutoReading || emailAutoBusy) {
      return;
    }
    emailAutoReading = true;
    emailAutoLoaded = false;
    evidence.showRetry(emailAutoRetry, false);
    updateEmailAutoStatus('loading', 'Loading…');
    setEmailEditorEnabled(false);
    updateEmailAutoSaveBtn();
    confirmedLastForceRunAt = null;
    updateSendNowAvailability();
    hideUnconfirmedEmailEvidence();
    try {
      applyEmailAutoSettings(await readEmailAutoSettings());
      updateEmailAutoStatus('hidden');
    } catch (err) {
      AdminShared.debugError('Failed to load email automation settings:', err);
      lockEmailReview('Email automation settings unavailable or invalid.');
    } finally {
      emailAutoReading = false;
    }
  }
  emailAutoRetry.addEventListener('click', loadEmailAutoSettings);

  function renderLastRunIndicators(lastRun) {
    const errorsEl = document.getElementById('emailAutoLastRunErrors');
    const errCountEl = document.getElementById('emailAutoLastRunErrorCount');
    if (errorsEl && errCountEl) {
      errCountEl.textContent = lastRun.errors ?? '—';
      errorsEl.style.display = lastRun.errors === 0 ? 'none' : '';
    }
    const cappedEl = document.getElementById('emailAutoLastRunCapped');
    if (cappedEl) {
      cappedEl.style.display = lastRun.cappedByLimit === true ? '' : 'none';
    }
  }

  function renderLastRun(lastRun) {
    const el = document.getElementById('emailAutoLastRun');
    if (!el) {
      return;
    }
    if (!lastRun || !evidence.validHistoryRow(lastRun)) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    const fields = {
      emailAutoLastRunTime: lastRun.finishedAt
        ? new Date(lastRun.finishedAt).toLocaleString()
        : 'Unknown',
      emailAutoLastRunScanned: lastRun.scanned ?? '—',
      emailAutoLastRunSent: lastRun.sent ?? '—',
      emailAutoLastRunSkipped: lastRun.skippedCadence ?? '—',
    };
    for (const [id, value] of Object.entries(fields)) {
      const control = document.getElementById(id);
      if (control) {
        control.textContent = value;
      }
    }
    renderLastRunIndicators(lastRun);
  }

  // Every existing visible prompt toggle participates in the same draft.
  emailFields.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('change', updateEmailAutoSaveBtn);
      if (el.type === 'text') {
        el.addEventListener('input', updateEmailAutoSaveBtn);
      }
    }
  });

  document.getElementById('saveEmailAutomation')?.addEventListener('click', async () => {
    const btn = document.getElementById('saveEmailAutomation');
    if (!emailAutoLoaded || emailAutoBusy || !btn || btn.disabled) {
      return;
    }
    const draft = getEmailAutoValues();
    emailAutoBusy = true;
    updateEmailAutoStatus('saving', 'Saving email automation…');
    try {
      await AdminShared.safeAction(
        btn,
        async () => {
          setEmailEditorEnabled(false);
          updateSendNowAvailability();
          const result = await AdminShared.adminFetch('/api/admin/settings/email-automation', {
            method: 'PUT',
            body: draft,
          });
          if (
            result?.success !== true ||
            !evidence.matchesEmailValues(result.actionPrompts, draft)
          ) {
            throw new Error('Email automation save not confirmed. Draft retained.');
          }
          // This existing PUT returns the proposed fields; only an exact current
          // GET can confirm what the admin editor should show as saved.
          const current = await readEmailAutoSettings();
          if (!evidence.matchesEmailValues(current, draft)) {
            throw new Error('Current email automation differs. Draft retained.');
          }
          applyEmailAutoSettings(current);
          updateEmailAutoStatus('saved', 'Email automation settings saved.');
          return result;
        },
        {
          loadingText: 'Saving...',
          successMessage: 'Email automation settings saved',
          errorMessage: 'Failed to save settings',
        }
      );
    } catch {
      lockEmailReview(
        'Save not confirmed. Draft retained; reload current settings to review.',
        'Reload current settings'
      );
    } finally {
      emailAutoBusy = false;
      setEmailEditorEnabled(emailAutoLoaded);
      updateEmailAutoSaveBtn();
      updateSendNowAvailability();
    }
  });

  function confirmedRunSummary(result, dryRun) {
    const summary = result?.summary;
    return result?.success === true &&
      summary &&
      summary.dryRun === dryRun &&
      summary.force === true &&
      ['scanned', 'sent', 'skippedCadence', 'errors'].every(
        key => Number.isSafeInteger(summary[key]) && summary[key] >= 0
      ) &&
      evidence.validInstant(summary.finishedAt)
      ? summary
      : null;
  }

  document.getElementById('emailAutoDryRun')?.addEventListener('click', async () => {
    const btn = document.getElementById('emailAutoDryRun');
    if (!emailAutoLoaded || emailAutoBusy || hasEmailAutoChanged() || !btn || btn.disabled) {
      return;
    }
    emailAutoBusy = true;
    try {
      await AdminShared.safeAction(
        btn,
        async () => {
          setEmailEditorEnabled(false);
          updateEmailAutoSaveBtn();
          updateSendNowAvailability();
          // Same existing dry-run endpoint and body. This does not send messages.
          const result = await AdminShared.adminFetch(
            '/api/admin/email-automation/action-prompts/run',
            { method: 'POST', body: { dryRun: true, force: true } }
          );
          const summary = confirmedRunSummary(result, true);
          if (!summary) {
            throw new Error('Dry run result unavailable.');
          }
          updateEmailAutoStatus(
            'saved',
            `Dry run: scanned ${summary.scanned}, would-send ${summary.sent}, skipped ${summary.skippedCadence}`
          );
          return result;
        },
        {
          loadingText: 'Running dry run…',
          successMessage: 'Dry run complete',
          errorMessage: 'Dry run failed',
        }
      );
    } catch {
      updateEmailAutoStatus('error', 'Dry run result unavailable.');
    } finally {
      emailAutoBusy = false;
      setEmailEditorEnabled(emailAutoLoaded);
      updateEmailAutoSaveBtn();
      updateSendNowAvailability();
    }
  });

  // Mirror the existing server cooldown only when a current known read exists.
  const FORCE_RUN_COOLDOWN_MS = 24 * 60 * 60 * 1000;
  let sendNowCooldownTimer = null;
  function formatRemaining(ms) {
    const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  }
  function updateSendNowAvailability() {
    const btn = document.getElementById('emailAutoSendNow');
    if (!btn) {
      return;
    }
    if (sendNowCooldownTimer) {
      clearInterval(sendNowCooldownTimer);
      sendNowCooldownTimer = null;
    }
    const tick = () => {
      if (!emailAutoLoaded || emailAutoBusy || hasEmailAutoChanged()) {
        btn.disabled = true;
        btn.textContent = 'Send Now…';
        btn.title = hasEmailAutoChanged()
          ? 'Save or revert changes before running current settings.'
          : 'Current email automation status unavailable or busy.';
        return;
      }
      const lastMs = confirmedLastForceRunAt ? Date.parse(confirmedLastForceRunAt) : NaN;
      const remaining = Number.isFinite(lastMs) ? FORCE_RUN_COOLDOWN_MS - (Date.now() - lastMs) : 0;
      if (remaining > 0) {
        btn.disabled = true;
        btn.textContent = `Send Now… (available in ${formatRemaining(remaining)})`;
        btn.title = 'Send Now sends immediately and is rate-limited to once per 24h.';
      } else {
        btn.disabled = false;
        btn.textContent = 'Send Now…';
        btn.title = '';
        if (sendNowCooldownTimer) {
          clearInterval(sendNowCooldownTimer);
          sendNowCooldownTimer = null;
        }
      }
    };
    tick();
    if (emailAutoLoaded && !emailAutoBusy && !hasEmailAutoChanged() && confirmedLastForceRunAt) {
      sendNowCooldownTimer = setInterval(tick, 60 * 1000);
    }
  }
  document.getElementById('emailAutoSendNow')?.addEventListener('click', async () => {
    const btn = document.getElementById('emailAutoSendNow');
    if (!emailAutoLoaded || emailAutoBusy || hasEmailAutoChanged() || !btn || btn.disabled) {
      return;
    }
    const reviewed = originalEmailAuto;
    const reviewedForceRun = confirmedLastForceRunAt;
    if (
      !(await AdminShared.showConfirmModal({
        title: 'Send action-prompt emails now?',
        message:
          "This will immediately send reminder emails to every eligible trade business with outstanding actions — including trade businesses who haven't been emailed before (their usual 24h first-send delay is skipped). This action cannot be undone, and Send Now can only be used once every 24 hours.",
        confirmText: 'Yes, Send Now',
        type: 'danger',
      }))
    ) {
      return;
    }
    if (
      !emailAutoLoaded ||
      emailAutoBusy ||
      hasEmailAutoChanged() ||
      btn.disabled ||
      reviewed !== originalEmailAuto ||
      reviewedForceRun !== confirmedLastForceRunAt
    ) {
      return;
    }
    emailAutoBusy = true;
    try {
      await AdminShared.safeAction(
        btn,
        async () => {
          setEmailEditorEnabled(false);
          updateEmailAutoSaveBtn();
          updateSendNowAvailability();
          const result = await AdminShared.adminFetch(
            '/api/admin/email-automation/action-prompts/run',
            { method: 'POST', body: { dryRun: false, confirm: true, force: true } }
          );
          const summary = confirmedRunSummary(result, false);
          if (!summary) {
            throw new Error('Email run result not confirmed.');
          }
          const current = await readEmailAutoSettings();
          if (current.lastForceRunAt !== summary.finishedAt) {
            throw new Error('Email run cooldown not confirmed.');
          }
          applyEmailAutoSettings(current);
          updateEmailAutoStatus(
            'saved',
            `Run complete: scanned ${summary.scanned}, sent ${summary.sent}, errors ${summary.errors}`
          );
          return result;
        },
        {
          loadingText: 'Sending…',
          successMessage: 'Email run complete',
          errorMessage: 'Email run failed',
        }
      );
    } catch {
      // Never infer a failed send or fresh cooldown from an ambiguous response.
      lockEmailReview(
        'Email run outcome not confirmed. Review current settings before any further action.',
        'Reload current settings'
      );
    } finally {
      emailAutoBusy = false;
      setEmailEditorEnabled(emailAutoLoaded);
      updateEmailAutoSaveBtn();
      updateSendNowAvailability();
    }
  });
  loadEmailAutoSettings();

  // Surface whether the recurring cron job is actually alive. Previously
  // there was no way to tell from this page whether the scheduler had ever
  // fired — a dead/crashed scheduler looked identical to a healthy one that
  // just hadn't hit its next run yet. This reuses the existing background-job
  // telemetry endpoint (also used by the admin-debug page) rather than
  // building a second monitoring system.
  async function loadSchedulerHealth() {
    const el = document.getElementById('emailAutoSchedulerHealth');
    if (!el) {
      return;
    }
    try {
      const data = await AdminShared.adminFetch('/api/admin/background-jobs?limit=1', {
        method: 'GET',
      });
      const job = (data.jobs || []).find(j => j.key === 'action-prompts');
      if (!job) {
        el.style.display = 'none';
        return;
      }

      const styles = {
        healthy: { bg: '#f0fdf4', color: '#166534', label: '● Scheduler running' },
        warning: { bg: '#fffbeb', color: '#92400e', label: '● Scheduler needs attention' },
        overdue: { bg: '#fffbeb', color: '#92400e', label: '● Scheduler overdue' },
        failed: { bg: '#fef2f2', color: '#991b1b', label: '● Scheduler failed' },
      };
      const style = styles[job.health] || {
        bg: '#f8fafc',
        color: '#475569',
        label: `● Scheduler: ${job.health || 'unknown'}`,
      };

      el.style.display = 'block';
      el.style.background = style.bg;
      el.style.color = style.color;
      const nextRunText = job.nextRun
        ? `next run ${new Date(job.nextRun).toLocaleString()}`
        : 'no next run scheduled';
      el.innerHTML = `<strong>${AdminShared.escapeHtml(style.label)}</strong> — cron "${AdminShared.escapeHtml(job.schedule || '?')}", ${AdminShared.escapeHtml(nextRunText)}`;
    } catch (err) {
      AdminShared.debugError('Failed to load scheduler health:', err);
      el.style.display = 'block';
      el.style.background = '#f8fafc';
      el.style.color = '#64748b';
      el.textContent = 'Could not check scheduler status.';
    }
  }
  loadSchedulerHealth();
})();

// ── Run History ───────────────────────────────────────────────────────────
(function () {
  const evidence = window.AdminSettingsEvidence;
  function renderRunHistory(runHistory) {
    const container = document.getElementById('emailAutoRunHistoryContainer');
    if (!container) {
      return;
    }

    if (!Array.isArray(runHistory) || !runHistory.every(evidence.validHistoryRow)) {
      container.textContent = 'Current email automation history unavailable.';
      return;
    }
    if (runHistory.length === 0) {
      container.innerHTML =
        '<p style="color:#566176;font-size:0.875rem;">No runs recorded yet. History is populated after each real (non-dry-run) send.</p>';
      return;
    }

    const rows = runHistory
      .map(r => {
        const dt = r.finishedAt ? AdminShared.escapeHtml(new Date(r.finishedAt).toLocaleString()) : 'Unknown';
        const errStyle = r.errors > 0 ? 'color:#dc2626;font-weight:600;' : 'color:#047857;';
        const cappedBadge = r.cappedByLimit
          ? '<span style="display:inline-block;padding:0.1rem 0.4rem;border-radius:9999px;background:#fef3c7;color:#92400e;font-size:0.7rem;font-weight:600;">CAPPED</span>'
          : '';
        // trigger distinguishes an automatic cron-fired run from a manual
        // "Send Now" click — without this an admin can't tell whether the
        // scheduler has ever actually fired on its own.
        const trigger = evidence.historyTrigger(r.trigger);
        const triggerBadge = `<span style="display:inline-block;padding:0.1rem 0.5rem;border-radius:9999px;background:${trigger.background};color:${trigger.colour};font-size:0.7rem;font-weight:600;">${trigger.label}</span>`;
        return `<tr>
          <td style="padding:0.4rem 0.5rem;font-size:0.8rem;white-space:nowrap;">${dt}</td>
          <td style="padding:0.4rem 0.5rem;">${triggerBadge}</td>
          <td style="padding:0.4rem 0.5rem;text-align:right;">${r.scanned ?? '-'}</td>
          <td style="padding:0.4rem 0.5rem;text-align:right;font-weight:600;color:#047857;">${r.sent ?? '-'}</td>
          <td style="padding:0.4rem 0.5rem;text-align:right;">${r.skippedCadence ?? '-'}</td>
          <td style="padding:0.4rem 0.5rem;text-align:right;${errStyle}">${r.errors ?? '-'}</td>
          <td style="padding:0.4rem 0.5rem;text-align:right;">${cappedBadge}</td>
        </tr>`;
      })
      .join('');

    container.innerHTML = `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;">
          <thead>
            <tr style="background:#f8fafc;border-bottom:2px solid #e2e8f0;">
              <th style="padding:0.4rem 0.5rem;text-align:left;font-weight:600;">Finished At</th>
              <th style="padding:0.4rem 0.5rem;text-align:left;font-weight:600;">Trigger</th>
              <th style="padding:0.4rem 0.5rem;text-align:right;font-weight:600;">Scanned</th>
              <th style="padding:0.4rem 0.5rem;text-align:right;font-weight:600;">Sent</th>
              <th style="padding:0.4rem 0.5rem;text-align:right;font-weight:600;">Skipped</th>
              <th style="padding:0.4rem 0.5rem;text-align:right;font-weight:600;">Errors</th>
              <th style="padding:0.4rem 0.5rem;text-align:right;font-weight:600;"></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  // Hook into email-automation settings load — re-use the event when settings are loaded
  // by patching after the existing IIFE sets up. We listen for a custom event dispatched
  // after loadEmailAutoSettings completes.
  document.addEventListener('emailAutoSettingsLoaded', e => {
    renderRunHistory(e.detail?.runHistory);
  });
})();

// ── Email Preview Tool ────────────────────────────────────────────────────
(function () {
  let currentPreviewUserId = null;

  function setPreviewStatus(msg, type) {
    const el = document.getElementById('emailPreviewStatus');
    if (!el) {
      return;
    }
    if (!msg) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.cssText = `display:block;padding:0.5rem 0.75rem;border-radius:6px;font-size:0.875rem;background:${type === 'error' ? '#fee2e2' : '#f0fdf4'};color:${type === 'error' ? '#991b1b' : '#166534'};border:1px solid ${type === 'error' ? '#fca5a5' : '#bbf7d0'};`;
    el.textContent = msg;
  }

  document.getElementById('emailPreviewBtn')?.addEventListener('click', async () => {
    const input = document.getElementById('emailPreviewSupplierInput')?.value?.trim();
    if (!input) {
      setPreviewStatus('Please enter a supplier user ID or email address.', 'error');
      return;
    }
    setPreviewStatus('Loading preview…', 'info');
    document.getElementById('emailPreviewResult').style.display = 'none';
    document.getElementById('emailPreviewSendToAdminBtn').style.display = 'none';

    try {
      const data = await AdminShared.adminFetch(
        '/api/admin/email-automation/action-prompts/preview',
        {
          method: 'POST',
          body: { supplierUserId: input },
        }
      );

      currentPreviewUserId = input;

      const toEl = document.getElementById('emailPreviewTo');
      const subEl = document.getElementById('emailPreviewSubject');
      const iframeEl = document.getElementById('emailPreviewIframe');
      const eligEl = document.getElementById('emailPreviewEligibility');
      const resultEl = document.getElementById('emailPreviewResult');

      if (toEl) {
        toEl.textContent = data.to || '?';
      }
      if (subEl) {
        subEl.textContent = data.subject || '?';
      }

      if (eligEl) {
        const eligibility = data.eligibility || {};
        const items = [
          `Global enabled: ${eligibility.globalEnabled ? '✓' : '✗'}`,
          `Verified: ${eligibility.userVerified ? '✓' : '✗'}`,
          `Prefs enabled: ${eligibility.userPrefsEnabled ? '✓' : '✗'}`,
          `Has outstanding actions: ${eligibility.hasOutstandingActions ? '✓' : '✗'}`,
          `Would send now: ${eligibility.wouldSendNow ? '✓' : '✗'}`,
        ].join(' &nbsp;|&nbsp; ');
        eligEl.innerHTML = `<strong>Eligibility:</strong> ${items}`;
        eligEl.style.display = 'block';
      }

      if (iframeEl && data.html) {
        iframeEl.srcdoc = data.html;
      }

      if (resultEl) {
        resultEl.style.display = 'block';
      }
      document.getElementById('emailPreviewSendToAdminBtn').style.display = '';
      setPreviewStatus('', null);
    } catch (err) {
      setPreviewStatus(`Preview failed: ${err.message || 'Unknown error'}`, 'error');
    }
  });

  // Send preview to admin
  document.getElementById('emailPreviewSendToAdminBtn')?.addEventListener('click', async () => {
    const input =
      currentPreviewUserId || document.getElementById('emailPreviewSupplierInput')?.value?.trim();
    if (!input) {
      return;
    }

    if (
      !(await AdminShared.showConfirmModal({
        title: 'Send preview email to your admin address?',
        message:
          'This will send the action-prompt preview email to your admin email address. The supplier will NOT receive anything.',
        confirmText: 'Yes, Send Preview',
      }))
    ) {
      return;
    }

    const btn = document.getElementById('emailPreviewSendToAdminBtn');
    await AdminShared.safeAction(
      btn,
      async () => {
        const result = await AdminShared.adminFetch(
          '/api/admin/email-automation/action-prompts/send-preview-to-admin',
          { method: 'POST', body: { supplierUserId: input, confirm: true } }
        );
        setPreviewStatus(`Preview sent to ${result.sentTo || 'your email'}`, 'success');
        return result;
      },
      {
        loadingText: 'Sending…',
        successMessage: 'Preview email sent to your admin address',
        errorMessage: 'Failed to send preview',
      }
    );
  });
})();
