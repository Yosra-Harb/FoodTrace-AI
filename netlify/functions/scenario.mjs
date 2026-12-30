// Public, read-only synthetic demonstration. Never accepts operational data,
// identity grants, or database connections from the browser.
import { buildScenario, scenarios } from '../../server/pilot/fp11d/scenario.mjs';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (status, data) => new Response(JSON.stringify(data), { status, headers });

export default async function handler(request) {
  if (request.method !== 'GET') return json(405, {error:'READ_ONLY'});
  if (request.headers.get('transfer-encoding') ||
      (request.headers.has('content-length') && request.headers.get('content-length') !== '0') ||
      request.body !== null) return json(400, {error:'BODY_NOT_ALLOWED'});
  const params = new URL(request.url).searchParams;
  const mode = params.get('mode');
  if ([...params].length !== 1 || !scenarios.includes(mode)) return json(404, {error:'NOT_FOUND'});
  // Protocol marker, not authentication. All supported responses contain synthetic data only.
  if (request.headers.get('x-foodtrace-demo') !== 'FP11D') return json(403, {error:'DEMO_HEADER_REQUIRED'});
  try {
    return json(200, await buildScenario(mode));
  } catch {
    return json(503, {error:'DEMO_UNAVAILABLE'});
  }
}
