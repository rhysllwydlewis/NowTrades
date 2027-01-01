'use strict';

const fs = require('fs');
const path = require('path');
const { moderationNoticeDetails } = require('../../utils/communityModerationNotice');

// Only exercise the existing pure eligibility predicate; no datastore, notices,
// moderation actions, member lookups or appeal submission are performed.
jest.mock('../../db-unified', () => ({}), { virtual: true });
jest.mock('../../services/community.service', () => ({}), { virtual: true });
jest.mock('../../services/contentSanitizer', () => ({}), { virtual: true });
jest.mock('../../models/CommunityContent', () => ({ COLLECTIONS: {}, LIMITS: {} }), { virtual: true });
const { canLinkAction } = require('../../services/communityAppeals.service');

const details = (action, extra = {}) => moderationNoticeDetails({
  published: action === 'approve',
  publishedUrl: '/community/fixture',
  hasDiscussion: true,
  appealActionId: canLinkAction(action) ? 'fixture-audit' : null,
  ...extra,
});

test.each(['', 'Repeated promotion was removed.'])(
  'spam uses the documented manual support route, not an unsupported online appeal (%s)',
  publicReason => {
    expect(canLinkAction('mark_spam')).toBe(false);
    const notice = details('mark_spam', { publicReason });
    expect(notice.metadata).toEqual({});
    expect(notice.actionText).toBe('Contact support');
    expect(notice.actionUrl).toBe('/contact?subject=Community%20moderation%20appeal#contact-form');
    const help = fs.readFileSync(path.join(__dirname, '../../public/community-help.html'), 'utf8');
    expect(help).toContain(`href="${notice.actionUrl}"`);
    expect(notice.message).toContain('not available in online appeals');
    expect(notice.message).toContain('request a manual review');
    expect(notice.message).not.toContain('You can appeal this decision');
    if (publicReason) {
      expect(notice.message).toContain(publicReason);
    }
  }
);

test.each(['hide', 'remove', 'quarantine', 'archive', 'lock'])(
  'preserves existing linked online appeal capability for %s',
  action => {
    expect(canLinkAction(action)).toBe(true);
    expect(details(action)).toEqual({
      metadata: { appealActionId: 'fixture-audit' },
      message: 'You can appeal this decision from the community help page.',
      actionUrl: '/community/help#appeals',
      actionText: 'Review decision',
    });
  }
);

test('a supported action without a recorded decision ID never promises an online appeal', () => {
  const notice = details('remove', { appealActionId: null });
  expect(notice.metadata).toEqual({});
  expect(notice.message).toContain('request a manual review');
  expect(notice.actionText).toBe('Contact support');
});

test('publication retains the public discussion destination rather than offering a review', () => {
  expect(details('approve')).toEqual({
    metadata: {},
    message: 'Your post was approved and is now visible in the community.',
    actionUrl: '/community/fixture',
    actionText: 'View discussion',
  });
});

test('the route still derives eligibility from the existing predicate and recorded audit ID', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../routes/admin-community.js'), 'utf8');
  expect(source).toContain('appealActionId: auditId && appealsService.canLinkAction(action) ? auditId : null');
  expect(source).toContain('...moderationNoticeDetails({');
});
