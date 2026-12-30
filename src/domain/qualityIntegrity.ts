import type {
  Batch,
  BatchQualityStatus,
  CorrectiveAction,
  FoodTraceDatabase,
  InspectionChecklistOutcome,
  Language,
  Product,
  QualityInspection,
  StandardReference,
  VerificationStatus,
} from '../types';
import {
  parseDateOnlyToDayNumber,
  parseIsoTimestampWithTimezone,
} from '../utils/date';

export const QUALITY_MANDATORY_CHECK_FIELDS = [
  'hygieneCheck',
  'packagingCheck',
  'storageObservation',
  'labelCompleteness',
  'traceabilityCompleteness',
] as const;

export type QualityCheckField = (typeof QUALITY_MANDATORY_CHECK_FIELDS)[number];

export const QUALITY_CHECK_FIELD_LABELS: Record<QualityCheckField, { ar: string; en: string }> = {
  hygieneCheck: { ar: 'النظافة الصحية', en: 'Hygiene' },
  packagingCheck: { ar: 'التعبئة والتغليف', en: 'Packaging' },
  storageObservation: { ar: 'ملاحظة التخزين', en: 'Storage Observation' },
  labelCompleteness: { ar: 'اكتمال الملصق', en: 'Label Completeness' },
  traceabilityCompleteness: { ar: 'اكتمال التتبع', en: 'Traceability Completeness' },
};

/**
 * Explicit application-level decision-consistency policy for G1-C.
 * IMPORTANT: This is an internal data-consistency policy only — NOT an official
 * regulatory, food-safety, or PSI/Codex certification standard.
 */
export const APPLICATION_QUALITY_CHECKLIST_POLICY = {
  policyVersion: 'G1-D-1.0',
  isOfficialRegulatoryStandard: false as const,
  mandatoryCheckFields: QUALITY_MANDATORY_CHECK_FIELDS,
  rules: [
    'Any "fail" check outcome blocks overallStatus="passed".',
    'Any "not_checked" outcome blocks overallStatus="passed".',
    'Outcome "na" may be recorded as an observation but never counts as "pass" and blocks overallStatus="passed" under the conservative 5-check application policy.',
    'All five mandatory checklist fields must be "pass" before recording overallStatus="passed".',
    'Non-empty labTestSummary is treated strictly as an unverified user-entered field note, never verified lab proof.',
    'StandardReference sourceUrl/referenceNumber never auto-verifies verificationStatus; verificationStatus="verified" must be explicit.',
    'Unresolved ("open" or "in_progress") corrective actions block overallStatus="passed".',
    'verificationState="verified_reference" requires a valid, category-matching StandardReference with verificationStatus="verified", valid product/batch references, and no unchecked items.',
    'An invalid inspection record never exposes canRecordPassed=true or canClaimVerifiedReference=true; a structurally valid failed inspection may still reference a verified standard while remaining nonconforming.',
    'Timestamps for active chronological evaluation must follow strict ISO-8601 syntax with up to 9 fractional digits and explicit timezone (Z or ±HH:MM); comparisons use exact nanosecond UTC chronological instants rather than millisecond truncation or raw string order.',
    'Unresolved invalid historical inspection records or invalid historical timestamps always require review and block canApprovePassed=true.',
    'Conflicting inspections at the latest equivalent chronological instant require professional review; inspection IDs never break substantive quality ties.',
    'Corrective action closure timestamps (closedAt) cannot precede the historical nonconforming inspection date/timestamp and cannot follow the passing re-inspection they support (FT-026).',
    'Arbitrary user-entered resolutionReference text alone does not prove resolution or independent verification; automated consistency approval requires documented closure evidence plus a valid, active, batch/product-matching, chronologically subsequent full-pass re-inspection via verifiedReinspectionId (FT-027).',
    'Voiding a nonconforming inspection preserves the historical failure evidence and requires documented review before clean batch approval.',
    'Batch.qualityStatus="passed" requires valid full-pass supporting evidence at the latest chronological instant, zero unresolved corrective actions, zero invalid active inspections, and zero unresolved historical failures.',
  ],
  disclaimerAr:
    'تنبيه: تتحقق هذه السياسة من الاتساق المنطقي للسجلات المدخلة في التطبيق فقط، ولا تمثل مواصفة رسمية أو شهادة سلامة غذائية أو تصريح تداول تجاري.',
  disclaimerEn:
    'Notice: This application policy validates internal record consistency only and does NOT certify food safety, laboratory compliance, or commercial release.',
} as const;

export type QualityIntegrityIssueCode =
  | 'PASSED_WITH_FAILED_CHECK'
  | 'PASSED_WITH_UNCHECKED_ITEM'
  | 'PASSED_WITH_NO_POSITIVE_EVIDENCE'
  | 'PASSED_WITH_PARTIAL_NA_EVIDENCE'
  | 'PASSED_WITH_UNRESOLVED_CORRECTIVE_ACTION'
  | 'VERIFIED_REFERENCE_WITHOUT_STANDARD'
  | 'VERIFIED_REFERENCE_UNVERIFIED_STANDARD'
  | 'VERIFIED_REFERENCE_MISSING_EVIDENCE'
  | 'DUPLICATE_CORRECTIVE_ACTION_ID'
  | 'DUPLICATE_INSPECTION_ID'
  | 'MISSING_PRODUCT_REFERENCE'
  | 'MISSING_BATCH_REFERENCE'
  | 'BATCH_PRODUCT_MISMATCH'
  | 'INSPECTION_BEFORE_PRODUCTION'
  | 'MISSING_STANDARD_REFERENCE'
  | 'STANDARD_CATEGORY_MISMATCH'
  | 'UNSUPPORTED_BATCH_PASSED'
  | 'BATCH_PASSED_CONFLICTING_INSPECTION'
  | 'BATCH_PASSED_UNRESOLVED_CORRECTIVE_ACTION'
  | 'CONFLICTING_LATEST_INSPECTIONS'
  | 'HISTORICAL_FAILURE_UNRESOLVED'
  | 'STANDARD_CATEGORY_CHANGE_CONFLICT'
  | 'INVALID_HISTORICAL_TIMESTAMP'
  | 'INVALID_HISTORICAL_EVIDENCE'
  | 'MISSING_CA_CLOSURE_EVIDENCE'
  | 'INVALID_CA_CHRONOLOGY'
  | 'UNVERIFIED_RESOLUTION_REFERENCE'
  | 'INVALID_VERIFIED_REINSPECTION'
  | 'VOIDED_FAILURE_REQUIRES_REVIEW'
  | 'ARCHIVED_STANDARD_LINK_BLOCKED';

export interface QualityIntegrityIssue {
  code: QualityIntegrityIssueCode;
  severity: 'error' | 'warning';
  path: (string | number)[];
  messageAr: string;
  messageEn: string;
}

export interface InspectionObservationsSummary {
  checks: Array<{ field: QualityCheckField; outcome: InspectionChecklistOutcome }>;
  passCount: number;
  failCount: number;
  notCheckedCount: number;
  naCount: number;
  labTestSummary: string;
  hasUnverifiedLabNote: boolean;
  labNoteClassification: 'unverified_user_note' | 'none';
  correctiveActionsTotal: number;
  openCorrectiveActions: number;
  inProgressCorrectiveActions: number;
  closedCorrectiveActions: number;
  unresolvedCorrectiveActions: number;
}

export interface InspectionEvidenceCompleteness {
  status: 'complete' | 'partial' | 'missing';
  mandatoryChecksTotal: number;
  mandatoryChecksPassed: number;
  failedChecks: QualityCheckField[];
  uncheckedChecks: QualityCheckField[];
  naChecks: QualityCheckField[];
  hasLinkedStandard: boolean;
  standardVerificationStatus: VerificationStatus | 'none' | 'missing_record';
  standardCategoryMatchesProduct: boolean | null;
  hasUnverifiedLabNote: boolean;
}

export interface InspectionComputedConsistency {
  status:
    | 'consistent_verified_reference'
    | 'consistent_user_recorded'
    | 'review_required'
    | 'blocked_or_conflicting'
    | 'nonconforming';
  valid: boolean;
  canRecordPassed: boolean;
  canClaimVerifiedReference: boolean;
  issues: QualityIntegrityIssue[];
}

export interface InspectionRecordedAssessment {
  overallStatus: BatchQualityStatus;
  verificationState: QualityInspection['verificationState'];
  inspectorName: string;
  inspectionDate: string;
}

export interface ReleaseAuthorityAssessment {
  status: 'not_certified_or_released';
  certifiesFoodSafety: false;
  authorizesCommercialRelease: false;
  disclaimerAr: string;
  disclaimerEn: string;
}

export interface InspectionIntegrityAudit {
  recordedObservations: InspectionObservationsSummary;
  evidenceCompleteness: InspectionEvidenceCompleteness;
  computedConsistency: InspectionComputedConsistency;
  recordedAssessment: InspectionRecordedAssessment;
  releaseAuthority: ReleaseAuthorityAssessment;
}

export interface BatchQualityEvaluation {
  recordedAssessment: {
    qualityStatus: BatchQualityStatus;
  };
  evidenceCompleteness: {
    linkedInspectionsCount: number;
    validPassingInspectionsCount: number;
    unresolvedCorrectiveActionsCount: number;
    hasUnverifiedStandardOnLatest: boolean;
    hasUnverifiedLabNoteOnLatest: boolean;
    latestInspectionId: string | null;
    latestInspectionAudit: InspectionIntegrityAudit | null;
  };
  computedConsistency: {
    status:
      | 'consistent_passed'
      | 'unsupported_passed'
      | 'nonconforming'
      | 'conditional'
      | 'review_required'
      | 'pending_or_missing';
    canApprovePassed: boolean;
    requiresReview: boolean;
    issues: QualityIntegrityIssue[];
  };
  releaseAuthority: ReleaseAuthorityAssessment;
}

export interface AuditInspectionOptions {
  mode?: 'inspect' | 'create' | 'update';
  targetId?: string;
}

export function isActiveInspection(
  inspection: Pick<QualityInspection, 'lifecycleState'>
): boolean {
  return inspection.lifecycleState !== 'voided' && inspection.lifecycleState !== 'superseded';
}

export function createReleaseAuthorityAssessment(): ReleaseAuthorityAssessment {
  return {
    status: 'not_certified_or_released',
    certifiesFoodSafety: false,
    authorizesCommercialRelease: false,
    disclaimerAr: APPLICATION_QUALITY_CHECKLIST_POLICY.disclaimerAr,
    disclaimerEn: APPLICATION_QUALITY_CHECKLIST_POLICY.disclaimerEn,
  };
}

export function formatQualityIntegrityIssue(
  issue: QualityIntegrityIssue,
  language: Language
): string {
  return language === 'ar' ? issue.messageAr : issue.messageEn;
}

interface ParsedInspectionChronology {
  dayNumber: number;
  epochNs: bigint;
  createdUtcDayNumber: number;
}

function parseInspectionChronology(
  inspection: Pick<QualityInspection, 'inspectionDate' | 'createdAt'>
): ParsedInspectionChronology | null {
  const dayNumber = parseDateOnlyToDayNumber(inspection.inspectionDate);
  const createdParsed = parseIsoTimestampWithTimezone(inspection.createdAt);
  if (dayNumber === null || !createdParsed.ok) {
    return null;
  }
  return {
    dayNumber,
    epochNs: createdParsed.epochNs,
    createdUtcDayNumber: createdParsed.utcDayNumber,
  };
}

function compareParsedChronology(
  a: ParsedInspectionChronology,
  b: ParsedInspectionChronology
): number {
  if (a.dayNumber !== b.dayNumber) {
    return a.dayNumber < b.dayNumber ? -1 : 1;
  }
  if (a.epochNs !== b.epochNs) {
    return a.epochNs < b.epochNs ? -1 : 1;
  }
  return 0;
}

export interface ClosureEvidenceCheckResult {
  ok: boolean;
  reasonCode?:
    | 'NOT_CLOSED'
    | 'MISSING_CLOSURE_EVIDENCE'
    | 'INVALID_CLOSED_AT'
    | 'MISSING_CLOSED_BY'
    | 'MISSING_RESOLUTION_REFERENCE'
    | 'INVALID_CA_CHRONOLOGY'
    | 'UNVERIFIED_RESOLUTION_REFERENCE_ONLY'
    | 'INVALID_VERIFIED_REINSPECTION';
}

/**
 * Verifies documented closure evidence and temporal consistency for closing a CorrectiveAction (FT-025 / FT-026 / FT-027).
 * - A CA cannot be closed chronologically before the historical inspection it resolves.
 * - Arbitrary user-entered `resolutionReference` text is recorded metadata only and NEVER proves resolution
 *   for automated `canApprovePassed`; a valid, active, batch/product-matching, chronologically subsequent
 *   full-pass re-inspection (`verifiedReinspectionId`) is required.
 */
export function hasDocumentedClosureEvidence(
  ca: CorrectiveAction,
  auditedBatchInspections: Array<{
    inspection: QualityInspection;
    audit: InspectionIntegrityAudit;
  }>,
  historicalInspection: QualityInspection,
  options: { allowRecordedReferenceOnly?: boolean } = {}
): ClosureEvidenceCheckResult {
  if (ca.status !== 'closed') {
    return { ok: false, reasonCode: 'NOT_CLOSED' };
  }
  if (!ca.closureEvidence || ca.closureEvidence.trim().length < 3) {
    return { ok: false, reasonCode: 'MISSING_CLOSURE_EVIDENCE' };
  }
  const closedParsed = parseIsoTimestampWithTimezone(ca.closedAt);
  if (!closedParsed.ok) {
    return { ok: false, reasonCode: 'INVALID_CLOSED_AT' };
  }
  if (!ca.closedBy || ca.closedBy.trim().length < 2) {
    return { ok: false, reasonCode: 'MISSING_CLOSED_BY' };
  }

  // FT-026: Corrective action closure cannot precede the historical nonconformance
  const histTime = parseInspectionChronology(historicalInspection);
  if (!histTime) {
    return { ok: false, reasonCode: 'INVALID_CA_CHRONOLOGY' };
  }
  if (
    closedParsed.utcDayNumber < histTime.dayNumber ||
    closedParsed.epochNs < histTime.epochNs
  ) {
    return { ok: false, reasonCode: 'INVALID_CA_CHRONOLOGY' };
  }

  const verifiedReinsId = ca.verifiedReinspectionId?.trim() ?? '';
  const resolutionRef = ca.resolutionReference?.trim() ?? '';
  if (!verifiedReinsId && !resolutionRef) {
    return { ok: false, reasonCode: 'MISSING_RESOLUTION_REFERENCE' };
  }

  if (!verifiedReinsId) {
    if (options.allowRecordedReferenceOnly) {
      return { ok: true };
    }
    // FT-027: Recorded text reference alone does NOT substantiate automated batch approval
    return { ok: false, reasonCode: 'UNVERIFIED_RESOLUTION_REFERENCE_ONLY' };
  }

  const reinsEntry = auditedBatchInspections.find(
    ({ inspection }) => inspection.id === verifiedReinsId
  );
  if (
    !reinsEntry ||
    reinsEntry.inspection.id === historicalInspection.id ||
    reinsEntry.inspection.batchId !== historicalInspection.batchId ||
    reinsEntry.inspection.productId !== historicalInspection.productId ||
    !isActiveInspection(reinsEntry.inspection) ||
    reinsEntry.inspection.overallStatus !== 'passed' ||
    !reinsEntry.audit.computedConsistency.valid ||
    !reinsEntry.audit.computedConsistency.canRecordPassed
  ) {
    return { ok: false, reasonCode: 'INVALID_VERIFIED_REINSPECTION' };
  }

  const reinsTime = parseInspectionChronology(reinsEntry.inspection);
  if (!reinsTime || compareParsedChronology(reinsTime, histTime) <= 0) {
    return { ok: false, reasonCode: 'INVALID_VERIFIED_REINSPECTION' };
  }

  // FT-026: Passing re-inspection must occur on or after corrective action closure
  if (reinsTime.dayNumber < closedParsed.utcDayNumber) {
    return { ok: false, reasonCode: 'INVALID_CA_CHRONOLOGY' };
  }
  if (
    reinsTime.dayNumber === closedParsed.utcDayNumber &&
    reinsTime.createdUtcDayNumber === closedParsed.utcDayNumber &&
    reinsTime.epochNs < closedParsed.epochNs
  ) {
    return { ok: false, reasonCode: 'INVALID_CA_CHRONOLOGY' };
  }

  return { ok: true };
}

/**
 * Pure single-record decision-consistency check for a QualityInspection.
 * Does not require cross-entity database lookup.
 */
export function auditInspectionRecordConsistency(
  inspection: QualityInspection
): QualityIntegrityIssue[] {
  const issues: QualityIntegrityIssue[] = [];

  const checks = QUALITY_MANDATORY_CHECK_FIELDS.map((field) => ({
    field,
    outcome: inspection[field],
  }));

  const passChecks = checks.filter((c) => c.outcome === 'pass');
  const failChecks = checks.filter((c) => c.outcome === 'fail');
  const uncheckedChecks = checks.filter((c) => c.outcome === 'not_checked');
  const naChecks = checks.filter((c) => c.outcome === 'na');

  // Timestamp integrity (FT-024): createdAt must be valid ISO-8601 with explicit timezone
  const createdParsed = parseIsoTimestampWithTimezone(inspection.createdAt);
  if (!createdParsed.ok) {
    issues.push({
      code: 'INVALID_HISTORICAL_TIMESTAMP',
      severity: 'error',
      path: ['createdAt'],
      messageAr: `الطابع الزمني لإنشاء الفحص (${inspection.createdAt}) غير صالح أو يفتقر إلى منطقة زمنية صريحة (ISO-8601 + Z/±HH:MM).`,
      messageEn: `Inspection createdAt timestamp (${inspection.createdAt}) is invalid or missing an explicit timezone (ISO-8601 with Z or ±HH:MM).`,
    });
  }

  const inspectionDay = parseDateOnlyToDayNumber(inspection.inspectionDate);

  // Check duplicate corrective action IDs (case-insensitive), closedAt timestamp syntax, and CA chronology
  const seenCaIds = new Set<string>();
  inspection.correctiveActions.forEach((ca, idx) => {
    const normalizedId = ca.id.trim().toLowerCase();
    if (seenCaIds.has(normalizedId)) {
      issues.push({
        code: 'DUPLICATE_CORRECTIVE_ACTION_ID',
        severity: 'error',
        path: ['correctiveActions', idx, 'id'],
        messageAr: `معرف الإجراء التصحيحي "${ca.id}" مكرر داخل نفس سجل الفحص.`,
        messageEn: `Duplicate corrective action ID "${ca.id}" within the same inspection record.`,
      });
    }
    seenCaIds.add(normalizedId);

    if (ca.closedAt) {
      const closedParsed = parseIsoTimestampWithTimezone(ca.closedAt);
      if (!closedParsed.ok) {
        issues.push({
          code: 'INVALID_HISTORICAL_TIMESTAMP',
          severity: 'error',
          path: ['correctiveActions', idx, 'closedAt'],
          messageAr: `طابع إغلاق الإجراء التصحيحي "${ca.id}" (${ca.closedAt}) غير صالح أو يفتقر إلى منطقة زمنية صريحة.`,
          messageEn: `Corrective action "${ca.id}" closedAt timestamp (${ca.closedAt}) is invalid or lacks an explicit timezone.`,
        });
      } else if (
        (inspectionDay !== null && closedParsed.utcDayNumber < inspectionDay) ||
        (createdParsed.ok && closedParsed.epochNs < createdParsed.epochNs)
      ) {
        issues.push({
          code: 'INVALID_CA_CHRONOLOGY',
          severity: 'error',
          path: ['correctiveActions', idx, 'closedAt'],
          messageAr: `طابع إغلاق الإجراء التصحيحي "${ca.id}" (${ca.closedAt}) يسبق تاريخ/وقت الفحص المرتبط (${inspection.inspectionDate}).`,
          messageEn: `Corrective action "${ca.id}" closedAt (${ca.closedAt}) precedes the nonconforming inspection (${inspection.inspectionDate}).`,
        });
      }
    }
  });

  const unresolvedCAs = inspection.correctiveActions.filter(
    (ca) => ca.status === 'open' || ca.status === 'in_progress'
  );

  if (inspection.overallStatus === 'passed') {
    if (failChecks.length > 0) {
      const namesAr = failChecks.map((c) => QUALITY_CHECK_FIELD_LABELS[c.field].ar).join('، ');
      const namesEn = failChecks.map((c) => QUALITY_CHECK_FIELD_LABELS[c.field].en).join(', ');
      issues.push({
        code: 'PASSED_WITH_FAILED_CHECK',
        severity: 'error',
        path: ['overallStatus'],
        messageAr: `لا يمكن اعتماد نتيجة الفحص "مطابق" مع وجود بنود غير مستوفاة: ${namesAr}.`,
        messageEn: `Inspection cannot be marked as passed while mandatory checks failed: ${namesEn}.`,
      });
    }

    if (uncheckedChecks.length > 0) {
      const namesAr = uncheckedChecks.map((c) => QUALITY_CHECK_FIELD_LABELS[c.field].ar).join('، ');
      const namesEn = uncheckedChecks.map((c) => QUALITY_CHECK_FIELD_LABELS[c.field].en).join(', ');
      issues.push({
        code: 'PASSED_WITH_UNCHECKED_ITEM',
        severity: 'error',
        path: ['overallStatus'],
        messageAr: `لا يمكن اعتماد نتيجة الفحص "مطابق" قبل فحص البنود المعلقة: ${namesAr}.`,
        messageEn: `Inspection cannot be marked as passed while items remain not checked: ${namesEn}.`,
      });
    }

    if (passChecks.length === 0) {
      issues.push({
        code: 'PASSED_WITH_NO_POSITIVE_EVIDENCE',
        severity: 'error',
        path: ['overallStatus'],
        messageAr:
          'لا يمكن اعتماد نتيجة "مطابق" عندما تكون جميع البنود "لا ينطبق" أو بدون أي تحقق إيجابي (لا ينطبق ≠ مطابق).',
        messageEn:
          'Inspection cannot be marked as passed with zero passing checks ("N/A" is never equivalent to "Pass").',
      });
    } else if (naChecks.length > 0) {
      const namesAr = naChecks.map((c) => QUALITY_CHECK_FIELD_LABELS[c.field].ar).join('، ');
      const namesEn = naChecks.map((c) => QUALITY_CHECK_FIELD_LABELS[c.field].en).join(', ');
      issues.push({
        code: 'PASSED_WITH_PARTIAL_NA_EVIDENCE',
        severity: 'error',
        path: ['overallStatus'],
        messageAr: `لا يمكن اعتماد نتيجة "مطابق" بأدلة إلزامية جزئية (توجد بنود "لا ينطبق": ${namesAr}). يلزم استيفاء جميع البنود الخمسة أو تحويل النتيجة إلى مراجعة مختص.`,
        messageEn: `Partial mandatory evidence ("N/A" in ${namesEn}) cannot support an unqualified "passed" result; all five mandatory checks must pass.`,
      });
    }

    if (unresolvedCAs.length > 0) {
      issues.push({
        code: 'PASSED_WITH_UNRESOLVED_CORRECTIVE_ACTION',
        severity: 'error',
        path: ['correctiveActions'],
        messageAr: `لا يمكن اعتماد نتيجة "مطابق" مع وجود ${unresolvedCAs.length} إجراء/إجراءات تصحيحية مفتوحة أو قيد التنفيذ.`,
        messageEn: `Inspection cannot be marked as passed while ${unresolvedCAs.length} corrective action(s) remain open or in progress.`,
      });
    }
  }

  if (inspection.verificationState === 'verified_reference') {
    if (!inspection.standardReferenceId) {
      issues.push({
        code: 'VERIFIED_REFERENCE_WITHOUT_STANDARD',
        severity: 'error',
        path: ['verificationState'],
        messageAr:
          'لا يمكن تصنيف التحقق كـ "مستند إلى مرجع موثق" بدون ربط مواصفة مرجعية.',
        messageEn:
          'Verification state cannot be "verified_reference" without a linked StandardReference.',
      });
    }

    if (uncheckedChecks.length > 0 || (passChecks.length === 0 && failChecks.length === 0)) {
      issues.push({
        code: 'VERIFIED_REFERENCE_MISSING_EVIDENCE',
        severity: 'error',
        path: ['verificationState'],
        messageAr:
          'لا يمكن تصنيف التحقق كـ "مستند إلى مرجع موثق" مع وجود بنود غير مفحوصة أو غياب الأدلة.',
        messageEn:
          'Verification state cannot be "verified_reference" while checklist evidence is missing or unchecked.',
      });
    }
  }

  return issues;
}

/**
 * Full 5-part quality inspection audit separating:
 * 1) recordedObservations
 * 2) evidenceCompleteness
 * 3) computedConsistency
 * 4) recordedAssessment
 * 5) releaseAuthority
 */
export function auditInspectionIntegrity(
  inspection: QualityInspection,
  db?: Pick<FoodTraceDatabase, 'products' | 'batches' | 'standards' | 'inspections'>,
  options: AuditInspectionOptions = {}
): InspectionIntegrityAudit {
  const checks = QUALITY_MANDATORY_CHECK_FIELDS.map((field) => ({
    field,
    outcome: inspection[field],
  }));

  const passChecks = checks.filter((c) => c.outcome === 'pass');
  const failChecks = checks.filter((c) => c.outcome === 'fail');
  const uncheckedChecks = checks.filter((c) => c.outcome === 'not_checked');
  const naChecks = checks.filter((c) => c.outcome === 'na');

  const openCA = inspection.correctiveActions.filter((ca) => ca.status === 'open').length;
  const inProgressCA = inspection.correctiveActions.filter(
    (ca) => ca.status === 'in_progress'
  ).length;
  const closedCA = inspection.correctiveActions.filter((ca) => ca.status === 'closed').length;
  const unresolvedCA = openCA + inProgressCA;
  const hasUnverifiedLabNote = inspection.labTestSummary.trim().length > 0;

  const recordedObservations: InspectionObservationsSummary = {
    checks,
    passCount: passChecks.length,
    failCount: failChecks.length,
    notCheckedCount: uncheckedChecks.length,
    naCount: naChecks.length,
    labTestSummary: inspection.labTestSummary,
    hasUnverifiedLabNote,
    labNoteClassification: hasUnverifiedLabNote ? 'unverified_user_note' : 'none',
    correctiveActionsTotal: inspection.correctiveActions.length,
    openCorrectiveActions: openCA,
    inProgressCorrectiveActions: inProgressCA,
    closedCorrectiveActions: closedCA,
    unresolvedCorrectiveActions: unresolvedCA,
  };

  const issues: QualityIntegrityIssue[] = [...auditInspectionRecordConsistency(inspection)];

  let product: Product | undefined;
  let standard: StandardReference | undefined;
  let standardCategoryMatchesProduct: boolean | null = null;
  let standardVerificationStatus: VerificationStatus | 'none' | 'missing_record' = 'none';

  if (db) {
    const mode = options.mode ?? 'inspect';
    const existingTarget =
      mode === 'update' && options.targetId
        ? db.inspections.find((ins) => ins.id === options.targetId)
        : undefined;

    if (mode === 'create') {
      if (
        db.inspections.some((ins) => ins.id.toLowerCase() === inspection.id.toLowerCase())
      ) {
        issues.push({
          code: 'DUPLICATE_INSPECTION_ID',
          severity: 'error',
          path: ['id'],
          messageAr: `معرف سجل الفحص "${inspection.id}" مستخدم مسبقًا.`,
          messageEn: `Inspection ID "${inspection.id}" already exists.`,
        });
      }
    } else if (mode === 'update') {
      if (
        db.inspections.some(
          (ins) =>
            ins.id !== options.targetId &&
            ins.id.toLowerCase() === inspection.id.toLowerCase()
        )
      ) {
        issues.push({
          code: 'DUPLICATE_INSPECTION_ID',
          severity: 'error',
          path: ['id'],
          messageAr: `معرف سجل الفحص "${inspection.id}" مستخدم لسجل آخر.`,
          messageEn: `Inspection ID "${inspection.id}" is already assigned to another inspection.`,
        });
      }
    } else {
      const matchingIds = db.inspections.filter(
        (ins) => ins.id.toLowerCase() === inspection.id.toLowerCase()
      );
      if (matchingIds.length > 1) {
        issues.push({
          code: 'DUPLICATE_INSPECTION_ID',
          severity: 'error',
          path: ['id'],
          messageAr: `معرف سجل الفحص "${inspection.id}" مكرر في قاعدة البيانات.`,
          messageEn: `Duplicate inspection ID "${inspection.id}" detected in stored records.`,
        });
      }
    }

    product = db.products.find((p) => p.id === inspection.productId);
    if (!product) {
      issues.push({
        code: 'MISSING_PRODUCT_REFERENCE',
        severity: 'error',
        path: ['productId'],
        messageAr: 'المنتج المرتبط بفحص الجودة غير موجود.',
        messageEn: `Referenced product "${inspection.productId}" does not exist.`,
      });
    }

    if (inspection.batchId) {
      const batch = db.batches.find((b) => b.id === inspection.batchId);
      if (!batch) {
        issues.push({
          code: 'MISSING_BATCH_REFERENCE',
          severity: 'error',
          path: ['batchId'],
          messageAr: 'الدفعة المرتبطة بفحص الجودة غير موجودة.',
          messageEn: `Referenced batch "${inspection.batchId}" does not exist.`,
        });
      } else {
        if (batch.productId !== inspection.productId) {
          issues.push({
            code: 'BATCH_PRODUCT_MISMATCH',
            severity: 'error',
            path: ['batchId'],
            messageAr: 'الدفعة المختارة لا تنتمي إلى المنتج المحدد في الفحص.',
            messageEn: 'Selected batch does not belong to the inspection product.',
          });
        }
        const insDay = parseDateOnlyToDayNumber(inspection.inspectionDate);
        const prodDay = parseDateOnlyToDayNumber(batch.productionDate);
        if (insDay !== null && prodDay !== null && insDay < prodDay) {
          issues.push({
            code: 'INSPECTION_BEFORE_PRODUCTION',
            severity: 'error',
            path: ['inspectionDate'],
            messageAr: `تاريخ الفحص (${inspection.inspectionDate}) يسبق تاريخ إنتاج الدفعة (${batch.productionDate}).`,
            messageEn: `Inspection date (${inspection.inspectionDate}) cannot precede batch production date (${batch.productionDate}).`,
          });
        }
      }
    }

    if (inspection.standardReferenceId) {
      standard = db.standards.find((s) => s.id === inspection.standardReferenceId);
      if (!standard) {
        standardVerificationStatus = 'missing_record';
        issues.push({
          code: 'MISSING_STANDARD_REFERENCE',
          severity: 'error',
          path: ['standardReferenceId'],
          messageAr: `المواصفة المرجعية المرتبطة "${inspection.standardReferenceId}" غير موجودة.`,
          messageEn: `Linked standard reference "${inspection.standardReferenceId}" does not exist.`,
        });
      } else {
        standardVerificationStatus = standard.verificationStatus;
        if (
          standard.lifecycleState === 'archived' &&
          (mode === 'create' ||
            (mode === 'update' &&
              existingTarget?.standardReferenceId !== inspection.standardReferenceId))
        ) {
          issues.push({
            code: 'ARCHIVED_STANDARD_LINK_BLOCKED',
            severity: 'error',
            path: ['standardReferenceId'],
            messageAr: `المواصفة المرجعية "${standard.referenceNumber}" مؤرشفة ولا يمكن ربط فحص جديد بها.`,
            messageEn: `Standard reference "${standard.referenceNumber}" is archived and cannot be linked to new inspections.`,
          });
        }
        if (product) {
          standardCategoryMatchesProduct = standard.category === product.category;
          if (!standardCategoryMatchesProduct) {
            issues.push({
              code: 'STANDARD_CATEGORY_MISMATCH',
              severity: 'error',
              path: ['standardReferenceId'],
              messageAr: `تصنيف المواصفة المرجعية (${standard.category}) لا يطابق تصنيف المنتج (${product.category}).`,
              messageEn: `Linked standard category (${standard.category}) does not match product category (${product.category}).`,
            });
          }
        }
        if (
          inspection.verificationState === 'verified_reference' &&
          standard.verificationStatus !== 'verified'
        ) {
          issues.push({
            code: 'VERIFIED_REFERENCE_UNVERIFIED_STANDARD',
            severity: 'error',
            path: ['verificationState'],
            messageAr: `لا يمكن تصنيف التحقق كـ "مستند إلى مرجع موثق" لأن المواصفة المرتبطة (${standard.referenceNumber}) لا تزال في حالة "${standard.verificationStatus}".`,
            messageEn: `Verification state cannot be "verified_reference" because linked standard (${standard.referenceNumber}) has verificationStatus="${standard.verificationStatus}".`,
          });
        }
      }
    }
  } else if (inspection.standardReferenceId) {
    standardVerificationStatus = 'pending_review';
  }

  const evidenceStatus: InspectionEvidenceCompleteness['status'] =
    passChecks.length === 0 && failChecks.length === 0
      ? 'missing'
      : uncheckedChecks.length === 0 && naChecks.length === 0
        ? 'complete'
        : 'partial';

  const evidenceCompleteness: InspectionEvidenceCompleteness = {
    status: evidenceStatus,
    mandatoryChecksTotal: QUALITY_MANDATORY_CHECK_FIELDS.length,
    mandatoryChecksPassed: passChecks.length,
    failedChecks: failChecks.map((c) => c.field),
    uncheckedChecks: uncheckedChecks.map((c) => c.field),
    naChecks: naChecks.map((c) => c.field),
    hasLinkedStandard: Boolean(inspection.standardReferenceId),
    standardVerificationStatus,
    standardCategoryMatchesProduct,
    hasUnverifiedLabNote,
  };

  const hasErrorIssues = issues.some((i) => i.severity === 'error');
  const allMandatoryPassed =
    passChecks.length === QUALITY_MANDATORY_CHECK_FIELDS.length &&
    failChecks.length === 0 &&
    uncheckedChecks.length === 0 &&
    naChecks.length === 0;

  const canRecordPassed =
    isActiveInspection(inspection) &&
    !hasErrorIssues &&
    allMandatoryPassed &&
    unresolvedCA === 0;

  const canClaimVerifiedReference =
    !hasErrorIssues &&
    Boolean(inspection.standardReferenceId) &&
    standardVerificationStatus === 'verified' &&
    standardCategoryMatchesProduct === true &&
    uncheckedChecks.length === 0 &&
    (allMandatoryPassed || failChecks.length > 0);

  let consistencyStatus: InspectionComputedConsistency['status'];
  if (hasErrorIssues) {
    consistencyStatus = 'blocked_or_conflicting';
  } else if (inspection.overallStatus === 'failed' || failChecks.length > 0) {
    consistencyStatus = 'nonconforming';
  } else if (
    inspection.overallStatus === 'passed' &&
    allMandatoryPassed &&
    inspection.verificationState === 'verified_reference' &&
    standardVerificationStatus === 'verified'
  ) {
    consistencyStatus = 'consistent_verified_reference';
  } else if (inspection.overallStatus === 'passed' && allMandatoryPassed) {
    consistencyStatus = 'consistent_user_recorded';
  } else {
    consistencyStatus = 'review_required';
  }

  return {
    recordedObservations,
    evidenceCompleteness,
    computedConsistency: {
      status: consistencyStatus,
      valid: !hasErrorIssues,
      canRecordPassed,
      canClaimVerifiedReference,
      issues,
    },
    recordedAssessment: {
      overallStatus: inspection.overallStatus,
      verificationState: inspection.verificationState,
      inspectorName: inspection.inspectorName,
      inspectionDate: inspection.inspectionDate,
    },
    releaseAuthority: createReleaseAuthorityAssessment(),
  };
}

export function sortInspectionsNewestFirst(
  inspections: QualityInspection[]
): QualityInspection[] {
  return [...inspections].sort((a, b) => {
    const chronoA = parseInspectionChronology(a);
    const chronoB = parseInspectionChronology(b);
    if (chronoA && chronoB) {
      const diff = compareParsedChronology(chronoB, chronoA);
      if (diff !== 0) return diff;
    } else if (chronoA && !chronoB) {
      return -1;
    } else if (!chronoA && chronoB) {
      return 1;
    } else {
      const dateDiff = b.inspectionDate.localeCompare(a.inspectionDate);
      if (dateDiff !== 0) return dateDiff;
      const createdDiff = b.createdAt.localeCompare(a.createdAt);
      if (createdDiff !== 0) return createdDiff;
    }
    return b.id.localeCompare(a.id);
  });
}

/**
 * Evaluates a batch's recorded qualityStatus against all linked QualityInspection
 * evidence without modifying historical stored data.
 *
 * G1-C / FT-023 / FT-024 / FT-025 guarantees:
 * - Chronological instants are parsed and compared numerically in UTC (Z vs ±HH:MM offsets never misorder).
 * - Invalid historical timestamps are flagged as INVALID_HISTORICAL_TIMESTAMP and block approval without fabricating timestamps or using IDs as tie-breakers.
 * - Unresolved invalid active historical inspections emit INVALID_HISTORICAL_EVIDENCE and block canApprovePassed=true.
 * - Prior nonconformances require valid structure, unique CA IDs, documented CA closure evidence, and strictly newer valid active full-pass re-inspection.
 * - Voided failed inspections retain evidence and flag VOIDED_FAILURE_REQUIRES_REVIEW unless backed by documented CA closure & strictly newer active pass (or explicit professional review).
 */
export function evaluateBatchQualityStatus(
  batch: Batch,
  db: Pick<FoodTraceDatabase, 'products' | 'batches' | 'standards' | 'inspections'>
): BatchQualityEvaluation {
  const linkedInspections = db.inspections.filter((ins) => ins.batchId === batch.id);

  const auditedAll = linkedInspections.map((ins) => ({
    inspection: ins,
    audit: auditInspectionIntegrity(ins, db, { mode: 'inspect' }),
    chronology: parseInspectionChronology(ins),
  }));

  const activeAudited = auditedAll.filter(({ inspection }) => isActiveInspection(inspection));
  const voidedAudited = auditedAll.filter(
    ({ inspection }) => inspection.lifecycleState === 'voided'
  );

  const invalidTimestampActive = activeAudited.filter((entry) => entry.chronology === null);
  const validTimeActive = activeAudited.filter(
    (entry): entry is typeof entry & { chronology: ParsedInspectionChronology } =>
      entry.chronology !== null
  );

  let latestTimestampGroup: typeof validTimeActive = [];
  if (validTimeActive.length > 0) {
    let newestAnchor = validTimeActive[0].chronology;
    for (let i = 1; i < validTimeActive.length; i += 1) {
      if (compareParsedChronology(validTimeActive[i].chronology, newestAnchor) > 0) {
        newestAnchor = validTimeActive[i].chronology;
      }
    }
    latestTimestampGroup = validTimeActive.filter(
      (entry) => compareParsedChronology(entry.chronology, newestAnchor) === 0
    );
  }

  const latestGroupSet = new Set<(typeof auditedAll)[number]>(latestTimestampGroup);
  const priorActiveInspections = activeAudited.filter((entry) => !latestGroupSet.has(entry));

  const validPassingInspections = activeAudited.filter(
    ({ inspection, audit }) =>
      inspection.overallStatus === 'passed' &&
      audit.computedConsistency.valid &&
      audit.computedConsistency.canRecordPassed
  );

  const unresolvedCorrectiveActionsCount = activeAudited.reduce(
    (sum, { audit }) => sum + audit.recordedObservations.unresolvedCorrectiveActions,
    0
  );

  const invalidActiveInspections = activeAudited.filter(
    ({ audit }) => !audit.computedConsistency.valid
  );
  const hasInvalidTimestamp = invalidTimestampActive.length > 0;
  const hasInvalidNonTimestampEvidence = invalidActiveInspections.some(({ audit }) =>
    audit.computedConsistency.issues.some(
      (i) => i.code !== 'INVALID_HISTORICAL_TIMESTAMP' && i.code !== 'INVALID_CA_CHRONOLOGY'
    )
  );
  const hasInspectionCaChronologyIssue = invalidActiveInspections.some(({ audit }) =>
    audit.computedConsistency.issues.some((i) => i.code === 'INVALID_CA_CHRONOLOGY')
  );
  const hasInvalidLinkedInspection = invalidActiveInspections.length > 0;

  const allLatestValidPassed =
    !hasInvalidTimestamp &&
    latestTimestampGroup.length > 0 &&
    latestTimestampGroup.every(
      ({ inspection, audit }) =>
        inspection.overallStatus === 'passed' &&
        audit.computedConsistency.valid &&
        audit.computedConsistency.canRecordPassed
    );

  const latestOutcomeSignatures = new Set(
    latestTimestampGroup.map(
      ({ inspection, audit }) =>
        `${inspection.overallStatus}:${audit.computedConsistency.valid}:${audit.computedConsistency.canRecordPassed}`
    )
  );
  const latestHasPass = latestTimestampGroup.some(
    ({ inspection }) => inspection.overallStatus === 'passed'
  );
  const latestHasNonPass = latestTimestampGroup.some(
    ({ inspection, audit }) =>
      inspection.overallStatus !== 'passed' ||
      !audit.computedConsistency.valid ||
      !audit.computedConsistency.canRecordPassed
  );
  const latestHasFailed = latestTimestampGroup.some(
    ({ inspection, audit }) =>
      inspection.overallStatus === 'failed' || audit.recordedObservations.failCount > 0
  );
  const latestHasConflict =
    latestTimestampGroup.length > 1 &&
    (latestOutcomeSignatures.size > 1 || (latestHasPass && latestHasNonPass));

  // FT-025 / FT-026 / FT-027: Prior nonconformances require valid structure, unique CA IDs,
  // chronologically valid documented closure evidence, AND a valid linked passing re-inspection.
  let hasClosedCaMissingEvidence = false;
  let hasClosureCaChronologyIssue = hasInspectionCaChronologyIssue;
  let hasUnverifiedResolutionRef = false;
  let hasInvalidVerifiedReinspection = false;

  const unresolvedHistoricalFailures = priorActiveInspections.filter(({ inspection, audit }) => {
    const isHistoricalNonconformance =
      inspection.overallStatus === 'failed' ||
      inspection.overallStatus === 'conditional' ||
      audit.recordedObservations.failCount > 0;
    if (!isHistoricalNonconformance) return false;

    // Must be structurally valid (including unique CA IDs and valid timestamps)
    if (!audit.computedConsistency.valid) {
      return true;
    }

    if (inspection.correctiveActions.length === 0) {
      return true;
    }

    const closureResults = inspection.correctiveActions.map((ca) =>
      hasDocumentedClosureEvidence(ca, activeAudited, inspection)
    );
    const allCAsDocumentedClosed = closureResults.every((res) => res.ok);
    for (const res of closureResults) {
      if (res.ok) continue;
      if (res.reasonCode === 'INVALID_CA_CHRONOLOGY') {
        hasClosureCaChronologyIssue = true;
      } else if (res.reasonCode === 'UNVERIFIED_RESOLUTION_REFERENCE_ONLY') {
        hasUnverifiedResolutionRef = true;
      } else if (res.reasonCode === 'INVALID_VERIFIED_REINSPECTION') {
        hasInvalidVerifiedReinspection = true;
      } else if (
        res.reasonCode === 'MISSING_CLOSURE_EVIDENCE' ||
        res.reasonCode === 'INVALID_CLOSED_AT' ||
        res.reasonCode === 'MISSING_CLOSED_BY' ||
        res.reasonCode === 'MISSING_RESOLUTION_REFERENCE'
      ) {
        if (inspection.correctiveActions.every((ca) => ca.status === 'closed')) {
          hasClosedCaMissingEvidence = true;
        }
      }
    }

    const isSupersededByNewerPass =
      allLatestValidPassed &&
      unresolvedCorrectiveActionsCount === 0 &&
      !latestHasConflict &&
      !hasInvalidTimestamp;

    return !(allCAsDocumentedClosed && isSupersededByNewerPass);
  });

  // Voided nonconforming inspections preserve historical warning evidence (H06)
  const voidedFailures = voidedAudited.filter(({ inspection, audit }) => {
    return (
      inspection.overallStatus === 'failed' ||
      inspection.overallStatus === 'conditional' ||
      audit.recordedObservations.failCount > 0
    );
  });

  const issues: QualityIntegrityIssue[] = [];

  if (hasInvalidTimestamp) {
    issues.push({
      code: 'INVALID_HISTORICAL_TIMESTAMP',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `تحتوي سجلات الفحص للدفعة "${batch.batchNumber}" على طابع زمني غير صالح أو بدون منطقة زمنية صريحة، مما يمنع الاعتماد التلقائي ويتطلب مراجعة.`,
      messageEn: `Inspection records for batch "${batch.batchNumber}" contain an invalid timestamp or missing explicit timezone, requiring review before approval.`,
    });
  }

  // FT-023: Unresolved invalid active historical evidence must explicitly block approval and surface an issue
  if (hasInvalidNonTimestampEvidence) {
    issues.push({
      code: 'INVALID_HISTORICAL_EVIDENCE',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `توجد أدلة فحص غير صالحة أو متناقضة في تاريخ الدفعة "${batch.batchNumber}" تمنع اعتماد حالة "مطابق" قبل المعالجة والمراجعة.`,
      messageEn: `Invalid or conflicting historical inspection evidence exists for batch "${batch.batchNumber}", blocking "passed" approval until reviewed and corrected.`,
    });
  }

  if (hasClosureCaChronologyIssue) {
    issues.push({
      code: 'INVALID_CA_CHRONOLOGY',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `التسلسل الزمني لإغلاق الإجراءات التصحيحية للدفعة "${batch.batchNumber}" غير متسق (إغلاق يسبق الفحص غير المطابق أو يلي إعادة الفحص).`,
      messageEn: `Corrective action closure chronology for batch "${batch.batchNumber}" is inconsistent (closure precedes the nonconforming inspection or follows the linked passing re-inspection).`,
    });
  }

  if (hasUnverifiedResolutionRef) {
    issues.push({
      code: 'UNVERIFIED_RESOLUTION_REFERENCE',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `إغلاق الإجراء التصحيحي للدفعة "${batch.batchNumber}" يستند إلى نص مرجعي مسجل من المستخدم فقط دون ربط إعادة فحص مطابقة موثقة، مما يتطلب مراجعة المختص.`,
      messageEn: `Corrective action closure for batch "${batch.batchNumber}" contains user-recorded reference text only without a valid linked passing re-inspection; professional review is required before approval.`,
    });
  }

  if (hasInvalidVerifiedReinspection) {
    issues.push({
      code: 'INVALID_VERIFIED_REINSPECTION',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `سجل إعادة الفحص المرتبط بالإجراء التصحيحي للدفعة "${batch.batchNumber}" غير صالح أو مبطل أو لا يطابق الدفعة والمنتج والتسلسل الزمني.`,
      messageEn: `Linked re-inspection referenced by corrective action closure for batch "${batch.batchNumber}" is invalid, voided, mismatched, or non-subsequent.`,
    });
  }

  if (voidedFailures.length > 0) {
    issues.push({
      code: 'VOIDED_FAILURE_REQUIRES_REVIEW',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `توجد ${voidedFailures.length} سجلات فحص غير مطابقة تم إبطالها (voided) للدفعة "${batch.batchNumber}"؛ تظل أدلتها محفوظة وتتطلب مراجعة فنية قبل الاعتماد.`,
      messageEn: `${voidedFailures.length} voided nonconforming inspection record(s) exist for batch "${batch.batchNumber}"; failure history remains preserved and requires professional review.`,
    });
  }

  if (latestHasConflict) {
    issues.push({
      code: 'CONFLICTING_LATEST_INSPECTIONS',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `توجد فحوصات متعارضة عند أحدث طابع زمني للدفعة "${batch.batchNumber}"، مما يتطلب مراجعة المختص قبل أي اعتماد.`,
      messageEn: `Conflicting quality inspections exist at the latest equivalent chronological instant for batch "${batch.batchNumber}"; professional review is required before approval.`,
    });
  }

  if (hasClosedCaMissingEvidence) {
    issues.push({
      code: 'MISSING_CA_CLOSURE_EVIDENCE',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `الإجراءات التصحيحية المغلقة للفحص السابق في الدفعة "${batch.batchNumber}" تفتقر إلى توثيق الإغلاق (دليل الإغلاق، التاريخ والوقت بالمنطقة الزمنية، المسؤول، وربط إعادة الفحص).`,
      messageEn: `Closed corrective action(s) on historical nonconforming inspection(s) for batch "${batch.batchNumber}" lack documented closure evidence (closureEvidence, closedAt with timezone, closedBy, and valid linked re-inspection).`,
    });
  }

  if (unresolvedHistoricalFailures.length > 0) {
    issues.push({
      code: 'HISTORICAL_FAILURE_UNRESOLVED',
      severity: batch.qualityStatus === 'passed' ? 'error' : 'warning',
      path: ['qualityStatus'],
      messageAr: `يوجد فحص غير مطابق سابق للدفعة "${batch.batchNumber}" بدون إغلاق إجراءات تصحيحية موثقة؛ لا تُلغى الأعطال السابقة تلقائيًا وتتطلب مراجعة.`,
      messageEn: `Historical nonconforming inspection(s) for batch "${batch.batchNumber}" lack documented corrective-action closure verified by valid re-inspection; prior failures require review before approval.`,
    });
  }

  if (batch.qualityStatus === 'passed') {
    if (activeAudited.length === 0 || validPassingInspections.length === 0) {
      issues.push({
        code: 'UNSUPPORTED_BATCH_PASSED',
        severity: 'error',
        path: ['qualityStatus'],
        messageAr: `لا يمكن اعتماد حالة الدفعة "${batch.batchNumber}" كـ "مطابق" بدون سجل فحص جودة نشط مستوفٍ لكامل البنود الخمسة ومرتبط بالدفعة.`,
        messageEn: `Batch "${batch.batchNumber}" cannot have qualityStatus="passed" without an active valid complete 5-check passing inspection.`,
      });
    } else if (!allLatestValidPassed && !latestHasConflict && !hasInvalidTimestamp) {
      issues.push({
        code: 'BATCH_PASSED_CONFLICTING_INSPECTION',
        severity: 'error',
        path: ['qualityStatus'],
        messageAr: `أحدث فحص جودة للدفعة "${batch.batchNumber}" غير مطابق أو غير مكتمل الأدلة أو يحتوي على تناقضات، مما يمنع حالة "مطابق".`,
        messageEn: `Latest inspection evidence for batch "${batch.batchNumber}" is not a valid complete passed record, blocking qualityStatus="passed".`,
      });
    }

    if (unresolvedCorrectiveActionsCount > 0) {
      issues.push({
        code: 'BATCH_PASSED_UNRESOLVED_CORRECTIVE_ACTION',
        severity: 'error',
        path: ['qualityStatus'],
        messageAr: `توجد ${unresolvedCorrectiveActionsCount} إجراءات تصحيحية مفتوحة أو قيد التنفيذ تمنع اعتماد الدفعة "${batch.batchNumber}" كـ "مطابق".`,
        messageEn: `${unresolvedCorrectiveActionsCount} unresolved corrective action(s) block qualityStatus="passed" for batch "${batch.batchNumber}".`,
      });
    }
  }

  // FT-023 + FT-024 + FT-025: Any active invalid inspection, invalid timestamp, voided failure,
  // latest conflict, unresolved historical failure, or remaining issue strictly blocks approval.
  const canApprovePassed =
    activeAudited.length > 0 &&
    validPassingInspections.length > 0 &&
    unresolvedCorrectiveActionsCount === 0 &&
    allLatestValidPassed &&
    !latestHasConflict &&
    !hasInvalidLinkedInspection &&
    !hasInvalidTimestamp &&
    unresolvedHistoricalFailures.length === 0 &&
    voidedFailures.length === 0 &&
    issues.length === 0;

  const hasUnverifiedStandardOnLatest = latestTimestampGroup.some(
    ({ audit }) =>
      !audit.evidenceCompleteness.hasLinkedStandard ||
      audit.evidenceCompleteness.standardVerificationStatus !== 'verified'
  );
  const hasUnverifiedLabNoteOnLatest = latestTimestampGroup.some(
    ({ audit }) => audit.recordedObservations.hasUnverifiedLabNote
  );

  const singleLatest = latestTimestampGroup.length === 1 ? latestTimestampGroup[0] : null;
  const hasLatestPartialWithoutFail = latestTimestampGroup.some(
    ({ audit }) =>
      audit.evidenceCompleteness.status !== 'complete' &&
      audit.recordedObservations.failCount === 0
  );

  let computedStatus: BatchQualityEvaluation['computedConsistency']['status'];
  if (batch.qualityStatus === 'passed' && issues.some((i) => i.severity === 'error')) {
    computedStatus = 'unsupported_passed';
  } else if (
    latestHasConflict ||
    unresolvedHistoricalFailures.length > 0 ||
    hasInvalidLinkedInspection ||
    hasInvalidTimestamp ||
    voidedFailures.length > 0
  ) {
    computedStatus = 'review_required';
  } else if (batch.qualityStatus === 'failed' || latestHasFailed) {
    computedStatus = 'nonconforming';
  } else if (unresolvedCorrectiveActionsCount > 0 || hasLatestPartialWithoutFail) {
    computedStatus = 'review_required';
  } else if (
    batch.qualityStatus === 'conditional' ||
    latestTimestampGroup.some(({ inspection }) => inspection.overallStatus === 'conditional')
  ) {
    computedStatus = 'conditional';
  } else if (batch.qualityStatus === 'passed' && canApprovePassed) {
    computedStatus = 'consistent_passed';
  } else {
    computedStatus = 'pending_or_missing';
  }

  const requiresReview =
    computedStatus === 'unsupported_passed' ||
    computedStatus === 'review_required' ||
    latestHasConflict ||
    unresolvedHistoricalFailures.length > 0 ||
    hasInvalidLinkedInspection ||
    hasInvalidTimestamp ||
    voidedFailures.length > 0 ||
    hasLatestPartialWithoutFail ||
    unresolvedCorrectiveActionsCount > 0 ||
    issues.length > 0 ||
    (batch.qualityStatus === 'passed' && hasUnverifiedStandardOnLatest);

  return {
    recordedAssessment: {
      qualityStatus: batch.qualityStatus,
    },
    evidenceCompleteness: {
      linkedInspectionsCount: activeAudited.length,
      validPassingInspectionsCount: validPassingInspections.length,
      unresolvedCorrectiveActionsCount,
      hasUnverifiedStandardOnLatest,
      hasUnverifiedLabNoteOnLatest,
      latestInspectionId: singleLatest?.inspection.id ?? null,
      latestInspectionAudit: singleLatest?.audit ?? null,
    },
    computedConsistency: {
      status: computedStatus,
      canApprovePassed,
      requiresReview,
      issues,
    },
    releaseAuthority: createReleaseAuthorityAssessment(),
  };
}

/**
 * Transition guard used on addBatchToDb, updateBatchInDb, and DatabaseBackupSchema.
 */
export function auditBatchQualityTransition(
  batch: Batch,
  db: Pick<FoodTraceDatabase, 'products' | 'batches' | 'standards' | 'inspections'>
): QualityIntegrityIssue[] {
  return evaluateBatchQualityStatus(batch, db).computedConsistency.issues;
}

export interface AuditProductQualityLinkOptions {
  mode?: 'inspect' | 'create' | 'update';
  previousQualityReferenceId?: string | null;
}

/**
 * Validates Product.qualityReferenceId existence, archived status for new links, and category applicability.
 */
export function auditProductQualityLink(
  product: Product,
  standards: StandardReference[],
  options: AuditProductQualityLinkOptions = {}
): QualityIntegrityIssue[] {
  if (!product.qualityReferenceId) {
    return [];
  }
  const standard = standards.find((s) => s.id === product.qualityReferenceId);
  if (!standard) {
    return [
      {
        code: 'MISSING_STANDARD_REFERENCE',
        severity: 'error',
        path: ['qualityReferenceId'],
        messageAr: 'مرجع الجودة المرتبط بالمنتج غير موجود.',
        messageEn: `Linked standard reference "${product.qualityReferenceId}" does not exist.`,
      },
    ];
  }
  const mode = options.mode ?? 'inspect';
  if (
    standard.lifecycleState === 'archived' &&
    (mode === 'create' ||
      (mode === 'update' && options.previousQualityReferenceId !== product.qualityReferenceId))
  ) {
    return [
      {
        code: 'ARCHIVED_STANDARD_LINK_BLOCKED',
        severity: 'error',
        path: ['qualityReferenceId'],
        messageAr: `المواصفة المرجعية "${standard.referenceNumber}" مؤرشفة ولا يمكن ربط منتج جديد بها.`,
        messageEn: `Standard reference "${standard.referenceNumber}" is archived and cannot be linked to new or updated product references.`,
      },
    ];
  }
  if (standard.category !== product.category) {
    return [
      {
        code: 'STANDARD_CATEGORY_MISMATCH',
        severity: 'error',
        path: ['qualityReferenceId'],
        messageAr: `تصنيف المواصفة المرجعية (${standard.category}) لا يطابق تصنيف المنتج (${product.category}).`,
        messageEn: `Linked standard category (${standard.category}) does not match product category (${product.category}).`,
      },
    ];
  }
  return [];
}

/**
 * Determines safe fallback Batch.qualityStatus when a linked inspection is logged/updated
 * with a non-passing or unresolved state, or when a supporting passing inspection is voided.
 * Never auto-promotes to 'passed'.
 */
export function computeDemotedBatchQualityStatus(
  inspection: QualityInspection
): BatchQualityStatus {
  if (inspection.overallStatus === 'failed') return 'failed';
  if (inspection.overallStatus === 'conditional') return 'conditional';
  if (inspection.overallStatus === 'missing_data') return 'missing_data';
  return 'pending_review';
}
