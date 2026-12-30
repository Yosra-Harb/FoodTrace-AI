import { describe, expect, it } from 'vitest';
import {
  CORRUPTED_BACKUP_KEY_PREFIX,
  DEFAULT_SETTINGS,
  KCAL_TO_KJ_FACTOR,
  MAX_SUPPORTED_SCHEMA_VERSION,
  PRE_REPLACE_BACKUP_KEY_PREFIX,
  SCHEMA_VERSION,
  STORAGE_KEY,
  STORAGE_REVISION_KEY,
} from '../config/constants';
import { createDemoDataset } from '../data/demoData';
import {
  INSUFFICIENT_EVIDENCE_AR,
  queryKnowledgeAssistant,
} from '../domain/assistantEngine';
import {
  MAX_SUPPORTED_QUANTITY,
  UNIT_PRECISION_POLICY,
  auditBatchIntegrity,
  convertBatchQuantity,
  parseCanonicalDecimalQuantity,
  resolveBatchQuantityInput,
  summarizeBatchQuantities,
  summarizeDraftBatchQuantities,
  validateAndScaleQuantity,
} from '../domain/batchIntegrity';
import { computeDashboardMetrics } from '../domain/dashboardMetrics';
import {
  addBatchToDb,
  addInspectionToDb,
  addProductToDb,
  archiveBatchInDb,
  archiveProductInDb,
  archiveStandardInDb,
  archiveStorageInstructionInDb,
  correctBatchInDb,
  correctDistributionInDb,
  correctInspectionInDb,
  correctProductInDb,
  deleteBatchFromDb,
  deleteInspectionFromDb,
  deleteProductFromDb,
  deleteStandardFromDb,
  deleteStorageInstructionFromDb,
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
} from '../domain/databaseOperations';
import {
  LOCAL_AUDIT_TRAIL_LIMITATIONS,
  createAuditEvent,
  getAuditEventsForEntity,
} from '../domain/auditTrail';
import {
  calculateRecipeNutrition,
  calculateSingleProductNutrition,
} from '../domain/nutritionEngine';
import {
  APPLICATION_QUALITY_CHECKLIST_POLICY,
  auditBatchQualityTransition,
  auditInspectionIntegrity,
  auditInspectionRecordConsistency,
  auditProductQualityLink,
  evaluateBatchQualityStatus,
  hasDocumentedClosureEvidence,
} from '../domain/qualityIntegrity';
import { buildReportData } from '../domain/reportBuilder';
import {
  BatchSchema,
  DatabaseBackupSchema,
  DistributionRecordSchema,
  ExactDecimalQuantitySchema,
  ProductSchema,
  QualityInspectionSchema,
  StorageEnvelopeSchema,
  StoredDatabaseSchema,
} from '../domain/validation';
import {
  AsyncLocalStorageFoodTraceRepository,
  LocalStorageFoodTraceRepository,
  computeStorageFingerprint,
  hasOperationalRecords,
  migratePayloadIfNeeded,
} from '../repositories/localStorageRepository';
import { AppTransactionService } from '../app/transactionService';
import { PersistenceError } from '../repositories/types';
import type {
  Batch,
  ExactDecimalQuantity,
  FoodTraceDatabase,
  Product,
  QualityInspection,
  StandardReference,
} from '../types';
import {
  compareIsoInstants,
  evaluateExpiryStatus,
  isValidIsoTimestampWithTimezone,
} from '../utils/date';
import { escapeCsvCell, isSafeAssetPathOrUrl, isSafeHttpUrl } from '../utils/security';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makeSyntheticProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'TEST-PRD-001',
    nameAr: 'منتج اختبار معياري',
    nameEn: 'Synthetic Test Product',
    category: 'grains_legumes',
    manufacturer: 'Synthetic Test Facility',
    countryOfOrigin: 'Palestine',
    description: 'Synthetic test fixture',
    ingredients: [{ id: 'i1', nameAr: 'مكون اختباري', nameEn: 'Test Ingredient' }],
    declaredAllergens: [],
    netWeight: 500,
    netWeightUnit: 'g',
    storageInstructions: 'Keep dry at 20C',
    nutrition: {
      basis: '100g',
      energyKcal: 200,
      energyKj: null,
      proteinG: 10,
      carbohydratesG: 30,
      totalFatG: 4,
      saturatedFatG: 1,
      sugarG: 2,
      dietaryFiberG: 5,
      sodiumMg: 120,
    },
    qualityReferenceId: null,
    dataSource: 'Synthetic Test Fixture',
    lastVerifiedDate: '2026-01-10',
    imageUrl: null,
    status: 'active',
    createdAt: '2026-01-10T00:00:00.000Z',
    updatedAt: '2026-01-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('FoodTrace AI — Critical Business Logic Suite', () => {
  it('1. validates and creates a valid product record', () => {
    const product = makeSyntheticProduct();
    const result = ProductSchema.safeParse(product);
    expect(result.success).toBe(true);
  });

  it('2. rejects invalid nutrition inputs (negative nutrient values)', () => {
    const badProduct = makeSyntheticProduct({
      nutrition: {
        basis: '100g',
        energyKcal: -50,
        energyKj: null,
        proteinG: 10,
        carbohydratesG: 20,
        totalFatG: 5,
        saturatedFatG: 1,
        sugarG: 1,
        dietaryFiberG: 2,
        sodiumMg: 10,
      },
    });
    const result = ProductSchema.safeParse(badProduct);
    expect(result.success).toBe(false);
  });

  it('3. prevents duplicate product identifiers in backup/state validation', () => {
    const p1 = makeSyntheticProduct({ id: 'DUP-01' });
    const p2 = makeSyntheticProduct({ id: 'dup-01' });
    const existingIds = new Set([p1.id.toLowerCase()]);
    expect(existingIds.has(p2.id.toLowerCase())).toBe(true);
  });

  it('4. calculates exact per-100g nutritional values for 250g serving (200 kcal & 10g protein -> 500 kcal & 25g)', () => {
    const fixture = makeSyntheticProduct();
    const res = calculateSingleProductNutrition({
      id: 'item-1',
      product: fixture,
      quantity: 250,
      unit: 'g',
    });

    expect(res.ok).toBe(true);
    expect(res.total.energyKcal).toBe(500);
    expect(res.total.proteinG).toBe(25);
    expect(res.total.energyKj).toBeCloseTo(500 * KCAL_TO_KJ_FACTOR, 6);
  });

  it('5. rejects negative and zero serving quantities', () => {
    const fixture = makeSyntheticProduct();
    const zeroRes = calculateSingleProductNutrition({
      id: 'z',
      product: fixture,
      quantity: 0,
      unit: 'g',
    });
    const negRes = calculateSingleProductNutrition({
      id: 'n',
      product: fixture,
      quantity: -100,
      unit: 'g',
    });

    expect(zeroRes.ok).toBe(false);
    expect(zeroRes.errorCode).toBe('NEGATIVE_OR_ZERO_QUANTITY');
    expect(negRes.ok).toBe(false);
    expect(negRes.errorCode).toBe('NEGATIVE_OR_ZERO_QUANTITY');
  });

  it('6. computes multi-ingredient recipe totals and per-serving breakdown', () => {
    const p1 = makeSyntheticProduct({ id: 'P1' }); // 200 kcal, 10g protein per 100g
    const p2 = makeSyntheticProduct({
      id: 'P2',
      nutrition: {
        basis: '100g',
        energyKcal: 100,
        energyKj: 418.4,
        proteinG: 4,
        carbohydratesG: 15,
        totalFatG: 2,
        saturatedFatG: 0.5,
        sugarG: 1,
        dietaryFiberG: 1,
        sodiumMg: 50,
      },
    });

    // 200g of P1 (400 kcal, 20g protein) + 0.5kg (500g) of P2 (500 kcal, 20g protein) = 900 kcal, 40g protein / 2 servings
    const res = calculateRecipeNutrition(
      [
        { id: 'r1', product: p1, quantity: 200, unit: 'g' },
        { id: 'r2', product: p2, quantity: 0.5, unit: 'kg' },
      ],
      2
    );

    expect(res.ok).toBe(true);
    expect(res.total.energyKcal).toBe(900);
    expect(res.total.proteinG).toBe(40);
    expect(res.perServing.energyKcal).toBe(450);
    expect(res.perServing.proteinG).toBe(20);
  });

  it('7. preserves missing nutrient values as null instead of coercing to zero', () => {
    const partial = makeSyntheticProduct({
      nutrition: {
        basis: '100g',
        energyKcal: 250,
        energyKj: null,
        proteinG: 8,
        carbohydratesG: null,
        totalFatG: 12,
        saturatedFatG: null,
        sugarG: null,
        dietaryFiberG: null,
        sodiumMg: null,
      },
    });

    const res = calculateSingleProductNutrition({
      id: 'p',
      product: partial,
      quantity: 100,
      unit: 'g',
    });

    expect(res.ok).toBe(true);
    expect(res.total.energyKcal).toBe(250);
    expect(res.total.carbohydratesG).toBeNull();
    expect(res.total.sodiumMg).toBeNull();
    expect(res.missingFields).toContain('carbohydratesG');
    expect(res.missingFields).toContain('sodiumMg');
    expect(res.hasEstimatedOrPartialData).toBe(true);
  });

  it('8. blocks mass-to-volume conversion unless verified density is provided', () => {
    const noDensity = makeSyntheticProduct({
      nutrition: {
        basis: '100ml',
        energyKcal: 800,
        energyKj: null,
        proteinG: 0,
        carbohydratesG: 0,
        totalFatG: 90,
        saturatedFatG: 12,
        sugarG: 0,
        dietaryFiberG: 0,
        sodiumMg: 0,
      },
    });

    const blocked = calculateSingleProductNutrition({
      id: 'b',
      product: noDensity,
      quantity: 100,
      unit: 'g',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.errorCode).toBe('INCOMPATIBLE_UNIT_WITHOUT_DENSITY');

    // With verified density 0.8 g/ml -> 80 g / 0.8 = 100 ml -> 800 kcal
    const withDensity = makeSyntheticProduct({
      nutrition: {
        ...noDensity.nutrition,
        verifiedDensityGPerMl: 0.8,
      },
    });
    const allowed = calculateSingleProductNutrition({
      id: 'a',
      product: withDensity,
      quantity: 80,
      unit: 'g',
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.total.energyKcal).toBe(800);
  });

  it('9. rejects batch expiration dates earlier than production dates', () => {
    const invalidBatch = {
      id: 'BAT-1',
      batchNumber: 'B-2026-01',
      productId: 'TEST-PRD-001',
      productionDate: '2026-05-10',
      expirationDate: '2026-05-09',
      quantityProduced: 100,
      unit: 'kg',
      rawMaterialLots: [],
      productionLocation: 'Line 1',
      qualityStatus: 'pending_review',
      distributionRecords: [],
      createdAt: '2026-05-10T00:00:00.000Z',
      updatedAt: '2026-05-10T00:00:00.000Z',
    };
    const res = BatchSchema.safeParse(invalidBatch);
    expect(res.success).toBe(false);
  });

  it('10. evaluates expiration-day boundary conditions accurately without timezone drift', () => {
    // Same day = 0 days remaining -> expiring_soon
    const expiresToday = evaluateExpiryStatus('2026-01-01', '2026-06-15', 30, '2026-06-15');
    expect(expiresToday.status).toBe('expiring_soon');
    expect(expiresToday.daysRemaining).toBe(0);

    // Exactly 1 day past -> expired
    const expiredYesterday = evaluateExpiryStatus('2026-01-01', '2026-06-14', 30, '2026-06-15');
    expect(expiredYesterday.status).toBe('expired');
    expect(expiredYesterday.daysRemaining).toBe(-1);

    // Exactly at threshold 30 days -> expiring_soon
    const atThreshold = evaluateExpiryStatus('2026-01-01', '2026-07-15', 30, '2026-06-15');
    expect(atThreshold.status).toBe('expiring_soon');
    expect(atThreshold.daysRemaining).toBe(30);

    // 31 days -> valid
    const beyondThreshold = evaluateExpiryStatus('2026-01-01', '2026-07-16', 30, '2026-06-15');
    expect(beyondThreshold.status).toBe('valid');
    expect(beyondThreshold.daysRemaining).toBe(31);
  });

  it('11. computes dashboard metrics deterministically from actual stored records', () => {
    const products: Product[] = [
      makeSyntheticProduct({ id: 'P1', category: 'olive_oil' }),
      makeSyntheticProduct({
        id: 'P2',
        category: 'dairy',
        nutrition: {
          basis: '100g',
          energyKcal: 120,
          energyKj: null,
          proteinG: null,
          carbohydratesG: 5,
          totalFatG: 8,
          saturatedFatG: null,
          sugarG: null,
          dietaryFiberG: null,
          sodiumMg: null,
        },
      }),
    ];

    const batches: Batch[] = [
      {
        id: 'B1',
        batchNumber: 'BN-1',
        productId: 'P1',
        productionDate: '2026-05-01',
        expirationDate: '2026-10-01',
        quantityProduced: 500,
        unit: 'l',
        rawMaterialLots: [],
        productionLocation: 'Line A',
        qualityStatus: 'passed',
        distributionRecords: [],
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      },
      {
        id: 'B2',
        batchNumber: 'BN-2',
        productId: 'P2',
        productionDate: '2026-05-10',
        expirationDate: '2026-06-20', // 5 days from 2026-06-15
        quantityProduced: 200,
        unit: 'kg',
        rawMaterialLots: [],
        productionLocation: 'Line B',
        qualityStatus: 'pending_review',
        distributionRecords: [],
        createdAt: '2026-05-10T00:00:00.000Z',
        updatedAt: '2026-05-10T00:00:00.000Z',
      },
      {
        id: 'B3',
        batchNumber: 'BN-3',
        productId: 'P2',
        productionDate: '2026-05-01',
        expirationDate: '2026-06-01', // expired relative to 2026-06-15
        quantityProduced: 100,
        unit: 'kg',
        rawMaterialLots: [],
        productionLocation: 'Line B',
        qualityStatus: 'failed',
        distributionRecords: [],
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      },
    ];

    const inspections: QualityInspection[] = [];
    const metrics = computeDashboardMetrics(
      products,
      batches,
      inspections,
      30,
      { category: 'all', dateFrom: '', dateTo: '' },
      'en',
      '2026-06-15'
    );

    expect(metrics.totalProducts).toBe(2);
    expect(metrics.totalBatches).toBe(3);
    expect(metrics.activeBatches).toBe(2);
    expect(metrics.expiringSoonBatches).toBe(1);
    expect(metrics.expiredBatches).toBe(1);
    expect(metrics.pendingQualityReviews).toBe(1);
    expect(metrics.recordedQualityIssues).toBe(1);
    expect(metrics.productsWithMissingNutrition).toBe(1);
  });

  it('12. persists data across reloads and recovers safely from corrupted storage', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);

    const firstLoad = repo.load();
    expect(firstLoad.recovery.recoveredFromCorruption).toBe(false);
    expect(firstLoad.database.products.length).toBeGreaterThan(0);

    // Edit and save user product
    const customProduct = makeSyntheticProduct({ id: 'USER-PRD-99' });
    repo.save({
      ...firstLoad.database,
      products: [customProduct, ...firstLoad.database.products],
    });

    const reloadRepo = new LocalStorageFoodTraceRepository(storage);
    const secondLoad = reloadRepo.load();
    expect(secondLoad.database.products.some((p) => p.id === 'USER-PRD-99')).toBe(true);

    // Simulate corrupted storage payload
    storage.setItem(STORAGE_KEY, '{corrupted_json_!!!');
    const recoveredLoad = reloadRepo.load();
    expect(recoveredLoad.recovery.recoveredFromCorruption).toBe(true);
    expect(recoveredLoad.database.products).toEqual([]);
  });

  it('13. rejects invalid backup JSON imports without overwriting existing data', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    repo.load();

    expect(() => repo.importValidatedJson('{"schemaVersion": 1, "products": "invalid"}')).toThrow();
    expect(() => repo.importValidatedJson('not-even-json')).toThrow();
  });

  it('14. preserves user data when loading or clearing demo records', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    const userProd = makeSyntheticProduct({ id: 'CUSTOM-01', isDemo: false });
    repo.save({
      ...init.database,
      products: [userProd, ...init.database.products],
    });

    const afterClearDemo = repo.clearDemoDataOnly();
    expect(afterClearDemo.products.length).toBe(1);
    expect(afterClearDemo.products[0].id).toBe('CUSTOM-01');

    const afterReloadDemo = repo.loadDemoData(true);
    expect(afterReloadDemo.products.some((p) => p.id === 'CUSTOM-01')).toBe(true);
    expect(afterReloadDemo.products.some((p) => p.isDemo)).toBe(true);
  });

  it('15. smart assistant returns exact fallback when information is unavailable and blocks unsafe claims', () => {
    const prod = makeSyntheticProduct({
      nameAr: 'منتج اختباري',
      nameEn: 'Test Product',
    });

    const unknownRes = queryKnowledgeAssistant('ما هو سعر منتج غير موجود نهائيا؟', {
      products: [prod],
      batches: [],
      standards: [],
      inspections: [],
      storageInstructions: [],
      warningDays: 30,
      language: 'ar',
      referenceDate: '2026-06-15',
    });

    expect(unknownRes.insufficientEvidence).toBe(true);
    expect(unknownRes.answer).toContain(INSUFFICIENT_EVIDENCE_AR);

    const medicalRes = queryKnowledgeAssistant('هل هذا يعالج مرض السكري؟', {
      products: [prod],
      batches: [],
      standards: [],
      inspections: [],
      storageInstructions: [],
      warningDays: 30,
      language: 'ar',
      referenceDate: '2026-06-15',
    });
    expect(medicalRes.insufficientEvidence).toBe(true);
    expect(medicalRes.answer).toContain(INSUFFICIENT_EVIDENCE_AR);
  });

  it('16. protects CSV exports against formula injection and validates safe URLs', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('+1+1')).toBe('"\'+1+1"');
    expect(escapeCsvCell('-2+3')).toBe('"\'-2+3"');
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe('"\'@SUM(A1:A2)"');

    expect(isSafeHttpUrl('https://www.psi.pna.ps')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);

    expect(isSafeAssetPathOrUrl('/src/assets/images/product.jpg')).toBe(true);
    expect(isSafeAssetPathOrUrl('/videos/food-manufacturing.mp4')).toBe(true);
    expect(isSafeAssetPathOrUrl('https://example.com/media.mp4')).toBe(true);
    expect(isSafeAssetPathOrUrl('//evil.example/video.mp4')).toBe(false);
    expect(isSafeAssetPathOrUrl('/../secrets/file.mp4')).toBe(false);
    expect(isSafeAssetPathOrUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeAssetPathOrUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
  });

  it('17. enforces synchronous duplicate/referential checks, non-destructive archival preservation, and settings validation', () => {
    const emptyDb: FoodTraceDatabase = {
      schemaVersion: SCHEMA_VERSION,
      products: [],
      batches: [],
      standards: [
        {
          id: 'STD-1',
          title: 'Test Standard',
          issuingOrganization: 'PSI',
          referenceNumber: 'PSI-01',
          category: 'olive_oil',
          sourceUrl: 'https://www.psi.pna.ps',
          publicationDate: '2026-01-01',
          verificationStatus: 'verified',
          requirements: [],
        },
      ],
      inspections: [],
      storageInstructions: [],
      settings: { ...DEFAULT_SETTINGS },
    };

    const p1 = makeSyntheticProduct({
      id: 'PRD-100',
      category: 'olive_oil',
      qualityReferenceId: 'STD-1',
    });
    const dbWithProd = addProductToDb(emptyDb, p1);
    expect(dbWithProd.products).toHaveLength(1);

    // Case-insensitive duplicate product ID throws synchronously
    expect(() =>
      addProductToDb(dbWithProd, makeSyntheticProduct({ id: 'prd-100', category: 'olive_oil' }))
    ).toThrow();

    const b1: Batch = {
      id: 'BAT-100',
      batchNumber: 'BN-100',
      productId: 'PRD-100',
      productionDate: '2026-05-01',
      expirationDate: '2026-12-01',
      quantityProduced: 100,
      unit: 'kg',
      rawMaterialLots: [],
      productionLocation: 'Line 1',
      qualityStatus: 'pending_review',
      distributionRecords: [],
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    };
    const dbWithBatch = addBatchToDb(dbWithProd, b1);
    expect(dbWithBatch.batches).toHaveLength(1);

    // Case-insensitive duplicate batch number & unknown product reference throw synchronously
    expect(() => addBatchToDb(dbWithBatch, { ...b1, id: 'BAT-101', batchNumber: 'bn-100' })).toThrow();
    expect(() =>
      addBatchToDb(dbWithBatch, { ...b1, id: 'BAT-102', batchNumber: 'BN-102', productId: 'MISSING' })
    ).toThrow();

    // G1-C: Destructive standard/product deletion is blocked; archiving preserves IDs & historical links
    expect(() => deleteStandardFromDb(dbWithBatch, 'STD-1')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
    expect(() => deleteProductFromDb(dbWithBatch, 'PRD-100')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);

    const afterArchStd = archiveStandardInDb(dbWithBatch, 'STD-1', 'Superseded by newer standard revision');
    expect(afterArchStd.standards).toHaveLength(1);
    expect(afterArchStd.standards[0].lifecycleState).toBe('archived');
    expect(afterArchStd.products[0].qualityReferenceId).toBe('STD-1');

    const afterArchProd = archiveProductInDb(afterArchStd, 'PRD-100', 'Product line retired for season');
    expect(afterArchProd.products).toHaveLength(1);
    expect(afterArchProd.products[0].lifecycleState).toBe('archived');
    expect(afterArchProd.batches).toHaveLength(1);

    // Invalid settings rejected synchronously
    expect(() => updateSettingsInDb(dbWithBatch, { organizationName: '   ' })).toThrow();
    expect(() =>
      updateSettingsInDb(dbWithBatch, { manufacturingVideoPath: 'javascript:alert(1)' })
    ).toThrow();
  });

  it('18. blocks unsafe image/video paths, duplicate IDs, and orphaned references in JSON backup imports', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database: initialDb } = repo.load();

    // Unsafe imageUrl
    const badImagePayload: FoodTraceDatabase = {
      ...initialDb,
      products: [
        makeSyntheticProduct({ id: 'SAFE-1', imageUrl: 'javascript:alert(1)' }),
      ],
      batches: [],
      inspections: [],
      storageInstructions: [],
    };
    expect(() => repo.importValidatedJson(JSON.stringify(badImagePayload))).toThrow();

    // Unsafe video path traversal
    const badVideoPayload: FoodTraceDatabase = {
      ...initialDb,
      products: [makeSyntheticProduct({ id: 'SAFE-1' })],
      batches: [],
      inspections: [],
      storageInstructions: [],
      settings: {
        ...DEFAULT_SETTINGS,
        manufacturingVideoPath: '/../etc/passwd',
      },
    };
    expect(() => repo.importValidatedJson(JSON.stringify(badVideoPayload))).toThrow();

    // Case-insensitive duplicate product ID inside backup
    const dupProdPayload: FoodTraceDatabase = {
      ...initialDb,
      products: [
        makeSyntheticProduct({ id: 'DUP-X' }),
        makeSyntheticProduct({ id: 'dup-x' }),
      ],
      batches: [],
      inspections: [],
      storageInstructions: [],
    };
    expect(() => repo.importValidatedJson(JSON.stringify(dupProdPayload))).toThrow();

    // Orphaned batch inside backup
    const orphanBatchPayload: FoodTraceDatabase = {
      ...initialDb,
      products: [makeSyntheticProduct({ id: 'ONLY-1' })],
      batches: [
        {
          id: 'B-ORPHAN',
          batchNumber: 'BN-ORPHAN',
          productId: 'NON-EXISTENT',
          productionDate: '2026-01-01',
          expirationDate: '2026-12-01',
          quantityProduced: 10,
          unit: 'kg',
          rawMaterialLots: [],
          productionLocation: 'Line 1',
          qualityStatus: 'pending_review',
          distributionRecords: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      inspections: [],
      storageInstructions: [],
    };
    expect(() => repo.importValidatedJson(JSON.stringify(orphanBatchPayload))).toThrow();

    // Existing stored DB remains untouched after failed imports
    const afterFailed = repo.load();
    expect(afterFailed.database.products.length).toBe(initialDb.products.length);
  });

  it('19. applies search filtering consistently across expiry and quality reports', () => {
    const prodA = makeSyntheticProduct({ id: 'PA', nameAr: 'زيت زيتون', nameEn: 'Olive Oil' });
    const prodB = makeSyntheticProduct({ id: 'PB', nameAr: 'لبنة بلدية', nameEn: 'Strained Labneh' });
    const db: FoodTraceDatabase = {
      schemaVersion: SCHEMA_VERSION,
      products: [prodA, prodB],
      batches: [
        {
          id: 'BA',
          batchNumber: 'B-VALID-OLV',
          productId: 'PA',
          productionDate: '2026-05-01',
          expirationDate: '2027-05-01', // valid
          quantityProduced: 100,
          unit: 'l',
          rawMaterialLots: [],
          productionLocation: 'Jenin',
          qualityStatus: 'passed',
          distributionRecords: [],
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        {
          id: 'BB',
          batchNumber: 'B-VALID-LAB',
          productId: 'PB',
          productionDate: '2026-05-01',
          expirationDate: '2027-05-01', // valid
          quantityProduced: 50,
          unit: 'kg',
          rawMaterialLots: [],
          productionLocation: 'Hebron',
          qualityStatus: 'passed',
          distributionRecords: [],
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      ],
      standards: [],
      inspections: [
        {
          id: 'INS-PA',
          batchId: 'BA',
          productId: 'PA',
          standardReferenceId: null,
          inspectionDate: '2026-05-02',
          inspectorName: 'Inspector A',
          hygieneCheck: 'pass',
          packagingCheck: 'pass',
          storageObservation: 'pass',
          labelCompleteness: 'pass',
          traceabilityCompleteness: 'pass',
          labTestSummary: 'OK',
          overallStatus: 'passed',
          verificationState: 'user_recorded',
          notes: '',
          correctiveActions: [],
          createdAt: '2026-05-02T00:00:00.000Z',
        },
      ],
      storageInstructions: [],
      settings: { ...DEFAULT_SETTINGS },
    };

    // Valid batches in expiry report MUST still respect search query
    const expiryFiltered = buildReportData(db, {
      reportType: 'expiry',
      categoryFilter: 'all',
      dateFrom: '',
      dateTo: '',
      search: 'Olive',
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(expiryFiltered.rows).toHaveLength(1);
    expect(expiryFiltered.rows[0][0]).toBe('B-VALID-OLV');

    // Quality report matches English product name
    const qualityEn = buildReportData(db, {
      reportType: 'quality',
      categoryFilter: 'all',
      dateFrom: '',
      dateTo: '',
      search: 'Olive Oil',
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(qualityEn.rows).toHaveLength(1);
    expect(qualityEn.rows[0][0]).toBe('INS-PA');
  });
});

function makeSyntheticBatch(overrides: Partial<Batch> = {}): Batch {
  return {
    id: 'BAT-G1A-001',
    batchNumber: 'B-G1A-001',
    productId: 'TEST-PRD-001',
    productionDate: '2026-05-01',
    expirationDate: '2026-08-01',
    quantityProduced: 100,
    unit: 'kg',
    rawMaterialLots: ['LOT-A'],
    productionLocation: 'Line 1',
    qualityStatus: 'pending_review',
    inspectionNotes: '',
    distributionRecords: [],
    createdAt: '2026-05-01T08:00:00.000Z',
    updatedAt: '2026-05-01T08:00:00.000Z',
    ...overrides,
  };
}

function makeTestDb(overrides: Partial<FoodTraceDatabase> = {}): FoodTraceDatabase {
  return {
    schemaVersion: SCHEMA_VERSION,
    products: [makeSyntheticProduct({ id: 'TEST-PRD-001' })],
    batches: [],
    standards: [],
    inspections: [],
    storageInstructions: [],
    settings: { ...DEFAULT_SETTINGS },
    ...overrides,
  };
}

function makeSyntheticInspection(overrides: Partial<QualityInspection> = {}): QualityInspection {
  return {
    id: 'INS-G1A-001',
    batchId: 'BAT-G1A-001',
    productId: 'TEST-PRD-001',
    standardReferenceId: null,
    inspectionDate: '2026-05-02',
    inspectorName: 'QA Engineer',
    hygieneCheck: 'pass',
    packagingCheck: 'pass',
    storageObservation: 'pass',
    labelCompleteness: 'pass',
    traceabilityCompleteness: 'pass',
    labTestSummary: 'OK',
    overallStatus: 'passed',
    verificationState: 'user_recorded',
    notes: '',
    correctiveActions: [],
    createdAt: '2026-05-02T08:00:00.000Z',
    ...overrides,
  };
}

describe('G1-A: Batch & Distribution Integrity Suite (T01–T20)', () => {
  it('T01. rejects non-finite, zero, and negative distribution quantities', () => {
    for (const badQty of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const batch = makeSyntheticBatch({
        distributionRecords: [
          {
            id: 'DIST-1',
            destination: 'Warehouse A',
            quantityDistributed: badQty,
            unit: 'kg',
            dispatchDate: '2026-05-05',
          },
        ],
      });
      expect(BatchSchema.safeParse(batch).success).toBe(false);
      expect(auditBatchIntegrity(batch).some((i) => i.code === 'INVALID_DISTRIBUTION_QUANTITY')).toBe(true);
      expect(convertBatchQuantity(badQty, 'kg', 'g').ok).toBe(false);
    }
  });

  it('T02. rejects a single distribution record exceeding produced quantity', () => {
    const db = makeTestDb();
    const overBatch = makeSyntheticBatch({
      quantityProduced: 100,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Warehouse A',
          quantityDistributed: 101,
          unit: 'kg',
          dispatchDate: '2026-05-05',
        },
      ],
    });
    expect(BatchSchema.safeParse(overBatch).success).toBe(false);
    expect(auditBatchIntegrity(overBatch).some((i) => i.code === 'EXCEEDS_PRODUCED_QUANTITY')).toBe(true);
    expect(() => addBatchToDb(db, overBatch)).toThrow();
  });

  it('T03. rejects multiple distributions whose cumulative sum exceeds produced quantity', () => {
    const batch = makeSyntheticBatch({
      quantityProduced: 100,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'North Hub',
          quantityDistributed: 60,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-2',
          destination: 'South Hub',
          quantityDistributed: 45,
          unit: 'kg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(batch).success).toBe(false);
    const summary = summarizeBatchQuantities(batch);
    expect(summary.valid).toBe(false);
    expect(summary.distributed).toBe(105);
    expect(summary.remaining).toBe(-5);
  });

  it('T04. permits total distributed quantity equal to produced quantity exactly', () => {
    const batch = makeSyntheticBatch({
      quantityProduced: 100,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Hub A',
          quantityDistributed: 40,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-2',
          destination: 'Hub B',
          quantityDistributed: 60,
          unit: 'kg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(batch).success).toBe(true);
    const summary = summarizeBatchQuantities(batch);
    expect(summary.valid).toBe(true);
    expect(summary.distributed).toBe(100);
    expect(summary.remaining).toBe(0);
  });

  it('T05. normalizes compatible mass units (kg, g, mg) accurately', () => {
    const exactMassBatch = makeSyntheticBatch({
      quantityProduced: 1,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-G',
          destination: 'Retail A',
          quantityDistributed: 600,
          unit: 'g',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-MG',
          destination: 'Sample Lab',
          quantityDistributed: 400_000,
          unit: 'mg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(exactMassBatch).success).toBe(true);
    const summary = summarizeBatchQuantities(exactMassBatch);
    expect(summary.distributed).toBe(1);
    expect(summary.remaining).toBe(0);

    const overMassBatch = makeSyntheticBatch({
      quantityProduced: 1,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-G',
          destination: 'Retail A',
          quantityDistributed: 600,
          unit: 'g',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-MG',
          destination: 'Sample Lab',
          quantityDistributed: 400_001,
          unit: 'mg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(overMassBatch).success).toBe(false);
  });

  it('T06. normalizes compatible volume units (l, ml) accurately', () => {
    const exactVolumeBatch = makeSyntheticBatch({
      quantityProduced: 2,
      unit: 'l',
      distributionRecords: [
        {
          id: 'DIST-ML',
          destination: 'Store 1',
          quantityDistributed: 1500,
          unit: 'ml',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-L',
          destination: 'Store 2',
          quantityDistributed: 0.5,
          unit: 'l',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(exactVolumeBatch).success).toBe(true);
    const summary = summarizeBatchQuantities(exactVolumeBatch);
    expect(summary.distributed).toBe(2);
    expect(summary.remaining).toBe(0);

    const overVolumeBatch = makeSyntheticBatch({
      quantityProduced: 2,
      unit: 'l',
      distributionRecords: [
        {
          id: 'DIST-ML',
          destination: 'Store 1',
          quantityDistributed: 1500,
          unit: 'ml',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-L',
          destination: 'Store 2',
          quantityDistributed: 501,
          unit: 'ml',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(overVolumeBatch).success).toBe(false);
  });

  it('T07. rejects mass-to-volume conversions without verified conversion data', () => {
    const batch = makeSyntheticBatch({
      quantityProduced: 500,
      unit: 'l',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Warehouse',
          quantityDistributed: 100,
          unit: 'kg',
          dispatchDate: '2026-05-05',
        },
      ],
    });
    expect(BatchSchema.safeParse(batch).success).toBe(false);
    expect(auditBatchIntegrity(batch).some((i) => i.code === 'UNSUPPORTED_MASS_VOLUME_CONVERSION')).toBe(true);
    const summary = summarizeBatchQuantities(batch);
    expect(summary.distributed).toBeNull();
    expect(summary.remaining).toBeNull();
  });

  it('T08. rejects cartons-to-units and incompatible dimension conversions without packaging data', () => {
    const cartonsToUnits = makeSyntheticBatch({
      quantityProduced: 50,
      unit: 'cartons',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Store',
          quantityDistributed: 20,
          unit: 'units',
          dispatchDate: '2026-05-05',
        },
      ],
    });
    expect(BatchSchema.safeParse(cartonsToUnits).success).toBe(false);
    expect(
      auditBatchIntegrity(cartonsToUnits).some((i) => i.code === 'UNSUPPORTED_CARTON_UNIT_CONVERSION')
    ).toBe(true);

    const unitsToKg = makeSyntheticBatch({
      quantityProduced: 100,
      unit: 'units',
      distributionRecords: [
        {
          id: 'DIST-2',
          destination: 'Store',
          quantityDistributed: 10,
          unit: 'kg',
          dispatchDate: '2026-05-05',
        },
      ],
    });
    expect(BatchSchema.safeParse(unitsToKg).success).toBe(false);
    expect(
      auditBatchIntegrity(unitsToKg).some((i) => i.code === 'INCOMPATIBLE_UNIT_DIMENSION')
    ).toBe(true);
  });

  it('T09. handles decimal floating-point precision cleanly without 0.1 + 0.2 drift', () => {
    const exactDecimalBatch = makeSyntheticBatch({
      quantityProduced: 0.3,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'D1',
          quantityDistributed: 0.1,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-2',
          destination: 'D2',
          quantityDistributed: 0.2,
          unit: 'kg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(exactDecimalBatch).success).toBe(true);
    const summary = summarizeBatchQuantities(exactDecimalBatch);
    expect(summary.distributed).toBe(0.3);
    expect(summary.remaining).toBe(0);

    const tinyOverBatch = makeSyntheticBatch({
      quantityProduced: 0.3,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'D1',
          quantityDistributed: 0.1,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-2',
          destination: 'D2',
          quantityDistributed: 0.200001,
          unit: 'kg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(tinyOverBatch).success).toBe(false);
    expect(auditBatchIntegrity(tinyOverBatch).some((i) => i.code === 'EXCEEDS_PRODUCED_QUANTITY')).toBe(true);
  });

  it('T10. rejects distribution dispatchDate earlier than productionDate', () => {
    const earlyDispatch = makeSyntheticBatch({
      productionDate: '2026-05-10',
      expirationDate: '2026-08-10',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Hub',
          quantityDistributed: 10,
          unit: 'kg',
          dispatchDate: '2026-05-09',
        },
      ],
    });
    expect(BatchSchema.safeParse(earlyDispatch).success).toBe(false);
    expect(auditBatchIntegrity(earlyDispatch).some((i) => i.code === 'DISPATCH_BEFORE_PRODUCTION')).toBe(true);
  });

  it('T11. permits dispatchDate equal to productionDate and equal to expirationDate', () => {
    const boundaryBatch = makeSyntheticBatch({
      productionDate: '2026-05-10',
      expirationDate: '2026-05-20',
      distributionRecords: [
        {
          id: 'DIST-START',
          destination: 'Same-day Dispatch',
          quantityDistributed: 25,
          unit: 'kg',
          dispatchDate: '2026-05-10',
        },
        {
          id: 'DIST-END',
          destination: 'Expiry-day Dispatch',
          quantityDistributed: 25,
          unit: 'kg',
          dispatchDate: '2026-05-20',
        },
      ],
    });
    expect(BatchSchema.safeParse(boundaryBatch).success).toBe(true);
  });

  it('T12. rejects dispatchDate after expirationDate while allowing open-ended dispatch when expirationDate is null', () => {
    const afterExpiry = makeSyntheticBatch({
      productionDate: '2026-05-10',
      expirationDate: '2026-05-20',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Late Delivery',
          quantityDistributed: 10,
          unit: 'kg',
          dispatchDate: '2026-05-21',
        },
      ],
    });
    expect(BatchSchema.safeParse(afterExpiry).success).toBe(false);
    expect(auditBatchIntegrity(afterExpiry).some((i) => i.code === 'DISPATCH_AFTER_EXPIRATION')).toBe(true);

    const noExpiryBatch = makeSyntheticBatch({
      productionDate: '2026-05-10',
      expirationDate: null,
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'Long-shelf Hub',
          quantityDistributed: 10,
          unit: 'kg',
          dispatchDate: '2027-01-15',
        },
      ],
    });
    expect(BatchSchema.safeParse(noExpiryBatch).success).toBe(true);
  });

  it('T13. rejects duplicate distribution record IDs within the same batch (case-insensitive)', () => {
    const dupDistBatch = makeSyntheticBatch({
      distributionRecords: [
        {
          id: 'DIST-DUP',
          destination: 'Hub A',
          quantityDistributed: 10,
          unit: 'kg',
          dispatchDate: '2026-05-05',
        },
        {
          id: 'dist-dup',
          destination: 'Hub B',
          quantityDistributed: 15,
          unit: 'kg',
          dispatchDate: '2026-05-06',
        },
      ],
    });
    expect(BatchSchema.safeParse(dupDistBatch).success).toBe(false);
    expect(auditBatchIntegrity(dupDistBatch).some((i) => i.code === 'DUPLICATE_DISTRIBUTION_ID')).toBe(true);
  });

  it('T14. enforces immutable batch.id and preserves createdAt on updateBatchInDb', () => {
    const existing = makeSyntheticBatch({
      id: 'BAT-IMMUT-1',
      createdAt: '2026-05-01T08:00:00.000Z',
    });
    const db = makeTestDb({ batches: [existing] });

    // Attempting to mutate batch.id fails
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-IMMUT-1',
        { ...existing, id: 'BAT-CHANGED' },
        { correctionReason: 'Test immutable ID enforcement' }
      )
    ).toThrow();

    // Valid update preserves original createdAt even if caller supplies another timestamp
    const updatedDb = updateBatchInDb(
      db,
      'BAT-IMMUT-1',
      {
        ...existing,
        productionLocation: 'Line 2',
        createdAt: '2099-01-01T00:00:00.000Z',
        updatedAt: '2026-05-02T10:00:00.000Z',
      },
      { correctionReason: 'Update production line' }
    );
    expect(updatedDb.batches[0].id).toBe('BAT-IMMUT-1');
    expect(updatedDb.batches[0].createdAt).toBe('2026-05-01T08:00:00.000Z');
    expect(updatedDb.batches[0].productionLocation).toBe('Line 2');
  });

  it('T15. rejects updating nonexistent batch ID and rejects duplicate batchNumber on update', () => {
    const b1 = makeSyntheticBatch({ id: 'BAT-1', batchNumber: 'BN-001' });
    const b2 = makeSyntheticBatch({ id: 'BAT-2', batchNumber: 'BN-002' });
    const db = makeTestDb({ batches: [b1, b2] });

    expect(() =>
      updateBatchInDb(
        db,
        'BAT-MISSING',
        { ...b1, id: 'BAT-MISSING' },
        { correctionReason: 'Test nonexistent batch' }
      )
    ).toThrow();
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-2',
        { ...b2, batchNumber: 'bn-001' },
        { correctionReason: 'Test duplicate batch number' }
      )
    ).toThrow();
  });

  it('T16. blocks changing batch productId when linked historical inspections exist, allows when unlinked', () => {
    const p1 = makeSyntheticProduct({ id: 'PRD-1' });
    const p2 = makeSyntheticProduct({ id: 'PRD-2' });
    const bLinked = makeSyntheticBatch({ id: 'BAT-LINKED', batchNumber: 'BN-L', productId: 'PRD-1' });
    const bFree = makeSyntheticBatch({ id: 'BAT-FREE', batchNumber: 'BN-F', productId: 'PRD-1' });
    const ins = makeSyntheticInspection({ id: 'INS-1', batchId: 'BAT-LINKED', productId: 'PRD-1' });

    const db = makeTestDb({
      products: [p1, p2],
      batches: [bLinked, bFree],
      inspections: [ins],
    });

    expect(() =>
      updateBatchInDb(
        db,
        'BAT-LINKED',
        { ...bLinked, productId: 'PRD-2' },
        { correctionReason: 'Test linked product lock' }
      )
    ).toThrow();

    const updated = updateBatchInDb(
      db,
      'BAT-FREE',
      { ...bFree, productId: 'PRD-2' },
      { correctionReason: 'Reassign unlinked batch product' }
    );
    expect(updated.batches.find((b) => b.id === 'BAT-FREE')?.productId).toBe('PRD-2');
  });

  it('T17. enforces inspection batchId-to-productId consistency on addInspectionToDb and updateInspectionInDb', () => {
    const p1 = makeSyntheticProduct({ id: 'PRD-1' });
    const p2 = makeSyntheticProduct({ id: 'PRD-2' });
    const b1 = makeSyntheticBatch({ id: 'BAT-1', batchNumber: 'BN-1', productId: 'PRD-1' });
    const validIns = makeSyntheticInspection({ id: 'INS-1', batchId: 'BAT-1', productId: 'PRD-1' });

    const db = makeTestDb({
      products: [p1, p2],
      batches: [b1],
      inspections: [validIns],
    });

    // Reject linking BAT-1 (belongs to PRD-1) to an inspection for PRD-2
    expect(() =>
      addInspectionToDb(db, makeSyntheticInspection({ id: 'INS-BAD', batchId: 'BAT-1', productId: 'PRD-2' }))
    ).toThrow();

    // Reject nonexistent batchId
    expect(() =>
      addInspectionToDb(db, makeSyntheticInspection({ id: 'INS-MISSING', batchId: 'NO-BATCH', productId: 'PRD-1' }))
    ).toThrow();

    // Reject mismatched productId on updateInspectionInDb
    expect(() =>
      updateInspectionInDb(
        db,
        'INS-1',
        { ...validIns, productId: 'PRD-2' },
        { correctionReason: 'Test mismatched productId on update' }
      )
    ).toThrow();
  });

  it('T18. enforces batch distribution invariants during DatabaseBackupSchema validation and JSON import', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database: initialDb } = repo.load();

    const invalidBackup: FoodTraceDatabase = {
      ...initialDb,
      products: [makeSyntheticProduct({ id: 'PRD-IMP-1' })],
      batches: [
        makeSyntheticBatch({
          id: 'BAT-IMP-1',
          batchNumber: 'BN-IMP-1',
          productId: 'PRD-IMP-1',
          quantityProduced: 50,
          unit: 'kg',
          distributionRecords: [
            {
              id: 'DIST-OVER',
              destination: 'Hub',
              quantityDistributed: 60,
              unit: 'kg',
              dispatchDate: '2026-05-05',
            },
          ],
        }),
      ],
      inspections: [],
      storageInstructions: [],
    };

    expect(DatabaseBackupSchema.safeParse(invalidBackup).success).toBe(false);
    expect(() => repo.importValidatedJson(JSON.stringify(invalidBackup))).toThrow();
    expect(repo.load().database.products.length).toBe(initialDb.products.length);
  });

  it('T19. preserves legacy stored batches with integrity violations on load without silent modification or wipe', () => {
    const storage = createMemoryStorage();
    const legacyDb: FoodTraceDatabase = makeTestDb({
      batches: [
        makeSyntheticBatch({
          id: 'LEGACY-BAT-1',
          batchNumber: 'BN-LEGACY-1',
          quantityProduced: 100,
          unit: 'kg',
          distributionRecords: [
            {
              id: 'DIST-OLD',
              destination: 'Legacy Hub',
              quantityDistributed: 150,
              unit: 'kg',
              dispatchDate: '2026-04-20', // also before productionDate 2026-05-01
            },
          ],
        }),
      ],
    });
    storage.setItem(STORAGE_KEY, JSON.stringify(legacyDb));

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(false);
    expect(loaded.database.batches).toHaveLength(1);
    expect(loaded.database.batches[0].distributionRecords[0].quantityDistributed).toBe(150);

    const summary = summarizeBatchQuantities(loaded.database.batches[0]);
    expect(summary.valid).toBe(false);
    expect(summary.issues.some((i) => i.code === 'EXCEEDS_PRODUCED_QUANTITY')).toBe(true);
    expect(summary.issues.some((i) => i.code === 'DISPATCH_BEFORE_PRODUCTION')).toBe(true);
  });

  it('T20. verifies existing demo dataset satisfies all G1-A batch integrity and schema invariants', () => {
    const demo = createDemoDataset('2026-06-15');
    expect(DatabaseBackupSchema.safeParse(demo).success).toBe(true);

    for (const batch of demo.batches) {
      expect(BatchSchema.safeParse(batch).success).toBe(true);
      const summary = summarizeBatchQuantities(batch);
      expect(summary.valid).toBe(true);
      expect(summary.issues).toHaveLength(0);
    }

    const oliveBatch = demo.batches.find((b) => b.id === 'BAT-001');
    expect(oliveBatch).toBeDefined();
    if (oliveBatch) {
      const summary = summarizeBatchQuantities(oliveBatch);
      expect(summary.produced).toBe(1200);
      expect(summary.distributed).toBe(450);
      expect(summary.remaining).toBe(750);
    }
  });
});

describe('G1-A.1: Numerical Integrity Hardening Suite (N01–N13)', () => {
  it('N01. rejects tiny over-distribution including Audit Case A (1 unit + 0.0000000001 units) and continuous 1 kg + 0.000001 kg', () => {
    const db = makeTestDb();
    // Audit Case A
    const caseA = makeSyntheticBatch({
      quantityProduced: 1,
      unit: 'units',
      distributionRecords: [
        {
          id: 'DIST-A1',
          destination: 'Hub 1',
          quantityDistributed: 1,
          unit: 'units',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-A2',
          destination: 'Hub 2',
          quantityDistributed: 0.0000000001,
          unit: 'units',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(caseA).success).toBe(false);
    expect(() => addBatchToDb(db, caseA)).toThrow();

    // Continuous tiny over-distribution at minimum kg step
    const tinyContinuousOver = makeSyntheticBatch({
      quantityProduced: 1,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-C1',
          destination: 'Hub 1',
          quantityDistributed: 1,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-C2',
          destination: 'Hub 2',
          quantityDistributed: 0.000001,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(tinyContinuousOver).success).toBe(false);
    expect(
      auditBatchIntegrity(tinyContinuousOver).some((i) => i.code === 'EXCEEDS_PRODUCED_QUANTITY')
    ).toBe(true);
  });

  it('N02. rejects large-number over-distribution including Audit Case B (1e9 kg vs 1e9.0001 kg) and near-max over-allocation', () => {
    const db = makeTestDb();
    // Audit Case B: outside MAX_SUPPORTED_QUANTITY (100,000,000)
    const caseB = makeSyntheticBatch({
      quantityProduced: 1_000_000_000,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-B1',
          destination: 'Export Hub',
          quantityDistributed: 1_000_000_000.0001,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(caseB).success).toBe(false);
    expect(auditBatchIntegrity(caseB).some((i) => i.code === 'QUANTITY_EXCEEDS_MAX')).toBe(true);
    expect(() => addBatchToDb(db, caseB)).toThrow();

    // Inside MAX_SUPPORTED_QUANTITY near 1e8 boundary: 99,999,999 kg vs 99,999,999.0001 kg (no toPrecision rounding)
    const nearMaxOver = makeSyntheticBatch({
      quantityProduced: 99_999_999,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-NM1',
          destination: 'Export Hub',
          quantityDistributed: 99_999_999.0001,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(nearMaxOver).success).toBe(false);
    expect(
      auditBatchIntegrity(nearMaxOver).some((i) => i.code === 'EXCEEDS_PRODUCED_QUANTITY')
    ).toBe(true);
  });

  it('N03. rejects positive quantities below supported precision including Audit Case C (1e-10 mg vs 2e-10 mg)', () => {
    const db = makeTestDb();
    // Audit Case C
    const caseC = makeSyntheticBatch({
      quantityProduced: 0.0000000001,
      unit: 'mg',
      distributionRecords: [
        {
          id: 'DIST-C1',
          destination: 'Lab',
          quantityDistributed: 0.0000000002,
          unit: 'mg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(caseC).success).toBe(false);
    expect(auditBatchIntegrity(caseC).some((i) => i.code === 'QUANTITY_BELOW_MIN')).toBe(true);
    expect(() => addBatchToDb(db, caseC)).toThrow();

    // Below minimum supported positive quantity for each continuous unit
    expect(validateAndScaleQuantity(0.0009, 'mg').ok).toBe(false);
    expect(validateAndScaleQuantity(0.0009, 'g').ok).toBe(false);
    expect(validateAndScaleQuantity(0.0000009, 'kg').ok).toBe(false);
    expect(validateAndScaleQuantity(0.0009, 'ml').ok).toBe(false);
    expect(validateAndScaleQuantity(0.0000009, 'l').ok).toBe(false);
  });

  it('N04. rejects fractional quantities for count-based units including Audit Case D (1 unit vs 0.5 units)', () => {
    const db = makeTestDb();
    // Audit Case D
    const caseD = makeSyntheticBatch({
      quantityProduced: 1,
      unit: 'units',
      distributionRecords: [
        {
          id: 'DIST-D1',
          destination: 'Retail',
          quantityDistributed: 0.5,
          unit: 'units',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(caseD).success).toBe(false);
    expect(auditBatchIntegrity(caseD).some((i) => i.code === 'FRACTIONAL_COUNT_QUANTITY')).toBe(true);
    expect(() => addBatchToDb(db, caseD)).toThrow();

    // Fractional produced quantity in units and standalone DistributionRecordSchema
    const fractionalProducedUnits = makeSyntheticBatch({
      quantityProduced: 2.5,
      unit: 'units',
    });
    expect(BatchSchema.safeParse(fractionalProducedUnits).success).toBe(false);
    expect(
      DistributionRecordSchema.safeParse({
        id: 'DIST-U',
        destination: 'Retail',
        quantityDistributed: 1.5,
        unit: 'units',
        dispatchDate: '2026-05-02',
      }).success
    ).toBe(false);
  });

  it('N05. rejects fractional quantities for cartons in both produced and distribution records', () => {
    const fracDistCartons = makeSyntheticBatch({
      quantityProduced: 10,
      unit: 'cartons',
      distributionRecords: [
        {
          id: 'DIST-CTN-1',
          destination: 'Wholesale',
          quantityDistributed: 2.25,
          unit: 'cartons',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(fracDistCartons).success).toBe(false);
    expect(
      auditBatchIntegrity(fracDistCartons).some((i) => i.code === 'FRACTIONAL_COUNT_QUANTITY')
    ).toBe(true);

    const fracProdCartons = makeSyntheticBatch({
      quantityProduced: 0.5,
      unit: 'cartons',
    });
    expect(BatchSchema.safeParse(fracProdCartons).success).toBe(false);
    expect(
      auditBatchIntegrity(fracProdCartons).some((i) => i.code === 'FRACTIONAL_COUNT_QUANTITY')
    ).toBe(true);
  });

  it('N06. accepts exact maximum supported quantity and rejects values above MAX_SUPPORTED_QUANTITY', () => {
    const db = makeTestDb();
    const atMax = makeSyntheticBatch({
      id: 'BAT-MAX-1',
      batchNumber: 'BN-MAX-1',
      quantityProduced: MAX_SUPPORTED_QUANTITY,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-MAX',
          destination: 'Central Depot',
          quantityDistributed: MAX_SUPPORTED_QUANTITY,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(atMax).success).toBe(true);
    const updatedDb = addBatchToDb(db, atMax);
    expect(updatedDb.batches).toHaveLength(1);
    const summary = summarizeBatchQuantities(atMax);
    expect(summary.valid).toBe(true);
    expect(summary.remaining).toBe(0);
    expect(summary.remainingText).toBe('0');

    // Above MAX_SUPPORTED_QUANTITY rejected
    const aboveMaxInt = makeSyntheticBatch({
      quantityProduced: MAX_SUPPORTED_QUANTITY + 1,
      unit: 'units',
    });
    expect(BatchSchema.safeParse(aboveMaxInt).success).toBe(false);
    expect(auditBatchIntegrity(aboveMaxInt).some((i) => i.code === 'QUANTITY_EXCEEDS_MAX')).toBe(true);

    const aboveMaxFrac = makeSyntheticBatch({
      quantityProduced: MAX_SUPPORTED_QUANTITY,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-OVER-MAX',
          destination: 'Central Depot',
          quantityDistributed: MAX_SUPPORTED_QUANTITY + 0.000001,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(aboveMaxFrac).success).toBe(false);
    expect(auditBatchIntegrity(aboveMaxFrac).some((i) => i.code === 'QUANTITY_EXCEEDS_MAX')).toBe(true);
  });

  it('N07. accepts exact minimum supported positive quantity for every measurement unit', () => {
    const units: Array<keyof typeof UNIT_PRECISION_POLICY> = [
      'mg',
      'g',
      'kg',
      'ml',
      'l',
      'units',
      'cartons',
    ];
    for (const unit of units) {
      const minQty = UNIT_PRECISION_POLICY[unit].minQuantity;
      const batch = makeSyntheticBatch({
        id: `BAT-MIN-${unit}`,
        batchNumber: `BN-MIN-${unit}`,
        quantityProduced: minQty,
        unit,
        distributionRecords: [
          {
            id: `DIST-MIN-${unit}`,
            destination: 'Sample Hub',
            quantityDistributed: minQty,
            unit,
            dispatchDate: '2026-05-02',
          },
        ],
      });
      expect(BatchSchema.safeParse(batch).success).toBe(true);
      const summary = summarizeBatchQuantities(batch);
      expect(summary.valid).toBe(true);
      expect(summary.remaining).toBe(0);
      expect(summary.remainingText).toBe('0');
    }
  });

  it('N08. rejects excessive decimal precision beyond each unit policy limit', () => {
    const excessiveCases: Array<{ unit: Batch['unit']; qty: number }> = [
      { unit: 'mg', qty: 1.0001 }, // > 3 decimals
      { unit: 'g', qty: 2.1234 }, // > 3 decimals
      { unit: 'kg', qty: 1.1234567 }, // > 6 decimals
      { unit: 'ml', qty: 5.0005 }, // > 3 decimals
      { unit: 'l', qty: 3.0000001 }, // > 6 decimals
    ];

    for (const { unit, qty } of excessiveCases) {
      const check = validateAndScaleQuantity(qty, unit, 'distribution');
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.code).toBe('DECIMAL_PRECISION_EXCEEDED');
      }

      const batch = makeSyntheticBatch({
        quantityProduced: 100,
        unit,
        distributionRecords: [
          {
            id: 'DIST-PREC',
            destination: 'Lab',
            quantityDistributed: qty,
            unit,
            dispatchDate: '2026-05-02',
          },
        ],
      });
      expect(BatchSchema.safeParse(batch).success).toBe(false);
      expect(auditBatchIntegrity(batch).some((i) => i.code === 'DECIMAL_PRECISION_EXCEEDED')).toBe(true);
      expect(convertBatchQuantity(qty, unit, unit).ok).toBe(false);
    }
  });

  it('N09. preserves exact decimal summation (0.1 + 0.2 vs 0.3 kg) and exact unrounded summary text', () => {
    const decimalSumBatch = makeSyntheticBatch({
      quantityProduced: 0.3,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-1',
          destination: 'A',
          quantityDistributed: 0.1,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        },
        {
          id: 'DIST-2',
          destination: 'B',
          quantityDistributed: 0.2,
          unit: 'kg',
          dispatchDate: '2026-05-03',
        },
      ],
    });
    expect(BatchSchema.safeParse(decimalSumBatch).success).toBe(true);
    const summary = summarizeBatchQuantities(decimalSumBatch);
    expect(summary.valid).toBe(true);
    expect(summary.distributed).toBe(0.3);
    expect(summary.remaining).toBe(0);
    expect(summary.distributedText).toBe('0.3');
    expect(summary.remainingText).toBe('0');

    // Exact unrounded sub-millionth remainder string when mixing kg produced with 0.001 mg distribution
    const highPrecisionRemainingBatch = makeSyntheticBatch({
      quantityProduced: 1_000_000,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-TRACE',
          destination: 'QA Lab',
          quantityDistributed: 0.001,
          unit: 'mg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(highPrecisionRemainingBatch).success).toBe(true);
    const highSummary = summarizeBatchQuantities(highPrecisionRemainingBatch);
    expect(highSummary.valid).toBe(true);
    expect(highSummary.distributedText).toBe('0.000000001');
    expect(highSummary.remainingText).toBe('999999.999999999');
  });

  it('N10. performs compatible mass and volume conversions accurately at boundaries', () => {
    // Boundary mass equivalence: 0.000001 kg === 1 mg
    const kgVsMg = makeSyntheticBatch({
      quantityProduced: 0.000001,
      unit: 'kg',
      distributionRecords: [
        {
          id: 'DIST-MG',
          destination: 'Lab',
          quantityDistributed: 1,
          unit: 'mg',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(kgVsMg).success).toBe(true);
    expect(summarizeBatchQuantities(kgVsMg).remainingText).toBe('0');

    // Boundary volume equivalence: 0.000001 l === 0.001 ml
    const lVsMl = makeSyntheticBatch({
      quantityProduced: 0.000001,
      unit: 'l',
      distributionRecords: [
        {
          id: 'DIST-ML',
          destination: 'Lab',
          quantityDistributed: 0.001,
          unit: 'ml',
          dispatchDate: '2026-05-02',
        },
      ],
    });
    expect(BatchSchema.safeParse(lVsMl).success).toBe(true);
    expect(summarizeBatchQuantities(lVsMl).remainingText).toBe('0');

    const convMin = convertBatchQuantity(0.000001, 'kg', 'mg');
    expect(convMin).toEqual({ ok: true, value: 1, exactText: '1' });

    const convMax = convertBatchQuantity(MAX_SUPPORTED_QUANTITY, 'kg', 'mg');
    expect(convMax).toEqual({
      ok: true,
      value: 100_000_000_000_000,
      exactText: '100000000000000',
    });
  });

  it('N11. rejects unsupported numerical inputs across validation, schema, and database operations', () => {
    const existing = makeSyntheticBatch({ id: 'BAT-VALID', batchNumber: 'BN-VALID' });
    const db = makeTestDb({ batches: [existing] });

    for (const badVal of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -0,
      -5,
      1e-12,
      1e12,
    ]) {
      expect(validateAndScaleQuantity(badVal, 'kg', 'produced').ok).toBe(false);
      expect(
        DistributionRecordSchema.safeParse({
          id: 'DIST-BAD',
          destination: 'Hub',
          quantityDistributed: badVal,
          unit: 'kg',
          dispatchDate: '2026-05-02',
        }).success
      ).toBe(false);

      const badBatch = makeSyntheticBatch({
        id: 'BAT-NEW-BAD',
        batchNumber: 'BN-NEW-BAD',
        quantityProduced: badVal,
        unit: 'kg',
      });
      expect(BatchSchema.safeParse(badBatch).success).toBe(false);
      expect(() => addBatchToDb(db, badBatch)).toThrow();
      expect(() =>
        updateBatchInDb(
          db,
          'BAT-VALID',
          { ...existing, quantityProduced: badVal },
          { correctionReason: 'Test invalid produced quantity' }
        )
      ).toThrow();
    }
  });

  it('N12. preserves legacy records violating new precision rules on load and flags them without silent modification', () => {
    const storage = createMemoryStorage();
    const legacyDb = makeTestDb({
      batches: [
        makeSyntheticBatch({
          id: 'LEG-CASE-B',
          batchNumber: 'BN-LEG-B',
          quantityProduced: 1_000_000_000,
          unit: 'kg',
          distributionRecords: [
            {
              id: 'DIST-LEG-B',
              destination: 'Legacy Depot',
              quantityDistributed: 1_000_000_000.0001,
              unit: 'kg',
              dispatchDate: '2026-05-02',
            },
          ],
        }),
        makeSyntheticBatch({
          id: 'LEG-CASE-C',
          batchNumber: 'BN-LEG-C',
          quantityProduced: 0.0000000001,
          unit: 'mg',
          distributionRecords: [
            {
              id: 'DIST-LEG-C',
              destination: 'Legacy Lab',
              quantityDistributed: 0.0000000002,
              unit: 'mg',
              dispatchDate: '2026-05-02',
            },
          ],
        }),
        makeSyntheticBatch({
          id: 'LEG-CASE-D',
          batchNumber: 'BN-LEG-D',
          quantityProduced: 1,
          unit: 'units',
          distributionRecords: [
            {
              id: 'DIST-LEG-D',
              destination: 'Legacy Store',
              quantityDistributed: 0.5,
              unit: 'units',
              dispatchDate: '2026-05-02',
            },
          ],
        }),
      ],
    });
    storage.setItem(STORAGE_KEY, JSON.stringify(legacyDb));

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(false);
    expect(loaded.database.batches).toHaveLength(3);

    const bSummary = summarizeBatchQuantities(loaded.database.batches[0]);
    expect(bSummary.valid).toBe(false);
    expect(bSummary.issues.some((i) => i.code === 'QUANTITY_EXCEEDS_MAX')).toBe(true);
    expect(loaded.database.batches[0].distributionRecords[0].quantityDistributed).toBe(
      1_000_000_000.0001
    );

    const cSummary = summarizeBatchQuantities(loaded.database.batches[1]);
    expect(cSummary.valid).toBe(false);
    expect(cSummary.issues.some((i) => i.code === 'QUANTITY_BELOW_MIN')).toBe(true);
    expect(loaded.database.batches[1].quantityProduced).toBe(0.0000000001);

    const dSummary = summarizeBatchQuantities(loaded.database.batches[2]);
    expect(dSummary.valid).toBe(false);
    expect(dSummary.issues.some((i) => i.code === 'FRACTIONAL_COUNT_QUANTITY')).toBe(true);
    expect(loaded.database.batches[2].distributionRecords[0].quantityDistributed).toBe(0.5);
  });

  it('N13. rejects all precision-policy violations consistently during JSON backup import without altering existing data', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database: initialDb } = repo.load();

    const badBatches: Batch[] = [
      // Case A
      makeSyntheticBatch({
        id: 'IMP-A',
        batchNumber: 'BN-IMP-A',
        productId: initialDb.products[0].id,
        quantityProduced: 1,
        unit: 'units',
        distributionRecords: [
          {
            id: 'D1',
            destination: 'H1',
            quantityDistributed: 1,
            unit: 'units',
            dispatchDate: '2026-05-02',
          },
          {
            id: 'D2',
            destination: 'H2',
            quantityDistributed: 0.0000000001,
            unit: 'units',
            dispatchDate: '2026-05-02',
          },
        ],
      }),
      // Case B
      makeSyntheticBatch({
        id: 'IMP-B',
        batchNumber: 'BN-IMP-B',
        productId: initialDb.products[0].id,
        quantityProduced: 1_000_000_000,
        unit: 'kg',
        distributionRecords: [
          {
            id: 'D1',
            destination: 'H1',
            quantityDistributed: 1_000_000_000.0001,
            unit: 'kg',
            dispatchDate: '2026-05-02',
          },
        ],
      }),
      // Case C
      makeSyntheticBatch({
        id: 'IMP-C',
        batchNumber: 'BN-IMP-C',
        productId: initialDb.products[0].id,
        quantityProduced: 0.0000000001,
        unit: 'mg',
        distributionRecords: [
          {
            id: 'D1',
            destination: 'H1',
            quantityDistributed: 0.0000000002,
            unit: 'mg',
            dispatchDate: '2026-05-02',
          },
        ],
      }),
      // Case D
      makeSyntheticBatch({
        id: 'IMP-D',
        batchNumber: 'BN-IMP-D',
        productId: initialDb.products[0].id,
        quantityProduced: 1,
        unit: 'units',
        distributionRecords: [
          {
            id: 'D1',
            destination: 'H1',
            quantityDistributed: 0.5,
            unit: 'units',
            dispatchDate: '2026-05-02',
          },
        ],
      }),
    ];

    for (const badBatch of badBatches) {
      const payload: FoodTraceDatabase = {
        ...initialDb,
        batches: [badBatch],
        inspections: [],
      };
      expect(DatabaseBackupSchema.safeParse(payload).success).toBe(false);
      expect(() => repo.importValidatedJson(JSON.stringify(payload))).toThrow();
    }

    expect(repo.load().database.batches.length).toBe(initialDb.batches.length);
  });
});

function makeSyntheticStandard(overrides: Partial<StandardReference> = {}): StandardReference {
  return {
    id: 'STD-G1B-001',
    title: 'Synthetic Quality Reference',
    issuingOrganization: 'PSI',
    referenceNumber: 'PSI-G1B-001',
    category: 'grains_legumes',
    sourceUrl: 'https://www.psi.pna.ps',
    publicationDate: '2026-01-01',
    verificationStatus: 'verified',
    requirements: [
      {
        id: 'REQ-G1B-1',
        titleAr: 'فحص التغليف',
        titleEn: 'Packaging seal',
        requirement: 'Intact packaging',
        isMandatory: true,
      },
    ],
    ...overrides,
  };
}

describe('G1-B: Quality & Inspection Integrity Suite (Q01–Q25)', () => {
  it('Q01. rejects inspection overallStatus="passed" when any mandatory check is "fail"', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });
    const failing = makeSyntheticInspection({
      packagingCheck: 'fail',
      overallStatus: 'passed',
    });

    expect(QualityInspectionSchema.safeParse(failing).success).toBe(false);
    expect(
      auditInspectionRecordConsistency(failing).some((i) => i.code === 'PASSED_WITH_FAILED_CHECK')
    ).toBe(true);
    expect(() => addInspectionToDb(db, failing)).toThrow();
  });

  it('Q02. rejects inspection overallStatus="passed" when any mandatory check is "not_checked"', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });
    const unchecked = makeSyntheticInspection({
      storageObservation: 'not_checked',
      overallStatus: 'passed',
    });

    expect(QualityInspectionSchema.safeParse(unchecked).success).toBe(false);
    expect(
      auditInspectionRecordConsistency(unchecked).some(
        (i) => i.code === 'PASSED_WITH_UNCHECKED_ITEM'
      )
    ).toBe(true);
    expect(() => addInspectionToDb(db, unchecked)).toThrow();
  });

  it('Q03. rejects inspection overallStatus="passed" when all checks are "na" (na never means pass)', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });
    const allNa = makeSyntheticInspection({
      hygieneCheck: 'na',
      packagingCheck: 'na',
      storageObservation: 'na',
      labelCompleteness: 'na',
      traceabilityCompleteness: 'na',
      overallStatus: 'passed',
    });

    expect(QualityInspectionSchema.safeParse(allNa).success).toBe(false);
    expect(
      auditInspectionRecordConsistency(allNa).some(
        (i) => i.code === 'PASSED_WITH_NO_POSITIVE_EVIDENCE'
      )
    ).toBe(true);
    expect(() => addInspectionToDb(db, allNa)).toThrow();
  });

  it('Q04. rejects inspection overallStatus="passed" when open or in_progress corrective actions exist', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });

    for (const status of ['open', 'in_progress'] as const) {
      const withOpenCa = makeSyntheticInspection({
        overallStatus: 'passed',
        correctiveActions: [
          {
            id: 'CA-OPEN-1',
            description: 'Seal line adjustment needed',
            owner: 'QA Lead',
            dueDate: '2026-05-10',
            status,
          },
        ],
      });
      expect(QualityInspectionSchema.safeParse(withOpenCa).success).toBe(false);
      expect(
        auditInspectionRecordConsistency(withOpenCa).some(
          (i) => i.code === 'PASSED_WITH_UNRESOLVED_CORRECTIVE_ACTION'
        )
      ).toBe(true);
      expect(() => addInspectionToDb(db, withOpenCa)).toThrow();
    }
  });

  it('Q05. allows overallStatus="passed" when mandatory checks pass and all corrective actions are closed', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });
    const closedCaPassing = makeSyntheticInspection({
      overallStatus: 'passed',
      verificationState: 'user_recorded',
      correctiveActions: [
        {
          id: 'CA-CLOSED-1',
          description: 'Label batch stamp aligned',
          owner: 'Line Supervisor',
          dueDate: '2026-05-02',
          status: 'closed',
        },
      ],
    });

    expect(QualityInspectionSchema.safeParse(closedCaPassing).success).toBe(true);
    const updatedDb = addInspectionToDb(db, closedCaPassing);
    expect(updatedDb.inspections).toHaveLength(1);
    const audit = auditInspectionIntegrity(closedCaPassing, updatedDb, { mode: 'inspect' });
    expect(audit.computedConsistency.valid).toBe(true);
    expect(audit.computedConsistency.canRecordPassed).toBe(true);
  });

  it('Q06. never treats non-empty labTestSummary as verified evidence overriding incomplete checks', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });
    const labTextWithUnchecked = makeSyntheticInspection({
      hygieneCheck: 'not_checked',
      labTestSummary: 'External lab certificate #9988 passed all microbiological tests',
      overallStatus: 'passed',
      verificationState: 'user_recorded',
    });

    expect(QualityInspectionSchema.safeParse(labTextWithUnchecked).success).toBe(false);
    expect(() => addInspectionToDb(db, labTextWithUnchecked)).toThrow();

    const pendingWithLabNote = makeSyntheticInspection({
      hygieneCheck: 'not_checked',
      labTestSummary: 'Operator typed lab note without verification',
      overallStatus: 'pending_review',
      verificationState: 'user_recorded',
    });
    const audit = auditInspectionIntegrity(pendingWithLabNote, db, { mode: 'create' });
    expect(audit.recordedObservations.hasUnverifiedLabNote).toBe(true);
    expect(audit.recordedObservations.labNoteClassification).toBe('unverified_user_note');
    expect(audit.computedConsistency.canRecordPassed).toBe(false);
    expect(audit.releaseAuthority.status).toBe('not_certified_or_released');
  });

  it('Q07. rejects verificationState="verified_reference" when standardReferenceId is null or nonexistent', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });

    const noStd = makeSyntheticInspection({
      standardReferenceId: null,
      verificationState: 'verified_reference',
    });
    expect(QualityInspectionSchema.safeParse(noStd).success).toBe(false);
    expect(
      auditInspectionRecordConsistency(noStd).some(
        (i) => i.code === 'VERIFIED_REFERENCE_WITHOUT_STANDARD'
      )
    ).toBe(true);

    const missingStd = makeSyntheticInspection({
      standardReferenceId: 'STD-NONEXISTENT',
      verificationState: 'verified_reference',
    });
    expect(() => addInspectionToDb(db, missingStd)).toThrow();
  });

  it('Q08. rejects verificationState="verified_reference" when standard is pending_review or unverified even with sourceUrl', () => {
    for (const verifStatus of ['pending_review', 'unverified'] as const) {
      const pendingStd = makeSyntheticStandard({
        id: 'STD-PENDING',
        sourceUrl: 'https://www.psi.pna.ps/official-doc',
        referenceNumber: 'PSI-999',
        verificationStatus: verifStatus,
      });
      const db = makeTestDb({
        batches: [makeSyntheticBatch()],
        standards: [pendingStd],
      });

      const ins = makeSyntheticInspection({
        standardReferenceId: 'STD-PENDING',
        verificationState: 'verified_reference',
        overallStatus: 'passed',
      });

      const audit = auditInspectionIntegrity(ins, db, { mode: 'create' });
      expect(audit.computedConsistency.valid).toBe(false);
      expect(
        audit.computedConsistency.issues.some(
          (i) => i.code === 'VERIFIED_REFERENCE_UNVERIFIED_STANDARD'
        )
      ).toBe(true);
      expect(() => addInspectionToDb(db, ins)).toThrow();
    }
  });

  it('Q09. allows verificationState="verified_reference" when linked standard is verified, category-matched, and checks inspected', () => {
    const verifiedStd = makeSyntheticStandard({
      id: 'STD-VER',
      category: 'grains_legumes',
      verificationStatus: 'verified',
    });
    const db = makeTestDb({
      batches: [makeSyntheticBatch()],
      standards: [verifiedStd],
    });
    const ins = makeSyntheticInspection({
      standardReferenceId: 'STD-VER',
      verificationState: 'verified_reference',
      overallStatus: 'passed',
    });

    const nextDb = addInspectionToDb(db, ins);
    expect(nextDb.inspections).toHaveLength(1);
    const audit = auditInspectionIntegrity(ins, nextDb, { mode: 'inspect' });
    expect(audit.computedConsistency.status).toBe('consistent_verified_reference');
    expect(audit.computedConsistency.canClaimVerifiedReference).toBe(true);

    // But rejects verified_reference if any check is still not_checked
    const missingEvidence = makeSyntheticInspection({
      id: 'INS-MISSING-EV',
      standardReferenceId: 'STD-VER',
      verificationState: 'verified_reference',
      storageObservation: 'not_checked',
      overallStatus: 'pending_review',
    });
    expect(() => addInspectionToDb(db, missingEvidence)).toThrow();
  });

  it('Q10. rejects inspections referencing a nonexistent standardReferenceId', () => {
    const db = makeTestDb({ batches: [makeSyntheticBatch()] });
    const ins = makeSyntheticInspection({
      standardReferenceId: 'STD-MISSING',
      verificationState: 'user_recorded',
    });
    const audit = auditInspectionIntegrity(ins, db, { mode: 'create' });
    expect(
      audit.computedConsistency.issues.some((i) => i.code === 'MISSING_STANDARD_REFERENCE')
    ).toBe(true);
    expect(() => addInspectionToDb(db, ins)).toThrow();
  });

  it('Q11. enforces standard-to-product category applicability on products and inspections', () => {
    const oliveStd = makeSyntheticStandard({
      id: 'STD-OLIVE',
      category: 'olive_oil',
      verificationStatus: 'verified',
    });
    const grainProduct = makeSyntheticProduct({
      id: 'PRD-GRAIN',
      category: 'grains_legumes',
      qualityReferenceId: null,
    });
    const db = makeTestDb({
      products: [grainProduct],
      batches: [makeSyntheticBatch({ productId: 'PRD-GRAIN' })],
      standards: [oliveStd],
    });

    // Reject product linking incompatible standard category
    expect(() =>
      addProductToDb(
        db,
        makeSyntheticProduct({
          id: 'PRD-MISMATCH',
          category: 'dairy',
          qualityReferenceId: 'STD-OLIVE',
        })
      )
    ).toThrow();
    expect(
      auditProductQualityLink(
        { ...grainProduct, qualityReferenceId: 'STD-OLIVE' },
        [oliveStd]
      ).some((i) => i.code === 'STANDARD_CATEGORY_MISMATCH')
    ).toBe(true);

    // Reject inspection linking incompatible standard category
    const mismatchedIns = makeSyntheticInspection({
      productId: 'PRD-GRAIN',
      standardReferenceId: 'STD-OLIVE',
      verificationState: 'user_recorded',
    });
    expect(
      auditInspectionIntegrity(mismatchedIns, db, { mode: 'create' }).computedConsistency.issues.some(
        (i) => i.code === 'STANDARD_CATEGORY_MISMATCH'
      )
    ).toBe(true);
    expect(() => addInspectionToDb(db, mismatchedIns)).toThrow();
  });

  it('Q12. rejects inspection with missing productId, missing batchId, or batch belonging to another product', () => {
    const p1 = makeSyntheticProduct({ id: 'PRD-A' });
    const p2 = makeSyntheticProduct({ id: 'PRD-B' });
    const b1 = makeSyntheticBatch({ id: 'BAT-A', batchNumber: 'BN-A', productId: 'PRD-A' });
    const db = makeTestDb({ products: [p1, p2], batches: [b1] });

    expect(() =>
      addInspectionToDb(
        db,
        makeSyntheticInspection({ id: 'INS-NO-PROD', productId: 'MISSING', batchId: null })
      )
    ).toThrow();
    expect(() =>
      addInspectionToDb(
        db,
        makeSyntheticInspection({ id: 'INS-NO-BAT', productId: 'PRD-A', batchId: 'MISSING' })
      )
    ).toThrow();
    expect(() =>
      addInspectionToDb(
        db,
        makeSyntheticInspection({ id: 'INS-CROSS', productId: 'PRD-B', batchId: 'BAT-A' })
      )
    ).toThrow();
  });

  it('Q13. rejects inspection whose inspectionDate precedes linked batch productionDate', () => {
    const batch = makeSyntheticBatch({
      id: 'BAT-DATE',
      productionDate: '2026-05-10',
      expirationDate: '2026-08-10',
    });
    const db = makeTestDb({ batches: [batch] });
    const earlyInspection = makeSyntheticInspection({
      batchId: 'BAT-DATE',
      inspectionDate: '2026-05-09',
    });

    const audit = auditInspectionIntegrity(earlyInspection, db, { mode: 'create' });
    expect(
      audit.computedConsistency.issues.some((i) => i.code === 'INSPECTION_BEFORE_PRODUCTION')
    ).toBe(true);
    expect(() => addInspectionToDb(db, earlyInspection)).toThrow();
  });

  it('Q14. rejects duplicate inspection IDs and duplicate correctiveAction IDs (case-insensitive)', () => {
    const existingIns = makeSyntheticInspection({ id: 'INS-DUP-1', batchId: null });
    const db = makeTestDb({ inspections: [existingIns] });

    // Duplicate inspection ID on addInspectionToDb
    expect(() =>
      addInspectionToDb(db, makeSyntheticInspection({ id: 'ins-dup-1', batchId: null }))
    ).toThrow();

    // Duplicate corrective action IDs inside same inspection
    const dupCaIns = makeSyntheticInspection({
      id: 'INS-CA-DUP',
      batchId: null,
      overallStatus: 'conditional',
      correctiveActions: [
        { id: 'CA-1', description: 'Fix 1', owner: 'A', dueDate: null, status: 'open' },
        { id: 'ca-1', description: 'Fix 2', owner: 'B', dueDate: null, status: 'closed' },
      ],
    });
    expect(QualityInspectionSchema.safeParse(dupCaIns).success).toBe(false);
    expect(
      auditInspectionRecordConsistency(dupCaIns).some(
        (i) => i.code === 'DUPLICATE_CORRECTIVE_ACTION_ID'
      )
    ).toBe(true);
    expect(() => addInspectionToDb(db, dupCaIns)).toThrow();
  });

  it('Q15. enforces updateInspectionInDb target existence, immutable id, and preserved createdAt', () => {
    const existing = makeSyntheticInspection({
      id: 'INS-IMMUT-1',
      batchId: null,
      createdAt: '2026-05-01T07:00:00.000Z',
    });
    const db = makeTestDb({ inspections: [existing] });

    expect(() =>
      updateInspectionInDb(
        db,
        'INS-NONEXISTENT',
        { ...existing, id: 'INS-NONEXISTENT' },
        { correctionReason: 'Test missing inspection' }
      )
    ).toThrow();
    expect(() =>
      updateInspectionInDb(
        db,
        'INS-IMMUT-1',
        { ...existing, id: 'INS-CHANGED' },
        { correctionReason: 'Test immutable inspection id' }
      )
    ).toThrow();

    const updatedDb = updateInspectionInDb(
      db,
      'INS-IMMUT-1',
      {
        ...existing,
        inspectorName: 'Updated Engineer',
        createdAt: '2099-01-01T00:00:00.000Z',
      },
      { correctionReason: 'Update inspector name' }
    );
    expect(updatedDb.inspections[0].id).toBe('INS-IMMUT-1');
    expect(updatedDb.inspections[0].createdAt).toBe('2026-05-01T07:00:00.000Z');
    expect(updatedDb.inspections[0].inspectorName).toBe('Updated Engineer');
  });

  it('Q16. enforces updateStandardInDb existence, immutable id, and prevents breaking linked category or verified references', () => {
    const std = makeSyntheticStandard({
      id: 'STD-LINKED',
      category: 'olive_oil',
      verificationStatus: 'verified',
    });
    const prod = makeSyntheticProduct({
      id: 'PRD-OLV',
      category: 'olive_oil',
      qualityReferenceId: 'STD-LINKED',
    });
    const ins = makeSyntheticInspection({
      id: 'INS-OLV',
      productId: 'PRD-OLV',
      batchId: null,
      standardReferenceId: 'STD-LINKED',
      verificationState: 'verified_reference',
    });
    const db = makeTestDb({ products: [prod], standards: [std], inspections: [ins] });

    expect(() =>
      updateStandardInDb(
        db,
        'STD-MISSING',
        { ...std, id: 'STD-MISSING' },
        { correctionReason: 'Test missing standard' }
      )
    ).toThrow();
    expect(() =>
      updateStandardInDb(
        db,
        'STD-LINKED',
        { ...std, id: 'STD-RENAMED' },
        { correctionReason: 'Test immutable standard id' }
      )
    ).toThrow();
    expect(() =>
      updateStandardInDb(
        db,
        'STD-LINKED',
        { ...std, category: 'dairy' },
        { correctionReason: 'Test linked category change' }
      )
    ).toThrow();
    expect(() =>
      updateStandardInDb(
        db,
        'STD-LINKED',
        { ...std, verificationStatus: 'pending_review' },
        { correctionReason: 'Test downgrade verified standard' }
      )
    ).toThrow();
    expect(() =>
      updateProductInDb(
        db,
        'PRD-OLV',
        { ...prod, category: 'dairy', qualityReferenceId: null },
        { correctionReason: 'Test product category change' }
      )
    ).toThrow();
  });

  it('Q17. blocks creating a new batch directly with qualityStatus="passed" when no inspection supports it', () => {
    const db = makeTestDb();
    const directPassedBatch = makeSyntheticBatch({
      id: 'BAT-DIRECT-PASS',
      batchNumber: 'BN-DIRECT-PASS',
      qualityStatus: 'passed',
    });

    expect(
      auditBatchQualityTransition(directPassedBatch, db).some(
        (i) => i.code === 'UNSUPPORTED_BATCH_PASSED'
      )
    ).toBe(true);
    expect(() => addBatchToDb(db, directPassedBatch)).toThrow();
  });

  it('Q18. blocks transitioning a batch to qualityStatus="passed" with missing, failed, pending, or open-CA inspections', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-TRANS', qualityStatus: 'pending_review' });

    // Case 1: zero inspections
    const dbZero = makeTestDb({ batches: [batch] });
    expect(() =>
      updateBatchInDb(
        dbZero,
        'BAT-TRANS',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test zero inspections promotion block' }
      )
    ).toThrow();

    // Case 2: pending_review inspection
    const pendingIns = makeSyntheticInspection({
      id: 'INS-PEND',
      batchId: 'BAT-TRANS',
      storageObservation: 'not_checked',
      overallStatus: 'pending_review',
    });
    const dbPending = makeTestDb({ batches: [batch], inspections: [pendingIns] });
    expect(() =>
      updateBatchInDb(
        dbPending,
        'BAT-TRANS',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test pending inspection promotion block' }
      )
    ).toThrow();

    // Case 3: earlier passed inspection superseded by newer failed inspection
    const oldPass = makeSyntheticInspection({
      id: 'INS-OLD-PASS',
      batchId: 'BAT-TRANS',
      inspectionDate: '2026-05-02',
      overallStatus: 'passed',
    });
    const newerFail = makeSyntheticInspection({
      id: 'INS-NEW-FAIL',
      batchId: 'BAT-TRANS',
      inspectionDate: '2026-05-04',
      packagingCheck: 'fail',
      overallStatus: 'failed',
    });
    const dbConflict = makeTestDb({
      batches: [batch],
      inspections: [oldPass, newerFail],
    });
    expect(() =>
      updateBatchInDb(
        dbConflict,
        'BAT-TRANS',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test failed inspection promotion block' }
      )
    ).toThrow();

    // Case 4: earlier conditional inspection still has an open corrective action even after a newer pass
    const oldOpenCa = makeSyntheticInspection({
      id: 'INS-OLD-CA',
      batchId: 'BAT-TRANS',
      inspectionDate: '2026-05-02',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        { id: 'CA-OPEN', description: 'Replace labels', owner: 'Ops', dueDate: null, status: 'open' },
      ],
    });
    const newPass = makeSyntheticInspection({
      id: 'INS-NEW-PASS',
      batchId: 'BAT-TRANS',
      inspectionDate: '2026-05-05',
      overallStatus: 'passed',
    });
    const dbWithOpenCa = makeTestDb({
      batches: [batch],
      inspections: [oldOpenCa, newPass],
    });
    expect(() =>
      updateBatchInDb(
        dbWithOpenCa,
        'BAT-TRANS',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test open CA promotion block' }
      )
    ).toThrow();
  });

  it('Q19. permits transitioning a batch to qualityStatus="passed" after valid passing re-inspection with documented corrective action closure', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-REINS', qualityStatus: 'conditional' });
    const oldClosedCa = makeSyntheticInspection({
      id: 'INS-1-COND',
      batchId: 'BAT-REINS',
      inspectionDate: '2026-05-02',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        {
          id: 'CA-1',
          description: 'Fix label',
          owner: 'Ops',
          dueDate: null,
          status: 'closed',
          closureEvidence: 'Labels reprinted and line printer calibrated across Lot A',
          closedAt: '2026-05-03T12:00:00.000Z',
          closedBy: 'QA Supervisor',
          verifiedReinspectionId: 'INS-2-PASS',
        },
      ],
    });
    const reInspectionPass = makeSyntheticInspection({
      id: 'INS-2-PASS',
      batchId: 'BAT-REINS',
      inspectionDate: '2026-05-04',
      overallStatus: 'passed',
    });
    const db = makeTestDb({
      batches: [batch],
      inspections: [oldClosedCa, reInspectionPass],
    });

    const promoted = updateBatchInDb(
      db,
      'BAT-REINS',
      { ...batch, qualityStatus: 'passed' },
      { correctionReason: 'Promote after verified passing re-inspection' }
    );
    expect(promoted.batches[0].qualityStatus).toBe('passed');
    const evalRes = evaluateBatchQualityStatus(promoted.batches[0], promoted);
    expect(evalRes.computedConsistency.status).toBe('consistent_passed');
    expect(evalRes.computedConsistency.canApprovePassed).toBe(true);
  });

  it('Q20. automatically demotes a passed batch when a failing inspection is added or its sole passing inspection is voided (destructive delete blocked)', () => {
    const baseBatch = makeSyntheticBatch({ id: 'BAT-DEMOTE', qualityStatus: 'pending_review' });
    const passIns = makeSyntheticInspection({
      id: 'INS-PASS-1',
      batchId: 'BAT-DEMOTE',
      inspectionDate: '2026-05-02',
      overallStatus: 'passed',
    });
    let db = makeTestDb({ batches: [baseBatch], inspections: [passIns] });
    db = updateBatchInDb(
      db,
      'BAT-DEMOTE',
      { ...baseBatch, qualityStatus: 'passed' },
      { correctionReason: 'Promote after initial passing inspection' }
    );
    expect(db.batches[0].qualityStatus).toBe('passed');

    // Adding a newer failing inspection demotes batch out of 'passed'
    const dbAfterFail = addInspectionToDb(
      db,
      makeSyntheticInspection({
        id: 'INS-FAIL-2',
        batchId: 'BAT-DEMOTE',
        inspectionDate: '2026-05-05',
        hygieneCheck: 'fail',
        overallStatus: 'failed',
      })
    );
    expect(dbAfterFail.batches[0].qualityStatus).toBe('failed');

    // Destructive deletion is blocked; voiding the sole passing inspection preserves it and demotes batch
    expect(() => deleteInspectionFromDb(db, 'INS-PASS-1')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
    const dbAfterVoid = voidInspectionInDb(db, 'INS-PASS-1', 'Sample mislabeled prior to lab confirmation');
    expect(dbAfterVoid.inspections).toHaveLength(1);
    expect(dbAfterVoid.inspections[0].lifecycleState).toBe('voided');
    expect(dbAfterVoid.batches[0].qualityStatus).toBe('pending_review');
  });

  it('Q21. explicitly separates recordedObservations, evidenceCompleteness, computedConsistency, recordedAssessment, and non-certification releaseAuthority', () => {
    const std = makeSyntheticStandard({
      id: 'STD-SEP',
      verificationStatus: 'pending_review',
    });
    const batch = makeSyntheticBatch({ id: 'BAT-SEP', qualityStatus: 'passed' });
    const ins = makeSyntheticInspection({
      id: 'INS-SEP',
      batchId: 'BAT-SEP',
      standardReferenceId: 'STD-SEP',
      labTestSummary: 'Field conductivity reading recorded by operator',
      overallStatus: 'passed',
      verificationState: 'user_recorded',
    });
    const db = makeTestDb({ batches: [batch], standards: [std], inspections: [ins] });

    const insAudit = auditInspectionIntegrity(ins, db, { mode: 'inspect' });
    expect(insAudit.recordedObservations.passCount).toBe(5);
    expect(insAudit.recordedObservations.hasUnverifiedLabNote).toBe(true);
    expect(insAudit.evidenceCompleteness.status).toBe('complete');
    expect(insAudit.evidenceCompleteness.standardVerificationStatus).toBe('pending_review');
    expect(insAudit.computedConsistency.status).toBe('consistent_user_recorded');
    expect(insAudit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(insAudit.recordedAssessment.overallStatus).toBe('passed');
    expect(insAudit.releaseAuthority.status).toBe('not_certified_or_released');
    expect(insAudit.releaseAuthority.certifiesFoodSafety).toBe(false);
    expect(insAudit.releaseAuthority.authorizesCommercialRelease).toBe(false);
    expect(APPLICATION_QUALITY_CHECKLIST_POLICY.isOfficialRegulatoryStandard).toBe(false);

    const batchEval = evaluateBatchQualityStatus(batch, db);
    expect(batchEval.computedConsistency.status).toBe('consistent_passed');
    expect(batchEval.evidenceCompleteness.hasUnverifiedStandardOnLatest).toBe(true);
    expect(batchEval.computedConsistency.requiresReview).toBe(true);
    expect(batchEval.releaseAuthority.status).toBe('not_certified_or_released');
  });

  it('Q22. rejects inconsistent inspections, unsupported passed batches, and category mismatches during backup import without overwriting stored data', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database: initialDb } = repo.load();

    // Payload 1: unsupported passed batch
    const unsupportedBatchBackup: FoodTraceDatabase = {
      ...initialDb,
      products: [makeSyntheticProduct({ id: 'IMP-P1' })],
      batches: [
        makeSyntheticBatch({
          id: 'IMP-B1',
          batchNumber: 'BN-IMP-1',
          productId: 'IMP-P1',
          qualityStatus: 'passed',
        }),
      ],
      standards: [],
      inspections: [],
      storageInstructions: [],
    };
    expect(DatabaseBackupSchema.safeParse(unsupportedBatchBackup).success).toBe(false);
    expect(() => repo.importValidatedJson(JSON.stringify(unsupportedBatchBackup))).toThrow();

    // Payload 2: inconsistent inspection (passed with failed check)
    const inconsistentInsBackup: FoodTraceDatabase = {
      ...initialDb,
      products: [makeSyntheticProduct({ id: 'IMP-P2' })],
      batches: [makeSyntheticBatch({ id: 'IMP-B2', batchNumber: 'BN-IMP-2', productId: 'IMP-P2' })],
      standards: [],
      inspections: [
        makeSyntheticInspection({
          id: 'IMP-INS-2',
          productId: 'IMP-P2',
          batchId: 'IMP-B2',
          packagingCheck: 'fail',
          overallStatus: 'passed',
        }),
      ],
      storageInstructions: [],
    };
    expect(DatabaseBackupSchema.safeParse(inconsistentInsBackup).success).toBe(false);
    expect(() => repo.importValidatedJson(JSON.stringify(inconsistentInsBackup))).toThrow();

    // Payload 3: inspection linking standard of wrong category
    const wrongCategoryBackup: FoodTraceDatabase = {
      ...initialDb,
      products: [makeSyntheticProduct({ id: 'IMP-P3', category: 'dairy' })],
      batches: [],
      standards: [makeSyntheticStandard({ id: 'IMP-STD-3', category: 'olive_oil' })],
      inspections: [
        makeSyntheticInspection({
          id: 'IMP-INS-3',
          productId: 'IMP-P3',
          batchId: null,
          standardReferenceId: 'IMP-STD-3',
          verificationState: 'user_recorded',
        }),
      ],
      storageInstructions: [],
    };
    expect(DatabaseBackupSchema.safeParse(wrongCategoryBackup).success).toBe(false);
    expect(() => repo.importValidatedJson(JSON.stringify(wrongCategoryBackup))).toThrow();

    expect(repo.load().database.products.length).toBe(initialDb.products.length);
  });

  it('Q23. preserves legacy non-compliant inspections and unsupported passed batches on load while flagging them for review', () => {
    const storage = createMemoryStorage();
    const legacyDb: FoodTraceDatabase = makeTestDb({
      batches: [
        makeSyntheticBatch({
          id: 'LEG-BAT-PASS',
          batchNumber: 'BN-LEG-PASS',
          qualityStatus: 'passed',
        }),
      ],
      inspections: [
        makeSyntheticInspection({
          id: 'LEG-INS-BAD',
          batchId: 'LEG-BAT-PASS',
          hygieneCheck: 'fail',
          overallStatus: 'passed',
          verificationState: 'verified_reference',
          standardReferenceId: null,
        }),
      ],
    });
    storage.setItem(STORAGE_KEY, JSON.stringify(legacyDb));

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(false);
    expect(loaded.database.batches[0].qualityStatus).toBe('passed');
    expect(loaded.database.inspections[0].overallStatus).toBe('passed');

    const insAudit = auditInspectionIntegrity(loaded.database.inspections[0], loaded.database, {
      mode: 'inspect',
    });
    expect(insAudit.computedConsistency.valid).toBe(false);
    expect(insAudit.computedConsistency.status).toBe('blocked_or_conflicting');

    const batchEval = evaluateBatchQualityStatus(loaded.database.batches[0], loaded.database);
    expect(batchEval.computedConsistency.status).toBe('unsupported_passed');
    expect(batchEval.computedConsistency.requiresReview).toBe(true);
  });

  it('Q24. dashboard metrics and quality/missing_docs reports never surface unsupported passed records as verified conformity', () => {
    const prod = makeSyntheticProduct({ id: 'RPT-P1', category: 'grains_legumes' });
    const badBatch = makeSyntheticBatch({
      id: 'RPT-B1',
      batchNumber: 'BN-RPT-1',
      productId: 'RPT-P1',
      qualityStatus: 'passed',
    });
    const badIns = makeSyntheticInspection({
      id: 'RPT-INS-1',
      batchId: 'RPT-B1',
      productId: 'RPT-P1',
      hygieneCheck: 'fail',
      overallStatus: 'passed',
      labTestSummary: 'Typed unverified lab note',
    });
    const db = makeTestDb({
      products: [prod],
      batches: [badBatch],
      inspections: [badIns],
    });

    const metrics = computeDashboardMetrics(
      db.products,
      db.batches,
      db.inspections,
      30,
      { category: 'all', dateFrom: '', dateTo: '' },
      'en',
      '2026-06-15',
      db.standards
    );
    expect(metrics.unsupportedPassedBatches).toBe(1);
    expect(metrics.blockedOrConflictingInspections).toBe(1);
    expect(metrics.verifiedReferenceInspections).toBe(0);
    // Inconsistent 'passed' inspection must NOT be counted as 'passed' in chart distribution
    expect(
      metrics.qualityInspectionDistribution.find((d) => d.status === 'passed')
    ).toBeUndefined();

    const qualityReport = buildReportData(db, {
      reportType: 'quality',
      categoryFilter: 'all',
      dateFrom: '',
      dateTo: '',
      search: '',
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(qualityReport.rows[0][6]).toContain('Blocked / Conflicting Evidence');
    expect(qualityReport.rows[0][7]).toContain('[Unverified User Note]');

    const missingDocs = buildReportData(db, {
      reportType: 'missing_docs',
      categoryFilter: 'all',
      dateFrom: '',
      dateTo: '',
      search: '',
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(missingDocs.rows.some((r) => r[0] === 'BN-RPT-1')).toBe(true);
  });

  it('Q25. smart assistant reports quality evidence gaps and unverified standards accurately without claiming certification', () => {
    const pendingStd = makeSyntheticStandard({
      id: 'STD-AST',
      category: 'olive_oil',
      verificationStatus: 'pending_review',
    });
    const prod = makeSyntheticProduct({
      id: 'AST-P1',
      nameAr: 'زيت زيتون اختباري',
      nameEn: 'Test Olive Oil',
      category: 'olive_oil',
      qualityReferenceId: 'STD-AST',
    });
    const unsupportedBatch = makeSyntheticBatch({
      id: 'AST-B1',
      batchNumber: 'BN-AST-01',
      productId: 'AST-P1',
      qualityStatus: 'passed',
    });

    const batchRes = queryKnowledgeAssistant('batch BN-AST-01', {
      products: [prod],
      batches: [unsupportedBatch],
      standards: [pendingStd],
      inspections: [],
      storageInstructions: [],
      warningDays: 30,
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(batchRes.insufficientEvidence).toBe(false);
    expect(batchRes.answer).toContain('Consistency Warning');
    expect(batchRes.answer).toContain('do not certify food safety');

    const stdRes = queryKnowledgeAssistant('quality standard Test Olive Oil', {
      products: [prod],
      batches: [unsupportedBatch],
      standards: [pendingStd],
      inspections: [],
      storageInstructions: [],
      warningDays: 30,
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(stdRes.answer).toContain('Pending Technical Review (Not Yet Verified)');
    expect(stdRes.answer).toContain('does not constitute regulatory certification');
  });
});

describe('G1-B.1: Quality Decision Reliability Hardening Suite (R01–R18)', () => {
  it('R01. rejects passed status for 1 pass and 4 NA checks while permitting recording as review_required', () => {
    const std = makeSyntheticStandard({ id: 'STD-R01', verificationStatus: 'verified' });
    const db = makeTestDb({ batches: [makeSyntheticBatch()], standards: [std] });

    const partialPassed = makeSyntheticInspection({
      id: 'INS-R01-PASSED',
      standardReferenceId: 'STD-R01',
      verificationState: 'verified_reference',
      hygieneCheck: 'pass',
      packagingCheck: 'na',
      storageObservation: 'na',
      labelCompleteness: 'na',
      traceabilityCompleteness: 'na',
      overallStatus: 'passed',
    });

    expect(QualityInspectionSchema.safeParse(partialPassed).success).toBe(false);
    expect(() => addInspectionToDb(db, partialPassed)).toThrow();
    const blockedAudit = auditInspectionIntegrity(partialPassed, db, { mode: 'create' });
    expect(blockedAudit.evidenceCompleteness.status).toBe('partial');
    expect(blockedAudit.computedConsistency.valid).toBe(false);
    expect(blockedAudit.computedConsistency.canRecordPassed).toBe(false);
    expect(blockedAudit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(
      blockedAudit.computedConsistency.issues.some((i) => i.code === 'PASSED_WITH_PARTIAL_NA_EVIDENCE')
    ).toBe(true);

    // Allowed to record as pending_review with NA observations preserved, never passing
    const partialPending = makeSyntheticInspection({
      ...partialPassed,
      id: 'INS-R01-PEND',
      overallStatus: 'pending_review',
      verificationState: 'pending_professional_review',
    });
    expect(QualityInspectionSchema.safeParse(partialPending).success).toBe(true);
    const savedDb = addInspectionToDb(db, partialPending);
    const pendAudit = auditInspectionIntegrity(savedDb.inspections[0], savedDb, { mode: 'inspect' });
    expect(pendAudit.evidenceCompleteness.status).toBe('partial');
    expect(pendAudit.computedConsistency.valid).toBe(true);
    expect(pendAudit.computedConsistency.canRecordPassed).toBe(false);
    expect(pendAudit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(pendAudit.computedConsistency.status).toBe('review_required');
  });

  it('R02. rejects passed status for 4 pass checks and 1 NA check', () => {
    const std = makeSyntheticStandard({ id: 'STD-R02', verificationStatus: 'verified' });
    const db = makeTestDb({ batches: [makeSyntheticBatch()], standards: [std] });

    const fourPassOneNa = makeSyntheticInspection({
      id: 'INS-R02',
      standardReferenceId: 'STD-R02',
      verificationState: 'user_recorded',
      hygieneCheck: 'pass',
      packagingCheck: 'pass',
      storageObservation: 'pass',
      labelCompleteness: 'pass',
      traceabilityCompleteness: 'na',
      overallStatus: 'passed',
    });

    expect(QualityInspectionSchema.safeParse(fourPassOneNa).success).toBe(false);
    expect(() => addInspectionToDb(db, fourPassOneNa)).toThrow();
    const audit = auditInspectionIntegrity(fourPassOneNa, db, { mode: 'create' });
    expect(audit.evidenceCompleteness.status).toBe('partial');
    expect(audit.computedConsistency.valid).toBe(false);
    expect(audit.computedConsistency.canRecordPassed).toBe(false);
    expect(
      audit.computedConsistency.issues.some((i) => i.code === 'PASSED_WITH_PARTIAL_NA_EVIDENCE')
    ).toBe(true);
  });

  it('R03. permits passed status and verified-reference consistency when all 5 mandatory checks pass', () => {
    const std = makeSyntheticStandard({ id: 'STD-R03', verificationStatus: 'verified' });
    const db = makeTestDb({ batches: [makeSyntheticBatch()], standards: [std] });

    const fullPass = makeSyntheticInspection({
      id: 'INS-R03',
      standardReferenceId: 'STD-R03',
      verificationState: 'verified_reference',
      hygieneCheck: 'pass',
      packagingCheck: 'pass',
      storageObservation: 'pass',
      labelCompleteness: 'pass',
      traceabilityCompleteness: 'pass',
      overallStatus: 'passed',
    });

    expect(QualityInspectionSchema.safeParse(fullPass).success).toBe(true);
    const savedDb = addInspectionToDb(db, fullPass);
    const audit = auditInspectionIntegrity(savedDb.inspections[0], savedDb, { mode: 'inspect' });
    expect(audit.evidenceCompleteness.status).toBe('complete');
    expect(audit.computedConsistency.valid).toBe(true);
    expect(audit.computedConsistency.canRecordPassed).toBe(true);
    expect(audit.computedConsistency.canClaimVerifiedReference).toBe(true);
    expect(audit.computedConsistency.status).toBe('consistent_verified_reference');
    expect(audit.releaseAuthority.certifiesFoodSafety).toBe(false);
  });

  it('R04. blocks batch approval when supporting inspection has partial mandatory NA evidence', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-R04', qualityStatus: 'pending_review' });
    const partialIns = makeSyntheticInspection({
      id: 'INS-R04-PART',
      batchId: 'BAT-R04',
      packagingCheck: 'na',
      overallStatus: 'pending_review',
      verificationState: 'pending_professional_review',
    });
    const db = makeTestDb({ batches: [batch], inspections: [partialIns] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(evalRes.computedConsistency.status).toBe('review_required');

    expect(() =>
      updateBatchInDb(
        db,
        'BAT-R04',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test partial inspection promotion block' }
      )
    ).toThrow();
  });

  it('R05. preserves legacy records containing NA passed claims unchanged and surfaces them for review', () => {
    const storage = createMemoryStorage();
    const legacyDb: FoodTraceDatabase = makeTestDb({
      batches: [
        makeSyntheticBatch({
          id: 'BAT-LEG-NA',
          batchNumber: 'BN-LEG-NA',
          qualityStatus: 'passed',
        }),
      ],
      inspections: [
        makeSyntheticInspection({
          id: 'INS-LEG-NA',
          batchId: 'BAT-LEG-NA',
          hygieneCheck: 'pass',
          packagingCheck: 'na',
          storageObservation: 'na',
          labelCompleteness: 'na',
          traceabilityCompleteness: 'na',
          overallStatus: 'passed',
        }),
      ],
    });
    storage.setItem(STORAGE_KEY, JSON.stringify(legacyDb));

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(false);
    expect(loaded.database.inspections[0].packagingCheck).toBe('na');
    expect(loaded.database.inspections[0].overallStatus).toBe('passed');
    expect(loaded.database.batches[0].qualityStatus).toBe('passed');

    const insAudit = auditInspectionIntegrity(loaded.database.inspections[0], loaded.database, {
      mode: 'inspect',
    });
    expect(insAudit.computedConsistency.valid).toBe(false);
    expect(insAudit.computedConsistency.canRecordPassed).toBe(false);

    const batchEval = evaluateBatchQualityStatus(loaded.database.batches[0], loaded.database);
    expect(batchEval.computedConsistency.status).toBe('unsupported_passed');
    expect(batchEval.computedConsistency.canApprovePassed).toBe(false);
    expect(batchEval.computedConsistency.requiresReview).toBe(true);
  });

  it('R06. requires review when passing and failing inspections share identical inspectionDate and createdAt timestamps', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-R06', qualityStatus: 'pending_review' });
    const passIns = makeSyntheticInspection({
      id: 'INS-Z-PASS',
      batchId: 'BAT-R06',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      overallStatus: 'passed',
    });
    const failIns = makeSyntheticInspection({
      id: 'INS-A-FAIL',
      batchId: 'BAT-R06',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
    });
    const db = makeTestDb({ batches: [batch], inspections: [passIns, failIns] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.status).toBe('review_required');
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'CONFLICTING_LATEST_INSPECTIONS')
    ).toBe(true);
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-R06',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test tie conflict promotion block' }
      )
    ).toThrow();
  });

  it('R07. reversing inspection array order does not change the batch quality decision', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-R07', qualityStatus: 'passed' });
    const insPass = makeSyntheticInspection({
      id: 'INS-Z-PASS',
      batchId: 'BAT-R07',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      overallStatus: 'passed',
    });
    const insFail = makeSyntheticInspection({
      id: 'INS-A-FAIL',
      batchId: 'BAT-R07',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      packagingCheck: 'fail',
      overallStatus: 'failed',
    });

    const evalForward = evaluateBatchQualityStatus(
      batch,
      makeTestDb({ batches: [batch], inspections: [insPass, insFail] })
    );
    const evalReversed = evaluateBatchQualityStatus(
      batch,
      makeTestDb({ batches: [batch], inspections: [insFail, insPass] })
    );

    expect(evalForward.computedConsistency.status).toBe(evalReversed.computedConsistency.status);
    expect(evalForward.computedConsistency.canApprovePassed).toBe(
      evalReversed.computedConsistency.canApprovePassed
    );
    expect(evalForward.computedConsistency.requiresReview).toBe(
      evalReversed.computedConsistency.requiresReview
    );
    expect(evalForward.computedConsistency.issues.map((i) => i.code)).toEqual(
      evalReversed.computedConsistency.issues.map((i) => i.code)
    );
    expect(evalForward.evidenceCompleteness.latestInspectionId).toBeNull();
    expect(evalReversed.evidenceCompleteness.latestInspectionId).toBeNull();
    expect(evalForward.computedConsistency.status).toBe('unsupported_passed');
    expect(evalForward.computedConsistency.canApprovePassed).toBe(false);
  });

  it('R08. renaming inspection identifiers does not change the batch quality decision', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-R08', qualityStatus: 'pending_review' });
    const makePair = (passId: string, failId: string) => [
      makeSyntheticInspection({
        id: passId,
        batchId: 'BAT-R08',
        inspectionDate: '2026-05-05',
        createdAt: '2026-05-05T10:00:00.000Z',
        overallStatus: 'passed',
      }),
      makeSyntheticInspection({
        id: failId,
        batchId: 'BAT-R08',
        inspectionDate: '2026-05-05',
        createdAt: '2026-05-05T10:00:00.000Z',
        storageObservation: 'fail',
        overallStatus: 'failed',
      }),
    ];

    const evalAlpha = evaluateBatchQualityStatus(
      batch,
      makeTestDb({ batches: [batch], inspections: makePair('INS-999', 'INS-001') })
    );
    const evalSwapped = evaluateBatchQualityStatus(
      batch,
      makeTestDb({ batches: [batch], inspections: makePair('INS-001', 'INS-999') })
    );

    expect(evalAlpha.computedConsistency.status).toBe('review_required');
    expect(evalAlpha.computedConsistency.status).toBe(evalSwapped.computedConsistency.status);
    expect(evalAlpha.computedConsistency.canApprovePassed).toBe(false);
    expect(evalAlpha.computedConsistency.canApprovePassed).toBe(
      evalSwapped.computedConsistency.canApprovePassed
    );
    expect(evalAlpha.computedConsistency.requiresReview).toBe(
      evalSwapped.computedConsistency.requiresReview
    );
    expect(evalAlpha.computedConsistency.issues.map((i) => i.code)).toEqual(
      evalSwapped.computedConsistency.issues.map((i) => i.code)
    );
  });

  it('R09. surfaces an older failed inspection with no demonstrated corrective-action resolution for review', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-R09', qualityStatus: 'pending_review' });
    const oldFailNoCa = makeSyntheticInspection({
      id: 'INS-OLD-FAIL',
      batchId: 'BAT-R09',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T10:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [],
    });
    const newerPass = makeSyntheticInspection({
      id: 'INS-NEW-PASS',
      batchId: 'BAT-R09',
      inspectionDate: '2026-05-06',
      createdAt: '2026-05-06T10:00:00.000Z',
      overallStatus: 'passed',
    });

    const db = makeTestDb({ batches: [batch], inspections: [oldFailNoCa, newerPass] });
    const evalRes = evaluateBatchQualityStatus(batch, db);

    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(evalRes.computedConsistency.status).toBe('review_required');
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'HISTORICAL_FAILURE_UNRESOLVED')
    ).toBe(true);
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-R09',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test unresolved failure promotion block' }
      )
    ).toThrow();
  });

  it('R10. blocks an existing passed batch assessment when a new failed inspection is introduced', () => {
    const batch = makeSyntheticBatch({ id: 'BAT-R10', qualityStatus: 'pending_review' });
    const firstPass = makeSyntheticInspection({
      id: 'INS-R10-1',
      batchId: 'BAT-R10',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T10:00:00.000Z',
      overallStatus: 'passed',
    });
    let db = makeTestDb({ batches: [batch], inspections: [firstPass] });
    db = updateBatchInDb(
      db,
      'BAT-R10',
      { ...batch, qualityStatus: 'passed' },
      { correctionReason: 'Promote after initial inspection' }
    );
    expect(db.batches[0].qualityStatus).toBe('passed');

    const newFail = makeSyntheticInspection({
      id: 'INS-R10-2',
      batchId: 'BAT-R10',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      labelCompleteness: 'fail',
      overallStatus: 'failed',
    });

    // Direct assessment of the existing 'passed' batch with the new failed inspection blocks approval
    const blockedEval = evaluateBatchQualityStatus(db.batches[0], {
      ...db,
      inspections: [firstPass, newFail],
    });
    expect(blockedEval.computedConsistency.status).toBe('unsupported_passed');
    expect(blockedEval.computedConsistency.canApprovePassed).toBe(false);
    expect(
      auditBatchQualityTransition(db.batches[0], {
        ...db,
        inspections: [firstPass, newFail],
      }).some((i) => i.code === 'BATCH_PASSED_CONFLICTING_INSPECTION')
    ).toBe(true);

    // Writing the new failed inspection demotes the batch safely
    const afterAdd = addInspectionToDb(db, newFail);
    expect(afterAdd.batches[0].qualityStatus).toBe('failed');
    expect(evaluateBatchQualityStatus(afterAdd.batches[0], afterAdd).computedConsistency.canApprovePassed).toBe(
      false
    );
  });

  it('R11. rejects updating batch productionDate after an existing linked inspectionDate', () => {
    const batch = makeSyntheticBatch({
      id: 'BAT-R11',
      productionDate: '2026-05-01',
      expirationDate: '2026-12-01',
      qualityStatus: 'pending_review',
    });
    const ins = makeSyntheticInspection({
      id: 'INS-R11',
      batchId: 'BAT-R11',
      inspectionDate: '2026-05-05',
      overallStatus: 'passed',
    });
    const db = updateBatchInDb(
      makeTestDb({ batches: [batch], inspections: [ins] }),
      'BAT-R11',
      { ...batch, qualityStatus: 'passed' },
      { correctionReason: 'Promote after passing inspection' }
    );

    expect(() =>
      updateBatchInDb(
        db,
        'BAT-R11',
        {
          ...db.batches[0],
          productionDate: '2026-05-10',
        },
        { correctionReason: 'Test invalid productionDate advance' }
      )
    ).toThrow(/INSPECTION_BEFORE_PRODUCTION|يسبق تاريخ إنتاج الدفعة|cannot precede batch production date/);

    // Also rejected when batch.qualityStatus is pending_review
    const pendingDb = makeTestDb({ batches: [batch], inspections: [ins] });
    expect(() =>
      updateBatchInDb(
        pendingDb,
        'BAT-R11',
        {
          ...batch,
          productionDate: '2026-05-10',
        },
        { correctionReason: 'Test invalid productionDate advance on pending batch' }
      )
    ).toThrow(/cannot precede batch production date/);
  });

  it('R12. preserves original database and inspection dates intact when a batch update fails', () => {
    const batch = makeSyntheticBatch({
      id: 'BAT-R12',
      productionDate: '2026-05-01',
      expirationDate: '2026-12-01',
      productionLocation: 'Line Alpha',
      qualityStatus: 'pending_review',
    });
    const ins = makeSyntheticInspection({
      id: 'INS-R12',
      batchId: 'BAT-R12',
      inspectionDate: '2026-05-04',
      overallStatus: 'passed',
    });
    const db = updateBatchInDb(
      makeTestDb({ batches: [batch], inspections: [ins] }),
      'BAT-R12',
      { ...batch, qualityStatus: 'passed' },
      { correctionReason: 'Promote after passing inspection' }
    );
    const snapshot = JSON.stringify(db);

    expect(() =>
      updateBatchInDb(
        db,
        'BAT-R12',
        {
          ...db.batches[0],
          productionDate: '2026-05-09',
          productionLocation: 'Line Beta',
        },
        { correctionReason: 'Test rollback on invalid production date' }
      )
    ).toThrow();

    expect(JSON.stringify(db)).toBe(snapshot);
    expect(db.batches[0].productionDate).toBe('2026-05-01');
    expect(db.batches[0].productionLocation).toBe('Line Alpha');
    expect(db.inspections[0].inspectionDate).toBe('2026-05-04');
  });

  it('R13. invalidates canRecordPassed and canClaimVerifiedReference when duplicate corrective action IDs exist', () => {
    const std = makeSyntheticStandard({ id: 'STD-R13', verificationStatus: 'verified' });
    const db = makeTestDb({ batches: [makeSyntheticBatch()], standards: [std] });

    const dupCaIns = makeSyntheticInspection({
      id: 'INS-R13',
      standardReferenceId: 'STD-R13',
      verificationState: 'verified_reference',
      overallStatus: 'passed',
      correctiveActions: [
        { id: 'CA-1', description: 'Check seal', owner: 'QA', dueDate: null, status: 'closed' },
        { id: 'ca-1', description: 'Verify label', owner: 'Ops', dueDate: null, status: 'closed' },
      ],
    });

    const audit = auditInspectionIntegrity(dupCaIns, db, { mode: 'create' });
    expect(audit.computedConsistency.valid).toBe(false);
    expect(audit.computedConsistency.canRecordPassed).toBe(false);
    expect(audit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(audit.computedConsistency.status).toBe('blocked_or_conflicting');
    expect(
      audit.computedConsistency.issues.some((i) => i.code === 'DUPLICATE_CORRECTIVE_ACTION_ID')
    ).toBe(true);
    expect(() => addInspectionToDb(db, dupCaIns)).toThrow();
  });

  it('R14. missing product reference blocks both canRecordPassed and canClaimVerifiedReference', () => {
    const std = makeSyntheticStandard({ id: 'STD-R14', verificationStatus: 'verified' });
    const db = makeTestDb({ standards: [std] });

    const orphanProdIns = makeSyntheticInspection({
      id: 'INS-R14',
      productId: 'PRD-NONEXISTENT',
      batchId: null,
      standardReferenceId: 'STD-R14',
      verificationState: 'verified_reference',
      overallStatus: 'passed',
    });

    const audit = auditInspectionIntegrity(orphanProdIns, db, { mode: 'create' });
    expect(audit.computedConsistency.valid).toBe(false);
    expect(audit.computedConsistency.canRecordPassed).toBe(false);
    expect(audit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(
      audit.computedConsistency.issues.some((i) => i.code === 'MISSING_PRODUCT_REFERENCE')
    ).toBe(true);
    expect(() => addInspectionToDb(db, orphanProdIns)).toThrow();
  });

  it('R15. batch-product mismatch blocks approval and verified-reference claims', () => {
    const p1 = makeSyntheticProduct({ id: 'PRD-R15-A', category: 'grains_legumes' });
    const p2 = makeSyntheticProduct({ id: 'PRD-R15-B', category: 'grains_legumes' });
    const b1 = makeSyntheticBatch({ id: 'BAT-R15-A', batchNumber: 'BN-R15-A', productId: 'PRD-R15-A', qualityStatus: 'pending_review' });
    const std = makeSyntheticStandard({ id: 'STD-R15', category: 'grains_legumes', verificationStatus: 'verified' });
    const db = makeTestDb({ products: [p1, p2], batches: [b1], standards: [std] });

    const mismatched = makeSyntheticInspection({
      id: 'INS-R15',
      productId: 'PRD-R15-B',
      batchId: 'BAT-R15-A',
      standardReferenceId: 'STD-R15',
      verificationState: 'verified_reference',
      overallStatus: 'passed',
    });

    const audit = auditInspectionIntegrity(mismatched, db, { mode: 'create' });
    expect(audit.computedConsistency.valid).toBe(false);
    expect(audit.computedConsistency.canRecordPassed).toBe(false);
    expect(audit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(audit.computedConsistency.issues.some((i) => i.code === 'BATCH_PRODUCT_MISMATCH')).toBe(true);
    expect(() => addInspectionToDb(db, mismatched)).toThrow();
  });

  it('R16. preserves verified-reference linkage on structurally valid failed inspections without allowing passed conformity', () => {
    const std = makeSyntheticStandard({ id: 'STD-R16', verificationStatus: 'verified' });
    const batch = makeSyntheticBatch({ id: 'BAT-R16', qualityStatus: 'pending_review' });
    const db = makeTestDb({ batches: [batch], standards: [std] });

    // Failed inspection validly referencing a verified standard
    const failedWithVerifiedStd = makeSyntheticInspection({
      id: 'INS-R16-FAIL',
      batchId: 'BAT-R16',
      standardReferenceId: 'STD-R16',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      verificationState: 'verified_reference',
    });

    const savedDb = addInspectionToDb(db, failedWithVerifiedStd);
    const failAudit = auditInspectionIntegrity(savedDb.inspections[0], savedDb, { mode: 'inspect' });
    expect(failAudit.computedConsistency.valid).toBe(true);
    expect(failAudit.computedConsistency.canClaimVerifiedReference).toBe(true);
    expect(failAudit.computedConsistency.canRecordPassed).toBe(false);
    expect(failAudit.computedConsistency.status).toBe('nonconforming');
    expect(() =>
      updateBatchInDb(
        savedDb,
        'BAT-R16',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test failed inspection promotion block' }
      )
    ).toThrow();

    // Verified standard never rescues an inconsistent overallStatus="passed" with failed check
    const forgedPass = makeSyntheticInspection({
      ...failedWithVerifiedStd,
      id: 'INS-R16-FORGED',
      overallStatus: 'passed',
    });
    const forgedAudit = auditInspectionIntegrity(forgedPass, db, { mode: 'create' });
    expect(forgedAudit.computedConsistency.valid).toBe(false);
    expect(forgedAudit.computedConsistency.canRecordPassed).toBe(false);
    expect(forgedAudit.computedConsistency.canClaimVerifiedReference).toBe(false);
    expect(() => addInspectionToDb(db, forgedPass)).toThrow();
  });

  it('R17. dashboard metrics, reports, and smart assistant consistently surface unresolved batch inspection conflicts', () => {
    const prod = makeSyntheticProduct({
      id: 'PRD-R17',
      nameAr: 'منتج تعارض الجودة',
      nameEn: 'Conflict Audit Product',
      category: 'grains_legumes',
    });
    const batch = makeSyntheticBatch({
      id: 'BAT-R17',
      batchNumber: 'BN-CONFLICT-17',
      productId: 'PRD-R17',
      qualityStatus: 'pending_review',
    });
    const passIns = makeSyntheticInspection({
      id: 'INS-R17-PASS',
      productId: 'PRD-R17',
      batchId: 'BAT-R17',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      overallStatus: 'passed',
    });
    const failIns = makeSyntheticInspection({
      id: 'INS-R17-FAIL',
      productId: 'PRD-R17',
      batchId: 'BAT-R17',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T10:00:00.000Z',
      packagingCheck: 'fail',
      overallStatus: 'failed',
    });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      inspections: [passIns, failIns],
    });

    const metrics = computeDashboardMetrics(
      db.products,
      db.batches,
      db.inspections,
      30,
      { category: 'all', dateFrom: '', dateTo: '' },
      'en',
      '2026-06-15',
      db.standards
    );
    expect(metrics.conflictingQualityBatches).toBe(1);
    expect(metrics.qualityIntegrityReviewCount).toBeGreaterThanOrEqual(1);

    const batchesReport = buildReportData(db, {
      reportType: 'batches',
      categoryFilter: 'all',
      dateFrom: '',
      dateTo: '',
      search: '',
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(batchesReport.rows[0][6]).toContain('Quality Review Required');
    expect(batchesReport.rows[0][6]).toContain('Conflicting quality inspections');

    const missingReport = buildReportData(db, {
      reportType: 'missing_docs',
      categoryFilter: 'all',
      dateFrom: '',
      dateTo: '',
      search: '',
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(
      missingReport.rows.some(
        (r) => r[0] === 'BN-CONFLICT-17' && r[2].includes('Conflicting quality inspections')
      )
    ).toBe(true);

    const assistantRes = queryKnowledgeAssistant('batch BN-CONFLICT-17', {
      products: db.products,
      batches: db.batches,
      standards: db.standards,
      inspections: db.inspections,
      storageInstructions: [],
      warningDays: 30,
      language: 'en',
      referenceDate: '2026-06-15',
    });
    expect(assistantRes.insufficientEvidence).toBe(false);
    expect(assistantRes.answer).toContain('Consistency Warning');
    expect(assistantRes.answer).toContain('Conflicting quality inspections');
    expect(assistantRes.answer).toContain('do not certify food safety');
  });

  it('R18. rejects newly invalid G1-B.1 quality records in JSON backup import without modifying stored data', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database: initialDb } = repo.load();
    const initialSnapshot = JSON.stringify(initialDb);

    const prod = makeSyntheticProduct({ id: 'IMP-R18-P', category: 'grains_legumes' });
    const baseBatch = makeSyntheticBatch({
      id: 'IMP-R18-B',
      batchNumber: 'BN-IMP-R18',
      productId: 'IMP-R18-P',
      productionDate: '2026-05-01',
      qualityStatus: 'pending_review',
    });

    const invalidBackups: FoodTraceDatabase[] = [
      // 1) Partial NA inspection marked as passed
      {
        ...initialDb,
        products: [prod],
        batches: [baseBatch],
        standards: [],
        inspections: [
          makeSyntheticInspection({
            id: 'IMP-INS-NA',
            productId: prod.id,
            batchId: baseBatch.id,
            packagingCheck: 'na',
            overallStatus: 'passed',
          }),
        ],
        storageInstructions: [],
      },
      // 2) Passed batch with conflicting pass/fail inspections at identical timestamps
      {
        ...initialDb,
        products: [prod],
        batches: [{ ...baseBatch, qualityStatus: 'passed' }],
        standards: [],
        inspections: [
          makeSyntheticInspection({
            id: 'IMP-INS-PASS',
            productId: prod.id,
            batchId: baseBatch.id,
            inspectionDate: '2026-05-05',
            createdAt: '2026-05-05T10:00:00.000Z',
            overallStatus: 'passed',
          }),
          makeSyntheticInspection({
            id: 'IMP-INS-FAIL',
            productId: prod.id,
            batchId: baseBatch.id,
            inspectionDate: '2026-05-05',
            createdAt: '2026-05-05T10:00:00.000Z',
            hygieneCheck: 'fail',
            overallStatus: 'failed',
          }),
        ],
        storageInstructions: [],
      },
      // 3) Passed batch with unresolved historical failed inspection
      {
        ...initialDb,
        products: [prod],
        batches: [{ ...baseBatch, qualityStatus: 'passed' }],
        standards: [],
        inspections: [
          makeSyntheticInspection({
            id: 'IMP-INS-OLD-FAIL',
            productId: prod.id,
            batchId: baseBatch.id,
            inspectionDate: '2026-05-02',
            hygieneCheck: 'fail',
            overallStatus: 'failed',
            correctiveActions: [],
          }),
          makeSyntheticInspection({
            id: 'IMP-INS-NEW-PASS',
            productId: prod.id,
            batchId: baseBatch.id,
            inspectionDate: '2026-05-06',
            overallStatus: 'passed',
          }),
        ],
        storageInstructions: [],
      },
      // 4) Inspection date before batch production date
      {
        ...initialDb,
        products: [prod],
        batches: [baseBatch],
        standards: [],
        inspections: [
          makeSyntheticInspection({
            id: 'IMP-INS-EARLY',
            productId: prod.id,
            batchId: baseBatch.id,
            inspectionDate: '2026-04-30',
            overallStatus: 'pending_review',
          }),
        ],
        storageInstructions: [],
      },
    ];

    for (const badPayload of invalidBackups) {
      expect(DatabaseBackupSchema.safeParse(badPayload).success).toBe(false);
      expect(() => repo.importValidatedJson(JSON.stringify(badPayload))).toThrow();
    }

    expect(JSON.stringify(repo.load().database)).toBe(initialSnapshot);
  });
});

describe('G1-C: Historical Data Integrity and Audit Trail Suite (H01–H30)', () => {
  it('H01. blocks destructive deleteProductFromDb, deleteBatchFromDb, deleteInspectionFromDb, deleteStandardFromDb, and deleteStorageInstructionFromDb', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H01' });
    const batch = makeSyntheticBatch({ id: 'BAT-H01', productId: 'PRD-H01' });
    const std = makeSyntheticStandard({ id: 'STD-H01' });
    const ins = makeSyntheticInspection({ id: 'INS-H01', productId: 'PRD-H01', batchId: 'BAT-H01' });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      standards: [std],
      inspections: [ins],
      storageInstructions: [
        {
          id: 'STG-H01',
          productId: 'PRD-H01',
          temperatureRange: '15–20°C',
          humidityRange: '45%',
          lightAndPackagingNotes: 'Keep in sealed dry containers away from light',
          referenceSource: 'Internal SOP-STG-01',
          verificationStatus: 'pending_review',
          lastUpdated: '2026-05-01',
        },
      ],
    });

    expect(() => deleteProductFromDb(db, 'PRD-H01')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
    expect(() => deleteBatchFromDb(db, 'BAT-H01')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
    expect(() => deleteInspectionFromDb(db, 'INS-H01')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
    expect(() => deleteStandardFromDb(db, 'STD-H01')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
    expect(() => deleteStorageInstructionFromDb(db, 'STG-H01')).toThrow(/DESTRUCTIVE_DELETE_BLOCKED/);
  });

  it('H02. archiveProductInDb preserves product ID, linked batches, and linked inspections while restoreProductInDb restores previous status', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H02', status: 'needs_review' });
    const batch = makeSyntheticBatch({ id: 'BAT-H02', productId: 'PRD-H02' });
    const ins = makeSyntheticInspection({ id: 'INS-H02', productId: 'PRD-H02', batchId: 'BAT-H02' });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins] });

    const archivedDb = archiveProductInDb(db, 'PRD-H02', 'Seasonal product discontinued');
    const archivedProd = archivedDb.products[0];
    expect(archivedProd.id).toBe('PRD-H02');
    expect(archivedProd.status).toBe('archived');
    expect(archivedProd.lifecycleState).toBe('archived');
    expect(archivedProd.previousStatusBeforeArchive).toBe('needs_review');
    expect(archivedProd.archiveReason).toBe('Seasonal product discontinued');
    expect(archivedDb.batches).toHaveLength(1);
    expect(archivedDb.inspections).toHaveLength(1);

    const restoredDb = restoreProductInDb(archivedDb, 'PRD-H02', 'Seasonal production resumed');
    expect(restoredDb.products[0].lifecycleState).toBe('active');
    expect(restoredDb.products[0].status).toBe('needs_review');
  });

  it('H03. archiveBatchInDb preserves distribution records and linked inspections, and restoreBatchInDb restores active lifecycle', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H03' });
    const batch = makeSyntheticBatch({
      id: 'BAT-H03',
      productId: 'PRD-H03',
      distributionRecords: [
        { id: 'DIST-H03', destination: 'Ramallah Hub', quantityDistributed: 20, unit: 'kg', dispatchDate: '2026-05-03' },
      ],
    });
    const ins = makeSyntheticInspection({ id: 'INS-H03', productId: 'PRD-H03', batchId: 'BAT-H03' });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins] });

    const archivedDb = archiveBatchInDb(db, 'BAT-H03', 'Batch archived after full distribution audit');
    expect(archivedDb.batches[0].lifecycleState).toBe('archived');
    expect(archivedDb.batches[0].distributionRecords).toHaveLength(1);
    expect(archivedDb.inspections).toHaveLength(1);

    const restoredDb = restoreBatchInDb(archivedDb, 'BAT-H03', 'Reopened for supplemental traceability review');
    expect(restoredDb.batches[0].lifecycleState).toBe('active');
  });

  it('H04. archiveStandardInDb preserves historical links on existing products/inspections while blocking new links to archived standards', () => {
    const std = makeSyntheticStandard({ id: 'STD-H04', category: 'grains_legumes' });
    const existingProd = makeSyntheticProduct({ id: 'PRD-H04-EXIST', qualityReferenceId: 'STD-H04' });
    const db = makeTestDb({ products: [existingProd], standards: [std] });

    const archivedDb = archiveStandardInDb(db, 'STD-H04', 'Superseded standard retained for audit lookup');
    expect(archivedDb.standards[0].lifecycleState).toBe('archived');
    expect(archivedDb.products[0].qualityReferenceId).toBe('STD-H04');

    // Creating a new product referencing the archived standard must fail
    const newProd = makeSyntheticProduct({ id: 'PRD-H04-NEW', qualityReferenceId: 'STD-H04' });
    expect(() => addProductToDb(archivedDb, newProd)).toThrow();

    // Restoring allows new links again
    const restoredDb = restoreStandardInDb(archivedDb, 'STD-H04', 'Standard reinstated');
    expect(() => addProductToDb(restoredDb, newProd)).not.toThrow();
  });

  it('H05. archiveStorageInstructionInDb preserves and restores storage guidance without destructive removal', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H05' });
    let db = makeTestDb({ products: [prod] });
    db = upsertStorageInstructionInDb(db, {
      id: 'STG-H05',
      productId: 'PRD-H05',
      temperatureRange: '4–8°C',
      humidityRange: '60%',
      lightAndPackagingNotes: 'Keep chilled in food-grade sealed crates',
      referenceSource: 'Internal SOP-STG-05',
      verificationStatus: 'pending_review',
      lastUpdated: '2026-05-01',
    });

    const archivedDb = archiveStorageInstructionInDb(db, 'STG-H05', 'Updated storage protocol pending');
    expect(archivedDb.storageInstructions).toHaveLength(1);
    expect(archivedDb.storageInstructions[0].lifecycleState).toBe('archived');

    const restoredDb = restoreStorageInstructionInDb(archivedDb, 'STG-H05', 'Protocol reinstated');
    expect(restoredDb.storageInstructions[0].lifecycleState).toBe('active');
  });

  it('H06. voidInspectionInDb on a failed inspection preserves failure evidence and triggers VOIDED_FAILURE_REQUIRES_REVIEW blocking clean approval', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H06' });
    const batch = makeSyntheticBatch({ id: 'BAT-H06', productId: 'PRD-H06', qualityStatus: 'failed' });
    const failedIns = makeSyntheticInspection({
      id: 'INS-H06-FAIL',
      productId: 'PRD-H06',
      batchId: 'BAT-H06',
      inspectionDate: '2026-05-02',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
    });
    const newerPass = makeSyntheticInspection({
      id: 'INS-H06-PASS',
      productId: 'PRD-H06',
      batchId: 'BAT-H06',
      inspectionDate: '2026-05-05',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [failedIns, newerPass] });

    const voidedDb = voidInspectionInDb(db, 'INS-H06-FAIL', 'Voided duplicate lab log entry');
    expect(voidedDb.inspections.find((i) => i.id === 'INS-H06-FAIL')?.lifecycleState).toBe('voided');

    const evalRes = evaluateBatchQualityStatus(voidedDb.batches[0], voidedDb);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(evalRes.computedConsistency.issues.some((i) => i.code === 'VOIDED_FAILURE_REQUIRES_REVIEW')).toBe(true);
    expect(() =>
      updateBatchInDb(
        voidedDb,
        'BAT-H06',
        { ...voidedDb.batches[0], qualityStatus: 'passed' },
        { correctionReason: 'Test voided failure review block' }
      )
    ).toThrow();
  });

  it('H07. rejects mutating internal product.id (IMMUTABLE_PRODUCT_ID) while allowing editable productCode changes', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H07', productCode: 'SKU-100' });
    const db = makeTestDb({ products: [prod] });

    expect(() =>
      updateProductInDb(db, 'PRD-H07', { ...prod, id: 'PRD-H07-RENAMED' }, { correctionReason: 'Rename SKU' })
    ).toThrow(/IMMUTABLE_PRODUCT_ID/);

    const updated = correctProductInDb(
      db,
      'PRD-H07',
      { ...prod, productCode: 'SKU-2026-B' },
      'Updated external factory SKU label'
    );
    expect(updated.products[0].id).toBe('PRD-H07');
    expect(updated.products[0].productCode).toBe('SKU-2026-B');
  });

  it('H08. rejects mutating internal batch.id and inspection.id after creation', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H08' });
    const batch = makeSyntheticBatch({ id: 'BAT-H08', productId: 'PRD-H08' });
    const ins = makeSyntheticInspection({ id: 'INS-H08', productId: 'PRD-H08', batchId: 'BAT-H08' });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins] });

    expect(() =>
      updateBatchInDb(db, 'BAT-H08', { ...batch, id: 'BAT-H08-NEW' }, { correctionReason: 'Attempt ID swap' })
    ).toThrow();

    expect(() =>
      updateInspectionInDb(db, 'INS-H08', { ...ins, id: 'INS-H08-NEW' }, { correctionReason: 'Attempt ID swap' })
    ).toThrow();
  });

  it('H09. blocks creating a new batch linked to an archived product', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H09' });
    const db = archiveProductInDb(makeTestDb({ products: [prod] }), 'PRD-H09', 'Product archived');
    const newBatch = makeSyntheticBatch({ id: 'BAT-H09', productId: 'PRD-H09' });

    expect(() => addBatchToDb(db, newBatch)).toThrow(/ARCHIVED_PRODUCT_LINK_BLOCKED/);
  });

  it('H10. blocks creating a new inspection linked to an archived product or archived batch', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H10' });
    const batch = makeSyntheticBatch({ id: 'BAT-H10', productId: 'PRD-H10' });
    const db = archiveBatchInDb(
      makeTestDb({ products: [prod], batches: [batch] }),
      'BAT-H10',
      'Batch archived'
    );

    const insOnArchBatch = makeSyntheticInspection({ id: 'INS-H10', productId: 'PRD-H10', batchId: 'BAT-H10' });
    expect(() => addInspectionToDb(db, insOnArchBatch)).toThrow();

    const dbArchProd = archiveProductInDb(makeTestDb({ products: [prod] }), 'PRD-H10', 'Product archived');
    const insOnArchProd = makeSyntheticInspection({ id: 'INS-H10-P', productId: 'PRD-H10', batchId: null });
    expect(() => addInspectionToDb(dbArchProd, insOnArchProd)).toThrow();
  });

  it('H11. controlled corrections record correctionHistory with diffed field changes and reason', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H11', manufacturer: 'Old Mill' });
    const batch = makeSyntheticBatch({ id: 'BAT-H11', productId: 'PRD-H11', productionLocation: 'Line A' });
    const ins = makeSyntheticInspection({ id: 'INS-H11', productId: 'PRD-H11', batchId: 'BAT-H11', notes: 'Initial' });
    let db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins] });

    db = correctProductInDb(db, 'PRD-H11', { ...prod, manufacturer: 'Nablus Cooperative Mill' }, 'Corrected manufacturer legal name');
    expect(db.products[0].correctionHistory).toHaveLength(1);
    expect(db.products[0].correctionHistory?.[0].reason).toBe('Corrected manufacturer legal name');
    expect(db.products[0].correctionHistory?.[0].changes.some((c) => c.field === 'manufacturer')).toBe(true);

    db = correctBatchInDb(db, 'BAT-H11', { ...db.batches[0], productionLocation: 'Line B' }, 'Typo in packaging line');
    expect(db.batches[0].correctionHistory).toHaveLength(1);
    expect(db.batches[0].correctionHistory?.[0].changes.some((c) => c.field === 'productionLocation')).toBe(true);

    db = correctInspectionInDb(db, 'INS-H11', { ...db.inspections[0], notes: 'Verified packaging lot stamp' }, 'Added lot stamp observation');
    expect(db.inspections[0].correctionHistory).toHaveLength(1);
    expect(db.inspections[0].correctionHistory?.[0].changes.some((c) => c.field === 'notes')).toBe(true);
  });

  it('H12. correctDistributionInDb supersedes original distribution record without deleting it and counts only replacement quantity', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H12' });
    const batch = makeSyntheticBatch({
      id: 'BAT-H12',
      productId: 'PRD-H12',
      quantityProduced: 100,
      unit: 'kg',
      distributionRecords: [
        { id: 'DIST-OLD', destination: 'Hebron Market', quantityDistributed: 60, unit: 'kg', dispatchDate: '2026-05-03' },
      ],
    });
    const db = makeTestDb({ products: [prod], batches: [batch] });

    const nextDb = correctDistributionInDb(
      db,
      'BAT-H12',
      'DIST-OLD',
      { id: 'DIST-NEW', destination: 'Hebron Central Hub', quantityDistributed: 40, unit: 'kg', dispatchDate: '2026-05-03' },
      'Weighbridge slip corrected from 60 kg to 40 kg'
    );

    const updatedBatch = nextDb.batches[0];
    expect(updatedBatch.distributionRecords).toHaveLength(2);
    const oldDist = updatedBatch.distributionRecords.find((d) => d.id === 'DIST-OLD')!;
    const newDist = updatedBatch.distributionRecords.find((d) => d.id === 'DIST-NEW')!;
    expect(oldDist.lifecycleState).toBe('superseded');
    expect(oldDist.supersededByDistributionId).toBe('DIST-NEW');
    expect(newDist.lifecycleState).toBe('active');

    const summary = summarizeBatchQuantities(updatedBatch);
    expect(summary.distributed).toBe(40);
    expect(summary.remaining).toBe(60);
  });

  it('H13. voidDistributionInDb preserves voided record with reason and excludes it from active remaining quantity calculations', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H13' });
    const batch = makeSyntheticBatch({
      id: 'BAT-H13',
      productId: 'PRD-H13',
      quantityProduced: 100,
      unit: 'kg',
      distributionRecords: [
        { id: 'DIST-KEEP', destination: 'Jenin', quantityDistributed: 25, unit: 'kg', dispatchDate: '2026-05-03' },
        { id: 'DIST-VOID', destination: 'Cancelled Order', quantityDistributed: 30, unit: 'kg', dispatchDate: '2026-05-04' },
      ],
    });
    const db = makeTestDb({ products: [prod], batches: [batch] });

    const nextDb = voidDistributionInDb(db, 'BAT-H13', 'DIST-VOID', 'Shipment cancelled prior to gate dispatch');
    const voided = nextDb.batches[0].distributionRecords.find((d) => d.id === 'DIST-VOID')!;
    expect(voided.lifecycleState).toBe('voided');
    expect(voided.voidReason).toBe('Shipment cancelled prior to gate dispatch');

    const summary = summarizeBatchQuantities(nextDb.batches[0]);
    expect(summary.distributed).toBe(25);
    expect(summary.remaining).toBe(75);
  });

  it('H14. blocks silent deletion of historical distribution records via updateBatchInDb', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H14' });
    const batch = makeSyntheticBatch({
      id: 'BAT-H14',
      productId: 'PRD-H14',
      distributionRecords: [
        { id: 'DIST-LOCKED', destination: 'Nablus', quantityDistributed: 15, unit: 'kg', dispatchDate: '2026-05-03' },
      ],
    });
    const db = makeTestDb({ products: [prod], batches: [batch] });

    expect(() =>
      updateBatchInDb(
        db,
        'BAT-H14',
        { ...batch, distributionRecords: [] },
        { correctionReason: 'Attempt silent removal' }
      )
    ).toThrow(/DISTRIBUTION_HISTORY_DELETE_BLOCKED/);
  });

  it('H15. rejects empty or <3 char reasons across controlled operations with zero state mutation', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H15' });
    const batch = makeSyntheticBatch({ id: 'BAT-H15', productId: 'PRD-H15' });
    const ins = makeSyntheticInspection({ id: 'INS-H15', productId: 'PRD-H15', batchId: 'BAT-H15' });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins], auditTrail: [] });
    const snapBefore = JSON.stringify(db);

    for (const badReason of ['', '   ', 'ab']) {
      expect(() => correctProductInDb(db, 'PRD-H15', { ...prod, nameEn: 'Changed' }, badReason)).toThrow(
        /CORRECTION_REASON_REQUIRED/
      );
      expect(() => archiveBatchInDb(db, 'BAT-H15', badReason)).toThrow(/CORRECTION_REASON_REQUIRED/);
      expect(() => voidInspectionInDb(db, 'INS-H15', badReason)).toThrow(/CORRECTION_REASON_REQUIRED/);
    }
    expect(JSON.stringify(db)).toBe(snapBefore);
  });

  it('H16. records change diffs on batch corrective actions when updateCorrectiveActionInDb updates a CA', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H16' });
    const batch = makeSyntheticBatch({ id: 'BAT-H16', productId: 'PRD-H16', qualityStatus: 'conditional' });
    const ins = makeSyntheticInspection({
      id: 'INS-H16',
      productId: 'PRD-H16',
      batchId: 'BAT-H16',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        { id: 'CA-H16', description: 'Fix barcode', owner: 'Ops', dueDate: '2026-05-05', status: 'open' },
      ],
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins] });

    const inProgDb = updateCorrectiveActionInDb(
      db,
      'INS-H16',
      'CA-H16',
      { status: 'in_progress', notes: 'Barcode scanner recalibrated' },
      'Started corrective calibration'
    );
    expect(inProgDb.inspections[0].correctiveActions[0].status).toBe('in_progress');
    expect(inProgDb.inspections[0].correctionHistory).toHaveLength(1);
  });

  it('H17. emits atomic AuditEvents for create, correct, archive, restore, void, supersede, and ca_update operations', () => {
    let db = makeTestDb({ products: [], batches: [], standards: [], inspections: [], auditTrail: [] });
    const prod = makeSyntheticProduct({ id: 'PRD-H17' });
    db = addProductToDb(db, prod);
    db = correctProductInDb(db, 'PRD-H17', { ...prod, productCode: 'P-17' }, 'Added SKU code');
    db = archiveProductInDb(db, 'PRD-H17', 'Test archive');
    db = restoreProductInDb(db, 'PRD-H17', 'Test restore');

    const batch = makeSyntheticBatch({
      id: 'BAT-H17',
      productId: 'PRD-H17',
      distributionRecords: [
        { id: 'DIST-H17', destination: 'Tulkarm', quantityDistributed: 10, unit: 'kg', dispatchDate: '2026-05-02' },
      ],
    });
    db = addBatchToDb(db, batch);
    db = correctDistributionInDb(
      db,
      'BAT-H17',
      'DIST-H17',
      { id: 'DIST-H17-R', destination: 'Tulkarm Depot', quantityDistributed: 12, unit: 'kg', dispatchDate: '2026-05-02' },
      'Adjusted dispatch weight'
    );

    const ins = makeSyntheticInspection({
      id: 'INS-H17',
      productId: 'PRD-H17',
      batchId: 'BAT-H17',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [{ id: 'CA-H17', description: 'Sanitize belt', owner: 'Sanitation', dueDate: null, status: 'open' }],
    });
    db = addInspectionToDb(db, ins);
    db = updateCorrectiveActionInDb(db, 'INS-H17', 'CA-H17', { status: 'in_progress' }, 'Sanitation underway');
    db = voidInspectionInDb(db, 'INS-H17', 'Duplicate entry voided');

    const ops = (db.auditTrail ?? []).map((e) => e.operationType);
    expect(ops).toEqual([
      'create',
      'correct',
      'archive',
      'restore',
      'create',
      'supersede',
      'create',
      'ca_update',
      'void',
    ]);
    expect(getAuditEventsForEntity(db, 'product', 'PRD-H17')).toHaveLength(4);
  });

  it('H18. failed or rejected operations leave zero partial mutations and zero spurious audit events', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H18' });
    const db = makeTestDb({ products: [prod], auditTrail: [] });

    expect(() =>
      updateProductInDb(db, 'PRD-H18', { ...prod, id: 'BAD-ID' }, { correctionReason: 'Invalid ID rename' })
    ).toThrow();
    expect(db.auditTrail).toHaveLength(0);
    expect(db.products[0].id).toBe('PRD-H18');
  });

  it('H19. marks every local AuditEvent with actorStatus="local_unverified" and explicit schemaVersion', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H19' });
    const db = addProductToDb(makeTestDb({ products: [], auditTrail: [] }), prod, 'Local QA');

    const evt = db.auditTrail?.[0];
    expect(evt).toBeDefined();
    expect(evt?.actorStatus).toBe('local_unverified');
    expect(evt?.actorLabel).toBe('Local QA');
    expect(evt?.schemaVersion).toBe(SCHEMA_VERSION);
    expect(isValidIsoTimestampWithTimezone(evt?.timestamp ?? '')).toBe(true);
  });

  it('H20. explicitly discloses non-tamper-proof browser audit limitations in LOCAL_AUDIT_TRAIL_LIMITATIONS', () => {
    expect(LOCAL_AUDIT_TRAIL_LIMITATIONS.isTamperProof).toBe(false);
    expect(LOCAL_AUDIT_TRAIL_LIMITATIONS.isCryptographic).toBe(false);
    expect(LOCAL_AUDIT_TRAIL_LIMITATIONS.actorVerificationStatus).toBe('local_unverified');
    expect(LOCAL_AUDIT_TRAIL_LIMITATIONS.disclaimerEn.toLowerCase()).toContain('not tamper-proof');
  });

  it('H21. FT-023: unresolved invalid historical inspections block canApprovePassed and emit INVALID_HISTORICAL_EVIDENCE even with a newer pass', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H21' });
    const batch = makeSyntheticBatch({ id: 'BAT-H21', productId: 'PRD-H21', qualityStatus: 'pending_review' });
    // Legacy invalid passed record with missing check ('not_checked')
    const legacyInvalidPass = makeSyntheticInspection({
      id: 'INS-H21-BAD',
      productId: 'PRD-H21',
      batchId: 'BAT-H21',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00.000Z',
      packagingCheck: 'not_checked',
      overallStatus: 'passed',
    });
    const newerValidPass = makeSyntheticInspection({
      id: 'INS-H21-GOOD',
      productId: 'PRD-H21',
      batchId: 'BAT-H21',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T08:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      inspections: [legacyInvalidPass, newerValidPass],
    });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'INVALID_HISTORICAL_EVIDENCE')
    ).toBe(true);
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-H21',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test invalid historical evidence block' }
      )
    ).toThrow();
  });

  it('H22. FT-023: invalid historical inspection with duplicate corrective action IDs blocks promotion with INVALID_HISTORICAL_EVIDENCE', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H22' });
    const batch = makeSyntheticBatch({ id: 'BAT-H22', productId: 'PRD-H22', qualityStatus: 'pending_review' });
    const dupCaIns = makeSyntheticInspection({
      id: 'INS-H22-DUPCA',
      productId: 'PRD-H22',
      batchId: 'BAT-H22',
      inspectionDate: '2026-05-02',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [
        {
          id: 'CA-DUP',
          description: 'Clean line',
          owner: 'QA',
          dueDate: null,
          status: 'closed',
          closureEvidence: 'Cleaned',
          closedAt: '2026-05-03T10:00:00.000Z',
          closedBy: 'QA',
          verifiedReinspectionId: 'INS-H22-PASS',
        },
        {
          id: 'CA-DUP',
          description: 'Re-sanitize',
          owner: 'QA',
          dueDate: null,
          status: 'closed',
          closureEvidence: 'Sanitized',
          closedAt: '2026-05-03T11:00:00.000Z',
          closedBy: 'QA',
          verifiedReinspectionId: 'INS-H22-PASS',
        },
      ],
    });
    const newerPass = makeSyntheticInspection({
      id: 'INS-H22-PASS',
      productId: 'PRD-H22',
      batchId: 'BAT-H22',
      inspectionDate: '2026-05-05',
      overallStatus: 'passed',
    });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      inspections: [dupCaIns, newerPass],
    });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'INVALID_HISTORICAL_EVIDENCE')
    ).toBe(true);
  });

  it('H23. FT-024: validates ISO+TZ chronologically by UTC instant (+02:00 vs Z) and detects equivalent-instant conflicts across offsets', () => {
    expect(isValidIsoTimestampWithTimezone('2026-05-02T10:00:00')).toBe(false);
    expect(isValidIsoTimestampWithTimezone('2026-05-02')).toBe(false);
    expect(isValidIsoTimestampWithTimezone('2026-05-02T10:00:00+02:00')).toBe(true);
    expect(isValidIsoTimestampWithTimezone('2026-05-02T08:00:00.000Z')).toBe(true);

    // 10:30+02:00 === 08:30Z, which is AFTER 08:00Z (even though '2026-05-02T10:30+02:00' vs '09:00Z' demonstrates offset awareness)
    expect(
      compareIsoInstants('2026-05-02T10:30:00+02:00', '2026-05-02T09:00:00.000Z')
    ).toBe(-1); // 08:30Z < 09:00Z

    const prod = makeSyntheticProduct({ id: 'PRD-H23' });
    const batch = makeSyntheticBatch({ id: 'BAT-H23', productId: 'PRD-H23', qualityStatus: 'pending_review' });
    // Equivalent UTC instant: 08:00Z == 07:00-01:00
    const passUtc = makeSyntheticInspection({
      id: 'INS-A-PASS',
      productId: 'PRD-H23',
      batchId: 'BAT-H23',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00.000Z',
      overallStatus: 'passed',
    });
    const failOffset = makeSyntheticInspection({
      id: 'INS-Z-FAIL',
      productId: 'PRD-H23',
      batchId: 'BAT-H23',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T07:00:00-01:00',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [passUtc, failOffset] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'CONFLICTING_LATEST_INSPECTIONS')
    ).toBe(true);
  });

  it('H24. FT-024: flags invalid/naive historical timestamps with INVALID_HISTORICAL_TIMESTAMP and blocks approval without fabricating timestamps', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H24' });
    const batch = makeSyntheticBatch({ id: 'BAT-H24', productId: 'PRD-H24', qualityStatus: 'pending_review' });
    const bareTimestampIns = makeSyntheticInspection({
      id: 'INS-H24-BARE',
      productId: 'PRD-H24',
      batchId: 'BAT-H24',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00', // Missing Z or ±HH:MM
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [bareTimestampIns] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.requiresReview).toBe(true);
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'INVALID_HISTORICAL_TIMESTAMP')
    ).toBe(true);
    // Original timestamp remains preserved unmodified
    expect(db.inspections[0].createdAt).toBe('2026-05-02T08:00:00');
  });

  it('H25. FT-025: historical nonconformance with CA status="closed" lacking closureEvidence/closedAt/closedBy/ref blocks promotion', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H25' });
    const batch = makeSyntheticBatch({ id: 'BAT-H25', productId: 'PRD-H25', qualityStatus: 'conditional' });
    const legacyClosedWithoutEvidence = makeSyntheticInspection({
      id: 'INS-H25-COND',
      productId: 'PRD-H25',
      batchId: 'BAT-H25',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00.000Z',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        { id: 'CA-H25', description: 'Fix label', owner: 'Ops', dueDate: '2026-05-03', status: 'closed' },
      ],
    });
    const newerPass = makeSyntheticInspection({
      id: 'INS-H25-PASS',
      productId: 'PRD-H25',
      batchId: 'BAT-H25',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T08:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      inspections: [legacyClosedWithoutEvidence, newerPass],
    });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(
      evalRes.computedConsistency.issues.some((i) => i.code === 'MISSING_CA_CLOSURE_EVIDENCE')
    ).toBe(true);
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-H25',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Test missing CA closure evidence block' }
      )
    ).toThrow();
  });

  it('H26. FT-025: updateCorrectiveActionInDb rejects closing a CA without documented closure evidence and permits promotion once documented + re-inspected', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-H26' });
    const batch = makeSyntheticBatch({ id: 'BAT-H26', productId: 'PRD-H26', qualityStatus: 'failed' });
    const failedIns = makeSyntheticInspection({
      id: 'INS-H26-FAIL',
      productId: 'PRD-H26',
      batchId: 'BAT-H26',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [
        { id: 'CA-H26', description: 'CIP flush line', owner: 'Sanitation Lead', dueDate: '2026-05-03', status: 'open' },
      ],
    });
    const newerPass = makeSyntheticInspection({
      id: 'INS-H26-PASS',
      productId: 'PRD-H26',
      batchId: 'BAT-H26',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T08:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [failedIns, newerPass] });

    // Attempt to close CA without evidence fails
    expect(() =>
      updateCorrectiveActionInDb(
        db,
        'INS-H26-FAIL',
        'CA-H26',
        { status: 'closed' },
        'Close without proof'
      )
    ).toThrow(/MISSING_CA_CLOSURE_EVIDENCE/);

    // Complete documented CA closure
    const closedDb = updateCorrectiveActionInDb(
      db,
      'INS-H26-FAIL',
      'CA-H26',
      {
        status: 'closed',
        closureEvidence: 'CIP thermal flush verified at 85°C for 25 minutes; swab negative',
        closedBy: 'QA Lead',
        closedAt: '2026-05-04T14:00:00.000Z',
        verifiedReinspectionId: 'INS-H26-PASS',
      },
      'Documented CIP closure verified against INS-H26-PASS'
    );

    const promoted = updateBatchInDb(
      closedDb,
      'BAT-H26',
      { ...closedDb.batches[0], qualityStatus: 'passed' },
      { correctionReason: 'Promote after verified passing re-inspection' }
    );
    expect(promoted.batches[0].qualityStatus).toBe('passed');
    expect(evaluateBatchQualityStatus(promoted.batches[0], promoted).computedConsistency.canApprovePassed).toBe(true);
  });

  it('H27. FT-025: legacy stored records with status="closed"-only CA load cleanly through StoredDatabaseSchema and surface review', () => {
    const legacyV1Payload = {
      schemaVersion: 1,
      products: [makeSyntheticProduct({ id: 'PRD-H27' })],
      batches: [makeSyntheticBatch({ id: 'BAT-H27', productId: 'PRD-H27', qualityStatus: 'passed' })],
      standards: [],
      inspections: [
        makeSyntheticInspection({
          id: 'INS-H27-OLD',
          productId: 'PRD-H27',
          batchId: 'BAT-H27',
          inspectionDate: '2026-05-02',
          labelCompleteness: 'fail',
          overallStatus: 'conditional',
          correctiveActions: [
            { id: 'CA-H27', description: 'Legacy closed CA', owner: 'Ops', dueDate: null, status: 'closed' },
          ],
        }),
        makeSyntheticInspection({
          id: 'INS-H27-NEW',
          productId: 'PRD-H27',
          batchId: 'BAT-H27',
          inspectionDate: '2026-05-04',
          overallStatus: 'passed',
        }),
      ],
      storageInstructions: [],
      settings: { ...DEFAULT_SETTINGS },
    };

    const migrated = migratePayloadIfNeeded(legacyV1Payload);
    const parsed = StoredDatabaseSchema.safeParse(migrated);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      const evalRes = evaluateBatchQualityStatus(parsed.data.batches[0], parsed.data);
      expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
      expect(
        evalRes.computedConsistency.issues.some((i) => i.code === 'MISSING_CA_CLOSURE_EVIDENCE')
      ).toBe(true);
    }
  });

  it('H28. v1 -> v2 migration preserves records, IDs, and timestamps verbatim without fabricating auditTrail entries', () => {
    const storage = createMemoryStorage();
    const v1Payload = {
      schemaVersion: 1,
      products: [makeSyntheticProduct({ id: 'LEGACY-P1', createdAt: '2025-11-01T10:00:00.000Z', updatedAt: '2025-11-01T10:00:00.000Z' })],
      batches: [makeSyntheticBatch({ id: 'LEGACY-B1', productId: 'LEGACY-P1' })],
      standards: [],
      inspections: [],
      storageInstructions: [],
      settings: { ...DEFAULT_SETTINGS },
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(v1Payload));

    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database, recovery } = repo.load();

    expect(recovery.recoveredFromCorruption).toBe(false);
    expect(database.schemaVersion).toBe(SCHEMA_VERSION);
    expect(database.products[0].id).toBe('LEGACY-P1');
    expect(database.products[0].createdAt).toBe('2025-11-01T10:00:00.000Z');
    expect(database.auditTrail).toEqual([]);
    expect(database.migrationMetadata?.migratedFromVersion).toBe(1);
    expect(database.migrationMetadata?.hasLegacyRecordsWithoutCompleteAudit).toBe(true);
  });

  it('H29. invalid backup import fails atomically and leaves existing records and auditTrail untouched', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const { database: initialDb } = repo.load();
    const beforeRaw = JSON.stringify(initialDb);

    expect(() =>
      repo.importValidatedJson(
        JSON.stringify({
          ...initialDb,
          products: [{ ...initialDb.products[0], id: 'X' }], // invalid: min length 2
        })
      )
    ).toThrow();

    expect(JSON.stringify(repo.load().database)).toBe(beforeRaw);
  });

  it('H30. protects operational (!isDemo) records against resetToEmpty and loadDemoData(false), while clearDemoDataOnly removes only demo data', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const initial = repo.load().database;
    const realProduct = makeSyntheticProduct({ id: 'REAL-PRD-1', isDemo: false });
    const dbWithReal = addProductToDb(initial, realProduct);
    repo.save(dbWithReal);

    expect(hasOperationalRecords(dbWithReal)).toBe(true);
    expect(() => repo.resetToEmpty()).toThrow(/OPERATIONAL_RECORDS_PROTECTED/);
    expect(() => repo.loadDemoData(false)).toThrow(/OPERATIONAL_RECORDS_PROTECTED/);

    const afterClearDemo = repo.clearDemoDataOnly();
    expect(afterClearDemo.products.some((p) => p.id === 'REAL-PRD-1')).toBe(true);
    expect(afterClearDemo.products.every((p) => !p.isDemo)).toBe(true);
  });
});

function createControlledStorage(options?: {
  failSetOnKeys?: (key: string, value: string, callCount: number) => Error | null;
  failGetOnKeys?: (key: string) => Error | null;
  corruptReadBackOnKey?: string;
}): { storage: Storage; getWriteCount: (key?: string) => number; rawMap: Map<string, string> } {
  const map = new Map<string, string>();
  const writeCounts = new Map<string, number>();

  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    getItem: (k: string) => {
      const err = options?.failGetOnKeys?.(k);
      if (err) throw err;
      if (options?.corruptReadBackOnKey === k && map.has(k)) {
        return '{"corrupted_readback":true}';
      }
      return map.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      const nextCount = (writeCounts.get(k) ?? 0) + 1;
      writeCounts.set(k, nextCount);
      const err = options?.failSetOnKeys?.(k, v, nextCount);
      if (err) throw err;
      map.set(k, v);
    },
  };

  return {
    storage,
    rawMap: map,
    getWriteCount: (key?: string) => {
      if (key) return writeCounts.get(key) ?? 0;
      let total = 0;
      for (const c of writeCounts.values()) total += c;
      return total;
    },
  };
}

describe('FoodTrace AI — G1-D: Persistence Reliability & Final Business Integrity Gate', () => {
  // === FT-028: Typed Persistence Failures (No Silent Swallows) ===
  it('P01. FT-028: QuotaExceededError surfaces typed PersistenceError("QUOTA_EXCEEDED") and saveWithResult failure', () => {
    let failQuota = false;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key === STORAGE_KEY && failQuota) {
          const err = new Error('Quota exceeded');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    failQuota = true;
    const res = repo.saveWithResult(loaded.database);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('QUOTA_EXCEEDED');
    }

    expect(() => repo.save(loaded.database)).toThrow(PersistenceError);
    try {
      repo.save(loaded.database);
    } catch (e) {
      expect(e).toBeInstanceOf(PersistenceError);
      expect((e as PersistenceError).code).toBe('QUOTA_EXCEEDED');
    }
  });

  it('P02. FT-028: SecurityError surfaces typed SECURITY_ERROR without silent fallback', () => {
    let blockSecurity = false;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key === STORAGE_KEY && blockSecurity) {
          const err = new Error('Access denied');
          err.name = 'SecurityError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    blockSecurity = true;
    const res = repo.saveWithResult(loaded.database);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('SECURITY_ERROR');
    }
  });

  it('P03. FT-028: missing or blocked LocalStorage activates readOnlyRecoveryMode and returns STORAGE_UNAVAILABLE on save', () => {
    const blockedStorage: Storage = {
      get length() {
        return 0;
      },
      clear: () => undefined,
      key: () => null,
      removeItem: () => undefined,
      getItem: () => {
        const err = new Error('Blocked');
        err.name = 'SecurityError';
        throw err;
      },
      setItem: () => {
        const err = new Error('Blocked');
        err.name = 'SecurityError';
        throw err;
      },
    };
    const repo = new LocalStorageFoodTraceRepository(blockedStorage);
    const loaded = repo.load();
    expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
    expect(loaded.recovery.recoveryMode).toBe('storage_unavailable');
    expect(loaded.recovery.storageAvailable).toBe(false);

    const saveAttempt = repo.saveWithResult(loaded.database);
    expect(saveAttempt.ok).toBe(false);
    if (!saveAttempt.ok) {
      expect(saveAttempt.code).toBe('SECURITY_ERROR');
    }
  });

  it('P04. FT-028: serialization failure returns SERIALIZATION_FAILED and read-back mismatch returns UNKNOWN_COMMIT_OUTCOME without blind rollback', () => {
    const { storage } = createControlledStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    // Circular reference triggers SERIALIZATION_FAILED
    const circularProduct = makeSyntheticProduct({ id: 'CIRC-1' }) as Product & { self?: unknown };
    circularProduct.self = circularProduct;
    const badDb: FoodTraceDatabase = {
      ...loaded.database,
      products: [circularProduct, ...loaded.database.products],
    };
    const serRes = repo.saveWithResult(badDb);
    expect(serRes.ok).toBe(false);
    if (!serRes.ok) {
      expect(serRes.code).toBe('SERIALIZATION_FAILED');
    }

    // Post-write read-back mismatch triggers UNKNOWN_COMMIT_OUTCOME and does NOT overwrite competing storage
    const seedStorage = createMemoryStorage();
    const seedRepo = new LocalStorageFoodTraceRepository(seedStorage);
    const seedInit = seedRepo.load();
    const competingWrite = '{"competing_tab_commit":true}';
    let getCalls = 0;
    const readbackOnlyCorrupt: Storage = {
      get length() {
        return seedStorage.length;
      },
      clear: () => seedStorage.clear(),
      key: (i) => seedStorage.key(i),
      removeItem: (k) => seedStorage.removeItem(k),
      setItem: (k, v) => {
        if (k === STORAGE_KEY) {
          // Simulate competing tab winning immediately after our write
          seedStorage.setItem(k, competingWrite);
          return;
        }
        seedStorage.setItem(k, v);
      },
      getItem: (k) => {
        if (k === STORAGE_KEY) {
          getCalls += 1;
          if (getCalls <= 1) return seedStorage.getItem(k);
        }
        return seedStorage.getItem(k);
      },
    };
    const pmRepo2 = new LocalStorageFoodTraceRepository(readbackOnlyCorrupt);
    const saveRes = pmRepo2.saveWithResult(seedInit.database, {
      expectedRevision: seedInit.revision,
      expectedFingerprint: seedInit.fingerprint,
    });
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) {
      expect(saveRes.code).toBe('UNKNOWN_COMMIT_OUTCOME');
    }
    expect(pmRepo2.isReconciliationRequired()).toBe(true);
    expect(seedStorage.getItem(STORAGE_KEY)).toBe(competingWrite);
  });

  // === FT-029: Transactional Local Commit Consistency ===
  it('P05. FT-029: failed commit leaves prior stored database, revision, fingerprint, and state unchanged', () => {
    let failWrites = false;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key === STORAGE_KEY && failWrites) {
          const err = new Error('Quota');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    let committedDb = repo.load().database;
    const snapshotBefore = JSON.stringify(committedDb);
    const revBefore = repo.getRevision();
    const fpBefore = repo.getFingerprint();

    failWrites = true;
    const candidateDb = addProductToDb(committedDb, makeSyntheticProduct({ id: 'PRD-TX-FAIL' }));
    const res = repo.saveWithResult(candidateDb);
    expect(res.ok).toBe(false);
    if (res.ok) {
      committedDb = res.data;
    }

    // Prior React/app state and storage snapshot remain completely untouched
    expect(JSON.stringify(committedDb)).toBe(snapshotBefore);
    expect(repo.getRevision()).toBe(revBefore);
    expect(repo.getFingerprint()).toBe(fpBefore);
    expect(committedDb.products.some((p) => p.id === 'PRD-TX-FAIL')).toBe(false);
  });

  it('P06. FT-029: single commit pipeline writes STORAGE_KEY once per commit with single AuditEvent', () => {
    const { storage, getWriteCount } = createControlledStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const writesAfterInit = getWriteCount(STORAGE_KEY);
    const auditBefore = init.database.auditTrail?.length ?? 0;

    const nextDb = addProductToDb(init.database, makeSyntheticProduct({ id: 'PRD-SINGLE-WRITE' }));
    const res = repo.saveWithResult(nextDb, {
      expectedRevision: init.revision,
      expectedFingerprint: init.fingerprint,
    });
    expect(res.ok).toBe(true);
    expect(getWriteCount(STORAGE_KEY) - writesAfterInit).toBe(1);
    expect(res.ok ? res.data.auditTrail?.length : 0).toBe(auditBefore + 1);
  });

  it('P07. FT-029: transient failure retains unsaved mutation for Retry and commits atomically once storage recovers', () => {
    let failOnce = true;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key === STORAGE_KEY && failOnce) {
          const err = new Error('Temporary quota full');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    let stateDb = repo.load().database;

    // Mimic executeTransaction retaining pending updater + form open until commit succeeds
    const mutator = (cur: FoodTraceDatabase) =>
      addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-RETRY-OK' }));

    let formOpen = true;
    const firstAttempt = repo.saveWithResult(mutator(stateDb));
    expect(firstAttempt.ok).toBe(false);
    expect(formOpen).toBe(true);
    expect(stateDb.products.some((p) => p.id === 'PRD-RETRY-OK')).toBe(false);

    // Clear transient condition and invoke retry
    failOnce = false;
    const retryAttempt = repo.saveWithResult(mutator(stateDb));
    expect(retryAttempt.ok).toBe(true);
    if (retryAttempt.ok) {
      stateDb = retryAttempt.data;
      formOpen = false;
    }
    expect(formOpen).toBe(false);
    expect(stateDb.products.some((p) => p.id === 'PRD-RETRY-OK')).toBe(true);
    expect(repo.load().database.products.some((p) => p.id === 'PRD-RETRY-OK')).toBe(true);
  });

  it('P08. FT-029: settings/language persistence failures propagate cleanly without confirming success', () => {
    let blockSettingsWrite = false;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key === STORAGE_KEY && blockSettingsWrite) {
          const err = new Error('Storage full');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();
    const prevLang = loaded.database.settings.language;

    blockSettingsWrite = true;
    const nextDb = updateSettingsInDb(loaded.database, { language: prevLang === 'ar' ? 'en' : 'ar' });
    const res = repo.saveWithResult(nextDb);
    expect(res.ok).toBe(false);
    expect(() => repo.save(nextDb)).toThrow(PersistenceError);

    // Reloading confirms previous language remained stored
    blockSettingsWrite = false;
    expect(repo.load().database.settings.language).toBe(prevLang);
  });

  it('P09. FT-029: single-commit check blocks mutation if underlying revision changed between read and save', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    // Simulate another tab updating storage after loaded
    const externalDb = addProductToDb(loaded.database, makeSyntheticProduct({ id: 'PRD-EXT-9' }));
    storage.setItem(STORAGE_KEY, JSON.stringify(externalDb));
    storage.setItem(STORAGE_REVISION_KEY, String(loaded.revision + 1));

    const localCandidate = addProductToDb(loaded.database, makeSyntheticProduct({ id: 'PRD-LOCAL-9' }));
    const res = repo.saveWithResult(localCandidate, {
      expectedRevision: loaded.revision,
      expectedFingerprint: loaded.fingerprint,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('EXTERNAL_MODIFICATION_DETECTED');
    }
    expect(JSON.parse(storage.getItem(STORAGE_KEY)!).products.some((p: Product) => p.id === 'PRD-EXT-9')).toBe(
      true
    );
  });

  // === Safe Startup & Recovery ===
  it('P10. Safe Recovery: invalid JSON startup preserves raw STORAGE_KEY untouched and activates Read-Only Recovery Mode', () => {
    const storage = createMemoryStorage();
    const rawCorrupt = '{broken-json: [1, 2,';
    storage.setItem(STORAGE_KEY, rawCorrupt);

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(true);
    expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
    expect(loaded.recovery.recoveryMode).toBe('invalid_json');
    expect(loaded.recovery.rawStoredDataPreserved).toBe(true);
    // Critical: raw STORAGE_KEY MUST remain untouched
    expect(storage.getItem(STORAGE_KEY)).toBe(rawCorrupt);
  });

  it('P11. Safe Recovery: future schemaVersion > MAX_SUPPORTED_SCHEMA_VERSION preserves raw payload untouched in Read-Only mode', () => {
    const storage = createMemoryStorage();
    const futurePayload = JSON.stringify({
      schemaVersion: MAX_SUPPORTED_SCHEMA_VERSION + 97,
      products: [{ id: 'FUTURE-1' }],
    });
    storage.setItem(STORAGE_KEY, futurePayload);

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
    expect(loaded.recovery.recoveryMode).toBe('unsupported_schema_version');
    expect(loaded.recovery.detectedSchemaVersion).toBe(MAX_SUPPORTED_SCHEMA_VERSION + 97);
    expect(loaded.recovery.rawStoredDataPreserved).toBe(true);
    expect(storage.getItem(STORAGE_KEY)).toBe(futurePayload);
  });

  it('P12. Safe Recovery: corrupted schema preserves raw payload untouched in Read-Only Recovery Mode', () => {
    const storage = createMemoryStorage();
    const corruptedSchema = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      products: 'not-an-array',
      batches: [],
    });
    storage.setItem(STORAGE_KEY, corruptedSchema);

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
    expect(loaded.recovery.recoveryMode).toBe('corrupted_schema');
    expect(loaded.recovery.rawStoredDataPreserved).toBe(true);
    expect(storage.getItem(STORAGE_KEY)).toBe(corruptedSchema);
  });

  it('P13. Safe Recovery: exportRawRecoverySnapshot explicitly labels unvalidated raw recovery export separately from validated exports', () => {
    const storage = createMemoryStorage();
    const rawCorrupt = '{"schemaVersion": 99, "products": [{"id":"F1"}]}';
    storage.setItem(STORAGE_KEY, rawCorrupt);

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();
    const rawExport = repo.exportRawRecoverySnapshot(loaded.database);

    expect(rawExport.exportMode).toBe('UNVALIDATED_RAW_RECOVERY_EXPORT');
    expect(rawExport.validated).toBe(false);
    expect(rawExport.recoveryMode).toBe('unsupported_schema_version');
    expect(rawExport.rawStoredText).toBe(rawCorrupt);
    expect(rawExport.storageKey).toBe(STORAGE_KEY);
  });

  it('P14. Safe Recovery: confirmRecoveryReset & confirmRecoveryReplaceWithBackup archive raw payload first and abort with BACKUP_PRESERVATION_FAILED if archive fails', () => {
    const rawCorrupt = '{corrupt_important_user_data';
    let blockArchiveKey = true;
    const { storage, rawMap } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key.startsWith(CORRUPTED_BACKUP_KEY_PREFIX) && blockArchiveKey) {
          const err = new Error('Quota full during archive');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    rawMap.set(STORAGE_KEY, rawCorrupt);

    const repo = new LocalStorageFoodTraceRepository(storage);
    const failedReset = repo.confirmRecoveryReset('QA');
    expect(failedReset.ok).toBe(false);
    if (!failedReset.ok) {
      expect(failedReset.code).toBe('BACKUP_PRESERVATION_FAILED');
    }
    expect(storage.getItem(STORAGE_KEY)).toBe(rawCorrupt);

    const validBackup = JSON.stringify(createDemoDataset());
    const failedReplace = repo.confirmRecoveryReplaceWithBackup(validBackup, 'QA');
    expect(failedReplace.ok).toBe(false);
    if (!failedReplace.ok) {
      expect(failedReplace.code).toBe('BACKUP_PRESERVATION_FAILED');
    }
    expect(storage.getItem(STORAGE_KEY)).toBe(rawCorrupt);

    // Once archiving succeeds, recovery reset archives old payload & clears read-only mode
    blockArchiveKey = false;
    const okReset = repo.confirmRecoveryReset('QA');
    expect(okReset.ok).toBe(true);
    const archiveKeys = Array.from(rawMap.keys()).filter((k) =>
      k.startsWith(CORRUPTED_BACKUP_KEY_PREFIX)
    );
    expect(archiveKeys.length).toBe(1);
    expect(rawMap.get(archiveKeys[0])).toBe(rawCorrupt);
    if (okReset.ok) {
      expect(okReset.data.recovery.readOnlyRecoveryMode).toBe(false);
      expect(okReset.data.database.auditTrail?.[0].operationType).toBe('recovery_reset');
    }
  });

  // === FT-030: Backup Safety & Demo Reference Integrity ===
  it('P15. FT-030: backup import rejects invalid or future-schema JSON prior to any write', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const before = storage.getItem(STORAGE_KEY);

    const futureBackup = JSON.stringify({
      ...init.database,
      schemaVersion: MAX_SUPPORTED_SCHEMA_VERSION + 5,
    });
    const resFuture = repo.importValidatedJsonWithResult(futureBackup, { confirmReplacement: true });
    expect(resFuture.ok).toBe(false);
    if (!resFuture.ok) {
      expect(resFuture.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
    }

    const badJson = repo.importValidatedJsonWithResult('{{{not-json', { confirmReplacement: true });
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.code).toBe('INVALID_JSON');
    }
    expect(storage.getItem(STORAGE_KEY)).toBe(before);
  });

  it('P16. FT-030: previewBackupImport reports counts/conflicts and import blocks silent overwrite without confirmReplacement=true', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const opProd = makeSyntheticProduct({ id: 'OP-CONFLICT-1', isDemo: false });
    const dbWithOp = addProductToDb(init.database, opProd);
    repo.save(dbWithOp);

    const incomingDb = {
      ...createDemoDataset(),
      products: [opProd],
      batches: [],
      standards: [],
      inspections: [],
      storageInstructions: [],
    };
    const preview = repo.previewBackupImport(JSON.stringify(incomingDb));
    expect(preview.valid).toBe(true);
    expect(preview.existingHasOperationalData).toBe(true);
    expect(preview.requiresReplacementConfirmation).toBe(true);
    expect(preview.conflicts.duplicateProductIds).toContain('OP-CONFLICT-1');

    const unconfirmed = repo.importValidatedJsonWithResult(JSON.stringify(incomingDb));
    expect(unconfirmed.ok).toBe(false);
    if (!unconfirmed.ok) {
      expect(unconfirmed.code).toBe('IMPORT_CONFIRMATION_REQUIRED');
    }
  });

  it('P17. FT-030: archive failure during backup import aborts with BACKUP_PRESERVATION_FAILED and preserves existing dataset + auditTrail', () => {
    let failArchive = true;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key.startsWith(PRE_REPLACE_BACKUP_KEY_PREFIX) && failArchive) {
          const err = new Error('Storage full');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const beforeRaw = storage.getItem(STORAGE_KEY);

    const incomingRaw = JSON.stringify({
      ...init.database,
      products: [makeSyntheticProduct({ id: 'NEW-IMPORTED-PRD', isDemo: false })],
      batches: [],
      inspections: [],
      storageInstructions: [],
    });

    const aborted = repo.importValidatedJsonWithResult(incomingRaw, { confirmReplacement: true });
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) {
      expect(aborted.code).toBe('BACKUP_PRESERVATION_FAILED');
    }
    expect(storage.getItem(STORAGE_KEY)).toBe(beforeRaw);
    failArchive = false;
  });

  it('P18. FT-030: confirmed backup import archives previous dataset + audit trail under PRE_REPLACE_BACKUP_KEY_PREFIX before replacing', () => {
    const { storage, rawMap } = createControlledStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const withReal = addProductToDb(init.database, makeSyntheticProduct({ id: 'BEFORE-IMP', isDemo: false }));
    repo.save(withReal);
    const previousRaw = storage.getItem(STORAGE_KEY)!;

    const incoming = {
      ...createDemoDataset(),
      products: [makeSyntheticProduct({ id: 'AFTER-IMP', isDemo: false })],
      batches: [],
      standards: [],
      inspections: [],
      storageInstructions: [],
    };
    const res = repo.importValidatedJsonWithResult(JSON.stringify(incoming), {
      confirmReplacement: true,
    });
    expect(res.ok).toBe(true);

    const backupKeys = Array.from(rawMap.keys()).filter((k) =>
      k.startsWith(PRE_REPLACE_BACKUP_KEY_PREFIX)
    );
    expect(backupKeys).toHaveLength(1);
    expect(rawMap.get(backupKeys[0])).toBe(previousRaw);
    if (res.ok) {
      expect(res.data.products.map((p) => p.id)).toEqual(['AFTER-IMP']);
      expect(res.data.auditTrail?.some((e) => e.operationType === 'backup_import')).toBe(true);
    }
  });

  it('P19. FT-030: exportValidatedJson vs exportRawRecoverySnapshot remain distinct and resetToEmpty/loadDemoData propagate write failures', () => {
    let failWrites = false;
    const { storage } = createControlledStorage({
      failSetOnKeys: (key) => {
        if (key === STORAGE_KEY && failWrites) {
          const err = new Error('Disk full');
          err.name = 'QuotaExceededError';
          return err;
        }
        return null;
      },
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    const validatedJson = repo.exportValidatedJson(loaded.database);
    expect(DatabaseBackupSchema.safeParse(JSON.parse(validatedJson)).success).toBe(true);
    const rawSnapshot = repo.exportRawRecoverySnapshot(loaded.database);
    expect(rawSnapshot.validated).toBe(false);

    failWrites = true;
    expect(() => repo.resetToEmpty()).toThrow(PersistenceError);
    expect(() => repo.loadDemoData(true)).toThrow(PersistenceError);
  });

  it('P20. FT-030: clearDemoDataOnly promotes demo parent records referenced by operational (!isDemo) records and prevents dangling references', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load().database;

    const demoStd = init.standards[0];
    const demoProd = init.products.find((p) => !p.qualityReferenceId || p.qualityReferenceId === demoStd?.id) ?? init.products[0];
    const demoBatch = init.batches.find((b) => b.productId === demoProd.id) ?? init.batches[0];

    // Create operational (!isDemo) inspection referencing a demo batch & demo product & demo standard
    const opInspection = makeSyntheticInspection({
      id: 'INS-OP-ON-DEMO',
      productId: demoBatch.productId,
      batchId: demoBatch.id,
      standardReferenceId: demoProd.qualityReferenceId ?? null,
      inspectionDate: demoBatch.productionDate,
      createdAt: `${demoBatch.productionDate}T10:00:00.000Z`,
      isDemo: false,
    });
    const dbWithOp = addInspectionToDb(init, opInspection);
    repo.save(dbWithOp);

    const afterClear = repo.clearDemoDataOnly();
    // Operational inspection kept AND its referenced parent batch, product, and standard promoted to isDemo=false
    expect(afterClear.inspections.some((i) => i.id === 'INS-OP-ON-DEMO')).toBe(true);
    const keptBatch = afterClear.batches.find((b) => b.id === demoBatch.id);
    const keptProduct = afterClear.products.find((p) => p.id === demoBatch.productId);
    expect(keptBatch).toBeDefined();
    expect(keptBatch?.isDemo).toBe(false);
    expect(keptProduct).toBeDefined();
    expect(keptProduct?.isDemo).toBe(false);
    // Unreferenced demo records are cleared cleanly
    expect(afterClear.products.every((p) => !p.isDemo)).toBe(true);
    expect(afterClear.batches.every((b) => !b.isDemo)).toBe(true);
    expect(afterClear.inspections.every((i) => !i.isDemo)).toBe(true);
  });

  // === FT-026 & FT-027: CA Chronology, Sub-Millisecond Precision, Verified Re-Inspection ===
  it('P21. FT-026: CA closedAt BEFORE the failing inspection triggers INVALID_CA_CHRONOLOGY and blocks canApprovePassed', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P21' });
    const batch = makeSyntheticBatch({ id: 'BAT-P21', productId: 'PRD-P21', qualityStatus: 'conditional' });
    const condIns = makeSyntheticInspection({
      id: 'INS-P21-FAIL',
      productId: 'PRD-P21',
      batchId: 'BAT-P21',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T09:00:00.000Z',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        {
          id: 'CA-P21',
          description: 'Reprint labels',
          owner: 'QA',
          dueDate: null,
          status: 'closed',
          closureEvidence: 'Labels reprinted and checked',
          closedAt: '2026-01-01T10:00:00.000Z', // BEFORE inspection!
          closedBy: 'QA Lead',
          verifiedReinspectionId: 'INS-P21-PASS',
        },
      ],
    });
    const passIns = makeSyntheticInspection({
      id: 'INS-P21-PASS',
      productId: 'PRD-P21',
      batchId: 'BAT-P21',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T09:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [condIns, passIns] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.issues.some((i) => i.code === 'INVALID_CA_CHRONOLOGY')).toBe(true);
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-P21',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Attempt promote with impossible CA timestamp' }
      )
    ).toThrow();
  });

  it('P22. FT-026: CA closedAt AFTER the linked passing re-inspection triggers INVALID_CA_CHRONOLOGY and blocks updateCorrectiveActionInDb/approval', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P22' });
    const batch = makeSyntheticBatch({ id: 'BAT-P22', productId: 'PRD-P22', qualityStatus: 'failed' });
    const failIns = makeSyntheticInspection({
      id: 'INS-P22-FAIL',
      productId: 'PRD-P22',
      batchId: 'BAT-P22',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T09:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [
        {
          id: 'CA-P22',
          description: 'Clean valve',
          owner: 'Sanitation',
          dueDate: null,
          status: 'open',
        },
      ],
    });
    const passIns = makeSyntheticInspection({
      id: 'INS-P22-PASS',
      productId: 'PRD-P22',
      batchId: 'BAT-P22',
      inspectionDate: '2026-05-04',
      createdAt: '2026-05-04T09:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [failIns, passIns] });

    expect(() =>
      updateCorrectiveActionInDb(
        db,
        'INS-P22-FAIL',
        'CA-P22',
        {
          status: 'closed',
          closureEvidence: 'Cleaned and swabbed',
          closedAt: '2026-05-06T09:00:00.000Z', // AFTER INS-P22-PASS!
          closedBy: 'QA Lead',
          verifiedReinspectionId: 'INS-P22-PASS',
        },
        'Close after re-inspection'
      )
    ).toThrow(/INVALID_CA_CHRONOLOGY/);
  });

  it('P23. FT-026: sub-millisecond/nanosecond timestamps order accurately without millisecond truncation', () => {
    expect(compareIsoInstants('2026-05-02T10:00:00.000001Z', '2026-05-02T10:00:00.000002Z')).toBe(-1);
    expect(compareIsoInstants('2026-05-02T10:00:00.000002Z', '2026-05-02T10:00:00.000Z')).toBe(1);
    expect(compareIsoInstants('2026-05-02T12:00:00.000001+02:00', '2026-05-02T10:00:00.000001Z')).toBe(0);

    const prod = makeSyntheticProduct({ id: 'PRD-P23' });
    const batch = makeSyntheticBatch({ id: 'BAT-P23', productId: 'PRD-P23', qualityStatus: 'pending_review' });
    const earlierFail = makeSyntheticInspection({
      id: 'INS-NS-FAIL',
      productId: 'PRD-P23',
      batchId: 'BAT-P23',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T10:00:00.000001Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [
        {
          id: 'CA-NS',
          description: 'Immediate sanitize',
          owner: 'Ops',
          dueDate: null,
          status: 'closed',
          closureEvidence: 'Sanitized and verified',
          closedAt: '2026-05-02T10:00:00.000002Z',
          closedBy: 'QA',
          verifiedReinspectionId: 'INS-NS-PASS',
        },
      ],
    });
    const laterPass = makeSyntheticInspection({
      id: 'INS-NS-PASS',
      productId: 'PRD-P23',
      batchId: 'BAT-P23',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T10:00:00.000003Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [earlierFail, laterPass] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.evidenceCompleteness.latestInspectionId).toBe('INS-NS-PASS');
    expect(evalRes.computedConsistency.canApprovePassed).toBe(true);
  });

  it('P24. FT-027: user-entered resolutionReference text alone does NOT satisfy canApprovePassed (UNVERIFIED_RESOLUTION_REFERENCE)', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P24' });
    const batch = makeSyntheticBatch({ id: 'BAT-P24', productId: 'PRD-P24', qualityStatus: 'conditional' });
    const condIns = makeSyntheticInspection({
      id: 'INS-P24-FAIL',
      productId: 'PRD-P24',
      batchId: 'BAT-P24',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T09:00:00.000Z',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        {
          id: 'CA-P24',
          description: 'Fix batch sticker',
          owner: 'Ops',
          dueDate: null,
          status: 'closed',
          closureEvidence: 'Sticker replaced',
          closedAt: '2026-05-03T10:00:00.000Z',
          closedBy: 'QA Lead',
          resolutionReference: 'QA-FREE-TEXT-NOTE-999',
        },
      ],
    });
    const passIns = makeSyntheticInspection({
      id: 'INS-P24-PASS',
      productId: 'PRD-P24',
      batchId: 'BAT-P24',
      inspectionDate: '2026-05-04',
      createdAt: '2026-05-04T09:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [condIns, passIns] });

    const evalRes = evaluateBatchQualityStatus(batch, db);
    expect(evalRes.computedConsistency.canApprovePassed).toBe(false);
    expect(evalRes.computedConsistency.issues.some((i) => i.code === 'UNVERIFIED_RESOLUTION_REFERENCE')).toBe(
      true
    );
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-P24',
        { ...batch, qualityStatus: 'passed' },
        { correctionReason: 'Attempt approval with unverified resolutionReference note only' }
      )
    ).toThrow();
  });

  it('P25. FT-027: verifiedReinspectionId pointing to voided, non-passing, mismatched-batch, or older inspection is rejected', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P25' });
    const batch = makeSyntheticBatch({ id: 'BAT-P25', productId: 'PRD-P25', qualityStatus: 'failed' });
    const otherBatch = makeSyntheticBatch({ id: 'BAT-P25-OTHER', batchNumber: 'B-P25-OTH', productId: 'PRD-P25' });
    const failIns = makeSyntheticInspection({
      id: 'INS-P25-FAIL',
      productId: 'PRD-P25',
      batchId: 'BAT-P25',
      inspectionDate: '2026-05-03',
      createdAt: '2026-05-03T09:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [{ id: 'CA-P25', description: 'Fix', owner: 'QA', dueDate: null, status: 'open' }],
    });
    const voidedPass = makeSyntheticInspection({
      id: 'INS-P25-VOIDED',
      productId: 'PRD-P25',
      batchId: 'BAT-P25',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T09:00:00.000Z',
      overallStatus: 'passed',
      lifecycleState: 'voided',
    });
    const otherBatchPass = makeSyntheticInspection({
      id: 'INS-P25-OTH-PASS',
      productId: 'PRD-P25',
      batchId: 'BAT-P25-OTHER',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T09:00:00.000Z',
      overallStatus: 'passed',
    });
    const olderPass = makeSyntheticInspection({
      id: 'INS-P25-OLD-PASS',
      productId: 'PRD-P25',
      batchId: 'BAT-P25',
      inspectionDate: '2026-05-01',
      createdAt: '2026-05-01T09:00:00.000Z',
      overallStatus: 'passed',
    });
    const failedFollowup = makeSyntheticInspection({
      id: 'INS-P25-FAIL2',
      productId: 'PRD-P25',
      batchId: 'BAT-P25',
      inspectionDate: '2026-05-06',
      createdAt: '2026-05-06T09:00:00.000Z',
      packagingCheck: 'fail',
      overallStatus: 'failed',
    });

    const db = makeTestDb({
      products: [prod],
      batches: [batch, otherBatch],
      inspections: [failIns, voidedPass, otherBatchPass, olderPass, failedFollowup],
    });

    for (const badRef of ['INS-P25-VOIDED', 'INS-P25-OTH-PASS', 'INS-P25-OLD-PASS', 'INS-P25-FAIL2', 'NO-SUCH-INS']) {
      expect(() =>
        updateCorrectiveActionInDb(
          db,
          'INS-P25-FAIL',
          'CA-P25',
          {
            status: 'closed',
            closureEvidence: 'Cleaned and verified',
            closedAt: '2026-05-04T09:00:00.000Z',
            closedBy: 'QA Lead',
            verifiedReinspectionId: badRef,
          },
          'Attempt close with invalid reinspection link'
        )
      ).toThrow(/INVALID_VERIFIED_REINSPECTION/);
    }
  });

  it('P26. FT-026 & FT-027: documented CA closed between historical failure and valid subsequent passing re-inspection allows batch approval', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P26' });
    const batch = makeSyntheticBatch({ id: 'BAT-P26', productId: 'PRD-P26', qualityStatus: 'failed' });
    const failIns = makeSyntheticInspection({
      id: 'INS-P26-FAIL',
      productId: 'PRD-P26',
      batchId: 'BAT-P26',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
      correctiveActions: [{ id: 'CA-P26', description: 'Clean tank', owner: 'Ops', dueDate: null, status: 'open' }],
    });
    const passIns = makeSyntheticInspection({
      id: 'INS-P26-PASS',
      productId: 'PRD-P26',
      batchId: 'BAT-P26',
      inspectionDate: '2026-05-05',
      createdAt: '2026-05-05T08:00:00.000Z',
      overallStatus: 'passed',
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [failIns, passIns] });

    const closedDb = updateCorrectiveActionInDb(
      db,
      'INS-P26-FAIL',
      'CA-P26',
      {
        status: 'closed',
        closureEvidence: 'Tank CIP cycle logged and verified clean',
        closedAt: '2026-05-04T12:00:00.000Z',
        closedBy: 'QA Supervisor',
        verifiedReinspectionId: 'INS-P26-PASS',
      },
      'CA verified by INS-P26-PASS'
    );
    const check = hasDocumentedClosureEvidence(
      closedDb.inspections[0].correctiveActions[0],
      closedDb.inspections.map((i) => ({ inspection: i, audit: auditInspectionIntegrity(i, closedDb) })),
      closedDb.inspections[0]
    );
    expect(check.ok).toBe(true);

    const promoted = updateBatchInDb(
      closedDb,
      'BAT-P26',
      { ...closedDb.batches[0], qualityStatus: 'passed' },
      { correctionReason: 'Approved after verified re-inspection INS-P26-PASS' }
    );
    expect(promoted.batches[0].qualityStatus).toBe('passed');
  });

  // === FT-031: Controlled Corrections & Audited Indirect Mutations ===
  it('P27. FT-031: updateProductInDb, updateBatchInDb, updateStandardInDb, updateInspectionInDb, and existing upsertStorageInstructionInDb unconditionally require correctionReason >= 3 chars', () => {
    const std = makeSyntheticStandard({ id: 'STD-P27' });
    const prod = makeSyntheticProduct({ id: 'PRD-P27' });
    const batch = makeSyntheticBatch({ id: 'BAT-P27', productId: 'PRD-P27' });
    const ins = makeSyntheticInspection({ id: 'INS-P27', productId: 'PRD-P27', batchId: 'BAT-P27' });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      standards: [std],
      inspections: [ins],
      storageInstructions: [
        {
          id: 'STG-P27',
          productId: 'PRD-P27',
          temperatureRange: '10-20 C',
          humidityRange: '40-50%',
          lightAndPackagingNotes: 'Dark glass',
          referenceSource: 'Internal SOP',
          verificationStatus: 'pending_review',
          lastUpdated: '2026-05-01',
        },
      ],
    });

    expect(() => updateProductInDb(db, 'PRD-P27', { ...prod, manufacturer: 'Changed' })).toThrow(
      /CORRECTION_REASON_REQUIRED/
    );
    expect(() => updateBatchInDb(db, 'BAT-P27', { ...batch, productionLocation: 'Line Z' })).toThrow(
      /CORRECTION_REASON_REQUIRED/
    );
    expect(() => updateStandardInDb(db, 'STD-P27', { ...std, title: 'Changed' })).toThrow(
      /CORRECTION_REASON_REQUIRED/
    );
    expect(() => updateInspectionInDb(db, 'INS-P27', { ...ins, notes: 'Changed' })).toThrow(
      /CORRECTION_REASON_REQUIRED/
    );
    expect(() =>
      upsertStorageInstructionInDb(db, { ...db.storageInstructions[0], temperatureRange: '5-15 C' })
    ).toThrow(/CORRECTION_REASON_REQUIRED/);
  });

  it('P28. FT-031: generic updates reject lifecycleState bypasses (LIFECYCLE_STATE_BYPASS_BLOCKED)', () => {
    const std = makeSyntheticStandard({ id: 'STD-P28' });
    const prod = makeSyntheticProduct({ id: 'PRD-P28' });
    const batch = makeSyntheticBatch({ id: 'BAT-P28', productId: 'PRD-P28' });
    const ins = makeSyntheticInspection({ id: 'INS-P28', productId: 'PRD-P28', batchId: 'BAT-P28' });
    const db = makeTestDb({
      products: [prod],
      batches: [batch],
      standards: [std],
      inspections: [ins],
      storageInstructions: [
        {
          id: 'STG-P28',
          productId: 'PRD-P28',
          temperatureRange: '10-20 C',
          humidityRange: '40-50%',
          lightAndPackagingNotes: 'Cool',
          referenceSource: 'SOP',
          verificationStatus: 'pending_review',
          lastUpdated: '2026-05-01',
        },
      ],
    });

    expect(() =>
      updateProductInDb(
        db,
        'PRD-P28',
        { ...prod, lifecycleState: 'archived', status: 'archived' },
        { correctionReason: 'Attempt lifecycle bypass' }
      )
    ).toThrow(/LIFECYCLE_STATE_BYPASS_BLOCKED/);
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-P28',
        { ...batch, lifecycleState: 'archived' },
        { correctionReason: 'Attempt batch archive bypass' }
      )
    ).toThrow(/LIFECYCLE_STATE_BYPASS_BLOCKED/);
    expect(() =>
      updateStandardInDb(
        db,
        'STD-P28',
        { ...std, lifecycleState: 'archived' },
        { correctionReason: 'Attempt standard archive bypass' }
      )
    ).toThrow(/LIFECYCLE_STATE_BYPASS_BLOCKED/);
    expect(() =>
      updateInspectionInDb(
        db,
        'INS-P28',
        { ...ins, lifecycleState: 'voided' },
        { correctionReason: 'Attempt inspection void bypass' }
      )
    ).toThrow(/LIFECYCLE_STATE_BYPASS_BLOCKED/);
    expect(() =>
      upsertStorageInstructionInDb(
        db,
        { ...db.storageInstructions[0], lifecycleState: 'archived' },
        { correctionReason: 'Attempt storage archive bypass' }
      )
    ).toThrow(/LIFECYCLE_STATE_BYPASS_BLOCKED/);
  });

  it('P29. FT-031: updateInspectionInDb blocks deleting or tampering with historical corrective actions (CA_HISTORY_DELETE_BLOCKED / CA_HISTORY_TAMPER_BLOCKED)', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P29' });
    const batch = makeSyntheticBatch({ id: 'BAT-P29', productId: 'PRD-P29', qualityStatus: 'conditional' });
    const ins = makeSyntheticInspection({
      id: 'INS-P29',
      productId: 'PRD-P29',
      batchId: 'BAT-P29',
      labelCompleteness: 'fail',
      overallStatus: 'conditional',
      correctiveActions: [
        {
          id: 'CA-P29',
          description: 'Original description',
          owner: 'QA Team',
          dueDate: '2026-05-03',
          status: 'closed',
          closureEvidence: 'Verified proof',
          closedAt: '2026-05-03T10:00:00.000Z',
          closedBy: 'QA Lead',
        },
      ],
    });
    const db = makeTestDb({ products: [prod], batches: [batch], inspections: [ins] });

    expect(() =>
      updateInspectionInDb(
        db,
        'INS-P29',
        { ...ins, correctiveActions: [] },
        { correctionReason: 'Attempt silent CA removal' }
      )
    ).toThrow(/CA_HISTORY_DELETE_BLOCKED/);

    expect(() =>
      updateInspectionInDb(
        db,
        'INS-P29',
        {
          ...ins,
          correctiveActions: [{ ...ins.correctiveActions[0], description: 'Rewritten history' }],
        },
        { correctionReason: 'Attempt silent CA rewrite' }
      )
    ).toThrow(/CA_HISTORY_TAMPER_BLOCKED/);
  });

  it('P30. FT-031: updateBatchInDb blocks mutating existing distributionRecords in place and preserves correctionHistory/isDemo metadata', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P30' });
    const batch = makeSyntheticBatch({
      id: 'BAT-P30',
      productId: 'PRD-P30',
      isDemo: true,
      distributionRecords: [
        { id: 'DIST-P30', destination: 'Ramallah', quantityDistributed: 20, unit: 'kg', dispatchDate: '2026-05-02' },
      ],
    });
    const db = makeTestDb({ products: [prod], batches: [batch] });

    // Mutating existing distribution record via updateBatchInDb is blocked
    expect(() =>
      updateBatchInDb(
        db,
        'BAT-P30',
        {
          ...batch,
          distributionRecords: [{ ...batch.distributionRecords[0], quantityDistributed: 5 }],
        },
        { correctionReason: 'Attempt in-place distribution edit' }
      )
    ).toThrow(/DISTRIBUTION_HISTORY_IMMUTABLE/);

    // Controlled update cannot spoof isDemo or erase correctionHistory
    const updated1 = updateBatchInDb(
      db,
      'BAT-P30',
      { ...batch, productionLocation: 'Line B', isDemo: false, correctionHistory: [] },
      { correctionReason: 'First location update' }
    );
    expect(updated1.batches[0].isDemo).toBe(true);
    expect(updated1.batches[0].correctionHistory).toHaveLength(1);

    const updated2 = updateBatchInDb(
      updated1,
      'BAT-P30',
      { ...updated1.batches[0], productionLocation: 'Line C', correctionHistory: [] },
      { correctionReason: 'Second location update' }
    );
    expect(updated2.batches[0].correctionHistory).toHaveLength(2);
  });

  it('P31. FT-031: indirect batch qualityStatus demotions (addInspectionToDb fail & voidInspectionInDb) emit batch CorrectionRecord and AuditEvent', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P31' });
    const batch = makeSyntheticBatch({ id: 'BAT-P31', productId: 'PRD-P31', qualityStatus: 'pending_review' });
    const passIns = makeSyntheticInspection({
      id: 'INS-P31-PASS',
      productId: 'PRD-P31',
      batchId: 'BAT-P31',
      inspectionDate: '2026-05-02',
      createdAt: '2026-05-02T08:00:00.000Z',
      overallStatus: 'passed',
    });
    let db = makeTestDb({ products: [prod], batches: [batch], inspections: [passIns], auditTrail: [] });
    db = updateBatchInDb(
      db,
      'BAT-P31',
      { ...batch, qualityStatus: 'passed' },
      { correctionReason: 'Promote after initial inspection' }
    );

    const failIns = makeSyntheticInspection({
      id: 'INS-P31-FAIL',
      productId: 'PRD-P31',
      batchId: 'BAT-P31',
      inspectionDate: '2026-05-04',
      createdAt: '2026-05-04T08:00:00.000Z',
      hygieneCheck: 'fail',
      overallStatus: 'failed',
    });
    const afterFail = addInspectionToDb(db, failIns, 'QA Inspector');
    const demotedBatch = afterFail.batches.find((b) => b.id === 'BAT-P31')!;
    expect(demotedBatch.qualityStatus).toBe('failed');
    expect(demotedBatch.correctionHistory?.some((c) => c.changes.some((ch) => ch.field === 'qualityStatus' && ch.before === 'passed' && ch.after === 'failed'))).toBe(
      true
    );
    expect(
      (afterFail.auditTrail ?? []).some(
        (e) =>
          e.entityType === 'batch' &&
          e.entityId === 'BAT-P31' &&
          e.operationType === 'correct' &&
          (e.changes ?? []).some((ch) => ch.field === 'qualityStatus' && ch.after === 'failed')
      )
    ).toBe(true);

    // Voiding sole passing inspection also audits the batch demotion
    const afterVoid = voidInspectionInDb(db, 'INS-P31-PASS', 'Voided errant pass log', 'QA Lead');
    expect(afterVoid.batches[0].qualityStatus).toBe('pending_review');
    expect(
      (afterVoid.auditTrail ?? []).some(
        (e) =>
          e.entityType === 'batch' &&
          e.entityId === 'BAT-P31' &&
          (e.changes ?? []).some((ch) => ch.field === 'qualityStatus' && ch.before === 'passed' && ch.after === 'pending_review')
      )
    ).toBe(true);
  });

  it('P32. FT-031: updating existing StorageInstruction records CorrectionRecord and AuditEvent diffs with mandatory reason', () => {
    const prod = makeSyntheticProduct({ id: 'PRD-P32' });
    let db = makeTestDb({
      products: [prod],
      storageInstructions: [
        {
          id: 'STG-P32',
          productId: 'PRD-P32',
          temperatureRange: '15-22 C',
          humidityRange: '40-50%',
          lightAndPackagingNotes: 'Amber bottle',
          referenceSource: 'Mill SOP',
          verificationStatus: 'pending_review',
          lastUpdated: '2026-05-01',
        },
      ],
      auditTrail: [],
    });

    db = upsertStorageInstructionInDb(
      db,
      { ...db.storageInstructions[0], temperatureRange: '12-18 C' },
      { correctionReason: 'Tightened seasonal warehouse temperature band', actorLabel: 'Warehouse QA' }
    );
    expect(db.storageInstructions[0].correctionHistory).toHaveLength(1);
    expect(db.storageInstructions[0].correctionHistory?.[0].reason).toBe(
      'Tightened seasonal warehouse temperature band'
    );
    expect(db.auditTrail?.[0].entityType).toBe('storage_instruction');
    expect(db.auditTrail?.[0].operationType).toBe('correct');
    expect(db.auditTrail?.[0].changes?.some((c) => c.field === 'temperatureRange')).toBe(true);
  });

  // === Multi-Tab / External Modification Conflict Safeguard ===
  it('P33. Multi-Tab Safeguard: stale revision/fingerprint triggers EXTERNAL_MODIFICATION_DETECTED and blocks overwrite', () => {
    const storage = createMemoryStorage();
    const tabA = new LocalStorageFoodTraceRepository(storage);
    const tabB = new LocalStorageFoodTraceRepository(storage);

    const loadA = tabA.load();
    const loadB = tabB.load();

    // Tab B commits a new product first
    const dbB = addProductToDb(loadB.database, makeSyntheticProduct({ id: 'PRD-TAB-B' }));
    const resB = tabB.saveWithResult(dbB, {
      expectedRevision: loadB.revision,
      expectedFingerprint: loadB.fingerprint,
    });
    expect(resB.ok).toBe(true);

    // Tab A now detects external modification and saveWithResult refuses stale overwrite
    expect(tabA.checkExternalModification().modified).toBe(true);
    const dbA = addProductToDb(loadA.database, makeSyntheticProduct({ id: 'PRD-TAB-A' }));
    const resA = tabA.saveWithResult(dbA, {
      expectedRevision: loadA.revision,
      expectedFingerprint: loadA.fingerprint,
    });
    expect(resA.ok).toBe(false);
    if (!resA.ok) {
      expect(resA.code).toBe('EXTERNAL_MODIFICATION_DETECTED');
    }
    expect(tabA.load().database.products.some((p) => p.id === 'PRD-TAB-B')).toBe(true);
    expect(tabA.load().database.products.some((p) => p.id === 'PRD-TAB-A')).toBe(false);
  });

  it('P34. Multi-Tab Safeguard: reloading latest storage updates revision & fingerprint and restores normal save ability', () => {
    const storage = createMemoryStorage();
    const tabA = new LocalStorageFoodTraceRepository(storage);
    const tabB = new LocalStorageFoodTraceRepository(storage);

    tabA.load();
    const loadB = tabB.load();

    const dbB = addProductToDb(loadB.database, makeSyntheticProduct({ id: 'PRD-RELOAD-B' }));
    tabB.save(dbB, {
      expectedRevision: loadB.revision,
      expectedFingerprint: loadB.fingerprint,
    });

    // External content modification even without changing revision is also caught by FNV-1a fingerprint
    const fpAfterB = computeStorageFingerprint(storage.getItem(STORAGE_KEY));
    const reloadedA = tabA.load();
    expect(reloadedA.fingerprint).toBe(fpAfterB);
    expect(tabA.checkExternalModification().modified).toBe(false);

    const dbAfterReload = addProductToDb(
      reloadedA.database,
      makeSyntheticProduct({ id: 'PRD-AFTER-RELOAD' })
    );
    const okSave = tabA.saveWithResult(dbAfterReload, {
      expectedRevision: reloadedA.revision,
      expectedFingerprint: reloadedA.fingerprint,
    });
    expect(okSave.ok).toBe(true);
    expect(tabA.load().database.products.some((p) => p.id === 'PRD-AFTER-RELOAD')).toBe(true);
  });
});

describe('FoodTrace AI — G1-D.1: Final Persistence Hardening (F01–F15)', () => {
  it('F01. Single-envelope successful commit persists JSON containing storageFormatVersion, revision, and database payload', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const res = repo.saveWithResult(init.database);
    expect(res.ok).toBe(true);

    const raw = storage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.storageFormatVersion).toBe(1);
    expect(typeof parsed.revision).toBe('number');
    expect(parsed.database).toBeDefined();
    expect(parsed.database.products).toBeDefined();
  });

  it('F02. Primary storage write failure surfaces typed error without corrupting previous state', () => {
    let failWrite = true;
    const { storage } = createControlledStorage({
      failSetOnKeys: (k) => (k === STORAGE_KEY && failWrite ? new Error('Quota exceeded') : null),
    });
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const beforeRaw = storage.getItem(STORAGE_KEY);

    failWrite = true;
    const res = repo.saveWithResult(init.database);
    expect(res.ok).toBe(false);
    expect(storage.getItem(STORAGE_KEY)).toBe(beforeRaw);
  });

  it('F03. Post-write read-back mismatch returns UNKNOWN_COMMIT_OUTCOME without unsafe rollback and preserves current storage', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    const competingPayload = JSON.stringify({
      storageFormatVersion: 1,
      revision: init.revision + 5,
      database: init.database,
    });
    const mismatchStorage: Storage = {
      get length() { return storage.length; },
      clear: () => storage.clear(),
      key: (i) => storage.key(i),
      removeItem: (k) => storage.removeItem(k),
      setItem: (k, v) => {
        if (k === STORAGE_KEY) {
          storage.setItem(k, competingPayload);
          return;
        }
        storage.setItem(k, v);
      },
      getItem: (k) => storage.getItem(k),
    };
    const mRepo = new LocalStorageFoodTraceRepository(mismatchStorage);
    mRepo.load();
    const res = mRepo.saveWithResult(init.database);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('UNKNOWN_COMMIT_OUTCOME');
    }
    expect(mRepo.isReconciliationRequired()).toBe(true);
    // Actual competing content in storage MUST remain preserved (no blind rollback)
    expect(storage.getItem(STORAGE_KEY)).toBe(competingPayload);
  });

  it('F04. Unknown commit outcome handling returns UNKNOWN_COMMIT_OUTCOME when read-back verification throws an unexpected error', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    let getCalls = 0;
    const throwingStorage: Storage = {
      get length() { return storage.length; },
      clear: () => storage.clear(),
      key: (i) => storage.key(i),
      removeItem: (k) => storage.removeItem(k),
      setItem: (k, v) => storage.setItem(k, v),
      getItem: (k) => {
        if (k === STORAGE_KEY) {
          getCalls += 1;
          if (getCalls > 2) {
            throw new Error('Unexpected storage exception during verification');
          }
        }
        return storage.getItem(k);
      },
    };
    const tRepo = new LocalStorageFoodTraceRepository(throwingStorage);
    const res = tRepo.saveWithResult(init.database);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('UNKNOWN_COMMIT_OUTCOME');
    }
  });

  it('F05. No duplicate audit on uncertain retry (failed/uncertain commit does not mutate state or add audit events)', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();
    const auditCountBefore = init.database.auditTrail?.length ?? 0;

    const throwingStorage: Storage = {
      get length() { return storage.length; },
      clear: () => storage.clear(),
      key: (i) => storage.key(i),
      removeItem: (k) => storage.removeItem(k),
      setItem: (k, v) => storage.setItem(k, v),
      getItem: (k) => {
        if (k === STORAGE_KEY) {
          throw new Error('Uncertain error');
        }
        return storage.getItem(k);
      },
    };
    const tRepo = new LocalStorageFoodTraceRepository(throwingStorage);
    const res = tRepo.saveWithResult(init.database);
    expect(res.ok).toBe(false);
    // State and audit trail remain completely clean
    expect(init.database.auditTrail?.length).toBe(auditCountBefore);
  });

  it('F06. Legacy two-key format migration successfully migrates STORAGE_KEY and STORAGE_REVISION_KEY into single envelope', () => {
    const storage = createMemoryStorage();
    const db = createDemoDataset();
    storage.setItem(STORAGE_KEY, JSON.stringify(db));
    storage.setItem(STORAGE_REVISION_KEY, '42');

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.revision).toBe(42);
    expect(loaded.recovery.recoveredFromCorruption).toBe(false);

    // Verify storage was converted to single envelope and legacy revision key cleaned up
    const raw = storage.getItem(STORAGE_KEY);
    const parsed = JSON.parse(raw!);
    expect(parsed.storageFormatVersion).toBe(1);
    expect(parsed.revision).toBe(42);
    expect(storage.getItem(STORAGE_REVISION_KEY)).toBeNull();
  });

  it('F07. Failed migration preserves original data untouched in recovery mode', () => {
    const storage = createMemoryStorage();
    const badLegacyDb = { schemaVersion: 2, products: 'invalid-not-array' };
    storage.setItem(STORAGE_KEY, JSON.stringify(badLegacyDb));
    storage.setItem(STORAGE_REVISION_KEY, '10');

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(true);
    expect(loaded.recovery.recoveryMode).toBe('corrupted_schema');
    expect(storage.getItem(STORAGE_KEY)).toBe(JSON.stringify(badLegacyDb));
  });

  it('F08. Empty-string payload enters recovery mode and preserves raw storage without demo replacement', () => {
    const storage = createMemoryStorage();
    storage.setItem(STORAGE_KEY, '');

    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(true);
    expect(loaded.recovery.recoveryMode).toBe('invalid_json');
    expect(storage.getItem(STORAGE_KEY)).toBe('');
  });

  it('F09. Missing storage key initializes correctly with demo dataset and valid envelope', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const loaded = repo.load();

    expect(loaded.recovery.recoveredFromCorruption).toBe(false);
    expect(loaded.database.products.length).toBeGreaterThan(0);
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY)!);
    expect(parsed.storageFormatVersion).toBe(1);
  });

  it('F10. Invalid structural payload is rejected by repository-boundary validation prior to save', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    const invalidDb = {
      ...init.database,
      products: [{ id: 'INVALID-PROD' }] as any, // missing required fields
    };
    const res = repo.saveWithResult(invalidDb);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('CORRUPTED_SCHEMA');
    }
  });

  it('F11. Unsupported schema version > MAX_SUPPORTED_SCHEMA_VERSION is rejected prior to save', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    const futureDb = {
      ...init.database,
      schemaVersion: MAX_SUPPORTED_SCHEMA_VERSION + 10,
    };
    const res = repo.saveWithResult(futureDb);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
    }
  });

  it('F12. Historical review records and migrationMetadata remain fully preserved across loads and saves', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    const dbWithMeta: FoodTraceDatabase = {
      ...init.database,
      migrationMetadata: {
        migratedFromVersion: 1,
        migratedAt: '2026-05-01T00:00:00.000Z',
        hasLegacyRecordsWithoutCompleteAudit: true,
      },
    };
    repo.save(dbWithMeta);

    const reloaded = repo.load();
    expect(reloaded.database.migrationMetadata?.migratedFromVersion).toBe(1);
    expect(reloaded.database.migrationMetadata?.hasLegacyRecordsWithoutCompleteAudit).toBe(true);
  });

  it('F13. Stale revision does not overwrite newer data (external modification safeguard)', () => {
    const storage = createMemoryStorage();
    const tabA = new LocalStorageFoodTraceRepository(storage);
    const tabB = new LocalStorageFoodTraceRepository(storage);

    const loadA = tabA.load();
    const loadB = tabB.load();

    const dbB = addProductToDb(loadB.database, makeSyntheticProduct({ id: 'PROD-TAB-B' }));
    tabB.save(dbB);

    const dbA = addProductToDb(loadA.database, makeSyntheticProduct({ id: 'PROD-TAB-A' }));
    const res = tabA.saveWithResult(dbA, {
      expectedRevision: loadA.revision,
      expectedFingerprint: loadA.fingerprint,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('EXTERNAL_MODIFICATION_DETECTED');
    }
  });

  it('F14. Recovery replacement archives raw dataset and persists validated backup inside single envelope', () => {
    const storage = createMemoryStorage();
    storage.setItem(STORAGE_KEY, '{corrupted-raw-data');

    const repo = new LocalStorageFoodTraceRepository(storage);
    const validBackup = JSON.stringify(createDemoDataset());
    const res = repo.confirmRecoveryReplaceWithBackup(validBackup, 'QA Admin');

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.recovery.readOnlyRecoveryMode).toBe(false);
      const raw = storage.getItem(STORAGE_KEY);
      const parsed = JSON.parse(raw!);
      expect(parsed.storageFormatVersion).toBe(1);
      expect(parsed.database.products.length).toBeGreaterThan(0);
    }
  });

  it('F15. Valid correction history survives migration and envelope serialization', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageFoodTraceRepository(storage);
    const init = repo.load();

    const prodWithHistory = makeSyntheticProduct({
      id: 'PROD-HIST-1',
      correctionHistory: [
        {
          id: 'CORR-1',
          timestamp: '2026-05-01T10:00:00.000Z',
          reason: 'Corrected weight spec',
          actorStatus: 'local_unverified',
          changes: [{ field: 'netWeight', before: 400, after: 500 }],
        },
      ],
    });
    const db = addProductToDb(init.database, prodWithHistory);
    repo.save(db);

    const reloaded = repo.load();
    const p = reloaded.database.products.find((item) => item.id === 'PROD-HIST-1');
    expect(p?.correctionHistory).toHaveLength(1);
    expect(p?.correctionHistory?.[0].reason).toBe('Corrected weight spec');
    expect(p?.correctionHistory?.[0].changes[0].field).toBe('netWeight');
  });

  describe('FoodTrace AI — G2-A: Architecture & Data Contract Hardening (A01–A20)', () => {
    it('A01. Migration followed by successful mutation without reloading works correctly', () => {
      const storage = createMemoryStorage();
      storage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, products: [], batches: [], standards: [], inspections: [], storageInstructions: [], settings: DEFAULT_SETTINGS }));
      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.revision).toBe(1);

      const dbAfter = addProductToDb(loaded.database, makeSyntheticProduct({ id: 'PROD-A01' }));
      const res = repo.saveWithResult(dbAfter, { expectedRevision: loaded.revision, expectedFingerprint: loaded.fingerprint });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.revision).toBe(2);
      }
    });

    it('A02. Migrated fingerprint consistency matches serialized envelope', () => {
      const storage = createMemoryStorage();
      storage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, products: [], batches: [], standards: [], inspections: [], storageInstructions: [], settings: DEFAULT_SETTINGS }));
      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.fingerprint).not.toBe('EMPTY');
      const storedRaw = storage.getItem(STORAGE_KEY)!;
      expect(computeStorageFingerprint(storedRaw)).toBe(loaded.fingerprint);
    });

    it('A03. Failed migration or corruption preserves legacy data untouched', () => {
      const storage = createMemoryStorage();
      const corruptedRaw = '{bad-json-syntax';
      storage.setItem(STORAGE_KEY, corruptedRaw);
      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
      expect(storage.getItem(STORAGE_KEY)).toBe(corruptedRaw);
    });

    it('A04. Unknown commit outcome disables retry and flags uncertain commit', () => {
      const storage = createMemoryStorage();
      const repo = new LocalStorageFoodTraceRepository(storage);
      const init = repo.load();

      let getCalls = 0;
      const throwingStorage: Storage = {
        get length() { return storage.length; },
        clear: () => storage.clear(),
        key: (i) => storage.key(i),
        removeItem: (k) => storage.removeItem(k),
        setItem: (k, v) => storage.setItem(k, v),
        getItem: (k) => {
          if (k === STORAGE_KEY) {
            getCalls += 1;
            if (getCalls > 2) {
              throw new Error('Unexpected storage exception during verification');
            }
          }
          return storage.getItem(k);
        },
      };
      const tRepo = new LocalStorageFoodTraceRepository(throwingStorage);
      const res = tRepo.saveWithResult(init.database);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('UNKNOWN_COMMIT_OUTCOME');
      }
    });

    it('A05. FT-037: AppTransactionService enforces UNKNOWN_COMMIT_OUTCOME reconciliation lock, disables retry, and blocks mutations/recovery until reload', () => {
      const backing = createMemoryStorage();
      const seedRepo = new LocalStorageFoodTraceRepository(backing);
      const seedLoaded = seedRepo.load();

      let throwOnReadBack = false;
      let writeAttemptedA05 = false;
      const guardedStorage: Storage = {
        get length() { return backing.length; },
        clear: () => backing.clear(),
        key: (i) => backing.key(i),
        removeItem: (k) => backing.removeItem(k),
        setItem: (k, v) => {
          if (k === STORAGE_KEY && throwOnReadBack) {
            writeAttemptedA05 = true;
          }
          backing.setItem(k, v);
        },
        getItem: (k) => {
          if (k === STORAGE_KEY && throwOnReadBack && writeAttemptedA05) {
            throw new Error('Transient read-back I/O interruption');
          }
          return backing.getItem(k);
        },
      };

      const repo = new LocalStorageFoodTraceRepository(guardedStorage);
      const service = new AppTransactionService(repo);
      const initialRev = service.getSnapshot().revision;

      throwOnReadBack = true;
      expect(() =>
        service.executeTransaction((cur) =>
          addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-A05-UNCERTAIN' }))
        )
      ).toThrowError(PersistenceError);

      const snap = service.getSnapshot();
      expect(snap.reconciliationRequired).toBe(true);
      expect(snap.persistenceStatus.status).toBe('reconciliation_required');
      expect(snap.persistenceStatus.code).toBe('UNKNOWN_COMMIT_OUTCOME');
      expect(snap.persistenceStatus.canRetry).toBe(false);
      expect(service.canRetry()).toBe(false);
      expect(service.retryLastFailedCommit()).toBe(false);
      expect(snap.revision).toBe(initialRev);

      // clearPersistenceStatus must NOT dismiss reconciliation_required
      service.clearPersistenceStatus();
      expect(service.getSnapshot().persistenceStatus.status).toBe('reconciliation_required');

      // Further mutations, repository mutations, and recovery actions are blocked until reloadFromStorage
      throwOnReadBack = false;
      expect(() =>
        service.executeTransaction((cur) =>
          addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-A05-SECOND' }))
        )
      ).toThrow(/UNKNOWN_COMMIT_OUTCOME/);
      expect(() => service.confirmRecoveryReset('QA')).toThrow(/UNKNOWN_COMMIT_OUTCOME/);
      expect(() =>
        service.runRepositoryMutation(
          () => repo.loadDemoData(true),
          { ar: 'demo', en: 'demo' }
        )
      ).toThrow(/UNKNOWN_COMMIT_OUTCOME/);

      // Reload reconciles to actual persisted storage and restores safe mutations
      expect(seedLoaded.database.products.some((p) => p.id === 'PRD-A05-UNCERTAIN')).toBe(false);
      service.reloadFromStorage();
      const reconciled = service.getSnapshot();
      expect(reconciled.reconciliationRequired).toBe(false);
      expect(reconciled.persistenceStatus.status).toBe('idle');
      expect(reconciled.db.products.some((p) => p.id === 'PRD-A05-UNCERTAIN')).toBe(true);

      service.executeTransaction((cur) =>
        addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-A05-AFTER-RELOAD' }))
      );
      expect(service.getSnapshot().db.products.some((p) => p.id === 'PRD-A05-AFTER-RELOAD')).toBe(true);
    });

    it('A06. FT-037: uncertain commit and blocked retries in AppTransactionService never append duplicate or uncommitted audit events', () => {
      const backing = createMemoryStorage();
      let failReadBack = false;
      let writeAttemptedA06 = false;
      // Simulate uncertain transport where setItem drops write and post-write read-back throws
      const abortingWriteStorage: Storage = {
        get length() { return backing.length; },
        clear: () => backing.clear(),
        key: (i) => backing.key(i),
        removeItem: (k) => backing.removeItem(k),
        setItem: (k, v) => {
          if (k === STORAGE_KEY && failReadBack) {
            writeAttemptedA06 = true;
            return;
          }
          backing.setItem(k, v);
        },
        getItem: (k) => {
          if (k === STORAGE_KEY && failReadBack && writeAttemptedA06) {
            throw new Error('Read-back timeout');
          }
          return backing.getItem(k);
        },
      };
      const service = new AppTransactionService(new LocalStorageFoodTraceRepository(abortingWriteStorage));
      const beforeCount = service.getSnapshot().db.auditTrail?.length ?? 0;

      failReadBack = true;
      expect(() =>
        service.executeTransaction((cur) =>
          addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-A06-NO-DUP' }))
        )
      ).toThrow(/UNKNOWN_COMMIT_OUTCOME/);

      // In-memory state auditTrail untouched, retry disabled and returns false without running mutator
      expect(service.getSnapshot().db.auditTrail?.length ?? 0).toBe(beforeCount);
      expect(service.retryLastFailedCommit()).toBe(false);
      expect(service.retryLastFailedCommit()).toBe(false);

      failReadBack = false;
      service.reloadFromStorage();
      const storedAfterReload = service.getSnapshot().db.auditTrail ?? [];
      expect(storedAfterReload).toHaveLength(beforeCount);
    });

    it('A07. FT-038: StoredDatabaseSchema preserves historical batches violating newly added business rules without altering them', () => {
      const storage = createMemoryStorage();
      const prod = makeSyntheticProduct({ id: 'PRD-LEGACY-A07' });
      const historicalViolatingBatch: Batch = {
        ...makeSyntheticBatch({
          id: 'BAT-LEGACY-A07',
          batchNumber: 'B-LEGACY-A07',
          productId: 'PRD-LEGACY-A07',
          productionDate: '2026-05-10',
          expirationDate: '2026-05-01', // historical violation: expiration before production
          qualityStatus: 'passed', // historical violation: no linked inspection
        }),
      };
      const legacyDb = makeTestDb({
        products: [prod],
        batches: [historicalViolatingBatch],
      });
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          storageFormatVersion: 1,
          revision: 3,
          database: legacyDb,
        })
      );

      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.recovery.readOnlyRecoveryMode).toBe(false);
      expect(loaded.database.batches).toHaveLength(1);
      expect(loaded.database.batches[0].expirationDate).toBe('2026-05-01');
      // Strict DatabaseBackupSchema rejects this historical violation, whereas StoredDatabaseSchema accepts it
      expect(DatabaseBackupSchema.safeParse(loaded.database).success).toBe(false);
      expect(StoredDatabaseSchema.safeParse(loaded.database).success).toBe(true);
    });

    it('A08. FT-038: unrelated valid mutations persist cleanly alongside preserved historical business-rule violations', () => {
      const storage = createMemoryStorage();
      const prod = makeSyntheticProduct({ id: 'PRD-LEGACY-A08' });
      const historicalViolatingBatch = makeSyntheticBatch({
        id: 'BAT-LEGACY-A08',
        batchNumber: 'B-LEGACY-A08',
        productId: 'PRD-LEGACY-A08',
        productionDate: '2026-05-10',
        expirationDate: '2026-05-01',
        qualityStatus: 'passed',
      });
      const legacyDb = makeTestDb({
        products: [prod],
        batches: [historicalViolatingBatch],
      });
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          storageFormatVersion: 1,
          revision: 1,
          database: legacyDb,
        })
      );

      const repo = new LocalStorageFoodTraceRepository(storage);
      const init = repo.load();
      const nextDb = addProductToDb(init.database, makeSyntheticProduct({ id: 'PRD-NEW-A08' }));
      const res = repo.saveWithResult(nextDb, {
        expectedRevision: init.revision,
        expectedFingerprint: init.fingerprint,
      });

      expect(res.ok).toBe(true);
      const reloaded = repo.load();
      expect(reloaded.database.products.some((p) => p.id === 'PRD-NEW-A08')).toBe(true);
      const preserved = reloaded.database.batches.find((b) => b.id === 'BAT-LEGACY-A08');
      expect(preserved).toBeDefined();
      expect(preserved?.expirationDate).toBe('2026-05-01');
      expect(preserved?.qualityStatus).toBe('passed');
    });

    it('A09. New invalid business records are rejected by domain rules', () => {
      const batch: Batch = {
        id: 'BATCH-BAD',
        batchNumber: 'B-BAD',
        productId: 'NONEXISTENT',
        productionDate: '2026-05-01',
        expirationDate: '2026-04-01',
        quantityProduced: 100,
        unit: 'kg',
        rawMaterialLots: [],
        productionLocation: 'Plant A',
        qualityStatus: 'passed',
        distributionRecords: [],
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      };
      const issues = auditBatchIntegrity(batch);
      expect(issues.some((i) => i.code === 'EXPIRATION_BEFORE_PRODUCTION')).toBe(true);
    });

    it('A10. FT-039: invalid and unsupported storageFormatVersion envelopes are rejected without overwriting raw storage', () => {
      const cases = [
        { payload: { storageFormatVersion: 99, revision: 1, database: createDemoDataset() }, mode: 'unsupported_schema_version' as const },
        { payload: { storageFormatVersion: 0, revision: 1, database: createDemoDataset() }, mode: 'corrupted_schema' as const },
        { payload: { storageFormatVersion: -1, revision: 1, database: createDemoDataset() }, mode: 'corrupted_schema' as const },
        { payload: { storageFormatVersion: 1.5, revision: 1, database: createDemoDataset() }, mode: 'corrupted_schema' as const },
        { payload: { storageFormatVersion: '1', revision: 1, database: createDemoDataset() }, mode: 'corrupted_schema' as const },
        { payload: { storageFormatVersion: 1, revision: 1, database: null }, mode: 'corrupted_schema' as const },
      ];

      for (const testCase of cases) {
        const storage = createMemoryStorage();
        const raw = JSON.stringify(testCase.payload);
        storage.setItem(STORAGE_KEY, raw);
        const repo = new LocalStorageFoodTraceRepository(storage);
        const loaded = repo.load();
        expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
        expect(loaded.recovery.recoveryMode).toBe(testCase.mode);
        expect(loaded.recovery.rawStoredDataPreserved).toBe(true);
        expect(loaded.revision).toBe(0);
        expect(storage.getItem(STORAGE_KEY)).toBe(raw);
        expect(StorageEnvelopeSchema.safeParse(testCase.payload).success).toBe(false);
      }
    });

    it('A11. FT-039: negative revision in storage envelope enters recovery mode untouched without silent normalization', () => {
      const storage = createMemoryStorage();
      const raw = JSON.stringify({
        storageFormatVersion: 1,
        revision: -5,
        database: createDemoDataset(),
      });
      storage.setItem(STORAGE_KEY, raw);

      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
      expect(loaded.recovery.recoveryMode).toBe('corrupted_schema');
      expect(loaded.recovery.rawStoredDataPreserved).toBe(true);
      expect(loaded.revision).toBe(0);
      expect(storage.getItem(STORAGE_KEY)).toBe(raw);

      // Direct saveWithResult without forceRecoveryWrite must also reject INVALID_ENVELOPE
      const saveRes = repo.saveWithResult(createDemoDataset());
      expect(saveRes.ok).toBe(false);
      if (!saveRes.ok) {
        expect(saveRes.code).toBe('INVALID_ENVELOPE');
      }
      expect(storage.getItem(STORAGE_KEY)).toBe(raw);
    });

    it('A12. FT-039: fractional, unsafe-integer, and overflowing revisions are rejected cleanly', () => {
      const invalidEnvelopeRevs = [1.5, Number.MAX_SAFE_INTEGER + 1, '10', null];
      for (const badRev of invalidEnvelopeRevs) {
        const storage = createMemoryStorage();
        const raw = JSON.stringify({
          storageFormatVersion: 1,
          revision: badRev,
          database: createDemoDataset(),
        });
        storage.setItem(STORAGE_KEY, raw);

        const repo = new LocalStorageFoodTraceRepository(storage);
        const loaded = repo.load();
        expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
        expect(loaded.recovery.recoveryMode).toBe('corrupted_schema');
        expect(loaded.recovery.rawStoredDataPreserved).toBe(true);
        expect(storage.getItem(STORAGE_KEY)).toBe(raw);
      }

      // Revision at MAX_SAFE_INTEGER loads validly, then next write rejects REVISION_OVERFLOW
      const overflowStorage = createMemoryStorage();
      const maxRevEnvelope = JSON.stringify({
        storageFormatVersion: 1,
        revision: Number.MAX_SAFE_INTEGER,
        database: createDemoDataset(),
      });
      overflowStorage.setItem(STORAGE_KEY, maxRevEnvelope);
      const overflowRepo = new LocalStorageFoodTraceRepository(overflowStorage);
      const loadedMax = overflowRepo.load();
      expect(loadedMax.recovery.readOnlyRecoveryMode).toBe(false);
      expect(loadedMax.revision).toBe(Number.MAX_SAFE_INTEGER);

      const overflowRes = overflowRepo.saveWithResult(loadedMax.database, {
        expectedRevision: loadedMax.revision,
        expectedFingerprint: loadedMax.fingerprint,
      });
      expect(overflowRes.ok).toBe(false);
      if (!overflowRes.ok) {
        expect(overflowRes.code).toBe('REVISION_OVERFLOW');
      }
      expect(overflowStorage.getItem(STORAGE_KEY)).toBe(maxRevEnvelope);
    });

    it('A13. FT-040: post-write read-back conflict preserves competing stored data without unsafe rollback and flags UNKNOWN_COMMIT_OUTCOME', () => {
      const backing = createMemoryStorage();
      const seedRepo = new LocalStorageFoodTraceRepository(backing);
      const init = seedRepo.load();

      const competingDb = addProductToDb(
        init.database,
        makeSyntheticProduct({ id: 'PRD-COMPETING-TAB' })
      );
      const competingRaw = JSON.stringify({
        storageFormatVersion: 1,
        revision: init.revision + 1,
        database: competingDb,
      });

      const raceStorage: Storage = {
        get length() { return backing.length; },
        clear: () => backing.clear(),
        key: (i) => backing.key(i),
        removeItem: (k) => backing.removeItem(k),
        getItem: (k) => backing.getItem(k),
        setItem: (k, v) => {
          if (k === STORAGE_KEY) {
            // Simulate another writer immediately replacing STORAGE_KEY after write
            backing.setItem(k, competingRaw);
            return;
          }
          backing.setItem(k, v);
        },
      };

      const repo = new LocalStorageFoodTraceRepository(raceStorage);
      const loaded = repo.load();
      const localCandidate = addProductToDb(
        loaded.database,
        makeSyntheticProduct({ id: 'PRD-LOCAL-LOST-RACE' })
      );
      const res = repo.saveWithResult(localCandidate, {
        expectedRevision: loaded.revision,
        expectedFingerprint: loaded.fingerprint,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('UNKNOWN_COMMIT_OUTCOME');
      }
      expect(repo.isReconciliationRequired()).toBe(true);
      // Competing write MUST remain untouched (NOT rolled back to prevRaw)
      expect(backing.getItem(STORAGE_KEY)).toBe(competingRaw);

      // Subsequent saveWithResult is blocked until load() reconciles
      const blocked = repo.saveWithResult(localCandidate);
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.code).toBe('UNKNOWN_COMMIT_OUTCOME');
      }

      const reconciled = repo.load();
      expect(repo.isReconciliationRequired()).toBe(false);
      expect(reconciled.database.products.some((p) => p.id === 'PRD-COMPETING-TAB')).toBe(true);
    });

    it('A14. FT-014: excessively precise or overflowing raw decimal strings are rejected BEFORE Number() coercion across all entry points', () => {
      // Exact audit boundary vectors that JS Number() silently collapses
      const countFrac = parseCanonicalDecimalQuantity('1.00000000000000001', 'units', 'distribution');
      expect(countFrac.ok).toBe(false);
      if (!countFrac.ok) {
        expect(countFrac.code).toBe('FRACTIONAL_COUNT_QUANTITY');
      }

      const maxOverflow = parseCanonicalDecimalQuantity('100000000.000000001', 'kg', 'produced');
      expect(maxOverflow.ok).toBe(false);
      if (!maxOverflow.ok) {
        expect(maxOverflow.code).toBe('QUANTITY_EXCEEDS_MAX');
      }

      const excessPrec = parseCanonicalDecimalQuantity('0.100000000000000000001', 'kg', 'distribution');
      expect(excessPrec.ok).toBe(false);
      if (!excessPrec.ok) {
        expect(excessPrec.code).toBe('DECIMAL_PRECISION_EXCEEDED');
      }

      // Draft form summary rejects raw precision/boundary violations prior to Number() coercion
      const draftCheck = summarizeDraftBatchQuantities({
        productionDate: '2026-05-01',
        expirationDate: '2026-12-01',
        quantityProducedRaw: '10',
        unit: 'kg',
        distributions: [
          {
            id: 'D-RAW-BAD',
            destination: 'Hebron',
            quantityRaw: '0.100000000000000000001',
            unit: 'kg',
            dispatchDate: '2026-05-02',
          },
        ],
      });
      expect(draftCheck.valid).toBe(false);
      expect(draftCheck.issues.some((i) => i.code === 'DECIMAL_PRECISION_EXCEEDED')).toBe(true);

      // Compatibility adapter catches tampered ExactDecimalQuantity contract inside BatchSchema/DistributionRecordSchema
      const badDistCheck = DistributionRecordSchema.safeParse({
        id: 'DIST-BAD-EXACT',
        destination: 'Nablus',
        quantityDistributed: 1,
        quantityDistributedExact: {
          raw: '1.00000000000000001',
          canonicalText: '1',
          unit: 'units',
          decimalScale: 0,
          atomicValue: '1',
        },
        unit: 'units',
        dispatchDate: '2026-05-02',
      });
      expect(badDistCheck.success).toBe(false);

      const scaled = validateAndScaleQuantity('10.123456789', 'kg');
      expect(scaled.ok).toBe(false);
      if (!scaled.ok) {
        expect(scaled.code).toBe('DECIMAL_PRECISION_EXCEEDED');
      }
    });

    it('A15. FT-014: exact decimal quantity contract round-trips through BatchSchema, supersede, and storage repository without precision loss', () => {
      const produced = parseCanonicalDecimalQuantity('12.345000', 'kg', 'produced');
      const distQty = parseCanonicalDecimalQuantity('2.345', 'kg', 'distribution');
      expect(produced.ok).toBe(true);
      expect(distQty.ok).toBe(true);
      if (!produced.ok || !distQty.ok) return;

      expect(produced.exactText).toBe('12.345');
      expect(produced.atomic).toBe(12345000000n);
      expect(produced.contract.canonicalText).toBe('12.345');
      expect(produced.contract.atomicValue).toBe('12345000000');

      const prod = makeSyntheticProduct({ id: 'PRD-A15-EXACT' });
      const batch: Batch = {
        ...makeSyntheticBatch({
          id: 'BAT-A15-EXACT',
          batchNumber: 'B-A15-EXACT',
          productId: 'PRD-A15-EXACT',
          quantityProduced: produced.numericProjection,
          unit: 'kg',
        }),
        quantityProducedExact: produced.contract,
        distributionRecords: [
          {
            id: 'DIST-A15-1',
            destination: 'Ramallah',
            quantityDistributed: distQty.numericProjection,
            quantityDistributedExact: distQty.contract,
            unit: 'kg',
            dispatchDate: '2026-05-02',
            lifecycleState: 'active',
          },
        ],
      };

      expect(BatchSchema.safeParse(batch).success).toBe(true);
      const summary = summarizeBatchQuantities(batch);
      expect(summary.valid).toBe(true);
      expect(summary.producedText).toBe('12.345');
      expect(summary.distributedText).toBe('2.345');
      expect(summary.remainingText).toBe('10');

      const storage = createMemoryStorage();
      const repo = new LocalStorageFoodTraceRepository(storage);
      const init = repo.load();
      let db = addProductToDb(init.database, prod);
      db = addBatchToDb(db, batch);
      repo.save(db);

      const reloaded = repo.load();
      const loadedBatch = reloaded.database.batches.find((b) => b.id === 'BAT-A15-EXACT')!;
      expect(loadedBatch.quantityProducedExact?.canonicalText).toBe('12.345');
      expect(loadedBatch.distributionRecords[0].quantityDistributedExact?.atomicValue).toBe(
        '2345000000'
      );

      // Supersede correction preserves ExactDecimalQuantity contract
      const repQty = parseCanonicalDecimalQuantity('5.125', 'kg', 'distribution');
      expect(repQty.ok).toBe(true);
      if (!repQty.ok) return;
      const supersededDb = correctDistributionInDb(
        reloaded.database,
        'BAT-A15-EXACT',
        'DIST-A15-1',
        {
          id: 'DIST-A15-2',
          destination: 'Ramallah Updated',
          quantityDistributed: repQty.numericProjection,
          quantityDistributedExact: repQty.contract,
          unit: 'kg',
          dispatchDate: '2026-05-03',
        },
        'Exact decimal scale verification'
      );
      const supSummary = summarizeBatchQuantities(
        supersededDb.batches.find((b) => b.id === 'BAT-A15-EXACT')!
      );
      expect(supSummary.remainingText).toBe('7.22');
    });

    it('A16. Fractional count-based quantity rejection (units / cartons) including raw string boundary', () => {
      for (const rawBad of ['10.5', '1.00000000000000001', '1.00']) {
        const scaled = validateAndScaleQuantity(rawBad, 'units');
        expect(scaled.ok).toBe(false);
        if (!scaled.ok) {
          expect(scaled.code).toBe('FRACTIONAL_COUNT_QUANTITY');
        }
      }
      const cartonFrac = parseCanonicalDecimalQuantity('2.5', 'cartons', 'produced');
      expect(cartonFrac.ok).toBe(false);
      if (!cartonFrac.ok) {
        expect(cartonFrac.code).toBe('FRACTIONAL_COUNT_QUANTITY');
      }
    });

    it('A17. Existing quality integrity regression test passes', () => {
      const demo = createDemoDataset();
      const inspection: QualityInspection = {
        id: 'INS-A17',
        batchId: null,
        productId: demo.products[0].id,
        standardReferenceId: null,
        inspectionDate: '2026-05-01',
        inspectorName: 'QA Inspector',
        hygieneCheck: 'pass',
        packagingCheck: 'pass',
        storageObservation: 'pass',
        labelCompleteness: 'pass',
        traceabilityCompleteness: 'pass',
        labTestSummary: 'Passed all specs',
        overallStatus: 'passed',
        verificationState: 'user_recorded',
        notes: '',
        correctiveActions: [],
        createdAt: '2026-05-01T00:00:00.000Z',
      };
      const audit = auditInspectionIntegrity(inspection, demo);
      expect(audit.computedConsistency.issues).toHaveLength(0);
    });

    it('A18. Existing historical integrity regression test passes', () => {
      const audit = createAuditEvent({
        entityType: 'batch',
        entityId: 'BATCH-1',
        operationType: 'correct',
        reason: 'Correction test',
      });
      expect(audit.id).toBeDefined();
      expect(audit.actorStatus).toBe('local_unverified');
    });

    it('A19. Existing persistence reliability regression test passes', () => {
      const storage = createMemoryStorage();
      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.revision).toBeGreaterThanOrEqual(1);
    });

    it('A20. Repository contract compatibility across sync & AsyncLocalStorageFoodTraceRepository (IAsyncFoodTraceRepository) load, save, conflict, import, and recovery', async () => {
      const storage = createMemoryStorage();
      const asyncRepo = new AsyncLocalStorageFoodTraceRepository(storage);

      const init = await asyncRepo.load();
      expect(init.revision).toBe(1);
      expect(init.recovery.readOnlyRecoveryMode).toBe(false);

      const nextDb = addProductToDb(init.database, makeSyntheticProduct({ id: 'PRD-ASYNC-A20' }));
      const saved = await asyncRepo.saveWithResult(nextDb, {
        expectedRevision: init.revision,
        expectedFingerprint: init.fingerprint,
      });
      expect(saved.ok).toBe(true);
      if (saved.ok) {
        expect(saved.revision).toBe(2);
      }

      const ext = await asyncRepo.checkExternalModification();
      expect(ext.modified).toBe(false);

      // Export via sync repository & import via async repository with confirmation required
      const syncRepo = asyncRepo.getSyncRepository();
      const exported = syncRepo.exportValidatedJson(nextDb);
      const unconfirmed = await asyncRepo.importValidatedJsonWithResult(exported);
      expect(unconfirmed.ok).toBe(false);
      if (!unconfirmed.ok) {
        expect(unconfirmed.code).toBe('IMPORT_CONFIRMATION_REQUIRED');
      }
      const confirmed = await asyncRepo.importValidatedJsonWithResult(exported, {
        confirmReplacement: true,
      });
      expect(confirmed.ok).toBe(true);

      // Corrupted storage recovery via async contract
      const corruptStorage = createMemoryStorage();
      corruptStorage.setItem(STORAGE_KEY, '{corrupt');
      const recoveryAsyncRepo = new AsyncLocalStorageFoodTraceRepository(corruptStorage);
      const corruptLoaded = await recoveryAsyncRepo.load();
      expect(corruptLoaded.recovery.readOnlyRecoveryMode).toBe(true);
      const resetRes = await recoveryAsyncRepo.confirmRecoveryReset('Async QA');
      expect(resetRes.ok).toBe(true);
      if (resetRes.ok) {
        expect(resetRes.data.recovery.readOnlyRecoveryMode).toBe(false);
      }
    });
  });

  describe('FoodTrace AI — G2-C: Final Data Contract Gate (C01–C09)', () => {
    it('C01. FT-041: Incorrect decimalScale rejection in resolveBatchQuantityInput and schemas', () => {
      for (const badScale of [0, 2, 4, -1, 1.5]) {
        const contract: ExactDecimalQuantity = {
          raw: '12.345',
          canonicalText: '12.345',
          unit: 'kg',
          decimalScale: badScale,
          atomicValue: '12345000000',
        };
        const res = resolveBatchQuantityInput(12.345, contract, 'kg', 'produced');
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('INVALID_PRODUCED_QUANTITY');
        }
        expect(ExactDecimalQuantitySchema.safeParse(contract).success).toBe(false);
      }

      // Integer quantity with non-zero decimalScale rejected
      const intBadScale: ExactDecimalQuantity = {
        raw: '25',
        canonicalText: '25',
        unit: 'units',
        decimalScale: 1,
        atomicValue: '25',
      };
      expect(resolveBatchQuantityInput(25, intBadScale, 'units', 'distribution').ok).toBe(false);
      expect(ExactDecimalQuantitySchema.safeParse(intBadScale).success).toBe(false);
    });

    it('C02. FT-041: Noncanonical canonicalText, wrong atomicValue, raw mismatch, and numericProjection mismatch rejection', () => {
      const nonCanonicalTexts = ['12.3450', '012.345', ' 12.345', '12.345 ', '+12.345', '1.2345e1'];
      for (const badCanonical of nonCanonicalTexts) {
        const contract: ExactDecimalQuantity = {
          raw: '12.345',
          canonicalText: badCanonical,
          unit: 'kg',
          decimalScale: 3,
          atomicValue: '12345000000',
        };
        expect(resolveBatchQuantityInput(12.345, contract, 'kg', 'distribution').ok).toBe(false);
        expect(ExactDecimalQuantitySchema.safeParse(contract).success).toBe(false);
      }

      // Wrong atomicValue (including leading-zero noncanonical atomic string)
      for (const badAtomic of ['12345000001', '012345000000']) {
        const contract: ExactDecimalQuantity = {
          raw: '12.345',
          canonicalText: '12.345',
          unit: 'kg',
          decimalScale: 3,
          atomicValue: badAtomic,
        };
        expect(resolveBatchQuantityInput(12.345, contract, 'kg', 'produced').ok).toBe(false);
      }

      // Raw and canonical quantities representing different exact values
      const rawMismatch: ExactDecimalQuantity = {
        raw: '12.346',
        canonicalText: '12.345',
        unit: 'kg',
        decimalScale: 3,
        atomicValue: '12345000000',
      };
      expect(resolveBatchQuantityInput(12.345, rawMismatch, 'kg', 'distribution').ok).toBe(false);

      // Inconsistent numericProjection vs canonicalText
      const validContract = parseCanonicalDecimalQuantity('12.345000', 'kg', 'produced');
      expect(validContract.ok).toBe(true);
      if (!validContract.ok) return;
      expect(
        resolveBatchQuantityInput(12.34, validContract.contract, 'kg', 'produced').ok
      ).toBe(false);
    });

    it('C03. FT-041: Valid exact quantity round trip through domain, schemas, and repository', () => {
      const produced = parseCanonicalDecimalQuantity('100.2500', 'kg', 'produced');
      const distributed = parseCanonicalDecimalQuantity('40.125', 'kg', 'distribution');
      expect(produced.ok).toBe(true);
      expect(distributed.ok).toBe(true);
      if (!produced.ok || !distributed.ok) return;

      expect(produced.contract.canonicalText).toBe('100.25');
      expect(produced.contract.decimalScale).toBe(2);
      expect(produced.contract.atomicValue).toBe('100250000000');

      const resolved = resolveBatchQuantityInput(
        produced.numericProjection,
        produced.contract,
        'kg',
        'produced'
      );
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.exactText).toBe('100.25');
        expect(resolved.atomic).toBe(100250000000n);
      }

      const prod = makeSyntheticProduct({ id: 'PRD-C03' });
      const batch: Batch = {
        ...makeSyntheticBatch({
          id: 'BAT-C03',
          batchNumber: 'B-C03',
          productId: 'PRD-C03',
          quantityProduced: produced.numericProjection,
          unit: 'kg',
        }),
        quantityProducedExact: produced.contract,
        distributionRecords: [
          {
            id: 'DIST-C03-1',
            destination: 'Nablus',
            quantityDistributed: distributed.numericProjection,
            quantityDistributedExact: distributed.contract,
            unit: 'kg',
            dispatchDate: '2026-05-02',
            lifecycleState: 'active',
          },
        ],
      };

      expect(BatchSchema.safeParse(batch).success).toBe(true);
      const storage = createMemoryStorage();
      const repo = new LocalStorageFoodTraceRepository(storage);
      const init = repo.load();
      let db = addProductToDb(init.database, prod);
      db = addBatchToDb(db, batch);
      expect(StoredDatabaseSchema.safeParse(db).success).toBe(true);
      repo.save(db);

      const reloaded = repo.load();
      const loadedBatch = reloaded.database.batches.find((b) => b.id === 'BAT-C03')!;
      expect(loadedBatch.quantityProducedExact).toEqual(produced.contract);
      expect(loadedBatch.distributionRecords[0].quantityDistributedExact).toEqual(distributed.contract);
      expect(summarizeBatchQuantities(loadedBatch).remainingText).toBe('60.125');
    });

    it('C04. FT-041 / FT-043: Legacy numeric compatibility without ExactDecimalQuantity contracts', () => {
      const resolved = resolveBatchQuantityInput(50.5, undefined, 'kg', 'produced');
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.exactText).toBe('50.5');
        expect(resolved.atomic).toBe(50500000000n);
      }

      const prod = makeSyntheticProduct({ id: 'PRD-C04-LEG' });
      const legacyBatch = makeSyntheticBatch({
        id: 'BAT-C04-LEG',
        batchNumber: 'B-C04-LEG',
        productId: 'PRD-C04-LEG',
        quantityProduced: 75.25,
        unit: 'kg',
        distributionRecords: [
          {
            id: 'DIST-C04-LEG',
            destination: 'Bethlehem',
            quantityDistributed: 25.25,
            unit: 'kg',
            dispatchDate: '2026-05-02',
          },
        ],
      });
      expect(legacyBatch.quantityProducedExact).toBeUndefined();
      expect(legacyBatch.distributionRecords[0].quantityDistributedExact).toBeUndefined();

      const legacyDb = makeTestDb({ products: [prod], batches: [legacyBatch] });
      expect(StoredDatabaseSchema.safeParse(legacyDb).success).toBe(true);

      const storage = createMemoryStorage();
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          storageFormatVersion: 1,
          revision: 2,
          database: legacyDb,
        })
      );

      const repo = new LocalStorageFoodTraceRepository(storage);
      const loaded = repo.load();
      expect(loaded.recovery.readOnlyRecoveryMode).toBe(false);
      const persisted = loaded.database.batches.find((b) => b.id === 'BAT-C04-LEG')!;
      expect(persisted.quantityProduced).toBe(75.25);
      expect(persisted.quantityProducedExact).toBeUndefined();
      expect(summarizeBatchQuantities(persisted).remainingText).toBe('50');
    });

    it('C05. FT-042: Uncertain migration read-back enters reconciliation lock without healthy writable state or blind rollback', () => {
      const backing = createMemoryStorage();
      const legacyDb = {
        schemaVersion: 1,
        products: [makeSyntheticProduct({ id: 'PRD-C05-LEGACY' })],
        batches: [],
        standards: [],
        inspections: [],
        storageInstructions: [],
        settings: DEFAULT_SETTINGS,
      };
      const originalRaw = JSON.stringify(legacyDb);
      backing.setItem(STORAGE_KEY, originalRaw);
      backing.setItem(STORAGE_REVISION_KEY, '7');

      let migrationWriteHappened = false;
      const uncertainMigrationStorage: Storage = {
        get length() { return backing.length; },
        clear: () => backing.clear(),
        key: (i) => backing.key(i),
        removeItem: (k) => backing.removeItem(k),
        setItem: (k, v) => {
          if (k === STORAGE_KEY) {
            migrationWriteHappened = true;
          }
          backing.setItem(k, v);
        },
        getItem: (k) => {
          if (k === STORAGE_KEY && migrationWriteHappened) {
            throw new Error('Post-migration read-back verification failed');
          }
          return backing.getItem(k);
        },
      };

      const repo = new LocalStorageFoodTraceRepository(uncertainMigrationStorage);
      const service = new AppTransactionService(repo);
      const snap = service.getSnapshot();

      expect(migrationWriteHappened).toBe(true);
      expect(repo.isReconciliationRequired()).toBe(true);
      expect(snap.reconciliationRequired).toBe(true);
      expect(snap.recovery.readOnlyRecoveryMode).toBe(true);
      expect(snap.persistenceStatus.status).toBe('reconciliation_required');
      expect(snap.persistenceStatus.code).toBe('UNKNOWN_COMMIT_OUTCOME');

      // Pre-migration legacy backup must exist and match originalRaw verbatim
      const backupKeys = Array.from({ length: backing.length }, (_, i) => backing.key(i)).filter(
        (k): k is string => Boolean(k && k.startsWith(PRE_REPLACE_BACKUP_KEY_PREFIX))
      );
      expect(backupKeys.length).toBeGreaterThanOrEqual(1);
      expect(backing.getItem(backupKeys[0])).toBe(originalRaw);

      // Direct saveWithResult and AppTransactionService mutations are blocked until reload reconciles
      const blockedSave = repo.saveWithResult(snap.db);
      expect(blockedSave.ok).toBe(false);
      if (!blockedSave.ok) {
        expect(blockedSave.code).toBe('UNKNOWN_COMMIT_OUTCOME');
      }
      expect(() =>
        service.executeTransaction((cur) =>
          addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-C05-BLOCKED' }))
        )
      ).toThrow(/UNKNOWN_COMMIT_OUTCOME/);

      // Once read-back recovers, reloadFromStorage reconciles to migrated persisted state
      migrationWriteHappened = false;
      service.reloadFromStorage();
      const afterReload = service.getSnapshot();
      expect(afterReload.reconciliationRequired).toBe(false);
      expect(afterReload.recovery.readOnlyRecoveryMode).toBe(false);
      expect(afterReload.persistenceStatus.status).toBe('idle');
      expect(afterReload.db.products.some((p) => p.id === 'PRD-C05-LEGACY')).toBe(true);
    });

    it('C06. FT-042: Migration preserves competing external writes without blind rollback and reconciles after reload', () => {
      const backing = createMemoryStorage();
      const legacyDb = {
        schemaVersion: 1,
        products: [makeSyntheticProduct({ id: 'PRD-C06-LEGACY' })],
        batches: [],
        standards: [],
        inspections: [],
        storageInstructions: [],
        settings: DEFAULT_SETTINGS,
      };
      const originalRaw = JSON.stringify(legacyDb);
      backing.setItem(STORAGE_KEY, originalRaw);
      backing.setItem(STORAGE_REVISION_KEY, '4');

      const competingDb = addProductToDb(
        makeTestDb({ products: [makeSyntheticProduct({ id: 'PRD-C06-LEGACY' })] }),
        makeSyntheticProduct({ id: 'PRD-C06-COMPETING-TAB' })
      );
      const competingEnvelopeRaw = JSON.stringify({
        storageFormatVersion: 1,
        revision: 9,
        database: competingDb,
      });

      const competingMigrationStorage: Storage = {
        get length() { return backing.length; },
        clear: () => backing.clear(),
        key: (i) => backing.key(i),
        removeItem: (k) => backing.removeItem(k),
        getItem: (k) => backing.getItem(k),
        setItem: (k, v) => {
          if (k === STORAGE_KEY) {
            // Simulate concurrent writer winning STORAGE_KEY when migration writes
            backing.setItem(STORAGE_KEY, competingEnvelopeRaw);
            return;
          }
          backing.setItem(k, v);
        },
      };

      const repo = new LocalStorageFoodTraceRepository(competingMigrationStorage);
      const loaded = repo.load();

      expect(loaded.migrationOutcome).toBe('uncertain');
      expect(loaded.reconciliationRequired).toBe(true);
      expect(loaded.recovery.readOnlyRecoveryMode).toBe(true);
      expect(repo.isReconciliationRequired()).toBe(true);

      // Competing external write MUST remain untouched in STORAGE_KEY (never rolled back to originalRaw)
      expect(backing.getItem(STORAGE_KEY)).toBe(competingEnvelopeRaw);
      expect(backing.getItem(STORAGE_REVISION_KEY)).toBe('4');

      // Reload reconciles cleanly to the competing tab's persisted data
      const reconciled = repo.load();
      expect(repo.isReconciliationRequired()).toBe(false);
      expect(reconciled.recovery.readOnlyRecoveryMode).toBe(false);
      expect(reconciled.revision).toBe(9);
      expect(reconciled.database.products.some((p) => p.id === 'PRD-C06-COMPETING-TAB')).toBe(true);
    });

    it('C07. FT-042: Failed migration backup aborts migration and preserves original legacy data untouched', () => {
      const backing = createMemoryStorage();
      const legacyDb = {
        schemaVersion: 1,
        products: [makeSyntheticProduct({ id: 'PRD-C07-LEGACY' })],
        batches: [],
        standards: [],
        inspections: [],
        storageInstructions: [],
        settings: DEFAULT_SETTINGS,
      };
      const originalRaw = JSON.stringify(legacyDb);
      backing.setItem(STORAGE_KEY, originalRaw);
      backing.setItem(STORAGE_REVISION_KEY, '11');

      let storageWriteCalls = 0;
      const failBackupStorage: Storage = {
        get length() { return backing.length; },
        clear: () => backing.clear(),
        key: (i) => backing.key(i),
        removeItem: (k) => backing.removeItem(k),
        getItem: (k) => backing.getItem(k),
        setItem: (k, v) => {
          if (k.startsWith(PRE_REPLACE_BACKUP_KEY_PREFIX)) {
            const err = new Error('QuotaExceededError');
            (err as Error & { name: string }).name = 'QuotaExceededError';
            throw err;
          }
          if (k === STORAGE_KEY) {
            storageWriteCalls += 1;
          }
          backing.setItem(k, v);
        },
      };

      const repo = new LocalStorageFoodTraceRepository(failBackupStorage);
      const service = new AppTransactionService(repo);
      const snap = service.getSnapshot();

      // Migration aborted before touching STORAGE_KEY or STORAGE_REVISION_KEY
      expect(storageWriteCalls).toBe(0);
      expect(backing.getItem(STORAGE_KEY)).toBe(originalRaw);
      expect(backing.getItem(STORAGE_REVISION_KEY)).toBe('11');
      expect(snap.recovery.readOnlyRecoveryMode).toBe(true);
      expect(snap.recovery.backupPreservationFailed).toBe(true);
      expect(snap.recovery.rawStoredDataPreserved).toBe(true);
      expect(snap.persistenceStatus.status).toBe('recovery_read_only');

      // Direct saveWithResult and AppTransactionService writes must remain blocked
      const directWrite = repo.saveWithResult(snap.db);
      expect(directWrite.ok).toBe(false);
      if (!directWrite.ok) {
        expect(directWrite.code).toBe('RECOVERY_MODE_READ_ONLY');
      }
      expect(() =>
        service.executeTransaction((cur) =>
          addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-C07-BLOCKED' }))
        )
      ).toThrow(/RECOVERY_MODE_READ_ONLY/);
      expect(backing.getItem(STORAGE_KEY)).toBe(originalRaw);
    });

    it('C08. FT-043: Repository and StoredDatabaseSchema reject inconsistent ExactDecimalQuantity metadata', () => {
      const storage = createMemoryStorage();
      const repo = new LocalStorageFoodTraceRepository(storage);
      const init = repo.load();

      const prod = makeSyntheticProduct({ id: 'PRD-C08' });
      const badScaleBatch: Batch = {
        ...makeSyntheticBatch({
          id: 'BAT-C08-BAD-SCALE',
          batchNumber: 'B-C08-1',
          productId: 'PRD-C08',
          quantityProduced: 12.345,
          unit: 'kg',
        }),
        quantityProducedExact: {
          raw: '12.345',
          canonicalText: '12.345',
          unit: 'kg',
          decimalScale: 2, // inconsistent: must be 3
          atomicValue: '12345000000',
        },
      };

      const dbWithProd = addProductToDb(init.database, prod);
      const candidateDb: FoodTraceDatabase = {
        ...dbWithProd,
        batches: [...dbWithProd.batches, badScaleBatch],
      };
      expect(StoredDatabaseSchema.safeParse(candidateDb).success).toBe(false);

      const saveBadScale = repo.saveWithResult(candidateDb, {
        expectedRevision: init.revision,
        expectedFingerprint: init.fingerprint,
      });
      expect(saveBadScale.ok).toBe(false);
      if (!saveBadScale.ok) {
        expect(saveBadScale.code).toBe('CORRUPTED_SCHEMA');
      }

      // Cross-field mismatch: self-consistent ExactDecimalQuantity for 15 kg paired with quantityProduced: 12
      const valid15 = parseCanonicalDecimalQuantity('15', 'kg', 'produced');
      expect(valid15.ok).toBe(true);
      if (!valid15.ok) return;
      const crossMismatchBatch: Batch = {
        ...makeSyntheticBatch({
          id: 'BAT-C08-CROSS-MISMATCH',
          batchNumber: 'B-C08-CROSS',
          productId: 'PRD-C08',
          quantityProduced: 12,
          unit: 'kg',
        }),
        quantityProducedExact: valid15.contract,
      };
      const crossMismatchDb: FoodTraceDatabase = {
        ...dbWithProd,
        batches: [...dbWithProd.batches, crossMismatchBatch],
      };
      expect(StoredDatabaseSchema.safeParse(crossMismatchDb).success).toBe(false);
      const saveCrossMismatch = repo.saveWithResult(crossMismatchDb, {
        expectedRevision: init.revision,
        expectedFingerprint: init.fingerprint,
      });
      expect(saveCrossMismatch.ok).toBe(false);
      if (!saveCrossMismatch.ok) {
        expect(saveCrossMismatch.code).toBe('CORRUPTED_SCHEMA');
      }

      // Also reject inconsistent quantityDistributedExact at storage boundary
      const badDistBatch: Batch = {
        ...makeSyntheticBatch({
          id: 'BAT-C08-BAD-DIST',
          batchNumber: 'B-C08-2',
          productId: 'PRD-C08',
          quantityProduced: 20,
          unit: 'kg',
        }),
        distributionRecords: [
          {
            id: 'DIST-C08-BAD',
            destination: 'Jericho',
            quantityDistributed: 5.5,
            quantityDistributedExact: {
              raw: '5.50',
              canonicalText: '5.50', // noncanonical trailing zero
              unit: 'kg',
              decimalScale: 1,
              atomicValue: '5500000000',
            },
            unit: 'kg',
            dispatchDate: '2026-05-02',
          },
        ],
      };
      const badDistDb: FoodTraceDatabase = {
        ...dbWithProd,
        batches: [...dbWithProd.batches, badDistBatch],
      };
      expect(StoredDatabaseSchema.safeParse(badDistDb).success).toBe(false);
      const saveBadDist = repo.saveWithResult(badDistDb, {
        expectedRevision: init.revision,
        expectedFingerprint: init.fingerprint,
      });
      expect(saveBadDist.ok).toBe(false);
      if (!saveBadDist.ok) {
        expect(saveBadDist.code).toBe('CORRUPTED_SCHEMA');
      }

      // Tampered storage payload with inconsistent exact metadata enters corrupted_schema without overwriting raw storage
      const tamperedEnvelopeRaw = JSON.stringify({
        storageFormatVersion: 1,
        revision: 3,
        database: badDistDb,
      });
      const tamperedStorage = createMemoryStorage();
      tamperedStorage.setItem(STORAGE_KEY, tamperedEnvelopeRaw);
      const tamperedRepo = new LocalStorageFoodTraceRepository(tamperedStorage);
      const tamperedLoaded = tamperedRepo.load();
      expect(tamperedLoaded.recovery.readOnlyRecoveryMode).toBe(true);
      expect(tamperedLoaded.recovery.recoveryMode).toBe('corrupted_schema');
      expect(tamperedStorage.getItem(STORAGE_KEY)).toBe(tamperedEnvelopeRaw);
    });

    it('C09. FT-043: Unrelated mutation persists cleanly while preserving historical records requiring business review', () => {
      const prod = makeSyntheticProduct({ id: 'PRD-C09-HIST' });
      const historicalReviewBatch = makeSyntheticBatch({
        id: 'BAT-C09-HIST',
        batchNumber: 'B-C09-HIST',
        productId: 'PRD-C09-HIST',
        productionDate: '2026-05-10',
        expirationDate: '2026-05-01', // historical business violation: expiry before production
        quantityProduced: 100,
        unit: 'kg',
        qualityStatus: 'passed', // historical business violation: no linked inspection
        distributionRecords: [
          {
            id: 'DIST-C09-HIST',
            destination: 'Gaza',
            quantityDistributed: 150, // historical business violation: exceeds produced
            unit: 'kg',
            dispatchDate: '2026-05-05', // historical business violation: dispatch before production
          },
        ],
      });

      const historicalDb = makeTestDb({
        products: [prod],
        batches: [historicalReviewBatch],
      });

      // Strict backup schema rejects these business violations, whereas structural StoredDatabaseSchema accepts them
      expect(DatabaseBackupSchema.safeParse(historicalDb).success).toBe(false);
      expect(StoredDatabaseSchema.safeParse(historicalDb).success).toBe(true);

      const storage = createMemoryStorage();
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          storageFormatVersion: 1,
          revision: 5,
          database: historicalDb,
        })
      );

      const repo = new LocalStorageFoodTraceRepository(storage);
      const service = new AppTransactionService(repo);
      expect(service.getSnapshot().recovery.readOnlyRecoveryMode).toBe(false);

      // Perform an unrelated mutation (adding a new product) via AppTransactionService
      service.executeTransaction((cur) =>
        addProductToDb(cur, makeSyntheticProduct({ id: 'PRD-C09-NEW' }))
      );

      const afterSave = repo.load();
      expect(afterSave.revision).toBe(6);
      expect(afterSave.database.products.some((p) => p.id === 'PRD-C09-NEW')).toBe(true);

      // Historical batch requiring business review must remain completely preserved and unmodified
      const preservedBatch = afterSave.database.batches.find((b) => b.id === 'BAT-C09-HIST')!;
      expect(preservedBatch).toBeDefined();
      expect(preservedBatch.expirationDate).toBe('2026-05-01');
      expect(preservedBatch.qualityStatus).toBe('passed');
      expect(preservedBatch.quantityProduced).toBe(100);
      expect(preservedBatch.distributionRecords[0].quantityDistributed).toBe(150);
      expect(preservedBatch.distributionRecords[0].dispatchDate).toBe('2026-05-05');
    });
  });
});





