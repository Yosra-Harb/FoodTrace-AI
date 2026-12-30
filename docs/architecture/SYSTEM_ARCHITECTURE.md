# FoodTrace AI — System Architecture Specification

**Project:** FoodTrace AI  
**Phase:** G2-A Architecture & Data Contract Hardening  
**Status:** IMPLEMENTED  

---

## 1. Architectural Layers

FoodTrace AI adheres to a strict clean architecture separating presentation, application services, domain engines, repository abstractions, and infrastructure adapters:

1. **Presentation Layer (React UI & Tailwind CSS)**:
   - Located in `/src/modules/` and `/src/components/`.
   - Handles rendering, bilingual state (Arabic RTL / English LTR), form validation inputs, and user navigation.
   - Completely decoupled from direct database or LocalStorage API calls.

2. **Application State & Services Layer (`AppDataContext.tsx`)**:
   - Manages global state (`FoodTraceDatabase`), transaction coordination, external modification detection, and recovery mode management.
   - Coordinates user intent with domain operation functions and repository persistence.

3. **Domain Engines (`/src/domain/`)**:
   - Pure TypeScript business logic engines (`batchIntegrity.ts`, `qualityIntegrity.ts`, `nutritionEngine.ts`, `reportBuilder.ts`, `databaseOperations.ts`, `validation.ts`).
   - Completely independent of React, browser APIs, and external UI frameworks.
   - Enforces batch mass balance, inspection workflow rules, nutritional calculations, and Zod schema invariants.

4. **Repository Abstraction (`IFoodTraceRepository`)**:
   - Defined in `/src/repositories/types.ts`.
   - Decouples storage persistence from application logic, enabling seamless migration from the current browser `LocalStorageFoodTraceRepository` adapter to a future PostgreSQL REST API adapter.

5. **Infrastructure Adapters (`/src/repositories/localStorageRepository.ts`)**:
   - Implements `IFoodTraceRepository` using browser `LocalStorage` with atomic `StorageEnvelope` serialization, legacy migration, structural schema validation, and recovery handling.

---

## 2. Dependency Boundaries & Rules
- **Rule 1**: Domain logic MUST NOT import React or browser-specific APIs (`window`, `localStorage`).
- **Rule 2**: Presentation components MUST NOT directly execute database manipulation or storage operations; all mutations flow through `AppDataContext` and domain operation functions.
- **Rule 3**: Repository adapters MUST validate stored data against Zod schemas (`DatabaseBackupSchema`, `StoredDatabaseSchema`) prior to returning them to application services.

---
*Signed, Principal Software Architect (FoodTrace AI)*
