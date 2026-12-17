'use strict';

/**
 * Media economy for the homepage hero collage.
 *
 * A desktop Lighthouse run of the homepage transferred about 55 MB, nearly all
 * of it Pexels video for four tiles that render a few hundred pixels wide, and
 * the collage was initialised two to three times. These tests pin the client
 * side of the fix: overlapping `load()` calls share one run, slow or
 * Save-Data connections skip video, only a couple of videos per category are
 * kept, and the cycle (which downloads the next item for every tile on a
 * timer) pauses while the collage cannot be seen.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');
const MODULE_PATH = path.join(ROOT, 'public/assets/js/collage/hero-collage.js');
const INDEX_PATH = path.join(ROOT, 'public/index.html');

const moduleSource = fs.readFileSync(MODULE_PATH, 'utf8');
const indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');

/**
 * Evaluate the module in a bare sandbox (same shape as the other collage
 * tests) with a few extras the behaviours under test need.
 */
function loadModule(extras = {}) {
  const sandbox = {
    window: {},
    navigator: { onLine: true },
    document: {
      hidden: false,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    URLSearchParams,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    ...extras,
  };
  sandbox.window = sandbox;
  sandbox.window.location = { hostname: 'event-flow.co.uk', search: '' };
  sandbox.location = sandbox.window.location;
  vm.createContext(sandbox);
  vm.runInContext(moduleSource, sandbox);
  return sandbox;
}

const evaluate = (sandbox, expression) => vm.runInContext(expression, sandbox);

describe('overlapping EFHeroCollage.load() calls share one run', () => {
  /** A fetch that answers once `release()` is called, counting its calls. */
  function pendingFetch() {
    let release;
    const gate = new Promise(resolve => {
      release = resolve;
    });
    const fetch = jest.fn(async () => {
      await gate;
      return { ok: false, status: 503 };
    });
    return { fetch, release };
  }

  test('three calls before the settings answer make one settings request', async () => {
    const { fetch, release } = pendingFetch();
    const { window } = loadModule({ fetch });

    // What home-init.js does: DOMContentLoaded, +1s, and window load.
    const calls = [
      window.EFHeroCollage.load(),
      window.EFHeroCollage.load(),
      window.EFHeroCollage.load(),
    ];
    release();
    await Promise.all(calls);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/api/v1/public/homepage-settings');
  });

  test('the overlapping callers receive the same promise', () => {
    const { fetch } = pendingFetch();
    const { window } = loadModule({ fetch });
    const first = window.EFHeroCollage.load();
    const second = window.EFHeroCollage.load();
    expect(second).toBe(first);
  });

  test('a finished run does not block a later retry (e.g. after coming back online)', async () => {
    const fetch = jest.fn(async () => ({ ok: false, status: 503 }));
    const { window } = loadModule({ fetch });

    await window.EFHeroCollage.load();
    await window.EFHeroCollage.load();

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('a run that throws clears the in-flight state so the next call can try again', async () => {
    const fetch = jest
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ ok: false, status: 503 });
    const { window } = loadModule({ fetch });

    await window.EFHeroCollage.load();
    await window.EFHeroCollage.load();

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('an already-initialised collage still short-circuits without any request', async () => {
    const fetch = jest.fn();
    const sandbox = loadModule({ fetch });
    sandbox.window.__collageWidgetInitialized = true;

    await sandbox.window.EFHeroCollage.load();

    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('isSlowConnectionForVideo', () => {
  const slow = connection => {
    const sandbox = loadModule({ navigator: { onLine: true, connection } });
    return evaluate(sandbox, 'isSlowConnectionForVideo()');
  };

  test('is false on a fast connection and when the API is unavailable', () => {
    expect(slow({ effectiveType: '4g', saveData: false })).toBe(false);
    expect(slow(undefined)).toBe(false);
    expect(slow({})).toBe(false);
  });

  test.each([['slow-2g'], ['2g'], ['3g']])('is true on %s', effectiveType => {
    expect(slow({ effectiveType })).toBe(true);
  });

  test('is true when the visitor has asked for less data, even on a fast connection', () => {
    expect(slow({ effectiveType: '4g', saveData: true })).toBe(true);
  });
});

describe('the number of videos kept per category', () => {
  test('is a small fixed cap', () => {
    const sandbox = loadModule();
    expect(evaluate(sandbox, 'MAX_COLLAGE_VIDEOS_PER_CATEGORY')).toBe(2);
  });

  test('is applied to the videos the collage endpoint returns', () => {
    // The request loop is async and DOM-heavy, so pin the contract at source
    // level: the cap sits between filtering the valid videos and mapping them.
    expect(moduleSource).toMatch(
      /return isValid;\s*\}\)\s*\.slice\(0, MAX_COLLAGE_VIDEOS_PER_CATEGORY\)\s*\.map\(video => \(\{/
    );
  });

  test('video is not requested at all on a slow or Save-Data connection', () => {
    expect(moduleSource).toMatch(
      /const requestVideos =\s*mediaTypes\?\.videos !== false &&\s*!isHeroVideoMobileViewport\(\) &&\s*!isSlowConnectionForVideo\(\);/
    );
  });
});

describe('cycling pauses when the collage cannot be seen', () => {
  /** An IntersectionObserver that lets a test push visibility changes. */
  function fakeObserverEnv() {
    const instances = [];
    class FakeIntersectionObserver {
      constructor(callback) {
        this.callback = callback;
        this.observed = [];
        this.disconnected = false;
        instances.push(this);
      }
      observe(element) {
        this.observed.push(element);
      }
      disconnect() {
        this.disconnected = true;
      }
    }
    return { FakeIntersectionObserver, instances };
  }

  const frameIn = root => ({
    closest: selector => (selector.includes('.hero-collage') ? root : null),
  });

  test('is allowed by default, before anything has been observed', () => {
    const sandbox = loadModule();
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(true);
  });

  test('is not allowed while the tab is hidden', () => {
    const sandbox = loadModule();
    sandbox.document.hidden = true;
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(false);
    sandbox.document.hidden = false;
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(true);
  });

  test('follows the collage in and out of the viewport', () => {
    const { FakeIntersectionObserver, instances } = fakeObserverEnv();
    const sandbox = loadModule({ IntersectionObserver: FakeIntersectionObserver });
    const root = { id: 'collage-root' };

    sandbox.observeCollageVisibility([frameIn(root)]);

    expect(instances).toHaveLength(1);
    expect(instances[0].observed).toEqual([root]);
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(true);

    instances[0].callback([{ isIntersecting: false }]);
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(false);

    instances[0].callback([{ isIntersecting: true }]);
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(true);
  });

  test('uses the most recent entry when several arrive together', () => {
    const { FakeIntersectionObserver, instances } = fakeObserverEnv();
    const sandbox = loadModule({ IntersectionObserver: FakeIntersectionObserver });
    sandbox.observeCollageVisibility([frameIn({})]);

    instances[0].callback([{ isIntersecting: true }, { isIntersecting: false }]);

    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(false);
  });

  test('keeps cycling when IntersectionObserver is unavailable', () => {
    const sandbox = loadModule();
    sandbox.observeCollageVisibility([frameIn({})]);
    expect(evaluate(sandbox, 'isCollageCycleAllowed()')).toBe(true);
  });

  test('replaces an earlier observer instead of leaking it', () => {
    const { FakeIntersectionObserver, instances } = fakeObserverEnv();
    const sandbox = loadModule({ IntersectionObserver: FakeIntersectionObserver });

    sandbox.observeCollageVisibility([frameIn({})]);
    sandbox.observeCollageVisibility([frameIn({})]);

    expect(instances).toHaveLength(2);
    expect(instances[0].disconnected).toBe(true);
    expect(instances[1].disconnected).toBe(false);
  });

  test('cleanup disconnects the observer', () => {
    const { FakeIntersectionObserver, instances } = fakeObserverEnv();
    const sandbox = loadModule({ IntersectionObserver: FakeIntersectionObserver });
    sandbox.observeCollageVisibility([frameIn({})]);

    sandbox.window.EFHeroCollage.cleanup();

    expect(instances[0].disconnected).toBe(true);
    expect(sandbox.window.__collageVisibilityObserver).toBeNull();
  });

  test('both the interval and the watchdog restart use the gated tick', () => {
    expect(moduleSource).toMatch(
      /pexelsCollageIntervalId = setInterval\(tickCollage, effectiveIntervalMs\)/g
    );
    expect(moduleSource.match(/setInterval\(tickCollage, effectiveIntervalMs\)/g)).toHaveLength(2);
    expect(moduleSource).toMatch(
      /if \(!isCollageCycleAllowed\(\)\) \{\s*window\.__collageLastCycleTime = Date\.now\(\);\s*return;\s*\}/
    );
  });
});

/** A stand-in for an <img>, with real attribute semantics for the ones we touch. */
function fakeImg(attrs = {}) {
  const attributes = new Map(Object.entries(attrs));
  const img = {
    tagName: 'IMG',
    className: 'tile-img',
    parentElement: null,
    style: { cssText: '', opacity: '0' },
    classList: { add: () => {}, remove: () => {}, contains: () => false },
    alt: '',
    decoding: '',
    setAttribute: (name, value) => attributes.set(name, String(value)),
    getAttribute: name => (attributes.has(name) ? attributes.get(name) : null),
    hasAttribute: name => attributes.has(name),
    removeAttribute: name => attributes.delete(name),
    replaceWith: () => {},
  };
  // srcset / sizes / src behave as attributes, as on a real element.
  for (const name of ['src', 'srcset', 'sizes']) {
    Object.defineProperty(img, name, {
      get: () => attributes.get(name),
      set: value => {
        attributes.set(name, String(value));
      },
    });
  }
  return img;
}

describe('addCacheBuster', () => {
  const bust = url => evaluate(loadModule(), `addCacheBuster(${JSON.stringify(url)})`);

  test('leaves an immutable Pexels CDN URL exactly as it was', () => {
    const url = 'https://images.pexels.com/photos/1/pexels-photo-1.jpeg?auto=compress&h=350';
    expect(bust(url)).toBe(url);
  });

  test('still busts an uploaded or local image, which may be replaced in place', () => {
    expect(bust('/uploads/collage/venue.jpg')).toMatch(/^\/uploads\/collage\/venue\.jpg\?cb=\d+$/);
    expect(bust('https://event-flow.co.uk/api/photos/p1?x=1')).toMatch(/\?x=1&cb=\d+$/);
  });

  test('does not treat a lookalike host as Pexels', () => {
    expect(bust('https://images.pexels.com.evil.example/a.jpg')).toMatch(/\?cb=\d+$/);
    expect(bust('https://evil.example/images.pexels.com/a.jpg')).toMatch(/\?cb=\d+$/);
  });

  test('passes an empty value straight through', () => {
    expect(bust('')).toBe('');
  });
});

describe('applyCollagePhoto keeps src and srcset in step', () => {
  const photo = n => ({
    url: `https://images.pexels.com/photos/${n}/p.jpeg?h=350`,
    srcset: `https://images.pexels.com/photos/${n}/p.jpeg?h=130 340w, https://images.pexels.com/photos/${n}/p.jpeg?h=350 940w`,
  });

  test('replaces the previous photo srcset, so the new photo is the one displayed', () => {
    const sandbox = loadModule();
    const img = fakeImg({ src: photo(1).url, srcset: photo(1).srcset, sizes: '25vw' });

    sandbox.applyCollagePhoto(img, photo(2), { getBoundingClientRect: () => ({ width: 230 }) });

    expect(img.src).toBe(photo(2).url);
    expect(img.srcset).toBe(photo(2).srcset);
    expect(img.srcset).not.toContain('/photos/1/');
  });

  test('removes a stale srcset when the new photo has none (the bug: it would win over src)', () => {
    const sandbox = loadModule();
    const img = fakeImg({
      src: '/old.jpg',
      srcset: 'old-1.jpg 340w, old-2.jpg 940w',
      sizes: '25vw',
    });

    sandbox.applyCollagePhoto(img, { url: '/uploads/new.jpg' }, null);

    expect(img.hasAttribute('srcset')).toBe(false);
    expect(img.hasAttribute('sizes')).toBe(false);
    expect(img.src).toMatch(/^\/uploads\/new\.jpg\?cb=\d+$/);
  });

  test('does not add a cache-buster to a Pexels photo', () => {
    const sandbox = loadModule();
    const img = fakeImg({});
    sandbox.applyCollagePhoto(img, photo(3), null);
    expect(img.src).toBe(photo(3).url);
    expect(img.src).not.toContain('cb=');
  });
});

describe('cycleWidgetMedia photo to photo', () => {
  /**
   * Run one cycle tick for a single tile and return the tile's <img>.
   * Timers run immediately and `Image` loads instantly, so the whole
   * transition completes synchronously.
   */
  function cycleOnce({ staleSrcset }) {
    const first = {
      url: 'https://images.pexels.com/photos/1/p.jpeg?h=350',
      srcset: 'https://images.pexels.com/photos/1/p.jpeg?h=130 340w',
      type: 'photo',
      photographer: 'A',
    };
    const second = {
      url: 'https://images.pexels.com/photos/2/p.jpeg?h=350',
      srcset: 'https://images.pexels.com/photos/2/p.jpeg?h=130 340w',
      type: 'photo',
      photographer: 'B',
    };
    const img = fakeImg(
      staleSrcset ? { src: first.url, srcset: first.srcset, sizes: '25vw' } : { src: first.url }
    );
    const frame = {
      getBoundingClientRect: () => ({ width: 230 }),
      querySelector: () => img,
    };
    const loads = [];
    class FakeImage {
      set src(value) {
        loads.push(value);
        if (this.onload) {
          this.onload();
        } else {
          Promise.resolve().then(() => this.onload && this.onload());
        }
      }
    }
    const sandbox = loadModule({
      Image: FakeImage,
      setTimeout: callback => callback(),
      innerWidth: 1280,
    });
    sandbox.document.body = { contains: () => true };
    sandbox.document.createElement = () => ({});
    evaluate(sandbox, 'addCreatorCredit = () => {}; removeCreatorCredit = () => {};');

    sandbox.cycleWidgetMedia(
      { venues: [first, second] },
      { venues: 0 },
      [frame],
      { venues: 0 },
      false
    );
    return { img, first, second, loads };
  }

  test('shows the next photo instead of keeping the first one on screen', async () => {
    const { img, second } = cycleOnce({ staleSrcset: true });
    await Promise.resolve();

    expect(img.src).toBe(second.url);
    expect(img.srcset).toBe(second.srcset);
    expect(img.srcset).not.toContain('/photos/1/');
  });

  test('downloads the next photo once: the displayed URL is the preloaded one', async () => {
    const { img, second, loads } = cycleOnce({ staleSrcset: true });
    await Promise.resolve();

    expect(loads).toEqual([second.url]);
    expect(img.src).toBe(loads[0]);
  });
});

describe('NowTrades homepage media economy', () => {
  const sharp = require('sharp');
  const media = path.join(ROOT, 'public/assets/nowtrades');

  test.each([
    ['hero-primary-640.webp', 640, 70_000],
    ['hero-primary-960.webp', 960, 120_000],
    ['hero-primary.webp', 1774, 300_000],
  ])('ships %s at its declared width and within budget', async (file, width, limit) => {
    const image = path.join(media, file);
    expect(fs.statSync(image).size).toBeLessThan(limit);
    const metadata = await sharp(image).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.width).toBe(width);
    expect(Math.abs(metadata.width / metadata.height - 2)).toBeLessThan(0.01);
    expect(indexHtml).toContain(`/assets/nowtrades/${file}`);
  });

  test.each([
    'plumbing',
    'electrical',
    'roofing',
    'carpentry',
    'decorating',
    'heating-gas',
    'landscaping',
    'tiling',
    'handyman',
  ])('the %s category has its own sized local icon', name => {
    const card = indexHtml.match(new RegExp(`<a data-photo="${name}"[^>]*>[\\s\\S]*?</a>`))[0];
    expect(card).toContain(`src="/assets/nowtrades/icon-${name}.svg"`);
    expect(card).toContain('width="25" height="25" alt=""');
    expect(fs.statSync(path.join(media, `icon-${name}.svg`)).size).toBeLessThan(10_000);
  });

  test('does not bring the retired video runtime back and versions current homepage scripts', () => {
    expect(indexHtml).not.toMatch(/<video|type="video/);
    expect(indexHtml).not.toMatch(/hero-collage\.js|home-init\.js|videos\.pexels\.com/);
    expect(indexHtml).toMatch(/nowtrades-home\.js\?v=[\w.-]+/);
    expect(indexHtml).toMatch(/quote-request-modal\.js\?v=[\w.-]+/);
  });
});
