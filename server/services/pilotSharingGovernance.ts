// Synthetic pilot only. Inputs must originate from trusted server-side fixtures.
// Not authentication, durable consent storage, or authorization for live data.
export type Scope = 'risk-evidence' | 'trace-review';
export interface Grant {
  id: string; factoryId: string; federationId: string;
  purpose: 'food-safety-review'; scopes: readonly Scope[];
  startsAt: number; expiresAt: number; revokedAt: number | null;
}
export interface Request {
  factoryId: string; federationId: string; purpose: string; scope: Scope;
}
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(v);
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const scope = (v: unknown): v is Scope => v === 'risk-evidence' || v === 'trace-review';
export function decidePilotSharing(grants: readonly Grant[], request: Request, now: number) {
  const deny = (reason: string) => ({ allowed: false as const, reason });
  if (!time(now) || !request || !id(request.factoryId) || !id(request.federationId) || request.purpose !== 'food-safety-review' || !scope(request.scope) || !Array.isArray(grants) || grants.length > 5000) return deny('INVALID_INPUT');
  const seen = new Set<string>();
  for (const g of grants) {
    if (!g || !id(g.id) || seen.has(g.id) || !id(g.factoryId) || !id(g.federationId) || g.purpose !== 'food-safety-review' || !Array.isArray(g.scopes) || !g.scopes.length || !g.scopes.every(scope) || !time(g.startsAt) || !time(g.expiresAt) || g.startsAt >= g.expiresAt || !(g.revokedAt === null || time(g.revokedAt))) return deny('INVALID_GRANT');
    seen.add(g.id);
  }
  const matches = grants.filter(g => g.factoryId === request.factoryId && g.federationId === request.federationId && g.purpose === request.purpose && g.scopes.includes(request.scope));
  if (matches.length !== 1) return deny('NO_UNAMBIGUOUS_GRANT');
  const g = matches[0];
  if (g.revokedAt !== null || now < g.startsAt || now >= g.expiresAt) return deny('INACTIVE_GRANT');
  return { allowed: true as const, reason: 'ACTIVE_GRANT', grantId: g.id };
}
