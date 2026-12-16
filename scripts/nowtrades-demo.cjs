'use strict';

// Standalone, intentionally non-production showcase. No DB or external integrations.
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const app = express();
const root = path.join(__dirname, '..', 'public');
const home = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const categories = ['Plumbing','Electrical','Building','Carpentry','Decorating','Roofing','Heating & Gas','Landscaping','Tiling','Handyman','Plastering','Windows & Doors','Other'];
const cities = ['Greater Manchester','West Yorkshire','Bristol','London','Manchester','Birmingham','Cardiff','Swansea'];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const trades = categories.map((category, i) => ({
  id: 'demo-trade-' + (i+1),
  name: ['Riverside Plumbing','BrightSpark Electrical','Oakwood Builders'][i] || 'Demo ' + category + ' Services',
  category, location: cities[i%cities.length], approved: true,
  ...(i<3?{logo:'/assets/images/nowtrades-reference/avatar'+(i+1)+'.webp',photo:'/assets/images/nowtrades-reference/avatar'+(i+1)+'.webp',averageRating:[4.9,4.8,4.9][i],reviewCount:[128,97,64][i]}:{}),
  ownerUserId: 'demo-owner-' + (i+1),
  publicProfilePath: '/supplier/demo-' + (i+1) + '--' + (i+1).toString(16).padStart(16,'0'),
  description_short: ['Reliable plumbing services for homes and businesses. Emergency call-outs and repairs.','Qualified electricians for installations, repairs and home improvements.','Experienced builders for renovations, extensions and property improvements.'][i] || 'Fictional example business for testing the ' + category.toLowerCase() + ' customer journey.',
  demoTags: [['Heating & Gas'],['EV Charging'],['Renovations']][i] || [],
  ...(i>=3?{reviewCount:0}:{})
}));
const role = req => {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)nt_demo_role=(customer|supplier)(?:;|$)/);
  return match ? match[1] : null;
};
const user = req => role(req) ? {id:'demo-' + role(req), role:role(req), name:role(req)==='supplier'?'Demo Trade':'Demo Customer', email:role(req)+'@example.invalid', verified:true} : null;
app.disable('x-powered-by');
app.use((req,res,next)=>{
  res.set({'X-Robots-Tag':'noindex, nofollow, noarchive','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'"});
  next();
});
app.get(['/api/ready','/api/health'], (req,res)=>res.json({status:'ok',mode:'demo',database:false,email:false,payments:false}));
app.get('/robots.txt',(req,res)=>res.type('text').send('User-agent: *\nDisallow: /\n'));
app.use('/assets', express.static(path.join(root,'assets'), {dotfiles:'deny',index:false,redirect:false}));
app.get('/api/v1/auth/me',(req,res)=>user(req)?res.json({user:user(req)}):res.status(401).json({user:null}));
app.get(['/api/v1/csrf-token','/api/csrf-token'],(req,res)=>res.json({csrfToken:'demo-only-not-a-production-token'}));
app.get(['/api/v1/categories','/api/categories'],(req,res)=>res.json({categories:categories.map((name,i)=>({id:'demo-cat-'+i,name,slug:name.toLowerCase().replace(/[^a-z0-9]+/g,'-')}))}));
app.get('/api/v1/public/features',(req,res)=>res.json({features:{}}));
app.get(['/api/notifications','/api/v1/notifications'],(req,res)=>res.json({notifications:[],unreadCount:0}));
app.post(['/api/v1/auth/logout','/api/auth/logout'],(req,res)=>{res.clearCookie('nt_demo_role',{path:'/'});res.json({success:true});});
app.post('/api/v1/quote-requests',(req,res)=>{
  // Discard all submitted data. No email, database, payment or other side effect.
  req.resume();
  res.json({success:true,demo:true,data:{quoteRequestId:'demo-quote',suppliersCount:1}});
});
function results(req) {
  const category=String(req.query.category||'');
  const location=String(req.query.location||'').toLowerCase().trim();
  const postcode=String(req.query.postcode||'').toUpperCase().trim();
  const q=String(req.query.q||'').toLowerCase().trim();
  const postcodeCity=postcode.startsWith('CF')?'Cardiff':postcode.startsWith('SA')?'Swansea':postcode.startsWith('BS')?'Bristol':postcode.startsWith('M')?'Manchester':postcode.startsWith('B')?'Birmingham':null;
  return trades.filter(t=>(!category||t.category===category)&&(!location||t.location.toLowerCase().includes(location))&&(!postcode||(postcodeCity&&t.location===postcodeCity))&&(!q||(t.name+' '+t.description_short+' '+t.demoTags.join(' ')).toLowerCase().includes(q)));
}
app.get('/api/v2/search/suppliers',(req,res)=>{
  const list=results(req);
  res.json({success:true,data:{results:list,pagination:{total:list.length,page:1,totalPages:1}}});
});
app.all('/api/*',(req,res)=>res.status(403).json({success:false,error:'This service is disabled in the demo.'}));
app.post('/demo/login/:role',(req,res)=>{
  if(!['customer','supplier'].includes(req.params.role))return res.sendStatus(400);
  res.cookie('nt_demo_role',req.params.role,{httpOnly:true,sameSite:'lax',secure:true,path:'/'});
  res.redirect(303,'/dashboard/'+req.params.role);
});
app.post('/demo/logout',(req,res)=>{res.clearCookie('nt_demo_role',{path:'/'});res.redirect(303,'/');});
function page(res, title, main) {
  let html = home;
  if(main)html=html.replace(/<main id="main-content"[^>]*>[\s\S]*?<\/main>/,'<main id="main-content" tabindex="-1"><section class="nt-shell nt-section nt-info-hero">'+main+'</section></main>');
  html=html.replace(/<title>[\s\S]*?<\/title>/,'<title>'+esc(title)+' | NowTrades demo</title>')
    .replace(/<script[^>]*src="[^"]*(?:sentry-browser-init|websocket-client|notification-dispatcher|notification-system)[^"]*"[^>]*><\/script>/gi,'')
    .replace('</head>','<meta name="robots" content="noindex,nofollow"><style>.nt-demo-banner{background:#fff1d6;color:#553700;padding:10px 20px;text-align:center;font-size:14px;font-weight:700;line-height:1.5}.nt-demo-panel{max-width:820px;margin:24px 0}.nt-demo-panel p{line-height:1.6}.nt-demo-links{display:flex;gap:12px;flex-wrap:wrap;margin:20px 0}.nt-demo-links form{margin:0}.nt-demo-card-grid{margin-top:24px}.nt-demo-card-grid .nt-profile h3 a{text-decoration:none}.nt-demo-card-grid .nt-profile .nt-button{margin-top:12px}</style></head>')
    .replace(/<body[^>]*>/,match=>match+'<div class="nt-demo-banner" role="note">NOWTRADES DEMO · Fictional businesses and test accounts only. No real enquiries, payments or personal information.</div>');
  if (!main) html=html.replace('<div class="nt-demo-banner" role="note">NOWTRADES DEMO · Fictional businesses and test accounts only. No real enquiries, payments or personal information.</div>','');
  res.type('html').send(html);
}
function panel(title,body){return '<article class="nt-panel nt-demo-panel"><h2>'+esc(title)+'</h2>'+body+'</article>';}
function button(label,href){return '<a class="nt-button" href="'+esc(href)+'">'+esc(label)+'</a>';}
function card(t){return '<article class="nt-profile"><p class="nt-eyebrow">Fictional business</p><h3><a href="'+esc(t.publicProfilePath)+'">'+esc(t.name)+'</a></h3><p>'+esc(t.location)+'</p><p>'+esc(t.description_short)+'</p>'+button('View profile',t.publicProfilePath)+'</article>';}
app.get(['/', '/index.html','/home-v2','/home-v3','/home-v2.html','/home-v3.html'],(req,res)=>page(res,'Find local tradespeople'));
app.get('/suppliers',(req,res)=>page(res,'Find trades','<h1>Find local tradespeople</h1><p>Explore fictional test profiles. Search uses sample towns and broad postcode areas, not live distance calculations.</p><form class="nt-search" method="get" action="/suppliers"><label><span>Trade</span><select name="category"><option value="">All trades</option>'+categories.map(c=>'<option'+(req.query.category===c?' selected':'')+'>'+esc(c)+'</option>').join('')+'</select></label><label><span>Town</span><input name="location" placeholder="Cardiff" value="'+esc(typeof req.query.location==='string'?req.query.location:'')+'"></label><button class="nt-button">Search</button></form><div class="nt-featured nt-demo-card-grid">'+(results(req).map(card).join('')||'<p>No matching demo businesses. '+button('Clear filters','/suppliers')+'</p>')+'</div>'));
app.get('/supplier/:slug',(req,res)=>{
  const t=trades.find(t=>t.publicProfilePath===req.path);
  if(!t)return res.status(404).send('Demo business not found');
  page(res,t.name,'<p class="nt-eyebrow">Fictional trade profile</p><h1>'+esc(t.name)+'</h1><p class="nt-lead">'+esc(t.location)+' · '+esc(t.category)+'</p>'+panel('About this business','<p>'+esc(t.description_short)+'</p><button id="demo-request-quote" class="nt-button">Request a test quote</button><script>document.getElementById("demo-request-quote").addEventListener("click",()=>window.dispatchEvent(new CustomEvent("openQuoteRequestModal",{detail:{items:[{id:'+JSON.stringify(t.id)+',name:'+JSON.stringify(t.name)+',category:'+JSON.stringify(t.category)+'}]}})));</script>')+'<section id="sp-section-reviews"><h2>Reviews</h2><p>All ratings and reviews are fictional placeholders. This is a test profile.</p></section>');
});
app.get('/categories',(req,res)=>page(res,'Browse categories','<h1>Browse trades</h1><div class="nt-categories nt-demo-card-grid">'+categories.map(c=>'<a class="nt-category" href="/suppliers?category='+encodeURIComponent(c)+'"><span>'+esc(c)+'</span><span>Explore →</span></a>').join('')+'</div>'));
app.get('/locations',(req,res)=>page(res,'Browse locations','<h1>Browse sample locations</h1><div class="nt-demo-links">'+cities.map(c=>button(c,'/suppliers?location='+encodeURIComponent(c))).join('')+'</div>'));
app.get('/auth',(req,res)=>page(res,'Demo accounts','<h1>Choose a test account</h1><p class="nt-lead">No signup details or password are required. These are fixed demonstration identities.</p><div class="nt-demo-links"><form action="/demo/login/customer" method="post"><button class="nt-button">Enter as demo customer</button></form><form action="/demo/login/supplier" method="post"><button class="nt-button">Enter as demo tradesperson</button></form></div>'));
app.get(['/dashboard','/dashboard/customer','/dashboard/supplier','/settings','/notifications'],(req,res)=>{
  const r=role(req);
  if(!r)return res.redirect('/auth');
  page(res,'Test dashboard','<h1>'+esc(r==='supplier'?'Demo trade dashboard':'Demo customer dashboard')+'</h1><p class="nt-lead">Illustrative account workspace. Changes are not saved and no real messages are sent.</p>'+panel('Sample project','<p>Kitchen tap repair · Sample enquiry · Awaiting quote</p>'+button('Explore trades','/suppliers'))+panel('Account','<p>'+esc(user(req).name)+' · '+esc(user(req).email)+'</p><form method="post" action="/demo/logout"><button class="nt-button nt-outline">Sign out of demo</button></form>'));
});
app.get('/demo/job',(req,res)=>page(res,'Post a test job','<h1>Post a sample job</h1><p class="nt-lead">Try the job-posting journey using a fixed fictional example. No information will be stored or sent.</p>'+panel('Sample job','<p><strong>Trade:</strong> Plumbing</p><p><strong>Location:</strong> Cardiff</p><p><strong>Work:</strong> Repair a sample kitchen tap.</p><form action="/demo/job" method="post"><button class="nt-button">Submit sample job</button></form>')));
app.post('/demo/job',(req,res)=>{req.resume();res.redirect(303,'/demo/job/success');});
app.get('/demo/job/success',(req,res)=>page(res,'Sample job submitted','<h1>Demo job submitted</h1><p>No real job was created and no business was contacted.</p>'+button('Explore sample trades','/suppliers')));
const content={
  '/for-suppliers':['Join as a trade','Explore the fixed sample trade account and review the marketplace journey.'],
  '/pricing':['Membership preview','Subscriptions and checkout are disabled in this demo.'],
  '/faq':['Help and FAQs','Search the fictional trade directory, view sample profiles or choose a demonstration account. All example ratings are fictional. Listings are not independently verified and no real jobs are posted.'],
  '/contact':['Contact preview','No contact form or email is enabled. Do not submit real personal details.'],
  '/terms':['Demo terms','This is an illustrative test environment, not a live marketplace or a contract for services.'],
  '/privacy':['Demo privacy','No database is connected. Demo identity is kept in a temporary role cookie. Do not submit personal information.'],
  '/legal':['Legal preview','Business details and production legal documents are not configured.']
};
for(const [url,[title,body]] of Object.entries(content))app.get(url,(req,res)=>page(res,title,'<h1>'+esc(title)+'</h1>'+panel('Demo information','<p id="listing-standards">'+esc(body)+'</p><p id="reviews-info">Sample profiles and reviews are illustrative only.</p><div class="nt-demo-links">'+button('Choose test account','/auth')+button('Back to homepage','/')+'</div>')));
app.get('*',(req,res)=>{res.status(404);page(res,'Not available in demo','<h1>Not available in demo</h1><p>This production feature is intentionally unavailable in the database-free preview.</p>'+button('Back to homepage','/'));});
const port = Number(process.env.PORT || 3000);
app.listen(port,'0.0.0.0',()=>console.log('NowTrades isolated demo ready on port '+port));
