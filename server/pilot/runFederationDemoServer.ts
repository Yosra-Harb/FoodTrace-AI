import { createFederationDemoHttp } from './federationDemoHttp.mjs';
import { buildDemoScenario, DEMO_SCENARIOS, isDemoScenario } from './federationDemoScenario';

// Deliberately fixed to loopback; never mount on the operational Express app.
// Only fixed fictional configurations selected at startup, not HTTP-controlled grants or tenants.
const args = process.argv.slice(2);
const scenario = args[0] ?? 'baseline';
if (args.length > 1 || !isDemoScenario(scenario)) {
  console.error('Choose one synthetic scenario: ' + DEMO_SCENARIOS.join(', '));
  process.exitCode = 1;
} else {
  const server = createFederationDemoHttp(() => buildDemoScenario(scenario, Date.now(), event =>
    console.info(JSON.stringify({kind: 'SYNTHETIC_SHARING_DECISION', scenario, ...event}))));
  server.on('error', () => {
    console.error('FP08-R1 local demonstration server failed to start. Check whether port 4178 is in use.');
    process.exitCode = 1;
  });
  server.listen(4178, '127.0.0.1', () => {
    console.log('FP08-R1 synthetic engine demonstration: http://127.0.0.1:4178/');
    console.log('Scenario: ' + scenario + '. Local only. No real factory data. Press Ctrl+C to stop.');
  });
}
