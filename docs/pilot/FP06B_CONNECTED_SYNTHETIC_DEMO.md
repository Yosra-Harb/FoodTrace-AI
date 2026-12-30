# FP06B — Local connected synthetic federation dashboard

This stage adds a **loopback-only demonstration service**, not an operational federation API. The existing FP05C builder is invoked afresh by GET /api/demo/refresh. It accepts no case, tenant, query, body or external data input, uses no database and is not mounted in the existing Express application. No credentials, authorization, sharing permission or operational safety decision is implemented. The service must not be exposed on a network or deployed.

Start from the project root (existing dependencies):
```
.\node_modules\.bin\tsx.cmd server/pilot/runFederationDemoServer.ts
```
Open http://127.0.0.1:4178/ in a local browser. Press Recompute to call the same FP05C builder again. A timestamp and digest identify the serialized computed result, not signatures or proof of laboratory validity. The fictional fixtures are deterministic; identical values on repeated computations are expected. Stop the service with Ctrl+C.

Boundary: fixed loopback listener, exact Host, Origin and Fetch-Site checks, custom request header, no CORS, GET-only, explicit path/asset allowlist, no cache, content security policy, generic errors, bounded responses, single in-flight engine computation and timeout. This is defense in depth for a local demo, not authentication or production-grade availability. No automatic retry; timeout does not release the in-flight slot until computation settles. Only the fixed FP05C synthetic DTO is accepted: presentation model consistency, exact field sets, unverified scope, operational limitations and allowed fixed recommendation identifiers. A returned digest demonstrates byte-level integrity of the serialized JSON, not authentication.

The connected HTML intentionally does not load snapshot.js or provenance.js. The existing FP06A offline index remains usable; only the dashboard renderer is adapted to distinguish connected and offline state. During pending or failed refresh, connected mode clears all previous results and never substitutes the offline snapshot. The client validates the envelope, digests, scope, schema and model; it limits streamed response bytes. English/Arabic toggling and review filter remain.

Verification: 16 previous FP06A tests and 26 new HTTP/connection/model/DOM-harness tests; actual loopback HTTP with fixture covers on-demand execution, header and method rejections, path allowlist, invalid and oversized DTOs, failed/timed-out/concurrent computation, no-cache and fresh digest. Separate TypeScript verification invokes the real FP05C engine twice via an ephemeral loopback listener and compares both with a new exporter result. Unit, frontend, server typecheck and build regression checks are run by the installer. No PostgreSQL integration tests invoked. Browser rendering and manual interactions remain separate from the Node DOM harness.

FP07 must design explicit factory/federation consent, roles, grants, purpose-bound views, revocation, audit and data minimization before any real data sharing; do not turn this isolated demonstration endpoint into a production endpoint.
