import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createFederationDemoHttp } from './federationDemoHttp.mjs';
import { buildFederationTraceDemo } from './federationTraceDemo';

async function verify() {
  assert.equal(process.argv.length, 3, 'Pass the fresh engine export path');
  const expected = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
  let calls = 0;
  const server = createFederationDemoHttp(async () => {
    calls++;
    return buildFederationTraceDemo();
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const html = await fetch(base + '/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /connected\.js/);
    for (let i = 0; i < 2; i++) {
      const res = await fetch(base + '/api/demo/refresh', { headers: { 'X-FoodTrace-Demo': 'FP06B' } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const result = await res.json();
      assert.equal(result.schemaVersion, 'FP06B-v1');
      assert.equal(result.mode, 'DEMONSTRATION');
      assert.equal(result.source, 'COMPUTED_ON_REQUEST');
      assert.deepStrictEqual(result.data, expected);
      assert.equal(result.dataSha256, createHash('sha256').update(JSON.stringify(result.data)).digest('hex'));
    }
    assert.equal(calls, 2);
    console.log('PASS: two real FP05C engine calls via loopback HTTP match the fresh synthetic export, with correct integrity digests and no cache fallback.');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
verify().catch((err: unknown) => {
  console.error('FP06B real loopback verification failed:', err instanceof Error ? err.message : 'unknown error');
  process.exitCode = 1;
});
