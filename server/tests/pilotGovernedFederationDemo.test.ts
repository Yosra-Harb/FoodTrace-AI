import { describe,it,expect } from 'vitest';
import { buildGovernedFederationDemo, fictionalGrants, type PilotAudit } from '../pilot/governedFederationDemo';
import { buildFederationTraceDemo } from '../pilot/federationTraceDemo';
import type { Grant } from '../services/pilotSharingGovernance';
const now=1000;
async function run(grants:Grant[]) { const audit:PilotAudit[]=[]; const data=await buildGovernedFederationDemo(grants,now,e=>audit.push(e)); return {data,audit}; }
describe('FP07A-R1 synthetic governance integration',()=>{
 it('preserves full authorized demo',async()=>{const r=await run(fictionalGrants());expect(r.data).toEqual(await buildFederationTraceDemo());expect(r.audit).toHaveLength(10);expect(r.audit.every(e=>e.allowed)).toBe(true);});
 it('excludes revoked factory before risk and trace',async()=>{const g=fictionalGrants();g[1].revokedAt=now;const r=await run(g);expect(JSON.stringify(r.data)).not.toContain('DEMO-B');expect(r.data.metrics.collectiveCandidateCases).toBe(0);expect(r.data.metrics.acceptedEvidenceRows).toBe(4);expect(r.audit.find(e=>e.factoryId==='DEMO-B')).toMatchObject({allowed:false,reason:'INACTIVE_GRANT'});});
 it('separates trace scope',async()=>{const g=fictionalGrants();g[0].scopes=['risk-evidence'];const r=await run(g);expect(r.data.metrics.collectiveCandidateCases).toBe(1);expect(r.data.traceDemo.reviews.some(x=>x.factoryId==='DEMO-A')).toBe(false);expect(r.audit.find(e=>e.factoryId==='DEMO-A'&&e.scope==='trace-review')?.allowed).toBe(false);});
 it('denies all absent grants',async()=>{const r=await run([]);expect(r.data.factories).toEqual([]);expect(r.data.plan.interventions).toEqual([]);expect(r.data.traceDemo.reviews).toEqual([]);expect(r.audit).toHaveLength(5);expect(r.audit.every(e=>!e.allowed)).toBe(true);});
 it('excludes expired grant',async()=>{const g=fictionalGrants();g[0].expiresAt=now;expect((await run(g)).data.factories.some(x=>x.factoryId==='DEMO-A')).toBe(false);});
 it('excludes wrong federation',async()=>{const g=fictionalGrants();g[0].federationId='OTHER';expect((await run(g)).data.factories.some(x=>x.factoryId==='DEMO-A')).toBe(false);});
 it('does not publish if audit callback fails',async()=>{await expect(buildGovernedFederationDemo(fictionalGrants(),now,()=>{throw Error('audit failed');})).rejects.toThrow('audit failed');});
});
