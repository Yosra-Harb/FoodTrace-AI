# FP10A-G1 — synthetic PostgreSQL integration candidate

Scope: additive test-only adapter, separate from FP09 browser/HTTP and operation routes. No dependencies or production migration changes.
The exact FP09 set of 186 source files and 595 regression tests is preserved.

## Data path
Disposable schema in the dedicated loopback test database, using the current 12 migrations; fixture-only store `fp10a_test_evidence` holds bounded fictional CSV and reviewed fictional canonical mappings, bound to tenant and material lot with composite FK. Existing tables supply materials, products, batches, consumption and historical distribution. Fixed cohort DEMO-A/B; DEMO-C is an isolation control even if a fictional grant is supplied for it.

The adapter opens one read-only repeatable-read transaction on one client, checks connected database, role, schema and search path, evaluates fictional grants before each tenant read, validates the stored CSV with the existing importer, passes validated rows/mappings to the existing risk and intervention engine, and passes separately authorized links to the existing tenant-local TraceabilityQueryService and trace projection. No cache or fallback. Read cleanup must be acknowledged before results return; failed client is destroyed. No operational identities, data, HTTP/API routes or writes. Historical fixture inserts are not operational approval paths.

## Expected verification
595 prior tests + 10 new real PostgreSQL tests = 605, with no failed or skipped tests; both typechecks/build; original hashes unchanged and 3 additive file hashes match. No Git commit. Actual evidence comes from the local user's verification report, not this document.
Baseline expects two evidence rows, one unconfirmed collective candidate and two recorded candidate batches with one recorded active distribution each. Changing evidence or consumption must change computed results. Revocation, missing trace grant, absent grants, malformed evidence, mismatched local lot, wrong schema, unavailable connection, archived factory and cross-tenant FK constraint are exercised.

## Deliberate limitations
The test database is the already-established dedicated test target, not a new operational database. The suite creates and drops its own randomly named schema. The new storage is only a fixture table, not a durable evidence ledger or consent system. Grants and canonical mappings are fictional; no laboratory verification, real-world severity, exposure, intervention impact, safety, recall, or production acceptance. No real federation API or dashboard changes in this stage. The next stage may connect an explicitly synthetic display once this gate passes; operational sharing requires independently verified durable authorization and evidence provenance.
