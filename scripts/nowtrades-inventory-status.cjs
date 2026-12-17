'use strict';
// Record every original audit asset against the current Git tree. No asset is deleted by this report.
const fs=require('node:fs');
const cp=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const run=(...args)=>cp.execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024});
const baseline='7c99ff46f47804beb06e928e511b3e964b3ebcaa';
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const rows=read('docs/nowtrades-asset-classification/static-assets.csv').trim().split(/\r?\n/).slice(1).map(l=>[...l.matchAll(/"([^"]*)"/g)].map(x=>x[1]));
const sha=(ref,p)=>{try{return run('rev-parse',ref+':'+p).trim()}catch{return ''}};
const tracked=run('ls-files','-z').split('\0').filter(Boolean);
const sources=tracked.filter(p=>/^(public|routes|services|utils|email-templates|config)\//.test(p)&&/\.(?:html|js|css|json|xml|svg|mjs|cjs)$/i.test(p));
const texts=sources.map(p=>[p,read(p)]);
const escape=x=>'"'+String(x).replace(/"/g,'""')+'"';
let counts={};
const report=rows.map(([id,p,bytes,refs,decision,group])=>{
  const previous=sha(baseline,p),current=sha('HEAD',p);
  const relative='/'+p.replace(/^public\//,'');
  const base=path.basename(p);
  const matches=texts.filter(([file,t])=>file!==p&&(t.includes(relative)||t.includes(base))).map(([file])=>file);
  const status=!current?'REMOVED_OR_MISSING':current!==previous?'CHANGED':decision==='KEEP'?'RETAINED':decision==='REMOVE'?'REVIEW_BEFORE_REMOVAL':'OUTSTANDING';
  counts[status]=(counts[status]||0)+1;
  return [id,p,decision,group,status,previous,current,matches.length,matches.join(';')].map(escape).join(',');
});
const folder=path.join(root,'docs/nowtrades-asset-classification');
fs.writeFileSync(path.join(folder,'implementation-status.csv'),'id,path,proposal,group,status,baseline_blob,current_blob,literal_reference_count,literal_reference_files\n'+report.join('\n')+'\n');
const templates=read('docs/nowtrades-asset-classification/page-templates.csv').trim().split(/\r?\n/).slice(1).map(l=>[...l.matchAll(/"([^"]*)"/g)].map(x=>x[1]));
let pageCounts={};
const pageRows=templates.map(([p,family,proposal])=>{
 const before=sha(baseline,p),now=sha('HEAD',p);
 const content=now&&fs.existsSync(path.join(root,p))?read(p):'';
 const old=(content.match(/Event-Flow\.co\.uk|https:\/\/event-flow\.co\.uk|event planning made simple/gi)||[]).length;
 const status=!now?'MISSING':now!==before?'CHANGED':'UNCHANGED';
 pageCounts[status]=(pageCounts[status]||0)+1;
 return [p,family,status,old,before,now].map(escape).join(',');
});
fs.writeFileSync(path.join(folder,'template-implementation-status.csv'),'path,family,git_status,legacy_brand_literal_count,baseline_blob,current_blob\n'+pageRows.join('\n')+'\n');
console.log(JSON.stringify({assets:counts,templates:pageCounts,totalAssets:rows.length,totalTemplates:templates.length},null,2));
