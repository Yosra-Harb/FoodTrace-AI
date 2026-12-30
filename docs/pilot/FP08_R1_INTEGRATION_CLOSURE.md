# FP08-R1 — synthetic integration correction

Fixes the reproduced HTTP 503 for a valid single-source result after grant revocation and for a valid empty result when no sharing grants exist. The existing engine already computed both correctly. The presentation boundary admits every FP03A-v1 state, checks signal/evidence and recommendation consistency, and validates the exact aggregate data actions implied by zero/partially mapped evidence. The dashboard explains no evidence or no factory data without implying absence of risk or safety. Unexpected DTO fields, unknown actions, wrong states, scope or safety claims remain rejected.

This includes the original FP08 candidate (four files): synthetic evidence overrides, authorization filtering, and four integrated engine assertions. The FP07A-R1 sharing core is a required baseline. The real operational app, database schema, auth, and HTTP boundary are not changed. Only fictional data, in-memory scope decisions and stdout audit events are supported.

Five CLI-only fixed scenarios are available on the local server, e.g.
```
.\node_modules\.bin\tsx.cmd server/pilot/runFederationDemoServer.ts baseline
.\node_modules\.bin\tsx.cmd server/pilot/runFederationDemoServer.ts mixed-result
.\node_modules\.bin\tsx.cmd server/pilot/runFederationDemoServer.ts revoked-factory
.\node_modules\.bin\tsx.cmd server/pilot/runFederationDemoServer.ts no-grants
.\node_modules\.bin\tsx.cmd server/pilot/runFederationDemoServer.ts trace-restricted
```
Run one at a time, stop with Ctrl+C, open or refresh http://127.0.0.1:4178/. No HTTP scenario selection, grant editing, actual identity, or database integration. Default is baseline.

Verification: previous 42 Node tests plus 10 new real-engine HTTP and DOM-harness tests. Expected 292 backend Vitest unit tests (268 FP06B + 13 sharing core + 7 governed demo + 4 FP08), 203 original frontend tests, both typechecks and app build. The installer compares fresh baseline export with the existing snapshot. PostgreSQL integration tests and real browser acceptance are intentionally reserved for final FP09 after confirming the dedicated test database. Do not claim production authorization or regulatory compliance.
