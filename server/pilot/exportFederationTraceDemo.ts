import { writeFileSync } from 'node:fs';
import { buildFederationTraceDemo } from './federationTraceDemo';

async function main() {
  const output=process.argv[2];
  if (!output || process.argv.length !== 3) throw new Error('Provide one new output JSON path');
  const data=await buildFederationTraceDemo();
  writeFileSync(output,JSON.stringify(data,null,2)+'\n',{encoding:'utf8',flag:'wx'});
  console.log('Synthetic risk and trace demo generated; not operational data.');
}
main().catch(()=>{console.error('Synthetic trace demo failed');process.exitCode=1;});
