import { describe,it,expect } from 'vitest';
import { PILOT_EVIDENCE_COLUMNS,previewPilotEvidenceCsv,type PilotEvidenceRow } from '../services/pilotEvidenceImport';
import { analyzePilotCollectiveRisk,type PilotIdentityMapping } from '../services/pilotCollectiveRisk';
const fields=['ERP1','REC1','SUP1','SESAME','LOT1','SAMPLE1','LAB1','REPORT1','SALMONELLA','METHOD1','2026-12-01T08:00:00Z','2026-12-02T08:00:00Z','DETECTED'];
function row(factoryId='A',changes:Record<number,string>={}):PilotEvidenceRow {
 const csv=PILOT_EVIDENCE_COLUMNS.join(',')+'\n'+fields.map((v,i)=>changes[i]??v).join(',');
 const r=previewPilotEvidenceCsv(new TextEncoder().encode(csv),factoryId);
 if(r.status!=='VALIDATED_PREVIEW')throw Error('invalid fixture');return r.rows[0];
}
function mapping(r:PilotEvidenceRow,lot='CANONLOT1',assay='ASSAY1'):PilotIdentityMapping {
 return {factoryId:r.factoryId,supplierId:r.supplierId,materialId:r.materialId,supplierLotId:r.supplierLotId,testCode:r.testCode,methodCode:r.methodCode,canonicalLotId:lot,canonicalAssayId:assay};
}
const a=row(), b=row('B',{5:'SAMPLE2',6:'LAB2',7:'REPORT2'});
function review(rows:readonly PilotEvidenceRow[],maps:readonly PilotIdentityMapping[]=rows.map(r=>mapping(r))) {
 const r=analyzePilotCollectiveRisk(rows,maps);if(r.status!=='REVIEW_ONLY')throw Error('unexpected rejection');return r;
}
describe('FP03A internal collective risk triage',()=>{
 it('never confirms safety for an empty input',()=>expect(review([]).signals).toEqual([]));
 it('returns single-source review for a detected record',()=>expect(review([a]).signals[0]).toMatchObject({state:'REVIEW_SINGLE_SOURCE',trust:'UNVERIFIED_IMPORT_ONLY',detectedRecords:1}));
 it('detects a collective candidate using explicitly mapped lot and assay and distinct identifiers',()=>expect(review([a,b]).signals[0]).toMatchObject({state:'REVIEW_COLLECTIVE_CANDIDATE',hasDistinctCandidatePair:true,detectingFactoryCount:2,trust:'UNVERIFIED_IMPORT_ONLY'}));
 it('does not assume identical local identifiers imply shared identity',()=>expect(review([a,b],[mapping(a)]).excludedUnmappedRecords).toBe(1));
 it('does not merge distinct canonical lots',()=>expect(review([a,b],[mapping(a),mapping(b,'CANONLOT2')]).signals.map(s=>s.state)).toEqual(['REVIEW_SINGLE_SOURCE','REVIEW_SINGLE_SOURCE']));
 it('does not merge distinct canonical assays',()=>expect(review([a,b],[mapping(a),mapping(b,'CANONLOT1','ASSAY2')]).signals).toHaveLength(2));
 it('rejects ambiguous local mappings',()=>expect(analyzePilotCollectiveRisk([a],[mapping(a),mapping(a,'LOT2')])).toMatchObject({status:'REJECTED',reason:'AMBIGUOUS_MAPPING',signals:[]}));
 it('deduplicates repeated imports of one source record',()=>expect(review([a,a])).toMatchObject({duplicateRecords:1,signals:[{records:1,detectedRecords:1}]}));
 it('rejects contradictory records under the same source identity across files',()=>expect(analyzePilotCollectiveRisk([a,row('A',{12:'NOT_DETECTED'})],[mapping(a)])).toMatchObject({status:'REJECTED',reason:'CONFLICTING_SOURCE_RECORD'}));
 it('does not treat the same laboratory report forwarded by two factories as corroboration',()=>expect(review([a,row('B')]).signals[0]).toMatchObject({state:'REVIEW_SHARED_SOURCE',distinctDetectedReportKeys:1,hasDistinctCandidatePair:false}));
 it('does not treat two reports from the same lab as independent',()=>expect(review([a,row('B',{5:'S2',7:'R2'})]).signals[0].state).toBe('REVIEW_SHARED_SOURCE'));
 it('does not treat one sample reported by different labs as independent',()=>expect(review([a,row('B',{6:'LAB2',7:'REPORT2'})]).signals[0].state).toBe('REVIEW_SHARED_SOURCE'));
 it('does not treat two detected records from one factory as collective risk',()=>expect(review([a,row('A',{1:'REC2',5:'S2',6:'L2',7:'R2'})]).signals[0].state).toBe('REVIEW_SINGLE_SOURCE'));
 it('flags mixed results for review rather than averaging them away',()=>expect(review([a,row('B',{12:'NOT_DETECTED'})]).signals[0]).toMatchObject({state:'REVIEW_MIXED_RESULTS',recommendedAction:'REVIEW_MIXED_RESULTS_AND_PLAN_TESTING'}));
 it('does not declare safety from negative or inconclusive records',()=>expect(review([row('A',{12:'NOT_DETECTED'}),row('B',{12:'INCONCLUSIVE'})]).signals[0].state).toBe('INSUFFICIENT_EVIDENCE'));
 it('rejects altered preview records with inconsistent provenance',()=>expect(analyzePilotCollectiveRisk([{...a,outcome:'NOT_DETECTED'}],[mapping(a)])).toMatchObject({status:'REJECTED',reason:'INVALID_INPUT'}));
 it('rejects oversized inputs',()=>expect(analyzePilotCollectiveRisk(Array(5001).fill(a),[])).toMatchObject({status:'REJECTED',reason:'INVALID_INPUT'}));
 it('returns deterministic summaries without raw factory or lab identifiers',()=>{const r=review([a,b]);expect(r).toEqual(review([b,a]));expect(r.signals[0]).not.toHaveProperty('factoryId');expect(r.signals[0]).not.toHaveProperty('labId');});
});
