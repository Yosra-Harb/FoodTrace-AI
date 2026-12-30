/* Minimal DOM contract harness; not a real browser/layout test. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const sources=['snapshot.js','provenance.js','model.js','dashboard.js'].map(n=>readFileSync(new URL(n,import.meta.url),'utf8'));
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.handlers={};this.textContent='';this.className='';}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(k,v){this.attributes[k]=v;}
  addEventListener(k,fn){this.handlers[k]=fn;}
  focus(){}
  click(){this.handlers.click();}
  get text(){return this.textContent+this.children.map(c=>c.text).join(' ');}
}
function harness({corrupt=false}={}){
  const root=new Element('html'),content=new Element('div'),footer=new Element('footer'),subtitle=new Element('span'),language=new Element('button');
  content.id='content';footer.id='footer';subtitle.id='subtitle';language.id='language';
  root.append(content,footer,subtitle,language);
  const flatten=e=>[e,...e.children.flatMap(flatten)];
  const byId=id=>flatten(root).find(e=>e.id===id);
  const cls=c=>flatten(root).filter(e=>e.className.split(' ').includes(c));
  const context=vm.createContext({document:{documentElement:root,createElement:t=>new Element(t),querySelector:s=>byId(s.slice(1)),getElementById:byId},console:{error(){}}});
  sources.slice(0,3).forEach(s=>vm.runInContext(s,context));
  if(corrupt)vm.runInContext("FoodTraceSnapshot.mode='LIVE'",context);
  vm.runInContext(sources[3],context);
  return {root,content,byId,cls,language};
}
test('renders six computed metrics, queue, first case and its three candidate batch links',()=>{
  const d=harness();assert.equal(d.cls('metric').length,6);assert.equal(d.cls('case-btn').length,3);assert.equal(d.cls('trace-card').length,2);assert.equal(d.cls('batch').length,3);
  assert.equal(d.root.dir,'rtl');assert.match(d.content.text,/بيانات افتراضية فقط/);
});
test('filter and case selection retain expected trace gaps',()=>{
  const d=harness();let filter=d.byId('priority');filter.value='EVIDENCE_COMPLETION';filter.handlers.change();
  assert.equal(d.cls('case-btn').length,1);assert.equal(d.cls('batch').length,0);
  assert.match(d.byId('detail').text,/تحتاج مطابقة/);
  filter=d.byId('priority');filter.value='PROMPT_REVIEW';filter.handlers.change();
  d.byId('case-1').click();assert.match(d.byId('detail').text,/روابط جزئية/);assert.match(d.byId('detail').text,/التتبع غير متاح/);
});
test('language toggle preserves case and filter with English labels',()=>{
  const d=harness();d.byId('case-1').click();d.language.click();
  assert.equal(d.root.lang,'en');assert.equal(d.root.dir,'ltr');assert.match(d.byId('detail').text,/Mixed test results/);
  assert.match(d.content.text,/SYNTHETIC DATA ONLY/);assert.match(d.content.text,/Sharing authorization/);
  assert.equal(d.cls('case-btn')[1].attributes['aria-pressed'],'true');
});
test('invalid snapshot fails closed before showing metrics',()=>{
  const d=harness({corrupt:true});assert.equal(d.cls('metric').length,0);assert.equal(d.cls('failure').length,1);
  d.language.click();assert.match(d.content.text,/No results shown/);
});
