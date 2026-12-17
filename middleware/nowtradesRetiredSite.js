'use strict';

// Retain the original template and account data for compatibility, but do not
// render the obsolete public product or initiate an RSVP API request.
module.exports = function retirePublicSite(app) {
  app.get(['/wedding', '/wedding.html', '/wedding/*'], (_req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(410).type('html').send(`<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Page retired | NowTrades</title>
<link rel="icon" href="/assets/nowtrades/tab-9acd1b59e0b0.svg">
</head>
<body>
<main>
  <a href="/"><img src="/assets/nowtrades/logo.svg?v=78e8cbada688" width="190" height="40" alt="NowTrades home"></a>
  <h1>This page is no longer available</h1>
  <p>NowTrades helps you plan home improvements and find local tradespeople.</p>
  <a href="/suppliers">Find local tradespeople</a>
</main>
</body>
</html>`);
  });
};
