import {
  appendAuditEvent,
  computeFieldChanges,
  createAuditEvent,
  createCorrectionRecord,
} from './auditTrail';
import {
  auditBatchQualityTransition,
  auditInspectionIntegrity,
  auditProductQualityLink,
  computeDemotedBatchQualityStatus,
  hasDocumentedClosureEvidence,
} from './qualityIntegrity';
import {
  ApplicationSettingsSchema,
  BatchSchema,
  DistributionRecordSchema,
  ProductSchema,
  QualityInspectionSchema,
  StandardReferenceSchema,
  StorageInstructionSchema,
} from './validation';
import type {
  ApplicationSettings,
  Batch,
  CorrectiveAction,
  DistributionRecord,
  FoodTraceDatabase,
  Product,
  QualityInspection,
  StandardReference,
  StorageInstruction,
} from '../types';

export interface ControlledUpdateOptions {
  correctionReason?: string;
  actorLabel?: string;
}

function throwIfQualityIssues(
  issues: ReturnType<typeof auditBatchQualityTransition>
): void {
  const firstError = issues.find((issue) => issue.severity === 'error');
  if (firstError) {
    throw new Error(`${firstError.messageAr} / ${firstError.messageEn}`);
  }
}

function requireReason(reason: string | undefined, actionLabel: string = 'this operation'): string {
  const trimmed = reason?.trim() ?? '';
  if (trimmed.length < 3) {
    throw new Error(
      `CORRECTION_REASON_REQUIRED: يجب إدخال سبب واضح وموثق (3 أحرف على الأقل) لتنفيذ ${actionLabel}. / A clear documented reason (at least 3 characters) is required for ${actionLabel}.`
    );
  }
  return trimmed;
}

export function addProductToDb(
  db: FoodTraceDatabase,
  product: Product,
  actorLabel?: string
): FoodTraceDatabase {
  const parsed = ProductSchema.parse({
    ...product,
    lifecycleState: product.lifecycleState ?? (product.status === 'archived' ? 'archived' : 'active'),
  });
  if (db.products.some((p) => p.id.toLowerCase() === parsed.id.toLowerCase())) {
    throw new Error(`معرف المنتج "${parsed.id}" مستخدم مسبقًا.`);
  }
  throwIfQualityIssues(auditProductQualityLink(parsed, db.standards, { mode: 'create' }));
  const nextDb: FoodTraceDatabase = {
    ...db,
    products: [parsed, ...db.products],
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'product',
      entityId: parsed.id,
      operationType: 'create',
      actorLabel,
    })
  );
}

export function updateProductInDb(
  db: FoodTraceDatabase,
  originalId: string,
  updated: Product,
  options?: ControlledUpdateOptions
): FoodTraceDatabase {
  const existing = db.products.find((p) => p.id === originalId);
  if (!existing) {
    throw new Error('المنتج المطلوب تعديله غير موجود. / Target product does not exist.');
  }

  // G1-C: Product internal ID is immutable once created; use productCode for editable business codes.
  if (updated.id !== originalId) {
    throw new Error(
      'IMMUTABLE_PRODUCT_ID: المعرف الداخلي للمنتج غير قابل للتغيير بعد الإنشاء؛ يمكن تعديل رمز المنتج التجاري (productCode) بدلًا من ذلك. / Internal product ID is immutable and cannot be changed; update productCode instead.'
    );
  }

  const validatedReason = requireReason(options?.correctionReason, 'تعديل بيانات المنتج');

  const existingLifecycle: 'active' | 'archived' =
    existing.lifecycleState ?? (existing.status === 'archived' ? 'archived' : 'active');
  if (
    (updated.lifecycleState !== undefined && updated.lifecycleState !== existingLifecycle) ||
    (updated.status === 'archived' && existing.status !== 'archived') ||
    (existing.status === 'archived' && updated.status !== 'archived') ||
    (updated.archivedAt !== undefined && updated.archivedAt !== existing.archivedAt) ||
    (updated.archiveReason !== undefined && updated.archiveReason !== existing.archiveReason) ||
    (updated.previousStatusBeforeArchive !== undefined &&
      updated.previousStatusBeforeArchive !== existing.previousStatusBeforeArchive)
  ) {
    throw new Error(
      'LIFECYCLE_STATE_BYPASS_BLOCKED: لا يمكن تغيير حالة الأرشفة أو بياناتها عبر التعديل العام؛ استخدم إجراءات الأرشفة أو الاستعادة الموثقة. / Cannot modify lifecycleState or archive metadata via generic update; use archive or restore operations instead.'
    );
  }

  const parsed = ProductSchema.parse({
    ...updated,
    id: originalId,
    createdAt: existing.createdAt,
    lifecycleState: existingLifecycle,
    archivedAt: existing.archivedAt,
    archiveReason: existing.archiveReason,
    previousStatusBeforeArchive: existing.previousStatusBeforeArchive,
    isDemo: existing.isDemo,
    correctionHistory: existing.correctionHistory,
  });

  throwIfQualityIssues(
    auditProductQualityLink(parsed, db.standards, {
      mode: 'update',
      previousQualityReferenceId: existing.qualityReferenceId,
    })
  );

  if (existing.category !== parsed.category) {
    const standardById = new Map(db.standards.map((s) => [s.id, s]));
    const conflictingInspection = db.inspections.find((ins) => {
      if (ins.productId !== originalId || !ins.standardReferenceId) return false;
      const std = standardById.get(ins.standardReferenceId);
      return Boolean(std && std.category !== parsed.category);
    });
    if (conflictingInspection) {
      throw new Error(
        'لا يمكن تغيير تصنيف المنتج لوجود فحوصات جودة مرتبطة بمواصفة من تصنيف مختلف. / Cannot change product category while quality inspections reference a standard of a different category.'
      );
    }
  }

  const nowIso = new Date().toISOString();
  const changes = computeFieldChanges(existing, parsed, [
    'productCode',
    'nameAr',
    'nameEn',
    'category',
    'manufacturer',
    'countryOfOrigin',
    'description',
    'ingredients',
    'declaredAllergens',
    'netWeight',
    'netWeightUnit',
    'storageInstructions',
    'nutrition',
    'qualityReferenceId',
    'dataSource',
    'lastVerifiedDate',
    'status',
    'lifecycleState',
  ]);

  const correctionHistory =
    validatedReason && validatedReason.length >= 3
      ? [
          ...(existing.correctionHistory ?? []),
          createCorrectionRecord(validatedReason, changes, nowIso),
        ]
      : existing.correctionHistory;

  const finalProduct: Product = {
    ...parsed,
    ...(correctionHistory ? { correctionHistory } : {}),
  };

  const proposedDb: FoodTraceDatabase = {
    ...db,
    products: db.products.map((p) => (p.id === originalId ? finalProduct : p)),
  };

  if (existing.category !== finalProduct.category) {
    for (const ins of proposedDb.inspections) {
      if (ins.productId !== originalId || !ins.standardReferenceId) continue;
      const insAudit = auditInspectionIntegrity(ins, proposedDb, { mode: 'inspect' });
      const categoryIssue = insAudit.computedConsistency.issues.filter(
        (issue) => issue.code === 'STANDARD_CATEGORY_MISMATCH'
      );
      throwIfQualityIssues(categoryIssue);
    }
  }

  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'product',
      entityId: originalId,
      operationType: 'correct',
      reason: validatedReason,
      changes,
      timestamp: nowIso,
      actorLabel: options?.actorLabel,
    })
  );
}

export function correctProductInDb(
  db: FoodTraceDatabase,
  id: string,
  updated: Product,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  return updateProductInDb(db, id, updated, {
    correctionReason: reason,
    actorLabel,
  });
}

export function archiveProductInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.products.find((p) => p.id === id);
  if (!existing) {
    throw new Error('المنتج المطلوب أرشفته غير موجود. / Target product does not exist.');
  }
  const validatedReason = requireReason(reason, 'أرشفة المنتج');
  if (existing.lifecycleState === 'archived' && existing.status === 'archived') {
    return db;
  }

  const nowIso = new Date().toISOString();
  const prevStatus: Exclude<Product['status'], 'archived'> =
    existing.status !== 'archived'
      ? existing.status
      : existing.previousStatusBeforeArchive ?? 'active';

  const archivedProduct: Product = {
    ...existing,
    status: 'archived',
    lifecycleState: 'archived',
    previousStatusBeforeArchive: prevStatus,
    archivedAt: nowIso,
    archiveReason: validatedReason,
    updatedAt: nowIso,
  };

  const nextDb: FoodTraceDatabase = {
    ...db,
    products: db.products.map((p) => (p.id === id ? archivedProduct : p)),
  };

  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'product',
      entityId: id,
      operationType: 'archive',
      reason: validatedReason,
      changes: [
        { field: 'lifecycleState', before: existing.lifecycleState ?? 'active', after: 'archived' },
        { field: 'status', before: existing.status, after: 'archived' },
      ],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function restoreProductInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.products.find((p) => p.id === id);
  if (!existing) {
    throw new Error('المنتج المطلوب استعادته غير موجود. / Target product does not exist.');
  }
  const validatedReason = requireReason(reason, 'استعادة المنتج من الأرشيف');
  const nowIso = new Date().toISOString();
  const restoredStatus = existing.previousStatusBeforeArchive ?? 'active';

  const restoredProduct: Product = {
    ...existing,
    status: restoredStatus,
    lifecycleState: 'active',
    archivedAt: null,
    archiveReason: undefined,
    updatedAt: nowIso,
  };

  const nextDb: FoodTraceDatabase = {
    ...db,
    products: db.products.map((p) => (p.id === id ? restoredProduct : p)),
  };

  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'product',
      entityId: id,
      operationType: 'restore',
      reason: validatedReason,
      changes: [
        { field: 'lifecycleState', before: existing.lifecycleState ?? 'archived', after: 'active' },
        { field: 'status', before: existing.status, after: restoredStatus },
      ],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function deleteProductFromDb(_db: FoodTraceDatabase, id: string): FoodTraceDatabase {
  throw new Error(
    `DESTRUCTIVE_DELETE_BLOCKED: تم منع الحذف النهائي للمنتج (${id}) حفاظًا على سلسلة التتبع التاريخية؛ استخدم الأرشفة بدلًا من الحذف. / Destructive deletion of product (${id}) is disabled to protect traceability history; archive the product instead.`
  );
}

export function addBatchToDb(
  db: FoodTraceDatabase,
  batch: Batch,
  actorLabel?: string
): FoodTraceDatabase {
  const parsed = BatchSchema.parse({
    ...batch,
    lifecycleState: batch.lifecycleState ?? 'active',
  });
  if (db.batches.some((b) => b.batchNumber.toLowerCase() === parsed.batchNumber.toLowerCase())) {
    throw new Error(`رقم الدفعة "${parsed.batchNumber}" مسجل مسبقًا.`);
  }
  if (db.batches.some((b) => b.id.toLowerCase() === parsed.id.toLowerCase())) {
    throw new Error(`معرف الدفعة "${parsed.id}" مسجل مسبقًا.`);
  }
  const product = db.products.find((p) => p.id === parsed.productId);
  if (!product) {
    throw new Error('المنتج المرتبط بالدفعة غير موجود.');
  }
  if (product.lifecycleState === 'archived' || product.status === 'archived') {
    throw new Error(
      'ARCHIVED_PRODUCT_LINK_BLOCKED: لا يمكن إنشاء دفعة جديدة لمنتج مؤرشف. / Cannot create a new batch for an archived product.'
    );
  }
  const proposedDb: FoodTraceDatabase = {
    ...db,
    batches: [parsed, ...db.batches],
  };
  throwIfQualityIssues(auditBatchQualityTransition(parsed, proposedDb));
  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'batch',
      entityId: parsed.id,
      operationType: 'create',
      actorLabel,
    })
  );
}

export function updateBatchInDb(
  db: FoodTraceDatabase,
  id: string,
  updated: Batch,
  options?: ControlledUpdateOptions
): FoodTraceDatabase {
  const existing = db.batches.find((b) => b.id === id);
  if (!existing) {
    throw new Error('الدفعة المطلوب تعديلها غير موجودة. / Target batch does not exist.');
  }

  if (updated.id !== id) {
    throw new Error(
      'لا يمكن تعديل المعرف الداخلي للدفعة بعد إنشائها. / Internal batch identifier is immutable and cannot be changed.'
    );
  }

  const validatedReason = requireReason(options?.correctionReason, 'تصحيح بيانات الدفعة');

  const existingLifecycle: 'active' | 'archived' = existing.lifecycleState ?? 'active';
  if (
    (updated.lifecycleState !== undefined && updated.lifecycleState !== existingLifecycle) ||
    (updated.archivedAt !== undefined && updated.archivedAt !== existing.archivedAt) ||
    (updated.archiveReason !== undefined && updated.archiveReason !== existing.archiveReason)
  ) {
    throw new Error(
      'LIFECYCLE_STATE_BYPASS_BLOCKED: لا يمكن تغيير حالة الأرشفة للدفعة عبر التعديل العام؛ استخدم الأرشفة أو الاستعادة الموثقة. / Cannot modify batch lifecycleState or archive metadata via generic update; use archive or restore operations instead.'
    );
  }

  // G1-C / FT-031: Historical distribution records cannot be silently deleted or edited in place
  const nextDistById = new Map(updated.distributionRecords.map((d) => [d.id, d]));
  for (const prevDist of existing.distributionRecords) {
    const candidate = nextDistById.get(prevDist.id);
    if (!candidate) {
      throw new Error(
        `DISTRIBUTION_HISTORY_DELETE_BLOCKED: لا يمكن حذف سجل التوزيع التاريخي (${prevDist.id}) صامتًا؛ يجب إبطاله أو استبداله بسبب موثق. / Historical distribution record (${prevDist.id}) cannot be silently deleted; void or supersede it with a reason instead.`
      );
    }
    const historicalChanged =
      candidate.destination !== prevDist.destination ||
      candidate.quantityDistributed !== prevDist.quantityDistributed ||
      JSON.stringify(candidate.quantityDistributedExact ?? null) !==
        JSON.stringify(prevDist.quantityDistributedExact ?? null) ||
      candidate.unit !== prevDist.unit ||
      candidate.dispatchDate !== prevDist.dispatchDate ||
      (candidate.notes ?? undefined) !== (prevDist.notes ?? undefined) ||
      (candidate.lifecycleState ?? 'active') !== (prevDist.lifecycleState ?? 'active') ||
      (candidate.supersededByDistributionId ?? undefined) !==
        (prevDist.supersededByDistributionId ?? undefined) ||
      (candidate.voidedAt ?? undefined) !== (prevDist.voidedAt ?? undefined) ||
      (candidate.voidReason ?? undefined) !== (prevDist.voidReason ?? undefined);
    if (historicalChanged) {
      throw new Error(
        `DISTRIBUTION_HISTORY_IMMUTABLE: لا يمكن تعديل سجل التوزيع التاريخي (${prevDist.id}) مباشرة؛ استخدم الاستبدال أو الإبطال الموثق فقط. / Historical distribution record (${prevDist.id}) is immutable via generic batch update; use supersede or void operations instead.`
      );
    }
  }

  const parsed = BatchSchema.parse({
    ...updated,
    createdAt: existing.createdAt,
    lifecycleState: existingLifecycle,
    archivedAt: existing.archivedAt,
    archiveReason: existing.archiveReason,
    isDemo: existing.isDemo,
    correctionHistory: existing.correctionHistory,
  });

  if (
    db.batches.some(
      (b) => b.id !== id && b.batchNumber.toLowerCase() === parsed.batchNumber.toLowerCase()
    )
  ) {
    throw new Error(
      `رقم الدفعة "${parsed.batchNumber}" مسجل لدفعة أخرى. / Batch number "${parsed.batchNumber}" already exists.`
    );
  }
  const targetProduct = db.products.find((p) => p.id === parsed.productId);
  if (!targetProduct) {
    throw new Error('المنتج المرتبط بالدفعة غير موجود. / Associated product does not exist.');
  }

  if (existing.productId !== parsed.productId) {
    const hasLinkedInspections = db.inspections.some((ins) => ins.batchId === id);
    if (hasLinkedInspections) {
      throw new Error(
        'لا يمكن تغيير المنتج المرتبط بالدفعة لوجود سجلات فحص جودة تاريخية مرتبطة بها. / Cannot change batch product association because historical inspection records reference this batch.'
      );
    }
    if (targetProduct.lifecycleState === 'archived' || targetProduct.status === 'archived') {
      throw new Error(
        'ARCHIVED_PRODUCT_LINK_BLOCKED: لا يمكن ربط الدفعة بمنتج مؤرشف. / Cannot reassign batch to an archived product.'
      );
    }
  }

  const nowIso = new Date().toISOString();
  const changes = computeFieldChanges(existing, parsed, [
    'batchNumber',
    'productId',
    'productionDate',
    'expirationDate',
    'quantityProduced',
    'unit',
    'rawMaterialLots',
    'productionLocation',
    'qualityStatus',
    'inspectionNotes',
    'distributionRecords',
    'lifecycleState',
  ]);

  const correctionHistory =
    validatedReason && validatedReason.length >= 3
      ? [
          ...(existing.correctionHistory ?? []),
          createCorrectionRecord(validatedReason, changes, nowIso),
        ]
      : existing.correctionHistory;

  const finalBatch: Batch = {
    ...parsed,
    ...(correctionHistory ? { correctionHistory } : {}),
  };

  // FT-021: Always evaluate the proposed database state rather than stale pre-update state.
  const proposedDb: FoodTraceDatabase = {
    ...db,
    batches: db.batches.map((b) => (b.id === id ? finalBatch : b)),
  };

  // Validate all affected linked inspections against the proposed batch (e.g. productionDate, productId).
  for (const ins of proposedDb.inspections) {
    if (ins.batchId !== id) continue;
    const insAudit = auditInspectionIntegrity(ins, proposedDb, { mode: 'inspect' });
    const relationshipOrDateIssues = insAudit.computedConsistency.issues.filter(
      (issue) =>
        issue.code === 'INSPECTION_BEFORE_PRODUCTION' ||
        issue.code === 'BATCH_PRODUCT_MISMATCH' ||
        issue.code === 'MISSING_BATCH_REFERENCE' ||
        issue.code === 'MISSING_PRODUCT_REFERENCE'
    );
    throwIfQualityIssues(relationshipOrDateIssues);
  }

  throwIfQualityIssues(auditBatchQualityTransition(finalBatch, proposedDb));

  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'batch',
      entityId: id,
      operationType: 'correct',
      reason: validatedReason,
      changes,
      timestamp: nowIso,
      actorLabel: options?.actorLabel,
    })
  );
}

export function correctBatchInDb(
  db: FoodTraceDatabase,
  id: string,
  updated: Batch,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  return updateBatchInDb(db, id, updated, {
    correctionReason: reason,
    actorLabel,
  });
}

export function correctDistributionInDb(
  db: FoodTraceDatabase,
  batchId: string,
  distributionId: string,
  replacementInput: Omit<DistributionRecord, 'lifecycleState' | 'supersededByDistributionId' | 'voidedAt' | 'voidReason'>,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existingBatch = db.batches.find((b) => b.id === batchId);
  if (!existingBatch) {
    throw new Error('الدفعة المرتبطة بسجل التوزيع غير موجودة. / Target batch does not exist.');
  }
  const existingDist = existingBatch.distributionRecords.find((d) => d.id === distributionId);
  if (!existingDist) {
    throw new Error('سجل التوزيع المطلوب تصحيحه غير موجود. / Target distribution record does not exist.');
  }
  if (existingDist.lifecycleState === 'voided' || existingDist.lifecycleState === 'superseded') {
    throw new Error(
      'لا يمكن تصحيح سجل توزيع مبطل أو مستبدل مسبقًا. / Cannot supersede an already voided or superseded distribution record.'
    );
  }
  const validatedReason = requireReason(reason, 'تصحيح/استبدال سجل التوزيع');
  if (replacementInput.id === distributionId) {
    throw new Error(
      'يجب أن يحمل سجل التوزيع البديل معرفًا جديدًا مختلفًا عن السجل المستبدل. / Replacement distribution record must have a new unique identifier.'
    );
  }
  if (
    existingBatch.distributionRecords.some(
      (d) => d.id.toLowerCase() === replacementInput.id.toLowerCase()
    )
  ) {
    throw new Error(
      `معرف سجل التوزيع البديل "${replacementInput.id}" مستخدم مسبقًا. / Replacement distribution ID "${replacementInput.id}" already exists.`
    );
  }

  const nowIso = new Date().toISOString();
  const newRecord = DistributionRecordSchema.parse({
    ...replacementInput,
    lifecycleState: 'active',
    correctionReason: validatedReason,
    correctedAt: nowIso,
  });

  const updatedDistributions: DistributionRecord[] = [
    ...existingBatch.distributionRecords.map((d) =>
      d.id === distributionId
        ? {
            ...d,
            lifecycleState: 'superseded' as const,
            supersededByDistributionId: newRecord.id,
            correctionReason: validatedReason,
            correctedAt: nowIso,
          }
        : d
    ),
    newRecord,
  ];

  const changes = computeFieldChanges(existingDist, newRecord, [
    'destination',
    'quantityDistributed',
    'unit',
    'dispatchDate',
    'notes',
  ]);

  const parsedBatch = BatchSchema.parse({
    ...existingBatch,
    distributionRecords: updatedDistributions,
    updatedAt: nowIso,
    correctionHistory: [
      ...(existingBatch.correctionHistory ?? []),
      createCorrectionRecord(validatedReason, changes, nowIso, `Supersedes ${distributionId} with ${newRecord.id}`),
    ],
  });

  const proposedDb: FoodTraceDatabase = {
    ...db,
    batches: db.batches.map((b) => (b.id === batchId ? parsedBatch : b)),
  };

  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'distribution',
      entityId: distributionId,
      operationType: 'supersede',
      reason: validatedReason,
      changes: [
        { field: 'supersededByDistributionId', before: null, after: newRecord.id },
        ...changes,
      ],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function voidDistributionInDb(
  db: FoodTraceDatabase,
  batchId: string,
  distributionId: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existingBatch = db.batches.find((b) => b.id === batchId);
  if (!existingBatch) {
    throw new Error('الدفعة المرتبطة بسجل التوزيع غير موجودة. / Target batch does not exist.');
  }
  const existingDist = existingBatch.distributionRecords.find((d) => d.id === distributionId);
  if (!existingDist) {
    throw new Error('سجل التوزيع المطلوب إبطاله غير موجود. / Target distribution record does not exist.');
  }
  const validatedReason = requireReason(reason, 'إبطال سجل التوزيع');
  if (existingDist.lifecycleState === 'voided') {
    return db;
  }

  const nowIso = new Date().toISOString();
  const updatedDistributions: DistributionRecord[] = existingBatch.distributionRecords.map((d) =>
    d.id === distributionId
      ? {
          ...d,
          lifecycleState: 'voided' as const,
          voidedAt: nowIso,
          voidReason: validatedReason,
        }
      : d
  );

  const parsedBatch = BatchSchema.parse({
    ...existingBatch,
    distributionRecords: updatedDistributions,
    updatedAt: nowIso,
    correctionHistory: [
      ...(existingBatch.correctionHistory ?? []),
      createCorrectionRecord(
        validatedReason,
        [
          {
            field: `distributionRecords.${distributionId}.lifecycleState`,
            before: existingDist.lifecycleState ?? 'active',
            after: 'voided',
          },
        ],
        nowIso
      ),
    ],
  });

  const proposedDb: FoodTraceDatabase = {
    ...db,
    batches: db.batches.map((b) => (b.id === batchId ? parsedBatch : b)),
  };

  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'distribution',
      entityId: distributionId,
      operationType: 'void',
      reason: validatedReason,
      changes: [
        {
          field: 'lifecycleState',
          before: existingDist.lifecycleState ?? 'active',
          after: 'voided',
        },
      ],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function archiveBatchInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.batches.find((b) => b.id === id);
  if (!existing) {
    throw new Error('الدفعة المطلوب أرشفتها غير موجودة. / Target batch does not exist.');
  }
  const validatedReason = requireReason(reason, 'أرشفة الدفعة');
  if (existing.lifecycleState === 'archived') {
    return db;
  }
  const nowIso = new Date().toISOString();
  const archivedBatch: Batch = {
    ...existing,
    lifecycleState: 'archived',
    archivedAt: nowIso,
    archiveReason: validatedReason,
    updatedAt: nowIso,
  };
  const nextDb: FoodTraceDatabase = {
    ...db,
    batches: db.batches.map((b) => (b.id === id ? archivedBatch : b)),
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'batch',
      entityId: id,
      operationType: 'archive',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'active', after: 'archived' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function restoreBatchInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.batches.find((b) => b.id === id);
  if (!existing) {
    throw new Error('الدفعة المطلوب استعادتها غير موجودة. / Target batch does not exist.');
  }
  const validatedReason = requireReason(reason, 'استعادة الدفعة من الأرشيف');
  const nowIso = new Date().toISOString();
  const restoredBatch: Batch = {
    ...existing,
    lifecycleState: 'active',
    archivedAt: null,
    archiveReason: undefined,
    updatedAt: nowIso,
  };
  const nextDb: FoodTraceDatabase = {
    ...db,
    batches: db.batches.map((b) => (b.id === id ? restoredBatch : b)),
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'batch',
      entityId: id,
      operationType: 'restore',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'archived', after: 'active' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function deleteBatchFromDb(_db: FoodTraceDatabase, id: string): FoodTraceDatabase {
  throw new Error(
    `DESTRUCTIVE_DELETE_BLOCKED: تم منع الحذف النهائي للدفعة (${id}) حفاظًا على التتبع والفحوصات المرتبطة؛ استخدم الأرشفة بدلًا من الحذف. / Destructive deletion of batch (${id}) is disabled to protect traceability and linked inspections; archive the batch instead.`
  );
}

export function addStandardToDb(
  db: FoodTraceDatabase,
  standard: StandardReference,
  actorLabel?: string
): FoodTraceDatabase {
  const parsed = StandardReferenceSchema.parse({
    ...standard,
    lifecycleState: standard.lifecycleState ?? 'active',
  });
  if (db.standards.some((s) => s.id.toLowerCase() === parsed.id.toLowerCase())) {
    throw new Error(`معرف المواصفة "${parsed.id}" مسجل مسبقًا.`);
  }
  const nextDb: FoodTraceDatabase = { ...db, standards: [parsed, ...db.standards] };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'standard',
      entityId: parsed.id,
      operationType: 'create',
      actorLabel,
    })
  );
}

export function updateStandardInDb(
  db: FoodTraceDatabase,
  id: string,
  updated: StandardReference,
  options?: ControlledUpdateOptions
): FoodTraceDatabase {
  const existing = db.standards.find((s) => s.id === id);
  if (!existing) {
    throw new Error('المواصفة المطلوب تعديلها غير موجودة. / Target standard does not exist.');
  }
  if (updated.id !== id) {
    throw new Error(
      'لا يمكن تعديل معرف المواصفة بعد إنشائها. / Standard identifier is immutable and cannot be changed.'
    );
  }

  const validatedReason = requireReason(options?.correctionReason, 'تعديل المواصفة المرجعية');

  const existingLifecycle: 'active' | 'archived' = existing.lifecycleState ?? 'active';
  if (
    (updated.lifecycleState !== undefined && updated.lifecycleState !== existingLifecycle) ||
    (updated.archivedAt !== undefined && updated.archivedAt !== existing.archivedAt) ||
    (updated.archiveReason !== undefined && updated.archiveReason !== existing.archiveReason)
  ) {
    throw new Error(
      'LIFECYCLE_STATE_BYPASS_BLOCKED: لا يمكن تغيير حالة الأرشفة للمواصفة عبر التعديل العام؛ استخدم الأرشفة أو الاستعادة الموثقة. / Cannot modify standard lifecycleState or archive metadata via generic update; use archive or restore operations instead.'
    );
  }

  const parsed = StandardReferenceSchema.parse({
    ...updated,
    lifecycleState: existingLifecycle,
    archivedAt: existing.archivedAt,
    archiveReason: existing.archiveReason,
    isDemo: existing.isDemo,
    correctionHistory: existing.correctionHistory,
  });

  if (existing.category !== parsed.category) {
    const linkedProductConflict = db.products.some(
      (p) => p.qualityReferenceId === id && p.category !== parsed.category
    );
    const productById = new Map(db.products.map((p) => [p.id, p]));
    const linkedInspectionConflict = db.inspections.some((ins) => {
      if (ins.standardReferenceId !== id) return false;
      const prod = productById.get(ins.productId);
      return Boolean(prod && prod.category !== parsed.category);
    });
    if (linkedProductConflict || linkedInspectionConflict) {
      throw new Error(
        'لا يمكن تغيير تصنيف المواصفة لأنها مرتبطة بمنتجات أو فحوصات من تصنيف مختلف. / Cannot change standard category while linked products or inspections belong to another category.'
      );
    }
  }

  if (parsed.verificationStatus !== 'verified') {
    const verifiedInspectionConflict = db.inspections.some(
      (ins) => ins.standardReferenceId === id && ins.verificationState === 'verified_reference'
    );
    if (verifiedInspectionConflict) {
      throw new Error(
        'لا يمكن إلغاء توثيق المواصفة لوجود سجلات فحص مصنفة كـ "مستند إلى مرجع موثق" مرتبطة بها. / Cannot downgrade standard verification status while inspections reference it as verified_reference.'
      );
    }
  }

  const nowIso = new Date().toISOString();
  const changes = computeFieldChanges(existing, parsed, [
    'title',
    'issuingOrganization',
    'referenceNumber',
    'category',
    'sourceUrl',
    'publicationDate',
    'verificationStatus',
    'requirements',
    'notes',
    'lifecycleState',
  ]);
  const correctionHistory =
    validatedReason && validatedReason.length >= 3
      ? [
          ...(existing.correctionHistory ?? []),
          createCorrectionRecord(validatedReason, changes, nowIso),
        ]
      : existing.correctionHistory;

  const finalStandard: StandardReference = {
    ...parsed,
    ...(correctionHistory ? { correctionHistory } : {}),
  };

  const proposedDb: FoodTraceDatabase = {
    ...db,
    standards: db.standards.map((s) => (s.id === id ? finalStandard : s)),
  };

  for (const prod of proposedDb.products) {
    if (prod.qualityReferenceId === id) {
      throwIfQualityIssues(auditProductQualityLink(prod, proposedDb.standards, { mode: 'inspect' }));
    }
  }

  for (const ins of proposedDb.inspections) {
    if (ins.standardReferenceId !== id) continue;
    const insAudit = auditInspectionIntegrity(ins, proposedDb, { mode: 'inspect' });
    const stdIssues = insAudit.computedConsistency.issues.filter(
      (issue) =>
        issue.code === 'STANDARD_CATEGORY_MISMATCH' ||
        issue.code === 'VERIFIED_REFERENCE_UNVERIFIED_STANDARD'
    );
    throwIfQualityIssues(stdIssues);
  }

  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'standard',
      entityId: id,
      operationType: 'correct',
      reason: validatedReason,
      changes,
      timestamp: nowIso,
      actorLabel: options?.actorLabel,
    })
  );
}

export function archiveStandardInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.standards.find((s) => s.id === id);
  if (!existing) {
    throw new Error('المواصفة المطلوب أرشفتها غير موجودة. / Target standard does not exist.');
  }
  const validatedReason = requireReason(reason, 'أرشفة المواصفة المرجعية');
  if (existing.lifecycleState === 'archived') {
    return db;
  }
  const nowIso = new Date().toISOString();
  const archivedStd: StandardReference = {
    ...existing,
    lifecycleState: 'archived',
    archivedAt: nowIso,
    archiveReason: validatedReason,
  };
  // Preserves all historical Product.qualityReferenceId and QualityInspection.standardReferenceId links intact
  const nextDb: FoodTraceDatabase = {
    ...db,
    standards: db.standards.map((s) => (s.id === id ? archivedStd : s)),
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'standard',
      entityId: id,
      operationType: 'archive',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'active', after: 'archived' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function restoreStandardInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.standards.find((s) => s.id === id);
  if (!existing) {
    throw new Error('المواصفة المطلوب استعادتها غير موجودة. / Target standard does not exist.');
  }
  const validatedReason = requireReason(reason, 'استعادة المواصفة المرجعية');
  const nowIso = new Date().toISOString();
  const restoredStd: StandardReference = {
    ...existing,
    lifecycleState: 'active',
    archivedAt: null,
    archiveReason: undefined,
  };
  const nextDb: FoodTraceDatabase = {
    ...db,
    standards: db.standards.map((s) => (s.id === id ? restoredStd : s)),
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'standard',
      entityId: id,
      operationType: 'restore',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'archived', after: 'active' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function deleteStandardFromDb(_db: FoodTraceDatabase, id: string): FoodTraceDatabase {
  throw new Error(
    `DESTRUCTIVE_DELETE_BLOCKED: تم منع الحذف النهائي للمواصفة (${id}) حفاظًا على المراجع التاريخية؛ استخدم الأرشفة بدلًا من الحذف. / Destructive deletion of standard (${id}) is disabled to preserve historical references; archive the standard instead.`
  );
}

function demoteAffectedBatchesIfNeeded(
  db: FoodTraceDatabase,
  affectedBatchIds: Set<string>,
  fallbackStatusForBatch: (batchId: string) => Batch['qualityStatus'],
  triggerInspectionId: string,
  actorLabel?: string
): FoodTraceDatabase {
  if (affectedBatchIds.size === 0) return db;
  const nowIso = new Date().toISOString();
  const demotionEvents: ReturnType<typeof createAuditEvent>[] = [];
  let changed = false;

  const nextBatches = db.batches.map((batch) => {
    if (!affectedBatchIds.has(batch.id) || batch.qualityStatus !== 'passed') {
      return batch;
    }
    const transitionIssues = auditBatchQualityTransition(batch, db);
    if (transitionIssues.length === 0) {
      return batch;
    }
    const nextStatus = fallbackStatusForBatch(batch.id);
    if (nextStatus === 'passed') {
      return batch;
    }
    changed = true;
    const reason = `Automated quality status demotion triggered by inspection ${triggerInspectionId}`;
    const changes = [{ field: 'qualityStatus', before: batch.qualityStatus, after: nextStatus }];
    demotionEvents.push(
      createAuditEvent({
        entityType: 'batch',
        entityId: batch.id,
        operationType: 'correct',
        reason,
        changes,
        timestamp: nowIso,
        actorLabel,
      })
    );
    return {
      ...batch,
      qualityStatus: nextStatus,
      updatedAt: nowIso,
      correctionHistory: [
        ...(batch.correctionHistory ?? []),
        createCorrectionRecord(reason, changes, nowIso),
      ],
    };
  });

  if (!changed) return db;

  let nextDb: FoodTraceDatabase = { ...db, batches: nextBatches };
  for (const evt of demotionEvents) {
    nextDb = appendAuditEvent(nextDb, evt);
  }
  return nextDb;
}

export function addInspectionToDb(
  db: FoodTraceDatabase,
  inspection: QualityInspection,
  actorLabel?: string
): FoodTraceDatabase {
  const parsed = QualityInspectionSchema.parse({
    ...inspection,
    lifecycleState: inspection.lifecycleState ?? 'active',
  });
  const targetProduct = db.products.find((p) => p.id === parsed.productId);
  if (targetProduct && (targetProduct.lifecycleState === 'archived' || targetProduct.status === 'archived')) {
    throw new Error(
      'ARCHIVED_PRODUCT_LINK_BLOCKED: لا يمكن إنشاء سجل فحص جديد لمنتج مؤرشف. / Cannot create a new quality inspection for an archived product.'
    );
  }
  if (parsed.batchId) {
    const targetBatch = db.batches.find((b) => b.id === parsed.batchId);
    if (targetBatch && targetBatch.lifecycleState === 'archived') {
      throw new Error(
        'ARCHIVED_BATCH_LINK_BLOCKED: لا يمكن إنشاء سجل فحص جديد لدفعة مؤرشفة. / Cannot create a new quality inspection for an archived batch.'
      );
    }
  }
  const audit = auditInspectionIntegrity(parsed, db, { mode: 'create' });
  throwIfQualityIssues(audit.computedConsistency.issues);

  const withRecord: FoodTraceDatabase = {
    ...db,
    inspections: [parsed, ...db.inspections],
  };

  const withDemotion = parsed.batchId
    ? demoteAffectedBatchesIfNeeded(
        withRecord,
        new Set([parsed.batchId]),
        () => computeDemotedBatchQualityStatus(parsed),
        parsed.id,
        actorLabel
      )
    : withRecord;

  return appendAuditEvent(
    withDemotion,
    createAuditEvent({
      entityType: 'inspection',
      entityId: parsed.id,
      operationType: 'create',
      actorLabel,
    })
  );
}

export function updateInspectionInDb(
  db: FoodTraceDatabase,
  id: string,
  updated: QualityInspection,
  options?: ControlledUpdateOptions
): FoodTraceDatabase {
  const existing = db.inspections.find((i) => i.id === id);
  if (!existing) {
    throw new Error('سجل الفحص المطلوب تعديله غير موجود. / Target inspection does not exist.');
  }
  if (updated.id !== id) {
    throw new Error(
      'لا يمكن تعديل معرف سجل الفحص بعد إنشائه. / Inspection identifier is immutable and cannot be changed.'
    );
  }

  const validatedReason = requireReason(options?.correctionReason, 'تعديل سجل الفحص');

  const existingLifecycle: 'active' | 'voided' | 'superseded' =
    existing.lifecycleState ?? 'active';
  if (
    (updated.lifecycleState !== undefined && updated.lifecycleState !== existingLifecycle) ||
    (updated.voidedAt !== undefined && updated.voidedAt !== existing.voidedAt) ||
    (updated.voidReason !== undefined && updated.voidReason !== existing.voidReason) ||
    (updated.supersededByInspectionId !== undefined &&
      updated.supersededByInspectionId !== existing.supersededByInspectionId)
  ) {
    throw new Error(
      'LIFECYCLE_STATE_BYPASS_BLOCKED: لا يمكن تغيير حالة إبطال الفحص عبر التعديل العام؛ استخدم إجراء الإبطال الموثق. / Cannot modify inspection lifecycleState or void metadata via generic update; use voidInspectionInDb instead.'
    );
  }

  // FT-031: Prevent removing or tampering with historical corrective actions via generic updateInspectionInDb
  const nextCaMap = new Map(updated.correctiveActions.map((ca) => [ca.id, ca]));
  for (const prevCa of existing.correctiveActions) {
    const nextCa = nextCaMap.get(prevCa.id);
    if (!nextCa) {
      throw new Error(
        `CA_HISTORY_DELETE_BLOCKED: لا يمكن حذف الإجراء التصحيحي التاريخي (${prevCa.id}) من سجل الفحص. / Historical corrective action (${prevCa.id}) cannot be removed from an inspection record.`
      );
    }
    const immutableDetailChanged =
      nextCa.description !== prevCa.description ||
      nextCa.owner !== prevCa.owner ||
      (prevCa.status === 'closed' &&
        (nextCa.status !== prevCa.status ||
          (nextCa.closureEvidence ?? undefined) !== (prevCa.closureEvidence ?? undefined) ||
          (nextCa.closedAt ?? undefined) !== (prevCa.closedAt ?? undefined) ||
          (nextCa.closedBy ?? undefined) !== (prevCa.closedBy ?? undefined) ||
          (nextCa.verifiedReinspectionId ?? undefined) !==
            (prevCa.verifiedReinspectionId ?? undefined) ||
          (nextCa.resolutionReference ?? undefined) !== (prevCa.resolutionReference ?? undefined)));
    if (immutableDetailChanged) {
      throw new Error(
        `CA_HISTORY_TAMPER_BLOCKED: لا يمكن تعديل تفاصيل أو إغلاق الإجراء التصحيحي التاريخي (${prevCa.id}) عبر التعديل العام؛ استخدم مسار الإجراءات التصحيحية الموثق. / Historical corrective action (${prevCa.id}) details or closure evidence cannot be tampered with via generic inspection update.`
      );
    }
  }

  // Enforce documented CA closure evidence & chronology when transitioning an existing CA to 'closed' via inspection update
  const prevCaMap = new Map(existing.correctiveActions.map((ca) => [ca.id, ca]));
  const batchAuditsForCheck = updated.batchId
    ? db.inspections
        .filter((ins) => ins.batchId === updated.batchId)
        .map((ins) => ({
          inspection: ins,
          audit: auditInspectionIntegrity(ins, db, { mode: 'inspect' }),
        }))
    : [];
  for (const nextCa of updated.correctiveActions) {
    const prevCa = prevCaMap.get(nextCa.id);
    if (nextCa.status === 'closed' && (!prevCa || prevCa.status !== 'closed')) {
      const check = hasDocumentedClosureEvidence(
        nextCa,
        batchAuditsForCheck,
        { ...existing, ...updated, createdAt: existing.createdAt },
        { allowRecordedReferenceOnly: true }
      );
      if (!check.ok) {
        const prefix =
          check.reasonCode === 'INVALID_CA_CHRONOLOGY'
            ? 'INVALID_CA_CHRONOLOGY'
            : check.reasonCode === 'INVALID_VERIFIED_REINSPECTION'
              ? 'INVALID_VERIFIED_REINSPECTION'
              : 'MISSING_CA_CLOSURE_EVIDENCE';
        throw new Error(
          `${prefix}: تعذر إغلاق الإجراء التصحيحي (${nextCa.id}) (${check.reasonCode ?? 'INVALID_CLOSURE'}). / Cannot close corrective action (${nextCa.id}) (${check.reasonCode ?? 'INVALID_CLOSURE'}).`
        );
      }
    }
  }

  const parsed = QualityInspectionSchema.parse({
    ...updated,
    createdAt: existing.createdAt,
    lifecycleState: existingLifecycle,
    voidedAt: existing.voidedAt,
    voidReason: existing.voidReason,
    supersededByInspectionId: existing.supersededByInspectionId,
    isDemo: existing.isDemo,
    correctionHistory: existing.correctionHistory,
  });

  const audit = auditInspectionIntegrity(parsed, db, {
    mode: 'update',
    targetId: id,
  });
  throwIfQualityIssues(audit.computedConsistency.issues);

  const nowIso = new Date().toISOString();
  const changes = computeFieldChanges(existing, parsed, [
    'batchId',
    'productId',
    'standardReferenceId',
    'inspectionDate',
    'inspectorName',
    'hygieneCheck',
    'packagingCheck',
    'storageObservation',
    'labelCompleteness',
    'traceabilityCompleteness',
    'labTestSummary',
    'overallStatus',
    'verificationState',
    'notes',
    'correctiveActions',
    'lifecycleState',
  ]);
  const correctionHistory = [
    ...(existing.correctionHistory ?? []),
    createCorrectionRecord(validatedReason, changes, nowIso),
  ];

  const finalInspection: QualityInspection = {
    ...parsed,
    correctionHistory,
  };

  const nextDb: FoodTraceDatabase = {
    ...db,
    inspections: db.inspections.map((i) => (i.id === id ? finalInspection : i)),
  };

  const affectedBatchIds = new Set<string>();
  if (existing.batchId) affectedBatchIds.add(existing.batchId);
  if (finalInspection.batchId) affectedBatchIds.add(finalInspection.batchId);

  const withDemotion = demoteAffectedBatchesIfNeeded(
    nextDb,
    affectedBatchIds,
    (batchId) =>
      batchId === finalInspection.batchId
        ? computeDemotedBatchQualityStatus(finalInspection)
        : 'pending_review',
    id,
    options?.actorLabel
  );

  return appendAuditEvent(
    withDemotion,
    createAuditEvent({
      entityType: 'inspection',
      entityId: id,
      operationType: 'correct',
      reason: validatedReason,
      changes,
      timestamp: nowIso,
      actorLabel: options?.actorLabel,
    })
  );
}

export function correctInspectionInDb(
  db: FoodTraceDatabase,
  id: string,
  updated: QualityInspection,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  return updateInspectionInDb(db, id, updated, {
    correctionReason: reason,
    actorLabel,
  });
}

export function updateCorrectiveActionInDb(
  db: FoodTraceDatabase,
  inspectionId: string,
  actionId: string,
  patch: Partial<CorrectiveAction>,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existingIns = db.inspections.find((i) => i.id === inspectionId);
  if (!existingIns) {
    throw new Error('سجل الفحص المرتبط بالإجراء التصحيحي غير موجود. / Parent inspection does not exist.');
  }
  const existingCa = existingIns.correctiveActions.find((ca) => ca.id === actionId);
  if (!existingCa) {
    throw new Error('الإجراء التصحيحي المطلوب تحديثه غير موجود. / Target corrective action does not exist.');
  }
  const validatedReason = requireReason(reason, 'تحديث الإجراء التصحيحي');
  const nowIso = new Date().toISOString();

  const mergedCa: CorrectiveAction = {
    ...existingCa,
    ...patch,
    id: existingCa.id,
  };

  if (mergedCa.status === 'closed') {
    const resolvedClosedAt = mergedCa.closedAt ?? nowIso;
    mergedCa.closedAt = resolvedClosedAt;

    const batchAudits = existingIns.batchId
      ? db.inspections
          .filter((ins) => ins.batchId === existingIns.batchId)
          .map((ins) => ({
            inspection: ins,
            audit: auditInspectionIntegrity(ins, db, { mode: 'inspect' }),
          }))
      : [];

    const check = hasDocumentedClosureEvidence(mergedCa, batchAudits, existingIns, {
      allowRecordedReferenceOnly: true,
    });
    if (!check.ok) {
      const prefix =
        check.reasonCode === 'INVALID_CA_CHRONOLOGY'
          ? 'INVALID_CA_CHRONOLOGY'
          : check.reasonCode === 'INVALID_VERIFIED_REINSPECTION'
            ? 'INVALID_VERIFIED_REINSPECTION'
            : 'MISSING_CA_CLOSURE_EVIDENCE';
      throw new Error(
        `${prefix}: تعذر إغلاق الإجراء التصحيحي "${actionId}" (${check.reasonCode ?? 'INVALID_CLOSURE'}). / Cannot close corrective action "${actionId}" (${check.reasonCode ?? 'INVALID_CLOSURE'}).`
      );
    }
  }

  const nextInspections: QualityInspection[] = db.inspections.map((ins) => {
    if (ins.id !== inspectionId) return ins;
    const updatedCAs = ins.correctiveActions.map((ca) => (ca.id === actionId ? mergedCa : ca));
    const changes = computeFieldChanges(existingCa, mergedCa, [
      'status',
      'closureEvidence',
      'closedAt',
      'closedBy',
      'verifiedReinspectionId',
      'resolutionReference',
      'notes',
    ]);
    return {
      ...ins,
      correctiveActions: updatedCAs,
      correctionHistory: [
        ...(ins.correctionHistory ?? []),
        createCorrectionRecord(validatedReason, changes, nowIso, `CorrectiveAction ${actionId}`),
      ],
    };
  });

  const changes = computeFieldChanges(existingCa, mergedCa, [
    'status',
    'closureEvidence',
    'closedAt',
    'closedBy',
    'verifiedReinspectionId',
    'resolutionReference',
    'notes',
  ]);

  const proposedDb: FoodTraceDatabase = {
    ...db,
    inspections: nextInspections,
  };

  const finalIns = nextInspections.find((i) => i.id === inspectionId)!;
  throwIfQualityIssues(
    auditInspectionIntegrity(finalIns, proposedDb, { mode: 'update', targetId: inspectionId })
      .computedConsistency.issues
  );

  return appendAuditEvent(
    proposedDb,
    createAuditEvent({
      entityType: 'corrective_action',
      entityId: `${inspectionId}:${actionId}`,
      operationType: 'ca_update',
      reason: validatedReason,
      changes,
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function voidInspectionInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.inspections.find((i) => i.id === id);
  if (!existing) {
    throw new Error('سجل الفحص المطلوب إبطاله غير موجود. / Target inspection does not exist.');
  }
  const validatedReason = requireReason(reason, 'إبطال سجل الفحص');
  if (existing.lifecycleState === 'voided') {
    return db;
  }

  const nowIso = new Date().toISOString();
  const voidedInspection: QualityInspection = {
    ...existing,
    lifecycleState: 'voided',
    voidedAt: nowIso,
    voidReason: validatedReason,
  };

  const nextDb: FoodTraceDatabase = {
    ...db,
    inspections: db.inspections.map((i) => (i.id === id ? voidedInspection : i)),
  };

  const withDemotion = existing.batchId
    ? demoteAffectedBatchesIfNeeded(
        nextDb,
        new Set([existing.batchId]),
        () => 'pending_review',
        id,
        actorLabel
      )
    : nextDb;

  return appendAuditEvent(
    withDemotion,
    createAuditEvent({
      entityType: 'inspection',
      entityId: id,
      operationType: 'void',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'active', after: 'voided' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function deleteInspectionFromDb(_db: FoodTraceDatabase, id: string): FoodTraceDatabase {
  throw new Error(
    `DESTRUCTIVE_DELETE_BLOCKED: تم منع الحذف النهائي لسجل الفحص (${id}) حفاظًا على سجل الجودة؛ استخدم الإبطال الموثق (Void) بدلًا من الحذف. / Destructive deletion of inspection (${id}) is disabled to preserve quality records; void the inspection with a reason instead.`
  );
}

export function upsertStorageInstructionInDb(
  db: FoodTraceDatabase,
  instruction: StorageInstruction,
  options?: ControlledUpdateOptions
): FoodTraceDatabase {
  const existing = db.storageInstructions.find((s) => s.id === instruction.id);
  const validatedReason = existing
    ? requireReason(options?.correctionReason, 'تحديث تعليمات التخزين')
    : options?.correctionReason?.trim();

  if (existing) {
    const existingLifecycle: 'active' | 'archived' = existing.lifecycleState ?? 'active';
    if (
      (instruction.lifecycleState !== undefined &&
        instruction.lifecycleState !== existingLifecycle) ||
      (instruction.archivedAt !== undefined && instruction.archivedAt !== existing.archivedAt) ||
      (instruction.archiveReason !== undefined &&
        instruction.archiveReason !== existing.archiveReason)
    ) {
      throw new Error(
        'LIFECYCLE_STATE_BYPASS_BLOCKED: لا يمكن تغيير حالة الأرشفة لتعليمات التخزين عبر التعديل العام؛ استخدم الأرشفة أو الاستعادة الموثقة. / Cannot modify storage instruction lifecycleState via generic update; use archive or restore operations instead.'
      );
    }
  }

  const parsed = StorageInstructionSchema.parse({
    ...instruction,
    lifecycleState: existing ? (existing.lifecycleState ?? 'active') : (instruction.lifecycleState ?? 'active'),
    ...(existing
      ? {
          archivedAt: existing.archivedAt,
          archiveReason: existing.archiveReason,
          isDemo: existing.isDemo,
          correctionHistory: existing.correctionHistory,
        }
      : {}),
  });
  const product = db.products.find((p) => p.id === parsed.productId);
  if (!product) {
    throw new Error('المنتج المرتبط بتعليمات التخزين غير موجود.');
  }
  if (!existing && (product.lifecycleState === 'archived' || product.status === 'archived')) {
    throw new Error(
      'ARCHIVED_PRODUCT_LINK_BLOCKED: لا يمكن إنشاء تعليمات تخزين جديدة لمنتج مؤرشف. / Cannot create storage instructions for an archived product.'
    );
  }

  const nowIso = new Date().toISOString();
  const changes = existing
    ? computeFieldChanges(existing, parsed, [
        'productId',
        'temperatureRange',
        'humidityRange',
        'lightAndPackagingNotes',
        'referenceSource',
        'verificationStatus',
        'lastUpdated',
      ])
    : undefined;

  const finalRecord: StorageInstruction =
    existing && validatedReason
      ? {
          ...parsed,
          correctionHistory: [
            ...(existing.correctionHistory ?? []),
            createCorrectionRecord(validatedReason, changes ?? [], nowIso),
          ],
        }
      : parsed;

  const nextDb: FoodTraceDatabase = {
    ...db,
    storageInstructions: existing
      ? db.storageInstructions.map((s) => (s.id === finalRecord.id ? finalRecord : s))
      : [finalRecord, ...db.storageInstructions],
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'storage_instruction',
      entityId: finalRecord.id,
      operationType: existing ? 'correct' : 'create',
      reason: validatedReason,
      changes,
      timestamp: nowIso,
      actorLabel: options?.actorLabel,
    })
  );
}

export function archiveStorageInstructionInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.storageInstructions.find((s) => s.id === id);
  if (!existing) {
    throw new Error('تعليمات التخزين غير موجودة. / Target storage instruction does not exist.');
  }
  const validatedReason = requireReason(reason, 'أرشفة تعليمات التخزين');
  if (existing.lifecycleState === 'archived') {
    return db;
  }
  const nowIso = new Date().toISOString();
  const archived: StorageInstruction = {
    ...existing,
    lifecycleState: 'archived',
    archivedAt: nowIso,
    archiveReason: validatedReason,
  };
  const nextDb: FoodTraceDatabase = {
    ...db,
    storageInstructions: db.storageInstructions.map((s) => (s.id === id ? archived : s)),
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'storage_instruction',
      entityId: id,
      operationType: 'archive',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'active', after: 'archived' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function restoreStorageInstructionInDb(
  db: FoodTraceDatabase,
  id: string,
  reason: string,
  actorLabel?: string
): FoodTraceDatabase {
  const existing = db.storageInstructions.find((s) => s.id === id);
  if (!existing) {
    throw new Error('تعليمات التخزين غير موجودة. / Target storage instruction does not exist.');
  }
  const validatedReason = requireReason(reason, 'استعادة تعليمات التخزين');
  const nowIso = new Date().toISOString();
  const restored: StorageInstruction = {
    ...existing,
    lifecycleState: 'active',
    archivedAt: null,
    archiveReason: undefined,
  };
  const nextDb: FoodTraceDatabase = {
    ...db,
    storageInstructions: db.storageInstructions.map((s) => (s.id === id ? restored : s)),
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'storage_instruction',
      entityId: id,
      operationType: 'restore',
      reason: validatedReason,
      changes: [{ field: 'lifecycleState', before: existing.lifecycleState ?? 'archived', after: 'active' }],
      timestamp: nowIso,
      actorLabel,
    })
  );
}

export function deleteStorageInstructionFromDb(
  _db: FoodTraceDatabase,
  id: string
): FoodTraceDatabase {
  throw new Error(
    `DESTRUCTIVE_DELETE_BLOCKED: تم منع الحذف النهائي لتعليمات التخزين (${id})؛ استخدم الأرشفة بدلًا من الحذف. / Destructive deletion of storage instruction (${id}) is disabled; archive it instead.`
  );
}

export function updateSettingsInDb(
  db: FoodTraceDatabase,
  partial: Partial<ApplicationSettings>,
  actorLabel?: string
): FoodTraceDatabase {
  const nextSettings = ApplicationSettingsSchema.parse({
    ...db.settings,
    ...partial,
  });
  const changes = computeFieldChanges(db.settings, nextSettings, [
    'language',
    'expiryWarningDays',
    'manufacturingVideoPath',
    'organizationName',
    'demoModeEnabled',
  ]);
  const nextDb: FoodTraceDatabase = {
    ...db,
    settings: nextSettings,
  };
  return appendAuditEvent(
    nextDb,
    createAuditEvent({
      entityType: 'settings',
      entityId: 'app-settings',
      operationType: 'settings_update',
      changes,
      actorLabel,
    })
  );
}
