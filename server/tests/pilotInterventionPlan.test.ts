import { describe,it,expect } from 'vitest';
import { PILOT_EVIDENCE_COLUMNS,previewPilotEvidenceCsv,type PilotEvidenceRow } from '../services/pilotEvidenceImport';
import type { PilotIdentityMapping } from '../services/pilotCollectiveRisk';
import { planPilotInterventions } from '../services/pilotInterventionPlan';
const fields=['ERP1','REC1','SUP1','SESAME','LOT1','SAMPLE1','LAB1','REPORT1','SALMONELLA','METHOD1','2026-12-01T08:00:00Z','2026-12-02T08:00:00Z','DETECTED'];
function row(factoryId='A',changes:Record<number,string>={}):PilotEvidenceRow {
 const csv=PILOT_EVIDENCE_COLUMNS.join(',')+'\n'+fields.map((v,i)=>changes[i]??v).join(',');
 const r=previewPilotEvidenceCsv(new TextEncoder().encode(csv),factoryId);
 if(r.status!=='VALIDATED_PREVIEW')throw Error('invalid fixture');return r.rows[0];
}
function mapping(r:PilotEvidenceRow,lot='CANONLOT1'):PilotIdentityMapping {
 return {factoryId:r.factoryId,supplierId:r.supplierId,materialId:r.materialId,supplierLotId:r.supplierLotId,testCode:r.testCode,methodCode:r.methodCode,canonicalLotId:lot,canonicalAssayId:'ASSAY1'};
}
const a=row(),b=row('B',{5:'S2',6:'L2',7:'R2'}),neg=row('C',{12:'NOT_DETECTED'});
function plan(rows:readonly PilotEvidenceRow[],maps:readonly PilotIdentityMapping[]=rows.map(r=>mapping(r))) {
 const r=planPilotInterventions(rows,maps);if(r.status!=='REVIEW_ONLY')throw Error('unexpected rejection');return r;
}
describe('FP04A internal intervention review planning',()=>{
 it('empty data never establishes safety',()=>expect(plan([])).toMatchObject({interventions:[],dataActions:['OBTAIN_MISSING_EVIDENCE'],safetyConclusion:'NOT_ASSESSED'}));
 it('single detection warrants prompt review',()=>expect(plan([a]).interventions[0]).toMatchObject({reviewPriority:'PROMPT_REVIEW',status:'PROPOSED_FOR_HUMAN_REVIEW',signalState:'REVIEW_SINGLE_SOURCE'}));
 it('collective candidate requires original reports, exposure and independence verification',()=>expect(plan([a,b]).interventions[0].actions).toEqual(['VERIFY_ORIGINAL_LAB_REPORT','CHECK_ACTUAL_LOT_EXPOSURE','ASSESS_INDEPENDENCE','PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST']));
 it('mixed results never downgrade a detection to evidence completion',()=>expect(plan([a,neg]).interventions[0]).toMatchObject({reviewPriority:'PROMPT_REVIEW',signalState:'REVIEW_MIXED_RESULTS',actions:expect.arrayContaining(['REVIEW_MIXED_SAMPLING_RESULTS'])}));
 it('shared source still requires prompt review and independence assessment',()=>expect(plan([a,row('B')]).interventions[0]).toMatchObject({signalState:'REVIEW_SHARED_SOURCE',reviewPriority:'PROMPT_REVIEW',actions:expect.arrayContaining(['ASSESS_INDEPENDENCE'])}));
 it('negative results produce evidence completion not a release decision',()=>expect(plan([neg])).toMatchObject({safetyConclusion:'NOT_ASSESSED',interventions:[{reviewPriority:'EVIDENCE_COMPLETION',actions:['OBTAIN_MISSING_EVIDENCE','PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST']}]}));
 it('unmapped positive evidence prompts mapping review and is never silently treated as safe',()=>expect(plan([a],[])).toMatchObject({unresolvedMappingCount:1,dataActions:['VERIFY_IDENTITY_MAPPING','OBTAIN_MISSING_EVIDENCE'],interventions:[],safetyConclusion:'NOT_ASSESSED'}));
 it('unmapped data is reported even with other mapped signals',()=>expect(plan([a,b],[mapping(a)])).toMatchObject({unresolvedMappingCount:1,dataActions:['VERIFY_IDENTITY_MAPPING','OBTAIN_MISSING_EVIDENCE'],interventions:[{reviewPriority:'PROMPT_REVIEW'}]}));
 it('prompt reviews precede evidence completion regardless of canonical ordering',()=>expect(plan([a,neg],[mapping(a,'Z'),mapping(neg,'A')]).interventions.map(x=>x.canonicalLotId)).toEqual(['Z','A']));
 it('duplicate imports do not multiply interventions',()=>expect(plan([a,a])).toMatchObject({duplicateRecords:1,interventions:[{evidence:{records:1}}]}));
 it('rejects ambiguous identity without generating recommendations',()=>expect(planPilotInterventions([a],[mapping(a),mapping(a,'OTHER')])).toEqual({status:'REJECTED',reason:'AMBIGUOUS_MAPPING',interventions:[]}));
 it('rejects tampered input rather than accepting a client assessment',()=>expect(planPilotInterventions([{...a,outcome:'NOT_DETECTED'}],[mapping(a)])).toMatchObject({status:'REJECTED',reason:'INVALID_INPUT',interventions:[]}));
 it('is deterministic and carries evidence for explanation',()=>{const r=plan([a,b]);expect(r).toEqual(plan([b,a]));expect(r.interventions[0].evidence).toMatchObject({trust:'UNVERIFIED_IMPORT_ONLY',detectingFactoryCount:2});});
});
