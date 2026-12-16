/* NowTrades homepage: all network operations are relative to the current origin. */
(() => {
  'use strict';
  const featured = document.getElementById('nt-featured');
  const known = new Set(["Plumbing","Electrical","Roofing","Carpentry","Decorating","Building","Heating & Gas","Landscaping","Tiling","Handyman","Plastering","Windows & Doors","Other"]);
  function el(tag, text, cls) { const node = document.createElement(tag); if (text) node.textContent = text; if (cls) node.className = cls; return node; }
  function link(text, href, cls) { const a=el('a',text,cls); a.href=href; return a; }
  function empty(message, retry) {
    const box=el('div','', 'nt-empty nt-panel'); box.append(el('p',message));
    if(retry){const b=el('button','Try again','nt-button');b.type='button';b.addEventListener('click',load);box.append(b);}
    else box.append(link('Browse trades','/suppliers','nt-button'),document.createTextNode(' '),link('Join as a Trade','/auth?tab=create&role=supplier','nt-text-link'));
    featured.replaceChildren(box);
  }
  function card(s) {
    const href=window.EventFlowSupplierLink?.supplierProfileHref(s);
    if(!href || href==='/suppliers') return null;
    const art=el('article','', 'nt-profile'); const top=el('div','','nt-profile-top');
    const avatar=link(String(s.name).split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase(),href,'nt-avatar');avatar.setAttribute('aria-label','View '+s.name+' profile');
    const text=el('div');const h=el('h3');h.append(link(s.name,href));text.append(h);
    const rating=Number(s.averageRating||s.rating), count=Number(s.reviewCount);
    if(Number.isFinite(rating)&&rating>0&&Number.isFinite(count)&&count>0)text.append(el('small','★ '+rating.toFixed(1)+' ('+count+' reviews)'));
    else text.append(el('small','No published reviews yet'));
    if(s.location)text.append(link(String(s.location),'/suppliers?location='+encodeURIComponent(s.location)));
    top.append(avatar,text);art.append(top);
    if(s.description_short)art.append(el('p',String(s.description_short).slice(0,180)));
    if(s.category)art.append(link(s.category,'/suppliers?category='+encodeURIComponent(s.category),'nt-tag'));
    art.append(link('View profile',href,'nt-button nt-outline'));
    const quote=el('button','Request a quote','nt-button');quote.type='button';
    quote.addEventListener('click',()=>{if(!document.getElementById('quote-request-modal')){window.location.assign(href);return;}window.dispatchEvent(new CustomEvent('openQuoteRequestModal',{detail:{items:[{id:s.id,name:s.name,category:s.category}]}}));});
    art.append(quote);return art;
  }
  async function load(){if(!featured)return;featured.replaceChildren(el('p','Loading tradespeople…'));try{
    const res=await fetch('/api/v2/search/suppliers?limit=20&sortBy=rating',{credentials:'same-origin'});
    if(!res.ok)throw Error('Search failed');
    const body=await res.json();if(!Array.isArray(body?.data?.results))throw Error('Unexpected response');
    const cards=body.data.results.filter(s=>s?.id&&s?.name&&known.has(s.category)).map(card).filter(Boolean).slice(0,3);
    if(!cards.length){empty('No trade profiles are available yet. Be one of the first businesses to join.',false);return;}
    featured.replaceChildren(...cards);
  }catch(e){empty('We couldn’t load tradespeople just now.',true);}}
  const form=document.getElementById('nt-search');if(form)form.addEventListener('submit',()=>{const input=form.elements.location;input.value=input.value.trim();if(!input.value)input.disabled=true;if(!form.elements.category.value)form.elements.category.disabled=true;});
  function updateSignup(){const user=window.__authState?.getUser?.();document.querySelectorAll('.nt-signup').forEach(a=>{a.hidden=!!user;});}
  window.addEventListener('__auth-state-updated',updateSignup);window.__authState?.subscribe?.(updateSignup);updateSignup();load();
})();