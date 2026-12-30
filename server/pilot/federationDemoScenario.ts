import { buildGovernedFederationDemo, fictionalGrants, type PilotAudit } from './governedFederationDemo';
import type { DemoEvidenceOverrides } from './federationDemo';

/** CLI/test-only fixed fictional scenarios. Never bind this to real tenant input. */
export const DEMO_SCENARIOS = ['baseline','mixed-result','revoked-factory','no-grants','trace-restricted'] as const;
export type DemoScenario = typeof DEMO_SCENARIOS[number];
export function isDemoScenario(value: unknown): value is DemoScenario {
  return typeof value === 'string' && (DEMO_SCENARIOS as readonly string[]).includes(value);
}
export async function buildDemoScenario(scenario: DemoScenario, now: number, audit: (event: PilotAudit) => void) {
  if (!isDemoScenario(scenario)) throw new Error('Unknown synthetic demonstration scenario');
  const grants = scenario === 'no-grants' ? [] : fictionalGrants();
  let overrides: DemoEvidenceOverrides = {};
  if (scenario === 'mixed-result') overrides = {'DEMO-B':'NOT_DETECTED'};
  if (scenario === 'revoked-factory') {
    const grant = grants.find(g => g.factoryId === 'DEMO-B');
    if (!grant) throw new Error('Synthetic scenario fixture missing');
    grant.revokedAt = now;
  }
  if (scenario === 'trace-restricted') {
    const grant = grants.find(g => g.factoryId === 'DEMO-A');
    if (!grant) throw new Error('Synthetic scenario fixture missing');
    grant.scopes = ['risk-evidence'];
  }
  return buildGovernedFederationDemo(grants, now, audit, overrides);
}
