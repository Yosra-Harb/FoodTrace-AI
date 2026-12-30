import { z } from 'zod';
import {
  computeFieldChanges,
  createAuditEvent,
  createCorrectionRecord,
} from '../../src/domain/auditTrail';
import {
  auditInspectionIntegrity,
  createReleaseAuthorityAssessment,
  evaluateBatchQualityStatus,
  hasDocumentedClosureEvidence,
  isActiveInspection,
  type BatchQualityEvaluation,
  type InspectionIntegrityAudit,
  type QualityIntegrityIssue,
  type ReleaseAuthorityAssessment,
} from '../../src/domain/qualityIntegrity';
import {
  BatchQualityStatusSchema,
  CorrectiveActionSchema,
  DateOnlySchema,
  IsoTimestampWithTzSchema,
  QualityInspectionSchema,
} from '../../src/domain/validation';
import {
  parseDateOnlyToDayNumber,
  parseIsoTimestampWithTimezone,
} from '../../src/utils/date';
import type {
  Batch,
  BatchQualityStatus,
  CorrectiveAction,
  FoodTraceDatabase,
  QualityInspection,
} from '../../src/types';
import {
  classifyDatabaseError,
  type DatabaseConnection,
} from '../database/pool';
import {
  CORRECTIVE_ACTION_PATCH_FIELDS,
  CorrectiveActionPatchSchema,
  PostgresQualityRepository,
  runManagedQualityTransaction,
  type PersistedAuditEventRecord,
  type PersistedCorrectiveActionRecord,
  type PersistedQualityInspectionRecord,
  type QualityTransactionContext,
} from '../repositories/qualityRepository';
import {
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  QualityStateProtectionError,
  TraceabilityIdentifierSchema,
  mapBatchSqlRow,
  type PersistedBatchRecord,
} from './batchTransactionService';
import { PostgresTraceabilityRepository } from '../repositories/traceabilityRepository';

export interface RecordQualityInspectionInput {
  tenantId: string;
  inspection: QualityInspection;
  actorLabel?: string;
  auditReason?: string;
}

export interface RecordQualityInspectionResult {
  inspection: PersistedQualityInspectionRecord;
  inspectionAudit: InspectionIntegrityAudit;
  updatedBatch: PersistedBatchRecord | null;
  computedBatchQualityStatus: BatchQualityStatus | null;
  batchEvaluation: BatchQualityEvaluation | null;
  auditEvent: PersistedAuditEventRecord;
  auditEvents: PersistedAuditEventRecord[];
  releaseAuthority: ReleaseAuthorityAssessment;
}

export interface EvaluateBatchQualityInput {
  tenantId: string;
  batchId: string;
  requestedStatus?: BatchQualityStatus;
  reason?: string;
  actorLabel?: string;
}

export interface EvaluateBatchQualityResult {
  batch: PersistedBatchRecord;
  previousQualityStatus: BatchQualityStatus;
  computedQualityStatus: BatchQualityStatus;
  evaluation: BatchQualityEvaluation;
  auditEvent: PersistedAuditEventRecord | null;
  releaseAuthority: ReleaseAuthorityAssessment;
}

export interface UpdateCorrectiveActionInput {
  tenantId: string;
  inspectionId: string;
  actionId: string;
  patch: Partial<CorrectiveAction>;
  reason: string;
  actorLabel?: string;
}

export interface UpdateCorrectiveActionResult {
  correctiveAction: PersistedCorrectiveActionRecord;
  inspection: PersistedQualityInspectionRecord;
  updatedBatch: PersistedBatchRecord | null;
  computedBatchQualityStatus: BatchQualityStatus | null;
  batchEvaluation: BatchQualityEvaluation | null;
  auditEvent: PersistedAuditEventRecord;
  auditEvents: PersistedAuditEventRecord[];
  releaseAuthority: ReleaseAuthorityAssessment;
}

function requireReason(reason: string | undefined, actionLabel: string = 'this operation'): string {
  const trimmed = reason?.trim() ?? '';
  if (trimmed.length < 3) {
    throw new QualityInspectionDomainError(
      'MISSING_CORRECTION_REASON',
      `يلزم توفير سبب تصحيح معتمد لا يقل عن 3 أحرف لتنفيذ ${actionLabel}.`,
      `A documented correction reason of at least 3 characters is required to perform ${actionLabel}.`
    );
  }
  return trimmed;
}

export class QualityInspectionDomainError extends Error {
  readonly code: string;
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly messageAr: string;
  readonly messageEn: string;
  readonly issues: QualityIntegrityIssue[];

  constructor(
    code: string,
    messageAr: string,
    messageEn: string,
    issues: QualityIntegrityIssue[] = []
  ) {
    super(`${code}: ${messageEn}`);
    this.name = 'QualityInspectionDomainError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
    this.issues = issues;
  }
}

const ChecklistOutcomeEnum = z.enum(['pass', 'fail', 'not_checked', 'na']);

const CandidateInspectionInputSchema = z.object({
  id: TraceabilityIdentifierSchema,
  batchId: TraceabilityIdentifierSchema.nullable(),
  productId: TraceabilityIdentifierSchema,
  standardReferenceId: TraceabilityIdentifierSchema.nullable(),
  inspectionDate: DateOnlySchema,
  inspectorName: z.string().trim().min(2),
  hygieneCheck: ChecklistOutcomeEnum,
  packagingCheck: ChecklistOutcomeEnum,
  storageObservation: ChecklistOutcomeEnum,
  labelCompleteness: ChecklistOutcomeEnum,
  traceabilityCompleteness: ChecklistOutcomeEnum,
  labTestSummary: z.string().trim(),
  overallStatus: BatchQualityStatusSchema,
  verificationState: z.enum([
    'user_recorded',
    'missing_evidence',
    'verified_reference',
    'pending_professional_review',
  ]),
  notes: z.string(),
  correctiveActions: z.array(
    CorrectiveActionSchema.extend({
      id: TraceabilityIdentifierSchema,
    })
  ),
  lifecycleState: z.enum(['active', 'voided', 'superseded']).default('active'),
  voidedAt: IsoTimestampWithTzSchema.nullable().optional(),
  voidReason: z.string().optional(),
  supersededByInspectionId: TraceabilityIdentifierSchema.nullable().optional(),
  isDemo: z.boolean().optional(),
  createdAt: IsoTimestampWithTzSchema,
});

interface BatchSqlRow {
  id: string;
  tenant_id: string;
  batch_number: string;
  product_id: string;
  production_date: string | Date;
  expiration_date: string | Date | null;
  quantity_produced: string;
  quantity_produced_raw: string;
  quantity_produced_canonical: string;
  quantity_produced_scale: number;
  quantity_produced_atomic: string;
  unit: 'mg' | 'g' | 'kg' | 'ml' | 'l' | 'units' | 'cartons';
  production_location: string;
  quality_status: BatchQualityStatus;
  inspection_notes: string | null;
  lifecycle_state: 'active' | 'archived';
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}



function toDomainBatchForQuality(batch: PersistedBatchRecord): Batch {
  return {
    id: batch.id,
    batchNumber: batch.batchNumber,
    productId: batch.productId,
    productionDate: batch.productionDate,
    expirationDate: batch.expirationDate,
    quantityProduced: batch.quantityProduced,
    quantityProducedExact: batch.quantityProducedExact,
    unit: batch.unit,
    rawMaterialLots: [],
    productionLocation: batch.productionLocation,
    qualityStatus: batch.qualityStatus,
    inspectionNotes: batch.inspectionNotes ?? undefined,
    distributionRecords: [],
    lifecycleState: batch.lifecycleState,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
  };
}

function deriveBatchQualityStatusFromEvidence(
  batch: Batch,
  dbSlice: Pick<FoodTraceDatabase, 'products' | 'batches' | 'standards' | 'inspections'>
): {
  computedStatus: BatchQualityStatus;
  evaluation: BatchQualityEvaluation;
} {
  // Never trust caller-supplied qualityStatus: test whether full active evidence
  // genuinely satisfies all qualityIntegrity approval invariants.
  const passedCandidateEval = evaluateBatchQualityStatus(
    { ...batch, qualityStatus: 'passed' },
    dbSlice
  );
  if (passedCandidateEval.computedConsistency.canApprovePassed) {
    return {
      computedStatus: 'passed',
      evaluation: passedCandidateEval,
    };
  }

  // Otherwise derive conservative status from latest active evidence & unresolved history.
  const neutralEval = evaluateBatchQualityStatus(
    { ...batch, qualityStatus: 'pending_review' },
    dbSlice
  );

  let derivedStatus: BatchQualityStatus;
  switch (neutralEval.computedConsistency.status) {
    case 'nonconforming':
      derivedStatus = 'failed';
      break;
    case 'conditional':
      derivedStatus = 'conditional';
      break;
    case 'review_required':
      derivedStatus = 'pending_review';
      break;
    case 'pending_or_missing':
      derivedStatus =
        neutralEval.evidenceCompleteness.linkedInspectionsCount > 0 &&
        neutralEval.evidenceCompleteness.latestInspectionAudit?.recordedAssessment.overallStatus ===
          'missing_data'
          ? 'missing_data'
          : 'pending_review';
      break;
    default:
      derivedStatus = 'pending_review';
      break;
  }

  const finalEvaluation =
    derivedStatus === 'pending_review'
      ? neutralEval
      : evaluateBatchQualityStatus({ ...batch, qualityStatus: derivedStatus }, dbSlice);

  return {
    computedStatus: derivedStatus,
    evaluation: finalEvaluation,
  };
}

// Verify the actual returned row before audit or COMMIT; never auto-retry a mismatch.
function assertPersistedBatchQuality(
  updated: PersistedBatchRecord,
  locked: PersistedBatchRecord,
  expectedStatus: BatchQualityStatus
): void {
  if (
    updated.id !== locked.id ||
    updated.tenantId !== locked.tenantId ||
    updated.productId !== locked.productId ||
    updated.lifecycleState !== locked.lifecycleState ||
    updated.qualityStatus !== expectedStatus
  ) {
    throw new ConfirmedTransactionFailureError(
      'Persisted batch quality update returned unexpected identity, lifecycle or quality state.',
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }
}

function isConfirmedQualityDomainError(err: unknown): boolean {
  return (
    err instanceof CrossTenantReferenceError ||
    err instanceof QualityInspectionDomainError ||
    err instanceof QualityStateProtectionError ||
    err instanceof z.ZodError ||
    (err instanceof Error &&
      (err.name === 'ExactQuantityValidationError' || err.name === 'DateIntegrityError'))
  );
}

/**
 * Transactional quality application service (Phase G3-C.2A).
 * Reuses production quality integrity and audit trail domain engines, enforces
 * row-level locking (`SELECT ... FOR UPDATE`) on batch quality transitions, keeps
 * product-level inspections distinct from batch approval, preserves `local_unverified`
 * provenance, and enforces FT-049 / FT-057 / FT-074 / FT-075 transaction safety.
 */
export class QualityApplicationService {
  private readonly db: DatabaseConnection;
  private readonly qualityRepo: PostgresQualityRepository;

  constructor(db: DatabaseConnection, qualityRepo?: PostgresQualityRepository) {
    this.db = db;
    this.qualityRepo = qualityRepo ?? new PostgresQualityRepository(db);
  }

  private async withQualityTransaction<T>(
    work: (tx: QualityTransactionContext) => Promise<T>
  ): Promise<T> {
    return runManagedQualityTransaction(this.db, 'Quality transaction', work, {
      passthroughError: isConfirmedQualityDomainError,
      wrapUnrecognizedPreCommitError: true,
      mapPreCommitError: (err) => {
        const classified = classifyDatabaseError(err);
        if (classified.pgCode === '23503') {
          return new CrossTenantReferenceError(
            'Database rejected quality operation due to missing or cross-tenant reference.'
          );
        }
        if (classified.pgCode === '23505') {
          return new QualityInspectionDomainError(
            'DUPLICATE_INSPECTION_ID',
            'معرف سجل الفحص أو الإجراء التصحيحي مستخدم مسبقًا داخل هذه المنشأة.',
            'Inspection or corrective action ID already exists within this tenant.'
          );
        }
        return new ConfirmedTransactionFailureError(classified.message, true, classified.pgCode, {
          reconciliationRequired: false,
          canAutoRetry: true,
          originalError: err,
        });
      },
    });
  }

  /**
   * Records a quality inspection (batch-linked or product-level) atomically:
   * - For batch-linked inspections (`batchId !== null`), locks the tenant-scoped batch
   *   with `FOR UPDATE` BEFORE evaluating evidence or modifying batch state.
   * - Validates tenant ownership of product, batch, and optional standard.
   * - Reuses `auditInspectionIntegrity` and `evaluateBatchQualityStatus` from `src/domain/qualityIntegrity.ts`.
   * - Rejects contradictory passing inspections and unverified `verified_reference` claims.
   * - Computes batch quality status from active evidence (never trusting caller claims).
   * - Persists inspection (+ corrective actions), batch quality status update (if batch-linked),
   *   and `AuditEvent` (`actorStatus: 'local_unverified'`) in one atomic transaction.
   */
  async recordInspection(
    input: RecordQualityInspectionInput
  ): Promise<RecordQualityInspectionResult> {
    const safeTenantId = TraceabilityIdentifierSchema.parse(input.tenantId);
    const parsedCandidate = CandidateInspectionInputSchema.parse(input.inspection);

    const candidateInspection: QualityInspection = {
      id: parsedCandidate.id,
      batchId: parsedCandidate.batchId,
      productId: parsedCandidate.productId,
      standardReferenceId: parsedCandidate.standardReferenceId,
      inspectionDate: parsedCandidate.inspectionDate,
      inspectorName: parsedCandidate.inspectorName,
      hygieneCheck: parsedCandidate.hygieneCheck,
      packagingCheck: parsedCandidate.packagingCheck,
      storageObservation: parsedCandidate.storageObservation,
      labelCompleteness: parsedCandidate.labelCompleteness,
      traceabilityCompleteness: parsedCandidate.traceabilityCompleteness,
      labTestSummary: parsedCandidate.labTestSummary,
      overallStatus: parsedCandidate.overallStatus,
      verificationState: parsedCandidate.verificationState,
      notes: parsedCandidate.notes,
      correctiveActions: parsedCandidate.correctiveActions as CorrectiveAction[],
      lifecycleState: parsedCandidate.lifecycleState,
      voidedAt: parsedCandidate.voidedAt ?? null,
      ...(parsedCandidate.voidReason !== undefined
        ? { voidReason: parsedCandidate.voidReason }
        : {}),
      supersededByInspectionId: parsedCandidate.supersededByInspectionId ?? null,
      correctionHistory: input.inspection.correctionHistory ?? [],
      isDemo: parsedCandidate.isDemo ?? false,
      createdAt: parsedCandidate.createdAt,
    };

    return this.withQualityTransaction(async (client) => {
      let lockedBatch: PersistedBatchRecord | null = null;
      let domainBatch: Batch | null = null;

      if (candidateInspection.batchId !== null) {
        const batchRes = await client.query<BatchSqlRow>(
          `SELECT
             id, tenant_id, batch_number, product_id,
             production_date::text AS production_date,
             expiration_date::text AS expiration_date,
             quantity_produced::text, quantity_produced_raw,
             quantity_produced_canonical, quantity_produced_scale,
             quantity_produced_atomic::text, unit,
             production_location, quality_status, inspection_notes,
             lifecycle_state, revision::text, created_at, updated_at
           FROM batches
           WHERE tenant_id = $1 AND id = $2
           FOR UPDATE`,
          [safeTenantId, candidateInspection.batchId]
        );
        if (batchRes.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Batch "${candidateInspection.batchId}" does not exist within tenant "${safeTenantId}".`
          );
        }
        lockedBatch = mapBatchSqlRow(batchRes.rows[0]);
        if (lockedBatch.lifecycleState === 'archived') {
          throw new QualityStateProtectionError(
            `لا يمكن تسجيل فحص لدفعة مؤرشفة "${lockedBatch.id}".`,
            `Cannot record inspection for archived batch "${lockedBatch.id}".`
          );
        }
        domainBatch = toDomainBatchForQuality(lockedBatch);
      }

      const traceabilityRepo = new PostgresTraceabilityRepository(client);
      if (candidateInspection.batchId === null) {
        await client.query('SELECT id FROM products WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
          safeTenantId,
          candidateInspection.productId,
        ]);
      }
      const domainProduct = await traceabilityRepo.getProductById(
        safeTenantId,
        candidateInspection.productId,
        client
      );
      if (!domainProduct) {
        throw new CrossTenantReferenceError(
          `Product "${candidateInspection.productId}" does not exist within tenant "${safeTenantId}".`
        );
      }
      if (domainProduct.lifecycleState === 'archived') {
        throw new QualityStateProtectionError(
          `لا يمكن تسجيل فحص لمنتج مؤرشف "${domainProduct.id}".`,
          `Cannot record inspection for archived product "${domainProduct.id}".`
        );
      }
      if (candidateInspection.lifecycleState !== 'active') {
        throw new QualityStateProtectionError(
          `يجب أن تبدأ فحوصات التشغيل الجديدة بحالة نشطة.`,
          `New operational inspections must start as active records (lifecycleState must be 'active').`
        );
      }

      const standards = await this.qualityRepo.listStandards(safeTenantId, client);
      if (
        candidateInspection.standardReferenceId !== null &&
        !standards.some((s) => s.id === candidateInspection.standardReferenceId)
      ) {
        throw new CrossTenantReferenceError(
          `Standard reference "${candidateInspection.standardReferenceId}" does not exist within tenant "${safeTenantId}".`
        );
      }

      const existingIdRes = await client.query<{ id: string }>(
        'SELECT id FROM quality_inspections WHERE tenant_id = $1 AND id = $2',
        [safeTenantId, candidateInspection.id]
      );
      if (existingIdRes.rows.length > 0) {
        throw new QualityInspectionDomainError(
          'DUPLICATE_INSPECTION_ID',
          `معرف سجل الفحص "${candidateInspection.id}" مستخدم مسبقًا.`,
          `Inspection ID "${candidateInspection.id}" already exists within tenant "${safeTenantId}".`
        );
      }

      const existingInspections =
        candidateInspection.batchId !== null
          ? await this.qualityRepo.listInspectionsForBatch(
              safeTenantId,
              candidateInspection.batchId,
              client
            )
          : await this.qualityRepo.listInspectionsForProduct(
              safeTenantId,
              candidateInspection.productId,
              client
            );

      const dbSliceBefore: Pick<
        FoodTraceDatabase,
        'products' | 'batches' | 'standards' | 'inspections'
      > = {
        products: [domainProduct],
        batches: domainBatch ? [domainBatch] : [],
        standards,
        inspections: existingInspections,
      };

      const schemaCheck = QualityInspectionSchema.safeParse(candidateInspection);
      const inspectionAudit = auditInspectionIntegrity(candidateInspection, dbSliceBefore, {
        mode: 'create',
      });

      const errorIssues = inspectionAudit.computedConsistency.issues.filter(
        (i) => i.severity === 'error'
      );

      if (!schemaCheck.success || !inspectionAudit.computedConsistency.valid || errorIssues.length > 0) {
        const primaryIssue = errorIssues[0];
        let errorCode: string = primaryIssue?.code ?? 'QUALITY_INSPECTION_INVALID';
        if (errorIssues.some((i) => i.code === 'BATCH_PRODUCT_MISMATCH')) {
          errorCode = 'BATCH_PRODUCT_MISMATCH';
        } else if (
          candidateInspection.overallStatus === 'passed' &&
          errorIssues.some((i) => i.code.startsWith('PASSED_WITH_'))
        ) {
          errorCode = 'CONTRADICTORY_PASSED_INSPECTION';
        }

        const schemaMsg = !schemaCheck.success
          ? schemaCheck.error.issues[0]?.message ?? 'Quality inspection validation failed.'
          : 'Quality inspection validation failed.';

        throw new QualityInspectionDomainError(
          errorCode,
          primaryIssue?.messageAr ?? schemaMsg,
          primaryIssue?.messageEn ?? schemaMsg,
          errorIssues
        );
      }

      if (
        candidateInspection.overallStatus === 'passed' &&
        !inspectionAudit.computedConsistency.canRecordPassed
      ) {
        throw new QualityInspectionDomainError(
          'CONTRADICTORY_PASSED_INSPECTION',
          'لا يمكن تسجيل فحص جودة بحالة "مطابق" مع وجود أدلة ناقصة أو متناقضة أو إجراءات مفتوحة.',
          'Cannot record overallStatus="passed" without complete active passing checklist evidence and zero unresolved corrective actions.',
          inspectionAudit.computedConsistency.issues
        );
      }

      const persistedInspection = await this.qualityRepo.insertInspection(
        {
          tenantId: safeTenantId,
          inspection: candidateInspection,
        },
        client
      );

      const auditEvents: PersistedAuditEventRecord[] = [];
      const inspectionAuditEvent = createAuditEvent({
        entityType: 'inspection',
        entityId: persistedInspection.id,
        operationType: 'create',
        actorLabel: input.actorLabel?.trim() || 'Local Operator (Unverified)',
        reason:
          input.auditReason?.trim() ||
          (candidateInspection.batchId
            ? `Recorded quality inspection (${persistedInspection.overallStatus}) for batch ${candidateInspection.batchId}`
            : `Recorded product-level quality inspection (${persistedInspection.overallStatus}) for product ${candidateInspection.productId}`),
      });
      const persistedInspectionAudit = await this.qualityRepo.appendAuditEventRecord(
        safeTenantId,
        inspectionAuditEvent,
        client
      );
      auditEvents.push(persistedInspectionAudit);

      // Product-level inspections (batchId === null) MUST NOT touch any batch status.
      if (!lockedBatch || !domainBatch) {
        return {
          inspection: persistedInspection,
          inspectionAudit,
          updatedBatch: null,
          computedBatchQualityStatus: null,
          batchEvaluation: null,
          auditEvent: persistedInspectionAudit,
          auditEvents,
          releaseAuthority: createReleaseAuthorityAssessment(),
        };
      }

      const updatedDbSlice: Pick<
        FoodTraceDatabase,
        'products' | 'batches' | 'standards' | 'inspections'
      > = {
        products: [domainProduct],
        batches: [domainBatch],
        standards,
        inspections: [...existingInspections, persistedInspection],
      };

      const { computedStatus, evaluation } = deriveBatchQualityStatusFromEvidence(
        domainBatch,
        updatedDbSlice
      );

      const batchUpdateRes = await client.query<BatchSqlRow>(
        `UPDATE batches
         SET quality_status = $3,
             revision = revision + 1,
             updated_at = NOW()
         WHERE tenant_id = $1 AND id = $2
         RETURNING
           id, tenant_id, batch_number, product_id,
           production_date::text AS production_date,
           expiration_date::text AS expiration_date,
           quantity_produced::text, quantity_produced_raw,
           quantity_produced_canonical, quantity_produced_scale,
           quantity_produced_atomic::text, unit,
           production_location, quality_status, inspection_notes,
           lifecycle_state, revision::text, created_at, updated_at`,
        [safeTenantId, lockedBatch.id, computedStatus]
      );
      if (batchUpdateRes.rows.length !== 1) {
        throw new ConfirmedTransactionFailureError(
          `Failed to update batch quality status: expected exactly 1 updated row, got ${batchUpdateRes.rows.length}.`,
          false,
          undefined,
          { reconciliationRequired: false, canAutoRetry: false }
        );
      }
      const updatedBatch = mapBatchSqlRow(batchUpdateRes.rows[0]);
      assertPersistedBatchQuality(updatedBatch, lockedBatch, computedStatus);

      if (lockedBatch.qualityStatus !== computedStatus) {
        const batchAuditEvent = createAuditEvent({
          entityType: 'batch',
          entityId: lockedBatch.id,
          operationType: 'correct',
          actorLabel: input.actorLabel?.trim() || 'Local Operator (Unverified)',
          reason: `Computed batch quality status transitioned from "${lockedBatch.qualityStatus}" to "${computedStatus}" after inspection "${persistedInspection.id}"`,
          changes: [
            {
              field: 'qualityStatus',
              before: lockedBatch.qualityStatus,
              after: computedStatus,
            },
          ],
        });
        const persistedBatchAudit = await this.qualityRepo.appendAuditEventRecord(
          safeTenantId,
          batchAuditEvent,
          client
        );
        auditEvents.push(persistedBatchAudit);
      }

      return {
        inspection: persistedInspection,
        inspectionAudit,
        updatedBatch,
        computedBatchQualityStatus: computedStatus,
        batchEvaluation: evaluation,
        auditEvent: persistedInspectionAudit,
        auditEvents,
        releaseAuthority: createReleaseAuthorityAssessment(),
      };
    });
  }

  /**
   * Locks a tenant-scoped batch (`FOR UPDATE`), evaluates full quality evidence via
   * `evaluateBatchQualityStatus`, blocks unsupported approval requests (`passed` without
   * complete valid evidence & closed verified re-inspection chain), and updates batch
   * quality status + audit trail atomically.
   */
  async evaluateAndSyncBatchQuality(
    input: EvaluateBatchQualityInput
  ): Promise<EvaluateBatchQualityResult> {
    const safeTenantId = TraceabilityIdentifierSchema.parse(input.tenantId);
    const safeBatchId = TraceabilityIdentifierSchema.parse(input.batchId);
    const requestedStatus =
      input.requestedStatus !== undefined
        ? BatchQualityStatusSchema.parse(input.requestedStatus)
        : undefined;

    return this.withQualityTransaction(async (client) => {
      const batchRes = await client.query<BatchSqlRow>(
        `SELECT
           id, tenant_id, batch_number, product_id,
           production_date::text AS production_date,
           expiration_date::text AS expiration_date,
           quantity_produced::text, quantity_produced_raw,
           quantity_produced_canonical, quantity_produced_scale,
           quantity_produced_atomic::text, unit,
           production_location, quality_status, inspection_notes,
           lifecycle_state, revision::text, created_at, updated_at
         FROM batches
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [safeTenantId, safeBatchId]
      );
      if (batchRes.rows.length === 0) {
        throw new CrossTenantReferenceError(
          `Batch "${safeBatchId}" does not exist within tenant "${safeTenantId}".`
        );
      }
      const lockedBatch = mapBatchSqlRow(batchRes.rows[0]);
      if (lockedBatch.lifecycleState === 'archived') {
        throw new QualityStateProtectionError(
          'لا يمكن مزامنة حالة الجودة لدفعة مؤرشفة.',
          'Cannot synchronize quality for an archived batch.'
        );
      }
      const domainBatch = toDomainBatchForQuality(lockedBatch);

      const traceabilityRepo = new PostgresTraceabilityRepository(client);
      const domainProduct = await traceabilityRepo.getProductById(
        safeTenantId,
        lockedBatch.productId,
        client
      );
      if (!domainProduct) {
        throw new CrossTenantReferenceError(
          `Product "${lockedBatch.productId}" does not exist within tenant "${safeTenantId}".`
        );
      }
      if (domainProduct.lifecycleState === 'archived') {
        throw new QualityStateProtectionError(
          'لا يمكن مزامنة حالة الجودة لمنتج مؤرشف.',
          'Cannot synchronize quality for an archived product.'
        );
      }
      const standards = await this.qualityRepo.listStandards(safeTenantId, client);
      const inspections = await this.qualityRepo.listInspectionsForBatch(
        safeTenantId,
        safeBatchId,
        client
      );

      const dbSlice: Pick<
        FoodTraceDatabase,
        'products' | 'batches' | 'standards' | 'inspections'
      > = {
        products: [domainProduct],
        batches: [domainBatch],
        standards,
        inspections,
      };

      const { computedStatus, evaluation } = deriveBatchQualityStatusFromEvidence(
        domainBatch,
        dbSlice
      );

      if (requestedStatus === 'passed' && !evaluation.computedConsistency.canApprovePassed) {
        const firstIssue = evaluation.computedConsistency.issues[0];
        throw new QualityStateProtectionError(
          firstIssue?.messageAr ??
            'لا يمكن اعتماد حالة الدفعة كـ "مطابق" بدون أدلة فحص مكتملة ومتسقة.',
          firstIssue?.messageEn ??
            'Batch cannot transition to "passed" without complete valid inspection evidence.'
        );
      }

      const previousQualityStatus = lockedBatch.qualityStatus;
      let updatedBatch = lockedBatch;
      let persistedAudit: PersistedAuditEventRecord | null = null;

      if (previousQualityStatus !== computedStatus) {
        const updateRes = await client.query<BatchSqlRow>(
          `UPDATE batches
           SET quality_status = $3,
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $1 AND id = $2
           RETURNING
             id, tenant_id, batch_number, product_id,
             production_date::text AS production_date,
             expiration_date::text AS expiration_date,
             quantity_produced::text, quantity_produced_raw,
             quantity_produced_canonical, quantity_produced_scale,
             quantity_produced_atomic::text, unit,
             production_location, quality_status, inspection_notes,
             lifecycle_state, revision::text, created_at, updated_at`,
          [safeTenantId, safeBatchId, computedStatus]
        );
        if (updateRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to evaluate and sync batch quality status: expected exactly 1 updated row, got ${updateRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        updatedBatch = mapBatchSqlRow(updateRes.rows[0]);
        assertPersistedBatchQuality(updatedBatch, lockedBatch, computedStatus);

        const auditEvent = createAuditEvent({
          entityType: 'batch',
          entityId: safeBatchId,
          operationType: 'correct',
          actorLabel: input.actorLabel?.trim() || 'Local Operator (Unverified)',
          reason:
            input.reason?.trim() ||
            `Evaluated batch quality evidence: "${previousQualityStatus}" -> "${computedStatus}"`,
          changes: [
            {
              field: 'qualityStatus',
              before: previousQualityStatus,
              after: computedStatus,
            },
          ],
        });
        persistedAudit = await this.qualityRepo.appendAuditEventRecord(
          safeTenantId,
          auditEvent,
          client
        );
      }

      return {
        batch: updatedBatch,
        previousQualityStatus,
        computedQualityStatus: computedStatus,
        evaluation,
        auditEvent: persistedAudit,
        releaseAuthority: createReleaseAuthorityAssessment(),
      };
    });
  }

  async updateCorrectiveAction(
    input: UpdateCorrectiveActionInput
  ): Promise<UpdateCorrectiveActionResult> {
    const safeTenantId = TraceabilityIdentifierSchema.parse(input.tenantId);
    const safeInspectionId = TraceabilityIdentifierSchema.parse(input.inspectionId);
    const safeActionId = TraceabilityIdentifierSchema.parse(input.actionId);
    const validatedReason = requireReason(input.reason, 'تحديث الإجراء التصحيحي');
    const parsedPatch = CorrectiveActionPatchSchema.parse(input.patch);
    const cleanPatch = Object.fromEntries(
      Object.entries(parsedPatch).filter(([, value]) => value !== undefined)
    ) as Partial<CorrectiveAction>;

    return this.withQualityTransaction(async (client) => {
      const initialIns = await this.qualityRepo.getInspectionById(
        safeTenantId,
        safeInspectionId,
        client
      );
      if (!initialIns) {
        throw new CrossTenantReferenceError(
          `Inspection "${safeInspectionId}" does not exist within tenant "${safeTenantId}".`
        );
      }

      let lockedBatch: PersistedBatchRecord | null = null;
      let domainBatch: Batch | null = null;

      if (initialIns.batchId !== null) {
        const batchRes = await client.query<BatchSqlRow>(
          `SELECT
             id, tenant_id, batch_number, product_id,
             production_date::text AS production_date,
             expiration_date::text AS expiration_date,
             quantity_produced::text, quantity_produced_raw,
             quantity_produced_canonical, quantity_produced_scale,
             quantity_produced_atomic::text, unit,
             production_location, quality_status, inspection_notes,
             lifecycle_state, revision::text, created_at, updated_at
           FROM batches
           WHERE tenant_id = $1 AND id = $2
           FOR UPDATE`,
          [safeTenantId, initialIns.batchId]
        );
        if (batchRes.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Batch "${initialIns.batchId}" does not exist within tenant "${safeTenantId}".`
          );
        }
        lockedBatch = mapBatchSqlRow(batchRes.rows[0]);
        domainBatch = toDomainBatchForQuality(lockedBatch);
      }

      const traceabilityRepo = new PostgresTraceabilityRepository(client);
      if (initialIns.batchId === null) {
        await client.query('SELECT id FROM products WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
          safeTenantId,
          initialIns.productId,
        ]);
      }
      const domainProduct = await traceabilityRepo.getProductById(
        safeTenantId,
        initialIns.productId,
        client
      );
      if (!domainProduct) {
        throw new CrossTenantReferenceError(
          `Product "${initialIns.productId}" does not exist within tenant "${safeTenantId}".`
        );
      }

      const standards = await this.qualityRepo.listStandards(safeTenantId, client);
      const inspections =
        initialIns.batchId !== null
          ? await this.qualityRepo.listInspectionsForBatch(
              safeTenantId,
              initialIns.batchId,
              client
            )
          : await this.qualityRepo.listInspectionsForProduct(
              safeTenantId,
              initialIns.productId,
              client
            );

      const targetIns = inspections.find((i) => i.id === safeInspectionId);
      if (!targetIns) {
        throw new CrossTenantReferenceError(
          `Inspection "${safeInspectionId}" not found in inspections list.`
        );
      }
      if (!isActiveInspection(targetIns)) {
        throw new QualityStateProtectionError(
          `لا يمكن تحديث إجراء تصحيحي لفحص غير نشط (${targetIns.lifecycleState}).`,
          `Cannot update corrective action on non-active inspection "${safeInspectionId}" (lifecycleState="${targetIns.lifecycleState}").`
        );
      }

      const targetCA = targetIns.correctiveActions.find((ca) => ca.id === safeActionId);
      if (!targetCA) {
        throw new CrossTenantReferenceError(
          `Corrective action "${safeActionId}" not found in inspection "${safeInspectionId}".`
        );
      }

      const nowIso = new Date().toISOString();
      const mergedCA: CorrectiveAction = {
        ...targetCA,
        ...cleanPatch,
        id: targetCA.id,
      };
      if (mergedCA.status === 'closed' && !mergedCA.closedAt) {
        mergedCA.closedAt = nowIso;
      }

      CorrectiveActionSchema.parse(mergedCA);

      const dbSliceBefore: Pick<
        FoodTraceDatabase,
        'products' | 'batches' | 'standards' | 'inspections'
      > = {
        products: [domainProduct],
        batches: domainBatch ? [domainBatch] : [],
        standards,
        inspections,
      };
      const auditedInspections = inspections.map((ins) => ({
        inspection: ins,
        audit: auditInspectionIntegrity(ins, dbSliceBefore, { mode: 'inspect' }),
      }));

      const verifiedReinsId = mergedCA.verifiedReinspectionId?.trim() ?? '';
      if (verifiedReinsId) {
        if (verifiedReinsId === safeInspectionId) {
          throw new QualityStateProtectionError(
            `لا يمكن ربط الإجراء التصحيحي بنفس الفحص "${safeInspectionId}" كإعادة فحص موثقة.`,
            `Corrective action "${safeActionId}" cannot reference its own inspection "${safeInspectionId}" as verifiedReinspectionId.`
          );
        }

        const scopedReins = auditedInspections.find(
          (entry) =>
            entry.inspection.id === verifiedReinsId &&
            entry.inspection.productId === targetIns.productId &&
            entry.inspection.batchId === targetIns.batchId
        );
        if (!scopedReins) {
          const sameTenantOther = await this.qualityRepo.getInspectionById(
            safeTenantId,
            verifiedReinsId,
            client
          );
          if (!sameTenantOther) {
            throw new CrossTenantReferenceError(
              `Verified reinspection "${verifiedReinsId}" does not exist within tenant "${safeTenantId}".`
            );
          }
          throw new QualityStateProtectionError(
            `إعادة الفحص "${verifiedReinsId}" لا تنتمي لنفس المنتج أو الدفعة المرتبطة بالفحص الأصلي.`,
            `Verified reinspection "${verifiedReinsId}" does not match parent inspection "${safeInspectionId}" product/batch scope.`
          );
        }

        const reinsDay = parseDateOnlyToDayNumber(scopedReins.inspection.inspectionDate);
        const parentDay = parseDateOnlyToDayNumber(targetIns.inspectionDate);
        const reinsCreated = parseIsoTimestampWithTimezone(scopedReins.inspection.createdAt);
        const parentCreated = parseIsoTimestampWithTimezone(targetIns.createdAt);
        const isChronologicallyNewer =
          reinsDay !== null &&
          parentDay !== null &&
          reinsCreated.ok &&
          parentCreated.ok &&
          (reinsDay > parentDay ||
            (reinsDay === parentDay && reinsCreated.epochNs > parentCreated.epochNs));

        if (
          !isActiveInspection(scopedReins.inspection) ||
          scopedReins.inspection.overallStatus !== 'passed' ||
          !scopedReins.audit.computedConsistency.valid ||
          !scopedReins.audit.computedConsistency.canRecordPassed ||
          !isChronologicallyNewer
        ) {
          throw new QualityStateProtectionError(
            `إعادة الفحص المرجعية "${verifiedReinsId}" غير مؤهلة أو غير مكتملة أو أقدم من الفحص الأصلي.`,
            `Verified reinspection "${verifiedReinsId}" is not a valid active, passing, chronologically subsequent inspection.`
          );
        }
      }

      if (mergedCA.status === 'closed') {
        const check = hasDocumentedClosureEvidence(mergedCA, auditedInspections, targetIns, {
          allowRecordedReferenceOnly: true,
        });
        if (!check.ok) {
          throw new QualityStateProtectionError(
            `تعذر إغلاق الإجراء التصحيحي "${safeActionId}" (${check.reasonCode ?? 'INVALID_CLOSURE'}).`,
            `Cannot close corrective action "${safeActionId}" (${check.reasonCode ?? 'INVALID_CLOSURE'}).`
          );
        }
      }

      const proposedChanges = computeFieldChanges(targetCA, mergedCA, [
        ...CORRECTIVE_ACTION_PATCH_FIELDS,
      ]);
      const proposedInspection: QualityInspection = {
        ...targetIns,
        correctiveActions: targetIns.correctiveActions.map((ca) =>
          ca.id === safeActionId ? mergedCA : ca
        ),
        correctionHistory: [
          ...(targetIns.correctionHistory ?? []),
          createCorrectionRecord(
            validatedReason,
            proposedChanges,
            nowIso,
            `CorrectiveAction ${safeActionId}`
          ),
        ],
      };

      const proposedSchemaCheck = QualityInspectionSchema.safeParse(proposedInspection);
      if (!proposedSchemaCheck.success) {
        const schemaMsg =
          proposedSchemaCheck.error.issues[0]?.message ??
          'Proposed inspection after corrective action update failed schema validation.';
        throw new QualityInspectionDomainError(
          'PROPOSED_INSPECTION_INVALID',
          schemaMsg,
          schemaMsg
        );
      }

      const proposedDbSlice: Pick<
        FoodTraceDatabase,
        'products' | 'batches' | 'standards' | 'inspections'
      > = {
        products: [domainProduct],
        batches: domainBatch ? [domainBatch] : [],
        standards,
        inspections: inspections.map((ins) =>
          ins.id === safeInspectionId ? proposedInspection : ins
        ),
      };
      const proposedInspectionAudit = auditInspectionIntegrity(
        proposedInspection,
        proposedDbSlice,
        { mode: 'update', targetId: safeInspectionId }
      );
      const proposedErrorIssues = proposedInspectionAudit.computedConsistency.issues.filter(
        (i) => i.severity === 'error'
      );
      if (!proposedInspectionAudit.computedConsistency.valid || proposedErrorIssues.length > 0) {
        const primaryIssue = proposedErrorIssues[0];
        throw new QualityInspectionDomainError(
          primaryIssue?.code ?? 'PROPOSED_INSPECTION_INVALID',
          primaryIssue?.messageAr ?? 'فحص الجودة المقترح بعد تحديث الإجراء التصحيحي غير متسق.',
          primaryIssue?.messageEn ??
            'Proposed inspection state after corrective action update failed integrity validation.',
          proposedErrorIssues
        );
      }

      const persistedPatch: Partial<CorrectiveAction> =
        mergedCA.status === 'closed' && cleanPatch.closedAt === undefined
          ? { ...cleanPatch, closedAt: mergedCA.closedAt }
          : cleanPatch;

      const updateRes = await this.qualityRepo.updateCorrectiveAction(
        {
          tenantId: safeTenantId,
          inspectionId: safeInspectionId,
          actionId: safeActionId,
          patch: persistedPatch,
          correctionReason: validatedReason,
        },
        client
      );

      const auditEvents: PersistedAuditEventRecord[] = [];
      const caAuditEvent = createAuditEvent({
        entityType: 'corrective_action',
        entityId: `${safeInspectionId}:${safeActionId}`,
        operationType: 'ca_update',
        actorLabel: input.actorLabel?.trim() || 'Local Operator (Unverified)',
        reason: validatedReason,
        changes: updateRes.changes,
      });
      const persistedCAAudit = await this.qualityRepo.appendAuditEventRecord(
        safeTenantId,
        caAuditEvent,
        client
      );
      auditEvents.push(persistedCAAudit);

      let updatedBatch = lockedBatch;
      let computedStatus: BatchQualityStatus | null = null;
      let batchEvaluation: BatchQualityEvaluation | null = null;

      if (lockedBatch !== null && domainBatch !== null) {
        const updatedInspections = inspections.map((i) =>
          i.id === safeInspectionId ? updateRes.inspection : i
        );
        const updatedDbSlice: Pick<
          FoodTraceDatabase,
          'products' | 'batches' | 'standards' | 'inspections'
        > = {
          products: [domainProduct],
          batches: [domainBatch],
          standards,
          inspections: updatedInspections,
        };
        const derived = deriveBatchQualityStatusFromEvidence(domainBatch, updatedDbSlice);
        computedStatus = derived.computedStatus;
        batchEvaluation = derived.evaluation;

        if (lockedBatch.qualityStatus !== computedStatus) {
          const batchUpdateRes = await client.query<BatchSqlRow>(
            `UPDATE batches
             SET quality_status = $3,
                 revision = revision + 1,
                 updated_at = NOW()
             WHERE tenant_id = $1 AND id = $2
             RETURNING
               id, tenant_id, batch_number, product_id,
               production_date::text AS production_date,
               expiration_date::text AS expiration_date,
               quantity_produced::text, quantity_produced_raw,
               quantity_produced_canonical, quantity_produced_scale,
               quantity_produced_atomic::text, unit,
               production_location, quality_status, inspection_notes,
               lifecycle_state, revision::text, created_at, updated_at`,
            [safeTenantId, lockedBatch.id, computedStatus]
          );
          if (batchUpdateRes.rows.length !== 1) {
            throw new ConfirmedTransactionFailureError(
              `Failed to update batch quality status during corrective action sync: expected 1 updated row, got ${batchUpdateRes.rows.length}.`,
              false,
              undefined,
              { reconciliationRequired: false, canAutoRetry: false }
            );
          }
          updatedBatch = mapBatchSqlRow(batchUpdateRes.rows[0]);
          assertPersistedBatchQuality(updatedBatch, lockedBatch, computedStatus);

          const batchAuditEvent = createAuditEvent({
            entityType: 'batch',
            entityId: lockedBatch.id,
            operationType: 'correct',
            actorLabel: input.actorLabel?.trim() || 'Local Operator (Unverified)',
            reason: `Batch quality status recomputed after updating corrective action "${safeActionId}": "${lockedBatch.qualityStatus}" -> "${computedStatus}"`,
            changes: [
              { field: 'qualityStatus', before: lockedBatch.qualityStatus, after: computedStatus },
            ],
          });
          const persistedBatchAudit = await this.qualityRepo.appendAuditEventRecord(
            safeTenantId,
            batchAuditEvent,
            client
          );
          auditEvents.push(persistedBatchAudit);
        }
      }

      return {
        correctiveAction: updateRes.correctiveAction,
        inspection: updateRes.inspection,
        updatedBatch,
        computedBatchQualityStatus: computedStatus,
        batchEvaluation,
        auditEvent: persistedCAAudit,
        auditEvents,
        releaseAuthority: createReleaseAuthorityAssessment(),
      };
    });
  }
}
