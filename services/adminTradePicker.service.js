'use strict';

// Fixed label projection for the existing admin-only Services/Photos pickers.
// Keep source order, duplicate IDs and missing labels so existing selection and
// deep links retain their behavior. A failed source is not an empty picker.
async function readTradePicker(db) {
  const rows = await db.readAdminReportFields('tradePicker');
  if (
    !Array.isArray(rows) ||
    rows.some(
      row =>
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        Object.keys(row).some(key => key !== 'id' && key !== 'name')
    )
  ) {
    throw new Error('Trade picker source unavailable');
  }
  return rows;
}

module.exports = { readTradePicker };
