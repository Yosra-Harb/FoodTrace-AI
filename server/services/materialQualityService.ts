import { z } from 'zod';
import { createAuditEvent } from '../../src/domain/auditTrail';
import {
  createReleaseAuthorityAssessment,
  type ReleaseAuthorityAssessment,
} from '../../src/domain/qualityIntegrity';
import { DateOnlySchema } from '../../src/domain/validation';
import type { InspectionChecklistOutcome } from '../../src/types';
import { parseDateOnlyToDayNumber } from '../../src/utils/date';
import {
  classifyDatabaseError,
  type DatabaseConnection,
  type Queryable,
} from '../database/pool';
import {
  PostgresMaterialRepository,
  type MaterialLotQualityStatus,
  type MaterialLotRecord,
  type MaterialLotSqlRow,
} from '../repositories/materialRepository';
import {
  PostgresQualityRepository,
  runManagedQualityTransaction,
  type PersistedAuditEventRecord,
} from '../repositories/qualityRepository';
import {
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  QualityStateProtectionError,
  TraceabilityIdentifierSchema,
} from './batchTransactionService';
import { ExactQuantityValidationError } from './decimalValidationService';
import {
  DateIntegrityError,
  toDateOnlyString,
  toOptionalDateOnlyString,
  toTimestamptzIsoString,
} from '../utils/postgresDate';
import {
  assertNoCallerPolicyTampering,
  NO_SUITABLE_POLICY_PROVENANCE,
  INTERNAL_POLICY_PROVENANCE,
  resolveInternalMaterialInspectionPolicy,
  validateAndEnforceMaterialInspectionPolicy,
  type CanonicalPolicyRequirementRecord,
  type InternalInspectionPolicyAssessment,
  type MaterialPolicyProvenance,
  type RequirementKind,
} from './materialInspectionPolicy';

export type MaterialVerificationState =
  | 'user_recorded'
  | 'missing_evidence'
  | 'pending_professional_review';

export interface DocumentedMaterialRequirement {
  id: string;
  title?: string;
  acceptanceCriteria?: string;
  mandatory?: boolean;
  requirementKind?: RequirementKind;
  outcome: InspectionChecklistOutcome;
  evidenceNote?: string;
  policyId?: string | null;
  policyVersion?: string | null;
  policyProvenance?: MaterialPolicyProvenance;
}

export interface MaterialInspectionChronologyAssessment {
  inspectionObservationDate: string;
  actualRecordingTimestamp: string;
  actualRecordingUtcDate: string;
  approvalRecordedAt: string | null;
  isRetroactiveObservation: boolean;
  chronologyEstablished: boolean;
}

export interface IncomingMaterialChecks {
  visualAndPhysicalCheck: InspectionChecklistOutcome;
  packagingAndSealCheck: InspectionChecklistOutcome;
  storageAndTemperatureCheck: InspectionChecklistOutcome;
  documentationAndCoaCheck: InspectionChecklistOutcome;
  traceabilityLabelCheck: InspectionChecklistOutcome;
}

export interface RecordMaterialLotInspectionInput {
  id: string;
  tenantId: string;
  materialLotId: string;
  inspectionDate: string;
  reviewerLabel: string;
  actorStatus?: 'local_unverified';
  sourceProvenance: string;
  verificationState: MaterialVerificationState;
  isOfficialRegulatoryStandard?: false;
  policyId?: string;
  policyVersion?: string;
  documentedRequirements: DocumentedMaterialRequirement[];
  checks: IncomingMaterialChecks;
  evidenceSummary: string;
  notes?: string;
  reinspectionOfInspectionId?: string | null;
  correctiveResolutionEvidence?: string | null;
}

export interface MaterialLotInspectionRecord {
  id: string;
  tenantId: string;
  materialLotId: string;
  materialId: string;
  supplierId: string;
  inspectionDate: string;
  inspectionObservationDate: string;
  approvalRecordedAt: string | null;
  reviewerLabel: string;
  actorStatus: 'local_unverified';
  sourceProvenance: string;
  verificationState: MaterialVerificationState;
  isOfficialRegulatoryStandard: false;
  documentedRequirements: CanonicalPolicyRequirementRecord[];
  mandatoryRequirements: CanonicalPolicyRequirementRecord[];
  supplementalRequirements: CanonicalPolicyRequirementRecord[];
  checks: IncomingMaterialChecks;
  evidenceSummary: string;
  notes: string;
  computedQualityStatus: MaterialLotQualityStatus;
  reinspectionOfInspectionId: string | null;
  correctiveResolutionEvidence: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface RecordMaterialLotInspectionResult {
  inspection: MaterialLotInspectionRecord;
  updatedLot: MaterialLotRecord;
  previousQualityStatus: MaterialLotQualityStatus;
  computedQualityStatus: MaterialLotQualityStatus;
  finalLotQualityStatus: MaterialLotQualityStatus;
  unresolvedFailureIds: string[];
  policyAssessment: InternalInspectionPolicyAssessment;
  mandatoryRequirements: CanonicalPolicyRequirementRecord[];
  supplementalRequirements: CanonicalPolicyRequirementRecord[];
  inspectionObservationDate: string;
  approvalRecordedAt: string | null;
  chronologyAssessment: MaterialInspectionChronologyAssessment;
  priorInspectionsCount: number;
  auditEvent: PersistedAuditEventRecord;
  auditEvents: PersistedAuditEventRecord[];
  releaseAuthority: ReleaseAuthorityAssessment;
}

export interface MaterialLotInspectionSqlRow {
  id: string;
  tenant_id: string;
  material_lot_id: string;
  material_id: string;
  supplier_id: string;
  inspection_date: string | Date;
  reviewer_label: string;
  actor_status: 'local_unverified';
  source_provenance: string;
  verification_state: MaterialVerificationState;
  is_official_regulatory_standard: boolean;
  documented_requirements: DocumentedMaterialRequirement[] | string;
  visual_and_physical_check: InspectionChecklistOutcome;
  packaging_and_seal_check: InspectionChecklistOutcome;
  storage_and_temperature_check: InspectionChecklistOutcome;
  documentation_and_coa_check: InspectionChecklistOutcome;
  traceability_label_check: InspectionChecklistOutcome;
  evidence_summary: string;
  notes: string;
  computed_quality_status: MaterialLotQualityStatus;
  reinspection_of_inspection_id: string | null;
  corrective_resolution_evidence: string | null;
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export class MaterialQualityError extends Error {
  readonly code: string;
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly messageAr: string;
  readonly messageEn: string;

  constructor(code: string, messageAr: string, messageEn: string) {
    super(`${code}: ${messageEn}`);
    this.name = 'MaterialQualityError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
  }
}

const ChecklistOutcomeEnum = z.enum(['pass', 'fail', 'not_checked', 'na']);

const IncomingDocumentedMaterialRequirementSchema = z
  .object({
    id: TraceabilityIdentifierSchema,
    title: z.string().trim().min(2).optional(),
    acceptanceCriteria: z.string().trim().min(3).optional(),
    mandatory: z.boolean().optional(),
    requirementKind: z.enum(['policy_mandatory', 'supplemental']).optional(),
    outcome: ChecklistOutcomeEnum,
    evidenceNote: z.string().trim().optional(),
    policyId: z.string().trim().min(1).nullable().optional(),
    policyVersion: z.string().trim().min(1).nullable().optional(),
    policyProvenance: z
      .enum([INTERNAL_POLICY_PROVENANCE, NO_SUITABLE_POLICY_PROVENANCE])
      .optional(),
  })
  .strict();

const PersistedDocumentedMaterialRequirementSchema = z
  .object({
    id: TraceabilityIdentifierSchema,
    title: z.string().trim().min(2),
    acceptanceCriteria: z.string().trim().min(3),
    mandatory: z.boolean(),
    requirementKind: z.enum(['policy_mandatory', 'supplemental']).optional(),
    outcome: ChecklistOutcomeEnum,
    evidenceNote: z.string().trim().optional(),
    policyId: z.string().trim().min(1).nullable().optional(),
    policyVersion: z.string().trim().min(1).nullable().optional(),
    policyProvenance: z
      .enum([INTERNAL_POLICY_PROVENANCE, NO_SUITABLE_POLICY_PROVENANCE])
      .optional(),
  })
  .strict();

const IncomingMaterialChecksSchema = z
  .object({
    visualAndPhysicalCheck: ChecklistOutcomeEnum,
    packagingAndSealCheck: ChecklistOutcomeEnum,
    storageAndTemperatureCheck: ChecklistOutcomeEnum,
    documentationAndCoaCheck: ChecklistOutcomeEnum,
    traceabilityLabelCheck: ChecklistOutcomeEnum,
  })
  .strict();

const RecordMaterialLotInspectionSchema = z
  .object({
    id: TraceabilityIdentifierSchema,
    tenantId: TraceabilityIdentifierSchema,
    materialLotId: TraceabilityIdentifierSchema,
    inspectionDate: DateOnlySchema,
    reviewerLabel: z.string().trim().min(2),
    actorStatus: z.literal('local_unverified').optional(),
    sourceProvenance: z.string().trim().min(3),
    verificationState: z.enum([
      'user_recorded',
      'missing_evidence',
      'pending_professional_review',
    ]),
    isOfficialRegulatoryStandard: z.literal(false).optional(),
    policyId: z.string().trim().min(1).optional(),
    policyVersion: z.string().trim().min(1).optional(),
    documentedRequirements: z.array(IncomingDocumentedMaterialRequirementSchema).min(1),
    checks: IncomingMaterialChecksSchema,
    evidenceSummary: z.string(),
    notes: z.string().optional(),
    reinspectionOfInspectionId: TraceabilityIdentifierSchema.nullable().optional(),
    correctiveResolutionEvidence: z.string().trim().nullable().optional(),
  })
  .strict();

function assertNoCallerSuppliedQualityStatus(rawInput: unknown): void {
  assertNoCallerPolicyTampering(rawInput);
  if (typeof rawInput !== 'object' || rawInput === null) {
    return;
  }
  const record = rawInput as Record<string, unknown>;
  for (const forbiddenField of [
    'qualityStatus',
    'computedQualityStatus',
    'finalLotQualityStatus',
    'overallStatus',
    'requestedStatus',
    'statusOverride',
  ]) {
    if (forbiddenField in record && record[forbiddenField] !== undefined) {
      throw new QualityStateProtectionError(
        `لا يمكن تمرير حالة الجودة "${forbiddenField}" من جهة المستدعي؛ يتم احتساب حالة جودة دفعة المواد الخام حصرًا من أدلة الفحص الفعلية.`,
        `Caller-supplied quality status field "${forbiddenField}" is forbidden; material lot quality status is computed exclusively from verified inspection evidence.`
      );
    }
  }
  if ('isOfficialRegulatoryStandard' in record && record.isOfficialRegulatoryStandard === true) {
    throw new MaterialQualityError(
      'UNSUPPORTED_REGULATORY_CLAIM',
      'لا يمكن الادعاء بأن فحص الاستلام الداخلي يمثل مواصفة تنظيمية رسمية بدون مرجع معتمد.',
      'Incoming material inspection records cannot assert isOfficialRegulatoryStandard=true without official certification.'
    );
  }
  if ('actorStatus' in record && record.actorStatus !== undefined && record.actorStatus !== 'local_unverified') {
    throw new QualityStateProtectionError(
      'حالة المراجع الموثقة مدعومة حاليًا فقط كـ "local_unverified".',
      'Actor authentication is not implemented; actorStatus must explicitly be "local_unverified".'
    );
  }
}

function parseDocumentedRequirementsColumn(
  raw: DocumentedMaterialRequirement[] | string
): CanonicalPolicyRequirementRecord[] {
  const parsedValue = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const validated = z.array(PersistedDocumentedMaterialRequirementSchema).min(1).parse(parsedValue);
  return validated.map((item) => ({
    ...item,
    requirementKind:
      item.requirementKind ?? (item.mandatory ? 'policy_mandatory' : 'supplemental'),
    policyId: item.policyId ?? null,
    policyVersion: item.policyVersion ?? null,
    policyProvenance: item.policyProvenance ?? INTERNAL_POLICY_PROVENANCE,
  }));
}

export function mapMaterialLotInspectionRow(
  row: MaterialLotInspectionSqlRow
): MaterialLotInspectionRecord {
  if (row.actor_status !== 'local_unverified') {
    throw new ConfirmedTransactionFailureError(
      `Invalid persisted actor_status "${row.actor_status}" on material_lot_inspections "${row.id}".`,
      false
    );
  }
  if (row.is_official_regulatory_standard !== false) {
    throw new ConfirmedTransactionFailureError(
      `Invalid persisted is_official_regulatory_standard=true on material_lot_inspections "${row.id}".`,
      false
    );
  }

  const inspectionDate = toDateOnlyString(
    row.inspection_date,
    'material_lot_inspections.inspection_date'
  );
  const createdAt = toTimestamptzIsoString(
    row.created_at,
    'material_lot_inspections.created_at'
  );
  const documentedRequirements = parseDocumentedRequirementsColumn(row.documented_requirements);
  const mandatoryRequirements = documentedRequirements.filter(
    (r) => r.requirementKind === 'policy_mandatory'
  );
  const supplementalRequirements = documentedRequirements.filter(
    (r) => r.requirementKind === 'supplemental'
  );

  return {
    id: row.id,
    tenantId: row.tenant_id,
    materialLotId: row.material_lot_id,
    materialId: row.material_id,
    supplierId: row.supplier_id,
    inspectionDate,
    inspectionObservationDate: inspectionDate,
    approvalRecordedAt: row.computed_quality_status === 'passed' ? createdAt : null,
    reviewerLabel: row.reviewer_label,
    actorStatus: 'local_unverified',
    sourceProvenance: row.source_provenance,
    verificationState: row.verification_state,
    isOfficialRegulatoryStandard: false,
    documentedRequirements,
    mandatoryRequirements,
    supplementalRequirements,
    checks: IncomingMaterialChecksSchema.parse({
      visualAndPhysicalCheck: row.visual_and_physical_check,
      packagingAndSealCheck: row.packaging_and_seal_check,
      storageAndTemperatureCheck: row.storage_and_temperature_check,
      documentationAndCoaCheck: row.documentation_and_coa_check,
      traceabilityLabelCheck: row.traceability_label_check,
    }),
    evidenceSummary: row.evidence_summary,
    notes: row.notes,
    computedQualityStatus: row.computed_quality_status,
    reinspectionOfInspectionId: row.reinspection_of_inspection_id,
    correctiveResolutionEvidence: row.corrective_resolution_evidence,
    revision: Number(row.revision),
    createdAt,
    updatedAt: toTimestamptzIsoString(row.updated_at, 'material_lot_inspections.updated_at'),
  };
}

export function findUnresolvedFailedInspections<
  T extends Pick<MaterialLotInspectionRecord, 'id' | 'computedQualityStatus' | 'reinspectionOfInspectionId'>,
>(inspections: T[]): T[] {
  const byId = new Map(inspections.map((item) => [item.id, item]));
  const resolvedFailureIds = new Set<string>();

  for (const item of inspections) {
    if (item.computedQualityStatus === 'passed' && item.reinspectionOfInspectionId) {
      let currentId: string | null = item.reinspectionOfInspectionId;
      const visited = new Set<string>();
      while (currentId && !visited.has(currentId)) {
        visited.add(currentId);
        resolvedFailureIds.add(currentId);
        const parent = byId.get(currentId);
        currentId = parent?.reinspectionOfInspectionId ?? null;
      }
    }
  }

  return inspections.filter(
    (item) => item.computedQualityStatus === 'failed' && !resolvedFailureIds.has(item.id)
  );
}

function isConfirmedMaterialQualityError(err: unknown): boolean {
  return (
    err instanceof CrossTenantReferenceError ||
    err instanceof MaterialQualityError ||
    err instanceof QualityStateProtectionError ||
    err instanceof ExactQuantityValidationError ||
    err instanceof DateIntegrityError ||
    err instanceof z.ZodError
  );
}

/**
 * Transactional Raw Material Quality Service (V28).
 *
 * Enforces:
 * - Tenant-scoped material lot inspections (`material_lot_inspections`)
 * - Documented internal incoming inspection requirements & check results
 * - Calendar inspection date (`>= receipt_date`), source provenance, reviewer label,
 *   and explicit `actorStatus = 'local_unverified'`
 * - Deterministic server-side computation of `computedQualityStatus` (never trusts
 *   caller-supplied `passed` overrides; rejects missing/contradictory evidence)
 * - Row locking (`material_lots FOR UPDATE`, `raw_materials FOR SHARE`, `suppliers FOR SHARE`)
 * - Full preservation of prior inspection history and blocking automatic release of prior
 *   `'failed'` lots without documented corrective re-inspection resolution
 * - Atomic persistence of inspection record, `material_lots.quality_status`, and
 *   `audit_events` inside one verified transaction (`runManagedQualityTransaction`)
 */
export class MaterialQualityService {
  private readonly db: DatabaseConnection;

  constructor(db: DatabaseConnection) {
    this.db = db;
  }

  async listInspectionsForMaterialLot(
    tenantId: string,
    materialLotId: string,
    client?: Queryable
  ): Promise<MaterialLotInspectionRecord[]> {
    const safeTenantId = TraceabilityIdentifierSchema.parse(tenantId);
    const safeLotId = TraceabilityIdentifierSchema.parse(materialLotId);
    const exec: Queryable = client ?? this.db;

    const res = await exec.query<MaterialLotInspectionSqlRow>(
      `SELECT
         id, tenant_id, material_lot_id, material_id, supplier_id,
         inspection_date::text AS inspection_date,
         reviewer_label, actor_status, source_provenance, verification_state,
         is_official_regulatory_standard, documented_requirements,
         visual_and_physical_check, packaging_and_seal_check,
         storage_and_temperature_check, documentation_and_coa_check,
         traceability_label_check, evidence_summary, notes,
         computed_quality_status, reinspection_of_inspection_id,
         corrective_resolution_evidence, revision::text, created_at, updated_at
       FROM material_lot_inspections
       WHERE tenant_id = $1 AND material_lot_id = $2
       ORDER BY inspection_date ASC, created_at ASC, id ASC`,
      [safeTenantId, safeLotId]
    );

    return res.rows.map((row) => mapMaterialLotInspectionRow(row));
  }

  async recordMaterialLotInspection(
    input: RecordMaterialLotInspectionInput
  ): Promise<RecordMaterialLotInspectionResult> {
    assertNoCallerSuppliedQualityStatus(input);
    const parsed = RecordMaterialLotInspectionSchema.parse(input);

    // 1. Validate strict calendar date
    const inspectionDay = parseDateOnlyToDayNumber(parsed.inspectionDate);
    if (inspectionDay === null) {
      throw new DateIntegrityError(
        `Invalid material inspection date "${parsed.inspectionDate}". Expected valid YYYY-MM-DD calendar date.`
      );
    }

    // 2. Reject missing evidence summary
    const trimmedEvidence = parsed.evidenceSummary.trim();
    if (trimmedEvidence.length < 3) {
      throw new MaterialQualityError(
        'MISSING_INSPECTION_EVIDENCE',
        'يلزم توثيق ملخص أدلة الفحص الفعلي (3 أحرف على الأقل) قبل تسجيل تقييم دفعة المواد الخام.',
        'Documented inspection evidenceSummary (at least 3 characters) is required; missing evidence blocks inspection approval.'
      );
    }

    // 3. Reject duplicate requirement IDs
    const seenReqIds = new Set<string>();
    for (const req of parsed.documentedRequirements) {
      const key = req.id.trim().toLowerCase();
      if (seenReqIds.has(key)) {
        throw new MaterialQualityError(
          'DUPLICATE_REQUIREMENT_ID',
          `معرف متطلب الفحص "${req.id}" مكرر داخل نفس سجل الفحص.`,
          `Duplicate documented requirement ID "${req.id}" within the same inspection.`
        );
      }
      seenReqIds.add(key);
    }

    // 4. Reject purely 'na' incoming checks with zero positive/negative observation
    const checkValues = Object.values(parsed.checks);
    const hasPassCheck = checkValues.includes('pass');
    const hasFailCheck = checkValues.includes('fail');
    const allChecksNa = checkValues.every((v) => v === 'na');
    if (allChecksNa) {
      throw new MaterialQualityError(
        'NO_SUBSTANTIVE_INSPECTION_EVIDENCE',
        'لا يمكن تسجيل فحص جودة مواد خام عندما تكون جميع البنود "لا ينطبق" دون أي فحص فعلي.',
        'Incoming material inspection cannot mark every check as "na" with zero substantive pass or fail observations.'
      );
    }

    // 5. Reject contradictory verificationState vs fail/evidence outcomes
    if (parsed.verificationState === 'missing_evidence' && hasPassCheck && !hasFailCheck && checkValues.every((v) => v === 'pass')) {
      throw new MaterialQualityError(
        'CONTRADICTORY_EVIDENCE_STATE',
        'حالة التحقق "missing_evidence" تتعارض مع الادعاء باستيفاء جميع بنود الفحص بالكامل.',
        'Verification state "missing_evidence" contradicts claiming all checks passed.'
      );
    }

    if (
      parsed.reinspectionOfInspectionId &&
      (!parsed.correctiveResolutionEvidence || parsed.correctiveResolutionEvidence.trim().length < 5)
    ) {
      throw new MaterialQualityError(
        'MISSING_CORRECTIVE_RESOLUTION_EVIDENCE',
        'يلزم توثيق دليل الإجراء التصحيحي (5 أحرف على الأقل) عند تسجيل إعادة فحص لمعالجة فشل سابق.',
        'Corrective resolution evidence (at least 5 characters) is required when linking a reinspection to a prior failed inspection.'
      );
    }

    return runManagedQualityTransaction(
      this.db,
      'Material quality inspection',
      async (tx) => {
        // 6. Lock material lot FOR UPDATE BEFORE reading history or evaluating status
        const lotRes = await tx.query<MaterialLotSqlRow>(
          `SELECT
             id, tenant_id, material_id, supplier_id, lot_number,
             receipt_date::text AS receipt_date, expiration_date::text AS expiration_date,
             quantity_received::text, quantity_received_raw, quantity_received_canonical, quantity_received_scale, quantity_received_atomic::text,
             quantity_remaining::text, quantity_remaining_raw, quantity_remaining_canonical, quantity_remaining_scale, quantity_remaining_atomic::text,
             unit, storage_location, quality_status, notes, lifecycle_state, revision::text, created_at, updated_at
           FROM material_lots
           WHERE tenant_id = $1 AND id = $2
           FOR UPDATE`,
          [parsed.tenantId, parsed.materialLotId]
        );
        if (lotRes.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Material lot "${parsed.materialLotId}" does not exist within tenant "${parsed.tenantId}".`
          );
        }

        const lotRow = lotRes.rows[0];
        const materialRepo = new PostgresMaterialRepository(tx);
        // Verify stored lot integrity before proceeding
        const lockedLot = materialRepo.mapMaterialLotRow(lotRow);

        if (lockedLot.lifecycleState !== 'active') {
          throw new MaterialQualityError(
            'INACTIVE_MATERIAL_LOT',
            `لا يمكن فحص أو تعديل حالة الجودة لدفعة مواد خام غير نشطة (${lockedLot.lifecycleState}).`,
            `Cannot inspect or approve non-active material lot "${lockedLot.id}" (lifecycleState="${lockedLot.lifecycleState}").`
          );
        }

        // 7. Lock raw material & supplier FOR SHARE to prevent concurrent archiving / cross-tenant tampering
        const matRes = await tx.query<{
          id: string;
          category?: string;
          lifecycle_state: string;
        }>(
          'SELECT id, category, lifecycle_state FROM raw_materials WHERE tenant_id = $1 AND id = $2 FOR SHARE',
          [parsed.tenantId, lockedLot.materialId]
        );
        if (matRes.rows.length === 0 || matRes.rows[0].lifecycle_state !== 'active') {
          throw new MaterialQualityError(
            'INACTIVE_OR_MISSING_MATERIAL',
            'المادة الخام المرتبطة بالدفعة غير موجودة أو غير نشطة.',
            `Referenced raw material "${lockedLot.materialId}" is missing or inactive.`
          );
        }

        const supRes = await tx.query<{
          id: string;
          lifecycle_state: string;
        }>(
          'SELECT id, lifecycle_state FROM suppliers WHERE tenant_id = $1 AND id = $2 FOR SHARE',
          [parsed.tenantId, lockedLot.supplierId]
        );
        if (supRes.rows.length === 0 || supRes.rows[0].lifecycle_state !== 'active') {
          throw new MaterialQualityError(
            'INACTIVE_OR_MISSING_SUPPLIER',
            'المورد المرتبط بدفعة المواد الخام غير موجود أو غير نشط.',
            `Referenced supplier "${lockedLot.supplierId}" is missing or inactive.`
          );
        }

        // 7b. FT-097: Resolve and enforce server-controlled, versioned internal inspection policy
        const policyResolution = resolveInternalMaterialInspectionPolicy(matRes.rows[0].category);
        const policyOutcome = validateAndEnforceMaterialInspectionPolicy({
          requirements: parsed.documentedRequirements,
          policyResolution,
          requestedPolicyId: parsed.policyId,
          requestedPolicyVersion: parsed.policyVersion,
        });

        // 8. Validate chronology relative to lot receipt_date and expiration_date
        const receiptDateStr = toDateOnlyString(lotRow.receipt_date, 'material_lots.receipt_date');
        const receiptDay = parseDateOnlyToDayNumber(receiptDateStr);
        if (receiptDay === null) {
          throw new DateIntegrityError(
            `Material lot "${lockedLot.id}" has invalid receipt_date "${receiptDateStr}".`
          );
        }
        if (inspectionDay < receiptDay) {
          throw new MaterialQualityError(
            'INSPECTION_BEFORE_RECEIPT',
            `تاريخ فحص المواد الخام (${parsed.inspectionDate}) يسبق تاريخ استلام الدفعة (${receiptDateStr}).`,
            `Material inspection date (${parsed.inspectionDate}) cannot precede lot receipt date (${receiptDateStr}).`
          );
        }

        const expirationDateStr = toOptionalDateOnlyString(
          lotRow.expiration_date,
          'material_lots.expiration_date'
        );
        const expirationDay =
          expirationDateStr !== null ? parseDateOnlyToDayNumber(expirationDateStr) : null;
        if (expirationDateStr !== null && (expirationDay === null || expirationDay < receiptDay)) {
          throw new DateIntegrityError(
            `Material lot "${lockedLot.id}" has invalid expiration_date "${expirationDateStr}" relative to receipt_date "${receiptDateStr}".`
          );
        }

        // 9. Prevent duplicate inspection ID within tenant
        const dupRes = await tx.query<{ id: string }>(
          'SELECT id FROM material_lot_inspections WHERE tenant_id = $1 AND id = $2',
          [parsed.tenantId, parsed.id]
        );
        if (dupRes.rows.length > 0) {
          throw new MaterialQualityError(
            'DUPLICATE_MATERIAL_INSPECTION_ID',
            `معرف فحص المواد الخام "${parsed.id}" مستخدم مسبقًا.`,
            `Material inspection ID "${parsed.id}" already exists within tenant "${parsed.tenantId}".`
          );
        }

        // 10. Read full inspection history for this lot (preserving prior records)
        const priorInspections = await this.listInspectionsForMaterialLot(
          parsed.tenantId,
          parsed.materialLotId,
          tx
        );

        // 10b. FT-096: Prevent backdated inspections from silently overwriting newer quality decisions
        let latestPriorDay: number | null = null;
        let latestPriorDateStr = '';
        for (const prior of priorInspections) {
          const priorDay = parseDateOnlyToDayNumber(prior.inspectionDate);
          if (priorDay === null) {
            throw new DateIntegrityError(
              `Historical material lot inspection "${prior.id}" has invalid inspection_date "${prior.inspectionDate}".`
            );
          }
          if (latestPriorDay === null || priorDay > latestPriorDay) {
            latestPriorDay = priorDay;
            latestPriorDateStr = prior.inspectionDate;
          }
        }
        if (latestPriorDay !== null && inspectionDay < latestPriorDay) {
          throw new MaterialQualityError(
            'BACKDATED_INSPECTION_FORBIDDEN',
            `تاريخ الفحص (${parsed.inspectionDate}) أقدم من أحدث قرار فحص مسجل للدفعة (${latestPriorDateStr}) ولا يمكنه استبدال القرارات الأحدث.`,
            `Backdated material inspection date (${parsed.inspectionDate}) precedes newer recorded inspection (${latestPriorDateStr}) and cannot overwrite newer quality decisions.`
          );
        }

        const unresolvedFailures = findUnresolvedFailedInspections(priorInspections);

        if (parsed.reinspectionOfInspectionId) {
          if (parsed.reinspectionOfInspectionId === parsed.id) {
            throw new MaterialQualityError(
              'SELF_REINSPECTION_FORBIDDEN',
              'لا يمكن ربط الفحص بنفسه كإعادة فحص.',
              'Inspection cannot reference itself as reinspectionOfInspectionId.'
            );
          }
          const referencedPrior = priorInspections.find(
            (item) => item.id === parsed.reinspectionOfInspectionId
          );
          if (!referencedPrior) {
            const otherLotRes = await tx.query<{ id: string }>(
              'SELECT id FROM material_lot_inspections WHERE tenant_id = $1 AND id = $2',
              [parsed.tenantId, parsed.reinspectionOfInspectionId]
            );
            if (otherLotRes.rows.length === 0) {
              throw new CrossTenantReferenceError(
                `Referenced prior inspection "${parsed.reinspectionOfInspectionId}" does not exist within tenant "${parsed.tenantId}".`
              );
            }
            throw new MaterialQualityError(
              'REINSPECTION_LOT_MISMATCH',
              `إعادة الفحص المرجعية "${parsed.reinspectionOfInspectionId}" لا تنتمي إلى دفعة المواد "${parsed.materialLotId}".`,
              `Referenced prior inspection "${parsed.reinspectionOfInspectionId}" does not belong to material lot "${parsed.materialLotId}".`
            );
          }
          if (referencedPrior.computedQualityStatus === 'passed') {
            throw new MaterialQualityError(
              'REINSPECTION_TARGET_NOT_FAILED',
              `الفحص المرجعي "${referencedPrior.id}" ناجح مسبقًا ولا يتطلب إعادة فحص تصحيحية.`,
              `Referenced inspection "${referencedPrior.id}" already passed and does not represent an unresolved nonconformance.`
            );
          }
          if (
            referencedPrior.computedQualityStatus === 'failed' &&
            !unresolvedFailures.some((f) => f.id === referencedPrior.id)
          ) {
            throw new MaterialQualityError(
              'REINSPECTION_ALREADY_RESOLVED',
              `الفحص الفاشل "${referencedPrior.id}" تم حله مسبقًا ولا يمكن إعادة ربطه لإغلاق إخفاقات أخرى مستقلة.`,
              `Failed inspection "${referencedPrior.id}" is already resolved and cannot be reused to clear other independent failures.`
            );
          }
          const priorDay = parseDateOnlyToDayNumber(referencedPrior.inspectionDate);
          if (priorDay !== null && inspectionDay < priorDay) {
            throw new MaterialQualityError(
              'REINSPECTION_BEFORE_PRIOR_FAILURE',
              `تاريخ إعادة الفحص (${parsed.inspectionDate}) يسبق تاريخ الفحص السابق (${referencedPrior.inspectionDate}).`,
              `Reinspection date (${parsed.inspectionDate}) cannot precede referenced prior inspection date (${referencedPrior.inspectionDate}).`
            );
          }
        }

        // 11. Deterministically compute individual inspection quality status from actual evidence + server policy
        const reqFails = policyOutcome.enforcedRequirements.some((r) => r.outcome === 'fail');
        const mandatoryReqUnchecked = policyOutcome.enforcedRequirements.some(
          (r) => r.mandatory && r.outcome === 'not_checked'
        );
        const mandatoryReqNa = policyOutcome.enforcedRequirements.some(
          (r) => r.mandatory && r.outcome === 'na'
        );
        const checkUnchecked = checkValues.includes('not_checked');
        const checkNa = checkValues.includes('na');
        const isExpiredOnInspection =
          expirationDay !== null && inspectionDay > expirationDay;

        let inspectionComputedStatus: MaterialLotQualityStatus;
        if (hasFailCheck || reqFails || isExpiredOnInspection) {
          inspectionComputedStatus = 'failed';
        } else if (parsed.verificationState === 'missing_evidence') {
          inspectionComputedStatus = 'missing_data';
        } else if (checkUnchecked || mandatoryReqUnchecked) {
          inspectionComputedStatus = 'pending_review';
        } else if (checkNa || mandatoryReqNa) {
          inspectionComputedStatus = 'conditional';
        } else if (policyOutcome.assessment.requiresReviewDueToMissingPolicy) {
          // FT-097: When no suitable internal policy exists, require review rather than auto-approving
          inspectionComputedStatus = 'pending_review';
        } else if (parsed.verificationState === 'pending_professional_review') {
          inspectionComputedStatus = 'pending_review';
        } else {
          // All 5 mandatory checks === 'pass', all mandatory policy requirements === 'pass',
          // zero requirement failures, active internal policy satisfied, verificationState === 'user_recorded',
          // non-empty evidence, not expired.
          inspectionComputedStatus = 'passed';
        }

        // 12. FT-095: Block automatic release of previously failed lots without corrective reinspection,
        // and evaluate ALL unresolved failures (including the proposed reinspection) before computing final lot quality status.
        if (
          inspectionComputedStatus === 'passed' &&
          (lockedLot.qualityStatus === 'failed' || unresolvedFailures.length > 0)
        ) {
          if (
            !parsed.reinspectionOfInspectionId ||
            !parsed.correctiveResolutionEvidence ||
            !unresolvedFailures.some((f) => f.id === parsed.reinspectionOfInspectionId)
          ) {
            throw new QualityStateProtectionError(
              `دفعة المواد الخام "${lockedLot.lotNumber}" سجلت فشلاً سابقًا في الجودة ولا يمكن اعتمادها تلقائيًا دون ربط إعادة فحص موثقة وتوثيق الإجراء التصحيحي.`,
              `Previously failed material lot "${lockedLot.lotNumber}" cannot be automatically released to "passed" without explicit corrective reinspection reference targeting an unresolved failure and documented resolution evidence.`
            );
          }
        }

        const remainingUnresolvedFailures = findUnresolvedFailedInspections([
          ...priorInspections,
          {
            id: parsed.id,
            computedQualityStatus: inspectionComputedStatus,
            reinspectionOfInspectionId: parsed.reinspectionOfInspectionId ?? null,
          },
        ]);

        const finalLotQualityStatus: MaterialLotQualityStatus =
          remainingUnresolvedFailures.length > 0 ? 'failed' : inspectionComputedStatus;

        // 13. Insert immutable material lot inspection row (preserving all prior history)
        const insertRes = await tx.query<MaterialLotInspectionSqlRow>(
          `INSERT INTO material_lot_inspections (
             id, tenant_id, material_lot_id, material_id, supplier_id,
             inspection_date, reviewer_label, actor_status, source_provenance,
             verification_state, is_official_regulatory_standard,
             documented_requirements,
             visual_and_physical_check, packaging_and_seal_check,
             storage_and_temperature_check, documentation_and_coa_check,
             traceability_label_check, evidence_summary, notes,
             computed_quality_status, reinspection_of_inspection_id,
             corrective_resolution_evidence
           )
           VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, 'local_unverified', $8,
             $9, FALSE,
             $10::jsonb,
             $11, $12,
             $13, $14,
             $15, $16, $17,
             $18, $19,
             $20
           )
           RETURNING
             id, tenant_id, material_lot_id, material_id, supplier_id,
             inspection_date::text AS inspection_date,
             reviewer_label, actor_status, source_provenance, verification_state,
             is_official_regulatory_standard, documented_requirements,
             visual_and_physical_check, packaging_and_seal_check,
             storage_and_temperature_check, documentation_and_coa_check,
             traceability_label_check, evidence_summary, notes,
             computed_quality_status, reinspection_of_inspection_id,
             corrective_resolution_evidence, revision::text, created_at, updated_at`,
          [
            parsed.id,
            parsed.tenantId,
            parsed.materialLotId,
            lockedLot.materialId,
            lockedLot.supplierId,
            parsed.inspectionDate,
            parsed.reviewerLabel,
            parsed.sourceProvenance,
            parsed.verificationState,
            JSON.stringify(policyOutcome.enforcedRequirements),
            parsed.checks.visualAndPhysicalCheck,
            parsed.checks.packagingAndSealCheck,
            parsed.checks.storageAndTemperatureCheck,
            parsed.checks.documentationAndCoaCheck,
            parsed.checks.traceabilityLabelCheck,
            trimmedEvidence,
            parsed.notes?.trim() ?? '',
            inspectionComputedStatus,
            parsed.reinspectionOfInspectionId ?? null,
            parsed.correctiveResolutionEvidence?.trim() ?? null,
          ]
        );

        if (insertRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert material lot inspection "${parsed.id}": expected 1 returned row, got ${insertRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        const persistedInspection = mapMaterialLotInspectionRow(insertRes.rows[0]);
        if (
          persistedInspection.id !== parsed.id ||
          persistedInspection.tenantId !== parsed.tenantId ||
          persistedInspection.inspectionDate !== parsed.inspectionDate ||
          persistedInspection.computedQualityStatus !== inspectionComputedStatus ||
          persistedInspection.actorStatus !== 'local_unverified' ||
          persistedInspection.isOfficialRegulatoryStandard !== false ||
          persistedInspection.materialLotId !== parsed.materialLotId ||
          persistedInspection.materialId !== lockedLot.materialId ||
          persistedInspection.supplierId !== lockedLot.supplierId
        ) {
          throw new ConfirmedTransactionFailureError(
            `Inserted material lot inspection "${parsed.id}" returned from PostgreSQL does not match expected verified state.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        // 13b. FT-101: Distinguish caller inspection observation date vs authoritative DB recording timestamp.
        // Do not fabricate timestamps; reject impossible future observation dates beyond DB NOW().
        const recordedUtcDate = persistedInspection.createdAt.slice(0, 10);
        const recordedUtcDay = parseDateOnlyToDayNumber(recordedUtcDate);
        if (recordedUtcDay === null) {
          throw new DateIntegrityError(
            `Material lot inspection "${parsed.id}" returned invalid created_at UTC date "${recordedUtcDate}".`
          );
        }
        if (inspectionDay > recordedUtcDay) {
          throw new MaterialQualityError(
            'FUTURE_INSPECTION_CHRONOLOGY_UNVERIFIED',
            `تاريخ الملاحظة المدخل (${parsed.inspectionDate}) يقع بعد تاريخ التسجيل الفعلي في النظام (${recordedUtcDate}) ولا يمكن إثبات تسلسله الزمني.`,
            `Caller-provided inspection observation date (${parsed.inspectionDate}) falls after actual recording UTC date (${recordedUtcDate}); chronology cannot be established.`
          );
        }

        const isRetroactiveObservation = inspectionDay < recordedUtcDay;
        const chronologyAssessment: MaterialInspectionChronologyAssessment = {
          inspectionObservationDate: parsed.inspectionDate,
          actualRecordingTimestamp: persistedInspection.createdAt,
          actualRecordingUtcDate: recordedUtcDate,
          approvalRecordedAt:
            finalLotQualityStatus === 'passed' ? persistedInspection.createdAt : null,
          isRetroactiveObservation,
          chronologyEstablished: inspectionDay === recordedUtcDay,
        };

        // 14. Update material lot quality_status inside the same locked transaction
        const updateLotRes = await tx.query<MaterialLotSqlRow>(
          `UPDATE material_lots
           SET quality_status = $3,
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $1 AND id = $2
           RETURNING
             id, tenant_id, material_id, supplier_id, lot_number,
             receipt_date::text AS receipt_date, expiration_date::text AS expiration_date,
             quantity_received::text, quantity_received_raw, quantity_received_canonical, quantity_received_scale, quantity_received_atomic::text,
             quantity_remaining::text, quantity_remaining_raw, quantity_remaining_canonical, quantity_remaining_scale, quantity_remaining_atomic::text,
             unit, storage_location, quality_status, notes, lifecycle_state, revision::text, created_at, updated_at`,
          [parsed.tenantId, parsed.materialLotId, finalLotQualityStatus]
        );

        if (updateLotRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to update material lot "${parsed.materialLotId}" quality status: expected 1 updated row, got ${updateLotRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        const updatedLot = materialRepo.mapMaterialLotRow(updateLotRes.rows[0]);
        if (
          updatedLot.id !== lockedLot.id ||
          updatedLot.tenantId !== lockedLot.tenantId ||
          updatedLot.materialId !== lockedLot.materialId ||
          updatedLot.supplierId !== lockedLot.supplierId ||
          updatedLot.lifecycleState !== lockedLot.lifecycleState ||
          updatedLot.qualityStatus !== finalLotQualityStatus
        ) {
          throw new ConfirmedTransactionFailureError(
            `Updated material lot "${parsed.materialLotId}" returned unexpected identity, lifecycle or quality state.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        // 15. Persist atomic audit_events with explicit local_unverified actorStatus, policy provenance, & chronology
        const qualityRepo = new PostgresQualityRepository(this.db);
        const auditEvents: PersistedAuditEventRecord[] = [];

        const inspectionAuditEv = createAuditEvent({
          entityType: 'material_inspection',
          entityId: persistedInspection.id,
          operationType: 'create',
          actorLabel: parsed.reviewerLabel,
          reason: `Recorded incoming material lot inspection (${inspectionComputedStatus}; final lot status: ${finalLotQualityStatus}) for lot "${lockedLot.lotNumber}" via source "${parsed.sourceProvenance}" (policy: ${policyOutcome.assessment.policyId ?? 'no_suitable_policy'}@${policyOutcome.assessment.policyVersion ?? 'none'}; observationDate: ${parsed.inspectionDate}; recordedAt: ${persistedInspection.createdAt}${isRetroactiveObservation ? '; retroactive_observation' : ''})`,
          changes: [
            {
              field: 'computedQualityStatus',
              before: null,
              after: inspectionComputedStatus,
            },
            {
              field: 'finalLotQualityStatus',
              before: lockedLot.qualityStatus,
              after: finalLotQualityStatus,
            },
            {
              field: 'policyProvenance',
              before: null,
              after: `${policyOutcome.assessment.policyProvenance}:${policyOutcome.assessment.policyId ?? 'none'}@${policyOutcome.assessment.policyVersion ?? 'none'}`,
            },
            {
              field: 'chronology',
              before: null,
              after: `observation=${parsed.inspectionDate};recordedAt=${persistedInspection.createdAt};retroactive=${String(isRetroactiveObservation)}`,
            },
          ],
        });
        const persistedInspectionAudit = await qualityRepo.appendAuditEventRecord(
          parsed.tenantId,
          inspectionAuditEv,
          tx
        );
        auditEvents.push(persistedInspectionAudit);

        if (lockedLot.qualityStatus !== finalLotQualityStatus) {
          const lotAuditEv = createAuditEvent({
            entityType: 'material_lot',
            entityId: lockedLot.id,
            operationType: 'correct',
            actorLabel: parsed.reviewerLabel,
            reason: `Material lot quality status transitioned from "${lockedLot.qualityStatus}" to "${finalLotQualityStatus}" based on inspection "${persistedInspection.id}" (recordedAt: ${persistedInspection.createdAt})`,
            changes: [
              {
                field: 'qualityStatus',
                before: lockedLot.qualityStatus,
                after: finalLotQualityStatus,
              },
            ],
          });
          const persistedLotAudit = await qualityRepo.appendAuditEventRecord(
            parsed.tenantId,
            lotAuditEv,
            tx
          );
          auditEvents.push(persistedLotAudit);
        }

        return {
          inspection: {
            ...persistedInspection,
            approvalRecordedAt: chronologyAssessment.approvalRecordedAt,
          },
          updatedLot,
          previousQualityStatus: lockedLot.qualityStatus,
          computedQualityStatus: finalLotQualityStatus,
          finalLotQualityStatus,
          unresolvedFailureIds: remainingUnresolvedFailures.map((f) => f.id),
          policyAssessment: policyOutcome.assessment,
          mandatoryRequirements: policyOutcome.assessment.mandatoryRequirements,
          supplementalRequirements: policyOutcome.assessment.supplementalRequirements,
          inspectionObservationDate: parsed.inspectionDate,
          approvalRecordedAt: chronologyAssessment.approvalRecordedAt,
          chronologyAssessment,
          priorInspectionsCount: priorInspections.length,
          auditEvent: persistedInspectionAudit,
          auditEvents,
          releaseAuthority: createReleaseAuthorityAssessment(),
        };
      },
      {
        passthroughError: isConfirmedMaterialQualityError,
        wrapUnrecognizedPreCommitError: true,
        mapPreCommitError: (err) => {
          const classified = classifyDatabaseError(err);
          if (classified.pgCode === '23503') {
            return new CrossTenantReferenceError(
              'Database rejected material quality inspection due to missing or cross-tenant reference.'
            );
          }
          if (classified.pgCode === '23505') {
            return new MaterialQualityError(
              'DUPLICATE_MATERIAL_INSPECTION_ID',
              'معرف فحص المواد الخام مستخدم مسبقًا داخل هذه المنشأة.',
              'Material lot inspection ID already exists within this tenant.'
            );
          }
          return new ConfirmedTransactionFailureError(classified.message, true, classified.pgCode, {
            reconciliationRequired: false,
            canAutoRetry: true,
            originalError: err,
          });
        },
      }
    );
  }
}
