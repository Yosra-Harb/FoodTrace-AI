# FoodTrace AI — PostgreSQL Backend Architecture Proposal

**Project:** FoodTrace AI  
**Phase:** G2-A Architecture & Data Contract Hardening  
**Status:** DESIGN PROPOSAL (Future G3 Implementation)  

---

## 1. Relational Database Architecture (PostgreSQL)
- **Database Engine**: PostgreSQL 16+ with `pgcrypto` for UUID generation.
- **Tables**:
  - `tenants` (Multi-tenant factory isolation).
  - `products` (Product catalog, net weight, nutritional profile JSONB, quality reference IDs).
  - `batches` (Production lots, quantities as `NUMERIC(15, 6)`, quality status, expiration).
  - `distributions` (Batch distribution records, exact quantities, void/correction lifecycle).
  - `standards` (Regulatory quality criteria and requirements).
  - `inspections` (Quality inspection records, checklist outcomes, corrective actions).
  - `storage_instructions` (Environmental storage requirements).
  - `audit_trail` (Append-only immutable event logs with actor, timestamp, change diffs).

---

## 2. API & Transactional Design
- **Versioned REST API (`/api/v1/*`)**: Express / Node.js or NestJS backend exposing REST endpoints matching `IFoodTraceRepository`.
- **Optimistic Concurrency Control (OCC)**: Using `revision` columns on all tables to detect and reject stale writes.
- **Server-Side Validation**: Re-running all domain validation engines (`batchIntegrity`, `qualityIntegrity`) on the backend prior to committing transactions.
- **Multi-Tenant Factory Isolation**: Enforcing `tenant_id` row-level security (RLS) policies on all tables.
- **Backup & Recovery**: Daily automated pg_dump snapshots and point-in-time recovery (PITR).

---
*Signed, Principal Software Architect (FoodTrace AI)*
