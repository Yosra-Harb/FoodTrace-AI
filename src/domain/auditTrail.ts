import { SCHEMA_VERSION } from '../config/constants';
import type {
  AuditEntityType,
  AuditEvent,
  AuditOperationType,
  CorrectionChange,
  CorrectionRecord,
  FoodTraceDatabase,
} from '../types';
import { isValidIsoTimestampWithTimezone } from '../utils/date';

/**
 * Explicit local-audit boundary notice.
 * Browser-local audit events cannot replace authenticated server-side append-only audit logging.
 */
export const LOCAL_AUDIT_TRAIL_LIMITATIONS = {
  isTamperProof: false as const,
  isCryptographic: false as const,
  actorVerificationStatus: 'local_unverified' as const,
  disclaimerAr:
    'سجل التدقيق المحلي مخزن داخل المتصفح (LocalStorage) بهوية مشغل غير موثقة (local_unverified) وليس محميًا تشفيريًا أو مقاومًا للعبث من طرف العميل. يتطلب النشر الإنتاجي سجل تدقيق خادميًا غير قابل للتعديل مع مصادقة المستخدمين وتوقيت الخادم.',
  disclaimerEn:
    'This local audit trail is stored in browser LocalStorage with unverified local operator identity (local_unverified) and is NOT tamper-proof or cryptographically sealed. Production deployments require server-side append-only audit logs, authenticated actors, and authoritative server timestamps.',
} as const;

export interface CreateAuditEventInput {
  entityType: AuditEntityType;
  entityId: string;
  operationType: AuditOperationType;
  reason?: string;
  changes?: CorrectionChange[];
  actorLabel?: string;
  timestamp?: string;
  schemaVersion?: number;
}

let auditSeqCounter = 0;

function nextAuditId(prefix: string): string {
  auditSeqCounter = (auditSeqCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now()}-${String(auditSeqCounter).padStart(4, '0')}`;
}

export function computeFieldChanges<T extends object>(
  before: T,
  after: T,
  fields: readonly (keyof T)[]
): CorrectionChange[] {
  const changes: CorrectionChange[] = [];
  for (const field of fields) {
    const prevVal = before[field];
    const nextVal = after[field];
    if (JSON.stringify(prevVal ?? null) !== JSON.stringify(nextVal ?? null)) {
      changes.push({
        field: String(field),
        before: prevVal ?? null,
        after: nextVal ?? null,
      });
    }
  }
  return changes;
}

export function createCorrectionRecord(
  reason: string,
  changes: CorrectionChange[],
  timestamp: string = new Date().toISOString(),
  notes?: string
): CorrectionRecord {
  const trimmedReason = reason.trim();
  if (trimmedReason.length < 3) {
    throw new Error(
      'يجب إدخال سبب واضح للتصحيح (3 أحرف على الأقل). / A clear correction reason (at least 3 characters) is required.'
    );
  }
  if (!isValidIsoTimestampWithTimezone(timestamp)) {
    throw new Error(
      'الطابع الزمني للتصحيح يجب أن يكون بصيغة ISO-8601 مع منطقة زمنية صريحة. / Correction timestamp must be valid ISO-8601 with explicit timezone.'
    );
  }
  return {
    id: nextAuditId('COR'),
    timestamp,
    reason: trimmedReason,
    actorStatus: 'local_unverified',
    changes,
    ...(notes && notes.trim() ? { notes: notes.trim() } : {}),
  };
}

export function createAuditEvent(input: CreateAuditEventInput): AuditEvent {
  const timestamp = input.timestamp ?? new Date().toISOString();
  if (!isValidIsoTimestampWithTimezone(timestamp)) {
    throw new Error(
      'الطابع الزمني لحدث التدقيق يجب أن يكون بصيغة ISO-8601 مع منطقة زمنية صريحة. / Audit event timestamp must be valid ISO-8601 with explicit timezone.'
    );
  }
  return {
    id: nextAuditId('AUD'),
    timestamp,
    entityType: input.entityType,
    entityId: input.entityId,
    operationType: input.operationType,
    actorStatus: 'local_unverified',
    actorLabel: input.actorLabel?.trim() || 'Local Operator (Unverified)',
    ...(input.reason && input.reason.trim() ? { reason: input.reason.trim() } : {}),
    ...(input.changes && input.changes.length > 0 ? { changes: input.changes } : {}),
    schemaVersion: input.schemaVersion ?? SCHEMA_VERSION,
  };
}

export function appendAuditEvent(
  db: FoodTraceDatabase,
  event: AuditEvent
): FoodTraceDatabase {
  return {
    ...db,
    auditTrail: [...(db.auditTrail ?? []), event],
  };
}

export function appendAuditEvents(
  db: FoodTraceDatabase,
  events: AuditEvent[]
): FoodTraceDatabase {
  if (events.length === 0) {
    return {
      ...db,
      auditTrail: [...(db.auditTrail ?? [])],
    };
  }
  return {
    ...db,
    auditTrail: [...(db.auditTrail ?? []), ...events],
  };
}

export function getAuditEventsForEntity(
  db: Pick<FoodTraceDatabase, 'auditTrail'>,
  entityType: AuditEntityType,
  entityId: string
): AuditEvent[] {
  return (db.auditTrail ?? []).filter(
    (evt) => evt.entityType === entityType && evt.entityId === entityId
  );
}
