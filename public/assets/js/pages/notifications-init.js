'use strict';
(function () {
  const byId = id => document.getElementById(id);
  const state = {
    accountId: null,
    filter: 'all',
    notifications: [],
    limit: 50,
    nextOffset: 0,
    hasMore: false,
    unreadCount: 0,
    loaded: false,
    loading: false,
    mutating: false,
    requestVersion: 0,
    controller: null,
    refreshPending: false,
    sessionChanged: false,
  };
  const SITE_PATH = /^\/(?![/\\])[^\s\\]*$/;

  function safeTarget(value) {
    const target = typeof value === 'string' ? value.trim() : '';
    const hasControlCharacter = Array.from(target).some(char => {
      const code = char.codePointAt(0);
      return code < 32 || code === 127;
    });
    return SITE_PATH.test(target) && !hasControlCharacter ? target : '';
  }

  function redirectToLogin() {
    window.location.href = '/auth?redirect=%2Fnotifications';
  }

  function tell(message) {
    byId('notifications-status').textContent = message;
  }

  function showError(message) {
    byId('notifications-error-message').textContent = message;
    byId('notifications-error').hidden = false;
  }

  function clearError() {
    byId('notifications-error').hidden = true;
  }

  function clearRows() {
    byId('notifications-container')
      .querySelectorAll('.notification-item')
      .forEach(item => item.remove());
    byId('notifications-empty').hidden = true;
    byId('load-more-container').hidden = true;
  }

  function stopForSessionChange() {
    state.sessionChanged = true;
    const dialog = byId('notifications-confirm');
    if (dialog.open) {
      dialog.close('cancel');
    }
    state.requestVersion++;
    state.controller?.abort();
    state.loading = false;
    state.unreadCount = 0;
    state.loaded = false;
    state.notifications = [];
    state.hasMore = false;
    clearRows();
    tell('');
    byId('notifications-loading').hidden = true;
    showError('Your signed-in account changed. Reload this page to view the current inbox.');
    syncControls();
  }

  async function checkAccount() {
    const response = await fetch('/api/v1/auth/me', { credentials: 'include', cache: 'no-store' });
    if (response.status === 401) {
      redirectToLogin();
      return false;
    }
    if (!response.ok) {
      throw new Error('Account unavailable');
    }
    const { user } = await response.json();
    if (!user || typeof user.id !== 'string' || !user.id) {
      redirectToLogin();
      return false;
    }
    return user.id;
  }

  async function getCsrfToken(force = false) {
    const cached = window.EventFlowCsrf?.get() || window.__CSRF_TOKEN__;
    if (!force && cached) {
      return cached;
    }
    const response = await fetch('/api/csrf-token', { credentials: 'include', cache: 'no-store' });
    if (!response.ok) {
      throw new Error('Security token unavailable');
    }
    const data = await response.json();
    const token = data.csrfToken || data.token;
    if (typeof token !== 'string' || !token) {
      throw new Error('Security token unavailable');
    }
    window.__CSRF_TOKEN__ = token;
    return token;
  }

  function syncControls() {
    const disabled = !state.loaded || state.loading || state.mutating || state.sessionChanged;
    byId('mark-all-read-btn').disabled = disabled || state.unreadCount === 0;
    // Delete all includes items outside the active filter, even when the filter is empty.
    byId('delete-all-btn').disabled = disabled;
    byId('load-more-btn').disabled = disabled || !state.hasMore;
    byId('notifications-container').setAttribute('aria-busy', String(state.loading));
    document
      .querySelectorAll('.notifications-page .notification-item-actions button')
      .forEach(button => {
        button.disabled = disabled;
      });
  }

  function mergeRows(previous, rows) {
    const keyed = new Map(previous.map(row => [row.id, row]));
    rows.forEach(row => {
      // Only canonical persisted IDs can be used with the notification API.
      if (
        row &&
        typeof row.id === 'string' &&
        row.id &&
        row.category !== 'admin' &&
        !row.isDismissed
      ) {
        keyed.set(row.id, row);
      }
    });
    return Array.from(keyed.values());
  }

  function listParams(append) {
    const params = new URLSearchParams({
      limit: String(state.limit),
      skip: String(append ? state.nextOffset : 0),
    });
    if (state.filter === 'read') {
      params.set('readOnly', 'true');
    } else if (state.filter === 'unread') {
      params.set('unreadOnly', 'true');
    }
    return params;
  }

  function consumeInbox(data, append) {
    if (!Array.isArray(data.notifications) || !Number.isInteger(data.unreadCount)) {
      throw new Error('Invalid notification list');
    }
    state.notifications = mergeRows(append ? state.notifications : [], data.notifications);
    state.nextOffset = (append ? state.nextOffset : 0) + data.notifications.length;
    // Guard an empty backend page even if a stale count says there are more.
    state.hasMore =
      data.notifications.length > 0 &&
      state.nextOffset <= 10000 &&
      (data.pagination
        ? data.pagination.hasMore === true
        : data.notifications.length === state.limit);
    state.unreadCount = Math.max(0, data.unreadCount);
    state.loaded = true;
  }

  async function fetchNotifications(append = false) {
    if (state.sessionChanged || (append && (state.loading || !state.loaded || !state.hasMore))) {
      return;
    }
    const version = ++state.requestVersion;
    state.controller?.abort();
    const controller = new AbortController();
    state.controller = controller;
    const params = listParams(append);
    state.loading = true;
    if (!append) {
      state.loaded = false;
      state.notifications = [];
      state.hasMore = false;
      clearRows();
      byId('notifications-loading').hidden = false;
    }
    clearError();
    syncControls();

    try {
      const account = state.accountId || (await checkAccount());
      if (!account || version !== state.requestVersion) {
        return;
      }
      state.accountId = account;
      const response = await fetch(`/api/v1/notifications?${params}`, {
        headers: { 'X-Notification-Account': state.accountId },
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (version !== state.requestVersion) {
        return;
      }
      if (response.status === 401) {
        redirectToLogin();
        return;
      }
      if (response.status === 409) {
        stopForSessionChange();
        return;
      }
      if (!response.ok) {
        throw new Error('Inbox unavailable');
      }
      const data = await response.json();
      if (version !== state.requestVersion) {
        return;
      }
      consumeInbox(data, append);
      renderNotifications();
    } catch (error) {
      if (version === state.requestVersion && error.name !== 'AbortError') {
        showError(
          append
            ? 'Could not load more notifications. Please retry.'
            : 'Could not load notifications. Please retry.'
        );
      }
    } finally {
      if (version === state.requestVersion) {
        byId('notifications-loading').hidden = true;
        state.loading = false;
        syncControls();
        refreshIfPending();
      }
    }
  }

  function confirmAction(message) {
    const dialog = byId('notifications-confirm');
    if (dialog.open) {
      return Promise.resolve(false);
    }
    byId('notifications-confirm-message').textContent = message;
    dialog.returnValue = 'cancel';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), {
        once: true,
      });
      dialog.showModal();
    });
  }

  async function mutate(path, method) {
    if (state.mutating || state.loading || !state.loaded || state.sessionChanged) {
      return false;
    }
    state.mutating = true;
    syncControls();
    try {
      const send = async force =>
        fetch(`/api/v1/notifications${path}`, {
          method,
          headers: {
            'X-CSRF-Token': await getCsrfToken(force),
            'X-Notification-Account': state.accountId,
          },
          credentials: 'include',
        });
      let response = await send(false);
      if (state.sessionChanged) {
        return false;
      }
      if (response.status === 403) {
        response = await send(true);
      }
      if (response.status === 401) {
        redirectToLogin();
        return false;
      }
      if (response.status === 409) {
        stopForSessionChange();
        return false;
      }
      const data = await response.json();
      if (state.sessionChanged) {
        return false;
      }
      if (!response.ok || data.success !== true) {
        throw new Error('Notification change not confirmed');
      }
      tell(data.message || 'Notifications updated.');
      // Refresh the actual filtered page, rather than repairing a stale offset locally.
      await fetchNotifications();
      return !state.sessionChanged;
    } catch {
      if (!state.sessionChanged) {
        showError('Could not update notifications. Please retry.');
      }
      return false;
    } finally {
      state.mutating = false;
      syncControls();
      refreshIfPending();
    }
  }

  function refreshIfPending() {
    if (state.refreshPending && !state.loading && !state.mutating && !state.sessionChanged) {
      state.refreshPending = false;
      fetchNotifications();
    }
  }

  function dateLabel(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      return 'Date unavailable';
    }
    return date.toLocaleString('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Europe/London',
    });
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function actionButton(label, symbol, className, callback) {
    const button = element('button', className, symbol);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', callback);
    return button;
  }

  function notificationContent(notification) {
    const target = safeTarget(notification.actionUrl);
    const title = notification.title || 'Notification';
    const content = element(target ? 'a' : 'div', 'notification-item-content');
    if (target) {
      content.href = target;
      content.setAttribute('aria-label', title);
      content.addEventListener('click', async event => {
        if (
          !notification.isRead &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          if (await mutate(`/${encodeURIComponent(notification.id)}/read`, 'PUT')) {
            window.location.href = target;
          }
        }
      });
    }
    content.append(element('span', 'notification-item-title', title));
    if (notification.message) {
      const message = element('span', 'notification-item-message', notification.message);
      if (target) {
        message.id = `inbox-message-${encodeURIComponent(notification.id)}`;
        content.setAttribute('aria-describedby', message.id);
      }
      content.append(message);
    }
    return content;
  }

  function createNotificationElement(notification) {
    const item = element(
      'article',
      `notification-item${notification.isRead ? '' : ' notification-item--unread'}`
    );
    item.dataset.id = notification.id;
    item.setAttribute(
      'aria-label',
      notification.isRead ? 'Read notification' : 'Unread notification'
    );
    const time = element('time', 'notification-item-time', dateLabel(notification.createdAt));
    if (Number.isFinite(Date.parse(notification.createdAt))) {
      time.dateTime = notification.createdAt;
    }
    const icon = element('div', 'notification-item-icon', notification.isRead ? '✓' : '●');
    icon.setAttribute('aria-hidden', 'true');
    const actions = element('div', 'notification-item-actions');
    const id = encodeURIComponent(notification.id);
    if (!notification.isRead) {
      actions.append(
        actionButton('Mark as read', '✓', 'notification-item-mark-read', () =>
          mutate(`/${id}/read`, 'PUT')
        )
      );
    }
    actions.append(
      actionButton('Delete notification', '×', 'notification-item-dismiss', async () => {
        if (await confirmAction('Delete this notification?')) {
          await mutate(`/${id}`, 'DELETE');
        }
      })
    );
    item.append(icon, notificationContent(notification), time, actions);
    return item;
  }

  function renderNotifications() {
    clearRows();
    const container = byId('notifications-container');
    state.notifications.forEach(notification =>
      container.append(createNotificationElement(notification))
    );
    byId('notifications-empty').hidden = state.notifications.length > 0;
    byId('notifications-empty-title').textContent =
      state.filter === 'all' ? 'No notifications yet' : `No ${state.filter} notifications`;
    byId('load-more-container').hidden = !state.hasMore;
  }

  function setFilter(button) {
    const filter = button.dataset.filter;
    if (
      !['all', 'read', 'unread'].includes(filter) ||
      filter === state.filter ||
      state.sessionChanged
    ) {
      return;
    }
    state.filter = filter;
    document.querySelectorAll('.notifications-filters .filter-btn').forEach(item => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    fetchNotifications();
  }

  function setupEventListeners() {
    document.querySelectorAll('.notifications-filters .filter-btn').forEach(button => {
      button.addEventListener('click', () => setFilter(button));
    });
    byId('mark-all-read-btn').addEventListener('click', async () => {
      if (
        await confirmAction(
          'Mark all notifications as read, including those outside the current filter?'
        )
      ) {
        await mutate('/mark-all-read', 'PUT');
      }
    });
    byId('delete-all-btn').addEventListener('click', async () => {
      if (
        await confirmAction(
          'Delete all your notifications, including those outside the current filter? This cannot be undone.'
        )
      ) {
        await mutate('', 'DELETE');
      }
    });
    byId('load-more-btn').addEventListener('click', () => fetchNotifications(true));
    const retry = byId('notifications-retry-btn');
    retry.dataset.bound = '1';
    retry.addEventListener('click', () => {
      if (state.sessionChanged) {
        window.location.reload();
      } else {
        fetchNotifications();
      }
    });
    // A successful logout in a different tab invalidates the private DOM
    // immediately. Revalidate the bound account when returning to a cached or
    // backgrounded page; do not keep stale private rows on screen.
    window.addEventListener('storage', event => {
      if (event.key === 'eventflow_logout' && event.newValue) {
        stopForSessionChange();
      }
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted && state.accountId && !state.sessionChanged) {
        fetchNotifications();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.accountId && !state.sessionChanged) {
        fetchNotifications();
      }
    });
    // Realtime payloads are not persisted IDs or verified account data. Reload the
    // authoritative inbox instead of displaying or mutating arbitrary event data.
    window.addEventListener('notification:added', () => {
      state.refreshPending = true;
      refreshIfPending();
    });
  }

  function init() {
    setupEventListeners();
    fetchNotifications();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
