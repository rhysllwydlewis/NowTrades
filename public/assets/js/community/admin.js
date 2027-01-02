/**
 * EventFlow Community — admin and moderation centre
 *
 * Dashboard, moderation queue, content review, categories and settings.
 */

'use strict';
(function () {
  const EFC = window.EFCommunity;
  const root = document.getElementById('efc-admin');
  if (!EFC || !root) {
    return;
  }

  const ADMIN = '/api/v1/admin/community';
  const TABS = [
    { key: 'dashboard', label: 'Dashboard' },
    // Labelled "Discussion Reports" (not just "Reports") to distinguish this
    // community-content moderation queue (community_reports collection) from
    // the separate, unrelated /admin-reports page (general content reports,
    // reports collection) that also appears in the admin nav.
    { key: 'reports', label: 'Discussion Reports' },
    { key: 'content', label: 'Content' },
    { key: 'categories', label: 'Categories' },
    { key: 'appeals', label: 'Appeals' },
    { key: 'audit', label: 'Audit' },
    { key: 'settings', label: 'Settings' },
  ];

  /**
   * Labels and units for the dashboard metrics. Deriving these from the key
   * alone produced "Active Contributors30 Days" and printed percentages and
   * hour counts as bare numbers, so the ones that need a unit are named here.
   */
  const METRIC_LABELS = {
    answeredPercentage: 'Discussions answered',
    helpfulAnswerRate: 'Marked helpful',
    medianHoursToFirstReply: 'Median time to first reply',
    medianHoursToReportResolution: 'Median time to resolve a report',
    activeContributors30Days: 'Active contributors (30 days)',
  };
  const PERCENT_METRICS = new Set(['answeredPercentage', 'helpfulAnswerRate']);
  const HOUR_METRICS = new Set(['medianHoursToFirstReply', 'medianHoursToReportResolution']);

  // Dashboard is the safe default for an absent or unsupported fragment.
  const DEFAULT_TAB = 'dashboard';
  function normaliseTab(key) {
    return TABS.some(tab => tab.key === key) ? key : DEFAULT_TAB;
  }

  function tabFromHash() {
    return normaliseTab(window.location.hash.slice(1));
  }

  let active = null;

  /**
   * Render the tab strip and the active panel container.
   * @returns {void} Nothing.
   */
  function shell() {
    root.innerHTML = `
      <h1>Community centre</h1>
      <div class="efc-tabs" role="tablist" aria-label="Community admin sections">
        ${TABS.map(
          tab =>
            `<button type="button" class="efc-tab" role="tab" id="efc-tab-${tab.key}" aria-controls="efc-admin-panel" aria-selected="${
              tab.key === active
            }" tabindex="${tab.key === active ? '0' : '-1'}" data-admin-tab="${tab.key}">${EFC.esc(tab.label)}</button>`
        ).join('')}
      </div>
      <div id="efc-admin-panel" role="tabpanel" aria-labelledby="efc-tab-${active}" tabindex="0">${EFC.skeleton(3)}</div>`;

    root.querySelectorAll('[data-admin-tab]').forEach((button, index) => {
      button.addEventListener('click', () => selectTab(button.dataset.adminTab, true));
      button.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
          return;
        }
        event.preventDefault();
        selectTab(TABS[tabIndex(event.key, index)].key, true);
      });
    });
  }

  function tabIndex(key, index) {
    if (key === 'Home') {
      return 0;
    }
    if (key === 'End') {
      return TABS.length - 1;
    }
    const step = key === 'ArrowRight' ? 1 : -1;
    return (index + step + TABS.length) % TABS.length;
  }

  function revealSelectedTab(focus) {
    const selected = document.getElementById(`efc-tab-${active}`);
    if (focus) {
      selected?.focus({ preventScroll: true });
    }
    selected?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function selectTab(key, focus, fromAddress = false) {
    const next = normaliseTab(key);
    const hash = `#${next}`;
    if (window.location.hash !== hash) {
      if (fromAddress) {
        // Canonicalise unknown/empty navigation without adding a history entry.
        window.history.replaceState(window.history.state, '', hash);
      } else {
        window.history.pushState(window.history.state, '', hash);
      }
    }
    if (active === next) {
      if (focus && !fromAddress) {
        revealSelectedTab(true);
      }
      return;
    }
    active = next;
    // Preserve the previous detached-panel boundary for outstanding queue reads.
    shell();
    revealSelectedTab(focus);
    load();
  }

  function navigateFromAddress() {
    selectTab(tabFromHash(), root.contains(document.activeElement), true);
  }

  // Back/Forward can emit both events; the shared selection path is idempotent.
  window.addEventListener('popstate', navigateFromAddress);
  window.addEventListener('hashchange', navigateFromAddress);

  /**
   * Render a definition list of metrics.
   * @param {string} title Group heading.
   * @param {Object} values Metric values.
   * @returns {string} HTML.
   */
  function metricGroup(title, values) {
    const rows = Object.entries(values)
      .map(
        ([key, value]) =>
          `<li><strong>${EFC.esc(METRIC_LABELS[key] || humanise(key))}:</strong> ${
            value === null || value === undefined
              ? 'no data yet'
              : EFC.esc(formatMetric(key, value))
          }</li>`
      )
      .join('');
    return `<section class="efc-side__card"><h2>${EFC.esc(title)}</h2><ul class="efc-side__list">${rows}</ul></section>`;
  }

  /**
   * Give a metric its unit. A median of 8352 with no unit is unreadable, and
   * a percentage shown as a bare integer reads as a count.
   * @param {string} key Metric key.
   * @param {number|string} value Raw value.
   * @returns {string} Display value.
   */
  function formatMetric(key, value) {
    if (PERCENT_METRICS.has(key)) {
      return `${value}%`;
    }
    if (HOUR_METRICS.has(key)) {
      return formatHours(value);
    }
    return String(value);
  }

  /**
   * Render an hour count at a scale a moderator can act on.
   * @param {number} hours Hours.
   * @returns {string} Readable duration.
   */
  function formatHours(hours) {
    const value = Number(hours);
    if (!Number.isFinite(value)) {
      return String(hours);
    }
    if (value < 1) {
      const minutes = Math.max(1, Math.round(value * 60));
      return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    }
    if (value < 48) {
      const rounded = Math.round(value);
      return `${rounded} ${rounded === 1 ? 'hour' : 'hours'}`;
    }
    const days = Math.round(value / 24);
    return `${days} days`;
  }

  /**
   * Turn a camelCase key into a readable label.
   * @param {string} key Metric key.
   * @returns {string} Label.
   */
  function humanise(key) {
    return (
      key
        .replace(/([A-Z])/g, ' $1')
        // Without this a trailing figure runs into the previous word.
        .replace(/([a-zA-Z])(\d)/g, '$1 $2')
        .replace(/^./, char => char.toUpperCase())
        .replace(/\bPercentage\b/, '%')
    );
  }

  const QUEUE_PAGE_SIZE = 20;
  const LIST_PAGE_SIZE = 50;
  const listPage = { reports: 1, content: 1, appeals: 1, audit: 1 };
  const queueFilters = { reports: 'pending', content: 'all' };
  const QUEUE_OPTIONS = {
    reports: [
      ['pending', 'All pending'],
      ['open', 'Open'],
      ['in_review', 'In review'],
      ['escalated', 'Escalated'],
    ],
    content: [
      ['all', 'All held content'],
      ['discussion', 'Discussions'],
      ['reply', 'Replies'],
    ],
  };
  const REPORT_STATUS_LABELS = { open: 'Open', in_review: 'In review', escalated: 'Escalated' };
  let loadSequence = 0;

  function queueFrame(panel, tab) {
    if (panel.dataset.queueTab !== tab || !panel.querySelector('[data-queue-results]')) {
      panel.dataset.queueTab = tab;
      const label = tab === 'reports' ? 'Report status' : 'Content type';
      panel.innerHTML = `
        <div class="efc-field" style="max-width:18rem;margin-bottom:1rem">
          <label for="efc-queue-filter">${label}</label>
          <select id="efc-queue-filter" style="min-height:44px">
            ${QUEUE_OPTIONS[tab]
              .map(
                ([value, text]) =>
                  `<option value="${value}"${queueFilters[tab] === value ? ' selected' : ''}>${text}</option>`
              )
              .join('')}
          </select>
        </div>
        <div data-queue-results></div>`;
      panel.querySelector('#efc-queue-filter').addEventListener('change', event => {
        queueFilters[tab] = event.target.value;
        listPage[tab] = 1;
        load();
      });
    }
    const results = panel.querySelector('[data-queue-results]');
    results.setAttribute('aria-busy', 'true');
    results.innerHTML = EFC.skeleton(3);
    return results;
  }

  function confirmedPage(data, rows, tab, filter) {
    const page = data?.pagination;
    const scoped =
      tab === 'reports'
        ? data.status === filter &&
          rows.every(row =>
            filter === 'pending'
              ? Object.hasOwn(REPORT_STATUS_LABELS, row.status)
              : row.status === filter
          )
        : data.type === filter &&
          data.state === 'quarantined' &&
          rows.every(
            row =>
              row.state === 'quarantined' &&
              (filter === 'all' ? ['discussion', 'reply'].includes(row.kind) : row.kind === filter)
          );
    if (
      !scoped ||
      !Number.isSafeInteger(page?.page) ||
      page.page < 1 ||
      page.limit !== QUEUE_PAGE_SIZE ||
      !Number.isSafeInteger(page.total) ||
      page.total < 0 ||
      !Number.isSafeInteger(page.totalPages) ||
      page.totalPages !== Math.max(1, Math.ceil(page.total / page.limit)) ||
      page.page > page.totalPages ||
      rows.length !== Math.max(0, Math.min(page.limit, page.total - (page.page - 1) * page.limit))
    ) {
      throw new Error('Queue page was not confirmed');
    }
    return page;
  }

  function queuePagerHtml(page, noun) {
    const first = (page.page - 1) * page.limit + 1;
    const last = Math.min(page.page * page.limit, page.total);
    const text =
      page.total === 0
        ? `0 ${noun}`
        : page.totalPages === 1
          ? `Showing all ${page.total} ${noun}`
          : `Showing ${first}–${last} of ${page.total} ${noun}`;
    const buttons =
      page.totalPages === 1
        ? ''
        : `
      <button type="button" class="efc-action" data-queue-page="${page.page - 1}"${page.page <= 1 ? ' disabled' : ''}>← Previous</button>
      <button type="button" class="efc-action" data-queue-page="${page.page + 1}"${page.page >= page.totalPages ? ' disabled' : ''}>Next →</button>`;
    return `<nav aria-label="${noun} pagination" class="efc-pager" style="display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin-top:1rem">
      <p class="efc-meta" data-queue-summary role="status" tabindex="-1" style="margin:0 auto 0 0">${text}</p>${buttons}
    </nav>`;
  }

  function finishQueue(results, tab, page, noun, focusQueue) {
    listPage[tab] = page.page;
    results.insertAdjacentHTML('beforeend', queuePagerHtml(page, noun));
    results.removeAttribute('aria-busy');
    results.querySelectorAll('[data-queue-page]').forEach(button => {
      button.addEventListener('click', () => {
        listPage[tab] = Number(button.dataset.queuePage);
        load({ focusQueue: true });
      });
    });
    if (focusQueue) {
      results.querySelector('[data-queue-summary]')?.focus();
    }
  }

  /**
   * The "Showing 51-100 of 349" line with Previous / Next for a paged tab.
   * @param {string} tab - Tab key
   * @param {Object} pagination - The server's { page, limit, total, totalPages }
   * @param {string} noun - What the rows are, plural
   * @returns {string} HTML, empty when there is nothing to page
   */
  function listPagerHtml(tab, pagination, noun) {
    const total = pagination?.total || 0;
    if (!total) {
      return '';
    }
    const page = pagination.page || 1;
    const pages = pagination.totalPages || 1;
    const size = pagination.limit || LIST_PAGE_SIZE;
    const first = (page - 1) * size + 1;
    const last = Math.min(page * size, total);
    const text =
      pages === 1 ? `Showing all ${total} ${noun}` : `Showing ${first}–${last} of ${total} ${noun}`;
    const buttons =
      pages === 1
        ? ''
        : `<button type="button" class="efc-action" data-list-page="${tab}:${page - 1}"${
            page <= 1 ? ' disabled' : ''
          }>← Previous</button>
           <button type="button" class="efc-action" data-list-page="${tab}:${page + 1}"${
             page >= pages ? ' disabled' : ''
           }>Next →</button>`;
    return `<div class="efc-pager" style="display:flex;flex-wrap:wrap;align-items:center;gap:0.5rem;margin-top:1rem"><p class="efc-meta" role="status" style="margin:0 auto 0 0">${text}</p>${buttons}</div>`;
  }

  /**
   * Make the Previous / Next buttons of a paged tab reload it on the chosen page.
   * @returns {void} Nothing.
   */
  function wireListPager() {
    document.querySelectorAll('[data-list-page]').forEach(button => {
      button.addEventListener('click', () => {
        const [tab, page] = button.getAttribute('data-list-page').split(':');
        listPage[tab] = Math.max(1, Number(page) || 1);
        load();
      });
    });
  }

  /**
   * Load and render the active panel.
   * @returns {Promise<void>} Resolves when rendered.
   */
  // skipcq: JS-R1005 -- One switch across the admin panels keeps their shapes visible together.
  async function load({ focusQueue = false } = {}) {
    const panel = document.getElementById('efc-admin-panel');
    const sequence = ++loadSequence;
    const current = () => sequence === loadSequence && panel.isConnected;
    try {
      if (active === 'dashboard') {
        const data = await EFC.api(`${ADMIN}/dashboard`);
        if (!current()) {
          return;
        }
        panel.innerHTML = `<div class="efc-grid">
          ${metricGroup('Content', data.content)}
          ${metricGroup('Responsiveness', data.responsiveness)}
          ${metricGroup('Safety', data.safety)}
        </div>
        <p class="efc-meta">These are the measures we act on. We deliberately do not track member
          totals, online counts or raw post volume.</p>`;
        return;
      }

      if (active === 'reports') {
        const results = queueFrame(panel, 'reports');
        const filter = queueFilters.reports;
        const data = await EFC.api(
          `${ADMIN}/reports?status=${filter}&page=${listPage.reports}&limit=${QUEUE_PAGE_SIZE}`
        );
        if (!current()) {
          return;
        }
        if (!Array.isArray(data?.reports)) {
          throw new Error('Report queue unavailable');
        }
        const reports = data.reports;
        const pagination = confirmedPage(data, reports, 'reports', filter);
        results.innerHTML = reports.length
          ? `<ul class="efc-list">${reports
              .map(
                report => `<li class="efc-discussion efc-discussion--stacked">
                  <p class="efc-meta"><span class="efc-badge">${EFC.esc(report.priority)}</span>
                    ${EFC.esc(report.reasonLabel)} · ${EFC.esc(REPORT_STATUS_LABELS[report.status])} · ${EFC.esc(EFC.timeAgo(report.createdAt))}</p>
                  <p class="efc-discussion__excerpt">${EFC.esc(
                    report.snapshot?.body || ''
                  )}</p>
                  ${report.detail ? `<p class="efc-meta">Reporter said: ${EFC.esc(report.detail)}</p>` : ''}
                  <div class="efc-post__actions">
                    <button type="button" class="efc-action" data-report-action="actioned" data-id="${EFC.esc(
                      report.id
                    )}" data-revision="${EFC.esc(report.updatedAt || '')}">Uphold</button>
                    <button type="button" class="efc-action" data-report-action="dismissed" data-id="${EFC.esc(
                      report.id
                    )}" data-revision="${EFC.esc(report.updatedAt || '')}">Dismiss</button>
                    ${
                      report.discussionStableId
                        ? `<a class="efc-action" href="/community/discussion/${EFC.esc(
                            report.discussionStableId
                          )}">Open thread</a>`
                        : ''
                    }
                  </div>
                </li>`
              )
              .join('')}</ul>`
          : EFC.emptyState(
              'No reports in this queue',
              'There are no discussion reports matching this status.'
            );
        finishQueue(results, 'reports', pagination, 'reports', focusQueue);
        wireReportActions();
        return;
      }

      if (active === 'content') {
        const results = queueFrame(panel, 'content');
        const filter = queueFilters.content;
        const data = await EFC.api(
          `${ADMIN}/content?state=quarantined&type=${filter}&page=${listPage.content}&limit=${QUEUE_PAGE_SIZE}`
        );
        if (!current()) {
          return;
        }
        if (!Array.isArray(data?.items)) {
          throw new Error('Held content queue unavailable');
        }
        const items = data.items;
        const pagination = confirmedPage(data, items, 'content', filter);
        results.innerHTML = `<p class="efc-meta">Content held for review. Approving publishes it; removing keeps the record for the audit trail.</p>
          ${
            items.length
              ? `<ul class="efc-list">${items
                  .map(
                    (item, index) => `<li class="efc-discussion efc-discussion--stacked">
                      <h3 class="efc-discussion__title">${EFC.esc(item.title || 'Reply')}</h3>
                      <p class="efc-discussion__excerpt">${EFC.esc(item.excerpt)}</p>
                      <p class="efc-meta">${EFC.esc(item.author?.displayName || 'Unknown member')} · risk ${item.riskScore} · ${EFC.esc(
                        (item.riskSignals || []).join(', ') || 'no signals'
                      )}</p>
                      <div><button type="button" class="efc-action" data-held-evidence="${index}" aria-expanded="false" aria-controls="efc-held-evidence-${index}">View full text</button></div>
                      <div id="efc-held-evidence-${index}" data-held-detail hidden></div>
                      <div class="efc-post__actions">
                        <button type="button" class="efc-action" data-content-action="approve" data-type="${
                          item.kind
                        }" data-id="${EFC.esc(item.id)}" data-revision="${EFC.esc(item.updatedAt || '')}">Approve</button>
                        <button type="button" class="efc-action" data-content-action="remove" data-type="${
                          item.kind
                        }" data-id="${EFC.esc(item.id)}" data-revision="${EFC.esc(item.updatedAt || '')}">Remove</button>
                        <button type="button" class="efc-action" data-content-action="mark_spam" data-type="${
                          item.kind
                        }" data-id="${EFC.esc(item.id)}" data-revision="${EFC.esc(item.updatedAt || '')}">Mark as spam</button>
                      </div>
                    </li>`
                  )
                  .join('')}</ul>`
              : EFC.emptyState(
                  'Nothing held for review',
                  'No quarantined content matches this type.'
                )
          }`;
        finishQueue(results, 'content', pagination, 'held items', focusQueue);
        wireHeldEvidence(results, items);
        wireContentActions();
        return;
      }

      if (active === 'categories') {
        const data = await EFC.api(`${ADMIN}/categories`);
        if (!current()) {
          return;
        }
        panel.innerHTML = `<ul class="efc-list">${data.categories
          .map(
            category => `<li class="efc-discussion efc-discussion--stacked">
              <h3 class="efc-discussion__title">${EFC.esc(category.icon || '')} ${EFC.esc(category.name)}</h3>
              <p class="efc-meta">/${EFC.esc(category.slug)} · order ${category.order} · ${
                category.visible === false ? 'hidden' : 'visible'
              }${category.archived ? ' · archived' : ''}</p>
              <p class="efc-discussion__excerpt">${EFC.esc(category.description || '')}</p>
            </li>`
          )
          .join('')}</ul>`;
        return;
      }

      if (active === 'appeals') {
        const data = await EFC.api(
          `${ADMIN}/appeals?page=${listPage.appeals}&limit=${LIST_PAGE_SIZE}`
        );
        if (!current()) {
          return;
        }
        panel.innerHTML = data.appeals.length
          ? `<ul class="efc-list">${data.appeals
              .map(
                appeal => `<li class="efc-discussion efc-discussion--stacked">
                  <p class="efc-meta">${EFC.esc(appeal.status)} · ${EFC.esc(EFC.timeAgo(appeal.createdAt))}</p>
                  <p class="efc-discussion__excerpt">${EFC.esc(appeal.message)}</p>
                  <button type="button" class="efc-action" data-open-appeal="${EFC.esc(appeal.id)}">Open case</button>
                  <div data-case-detail></div>
                </li>`
              )
              .join('')}</ul>`
          : EFC.emptyState('No appeals', 'Nobody has appealed a moderation decision.');
        panel.querySelectorAll('[data-open-appeal]').forEach(button => {
          button.addEventListener('click', () => window.EFOpenAppealReview(button, load));
        });
        panel.insertAdjacentHTML('beforeend', listPagerHtml('appeals', data.pagination, 'appeals'));
        wireListPager();
        return;
      }

      if (active === 'audit') {
        const data = await EFC.api(`${ADMIN}/audit?page=${listPage.audit}&limit=${LIST_PAGE_SIZE}`);
        if (!current()) {
          return;
        }
        panel.innerHTML = data.actions.length
          ? `<ul class="efc-list">${data.actions
              .map(
                item => `<li class="efc-discussion efc-discussion--stacked">
                  <p class="efc-meta">${EFC.esc(String(item.action || '').replaceAll('_', ' '))} · ${EFC.esc(item.targetType)} ${EFC.esc(
                    item.targetId
                  )} · ${EFC.esc(item.moderatorHandle)} · ${EFC.esc(EFC.timeAgo(item.createdAt))}</p>
                  ${item.reason ? `<p class="efc-discussion__excerpt">${EFC.esc(item.reason)}</p>` : ''}
                </li>`
              )
              .join('')}</ul>`
          : EFC.emptyState('No moderation actions yet', 'The audit trail is empty.');
        panel.insertAdjacentHTML('beforeend', listPagerHtml('audit', data.pagination, 'actions'));
        wireListPager();
        return;
      }

      const data = await EFC.api(`${ADMIN}/settings`);
      if (!current()) {
        return;
      }
      panel.innerHTML = `<form class="efc-card" id="efc-admin-settings">
        <div class="efc-field">
          <label for="efc-setting-blocked">Blocked domains (one per line)</label>
          <textarea id="efc-setting-blocked">${EFC.esc(
            (data.settings.blockedDomains || []).join('\n')
          )}</textarea>
        </div>
        <div class="efc-field">
          <label for="efc-setting-allowed">Always-allowed domains (one per line)</label>
          <textarea id="efc-setting-allowed">${EFC.esc(
            (data.settings.allowedDomains || []).join('\n')
          )}</textarea>
        </div>
        <div class="efc-composer__row">
          <div class="efc-field">
            <label for="efc-setting-archive">Auto-archive after (days)</label>
            <input id="efc-setting-archive" type="number" min="0" value="${Number(
              data.settings.autoArchiveDays || 0
            )}" />
          </div>
          <div class="efc-field">
            <label for="efc-setting-old">Old-thread warning after (days)</label>
            <input id="efc-setting-old" type="number" min="0" value="${Number(
              data.settings.oldThreadWarningDays || 0
            )}" />
          </div>
        </div>
        <p><label><input type="checkbox" id="efc-setting-quarantine" ${
          data.settings.quarantineLowTrustLinks !== false ? 'checked' : ''
        } /> Hold links from low-trust accounts on dormant threads for review</label></p>
        <p><button type="submit" class="btn btn-primary">Save settings</button></p>
      </form>`;
      wireSettings();
    } catch (error) {
      if (!current()) {
        return;
      }
      const results = panel.querySelector('[data-queue-results]');
      if (results) {
        results.removeAttribute('aria-busy');
        results.innerHTML =
          error.status === 403
            ? EFC.emptyState('Moderator access required', 'Your account cannot open this queue.')
            : EFC.errorState('We could not load this queue.');
        results
          .querySelector('[data-efc-retry]')
          ?.addEventListener('click', () => load({ focusQueue: true }));
        if (focusQueue) {
          results.querySelector('[data-efc-retry]')?.focus();
        }
        return;
      }
      panel.innerHTML =
        error.status === 403
          ? EFC.emptyState(
              'Moderator access required',
              'Your account cannot open the community centre.'
            )
          : EFC.errorState('We could not load this section.');
    }
  }

  /**
   * Wire the report decision buttons.
   * @returns {void} Nothing.
   */
  function wireReportActions() {
    root.querySelectorAll('[data-report-action]').forEach(button => {
      button.addEventListener('click', async () => {
        const controls = Array.from(
          button.closest('.efc-post__actions').querySelectorAll('button')
        );
        if (button.disabled) {
          return;
        }
        controls.forEach(control => {
          control.disabled = true;
        });
        try {
          const result = await EFC.api(`${ADMIN}/reports/${button.dataset.id}`, {
            method: 'PATCH',
            body: {
              status: button.dataset.reportAction,
              expectedUpdatedAt: button.dataset.revision || null,
            },
          });
          if (
            result?.report?.id !== button.dataset.id ||
            result.report.status !== button.dataset.reportAction ||
            typeof result.changed !== 'boolean'
          ) {
            throw new Error('Report decision was not confirmed. Reload the queue.');
          }
          EFC.announce(result.changed ? 'Report decision recorded.' : 'Report already decided.');
          if (active === 'reports') {
            await load({ focusQueue: true });
          }
        } catch (error) {
          EFC.announce(error.message, 'error');
        } finally {
          controls.forEach(control => {
            control.disabled = false;
          });
        }
      });
    });
  }

  function hasHeldText(value) {
    return typeof value === 'string' && Boolean(value.trim());
  }

  function heldEvidenceConfirmed(data, item) {
    if (
      data?.id !== item.id ||
      data.kind !== item.kind ||
      data.state !== 'quarantined' ||
      data.updatedAt !== (item.updatedAt ?? null) ||
      !hasHeldText(data.text)
    ) {
      return false;
    }
    return item.kind === 'discussion'
      ? hasHeldText(data.title) && data.parent === null
      : data.title === null && hasHeldText(data.parent?.title) && hasHeldText(data.parent?.text);
  }

  function renderHeldEvidence(detail, data) {
    const fullText = 'white-space:pre-wrap;overflow-wrap:anywhere;margin:.5rem 0;';
    detail.innerHTML = `<h4 style="overflow-wrap:anywhere;">${data.kind === 'reply' ? 'Full reply text' : `Full discussion: ${EFC.esc(data.title)}`}</h4>
      <p style="${fullText}">${EFC.esc(data.text)}</p>
      ${
        data.parent
          ? `<h4>Parent discussion: ${EFC.esc(data.parent.title)}</h4>
        <p style="${fullText}">${EFC.esc(data.parent.text)}</p>`
          : ''
      }`;
    detail.setAttribute('aria-busy', 'false');
  }

  function closeHeldEvidence(entry) {
    if (entry) {
      entry.button.setAttribute('aria-expanded', 'false');
      entry.button.textContent = 'View full text';
      entry.detail.hidden = true;
      entry.detail.textContent = '';
      entry.detail.removeAttribute('aria-busy');
    }
  }

  function wireHeldEvidence(results, items) {
    let selected = null;
    results.querySelectorAll('[data-held-evidence]').forEach(button => {
      const item = items[Number(button.dataset.heldEvidence)];
      const detail = button.closest('li').querySelector('[data-held-detail]');
      button.addEventListener('click', async () => {
        const closing = selected?.button === button;
        closeHeldEvidence(selected);
        selected = null;
        if (closing) {
          return;
        }
        const entry = { button, detail };
        selected = entry;
        const current = () => selected === entry && button.isConnected && detail.isConnected;
        button.setAttribute('aria-expanded', 'true');
        button.textContent = 'Hide full text';
        detail.hidden = false;
        detail.setAttribute('aria-busy', 'true');
        detail.innerHTML = '<p role="status">Loading selected text…</p>';
        try {
          const data = await EFC.api(
            `${ADMIN}/content/${item.kind}/${encodeURIComponent(item.id)}/evidence?revision=${encodeURIComponent(item.updatedAt ?? '')}`
          );
          if (!current()) {
            return;
          }
          if (!heldEvidenceConfirmed(data, item)) {
            throw new Error('Selected text was not confirmed. Reload the queue.');
          }
          renderHeldEvidence(detail, data);
        } catch {
          if (current()) {
            detail.setAttribute('aria-busy', 'false');
            detail.innerHTML =
              '<p role="status">Complete selected text unavailable. Reload the queue or close and try again.</p>';
          }
        }
      });
    });
  }

  /**
   * Wire the content moderation buttons.
   * @returns {void} Nothing.
   */
  function wireContentActions() {
    root.querySelectorAll('[data-content-action]').forEach(button => {
      button.addEventListener('click', async () => {
        const controls = Array.from(
          button.closest('.efc-post__actions').querySelectorAll('button')
        );
        if (button.disabled) {
          return;
        }
        controls.forEach(control => {
          control.disabled = true;
        });
        try {
          const result = await EFC.api(
            `${ADMIN}/content/${button.dataset.type}/${button.dataset.id}/action`,
            {
              method: 'POST',
              body: {
                action: button.dataset.contentAction,
                expectedUpdatedAt: button.dataset.revision || null,
              },
            }
          );
          const expectedState =
            button.dataset.contentAction === 'approve' ? 'published' : 'removed';
          if (
            result?.applied !== button.dataset.contentAction ||
            result.state !== expectedState ||
            typeof result.changed !== 'boolean'
          ) {
            throw new Error('Content decision was not confirmed. Reload the queue.');
          }
          EFC.announce(result.changed ? 'Decision applied.' : 'Content already published.');
          if (active === 'content') {
            await load({ focusQueue: true });
          }
        } catch (error) {
          EFC.announce(error.message, 'error');
        } finally {
          controls.forEach(control => {
            control.disabled = false;
          });
        }
      });
    });
  }

  /**
   * Wire the settings form.
   * @returns {void} Nothing.
   */
  function wireSettings() {
    const form = document.getElementById('efc-admin-settings');
    if (!form) {
      return;
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const lines = id =>
        document
          .getElementById(id)
          .value.split('\n')
          .map(value => value.trim())
          .filter(Boolean);
      try {
        await EFC.api(`${ADMIN}/settings`, {
          method: 'PATCH',
          body: {
            blockedDomains: lines('efc-setting-blocked'),
            allowedDomains: lines('efc-setting-allowed'),
            autoArchiveDays: Number(document.getElementById('efc-setting-archive').value),
            oldThreadWarningDays: Number(document.getElementById('efc-setting-old').value),
            quarantineLowTrustLinks: document.getElementById('efc-setting-quarantine').checked,
          },
        });
        EFC.announce('Settings saved.');
      } catch (error) {
        EFC.announce(error.message, 'error');
      }
    });
  }

  // Unlike community/home.js, discussions.js, member.js, thread.js and
  // composer.js (the public community pages), this admin module never called
  // EFC.hideFallback() — so admin-community.html's server-rendered
  // #efc-noscript fallback (real HTML for no-JS/SEO) stayed visible forever,
  // showing a faint, wrongly-positioned "Community centre" heading behind
  // the real admin UI once this script took over.
  EFC.hideFallback();
  navigateFromAddress();
})();
