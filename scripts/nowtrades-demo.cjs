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
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.OWNER_EMAIL = 'private-owner@example.invalid';
process.env.OWNER_PASSWORD = process.env.DEMO_OWNER_PASSWORD || crypto.randomBytes(32).toString('hex');
process.env.ADMIN_DOMAINS = '';
process.env.BASE_URL = 'https://nowtrades-demo.onrender.com';
process.env.CANONICAL_BASE_URL = process.env.BASE_URL;
process.env.EMAIL_ENABLED = 'false';
process.env.WEBSOCKET_MODE = 'off';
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
  if (!authorized(req)) {
    res.writeHead(401, {'WWW-Authenticate':'Basic realm="Private NowTrades demo", charset="UTF-8"','Content-Type':'text/plain'});
    return res.end('Private demo. Use the supplied preview access credentials.');
  }
  if (!app) {
    res.writeHead(503, {'Content-Type':'text/plain'});
    return res.end('Original application initializing.');
  }
  // Do not pass gateway credentials to application authentication handlers.
  delete req.headers.authorization;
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
async function selfCheck() {
  const base = 'http://127.0.0.1:' + port;
  const authorization = 'Basic ' + Buffer.from('demo:' + password).toString('base64');
  const headers = {authorization,origin:process.env.BASE_URL};
  const unauthed=await fetch(base+'/');if(unauthed.status!==401)throw Error('Private gate check failed');
  const home = await fetch(base+'/',{headers});
  if (!home.ok || !(await home.text()).includes('Everything you need')) throw new Error('Original homepage check failed');
  const auth = await fetch(base+'/auth',{headers});
  if (!auth.ok || !(await auth.text()).includes('password')) throw new Error('Original auth page check failed');
  for (const [role,loginPassword] of [['customer','Customer123!'],['supplier','Supplier123!']]) {
    const login = await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({email:role+'@eventflow.local',password:loginPassword})});
    const data = await login.json();
    if (!login.ok || data.user?.role !== role) throw new Error('Original '+role+' login failed: HTTP '+login.status);
    const cookie = login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
    if (!cookie.includes('token=')) throw new Error('Original login cookie missing');
    const me = await fetch(base+'/api/v1/auth/me',{headers:{...headers,cookie}});
    const current = await me.json();
    if (!me.ok || current.user?.role !== role) throw new Error('Original '+role+' session check failed');
    const dashboard = await fetch(base+'/dashboard/'+role,{headers:{...headers,cookie},redirect:'manual'});
    if (!dashboard.ok) throw new Error('Original '+role+' dashboard check failed: HTTP '+dashboard.status);
    console.log('Verified original '+role+' login, session and dashboard route');
  }
}
(async()=>{
  // The original server exports the real Express app; its production launcher
  // remains untouched and is never started in this isolated preview.
  const db = require('../db-unified');
  const backend = await db.initializeDatabase();
  if (backend !== 'mongodb') throw new Error('Expected PostgreSQL document compatibility backend');
  console.log('PostgreSQL database connected');
  await require('../seed').seed({skipIfExists:false,seedUsers:true,seedSuppliers:true,seedPackages:true,autoMigrateFromLocal:false});
  app = require('../server');
  await selfCheck();
  ready = true;
  console.log('Original application routes and test login verified; private demo ready');
})().catch(error=>{
  console.error('Private demo startup check failed:',error.message);
  gateway.close(()=>process.exit(1));
});
