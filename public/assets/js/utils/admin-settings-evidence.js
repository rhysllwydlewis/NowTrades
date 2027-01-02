'use strict';
(function () {
  const SITE_FIELDS = ['name', 'tagline', 'contactEmail', 'supportEmail'];
  const SIGNUP_MODES = ['disabled', 'popup', 'banner'];
  const CORE_FLAGS = [
    'registration',
    'supplierApplications',
    'reviews',
    'photoUploads',
    'supportTickets',
  ];
  const EDITABLE_FLAGS = [
    'pexelsCollage',
    'requirePackageApproval',
    'requirePublicCalendarApproval',
    'marketplaceAvailability',
    'quoteBooking',
    'bookingPayments',
  ];
  const PROMPT_FIELDS = [
    'missingPackages',
    'incompleteProfile',
    'missingPhotos',
    'uncategorized',
    'packagesMissingPhotos',
  ];

  const record = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const nonempty = value => typeof value === 'string' && Boolean(value.trim());
  const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
  const nullish = value => value === null || value === undefined;
  const validDate = value =>
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;

  function validInstant(value) {
    if (typeof value !== 'string') {
      return false;
    }
    const match =
      /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(
        value
      );
    return Boolean(
      match &&
      validDate(match[1]) &&
      Number(match[2]) <= 23 &&
      Number(match[3]) <= 59 &&
      Number(match[4]) <= 59 &&
      Number.isFinite(Date.parse(value))
    );
  }
  function validSite(value) {
    return record(value) && SITE_FIELDS.every(key => typeof value[key] === 'string');
  }
  function matchesSite(value, draft) {
    return validSite(value) && SITE_FIELDS.every(key => value[key] === draft[key]);
  }
  function validSignup(value) {
    return (
      record(value) &&
      SIGNUP_MODES.includes(value.mode) &&
      value.enabled === (value.mode !== 'disabled') &&
      nonnegative(value.delaySeconds) &&
      value.delaySeconds <= 300
    );
  }
  function matchesSignup(value, draft) {
    return (
      validSignup(value) && value.mode === draft.mode && value.delaySeconds === draft.delaySeconds
    );
  }

  function validOccasion(value) {
    return (
      record(value) &&
      nonempty(value.key) &&
      nonempty(value.name) &&
      typeof value.moves === 'boolean' &&
      ((value.start === null && value.end === null) ||
        (validDate(value.start) && validDate(value.end) && value.start <= value.end))
    );
  }
  function validSeasonalSettings(settings, keys) {
    const known = theme => theme === null || keys.has(theme);
    return (
      record(settings) &&
      typeof settings.auto === 'boolean' &&
      known(settings.manualTheme) &&
      (settings.returnToAutoOn === null || validDate(settings.returnToAutoOn)) &&
      Array.isArray(settings.excluded) &&
      new Set(settings.excluded).size === settings.excluded.length &&
      settings.excluded.every(key => keys.has(key))
    );
  }
  function validSeasonalResolution(value, keys) {
    const known = theme => theme === null || keys.has(theme);
    const resolved = value.resolved;
    return (
      record(resolved) &&
      ['auto', 'manual', 'returned'].includes(resolved.source) &&
      known(resolved.theme) &&
      (value.settings.auto ? resolved.source === 'auto' : resolved.source !== 'auto') &&
      (value.next === null ||
        (record(value.next) &&
          validDate(value.next.date) &&
          value.next.date > value.ukDate &&
          known(value.next.theme)))
    );
  }
  function validSeasonal(value) {
    if (
      !record(value) ||
      !Array.isArray(value.occasions) ||
      !value.occasions.length ||
      !value.occasions.every(validOccasion) ||
      !validDate(value.ukDate)
    ) {
      return false;
    }
    const keys = new Set(value.occasions.map(occasion => occasion.key));
    return (
      keys.size === value.occasions.length &&
      validSeasonalSettings(value.settings, keys) &&
      validSeasonalResolution(value, keys) &&
      Number.isSafeInteger(value.chineseNewYearTableEndsIn)
    );
  }
  function matchesSeasonal(value, draft) {
    return (
      validSeasonal(value) &&
      value.settings.auto === draft.auto &&
      value.settings.manualTheme === (draft.auto ? null : draft.manualTheme) &&
      value.settings.returnToAutoOn === (draft.auto ? null : draft.returnToAutoOn) &&
      JSON.stringify([...value.settings.excluded].sort()) ===
        JSON.stringify([...draft.excluded].sort())
    );
  }
  function validFeatures(value) {
    return (
      record(value) &&
      CORE_FLAGS.every(key => value[key] === true) &&
      EDITABLE_FLAGS.every(key => typeof value[key] === 'boolean')
    );
  }
  function matchesFeatures(value, draft) {
    return (
      validFeatures(value) &&
      [...CORE_FLAGS, ...EDITABLE_FLAGS].every(key => value[key] === draft[key])
    );
  }

  function validHistoryRow(row) {
    if (!record(row)) {
      return false;
    }
    const dates = [row.startedAt, row.finishedAt];
    const counts = [row.scanned, row.sent, row.skippedCadence, row.errors];
    return (
      dates.every(value => nullish(value) || validInstant(value)) &&
      counts.every(value => nullish(value) || nonnegative(value)) &&
      (nullish(row.trigger) || typeof row.trigger === 'string') &&
      (nullish(row.cappedByLimit) || typeof row.cappedByLimit === 'boolean') &&
      (dates.some(validInstant) || counts.some(nonnegative))
    );
  }
  function validEmailValues(value) {
    return (
      record(value) &&
      typeof value.enabled === 'boolean' &&
      nonempty(value.cron) &&
      record(value.promptTypes) &&
      PROMPT_FIELDS.every(key => typeof value.promptTypes[key] === 'boolean')
    );
  }
  function validEmailRead(value) {
    return (
      validEmailValues(value) &&
      value.cronInvalid === false &&
      (value.lastForceRunAt === null || validInstant(value.lastForceRunAt)) &&
      (value.lastRun === null || validHistoryRow(value.lastRun)) &&
      Array.isArray(value.runHistory) &&
      value.runHistory.every(validHistoryRow)
    );
  }
  function matchesEmailValues(value, draft) {
    return (
      validEmailValues(value) &&
      value.enabled === draft.enabled &&
      value.cron === draft.cron &&
      PROMPT_FIELDS.every(key => value.promptTypes[key] === draft.promptTypes[key])
    );
  }
  function historyTrigger(trigger) {
    if (trigger === 'manual') {
      return { label: 'MANUAL', colour: '#3730a3', background: '#e0e7ff' };
    }
    if (trigger === 'scheduler' || trigger === 'scheduled') {
      return { label: 'SCHEDULED', colour: '#166534', background: '#dcfce7' };
    }
    if (trigger === 'missed-run-catchup') {
      return { label: 'CATCH-UP', colour: '#92400e', background: '#fef3c7' };
    }
    return { label: 'UNKNOWN', colour: '#475569', background: '#f1f5f9' };
  }
  function showRetry(button, visible, label = 'Retry') {
    if (button) {
      button.hidden = !visible;
      button.style.display = visible ? '' : 'none';
      button.textContent = label;
    }
  }

  const api = {
    SITE_FIELDS,
    PROMPT_FIELDS,
    validInstant,
    validDate,
    validSite,
    matchesSite,
    validSignup,
    matchesSignup,
    validSeasonal,
    matchesSeasonal,
    validFeatures,
    matchesFeatures,
    validEmailRead,
    matchesEmailValues,
    validHistoryRow,
    historyTrigger,
    showRetry,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    window.AdminSettingsEvidence = api;
  }
})();
