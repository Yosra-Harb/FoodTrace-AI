import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Ban,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  ExternalLink,
  History,
  Plus,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { ReasonDialog } from '../../components/ReasonDialog';
import { StatusText } from '../../components/StatusText';
import {
  CATEGORY_LABELS,
  ISSUING_ORG_LABELS,
  QUALITY_STATUS_LABELS,
  RECORD_LIFECYCLE_LABELS,
} from '../../config/constants';
import { getAuditEventsForEntity } from '../../domain/auditTrail';
import {
  APPLICATION_QUALITY_CHECKLIST_POLICY,
  auditInspectionIntegrity,
  evaluateBatchQualityStatus,
  formatQualityIntegrityIssue,
  hasDocumentedClosureEvidence,
  isActiveInspection,
} from '../../domain/qualityIntegrity';
import { formatValidationError } from '../../domain/validation';
import { useI18n } from '../../i18n/I18nContext';
import type {
  BatchQualityStatus,
  CorrectiveAction,
  InspectionChecklistOutcome,
  IssuingOrganization,
  ProductCategory,
  QualityInspection,
  StandardReference,
  VerificationStatus,
} from '../../types';
import { getTodayDateOnly } from '../../utils/date';
import { isSafeHttpUrl, sanitizeInputText } from '../../utils/security';

const OUTCOME_LABELS: Record<InspectionChecklistOutcome, { ar: string; en: string }> = {
  pass: { ar: 'مستوفٍ', en: 'Pass' },
  fail: { ar: 'غير مستوفٍ', en: 'Fail' },
  not_checked: { ar: 'لم يُفحص', en: 'Not Checked' },
  na: { ar: 'لا ينطبق', en: 'N/A' },
};

const VERIFICATION_STATE_LABELS: Record<
  QualityInspection['verificationState'],
  { ar: string; en: string }
> = {
  user_recorded: { ar: 'نتيجة فحص مسجلة من المستخدم', en: 'User-Recorded Inspection' },
  missing_evidence: { ar: 'أدلة / وثائق ناقصة', en: 'Missing Evidence' },
  verified_reference: { ar: 'مستند إلى مرجع موثق', en: 'Verified Reference Data' },
  pending_professional_review: { ar: 'بانتظار مراجعة المختص', en: 'Pending Professional Review' },
};

const CORRECTIVE_STATUS_LABELS: Record<CorrectiveAction['status'], { ar: string; en: string }> = {
  open: { ar: 'مفتوح', en: 'Open' },
  in_progress: { ar: 'قيد التنفيذ', en: 'In Progress' },
  closed: { ar: 'مغلق', en: 'Closed' },
};

const CONSISTENCY_STATUS_LABELS: Record<
  ReturnType<typeof auditInspectionIntegrity>['computedConsistency']['status'],
  { ar: string; en: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  consistent_verified_reference: {
    ar: 'متسق مع مرجع موثق (غير مصدّق للإصدار)',
    en: 'Consistent · Verified Reference (Not Certified)',
    tone: 'success',
  },
  consistent_user_recorded: {
    ar: 'متسق (تسجيل مستخدم — يحتاج تحقق مرجعي)',
    en: 'Consistent · User-Recorded (Ref Review Pending)',
    tone: 'neutral',
  },
  review_required: {
    ar: 'يتطلب مراجعة واستكمال أدلة',
    en: 'Review / Evidence Required',
    tone: 'warning',
  },
  blocked_or_conflicting: {
    ar: 'تعارض / اعتماد مرفوض منطقيًا',
    en: 'Blocked / Conflicting Evidence',
    tone: 'danger',
  },
  nonconforming: {
    ar: 'عدم مطابقة مسجل',
    en: 'Nonconforming Recorded',
    tone: 'danger',
  },
};

export const QualityPage: React.FC = () => {
  const {
    db,
    createInspection,
    updateInspection,
    voidInspection,
    updateCorrectiveAction,
    createStandard,
    archiveStandard,
    restoreStandard,
  } = useAppData();
  const { language, t } = useI18n();

  const [activeTab, setActiveTab] = useState<'inspections' | 'standards'>('inspections');
  const [inspectionModalOpen, setInspectionModalOpen] = useState(false);
  const [editingInspection, setEditingInspection] = useState<QualityInspection | null>(null);
  const [standardModalOpen, setStandardModalOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionErrorMsg, setActionErrorMsg] = useState<string | null>(null);
  const [voidInspectionTarget, setVoidInspectionTarget] = useState<QualityInspection | null>(null);
  const [standardLifecycleTarget, setStandardLifecycleTarget] = useState<{
    standard: StandardReference;
    mode: 'archive' | 'restore';
  } | null>(null);
  const [caStatusPrompt, setCaStatusPrompt] = useState<{
    inspection: QualityInspection;
    action: CorrectiveAction;
    nextStatus: 'open' | 'in_progress';
  } | null>(null);
  const [caCloseTarget, setCaCloseTarget] = useState<{
    inspection: QualityInspection;
    action: CorrectiveAction;
  } | null>(null);
  const [caClosureEvidence, setCaClosureEvidence] = useState('');
  const [caClosedBy, setCaClosedBy] = useState('');
  const [caResolutionRef, setCaResolutionRef] = useState('');
  const [caReinspectionId, setCaReinspectionId] = useState('');
  const [caCloseReason, setCaCloseReason] = useState('');
  const [caCloseError, setCaCloseError] = useState<string | null>(null);

  const activeProducts = useMemo(
    () =>
      db.products.filter(
        (p) => p.lifecycleState !== 'archived' && p.status !== 'archived'
      ),
    [db.products]
  );

  // Inspection Form State
  const [insProductId, setInsProductId] = useState(activeProducts[0]?.id ?? db.products[0]?.id ?? '');
  const [insBatchId, setInsBatchId] = useState('');
  const [insStandardId, setInsStandardId] = useState('');
  const [insInspector, setInsInspector] = useState('');
  const [insDate, setInsDate] = useState(getTodayDateOnly());
  const [hygieneCheck, setHygieneCheck] = useState<InspectionChecklistOutcome>('pass');
  const [packagingCheck, setPackagingCheck] = useState<InspectionChecklistOutcome>('pass');
  const [storageObservation, setStorageObservation] = useState<InspectionChecklistOutcome>('pass');
  const [labelCompleteness, setLabelCompleteness] = useState<InspectionChecklistOutcome>('pass');
  const [traceabilityCompleteness, setTraceabilityCompleteness] =
    useState<InspectionChecklistOutcome>('pass');
  const [labSummary, setLabSummary] = useState('');
  const [overallStatus, setOverallStatus] = useState<BatchQualityStatus>('pending_review');
  const [verificationState, setVerificationState] =
    useState<QualityInspection['verificationState']>('user_recorded');
  const [correctiveActionText, setCorrectiveActionText] = useState('');
  const [insCorrectionReason, setInsCorrectionReason] = useState('');

  // Standard Form State
  const [stdTitle, setStdTitle] = useState('');
  const [stdOrg, setStdOrg] = useState<IssuingOrganization>('PSI');
  const [stdRefNum, setStdRefNum] = useState('');
  const [stdCategory, setStdCategory] = useState<ProductCategory>('olive_oil');
  const [stdUrl, setStdUrl] = useState('');
  const [stdReqTitle, setStdReqTitle] = useState('');
  const [stdReqDetail, setStdReqDetail] = useState('');
  const [stdVerif, setStdVerif] = useState<VerificationStatus>('pending_review');

  useEffect(() => {
    if (!inspectionModalOpen && !standardModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inspectionModalOpen) setInspectionModalOpen(false);
        else if (standardModalOpen) setStandardModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectionModalOpen, standardModalOpen]);

  const productMap = useMemo(() => new Map(db.products.map((p) => [p.id, p])), [db.products]);
  const batchMap = useMemo(() => new Map(db.batches.map((b) => [b.id, b])), [db.batches]);
  const standardMap = useMemo(() => new Map(db.standards.map((s) => [s.id, s])), [db.standards]);

  const auditByInspectionId = useMemo(
    () =>
      new Map(
        db.inspections.map((ins) => [
          ins.id,
          auditInspectionIntegrity(ins, db, { mode: 'inspect' }),
        ])
      ),
    [db]
  );

  const inconsistentInspections = useMemo(
    () =>
      db.inspections
        .map((ins) => ({
          inspection: ins,
          audit: auditByInspectionId.get(ins.id) ?? auditInspectionIntegrity(ins, db, { mode: 'inspect' }),
        }))
        .filter(({ audit }) => !audit.computedConsistency.valid),
    [db, auditByInspectionId]
  );

  const batchConflictEvaluations = useMemo(
    () =>
      db.batches
        .map((batch) => ({
          batch,
          evalRes: evaluateBatchQualityStatus(batch, db),
        }))
        .filter(({ evalRes }) => evalRes.computedConsistency.issues.length > 0),
    [db]
  );

  const unverifiedProducts = useMemo(
    () =>
      activeProducts.filter((p) => {
        if (!p.qualityReferenceId) return true;
        const std = standardMap.get(p.qualityReferenceId);
        return !std || std.verificationStatus !== 'verified' || std.category !== p.category;
      }),
    [activeProducts, standardMap]
  );

  const selectedProduct = productMap.get(insProductId);
  const matchingStandardsForForm = useMemo(
    () =>
      db.standards.filter(
        (s) =>
          (!selectedProduct || s.category === selectedProduct.category) &&
          (s.lifecycleState !== 'archived' || s.id === insStandardId)
      ),
    [db.standards, selectedProduct, insStandardId]
  );

  const draftInspectionAudit = useMemo(() => {
    const baseCAs: CorrectiveAction[] = editingInspection ? [...editingInspection.correctiveActions] : [];
    if (correctiveActionText.trim()) {
      baseCAs.push({
        id: `CA-DRAFT-${baseCAs.length + 1}`,
        description: correctiveActionText.trim(),
        owner: insInspector.trim() || 'Inspector',
        dueDate: null,
        status: 'open',
      });
    }
    const draft: QualityInspection = {
      id: editingInspection?.id ?? 'DRAFT-INS',
      productId: insProductId,
      batchId: insBatchId || null,
      standardReferenceId: insStandardId || null,
      inspectionDate: insDate,
      inspectorName: insInspector.trim() || 'Draft Inspector',
      hygieneCheck,
      packagingCheck,
      storageObservation,
      labelCompleteness,
      traceabilityCompleteness,
      labTestSummary: labSummary,
      overallStatus,
      verificationState,
      notes: labSummary,
      correctiveActions: baseCAs,
      createdAt: editingInspection?.createdAt ?? '',
    };
    return auditInspectionIntegrity(draft, db, {
      mode: editingInspection ? 'update' : 'create',
      targetId: editingInspection?.id,
    });
  }, [
    editingInspection,
    insProductId,
    insBatchId,
    insStandardId,
    insDate,
    insInspector,
    hygieneCheck,
    packagingCheck,
    storageObservation,
    labelCompleteness,
    traceabilityCompleteness,
    labSummary,
    overallStatus,
    verificationState,
    correctiveActionText,
    db,
  ]);

  const openCreateInspection = () => {
    setErrorMsg(null);
    setEditingInspection(null);
    const defaultProd = activeProducts[0];
    setInsProductId(defaultProd?.id ?? '');
    setInsBatchId('');
    setInsStandardId(defaultProd?.qualityReferenceId ?? '');
    setInsInspector('');
    setInsDate(getTodayDateOnly());
    setHygieneCheck('pass');
    setPackagingCheck('pass');
    setStorageObservation('pass');
    setLabelCompleteness('pass');
    setTraceabilityCompleteness('pass');
    setLabSummary('');
    setOverallStatus('pending_review');
    setVerificationState('user_recorded');
    setCorrectiveActionText('');
    setInsCorrectionReason('');
    setInspectionModalOpen(true);
  };

  const openEditInspection = (ins: QualityInspection) => {
    setErrorMsg(null);
    setEditingInspection(ins);
    setInsProductId(ins.productId);
    setInsBatchId(ins.batchId ?? '');
    setInsStandardId(ins.standardReferenceId ?? '');
    setInsInspector(ins.inspectorName);
    setInsDate(ins.inspectionDate);
    setHygieneCheck(ins.hygieneCheck);
    setPackagingCheck(ins.packagingCheck);
    setStorageObservation(ins.storageObservation);
    setLabelCompleteness(ins.labelCompleteness);
    setTraceabilityCompleteness(ins.traceabilityCompleteness);
    setLabSummary(ins.labTestSummary);
    setOverallStatus(ins.overallStatus);
    setVerificationState(ins.verificationState);
    setCorrectiveActionText('');
    setInsCorrectionReason('');
    setInspectionModalOpen(true);
  };

  const handleSaveInspection = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const existingCAs = editingInspection ? [...editingInspection.correctiveActions] : [];
      if (correctiveActionText.trim()) {
        existingCAs.push({
          id: `CA-${Date.now()}-${existingCAs.length + 1}`,
          description: sanitizeInputText(correctiveActionText),
          owner: sanitizeInputText(insInspector),
          dueDate: null,
          status: 'open',
        });
      }

      const payload: QualityInspection = {
        id: editingInspection?.id ?? `INS-${Date.now()}`,
        productId: insProductId,
        batchId: insBatchId || null,
        standardReferenceId: insStandardId || null,
        inspectionDate: insDate,
        inspectorName: sanitizeInputText(insInspector),
        hygieneCheck,
        packagingCheck,
        storageObservation,
        labelCompleteness,
        traceabilityCompleteness,
        labTestSummary: sanitizeInputText(labSummary),
        overallStatus,
        verificationState,
        notes: sanitizeInputText(labSummary),
        correctiveActions: existingCAs,
        lifecycleState: editingInspection?.lifecycleState ?? 'active',
        ...(editingInspection?.voidedAt ? { voidedAt: editingInspection.voidedAt } : {}),
        ...(editingInspection?.voidReason ? { voidReason: editingInspection.voidReason } : {}),
        isDemo: false,
        createdAt: editingInspection?.createdAt ?? new Date().toISOString(),
      };

      if (editingInspection) {
        updateInspection(editingInspection.id, payload, {
          correctionReason: sanitizeInputText(insCorrectionReason),
        });
      } else {
        createInspection(payload);
      }

      setInsBatchId('');
      setInsInspector('');
      setLabSummary('');
      setCorrectiveActionText('');
      setInsCorrectionReason('');
      setEditingInspection(null);
      setInspectionModalOpen(false);
    } catch (err) {
      setErrorMsg(
        formatValidationError(err, language, 'تعذر حفظ الفحص', 'Failed to save inspection')
      );
    }
  };

  const handleCreateStandard = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const newStd: StandardReference = {
        id: `STD-${Date.now()}`,
        title: sanitizeInputText(stdTitle),
        issuingOrganization: stdOrg,
        referenceNumber: sanitizeInputText(stdRefNum),
        category: stdCategory,
        sourceUrl: stdUrl.trim(),
        publicationDate: getTodayDateOnly(),
        verificationStatus: stdVerif,
        requirements: stdReqTitle.trim()
          ? [
              {
                id: `REQ-${Date.now()}`,
                titleAr: sanitizeInputText(stdReqTitle),
                titleEn: sanitizeInputText(stdReqTitle),
                requirement: sanitizeInputText(stdReqDetail || stdReqTitle),
                isMandatory: true,
              },
            ]
          : [],
        isDemo: false,
      };
      createStandard(newStd);
      setStdTitle('');
      setStdRefNum('');
      setStdUrl('');
      setStdReqTitle('');
      setStdReqDetail('');
      setStandardModalOpen(false);
    } catch (err) {
      setErrorMsg(
        formatValidationError(err, language, 'تعذر حفظ المرجع', 'Failed to save reference')
      );
    }
  };

  const openCaClosureDialog = (ins: QualityInspection, ca: CorrectiveAction) => {
    setCaCloseTarget({ inspection: ins, action: ca });
    setCaClosureEvidence(ca.closureEvidence ?? '');
    setCaClosedBy(ca.closedBy ?? ins.inspectorName ?? '');
    setCaResolutionRef(ca.resolutionReference ?? '');
    setCaReinspectionId(ca.verifiedReinspectionId ?? '');
    setCaCloseReason('');
    setCaCloseError(null);
  };

  const handleCorrectiveActionStatusChange = (
    ins: QualityInspection,
    ca: CorrectiveAction,
    nextStatus: CorrectiveAction['status']
  ) => {
    setActionErrorMsg(null);
    if (nextStatus === 'closed') {
      openCaClosureDialog(ins, ca);
      return;
    }
    setCaStatusPrompt({ inspection: ins, action: ca, nextStatus });
  };

  const handleConfirmCaClosure = (e: React.FormEvent) => {
    e.preventDefault();
    if (!caCloseTarget) return;
    setCaCloseError(null);
    try {
      const evidence = sanitizeInputText(caClosureEvidence);
      const closedBy = sanitizeInputText(caClosedBy);
      const resRef = sanitizeInputText(caResolutionRef);
      const reinsId = caReinspectionId.trim();
      const reason = sanitizeInputText(caCloseReason);

      updateCorrectiveAction(
        caCloseTarget.inspection.id,
        caCloseTarget.action.id,
        {
          status: 'closed',
          closureEvidence: evidence,
          closedBy,
          closedAt: new Date().toISOString(),
          ...(reinsId ? { verifiedReinspectionId: reinsId } : {}),
          ...(resRef ? { resolutionReference: resRef } : {}),
        },
        reason
      );
      setCaCloseTarget(null);
    } catch (err) {
      setCaCloseError(
        formatValidationError(
          err,
          language,
          'تعذر إغلاق الإجراء التصحيحي. تأكد من توثيق دليل الإغلاق واسم المسؤول ومرجع التحقق والسبب.',
          'Unable to close corrective action. Ensure closure evidence, closedBy, resolution/re-inspection ref, and reason are provided.'
        )
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Tabs */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('الجودة والمواصفات المرجعية', 'Quality & Standard References')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'إدارة فحوصات النظافة والتعبئة والتتبع وربطها بمراجع متوافقة دون إصدار شهادات سلامة غذائية أو قبول اعتماد غير مستوفٍ.',
                'Manage hygiene, packaging, and traceability inspections linked to category-compatible references without certifying food safety or allowing unsupported approvals.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('inspections')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  activeTab === 'inspections' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-slate-600'
                }`}
              >
                {t('سجلات الفحص والرقابة', 'Quality Inspections')}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('standards')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  activeTab === 'standards' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-slate-600'
                }`}
              >
                {t('دليل المواصفات المرجعية', 'Standards Catalog')}
              </button>
            </div>

            {activeTab === 'inspections' ? (
              <button
                type="button"
                disabled={activeProducts.length === 0}
                onClick={openCreateInspection}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669] disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t('تسجيل فحص جودة', 'Log Inspection')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStandardModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669] whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t('إضافة مرجع مواصفة', 'Add Standard Reference')}</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Legacy / Inconsistent Inspection Alert */}
      {inconsistentInspections.length > 0 && (
        <section
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-4 text-xs text-red-950"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                {t(
                  `تنبيه مراجعة اتساق الجودة: توجد ${inconsistentInspections.length} سجل/سجلات فحص مخزنة تحتوي على تناقض منطقي أو ارتباط غير متوافق.`,
                  `Quality Integrity Review Notice: ${inconsistentInspections.length} stored inspection record(s) contain consistency or reference conflicts.`
                )}
              </p>
              <p className="text-[11px] text-red-900">
                {t(
                  'تم الحفاظ على هذه السجلات دون تعديل تلقائي. يرجى مراجعتها وتصحيحها عبر زر التعديل.',
                  'These historical records are preserved unchanged. Please review and remediate them via Edit.'
                )}
              </p>
              <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                {inconsistentInspections.map(({ inspection, audit }) => (
                  <li key={inspection.id}>
                    <span className="font-mono-num font-semibold">{inspection.id}:</span>{' '}
                    {audit.computedConsistency.issues
                      .map((iss) => formatQualityIntegrityIssue(iss, language))
                      .join(' · ')}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {batchConflictEvaluations.length > 0 && (
        <section
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                {t(
                  `تنبيه تعارض أو عدم اكتمال أدلة الدفعات (${batchConflictEvaluations.length}):`,
                  `Batch Evidence Conflict / Review Notice (${batchConflictEvaluations.length}):`
                )}
              </p>
              <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                {batchConflictEvaluations.map(({ batch, evalRes }) => (
                  <li key={batch.id}>
                    <span className="font-mono-num font-semibold">{batch.batchNumber}:</span>{' '}
                    {evalRes.computedConsistency.issues
                      .map((iss) => formatQualityIntegrityIssue(iss, language))
                      .join(' · ')}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {actionErrorMsg && (
        <section role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          {actionErrorMsg}
        </section>
      )}

      {/* Unverified Standard Notice */}
      {unverifiedProducts.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                {t(
                  'تنبيه مواصفات المنتجات غير الموثقة أو قيد المراجعة:',
                  'Unverified or Pending Product Standard Notice:'
                )}
              </p>
              <ul className="mt-1 space-y-1">
                {unverifiedProducts.map((p) => {
                  const std = p.qualityReferenceId ? standardMap.get(p.qualityReferenceId) : undefined;
                  return (
                    <li key={p.id}>
                      <span className="font-medium">{language === 'ar' ? p.nameAr : p.nameEn}: </span>
                      <span>
                        {!std
                          ? t(
                              'لم يتم ربط مواصفة مرجعية لهذا المنتج بعد.',
                              'No standard reference has been linked for this product yet.'
                            )
                          : std.category !== p.category
                            ? t(
                                `المواصفة المرتبطة (${std.referenceNumber}) لا تطابق تصنيف المنتج.`,
                                `Linked standard (${std.referenceNumber}) does not match product category.`
                              )
                            : t(
                                `المواصفة المرتبطة (${std.referenceNumber}) ما زالت قيد المراجعة الفنية ولم تُوثق نهائيًا.`,
                                `Linked standard (${std.referenceNumber}) is still pending review and not yet verified.`
                              )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'inspections' ? (
        <section className="space-y-4">
          {db.inspections.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
              {t('لا توجد سجلات فحص جودة مسجلة بعد.', 'No quality inspection records logged yet.')}
            </div>
          ) : (
            db.inspections.map((ins) => {
              const prod = productMap.get(ins.productId);
              const batch = ins.batchId ? batchMap.get(ins.batchId) : undefined;
              const std = ins.standardReferenceId ? standardMap.get(ins.standardReferenceId) : undefined;
              const audit =
                auditByInspectionId.get(ins.id) ??
                auditInspectionIntegrity(ins, db, { mode: 'inspect' });
              const consistencyMeta = CONSISTENCY_STATUS_LABELS[audit.computedConsistency.status];
              const tone =
                ins.overallStatus === 'passed' && audit.computedConsistency.valid
                  ? 'success'
                  : ins.overallStatus === 'failed' || !audit.computedConsistency.valid
                    ? 'danger'
                    : 'warning';

              const isVoidedOrSuperseded = !isActiveInspection(ins);
              const insLifecycle = ins.lifecycleState ?? 'active';
              const insAuditEvents = getAuditEventsForEntity(db, 'inspection', ins.id);
              const batchAuditsForIns = ins.batchId
                ? db.inspections
                    .filter((item) => item.batchId === ins.batchId)
                    .map((item) => ({
                      inspection: item,
                      audit:
                        auditByInspectionId.get(item.id) ??
                        auditInspectionIntegrity(item, db, { mode: 'inspect' }),
                    }))
                : [];

              return (
                <article
                  key={ins.id}
                  className={`rounded-xl border border-slate-200 bg-white p-5 ${
                    isVoidedOrSuperseded ? 'opacity-80 bg-slate-50/50' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono-num font-semibold text-[#064E3B]">{ins.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ins.inspectionDate}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ins.inspectorName}</span>
                      </div>
                      <h3 className="mt-1 text-base font-semibold text-[#0F172A]">
                        {prod ? (language === 'ar' ? prod.nameAr : prod.nameEn) : ins.productId}
                        {batch ? ` — ${t('دفعة', 'Batch')} ${batch.batchNumber}` : ''}
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {insLifecycle !== 'active' && (
                        <StatusText
                          tone={insLifecycle === 'voided' ? 'danger' : 'warning'}
                          label={RECORD_LIFECYCLE_LABELS[insLifecycle][language]}
                        />
                      )}
                      <StatusText tone={tone} label={QUALITY_STATUS_LABELS[ins.overallStatus][language]} />
                      <StatusText
                        tone={consistencyMeta.tone}
                        label={language === 'ar' ? consistencyMeta.ar : consistencyMeta.en}
                      />
                      <button
                        type="button"
                        onClick={() => openEditInspection(ins)}
                        aria-label={t(`تعديل الفحص ${ins.id}`, `Edit inspection ${ins.id}`)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-[#0F172A]"
                      >
                        <Edit3 className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={insLifecycle === 'voided'}
                        onClick={() => setVoidInspectionTarget(ins)}
                        aria-label={t(`إبطال الفحص ${ins.id}`, `Void inspection ${ins.id}`)}
                        title={
                          insLifecycle === 'voided'
                            ? t('السجل مبطل مرجعيًا بالفعل', 'Inspection already voided')
                            : t('إبطال السجل مع الاحتفاظ بالأثر التاريخي', 'Void inspection (non-destructive)')
                        }
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Ban className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {ins.voidReason && (
                    <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-900">
                      <strong>{t('مبطل مرجعيًا:', 'Voided:')} </strong>
                      {ins.voidReason}
                      {ins.voidedAt ? ` (${ins.voidedAt})` : ''}
                    </div>
                  )}

                  {!audit.computedConsistency.valid && (
                    <div
                      role="alert"
                      className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900 space-y-1"
                    >
                      <p className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 text-red-700" aria-hidden="true" />
                        <span>
                          {t(
                            'أسباب منع الاعتماد أو تعارض السجل:',
                            'Blocked Approval / Consistency Conflicts:'
                          )}
                        </span>
                      </p>
                      <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                        {audit.computedConsistency.issues.map((issue, idx) => (
                          <li key={`${issue.code}-${idx}`}>
                            {formatQualityIntegrityIssue(issue, language)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
                    {[
                      { label: t('النظافة الصحية', 'Hygiene'), val: ins.hygieneCheck },
                      { label: t('التعبئة والتغليف', 'Packaging'), val: ins.packagingCheck },
                      { label: t('ملاحظة التخزين', 'Storage'), val: ins.storageObservation },
                      { label: t('اكتمال الملصق', 'Labeling'), val: ins.labelCompleteness },
                      { label: t('اكتمال التتبع', 'Traceability'), val: ins.traceabilityCompleteness },
                    ].map((chk, idx) => (
                      <div key={idx} className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-2.5">
                        <span className="block text-[11px] text-slate-500">{chk.label}</span>
                        <span className="mt-0.5 block font-semibold text-[#0F172A]">
                          {OUTCOME_LABELS[chk.val][language]}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span>
                      <strong>{t('حالة التحقق المسجلة:', 'Recorded Verification:')} </strong>
                      {VERIFICATION_STATE_LABELS[ins.verificationState][language]}
                      {' · '}
                      <span className="font-mono-num">
                        {t(
                          `الأدلة المستوفاة: ${audit.evidenceCompleteness.mandatoryChecksPassed}/${audit.evidenceCompleteness.mandatoryChecksTotal} (${audit.evidenceCompleteness.status === 'complete' ? 'مكتملة' : audit.evidenceCompleteness.status === 'partial' ? 'جزئية' : 'ناقصة'})`,
                          `Passed checks: ${audit.evidenceCompleteness.mandatoryChecksPassed}/${audit.evidenceCompleteness.mandatoryChecksTotal} (${audit.evidenceCompleteness.status})`
                        )}
                      </span>
                    </span>
                    <span>
                      {std
                        ? `${std.referenceNumber} (${ISSUING_ORG_LABELS[std.issuingOrganization][language]} — ${
                            std.verificationStatus === 'verified'
                              ? t('موثقة', 'Verified')
                              : t('قيد المراجعة', 'Pending Review')
                          })`
                        : t(
                            'لا توجد مواصفة مرجعية مرتبطة بهذا الفحص.',
                            'No standard reference linked to this inspection.'
                          )}
                    </span>
                  </div>

                  {ins.labTestSummary && (
                    <p className="mt-2 rounded-lg border border-slate-200 bg-[#F8FAFC] px-3 py-2 text-xs text-slate-700">
                      <strong>
                        {t(
                          'ملاحظة ميدانية/مخبرية مدخلة من المستخدم (غير موثقة مخبريًا):',
                          'User-Entered Field/Lab Note (Unverified):'
                        )}{' '}
                      </strong>
                      {ins.labTestSummary}
                    </p>
                  )}

                  <p className="mt-2 text-[11px] text-slate-500">
                    {language === 'ar'
                      ? audit.releaseAuthority.disclaimerAr
                      : audit.releaseAuthority.disclaimerEn}
                  </p>

                  {ins.correctiveActions.length > 0 && (
                    <div className="mt-3 border-t border-slate-100 pt-2.5">
                      <p className="text-xs font-semibold text-amber-800">
                        {t('الإجراءات التصحيحية:', 'Corrective Actions:')}
                      </p>
                      <ul className="mt-1.5 space-y-1.5 text-xs text-slate-700">
                        {ins.correctiveActions.map((ca) => {
                          const closureCheck = hasDocumentedClosureEvidence(
                            ca,
                            batchAuditsForIns,
                            ins
                          );
                          const missingClosureDocs =
                            ca.status === 'closed' && !closureCheck.ok;
                          return (
                            <li
                              key={ca.id}
                              className="rounded-lg border border-slate-200 bg-[#F8FAFC] px-3 py-2 space-y-1.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  • {ca.description} ({ca.owner})
                                </span>
                                <div className="flex items-center gap-2">
                                  {missingClosureDocs && (
                                    <button
                                      type="button"
                                      onClick={() => openCaClosureDialog(ins, ca)}
                                      className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                                    >
                                      {t('توثيق دليل الإغلاق', 'Document Closure')}
                                    </button>
                                  )}
                                  <select
                                    aria-label={t('حالة الإجراء التصحيحي', 'Corrective action status')}
                                    value={ca.status}
                                    onChange={(e) =>
                                      handleCorrectiveActionStatusChange(
                                        ins,
                                        ca,
                                        e.target.value as CorrectiveAction['status']
                                      )
                                    }
                                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium"
                                  >
                                    {(
                                      Object.keys(
                                        CORRECTIVE_STATUS_LABELS
                                      ) as CorrectiveAction['status'][]
                                    ).map((statusKey) => (
                                      <option key={statusKey} value={statusKey}>
                                        {CORRECTIVE_STATUS_LABELS[statusKey][language]}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                              {ca.status === 'closed' && closureCheck.ok && (
                                <p className="text-[11px] text-emerald-800 flex flex-wrap items-center gap-1.5">
                                  <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>
                                    {t('مغلق موثق بإعادة فحص مطابقة:', 'Verified closure with passing re-inspection:')}{' '}
                                    {ca.closedBy} · {ca.closureEvidence} ·{' '}
                                    {t('إعادة فحص:', 'Re-inspection:')} {ca.verifiedReinspectionId}
                                    {ca.resolutionReference
                                      ? ` · ${t('ملاحظة مرجعية:', 'Recorded ref:')} ${ca.resolutionReference}`
                                      : ''}
                                  </span>
                                </p>
                              )}
                              {missingClosureDocs && (
                                <p className="text-[11px] text-amber-800">
                                  {closureCheck.reasonCode === 'UNVERIFIED_RESOLUTION_REFERENCE_ONLY'
                                    ? t(
                                        'ملاحظة: المرجع النصي المسجل من المستخدم لا يُثبت الإغلاق تلقائيًا؛ يلزم ربط إعادة فحص مطابقة موثقة أو مراجعة المختص قبل اعتماد الدفعة.',
                                        'Notice: User-entered resolutionReference text alone does not prove resolution; link a valid passing re-inspection or obtain specialist review.'
                                      )
                                    : t(
                                        'ملاحظة: حالة الإغلاق تفتقر إلى توثيق الإغلاق المكتمل أو تسلسل زمني صالح وتمنع اعتماد الدفعة تلقائيًا.',
                                        'Notice: Closed status lacks valid closure documentation or chronology and blocks batch approval.'
                                      )}
                                </p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {((ins.correctionHistory?.length ?? 0) > 0 || insAuditEvents.length > 0) && (
                    <div className="mt-3 border-t border-slate-100 pt-2.5 text-[11px] text-slate-600 space-y-1">
                      <div className="font-semibold text-slate-700 flex items-center gap-1">
                        <History className="h-3 w-3 text-[#064E3B]" aria-hidden="true" />
                        <span>
                          {t(
                            `التصحيحات المسجلة: ${ins.correctionHistory?.length ?? 0} · أحداث التدقيق: ${insAuditEvents.length}`,
                            `Corrections: ${ins.correctionHistory?.length ?? 0} · Audit events: ${insAuditEvents.length}`
                          )}
                        </span>
                      </div>
                      {ins.correctionHistory?.slice(-2).map((c) => (
                        <div key={c.id} className="font-mono-num">
                          • {c.timestamp}: {c.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {db.standards.map((std) => {
            const isArchivedStd = std.lifecycleState === 'archived';
            return (
            <article
              key={std.id}
              className={`rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between ${
                isArchivedStd ? 'opacity-80 bg-slate-50/50' : ''
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-[#064E3B] font-mono-num font-semibold">
                    <BookOpen className="h-4 w-4" aria-hidden="true" />
                    <span>{std.referenceNumber}</span>
                    {isArchivedStd && (
                      <StatusText tone="neutral" label={RECORD_LIFECYCLE_LABELS.archived[language]} />
                    )}
                  </div>
                  {isArchivedStd ? (
                    <button
                      type="button"
                      onClick={() =>
                        setStandardLifecycleTarget({ standard: std, mode: 'restore' })
                      }
                      aria-label={t(`استعادة المرجع ${std.referenceNumber}`, `Restore reference ${std.referenceNumber}`)}
                      title={t('استعادة المرجع من الأرشيف', 'Restore reference from archive')}
                      className="rounded-lg p-1 text-slate-400 hover:bg-emerald-50 hover:text-[#064E3B]"
                    >
                      <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        setStandardLifecycleTarget({ standard: std, mode: 'archive' })
                      }
                      aria-label={t(`أرشفة المرجع ${std.referenceNumber}`, `Archive reference ${std.referenceNumber}`)}
                      title={t('أرشفة المرجع غير الإتلافية', 'Archive reference (non-destructive)')}
                      className="rounded-lg p-1 text-slate-400 hover:bg-amber-50 hover:text-amber-800"
                    >
                      <Archive className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <h3 className="mt-2 text-sm font-bold text-[#0F172A]">{std.title}</h3>
                <p className="mt-1 text-xs text-slate-500">
                  {ISSUING_ORG_LABELS[std.issuingOrganization][language]} · {CATEGORY_LABELS[std.category][language]}
                </p>
                {std.archiveReason && isArchivedStd && (
                  <p className="mt-1.5 text-[11px] text-amber-900">
                    {t('سبب الأرشفة:', 'Archive reason:')} {std.archiveReason}
                  </p>
                )}

                {std.requirements.length > 0 && (
                  <ul className="mt-3 space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-700">
                    {std.requirements.map((req) => (
                      <li key={req.id}>
                        <span className="font-semibold">
                          {language === 'ar' ? req.titleAr : req.titleEn}:{' '}
                        </span>
                        <span>{req.requirement}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
                <StatusText
                  tone={std.verificationStatus === 'verified' ? 'success' : 'warning'}
                  label={
                    std.verificationStatus === 'verified'
                      ? t('مرجع موثق', 'Verified Reference')
                      : t('قيد المراجعة الفنية', 'Pending Review')
                  }
                />
                {isSafeHttpUrl(std.sourceUrl) && (
                  <a
                    href={std.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-[#064E3B] hover:underline"
                  >
                    <span>{t('رابط المصدر', 'Source Link')}</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </article>
          );})}
        </section>
      )}

      {/* Inspection Modal */}
      {inspectionModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ins-modal-title"
        >
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="ins-modal-title" className="text-base font-bold text-[#0F172A] flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4 text-[#059669]" aria-hidden="true" />
                <span>
                  {editingInspection
                    ? t('تعديل سجل فحص الجودة', 'Edit Quality Inspection')
                    : t('تسجيل فحص جودة جديد', 'Log Quality Inspection')}
                </span>
              </h3>
              <button type="button" onClick={() => setInspectionModalOpen(false)} aria-label={t('إغلاق', 'Close')}>
                <X className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveInspection} className="mt-4 space-y-3 text-xs">
              {errorMsg && (
                <div role="alert" className="rounded-lg bg-red-50 p-2.5 text-red-800">
                  {errorMsg}
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="ins-product" className="block font-medium mb-1">
                    {t('المنتج *', 'Product *')}
                  </label>
                  <select
                    id="ins-product"
                    value={insProductId}
                    onChange={(e) => {
                      const nextProdId = e.target.value;
                      const nextProd = productMap.get(nextProdId);
                      setInsProductId(nextProdId);
                      setInsBatchId('');
                      setInsStandardId(nextProd?.qualityReferenceId ?? '');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    {db.products
                      .filter(
                        (p) =>
                          (p.lifecycleState !== 'archived' && p.status !== 'archived') ||
                          p.id === insProductId
                      )
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {language === 'ar' ? p.nameAr : p.nameEn}
                          {p.lifecycleState === 'archived' || p.status === 'archived'
                            ? ` (${RECORD_LIFECYCLE_LABELS.archived[language]})`
                            : ''}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ins-batch" className="block font-medium mb-1">
                    {t('الدفعة المرتبطة', 'Batch (Optional)')}
                  </label>
                  <select
                    id="ins-batch"
                    value={insBatchId}
                    onChange={(e) => setInsBatchId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="">{t('بدون ربط دفعة', 'None')}</option>
                    {db.batches
                      .filter(
                        (b) =>
                          b.productId === insProductId &&
                          (b.lifecycleState !== 'archived' || b.id === insBatchId)
                      )
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.batchNumber}
                          {b.lifecycleState === 'archived'
                            ? ` (${RECORD_LIFECYCLE_LABELS.archived[language]})`
                            : ''}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="ins-standard" className="block font-medium mb-1">
                    {t('المواصفة المرجعية المرتبطة (يجب أن تطابق تصنيف المنتج)', 'Linked Standard Reference (Must match product category)')}
                  </label>
                  <select
                    id="ins-standard"
                    value={insStandardId}
                    onChange={(e) => setInsStandardId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="">{t('بدون مرجع مواصفة', 'No standard linked')}</option>
                    {matchingStandardsForForm.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.referenceNumber} — {s.title} (
                        {s.verificationStatus === 'verified'
                          ? t('موثق', 'Verified')
                          : t('قيد المراجعة', 'Pending Review')}
                        )
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ins-inspector" className="block font-medium mb-1">
                    {t('اسم المفتش / المسؤول *', 'Inspector *')}
                  </label>
                  <input
                    id="ins-inspector"
                    required
                    value={insInspector}
                    onChange={(e) => setInsInspector(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
                <div>
                  <label htmlFor="ins-date" className="block font-medium mb-1">
                    {t('تاريخ الفحص *', 'Inspection Date *')}
                  </label>
                  <input
                    id="ins-date"
                    type="date"
                    required
                    value={insDate}
                    onChange={(e) => setInsDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {[
                  { id: 'ins-chk-hygiene', label: t('النظافة الصحية', 'Hygiene'), val: hygieneCheck, set: setHygieneCheck },
                  { id: 'ins-chk-pack', label: t('التغليف', 'Packaging'), val: packagingCheck, set: setPackagingCheck },
                  { id: 'ins-chk-stor', label: t('التخزين', 'Storage'), val: storageObservation, set: setStorageObservation },
                  { id: 'ins-chk-lbl', label: t('الملصق', 'Label'), val: labelCompleteness, set: setLabelCompleteness },
                  { id: 'ins-chk-trace', label: t('التتبع', 'Traceability'), val: traceabilityCompleteness, set: setTraceabilityCompleteness },
                ].map((item) => (
                  <div key={item.id}>
                    <label htmlFor={item.id} className="block font-medium mb-1">
                      {item.label}
                    </label>
                    <select
                      id={item.id}
                      value={item.val}
                      onChange={(e) => item.set(e.target.value as InspectionChecklistOutcome)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                    >
                      {(Object.keys(OUTCOME_LABELS) as InspectionChecklistOutcome[]).map((k) => (
                        <option key={k} value={k}>
                          {OUTCOME_LABELS[k][language]}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="ins-status" className="block font-medium mb-1">
                    {t('النتيجة المسجلة', 'Overall Result')}
                  </label>
                  <select
                    id="ins-status"
                    value={overallStatus}
                    onChange={(e) => setOverallStatus(e.target.value as BatchQualityStatus)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    {(Object.keys(QUALITY_STATUS_LABELS) as BatchQualityStatus[]).map((k) => (
                      <option key={k} value={k}>
                        {QUALITY_STATUS_LABELS[k][language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ins-verif" className="block font-medium mb-1">
                    {t('تصنيف التحقق', 'Verification Basis')}
                  </label>
                  <select
                    id="ins-verif"
                    value={verificationState}
                    onChange={(e) =>
                      setVerificationState(e.target.value as QualityInspection['verificationState'])
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    {(
                      Object.keys(VERIFICATION_STATE_LABELS) as QualityInspection['verificationState'][]
                    ).map((k) => (
                      <option key={k} value={k}>
                        {VERIFICATION_STATE_LABELS[k][language]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {draftInspectionAudit.computedConsistency.issues.length > 0 && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-amber-950 space-y-1"
                >
                  <p className="font-semibold">
                    {t(
                      'فحص الاتساق التلقائي — تنبيهات تمنع الحفظ بالحالة المختارة:',
                      'Live Consistency Check — Issues blocking current status:'
                    )}
                  </p>
                  <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                    {draftInspectionAudit.computedConsistency.issues.map((issue, idx) => (
                      <li key={`${issue.code}-${idx}`}>
                        {formatQualityIntegrityIssue(issue, language)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <label htmlFor="ins-summary" className="block font-medium mb-1">
                  {t(
                    'ملاحظات الفحص / المختبر المدخلة من المستخدم (غير موثقة مخبريًا)',
                    'User-Entered Field / Lab Notes (Unverified Text Only)'
                  )}
                </label>
                <textarea
                  id="ins-summary"
                  rows={2}
                  value={labSummary}
                  onChange={(e) => setLabSummary(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                />
              </div>

              <div>
                <label htmlFor="ins-ca" className="block font-medium mb-1">
                  {editingInspection
                    ? t('إضافة إجراء تصحيحي جديد (اختياري)', 'Add New Corrective Action (Optional)')
                    : t('إجراء تصحيحي مطلوب (اختياري)', 'Corrective Action (Optional)')}
                </label>
                <input
                  id="ins-ca"
                  value={correctiveActionText}
                  onChange={(e) => setCorrectiveActionText(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                />
              </div>

              {editingInspection && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <label htmlFor="ins-corr-reason" className="block font-semibold text-amber-950 mb-1">
                    {t('سبب التصحيح الموثق (إلزامي لحفظ التعديل) *', 'Documented Correction Reason (Required) *')}
                  </label>
                  <input
                    id="ins-corr-reason"
                    required
                    minLength={3}
                    value={insCorrectionReason}
                    onChange={(e) => setInsCorrectionReason(e.target.value)}
                    placeholder={t('مثال: تحديث نتيجة فحص التعبئة بعد إعادة المعاينة...', 'e.g. Updated packaging check after re-verification...')}
                    className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-2"
                  />
                </div>
              )}

              <p className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-2.5 text-[11px] text-slate-600">
                {language === 'ar'
                  ? APPLICATION_QUALITY_CHECKLIST_POLICY.disclaimerAr
                  : APPLICATION_QUALITY_CHECKLIST_POLICY.disclaimerEn}
              </p>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setInspectionModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 font-medium"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#064E3B] px-4 py-2 font-semibold text-white hover:bg-[#059669]"
                >
                  {editingInspection ? t('حفظ التعديلات', 'Save Changes') : t('حفظ الفحص', 'Save Inspection')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Standard Modal */}
      {standardModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="std-modal-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="std-modal-title" className="text-base font-bold text-[#0F172A]">
                {t('إضافة مرجع مواصفة غذائية', 'Add Standard Reference')}
              </h3>
              <button type="button" onClick={() => setStandardModalOpen(false)} aria-label={t('إغلاق', 'Close')}>
                <X className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleCreateStandard} className="mt-4 space-y-3 text-xs">
              {errorMsg && (
                <div role="alert" className="rounded-lg bg-red-50 p-2.5 text-red-800">
                  {errorMsg}
                </div>
              )}
              <div>
                <label htmlFor="std-title" className="block font-medium mb-1">
                  {t('عنوان المواصفة / المرجع *', 'Reference Title *')}
                </label>
                <input
                  id="std-title"
                  required
                  value={stdTitle}
                  onChange={(e) => setStdTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="std-org" className="block font-medium mb-1">
                    {t('الجهة المصدرة', 'Issuing Body')}
                  </label>
                  <select
                    id="std-org"
                    value={stdOrg}
                    onChange={(e) => setStdOrg(e.target.value as IssuingOrganization)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    {(Object.keys(ISSUING_ORG_LABELS) as IssuingOrganization[]).map((k) => (
                      <option key={k} value={k}>
                        {ISSUING_ORG_LABELS[k][language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="std-ref" className="block font-medium mb-1">
                    {t('الرقم المرجعي *', 'Reference No. *')}
                  </label>
                  <input
                    id="std-ref"
                    required
                    value={stdRefNum}
                    onChange={(e) => setStdRefNum(e.target.value)}
                    placeholder="PSI-..."
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono-num"
                  />
                </div>
                <div>
                  <label htmlFor="std-cat" className="block font-medium mb-1">
                    {t('التصنيف الغذائي', 'Category')}
                  </label>
                  <select
                    id="std-cat"
                    value={stdCategory}
                    onChange={(e) => setStdCategory(e.target.value as ProductCategory)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    {(Object.keys(CATEGORY_LABELS) as ProductCategory[]).map((k) => (
                      <option key={k} value={k}>
                        {CATEGORY_LABELS[k][language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="std-verif" className="block font-medium mb-1">
                    {t('حالة التحقق', 'Verification Status')}
                  </label>
                  <select
                    id="std-verif"
                    value={stdVerif}
                    onChange={(e) => setStdVerif(e.target.value as VerificationStatus)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="verified">{t('مرجع موثق', 'Verified')}</option>
                    <option value="pending_review">{t('قيد المراجعة', 'Pending Review')}</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="std-url" className="block font-medium mb-1">
                  {t('رابط المصدر الرسمي (https://)', 'Official Source URL')}
                </label>
                <input
                  id="std-url"
                  type="url"
                  value={stdUrl}
                  onChange={(e) => setStdUrl(e.target.value)}
                  placeholder="https://www.psi.pna.ps"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                />
              </div>
              <div>
                <label htmlFor="std-req-title" className="block font-medium mb-1">
                  {t('متطلب رئيسي مدخل', 'Key Entered Criterion')}
                </label>
                <input
                  id="std-req-title"
                  value={stdReqTitle}
                  onChange={(e) => setStdReqTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 mb-2"
                  placeholder={t('عنوان المعيار', 'Criterion title')}
                />
                <input
                  id="std-req-detail"
                  aria-label={t('تفاصيل المتطلب حسب الوثيقة الرسمية', 'Requirement details from verified document')}
                  value={stdReqDetail}
                  onChange={(e) => setStdReqDetail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  placeholder={t('تفاصيل المتطلب حسب الوثيقة الرسمية', 'Requirement details from verified document')}
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setStandardModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 font-medium"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#064E3B] px-4 py-2 font-semibold text-white hover:bg-[#059669]"
                >
                  {t('حفظ المرجع', 'Save Reference')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CA Documented Closure Evidence Modal */}
      {caCloseTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ca-close-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="ca-close-title" className="text-base font-bold text-[#0F172A]">
                {t('توثيق دليل إغلاق الإجراء التصحيحي', 'Document Corrective Action Closure')}
              </h3>
              <button
                type="button"
                onClick={() => setCaCloseTarget(null)}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              {t(
                `لإغلاق الإجراء (${caCloseTarget.action.id}) ضمن الفحص (${caCloseTarget.inspection.id}) بشكل يعتد به عند التقييم، يجب توثيق دليل الإغلاق، اسم المسؤول، ومرجع التحقق أو إعادة الفحص.`,
                `Closing (${caCloseTarget.action.id}) on inspection (${caCloseTarget.inspection.id}) requires closure evidence, responsible reviewer, and a verification reference or passing re-inspection.`
              )}
            </p>
            <form onSubmit={handleConfirmCaClosure} className="mt-4 space-y-3 text-xs">
              {caCloseError && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-red-800">
                  {caCloseError}
                </div>
              )}
              <div>
                <label htmlFor="ca-evidence" className="block font-medium text-slate-700 mb-1">
                  {t('دليل أو ملخص الإغلاق الموثق *', 'Documented Closure Evidence *')}
                </label>
                <input
                  id="ca-evidence"
                  required
                  minLength={3}
                  value={caClosureEvidence}
                  onChange={(e) => setCaClosureEvidence(e.target.value)}
                  placeholder={t('مثال: إعادة طباعة ملصقات الدفعة والتحقق من رقم التشغيل...', 'e.g. Reprinted batch labels and verified lot code...')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="ca-closedby" className="block font-medium text-slate-700 mb-1">
                    {t('تم التحقق/الإغلاق بواسطة *', 'Closed / Verified By *')}
                  </label>
                  <input
                    id="ca-closedby"
                    required
                    minLength={2}
                    value={caClosedBy}
                    onChange={(e) => setCaClosedBy(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label htmlFor="ca-res-ref" className="block font-medium text-slate-700 mb-1">
                    {t('نص مرجعي مسجل (للملاحظة فقط)', 'Recorded Reference Note (Metadata Only)')}
                  </label>
                  <input
                    id="ca-res-ref"
                    value={caResolutionRef}
                    onChange={(e) => setCaResolutionRef(e.target.value)}
                    placeholder="CAPA-LOG-2026-01"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-num"
                  />
                </div>
              </div>
              {caCloseTarget.inspection.batchId && (
                <div>
                  <label htmlFor="ca-reins-id" className="block font-medium text-slate-700 mb-1">
                    {t(
                      'إعادة الفحص المطابقة الداعمة (مطلوبة لاعتماد الاتساق التلقائي للدفعة)',
                      'Supporting Passing Re-Inspection (Required for Automated Batch Approval)'
                    )}
                  </label>
                  <select
                    id="ca-reins-id"
                    value={caReinspectionId}
                    onChange={(e) => setCaReinspectionId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                  >
                    <option value="">
                      {t('بدون إعادة فحص — سيتطلب مراجعة مختص يدوية', 'None selected — manual review still required')}
                    </option>
                    {db.inspections
                      .filter(
                        (candidate) =>
                          candidate.batchId === caCloseTarget.inspection.batchId &&
                          candidate.id !== caCloseTarget.inspection.id &&
                          candidate.overallStatus === 'passed' &&
                          isActiveInspection(candidate)
                      )
                      .map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.id} · {candidate.inspectionDate} ({candidate.inspectorName})
                        </option>
                      ))}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor="ca-close-reason" className="block font-medium text-slate-700 mb-1">
                  {t('سبب التحديث في سجل التدقيق *', 'Audit Trail Reason *')}
                </label>
                <input
                  id="ca-close-reason"
                  required
                  minLength={3}
                  value={caCloseReason}
                  onChange={(e) => setCaCloseReason(e.target.value)}
                  placeholder={t('مثال: استكمال إجراءات التصحيح والتحقق الميداني...', 'e.g. Completed corrective fix and field check...')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCaCloseTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#064E3B] px-4 py-2 font-semibold text-white hover:bg-[#059669]"
                >
                  {t('تأكيد الإغلاق الموثق', 'Save Verified Closure')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ReasonDialog
        open={Boolean(caStatusPrompt)}
        title={t('تحديث حالة الإجراء التصحيحي', 'Update Corrective Action Status')}
        message={
          caStatusPrompt
            ? t(
                `يرجى إدخال سبب لتغيير حالة الإجراء (${caStatusPrompt.action.id}) إلى "${CORRECTIVE_STATUS_LABELS[caStatusPrompt.nextStatus][language]}".`,
                `Enter a reason for changing (${caStatusPrompt.action.id}) status to "${CORRECTIVE_STATUS_LABELS[caStatusPrompt.nextStatus][language]}".`
              )
            : ''
        }
        confirmLabel={t('تحديث الحالة', 'Update Status')}
        tone="primary"
        onConfirm={(reason) => {
          if (!caStatusPrompt) return;
          setActionErrorMsg(null);
          try {
            updateCorrectiveAction(
              caStatusPrompt.inspection.id,
              caStatusPrompt.action.id,
              { status: caStatusPrompt.nextStatus },
              reason
            );
          } catch (err) {
            setActionErrorMsg(
              formatValidationError(
                err,
                language,
                'تعذر تحديث حالة الإجراء التصحيحي.',
                'Failed to update corrective action status.'
              )
            );
          }
          setCaStatusPrompt(null);
        }}
        onCancel={() => setCaStatusPrompt(null)}
      />

      <ReasonDialog
        open={Boolean(voidInspectionTarget)}
        title={t('إبطال سجل الفحص (غير إتلافي)', 'Void Inspection Record (Non-Destructive)')}
        message={
          voidInspectionTarget
            ? t(
                `سيتم وسم سجل الفحص "${voidInspectionTarget.id}" كمُبطَل مع الاحتفاظ الكامل به في التاريخ (بما في ذلك أدلة عدم المطابقة السابقة)، وإذا كانت الدفعة المرتبطة "مطابقة" بدون فحص نشط داعم ستعود تلقائيًا إلى "قيد المراجعة الفنية".`,
                `Inspection "${voidInspectionTarget.id}" will be marked voided while preserved in history (including prior failure evidence). Any linked "passed" batch without another active passing inspection will revert to "Pending Technical Review".`
              )
            : ''
        }
        confirmLabel={t('تأكيد الإبطال', 'Void Inspection')}
        tone="danger"
        onConfirm={(reason) => {
          if (!voidInspectionTarget) return;
          setActionErrorMsg(null);
          try {
            voidInspection(voidInspectionTarget.id, reason);
          } catch (err) {
            setActionErrorMsg(
              formatValidationError(
                err,
                language,
                'تعذر إبطال سجل الفحص.',
                'Failed to void inspection record.'
              )
            );
          }
          setVoidInspectionTarget(null);
        }}
        onCancel={() => setVoidInspectionTarget(null)}
      />

      <ReasonDialog
        open={Boolean(standardLifecycleTarget)}
        title={
          standardLifecycleTarget?.mode === 'restore'
            ? t('استعادة مرجع المواصفة', 'Restore Standard Reference')
            : t('أرشفة مرجع المواصفة (غير إتلافية)', 'Archive Standard Reference (Non-Destructive)')
        }
        message={
          standardLifecycleTarget
            ? standardLifecycleTarget.mode === 'restore'
              ? t(
                  `سيتم إعادة تنشيط المواصفة "${standardLifecycleTarget.standard.referenceNumber}" مع حفظ سجل التدقيق.`,
                  `Standard "${standardLifecycleTarget.standard.referenceNumber}" will be restored to active state while preserving audit history.`
                )
              : t(
                  `سيتم أرشفة المواصفة المرجعية "${standardLifecycleTarget.standard.referenceNumber}" ومنع ربطها بمنتجات أو فحوصات جديدة فقط، مع الإبقاء الكامل على جميع الارتباطات التاريخية القائمة.`,
                  `Standard "${standardLifecycleTarget.standard.referenceNumber}" will be archived to prevent new assignments while keeping all historical product and inspection links completely intact.`
                )
            : ''
        }
        confirmLabel={
          standardLifecycleTarget?.mode === 'restore'
            ? t('تأكيد الاستعادة', 'Restore Standard')
            : t('تأكيد الأرشفة', 'Archive Standard')
        }
        tone={standardLifecycleTarget?.mode === 'restore' ? 'primary' : 'warning'}
        onConfirm={(reason) => {
          if (!standardLifecycleTarget) return;
          setActionErrorMsg(null);
          try {
            if (standardLifecycleTarget.mode === 'restore') {
              restoreStandard(standardLifecycleTarget.standard.id, reason);
            } else {
              archiveStandard(standardLifecycleTarget.standard.id, reason);
            }
          } catch (err) {
            setActionErrorMsg(
              formatValidationError(
                err,
                language,
                'تعذر تحديث حالة أرشفة المواصفة.',
                'Failed to update standard archive state.'
              )
            );
          }
          setStandardLifecycleTarget(null);
        }}
        onCancel={() => setStandardLifecycleTarget(null)}
      />
    </div>
  );
};
