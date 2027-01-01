(function () {
  // Track the highest confirmed FAQ order for default placement.
  let faqMaxOrder = 0;
  const audienceLabels = {
    all: 'All users',
    customers: 'Customers only',
    suppliers: 'Trades only',
    admins: 'Admins only',
  };

  // Tab switching
  document.querySelectorAll('.tab-button').forEach(button => {
    button.addEventListener('click', () => {
      const tabName = button.dataset.tab;

      // Update active states
      document.querySelectorAll('.tab-button').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));

      button.classList.add('active');
      document.getElementById(tabName).classList.add('active');
    });
  });

  // Add announcement
  document.getElementById('addAnnouncementBtn').addEventListener('click', () => {
    showAnnouncementModal();
  });

  // Quick Notify button
  document.getElementById('quickNotifyBtn').addEventListener('click', () => {
    showQuickNotifyModal();
  });

  function showQuickNotifyModal() {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active';
    modal.style.cssText =
      'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:9999;';

    modal.innerHTML = `
      <div class="modal modal-medium">
        <h3 id="qnDialogTitle">Quick Notify</h3>
        <p class="small">Send an in-app notification only. It will not appear on the public site.</p>
        <form id="quickNotifyForm" action="#">
          <div class="form-row">
            <label for="qnMessage">Message</label>
            <textarea id="qnMessage" rows="3" required placeholder="Enter your notification message..."></textarea>
          </div>
          <div class="form-row">
            <label for="qnType">Type</label>
            <select id="qnType">
              <option value="info">Info</option>
              <option value="warning">⚠︎ Warning</option>
              <option value="success">✓ Success</option>
              <option value="maintenance">Maintenance</option>
              <option value="urgent">Urgent</option>
            </select>
          </div>
          <div class="form-row">
            <label for="qnTarget">Target Audience</label>
            <select id="qnTarget" required>
              <option value="" selected disabled>Select audience</option>
              <option value="all">All Users</option>
              <option value="customers">Customers Only</option>
              <option value="suppliers">Suppliers Only</option>
              <option value="admins">Admins Only</option>
            </select>
          </div>
          <div class="action-buttons">
            <button type="submit" class="ef-cta btn btn-primary">Send Notification</button>
            <button type="button" class="ef-cta btn btn-secondary" id="closeQnModal">Cancel</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(modal);
    window.EFModalA11y?.enhance(modal, { labelledBy: 'qnDialogTitle' });

    modal.querySelector('#closeQnModal').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        modal.remove();
      }
    });

    modal.querySelector('#quickNotifyForm').addEventListener('submit', async e => {
      e.preventDefault();
      const submitBtn = modal.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
      try {
        const result = await AdminShared.api('/api/admin/content/announcements/notify', 'POST', {
          message: modal.querySelector('#qnMessage').value,
          type: modal.querySelector('#qnType').value,
          target: modal.querySelector('#qnTarget').value,
        });
        AdminShared.showToast(`✓ Notification sent to ${result.notifiedCount} users`, 'success');
        modal.remove();
        loadAnnouncements();
      } catch (err) {
        AdminShared.showToast(`Failed: ${err.message}`, 'error');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Notification';
      }
    });
  }

  function showAnnouncementModal(announcement = null) {
    const notificationOnly = announcement?.visibility === 'notification-only';
    const unverified = announcement?.publicationUnverified === true;
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active';
    modal.style.cssText =
      'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:9999;';

    modal.innerHTML = `
      <div class="modal modal-medium">
        <h3 id="announcementDialogTitle">${announcement ? 'Edit' : 'Add'} ${notificationOnly ? 'Notification' : unverified ? 'Legacy Notice' : 'Public Announcement'}</h3>
        <form id="announcementForm" action="#">
          <div class="form-row">
            <label>Message</label>
            <textarea id="announcementMessage" rows="3" required>${announcement ? AdminShared.escapeHtml(announcement.message) : ''}</textarea>
          </div>
          
          <div class="form-row">
            <label>Type</label>
            <select id="announcementType">
              <option value="info" ${announcement && announcement.type === 'info' ? 'selected' : ''}>Info</option>
              <option value="warning" ${announcement && announcement.type === 'warning' ? 'selected' : ''}>⚠︎ Warning</option>
              <option value="success" ${announcement && announcement.type === 'success' ? 'selected' : ''}>✓ Success</option>
              <option value="maintenance" ${announcement && announcement.type === 'maintenance' ? 'selected' : ''}>Maintenance</option>
              <option value="urgent" ${announcement && announcement.type === 'urgent' ? 'selected' : ''}>Urgent</option>
            </select>
          </div>
          
          ${unverified ? '<p class="small">Original audience is unknown. This notice is withheld from the public banner and cannot be resent. Review its message before choosing to publish it publicly.</p>' : ''}
          ${
            notificationOnly
              ? `<p class="small">In-app only · ${audienceLabels[announcement.notificationAudience] || 'Audience unavailable'}</p>`
              : `
          <div class="form-row">
            <label>
              <input type="checkbox" id="announcementActive" ${announcement?.active && !unverified ? 'checked' : ''}>
              Publish public banner (visible to everyone)
            </label>
          </div>`
          }
          <div class="action-buttons">
            <button type="submit" class="ef-cta btn btn-primary">${announcement ? 'Update' : 'Create'} Announcement</button>
            <button type="button" class="ef-cta btn btn-secondary" id="closeModal">Cancel</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(modal);
    window.EFModalA11y?.enhance(modal, { labelledBy: 'announcementDialogTitle' });

    modal.querySelector('#closeModal').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        modal.remove();
      }
    });

    modal.querySelector('#announcementForm').addEventListener('submit', async e => {
      e.preventDefault();

      const data = {
        message: modal.querySelector('#announcementMessage').value,
        type: modal.querySelector('#announcementType').value,
        active: notificationOnly ? false : modal.querySelector('#announcementActive').checked,
      };
      const submit = modal.querySelector('button[type="submit"]');
      if (submit.disabled) {
        return;
      }
      submit.disabled = true;
      try {
        if (data.active) {
          const confirmed = await AdminShared.showConfirmModal({
            title: unverified ? 'Review and republish legacy notice?' : 'Publish public banner?',
            message: unverified
              ? 'The original audience is unknown. Confirm that the reviewed message may now be visible to everyone, including visitors who are not signed in.'
              : 'This banner will be visible to everyone, including visitors who are not signed in. No in-app notification will be sent.',
            confirmText: 'Publish banner',
            cancelText: 'Cancel',
          });
          if (!confirmed) {
            return;
          }
          if (unverified) {
            data.confirmPublicRepublish = true;
          }
        }
        const result = await window.NowTradesContentEdits.submit(
          'announcement',
          announcement ? 'update' : 'create',
          announcement,
          data
        );
        AdminShared.showToast(
          result.replayed
            ? 'Earlier announcement save confirmed'
            : data.active
              ? 'Public banner saved'
              : 'Announcement saved',
          'success'
        );
        modal.remove();
        loadAnnouncements();
      } catch (err) {
        AdminShared.showToast(`Failed to save: ${err.message}`, 'error');
      } finally {
        submit.disabled = false;
      }
    });
  }

  // Load announcements
  async function loadAnnouncements() {
    try {
      const announcements = await AdminShared.api('/api/admin/content/announcements');
      const container = document.getElementById('announcementsList');

      if (!announcements || announcements.length === 0) {
        container.innerHTML =
          '<p class="small">No announcements yet. Click "+ Add Announcement" to create one.</p>';
        return;
      }

      const typeEmoji = {
        info: '',
        warning: '⚠︎',
        success: '✓',
        maintenance: '',
        urgent: '',
      };

      container.innerHTML = announcements
        .map(a => {
          const escapedId = AdminShared.escapeHtml(a.id);
          const escapedType = AdminShared.escapeHtml(a.type || 'info');
          const createdAt = a.createdAt
            ? new Date(a.createdAt).toLocaleDateString('en-GB', { timeZone: 'Europe/London' })
            : '';
          const lastNotified = a.lastNotifiedAt
            ? `Last sent: ${new Date(a.lastNotifiedAt).toLocaleDateString('en-GB', { timeZone: 'Europe/London' })}`
            : '';
          const notifiedBadge = a.notifiedCount
            ? `<span style="background:#ede9fe;color:#5b21b6;padding:0.1rem 0.45rem;border-radius:9999px;font-size:0.7rem;font-weight:600;">×${a.notifiedCount}</span>`
            : '';
          const emoji = typeEmoji[a.type] || '';
          const notificationOnly = a.visibility === 'notification-only';
          const scopeLabel = a.publicationUnverified
            ? 'Publication unverified · withheld'
            : notificationOnly
              ? `In-app only · ${audienceLabels[a.notificationAudience] || 'Audience unavailable'}`
              : a.active
                ? 'Public banner'
                : 'Public banner draft';
          return `
          <div class="announcement-item" data-id="${escapedId}" data-type="${escapedType}">
            <div class="flex-between-start">
              <div class="flex-1">
                <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.25rem;">
                  <strong>${AdminShared.escapeHtml(a.message)}</strong>
                  <span class="small">${AdminShared.escapeHtml(scopeLabel)}</span>
                  ${notifiedBadge}
                </div>
                <div class="small" style="color:#566176;display:flex;gap:0.75rem;flex-wrap:wrap;align-items:center;">
                  <span><span class="ann-type-badge ${escapedType}">${emoji} ${escapedType}</span></span>
                  ${createdAt ? `<span>Created ${createdAt}${a.createdBy ? ` by ${AdminShared.escapeHtml(a.createdBy)}` : ''}</span>` : ''}
                  ${lastNotified ? `<span style="color:#4f46e5;">${AdminShared.escapeHtml(lastNotified)}</span>` : ''}
                </div>
              </div>
              <div class="flex-gap" style="margin-left:0.75rem;flex-shrink:0;">
                <button class="ef-cta btn btn-secondary btn-small" data-action="edit" data-id="${escapedId}">Edit</button>
                <button class="ef-cta btn btn-primary btn-small" data-action="notify" data-id="${escapedId}" ${a.publicationUnverified ? 'disabled title="Review original publication before notifying"' : ''}>Notify</button>
                <button class="ef-cta btn btn-danger btn-small" data-action="delete" data-id="${escapedId}">Delete</button>
              </div>
            </div>
          </div>
        `;
        })
        .join('');

      // Add event delegation
      container.querySelectorAll('button[data-action]').forEach(btn => {
        btn.addEventListener('click', e => {
          const action = e.target.dataset.action;
          const id = e.target.dataset.id;
          if (action === 'edit') {
            editAnnouncement(id);
          } else if (action === 'notify') {
            showNotifyModal(announcements.find(a => a.id === id));
          } else if (action === 'delete') {
            deleteAnnouncement(announcements.find(a => a.id === id));
          }
        });
      });
    } catch {
      document.getElementById('announcementsList').innerHTML =
        '<p class="small" style="color:#dc2626;">Failed to load announcements</p>';
    }
  }

  function showNotifyModal(announcement) {
    if (!announcement) {
      return;
    }
    const announcementId = announcement.id;
    const notificationOnly = announcement.visibility === 'notification-only';
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active';
    modal.style.cssText =
      'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:9999;';

    modal.innerHTML = `
      <div class="modal modal-medium">
        <h3 id="notifyDialogTitle">Send as Notification</h3>
        <p class="small">Send an in-app notification. Public banner visibility does not change.</p>
        <div class="form-row">
          <label>Target Audience</label>
          <select id="notifyTarget" ${notificationOnly ? 'disabled' : ''}>
            <option value="" selected disabled>Select audience</option>
            ${Object.entries(audienceLabels)
              .map(
                ([value, label]) =>
                  `<option value="${value}" ${notificationOnly && announcement.notificationAudience === value ? 'selected' : ''}>${label}</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="action-buttons">
          <button type="button" class="ef-cta btn btn-primary" id="confirmNotifyBtn">Send Notification</button>
          <button type="button" class="ef-cta btn btn-secondary" id="closeNotifyModal">Cancel</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    window.EFModalA11y?.enhance(modal, { labelledBy: 'notifyDialogTitle' });

    modal.querySelector('#closeNotifyModal').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        modal.remove();
      }
    });

    modal.querySelector('#confirmNotifyBtn').addEventListener('click', async () => {
      const target = modal.querySelector('#notifyTarget').value;
      const confirmBtn = modal.querySelector('#confirmNotifyBtn');
      if (!Object.hasOwn(audienceLabels, target)) {
        AdminShared.showToast('Select a notification audience', 'warning');
        return;
      }
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Sending...';
      try {
        const result = await AdminShared.api(
          `/api/admin/content/announcements/${announcementId}/notify`,
          'POST',
          { target }
        );
        AdminShared.showToast(`Notification sent to ${result.notifiedCount} users`, 'success');
        modal.remove();
        loadAnnouncements();
      } catch (err) {
        AdminShared.showToast(`Failed to send notification: ${err.message}`, 'error');
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Send Notification';
      }
    });
  }

  // Add FAQ
  document.getElementById('addFAQBtn').addEventListener('click', () => {
    showFAQModal(null, faqMaxOrder);
  });

  function showFAQModal(faq = null, currentMaxOrder = 0) {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active';
    modal.style.cssText =
      'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:9999;';

    const defaultOrder = faq ? faq.order || 0 : Math.min(100000, currentMaxOrder + 1);

    modal.innerHTML = `
      <div class="modal modal-medium">
        <h3 id="faqDialogTitle">${faq ? 'Edit' : 'Add'} FAQ</h3>
        <form id="faqForm" action="#">
          <div class="form-row">
            <label>Question</label>
            <input type="text" id="faqQuestion" required value="${faq ? AdminShared.escapeHtml(faq.question) : ''}">
          </div>
          
          <div class="form-row">
            <label>Answer</label>
            <textarea id="faqAnswer" rows="4" required>${faq ? AdminShared.escapeHtml(faq.answer) : ''}</textarea>
          </div>
          
          <div class="form-row">
            <label>Category</label>
            <input type="text" id="faqCategory" placeholder="General" value="${faq ? AdminShared.escapeHtml(faq.category || '') : ''}">
          </div>

          <div class="form-row">
            <label>Order</label>
            <input type="number" id="faqOrder" min="0" value="${defaultOrder}">
          </div>
          
          <div class="action-buttons">
            <button type="submit" class="ef-cta btn btn-primary">${faq ? 'Update' : 'Create'} FAQ</button>
            <button type="button" class="ef-cta btn btn-secondary" id="closeModal">Cancel</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(modal);
    window.EFModalA11y?.enhance(modal, { labelledBy: 'faqDialogTitle' });

    modal.querySelector('#closeModal').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        modal.remove();
      }
    });

    modal.querySelector('#faqForm').addEventListener('submit', async e => {
      e.preventDefault();

      const orderVal = modal.querySelector('#faqOrder').valueAsNumber;
      if (!Number.isSafeInteger(orderVal) || orderVal < 0 || orderVal > 100000) {
        AdminShared.showToast('Enter a whole order between 0 and 100000.', 'error');
        return;
      }
      const data = {
        question: document.getElementById('faqQuestion').value,
        answer: document.getElementById('faqAnswer').value,
        category: document.getElementById('faqCategory').value || 'General',
        order: orderVal,
      };

      const submit = modal.querySelector('button[type="submit"]');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const result = await window.NowTradesContentEdits.submit(
          'faq',
          faq ? 'update' : 'create',
          faq,
          data
        );
        AdminShared.showToast(
          result.replayed ? 'Earlier FAQ save confirmed' : 'FAQ saved',
          'success'
        );
        modal.remove();
        loadFAQs();
      } catch (err) {
        AdminShared.showToast(`Failed to save: ${err.message}`, 'error');
      } finally {
        submit.disabled = false;
      }
    });
  }

  // Load FAQs
  async function loadFAQs() {
    try {
      const faqs = await AdminShared.api('/api/admin/content/faqs');
      const container = document.getElementById('faqsList');

      if (!faqs || faqs.length === 0) {
        faqMaxOrder = 0;
        container.innerHTML = '<p class="small">No FAQs yet. Click "Add FAQ" to create one.</p>';
        return;
      }

      // The server orders the same confirmed records for admin and public.
      container.innerHTML = faqs
        .map(f => {
          const escapedId = AdminShared.escapeHtml(f.id);
          return `
          <div class="faq-item" data-id="${escapedId}">
            <div class="flex-between-start">
              <div class="flex-1">
                <strong>${AdminShared.escapeHtml(f.question)}</strong>
                <p class="small" style="margin:0.5rem 0 0 0;">${AdminShared.escapeHtml(f.answer)}</p>
                <div class="small" style="margin-top:0.5rem;color:#566176;">Category: ${AdminShared.escapeHtml(f.category || 'General')} • Order: ${f.order || 0}</div>
              </div>
              <div class="flex-gap">
                <button class="ef-cta btn btn-secondary btn-small" data-action="edit" data-id="${escapedId}">Edit</button>
                <button class="ef-cta btn btn-danger btn-small" data-action="delete" data-id="${escapedId}">Delete</button>
              </div>
            </div>
          </div>
        `;
        })
        .join('');

      // Add event delegation
      container.querySelectorAll('button[data-action]').forEach(btn => {
        btn.addEventListener('click', e => {
          const action = e.target.dataset.action;
          const id = e.target.dataset.id;
          if (action === 'edit') {
            editFAQ(id);
          } else if (action === 'delete') {
            deleteFAQ(faqs.find(f => f.id === id));
          }
        });
      });

      faqMaxOrder = faqs.reduce((max, faq) => Math.max(max, faq.order || 0), 0);
    } catch {
      document.getElementById('faqsList').innerHTML =
        '<p class="small" style="color:#dc2626;">Failed to load FAQs</p>';
    }
  }

  // Load featured packages
  async function loadFeaturedPackages() {
    try {
      const packages = await AdminShared.api('/api/admin/packages?featured=true');
      const container = document.getElementById('featuredPackagesList');

      if (!packages || !packages.items || packages.items.length === 0) {
        container.innerHTML =
          '<p class="small">No featured services. Select services in Service Management.</p>';
        return;
      }

      container.innerHTML = packages.items
        .map(p => {
          const escapedId = AdminShared.escapeHtml(p.id);
          const priceDisplay = window.EFPackagePrice ? EFPackagePrice.label(p) : '';
          return `
          <div style="padding:1rem;background:#f7f6f3;border-radius:4px;margin-bottom:0.5rem;" data-id="${escapedId}">
            <div class="flex-between">
              <div>
                <strong>${AdminShared.escapeHtml(p.title)}</strong>
                <div class="small">Supplier: ${AdminShared.escapeHtml(p.supplierName || 'Unknown')}${p.category ? ` • ${AdminShared.escapeHtml(p.category)}` : ''}${priceDisplay ? ` • ${AdminShared.escapeHtml(priceDisplay)}` : ''}</div>
              </div>
              <button class="ef-cta btn btn-danger btn-small" data-action="unfeature" data-id="${escapedId}">Remove Featured</button>
            </div>
          </div>
        `;
        })
        .join('');

      // Add event delegation
      container.querySelectorAll('button[data-action="unfeature"]').forEach(btn => {
        btn.addEventListener('click', e => {
          const id = e.target.dataset.id;
          unfeaturePackage(id);
        });
      });
    } catch {
      document.getElementById('featuredPackagesList').innerHTML =
        '<p class="small" style="color:#dc2626;">Failed to load featured services</p>';
    }
  }

  // Global functions for inline onclick handlers
  window.editAnnouncement = async id => {
    try {
      const announcement = await AdminShared.api(`/api/admin/content/announcements/${id}`);
      showAnnouncementModal(announcement);
    } catch (err) {
      AdminShared.showToast(`Failed to load announcement: ${err.message}`, 'error');
    }
  };

  window.deleteAnnouncement = async item => {
    if (!item?.id || !item.editRevision) return;
    if (
      !(await AdminShared.showConfirmModal({
        title: 'Delete',
        message: 'Delete this announcement?',
        confirmText: 'Delete',
      }))
    ) {
      return;
    }

    try {
      await window.NowTradesContentEdits.submit('announcement', 'delete', item, {});
      AdminShared.showToast('Announcement deleted', 'success');
      loadAnnouncements();
    } catch (err) {
      AdminShared.showToast(`Failed to delete: ${err.message}`, 'error');
    }
  };

  window.editFAQ = async id => {
    try {
      const faq = await AdminShared.api(`/api/admin/content/faqs/${id}`);
      showFAQModal(faq, faqMaxOrder);
    } catch (err) {
      AdminShared.showToast(`Failed to load FAQ: ${err.message}`, 'error');
    }
  };

  window.deleteFAQ = async item => {
    if (!item?.id || !item.editRevision) return;
    if (
      !(await AdminShared.showConfirmModal({
        title: 'Delete',
        message: 'Delete this FAQ?',
        confirmText: 'Delete',
      }))
    ) {
      return;
    }

    try {
      await window.NowTradesContentEdits.submit('faq', 'delete', item, {});
      AdminShared.showToast('FAQ deleted', 'success');
      loadFAQs();
    } catch (err) {
      AdminShared.showToast(`Failed to delete: ${err.message}`, 'error');
    }
  };

  window.unfeaturePackage = async id => {
    if (
      !(await AdminShared.showConfirmModal({
        title: 'Remove Featured',
        message: 'Remove this service from featured?',
        confirmText: 'Remove',
      }))
    ) {
      return;
    }

    try {
      await AdminShared.api(`/api/admin/packages/${id}/feature`, 'POST', { featured: false });
      AdminShared.showToast('Service unfeatured', 'success');
      loadFeaturedPackages();
    } catch (err) {
      AdminShared.showToast(`Failed to update: ${err.message}`, 'error');
    }
  };

  let reconciledFor = null;
  function recoverEdits() {
    const account = window.__EF_DASHBOARD_USER__?.id;
    if (!account || reconciledFor === account) return;
    reconciledFor = account;
    window.NowTradesContentEdits.recover((kind, message) => {
      AdminShared.showToast(message, 'success');
      if (kind === 'faq') loadFAQs();
      else loadAnnouncements();
    }).catch(() => {
      /* Storage unavailable: don't invent a completion. */
    });
  }
  window.addEventListener('auth-state-changed', recoverEdits);
  recoverEdits();

  // Initial load
  loadAnnouncements();
  loadFAQs();
  loadFeaturedPackages();

  // ---- Legal Dates Tab ----
  (function setupLegalDates() {
    function getCSRFToken() {
      return window.__CSRF_TOKEN__ || '';
    }

    async function loadContentDates() {
      try {
        const data = await AdminShared.api('/api/admin/content-dates');
        if (!data.success) {
          throw new Error(data.error || 'Failed to load content dates');
        }

        document.getElementById('cdStatusContent').innerHTML = `
          <div class="info-row"><span class="info-label">Review Reminders</span>
            <span class="status-badge ${data.config.autoUpdateEnabled ? 'enabled' : 'disabled'}">
              ${data.config.autoUpdateEnabled ? 'Enabled' : 'Disabled'}</span></div>
          <div class="info-row"><span class="info-label">Review Status</span>
            <span class="status-badge ${data.changeCheck.changed ? 'changed' : 'uptodate'}">${data.changeCheck.reason}</span></div>
          <div class="info-row"><span class="info-label">Next Scheduled Check</span>
            <span class="info-value">${data.status.nextRun ? new Date(data.status.nextRun).toLocaleString() : 'Not scheduled'}</span></div>`;

        document.getElementById('cdCurrentDatesContent').innerHTML = (data.policies || [])
          .map(
            policy =>
              `<div class="info-row"><span class="info-label">${AdminShared.escapeHtml(policy.title)}</span><span class="info-value">Updated ${AdminShared.escapeHtml(policy.lastMaterialUpdateFormatted)} · reviewed ${AdminShared.escapeHtml(policy.lastReviewedFormatted)} · v${AdminShared.escapeHtml(policy.version)}</span></div>`
          )
          .join('');

        const toggle = document.getElementById('cdAutoUpdateToggle');
        if (toggle) {
          toggle.checked = data.config.autoUpdateEnabled;
          document.getElementById('cdAutoUpdateLabel').textContent = data.config.autoUpdateEnabled
            ? 'Enabled'
            : 'Disabled';
        }

        document.getElementById('cdScheduleInfo').innerHTML = data.status.scheduled
          ? `✓ Automated checks scheduled for the 1st of each month at 2:00 AM.<br>Next run: ${new Date(data.status.nextRun).toLocaleString()}`
          : '✗ Automated checks are not currently scheduled.';
      } catch (err) {
        console.error('Failed to load content dates:', err);
        const el = document.getElementById('cdStatusContent');
        if (el) {
          el.innerHTML = `<p style="color:#dc2626;">Error: ${AdminShared.escapeHtml(err.message)}</p>`;
        }
      }
    }

    async function loadArticleDates() {
      try {
        const data = await AdminShared.api('/api/admin/content-dates/articles');
        if (!data.success) {
          throw new Error(data.error || 'Failed to load article dates');
        }
        const el = document.getElementById('cdArticleDatesContent');
        if (!el) {
          return;
        }
        if (!data.articles.length) {
          el.innerHTML = '<p class="small">No articles found</p>';
          return;
        }
        el.innerHTML = `<ul class="article-list">${data.articles.map(a => `<li class="article-item"><span class="article-name">${AdminShared.escapeHtml(a.name)}</span><span class="article-date">${AdminShared.escapeHtml(a.lastModifiedFormatted)}</span></li>`).join('')}</ul>`;
      } catch (err) {
        const el = document.getElementById('cdArticleDatesContent');
        if (el) {
          el.innerHTML = `<p style="color:#dc2626;">Error: ${AdminShared.escapeHtml(err.message)}</p>`;
        }
      }
    }

    const outcomeLabels = {
      no_change: 'No change required',
      content_update_required: 'Content update required',
      policy_update_required: 'Policy update required',
      operational_change_required: 'Operational change required',
      solicitor_review_required: 'Solicitor review required',
    };

    let reviewQueueLastLoaded = null;
    let reviewQueueReadToken = 0;
    let reviewDigestConfirmed = null;
    let reviewDigestGeneration = 0;
    let reviewDigestSaving = false;
    const reviewPendingWrites = new Set();
    const reviewConfirmedRevisions = new Map();
    const reviewDraftFields = [
      ['[data-review-outcome]', 'Outcome'],
      ['[data-review-note]', 'Review note'],
      ['[data-follow-up-owner]', 'Owner'],
      ['[data-follow-up-due]', 'Due date'],
      ['[data-follow-up-note]', 'Closure evidence'],
    ];
    const reviewSupersededDrafts = new Map();
    const reviewReceiptDrafts = new Map();

    function snapshotReviewDraft(card) {
      const fields = [];
      for (const [selector, label] of reviewDraftFields) {
        const input = card.querySelector(selector);
        if (input) {
          const initial = input.tagName === 'SELECT' ? '' : input.defaultValue;
          if (input.value !== initial) {
            fields.push({ selector, label, value: input.value });
          }
        }
      }
      return {
        revision: card.dataset.reviewRevision,
        title: card.querySelector('strong')?.textContent || 'Review task',
        fields,
      };
    }

    function snapshotReviewDrafts(el) {
      const drafts = new Map();
      for (const card of el.querySelectorAll('[data-review-task]')) {
        const draft = snapshotReviewDraft(card);
        if (draft.fields.length) {
          drafts.set(card.dataset.reviewTask, draft);
        }
      }
      return drafts;
    }

    function submittedReviewFields(body) {
      if (!body.followUp) {
        return ['[data-review-outcome]', '[data-review-note]'];
      }
      return body.followUp.operation === 'assign'
        ? ['[data-follow-up-owner]', '[data-follow-up-due]']
        : ['[data-follow-up-note]'];
    }

    function preserveReviewReceiptDrafts(el, tasks) {
      const cards = new Map(
        [...el.querySelectorAll('[data-review-task]')].map(card => [card.dataset.reviewTask, card])
      );
      for (const [id, entry] of reviewReceiptDrafts) {
        const current = tasks.find(task => task.id === id);
        const revision = String(current?.updatedAt ?? '');
        if (current && revision === entry.draft.revision) {
          // A stale queue response does not establish the new revision yet.
          continue;
        }
        const card = cards.get(id);
        const unmatched = [];
        for (const field of entry.draft.fields) {
          const input =
            card?.dataset.reviewRevision === entry.nextRevision
              ? card.querySelector(field.selector)
              : null;
          if (input) {
            input.value = field.value;
          } else {
            unmatched.push(field);
          }
        }
        if (unmatched.length) {
          reviewSupersededDrafts.set(`${id}:${entry.draft.revision}`, {
            ...entry.draft,
            fields: unmatched,
          });
        }
        reviewReceiptDrafts.delete(id);
      }
    }

    function restoreReviewDrafts(el, drafts, tasks) {
      for (const card of el.querySelectorAll('[data-review-task]')) {
        const draft = drafts.get(card.dataset.reviewTask);
        if (draft?.revision !== card.dataset.reviewRevision) {
          continue;
        }
        for (const { selector, value } of draft.fields) {
          const input = card.querySelector(selector);
          if (input) {
            input.value = value;
          }
        }
        drafts.delete(card.dataset.reviewTask);
      }
      for (const [id, draft] of drafts) {
        if (reviewConfirmedRevisions.get(id) !== draft.revision) {
          reviewSupersededDrafts.set(`${id}:${draft.revision}`, draft);
        }
      }
      preserveReviewReceiptDrafts(el, tasks);
      if (reviewSupersededDrafts.size) {
        const recovery = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Unsaved drafts from changed reviews';
        recovery.append(summary);
        for (const draft of reviewSupersededDrafts.values()) {
          const heading = document.createElement('p');
          heading.textContent = `${draft.title} · Previous revision`;
          const values = document.createElement('pre');
          values.style.whiteSpace = 'pre-wrap';
          values.textContent = draft.fields
            .map(field => `${field.label}: ${field.value}`)
            .join('\n');
          recovery.append(heading, values);
        }
        const discard = document.createElement('button');
        discard.type = 'button';
        discard.className = 'btn btn-secondary';
        discard.textContent = 'Clear previous drafts';
        discard.addEventListener('click', () => {
          reviewSupersededDrafts.clear();
          recovery.remove();
        });
        recovery.append(discard);
        el.append(recovery);
      }
    }

    function updateReviewActionAvailability(el) {
      for (const card of el.querySelectorAll('[data-review-task]')) {
        const id = card.dataset.reviewTask;
        const revision = card.dataset.reviewRevision;
        const blocked =
          reviewPendingWrites.has(id) || reviewConfirmedRevisions.get(id) === revision;
        for (const control of card.querySelectorAll('button, input, select, textarea')) {
          control.disabled = blocked;
        }
      }
    }

    function displayReviewDigest(current) {
      const toggle = document.getElementById('reviewEmailDigestToggle');
      const status = document.getElementById('reviewDigestStatus');
      toggle.checked = reviewDigestConfirmed === true;
      toggle.disabled = reviewDigestSaving || !current;
      if (reviewDigestSaving) {
        status.textContent = 'Saving';
      } else if (reviewDigestConfirmed === null) {
        status.textContent = 'Unavailable';
      } else {
        const value = reviewDigestConfirmed ? 'On' : 'Off';
        status.textContent = current ? value : `Last confirmed: ${value}`;
      }
    }

    async function loadReviewQueue() {
      const el = document.getElementById('reviewQueueContent');
      const queueStatus = document.getElementById('reviewQueueStatus');
      let data = null;
      const token = ++reviewQueueReadToken;
      const digestGeneration = reviewDigestGeneration;
      try {
        data = await AdminShared.api('/api/admin/content-reviews');
        if (token !== reviewQueueReadToken) {
          return false;
        }
        if (
          data?.ok !== true ||
          !Array.isArray(data.tasks) ||
          typeof data.settings?.emailDigestEnabled !== 'boolean' ||
          !data.tasks.every(task => typeof task?.id === 'string' && typeof task.status === 'string')
        ) {
          throw new Error('Invalid review queue response');
        }
      } catch {
        if (token !== reviewQueueReadToken) {
          return false;
        }
        queueStatus.textContent = reviewQueueLastLoaded
          ? `Review queue unavailable. Showing last confirmed tasks from ${reviewQueueLastLoaded}.`
          : 'Review queue unavailable. Select the tab again to retry.';
        if (!reviewQueueLastLoaded) {
          el.textContent = 'Review tasks could not be loaded.';
        }
        if (digestGeneration === reviewDigestGeneration && !reviewDigestSaving) {
          displayReviewDigest(false);
        }
        return false;
      }
      const drafts = snapshotReviewDrafts(el);
      renderReviewTasks(el, data.tasks);
      restoreReviewDrafts(el, drafts, data.tasks);
      for (const [id, revision] of reviewConfirmedRevisions) {
        if (!data.tasks.some(task => task.id === id && String(task.updatedAt ?? '') === revision)) {
          reviewConfirmedRevisions.delete(id);
        }
      }
      if (digestGeneration === reviewDigestGeneration && !reviewDigestSaving) {
        reviewDigestConfirmed = data.settings.emailDigestEnabled;
        displayReviewDigest(true);
      }
      bindReviewActions(el);
      updateReviewActionAvailability(el);
      reviewQueueLastLoaded = new Date().toLocaleString('en-GB');
      queueStatus.textContent = '';
      return true;
    }

    const reviewEsc = value => AdminShared.escapeHtml(String(value ?? ''));

    function reviewTime(value) {
      const date = new Date(value || '');
      return Number.isFinite(date.getTime())
        ? date.toLocaleString('en-GB', { timeZone: 'Europe/London' })
        : 'Not recorded';
    }

    function reviewToday() {
      const parts = new Intl.DateTimeFormat('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone: 'Europe/London',
      }).formatToParts(new Date());
      const part = name => parts.find(item => item.type === name)?.value;
      return `${part('year')}-${part('month')}-${part('day')}`;
    }

    function reviewRecordMarkup(task) {
      return `<div class="announcement-item" data-review-task="${reviewEsc(task.id)}" data-review-revision="${reviewEsc(task.updatedAt)}">
        <div class="flex-between-mb"><strong>${reviewEsc(task.title)}</strong><span class="status-badge changed">${reviewEsc(task.status.replace('_', ' '))}</span></div>
        <p class="small">${reviewEsc(task.description)}</p>
        <label>Outcome
          <select data-review-outcome>
            <option value="">Select an outcome</option>
            ${Object.entries(outcomeLabels)
              .map(([value, label]) => `<option value="${value}">${label}</option>`)
              .join('')}
          </select>
        </label>
        <label>Review note <textarea rows="2" maxlength="4000" data-review-note placeholder="Record what you checked and why"></textarea></label>
        <div class="action-buttons"><button type="button" class="ef-cta btn btn-primary" data-review-complete>Record review</button></div>
      </div>`;
    }

    function reviewEvidenceMarkup(task) {
      const followUp = task.followUp;
      return `<p class="small"><strong>${reviewEsc(outcomeLabels[task.outcome] || 'Unknown outcome')}</strong> · Review recorded ${reviewEsc(reviewTime(task.completedAt))} by ${reviewEsc(task.completedBy || 'Not recorded')}</p>
        ${task.note ? `<p class="small">${reviewEsc(task.note)}</p>` : ''}
        ${followUp ? `<p class="small">Owner: ${reviewEsc(followUp.owner || 'Unassigned')} · Due: ${reviewEsc(followUp.dueDate || 'Not set')}</p>` : ''}
        ${followUp?.status === 'closed' ? `<p class="small"><strong>Closed</strong> ${reviewEsc(reviewTime(followUp.closedAt))} by ${reviewEsc(followUp.closedBy || 'Not recorded')}</p><p class="small">${reviewEsc(followUp.closureNote || 'No closure evidence recorded')}</p>` : ''}`;
    }

    function followUpMarkup(task) {
      const follow = task.followUp;
      const overdue =
        follow.status !== 'closed' &&
        typeof follow.dueDate === 'string' &&
        follow.dueDate < reviewToday();
      const state =
        follow.status === 'unrecorded'
          ? 'Follow-up outcome unrecorded'
          : follow.status === 'unavailable'
            ? 'Follow-up unavailable'
            : overdue
              ? 'Overdue'
              : 'Open';
      const controls =
        follow.status === 'unavailable'
          ? ''
          : `
        <div class="info-row">
          <label>Follow-up owner <input data-follow-up-owner type="text" maxlength="120" value="${reviewEsc(follow.owner)}" placeholder="Staff name or reference"></label>
          <label>Due date <input data-follow-up-due type="date" value="${reviewEsc(follow.dueDate)}"></label>
          <button type="button" class="ef-cta btn btn-secondary" data-follow-up-assign>Save owner and due date</button>
        </div>
        <label>Closure evidence <textarea rows="2" maxlength="4000" data-follow-up-note placeholder="Record the completed work or decision"></textarea></label>
        <div class="action-buttons"><button type="button" class="ef-cta btn btn-primary" data-follow-up-close>Close follow-up</button></div>`;
      return `<div class="announcement-item" data-review-task="${reviewEsc(task.id)}" data-review-revision="${reviewEsc(task.updatedAt)}">
        <div class="flex-between-mb"><strong>${reviewEsc(task.title)}</strong><span class="status-badge changed">${state}</span></div>
        ${reviewEvidenceMarkup(task)}
        ${controls}
      </div>`;
    }

    function renderReviewTasks(el, tasks) {
      const active = tasks.filter(task => task.status !== 'completed');
      const pending = tasks.filter(
        task => task.status === 'completed' && task.followUp && task.followUp.status !== 'closed'
      );
      const history = tasks.filter(
        task => task.status === 'completed' && (!task.followUp || task.followUp.status === 'closed')
      );
      el.innerHTML = `
        <h3>Review tasks (${active.length})</h3>
        ${active.map(reviewRecordMarkup).join('') || '<p class="small">No open review tasks.</p>'}
        <h3>Outstanding follow-up (${pending.length})</h3>
        ${pending.map(followUpMarkup).join('') || '<p class="small">No outstanding follow-up.</p>'}
        <details><summary>Completed reviews (${history.length})</summary>
          ${history.map(task => `<div class="announcement-item"><strong>${reviewEsc(task.title)}</strong>${reviewEvidenceMarkup(task)}</div>`).join('') || '<p class="small">No completed reviews.</p>'}
        </details>`;
    }

    function reviewMutationBody(button, card) {
      if (button.hasAttribute('data-review-complete')) {
        const outcome = card.querySelector('[data-review-outcome]').value;
        if (!outcome) {
          throw new Error('Choose a review outcome first');
        }
        return {
          status: 'completed',
          outcome,
          note: card.querySelector('[data-review-note]').value,
        };
      }
      if (button.hasAttribute('data-follow-up-assign')) {
        const owner = card.querySelector('[data-follow-up-owner]').value.trim();
        const dueDate = card.querySelector('[data-follow-up-due]').value;
        if (!owner || !dueDate) {
          throw new Error('Enter a follow-up owner and due date.');
        }
        return { followUp: { operation: 'assign', owner, dueDate } };
      }
      const note = card.querySelector('[data-follow-up-note]').value.trim();
      if (!note) {
        throw new Error('Record closure evidence first.');
      }
      return { followUp: { operation: 'close', note } };
    }

    function reviewReceiptMatches(task, id, body) {
      if (!task || task.id !== id) {
        return false;
      }
      if (!body.followUp) {
        return (
          task.status === 'completed' &&
          task.outcome === body.outcome &&
          task.note === body.note.trim() &&
          Boolean(task.completedAt && task.completedBy) &&
          (body.outcome === 'no_change' ||
            (task.followUp?.id === `${id}:follow-up` && task.followUp.status === 'open'))
        );
      }
      if (task.followUp?.id !== `${id}:follow-up`) {
        return false;
      }
      if (body.followUp.operation === 'close') {
        return (
          task.followUp.status === 'closed' &&
          task.followUp.closureNote === body.followUp.note &&
          Boolean(task.followUp.closedAt && task.followUp.closedBy)
        );
      }
      return (
        task.followUp?.status === 'open' &&
        task.followUp.owner === body.followUp.owner &&
        task.followUp.dueDate === body.followUp.dueDate
      );
    }

    function bindReviewActions(el) {
      el.querySelectorAll(
        '[data-review-complete], [data-follow-up-assign], [data-follow-up-close]'
      ).forEach(button => {
        button.addEventListener('click', async () => {
          const card = button.closest('[data-review-task]');
          const id = card.dataset.reviewTask;
          if (button.disabled || reviewPendingWrites.has(id)) {
            return;
          }
          let body = null;
          try {
            body = reviewMutationBody(button, card);
          } catch (error) {
            AdminShared.showToast(error.message, 'error');
            return;
          }
          const draft = snapshotReviewDraft(card);
          const submitted = submittedReviewFields(body);
          draft.fields = draft.fields.filter(field => !submitted.includes(field.selector));
          reviewPendingWrites.add(id);
          updateReviewActionAvailability(el);
          try {
            const receipt = await AdminShared.api(
              `/api/admin/content-reviews/${encodeURIComponent(id)}`,
              'PATCH',
              {
                ...body,
                expectedUpdatedAt: card.dataset.reviewRevision || null,
              }
            );
            if (
              receipt?.ok !== true ||
              !reviewReceiptMatches(receipt.task, id, body) ||
              typeof receipt.task.updatedAt !== 'string' ||
              receipt.task.updatedAt === card.dataset.reviewRevision
            ) {
              throw new Error('Review change could not be confirmed.');
            }
            reviewConfirmedRevisions.set(id, card.dataset.reviewRevision);
            reviewSupersededDrafts.delete(`${id}:${card.dataset.reviewRevision}`);
            if (draft.fields.length) {
              reviewReceiptDrafts.set(id, { draft, nextRevision: receipt.task.updatedAt });
            }
            AdminShared.showToast('Review evidence recorded', 'success');
            if (!(await loadReviewQueue())) {
              AdminShared.showToast(
                'Saved, but the current queue could not be refreshed.',
                'warning'
              );
            }
          } catch (error) {
            AdminShared.showToast(`Failed: ${error.message}`, 'error');
          } finally {
            reviewPendingWrites.delete(id);
            updateReviewActionAvailability(el);
          }
        });
      });
    }

    function reviewRunMessage(receipt) {
      if (!Number.isSafeInteger(receipt?.createdCount) || receipt.createdCount < 0) {
        throw new Error('Check result unavailable');
      }
      const count = receipt.createdCount;
      const created = `${count} new review task${count === 1 ? '' : 's'} created.`;
      if (receipt.outcome === 'partial' && receipt.ok === false) {
        return `Check incomplete: deployment review unavailable. ${created}`;
      }
      if (receipt.ok !== true) {
        throw new Error('Check result unavailable');
      }
      if (receipt.outcome === 'skipped' && count === 0) {
        return 'Check skipped: review automation is disabled.';
      }
      const deployment = receipt.deploymentSkipped === true ? ' Deployment review skipped.' : '';
      if (receipt.outcome === 'no_new_tasks' && count === 0) {
        return deployment
          ? 'No new monthly review tasks. Deployment review skipped.'
          : 'No new review tasks needed.';
      }
      if (receipt.outcome === 'created' && count > 0) {
        return created + deployment;
      }
      throw new Error('Check result unavailable');
    }

    document.getElementById('reviewQueueRunBtn')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      if (button.disabled) {
        return;
      }
      const status = document.getElementById('reviewRunStatus');
      button.disabled = true;
      status.textContent = 'Checking for review tasks…';
      try {
        const receipt = await AdminShared.api('/api/admin/content-reviews/run', 'POST');
        const message = reviewRunMessage(receipt);
        status.textContent = message;
        if (
          receipt.outcome !== 'partial' &&
          receipt.createdCount > 0 &&
          !(await loadReviewQueue())
        ) {
          status.textContent = `${message} Current queue could not be refreshed.`;
        }
      } catch {
        status.textContent =
          'Review task check failed. Existing tasks are unchanged on screen. Select Check again to retry.';
      } finally {
        button.disabled = false;
      }
    });
    document.getElementById('reviewEmailDigestToggle')?.addEventListener('change', async event => {
      if (reviewDigestSaving || reviewDigestConfirmed === null) {
        return;
      }
      const requested = event.target.checked;
      reviewDigestGeneration++;
      reviewDigestSaving = true;
      displayReviewDigest(false);
      let confirmed = false;
      try {
        const receipt = await AdminShared.api('/api/admin/content-reviews/settings', 'PUT', {
          emailDigestEnabled: requested,
        });
        if (receipt?.ok !== true || receipt.settings?.emailDigestEnabled !== requested) {
          throw new Error('Review email preference could not be confirmed');
        }
        reviewDigestConfirmed = requested;
        confirmed = true;
        AdminShared.showToast('Review email preference saved', 'success');
      } catch (error) {
        AdminShared.showToast(
          `Failed: ${error.message}. Refresh the review queue before retrying.`,
          'error'
        );
      } finally {
        reviewDigestSaving = false;
        reviewDigestGeneration++;
        displayReviewDigest(confirmed);
      }
    });

    const checkBtn = document.getElementById('cdCheckNowBtn');
    if (checkBtn) {
      checkBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        checkBtn.textContent = 'Checking...';
        try {
          const res = await fetch('/api/admin/content-dates/check-now', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCSRFToken() },
          });
          const data = await res.json();
          if (!res.ok || !data.success) {
            throw new Error(data.message || data.error || 'Check failed');
          }
          AdminShared.showToast(`✓ ${data.message}`, 'success');
          await loadContentDates();
        } catch (err) {
          AdminShared.showToast(`Failed: ${err.message}`, 'error');
        } finally {
          checkBtn.disabled = false;
          checkBtn.textContent = 'Check for Changes Since Review';
        }
      });
    }

    const toggle = document.getElementById('cdAutoUpdateToggle');
    if (toggle) {
      toggle.addEventListener('change', async e => {
        const enabled = e.target.checked;
        try {
          const res = await fetch('/api/admin/content-dates/schedule', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCSRFToken() },
            body: JSON.stringify({ enabled }),
          });
          const data = await res.json();
          if (!res.ok || !data.success) {
            throw new Error(data.message || data.error || 'Toggle failed');
          }
          AdminShared.showToast(`✓ Automation ${enabled ? 'enabled' : 'disabled'}`, 'success');
          document.getElementById('cdAutoUpdateLabel').textContent = enabled
            ? 'Enabled'
            : 'Disabled';
          await loadContentDates();
        } catch (err) {
          AdminShared.showToast(`Failed: ${err.message}`, 'error');
          e.target.checked = !enabled;
        }
      });
    }

    // Load when tab is clicked or if already active
    const legalDatesTabBtn = document.querySelector('[data-tab="legalDates"]');
    if (legalDatesTabBtn) {
      legalDatesTabBtn.addEventListener('click', () => {
        loadContentDates();
        loadArticleDates();
        loadReviewQueue();
      });
    }
    if (new URLSearchParams(window.location.search).get('tab') === 'legalDates') {
      loadContentDates();
      loadArticleDates();
      loadReviewQueue();
    }
  })();

  // Support ?tab= query param to activate a specific tab on load
  (function activateTabFromQuery() {
    const KNOWN_TABS = ['announcements', 'faqs', 'featured', 'legalDates'];
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab && KNOWN_TABS.includes(tab)) {
      const btn = document.querySelector(`.tab-button[data-tab="${CSS.escape(tab)}"]`);
      if (btn) {
        btn.click();
      }
    }
  })();
})();
