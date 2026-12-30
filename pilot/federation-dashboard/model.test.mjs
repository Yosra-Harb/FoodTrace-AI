import test from 'node:test';
import assert from 'node:assert/strict';
import './model.js';
import './snapshot.js';

const {validate,filterCases,traceForCase}=globalThis.FoodTraceDemoModel;
const fixture=()=>structuredClone(globalThis.FoodTraceSnapshot);
test('computes the verified risk metrics and all trace metrics',()=>{
  const m=validate(fixture());
  assert.deepEqual(m.metrics,{participatingFactories:5,acceptedEvidenceRows:5,duplicateImportRows:1,reviewCases:3,promptReviewCases:2,collectiveCandidateCases:1,unresolvedMappingCount:0});
  assert.deepEqual(m.traceMetrics,{reviewCount:5,recordedLinkReviews:2,partialLinkReviews:1,unavailableReviews:1,mappingRequiredReviews:1,candidateBatchCount:4});
});
test('priority filter selects two prompt and one evidence completion case',()=>{
  const m=validate(fixture());
  assert.equal(filterCases(m,'ALL').length,3);
  assert.equal(filterCases(m,'PROMPT_REVIEW').length,2);
  assert.equal(filterCases(m,'EVIDENCE_COMPLETION').length,1);
  assert.throws(()=>filterCases(m,'SAFETY_RELEASE'));
});
test('lot trace retains recorded, partial, unavailable and mapping-required states',()=>{
  const m=validate(fixture());
  assert.deepEqual(traceForCase(m,'DEMO-LOT-1','DEMO-ASSAY').map(r=>r.candidateBatches.length),[2,1]);
  assert.deepEqual(traceForCase(m,'DEMO-LOT-2','DEMO-ASSAY').map(r=>r.status),['PARTIAL_LINKS','TRACE_UNAVAILABLE']);
  assert.equal(traceForCase(m,'DEMO-LOT-3','DEMO-ASSAY')[0].status,'MAPPING_REQUIRED');
  assert.throws(()=>traceForCase(m,'DEMO-LOT-1','DEMO-UNKNOWN'));
});
test('rejects live mode or unrecognized schema',()=>{
  for(const [k,v] of [['mode','LIVE'],['schemaVersion','FP06B-v1'],['dataLabel','LIVE']]){
    const s=fixture();s[k]=v;assert.throws(()=>validate(s));
  }
});
test('rejects claims of safety, sharing permission or verified exposure',()=>{
  let s=fixture();s.plan.safetyConclusion='SAFE';assert.throws(()=>validate(s));
  s=fixture();s.unavailable.sharingAuthorization='IMPLEMENTED';assert.throws(()=>validate(s));
  s=fixture();s.traceDemo.reviews[0].exposure='VERIFIED';assert.throws(()=>validate(s));
  s=fixture();s.plan.interventions[0].status='APPROVED';assert.throws(()=>validate(s));
});
test('rejects metrics tampering',()=>{
  let s=fixture();s.metrics.promptReviewCases=99;assert.throws(()=>validate(s));
  s=fixture();s.traceDemo.metrics.candidateBatchCount=0;assert.throws(()=>validate(s));
});
test('rejects cross-factory identifiers and unknown factories',()=>{
  let s=fixture();s.traceDemo.reviews[0].candidateBatches[0].batchId='DEMO-B-BATCH-1';assert.throws(()=>validate(s));
  s=fixture();s.traceDemo.reviews[0].factoryId='DEMO-OTHER';assert.throws(()=>validate(s));
});
test('rejects a batch attached to unavailable trace',()=>{
  const s=fixture();s.traceDemo.reviews[0].status='TRACE_UNAVAILABLE';assert.throws(()=>validate(s));
});
test('rejects inconsistent evidence counts and unknown proposed actions',()=>{
  let s=fixture();s.plan.interventions[0].evidence.detectedRecords=9;assert.throws(()=>validate(s));
  s=fixture();s.plan.interventions[0].actions.push('RELEASE_PRODUCT');assert.throws(()=>validate(s));
});
test('rejects duplicates and malformed import digests',()=>{
  let s=fixture();s.imports.push(s.imports[0]);assert.throws(()=>validate(s));
  s=fixture();s.imports[0].fileSha256='123';assert.throws(()=>validate(s));
});
test('does not conflate evidence mapping and trace mapping gaps',()=>{
  const m=validate(fixture());
  assert.equal(m.metrics.unresolvedMappingCount,0);
  assert.equal(m.traceMetrics.mappingRequiredReviews,1);
});
test('filters and trace queries do not change snapshot',()=>{
  const s=fixture(),before=structuredClone(s),m=validate(s);
  filterCases(m,'PROMPT_REVIEW');
  traceForCase(m,'DEMO-LOT-1','DEMO-ASSAY');
  assert.deepEqual(s,before);
});
