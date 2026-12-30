import { PILOT_EVIDENCE_COLUMNS, previewPilotEvidenceCsv, type PilotEvidenceRow, type PilotOutcome } from '../services/pilotEvidenceImport';
import { planPilotInterventions } from '../services/pilotInterventionPlan';
import type { PilotIdentityMapping } from '../services/pilotCollectiveRisk';

// Fixed fictional fixtures only. This module is not a route or a data-sharing policy.
const fixtures = [
  { factoryId:'DEMO-A', sector:'TAHINI', lot:'DEMO-LOT-1', outcome:'DETECTED', lab:'LAB-A', sample:'S-A', report:'R-A' },
  { factoryId:'DEMO-B', sector:'BAKERY', lot:'DEMO-LOT-1', outcome:'DETECTED', lab:'LAB-B', sample:'S-B', report:'R-B' },
  { factoryId:'DEMO-C', sector:'DAIRY', lot:'DEMO-LOT-2', outcome:'DETECTED', lab:'LAB-C', sample:'S-C', report:'R-C' },
  { factoryId:'DEMO-D', sector:'PACKAGED', lot:'DEMO-LOT-2', outcome:'NOT_DETECTED', lab:'LAB-D', sample:'S-D', report:'R-D' },
  { factoryId:'DEMO-E', sector:'JUICE', lot:'DEMO-LOT-3', outcome:'INCONCLUSIVE', lab:'LAB-E', sample:'S-E', report:'R-E' },
] as const satisfies readonly {factoryId:string;sector:string;lot:string;outcome:PilotOutcome;lab:string;sample:string;report:string}[];

export type DemoEvidenceOverrides = Readonly<Partial<Record<'DEMO-A'|'DEMO-B'|'DEMO-C'|'DEMO-D'|'DEMO-E', PilotOutcome>>>;
export function buildFederationDemo(allowRisk: (factoryId: string) => boolean = () => true, overrides: DemoEvidenceOverrides = {}) {
  const selected = fixtures.filter(f => allowRisk(f.factoryId));
  const rows: PilotEvidenceRow[] = [];
  const mappings: PilotIdentityMapping[] = [];
  const imports: {factoryId:string; acceptedRows:number; duplicateRows:number; fileSha256:string}[] = [];
  for (const f of selected) {
    const materialId = 'LOCAL-MATERIAL';
    const supplierId = 'LOCAL-SUPPLIER';
    const supplierLotId = 'LOCAL-LOT';
    const testCode = 'DEMO-TEST';
    const methodCode = 'DEMO-METHOD';
    const row = ['DEMO-CSV','REC-1',supplierId,materialId,supplierLotId,f.sample,f.lab,f.report,testCode,methodCode,'2026-12-01T09:00:00Z','2026-12-02T09:00:00Z',(overrides[f.factoryId] ?? f.outcome)].join(',');
    const preview = previewPilotEvidenceCsv(new TextEncoder().encode([PILOT_EVIDENCE_COLUMNS.join(','),row,...(f.factoryId==='DEMO-B'?[row]:[])].join('\n')),f.factoryId);
    if (preview.status !== 'VALIDATED_PREVIEW') throw new Error('Synthetic CSV rejected');
    rows.push(...preview.rows);
    imports.push({factoryId:f.factoryId,acceptedRows:preview.rows.length,duplicateRows:preview.duplicateCount,fileSha256:preview.fileSha256});
    mappings.push({factoryId:f.factoryId,supplierId,materialId,supplierLotId,testCode,methodCode,canonicalLotId:f.lot,canonicalAssayId:'DEMO-ASSAY'});
  }
  const plan=planPilotInterventions(rows,mappings);
  if (plan.status !== 'REVIEW_ONLY') throw new Error('Synthetic intervention plan rejected');
  return {
    schemaVersion:'FP05A-v1' as const,
    mode:'DEMONSTRATION' as const,
    dataLabel:'DEMONSTRATION DATA — NOT LIVE OPERATIONAL DATA',
    source:'COMPUTED_FROM_SYNTHETIC_CSV' as const,
    factories:selected.map(f=>({factoryId:f.factoryId,sector:f.sector})),
    imports,
    metrics:{participatingFactories:selected.length,acceptedEvidenceRows:rows.length,duplicateImportRows:imports.reduce((n,i)=>n+i.duplicateRows,0),reviewCases:plan.interventions.length,promptReviewCases:plan.interventions.filter(i=>i.reviewPriority==='PROMPT_REVIEW').length,collectiveCandidateCases:plan.interventions.filter(i=>i.signalState==='REVIEW_COLLECTIVE_CANDIDATE').length,unresolvedMappingCount:plan.unresolvedMappingCount},
    plan,
    unavailable:{affectedProductionBatches:'NOT_CONNECTED',actualExposure:'NOT_VERIFIED',factoryRiskSeverity:'NOT_ASSESSED',interventionImpact:'NOT_MEASURED',liveApi:'NOT_CONNECTED',sharingAuthorization:'NOT_IMPLEMENTED'},
  };
}
