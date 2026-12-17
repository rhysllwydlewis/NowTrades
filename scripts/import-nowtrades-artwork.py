import csv, json, hashlib, shutil, sys
from pathlib import Path
from PIL import Image, ImageOps
import cairosvg

root=Path('public')
art=Path(sys.argv[1])
nt=root/'assets/nowtrades'
img=root/'assets/images'
email=root/'assets/email'
# The source contact sheet was visually inspected. Reject the doorknob labelled plumbing
# and keep the existing branded hero and recruitment van, rather than substitute generic vans.
selected=['electrical','roofing','carpentry','decorating','heating-gas','landscaping','tiling','handyman','homeowner','tradesperson','job-planning','trade-onboarding']
manifest={r['name']:r for r in csv.DictReader((art/'photo-manifest.csv').open())}
rows=[]
for name in selected:
    r=manifest[name]
    src=art/'photography'/f'{name}.webp'
    original=art/'source'/f'{name}.jpg'
    original_sha256 = hashlib.sha256(original.read_bytes()).hexdigest()
    if original_sha256 != r['sha256']:
        raise ValueError(f'{original}: SHA-256 does not match the artwork manifest')
    expected_size = tuple(map(int, r['target'].split('x')))
    with Image.open(src) as im:
        if im.size != expected_size:
            raise ValueError(f'{src}: expected dimensions {expected_size}, got {im.size}')
        if im.format != 'WEBP':
            raise ValueError(f'{src}: expected WEBP format, got {im.format}')
        im.verify()
    shutil.copyfile(src,nt/f'{name}.webp')
    rows.append({'name':name,'source':r['source'],'original':r['original'],'size':r['master'],'source_sha256':r['sha256']})
def render(source_svg, output_path, output_width, output_height=None):
    cairosvg.svg2png(
        url=str(source_svg), write_to=str(output_path),
        output_width=output_width, output_height=output_height,
    )
for master, name, width, height in [
    ('logo.svg', 'wordmark', 988, 207),
    ('logo-dark.svg', 'wordmark-white', 988, 207),
    ('mark.svg', 'mark-white', 176, 176),
]:
    branded = email/f'nowtrades-{name}.png'
    render(nt/master, branded, width, height)
    shutil.copyfile(branded, email/f'eventflow-{name}.png')
render(nt/'mark.svg',root/'mstile-150x150.png',150,150)
fallback=nt/'fallback.svg'
shutil.copyfile(fallback,img/'package-placeholder.svg')
shutil.copyfile(fallback,img/'placeholders/package-event.svg')
shutil.copyfile(fallback,img/'placeholders/rustic-venue.svg')
render(fallback,img/'package-placeholder.png',800,600)
with Image.open(img/'package-placeholder.png') as im: im.save(img/'package-placeholder.webp',quality=90)
# Generate dedicated social share asset with actual 1200x630 dimensions, using existing hero artwork.
hero=Image.open(nt/'hero-primary.webp').convert('RGB')
canvas=Image.new('RGB',(1200,630),'#10283A')
photo=ImageOps.fit(hero,(640,630),centering=(.78,.5))
canvas.paste(photo,(560,0))
svg=(nt/'logo-dark.svg').read_text()
import io
logo=Image.open(io.BytesIO(cairosvg.svg2png(bytestring=svg.encode(),output_width=480,output_height=101))).convert('RGBA')
canvas.paste(logo,(40,120),logo)
tag='<svg xmlns="http://www.w3.org/2000/svg" width="520" height="260" viewBox="0 0 520 260"><g font-family="DejaVu Sans,sans-serif" fill="#ffffff"><text x="0" y="48" font-size="36" font-weight="bold">Find local trades.</text><text x="0" y="100" font-size="36" font-weight="bold">Plan your project.</text><text x="0" y="164" font-size="22" fill="#FFB020">nowtrades.com</text></g></svg>'
label=Image.open(io.BytesIO(cairosvg.svg2png(bytestring=tag.encode()))).convert('RGBA')
canvas.paste(label,(40,270),label)
canvas.save(img/'eventflow-og-image.png',optimize=True)
# Preserve active reference paths and formats, not merely their extensions.
# Hero compatibility aliases are suitable generic trade imagery; no event-category data is relabelled.
for stem,source in [('hero-planning','job-planning'),('hero-venue','recruitment-van'),('hero-video-poster','hero-primary')]:
    im=Image.open(nt/f'{source}.webp').convert('RGB')
    if (img/f'{stem}.jpg').exists(): im.save(img/f'{stem}.jpg',quality=90,optimize=True)
    if (img/f'{stem}.webp').exists(): im.save(img/f'{stem}.webp',quality=90)
    if (img/f'{stem}-960.webp').exists():
        im.thumbnail((960,960))
        im.save(img/f'{stem}-960.webp',quality=86)
out=Path('docs/nowtrades-asset-classification')
out.mkdir(parents=True,exist_ok=True)
(out/'imported-photography.json').write_text(json.dumps(rows,indent=2)+'\n')
print('Imported and verified',len(rows),'native-resolution photographs')
for name in selected:
    print(name,Image.open(nt/f'{name}.webp').size)
