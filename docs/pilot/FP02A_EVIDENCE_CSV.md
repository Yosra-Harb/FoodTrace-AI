# FP-02A: local evidence import preview v1

`previewPilotEvidenceCsv` is a pure validation and normalization service. It accepts UTF-8 comma CSV (Excel export, optional BOM, LF/CRLF, quoted fields, no embedded line breaks). Header order is exact; maximum 256 KiB / 1,000 records. The trusted caller supplies factory context outside the file. IDs are case-sensitive opaque ASCII tokens, not verified global identities. Times are UTC ISO 8601 with seconds and optional three-digit milliseconds. Outcomes are laboratory claims DETECTED, NOT_DETECTED, INCONCLUSIVE, not food safety decisions. Invalid rows reject the whole file, with line and code, not raw values. Exact repetitions under the same source-system / record-ID pair are collapsed within a file; conflicting versions reject the file. Cross-file and cross-source deduplication, identity mapping and evidence independence are later work. SHA-256 is integrity provenance, NOT anonymization or a signature. All rows remain UNVERIFIED_IMPORT. No network, database writes, privileges, automatic release/hold, or new API. No direct .xlsx parser; use CSV UTF-8 export. No real factory data in uploaded test reports.

Synthetic example:

```csv
sourceSystem,recordId,supplierId,materialId,supplierLotId,sampleId,labId,reportId,testCode,methodCode,sampledAt,reportedAt,outcome
ERP1,REC1,SUP1,SESAME,LOT1,SAMPLE1,LAB1,REPORT1,SALMONELLA,METHOD1,2026-12-01T08:00:00Z,2026-12-02T08:00:00Z,DETECTED
```

Next: authenticated import preview, verified identifier mapping, controlled sharing policy and evidence reconciliation before operational or federation use.
