import { describe, expect, it } from 'vitest';
import { buildFederationDemo } from '../pilot/federationDemo';

describe('FP05A synthetic end-to-end demo',()=>{
  it('labels every export as non-operational',()=>expect(buildFederationDemo()).toMatchObject({schemaVersion:'FP05A-v1',mode:'DEMONSTRATION',source:'COMPUTED_FROM_SYNTHETIC_CSV',dataLabel:'DEMONSTRATION DATA — NOT LIVE OPERATIONAL DATA'}));
  it('imports five distinct fictional factories',()=>{const r=buildFederationDemo();expect(new Set(r.factories.map(f=>f.factoryId)).size).toBe(5);expect(r.imports.every(i=>i.acceptedRows===1 && /^[a-f0-9]{64}$/.test(i.fileSha256))).toBe(true);});
  it('deduplicates repeated import evidence',()=>expect(buildFederationDemo().metrics).toMatchObject({acceptedEvidenceRows:5,duplicateImportRows:1}));
  it('detects one collective candidate without confirmation',()=>{const r=buildFederationDemo();expect(r.plan.interventions.find(i=>i.canonicalLotId==='DEMO-LOT-1')).toMatchObject({signalState:'REVIEW_COLLECTIVE_CANDIDATE',status:'PROPOSED_FOR_HUMAN_REVIEW',evidence:{detectedRecords:2,trust:'UNVERIFIED_IMPORT_ONLY'}});});
  it('preserves mixed results and prompts review',()=>expect(buildFederationDemo().plan.interventions.find(i=>i.canonicalLotId==='DEMO-LOT-2')).toMatchObject({signalState:'REVIEW_MIXED_RESULTS',reviewPriority:'PROMPT_REVIEW'}));
  it('preserves insufficient evidence without a safety conclusion',()=>{const r=buildFederationDemo();expect(r.plan.interventions.find(i=>i.canonicalLotId==='DEMO-LOT-3')).toMatchObject({signalState:'INSUFFICIENT_EVIDENCE',reviewPriority:'EVIDENCE_COMPLETION'});expect(r.plan.safetyConclusion).toBe('NOT_ASSESSED');});
  it('computes summary counts from the plan',()=>expect(buildFederationDemo().metrics).toEqual({participatingFactories:5,acceptedEvidenceRows:5,duplicateImportRows:1,reviewCases:3,promptReviewCases:2,collectiveCandidateCases:1,unresolvedMappingCount:0}));
  it('is deterministic and explicitly marks unconnected capabilities',()=>{const r=buildFederationDemo();expect(r).toEqual(buildFederationDemo());expect(r.unavailable).toMatchObject({affectedProductionBatches:'NOT_CONNECTED',actualExposure:'NOT_VERIFIED',interventionImpact:'NOT_MEASURED',sharingAuthorization:'NOT_IMPLEMENTED'});});
});
