/**
 * Admin Campaigns Page — Automated Recurring Newsletter panel
 *
 * Reads/writes settings.newsletterAutomation via GET/PUT
 * /api/admin/campaigns/automation, consumed by
 * services/newsletterCadenceScheduler.js. Isolated from
 * admin-campaigns-init.js's manual composer/send flow — separate config,
 * separate save action.
 */

'use strict';
(function () {
  let enabledEl,
    cadenceEl,
    dayOfWeekWrapEl,
    dayOfWeekEl,
    dayOfMonthWrapEl,
    dayOfMonthEl,
    audienceEl,
    subjectEl,
    titleEl,
    bodyHtmlEl,
    ctaTextEl,
    ctaUrlEl,
    saveBtn,
    retryBtn,
    statusEl,
    lastSentEl;
  let lastKnownEnabled = null;

  function setStatus(msg, type) {
    if (!statusEl) {
      return;
    }
    statusEl.textContent = msg;
    statusEl.style.color = type === 'error' ? '#ef4444' : '#10b981';
  }

  function updateCadenceFieldVisibility() {
    const isWeekly = cadenceEl.value === 'weekly';
    dayOfWeekWrapEl.style.display = isWeekly ? '' : 'none';
    dayOfMonthWrapEl.style.display = isWeekly ? 'none' : '';
  }

  function populate(automation, { updateProgress = true } = {}) {
    lastKnownEnabled = automation?.enabled === true;
    enabledEl.checked = lastKnownEnabled;
    enabledEl.indeterminate = false;
    if (!automation) {
      if (updateProgress) {
        lastSentEl.textContent = 'No automated run recorded yet.';
      }
      return;
    }
    if (automation.cadence) {
      cadenceEl.value = automation.cadence;
    }
    if (automation.dayOfWeek !== undefined && automation.dayOfWeek !== null) {
      dayOfWeekEl.value = String(automation.dayOfWeek);
    }
    if (automation.dayOfMonth !== undefined && automation.dayOfMonth !== null) {
      dayOfMonthEl.value = String(automation.dayOfMonth);
    }
    if (automation.audience) {
      audienceEl.value = automation.audience;
    }
    subjectEl.value = automation.subject || '';
    titleEl.value = automation.title || '';
    bodyHtmlEl.value = automation.bodyHtml || '';
    ctaTextEl.value = automation.ctaText || '';
    ctaUrlEl.value = automation.ctaUrl || '';
    updateCadenceFieldVisibility();

    if (!updateProgress) {
      return;
    }

    if (automation.lastRunAt) {
      const stats = automation.lastRunStats || {};
      lastSentEl.textContent = `Last run ${new Date(automation.lastRunAt).toLocaleString()} — ${stats.accepted || 0} accepted by provider, ${stats.queued || 0} queued, ${stats.suppressed || 0} suppressed, ${stats.outbox || 0} outbox, ${stats.failed || 0} failed, ${stats.unknown || 0} unconfirmed.${stats.pending ? ` ${stats.pending} pending.` : ''}${stats.claimed ? ` ${stats.claimed} unconfirmed dispatches will not be automatically resent.` : ''}${stats.outboxUnavailable ? ` Outbox metadata unavailable for ${stats.outboxUnavailable}.` : ''}`;
    } else if (automation.lastSentAt) {
      lastSentEl.textContent = `Previous run ${new Date(automation.lastSentAt).toLocaleString()} — delivery evidence unavailable.`;
    } else {
      lastSentEl.textContent = 'No automated run recorded yet.';
    }
  }

  async function loadAutomation() {
    enabledEl.disabled = true;
    enabledEl.indeterminate = true;
    saveBtn.disabled = true;
    retryBtn.disabled = true;
    try {
      const result = await window.AdminShared.api('/api/admin/campaigns/automation', 'GET');
      if (
        result?.ok !== true ||
        !Object.hasOwn(result, 'automation') ||
        (result.automation !== null &&
          (typeof result.automation !== 'object' ||
            Array.isArray(result.automation) ||
            !Object.hasOwn(result.automation, 'enabled') ||
            typeof result.automation.enabled !== 'boolean'))
      ) {
        throw new Error('Automation settings unavailable.');
      }
      populate(result.automation);
      if (result.progressUnavailable) {
        lastSentEl.textContent += ' Current campaign progress unavailable.';
      } else if (result.latestRun) {
        const run = result.latestRun;
        lastSentEl.textContent = `Latest run ${run.id}: ${run.accepted} accepted, ${run.pending} pending, ${run.unknown} unconfirmed, ${run.suppressed} suppressed, ${run.failed} failed, ${run.queued} queued, ${run.outbox} outbox. Unconfirmed dispatches are not automatically resent.`;
      }
      if (Array.isArray(result.priorIncompleteRuns) && result.priorIncompleteRuns.length) {
        lastSentEl.textContent += ` Earlier unfinished runs: ${result.priorIncompleteRuns.map(run => `${run.id} (${run.pending} pending, ${run.unknown} unconfirmed)`).join('; ')}.`;
      }
      enabledEl.disabled = false;
      saveBtn.disabled = false;
      retryBtn.hidden = true;
      retryBtn.style.display = 'none';
      setStatus('', 'success');
    } catch {
      setStatus('Could not load automation settings. Current schedule unknown.', 'error');
      retryBtn.hidden = false;
      retryBtn.style.display = '';
      retryBtn.disabled = false;
    }
  }

  async function saveAutomation() {
    saveBtn.disabled = true;
    setStatus('Saving…', 'success');
    try {
      const payload = {
        enabled: enabledEl.checked,
        cadence: cadenceEl.value,
        dayOfWeek: Number(dayOfWeekEl.value),
        dayOfMonth: Number(dayOfMonthEl.value),
        audience: audienceEl.value,
        subject: subjectEl.value.trim(),
        title: titleEl.value.trim(),
        bodyHtml: bodyHtmlEl.value,
        ctaText: ctaTextEl.value.trim(),
        ctaUrl: ctaUrlEl.value.trim(),
      };
      const result = await window.AdminShared.api(
        '/api/admin/campaigns/automation',
        'PUT',
        payload
      );
      if (result?.ok !== true || result?.automation?.enabled !== payload.enabled) {
        throw new Error('Automation settings were not confirmed.');
      }
      // Saving configuration does not return new journal evidence. Keep the
      // last loaded current and prior unfinished progress visible.
      populate(result.automation, { updateProgress: false });
      setStatus('✓ Automation settings saved', 'success');
    } catch (err) {
      enabledEl.checked = lastKnownEnabled === true;
      const msg = err && err.message ? err.message : 'Failed to save automation settings.';
      setStatus(
        `${msg} Last confirmed schedule: ${lastKnownEnabled ? 'enabled' : 'paused'}. Reload to confirm current status.`,
        'error'
      );
    } finally {
      saveBtn.disabled = false;
    }
  }

  // The automation settings sit on the Campaigns tab; they load when the tab is first opened.
  let started = false;

  function start() {
    if (started) {
      return;
    }
    started = true;
    enabledEl = document.getElementById('automationEnabled');
    cadenceEl = document.getElementById('automationCadence');
    dayOfWeekWrapEl = document.getElementById('automationDayOfWeekWrap');
    dayOfWeekEl = document.getElementById('automationDayOfWeek');
    dayOfMonthWrapEl = document.getElementById('automationDayOfMonthWrap');
    dayOfMonthEl = document.getElementById('automationDayOfMonth');
    audienceEl = document.getElementById('automationAudience');
    subjectEl = document.getElementById('automationSubject');
    titleEl = document.getElementById('automationTitle');
    bodyHtmlEl = document.getElementById('automationBodyHtml');
    ctaTextEl = document.getElementById('automationCtaText');
    ctaUrlEl = document.getElementById('automationCtaUrl');
    saveBtn = document.getElementById('automationSaveBtn');
    retryBtn = document.getElementById('automationRetryBtn');
    statusEl = document.getElementById('automationStatus');
    lastSentEl = document.getElementById('automationLastSent');

    if (!saveBtn) {
      return;
    }

    saveBtn.disabled = true;
    enabledEl.disabled = true;
    enabledEl.indeterminate = true;
    cadenceEl.addEventListener('change', updateCadenceFieldVisibility);
    saveBtn.addEventListener('click', saveAutomation);
    retryBtn.addEventListener('click', async () => {
      await loadAutomation();
      if (!enabledEl.disabled) {
        enabledEl.focus();
      }
    });

    if (window.__CSRF_TOKEN__) {
      loadAutomation();
    } else {
      window.AdminShared.fetchCSRFToken().then(loadAutomation).catch(loadAutomation);
    }
  }

  window.AdminCampaignAutomation = { start };
})();
