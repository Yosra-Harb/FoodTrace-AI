import { describe,it,expect } from 'vitest';
import { buildGovernedFederationDemo, fictionalGrants } from '../pilot/governedFederationDemo';
import type { DemoEvidenceOverrides } from '../pilot/federationDemo';
const run=(overrides:DemoEvidenceOverrides={}, grants=fictionalGrants())=>buildGovernedFederationDemo(grants,1000,()=>{},overrides);
describe('FP08 synthetic decision pipeline',()=>{
 it('recomputes evidence, risk and intervention after changed result',async()=>{
  const before=await run(); const after=await run({'DEMO-B':'NOT_DETECTED'});
  expect(before.metrics.collectiveCandidateCases).toBe(1);
  expect(after.metrics.collectiveCandidateCases).toBe(0);
  expect(after.imports.find(x=>x.factoryId==='DEMO-B')?.fileSha256).not.toBe(before.imports.find(x=>x.factoryId==='DEMO-B')?.fileSha256);
  expect(after.plan.interventions.find(x=>x.canonicalLotId==='DEMO-LOT-1')?.actions).toContain('REVIEW_MIXED_SAMPLING_RESULTS');
 });
 it('recomputes on revocation and excludes trace',async()=>{
  const grants=fictionalGrants(); grants[1].revokedAt=1000;
  const after=await run({},grants);
  expect(after.metrics.collectiveCandidateCases).toBe(0);
  expect(JSON.stringify(after)).not.toContain('DEMO-B');
 });
 it('returns no previous evidence when all permissions removed',async()=>{
  await run(); const after=await run({},[]);
  expect(after.metrics.acceptedEvidenceRows).toBe(0);
  expect(after.plan.interventions).toEqual([]);
  expect(after.traceDemo.reviews).toEqual([]);
 });
 it('fails closed when audit fails',async()=>{
  await expect(buildGovernedFederationDemo(fictionalGrants(),1000,()=>{throw Error('audit failure');})).rejects.toThrow('audit failure');
 });
});
