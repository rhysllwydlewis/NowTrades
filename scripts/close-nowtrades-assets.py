import csv, re, subprocess, shutil, colorsys
from pathlib import Path
from PIL import Image
root=Path('public')
assets=root/'assets/images'
archive=Path('docs/nowtrades-asset-archive')
archive.mkdir(parents=True,exist_ok=True)
def tracked():
    return subprocess.check_output(['git','ls-files','-z']).decode().split('\0')
def refs(file, scope):
    found=[]
    name=file.name
    rel=str(file).replace('public/','/')
    for p in scope:
        if not p or p==str(file):continue
        try:
            t=Path(p).read_text(encoding='utf-8')
        except (OSError,UnicodeError):continue
        if rel in t or name in t:found.append(p)
    return found
# Preserve exact historical source assets, not simply an upscaled variant.
# The retired event homepage scripts still reference their original category labels.
# Keep these compatibility images rather than depicting trades as wedding services.
# Active marketplace fallback paths and auth photography were switched in source.
legacy=list(assets.glob('collage-*'))+list((assets/'home-v3').glob('categories-*'))
for p in legacy:
    dest=archive/p.relative_to(root)
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(p,dest)
# Recolour only cyan/teal backdrop pixels; preserve alpha, skin, hair, dark clothing.
# Restrict luminance/saturation to avoid recolouring the dark iris and clothing.
for name in ['jade-avatar.png','jade-avatar.webp','jadeassist-agent.png']:
    p=assets/name
    im=Image.open(p).convert('RGBA')
    w,h=im.size
    data=[]
    count=0
    for r,g,b,a in im.getdata():
        hue,sat,val=colorsys.rgb_to_hsv(r/255,g/255,b/255)
        if a and .43 <= hue <= .60 and sat>=.30 and val>=.33 and g>=r*1.23 and b>=r*1.23:
            rr,gg,bb=colorsys.hsv_to_rgb(.105,min(.85,max(.45,sat)),min(1,val*1.12))
            r,g,b=round(rr*255),round(gg*255),round(bb*255)
            count+=1
        data.append((r,g,b,a))
    assert count>100, name
    im.putdata(data)
    if name.endswith('.webp'):im.save(p,quality=92,method=6)
    else:im.save(p,optimize=True)
    print('Assistant colour pixels changed',name,count)
# Move public QA screenshots only when production source does not refer to them.
# Keep exact files in a non-public archive; update Markdown references where applicable.
files=tracked()
scope=[p for p in files if p.startswith(('public/','routes/','services/','utils/','email-templates/','config/','tests/','e2e/','scripts/')) and p.endswith(('.html','.js','.css','.json','.mjs','.cjs','.py')) and p!='scripts/close-nowtrades-assets.py']
for p in sorted((root/'assets/screenshots').rglob('*.png')):
    matches=refs(p,scope)
    if matches:
        print('RETAIN screenshot',p,matches)
        continue
    dest=archive/p.relative_to(root)
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.move(p,dest)
    for name in files:
        if not name.endswith('.md'):continue
        f=Path(name)
        t=f.read_text(encoding='utf-8')
        # Rewrite full repository-path links; leave other ambiguous prose unchanged.
        new=t.replace(str(p),str(dest))
        if new!=t:f.write_text(new,encoding='utf-8')
    print('ARCHIVED',p,'->',dest)
# Rebrand shared template chrome. Retain editorial and legal documents, and legacy feature data.
exempt={'public/legal.html','public/privacy.html','public/terms.html','public/data-rights.html','public/partner/terms.html','public/guests.html','public/wedding.html','public/plan.html','public/community-guidelines.html'}
for p in root.rglob('*.html'):
    name=str(p)
    if name in exempt or name.startswith('public/articles/') or name.startswith('public/assets/') or name.startswith('public/wedding/'):continue
    t=p.read_text(encoding='utf-8')
    old=t
    t=re.sub(r'(<title[^>]*>)(.*?)(</title>)',lambda m:m[1]+m[2].replace('Event-Flow.co.uk','NowTrades')+m[3],t,flags=re.S|re.I)
    t=re.sub(r'(<span[^>]*class=["\'][^"\']*ef-brand-text[^"\']*["\'][^>]*>)Event-Flow\.co\.uk(</span>)',r'\1NowTrades\2',t,flags=re.I)
    t=t.replace('aria-label="Event-Flow.co.uk - Return to homepage"','aria-label="NowTrades home"').replace('aria-label="Event-Flow.co.uk home"','aria-label="NowTrades home"')
    t=re.sub(r'(<strong>)Event-Flow\.co\.uk(</strong>\s*<br\s*/?>\s*<span class=["\']small["\']>)Event planning made simple\.',r'\1NowTrades\2Find local tradespeople and plan your project.',t)
    t=re.sub(r'(<meta\b[^>]*\bname=["\']theme-color["\'][^>]*\bcontent=["\'])#0B8073',r'\1#10283A',t,flags=re.I)
    t=t.replace('href="/safari-pinned-tab.svg" color="#0B8073"','href="/safari-pinned-tab.svg" color="#10283A"')
    if t!=old:p.write_text(t,encoding='utf-8')
print('Asset closure pass completed; legacy archives and legal/editorial exemptions retained.')
