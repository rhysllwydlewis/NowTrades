/**
 * Shortlist Manager
 * Account-scoped shortlist with confirmed server persistence.
 * Guest/unauthenticated mode is intentionally disabled.
 */

const escapedText = Object.freeze({
  '&amp;': '&',
  '&quot;': '"',
  '&#x27;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&#x2F;': '/',
  '&#x5C;': '\\',
  '&#x60;': '`',
});

function decodeItem(item) {
  const result = { ...item };
  for (const key of ['name', 'category', 'location', 'priceHint']) {
    if (typeof result[key] === 'string') {
      result[key] = result[key].replace(
        /&(?:amp|quot|lt|gt|#x27|#x2F|#x5C|#x60);/g,
        entity => escapedText[entity]
      );
    }
  }
  return result;
}

class ShortlistManager {
  constructor() {
    this.items = [];
    this.listeners = [];
    this.isAuthenticated = false;
    this.isSyncing = false;
    this.accountId = null;
    this.authEventId = undefined;
    this.generation = 0;
    this.mutations = Promise.resolve();
    this.ready = this.init();
    window.addEventListener('__auth-state-updated', event => {
      const id = event.detail?.user?.id || null;
      if (id !== this.authEventId || (!this.isSyncing && id !== this.accountId)) {
        this.authEventId = id;
        this.ready = this.init();
      }
    });
  }

  static normalizeKey(value) {
    return String(value);
  }

  static getCsrfToken() {
    for (const cookie of document.cookie.split(';')) {
      const [name, value] = cookie.trim().split('=');
      if (name === 'csrf') {
        return value;
      }
    }
    return null;
  }

  static async secureHeaders(accountId) {
    let token = ShortlistManager.getCsrfToken();
    if (!token) {
      const response = await fetch('/api/v1/csrf-token', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      token = response.ok ? (await response.json()).csrfToken : null;
    }
    if (!token) {
      throw new Error('Could not prepare a secure save. Please try again.');
    }
    return {
      'Content-Type': 'application/json',
      'X-CSRF-Token': token,
      'X-Shortlist-Account': accountId,
    };
  }

  /** Initialize using the actual account; clear the previous account immediately. */
  async init() {
    const generation = ++this.generation;
    this.items = [];
    this.accountId = null;
    this.isAuthenticated = false;
    this.isSyncing = true;
    ShortlistManager._clearLocalStorage();
    this.notifyListeners();
    const user = await ShortlistManager.checkAuth();
    if (generation !== this.generation) {
      return;
    }
    this.accountId = user?.id || null;
    this.isAuthenticated = Boolean(this.accountId);
    if (this.isAuthenticated) {
      await this.loadFromServer(generation);
    }
    if (generation === this.generation) {
      this.isSyncing = false;
      this.notifyListeners();
    }
  }

  static async checkAuth() {
    try {
      const response = await fetch('/api/v1/auth/me', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) {
        return null;
      }
      const data = await response.json();
      return typeof data?.user?.id === 'string' ? data.user : null;
    } catch {
      return null;
    }
  }

  async loadFromServer(generation = this.generation) {
    if (!this.accountId || generation !== this.generation) {
      return false;
    }
    try {
      const response = await fetch('/api/v1/shortlist', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Shortlist-Account': this.accountId },
      });
      if (generation !== this.generation) {
        return false;
      }
      if (response.status === 401 || response.status === 409) {
        this.expire();
        return false;
      }
      if (!response.ok) {
        return false;
      }
      const data = await response.json();
      if (generation !== this.generation || !Array.isArray(data.data?.items)) {
        return false;
      }
      this.items = data.data.items.map(decodeItem);
      this.notifyListeners();
      return true;
    } catch (error) {
      console.error('Failed to load shortlist from server:', error);
      return false;
    }
  }

  expire() {
    ++this.generation;
    this.isAuthenticated = false;
    this.isSyncing = false;
    this.accountId = null;
    this.items = [];
    ShortlistManager._clearLocalStorage();
    this.notifyListeners();
  }

  static _clearLocalStorage() {
    try {
      localStorage.removeItem('eventflow_shortlist');
      localStorage.removeItem('eventflow_shortlist_merged');
    } catch {
      // Storage is optional.
    }
  }

  /** Serialize mutations so one page never issues competing shortlist writes. */
  async queueMutation(operation, expectedAccountId) {
    await this.ready;
    const generation = this.generation;
    const accountId = this.accountId;
    if (expectedAccountId !== undefined && expectedAccountId !== accountId) {
      return { success: false, requiresAuth: true };
    }
    const pending = this.mutations.then(async () => {
      if (!accountId || generation !== this.generation) {
        return { success: false, requiresAuth: true };
      }
      try {
        return await operation(generation, accountId);
      } catch (error) {
        console.error('Could not update shortlist:', error);
        return { success: false, error: 'Could not update your shortlist. Please try again.' };
      }
    });
    this.mutations = pending;
    return pending;
  }

  async requestChange(generation, accountId, path, method, body) {
    const headers = await ShortlistManager.secureHeaders(accountId);
    if (generation !== this.generation) {
      return { success: false, requiresAuth: true };
    }
    const response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (generation !== this.generation) {
      return { success: false, requiresAuth: true };
    }
    if (response.status === 401) {
      this.expire();
      return { success: false, requiresAuth: true };
    }
    const payload = await response.json().catch(() => ({}));
    if (generation !== this.generation) {
      return { success: false, requiresAuth: true };
    }
    return response.ok && payload.success === true
      ? { success: true, payload }
      : {
          success: false,
          status: response.status,
          error: 'Could not update your shortlist. Please try again.',
        };
  }

  addItem(item, expectedAccountId) {
    return this.queueMutation(async (generation, accountId) => {
      const type = ShortlistManager.normalizeKey(item.type);
      const id = ShortlistManager.normalizeKey(item.id);
      if (this.hasItem(type, id)) {
        return { success: true, changed: false };
      }
      const result = await this.requestChange(generation, accountId, '/api/v1/shortlist', 'POST', {
        ...item,
        type,
        id,
      });
      if (!result.success) {
        if (
          result.status === 409 &&
          (await this.loadFromServer(generation)) &&
          this.hasItem(type, id)
        ) {
          return { success: true, changed: false };
        }
        return result;
      }
      const receipt = result.payload.data?.item;
      const changed = receipt?.type === type && receipt?.id === id;
      this.items.push(
        decodeItem(receipt || { ...item, type, id, addedAt: new Date().toISOString() })
      );
      this.notifyListeners();
      return { success: true, changed };
    }, expectedAccountId);
  }

  removeItem(type, id, expectedAccountId) {
    return this.queueMutation(async (generation, accountId) => {
      const normalizedType = ShortlistManager.normalizeKey(type);
      const normalizedId = ShortlistManager.normalizeKey(id);
      const result = await this.requestChange(
        generation,
        accountId,
        `/api/v1/shortlist/${encodeURIComponent(normalizedType)}/${encodeURIComponent(normalizedId)}`,
        'DELETE'
      );
      if (!result.success) {
        if (
          result.status === 404 &&
          (await this.loadFromServer(generation)) &&
          !this.hasItem(normalizedType, normalizedId)
        ) {
          return { success: true, changed: false };
        }
        return result;
      }
      this.items = this.items.filter(
        item =>
          !(
            ShortlistManager.normalizeKey(item.type) === normalizedType &&
            ShortlistManager.normalizeKey(item.id) === normalizedId
          )
      );
      this.notifyListeners();
      // The existing delete route only returns this success receipt after a
      // persisted removal; a reconciliation/no-op response above is not one.
      return {
        success: true,
        changed: result.payload.message === 'Item removed from shortlist',
      };
    }, expectedAccountId);
  }

  clearAll() {
    return this.queueMutation(async (generation, accountId) => {
      const result = await this.requestChange(generation, accountId, '/api/v1/shortlist', 'DELETE');
      if (!result.success) {
        return result;
      }
      this.items = [];
      this.notifyListeners();
      return { success: true };
    });
  }

  hasItem(type, id) {
    return (
      this.isAuthenticated &&
      this.items.some(
        item =>
          ShortlistManager.normalizeKey(item.type) === ShortlistManager.normalizeKey(type) &&
          ShortlistManager.normalizeKey(item.id) === ShortlistManager.normalizeKey(id)
      )
    );
  }

  getItems() {
    return [...this.items];
  }
  getCount() {
    return this.items.length;
  }
  onChange(callback) {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter(listener => listener !== callback);
    };
  }
  notifyListeners() {
    this.listeners.forEach(callback => {
      try {
        callback(this.items);
      } catch (error) {
        console.error('Shortlist listener error:', error);
      }
    });
  }
}

const shortlistManager = new ShortlistManager();
if (typeof window !== 'undefined') {
  window.shortlistManager = shortlistManager;
}
export default shortlistManager;
