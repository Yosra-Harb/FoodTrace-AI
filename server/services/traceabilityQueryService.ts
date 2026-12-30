import {
  TraceabilityIdentifierSchema,
} from './batchTransactionService';
import type { DatabaseConnection, Queryable } from '../database/pool';
import {
  PostgresMaterialRepository,
  type BatchConsumptionRecord,
  type MaterialLotRecord,
  type RawMaterialRecord,
  type SupplierRecord,
} from '../repositories/materialRepository';
import { PostgresTraceabilityRepository, type PersistedBatchRecord, type PersistedDistributionRecord } from '../repositories/traceabilityRepository';

export interface BackwardTraceabilityNode {
  batch: PersistedBatchRecord;
  consumptions: Array<{
    consumption: BatchConsumptionRecord;
    materialLot: MaterialLotRecord | null;
    rawMaterial: RawMaterialRecord | null;
    supplier: SupplierRecord | null;
  }>;
  hasMissingLinks: boolean;
}

export interface ForwardTraceabilityNode {
  materialLot: MaterialLotRecord;
  rawMaterial: RawMaterialRecord | null;
  supplier: SupplierRecord | null;
  affectedBatches: Array<{
    batch: PersistedBatchRecord;
    consumptions: BatchConsumptionRecord[];
    distributions: PersistedDistributionRecord[];
  }>;
  hasMissingLinks: boolean;
}

/**
   * Service for read-only tenant-scoped backward and forward supply chain traceability queries.
   */
export class TraceabilityQueryService {
  private readonly db: Queryable | DatabaseConnection;
  private readonly traceRepo: PostgresTraceabilityRepository;
  private readonly materialRepo: PostgresMaterialRepository;

  constructor(db: Queryable | DatabaseConnection) {
    this.db = db;
    this.traceRepo = new PostgresTraceabilityRepository(db);
    this.materialRepo = new PostgresMaterialRepository(db);
  }

  async getBackwardTraceability(tenantId: string, batchId: string): Promise<BackwardTraceabilityNode> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeBatch = TraceabilityIdentifierSchema.parse(batchId);

    const batch = await this.traceRepo.getBatchById(safeTenant, safeBatch);
    if (!batch) {
      throw new Error(`Batch "${safeBatch}" not found within tenant "${safeTenant}".`);
    }

    const consumptions = await this.materialRepo.getConsumptionsForBatch(safeTenant, safeBatch);
    let hasMissingLinks = false;

    const enrichedConsumptions = [];
    for (const c of consumptions) {
      const lot = await this.materialRepo.getMaterialLotById(safeTenant, c.materialLotId);
      let material: RawMaterialRecord | null = null;
      let supplier: SupplierRecord | null = null;

      if (lot) {
        material = await this.materialRepo.getRawMaterialById(safeTenant, lot.materialId);
        supplier = await this.materialRepo.getSupplierById(safeTenant, lot.supplierId);
        if (!material || !supplier || material.supplierId !== lot.supplierId) {
          hasMissingLinks = true;
        }
      } else {
        hasMissingLinks = true;
      }

      enrichedConsumptions.push({
        consumption: c,
        materialLot: lot,
        rawMaterial: material,
        supplier,
      });
    }

    if (consumptions.length === 0) {
      hasMissingLinks = true;
    }

    return {
      batch,
      consumptions: enrichedConsumptions,
      hasMissingLinks,
    };
  }

  async getForwardTraceability(tenantId: string, materialLotId: string): Promise<ForwardTraceabilityNode> {
    const safeTenant = TraceabilityIdentifierSchema.parse(tenantId);
    const safeLotId = TraceabilityIdentifierSchema.parse(materialLotId);

    const materialLot = await this.materialRepo.getMaterialLotById(safeTenant, safeLotId);
    if (!materialLot) {
      throw new Error(`Material lot "${safeLotId}" not found within tenant "${safeTenant}".`);
    }

    const rawMaterial = await this.materialRepo.getRawMaterialById(safeTenant, materialLot.materialId);
    // Authoritative provenance comes from the incoming lot's recorded supplierId.
    const supplier = await this.materialRepo.getSupplierById(safeTenant, materialLot.supplierId);

    // Find all batch consumptions linking to this material lot
    const consRes = await this.db.query<{
      batch_id: string;
    }>(
      `SELECT DISTINCT batch_id
       FROM batch_material_consumptions
       WHERE tenant_id = $1 AND material_lot_id = $2 AND lifecycle_state = 'active'`,
      [safeTenant, safeLotId]
    );

    let hasMissingLinks =
      !rawMaterial ||
      !supplier ||
      rawMaterial.supplierId !== materialLot.supplierId;
    const affectedBatches = [];

    for (const row of consRes.rows) {
      const batch = await this.traceRepo.getBatchById(safeTenant, row.batch_id);
      if (!batch) {
        hasMissingLinks = true;
        continue;
      }
      const batchConsumptions = await this.materialRepo.getConsumptionsForBatch(safeTenant, batch.id);
      const batchDistributions = await this.traceRepo.getDistributionsForBatch(safeTenant, batch.id);

      affectedBatches.push({
        batch,
        consumptions: batchConsumptions.filter((c) => c.materialLotId === safeLotId),
        distributions: batchDistributions,
      });
    }

    if (consRes.rows.length === 0) {
      hasMissingLinks = true;
    }

    return {
      materialLot,
      rawMaterial,
      supplier,
      affectedBatches,
      hasMissingLinks,
    };
  }
}
