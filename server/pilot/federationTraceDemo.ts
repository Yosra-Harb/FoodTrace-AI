import { buildFederationDemo, type DemoEvidenceOverrides } from './federationDemo';
import { projectPilotTraceReview, type PilotTraceGraph, type PilotTraceLink } from '../services/pilotTraceReview';

// Fictional, in-memory graph inputs. Never use this provider for live data.
const fixtures = [
  { factoryId:'DEMO-A', canonicalLotId:'DEMO-LOT-1', localLotId:'DEMO-LOCAL-A', batchCount:2, partial:false },
  { factoryId:'DEMO-B', canonicalLotId:'DEMO-LOT-1', localLotId:'DEMO-LOCAL-B', batchCount:1, partial:false },
  { factoryId:'DEMO-C', canonicalLotId:'DEMO-LOT-2', localLotId:'DEMO-LOCAL-C', batchCount:1, partial:true },
  { factoryId:'DEMO-D', canonicalLotId:'DEMO-LOT-2', localLotId:'DEMO-LOCAL-D', batchCount:0, partial:false },
  { factoryId:'DEMO-E', canonicalLotId:'DEMO-LOT-3', localLotId:null, batchCount:0, partial:false },
] as const;

export async function buildFederationTraceDemo(allowRisk: (factoryId: string) => boolean = () => true, allowTrace: (factoryId: string) => boolean = () => true, overrides: DemoEvidenceOverrides = {}) {
  const base = buildFederationDemo(allowRisk, overrides);
  const selected = fixtures.filter(f => base.factories.some(x => x.factoryId === f.factoryId) && allowTrace(f.factoryId));
  const reviews = await Promise.all(selected.map(async f => {
    if (!base.factories.some(x => x.factoryId === f.factoryId) ||
        !base.plan.interventions.some(x => x.canonicalLotId === f.canonicalLotId)) {
      throw new Error('Synthetic trace fixture does not match demo');
    }
    const mapping: PilotTraceLink | null = f.localLotId === null ? null : {
      tenantId:f.factoryId, canonicalLotId:f.canonicalLotId,
      materialLotId:f.localLotId, mappingReference:'DEMO-REVIEWED-MAPPING',
    };
    const review = await projectPilotTraceReview(f.factoryId, f.canonicalLotId, mapping, async (tenantId, lotId) => {
      if (tenantId !== f.factoryId || lotId !== f.localLotId || f.factoryId === 'DEMO-D') {
        throw new Error('Synthetic trace source unavailable');
      }
      const graph: PilotTraceGraph = {
        materialLot:{tenantId,id:lotId},
        hasMissingLinks:f.partial,
        affectedBatches:Array.from({length:f.batchCount},(_,i)=>{
          const batchId = `${tenantId}-BATCH-${i+1}`;
          return {
            batch:{tenantId,id:batchId,productId:`${tenantId}-PRODUCT-${i+1}`},
            consumptions:[{tenantId,batchId,materialLotId:lotId,lifecycleState:'active'}],
            distributions:[
              {tenantId,batchId,id:`${batchId}-DIST-1`,lifecycleState:'active'},
              {tenantId,batchId,id:`${batchId}-DIST-2`,lifecycleState:'voided'},
            ],
          };
        }),
      };
      return graph;
    });
    return {factoryId:f.factoryId,canonicalLotId:f.canonicalLotId,...review};
  }));
  return {
    ...base,
    schemaVersion:'FP05C-v1' as const,
    traceDemo:{
      source:'COMPUTED_FROM_SYNTHETIC_TRACE_GRAPH' as const,
      scope:'FICTIONAL_FACTORY_RECORDS_ONLY' as const,
      reviews,
      metrics:{
        reviewCount:reviews.length,
        recordedLinkReviews:reviews.filter(x=>x.status==='RECORDED_LINKS').length,
        partialLinkReviews:reviews.filter(x=>x.status==='PARTIAL_LINKS').length,
        unavailableReviews:reviews.filter(x=>x.status==='TRACE_UNAVAILABLE').length,
        mappingRequiredReviews:reviews.filter(x=>x.status==='MAPPING_REQUIRED').length,
        candidateBatchCount:reviews.reduce((n,x)=>n+x.candidateBatches.length,0),
      },
      safetyConclusion:'NOT_ASSESSED' as const,
    },
    // Retain the original operational limitations; traceDemo is a synthetic projection only.
    unavailable:base.unavailable,
  };
}
