# FoodTrace AI — Federation demonstration (FP11D)

**Prototype / نموذج أولي — synthetic data only / بيانات اصطناعية فقط.**

FoodTrace AI is a decision-support layer complementing laboratory, quality and traceability systems. It combines authorized laboratory evidence and recorded material/batch links; supports trace review, collective-risk review and proposed interventions; and demonstrates how evidence provenance can correct duplicate-supported source priorities. It does not replace laboratory testing or make autonomous recall or food-safety decisions.

## Run the standalone demonstration locally

Requirements: Node.js 24 (tested version on the project machine: 24.12.0), npm, and the project lockfile. From the release folder, run `npm ci`, then:

```sh
node --import ./server/pilot/fp11d/resolve-ts.mjs ./server/pilot/fp11d/demo_server.mjs
```

On Windows, double-click `START_FOODTRACE.cmd`. On first launch it installs the locked dependencies (Internet required). It checks the four synthetic scenarios, then opens the browser automatically. The first installation may take several minutes. Node.js 24 must already be installed. Keep the server window open. Stop it from its own window. The standalone demonstration uses synthetic data; do not substitute actual laboratory data or publish it before organizational authorization.

## Netlify deployment (synthetic demonstration only)

Import the GitHub repository in Netlify, select the `main` branch, and use the repository's `netlify.toml` configuration:

- Build: `node --import ./server/pilot/fp11d/resolve-ts.mjs scripts/verify_netlify_demo.mjs`
- Publish directory: `pilot/fp11d`
- Functions directory: `netlify/functions`
- Node.js 24; no database connection or API secrets are needed.

The hosted page calls a read-only scenario function that executes the existing FP11D engines on fixed synthetic fixtures. It accepts only the four scenario names, not submitted factory records. The local adapter verification passed 31/31 checks and all four responses exactly matched direct engine outputs. A successful Netlify deployment and live endpoint verification are separate requirements. Do not use the public demo with real data.

## Four demonstration scenarios

| Scenario | Question | Expected behavior |
|---|---|---|
| Copied evidence | Do repeated reports over-prioritize a source? | A leads reference; B leads group-capped ranking |
| Independent evidence | Does correction retain independent agreement? | Reference and adjusted order agree |
| No detection | What happens without positive evidence? | Insufficient evidence; no ranked candidates |
| Restricted evidence | Are denied data exposed? | Denied records not returned |

The supplied local FP11D audit on 30 Dec 2026 passed 31/31 checks on the original project. These are scenario checks, not field validation, causal proof, or validated contamination probabilities. The independent release candidate also passed the FP11D checks, 31/31 live synthetic scenario checks, frontend and backend typechecks, and the application build on 30 December 2026, as documented in RELEASE_NOTES.md. The launcher repeats the scenario checks at startup.

## Full application

The original application and its backend, migrations, authorization and tests are retained. The FP11D demonstration does not require operating a real laboratory or production database. For full-system configuration, consult sanitized setup notes and configuration source; supply institution-approved credentials through environment variables, never source control. Do not run migrations on production data.

## Arabic summary

يعرض النموذج كيف تصل الأدلة المصرح بها من محركات المختبر والجودة إلى طبقة تتبع وتحليل المخاطر المشتركة، وكيف تتغير أولويات المراجعة عند تكرار الأدلة ذات المنشأ الواحد. يظل القرار النهائي بيد الإنسان. لا تمثل درجات الترتيب احتمالًا مؤكدًا للتلوث، ولا يمثل النموذج اعتمادًا تشغيليًا أو توصية باستدعاء المنتجات.

See [RELEASE_NOTES.md](RELEASE_NOTES.md) for the release boundary and retained evidence.
