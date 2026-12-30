/** Internal tenant-local projection. No route, authorization grant, safety decision or write. */
export interface PilotTraceLink {
  readonly tenantId: string;
  readonly canonicalLotId: string;
  readonly materialLotId: string;
  readonly mappingReference: string;
}
export interface PilotTraceGraph {
  readonly materialLot: {readonly tenantId:string;readonly id:string};
  readonly affectedBatches: readonly {
    readonly batch:{readonly tenantId:string;readonly id:string;readonly productId:string};
    readonly consumptions:readonly {readonly tenantId:string;readonly batchId:string;readonly materialLotId:string;readonly lifecycleState:string}[];
    readonly distributions:readonly {readonly tenantId:string;readonly batchId:string;readonly id:string;readonly lifecycleState:string}[];
  }[];
  readonly hasMissingLinks:boolean;
}
export type PilotTraceReader = (tenantId:string, materialLotId:string)=>Promise<PilotTraceGraph>;
export type PilotTraceReview = {
  readonly status:'MAPPING_REQUIRED'|'TRACE_UNAVAILABLE'|'PARTIAL_LINKS'|'RECORDED_LINKS';
  readonly candidateBatches:readonly {readonly batchId:string;readonly productId:string;readonly activeDistributionCount:number}[];
  readonly exposure:'NOT_VERIFIED'; readonly safetyConclusion:'NOT_ASSESSED';
};
const ID=/^[A-Za-z0-9_-]{2,64}$/;
const valid=(s:unknown):s is string=>typeof s==='string'&&ID.test(s);
const result=(status:PilotTraceReview['status'],candidateBatches:PilotTraceReview['candidateBatches']=[]):PilotTraceReview=>({status,candidateBatches,exposure:'NOT_VERIFIED',safetyConclusion:'NOT_ASSESSED'});
/** Caller MUST authorize tenant and supply a reviewed mapping from trusted storage, never directly from a request.
 * Only projects recorded direct consumption links. No negative safety inference, recursive propagation or cross-tenant access.
 * The production reader can wrap TraceabilityQueryService.getForwardTraceability within a consistent read transaction.
 */
export async function projectPilotTraceReview(authorizedTenantId:string, canonicalLotId:string, mapping:PilotTraceLink|null, read:PilotTraceReader):Promise<PilotTraceReview>{
  if(!valid(authorizedTenantId)||!valid(canonicalLotId)||!mapping||mapping.tenantId!==authorizedTenantId||mapping.canonicalLotId!==canonicalLotId||!valid(mapping.materialLotId)||!valid(mapping.mappingReference)) return result('MAPPING_REQUIRED');
  try {
    const g=await read(authorizedTenantId,mapping.materialLotId);
    if(g.materialLot.tenantId!==authorizedTenantId||g.materialLot.id!==mapping.materialLotId||typeof g.hasMissingLinks!=='boolean') return result('TRACE_UNAVAILABLE');
    const seen=new Set<string>();
    const rows: {batchId:string;productId:string;activeDistributionCount:number}[]=[];
    let partial=g.hasMissingLinks;
    for(const node of g.affectedBatches){
      const b=node.batch;
      if(b.tenantId!==authorizedTenantId||!valid(b.id)||!valid(b.productId)||seen.has(b.id)) return result('TRACE_UNAVAILABLE');
      seen.add(b.id);
      if(node.consumptions.some(c=>c.tenantId!==authorizedTenantId||c.batchId!==b.id||c.materialLotId!==mapping.materialLotId||c.lifecycleState!=='active')) return result('TRACE_UNAVAILABLE');
      if(node.distributions.some(d=>d.tenantId!==authorizedTenantId||d.batchId!==b.id||!valid(d.id)||!['active','voided','superseded'].includes(d.lifecycleState))) return result('TRACE_UNAVAILABLE');
      if(new Set(node.distributions.map(d=>d.id)).size!==node.distributions.length) return result('TRACE_UNAVAILABLE');
      if(node.consumptions.length===0){partial=true;continue;}
      rows.push({batchId:b.id,productId:b.productId,activeDistributionCount:node.distributions.filter(d=>d.lifecycleState==='active').length});
    }
    rows.sort((a,b)=>a.batchId<b.batchId?-1:a.batchId>b.batchId?1:0);
    return result(partial||rows.length===0?'PARTIAL_LINKS':'RECORDED_LINKS',rows);
  } catch { return result('TRACE_UNAVAILABLE'); }
}
