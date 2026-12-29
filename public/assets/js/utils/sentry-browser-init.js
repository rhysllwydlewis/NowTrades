/**
 * Optional browser error diagnostics. This module does not load a Sentry SDK.
 * A separately configured SDK/DSN and analytics consent are both required.
 * Server-side error monitoring is independent of these browser protections.
 */
'use strict';
(function () {
  const PUBLIC_PAGES = new Set([
    '/',
    '/index',
    '/index.html',
    '/home-v2',
    '/home-v2.html',
    '/home-v3',
    '/home-v3.html',
    '/for-suppliers',
    '/for-suppliers.html',
    '/marketplace',
    '/marketplace.html',
    '/gallery',
    '/gallery.html',
    '/faq',
    '/faq.html',
    '/contact',
    '/contact.html',
    '/pricing',
    '/pricing.html',
    '/suppliers',
    '/suppliers.html',
  ]);
  const ERROR_TYPES = new Set([
    'Error',
    'TypeError',
    'ReferenceError',
    'RangeError',
    'SyntaxError',
    'URIError',
    'EvalError',
    'AggregateError',
  ]);
  const INTEGRATIONS = new Set(['InboundFilters', 'GlobalHandlers', 'Dedupe']);
  const LEVELS = new Set(['fatal', 'error', 'warning', 'info', 'debug']);
  const MAX_ATTEMPTS = 25;
  let timerPending = false;
  let pending = false;
  let initialized = false;

  function publicPage() {
    return PUBLIC_PAGES.has(window.location.pathname);
  }

  function hasConsent() {
    try {
      return window.CookieConsent?.getConsent()?.analytics === true;
    } catch {
      return false;
    }
  }

  function canCapture() {
    return publicPage() && hasConsent();
  }

  function getStaticConfig() {
    if (window.NOWTRADES_SENTRY_CONFIG) {
      return window.NOWTRADES_SENTRY_CONFIG;
    }
    return {
      dsn: document.querySelector('meta[name="sentry-dsn"]')?.getAttribute('content') || null,
      release: document.querySelector('meta[name="sentry-release"]')?.getAttribute('content'),
      environment: document
        .querySelector('meta[name="sentry-environment"]')
        ?.getAttribute('content'),
    };
  }

  function localUrl(value) {
    try {
      const url = new URL(value, window.location.origin);
      return url.origin === window.location.origin && !url.username && !url.password ? url : null;
    } catch {
      return null;
    }
  }

  function safeFrames(frames) {
    if (!Array.isArray(frames)) {
      return [];
    }
    // Only send locations from same-origin JavaScript assets actually present
    // in this document. Never retain query strings, fragments, variables or source text.
    const localAssets = new Set(
      Array.from(document.scripts || [], script => localUrl(script.src)?.pathname)
    );
    return frames.slice(-30).flatMap(frame => {
      const url = localUrl(frame?.filename);
      if (
        !url ||
        !/^\/assets\/js\/[a-zA-Z0-9_./-]+\.m?js$/u.test(url.pathname) ||
        !localAssets.has(url.pathname)
      ) {
        return [];
      }
      const location = { filename: url.pathname };
      for (const key of ['lineno', 'colno']) {
        if (Number.isSafeInteger(frame[key]) && frame[key] >= 0) {
          location[key] = frame[key];
        }
      }
      return [location];
    });
  }

  function sanitizedEvent(event, metadata) {
    if (!canCapture() || !event || event.type) {
      return null;
    }
    if (event.request?.url && !PUBLIC_PAGES.has(localUrl(event.request.url)?.pathname)) {
      return null;
    }
    const errors = event.exception?.values;
    if (
      !Array.isArray(errors) ||
      errors.some(v => ['AbortError', 'NetworkError'].includes(v?.type))
    ) {
      return null;
    }
    const values = errors.slice(-5).flatMap(error => {
      const frames = safeFrames(error?.stacktrace?.frames);
      return frames.length
        ? [{ type: ERROR_TYPES.has(error?.type) ? error.type : 'Error', stacktrace: { frames } }]
        : [];
    });
    if (!values.length) {
      return null;
    }
    // Build a fresh event rather than attempting to redact an open-ended SDK object.
    const clean = {
      platform: 'javascript',
      ...metadata,
      level: LEVELS.has(event.level) ? event.level : 'error',
      exception: { values },
    };
    if (typeof event.event_id === 'string' && /^[a-f0-9]{32}$/u.test(event.event_id)) {
      clean.event_id = event.event_id;
    }
    if (Number.isFinite(event.timestamp)) {
      clean.timestamp = event.timestamp;
    }
    return clean;
  }

  function initialize(config) {
    if (!config?.dsn || !canCapture() || typeof window.Sentry?.init !== 'function' || initialized) {
      return;
    }
    try {
      const metadata = {
        environment: ['production', 'staging', 'development'].includes(config.environment)
          ? config.environment
          : 'production',
        release: /^nowtrades@[0-9][a-zA-Z0-9.+-]{0,59}$/u.test(config.release || '')
          ? config.release
          : undefined,
      };
      window.Sentry.init({
        dsn: config.dsn,
        ...metadata,
        sendDefaultPii: false,
        tracesSampleRate: 0,
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
        autoSessionTracking: false,
        sendClientReports: false,
        integrations: defaults =>
          defaults.filter(integration => INTEGRATIONS.has(integration.name)),
        beforeBreadcrumb: () => null,
        beforeSendTransaction: () => null,
        beforeSend: event => sanitizedEvent(event, metadata),
      });
      initialized = true;
    } catch {
      console.warn('[NowTrades] Browser error monitoring could not initialise.');
    }
  }

  function bootstrap(attempt = 0) {
    if (initialized || pending || !publicPage()) {
      return;
    }
    const consentReady = typeof window.CookieConsent?.getConsent === 'function';
    if (consentReady && !hasConsent()) {
      return;
    }
    if (!consentReady || typeof window.Sentry?.init !== 'function') {
      if (!timerPending && attempt < MAX_ATTEMPTS) {
        timerPending = true;
        setTimeout(() => {
          timerPending = false;
          bootstrap(attempt + 1);
        }, 200);
      }
      return;
    }
    const config = getStaticConfig();
    if (config.dsn) {
      initialize(config);
      return;
    }
    pending = true;
    fetch('/api/v1/config', { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (data?.sentryDsn && canCapture()) {
          initialize({
            dsn: data.sentryDsn,
            environment: config.environment,
            release: data.version ? `nowtrades@${data.version}` : null,
          });
        }
      })
      .catch(() => {
        /* Optional diagnostics stay disabled. */
      })
      .finally(() => {
        pending = false;
      });
  }

  window.addEventListener('cookieConsentChanged', () => bootstrap());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bootstrap());
  } else {
    bootstrap();
  }
})();
