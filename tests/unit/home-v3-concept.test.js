const fs = require('fs');
const path = require('path');
const { buildHomepageV3Preview } = require('../../utils/template-renderer');

describe('homepage V3 concept', () => {
  test('renders the NowTrades picture hero without the previous video stack', () => {
    const html = buildHomepageV3Preview(
      fs.readFileSync(path.join(__dirname, '../../public/home-v3.html'), 'utf8')
    );
    expect(html).toContain('class="nt-hero-art"');
    expect(html).toContain('Find Local Trades, <em>Now.</em>');
    expect(html).toMatch(/nowtrades-home\.js\?v=/);
    expect(html).not.toContain('/assets/js/pages/home-v3-video.js');
    expect(html).not.toContain('/assets/js/pages/home-v2.js');
    expect(html).not.toContain('/assets/js/utils/pexels-client.js');
  });

  test('does not request videos or third-party media scripts for the new hero', () => {
    const html = buildHomepageV3Preview(
      fs.readFileSync(path.join(__dirname, '../../public/home-v3.html'), 'utf8')
    );
    expect(html).not.toMatch(/<video|type="video|videos\.pexels\.com/);
    expect(html).toMatch(/<img src="\/assets\/nowtrades\/hero-primary\.webp\?v=[a-f0-9]{12}" width="\d+" height="\d+"/);
    expect(html).toContain('decoding="async"');
  });
});
