import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Ban,
  Download,
  Edit3,
  Eye,
  History,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { ReasonDialog } from '../../components/ReasonDialog';
import { StatusText } from '../../components/StatusText';
import {
  EXPIRY_STATUS_LABELS,
  QUALITY_STATUS_LABELS,
  RECORD_LIFECYCLE_LABELS,
} from '../../config/constants';
import { getAuditEventsForEntity } from '../../domain/auditTrail';
import {
  auditBatchIntegrity,
  formatBatchIntegrityIssue,
  getUnitPrecisionPolicy,
  isActiveDistributionRecord,
  parseCanonicalDecimalQuantity,
  summarizeBatchQuantities,
  summarizeDraftBatchQuantities,
} from '../../domain/batchIntegrity';
import {
  APPLICATION_QUALITY_CHECKLIST_POLICY,
  evaluateBatchQualityStatus,
  formatQualityIntegrityIssue,
} from '../../domain/qualityIntegrity';
import { formatValidationError } from '../../domain/validation';
import { useI18n } from '../../i18n/I18nContext';
import type { Batch, BatchQualityStatus, BatchUnit, DistributionRecord } from '../../types';
import { evaluateExpiryStatus, getTodayDateOnly } from '../../utils/date';
import { buildCsvDocument, sanitizeInputText, triggerTextDownload } from '../../utils/security';

interface DistributionFormRow {
  id: string;
  destination: string;
  quantityDistributed: string;
  unit: BatchUnit;
  dispatchDate: string;
  lifecycleState?: 'active' | 'voided' | 'superseded';
}

interface BatchFormState {
  batchNumber: string;
  productId: string;
  productionDate: string;
  expirationDate: string;
  quantityProduced: string;
  unit: BatchUnit;
  rawMaterialLotsText: string;
  productionLocation: string;
  qualityStatus: BatchQualityStatus;
  inspectionNotes: string;
  distributions: DistributionFormRow[];
  correctionReason: string;
}

export const BatchesPage: React.FC = () => {
  const {
    db,
    createBatch,
    updateBatch,
    archiveBatch,
    restoreBatch,
    correctDistribution,
    voidDistribution,
  } = useAppData();
  const { language, t } = useI18n();

  const [search, setSearch] = useState('');
  const [productFilter, setProductFilter] = useState<string>('all');
  const [expiryFilter, setExpiryFilter] = useState<'all' | 'expiring_soon' | 'expired' | 'valid'>('all');

  const [formOpen, setFormOpen] = useState(false);
  const [editingBatch, setEditingBatch] = useState<Batch | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    batch: Batch;
    mode: 'archive' | 'restore';
  } | null>(null);
  const [voidDistTarget, setVoidDistTarget] = useState<{
    batch: Batch;
    dist: DistributionRecord;
  } | null>(null);
  const [supersedeTarget, setSupersedeTarget] = useState<{
    batch: Batch;
    dist: DistributionRecord;
  } | null>(null);
  const [repDest, setRepDest] = useState('');
  const [repQty, setRepQty] = useState('');
  const [repUnit, setRepUnit] = useState<BatchUnit>('kg');
  const [repDate, setRepDate] = useState(getTodayDateOnly());
  const [repReason, setRepReason] = useState('');
  const [repError, setRepError] = useState<string | null>(null);

  const [detailBatch, setDetailBatch] = useState<Batch | null>(null);
  const [qrBatch, setQrBatch] = useState<Batch | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  const activeProducts = useMemo(
    () =>
      db.products.filter(
        (p) => p.lifecycleState !== 'archived' && p.status !== 'archived'
      ),
    [db.products]
  );

  const [formState, setFormState] = useState<BatchFormState>({
    batchNumber: '',
    productId: activeProducts[0]?.id ?? db.products[0]?.id ?? '',
    productionDate: getTodayDateOnly(),
    expirationDate: '',
    quantityProduced: '100',
    unit: 'kg',
    rawMaterialLotsText: '',
    productionLocation: '',
    qualityStatus: 'pending_review',
    inspectionNotes: '',
    distributions: [],
    correctionReason: '',
  });

  const productById = useMemo(
    () => new Map(db.products.map((p) => [p.id, p])),
    [db.products]
  );

  useEffect(() => {
    let cancelled = false;
    if (!qrBatch) {
      setQrDataUrl('');
      return;
    }
    const prod = productById.get(qrBatch.productId);
    // Non-sensitive public batch reference only
    const qrPayload = JSON.stringify({
      system: 'FoodTrace-AI-Prototype',
      batchNumber: qrBatch.batchNumber,
      productId: qrBatch.productId,
      productName: prod?.nameEn ?? qrBatch.productId,
      productionDate: qrBatch.productionDate,
      expirationDate: qrBatch.expirationDate ?? 'unrecorded',
    });

    QRCode.toDataURL(qrPayload, { width: 240, margin: 2 })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [qrBatch, productById]);

  useEffect(() => {
    if (!qrBatch && !detailBatch && !formOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (formOpen) setFormOpen(false);
        else if (detailBatch) setDetailBatch(null);
        else if (qrBatch) setQrBatch(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [qrBatch, detailBatch, formOpen]);

  const summaryByBatchId = useMemo(
    () => new Map(db.batches.map((b) => [b.id, summarizeBatchQuantities(b)])),
    [db.batches]
  );

  const qualityEvalByBatchId = useMemo(
    () => new Map(db.batches.map((b) => [b.id, evaluateBatchQualityStatus(b, db)])),
    [db]
  );

  const batchesWithIntegrityIssues = useMemo(
    () =>
      db.batches
        .map((batch) => ({
          batch,
          summary: summaryByBatchId.get(batch.id) ?? summarizeBatchQuantities(batch),
        }))
        .filter(({ summary }) => !summary.valid),
    [db.batches, summaryByBatchId]
  );

  const batchesWithQualityReview = useMemo(
    () =>
      db.batches
        .map((batch) => ({
          batch,
          qualityEval:
            qualityEvalByBatchId.get(batch.id) ?? evaluateBatchQualityStatus(batch, db),
        }))
        .filter(
          ({ qualityEval }) =>
            qualityEval.computedConsistency.status === 'unsupported_passed' ||
            qualityEval.computedConsistency.status === 'review_required' ||
            qualityEval.computedConsistency.issues.length > 0
        ),
    [db, qualityEvalByBatchId]
  );

  const linkedInspectionBatchIds = useMemo(
    () =>
      new Set(
        db.inspections
          .map((ins) => ins.batchId)
          .filter((id): id is string => Boolean(id))
      ),
    [db.inspections]
  );

  const enrichedBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return db.batches
      .map((batch) => {
        const product = productById.get(batch.productId);
        const expiry = evaluateExpiryStatus(
          batch.productionDate,
          batch.expirationDate,
          db.settings.expiryWarningDays
        );
        const summary = summaryByBatchId.get(batch.id) ?? summarizeBatchQuantities(batch);
        const qualityEval =
          qualityEvalByBatchId.get(batch.id) ?? evaluateBatchQualityStatus(batch, db);
        return { batch, product, expiry, summary, qualityEval };
      })
      .filter(({ batch, product, expiry }) => {
        if (productFilter !== 'all' && batch.productId !== productFilter) return false;
        if (expiryFilter !== 'all' && expiry.status !== expiryFilter) return false;
        if (!q) return true;
        return (
          batch.batchNumber.toLowerCase().includes(q) ||
          batch.productionLocation.toLowerCase().includes(q) ||
          (product?.nameAr.toLowerCase().includes(q) ?? false) ||
          (product?.nameEn.toLowerCase().includes(q) ?? false)
        );
      });
  }, [
    db,
    productById,
    summaryByBatchId,
    qualityEvalByBatchId,
    search,
    productFilter,
    expiryFilter,
  ]);

  const draftSummary = useMemo(
    () =>
      summarizeDraftBatchQuantities({
        id: editingBatch?.id ?? 'DRAFT-BATCH',
        batchNumber: formState.batchNumber.trim() || 'DRAFT',
        productId: formState.productId || 'DRAFT',
        productionDate: formState.productionDate,
        expirationDate: formState.expirationDate.trim() || null,
        quantityProducedRaw: formState.quantityProduced,
        unit: formState.unit,
        productionLocation: formState.productionLocation.trim() || 'Draft',
        qualityStatus: formState.qualityStatus,
        distributions: formState.distributions
          .filter((row) => row.destination.trim() !== '' || row.quantityDistributed.trim() !== '')
          .map((row) => ({
            id: row.id,
            destination: row.destination.trim() || row.id,
            quantityRaw: row.quantityDistributed,
            unit: row.unit,
            dispatchDate: row.dispatchDate || formState.productionDate,
            lifecycleState: row.lifecycleState ?? 'active',
          })),
      }),
    [formState, editingBatch]
  );

  const existingDistributionIds = useMemo(
    () => new Set(editingBatch?.distributionRecords.map((d) => d.id) ?? []),
    [editingBatch]
  );

  const editingBatchIssues = useMemo(
    () => (editingBatch ? auditBatchIntegrity(editingBatch) : []),
    [editingBatch]
  );

  const draftQualityEval = useMemo(() => {
    const parsedProduced = parseCanonicalDecimalQuantity(
      formState.quantityProduced,
      formState.unit,
      'produced'
    );
    const draftForQuality: Batch = {
      id: editingBatch?.id ?? '__DRAFT_NEW_BATCH__',
      batchNumber: formState.batchNumber.trim() || 'DRAFT',
      productId: formState.productId || 'DRAFT',
      productionDate: formState.productionDate,
      expirationDate: formState.expirationDate.trim() || null,
      quantityProduced: parsedProduced.ok ? parsedProduced.numericProjection : 1,
      ...(parsedProduced.ok ? { quantityProducedExact: parsedProduced.contract } : {}),
      unit: formState.unit,
      rawMaterialLots: [],
      productionLocation: formState.productionLocation.trim() || 'Draft',
      qualityStatus: formState.qualityStatus,
      distributionRecords: [],
      createdAt: editingBatch?.createdAt ?? '',
      updatedAt: '',
    };
    return evaluateBatchQualityStatus(draftForQuality, db);
  }, [formState, editingBatch, db]);

  const editingHasLinkedInspections = Boolean(
    editingBatch && linkedInspectionBatchIds.has(editingBatch.id)
  );

  const openCreate = () => {
    setEditingBatch(null);
    setFormError(null);
    setFormState({
      batchNumber: '',
      productId: activeProducts[0]?.id ?? '',
      productionDate: getTodayDateOnly(),
      expirationDate: '',
      quantityProduced: '100',
      unit: 'kg',
      rawMaterialLotsText: '',
      productionLocation: '',
      qualityStatus: 'pending_review',
      inspectionNotes: '',
      distributions: [],
      correctionReason: '',
    });
    setFormOpen(true);
  };

  const openEdit = (b: Batch) => {
    setEditingBatch(b);
    setFormError(null);
    setFormState({
      batchNumber: b.batchNumber,
      productId: b.productId,
      productionDate: b.productionDate,
      expirationDate: b.expirationDate ?? '',
      quantityProduced: b.quantityProducedExact?.canonicalText ?? String(b.quantityProduced),
      unit: b.unit,
      rawMaterialLotsText: b.rawMaterialLots.join('، '),
      productionLocation: b.productionLocation,
      qualityStatus: b.qualityStatus,
      inspectionNotes: b.inspectionNotes ?? '',
      distributions: b.distributionRecords.map((dist) => ({
        id: dist.id,
        destination: dist.destination,
        quantityDistributed:
          dist.quantityDistributedExact?.canonicalText ?? String(dist.quantityDistributed),
        unit: dist.unit,
        dispatchDate: dist.dispatchDate,
        lifecycleState: dist.lifecycleState ?? 'active',
      })),
      correctionReason: '',
    });
    setFormOpen(true);
  };

  const openSupersedeModal = (batch: Batch, dist: DistributionRecord) => {
    setSupersedeTarget({ batch, dist });
    setRepDest(dist.destination);
    setRepQty(dist.quantityDistributedExact?.canonicalText ?? String(dist.quantityDistributed));
    setRepUnit(dist.unit);
    setRepDate(dist.dispatchDate);
    setRepReason('');
    setRepError(null);
  };

  const handleConfirmSupersede = (e: React.FormEvent) => {
    e.preventDefault();
    if (!supersedeTarget) return;
    setRepError(null);
    try {
      const parsedQty = parseCanonicalDecimalQuantity(repQty, repUnit, 'distribution');
      if (!parsedQty.ok) {
        throw new Error(language === 'ar' ? parsedQty.messageAr : parsedQty.messageEn);
      }
      correctDistribution(
        supersedeTarget.batch.id,
        supersedeTarget.dist.id,
        {
          id: `DIST-${Date.now()}`,
          destination: sanitizeInputText(repDest),
          quantityDistributed: parsedQty.numericProjection,
          quantityDistributedExact: parsedQty.contract,
          unit: repUnit,
          dispatchDate: repDate,
        },
        sanitizeInputText(repReason)
      );
      setSupersedeTarget(null);
    } catch (err) {
      setRepError(
        formatValidationError(
          err,
          language,
          'تعذر استبدال سجل التوزيع. تحقق من الحقول والسبب.',
          'Unable to supersede distribution record. Check fields and reason.'
        )
      );
    }
  };

  const addDistributionRow = () => {
    setFormState((prev) => ({
      ...prev,
      distributions: [
        ...prev.distributions,
        {
          id: `DIST-${Date.now()}-${prev.distributions.length + 1}`,
          destination: '',
          quantityDistributed: '',
          unit: prev.unit,
          dispatchDate: prev.productionDate || getTodayDateOnly(),
          lifecycleState: 'active',
        },
      ],
    }));
  };

  const updateDistributionRow = (
    index: number,
    patch: Partial<DistributionFormRow>
  ) => {
    setFormState((prev) => ({
      ...prev,
      distributions: prev.distributions.map((row, idx) =>
        idx === index ? { ...row, ...patch } : row
      ),
    }));
  };

  const removeDistributionRow = (index: number) => {
    setFormState((prev) => ({
      ...prev,
      distributions: prev.distributions.filter((row, idx) =>
        idx === index ? existingDistributionIds.has(row.id) : true
      ),
    }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    try {
      const now = new Date().toISOString();
      const rawMaterialLots = formState.rawMaterialLotsText
        .split(/[،,]/)
        .map((s) => sanitizeInputText(s))
        .filter(Boolean);

      const savedDistMap = new Map(
        (editingBatch?.distributionRecords ?? []).map((d) => [d.id, d])
      );
      const distributionRecords: DistributionRecord[] = [];
      for (let i = 0; i < formState.distributions.length; i += 1) {
        const row = formState.distributions[i];
        const saved = savedDistMap.get(row.id);
        if (saved) {
          distributionRecords.push(saved);
          continue;
        }
        const dest = sanitizeInputText(row.destination);
        const qtyRaw = row.quantityDistributed.trim();

        if (!dest && !qtyRaw) {
          continue;
        }
        if (!dest) {
          throw new Error(
            t(
              `أدخل وجهة التوزيع في السطر رقم ${i + 1}.`,
              `Please enter a distribution destination in row ${i + 1}.`
            )
          );
        }
        const distParsed = parseCanonicalDecimalQuantity(qtyRaw, row.unit, 'distribution');
        if (!distParsed.ok) {
          throw new Error(language === 'ar' ? distParsed.messageAr : distParsed.messageEn);
        }
        distributionRecords.push({
          id: row.id.trim() || `DIST-${Date.now()}-${i + 1}`,
          destination: dest,
          quantityDistributed: distParsed.numericProjection,
          quantityDistributedExact: distParsed.contract,
          unit: row.unit,
          dispatchDate: row.dispatchDate || formState.productionDate,
          lifecycleState: 'active',
        });
      }

      const producedParsed = parseCanonicalDecimalQuantity(
        formState.quantityProduced,
        formState.unit,
        'produced'
      );
      if (!producedParsed.ok) {
        throw new Error(language === 'ar' ? producedParsed.messageAr : producedParsed.messageEn);
      }

      const payload: Batch = {
        id: editingBatch?.id ?? `BAT-${Date.now()}`,
        batchNumber: sanitizeInputText(formState.batchNumber),
        productId: formState.productId,
        productionDate: formState.productionDate,
        expirationDate: formState.expirationDate.trim() || null,
        quantityProduced: producedParsed.numericProjection,
        quantityProducedExact: producedParsed.contract,
        unit: formState.unit,
        rawMaterialLots,
        productionLocation: sanitizeInputText(formState.productionLocation),
        qualityStatus: formState.qualityStatus,
        inspectionNotes: sanitizeInputText(formState.inspectionNotes),
        distributionRecords,
        lifecycleState: editingBatch?.lifecycleState ?? 'active',
        isDemo: false,
        createdAt: editingBatch?.createdAt ?? now,
        updatedAt: now,
      };

      if (editingBatch) {
        updateBatch(editingBatch.id, payload, {
          correctionReason: sanitizeInputText(formState.correctionReason),
        });
      } else {
        createBatch(payload);
      }
      setFormOpen(false);
    } catch (err) {
      setFormError(
        formatValidationError(
          err,
          language,
          'تعذر حفظ الدفعة. تحقق من صحة التواريخ والأرقام.',
          'Unable to save batch. Check dates and inputs.'
        )
      );
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Batch Number',
      'Product ID',
      'Product Name',
      'Production Date',
      'Recorded Expiration Date',
      'Expiry Status (Calculated)',
      'Quality Status (Recorded)',
      'Quality Consistency (Computed)',
      'Produced Quantity',
      'Distributed Quantity',
      'Remaining Quantity',
      'Unit',
      'Location',
    ];
    const rows = enrichedBatches.map(({ batch, product, expiry, summary, qualityEval }) => [
      batch.batchNumber,
      batch.productId,
      product ? (language === 'ar' ? product.nameAr : product.nameEn) : batch.productId,
      batch.productionDate,
      batch.expirationDate ?? '',
      EXPIRY_STATUS_LABELS[expiry.status][language],
      QUALITY_STATUS_LABELS[batch.qualityStatus][language],
      qualityEval.computedConsistency.status,
      summary.producedText,
      summary.distributedText ?? 'N/A',
      summary.remainingText ?? 'N/A',
      batch.unit,
      batch.productionLocation,
    ]);
    triggerTextDownload(buildCsvDocument(headers, rows), `foodtrace-batches-${getTodayDateOnly()}.csv`, 'text/csv;charset=utf-8');
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('تتبع دفعات الإنتاج والتشغيلات', 'Production Batch Traceability')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                `فصل واضح بين حالة الصلاحية المحسوبة (نافذة التنبيه: ${db.settings.expiryWarningDays} يومًا) وحالة الفحص المسجلة. صلاحية التاريخ لا تعني شهادة سلامة.`,
                `Explicitly separates calculated expiry (${db.settings.expiryWarningDays}-day window) from recorded quality review. Unexpired date does not imply safety certification.`
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تصدير تقرير الدفعات CSV', 'Export Batches CSV')}</span>
            </button>
            <button
              type="button"
              disabled={activeProducts.length === 0}
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669] disabled:opacity-50 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('تسجيل دفعة إنتاج', 'Register Batch')}</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 sm:grid-cols-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-2.5 start-3 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('بحث برقم الدفعة أو المنتج أو الموقع...', 'Search batch number, product, or location...')}
              aria-label={t('بحث في الدفعات', 'Search batches')}
              className="w-full rounded-lg border border-slate-300 bg-white py-2 ps-9 pe-3 text-xs"
            />
          </div>

          <select
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value)}
            aria-label={t('تصفية حسب المنتج', 'Filter by product')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">{t('كل المنتجات', 'All Products')}</option>
            {db.products.map((p) => (
              <option key={p.id} value={p.id}>
                {language === 'ar' ? p.nameAr : p.nameEn}
              </option>
            ))}
          </select>

          <select
            value={expiryFilter}
            onChange={(e) =>
              setExpiryFilter(e.target.value as 'all' | 'expiring_soon' | 'expired' | 'valid')
            }
            aria-label={t('تصفية حسب حالة الصلاحية', 'Filter by expiry status')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">{t('كل حالات الصلاحية', 'All Expiry States')}</option>
            <option value="valid">{t('ضمن مدة الصلاحية', 'Within Shelf Life')}</option>
            <option value="expiring_soon">{t('تقترب من الانتهاء', 'Approaching Expiry')}</option>
            <option value="expired">{t('منتهية الصلاحية', 'Expired')}</option>
          </select>
        </div>
      </section>

      {batchesWithIntegrityIssues.length > 0 && (
        <section
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <div className="space-y-1.5">
              <p className="font-semibold">
                {t(
                  `تنبيه مراجعة السجلات المخزنة: توجد ${batchesWithIntegrityIssues.length} دفعة/دفعات تحتوي على تناقضات في الكميات أو التواريخ أو الوحدات.`,
                  `Legacy Data Review Notice: ${batchesWithIntegrityIssues.length} stored batch(es) contain quantity, unit, or date integrity discrepancies.`
                )}
              </p>
              <p className="text-[11px] text-amber-900">
                {t(
                  'تم الحفاظ على هذه السجلات دون تعديل أو حذف تلقائي. يرجى مراجعتها وتصحيحها عبر زر التعديل.',
                  'These records have been preserved without automatic modification or deletion. Please review and remediate them via Edit.'
                )}
              </p>
              <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                {batchesWithIntegrityIssues.map(({ batch, summary }) => (
                  <li key={batch.id}>
                    <span className="font-mono-num font-semibold">{batch.batchNumber}:</span>{' '}
                    {summary.issues.map((issue) => formatBatchIntegrityIssue(issue, language)).join(' · ')}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {batchesWithQualityReview.length > 0 && (
        <section
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-4 text-xs text-red-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">
                {t(
                  `تنبيه مراجعة جودة الدفعات: توجد ${batchesWithQualityReview.length} دفعة/دفعات تتطلب مراجعة أدلة أو معالجة تعارضات فحص.`,
                  `Quality Review Notice: ${batchesWithQualityReview.length} stored batch(es) require evidence review or have unresolved inspection conflicts.`
                )}
              </p>
              <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                {batchesWithQualityReview.map(({ batch, qualityEval }) => (
                  <li key={batch.id}>
                    <span className="font-mono-num font-semibold">{batch.batchNumber}:</span>{' '}
                    {qualityEval.computedConsistency.issues.length > 0
                      ? qualityEval.computedConsistency.issues
                          .map((issue) => formatQualityIntegrityIssue(issue, language))
                          .join(' · ')
                      : t(
                          'توجد أدلة فحص غير مكتملة أو إجراءات تصحيحية معلقة تتطلب مراجعة.',
                          'Incomplete inspection evidence or open corrective actions require review.'
                        )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Batches Table / Responsive Cards */}
      {enrichedBatches.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm text-slate-600">
            {db.products.length === 0
              ? t('أضف منتجًا غذائيًا أولًا لتتمكن من تسجيل دفعات الإنتاج.', 'Add a food product first before registering production batches.')
              : t('لا توجد دفعات مطابقة لمعايير التصفية.', 'No batches match the current filters.')}
          </p>
        </div>
      ) : (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="border-b border-slate-200 bg-[#F8FAFC] text-slate-600">
                <tr>
                  <th className="p-3.5 text-start font-semibold">{t('رقم الدفعة', 'Batch No.')}</th>
                  <th className="p-3.5 text-start font-semibold">{t('المنتج', 'Product')}</th>
                  <th className="p-3.5 text-start font-semibold">{t('الإنتاج / الانتهاء', 'Prod / Exp Dates')}</th>
                  <th className="p-3.5 text-start font-semibold">{t('الصلاحية المحسوبة', 'Calculated Expiry')}</th>
                  <th className="p-3.5 text-start font-semibold">{t('حالة الجودة المسجلة', 'Recorded Quality')}</th>
                  <th className="p-3.5 text-end font-semibold">{t('الكمية (منتج / موزع / متبقي)', 'Qty (Prod / Dist / Rem)')}</th>
                  <th className="p-3.5 text-end font-semibold">{t('إجراءات', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {enrichedBatches.map(({ batch, product, expiry, summary, qualityEval }) => {
                  const expiryTone =
                    expiry.status === 'expired'
                      ? 'danger'
                      : expiry.status === 'expiring_soon' || expiry.status === 'missing_expiry' || expiry.status === 'invalid_dates'
                        ? 'warning'
                        : 'success';

                  const hasUnsupportedPassed =
                    qualityEval.computedConsistency.status === 'unsupported_passed';

                  const qualityTone =
                    batch.qualityStatus === 'passed' && !hasUnsupportedPassed
                      ? 'success'
                      : batch.qualityStatus === 'failed' || hasUnsupportedPassed
                        ? 'danger'
                        : batch.qualityStatus === 'conditional' || batch.qualityStatus === 'pending_review'
                          ? 'warning'
                          : 'neutral';

                  const hasIntegrityIssues = !summary.valid;

                  return (
                    <tr
                      key={batch.id}
                      className={`hover:bg-slate-50/70 ${batch.lifecycleState === 'archived' ? 'opacity-75 bg-slate-50/40' : ''}`}
                    >
                      <td className="p-3.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono-num font-semibold text-[#0F172A]">
                            {batch.batchNumber}
                          </span>
                          {batch.lifecycleState === 'archived' && (
                            <StatusText tone="neutral" label={RECORD_LIFECYCLE_LABELS.archived[language]} />
                          )}
                        </div>
                        <span className="block text-[11px] text-slate-500">
                          {batch.productionLocation}
                          {batch.isDemo ? ` · ${t('تجريبي', 'Demo')}` : ''}
                        </span>
                      </td>
                      <td className="p-3.5 font-medium text-[#0F172A]">
                        {product ? (language === 'ar' ? product.nameAr : product.nameEn) : batch.productId}
                      </td>
                      <td className="p-3.5 font-mono-num tabular-nums text-slate-700">
                        <div>{batch.productionDate}</div>
                        <div className="text-[11px] text-slate-500">
                          {batch.expirationDate ?? t('غير مسجل', 'Not set')}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <StatusText tone={expiryTone} label={EXPIRY_STATUS_LABELS[expiry.status][language]} />
                        {expiry.daysRemaining !== null && (
                          <span className="mt-0.5 block font-mono-num text-[11px] text-slate-500">
                            {expiry.daysRemaining >= 0
                              ? t(`متبقي ${expiry.daysRemaining} يوم`, `${expiry.daysRemaining}d left`)
                              : t(`منتهٍ منذ ${Math.abs(expiry.daysRemaining)} يوم`, `${Math.abs(expiry.daysRemaining)}d overdue`)}
                          </span>
                        )}
                      </td>
                      <td className="p-3.5">
                        <div className="space-y-1">
                          <StatusText tone={qualityTone} label={QUALITY_STATUS_LABELS[batch.qualityStatus][language]} />
                          {hasUnsupportedPassed && (
                            <div
                              title={qualityEval.computedConsistency.issues
                                .map((iss) => formatQualityIntegrityIssue(iss, language))
                                .join(' · ')}
                            >
                              <StatusText
                                tone="danger"
                                label={t('اعتماد غير مدعوم بفحص', 'Unsupported Approval')}
                              />
                            </div>
                          )}
                          {!hasUnsupportedPassed &&
                            (qualityEval.computedConsistency.status === 'review_required' ||
                              qualityEval.computedConsistency.issues.length > 0) && (
                              <div
                                title={qualityEval.computedConsistency.issues
                                  .map((iss) => formatQualityIntegrityIssue(iss, language))
                                  .join(' · ')}
                              >
                                <StatusText
                                  tone="warning"
                                  label={t('تعارض / مراجعة أدلة', 'Conflict / Review Needed')}
                                />
                              </div>
                            )}
                          {!hasUnsupportedPassed &&
                            qualityEval.computedConsistency.status === 'consistent_passed' &&
                            qualityEval.evidenceCompleteness.hasUnverifiedStandardOnLatest && (
                              <StatusText
                                tone="warning"
                                label={t('المرجع قيد المراجعة', 'Standard Pending Review')}
                              />
                            )}
                          {hasIntegrityIssues && (
                            <div title={summary.issues.map((iss) => formatBatchIntegrityIssue(iss, language)).join(' · ')}>
                              <StatusText
                                tone="danger"
                                label={t('يحتاج مراجعة السلامة', 'Integrity Review Needed')}
                              />
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="p-3.5 text-end font-mono-num tabular-nums">
                        <div className="font-semibold text-[#0F172A]">
                          {summary.producedText} {batch.unit}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {t('موزع:', 'Dist:')}{' '}
                          {summary.distributedText !== null
                            ? `${summary.distributedText} ${batch.unit}`
                            : t('غير متوافق', 'Incompatible')}
                        </div>
                        <div
                          className={`text-[11px] font-medium ${
                            summary.remaining !== null && summary.remaining < 0
                              ? 'text-red-700'
                              : 'text-emerald-700'
                          }`}
                        >
                          {t('متبقي:', 'Rem:')}{' '}
                          {summary.remainingText !== null
                            ? `${summary.remainingText} ${batch.unit}`
                            : '—'}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setQrBatch(batch)}
                            aria-label={t(`رمز QR للدفعة ${batch.batchNumber}`, `QR for ${batch.batchNumber}`)}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#064E3B]"
                          >
                            <QrCode className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailBatch(batch)}
                            aria-label={t(`سجل الدفعة ${batch.batchNumber}`, `View ${batch.batchNumber}`)}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#0F172A]"
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(batch)}
                            aria-label={t(`تعديل ${batch.batchNumber}`, `Edit ${batch.batchNumber}`)}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#0F172A]"
                          >
                            <Edit3 className="h-4 w-4" aria-hidden="true" />
                          </button>
                          {batch.lifecycleState === 'archived' ? (
                            <button
                              type="button"
                              onClick={() => setLifecycleTarget({ batch, mode: 'restore' })}
                              aria-label={t(`استعادة ${batch.batchNumber}`, `Restore ${batch.batchNumber}`)}
                              title={t('استعادة الدفعة من الأرشيف', 'Restore batch from archive')}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-[#064E3B]"
                            >
                              <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setLifecycleTarget({ batch, mode: 'archive' })}
                              aria-label={t(`أرشفة ${batch.batchNumber}`, `Archive ${batch.batchNumber}`)}
                              title={t('أرشفة الدفعة غير الإتلافية', 'Archive batch (non-destructive)')}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-800"
                            >
                              <Archive className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Printable QR Modal */}
      {qrBatch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="qr-modal-title"
        >
          <div className="print-container w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center">
            <div className="no-print flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="qr-modal-title" className="text-base font-bold text-[#0F172A]">
                {t('بطاقة QR المرجعية للدفعة', 'Printable Batch QR Reference')}
              </h3>
              <button
                type="button"
                onClick={() => setQrBatch(null)}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 flex flex-col items-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR ${qrBatch.batchNumber}`}
                  className="h-48 w-48 rounded-lg border border-slate-200 p-2"
                />
              ) : (
                <div className="flex h-48 w-48 items-center justify-center rounded-lg border border-slate-200 text-xs text-slate-500">
                  {t('جاري توليد الرمز...', 'Generating QR...')}
                </div>
              )}

              <p className="mt-3 font-mono-num text-base font-bold text-[#0F172A]">
                {qrBatch.batchNumber}
              </p>
              <p className="text-xs text-slate-600">
                {(() => {
                  const p = productById.get(qrBatch.productId);
                  return p ? (language === 'ar' ? p.nameAr : p.nameEn) : qrBatch.productId;
                })()}
              </p>
              <p className="mt-1 font-mono-num text-xs text-slate-500">
                {t('الإنتاج:', 'Prod:')} {qrBatch.productionDate} · {t('الانتهاء:', 'Exp:')}{' '}
                {qrBatch.expirationDate ?? '—'}
              </p>

              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] leading-relaxed text-amber-900">
                {t(
                  'ملاحظة تقنية: يتضمن هذا الرمز مرجعًا غير حساس من بيانات النموذج المحلي. يتطلب التتبع الفوري عبر الأجهزة والأسواق ربط المنصة بخادم مركزي مشترك.',
                  'Prototype Note: This QR encodes a non-sensitive local reference. Cross-device traceability in production requires a shared backend server.'
                )}
              </p>

              <div className="no-print mt-4 flex w-full justify-end gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669]"
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('طباعة البطاقة', 'Print Label')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Batch Detail Modal */}
      {detailBatch && (() => {
        const liveDetailBatch = db.batches.find((b) => b.id === detailBatch.id) ?? detailBatch;
        const detailSummary =
          summaryByBatchId.get(liveDetailBatch.id) ?? summarizeBatchQuantities(liveDetailBatch);
        const detailQuality =
          qualityEvalByBatchId.get(liveDetailBatch.id) ??
          evaluateBatchQualityStatus(liveDetailBatch, db);
        const batchAuditEvents = getAuditEventsForEntity(db, 'batch', liveDetailBatch.id);
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-detail-title"
          >
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 id="batch-detail-title" className="text-base font-bold text-[#0F172A]">
                    {t('سجل وتاريخ الدفعة', 'Batch History & Traceability')} · {liveDetailBatch.batchNumber}
                  </h3>
                  {liveDetailBatch.lifecycleState === 'archived' && (
                    <StatusText tone="neutral" label={RECORD_LIFECYCLE_LABELS.archived[language]} />
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setDetailBatch(null)}
                  aria-label={t('إغلاق', 'Close')}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="mt-4 space-y-3 text-xs">
                {liveDetailBatch.lifecycleState === 'archived' && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                    <strong>{RECORD_LIFECYCLE_LABELS.archived[language]}</strong>
                    {liveDetailBatch.archiveReason ? ` — ${liveDetailBatch.archiveReason}` : ''}
                  </div>
                )}

                {detailSummary.issues.length > 0 && (
                  <div
                    role="alert"
                    className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950 space-y-1"
                  >
                    <p className="font-semibold">
                      {t('ملاحظات سلامة البيانات المطلوب مراجعتها:', 'Data Integrity Issues Requiring Review:')}
                    </p>
                    <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                      {detailSummary.issues.map((issue, idx) => (
                        <li key={`${issue.code}-${idx}`}>{formatBatchIntegrityIssue(issue, language)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {detailQuality.computedConsistency.issues.length > 0 && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-950 space-y-1"
                  >
                    <p className="font-semibold">
                      {t('تعارضات اعتماد الجودة المطلوب مراجعتها:', 'Quality Evidence Conflicts Requiring Review:')}
                    </p>
                    <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                      {detailQuality.computedConsistency.issues.map((issue, idx) => (
                        <li key={`${issue.code}-${idx}`}>
                          {formatQualityIntegrityIssue(issue, language)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3 space-y-1">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span>
                      <strong>{t('الجودة المسجلة:', 'Recorded Quality:')} </strong>
                      {QUALITY_STATUS_LABELS[liveDetailBatch.qualityStatus][language]}
                    </span>
                    <span className="font-mono-num">
                      {t(
                        `فحوصات مرتبطة: ${detailQuality.evidenceCompleteness.linkedInspectionsCount} (مستوفاة: ${detailQuality.evidenceCompleteness.validPassingInspectionsCount})`,
                        `Inspections: ${detailQuality.evidenceCompleteness.linkedInspectionsCount} (Valid Passed: ${detailQuality.evidenceCompleteness.validPassingInspectionsCount})`
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    {language === 'ar'
                      ? detailQuality.releaseAuthority.disclaimerAr
                      : detailQuality.releaseAuthority.disclaimerEn}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-[#F8FAFC] p-3 font-mono-num">
                  <div>
                    <div className="text-[11px] text-slate-500">{t('الكمية المنتجة', 'Produced')}</div>
                    <div className="font-semibold text-[#0F172A]">
                      {detailSummary.producedText} {liveDetailBatch.unit}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{t('الكمية الموزعة', 'Distributed')}</div>
                    <div className="font-semibold text-[#0F172A]">
                      {detailSummary.distributedText !== null
                        ? `${detailSummary.distributedText} ${liveDetailBatch.unit}`
                        : t('غير متوافق', 'Incompatible')}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">{t('الكمية المتبقية', 'Remaining')}</div>
                    <div
                      className={`font-semibold ${
                        detailSummary.remaining !== null && detailSummary.remaining < 0
                          ? 'text-red-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {detailSummary.remainingText !== null
                        ? `${detailSummary.remainingText} ${liveDetailBatch.unit}`
                        : '—'}
                    </div>
                  </div>
                </div>

                <p>
                  <span className="font-semibold text-slate-700">{t('المنتج:', 'Product:')} </span>
                  {(() => {
                    const p = productById.get(liveDetailBatch.productId);
                    return p ? (language === 'ar' ? p.nameAr : p.nameEn) : liveDetailBatch.productId;
                  })()}
                </p>
                <p>
                  <span className="font-semibold text-slate-700">{t('تشغيلات المواد الخام:', 'Raw Material Lots:')} </span>
                  {liveDetailBatch.rawMaterialLots.length > 0
                    ? liveDetailBatch.rawMaterialLots.join('، ')
                    : t('غير مسجل', 'Not recorded')}
                </p>
                <p>
                  <span className="font-semibold text-slate-700">{t('ملاحظات الفحص:', 'Inspection Notes:')} </span>
                  {liveDetailBatch.inspectionNotes || t('لا توجد ملاحظات', 'None')}
                </p>
                <div className="border-t border-slate-200 pt-3">
                  <p className="font-semibold text-slate-700 mb-1.5">
                    {t('سجلات التوزيع المسجلة (غير قابلة للحذف):', 'Distribution Records (Non-Destructive Ledger):')}
                  </p>
                  {liveDetailBatch.distributionRecords.length === 0 ? (
                    <p className="text-slate-500">{t('لا توجد عمليات توزيع مسجلة.', 'No distribution records logged.')}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {liveDetailBatch.distributionRecords.map((d) => {
                        const isActiveDist = isActiveDistributionRecord(d);
                        const distLifecycle = d.lifecycleState ?? 'active';
                        return (
                          <li
                            key={d.id}
                            className={`rounded-lg border p-2.5 ${
                              isActiveDist
                                ? 'border-slate-200 bg-[#F8FAFC]'
                                : 'border-slate-200 bg-slate-100/70 opacity-80'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <span className={`font-medium ${!isActiveDist ? 'line-through text-slate-500' : 'text-[#0F172A]'}`}>
                                  {d.destination} · {d.quantityDistributedExact?.canonicalText ?? d.quantityDistributed} {d.unit} · {d.dispatchDate}
                                </span>
                                <span className="ms-2 font-mono-num text-[11px] text-slate-500">({d.id})</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                {distLifecycle !== 'active' && (
                                  <StatusText
                                    tone={distLifecycle === 'voided' ? 'danger' : 'warning'}
                                    label={RECORD_LIFECYCLE_LABELS[distLifecycle][language]}
                                  />
                                )}
                                {isActiveDist && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openSupersedeModal(liveDetailBatch, d)}
                                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                      title={t('تصحيح باستبدال سجل جديد', 'Correct via superseding record')}
                                    >
                                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                      <span>{t('تصحيح/استبدال', 'Correct')}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setVoidDistTarget({ batch: liveDetailBatch, dist: d })}
                                      className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-800 hover:bg-red-100"
                                      title={t('إبطال السجل مع الاحتفاظ بالأثر', 'Void distribution with reason')}
                                    >
                                      <Ban className="h-3 w-3" aria-hidden="true" />
                                      <span>{t('إبطال', 'Void')}</span>
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            {d.supersededByDistributionId && (
                              <p className="mt-1 text-[11px] text-amber-800 font-mono-num">
                                {t('مُستبدل بالسجل:', 'Superseded by:')} {d.supersededByDistributionId}
                                {d.correctionReason ? ` — ${d.correctionReason}` : ''}
                              </p>
                            )}
                            {d.voidReason && (
                              <p className="mt-1 text-[11px] text-red-800">
                                {t('سبب الإبطال:', 'Void reason:')} {d.voidReason}
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {((liveDetailBatch.correctionHistory?.length ?? 0) > 0 || batchAuditEvents.length > 0) && (
                  <div className="border-t border-slate-200 pt-3 space-y-2">
                    <h4 className="font-semibold text-[#0F172A] flex items-center gap-1.5">
                      <History className="h-3.5 w-3.5 text-[#064E3B]" aria-hidden="true" />
                      <span>{t('سجل التصحيحات والتدقيق المحلي', 'Correction & Local Audit History')}</span>
                    </h4>
                    {(liveDetailBatch.correctionHistory ?? []).map((corr) => (
                      <div key={corr.id} className="rounded border border-slate-200 bg-[#F8FAFC] p-2">
                        <div className="font-mono-num text-[11px] text-slate-500">
                          {corr.timestamp} · {corr.actorStatus}
                        </div>
                        <div className="font-medium text-[#0F172A]">{corr.reason}</div>
                      </div>
                    ))}
                    {batchAuditEvents.slice(-5).reverse().map((evt) => (
                      <div key={evt.id} className="text-[11px] text-slate-600 font-mono-num">
                        [{evt.operationType}] {evt.timestamp}
                        {evt.reason ? ` — ${evt.reason}` : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Create / Edit Batch Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="batch-form-title"
        >
          <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <h3 id="batch-form-title" className="text-lg font-bold text-[#0F172A]">
                {editingBatch ? t('تعديل دفعة الإنتاج', 'Edit Production Batch') : t('تسجيل دفعة إنتاج جديدة', 'Register Production Batch')}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {editingBatchIssues.length > 0 && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-1"
                >
                  <p className="font-semibold">
                    {t(
                      'مراجعة سجل مخزن غير مطابق لقواعد السلامة:',
                      'Legacy Record Remediation Required:'
                    )}
                  </p>
                  <ul className="list-disc ps-4 space-y-0.5 text-[11px]">
                    {editingBatchIssues.map((issue, idx) => (
                      <li key={`${issue.code}-${idx}`}>{formatBatchIntegrityIssue(issue, language)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {formError && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="b-num" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('رقم الدفعة الفريد *', 'Unique Batch Number *')}
                  </label>
                  <input
                    id="b-num"
                    required
                    value={formState.batchNumber}
                    onChange={(e) => setFormState({ ...formState, batchNumber: e.target.value })}
                    placeholder="B-OLV-2026-02"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
                  />
                </div>

                <div>
                  <label htmlFor="b-prod" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('المنتج الغذائي *', 'Product *')}
                  </label>
                  <select
                    id="b-prod"
                    required
                    disabled={editingHasLinkedInspections}
                    value={formState.productId}
                    onChange={(e) => setFormState({ ...formState, productId: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    {db.products
                      .filter(
                        (p) =>
                          (p.lifecycleState !== 'archived' && p.status !== 'archived') ||
                          p.id === formState.productId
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
                  {editingHasLinkedInspections && (
                    <p className="mt-1 text-[11px] text-amber-800">
                      {t(
                        'مقفل لوجود فحوصات جودة تاريخية مرتبطة بهذه الدفعة.',
                        'Locked because historical quality inspections reference this batch.'
                      )}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="b-pdate" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('تاريخ الإنتاج *', 'Production Date *')}
                  </label>
                  <input
                    id="b-pdate"
                    type="date"
                    required
                    value={formState.productionDate}
                    onChange={(e) => setFormState({ ...formState, productionDate: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="b-edate" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('تاريخ الانتهاء المسجل', 'Recorded Expiration Date')}
                  </label>
                  <input
                    id="b-edate"
                    type="date"
                    value={formState.expirationDate}
                    onChange={(e) => setFormState({ ...formState, expirationDate: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="b-qty" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('الكمية المنتجة *', 'Quantity Produced *')}
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="b-qty"
                      type="text"
                      inputMode={getUnitPrecisionPolicy(formState.unit).integerOnly ? 'numeric' : 'decimal'}
                      required
                      value={formState.quantityProduced}
                      onChange={(e) => setFormState({ ...formState, quantityProduced: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
                    />
                    <select
                      aria-label={t('وحدة الكمية', 'Quantity Unit')}
                      value={formState.unit}
                      onChange={(e) => setFormState({ ...formState, unit: e.target.value as BatchUnit })}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                    >
                      <option value="kg">kg</option>
                      <option value="g">g</option>
                      <option value="mg">mg</option>
                      <option value="l">l</option>
                      <option value="ml">ml</option>
                      <option value="units">{t('وحدة', 'units')}</option>
                      <option value="cartons">{t('كرتونة', 'cartons')}</option>
                    </select>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {(() => {
                      const p = getUnitPrecisionPolicy(formState.unit);
                      return p.integerOnly
                        ? t(
                            `أعداد صحيحة فقط (من ${p.minQuantity} إلى ${p.maxQuantity.toLocaleString('en-US')})`,
                            `Whole integers only (${p.minQuantity} to ${p.maxQuantity.toLocaleString('en-US')})`
                          )
                        : t(
                            `الحد الأدنى ${p.minQuantity}، الأقصى ${p.maxQuantity.toLocaleString('en-US')} (حتى ${p.maxDecimals} خانات عشرية)`,
                            `Min ${p.minQuantity}, Max ${p.maxQuantity.toLocaleString('en-US')} (up to ${p.maxDecimals} decimals)`
                          );
                    })()}
                  </p>
                </div>

                <div>
                  <label htmlFor="b-qstat" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('حالة فحص الجودة المسجلة', 'Quality Review Status')}
                  </label>
                  <select
                    id="b-qstat"
                    value={formState.qualityStatus}
                    onChange={(e) => setFormState({ ...formState, qualityStatus: e.target.value as BatchQualityStatus })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    {(Object.keys(QUALITY_STATUS_LABELS) as BatchQualityStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {QUALITY_STATUS_LABELS[st][language]}
                      </option>
                    ))}
                  </select>
                  {draftQualityEval.computedConsistency.issues.length > 0 && (
                    <p className="mt-1 text-[11px] text-red-700">
                      {formatQualityIntegrityIssue(
                        draftQualityEval.computedConsistency.issues[0],
                        language
                      )}
                    </p>
                  )}
                  <p className="mt-1 text-[11px] text-slate-500">
                    {language === 'ar'
                      ? APPLICATION_QUALITY_CHECKLIST_POLICY.disclaimerAr
                      : APPLICATION_QUALITY_CHECKLIST_POLICY.disclaimerEn}
                  </p>
                </div>

                <div>
                  <label htmlFor="b-loc" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('موقع / خط الإنتاج *', 'Production Location *')}
                  </label>
                  <input
                    id="b-loc"
                    required
                    value={formState.productionLocation}
                    onChange={(e) => setFormState({ ...formState, productionLocation: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="b-lots" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('مراجع تشغيلات المواد الخام', 'Raw Material Lot Refs')}
                  </label>
                  <input
                    id="b-lots"
                    value={formState.rawMaterialLotsText}
                    onChange={(e) => setFormState({ ...formState, rawMaterialLotsText: e.target.value })}
                    placeholder="LOT-01, LOT-02"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="b-notes" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('ملاحظات الفحص', 'Inspection Notes')}
                </label>
                <textarea
                  id="b-notes"
                  rows={2}
                  value={formState.inspectionNotes}
                  onChange={(e) => setFormState({ ...formState, inspectionNotes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-700">
                      {t('سجلات التوزيع', 'Distribution Records')}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono-num">
                      {t('المنتج:', 'Produced:')} {draftSummary.producedText} {formState.unit} ·{' '}
                      {t('الموزع:', 'Distributed:')}{' '}
                      {draftSummary.distributedText !== null
                        ? `${draftSummary.distributedText} ${formState.unit}`
                        : t('غير متوافق', 'Incompatible')}{' '}
                      · {t('المتبقي:', 'Remaining:')}{' '}
                      {draftSummary.remainingText !== null
                        ? `${draftSummary.remainingText} ${formState.unit}`
                        : '—'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addDistributionRow}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('إضافة سجل توزيع', 'Add Distribution')}</span>
                  </button>
                </div>

                {formState.distributions.length === 0 ? (
                  <p className="text-[11px] text-slate-500">
                    {t('لا توجد سجلات توزيع مضافة لهذه الدفعة.', 'No distribution records added for this batch.')}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {editingBatch && existingDistributionIds.size > 0 && (
                      <p className="text-[11px] text-slate-600">
                        {t(
                          'سجلات التوزيع المحفوظة مسبقًا محمية من الحذف الصامت؛ لتعديلها أو إبطالها استخدم أزرار الاستبدال أو الإبطال في تفاصيل الدفعة.',
                          'Previously saved distribution rows are preserved; use Supersede or Void inside Batch Details to amend them.'
                        )}
                      </p>
                    )}
                    {formState.distributions.map((row, idx) => {
                      const isSavedRow = existingDistributionIds.has(row.id);
                      const rowLifecycle = row.lifecycleState ?? 'active';
                      return (
                      <div
                        key={row.id}
                        className={`grid grid-cols-1 gap-2 rounded-lg border border-slate-200 p-2.5 sm:grid-cols-12 sm:items-end ${
                          isSavedRow ? 'bg-slate-50' : 'bg-white'
                        }`}
                      >
                        <div className="sm:col-span-4">
                          <label htmlFor={`b-dist-dest-${idx}`} className="block text-[11px] text-slate-600 mb-1">
                            {t('الوجهة / المستودع', 'Destination')}
                            {isSavedRow && rowLifecycle !== 'active'
                              ? ` (${RECORD_LIFECYCLE_LABELS[rowLifecycle][language]})`
                              : ''}
                          </label>
                          <input
                            id={`b-dist-dest-${idx}`}
                            disabled={isSavedRow}
                            placeholder={t('الوجهة / المستودع', 'Destination')}
                            value={row.destination}
                            onChange={(e) => updateDistributionRow(idx, { destination: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label htmlFor={`b-dist-qty-${idx}`} className="block text-[11px] text-slate-600 mb-1">
                            {t('الكمية', 'Qty')}
                          </label>
                          <input
                            id={`b-dist-qty-${idx}`}
                            type="text"
                            inputMode={getUnitPrecisionPolicy(row.unit).integerOnly ? 'numeric' : 'decimal'}
                            disabled={isSavedRow}
                            placeholder={t('الكمية', 'Qty')}
                            value={row.quantityDistributed}
                            onChange={(e) =>
                              updateDistributionRow(idx, { quantityDistributed: e.target.value })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono-num disabled:bg-slate-100 disabled:text-slate-500"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label htmlFor={`b-dist-unit-${idx}`} className="block text-[11px] text-slate-600 mb-1">
                            {t('الوحدة', 'Unit')}
                          </label>
                          <select
                            id={`b-dist-unit-${idx}`}
                            disabled={isSavedRow}
                            value={row.unit}
                            onChange={(e) =>
                              updateDistributionRow(idx, { unit: e.target.value as BatchUnit })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                          >
                            <option value="kg">kg</option>
                            <option value="g">g</option>
                            <option value="mg">mg</option>
                            <option value="l">l</option>
                            <option value="ml">ml</option>
                            <option value="units">{t('وحدة', 'units')}</option>
                            <option value="cartons">{t('كرتونة', 'cartons')}</option>
                          </select>
                        </div>
                        <div className="sm:col-span-3">
                          <label htmlFor={`b-dist-date-${idx}`} className="block text-[11px] text-slate-600 mb-1">
                            {t('تاريخ الإرسال', 'Dispatch Date')}
                          </label>
                          <input
                            id={`b-dist-date-${idx}`}
                            type="date"
                            disabled={isSavedRow}
                            value={row.dispatchDate}
                            onChange={(e) => updateDistributionRow(idx, { dispatchDate: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs disabled:bg-slate-100 disabled:text-slate-500"
                          />
                        </div>
                        <div className="sm:col-span-1 flex justify-end">
                          {!isSavedRow ? (
                            <button
                              type="button"
                              onClick={() => removeDistributionRow(idx)}
                              aria-label={t(`إزالة سجل التوزيع ${idx + 1}`, `Remove distribution row ${idx + 1}`)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400 font-medium px-1">
                              {t('محفوظ', 'Saved')}
                            </span>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}

                {draftSummary.issues.length > 0 && (
                  <p className="text-[11px] text-red-700">
                    {formatBatchIntegrityIssue(draftSummary.issues[0], language)}
                  </p>
                )}
              </div>

              {editingBatch && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <label htmlFor="b-corr-reason" className="block text-xs font-semibold text-amber-950 mb-1">
                    {t('سبب التصحيح الموثق (إلزامي لحفظ التعديل) *', 'Documented Correction Reason (Required) *')}
                  </label>
                  <input
                    id="b-corr-reason"
                    required
                    minLength={3}
                    value={formState.correctionReason}
                    onChange={(e) => setFormState({ ...formState, correctionReason: e.target.value })}
                    placeholder={t('مثال: تصحيح كمية الإنتاج أو تحديث حالة الاعتماد بعد الفحص...', 'e.g. Corrected production qty or updated quality status after inspection...')}
                    className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#064E3B] px-5 py-2 text-xs font-semibold text-white hover:bg-[#059669]"
                >
                  {editingBatch ? t('حفظ التعديلات', 'Save Changes') : t('تسجيل الدفعة', 'Save Batch')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Supersede Distribution Modal */}
      {supersedeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="supersede-dist-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="supersede-dist-title" className="text-base font-bold text-[#0F172A]">
                {t('تصحيح سجل التوزيع بالاستبدال', 'Supersede Distribution Record')}
              </h3>
              <button
                type="button"
                onClick={() => setSupersedeTarget(null)}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              {t(
                `سيتم وسم السجل (${supersedeTarget.dist.id}) كمُستبدل مع الاحتفاظ الكامل به في سجل التدقيق وإنشاء سجل نشط بديل.`,
                `Record (${supersedeTarget.dist.id}) will be marked superseded and preserved in history while creating an active replacement.`
              )}
            </p>
            <form onSubmit={handleConfirmSupersede} className="mt-4 space-y-3 text-xs">
              {repError && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-red-800">
                  {repError}
                </div>
              )}
              <div>
                <label htmlFor="sup-dest" className="block font-medium text-slate-700 mb-1">
                  {t('الوجهة / المستودع *', 'Destination *')}
                </label>
                <input
                  id="sup-dest"
                  required
                  value={repDest}
                  onChange={(e) => setRepDest(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sup-qty" className="block font-medium text-slate-700 mb-1">
                    {t('الكمية *', 'Quantity *')}
                  </label>
                  <input
                    id="sup-qty"
                    type="text"
                    inputMode={getUnitPrecisionPolicy(repUnit).integerOnly ? 'numeric' : 'decimal'}
                    required
                    value={repQty}
                    onChange={(e) => setRepQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-num"
                  />
                </div>
                <div>
                  <label htmlFor="sup-unit" className="block font-medium text-slate-700 mb-1">
                    {t('الوحدة', 'Unit')}
                  </label>
                  <select
                    id="sup-unit"
                    value={repUnit}
                    onChange={(e) => setRepUnit(e.target.value as BatchUnit)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                  >
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="mg">mg</option>
                    <option value="l">l</option>
                    <option value="ml">ml</option>
                    <option value="units">{t('وحدة', 'units')}</option>
                    <option value="cartons">{t('كرتونة', 'cartons')}</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="sup-date" className="block font-medium text-slate-700 mb-1">
                  {t('تاريخ الإرسال *', 'Dispatch Date *')}
                </label>
                <input
                  id="sup-date"
                  type="date"
                  required
                  value={repDate}
                  onChange={(e) => setRepDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor="sup-reason" className="block font-medium text-slate-700 mb-1">
                  {t('سبب التصحيح الموثق *', 'Documented Correction Reason *')}
                </label>
                <input
                  id="sup-reason"
                  required
                  minLength={3}
                  value={repReason}
                  onChange={(e) => setRepReason(e.target.value)}
                  placeholder={t('مثال: تعديل كمية التوصيل بعد الجرد...', 'e.g. Adjusted delivery quantity after count...')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSupersedeTarget(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#064E3B] px-4 py-2 font-semibold text-white hover:bg-[#059669]"
                >
                  {t('حفظ الاستبدال', 'Save Replacement')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ReasonDialog
        open={Boolean(voidDistTarget)}
        title={t('إبطال سجل التوزيع (غير إتلافي)', 'Void Distribution Record (Non-Destructive)')}
        message={
          voidDistTarget
            ? t(
                `سيتم وسم سجل التوزيع (${voidDistTarget.dist.id}) المتجه إلى "${voidDistTarget.dist.destination}" كمُبطَل وإعادة احتساب الكمية المتبقية مع الاحتفاظ بالسجل في الأرشيف التاريخي.`,
                `Distribution (${voidDistTarget.dist.id}) to "${voidDistTarget.dist.destination}" will be marked voided and excluded from active distributed totals while remaining preserved in history.`
              )
            : ''
        }
        confirmLabel={t('تأكيد الإبطال', 'Void Distribution')}
        tone="danger"
        onConfirm={(reason) => {
          if (!voidDistTarget) return;
          try {
            voidDistribution(voidDistTarget.batch.id, voidDistTarget.dist.id, reason);
          } catch {
            // Persistence status banner in WorkspaceLayout displays save/conflict details
          }
          setVoidDistTarget(null);
        }}
        onCancel={() => setVoidDistTarget(null)}
      />

      <ReasonDialog
        open={Boolean(lifecycleTarget)}
        title={
          lifecycleTarget?.mode === 'restore'
            ? t('استعادة الدفعة من الأرشيف', 'Restore Batch from Archive')
            : t('أرشفة الدفعة غير الإتلافية', 'Archive Batch (Non-Destructive)')
        }
        message={
          lifecycleTarget
            ? lifecycleTarget.mode === 'restore'
              ? t(
                  `سيتم استعادة الدفعة "${lifecycleTarget.batch.batchNumber}" إلى الحالة النشطة مع الاحتفاظ الكامل بسجل التدقيق.`,
                  `Batch "${lifecycleTarget.batch.batchNumber}" will be restored to active status while preserving audit history.`
                )
              : linkedInspectionBatchIds.has(lifecycleTarget.batch.id)
                ? t(
                    `الدفعة "${lifecycleTarget.batch.batchNumber}" مرتبطة بفحوصات جودة تاريخية. ستؤدي الأرشفة إلى إخفائها من الإجماليات النشطة مع الإبقاء الكامل على كافة الفحوصات وسجلات التوزيع دون حذف.`,
                    `Batch "${lifecycleTarget.batch.batchNumber}" has linked quality inspections. Archiving excludes it from active totals while preserving all inspections and distribution logs intact.`
                  )
                : t(
                    `سيتم أرشفة الدفعة "${lifecycleTarget.batch.batchNumber}" مع حفظ كافة سجلاتها التاريخية.`,
                    `Batch "${lifecycleTarget.batch.batchNumber}" will be archived while preserving all historical traceability records.`
                  )
            : ''
        }
        confirmLabel={
          lifecycleTarget?.mode === 'restore'
            ? t('تأكيد الاستعادة', 'Restore Batch')
            : t('تأكيد الأرشفة', 'Archive Batch')
        }
        tone={lifecycleTarget?.mode === 'restore' ? 'primary' : 'warning'}
        onConfirm={(reason) => {
          if (!lifecycleTarget) return;
          try {
            if (lifecycleTarget.mode === 'restore') {
              restoreBatch(lifecycleTarget.batch.id, reason);
            } else {
              archiveBatch(lifecycleTarget.batch.id, reason);
            }
          } catch {
            // Persistence status banner in WorkspaceLayout displays save/conflict details
          }
          setLifecycleTarget(null);
        }}
        onCancel={() => setLifecycleTarget(null)}
      />
    </div>
  );
};
