# FoodTrace AI — Federation prototype release

## Scope
Use START_FOODTRACE.cmd on Windows (Node.js 24 must be installed; Internet is required for the first dependency installation). It runs the four synthetic scenarios and opens the browser when the checks pass. See README_UNION.md. No actual factory or laboratory data, production access, or food-safety approval is provided.

## Evidence and release boundary
On 30 December 2026 the independent candidate passed all five checks: FP11D tests, 31/31 live synthetic scenario checks, frontend typecheck, backend typecheck and application build. The complete local project and its original test evidence remain preserved. This distribution omits three internal test files with unclassified test credential literals, not application engines or the FP11D demonstration test. The omitted files are interactiveDemoHttp.test.mjs, backend.unit.test.ts and postgres.integration.test.ts. The wider regression and integration suite is therefore not complete in this distribution. Do not claim an industrial safety certification or production readiness.

This public distribution is limited to the synthetic-data demonstration and sanitized project files. Do not publish any operational data or credentials. Real-data pilots must use an authorized private environment.
