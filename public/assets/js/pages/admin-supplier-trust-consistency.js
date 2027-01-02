'use strict';

(function () {
  const params = new URLSearchParams(window.location.search);
  const supplierId = params.get('id');
  if (!supplierId || !window.AdminShared) {
    return;
  }

  const TRUST_BADGES = [
    {
      id: 'public-liability-verified',
      key: 'publicLiability',
      label: 'Public Liability Insurance',
      help: 'Only confirm after NowTrades has reviewed appropriate public liability insurance evidence.',
    },
    {
      id: 'dbs-checked',
      key: 'dbs',
      label: 'DBS Check',
      help: 'Only confirm that evidence has been checked. Do not store or expose DBS contents in this badge.',
    },
    {
      id: 'licence-verified',
      key: 'licence',
      label: 'Relevant Licence',
      help: 'Only confirm where a relevant licence has been independently reviewed by NowTrades.',
    },
  ];

  let supplier = null;
  let currentStatus = null;

  function asText(value) {
    return value === null || value === undefined ? '' : String(value).trim();
  }

  function isTrustedBadge(item) {
    return supplier?.trustVerifications?.[item.key]?.verified === true;
  }

  function bannerState(data) {
    const value = asText(data?.bannerUrl || data?.coverImage);
    if (!value) {
      return {
        tone: 'amber',
        label: 'Not configured',
        detail: 'The public profile will use the fallback hero until a banner is saved.',
      };
    }
    if (/^data:image\//i.test(value)) {
      return {
        tone: 'red',
        label: 'Legacy upload needs repair',
        detail:
          'A base64/data URL is stored. Public profiles deliberately do not publish this format.',
      };
    }
    if (/^(https?:\/\/|\/api\/photos\/|\/uploads\/)/i.test(value)) {
      return {
        tone: 'green',
        label: 'Configured',
        detail: 'A publishable banner URL is present on the supplier record.',
      };
    }
    return {
      tone: 'red',
      label: 'Invalid banner value',
      detail: 'The stored banner value is not a recognised public image URL.',
    };
  }

  function statusPill(verified, positiveLabel = 'Verified', negativeLabel = 'Not verified') {
    return verified
      ? `<span class="trade-detail-status-pill" style="display:inline-block;padding:0.18rem 0.55rem;border-radius:999px;background:#d1fae5;color:#065f46;font-size:0.78rem;font-weight:700;">${AdminShared.escapeHtml(positiveLabel)}</span>`
      : `<span class="trade-detail-status-pill" style="display:inline-block;padding:0.18rem 0.55rem;border-radius:999px;background:#f1f5f9;color:#475569;font-size:0.78rem;font-weight:700;">${AdminShared.escapeHtml(negativeLabel)}</span>`;
  }

  function bannerPill(state) {
    const palette = {
      green: ['#d1fae5', '#065f46'],
      amber: ['#fef3c7', '#92400e'],
      red: ['#fee2e2', '#991b1b'],
    }[state.tone] || ['#f1f5f9', '#475569'];
    return `<span class="trade-detail-status-pill" style="display:inline-block;padding:0.18rem 0.55rem;border-radius:999px;background:${palette[0]};color:${palette[1]};font-size:0.78rem;font-weight:700;">${AdminShared.escapeHtml(state.label)}</span>`;
  }

  function getOrCreateTrustCard() {
    let card = document.getElementById('adminSupplierTrustSafety');
    if (card) {
      return card;
    }

    const contactInfo = document.getElementById('contactInfo');
    const contactCard = contactInfo?.closest('.info-card');
    if (!contactCard) {
      return null;
    }

    card = document.createElement('div');
    card.className = 'info-card';
    card.id = 'adminSupplierTrustSafety';
    contactCard.insertAdjacentElement('afterend', card);
    return card;
  }

  function renderTrustCard() {
    if (!supplier) {
      return;
    }
    const card = getOrCreateTrustCard();
    if (!card) {
      return;
    }

    const banner = bannerState(supplier);
    // Listing approval is necessary but not sufficient for public visibility.
    // Report the recorded flag, not a claim about directory eligibility.
    const listing = currentStatus.listing;
    const profileApproved = listing === 'approved';
    const conflictingApprovalSignal = currentStatus.mismatch;
    const trustState = TRUST_BADGES.map(item => [item.id, isTrustedBadge(item)]);
    const signature = JSON.stringify({
      listing,
      conflictingApprovalSignal,
      bannerTone: banner.tone,
      bannerLabel: banner.label,
      bannerValue: asText(supplier.bannerUrl || supplier.coverImage),
      trustState,
    });

    // Avoid rebuilding an unchanged card on a current snapshot.
    if (card.dataset.renderSignature === signature) {
      return;
    }
    card.dataset.renderSignature = signature;
    const publicProfileUrl = /^\/supplier\/[a-z0-9-]+--[a-f0-9]{16}$/.test(
      supplier.publicProfilePath || ''
    )
      ? `${supplier.publicProfilePath}?preview=true`
      : '';

    const rows = TRUST_BADGES.map(item => {
      const verified = isTrustedBadge(item);
      return `
        <div class="trust-badge-row">
          <div>
            <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
              <strong>${AdminShared.escapeHtml(item.label)}</strong>
              ${statusPill(verified)}
            </div>
            <p class="small" style="margin:0.35rem 0 0;color:#566176;max-width:780px;">${AdminShared.escapeHtml(item.help)}</p>
          </div>
          <button
            type="button"
            class="ef-cta btn btn-small ${verified ? 'btn-secondary' : 'btn-success'}"
            data-trust-badge="${item.id}"
            data-trust-action="${verified ? 'remove' : 'award'}"
          >${verified ? 'Remove verification' : 'Confirm verified'}</button>
        </div>
      `;
    }).join('');

    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;flex-wrap:wrap;">
        <div>
          <h3 style="margin:0;">Trust &amp; Safety</h3>
          <p class="small" style="margin:0.4rem 0 0;color:#566176;max-width:820px;">Separate from listing approval. Confirm reviewed evidence only; never store or expose DBS contents here.</p>
        </div>
        ${publicProfileUrl ? `<a class="ef-cta btn btn-secondary btn-small" href="${publicProfileUrl}" target="_blank" rel="noopener noreferrer">Open public profile</a>` : ''}
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:0.75rem;margin-top:1rem;">
        <div style="padding:0.8rem;border:1px solid #e8e5de;border-radius:10px;">
          <div class="small" style="color:#566176;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;">Profile approval</div>
          <div style="margin-top:0.35rem;">${statusPill(profileApproved, 'Approved', listing === 'unknown' ? 'Unknown' : 'Not approved')}</div>
          ${
            conflictingApprovalSignal
              ? '<div class="small" style="color:#b45309;margin-top:0.4rem;">Record mismatch: listing approval and verification do not agree. Listing approval is required for public visibility; other eligibility checks still apply.</div>'
              : ''
          }
        </div>
        <div style="padding:0.8rem;border:1px solid #e8e5de;border-radius:10px;">
          <div class="small" style="color:#566176;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;">Banner</div>
          <div style="margin-top:0.35rem;">${bannerPill(banner)}</div>
          <div class="small" style="color:#566176;margin-top:0.35rem;">${AdminShared.escapeHtml(banner.detail)}</div>
        </div>
      </div>
      <div style="margin-top:0.4rem;">${rows}</div>
    `;

    card.querySelectorAll('[data-trust-badge]').forEach(button => {
      button.addEventListener('click', handleTrustBadgeAction);
    });
  }

  async function handleTrustBadgeAction(event) {
    const button = event.currentTarget;
    const badgeId = button.dataset.trustBadge;
    const action = button.dataset.trustAction;
    const config = TRUST_BADGES.find(item => item.id === badgeId);
    if (!config || !supplier) {
      return;
    }

    const actionSnapshot = supplier;
    const awarding = action === 'award';
    const confirmed = await AdminShared.showConfirmModal({
      title: awarding ? `Confirm ${config.label}` : `Remove ${config.label}`,
      message: awarding
        ? `Confirm that NowTrades has reviewed sufficient evidence for ${config.label}. This will show a trust signal on the public supplier profile and create an admin audit record.`
        : `Remove the public ${config.label} trust signal from this supplier? This change will be audited.`,
      confirmText: awarding ? 'Confirm verified' : 'Remove',
      cancelText: 'Cancel',
    });
    if (!confirmed || supplier !== actionSnapshot) {
      return;
    }

    button.disabled = true;
    try {
      const response = await AdminShared.api(
        `/api/admin/suppliers/${supplierId}/trust-badges/${encodeURIComponent(badgeId)}`,
        awarding ? 'POST' : 'DELETE',
        awarding ? {} : undefined
      );
      if (supplier !== actionSnapshot) {
        return;
      }
      const updated = response?.supplier || {};
      if (Array.isArray(updated.badges)) {
        supplier.badges = updated.badges;
      }
      if (updated.trustVerifications && typeof updated.trustVerifications === 'object') {
        supplier.trustVerifications = updated.trustVerifications;
      }
      AdminShared.showToast(
        awarding ? `${config.label} confirmed` : `${config.label} verification removed`,
        'success'
      );
      renderTrustCard();
    } catch (error) {
      AdminShared.showToast(
        `Failed to update ${config.label}: ${error.message || 'Unknown error'}`,
        'error'
      );
      button.disabled = false;
    }
  }

  function renderSnapshot(event) {
    const { state, supplier: snapshot, status } = event.detail || {};
    supplier = state === 'available' && snapshot?.id === supplierId ? snapshot : null;
    currentStatus = supplier ? status : null;
    if (supplier && currentStatus) {
      renderTrustCard();
      return;
    }
    const card = getOrCreateTrustCard();
    if (card) {
      delete card.dataset.renderSignature;
      card.innerHTML = '<h3>Trust &amp; Safety</h3>';
      const message = document.createElement('p');
      message.textContent =
        state === 'loading' ? 'Loading trust and safety…' : 'Trust and safety unavailable.';
      card.appendChild(message);
    }
  }

  document.addEventListener('admin-trade-detail-snapshot', renderSnapshot);
})();
