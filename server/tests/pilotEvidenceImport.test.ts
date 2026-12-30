import { describe, expect, it } from 'vitest';
import { PILOT_EVIDENCE_COLUMNS, previewPilotEvidenceCsv } from '../services/pilotEvidenceImport';
const header = PILOT_EVIDENCE_COLUMNS.join(',');
const fields = ['ERP1','REC1','SUP1','SESAME','LOT1','SAMPLE1','LAB1','REPORT1','SALMONELLA','METHOD1','2026-12-01T08:00:00Z','2026-12-02T08:00:00Z','DETECTED'];
const row = fields.join(',');
const bytes = (s:string) => new TextEncoder().encode(s);
const run = (s:string, factory='FACTORY_A') => previewPilotEvidenceCsv(bytes(s),factory);
const change = (i:number,v:string) => fields.map((x,j)=>i===j?v:x).join(',');
function issue(s:string,code:string) { const r=run(s); expect(r.status).toBe('REJECTED'); expect(r.rows).toEqual([]); if(r.status==='REJECTED') expect(r.issues[0].code).toBe(code); }
describe('FP02A pilot evidence CSV preview',()=>{
 it('validates Excel BOM and CRLF, records provenance and unverified status',()=>{const r=run('\uFEFF'+header+'\r\n'+row+'\r\n'); expect(r.status).toBe('VALIDATED_PREVIEW'); if(r.status==='VALIDATED_PREVIEW'){expect(r.rows[0]).toMatchObject({factoryId:'FACTORY_A',trust:'UNVERIFIED_IMPORT',sampledAt:'2026-12-01T08:00:00.000Z',provenance:{line:2,fileSha256:r.fileSha256}});expect(r.fileSha256).toMatch(/^[a-f0-9]{64}$/);}});
 it('accepts quoted cells',()=>{expect(run(header+'\n'+fields.map(x=>'"'+x+'"').join(',')).status).toBe('VALIDATED_PREVIEW');});
 it('does not count exact repeats as new records',()=>{const r=run(header+'\n'+row+'\n'+row);if(r.status!=='VALIDATED_PREVIEW') throw Error('unexpected rejection');expect(r.rows).toHaveLength(1);expect(r.duplicateCount).toBe(1);});
 it('rejects entire file when same source record contradicts earlier row',()=>issue(header+'\n'+row+'\n'+change(12,'NOT_DETECTED'),'CONFLICTING_SOURCE_RECORD'));
 it('rejects unrecognized columns including supplied factory identity',()=>issue(header+',factoryId\n'+row+',FACTORY_B','INVALID_HEADER'));
 it('rejects an invalid caller factory context',()=>expect(run(header+'\n'+row,'').status).toBe('REJECTED'));
 it('rejects missing supplier lot ID',()=>issue(header+'\n'+change(4,''),'INVALID_IDENTIFIER'));
 it('rejects spreadsheet formula-like identifiers',()=>issue(header+'\n'+change(2,'=1+1'),'INVALID_IDENTIFIER'));
 it('rejects impossible calendar dates',()=>issue(header+'\n'+change(10,'2026-02-30T08:00:00Z'),'INVALID_UTC_TIMESTAMP'));
 it('rejects report before sampling',()=>issue(header+'\n'+change(11,'2026-11-30T08:00:00Z'),'INVALID_CHRONOLOGY'));
 it('rejects unknown outcome instead of inferring safety',()=>issue(header+'\n'+change(12,'SAFE'),'INVALID_OUTCOME'));
 it('rejects malformed CSV',()=>issue(header+'\n'+change(0,'"ERP1'),'INVALID_CSV_ROW'));
 it('rejects invalid UTF-8 and oversized inputs',()=>{expect(previewPilotEvidenceCsv(new Uint8Array([0xff]),'FACTORY_A').status).toBe('REJECTED');expect(previewPilotEvidenceCsv(new Uint8Array(262145),'FACTORY_A').status).toBe('REJECTED');});
 it('rejects more than 1000 rows',()=>issue(header+'\n'+Array(1001).fill(row).join('\n'),'INVALID_ROW_COUNT'));
 it('keeps separate source records unverified even when sample and report match',()=>{const r=run(header+'\n'+row+'\n'+change(1,'REC2'));if(r.status!=='VALIDATED_PREVIEW') throw Error('unexpected rejection');expect(r.rows).toHaveLength(2);expect(r.rows.every(x=>x.trust==='UNVERIFIED_IMPORT')).toBe(true);});
});
