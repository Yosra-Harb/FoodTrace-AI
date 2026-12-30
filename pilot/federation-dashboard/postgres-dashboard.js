(() => {
  'use strict';
  const root=document.documentElement, by=id=>document.getElementById(id), results=by('results'), refresh=by('refresh');
  const t=(ar,en)=>root.lang==='ar'?ar:en;
  const atOrigin=()=>location.protocol==='http:'&&location.hostname==='127.0.0.1'&&location.port==='4179'&&location.pathname==='/';
  let state='WAITING',busy=false,value=null;
  const labels={
    INSUFFICIENT_EVIDENCE:['أدلة غير كافية','Insufficient evidence'],
    REVIEW_SINGLE_SOURCE:['إشارة من مصدر واحد','Single-source review'],
    REVIEW_SHARED_SOURCE:['مراجعة مصدر مشترك','Shared-source review'],
    REVIEW_COLLECTIVE_CANDIDATE:['إشارة مشتركة مرشحة','Collective candidate'],
    REVIEW_MIXED_RESULTS:['نتائج مختلطة','Mixed results'],
    PROMPT_REVIEW:['أولوية المراجعة','Prompt review'],
    EVIDENCE_COMPLETION:['استكمال الأدلة','Evidence completion'],
    VERIFY_ORIGINAL_LAB_REPORT:['التحقق من تقرير المختبر الأصلي','Verify original lab report'],
    CHECK_ACTUAL_LOT_EXPOSURE:['التحقق من التعرض الفعلي للدفعة','Check actual lot exposure'],
    ASSESS_INDEPENDENCE:['مراجعة استقلالية الأدلة','Assess independence'],
    REVIEW_MIXED_SAMPLING_RESULTS:['مراجعة نتائج العينات المختلطة','Review mixed sampling results'],
    PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST:['تخطيط فحوصات إضافية مع مختص','Plan additional tests with specialist'],
    OBTAIN_MISSING_EVIDENCE:['استكمال الأدلة الناقصة','Obtain missing evidence'],
    VERIFY_IDENTITY_MAPPING:['التحقق من ربط الهويات','Verify identity mapping'],
    RECORDED_LINKS:['روابط مسجلة','Recorded links'],
    PARTIAL_LINKS:['روابط جزئية أو غير مكتملة','Partial or incomplete links'],
  };
  const label=k=>t(...labels[k]);
  function el(tag,text='',cls=''){const n=document.createElement(tag);n.textContent=String(text);if(cls)n.className=cls;return n;}
  function panel(title){const p=el('section','','panel');p.append(el('h2',title));return p;}
  function actions(items){const ul=el('ul','','action-list');for(const a of items)ul.append(el('li',label(a)));return ul;}
  function render(){
    by('subtitle').textContent=t('اتحاد الصناعات الغذائية','Food industries federation');
    by('heading').textContent=t('لوحة مؤشرات المخاطر والتتبع','Risk and traceability dashboard');
    by('description').textContent=t('حساب مباشر من سجلات PostgreSQL التجريبية','Computed from synthetic PostgreSQL records');
    by('warning').textContent=t('بيانات اصطناعية فقط — ليست بيانات تشغيلية أو دليلًا على التلوث أو السلامة أو أساسًا للاستدعاء.','Synthetic data only — not operational evidence, a safety or contamination finding, or a basis for recall.');
    by('source').textContent=t('PostgreSQL — قاعدة اختبار مخصصة','PostgreSQL — dedicated test database');
    by('language').textContent=t('English','العربية');
    refresh.textContent=busy?t('جاري الحساب…','Computing…'):t('إعادة الحساب','Recompute');
    refresh.disabled=busy||!atOrigin();
    by('status').textContent=state==='READY'?t('تم الحساب والتحقق (UTC): ','Computed and validated (UTC): ')+value.generatedAt:state==='WAITING'?t('جاري طلب السجلات؛ لا توجد نتائج قديمة معروضة.','Requesting records; no stale results displayed.'):t('تعذر الحصول على نتيجة صالحة. لا توجد بيانات معروضة.','Valid result unavailable. No data displayed.');
    results.replaceChildren();
    if(state!=='READY'){if(state==='INVALID')results.append(el('div',t('تحققي من الخادم المحلي ثم أعيدي الحساب.','Check the local server and recompute.'),'failure'));return;}
    const d=value.data,m=d.metrics;
    const metrics=el('section','','metrics');
    for(const [n,ar,en] of [[m.factories,'مصانع مشاركة','Participating factories'],[m.evidence,'أدلة مستوردة','Imported evidence'],[m.cases,'حالات مراجعة','Review cases'],[m.collective,'إشارات مشتركة مرشحة','Collective candidates'],[m.batches,'دفعات مرتبطة','Linked batches'],[m.distributions,'سجلات توزيع نشطة','Active distribution records']]){
      const card=el('div','','metric');card.append(el('span',t(ar,en)),el('strong',n,'num'),el('span',t('محسوب من بيانات اختبار','Computed from test data')));metrics.append(card);
    }
    results.append(metrics);
    const cases=panel(t('المخاطر والتدخلات المقترحة','Risk review and proposed interventions'));
    if(!d.cases.length)cases.append(el('p',t('لا أدلة متاحة للمراجعة؛ لا يعني ذلك أن الغذاء آمن.','No evidence available for review; this does not establish safety.')));
    for(const c of d.cases){
      cases.append(el('h3',label(c.state)),el('p',c.lot+' / '+c.assay,'mono'),el('span',label(c.priority),'badge warn'));
      const stats=el('div','','statgrid');
      for(const [n,ar,en] of [[c.detected,'نتائج كشف','Detected'],[c.notDetected,'لم تكشف في العينة','Not detected'],[c.inconclusive,'غير حاسمة','Inconclusive']]){
        const v=el('div','','stat');v.append(el('strong',n),el('span',t(ar,en)));stats.append(v);
      }
      cases.append(stats,actions(c.actions));
    }
    if(d.dataActions.length)cases.append(el('h3',t('إجراءات استكمال البيانات','Data completion actions')),actions(d.dataActions));
    const trace=panel(t('التتبع من سجلات الإنتاج والتوزيع','Trace from production and distribution records'));
    if(!d.trace.length)trace.append(el('p',t('لا توجد روابط تتبع مسموح بعرضها.','No trace links authorized for display.')));
    const cards=el('div','','trace-cards');
    for(const r of d.trace){
      const p=el('article','','trace-card');p.append(el('h4',r.factory,'mono'),el('span',label(r.status),'badge info'));
      if(!r.batches.length)p.append(el('p',t('لا توجد دفعات مرتبطة مسجلة.','No recorded linked batches.')));
      for(const b of r.batches){const q=el('div','','batch');q.append(el('strong',b.id+' / '+b.product,'mono'),el('span',t('سجلات توزيع نشطة: ','Active distribution records: ')+b.distributions));p.append(q);}
      cards.append(p);
    }
    trace.append(cards);
    const lower=el('div','','lower');lower.append(cases,trace);results.append(lower);
    const limits=panel(t('حدود التشغيل','Operational limitations'));
    for(const [ar,en,ar2,en2] of [
      ['مصدر سجلات الإنتاج','Production record source','PostgreSQL تجريبي','Synthetic PostgreSQL'],
      ['التعرض الفعلي','Actual exposure','غير متحقق منه','Not verified'],
      ['شدة خطر المصنع','Factory risk severity','غير مقيّمة','Not assessed'],
      ['أثر التدخل','Intervention impact','غير مقاس','Not measured'],
      ['صلاحيات مشاركة البيانات','Sharing authorization','صلاحيات اصطناعية فقط','Fictional grants only'],
      ['حالة السلامة','Safety conclusion','غير مقيّمة','Not assessed']]){
        const row=el('div','','limit');row.append(el('span',t(ar,en)),el('span',t(ar2,en2),'badge info'));limits.append(row);
    }
    results.append(limits);
  }
  const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),n=>n.toString(16).padStart(2,'0')).join('');
  async function compute(){
    if(busy)return;
    value=null;
    if(!atOrigin()){state='INVALID';render();return;}
    busy=true;state='WAITING';render();
    const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),8000);
    try{
      const response=await fetch('/api/postgres-demo/refresh',{method:'GET',headers:{'X-FoodTrace-Demo':'FP10A-G2'},cache:'no-store',credentials:'omit',redirect:'error',signal:ctrl.signal});
      if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')||!response.body)throw Error('Unavailable');
      const len=response.headers.get('content-length');if(len!==null&&(!/^\d+$/.test(len)||Number(len)>262144))throw Error('Too large');
      const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true}); let bytes=0,text='';
      try{while(true){const {value:chunk,done}=await reader.read();if(done)break;bytes+=chunk.byteLength;if(bytes>262144){await reader.cancel();throw Error('Too large');}text+=decoder.decode(chunk,{stream:true});}text+=decoder.decode();}
      finally{reader.releaseLock();}
      value=await globalThis.FoodTracePostgresModel.verify(JSON.parse(text),digest);state='READY';
    }catch{value=null;state='INVALID';}finally{clearTimeout(timer);busy=false;render();}
  }
  by('language').addEventListener('click',()=>{root.lang=root.lang==='ar'?'en':'ar';root.dir=root.lang==='ar'?'rtl':'ltr';render();});
  refresh.addEventListener('click',compute);compute();
})();
