/* Loopback-only synthetic UI: no snapshot fallback, storage, retries or production transport. */
(() => {
  'use strict';
  const refresh=document.getElementById('refresh'),status=document.getElementById('connection-status'),title=document.getElementById('connection-title');
  const ui=globalThis.FoodTraceConnectedDashboard;
  let state='WAITING',busy=false,generatedAt='';
  const t=(ar,en)=>document.documentElement.lang==='ar'?ar:en;
  const validOrigin=()=>location.protocol==='http:'&&location.hostname==='127.0.0.1'&&location.port==='4178'&&location.pathname==='/';
  function update() {
    title.textContent=t('محرك تجريبي محلي — لا بيانات تشغيلية','Local synthetic engine — no operational data');
    refresh.textContent=busy?t('جاري الحساب…','Computing…'):t('إعادة الحساب','Recompute');
    refresh.disabled=busy||!validOrigin();
    status.textContent=state==='READY'?t('تم الحساب والتحقق: ','Computed and validated: ')+generatedAt:
      state==='WAITING'?t('جاري طلب المخرجات؛ لا توجد نتائج قديمة معروضة.','Requesting results; no stale data displayed.'):
      t('لم تصل نتائج تجريبية صالحة. تحققي من الخادم ثم أعيدي الحساب.','No valid synthetic result. Check the server and recompute.');
  }
  async function digest(value) {
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  }
  async function compute() {
    if(busy)return;
    if(!validOrigin()){state='INVALID';ui.clear('INVALID');update();return;}
    busy=true;state='WAITING';generatedAt='';ui.clear('WAITING');update();
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),8000);
    try {
      const response=await fetch('/api/demo/refresh',{method:'GET',headers:{'X-FoodTrace-Demo':'FP06B'},credentials:'omit',cache:'no-store',redirect:'error',signal:controller.signal});
      if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||''))throw Error('Unavailable result');
      const sizeHeader=response.headers.get('content-length');
      if(sizeHeader!==null&&(!/^\d+$/.test(sizeHeader)||Number(sizeHeader)>262144))throw Error('Response too large');
      if(!response.body)throw Error('Response body missing');
      const reader=response.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
      let size=0,text='';
      try {
        while(true){
          const {value,done}=await reader.read();if(done)break;
          size+=value.byteLength;
          if(size>262144){await reader.cancel();throw Error('Response too large');}
          text+=decoder.decode(value,{stream:true});
        }
        text+=decoder.decode();
      }finally{reader.releaseLock();}
      const result=await globalThis.FoodTraceConnectionModel.verify(JSON.parse(text),digest);
      if(!ui.present(result.data,result.provenance))throw Error('Presentation rejected');
      generatedAt=result.provenance.generatedAt;state='READY';
    } catch {state='INVALID';generatedAt='';ui.clear('INVALID');}
    finally {clearTimeout(timer);busy=false;update();}
  }
  refresh.addEventListener('click',compute);
  globalThis.addEventListener('foodtrace-language-change',update);
  compute();
})();
