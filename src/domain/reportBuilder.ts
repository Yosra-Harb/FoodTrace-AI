import {
  CATEGORY_LABELS,
  EXPIRY_STATUS_LABELS,
  PRODUCT_STATUS_LABELS,
  QUALITY_STATUS_LABELS,
  RECORD_LIFECYCLE_LABELS,
} from '../config/constants';
import { hasMissingNutritionFields, formatNutrientDisplay } from './nutritionEngine';
import {
  auditInspectionIntegrity,
  evaluateBatchQualityStatus,
  formatQualityIntegrityIssue,
  isActiveInspection,
} from './qualityIntegrity';
import type {
  FoodTraceDatabase,
  Language,
  Product,
  ProductCategory,
  QualityInspection,
} from '../types';
import { evaluateExpiryStatus, getTodayDateOnly, parseDateOnlyToDayNumber } from '../utils/date';

export type ReportType =
  | 'inventory'
  | 'batches'
  | 'expiry'
  | 'quality'
  | 'nutrition'
  | 'missing_docs';

export interface ReportFilterOptions {
  reportType: ReportType;
  categoryFilter: ProductCategory | 'all';
  dateFrom: string;
  dateTo: string;
  search: string;
  language: Language;
  referenceDate?: string;
}

export interface ReportTableData {
  headers: string[];
  rows: string[][];
}

function getVerificationStateLabel(
  state: QualityInspection['verificationState'],
  language: Language
): string {
  const labels: Record<QualityInspection['verificationState'], { ar: string; en: string }> = {
    user_recorded: { ar: 'مسجل من المستخدم', en: 'User-Recorded' },
    missing_evidence: { ar: 'أدلة ناقصة', en: 'Missing Evidence' },
    verified_reference: { ar: 'مستند إلى مرجع موثق', en: 'Verified Reference' },
    pending_professional_review: { ar: 'بانتظار مراجعة المختص', en: 'Pending Professional Review' },
  };
  return labels[state][language];
}

function getInspectionConsistencyLabel(
  status: ReturnType<typeof auditInspectionIntegrity>['computedConsistency']['status'],
  language: Language
): string {
  const labels: Record<typeof status, { ar: string; en: string }> = {
    consistent_verified_reference: {
      ar: 'متسق (مرجع موثق — غير مصدّق للإصدار)',
      en: 'Consistent (Verified Ref — Not Certified)',
    },
    consistent_user_recorded: {
      ar: 'متسق (تسجيل مستخدم — يحتاج تحقق مرجعي)',
      en: 'Consistent (User-Recorded — Ref Review Pending)',
    },
    review_required: {
      ar: 'يتطلب مراجعة واستكمال أدلة',
      en: 'Review / Evidence Required',
    },
    blocked_or_conflicting: {
      ar: 'مرفوض / متعارض منطقيًا',
      en: 'Blocked / Conflicting Evidence',
    },
    nonconforming: {
      ar: 'غير مطابق — يتطلب متابعة',
      en: 'Nonconforming — Action Required',
    },
  };
  return labels[status][language];
}

function getBatchConsistencyLabel(
  status: ReturnType<typeof evaluateBatchQualityStatus>['computedConsistency']['status'],
  language: Language
): string {
  const labels: Record<typeof status, { ar: string; en: string }> = {
    consistent_passed: {
      ar: 'مدعوم بفحص مطابق (غير مصدّق للإصدار)',
      en: 'Inspection-Backed Pass (Not Certified)',
    },
    unsupported_passed: {
      ar: 'اعتماد غير مدعوم بفحص — يتطلب مراجعة',
      en: 'Unsupported Pass — Review Required',
    },
    nonconforming: {
      ar: 'ملاحظة عدم مطابقة مسجلة',
      en: 'Nonconforming Recorded',
    },
    conditional: {
      ar: 'مقبول بشروط / متابعة',
      en: 'Conditional / Follow-up',
    },
    review_required: {
      ar: 'مراجعة سلامة الجودة مطلوبة',
      en: 'Quality Review Required',
    },
    pending_or_missing: {
      ar: 'قيد الانتظار / بدون فحص مكتمل',
      en: 'Pending / Awaiting Completed Inspection',
    },
  };
  return labels[status][language];
}

export function buildReportData(
  db: FoodTraceDatabase,
  options: ReportFilterOptions
): ReportTableData {
  const {
    reportType,
    categoryFilter,
    dateFrom,
    dateTo,
    search,
    language,
    referenceDate = getTodayDateOnly(),
  } = options;

  const t = (ar: string, en: string) => (language === 'ar' ? ar : en);
  const productMap = new Map<string, Product>(db.products.map((p) => [p.id, p]));
  const q = search.trim().toLowerCase();
  const fromDay = dateFrom ? parseDateOnlyToDayNumber(dateFrom) : null;
  const toDay = dateTo ? parseDateOnlyToDayNumber(dateTo) : null;

  const matchProduct = (productId: string) => {
    const p = productMap.get(productId);
    if (categoryFilter !== 'all' && p?.category !== categoryFilter) return false;
    return true;
  };

  const matchDate = (dateStr: string) => {
    const day = parseDateOnlyToDayNumber(dateStr);
    if (fromDay !== null && day !== null && day < fromDay) return false;
    if (toDay !== null && day !== null && day > toDay) return false;
    return true;
  };

  if (reportType === 'inventory') {
    const rows = db.products
      .filter((p) => (categoryFilter === 'all' ? true : p.category === categoryFilter))
      .filter((p) =>
        !q
          ? true
          : p.id.toLowerCase().includes(q) ||
            (p.productCode?.toLowerCase().includes(q) ?? false) ||
            p.nameAr.toLowerCase().includes(q) ||
            p.nameEn.toLowerCase().includes(q) ||
            p.manufacturer.toLowerCase().includes(q)
      )
      .map((p) => [
        p.productCode ? `${p.id} (${p.productCode})` : p.id,
        language === 'ar' ? p.nameAr : p.nameEn,
        CATEGORY_LABELS[p.category][language],
        p.manufacturer,
        `${p.netWeight} ${p.netWeightUnit}`,
        PRODUCT_STATUS_LABELS[p.status][language],
      ]);
    return {
      headers: [
        t('المعرف', 'ID'),
        t('المنتج', 'Product'),
        t('التصنيف', 'Category'),
        t('المصنع', 'Manufacturer'),
        t('الوزن', 'Net Weight'),
        t('الحالة', 'Status'),
      ],
      rows,
    };
  }

  if (reportType === 'batches' || reportType === 'expiry') {
    const list = db.batches
      .filter((b) => matchProduct(b.productId) && matchDate(b.productionDate))
      .map((b) => ({
        batch: b,
        prod: productMap.get(b.productId),
        expiry: evaluateExpiryStatus(
          b.productionDate,
          b.expirationDate,
          db.settings.expiryWarningDays,
          referenceDate
        ),
        qualityEval: evaluateBatchQualityStatus(b, db),
      }))
      .filter(({ batch, prod, expiry }) => {
        if (!q) return true;
        const expiryLabel = EXPIRY_STATUS_LABELS[expiry.status][language].toLowerCase();
        return (
          batch.batchNumber.toLowerCase().includes(q) ||
          batch.productionLocation.toLowerCase().includes(q) ||
          (prod?.nameAr.toLowerCase().includes(q) ?? false) ||
          (prod?.nameEn.toLowerCase().includes(q) ?? false) ||
          (reportType === 'expiry' && expiryLabel.includes(q))
        );
      });

    if (reportType === 'batches') {
      return {
        headers: [
          t('رقم الدفعة', 'Batch No.'),
          t('المنتج', 'Product'),
          t('الإنتاج', 'Production'),
          t('الانتهاء', 'Expiration'),
          t('الكمية', 'Quantity'),
          t('الجودة المسجلة', 'Recorded Quality'),
          t('اتساق الأدلة المحسوب', 'Computed Quality Consistency'),
          t('الموقع', 'Location'),
        ],
        rows: list.map(({ batch, prod, qualityEval }) => {
          const consistencyLabel = getBatchConsistencyLabel(
            qualityEval.computedConsistency.status,
            language
          );
          const archiveSuffix =
            batch.lifecycleState === 'archived'
              ? ` [${RECORD_LIFECYCLE_LABELS.archived[language]}]`
              : '';
          const issueText =
            qualityEval.computedConsistency.issues.length > 0
              ? ` — ${qualityEval.computedConsistency.issues
                  .map((iss) => formatQualityIntegrityIssue(iss, language))
                  .join(' · ')}`
              : '';
          return [
            `${batch.batchNumber}${archiveSuffix}`,
            prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : batch.productId,
            batch.productionDate,
            batch.expirationDate ?? t('غير مسجل', 'Missing'),
            `${batch.quantityProduced} ${batch.unit}`,
            QUALITY_STATUS_LABELS[batch.qualityStatus][language],
            `${consistencyLabel}${issueText}`,
            batch.productionLocation,
          ];
        }),
      };
    }

    return {
      headers: [
        t('رقم الدفعة', 'Batch No.'),
        t('المنتج', 'Product'),
        t('تاريخ الانتهاء', 'Expiration Date'),
        t('الأيام المتبقية', 'Days Remaining'),
        t('حالة الصلاحية', 'Expiry Status'),
      ],
      rows: list.map(({ batch, prod, expiry }) => [
        batch.lifecycleState === 'archived'
          ? `${batch.batchNumber} [${RECORD_LIFECYCLE_LABELS.archived[language]}]`
          : batch.batchNumber,
        prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : batch.productId,
        batch.expirationDate ?? t('غير مسجل', 'Missing'),
        expiry.daysRemaining !== null ? String(expiry.daysRemaining) : '—',
        EXPIRY_STATUS_LABELS[expiry.status][language],
      ]),
    };
  }

  if (reportType === 'quality') {
    const list = db.inspections
      .filter((ins) => matchProduct(ins.productId) && matchDate(ins.inspectionDate))
      .filter((ins) => {
        const prod = productMap.get(ins.productId);
        if (!q) return true;
        return (
          ins.id.toLowerCase().includes(q) ||
          ins.inspectorName.toLowerCase().includes(q) ||
          (prod?.nameAr.toLowerCase().includes(q) ?? false) ||
          (prod?.nameEn.toLowerCase().includes(q) ?? false)
        );
      });

    return {
      headers: [
        t('معرف الفحص', 'Inspection ID'),
        t('المنتج', 'Product'),
        t('التاريخ', 'Date'),
        t('المفتش', 'Inspector'),
        t('النتيجة المسجلة', 'Recorded Status'),
        t('أساس التحقق', 'Verification Basis'),
        t('تقييم الاتساق المحسوب', 'Computed Consistency'),
        t('ملاحظات (غير موثقة مخبريًا)', 'Unverified Field/Lab Notes'),
      ],
      rows: list.map((ins) => {
        const prod = productMap.get(ins.productId);
        const audit = auditInspectionIntegrity(ins, db, { mode: 'inspect' });
        const lifecycleSuffix = !isActiveInspection(ins)
          ? ` [${RECORD_LIFECYCLE_LABELS[ins.lifecycleState ?? 'voided'][language]}]`
          : '';
        const issueSummary =
          audit.computedConsistency.issues.length > 0
            ? ` — ${audit.computedConsistency.issues
                .map((i) => formatQualityIntegrityIssue(i, language))
                .join(' · ')}`
            : '';
        return [
          `${ins.id}${lifecycleSuffix}`,
          prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : ins.productId,
          ins.inspectionDate,
          ins.inspectorName,
          QUALITY_STATUS_LABELS[ins.overallStatus][language],
          getVerificationStateLabel(ins.verificationState, language),
          `${getInspectionConsistencyLabel(audit.computedConsistency.status, language)}${issueSummary}`,
          ins.labTestSummary
            ? `${t('[ملاحظة مستخدم غير موثقة مخبريًا]', '[Unverified User Note]')} ${ins.labTestSummary}`
            : '—',
        ];
      }),
    };
  }

  if (reportType === 'nutrition') {
    const list = db.products
      .filter((p) => (categoryFilter === 'all' ? true : p.category === categoryFilter))
      .filter((p) =>
        !q
          ? true
          : p.id.toLowerCase().includes(q) ||
            p.nameAr.toLowerCase().includes(q) ||
            p.nameEn.toLowerCase().includes(q)
      );
    const missingText = t('غير متوفر', 'N/A');
    return {
      headers: [
        t('المنتج', 'Product'),
        t('الأساس', 'Basis'),
        'kcal',
        t('بروتين (g)', 'Protein (g)'),
        t('كربوهيدرات (g)', 'Carbs (g)'),
        t('دهون (g)', 'Fat (g)'),
        t('صوديوم (mg)', 'Sodium (mg)'),
      ],
      rows: list.map((p) => [
        language === 'ar' ? p.nameAr : p.nameEn,
        p.nutrition.basis,
        formatNutrientDisplay(p.nutrition.energyKcal, 1, missingText),
        formatNutrientDisplay(p.nutrition.proteinG, 1, missingText),
        formatNutrientDisplay(p.nutrition.carbohydratesG, 1, missingText),
        formatNutrientDisplay(p.nutrition.totalFatG, 1, missingText),
        formatNutrientDisplay(p.nutrition.sodiumMg, 1, missingText),
      ]),
    };
  }

  // missing_docs
  const missingItems: string[][] = [];
  for (const p of db.products) {
    if (p.lifecycleState === 'archived' || p.status === 'archived') continue;
    if (categoryFilter !== 'all' && p.category !== categoryFilter) continue;
    const gaps: string[] = [];
    if (hasMissingNutritionFields(p.nutrition)) {
      gaps.push(t('قيم غذائية ناقصة', 'Incomplete nutrition'));
    }
    if (!p.qualityReferenceId) {
      gaps.push(t('بدون مرجع مواصفة', 'No linked standard'));
    }
    if (!p.storageInstructions) {
      gaps.push(t('بدون تعليمات تخزين', 'Missing storage instructions'));
    }
    if (!p.lastVerifiedDate) {
      gaps.push(t('بدون تاريخ تحقق', 'No verification date'));
    }
    if (gaps.length > 0) {
      const name = language === 'ar' ? p.nameAr : p.nameEn;
      const gapText = gaps.join(' · ');
      if (
        !q ||
        p.nameAr.toLowerCase().includes(q) ||
        p.nameEn.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        gapText.toLowerCase().includes(q)
      ) {
        missingItems.push([p.id, name, gapText]);
      }
    }
  }
  for (const b of db.batches) {
    if (b.lifecycleState === 'archived') continue;
    if (!matchProduct(b.productId) || !matchDate(b.productionDate)) continue;
    const prod = productMap.get(b.productId);
    const gaps: string[] = [];
    if (!b.expirationDate) {
      gaps.push(t('دفعة بدون تاريخ انتهاء مسجل', 'Batch missing expiry date'));
    }
    const batchQuality = evaluateBatchQualityStatus(b, db);
    if (batchQuality.computedConsistency.issues.length > 0) {
      gaps.push(
        ...batchQuality.computedConsistency.issues.map((iss) =>
          formatQualityIntegrityIssue(iss, language)
        )
      );
    } else if (batchQuality.computedConsistency.status === 'unsupported_passed') {
      gaps.push(t('اعتماد جودة غير مدعوم بفحص — يتطلب مراجعة', 'Unsupported passed status — review required'));
    } else if (batchQuality.computedConsistency.status === 'review_required') {
      gaps.push(t('أدلة جودة غير مكتملة أو متعارضة — يتطلب مراجعة', 'Incomplete or conflicting quality evidence — review required'));
    }
    if (batchQuality.evidenceCompleteness.unresolvedCorrectiveActionsCount > 0) {
      gaps.push(
        t(
          `إجراءات تصحيحية مفتوحة (${batchQuality.evidenceCompleteness.unresolvedCorrectiveActionsCount})`,
          `Open corrective actions (${batchQuality.evidenceCompleteness.unresolvedCorrectiveActionsCount})`
        )
      );
    }
    if (gaps.length > 0) {
      const label = `${b.batchNumber} (${prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : b.productId})`;
      const gapText = gaps.join(' · ');
      if (
        !q ||
        b.batchNumber.toLowerCase().includes(q) ||
        (prod?.nameAr.toLowerCase().includes(q) ?? false) ||
        (prod?.nameEn.toLowerCase().includes(q) ?? false) ||
        gapText.toLowerCase().includes(q)
      ) {
        missingItems.push([b.batchNumber, label, gapText]);
      }
    }
  }
  for (const ins of db.inspections) {
    if (!isActiveInspection(ins)) continue;
    if (!matchProduct(ins.productId) || !matchDate(ins.inspectionDate)) continue;
    const audit = auditInspectionIntegrity(ins, db, { mode: 'inspect' });
    if (!audit.computedConsistency.valid || audit.evidenceCompleteness.status !== 'complete') {
      const prod = productMap.get(ins.productId);
      const label = `${ins.id} (${prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : ins.productId})`;
      const gaps: string[] = [];
      if (!audit.computedConsistency.valid) {
        gaps.push(
          ...audit.computedConsistency.issues.map((i) => formatQualityIntegrityIssue(i, language))
        );
      } else if (audit.evidenceCompleteness.status !== 'complete') {
        gaps.push(t('أدلة فحص غير مكتملة', 'Incomplete inspection checklist evidence'));
      }
      const gapText = gaps.join(' · ');
      if (
        !q ||
        ins.id.toLowerCase().includes(q) ||
        (prod?.nameAr.toLowerCase().includes(q) ?? false) ||
        (prod?.nameEn.toLowerCase().includes(q) ?? false) ||
        gapText.toLowerCase().includes(q)
      ) {
        missingItems.push([ins.id, label, gapText]);
      }
    }
  }
  return {
    headers: [
      t('المعرف', 'Record ID'),
      t('العنصر', 'Record Name'),
      t('النواقص المرصودة', 'Missing Documentation'),
    ],
    rows: missingItems,
  };
}
