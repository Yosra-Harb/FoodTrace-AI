import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import { openPostgresDemoFixture } from '../pilot/postgresDemoFixture';
import { appendInteractiveEvidence,initializeInteractiveEvidence } from '../pilot/interactiveDemoEvidence';
import { readPostgresFederationReview } from '../pilot/postgresFederationReview';
import { projectPostgresDashboard } from '../pilot/postgresDashboardProjection';
import { createInteractiveDemoHttp } from '../pilot/interactiveDemoHttp.mjs';
const enabled=process.env.RUN_PG_INTEGRATION_TESTS==='true'&&Boolean(process.env.TEST_DATABASE_URL);
const evidence=(factoryId='DEMO-A',labCode='L1',sampleCode='S1',reportCode='R1',outcome='DETECTED')=>({factoryId,labCode,sampleCode,reportCode,outcome,sampleDate:'2026-12-01',reportDate:'2026-12-02'});
describe.skipIf(!enabled)('FP10A-G3 interactive synthetic evidence over real PostgreSQL',()=>{
  let fixture:Awaited<ReturnType<typeof openPostgresDemoFixture>>;
  let server:ReturnType<typeof createInteractiveDemoHttp>;
  let base:string;
  beforeEach(async()=>{
    fixture=await openPostgresDemoFixture(process.env.TEST_DATABASE_URL,'baseline');
    await initializeInteractiveEvidence(fixture.db,fixture.schema);
    server=createInteractiveDemoHttp(()=>readPostgresFederationReview(fixture.db,fixture.schema,fixture.grants,Date.now()).then(projectPostgresDashboard),
      (input:unknown)=>appendInteractiveEvidence(fixture.db,fixture.schema,input));
    await new Promise<void>((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
    const a=server.address();if(!a||typeof a==='string')throw Error('Local address unavailable');base='http://127.0.0.1:'+a.port;
  },60000);
  afterEach(async()=>{try{if(server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}}finally{if(fixture)await fixture.close();}},60000);
  const post=(input:unknown)=>fetch(base+'/api/interactive-demo/evidence',{method:'POST',headers:{'X-FoodTrace-Demo':'FP10A-G3','Content-Type':'application/json',Origin:base},body:JSON.stringify(input)});
  const view=async()=>{
    const r=await fetch(base+'/api/postgres-demo/refresh',{headers:{'X-FoodTrace-Demo':'FP10A-G3'}});
    expect(r.status).toBe(200);return (await r.json() as {data:ReturnType<typeof projectPostgresDashboard>}).data;
  };
  it('starts empty; entered records actually persist and trigger cross-factory review',async()=>{
    expect((await view()).metrics.evidence).toBe(0);
    expect((await post(evidence())).status).toBe(201);
    const a=await view();expect(a.metrics.evidence).toBe(1);expect(a.cases[0].state).toBe('REVIEW_SINGLE_SOURCE');
    expect((await post(evidence('DEMO-B','L2','S2','R2'))).status).toBe(201);
    const b=await view();expect(b.metrics.evidence).toBe(2);expect(b.metrics.collective).toBe(1);expect(b.metrics.batches).toBe(2);
    expect((await fixture.db.query('SELECT * FROM fp10a_interactive_audit')).rows).toHaveLength(2);
  });
  it('appends a new mixed result and recalculates without overwriting previous reports',async()=>{
    expect((await post(evidence())).status).toBe(201);
    expect((await post(evidence('DEMO-B','L2','S2','R2'))).status).toBe(201);
    expect((await post(evidence('DEMO-B','L2','S3','R3','NOT_DETECTED'))).status).toBe(201);
    const r=await view();expect(r.metrics.evidence).toBe(3);expect(r.metrics.collective).toBe(0);expect(r.cases[0].state).toBe('REVIEW_MIXED_RESULTS');
  });
  it('rejects duplicates, unknown factory and invalid chronology with no partial writes',async()=>{
    expect((await post(evidence())).status).toBe(201);
    expect((await post(evidence())).status).toBe(409);
    expect((await post(evidence('DEMO-C'))).status).toBe(400);
    expect((await post({...evidence('DEMO-B'),sampleDate:'2026-12-03'})).status).toBe(400);
    expect((await view()).metrics.evidence).toBe(1);
    expect((await fixture.db.query('SELECT * FROM fp10a_interactive_audit')).rows).toHaveLength(1);
  });
  it('audit persistence failure rolls back evidence and yields no success',async()=>{
    await fixture.db.query('DROP TABLE fp10a_interactive_audit');
    expect((await post(evidence())).status).toBe(503);
    expect((await view()).metrics.evidence).toBe(0);
    expect((await fixture.db.query('SELECT * FROM fp10a_test_evidence')).rows).toHaveLength(0);
  });
});
