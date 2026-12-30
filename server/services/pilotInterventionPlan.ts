import { analyzePilotCollectiveRisk, type PilotIdentityMapping, type PilotRiskSignal, type PilotRiskResult } from './pilotCollectiveRisk';
import type { PilotEvidenceRow } from './pilotEvidenceImport';

export type ReviewPriority = 'PROMPT_REVIEW' | 'EVIDENCE_COMPLETION';
export type InterventionAction = 'VERIFY_ORIGINAL_LAB_REPORT' | 'CHECK_ACTUAL_LOT_EXPOSURE' | 'ASSESS_INDEPENDENCE' | 'REVIEW_MIXED_SAMPLING_RESULTS' | 'PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST' | 'OBTAIN_MISSING_EVIDENCE' | 'VERIFY_IDENTITY_MAPPING';
export interface PilotIntervention {
  readonly canonicalLotId: string;
  readonly canonicalAssayId: string;
  readonly signalState: PilotRiskSignal['state'];
  readonly reviewPriority: ReviewPriority;
  readonly actions: readonly InterventionAction[];
  readonly evidence: PilotRiskSignal;
  readonly status: 'PROPOSED_FOR_HUMAN_REVIEW';
}
export type PilotInterventionPlan =
  | {readonly status:'REJECTED'; readonly reason: Extract<PilotRiskResult,{status:'REJECTED'}>['reason']; readonly interventions:readonly []}
  | {readonly status:'REVIEW_ONLY'; readonly version:'FP04A-v1'; readonly interventions:readonly PilotIntervention[]; readonly unresolvedMappingCount:number; readonly duplicateRecords:number; readonly dataActions:readonly InterventionAction[]; readonly safetyConclusion:'NOT_ASSESSED'};

function propose(s: PilotRiskSignal): PilotIntervention {
  const actions: InterventionAction[] = [];
  // Every detection warrants prompt review, regardless of corroboration.
  // This is workflow triage, not hazard severity, a deadline, or clinical risk scoring.
  if(s.detectedRecords > 0) {
    actions.push('VERIFY_ORIGINAL_LAB_REPORT','CHECK_ACTUAL_LOT_EXPOSURE');
    if(s.detectingFactoryCount > 1) actions.push('ASSESS_INDEPENDENCE');
    if(s.state === 'REVIEW_MIXED_RESULTS') actions.push('REVIEW_MIXED_SAMPLING_RESULTS');
    actions.push('PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST');
  } else {
    actions.push('OBTAIN_MISSING_EVIDENCE','PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST');
  }
  return {canonicalLotId:s.canonicalLotId,canonicalAssayId:s.canonicalAssayId,signalState:s.state,reviewPriority:s.detectedRecords>0?'PROMPT_REVIEW':'EVIDENCE_COMPLETION',actions,evidence:s,status:'PROPOSED_FOR_HUMAN_REVIEW'};
}
/** Internal pilot only. Caller must authorize all rows and review mappings. Does not grant access,
 * verify exposure, determine actual risk/severity, prescribe tests, notify, hold, release, or recall.
 * Recomputes analysis from validated preview rows rather than accepting client-generated signals.
 * The result contains internal identifiers/counts and must not be shared without a disclosure policy.
 */
export function planPilotInterventions(rows: readonly PilotEvidenceRow[], mappings: readonly PilotIdentityMapping[]): PilotInterventionPlan {
  const analysis=analyzePilotCollectiveRisk(rows,mappings);
  if(analysis.status==='REJECTED') return {status:'REJECTED',reason:analysis.reason,interventions:[]};
  const interventions=analysis.signals.map(propose);
  // Stable sort preserves upstream canonical key order among equally prioritized reviews.
  interventions.sort((a,b)=>Number(b.reviewPriority==='PROMPT_REVIEW')-Number(a.reviewPriority==='PROMPT_REVIEW'));
  const dataActions: InterventionAction[]=[];
  if(analysis.excludedUnmappedRecords>0) dataActions.push('VERIFY_IDENTITY_MAPPING');
  if(analysis.signals.length===0 || analysis.excludedUnmappedRecords>0) dataActions.push('OBTAIN_MISSING_EVIDENCE');
  return {status:'REVIEW_ONLY',version:'FP04A-v1',interventions,unresolvedMappingCount:analysis.excludedUnmappedRecords,duplicateRecords:analysis.duplicateRecords,dataActions,safetyConclusion:'NOT_ASSESSED'};
}
