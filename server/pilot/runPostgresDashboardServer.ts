import { createPostgresDashboardHttp } from './postgresDashboardHttp.mjs';
import { openPostgresDemoFixture, isG2Scenario, G2_SCENARIOS } from './postgresDemoFixture';
import { readPostgresFederationReview } from './postgresFederationReview';
import { projectPostgresDashboard } from './postgresDashboardProjection';

async function main() {
  const args=process.argv.slice(2), scenario=args[0]??'baseline';
  if(args.length>1||!isG2Scenario(scenario)) throw Error('Choose: '+G2_SCENARIOS.join(', '));
  if(process.env.RUN_PG_INTEGRATION_TESTS!=='true') throw Error('Explicit test opt-in required');
  const fixture=await openPostgresDemoFixture(process.env.TEST_DATABASE_URL,scenario);
  let closing=false;
  let work: Promise<unknown>|undefined;
  const server=createPostgresDashboardHttp(async()=>{
    if(closing)throw Error('Closing');
    const pending=readPostgresFederationReview(fixture.db,fixture.schema,fixture.grants,Date.now()).then(projectPostgresDashboard);
    work=pending;
    try{return await pending;}finally{if(work===pending)work=undefined;}
  });
  async function stop() {
    if(closing)return;
    closing=true;
    server.close();
    server.closeAllConnections();
    try { await work?.catch(()=>undefined); await fixture.close(); console.log('FP10A-G2 disposable schema cleaned.'); }
    catch { console.error('FP10A-G2 cleanup requires local engineering review.'); process.exitCode=1; }
  }
  process.once('SIGINT',()=>{void stop();});
  process.once('SIGTERM',()=>{void stop();});
  server.once('error',()=>{console.error('FP10A-G2 local server unavailable (check port 4179).');process.exitCode=1;void stop();});
  server.listen(4179,'127.0.0.1',()=>console.log('FP10A-G2 synthetic PostgreSQL dashboard: http://127.0.0.1:4179/ | '+scenario+' | Ctrl+C to stop'));
}
main().catch(()=>{console.error('FP10A-G2 startup blocked. Check dedicated test database, scenario and configuration.');process.exitCode=1;});
