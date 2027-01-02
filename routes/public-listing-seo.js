'use strict';

const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const {
  resolvePrivateServicePreview,
  privatePreviewHeaders,
} = require('../services/servicePreview');
const {
  buildCampaignQuery,
  buildEventSeoModel,
  buildPackageSeoModel,
  buildPublicEventSlug,
  buildPublicPackageSlug,
  getPackageIndexEligibility,
  isIndexablePublicEvent,
  renderSeoHtml,
  resolvePublicEvent,
  packageLookupMatcher,
} = require('../services/publicListingSeo.service');
const {
  isPublishedUnclaimedSupplierBotProfile,
} = require('../services/supplierBotPilotVisibility.util');

const PACKAGE_TEMPLATE_PATH = path.join(__dirname, '..', 'public', 'package.html');
const EVENT_TEMPLATE_PATH = path.join(__dirname, '..', 'public', 'event-detail.html');
const { publicTradeOwnerIds } = require('../services/publicTradeOwner');
const { canBeViewedPublicly } = require('../services/seoEligibility.service');
const INDEXABLE_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=60';
const NON_INDEXABLE_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=30';
const DEFAULT_CACHE_TTL_MS = 60 * 1000;

// Matches the page-specific bootstrap script by its known path, independent
// of its cache-busting version query string or attribute order.
const NOT_FOUND_SCRIPT_STRIPPERS = {
  package:
    /<script[^>]*\ssrc="\/assets\/js\/pages\/package-init\.js(?:\?[^"]*)?"[^>]*>\s*<\/script>\s*/,
  event:
    /<script[^>]*\ssrc="\/assets\/js\/pages\/event-detail-init\.js(?:\?[^"]*)?"[^>]*>\s*<\/script>\s*/,
};

// Minimal, script-free fallback used only if a template edit ever changes the
// bootstrap script markup enough that NOT_FOUND_SCRIPT_STRIPPERS stops
// matching it. Safety net for renderStaticNotFound returning null below —
// serving this (rather than the unmodified template) is what keeps that
// scenario from reopening the leak this file exists to close.
const SAFE_NOT_FOUND_FALLBACK = {
  package:
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<title>Service not found | NowTrades</title></head><body>' +
    '<h1>Service not found</h1>' +
    '<p>This service may have been updated, removed, or be awaiting approval.</p>' +
    '<p><a href="/suppliers">Browse tradespeople</a> · <a href="/">Return home</a></p>' +
    '</body></html>',
  event:
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<title>Event not found | NowTrades</title></head><body>' +
    '<h1>Event not found</h1>' +
    '<p>This event is unavailable or no longer public.</p>' +
    '<p><a href="/public-calendar">Back to public calendar</a></p>' +
    '</body></html>',
};

/**
 * Turn the live page template into an inert "not found" page.
 *
 * These templates ship their own client-side fetch to a *different* API
 * (package-init.js / event-detail-init.js), which does not necessarily apply
 * the same eligibility rules this router just used to decide the record is
 * not publicly visible (e.g. a private-but-published event, or a paused/
 * suspended-but-still-`approved` package). Serving the template unmodified
 * would let that script independently re-fetch and render content this
 * response is telling the client — and any crawler — does not exist. Instead
 * this strips the bootstrap script entirely and statically renders the
 * template's own "not found" state, so nothing here ever calls that API.
 * @param {string} html Raw template markup.
 * @param {'package'|'event'} kind Which template this is.
 * @returns {string|null} The inert not-found markup, or null if the expected
 *   bootstrap script markup was not found (see SAFE_NOT_FOUND_FALLBACK).
 */
function renderStaticNotFound(html, kind) {
  const stripper = NOT_FOUND_SCRIPT_STRIPPERS[kind];
  if (!stripper.test(html)) {
    return null;
  }
  const withoutBootstrap = html.replace(stripper, '');

  if (kind === 'package') {
    return withoutBootstrap
      .replace(
        /<div id="package-loading"[^>]*>/,
        match => `${match.slice(0, -1)} style="display: none;">`
      )
      .replace(
        '<div id="package-error" style="display: none;" class="card" role="status">',
        '<div id="package-error" style="display: block;" class="card" role="status">'
      );
  }

  return withoutBootstrap
    .replace(
      /<h1 id="event-title"[^>]*>[\s\S]*?<\/h1>/,
      '<h1 id="event-title" class="event-detail-hero__title">Event not found</h1>'
    )
    .replace(
      /<article class="event-panel" id="event-panel">[\s\S]*?<\/article>/,
      '<article class="event-panel" id="event-panel">' +
        '<div class="event-body" style="text-align:center;padding:48px 24px;">' +
        '<div style="font-size:2.4rem;margin-bottom:8px;" aria-hidden="true">📅</div>' +
        '<h2 style="margin:0 0 6px;">Event not found</h2>' +
        '<p style="color:#6b7280;margin:0 0 20px;">This event is unavailable or no longer public.</p>' +
        '<p style="margin:0;"><a href="/public-calendar" class="ef-btn ef-btn-secondary">Back to public calendar</a></p>' +
        '</div>' +
        '</article>'
    );
}

function addUnclaimedPackageBanner(html, supplierId) {
  const claimHref = `/auth?tab=create&amp;role=supplier${
    supplierId ? `&amp;claimSupplierId=${encodeURIComponent(supplierId)}` : ''
  }`;
  const banner = `
    <aside id="supplier-bot-unclaimed-package-banner" role="status" style="margin:0;padding:10px 16px;text-align:center;background:#f3f4f6;color:#374151;border-bottom:1px solid #e5e7eb;font:600 14px/1.4 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
      Unclaimed package · This package belongs to a business that has not claimed or verified its NowTrades profile yet.
      <a href="${claimHref}" rel="nofollow" style="color:#4338ca;text-decoration:underline;margin-left:6px">Is this your business? Claim it</a>
    </aside>`;
  return /<body\b[^>]*>/i.test(html)
    ? html.replace(/<body\b[^>]*>/i, match => `${match}${banner}`)
    : html;
}

function createPublicListingSeoRouter(options = {}) {
  const dbUnified = options.dbUnified;
  const logger = options.logger || require('../utils/logger');
  const baseUrl = options.baseUrl || process.env.BASE_URL || 'https://nowtrades.com';
  const configuredTtl = Number(options.cacheTtlMs);
  const cacheTtlMs = Number.isFinite(configuredTtl)
    ? Math.max(0, configuredTtl)
    : DEFAULT_CACHE_TTL_MS;
  const router = express.Router();
  const templatePromises = new Map();
  let listingCache = null;
  let listingCacheExpiresAt = 0;
  let listingLoadPromise = null;

  if (!dbUnified || typeof dbUnified.read !== 'function') {
    throw new Error('Public listing SEO routes require dbUnified.read');
  }

  function readTemplate(kind) {
    if (!templatePromises.has(kind)) {
      const templatePath = kind === 'package' ? PACKAGE_TEMPLATE_PATH : EVENT_TEMPLATE_PATH;
      templatePromises.set(
        kind,
        fs.readFile(templatePath, 'utf8').catch(error => {
          templatePromises.delete(kind);
          throw error;
        })
      );
    }
    return templatePromises.get(kind);
  }

  async function loadListings() {
    const [packages, events] = await Promise.all([
      dbUnified.read('packages'),
      dbUnified.read('public_calendar_events'),
    ]);
    // Keep every stable ID reserved, including a nonpublic or demo record.
    const candidates = (packages || []).filter(Boolean);
    return {
      packages: candidates,
      events: events || [],
    };
  }

  // A cached slug lookup may identify a candidate; only its current stored
  // service, supplier and owner can authorise content or the legacy redirect.
  async function currentPublicPackage(lookup) {
    // Fresh exact IDs take precedence, including newly created private IDs
    // that cannot yet be present in an earlier cached catalogue.
    const strict = { throwOnError: true };
    const exact = await dbUnified.findOne('packages', { id: lookup }, strict);
    if (exact?.id === lookup) {
      return currentPackageRecord(exact);
    }
    const listings = await readListings();
    const matches = packageLookupMatcher(lookup);
    const stable = packageLookupMatcher(lookup, { includeTitle: false });
    // A service title can duplicate another service's permanent slug. Resolve
    // the stable identity before considering a convenience title alias.
    const candidates = listings.packages
      .filter(matches)
      .sort((first, second) => Number(stable(second)) - Number(stable(first)));
    // A cached record deleted since indexing cannot be served; a private
    // candidate with a matching title must not mask another public trade.
    for (const candidate of candidates) {
      const pkg = await dbUnified.findOne('packages', { id: candidate.id }, strict);
      if (pkg?.id === candidate.id && matches(pkg)) {
        const live = await currentPackageRecord(pkg);
        if (live) {
          return live;
        }
      }
    }
    return null;
  }

  async function currentPackageRecord(pkg) {
    if (pkg.demoOnly) {
      return null;
    }
    const supplier = await dbUnified.findOne(
      'suppliers',
      { id: pkg.supplierId },
      { throwOnError: true }
    );
    if (!supplier || supplier.id !== pkg.supplierId || supplier.demoOnly) {return null;}
    const owner = supplier.ownerUserId
      ? await dbUnified.findOne('users', { id: supplier.ownerUserId }, { throwOnError: true })
      : null;
    if (
      !canBeViewedPublicly(pkg, {
        type: 'package',
        supplier,
        validOwnerIds: publicTradeOwnerIds([owner]),
      }).eligible
    )
      {return null;}
    return { pkg, supplier };
  }

  function readListings() {
    const now = Date.now();
    if (listingCache && now < listingCacheExpiresAt) {
      return Promise.resolve(listingCache);
    }
    if (listingLoadPromise) {
      return listingLoadPromise;
    }
    listingLoadPromise = loadListings()
      .then(listings => {
        listingCache = listings;
        listingCacheExpiresAt = Date.now() + cacheTtlMs;
        return listings;
      })
      .finally(() => {
        listingLoadPromise = null;
      });
    return listingLoadPromise;
  }

  function noindex(res, value = 'noindex, nofollow') {
    if (!String(res.getHeader('X-Robots-Tag') || '').includes('noarchive')) {
      res.setHeader('X-Robots-Tag', value);
    }
    if (!String(res.getHeader('Cache-Control') || '').includes('private')) {
      res.setHeader('Cache-Control', 'no-store');
    }
  }

  // A missing package/event still needs a real 404 status — falling through to
  // the client-rendered page shell via next() instead reaches server.js's own
  // /package/:slug and /events/:slug handlers, which unconditionally 200 the
  // template file. This sends the same page shell (styling, header/nav, and
  // the page's own "not found" copy and links) with the 404 status these
  // routes should actually carry, but statically — see renderStaticNotFound
  // for why the template's own bootstrap script cannot run here.
  async function sendNotFoundPage(res, kind) {
    noindex(res);
    const template = await readTemplate(kind);
    const html = renderStaticNotFound(template, kind);
    if (html === null) {
      logger.error(
        `${kind} template's bootstrap script markup has changed; serving minimal not-found fallback`
      );
      return res.status(404).type('html').send(SAFE_NOT_FOUND_FALLBACK[kind]);
    }
    return res.status(404).type('html').send(html);
  }

  router.get(['/package', '/package.html'], async (req, res, next) => {
    if (req.query.preview === 'true') {
      privatePreviewHeaders(res);
      try {
        const preview = await resolvePrivateServicePreview(
          req,
          req.query.id,
          dbUnified,
          options.resolvePreviewActor
        );
        if (!preview || req.query.slug !== undefined || req.query.packageId !== undefined) {
          return await sendNotFoundPage(res, 'package');
        }
        const template = await readTemplate('package');
        // No SEO model or record data in the HTML; only the same authorised API may load it.
        return res
          .status(200)
          .type('html')
          .send(
            template
              .replace(/<meta[^>]+name=["']robots["'][^>]*>\s*/gi, '')
              .replace(/<link[^>]+rel=["']canonical["'][^>]*>\s*/gi, '')
              .replace(
                '</head>',
                '<meta name="robots" content="noindex,nofollow,noarchive"></head>'
              )
          );
      } catch (error) {
        logger.error('Private service preview unavailable', { error: error.message });
        return await sendNotFoundPage(res, 'package');
      }
    }
    const lookup = String(req.query.slug || req.query.id || req.query.packageId || '').trim();
    if (!lookup) {
      return next();
    }

    try {
      res.set('Cache-Control', 'no-store');
      const { pkg } = (await currentPublicPackage(lookup)) || {};
      if (!pkg) {
        return await sendNotFoundPage(res, 'package');
      }
      const campaignQuery = buildCampaignQuery(req.query);
      const canonicalPath = `/package/${buildPublicPackageSlug(pkg)}`;
      return res.redirect(301, `${canonicalPath}${campaignQuery ? `?${campaignQuery}` : ''}`);
    } catch (error) {
      logger.error('Failed to resolve legacy package URL', { lookup, error: error.message });
      return next(error);
    }
  });

  router.get('/package/:slug', async (req, res, next) => {
    if (req.query.preview === 'true') {
      privatePreviewHeaders(res);
      return sendNotFoundPage(res, 'package');
    }
    try {
      res.set('Cache-Control', 'no-store');
      const live = await currentPublicPackage(req.params.slug);
      if (!live) {return await sendNotFoundPage(res, 'package');}
      const { pkg, supplier } = live;

      const canonicalSlug = buildPublicPackageSlug(pkg);
      const campaignQuery = buildCampaignQuery(req.query);
      const canonicalSearch = campaignQuery ? `?${campaignQuery}` : '';
      const queryStart = req.originalUrl.indexOf('?');
      const incomingSearch = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);
      if (req.params.slug !== canonicalSlug || incomingSearch !== canonicalSearch) {
        return res.redirect(301, `/package/${canonicalSlug}${canonicalSearch}`);
      }

      const publishedUnclaimed = isPublishedUnclaimedSupplierBotProfile(supplier);
      const indexable = !publishedUnclaimed && getPackageIndexEligibility(pkg, supplier).eligible;
      const template = await readTemplate('package');
      const seo = buildPackageSeoModel(pkg, supplier, { baseUrl });
      const rendered = renderSeoHtml(template, 'package', pkg.id, seo, indexable, pkg);
      const html = publishedUnclaimed ? addUnclaimedPackageBanner(rendered, supplier.id) : rendered;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'X-Robots-Tag',
        publishedUnclaimed
          ? 'noindex, nofollow, noarchive'
          : indexable
            ? 'index, follow, max-image-preview:large'
            : 'noindex, follow'
      );
      return res.status(200).type('html').send(html);
    } catch (error) {
      logger.error('Failed to render public package SEO page', {
        slug: req.params.slug,
        error: error.message,
      });
      return next(error);
    }
  });

  router.get('/events/:slug', async (req, res, next) => {
    try {
      const listings = await readListings();
      const event = resolvePublicEvent(listings.events, req.params.slug);
      if (!event) {
        return await sendNotFoundPage(res, 'event');
      }

      const canonicalSlug = buildPublicEventSlug(event);
      const campaignQuery = buildCampaignQuery(req.query);
      const canonicalSearch = campaignQuery ? `?${campaignQuery}` : '';
      const queryStart = req.originalUrl.indexOf('?');
      const incomingSearch = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);
      if (req.params.slug !== canonicalSlug || incomingSearch !== canonicalSearch) {
        return res.redirect(301, `/events/${canonicalSlug}${canonicalSearch}`);
      }

      const indexable = isIndexablePublicEvent(event);
      const template = await readTemplate('event');
      const seo = buildEventSeoModel(event, { baseUrl });
      const html = renderSeoHtml(template, 'event', event.id, seo, indexable);
      res.setHeader(
        'X-Robots-Tag',
        indexable ? 'index, follow, max-image-preview:large' : 'noindex, follow'
      );
      res.setHeader(
        'Cache-Control',
        indexable ? INDEXABLE_CACHE_CONTROL : NON_INDEXABLE_CACHE_CONTROL
      );
      return res.status(200).type('html').send(html);
    } catch (error) {
      logger.error('Failed to render public event SEO page', {
        slug: req.params.slug,
        error: error.message,
      });
      return next(error);
    }
  });

  return router;
}

module.exports = createPublicListingSeoRouter;
// Exposed for direct unit testing of the not-found template transform
// (see tests/unit/public-listing-seo-not-found.test.js) — the primary API
// surface for callers is still the default export above.
module.exports.renderStaticNotFound = renderStaticNotFound;
