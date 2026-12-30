import { createHash } from 'node:crypto';
import type { PilotEvidenceRow } from './pilotEvidenceImport';

// Internal pilot analysis only. Neither mapping approval nor laboratory verification is performed here.
export interface PilotIdentityMapping {
  readonly factoryId: string;
  readonly supplierId: string;
  readonly materialId: string;
  readonly supplierLotId: string;
  readonly testCode: string;
  readonly methodCode: string;
  readonly canonicalLotId: string;
  readonly canonicalAssayId: string;
}
export type PilotSignalState = 'INSUFFICIENT_EVIDENCE' | 'REVIEW_SINGLE_SOURCE' | 'REVIEW_SHARED_SOURCE' | 'REVIEW_COLLECTIVE_CANDIDATE' | 'REVIEW_MIXED_RESULTS';
export interface PilotRiskSignal {
  readonly canonicalLotId: string;
  readonly canonicalAssayId: string;
  readonly state: PilotSignalState;
  readonly records: number;
  readonly detectedRecords: number;
  readonly notDetectedRecords: number;
  readonly inconclusiveRecords: number;
  readonly reportingFactoryCount: number;
  readonly detectingFactoryCount: number;
  readonly distinctDetectedLabIds: number;
  readonly distinctDetectedReportKeys: number;
  readonly distinctDetectedSampleIds: number;
  readonly hasDistinctCandidatePair: boolean;
  readonly trust: 'UNVERIFIED_IMPORT_ONLY';
  readonly recommendedAction: 'VERIFY_LAB_REPORTS_AND_EXPOSURE' | 'REVIEW_MIXED_RESULTS_AND_PLAN_TESTING' | 'OBTAIN_MORE_EVIDENCE';
}
export type PilotRiskResult =
  | { readonly status: 'REJECTED'; readonly reason: 'INVALID_INPUT' | 'AMBIGUOUS_MAPPING' | 'CONFLICTING_SOURCE_RECORD'; readonly signals: readonly [] }
  | { readonly status: 'REVIEW_ONLY'; readonly version: 'FP03A-v1'; readonly signals: readonly PilotRiskSignal[]; readonly excludedUnmappedRecords: number; readonly duplicateRecords: number };
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const HEX = /^[a-f0-9]{64}$/;
const MAX = 5000;
const validId = (x: unknown): x is string => typeof x === 'string' && ID.test(x);
const key = (...values: string[]) => JSON.stringify(values);
const localKey = (r: PilotIdentityMapping | PilotEvidenceRow) => key(r.factoryId,r.supplierId,r.materialId,r.supplierLotId,r.testCode,r.methodCode);
const sourceKey = (r: PilotEvidenceRow) => key(r.factoryId,r.sourceSystem,r.recordId);
const reportKey = (r: PilotEvidenceRow) => key(r.labId,r.reportId);
const reject = (reason: Extract<PilotRiskResult,{status:'REJECTED'}>['reason']): PilotRiskResult => ({status:'REJECTED',reason,signals:[]});
function validTimestamp(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)) return false;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) && d.toISOString() === s;
}
function validRow(r: PilotEvidenceRow): boolean {
  if (!r || ![r.factoryId,r.sourceSystem,r.recordId,r.supplierId,r.materialId,r.supplierLotId,r.sampleId,r.labId,r.reportId,r.testCode,r.methodCode].every(validId)) return false;
  if (r.trust !== 'UNVERIFIED_IMPORT' || !['DETECTED','NOT_DETECTED','INCONCLUSIVE'].includes(r.outcome) || !validTimestamp(r.sampledAt) || !validTimestamp(r.reportedAt) || r.sampledAt > r.reportedAt) return false;
  if (!r.provenance || typeof r.provenance.fileSha256 !== 'string' || !HEX.test(r.provenance.fileSha256) || !Number.isInteger(r.provenance.line) || r.provenance.line < 2 || r.provenance.line > 1001) return false;
  const hash = createHash('sha256').update(JSON.stringify([r.factoryId,r.sourceSystem,r.recordId,r.supplierId,r.materialId,r.supplierLotId,r.sampleId,r.labId,r.reportId,r.testCode,r.methodCode,r.sampledAt,r.reportedAt,r.outcome])).digest('hex');
  return r.provenance.recordSha256 === hash;
}
function distinctCandidatePair(rows: readonly PilotEvidenceRow[]): boolean {
  // Distinct identifiers only; cannot establish real-world independence. Conservative across labs.
  for (let i=0;i<rows.length;i++) for(let j=i+1;j<rows.length;j++) {
    const a=rows[i], b=rows[j];
    if (a.factoryId!==b.factoryId && a.labId!==b.labId && a.reportId!==b.reportId && a.sampleId!==b.sampleId) return true;
  }
  return false;
}
/** Caller MUST provide an authorized, reviewed mapping and an authorized bounded set of preview rows.
 * No HTTP exposure, no access decisions, no persistence, no trusted risk confirmation, no hold/release.
 * Output is internal and must NOT be published to other factories or a federation without a disclosure policy.
 */
export function analyzePilotCollectiveRisk(rows: readonly PilotEvidenceRow[], mappings: readonly PilotIdentityMapping[]): PilotRiskResult {
  if (!Array.isArray(rows) || !Array.isArray(mappings) || rows.length>MAX || mappings.length>MAX) return reject('INVALID_INPUT');
  const map = new Map<string,PilotIdentityMapping>();
  for (const m of mappings as readonly PilotIdentityMapping[]) {
    if (!m || ![m.factoryId,m.supplierId,m.materialId,m.supplierLotId,m.testCode,m.methodCode,m.canonicalLotId,m.canonicalAssayId].every(validId)) return reject('INVALID_INPUT');
    const k=localKey(m), old=map.get(k);
    if (old && (old.canonicalLotId!==m.canonicalLotId || old.canonicalAssayId!==m.canonicalAssayId)) return reject('AMBIGUOUS_MAPPING');
    map.set(k,m);
  }
  const seen = new Map<string,string>();
  const groups = new Map<string,{mapping:PilotIdentityMapping; rows:PilotEvidenceRow[]}>();
  let excludedUnmappedRecords=0,duplicateRecords=0;
  for (const r of rows as readonly PilotEvidenceRow[]) {
    if (!validRow(r)) return reject('INVALID_INPUT');
    const k=sourceKey(r), old=seen.get(k);
    if (old!==undefined) {
      if(old!==r.provenance.recordSha256) return reject('CONFLICTING_SOURCE_RECORD');
      duplicateRecords++; continue;
    }
    seen.set(k,r.provenance.recordSha256);
    const mapping=map.get(localKey(r));
    if (!mapping) { excludedUnmappedRecords++; continue; }
    const gk=key(mapping.canonicalLotId,mapping.canonicalAssayId);
    let group=groups.get(gk);
    if(!group){group={mapping,rows:[]};groups.set(gk,group);}
    group.rows.push(r);
  }
  const signals: PilotRiskSignal[]=[];
  for (const gk of [...groups.keys()].sort()) {
    const g=groups.get(gk)!;
    const pos=g.rows.filter(r=>r.outcome==='DETECTED');
    const neg=g.rows.filter(r=>r.outcome==='NOT_DETECTED').length;
    const detectingFactoryCount=new Set(pos.map(r=>r.factoryId)).size;
    const hasDistinctCandidatePair=detectingFactoryCount>1 && distinctCandidatePair(pos);
    const state: PilotSignalState=pos.length===0?'INSUFFICIENT_EVIDENCE':neg>0?'REVIEW_MIXED_RESULTS':detectingFactoryCount===1?'REVIEW_SINGLE_SOURCE':hasDistinctCandidatePair?'REVIEW_COLLECTIVE_CANDIDATE':'REVIEW_SHARED_SOURCE';
    signals.push({canonicalLotId:g.mapping.canonicalLotId,canonicalAssayId:g.mapping.canonicalAssayId,state,records:g.rows.length,detectedRecords:pos.length,notDetectedRecords:neg,inconclusiveRecords:g.rows.length-pos.length-neg,reportingFactoryCount:new Set(g.rows.map(r=>r.factoryId)).size,detectingFactoryCount,distinctDetectedLabIds:new Set(pos.map(r=>r.labId)).size,distinctDetectedReportKeys:new Set(pos.map(reportKey)).size,distinctDetectedSampleIds:new Set(pos.map(r=>r.sampleId)).size,hasDistinctCandidatePair,trust:'UNVERIFIED_IMPORT_ONLY',recommendedAction:state==='INSUFFICIENT_EVIDENCE'?'OBTAIN_MORE_EVIDENCE':state==='REVIEW_MIXED_RESULTS'?'REVIEW_MIXED_RESULTS_AND_PLAN_TESTING':'VERIFY_LAB_REPORTS_AND_EXPOSURE'});
  }
  return {status:'REVIEW_ONLY',version:'FP03A-v1',signals,excludedUnmappedRecords,duplicateRecords};
}
