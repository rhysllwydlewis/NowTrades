'use strict';
// Standalone regression check: node scripts/check-nowtrades-artwork.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'public');
const read = p => fs.readFileSync(path.join(root, p.replace(/^\//, '')));
const text = p => read(p).toString('utf8');
const manifest = JSON.parse(text('site.webmanifest'));
assert.equal(manifest.name, 'NowTrades');
assert.equal(manifest.short_name, 'NowTrades');
const sizes = {'favicon-16x16.png':16,'favicon-32x32.png':32,'favicon-48x48.png':48,'favicon-96x96.png':96,'favicon-144x144.png':144,'apple-touch-icon.png':180,'icon-192.png':192,'icon-512.png':512,'icon-maskable-512.png':512};
for (const [name,n] of Object.entries(sizes)) {
  const buf=read(name);
  assert.equal(buf.subarray(0,8).toString('hex'),'89504e470d0a1a0a',name);
  assert.equal(buf.readUInt32BE(16),n,name);
  assert.equal(buf.readUInt32BE(20),n,name);
  let pos=8, palette,alpha, idat=[];
  while(pos+12<=buf.length){const len=buf.readUInt32BE(pos);const type=buf.toString('ascii',pos+4,pos+8);const payload=buf.subarray(pos+8,pos+8+len);assert.ok(pos+len+12<=buf.length,name);if(type==='PLTE')palette=payload;if(type==='tRNS')alpha=payload;if(type==='IDAT')idat.push(payload);pos+=len+12;if(type==='IEND')break}
  assert.ok(palette&&palette.includes(176)&&palette.includes(40),name+' brand palette');
  const raw=require('node:zlib').inflateSync(Buffer.concat(idat));assert.equal(raw.length,n*(1+Math.ceil(n/2)),name+' pixel data');
  if(name.includes('maskable'))assert.ok(alpha.every(v=>v===255),name+' opaque safe-zone background');
}
for(const icon of manifest.icons){assert.equal(icon.sizes,`${sizes[icon.src.slice(1)]}x${sizes[icon.src.slice(1)]}`);}
const ico=read('favicon.ico');assert.equal(ico.readUInt16LE(2),1);assert.equal(ico.readUInt16LE(4),3);
for(let i=0;i<3;i++){const p=6+i*16;const offset=ico.readUInt32LE(p+12);assert.equal(ico.subarray(offset,offset+8).toString('hex'),'89504e470d0a1a0a');}
assert.match(text('favicon.svg'),/NowTrades brand mark/);
for(const name of ['index.html','home-v2.html','home-v3.html']) {
 const html=text(name);
 assert.match(html,/rel="manifest" href="\/site\.webmanifest"/,name);
 assert.match(html,/rel="apple-touch-icon"/,name);
 assert.match(html,/property="og:image" content="https:\/\/nowtrades\.com\/assets\/images\/eventflow-og-image\.png\?v=6"/,name);
 assert.doesNotMatch(html,/https:\/\/event-flow\.co\.uk/,name);
}
const hero=read('assets/nowtrades/hero-primary.webp');assert.equal(hero.toString('ascii',0,4),'RIFF');assert.equal(hero.toString('ascii',8,12),'WEBP');
assert.match(text('assets/js/config/canonical-base.js'),/https:\/\/nowtrades\.com/);
console.log('NowTrades artwork regression checks passed.');
