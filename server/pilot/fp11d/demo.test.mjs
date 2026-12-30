import test from 'node:test';
import assert from 'node:assert/strict';
import {buildScenario} from './scenario.mjs';
import {createDemoServer} from './demo_server.mjs';
import {readFileSync} from 'node:fs';
const first=x=>x[0]?.ids;
test('copies change ranking without replacing original risk or intervention',async()=>{
 const r=await buildScenario('copied');
 assert.deepEqual(first(r.referenceRanks),['SESAME-A']);assert.deepEqual(first(r.adjustedRanks),['SESAME-B']);
 assert.deepEqual(r.ranking.map(x=>x.count),[3,2,2]);assert.equal(r.metrics.observedRootGroups,3);
 assert.deepEqual(r.legacyRisk.signals.map(x=>x.state),['REVIEW_SHARED_SOURCE','REVIEW_COLLECTIVE_CANDIDATE']);
 assert.deepEqual(r.legacyPlan.interventions.map(x=>x.signalState),r.legacyRisk.signals.map(x=>x.state));
 assert.ok(r.legacyPlan.interventions.every(x=>x.reviewPriority==='PROMPT_REVIEW'));assert.equal(r.safety,'NOT_ASSESSED');
});
test('equal singleton weights preserve reference ranks',async()=>{
 const r=await buildScenario('independent');assert.deepEqual(r.referenceRanks.map(x=>x.ids),r.adjustedRanks.map(x=>x.ids));assert.equal(r.metrics.observedRootGroups,5);
});
test('no-detection is insufficient evidence, no source ranking and no safety conclusion',async()=>{
 const r=await buildScenario('no-detection');assert.equal(r.rankingStatus,'INSUFFICIENT_EVIDENCE');assert.equal(r.adjustedRanks.length,0);assert.ok(r.ranking.every(x=>x.groupScore===null));assert.ok(r.legacyPlan.interventions.every(x=>x.reviewPriority==='EVIDENCE_COMPLETION'));assert.equal(r.safety,'NOT_ASSESSED');
});
test('revoked authorization removes record before import and trace and output',async()=>{
 const r=await buildScenario('restricted');assert.equal(r.metrics.authorizedImports,4);assert.equal(r.metrics.recordedLinks,6);const serialized=JSON.stringify(r);assert.doesNotMatch(serialized,/DEMO-C|BATCH-3|REPORT-3/);
});
test('unknown scenario rejected',async()=>{await assert.rejects(buildScenario('live'),/INVALID_SCENARIO/);});
test('ranking output deterministic, trace results preserve original safety status',async()=>{const a=await buildScenario('copied'),b=await buildScenario('copied');assert.deepEqual(a,b);assert.equal(a.legacyPlan.safetyConclusion,'NOT_ASSESSED');assert.equal(a.links.length,a.traceReviews.length);});
test('read-only local HTTP and real result',async()=>{
 const s=createDemoServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));try{
 const base='http://127.0.0.1:'+s.address().port,path='/api/scenario?mode=copied';
 const good=await fetch(base+path,{headers:{'X-FoodTrace-Demo':'FP11D'}});assert.equal(good.status,200);assert.deepEqual(await good.json(),await buildScenario('copied'));
 assert.equal((await fetch(base+path)).status,403);assert.equal((await fetch(base+path,{headers:{'X-FoodTrace-Demo':'FP11D',Origin:'https://example.com'}})).status,403);
 assert.equal((await fetch(base+path,{method:'POST'})).status,405);assert.equal((await fetch(base+'/api/scenario?mode=live',{headers:{'X-FoodTrace-Demo':'FP11D'}})).status,404);
 const page=await fetch(base+'/');assert.match(await page.text(),/FoodTrace AI/);assert.match(page.headers.get('content-security-policy'),/default-src 'none'/);assert.equal((await fetch(base+'/demo.js')).status,200);assert.equal((await fetch(base+'/demo.css')).status,200);
 }finally{s.closeAllConnections();await new Promise(r=>s.close(r));}
});
test('group and global reference code is loaded as separate modules',()=>{assert.match(readFileSync(new URL('scenario.mjs',import.meta.url),'utf8'),/import \{groupScore\}/);assert.match(readFileSync(new URL('scenario.mjs',import.meta.url),'utf8'),/import \{traceReference\}/);});
