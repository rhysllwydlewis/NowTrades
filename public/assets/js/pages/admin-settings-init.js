(function () {
  // Load site configuration
  async function loadSiteConfig() {
    try {
      const config = await AdminShared.adminFetch('/api/admin/settings/site', { method: 'GET' });
      document.getElementById('siteName').value = config.name || '';
      document.getElementById('siteTagline').value = config.tagline || '';
      document.getElementById('contactEmail').value = config.contactEmail || '';
      document.getElementById('supportEmail').value = config.supportEmail || '';
    } catch (err) {
      AdminShared.debugError('Failed to load site config:', err);
    }
  }

  // Save site configuration with email validation
  document.getElementById('siteConfigForm').addEventListener('submit', async e => {
    e.preventDefault();

    const contactEmail = document.getElementById('contactEmail').value.trim();
    const supportEmail = document.getElementById('supportEmail').value.trim();

    // Email validation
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
      contactEmail: contactEmail,
      supportEmail: supportEmail,
    };

    const submitBtn = e.target.querySelector('button[type="submit"]');
    await AdminShared.safeAction(
      submitBtn,
      async () => {
        return await AdminShared.adminFetch('/api/admin/settings/site', {
          method: 'PUT',
          body: data,
        });
      },
      {
        loadingText: 'Saving...',
        successMessage: 'Site configuration saved',
        errorMessage: 'Failed to save configuration',
      }
    );
  });

  // Constants
  const STATUS_HIDE_DELAY_MS = 3000;

  // State management for feature flags
  let featureFlagsLoaded = false;
  let originalFeatureFlags = {};
  let isSavingFeatureFlags = false;
  const LOCKED_ON_FEATURE_IDS = new Set([
    'featureRegistration',
    'featureSupplierApply',
    'featureReviews',
    'featurePhotoUploads',
    'featureSupportTickets',
  ]);

  // Update feature flags status UI
  function updateFeatureFlagsStatus(status, text) {
    const statusEl = document.getElementById('featureFlagsStatus');
    const statusTextEl = document.getElementById('featureFlagsStatusText');

    if (statusEl && statusTextEl) {
      statusEl.style.display = status === 'hidden' ? 'none' : 'block';
      statusTextEl.textContent = text || '';

      // Update colors based on status
      statusEl.className = `feature-flags-status feature-flags-status-${status}`;
    }
  }

  // Enable or disable feature flag checkboxes
  function setFeatureFlagsEnabled(enabled) {
    const checkboxes = [
      'featureRegistration',
      'featureSupplierApply',
      'featureReviews',
      'featurePhotoUploads',
      'featureSupportTickets',
      'featurePexelsCollage',
      'featureRequirePackageApproval',
      'featureRequirePublicCalendarApproval',
      'featureMarketplaceAvailability',
      'featureQuoteBooking',
      'featureBookingPayments',
    ];

    checkboxes.forEach(id => {
      const checkbox = document.getElementById(id);
      if (checkbox) {
        if (LOCKED_ON_FEATURE_IDS.has(id)) {
          checkbox.checked = true;
          checkbox.disabled = true;
          checkbox.setAttribute('aria-disabled', 'true');
        } else {
          checkbox.disabled = !enabled;
        }
      }
    });
  }

  // Check if feature flags have been modified (dirty state)
  function hasFeatureFlagsChanged() {
    if (!featureFlagsLoaded) {
      return false;
    }

    // Safely get checkbox values with null checks
    const getCheckboxValue = id => {
      const el = document.getElementById(id);
      return el ? el.checked : false;
    };

    const current = {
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

    return JSON.stringify(current) !== JSON.stringify(originalFeatureFlags);
  }

  // Update save button state based on conditions
  function updateSaveButtonState() {
    const saveBtn = document.getElementById('saveFeatureFlags');
    if (!saveBtn) {
      return;
    }

    // Enable only if:
    // 1. Flags are loaded
    // 2. CSRF token is available
    // 3. User has made changes
    // 4. Not currently saving
    const canSave =
      featureFlagsLoaded &&
      window.__CSRF_TOKEN__ &&
      hasFeatureFlagsChanged() &&
      !isSavingFeatureFlags;

    saveBtn.disabled = !canSave;
  }

  // Load feature flags
  async function loadFeatureFlags() {
    try {
      updateFeatureFlagsStatus('loading', 'Loading feature flags...');
      setFeatureFlagsEnabled(false);
      featureFlagsLoaded = false;

      const flags = await AdminShared.adminFetch('/api/admin/settings/features', {
        method: 'GET',
      });

      // Store original values
      originalFeatureFlags = {
        registration: true,
        supplierApplications: true,
        reviews: true,
        photoUploads: true,
        supportTickets: true,
        pexelsCollage: flags.pexelsCollage === true,
        requirePackageApproval: flags.requirePackageApproval === true,
        requirePublicCalendarApproval: flags.requirePublicCalendarApproval === true,
        marketplaceAvailability: flags.marketplaceAvailability === true,
        quoteBooking: flags.quoteBooking === true,
        bookingPayments: flags.bookingPayments === true,
      };

      // Set checkbox values with null checks
      const setCheckboxValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) {
          el.checked = value;
        }
      };

      setCheckboxValue('featureRegistration', originalFeatureFlags.registration);
      setCheckboxValue('featureSupplierApply', originalFeatureFlags.supplierApplications);
      setCheckboxValue('featureReviews', originalFeatureFlags.reviews);
      setCheckboxValue('featurePhotoUploads', originalFeatureFlags.photoUploads);
      setCheckboxValue('featureSupportTickets', originalFeatureFlags.supportTickets);
      setCheckboxValue('featurePexelsCollage', originalFeatureFlags.pexelsCollage);
      setCheckboxValue(
        'featureRequirePackageApproval',
        originalFeatureFlags.requirePackageApproval
      );
      setCheckboxValue(
        'featureRequirePublicCalendarApproval',
        originalFeatureFlags.requirePublicCalendarApproval
      );
      setCheckboxValue(
        'featureMarketplaceAvailability',
        originalFeatureFlags.marketplaceAvailability
      );
      setCheckboxValue('featureQuoteBooking', originalFeatureFlags.quoteBooking);
      setCheckboxValue('featureBookingPayments', originalFeatureFlags.bookingPayments);

      // Display last updated info
      const updatedTimeEl = document.getElementById('featureUpdatedTime');
      const updatedByEl = document.getElementById('featureUpdatedBy');
      const lastUpdatedEl = document.getElementById('featureFlagsLastUpdated');

      if (updatedTimeEl && updatedByEl && lastUpdatedEl) {
        if (flags.updatedAt && flags.updatedBy) {
          const updatedDate = new Date(flags.updatedAt);
          updatedTimeEl.textContent = updatedDate.toLocaleString();
          updatedByEl.textContent = flags.updatedBy;
          lastUpdatedEl.style.display = 'block';
        } else {
          updatedTimeEl.textContent = 'unknown';
          updatedByEl.textContent = 'unknown';
          lastUpdatedEl.style.display = 'block';
        }
      }

      updateFeatureFlagsStatus('hidden');
      setFeatureFlagsEnabled(true);
      featureFlagsLoaded = true;

      // Update save button state
      updateSaveButtonState();

      // Update Pexels test section visibility
      updatePexelsTestSection();
    } catch (err) {
      AdminShared.debugError('Failed to load feature flags:', err);
      updateFeatureFlagsStatus('error', 'Error loading feature flags');
      setFeatureFlagsEnabled(false);
      featureFlagsLoaded = false;
    }
  }

  // Add change listeners to all feature flag checkboxes
  function initFeatureFlagChangeListeners() {
    const checkboxIds = [
      'featureRegistration',
      'featureSupplierApply',
      'featureReviews',
      'featurePhotoUploads',
      'featureSupportTickets',
      'featurePexelsCollage',
      'featureRequirePackageApproval',
      'featureRequirePublicCalendarApproval',
      'featureMarketplaceAvailability',
      'featureQuoteBooking',
      'featureBookingPayments',
    ];

    checkboxIds.forEach(id => {
      const checkbox = document.getElementById(id);
      if (checkbox) {
        checkbox.addEventListener('change', updateSaveButtonState);
      }
    });
  }

  // Save feature flags with confirmation for critical toggles
  document.getElementById('saveFeatureFlags').addEventListener('click', async () => {
    // Prevent double-submit
    if (isSavingFeatureFlags) {
      return;
    }

    // Helper to safely get checkbox value
    const getCheckboxValue = id => {
      const el = document.getElementById(id);
      return el ? el.checked : false;
    };

    const registrationChecked = true;
    const reviewsChecked = true;

    // Confirmation dialog for disabling critical features
    if (!registrationChecked || !reviewsChecked) {
      const disabledFeatures = [];
      if (!registrationChecked) {
        disabledFeatures.push('User Registration');
      }
      if (!reviewsChecked) {
        disabledFeatures.push('Package Reviews');
      }

      const confirmMessage = `You are about to disable: ${disabledFeatures.join(', ')}.\n\nThis will prevent users from using these features.\n\nAre you sure you want to continue?`;

      const confirmed = await AdminShared.showConfirmModal({
        title: 'Disable Critical Features?',
        message: confirmMessage,
        confirmText: 'Yes, Disable',
        cancelText: 'Cancel',
        type: 'warning',
      });

      if (!confirmed) {
        return;
      }
    }

    const saveBtn = document.getElementById('saveFeatureFlags');
    if (!saveBtn) {
      AdminShared.showToast('Save button not found', 'error');
      return;
    }

    const data = {
      registration: registrationChecked,
      supplierApplications: true,
      reviews: reviewsChecked,
      photoUploads: true,
      supportTickets: true,
      pexelsCollage: getCheckboxValue('featurePexelsCollage'),
      requirePackageApproval: getCheckboxValue('featureRequirePackageApproval'),
      requirePublicCalendarApproval: getCheckboxValue('featureRequirePublicCalendarApproval'),
      marketplaceAvailability: getCheckboxValue('featureMarketplaceAvailability'),
      quoteBooking: getCheckboxValue('featureQuoteBooking'),
      bookingPayments: getCheckboxValue('featureBookingPayments'),
    };

    // Set saving state
    isSavingFeatureFlags = true;
    setFeatureFlagsEnabled(false);
    updateFeatureFlagsStatus('saving', 'Saving feature flags...');
    // Note: Don't call updateSaveButtonState() here - it disables the button before safeAction(),
    // causing safeAction to exit early without making API calls due to race condition

    // Create a hard 15-second timeout wrapper to guarantee operation completes
    let timeoutId;
    const hardTimeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error('Operation timed out after 15 seconds'));
      }, 15000); // 15 second hard timeout
    });

    try {
      // Race the save operation against the hard timeout
      await Promise.race([
        (async () => {
          await AdminShared.safeAction(
            saveBtn,
            async () => {
              // Use new adminFetchWithTimeout with 10 second timeout and 2 retries
              const result = await AdminShared.adminFetchWithTimeout(
                '/api/admin/settings/features',
                {
                  method: 'PUT',
                  body: data,
                  timeout: 10000, // 10 second timeout
                  retries: 2, // Retry up to 2 times
                }
              );

              // safeAction will show success toast, we add status message
              updateFeatureFlagsStatus('saved', 'Feature flags saved successfully');
              setTimeout(() => updateFeatureFlagsStatus('hidden'), STATUS_HIDE_DELAY_MS);

              // Re-fetch flags from server (single source of truth)
              await loadFeatureFlags();
              return result;
            },
            {
              loadingText: 'Saving...',
              successMessage: 'Feature flags updated',
              errorMessage: 'Failed to save feature flags',
            }
          );
        })(),
        hardTimeoutPromise,
      ]);

      // Clear timeout on success
      clearTimeout(timeoutId);
    } catch (error) {
      // Clear timeout on error
      clearTimeout(timeoutId);

      // safeAction already showed error toast and restored button state
      // Show detailed error message with status and response
      let errorDetail = 'Error saving feature flags';

      if (error.message.includes('timed out')) {
        errorDetail = error.message.includes('15 seconds')
          ? 'Request timed out after 15 seconds. Database may be slow or unavailable.'
          : 'Request timed out after 10 seconds. Database may be slow or unavailable.';
        AdminShared.showToast(errorDetail, 'error');
      } else if (error.status === 504) {
        errorDetail = 'Gateway timeout. Please try again in a moment.';
      } else if (error.message) {
        errorDetail += `: ${error.message}`;
      }

      updateFeatureFlagsStatus('error', errorDetail);

      // Keep user's current toggles (don't revert)
      AdminShared.debugError('Feature flags save error:', error);
    } finally {
      // Always reset state and re-enable checkboxes - GUARANTEED to execute
      isSavingFeatureFlags = false;
      setFeatureFlagsEnabled(true);
      updateSaveButtonState();
    }
  });

  // Show/hide Pexels test section based on feature flag
  function updatePexelsTestSection() {
    const pexelsCheckbox = document.getElementById('featurePexelsCollage');
    const testSection = document.getElementById('pexelsTestSection');

    if (pexelsCheckbox && testSection) {
      testSection.style.display = pexelsCheckbox.checked ? 'block' : 'none';
    }
  }

  // Add listener to Pexels checkbox
  const pexelsCheckbox = document.getElementById('featurePexelsCollage');
  if (pexelsCheckbox) {
    pexelsCheckbox.addEventListener('change', updatePexelsTestSection);
  }

  // Test Pexels Connection button
  document.getElementById('testPexelsBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('testPexelsBtn');
    const resultDiv = document.getElementById('pexelsTestResult');

    if (!btn || !resultDiv) {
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
      btn.disabled = false;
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
  let emailAutoLoaded = false;
  let originalEmailAuto = {};

  const STATUS_HIDE_MS = 3000;

  function updateEmailAutoStatus(status, text) {
    const el = document.getElementById('emailAutomationStatus');
    const textEl = document.getElementById('emailAutomationStatusText');
    if (el && textEl) {
      el.style.display = status === 'hidden' ? 'none' : 'block';
      textEl.textContent = text || '';
      el.className = `feature-flags-status feature-flags-status-${status}`;
    }
  }

  function getEmailAutoValues() {
    return {
      enabled: document.getElementById('emailAutoEnabled')?.checked ?? false,
      cron: document.getElementById('emailAutoCron')?.value?.trim() || '0 9 * * *',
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
    if (!emailAutoLoaded) {
      return false;
    }
    const current = getEmailAutoValues();
    return JSON.stringify(current) !== JSON.stringify(originalEmailAuto);
  }

  function updateEmailAutoSaveBtn() {
    const btn = document.getElementById('saveEmailAutomation');
    if (btn) {
      btn.disabled = !(emailAutoLoaded && window.__CSRF_TOKEN__ && hasEmailAutoChanged());
    }
  }

  async function loadEmailAutoSettings() {
    updateEmailAutoStatus('loading', 'Loading...');
    emailAutoLoaded = false;
    try {
      const data = await AdminShared.adminFetch('/api/admin/settings/email-automation', {
        method: 'GET',
      });

      const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) {
          el.checked = val;
        }
      };
      const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) {
          el.value = val || '';
        }
      };

      setVal('emailAutoEnabled', data.enabled);
      setVal('emailAutoMissingPackages', data.promptTypes?.missingPackages !== false);
      setVal('emailAutoIncompleteProfile', data.promptTypes?.incompleteProfile !== false);
      setVal('emailAutoMissingPhotos', data.promptTypes?.missingPhotos !== false);
      setVal('emailAutoUncategorized', data.promptTypes?.uncategorized !== false);
      setVal('emailAutoPackagesMissingPhotos', data.promptTypes?.packagesMissingPhotos !== false);
      setTxt('emailAutoCron', data.cron || '0 9 * * *');

      originalEmailAuto = getEmailAutoValues();
      emailAutoLoaded = true;

      const updatedAtEl = document.getElementById('emailAutoUpdatedTime');
      const updatedByEl = document.getElementById('emailAutoUpdatedBy');
      const lastUpdEl = document.getElementById('emailAutoLastUpdated');
      if (updatedAtEl && updatedByEl && lastUpdEl && data.updatedAt && data.updatedBy) {
        updatedAtEl.textContent = new Date(data.updatedAt).toLocaleString();
        updatedByEl.textContent = data.updatedBy;
        lastUpdEl.style.display = 'block';
      }

      // Populate last-run status chip
      renderLastRun(data.lastRun);
      updateSendNowAvailability(data.lastForceRunAt);

      updateEmailAutoStatus('hidden');
      updateEmailAutoSaveBtn();

      // Notify other IIFEs that settings have been loaded (for run history, etc.)
      document.dispatchEvent(new CustomEvent('emailAutoSettingsLoaded', { detail: data }));
    } catch (err) {
      AdminShared.debugError('Failed to load email automation settings:', err);
      updateEmailAutoStatus('error', 'Error loading settings');
    }
  }

  function renderLastRun(lastRun) {
    const el = document.getElementById('emailAutoLastRun');
    if (!el || !lastRun) {
      return;
    }
    el.style.display = 'block';
    const timeEl = document.getElementById('emailAutoLastRunTime');
    const scannedEl = document.getElementById('emailAutoLastRunScanned');
    const sentEl = document.getElementById('emailAutoLastRunSent');
    const skippedEl = document.getElementById('emailAutoLastRunSkipped');
    const errorsEl = document.getElementById('emailAutoLastRunErrors');
    const errCountEl = document.getElementById('emailAutoLastRunErrorCount');
    const cappedEl = document.getElementById('emailAutoLastRunCapped');
    if (timeEl) {
      timeEl.textContent = lastRun.finishedAt ? new Date(lastRun.finishedAt).toLocaleString() : '?';
    }
    if (scannedEl) {
      scannedEl.textContent = lastRun.scanned ?? '-';
    }
    if (sentEl) {
      sentEl.textContent = lastRun.sent ?? '-';
    }
    if (skippedEl) {
      skippedEl.textContent = lastRun.skippedCadence ?? '-';
    }
    if (errorsEl && errCountEl) {
      if (lastRun.errors > 0) {
        errCountEl.textContent = lastRun.errors;
        errorsEl.style.display = '';
      } else {
        errorsEl.style.display = 'none';
      }
    }
    if (cappedEl) {
      cappedEl.style.display = lastRun.cappedByLimit ? '' : 'none';
    }
  }

  // Change listeners
  [
    'emailAutoEnabled',
    'emailAutoMissingPackages',
    'emailAutoIncompleteProfile',
    'emailAutoMissingPhotos',
    'emailAutoCron',
  ].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('change', updateEmailAutoSaveBtn);
    }
    if (el && el.type === 'text') {
      el.addEventListener('input', updateEmailAutoSaveBtn);
    }
  });

  // Save button
  document.getElementById('saveEmailAutomation')?.addEventListener('click', async () => {
    const btn = document.getElementById('saveEmailAutomation');
    if (!btn || btn.disabled) {
      return;
    }

    const data = getEmailAutoValues();
    await AdminShared.safeAction(
      btn,
      async () => {
        const result = await AdminShared.adminFetch('/api/admin/settings/email-automation', {
          method: 'PUT',
          body: data,
        });
        updateEmailAutoStatus('saved', 'Saved');
        setTimeout(() => updateEmailAutoStatus('hidden'), STATUS_HIDE_MS);
        await loadEmailAutoSettings();
        return result;
      },
      {
        loadingText: 'Saving...',
        successMessage: 'Email automation settings saved',
        errorMessage: 'Failed to save settings',
      }
    );
  });

  // Dry Run button
  document.getElementById('emailAutoDryRun')?.addEventListener('click', async () => {
    const btn = document.getElementById('emailAutoDryRun');
    if (!btn) {
      return;
    }
    await AdminShared.safeAction(
      btn,
      async () => {
        // force:true so this preview matches exactly what "Send Now" would do
        // (including first-time suppliers who'd otherwise show 0 here despite
        // being sent to for real) — dry runs never persist state or hit
        // Postmark, and are exempt from the force cooldown, so this is safe.
        const result = await AdminShared.adminFetch(
          '/api/admin/email-automation/action-prompts/run',
          { method: 'POST', body: { dryRun: true, force: true } }
        );
        const summary = result.summary || {};
        updateEmailAutoStatus(
          'saved',
          `Dry run: scanned ${summary.scanned ?? 0}, would-send ${summary.sent ?? 0}, skipped ${summary.skippedCadence ?? 0}`
        );
        setTimeout(() => updateEmailAutoStatus('hidden'), 6000);
        return result;
      },
      {
        loadingText: 'Running dry run…',
        successMessage: 'Dry run complete',
        errorMessage: 'Dry run failed',
      }
    );
  });

  // Client-side mirror of the server's cooldown (routes/admin.js
  // FORCE_RUN_COOLDOWN_MS) — the server is the source of truth and rejects
  // the request with 429 if this drifts, but disabling the button locally
  // avoids a pointless round-trip for the common case.
  const FORCE_RUN_COOLDOWN_MS = 24 * 60 * 60 * 1000;
  let sendNowCooldownTimer = null;

  function formatRemaining(ms) {
    const totalMinutes = Math.max(1, Math.ceil(ms / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  }

  function updateSendNowAvailability(lastForceRunAt) {
    const btn = document.getElementById('emailAutoSendNow');
    if (!btn) {
      return;
    }
    if (sendNowCooldownTimer) {
      clearInterval(sendNowCooldownTimer);
      sendNowCooldownTimer = null;
    }
    const tick = () => {
      const lastMs = lastForceRunAt ? Date.parse(lastForceRunAt) : NaN;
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
    if (lastForceRunAt) {
      sendNowCooldownTimer = setInterval(tick, 60 * 1000);
    }
  }

  // Use the shared body-mounted, focus-managed confirmation. Keeping it
  // inside a transformed Settings card pinned it to the card, not the viewport.
  document.getElementById('emailAutoSendNow')?.addEventListener('click', async () => {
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
    const btn = document.getElementById('emailAutoSendNow');
    try {
      await AdminShared.safeAction(
        btn,
        async () => {
          const result = await AdminShared.adminFetch(
            '/api/admin/email-automation/action-prompts/run',
            { method: 'POST', body: { dryRun: false, confirm: true, force: true } }
          );
          const summary = result.summary || {};
          updateEmailAutoStatus(
            'saved',
            `Run complete: scanned ${summary.scanned ?? 0}, sent ${summary.sent ?? 0}, errors ${summary.errors ?? 0}`
          );
          setTimeout(() => updateEmailAutoStatus('hidden'), 6000);
          await loadEmailAutoSettings();
          return result;
        },
        {
          loadingText: 'Sending…',
          successMessage: 'Email run complete',
          errorMessage: 'Email run failed',
        }
      );
    } catch {
      // safeAction already surfaced a toast — refresh so a stale local
      // cooldown state (e.g. a 429 because another admin just used Send
      // Now) is reflected on the button immediately.
      await loadEmailAutoSettings().catch(() => null);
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
  function renderRunHistory(runHistory) {
    const container = document.getElementById('emailAutoRunHistoryContainer');
    if (!container) {
      return;
    }

    if (!runHistory || runHistory.length === 0) {
      container.innerHTML =
        '<p style="color:#566176;font-size:0.875rem;">No runs recorded yet. History is populated after each real (non-dry-run) send.</p>';
      return;
    }

    const rows = runHistory
      .map(r => {
        const dt = r.finishedAt ? new Date(r.finishedAt).toLocaleString() : '?';
        const errStyle = r.errors > 0 ? 'color:#dc2626;font-weight:600;' : 'color:#047857;';
        const cappedBadge = r.cappedByLimit
          ? '<span style="display:inline-block;padding:0.1rem 0.4rem;border-radius:9999px;background:#fef3c7;color:#92400e;font-size:0.7rem;font-weight:600;">CAPPED</span>'
          : '';
        // trigger distinguishes an automatic cron-fired run from a manual
        // "Send Now" click — without this an admin can't tell whether the
        // scheduler has ever actually fired on its own.
        const isManual = r.trigger === 'manual';
        const triggerBadge = isManual
          ? '<span style="display:inline-block;padding:0.1rem 0.5rem;border-radius:9999px;background:#e0e7ff;color:#3730a3;font-size:0.7rem;font-weight:600;">MANUAL</span>'
          : '<span style="display:inline-block;padding:0.1rem 0.5rem;border-radius:9999px;background:#dcfce7;color:#166534;font-size:0.7rem;font-weight:600;">SCHEDULED</span>';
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
