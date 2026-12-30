import type {
  BackupImportPreview,
  FoodTraceDatabase,
  PersistenceErrorCode,
  PersistenceResult,
  StorageRecoveryInfo,
  StorageRecoveryMode,
} from '../types';

export class PersistenceError extends Error {
  readonly code: PersistenceErrorCode;
  readonly messageAr: string;
  readonly messageEn: string;
  readonly cause?: unknown;

  constructor(
    code: PersistenceErrorCode,
    messageAr: string,
    messageEn: string,
    cause?: unknown
  ) {
    super(`${code}: ${messageAr} / ${messageEn}`);
    this.name = 'PersistenceError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
    this.cause = cause;
  }
}

export interface SaveDatabaseOptions {
  expectedRevision?: number;
  expectedFingerprint?: string;
  forceRecoveryWrite?: boolean;
}

export interface ImportBackupOptions {
  confirmReplacement?: boolean;
}

export interface RawRecoveryExportPayload {
  exportMode: 'UNVALIDATED_RAW_RECOVERY_EXPORT';
  validated: false;
  exportedAt: string;
  recoveryMode: StorageRecoveryMode;
  storageKey: string;
  rawStoredText: string | null;
  rawStoredParsed: unknown | null;
  inMemorySnapshot?: FoodTraceDatabase;
}

export interface ExternalModificationCheckResult {
  modified: boolean;
  currentRevision: number;
  currentFingerprint: string;
  expectedRevision: number;
  expectedFingerprint: string;
}

export type LegacyMigrationOutcome = 'not_needed' | 'confirmed' | 'failed' | 'uncertain';

export interface LoadDatabaseResult {
  database: FoodTraceDatabase;
  recovery: StorageRecoveryInfo;
  revision: number;
  fingerprint: string;
  reconciliationRequired?: boolean;
  migrationOutcome?: LegacyMigrationOutcome;
}

/**
 * Repository abstraction enabling seamless replacement of LocalStorage
 * with PostgreSQL / REST API backend without rewriting UI or domain logic.
 */
export interface IFoodTraceRepository {
  load(): LoadDatabaseResult;
  save(db: FoodTraceDatabase, options?: SaveDatabaseOptions): void;
  saveWithResult(
    db: FoodTraceDatabase,
    options?: SaveDatabaseOptions
  ): PersistenceResult<FoodTraceDatabase>;
  getRevision(): number;
  getFingerprint(): string;
  isReconciliationRequired?(): boolean;
  checkExternalModification(): ExternalModificationCheckResult;
  resetToEmpty(): FoodTraceDatabase;
  loadDemoData(preserveUserRecords?: boolean): FoodTraceDatabase;
  clearDemoDataOnly(): FoodTraceDatabase;
  exportValidatedJson(db: FoodTraceDatabase): string;
  exportRawRecoverySnapshot(inMemoryDb?: FoodTraceDatabase): RawRecoveryExportPayload;
  previewBackupImport(rawJson: string): BackupImportPreview;
  importValidatedJson(rawJson: string, options?: ImportBackupOptions): FoodTraceDatabase;
  importValidatedJsonWithResult(
    rawJson: string,
    options?: ImportBackupOptions
  ): PersistenceResult<FoodTraceDatabase>;
  confirmRecoveryReset(actorLabel?: string): PersistenceResult<LoadDatabaseResult>;
  confirmRecoveryReplaceWithBackup(
    rawJson: string,
    actorLabel?: string
  ): PersistenceResult<LoadDatabaseResult>;
}

/**
 * Backend-ready asynchronous repository contract for future PostgreSQL / REST API persistence
 * while preserving identical domain, transactional, and recovery semantics.
 */
export interface IAsyncFoodTraceRepository {
  load(): Promise<LoadDatabaseResult>;
  saveWithResult(
    db: FoodTraceDatabase,
    options?: SaveDatabaseOptions
  ): Promise<PersistenceResult<FoodTraceDatabase>>;
  checkExternalModification(): Promise<ExternalModificationCheckResult>;
  importValidatedJsonWithResult(
    rawJson: string,
    options?: ImportBackupOptions
  ): Promise<PersistenceResult<FoodTraceDatabase>>;
  confirmRecoveryReset(actorLabel?: string): Promise<PersistenceResult<LoadDatabaseResult>>;
  confirmRecoveryReplaceWithBackup(
    rawJson: string,
    actorLabel?: string
  ): Promise<PersistenceResult<LoadDatabaseResult>>;
}
