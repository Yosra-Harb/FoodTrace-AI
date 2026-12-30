import {describe,expect,it} from 'vitest';
import {projectPilotTraceReview,type PilotTraceGraph,type PilotTraceLink} from '../services/pilotTraceReview';
const m:PilotTraceLink={tenantId:'TENANT-A',canonicalLotId:'CANONICAL-1',materialLotId:'LOT-A',mappingReference:'REVIEW-1'};
const graph=()=>({materialLot:{tenantId:'TENANT-A',id:'LOT-A'},hasMissingLinks:false,affectedBatches:[{batch:{tenantId:'TENANT-A',id:'BATCH-A',productId:'PRODUCT-A'},consumptions:[{tenantId:'TENANT-A',batchId:'BATCH-A',materialLotId:'LOT-A',lifecycleState:'active'}],distributions:[{tenantId:'TENANT-A',batchId:'BATCH-A',id:'DIST-A',lifecycleState:'active'},{tenantId:'TENANT-A',batchId:'BATCH-A',id:'DIST-B',lifecycleState:'voided'}]}]});
const run=(g:PilotTraceGraph)=>projectPilotTraceReview('TENANT-A','CANONICAL-1',m,async()=>g);
describe('FP05B tenant-local trace review',()=>{
  it('projects active recorded links without safety or exposure claim',async()=>expect(await run(graph())).toEqual({status:'RECORDED_LINKS',candidateBatches:[{batchId:'BATCH-A',productId:'PRODUCT-A',activeDistributionCount:1}],exposure:'NOT_VERIFIED',safetyConclusion:'NOT_ASSESSED'}));
  it('does not query without a mapping',async()=>{let called=false;expect((await projectPilotTraceReview('TENANT-A','CANONICAL-1',null,async()=>{called=true;return graph();})).status).toBe('MAPPING_REQUIRED');expect(called).toBe(false);});
  it('rejects mapping for another tenant',async()=>expect((await projectPilotTraceReview('TENANT-B','CANONICAL-1',m,async()=>{throw Error('must not read');})).status).toBe('MAPPING_REQUIRED'));
  it('rejects mismatched canonical lot',async()=>expect((await projectPilotTraceReview('TENANT-A','CANONICAL-2',m,async()=>{throw Error('must not read');})).status).toBe('MAPPING_REQUIRED'));
  it('rejects returned foreign lot',async()=>{const g=graph();g.materialLot.tenantId='TENANT-B';expect(await run(g)).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]});});
  it('rejects returned foreign batch',async()=>{const g=graph();g.affectedBatches[0].batch.tenantId='TENANT-B';expect(await run(g)).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]});});
  it('rejects unrelated consumption',async()=>{const g=graph();g.affectedBatches[0].consumptions[0].materialLotId='LOT-B';expect(await run(g)).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]});});
  it('rejects unrelated distribution',async()=>{const g=graph();g.affectedBatches[0].distributions[0].batchId='BATCH-B';expect(await run(g)).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]});});
  it('preserves missing link status',async()=>{const g=graph();g.hasMissingLinks=true;expect(await run(g)).toMatchObject({status:'PARTIAL_LINKS',candidateBatches:[{batchId:'BATCH-A'}]});});
  it('does not interpret empty graph as safe',async()=>expect(await run({...graph(),affectedBatches:[]})).toMatchObject({status:'PARTIAL_LINKS',candidateBatches:[],safetyConclusion:'NOT_ASSESSED'}));
  it('fails closed when reader fails',async()=>expect(await projectPilotTraceReview('TENANT-A','CANONICAL-1',m,async()=>{throw Error('private DB details');})).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]}));
  it('rejects duplicate batch rows',async()=>{const g=graph();g.affectedBatches.push(g.affectedBatches[0]);expect(await run(g)).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]});});
});
