import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createHash } from 'node:crypto';
import { createFederationDemoHttp } from './federationDemoHttp.mjs';
import '../../pilot/federation-dashboard/snapshot.js';

const fixture=()=>structuredClone(globalThis.FoodTraceSnapshot);
const headers={'X-FoodTrace-Demo':'FP06B'};
async function withServer(builder,body,timeout=5000){
  const server=createFederationDemoHttp(builder,timeout);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {await body('http://127.0.0.1:'+server.address().port);}
  finally {server.closeAllConnections();await new Promise(r=>server.close(r));}
}
const refresh=(base,h=headers)=>fetch(base+'/api/demo/refresh',{headers:h});
test('serves connected page and only explicitly allowlisted assets',async()=>{
  await withServer(fixture,async base=>{
    const page=await fetch(base+'/');assert.equal(page.status,200);
    assert.match(await page.text(),/connected\.js/);
    for(const path of ['/dashboard.css','/connected.css','/model.js','/dashboard.js','/connection-model.js','/connected.js']){
      const r=await fetch(base+path);assert.equal(r.status,200,path);assert.ok((await r.text()).length);
    }
    for(const path of ['/snapshot.js','/provenance.js','/server/index.ts','/.env','/unknown','/api/demo/refresh?tenant=DEMO-A','/%2e%2e/.env']){
      assert.equal((await fetch(base+path,{headers})).status,404,path);
    }
  });
});
test('each request computes again and returns exact synthetic data and digest',async()=>{
  let calls=0;await withServer(()=>{calls++;return fixture();},async base=>{
    for(let i=0;i<2;i++){
      const r=await refresh(base);assert.equal(r.status,200);
      const e=await r.json();assert.deepEqual(e.data,fixture());assert.equal(e.schemaVersion,'FP06B-v1');
      assert.equal(e.source,'COMPUTED_ON_REQUEST');assert.equal(e.mode,'DEMONSTRATION');
      assert.equal(new Date(e.generatedAt).toISOString(),e.generatedAt);
      assert.equal(e.dataSha256,createHash('sha256').update(JSON.stringify(e.data)).digest('hex'));
    }assert.equal(calls,2);
  });
});
test('sends no-store and restrictive browser headers without CORS',async()=>{
  await withServer(fixture,async base=>{
    for(const path of ['/','/api/demo/refresh','/missing']){
      const r=await fetch(base+path,{headers});
      assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('x-content-type-options'),'nosniff');
      assert.equal(r.headers.get('x-frame-options'),'DENY');assert.equal(r.headers.get('access-control-allow-origin'),null);
      assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    }
  });
});
test('requires explicit API header',async()=>{
  let calls=0;await withServer(()=>{calls++;return fixture();},async base=>{
    assert.equal((await refresh(base,{})).status,403);assert.equal(calls,0);
  });
});
test('rejects cross-origin and cross-site requests without executing engine',async()=>{
  let calls=0;await withServer(()=>{calls++;return fixture();},async base=>{
    for(const extra of [{Origin:'https://example.com'},{Origin:'null'},{'Sec-Fetch-Site':'cross-site'},{'Sec-Fetch-Site':'same-site'}]){
      assert.equal((await refresh(base,{...headers,...extra})).status,403);
    }assert.equal(calls,0);
  });
});
test('rejects untrusted Host even with valid demo header',async()=>{
  let calls=0;await withServer(()=>{calls++;return fixture();},async base=>{
    const code=await new Promise((resolve,reject)=>{
      const req=request(base+'/api/demo/refresh',{headers:{...headers,Host:'attacker.example'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();
    });
    assert.equal(code,403);assert.equal(calls,0);
  });
});
test('rejects POST, OPTIONS and HEAD',async()=>{
  let calls=0;await withServer(()=>{calls++;return fixture();},async base=>{
    for(const method of ['POST','OPTIONS','HEAD'])assert.equal((await fetch(base+'/api/demo/refresh',{method,headers})).status,405);
    assert.equal(calls,0);
  });
});
test('rejects request bodies without invoking engine',async()=>{
  let calls=0;await withServer(()=>{calls++;return fixture();},async base=>{
    const code=await new Promise((resolve,reject)=>{
      const req=request(base+'/api/demo/refresh',{method:'GET',headers:{...headers,'Content-Length':'1'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end('x');
    });
    assert.equal(code,400);assert.equal(calls,0);
  });
});
test('engine exceptions return generic 503 without previous data or details',async()=>{
  let calls=0;await withServer(()=>{if(++calls===1)return fixture();throw Error('private detail');},async base=>{
    assert.equal((await refresh(base)).status,200);const r=await refresh(base);assert.equal(r.status,503);
    assert.deepEqual(await r.json(),{error:'DEMO_UNAVAILABLE'});
  });
});
test('invalid operational or inconsistent result is rejected',async()=>{
  await withServer(()=>{const v=fixture();v.mode='LIVE';return v;},async base=>assert.equal((await refresh(base)).status,503));
  await withServer(()=>{const v=fixture();v.metrics.promptReviewCases=99;return v;},async base=>assert.equal((await refresh(base)).status,503));
});
test('rejects unexpected payload fields rather than exposing them',async()=>{
  await withServer(()=>({...fixture(),extra:'unexpected'}),async base=>{
    const r=await refresh(base);assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'DEMO_UNAVAILABLE'});
  });
});
test('concurrent computation is rejected instead of starting another',async()=>{
  let calls=0,release,start;
  const started=new Promise(r=>{start=r;});
  await withServer(()=>{calls++;start();return new Promise(r=>{release=r;});},async base=>{
    const first=refresh(base);await started;
    const busy=await refresh(base);assert.equal(busy.status,503);assert.deepEqual(await busy.json(),{error:'DEMO_BUSY'});
    release(fixture());assert.equal((await first).status,200);assert.equal(calls,1);
  });
});
test('timeout does not unlock until actual operation settles; next request works',async()=>{
  let calls=0,release;
  await withServer(()=>{if(++calls>1)return fixture();return new Promise(r=>{release=r;});},async base=>{
    const first=await refresh(base);assert.equal(first.status,503);assert.deepEqual(await first.json(),{error:'DEMO_UNAVAILABLE'});
    const busy=await refresh(base);assert.deepEqual(await busy.json(),{error:'DEMO_BUSY'});assert.equal(calls,1);
    release(fixture());await new Promise(r=>setImmediate(r));
    assert.equal((await refresh(base)).status,200);assert.equal(calls,2);
  },25);
});
test('rejects oversized valid-shape synthetic DTO',async()=>{
  await withServer(()=>{
    const d=fixture(),source=d.plan.interventions[0];
    for(let i=0;i<400;i++){
      const c=structuredClone(source);c.canonicalAssayId='DEMO-LARGE-'+i;c.evidence.canonicalAssayId=c.canonicalAssayId;d.plan.interventions.push(c);
    }
    d.metrics.reviewCases+=400;d.metrics.collectiveCandidateCases+=400;d.metrics.promptReviewCases+=400;
    globalThis.FoodTraceConnectionModel.validateData(d);
    assert.ok(Buffer.byteLength(JSON.stringify(d))>262144);
    return d;
  },async base=>assert.equal((await refresh(base)).status,503));
});
