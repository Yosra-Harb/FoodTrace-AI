import type { QueryResult, QueryResultRow } from 'pg';
import { createCorrectionRecord, computeFieldChanges } from '../../src/domain/auditTrail';
import { z } from 'zod';
import {
  AuditEventSchema,
  BatchQualityStatusSchema,
  CorrectiveActionSchema,
  DateOnlySchema,
  IsoTimestampWithTzSchema,
  ProductCategorySchema,
  QualityCriterionSchema,
  VerificationStatusSchema,
} from '../../src/domain/validation';
import type {
  AuditEntityType,
  AuditEvent,
  AuditOperationType,
  BatchQualityStatus,
  CorrectionChange,
  CorrectionRecord,
  CorrectiveAction,
  InspectionChecklistOutcome,
  IssuingOrganization,
  ProductCategory,
  QualityCriterion,
  QualityInspection,
  StandardReference,
  VerificationStatus,
} from '../../src/types';
import {
  classifyCommitAcknowledgment,
  classifyDatabaseError,
  executeVerifiedRollback,
  isUncertainCommitError,
  verifyBeginAcknowledgment,
  type DatabaseClientLike,
  type DatabaseConnection,
  type Queryable,
} from '../database/pool';
import {
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  QualityStateProtectionError,
  TraceabilityIdentifierSchema,
  UncertainCommitOutcomeError,
} from '../services/batchTransactionService';
import {
  toDateOnlyString,
  toOptionalDateOnlyString,
  toOptionalTimestamptzIsoString,
  toTimestamptzIsoString,
} from '../utils/postgresDate';
import { isSafeHttpUrl } from '../../src/utils/security';

export interface PersistedStandardRecord extends StandardReference {
  tenantId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateStandardInput {
  id: string;
  tenantId: string;
  title: string;
  issuingOrganization: IssuingOrganization;
  referenceNumber: string;
  category: ProductCategory;
  sourceUrl?: string;
  publicationDate: string | null;
  verificationStatus?: VerificationStatus;
  requirements?: QualityCriterion[];
  notes?: string;
  isDemo?: boolean;
}

export interface PersistedCorrectiveActionRecord extends CorrectiveAction {
  tenantId: string;
  inspectionId: string;
  correctionReason?: string;
  correctedAt?: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedQualityInspectionRecord extends QualityInspection {
  correctiveActions: PersistedCorrectiveActionRecord[];
  tenantId: string;
  correctionReason?: string;
  correctedAt?: string | null;
  revision: number;
  updatedAt: string;
}

export interface InsertQualityInspectionInput {
  tenantId: string;
  inspection: QualityInspection;
}

export interface PersistedAuditEventRecord extends AuditEvent {
  tenantId: string;
  recordedAt: string;
}

const CreateStandardInputSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  title: z.string().trim().min(2),
  issuingOrganization: z.enum(['PSI', 'Codex', 'FAO', 'WHO', 'Manufacturer', 'Other']),
  referenceNumber: z.string().trim().min(1),
  category: ProductCategorySchema,
  sourceUrl: z
    .string()
    .trim()
    .default('')
    .refine((val) => val === '' || isSafeHttpUrl(val), {
      message: 'Standard sourceUrl must start with http:// or https://',
    }),
  publicationDate: DateOnlySchema.nullable(),
  verificationStatus: VerificationStatusSchema.default('pending_review'),
  requirements: z.array(QualityCriterionSchema).default([]),
  notes: z.string().optional(),
  isDemo: z.boolean().optional(),
});

const ChecklistOutcomeEnum = z.enum(['pass', 'fail', 'not_checked', 'na']);

const CreateInspectionPersistSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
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

export const CORRECTIVE_ACTION_PATCH_FIELDS = [
  'status',
  'closureEvidence',
  'closedAt',
  'closedBy',
  'verifiedReinspectionId',
  'resolutionReference',
  'notes',
] as const;

export const CorrectiveActionPatchSchema = z
  .object({
    status: z.enum(['open', 'in_progress', 'closed']).optional(),
    notes: z.string().optional(),
    closureEvidence: z.string().optional(),
    closedAt: IsoTimestampWithTzSchema.nullable().optional(),
    closedBy: z.string().optional(),
    verifiedReinspectionId: TraceabilityIdentifierSchema.nullable().optional(),
    resolutionReference: z.string().optional(),
  })
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message:
      'Corrective action patch must include at least one supported field (status, notes, closureEvidence, closedAt, closedBy, verifiedReinspectionId, resolutionReference).',
  });

interface StandardSqlRow {
  id: string;
  tenant_id: string;
  title: string;
  issuing_organization: IssuingOrganization;
  reference_number: string;
  category: ProductCategory;
  source_url: string;
  publication_date: string | Date | null;
  verification_status: VerificationStatus;
  notes: string | null;
  lifecycle_state: 'active' | 'archived';
  archived_at: Date | string | null;
  archive_reason: string | null;
  correction_history: CorrectionRecord[] | string;
  is_demo: boolean;
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface StandardRequirementSqlRow {
  id: string;
  tenant_id: string;
  standard_id: string;
  title_ar: string;
  title_en: string;
  requirement: string;
  is_mandatory: boolean;
  display_order: number;
}

interface QualityInspectionSqlRow {
  id: string;
  tenant_id: string;
  batch_id: string | null;
  product_id: string;
  standard_reference_id: string | null;
  inspection_date: string | Date;
  inspector_name: string;
  hygiene_check: InspectionChecklistOutcome;
  packaging_check: InspectionChecklistOutcome;
  storage_observation: InspectionChecklistOutcome;
  label_completeness: InspectionChecklistOutcome;
  traceability_completeness: InspectionChecklistOutcome;
  lab_test_summary: string;
  overall_status: BatchQualityStatus;
  verification_state: QualityInspection['verificationState'];
  notes: string;
  lifecycle_state: 'active' | 'voided' | 'superseded';
  voided_at: Date | string | null;
  void_reason: string | null;
  superseded_by_inspection_id: string | null;
  correction_reason: string | null;
  corrected_at: Date | string | null;
  correction_history: CorrectionRecord[] | string;
  is_demo: boolean;
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface CorrectiveActionSqlRow {
  id: string;
  tenant_id: string;
  inspection_id: string;
  description: string;
  owner: string;
  due_date: string | Date | null;
  status: 'open' | 'in_progress' | 'closed';
  notes: string | null;
  closure_evidence: string | null;
  closed_at: Date | string | null;
  closed_by: string | null;
  verified_reinspection_id: string | null;
  resolution_reference: string | null;
  correction_reason: string | null;
  corrected_at: Date | string | null;
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AuditEventSqlRow {
  id: string;
  tenant_id: string;
  occurred_at: Date | string;
  recorded_at: Date | string;
  entity_type: AuditEntityType;
  entity_id: string;
  operation_type: AuditOperationType;
  actor_status: 'local_unverified';
  actor_label: string;
  reason: string | null;
  changes: CorrectionChange[] | string | null;
  schema_version: number;
}

function parseJsonArray<T>(val: T[] | string | null | undefined): T[] {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const parsed = JSON.parse(val);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }
  return [];
}

export interface QualityTransactionContext extends Queryable {
  readonly isVerifiedQualityTransaction: true;
}

interface VerifiedQualityTxState {
  txClient: DatabaseClientLike;
  active: boolean;
}

const VERIFIED_QUALITY_TX_STATES = new WeakMap<
  QualityTransactionContext,
  VerifiedQualityTxState
>();
const ACTIVE_QUALITY_TX_CLIENTS = new WeakSet<DatabaseClientLike>();

export interface ManagedQualityTransactionOptions {
  passthroughError?: (err: unknown) => boolean;
  mapPreCommitError?: (err: unknown) => unknown;
  wrapUnrecognizedPreCommitError?: boolean;
}

function isManagedTransactionControlSql(sql: string): boolean {
  const normalized = sql.trim().replace(/^\/\*[\s\S]*?\*\/\s*/g, '').toUpperCase();
  return /^(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE\s+SAVEPOINT)\b/.test(
    normalized
  );
}

export async function runManagedQualityTransaction<T>(
  conn: DatabaseConnection,
  operationLabel: string,
  work: (tx: QualityTransactionContext) => Promise<T>,
  options?: ManagedQualityTransactionOptions
): Promise<T> {
  if (!conn || !hasTransactionalClientSupport(conn)) {
    throw new ConfirmedTransactionFailureError(
      `Cannot start ${operationLabel}: connection lacks connectClient() or nested transaction was attempted.`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }

  const txClient = await conn.connectClient();
  if (ACTIVE_QUALITY_TX_CLIENTS.has(txClient)) {
    throw new ConfirmedTransactionFailureError(
      `Nested transaction rejected during ${operationLabel}: client is already inside an active quality transaction.`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }
  ACTIVE_QUALITY_TX_CLIENTS.add(txClient);

  let destroyClientOnRelease = false;
  let begun = false;
  let commitAttempted = false;
  const txState: VerifiedQualityTxState = {
    txClient,
    active: false,
  };
  const txContext: QualityTransactionContext = {
    isVerifiedQualityTransaction: true,
    query: async <R extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: unknown[]
    ): Promise<QueryResult<R>> => {
      if (!txState.active) {
        throw new ConfirmedTransactionFailureError(
          `Unsafe transaction context usage in ${operationLabel}: transaction context is closed or inactive.`,
          false,
          undefined,
          { reconciliationRequired: false, canAutoRetry: false }
        );
      }
      if (isManagedTransactionControlSql(text)) {
        throw new ConfirmedTransactionFailureError(
          `Nested or manual transaction control statement is forbidden inside ${operationLabel}.`,
          false,
          undefined,
          { reconciliationRequired: false, canAutoRetry: false }
        );
      }
      return txClient.query<R>(text, params);
    },
  };
  VERIFIED_QUALITY_TX_STATES.set(txContext, txState);

  try {
    try {
      const beginRes = await txClient.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const beginCheck = verifyBeginAcknowledgment(beginRes);
      if (!beginCheck.ok) {
        destroyClientOnRelease = true;
        throw new ConfirmedTransactionFailureError(
          `Failed to acknowledge BEGIN ISOLATION LEVEL READ COMMITTED (${operationLabel}): expected command tag "BEGIN" but received "${beginCheck.tag || '(missing)'}".`,
          false,
          beginCheck.isRollbackTag ? '40000' : undefined,
          { reconciliationRequired: false, canAutoRetry: false, originalError: beginRes }
        );
      }
      begun = true;
      txState.active = true;
    } catch (beginErr) {
      if (beginErr instanceof ConfirmedTransactionFailureError) {
        destroyClientOnRelease = true;
        throw beginErr;
      }
      destroyClientOnRelease = true;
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

    const result = await work(txContext);
    txState.active = false;

    commitAttempted = true;
    let commitRes: QueryResult | undefined;
    try {
      commitRes = await txClient.query('COMMIT');
    } catch (commitErr) {
      if (isUncertainCommitError(commitErr)) {
        destroyClientOnRelease = true;
        throw new UncertainCommitOutcomeError(
          `Database connection or commit acknowledgment was lost during COMMIT (${operationLabel}). The write outcome is uncertain; reconcile state before retrying and do not automatically replay.`,
          commitErr
        );
      }

      const rb = await executeVerifiedRollback(txClient);
      const rollbackSucceeded = rb.rolledBack;
      let rollbackErrorMsg: string | undefined;
      if (!rb.rolledBack) {
        destroyClientOnRelease = true;
        rollbackErrorMsg = rb.errorMessage;
      }

      const classified = classifyDatabaseError(commitErr);
      if (classified.pgCode === '23503' && rollbackSucceeded) {
        throw new CrossTenantReferenceError(
          `Database rejected ${operationLabel} commit due to missing or cross-tenant reference.`
        );
      }
      throw new ConfirmedTransactionFailureError(
        rollbackSucceeded
          ? `${operationLabel} aborted during COMMIT (${classified.pgCode ?? classified.category}): ${classified.message}`
          : `${operationLabel} aborted during COMMIT (${classified.pgCode ?? classified.category}) and ROLLBACK FAILED: ${classified.message}`,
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

    // FT-074: Verify PostgreSQL COMMIT command tag strictly before reporting persistence success.
    const commitCheck = classifyCommitAcknowledgment(commitRes);
    if (commitCheck.status === 'confirmed_commit') {
      return result;
    }

    if (commitCheck.status === 'confirmed_rollback') {
      throw new ConfirmedTransactionFailureError(
        `${operationLabel} did not persist: PostgreSQL returned command tag "ROLLBACK" for COMMIT.`,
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
      `${operationLabel} COMMIT returned an unconfirmed or malformed command tag ("${commitCheck.tag || '(missing)'}"). The write outcome is uncertain; reconcile state before retrying and do not automatically replay.`,
      commitRes
    );
  } catch (err) {
    txState.active = false;
    if (!begun || commitAttempted) {
      throw err;
    }

    const rb = await executeVerifiedRollback(txClient);
    if (!rb.rolledBack) {
      destroyClientOnRelease = true;
      const rollbackErrorMsg = rb.errorMessage;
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

    if (err instanceof ConfirmedTransactionFailureError) {
      throw new ConfirmedTransactionFailureError(err.message, true, err.pgCode, {
        reconciliationRequired: false,
        canAutoRetry: err.canAutoRetry,
        originalError: err.originalError ?? err,
      });
    }
    if (
      err instanceof CrossTenantReferenceError ||
      err instanceof QualityStateProtectionError ||
      err instanceof z.ZodError ||
      options?.passthroughError?.(err)
    ) {
      throw err;
    }

    if (options?.mapPreCommitError) {
      throw options.mapPreCommitError(err);
    }

    const classified = classifyDatabaseError(err);
    if (options?.wrapUnrecognizedPreCommitError) {
      throw new ConfirmedTransactionFailureError(classified.message, true, classified.pgCode, {
        reconciliationRequired: false,
        canAutoRetry: true,
        originalError: err,
      });
    }
    throw classified;
  } finally {
    txState.active = false;
    ACTIVE_QUALITY_TX_CLIENTS.delete(txClient);
    txClient.release(destroyClientOnRelease);
  }
}

function hasTransactionalClientSupport(
  db: Queryable | DatabaseConnection
): db is DatabaseConnection {
  return (
    typeof db === 'object' &&
    db !== null &&
    'connectClient' in db &&
    typeof (db as Partial<DatabaseConnection>).connectClient === 'function'
  );
}

export function resolveWriteBoundary(
  txContext: QualityTransactionContext | Queryable | undefined,
  operationName: string,
  db?: Queryable | DatabaseConnection
):
  | { mode: 'external_client'; exec: QualityTransactionContext }
  | { mode: 'managed_tx'; conn: DatabaseConnection } {
  if (txContext !== undefined) {
    const state =
      typeof txContext === 'object' && txContext !== null
        ? VERIFIED_QUALITY_TX_STATES.get(txContext as QualityTransactionContext)
        : undefined;
    if (!state || !state.active) {
      throw new ConfirmedTransactionFailureError(
        `Unsafe repository call to ${operationName}: requires an active verified transaction context from the managed transaction runner (arbitrary Queryable/pool objects are rejected).`,
        false,
        undefined,
        { reconciliationRequired: false, canAutoRetry: false }
      );
    }
    return { mode: 'external_client', exec: txContext as QualityTransactionContext };
  }

  if (!db || !hasTransactionalClientSupport(db)) {
    throw new ConfirmedTransactionFailureError(
      `Unsafe repository call to ${operationName}: multi-statement write requires an active verified transaction context or DatabaseConnection supporting connectClient().`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }

  return { mode: 'managed_tx', conn: db };
}

export class PostgresQualityRepository {
  private readonly db: Queryable | DatabaseConnection;

  constructor(db: Queryable | DatabaseConnection) {
    this.db = db;
  }

  private getExecutor(client?: Queryable): Queryable {
    return client ?? this.db;
  }

  private resolveWriteBoundary(
    txContext: QualityTransactionContext | Queryable | undefined,
    operationName: string
  ):
    | { mode: 'external_client'; exec: QualityTransactionContext }
    | { mode: 'managed_tx'; conn: DatabaseConnection } {
    return resolveWriteBoundary(txContext, operationName, this.db);
  }

  private async executeManagedTransaction<T>(
    conn: DatabaseConnection,
    operationLabel: string,
    work: (tx: QualityTransactionContext) => Promise<T>
  ): Promise<T> {
    return runManagedQualityTransaction(conn, operationLabel, work);
  }

  async createStandard(
    input: CreateStandardInput,
    txContext?: QualityTransactionContext
  ): Promise<PersistedStandardRecord> {
    const boundary = this.resolveWriteBoundary(txContext, 'createStandard');
    const parsed = CreateStandardInputSchema.parse(input);

    const runWork = async (exec: Queryable): Promise<PersistedStandardRecord> => {
      try {
        const stdRes = await exec.query<StandardSqlRow>(
          `INSERT INTO standards (
             id, tenant_id, title, issuing_organization, reference_number,
             category, source_url, publication_date, verification_status, notes, is_demo
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING
             id, tenant_id, title, issuing_organization, reference_number,
             category, source_url, publication_date::text AS publication_date,
             verification_status, notes, lifecycle_state, archived_at, archive_reason,
             correction_history, is_demo, revision::text, created_at, updated_at`,
          [
            parsed.id,
            parsed.tenantId,
            parsed.title,
            parsed.issuingOrganization,
            parsed.referenceNumber,
            parsed.category,
            parsed.sourceUrl,
            parsed.publicationDate,
            parsed.verificationStatus,
            parsed.notes ?? null,
            parsed.isDemo ?? false,
          ]
        );
        if (stdRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert standard "${parsed.id}": expected 1 inserted row, got ${stdRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        const insertedReqs: QualityCriterion[] = [];
        for (let i = 0; i < parsed.requirements.length; i += 1) {
          const req = parsed.requirements[i];
          const reqRes = await exec.query<StandardRequirementSqlRow>(
            `INSERT INTO standard_requirements (
               id, tenant_id, standard_id, title_ar, title_en, requirement, is_mandatory, display_order
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id, tenant_id, standard_id, title_ar, title_en, requirement, is_mandatory, display_order`,
            [
              req.id,
              parsed.tenantId,
              parsed.id,
              req.titleAr,
              req.titleEn,
              req.requirement,
              req.isMandatory,
              i,
            ]
          );
          if (reqRes.rows.length !== 1) {
            throw new ConfirmedTransactionFailureError(
              `Failed to insert standard requirement "${req.id}" for standard "${parsed.id}": expected 1 inserted row, got ${reqRes.rows.length}.`,
              false,
              undefined,
              { reconciliationRequired: false, canAutoRetry: false }
            );
          }
          const r = reqRes.rows[0];
          insertedReqs.push({
            id: r.id,
            titleAr: r.title_ar,
            titleEn: r.title_en,
            requirement: r.requirement,
            isMandatory: r.is_mandatory,
          });
        }

        return this.mapStandardRow(stdRes.rows[0], insertedReqs);
      } catch (err) {
        if (
          err instanceof ConfirmedTransactionFailureError ||
          err instanceof CrossTenantReferenceError
        ) {
          throw err;
        }
        const classified = classifyDatabaseError(err);
        if (classified.pgCode === '23503') {
          throw new CrossTenantReferenceError(
            `Database rejected standard insert due to missing or cross-tenant reference (${parsed.tenantId}).`
          );
        }
        throw classified;
      }
    };

    if (boundary.mode === 'external_client') {
      return runWork(boundary.exec);
    }

    return this.executeManagedTransaction(boundary.conn, 'Standard transaction', runWork);
  }

  async getStandardById(
    tenantId: string,
    standardId: string,
    client?: Queryable
  ): Promise<PersistedStandardRecord | null> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeStandard = TraceabilityIdentifierSchema.parse(standardId);
    const exec = this.getExecutor(client);

    const stdRes = await exec.query<StandardSqlRow>(
      `SELECT
         id, tenant_id, title, issuing_organization, reference_number,
         category, source_url, publication_date::text AS publication_date,
         verification_status, notes, lifecycle_state, archived_at, archive_reason,
         correction_history, is_demo, revision::text, created_at, updated_at
       FROM standards
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeStandard]
    );
    if (stdRes.rows.length === 0) return null;

    const reqRes = await exec.query<StandardRequirementSqlRow>(
      `SELECT id, tenant_id, standard_id, title_ar, title_en, requirement, is_mandatory, display_order
       FROM standard_requirements
       WHERE tenant_id = $1 AND standard_id = $2
       ORDER BY display_order ASC, id ASC`,
      [safeTenant, safeStandard]
    );

    return this.mapStandardRow(
      stdRes.rows[0],
      reqRes.rows.map((r) => ({
        id: r.id,
        titleAr: r.title_ar,
        titleEn: r.title_en,
        requirement: r.requirement,
        isMandatory: r.is_mandatory,
      }))
    );
  }

  async listStandards(
    tenantId: string,
    client?: Queryable
  ): Promise<PersistedStandardRecord[]> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const exec = this.getExecutor(client);

    const stdRes = await exec.query<StandardSqlRow>(
      `SELECT
         id, tenant_id, title, issuing_organization, reference_number,
         category, source_url, publication_date::text AS publication_date,
         verification_status, notes, lifecycle_state, archived_at, archive_reason,
         correction_history, is_demo, revision::text, created_at, updated_at
       FROM standards
       WHERE tenant_id = $1
       ORDER BY created_at ASC, id ASC`,
      [safeTenant]
    );
    if (stdRes.rows.length === 0) return [];

    const reqRes = await exec.query<StandardRequirementSqlRow>(
      `SELECT id, tenant_id, standard_id, title_ar, title_en, requirement, is_mandatory, display_order
       FROM standard_requirements
       WHERE tenant_id = $1
       ORDER BY standard_id ASC, display_order ASC, id ASC`,
      [safeTenant]
    );

    const reqMap = new Map<string, QualityCriterion[]>();
    for (const r of reqRes.rows) {
      const list = reqMap.get(r.standard_id) ?? [];
      list.push({
        id: r.id,
        titleAr: r.title_ar,
        titleEn: r.title_en,
        requirement: r.requirement,
        isMandatory: r.is_mandatory,
      });
      reqMap.set(r.standard_id, list);
    }

    return stdRes.rows.map((row) => this.mapStandardRow(row, reqMap.get(row.id) ?? []));
  }

  async insertInspection(
    input: InsertQualityInspectionInput,
    txContext?: QualityTransactionContext
  ): Promise<PersistedQualityInspectionRecord> {
    const boundary = this.resolveWriteBoundary(txContext, 'insertInspection');
    const safeTenant = TraceabilityIdentifierSchema.parse(input.tenantId);
    const parsed = CreateInspectionPersistSchema.parse({
      ...input.inspection,
      tenantId: safeTenant,
    });

    const runWork = async (exec: Queryable): Promise<PersistedQualityInspectionRecord> => {
      try {
        const insRes = await exec.query<QualityInspectionSqlRow>(
          `INSERT INTO quality_inspections (
             id, tenant_id, batch_id, product_id, standard_reference_id,
             inspection_date, inspector_name,
             hygiene_check, packaging_check, storage_observation,
             label_completeness, traceability_completeness,
             lab_test_summary, overall_status, verification_state, notes,
             lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
             correction_history, is_demo, created_at
           )
           VALUES (
             $1, $2, $3, $4, $5,
             $6, $7,
             $8, $9, $10,
             $11, $12,
             $13, $14, $15, $16,
             $17, $18, $19, $20,
             $21::jsonb, $22, $23
           )
           RETURNING
             id, tenant_id, batch_id, product_id, standard_reference_id,
             inspection_date::text AS inspection_date, inspector_name,
             hygiene_check, packaging_check, storage_observation,
             label_completeness, traceability_completeness,
             lab_test_summary, overall_status, verification_state, notes,
             lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
             correction_reason, corrected_at, correction_history,
             is_demo, revision::text, created_at, updated_at`,
          [
            parsed.id,
            safeTenant,
            parsed.batchId,
            parsed.productId,
            parsed.standardReferenceId,
            parsed.inspectionDate,
            parsed.inspectorName,
            parsed.hygieneCheck,
            parsed.packagingCheck,
            parsed.storageObservation,
            parsed.labelCompleteness,
            parsed.traceabilityCompleteness,
            parsed.labTestSummary,
            parsed.overallStatus,
            parsed.verificationState,
            parsed.notes,
            parsed.lifecycleState,
            parsed.voidedAt ?? null,
            parsed.voidReason ?? null,
            parsed.supersededByInspectionId ?? null,
            JSON.stringify(input.inspection.correctionHistory ?? []),
            parsed.isDemo ?? false,
            parsed.createdAt,
          ]
        );
        if (insRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert quality inspection "${parsed.id}": expected 1 inserted row, got ${insRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        const persistedCAs: PersistedCorrectiveActionRecord[] = [];
        for (const ca of parsed.correctiveActions) {
          const caRes = await exec.query<CorrectiveActionSqlRow>(
            `INSERT INTO corrective_actions (
               id, tenant_id, inspection_id, description, owner, due_date,
               status, notes, closure_evidence, closed_at, closed_by,
               verified_reinspection_id, resolution_reference
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING
               id, tenant_id, inspection_id, description, owner,
               due_date::text AS due_date, status, notes, closure_evidence,
               closed_at, closed_by, verified_reinspection_id, resolution_reference,
               correction_reason, corrected_at, revision::text, created_at, updated_at`,
            [
              ca.id,
              safeTenant,
              parsed.id,
              ca.description,
              ca.owner,
              ca.dueDate,
              ca.status,
              ca.notes ?? null,
              ca.closureEvidence ?? null,
              ca.closedAt ?? null,
              ca.closedBy ?? null,
              ca.verifiedReinspectionId ?? null,
              ca.resolutionReference ?? null,
            ]
          );
          if (caRes.rows.length !== 1) {
            throw new ConfirmedTransactionFailureError(
              `Failed to insert corrective action "${ca.id}" for inspection "${parsed.id}": expected 1 inserted row, got ${caRes.rows.length}.`,
              false,
              undefined,
              { reconciliationRequired: false, canAutoRetry: false }
            );
          }
          persistedCAs.push(this.mapCorrectiveActionRow(caRes.rows[0]));
        }

        return this.mapInspectionRow(insRes.rows[0], persistedCAs);
      } catch (err) {
        if (
          err instanceof ConfirmedTransactionFailureError ||
          err instanceof CrossTenantReferenceError
        ) {
          throw err;
        }
        const classified = classifyDatabaseError(err);
        if (classified.pgCode === '23503') {
          throw new CrossTenantReferenceError(
            `Database rejected inspection insert due to cross-tenant, missing, or inconsistent product/batch/standard reference (${parsed.id}).`
          );
        }
        throw classified;
      }
    };

    if (boundary.mode === 'external_client') {
      return runWork(boundary.exec);
    }

    return this.executeManagedTransaction(boundary.conn, 'Inspection transaction', runWork);
  }

  async getInspectionById(
    tenantId: string,
    inspectionId: string,
    client?: Queryable
  ): Promise<PersistedQualityInspectionRecord | null> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeInspection = TraceabilityIdentifierSchema.parse(inspectionId);
    const exec = this.getExecutor(client);

    const insRes = await exec.query<QualityInspectionSqlRow>(
      `SELECT
         id, tenant_id, batch_id, product_id, standard_reference_id,
         inspection_date::text AS inspection_date, inspector_name,
         hygiene_check, packaging_check, storage_observation,
         label_completeness, traceability_completeness,
         lab_test_summary, overall_status, verification_state, notes,
         lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
         correction_reason, corrected_at, correction_history,
         is_demo, revision::text, created_at, updated_at
       FROM quality_inspections
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeInspection]
    );
    if (insRes.rows.length === 0) return null;

    const cas = await this.getCorrectiveActionsForInspection(safeTenant, safeInspection, exec);
    return this.mapInspectionRow(insRes.rows[0], cas);
  }

  async listInspectionsForBatch(
    tenantId: string,
    batchId: string,
    client?: Queryable
  ): Promise<PersistedQualityInspectionRecord[]> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeBatch = TraceabilityIdentifierSchema.parse(batchId);
    const exec = this.getExecutor(client);

    const insRes = await exec.query<QualityInspectionSqlRow>(
      `SELECT
         id, tenant_id, batch_id, product_id, standard_reference_id,
         inspection_date::text AS inspection_date, inspector_name,
         hygiene_check, packaging_check, storage_observation,
         label_completeness, traceability_completeness,
         lab_test_summary, overall_status, verification_state, notes,
         lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
         correction_reason, corrected_at, correction_history,
         is_demo, revision::text, created_at, updated_at
       FROM quality_inspections
       WHERE tenant_id = $1 AND batch_id = $2
       ORDER BY inspection_date ASC, created_at ASC, id ASC`,
      [safeTenant, safeBatch]
    );
    if (insRes.rows.length === 0) return [];

    const insIds = insRes.rows.map((r) => r.id);
    const caRes = await exec.query<CorrectiveActionSqlRow>(
      `SELECT
         id, tenant_id, inspection_id, description, owner,
         due_date::text AS due_date, status, notes, closure_evidence,
         closed_at, closed_by, verified_reinspection_id, resolution_reference,
         correction_reason, corrected_at, revision::text, created_at, updated_at
       FROM corrective_actions
       WHERE tenant_id = $1 AND inspection_id = ANY($2::text[])
       ORDER BY created_at ASC, id ASC`,
      [safeTenant, insIds]
    );

    const caMap = new Map<string, PersistedCorrectiveActionRecord[]>();
    for (const row of caRes.rows) {
      const list = caMap.get(row.inspection_id) ?? [];
      list.push(this.mapCorrectiveActionRow(row));
      caMap.set(row.inspection_id, list);
    }

    return insRes.rows.map((row) => this.mapInspectionRow(row, caMap.get(row.id) ?? []));
  }

  async listInspectionsForProduct(
    tenantId: string,
    productId: string,
    client?: Queryable
  ): Promise<PersistedQualityInspectionRecord[]> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeProduct = TraceabilityIdentifierSchema.parse(productId);
    const exec = this.getExecutor(client);

    const insRes = await exec.query<QualityInspectionSqlRow>(
      `SELECT
         id, tenant_id, batch_id, product_id, standard_reference_id,
         inspection_date::text AS inspection_date, inspector_name,
         hygiene_check, packaging_check, storage_observation,
         label_completeness, traceability_completeness,
         lab_test_summary, overall_status, verification_state, notes,
         lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
         correction_reason, corrected_at, correction_history,
         is_demo, revision::text, created_at, updated_at
       FROM quality_inspections
       WHERE tenant_id = $1 AND product_id = $2
       ORDER BY inspection_date ASC, created_at ASC, id ASC`,
      [safeTenant, safeProduct]
    );
    if (insRes.rows.length === 0) return [];

    const insIds = insRes.rows.map((r) => r.id);
    const caRes = await exec.query<CorrectiveActionSqlRow>(
      `SELECT
         id, tenant_id, inspection_id, description, owner,
         due_date::text AS due_date, status, notes, closure_evidence,
         closed_at, closed_by, verified_reinspection_id, resolution_reference,
         correction_reason, corrected_at, revision::text, created_at, updated_at
       FROM corrective_actions
       WHERE tenant_id = $1 AND inspection_id = ANY($2::text[])
       ORDER BY created_at ASC, id ASC`,
      [safeTenant, insIds]
    );

    const caMap = new Map<string, PersistedCorrectiveActionRecord[]>();
    for (const row of caRes.rows) {
      const list = caMap.get(row.inspection_id) ?? [];
      list.push(this.mapCorrectiveActionRow(row));
      caMap.set(row.inspection_id, list);
    }

    return insRes.rows.map((row) => this.mapInspectionRow(row, caMap.get(row.id) ?? []));
  }

  async getCorrectiveActionsForInspection(
    tenantId: string,
    inspectionId: string,
    client?: Queryable
  ): Promise<PersistedCorrectiveActionRecord[]> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeInspection = TraceabilityIdentifierSchema.parse(inspectionId);
    const exec = this.getExecutor(client);

    const caRes = await exec.query<CorrectiveActionSqlRow>(
      `SELECT
         id, tenant_id, inspection_id, description, owner,
         due_date::text AS due_date, status, notes, closure_evidence,
         closed_at, closed_by, verified_reinspection_id, resolution_reference,
         correction_reason, corrected_at, revision::text, created_at, updated_at
       FROM corrective_actions
       WHERE tenant_id = $1 AND inspection_id = $2
       ORDER BY created_at ASC, id ASC`,
      [safeTenant, safeInspection]
    );

    return caRes.rows.map((row) => this.mapCorrectiveActionRow(row));
  }

  async appendAuditEventRecord(
    tenantId: string,
    event: AuditEvent,
    client?: Queryable
  ): Promise<PersistedAuditEventRecord> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const parsed = AuditEventSchema.parse({
      ...event,
      actorStatus: 'local_unverified',
    });
    const exec = this.getExecutor(client);

    try {
      const res = await exec.query<AuditEventSqlRow>(
        `INSERT INTO audit_events (
           id, tenant_id, occurred_at, entity_type, entity_id,
           operation_type, actor_status, actor_label, reason, changes, schema_version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
         RETURNING
           id, tenant_id, occurred_at, recorded_at, entity_type, entity_id,
           operation_type, actor_status, actor_label, reason, changes, schema_version`,
        [
          parsed.id,
          safeTenant,
          parsed.timestamp,
          parsed.entityType,
          parsed.entityId,
          parsed.operationType,
          parsed.actorStatus,
          parsed.actorLabel,
          parsed.reason ?? null,
          parsed.changes ? JSON.stringify(parsed.changes) : null,
          parsed.schemaVersion,
        ]
      );
      if (res.rows.length !== 1) {
        throw new ConfirmedTransactionFailureError(
          `Failed to insert audit event "${parsed.id}": expected 1 inserted row, got ${res.rows.length}.`,
          false,
          undefined,
          { reconciliationRequired: false, canAutoRetry: false }
        );
      }
      return this.mapAuditEventRow(res.rows[0]);
    } catch (err) {
      if (
        err instanceof ConfirmedTransactionFailureError ||
        err instanceof CrossTenantReferenceError
      ) {
        throw err;
      }
      const classified = classifyDatabaseError(err);
      if (classified.pgCode === '23503') {
        throw new CrossTenantReferenceError(
          `Database rejected audit event insert due to missing or cross-tenant tenant reference (${safeTenant}).`
        );
      }
      throw classified;
    }
  }

  async listAuditEventsForEntity(
    tenantId: string,
    entityType: AuditEntityType,
    entityId: string,
    client?: Queryable
  ): Promise<PersistedAuditEventRecord[]> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeEntityId = z.string().trim().min(1).parse(entityId);
    const exec = this.getExecutor(client);

    const res = await exec.query<AuditEventSqlRow>(
      `SELECT
         id, tenant_id, occurred_at, recorded_at, entity_type, entity_id,
         operation_type, actor_status, actor_label, reason, changes, schema_version
       FROM audit_events
       WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = $3
       ORDER BY occurred_at ASC, recorded_at ASC, id ASC`,
      [safeTenant, entityType, safeEntityId]
    );
    return res.rows.map((row) => this.mapAuditEventRow(row));
  }

  private mapStandardRow(
    row: StandardSqlRow,
    requirements: QualityCriterion[]
  ): PersistedStandardRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      title: row.title,
      issuingOrganization: row.issuing_organization,
      referenceNumber: row.reference_number,
      category: row.category,
      sourceUrl: row.source_url,
      publicationDate: toOptionalDateOnlyString(row.publication_date, 'standards.publication_date'),
      verificationStatus: row.verification_status,
      requirements,
      ...(row.notes !== null ? { notes: row.notes } : {}),
      lifecycleState: row.lifecycle_state,
      archivedAt: toOptionalTimestamptzIsoString(row.archived_at, 'standards.archived_at'),
      ...(row.archive_reason !== null ? { archiveReason: row.archive_reason } : {}),
      correctionHistory: parseJsonArray<CorrectionRecord>(row.correction_history),
      isDemo: row.is_demo,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'standards.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'standards.updated_at'),
    };
  }

  private mapCorrectiveActionRow(row: CorrectiveActionSqlRow): PersistedCorrectiveActionRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      inspectionId: row.inspection_id,
      description: row.description,
      owner: row.owner,
      dueDate: toOptionalDateOnlyString(row.due_date, 'corrective_actions.due_date'),
      status: row.status,
      ...(row.notes !== null ? { notes: row.notes } : {}),
      ...(row.closure_evidence !== null ? { closureEvidence: row.closure_evidence } : {}),
      closedAt: toOptionalTimestamptzIsoString(row.closed_at, 'corrective_actions.closed_at'),
      ...(row.closed_by !== null ? { closedBy: row.closed_by } : {}),
      verifiedReinspectionId: row.verified_reinspection_id ?? null,
      ...(row.resolution_reference !== null
        ? { resolutionReference: row.resolution_reference }
        : {}),
      ...(row.correction_reason !== null ? { correctionReason: row.correction_reason } : {}),
      correctedAt: toOptionalTimestamptzIsoString(
        row.corrected_at,
        'corrective_actions.corrected_at'
      ),
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'corrective_actions.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'corrective_actions.updated_at'),
    };
  }

  private mapInspectionRow(
    row: QualityInspectionSqlRow,
    correctiveActions: PersistedCorrectiveActionRecord[]
  ): PersistedQualityInspectionRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      batchId: row.batch_id,
      productId: row.product_id,
      standardReferenceId: row.standard_reference_id,
      inspectionDate: toDateOnlyString(row.inspection_date, 'quality_inspections.inspection_date'),
      inspectorName: row.inspector_name,
      hygieneCheck: row.hygiene_check,
      packagingCheck: row.packaging_check,
      storageObservation: row.storage_observation,
      labelCompleteness: row.label_completeness,
      traceabilityCompleteness: row.traceability_completeness,
      labTestSummary: row.lab_test_summary,
      overallStatus: row.overall_status,
      verificationState: row.verification_state,
      notes: row.notes,
      correctiveActions,
      lifecycleState: row.lifecycle_state,
      voidedAt: toOptionalTimestamptzIsoString(row.voided_at, 'quality_inspections.voided_at'),
      ...(row.void_reason !== null ? { voidReason: row.void_reason } : {}),
      supersededByInspectionId: row.superseded_by_inspection_id ?? null,
      ...(row.correction_reason !== null ? { correctionReason: row.correction_reason } : {}),
      correctedAt: toOptionalTimestamptzIsoString(
        row.corrected_at,
        'quality_inspections.corrected_at'
      ),
      correctionHistory: parseJsonArray<CorrectionRecord>(row.correction_history),
      isDemo: row.is_demo,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'quality_inspections.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'quality_inspections.updated_at'),
    };
  }

  private mapAuditEventRow(row: AuditEventSqlRow): PersistedAuditEventRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      timestamp: toTimestamptzIsoString(row.occurred_at, 'audit_events.occurred_at'),
      recordedAt: toTimestamptzIsoString(row.recorded_at, 'audit_events.recorded_at'),
      entityType: row.entity_type,
      entityId: row.entity_id,
      operationType: row.operation_type,
      actorStatus: 'local_unverified',
      actorLabel: row.actor_label,
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(row.changes !== null
        ? { changes: parseJsonArray<CorrectionChange>(row.changes) }
        : {}),
      schemaVersion: Number(row.schema_version),
    };
  }

  async updateCorrectiveAction(
    input: {
      tenantId: string;
      inspectionId: string;
      actionId: string;
      patch: Partial<CorrectiveAction>;
      correctionReason: string;
    },
    txContext?: QualityTransactionContext
  ): Promise<{
    correctiveAction: PersistedCorrectiveActionRecord;
    inspection: PersistedQualityInspectionRecord;
    changes: CorrectionChange[];
  }> {
    const boundary = this.resolveWriteBoundary(txContext, 'updateCorrectiveAction');
    const safeTenant = TraceabilityIdentifierSchema.parse(input.tenantId);
    const safeInspectionId = TraceabilityIdentifierSchema.parse(input.inspectionId);
    const safeActionId = TraceabilityIdentifierSchema.parse(input.actionId);
    const validatedReason = requireReason(input.correctionReason, 'تحديث الإجراء التصحيحي');
    const parsedPatch = CorrectiveActionPatchSchema.parse(input.patch);
    const cleanPatch = Object.fromEntries(
      Object.entries(parsedPatch).filter(([, value]) => value !== undefined)
    ) as Partial<CorrectiveAction>;

    const runWork = async (exec: Queryable) => {
      try {
        const insRes = await exec.query<QualityInspectionSqlRow>(
          `SELECT
             id, tenant_id, batch_id, product_id, standard_reference_id,
             inspection_date::text AS inspection_date, inspector_name,
             hygiene_check, packaging_check, storage_observation,
             label_completeness, traceability_completeness,
             lab_test_summary, overall_status, verification_state, notes,
             lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
             correction_reason, corrected_at, correction_history,
             is_demo, revision::text, created_at, updated_at
           FROM quality_inspections
           WHERE tenant_id = $1 AND id = $2
           FOR UPDATE`,
          [safeTenant, safeInspectionId]
        );
        if (insRes.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Inspection "${safeInspectionId}" does not exist within tenant "${safeTenant}".`
          );
        }
        if (insRes.rows[0].lifecycle_state !== 'active') {
          throw new QualityStateProtectionError(
            `لا يمكن تحديث إجراء تصحيحي لفحص غير نشط (${insRes.rows[0].lifecycle_state}).`,
            `Cannot update corrective action on non-active inspection "${safeInspectionId}" (lifecycleState="${insRes.rows[0].lifecycle_state}").`
          );
        }

        const caRes = await exec.query<CorrectiveActionSqlRow>(
          `SELECT
             id, tenant_id, inspection_id, description, owner,
             due_date::text AS due_date, status, notes, closure_evidence,
             closed_at, closed_by, verified_reinspection_id, resolution_reference,
             correction_reason, corrected_at, revision::text, created_at, updated_at
           FROM corrective_actions
           WHERE tenant_id = $1 AND inspection_id = $2 AND id = $3
           FOR UPDATE`,
          [safeTenant, safeInspectionId, safeActionId]
        );
        if (caRes.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Corrective action "${safeActionId}" does not exist for inspection "${safeInspectionId}".`
          );
        }

        const existingCA = this.mapCorrectiveActionRow(caRes.rows[0]);
        const nowIso = new Date().toISOString();
        const mergedCA: CorrectiveAction = {
          ...existingCA,
          ...cleanPatch,
          id: existingCA.id,
        };

        if (mergedCA.status === 'closed' && !mergedCA.closedAt) {
          mergedCA.closedAt = nowIso;
        }

        CorrectiveActionSchema.parse(mergedCA);

        const changes = computeFieldChanges(existingCA, mergedCA, [
          ...CORRECTIVE_ACTION_PATCH_FIELDS,
        ]);

        const updateCaRes = await exec.query<CorrectiveActionSqlRow>(
          `UPDATE corrective_actions
           SET status = $1,
               closure_evidence = $2,
               closed_at = $3,
               closed_by = $4,
               verified_reinspection_id = $5,
               resolution_reference = $6,
               notes = $7,
               correction_reason = $8,
               corrected_at = NOW(),
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $9 AND inspection_id = $10 AND id = $11
           RETURNING
             id, tenant_id, inspection_id, description, owner,
             due_date::text AS due_date, status, notes, closure_evidence,
             closed_at, closed_by, verified_reinspection_id, resolution_reference,
             correction_reason, corrected_at, revision::text, created_at, updated_at`,
          [
            mergedCA.status,
            mergedCA.closureEvidence ?? null,
            mergedCA.closedAt ?? null,
            mergedCA.closedBy ?? null,
            mergedCA.verifiedReinspectionId ?? null,
            mergedCA.resolutionReference ?? null,
            mergedCA.notes ?? null,
            validatedReason,
            safeTenant,
            safeInspectionId,
            safeActionId,
          ]
        );

        if (updateCaRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to update corrective action: expected 1 updated row, got ${updateCaRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }
        const updatedCA = this.mapCorrectiveActionRow(updateCaRes.rows[0]);

        const existingHistory = parseJsonArray<CorrectionRecord>(
          insRes.rows[0].correction_history
        );
        const newCorrectionRecord = createCorrectionRecord(
          validatedReason,
          changes,
          nowIso,
          `CorrectiveAction ${safeActionId}`
        );
        const updatedHistory = [...existingHistory, newCorrectionRecord];

        const updateInsRes = await exec.query<QualityInspectionSqlRow>(
          `UPDATE quality_inspections
           SET correction_history = $3::jsonb,
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $1 AND id = $2
           RETURNING
             id, tenant_id, batch_id, product_id, standard_reference_id,
             inspection_date::text AS inspection_date, inspector_name,
             hygiene_check, packaging_check, storage_observation,
             label_completeness, traceability_completeness,
             lab_test_summary, overall_status, verification_state, notes,
             lifecycle_state, voided_at, void_reason, superseded_by_inspection_id,
             correction_reason, corrected_at, correction_history,
             is_demo, revision::text, created_at, updated_at`,
          [safeTenant, safeInspectionId, JSON.stringify(updatedHistory)]
        );

        if (updateInsRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to update inspection revision during corrective action update: expected 1 updated row, got ${updateInsRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        const allCAs = await this.getCorrectiveActionsForInspection(
          safeTenant,
          safeInspectionId,
          exec
        );
        const updatedInspection = this.mapInspectionRow(updateInsRes.rows[0], allCAs);

        return {
          correctiveAction: updatedCA,
          inspection: updatedInspection,
          changes,
        };
      } catch (err) {
        if (
          err instanceof ConfirmedTransactionFailureError ||
          err instanceof CrossTenantReferenceError ||
          err instanceof QualityStateProtectionError ||
          err instanceof z.ZodError
        ) {
          throw err;
        }
        const classified = classifyDatabaseError(err);
        if (classified.pgCode === '23503') {
          throw new CrossTenantReferenceError(
            `Database rejected corrective action update due to missing or cross-tenant reference (${safeInspectionId}:${safeActionId}).`
          );
        }
        throw classified;
      }
    };

    if (boundary.mode === 'external_client') {
      return runWork(boundary.exec);
    }

    return this.executeManagedTransaction(
      boundary.conn,
      'Corrective action transaction',
      runWork
    );
  }
}

function requireReason(reason: string | undefined, actionLabel: string = 'this operation'): string {
  const trimmed = reason?.trim() ?? '';
  if (trimmed.length < 3) {
    throw new ConfirmedTransactionFailureError(
      `A documented correction reason of at least 3 characters is required to perform ${actionLabel}.`,
      false,
      undefined,
      { reconciliationRequired: false, canAutoRetry: false }
    );
  }
  return trimmed;
}
