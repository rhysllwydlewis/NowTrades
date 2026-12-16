'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {VALID_CATEGORIES}=require('../models/Supplier');
const category=require('../public/assets/js/utils/category-link.js');
const read=p=>fs.readFileSync(p,'utf8');
const html=read('public/index.html');
assert.equal(html,read('public/home-v2.html'));
assert.equal(html,read('public/home-v3.html'));
assert.deepEqual(category.CATEGORY_DEFINITIONS.map(c=>c.name),VALID_CATEGORIES);
const decode=s=>s.replaceAll('&amp;','&');
const ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));
const categories=[...html.matchAll(/data-trade-category="([^"]+)"/g)].map(m=>decode(m[1]));
assert.equal(categories.length,12);
assert.equal(new Set(categories).size,categories.length);
for(const name of categories){assert(VALID_CATEGORIES.includes(name));assert(html.includes(category.categoryHref(name)));}
for(const m of html.matchAll(/\bhref="([^"]+)"/g)){
 const h=decode(m[1]);
 if(h.startsWith('#')&&h.length>1)assert(ids.has(h.slice(1)),h);
 if(h.startsWith('/#'))assert(ids.has(h.slice(2)),h);
 if(h.startsWith('/assets/'))assert(fs.existsSync('public'+h.split('?')[0]),h);
 assert(!h.includes('event-flow.co.uk'),h);
}
for(const m of html.matchAll(/\bsrc="(\/assets\/[^"]+)"/g))assert(fs.existsSync('public'+m[1].split('?')[0]),m[1]);
const script=read('public/assets/js/pages/nowtrades-home.js');
function createNode(){return {children:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n},setAttribute(){},addEventListener(){},querySelector(){return null}}}
async function check(input,categoryValue,expected){
 let submit,assigned;
 const form={elements:{location:{value:input},category:{value:categoryValue}},addEventListener(n,cb){if(n==='submit')submit=cb}};
 const featured=createNode();
 const document={getElementById(id){return id==='nt-search'?form:id==='nt-featured'?featured:null},createElement:createNode,createTextNode:s=>s,querySelectorAll:()=>[]};
 const window={EventFlowCategoryLink:category,location:{assign:s=>{assigned=s}},addEventListener(){}};
 vm.runInNewContext(script,{document,window,URLSearchParams,AbortSignal,fetch:async()=>({ok:true,json:async()=>({data:{results:[]}})})});
 submit({preventDefault(){}});assert.equal(assigned,expected);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(featured.children[0].children[0].children[1].textContent,'No trade profiles are available yet. Be one of the first businesses to join.');
}
(async()=>{
 await check(' Cardiff ','Heating & Gas','/suppliers?category=Heating+%26+Gas&location=Cardiff');
 await check('cf10 1aa','Plumbing','/suppliers?category=Plumbing&postcode=CF10+1AA&maxDistance=25&sort=distance');
 await check('','','/suppliers');
 console.log('PASS: variants, categories, internal anchors, local assets, town search, postcode search, empty search and empty state');
})().catch(err=>{console.error(err);process.exitCode=1});