/**
 * Calendar View for Events
 * Integrates FullCalendar to display user events, saved public events,
 * and personal calendar entries (meetings / events / appointments).
 *
 * Clicking an empty day cell (or the "Add Entry" button in the card header)
 * opens a modal so customers can quickly record a meeting, event, or appointment.
 * Clicking a personal entry offers a delete confirmation.
 */

'use strict';
(function () {
  // ── Toast ─────────────────────────────────────────────────────────────────

  /**
   * Show a brief success/error toast in the top-right of the screen.
   * @param {string} message
   * @param {'success'|'error'} [type='success']
   */

  /** A date as YYYY-MM-DD in the visitor's own time zone (toISOString would use UTC). */
  function localIsoDate(date) {
    const pad = number => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function calendarDay(value) {
    if (/^\d{4}-\d{2}-\d{2}$/u.test(String(value || ''))) {
      return value;
    }
    if (!value) {
      return '';
    }
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? localIsoDate(date) : '';
  }

  /** A date said in full, for a screen reader: "Saturday 19 June 2027". */
  function longDate(date) {
    return date.toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }

  function displayTitle(value) {
    const title = String(value || '').trim();
    return title ? title.charAt(0).toUpperCase() + title.slice(1) : '';
  }

  function showToast(message, type) {
    const toast = document.createElement('div');
    toast.className = `cal-toast cal-toast--${type || 'success'}`;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
    // A live region is announced when its text changes, not when it is inserted already holding
    // text, so the message goes in a moment after the (empty) region is on the page.
    setTimeout(() => {
      toast.textContent = message;
    }, 50);
    // Animate in
    requestAnimationFrame(() => toast.classList.add('cal-toast--visible'));
    // Auto-remove
    setTimeout(() => {
      toast.classList.remove('cal-toast--visible');
      setTimeout(() => {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
        }
      }, 300);
    }, 3000);
  }

  function calendarAccountHeader() {
    const id = window.__EF_DASHBOARD_USER__?.id;
    return typeof id === 'string' && id ? { 'X-Calendar-Account': id } : {};
  }

  let dismissEntryPopup = null;

  // ── Modal ─────────────────────────────────────────────────────────────────

  /**
   * Lazily create (and cache) the entry-creation modal in the document.
   * @returns {HTMLElement} The modal overlay element.
   */
  function ensureModal() {
    const MODAL_ID = 'cal-entry-modal';
    const existing = document.getElementById(MODAL_ID);
    if (existing) {
      return existing;
    }

    const overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    overlay.className = 'cal-entry-modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'cal-entry-modal-title');

    overlay.innerHTML = `
      <div class="cal-entry-modal" role="document">
        <div class="cal-entry-modal__header">
          <h2 class="cal-entry-modal__title" id="cal-entry-modal-title">Add Calendar Entry</h2>
          <button type="button" class="ef-cta cal-entry-modal__close" aria-label="Close dialog">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M4 4l12 12M16 4L4 16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
        </div>
        <form class="cal-entry-modal__form" id="cal-entry-form" novalidate>
          <div class="cal-entry-modal__field">
            <label for="cal-entry-title" class="cal-entry-modal__label">Title <span aria-hidden="true">*</span></label>
            <input type="text" id="cal-entry-title" name="title" class="cal-entry-modal__input" maxlength="100" required aria-required="true" placeholder="e.g. Kitchen fitter visit">
          </div>
          <div class="cal-entry-modal__field">
            <label for="cal-entry-type" class="cal-entry-modal__label">Type <span aria-hidden="true">*</span></label>
            <select id="cal-entry-type" name="type" class="cal-entry-modal__input" required aria-required="true">
              <option value="">— Select type —</option>
              <option value="meeting">Meeting</option>
              <option value="event">Event</option>
              <option value="appointment">Appointment</option>
            </select>
          </div>
          <div class="cal-entry-modal__row">
            <div class="cal-entry-modal__field">
              <label for="cal-entry-date" class="cal-entry-modal__label">Date <span aria-hidden="true">*</span></label>
              <input type="date" id="cal-entry-date" name="date" class="cal-entry-modal__input" required aria-required="true">
            </div>
            <div class="cal-entry-modal__field">
              <label for="cal-entry-time" class="cal-entry-modal__label">Time <span class="cal-entry-modal__optional">(optional)</span></label>
              <input type="time" id="cal-entry-time" name="time" class="cal-entry-modal__input">
            </div>
          </div>
          <div class="cal-entry-modal__field">
            <label for="cal-entry-description" class="cal-entry-modal__label">Notes <span class="cal-entry-modal__optional">(optional)</span></label>
            <textarea id="cal-entry-description" name="description" class="cal-entry-modal__textarea" maxlength="500" rows="3" placeholder="Any additional notes…"></textarea>
          </div>
          <div id="cal-entry-error" class="cal-entry-modal__error" role="alert" aria-live="polite" style="display:none;"></div>
          <div class="cal-entry-modal__actions">
            <button type="button" class="ef-cta cal-entry-modal__btn cal-entry-modal__btn--cancel">Cancel</button>
            <button type="submit" class="ef-cta cal-entry-modal__btn cal-entry-modal__btn--save" id="cal-entry-save-btn">
              <span class="cal-entry-save-label">Add Entry</span>
              <span class="cal-entry-save-spinner" style="display:none;" aria-hidden="true">⏳</span>
            </button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(overlay);

    // Close on overlay backdrop click
    overlay.addEventListener('click', e => {
      if (e.target === overlay) {
        closeModal(overlay);
      }
    });

    // Close on Escape key
    overlay.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        closeModal(overlay);
      }
    });

    overlay.querySelector('.cal-entry-modal__close').addEventListener('click', () => {
      closeModal(overlay);
    });
    overlay.querySelector('.cal-entry-modal__btn--cancel').addEventListener('click', () => {
      closeModal(overlay);
    });

    return overlay;
  }

  function readEntryForm(fields, errorEl) {
    const payload = {
      title: fields.title.value.trim(),
      type: fields.type.value,
      date: fields.date.value,
      time: fields.time.value || null,
      description: fields.description?.value.trim() || '',
    };
    for (const [name, message] of [
      ['title', 'Please enter a title.'],
      ['type', 'Please select an entry type.'],
      ['date', 'Please select a date.'],
    ]) {
      if (!payload[name]) {
        showModalError(errorEl, message);
        fields[name].focus();
        return null;
      }
    }
    return payload;
  }

  function setEntrySaving(overlay, saving, isEditing) {
    overlay._saving = saving;
    for (const button of overlay.querySelectorAll(
      '.cal-entry-modal__close, .cal-entry-modal__btn--cancel, #cal-entry-save-btn'
    )) {
      button.disabled = saving;
    }
    const label = overlay.querySelector('.cal-entry-save-label');
    if (label) {
      const idleLabel = isEditing ? 'Save Changes' : 'Add Entry';
      label.textContent = saving ? 'Saving…' : idleLabel;
    }
    const spinner = overlay.querySelector('.cal-entry-save-spinner');
    if (spinner) {
      spinner.style.display = saving ? '' : 'none';
    }
  }

  function currentEditorOwner() {
    const user = window.__EF_DASHBOARD_USER__;
    return typeof user?.id === 'string' && user.role === 'customer' ? user.id : '';
  }

  function refuseChangedEditor(overlay, owner) {
    if (owner && currentEditorOwner() === owner) {
      return false;
    }
    overlay.querySelector('form').reset();
    closeModal(overlay, true);
    showToast('Your signed-in account changed. Reopen your calendar before saving.', 'error');
    return true;
  }

  async function saveCalendarEntry(payload, entryToEdit, owner) {
    const url = entryToEdit
      ? `/api/me/calendar-entries/${encodeURIComponent(entryToEdit.id)}`
      : '/api/me/calendar-entries';
    const response = await fetch(url, {
      method: entryToEdit ? 'PUT' : 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': getCsrfTokenFromPage(),
        'X-Calendar-Account': owner,
      },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (
      !response.ok ||
      result?.ok !== true ||
      typeof result.entry?.id !== 'string' ||
      !result.entry.id.trim() ||
      (entryToEdit && result.entry.id !== entryToEdit.id)
    ) {
      throw Error(
        result?.error || (entryToEdit ? 'Failed to update entry' : 'Failed to save entry')
      );
    }
    return result.entry;
  }

  function personalCalendarEvent(entry) {
    const color = getEntryColor(entry.type);
    return {
      id: entry.id,
      title: displayTitle(entry.title),
      start: entry.time ? `${entry.date}T${entry.time}` : entry.date,
      allDay: !entry.time,
      backgroundColor: color,
      borderColor: color,
      extendedProps: {
        entryType: entry.type,
        description: entry.description,
        personalEntry: true,
        rawEntry: entry,
      },
    };
  }

  async function showSavedEntry(calendarInstance, entry, isEditing) {
    if (!calendarInstance) {
      const container = document.getElementById('events-calendar');
      if (container) {
        await renderFallbackCalendar(container);
      }
      return;
    }
    const item = personalCalendarEvent(entry);
    const existing = isEditing && calendarInstance.getEventById(entry.id);
    if (existing) {
      existing.setProp('title', item.title);
      existing.setStart(item.start);
      existing.setAllDay(item.allDay);
      existing.setProp('backgroundColor', item.backgroundColor);
      existing.setProp('borderColor', item.borderColor);
      for (const [name, value] of Object.entries(item.extendedProps)) {
        existing.setExtendedProp(name, value);
      }
    } else {
      calendarInstance.addEvent(item);
    }
    renderNextUpFromCalendar(calendarInstance);
  }

  /**
   * Open the Add/Edit modal.
   *
   * @param {HTMLElement}   overlay         - The modal overlay element from ensureModal()
   * @param {string}        [dateStr]        - Pre-fill the date field (YYYY-MM-DD)
   * @param {Object|null}   [calendarInstance] - FullCalendar instance (or null in fallback mode)
   * @param {Object|null}   [entryToEdit]   - If provided, the modal opens in edit mode
   *   with fields pre-filled from entryToEdit and submits a PUT instead of POST.
   * @param {Element|null}  [returnFocusTo] - Where focus goes when the modal closes; defaults to
   *   whatever had focus when it opened (the entry popover that offered "Edit" is already gone).
   */
  function openModal(overlay, dateStr, calendarInstance, entryToEdit = null, returnFocusTo = null) {
    if (overlay._saving) {
      return;
    }
    const titleInput = overlay.querySelector('#cal-entry-title');
    const typeSelect = overlay.querySelector('#cal-entry-type');
    const dateInput = overlay.querySelector('#cal-entry-date');
    const timeInput = overlay.querySelector('#cal-entry-time');
    const descInput = overlay.querySelector('#cal-entry-description');
    const errorEl = overlay.querySelector('#cal-entry-error');
    const form = overlay.querySelector('#cal-entry-form');
    const modalTitle = overlay.querySelector('#cal-entry-modal-title');
    const saveBtn = overlay.querySelector('#cal-entry-save-btn');
    const saveLabel = saveBtn ? saveBtn.querySelector('.cal-entry-save-label') : null;

    const isEditing = Boolean(entryToEdit);
    const editorOwner = currentEditorOwner();

    // Abort any submit listener from a previous open (prevents stacking)
    if (overlay._submitAC) {
      overlay._submitAC.abort();
    }
    const ac = new AbortController();
    overlay._submitAC = ac;

    // Set modal title and submit button label to match add/edit mode
    if (modalTitle) {
      modalTitle.textContent = isEditing ? 'Edit Calendar Entry' : 'Add Calendar Entry';
    }
    if (saveLabel) {
      saveLabel.textContent = isEditing ? 'Save Changes' : 'Add Entry';
    }

    // Reset form, then pre-fill if editing
    form.reset();
    if (isEditing) {
      titleInput.value = entryToEdit.title || '';
      typeSelect.value = entryToEdit.type || '';
      dateInput.value = entryToEdit.date || '';
      timeInput.value = entryToEdit.time || '';
      if (descInput) {
        descInput.value = entryToEdit.description || '';
      }
    } else if (dateStr) {
      dateInput.value = dateStr;
    }

    if (errorEl) {
      errorEl.style.display = 'none';
      errorEl.textContent = '';
    }

    overlay.style.display = 'flex';
    overlay.removeAttribute('hidden');
    // A <div> overlay does not hold Tab or give focus back by itself.
    if (window.EFOverlayFocus) {
      window.EFOverlayFocus.trap(overlay, returnFocusTo);
    }

    const fields = {
      title: titleInput,
      type: typeSelect,
      date: dateInput,
      time: timeInput,
      description: descInput,
    };
    // An open modal has one submit listener; closing it aborts that listener.
    form.addEventListener(
      'submit',
      async event => {
        event.preventDefault();
        if (overlay._saving || refuseChangedEditor(overlay, editorOwner)) {
          return;
        }
        const payload = readEntryForm(fields, errorEl);
        if (!payload) {
          return;
        }
        setEntrySaving(overlay, true, isEditing);
        if (errorEl) {
          errorEl.style.display = 'none';
          errorEl.textContent = '';
        }
        const entry = await saveCalendarEntry(payload, entryToEdit, editorOwner).catch(error => {
          if (!refuseChangedEditor(overlay, editorOwner)) {
            showModalError(errorEl, error.message || 'Could not save the entry. Please try again.');
          }
          setEntrySaving(overlay, false, isEditing);
          return null;
        });
        if (!entry) {
          return;
        }
        // The server has committed the entry. A rendering failure is not a
        // failed save and must never let the same draft submit again.
        try {
          if (refuseChangedEditor(overlay, editorOwner)) {
            return;
          }
          closeModal(overlay, true);
          await showSavedEntry(calendarInstance, entry, isEditing);
          if (currentEditorOwner() === editorOwner) {
            const action = isEditing ? 'updated' : 'added to your calendar';
            showToast(`"${payload.title}" ${action}`, 'success');
          }
        } catch {
          if (currentEditorOwner() === editorOwner) {
            showToast('Entry saved. Refresh your calendar to see the change.', 'success');
          }
        } finally {
          setEntrySaving(overlay, false, isEditing);
        }
      },
      { signal: ac.signal }
    );

    // Focus the title field for keyboard accessibility
    setTimeout(() => titleInput.focus(), 60);
  }

  function closeModal(overlay, saved = false) {
    if (overlay._saving && !saved) {
      return;
    }
    // Clean up any pending submit listener
    if (overlay._submitAC) {
      overlay._submitAC.abort();
      overlay._submitAC = null;
    }
    // Hand focus back first: once the overlay is display:none the browser drops focus to <body>.
    if (window.EFOverlayFocus) {
      window.EFOverlayFocus.release(overlay, document.getElementById('cal-add-entry-btn'));
    }
    overlay.style.display = 'none';
    overlay.setAttribute('hidden', '');
  }

  function showModalError(errorEl, message) {
    if (!errorEl) {
      return;
    }
    errorEl.textContent = message;
    errorEl.style.display = 'block';
  }

  /** Read CSRF token from the page (meta tag → global → cookie). */
  function getCsrfTokenFromPage() {
    if (window.__CSRF_TOKEN__) {
      return window.__CSRF_TOKEN__;
    }
    const meta = document.querySelector('meta[name="csrf-token"]');
    if (meta && meta.getAttribute('content')) {
      return meta.getAttribute('content');
    }
    const match = document.cookie.match(/(?:^|;\s*)(?:csrf|csrfToken)=([^;]+)/);
    if (match) {
      try {
        return decodeURIComponent(match[1]);
      } catch (_) {
        return match[1];
      }
    }
    return '';
  }

  // ── Next-up summary ──────────────────────────────────────────────────────

  /** The start of a calendar item as a Date: a Date as given, a whole day as that local day, else parsed. */
  function parseItemStart(event, allDay) {
    if (event.start instanceof Date) {
      return event.start;
    }
    if (allDay && typeof event.start === 'string') {
      const [year, month, day] = event.start.split('-').map(Number);
      return new Date(year, month - 1, day);
    }
    return new Date(event.start);
  }

  function normalizeCalendarItem(event) {
    // A date with no time of day ("2027-06-19", or FullCalendar's all-day flag) is a whole day. It
    // is read as that local day, not as midnight UTC, which London shows as 01:00 in summer.
    const allDay =
      event.allDay === true ||
      (typeof event.start === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(event.start));
    const start = parseItemStart(event, allDay);
    if (Number.isNaN(start.getTime())) {
      return null;
    }
    return {
      id: event.id,
      title: event.title || 'Untitled entry',
      start,
      allDay,
      type:
        event.extendedProps?.entryType ||
        (event.extendedProps?.publicEvent ? 'public event' : event.type || 'event'),
      location: event.extendedProps?.location || event.location || '',
      color:
        event.backgroundColor || event.borderColor || getEntryColor(event.extendedProps?.entryType),
    };
  }

  function formatDateTime(date, allDay) {
    if (allDay) {
      return date.toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
    return date.toLocaleString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/London',
    });
  }

  /** True while the item has not finished: a whole-day item counts until the day is over. */
  function isUpcoming(item, now) {
    if (!item) {
      return false;
    }
    if (item.allDay) {
      return (
        new Date(item.start.getFullYear(), item.start.getMonth(), item.start.getDate() + 1) > now
      );
    }
    return item.start >= now;
  }

  function renderNextUpSummary(rawEvents, incomplete = false) {
    const panel = document.getElementById('calendar-next-up');
    if (!panel) {
      return;
    }

    const now = new Date();
    const next = (rawEvents || [])
      .map(normalizeCalendarItem)
      .filter(item => isUpcoming(item, now))
      .sort((a, b) => a.start - b.start)[0];

    const body = panel.querySelector('.customer-calendar-next-up__body');
    if (!body) {
      return;
    }

    if (!next) {
      body.textContent = incomplete
        ? 'Upcoming entries could not be fully checked. Retry to see the complete calendar.'
        : 'No upcoming meetings, appointments, or events yet. Add one above and it will appear here.';
      return;
    }

    const location = next.location
      ? `<div class="customer-calendar-next-up__meta">📍 ${escapeHtml(next.location)}</div>`
      : '';
    body.innerHTML = `
      <div><span class="customer-calendar-next-up__badge" style="--cal-color:${escapeHtml(next.color)};">${escapeHtml(next.type)}</span><span class="customer-calendar-next-up__title">${escapeHtml(next.title)}</span></div>
      <div class="customer-calendar-next-up__meta">${escapeHtml(formatDateTime(next.start, next.allDay))}</div>
      ${location}
    `;
  }

  function renderNextUpFromCalendar(calendarInstance) {
    if (!calendarInstance) {
      return;
    }
    renderNextUpSummary(calendarInstance.getEvents(), calendarInstance._ntIncomplete === true);
  }

  // ── Entry actions popover ─────────────────────────────────────────────────

  /**
   * Show a small inline popover offering Edit and Delete actions for a personal
   * calendar entry.  The popover is anchored near the clicked element.
   *
   * Edit opens the modal pre-filled with the entry's current data and submits
   * a PUT request on save.  Delete shows an inline confirmation before calling
   * the DELETE endpoint.
   *
   * @param {HTMLElement}  anchorEl         - Element to anchor the popover near
   * @param {Object}       entry            - The raw calendar entry object
   * @param {Object|null}  calendarInstance - FullCalendar instance (or null)
   * @param {HTMLElement}  modal            - The modal overlay from ensureModal()
   */
  function showEntryActions(anchorEl, entry, calendarInstance, modal) {
    // Close the previous popup and clean up its outside-click listener.
    dismissEntryPopup?.();

    const pop = document.createElement('div');
    pop.className = 'cal-delete-popover ef-cal-popup';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Entry actions');
    pop.innerHTML = `
      <p class="cal-delete-popover__msg">${escapeHtml(entry.title)}</p>
      <div class="cal-delete-popover__actions">
        <button type="button" class="ef-cta cal-delete-popover__btn cal-delete-popover__btn--edit">Edit</button>
        <button type="button" class="ef-cta cal-delete-popover__btn cal-delete-popover__btn--delete">Delete</button>
      </div>
    `;
    document.body.appendChild(pop);

    // Position near the anchor
    const rect = anchorEl.getBoundingClientRect();
    const popWidth = 220;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popWidth - 8));
    pop.style.left = `${left}px`;
    pop.style.width = `${popWidth}px`;
    const positionPopup = () => {
      const height = pop.getBoundingClientRect().height;
      const preferred =
        rect.bottom + 6 + height <= window.innerHeight - 8
          ? rect.bottom + 6
          : rect.top - height - 6;
      pop.style.top = `${Math.max(8, Math.min(preferred, window.innerHeight - height - 8))}px`;
    };
    positionPopup();

    // Trap first focus on the Edit button
    setTimeout(() => pop.querySelector('.cal-delete-popover__btn--edit')?.focus(), 50);

    // Closing from the keyboard (Escape, Keep) puts focus back on the entry it was opened from;
    // a click elsewhere leaves focus where the person put it.
    const dismiss = (refocus = false) => {
      if (pop.parentNode) {
        pop.parentNode.removeChild(pop);
      }
      document.removeEventListener('click', outsideClick, true);
      if (dismissEntryPopup === dismiss) {
        dismissEntryPopup = null;
      }
      if (refocus === true && anchorEl.isConnected && typeof anchorEl.focus === 'function') {
        anchorEl.focus({ preventScroll: true });
      }
    };

    dismissEntryPopup = dismiss;

    function outsideClick(e) {
      if (!pop.contains(e.target) && e.target !== anchorEl) {
        dismiss();
      }
    }

    pop.querySelector('.cal-delete-popover__btn--edit').addEventListener('click', () => {
      dismiss();
      openModal(modal, null, calendarInstance, entry, anchorEl);
    });

    pop.querySelector('.cal-delete-popover__btn--delete').addEventListener('click', () => {
      // Replace popover content with inline delete confirmation
      pop.innerHTML = `
        <p class="cal-delete-popover__msg">Delete <strong>${escapeHtml(entry.title)}</strong>?</p>
        <div class="cal-delete-popover__actions">
          <button type="button" class="ef-cta cal-delete-popover__btn cal-delete-popover__btn--cancel">Keep</button>
          <button type="button" class="ef-cta cal-delete-popover__btn cal-delete-popover__btn--confirm">Delete</button>
        </div>
      `;

      positionPopup();
      pop
        .querySelector('.cal-delete-popover__btn--cancel')
        .addEventListener('click', () => dismiss(true));

      pop.querySelector('.cal-delete-popover__btn--confirm').addEventListener('click', async () => {
        dismiss();
        try {
          const csrfToken = getCsrfTokenFromPage();
          const resp = await fetch(`/api/me/calendar-entries/${encodeURIComponent(entry.id)}`, {
            method: 'DELETE',
            credentials: 'include',
            headers: { 'X-CSRF-Token': csrfToken, ...calendarAccountHeader() },
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || data.ok !== true) {
            throw new Error(data.error || 'Failed to delete entry');
          }
          // Remove from calendar UI
          if (calendarInstance) {
            const ev = calendarInstance.getEventById(entry.id);
            if (ev) {
              ev.remove();
            }
            renderNextUpFromCalendar(calendarInstance);
          } else {
            // Fallback list mode: remove the row or refresh the list
            const listItem = anchorEl.closest('.cal-fallback-item');
            if (listItem) {
              listItem.remove();
              const calEl = document.getElementById('events-calendar');
              if (calEl) {
                await renderFallbackCalendar(calEl);
              }
            }
          }
          // The entry that held focus is gone; keep keyboard users in the calendar card.
          if (!document.activeElement || document.activeElement === document.body) {
            document.getElementById('cal-add-entry-btn')?.focus();
          }
          showToast('Entry deleted', 'success');
        } catch (err) {
          showToast(err.message || 'Could not delete entry', 'error');
        }
      });

      setTimeout(() => pop.querySelector('.cal-delete-popover__btn--cancel')?.focus(), 50);
    });

    pop.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        dismiss(true);
      }
    });

    // Defer the outside-click listener so this click doesn't immediately close
    setTimeout(() => {
      if (pop.isConnected) {
        document.addEventListener('click', outsideClick, true);
      }
    }, 50);
  }

  // ── Calendar initialisation ───────────────────────────────────────────────

  /**
   * Build a lightweight month grid used when the FullCalendar CDN is unavailable.
   * It keeps the dashboard visibly calendar-shaped instead of collapsing to an empty message.
   */
  function buildFallbackMonth(entries, monthStart) {
    const today = new Date();
    const gridStart = new Date(monthStart);
    gridStart.setDate(monthStart.getDate() - monthStart.getDay());

    const byDay = new Map();
    entries.forEach(entry => {
      const entryDate = calendarDay(entry.date);
      if (!entryDate) {
        return;
      }
      if (!byDay.has(entryDate)) {
        byDay.set(entryDate, []);
      }
      byDay.get(entryDate).push(entry);
    });

    const cells = [];
    const cursor = new Date(gridStart);
    for (let i = 0; i < 42; i += 1) {
      const key = localIsoDate(cursor);
      const dayEntries = byDay.get(key) || [];
      const muted = cursor.getMonth() !== monthStart.getMonth();
      const isToday = key === localIsoDate(today);
      cells.push(`
        <button type="button" class="cal-fallback-day ${muted ? 'cal-fallback-day--muted' : ''} ${isToday ? 'cal-fallback-day--today' : ''}" data-date="${key}" aria-label="Add calendar entry for ${formatDate(key)}">
          <span class="cal-fallback-day__num">${cursor.getDate()}</span>
          <span class="cal-fallback-day__events">
            ${dayEntries
              .slice(0, 2)
              .map(
                entry =>
                  `<span class="cal-fallback-day__event" style="--cal-event-color:${entry.color || getEntryColor(entry.type)}">${escapeHtml(entry.title)}</span>`
              )
              .join('')}
            ${dayEntries.length > 2 ? `<span class="cal-fallback-day__more">+${dayEntries.length - 2} more</span>` : ''}
          </span>
        </button>`);
      cursor.setDate(cursor.getDate() + 1);
    }

    return `
      <section class="cal-fallback-month" aria-label="Calendar month">
        <div class="cal-fallback-month__header">
          <h3 class="cal-fallback-month__title" id="cal-fallback-month-title">${monthStart.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h3>
          <div class="cal-fallback-month__controls" role="group" aria-label="Choose month">
            <button type="button" class="cdh-btn cdh-btn--secondary" aria-label="Previous month" aria-describedby="cal-fallback-month-title" data-month-step="-1"><span aria-hidden="true">‹</span></button>
            <button type="button" class="cdh-btn cdh-btn--secondary" aria-describedby="cal-fallback-month-title" data-month-step="0">Today</button>
            <button type="button" class="cdh-btn cdh-btn--secondary" aria-label="Next month" aria-describedby="cal-fallback-month-title" data-month-step="1"><span aria-hidden="true">›</span></button>
          </div>
        </div>
        <div class="cal-fallback-month__weekdays" aria-hidden="true">
          ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => `<span>${day}</span>`).join('')}
        </div>
        <div class="cal-fallback-month__grid">${cells.join('')}</div>
      </section>`;
  }

  // Keep the visible month across a save or retry, never the account's entries.
  const fallbackMonths = new WeakMap();

  function createFallbackMonth(container, entries) {
    const host = document.createElement('div');
    const today = new Date();
    let month = fallbackMonths.get(container) || new Date(today.getFullYear(), today.getMonth(), 1);
    host.innerHTML = buildFallbackMonth(entries, month);
    host.addEventListener('click', event => {
      const control = event.target.closest('[data-month-step]');
      if (control) {
        const step = Number(control.dataset.monthStep);
        const anchor = step === 0 ? new Date() : month;
        month = new Date(anchor.getFullYear(), anchor.getMonth() + step, 1);
        fallbackMonths.set(container, month);
        host.innerHTML = buildFallbackMonth(entries, month);
        host.querySelector(`[data-month-step="${step}"]`).focus({ preventScroll: true });
        return;
      }
      const day = event.target.closest('.cal-fallback-day');
      if (day) {
        openModal(ensureModal(), day.dataset.date, null);
      }
    });
    return host;
  }

  function showCalendarLoadStatus(container, failedSources) {
    const status = document.getElementById('calendar-load-status');
    if (!status) {
      return;
    }
    status.replaceChildren();
    status.hidden = failedSources.length === 0;
    if (status.hidden) {
      return;
    }
    status.append(
      document.createTextNode(
        `Could not load ${failedSources.join(', ')}. Calendar may be incomplete. `
      )
    );
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'cdh-link';
    retry.textContent = 'Try again';
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        container._calendarInstance?.destroy();
        container._calendarInstance = null;
        await initCalendarView(container.id);
        if (status.hidden) {
          document.getElementById('cdh-calendar-title')?.focus();
        }
      } catch {
        status.hidden = false;
        retry.disabled = false;
      }
    });
    status.append(retry);
  }

  async function fetchFallbackCalendarItems() {
    const calendarItems = [];
    const failedSources = [];
    let personalEntries = [];

    try {
      const response = await fetch('/api/v1/me/plans', { credentials: 'include' });
      if (!response.ok) {
        throw Error('Projects unavailable');
      }
      const data = await response.json();
      if (!Array.isArray(data.plans)) {
        throw Error('Projects unavailable');
      }
      data.plans.forEach(plan => {
        const date = plan.eventDate || plan.date;
        if (!date) {
          return;
        }
        calendarItems.push({
          id: plan.id,
          title: displayTitle(plan.name || plan.eventName || plan.title || 'Untitled Event'),
          date,
          time: '',
          type: 'event plan',
          color: getEventColor(plan.eventType || plan.type),
          start: date,
          backgroundColor: getEventColor(plan.eventType || plan.type),
          extendedProps: {
            entryType: 'event plan',
            location: plan.location || '',
            description: plan.description || '',
          },
        });
      });
    } catch {
      failedSources.push('projects');
    }

    try {
      const response = await fetch('/api/v1/public-calendar/events/saved', {
        credentials: 'include',
      });
      if (!response.ok) {
        throw Error('Saved public events unavailable');
      }
      const data = await response.json();
      if (!Array.isArray(data.events)) {
        throw Error('Saved public events unavailable');
      }
      data.events.forEach(event => {
        if (!event.startDate) {
          return;
        }
        const deleted =
          event.deleted === true || event.status === 'deleted' || event.isDeleted === true;
        calendarItems.push({
          id: `pce_${event.id}`,
          title: displayTitle(event.title || 'Public Event'),
          date: calendarDay(event.startDate),
          time: '',
          type: deleted ? 'removed public event' : 'public',
          color: deleted ? '#9ca3af' : '#7c3aed',
          start: event.startDate,
          backgroundColor: deleted ? '#9ca3af' : '#7c3aed',
          extendedProps: {
            entryType: deleted ? 'removed public event' : 'public',
            location: event.location || '',
            description: deleted
              ? event.warning ||
                'This saved public event has been removed from the shared calendar.'
              : event.description || '',
            deletedEvent: deleted,
          },
        });
      });
    } catch {
      failedSources.push('saved public events');
    }

    try {
      const response = await fetch('/api/me/calendar-entries', {
        credentials: 'include',
        headers: calendarAccountHeader(),
      });
      if (!response.ok) {
        throw Error('Personal entries unavailable');
      }
      const data = await response.json();
      if (!Array.isArray(data.entries)) {
        throw Error('Personal entries unavailable');
      }
      personalEntries = data.entries.sort((a, b) => a.date.localeCompare(b.date));
      personalEntries.forEach(entry => {
        calendarItems.push({
          ...entry,
          date: entry.date,
          time: entry.time || '',
          type: entry.type,
          color: getEntryColor(entry.type),
          // No time of day means a whole day, which is shown as a date.
          start: entry.time ? `${entry.date}T${entry.time}` : entry.date,
          backgroundColor: getEntryColor(entry.type),
          extendedProps: {
            entryType: entry.type,
            description: entry.description,
            personalEntry: true,
          },
        });
      });
    } catch {
      failedSources.push('personal entries');
    }

    calendarItems.sort((a, b) =>
      String(a.start || a.date).localeCompare(String(b.start || b.date))
    );
    return { calendarItems, personalEntries, failedSources };
  }

  /**
   * Render a fallback list-style calendar when FullCalendar is not available.
   * Shows existing personal entries and keeps the "Add Entry" button working.
   */
  async function renderFallbackCalendar(container) {
    // Mark the viewport so the min-height is not applied
    container.classList.add('fc-fallback');

    const { calendarItems, personalEntries, failedSources } = await fetchFallbackCalendarItems();
    showCalendarLoadStatus(container, failedSources);

    renderNextUpSummary(
      calendarItems.map(item => ({
        id: item.id,
        title: item.title,
        // No time of day means a whole day, which is shown as a date.
        start: item.start || (item.time ? `${item.date}T${item.time}` : item.date),
        backgroundColor: item.backgroundColor || item.color || getEntryColor(item.type),
        extendedProps: item.extendedProps || {
          entryType: item.type,
          description: item.description,
        },
      })),
      failedSources.length > 0
    );

    const fallbackWrap = document.createElement('div');
    fallbackWrap.className = 'cal-fallback-wrap';
    fallbackWrap.appendChild(createFallbackMonth(container, calendarItems));

    const listEl = document.createElement('ul');
    listEl.className = 'cal-fallback-list';

    if (personalEntries.length === 0) {
      listEl.innerHTML = `
        <li class="cal-fallback-empty">
          <div class="cal-fallback-empty__icon">📅</div>
          <p class="cal-fallback-empty__text">${failedSources.includes('personal entries') ? 'Personal entries could not be loaded.' : 'No personal entries yet. Choose a day or add an entry.'}</p>
        </li>
      `;
      fallbackWrap.appendChild(listEl);
      container.replaceChildren(fallbackWrap);
      return;
    }

    personalEntries.forEach(entry => {
      const li = document.createElement('li');
      li.className = 'cal-fallback-item';
      const color = getEntryColor(entry.type);
      const timeStr = entry.time ? ` at ${entry.time}` : '';
      li.innerHTML = `
        <span class="cal-fallback-item__dot" style="background:${color};"></span>
        <span class="cal-fallback-item__date">${formatDate(entry.date)}${timeStr}</span>
        <span class="cal-fallback-item__badge cal-entry-badge cal-entry-badge--${escapeHtml(entry.type)}">${escapeHtml(entry.type)}</span>
        <span class="cal-fallback-item__title">${escapeHtml(entry.title)}</span>
        <button type="button" class="ef-cta cal-fallback-item__edit" aria-label="Edit ${escapeHtml(entry.title)}" data-id="${escapeHtml(entry.id)}">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M10 2l2 2-7 7H3v-2l7-7z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>
        </button>
        <button type="button" class="ef-cta cal-fallback-item__delete" aria-label="Delete ${escapeHtml(entry.title)}" data-id="${escapeHtml(entry.id)}" data-title="${escapeHtml(entry.title)}">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
      `;
      // Store raw entry data on the li for edit pre-fill
      li._calEntry = entry;
      listEl.appendChild(li);
    });

    fallbackWrap.appendChild(listEl);
    container.replaceChildren(fallbackWrap);

    // Handle edits and deletes in fallback mode

    listEl.addEventListener('click', e => {
      const editBtn = e.target.closest('.cal-fallback-item__edit');
      if (editBtn) {
        const li = editBtn.closest('.cal-fallback-item');
        const entry = li ? li._calEntry : null;
        if (entry) {
          openModal(ensureModal(), null, null, entry);
        }
        return;
      }
      const btn = e.target.closest('.cal-fallback-item__delete');
      if (!btn) {
        return;
      }
      const entry = btn.closest('.cal-fallback-item')?._calEntry;
      if (entry) {
        showEntryActions(btn, entry, null, ensureModal());
      }
    });
  }

  /** Format an ISO date string to a human-friendly string, e.g. "25 Mar 2026" */
  function formatDate(dateStr) {
    if (!dateStr) {
      return '';
    }
    try {
      return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
    } catch (_) {
      return dateStr;
    }
  }

  /**
   * Initialize calendar view
   * @param {string} containerId - ID of the container element
   * @param {Object} options - Configuration options
   */
  async function initCalendarView(containerId, options = {}) {
    const container = document.getElementById(containerId);
    if (!container) {
      console.warn(`Calendar container #${containerId} not found`);
      return;
    }

    // Pre-create the modal so it's ready immediately on first click
    const modal = ensureModal();

    // Wire the header "Add Entry" button to open the modal
    const headerAddBtn = document.getElementById('cal-add-entry-btn');
    if (headerAddBtn && !headerAddBtn._calWired) {
      headerAddBtn._calWired = true;
      headerAddBtn.addEventListener('click', () => {
        const today = localIsoDate(new Date());
        openModal(modal, today, container._calendarInstance || null);
      });
    }

    // Check if FullCalendar is loaded; render fallback list if not
    if (typeof FullCalendar === 'undefined') {
      console.warn('FullCalendar not available — rendering fallback list view');
      await renderFallbackCalendar(container);
      return;
    }

    // Fetch plan events from API
    let events = [];
    const failedSources = [];
    try {
      const response = await fetch('/api/v1/me/plans', {
        credentials: 'include',
      });

      if (!response.ok) {
        throw new Error('Failed to fetch plans');
      }

      const data = await response.json();
      if (!Array.isArray(data.plans)) {
        throw Error('Unexpected projects response');
      }
      // A plan with no date has no place on a calendar.
      events = data.plans
        .filter(plan => plan.eventDate || plan.date)
        .map(plan => ({
          id: plan.id,
          title: displayTitle(plan.name || plan.eventName || plan.title || 'Untitled Event'),
          start: plan.eventDate || plan.date,
          description: plan.description || '',
          type: plan.eventType || plan.type || 'event',
          location: plan.location || '',
          backgroundColor: getEventColor(plan.eventType || plan.type),
          borderColor: getEventColor(plan.eventType || plan.type),
          extendedProps: {
            planId: plan.id,
            description: plan.description || '',
            location: plan.location || '',
          },
        }));
    } catch (error) {
      console.error('Error fetching events:', error);
      failedSources.push('projects');
    }

    // Load saved public calendar events (distinct purple colour)
    try {
      const pubRes = await fetch('/api/v1/public-calendar/events/saved', {
        credentials: 'include',
      });
      if (!pubRes.ok) {
        throw Error('Saved public events unavailable');
      }
      const pubData = await pubRes.json();
      if (!Array.isArray(pubData.events)) {
        throw Error('Saved public events unavailable');
      }
      const pubEvents = pubData.events.map(ev => {
        const deleted = ev.deleted === true || ev.status === 'deleted' || ev.isDeleted === true;
        return {
          id: `pce_${ev.id}`,
          title: displayTitle(ev.title || 'Public Event'),
          start: ev.startDate,
          end: ev.endDate || undefined,
          url: deleted ? '' : `/events/${encodeURIComponent(ev.slug || ev.id)}`,
          backgroundColor: deleted ? '#9ca3af' : '#7c3aed',
          borderColor: deleted ? '#ef4444' : '#6d28d9',
          textColor: '#fff',
          extendedProps: {
            description: deleted
              ? ev.warning || 'This saved public event has been removed from the shared calendar.'
              : ev.description || '',
            location: ev.location || '',
            publicEvent: true,
            deletedEvent: deleted,
          },
        };
      });
      events = events.concat(pubEvents);
    } catch {
      failedSources.push('saved public events');
    }

    // Load personal calendar entries (meetings / events / appointments)
    try {
      const entryRes = await fetch('/api/me/calendar-entries', {
        credentials: 'include',
        headers: calendarAccountHeader(),
      });
      if (!entryRes.ok) {
        throw Error('Personal entries unavailable');
      }
      const entryData = await entryRes.json();
      if (!Array.isArray(entryData.entries)) {
        throw Error('Personal entries unavailable');
      }
      const entryEvents = entryData.entries.map(personalCalendarEvent);
      events = events.concat(entryEvents);
    } catch {
      failedSources.push('personal entries');
    }
    showCalendarLoadStatus(container, failedSources);

    // Mark container as loaded so CSS can apply the full min-height
    container.classList.add('fc-loaded');

    // Initialize FullCalendar
    /**
     * Hides FullCalendar's prev/next arrow glyphs from assistive tech. They are role="img" spans
     * with no label; the buttons around them already carry the accessible name.
     */
    const hideDecorativeIcons = () => {
      container
        .querySelectorAll('.fc-icon')
        .forEach(icon => icon.setAttribute('aria-hidden', 'true'));
    };

    const calendar = new FullCalendar.Calendar(container, {
      datesSet: hideDecorativeIcons,
      initialView: options.initialView || 'dayGridMonth',
      headerToolbar: {
        left: 'prev,next today',
        center: 'title',
        right: 'dayGridMonth,timeGridWeek,listWeek',
      },
      buttonText: {
        today: 'Today',
        month: 'Month',
        week: 'Week',
        list: 'List',
      },
      events,
      expandRows: false,
      contentHeight: 'auto',
      selectable: true,
      nowIndicator: true,
      // Open the "Add Entry" modal when the user clicks a day cell
      dateClick(info) {
        openModal(modal, info.dateStr, calendar);
      },
      eventClick(info) {
        info.jsEvent.preventDefault();
        // Personal entries: show edit/delete action popover instead of navigating
        if (info.event.extendedProps.personalEntry) {
          const rawEntry = info.event.extendedProps.rawEntry || {
            id: info.event.id,
            title: displayTitle(info.event.title),
          };
          showEntryActions(info.el, rawEntry, calendar, modal);
          return;
        }
        // A plan opens its editor on the dashboard (the older /plan page does not take a plan id).
        if (info.event.extendedProps.planId) {
          document.dispatchEvent(
            new CustomEvent('cdh:edit-plan', {
              detail: { planId: info.event.extendedProps.planId },
            })
          );
          return;
        }
        if (info.event.url) {
          window.location.href = info.event.url;
        }
      },
      eventDidMount(info) {
        // Tooltip with event details on hover
        const desc = info.event.extendedProps.description;
        const loc = info.event.extendedProps.location;
        const entryType = info.event.extendedProps.entryType;
        const deletedEvent = info.event.extendedProps.deletedEvent;
        if (desc || loc || entryType || deletedEvent) {
          const tooltip = document.createElement('div');
          tooltip.className = 'calendar-tooltip';

          const typeLabel = deletedEvent
            ? '<span class="cal-entry-badge" style="background:#fee2e2;color:#991b1b;">Removed public event</span><br>'
            : entryType
              ? `<span class="cal-entry-badge cal-entry-badge--${escapeHtml(entryType)}">${escapeHtml(entryType)}</span><br>`
              : '';
          const actionHint = entryType
            ? '<br><small style="color:#9ca3af;font-size:0.75rem;">Click to edit or delete</small>'
            : '';
          tooltip.innerHTML = `
            ${typeLabel}
            <strong>${escapeHtml(info.event.title)}</strong>
            ${loc ? `<br><small>📍 ${escapeHtml(loc)}</small>` : ''}
            ${desc ? `<br><small style="color:#6b7280;">${escapeHtml(String(desc).substring(0, 120))}${String(desc).length > 120 ? '…' : ''}</small>` : ''}
            ${actionHint}
          `;

          info.el.addEventListener('mouseenter', () => {
            document.body.appendChild(tooltip);
            const rect = info.el.getBoundingClientRect();
            tooltip.style.left = `${Math.min(rect.left, window.innerWidth - 280)}px`;
            tooltip.style.top = `${rect.bottom + 6}px`;
            tooltip.classList.add('is-visible');
          });

          info.el.addEventListener('mouseleave', () => {
            tooltip.classList.remove('is-visible');
            if (tooltip.parentNode) {
              tooltip.parentNode.removeChild(tooltip);
            }
          });
        }
      },
      // Show a "+" hint on day cells to prompt entry creation
      dayCellDidMount(info) {
        // Day cells carry a Date (not a dateStr, which only click and select callbacks have).
        const cellDate = localIsoDate(info.date);
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'cal-day-add-btn';
        addBtn.setAttribute('aria-label', `Add entry for ${longDate(info.date)}`);
        // The header's "Add entry" button is the keyboard route; one tab stop per day (42 a month)
        // would bury everything below the calendar. The buttons stay for pointer and touch use,
        // and for a screen reader's own navigation.
        addBtn.tabIndex = -1;
        addBtn.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 1v10M1 6h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
        addBtn.addEventListener('click', e => {
          e.stopPropagation();
          openModal(modal, cellDate, calendar);
        });
        const frame = info.el.querySelector('.fc-daygrid-day-frame');
        if (frame) {
          frame.appendChild(addBtn);
        }
      },
      // Show a usage hint inside the "no events" area
      noEventsContent() {
        return {
          html: failedSources.length
            ? '<div class="cal-no-events">Calendar may be incomplete. Try again.</div>'
            : '<div class="cal-no-events">No events yet. Click any day to add one.</div>',
        };
      },
      height: options.height || 'auto',
    });

    calendar._ntIncomplete = failedSources.length > 0;
    calendar.render();
    renderNextUpFromCalendar(calendar);

    // Store calendar instance for external access
    container._calendarInstance = calendar;
  }

  // ── Colour helpers ────────────────────────────────────────────────────────

  /**
   * Get color for plan/event type (for plan events loaded from API).
   */
  function getEventColor(type) {
    const colors = {
      wedding: '#ec4899',
      birthday: '#f59e0b',
      corporate: '#3b82f6',
      conference: '#8b5cf6',
      party: '#10b981',
      meeting: '#6366f1',
      default: '#10283A',
    };
    return colors[type] || colors.default;
  }

  /**
   * Get color for personal calendar entry type.
   */
  function getEntryColor(type) {
    const colors = {
      meeting: '#6366f1',
      appointment: '#f59e0b',
      event: '#10283A',
    };
    return colors[type] || '#10283A';
  }

  /**
   * Escape HTML to avoid XSS in tooltip content.
   */
  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/gu, '&amp;')
      .replace(/</gu, '&lt;')
      .replace(/>/gu, '&gt;')
      .replace(/"/gu, '&quot;')
      .replace(/'/gu, '&#39;');
  }

  // Export for use in other scripts
  window.CalendarView = {
    init: initCalendarView,
  };
})();
