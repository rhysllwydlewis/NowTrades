/**
 * EventFlow Timeline Builder Component
 * Interactive drag-and-drop timeline for event planning
 */

class TimelineBuilder {
  constructor(options = {}) {
    this.options = {
      container: options.container || '#timeline-builder',
      events: options.events || [],
      editable: options.editable !== false,
      // Pages that already render their own <h1> should pass showTitle:false —
      // otherwise the component's <h2> repeats it verbatim (the timeline page
      // showed "Project schedule" twice, one directly under the other).
      showTitle: options.showTitle !== false,
      onEventAdd: options.onEventAdd || null,
      onEventUpdate: options.onEventUpdate || null,
      onEventDelete: options.onEventDelete || null,
      onEventMove: options.onEventMove || null,
    };

    this.container = null;
    this.timeline = null;
    this.draggedElement = null;
    this.timelineData = this.options.events.map((event, index) => ({
      ...event,
      id: String(event.id ?? `activity-${index}`),
    }));

    this.init();
  }

  init() {
    const containerEl =
      typeof this.options.container === 'string'
        ? document.querySelector(this.options.container)
        : this.options.container;

    if (!containerEl) {
      console.error('Timeline container not found');
      return;
    }

    this.container = containerEl;
    this.render();
    this.attachEventListeners();
    TimelineBuilder.injectStyles();
  }

  render() {
    this.container.innerHTML = `
      <div class="timeline-builder">
        <div class="timeline-header">
          ${this.options.showTitle ? '<h2>Project schedule</h2>' : ''}
          ${
            this.options.editable
              ? `
            <button class="ef-cta btn btn-primary" id="add-timeline-event">
              <span>+ Add activity</span>
            </button>
          `
              : ''
          }
        </div>
        <div class="timeline-container">
          <div class="timeline-line"></div>
          <div class="timeline-events" id="timeline-events">
            ${this.renderEvents()}
          </div>
        </div>
      </div>
    `;

    this.timeline = this.container.querySelector('.timeline-events');
  }

  renderEvents() {
    if (!this.timelineData || this.timelineData.length === 0) {
      return `
        <div class="timeline-empty">
          <p>Add a site visit, delivery or inspection to start your schedule.</p>
        </div>
      `;
    }

    // A saved drag order must survive re-rendering and reloads.
    const sortedEvents = [...this.timelineData].sort((a, b) => {
      if (Number.isInteger(a.scheduleOrder) || Number.isInteger(b.scheduleOrder)) {
        return (
          (a.scheduleOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.scheduleOrder ?? Number.MAX_SAFE_INTEGER)
        );
      }
      const timeA = new Date(a.time || a.date).getTime();
      const timeB = new Date(b.time || b.date).getTime();
      return timeA - timeB;
    });

    return sortedEvents.map((event, index) => this.renderEvent(event, index)).join('');
  }

  renderEvent(event, index) {
    const time = TimelineBuilder.formatTime(event.time || event.date);
    const duration = event.duration || '';
    const category = event.category || 'general';
    const color = TimelineBuilder.getCategoryColor(category);

    return `
      <div class="timeline-event ${this.options.editable ? 'draggable' : ''}" 
           data-id="${TimelineBuilder.escapeHtml(event.id ?? index)}"
           data-category="${TimelineBuilder.escapeHtml(category)}"
           draggable="${this.options.editable}"
           style="border-left-color: ${color}">
        <div class="timeline-event-time">${time}</div>
        <div class="timeline-event-content">
          <div class="timeline-event-header">
            <h3 class="timeline-event-title">${TimelineBuilder.escapeHtml(event.title)}</h3>
            <span class="timeline-event-duration">${TimelineBuilder.escapeHtml(duration)}</span>
          </div>
          ${
            event.description
              ? `
            <p class="timeline-event-description">${TimelineBuilder.escapeHtml(event.description)}</p>
          `
              : ''
          }
          ${
            event.supplier
              ? `
            <div class="timeline-event-supplier">
              <span class="supplier-badge">${TimelineBuilder.escapeHtml(event.supplier)}</span>
            </div>
          `
              : ''
          }
        </div>
        ${
          this.options.editable
            ? `
          <div class="timeline-event-actions">
            <button class="btn-icon" data-action="edit" data-id="${TimelineBuilder.escapeHtml(event.id ?? index)}" title="Edit" aria-label="Edit ${TimelineBuilder.escapeHtml(event.title || 'event')}">
              ✏️
            </button>
            <button class="btn-icon" data-action="delete" data-id="${TimelineBuilder.escapeHtml(event.id ?? index)}" title="Delete" aria-label="Delete ${TimelineBuilder.escapeHtml(event.title || 'event')}">
              🗑️
            </button>
          </div>
        `
            : ''
        }
      </div>
    `;
  }

  attachEventListeners() {
    // Bind to the current render, not the permanent host, to avoid duplicate actions.
    const root = this.container.querySelector('.timeline-builder');
    // Add event button
    const addBtn = this.container.querySelector('#add-timeline-event');
    if (addBtn) {
      addBtn.addEventListener('click', () => this.showEventModal());
    }

    // Event actions (edit, delete)
    root.addEventListener('click', e => {
      const action = e.target.closest('[data-action]');
      if (action) {
        const eventId = action.dataset.id;
        const actionType = action.dataset.action;

        if (actionType === 'edit') {
          this.editEvent(eventId);
        } else if (actionType === 'delete') {
          this.deleteEvent(eventId, action);
        }
      }
    });

    // Drag and drop
    if (this.options.editable) {
      this.setupDragAndDrop();
    }
  }

  setupDragAndDrop() {
    this.timeline.addEventListener('dragstart', e => {
      if (e.target.classList.contains('timeline-event')) {
        this.draggedElement = e.target;
        e.target.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      }
    });

    this.timeline.addEventListener('dragend', e => {
      if (e.target.classList.contains('timeline-event')) {
        e.target.classList.remove('dragging');
        this.draggedElement = null;
      }
    });

    this.timeline.addEventListener('dragover', e => {
      e.preventDefault();
      const afterElement = this.getDragAfterElement(e.clientY);
      const dragging = this.container.querySelector('.dragging');

      if (dragging && this.timeline) {
        if (afterElement === null) {
          this.timeline.appendChild(dragging);
        } else {
          this.timeline.insertBefore(dragging, afterElement);
        }
      }
    });

    this.timeline.addEventListener('drop', e => {
      e.preventDefault();
      this.reorderEvents();
    });
  }

  getDragAfterElement(y) {
    const draggableElements = [...this.timeline.querySelectorAll('.timeline-event:not(.dragging)')];

    return draggableElements.reduce(
      (closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;

        if (offset < 0 && offset > closest.offset) {
          return { offset, element: child };
        }
        return closest;
      },
      { offset: Number.NEGATIVE_INFINITY }
    ).element;
  }

  reorderEvents() {
    const eventElements = [...this.timeline.querySelectorAll('.timeline-event')];
    const newOrder = eventElements.map(el => el.dataset.id);

    // Reorder timelineData based on new DOM order
    this.timelineData = newOrder
      .map(id => {
        return this.timelineData.find(e => String(e.id) === id);
      })
      .filter(Boolean)
      .map((event, scheduleOrder) => ({ ...event, scheduleOrder }));

    if (this.options.onEventMove) {
      this.options.onEventMove(this.timelineData);
    }
  }

  showEventModal(event = null) {
    const isEdit = Boolean(event);
    const modal = document.createElement('div');
    modal.className = 'modal-overlay active schedule-editor';
    modal.innerHTML = `
      <div class="schedule-panel">
        <div class="modal-header">
          <h2 id="timeline-event-modal-title">${isEdit ? 'Edit activity' : 'Add activity'}</h2>
          <button type="button" class="modal-close" aria-label="Close" data-close-schedule>×</button>
        </div>
        <form id="event-form" class="modal-body">
          <div class="form-group">
            <label for="event-title">Activity title *</label>
            <input type="text" id="event-title" name="title" required value="${event ? TimelineBuilder.escapeHtml(event.title) : ''}">
          </div>
          <div class="form-group">
            <label for="event-time">Time *</label>
            <input type="datetime-local" id="event-time" name="time" required value="${event ? TimelineBuilder.formatDateTimeLocal(event.time || event.date) : ''}">
          </div>
          <div class="form-group">
            <label for="event-duration">Duration</label>
            <input type="text" id="event-duration" name="duration" placeholder="e.g., 2h, 30min" value="${TimelineBuilder.escapeHtml(event?.duration || '')}">
          </div>
          <div class="form-group">
            <label for="event-category">Category</label>
            <select id="event-category" name="category">
              <option value="general" ${event?.category === 'general' ? 'selected' : ''}>General</option>
              <option value="survey" ${event?.category === 'survey' ? 'selected' : ''}>Survey</option>
              <option value="delivery" ${event?.category === 'delivery' ? 'selected' : ''}>Delivery</option>
              <option value="installation" ${event?.category === 'installation' ? 'selected' : ''}>Installation</option>
              <option value="inspection" ${event?.category === 'inspection' ? 'selected' : ''}>Inspection</option>
              <option value="handover" ${event?.category === 'handover' ? 'selected' : ''}>Handover</option>
              <option value="other" ${event?.category === 'other' ? 'selected' : ''}>Other</option>
            </select>
          </div>
          <div class="form-group">
            <label for="event-description">Description</label>
            <textarea id="event-description" name="description" rows="3">${event ? TimelineBuilder.escapeHtml(event.description || '') : ''}</textarea>
          </div>
          <div class="form-group">
            <label for="event-supplier">Tradesperson (optional)</label>
            <input type="text" id="event-supplier" name="supplier" value="${event ? TimelineBuilder.escapeHtml(event.supplier || '') : ''}">
          </div>
          <div class="modal-footer">
            <button type="button" class="ef-cta btn btn-secondary" data-close-schedule>Cancel</button>
            <button type="submit" class="ef-cta btn btn-primary">${isEdit ? 'Update' : 'Add'} activity</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(modal);
    modal.querySelectorAll('[data-close-schedule]').forEach(button => {
      button.addEventListener('click', () => modal.remove());
    });
    if (window.EFModalA11y) {
      window.EFModalA11y.enhance(modal, { labelledBy: 'timeline-event-modal-title' });
    }

    // Handle form submission
    const form = modal.querySelector('#event-form');
    form.addEventListener('submit', e => {
      e.preventDefault();
      const formData = new FormData(form);
      const eventData = {
        id: event?.id || Date.now().toString(),
        title: formData.get('title'),
        time: formData.get('time'),
        duration: formData.get('duration'),
        category: formData.get('category'),
        description: formData.get('description'),
        supplier: formData.get('supplier'),
      };

      if (isEdit) {
        this.updateEvent(event.id, eventData);
      } else {
        this.addEvent(eventData);
      }

      modal.remove();
    });

    // Close on overlay click
    modal.addEventListener('click', e => {
      if (e.target === modal) {
        modal.remove();
      }
    });
  }

  addEvent(eventData) {
    this.timelineData.push(eventData);
    this.render();
    this.attachEventListeners();

    if (this.options.onEventAdd) {
      this.options.onEventAdd(eventData);
    }
  }

  updateEvent(eventId, eventData) {
    const index = this.timelineData.findIndex(e => e.id === eventId);
    if (index !== -1) {
      this.timelineData[index] = { ...this.timelineData[index], ...eventData };
      this.render();
      this.attachEventListeners();

      if (this.options.onEventUpdate) {
        this.options.onEventUpdate(eventData);
      }
    }
  }

  editEvent(eventId) {
    const event = this.timelineData.find(e => String(e.id) === String(eventId));
    if (event) {
      this.showEventModal(event);
    }
  }

  deleteEvent(eventId, opener) {
    if (document.getElementById('timeline-delete-confirm')) {
      return;
    }
    const dialog = document.createElement('dialog');
    dialog.id = 'timeline-delete-confirm';
    dialog.className = 'timeline-delete-confirm';
    dialog.setAttribute('aria-labelledby', 'timeline-delete-title');
    dialog.setAttribute('aria-describedby', 'timeline-delete-help');
    dialog.innerHTML = `
      <form method="dialog">
        <h2 id="timeline-delete-title">Delete activity?</h2>
        <p id="timeline-delete-help">This removes the activity from your project schedule.</p>
        <div class="form-actions">
          <button type="submit" class="cta secondary" value="cancel" autofocus>Cancel</button>
          <button type="submit" class="cta" value="delete">Delete activity</button>
        </div>
      </form>
    `;
    dialog.addEventListener(
      'close',
      () => {
        const confirmed = dialog.returnValue === 'delete';
        dialog.remove();
        if (!confirmed) {
          opener?.focus();
          return;
        }
        this.timelineData = this.timelineData.filter(e => String(e.id) !== String(eventId));
        this.render();
        this.attachEventListeners();
        this.container.querySelector('#add-timeline-event')?.focus();
        this.options.onEventDelete?.(eventId);
      },
      { once: true }
    );
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  static formatTime(dateStr) {
    // Legacy/partial timeline items may carry no time at all. Without a
    // guard, new Date(undefined).toLocaleTimeString() renders the literal
    // string "Invalid Date" straight into the UI.
    if (!dateStr) {
      return '';
    }
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  }

  static formatDateTimeLocal(dateStr) {
    const date = new Date(dateStr);
    if (!dateStr || !Number.isFinite(date.getTime())) {
      return '';
    }
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  }

  static getCategoryColor(category) {
    const colors = {
      general: '#94A3B8',
      survey: '#10283A',
      delivery: '#3b82f6',
      installation: '#F59E0B',
      inspection: '#8B5CF6',
      handover: '#EC4899',
      other: '#6B7280',
    };
    return colors[category] || colors.general;
  }

  static escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  static injectStyles() {
    if (document.getElementById('timeline-builder-styles')) {
      return;
    }

    const styles = document.createElement('style');
    styles.id = 'timeline-builder-styles';
    styles.textContent = `
      .timeline-delete-confirm {
        width: min(28rem, calc(100% - 2rem));
        border: 1px solid #d2dce1;
        border-radius: 16px;
        padding: 1rem;
        background: #fff;
        color: #142c3d;
      }
      .timeline-delete-confirm::backdrop { background: rgba(15, 23, 42, 0.5); }
      .timeline-delete-confirm .form-actions { flex-wrap: wrap; }
      .schedule-editor.modal-overlay.active {
        display: flex;
        position: fixed;
        inset: 0;
        z-index: 20000;
        padding: 12px;
        align-items: center;
        justify-content: center;
        background: rgba(15, 23, 42, 0.5);
      }
      .schedule-editor .schedule-panel {
        width: min(100%, 520px);
        max-height: calc(100dvh - 32px);
        overflow-y: auto;
        overscroll-behavior: contain;
        background: #fff;
        border-radius: 16px;
        color: #142c3d;
      }
      .schedule-editor #event-form {
        overflow: visible;
        padding: 16px;
      }
      .schedule-editor .modal-footer {
        flex-wrap: wrap;
        padding: 12px 0;
      }
      .schedule-editor .modal-header {
        gap: 12px;
        padding: 16px;
      }
      .schedule-editor .modal-header h2 {
        min-width: 0;
        margin: 0;
      }
      /* A close icon is not a full-width primary action on narrow screens. */
      .schedule-editor .modal-close {
        flex: 0 0 44px;
        width: 44px;
        height: 44px;
        min-width: 44px;
        min-height: 44px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        margin: 0;
        padding: 0;
        font-size: 1.5rem;
      }
      .schedule-editor .form-group { margin-bottom: 12px; }
      .schedule-editor .form-group :is(input, textarea, select) {
        width: 100%;
        min-width: 0;
        min-height: 44px;
        box-sizing: border-box;
      }

      .timeline-builder {
        max-width: 900px;
        margin: 0 auto;
        padding: 20px;
      }

      .timeline-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 12px;
        margin-bottom: 30px;
      }

      /* At phone widths "Project schedule" + "+ Add activity" cannot share a
         row: the heading was shrinking to two lines and colliding with the
         button (gap: 0). Stack them instead. */
      @media (max-width: 640px) {
        .timeline-header {
          flex-direction: column;
          align-items: stretch;
          gap: 10px;
          margin-bottom: 18px;
        }

        .timeline-header h2 {
          margin: 0;
          font-size: 1.25rem;
        }
      }

      .timeline-header h2 {
        margin: 0;
      }

      .timeline-container {
        position: relative;
        padding-left: 40px;
      }

      .timeline-line {
        position: absolute;
        left: 15px;
        top: 0;
        bottom: 0;
        width: 2px;
        background: linear-gradient(to bottom, var(--ink, #0B8073), var(--accent, #13B6A2));
      }

      .timeline-events {
        display: flex;
        flex-direction: column;
        gap: 20px;
      }

      .timeline-event {
        position: relative;
        background: white;
        border-radius: 12px;
        padding: 20px;
        border-left: 4px solid var(--ink, #0b8073);
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
        transition: all 0.3s ease;
      }

      .timeline-event::before {
        content: '';
        position: absolute;
        left: -44px;
        top: 24px;
        width: 12px;
        height: 12px;
        background: currentColor;
        border-radius: 50%;
        border: 2px solid white;
      }

      .timeline-event.draggable {
        cursor: move;
      }

      .timeline-event.dragging {
        opacity: 0.5;
      }

      .timeline-event:hover {
        transform: translateX(4px);
        box-shadow: 0 4px 12px rgba(15, 23, 42, 0.12);
      }

      .timeline-event-time {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--ink, #0B8073);
        margin-bottom: 8px;
      }

      .timeline-event-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
        margin-bottom: 8px;
      }

      .timeline-event-title {
        font-size: 1.125rem;
        font-weight: 600;
        margin: 0;
        color: var(--ink-dark, #0f172a);
      }

      .timeline-event-duration {
        font-size: 0.875rem;
        color: #64748B;
        white-space: nowrap;
      }

      .timeline-event-description {
        font-size: 0.875rem;
        color: #475569;
        margin: 8px 0;
        line-height: 1.6;
      }

      .timeline-event-supplier {
        margin-top: 12px;
      }

      .supplier-badge {
        display: inline-block;
        padding: 4px 12px;
        background: rgba(11, 128, 115, 0.1);
        color: var(--ink, #0B8073);
        border-radius: 12px;
        font-size: 0.875rem;
        font-weight: 500;
      }

      .timeline-event-actions {
        position: absolute;
        top: 16px;
        right: 16px;
        display: flex;
        gap: 8px;
      }

      .btn-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        height: 44px;
        min-width: 44px;
        flex: 0 0 auto;
        background: none;
        border: none;
        padding: 6px;
        cursor: pointer;
        border-radius: 8px;
        transition: background 0.2s;
        font-size: 1rem;
        line-height: 1;
      }

      .btn-icon:focus-visible {
        outline: 2px solid var(--ink, #0b8073);
        outline-offset: 2px;
      }

      .btn-icon:hover {
        background: rgba(148, 163, 184, 0.1);
      }

      .timeline-empty {
        text-align: center;
        padding: 60px 20px;
        color: #64748B;
      }

      @media (max-width: 640px) {
        .timeline-container {
          padding-left: 30px;
        }

        .timeline-line {
          left: 10px;
        }

        .timeline-event::before {
          left: -34px;
        }

        .timeline-event {
          padding: 16px;
        }

        .timeline-event-actions {
          position: static;
          margin-top: 12px;
          justify-content: flex-end;
        }
      }
    `;
    document.head.appendChild(styles);
  }

  getData() {
    return this.timelineData;
  }

  setData(events) {
    this.timelineData = events;
    this.render();
    this.attachEventListeners();
  }

  destroy() {
    if (this.container) {
      this.container.innerHTML = '';
    }
  }
}

// Export for use in modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = TimelineBuilder;
}
