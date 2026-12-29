"use strict";

const fs = require("node:fs");
const path = require("node:path");

function source(file) {
  return fs.readFileSync(path.join(__dirname, "../../public", file), "utf8");
}
function between(text, start, end) {
  const startAt = text.indexOf(start);
  const endAt = text.indexOf(end, startAt + start.length);
  expect(startAt).toBeGreaterThanOrEqual(0);
  expect(endAt).toBeGreaterThan(startAt);
  return text.slice(startAt, endAt);
}

test("guide cards and sign-in controls survive removal of repeated copy", () => {
  const html = source("guides.html");
  const tools = between(html, 'id="guides-tools-title"', "</section>");
  expect(tools).toContain(">Planning tools</h2>");
  for (const url of ["/budget", "/timeline", "/start", "/suppliers"]) {
    expect(tools).toContain(`href="${url}"`);
  }
  const modal = between(
    html,
    'id="guides-auth-modal"',
    'id="guides-auth-modal-skip"',
  );
  expect(modal).toContain('aria-labelledby="guides-auth-modal-title"');
  expect(modal).toContain('id="guides-auth-modal-login"');
  expect(modal).toContain('id="guides-auth-modal-register"');
  expect(modal).not.toMatch(/all in one place|tools save to your account/i);
});

test("support empty-state references resolve to elements on the page", () => {
  const html = source("support.html");
  const firstTicket = html.match(/id="create-first-ticket-btn"/g);
  expect(firstTicket).toHaveLength(1);
  const js = source("assets/js/pages/support-init.js");
  for (const [, id] of js.matchAll(
    /getElementById\('(tickets-empty[^']*)'\)/g,
  )) {
    expect(html).toContain(`id="${id}"`);
  }
  expect(html).not.toContain("Click <strong>New Ticket</strong>");
});

test("essential and optional cookie descriptions agree with the legal hub", () => {
  const html = source("privacy.html");
  expect(
    between(html, "9.1 Essential Cookies", "9.2 Optional Cookies"),
  ).toContain("cookie choices for one year");
  expect(
    between(html, "9.2 Optional Cookies", "9.3 Managing Cookies"),
  ).not.toMatch(/Cookie Consent:/i);
  const hub = source("legal.html");
  expect(between(hub, 'id="cookies"', 'id="gdpr"')).toMatch(
    /Cookie Consent:<\/strong>[^<]*1 year/,
  );
  expect(between(hub, 'id="community"', "<h3")).toContain(
    "customers and trade businesses",
  );
  expect(html).not.toContain("for event suppliers");
});
