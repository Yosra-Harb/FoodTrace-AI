import { createInteractiveDemoHttp } from './interactiveDemoHttp.mjs';
import { openPostgresDemoFixture } from './postgresDemoFixture';
import { readPostgresFederationReview } from './postgresFederationReview';
import { projectPostgresDashboard } from './postgresDashboardProjection';
import { appendInteractiveEvidence, initializeInteractiveEvidence } from './interactiveDemoEvidence';
async function main(){
  if(process.argv.length!==2||process.env.RUN_PG_INTEGRATION_TESTS!=='true')throw Error('Explicit test opt-in required');
  const fixture=await openPostgresDemoFixture(process.env.TEST_DATABASE_URL,'baseline');
  let closing=false,work:Promise<unknown>|undefined;
  try{
    await initializeInteractiveEvidence(fixture.db,fixture.schema);
    const track=async <T>(fn:()=>Promise<T>)=>{
      if(closing)throw Error('Closing');
      const pending=fn();work=pending;
      try{return await pending;}finally{if(work===pending)work=undefined;}
    };
    const server=createInteractiveDemoHttp(
      ()=>track(()=>readPostgresFederationReview(fixture.db,fixture.schema,fixture.grants,Date.now()).then(projectPostgresDashboard)),
      (input:unknown)=>track(()=>appendInteractiveEvidence(fixture.db,fixture.schema,input)));
    async function stop(){
      if(closing)return;closing=true;
      server.close();server.closeAllConnections();
      try{await work?.catch(()=>undefined);await fixture.close();console.log('Disposable schema cleaned.');}
      catch{console.error('Cleanup requires local review.');process.exitCode=1;}
    }
    process.once('SIGINT',()=>{void stop();});process.once('SIGTERM',()=>{void stop();});
    server.once('error',()=>{console.error('Interactive demo unavailable (check port 4180).');process.exitCode=1;void stop();});
    server.listen(4180,'127.0.0.1',()=>console.log('FP10A-G3 synthetic input and analysis: http://127.0.0.1:4180/ | Ctrl+C to stop'));
  }catch{await fixture.close();throw Error('Interactive demo startup failed');}
}
main().catch(()=>{console.error('FP10A-G3 startup blocked. Check dedicated test database and local configuration.');process.exitCode=1;});
