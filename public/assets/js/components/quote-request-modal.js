/**
 * Quote Request Modal Component
 * Form for requesting quotes from suppliers
 */

import { trackQuoteRequestSubmitted } from '../utils/analytics.js';

class QuoteRequestModal {
  constructor() {
    this.isOpen = false;
    this.container = null;
    this.suppliers = [];
    this.showingSuccess = false;
    this.submitting = false;
    this.pendingSubmission = null;
    this.previouslyFocused = null;
  }

  /**
   * Get CSRF token from cookie
   */
  static getCsrfToken() {
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const [name, value] = cookie.trim().split('=');
      if (name === 'csrf') {
        return value;
      }
    }
    return null;
  }

  /**
   * Initialize the modal
   */
  init() {
    this.createModal();
    this.attachEventListeners();

    // ESC to close and Tab focus trap (registered once; survives modal rebuilds)
    document.addEventListener('keydown', e => this.handleKeydown(e));

    // Listen for custom event to open modal
    window.addEventListener('openQuoteRequestModal', e => {
      this.open(e.detail?.items || []);
    });
  }

  /**
   * Create modal element
   */
  createModal() {
    const modal = document.createElement('div');
    modal.id = 'quote-request-modal';
    modal.className = 'quote-modal';
    // Closed state: inert so it is out of the tab order and hidden from assistive
    // technology. role/aria-modal are only applied while open (see setOpenState) -
    // adding role="dialog" at insertion time would also trip keyboard-nav.js's
    // MutationObserver, which installs a page-wide focus trap for new dialogs.
    modal.setAttribute('inert', '');
    modal.setAttribute('aria-labelledby', 'quote-modal-title');
    modal.innerHTML = `
      <div class="quote-modal-overlay"></div>
      <div class="quote-modal-content">
        <div class="quote-modal-header">
          <h2 id="quote-modal-title">Request Quotes</h2>
          <button class="ef-cta quote-modal-close-btn" aria-label="Close">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div class="quote-modal-body">
          <form id="quote-request-form">
            <div class="quote-suppliers-list" id="quote-suppliers-list">
              <!-- Suppliers will be listed here -->
            </div>

            <div class="form-group">
              <label for="quote-name">Your Name *</label>
              <input type="text" id="quote-name" name="name" autocomplete="name" maxlength="120" required />
            </div>

            <div class="form-group">
              <label for="quote-email">Email *</label>
              <input type="email" id="quote-email" name="email" autocomplete="email" maxlength="254" required />
            </div>

            <div class="form-group">
              <label for="quote-phone">Phone (optional)</label>
              <input type="tel" id="quote-phone" name="phone" autocomplete="tel" maxlength="40" />
            </div>

            <div class="form-group">
              <label for="quote-event-type">Job Type *</label>
              <select id="quote-event-type" name="eventType" required>
                <option value="">Select job type</option><option value="Repair">Repair</option><option value="Maintenance">Maintenance</option><option value="Installation">Installation</option><option value="Renovation">Renovation</option><option value="Emergency call-out">Emergency call-out</option><option value="Inspection">Inspection</option><option value="Other">Other</option>
              </select>
            </div>

            <div class="form-group">
              <label for="quote-event-date">Preferred Start Date (optional)</label>
              <input type="date" id="quote-event-date" name="eventDate" />
            </div>

            <div class="form-group">
              <label for="quote-location">Property Location *</label>
              <input type="text" id="quote-location" name="location" maxlength="100" required placeholder="Town or postcode" />
            </div>

            <div class="form-group">
              <label for="quote-budget">Budget *</label>
              <select id="quote-budget" name="budget" required>
                <option value="">Select budget range</option>
                <option value="Under £100">Under £100</option><option value="£100 - £500">£100 - £500</option><option value="£500 - £1,000">£500 - £1,000</option>
                <option value="£1,000 - £2,000">£1,000 - £2,000</option>
                <option value="£2,000 - £5,000">£2,000 - £5,000</option>
                <option value="£5,000 - £10,000">£5,000 - £10,000</option>
                <option value="Over £10,000">Over £10,000</option>
                <option value="Flexible">Flexible</option>
              </select>
            </div>

            <div class="form-group">
              <label for="quote-notes">Description of work</label>
              <textarea id="quote-notes" name="notes" rows="4" maxlength="4000" required placeholder="Describe the work, access, urgency and any relevant details."></textarea>
            </div>

            <div class="quote-modal-actions">
              <button type="button" class="ef-cta btn btn-secondary" id="quote-cancel-btn">Cancel</button>
              <button type="submit" class="ef-cta btn btn-primary" id="quote-submit-btn">
                <span id="quote-submit-text">Send Requests</span>
                <span id="quote-submit-spinner" class="spinner" style="display: none;"></span>
              </button>
            </div>
          </form>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    this.container = modal;
    this.initialBodyHtml = modal.querySelector('.quote-modal-body').innerHTML;
  }

  /**
   * Attach event listeners
   */
  attachEventListeners() {
    // Close button
    const closeBtn = this.container.querySelector('.quote-modal-close-btn');
    closeBtn.addEventListener('click', () => this.close());

    // Overlay click
    const overlay = this.container.querySelector('.quote-modal-overlay');
    overlay.addEventListener('click', () => this.close());

    this.attachFormListeners();
  }

  /**
   * Attach listeners to the form view (re-run after the success view is replaced)
   */
  attachFormListeners() {
    const cancelBtn = this.container.querySelector('#quote-cancel-btn');
    cancelBtn.addEventListener('click', () => this.close());

    const form = this.container.querySelector('#quote-request-form');
    form.addEventListener('submit', e => {
      e.preventDefault();
      this.submitRequest();
    });
  }

  /**
   * Toggle the dialog's accessibility state without touching the DOM tree
   */
  setOpenState(open) {
    if (open) {
      this.container.removeAttribute('inert');
      this.container.setAttribute('role', 'dialog');
      this.container.setAttribute('aria-modal', 'true');
    } else {
      this.container.setAttribute('inert', '');
      this.container.removeAttribute('role');
      this.container.removeAttribute('aria-modal');
    }
  }

  /**
   * Escape-to-close and keep Tab focus inside the open dialog
   */
  handleKeydown(e) {
    if (!this.isOpen) {
      return;
    }
    if (e.key === 'Escape') {
      this.close();
      return;
    }
    if (e.key !== 'Tab') {
      return;
    }
    const focusable = Array.from(
      this.container.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
      )
    ).filter(el => el.offsetParent !== null);
    if (focusable.length === 0) {
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!this.container.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /**
   * Escape text for safe interpolation into HTML
   */
  static escapeHtml(value) {
    const div = document.createElement('div');
    div.textContent = value === null || value === undefined ? '' : String(value);
    return div.innerHTML;
  }

  /**
   * Render suppliers list
   */
  renderSuppliers() {
    const listContainer = this.container.querySelector('#quote-suppliers-list');

    if (this.suppliers.length === 0) {
      listContainer.innerHTML = '<p>No tradespeople selected</p>';
      return;
    }

    listContainer.innerHTML = `
      <p class="quote-suppliers-count">Requesting quotes from ${this.suppliers.length} ${this.suppliers.length === 1 ? 'tradesperson' : 'tradespeople'}:</p>
      <ul class="quote-suppliers">
        ${this.suppliers
          .map(
            s => `
          <li class="quote-supplier-item">
            <strong>${QuoteRequestModal.escapeHtml(s.name)}</strong>
            ${s.category ? `<span class="quote-supplier-category">${QuoteRequestModal.escapeHtml(s.category)}</span>` : ''}
          </li>
        `
          )
          .join('')}
      </ul>
    `;
  }

  /**
   * Submit quote request
   */
  static async fetchWithTimeout(url, options, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      const data = await response.json();
      return { response, data };
    } finally {
      clearTimeout(timer);
    }
  }

  static async prepareCsrfToken() {
    const existing = QuoteRequestModal.getCsrfToken();
    if (existing) {
      return existing;
    }
    const { response, data } = await QuoteRequestModal.fetchWithTimeout(
      '/api/v1/csrf-token',
      { credentials: 'same-origin', cache: 'no-store' },
      15000
    );
    const token = QuoteRequestModal.getCsrfToken() || data.csrfToken || data.token;
    if (!response.ok || !token) {
      throw new Error('Unable to prepare a secure request. Please try again.');
    }
    return token;
  }

  buildRequestData(form) {
    const formData = new FormData(form);
    const requestData = {
      name: formData.get('name').trim(),
      email: formData.get('email'),
      phone: formData.get('phone'),
      eventType: formData.get('eventType'),
      eventDate: formData.get('eventDate'),
      location: formData.get('location').trim(),
      budget: formData.get('budget'),
      notes: formData.get('notes').trim(),
      suppliers: this.suppliers.map(s => ({
        supplierId: s.id,
        supplierName: s.name,
        category: s.category,
      })),
    };
    if (!requestData.name || !requestData.location || !requestData.notes) {
      throw new Error('Enter your name, property location and description of work.');
    }
    return requestData;
  }

  setSubmitting(submitting) {
    this.submitting = submitting;
    if (submitting) {
      this.container.setAttribute('aria-busy', 'true');
      this.container.querySelector('.quote-error')?.remove();
    } else {
      this.container.removeAttribute('aria-busy');
    }
    for (const selector of ['.quote-modal-close-btn', '#quote-cancel-btn', '#quote-submit-btn']) {
      const button = this.container.querySelector(selector);
      if (button) {
        button.disabled = submitting;
      }
    }
    const text = this.container.querySelector('#quote-submit-text');
    const spinner = this.container.querySelector('#quote-submit-spinner');
    if (text) {
      text.style.display = submitting ? 'none' : 'inline';
    }
    if (spinner) {
      spinner.style.display = submitting ? 'inline-block' : 'none';
    }
  }

  async withIdempotencyKey(requestData) {
    const auth = await window.AuthStateManager?.init();
    this.customerAccount = auth?.user?.role === 'customer';
    if (!auth?.user?.id || typeof window.crypto?.randomUUID !== 'function') {
      this.pendingSubmission = null;
      return requestData;
    }
    const signature = JSON.stringify(requestData);
    if (
      this.pendingSubmission?.userId !== auth.user.id ||
      this.pendingSubmission.signature !== signature
    ) {
      this.pendingSubmission = { userId: auth.user.id, signature, key: window.crypto.randomUUID() };
    }
    return { ...requestData, idempotencyKey: this.pendingSubmission.key };
  }

  static async sendQuote(requestData) {
    const token = await QuoteRequestModal.prepareCsrfToken();
    const { response, data } = await QuoteRequestModal.fetchWithTimeout(
      '/api/v1/quote-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        credentials: 'include',
        body: JSON.stringify(requestData),
      },
      30000
    );
    if (!response.ok || !data.success) {
      throw new Error(data.error || 'Failed to submit request');
    }
    return data;
  }

  handleSubmissionSuccess(result, requestData) {
    try {
      trackQuoteRequestSubmitted(this.suppliers.length, requestData.eventType);
    } catch {
      // Analytics must not turn a successful submission into a retry.
    }
    const count = Number(result.data?.suppliersCount);
    this.showSuccess(Number.isInteger(count) && count > 0 ? count : this.suppliers.length);
  }

  handleSubmissionError(error) {
    console.error('Quote request error:', error);
    const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
    const timeoutMessage = this.pendingSubmission
      ? 'The connection timed out. Try again without changing the form to check whether the request was received.'
      : 'The connection timed out. Your request may have been received; check your enquiries before retrying.';
    const message = timedOut
      ? timeoutMessage
      : error.message || 'Failed to submit quote request. Please try again.';
    this.showError(message);
  }

  async submitRequest() {
    if (this.submitting || !this.isOpen || !this.suppliers.length) {
      return;
    }
    const form = this.container.querySelector('#quote-request-form');
    if (!form || !form.reportValidity()) {
      return;
    }
    this.setSubmitting(true);
    try {
      const requestData = await this.withIdempotencyKey(this.buildRequestData(form));
      const result = await QuoteRequestModal.sendQuote(requestData);
      this.pendingSubmission = null;
      this.handleSubmissionSuccess(result, requestData);
    } catch (error) {
      this.handleSubmissionError(error);
    } finally {
      this.setSubmitting(false);
    }
  }

  /**
   * Show error message
   */
  showError(message) {
    const modalBody = this.container.querySelector('.quote-modal-body');

    // Create error message element
    const errorDiv = document.createElement('div');
    errorDiv.className = 'quote-error';
    modalBody.querySelector('.quote-error')?.remove();
    errorDiv.setAttribute('role', 'alert');
    const messageElement = document.createElement('p');
    messageElement.textContent = String(message);
    errorDiv.append(messageElement);
    errorDiv.style.cssText =
      'padding: 16px; margin-bottom: 16px; background: #ffebee; border: 1px solid #f44336; border-radius: 6px; color: #c62828; text-align: center;';

    // Insert at top of modal body
    modalBody.insertBefore(errorDiv, modalBody.firstChild);

    errorDiv.tabIndex = -1;
    errorDiv.focus();
  }

  /**
   * Show success message
   */
  showSuccess(supplierCount) {
    const modalBody = this.container.querySelector('.quote-modal-body');
    this.showingSuccess = true;
    modalBody.innerHTML = `
      <div class="quote-success">
        <div class="quote-success-icon">✓</div>
        <h3>Quote Requests Sent!</h3>
        <p>Your quote request has been sent to ${supplierCount} ${supplierCount === 1 ? 'tradesperson' : 'tradespeople'}.</p>
        <p>The tradespeople can respond to your enquiry. Response times vary by business.</p>
        <div class="quote-success-actions">
          <button class="ef-cta btn btn-secondary" id="quote-success-close">Close</button>
          ${this.customerAccount
            ? '<a href="/dashboard/customer#customer-quotes" class="btn btn-primary">View your quote requests</a>'
            : '<a href="/suppliers" class="btn btn-primary">Back to Search</a>'}
        </div>
      </div>
    `;

    // Attach close button
    const closeBtn = modalBody.querySelector('#quote-success-close');
    closeBtn.addEventListener('click', () => this.close());
    if (this.isOpen) {
      closeBtn.focus();
    }
  }

  /**
   * Open modal
   */
  open(items = []) {
    if (this.submitting || this.isOpen || !Array.isArray(items) || !items.some(item => item?.id)) {
      return;
    }
    this.container.querySelector('.quote-error')?.remove();
    // After a successful send the form was replaced by the success view;
    // restore it in place so a second request starts from a working form.
    if (this.showingSuccess) {
      this.container.querySelector('.quote-modal-body').innerHTML = this.initialBodyHtml;
      this.showingSuccess = false;
      this.attachFormListeners();
    }

    // Convert items to suppliers format
    this.suppliers = [
      ...new Map(items.filter(item => item?.id).map(item => [item.id, item])).values(),
    ].map(item => ({
      id: item.id,
      name: item.name,
      category: item.category,
    }));

    this.previouslyFocused = document.activeElement;
    this.isOpen = true;
    this.setOpenState(true);
    this.container.classList.add('open');
    this.renderSuppliers();
    this.previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeBtn = this.container.querySelector('.quote-modal-close-btn');
    if (closeBtn) {
      closeBtn.focus();
    }
  }

  /**
   * Close modal
   */
  close() {
    if (this.submitting || !this.isOpen) {
      return;
    }
    this.isOpen = false;
    this.setOpenState(false);
    this.container.classList.remove('open');
    document.body.style.overflow = this.previousBodyOverflow || '';

    // Reset form and start a new intentional submission when reopened.
    this.pendingSubmission = null;
    const form = this.container.querySelector('#quote-request-form');
    if (form) {
      form.reset();
    }

    if (this.previouslyFocused && typeof this.previouslyFocused.focus === 'function') {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
  }
}

// Initialize on DOM ready
function initQuoteRequestModal() {
  const modal = new QuoteRequestModal();
  modal.init();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initQuoteRequestModal, { once: true });
} else {
  initQuoteRequestModal();
}

export default QuoteRequestModal;
