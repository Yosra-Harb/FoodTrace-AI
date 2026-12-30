// Verify the actual handler and public static UI without external hosting.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import handler from '../netlify/functions/scenario.mjs';
import { buildScenario, scenarios } from '../server/pilot/fp11d/scenario.mjs';
import { runAudit } from '../fp11d_audit.mjs';
const fixtureRoot = new URL('../pilot/fp11d/', import.meta.url);
const marker = {'x-foodtrace-demo':'FP11D'};
const assets = new Map([['/', ['index.html','text/html']],['/demo.js',['demo.js','text/javascript']],['/demo.css',['demo.css','text/css']]]);
const server = createServer(async (req,res)=>{
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (assets.has(url.pathname) && req.method==='GET') {
      const [file,type] = assets.get(url.pathname);
      res.writeHead(200, {'Content-Type':type+'; charset=utf-8'});
      res.end(await readFile(new URL(file,fixtureRoot)));
      return;
    }
    if(url.pathname!=='/api/scenario') {res.writeHead(404);res.end();return;}
    const result = await handler(new Request(url,{method:req.method,headers:req.headers}));
    res.writeHead(result.status,Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {res.writeHead(500);res.end();}
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
try {
  const endpoint='http://127.0.0.1:'+server.address().port;
  const audit=await runAudit(endpoint);
  assert.equal(audit.summary.total,31);
  assert.equal(audit.summary.failed,0,JSON.stringify(audit.checks.filter(x=>x.status==='FAIL')));
  for(const mode of scenarios) {
    assert.deepEqual(audit.scenarios[mode],await buildScenario(mode));
    console.log('Exact engine output matched:', mode);
  }
  const valid=endpoint+'/api/scenario?mode=copied';
  assert.equal((await fetch(valid)).status,403);
  assert.equal((await fetch(endpoint+'/api/scenario?mode=invalid',{headers:marker})).status,404);
  assert.equal((await fetch(valid+'&other=1',{headers:marker})).status,404);
  assert.equal((await fetch(valid,{method:'POST',headers:marker})).status,405);
  assert.equal((await fetch(endpoint+'/demo.js')).status,200);
  assert.equal((await fetch(endpoint+'/demo.css')).status,200);
  console.log('NETLIFY_ADAPTER_LOCAL_PASS', JSON.stringify(audit.summary));
  console.log('4 exact scenario matches, 4 rejected invalid requests, 2 assets available.');
} finally {server.close(); await once(server,'close');}
