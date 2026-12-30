import { describe, it, expect } from 'vitest';
import { decidePilotSharing, type Grant, type Request } from '../services/pilotSharingGovernance';
const g: Grant = {id:'G1',factoryId:'DEMO-A',federationId:'DEMO-FED',purpose:'food-safety-review',scopes:['risk-evidence'],startsAt:10,expiresAt:20,revokedAt:null};
const r: Request = {factoryId:'DEMO-A',federationId:'DEMO-FED',purpose:'food-safety-review',scope:'risk-evidence'};
describe('FP07A synthetic sharing policy',()=>{
 it('allows active exact grant',()=>expect(decidePilotSharing([g],r,10).allowed).toBe(true));
 it('denies absent consent',()=>expect(decidePilotSharing([],r,15).allowed).toBe(false));
 it('denies another factory',()=>expect(decidePilotSharing([g],{...r,factoryId:'DEMO-B'},15).allowed).toBe(false));
 it('denies another federation',()=>expect(decidePilotSharing([g],{...r,federationId:'OTHER'},15).allowed).toBe(false));
 it('denies other purpose',()=>expect(decidePilotSharing([g],{...r,purpose:'marketing'},15).allowed).toBe(false));
 it('denies other scope',()=>expect(decidePilotSharing([g],{...r,scope:'trace-review'},15).allowed).toBe(false));
 it('denies expired',()=>expect(decidePilotSharing([g],r,20).allowed).toBe(false));
 it('denies future',()=>expect(decidePilotSharing([g],r,9).allowed).toBe(false));
 it('denies revoked',()=>expect(decidePilotSharing([{...g,revokedAt:12}],r,15).allowed).toBe(false));
 it('denies ambiguous',()=>expect(decidePilotSharing([g,{...g,id:'G2'}],r,15).allowed).toBe(false));
 it('denies duplicate IDs',()=>expect(decidePilotSharing([g,g],r,15).allowed).toBe(false));
 it('denies invalid time',()=>expect(decidePilotSharing([g],r,NaN).allowed).toBe(false));
 it('denies invalid grant interval',()=>expect(decidePilotSharing([{...g,expiresAt:10}],r,15).allowed).toBe(false));
});
