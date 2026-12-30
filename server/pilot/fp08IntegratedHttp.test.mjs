/* FP08-R1: real synthetic engine + real loopback HTTP; browser display tested with a DOM harness. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildDemoScenario, isDemoScenario } from './federationDemoScenario.ts';
import { createFederationDemoHttp } from './federationDemoHttp.mjs';
const NOW=1000;
const run=(scenario,audit=()=>{})=>buildDemoScenario(scenario,NOW,audit);
const headers={'X-FoodTrace-Demo':'FP06B'};
const digest=async str=>createHash('sha256').update(str).digest('hex');
async function withServer(builder,body){
  const server=createFederationDemoHttp(builder);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {await body('http://127.0.0.1:'+server.address().port);}
  finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
}
async function get(base){
  const response=await fetch(base+'/api/demo/refresh',{headers});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const envelope=await response.json();
  await globalThis.FoodTraceConnectionModel.verify(envelope,digest);
  return envelope.data;
}
const metrics=data=>[data.metrics.participatingFactories,data.metrics.acceptedEvidenceRows,data.metrics.collectiveCandidateCases,data.traceDemo.metrics.candidateBatchCount];
const state=(data,lot)=>data.plan.interventions.find(c=>c.canonicalLotId===lot)?.signalState;
test('baseline real governed HTTP preserves 5 factories, 5 evidence rows, 1 shared candidate and 4 batch links',async()=>{
  const audit=[];
  await withServer(()=>run('baseline',e=>audit.push(e)),async base=>{
    const data=await get(base);assert.deepEqual(metrics(data),[5,5,1,4]);assert.deepEqual(data,await run('baseline'));
    assert.equal(state(data,'DEMO-LOT-1'),'REVIEW_COLLECTIVE_CANDIDATE');
  });
  assert.equal(audit.length,10);assert.ok(audit.every(e=>e.allowed));
});
test('changed test result recomputes imported digest and intervention through HTTP',async()=>{
  let scenario='baseline';
  await withServer(()=>run(scenario),async base=>{
    const before=await get(base);scenario='mixed-result';const after=await get(base);
    assert.deepEqual(metrics(after),[5,5,0,4]);
    assert.notEqual(after.imports.find(i=>i.factoryId==='DEMO-B').fileSha256,before.imports.find(i=>i.factoryId==='DEMO-B').fileSha256);
    assert.equal(state(after,'DEMO-LOT-1'),'REVIEW_MIXED_RESULTS');
    assert.ok(after.plan.interventions.find(c=>c.canonicalLotId==='DEMO-LOT-1').actions.includes('REVIEW_MIXED_SAMPLING_RESULTS'));
  });
});
test('revoked factory is excluded before analysis and trace; single-source result now returns HTTP 200',async()=>{
  const audit=[];
  await withServer(()=>run('revoked-factory',e=>audit.push(e)),async base=>{
    const data=await get(base);assert.deepEqual(metrics(data),[4,4,0,3]);assert.equal(state(data,'DEMO-LOT-1'),'REVIEW_SINGLE_SOURCE');
    assert.ok(!JSON.stringify(data).includes('DEMO-B'));
    assert.ok(audit.some(e=>e.factoryId==='DEMO-B'&&!e.allowed&&e.reason==='INACTIVE_GRANT'));
  });
});
test('no grants is a successful empty review, not an error or safety conclusion',async()=>{
  let scenario='baseline';
  await withServer(()=>run(scenario),async base=>{
    await get(base);scenario='no-grants';const empty=await get(base);
    assert.deepEqual(metrics(empty),[0,0,0,0]);
    assert.deepEqual(empty.factories,[]);assert.deepEqual(empty.imports,[]);
    assert.deepEqual(empty.plan.interventions,[]);assert.deepEqual(empty.traceDemo.reviews,[]);
    assert.deepEqual(empty.plan.dataActions,['OBTAIN_MISSING_EVIDENCE']);
    assert.equal(empty.plan.safetyConclusion,'NOT_ASSESSED');
  });
});
test('trace permission is separate from risk permission in real HTTP result',async()=>{
  const audit=[];
  await withServer(()=>run('trace-restricted',e=>audit.push(e)),async base=>{
    const data=await get(base);assert.deepEqual(metrics(data),[5,5,1,2]);
    assert.ok(data.factories.some(f=>f.factoryId==='DEMO-A'));
    assert.ok(!data.traceDemo.reviews.some(r=>r.factoryId==='DEMO-A'));
    assert.ok(audit.some(e=>e.factoryId==='DEMO-A'&&e.scope==='trace-review'&&!e.allowed));
  });
});
test('unknown or contradictory state and data actions remain rejected by the boundary',async()=>{
  const normal=await run('baseline'),empty=await run('no-grants');
  const bad=[];
  const a=structuredClone(normal);a.plan.interventions[0].signalState='SAFE';a.plan.interventions[0].evidence.state='SAFE';bad.push(a);
  const b=structuredClone(normal);b.plan.interventions[0].evidence.hasDistinctCandidatePair=false;bad.push(b);
  const c=structuredClone(empty);c.plan.dataActions=[];bad.push(c);
  const d=structuredClone(empty);d.plan.dataActions.push('RELEASE_PRODUCT');bad.push(d);
  const e=structuredClone(empty);e.plan.dataActions.push('OBTAIN_MISSING_EVIDENCE');bad.push(e);
  for(const invalid of bad)assert.throws(()=>globalThis.FoodTraceConnectionModel.validateData(invalid));
});
test('shared-source state is admitted only as a consistent unconfirmed result',async()=>{
  const data=await run('baseline');const c=data.plan.interventions.find(x=>x.canonicalLotId==='DEMO-LOT-1');
  c.signalState='REVIEW_SHARED_SOURCE';c.evidence.state='REVIEW_SHARED_SOURCE';c.evidence.hasDistinctCandidatePair=false;c.evidence.distinctDetectedLabIds=1;data.metrics.collectiveCandidateCases=0;
  assert.doesNotThrow(()=>globalThis.FoodTraceConnectionModel.validateData(data));
  c.evidence.hasDistinctCandidatePair=true;assert.throws(()=>globalThis.FoodTraceConnectionModel.validateData(data));
});
test('fixed scenario selector rejects arbitrary identity and HTTP cannot select a scenario',async()=>{
  assert.equal(isDemoScenario('DEMO-OTHER'),false);await assert.rejects(run('DEMO-OTHER'));
  let calls=0;
  await withServer(()=>{calls++;return run('baseline');},async base=>{
    const r=await fetch(base+'/api/demo/refresh?scenario=no-grants',{headers});assert.equal(r.status,404);assert.equal(calls,0);
  });
});
test('audit failure after successful request returns generic failure, not prior data',async()=>{
  let fail=false;
  await withServer(()=>run('baseline',()=>{if(fail)throw Error('private audit problem');}),async base=>{
    await get(base);fail=true;
    const res=await fetch(base+'/api/demo/refresh',{headers});assert.equal(res.status,503);
    assert.deepEqual(await res.json(),{error:'DEMO_UNAVAILABLE'});
  });
});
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
function harness(base){
  const root=new Element('html');
  for(const id of ['content','footer','subtitle','language','connection','connection-title','connection-status','refresh']){
    const e=new Element('div');e.id=id;root.append(e);
  }
  const flatten=e=>[e,...e.children.flatMap(flatten)];
  const byId=id=>flatten(root).find(e=>e.id===id);
  const cls=c=>flatten(root).filter(e=>e.className.split(' ').includes(c));
  const events={};
  const context=vm.createContext({
    document:{documentElement:root,createElement:t=>new Element(t),querySelector:s=>byId(s.slice(1)),getElementById:byId},
    console:{error(){}},location:{protocol:'http:',hostname:'127.0.0.1',port:'4178',pathname:'/'},
    fetch:(path,options)=>fetch(base+path,options),
    crypto:webcrypto,TextEncoder,TextDecoder,AbortController,setTimeout,clearTimeout,Event,
    addEventListener:(k,fn)=>events[k]=fn,dispatchEvent:e=>events[e.type]?.(e)
  });
  for(const n of ['model.js','dashboard.js','connection-model.js','connected.js']){
    vm.runInContext(readFileSync(new URL('../../pilot/federation-dashboard/'+n,import.meta.url),'utf8'),context);
  }
  return {root,byId,cls};
}
async function waitFor(predicate){
  for(let i=0;i<200;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}
  throw Error('UI did not reach expected state');
}
test('connected renderer replaces old results after grant revocation, displays empty reason, and recovers after failure',async()=>{
  let scenario='baseline',fail=false;
  await withServer(()=>run(scenario,()=>{if(fail)throw Error('audit failed');}),async base=>{
    const d=harness(base);const ready=()=>!d.byId('refresh').disabled;
    await waitFor(ready);assert.equal(d.cls('metric').length,6);assert.ok(d.byId('content').text.includes('DEMO-B'));
    d.byId('language').click();assert.equal(d.root.lang,'en');
    scenario='revoked-factory';d.byId('refresh').click();assert.equal(d.cls('metric').length,0);
    await waitFor(ready);assert.equal(d.cls('failure').length,0);assert.match(d.byId('content').text,/Single detecting source/);
    assert.ok(!d.byId('content').text.includes('DEMO-B'));
    scenario='no-grants';d.byId('refresh').click();await waitFor(ready);
    assert.equal(d.cls('metric').length,6);assert.equal(d.cls('case-btn').length,0);assert.equal(d.cls('batch').length,0);
    assert.match(d.byId('content').text,/No evidence available within the sharing scope/);assert.match(d.byId('content').text,/Obtain missing evidence/);
    assert.match(d.byId('content').text,/No conclusion about food safety/);
    d.byId('language').click();assert.match(d.byId('content').text,/لا توجد أدلة متاحة ضمن نطاق المشاركة/);
    fail=true;d.byId('refresh').click();await waitFor(ready);assert.equal(d.cls('metric').length,0);assert.equal(d.cls('failure').length,1);
    fail=false;scenario='baseline';d.byId('refresh').click();await waitFor(ready);assert.equal(d.cls('metric').length,6);assert.equal(d.cls('failure').length,0);
  });
});
