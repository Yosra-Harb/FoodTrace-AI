/* Local-only synthetic input and read display. Never mount on the operational app. */
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import '../../pilot/federation-dashboard/postgres-model.js';

const assets={
  '/':['interactive.html','text/html; charset=utf-8'],
  '/dashboard.css':['dashboard.css','text/css; charset=utf-8'],
  '/connected.css':['connected.css','text/css; charset=utf-8'],
  '/interactive.css':['interactive.css','text/css; charset=utf-8'],
  '/postgres-model.js':['postgres-model.js','text/javascript; charset=utf-8'],
  '/interactive-dashboard.js':['interactive-dashboard.js','text/javascript; charset=utf-8']
};
const policy="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BYTES=262144,MAX_INPUT=2048;
export function createInteractiveDemoHttp(build,save,timeoutMs=5000){
  if(typeof build!=='function'||typeof save!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw Error('Invalid configuration');
  const loaded=new Map(Object.entries(assets).map(([route,[file,type]])=>[route,{type,body:readFileSync(new URL('../../pilot/federation-dashboard/'+file,import.meta.url))}]));
  let active=false;
  const server=createServer(async(req,res)=>{
    for(const [k,v] of Object.entries({'Cache-Control':'no-store','Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'}))res.setHeader(k,v);
    const respond=(code,type,body)=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(code,{'Content-Type':type,'Content-Length':Buffer.byteLength(body)});res.end(body);}};
    const json=(code,body)=>respond(code,'application/json; charset=utf-8',JSON.stringify(body));
    const err=(code,error)=>json(code,{error});
    const host='127.0.0.1:'+req.socket.localPort;
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||(req.headers.origin!==undefined&&req.headers.origin!=='http://'+host)||(req.headers['sec-fetch-site']!==undefined&&!['same-origin','none'].includes(req.headers['sec-fetch-site'])))return err(403,'DEMO_LOCAL_ONLY');
    const read=req.method==='GET'&&req.url==='/api/postgres-demo/refresh';
    const write=req.method==='POST'&&req.url==='/api/interactive-demo/evidence';
    if(!read&&!write){
      if(req.method!=='GET')return err(405,'METHOD_NOT_ALLOWED');
      if(req.headers['transfer-encoding']!==undefined||(req.headers['content-length']!==undefined&&req.headers['content-length']!=='0'))return err(400,'BODY_NOT_ALLOWED');
      const asset=loaded.get(req.url);return asset?respond(200,asset.type,asset.body):err(404,'NOT_FOUND');
    }
    if(req.headers['x-foodtrace-demo']!=='FP10A-G3')return err(403,'DEMO_HEADER_REQUIRED');
    if(write&&(req.headers.origin!=='http://'+host||req.headers['sec-fetch-site']!==undefined&&req.headers['sec-fetch-site']!=='same-origin'))return err(403,'DEMO_LOCAL_ONLY');
    if(read&&(req.headers['transfer-encoding']!==undefined||(req.headers['content-length']!==undefined&&req.headers['content-length']!=='0')))return err(400,'BODY_NOT_ALLOWED');
    if(write&&(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')||req.headers['transfer-encoding']!==undefined||!/^\d+$/.test(req.headers['content-length']||'')||Number(req.headers['content-length'])<1||Number(req.headers['content-length'])>MAX_INPUT))return err(400,'INVALID_BODY');
    if(active)return err(503,'DEMO_BUSY');
    active=true;
    let timer,timedOut=false;
    try{
      const work=Promise.resolve().then(async()=>{
        if(read){
          const data=await build();
          globalThis.FoodTracePostgresModel.validate(data);
          const envelope={schemaVersion:'FP10A-G2-envelope-v1',source:'FRESH_POSTGRESQL_REVIEW',generatedAt:new Date().toISOString(),dataSha256:createHash('sha256').update(JSON.stringify(data)).digest('hex'),data};
          if(Buffer.byteLength(JSON.stringify(envelope))>MAX_BYTES)throw Error('TOO_LARGE');
          return {code:200,body:envelope};
        }
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>MAX_INPUT)throw Error('INVALID_BODY');chunks.push(chunk);}
        if(bytes!==Number(req.headers['content-length']))throw Error('INVALID_BODY');
        let input;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw Error('INVALID_BODY');}
        if(timedOut)throw Error('TIMEOUT');
        const saved=await save(input);
        if(saved?.status!=='SAVED')throw Error('UNCONFIRMED_WRITE');
        return {code:201,body:{status:'SAVED'}};
      });
      work.then(()=>{active=false;},()=>{active=false;});
      const result=await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>{timedOut=true;reject(Error('TIMEOUT'));},timeoutMs);})]);
      return json(result.code,result.body);
    }catch(e){
      if(['INVALID_BODY','INVALID_DEMO_INPUT','DEMO_LIMIT_OR_INVALID_STORE'].includes(e?.message))return err(400,'INVALID_DEMO_INPUT');
      if(e?.message==='DUPLICATE_DEMO_RECORD')return err(409,'DUPLICATE_DEMO_RECORD');
      return err(503,write?'SAVE_NOT_CONFIRMED':'DEMO_UNAVAILABLE');
    }finally{clearTimeout(timer);}
  });
  server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=2000;server.maxConnections=16;
  return server;
}
