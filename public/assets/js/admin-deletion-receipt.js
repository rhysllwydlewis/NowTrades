'use strict';

(function () {
  function render(result, recipients, type) {
    const ids = recipients.map(row => row.id);
    const names = new Map(recipients.map(row => [row.id, row.name || row.id]));
    const rows = result?.results;
    if (
      !Array.isArray(rows) ||
      rows.length !== ids.length ||
      new Set(rows.map(row => row.id)).size !== ids.length ||
      !ids.every(id => rows.some(row => row.id === id)) ||
      rows.some(row => !['deleted', 'skipped', 'failed'].includes(row.outcome))
    ) {
      throw new Error(
        'Individual deletion results could not be confirmed. Reload before retrying.'
      );
    }
    const deleted = rows.filter(row => row.outcome === 'deleted').length;
    const skipped = rows.filter(row => row.outcome === 'skipped').length;
    const failed = rows.length - deleted - skipped;
    if (
      result.deletedCount !== deleted ||
      result.skippedCount !== skipped ||
      result.failedCount !== failed
    ) {
      throw new Error(
        'Deletion totals did not match the individual results. Reload before retrying.'
      );
    }
    const needsCleanup = row =>
      row.outcome === 'deleted' && Boolean(row.cleanupPending || row.media?.unconfirmed > 0);
    const pending = rows.filter(needsCleanup).length;
    if (result.cleanupPending !== pending) {
      throw new Error('Cleanup results could not be confirmed. Reload before retrying.');
    }
    const account = type === 'account';
    const noun = account
      ? `account${deleted === 1 ? '' : 's'}`
      : `trade business${deleted === 1 ? '' : 'es'}`;
    const auditMissing = result.auditRecorded === false;
    const summary = `Deleted ${deleted} ${noun}. ${skipped} skipped, ${failed} failed.${pending ? (account ? ` ${pending} need follow-up.` : ` ${pending} media cleanup${pending === 1 ? '' : 's'} unconfirmed.`) : ''}${auditMissing ? ' Audit receipt not confirmed.' : ''}`;
    const list = document.getElementById('deletionBatchResults');
    list.replaceChildren();
    for (const row of rows) {
      const entry = document.createElement('li');
      const outcome =
        row.outcome === 'deleted'
          ? `Deleted${needsCleanup(row) ? (account ? '; follow-up remains' : '; media cleanup not confirmed') : ''}.`
          : row.outcome === 'skipped'
            ? `Skipped: ${row.reason === 'protected_account' ? 'protected account' : row.reason === 'not_found' ? 'not found' : 'not eligible'}.`
            : `Failed: ${String(row.error || 'Removal not confirmed').replace(/\.$/, '')}.`;
      entry.textContent = `${names.get(row.id)}: ${outcome}`;
      list.append(entry);
    }
    document.getElementById('deletionBatchSummary').textContent = summary;
    document.getElementById('deletionBatchReceipt').hidden = false;
    return {
      summary,
      tone: deleted > 0 && !failed && !pending && !auditMissing ? 'success' : 'warning',
      failedIds: rows.filter(row => row.outcome === 'failed').map(row => row.id),
    };
  }

  window.AdminDeletionReceipt = { render };
})();
