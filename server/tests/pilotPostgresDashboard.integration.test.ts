import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import { createHash } from 'node:crypto';
import { openPostgresDemoFixture,demoEvidenceCsv } from '../pilot/postgresDemoFixture';
import { readPostgresFederationReview } from '../pilot/postgresFederationReview';
import { projectPostgresDashboard } from '../pilot/postgresDashboardProjection';
import { createPostgresDashboardHttp } from '../pilot/postgresDashboardHttp.mjs';
import type { Grant } from '../services/pilotSharingGovernance';

const enabled=process.env.RUN_PG_INTEGRATION_TESTS==='true'&&Boolean(process.env.TEST_DATABASE_URL);
describe.skipIf(!enabled)('FP10A-G2 real PostgreSQL to dashboard HTTP',()=>{
  let fixture:Awaited<ReturnType<typeof openPostgresDemoFixture>>;
  let grants:readonly Grant[];
  let server:ReturnType<typeof createPostgresDashboardHttp>;
  let base:string;
  beforeEach(async()=>{
    fixture=await openPostgresDemoFixture(process.env.TEST_DATABASE_URL,'baseline');
    grants=fixture.grants;
    server=createPostgresDashboardHttp(()=>readPostgresFederationReview(fixture.db,fixture.schema,grants,Date.now()).then(projectPostgresDashboard));
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const addr=server.address();if(!addr||typeof addr==='string')throw Error('Local address unavailable');
    base='http://127.0.0.1:'+addr.port;
  },60000);
  afterEach(async()=>{
    try{if(server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}}finally{if(fixture)await fixture.close();}
  },60000);
  const request=()=>fetch(base+'/api/postgres-demo/refresh',{headers:{'X-FoodTrace-Demo':'FP10A-G2'}});
  async function view(){
    const res=await request();expect(res.status).toBe(200);
    const e=await res.json() as {source:string;dataSha256:string;data:ReturnType<typeof projectPostgresDashboard>};
    expect(e.source).toBe('FRESH_POSTGRESQL_REVIEW');expect(e.dataSha256).toBe(createHash('sha256').update(JSON.stringify(e.data)).digest('hex'));
    return e.data;
  }
  it('renders real stored records through minimized API; no out-of-cohort or raw data',async()=>{
    const d=await view();expect(d.metrics).toEqual({factories:2,evidence:2,cases:1,collective:1,batches:2,distributions:2});
    expect(d.trace.flatMap(r=>r.batches.map(b=>b.id))).toEqual(['BATCH-A','BATCH-B']);
    expect(JSON.stringify(d)).not.toMatch(/DEMO-C|LAB-A|csv_text|foodtrace_test_fp10a_/);
    expect(d.limits.safety).toBe('NOT_ASSESSED');
  });
  it('HTTP recomputes after stored evidence and consumption change',async()=>{
    await view();
    await fixture.db.query('UPDATE fp10a_test_evidence SET csv_text=$1 WHERE tenant_id=$2',[demoEvidenceCsv('B','NOT_DETECTED'),'DEMO-B']);
    await fixture.db.query("UPDATE batch_material_consumptions SET lifecycle_state='voided' WHERE tenant_id='DEMO-B'");
    const d=await view();expect(d.cases[0].state).toBe('REVIEW_MIXED_RESULTS');expect(d.metrics.collective).toBe(0);expect(d.metrics.batches).toBe(1);
  });
  it('trace restriction, risk revocation and empty grants change live response without stale trace',async()=>{
    await view();
    grants=fixture.grants.map(g=>g.factoryId==='DEMO-B'?{...g,scopes:['risk-evidence'] as const}:g);
    const riskOnly=await view();expect(riskOnly.metrics.collective).toBe(1);expect(riskOnly.trace.map(t=>t.factory)).toEqual(['DEMO-A']);
    grants=fixture.grants.map(g=>g.factoryId==='DEMO-B'?{...g,revokedAt:0}:g);
    const revoked=await view();expect(revoked.factories).toEqual(['DEMO-A']);expect(revoked.metrics.collective).toBe(0);
    grants=[];const empty=await view();expect(empty.metrics.evidence).toBe(0);expect(empty.trace).toEqual([]);expect(empty.limits.safety).toBe('NOT_ASSESSED');
  });
  it('malformed permitted evidence fails closed and a new valid request recovers',async()=>{
    await view();await fixture.db.query("UPDATE fp10a_test_evidence SET csv_text='INVALID' WHERE tenant_id='DEMO-B'");
    const bad=await request();expect(bad.status).toBe(503);expect(await bad.json()).toEqual({error:'DEMO_UNAVAILABLE'});
    await fixture.db.query('UPDATE fp10a_test_evidence SET csv_text=$1 WHERE tenant_id=$2',[demoEvidenceCsv('B'),'DEMO-B']);
    expect((await view()).metrics.evidence).toBe(2);
  });
});
