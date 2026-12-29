'use strict';

// Keep untrusted schedule text within modest, fixed limits before cron-parser
// expands list/range tokens (GHSA-r9w7-75q6-r884). The scheduler still checks
// calendar semantics with node-schedule after this syntactic safety gate.
const MAX_CRON_LENGTH = 1024;
const MAX_FIELD_LENGTH = 256;
const MAX_FIELD_ITEMS = 64;
const FIELD_ITEM =
  /^(?:[?*]|[0-9]{1,2}|[a-z]{1,3})(?:-(?:[0-9]{1,2}|[a-z]{1,3}))?(?:l|#[1-5])?(?:\/[0-9]{1,2})?$/i;

function boundedCronExpression(value) {
  if (
    typeof value !== 'string' ||
    value.length > MAX_CRON_LENGTH ||
    !/^[0-9a-z?*,/#\- \t]+$/i.test(value)
  ) {
    return false;
  }
  const fields = value.trim().split(/[ \t]+/);
  return (
    fields.length === 5 &&
    fields.every(field => {
      if (field.length > MAX_FIELD_LENGTH) {
        return false;
      }
      const items = field.split(',');
      return (
        items.length <= MAX_FIELD_ITEMS &&
        items.every(item => {
          if (!FIELD_ITEM.test(item)) {
            return false;
          }
          const step = item.split('/')[1];
          return step === undefined || (Number(step) >= 1 && Number(step) <= 60);
        })
      );
    })
  );
}

module.exports = { boundedCronExpression };
