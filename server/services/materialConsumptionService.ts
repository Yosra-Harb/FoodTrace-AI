import { z } from 'zod';
import { resolveVerifiedDatabaseCalendar } from '../utils/chronology';
import { DateOnlySchema } from '../../src/domain/validation';
import { createAuditEvent } from '../../src/domain/auditTrail';
import {
  parseDateOnlyToDayNumber,
  parseIsoTimestampWithTimezone,
  resolveTimestampCalendarDate,
} from '../../src/utils/date';
import {
  formatAtomicBigIntToDecimalString,
  getUnitPrecisionPolicy,
} from '../../src/domain/batchIntegrity';
import type { BatchUnit } from '../../src/types';
import {
  classifyDatabaseError,
  type DatabaseConnection,
} from '../database/pool';
import {
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  TraceabilityIdentifierSchema,
} from './batchTransactionService';
import {
  computeCanonicalDecimalScale,
  ExactQuantityValidationError,
  prepareQuantityForPostgres,
  reconstructAndVerifyPostgresQuantity,
} from './decimalValidationService';
import {
  PostgresMaterialRepository,
  type BatchConsumptionRecord,
  type BatchConsumptionSqlRow,
  type MaterialLotQualityStatus,
  type MaterialLotRecord,
  type MaterialLotSqlRow,
} from '../repositories/materialRepository';
import {
  PostgresQualityRepository,
  runManagedQualityTransaction,
} from '../repositories/qualityRepository';
import {
  DateIntegrityError,
  toDateOnlyString,
  toOptionalDateOnlyString,
} from '../utils/postgresDate';
import {
  findUnresolvedFailedInspections,
  mapMaterialLotInspectionRow,
  type MaterialLotInspectionRecord,
  type MaterialLotInspectionSqlRow,
} from './materialQualityService';
import {
  NO_SUITABLE_POLICY_PROVENANCE,
  resolveInternalMaterialInspectionPolicy,
  validateAndEnforceMaterialInspectionPolicy,
} from './materialInspectionPolicy';

export const CreateConsumptionInputSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  batchId: TraceabilityIdentifierSchema,
  materialLotId: TraceabilityIdentifierSchema,
  quantityConsumed: z.union([z.string(), z.number()]),
  unit: z.enum(['mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons']),
  consumptionDate: DateOnlySchema,
  consumptionOccurredAt: z.string().trim().min(1).optional(),
  consumptionTimezone: z.string().trim().min(1).optional(),
  notes: z.string().nullable().optional(),
  actorLabel: z.string().optional(),
});

export interface RecordConsumptionInput {
  id: string;
  tenantId: string;
  batchId: string;
  materialLotId: string;
  quantityConsumed: string | number;
  unit: 'mg' | 'g' | 'kg' | 'ml' | 'l' | 'units' | 'cartons';
  consumptionDate: string;
  consumptionOccurredAt?: string;
  consumptionTimezone?: string;
  notes?: string | null;
  actorLabel?: string;
}

export interface ConsumptionChronologySummary {
  inspectionObservationDate: string;
  approvalInspectionId: string;
  approvalRecordedAt: string;
  consumptionDate: string;
  consumptionOccurredAt: string | null;
  consumptionTimezone: string | null;
  consumptionRecordedAt: string;
}

export interface RecordConsumptionResult {
  consumption: BatchConsumptionRecord;
  updatedLot: MaterialLotRecord;
  chronology?: ConsumptionChronologySummary;
}

export class MaterialConsumptionError extends Error {
  readonly code: string;
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly messageAr: string;
  readonly messageEn: string;

  constructor(code: string, messageAr: string, messageEn: string) {
    super(`${code}: ${messageEn}`);
    this.name = 'MaterialConsumptionError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
  }
}

/**
 * Service for transactional recording of raw material consumption by production batches.
 * Enforces row-level locking (`SELECT ... FOR UPDATE` / `FOR SHARE`), exact BigInt stock
 * calculation with canonical scale, strict calendar dates, approved quality checks,
 * pre-COMMIT row verification, verified BEGIN/COMMIT/ROLLBACK outcomes, and atomic audit logging.
 */
export class MaterialConsumptionService {
  private readonly db: DatabaseConnection;

  constructor(db: DatabaseConnection) {
    this.db = db;
  }

  async recordConsumption(input: RecordConsumptionInput): Promise<RecordConsumptionResult> {
    const parsed = CreateConsumptionInputSchema.parse(input);
    const consumptionDay = parseDateOnlyToDayNumber(parsed.consumptionDate);
    if (consumptionDay === null) {
      throw new DateIntegrityError(
        `Invalid consumption date "${parsed.consumptionDate}". Expected valid YYYY-MM-DD calendar date.`
      );
    }

    let consumptionOccurredNs: bigint | null = null;
    let resolvedConsumptionTimezone: string | null = null;

    if (parsed.consumptionTimezone !== undefined) {
      const tzPolicyCheck = resolveTimestampCalendarDate(
        '2026-06-01T00:00:00.000Z',
        parsed.consumptionTimezone
      );
      if (!tzPolicyCheck.ok) {
        throw new DateIntegrityError(
          `Invalid consumptionTimezone "${parsed.consumptionTimezone}": ${tzPolicyCheck.reason}`
        );
      }
      resolvedConsumptionTimezone = tzPolicyCheck.timezonePolicy;
    }

    if (parsed.consumptionOccurredAt !== undefined) {
      const resolvedOcc = resolveTimestampCalendarDate(
        parsed.consumptionOccurredAt,
        parsed.consumptionTimezone
      );
      if (!resolvedOcc.ok) {
        throw new DateIntegrityError(
          `Invalid consumptionOccurredAt "${parsed.consumptionOccurredAt}": ${resolvedOcc.reason}`
        );
      }
      if (resolvedOcc.localDate !== parsed.consumptionDate) {
        throw new DateIntegrityError(
          `consumptionOccurredAt "${parsed.consumptionOccurredAt}" resolves to "${resolvedOcc.localDate}" under timezone policy "${resolvedOcc.timezonePolicy}", which conflicts with consumptionDate "${parsed.consumptionDate}".`
        );
      }
      consumptionOccurredNs = resolvedOcc.epochNs;
      resolvedConsumptionTimezone = resolvedOcc.timezonePolicy;
    }

    const validatedQty = prepareQuantityForPostgres(
      parsed.quantityConsumed,
      parsed.unit,
      'distribution'
    );

    const consumedAtomic = BigInt(validatedQty.contract.atomicValue);
    if (consumedAtomic <= 0n) {
      throw new MaterialConsumptionError(
        'INVALID_CONSUMPTION_QUANTITY',
        'يجب أن تكون كمية الاستهلاك أكبر من صفر',
        'Consumption quantity must be greater than zero.'
      );
    }

    return runManagedQualityTransaction(
      this.db,
      'Material consumption',
      async (tx) => {
        // 1. Lock production batch FOR UPDATE and verify tenant ownership and active lifecycle state
        const batchRes = await tx.query<{
          id: string;
          tenant_id: string;
          lifecycle_state: string;
        }>(
          'SELECT id, tenant_id, lifecycle_state FROM batches WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
          [parsed.tenantId, parsed.batchId]
        );
        if (batchRes.rows.length === 0) {
          throw new CrossTenantReferenceError(
            `Batch "${parsed.batchId}" does not exist within tenant "${parsed.tenantId}".`
          );
        }
        if (batchRes.rows[0].lifecycle_state !== 'active') {
          throw new MaterialConsumptionError(
            'ARCHIVED_BATCH',
            'لا يمكن تسجيل استهلاك لدفعة إنتاج غير نشطة أو مؤرشفة',
            'Cannot record consumption for a non-active or archived production batch.'
          );
        }

        // 2. Lock material lot FOR UPDATE
        const lotRes = await tx.query<{
          id: string;
          tenant_id: string;
          material_id: string;
          supplier_id: string;
          lot_number: string;
          receipt_date: string | Date;
          expiration_date: string | Date | null;
          quantity_received: string;
          quantity_received_raw: string;
          quantity_received_canonical: string;
          quantity_received_scale: number;
          quantity_received_atomic: string;
          quantity_remaining: string;
          quantity_remaining_raw: string;
          quantity_remaining_canonical: string;
          quantity_remaining_scale: number;
          quantity_remaining_atomic: string;
          unit: string;
          storage_location: string;
          quality_status: MaterialLotQualityStatus;
          notes: string | null;
          lifecycle_state: 'active' | 'archived' | 'depleted';
          revision: string;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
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
        if (lotRow.lifecycle_state !== 'active') {
          throw new MaterialConsumptionError(
            'ARCHIVED_OR_BLOCKED_LOT',
            `دفعة المواد الخام "${lotRow.lot_number}" غير نشطة ولا يمكن استهلاكها.`,
            `Material lot "${lotRow.lot_number}" is not active and cannot be consumed.`
          );
        }

        // Strict material quality approval gate: only 'passed' may be consumed
        if (lotRow.quality_status !== 'passed') {
          throw new MaterialConsumptionError(
            'UNAPPROVED_MATERIAL_LOT',
            `دفعة المواد الخام بحالة جودة "${lotRow.quality_status}" ولا يمكن استهلاكها قبل الاعتماد الكامل.`,
            `Material lot quality status "${lotRow.quality_status}" does not permit consumption; only "passed" lots are eligible.`
          );
        }

        if (lotRow.unit !== parsed.unit) {
          throw new MaterialConsumptionError(
            'INCOMPATIBLE_MATERIAL_UNIT',
            `وحدة القياس "${parsed.unit}" لا تتطابق مع وحدة دفعة المواد الخام "${lotRow.unit}".`,
            `Unit "${parsed.unit}" is incompatible with material lot unit "${lotRow.unit}".`
          );
        }

        // 3. Lock and validate raw material (FOR SHARE prevents concurrent archiving)
        const matRes = await tx.query<{
          id: string;
          supplier_id: string;
          unit?: string;
          category?: string;
          lifecycle_state: string;
        }>(
          'SELECT id, supplier_id, unit, category, lifecycle_state FROM raw_materials WHERE tenant_id = $1 AND id = $2 FOR SHARE',
          [parsed.tenantId, lotRow.material_id]
        );
        if (matRes.rows.length === 0 || matRes.rows[0].lifecycle_state !== 'active') {
          throw new MaterialConsumptionError(
            'INACTIVE_OR_MISSING_MATERIAL',
            'المادة الخام غير موجودة أو غير نشطة',
            'Raw material is missing or inactive.'
          );
        }
        if (matRes.rows[0].unit && matRes.rows[0].unit !== lotRow.unit) {
          throw new MaterialConsumptionError(
            'INCOMPATIBLE_MATERIAL_UNIT',
            `وحدة دفعة المواد الخام "${lotRow.unit}" لا تتطابق مع وحدة المادة الخام "${matRes.rows[0].unit}".`,
            `Material lot unit "${lotRow.unit}" does not match raw material unit "${matRes.rows[0].unit}".`
          );
        }

        // 4. Lock and validate supplier (FOR SHARE prevents concurrent archiving)
        const supRes = await tx.query<{ id: string; lifecycle_state: string }>(
          'SELECT id, lifecycle_state FROM suppliers WHERE tenant_id = $1 AND id = $2 FOR SHARE',
          [parsed.tenantId, lotRow.supplier_id]
        );
        if (supRes.rows.length === 0 || supRes.rows[0].lifecycle_state !== 'active') {
          throw new MaterialConsumptionError(
            'INACTIVE_OR_MISSING_SUPPLIER',
            'المورد غير موجود أو غير نشط',
            'Supplier is missing or inactive.'
          );
        }
        if (lotRow.supplier_id !== matRes.rows[0].supplier_id) {
          throw new MaterialConsumptionError(
            'INVALID_SUPPLIER_RELATIONSHIP',
            'علاقة المورد بالمادة الخام غير صالحة',
            'Invalid supplier and raw material relationship.'
          );
        }

        // 5. Explicit calendar date validation (never fall back to 0)
        const receiptDateStr = toDateOnlyString(lotRow.receipt_date, 'material_lots.receipt_date');
        const receiptDay = parseDateOnlyToDayNumber(receiptDateStr);
        if (receiptDay === null) {
          throw new DateIntegrityError(
            `Material lot "${lotRow.id}" has an invalid receipt_date "${receiptDateStr}".`
          );
        }
        if (consumptionDay < receiptDay) {
          throw new MaterialConsumptionError(
            'CONSUMPTION_BEFORE_RECEIPT',
            'تاريخ الاستهلاك يسبق تاريخ استلام دفعة المواد الخام',
            'Consumption date cannot be earlier than material receipt date.'
          );
        }

        const expirationDateStr = toOptionalDateOnlyString(
          lotRow.expiration_date,
          'material_lots.expiration_date'
        );
        let expDay: number | null = null;
        if (expirationDateStr !== null) {
          expDay = parseDateOnlyToDayNumber(expirationDateStr);
          if (expDay === null || expDay < receiptDay) {
            throw new DateIntegrityError(
              `Material lot "${lotRow.id}" has an invalid expiration_date "${expirationDateStr}" relative to receipt_date "${receiptDateStr}".`
            );
          }
          if (consumptionDay > expDay) {
            throw new MaterialConsumptionError(
              'CONSUMPTION_AFTER_EXPIRY',
              'تاريخ الاستهلاك يتجاوز تاريخ انتهاء صلاحية دفعة المواد الخام',
              'Consumption date cannot be after material expiration date.'
            );
          }
        }

        // 5b. FT-096: Never rely solely on material_lots.quality_status; under the lot lock,
        // verify valid inspection approval evidence existed at consumptionDate with zero
        // unresolved failures, contradictions, or backdated anomalies.
        const inspRes = await tx.query<MaterialLotInspectionSqlRow>(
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
          [parsed.tenantId, parsed.materialLotId]
        );

        if (inspRes.rows.length === 0) {
          throw new MaterialConsumptionError(
            'MISSING_APPROVAL_EVIDENCE',
            `دفعة المواد الخام "${lotRow.lot_number}" لا تحتوي على أي سجلات فحص اعتماد موثقة ولا يمكن استهلاكها.`,
            `Material lot "${lotRow.lot_number}" has no recorded approval inspection evidence and cannot be consumed.`
          );
        }

        const inspections: MaterialLotInspectionRecord[] = inspRes.rows.map((r) =>
          mapMaterialLotInspectionRow(r)
        );

        const policyResolution = resolveInternalMaterialInspectionPolicy(matRes.rows[0].category);
        if (!policyResolution.found) {
          throw new MaterialConsumptionError(
            'CONTRADICTORY_QUALITY_EVIDENCE',
            `تصنيف المادة الخام "${policyResolution.category}" لا يملك سياسة فحص داخلية مناسبة تدعم الاعتماد التلقائي للاستهلاك.`,
            `Raw material category "${policyResolution.category}" lacks a suitable internal inspection policy; lot approval for consumption requires policy coverage.`
          );
        }

        const inspDayById = new Map<string, number>();
        const inspById = new Map<string, MaterialLotInspectionRecord>();
        let currentBucketDay: number | null = null;
        let maxCreatedMsInCurrentBucket = Number.NEGATIVE_INFINITY;
        let maxCreatedMsInEarlierDays = Number.NEGATIVE_INFINITY;
        let maxEarlierDayInspId = '';
        let maxEarlierDayDate = '';

        for (let idx = 0; idx < inspections.length; idx += 1) {
          const ins = inspections[idx];
          const insDay = parseDateOnlyToDayNumber(ins.inspectionDate);
          if (insDay === null) {
            throw new DateIntegrityError(
              `Material lot inspection "${ins.id}" has invalid inspection_date "${ins.inspectionDate}".`
            );
          }
          if (insDay < receiptDay) {
            throw new MaterialConsumptionError(
              'CONTRADICTORY_QUALITY_EVIDENCE',
              `سجل الفحص "${ins.id}" بتاريخ (${ins.inspectionDate}) يسبق تاريخ استلام الدفعة (${receiptDateStr}).`,
              `Inspection "${ins.id}" (${ins.inspectionDate}) precedes material lot receipt date (${receiptDateStr}).`
            );
          }
          if (expDay !== null && insDay > expDay && ins.computedQualityStatus === 'passed') {
            throw new MaterialConsumptionError(
              'CONTRADICTORY_QUALITY_EVIDENCE',
              `سجل الفحص المعتمد "${ins.id}" بتاريخ (${ins.inspectionDate}) يتجاوز تاريخ انتهاء الصلاحية (${expirationDateStr}).`,
              `Passing inspection "${ins.id}" (${ins.inspectionDate}) was recorded after lot expiration (${expirationDateStr}).`
            );
          }

          const currCreatedMs = Date.parse(ins.createdAt);
          if (currentBucketDay === null) {
            currentBucketDay = insDay;
          } else if (insDay > currentBucketDay) {
            if (maxCreatedMsInCurrentBucket > maxCreatedMsInEarlierDays) {
              maxCreatedMsInEarlierDays = maxCreatedMsInCurrentBucket;
            }
            currentBucketDay = insDay;
            maxCreatedMsInCurrentBucket = Number.NEGATIVE_INFINITY;
          }

          if (
            Number.isFinite(currCreatedMs) &&
            maxCreatedMsInEarlierDays > currCreatedMs
          ) {
            throw new MaterialConsumptionError(
              'BACKDATED_INSPECTION_DETECTED',
              `تاريخ إنشاء الفحص "${maxEarlierDayInspId}" (${maxEarlierDayDate}) أحدث من سجل لاحق بتاريخ (${ins.inspectionDate}) مما يشير إلى فحص رجعي متعارض.`,
              `Detected backdated inspection anomaly: "${maxEarlierDayInspId}" (${maxEarlierDayDate}) was created after newer inspection "${ins.id}" (${ins.inspectionDate}).`
            );
          }

          if (Number.isFinite(currCreatedMs) && currCreatedMs > maxCreatedMsInCurrentBucket) {
            maxCreatedMsInCurrentBucket = currCreatedMs;
            if (currCreatedMs > maxCreatedMsInEarlierDays) {
              maxEarlierDayInspId = ins.id;
              maxEarlierDayDate = ins.inspectionDate;
            }
          }

          if (ins.reinspectionOfInspectionId) {
            const target = inspById.get(ins.reinspectionOfInspectionId);
            const targetDay = inspDayById.get(ins.reinspectionOfInspectionId);
            if (
              !target ||
              targetDay === undefined ||
              target.computedQualityStatus === 'passed' ||
              insDay < targetDay
            ) {
              throw new MaterialConsumptionError(
                'CONTRADICTORY_QUALITY_EVIDENCE',
                `سلسلة إعادة الفحص في السجل "${ins.id}" غير صالحة أو غير متسقة زمنيًا.`,
                `Inspection "${ins.id}" has an invalid or non-chronological reinspection link.`
              );
            }
          }

          inspDayById.set(ins.id, insDay);
          inspById.set(ins.id, ins);
        }

        const unresolvedFailures = findUnresolvedFailedInspections(inspections);
        if (unresolvedFailures.length > 0) {
          throw new MaterialConsumptionError(
            'UNRESOLVED_QUALITY_FAILURES',
            `توجد ${unresolvedFailures.length} إخفاقات فحص غير محلولة لدفعة المواد الخام "${lotRow.lot_number}" تمنع الاستهلاك.`,
            `Material lot "${lotRow.lot_number}" has ${unresolvedFailures.length} unresolved failed inspection(s) (${unresolvedFailures.map((f) => f.id).join(', ')}), blocking consumption.`
          );
        }

        const latestInspection = inspections[inspections.length - 1];
        if (latestInspection.computedQualityStatus !== 'passed') {
          throw new MaterialConsumptionError(
            'CONTRADICTORY_QUALITY_EVIDENCE',
            `حالة الدفعة الحالية تتعارض مع أحدث سجل فحص "${latestInspection.id}" (${latestInspection.computedQualityStatus}).`,
            `Lot quality status "passed" contradicts latest recorded inspection "${latestInspection.id}" (${latestInspection.computedQualityStatus}).`
          );
        }

        let effectiveApprovalInspectionId = '';
        let effectiveObservationDay: number | null = null;
        let effectiveObservationDate = '';
        let effectiveApprovalRecordedNs: bigint | null = null;
        let effectiveApprovalRecordedAt = '';
        let effectiveApprovalRecordedDay: number | null = null;
        let effectiveApprovalRecordedUtcDate = '';

        for (let i = inspections.length - 1; i >= 0; i -= 1) {
          const ins = inspections[i];
          if (ins.computedQualityStatus !== 'passed') {
            break;
          }
          if (findUnresolvedFailedInspections(inspections.slice(0, i + 1)).length > 0) {
            break;
          }

          const checkVals = Object.values(ins.checks);
          const allChecksPass = checkVals.every((v) => v === 'pass');
          const allMandatoryReqsPass = ins.documentedRequirements.every(
            (r) => !r.mandatory || r.outcome === 'pass'
          );
          const anyReqFailed = ins.documentedRequirements.some((r) => r.outcome === 'fail');
          const missingPolicyMarked = ins.documentedRequirements.some(
            (r) => r.policyProvenance === NO_SUITABLE_POLICY_PROVENANCE
          );
          if (
            ins.verificationState !== 'user_recorded' ||
            !allChecksPass ||
            !allMandatoryReqsPass ||
            anyReqFailed ||
            missingPolicyMarked ||
            ins.isOfficialRegulatoryStandard !== false ||
            ins.actorStatus !== 'local_unverified'
          ) {
            throw new MaterialConsumptionError(
              'CONTRADICTORY_QUALITY_EVIDENCE',
              `سجل الاعتماد "${ins.id}" يحتوي على أدلة غير مكتملة أو متناقضة مع حالة "passed".`,
              `Approval inspection "${ins.id}" contains incomplete or contradictory evidence and cannot authorize consumption.`
            );
          }

          const obsDay = inspDayById.get(ins.id)!;
          const parsedRec = parseIsoTimestampWithTimezone(ins.createdAt);
          const recUtcDate = ins.createdAt.slice(0, 10);
          const recDay = parseDateOnlyToDayNumber(recUtcDate);
          if (!parsedRec.ok || recDay === null) {
            throw new MaterialConsumptionError(
              'CHRONOLOGY_UNVERIFIED_REQUIRES_REVIEW',
              `يتعذر التحقق من وقت تسجيل الاعتماد الفعلي لسجل الفحص "${ins.id}"؛ يتطلب مراجعة صريحة.`,
              `Actual approval recording timestamp for inspection "${ins.id}" cannot be verified; explicit review is required.`
            );
          }
          if (obsDay > recDay) {
            throw new MaterialConsumptionError(
              'CHRONOLOGY_UNVERIFIED_REQUIRES_REVIEW',
              `تاريخ الملاحظة المدخل (${ins.inspectionDate}) يتجاوز تاريخ التسجيل الفعلي للاعتماد (${recUtcDate}) في السجل "${ins.id}"؛ يتطلب مراجعة صريحة.`,
              `Inspection "${ins.id}" observation date (${ins.inspectionDate}) follows its actual recording UTC date (${recUtcDate}); chronology cannot be established and requires explicit review.`
            );
          }

          try {
            validateAndEnforceMaterialInspectionPolicy({
              requirements: ins.documentedRequirements,
              policyResolution,
            });
          } catch {
            throw new MaterialConsumptionError(
              'CONTRADICTORY_QUALITY_EVIDENCE',
              `سجل الاعتماد "${ins.id}" لا يستوفي المتطلبات الإلزامية في سياسة الفحص الداخلية.`,
              `Approval inspection "${ins.id}" does not satisfy mandatory requirements of internal inspection policy "${policyResolution.policy.policyId}".`
            );
          }

          effectiveApprovalInspectionId = ins.id;
          effectiveObservationDay = obsDay;
          effectiveObservationDate = ins.inspectionDate;
          effectiveApprovalRecordedNs = parsedRec.epochNs;
          effectiveApprovalRecordedAt = ins.createdAt;
          effectiveApprovalRecordedDay = recDay;
          effectiveApprovalRecordedUtcDate = recUtcDate;
        }

        if (
          !effectiveApprovalInspectionId ||
          effectiveObservationDay === null ||
          effectiveApprovalRecordedDay === null ||
          effectiveApprovalRecordedNs === null
        ) {
          throw new MaterialConsumptionError(
            'MISSING_APPROVAL_EVIDENCE',
            `لا توجد موافقة فحص صالحة وغير منقوضة لدفعة المواد الخام "${lotRow.lot_number}".`,
            `No valid unbroken approval inspection exists for material lot "${lotRow.lot_number}".`
          );
        }

        // FT-106: The date-only path must use the same verified database clock
        // and explicit calendar policy as the timestamp path. Never fall back to the host clock.
        const dbNowRes = await tx.query<{ db_now: Date | string }>('SELECT NOW() AS db_now');
        const timezone = resolvedConsumptionTimezone ?? 'UTC';
        const dbNow = resolveVerifiedDatabaseCalendar(dbNowRes, timezone);
        if (!dbNow.ok) {
          throw new MaterialConsumptionError(
            'CHRONOLOGY_UNVERIFIED_REQUIRES_REVIEW',
            'تعذر التحقق من وقت قاعدة البيانات؛ يتطلب الاستهلاك مراجعة.',
            'Database clock could not be verified; consumption requires review.'
          );
        }
        if (consumptionOccurredNs !== null && consumptionOccurredNs > dbNow.epochNs) {
          throw new MaterialConsumptionError(
            'FUTURE_CONSUMPTION_TIMESTAMP_REJECTED',
            'وقت وقوع الاستهلاك يقع في المستقبل.',
            `Consumption occurrence timestamp cannot be in the future relative to database time (${dbNow.normalizedUtc}).`
          );
        }
        if (consumptionDay > dbNow.localDayNumber) {
          throw new MaterialConsumptionError(
            'FUTURE_CONSUMPTION_DATE_REJECTED',
            'تاريخ الاستهلاك يقع في المستقبل.',
            `Consumption date cannot follow the database calendar date (${dbNow.localDate}) under ${timezone}.`
          );
        }
        const approvalPolicyDate = resolveTimestampCalendarDate(effectiveApprovalRecordedAt, timezone);
        if (!approvalPolicyDate.ok) {
          throw new MaterialConsumptionError(
            'CHRONOLOGY_UNVERIFIED_REQUIRES_REVIEW',
            'تعذر التحقق من تاريخ الاعتماد وفق المنطقة الزمنية المحددة.',
            'Approval calendar date could not be verified under the selected timezone.'
          );
        }
        const effectiveApprovalPolicyDay = approvalPolicyDate.localDayNumber;

        if (consumptionDay < effectiveObservationDay) {
          throw new MaterialConsumptionError(
            'CONSUMPTION_BEFORE_APPROVAL',
            `تاريخ الاستهلاك (${parsed.consumptionDate}) يسبق تاريخ اعتماد دفعة المواد الخام (${effectiveObservationDate}).`,
            `Consumption date (${parsed.consumptionDate}) precedes valid material lot approval date (${effectiveObservationDate}).`
          );
        }

        if (consumptionOccurredNs !== null) {
          if (consumptionOccurredNs < effectiveApprovalRecordedNs) {
            throw new MaterialConsumptionError(
              'CONSUMPTION_BEFORE_APPROVAL_RECORDED',
              `وقت وقوع الاستهلاك (${parsed.consumptionOccurredAt}) يسبق وقت تسجيل اعتماد الدفعة الفعلي (${effectiveApprovalRecordedAt}).`,
              `Consumption occurrence timestamp (${parsed.consumptionOccurredAt}) precedes actual approval recording timestamp (${effectiveApprovalRecordedAt}).`
            );
          }
        } else {
          if (consumptionDay < effectiveApprovalRecordedDay || consumptionDay < effectiveApprovalPolicyDay) {
            throw new MaterialConsumptionError(
              'RETROACTIVE_APPROVAL_CHRONOLOGY_REQUIRES_REVIEW',
              `لا يمكن للاعتماد بأثر رجعي (تاريخ الملاحظة ${effectiveObservationDate}، وقت التسجيل الفعلي ${effectiveApprovalRecordedAt}) إجازة استهلاك تاريخي بتاريخ (${parsed.consumptionDate}) يسبق تاريخ التسجيل الفعلي (${effectiveApprovalRecordedUtcDate})؛ يتطلب مراجعة صريحة.`,
              `Retroactive approval observation date (${effectiveObservationDate}) cannot authorize historical consumption dated (${parsed.consumptionDate}) prior to actual approval recording time (${effectiveApprovalRecordedAt}); chronology cannot be established and requires explicit review.`
            );
          }

          if (
            consumptionDay === effectiveObservationDay ||
            consumptionDay === effectiveApprovalRecordedDay ||
            consumptionDay === effectiveApprovalPolicyDay
          ) {
            throw new MaterialConsumptionError(
              'CHRONOLOGY_UNVERIFIED_REQUIRES_REVIEW',
              `الاستهلاك في نفس يوم اعتماد الدفعة (${effectiveApprovalRecordedUtcDate}) دون توثيق وقت وقوع صريح يتطلب مراجعة ولا يمكنه إثبات الترتيب الزمني بعد (${effectiveApprovalRecordedAt}).`,
              `Same-day consumption on approval calendar date (${parsed.consumptionDate}) without an explicit consumptionOccurredAt timestamp cannot prove ordering after approval (${effectiveApprovalRecordedAt}) and requires explicit review.`
            );
          }
        }

        // 6. Validate BOTH stored quantity_received and quantity_remaining contracts BEFORE math
        const verifiedReceived = reconstructAndVerifyPostgresQuantity({
          numericColumnValue: lotRow.quantity_received,
          rawText: lotRow.quantity_received_raw,
          canonicalText: lotRow.quantity_received_canonical,
          decimalScale: Number(lotRow.quantity_received_scale),
          atomicValue: lotRow.quantity_received_atomic,
          unit: lotRow.unit as BatchUnit,
          role: 'produced',
          allowZero: false,
        });

        const verifiedRemaining = reconstructAndVerifyPostgresQuantity({
          numericColumnValue: lotRow.quantity_remaining,
          rawText: lotRow.quantity_remaining_raw,
          canonicalText: lotRow.quantity_remaining_canonical,
          decimalScale: Number(lotRow.quantity_remaining_scale),
          atomicValue: lotRow.quantity_remaining_atomic,
          unit: lotRow.unit as BatchUnit,
          role: 'produced',
          allowZero: true,
        });

        const receivedAtomic = BigInt(verifiedReceived.contract.atomicValue);
        const remainingAtomic = BigInt(verifiedRemaining.contract.atomicValue);
        if (remainingAtomic > receivedAtomic) {
          throw new ExactQuantityValidationError(
            'INVALID_REMAINING_QUANTITY',
            'المخزون المتبقي المخزن يتجاوز الكمية المستلمة.',
            'Stored remaining quantity exceeds stored received quantity.'
          );
        }

        // 7. FT-083: Exact stock subtraction via getUnitPrecisionPolicy + formatAtomicBigIntToDecimalString
        const policy = getUnitPrecisionPolicy(lotRow.unit as BatchUnit);
        const power = policy.powerOfTenToAtomic;

        if (consumedAtomic > remainingAtomic) {
          throw new MaterialConsumptionError(
            'EXCEEDS_REMAINING_LOT_STOCK',
            'كمية الاستهلاك المطلوبة تتجاوز المخزون المتبقي في دفعة المواد الخام.',
            'Requested consumption quantity exceeds remaining stock in material lot.'
          );
        }

        const newRemainingAtomic = remainingAtomic - consumedAtomic;
        const newCanonical = formatAtomicBigIntToDecimalString(newRemainingAtomic, power);
        const newRemainingScale = computeCanonicalDecimalScale(newCanonical);
        const newLotState: 'active' | 'depleted' =
          newRemainingAtomic === 0n ? 'depleted' : 'active';

        // 8. Check duplicate consumption ID inside transaction
        const dupCheck = await tx.query<{ id: string }>(
          'SELECT id FROM batch_material_consumptions WHERE tenant_id = $1 AND id = $2',
          [parsed.tenantId, parsed.id]
        );
        if (dupCheck.rows.length > 0) {
          throw new MaterialConsumptionError(
            'DUPLICATE_CONSUMPTION_ID',
            `معرف استهلاك المواد "${parsed.id}" مستخدم مسبقًا.`,
            `Material consumption ID "${parsed.id}" already exists.`
          );
        }

        // 9. Insert consumption record with explicit chronology & approval provenance (null preserved if unknown)
        const persistedOccurredAt = parsed.consumptionOccurredAt ?? null;
        const insertRes = await tx.query<BatchConsumptionSqlRow>(
          `INSERT INTO batch_material_consumptions (
             id, tenant_id, batch_id, material_lot_id,
             quantity_consumed, quantity_consumed_raw, quantity_consumed_canonical, quantity_consumed_scale, quantity_consumed_atomic,
             unit, consumption_date, notes,
             consumption_occurred_at, consumption_timezone, approval_inspection_id, approval_recorded_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
           RETURNING
             id, tenant_id, batch_id, material_lot_id,
             quantity_consumed::text, quantity_consumed_raw, quantity_consumed_canonical, quantity_consumed_scale, quantity_consumed_atomic::text,
             unit, consumption_date::text AS consumption_date,
             consumption_occurred_at, consumption_timezone, approval_inspection_id, approval_recorded_at,
             notes, lifecycle_state, revision::text, created_at, updated_at`,
          [
            parsed.id,
            parsed.tenantId,
            parsed.batchId,
            parsed.materialLotId,
            validatedQty.contract.canonicalText,
            validatedQty.contract.raw,
            validatedQty.contract.canonicalText,
            validatedQty.contract.decimalScale,
            validatedQty.contract.atomicValue,
            parsed.unit,
            parsed.consumptionDate,
            parsed.notes ?? null,
            persistedOccurredAt,
            resolvedConsumptionTimezone,
            effectiveApprovalInspectionId,
            effectiveApprovalRecordedAt,
          ]
        );

        if (insertRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to insert consumption record: expected 1 inserted row, got ${insertRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        // 10. FT-084: Update all remaining quantity fields together using canonical decimal scale
        const updateLotRes = await tx.query<MaterialLotSqlRow>(
          `UPDATE material_lots
           SET quantity_remaining = $3,
               quantity_remaining_raw = $4,
               quantity_remaining_canonical = $5,
               quantity_remaining_scale = $6,
               quantity_remaining_atomic = $7,
               lifecycle_state = $8,
               revision = revision + 1,
               updated_at = NOW()
           WHERE tenant_id = $1 AND id = $2
           RETURNING
             id, tenant_id, material_id, supplier_id, lot_number,
             receipt_date::text AS receipt_date, expiration_date::text AS expiration_date,
             quantity_received::text, quantity_received_raw, quantity_received_canonical, quantity_received_scale, quantity_received_atomic::text,
             quantity_remaining::text, quantity_remaining_raw, quantity_remaining_canonical, quantity_remaining_scale, quantity_remaining_atomic::text,
             unit, storage_location, quality_status, notes, lifecycle_state, revision::text, created_at, updated_at`,
          [
            parsed.tenantId,
            parsed.materialLotId,
            newCanonical,
            newCanonical,
            newCanonical,
            newRemainingScale,
            newRemainingAtomic.toString(),
            newLotState,
          ]
        );

        if (updateLotRes.rows.length !== 1) {
          throw new ConfirmedTransactionFailureError(
            `Failed to update material lot stock: expected 1 updated row, got ${updateLotRes.rows.length}.`,
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        // Map and validate both returned records BEFORE COMMIT
        const materialRepo = new PostgresMaterialRepository(tx);
        const consumption = materialRepo.mapBatchConsumptionRow(insertRes.rows[0]);
        const updatedLot = materialRepo.mapMaterialLotRow(updateLotRes.rows[0]);

        if (
          consumption.quantityConsumedExact.canonicalText !== validatedQty.contract.canonicalText ||
          consumption.quantityConsumedExact.decimalScale !== validatedQty.contract.decimalScale ||
          consumption.quantityConsumedExact.atomicValue !== validatedQty.contract.atomicValue
        ) {
          throw new ConfirmedTransactionFailureError(
            'Inserted material consumption row returned from PostgreSQL does not match expected quantity contract.',
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        if (
          consumption.approvalInspectionId !== effectiveApprovalInspectionId ||
          consumption.approvalRecordedAt === null ||
          (consumptionOccurredNs === null && consumption.consumptionOccurredAt !== null) ||
          (consumptionOccurredNs !== null && consumption.consumptionOccurredAt === null)
        ) {
          throw new ConfirmedTransactionFailureError(
            'Inserted material consumption row returned from PostgreSQL lost or fabricated chronology/approval provenance before COMMIT.',
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        if (
          updatedLot.quantityRemainingExact.canonicalText !== newCanonical ||
          updatedLot.quantityRemainingExact.decimalScale !== newRemainingScale ||
          updatedLot.quantityRemainingExact.atomicValue !== newRemainingAtomic.toString() ||
          updatedLot.lifecycleState !== newLotState
        ) {
          throw new ConfirmedTransactionFailureError(
            'Updated material lot row returned from PostgreSQL does not match expected stock transition contract.',
            false,
            undefined,
            { reconciliationRequired: false, canAutoRetry: false }
          );
        }

        // 11. Append local_unverified audit event within the SAME verified transaction
        const auditEv = createAuditEvent({
          entityType: 'batch',
          entityId: parsed.batchId,
          operationType: 'create',
          actorLabel: parsed.actorLabel ?? 'Local Operator (Unverified)',
          reason: `Consumed ${validatedQty.contract.canonicalText} ${parsed.unit} from material lot ${lotRow.lot_number}`,
          changes: [{ field: 'materialConsumption', before: null, after: parsed.id }],
        });
        const qualityRepo = new PostgresQualityRepository(this.db);
        await qualityRepo.appendAuditEventRecord(parsed.tenantId, auditEv, tx);

        return {
          consumption,
          updatedLot,
          chronology: {
            inspectionObservationDate: effectiveObservationDate,
            approvalInspectionId: effectiveApprovalInspectionId,
            approvalRecordedAt: effectiveApprovalRecordedAt,
            consumptionDate: parsed.consumptionDate,
            consumptionOccurredAt: consumption.consumptionOccurredAt,
            consumptionTimezone: consumption.consumptionTimezone,
            consumptionRecordedAt: consumption.createdAt,
          },
        };
      },
      {
        passthroughError: (err) =>
          err instanceof MaterialConsumptionError ||
          err instanceof CrossTenantReferenceError ||
          err instanceof ExactQuantityValidationError ||
          err instanceof DateIntegrityError,
        wrapUnrecognizedPreCommitError: true,
        mapPreCommitError: (err) => {
          const classified = classifyDatabaseError(err);
          if (classified.pgCode === '23503') {
            return new CrossTenantReferenceError(
              'Database rejected material consumption due to missing or cross-tenant reference.'
            );
          }
          return new ConfirmedTransactionFailureError(
            classified.message,
            true,
            classified.pgCode,
            {
              reconciliationRequired: false,
              canAutoRetry: true,
              originalError: err,
            }
          );
        },
      }
    );
  }
}
