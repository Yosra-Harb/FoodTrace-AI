import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Plus,
  ThermometerSnowflake,
} from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { ReasonDialog } from '../../components/ReasonDialog';
import { StatusText } from '../../components/StatusText';
import { EXPIRY_STATUS_LABELS, RECORD_LIFECYCLE_LABELS } from '../../config/constants';
import { formatValidationError } from '../../domain/validation';
import { useI18n } from '../../i18n/I18nContext';
import { evaluateExpiryStatus, getTodayDateOnly } from '../../utils/date';
import { sanitizeInputText } from '../../utils/security';

export const StoragePage: React.FC = () => {
  const {
    db,
    upsertStorageInstruction,
    archiveStorageInstruction,
    restoreStorageInstruction,
    updateSettings,
  } = useAppData();
  const { language, t } = useI18n();

  const [selectedProductId, setSelectedProductId] = useState<string>(db.products[0]?.id ?? '');
  const [lifecycleTarget, setLifecycleTarget] = useState<'archive' | 'restore' | null>(null);
  const [tempRange, setTempRange] = useState('');
  const [humidityRange, setHumidityRange] = useState('');
  const [lightNotes, setLightNotes] = useState('');
  const [refSource, setRefSource] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [formNotice, setFormNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const selectedProduct = useMemo(
    () => db.products.find((p) => p.id === selectedProductId) ?? db.products[0],
    [db.products, selectedProductId]
  );

  const productBatches = useMemo(() => {
    if (!selectedProduct) return [];
    return db.batches
      .filter((b) => b.productId === selectedProduct.id)
      .map((b) => ({
        batch: b,
        expiry: evaluateExpiryStatus(
          b.productionDate,
          b.expirationDate,
          db.settings.expiryWarningDays
        ),
      }));
  }, [db.batches, db.settings.expiryWarningDays, selectedProduct]);

  const storageInstruction = useMemo(
    () => db.storageInstructions.find((s) => s.productId === selectedProduct?.id),
    [db.storageInstructions, selectedProduct]
  );

  const handleLoadExistingIntoForm = () => {
    if (!storageInstruction) return;
    setTempRange(storageInstruction.temperatureRange);
    setHumidityRange(storageInstruction.humidityRange);
    setLightNotes(storageInstruction.lightAndPackagingNotes);
    setRefSource(storageInstruction.referenceSource);
    setCorrectionReason('');
    setFormError(null);
    setFormNotice(null);
  };

  const handleSaveStorageSpec = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormNotice(null);
    if (!selectedProduct) return;

    try {
      upsertStorageInstruction(
        {
          id: storageInstruction?.id ?? `STR-${Date.now()}`,
          productId: selectedProduct.id,
          temperatureRange: sanitizeInputText(tempRange),
          humidityRange: sanitizeInputText(humidityRange),
          lightAndPackagingNotes: sanitizeInputText(lightNotes),
          referenceSource: sanitizeInputText(refSource),
          verificationStatus: 'verified',
          lastUpdated: getTodayDateOnly(),
          isDemo: false,
        },
        storageInstruction
          ? { correctionReason: sanitizeInputText(correctionReason) }
          : undefined
      );
      setFormNotice(t('تم حفظ تعليمات التخزين الموثقة للمنتج.', 'Verified storage specification saved.'));
      setTempRange('');
      setHumidityRange('');
      setLightNotes('');
      setRefSource('');
      setCorrectionReason('');
    } catch (err) {
      setFormError(
        formatValidationError(
          err,
          language,
          'تعذر حفظ تعليمات التخزين. تحقق من صحة الحقول وسبب التصحيح.',
          'Unable to save storage specification. Check entered fields and correction reason.'
        )
      );
    }
  };

  if (!selectedProduct) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <ThermometerSnowflake className="mx-auto h-10 w-10 text-slate-400" aria-hidden="true" />
        <p className="mt-3 text-sm text-slate-600">
          {t('أضف منتجات أولًا لعرض مراقبة الصلاحية وظروف التخزين.', 'Add products first to manage shelf life and storage.')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Product Selector & Threshold Config */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('مراقبة الصلاحية وظروف التخزين', 'Shelf Life & Storage Management')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'تعتمد التوصيات حصريًا على وثائق المنتج المسجلة دون توليد مدد صلاحية افتراضية.',
                'Recommendations rely strictly on verified product documentation without generating universal shelf-life durations.'
              )}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="st-prod" className="block text-xs font-medium text-slate-600 mb-1">
                {t('المنتج المحدد', 'Selected Product')}
              </label>
              <select
                id="st-prod"
                value={selectedProduct.id}
                onChange={(e) => {
                  setSelectedProductId(e.target.value);
                  setFormNotice(null);
                  setFormError(null);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                {db.products.map((p) => (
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
              <label htmlFor="st-warn" className="block text-xs font-medium text-slate-600 mb-1">
                {t('عتبة تنبيه الانتهاء (أيام)', 'Expiry Alert Window (Days)')}
              </label>
              <input
                id="st-warn"
                type="number"
                min={1}
                max={365}
                value={db.settings.expiryWarningDays}
                onChange={(e) => {
                  const parsed = Math.floor(Number(e.target.value));
                  if (!Number.isFinite(parsed)) return;
                  try {
                    updateSettings({ expiryWarningDays: Math.max(1, Math.min(365, parsed)) });
                  } catch (err) {
                    setFormError(
                      formatValidationError(
                        err,
                        language,
                        'تعذر حفظ عتبة التنبيه محليًا.',
                        'Unable to persist alert threshold locally.'
                      )
                    );
                  }
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
              />
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Verified Storage Details */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('تعليمات التخزين الموثقة للمنتج', 'Verified Storage Instructions')}
              </h3>
              {storageInstruction?.lifecycleState === 'archived' && (
                <StatusText tone="neutral" label={RECORD_LIFECYCLE_LABELS.archived[language]} />
              )}
            </div>
            {storageInstruction && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleLoadExistingIntoForm}
                  className="text-xs font-medium text-[#064E3B] hover:underline"
                >
                  {t('تعبئة النموذج للتعديل', 'Edit Current Spec')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setLifecycleTarget(
                      storageInstruction.lifecycleState === 'archived' ? 'restore' : 'archive'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:underline"
                >
                  {storageInstruction.lifecycleState === 'archived' ? (
                    <>
                      <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('استعادة', 'Restore')}</span>
                    </>
                  ) : (
                    <>
                      <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('أرشفة', 'Archive')}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          {!storageInstruction && !selectedProduct.storageInstructions ? (
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
              <span>
                {t(
                  'تحذير نقص بيانات: لم تُسجل تعليمات تخزين موثقة لهذا المنتج. يرجى إرفاق وثيقة المصنع أو مراجعة مهندس الجودة المختص.',
                  'Missing Data Warning: No verified storage instructions recorded for this product. Request manufacturer documentation or specialist review.'
                )}
              </span>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 text-xs">
              {selectedProduct.storageInstructions && (
                <div>
                  <span className="font-semibold text-slate-600">{t('التعليمات على البطاقة:', 'Label Instructions:')} </span>
                  <p className="mt-1 text-[#0F172A]">{selectedProduct.storageInstructions}</p>
                </div>
              )}
              {storageInstruction && (
                <>
                  <div className="grid grid-cols-2 gap-3 border-t border-slate-200 pt-3">
                    <div>
                      <span className="text-slate-500 block">{t('نطاق الحرارة', 'Temperature Range')}</span>
                      <span className="font-mono-num font-semibold text-[#064E3B]">
                        {storageInstruction.temperatureRange}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">{t('الرطوبة', 'Humidity')}</span>
                      <span className="font-medium text-[#0F172A]">
                        {storageInstruction.humidityRange || '—'}
                      </span>
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{t('الضوء والتغليف:', 'Light & Packaging:')}</span>
                    <p className="mt-0.5 text-[#0F172A]">{storageInstruction.lightAndPackagingNotes || '—'}</p>
                  </div>
                  <div className="border-t border-slate-200 pt-2 text-[11px] text-slate-500">
                    {t('المرجع:', 'Reference:')} {storageInstruction.referenceSource} · {storageInstruction.lastUpdated}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Update Storage Reference Form */}
          <form onSubmit={handleSaveStorageSpec} className="space-y-3 border-t border-slate-200 pt-4 text-xs">
            <h4 className="font-semibold text-[#0F172A] flex items-center gap-1.5">
              <Plus className="h-3.5 w-3.5 text-[#059669]" aria-hidden="true" />
              <span>{t('تحديث ظروف التخزين من مرجع المصنع', 'Update Verified Storage Specification')}</span>
            </h4>
            {formError && (
              <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-red-800">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}
            {formNotice && (
              <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-900">
                {formNotice}
              </div>
            )}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label htmlFor="st-temp-range" className="block text-[11px] font-medium text-slate-600 mb-1">
                  {t('نطاق الحرارة الموثق *', 'Verified Temperature Range *')}
                </label>
                <input
                  id="st-temp-range"
                  required
                  placeholder={t('مثال: 2–4 °C', 'e.g. 2–4 °C')}
                  value={tempRange}
                  onChange={(e) => setTempRange(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor="st-hum-range" className="block text-[11px] font-medium text-slate-600 mb-1">
                  {t('نطاق الرطوبة (اختياري)', 'Humidity Range (Optional)')}
                </label>
                <input
                  id="st-hum-range"
                  placeholder={t('أقل من 60%', 'Below 60% RH')}
                  value={humidityRange}
                  onChange={(e) => setHumidityRange(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
            </div>
            <div>
              <label htmlFor="st-light-notes" className="block text-[11px] font-medium text-slate-600 mb-1">
                {t('ملاحظات الضوء والعبوة', 'Light & Packaging Notes')}
              </label>
              <input
                id="st-light-notes"
                placeholder={t('حفظ بعيدًا عن الضوء المباشر...', 'Keep away from direct light...')}
                value={lightNotes}
                onChange={(e) => setLightNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor="st-ref-src" className="block text-[11px] font-medium text-slate-600 mb-1">
                {t('مرجع التوثيق (وثيقة المصنع / المواصفة) *', 'Reference Source *')}
              </label>
              <input
                id="st-ref-src"
                required
                placeholder={t('وثيقة المصنع / رقم المواصفة', 'Manufacturer spec / Standard ID')}
                value={refSource}
                onChange={(e) => setRefSource(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </div>
            {storageInstruction && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                <label htmlFor="st-corr-reason" className="block text-[11px] font-semibold text-amber-950 mb-1">
                  {t('سبب تحديث تعليمات التخزين القائمة (إلزامي) *', 'Documented Correction Reason (Required) *')}
                </label>
                <input
                  id="st-corr-reason"
                  required
                  minLength={3}
                  placeholder={t('مثال: تحديث نطاق الحرارة بناءً على نشرة المصنع...', 'e.g. Updated range per factory spec...')}
                  value={correctionReason}
                  onChange={(e) => setCorrectionReason(e.target.value)}
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2"
                />
              </div>
            )}
            <button
              type="submit"
              className="rounded-lg bg-[#064E3B] px-4 py-2 font-semibold text-white hover:bg-[#059669]"
            >
              {t('حفظ المرجع الموثق', 'Save Verified Storage')}
            </button>
          </form>
        </section>

        {/* Product Batches Expiry Countdown */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-6 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            {t('الأيام المتبقية لصلاحية دفعات المنتج', 'Batch Remaining Shelf Life')}
          </h3>

          {productBatches.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              {t('لا توجد دفعات إنتاج مسجلة لهذا المنتج.', 'No production batches registered for this product.')}
            </p>
          ) : (
            <div className="space-y-3">
              {productBatches.map(({ batch, expiry }) => {
                const tone =
                  expiry.status === 'expired'
                    ? 'danger'
                    : expiry.status === 'expiring_soon' || expiry.status === 'missing_expiry'
                      ? 'warning'
                      : 'success';
                return (
                  <div
                    key={batch.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-[#F8FAFC] p-3.5 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-mono-num font-bold text-[#0F172A]">{batch.batchNumber}</p>
                        {batch.lifecycleState === 'archived' && (
                          <StatusText tone="neutral" label={RECORD_LIFECYCLE_LABELS.archived[language]} />
                        )}
                      </div>
                      <p className="mt-0.5 font-mono-num text-[11px] text-slate-500">
                        {t('إنتاج:', 'Prod:')} {batch.productionDate} · {t('انتهاء:', 'Exp:')}{' '}
                        {batch.expirationDate ?? t('غير مسجل', 'Missing')}
                      </p>
                    </div>
                    <div className="text-end">
                      <StatusText tone={tone} label={EXPIRY_STATUS_LABELS[expiry.status][language]} />
                      <p className="mt-1 font-mono-num text-xs font-semibold text-[#0F172A] tabular-nums">
                        {expiry.daysRemaining === null
                          ? t('تاريخ الانتهاء ناقص', 'Expiry missing')
                          : expiry.daysRemaining >= 0
                            ? t(`متبقي ${expiry.daysRemaining} يومًا`, `${expiry.daysRemaining} days remaining`)
                            : t(`منتهٍ منذ ${Math.abs(expiry.daysRemaining)} يومًا`, `Expired ${Math.abs(expiry.daysRemaining)} days ago`)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <ReasonDialog
        open={Boolean(lifecycleTarget && storageInstruction)}
        title={
          lifecycleTarget === 'restore'
            ? t('استعادة تعليمات التخزين', 'Restore Storage Instruction')
            : t('أرشفة تعليمات التخزين', 'Archive Storage Instruction')
        }
        message={
          lifecycleTarget === 'restore'
            ? t('سيتم إعادة تنشيط مرجع التخزين مع الاحتفاظ بسجل التدقيق.', 'Restore this storage specification to active state.')
            : t('سيتم أرشفة تعليمات التخزين دون حذفها من السجل التاريخي.', 'Archive this storage specification without deleting historical records.')
        }
        confirmLabel={lifecycleTarget === 'restore' ? t('استعادة', 'Restore') : t('أرشفة', 'Archive')}
        tone={lifecycleTarget === 'restore' ? 'primary' : 'warning'}
        onConfirm={(reason) => {
          if (!storageInstruction) return;
          setFormError(null);
          try {
            if (lifecycleTarget === 'restore') {
              restoreStorageInstruction(storageInstruction.id, reason);
            } else {
              archiveStorageInstruction(storageInstruction.id, reason);
            }
            setLifecycleTarget(null);
          } catch (err) {
            setLifecycleTarget(null);
            setFormError(
              formatValidationError(
                err,
                language,
                'تعذر تحديث حالة الأرشفة.',
                'Failed to update archive state.'
              )
            );
          }
        }}
        onCancel={() => setLifecycleTarget(null)}
      />
    </div>
  );
};
