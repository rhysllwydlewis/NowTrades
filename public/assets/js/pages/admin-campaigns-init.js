/**
 * Admin Campaigns Page — Initializer
 *
 * Wires up the campaign editor on /admin-campaigns:
 *   - Live debounced preview via POST /api/admin/campaigns/preview
 *   - Test send     via POST /api/admin/campaigns/test
 *   - Campaign send via POST /api/admin/campaigns/send
 *
 * All API calls go through AdminShared.api() so CSRF tokens and auth
 * headers are handled consistently with every other admin page.
 */

'use strict';
(function () {
  // ── DOM refs ──────────────────────────────────────────────────────────────
  let subjectEl,
    titleEl,
    messageEl,
    introEl,
    bodyTextEl,
    featureListEl,
    bannerUrlEl,
    secondaryNoteEl,
    ctaTextEl,
    ctaUrlEl;
  let testEmailEl, testBtn, sendBtn, audienceEl;
  let newBtn = null,
    runReferenceEl = null;
  let activeRun = null;
  const RUN_KEY = 'nowtrades-campaign-recovery-v1';
  let previewFrame = null,
    previewLoading = null,
    previewStatus = null,
    refreshBtn = null,
    statusEl = null;
  let previewSequence = 0;
  let previewTimer = null;
  let recipientBannerText = null,
    subjectCharCounter = null,
    audienceCountEl = null;
  let previewDesktopBtn = null,
    previewMobileBtn = null;

  // ── Collect current editor values ─────────────────────────────────────────
  function getEditorValues() {
    return {
      templateName: 'marketing',
      subject: subjectEl ? subjectEl.value.trim() : '',
      title: titleEl ? titleEl.value.trim() : '',
      bodyHtml: messageEl ? messageEl.value : '',
      intro: introEl ? introEl.value.trim() : '',
      bodyText: bodyTextEl ? bodyTextEl.value : '',
      featureList: featureListEl ? featureListEl.value : '',
      bannerUrl: bannerUrlEl ? bannerUrlEl.value.trim() : '',
      secondaryNote: secondaryNoteEl ? secondaryNoteEl.value.trim() : '',
      ctaText: ctaTextEl ? ctaTextEl.value.trim() : '',
      ctaUrl: ctaUrlEl ? ctaUrlEl.value.trim() : '',
    };
  }

  // ── Live preview ──────────────────────────────────────────────────────────
  function setPreviewState(state) {
    const current = state === 'current';
    const pending = state === 'pending';
    if (previewFrame) {
      previewFrame.classList.toggle('loaded', current);
      previewFrame.inert = !current;
      previewFrame.setAttribute('aria-hidden', String(!current));
    }
    if (previewLoading) {
      previewLoading.classList.toggle('hidden', current);
      const spinner = previewLoading.querySelector('.campaigns-preview-loading-spinner');
      const label = previewLoading.querySelector('[data-preview-message]');
      if (spinner) {
        spinner.style.display = pending ? '' : 'none';
      }
      if (label) {
        label.textContent = pending ? 'Rendering preview…' : 'Preview unavailable';
      }
    }
    if (previewStatus) {
      previewStatus.textContent = current
        ? 'Preview matches the current draft.'
        : pending
          ? 'Updating preview…'
          : 'Preview unavailable. Refresh to retry.';
    }
  }

  function queuePreview() {
    // Invalidate in-flight receipts immediately, not at the end of the debounce.
    previewSequence++;
    clearTimeout(previewTimer);
    setPreviewState('pending');
    previewTimer = setTimeout(refreshPreview, 400);
  }

  async function refreshPreview() {
    clearTimeout(previewTimer);
    const sequence = ++previewSequence;
    const values = getEditorValues();
    const draft = JSON.stringify(values);
    setPreviewState('pending');
    try {
      const data = await AdminShared.api('/api/admin/campaigns/preview', 'POST', values);
      if (sequence !== previewSequence) {
        return;
      }
      if (draft !== JSON.stringify(getEditorValues())) {
        queuePreview();
        return;
      }
      if (data?.ok !== true || typeof data?.html !== 'string' || !data.html.trim()) {
        throw new Error('Preview not confirmed');
      }
      const doc = previewFrame.contentDocument || previewFrame.contentWindow.document;
      doc.open();
      doc.write(data.html);
      doc.close();
      setPreviewState('current');
    } catch {
      if (sequence === previewSequence) {
        if (draft !== JSON.stringify(getEditorValues())) {
          queuePreview();
        } else {
          setPreviewState('unavailable');
        }
      }
    }
  }

  // ── Recipient banner ──────────────────────────────────────────────────────
  async function loadRecipientCount() {
    if (!recipientBannerText) {
      return;
    }
    try {
      const data = await AdminShared.api('/api/admin/campaigns/recipient-count', 'GET');
      if (data && typeof data.total === 'number') {
        recipientBannerText.textContent = `${data.total.toLocaleString()} opted-in recipient${data.total !== 1 ? 's' : ''} across all audiences`;
      }
    } catch (_err) {
      recipientBannerText.textContent = 'Recipient count unavailable';
    }
  }

  // Update the per-audience count helper text below the audience dropdown
  async function updateAudienceCount() {
    if (!audienceCountEl || !audienceEl) {
      return;
    }
    const audience = audienceEl.value;
    audienceCountEl.className = 'campaigns-help-text';
    audienceCountEl.textContent = 'Counting…';
    try {
      // The backend /recipient-count endpoint counts "both"; for individual
      // audiences we pass the param as a query string if the route supports it,
      // otherwise we display the top-level count as an approximation.
      const data = await AdminShared.api(
        `/api/admin/campaigns/recipient-count?audience=${encodeURIComponent(audience)}`,
        'GET'
      );
      const total = data && typeof data.total === 'number' ? data.total : null;
      if (total === null) {
        audienceCountEl.textContent = '';
      } else if (total === 0) {
        audienceCountEl.className = 'campaigns-help-text campaigns-count--zero';
        audienceCountEl.textContent = 'No recipients in this audience.';
      } else {
        audienceCountEl.textContent = `${total.toLocaleString()} recipient${total !== 1 ? 's' : ''} in this audience`;
      }
    } catch {
      audienceCountEl.textContent = '';
    }
  }

  // ── CTA URL validation ─────────────────────────────────────────────────────
  function validateCtaUrl() {
    if (!ctaUrlEl) {
      return true;
    }
    const url = ctaUrlEl.value.trim();
    const text = ctaTextEl ? ctaTextEl.value.trim() : '';
    if (url && !/^https?:\/\//i.test(url)) {
      ctaUrlEl.classList.add('campaigns-input--error');
      return false;
    }
    if (url && !text) {
      // URL without text — flag the text field
      ctaUrlEl.classList.remove('campaigns-input--error');
      return false;
    }
    ctaUrlEl.classList.remove('campaigns-input--error');
    return true;
  }

  // ── Status helpers ────────────────────────────────────────────────────────
  function setStatus(msg, type) {
    if (!statusEl) {
      return;
    }
    const icon = type === 'success' ? '✓ ' : type === 'error' ? '✕ ' : '';
    statusEl.textContent = icon + msg;
    statusEl.className = `campaigns-status campaigns-status--${type}`;
    // Scroll status into view smoothly so it's visible even on smaller screens
    statusEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function clearStatus() {
    if (!statusEl) {
      return;
    }
    statusEl.textContent = '';
    statusEl.className = 'campaigns-status';
  }

  // ── Subject character counter ─────────────────────────────────────────────
  function updateCharCounter() {
    if (!subjectEl || !subjectCharCounter) {
      return;
    }
    const len = subjectEl.value.length;
    const max = parseInt(subjectEl.getAttribute('maxlength') || '200', 10);
    subjectCharCounter.textContent = `${len} / ${max}`;
    subjectCharCounter.className = 'campaigns-char-counter';
    if (len >= max) {
      subjectCharCounter.classList.add('campaigns-char-counter--danger');
    } else if (len >= max * 0.85) {
      subjectCharCounter.classList.add('campaigns-char-counter--warn');
    }
  }

  // ── Test send ─────────────────────────────────────────────────────────────
  async function handleTestSend() {
    const to = testEmailEl ? testEmailEl.value.trim() : '';
    if (!to) {
      setStatus('Please enter a test email address.', 'error');
      return;
    }

    // Basic client-side email format check
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      setStatus('Please enter a valid email address.', 'error');
      return;
    }

    const values = getEditorValues();
    if (!values.subject) {
      setStatus('Please enter a subject line before sending a test.', 'error');
      return;
    }

    testBtn.disabled = true;
    testBtn.textContent = 'Sending…';
    clearStatus();

    try {
      const result = await AdminShared.api('/api/admin/campaigns/test', 'POST', {
        to,
        ...values,
      });
      setStatus(
        result.message || 'Test outcome unconfirmed.',
        result.outcome === 'accepted' ? 'success' : 'error'
      );
    } catch (err) {
      const msg = err && err.message ? err.message : 'Test send failed. Please try again.';
      setStatus(msg, 'error');
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = 'Send test';
    }
  }

  // ── Campaign send ─────────────────────────────────────────────────────────
  function setActiveRun(run) {
    // Storage failure must not turn a recoverable request into a new send.
    activeRun = run;
    if (run) {
      sessionStorage.setItem(RUN_KEY, JSON.stringify({ id: run.id, resume: true }));
    } else {
      sessionStorage.removeItem(RUN_KEY);
    }
    sendBtn.textContent = run ? 'Resume campaign' : 'Send campaign';
    newBtn.hidden = !run;
    runReferenceEl.value = run?.id || '';
    runReferenceEl.readOnly = Boolean(run);
  }

  function showRunReceipt(result, id) {
    const counters = [
      'total',
      'accepted',
      'delivered',
      'queued',
      'suppressed',
      'outbox',
      'failed',
      'unknown',
      'outboxUnavailable',
      'sent',
      'pending',
      'claimed',
      'skipped',
    ];
    const validCounters =
      result && counters.every(key => Number.isSafeInteger(result[key]) && result[key] >= 0);
    if (
      !validCounters ||
      result.id !== `manual:${id}` ||
      result.total !==
        result.accepted +
          result.queued +
          result.suppressed +
          result.outbox +
          result.failed +
          result.unknown +
          result.pending ||
      result.sent !== result.accepted ||
      result.skipped !== result.total - result.accepted ||
      result.delivered > result.accepted ||
      result.claimed > result.unknown ||
      result.outboxUnavailable > result.total ||
      result.complete !== (result.pending === 0 && result.claimed === 0) ||
      result.ok !== (result.complete && result.accepted === result.total)
    ) {
      throw new Error('Campaign receipt unconfirmed.');
    }
    setStatus(
      `${result.message || 'Campaign outcome unconfirmed.'} Reference: ${id}.`,
      result.ok ? 'success' : 'error'
    );
    if (result.complete && result.unknown === 0) {
      setActiveRun(null);
      runReferenceEl.value = id;
      newBtn.hidden = false;
    }
  }

  async function handleCampaignSend() {
    if (sendBtn.disabled) {
      return;
    }
    sendBtn.disabled = true;
    newBtn.disabled = true;
    try {
      let run = activeRun;
      const suppliedReference = runReferenceEl.value.trim();
      if (!run && suppliedReference) {
        run = { id: suppliedReference, resume: true };
      }
      const values = getEditorValues();
      const audience = audienceEl.value;
      if (!run && !values.subject) {
        setStatus('Please enter a subject line before sending.', 'error');
        return;
      }
      if (!run && !values.title && !values.bodyHtml) {
        setStatus('Please enter a title or message before sending.', 'error');
        return;
      }
      const confirmed = await AdminShared.showConfirmModal({
        title: run ? 'Resume the original campaign?' : 'Send campaign — are you sure?',
        message: run
          ? 'Only pending recipients from the original campaign can be processed. Unconfirmed dispatches are not resent. Current editor changes are not included.'
          : `Subject: "${values.subject}"\nAudience: ${audienceEl.options[audienceEl.selectedIndex].text}\n\nThis will send to opted-in recipients. This action cannot be undone.`,
        confirmText: run ? 'Resume campaign' : 'Send campaign',
        cancelText: 'Cancel',
        type: 'danger',
      });
      if (!confirmed) {
        return;
      }
      if (!run) {
        run = { id: crypto.randomUUID(), payload: { audience, ...values } };
      }
      setActiveRun(run);
      sendBtn.textContent = 'Processing…';
      clearStatus();
      const result = await AdminShared.api('/api/admin/campaigns/send', 'POST', {
        operationId: run.id,
        ...(run.resume ? { resume: true } : run.payload),
      });
      showRunReceipt(result, run.id);
    } catch (err) {
      const msg = err?.message || 'Campaign outcome unconfirmed.';
      setStatus(`${msg}${activeRun ? ` Resume reference: ${activeRun.id}.` : ''}`, 'error');
    } finally {
      sendBtn.disabled = false;
      newBtn.disabled = false;
      sendBtn.textContent =
        activeRun || runReferenceEl.value.trim() ? 'Resume campaign' : 'Send campaign';
    }
  }

  async function recoverRun() {
    sendBtn.disabled = true;
    newBtn.disabled = true;
    try {
      const saved = sessionStorage.getItem(RUN_KEY);
      if (saved) {
        setActiveRun(JSON.parse(saved));
        const id = activeRun.id;
        const result = await AdminShared.api(
          `/api/admin/campaigns/runs/${encodeURIComponent(id)}`,
          'GET'
        );
        if (activeRun?.id === id) {
          showRunReceipt(result, id);
        }
      }
    } catch {
      if (activeRun) {
        setStatus(`Campaign receipt unavailable. Resume reference: ${activeRun.id}.`, 'error');
      }
    } finally {
      sendBtn.disabled = false;
      newBtn.disabled = false;
      sendBtn.textContent =
        activeRun || runReferenceEl.value.trim() ? 'Resume campaign' : 'Send campaign';
    }
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  // The campaign builder is the Campaigns tab of the Email Centre; it starts when the tab is first opened.
  let started = false;

  function start() {
    if (started) {
      return;
    }
    started = true;
    subjectEl = document.getElementById('campaignSubject');
    titleEl = document.getElementById('campaignTitle');
    messageEl = document.getElementById('campaignMessage');
    introEl = document.getElementById('campaignIntro');
    bodyTextEl = document.getElementById('campaignBodyText');
    featureListEl = document.getElementById('campaignFeatureList');
    bannerUrlEl = document.getElementById('campaignBannerUrl');
    secondaryNoteEl = document.getElementById('campaignSecondaryNote');
    ctaTextEl = document.getElementById('campaignCtaText');
    ctaUrlEl = document.getElementById('campaignCtaUrl');
    testEmailEl = document.getElementById('campaignTestEmail');
    testBtn = document.getElementById('campaignTestBtn');
    sendBtn = document.getElementById('campaignSendBtn');
    newBtn = document.getElementById('campaignNewBtn');
    runReferenceEl = document.getElementById('campaignRunReference');
    audienceEl = document.getElementById('campaignAudience');
    previewFrame = document.getElementById('campaignPreviewFrame');
    previewLoading = document.getElementById('previewLoading');
    previewStatus = document.getElementById('campaignPreviewState');
    refreshBtn = document.getElementById('refreshPreviewBtn');
    statusEl = document.getElementById('campaignStatus');
    recipientBannerText = document.getElementById('recipientBannerText');
    subjectCharCounter = document.getElementById('subjectCharCounter');
    audienceCountEl = document.getElementById('audienceCount');
    previewDesktopBtn = document.getElementById('previewDesktopBtn');
    previewMobileBtn = document.getElementById('previewMobileBtn');

    // Live preview on editor input
    [
      subjectEl,
      titleEl,
      introEl,
      bodyTextEl,
      featureListEl,
      bannerUrlEl,
      messageEl,
      secondaryNoteEl,
      ctaTextEl,
      ctaUrlEl,
    ].forEach(el => {
      if (el) {
        el.addEventListener('input', queuePreview);
      }
    });

    // Subject character counter
    if (subjectEl) {
      subjectEl.addEventListener('input', updateCharCounter);
    }

    // Manual refresh button
    if (refreshBtn) {
      refreshBtn.addEventListener('click', refreshPreview);
    }

    // Test send button
    if (testBtn) {
      testBtn.addEventListener('click', handleTestSend);
    }

    // Campaign send button
    if (sendBtn) {
      sendBtn.addEventListener('click', handleCampaignSend);
      runReferenceEl.addEventListener('input', () => {
        if (!activeRun) {
          sendBtn.textContent = runReferenceEl.value.trim() ? 'Resume campaign' : 'Send campaign';
        }
      });
      newBtn.addEventListener('click', async () => {
        const confirmed = await AdminShared.showConfirmModal({
          title: 'Start a separate campaign?',
          message:
            'The original run and its reference are retained. Do not create a new send to retry unconfirmed dispatches.',
          confirmText: 'Start separate campaign',
          cancelText: 'Cancel',
        });
        if (confirmed) {
          setActiveRun(null);
          clearStatus();
        }
      });
      recoverRun();
    }

    // Audience change → refresh count
    if (audienceEl) {
      audienceEl.addEventListener('change', () => {
        updateAudienceCount();
        queuePreview();
      });
    }

    // CTA URL validation on change
    if (ctaUrlEl) {
      ctaUrlEl.addEventListener('input', validateCtaUrl);
      ctaUrlEl.addEventListener('blur', validateCtaUrl);
    }

    // Preview device toggle
    if (previewDesktopBtn && previewMobileBtn && previewFrame) {
      previewDesktopBtn.addEventListener('click', () => {
        previewFrame.classList.remove('campaigns-preview-frame--mobile');
        previewDesktopBtn.classList.add('campaigns-device-btn--active');
        previewDesktopBtn.setAttribute('aria-pressed', 'true');
        previewMobileBtn.classList.remove('campaigns-device-btn--active');
        previewMobileBtn.setAttribute('aria-pressed', 'false');
      });
      previewMobileBtn.addEventListener('click', () => {
        previewFrame.classList.add('campaigns-preview-frame--mobile');
        previewMobileBtn.classList.add('campaigns-device-btn--active');
        previewMobileBtn.setAttribute('aria-pressed', 'true');
        previewDesktopBtn.classList.remove('campaigns-device-btn--active');
        previewDesktopBtn.setAttribute('aria-pressed', 'false');
      });
    }

    // Initial default content
    if (subjectEl) {
      subjectEl.value = 'News from NowTrades';
      updateCharCounter();
    }
    if (titleEl) {
      titleEl.value = 'Welcome to NowTrades';
    }
    if (introEl) {
      introEl.value = 'We have useful updates to share from the NowTrades team.';
    }
    if (bodyTextEl) {
      bodyTextEl.value =
        'We have improved planning tools and supplier discovery to help you organise your next event with more confidence.';
    }
    if (featureListEl) {
      featureListEl.value =
        'Clearer supplier comparison\nUpdated planning guidance\nMore relevant reminders';
    }

    // Load recipient count immediately; delay initial preview until the CSRF
    // token fetch has resolved. Although the preview endpoint itself does not
    // require CSRF, ensuring the token is available before the first network
    // request means subsequent state-changing calls (/test, /send) can fire
    // immediately without waiting for a token round-trip.
    loadRecipientCount();
    updateAudienceCount();
    if (window.__CSRF_TOKEN__) {
      refreshPreview();
    } else {
      AdminShared.fetchCSRFToken()
        .catch(() => null)
        .then(refreshPreview);
    }
  }

  window.AdminCampaigns = { start };
})();
