import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileWarning,
  History,
  Info,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAppData } from '../app/AppDataContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LOCAL_AUDIT_TRAIL_LIMITATIONS } from '../domain/auditTrail';
import { formatValidationError } from '../domain/validation';
import { useI18n } from '../i18n/I18nContext';
import type { BackupImportPreview, Language } from '../types';
import { getTodayDateOnly } from '../utils/date';
import { sanitizeInputText, triggerTextDownload, validateBackupFileMetadata } from '../utils/security';

export const SettingsPage: React.FC = () => {
  const {
    db,
    recovery,
    hasDemoRecords,
    hasOperationalData,
    updateSettings,
    loadDemoData,
    clearDemoDataOnly,
    resetAllData,
    exportBackupJson,
    exportRawRecoveryData,
    previewBackupImport,
    importBackupJson,
    confirmRecoveryReset,
    confirmRecoveryReplaceWithBackup,
  } = useAppData();
  const { language, t } = useI18n();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [confirmRecoveryResetOpen, setConfirmRecoveryResetOpen] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    rawJson: string;
    preview: BackupImportPreview;
  } | null>(null);

  const [orgNameDraft, setOrgNameDraft] = useState(db.settings.organizationName);
  const [warningDaysDraft, setWarningDaysDraft] = useState(String(db.settings.expiryWarningDays));
  const [videoPathDraft, setVideoPathDraft] = useState(db.settings.manufacturingVideoPath);

  useEffect(() => {
    setOrgNameDraft(db.settings.organizationName);
    setWarningDaysDraft(String(db.settings.expiryWarningDays));
    setVideoPathDraft(db.settings.manufacturingVideoPath);
  }, [
    db.settings.organizationName,
    db.settings.expiryWarningDays,
    db.settings.manufacturingVideoPath,
  ]);

  const showError = (err: unknown, fallbackAr: string, fallbackEn: string) => {
    setStatusNotice({
      type: 'err',
      msg: formatValidationError(err, language, fallbackAr, fallbackEn),
    });
  };

  const handleSavePreferences = (e: React.FormEvent) => {
    e.preventDefault();
    setStatusNotice(null);
    try {
      updateSettings({
        organizationName: sanitizeInputText(orgNameDraft),
        expiryWarningDays: Math.floor(Number(warningDaysDraft)),
        manufacturingVideoPath: sanitizeInputText(videoPathDraft),
      });
      setStatusNotice({
        type: 'ok',
        msg: t('تم حفظ إعدادات المنصة محليًا بنجاح.', 'Platform preferences saved locally.'),
      });
    } catch (err) {
      showError(
        err,
        'تعذر حفظ الإعدادات. تحقق من القيم المدخلة وحالة التخزين المحلي.',
        'Unable to save settings. Check entered values and local storage availability.'
      );
    }
  };

  const handleExportBackup = () => {
    setStatusNotice(null);
    try {
      const json = exportBackupJson();
      triggerTextDownload(
        json,
        `foodtrace-backup-${getTodayDateOnly()}.json`,
        'application/json;charset=utf-8'
      );
      setStatusNotice({
        type: 'ok',
        msg: t(
          'تم تصدير النسخة الاحتياطية المُتحقَّق منها بنجاح.',
          'Validated operational backup exported successfully.'
        ),
      });
    } catch (err) {
      showError(
        err,
        'تعذر تصدير النسخة الاحتياطية المُتحقَّق منها. استخدم تصدير الاستعادة الخام إذا كانت البيانات تالفة.',
        'Unable to export validated backup. Use Raw Recovery Export if stored records are corrupted.'
      );
    }
  };

  const handleExportRawRecovery = () => {
    setStatusNotice(null);
    try {
      const payload = exportRawRecoveryData();
      triggerTextDownload(
        JSON.stringify(payload, null, 2),
        `foodtrace-raw-recovery-${getTodayDateOnly()}.json`,
        'application/json;charset=utf-8'
      );
      setStatusNotice({
        type: 'ok',
        msg: t(
          'تم تصدير لقطة الاستعادة الخام (غير مُتحقَّق منها: validated=false) دون تعديل التخزين.',
          'Unvalidated raw recovery snapshot exported (validated=false) without modifying storage.'
        ),
      });
    } catch (err) {
      showError(
        err,
        'تعذر تصدير لقطة الاستعادة الخام.',
        'Unable to export raw recovery snapshot.'
      );
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setStatusNotice(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const metaCheck = validateBackupFileMetadata(file);
    if (!metaCheck.valid) {
      setStatusNotice({ type: 'err', msg: metaCheck.error ?? 'Invalid file' });
      return;
    }

    try {
      const text = await file.text();
      const preview = previewBackupImport(text);
      if (!preview.valid) {
        setStatusNotice({
          type: 'err',
          msg:
            (language === 'ar' ? preview.errorMessageAr : preview.errorMessageEn) ??
            t('ملف النسخ الاحتياطي غير صالح.', 'Backup file failed validation.'),
        });
        return;
      }

      if (preview.requiresReplacementConfirmation || recovery.readOnlyRecoveryMode) {
        setPendingImport({ rawJson: text, preview });
        return;
      }

      importBackupJson(text, { confirmReplacement: true });
      setStatusNotice({
        type: 'ok',
        msg: t(
          'تم التحقق من ملف النسخة الاحتياطية واستيراده وحفظه بنجاح.',
          'Validated backup imported and saved successfully.'
        ),
      });
    } catch (err) {
      showError(err, 'فشل استيراد الملف.', 'Import failed.');
    }
  };

  const handleConfirmPendingImport = () => {
    if (!pendingImport) return;
    const { rawJson } = pendingImport;
    setStatusNotice(null);
    try {
      if (recovery.readOnlyRecoveryMode) {
        confirmRecoveryReplaceWithBackup(rawJson);
      } else {
        importBackupJson(rawJson, { confirmReplacement: true });
      }
      setPendingImport(null);
      setStatusNotice({
        type: 'ok',
        msg: t(
          'تمت أرشفة البيانات السابقة والتحقق من النسخة الاحتياطية واستيرادها بنجاح.',
          'Previous dataset archived and validated backup imported successfully.'
        ),
      });
    } catch (err) {
      setPendingImport(null);
      showError(
        err,
        'فشل استبدال النسخة الاحتياطية (لم يتم المساس بالبيانات الحالية).',
        'Backup replacement aborted (existing data remained untouched).'
      );
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold text-[#0F172A]">
          {t('إعدادات المنصة وإدارة البيانات', 'Platform Settings & Data Management')}
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          {t(
            'ضبط اللغة، عتبة تنبيه انتهاء الصلاحية، البيانات التجريبية، والاستعادة والنسخ الاحتياطي المُتحقَّق منه.',
            'Configure language, expiry alert threshold, demonstration dataset, recovery tools, and validated JSON backups.'
          )}
        </p>
      </section>

      {statusNotice && (
        <div
          role={statusNotice.type === 'err' ? 'alert' : 'status'}
          className={`flex items-center gap-2 rounded-xl border p-4 text-xs ${
            statusNotice.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {statusNotice.type === 'ok' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{statusNotice.msg}</span>
        </div>
      )}

      {/* Explicit Read-Only Recovery Section */}
      {(recovery.readOnlyRecoveryMode || recovery.recoveredFromCorruption) && (
        <section
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 p-5 space-y-3 text-xs text-red-950"
        >
          <div className="flex items-start gap-2.5">
            <FileWarning className="h-5 w-5 shrink-0 text-red-700 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-red-950">
                {t(
                  'أدوات الاستعادة الآمنة — وضع القراءة فقط',
                  'Safe Recovery Controls — Read-Only Mode'
                )}
              </h3>
              <p>
                {(language === 'ar' ? recovery.messageAr : recovery.messageEn) ?? recovery.message}
              </p>
              <p className="font-mono-num text-[11px] text-red-900">
                {t('وضع الاستعادة:', 'Recovery mode:')} {recovery.recoveryMode}
                {recovery.detectedSchemaVersion
                  ? ` · schemaVersion=${recovery.detectedSchemaVersion}`
                  : ''}
                {recovery.rawStoredDataPreserved
                  ? ` · ${t('البيانات الخام الأصلية محفوظة دون كتابة فوقها', 'Original raw storage preserved untouched')}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={handleExportRawRecovery}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-400 bg-white px-3.5 py-2 font-semibold text-red-900 hover:bg-red-100"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {t(
                  'تصدير لقطة الاستعادة الخام (غير مُتحقَّق منها)',
                  'Export Unvalidated Raw Recovery Data'
                )}
              </span>
            </button>

            <button
              type="button"
              disabled={!recovery.storageAvailable}
              onClick={() => setConfirmRecoveryResetOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-800 px-3.5 py-2 font-semibold text-white hover:bg-red-900 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {t(
                  'تأكيد إعادة التعيين الآمن (بعد أرشفة البيانات الأصلية)',
                  'Confirm Safe Recovery Reset'
                )}
              </span>
            </button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* General Preferences */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            {t('التفضيلات العامة والتشغيلية', 'General & Operational Preferences')}
          </h3>

          <form onSubmit={handleSavePreferences} className="space-y-3 text-xs">
            <div>
              <label htmlFor="set-lang" className="block font-medium text-slate-700 mb-1">
                {t('لغة الواجهة والاتجاه', 'Interface Language & Direction')}
              </label>
              <select
                id="set-lang"
                value={db.settings.language}
                onChange={(e) => {
                  setStatusNotice(null);
                  try {
                    updateSettings({ language: e.target.value as Language });
                  } catch (err) {
                    showError(
                      err,
                      'تعذر حفظ تغيير اللغة محليًا.',
                      'Failed to save language preference locally.'
                    );
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="ar">العربية (RTL — الافتراضية)</option>
                <option value="en">English (LTR)</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-org" className="block font-medium text-slate-700 mb-1">
                {t('اسم المنشأة أو الجهة *', 'Organization / Facility Name *')}
              </label>
              <input
                id="set-org"
                required
                value={orgNameDraft}
                onChange={(e) => setOrgNameDraft(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
            </div>

            <div>
              <label htmlFor="set-warn" className="block font-medium text-slate-700 mb-1">
                {t('فترة التنبيه قبل انتهاء الصلاحية (1–365 يومًا)', 'Expiry Warning Period (1–365 Days)')}
              </label>
              <input
                id="set-warn"
                type="number"
                required
                min={1}
                max={365}
                value={warningDaysDraft}
                onChange={(e) => setWarningDaysDraft(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-num"
              />
            </div>

            <div>
              <label htmlFor="set-vid" className="block font-medium text-slate-700 mb-1">
                {t('مسار فيديو مراحل التصنيع', 'Manufacturing Video Path')}
              </label>
              <input
                id="set-vid"
                required
                value={videoPathDraft}
                onChange={(e) => setVideoPathDraft(e.target.value)}
                placeholder="/videos/food-manufacturing.mp4"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-num"
              />
            </div>

            <div className="pt-2">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669]"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('حفظ التفضيلات', 'Save Preferences')}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Data & Backup Management */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
            <Database className="h-4 w-4 text-[#059669]" aria-hidden="true" />
            <span>{t('البيانات التجريبية والنسخ الاحتياطي', 'Demo Data & Validated Backups')}</span>
          </h3>

          <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3.5 text-xs space-y-2">
            <p className="font-medium text-[#0F172A]">
              {t('حالة البيانات الحالية:', 'Current Dataset Summary:')}
            </p>
            <p className="text-slate-600 font-mono-num">
              {t(
                `المنتجات: ${db.products.length} · الدفعات: ${db.batches.length} · الفحوصات: ${db.inspections.length} · المراجع: ${db.standards.length}`,
                `Products: ${db.products.length} · Batches: ${db.batches.length} · Inspections: ${db.inspections.length} · Standards: ${db.standards.length}`
              )}
            </p>
            <p className="text-[11px] text-slate-500">
              {hasDemoRecords
                ? t('يحتوي المخزن على سجلات تجريبية معلّمة بـ Demo Data.', 'Storage includes records flagged as Demo Data.')
                : t('لا توجد سجلات تجريبية نشطة حاليًا.', 'No demo records currently active.')}
              {hasOperationalData
                ? ` · ${t(
                    'توجد سجلات تشغيلية محمية من التفريغ المباشر.',
                    'Operational records present and protected from bulk reset.'
                  )}`
                : ''}
            </p>
            {db.migrationMetadata?.hasLegacyRecordsWithoutCompleteAudit && (
              <p className="text-[11px] text-amber-800 flex items-center gap-1.5">
                <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t(
                    `تمت ترقية السجلات القديمة من الإصدار v${db.migrationMetadata.migratedFromVersion ?? 1} (${db.migrationMetadata.migratedAt ?? ''}) دون اصطناع أحداث تدقيق أو تواريخ بأثر رجعي.`,
                    `Migrated legacy v${db.migrationMetadata.migratedFromVersion ?? 1} records (${db.migrationMetadata.migratedAt ?? ''}) without fabricating historical timestamps or audit logs.`
                  )}
                </span>
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={recovery.readOnlyRecoveryMode}
              onClick={() => {
                setStatusNotice(null);
                try {
                  loadDemoData();
                  setStatusNotice({
                    type: 'ok',
                    msg: t(
                      'تم تحميل البيانات التجريبية وحفظها محليًا مع الإبقاء على سجلاتك الخاصة.',
                      'Demo data loaded and persisted without overwriting user records.'
                    ),
                  });
                } catch (err) {
                  showError(
                    err,
                    'تعذر تحميل البيانات التجريبية في التخزين المحلي.',
                    'Failed to load demo data into local storage.'
                  );
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تحميل البيانات التجريبية', 'Load Demo Data')}</span>
            </button>

            <button
              type="button"
              disabled={recovery.readOnlyRecoveryMode}
              onClick={() => {
                setStatusNotice(null);
                try {
                  clearDemoDataOnly();
                  setStatusNotice({
                    type: 'ok',
                    msg: t(
                      'تمت إزالة السجلات التجريبية فقط وحفظ السجلات التشغيلية ومراجعها.',
                      'Demo records cleared and operational records (with referenced parents) preserved.'
                    ),
                  });
                } catch (err) {
                  showError(
                    err,
                    'تعذر إزالة البيانات التجريبية.',
                    'Failed to clear demo records.'
                  );
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('إزالة البيانات التجريبية فقط', 'Clear Demo Data Only')}</span>
            </button>

            <button
              type="button"
              disabled={hasOperationalData || recovery.readOnlyRecoveryMode}
              onClick={() => setConfirmResetOpen(true)}
              title={
                hasOperationalData
                  ? t(
                      'التفريغ الكامل محظور عند وجود سجلات تشغيلية حقيقية؛ استخدم إزالة البيانات التجريبية فقط أو الأرشفة.',
                      'Bulk reset is blocked while operational records exist; use Clear Demo Data Only or archive records instead.'
                    )
                  : undefined
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تفريغ البيانات التجريبية / الفارغة', 'Reset Demo-Only Storage')}</span>
            </button>
          </div>

          <div className="border-t border-slate-200 pt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تصدير نسخة احتياطية مُتحقَّق منها JSON', 'Export Validated JSON Backup')}</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('استيراد نسخة احتياطية JSON (معاينة أولًا)', 'Import JSON Backup (Preview First)')}</span>
            </button>

            <button
              type="button"
              onClick={handleExportRawRecovery}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <FileWarning className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
              <span>{t('تصدير استعادة خام (غير مُتحقَّق منه)', 'Raw Recovery Export (Unvalidated)')}</span>
            </button>
          </div>
        </section>
      </div>

      {/* Local Audit Trail Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
            <History className="h-4 w-4 text-[#064E3B]" aria-hidden="true" />
            <span>
              {t(
                `سجل التدقيق المحلي (${db.auditTrail?.length ?? 0} حدث)`,
                `Local Audit Trail (${db.auditTrail?.length ?? 0} events)`
              )}
            </span>
          </h3>
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
          {language === 'ar'
            ? LOCAL_AUDIT_TRAIL_LIMITATIONS.disclaimerAr
            : LOCAL_AUDIT_TRAIL_LIMITATIONS.disclaimerEn}
        </div>

        {(db.auditTrail?.length ?? 0) === 0 ? (
          <p className="text-xs text-slate-500">
            {t('لا توجد أحداث تدقيق مسجلة في المتصفح حتى الآن.', 'No local audit events recorded yet.')}
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-200 text-xs">
            {[...(db.auditTrail ?? [])]
              .slice(-50)
              .reverse()
              .map((evt) => (
                <div key={evt.id} className="p-3 bg-white hover:bg-[#F8FAFC] flex flex-col gap-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px] text-slate-500">
                    <span>
                      <strong className="text-[#064E3B]">{evt.operationType}</strong> · {evt.entityType} ({evt.entityId})
                    </span>
                    <span>
                      {evt.timestamp} · {evt.actorStatus}
                    </span>
                  </div>
                  {evt.reason && <p className="text-[#0F172A] font-medium">{evt.reason}</p>}
                  {evt.changes && evt.changes.length > 0 && (
                    <p className="text-[11px] text-slate-500 font-mono-num">
                      {t('الحقول المتأثرة:', 'Changed fields:')}{' '}
                      {evt.changes.map((c) => c.field).join(', ')}
                    </p>
                  )}
                </div>
              ))}
          </div>
        )}
      </section>

      {/* Security & Architecture Notice */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-start gap-3">
          <Shield className="h-5 w-5 shrink-0 text-[#064E3B] mt-0.5" aria-hidden="true" />
          <div className="text-xs leading-relaxed text-slate-600 space-y-1">
            <p className="font-semibold text-[#0F172A]">
              {t('ملاحظة الأمان والخصوصية للنموذج الأولي', 'Prototype Security & Storage Boundary Notice')}
            </p>
            <p>
              {language === 'ar'
                ? 'التخزين المحلي في المتصفح (LocalStorage) مخصص للبيانات النموذجية أحادية العميل فقط ولا يوفّر خصائص ACID لقاعدة بيانات متعددة المستخدمين. عند الانتقال للإنتاج الفعلي وحفظ سجلات المصانع السرية وتعدد المستخدمين والصلاحيات (RBAC)، يلزم ربط واجهة Repository بقاعدة بيانات PostgreSQL وخادم مصادقة محمي.'
                : 'Browser LocalStorage provides single-client local commit consistency only (not multi-user ACID database transactions) and is intended strictly for non-sensitive prototype records. Production deployments require a secured backend API and PostgreSQL database behind the repository interface.'}
            </p>
          </div>
        </div>
      </section>

      {/* Backup Import Preview & Conflict Confirmation Modal */}
      {pendingImport && pendingImport.preview.incomingCounts && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-preview-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-lg space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="import-preview-title" className="text-sm font-bold text-[#0F172A] flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" />
                <span>
                  {t('معاينة استيراد النسخة الاحتياطية وتأكيد الاستبدال', 'Backup Import Preview & Replacement Confirmation')}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3 space-y-1.5 font-mono-num">
              <p className="font-semibold text-[#0F172A]">
                {t('الملف الوارد (مُتحقَّق منه):', 'Incoming Validated Backup:')}{' '}
                v{pendingImport.preview.sourceSchemaVersion}
              </p>
              <p className="text-slate-700">
                {t(
                  `المنتجات: ${pendingImport.preview.incomingCounts.products} · الدفعات: ${pendingImport.preview.incomingCounts.batches} · الفحوصات: ${pendingImport.preview.incomingCounts.inspections} · المراجع: ${pendingImport.preview.incomingCounts.standards} · التدقيق: ${pendingImport.preview.incomingCounts.auditEvents}`,
                  `Products: ${pendingImport.preview.incomingCounts.products} · Batches: ${pendingImport.preview.incomingCounts.batches} · Inspections: ${pendingImport.preview.incomingCounts.inspections} · Standards: ${pendingImport.preview.incomingCounts.standards} · Audit Events: ${pendingImport.preview.incomingCounts.auditEvents}`
                )}
              </p>
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1 text-amber-950">
              <p className="font-semibold">
                {t('البيانات الحالية التي سيتم استبدالها (بعد أرشفتها تلقائيًا):', 'Current Data to Replace (Archived Automatically First):')}
              </p>
              <p className="font-mono-num">
                {t(
                  `سجلات تشغيلية: ${pendingImport.preview.conflicts.existingOperationalCount} · أحداث تدقيق حالية: ${pendingImport.preview.conflicts.existingAuditEventsCount}`,
                  `Operational records: ${pendingImport.preview.conflicts.existingOperationalCount} · Existing audit events: ${pendingImport.preview.conflicts.existingAuditEventsCount}`
                )}
              </p>
              {(pendingImport.preview.conflicts.duplicateProductIds.length > 0 ||
                pendingImport.preview.conflicts.duplicateBatchNumbers.length > 0) && (
                <p className="text-[11px]">
                  {t('معرفات متداخلة:', 'Overlapping IDs/Numbers:')}{' '}
                  {[
                    ...pendingImport.preview.conflicts.duplicateProductIds,
                    ...pendingImport.preview.conflicts.duplicateBatchNumbers,
                  ].join(', ')}
                </p>
              )}
              <p className="text-[11px]">
                {t(
                  'ملاحظة أمان: إذا فشل حفظ نسخة الأرشيف السابقة قبل الاستبدال، سيتم إلغاء الاستيراد بالكامل تلقائيًا دون مساس ببياناتك الحالية.',
                  'Safety guarantee: If preserving the previous dataset archive fails, this import will abort automatically without altering existing data.'
                )}
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
              >
                {t('إلغاء الاستيراد', 'Cancel Import')}
              </button>
              <button
                type="button"
                onClick={handleConfirmPendingImport}
                className="rounded-lg bg-[#064E3B] px-4 py-2 font-semibold text-white hover:bg-[#059669]"
              >
                {t('أرشفة الحالي وتأكيد الاستبدال', 'Archive Current & Confirm Replace')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmResetOpen}
        title={t('تأكيد تفريغ البيانات التجريبية', 'Confirm Demo-Only Storage Reset')}
        message={t(
          'سيتم مسح السجلات التجريبية فقط إذا لم تكن هناك سجلات تشغيلية حقيقية؛ السجلات التشغيلية محمية تلقائيًا من المسح.',
          'This clears storage only when no operational factory records exist; operational records are automatically protected.'
        )}
        onConfirm={() => {
          setConfirmResetOpen(false);
          try {
            resetAllData();
            setStatusNotice({
              type: 'ok',
              msg: t('تم تفريغ السجلات غير التشغيلية المخزنة محليًا.', 'Non-operational local records have been cleared.'),
            });
          } catch (err) {
            showError(
              err,
              'تعذر التفريغ لوجود سجلات تشغيلية محمية أو مشكلة في التخزين.',
              'Reset blocked because operational records are protected or storage failed.'
            );
          }
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />

      <ConfirmDialog
        open={confirmRecoveryResetOpen}
        title={t('تأكيد إعادة التعيين الآمن بعد الاستعادة', 'Confirm Safe Recovery Reset')}
        message={t(
          'سيتم حفظ نسخة احتياطية من البيانات الخام الحالية قبل إنشاء قاعدة بيانات فارغة جديدة. إذا تعذر حفظ النسخة الاحتياطية فستُلغى العملية تلقائيًا.',
          'Raw stored data will be archived before resetting to an empty database. If archiving fails, the reset will abort.'
        )}
        onConfirm={() => {
          setConfirmRecoveryResetOpen(false);
          try {
            confirmRecoveryReset();
            setStatusNotice({
              type: 'ok',
              msg: t(
                'تم أرشفة البيانات الخام وإعادة تهيئة التخزين بنجاح.',
                'Raw payload archived and storage safely reinitialized.'
              ),
            });
          } catch (err) {
            showError(
              err,
              'فشل حفظ نسخة البيانات الأصلية؛ تم إلغاء إعادة التعيين.',
              'Backup preservation failed; recovery reset was aborted.'
            );
          }
        }}
        onCancel={() => setConfirmRecoveryResetOpen(false)}
      />
    </div>
  );
};
