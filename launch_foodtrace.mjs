import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import net from 'node:net';
import {runAudit} from './fp11d_audit.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const base='http://127.0.0.1:4181',checkOnly=process.argv.includes('--check-only');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const required=['package.json','package-lock.json','server/pilot/fp11d/resolve-ts.mjs','server/pilot/fp11d/demo_server.mjs','pilot/fp11d/index.html'];
const fail=(code,msg)=>{const e=new Error(msg);e.code=code;throw e;};
async function portOccupied(){return await new Promise(resolve=>{const s=net.connect({host:'127.0.0.1',port:4181});s.setTimeout(1000);s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',()=>{s.destroy();resolve(false);});s.once('timeout',()=>{s.destroy();resolve(false);});});}
function ensureDependencies(){
 if(checkOnly){if(!fs.existsSync(path.join(root,'node_modules')))fail('DEPENDENCIES_MISSING','Local test dependencies are missing.');return;}
 const dir=path.join(root,'node_modules');
 if(fs.existsSync(dir)&&fs.lstatSync(dir).isSymbolicLink())fail('DEPENDENCY_LINK','Refusing to install into a linked dependency directory.');
 const hash=createHash('sha256').update(fs.readFileSync(path.join(root,'package-lock.json'))).digest('hex');
 const marker=path.join(dir,'.foodtrace-lock-sha256');
 if(fs.existsSync(marker)&&fs.readFileSync(marker,'utf8')===hash){console.log('Dependencies already installed.');return;}
 console.log('First-time dependency installation. Internet is required. Please wait...');
 const cmd=process.platform==='win32'?'npm.cmd':'npm';
 const r=spawnSync(cmd,['ci','--no-audit','--no-fund'],{cwd:root,stdio:'inherit',shell:process.platform==='win32'});
 if(r.error||r.status!==0)fail('NPM_INSTALL_FAILED','Dependency installation failed; check your Internet and npm.');
 fs.writeFileSync(marker,hash);
}
let child;
async function main(){
 if(Number(process.versions.node.split('.')[0])<24)fail('NODE_VERSION','Node.js 24 or later is required; Node.js 24 is recommended.');
 for(const f of required)if(!fs.existsSync(path.join(root,f)))fail('FILE_MISSING','Extract the complete release folder before running.');
 if(await portOccupied())fail('PORT_IN_USE','Port 4181 is in use. Close any earlier FoodTrace server window and try again.');
 ensureDependencies();
 console.log('Starting the local FoodTrace synthetic scenario server...');
 child=spawn(process.execPath,['--import','./server/pilot/fp11d/resolve-ts.mjs','./server/pilot/fp11d/demo_server.mjs'],{cwd:root,stdio:checkOnly?'ignore':'inherit',windowsHide:true});
 let spawnIssue=false;child.on('error',()=>{spawnIssue=true;});
 let ready=false;
 for(let i=0;i<80;i++){
   if(spawnIssue||child.exitCode!==null)fail('SERVER_EXITED','The local server exited before becoming ready.');
   try{const r=await fetch(base+'/',{signal:AbortSignal.timeout(1000),redirect:'error'});if(r.ok&&(await r.text()).includes('FoodTrace')){ready=true;break;}}catch{}
   await sleep(250);
 }
 if(!ready)fail('DEMO_CHECK_FAILED','The browser page is not responding as expected.');
 // The exact pre-existing user-device audit: checks page and four scenarios.
 const audit=await runAudit(base);
 console.log('Scenario checks: '+audit.summary.passed+'/'+audit.summary.total);
 for(const c of audit.checks)if(c.status!=='PASS')console.log('Failed: '+c.test);
 if(audit.summary.total!==31||audit.summary.failed!==0)fail('DEMO_CHECK_FAILED','Scenario checks did not pass; the browser was not opened.');
 if(checkOnly){console.log('Live validation passed.');return;}
 console.log('Opening '+base+'/ ...');
 if(process.platform==='win32'){
  const browser=spawn('cmd.exe',['/d','/c','start','','http://127.0.0.1:4181/'],{windowsHide:true,stdio:'ignore'});browser.on('error',()=>console.log('Open the URL manually: '+base+'/'));browser.unref();
 }else console.log('Open in your browser: '+base+'/');
 console.log('Keep this window open during the demonstration. Close it to stop the server.');
 await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});
}
const stop=()=>{if(child&&child.exitCode===null)child.kill();};
process.on('SIGINT',()=>{stop();process.exit(0);});process.on('SIGTERM',()=>{stop();process.exit(0);});process.on('exit',stop);
try{await main();}catch(e){console.error((e.code||'ERROR')+': '+e.message);process.exitCode=1;}finally{stop();}
