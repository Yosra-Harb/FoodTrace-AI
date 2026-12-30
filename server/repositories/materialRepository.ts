import { z } from 'zod';
import { DateOnlySchema } from '../../src/domain/validation';
import { parseDateOnlyToDayNumber } from '../../src/utils/date';
import {
  ConfirmedTransactionFailureError,
  CrossTenantReferenceError,
  QualityStateProtectionError,
  TraceabilityIdentifierSchema,
} from '../services/batchTransactionService';

export class MaterialRelationshipError extends Error {
  readonly code: string;
  readonly outcomeStatus = 'confirmed_failure' as const;
  readonly messageAr: string;
  readonly messageEn: string;

  constructor(code: string, messageAr: string, messageEn: string) {
    super(`${code}: ${messageEn}`);
    this.name = 'MaterialRelationshipError';
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
  }
}
import {
  type DatabaseConnection,
  type Queryable,
} from '../database/pool';
import {
  ExactQuantityValidationError,
  prepareQuantityForPostgres,
  reconstructAndVerifyPostgresQuantity,
} from '../services/decimalValidationService';
import {
  DateIntegrityError,
  toDateOnlyString,
  toOptionalDateOnlyString,
  toOptionalTimestamptzIsoString,
  toTimestamptzIsoString,
} from '../utils/postgresDate';
import type { BatchUnit, ExactDecimalQuantity } from '../../src/types';

export type MaterialLotQualityStatus =
  | 'pending_review'
  | 'passed'
  | 'conditional'
  | 'failed'
  | 'missing_data';

export type MaterialLotEvidenceState =
  | 'unverified_pending_review'
  | 'unverified_historical_missing_data'
  | 'inspection_passed'
  | 'inspection_conditional'
  | 'inspection_failed';

export interface SupplierRecord {
  id: string;
  tenantId: string;
  nameAr: string;
  nameEn: string;
  contactInfo: string | null;
  address: string | null;
  country: string;
  lifecycleState: 'active' | 'archived';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSupplierInput {
  id: string;
  tenantId: string;
  nameAr: string;
  nameEn: string;
  contactInfo?: string | null;
  address?: string | null;
  country: string;
}

export interface RawMaterialRecord {
  id: string;
  tenantId: string;
  supplierId: string;
  nameAr: string;
  nameEn: string;
  category: string;
  unit: BatchUnit;
  storageConditions: string;
  lifecycleState: 'active' | 'archived';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRawMaterialInput {
  id: string;
  tenantId: string;
  supplierId: string;
  nameAr: string;
  nameEn: string;
  category: string;
  unit: BatchUnit;
  storageConditions?: string;
}

export interface MaterialLotRecord {
  id: string;
  tenantId: string;
  materialId: string;
  supplierId: string;
  lotNumber: string;
  receiptDate: string;
  expirationDate: string | null;
  quantityReceived: number;
  quantityReceivedExact: ExactDecimalQuantity;
  quantityRemaining: number;
  quantityRemainingExact: ExactDecimalQuantity;
  unit: BatchUnit;
  storageLocation: string;
  qualityStatus: MaterialLotQualityStatus;
  evidenceState: MaterialLotEvidenceState;
  notes: string | null;
  lifecycleState: 'active' | 'archived' | 'depleted';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMaterialLotInput {
  id: string;
  tenantId: string;
  materialId: string;
  supplierId: string;
  lotNumber: string;
  receiptDate: string;
  expirationDate?: string | null;
  quantityReceived: string | number;
  unit: BatchUnit;
  storageLocation: string;
  /**
   * New incoming lots default to `pending_review` (or explicit `missing_data` for
   * unverified historical imports). Caller-supplied `passed`, `conditional`, or
   * `failed` statuses are rejected on creation.
   */
  qualityStatus?: MaterialLotQualityStatus;
  notes?: string | null;
}

export interface BatchConsumptionRecord {
  id: string;
  tenantId: string;
  batchId: string;
  materialLotId: string;
  quantityConsumed: number;
  quantityConsumedExact: ExactDecimalQuantity;
  unit: BatchUnit;
  consumptionDate: string;
  consumptionOccurredAt: string | null;
  consumptionTimezone: string | null;
  approvalInspectionId: string | null;
  approvalRecordedAt: string | null;
  notes: string | null;
  lifecycleState: 'active' | 'voided';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBatchConsumptionInput {
  id: string;
  tenantId: string;
  batchId: string;
  materialLotId: string;
  quantityConsumed: string | number;
  unit: BatchUnit;
  consumptionDate: string;
  notes?: string | null;
}

export interface SupplierSqlRow {
  id: string;
  tenant_id: string;
  name_ar: string;
  name_en: string;
  contact_info: string | null;
  address: string | null;
  country: string;
  lifecycle_state: 'active' | 'archived';
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface RawMaterialSqlRow {
  id: string;
  tenant_id: string;
  supplier_id: string;
  name_ar: string;
  name_en: string;
  category: string;
  unit: BatchUnit;
  storage_conditions: string;
  lifecycle_state: 'active' | 'archived';
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface MaterialLotSqlRow {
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
  unit: BatchUnit;
  storage_location: string;
  quality_status: MaterialLotQualityStatus;
  notes: string | null;
  lifecycle_state: 'active' | 'archived' | 'depleted';
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface BatchConsumptionSqlRow {
  id: string;
  tenant_id: string;
  batch_id: string;
  material_lot_id: string;
  quantity_consumed: string;
  quantity_consumed_raw: string;
  quantity_consumed_canonical: string;
  quantity_consumed_scale: number;
  quantity_consumed_atomic: string;
  unit: BatchUnit;
  consumption_date: string | Date;
  consumption_occurred_at?: Date | string | null;
  consumption_timezone?: string | null;
  approval_inspection_id?: string | null;
  approval_recorded_at?: Date | string | null;
  notes: string | null;
  lifecycle_state: 'active' | 'voided';
  revision: string;
  created_at: Date | string;
  updated_at: Date | string;
}

const CreateSupplierSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  nameAr: z.string().trim().min(1),
  nameEn: z.string().trim().min(1),
  contactInfo: z.string().trim().nullable().optional(),
  address: z.string().trim().nullable().optional(),
  country: z.string().trim().min(1),
});

const CreateRawMaterialSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  supplierId: TraceabilityIdentifierSchema,
  nameAr: z.string().trim().min(1),
  nameEn: z.string().trim().min(1),
  category: z.string().trim().min(1),
  unit: z.enum(['mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons']),
  storageConditions: z.string().trim().optional(),
});

const CreateMaterialLotSchema = z.object({
  id: TraceabilityIdentifierSchema,
  tenantId: TraceabilityIdentifierSchema,
  materialId: TraceabilityIdentifierSchema,
  supplierId: TraceabilityIdentifierSchema,
  lotNumber: z.string().trim().min(1),
  receiptDate: DateOnlySchema,
  expirationDate: DateOnlySchema.nullable().optional(),
  unit: z.enum(['mg', 'g', 'kg', 'ml', 'l', 'units', 'cartons']),
  storageLocation: z.string().trim().min(1),
  qualityStatus: z
    .enum(['pending_review', 'passed', 'conditional', 'failed', 'missing_data'])
    .optional(),
  notes: z.string().nullable().optional(),
});

function resolveMaterialLotEvidenceState(
  status: MaterialLotQualityStatus
): MaterialLotEvidenceState {
  switch (status) {
    case 'missing_data':
      return 'unverified_historical_missing_data';
    case 'pending_review':
      return 'unverified_pending_review';
    case 'passed':
      return 'inspection_passed';
    case 'conditional':
      return 'inspection_conditional';
    case 'failed':
      return 'inspection_failed';
  }
}

function assertMaterialLotCreationQualityStatus(
  requested?: MaterialLotQualityStatus
): 'pending_review' | 'missing_data' {
  if (requested === undefined || requested === 'pending_review') {
    return 'pending_review';
  }
  if (requested === 'missing_data') {
    return 'missing_data';
  }
  throw new QualityStateProtectionError(
    `لا يمكن إنشاء دفعة مواد خام بحالة جودة "${requested}". تبدأ الدفعات الجديدة بحالة "pending_review" أو "missing_data" للبيانات التاريخية غير الموثقة.`,
    `Cannot create material lot with caller-supplied quality status "${requested}". New lots must initialize as "pending_review" (or explicit "missing_data" for unverified historical records).`
  );
}

export class PostgresMaterialRepository {
  private readonly db: Queryable | DatabaseConnection;

  constructor(db: Queryable | DatabaseConnection) {
    this.db = db;
  }

  private getExecutor(client?: Queryable): Queryable {
    return client ?? this.db;
  }

  async createSupplier(input: CreateSupplierInput, client?: Queryable): Promise<SupplierRecord> {
    const exec = this.getExecutor(client);
    const parsed = CreateSupplierSchema.parse(input);

    const res = await exec.query<SupplierSqlRow>(
      `INSERT INTO suppliers (id, tenant_id, name_ar, name_en, contact_info, address, country)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, tenant_id, name_ar, name_en, contact_info, address, country,
                 lifecycle_state, revision::text, created_at, updated_at`,
      [
        parsed.id,
        parsed.tenantId,
        parsed.nameAr,
        parsed.nameEn,
        parsed.contactInfo ?? null,
        parsed.address ?? null,
        parsed.country,
      ]
    );
    if (res.rows.length !== 1) {
      throw new ConfirmedTransactionFailureError(
        `Failed to create supplier "${parsed.id}": expected 1 returned row, got ${res.rows.length}.`,
        false
      );
    }
    const row = res.rows[0];
    return {
      id: row.id,
      tenantId: row.tenant_id,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      contactInfo: row.contact_info,
      address: row.address,
      country: row.country,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'suppliers.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'suppliers.updated_at'),
    };
  }

  async getSupplierById(
    tenantId: string,
    supplierId: string,
    client?: Queryable
  ): Promise<SupplierRecord | null> {
    const exec = this.getExecutor(client);
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeSupplier = TraceabilityIdentifierSchema.parse(supplierId);

    const res = await exec.query<SupplierSqlRow>(
      `SELECT id, tenant_id, name_ar, name_en, contact_info, address, country,
              lifecycle_state, revision::text, created_at, updated_at
       FROM suppliers
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeSupplier]
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      tenantId: row.tenant_id,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      contactInfo: row.contact_info,
      address: row.address,
      country: row.country,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'suppliers.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'suppliers.updated_at'),
    };
  }

  async createRawMaterial(
    input: CreateRawMaterialInput,
    client?: Queryable
  ): Promise<RawMaterialRecord> {
    const exec = this.getExecutor(client);
    const parsed = CreateRawMaterialSchema.parse(input);

    const res = await exec.query<RawMaterialSqlRow>(
      `INSERT INTO raw_materials (id, tenant_id, supplier_id, name_ar, name_en, category, unit, storage_conditions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, tenant_id, supplier_id, name_ar, name_en, category, unit, storage_conditions,
                 lifecycle_state, revision::text, created_at, updated_at`,
      [
        parsed.id,
        parsed.tenantId,
        parsed.supplierId,
        parsed.nameAr,
        parsed.nameEn,
        parsed.category,
        parsed.unit,
        parsed.storageConditions ?? '',
      ]
    );
    if (res.rows.length !== 1) {
      throw new ConfirmedTransactionFailureError(
        `Failed to create raw material "${parsed.id}": expected 1 returned row, got ${res.rows.length}.`,
        false
      );
    }
    const row = res.rows[0];
    return {
      id: row.id,
      tenantId: row.tenant_id,
      supplierId: row.supplier_id,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      category: row.category,
      unit: row.unit,
      storageConditions: row.storage_conditions,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'raw_materials.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'raw_materials.updated_at'),
    };
  }

  async getRawMaterialById(
    tenantId: string,
    materialId: string,
    client?: Queryable
  ): Promise<RawMaterialRecord | null> {
    const exec = this.getExecutor(client);
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeMaterial = TraceabilityIdentifierSchema.parse(materialId);

    const res = await exec.query<RawMaterialSqlRow>(
      `SELECT id, tenant_id, supplier_id, name_ar, name_en, category, unit, storage_conditions,
              lifecycle_state, revision::text, created_at, updated_at
       FROM raw_materials
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeMaterial]
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      tenantId: row.tenant_id,
      supplierId: row.supplier_id,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      category: row.category,
      unit: row.unit,
      storageConditions: row.storage_conditions,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'raw_materials.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'raw_materials.updated_at'),
    };
  }

  async createMaterialLot(
    input: CreateMaterialLotInput,
    client?: Queryable
  ): Promise<MaterialLotRecord> {
    const exec = this.getExecutor(client);
    const parsed = CreateMaterialLotSchema.parse(input);
    const initialQualityStatus = assertMaterialLotCreationQualityStatus(parsed.qualityStatus);

    const receiptDay = parseDateOnlyToDayNumber(parsed.receiptDate);
    if (receiptDay === null) {
      throw new DateIntegrityError(
        `Invalid material lot receipt date "${parsed.receiptDate}". Expected valid YYYY-MM-DD calendar date.`
      );
    }
    if (parsed.expirationDate) {
      const expDay = parseDateOnlyToDayNumber(parsed.expirationDate);
      if (expDay === null) {
        throw new DateIntegrityError(
          `Invalid material lot expiration date "${parsed.expirationDate}". Expected valid YYYY-MM-DD calendar date.`
        );
      }
      if (expDay < receiptDay) {
        throw new DateIntegrityError(
          `Material lot expiration date (${parsed.expirationDate}) cannot precede receipt date (${parsed.receiptDate}).`
        );
      }
    }

    const validatedQty = prepareQuantityForPostgres(input.quantityReceived, parsed.unit, 'produced');

    // FT-093: Verify tenant-scoped material & supplier existence, active status, unit compatibility,
    // and explicit validated material-supplier relationship BEFORE inserting a material lot.
    const matRes = await exec.query<{
      id: string;
      supplier_id: string;
      unit: BatchUnit;
      lifecycle_state: string;
    }>(
      `SELECT id, supplier_id, unit, lifecycle_state
       FROM raw_materials
       WHERE tenant_id = $1 AND id = $2`,
      [parsed.tenantId, parsed.materialId]
    );
    if (matRes.rows.length === 0) {
      throw new CrossTenantReferenceError(
        `Raw material "${parsed.materialId}" does not exist within tenant "${parsed.tenantId}".`
      );
    }
    const rawMat = matRes.rows[0];
    if (rawMat.lifecycle_state !== 'active') {
      throw new MaterialRelationshipError(
        'INACTIVE_MATERIAL',
        `المادة الخام "${parsed.materialId}" غير نشطة ولا يمكن تسجيل دفعة جديدة لها.`,
        `Raw material "${parsed.materialId}" is not active and cannot accept new lots.`
      );
    }
    if (rawMat.unit !== parsed.unit) {
      throw new MaterialRelationshipError(
        'INCOMPATIBLE_MATERIAL_UNIT',
        `وحدة الدفعة "${parsed.unit}" لا تتطابق مع وحدة المادة الخام "${rawMat.unit}".`,
        `Material lot unit "${parsed.unit}" does not match raw material unit "${rawMat.unit}".`
      );
    }

    const supRes = await exec.query<{ id: string; lifecycle_state: string }>(
      `SELECT id, lifecycle_state
       FROM suppliers
       WHERE tenant_id = $1 AND id = $2`,
      [parsed.tenantId, parsed.supplierId]
    );
    if (supRes.rows.length === 0) {
      throw new CrossTenantReferenceError(
        `Supplier "${parsed.supplierId}" does not exist within tenant "${parsed.tenantId}".`
      );
    }
    if (supRes.rows[0].lifecycle_state !== 'active') {
      throw new MaterialRelationshipError(
        'INACTIVE_SUPPLIER',
        `المورد "${parsed.supplierId}" غير نشط ولا يمكن ربط دفعة مواد جديدة به.`,
        `Supplier "${parsed.supplierId}" is not active and cannot supply new lots.`
      );
    }

    if (rawMat.supplier_id !== parsed.supplierId) {
      throw new MaterialRelationshipError(
        'INVALID_SUPPLIER_RELATIONSHIP',
        `المورد "${parsed.supplierId}" غير مرتبط رسميًا بالمادة الخام "${parsed.materialId}" (المورد المعتمد: "${rawMat.supplier_id}").`,
        `Supplier "${parsed.supplierId}" is not a validated supplier for raw material "${parsed.materialId}" (expected "${rawMat.supplier_id}").`
      );
    }

    const res = await exec.query<MaterialLotSqlRow>(
      `INSERT INTO material_lots (
         id, tenant_id, material_id, supplier_id, lot_number,
         receipt_date, expiration_date,
         quantity_received, quantity_received_raw, quantity_received_canonical, quantity_received_scale, quantity_received_atomic,
         quantity_remaining, quantity_remaining_raw, quantity_remaining_canonical, quantity_remaining_scale, quantity_remaining_atomic,
         unit, storage_location, quality_status, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING
         id, tenant_id, material_id, supplier_id, lot_number,
         receipt_date::text AS receipt_date, expiration_date::text AS expiration_date,
         quantity_received::text, quantity_received_raw, quantity_received_canonical, quantity_received_scale, quantity_received_atomic::text,
         quantity_remaining::text, quantity_remaining_raw, quantity_remaining_canonical, quantity_remaining_scale, quantity_remaining_atomic::text,
         unit, storage_location, quality_status, notes, lifecycle_state, revision::text, created_at, updated_at`,
      [
        parsed.id,
        parsed.tenantId,
        parsed.materialId,
        parsed.supplierId,
        parsed.lotNumber,
        parsed.receiptDate,
        parsed.expirationDate ?? null,
        validatedQty.contract.canonicalText,
        validatedQty.contract.raw,
        validatedQty.contract.canonicalText,
        validatedQty.contract.decimalScale,
        validatedQty.contract.atomicValue,
        validatedQty.contract.canonicalText,
        validatedQty.contract.raw,
        validatedQty.contract.canonicalText,
        validatedQty.contract.decimalScale,
        validatedQty.contract.atomicValue,
        parsed.unit,
        parsed.storageLocation,
        initialQualityStatus,
        parsed.notes ?? null,
      ]
    );
    if (res.rows.length !== 1) {
      throw new ConfirmedTransactionFailureError(
        `Failed to create material lot "${parsed.id}": expected 1 returned row, got ${res.rows.length}.`,
        false
      );
    }
    return this.mapMaterialLotRow(res.rows[0]);
  }

  async getMaterialLotById(
    tenantId: string,
    lotId: string,
    client?: Queryable
  ): Promise<MaterialLotRecord | null> {
    const exec = this.getExecutor(client);
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeLot = TraceabilityIdentifierSchema.parse(lotId);

    const res = await exec.query<MaterialLotSqlRow>(
      `SELECT
         id, tenant_id, material_id, supplier_id, lot_number,
         receipt_date::text AS receipt_date, expiration_date::text AS expiration_date,
         quantity_received::text, quantity_received_raw, quantity_received_canonical, quantity_received_scale, quantity_received_atomic::text,
         quantity_remaining::text, quantity_remaining_raw, quantity_remaining_canonical, quantity_remaining_scale, quantity_remaining_atomic::text,
         unit, storage_location, quality_status, notes, lifecycle_state, revision::text, created_at, updated_at
       FROM material_lots
       WHERE tenant_id = $1 AND id = $2`,
      [safeTenant, safeLot]
    );
    if (res.rows.length === 0) return null;
    return this.mapMaterialLotRow(res.rows[0]);
  }

  async getConsumptionsForBatch(
    tenantId: string,
    batchId: string,
    client?: Queryable
  ): Promise<BatchConsumptionRecord[]> {
    const exec = this.getExecutor(client);
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeBatch = TraceabilityIdentifierSchema.parse(batchId);

    const res = await exec.query<BatchConsumptionSqlRow>(
      `SELECT
         id, tenant_id, batch_id, material_lot_id,
         quantity_consumed::text, quantity_consumed_raw, quantity_consumed_canonical, quantity_consumed_scale, quantity_consumed_atomic::text,
         unit, consumption_date::text AS consumption_date,
         consumption_occurred_at, consumption_timezone, approval_inspection_id, approval_recorded_at,
         notes, lifecycle_state, revision::text, created_at, updated_at
       FROM batch_material_consumptions
       WHERE tenant_id = $1 AND batch_id = $2 AND lifecycle_state = 'active'
       ORDER BY created_at ASC, id ASC`,
      [safeTenant, safeBatch]
    );
    return res.rows.map((row) => this.mapBatchConsumptionRow(row));
  }

  public mapMaterialLotRow(row: MaterialLotSqlRow): MaterialLotRecord {
    const received = reconstructAndVerifyPostgresQuantity({
      numericColumnValue: row.quantity_received,
      rawText: row.quantity_received_raw,
      canonicalText: row.quantity_received_canonical,
      decimalScale: Number(row.quantity_received_scale),
      atomicValue: row.quantity_received_atomic,
      unit: row.unit,
      role: 'produced',
      allowZero: false,
    });
    const remaining = reconstructAndVerifyPostgresQuantity({
      numericColumnValue: row.quantity_remaining,
      rawText: row.quantity_remaining_raw,
      canonicalText: row.quantity_remaining_canonical,
      decimalScale: Number(row.quantity_remaining_scale),
      atomicValue: row.quantity_remaining_atomic,
      unit: row.unit,
      role: 'produced',
      allowZero: true,
    });

    if (BigInt(remaining.contract.atomicValue) > BigInt(received.contract.atomicValue)) {
      throw new ExactQuantityValidationError(
        'INVALID_REMAINING_QUANTITY',
        'الكمية المتبقية في دفعة المواد الخام تتجاوز الكمية المستلمة.',
        'Material lot remaining quantity exceeds received quantity.'
      );
    }

    const receiptDate = toDateOnlyString(row.receipt_date, 'receipt_date');
    const expirationDate = toOptionalDateOnlyString(row.expiration_date, 'expiration_date');

    return {
      id: row.id,
      tenantId: row.tenant_id,
      materialId: row.material_id,
      supplierId: row.supplier_id,
      lotNumber: row.lot_number,
      receiptDate,
      expirationDate,
      quantityReceived: received.numericProjection,
      quantityReceivedExact: received.contract,
      quantityRemaining: remaining.numericProjection,
      quantityRemainingExact: remaining.contract,
      unit: row.unit,
      storageLocation: row.storage_location,
      qualityStatus: row.quality_status,
      evidenceState: resolveMaterialLotEvidenceState(row.quality_status),
      notes: row.notes,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'material_lots.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'material_lots.updated_at'),
    };
  }

  public mapBatchConsumptionRow(row: BatchConsumptionSqlRow): BatchConsumptionRecord {
    const consumed = reconstructAndVerifyPostgresQuantity({
      numericColumnValue: row.quantity_consumed,
      rawText: row.quantity_consumed_raw,
      canonicalText: row.quantity_consumed_canonical,
      decimalScale: Number(row.quantity_consumed_scale),
      atomicValue: row.quantity_consumed_atomic,
      unit: row.unit,
      role: 'distribution',
      allowZero: false,
    });

    return {
      id: row.id,
      tenantId: row.tenant_id,
      batchId: row.batch_id,
      materialLotId: row.material_lot_id,
      quantityConsumed: consumed.numericProjection,
      quantityConsumedExact: consumed.contract,
      unit: row.unit,
      consumptionDate: toDateOnlyString(row.consumption_date, 'consumption_date'),
      consumptionOccurredAt: toOptionalTimestamptzIsoString(
        row.consumption_occurred_at ?? null,
        'batch_material_consumptions.consumption_occurred_at'
      ),
      consumptionTimezone: row.consumption_timezone ?? null,
      approvalInspectionId: row.approval_inspection_id ?? null,
      approvalRecordedAt: toOptionalTimestamptzIsoString(
        row.approval_recorded_at ?? null,
        'batch_material_consumptions.approval_recorded_at'
      ),
      notes: row.notes,
      lifecycleState: row.lifecycle_state,
      revision: Number(row.revision),
      createdAt: toTimestamptzIsoString(row.created_at, 'batch_material_consumptions.created_at'),
      updatedAt: toTimestamptzIsoString(row.updated_at, 'batch_material_consumptions.updated_at'),
    };
  }
}
