import { writeFileSync } from 'node:fs';
import { buildFederationDemo } from './federationDemo';
const output = process.argv[2];
if (!output || process.argv.length !== 3) throw new Error('Provide one new output JSON path');
writeFileSync(output, JSON.stringify(buildFederationDemo(), null, 2)+'\n', {encoding:'utf8',flag:'wx'});
console.log('Synthetic demo JSON generated; not operational data.');
