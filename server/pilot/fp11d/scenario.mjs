// Synthetic-only pilot. No DB credentials, live records, writes or production routes.
import {previewPilotEvidenceCsv,PILOT_EVIDENCE_COLUMNS} from '../../services/pilotEvidenceImport.ts';
import {analyzePilotCollectiveRisk} from '../../services/pilotCollectiveRisk.ts';
import {planPilotInterventions} from '../../services/pilotInterventionPlan.ts';
import {projectPilotTraceReview} from '../../services/pilotTraceReview.ts';
import {decidePilotSharing} from '../../services/pilotSharingGovernance.ts';
import {traceReference} from './fcl_ref.mjs';
import {groupScore} from './group_score.mjs';

export const scenarios=['copied','independent','no-detection','restricted'];
const base=[
 {factory:'DEMO-A',batch:'BATCH-1',product:'طحينة | Tahini',lot:'SESAME-A',candidateLinks:['SESAME-A','SESAME-C']},
 {factory:'DEMO-B',batch:'BATCH-2',product:'حلاوة طحينية | Halva',lot:'SESAME-A',candidateLinks:['SESAME-A']},
 {factory:'DEMO-C',batch:'BATCH-3',product:'طحينة | Tahini',lot:'SESAME-A',candidateLinks:['SESAME-A']},
 {factory:'DEMO-D',batch:'BATCH-4',product:'طحينة | Tahini',lot:'SESAME-B',candidateLinks:['SESAME-B','SESAME-C']},
 {factory:'DEMO-E',batch:'BATCH-5',product:'حلاوة طحينية | Halva',lot:'SESAME-B',candidateLinks:['SESAME-B']}
];
const allCandidates=['SESAME-A','SESAME-B','SESAME-C'];
export async function buildScenario(mode='copied'){
 if(!scenarios.includes(mode))throw Error('INVALID_SCENARIO');
 const now=Date.UTC(2026,11,29),grants=base.map(b=>({id:'GRANT-'+b.factory,factoryId:b.factory,federationId:'DEMO-FEDERATION',purpose:'food-safety-review',scopes:['risk-evidence','trace-review'],startsAt:0,expiresAt:4102444800000,revokedAt:mode==='restricted'&&b.factory==='DEMO-C'?now:null}));
 const allowed=(f,scope)=>decidePilotSharing(grants,{factoryId:f,federationId:'DEMO-FEDERATION',purpose:'food-safety-review',scope},now).allowed;
 const rows=[],mappings=[],observations=[],nodes=[],edges=[],reviews=[];
 for(const [i,b] of base.entries()){
  if(!allowed(b.factory,'risk-evidence'))continue;
  const isCopy=mode!=='independent'&&i<3;
  const origin=isCopy?'DEMO-ROOT-COPY':'DEMO-ROOT-'+(i+1);
  const outcome=mode==='no-detection'?'NOT_DETECTED':'DETECTED';
  const lab=isCopy?'LAB-COPY':'LAB-'+(i+1);
  const recordId='REC-'+(i+1);
  const csv=PILOT_EVIDENCE_COLUMNS.join(',')+'\n'+['DEMO-LIMS',recordId,'SUPPLIER-DEMO','SESAME',b.lot,'SAMPLE-'+(i+1),lab,'REPORT-'+(i+1),'SALMONELLA','DEMO-METHOD','2026-12-20T00:00:00Z','2026-12-21T00:00:00Z',outcome].join(',');
  const imported=previewPilotEvidenceCsv(new TextEncoder().encode(csv),b.factory);
  if(imported.status!=='VALIDATED_PREVIEW'||imported.rows.length!==1)throw Error('IMPORT_NOT_VALIDATED');
  const r=imported.rows[0];rows.push(r);
  mappings.push({factoryId:b.factory,supplierId:r.supplierId,materialId:r.materialId,supplierLotId:r.supplierLotId,testCode:r.testCode,methodCode:r.methodCode,canonicalLotId:b.lot,canonicalAssayId:'SALMONELLA-DEMO'});
  if(!allowed(b.factory,'trace-review'))continue;
  nodes.push(b.batch);
  observations.push({factory:b.factory,batch:b.batch,product:b.product,lot:b.lot,lab,report:r.reportId,outcome,origin});
  for(const c of b.candidateLinks){
   const localLot='LOCAL-'+c+'-'+b.factory;
   const mapped={tenantId:b.factory,canonicalLotId:c,materialLotId:localLot,mappingReference:'DEMO-REVIEWED-LINK'};
   const trace=await projectPilotTraceReview(b.factory,c,mapped,async()=>({materialLot:{tenantId:b.factory,id:localLot},affectedBatches:[{batch:{tenantId:b.factory,id:b.batch,productId:'PRODUCT-'+(i+1)},consumptions:[{tenantId:b.factory,batchId:b.batch,materialLotId:localLot,lifecycleState:'active'}],distributions:[{tenantId:b.factory,batchId:b.batch,id:'DIST-'+(i+1),lifecycleState:'active'}]}],hasMissingLinks:false}));
   if(trace.status==='RECORDED_LINKS')for(const v of trace.candidateBatches)edges.push([c,v.batchId]);
   reviews.push({candidate:c,factory:b.factory,status:trace.status,batches:trace.candidateBatches});
  }
 }
 const legacyRisk=analyzePilotCollectiveRisk(rows,mappings);
 const legacyPlan=planPilotInterventions(rows,mappings);
 if(legacyRisk.status!=='REVIEW_ONLY'||legacyPlan.status!=='REVIEW_ONLY')throw Error('LEGACY_REVIEW_REJECTED');
 // Candidate sources and links are synthetic trace records, not mappings inferred from score.
 const candidates=allCandidates.filter(c=>edges.some(e=>e[0]===c));
 const input={nodes:[...candidates,...nodes],edges,candidates,evidence:observations.map(o=>({node:o.batch,weight:o.outcome==='DETECTED'?1:0,origin:o.origin}))};
 const ref=traceReference(input),adjusted=groupScore(input);
 const ranking=input.candidates.map(id=>({id,count:ref.rows.find(r=>r.id===id).matchedCount,tracingScore:ref.rows.find(r=>r.id===id).score,groupScore:adjusted.rows.find(r=>r.id===id).score,linkedBatches:ref.rows.find(r=>r.id===id).matched}));
 return {mode,source:'SYNTHETIC_LOCAL_FIXTURE',safety:'NOT_ASSESSED',decisionAuthority:'HUMAN_REVIEW_ONLY',observations,links:edges,
  metrics:{authorizedImports:rows.length,positiveEvidence:ref.positiveEvidenceCount,observedRootGroups:adjusted.groups,reviewCases:legacyRisk.signals.length,recordedLinks:edges.length},
  legacyRisk,legacyPlan,traceReviews:reviews,ranking,rankingStatus:ref.status,referenceRanks:ref.ranks.FCL_REF,adjustedRanks:adjusted.ranks};
}
