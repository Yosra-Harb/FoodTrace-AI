/* FP06A: Offline presentation boundary. No transport, write or safety decision. */
(() => {
  'use strict';
  const states = ['REVIEW_COLLECTIVE_CANDIDATE','REVIEW_MIXED_RESULTS','REVIEW_SINGLE_SOURCE','REVIEW_SHARED_SOURCE','INSUFFICIENT_EVIDENCE'];
  const priorities = ['PROMPT_REVIEW','EVIDENCE_COMPLETION'];
  const traceStates = ['RECORDED_LINKS','PARTIAL_LINKS','TRACE_UNAVAILABLE','MAPPING_REQUIRED'];
  const actions = ['VERIFY_ORIGINAL_LAB_REPORT','CHECK_ACTUAL_LOT_EXPOSURE','ASSESS_INDEPENDENCE',
    'PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST','REVIEW_MIXED_SAMPLING_RESULTS','OBTAIN_MISSING_EVIDENCE'];
  const require = (condition, detail) => { if (!condition) throw new Error('Invalid synthetic snapshot: ' + detail); };
  const list = (value, label) => { require(Array.isArray(value), label); return value; };
  const count = (value, label) => { require(Number.isSafeInteger(value) && value >= 0, label); return value; };
  const id = (value, label) => { require(typeof value === 'string' && /^DEMO-[A-Z0-9-]{1,64}$/.test(value), label); return value; };
  const sum = (values) => values.reduce((acc,n) => acc + n, 0);
  const unique = (values, label) => require(new Set(values).size === values.length, label);
  const oneOf = (value, options, label) => require(options.includes(value), label);
  const eq = (left,right,label) => require(left === right,label);

  function validate(snapshot) {
    require(snapshot && typeof snapshot === 'object', 'root');
    eq(snapshot.schemaVersion,'FP05C-v1','schema version');
    eq(snapshot.mode,'DEMONSTRATION','mode');
    eq(snapshot.dataLabel,'DEMONSTRATION DATA — NOT LIVE OPERATIONAL DATA','label');
    eq(snapshot.source,'COMPUTED_FROM_SYNTHETIC_CSV','source');
    eq(snapshot.plan?.version,'FP04A-v1','plan version');
    eq(snapshot.plan?.status,'REVIEW_ONLY','review only');
    eq(snapshot.plan?.safetyConclusion,'NOT_ASSESSED','plan safety');
    const unavailable = {
      affectedProductionBatches:'NOT_CONNECTED', actualExposure:'NOT_VERIFIED',
      factoryRiskSeverity:'NOT_ASSESSED', interventionImpact:'NOT_MEASURED',
      liveApi:'NOT_CONNECTED', sharingAuthorization:'NOT_IMPLEMENTED'
    };
    for (const [key,value] of Object.entries(unavailable)) eq(snapshot.unavailable?.[key],value,key);
    eq(snapshot.traceDemo?.source,'COMPUTED_FROM_SYNTHETIC_TRACE_GRAPH','trace source');
    eq(snapshot.traceDemo?.scope,'FICTIONAL_FACTORY_RECORDS_ONLY','trace scope');
    eq(snapshot.traceDemo?.safetyConclusion,'NOT_ASSESSED','trace safety');
    const factories = list(snapshot.factories,'factories');
    const ids = factories.map(f => id(f.factoryId,'factory id'));
    unique(ids,'duplicate factories');
    for (const f of factories) oneOf(f.sector,['TAHINI','BAKERY','DAIRY','PACKAGED','JUICE'],'sector');
    const imports = list(snapshot.imports,'imports');
    unique(imports.map(i => i.factoryId),'duplicate import factory');
    eq(imports.length,factories.length,'factory import coverage');
    for (const i of imports) {
      require(ids.includes(i.factoryId),'import factory');
      count(i.acceptedRows,'accepted rows'); count(i.duplicateRows,'duplicate rows');
      require(typeof i.fileSha256 === 'string' && /^[a-f0-9]{64}$/.test(i.fileSha256),'import digest');
    }
    const cases = list(snapshot.plan.interventions,'interventions');
    unique(cases.map(c=>JSON.stringify([c.canonicalLotId,c.canonicalAssayId])),'duplicate case');
    for (const c of cases) {
      id(c.canonicalLotId,'case lot'); id(c.canonicalAssayId,'assay');
      oneOf(c.signalState,states,'signal'); oneOf(c.reviewPriority,priorities,'priority');
      eq(c.status,'PROPOSED_FOR_HUMAN_REVIEW','intervention status');
      const e = c.evidence;
      require(e && typeof e === 'object','evidence');
      eq(e.canonicalLotId,c.canonicalLotId,'evidence lot');
      eq(e.canonicalAssayId,c.canonicalAssayId,'evidence assay');
      eq(e.state,c.signalState,'evidence signal');
      eq(e.trust,'UNVERIFIED_IMPORT_ONLY','trust');
      for (const k of ['records','detectedRecords','notDetectedRecords','inconclusiveRecords',
        'reportingFactoryCount','detectingFactoryCount','distinctDetectedLabIds','distinctDetectedReportKeys','distinctDetectedSampleIds'])
        count(e[k],k);
      eq(e.records,e.detectedRecords+e.notDetectedRecords+e.inconclusiveRecords,'evidence count');
      require(e.detectingFactoryCount<=e.reportingFactoryCount && e.reportingFactoryCount<=factories.length,'factory counts');
      require(typeof e.hasDistinctCandidatePair === 'boolean','independence candidate');
      // Validate consistency of the versioned engine contract; do not infer safety.
      require(e.detectingFactoryCount<=e.detectedRecords && e.reportingFactoryCount<=e.records,'evidence factory counts');
      require((e.detectedRecords===0)===(e.detectingFactoryCount===0),'detection/factory mismatch');
      require(!e.hasDistinctCandidatePair || (e.detectingFactoryCount>=2 && e.distinctDetectedLabIds>=2 && e.distinctDetectedReportKeys>=2 && e.distinctDetectedSampleIds>=2),'candidate pair counts');
      const expectedState=e.detectedRecords===0?'INSUFFICIENT_EVIDENCE':e.notDetectedRecords>0?'REVIEW_MIXED_RESULTS':e.detectingFactoryCount===1?'REVIEW_SINGLE_SOURCE':e.hasDistinctCandidatePair?'REVIEW_COLLECTIVE_CANDIDATE':'REVIEW_SHARED_SOURCE';
      eq(c.signalState,expectedState,'signal and evidence');
      eq(c.reviewPriority,e.detectedRecords>0?'PROMPT_REVIEW':'EVIDENCE_COMPLETION','review priority and evidence');
      eq(e.recommendedAction,expectedState==='INSUFFICIENT_EVIDENCE'?'OBTAIN_MORE_EVIDENCE':expectedState==='REVIEW_MIXED_RESULTS'?'REVIEW_MIXED_RESULTS_AND_PLAN_TESTING':'VERIFY_LAB_REPORTS_AND_EXPOSURE','recommended action and evidence');
      const a = list(c.actions,'actions');
      require(a.length>0,'empty actions'); unique(a,'duplicate action');
      a.forEach(v=>oneOf(v,actions,'action'));
    }
    const unresolved=count(snapshot.plan.unresolvedMappingCount,'unresolved evidence mapping');
    count(snapshot.plan.duplicateRecords,'duplicate evidence records');
    const dataActions=list(snapshot.plan.dataActions,'data actions');
    const expectedActions=[];
    if(unresolved>0)expectedActions.push('VERIFY_IDENTITY_MAPPING');
    if(cases.length===0||unresolved>0)expectedActions.push('OBTAIN_MISSING_EVIDENCE');
    require(dataActions.length===expectedActions.length && dataActions.every((a,i)=>a===expectedActions[i]),'data actions and evidence');
    const reviews = list(snapshot.traceDemo.reviews,'trace reviews');
    unique(reviews.map(r => JSON.stringify([r.factoryId,r.canonicalLotId])),'duplicate trace review');
    for (const r of reviews) {
      require(ids.includes(r.factoryId),'trace factory');
      require(cases.some(c=>c.canonicalLotId===r.canonicalLotId),'trace lot');
      oneOf(r.status,traceStates,'trace status');
      eq(r.exposure,'NOT_VERIFIED','exposure');
      eq(r.safetyConclusion,'NOT_ASSESSED','batch safety');
      const batches=list(r.candidateBatches,'candidate batches');
      unique(batches.map(b=>b.batchId),'duplicate batch in review');
      if (['TRACE_UNAVAILABLE','MAPPING_REQUIRED'].includes(r.status)) eq(batches.length,0,'unavailable links');
      for (const b of batches) {
        id(b.batchId,'batch'); id(b.productId,'product');
        require(b.batchId.startsWith(r.factoryId+'-BATCH-') && b.productId.startsWith(r.factoryId+'-PRODUCT-'),'cross-factory demo identifier');
        count(b.activeDistributionCount,'distribution count');
      }
    }
    const computed = {
      participatingFactories:factories.length,
      acceptedEvidenceRows:sum(imports.map(i=>i.acceptedRows)),
      duplicateImportRows:sum(imports.map(i=>i.duplicateRows)),
      reviewCases:cases.length,
      promptReviewCases:cases.filter(c=>c.reviewPriority==='PROMPT_REVIEW').length,
      collectiveCandidateCases:cases.filter(c=>c.signalState==='REVIEW_COLLECTIVE_CANDIDATE').length,
      unresolvedMappingCount:unresolved
    };
    for (const [key,value] of Object.entries(computed)) eq(snapshot.metrics?.[key],value,'metric '+key);
    const traceMetrics={
      reviewCount:reviews.length,
      recordedLinkReviews:reviews.filter(r=>r.status==='RECORDED_LINKS').length,
      partialLinkReviews:reviews.filter(r=>r.status==='PARTIAL_LINKS').length,
      unavailableReviews:reviews.filter(r=>r.status==='TRACE_UNAVAILABLE').length,
      mappingRequiredReviews:reviews.filter(r=>r.status==='MAPPING_REQUIRED').length,
      candidateBatchCount:sum(reviews.map(r=>r.candidateBatches.length))
    };
    for (const [key,value] of Object.entries(traceMetrics)) eq(snapshot.traceDemo.metrics?.[key],value,'trace metric '+key);
    return {snapshot,metrics:computed,traceMetrics};
  }

  function filterCases(model,priority) {
    oneOf(priority,['ALL',...priorities],'filter');
    return model.snapshot.plan.interventions.filter(c=>priority==='ALL'||c.reviewPriority===priority);
  }
  function traceForCase(model,lotId,assayId) {
    require(model.snapshot.plan.interventions.some(c=>c.canonicalLotId===lotId&&c.canonicalAssayId===assayId),'unknown case');
    return model.snapshot.traceDemo.reviews.filter(r=>r.canonicalLotId===lotId);
  }
  globalThis.FoodTraceDemoModel=Object.freeze({validate,filterCases,traceForCase});
})();
