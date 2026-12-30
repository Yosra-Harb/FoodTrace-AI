import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildScenario,scenarios} from './scenario.mjs';
const assets=new Map([['/',['index.html','text/html; charset=utf-8']],['/demo.js',['demo.js','text/javascript; charset=utf-8']],['/demo.css',['demo.css','text/css; charset=utf-8']]].map(([route,[file,type]])=>[route,{type,body:readFileSync(new URL('../../../pilot/fp11d/'+file,import.meta.url))}]));
export function createDemoServer(){
 return createServer(async(req,res)=>{
  const send=(status,type,body)=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none';script-src 'self';style-src 'self';connect-src 'self';base-uri 'none';frame-ancestors 'none';form-action 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(body)};
  const json=(status,data)=>send(status,'application/json; charset=utf-8',JSON.stringify(data));
  const host='127.0.0.1:'+req.socket.localPort;
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host||req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))return json(403,{error:'LOCAL_ONLY'});
  if(req.method!=='GET')return json(405,{error:'READ_ONLY'});
  if(req.headers['transfer-encoding']||req.headers['content-length']&&req.headers['content-length']!=='0')return json(400,{error:'BODY_NOT_ALLOWED'});
  const asset=assets.get(req.url);if(asset)return send(200,asset.type,asset.body);
  const m=/^\/api\/scenario\?mode=([a-z-]+)$/.exec(req.url);
  if(!m||!scenarios.includes(m[1]))return json(404,{error:'NOT_FOUND'});
  if(req.headers['x-foodtrace-demo']!=='FP11D')return json(403,{error:'DEMO_HEADER_REQUIRED'});
  try{return json(200,await buildScenario(m[1]));}catch{return json(503,{error:'DEMO_UNAVAILABLE'});}
 });
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const server=createDemoServer();server.listen(4181,'127.0.0.1',()=>console.log('FoodTrace FP11D synthetic review: http://127.0.0.1:4181/'));server.on('error',()=>{console.error('Local port 4181 unavailable');process.exitCode=1;});
}
