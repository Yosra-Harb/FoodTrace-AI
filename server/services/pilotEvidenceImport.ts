import { createHash } from 'node:crypto';

export const PILOT_EVIDENCE_COLUMNS = [
  'sourceSystem','recordId','supplierId','materialId','supplierLotId','sampleId',
  'labId','reportId','testCode','methodCode','sampledAt','reportedAt','outcome',
] as const;
export type PilotColumn = typeof PILOT_EVIDENCE_COLUMNS[number];
export type PilotOutcome = 'DETECTED' | 'NOT_DETECTED' | 'INCONCLUSIVE';
export interface PilotEvidenceRow {
  readonly factoryId: string;
  readonly sourceSystem: string;
  readonly recordId: string;
  readonly supplierId: string;
  readonly materialId: string;
  readonly supplierLotId: string;
  readonly sampleId: string;
  readonly labId: string;
  readonly reportId: string;
  readonly testCode: string;
  readonly methodCode: string;
  readonly sampledAt: string;
  readonly reportedAt: string;
  readonly outcome: PilotOutcome;
  readonly provenance: { readonly fileSha256: string; readonly line: number; readonly recordSha256: string };
  readonly trust: 'UNVERIFIED_IMPORT';
}
export type PilotImportIssue = { readonly line: number; readonly code: string; readonly field?: PilotColumn };
export type PilotImportResult =
  | { readonly status: 'REJECTED'; readonly issues: readonly PilotImportIssue[]; readonly rows: readonly [] }
  | { readonly status: 'VALIDATED_PREVIEW'; readonly rows: readonly PilotEvidenceRow[]; readonly duplicateCount: number; readonly fileSha256: string };
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 1000;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const OUTCOMES = new Set<string>(['DETECTED','NOT_DETECTED','INCONCLUSIVE']);
const sha = (value: Uint8Array | string): string => createHash('sha256').update(value).digest('hex');
const reject = (line: number, code: string, field?: PilotColumn): PilotImportResult => ({status:'REJECTED',issues:[{line,code,...(field ? {field} : {})}],rows:[]});

// Excel UTF-8 comma CSV, one physical line per record. Embedded newlines intentionally unsupported.
function parseLine(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  while (true) {
    let value = '';
    if (line[i] === '"') {
      i++;
      let closed = false;
      while (i < line.length) {
        const ch = line[i++];
        if (ch !== '"') { value += ch; continue; }
        if (line[i] === '"') { value += '"'; i++; continue; }
        closed = true; break;
      }
      if (!closed || (i < line.length && line[i] !== ',')) return null;
    } else {
      while (i < line.length && line[i] !== ',') {
        if (line[i] === '"') return null;
        value += line[i++];
      }
    }
    out.push(value);
    if (i === line.length) return out;
    i++;
  }
}
function canonicalUtc(s: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(s)) return null;
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return null;
  const iso = d.toISOString();
  return iso === (s.length === 20 ? s.slice(0,-1)+'.000Z' : s) ? iso : null;
}
/** Pure local preview. Factory context MUST come from a trusted caller, never a CSV column.
 * This function does not authenticate, verify laboratory claims, establish evidence independence,
 * resolve cross-factory identifiers, persist data, or make a safety/distribution decision.
 */
export function previewPilotEvidenceCsv(bytes: Uint8Array, factoryId: string): PilotImportResult {
  if (typeof factoryId !== 'string' || !ID.test(factoryId)) return reject(0,'INVALID_FACTORY_CONTEXT');
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return reject(0,'INVALID_FILE_SIZE');
  let text: string;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { return reject(0,'INVALID_UTF8'); }
  if (/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/.test(text) || /\r(?!\n)/.test(text)) return reject(0,'INVALID_CONTROL_CHARACTER');
  const lines = text.split(/\r?\n/);
  if (lines[lines.length-1] === '') lines.pop();
  if (lines.length < 2 || lines.length > MAX_ROWS+1) return reject(0,'INVALID_ROW_COUNT');
  const header = parseLine(lines[0]);
  if (!header || header.length !== PILOT_EVIDENCE_COLUMNS.length || header.some((v,i)=>v!==PILOT_EVIDENCE_COLUMNS[i])) return reject(1,'INVALID_HEADER');
  const fileSha256 = sha(bytes);
  const rows: PilotEvidenceRow[] = [];
  const seen = new Map<string,string>();
  let duplicateCount = 0;
  for (let i=1;i<lines.length;i++) {
    const line = i+1;
    if (lines[i].length > 2048) return reject(line,'ROW_TOO_LONG');
    const fields = parseLine(lines[i]);
    if (!fields || fields.length !== PILOT_EVIDENCE_COLUMNS.length) return reject(line,'INVALID_CSV_ROW');
    for (let j=0;j<10;j++) if (!ID.test(fields[j])) return reject(line,'INVALID_IDENTIFIER',PILOT_EVIDENCE_COLUMNS[j]);
    const sampledAt = canonicalUtc(fields[10]);
    const reportedAt = canonicalUtc(fields[11]);
    if (!sampledAt) return reject(line,'INVALID_UTC_TIMESTAMP','sampledAt');
    if (!reportedAt) return reject(line,'INVALID_UTC_TIMESTAMP','reportedAt');
    if (sampledAt > reportedAt) return reject(line,'INVALID_CHRONOLOGY','reportedAt');
    if (!OUTCOMES.has(fields[12])) return reject(line,'INVALID_OUTCOME','outcome');
    const normalized = [...fields.slice(0,10),sampledAt,reportedAt,fields[12]];
    const recordSha256 = sha(JSON.stringify([factoryId,...normalized]));
    const key = JSON.stringify([fields[0],fields[1]]);
    const old = seen.get(key);
    if (old !== undefined) {
      if (old !== recordSha256) return reject(line,'CONFLICTING_SOURCE_RECORD');
      duplicateCount++; continue;
    }
    seen.set(key,recordSha256);
    const [sourceSystem,recordId,supplierId,materialId,supplierLotId,sampleId,labId,reportId,testCode,methodCode] = fields;
    rows.push({factoryId,sourceSystem,recordId,supplierId,materialId,supplierLotId,sampleId,labId,reportId,testCode,methodCode,
      sampledAt,reportedAt,outcome:fields[12] as PilotOutcome,provenance:{fileSha256,line,recordSha256},trust:'UNVERIFIED_IMPORT'});
  }
  return {status:'VALIDATED_PREVIEW',rows,duplicateCount,fileSha256};
}
