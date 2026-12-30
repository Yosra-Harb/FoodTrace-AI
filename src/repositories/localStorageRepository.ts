import {
  CORRUPTED_BACKUP_KEY_PREFIX,
  DEFAULT_SETTINGS,
  MAX_SUPPORTED_SCHEMA_VERSION,
  PRE_REPLACE_BACKUP_KEY_PREFIX,
  SCHEMA_VERSION,
  STORAGE_KEY,
  STORAGE_REVISION_KEY,
} from '../config/constants';
import { createDemoDataset } from '../data/demoData';
import { appendAuditEvent, createAuditEvent } from '../domain/auditTrail';
import {
  DatabaseBackupSchema,
  StorageEnvelopeSchema,
  StoredDatabaseSchema,
} from '../domain/validation';
import type {
  BackupImportCounts,
  BackupImportPreview,
  FoodTraceDatabase,
  PersistenceErrorCode,
  PersistenceFailure,
  PersistenceResult,
  StorageEnvelope,
  StorageRecoveryMode,
} from '../types';
import {
  PersistenceError,
  type ExternalModificationCheckResult,
  type IAsyncFoodTraceRepository,
  type IFoodTraceRepository,
  type ImportBackupOptions,
  type LoadDatabaseResult,
  type RawRecoveryExportPayload,
  type SaveDatabaseOptions,
} from './types';

export function createEmptyDatabase(): FoodTraceDatabase {
  return {
    schemaVersion: SCHEMA_VERSION,
    products: [],
    batches: [],
    standards: [],
    inspections: [],
    storageInstructions: [],
    settings: {
      ...DEFAULT_SETTINGS,
      demoModeEnabled: false,
    },
    auditTrail: [],
  };
}

export function hasOperationalRecords(
  db: Pick<
    FoodTraceDatabase,
    'products' | 'batches' | 'standards' | 'inspections' | 'storageInstructions'
  >
): boolean {
  return (
    db.products.some((p) => !p.isDemo) ||
    db.batches.some((b) => !b.isDemo) ||
    db.standards.some((s) => !s.isDemo) ||
    db.inspections.some((i) => !i.isDemo) ||
    db.storageInstructions.some((s) => !s.isDemo)
  );
}

export function computeStorageFingerprint(raw: string | null): string {
  if (raw === null) return 'EMPTY';
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a_${(hash >>> 0).toString(16)}_${raw.length}`;
}

function getBackupCounts(db: FoodTraceDatabase): BackupImportCounts {
  return {
    products: db.products.length,
    batches: db.batches.length,
    standards: db.standards.length,
    inspections: db.inspections.length,
    storageInstructions: db.storageInstructions.length,
    auditEvents: db.auditTrail?.length ?? 0,
  };
}

function classifyStorageException(
  err: unknown,
  phase: 'read' | 'write'
): { code: PersistenceErrorCode; messageAr: string; messageEn: string } {
  const errObj = err as { name?: unknown; code?: unknown; message?: unknown } | null;
  const name = typeof errObj?.name === 'string' ? errObj.name : '';
  const numericCode = typeof errObj?.code === 'number' ? errObj.code : -1;
  const msg = typeof errObj?.message === 'string' ? errObj.message.toLowerCase() : '';

  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    numericCode === 22 ||
    numericCode === 1014 ||
    msg.includes('quota')
  ) {
    return {
      code: 'QUOTA_EXCEEDED',
      messageAr:
        'تعذر حفظ البيانات لأن مساحة التخزين المحلي (LocalStorage) ممتلئة. قم بتصدير نسخة احتياطية أو تحرير مساحة ثم أعد المحاولة.',
      messageEn:
        'Unable to save changes because browser LocalStorage quota is exceeded. Export a backup or free storage space and retry.',
    };
  }

  if (
    name === 'SecurityError' ||
    numericCode === 18 ||
    msg.includes('security') ||
    msg.includes('access is denied')
  ) {
    return {
      code: 'SECURITY_ERROR',
      messageAr:
        'تم منع الوصول إلى التخزين المحلي بسبب قيود الأمان في المتصفح. لن يتم تأكيد أي حفظ دون تخزين متاح.',
      messageEn:
        'Browser security settings blocked LocalStorage access. Changes cannot be persisted without storage access.',
    };
  }

  if (phase === 'read') {
    return {
      code: 'READ_FAILED',
      messageAr: 'تعذر قراءة البيانات من التخزين المحلي.',
      messageEn: 'Failed to read data from local storage.',
    };
  }

  return {
    code: 'WRITE_FAILED',
    messageAr: 'فشلت عملية الكتابة في التخزين المحلي ولم يتم حفظ التغييرات.',
    messageEn: 'Write operation to local storage failed; changes were not persisted.',
  };
}

function extractFutureSchemaVersion(parsed: unknown): number | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.schemaVersion === 'number' &&
    Number.isInteger(record.schemaVersion) &&
    record.schemaVersion > MAX_SUPPORTED_SCHEMA_VERSION
  ) {
    return record.schemaVersion;
  }
  return null;
}

/**
 * Safely migrates v1 or unversioned schema payloads to v2 (G1-C / G1-D) while keeping strict validation.
 * Rejects future unsupported schema versions (> MAX_SUPPORTED_SCHEMA_VERSION) untouched so callers can flag them.
 */
export function migratePayloadIfNeeded(parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null) {
    return parsed;
  }
  const record = parsed as Record<string, unknown>;

  if ('schemaVersion' in record && record.schemaVersion !== undefined) {
    if (
      typeof record.schemaVersion !== 'number' ||
      !Number.isInteger(record.schemaVersion) ||
      record.schemaVersion < 1 ||
      record.schemaVersion > MAX_SUPPORTED_SCHEMA_VERSION
    ) {
      return record;
    }
  }

  const existingVersion =
    typeof record.schemaVersion === 'number' && Number.isInteger(record.schemaVersion)
      ? record.schemaVersion
      : 1;

  const hasAuditTrailArray = Array.isArray(record.auditTrail);
  const existingAuditTrail = hasAuditTrailArray ? (record.auditTrail as unknown[]) : [];

  const countRecords = (key: string): number =>
    Array.isArray(record[key]) ? (record[key] as unknown[]).length : 0;
  const hasExistingRecords =
    countRecords('products') +
      countRecords('batches') +
      countRecords('standards') +
      countRecords('inspections') +
      countRecords('storageInstructions') >
    0;

  if (existingVersion >= SCHEMA_VERSION && hasAuditTrailArray) {
    return record;
  }

  const migrationMetadata =
    record.migrationMetadata ??
    (existingVersion < SCHEMA_VERSION
      ? {
          migratedFromVersion: existingVersion,
          migratedAt: new Date().toISOString(),
          hasLegacyRecordsWithoutCompleteAudit:
            hasExistingRecords && existingAuditTrail.length === 0,
        }
      : undefined);

  return {
    ...record,
    schemaVersion: SCHEMA_VERSION,
    auditTrail: existingAuditTrail,
    ...(migrationMetadata ? { migrationMetadata } : {}),
  };
}

type InspectedStoragePayload =
  | { kind: 'valid_envelope'; revision: number; databasePayload: unknown }
  | { kind: 'unsupported_envelope'; detectedVersion: number }
  | { kind: 'invalid_envelope' }
  | { kind: 'legacy_database'; databasePayload: unknown };

function isEnvelopeCandidate(parsed: unknown): boolean {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return true;
  }
  const rec = parsed as Record<string, unknown>;
  return (
    'storageFormatVersion' in rec ||
    'integrityMetadata' in rec ||
    ('revision' in rec && 'database' in rec)
  );
}

function inspectParsedStoragePayload(parsed: unknown): InspectedStoragePayload {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'invalid_envelope' };
  }
  if (!isEnvelopeCandidate(parsed)) {
    return { kind: 'legacy_database', databasePayload: parsed };
  }
  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.storageFormatVersion === 'number' &&
    Number.isSafeInteger(rec.storageFormatVersion) &&
    rec.storageFormatVersion > 1
  ) {
    return { kind: 'unsupported_envelope', detectedVersion: rec.storageFormatVersion };
  }
  const envCheck = StorageEnvelopeSchema.safeParse(parsed);
  if (!envCheck.success) {
    return { kind: 'invalid_envelope' };
  }
  return {
    kind: 'valid_envelope',
    revision: envCheck.data.revision,
    databasePayload: envCheck.data.database,
  };
}

export class LocalStorageFoodTraceRepository implements IFoodTraceRepository {
  private readonly storage: Storage | null;
  private knownRevision: number = 0;
  private knownFingerprint: string = 'EMPTY';
  private hasLoadedBaseline: boolean = false;
  private reconciliationRequired: boolean = false;
  private migrationBlockedReadOnly: boolean = false;

  constructor(storage?: Storage) {
    if (storage) {
      this.storage = storage;
    } else if (typeof window !== 'undefined') {
      try {
        this.storage = window.localStorage ?? null;
      } catch {
        this.storage = null;
      }
    } else {
      this.storage = null;
    }
  }

  getRevision(): number {
    return this.knownRevision;
  }

  getFingerprint(): string {
    return this.knownFingerprint;
  }

  isReconciliationRequired(): boolean {
    return this.reconciliationRequired;
  }

  private readLegacyRevisionKey(): { valid: boolean; present: boolean; revision: number } {
    if (!this.storage) return { valid: true, present: false, revision: 0 };
    try {
      const rawRev = this.storage.getItem(STORAGE_REVISION_KEY);
      if (rawRev === null || rawRev === '') {
        return { valid: true, present: false, revision: 0 };
      }
      const trimmed = rawRev.trim();
      if (!/^\d+$/.test(trimmed)) {
        return { valid: false, present: true, revision: 0 };
      }
      const parsedRev = Number(trimmed);
      if (!Number.isSafeInteger(parsedRev) || parsedRev < 0) {
        return { valid: false, present: true, revision: 0 };
      }
      return { valid: true, present: true, revision: parsedRev };
    } catch {
      return { valid: false, present: true, revision: 0 };
    }
  }

  private readRevisionFromStorage(): number {
    if (!this.storage) return 0;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (raw && raw !== '') {
        const parsed = JSON.parse(raw);
        const inspected = inspectParsedStoragePayload(parsed);
        if (inspected.kind === 'valid_envelope') {
          return inspected.revision;
        }
        if (inspected.kind !== 'legacy_database') {
          return 0;
        }
      }
      const legacyRev = this.readLegacyRevisionKey();
      return legacyRev.valid ? legacyRev.revision : 0;
    } catch {
      return 0;
    }
  }

  private parseStoredRaw(
    raw: string
  ):
    | { kind: 'valid_envelope'; revision: number; databasePayload: unknown }
    | { kind: 'legacy_database'; revision: number; databasePayload: unknown }
    | { kind: 'unsupported_envelope'; detectedVersion: number }
    | { kind: 'invalid_envelope' }
    | { kind: 'invalid_json' } {
    try {
      const parsed = JSON.parse(raw);
      const inspected = inspectParsedStoragePayload(parsed);
      if (inspected.kind === 'valid_envelope') {
        return inspected;
      }
      if (inspected.kind === 'unsupported_envelope' || inspected.kind === 'invalid_envelope') {
        return inspected;
      }
      const legacyRev = this.readLegacyRevisionKey();
      if (!legacyRev.valid) {
        return { kind: 'invalid_envelope' };
      }
      return {
        kind: 'legacy_database',
        revision: legacyRev.present && legacyRev.revision > 0 ? legacyRev.revision : 1,
        databasePayload: inspected.databasePayload,
      };
    } catch {
      return { kind: 'invalid_json' };
    }
  }

  checkExternalModification(): ExternalModificationCheckResult {
    if (!this.storage) {
      return {
        modified: false,
        currentRevision: this.knownRevision,
        currentFingerprint: this.knownFingerprint,
        expectedRevision: this.knownRevision,
        expectedFingerprint: this.knownFingerprint,
      };
    }

    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STORAGE_KEY);
    } catch {
      return {
        modified: false,
        currentRevision: this.knownRevision,
        currentFingerprint: this.knownFingerprint,
        expectedRevision: this.knownRevision,
        expectedFingerprint: this.knownFingerprint,
      };
    }
    const currentRevision = this.readRevisionFromStorage();
    const currentFingerprint = computeStorageFingerprint(raw);
    const modified =
      this.hasLoadedBaseline &&
      (currentRevision !== this.knownRevision || currentFingerprint !== this.knownFingerprint);

    return {
      modified,
      currentRevision,
      currentFingerprint,
      expectedRevision: this.knownRevision,
      expectedFingerprint: this.knownFingerprint,
    };
  }

  load(): LoadDatabaseResult {
    this.reconciliationRequired = false;
    this.migrationBlockedReadOnly = false;
    if (!this.storage) {
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: false,
          readOnlyRecoveryMode: true,
          recoveryMode: 'storage_unavailable',
          storageAvailable: false,
          rawStoredDataPreserved: false,
          messageAr:
            'التخزين المحلي غير متاح في هذه البيئة. التطبيق يعمل في وضع القراءة فقط ولن يتم حفظ التغييرات.',
          messageEn:
            'LocalStorage is unavailable in this environment. Running in Read-Only Mode; changes cannot be saved.',
          message: 'التخزين المحلي غير متاح (وضع القراءة فقط).',
        },
        revision: 0,
        fingerprint: 'EMPTY',
      };
    }

    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STORAGE_KEY);
    } catch (err) {
      const classified = classifyStorageException(err, 'read');
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: false,
          readOnlyRecoveryMode: true,
          recoveryMode: 'storage_unavailable',
          storageAvailable: false,
          rawStoredDataPreserved: true,
          messageAr: classified.messageAr,
          messageEn: classified.messageEn,
          message: classified.messageAr,
        },
        revision: 0,
        fingerprint: 'EMPTY',
      };
    }

    if (raw === null) {
      // Genuinely missing storage key -> first-run initialization with demo records
      const demoDb = createDemoDataset();
      const initSave = this.saveWithResult(demoDb, { forceRecoveryWrite: true });
      if (!initSave.ok) {
        this.hasLoadedBaseline = false;
        return {
          database: createEmptyDatabase(),
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode: 'storage_unavailable',
            storageAvailable: false,
            rawStoredDataPreserved: false,
            messageAr: initSave.messageAr,
            messageEn: initSave.messageEn,
            message: initSave.messageAr,
          },
          revision: 0,
          fingerprint: 'EMPTY',
        };
      }
      return {
        database: demoDb,
        recovery: {
          recoveredFromCorruption: false,
          readOnlyRecoveryMode: false,
          recoveryMode: 'none',
          storageAvailable: true,
          rawStoredDataPreserved: false,
        },
        revision: initSave.revision,
        fingerprint: initSave.fingerprint,
      };
    }

    if (raw === '') {
      // FT-034: Empty-string payload must remain preserved, enter recovery mode, never silently replaced with demo data
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: true,
          readOnlyRecoveryMode: true,
          recoveryMode: 'invalid_json',
          storageAvailable: true,
          rawStoredDataPreserved: true,
          corruptedTimestamp: new Date().toISOString(),
          messageAr:
            'محتوى التخزين المحلي فارغ. تم الحفاظ على البيانات وتفعيل وضع الاستعادة للقراءة فقط.',
          messageEn:
            'Storage payload is empty string. Original data preserved untouched in Read-Only Recovery Mode.',
          message: 'محتوى التخزين فارغ.',
        },
        revision: 0,
        fingerprint: computeStorageFingerprint(raw),
      };
    }

    const timestamp = new Date().toISOString();
    const parsedRaw = this.parseStoredRaw(raw);
    if (parsedRaw.kind === 'invalid_json') {
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: true,
          readOnlyRecoveryMode: true,
          recoveryMode: 'invalid_json',
          storageAvailable: true,
          rawStoredDataPreserved: true,
          corruptedTimestamp: timestamp,
          messageAr:
            'تعذر قراءة البيانات المخزنة بسبب تلف في تنسيق JSON. تم الحفاظ على البيانات الأصلية دون الكتابة فوقها وتفعيل وضع القراءة فقط للاستعادة.',
          messageEn:
            'Stored data contains invalid JSON. Original raw data was preserved untouched and Read-Only Recovery Mode is active.',
          message: 'تعذر قراءة البيانات المخزنة بسبب تلف في تنسيق JSON.',
        },
        revision: 0,
        fingerprint: computeStorageFingerprint(raw),
      };
    }

    if (parsedRaw.kind === 'unsupported_envelope') {
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: true,
          readOnlyRecoveryMode: true,
          recoveryMode: 'unsupported_schema_version',
          storageAvailable: true,
          rawStoredDataPreserved: true,
          corruptedTimestamp: timestamp,
          detectedSchemaVersion: parsedRaw.detectedVersion,
          messageAr: `إصدار غلاف التخزين (${parsedRaw.detectedVersion}) غير مدعوم من هذا التطبيق. تم الحفاظ على البيانات الأصلية دون تعديل في وضع القراءة فقط.`,
          messageEn: `Stored envelope format version (${parsedRaw.detectedVersion}) is unsupported by this application version. Original stored data was preserved untouched in Read-Only Recovery Mode.`,
          message: `إصدار غلاف التخزين (${parsedRaw.detectedVersion}) غير مدعوم.`,
        },
        revision: 0,
        fingerprint: computeStorageFingerprint(raw),
      };
    }

    if (parsedRaw.kind === 'invalid_envelope') {
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: true,
          readOnlyRecoveryMode: true,
          recoveryMode: 'corrupted_schema',
          storageAvailable: true,
          rawStoredDataPreserved: true,
          corruptedTimestamp: timestamp,
          messageAr:
            'فشل التحقق من غلاف التخزين (storageFormatVersion أو revision أو بنية الغلاف غير صالحة). تم الحفاظ على البيانات الأصلية دون تعديل في وضع القراءة فقط.',
          messageEn:
            'Storage envelope validation failed (invalid storageFormatVersion, revision, or envelope structure). Original raw data was preserved untouched in Read-Only Recovery Mode.',
          message: 'فشل التحقق من غلاف التخزين.',
        },
        revision: 0,
        fingerprint: computeStorageFingerprint(raw),
      };
    }

    const parsedRev = parsedRaw.revision;
    const databasePayload = parsedRaw.databasePayload;
    const isEnvelope = parsedRaw.kind === 'valid_envelope';

    const futureVersion = extractFutureSchemaVersion(databasePayload);
    if (futureVersion !== null) {
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: true,
          readOnlyRecoveryMode: true,
          recoveryMode: 'unsupported_schema_version',
          storageAvailable: true,
          rawStoredDataPreserved: true,
          corruptedTimestamp: timestamp,
          detectedSchemaVersion: futureVersion,
          messageAr: `إصدار مخطط البيانات المخزنة (v${futureVersion}) غير مدعوم من هذا الإصدار (الحد الأقصى: v${MAX_SUPPORTED_SCHEMA_VERSION}). تم الحفاظ على البيانات الأصلية دون تعديل في وضع القراءة فقط.`,
          messageEn: `Stored data uses unsupported future schema version v${futureVersion} (max supported: v${MAX_SUPPORTED_SCHEMA_VERSION}). Original stored data was preserved untouched in Read-Only Recovery Mode.`,
          message: `إصدار مخطط البيانات المخزنة (v${futureVersion}) غير مدعوم.`,
        },
        revision: parsedRev,
        fingerprint: computeStorageFingerprint(raw),
      };
    }

    const migrated = migratePayloadIfNeeded(databasePayload);
    const validation = StoredDatabaseSchema.safeParse(migrated);
    if (!validation.success) {
      this.hasLoadedBaseline = false;
      return {
        database: createEmptyDatabase(),
        recovery: {
          recoveredFromCorruption: true,
          readOnlyRecoveryMode: true,
          recoveryMode: 'corrupted_schema',
          storageAvailable: true,
          rawStoredDataPreserved: true,
          corruptedTimestamp: timestamp,
          messageAr:
            'فشل التحقق من بنية البيانات المخزنة محليًا. تم الحفاظ على البيانات الأصلية دون مسح وتفعيل وضع القراءة فقط للاستعادة.',
          messageEn:
            'Stored data failed schema validation. Original raw data was preserved untouched and Read-Only Recovery Mode is active.',
          message: 'فشل التحقق من بنية البيانات المخزنة محليًا.',
        },
        revision: parsedRev,
        fingerprint: computeStorageFingerprint(raw),
      };
    }

    let activeFingerprint = computeStorageFingerprint(raw);
    let migrationOutcome: 'not_needed' | 'confirmed' = isEnvelope ? 'not_needed' : 'confirmed';

    // If legacy format was read, perform verified migration to single envelope now (FT-042)
    if (!isEnvelope) {
      let serializedEnv: string;
      try {
        const serializedDb = JSON.stringify(validation.data);
        const newEnvelope: StorageEnvelope = {
          storageFormatVersion: 1,
          revision: parsedRev,
          database: validation.data,
          integrityMetadata: {
            fingerprint: computeStorageFingerprint(serializedDb),
            timestamp: new Date().toISOString(),
            serializedBytes: serializedDb.length,
          },
        };
        serializedEnv = JSON.stringify(newEnvelope);
      } catch {
        this.hasLoadedBaseline = false;
        this.migrationBlockedReadOnly = true;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode: 'corrupted_schema',
            storageAvailable: true,
            rawStoredDataPreserved: true,
            messageAr:
              'فشل تجهيز غلاف الترقية للبيانات القديمة؛ تم الحفاظ على البيانات الأصلية دون تعديل في وضع القراءة فقط.',
            messageEn:
              'Failed to serialize upgraded storage envelope for legacy payload; migration aborted with original data untouched in Read-Only Mode.',
            message: 'فشل تجهيز غلاف الترقية؛ تم إلغاء الترحيل.',
          },
          revision: parsedRev,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: false,
          migrationOutcome: 'failed',
        };
      }

      // 1. Preserve original legacy payload through a verified backup BEFORE replacing STORAGE_KEY
      const archived = this.archiveRawBeforeReplacement(PRE_REPLACE_BACKUP_KEY_PREFIX, raw);
      if (!archived.ok) {
        this.hasLoadedBaseline = false;
        this.migrationBlockedReadOnly = true;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode: 'corrupted_schema',
            storageAvailable: true,
            rawStoredDataPreserved: true,
            backupPreservationFailed: true,
            messageAr:
              'فشل حفظ نسخة احتياطية موثقة من البيانات القديمة قبل الترقية؛ تم إلغاء الترحيل والحفاظ على البيانات الأصلية دون تعديل في وضع القراءة فقط.',
            messageEn:
              'Failed to preserve a verified backup of the legacy payload prior to migration; migration aborted with original data untouched in Read-Only Mode.',
            message: 'فشل حفظ النسخة الاحتياطية قبل الترقية؛ تم إلغاء الترحيل.',
          },
          revision: parsedRev,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: false,
          migrationOutcome: 'failed',
        };
      }

      // 2. Verify no competing external write altered STORAGE_KEY before replacing it
      let latestBeforeWrite: string | null = null;
      try {
        latestBeforeWrite = this.storage.getItem(STORAGE_KEY);
      } catch (readErr) {
        const classified = classifyStorageException(readErr, 'read');
        this.hasLoadedBaseline = false;
        this.migrationBlockedReadOnly = true;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode:
              classified.code === 'SECURITY_ERROR' ? 'storage_unavailable' : 'corrupted_schema',
            storageAvailable: classified.code !== 'SECURITY_ERROR',
            rawStoredDataPreserved: true,
            messageAr: classified.messageAr,
            messageEn: classified.messageEn,
            message: classified.messageAr,
          },
          revision: parsedRev,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: false,
          migrationOutcome: 'failed',
        };
      }

      if (latestBeforeWrite !== raw) {
        this.reconciliationRequired = true;
        this.hasLoadedBaseline = false;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode: 'none',
            storageAvailable: true,
            rawStoredDataPreserved: true,
            messageAr:
              'تم رصد تعديل خارجي متزامن أثناء ترحيل البيانات القديمة؛ تم الحفاظ على المحتوى الفعلي دون الكتابة فوقه. يلزم إعادة التحميل والمراجعة.',
            messageEn:
              'Concurrent external write detected during legacy migration; competing stored content was preserved untouched. Reload and reconcile before modifying.',
            message: 'يلزم إعادة التحميل والمراجعة بعد تعديل متزامن أثناء الترحيل.',
          },
          revision: 0,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: true,
          migrationOutcome: 'uncertain',
        };
      }

      // 3. Perform migration write; distinguish confirmed write failure vs uncertain verification
      try {
        this.storage.setItem(STORAGE_KEY, serializedEnv);
      } catch (writeErr) {
        const classified = classifyStorageException(writeErr, 'write');
        this.hasLoadedBaseline = false;
        this.migrationBlockedReadOnly = true;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode:
              classified.code === 'SECURITY_ERROR' ? 'storage_unavailable' : 'corrupted_schema',
            storageAvailable: classified.code !== 'SECURITY_ERROR',
            rawStoredDataPreserved: true,
            messageAr: classified.messageAr,
            messageEn: classified.messageEn,
            message: classified.messageAr,
          },
          revision: parsedRev,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: false,
          migrationOutcome: 'failed',
        };
      }

      // 4. Verify post-write read-back; never blindly rollback or report writable state if uncertain
      let rb: string | null = null;
      try {
        rb = this.storage.getItem(STORAGE_KEY);
      } catch {
        this.reconciliationRequired = true;
        this.hasLoadedBaseline = false;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode: 'none',
            storageAvailable: true,
            rawStoredDataPreserved: true,
            messageAr:
              'نتيجة ترحيل البيانات القديمة غير مؤكدة بسبب فشل القراءة التحققية بعد الكتابة؛ تم الحفاظ على التخزين الفعلي والنسخة الاحتياطية. أعد التحميل والمراجعة قبل أي تعديل.',
            messageEn:
              'Legacy storage migration outcome is uncertain because post-write read-back failed; actual stored content and backup were preserved without rollback. Reload and reconcile before modifying.',
            message: 'نتيجة الترحيل غير مؤكدة؛ يلزم إعادة التحميل والمراجعة.',
          },
          revision: 0,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: true,
          migrationOutcome: 'uncertain',
        };
      }

      if (rb !== serializedEnv) {
        this.reconciliationRequired = true;
        this.hasLoadedBaseline = false;
        return {
          database: validation.data,
          recovery: {
            recoveredFromCorruption: false,
            readOnlyRecoveryMode: true,
            recoveryMode: 'none',
            storageAvailable: true,
            rawStoredDataPreserved: true,
            messageAr:
              'نتيجة ترحيل البيانات القديمة غير مؤكدة بسبب عدم تطابق التحقق اللاحق (أو كتابة متزامنة)؛ تم الحفاظ على المحتوى الفعلي دون تراجع تلقائي. أعد التحميل والمراجعة قبل أي تعديل.',
            messageEn:
              'Legacy storage migration outcome is uncertain due to post-write read-back mismatch (or competing write); actual stored content was preserved untouched without blind rollback. Reload and reconcile before modifying.',
            message: 'نتيجة الترحيل غير مؤكدة؛ يلزم إعادة التحميل والمراجعة.',
          },
          revision: 0,
          fingerprint: computeStorageFingerprint(raw),
          reconciliationRequired: true,
          migrationOutcome: 'uncertain',
        };
      }

      // Confirmed migration success
      try {
        this.storage.removeItem(STORAGE_REVISION_KEY);
      } catch {
        // Legacy revision key cleanup is best-effort once single envelope is confirmed
      }
      activeFingerprint = computeStorageFingerprint(serializedEnv);
      migrationOutcome = 'confirmed';
    }

    this.knownRevision = parsedRev;
    this.knownFingerprint = activeFingerprint;
    this.hasLoadedBaseline = true;
    this.reconciliationRequired = false;
    this.migrationBlockedReadOnly = false;

    return {
      database: validation.data,
      recovery: {
        recoveredFromCorruption: false,
        readOnlyRecoveryMode: false,
        recoveryMode: 'none',
        storageAvailable: true,
        rawStoredDataPreserved: false,
      },
      revision: parsedRev,
      fingerprint: this.knownFingerprint,
      reconciliationRequired: false,
      migrationOutcome,
    };
  }

  saveWithResult(
    db: FoodTraceDatabase,
    options?: SaveDatabaseOptions
  ): PersistenceResult<FoodTraceDatabase> {
    if (!this.storage) {
      return {
        ok: false,
        code: 'STORAGE_UNAVAILABLE',
        messageAr:
          'التخزين المحلي (LocalStorage) غير متاح؛ لا يمكن حفظ البيانات في هذه الجلسة.',
        messageEn: 'LocalStorage is unavailable; changes cannot be persisted.',
      };
    }

    if (this.reconciliationRequired) {
      return {
        ok: false,
        code: 'UNKNOWN_COMMIT_OUTCOME',
        messageAr:
          'نتيجة عملية الحفظ أو الترحيل السابقة غير مؤكدة؛ يجب إعادة التحميل والمراجعة قبل تنفيذ أي حفظ جديد.',
        messageEn:
          'Previous commit or migration outcome is uncertain; reload and reconcile stored state before writing again.',
      };
    }

    if (this.migrationBlockedReadOnly && !options?.forceRecoveryWrite) {
      return {
        ok: false,
        code: 'RECOVERY_MODE_READ_ONLY',
        messageAr:
          'فشلت ترقية التخزين السابقة وتم تفعيل وضع القراءة فقط حفاظًا على البيانات القديمة؛ أعد التحميل أو استخدم أدوات الاستعادة.',
        messageEn:
          'Previous legacy migration failed and Read-Only Mode is active to protect stored data; reload or use recovery tools before saving.',
      };
    }

    if (
      typeof db?.schemaVersion === 'number' &&
      db.schemaVersion > MAX_SUPPORTED_SCHEMA_VERSION
    ) {
      return {
        ok: false,
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        messageAr: `إصدار المخطط (${db.schemaVersion}) غير مدعوم للحفظ.`,
        messageEn: `Unsupported schema version (${db.schemaVersion}) for persistence.`,
      };
    }

    // Structural persistence validation (separated from strict backup/cross-entity business audit)
    const structuralCheck = StoredDatabaseSchema.safeParse(db);
    if (!structuralCheck.success) {
      return {
        ok: false,
        code: 'CORRUPTED_SCHEMA',
        messageAr: 'فشل التحقق الهيكلي من قاعدة البيانات قبل الحفظ.',
        messageEn: 'Structural database validation failed prior to persistence.',
        cause: structuralCheck.error,
      };
    }

    let prevRaw: string | null = null;
    try {
      prevRaw = this.storage.getItem(STORAGE_KEY);
    } catch (err) {
      const classified = classifyStorageException(err, 'read');
      return {
        ok: false,
        code: classified.code,
        messageAr: classified.messageAr,
        messageEn: classified.messageEn,
        cause: err,
      };
    }

    let currentRevision = 0;
    if (prevRaw !== null) {
      if (prevRaw === '') {
        if (!options?.forceRecoveryWrite) {
          return {
            ok: false,
            code: 'INVALID_ENVELOPE',
            messageAr: 'محتوى التخزين الحالي فارغ أو تالف؛ يلزم الاستعادة قبل الكتابة.',
            messageEn: 'Stored payload is empty or invalid; recovery is required before writing.',
          };
        }
      } else {
        const inspectedPrev = this.parseStoredRaw(prevRaw);
        if (inspectedPrev.kind === 'valid_envelope') {
          currentRevision = inspectedPrev.revision;
          if (!options?.forceRecoveryWrite) {
            const liveRev = this.readRevisionFromStorage();
            if (liveRev !== inspectedPrev.revision) {
              return {
                ok: false,
                code: 'EXTERNAL_MODIFICATION_DETECTED',
                messageAr:
                  'تم تعديل البيانات المخزنة خارجيًا (في تبويب أو جلسة أخرى). أعد تحميل أحدث نسخة لتجنب الكتابة فوق التغييرات.',
                messageEn:
                  'Stored data was modified externally in another tab or session. Reload the latest data before saving to avoid overwriting changes.',
              };
            }
          }
        } else if (inspectedPrev.kind === 'legacy_database') {
          const legacyRev = this.readLegacyRevisionKey();
          currentRevision = legacyRev.valid ? legacyRev.revision : 0;
        } else if (!options?.forceRecoveryWrite) {
          return {
            ok: false,
            code:
              inspectedPrev.kind === 'unsupported_envelope'
                ? 'UNSUPPORTED_SCHEMA_VERSION'
                : 'INVALID_ENVELOPE',
            messageAr:
              'غلاف التخزين الحالي غير صالح أو غير مدعوم؛ تم منع الكتابة فوقه حفاظًا على البيانات.',
            messageEn:
              'Existing storage envelope is invalid or unsupported; write blocked to preserve stored data.',
          };
        }
      }
    } else {
      const legacyRev = this.readLegacyRevisionKey();
      if (!legacyRev.valid && !options?.forceRecoveryWrite) {
        return {
          ok: false,
          code: 'INVALID_ENVELOPE',
          messageAr: 'قيمة رقم المراجعة المخزنة غير صالحة.',
          messageEn: 'Stored revision metadata is invalid.',
        };
      }
      currentRevision = legacyRev.valid ? legacyRev.revision : 0;
    }

    const currentFingerprint = computeStorageFingerprint(prevRaw);

    if (!options?.forceRecoveryWrite) {
      const expectedRev = options?.expectedRevision ?? this.knownRevision;
      const expectedFp = options?.expectedFingerprint ?? this.knownFingerprint;
      if (
        (this.hasLoadedBaseline ||
          options?.expectedRevision !== undefined ||
          options?.expectedFingerprint !== undefined) &&
        (currentRevision !== expectedRev || currentFingerprint !== expectedFp)
      ) {
        return {
          ok: false,
          code: 'EXTERNAL_MODIFICATION_DETECTED',
          messageAr:
            'تم تعديل البيانات المخزنة خارجيًا (في تبويب أو جلسة أخرى). أعد تحميل أحدث نسخة لتجنب الكتابة فوق التغييرات.',
          messageEn:
            'Stored data was modified externally in another tab or session. Reload the latest data before saving to avoid overwriting changes.',
        };
      }
    }

    if (
      !Number.isSafeInteger(currentRevision) ||
      currentRevision < 0 ||
      currentRevision >= Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(currentRevision + 1)
    ) {
      return {
        ok: false,
        code: 'REVISION_OVERFLOW',
        messageAr:
          'تجاوز عداد المراجعة الحد الأقصى الآمن للأعداد الصحيحة؛ يجب تصدير البيانات وإعادة التهيئة.',
        messageEn:
          'Revision counter reached or exceeded MAX_SAFE_INTEGER; export data and reinitialize before saving.',
      };
    }

    const payload: FoodTraceDatabase = {
      ...db,
      schemaVersion: SCHEMA_VERSION,
      auditTrail: db.auditTrail ?? [],
    };

    const nextRevision = currentRevision + 1;
    const envelope: StorageEnvelope = {
      storageFormatVersion: 1,
      revision: nextRevision,
      database: payload,
    };

    let serialized: string;
    try {
      serialized = JSON.stringify(envelope);
      if (typeof serialized !== 'string') {
        return {
          ok: false,
          code: 'SERIALIZATION_FAILED',
          messageAr: 'فشل تحويل البيانات إلى نص JSON صالح للحفظ.',
          messageEn: 'Failed to serialize database payload to JSON.',
        };
      }
    } catch (err) {
      return {
        ok: false,
        code: 'SERIALIZATION_FAILED',
        messageAr: 'فشل ترميز البيانات قبل الحفظ (بيانات غير قابلة للتحويل إلى JSON).',
        messageEn: 'Database serialization failed before storage write.',
        cause: err,
      };
    }

    const nextFingerprint = computeStorageFingerprint(serialized);

    try {
      this.storage.setItem(STORAGE_KEY, serialized);
    } catch (err) {
      const classified = classifyStorageException(err, 'write');
      return {
        ok: false,
        code: classified.code,
        messageAr: classified.messageAr,
        messageEn: classified.messageEn,
        cause: err,
      };
    }

    try {
      const readBack = this.storage.getItem(STORAGE_KEY);
      if (readBack !== serialized) {
        // Task 4: Remove unsafe rollback; preserve actual current stored state & require reconciliation
        this.reconciliationRequired = true;
        return {
          ok: false,
          code: 'UNKNOWN_COMMIT_OUTCOME',
          messageAr:
            'تعذر تأكيد نتيجة الحفظ بسبب عدم تطابق القراءة اللاحقة؛ تم الإبقاء على محتوى التخزين الفعلي دون تراجع تلقائي. أعد تحميل البيانات ومراجعتها قبل أي تعديل جديد.',
          messageEn:
            'Commit outcome is uncertain due to post-write read-back mismatch; actual stored content was preserved without blind rollback. Reload and reconcile before any further writes.',
        };
      }
      try {
        this.storage.removeItem(STORAGE_REVISION_KEY);
      } catch {
        // ignore
      }
    } catch (err) {
      this.reconciliationRequired = true;
      return {
        ok: false,
        code: 'UNKNOWN_COMMIT_OUTCOME',
        messageAr:
          'نتيجة عملية الحفظ غير مؤكدة؛ تعذر التحقق من التخزين بعد الكتابة. أعد تحميل البيانات ومراجعتها.',
        messageEn:
          'Commit outcome is uncertain; failed to verify storage read-back after write. Reload and reconcile.',
        cause: err,
      };
    }

    this.knownRevision = nextRevision;
    this.knownFingerprint = nextFingerprint;
    this.hasLoadedBaseline = true;

    return {
      ok: true,
      data: payload,
      revision: nextRevision,
      fingerprint: nextFingerprint,
      serializedBytes: serialized.length,
      timestamp: new Date().toISOString(),
    };
  }

  save(db: FoodTraceDatabase, options?: SaveDatabaseOptions): void {
    const result = this.saveWithResult(db, options);
    if (!result.ok) {
      throw new PersistenceError(result.code, result.messageAr, result.messageEn, result.cause);
    }
  }

  private assertCleanReadableState(): LoadDatabaseResult {
    if (this.reconciliationRequired) {
      throw new PersistenceError(
        'UNKNOWN_COMMIT_OUTCOME',
        'نتيجة عملية الحفظ السابقة غير مؤكدة؛ أعد التحميل والمراجعة قبل تنفيذ أي عملية جديدة.',
        'Previous commit outcome is uncertain; reload and reconcile before executing another operation.'
      );
    }
    const ext = this.checkExternalModification();
    if (ext.modified) {
      throw new PersistenceError(
        'EXTERNAL_MODIFICATION_DETECTED',
        'تم تعديل البيانات المخزنة خارجيًا. أعد التحميل قبل تنفيذ هذه العملية.',
        'Stored data was modified externally. Reload the latest dataset before running this operation.'
      );
    }
    const loaded = this.load();
    if (loaded.recovery.readOnlyRecoveryMode) {
      throw new PersistenceError(
        loaded.recovery.storageAvailable ? 'RECOVERY_MODE_READ_ONLY' : 'STORAGE_UNAVAILABLE',
        loaded.recovery.messageAr ??
          'التطبيق في وضع القراءة فقط للاستعادة. استخدم أدوات الاستعادة الصريحة قبل التعديل.',
        loaded.recovery.messageEn ??
          'Application is in Read-Only Recovery Mode. Use explicit recovery actions before mutating storage.'
      );
    }
    return loaded;
  }

  resetToEmpty(): FoodTraceDatabase {
    const loaded = this.assertCleanReadableState();
    if (hasOperationalRecords(loaded.database)) {
      throw new PersistenceError(
        'OPERATIONAL_RECORDS_PROTECTED',
        'تم حظر إعادة التعيين الكامل لوجود سجلات تشغيلية غير تجريبية؛ قم بتصدير نسخة احتياطية أو إزالة البيانات التجريبية فقط.',
        'Database reset is blocked because non-demo operational records exist; export a backup or clear demo records only.'
      );
    }
    const empty = createEmptyDatabase();
    this.save(empty, {
      expectedRevision: loaded.revision,
      expectedFingerprint: loaded.fingerprint,
    });
    return empty;
  }

  loadDemoData(preserveUserRecords: boolean = true): FoodTraceDatabase {
    const loaded = this.assertCleanReadableState();
    const current = loaded.database;
    const demo = createDemoDataset();

    if (!preserveUserRecords) {
      if (hasOperationalRecords(current)) {
        throw new PersistenceError(
          'OPERATIONAL_RECORDS_PROTECTED',
          'لا يمكن استبدال السجلات التشغيلية غير التجريبية بالبيانات التجريبية.',
          'Cannot overwrite non-demo operational records when loading demo data.'
        );
      }
      const nextDemo = appendAuditEvent(
        demo,
        createAuditEvent({
          entityType: 'database',
          entityId: 'demo-dataset',
          operationType: 'demo_load',
          reason: 'Loaded demo dataset (no operational records present)',
        })
      );
      this.save(nextDemo, {
        expectedRevision: loaded.revision,
        expectedFingerprint: loaded.fingerprint,
      });
      return nextDemo;
    }

    const userProducts = current.products.filter((p) => !p.isDemo);
    const userBatches = current.batches.filter((b) => !b.isDemo);
    const userStandards = current.standards.filter((s) => !s.isDemo);
    const userInspections = current.inspections.filter((i) => !i.isDemo);
    const userStorage = current.storageInstructions.filter((s) => !s.isDemo);

    const existingStandardIds = new Set(userStandards.map((s) => s.id.toLowerCase()));
    const mergedStandards = [
      ...userStandards,
      ...demo.standards.filter((s) => !existingStandardIds.has(s.id.toLowerCase())),
    ];
    const validStandardIdSet = new Set(mergedStandards.map((s) => s.id));

    const existingProductIds = new Set(userProducts.map((p) => p.id.toLowerCase()));
    const mergedProducts = [
      ...userProducts,
      ...demo.products.filter(
        (p) =>
          !existingProductIds.has(p.id.toLowerCase()) &&
          (!p.qualityReferenceId || validStandardIdSet.has(p.qualityReferenceId))
      ),
    ];
    const validProductIdSet = new Set(mergedProducts.map((p) => p.id));

    const existingBatchIds = new Set(userBatches.map((b) => b.id.toLowerCase()));
    const existingBatchNumbers = new Set(userBatches.map((b) => b.batchNumber.toLowerCase()));
    const mergedBatches = [
      ...userBatches,
      ...demo.batches.filter(
        (b) =>
          !existingBatchIds.has(b.id.toLowerCase()) &&
          !existingBatchNumbers.has(b.batchNumber.toLowerCase()) &&
          validProductIdSet.has(b.productId)
      ),
    ];
    const validBatchIdSet = new Set(mergedBatches.map((b) => b.id));

    const existingInspectionIds = new Set(userInspections.map((i) => i.id.toLowerCase()));
    const mergedInspections = [
      ...userInspections,
      ...demo.inspections.filter(
        (i) =>
          !existingInspectionIds.has(i.id.toLowerCase()) &&
          validProductIdSet.has(i.productId) &&
          (!i.batchId || validBatchIdSet.has(i.batchId)) &&
          (!i.standardReferenceId || validStandardIdSet.has(i.standardReferenceId))
      ),
    ];

    const existingStorageIds = new Set(userStorage.map((s) => s.id.toLowerCase()));
    const mergedStorage = [
      ...userStorage,
      ...demo.storageInstructions.filter(
        (s) =>
          !existingStorageIds.has(s.id.toLowerCase()) && validProductIdSet.has(s.productId)
      ),
    ];

    const merged: FoodTraceDatabase = appendAuditEvent(
      {
        schemaVersion: SCHEMA_VERSION,
        products: mergedProducts,
        batches: mergedBatches,
        standards: mergedStandards,
        inspections: mergedInspections,
        storageInstructions: mergedStorage,
        settings: {
          ...current.settings,
          demoModeEnabled: true,
        },
        auditTrail: current.auditTrail ?? [],
        ...(current.migrationMetadata ? { migrationMetadata: current.migrationMetadata } : {}),
      },
      createAuditEvent({
        entityType: 'database',
        entityId: 'demo-dataset',
        operationType: 'demo_load',
        reason: 'Loaded demo dataset while preserving operational records',
      })
    );

    this.save(merged, {
      expectedRevision: loaded.revision,
      expectedFingerprint: loaded.fingerprint,
    });
    return merged;
  }

  clearDemoDataOnly(): FoodTraceDatabase {
    const loaded = this.assertCleanReadableState();
    const current = loaded.database;

    // P20: Preserve and promote any demo parent records actively referenced by operational (!isDemo) records
    const referencedInspectionIds = new Set<string>();
    for (const ins of current.inspections) {
      if (!ins.isDemo) {
        for (const ca of ins.correctiveActions) {
          if (ca.verifiedReinspectionId) {
            referencedInspectionIds.add(ca.verifiedReinspectionId);
          }
        }
      }
    }

    const keptInspections = current.inspections
      .filter((i) => !i.isDemo || referencedInspectionIds.has(i.id))
      .map((i) => (i.isDemo ? { ...i, isDemo: false } : i));

    const referencedBatchIds = new Set<string>();
    for (const ins of keptInspections) {
      if (ins.batchId) referencedBatchIds.add(ins.batchId);
    }

    const keptBatches = current.batches
      .filter((b) => !b.isDemo || referencedBatchIds.has(b.id))
      .map((b) => (b.isDemo ? { ...b, isDemo: false } : b));

    const keptStorage = current.storageInstructions.filter((s) => !s.isDemo);

    const referencedProductIds = new Set<string>();
    for (const b of keptBatches) referencedProductIds.add(b.productId);
    for (const ins of keptInspections) referencedProductIds.add(ins.productId);
    for (const st of keptStorage) referencedProductIds.add(st.productId);

    const keptProducts = current.products
      .filter((p) => !p.isDemo || referencedProductIds.has(p.id))
      .map((p) => (p.isDemo ? { ...p, isDemo: false } : p));

    const referencedStandardIds = new Set<string>();
    for (const p of keptProducts) {
      if (p.qualityReferenceId) referencedStandardIds.add(p.qualityReferenceId);
    }
    for (const ins of keptInspections) {
      if (ins.standardReferenceId) referencedStandardIds.add(ins.standardReferenceId);
    }

    const keptStandards = current.standards
      .filter((s) => !s.isDemo || referencedStandardIds.has(s.id))
      .map((s) => (s.isDemo ? { ...s, isDemo: false } : s));

    const promotedCount =
      current.products.filter((p) => p.isDemo && referencedProductIds.has(p.id)).length +
      current.batches.filter((b) => b.isDemo && referencedBatchIds.has(b.id)).length +
      current.standards.filter((s) => s.isDemo && referencedStandardIds.has(s.id)).length +
      current.inspections.filter((i) => i.isDemo && referencedInspectionIds.has(i.id)).length;

    const cleaned: FoodTraceDatabase = appendAuditEvent(
      {
        schemaVersion: SCHEMA_VERSION,
        products: keptProducts,
        batches: keptBatches,
        standards: keptStandards,
        inspections: keptInspections,
        storageInstructions: keptStorage,
        settings: {
          ...current.settings,
          demoModeEnabled: false,
        },
        auditTrail: current.auditTrail ?? [],
        ...(current.migrationMetadata ? { migrationMetadata: current.migrationMetadata } : {}),
      },
      createAuditEvent({
        entityType: 'database',
        entityId: 'demo-dataset',
        operationType: 'demo_clear',
        reason:
          promotedCount > 0
            ? `Cleared unreferenced demo records only; preserved & promoted ${promotedCount} parent record(s) referenced by operational records`
            : 'Cleared demo records only; non-demo operational records preserved',
      })
    );
    this.save(cleaned, {
      expectedRevision: loaded.revision,
      expectedFingerprint: loaded.fingerprint,
    });
    return cleaned;
  }

  exportValidatedJson(db: FoodTraceDatabase): string {
    const validated = DatabaseBackupSchema.parse({
      ...db,
      schemaVersion: SCHEMA_VERSION,
      auditTrail: db.auditTrail ?? [],
    });
    return JSON.stringify(validated, null, 2);
  }

  exportRawRecoverySnapshot(inMemoryDb?: FoodTraceDatabase): RawRecoveryExportPayload {
    let rawStoredText: string | null = null;
    let recoveryMode: StorageRecoveryMode = 'none';

    if (!this.storage) {
      recoveryMode = 'storage_unavailable';
    } else {
      try {
        rawStoredText = this.storage.getItem(STORAGE_KEY);
      } catch {
        recoveryMode = 'storage_unavailable';
      }
    }

    let rawStoredParsed: unknown | null = null;
    if (rawStoredText !== null) {
      if (rawStoredText === '') {
        recoveryMode = 'invalid_json';
      } else {
        try {
          rawStoredParsed = JSON.parse(rawStoredText);
          const inspected = inspectParsedStoragePayload(rawStoredParsed);
          if (inspected.kind === 'unsupported_envelope') {
            recoveryMode = 'unsupported_schema_version';
          } else if (inspected.kind === 'invalid_envelope') {
            recoveryMode = 'corrupted_schema';
          } else {
            const dbPayload =
              inspected.kind === 'valid_envelope'
                ? inspected.databasePayload
                : inspected.databasePayload;
            const fv = extractFutureSchemaVersion(dbPayload);
            if (fv !== null) {
              recoveryMode = 'unsupported_schema_version';
            } else {
              const check = StoredDatabaseSchema.safeParse(migratePayloadIfNeeded(dbPayload));
              recoveryMode = check.success ? 'none' : 'corrupted_schema';
            }
          }
        } catch {
          recoveryMode = 'invalid_json';
          rawStoredParsed = null;
        }
      }
    }

    return {
      exportMode: 'UNVALIDATED_RAW_RECOVERY_EXPORT',
      validated: false,
      exportedAt: new Date().toISOString(),
      recoveryMode,
      storageKey: STORAGE_KEY,
      rawStoredText,
      rawStoredParsed,
      ...(inMemoryDb ? { inMemorySnapshot: inMemoryDb } : {}),
    };
  }

  private parseAndValidateBackupPayload(
    rawJson: string
  ):
    | { ok: true; data: FoodTraceDatabase; sourceSchemaVersion: number }
    | PersistenceFailure {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      return {
        ok: false,
        code: 'INVALID_JSON',
        messageAr: 'ملف النسخ الاحتياطي لا يحتوي على صيغة JSON صالحة.',
        messageEn: 'Backup file does not contain valid JSON syntax.',
        cause: err,
      };
    }

    const futureVersion = extractFutureSchemaVersion(parsed);
    if (futureVersion !== null) {
      return {
        ok: false,
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        messageAr: `ملف النسخ الاحتياطي يستخدم إصدار مخطط غير مدعوم (v${futureVersion}). الحد الأقصى المدعوم هو v${MAX_SUPPORTED_SCHEMA_VERSION}.`,
        messageEn: `Backup file uses unsupported future schema version v${futureVersion} (max supported: v${MAX_SUPPORTED_SCHEMA_VERSION}).`,
      };
    }

    const sourceSchemaVersion =
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { schemaVersion?: unknown }).schemaVersion === 'number'
        ? (parsed as { schemaVersion: number }).schemaVersion
        : 1;

    const migrated = migratePayloadIfNeeded(parsed);
    const result = DatabaseBackupSchema.safeParse(migrated);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const pathLabel = firstIssue?.path.join('.') || 'schema';
      const detail = firstIssue?.message || 'Invalid schema';
      return {
        ok: false,
        code: 'CORRUPTED_SCHEMA',
        messageAr: `فشل التحقق من صحة ملف النسخ الاحتياطي: ${pathLabel} — ${detail}`,
        messageEn: `Backup validation failed at ${pathLabel}: ${detail}`,
        cause: result.error,
      };
    }

    return {
      ok: true,
      data: result.data,
      sourceSchemaVersion,
    };
  }

  private getCurrentReadableDbForPreview(): FoodTraceDatabase {
    if (!this.storage) return createEmptyDatabase();
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyDatabase();
      const parsed = JSON.parse(raw);
      const inspected = inspectParsedStoragePayload(parsed);
      if (inspected.kind === 'unsupported_envelope' || inspected.kind === 'invalid_envelope') {
        return createEmptyDatabase();
      }
      const dbPayload = inspected.databasePayload;
      if (extractFutureSchemaVersion(dbPayload) !== null) return createEmptyDatabase();
      const validated = StoredDatabaseSchema.safeParse(migratePayloadIfNeeded(dbPayload));
      return validated.success ? validated.data : createEmptyDatabase();
    } catch {
      return createEmptyDatabase();
    }
  }

  previewBackupImport(rawJson: string): BackupImportPreview {
    const existingDb = this.getCurrentReadableDbForPreview();
    const existingCounts = getBackupCounts(existingDb);
    const existingOperationalCount =
      existingDb.products.filter((p) => !p.isDemo).length +
      existingDb.batches.filter((b) => !b.isDemo).length +
      existingDb.standards.filter((s) => !s.isDemo).length +
      existingDb.inspections.filter((i) => !i.isDemo).length +
      existingDb.storageInstructions.filter((s) => !s.isDemo).length;
    const existingHasOperationalData = existingOperationalCount > 0;

    const validated = this.parseAndValidateBackupPayload(rawJson);
    if (!validated.ok) {
      return {
        valid: false,
        errorCode: validated.code,
        errorMessageAr: validated.messageAr,
        errorMessageEn: validated.messageEn,
        existingCounts,
        existingHasOperationalData,
        requiresReplacementConfirmation: false,
        conflicts: {
          duplicateProductIds: [],
          duplicateBatchIds: [],
          duplicateBatchNumbers: [],
          duplicateStandardIds: [],
          duplicateInspectionIds: [],
          existingOperationalCount,
          existingAuditEventsCount: existingDb.auditTrail?.length ?? 0,
        },
      };
    }

    const incoming = validated.data;
    const incomingCounts = getBackupCounts(incoming);

    const existingProdSet = new Set(existingDb.products.map((p) => p.id.toLowerCase()));
    const existingBatchSet = new Set(existingDb.batches.map((b) => b.id.toLowerCase()));
    const existingBatchNumSet = new Set(existingDb.batches.map((b) => b.batchNumber.toLowerCase()));
    const existingStdSet = new Set(existingDb.standards.map((s) => s.id.toLowerCase()));
    const existingInsSet = new Set(existingDb.inspections.map((i) => i.id.toLowerCase()));

    const existingTotalItems =
      existingCounts.products +
      existingCounts.batches +
      existingCounts.standards +
      existingCounts.inspections +
      existingCounts.storageInstructions +
      existingCounts.auditEvents;

    return {
      valid: true,
      sourceSchemaVersion: validated.sourceSchemaVersion,
      incomingCounts,
      existingCounts,
      existingHasOperationalData,
      requiresReplacementConfirmation: existingTotalItems > 0,
      conflicts: {
        duplicateProductIds: incoming.products
          .filter((p) => existingProdSet.has(p.id.toLowerCase()))
          .map((p) => p.id),
        duplicateBatchIds: incoming.batches
          .filter((b) => existingBatchSet.has(b.id.toLowerCase()))
          .map((b) => b.id),
        duplicateBatchNumbers: incoming.batches
          .filter((b) => existingBatchNumSet.has(b.batchNumber.toLowerCase()))
          .map((b) => b.batchNumber),
        duplicateStandardIds: incoming.standards
          .filter((s) => existingStdSet.has(s.id.toLowerCase()))
          .map((s) => s.id),
        duplicateInspectionIds: incoming.inspections
          .filter((i) => existingInsSet.has(i.id.toLowerCase()))
          .map((i) => i.id),
        existingOperationalCount,
        existingAuditEventsCount: existingCounts.auditEvents,
      },
    };
  }

  private archiveRawBeforeReplacement(
    prefix: string,
    rawToArchive: string
  ): PersistenceResult<string> {
    if (!this.storage) {
      return {
        ok: false,
        code: 'BACKUP_PRESERVATION_FAILED',
        messageAr: 'تعذر حفظ نسخة احتياطية قبل الاستبدال لأن التخزين المحلي غير متاح.',
        messageEn: 'Failed to preserve pre-replacement backup because LocalStorage is unavailable.',
      };
    }
    const backupKey = `${prefix}${Date.now()}`;
    try {
      this.storage.setItem(backupKey, rawToArchive);
      const readBack = this.storage.getItem(backupKey);
      if (readBack !== rawToArchive) {
        return {
          ok: false,
          code: 'BACKUP_PRESERVATION_FAILED',
          messageAr:
            'فشل التحقق من حفظ النسخة الاحتياطية السابقة قبل الاستبدال؛ تم إلغاء العملية حفاظًا على البيانات.',
          messageEn:
            'Pre-replacement backup verification failed; operation aborted to protect existing data.',
        };
      }
      return {
        ok: true,
        data: backupKey,
        revision: this.knownRevision,
        fingerprint: this.knownFingerprint,
        serializedBytes: rawToArchive.length,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        code: 'BACKUP_PRESERVATION_FAILED',
        messageAr:
          'تعذر أرشفة البيانات وسجل التدقيق الحاليين قبل الاستبدال (قد تكون المساحة ممتلئة)؛ تم إلغاء الاستبدال دون مسح البيانات الحالية.',
        messageEn:
          'Failed to preserve current dataset and audit trail before replacement (storage write error); replacement aborted without modifying existing data.',
        cause: err,
      };
    }
  }

  importValidatedJsonWithResult(
    rawJson: string,
    options?: ImportBackupOptions
  ): PersistenceResult<FoodTraceDatabase> {
    if (!this.storage) {
      return {
        ok: false,
        code: 'STORAGE_UNAVAILABLE',
        messageAr: 'التخزين المحلي غير متاح؛ تعذر استيراد النسخة الاحتياطية.',
        messageEn: 'LocalStorage is unavailable; cannot import backup.',
      };
    }

    if (this.reconciliationRequired) {
      return {
        ok: false,
        code: 'UNKNOWN_COMMIT_OUTCOME',
        messageAr:
          'نتيجة عملية الحفظ السابقة غير مؤكدة؛ أعد التحميل والمراجعة قبل استيراد نسخة احتياطية.',
        messageEn:
          'Previous commit outcome is uncertain; reload and reconcile stored state before importing a backup.',
      };
    }

    const ext = this.checkExternalModification();
    if (ext.modified) {
      return {
        ok: false,
        code: 'EXTERNAL_MODIFICATION_DETECTED',
        messageAr:
          'تم تعديل البيانات المخزنة خارجيًا قبل الاستيراد. أعد التحميل أولًا لتجنب التعارض.',
        messageEn:
          'Stored data was modified externally prior to import. Reload latest data before importing.',
      };
    }

    const validated = this.parseAndValidateBackupPayload(rawJson);
    if (!validated.ok) {
      return validated;
    }

    let prevRaw: string | null = null;
    try {
      prevRaw = this.storage.getItem(STORAGE_KEY);
    } catch (err) {
      const classified = classifyStorageException(err, 'read');
      return {
        ok: false,
        code: classified.code,
        messageAr: classified.messageAr,
        messageEn: classified.messageEn,
        cause: err,
      };
    }

    const preview = this.previewBackupImport(rawJson);
    if (preview.requiresReplacementConfirmation && !options?.confirmReplacement) {
      return {
        ok: false,
        code: 'IMPORT_CONFIRMATION_REQUIRED',
        messageAr:
          'تحتوي قاعدة البيانات الحالية على سجلات قائمة. يجب تأكيد الاستبدال صراحةً بعد مراجعة معاينة الاستيراد.',
        messageEn:
          'Existing records are present in storage. Explicit replacement confirmation is required after reviewing the import preview.',
      };
    }

    let preservedBackupNote = '';
    if (prevRaw !== null) {
      const archived = this.archiveRawBeforeReplacement(PRE_REPLACE_BACKUP_KEY_PREFIX, prevRaw);
      if (!archived.ok) {
        return archived;
      }
      preservedBackupNote = `; previous dataset & ${preview.existingCounts.auditEvents} audit event(s) archived under ${archived.data}`;
    }

    const normalized: FoodTraceDatabase = appendAuditEvent(
      {
        ...validated.data,
        schemaVersion: SCHEMA_VERSION,
        auditTrail: validated.data.auditTrail ?? [],
      },
      createAuditEvent({
        entityType: 'database',
        entityId: 'backup-import',
        operationType: 'backup_import',
        reason: `Imported validated backup (${validated.data.products.length} products, ${validated.data.batches.length} batches)${preservedBackupNote}`,
      })
    );

    return this.saveWithResult(normalized, { forceRecoveryWrite: prevRaw === null });
  }

  importValidatedJson(rawJson: string, options?: ImportBackupOptions): FoodTraceDatabase {
    const res = this.importValidatedJsonWithResult(rawJson, options);
    if (!res.ok) {
      throw new PersistenceError(res.code, res.messageAr, res.messageEn, res.cause);
    }
    return res.data;
  }

  confirmRecoveryReset(actorLabel?: string): PersistenceResult<LoadDatabaseResult> {
    if (!this.storage) {
      return {
        ok: false,
        code: 'STORAGE_UNAVAILABLE',
        messageAr: 'التخزين المحلي غير متاح؛ تعذر تنفيذ إعادة التعيين.',
        messageEn: 'LocalStorage is unavailable; cannot confirm recovery reset.',
      };
    }

    if (this.reconciliationRequired) {
      return {
        ok: false,
        code: 'UNKNOWN_COMMIT_OUTCOME',
        messageAr:
          'نتيجة عملية الحفظ السابقة غير مؤكدة؛ يجب إعادة التحميل والمراجعة قبل تنفيذ أي إجراء استعادة.',
        messageEn:
          'Previous commit outcome is uncertain; reload and reconcile before confirming recovery reset.',
      };
    }

    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STORAGE_KEY);
    } catch (err) {
      const classified = classifyStorageException(err, 'read');
      return {
        ok: false,
        code: classified.code,
        messageAr: classified.messageAr,
        messageEn: classified.messageEn,
        cause: err,
      };
    }

    let archiveKey = '';
    if (raw !== null) {
      const archived = this.archiveRawBeforeReplacement(CORRUPTED_BACKUP_KEY_PREFIX, raw);
      if (!archived.ok) {
        return archived;
      }
      archiveKey = archived.data;
    }

    const resetDb = appendAuditEvent(
      createEmptyDatabase(),
      createAuditEvent({
        entityType: 'database',
        entityId: 'recovery-reset',
        operationType: 'recovery_reset',
        reason: archiveKey
          ? `Confirmed recovery reset after archiving raw payload under ${archiveKey}`
          : 'Confirmed recovery reset from empty recovery state',
        actorLabel,
      })
    );

    const saveRes = this.saveWithResult(resetDb, { forceRecoveryWrite: true });
    if (!saveRes.ok) {
      return saveRes;
    }
    this.migrationBlockedReadOnly = false;

    return {
      ok: true,
      data: {
        database: saveRes.data,
        recovery: {
          recoveredFromCorruption: false,
          readOnlyRecoveryMode: false,
          recoveryMode: 'none',
          storageAvailable: true,
          rawStoredDataPreserved: Boolean(archiveKey),
        },
        revision: saveRes.revision,
        fingerprint: saveRes.fingerprint,
      },
      revision: saveRes.revision,
      fingerprint: saveRes.fingerprint,
      serializedBytes: saveRes.serializedBytes,
      timestamp: saveRes.timestamp,
    };
  }

  confirmRecoveryReplaceWithBackup(
    rawJson: string,
    actorLabel?: string
  ): PersistenceResult<LoadDatabaseResult> {
    if (!this.storage) {
      return {
        ok: false,
        code: 'STORAGE_UNAVAILABLE',
        messageAr: 'التخزين المحلي غير متاح؛ تعذر استبدال البيانات.',
        messageEn: 'LocalStorage is unavailable; cannot replace recovery data.',
      };
    }

    if (this.reconciliationRequired) {
      return {
        ok: false,
        code: 'UNKNOWN_COMMIT_OUTCOME',
        messageAr:
          'نتيجة عملية الحفظ السابقة غير مؤكدة؛ يجب إعادة التحميل والمراجعة قبل استبدال البيانات.',
        messageEn:
          'Previous commit outcome is uncertain; reload and reconcile before replacing recovery data.',
      };
    }

    const validated = this.parseAndValidateBackupPayload(rawJson);
    if (!validated.ok) {
      return validated;
    }

    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STORAGE_KEY);
    } catch (err) {
      const classified = classifyStorageException(err, 'read');
      return {
        ok: false,
        code: classified.code,
        messageAr: classified.messageAr,
        messageEn: classified.messageEn,
        cause: err,
      };
    }

    let archiveKey = '';
    if (raw !== null) {
      const archived = this.archiveRawBeforeReplacement(CORRUPTED_BACKUP_KEY_PREFIX, raw);
      if (!archived.ok) {
        return archived;
      }
      archiveKey = archived.data;
    }

    const nextDb = appendAuditEvent(
      {
        ...validated.data,
        schemaVersion: SCHEMA_VERSION,
        auditTrail: validated.data.auditTrail ?? [],
      },
      createAuditEvent({
        entityType: 'database',
        entityId: 'recovery-replace',
        operationType: 'recovery_replace',
        reason: archiveKey
          ? `Confirmed recovery replacement from validated backup after archiving raw payload under ${archiveKey}`
          : 'Confirmed recovery replacement from validated backup',
        actorLabel,
      })
    );

    const saveRes = this.saveWithResult(nextDb, { forceRecoveryWrite: true });
    if (!saveRes.ok) {
      return saveRes;
    }
    this.migrationBlockedReadOnly = false;

    return {
      ok: true,
      data: {
        database: saveRes.data,
        recovery: {
          recoveredFromCorruption: false,
          readOnlyRecoveryMode: false,
          recoveryMode: 'none',
          storageAvailable: true,
          rawStoredDataPreserved: Boolean(archiveKey),
        },
        revision: saveRes.revision,
        fingerprint: saveRes.fingerprint,
      },
      revision: saveRes.revision,
      fingerprint: saveRes.fingerprint,
      serializedBytes: saveRes.serializedBytes,
      timestamp: saveRes.timestamp,
    };
  }
}

export class AsyncLocalStorageFoodTraceRepository implements IAsyncFoodTraceRepository {
  private readonly inner: LocalStorageFoodTraceRepository;

  constructor(storageOrRepo?: Storage | LocalStorageFoodTraceRepository) {
    this.inner =
      storageOrRepo instanceof LocalStorageFoodTraceRepository
        ? storageOrRepo
        : new LocalStorageFoodTraceRepository(storageOrRepo);
  }

  getSyncRepository(): LocalStorageFoodTraceRepository {
    return this.inner;
  }

  async load(): Promise<LoadDatabaseResult> {
    return this.inner.load();
  }

  async saveWithResult(
    db: FoodTraceDatabase,
    options?: SaveDatabaseOptions
  ): Promise<PersistenceResult<FoodTraceDatabase>> {
    return this.inner.saveWithResult(db, options);
  }

  async checkExternalModification(): Promise<ExternalModificationCheckResult> {
    return this.inner.checkExternalModification();
  }

  async importValidatedJsonWithResult(
    rawJson: string,
    options?: ImportBackupOptions
  ): Promise<PersistenceResult<FoodTraceDatabase>> {
    return this.inner.importValidatedJsonWithResult(rawJson, options);
  }

  async confirmRecoveryReset(actorLabel?: string): Promise<PersistenceResult<LoadDatabaseResult>> {
    return this.inner.confirmRecoveryReset(actorLabel);
  }

  async confirmRecoveryReplaceWithBackup(
    rawJson: string,
    actorLabel?: string
  ): Promise<PersistenceResult<LoadDatabaseResult>> {
    return this.inner.confirmRecoveryReplaceWithBackup(rawJson, actorLabel);
  }
}

export const defaultRepository = new LocalStorageFoodTraceRepository();
