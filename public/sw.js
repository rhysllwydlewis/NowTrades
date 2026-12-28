/**
 * Service Worker for NowTrades PWA
 * Provides offline functionality and caching strategies
 */

const isDevelopment =
  self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1';
// Retire caches populated before API photos and account uploads were network-only.
const CACHE_VERSION = 'nowtrades-v18.9.3';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const DYNAMIC_CACHE = `${CACHE_VERSION}-dynamic`;
const IMAGE_CACHE = `${CACHE_VERSION}-images`;

// Assets to cache on install
const STATIC_ASSETS = [
  '/offline.html',
  '/assets/css/styles.css',
  '/assets/js/utils/api.js',
  '/assets/js/utils/storage.js',
  '/assets/js/components/ErrorBoundary.js',
  '/site.webmanifest?v=ac2c41178c47',
  '/assets/nowtrades/tab-9acd1b59e0b0.svg',
  '/assets/nowtrades/tab-8d1881db107c.ico',
  '/favicon-16x16.png?v=769674dda203',
  '/favicon-32x32.png?v=06934dcd5516',
  '/favicon-48x48.png?v=dd0b15a11943',
  '/favicon-96x96.png?v=f4b251094640',
  '/icon-192.png?v=b9d41e29dd69',
  '/icon-512.png?v=e318d8dcfe79',
  '/icon-maskable-512.png?v=ca550af1c16c',
  '/apple-touch-icon.png?v=28bd3504e4f0',
];

// Maximum cache size for dynamic content
const MAX_DYNAMIC_CACHE_SIZE = 50;
const MAX_IMAGE_CACHE_SIZE = 100;

/**
 * Limit cache size
 * @param {string} cacheName - Name of cache to limit
 * @param {number} maxSize - Maximum number of items
 */
async function limitCacheSize(cacheName, maxSize) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxSize) {
    // Remove oldest entries
    const keysToDelete = keys.slice(0, keys.length - maxSize);
    await Promise.all(keysToDelete.map(key => cache.delete(key)));
  }
}

/**
 * Install event - cache static assets
 */
self.addEventListener('install', event => {
  if (isDevelopment) {
    console.log('[Service Worker] Installing...');
  }

  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then(cache => {
        if (isDevelopment) {
          console.log('[Service Worker] Caching static assets');
        }
        return cache.addAll(STATIC_ASSETS);
      })
      .then(() => {
        if (isDevelopment) {
          console.log('[Service Worker] Skip waiting');
        }
        return self.skipWaiting();
      })
      .catch(error => {
        console.error('[Service Worker] Installation failed:', error);
      })
  );
});

/**
 * Activate event - clean up old caches
 */
self.addEventListener('activate', event => {
  if (isDevelopment) {
    console.log('[Service Worker] Activating...');
  }

  event.waitUntil(
    caches
      .keys()
      .then(keys => {
        return Promise.all(
          keys
            .filter(key => /^(?:nowtrades|eventflow)-v[0-9]/.test(key))
            .filter(key => ![STATIC_CACHE, DYNAMIC_CACHE, IMAGE_CACHE].includes(key))
            .map(key => {
              if (isDevelopment) {
                console.log('[Service Worker] Deleting old cache:', key);
              }
              return caches.delete(key);
            })
        );
      })
      .then(() => {
        if (isDevelopment) {
          console.log('[Service Worker] Claiming clients');
        }
        return self.clients.claim();
      })
  );
});

const SAFE_API_ENDPOINTS = new Set(['/api/config', '/api/meta']);
const ROOT_STATIC_PATHS = new Set(
  STATIC_ASSETS.map(asset => new URL(asset, self.location.origin).pathname)
);

function offlineApiResponse() {
  return new Response(
    JSON.stringify({ error: 'Offline', message: 'This resource is not available offline' }),
    {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
    }
  );
}

function cacheableResponse(response) {
  const control = response.headers.get('Cache-Control') || '';
  const vary = response.headers.get('Vary') || '';
  return (
    response.status === 200 &&
    !response.redirected &&
    !/\b(?:private|no-store|no-cache)\b/i.test(control) &&
    !vary
      .split(',')
      .some(header => ['*', 'cookie', 'authorization'].includes(header.trim().toLowerCase()))
  );
}

// Cache failures (e.g. quota or disabled storage) must not hide a valid network response.
async function storeResponse(cacheName, request, response, allowed, limit) {
  try {
    const cache = await caches.open(cacheName);
    if (!allowed) {
      await cache.delete(request);
    } else {
      await cache.put(request, response.clone());
      if (limit) {
        await limitCacheSize(cacheName, limit);
      }
    }
  } catch (error) {
    if (isDevelopment) {
      console.warn('[SW] Cache unavailable:', error.message);
    }
  }
}

async function cachedResponse(cacheName, request) {
  try {
    return await (await caches.open(cacheName)).match(request);
  } catch {
    return undefined;
  }
}

async function publicMetadata(request) {
  let response = null;
  try {
    // These endpoints are intentionally anonymous. Do not attach the current session to
    // a representation shared by every account using this browser.
    response = await fetch(request, { cache: 'no-store', credentials: 'omit' });
  } catch {
    return (await cachedResponse(DYNAMIC_CACHE, request)) || offlineApiResponse();
  }
  const allowed =
    cacheableResponse(response) &&
    /(?:^|,)\s*public\s*(?:,|$)/i.test(response.headers.get('Cache-Control') || '') &&
    /^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type') || '');
  await storeResponse(DYNAMIC_CACHE, request, response, allowed, MAX_DYNAMIC_CACHE_SIZE);
  return response;
}

async function staticResponse(request, image) {
  const cache = image ? IMAGE_CACHE : STATIC_CACHE;
  if (image) {
    const hit = await cachedResponse(cache, request);
    if (hit) {
      return hit;
    }
  }
  let response = null;
  try {
    response = await fetch(request);
  } catch (error) {
    const hit = await cachedResponse(cache, request);
    if (hit) {
      return hit;
    }
    throw error;
  }
  await storeResponse(
    cache,
    request,
    response,
    cacheableResponse(response),
    image ? MAX_IMAGE_CACHE_SIZE : 0
  );
  return response;
}

/**
 * Fetch event - implement caching strategies
 */
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== location.origin || request.method !== 'GET') {
    return;
  }

  // API photos, including /api/v1/photos, are account- and moderation-dependent.
  // A public-looking URL is not an offline permission: even /api/public/ can require
  // a password. Never read Cache Storage or the HTTP cache for these requests.
  if (/^\/api(?:\/|$)/i.test(url.pathname)) {
    const safe =
      SAFE_API_ENDPOINTS.has(url.pathname) && !url.search && !request.headers.has('Authorization');
    event.respondWith(
      safe
        ? publicMetadata(request)
        : fetch(request, { cache: 'no-store' }).catch(offlineApiResponse)
    );
    return;
  }

  // Navigation and HTML requests must never replay a previous account's page.
  if (
    request.mode === 'navigate' ||
    request.destination === 'document' ||
    /\.html$/i.test(url.pathname)
  ) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).catch(
        async () => (await cachedResponse(STATIC_CACHE, '/offline.html')) || Response.error()
      )
    );
    return;
  }

  // Network-first strategy for static assets; only bundled images use cache-first.
  // User uploads and arbitrary same-origin paths are not bundled assets.
  if (
    !request.headers.has('Authorization') &&
    (url.pathname.startsWith('/assets/') || ROOT_STATIC_PATHS.has(url.pathname))
  ) {
    event.respondWith(staticResponse(request, request.destination === 'image'));
    return;
  }

  event.respondWith(fetch(request, { cache: 'no-store' }));
});

/**
 * Background sync event - handle form submissions while offline
 */
self.addEventListener('sync', event => {
  if (isDevelopment) {
    console.log('[Service Worker] Background sync:', event.tag);
  }

  if (event.tag === 'sync-form-data') {
    event.waitUntil(
      // Get pending form submissions from IndexedDB
      // and send them when online
      syncFormData()
    );
  }
});

/**
 * Push notification event
 */
self.addEventListener('push', event => {
  if (isDevelopment) {
    console.log('[Service Worker] Push received');
  }

  const data = event.data ? event.data.json() : {};
  const title = data.title || 'NowTrades Notification';
  const options = {
    body: data.body || 'You have a new notification',
    icon: '/icon-192.png?v=b9d41e29dd69',
    badge: '/icon-192.png?v=b9d41e29dd69',
    vibrate: [200, 100, 200],
    tag: data.tag || 'default',
    data: data.url ? { url: data.url } : {},
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

/**
 * Notification click event
 */
self.addEventListener('notificationclick', event => {
  if (isDevelopment) {
    console.log('[Service Worker] Notification click');
  }

  event.notification.close();

  const url = event.notification.data?.url;
  if (url) {
    event.waitUntil(clients.openWindow(url));
  }
});

/**
 * Message event - handle messages from clients
 */
self.addEventListener('message', event => {
  // Only pages from this site may talk to the worker.
  if (event.origin && event.origin !== self.location.origin) {
    return;
  }
  if (!event.data || typeof event.data !== 'object') {
    return;
  }

  if (isDevelopment) {
    console.log('[Service Worker] Message received:', event.data);
  }

  if (event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }

  if (event.data.action === 'clearCache') {
    event.waitUntil(
      caches.keys().then(keys => {
        return Promise.all(
          keys
            .filter(key => /^(?:nowtrades|eventflow)-v[0-9]/.test(key))
            .map(key => caches.delete(key))
        );
      })
    );
  }
});

/**
 * Sync form data from IndexedDB
 * @returns {Promise} Promise that resolves when sync is complete
 */
function syncFormData() {
  // This is a placeholder for actual IndexedDB integration
  // In a real implementation, you would:
  // 1. Open IndexedDB
  // 2. Get pending form submissions
  // 3. Send them to the server
  // 4. Remove them from IndexedDB on success
  if (isDevelopment) {
    console.log('[Service Worker] Syncing form data...');
  }
  return Promise.resolve();
}
