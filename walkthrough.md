# Security Summary

**Reviewed Files**: 39
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Untrusted Media & Video Paths | `src/utils/security.ts`, `src/domain/validation.ts` | 69–82, 89–94, 225–231 | `ProductSchema.imageUrl` accepted arbitrary strings and `ApplicationSettingsSchema.manufacturingVideoPath` only checked for non-empty text, allowing `javascript:`, `data:`, protocol-relative `//`, or `..` traversal paths via JSON backup import or settings forms. | Medium | Fixed | Added `isSafeAssetPathOrUrl` in `src/utils/security.ts` blocking control characters, backslashes, `..` traversal, `//`, and non-`http(s)` schemes; enforced it in `ProductSchema`, `ApplicationSettingsSchema`, `ProductImage.tsx`, and `ManufacturingPage.tsx`. |
| Unchecked Backup Cross-References | `src/domain/validation.ts`, `src/repositories/localStorageRepository.ts` | 236–344, 115–252 | `DatabaseBackupSchema` validated records in isolation without checking duplicate IDs/batch numbers or orphaned `productId` references, and `localStorage.setItem` lacked quota-exceeded error handling. | Medium | Fixed | Added `DatabaseBackupSchema.superRefine` to reject case-insensitive duplicate IDs/batch numbers and dangling `productId` links before overwriting storage, and wrapped `localStorage.setItem` in `try/catch`. |
| Async State Validation & Orphaned Records | `src/domain/databaseOperations.ts`, `src/app/AppDataContext.tsx` | 19–237, 88–215 | Validation and uniqueness checks ran inside React `setDb((prev) => ...)` callbacks where thrown errors bypassed form `try/catch` handlers; `updateSettings` skipped schema validation; deleting products/standards left dangling references. | Medium | Fixed | Extracted synchronous pure operations (`databaseOperations.ts`) executed against `dbRef.current`, added synchronous `ApplicationSettingsSchema` enforcement, and added cascade/unlink cleanup on delete and ID rename. |
| Report Search Filter Bypass | `src/domain/reportBuilder.ts` | 99–161, 163–198 | The expiry report returned all `'valid'` batches before evaluating the search filter, and quality report search omitted English `nameEn` fields. | Low | Fixed | Extracted `buildReportData` in `src/domain/reportBuilder.ts`, evaluating search queries across all expiry statuses and English/Arabic product names consistently. |
| Unconfirmed Deletes & Unvalidated Draft Writes | `src/pages/SettingsPage.tsx`, `src/modules/quality/QualityPage.tsx` | 38–76, 174–215 | Settings inputs persisted partial/invalid values on every keystroke, and quality inspection/standard deletions executed immediately without a confirmation dialog. | Low | Fixed | Switched settings inputs to controlled draft state validated via `ApplicationSettingsSchema` on submit, and added `ConfirmDialog` guards for deleting inspections and standards. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| CSV Formula Injection | `src/utils/security.ts` | `escapeCsvCell` strips null bytes, prefixes leading `=`, `+`, `-`, `@`, tab, and carriage return characters with `'`, and quotes fields per RFC 4180 before export in `BatchesPage` and `ReportsPage`. |
| External Standard Links | `src/utils/security.ts`, `src/domain/validation.ts` | `isSafeHttpUrl` restricts `StandardReferenceSchema.sourceUrl` and rendered links to `http:` and `https:` with `rel="noopener noreferrer"`. |
| HTML & Script Execution | `src/` (all views) | All user-entered data renders via React JSX text nodes; static scan confirms zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `window.open`, or `window.alert`. |
| JSON File Upload Guards | `src/utils/security.ts`, `src/pages/SettingsPage.tsx` | `validateBackupFileMetadata` restricts imports to `.json` files under 5 MB (`MAX_BACKUP_IMPORT_BYTES`), parses safely, and validates against `DatabaseBackupSchema` before saving. |
| Deployment Headers & SPA Routing | `netlify.toml` | Sets `X-Content-Type-Options = "nosniff"` and `Referrer-Policy = "strict-origin-when-cross-origin"` with standard SPA fallback to `/index.html`. |
| Dependency Security | `package.json`, `bun.lock` | `bun audit` verified 0 known vulnerabilities across 346 installed packages; no API keys or secrets are stored in client code. |

---

## PoC Verification

### 1. Unsafe Media Path & Traversal in Imported Backup / Settings
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Image / Video Path Validation |
| Impact | Medium |
| Affected File | `src/utils/security.ts:69`, `src/domain/validation.ts:89,225` |
| Test Scenario | Importing a backup JSON containing `imageUrl: "javascript:alert(1)"` or `manufacturingVideoPath: "/../etc/passwd"`, or saving `manufacturingVideoPath: "//evil.example/video.mp4"` in Settings. |

#### How It Was Fixed
Added `isSafeAssetPathOrUrl` to allow only root-relative local asset paths (without `..` segments, `//` protocol-relative prefixes, backslashes, or control characters) or `http:`/`https:` URLs, and enforced it at both schema validation and component rendering layers.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload arrives at `LocalStorageFoodTraceRepository.importValidatedJson` (`src/repositories/localStorageRepository.ts:229`) or `updateSettingsInDb` (`src/domain/databaseOperations.ts:225`) | Input enters Zod validation |
| 2 | `ProductSchema.imageUrl` (`src/domain/validation.ts:89-94`) or `ApplicationSettingsSchema.manufacturingVideoPath` (`src/domain/validation.ts:225-231`) invokes `isSafeAssetPathOrUrl` (`src/utils/security.ts:69-82`) | Rejects `javascript:`, `//evil.example`, and `/../etc/passwd` (`false`) |
| 3 | Validation fails before `this.save(...)` or `commitDb(...)`; additionally `ProductImage.tsx:18` and `ManufacturingPage.tsx:16` re-check `isSafeAssetPathOrUrl` prior to rendering | **Handled Safely** — existing storage remains untouched and unsafe paths never reach `<img>` or `<video>` |

#### Conclusion
**Fix Verified** - Unsafe URLs and traversal paths are blocked synchronously during schema validation and guarded again at render time, verified by automated tests 16, 17, and 18.

---

### 2. Duplicate Identifiers & Orphaned References in JSON Backup Imports
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Record Integrity Bypass on Backup Import |
| Impact | Medium |
| Affected File | `src/domain/validation.ts:236-344` |
| Test Scenario | Importing a backup JSON containing duplicate case-variant product IDs (`DUP-X` and `dup-x`) or a batch referencing `productId: "NON-EXISTENT"`. |

#### How It Was Fixed
Extended `DatabaseBackupSchema` with a `superRefine` pass checking case-insensitive uniqueness of product, batch, standard, inspection, and storage IDs, uniqueness of batch numbers, and existence of referenced `productId` values across batches, inspections, and storage instructions.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Backup JSON string is passed to `importValidatedJson` (`src/repositories/localStorageRepository.ts:229`) | Parsed into candidate object |
| 2 | `DatabaseBackupSchema.safeParse` executes `.superRefine` (`src/domain/validation.ts:246-344`) | Detects duplicate `dup-x` at line 251 and missing `NON-EXISTENT` product at line 281 |
| 3 | `result.success` is `false`; `importValidatedJson` throws localized error at lines 239-244 before `this.save` | **Handled Safely** — corrupted/inconsistent backup is rejected and existing stored records remain intact |

#### Conclusion
**Fix Verified** - Referential integrity and case-insensitive uniqueness are enforced across the entire backup document prior to persistence, verified by automated test 18.

---

### 3. CSV Formula Injection Protection on Batch & Report Exports
#### Summary
| Field | Value |
|---|---|
| Issue Type | Spreadsheet Formula Injection |
| Impact | Medium |
| Affected File | `src/utils/security.ts:7-26` |
| Test Scenario | Exporting a batch or report containing `=CMD("calc")`, `+1+1`, `-2+3`, or `@SUM(A1:A2)` inside a text field. |

#### How It Was Fixed
Every CSV header and cell passes through `escapeCsvCell` inside `buildCsvDocument`, which strips null bytes, prepends a leading apostrophe `'` to cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r`, and doubles internal quotes.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Export action in `ReportsPage.tsx` or `BatchesPage.tsx` calls `buildCsvDocument(headers, rows)` | Iterates over every cell |
| 2 | `escapeCsvCell` checks `/^[=+\-@\t\r]/.test(text)` (`src/utils/security.ts:14`) | Prepends `'` (`'=CMD("calc")`) and escapes quotes |
| 3 | Output downloaded as UTF-8 BOM CSV (`"\'=CMD(""calc"")"`) | **Handled Safely** — spreadsheet applications treat the cell strictly as literal text |

#### Conclusion
**Fix Verified** - Formula-triggering prefixes are neutralized on every exported CSV cell, verified by automated test 16.

---

### 4. Synchronous Duplicate & Referential Validation in Form Mutations
#### Summary
| Field | Value |
|---|---|
| Issue Type | Uncaught Async State-Updater Validation Errors |
| Impact | Medium |
| Affected File | `src/domain/databaseOperations.ts:19-237`, `src/app/AppDataContext.tsx:88-215` |
| Test Scenario | Submitting a new product with case-variant duplicate ID `prd-100` or a batch referencing an unknown product or duplicate batch number `bn-100`. |

#### How It Was Fixed
Moved all mutation and validation logic into pure functions in `src/domain/databaseOperations.ts` and executed them synchronously against `dbRef.current` in `AppDataContext.tsx` before calling `setDb`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | User submits form calling `createProduct` / `createBatch` inside component `try/catch` | Enters `AppDataContext.tsx:112` / `133` |
| 2 | Calls `addProductToDb(dbRef.current, product)` / `addBatchToDb(dbRef.current, batch)` synchronously (`src/domain/databaseOperations.ts:19,82`) | Zod schema & uniqueness check throw synchronously |
| 3 | Caller `catch (err)` receives the `Error` / `ZodError` and displays `formatValidationError` inline without crashing React | **Handled Safely** — invalid mutation is aborted and UI remains interactive |

#### Conclusion
**Fix Verified** - Validation errors are caught deterministically by form error handlers without unhandled render-phase exceptions, verified by automated test 17.
