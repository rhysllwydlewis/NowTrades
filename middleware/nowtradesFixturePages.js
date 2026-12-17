'use strict';

// The hosted preview runs with NODE_ENV=development. It is not a local UI
// fixture server, and must not publish these standalone demonstration screens.
module.exports = function registerFixtureBoundary(app, env = process.env) {
  if (env.NODE_ENV === 'test') return;
  if (env.NODE_ENV === 'development' && env.NOWTRADES_PRIVATE_DEMO !== 'true') return;
  const fixtures = [
    'mobile-preview',
    'supplier-card-showcase',
    'messaging-demo',
    'test-notifications',
    'demo-loading-spinner',
    'google-auth-diagnostics',
  ];
  app.get(
    fixtures.flatMap(name => [`/${name}`, `/${name}.html`]),
    (_req, res) => {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).type('text').send('Page not found');
    }
  );
};
