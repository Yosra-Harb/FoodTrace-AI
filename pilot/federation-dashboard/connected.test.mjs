/* DOM/network contract harness, no real browser or layout claim. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import './snapshot.js';

const scripts=['model.js','dashboard.js','connection-model.js','connected.js'].map(n=>readFileSync(new URL(n,import.meta.url),'utf8'));
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.handlers={};this.textContent='';this.className='';}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(k,v){this.attributes[k]=v;}
  addEventListener(k,fn){this.handlers[k]=fn;}
  focus(){}
  click(){return this.handlers.click();}
  get text(){return this.textContent+this.children.map(c=>c.text).join(' ');}
}
function response(corrupt=false){
  const data=structuredClone(globalThis.FoodTraceSnapshot);
  const dataSha256=corrupt?'0'.repeat(64):createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return new Response(JSON.stringify({schemaVersion:'FP06B-v1',mode:'DEMONSTRATION',source:'COMPUTED_ON_REQUEST',generatedAt:'2026-12-16T09:00:00.000Z',dataSha256,data}),{status:200,headers:{'Content-Type':'application/json; charset=utf-8'}});
}
function harness(fetchImpl,port='4178'){
  const root=new Element('html');
  for(const id of ['content','footer','subtitle','language','connection','connection-title','connection-status','refresh']){
    const e=new Element('div');e.id=id;root.append(e);
  }
  const flatten=e=>[e,...e.children.flatMap(flatten)];
  const byId=id=>flatten(root).find(e=>e.id===id);
  const cls=c=>flatten(root).filter(e=>e.className.split(' ').includes(c));
  const events={},calls=[];
  const context=vm.createContext({
    document:{documentElement:root,createElement:t=>new Element(t),querySelector:s=>byId(s.slice(1)),getElementById:byId},
    console:{error(){}},location:{protocol:'http:',hostname:'127.0.0.1',port,pathname:'/'},
    fetch:(path,options)=>{calls.push({path,options});return fetchImpl(path,options);},
    crypto:webcrypto,TextEncoder,TextDecoder,AbortController,setTimeout,clearTimeout,Event,
    addEventListener:(k,fn)=>events[k]=fn,dispatchEvent:e=>events[e.type]?.(e),
    // A stale snapshot must never be used in connected mode, even if present.
    FoodTraceSnapshot:structuredClone(globalThis.FoodTraceSnapshot)
  });
  scripts.forEach(s=>vm.runInContext(s,context));
  return {root,byId,cls,calls};
}
async function waitFor(predicate){
  for(let i=0;i<200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}
  throw Error('UI did not reach expected state');
}
test('initial request shows waiting, then actual computed metrics with correct request options',async()=>{
  let release;const d=harness(()=>new Promise(r=>{release=r;}));
  assert.equal(d.cls('metric').length,0);assert.equal(d.byId('refresh').disabled,true);
  assert.equal(d.calls[0].path,'/api/demo/refresh');assert.equal(d.calls[0].options.headers['X-FoodTrace-Demo'],'FP06B');
  assert.equal(d.calls[0].options.cache,'no-store');assert.equal(d.calls[0].options.credentials,'omit');assert.equal(d.calls[0].options.redirect,'error');
  release(response());await waitFor(()=>!d.byId('refresh').disabled);
  assert.equal(d.cls('metric').length,6);assert.match(d.byId('footer').text,/Computed UTC/);
});
test('refresh clears prior results immediately and failures do not fall back or auto-retry',async()=>{
  let count=0,release;
  const d=harness(()=>++count===1?Promise.resolve(response()):new Promise(r=>{release=r;}));
  await waitFor(()=>!d.byId('refresh').disabled);assert.equal(d.cls('metric').length,6);
  d.byId('refresh').click();assert.equal(d.cls('metric').length,0);assert.equal(d.byId('refresh').disabled,true);
  release(new Response('{"error":"DEMO_UNAVAILABLE"}',{status:503,headers:{'Content-Type':'application/json'}}));
  await waitFor(()=>!d.byId('refresh').disabled);assert.equal(d.cls('metric').length,0);assert.equal(d.cls('failure').length,1);assert.equal(count,2);
  assert.equal(d.byId('footer').text,'');
});
test('tampered integrity digest never reaches presentation',async()=>{
  const d=harness(async()=>response(true));await waitFor(()=>!d.byId('refresh').disabled);
  assert.equal(d.cls('metric').length,0);assert.equal(d.cls('failure').length,1);
});
test('wrong loopback port does not send request',()=>{
  const d=harness(()=>Promise.resolve(response()),'9999');assert.equal(d.calls.length,0);assert.equal(d.cls('metric').length,0);assert.equal(d.byId('refresh').disabled,true);
});
test('English and filter remain functional on connected data',async()=>{
  const d=harness(async()=>response());await waitFor(()=>!d.byId('refresh').disabled);
  d.byId('language').click();assert.equal(d.root.dir,'ltr');assert.match(d.byId('connection-status').text,/Computed and validated/);
  const filter=d.byId('priority');filter.value='EVIDENCE_COMPLETION';filter.handlers.change();
  assert.equal(d.cls('case-btn').length,1);assert.match(d.byId('detail').text,/Mapping required/);
});
