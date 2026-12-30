import { z } from 'zod';
import {
  auditBatchIntegrity,
  resolveBatchQuantityInput,
} from './batchIntegrity';
import {
  auditBatchQualityTransition,
  auditInspectionIntegrity,
  auditInspectionRecordConsistency,
  auditProductQualityLink,
} from './qualityIntegrity';
import { isValidDateOnly, isValidIsoTimestampWithTimezone } from '../utils/date';
import { isSafeAssetPathOrUrl, isSafeHttpUrl } from '../utils/security';

export const ProductCategorySchema = z.enum([
  'olive_oil',
  'dairy',
  'juices',
  'canned_food',
  'grains_legumes',
  'bakery',
  'agricultural',
  'other',
]);

export const WeightUnitSchema = z.enum(['g', 'kg', 'mg', 'ml', 'l']);
export const BatchUnitSchema = z.enum(['g', 'kg', 'mg', 'ml', 'l', 'units', 'cartons']);
export const NutritionBasisSchema = z.enum(['100g', '100ml']);
export const ProductStatusSchema = z.enum(['active', 'draft', 'archived', 'needs_review']);
export const VerificationStatusSchema = z.enum(['verified', 'pending_review', 'unverified']);

export const ExactDecimalQuantitySchema = z
  .object({
    raw: z.string().refine((val) => val.trim().length > 0, {
      message: 'القيمة النصية الخام للكمية مطلوبة / Raw decimal quantity text is required',
    }),
    canonicalText: z.string().min(1),
    unit: BatchUnitSchema,
    decimalScale: z.number().int().min(0).max(6),
    atomicValue: z.string().regex(/^\d+$/),
  })
  .superRefine((exact, ctx) => {
    const check = resolveBatchQuantityInput(
      Number(exact.canonicalText),
      exact,
      exact.unit,
      'distribution'
    );
    if (!check.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${check.messageAr} / ${check.messageEn}`,
        path: ['canonicalText'],
      });
    }
  });
export const BatchQualityStatusSchema = z.enum([
  'pending_review',
  'passed',
  'conditional',
  'failed',
  'missing_data',
]);

export const IsoTimestampWithTzSchema = z
  .string()
  .refine((val) => isValidIsoTimestampWithTimezone(val), {
    message:
      'الطابع الزمني يجب أن يكون بصيغة ISO-8601 صالحة مع منطقة زمنية صريحة (Z أو ±HH:MM) / Timestamp must be valid ISO-8601 with explicit timezone (Z or ±HH:MM)',
  });

export const CorrectionChangeSchema = z.object({
  field: z.string().min(1),
  before: z.unknown(),
  after: z.unknown(),
});

export const CorrectionRecordSchema = z.object({
  id: z.string().min(1),
  timestamp: IsoTimestampWithTzSchema,
  reason: z.string().trim().min(3),
  actorStatus: z.literal('local_unverified'),
  changes: z.array(CorrectionChangeSchema),
  notes: z.string().optional(),
});

export const AuditEntityTypeSchema = z.enum([
  'product',
  'batch',
  'distribution',
  'inspection',
  'corrective_action',
  'standard',
  'storage_instruction',
  'settings',
  'database',
  'material_lot',
  'material_inspection',
]);

export const AuditOperationTypeSchema = z.enum([
  'create',
  'correct',
  'archive',
  'restore',
  'void',
  'supersede',
  'ca_update',
  'settings_update',
  'demo_load',
  'demo_clear',
  'backup_import',
  'reset_blocked',
  'recovery_reset',
  'recovery_replace',
]);

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  timestamp: IsoTimestampWithTzSchema,
  entityType: AuditEntityTypeSchema,
  entityId: z.string().min(1),
  operationType: AuditOperationTypeSchema,
  actorStatus: z.literal('local_unverified'),
  actorLabel: z.string().min(1),
  reason: z.string().optional(),
  changes: z.array(CorrectionChangeSchema).optional(),
  schemaVersion: z.number().int().positive(),
});

export const MigrationMetadataSchema = z.object({
  migratedFromVersion: z.number().int().positive().optional(),
  migratedAt: IsoTimestampWithTzSchema.optional(),
  hasLegacyRecordsWithoutCompleteAudit: z.boolean().optional(),
});

const nullableNonNegativeNumber = z
  .number()
  .finite()
  .min(0, 'يجب أن تكون القيمة صفرًا أو أكبر')
  .max(100000, 'القيمة تتجاوز الحد المنطقي')
  .nullable();

export const IngredientSchema = z.object({
  id: z.string().min(1),
  nameAr: z.string().trim().min(1, 'اسم المكون مطلوب'),
  nameEn: z.string().trim(),
  percentage: z.number().min(0).max(100).nullable().optional(),
  origin: z.string().trim().optional(),
});

export const NutrientProfileSchema = z.object({
  basis: NutritionBasisSchema,
  energyKcal: nullableNonNegativeNumber,
  energyKj: nullableNonNegativeNumber,
  proteinG: nullableNonNegativeNumber,
  carbohydratesG: nullableNonNegativeNumber,
  totalFatG: nullableNonNegativeNumber,
  saturatedFatG: nullableNonNegativeNumber,
  sugarG: nullableNonNegativeNumber,
  dietaryFiberG: nullableNonNegativeNumber,
  sodiumMg: nullableNonNegativeNumber,
  verifiedDensityGPerMl: z
    .number()
    .finite()
    .positive('الكثافة يجب أن تكون موجبة')
    .max(5)
    .nullable()
    .optional(),
});

export const DateOnlySchema = z
  .string()
  .refine((val) => isValidDateOnly(val), { message: 'تنسيق التاريخ غير صالح (YYYY-MM-DD)' });

const ProductBaseSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2, 'معرف المنتج يجب أن لا يقل عن حرفين')
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'معرف المنتج يقبل الأحرف الإنجليزية والأرقام والشرطات فقط'),
  productCode: z.string().trim().max(64).optional(),
  nameAr: z.string().trim().min(2, 'اسم المنتج بالعربية مطلوب'),
  nameEn: z.string().trim().min(2, 'اسم المنتج بالإنجليزية مطلوب'),
  category: ProductCategorySchema,
  manufacturer: z.string().trim().min(2, 'اسم المصنع أو الجهة المنتجة مطلوب'),
  countryOfOrigin: z.string().trim().min(2, 'بلد المنشأ مطلوب'),
  description: z.string().trim(),
  ingredients: z.array(IngredientSchema),
  declaredAllergens: z.array(z.string().trim()),
  netWeight: z.number().finite().positive('الوزن الصافي يجب أن يكون أكبر من صفر'),
  netWeightUnit: WeightUnitSchema,
  storageInstructions: z.string().trim(),
  nutrition: NutrientProfileSchema,
  qualityReferenceId: z.string().nullable(),
  dataSource: z.string().trim().min(2, 'مصدر البيانات مطلوب'),
  lastVerifiedDate: DateOnlySchema.nullable(),
  imageUrl: z
    .string()
    .refine((val) => isSafeAssetPathOrUrl(val), {
      message: 'مسار صورة المنتج غير صالح أو غير آمن',
    })
    .nullable(),
  status: ProductStatusSchema,
  lifecycleState: z.enum(['active', 'archived']).optional(),
  previousStatusBeforeArchive: z.enum(['active', 'draft', 'needs_review']).optional(),
  archivedAt: z.string().nullable().optional(),
  archiveReason: z.string().optional(),
  correctionHistory: z.array(CorrectionRecordSchema).optional(),
  isDemo: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const ProductSchema = ProductBaseSchema.superRefine((product, ctx) => {
  if (!isValidIsoTimestampWithTimezone(product.createdAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'تاريخ إنشاء المنتج يجب أن يكون ISO-8601 مع منطقة زمنية صريحة (Z أو ±HH:MM)',
      path: ['createdAt'],
    });
  }
  if (!isValidIsoTimestampWithTimezone(product.updatedAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'تاريخ تحديث المنتج يجب أن يكون ISO-8601 مع منطقة زمنية صريحة (Z أو ±HH:MM)',
      path: ['updatedAt'],
    });
  }
  if (product.archivedAt && !isValidIsoTimestampWithTimezone(product.archivedAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'تاريخ أرشفة المنتج يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
      path: ['archivedAt'],
    });
  }
});

const DistributionRecordBaseSchema = z
  .object({
    id: z.string().min(1),
    destination: z.string().trim().min(1),
    quantityDistributed: z.number().finite().positive(),
    quantityDistributedExact: ExactDecimalQuantitySchema.optional(),
    unit: BatchUnitSchema,
    dispatchDate: DateOnlySchema,
    notes: z.string().optional(),
    lifecycleState: z.enum(['active', 'voided', 'superseded']).optional(),
    supersededByDistributionId: z.string().nullable().optional(),
    voidedAt: z.string().nullable().optional(),
    voidReason: z.string().optional(),
    correctionReason: z.string().optional(),
    correctedAt: z.string().nullable().optional(),
  })
  .superRefine((dist, ctx) => {
    if (dist.quantityDistributedExact !== undefined) {
      const check = resolveBatchQuantityInput(
        dist.quantityDistributed,
        dist.quantityDistributedExact,
        dist.unit,
        'distribution'
      );
      if (!check.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${check.messageAr} / ${check.messageEn}`,
          path: ['quantityDistributedExact'],
        });
      }
    }
  });

export const DistributionRecordSchema = DistributionRecordBaseSchema.superRefine((dist, ctx) => {
  const check = resolveBatchQuantityInput(
    dist.quantityDistributed,
    dist.quantityDistributedExact,
    dist.unit,
    'distribution'
  );
  if (!check.ok) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${check.messageAr} / ${check.messageEn}`,
      path: ['quantityDistributed'],
    });
  }
  if (dist.voidedAt && !isValidIsoTimestampWithTimezone(dist.voidedAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'طابع إبطال سجل التوزيع يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
      path: ['voidedAt'],
    });
  }
  if (dist.correctedAt && !isValidIsoTimestampWithTimezone(dist.correctedAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'طابع تصحيح سجل التوزيع يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
      path: ['correctedAt'],
    });
  }
});

const BatchBaseSchema = z
  .object({
    id: z.string().min(1),
    batchNumber: z
      .string()
      .trim()
      .min(2, 'رقم الدفعة مطلوب')
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'رقم الدفعة يقبل الأحرف الإنجليزية والأرقام والشرطات فقط'),
    productId: z.string().min(1, 'يجب اختيار المنتج'),
    productionDate: DateOnlySchema,
    expirationDate: DateOnlySchema.nullable(),
    quantityProduced: z.number().finite().positive('الكمية المنتجة يجب أن تكون أكبر من صفر'),
    quantityProducedExact: ExactDecimalQuantitySchema.optional(),
    unit: BatchUnitSchema,
    rawMaterialLots: z.array(z.string().trim()),
    productionLocation: z.string().trim().min(2, 'موقع الإنتاج مطلوب'),
    qualityStatus: BatchQualityStatusSchema,
    inspectionNotes: z.string().optional(),
    distributionRecords: z.array(DistributionRecordBaseSchema),
    lifecycleState: z.enum(['active', 'archived']).optional(),
    archivedAt: z.string().nullable().optional(),
    archiveReason: z.string().optional(),
    correctionHistory: z.array(CorrectionRecordSchema).optional(),
    isDemo: z.boolean().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .superRefine((batch, ctx) => {
    if (batch.quantityProducedExact !== undefined) {
      const check = resolveBatchQuantityInput(
        batch.quantityProduced,
        batch.quantityProducedExact,
        batch.unit,
        'produced'
      );
      if (!check.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${check.messageAr} / ${check.messageEn}`,
          path: ['quantityProducedExact'],
        });
      }
    }
  });

export const BatchSchema = BatchBaseSchema.superRefine((batch, ctx) => {
  if (!isValidIsoTimestampWithTimezone(batch.createdAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'تاريخ إنشاء الدفعة يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
      path: ['createdAt'],
    });
  }
  if (!isValidIsoTimestampWithTimezone(batch.updatedAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'تاريخ تحديث الدفعة يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
      path: ['updatedAt'],
    });
  }
  if (batch.archivedAt && !isValidIsoTimestampWithTimezone(batch.archivedAt)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'تاريخ أرشفة الدفعة يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
      path: ['archivedAt'],
    });
  }
  batch.distributionRecords.forEach((dist, idx) => {
    if (dist.voidedAt && !isValidIsoTimestampWithTimezone(dist.voidedAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'طابع إبطال سجل التوزيع يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
        path: ['distributionRecords', idx, 'voidedAt'],
      });
    }
    if (dist.correctedAt && !isValidIsoTimestampWithTimezone(dist.correctedAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'طابع تصحيح سجل التوزيع يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
        path: ['distributionRecords', idx, 'correctedAt'],
      });
    }
  });
  const issues = auditBatchIntegrity(batch);
  for (const issue of issues) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${issue.messageAr} / ${issue.messageEn}`,
      path: issue.path,
    });
  }
});

export const QualityCriterionSchema = z.object({
  id: z.string().min(1),
  titleAr: z.string().trim().min(2),
  titleEn: z.string().trim(),
  requirement: z.string().trim().min(2),
  isMandatory: z.boolean(),
});

export const StandardReferenceSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(2, 'عنوان المرجع مطلوب'),
  issuingOrganization: z.enum(['PSI', 'Codex', 'FAO', 'WHO', 'Manufacturer', 'Other']),
  referenceNumber: z.string().trim().min(1, 'الرقم المرجعي مطلوب'),
  category: ProductCategorySchema,
  sourceUrl: z
    .string()
    .trim()
    .refine((val) => val === '' || isSafeHttpUrl(val), {
      message: 'رابط المصدر يجب أن يبدأ بـ http:// أو https://',
    }),
  publicationDate: DateOnlySchema.nullable(),
  verificationStatus: VerificationStatusSchema,
  requirements: z.array(QualityCriterionSchema),
  notes: z.string().optional(),
  lifecycleState: z.enum(['active', 'archived']).optional(),
  archivedAt: z.string().nullable().optional(),
  archiveReason: z.string().optional(),
  correctionHistory: z.array(CorrectionRecordSchema).optional(),
  isDemo: z.boolean().optional(),
});

const ChecklistOutcomeSchema = z.enum(['pass', 'fail', 'not_checked', 'na']);

export const CorrectiveActionSchema = z.object({
  id: z.string().min(1),
  description: z.string().trim().min(2),
  owner: z.string().trim().min(1),
  dueDate: DateOnlySchema.nullable(),
  status: z.enum(['open', 'in_progress', 'closed']),
  notes: z.string().optional(),
  closureEvidence: z.string().optional(),
  closedAt: z.string().nullable().optional(),
  closedBy: z.string().optional(),
  verifiedReinspectionId: z.string().nullable().optional(),
  resolutionReference: z.string().optional(),
});

const QualityInspectionBaseSchema = z.object({
  id: z.string().min(1),
  batchId: z.string().nullable(),
  productId: z.string().min(1),
  standardReferenceId: z.string().nullable(),
  inspectionDate: DateOnlySchema,
  inspectorName: z.string().trim().min(2),
  hygieneCheck: ChecklistOutcomeSchema,
  packagingCheck: ChecklistOutcomeSchema,
  storageObservation: ChecklistOutcomeSchema,
  labelCompleteness: ChecklistOutcomeSchema,
  traceabilityCompleteness: ChecklistOutcomeSchema,
  labTestSummary: z.string().trim(),
  overallStatus: BatchQualityStatusSchema,
  verificationState: z.enum([
    'user_recorded',
    'missing_evidence',
    'verified_reference',
    'pending_professional_review',
  ]),
  notes: z.string(),
  correctiveActions: z.array(CorrectiveActionSchema),
  lifecycleState: z.enum(['active', 'voided', 'superseded']).optional(),
  voidedAt: z.string().nullable().optional(),
  voidReason: z.string().optional(),
  supersededByInspectionId: z.string().nullable().optional(),
  correctionHistory: z.array(CorrectionRecordSchema).optional(),
  isDemo: z.boolean().optional(),
  createdAt: z.string(),
});

export const QualityInspectionSchema = QualityInspectionBaseSchema.superRefine(
  (inspection, ctx) => {
    if (inspection.voidedAt && !isValidIsoTimestampWithTimezone(inspection.voidedAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'طابع إبطال سجل الفحص يجب أن يكون ISO-8601 مع منطقة زمنية صريحة',
        path: ['voidedAt'],
      });
    }
    const issues = auditInspectionRecordConsistency(inspection);
    for (const issue of issues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${issue.messageAr} / ${issue.messageEn}`,
        path: issue.path,
      });
    }
  }
);

export const StorageInstructionSchema = z.object({
  id: z.string().min(1),
  productId: z.string().min(1),
  temperatureRange: z.string().trim().min(1),
  humidityRange: z.string().trim(),
  lightAndPackagingNotes: z.string().trim(),
  referenceSource: z.string().trim().min(2),
  verificationStatus: VerificationStatusSchema,
  lastUpdated: DateOnlySchema,
  lifecycleState: z.enum(['active', 'archived']).optional(),
  archivedAt: z.string().nullable().optional(),
  archiveReason: z.string().optional(),
  correctionHistory: z.array(CorrectionRecordSchema).optional(),
  isDemo: z.boolean().optional(),
});

export const ApplicationSettingsSchema = z.object({
  language: z.enum(['ar', 'en']),
  expiryWarningDays: z.number().int().min(1).max(365),
  manufacturingVideoPath: z
    .string()
    .trim()
    .min(1, 'مسار الفيديو مطلوب')
    .refine((val) => isSafeAssetPathOrUrl(val), {
      message: 'مسار الفيديو يجب أن يكون مسارًا محليًا آمنًا يبدأ بـ / أو رابط http/https صالحًا',
    }),
  organizationName: z.string().trim().min(1, 'اسم المنشأة مطلوب'),
  demoModeEnabled: z.boolean(),
});

/**
 * Structural schema for safely reading previously persisted browser storage records.
 * Preserves legacy records that violate newly introduced business rules so they can
 * be surfaced for explicit user review instead of being treated as corrupted JSON.
 */
export const StoredDatabaseSchema = z.object({
  schemaVersion: z.number().int().positive(),
  products: z.array(ProductBaseSchema),
  batches: z.array(BatchBaseSchema),
  standards: z.array(StandardReferenceSchema),
  inspections: z.array(QualityInspectionBaseSchema),
  storageInstructions: z.array(StorageInstructionSchema),
  settings: ApplicationSettingsSchema,
  auditTrail: z.array(AuditEventSchema).default([]),
  migrationMetadata: MigrationMetadataSchema.optional(),
});

export const StorageEnvelopeIntegrityMetadataSchema = z.object({
  fingerprint: z.string().min(1),
  timestamp: IsoTimestampWithTzSchema,
  serializedBytes: z.number().int().nonnegative().finite(),
});

export const StorageEnvelopeSchema = z.object({
  storageFormatVersion: z.literal(1),
  revision: z
    .number()
    .int()
    .nonnegative()
    .refine((v) => Number.isSafeInteger(v), {
      message:
        'رقم المراجعة يجب أن يكون عددًا صحيحًا آمنًا وغير سالب / Revision must be a nonnegative safe integer',
    }),
  database: z.unknown().refine(
    (val) => typeof val === 'object' && val !== null && !Array.isArray(val),
    {
      message:
        'حقل قاعدة البيانات داخل الغلاف مفقود أو غير صالح / Storage envelope database payload is missing or invalid',
    }
  ),
  integrityMetadata: StorageEnvelopeIntegrityMetadataSchema.optional(),
});

export const DatabaseBackupSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    products: z.array(ProductSchema),
    batches: z.array(BatchSchema),
    standards: z.array(StandardReferenceSchema),
    inspections: z.array(QualityInspectionSchema),
    storageInstructions: z.array(StorageInstructionSchema),
    settings: ApplicationSettingsSchema,
    auditTrail: z.array(AuditEventSchema).default([]),
    migrationMetadata: MigrationMetadataSchema.optional(),
  })
  .superRefine((db, ctx) => {
    const productIds = new Set<string>();
    const exactProductIds = new Set<string>();
    db.products.forEach((p, idx) => {
      const key = p.id.toLowerCase();
      if (productIds.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `معرف المنتج مكرر في ملف النسخة الاحتياطية: ${p.id}`,
          path: ['products', idx, 'id'],
        });
      }
      productIds.add(key);
      exactProductIds.add(p.id);
    });

    const batchIds = new Set<string>();
    const batchNumbers = new Set<string>();
    db.batches.forEach((b, idx) => {
      const idKey = b.id.toLowerCase();
      const numKey = b.batchNumber.toLowerCase();
      if (batchIds.has(idKey)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `معرف الدفعة مكرر: ${b.id}`,
          path: ['batches', idx, 'id'],
        });
      }
      if (batchNumbers.has(numKey)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `رقم الدفعة مكرر في ملف النسخة الاحتياطية: ${b.batchNumber}`,
          path: ['batches', idx, 'batchNumber'],
        });
      }
      if (!exactProductIds.has(b.productId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `الدفعة ${b.batchNumber} تشير إلى منتج غير موجود (${b.productId})`,
          path: ['batches', idx, 'productId'],
        });
      }
      batchIds.add(idKey);
      batchNumbers.add(numKey);
    });

    const standardIds = new Set<string>();
    db.standards.forEach((s, idx) => {
      const key = s.id.toLowerCase();
      if (standardIds.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `معرف المواصفة مكرر: ${s.id}`,
          path: ['standards', idx, 'id'],
        });
      }
      standardIds.add(key);
    });

    db.products.forEach((p, idx) => {
      const linkIssues = auditProductQualityLink(p, db.standards, { mode: 'inspect' });
      for (const issue of linkIssues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${issue.messageAr} / ${issue.messageEn}`,
          path: ['products', idx, ...issue.path],
        });
      }
    });

    const inspectionIds = new Set<string>();
    db.inspections.forEach((ins, idx) => {
      const key = ins.id.toLowerCase();
      if (inspectionIds.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `معرف الفحص مكرر: ${ins.id}`,
          path: ['inspections', idx, 'id'],
        });
      }
      inspectionIds.add(key);

      const audit = auditInspectionIntegrity(ins, db, { mode: 'inspect' });
      for (const issue of audit.computedConsistency.issues) {
        if (issue.code === 'DUPLICATE_INSPECTION_ID') continue;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${issue.messageAr} / ${issue.messageEn}`,
          path: ['inspections', idx, ...issue.path],
        });
      }
    });

    db.batches.forEach((batch, idx) => {
      const transitionIssues = auditBatchQualityTransition(batch, db);
      for (const issue of transitionIssues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${issue.messageAr} / ${issue.messageEn}`,
          path: ['batches', idx, ...issue.path],
        });
      }
    });

    const storageIds = new Set<string>();
    db.storageInstructions.forEach((st, idx) => {
      const key = st.id.toLowerCase();
      if (storageIds.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `معرف تعليمات التخزين مكرر: ${st.id}`,
          path: ['storageInstructions', idx, 'id'],
        });
      }
      if (!exactProductIds.has(st.productId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `تعليمات التخزين ${st.id} تشير إلى منتج غير موجود (${st.productId})`,
          path: ['storageInstructions', idx, 'productId'],
        });
      }
      storageIds.add(key);
    });
  });

export function formatValidationError(
  error: unknown,
  language: 'ar' | 'en',
  fallbackAr: string = 'تعذر حفظ البيانات. تحقق من صحة الحقول المدخلة.',
  fallbackEn: string = 'Unable to save record. Please check the entered fields.'
): string {
  if (error instanceof z.ZodError) {
    const messages = error.issues
      .slice(0, 3)
      .map((issue) => {
        const field = issue.path.length > 0 ? issue.path.join('.') : '';
        return field ? `${issue.message} (${field})` : issue.message;
      });
    return messages.join(' · ') || (language === 'ar' ? fallbackAr : fallbackEn);
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'messageAr' in error &&
    'messageEn' in error &&
    typeof (error as { messageAr?: unknown }).messageAr === 'string' &&
    typeof (error as { messageEn?: unknown }).messageEn === 'string'
  ) {
    return language === 'ar'
      ? (error as { messageAr: string }).messageAr
      : (error as { messageEn: string }).messageEn;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return language === 'ar' ? fallbackAr : fallbackEn;
}
