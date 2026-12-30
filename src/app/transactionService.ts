import { STORAGE_KEY, STORAGE_REVISION_KEY } from '../config/constants';
import {
  PersistenceError,
  type IFoodTraceRepository,
  type ImportBackupOptions,
  type LoadDatabaseResult,
  type RawRecoveryExportPayload,
} from '../repositories/types';
import type {
  BackupImportPreview,
  FoodTraceDatabase,
  PersistenceStatusState,
  StorageRecoveryInfo,
} from '../types';

export function initialStatusFromRecovery(recovery: StorageRecoveryInfo): PersistenceStatusState {
  if (!recovery.storageAvailable || recovery.recoveryMode === 'storage_unavailable') {
    return {
      status: 'storage_unavailable',
      code: 'STORAGE_UNAVAILABLE',
      messageAr: recovery.messageAr,
      messageEn: recovery.messageEn,
      timestamp: new Date().toISOString(),
      canRetry: false,
    };
  }
  if (recovery.readOnlyRecoveryMode) {
    return {
      status: 'recovery_read_only',
      code: 'RECOVERY_MODE_READ_ONLY',
      messageAr: recovery.messageAr,
      messageEn: recovery.messageEn,
      timestamp: recovery.corruptedTimestamp ?? new Date().toISOString(),
      canRetry: false,
    };
  }
  return { status: 'idle' };
}

export interface TransactionSnapshot {
  db: FoodTraceDatabase;
  revision: number;
  fingerprint: string;
  recovery: StorageRecoveryInfo;
  persistenceStatus: PersistenceStatusState;
  reconciliationRequired: boolean;
}

function isLoadReconciliationRequired(
  loaded: LoadDatabaseResult,
  repository: IFoodTraceRepository
): boolean {
  return Boolean(loaded.reconciliationRequired || repository.isReconciliationRequired?.());
}

function statusFromLoadResult(
  loaded: LoadDatabaseResult,
  reconciliationRequired: boolean
): PersistenceStatusState {
  if (reconciliationRequired) {
    return {
      status: 'reconciliation_required',
      code: 'UNKNOWN_COMMIT_OUTCOME',
      messageAr:
        loaded.recovery.messageAr ??
        'نتيجة عملية الترحيل أو الحفظ غير مؤكدة. يجب إعادة التحميل والمراجعة قبل تنفيذ أي تعديل.',
      messageEn:
        loaded.recovery.messageEn ??
        'Migration or commit outcome is uncertain. Reload and reconcile stored data before making changes.',
      timestamp: new Date().toISOString(),
      canRetry: false,
    };
  }
  return initialStatusFromRecovery(loaded.recovery);
}

/**
 * Production transactional application service coordinating optimistic concurrency,
 * atomic commit verification, UNKNOWN_COMMIT_OUTCOME reconciliation locks,
 * and read-only recovery state without duplicating logic across UI and tests.
 */
export class AppTransactionService {
  private readonly repository: IFoodTraceRepository;
  private db: FoodTraceDatabase;
  private revision: number;
  private fingerprint: string;
  private recovery: StorageRecoveryInfo;
  private persistenceStatus: PersistenceStatusState;
  private reconciliationRequired: boolean = false;
  private retryFn: (() => void) | null = null;
  private listeners: Set<(snapshot: TransactionSnapshot) => void> = new Set();

  constructor(repository: IFoodTraceRepository) {
    this.repository = repository;
    const loaded = repository.load();
    this.db = loaded.database;
    this.revision = loaded.revision;
    this.fingerprint = loaded.fingerprint;
    this.recovery = loaded.recovery;
    this.reconciliationRequired = isLoadReconciliationRequired(loaded, repository);
    this.persistenceStatus = statusFromLoadResult(loaded, this.reconciliationRequired);
  }

  getSnapshot(): TransactionSnapshot {
    return {
      db: this.db,
      revision: this.revision,
      fingerprint: this.fingerprint,
      recovery: this.recovery,
      persistenceStatus: this.persistenceStatus,
      reconciliationRequired: this.reconciliationRequired,
    };
  }

  canRetry(): boolean {
    return !this.reconciliationRequired && this.retryFn !== null;
  }

  subscribe(listener: (snapshot: TransactionSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private applyCommittedState(
    nextDb: FoodTraceDatabase,
    nextRevision: number,
    nextFingerprint: string,
    nextRecovery?: StorageRecoveryInfo,
    statusMessage?: { ar: string; en: string }
  ): void {
    this.db = nextDb;
    this.revision = nextRevision;
    this.fingerprint = nextFingerprint;
    if (nextRecovery) {
      this.recovery = nextRecovery;
    }
    this.reconciliationRequired = false;
    this.retryFn = null;
    this.persistenceStatus = {
      status: 'saved',
      timestamp: new Date().toISOString(),
      messageAr: statusMessage?.ar ?? 'تم حفظ التغييرات محليًا بنجاح.',
      messageEn: statusMessage?.en ?? 'Changes committed locally.',
      canRetry: false,
    };
    this.emit();
  }

  private applyLoadResult(loaded: LoadDatabaseResult): void {
    this.db = loaded.database;
    this.revision = loaded.revision;
    this.fingerprint = loaded.fingerprint;
    this.recovery = loaded.recovery;
    this.reconciliationRequired = isLoadReconciliationRequired(loaded, this.repository);
    this.retryFn = null;
    this.persistenceStatus = statusFromLoadResult(loaded, this.reconciliationRequired);
    this.emit();
  }

  private enterReconciliationRequired(
    messageAr?: string,
    messageEn?: string,
    cause?: unknown
  ): never {
    this.reconciliationRequired = true;
    this.retryFn = null;
    const ar =
      messageAr ??
      'نتيجة عملية الحفظ السابقة غير مؤكدة. يجب إعادة تحميل البيانات ومراجعتها قبل تنفيذ أي حفظ أو إعادة محاولة أو استعادة.';
    const en =
      messageEn ??
      'Previous commit outcome is uncertain. Reload and reconcile stored data before retrying, mutating, or running recovery.';
    this.persistenceStatus = {
      status: 'reconciliation_required',
      code: 'UNKNOWN_COMMIT_OUTCOME',
      messageAr: ar,
      messageEn: en,
      timestamp: new Date().toISOString(),
      canRetry: false,
    };
    this.emit();
    throw new PersistenceError('UNKNOWN_COMMIT_OUTCOME', ar, en, cause);
  }

  executeTransaction(buildNextDb: (current: FoodTraceDatabase) => FoodTraceDatabase): void {
    if (this.reconciliationRequired) {
      this.enterReconciliationRequired(
        this.persistenceStatus.messageAr,
        this.persistenceStatus.messageEn
      );
    }

    if (this.recovery.readOnlyRecoveryMode) {
      const err = new PersistenceError(
        this.recovery.storageAvailable ? 'RECOVERY_MODE_READ_ONLY' : 'STORAGE_UNAVAILABLE',
        this.recovery.messageAr ??
          'التطبيق في وضع القراءة فقط للاستعادة. استخدم أدوات الاستعادة قبل حفظ أي تعديل.',
        this.recovery.messageEn ??
          'Application is in Read-Only Recovery Mode. Resolve recovery before saving changes.'
      );
      this.retryFn = null;
      this.persistenceStatus = {
        status: this.recovery.storageAvailable ? 'recovery_read_only' : 'storage_unavailable',
        code: err.code,
        messageAr: err.messageAr,
        messageEn: err.messageEn,
        timestamp: new Date().toISOString(),
        canRetry: false,
      };
      this.emit();
      throw err;
    }

    const extCheck = this.repository.checkExternalModification();
    if (
      extCheck.modified ||
      extCheck.currentRevision !== this.revision ||
      extCheck.currentFingerprint !== this.fingerprint
    ) {
      const conflictErr = new PersistenceError(
        'EXTERNAL_MODIFICATION_DETECTED',
        'تم تعديل البيانات المخزنة في تبويب أو جلسة أخرى. أعد تحميل أحدث نسخة لتجنب الكتابة فوق التغييرات.',
        'Stored data was modified externally in another tab or session. Reload the latest data before saving.'
      );
      this.retryFn = null;
      this.persistenceStatus = {
        status: 'external_conflict',
        code: conflictErr.code,
        messageAr: conflictErr.messageAr,
        messageEn: conflictErr.messageEn,
        timestamp: new Date().toISOString(),
        canRetry: false,
      };
      this.emit();
      throw conflictErr;
    }

    const nextDb = buildNextDb(this.db);

    const saveRes = this.repository.saveWithResult(nextDb, {
      expectedRevision: this.revision,
      expectedFingerprint: this.fingerprint,
    });

    if (!saveRes.ok) {
      if (saveRes.code === 'UNKNOWN_COMMIT_OUTCOME') {
        this.enterReconciliationRequired(saveRes.messageAr, saveRes.messageEn, saveRes.cause);
      }

      const isConflict = saveRes.code === 'EXTERNAL_MODIFICATION_DETECTED';
      const isUnavailable =
        saveRes.code === 'STORAGE_UNAVAILABLE' || saveRes.code === 'SECURITY_ERROR';
      const isNonRetryableContractError =
        saveRes.code === 'INVALID_ENVELOPE' ||
        saveRes.code === 'REVISION_OVERFLOW' ||
        saveRes.code === 'UNSUPPORTED_SCHEMA_VERSION' ||
        saveRes.code === 'CORRUPTED_SCHEMA' ||
        saveRes.code === 'SERIALIZATION_FAILED';
      const allowRetry = !isConflict && !isNonRetryableContractError;

      this.retryFn = allowRetry
        ? () => {
            this.executeTransaction(buildNextDb);
          }
        : null;
      this.persistenceStatus = {
        status: isConflict
          ? 'external_conflict'
          : isUnavailable
            ? 'storage_unavailable'
            : 'error',
        code: saveRes.code,
        messageAr: saveRes.messageAr,
        messageEn: saveRes.messageEn,
        timestamp: new Date().toISOString(),
        canRetry: allowRetry,
      };
      this.emit();
      throw new PersistenceError(
        saveRes.code,
        saveRes.messageAr,
        saveRes.messageEn,
        saveRes.cause
      );
    }

    this.applyCommittedState(saveRes.data, saveRes.revision, saveRes.fingerprint);
  }

  runRepositoryMutation(
    fn: () => FoodTraceDatabase,
    statusMessage: { ar: string; en: string }
  ): void {
    if (this.reconciliationRequired) {
      this.enterReconciliationRequired(
        this.persistenceStatus.messageAr,
        this.persistenceStatus.messageEn
      );
    }

    try {
      const next = fn();
      this.applyCommittedState(
        next,
        this.repository.getRevision(),
        this.repository.getFingerprint(),
        undefined,
        statusMessage
      );
    } catch (err) {
      if (err instanceof PersistenceError) {
        if (err.code === 'UNKNOWN_COMMIT_OUTCOME') {
          this.enterReconciliationRequired(err.messageAr, err.messageEn, err.cause);
        }
        this.retryFn = null;
        this.persistenceStatus = {
          status:
            err.code === 'EXTERNAL_MODIFICATION_DETECTED'
              ? 'external_conflict'
              : err.code === 'STORAGE_UNAVAILABLE' || err.code === 'SECURITY_ERROR'
                ? 'storage_unavailable'
                : 'error',
          code: err.code,
          messageAr: err.messageAr,
          messageEn: err.messageEn,
          timestamp: new Date().toISOString(),
          canRetry: false,
        };
        this.emit();
      }
      throw err;
    }
  }

  confirmRecoveryReset(actorLabel?: string): void {
    if (this.reconciliationRequired) {
      this.enterReconciliationRequired(
        'يجب إعادة تحميل البيانات ومراجعتها قبل تنفيذ إعادة التعيين بعد نتيجة حفظ غير مؤكدة.',
        'Reload and reconcile stored state before confirming recovery reset after an uncertain commit outcome.'
      );
    }

    const res = this.repository.confirmRecoveryReset(actorLabel);
    if (!res.ok) {
      if (res.code === 'UNKNOWN_COMMIT_OUTCOME') {
        this.enterReconciliationRequired(res.messageAr, res.messageEn, res.cause);
      }
      this.retryFn = null;
      this.persistenceStatus = {
        status: 'error',
        code: res.code,
        messageAr: res.messageAr,
        messageEn: res.messageEn,
        timestamp: new Date().toISOString(),
        canRetry: false,
      };
      this.emit();
      throw new PersistenceError(res.code, res.messageAr, res.messageEn, res.cause);
    }
    this.applyCommittedState(
      res.data.database,
      res.data.revision,
      res.data.fingerprint,
      res.data.recovery,
      {
        ar: 'تم تأكيد إعادة التعيين بعد أرشفة البيانات الأصلية.',
        en: 'Confirmed recovery reset after preserving original payload.',
      }
    );
  }

  confirmRecoveryReplaceWithBackup(rawJson: string, actorLabel?: string): void {
    if (this.reconciliationRequired) {
      this.enterReconciliationRequired(
        'يجب إعادة تحميل البيانات ومراجعتها قبل استبدال البيانات بعد نتيجة حفظ غير مؤكدة.',
        'Reload and reconcile stored state before replacing recovery data after an uncertain commit outcome.'
      );
    }

    const res = this.repository.confirmRecoveryReplaceWithBackup(rawJson, actorLabel);
    if (!res.ok) {
      if (res.code === 'UNKNOWN_COMMIT_OUTCOME') {
        this.enterReconciliationRequired(res.messageAr, res.messageEn, res.cause);
      }
      this.retryFn = null;
      this.persistenceStatus = {
        status: 'error',
        code: res.code,
        messageAr: res.messageAr,
        messageEn: res.messageEn,
        timestamp: new Date().toISOString(),
        canRetry: false,
      };
      this.emit();
      throw new PersistenceError(res.code, res.messageAr, res.messageEn, res.cause);
    }
    this.applyCommittedState(
      res.data.database,
      res.data.revision,
      res.data.fingerprint,
      res.data.recovery,
      {
        ar: 'تم استبدال بيانات الاستعادة بنسخة احتياطية موثقة.',
        en: 'Recovery state replaced with validated backup.',
      }
    );
  }

  handleExternalStorageEvent(key: string | null): void {
    if (key !== null && key !== STORAGE_KEY && key !== STORAGE_REVISION_KEY) {
      return;
    }
    if (this.reconciliationRequired) {
      return;
    }
    const ext = this.repository.checkExternalModification();
    if (
      ext.modified ||
      ext.currentRevision !== this.revision ||
      ext.currentFingerprint !== this.fingerprint
    ) {
      this.retryFn = null;
      this.persistenceStatus = {
        status: 'external_conflict',
        code: 'EXTERNAL_MODIFICATION_DETECTED',
        messageAr:
          'تم تعديل البيانات المحلية من نافذة أو تبويب آخر. أعد التحميل لمزامنة أحدث التغييرات وتجنب الكتابة فوقها.',
        messageEn:
          'Local storage data was modified from another browser tab or window. Reload latest data to avoid overwriting changes.',
        timestamp: new Date().toISOString(),
        canRetry: false,
      };
      this.emit();
    }
  }

  dismissRecoveryNotice(): void {
    this.recovery = {
      ...this.recovery,
      recoveredFromCorruption: false,
    };
    this.emit();
  }

  clearPersistenceStatus(): void {
    if (
      this.persistenceStatus.status === 'external_conflict' ||
      this.persistenceStatus.status === 'reconciliation_required' ||
      this.persistenceStatus.status === 'recovery_read_only' ||
      this.persistenceStatus.status === 'storage_unavailable'
    ) {
      return;
    }
    this.persistenceStatus = { status: 'idle' };
    this.emit();
  }

  retryLastFailedCommit(): boolean {
    if (this.reconciliationRequired || !this.retryFn) {
      return false;
    }
    const fn = this.retryFn;
    try {
      fn();
      return true;
    } catch {
      return false;
    }
  }

  reloadFromStorage(): void {
    const loaded = this.repository.load();
    this.applyLoadResult(loaded);
  }

  exportValidatedJson(): string {
    return this.repository.exportValidatedJson(this.db);
  }

  exportRawRecoveryData(): RawRecoveryExportPayload {
    return this.repository.exportRawRecoverySnapshot(this.db);
  }

  previewBackupImport(rawJson: string): BackupImportPreview {
    return this.repository.previewBackupImport(rawJson);
  }

  importBackupJson(rawJson: string, options?: ImportBackupOptions): void {
    this.runRepositoryMutation(() => this.repository.importValidatedJson(rawJson, options), {
      ar: 'تم التحقق من النسخة الاحتياطية واستيرادها بنجاح.',
      en: 'Validated backup imported and saved.',
    });
  }
}
