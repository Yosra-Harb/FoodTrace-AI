/* FP06B: separate, loopback-only, read-only synthetic service. Not a production route. */
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import '../../pilot/federation-dashboard/model.js';
import '../../pilot/federation-dashboard/connection-model.js';

const assets={
  '/':['connected.html','text/html; charset=utf-8'],
  '/dashboard.css':['dashboard.css','text/css; charset=utf-8'],
  '/connected.css':['connected.css','text/css; charset=utf-8'],
  '/model.js':['model.js','text/javascript; charset=utf-8'],
  '/dashboard.js':['dashboard.js','text/javascript; charset=utf-8'],
  '/connection-model.js':['connection-model.js','text/javascript; charset=utf-8'],
  '/connected.js':['connected.js','text/javascript; charset=utf-8']
};
const policy="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BYTES=262144;
const rawHash=payload=>createHash('sha256').update(payload,'utf8').digest('hex');

export function createFederationDemoHttp(build,timeoutMs=5000) {
  if(typeof build!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw Error('Invalid demo configuration');
  const loaded=new Map(Object.entries(assets).map(([route,[file,type]])=>[route,{type,body:readFileSync(new URL('../../pilot/federation-dashboard/'+file,import.meta.url))}]));
  let active=false;
  const server=createServer(async(req,res)=>{
    // All responses (including errors) share these security headers.
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',policy);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const respond=(code,type,body)=>{
      if(res.destroyed||res.writableEnded)return;
      res.writeHead(code,{'Content-Type':type,'Content-Length':Buffer.byteLength(body)});
      res.end(body);
    };
    const error=(code,name)=>respond(code,'application/json; charset=utf-8',JSON.stringify({error:name}));
    const host='127.0.0.1:'+req.socket.localPort;
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||
      (req.headers.origin!==undefined&&req.headers.origin!=='http://'+host)||
      (req.headers['sec-fetch-site']!==undefined&&!['same-origin','none'].includes(req.headers['sec-fetch-site'])))return error(403,'DEMO_LOCAL_ONLY');
    if(req.method!=='GET') {res.setHeader('Allow','GET');return error(405,'METHOD_NOT_ALLOWED');}
    if(req.headers['transfer-encoding']!==undefined||(req.headers['content-length']!==undefined&&req.headers['content-length']!=='0'))return error(400,'REQUEST_BODY_NOT_ALLOWED');
    if(req.url==='/api/demo/refresh'){
      if(req.headers['x-foodtrace-demo']!=='FP06B')return error(403,'DEMO_HEADER_REQUIRED');
      if(active)return error(503,'DEMO_BUSY');
      active=true;
      // Do not unlock on a timeout until the actual computation settles.
      const work=Promise.resolve().then(()=>build());
      work.then(()=>{active=false;},()=>{active=false;});
      let timer;
      try {
        const data=await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout')),timeoutMs);})]);
        globalThis.FoodTraceConnectionModel.validateData(data);
        const serialized=JSON.stringify(data);
        const envelope=JSON.stringify({schemaVersion:'FP06B-v1',mode:'DEMONSTRATION',source:'COMPUTED_ON_REQUEST',generatedAt:new Date().toISOString(),dataSha256:rawHash(serialized),data});
        if(Buffer.byteLength(envelope)>MAX_BYTES)throw Error('Size');
        return respond(200,'application/json; charset=utf-8',envelope);
      }catch{return error(503,'DEMO_UNAVAILABLE');}finally{clearTimeout(timer);}
    }
    const asset=loaded.get(req.url);
    if(!asset)return error(404,'NOT_FOUND');
    return respond(200,asset.type,asset.body);
  });
  server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=2000;server.maxConnections=16;
  return server;
}
