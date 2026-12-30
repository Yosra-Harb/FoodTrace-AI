import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { STORAGE_KEY, STORAGE_REVISION_KEY } from '../config/constants';
import {
  addBatchToDb,
  addInspectionToDb,
  addProductToDb,
  addStandardToDb,
  archiveBatchInDb,
  archiveProductInDb,
  archiveStandardInDb,
  archiveStorageInstructionInDb,
  correctDistributionInDb,
  restoreBatchInDb,
  restoreProductInDb,
  restoreStandardInDb,
  restoreStorageInstructionInDb,
  updateBatchInDb,
  updateCorrectiveActionInDb,
  updateInspectionInDb,
  updateProductInDb,
  updateSettingsInDb,
  updateStandardInDb,
  upsertStorageInstructionInDb,
  voidDistributionInDb,
  voidInspectionInDb,
  type ControlledUpdateOptions,
} from '../domain/databaseOperations';
import {
  defaultRepository,
  hasOperationalRecords,
} from '../repositories/localStorageRepository';
import {
  type IFoodTraceRepository,
  type ImportBackupOptions,
  type RawRecoveryExportPayload,
} from '../repositories/types';
import type {
  ApplicationSettings,
  BackupImportPreview,
  Batch,
  CorrectiveAction,
  DistributionRecord,
  FoodTraceDatabase,
  PersistenceStatusState,
  Product,
  QualityInspection,
  StandardReference,
  StorageInstruction,
  StorageRecoveryInfo,
} from '../types';
import { AppTransactionService } from './transactionService';

interface AppDataContextValue {
  db: FoodTraceDatabase;
  recovery: StorageRecoveryInfo;
  persistenceStatus: PersistenceStatusState;
  hasDemoRecords: boolean;
  hasOperationalData: boolean;
  dismissRecoveryNotice: () => void;
  clearPersistenceStatus: () => void;
  retryLastFailedCommit: () => boolean;
  reloadFromStorage: () => void;

  // Products Lifecycle & Controlled Corrections
  createProduct: (product: Product) => void;
  updateProduct: (originalId: string, updated: Product, options?: ControlledUpdateOptions) => void;
  archiveProduct: (id: string, reason: string) => void;
  restoreProduct: (id: string, reason: string) => void;

  // Batches & Distribution Lifecycle
  createBatch: (batch: Batch) => void;
  updateBatch: (id: string, updated: Batch, options?: ControlledUpdateOptions) => void;
  archiveBatch: (id: string, reason: string) => void;
  restoreBatch: (id: string, reason: string) => void;
  correctDistribution: (
    batchId: string,
    distributionId: string,
    replacement: Omit<
      DistributionRecord,
      'lifecycleState' | 'supersededByDistributionId' | 'voidedAt' | 'voidReason'
    >,
    reason: string
  ) => void;
  voidDistribution: (batchId: string, distributionId: string, reason: string) => void;

  // Quality & Standards Lifecycle
  createStandard: (standard: StandardReference) => void;
  updateStandard: (
    id: string,
    updated: StandardReference,
    options?: ControlledUpdateOptions
  ) => void;
  archiveStandard: (id: string, reason: string) => void;
  restoreStandard: (id: string, reason: string) => void;
  createInspection: (inspection: QualityInspection) => void;
  updateInspection: (
    id: string,
    updated: QualityInspection,
    options?: ControlledUpdateOptions
  ) => void;
  voidInspection: (id: string, reason: string) => void;
  updateCorrectiveAction: (
    inspectionId: string,
    actionId: string,
    patch: Partial<CorrectiveAction>,
    reason: string
  ) => void;

  // Storage Instructions Lifecycle
  upsertStorageInstruction: (
    instruction: StorageInstruction,
    options?: ControlledUpdateOptions
  ) => void;
  archiveStorageInstruction: (id: string, reason: string) => void;
  restoreStorageInstruction: (id: string, reason: string) => void;

  // Settings, Recovery & Data Management
  updateSettings: (partial: Partial<ApplicationSettings>) => void;
  loadDemoData: () => void;
  clearDemoDataOnly: () => void;
  resetAllData: () => void;
  exportBackupJson: () => string;
  exportRawRecoveryData: () => RawRecoveryExportPayload;
  previewBackupImport: (rawJson: string) => BackupImportPreview;
  importBackupJson: (rawJson: string, options?: ImportBackupOptions) => void;
  confirmRecoveryReset: () => void;
  confirmRecoveryReplaceWithBackup: (rawJson: string) => void;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

export const AppDataProvider: React.FC<{
  repository?: IFoodTraceRepository;
  children: React.ReactNode;
}> = ({ repository = defaultRepository, children }) => {
  const service = useMemo(() => new AppTransactionService(repository), [repository]);
  const [snapshot, setSnapshot] = useState(() => service.getSnapshot());

  useEffect(() => {
    setSnapshot(service.getSnapshot());
    return service.subscribe(setSnapshot);
  }, [service]);

  // Detect multi-tab or external storage modifications via browser 'storage' event
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleStorageEvent = (event: StorageEvent) => {
      if (
        event.key !== null &&
        event.key !== STORAGE_KEY &&
        event.key !== STORAGE_REVISION_KEY
      ) {
        return;
      }
      service.handleExternalStorageEvent(event.key);
    };
    window.addEventListener('storage', handleStorageEvent);
    return () => window.removeEventListener('storage', handleStorageEvent);
  }, [service]);

  const { db, recovery, persistenceStatus } = snapshot;

  const executeTransaction = useCallback(
    (buildNextDb: (current: FoodTraceDatabase) => FoodTraceDatabase) => {
      service.executeTransaction(buildNextDb);
    },
    [service]
  );

  const dismissRecoveryNotice = useCallback(() => {
    service.dismissRecoveryNotice();
  }, [service]);

  const clearPersistenceStatus = useCallback(() => {
    service.clearPersistenceStatus();
  }, [service]);

  const retryLastFailedCommit = useCallback((): boolean => {
    return service.retryLastFailedCommit();
  }, [service]);

  const reloadFromStorage = useCallback(() => {
    service.reloadFromStorage();
  }, [service]);

  const hasDemoRecords = useMemo(
    () =>
      db.products.some((p) => p.isDemo) ||
      db.batches.some((b) => b.isDemo) ||
      db.standards.some((s) => s.isDemo) ||
      db.inspections.some((i) => i.isDemo) ||
      db.storageInstructions.some((s) => s.isDemo),
    [db]
  );

  const hasOperationalData = useMemo(() => hasOperationalRecords(db), [db]);

  const createProduct = useCallback(
    (product: Product) => {
      executeTransaction((current) => addProductToDb(current, product));
    },
    [executeTransaction]
  );

  const updateProduct = useCallback(
    (originalId: string, updated: Product, options?: ControlledUpdateOptions) => {
      executeTransaction((current) => updateProductInDb(current, originalId, updated, options));
    },
    [executeTransaction]
  );

  const archiveProduct = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => archiveProductInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const restoreProduct = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => restoreProductInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const createBatch = useCallback(
    (batch: Batch) => {
      executeTransaction((current) => addBatchToDb(current, batch));
    },
    [executeTransaction]
  );

  const updateBatch = useCallback(
    (id: string, updated: Batch, options?: ControlledUpdateOptions) => {
      executeTransaction((current) => updateBatchInDb(current, id, updated, options));
    },
    [executeTransaction]
  );

  const archiveBatch = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => archiveBatchInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const restoreBatch = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => restoreBatchInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const correctDistribution = useCallback(
    (
      batchId: string,
      distributionId: string,
      replacement: Omit<
        DistributionRecord,
        'lifecycleState' | 'supersededByDistributionId' | 'voidedAt' | 'voidReason'
      >,
      reason: string
    ) => {
      executeTransaction((current) =>
        correctDistributionInDb(current, batchId, distributionId, replacement, reason)
      );
    },
    [executeTransaction]
  );

  const voidDistribution = useCallback(
    (batchId: string, distributionId: string, reason: string) => {
      executeTransaction((current) =>
        voidDistributionInDb(current, batchId, distributionId, reason)
      );
    },
    [executeTransaction]
  );

  const createStandard = useCallback(
    (standard: StandardReference) => {
      executeTransaction((current) => addStandardToDb(current, standard));
    },
    [executeTransaction]
  );

  const updateStandard = useCallback(
    (id: string, updated: StandardReference, options?: ControlledUpdateOptions) => {
      executeTransaction((current) => updateStandardInDb(current, id, updated, options));
    },
    [executeTransaction]
  );

  const archiveStandard = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => archiveStandardInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const restoreStandard = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => restoreStandardInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const createInspection = useCallback(
    (inspection: QualityInspection) => {
      executeTransaction((current) => addInspectionToDb(current, inspection));
    },
    [executeTransaction]
  );

  const updateInspection = useCallback(
    (id: string, updated: QualityInspection, options?: ControlledUpdateOptions) => {
      executeTransaction((current) => updateInspectionInDb(current, id, updated, options));
    },
    [executeTransaction]
  );

  const voidInspection = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => voidInspectionInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const updateCorrectiveAction = useCallback(
    (
      inspectionId: string,
      actionId: string,
      patch: Partial<CorrectiveAction>,
      reason: string
    ) => {
      executeTransaction((current) =>
        updateCorrectiveActionInDb(current, inspectionId, actionId, patch, reason)
      );
    },
    [executeTransaction]
  );

  const upsertStorageInstruction = useCallback(
    (instruction: StorageInstruction, options?: ControlledUpdateOptions) => {
      executeTransaction((current) =>
        upsertStorageInstructionInDb(current, instruction, options)
      );
    },
    [executeTransaction]
  );

  const archiveStorageInstruction = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => archiveStorageInstructionInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const restoreStorageInstruction = useCallback(
    (id: string, reason: string) => {
      executeTransaction((current) => restoreStorageInstructionInDb(current, id, reason));
    },
    [executeTransaction]
  );

  const updateSettings = useCallback(
    (partial: Partial<ApplicationSettings>) => {
      executeTransaction((current) => updateSettingsInDb(current, partial));
    },
    [executeTransaction]
  );

  const loadDemoData = useCallback(() => {
    service.runRepositoryMutation(() => repository.loadDemoData(true), {
      ar: 'تم تحميل البيانات التجريبية وحفظها محليًا.',
      en: 'Demo dataset loaded and saved locally.',
    });
  }, [repository, service]);

  const clearDemoDataOnly = useCallback(() => {
    service.runRepositoryMutation(() => repository.clearDemoDataOnly(), {
      ar: 'تمت إزالة البيانات التجريبية وحفظ السجلات التشغيلية.',
      en: 'Demo data cleared and operational records preserved.',
    });
  }, [repository, service]);

  const resetAllData = useCallback(() => {
    service.runRepositoryMutation(() => repository.resetToEmpty(), {
      ar: 'تم تفريغ السجلات غير التشغيلية وحفظ الحالة الفارغة.',
      en: 'Non-operational storage reset and saved.',
    });
  }, [repository, service]);

  const exportBackupJson = useCallback(() => {
    return service.exportValidatedJson();
  }, [service]);

  const exportRawRecoveryData = useCallback(() => {
    return service.exportRawRecoveryData();
  }, [service]);

  const previewBackupImport = useCallback(
    (rawJson: string) => {
      return service.previewBackupImport(rawJson);
    },
    [service]
  );

  const importBackupJson = useCallback(
    (rawJson: string, options?: ImportBackupOptions) => {
      service.importBackupJson(rawJson, options);
    },
    [service]
  );

  const confirmRecoveryReset = useCallback(() => {
    service.confirmRecoveryReset();
  }, [service]);

  const confirmRecoveryReplaceWithBackup = useCallback(
    (rawJson: string) => {
      service.confirmRecoveryReplaceWithBackup(rawJson);
    },
    [service]
  );

  const value: AppDataContextValue = {
    db,
    recovery,
    persistenceStatus,
    hasDemoRecords,
    hasOperationalData,
    dismissRecoveryNotice,
    clearPersistenceStatus,
    retryLastFailedCommit,
    reloadFromStorage,
    createProduct,
    updateProduct,
    archiveProduct,
    restoreProduct,
    createBatch,
    updateBatch,
    archiveBatch,
    restoreBatch,
    correctDistribution,
    voidDistribution,
    createStandard,
    updateStandard,
    archiveStandard,
    restoreStandard,
    createInspection,
    updateInspection,
    voidInspection,
    updateCorrectiveAction,
    upsertStorageInstruction,
    archiveStorageInstruction,
    restoreStorageInstruction,
    updateSettings,
    loadDemoData,
    clearDemoDataOnly,
    resetAllData,
    exportBackupJson,
    exportRawRecoveryData,
    previewBackupImport,
    importBackupJson,
    confirmRecoveryReset,
    confirmRecoveryReplaceWithBackup,
  };

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
};

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) {
    throw new Error('useAppData must be used inside AppDataProvider');
  }
  return ctx;
}
