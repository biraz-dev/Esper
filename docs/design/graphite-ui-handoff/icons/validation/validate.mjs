/** Run with Node 24+: node validation/validate.mjs. No dependencies. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const manifest=JSON.parse(read('manifest.json'));
const aliases=JSON.parse(read('integration/legacy-aliases.json'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'esper-icon-check-'));
let checks=0;const ok=(v,msg)=>{assert.ok(v,msg);checks++};
try{
 const runtime=stripTypeScriptTypes(read('integration/graphite-icons.ts'));
 fs.writeFileSync(path.join(temp,'graphite-icons.mjs'),runtime);
 const adapter=stripTypeScriptTypes(read('integration/menu-icons.ts')).replaceAll("'./graphite-icons'","'./graphite-icons.mjs'");
 fs.writeFileSync(path.join(temp,'menu-icons.mjs'),adapter);
 const r=await import(pathToFileURL(path.join(temp,'graphite-icons.mjs')));
 const a=await import(pathToFileURL(path.join(temp,'menu-icons.mjs')));
 ok(manifest.commands.length===113,'Expected 113 audited command entries');
 ok(new Set(manifest.commands.map(x=>x.id)).size===113,'IDs must be unique');
 ok(r.missingCommandIcons(manifest.commands.map(x=>x.id)).length===0,'All audited commands map explicitly');
 for(const cmd of manifest.commands){
  ok(a.iconNameFor(cmd.id)===cmd.icon,'Command mismatch: '+cmd.id);
  ok(a.iconMarkup(a.iconNameFor(cmd.id),cmd.label).includes('transform="scale(1.5)"'),'No initials fallback: '+cmd.id);
  ok(!a.iconMarkup(a.iconNameFor(cmd.id),cmd.label).includes('<text'),'Known command must use a glyph');
 }
 for(const [alias,name]of Object.entries(aliases))ok(a.ICONS[alias]===a.ICONS[name]||a.ICONS[alias]===`<g transform="scale(1.5)">${r.iconBody(name,24)}</g>`,'Lost saved icon alias: '+alias);
 for(const item of manifest.contextActions)ok(r.CONTEXT_ICONS[item.id]===item.icon,'Context mismatch');
 for(const item of manifest.concepts)ok(!Object.hasOwn(r.COMMAND_ICONS,item.id),'Concept entered current registry');
 ok(a.iconMarkup(undefined,'Custom palette').includes('<text'),'Preserve intentional initials category');
 ok(r.missingCommandIcons(['unknown-added-command']).length===1,'Future command audit must expose missing IDs');
 ok(a.iconNameFor('__proto__')===undefined,'No prototype command lookup');
 ok(a.iconNameFor('toString')===undefined,'No inherited command lookup');
 ok(r.resolveIcon('toString')===undefined,'No inherited glyph lookup');
 const hostile='\"><script>alert(1)</script>&';
 const escaped=r.renderIcon('cube',{label:hostile,decorative:false});
 ok(!escaped.includes('<script>')&&escaped.includes('&lt;script&gt;'),'Accessible label must be escaped');
 ok(!a.initialsIcon('<< >>').includes('<<'),'Custom initials must be escaped');
 ok(r.renderIcon('cube').includes('aria-hidden="true"'),'Decorative default');
 ok(r.renderIcon('cube',{decorative:false}).includes('aria-label="Cube"'),'Informative SVG name');
 ok(r.renderIcon('sphere',{size:16}).includes('stroke-width="1.875"'),'Optical stroke');
 ok(!r.renderIcon('sphere',{size:16}).includes('data-detail'),'Remove small-size detail');
 ok(r.renderIcon('sphere',{size:24}).includes('data-detail'),'Preserve master construction cue');
 for(const size of [NaN,Infinity,0,300]){let rejected=false;try{r.renderIcon('cube',{size})}catch{rejected=true}ok(rejected,'Reject invalid SVG size')}
 const html=read('catalog.html');const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
 ok(scripts.length===2,'Catalog has data and script');
 const embedded=JSON.parse(scripts[0][1]);ok(Object.keys(embedded.icons).length===165,'Catalog embeds all glyphs');
 new vm.Script(scripts[1][1]);checks++;
 ok(!/src="https?:/.test(html),'Catalog must not load remote assets');
 const report={result:'PASS',assertions:checks,sourceCommit:manifest.sourceCommit,glyphs:Object.keys(r.GLYPHS).length,currentCommandEntries:manifest.commands.length,contextActions:manifest.contextActions.length,conceptMappings:manifest.concepts.length,legacyAliases:Object.keys(aliases).length,limits:['Module behavior checked in Node; app build and runtime integration not performed.','Catalog script syntax and embedded data checked; browser interaction not exercised.']};
 console.log(JSON.stringify(report,null,2));
 fs.writeFileSync(path.join(root,'validation','runtime-results.json'),JSON.stringify(report,null,2)+'\n');
}finally{fs.rmSync(temp,{recursive:true,force:true})}
