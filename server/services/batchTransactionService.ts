import { z } from 'zod';
import { evidenceStrictlyPrecedesDispatchDay } from '../utils/chronology';
import { createAuditEvent } from '../../src/domain/auditTrail';
import {
  auditBatchIntegrity,
  summarizeBatchQuantities,
  type BatchIntegrityIssue,
  type BatchQuantitySummary,
} from '../../src/domain/batchIntegrity';
import {
  evaluateBatchQualityStatus,
  type BatchQualityEvaluation,
} from '../../src/domain/qualityIntegrity';
import {
  BatchUnitSchema,
  DateOnlySchema,
} from '../../src/domain/validation';
import type {
  Batch,
  BatchQualityStatus,
  BatchUnit,
  CorrectionChange,
  DistributionRecord,
  ExactDecimalQuantity,
  FoodTraceDatabase,
} from '../../src/types';
import type { PersistedAuditEventRecord } from '../repositories/qualityRepository';
import {
  classifyCommitAcknowledgment,
  classifyDatabaseError,
  executeVerifiedRollback,
  isUncertainCommitError,
  verifyBeginAcknowledgment,
  type DatabaseClientLike,
  type DatabaseConnection,
} from '../database/pool';
import {
  prepareQuantityForPostgres,
  reconstructAndVerifyPostgresQuantity,
} from './decimalValidationService';
import {
  toDateOnlyString,
  toOptionalDateOnlyString,
  toOptionalTimestamptzIsoString,
  toTimestamptzIsoString,
} from '../utils/postgresDate';

export const TraceabilityIdentifierSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export const DistributionModeSchema = z.enum([
  'operational',
  'historical_documentation',
]);
export type DistributionMode = z.infer<typeof DistributionModeSchema>;

export type DistributionQualityClearanceStatus =
  | 'verified_approved'
  | 'unapproved_historical_risk_review';

export const CreateDistributionInputSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  batchId: TraceabilityIdentifierSchema,
  destination: z.string().trim().min(1),
  unit: BatchUnitSchema,
  dispatchDate: DateOnlySchema,
  notes: z.string().nullable().optional(),
  distributionMode: DistributionModeSchema.default('operational'),
  actorLabel: z.string().trim().min(1).max(120).optional(),
});

export interface CreateDistributionInput {
  id: string;
  tenantId: string;
  batchId: string;
  destination: string;
  quantityDistributed: string | number;
  unit: BatchUnit;
  dispatchDate: string;
  notes?: string | null;
  distributionMode?: DistributionMode;
  actorLabel?: string;
}

export const CorrectDistributionInputSchema = z
  .object({
    tenantId: TraceabilityIdentifierSchema,
    batchId: TraceabilityIdentifierSchema,
    distributionId: TraceabilityIdentifierSchema,
    destination: z.string().trim().min(1).optional(),
    dispatchDate: DateOnlySchema.optional(),
    notes: z.string().nullable().optional(),
    correctionReason: z.string().trim().min(3),
    actorLabel: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export interface CorrectDistributionInput {
  tenantId: string;
  batchId: string;
  distributionId: string;
  destination?: string;
  dispatchDate?: string;
  notes?: string | null;
  correctionReason: string;
  actorLabel?: string;
}

export interface PersistedBatchRecord {
  id: string;
  tenantId: string;
  batchNumber: string;
  productId: string;
  productionDate: string;
  expirationDate: string | null;
  quantityProduced: number;
  quantityProducedExact: ExactDecimalQuantity;
  unit: BatchUnit;
  productionLocation: string;
  qualityStatus: BatchQualityStatus;
  inspectionNotes: string | null;
  lifecycleState: 'active' | 'archived';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedDistributionRecord {
  id: string;
  tenantId: string;
  batchId: string;
  destination: string;
  quantityDistributed: number;
  quantityDistributedExact: ExactDecimalQuantity;
  unit: BatchUnit;
  dispatchDate: string;
  notes: string | null;
  distributionMode: DistributionMode;
  qualityClearanceStatus: DistributionQualityClearanceStatus;
  approvalInspectionId: string | null;
  lifecycleState: 'active' | 'voided' | 'superseded';
  supersededByDistributionId: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  correctionReason: string | null;
  correctedAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface RecordDistributionResult {
  distribution: PersistedDistributionRecord;
  stockSummary: BatchQuantitySummary;
  auditEvent: PersistedAuditEventRecord;
}

export interface CorrectDistributionResult {
  distribution: PersistedDistributionRecord;
  stockSummary: BatchQuantitySummary;
  auditEvent: PersistedAuditEventRecord;
}

export interface SupersedeDistributionInput {
  tenantId: string;
  batchId: string;
  supersededDistributionId: string;
  replacement: Omit<CreateDistributionInput, 'tenantId' | 'batchId'>;
  correctionReason: string;
  actorLabel?: string;
}

export interface SupersedeDistributionResult {
  supersededDistributionId: string;
  replacementDistribution: PersistedDistributionRecord;
  stockSummary: BatchQuantitySummary;
  auditEvents: [PersistedAuditEventRecord, PersistedAuditEventRecord];
}

export class CrossTenantReferenceError extends Error {
  readonly code = 'CROSS_TENANT_REFERENCE_REJECTED';
  readonly outcomeStatus = 'confirmed_failure' as const;

  constructor(message: string) {
    super(message);
    this.name = 'CrossTenantReferenceError';
  }
}

export class BatchDistributionIntegrityError extends Error {
  readonly code: string;
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly messageAr: string;
  readonly messageEn: string;
  readonly issues: BatchIntegrityIssue[];

  constructor(
    code: string,
    messageAr: string,
    messageEn: string,
    issues: BatchIntegrityIssue[] = []
  ) {
    super(`${code}: ${messageEn}`);
    this.name = 'BatchDistributionIntegrityError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
    this.issues = issues;
  }
}

export class QualityStateProtectionError extends Error {
  readonly code = 'DIRECT_QUALITY_STATUS_NOT_ALLOWED';
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly messageAr: string;
  readonly messageEn: string;

  constructor(messageAr: string, messageEn: string) {
    super(`DIRECT_QUALITY_STATUS_NOT_ALLOWED: ${messageEn}`);
    this.name = 'QualityStateProtectionError';
    this.messageAr = messageAr;
    this.messageEn = messageEn;
  }
}

export class ConfirmedTransactionFailureError extends Error {
  readonly code = 'CONFIRMED_TRANSACTION_FAILURE';
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly rolledBack: boolean;
  readonly pgCode?: string;
  readonly rollbackError?: string;
  readonly reconciliationRequired: boolean;
  readonly canAutoRetry: boolean;
  readonly originalError?: unknown;

  constructor(
    message: string,
    rolledBack: boolean,
    pgCode?: string,
    options?: {
      rollbackError?: string;
      reconciliationRequired?: boolean;
      canAutoRetry?: boolean;
      originalError?: unknown;
    }
  ) {
    super(
      message,
      options?.originalError !== undefined ? { cause: options.originalError } : undefined
    );
    this.name = 'ConfirmedTransactionFailureError';
    this.rolledBack = rolledBack;
    this.pgCode = pgCode;
    this.rollbackError = options?.rollbackError;
    this.reconciliationRequired = options?.reconciliationRequired ?? !rolledBack;
    this.canAutoRetry = options?.canAutoRetry ?? (rolledBack && !this.reconciliationRequired);
    this.originalError = options?.originalError;
  }
}

export class UncertainCommitOutcomeError extends Error {
  readonly code = 'UNKNOWN_COMMIT_OUTCOME';
  readonly outcomeStatus = 'uncertain_commit_outcome' as const;
  readonly reconciliationRequired = true as const;
  readonly canAutoReplay = false as const;
  readonly originalError?: unknown;

  constructor(message: string, originalError?: unknown) {
    super(message, originalError !== undefined ? { cause: originalError } : undefined);
    this.name = 'UncertainCommitOutcomeError';
    this.originalError = originalError;
  }
}

/**
 * FT-045: All newly created batches must initialize as `pending_review`.
 * Callers cannot bypass quality verification by creating batches directly as `passed`
 * or other post-inspection statuses.
 */
export function assertBatchCreationQualityStatus(
  requestedStatus?: BatchQualityStatus
): 'pending_review' {
  if (requestedStatus === undefined || requestedStatus === 'pending_review') {
    return 'pending_review';
  }
  throw new QualityStateProtectionError(
    `لا يمكن إنشاء دفعة جديدة بحالة جودة "${requestedStatus}" مباشرة؛ يجب أن تبدأ الدفعات الجديدة بحالة "pending_review".`,
    `New batches must start with qualityStatus="pending_review"; direct creation with "${requestedStatus}" is forbidden.`
  );
}

/**
 * Integration hook for future quality approval transitions using the existing quality integrity engine.
 * Rejects unsupported transitions to `passed`.
 */
export function validateFutureQualityApprovalTransition(
  batch: Batch,
  targetStatus: BatchQualityStatus,
  db: Pick<FoodTraceDatabase, 'products' | 'batches' | 'standards' | 'inspections'>
): BatchQualityEvaluation {
  const candidateBatch: Batch = {
    ...batch,
    qualityStatus: targetStatus,
  };
  const evaluation = evaluateBatchQualityStatus(candidateBatch, db);
  if (
    targetStatus === 'passed' &&
    (!evaluation.computedConsistency.canApprovePassed ||
      evaluation.computedConsistency.issues.some((i) => i.severity === 'error'))
  ) {
    const firstIssue = evaluation.computedConsistency.issues[0];
    throw new QualityStateProtectionError(
      firstIssue?.messageAr ?? 'لا يمكن ترقية حالة جودة الدفعة إلى "مطابق" بدون فحص مكتمل.',
      firstIssue?.messageEn ?? 'Batch cannot transition to "passed" without valid quality inspection evidence.'
    );
  }
  return evaluation;
}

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
  unit: BatchUnit;
  production_location: string;
  quality_status: BatchQualityStatus;
  inspection_notes: string | null;
  lifecycle_state: 'active' | 'archived';
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DistributionSqlRow {
  id: string;
  tenant_id: string;
  batch_id: string;
  destination: string;
  quantity_distributed: string;
  quantity_distributed_raw: string;
  quantity_distributed_canonical: string;
  quantity_distributed_scale: number;
  quantity_distributed_atomic: string;
  unit: BatchUnit;
  dispatch_date: string | Date;
  notes: string | null;
  distribution_mode?: DistributionMode;
  quality_clearance_status?: DistributionQualityClearanceStatus;
  approval_inspection_id?: string | null;
  lifecycle_state: 'active' | 'voided' | 'superseded';
  superseded_by_distribution_id: string | null;
  voided_at?: Date | string | null;
  void_reason?: string | null;
  correction_reason?: string | null;
  corrected_at?: Date | string | null;
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export function mapBatchSqlRow(row: BatchSqlRow): PersistedBatchRecord {
  const verified = reconstructAndVerifyPostgresQuantity({
    numericColumnValue: row.quantity_produced,
    rawText: row.quantity_produced_raw,
    canonicalText: row.quantity_produced_canonical,
    decimalScale: Number(row.quantity_produced_scale),
    atomicValue: row.quantity_produced_atomic,
    unit: row.unit,
    role: 'produced',
  });

  return {
    id: row.id,
    tenantId: row.tenant_id,
    batchNumber: row.batch_number,
    productId: row.product_id,
    productionDate: toDateOnlyString(row.production_date, 'production_date'),
    expirationDate: toOptionalDateOnlyString(row.expiration_date, 'expiration_date'),
    quantityProduced: verified.numericProjection,
    quantityProducedExact: verified.contract,
    unit: row.unit,
    productionLocation: row.production_location,
    qualityStatus: row.quality_status,
    inspectionNotes: row.inspection_notes,
    lifecycleState: row.lifecycle_state,
    revision: Number(row.revision),
    createdAt: toTimestamptzIsoString(row.created_at, 'batches.created_at'),
    updatedAt: toTimestamptzIsoString(row.updated_at, 'batches.updated_at'),
  };
}

export function mapDistributionSqlRow(row: DistributionSqlRow): PersistedDistributionRecord {
  const verified = reconstructAndVerifyPostgresQuantity({
    numericColumnValue: row.quantity_distributed,
    rawText: row.quantity_distributed_raw,
    canonicalText: row.quantity_distributed_canonical,
    decimalScale: Number(row.quantity_distributed_scale),
    atomicValue: row.quantity_distributed_atomic,
    unit: row.unit,
    role: 'distribution',
  });

  const distributionMode =
    row.distribution_mode === undefined
      ? 'operational'
      : DistributionModeSchema.parse(row.distribution_mode);

  const qualityClearanceStatus: DistributionQualityClearanceStatus =
    row.quality_clearance_status === undefined
      ? 'unapproved_historical_risk_review'
      : row.quality_clearance_status === 'verified_approved' ||
          row.quality_clearance_status === 'unapproved_historical_risk_review'
        ? row.quality_clearance_status
        : (() => {
            throw new ConfirmedTransactionFailureError(
              `Invalid quality_clearance_status "${String(row.quality_clearance_status)}" on distribution "${row.id}".`,
              false
            );
          })();

  const approvalInspectionId = row.approval_inspection_id ?? null;
  if (qualityClearanceStatus === 'verified_approved' && !approvalInspectionId) {
    throw new ConfirmedTransactionFailureError(
      `Contradictory persisted distribution row "${row.id}": quality_clearance_status="verified_approved" requires non-null approval_inspection_id.`,
      false
    );
  }

  return {
    id: row.id,
    tenantId: row.tenant_id,
    batchId: row.batch_id,
    destination: row.destination,
    quantityDistributed: verified.numericProjection,
    quantityDistributedExact: verified.contract,
    unit: row.unit,
    dispatchDate: toDateOnlyString(row.dispatch_date, 'dispatch_date'),
    notes: row.notes,
    distributionMode,
    qualityClearanceStatus,
    approvalInspectionId,
    lifecycleState: row.lifecycle_state,
    supersededByDistributionId: row.superseded_by_distribution_id ?? null,
    voidedAt: toOptionalTimestamptzIsoString(row.voided_at ?? null, 'distributions.voided_at'),
    voidReason: row.void_reason ?? null,
    correctionReason: row.correction_reason ?? null,
    correctedAt: toOptionalTimestamptzIsoString(
      row.corrected_at ?? null,
      'distributions.corrected_at'
    ),
    revision: Number(row.revision),
    createdAt: toTimestamptzIsoString(row.created_at, 'distributions.created_at'),
    updatedAt: toTimestamptzIsoString(row.updated_at, 'distributions.updated_at'),
  };
}

function toDomainBatch(
  batch: PersistedBatchRecord,
  activeDistributions: PersistedDistributionRecord[]
): Batch {
  const distributionRecords: DistributionRecord[] = activeDistributions.map((d) => ({
    id: d.id,
    destination: d.destination,
    quantityDistributed: d.quantityDistributed,
    quantityDistributedExact: d.quantityDistributedExact,
    unit: d.unit,
    dispatchDate: d.dispatchDate,
    notes: d.notes ?? undefined,
    lifecycleState: d.lifecycleState,
    supersededByDistributionId: d.supersededByDistributionId,
  }));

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
    distributionRecords,
    lifecycleState: batch.lifecycleState,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
  };
}

function isConfirmedDomainError(err: unknown): boolean {
  return (
    err instanceof CrossTenantReferenceError ||
    err instanceof BatchDistributionIntegrityError ||
    err instanceof QualityStateProtectionError ||
    err instanceof z.ZodError ||
    (err instanceof Error &&
      (err.name === 'ExactQuantityValidationError' || err.name === 'DateIntegrityError'))
  );
}

export interface LockedBatchTransactionContext {
  client: DatabaseClientLike;
  lockedBatch: PersistedBatchRecord;
  activeDistributions: PersistedDistributionRecord[];
  domainBatch: Batch;
}

/**
 * Transactional batch application service (Phase G3-B.1).
 * Enforces row-level tenant-scoped parent locking (`SELECT ... FOR UPDATE`),
 * BigInt exact-quantity validation via src/domain/batchIntegrity.ts,
 * date-only preservation, and strict separation of confirmed failures vs
 * uncertain commit outcomes (never auto-replaying uncertain commits).
 */
export class BatchTransactionService {
  private readonly db: DatabaseConnection;

  constructor(db: DatabaseConnection) {
    this.db = db;
  }

  /**
   * Shared locking protocol required for all operations affecting batch quantities.
   */
  async withLockedTenantBatch<T>(
    tenantId: string,
    batchId: string,
    work: (ctx: LockedBatchTransactionContext) => Promise<T>
  ): Promise<T> {
    const safeTenantId = TraceabilityIdentifierSchema.parse(tenantId);
    const safeBatchId = TraceabilityIdentifierSchema.parse(batchId);

    const client = await this.db.connectClient();
    let destroyClientOnRelease = false;
    let begun = false;
    let commitAttempted = false;

    try {
      try {
        const beginRes = await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        const beginCheck = verifyBeginAcknowledgment(beginRes);
        if (!beginCheck.ok) {
          destroyClientOnRelease = true;
          throw new ConfirmedTransactionFailureError(
            `Failed to acknowledge BEGIN ISOLATION LEVEL READ COMMITTED: expected command tag "BEGIN" but received "${beginCheck.tag || '(missing)'}".`,
            false,
            beginCheck.isRollbackTag ? '40000' : undefined,
            {
              reconciliationRequired: false,
              canAutoRetry: false,
              originalError: beginRes,
            }
          );
        }
        begun = true;
      } catch (beginErr) {
        destroyClientOnRelease = true;
        if (beginErr instanceof ConfirmedTransactionFailureError) {
          throw beginErr;
        }
        // FT-054: Failed BEGIN acknowledgment never claims ROLLBACK succeeded and destroys the session.
        const classified = classifyDatabaseError(beginErr);
        const uncertain = isUncertainCommitError(beginErr);
        throw new ConfirmedTransactionFailureError(
          `Failed to acknowledge BEGIN ISOLATION LEVEL READ COMMITTED (${classified.pgCode ?? classified.category}): ${classified.message}`,
          false,
          classified.pgCode,
          {
            reconciliationRequired: uncertain,
            canAutoRetry: !uncertain,
            originalError: beginErr,
          }
        );
      }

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

      const distRes = await client.query<DistributionSqlRow>(
        `SELECT
           id, tenant_id, batch_id, destination,
           quantity_distributed::text, quantity_distributed_raw,
           quantity_distributed_canonical, quantity_distributed_scale,
           quantity_distributed_atomic::text, unit,
           dispatch_date::text AS dispatch_date,
           notes, distribution_mode, quality_clearance_status, approval_inspection_id,
           lifecycle_state, superseded_by_distribution_id,
           voided_at, void_reason, correction_reason, corrected_at,
           revision::text, created_at, updated_at
         FROM distributions
         WHERE tenant_id = $1 AND batch_id = $2 AND lifecycle_state = 'active'
         ORDER BY created_at ASC, id ASC`,
        [safeTenantId, safeBatchId]
      );

      const activeDistributions = distRes.rows.map((row) => mapDistributionSqlRow(row));
      const domainBatch = toDomainBatch(lockedBatch, activeDistributions);

      const result = await work({
        client,
        lockedBatch,
        activeDistributions,
        domainBatch,
      });

      // Only commit after all domain validations and writes succeed.
      commitAttempted = true;
      let commitRes;
      try {
        commitRes = await client.query('COMMIT');
      } catch (commitErr) {
        if (isUncertainCommitError(commitErr)) {
          destroyClientOnRelease = true;
          throw new UncertainCommitOutcomeError(
            'Database connection or commit acknowledgment was lost during COMMIT. The write outcome is uncertain; reconcile state before retrying and do not automatically replay.',
            commitErr
          );
        }

        // FT-054, FT-057 & FT-080: Confirmed PostgreSQL abort during COMMIT -> explicitly verify ROLLBACK tag;
        // destroy connection, require reconciliation, disable auto-retry, and preserve original error if ROLLBACK is unconfirmed or fails.
        const rb = await executeVerifiedRollback(client);
        const rollbackSucceeded = rb.rolledBack;
        let rollbackErrorMsg: string | undefined;
        if (!rb.rolledBack) {
          destroyClientOnRelease = true;
          rollbackErrorMsg = rb.errorMessage;
        }

        const classified = classifyDatabaseError(commitErr);
        if (classified.pgCode === '23503' && rollbackSucceeded) {
          throw new CrossTenantReferenceError(
            `Database rejected commit due to cross-tenant or missing reference (${safeBatchId}).`
          );
        }
        throw new ConfirmedTransactionFailureError(
          rollbackSucceeded
            ? `Transaction aborted during COMMIT (${classified.pgCode ?? classified.category}): ${classified.message}`
            : `Transaction aborted during COMMIT (${classified.pgCode ?? classified.category}) and ROLLBACK FAILED: ${classified.message}`,
          rollbackSucceeded,
          classified.pgCode,
          {
            rollbackError: rollbackErrorMsg,
            reconciliationRequired: !rollbackSucceeded,
            canAutoRetry: rollbackSucceeded,
            originalError: commitErr,
          }
        );
      }

      const commitCheck = classifyCommitAcknowledgment(commitRes);
      if (commitCheck.status === 'confirmed_commit') {
        return result;
      }

      if (commitCheck.status === 'confirmed_rollback') {
        throw new ConfirmedTransactionFailureError(
          'Transaction did not persist: PostgreSQL returned command tag "ROLLBACK" for COMMIT.',
          true,
          '40000',
          {
            reconciliationRequired: false,
            canAutoRetry: false,
            originalError: commitRes,
          }
        );
      }

      destroyClientOnRelease = true;
      throw new UncertainCommitOutcomeError(
        `Database COMMIT returned an unconfirmed or malformed command tag ("${commitCheck.tag || '(missing)'}"). The write outcome is uncertain; reconcile state before retrying and do not automatically replay.`,
        commitRes
      );
    } catch (err) {
      if (!begun || commitAttempted) {
        throw err;
      }

      let rolledBack = false;
      let rollbackErrorMsg: string | undefined;
      if (begun) {
        const rb = await executeVerifiedRollback(client);
        rolledBack = rb.rolledBack;
        if (!rb.rolledBack) {
          destroyClientOnRelease = true;
          rollbackErrorMsg = rb.errorMessage;
        }
      }

      // FT-057: Never mask a failed ROLLBACK behind a clean domain error; preserve original error & require reconciliation.
      if (begun && !rolledBack) {
        const classified = classifyDatabaseError(err);
        const origMsg = err instanceof Error ? err.message : classified.message;
        throw new ConfirmedTransactionFailureError(
          `${origMsg} (ROLLBACK FAILED; manual reconciliation required)`,
          false,
          classified.pgCode,
          {
            rollbackError: rollbackErrorMsg,
            reconciliationRequired: true,
            canAutoRetry: false,
            originalError: err,
          }
        );
      }

      if (isConfirmedDomainError(err)) {
        throw err;
      }

      const classified = classifyDatabaseError(err);
      if (classified.pgCode === '23503' && rolledBack) {
        throw new CrossTenantReferenceError(
          `Database rejected operation due to missing or cross-tenant batch reference (${safeBatchId}).`
        );
      }
      if (classified.pgCode === '23505' && rolledBack) {
        throw new BatchDistributionIntegrityError(
          'DUPLICATE_DISTRIBUTION_ID',
          'معرف سجل التوزيع مستخدم مسبقًا داخل هذه المنشأة.',
          'Distribution record ID already exists within this tenant.'
        );
      }
      throw new ConfirmedTransactionFailureError(
        rolledBack
          ? classified.message
          : `${classified.message}${begun ? ' (ROLLBACK FAILED)' : ''}`,
        rolledBack,
        classified.pgCode,
        {
          rollbackError: rollbackErrorMsg,
          reconciliationRequired: !rolledBack,
          canAutoRetry: rolledBack,
          originalError: err,
        }
      );
    } finally {
      client.release(destroyClientOnRelease);
    }
  }

  /**
   * FT-104: Evaluates finished-product batch quality evidence under the parent batch row lock.
   * - Operational distributions strictly require verified finished-product `passed` approval with
   *   complete inspection evidence and zero unresolved corrective actions or failures.
   * - Historical documentation distributions record verified approval if present, or explicitly
   *   preserve `unapproved_historical_risk_review` with `approvalInspectionId: null`.
   */
  private async resolveDistributionQualityClearance(params: {
    client: DatabaseClientLike;
    tenantId: string;
    lockedBatch: PersistedBatchRecord;
    domainBatch: Batch;
    distributionMode: DistributionMode;
    dispatchDate: string;
  }): Promise<{
    qualityClearanceStatus: DistributionQualityClearanceStatus;
    approvalInspectionId: string | null;
    evaluation: BatchQualityEvaluation;
    qualityRepo: InstanceType<typeof import('../repositories/qualityRepository').PostgresQualityRepository>;
  }> {
    const [{ PostgresTraceabilityRepository }, { PostgresQualityRepository }] =
      await Promise.all([
        import('../repositories/traceabilityRepository'),
        import('../repositories/qualityRepository'),
      ]);

    const traceRepo = new PostgresTraceabilityRepository(this.db);
    const qualityRepo = new PostgresQualityRepository(this.db);

    const product = await traceRepo.getProductById(
      params.tenantId,
      params.lockedBatch.productId,
      params.client
    );
    const standards = await qualityRepo.listStandards(params.tenantId, params.client);
    const inspections = await qualityRepo.listInspectionsForBatch(
      params.tenantId,
      params.lockedBatch.id,
      params.client
    );

    const dbSlice: Pick<FoodTraceDatabase, 'products' | 'batches' | 'standards' | 'inspections'> = {
      products: product ? [product] : [],
      batches: [params.domainBatch],
      standards,
      inspections,
    };

    const evaluation = evaluateBatchQualityStatus(
      {
        ...params.domainBatch,
        qualityStatus: 'passed',
      },
      dbSlice
    );
    const blockingError = evaluation.computedConsistency.issues.find(
      (issue) => issue.severity === 'error'
    );
    const approvalInspectionId = evaluation.evidenceCompleteness.latestInspectionId;
    const latestAudit = evaluation.evidenceCompleteness.latestInspectionAudit;
    const latestInspectionRecord = approvalInspectionId
      ? inspections.find((inspection) => inspection.id === approvalInspectionId) ?? null
      : null;

    const hasVerifiedPassedEvidence =
      params.lockedBatch.qualityStatus === 'passed' &&
      evaluation.computedConsistency.canApprovePassed &&
      !blockingError &&
      approvalInspectionId !== null &&
      latestInspectionRecord !== null &&
      latestInspectionRecord.lifecycleState === 'active' &&
      latestInspectionRecord.overallStatus === 'passed' &&
      latestAudit !== null &&
      latestAudit.computedConsistency.canRecordPassed;

    // FT-107: DATE-only dispatches use an explicit UTC calendar policy. A same-day
    // recording cannot establish event ordering. Caller-supplied createdAt is NOT
    // sufficient: updatedAt and the batch quality write are database-recorded bounds.
    // Require the current complete evidence set to predate the entire dispatch day.
    const relevantStandardIds = new Set([
      ...inspections.map((inspection) => inspection.standardReferenceId),
      product?.qualityReferenceId,
    ]);
    const evidenceTimes = [
      params.lockedBatch.updatedAt,
      ...(product ? [product.updatedAt] : []),
      ...standards.filter((standard) => relevantStandardIds.has(standard.id))
        .map((standard) => standard.updatedAt),
      ...inspections.flatMap((inspection) => [
        inspection.createdAt, inspection.updatedAt,
        ...(inspection.correctedAt ? [inspection.correctedAt] : []),
        ...(inspection.voidedAt ? [inspection.voidedAt] : []),
        ...inspection.correctiveActions.flatMap((action) => [
          action.createdAt, action.updatedAt,
          ...(action.closedAt ? [action.closedAt] : []),
          ...(action.correctedAt ? [action.correctedAt] : []),
        ]),
      ]),
    ];
    const approvalPrecedesDispatch = evidenceStrictlyPrecedesDispatchDay(
      params.dispatchDate,
      evidenceTimes,
      inspections.map((inspection) => inspection.inspectionDate)
    );

    if (params.distributionMode === 'operational') {
      if (!hasVerifiedPassedEvidence || !approvalInspectionId) {
        if (params.lockedBatch.qualityStatus === 'passed') {
          throw new BatchDistributionIntegrityError(
            'CONTRADICTORY_QUALITY_APPROVAL_EVIDENCE',
            blockingError?.messageAr ??
              `حالة جودة الدفعة "${params.lockedBatch.batchNumber}" مسجلة كـ "مطابق" بدون فحص جودة نشط مكتمل وخالٍ من الإجراءات التصحيحية المفتوحة.`,
            blockingError?.messageEn ??
              `Batch "${params.lockedBatch.batchNumber}" carries qualityStatus="passed" without valid verified finished-product inspection approval evidence.`
          );
        }

        throw new BatchDistributionIntegrityError(
          'UNAPPROVED_OPERATIONAL_DISTRIBUTION_REJECTED',
          `التوزيع التشغيلي مرفوض لأن الدفعة "${params.lockedBatch.batchNumber}" لم تُعتمد جودتها بعد (الحالة الحالية: ${params.lockedBatch.qualityStatus}).`,
          `Operational distribution requires verified finished-product quality approval ("passed"); batch "${params.lockedBatch.batchNumber}" is currently "${params.lockedBatch.qualityStatus}".`
        );
      }

      if (!approvalPrecedesDispatch) {
        throw new BatchDistributionIntegrityError(
          'DISPATCH_APPROVAL_CHRONOLOGY_REQUIRES_REVIEW',
          'لا يمكن إثبات أن جميع أدلة الاعتماد سُجلت قبل يوم التوزيع؛ يلزم إجراء مراجعة.',
          'Cannot prove complete recorded approval preceded the dispatch day (UTC); explicit review is required.'
        );
      }

      return {
        qualityClearanceStatus: 'verified_approved',
        approvalInspectionId,
        evaluation,
        qualityRepo,
      };
    }

    if (hasVerifiedPassedEvidence && approvalInspectionId && approvalPrecedesDispatch) {
      return {
        qualityClearanceStatus: 'verified_approved',
        approvalInspectionId,
        evaluation,
        qualityRepo,
      };
    }

    return {
      qualityClearanceStatus: 'unapproved_historical_risk_review',
      approvalInspectionId: null,
      evaluation,
      qualityRepo,
    };
  }

  /**
   * FT-044 / FT-104 / FT-105: Transactional distribution recording.
   * Locks parent batch, enforces finished-product quality clearance for operational dispatches,
   * validates exact BigInt quantities and calendar dates, inserts distribution, and appends
   * an atomic `local_unverified` audit event in one verified transaction.
   */
  async recordDistribution(input: CreateDistributionInput): Promise<RecordDistributionResult> {
    const parsed = CreateDistributionInputSchema.parse(input);
    const validatedQty = prepareQuantityForPostgres(
      input.quantityDistributed,
      parsed.unit,
      'distribution'
    );

    return this.withLockedTenantBatch(
      parsed.tenantId,
      parsed.batchId,
      async ({ client, lockedBatch, domainBatch }) => {
        if (lockedBatch.lifecycleState === 'archived') {
          throw new BatchDistributionIntegrityError(
            'ARCHIVED_BATCH_DISTRIBUTION_REJECTED',
            `الدفعة "${lockedBatch.batchNumber}" مؤرشفة ولا يمكن تسجيل توزيعات جديدة منها.`,
            `Batch "${lockedBatch.batchNumber}" is archived and cannot accept new distributions.`
          );
        }

        // Check existing historical records (including voided/superseded) so IDs are never overwritten or deleted.
        const existingIdCheck = await client.query<{ id: string }>(
          'SELECT id FROM distributions WHERE tenant_id = $1 AND id = $2',
          [parsed.tenantId, parsed.id]
        );
        if (existingIdCheck.rows.length > 0) {
          throw new BatchDistributionIntegrityError(
            'DUPLICATE_DISTRIBUTION_ID',
            `معرف سجل التوزيع "${parsed.id}" موجود مسبقًا ولا يمكن استبدال السجل التاريخي.`,
            `Distribution ID "${parsed.id}" already exists; historical distribution records are preserved.`
          );
        }

        const candidateDist: DistributionRecord = {
          id: parsed.id,
          destination: parsed.destination,
          quantityDistributed: validatedQty.numericProjection,
          quantityDistributedExact: validatedQty.contract,
          unit: parsed.unit,
          dispatchDate: parsed.dispatchDate,
          notes: parsed.notes ?? undefined,
          lifecycleState: 'active',
        };

        const candidateBatch: Batch = {
          ...domainBatch,
          distributionRecords: [...domainBatch.distributionRecords, candidateDist],
        };

        const issues = auditBatchIntegrity(candidateBatch);
        const stockSummary = summarizeBatchQuantities(candidateBatch);

        if (issues.length > 0 || !stockSummary.valid) {
          const primary = issues[0];
          throw new BatchDistributionIntegrityError(
            primary?.code ?? 'EXCEEDS_PRODUCED_QUANTITY',
            primary?.messageAr ?? 'فشل التحقق من سلامة كمية التوزيع للدفعة.',
            primary?.messageEn ?? 'Batch distribution integrity validation failed.',
            issues
          );
        }

        const clearance = await this.resolveDistributionQualityClearance({
          client,
          tenantId: parsed.tenantId,
          lockedBatch,
          domainBatch,
          distributionMode: parsed.distributionMode,
          dispatchDate: parsed.dispatchDate,
        });

        const insertRes = await client.query<DistributionSqlRow>(
          `INSERT INTO distributions (
             id, tenant_id, batch_id, destination,
             quantity_distributed, quantity_distributed_raw,
             quantity_distributed_canonical, quantity_distributed_scale,
             quantity_distributed_atomic, unit, dispatch_date, notes,
             distribution_mode, quality_clearance_status, approval_inspection_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           RETURNING
             id, tenant_id, batch_id, destination,
             quantity_distributed::text, quantity_distributed_raw,
             quantity_distributed_canonical, quantity_distributed_scale,
             quantity_distributed_atomic::text, unit,
             dispatch_date::text AS dispatch_date,
             notes, distribution_mode, quality_clearance_status, approval_inspection_id,
             lifecycle_state, superseded_by_distribution_id,
             voided_at, void_reason, correction_reason, corrected_at,
             revision::text, created_at, updated_at`,
          [
            parsed.id,
            parsed.tenantId,
            parsed.batchId,
            parsed.destination,
            validatedQty.contract.canonicalText,
            validatedQty.contract.raw,
            validatedQty.contract.canonicalText,
            validatedQty.contract.decimalScale,
            validatedQty.contract.atomicValue,
            parsed.unit,
            parsed.dispatchDate,
            parsed.notes ?? null,
            parsed.distributionMode,
            clearance.qualityClearanceStatus,
            clearance.approvalInspectionId,
          ]
        );

        const persisted = mapDistributionSqlRow(insertRes.rows[0]);
        const auditEvent = await clearance.qualityRepo.appendAuditEventRecord(
          parsed.tenantId,
          createAuditEvent({
            entityType: 'distribution',
            entityId: persisted.id,
            operationType: 'create',
            actorLabel: parsed.actorLabel,
            reason:
              parsed.distributionMode === 'historical_documentation'
                ? `Documented historical distribution (${clearance.qualityClearanceStatus})`
                : `Recorded operational distribution (${clearance.qualityClearanceStatus})`,
            changes: [
              { field: 'batchId', before: null, after: persisted.batchId },
              { field: 'destination', before: null, after: persisted.destination },
              {
                field: 'quantityDistributed',
                before: null,
                after: persisted.quantityDistributedExact.canonicalText,
              },
              { field: 'unit', before: null, after: persisted.unit },
              { field: 'dispatchDate', before: null, after: persisted.dispatchDate },
              { field: 'distributionMode', before: null, after: persisted.distributionMode },
              {
                field: 'qualityClearanceStatus',
                before: null,
                after: persisted.qualityClearanceStatus,
              },
              {
                field: 'approvalInspectionId',
                before: null,
                after: persisted.approvalInspectionId,
              },
            ],
          }),
          client
        );

        return {
          distribution: persisted,
          stockSummary,
          auditEvent,
        };
      }
    );
  }

  /**
   * FT-104 / FT-105: Corrects non-quantity metadata on an active distribution record under the
   * parent batch row lock and records an atomic `correct` audit event with explicit field diffs.
   * Quantity changes require `supersedeDistribution` to preserve immutable quantity history.
   */
  async correctDistribution(
    input: CorrectDistributionInput
  ): Promise<CorrectDistributionResult> {
    const parsed = CorrectDistributionInputSchema.parse(input);

    return this.withLockedTenantBatch(
      parsed.tenantId,
      parsed.batchId,
      async ({ client, lockedBatch, activeDistributions, domainBatch }) => {
        if (lockedBatch.lifecycleState === 'archived') {
          throw new BatchDistributionIntegrityError(
            'ARCHIVED_BATCH_DISTRIBUTION_REJECTED',
            `الدفعة "${lockedBatch.batchNumber}" مؤرشفة ولا يمكن تعديل توزيعاتها.`,
            `Batch "${lockedBatch.batchNumber}" is archived and cannot modify distributions.`
          );
        }

        const targetActive = activeDistributions.find((d) => d.id === parsed.distributionId);
        if (!targetActive) {
          throw new BatchDistributionIntegrityError(
            'DISTRIBUTION_NOT_ACTIVE',
            `سجل التوزيع "${parsed.distributionId}" غير موجود أو غير نشط في هذه الدفعة.`,
            `Active distribution "${parsed.distributionId}" was not found for batch "${parsed.batchId}".`
          );
        }

        const nextDestination = parsed.destination ?? targetActive.destination;
        const nextDispatchDate = parsed.dispatchDate ?? targetActive.dispatchDate;
        const nextNotes = parsed.notes !== undefined ? parsed.notes : targetActive.notes;

        const changes: CorrectionChange[] = [];
        if (nextDestination !== targetActive.destination) {
          changes.push({
            field: 'destination',
            before: targetActive.destination,
            after: nextDestination,
          });
        }
        if (nextDispatchDate !== targetActive.dispatchDate) {
          changes.push({
            field: 'dispatchDate',
            before: targetActive.dispatchDate,
            after: nextDispatchDate,
          });
        }
        if (nextNotes !== targetActive.notes) {
          changes.push({
            field: 'notes',
            before: targetActive.notes,
            after: nextNotes,
          });
        }

        if (changes.length === 0) {
          throw new BatchDistributionIntegrityError(
            'NO_CORRECTION_CHANGES',
            'لم يتم تقديم أي تغييرات فعلية لتصحيح سجل التوزيع.',
            'Distribution correction requires at least one modified field (destination, dispatchDate, or notes).'
          );
        }

        const candidateBatch: Batch = {
          ...domainBatch,
          distributionRecords: domainBatch.distributionRecords.map((d) =>
            d.id === targetActive.id
              ? {
                  ...d,
                  destination: nextDestination,
                  dispatchDate: nextDispatchDate,
                  notes: nextNotes ?? undefined,
                }
              : d
          ),
        };

        const issues = auditBatchIntegrity(candidateBatch);
        const stockSummary = summarizeBatchQuantities(candidateBatch);
        if (issues.length > 0 || !stockSummary.valid) {
          const primary = issues[0];
          throw new BatchDistributionIntegrityError(
            primary?.code ?? 'BATCH_DISTRIBUTION_INTEGRITY_ERROR',
            primary?.messageAr ?? 'فشل التحقق من سلامة تصحيح سجل التوزيع.',
            primary?.messageEn ?? 'Distribution correction integrity validation failed.',
            issues
          );
        }

        const clearance = await this.resolveDistributionQualityClearance({
          client,
          tenantId: parsed.tenantId,
          lockedBatch,
          domainBatch,
          distributionMode: targetActive.distributionMode,
          dispatchDate: nextDispatchDate,
        });

        const updateRes = await client.query<DistributionSqlRow>(
          `UPDATE distributions
           SET destination = $3,
               dispatch_date = $4,
               notes = $5,
               quality_clearance_status = $6,
               approval_inspection_id = $7,
               correction_reason = $8,
               corrected_at = NOW(),
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $1 AND batch_id = $2 AND id = $9 AND lifecycle_state = 'active'
           RETURNING
             id, tenant_id, batch_id, destination,
             quantity_distributed::text, quantity_distributed_raw,
             quantity_distributed_canonical, quantity_distributed_scale,
             quantity_distributed_atomic::text, unit,
             dispatch_date::text AS dispatch_date,
             notes, distribution_mode, quality_clearance_status, approval_inspection_id,
             lifecycle_state, superseded_by_distribution_id,
             voided_at, void_reason, correction_reason, corrected_at,
             revision::text, created_at, updated_at`,
          [
            parsed.tenantId,
            parsed.batchId,
            nextDestination,
            nextDispatchDate,
            nextNotes ?? null,
            clearance.qualityClearanceStatus,
            clearance.approvalInspectionId,
            parsed.correctionReason,
            parsed.distributionId,
          ]
        );

        if (updateRes.rows.length !== 1) {
          throw new BatchDistributionIntegrityError(
            'DISTRIBUTION_NOT_ACTIVE',
            `تعذر تحديث سجل التوزيع "${parsed.distributionId}" لعدم نشاطه.`,
            `Failed to update active distribution "${parsed.distributionId}".`
          );
        }

        const updated = mapDistributionSqlRow(updateRes.rows[0]);
        const auditEvent = await clearance.qualityRepo.appendAuditEventRecord(
          parsed.tenantId,
          createAuditEvent({
            entityType: 'distribution',
            entityId: updated.id,
            operationType: 'correct',
            actorLabel: parsed.actorLabel,
            reason: parsed.correctionReason,
            changes,
          }),
          client
        );

        return {
          distribution: updated,
          stockSummary,
          auditEvent,
        };
      }
    );
  }

  /**
   * FT-044 / FT-104 / FT-105: Supersedes an active distribution with a replacement record
   * under the same batch row lock, preserving the original historical distribution row intact
   * (`lifecycle_state = 'superseded'`) and writing atomic audit events for both records.
   */
  async supersedeDistribution(
    input: SupersedeDistributionInput
  ): Promise<SupersedeDistributionResult> {
    const safeTenantId = TraceabilityIdentifierSchema.parse(input.tenantId);
    const safeBatchId = TraceabilityIdentifierSchema.parse(input.batchId);
    const safeOldId = TraceabilityIdentifierSchema.parse(input.supersededDistributionId);
    const reason = z.string().trim().min(3).parse(input.correctionReason);
    const actorLabel =
      input.actorLabel !== undefined
        ? z.string().trim().min(1).max(120).parse(input.actorLabel)
        : input.replacement.actorLabel;

    const parsedReplacement = CreateDistributionInputSchema.parse({
      ...input.replacement,
      tenantId: safeTenantId,
      batchId: safeBatchId,
    });
    const validatedQty = prepareQuantityForPostgres(
      input.replacement.quantityDistributed,
      parsedReplacement.unit,
      'distribution'
    );

    return this.withLockedTenantBatch(
      safeTenantId,
      safeBatchId,
      async ({ client, lockedBatch, activeDistributions, domainBatch }) => {
        if (lockedBatch.lifecycleState === 'archived') {
          throw new BatchDistributionIntegrityError(
            'ARCHIVED_BATCH_DISTRIBUTION_REJECTED',
            `الدفعة "${lockedBatch.batchNumber}" مؤرشفة ولا يمكن تعديل توزيعاتها.`,
            `Batch "${lockedBatch.batchNumber}" is archived and cannot modify distributions.`
          );
        }

        const targetActive = activeDistributions.find((d) => d.id === safeOldId);
        if (!targetActive) {
          throw new BatchDistributionIntegrityError(
            'SUPERSEDED_DISTRIBUTION_NOT_ACTIVE',
            `سجل التوزيع "${safeOldId}" غير موجود أو غير نشط في هذه الدفعة.`,
            `Active distribution "${safeOldId}" was not found for batch "${safeBatchId}".`
          );
        }

        const existingIdCheck = await client.query<{ id: string }>(
          'SELECT id FROM distributions WHERE tenant_id = $1 AND id = $2',
          [safeTenantId, parsedReplacement.id]
        );
        if (existingIdCheck.rows.length > 0) {
          throw new BatchDistributionIntegrityError(
            'DUPLICATE_DISTRIBUTION_ID',
            `معرف سجل التوزيع البديل "${parsedReplacement.id}" مستخدم مسبقًا.`,
            `Replacement distribution ID "${parsedReplacement.id}" already exists.`
          );
        }

        const candidateDist: DistributionRecord = {
          id: parsedReplacement.id,
          destination: parsedReplacement.destination,
          quantityDistributed: validatedQty.numericProjection,
          quantityDistributedExact: validatedQty.contract,
          unit: parsedReplacement.unit,
          dispatchDate: parsedReplacement.dispatchDate,
          notes: parsedReplacement.notes ?? undefined,
          lifecycleState: 'active',
        };

        const updatedRecords: DistributionRecord[] = [
          ...domainBatch.distributionRecords.map((d) =>
            d.id === safeOldId
              ? {
                  ...d,
                  lifecycleState: 'superseded' as const,
                  supersededByDistributionId: parsedReplacement.id,
                }
              : d
          ),
          candidateDist,
        ];

        const candidateBatch: Batch = {
          ...domainBatch,
          distributionRecords: updatedRecords,
        };

        const issues = auditBatchIntegrity(candidateBatch);
        const stockSummary = summarizeBatchQuantities(candidateBatch);
        if (issues.length > 0 || !stockSummary.valid) {
          const primary = issues[0];
          throw new BatchDistributionIntegrityError(
            primary?.code ?? 'EXCEEDS_PRODUCED_QUANTITY',
            primary?.messageAr ?? 'فشل التحقق من سلامة كمية التوزيع البديلة.',
            primary?.messageEn ?? 'Replacement distribution integrity validation failed.',
            issues
          );
        }

        const clearance = await this.resolveDistributionQualityClearance({
          client,
          tenantId: safeTenantId,
          lockedBatch,
          domainBatch,
          distributionMode: parsedReplacement.distributionMode,
          dispatchDate: parsedReplacement.dispatchDate,
        });

        const insertRes = await client.query<DistributionSqlRow>(
          `INSERT INTO distributions (
             id, tenant_id, batch_id, destination,
             quantity_distributed, quantity_distributed_raw,
             quantity_distributed_canonical, quantity_distributed_scale,
             quantity_distributed_atomic, unit, dispatch_date, notes,
             distribution_mode, quality_clearance_status, approval_inspection_id,
             correction_reason, corrected_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW())
           RETURNING
             id, tenant_id, batch_id, destination,
             quantity_distributed::text, quantity_distributed_raw,
             quantity_distributed_canonical, quantity_distributed_scale,
             quantity_distributed_atomic::text, unit,
             dispatch_date::text AS dispatch_date,
             notes, distribution_mode, quality_clearance_status, approval_inspection_id,
             lifecycle_state, superseded_by_distribution_id,
             voided_at, void_reason, correction_reason, corrected_at,
             revision::text, created_at, updated_at`,
          [
            parsedReplacement.id,
            safeTenantId,
            safeBatchId,
            parsedReplacement.destination,
            validatedQty.contract.canonicalText,
            validatedQty.contract.raw,
            validatedQty.contract.canonicalText,
            validatedQty.contract.decimalScale,
            validatedQty.contract.atomicValue,
            parsedReplacement.unit,
            parsedReplacement.dispatchDate,
            parsedReplacement.notes ?? null,
            parsedReplacement.distributionMode,
            clearance.qualityClearanceStatus,
            clearance.approvalInspectionId,
            reason,
          ]
        );

        if (insertRes.command !== 'INSERT' || insertRes.rowCount !== 1 || insertRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError('Expected exactly one replacement distribution row.', false);
        }
        const replacementDistribution = mapDistributionSqlRow(insertRes.rows[0]);
        if (
          replacementDistribution.id !== parsedReplacement.id ||
          replacementDistribution.tenantId !== safeTenantId ||
          replacementDistribution.batchId !== safeBatchId ||
          replacementDistribution.lifecycleState !== 'active' ||
          replacementDistribution.supersededByDistributionId !== null ||
          replacementDistribution.voidedAt !== null || replacementDistribution.voidReason !== null ||
          replacementDistribution.quantityDistributedExact.atomicValue !== validatedQty.contract.atomicValue ||
          replacementDistribution.quantityDistributedExact.canonicalText !== validatedQty.contract.canonicalText ||
          replacementDistribution.unit !== parsedReplacement.unit ||
          replacementDistribution.destination !== parsedReplacement.destination ||
          replacementDistribution.dispatchDate !== parsedReplacement.dispatchDate ||
          replacementDistribution.notes !== (parsedReplacement.notes ?? null) ||
          replacementDistribution.distributionMode !== parsedReplacement.distributionMode ||
          replacementDistribution.qualityClearanceStatus !== clearance.qualityClearanceStatus ||
          replacementDistribution.approvalInspectionId !== clearance.approvalInspectionId ||
          replacementDistribution.correctionReason !== reason ||
          replacementDistribution.correctedAt === null
        ) {
          throw new ConfirmedTransactionFailureError('Replacement distribution transition does not match the validated request.', false);
        }

        const originalRes = await client.query<DistributionSqlRow>(
          `UPDATE distributions
           SET lifecycle_state = 'superseded',
               superseded_by_distribution_id = $3,
               correction_reason = $4,
               corrected_at = NOW(),
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $1 AND batch_id = $2 AND id = $5 AND lifecycle_state = 'active'
           RETURNING id, tenant_id, batch_id, destination,
             quantity_distributed::text, quantity_distributed_raw,
             quantity_distributed_canonical, quantity_distributed_scale,
             quantity_distributed_atomic::text, unit, dispatch_date::text AS dispatch_date,
             notes, distribution_mode, quality_clearance_status, approval_inspection_id,
             lifecycle_state, superseded_by_distribution_id,
             voided_at, void_reason, correction_reason, corrected_at,
             revision::text, created_at, updated_at`,
          [safeTenantId, safeBatchId, parsedReplacement.id, reason, safeOldId]
        );
        if (originalRes.command !== 'UPDATE' || originalRes.rowCount !== 1 || originalRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError('Expected exactly one superseded original distribution row.', false);
        }
        const original = mapDistributionSqlRow(originalRes.rows[0]);
        if (
          original.id !== safeOldId || original.tenantId !== safeTenantId ||
          original.batchId !== safeBatchId || original.lifecycleState !== 'superseded' ||
          original.supersededByDistributionId !== replacementDistribution.id ||
          original.revision !== targetActive.revision + 1 || original.correctionReason !== reason ||
          original.correctedAt === null ||
          original.createdAt !== targetActive.createdAt || original.voidedAt !== targetActive.voidedAt ||
          original.voidReason !== targetActive.voidReason ||
          original.quantityDistributedExact.raw !== targetActive.quantityDistributedExact.raw ||
          original.quantityDistributedExact.decimalScale !== targetActive.quantityDistributedExact.decimalScale ||
          original.quantityDistributedExact.atomicValue !== targetActive.quantityDistributedExact.atomicValue ||
          original.quantityDistributedExact.canonicalText !== targetActive.quantityDistributedExact.canonicalText ||
          original.unit !== targetActive.unit || original.destination !== targetActive.destination ||
          original.dispatchDate !== targetActive.dispatchDate || original.notes !== targetActive.notes ||
          original.distributionMode !== targetActive.distributionMode ||
          original.qualityClearanceStatus !== targetActive.qualityClearanceStatus ||
          original.approvalInspectionId !== targetActive.approvalInspectionId
        ) {
          throw new ConfirmedTransactionFailureError('Original distribution transition did not preserve the validated history.', false);
        }

        const supersedeAudit = await clearance.qualityRepo.appendAuditEventRecord(
          safeTenantId,
          createAuditEvent({
            entityType: 'distribution',
            entityId: safeOldId,
            operationType: 'supersede',
            actorLabel,
            reason,
            changes: [
              { field: 'lifecycleState', before: 'active', after: 'superseded' },
              {
                field: 'supersededByDistributionId',
                before: null,
                after: replacementDistribution.id,
              },
            ],
          }),
          client
        );

        const createAudit = await clearance.qualityRepo.appendAuditEventRecord(
          safeTenantId,
          createAuditEvent({
            entityType: 'distribution',
            entityId: replacementDistribution.id,
            operationType: 'create',
            actorLabel,
            reason: `Replacement distribution superseding ${safeOldId}: ${reason}`,
            changes: [
              { field: 'supersededDistributionId', before: safeOldId, after: replacementDistribution.id },
              { field: 'destination', before: targetActive.destination, after: replacementDistribution.destination },
              {
                field: 'quantityDistributed',
                before: targetActive.quantityDistributedExact.canonicalText,
                after: replacementDistribution.quantityDistributedExact.canonicalText,
              },
              { field: 'unit', before: targetActive.unit, after: replacementDistribution.unit },
              {
                field: 'dispatchDate',
                before: targetActive.dispatchDate,
                after: replacementDistribution.dispatchDate,
              },
              {
                field: 'distributionMode',
                before: targetActive.distributionMode,
                after: replacementDistribution.distributionMode,
              },
              {
                field: 'qualityClearanceStatus',
                before: targetActive.qualityClearanceStatus,
                after: replacementDistribution.qualityClearanceStatus,
              },
              {
                field: 'approvalInspectionId',
                before: targetActive.approvalInspectionId,
                after: replacementDistribution.approvalInspectionId,
              },
            ],
          }),
          client
        );

        return {
          supersededDistributionId: safeOldId,
          replacementDistribution,
          stockSummary,
          auditEvents: [supersedeAudit, createAudit],
        };
      }
    );
  }
}
