import { CATEGORY_LABELS, EXPIRY_STATUS_LABELS, QUALITY_STATUS_LABELS } from '../config/constants';
import type {
  Batch,
  BatchQualityStatus,
  ExpiryStatus,
  Language,
  Product,
  ProductCategory,
  QualityInspection,
  StandardReference,
} from '../types';
import { evaluateExpiryStatus, getTodayDateOnly, parseDateOnlyToDayNumber } from '../utils/date';
import { hasMissingNutritionFields } from './nutritionEngine';
import {
  auditInspectionIntegrity,
  evaluateBatchQualityStatus,
  isActiveInspection,
} from './qualityIntegrity';

export interface DashboardFilter {
  category: ProductCategory | 'all';
  dateFrom: string;
  dateTo: string;
}

export interface DashboardMetrics {
  totalProducts: number;
  totalBatches: number;
  activeBatches: number;
  expiringSoonBatches: number;
  expiredBatches: number;
  pendingQualityReviews: number;
  recordedQualityIssues: number;
  unsupportedPassedBatches: number;
  conflictingQualityBatches: number;
  blockedOrConflictingInspections: number;
  verifiedReferenceInspections: number;
  userRecordedPassingInspections: number;
  qualityIntegrityReviewCount: number;
  productsWithMissingNutrition: number;
  archivedProductsCount: number;
  archivedBatchesCount: number;
  voidedInspectionsCount: number;
  productsByCategory: Array<{ category: ProductCategory; name: string; count: number }>;
  batchTrendsByMonth: Array<{ month: string; count: number; totalQuantity: number }>;
  expiryDistribution: Array<{ status: ExpiryStatus; name: string; count: number }>;
  qualityInspectionDistribution: Array<{ status: BatchQualityStatus; name: string; count: number }>;
  quantitiesByBatch: Array<{ batchNumber: string; productName: string; quantity: number; unit: string }>;
  hasDemoRecords: boolean;
}

export function isArchivedProduct(p: Pick<Product, 'status' | 'lifecycleState'>): boolean {
  return p.lifecycleState === 'archived' || p.status === 'archived';
}

export function isArchivedBatch(b: Pick<Batch, 'lifecycleState'>): boolean {
  return b.lifecycleState === 'archived';
}

export function computeDashboardMetrics(
  products: Product[],
  batches: Batch[],
  inspections: QualityInspection[],
  warningDays: number,
  filter: DashboardFilter,
  language: Language = 'ar',
  referenceDate: string = getTodayDateOnly(),
  standards: StandardReference[] = []
): DashboardMetrics {
  const archivedProductsCount = products.filter(isArchivedProduct).length;
  const archivedBatchesCount = batches.filter(isArchivedBatch).length;
  const voidedInspectionsCount = inspections.filter((i) => !isActiveInspection(i)).length;

  const activeProducts = products.filter((p) => !isArchivedProduct(p));
  const filteredProducts =
    filter.category === 'all'
      ? activeProducts
      : activeProducts.filter((p) => p.category === filter.category);

  const allowedProductIds = new Set(filteredProducts.map((p) => p.id));
  const fromDay = filter.dateFrom ? parseDateOnlyToDayNumber(filter.dateFrom) : null;
  const toDay = filter.dateTo ? parseDateOnlyToDayNumber(filter.dateTo) : null;

  const filteredBatches = batches.filter((batch) => {
    if (isArchivedBatch(batch)) {
      return false;
    }
    if (!allowedProductIds.has(batch.productId)) {
      return false;
    }
    const prodDay = parseDateOnlyToDayNumber(batch.productionDate);
    if (fromDay !== null && prodDay !== null && prodDay < fromDay) {
      return false;
    }
    if (toDay !== null && prodDay !== null && prodDay > toDay) {
      return false;
    }
    return true;
  });

  const filteredBatchIds = new Set(filteredBatches.map((b) => b.id));
  const filteredInspections = inspections.filter((ins) => {
    if (!isActiveInspection(ins)) return false;
    if (!allowedProductIds.has(ins.productId)) return false;
    if (ins.batchId && !filteredBatchIds.has(ins.batchId)) return false;
    return true;
  });

  let activeBatches = 0;
  let expiringSoonBatches = 0;
  let expiredBatches = 0;

  const expiryCounts: Record<ExpiryStatus, number> = {
    valid: 0,
    expiring_soon: 0,
    expired: 0,
    missing_expiry: 0,
    invalid_dates: 0,
  };

  for (const batch of filteredBatches) {
    const { status } = evaluateExpiryStatus(
      batch.productionDate,
      batch.expirationDate,
      warningDays,
      referenceDate
    );
    expiryCounts[status] += 1;
    if (status === 'valid' || status === 'expiring_soon') {
      activeBatches += 1;
    }
    if (status === 'expiring_soon') {
      expiringSoonBatches += 1;
    } else if (status === 'expired') {
      expiredBatches += 1;
    }
  }

  const pendingQualityReviews =
    filteredBatches.filter((b) => b.qualityStatus === 'pending_review').length +
    filteredInspections.filter((i) => i.overallStatus === 'pending_review').length;

  const recordedQualityIssues =
    filteredBatches.filter((b) => b.qualityStatus === 'failed' || b.qualityStatus === 'conditional').length +
    filteredInspections.filter((i) => i.overallStatus === 'failed' || i.overallStatus === 'conditional').length;

  const fullDbView = { products, batches, standards, inspections };
  let unsupportedPassedBatches = 0;
  let conflictingQualityBatches = 0;
  let batchReviewsNeeded = 0;
  for (const batch of filteredBatches) {
    const evalRes = evaluateBatchQualityStatus(batch, fullDbView);
    if (evalRes.computedConsistency.status === 'unsupported_passed') {
      unsupportedPassedBatches += 1;
    }
    if (
      evalRes.computedConsistency.status === 'unsupported_passed' ||
      evalRes.computedConsistency.status === 'review_required' ||
      evalRes.computedConsistency.issues.length > 0
    ) {
      conflictingQualityBatches += 1;
    }
    if (evalRes.computedConsistency.requiresReview) {
      batchReviewsNeeded += 1;
    }
  }

  let blockedOrConflictingInspections = 0;
  let verifiedReferenceInspections = 0;
  let userRecordedPassingInspections = 0;

  // Quality inspection distribution: never count inconsistent/blocked 'passed' as valid 'passed'
  const qualityCounts: Record<BatchQualityStatus, number> = {
    passed: 0,
    pending_review: 0,
    conditional: 0,
    failed: 0,
    missing_data: 0,
  };

  for (const ins of filteredInspections) {
    const audit = auditInspectionIntegrity(ins, fullDbView, { mode: 'inspect' });
    if (!audit.computedConsistency.valid) {
      blockedOrConflictingInspections += 1;
    }
    if (audit.computedConsistency.status === 'consistent_verified_reference') {
      verifiedReferenceInspections += 1;
    } else if (audit.computedConsistency.status === 'consistent_user_recorded') {
      userRecordedPassingInspections += 1;
    }

    if (ins.overallStatus === 'passed' && !audit.computedConsistency.valid) {
      qualityCounts.pending_review += 1;
    } else {
      qualityCounts[ins.overallStatus] += 1;
    }
  }

  const qualityIntegrityReviewCount = batchReviewsNeeded + blockedOrConflictingInspections;

  const productsWithMissingNutrition = filteredProducts.filter((p) =>
    hasMissingNutritionFields(p.nutrition)
  ).length;

  // Products by category
  const categoryMap = new Map<ProductCategory, number>();
  for (const p of filteredProducts) {
    categoryMap.set(p.category, (categoryMap.get(p.category) ?? 0) + 1);
  }
  const productsByCategory = Array.from(categoryMap.entries()).map(([category, count]) => ({
    category,
    name: CATEGORY_LABELS[category][language],
    count,
  }));

  // Batch production trends by YYYY-MM
  const monthMap = new Map<string, { count: number; totalQuantity: number }>();
  for (const batch of filteredBatches) {
    const monthKey = batch.productionDate.slice(0, 7);
    const prev = monthMap.get(monthKey) ?? { count: 0, totalQuantity: 0 };
    monthMap.set(monthKey, {
      count: prev.count + 1,
      totalQuantity: prev.totalQuantity + batch.quantityProduced,
    });
  }
  const batchTrendsByMonth = Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, data]) => ({
      month,
      count: data.count,
      totalQuantity: data.totalQuantity,
    }));

  // Expiry distribution
  const expiryDistribution = (Object.keys(expiryCounts) as ExpiryStatus[])
    .filter((status) => expiryCounts[status] > 0)
    .map((status) => ({
      status,
      name: EXPIRY_STATUS_LABELS[status][language],
      count: expiryCounts[status],
    }));

  const qualityInspectionDistribution = (Object.keys(qualityCounts) as BatchQualityStatus[])
    .filter((status) => qualityCounts[status] > 0)
    .map((status) => ({
      status,
      name: QUALITY_STATUS_LABELS[status][language],
      count: qualityCounts[status],
    }));

  // Product quantities by batch (top 8 latest batches)
  const productById = new Map(products.map((p) => [p.id, p]));
  const quantitiesByBatch = [...filteredBatches]
    .sort((a, b) => b.productionDate.localeCompare(a.productionDate))
    .slice(0, 8)
    .map((b) => {
      const prod = productById.get(b.productId);
      return {
        batchNumber: b.batchNumber,
        productName: prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : b.productId,
        quantity: b.quantityProduced,
        unit: b.unit,
      };
    });

  const hasDemoRecords =
    products.some((p) => p.isDemo) ||
    batches.some((b) => b.isDemo) ||
    inspections.some((i) => i.isDemo);

  return {
    totalProducts: filteredProducts.length,
    totalBatches: filteredBatches.length,
    activeBatches,
    expiringSoonBatches,
    expiredBatches,
    pendingQualityReviews,
    recordedQualityIssues,
    unsupportedPassedBatches,
    conflictingQualityBatches,
    blockedOrConflictingInspections,
    verifiedReferenceInspections,
    userRecordedPassingInspections,
    qualityIntegrityReviewCount,
    productsWithMissingNutrition,
    archivedProductsCount,
    archivedBatchesCount,
    voidedInspectionsCount,
    productsByCategory,
    batchTrendsByMonth,
    expiryDistribution,
    qualityInspectionDistribution,
    quantitiesByBatch,
    hasDemoRecords,
  };
}
