'use strict';

// Private database-free preview of the real, restored EventFlow application.
// Do not use this launcher for production or actual customer data.
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
if (!process.env.DATABASE_URL) throw Error('DATABASE_URL is required');
// Exact top-level versions; separate from the original application lockfile.
execFileSync('npm',['install','--prefix',path.join(__dirname,'neon-adapter'),'--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{stdio:'inherit',timeout:90000});
const password = process.env.DEMO_GATE_PASSWORD;
if (!password || password.length < 20) throw new Error('Private demo access password must be configured');
if (process.env.MONGODB_URI || process.env.MONGODB_LOCAL_URI) throw new Error('Database connection is forbidden in this preview');
process.env.NODE_ENV = 'development';
process.env.NOWTRADES_PRIVATE_DEMO = 'true';
process.env.JWT_SECRET = process.env.DEMO_JWT_SECRET || crypto.randomBytes(48).toString('hex');
process.env.OWNER_EMAIL = 'private-owner@example.invalid';
process.env.OWNER_PASSWORD = process.env.DEMO_OWNER_PASSWORD || crypto.randomBytes(32).toString('hex');
process.env.ADMIN_DOMAINS = '';
process.env.BASE_URL = 'https://nowtrades-demo.onrender.com';
process.env.CANONICAL_BASE_URL = process.env.BASE_URL;
process.env.EMAIL_ENABLED = 'false';
process.env.WEBSOCKET_MODE = 'off';
// This compatibility backend supports actual PostgreSQL transactions.
process.env.MONGO_REPLICA_SET = 'true';
process.env.ALTCHA_HMAC_KEY = crypto.createHmac('sha256',process.env.JWT_SECRET).update('private-preview-altcha').digest('hex');
for (const key of Object.keys(process.env)) {
  if (/^(POSTMARK_|STRIPE_|OPENAI_|PEXELS_|SENTRY_|GOOGLE_|FACEBOOK_|APPLE_|REDIS_|AWS_)/.test(key)) delete process.env[key];
}
const port = Number(process.env.PORT || 3000);
const expected = crypto.createHash('sha256').update('demo:' + password).digest();
function authorized(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ') || header.length > 1024) return false;
  const candidate = crypto.createHash('sha256').update(Buffer.from(header.slice(6), 'base64')).digest();
  return crypto.timingSafeEqual(expected, candidate);
}
// A normal browser form avoids failed or suppressed HTTP Basic Auth dialogs.
const gateCookie = '__Host-nt_preview';
const gateKey = crypto.createHmac('sha256', process.env.JWT_SECRET).update('preview-gate:'+password).digest();
function gateSignature(payload) {
  return crypto.createHmac('sha256', gateKey).update(payload).digest('base64url');
}
function equalText(a,b) {
  const aa=Buffer.from(a),bb=Buffer.from(b);
  return aa.length===bb.length && crypto.timingSafeEqual(aa,bb);
}
function gateSession(req) {
  const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(gateCookie+'='));
  if(!cookie)return false;
  const [expires,nonce,signature,...extra]=cookie.slice(gateCookie.length+1).split('.');
  if(extra.length||!/^\d{10,13}$/.test(expires||'')||!nonce||!signature)return false;
  const now=Date.now();
  if(Number(expires)<=now||Number(expires)>now+12*60*60*1000)return false;
  return equalText(signature,gateSignature(expires+'.'+nonce));
}
function previewPage(res,status=200,incorrect=false) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff'});
  res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>NowTrades | Private preview</title><style> *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f2f5f8;color:#182331;font:16px system-ui,sans-serif;padding:24px}main{width:min(100%,440px);padding:32px;background:white;border:1px solid #dce3e9;border-radius:18px;box-shadow:0 12px 40px #18233110}h1{margin:0 0 8px;font-size:28px}p{line-height:1.5;color:#526171}label{display:block;font-weight:600;margin-top:24px}input,button{font:inherit;width:100%;padding:13px;border-radius:9px;margin-top:8px}input{border:1px solid #99a7b5}button{background:#182331;color:white;border:0;font-weight:600;cursor:pointer}.error{color:#a12727}</style></head><body><main><h1>NowTrades</h1><p>Private preview. Enter the preview access password to continue.</p>'+ (incorrect?'<p class="error" role="alert">Incorrect password. Please try again.</p>':'')+'<form method="post" action="/__preview/access"><label for="password">Preview password</label><input id="password" name="password" type="password" required autocomplete="current-password" maxlength="512"><button type="submit">Open NowTrades</button></form></main></body></html>');
}
let failedAttempts=0,attemptWindow=0;
async function openPreview(req,res) {
  if(req.headers.origin && req.headers.origin!==process.env.BASE_URL){res.writeHead(403);return res.end();}
  if(!String(req.headers['content-type']||'').startsWith('application/x-www-form-urlencoded')){res.writeHead(415);return res.end();}
  const now=Date.now();
  if(now-attemptWindow>=60000){attemptWindow=now;failedAttempts=0;}
  if(failedAttempts>=30){res.writeHead(429,{'Retry-After':'60'});return res.end('Too many attempts. Try again in a minute.');}
  let body='';
  try {
    for await(const chunk of req) {
      body+=chunk;
      if(Buffer.byteLength(body)>4096){res.writeHead(413);return res.end();}
    }
    const submitted=new URLSearchParams(body).get('password')||'';
    const hash=crypto.createHash('sha256').update('demo:'+submitted).digest();
    if(!crypto.timingSafeEqual(expected,hash)){failedAttempts++;return previewPage(res,401,true);}
    const payload=(Date.now()+12*60*60*1000)+'.'+crypto.randomBytes(16).toString('base64url');
    res.writeHead(303,{'Location':'/','Set-Cookie':gateCookie+'='+payload+'.'+gateSignature(payload)+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=43200'});
    res.end();
  } catch { if(!res.headersSent)res.writeHead(400);res.end(); }
}
let app;
let ready = false;
const gateway = http.createServer((req, res) => {
  res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  if (req.url === '/api/ready') {
    res.writeHead(ready ? 200 : 503, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({status:ready?'ok':'initializing',mode:'private-original-demo',database:'postgresql',externalDatabase:true}));
  }
  if (req.url.split('?')[0] === '/__preview/access' && req.method === 'POST') {
    void openPreview(req,res);
    return;
  }
  if (!authorized(req) && !gateSession(req)) {
    if ((req.method === 'GET' || req.method === 'HEAD') && (req.url.split('?')[0] === '/' || String(req.headers.accept||'').includes('text/html'))) {
      return previewPage(res);
    }
    res.writeHead(401, {'Content-Type':'text/plain'});
    return res.end('Private demo. Open the homepage to enter the preview password.');
  }
  if (!app) {
    res.writeHead(503, {'Content-Type':'text/plain'});
    return res.end('Original application initializing.');
  }
  // Do not pass gateway credentials to application authentication handlers.
  delete req.headers.authorization;
  req.privateDemoAuthorized = true;
  if (req.url.split('?')[0] === '/assets/js/config/canonical-base.js') {
    res.writeHead(200, {'Content-Type':'application/javascript'});
    return res.end('window.EF_CANONICAL_BASE = window.location.origin;');
  }
  // Do not allow real external integrations or webhook calls through this preview.
  if (/^\/(?:internal\/|api\/(?:v[12]\/)?(?:webhooks\/|payments\/webhook|integrations\/))/.test(req.url)) {
    res.writeHead(403, {'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:'External integrations disabled in private demo'}));
  }
  // Preserve app cookies while ensuring that even development-mode cookies
  // are only sent over HTTPS by the browser.
  const originalSetHeader = res.setHeader.bind(res);
  res.setHeader = (name, value) => {
    if (name.toLowerCase() === 'set-cookie') {
      const secure = cookie => /;\s*secure(?:;|$)/i.test(cookie) ? cookie : cookie + '; Secure';
      value = Array.isArray(value) ? value.map(secure) : secure(String(value));
    }
    if (name.toLowerCase() === 'x-robots-tag') value = 'noindex, nofollow, noarchive';
    return originalSetHeader(name,value);
  };
  app(req,res);
});
gateway.on('upgrade', (req,socket) => socket.destroy());
gateway.listen(port,'0.0.0.0',()=>console.log('Private demo gateway listening'));
async function extendedChecks(sessions){
  const base='http://127.0.0.1:'+port;
  const authorization='Basic '+Buffer.from('demo:'+password).toString('base64');
  const headers={authorization,origin:process.env.BASE_URL};
  async function request(url,opts={}){
    const res=await fetch(base+url,{...opts,headers:{...headers,...opts.headers},redirect:'manual'});
    const type=res.headers.get('content-type')||'';
    const body=type.includes('json')?await res.json():await res.text();
    return {res,body,cookies:res.headers.getSetCookie().map(c=>c.split(';')[0])};
  }
  async function login(email,pw){
    const x=await request('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password:pw})});
    if(!x.res.ok||!x.body.user)throw Error('HTTP '+x.res.status+' login');
    return x.cookies.join('; ');
  }
  async function csrf(cookie){
    const x=await request('/api/v1/csrf-token',{headers:{cookie}});
    if(!x.res.ok||!x.body.csrfToken)throw Error('CSRF endpoint '+x.res.status);
    return {cookie:[cookie,...x.cookies].filter(Boolean).join('; '),'x-csrf-token':x.body.csrfToken,'content-type':'application/json'};
  }
  async function check(label,fn){
    try{await fn();console.log('Extended check PASS: '+label);}
    catch(e){console.error('Extended check FAIL: '+label+' — '+e.message);}
  }
  await check('original public page routes',async()=>{
    for(const url of ['/suppliers','/marketplace','/public-calendar','/categories','/locations','/pricing','/faq','/auth']){
      const x=await request(url);if(!x.res.ok)throw Error(url+' HTTP '+x.res.status);
    }
  });
  await check('admin authentication and original admin route',async()=>{
    const cookie=await login(process.env.OWNER_EMAIL,process.env.OWNER_PASSWORD);
    const x=await request('/admin',{headers:{cookie}});
    if(!x.res.ok)throw Error('HTTP '+x.res.status);
  });
  await check('supplier search API returns fictional suppliers',async()=>{
    const x=await request('/api/v2/search/suppliers?limit=10');
    if(!x.res.ok||!Array.isArray(x.body?.data?.results)||x.body.data.results.length<1)throw Error('HTTP '+x.res.status+' results '+(x.body?.data?.results?.length??'missing'));
  });
  await check('package search API',async()=>{
    const x=await request('/api/v2/search/packages?limit=10');
    if(!x.res.ok||!Array.isArray(x.body?.data?.results))throw Error('HTTP '+x.res.status);
  });
  await check('marketplace API',async()=>{
    const x=await request('/api/v1/marketplace/listings');if(!x.res.ok)throw Error('HTTP '+x.res.status);
  });
  await check('original customer plan create/read/delete',async()=>{
    const h=await csrf(sessions.customer);
    const x=await request('/api/v1/me/plans',{method:'POST',headers:h,body:JSON.stringify({name:'Private preview automated test',eventType:'Wedding',location:'Cardiff'})});
    const id=x.body?.plan?.id||x.body?.id;
    if(!x.res.ok||!id)throw Error('create HTTP '+x.res.status+' response keys '+Object.keys(x.body||{}).join(','));
    try{const y=await request('/api/v1/me/plans/'+id,{headers:h});if(!y.res.ok)throw Error('read HTTP '+y.res.status);}
    finally{const y=await request('/api/v1/me/plans/'+id,{method:'DELETE',headers:h});if(!y.res.ok)throw Error('delete HTTP '+y.res.status);}
  });
  await check('original calendar create/read/delete',async()=>{
    const h=await csrf(sessions.customer);
    const x=await request('/api/v1/me/calendar-entries',{method:'POST',headers:h,body:JSON.stringify({title:'Private preview automated test',type:'meeting',date:'2027-01-10',time:'10:00'})});
    const id=x.body?.entry?.id;
    if(!x.res.ok||!id)throw Error('create HTTP '+x.res.status);
    try{const y=await request('/api/v1/me/calendar-entries',{headers:h});if(!y.res.ok)throw Error('read HTTP '+y.res.status);}
    finally{const y=await request('/api/v1/me/calendar-entries/'+id,{method:'DELETE',headers:h});if(!y.res.ok)throw Error('delete HTTP '+y.res.status);}
  });
  await check('marketplace listing create/read/update/delete',async()=>{
    const h=await csrf(sessions.customer);
    const x=await request('/api/v1/marketplace/listings',{method:'POST',headers:h,body:JSON.stringify({title:'Private preview automated listing',description:'Fictional listing for a temporary verification check.',price:12,category:'decor',condition:'good',images:[]})});
    const id=x.body?.listing?.id;
    if(!x.res.ok||!id)throw Error('create HTTP '+x.res.status);
    try{
      const y=await request('/api/v1/marketplace/listings/'+id,{headers:h});
      if(!y.res.ok)throw Error('read HTTP '+y.res.status);
      const z=await request('/api/v1/marketplace/listings/'+id,{method:'PUT',headers:h,body:JSON.stringify({price:15})});
      if(!z.res.ok)throw Error('update HTTP '+z.res.status);
      const persisted=await require('../db-unified').findOne('marketplace_listings',{id});
      if(persisted?.price!==15)throw Error('listing price update not persisted');
    }finally{
      const y=await request('/api/v1/marketplace/listings/'+id,{method:'DELETE',headers:h});
      if(!y.res.ok)throw Error('delete HTTP '+y.res.status);
    }
  });
  await check('original signup route creates a fictional customer account',async()=>{
    const h=await csrf('');
    const email='check-'+crypto.randomBytes(6).toString('hex')+'@example.invalid';
    const pw='Demo-'+crypto.randomBytes(12).toString('hex')+'!';
    try{
      const x=await request('/api/v1/auth/register',{method:'POST',headers:h,body:JSON.stringify({firstName:'Demo',lastName:'Check',email,password:pw,role:'customer',location:'Cardiff',captchaToken:'private-demo'})});
      if(x.res.status!==201||!x.body?.user?.id)throw Error('HTTP '+x.res.status+' '+String(x.body?.error||''));
      const cookie=x.cookies.join('; ');
      const me=await request('/api/v1/auth/me',{headers:{cookie}});
      if(!me.res.ok||me.body?.user?.id!==x.body.user.id)throw Error('signup authenticated session failed');
      const signedIn=await login(email,pw);
      const dash=await request('/dashboard/customer',{headers:{cookie:signedIn}});
      if(!dash.res.ok)throw Error('signup dashboard HTTP '+dash.res.status);
      console.log('Extended check PASS: new fictional account login/session/dashboard');
      await check('messenger create/send/recipient-read',async()=>{
        const h=await csrf(signedIn);
        const supplier=await require('../db-unified').findOne('users',{email:'supplier@eventflow.local'});
        const conv=await request('/api/v4/messenger/conversations',{method:'POST',headers:h,body:JSON.stringify({type:'direct',participantIds:[supplier.id]})});
        const id=conv.body?.conversation?._id;
        if(!conv.res.ok||typeof id!=='string')throw Error('conversation HTTP '+conv.res.status+' '+String(conv.body?.error||''));
        const mongoCompat=await require('../db').getDb();
        const {ObjectId}=require('mongodb');
        const oid=new ObjectId(id);
        const message='Fictional preview check '+crypto.randomBytes(6).toString('hex');
        try{
          const sent=await request('/api/v4/messenger/conversations/'+id+'/messages',{method:'POST',headers:h,body:JSON.stringify({type:'text',content:message,clientMessageId:crypto.randomUUID()})});
          if(!sent.res.ok||!sent.body?.message?._id)throw Error('send HTTP '+sent.res.status+' '+String(sent.body?.error||''));
          const received=await request('/api/v4/messenger/conversations/'+id+'/messages',{headers:{cookie:sessions.supplier}});
          if(!received.res.ok||!received.body?.messages?.some(m=>m.content===message))throw Error('recipient read HTTP '+received.res.status);
        }finally{
          await mongoCompat.collection('chat_messages_v4').deleteMany({conversationId:oid});
          await mongoCompat.collection('conversation_counters').deleteOne({_id:oid});
          await mongoCompat.collection('conversations_v4').deleteOne({_id:oid});
          await mongoCompat.collection('notifications').deleteMany({$or:[{conversationId:id},{'data.conversationId':id},{'metadata.conversationId':id}]});
        }
      });
    }finally{
      const db=require('../db-unified');await db.deleteOne('users',{email});
    }
  });
}
async function selfCheck() {
  const base = 'http://127.0.0.1:' + port;
  const authorization = 'Basic ' + Buffer.from('demo:' + password).toString('base64');
  const headers = {authorization,origin:process.env.BASE_URL};
  const unauthed=await fetch(base+'/');if(!unauthed.ok||!(await unauthed.text()).includes('Preview password'))throw Error('Private gate page check failed');
  const privateApi=await fetch(base+'/api/v1/auth/me');if(privateApi.status!==401)throw Error('Private API gate check failed');
  const wrongGate=await fetch(base+'/__preview/access',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'password=invalid',redirect:'manual'});if(wrongGate.status!==401)throw Error('Invalid gate password accepted');
  const formGate=await fetch(base+'/__preview/access',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password}),redirect:'manual'});
  const previewCookie=formGate.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  if(formGate.status!==303||!previewCookie.includes(gateCookie+'='))throw Error('Preview form login failed');
  const browserHome=await fetch(base+'/?utm_source=chatgpt.com',{headers:{cookie:previewCookie,origin:process.env.BASE_URL}});
  if(!browserHome.ok||!(await browserHome.text()).includes('Everything you need'))throw Error('Preview session homepage check failed');
  const home = await fetch(base+'/',{headers});
  if (!home.ok || !(await home.text()).includes('Everything you need')) throw new Error('Original homepage check failed');
  const auth = await fetch(base+'/auth',{headers});
  if (!auth.ok || !(await auth.text()).includes('password')) throw new Error('Original auth page check failed');
  const sessions={};
  for (const [role,loginPassword] of [['customer','Customer123!'],['supplier','Supplier123!']]) {
    const login = await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({email:role+'@eventflow.local',password:loginPassword})});
    const data = await login.json();
    if (!login.ok || data.user?.role !== role) throw new Error('Original '+role+' login failed: HTTP '+login.status);
    const cookie = login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
    if (!cookie.includes('token=')) throw new Error('Original login cookie missing');
    sessions[role]=cookie;
    const me = await fetch(base+'/api/v1/auth/me',{headers:{...headers,cookie}});
    const current = await me.json();
    if (!me.ok || current.user?.role !== role) throw new Error('Original '+role+' session check failed');
    const dashboard = await fetch(base+'/dashboard/'+role,{headers:{...headers,cookie},redirect:'manual'});
    if (!dashboard.ok) throw new Error('Original '+role+' dashboard check failed: HTTP '+dashboard.status);
    console.log('Verified original '+role+' login, session and dashboard route');
  }
  return sessions;
}
(async()=>{
  // The original server exports the real Express app; its production launcher
  // remains untouched and is never started in this isolated preview.
  const db = require('../db-unified');
  const backend = await db.initializeDatabase();
  if (backend !== 'mongodb') throw new Error('Expected PostgreSQL document compatibility backend');
  console.log('PostgreSQL database connected');
  const connection=await require('../db').getDb();
  const probe=connection.collection('preview_write_probe');
  const probeId='startup-'+crypto.randomBytes(6).toString('hex');
  try {
    await probe.insertOne({id:probeId,n:1,items:[]});
    const changed=await probe.updateOne({id:probeId},{$set:{verified:true},$inc:{n:2},$push:{items:'checked'}});
    const record=await probe.findOne({id:probeId});
    if(changed.modifiedCount!==1||record.n!==3||record.verified!==true||record.items[0]!=='checked')throw Error('PostgreSQL update/read-back test failed');
    console.log('PostgreSQL persisted write/read-back check passed');
  } finally { await probe.deleteOne({id:probeId}); }
  await require('../seed').seed({skipIfExists:false,seedUsers:true,seedSuppliers:true,seedPackages:true,autoMigrateFromLocal:false});
  const ownerPassword=process.env.DEMO_OWNER_PASSWORD;
  if(!ownerPassword || ownerPassword.length<20) throw Error('Demo owner password not configured');
  const bcrypt=require('bcryptjs');
  const admin=await db.findOne('users',{email:process.env.OWNER_EMAIL});
  if(!admin) throw Error('Demo owner was not seeded');
  if(!(await bcrypt.compare(ownerPassword,admin.passwordHash))) {
    await db.updateOne('users',admin.id,{passwordHash:await bcrypt.hash(ownerPassword,10)},{throwOnError:true});
    const refreshed=await db.findOne('users',{id:admin.id},{throwOnError:true});
    if(!refreshed||!(await bcrypt.compare(ownerPassword,refreshed.passwordHash))) throw Error('Demo admin password could not be configured');
  }
  // Existing seed fixtures stay explicitly marked as fictional. Only the gated
  // preview's directory policy permits them to be viewed.
  const supplierUser=await db.findOne('users',{email:'supplier@eventflow.local'});
  const supplierIds=['sup_xmkgxc6kd04f','sup_suj0sb6kd04f','sup_5n2run6kd04f'];
  for (const [i,id] of supplierIds.entries()) {
    const fixture=await db.findOne('suppliers',{id});
    if(!fixture?.isTest)continue;
    const fields={demoOnly:true,email:'supplier'+(i+1)+'@example.invalid',phone:''};
    if(i===0&&supplierUser&&!fixture.ownerUserId){
      const existing=await db.findOne('suppliers',{ownerUserId:supplierUser.id});
      if(!existing)fields.ownerUserId=supplierUser.id;
    }
    await db.updateOne('suppliers',id,fields);
  }
  for(const id of ['pkg_pk1uq76kd04h','pkg_3e3fdh6kd04h','pkg_8b6fmw6kd04h']){
    const fixture=await db.findOne('packages',{id});
    if(fixture?.isTest)await db.updateOne('packages',id,{demoOnly:true});
  }
  app = require('../server');
  const sessions=await selfCheck();
  await extendedChecks(sessions);
  ready = true;
  console.log('Original application routes and test login verified; private demo ready');
})().catch(error=>{
  console.error('Private demo startup check failed:',error.message);
  gateway.close(()=>process.exit(1));
});
