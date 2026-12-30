import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createPostgresDashboardHttp } from './postgresDashboardHttp.mjs';
const digest=s=>createHash('sha256').update(s,'utf8').digest('hex');
const data=()=>({
  schemaVersion:'FP10A-G2-v1',mode:'SYNTHETIC_POSTGRES_TEST_ONLY',source:'POSTGRESQL_FICTIONAL_RECORDS',
  factories:['DEMO-A','DEMO-B'],metrics:{factories:2,evidence:2,cases:1,collective:1,batches:2,distributions:2},
  cases:[{lot:'CANON-LOT',assay:'CANON-ASSAY',state:'REVIEW_COLLECTIVE_CANDIDATE',priority:'PROMPT_REVIEW',detected:2,notDetected:0,inconclusive:0,actions:['VERIFY_ORIGINAL_LAB_REPORT']}],dataActions:[],
  trace:['A','B'].map(x=>({factory:'DEMO-'+x,lot:'CANON-LOT',assay:'CANON-ASSAY',status:'RECORDED_LINKS',batches:[{id:'BATCH-'+x,product:'PRODUCT-1',distributions:1}]})),
  limits:{exposure:'NOT_VERIFIED',severity:'NOT_ASSESSED',impact:'NOT_MEASURED',safety:'NOT_ASSESSED',sharing:'FICTIONAL_GRANTS_ONLY'}
});
const envelope=(d=data())=>({schemaVersion:'FP10A-G2-envelope-v1',source:'FRESH_POSTGRESQL_REVIEW',generatedAt:'2026-12-18T12:00:00.000Z',dataSha256:digest(JSON.stringify(d)),data:d});
const path='/api/postgres-demo/refresh', headers={'X-FoodTrace-Demo':'FP10A-G2'};
async function serve(build,fn,timeout=5000){
  const s=createPostgresDashboardHttp(build,timeout);
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
  try{await fn('http://127.0.0.1:'+s.address().port);}finally{s.closeAllConnections();await new Promise(r=>s.close(r));}
}
test('fresh requests and explicit source, digest, headers; only allowlisted assets',async()=>{
  let calls=0;await serve(()=>{calls++;return data();},async base=>{
    for(let x=0;x<2;x++){const res=await fetch(base+path,{headers});assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);const e=await res.json();assert.equal(e.dataSha256,digest(JSON.stringify(e.data)));assert.equal(e.source,'FRESH_POSTGRESQL_REVIEW');}
    assert.equal(calls,2);assert.match(await (await fetch(base+'/')).text(),/postgres-dashboard.js/);
    assert.equal((await fetch(base+'/snapshot.js')).status,404);
  });
});
test('rejects missing header, hostile origin, arbitrary query and write methods before computation',async()=>{
  let calls=0;await serve(()=>{calls++;return data();},async base=>{
    assert.equal((await fetch(base+path)).status,403);
    assert.equal((await fetch(base+path,{headers:{...headers,Origin:'https://example.com'}})).status,403);
    assert.equal((await fetch(base+path+'?tenant=DEMO-C',{headers})).status,404);
    assert.equal((await fetch(base+path,{method:'POST',headers})).status,405);
    assert.equal(calls,0);
  });
});
test('strict validator rejects forbidden fields, cross-tenant links and inconsistent counts',()=>{
  const v=globalThis.FoodTracePostgresModel.validate;
  for(const change of [d=>d.rawEvidence='private',d=>d.trace[0].batches[0].id='BATCH-C',d=>d.metrics.collective=0,d=>d.limits.safety='SAFE']){
    const d=data();change(d);assert.throws(()=>v(d));
  }
  assert.doesNotThrow(()=>v(data()));
});
test('failure returns generic 503 without previous result or sensitive details',async()=>{
  let calls=0;await serve(()=>{if(++calls===1)return data();throw Error('private sql URI');},async base=>{
    assert.equal((await fetch(base+path,{headers})).status,200);
    const failed=await fetch(base+path,{headers});assert.equal(failed.status,503);assert.deepEqual(await failed.json(),{error:'DEMO_UNAVAILABLE'});
  });
});
test('busy lock remains held even after timeout until underlying work settles',async()=>{
  let release;let calls=0;await serve(()=>++calls===1?new Promise(r=>{release=r;}):data(),async base=>{
    const a=await fetch(base+path,{headers});assert.equal(a.status,503);assert.deepEqual(await a.json(),{error:'DEMO_UNAVAILABLE'});
    const b=await fetch(base+path,{headers});assert.deepEqual(await b.json(),{error:'DEMO_BUSY'});assert.equal(calls,1);
    release(data());await new Promise(r=>setTimeout(r,10));assert.equal((await fetch(base+path,{headers})).status,200);
  },100);
});
class El{constructor(){this.children=[];this.handlers={};this.textContent='';this.className='';}append(...a){this.children.push(...a);}replaceChildren(...a){this.children=a;}addEventListener(k,f){this.handlers[k]=f;}get text(){return this.textContent+this.children.map(x=>x.text).join(' ');}}
function harness(fetchImpl,port='4179'){
  const ids=Object.fromEntries(['subtitle','heading','description','warning','source','status','language','refresh','results'].map(id=>[id,new El()]));
  const root={lang:'ar',dir:'rtl'};const calls=[];
  const ctx=vm.createContext({document:{documentElement:root,getElementById:id=>ids[id],createElement:()=>new El()},location:{protocol:'http:',hostname:'127.0.0.1',port,pathname:'/'},crypto:webcrypto,TextEncoder,TextDecoder,AbortController,setTimeout,clearTimeout,fetch:(url,opts)=>{calls.push([url,opts]);return fetchImpl();}});
  for(const file of ['postgres-model.js','postgres-dashboard.js'])vm.runInContext(readFileSync(new URL('../../pilot/federation-dashboard/'+file,import.meta.url),'utf8'),ctx);
  return {ids,root,calls};
}
const response=e=>new Response(JSON.stringify(e),{headers:{'content-type':'application/json'}});
async function ready(h){for(let i=0;i<200;i++){if(!h.ids.refresh.disabled)return;await new Promise(r=>setTimeout(r,5));}throw Error('UI wait timeout');}
test('DOM renders computed metrics and trace, bilingual limits, and explicit source',async()=>{
  const h=harness(async()=>response(envelope()));await ready(h);
  assert.match(h.ids.results.text,/BATCH-A/);assert.match(h.ids.status.text,/تم الحساب/);
  h.ids.language.handlers.click();assert.equal(h.root.dir,'ltr');assert.match(h.ids.results.text,/Not assessed/);assert.match(h.ids.results.text,/Active distribution records/);
  assert.equal(h.calls[0][0],path);assert.equal(h.calls[0][1].credentials,'omit');
});
test('DOM clears prior results on refresh and rejects tampered result',async()=>{
  let calls=0,release;const h=harness(()=>++calls===1?Promise.resolve(response(envelope())):new Promise(r=>{release=r;}));await ready(h);
  assert.match(h.ids.results.text,/BATCH-A/);h.ids.refresh.handlers.click();assert.equal(h.ids.results.text,'');
  const corrupt=envelope();corrupt.dataSha256='0'.repeat(64);release(response(corrupt));await ready(h);
  assert.doesNotMatch(h.ids.results.text,/BATCH-A/);assert.match(h.ids.status.text,/تعذر/);
});
test('DOM refuses requests from wrong origin and empty valid result does not mean safety',async()=>{
  const wrong=harness(async()=>response(envelope()),'9999');assert.equal(wrong.calls.length,0);
  const d=data();d.factories=[];d.metrics={factories:0,evidence:0,cases:0,collective:0,batches:0,distributions:0};d.cases=[];d.trace=[];d.dataActions=['OBTAIN_MISSING_EVIDENCE'];
  const h=harness(async()=>response(envelope(d)));await ready(h);assert.match(h.ids.results.text,/لا يعني ذلك أن الغذاء آمن/);
});
