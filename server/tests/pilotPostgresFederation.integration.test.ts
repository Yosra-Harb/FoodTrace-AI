import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertSafeTestDatabaseUrl, verifyConnectedTestDatabaseIdentity } from '../config/env';
import { createDatabasePool, type DatabaseConnection } from '../database/pool';
import { runMigrations } from '../database/migrationRunner';
import { FP10A_DATABASE, FP10A_ROLE, FP10A_SCHEMA, readPostgresFederationReview } from '../pilot/postgresFederationReview';
import { PILOT_EVIDENCE_COLUMNS } from '../services/pilotEvidenceImport';
import { fictionalGrants } from '../pilot/governedFederationDemo';
import type { Grant } from '../services/pilotSharingGovernance';
import type { PilotOutcome } from '../services/pilotEvidenceImport';

const enabled = process.env.RUN_PG_INTEGRATION_TESTS === 'true' && Boolean(process.env.TEST_DATABASE_URL);
const schema = `foodtrace_test_fp10a_${process.pid}_${randomBytes(8).toString('hex')}`;
const now = Date.parse('2026-12-18T12:00:00Z');
const csv = (letter: string, outcome: PilotOutcome = 'DETECTED') => [
  PILOT_EVIDENCE_COLUMNS.join(','),
  ['DEMO-DB','REC-1','SUP-1','MAT-1','LOT-1','S-'+letter,'LAB-'+letter,'R-'+letter,
    'DEMO-TEST','DEMO-METHOD','2026-12-01T09:00:00Z','2026-12-02T09:00:00Z',outcome].join(','),
].join('\n');

describe.skipIf(!enabled)('FP10A-G1 real PostgreSQL synthetic federation adapter', () => {
  let admin: DatabaseConnection | undefined;
  let db: DatabaseConnection;
  let owned = false;
  beforeAll(async () => {
    const url = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL,process.env.DATABASE_URL);
    const u = new URL(url);
    if (u.hostname !== '127.0.0.1' || u.port !== '5432' || u.pathname !== '/'+FP10A_DATABASE ||
        u.username !== FP10A_ROLE || u.search || u.hash || !FP10A_SCHEMA.test(schema)) throw new Error('Dedicated local FP10A test database required');
    admin = createDatabasePool(url);
    const identity = await admin.query<{db:string;usr:string;ses:string;superuser:string}>(
      "SELECT current_database() AS db,current_user AS usr,session_user AS ses,current_setting('is_superuser') AS superuser");
    const i = identity.rows[0];
    verifyConnectedTestDatabaseIdentity({databaseName:i.db,currentUser:i.usr,sessionUser:i.ses,isSuperuser:i.superuser},url,process.env.DATABASE_URL);
    if (i.db !== FP10A_DATABASE || i.usr !== FP10A_ROLE || i.ses !== FP10A_ROLE || i.superuser !== 'off') throw new Error('Wrong connected scope');
    await admin.query(`CREATE SCHEMA "${schema}"`);
    owned = true;
    u.searchParams.set('options','-c search_path='+schema);
    db = createDatabasePool(u.toString());
    const scope = await db.query<{s:string}>('SELECT current_schema() AS s');
    if(scope.rows[0]?.s !== schema) throw new Error('Wrong test schema');
    await runMigrations(db);
    // Test-only import/mapping store. No production migration, no real lab verification.
    await db.query(`CREATE TABLE fp10a_test_evidence (
      tenant_id text PRIMARY KEY REFERENCES tenants(id), material_lot_id text NOT NULL,
      canonical_lot_id text NOT NULL, canonical_assay_id text NOT NULL, test_code text NOT NULL,
      method_code text NOT NULL, csv_text text NOT NULL CHECK (octet_length(csv_text)<=262144),
      FOREIGN KEY (tenant_id,material_lot_id) REFERENCES material_lots(tenant_id,id)
    )`);
    // Historical fictional fixture inserts only; not an operational state-transition or dispatch path.
    for (const letter of ['A','B','C']) {
      const t='DEMO-'+letter;
      await db.query("INSERT INTO tenants(id,slug,name_ar,name_en) VALUES($1,$1,$1,$1)",[t]);
      await db.query("INSERT INTO suppliers(tenant_id,id,name_ar,name_en,country) VALUES($1,'SUP-1','Demo','Demo','Fictional')",[t]);
      await db.query("INSERT INTO raw_materials(tenant_id,id,supplier_id,name_ar,name_en,category,unit) VALUES($1,'MAT-1','SUP-1','Demo','Demo','demo','kg')",[t]);
      await db.query(`INSERT INTO material_lots(tenant_id,id,material_id,supplier_id,lot_number,receipt_date,
        quantity_received,quantity_received_raw,quantity_received_canonical,quantity_received_scale,quantity_received_atomic,
        quantity_remaining,quantity_remaining_raw,quantity_remaining_canonical,quantity_remaining_scale,quantity_remaining_atomic,unit,storage_location,quality_status)
        VALUES($1,'LOT-1','MAT-1','SUP-1','LOT-1','2026-12-01',10,'10','10',0,10000000000,9,'9','9',0,9000000000,'kg','DEMO','pending_review')`,[t]);
      await db.query(`INSERT INTO products(tenant_id,id,name_ar,name_en,category,manufacturer,country_of_origin,net_weight,net_weight_unit,data_source,status)
        VALUES($1,'PRODUCT-1','Demo','Demo','demo','Demo','Fictional',1,'kg','synthetic','draft')`,[t]);
      await db.query(`INSERT INTO batches(tenant_id,id,batch_number,product_id,production_date,quantity_produced,
        quantity_produced_raw,quantity_produced_canonical,quantity_produced_scale,quantity_produced_atomic,unit,production_location,quality_status)
        VALUES($1,$2,$2,'PRODUCT-1','2026-12-03',1,'1','1',0,1000000000,'kg','DEMO','pending_review')`,[t,'BATCH-'+letter]);
      await db.query(`INSERT INTO batch_material_consumptions(tenant_id,id,batch_id,material_lot_id,quantity_consumed,
        quantity_consumed_raw,quantity_consumed_canonical,quantity_consumed_scale,quantity_consumed_atomic,unit,consumption_date)
        VALUES($1,'CONS-1',$2,'LOT-1',1,'1','1',0,1000000000,'kg','2026-12-03')`,[t,'BATCH-'+letter]);
      await db.query(`INSERT INTO distributions(tenant_id,id,batch_id,destination,quantity_distributed,quantity_distributed_raw,
        quantity_distributed_canonical,quantity_distributed_scale,quantity_distributed_atomic,unit,dispatch_date,distribution_mode)
        VALUES($1,'DIST-1',$2,'DEMO',1,'1','1',0,1000000000,'kg','2026-12-04','historical_documentation')`,[t,'BATCH-'+letter]);
      await db.query("INSERT INTO fp10a_test_evidence VALUES($1,'LOT-1','CANON-LOT','CANON-ASSAY','DEMO-TEST','DEMO-METHOD',$2)",[t,csv(letter)]);
    }
  }, 60_000);
  afterAll(async () => {
    try { if(db) await db.close(); } finally {
      if(admin) { try { if(owned) await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.close(); } }
    }
  },60_000);
  beforeEach(async () => {
    for(const letter of ['A','B','C']) await db.query('UPDATE fp10a_test_evidence SET csv_text=$2 WHERE tenant_id=$1',['DEMO-'+letter,csv(letter)]);
    await db.query("UPDATE batch_material_consumptions SET lifecycle_state='active'");
    await db.query("UPDATE batches SET quantity_produced_atomic=1000000000");
    await db.query("UPDATE tenants SET lifecycle_state='active' WHERE lifecycle_state='archived'");
  });
  const review = (grants: readonly Grant[]=fictionalGrants()) => readPostgresFederationReview(db,schema,grants,now);
  it('reads persisted evidence and existing trace repositories; does not expose out-of-scope C',async()=>{
    const r=await review();
    expect(r.participatingFactories).toEqual(['DEMO-A','DEMO-B']);
    expect(r.metrics).toEqual({acceptedEvidenceRows:2,collectiveCandidateCases:1,candidateBatchCount:2});
    expect(r.reviews.flatMap(x=>x.candidateBatches)).toEqual([
      {batchId:'BATCH-A',productId:'PRODUCT-1',activeDistributionCount:1},
      {batchId:'BATCH-B',productId:'PRODUCT-1',activeDistributionCount:1}]);
    expect(r.safetyConclusion).toBe('NOT_ASSESSED');
    expect(r.actualExposure).toBe('NOT_VERIFIED');
  });
  it('recalculates digest and signal after persisted laboratory result changes',async()=>{
    const before=await review();
    await db.query('UPDATE fp10a_test_evidence SET csv_text=$1 WHERE tenant_id=$2',[csv('B','NOT_DETECTED'),'DEMO-B']);
    const after=await review();
    expect(after.importDigests[1].fileSha256).not.toBe(before.importDigests[1].fileSha256);
    expect(after.plan.interventions[0].signalState).toBe('REVIEW_MIXED_RESULTS');
    expect(after.metrics.collectiveCandidateCases).toBe(0);
  });
  it('recomputes trace after stored consumption is voided',async()=>{
    await db.query("UPDATE batch_material_consumptions SET lifecycle_state='voided' WHERE tenant_id=$1",['DEMO-B']);
    const r=await review();
    expect(r.metrics.candidateBatchCount).toBe(1);
    expect(r.reviews[1].status).toBe('PARTIAL_LINKS');
  });
  it('excludes revoked risk grant before reading malformed denied data',async()=>{
    await db.query('UPDATE fp10a_test_evidence SET csv_text=$1 WHERE tenant_id=$2',['INVALID','DEMO-B']);
    const r=await review(fictionalGrants().map(g=>g.factoryId==='DEMO-B'?{...g,revokedAt:now}:g));
    expect(r.participatingFactories).toEqual(['DEMO-A']);
    expect(r.deniedRisk).toEqual(['DEMO-B']);
    expect(r.metrics.candidateBatchCount).toBe(1);
  });
  it('allows risk evidence without releasing trace when trace permission absent',async()=>{
    // Corrupt B's trace contract: a trace read would fail. Risk-only must still work.
    await db.query("UPDATE batches SET quantity_produced_atomic=2 WHERE tenant_id='DEMO-B'");
    const r=await review(fictionalGrants().map(g=>g.factoryId==='DEMO-B'?{...g,scopes:['risk-evidence']}:g));
    expect(r.metrics.collectiveCandidateCases).toBe(1);
    expect(r.deniedTrace).toEqual(['DEMO-B']);
    expect(r.reviews.map(x=>x.factoryId)).toEqual(['DEMO-A']);
    await expect(review()).rejects.toThrow('FP10A_POSTGRES_REVIEW_UNAVAILABLE');
  });
  it('no grants produces empty human review rather than a safety conclusion',async()=>{
    const r=await review([]);
    expect(r.metrics).toEqual({acceptedEvidenceRows:0,collectiveCandidateCases:0,candidateBatchCount:0});
    expect(r.plan.interventions).toEqual([]);
    expect(r.safetyConclusion).toBe('NOT_ASSESSED');
  });
  it('rejects malformed authorized evidence without partial or cached response',async()=>{
    await review();
    await db.query('UPDATE fp10a_test_evidence SET csv_text=$1 WHERE tenant_id=$2',['INVALID','DEMO-B']);
    await expect(review()).rejects.toThrow('FP10A_POSTGRES_REVIEW_UNAVAILABLE');
  });
  it('rejects authorized evidence mapped to a different local lot',async()=>{
    await db.query('UPDATE fp10a_test_evidence SET csv_text=$1 WHERE tenant_id=$2',[csv('B').replace(',LOT-1,',',LOT-OTHER,'),'DEMO-B']);
    await expect(review()).rejects.toThrow('FP10A_POSTGRES_REVIEW_UNAVAILABLE');
  });
  it('rejects wrong schema and fails closed on database failure',async()=>{
    await expect(readPostgresFederationReview(db,'public',fictionalGrants(),now)).rejects.toThrow('FP10A_TEST_SCOPE_REQUIRED');
    await expect(readPostgresFederationReview({connectClient:async()=>{throw new Error('private connection detail')}},schema,fictionalGrants(),now)).rejects.toThrow('FP10A_POSTGRES_REVIEW_UNAVAILABLE');
  });
  it('excludes archived tenant and prevents cross-tenant foreign-key mapping',async()=>{
    await db.query("UPDATE tenants SET lifecycle_state='archived' WHERE id=$1",['DEMO-B']);
    const r=await review();
    expect(r.participatingFactories).toEqual(['DEMO-A']);
    await expect(db.query("UPDATE batch_material_consumptions SET batch_id='BATCH-C' WHERE tenant_id='DEMO-A'")).rejects.toThrow();
  });
});
