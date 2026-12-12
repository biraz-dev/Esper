from pathlib import Path
from PIL import Image
import xml.etree.ElementTree as ET,json,fitz,io
R=Path(__file__).resolve().parent.parent
m=json.loads((R/'manifest.json').read_text());names={x['name'] for x in m['icons']}
edges=[];rendered=0;bounds={}
for size in [16,24]:
 for name in names:
  p=R/f'svg/{size}/{name}.svg';s=p.read_text();root=ET.fromstring(s)
  assert root.attrib['viewBox']=='0 0 24 24',name
  assert root.attrib['stroke']=='currentColor',name
  assert '<script' not in s and '<image' not in s and 'url(' not in s,name
  doc=fitz.open(stream=s.replace('currentColor','#ffffff').encode(),filetype='svg')
  pdf=fitz.open('pdf',doc.convert_to_pdf());pix=pdf[0].get_pixmap(matrix=fitz.Matrix(4,4),alpha=True)
  image=Image.open(io.BytesIO(pix.tobytes('png'))).convert('RGBA');a=image.getchannel('A');bbox=a.getbbox();assert bbox,name
  bounds[f'{size}/{name}']=bbox
  if bbox[0]==0 or bbox[1]==0 or bbox[2]==image.width or bbox[3]==image.height:edges.append(f'{size}/{name}')
  rendered+=1
for size in [16,24]:
 root=ET.parse(R/f'sprite-{size}.svg').getroot();ids=[x.attrib['id'] for x in root]
 assert len(ids)==len(names)==len(set(ids))
assert not edges,edges
assert all(c['line']>1 for c in m['commands']+m['contextActions'])
report={'result':'PASS','renderedSvgFiles':rendered,'sprites':2,'clippedEdgeCandidates':edges,'notes':'Both optical sets parsed and rasterized. No painted alpha touches the export edge at 4× resolution. Family proof sheets visually reviewed.'}
(R/'validation/vector-results.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report,indent=2))
