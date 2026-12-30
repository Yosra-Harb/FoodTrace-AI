import type { readPostgresFederationReview } from './postgresFederationReview';

type Review = Awaited<ReturnType<typeof readPostgresFederationReview>>;
// Explicit display allowlist: only fictional review fields. No SQL, raw evidence, credentials,
// schema identifiers, lab identifiers, grant IDs, or real operational data.
export function projectPostgresDashboard(r: Review) {
  if (r.mode !== 'SYNTHETIC_POSTGRES_TEST_ONLY' || r.plan.status !== 'REVIEW_ONLY' ||
      r.actualExposure !== 'NOT_VERIFIED' || r.factoryRiskSeverity !== 'NOT_ASSESSED' ||
      r.interventionImpact !== 'NOT_MEASURED' || r.safetyConclusion !== 'NOT_ASSESSED') throw Error('Invalid source review');
  return {
    schemaVersion:'FP10A-G2-v1',
    mode:'SYNTHETIC_POSTGRES_TEST_ONLY',
    source:'POSTGRESQL_FICTIONAL_RECORDS',
    factories:[...r.participatingFactories],
    metrics:{ factories:r.participatingFactories.length, evidence:r.metrics.acceptedEvidenceRows,
      cases:r.plan.interventions.length, collective:r.metrics.collectiveCandidateCases,
      batches:r.metrics.candidateBatchCount, distributions:r.reviews.reduce((n,x)=>n+x.candidateBatches.reduce((m,b)=>m+b.activeDistributionCount,0),0) },
    cases:r.plan.interventions.map(x=>({lot:x.canonicalLotId,assay:x.canonicalAssayId,state:x.signalState,priority:x.reviewPriority,
      detected:x.evidence.detectedRecords,notDetected:x.evidence.notDetectedRecords,inconclusive:x.evidence.inconclusiveRecords,actions:[...x.actions]})),
    dataActions:[...r.plan.dataActions],
    trace:r.reviews.map(x=>({factory:x.factoryId,lot:x.canonicalLotId,assay:x.canonicalAssayId,status:x.status,
      batches:x.candidateBatches.map(b=>({id:b.batchId,product:b.productId,distributions:b.activeDistributionCount}))})),
    limits:{exposure:'NOT_VERIFIED',severity:'NOT_ASSESSED',impact:'NOT_MEASURED',safety:'NOT_ASSESSED',sharing:'FICTIONAL_GRANTS_ONLY'}
  };
}
