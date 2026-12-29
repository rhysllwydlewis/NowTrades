/**
 * Customer dashboard home — greeting, summary row and next steps.
 *
 * One module for everything the top of /dashboard/customer shows about the
 * customer's "focus plan" (the plan whose date is next):
 *
 *   - the greeting line and the single most useful next action
 *   - the summary row: countdown, budget, planning progress, guests
 *   - the Next steps checklist
 *
 * It replaces dashboard-customer-module.js (stats grid, budget tracker,
 * progress ring, generated task timeline) and dashboard-customer-overhaul.js
 * (countdown, budget KPIs, milestone checklist), which drew the same facts
 * twice from two different calculations. Everything here is derived from the
 * plans the page already loaded plus two read-only calls: the milestone
 * checklist and the guest RSVP summary.
 *
 * Public surface: window.CustomerDashboardHome.render(plans) — called by
 * dashboard-customer-init.js on load and after the budget is saved.
 */
'use strict';
(function () {
  const BUDGET_STORAGE_KEY = 'eventflow_custom_budget';
  const BUDGET_HASH = '#budget-settings-form';
  const BULK_CHUNK = 50;

  const ids = {
    lede: 'cdh-lede',
    primary: 'cdh-next-action',
    secondary: 'cdh-secondary-action',
    summary: 'cdh-summary-grid',
    stepsBody: 'cdh-steps-body',
    stepsSub: 'cdh-steps-sub',
    panel: 'budget-settings-panel',
    form: 'budget-settings-form',
    input: 'custom-budget-input',
    cancel: 'budget-settings-cancel',
    status: 'budget-status',
    suggestions: 'recommendations-widget',
  };

  /** Shorthand for document.getElementById. */
  const byId = id => document.getElementById(id);

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */

  /**
   * HTML-escapes any value (null and undefined become an empty string) for safe use in markup, in
   * text and inside quoted attribute values: quotes are escaped as well as & < >.
   */
  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/gu, '&amp;')
      .replace(/</gu, '&lt;')
      .replace(/>/gu, '&gt;')
      .replace(/"/gu, '&quot;')
      .replace(/'/gu, '&#39;');
  }

  /** Formats a number as whole pounds, e.g. £3,500 (non-numbers become £0). */
  function gbp(amount) {
    return `£${Math.round(Number(amount) || 0).toLocaleString('en-GB')}`;
  }

  /** "1 day" / "2 days": the count followed by the singular or plural noun. */
  function plural(count, one, many) {
    return `${count} ${count === 1 ? one : many || `${one}s`}`;
  }

  /** True when the visitor has asked their system for reduced motion. */
  function prefersReducedMotion() {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  /** A read-only JSON GET. Resolves to null on any failure so one bad call never blanks the page. */
  async function getJson(url) {
    try {
      const response = await fetch(url, { credentials: 'include' });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  /**
   * The checklist is asked about the same plan the summary describes (the focus plan), so
   * "Planning progress" and the countdown, budget and guest tiles beside it agree.
   */
  function milestonesUrl(plan) {
    return plan?.id
      ? `/api/v1/customer/milestones?planId=${encodeURIComponent(plan.id)}`
      : '/api/v1/customer/milestones';
  }

  /** Local midnight for a plan date string such as 2027-06-19 or 2027-06-19T00:00:00Z. */
  function parsePlanDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(String(value || ''));
    if (!match) {
      return null;
    }
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /** Whole days from today (local midnight) to the given date; negative once it has passed. */
  function daysUntil(date) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.round((date.getTime() - today.getTime()) / 86400000);
  }

  /** Long British date, e.g. Saturday 19 June 2027. */
  function formatDate(date) {
    return date.toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }

  /** The plan's display name, falling back to its event type and then a generic phrase. */
  function planName(plan) {
    return plan.name || plan.eventName || plan.eventType || 'your project';
  }

  /** The plan's event date as a local Date, or null when it has none. */
  function planDate(plan) {
    return parsePlanDate(plan.eventDate || plan.date);
  }

  /** The plan the summary talks about: next upcoming date, else one with no date yet, else the latest dated plan. */
  function pickFocusPlan(plans) {
    const list = Array.isArray(plans) ? plans : [];
    if (!list.length) {
      return null;
    }
    const dated = list
      .map(plan => ({ plan, date: planDate(plan) }))
      .filter(item => item.date)
      .sort((left, right) => left.date - right.date);
    const upcoming = dated.find(item => daysUntil(item.date) >= 0);
    if (upcoming) {
      return upcoming.plan;
    }
    // A plan with no date yet is still being planned; one whose date has passed is over.
    const undated = list.find(plan => !planDate(plan));
    if (undated) {
      return undated;
    }
    if (dated.length) {
      return dated[dated.length - 1].plan;
    }
    return list[0];
  }

  /* ------------------------------------------------------------------ *
   * Budget
   * ------------------------------------------------------------------ */

  /** True when a package's price text is per head ("pp", "per person", "per guest"). */
  function isPerPerson(pkg) {
    return /\bpp\b|per person|per guest/i.test(window.EFPackagePrice.text(pkg));
  }

  /** The budget saved in this browser, or 0 when none is stored or storage is unavailable. */
  function readStoredBudget() {
    try {
      const stored = parseFloat(localStorage.getItem(BUDGET_STORAGE_KEY));
      return stored > 0 ? stored : 0;
    } catch {
      return 0;
    }
  }

  /**
   * What the focus plan has committed in its budget lines, with selected service estimates shown separately. Per-person prices need a guest count; without one they
   * (and packages with no price) are reported as unpriced, never guessed.
   *
   * `fromItems` is the part the /budget page also counts as "committed" (its budget lines);
   * `fromPackages` is the listed price estimates of selected services. These are never included in the amount committed, so the two budget pages agree.
   *
   * `unavailable` counts packages whose prices could not be fetched (the request failed). Their
   * price is unknown, not zero, so the tile says so rather than showing a smaller figure with
   * confidence.
   */
  async function calculateSpent(plan) {
    let fromItems = 0;
    let fromPackages = 0;
    let unpriced = 0;
    let unavailable = 0;
    const totals = () => ({
      spent: fromItems,
      fromItems,
      fromPackages,
      unpriced,
      unavailable,
    });

    (Array.isArray(plan.budgetItems) ? plan.budgetItems : []).forEach(item => {
      const actual = parseFloat(item.actual);
      const estimated = parseFloat(item.estimated);
      const amount = Number.isFinite(actual) && actual > 0 ? actual : estimated;
      if (Number.isFinite(amount) && amount > 0) {
        fromItems += Math.round(amount * 100) / 100;
      }
    });

    const packageIds = [
      ...new Set((plan.packages || []).filter(id => typeof id === 'string' && id.trim())),
    ];
    if (!packageIds.length) {
      return totals();
    }

    const guests = parseInt(plan.guestCount || plan.guests || 0, 10) || 0;
    const chunks = [];
    for (let start = 0; start < packageIds.length; start += BULK_CHUNK) {
      chunks.push(packageIds.slice(start, start + BULK_CHUNK));
    }

    // One bulk request per 50 packages — never one request per package.
    const results = await Promise.all(
      chunks.map(async chunk => {
        try {
          const response = await fetch('/api/packages/bulk', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ ids: chunk }),
          });
          if (response.ok) {
            const payload = await response.json();
            const packages = Array.isArray(payload.packages) ? payload.packages : [];
            const packageById = new Map(
              packages.filter(pkg => chunk.includes(pkg?.id)).map(pkg => [pkg.id, pkg])
            );
            unavailable += chunk.length - packageById.size;
            return [...packageById.values()];
          }
        } catch {
          /* counted below */
        }
        unavailable += chunk.length;
        return [];
      })
    );

    results.flat().forEach(pkg => {
      // "£3,500", "£45 pp", "From £500" give their amount; "Contact for pricing" gives none (0).
      const price = window.EFPackagePrice.amount(pkg) || 0;
      if (price <= 0) {
        unpriced += 1;
      } else if (isPerPerson(pkg)) {
        if (guests > 0) {
          fromPackages += price * guests;
        } else {
          unpriced += 1;
        }
      } else {
        fromPackages += price;
      }
    });
    return totals();
  }

  /**
   * The focus plan's own budget. The browser-stored figure only stands in when no plan
   * has a budget at all (a save that has not reached the server yet); otherwise it could
   * belong to a different plan.
   */
  function totalBudgetFor(plan, plans) {
    const fromPlan = plan ? parseFloat(plan.budget) : 0;
    if (fromPlan > 0) {
      return fromPlan;
    }
    const anyPlanBudget = (plans || []).some(candidate => parseFloat(candidate.budget) > 0);
    return anyPlanBudget ? 0 : readStoredBudget();
  }

  /* ------------------------------------------------------------------ *
   * Summary row
   * ------------------------------------------------------------------ */

  /** Markup for a thin progress bar, with the percentage clamped to 0-100. */
  function bar(percent, label, tone) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    return `<div class="cdh-bar${tone ? ` cdh-bar--${tone}` : ''}" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"><span style="width:${value}%"></span></div>`;
  }

  /** Wraps a label, body markup and optional action markup in one summary tile. */
  function tile(label, body, action) {
    return `<div class="cdh-tile"><div class="cdh-tile__label"><span>${esc(label)}</span>${action || ''}</div>${body}</div>`;
  }

  /** Summary tile showing the days remaining until the plan's date. */
  function countdownTile(plan) {
    const date = planDate(plan);
    if (!date) {
      return tile(
        'Countdown',
        `<p class="cdh-tile__value cdh-tile__value--empty">No date yet</p>
         <p class="cdh-tile__sub"><button type="button" class="cdh-link" data-edit-plan="${esc(plan.id)}">Add a date</button></p>`
      );
    }
    const days = daysUntil(date);
    let value = '';
    if (days > 0) {
      value = `${days.toLocaleString('en-GB')}<span class="cdh-tile__unit">${days === 1 ? ' day' : ' days'}</span>`;
    } else if (days === 0) {
      value = 'Today';
    } else {
      value = '<span class="cdh-tile__value--muted">Passed</span>';
    }
    return tile(
      'Countdown',
      `<p class="cdh-tile__value">${value}</p><p class="cdh-tile__sub">${esc(formatDate(date))}</p>`
    );
  }

  /** Summary tile for budget: spent against the total, or a prompt to set one. */
  function budgetTile(total, money, plan) {
    const serviceNotes = [
      money.fromPackages > 0
        ? `${gbp(money.fromPackages)} in selected service estimates (not booked or included in this budget).`
        : '',
      money.unpriced > 0
        ? `${plural(money.unpriced, 'selected service')} ${money.unpriced === 1 ? 'needs' : 'need'} a quote.`
        : '',
      money.unavailable > 0
        ? `${plural(money.unavailable, 'selected service')} could not be priced just now.`
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    const serviceBreakdown = serviceNotes
      ? `<p class="cdh-tile__sub">${esc(serviceNotes)}</p>`
      : '';

    const budgetHref = plan?.id ? `/budget?plan=${encodeURIComponent(plan.id)}` : '/budget';
    /** Link to the full budget page, where items are added and edited. */
    const manage = `<a class="cdh-link" href="${budgetHref}">Open budget</a>`;
    const edit = `<button type="button" class="cdh-link" data-edit-budget${total > 0 ? ' aria-label="Edit budget"' : ''} aria-expanded="false" aria-controls="${ids.panel}">${total > 0 ? 'Edit' : 'Set budget'}</button>`;
    if (total <= 0) {
      // The plan wizard saves a range as text ("£3,000–£5,000"). It is not a total to plan
      // against, but it is what the person chose, so it is shown rather than called "Not set".
      const range = typeof plan?.budget === 'string' ? plan.budget.trim() : '';
      const picked = range ? `You picked ${range} when you made this plan. ` : '';
      const committed =
        money.spent > 0
          ? `${picked}${gbp(money.spent)} in budget items, with no total to compare it to.`
          : `${picked}Set a total to track your budget.`;
      return tile(
        'Budget',
        `<p class="cdh-tile__value cdh-tile__value--empty">Not set</p><p class="cdh-tile__sub">${esc(committed)}</p>${serviceBreakdown}<p class="cdh-tile__sub">${manage}</p>`,
        edit
      );
    }
    const percent = (money.spent / total) * 100;
    const over = money.spent > total;
    const left = over
      ? `${gbp(money.spent - total)} over budget`
      : `${gbp(total - money.spent)} left`;
    return tile(
      'Budget',
      `<p class="cdh-tile__value">${gbp(money.spent)}<span class="cdh-tile__unit"> of ${gbp(total)}</span></p>
       ${bar(percent, `Budget committed: ${Math.round(percent)}%`, over ? 'warn' : '')}
       <p class="cdh-tile__sub${over ? ' cdh-tile__sub--warn' : ''}">${esc(left)}</p>
       ${serviceBreakdown}
       <p class="cdh-tile__sub">${manage}</p>`,
      edit
    );
  }

  /** Summary tile for checklist progress, linking to the next unfinished step. */
  function progressTile(steps) {
    if (!steps) {
      return '';
    }
    const next = steps.milestones.find(milestone => !milestone.done);
    const sub = next
      ? `Next: <a class="cdh-link" href="${esc(next.href)}"${stepAttrs(next)}>${esc(next.label)}</a>`
      : 'Everything on the checklist is done.';
    return tile(
      'Planning progress',
      `<p class="cdh-tile__value">${steps.completed}<span class="cdh-tile__unit"> of ${steps.total} steps</span></p>
       ${bar((steps.completed / steps.total) * 100, `Planning ${Math.round((steps.completed / steps.total) * 100)}% complete`)}
       <p class="cdh-tile__sub">${sub}</p>`
    );
  }

  /** Fills the summary grid with the four tiles, or an empty-state note when there is no plan. */
  function renderSummary(plan, money, steps) {
    const grid = byId(ids.summary);
    if (!grid) {
      return;
    }
    grid.setAttribute('aria-busy', 'false');
    if (!plan) {
      grid.className = 'cdh-summary__grid cdh-summary__grid--empty';
      grid.innerHTML =
        '<p class="cdh-note">Create a project to see your target date, budget and progress.</p>';
      return;
    }
    grid.className = 'cdh-summary__grid';
    grid.innerHTML = [
      countdownTile(plan),
      budgetTile(money.total, money, plan),
      progressTile(steps),
      tile(
        'Find trades',
        '<p class="cdh-tile__value cdh-tile__value--empty">Get quotes</p><p class="cdh-tile__sub"><a class="cdh-link" href="/suppliers">Browse local tradespeople</a></p>'
      ),
    ].join('');
  }

  /* ------------------------------------------------------------------ *
   * Greeting and next action
   * ------------------------------------------------------------------ */

  /** The one-line greeting under the page heading for the focus plan. */
  function ledeFor(plan, atLimit) {
    if (!plan) {
      return 'Start with a project and NowTrades will keep your budget and next steps together.';
    }
    const name = planName(plan);
    const date = planDate(plan);
    if (!date) {
      return `Add a date to ${name} to start your countdown.`;
    }
    const days = daysUntil(date);
    if (days > 0) {
      return `${plural(days, 'day')} until ${name}.`;
    }
    if (days === 0) {
      return `${name} is today.`;
    }
    // Offering a new plan to someone who has the most plans allowed would send them to the wizard
    // to be refused at its last step.
    return atLimit
      ? `${name} has passed.`
      : `${name} has passed. Start a new plan whenever you are ready.`;
  }

  /** Sets the greeting line and points the primary action at the most useful next step. */
  function renderHero(plan, steps, atLimit) {
    const lede = byId(ids.lede);
    if (lede) {
      lede.textContent = ledeFor(plan, atLimit);
    }
    const primary = byId(ids.primary);
    const secondary = byId(ids.secondary);
    if (!primary) {
      return;
    }
    const next = steps?.milestones.find(milestone => !milestone.done);
    primary.hidden = false;
    delete primary.dataset.editPlan;
    delete primary.dataset.editField;
    if (!plan) {
      primary.textContent = 'Create your plan';
      primary.setAttribute('href', '/start');
    } else if (next) {
      primary.textContent = next.label;
      primary.setAttribute('href', next.href);
      if (next.editField) {
        primary.dataset.editPlan = next.planId;
        primary.dataset.editField = next.editField;
      }
    } else {
      primary.textContent = 'Browse trades';
      primary.setAttribute('href', '/suppliers');
    }
    if (secondary) {
      secondary.hidden = primary.getAttribute('href') === secondary.getAttribute('href');
    }
  }

  /* ------------------------------------------------------------------ *
   * Next steps
   * ------------------------------------------------------------------ */

  const CHECK =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const CHEVRON =
    '<svg class="cdh-step__go" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';

  /** Draws the Next steps checklist (to do first, finished ones folded away), or its error state. */
  function renderSteps(steps, { plansUnavailable = false } = {}) {
    const body = byId(ids.stepsBody);
    const sub = byId(ids.stepsSub);
    if (!body) {
      return;
    }
    body.setAttribute('aria-busy', 'false');
    if (plansUnavailable) {
      if (sub) {
        sub.textContent = 'Your project details are unavailable.';
      }
      body.innerHTML =
        '<p class="cdh-note">Reload your project summary to see your next steps.</p>';
      return;
    }
    if (!steps) {
      if (sub) {
        sub.textContent = 'We could not load your checklist.';
      }
      body.innerHTML =
        '<p class="cdh-note">Something went wrong while loading your next steps.</p><button type="button" class="cdh-btn cdh-btn--secondary cdh-btn--sm" data-retry-steps>Try again</button>';
      return;
    }

    const todo = steps.milestones.filter(milestone => !milestone.done);
    const done = steps.milestones.filter(milestone => milestone.done);
    if (sub) {
      sub.textContent = todo.length
        ? `${steps.completed} of ${steps.total} done. Start with the first one.`
        : 'Everything on the checklist is done.';
    }

    const todoList = todo.length
      ? `<ul class="cdh-steps">${todo
          .map(
            milestone =>
              `<li><a class="cdh-step" href="${esc(milestone.href)}"${stepAttrs(milestone)}><span class="cdh-step__mark" aria-hidden="true"></span><span class="cdh-step__label">${esc(milestone.label)}</span>${CHEVRON}</a></li>`
          )
          .join('')}</ul>`
      : '<p class="cdh-note">Nicely done. You can still change any of these from your plan.</p>';

    const doneList = done.length
      ? `<details class="cdh-done"><summary>${done.length} completed</summary><ul class="cdh-steps cdh-steps--done">${done
          .map(
            milestone =>
              `<li class="cdh-step cdh-step--done"><span class="cdh-step__mark" aria-hidden="true">${CHECK}</span><span class="cdh-step__label">${esc(milestone.label)}<span class="cdh-sr"> (done)</span></span></li>`
          )
          .join('')}</ul></details>`
      : '';

    body.innerHTML = `${bar((steps.completed / steps.total) * 100, `Planning ${Math.round((steps.completed / steps.total) * 100)}% complete`)}${todoList}${doneList}`;
  }

  /**
   * Checklist steps that fill in a field of a plan that already exists, and the plan editor field
   * each one opens on. The server points them at the plan wizard, which starts a new plan.
   */
  const PLAN_FIELD_STEPS = {
    'set-date': 'cdh-pf-date',
    'set-location': 'cdh-pf-location',
  };

  /** Attributes that make a step link open the plan editor instead of navigating. */
  function stepAttrs(milestone) {
    return milestone.editField
      ? ` data-edit-plan="${esc(milestone.planId)}" data-edit-field="${esc(milestone.editField)}"`
      : '';
  }

  /** Validates the milestone payload so a malformed response shows the error state, not a broken list. */
  function normaliseSteps(data, plan) {
    if (!data || !Array.isArray(data.milestones) || !data.milestones.length) {
      return null;
    }
    const milestones = data.milestones
      .filter(milestone => milestone?.label)
      .map(milestone => ({
        id: milestone.id,
        label: String(milestone.label),
        done: Boolean(milestone.done),
        planId: plan?.id || '',
        editField: plan?.id ? PLAN_FIELD_STEPS[milestone.id] || '' : '',
        href:
          typeof milestone.href === 'string' && /^(\/|#)/u.test(milestone.href)
            ? milestone.href
            : '/start',
      }))
      .map(milestone =>
        milestone.editField ? { ...milestone, href: '#cdh-plans-title' } : milestone
      );
    if (milestones.length === 0) {
      return null;
    }
    const completed = milestones.filter(milestone => milestone.done).length;
    return { milestones, completed, total: milestones.length };
  }

  /* ------------------------------------------------------------------ *
   * Budget panel
   * ------------------------------------------------------------------ */

  /** Shows or hides the budget form, syncing the toggles' aria-expanded and focusing the input. */
  function setBudgetPanel(open, options) {
    const panel = byId(ids.panel);
    if (!panel) {
      return;
    }
    panel.hidden = !open;
    document.querySelectorAll('[data-edit-budget]').forEach(button => {
      button.setAttribute('aria-expanded', String(open));
    });
    if (open) {
      const input = byId(ids.input);
      if (options?.scroll !== false) {
        panel.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'center',
        });
      }
      if (input) {
        input.focus({ preventScroll: true });
      }
    }
  }

  let retryRegion = null;
  let retryHeading = null;

  function getRetryHeading(region) {
    return byId(region === ids.summary ? 'cdh-summary-title' : 'cdh-steps-title');
  }

  function restoreRetryFocus() {
    // Keep focus on the heading after recovery, or hand it to a newly rendered retry.
    // If the user moved elsewhere during the request, never take their focus back.
    if (retryHeading && document.activeElement === retryHeading) {
      byId(retryRegion)?.querySelector('[data-retry-steps]')?.focus({ preventScroll: true });
    }
    retryRegion = null;
    retryHeading = null;
  }

  function retryDashboard(button) {
    if (retryRegion) {
      return;
    }
    retryRegion = button.closest('#cdh-summary-grid') ? ids.summary : ids.stepsBody;
    if (document.activeElement === button) {
      // The browser drops focus as soon as its button is disabled or removed. Move it
      // first to the stable region heading rather than trying to recover it from body later.
      retryHeading = getRetryHeading(retryRegion);
      retryHeading?.focus({ preventScroll: true });
    }
    document.querySelectorAll('[data-retry-steps]').forEach(retry => {
      retry.disabled = true;
      retry.textContent = 'Trying again…';
    });
    byId(retryRegion)?.setAttribute('aria-busy', 'true');
    document.dispatchEvent(new CustomEvent('cdh:reload'));
  }

  /** Wires the page-level clicks, Escape key and #budget-settings-form hash for the budget panel and plan links. */
  function bindPageEvents() {
    document.addEventListener('click', event => {
      const budgetButton = event.target.closest?.('[data-edit-budget]');
      if (budgetButton) {
        const budgetPanel = byId(ids.panel);
        setBudgetPanel(Boolean(budgetPanel?.hidden));
        return;
      }
      const anchor = event.target.closest?.(`a[href="${BUDGET_HASH}"]`);
      if (anchor) {
        event.preventDefault();
        setBudgetPanel(true);
        return;
      }
      const editPlan = event.target.closest?.('[data-edit-plan]');
      if (editPlan) {
        event.preventDefault();
        document.dispatchEvent(
          new CustomEvent('cdh:edit-plan', {
            detail: { planId: editPlan.dataset.editPlan, field: editPlan.dataset.editField || '' },
          })
        );
        return;
      }
      const retry = event.target.closest?.('[data-retry-steps]');
      if (retry && !retry.disabled) {
        retryDashboard(retry);
      }
    });

    const cancel = byId(ids.cancel);
    if (cancel) {
      cancel.addEventListener('click', () => {
        setBudgetPanel(false);
        const trigger = document.querySelector('[data-edit-budget]');
        if (trigger) {
          trigger.focus();
        }
      });
    }

    const panel = byId(ids.panel);
    if (panel) {
      panel.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          cancel?.click();
        }
      });
    }

    if (window.location.hash === BUDGET_HASH) {
      setBudgetPanel(true);
    }
    window.addEventListener('hashchange', () => {
      if (window.location.hash === BUDGET_HASH) {
        setBudgetPanel(true);
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Suggestions and entry point
   * ------------------------------------------------------------------ */

  /**
   * The budget page's categories, and the supplier categories each one stands for. A plan with a
   * budget line in a category has started on it; one without has not.
   */
  const BUDGET_TO_SUPPLIER_CATEGORIES = {
    plumbing: ['Plumbing'],
    electrical: ['Electrical'],
    roofing: ['Roofing'],
    carpentry: ['Carpentry'],
    decorating: ['Decorating'],
    heating: ['Heating & Gas'],
    landscaping: ['Landscaping'],
    tiling: ['Tiling'],
    handyman: ['Handyman'],
    building: ['Building'],
    plastering: ['Plastering'],
    windows: ['Windows & Doors'],
  };

  /**
   * Supplier categories the plan has not covered yet, which is what the suggestions lean towards:
   * a project with plumbing already budgeted should prioritise other trades.
   */
  function neededSupplierCategories(plan) {
    const categories = (Array.isArray(plan?.budgetItems) ? plan.budgetItems : []).map(item =>
      String(item?.category || '')
        .trim()
        .toLowerCase()
    );
    // A line such as "Kitchen plumbing" counts for Plumbing.
    const hasLineFor = name =>
      categories.some(category => ` ${category.replace(/[^a-z]+/g, ' ')} `.includes(` ${name} `));
    return Object.entries(BUDGET_TO_SUPPLIER_CATEGORIES)
      .filter(([budgetCategory, supplierCategories]) => {
        return !(
          hasLineFor(budgetCategory) ||
          (budgetCategory === 'windows' && hasLineFor('doors')) ||
          supplierCategories.some(name => hasLineFor(name.toLowerCase()))
        );
      })
      .flatMap(([, supplierCategories]) => supplierCategories);
  }

  /** Tells the suggestions widget where the plan is and what it still lacks, then starts it. */
  function loadSuggestions(plan) {
    const widget = byId(ids.suggestions);
    if (!widget || !window.RecommendationsWidget) {
      return;
    }
    if (plan) {
      if (plan.location) {
        widget.dataset.location = plan.location;
      }
      const needed = neededSupplierCategories(plan);
      if (needed.length) {
        widget.dataset.needed = needed.join(',');
      }
    }
    window.RecommendationsWidget.init();
  }

  /** Fires the confetti once after a profile is completed (?profile_completed=true), then cleans the URL. */
  function celebrateCompletedProfile() {
    const params = new URLSearchParams(window.location.search);
    if (
      params.get('profile_completed') !== 'true' ||
      typeof triggerSuccessConfetti !== 'function'
    ) {
      return;
    }
    window.setTimeout(() => {
      try {
        triggerSuccessConfetti(); // eslint-disable-line no-undef
      } catch {
        /* decorative only */
      }
      window.history.replaceState({}, '', window.location.pathname);
    }, 500);
  }

  /** The plans themselves could not be fetched — say so instead of showing an empty dashboard. */
  function renderLoadError() {
    const lede = byId(ids.lede);
    if (lede) {
      lede.textContent = 'We could not load your plans just now.';
    }
    // A failed request says nothing about whether a plan exists, so do not nudge towards a new one.
    const primary = byId(ids.primary);
    if (primary) {
      primary.hidden = true;
    }
    const secondary = byId(ids.secondary);
    if (secondary) {
      secondary.hidden = false;
    }
    const grid = byId(ids.summary);
    if (grid) {
      grid.setAttribute('aria-busy', 'false');
      grid.className = 'cdh-summary__grid cdh-summary__grid--empty';
      grid.innerHTML =
        '<div class="cdh-empty"><p class="cdh-empty__title">Your summary could not be loaded</p><p class="cdh-empty__text">Check your connection and try again.</p><button type="button" class="cdh-btn cdh-btn--secondary cdh-btn--sm" data-retry-steps>Try again</button></div>';
    }
    renderSteps(null, { plansUnavailable: true });
  }

  let suggestionsRequested = false;
  // Each call to render() takes a number. A slow call that finishes after a newer one (the page
  // draws on load, then again when a budget or plan is saved) must not draw over the newer result.
  let latestRender = 0;

  /** Project tools start on the project this dashboard actually describes. */
  function setBudgetDestination(plan) {
    byId('cdh-manage-budget')?.setAttribute(
      'href',
      plan?.id ? `/budget?plan=${encodeURIComponent(plan.id)}` : '/budget'
    );
    byId('cdh-manage-schedule')?.setAttribute(
      'href',
      plan?.id ? `/timeline?plan=${encodeURIComponent(plan.id)}` : '/timeline'
    );
  }

  /** Draws the greeting, summary row and next steps for the given plans. */
  async function render(plans, options) {
    const thisRender = ++latestRender;
    if (!Array.isArray(plans)) {
      renderLoadError();
      setBudgetDestination(null);
      restoreRetryFocus();
      return;
    }
    const list = plans;
    const plan = pickFocusPlan(list);
    setBudgetDestination(plan);

    const [stepsData, money] = await Promise.all([
      getJson(milestonesUrl(plan)),
      plan
        ? calculateSpent(plan)
        : Promise.resolve({ spent: 0, fromItems: 0, fromPackages: 0, unpriced: 0, unavailable: 0 }),
    ]);

    if (thisRender !== latestRender) {
      return;
    }
    const steps = normaliseSteps(stepsData, plan);
    const total = totalBudgetFor(plan, list);
    const summary = { ...money, total };

    renderHero(plan, steps, Number(options?.limit) > 0 && list.length >= options.limit);
    renderSummary(plan, summary, steps);
    renderSteps(steps);
    restoreRetryFocus();

    if (!suggestionsRequested) {
      suggestionsRequested = true;
      loadSuggestions(plan);
    }
  }

  /** Binds the page events once the DOM is ready. */
  function init() {
    bindPageEvents();
    celebrateCompletedProfile();
  }

  window.CustomerDashboardHome = {
    render,
    pickFocusPlan,
    totalBudgetFor,
    neededSupplierCategories,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
