'use strict';

// Project the existing scheduler result; never execute a job from this module.
function contentReviewRunReceipt(result) {
  if (
    !result ||
    result.error ||
    typeof result.skipped !== 'boolean' ||
    !Array.isArray(result.created) ||
    !result.created.every(task => typeof task?.id === 'string' && task.id) ||
    (result.skipped && result.created.length)
  ) {
    return { ok: false, outcome: 'failed', createdCount: null };
  }
  if (result.skipped) {
    return { ok: true, outcome: 'skipped', createdCount: 0 };
  }
  const product = result.productChanges;
  const createdProduct = Boolean(
    product?.task?.created === true &&
    typeof product.task.task?.id === 'string' &&
    product.task.task.id
  );
  const createdCount = result.created.length + (createdProduct ? 1 : 0);
  if (
    !product ||
    product.error ||
    typeof product.skipped !== 'boolean' ||
    (product.task?.created === true && !createdProduct)
  ) {
    return { ok: false, outcome: 'partial', createdCount };
  }
  return {
    ok: true,
    outcome: createdCount > 0 ? 'created' : 'no_new_tasks',
    createdCount,
    deploymentSkipped: product.skipped,
  };
}

module.exports = { contentReviewRunReceipt };
