import { describe, expect, it } from 'vitest';
import { buildFederationTraceDemo } from '../pilot/federationTraceDemo';
import { buildFederationDemo } from '../pilot/federationDemo';

describe('FP05C synthetic end-to-end trace demo',()=>{
  it('preserves computed risk metrics and interventions',async()=>{
    const d=await buildFederationTraceDemo(), b=buildFederationDemo();
    expect(d.metrics).toEqual(b.metrics);
    expect(d.plan).toEqual(b.plan);
  });
  it('explicitly distinguishes fictional graph and operational limitations',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.mode).toBe('DEMONSTRATION');
    expect(d.traceDemo.source).toBe('COMPUTED_FROM_SYNTHETIC_TRACE_GRAPH');
    expect(d.unavailable).toEqual(buildFederationDemo().unavailable);
  });
  it('links two fictional factories to the shared lot case',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.traceDemo.reviews.filter(x=>x.canonicalLotId==='DEMO-LOT-1').map(x=>[x.factoryId,x.status,x.candidateBatches.length])).toEqual([['DEMO-A','RECORDED_LINKS',2],['DEMO-B','RECORDED_LINKS',1]]);
  });
  it('counts active distribution records only',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.traceDemo.reviews.flatMap(x=>x.candidateBatches).map(x=>x.activeDistributionCount)).toEqual([1,1,1,1]);
  });
  it('preserves partial links without claiming completeness',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.traceDemo.reviews.find(x=>x.factoryId==='DEMO-C')).toMatchObject({status:'PARTIAL_LINKS',candidateBatches:[{batchId:'DEMO-C-BATCH-1'}]});
  });
  it('separates missing mapping from unavailable graph',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.traceDemo.reviews.find(x=>x.factoryId==='DEMO-D')).toMatchObject({status:'TRACE_UNAVAILABLE',candidateBatches:[]});
    expect(d.traceDemo.reviews.find(x=>x.factoryId==='DEMO-E')).toMatchObject({status:'MAPPING_REQUIRED',candidateBatches:[]});
  });
  it('does not assert exposure or safety',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.traceDemo.safetyConclusion).toBe('NOT_ASSESSED');
    expect(d.traceDemo.reviews.every(x=>x.exposure==='NOT_VERIFIED'&&x.safetyConclusion==='NOT_ASSESSED')).toBe(true);
  });
  it('derives trace metrics and keeps records factory-local',async()=>{
    const d=await buildFederationTraceDemo();
    expect(d.traceDemo.metrics).toEqual({reviewCount:5,recordedLinkReviews:2,partialLinkReviews:1,unavailableReviews:1,mappingRequiredReviews:1,candidateBatchCount:4});
    expect(d.traceDemo.reviews.every(x=>x.candidateBatches.every(b=>b.batchId.startsWith(x.factoryId+'-')))).toBe(true);
  });
});
