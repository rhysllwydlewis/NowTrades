'use strict';
// Isolated read-only preview of the original pre-rebrand EventFlow snapshot.
// This file is the sole addition to the original repository tree.
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const app = express();
const root = path.join(__dirname,'..','public');
app.disable('x-powered-by');
app.use((req,res,next)=>{
 res.set({'X-Robots-Tag':'noindex, nofollow, noarchive','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'"});
 next();
});
app.get(['/api/ready','/api/health'],(req,res)=>res.json({status:'ok',mode:'original-copy-demo',database:false,email:false,payments:false}));
app.get('/robots.txt',(req,res)=>res.type('text').send('User-agent: *\nDisallow: /\n'));
function demoRole(req){return (req.headers.cookie||'').match(/(?:^|;\s*)nt_demo_role=(customer|supplier)(?:;|$)/)?.[1]||null;}
app.use('/assets',express.static(path.join(root,'assets'),{dotfiles:'deny',index:false,redirect:false}));
app.get('/assets/js/config/canonical-base.js',(req,res)=>res.type('js').send("window.EF_CANONICAL_BASE = window.location.origin;"));
app.get('/api/v2/search/suppliers', (req, res) => {
  const mockSuppliers = [
    {
      id: 'mock-sup-1',
      name: 'The Grand Venue',
      category: 'Venues',
      location: 'London, UK',
      description_short: 'Stunning event space in central London with capacity for 500 guests.',
      logo: '',
      approved: true,
      verified: true,
      rating: 4.8,
      averageRating: 4.8,
      reviewCount: 23,
      subscriptionTier: 'pro',
      ownerUserId: '',
      topPackages: [
        {
          id: 'mock-pkg-1',
          slug: 'garden-party-package',
          title: 'Garden Party Package',
          price: '£1,200 / event',
          description: 'Full outdoor garden setup with catering, decorations and staff included.',
          image: '',
        },
        {
          id: 'mock-pkg-2',
          slug: 'intimate-dinner',
          title: 'Intimate Dinner',
          price: '£850 / event',
          description: 'Intimate dining experience for up to 30 guests.',
          image: '',
        },
      ],
    },
    {
      id: 'mock-sup-2',
      name: 'Pixel Perfect Photography',
      category: 'Photography',
      location: 'Manchester, UK',
      description_short: 'Award-winning wedding and event photography since 2010.',
      logo: '',
      approved: true,
      subscriptionTier: 'pro_plus',
      ownerUserId: '',
      topPackages: [
        {
          id: 'mock-pkg-3',
          slug: 'wedding-full-day',
          title: 'Wedding Full Day',
          price: '£1,800',
          description: 'Full day wedding photography from prep to reception.',
          image: '',
        },
      ],
    },
    {
      id: 'mock-sup-3',
      name: 'Simply Catering Co',
      category: 'Catering',
      location: 'Birmingham, UK',
      description_short: 'Fresh, locally-sourced catering for events of all sizes.',
      logo: '',
      approved: true,
      ownerUserId: '',
      topPackages: [],
    },
  ];

  res.json({
    data: {
      results: mockSuppliers,
      pagination: { total: mockSuppliers.length, page: 1, limit: 20, totalPages: 1 },
      appliedSort: 'relevance',
    },
  });
});

// Stub spotlight + featured package carousel endpoints.
// These MUST be registered before /api/packages/:slug or Express will treat
// "spotlight" / "featured" as slug parameters and return the package detail stub.
// Deliberately includes packages where pkg.image is the placeholder but gallery
// has real images, to exercise and visually verify the resolvePackageImage() fix
// (the client-side resolver in home-init.js falls back to gallery when image is placeholder).
const PLACEHOLDER_IMG = '/assets/images/placeholders/package-event.svg';
const mockCarouselPackages = [
  {
    id: 'mock-spot-1',
    slug: 'barn-exclusive-hire',
    title: 'Barn Exclusive Hire',
    supplier_name: 'The Rustic Barn Venue',
    description: 'Transform our stunning rustic barn into your dream event space.',
    price_display: '£1,200',
    // image is placeholder — client-side resolver must fall back to gallery[0]
    image: PLACEHOLDER_IMG,
    gallery: [{ url: '/assets/images/collage-venue.jpg' }],
    featured: true,
  },
  {
    id: 'mock-spot-2',
    slug: 'wedding-full-day-photography',
    title: 'Wedding Full Day Photography',
    supplier_name: 'Pixel Perfect Photography',
    description: 'Full day wedding photography from prep to reception.',
    price_display: '£1,800',
    // image is a real path — resolver must use it directly
    image: '/assets/images/collage-photography.jpg',
    gallery: [],
    featured: false,
  },
  {
    id: 'mock-spot-3',
    slug: 'corporate-catering-package',
    title: 'Corporate Catering Package',
    supplier_name: 'Simply Catering Co',
    description: 'Fresh, locally-sourced catering for events of all sizes.',
    price_display: '£650',
    // both image and gallery are absent — resolver must return placeholder
    image: PLACEHOLDER_IMG,
    gallery: [],
    featured: false,
  },
  {
    id: 'mock-spot-4',
    slug: 'garden-party-package',
    title: 'Garden Party Package',
    supplier_name: 'The Grand Venue',
    description: 'Full outdoor garden setup with catering and staff included.',
    price_display: '£950',
    image: PLACEHOLDER_IMG,
    gallery: ['/assets/images/collage-catering.jpg'],
    featured: false,
  },
];

app.get('/api/packages/spotlight', (req, res) => {
  // Reuses the same fixture objects as /featured (so both endpoints still
  // exercise all three image-resolution cases the e2e spec at
  // e2e/homepage-carousel-image-resolution.spec.js checks for), but in a
  // different order. In production these two endpoints already draw from
  // different queries (featured=true vs an hour-seeded rotation over the
  // approved pool — see routes/suppliers.js) and rarely match; returning
  // the identical order here made the homepage's Featured and Spotlight
  // carousels look like duplicated content in this static/dev fixture.
  res.json({ items: [...mockCarouselPackages].reverse() });
});

app.get('/api/packages/featured', (req, res) => {
  res.json({ items: mockCarouselPackages });
});

// Stub package detail API — returns a mock package so E2E tests can render the detail page.
// Must be registered AFTER the specific /spotlight and /featured routes above.
app.get('/api/packages/:slug', (req, res) => {
  const { slug } = req.params;
  // Use real Pexels photos (images.pexels.com is explicitly allowed by the image sanitizer)
  const mockPackage = {
    package: {
      id: 'mock-pkg-detail-1',
      slug,
      title: 'Barn Exclusive Hire',
      description:
        'Transform our stunning rustic barn into your dream event space. ' +
        'The exclusive hire package includes full access to the venue, on-site coordinator, ' +
        'decorative lighting, and a dedicated events team to ensure your special day runs perfectly. ' +
        'Perfect for weddings, milestone birthdays, and corporate celebrations.',
      price: 1200,
      price_display: '£1,200',
      location: 'Herefordshire, UK',
      featured: true,
      tags: ['rustic', 'barn', 'exclusive', 'wedding', 'celebration'],
      eventTypes: ['Weddings', 'Birthdays', 'Corporate Events', 'Anniversaries'],
      gallery: [
        {
          url: '/assets/images/collage-venue.jpg',
          alt: 'Rustic barn exterior with fairy lights',
        },
        {
          url: '/assets/images/collage-catering.jpg',
          alt: 'Elegant event catering and table settings',
        },
        {
          url: '/assets/images/collage-entertainment.jpg',
          alt: 'Live entertainment at the venue',
        },
      ],
    },
    supplier: {
      id: 'mock-sup-1',
      name: 'The Rustic Barn Venue',
      blurb: 'Award-winning rural event venue in the heart of Herefordshire',
      description_long:
        'We have been hosting unforgettable events since 2008. ' +
        'Our barn has been lovingly restored to offer a unique blend of rustic charm and modern amenities.',
      category: 'Venues',
      location: 'Herefordshire, UK',
      logo: '',
      verified: true,
      subscriptionTier: 'pro',
      ownerUserId: 'mock-owner-1',
    },
    categories: [{ slug: 'venues', name: 'Venues', icon: '🏛️' }],
  };
  res.json(mockPackage);
});

// Stub supplier profile API — returns a rich mock supplier for the profile page
// Supports both /api/suppliers/:id and /api/v1/suppliers/:id endpoints
const MOCK_SUPPLIER_PROFILE = {
  id: 'sup_demo1',
  name: 'The Grand Rustic Venue',
  tagline: 'A stunning countryside venue for weddings, corporate events and celebrations',
  category: 'Venues',
  location: 'Cotswolds',
  postcode: 'GL54 1AB',
  phone: '',
  website: '',
  rating: 4.8,
  reviewCount: 47,
  priceRange: 'From £2,500',
  price_display: 'From £2,500',
  bannerUrl: null,
  themeColor: '#0b8073',
  description_long:
    'Nestled in the heart of the Cotswolds, The Grand Rustic Venue offers a magical setting for your special occasion. With exposed beams, original stone walls, and sweeping countryside views, we provide an unforgettable backdrop for weddings, corporate retreats, and private celebrations of all sizes.',
  description_short: 'A stunning countryside venue in the Cotswolds.',
  amenities: ['Free Parking', 'Catering Kitchen', 'Bridal Suite', 'AV Equipment', 'Outdoor Space'],
  highlights: [
    'Stunning countryside views',
    'Flexible layouts for up to 300 guests',
    'Award-winning catering team',
    'Dedicated event coordinator',
  ],
  completedEvents: 142,
  avgResponseTime: 4,
  isFoundingSupplier: true,
  verified: true,
  approved: true,
  isPro: true,
  subscription: { tier: 'pro' },
  ownerUserId: 'user_123',
  maxGuests: 300,
  insurance: true,
  createdAt: '2023-06-15T10:00:00Z',
  verifications: { email: true, phone: true, business: true },
  photosGallery: [
    { url: '/assets/images/placeholder-banner.svg', approved: true },
    { url: '/assets/images/placeholder-banner.svg', approved: true },
  ],
  socialLinks: {
    instagram: '',
    facebook: '',
  },
  featuredServices: [
    'Wedding Hire',
    'Corporate Events',
    'Private Parties',
    'Birthday Celebrations',
  ],
  badgeDetails: [
    {
      type: 'fast-responder',
      name: 'Fast Responder',
      icon: '⚡',
      description: 'Typically responds within 4 hours',
    },
    {
      type: 'top-rated',
      name: 'Top Rated',
      icon: '🌟',
      description: 'Consistently rated 4.5+ by clients',
    },
  ],
};

app.get('/api/suppliers/:id', (req, res) => {
  res.json(MOCK_SUPPLIER_PROFILE);
});

app.get('/api/suppliers/:id/packages', (req, res) => {
  res.json({
    items: [
      {
        id: 'pkg-1',
        slug: 'wedding-package',
        title: 'Wedding Package',
        price_display: '£4,500',
        description:
          'Full day wedding hire with catering coordination and dedicated event coordinator.',
        image: '/assets/images/placeholder-banner.svg',
      },
      {
        id: 'pkg-2',
        slug: 'corporate-day',
        title: 'Corporate Day',
        price_display: '£1,800',
        description:
          'Half-day or full-day corporate event hire with AV equipment and on-site support.',
        image: '/assets/images/placeholder-banner.svg',
      },
      {
        id: 'pkg-3',
        slug: 'private-celebration',
        title: 'Private Celebration',
        price_display: '£2,200',
        description:
          'Birthdays, anniversaries and milestone events — fully tailored to your needs.',
        image: '/assets/images/placeholder-banner.svg',
      },
    ],
  });
});

app.get('/api/v1/suppliers/:id/packages', (req, res) => {
  res.json({
    items: [
      {
        id: 'pkg-1',
        slug: 'wedding-package',
        title: 'Wedding Package',
        price_display: '£4,500',
        description: 'Full day wedding hire with catering coordination and dedicated coordinator.',
        image: '/assets/images/placeholder-banner.svg',
      },
      {
        id: 'pkg-2',
        slug: 'corporate-day',
        title: 'Corporate Day',
        price_display: '£1,800',
        description: 'Half-day or full-day corporate event hire with AV equipment.',
        image: '/assets/images/placeholder-banner.svg',
      },
    ],
  });
});

app.get('/api/v1/suppliers/:id', (req, res) => {
  res.json(MOCK_SUPPLIER_PROFILE);
});

app.get('/api/suppliers/:id/reviews', (req, res) => {
  res.json({
    reviews: [
      {
        id: 'rev-1',
        customerName: 'Sarah J.',
        rating: 5,
        comment:
          'Absolutely stunning venue. The staff were incredible and made our wedding day perfect.',
        createdAt: new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString(),
        verified: true,
      },
      {
        id: 'rev-2',
        customerName: 'Marcus T.',
        rating: 5,
        comment:
          'We held our company away-day here and it exceeded all expectations. Highly recommended!',
        createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(),
        verified: true,
      },
      {
        id: 'rev-3',
        customerName: 'Emma W.',
        rating: 4,
        comment: 'Beautiful venue, very accommodating team. Would definitely book again.',
        createdAt: new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString(),
        verified: false,
      },
    ],
    pagination: { total: 47, page: 1, perPage: 10 },
    averageRating: 4.8,
    distribution: { 5: 38, 4: 6, 3: 2, 2: 1, 1: 0 },
  });
});

app.get('/api/reviews/supplier/:id/distribution', (req, res) => {
  res.json({
    distribution: { 5: 38, 4: 6, 3: 2, 2: 1, 1: 0 },
    averageRating: 4.8,
    totalReviews: 47,
  });
});

// Stub shortlist API endpoints (auth-gated in real server; return 401 here)
app.get('/api/shortlist', (req, res) => {
  res.status(401).json({ error: 'Unauthorized' });
});

// Stub auth check.
// Default: returns 401 (logged-out) for normal E2E tests.
// Test override: if the request carries the cookie `test_auth=owner`, return the mock
// supplier owner so the "Your listing" disabled-button state can be exercised in E2E tests.
app.get('/api/v1/auth/me', (req,res)=>{
 const role=demoRole(req);
 return role?res.json({user:{id:'demo-'+role,name:'Demo '+role,email:role+'@example.invalid',role,verified:true}}):res.status(401).json({error:'Not authenticated'});
});
// Stub public stats
app.get('/api/stats/public', (req, res) => {
  res.json({ suppliers: 500, packages: 1200, events: 3400 });
});

// Stub for homepage stats section (used by home-init.js fetchPublicStats)
app.get('/api/v1/public/stats', (req, res) => {
  res.json({
    suppliersVerified: 500,
    packagesApproved: 1200,
    marketplaceListingsActive: 150,
    reviewsApproved: 500,
  });
});


app.get(['/api/v1/csrf-token','/api/csrf-token'],(req,res)=>res.json({csrfToken:'demo-only'}));
app.get(['/api/v1/notifications','/api/notifications'],(req,res)=>res.json({notifications:[],unreadCount:0}));
app.get(['/api/v1/public-calendar/events','/api/public-calendar/events'],(req,res)=>res.json({events:[],items:[]}));
app.post(['/api/v1/auth/logout','/api/auth/logout'],(req,res)=>{res.clearCookie('nt_demo_role',{path:'/'});res.json({success:true});});
app.all('/api/*',(req,res)=>res.status(403).json({success:false,error:'Not available in the database-free preview.'}));
const notice='<aside role="note" style="position:fixed;right:12px;bottom:12px;z-index:2147483647;background:#fff4d7;border:1px solid #dab76c;color:#60420b;font:12px/1.4 Arial,sans-serif;padding:7px 10px;border-radius:6px;pointer-events:none;max-width:75vw">Original-copy demo · fictional data · no live bookings</aside>';
function sendPage(res,file){
 const full=path.join(root,file);
 if(!fs.existsSync(full))return res.status(404).type('text').send('Not available in preview.');
 let html=fs.readFileSync(full,'utf8');
 html=html.replace(/<script[^>]*src="[^"]*(?:sentry-browser-init|websocket-client|notification-dispatcher|notification-system|jadeassist-init|jade-widget|pwa-install|signup-popup)[^"]*"[^>]*><\/script>/gi,'');
 res.type('html').send(html.replace('</body>',notice+'</body>'));
}
app.get(['/','/index.html'],(req,res)=>sendPage(res,'index.html'));
const publicPages=['home-v2','home-v3','start','suppliers','supplier','package','public-calendar','marketplace','community','guides','pricing','for-suppliers','faq','legal','privacy','terms','contact','category-directory','locations'];
for(const page of publicPages)app.get(['/'+page,'/'+page+'.html'],(req,res)=>sendPage(res,page+'.html'));
app.get('/categories',(req,res)=>sendPage(res,'category-directory.html'));
app.get('/supplier/:slug',(req,res)=>sendPage(res,'supplier.html'));
app.get('/package/:slug',(req,res)=>sendPage(res,'package.html'));
app.get('/articles/:slug',(req,res)=>{const slug=req.params.slug.replace(/\.html$/,'');if(!/^[a-z0-9-]+$/.test(slug))return res.sendStatus(404);sendPage(res,'articles/'+slug+'.html');});
for(const file of ['favicon.ico','favicon.svg','favicon-144x144.png','favicon-96x96.png','favicon-48x48.png','apple-touch-icon.png','safari-pinned-tab.svg'])app.get('/'+file,(req,res)=>res.sendFile(path.join(root,file)));
app.get(['/auth','/auth.html'],(req,res)=>res.type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Demo account</title><body style="font:18px system-ui;max-width:640px;margin:60px auto;padding:20px"><h1>Choose a demo account</h1><p>No password or personal information required.</p><form method="post" action="/demo/login/customer"><button>Demo customer</button></form><form method="post" action="/demo/login/supplier"><button>Demo supplier</button></form><p><a href="/">Back to original homepage</a></p></body></html>'));
app.post('/demo/login/:role',(req,res)=>{if(!['customer','supplier'].includes(req.params.role))return res.sendStatus(400);res.cookie('nt_demo_role',req.params.role,{httpOnly:true,secure:true,sameSite:'lax',path:'/'});res.redirect(303,'/dashboard');});
app.get(['/dashboard','/dashboard/customer','/dashboard/supplier','/settings'],(req,res)=>{const role=demoRole(req);if(!role)return res.redirect('/auth');res.type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Demo dashboard</title><body style="font:18px system-ui;max-width:640px;margin:60px auto;padding:20px"><h1>Demo '+role+' account</h1><p>This original-copy preview has no database, saved projects, emails or payments.</p><a href="/">Back to original homepage</a><form method="post" action="/demo/logout"><button>Sign out</button></form></body></html>');});
app.post('/demo/logout',(req,res)=>{res.clearCookie('nt_demo_role',{path:'/'});res.redirect(303,'/');});
app.get('*',(req,res)=>res.status(404).type('html').send('<h1>Not available in this preview</h1><a href="/">Return to original homepage</a>'));
app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Original EventFlow copy demo ready'));
