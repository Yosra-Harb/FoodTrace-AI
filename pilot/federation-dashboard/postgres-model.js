/* Shared strict display schema. Only the fixed synthetic test cohort is accepted. */
(() => {
  'use strict';
  const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
  const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=5000;
  const unique=(xs)=>new Set(xs).size===xs.length;
  const array=(x,max)=>Array.isArray(x)&&x.length<=max;
  const ids=['DEMO-A','DEMO-B'];
  const states=['INSUFFICIENT_EVIDENCE','REVIEW_SINGLE_SOURCE','REVIEW_SHARED_SOURCE','REVIEW_COLLECTIVE_CANDIDATE','REVIEW_MIXED_RESULTS'];
  const actions=['VERIFY_ORIGINAL_LAB_REPORT','CHECK_ACTUAL_LOT_EXPOSURE','ASSESS_INDEPENDENCE','REVIEW_MIXED_SAMPLING_RESULTS','PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST','OBTAIN_MISSING_EVIDENCE','VERIFY_IDENTITY_MAPPING'];
  const actionList=x=>array(x,7)&&unique(x)&&x.every(a=>actions.includes(a));
  const assert=b=>{if(!b)throw Error('INVALID_POSTGRES_DEMO_RESULT');};
  function validate(data) {
    assert(exact(data,['schemaVersion','mode','source','factories','metrics','cases','dataActions','trace','limits']));
    assert(data.schemaVersion==='FP10A-G2-v1'&&data.mode==='SYNTHETIC_POSTGRES_TEST_ONLY'&&data.source==='POSTGRESQL_FICTIONAL_RECORDS');
    assert(array(data.factories,2)&&unique(data.factories)&&data.factories.every(f=>ids.includes(f)));
    const m=data.metrics;
    assert(exact(m,['factories','evidence','cases','collective','batches','distributions'])&&Object.values(m).every(count)&&m.factories===data.factories.length);
    assert(array(data.cases,1)&&array(data.trace,2)&&actionList(data.dataActions));
    let evidence=0,collective=0,batches=0,distributions=0;
    for(const c of data.cases){
      assert(exact(c,['lot','assay','state','priority','detected','notDetected','inconclusive','actions']));
      assert(c.lot==='CANON-LOT'&&c.assay==='CANON-ASSAY'&&states.includes(c.state)&&[c.detected,c.notDetected,c.inconclusive].every(count)&&actionList(c.actions)&&c.actions.length>0);
      assert(c.priority===(c.detected>0?'PROMPT_REVIEW':'EVIDENCE_COMPLETION'));
      assert((c.detected===0)===(c.state==='INSUFFICIENT_EVIDENCE'));
      assert((c.detected>0&&c.notDetected>0)===(c.state==='REVIEW_MIXED_RESULTS'));
      if(c.state==='REVIEW_COLLECTIVE_CANDIDATE'){assert(c.detected>=2&&data.factories.length===2);collective++;}
      evidence+=c.detected+c.notDetected+c.inconclusive;
    }
    assert(unique(data.trace.map(r=>r.factory)));
    for(const r of data.trace){
      assert(exact(r,['factory','lot','assay','status','batches'])&&data.factories.includes(r.factory)&&r.lot==='CANON-LOT'&&r.assay==='CANON-ASSAY'&&data.cases.length===1);
      assert(['RECORDED_LINKS','PARTIAL_LINKS'].includes(r.status)&&array(r.batches,1));
      assert(r.status!=='RECORDED_LINKS'||r.batches.length===1);
      for(const b of r.batches){
        assert(exact(b,['id','product','distributions'])&&b.id==='BATCH-'+r.factory.slice(-1)&&b.product==='PRODUCT-1'&&count(b.distributions));
        batches++;distributions+=b.distributions;
      }
    }
    assert(m.evidence===evidence&&m.cases===data.cases.length&&m.collective===collective&&m.batches===batches&&m.distributions===distributions);
    assert((m.factories===0)===(m.evidence===0)&&m.evidence>=m.factories);
    assert(exact(data.limits,['exposure','severity','impact','safety','sharing'])&&data.limits.exposure==='NOT_VERIFIED'&&data.limits.severity==='NOT_ASSESSED'&&data.limits.impact==='NOT_MEASURED'&&data.limits.safety==='NOT_ASSESSED'&&data.limits.sharing==='FICTIONAL_GRANTS_ONLY');
    return data;
  }
  async function verify(e,digest){
    assert(exact(e,['schemaVersion','source','generatedAt','dataSha256','data'])&&e.schemaVersion==='FP10A-G2-envelope-v1'&&e.source==='FRESH_POSTGRESQL_REVIEW');
    assert(typeof e.generatedAt==='string'&&Number.isFinite(Date.parse(e.generatedAt))&&new Date(e.generatedAt).toISOString()===e.generatedAt);
    assert(typeof e.dataSha256==='string'&&/^[a-f0-9]{64}$/.test(e.dataSha256));
    assert(await digest(JSON.stringify(e.data))===e.dataSha256);
    return {data:validate(e.data),generatedAt:e.generatedAt};
  }
  globalThis.FoodTracePostgresModel=Object.freeze({validate,verify});
})();
