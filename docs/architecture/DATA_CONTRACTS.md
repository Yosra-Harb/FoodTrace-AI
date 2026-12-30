# FoodTrace AI — Data Contracts & Numerical Precision Specification

**Project:** FoodTrace AI  
**Phase:** G2-A Architecture & Data Contract Hardening  
**Status:** IMPLEMENTED  

---

## 1. Storage Envelope Contract (`StorageEnvelope`)
All persistent database state is encapsulated within a single versioned storage envelope:
```ts
export interface StorageEnvelope {
  storageFormatVersion: number; // Current: 1
  revision: number;             // Monotonically increasing safe integer
  database: FoodTraceDatabase;  // Versioned database payload (schemaVersion: 2)
  integrityMetadata?: {
    fingerprint: string;        // FNV-1a checksum of serialized payload
    timestamp: string;          // ISO-8601 commit timestamp
    serializedBytes: number;    // Payload byte size
  };
}
```

---

## 2. Canonical Decimal Quantity Contract (FT-014)
To prevent floating-point rounding errors and silent precision loss:
- **Raw Input Validation**: Decimal quantities entered in batch production and distribution forms are validated as raw strings against unit-specific precision rules before conversion.
- **Atomic Ticks (BigInt)**: Continuous mass and volume values are scaled to non-negative integer atomic ticks (e.g. milligrams or microliters) using pure integer arithmetic (BigInt multiplication).
- **Count-Based Units**: Units and cartons enforce strict integer-only validation (`maxDecimals: 0`, minimum 1).
- **PostgreSQL NUMERIC Mapping**: In the future PostgreSQL backend, quantities will be stored using `NUMERIC(15, 6)` for mass/volume and `INTEGER` for count-based units to ensure exact decimal representation without binary floating-point drift.

---

## 3. Database Schema Version 2
Enforces strict Zod validation invariants across products, batches, standards, inspections, storage instructions, application settings, and audit trails.

---
*Signed, Principal Software Architect & Data Integrity Specialist (FoodTrace AI)*
