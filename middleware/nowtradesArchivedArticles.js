'use strict';
// NowTrades does not publish the former event catalogue. Files and catalogue are
// preserved in Git for the separate EventFlow site; old content is not relabelled.
const legacySlugs = new Set([
  "wedding-venue-selection-guide",
  "wedding-catering-trends-2024",
  "event-photography-complete-guide",
  "perfect-wedding-day-timeline-guide",
  "sustainable-event-planning-guide",
  "event-budget-management-guide",
  "corporate-event-planning-guide",
  "birthday-party-planning-guide",
  "marketplace-guide",
  "entertainment-guide",
  "guest-list-management-guide",
  "budget-planner-guide",
  "event-decoration-styling-guide",
  "choosing-event-caterer-guide",
  "wedding-stationery-invitations-guide",
  "destination-wedding-planning-guide",
  "event-planning-checklist-guide",
  "how-to-write-wedding-speech",
  "second-hand-wedding-items-guide",
  "seasonal-event-planning-guide",
  "accessibility-at-events-guide",
  "event-insurance-guide",
  "hiring-suppliers-guide",
  "outdoor-events-uk-guide",
  "wedding-website-guide",
  "rsvp-management-guide",
  "seating-plan-guide",
  "wedding-fayres-public-events-calendar-guide",
  "supplier-profile-optimisation-guide",
  "supplier-packages-pricing-guide",
  "event-contracts-deposits-guide",
  "event-licences-uk-guide",
  "event-photography-shot-list-guide",
  "event-travel-costs-guide",
  "prenups-uk-guide",
  "civil-partnerships-uk-guide",
  "getting-married-at-gretna-green",
  "wedding-anniversary-gifts-by-year",
  "uk-wedding-cost-guide-2026",
  "wedding-attire-guide",
  "wedding-gift-favour-ideas",
  "best-honeymoon-destinations",
  "wedding-flowers-bouquets-guide",
  "wedding-cake-guide",
  "wedding-rings-jewellery-guide",
  "hen-do-stag-do-planning-guide",
  "wedding-music-songs-guide",
  "bridal-beauty-wellness-guide",
  "wedding-diy-projects-guide",
  "groom-suit-style-guide",
  "wedding-invitation-wording-ideas-guide",
  "sell-wedding-clothes-online-guide",
  "wedding-venues-near-me-uk-guide",
  "wedding-dress-buying-guide",
  "choosing-a-wedding-photographer-guide",
  "wedding-planner-vs-diy-guide"
]);
function archiveLegacyArticle(req,res,next) {
  const match=req.path.match(/^\/articles\/([a-z0-9-]+?)(?:\.html)?\/?$/i);
  if (!match || !legacySlugs.has(match[1].toLowerCase())) return next();
  res.setHeader('X-Robots-Tag','noindex, nofollow');
  res.setHeader('Cache-Control','no-store');
  return res.status(410).type('html').send('<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Guide no longer available | NowTrades</title><link rel="icon" href="/assets/nowtrades/tab-8d1881db107c.ico" sizes="any"><link rel="icon" type="image/svg+xml" href="/assets/nowtrades/tab-9acd1b59e0b0.svg"><main style="max-width:40rem;margin:4rem auto;padding:1rem;font-family:system-ui"><h1>This guide is no longer available on NowTrades</h1><p>NowTrades is a home-improvement and local trades platform. Browse our current guides for relevant advice.</p><p><a href="/guides">Browse home improvement guides</a> · <a href="/">NowTrades home</a></p></main></html>');
}
module.exports={archiveLegacyArticle};
