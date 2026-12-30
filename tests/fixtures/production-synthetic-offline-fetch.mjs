// Preloaded only by the offline incident rehearsal. Never performs a network request.
const origin = 'https://nowtrades.com';
const profile = '/supplier/fixture';
const headings = new Map([
  ['/', '<h1>Find Local Trades, Now.</h1>'],
  ['/marketplace', '<h1 class="mkt-hero__title">Marketplace</h1>'],
  ['/pricing', '<h1 id="pricing-heading">Pricing</h1>'],
  ['/suppliers', '<h1>Find a trade for your project</h1>'],
  [profile, '<h1>Example trade</h1>'],
]);

globalThis.fetch = async input => {
  const url = new URL(input);
  if (url.origin === 'https://www.nowtrades.com') {
    return Response.redirect(origin + url.pathname, 308);
  }
  if (url.origin !== origin) throw Error('Unexpected fixture host');
  switch (url.pathname) {
    case '/api/ready':
      return process.env.SAMPLE_READY === 'yes'
        ? Response.json({ status: 'ready' })
        : Response.json({ status: 'not-ready' }, { status: 503 });
    case '/api/health':
      return Response.json({ status: 'ok' });
    case '/api/config':
      return Response.json({ version: 'fixture' });
    case '/deployment.json':
      return Response.json({ commit: 'a'.repeat(40) });
    case '/robots.txt':
      return new Response('User-agent: *');
    case '/sitemap.xml':
      return new Response(`<urlset><url><loc>${origin}${profile}</loc></url></urlset>`);
    case '/supplier':
      return Response.redirect(origin + profile, 308);
    default:
      if (!headings.has(url.pathname)) throw Error('Unexpected fixture path');
      const canonical = origin + url.pathname;
      const response = new Response(
        `<html><head><title>NowTrades fixture</title><meta name="description" content="Test page">
        <link rel="canonical" href="${canonical}"><meta name="robots" content="index,follow">
        <meta name="ef-public-supplier-id" content="fixture"><script type="application/ld+json" id="supplier-structured-data">{}</script>
        </head><body>${headings.get(url.pathname)}</body></html>`,
        { headers: { 'content-type': 'text/html' } }
      );
      Object.defineProperty(response, 'url', { value: canonical });
      return response;
  }
};
