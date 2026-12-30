import type { DemoEvidenceOverrides } from './federationDemo';
import { buildFederationTraceDemo } from './federationTraceDemo';
import { decidePilotSharing, type Grant, type Scope } from '../services/pilotSharingGovernance';
export type PilotAudit = Readonly<{factoryId:string; scope:Scope; allowed:boolean; reason:string; at:number; grantId?:string}>;
// Fixed fictional identity and purpose. Never accept grants or identity from HTTP input.
export async function buildGovernedFederationDemo(grants: readonly Grant[], now: number, audit: (event:PilotAudit)=>void, overrides: DemoEvidenceOverrides = {}) {
  const check = (factoryId:string, scope:Scope) => {
    const decision = decidePilotSharing(grants, {factoryId, federationId:'DEMO-FEDERATION', purpose:'food-safety-review', scope}, now);
    audit(Object.freeze({factoryId,scope,allowed:decision.allowed,reason:decision.reason,at:now,...(decision.allowed?{grantId:decision.grantId}:{})}));
    return decision.allowed;
  };
  // Risk authorization precedes import, mapping, analysis and output. Trace is separately scoped.
  return buildFederationTraceDemo(id=>check(id,'risk-evidence'),id=>check(id,'trace-review'),overrides);
}
export function fictionalGrants(): Grant[] {
  return ['A','B','C','D','E'].map(letter=>({id:'DEMO-GRANT-'+letter,factoryId:'DEMO-'+letter,federationId:'DEMO-FEDERATION',purpose:'food-safety-review',scopes:['risk-evidence','trace-review'],startsAt:0,expiresAt:4102444800000,revokedAt:null}));
}
