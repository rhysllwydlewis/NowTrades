'use strict';

const manualReviewUrl = '/contact?subject=Community%20moderation%20appeal#contact-form';

/**
 * Presentation only. The caller supplies an appeal action ID only when the
 * existing appeal service supports that action and the decision is recorded.
 * A manual review request is not an online appeal or an automatic remedy.
 */
function moderationNoticeDetails({ published, publishedUrl, hasDiscussion, appealActionId, publicReason }) {
  if (published) {
    return {
      metadata: {},
      message: publicReason || 'Your post was approved and is now visible in the community.',
      actionUrl: publishedUrl,
      actionText: hasDiscussion ? 'View discussion' : 'View community',
    };
  }

  if (appealActionId) {
    return {
      metadata: { appealActionId },
      message: publicReason || 'You can appeal this decision from the community help page.',
      actionUrl: '/community/help#appeals',
      actionText: 'Review decision',
    };
  }

  const instruction = 'This decision is not available in online appeals. Contact support with the date and reason to request a manual review.';
  return {
    metadata: {},
    message: publicReason ? `${publicReason} ${instruction}` : instruction,
    actionUrl: manualReviewUrl,
    actionText: 'Contact support',
  };
}

module.exports = { moderationNoticeDetails };
