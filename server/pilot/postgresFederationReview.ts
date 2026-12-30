import { executeVerifiedRollback, verifyBeginAcknowledgment, type DatabaseConnection } from '../database/pool';
import { previewPilotEvidenceCsv, type PilotEvidenceRow } from '../services/pilotEvidenceImport';
import { planPilotInterventions } from '../services/pilotInterventionPlan';
import type { PilotIdentityMapping } from '../services/pilotCollectiveRisk';
import { decidePilotSharing, type Grant } from '../services/pilotSharingGovernance';
import { createPilotTraceReader } from '../services/pilotTraceReader';
import { projectPilotTraceReview, type PilotTraceReview } from '../services/pilotTraceReview';
import { TraceabilityQueryService } from '../services/traceabilityQueryService';

// FP10A-G1: deliberately test-only. No HTTP entry point or operational database access.
// Grants remain trusted fictional inputs; durable consent is a later stage.
export const FP10A_DATABASE = 'foodtrace_ai_test_f06b20261217';
export const FP10A_ROLE = 'foodtrace_test_f06b20261217';
export const FP10A_SCHEMA = /^foodtrace_test_fp10a_[0-9]+_[a-f0-9]{16}$/;
const FACTORIES = ['DEMO-A', 'DEMO-B'] as const;
const ID = /^[A-Za-z0-9_-]{2,64}$/;
type StoredEvidence = {
  tenant_id: string; material_lot_id: string; material_id: string; supplier_id: string;
  canonical_lot_id: string; canonical_assay_id: string; test_code: string; method_code: string;
  csv_text: string;
};
type Review = { factoryId: string; canonicalLotId: string; canonicalAssayId: string } & PilotTraceReview;

export async function readPostgresFederationReview(
  db: Pick<DatabaseConnection, 'connectClient'>, schema: string, grants: readonly Grant[], now: number,
) {
  if (!FP10A_SCHEMA.test(schema)) throw new Error('FP10A_TEST_SCOPE_REQUIRED');
  try {
    const client = await db.connectClient();
    let destroy = true;
    try {
      const begin = await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (!verifyBeginAcknowledgment(begin).ok) throw new Error('unconfirmed begin');
      const identity = await client.query<{ db_name: string; role_name: string; session_name: string; schema_name: string; paths: string[]; is_superuser: string; read_only: string }>(
        `SELECT current_database() AS db_name, current_user AS role_name, session_user AS session_name,
          current_schema() AS schema_name, array_to_json(current_schemas(false)) AS paths,
          current_setting('is_superuser') AS is_superuser,
          current_setting('transaction_read_only') AS read_only`);
      const i = identity.rows[0];
      if (identity.rows.length !== 1 || i.db_name !== FP10A_DATABASE || i.role_name !== FP10A_ROLE ||
        i.session_name !== FP10A_ROLE || i.schema_name !== schema || !Array.isArray(i.paths) ||
        i.paths.length !== 1 || i.paths[0] !== schema || i.is_superuser !== 'off' || i.read_only !== 'on') {
        throw new Error('untrusted test scope');
      }

      const evidence: PilotEvidenceRow[] = [];
      const mappings: PilotIdentityMapping[] = [];
      const traceInputs: StoredEvidence[] = [];
      const participatingFactories: string[] = [];
      const deniedRisk: string[] = [];
      const deniedTrace: string[] = [];
      const importDigests: { factoryId: string; fileSha256: string }[] = [];
      const allowed = (factoryId: string, scope: 'risk-evidence' | 'trace-review') =>
        decidePilotSharing(grants, { factoryId, federationId: 'DEMO-FEDERATION', purpose: 'food-safety-review', scope }, now).allowed;
      for (const factoryId of FACTORIES) {
        if (!allowed(factoryId, 'risk-evidence')) { deniedRisk.push(factoryId); continue; }
        // The bounded test store uses one reviewed import/mapping per factory. No caller-supplied identity.
        const result = await client.query<StoredEvidence>(
          `SELECT e.tenant_id,e.material_lot_id,l.material_id,l.supplier_id,
                  e.canonical_lot_id,e.canonical_assay_id,e.test_code,e.method_code,e.csv_text
             FROM fp10a_test_evidence e
             JOIN tenants t ON t.id=e.tenant_id AND t.lifecycle_state='active'
             JOIN material_lots l ON l.tenant_id=e.tenant_id AND l.id=e.material_lot_id
             WHERE e.tenant_id=$1 LIMIT 2`, [factoryId]);
        if (result.rows.length > 1) throw new Error('ambiguous fixture');
        if (result.rows.length === 0) continue;
        const r = result.rows[0];
        if (r.tenant_id !== factoryId || ![r.material_lot_id,r.material_id,r.supplier_id,r.canonical_lot_id,r.canonical_assay_id,r.test_code,r.method_code].every(v => typeof v === 'string' && ID.test(v))) throw new Error('invalid mapping');
        const preview = previewPilotEvidenceCsv(new TextEncoder().encode(r.csv_text), factoryId);
        if (preview.status !== 'VALIDATED_PREVIEW' || !preview.rows.length) throw new Error('invalid evidence');
        if (preview.rows.some(x => x.supplierId !== r.supplier_id || x.materialId !== r.material_id ||
          x.supplierLotId !== r.material_lot_id || x.testCode !== r.test_code || x.methodCode !== r.method_code)) throw new Error('mismatched evidence');
        evidence.push(...preview.rows);
        participatingFactories.push(factoryId);
        importDigests.push({factoryId, fileSha256:preview.fileSha256});
        mappings.push({factoryId,supplierId:r.supplier_id,materialId:r.material_id,supplierLotId:r.material_lot_id,
          testCode:r.test_code,methodCode:r.method_code,canonicalLotId:r.canonical_lot_id,canonicalAssayId:r.canonical_assay_id});
        if (allowed(factoryId,'trace-review')) traceInputs.push(r);
        else deniedTrace.push(factoryId);
      }
      const plan = planPilotInterventions(evidence,mappings);
      if (plan.status !== 'REVIEW_ONLY') throw new Error('analysis rejected');
      const reader = createPilotTraceReader(new TraceabilityQueryService(client));
      const reviews: Review[] = [];
      for (const r of traceInputs) {
        const review = await projectPilotTraceReview(r.tenant_id,r.canonical_lot_id,{
          tenantId:r.tenant_id,canonicalLotId:r.canonical_lot_id,materialLotId:r.material_lot_id,
          mappingReference:'DEMO-PG-REVIEWED',
        },reader);
        // Projection intentionally converts read failures to TRACE_UNAVAILABLE; this integration fails closed.
        if (review.status === 'TRACE_UNAVAILABLE' || review.status === 'MAPPING_REQUIRED') throw new Error('trace unavailable');
        reviews.push({factoryId:r.tenant_id,canonicalLotId:r.canonical_lot_id,canonicalAssayId:r.canonical_assay_id,...review});
      }
      const rollback = await executeVerifiedRollback(client);
      if (!rollback.rolledBack) throw new Error('read transaction cleanup failed');
      destroy = false;
      return {
        schemaVersion:'FP10A-G1-v1' as const, mode:'SYNTHETIC_POSTGRES_TEST_ONLY' as const,
        participatingFactories, deniedRisk, deniedTrace, importDigests, plan, reviews,
        metrics:{ acceptedEvidenceRows:evidence.length, collectiveCandidateCases:plan.interventions.filter(x=>x.signalState==='REVIEW_COLLECTIVE_CANDIDATE').length,
          candidateBatchCount:reviews.reduce((n,r)=>n+r.candidateBatches.length,0) },
        actualExposure:'NOT_VERIFIED' as const, factoryRiskSeverity:'NOT_ASSESSED' as const,
        interventionImpact:'NOT_MEASURED' as const, safetyConclusion:'NOT_ASSESSED' as const,
      };
    } finally {
      if (destroy) await executeVerifiedRollback(client);
      client.release(destroy);
    }
  } catch {
    // No source exception, SQL, credential, partial result, or stale data escapes.
    throw new Error('FP10A_POSTGRES_REVIEW_UNAVAILABLE');
  }
}
