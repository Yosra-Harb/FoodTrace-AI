/* Offline FP06A presentation. No network, storage, form submission or data writes. */
(() => {
  'use strict';
  const content=document.querySelector('#content');
  const byId=id=>document.getElementById(id);
  let lang='ar',priority='ALL',selected=null,model,provenance;
  const connected=Boolean(byId('connection'));
  let connectionState=connected?'WAITING':'INVALID';
  const t=(a,e)=>lang==='ar'?a:e;
  const labels={
    TAHINI:['طحينية','Tahini'],BAKERY:['مخبوزات','Bakery'],DAIRY:['ألبان','Dairy'],
    PACKAGED:['أغذية معبأة','Packaged foods'],JUICE:['عصائر','Juice'],
    ALL:['جميع الحالات','All cases'],
    PROMPT_REVIEW:['مراجعة ذات أولوية','Prompt review'],
    EVIDENCE_COMPLETION:['استكمال الأدلة','Complete evidence'],
    REVIEW_COLLECTIVE_CANDIDATE:['إشارة مشتركة مرشحة للمراجعة','Shared signal candidate'],
    REVIEW_MIXED_RESULTS:['نتائج فحوصات متعارضة','Mixed test results'],
    REVIEW_SINGLE_SOURCE:['كشف من مصدر واحد — يحتاج مراجعة','Single detecting source — review needed'],
    REVIEW_SHARED_SOURCE:['كشف متعدد المصادر دون استقلالية مثبتة','Multiple detecting sources without confirmed independence'],
    INSUFFICIENT_EVIDENCE:['أدلة غير كافية','Insufficient evidence'],
    RECORDED_LINKS:['روابط مسجلة','Recorded links'],PARTIAL_LINKS:['روابط جزئية','Partial links'],
    TRACE_UNAVAILABLE:['التتبع غير متاح','Trace unavailable'],MAPPING_REQUIRED:['تحتاج مطابقة','Mapping required'],
    VERIFY_ORIGINAL_LAB_REPORT:['التحقق من التقرير المخبري الأصلي','Verify original lab report'],
    CHECK_ACTUAL_LOT_EXPOSURE:['التحقق من التعرض الفعلي للتشغيلة','Check actual lot exposure'],
    ASSESS_INDEPENDENCE:['تقييم استقلالية الأدلة','Assess evidence independence'],
    PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST:['تخطيط فحوصات إضافية مع متخصص','Plan additional tests with a specialist'],
    REVIEW_MIXED_SAMPLING_RESULTS:['مراجعة نتائج العينات المتعارضة','Review mixed sampling results'],
    OBTAIN_MISSING_EVIDENCE:['الحصول على الأدلة الناقصة','Obtain missing evidence'],
    VERIFY_IDENTITY_MAPPING:['التحقق من مطابقة المعرفات','Verify identity mapping'],
    NOT_CONNECTED:['غير متصل','Not connected'],NOT_VERIFIED:['غير متحقق منه','Not verified'],
    NOT_ASSESSED:['غير مقيّم','Not assessed'],NOT_MEASURED:['غير مقاس','Not measured'],
    NOT_IMPLEMENTED:['غير منفّذ','Not implemented'],UNVERIFIED_IMPORT_ONLY:['استيراد غير متحقق منه','Unverified import only']
  };
  const label=key=>labels[key]?t(...labels[key]):String(key);
  function el(tag,cls,txt) {
    const e=document.createElement(tag);
    if(cls)e.className=cls;
    if(txt!==undefined)e.textContent=String(txt);
    return e;
  }
  const add=(parent,...children)=>{parent.append(...children);return parent;};
  const badge=(value,tone='info')=>el('span','badge '+tone,value);
  const tone=status=>status==='PROMPT_REVIEW'||status==='PARTIAL_LINKS'||status==='MAPPING_REQUIRED'?'warn':
    status==='TRACE_UNAVAILABLE'?'missing':'info';
  const number=n=>Number(n).toLocaleString(lang==='ar'?'ar':'en',{useGrouping:true});
  const key=c=>JSON.stringify([c.canonicalLotId,c.canonicalAssayId]);
  const panel=(heading,sub)=>add(el('section','panel'),el('h2','',heading),el('p','muted',sub));
  const factoryName=id=>{const f=model.snapshot.factories.find(x=>x.factoryId===id);return f?label(f.sector):id;};
  function render() {
    document.documentElement.lang=lang;document.documentElement.dir=lang==='ar'?'rtl':'ltr';
    byId('subtitle').textContent=t('ذكاء مخاطر الصناعات الغذائية','Food industry risk intelligence');
    byId('language').textContent=t('English','العربية');byId('language').lang=t('en','ar');
    content.replaceChildren();byId('footer').replaceChildren();
    if(!model) {
      const waiting=connectionState==='WAITING';
      const message=waiting?t('جاري طلب حساب المحرك التجريبي. لا توجد نتائج معروضة بعد.','Requesting synthetic engine computation. No results displayed yet.'):
        connected?t('تعذر الحصول على نتائج متوافقة من المحرك التجريبي. لم تُعرض بيانات قديمة. أعيدي المحاولة.','Unable to obtain compatible synthetic engine results. No stale data displayed. Retry.'):
        t('تعذر عرض التقرير: البيانات التجريبية غير متوافقة. لم تُعرض أي نتائج.','Unable to display report: incompatible demonstration data. No results shown.');
      add(content,el('div',waiting?'panel':'failure',message));
      return;
    }
    const {snapshot:s,metrics:m,traceMetrics:tm}=model;
    const hero=add(el('div','hero'),
      add(el('div'),el('div','eyebrow',t('اتحاد الصناعات الغذائية • نموذج تجريبي','Food Industries Federation • Demonstration')),
        el('h1','',t('لوحة مؤشرات المخاطر والتتبع','Risk & trace intelligence')),
        el('p','',t('مراجعة مشتركة لإشارات الفحوصات ودفعات الإنتاج المرتبطة بها','Review shared laboratory signals and linked candidate batches'))),
      badge(connected?t('محسوبة عند الطلب • تجربة محلية','Computed on request • local demo'):t('لقطة محفوظة • FP05C-v1','Saved snapshot • FP05C-v1'),'info'));
    const banner=add(el('div','banner'),el('strong','',t('بيانات افتراضية فقط — ليست بيانات تشغيلية','SYNTHETIC DATA ONLY — NOT OPERATIONAL DATA')),
      el('span','',t('الإشارات والروابط للمراجعة البشرية. لا تثبت تلوثاً أو تعرضاً أو سلامة المنتج، ولا تسمح باتخاذ قرار استدعاء.','Signals and links are for human review only. They do not establish contamination, exposure, product safety or a recall decision.')));
    const metrics=el('section','metrics'); metrics.setAttribute('aria-label',t('المؤشرات','Metrics'));
    for(const [caption,n,detail,hot] of [
      [t('مصانع مشاركة','Participating factories'),m.participatingFactories,t('مصانع افتراضية','Fictional factories'),false],
      [t('أدلة مقبولة','Accepted evidence rows'),m.acceptedEvidenceRows,t('مستوردَة، غير متحقق منها','Imported, unverified'),false],
      [t('حالات مراجعة','Review cases'),m.reviewCases,t('بحسب التشغيلة والفحص','By lot and assay'),false],
      [t('إشارة مشتركة مرشحة','Shared signal candidates'),m.collectiveCandidateCases,t('ليست خطراً مؤكداً','Not confirmed hazards'),false],
      [t('ذات أولوية','Prompt review'),m.promptReviewCases,t('أولوية المراجعة لا شدة الخطر','Review priority, not severity'),true],
      [t('روابط دفعات مرشحة','Candidate batch links'),tm.candidateBatchCount,t('في رسم تتبع افتراضي','In fictional trace graph'),false]
    ]) add(metrics,add(el('article','metric'+(hot?' hot':'')),el('div','',caption),el('strong','num',number(n)),el('span','',detail)));
    const layout=el('div','layout');
    const queue=panel(t('قائمة المراجعة','Review queue'),t('اختر حالة لعرض الأدلة وروابط التتبع','Select a case to view evidence and trace links'));
    const filter=el('select');filter.id='priority';filter.setAttribute('aria-label',t('تصفية الأولوية','Filter priority'));
    for(const p of ['ALL','PROMPT_REVIEW','EVIDENCE_COMPLETION']){
      const option=el('option','',label(p));option.value=p;option.selected=priority===p;filter.append(option);
    }
    filter.addEventListener('change',()=>{priority=filter.value;selected=null;render();byId('priority').focus();});
    const filterLabel=el('label','',t('الأولوية','Priority'));filterLabel.htmlFor='priority';
    add(queue,add(el('div','filter'),filterLabel,filter));
    const cases=globalThis.FoodTraceDemoModel.filterCases(model,priority);
    if(!cases.some(c=>key(c)===selected))selected=cases.length?key(cases[0]):null;
    const caseList=el('div','case-list');
    cases.forEach((c,i)=>{
      const btn=add(el('button','case-btn'),el('b','',label(c.signalState)),el('span','mono muted',c.canonicalLotId+' / '+c.canonicalAssayId),badge(label(c.reviewPriority),tone(c.reviewPriority)));
      btn.type='button';btn.id='case-'+i;btn.setAttribute('aria-pressed',String(key(c)===selected));
      btn.addEventListener('click',()=>{selected=key(c);render();byId('case-'+i)?.focus();});
      caseList.append(btn);
    });
    if(!cases.length)caseList.append(el('p','muted',m.participatingFactories===0?
      t('لا توجد بيانات مصانع متاحة في نطاق العرض.','No factory data available within this demonstration scope.'):
      t('لا توجد حالات ضمن التصفية','No matching cases')));
    queue.append(caseList);
    const current=cases.find(c=>key(c)===selected);
    const detail=el('section','panel');detail.id='detail';
    if(current) {
      const e=current.evidence;
      add(detail,add(el('div','detail-head'),el('h2','',label(current.signalState)),badge(t('مقترح للمراجعة البشرية','Proposed for human review'),'warn')),
        el('div','mono muted',current.canonicalLotId+' / '+current.canonicalAssayId));
      const stats=el('div','statgrid');
      for(const [n,caption] of [[e.records,t('سجلات الفحص','Test records')],[e.detectedRecords,t('نتائج كشف','Detected')],[e.notDetectedRecords,t('لم يُكشف في العينة','Not detected in sample')],[e.inconclusiveRecords,t('غير حاسمة','Inconclusive')]])
        add(stats,add(el('div','stat'),el('strong','',number(n)),el('span','',caption)));
      add(detail,stats,el('p','muted',t('مصانع أبلغت / مصانع أبلغت عن كشف: ','Reporting / detecting factories: ')+number(e.reportingFactoryCount)+' / '+number(e.detectingFactoryCount)));
      add(detail,el('p','muted',t('معرفات مختبرات / تقارير / عينات كشف مميزة: ','Distinct detecting lab IDs / report keys / sample IDs: ')+[e.distinctDetectedLabIds,e.distinctDetectedReportKeys,e.distinctDetectedSampleIds].map(number).join(' / ')),
        el('p','muted',t('وجود زوج أدلة مرشح مميز: ','Distinct candidate pair: ')+(e.hasDistinctCandidatePair?t('نعم؛ الاستقلالية غير مؤكدة','Yes; independence unconfirmed'):t('لا','No'))),
        badge(label(e.trust),'info'),el('h3','',t('الإجراءات المقترحة','Proposed interventions')));
      const actionList=el('ul','action-list');current.actions.forEach(a=>actionList.append(el('li','',label(a))));detail.append(actionList);
      add(detail,el('h3','',t('التتبع حسب التشغيلة المشتركة','Trace review by shared lot')),
        el('p','muted',t('روابط مسجلة في رسم افتراضي حسب التشغيلة، لا تثبت التعرض الفعلي أو اكتمال التتبع.','Recorded links in a fictional graph by lot; not proof of exposure or trace completeness.')));
      const reviews=globalThis.FoodTraceDemoModel.traceForCase(model,current.canonicalLotId,current.canonicalAssayId);
      const trace=el('div','trace-cards');
      reviews.forEach(r=>{
        const card=add(el('article','trace-card'),el('h4','',factoryName(r.factoryId)),el('div','mono muted',r.factoryId),badge(label(r.status),tone(r.status)));
        r.candidateBatches.forEach(b=>add(card,add(el('div','batch'),el('strong','mono',b.batchId),el('div','mono',b.productId),el('div','muted',t('سجلات توزيع نشطة: ','Active distribution records: ')+number(b.activeDistributionCount)))));
        if(!r.candidateBatches.length)add(card,el('p','muted',t('لا روابط متاحة؛ هذا لا يعني عدم وجود دفعات متأثرة.','No links available; this does not establish absence of affected batches.')));
        trace.append(card);
      });
      if(!reviews.length)trace.append(el('p','muted',t('لا توجد مراجعات تتبع لهذه التشغيلة.','No trace reviews recorded for this lot.')));
      detail.append(trace);
    } else detail.append(el('p','muted',t('لا توجد حالة محددة.','No case selected.')));
    add(layout,queue,detail);
    const lower=el('div','lower');
    const traceSummary=panel(t('حالة التتبع والاستيراد','Trace & import state'),t('ملخص المصانع والتشغيلات المتاحة في هذا العرض','Summary across factories and lots available in this demonstration'));
    const overview=el('div','trace-overview');
    for(const [n,k] of [[tm.recordedLinkReviews,'RECORDED_LINKS'],[tm.partialLinkReviews,'PARTIAL_LINKS'],[tm.unavailableReviews,'TRACE_UNAVAILABLE'],[tm.mappingRequiredReviews,'MAPPING_REQUIRED']])
      add(overview,add(el('div'),el('strong','',number(n)),el('span','',label(k))));
    add(traceSummary,overview,el('p','muted',t('مطابقة أدلة الفحوصات غير المحسومة: ','Unresolved evidence mappings: ')+number(m.unresolvedMappingCount)+' · '+t('مطابقة التتبع المطلوبة: ','Trace mappings required: ')+number(tm.mappingRequiredReviews)));
    const table=el('table');const thead=el('thead');const tr=el('tr');
    for(const name of [t('المصنع','Factory'),t('القطاع','Sector'),t('مقبولة','Accepted'),t('مكررة','Duplicates')]){const th=el('th','',name);th.scope='col';tr.append(th);}
    add(table,add(thead,tr));
    const body=el('tbody');s.imports.forEach(i=>{
      const r=el('tr');const td=el('td','mono',i.factoryId);td.title=t('بصمة الملف: ','File SHA-256: ')+i.fileSha256;
      add(r,td,el('td','',factoryName(i.factoryId)),el('td','',number(i.acceptedRows)),el('td','',number(i.duplicateRows)));body.append(r);
    });table.append(body);
    add(traceSummary,add(el('div','scroll'),table),el('p','muted',t('إجمالي سجلات الاستيراد المكررة: ','Total duplicate import rows: ')+number(m.duplicateImportRows)));
    const limits=panel(t('حدود التشغيل','Operational limitations'),t('ما لم يثبت أو يتصل بعد','What is not established or connected'));
    const limitList=el('div','limits');
    const limitLabels={affectedProductionBatches:['دفعات الإنتاج الفعلية','Actual production batches'],actualExposure:['التعرض الفعلي','Actual exposure'],factoryRiskSeverity:['شدة خطر المصنع','Factory risk severity'],interventionImpact:['أثر التدخل','Intervention impact'],liveApi:['واجهة بيانات حية','Live API'],sharingAuthorization:['صلاحيات مشاركة البيانات','Sharing authorization']};
    for(const [k,v] of Object.entries(limitLabels))add(limitList,add(el('div','limit'),el('span','',t(...v)),badge(label(s.unavailable[k]),'info')));
    add(limits,limitList,el('p','muted',t('حالة السلامة: غير مقيّمة.','Safety conclusion: not assessed.')));
    add(lower,traceSummary,limits);
    add(content,hero,banner);
    if(m.acceptedEvidenceRows===0) {
      add(content,add(el('div','banner'),el('strong','',t('لا توجد أدلة متاحة ضمن نطاق المشاركة','No evidence available within the sharing scope')),
        el('span','',t('لا تسمح هذه الحالة باستنتاج سلامة الغذاء أو عدم وجود مخاطر.','No conclusion about food safety or absence of risk is possible.'))));
    }
    add(content,metrics);
    if(s.plan.dataActions.length) {
      const dataPanel=panel(t('إجراءات استكمال الأدلة','Evidence completion actions'),t('إجراءات مقترحة للمراجعة البشرية','Proposed actions for human review'));
      const actionList=el('ul','action-list');s.plan.dataActions.forEach(a=>actionList.append(el('li','',label(a))));dataPanel.append(actionList);content.append(dataPanel);
    }
    add(content,layout,lower);
    const p=provenance;
    if(connected) {
      add(byId('footer'),el('div','',t('المصدر: محرك FP05C التجريبي — حساب عند الطلب، وليس اتصالاً تشغيلياً.','Source: FP05C synthetic engine — computed on request, not operational integration.')),
        el('div','mono','Computed UTC: '+p.generatedAt),el('div','mono','SHA-256 (serialized data): '+p.dataSha256));
    } else {
      add(byId('footer'),el('div','',t('المصدر: تقرير تحقق محلي محفوظ — ','Source: saved local verification report — ')+p.report+' / '+p.entry),el('div','mono','SHA-256: '+p.sha256));
    }
  }
  if(connected) {
    globalThis.FoodTraceConnectedDashboard=Object.freeze({
      clear(state) {
        model=null;provenance=null;selected=null;connectionState=state==='WAITING'?'WAITING':'INVALID';render();
      },
      present(data,prov) {
        model=null;provenance=null;selected=null;
        try {
          if(!prov||prov.schemaVersion!=='FP06B-v1'||prov.source!=='COMPUTED_ON_REQUEST'||prov.mode!=='DEMONSTRATION'||
            typeof prov.generatedAt!=='string'||!Number.isFinite(Date.parse(prov.generatedAt))||
            !/^[a-f0-9]{64}$/.test(prov.dataSha256))throw Error('Invalid computation provenance');
          model=globalThis.FoodTraceDemoModel.validate(data);
          provenance=prov;connectionState='READY';
          render();return true;
        } catch {model=null;provenance=null;connectionState='INVALID';render();return false;}
      }
    });
  } else {
    try {
      const prov=globalThis.FoodTraceProvenance;
      if(!prov||prov.mode!=='SNAPSHOT_ONLY'||!/^FP05C_R1_\d{8}_\d{6}_\d{3}\.zip$/.test(prov.report)||prov.entry!=='FEDERATION_DEMO.json'||!/^[a-f0-9]{64}$/.test(prov.sha256))throw Error('Invalid provenance');
      model=globalThis.FoodTraceDemoModel.validate(globalThis.FoodTraceSnapshot);provenance=prov;
    }catch(e){console.error('FP06A snapshot rejected:',e);model=null;}
  }
  byId('language').addEventListener('click',()=>{lang=lang==='ar'?'en':'ar';render();
    if(connected)globalThis.dispatchEvent(new Event('foodtrace-language-change'));});
  render();
})();
