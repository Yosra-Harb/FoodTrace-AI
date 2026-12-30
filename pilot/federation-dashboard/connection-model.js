/* FP06B JSON envelope validation. A digest is an integrity check, not an authorization mechanism. */
(() => {
  'use strict';
  const assert=(ok)=>{if(!ok)throw new Error('Invalid synthetic response');};
  function keys(value,expected) {
    assert(value && typeof value==='object' && !Array.isArray(value));
    assert(Object.keys(value).sort().join(',')===expected.split(' ').sort().join(','));
  }
  function validateData(d) {
    globalThis.FoodTraceDemoModel.validate(d);
    // The fixed FP05C demonstration DTO contains no arbitrary extras or live records.
    keys(d,'schemaVersion mode dataLabel source factories imports metrics plan unavailable traceDemo');
    d.factories.forEach(f=>keys(f,'factoryId sector'));
    d.imports.forEach(i=>keys(i,'factoryId acceptedRows duplicateRows fileSha256'));
    keys(d.metrics,'participatingFactories acceptedEvidenceRows duplicateImportRows reviewCases promptReviewCases collectiveCandidateCases unresolvedMappingCount');
    keys(d.plan,'status version interventions unresolvedMappingCount duplicateRecords dataActions safetyConclusion');
    assert(Number.isSafeInteger(d.plan.duplicateRecords)&&d.plan.duplicateRecords>=0);
    // FP08-R1: the model verifies the exact data actions implied by empty/unresolved evidence.
    d.plan.interventions.forEach(c=>{
      keys(c,'canonicalLotId canonicalAssayId signalState reviewPriority actions evidence status');
      keys(c.evidence,'canonicalLotId canonicalAssayId state records detectedRecords notDetectedRecords inconclusiveRecords reportingFactoryCount detectingFactoryCount distinctDetectedLabIds distinctDetectedReportKeys distinctDetectedSampleIds hasDistinctCandidatePair trust recommendedAction');
      assert(['VERIFY_LAB_REPORTS_AND_EXPOSURE','REVIEW_MIXED_RESULTS_AND_PLAN_TESTING','OBTAIN_MORE_EVIDENCE'].includes(c.evidence.recommendedAction));
    });
    keys(d.unavailable,'affectedProductionBatches actualExposure factoryRiskSeverity interventionImpact liveApi sharingAuthorization');
    keys(d.traceDemo,'source scope reviews metrics safetyConclusion');
    keys(d.traceDemo.metrics,'reviewCount recordedLinkReviews partialLinkReviews unavailableReviews mappingRequiredReviews candidateBatchCount');
    d.traceDemo.reviews.forEach(r=>{
      keys(r,'factoryId canonicalLotId status candidateBatches exposure safetyConclusion');
      r.candidateBatches.forEach(b=>keys(b,'batchId productId activeDistributionCount'));
    });
    return d;
  }
  async function verify(envelope,digest) {
    assert(envelope && typeof envelope==='object' && !Array.isArray(envelope));
    assert(Object.keys(envelope).sort().join(',')==='data,dataSha256,generatedAt,mode,schemaVersion,source');
    assert(envelope.schemaVersion==='FP06B-v1'&&envelope.mode==='DEMONSTRATION'&&envelope.source==='COMPUTED_ON_REQUEST');
    assert(typeof envelope.generatedAt==='string'&&Number.isFinite(Date.parse(envelope.generatedAt))&&new Date(envelope.generatedAt).toISOString()===envelope.generatedAt);
    assert(typeof envelope.dataSha256==='string'&&/^[a-f0-9]{64}$/.test(envelope.dataSha256));
    validateData(envelope.data);
    assert(await digest(JSON.stringify(envelope.data))===envelope.dataSha256);
    return {data:envelope.data,provenance:{schemaVersion:envelope.schemaVersion,mode:envelope.mode,source:envelope.source,generatedAt:envelope.generatedAt,dataSha256:envelope.dataSha256}};
  }
  globalThis.FoodTraceConnectionModel=Object.freeze({verify,validateData});
})();
