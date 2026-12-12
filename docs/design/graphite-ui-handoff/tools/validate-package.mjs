/** Node 24+; validates this handoff, not the application. Run from any directory. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const json=p=>JSON.parse(read(p));
let checks=0;const ok=(value,message)=>{assert.ok(value,message);checks++};
const manifest=json('handoff-manifest.json'),icons=json('icons/manifest.json'),routing=json('contracts/command-routing.json');
const workspace=json('contracts/workspace.defaults.json'),palettes=json('contracts/palette.defaults.json'),actions=json('contracts/ui-actions.json'),tokens=json('theme/graphite.tokens.json');
const commands=new Set(icons.commands.map(c=>c.id)),glyphs=new Set(icons.icons.map(i=>i.name)),routed=new Set(routing.commands.map(c=>c.id));
ok(manifest.sourceCommit===icons.sourceCommit,'Source snapshots must agree');
ok(commands.size===113&&routing.commands.length===113&&routed.size===113,'Unique exhaustive command inventory');
for(const command of icons.commands){ok(routed.has(command.id),'Missing menu mapping: '+command.id);ok(glyphs.has(command.icon),'Unknown glyph '+command.icon)}
for(const r of routing.commands)ok(commands.has(r.id),'Route fabricates a command: '+r.id);
ok(workspace.menuOrder.join('|')==='File|View|Tools|Palettes|Settings|Help','Menu order changed');
ok(workspace.studio.gnomon.anchor==='viewport-top-right','Latest gnomon placement');
ok(workspace.studio.outliner.side==='left'&&workspace.studio.inspector.side==='right','Side placement');
for(const surface of ['shelfGroups','dockGroups'])for(const group of workspace.studio[surface])for(const id of group)ok(commands.has(id),'Unknown default command '+id);
ok(workspace.studio.shelfGroups.flat().includes('frame-selection')&&workspace.studio.shelfGroups.flat().includes('isolate-selection'),'Frame/Isolate on shelf');
const controls=new Set(palettes.controlDefinitions.map(c=>c.id));
ok(new Set(palettes.palettes.map(p=>p.id)).size===palettes.palettes.length,'Unique palettes');
for(const p of palettes.palettes){ok([1,2,3].includes(p.columns),'Palette columns');ok(p.shortcut===null,'Do not invent occupied shortcuts');for(const item of p.items)ok(item.kind==='command'?commands.has(item.id):controls.has(item.id),'Unknown palette item '+item.id)}
for(const a of actions.actions){ok(glyphs.has(a.icon),'Proposed UI action icon');ok(a.status==='requires-implementation','Do not label new UI handlers implemented')}
const serialized=JSON.stringify([workspace,palettes,actions]);
for(const excluded of manifest.excludedConcepts)ok(!serialized.includes(excluded),'Excluded concept appears in UI defaults: '+excluded);
for(const id of ['bend','twist','taper','spherify','shear','stretch','inflate','along-curve','field-curve','reveal-lattice','constrain-length'])ok(!new RegExp('"(?:concept\\.)?'+id+'"').test(serialized),'Excluded deformer default: '+id);
const css=read('theme/graphite.css');
for(const [key,value] of Object.entries(tokens.colors))ok(css.includes('--sj-'+key+': '+value),'Token/CSS drift '+key);
function luminance(hex){const c=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722}
function ratio(a,b){const [l,h]=[luminance(a),luminance(b)].sort((a,b)=>a-b);return(h+.05)/(l+.05)}
const contrast=[];
for(const fg of ['text','muted','accent'])for(const bg of ['canvas','panel','raised']){const value=ratio(tokens.colors[fg],tokens.colors[bg]);ok(value>=4.5,fg+'/'+bg+' text contrast');contrast.push({foreground:fg,background:bg,ratio:Number(value.toFixed(2))})}
for(const bg of ['field','panel','raised']){const value=ratio(tokens.colors['control-line'],tokens.colors[bg]);ok(value>=3,'Control boundary contrast');contrast.push({foreground:'control-line',background:bg,ratio:Number(value.toFixed(2))})}
const html=read('reference/graphite-reference.html');
const script=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];ok(script,'Reference script found');new vm.Script(script);
ok(!/<script[^>]+src=|<link[^>]+href=/i.test(html),'Reference must work offline');
stripTypeScriptTypes(read('contracts/ui-contracts.ts'));
for(const f of ['START_HERE.md','CLAUDE_PROMPT.txt','docs/01-scope-and-decisions.md','docs/02-workspace-and-controls.md','docs/03-palettes-and-input.md','docs/04-integration-plan.md','docs/05-acceptance-and-studio-trial.md','docs/06-repository-map.md','docs/07-preserve-functionality.md'])ok(read(f).length>200,'Missing/empty handoff document '+f);
for(const name of glyphs)for(const size of [16,24])ok(fs.existsSync(path.join(root,`icons/svg/${size}/${name}.svg`)),'Missing SVG '+name);
const result={result:'PASS',checks,sourceCommit:manifest.sourceCommit,commands:commands.size,contextActions:icons.contextActions.length,glyphs:glyphs.size,proposedUiActions:actions.actions.length,paletteDefinitions:palettes.palettes.length,contrast,limits:['Package content/contracts only. Application not modified or tested.','HTML behavior and screenshots have a separate reference-browser-results.json when exercised.']};
fs.mkdirSync(path.join(root,'validation'),{recursive:true});fs.writeFileSync(path.join(root,'validation/package-results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,contrast:undefined},null,2));
