import {writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
const modes=['copied','independent','no-detection','restricted'];
export async function runAudit(base='http://127.0.0.1:4181'){
 const checks=[],scenarios={};
 const check=(test,ok)=>checks.push({test,status:ok?'PASS':'FAIL'});
 const get=async p=>{const r=await fetch(base+p,{headers:{'X-FoodTrace-Demo':'FP11D'},signal:AbortSignal.timeout(10000),redirect:'error'});if(!r.ok)throw Error('HTTP '+r.status);return r;};
 try{const r=await get('/');check('Web interface available',(await r.text()).includes('FoodTrace'));}catch(e){check('Web interface available',false);scenarios.webError=e.message;}
 for(const mode of modes){
  console.log('Testing '+mode+' ...');
  try {
   const d=await (await get('/api/scenario?mode='+mode)).json();scenarios[mode]=d;
   check(mode+' - response',true);
   check(mode+' - synthetic only',d.source==='SYNTHETIC_LOCAL_FIXTURE');
   check(mode+' - safety not assessed',d.safety==='NOT_ASSESSED'&&d.legacyPlan?.safetyConclusion==='NOT_ASSESSED');
   check(mode+' - human decision',d.decisionAuthority==='HUMAN_REVIEW_ONLY');
   check(mode+' - original engines review only',d.legacyRisk?.status==='REVIEW_ONLY'&&d.legacyPlan?.status==='REVIEW_ONLY');
   const first=x=>x?.[0]?.ids?.join(',');
   if(mode==='copied'){
    check('Copied - report count and root groups',d.metrics?.authorizedImports===5&&d.metrics?.observedRootGroups===3);
    check('Copied - reference ranks A first',first(d.referenceRanks)==='SESAME-A');
    check('Copied - correction ranks B first',first(d.adjustedRanks)==='SESAME-B');
   }else if(mode==='independent'){
    check('Independent - five root groups',d.metrics?.observedRootGroups===5);
    check('Independent - equivalent ranking',Array.isArray(d.referenceRanks)&&Array.isArray(d.adjustedRanks)&&d.referenceRanks.length>0&&JSON.stringify(d.referenceRanks.map(x=>x.ids))===JSON.stringify(d.adjustedRanks.map(x=>x.ids)));
   }else if(mode==='no-detection'){
    check('No detection - no positive evidence',d.metrics?.positiveEvidence===0);
    check('No detection - insufficient evidence',d.rankingStatus==='INSUFFICIENT_EVIDENCE');
    check('No detection - no ranked candidates',Array.isArray(d.adjustedRanks)&&d.adjustedRanks.length===0);
   }else{
    check('Restricted - four reports and six links',d.metrics?.authorizedImports===4&&d.metrics?.recordedLinks===6);
    check('Restricted - denied records absent',!(/DEMO-C|BATCH-3|REPORT-3/.test(JSON.stringify(d))));
   }
  }catch(e){scenarios[mode]={error:e.message,cause:e.cause?.code??null};check(mode+' - scenario response',false);}
 }
 const passed=checks.filter(x=>x.status==='PASS').length,failed=checks.length-passed;
 return {project:'FoodTrace AI',stage:'FP11D',date:new Date().toISOString(),endpoint:base,summary:{total:checks.length,passed,failed,status:failed?'FAIL':'PASS'},checks,scenarios};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const report=await runAudit(),name='FoodTrace_FP11D_AUDIT_'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
 let destination;
 for(const folder of [process.platform==='win32'?'E:\\':dirname(fileURLToPath(import.meta.url)),dirname(fileURLToPath(import.meta.url))]){
  try{destination=join(folder,name);writeFileSync(destination,JSON.stringify(report,null,2)+'\n',{flag:'wx'});break;}catch(e){console.error('Cannot save in '+folder+': '+e.message);destination=undefined;}
 }
 for(const c of report.checks)console.log('['+c.status+'] '+c.test);
 console.log('\n'+JSON.stringify(report.summary));
 if(!destination){console.error('Unable to save report.');process.exitCode=2;}
 else{console.log('\nReport: '+destination);if(process.platform==='win32'){const p=spawn('notepad.exe',[destination],{detached:true,stdio:'ignore'});p.on('error',()=>{});p.unref();}process.exitCode=report.summary.failed?1:0;}
}
