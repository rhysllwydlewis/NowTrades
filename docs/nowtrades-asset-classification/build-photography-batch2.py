import csv, json, pathlib, urllib.request, io, base64, html, hashlib, concurrent.futures
from PIL import Image, ImageOps
ROOT=pathlib.Path('nowtrades-artwork-batch2')
ROOT.mkdir(exist_ok=True)
(ROOT/'photography').mkdir(exist_ok=True)
(ROOT/'source').mkdir(exist_ok=True)
photos = [["plumbing",7220892,"https://www.pexels.com/photo/a-person-holding-brown-doorknob-7220892/","category",1600,1000],["electrical",1067465,"https://www.pexels.com/photo/close-up-photography-of-lights-1067465/","category",1600,1000],["roofing",27806096,"https://www.pexels.com/photo/a-close-up-of-a-red-clay-roof-27806096/","category",1600,1000],["carpentry",8817834,"https://www.pexels.com/photo/construction-of-framework-of-house-with-softwood-materials-8817834/","category",1600,1000],["decorating",5641411,"https://www.pexels.com/photo/person-painting-the-wall-5641411/","category",1600,1000],["heating-gas",12034871,"https://www.pexels.com/photo/white-steel-rib-radiator-in-a-new-bright-renovated-room-in-apartment-or-home-12034871/","category",1600,1000],["landscaping",27397124,"https://www.pexels.com/photo/a-lush-green-lawn-with-a-gate-and-trees-27397124/","category",1600,1000],["tiling",11806476,"https://www.pexels.com/photo/hand-in-a-glove-using-a-tile-levelling-tool-11806476/","category",1600,1000],["handyman",4792478,"https://www.pexels.com/photo/repair-tools-in-container-with-hammer-and-screwdriver-4792478/","category",1600,1000],["homeowner",1661576,"https://www.pexels.com/photo/closed-door-of-house-1661576/","feature",1200,1600],["tradesperson",8447885,"https://www.pexels.com/photo/person-wearing-a-tool-belt-8447885/","feature",1200,1600],["recruitment-van",11234746,"https://www.pexels.com/photo/white-delivery-van-parked-on-side-of-the-road-11234746/","banner",2400,1200],["job-planning",4792483,"https://www.pexels.com/photo/architecture-plan-on-wooden-surface-4792483/","support",1600,1000],["trade-onboarding",5974382,"https://www.pexels.com/photo/unrecognizable-man-drilling-hole-in-wooden-blank-5974382/","support",1600,1000],["van-alternative-a",13297280,"https://www.pexels.com/photo/white-van-parked-on-the-street-13297280/","banner",2400,1200],["van-alternative-b",7156925,"https://www.pexels.com/photo/white-van-parked-beside-white-concrete-building-7156925/","banner",2400,1200],["van-alternative-c",6407376,"https://www.pexels.com/photo/man-inside-a-delivery-van-6407376/","banner",2400,1200]]
def fetch(item):
    name, ident, page, kind, w, h = item
    url=f'https://images.pexels.com/photos/{ident}/pexels-photo-{ident}.jpeg'
    try:
        request=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0 (compatible; NowTrades-design-review/1.0)'})
        with urllib.request.urlopen(request,timeout=25) as resp:
            raw=resp.read(45*1024*1024+1)
        if len(raw)>45*1024*1024: raise ValueError('source exceeds safe limit')
        im=ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert('RGB')
        ow,oh=im.size
        # Never enlarge a photograph. Native crop may be below target.
        scale=min(1,ow/w,oh/h)
        tw,th=max(1,int(w*scale)),max(1,int(h*scale))
        master=ImageOps.fit(im,(tw,th),Image.Resampling.LANCZOS)
        (ROOT/'source'/f'{name}.jpg').write_bytes(raw)
        master.save(ROOT/'photography'/f'{name}.webp',quality=90,method=6)
        for width in (640,960):
            if width<tw:
                master.resize((width,round(th*width/tw)),Image.Resampling.LANCZOS).save(ROOT/'photography'/f'{name}-{width}.webp',quality=85,method=6)
        return dict(name=name,id=ident,source=page,download=url,kind=kind,original=f'{ow}x{oh}',master=f'{tw}x{th}',target=f'{w}x{h}',status='READY FOR VISUAL REVIEW' if scale==1 else 'BELOW TARGET',sha256=hashlib.sha256(raw).hexdigest())
    except Exception as e:
        return dict(name=name,id=ident,source=page,download=url,kind=kind,original='',master='',target=f'{w}x{h}',status='FAILED: '+str(e)[:300],sha256='')
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
    rows=list(executor.map(fetch,photos))
with (ROOT/'photo-manifest.csv').open('w',newline='',encoding='utf-8') as f:
    writer=csv.DictWriter(f,fieldnames=list(rows[0]));writer.writeheader();writer.writerows(rows)
def inline(p):
    if not p.exists():return ''
    mime='image/webp' if p.suffix=='.webp' else 'image/jpeg'
    return 'data:'+mime+';base64,'+base64.b64encode(p.read_bytes()).decode()
def fig(path,label):
    p=pathlib.Path(path)
    return '<figure><img src="'+inline(p)+'" alt="'+html.escape(label)+'"><figcaption>'+html.escape(label)+'</figcaption></figure>' if p.exists() else '<figure><p>Asset unavailable</p></figure>'
old=['collage-catering-640.webp','collage-entertainment-640.webp','collage-photography-640.webp','collage-venue-640.webp']
cards=[]
for i,r in enumerate(rows):
    new=ROOT/'photography'/f"{r['name']}.webp"
    cards.append('<article><h2>'+html.escape(r['name'].replace('-',' ').title())+'</h2>'+fig(new,'Proposed new standalone photo')+'<p>'+html.escape(r['master']+' · '+r['status'])+'</p><a href="'+html.escape(r['source'])+'">Original source</a></article>')
before=''.join(fig(pathlib.Path('public/assets/images')/x,x) for x in old)
header='''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NowTrades photography replacement review</title><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#f5f6f8;color:#10283a;font:15px/1.5 system-ui}main{max-width:1400px;margin:auto}h1{font-size:30px}h2{font-size:18px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}article,section{background:white;border:1px solid #dce3e7;padding:16px;border-radius:12px}figure{margin:0}img{width:100%;height:auto;border-radius:8px}figcaption{font-size:12px;color:#526575}a{color:#23536e}</style><main><h1>NowTrades — standalone photography review</h1><p>Original EventFlow images are embedded on this sheet. New photography is a proposed commercial-stock selection, not AI-generated artwork. It is not a one-to-one category mapping: the event taxonomy is being replaced. No photos show actual verified NowTrades members.</p>'''
(ROOT/'photography-review.html').write_text(header+'<section><h2>Before — legacy category family</h2><div class="grid">'+before+'</div></section><h2>After — proposed trade category and supporting library</h2><div class="grid">'+''.join(cards)+'</div><p>Sources and hashes are in photo-manifest.csv. Licence: <a href="https://www.pexels.com/license/">Pexels</a>. Verify visible third-party brands and suitability before launch. Images are embedded; no external images are loaded.</p></main></html>',encoding='utf-8')
print('PHOTO_SUMMARY '+json.dumps(rows),flush=True)

# Produce a compact contact sheet for independent visual inspection via job logs.
from PIL import ImageDraw
sheet=Image.new('RGB',(920,((len(rows)+3)//4)*150),'#f5f6f8')
draw=ImageDraw.Draw(sheet)
for i,r in enumerate(rows):
    x=(i%4)*230;y=(i//4)*150
    p=ROOT/'photography'/f"{r['name']}.webp"
    if p.exists():
        im=Image.open(p);im.thumbnail((218,119));sheet.paste(im,(x+(230-im.width)//2,y+4))
    draw.text((x+6,y+126),r['name'],fill='#10283a')
sheet.save(ROOT/'contact-sheet.jpg',quality=75)
print('PHOTO_CONTACT_SHEET '+base64.b64encode((ROOT/'contact-sheet.jpg').read_bytes()).decode(),flush=True)
