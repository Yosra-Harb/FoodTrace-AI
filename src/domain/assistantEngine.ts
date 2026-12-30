import {
  CATEGORY_LABELS,
  EXPIRY_STATUS_LABELS,
  ISSUING_ORG_LABELS,
  QUALITY_STATUS_LABELS,
} from '../config/constants';
import type {
  Batch,
  Language,
  PageRoute,
  Product,
  QualityInspection,
  StandardReference,
  StorageInstruction,
} from '../types';
import { evaluateExpiryStatus, getTodayDateOnly } from '../utils/date';
import { formatNutrientDisplay, hasMissingNutritionFields } from './nutritionEngine';
import { evaluateBatchQualityStatus, formatQualityIntegrityIssue } from './qualityIntegrity';

export interface AssistantCitation {
  type: 'product' | 'batch' | 'standard' | 'storage' | 'inspection';
  id: string;
  label: string;
  targetRoute: PageRoute;
  isDemo?: boolean;
}

export interface AssistantResponse {
  answer: string;
  citations: AssistantCitation[];
  suggestedRoute?: { route: PageRoute; label: string };
  insufficientEvidence: boolean;
}

export interface AssistantKnowledgeContext {
  products: Product[];
  batches: Batch[];
  standards: StandardReference[];
  inspections: QualityInspection[];
  storageInstructions: StorageInstruction[];
  warningDays: number;
  language: Language;
  referenceDate?: string;
}

export const INSUFFICIENT_EVIDENCE_AR =
  'المعلومات المتوفرة غير كافية لتقديم إجابة موثوقة. يرجى مراجعة البيانات المعتمدة أو المختص المسؤول.';

export const INSUFFICIENT_EVIDENCE_EN =
  'Available verified information is insufficient to provide a reliable answer. Please consult the documented records or a qualified specialist.';

function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  'ما',
  'هو',
  'هي',
  'هل',
  'من',
  'في',
  'عن',
  'على',
  'الي',
  'او',
  'مع',
  'منتج',
  'المنتج',
  'منتجات',
  'غذائي',
  'غذائيه',
  'قيم',
  'القيم',
  'تغذيه',
  'تخزين',
  'تعليمات',
  'حفظ',
  'حراره',
  'جوده',
  'مواصفه',
  'معيار',
  'سعر',
  'اعطني',
  'ابحث',
  'ماهي',
  'what',
  'which',
  'are',
  'is',
  'the',
  'for',
  'and',
  'of',
  'in',
  'to',
  'show',
  'lookup',
  'find',
  'product',
  'food',
  'nutrition',
  'facts',
  'storage',
  'instructions',
  'quality',
  'standard',
]);

function findMatchingProducts(queryNorm: string, products: Product[]): Product[] {
  const tokens = queryNorm
    .split(' ')
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  if (tokens.length === 0) return [];

  const scored = products
    .map((p) => {
      const haystack = normalizeQuery(
        `${p.id} ${p.productCode ?? ''} ${p.nameAr} ${p.nameEn} ${p.manufacturer} ${CATEGORY_LABELS[p.category].ar} ${CATEGORY_LABELS[p.category].en}`
      );
      const matchCount = tokens.filter((tok) => haystack.includes(tok)).length;
      return { product: p, matchCount };
    })
    .filter((entry) => entry.matchCount > 0)
    .sort((a, b) => b.matchCount - a.matchCount);

  return scored.map((s) => s.product);
}

function findMatchingBatches(queryNorm: string, batches: Batch[], products: Product[]): Batch[] {
  const productMap = new Map(products.map((p) => [p.id, p]));
  const tokens = queryNorm.split(' ').filter((t) => t.length >= 2);

  return batches.filter((b) => {
    const prod = productMap.get(b.productId);
    const haystack = normalizeQuery(
      `${b.batchNumber} ${b.productionLocation} ${prod?.nameAr ?? ''} ${prod?.nameEn ?? ''} ${b.rawMaterialLots.join(' ')}`
    );
    return tokens.some((tok) => haystack.includes(tok));
  });
}

/**
 * Deterministic knowledge-retrieval assistant operating strictly over stored FoodTrace AI records.
 * Never fabricates nutritional facts, safety claims, shelf-life numbers, or regulatory limits.
 */
export function queryKnowledgeAssistant(
  rawQuery: string,
  ctx: AssistantKnowledgeContext
): AssistantResponse {
  const lang = ctx.language;
  const queryNorm = normalizeQuery(rawQuery);
  const refDate = ctx.referenceDate ?? getTodayDateOnly();

  if (!queryNorm || queryNorm.length < 2) {
    return {
      answer: lang === 'ar' ? INSUFFICIENT_EVIDENCE_AR : INSUFFICIENT_EVIDENCE_EN,
      citations: [],
      insufficientEvidence: true,
    };
  }

  // Disallow medical diagnosis or food-safety certification claims explicitly
  const unsafeIntentKeywords = [
    'مرض',
    'علاج',
    'تشخيص',
    'تسمم',
    'آمن للأكل',
    'امن للاكل',
    'حلال',
    'فتوى',
    'diagnose',
    'cure',
    'medical',
    'safe to eat',
    'certify',
  ];
  if (unsafeIntentKeywords.some((kw) => queryNorm.includes(normalizeQuery(kw)))) {
    return {
      answer:
        lang === 'ar'
          ? `${INSUFFICIENT_EVIDENCE_AR} (تقتصر هذه الأداة المعرفية على استرجاع البيانات المسجلة ولا تقدم استشارات طبية أو شهادات سلامة غذائية).`
          : `${INSUFFICIENT_EVIDENCE_EN} (This knowledge assistant retrieves stored records only and cannot provide medical advice or certify food safety.)`,
      citations: [],
      insufficientEvidence: true,
    };
  }

  const productMap = new Map(ctx.products.map((p) => [p.id, p]));
  const activeBatches = ctx.batches.filter((b) => b.lifecycleState !== 'archived');
  const activeProducts = ctx.products.filter(
    (p) => p.lifecycleState !== 'archived' && p.status !== 'archived'
  );

  // Intent 1: Expiring or expired batches
  if (
    queryNorm.includes('منتهي') ||
    queryNorm.includes('صلاحيه') ||
    queryNorm.includes('تنتهي') ||
    queryNorm.includes('انتهاء') ||
    queryNorm.includes('قرب') ||
    queryNorm.includes('expir')
  ) {
    const expiringOrExpired = activeBatches
      .map((b) => ({
        batch: b,
        evalResult: evaluateExpiryStatus(b.productionDate, b.expirationDate, ctx.warningDays, refDate),
      }))
      .filter(
        ({ evalResult }) =>
          evalResult.status === 'expiring_soon' || evalResult.status === 'expired'
      );

    if (expiringOrExpired.length === 0) {
      return {
        answer:
          lang === 'ar'
            ? `بناءً على السجلات النشطة (${activeBatches.length} دفعة)، لا توجد دفعات منتهية الصلاحية أو تقترب من الانتهاء ضمن نافذة التنبيه (${ctx.warningDays} يومًا).`
            : `Based on the ${activeBatches.length} active batches, there are currently no expired batches or batches within the ${ctx.warningDays}-day alert window.`,
        citations: [],
        suggestedRoute: {
          route: 'storage',
          label: lang === 'ar' ? 'فتح الصلاحية والتخزين' : 'Open Shelf Life & Storage',
        },
        insufficientEvidence: false,
      };
    }

    const lines = expiringOrExpired.slice(0, 5).map(({ batch, evalResult }) => {
      const prod = productMap.get(batch.productId);
      const pName = prod ? (lang === 'ar' ? prod.nameAr : prod.nameEn) : batch.productId;
      const statusText = EXPIRY_STATUS_LABELS[evalResult.status][lang];
      return lang === 'ar'
        ? `- دفعة ${batch.batchNumber} (${pName}): ${statusText} · تاريخ الانتهاء المسجل: ${batch.expirationDate ?? 'غير مسجل'}`
        : `- Batch ${batch.batchNumber} (${pName}): ${statusText} · Recorded expiry: ${batch.expirationDate ?? 'Missing'}`;
    });

    return {
      answer:
        (lang === 'ar'
          ? `تم العثور على ${expiringOrExpired.length} دفعة منتهية أو قريبة من الانتهاء (نافذة التنبيه: ${ctx.warningDays} يومًا):\n`
          : `Found ${expiringOrExpired.length} expired or approaching-expiry batches (${ctx.warningDays}-day threshold):\n`) +
        lines.join('\n'),
      citations: expiringOrExpired.slice(0, 5).map(({ batch }) => ({
        type: 'batch',
        id: batch.id,
        label: `${batch.batchNumber}`,
        targetRoute: 'batches',
        isDemo: batch.isDemo,
      })),
      suggestedRoute: {
        route: 'storage',
        label: lang === 'ar' ? 'مراجعة الصلاحية والتخزين' : 'Review Shelf Life & Storage',
      },
      insufficientEvidence: false,
    };
  }

  // Intent 2: Missing documentation / missing nutrition
  if (
    queryNorm.includes('ناقص') ||
    queryNorm.includes('مفقود') ||
    queryNorm.includes('وثائق') ||
    queryNorm.includes('توثيق') ||
    queryNorm.includes('missing') ||
    queryNorm.includes('incomplete')
  ) {
    const missingNutrition = activeProducts.filter((p) => hasMissingNutritionFields(p.nutrition));
    const missingStandards = activeProducts.filter((p) => !p.qualityReferenceId);
    const missingExpiryBatches = activeBatches.filter((b) => !b.expirationDate);

    if (
      missingNutrition.length === 0 &&
      missingStandards.length === 0 &&
      missingExpiryBatches.length === 0
    ) {
      return {
        answer:
          lang === 'ar'
            ? 'جميع المنتجات والدفعات المسجلة تحتوي على الحقول الأساسية للتغذية والصلاحية والمراجع.'
            : 'All registered products and batches currently contain core nutrition, expiry, and reference fields.',
        citations: [],
        suggestedRoute: {
          route: 'reports',
          label: lang === 'ar' ? 'عرض تقرير الوثائق الناقصة' : 'View Missing Documentation Report',
        },
        insufficientEvidence: false,
      };
    }

    const details: string[] = [];
    if (missingNutrition.length > 0) {
      details.push(
        lang === 'ar'
          ? `- منتجات ينقصها ملف قيم غذائية مكتمل (${missingNutrition.length}): ${missingNutrition.map((p) => p.nameAr).join('، ')}`
          : `- Products with incomplete nutrition profiles (${missingNutrition.length}): ${missingNutrition.map((p) => p.nameEn).join(', ')}`
      );
    }
    if (missingStandards.length > 0) {
      details.push(
        lang === 'ar'
          ? `- منتجات بدون مرجع جودة مرتبط (${missingStandards.length}): ${missingStandards.map((p) => p.nameAr).join('، ')}`
          : `- Products without a linked quality standard (${missingStandards.length}): ${missingStandards.map((p) => p.nameEn).join(', ')}`
      );
    }
    if (missingExpiryBatches.length > 0) {
      details.push(
        lang === 'ar'
          ? `- دفعات بدون تاريخ انتهاء مسجل (${missingExpiryBatches.length}): ${missingExpiryBatches.map((b) => b.batchNumber).join('، ')}`
          : `- Batches missing recorded expiry date (${missingExpiryBatches.length}): ${missingExpiryBatches.map((b) => b.batchNumber).join(', ')}`
      );
    }

    return {
      answer: details.join('\n'),
      citations: missingNutrition.slice(0, 4).map((p) => ({
        type: 'product',
        id: p.id,
        label: lang === 'ar' ? p.nameAr : p.nameEn,
        targetRoute: 'products',
        isDemo: p.isDemo,
      })),
      suggestedRoute: {
        route: 'reports',
        label: lang === 'ar' ? 'فتح تقرير النواقص' : 'Open Missing Docs Report',
      },
      insufficientEvidence: false,
    };
  }

  // Intent 3: Specific batch lookup
  const isBatchQuery =
    queryNorm.includes('دفعه') ||
    queryNorm.includes('تشغيله') ||
    queryNorm.includes('batch') ||
    queryNorm.includes('lot') ||
    /b-\d+|bt-/i.test(rawQuery);

  const matchedBatches = findMatchingBatches(queryNorm, ctx.batches, ctx.products);
  if (isBatchQuery && matchedBatches.length > 0) {
    const b = matchedBatches[0];
    const prod = productMap.get(b.productId);
    const expiry = evaluateExpiryStatus(b.productionDate, b.expirationDate, ctx.warningDays, refDate);
    const qualityEval = evaluateBatchQualityStatus(b, {
      products: ctx.products,
      batches: ctx.batches,
      standards: ctx.standards,
      inspections: ctx.inspections,
    });
    const pName = prod ? (lang === 'ar' ? prod.nameAr : prod.nameEn) : b.productId;
    const issueSummaryAr = qualityEval.computedConsistency.issues
      .map((iss) => formatQualityIntegrityIssue(iss, 'ar'))
      .join(' · ');
    const issueSummaryEn = qualityEval.computedConsistency.issues
      .map((iss) => formatQualityIntegrityIssue(iss, 'en'))
      .join(' · ');

    const consistencyNoteAr =
      qualityEval.computedConsistency.status === 'unsupported_passed' ||
      qualityEval.computedConsistency.status === 'review_required' ||
      qualityEval.computedConsistency.issues.length > 0
        ? `تحذير اتساق — مراجعة مطلوبة: ${issueSummaryAr || 'توجد أدلة غير مكتملة أو متعارضة تتطلب مراجعة المختص.'}`
        : qualityEval.computedConsistency.status === 'consistent_passed'
          ? `فحوصات مرتبطة (${qualityEval.evidenceCompleteness.linkedInspectionsCount}) تدعم السجل التشغيلي${qualityEval.evidenceCompleteness.hasUnverifiedStandardOnLatest ? ' (تنبيه: المواصفة المرجعية قيد المراجعة)' : ''}.`
          : `فحوصات مرتبطة: ${qualityEval.evidenceCompleteness.linkedInspectionsCount} · إجراءات تصحيحية مفتوحة: ${qualityEval.evidenceCompleteness.unresolvedCorrectiveActionsCount}.`;
    const consistencyNoteEn =
      qualityEval.computedConsistency.status === 'unsupported_passed' ||
      qualityEval.computedConsistency.status === 'review_required' ||
      qualityEval.computedConsistency.issues.length > 0
        ? `Consistency Warning — Review Required: ${issueSummaryEn || 'Incomplete or conflicting inspection evidence requires professional review.'}`
        : qualityEval.computedConsistency.status === 'consistent_passed'
          ? `Linked inspections (${qualityEval.evidenceCompleteness.linkedInspectionsCount}) support recorded operational checklist${qualityEval.evidenceCompleteness.hasUnverifiedStandardOnLatest ? ' (Notice: linked standard is still pending review)' : ''}.`
          : `Linked inspections: ${qualityEval.evidenceCompleteness.linkedInspectionsCount} · Open corrective actions: ${qualityEval.evidenceCompleteness.unresolvedCorrectiveActionsCount}.`;

    return {
      answer:
        lang === 'ar'
          ? `بيانات الدفعة المسجلة (${b.batchNumber}):\n- المنتج: ${pName}\n- تاريخ الإنتاج: ${b.productionDate} · تاريخ الانتهاء المسجل: ${b.expirationDate ?? 'غير مسجل'}\n- حالة الصلاحية المحسوبة: ${EXPIRY_STATUS_LABELS[expiry.status].ar}\n- حالة مراجعة الجودة المسجلة: ${QUALITY_STATUS_LABELS[b.qualityStatus].ar}\n- تقييم اتساق الأدلة: ${consistencyNoteAr}\n- الكمية: ${b.quantityProduced} ${b.unit} · الموقع: ${b.productionLocation}\nملاحظة: حالة الصلاحية وجودة السجلات لا تمثل شهادة سلامة غذائية أو تصريح تداول تجاري.`
          : `Recorded batch details (${b.batchNumber}):\n- Product: ${pName}\n- Production: ${b.productionDate} · Recorded Expiry: ${b.expirationDate ?? 'Missing'}\n- Calculated Expiry Status: ${EXPIRY_STATUS_LABELS[expiry.status].en}\n- Recorded Quality Status: ${QUALITY_STATUS_LABELS[b.qualityStatus].en}\n- Evidence Consistency: ${consistencyNoteEn}\n- Quantity: ${b.quantityProduced} ${b.unit} · Location: ${b.productionLocation}\nNotice: Expiry and record consistency do not certify food safety or authorize commercial release.`,
      citations: [
        {
          type: 'batch',
          id: b.id,
          label: b.batchNumber,
          targetRoute: 'batches',
          isDemo: b.isDemo,
        },
        ...(prod
          ? [
              {
                type: 'product' as const,
                id: prod.id,
                label: lang === 'ar' ? prod.nameAr : prod.nameEn,
                targetRoute: 'products' as PageRoute,
                isDemo: prod.isDemo,
              },
            ]
          : []),
      ],
      suggestedRoute: {
        route: 'batches',
        label: lang === 'ar' ? 'فتح تتبع الدفعات' : 'Open Batch Tracking',
      },
      insufficientEvidence: false,
    };
  }

  // Intent 4: Product-specific queries (nutrition, storage, quality standards, general lookup)
  const matchedProducts = findMatchingProducts(queryNorm, ctx.products);
  if (matchedProducts.length > 0) {
    const product = matchedProducts[0];
    const pName = lang === 'ar' ? product.nameAr : product.nameEn;

    // Storage sub-intent
    if (
      queryNorm.includes('تخزين') ||
      queryNorm.includes('حفظ') ||
      queryNorm.includes('حراره') ||
      queryNorm.includes('storage') ||
      queryNorm.includes('temperature')
    ) {
      const storageRec = ctx.storageInstructions.find((s) => s.productId === product.id);
      if (!product.storageInstructions && !storageRec) {
        return {
          answer: lang === 'ar' ? INSUFFICIENT_EVIDENCE_AR : INSUFFICIENT_EVIDENCE_EN,
          citations: [
            {
              type: 'product',
              id: product.id,
              label: pName,
              targetRoute: 'storage',
              isDemo: product.isDemo,
            },
          ],
          insufficientEvidence: true,
        };
      }

      return {
        answer:
          lang === 'ar'
            ? `إرشادات التخزين المسجلة للمنتج (${pName}):\n- التعليمات: ${product.storageInstructions || 'غير مسجلة'}\n${storageRec ? `- نطاق الحرارة الموثق: ${storageRec.temperatureRange}\n- ملاحظات الرطوبة والضوء: ${storageRec.humidityRange} · ${storageRec.lightAndPackagingNotes}\n- المرجع: ${storageRec.referenceSource}` : `- مصدر البيانات: ${product.dataSource}`}`
            : `Recorded storage instructions for (${pName}):\n- Instructions: ${product.storageInstructions || 'Not recorded'}\n${storageRec ? `- Temperature Range: ${storageRec.temperatureRange}\n- Humidity & Light: ${storageRec.humidityRange} · ${storageRec.lightAndPackagingNotes}\n- Reference: ${storageRec.referenceSource}` : `- Source: ${product.dataSource}`}`,
        citations: [
          {
            type: 'product',
            id: product.id,
            label: pName,
            targetRoute: 'storage',
            isDemo: product.isDemo,
          },
        ],
        suggestedRoute: {
          route: 'storage',
          label: lang === 'ar' ? 'فتح الصلاحية والتخزين' : 'Open Shelf Life & Storage',
        },
        insufficientEvidence: false,
      };
    }

    // Quality standards sub-intent
    if (
      queryNorm.includes('جوده') ||
      queryNorm.includes('مواصفه') ||
      queryNorm.includes('معيار') ||
      queryNorm.includes('فحص') ||
      queryNorm.includes('quality') ||
      queryNorm.includes('standard')
    ) {
      const standard = product.qualityReferenceId
        ? ctx.standards.find((s) => s.id === product.qualityReferenceId)
        : undefined;
      if (!standard) {
        return {
          answer:
            lang === 'ar'
              ? `لم يتم ربط مواصفة معتمدة وموثقة بالمنتج (${pName}) بعد. يرجى مراجعة وحدة الجودة والمواصفات وإضافة مرجع متوافق مع تصنيف المنتج.`
              : `No verified standard reference is linked to (${pName}) yet. Please review Quality & Standards to link a category-matching reference.`,
          citations: [
            {
              type: 'product',
              id: product.id,
              label: pName,
              targetRoute: 'quality',
              isDemo: product.isDemo,
            },
          ],
          suggestedRoute: {
            route: 'quality',
            label: lang === 'ar' ? 'فتح الجودة والمواصفات' : 'Open Quality & Standards',
          },
          insufficientEvidence: true,
        };
      }

      const verifText =
        standard.verificationStatus === 'verified'
          ? lang === 'ar'
            ? 'مرجع موثق'
            : 'Verified Reference'
          : lang === 'ar'
            ? 'قيد المراجعة الفنية (غير موثق بعد)'
            : 'Pending Technical Review (Not Yet Verified)';

      const reqLines = standard.requirements
        .slice(0, 4)
        .map((r) => `- ${lang === 'ar' ? r.titleAr : r.titleEn}: ${r.requirement}`)
        .join('\n');

      return {
        answer:
          lang === 'ar'
            ? `المرجع الفني المرتبط بالمنتج (${pName}):\n- المواصفة: ${standard.title} (${standard.referenceNumber})\n- حالة التحقق: ${verifText}\n- الجهة المصدرة: ${ISSUING_ORG_LABELS[standard.issuingOrganization].ar}\n- المتطلبات المسجلة:\n${reqLines}\nملاحظة: عرض المرجع لا يعني تصديقًا أو شهادة مطابقة رسمية.`
            : `Linked technical reference for (${pName}):\n- Standard: ${standard.title} (${standard.referenceNumber})\n- Verification Status: ${verifText}\n- Issuing Body: ${ISSUING_ORG_LABELS[standard.issuingOrganization].en}\n- Recorded Criteria:\n${reqLines}\nNotice: Displaying a reference does not constitute regulatory certification.`,
        citations: [
          {
            type: 'standard',
            id: standard.id,
            label: `${standard.referenceNumber}`,
            targetRoute: 'quality',
            isDemo: standard.isDemo,
          },
        ],
        suggestedRoute: {
          route: 'quality',
          label: lang === 'ar' ? 'عرض المعايير والفحوصات' : 'View Standards & Inspections',
        },
        insufficientEvidence: false,
      };
    }

    // Nutrition or general product summary
    const n = product.nutrition;
    const missingLabel = lang === 'ar' ? 'غير متوفر' : 'Not available';
    const hasCoreNutrition =
      n.energyKcal !== null || n.proteinG !== null || n.totalFatG !== null;

    if (
      (queryNorm.includes('سعر') ||
        queryNorm.includes('تغذ') ||
        queryNorm.includes('غذائ') ||
        queryNorm.includes('بروتين') ||
        queryNorm.includes('دهون') ||
        queryNorm.includes('nutrition') ||
        queryNorm.includes('calorie')) &&
      !hasCoreNutrition
    ) {
      return {
        answer:
          lang === 'ar'
            ? `${INSUFFICIENT_EVIDENCE_AR} المنتج (${pName}) لا يحتوي حاليًا على بيانات تغذوية موثقة.`
            : `${INSUFFICIENT_EVIDENCE_EN} Product (${pName}) currently has no documented nutrition values.`,
        citations: [
          {
            type: 'product',
            id: product.id,
            label: pName,
            targetRoute: 'products',
            isDemo: product.isDemo,
          },
        ],
        suggestedRoute: {
          route: 'products',
          label: lang === 'ar' ? 'استكمال بيانات المنتج' : 'Complete Product Record',
        },
        insufficientEvidence: true,
      };
    }

    return {
      answer:
        lang === 'ar'
          ? `ملخص المنتج المسجل (${pName} · المعرف: ${product.id}):\n- التصنيف: ${CATEGORY_LABELS[product.category].ar} · المصنع: ${product.manufacturer}\n- القيم الغذائية لكل ${n.basis === '100g' ? '100 غرام' : '100 مل'}:\n  • الطاقة: ${formatNutrientDisplay(n.energyKcal, 1, missingLabel)} kcal\n  • البروتين: ${formatNutrientDisplay(n.proteinG, 1, missingLabel)} g · الكربوهيدرات: ${formatNutrientDisplay(n.carbohydratesG, 1, missingLabel)} g\n  • الدهون الكلية: ${formatNutrientDisplay(n.totalFatG, 1, missingLabel)} g · الصوديوم: ${formatNutrientDisplay(n.sodiumMg, 1, missingLabel)} mg\n- مصدر البيانات: ${product.dataSource}`
          : `Recorded product summary (${pName} · ID: ${product.id}):\n- Category: ${CATEGORY_LABELS[product.category].en} · Manufacturer: ${product.manufacturer}\n- Nutrition per ${n.basis}:\n  • Energy: ${formatNutrientDisplay(n.energyKcal, 1, missingLabel)} kcal\n  • Protein: ${formatNutrientDisplay(n.proteinG, 1, missingLabel)} g · Carbs: ${formatNutrientDisplay(n.carbohydratesG, 1, missingLabel)} g\n  • Total Fat: ${formatNutrientDisplay(n.totalFatG, 1, missingLabel)} g · Sodium: ${formatNutrientDisplay(n.sodiumMg, 1, missingLabel)} mg\n- Source: ${product.dataSource}`,
      citations: [
        {
          type: 'product',
          id: product.id,
          label: pName,
          targetRoute: 'products',
          isDemo: product.isDemo,
        },
      ],
      suggestedRoute: {
        route: 'nutrition',
        label: lang === 'ar' ? 'حساب الحصص في الحاسبة الغذائية' : 'Calculate in Nutrition Calculator',
      },
      insufficientEvidence: false,
    };
  }

  // Fallback for general standard queries without a product name
  if (
    queryNorm.includes('مواصفه') ||
    queryNorm.includes('معيار') ||
    queryNorm.includes('psi') ||
    queryNorm.includes('codex')
  ) {
    if (ctx.standards.length > 0) {
      return {
        answer:
          (lang === 'ar'
            ? `تتوفر في السجل المرجعي ${ctx.standards.length} مواصفات فنية مسجلة:\n`
            : `${ctx.standards.length} technical references are registered in the catalog:\n`) +
          ctx.standards
            .slice(0, 4)
            .map(
              (s) =>
                `- ${s.referenceNumber}: ${s.title} (${ISSUING_ORG_LABELS[s.issuingOrganization][lang]})`
            )
            .join('\n'),
        citations: ctx.standards.slice(0, 4).map((s) => ({
          type: 'standard',
          id: s.id,
          label: s.referenceNumber,
          targetRoute: 'quality',
          isDemo: s.isDemo,
        })),
        suggestedRoute: {
          route: 'quality',
          label: lang === 'ar' ? 'فتح الجودة والمواصفات' : 'Open Quality & Standards',
        },
        insufficientEvidence: false,
      };
    }
  }

  return {
    answer: lang === 'ar' ? INSUFFICIENT_EVIDENCE_AR : INSUFFICIENT_EVIDENCE_EN,
    citations: [],
    insufficientEvidence: true,
  };
}
