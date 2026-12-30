import { createHash } from 'node:crypto';
import { classifyCommitAcknowledgment, executeVerifiedRollback, verifyBeginAcknowledgment, type DatabaseConnection, type Queryable } from '../database/pool';
import { FP10A_DATABASE, FP10A_ROLE, FP10A_SCHEMA } from './postgresFederationReview';
import { PILOT_EVIDENCE_COLUMNS, previewPilotEvidenceCsv } from '../services/pilotEvidenceImport';

const fields=['factoryId','labCode','sampleCode','reportCode','sampleDate','reportDate','outcome'] as const;
const code=/^[A-Z0-9-]{1,20}$/;
const date=/^\d{4}-\d{2}-\d{2}$/;
const outcomes=['DETECTED','NOT_DETECTED','INCONCLUSIVE'];
const LIMIT=20;

// Trusted local demonstrator only, not a factory or federation production credential.
export function validateInteractiveEvidence(input:unknown) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==fields.length||!fields.every(k=>Object.hasOwn(input,k)))throw Error('INVALID_DEMO_INPUT');
  const x=input as Record<typeof fields[number],unknown>;
  if(x.factoryId!=='DEMO-A'&&x.factoryId!=='DEMO-B')throw Error('INVALID_DEMO_INPUT');
  const {labCode,sampleCode,reportCode,sampleDate,reportDate,outcome}=x;
  if(typeof labCode!=='string'||!code.test(labCode)||typeof sampleCode!=='string'||!code.test(sampleCode)||typeof reportCode!=='string'||!code.test(reportCode)||
    typeof sampleDate!=='string'||!date.test(sampleDate)||typeof reportDate!=='string'||!date.test(reportDate)||typeof outcome!=='string'||!outcomes.includes(outcome))throw Error('INVALID_DEMO_INPUT');
  const row=['DEMO-UI','REC-'+labCode+'.'+reportCode,'SUP-1','MAT-1','LOT-1','DEMO-'+sampleCode,'DEMO-'+labCode,'DEMO-'+reportCode,'DEMO-TEST','DEMO-METHOD',sampleDate+'T00:00:00Z',reportDate+'T00:00:00Z',outcome].join(',');
  const text=PILOT_EVIDENCE_COLUMNS.join(',')+'\n'+row;
  const preview=previewPilotEvidenceCsv(new TextEncoder().encode(text),x.factoryId);
  if(preview.status!=='VALIDATED_PREVIEW'||preview.rows.length!==1)throw Error('INVALID_DEMO_INPUT');
  return {factoryId:x.factoryId,row,recordId:preview.rows[0].recordId};
}

async function assertScope(client:Queryable,schema:string) {
  if(!FP10A_SCHEMA.test(schema))throw Error('UNSAFE_DEMO_SCOPE');
  const res=await client.query<{db:string;usr:string;ses:string;s:string;paths:string[];superuser:string}>(
    "SELECT current_database() AS db,current_user AS usr,session_user AS ses,current_schema() AS s,array_to_json(current_schemas(false)) AS paths,current_setting('is_superuser') AS superuser");
  const r=res.rows[0];
  if(res.rows.length!==1||r.db!==FP10A_DATABASE||r.usr!==FP10A_ROLE||r.ses!==FP10A_ROLE||r.s!==schema||r.superuser!=='off'||!Array.isArray(r.paths)||r.paths.length!==1||r.paths[0]!==schema)throw Error('UNSAFE_DEMO_SCOPE');
}

async function transaction<T>(db:Pick<DatabaseConnection,'connectClient'>,schema:string,fn:(c:Queryable)=>Promise<T>):Promise<T>{
  if(!FP10A_SCHEMA.test(schema))throw Error('UNSAFE_DEMO_SCOPE');
  const c=await db.connectClient();let destroy=true;
  try {
    if(!verifyBeginAcknowledgment(await c.query('BEGIN')).ok)throw Error('UNCONFIRMED_TRANSACTION');
    await assertScope(c,schema);
    const result=await fn(c);
    const commit=classifyCommitAcknowledgment(await c.query('COMMIT'));
    if(commit.status!=='confirmed_commit')throw Error('UNCONFIRMED_TRANSACTION');
    destroy=false;return result;
  }finally{
    if(destroy)await executeVerifiedRollback(c);
    c.release(destroy);
  }
}

// Only called for a freshly created, owned, disposable G2 fixture.
export async function initializeInteractiveEvidence(db:Pick<DatabaseConnection,'connectClient'>,schema:string){
  await transaction(db,schema,async c=>{
    await c.query('DELETE FROM fp10a_test_evidence');
    await c.query(`CREATE TABLE fp10a_interactive_audit (
      tenant_id text NOT NULL REFERENCES tenants(id), record_id text NOT NULL,
      import_sha256 text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,record_id)
    )`);
  });
}

export async function appendInteractiveEvidence(db:Pick<DatabaseConnection,'connectClient'>,schema:string,input:unknown){
  const data=validateInteractiveEvidence(input);
  return transaction(db,schema,async c=>{
    // A tenant row lock serializes concurrent appends even before an evidence row exists.
    const tenant=await c.query("SELECT id FROM tenants WHERE id=$1 AND lifecycle_state='active' FOR UPDATE",[data.factoryId]);
    if(tenant.rows.length!==1)throw Error('INVALID_DEMO_INPUT');
    const prior=await c.query<{csv_text:string;material_lot_id:string;canonical_lot_id:string;canonical_assay_id:string;test_code:string;method_code:string}>(
      'SELECT csv_text,material_lot_id,canonical_lot_id,canonical_assay_id,test_code,method_code FROM fp10a_test_evidence WHERE tenant_id=$1 FOR UPDATE',[data.factoryId]);
    let text=PILOT_EVIDENCE_COLUMNS.join(',');
    if(prior.rows.length===1){
      const p=prior.rows[0];
      if(p.material_lot_id!=='LOT-1'||p.canonical_lot_id!=='CANON-LOT'||p.canonical_assay_id!=='CANON-ASSAY'||p.test_code!=='DEMO-TEST'||p.method_code!=='DEMO-METHOD')throw Error('UNSAFE_DEMO_SCOPE');
      const old=previewPilotEvidenceCsv(new TextEncoder().encode(p.csv_text),data.factoryId);
      if(old.status!=='VALIDATED_PREVIEW'||old.rows.length>=LIMIT)throw Error('DEMO_LIMIT_OR_INVALID_STORE');
      if(old.rows.some(r=>r.recordId===data.recordId))throw Error('DUPLICATE_DEMO_RECORD');
      text=p.csv_text.trimEnd();
    }else if(prior.rows.length!==0)throw Error('UNSAFE_DEMO_SCOPE');
    text+='\n'+data.row;
    const preview=previewPilotEvidenceCsv(new TextEncoder().encode(text),data.factoryId);
    if(preview.status!=='VALIDATED_PREVIEW'||preview.rows.length<1||preview.rows.length>LIMIT||preview.duplicateCount!==0)throw Error('INVALID_DEMO_INPUT');
    await c.query(`INSERT INTO fp10a_test_evidence(tenant_id,material_lot_id,canonical_lot_id,canonical_assay_id,test_code,method_code,csv_text)
      VALUES($1,'LOT-1','CANON-LOT','CANON-ASSAY','DEMO-TEST','DEMO-METHOD',$2)
      ON CONFLICT(tenant_id) DO UPDATE SET csv_text=EXCLUDED.csv_text`,[data.factoryId,text]);
    await c.query('INSERT INTO fp10a_interactive_audit(tenant_id,record_id,import_sha256) VALUES($1,$2,$3)',[data.factoryId,data.recordId,createHash('sha256').update(text).digest('hex')]);
    return {status:'SAVED' as const,factoryId:data.factoryId,recordId:data.recordId};
  });
}
