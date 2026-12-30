import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Bot,
  Calculator,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Factory,
  FileSpreadsheet,
  Globe,
  Home,
  LayoutDashboard,
  Menu,
  Package,
  QrCode,
  RefreshCw,
  Settings,
  ShieldAlert,
  ThermometerSnowflake,
  X,
} from 'lucide-react';
import { useAppData } from '../app/AppDataContext';
import { NAVIGATION_ITEMS } from '../config/constants';
import { useI18n } from '../i18n/I18nContext';
import type { PageRoute } from '../types';
import { getTodayDateOnly } from '../utils/date';
import { triggerTextDownload } from '../utils/security';

const ROUTE_ICONS: Record<PageRoute, React.ComponentType<{ className?: string }>> = {
  home: Home,
  dashboard: LayoutDashboard,
  products: Package,
  batches: QrCode,
  nutrition: Calculator,
  quality: ClipboardCheck,
  storage: ThermometerSnowflake,
  assistant: Bot,
  manufacturing: Factory,
  reports: FileSpreadsheet,
  settings: Settings,
};

interface WorkspaceLayoutProps {
  activeRoute: PageRoute;
  onNavigate: (route: PageRoute) => void;
  children: React.ReactNode;
}

export const WorkspaceLayout: React.FC<WorkspaceLayoutProps> = ({
  activeRoute,
  onNavigate,
  children,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const {
    db,
    hasDemoRecords,
    recovery,
    persistenceStatus,
    dismissRecoveryNotice,
    clearPersistenceStatus,
    retryLastFailedCommit,
    reloadFromStorage,
    exportRawRecoveryData,
    updateSettings,
  } = useAppData();
  const { language, isRtl, t } = useI18n();

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const currentNav = NAVIGATION_ITEMS.find((item) => item.route === activeRoute);
  const currentTitle = currentNav ? (language === 'ar' ? currentNav.labelAr : currentNav.labelEn) : '';

  const toggleLanguage = () => {
    try {
      updateSettings({ language: language === 'ar' ? 'en' : 'ar' });
    } catch {
      // Persistence status banner surfaces save failure/conflict automatically
    }
  };

  const handleQuickRawExport = () => {
    const rawSnapshot = exportRawRecoveryData();
    triggerTextDownload(
      JSON.stringify(rawSnapshot, null, 2),
      `foodtrace-raw-recovery-${getTodayDateOnly()}.json`,
      'application/json;charset=utf-8'
    );
  };

  const handleSelectRoute = (route: PageRoute) => {
    onNavigate(route);
    setMobileOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col lg:flex-row">
      {/* Mobile overlay backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Navigation (Desktop persistent, Mobile accessible drawer) */}
      <aside
        aria-label={t('القائمة الرئيسية', 'Primary Navigation')}
        className={`no-print fixed inset-y-0 z-50 w-64 shrink-0 border-slate-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 ${
          isRtl ? 'right-0 border-l' : 'left-0 border-r'
        } ${
          mobileOpen
            ? 'translate-x-0'
            : isRtl
              ? 'translate-x-full lg:translate-x-0'
              : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="flex h-full flex-col">
          {/* Brand Header */}
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <button
              type="button"
              onClick={() => handleSelectRoute('home')}
              className="flex items-center gap-2.5 text-start focus-visible:rounded-md"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#064E3B] text-white">
                <BarChart3 className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="text-base font-bold tracking-tight text-[#0F172A] whitespace-nowrap">
                FoodTrace AI
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
              aria-label={t('إغلاق القائمة', 'Close Menu')}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {/* Navigation Items */}
          <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
            {NAVIGATION_ITEMS.map((item) => {
              const Icon = ROUTE_ICONS[item.route];
              const isActive = item.route === activeRoute;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => handleSelectRoute(item.route)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#ECFDF5] text-[#064E3B] font-semibold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-[#0F172A]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#059669]' : 'text-slate-400'}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{language === 'ar' ? item.labelAr : item.labelEn}</span>
                </button>
              );
            })}
          </nav>

          {/* Footer Meta */}
          <div className="border-t border-slate-200 px-4 py-3 text-xs text-slate-500">
            <p className="font-medium text-slate-700 truncate">{db.settings.organizationName}</p>
            <p className="mt-1">{t('جودة موثوقة · تتبع ذكي', 'Trusted Quality · Smart Traceability')}</p>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Workspace Header */}
        <header className="no-print sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-sm sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-100 lg:hidden"
              aria-label={t('فتح القائمة', 'Open Navigation Menu')}
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline">FoodTrace AI</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">/</span>
              <h1 className="text-base font-semibold text-[#0F172A] truncate">{currentTitle}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={toggleLanguage}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              aria-label={t('تغيير اللغة إلى الإنجليزية', 'Switch language to Arabic')}
            >
              <Globe className="h-3.5 w-3.5 text-[#059669]" aria-hidden="true" />
              <span>{language === 'ar' ? 'English' : 'العربية'}</span>
            </button>
          </div>
        </header>

        {/* Demo Data Banner (Explicitly required by prompt Section 7) */}
        {hasDemoRecords && (
          <div
            role="status"
            className="no-print border-b border-amber-200 bg-amber-50/80 px-4 py-2 text-xs text-amber-900 sm:px-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <span className="font-semibold">بيانات تجريبية — Demo Data</span>
                <span className="text-amber-800">
                  {t(
                    'تعرض المنصة حاليًا سجلات توضيحية للقطاع الغذائي الفلسطيني ويمكنك إزالتها أو استبدالها بسجلات مصنعك من الإعدادات.',
                    'Sample Palestinian food-sector records are loaded. You can clear or replace them with your own factory data in Settings.'
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="font-medium text-amber-900 underline hover:text-amber-950 whitespace-nowrap"
              >
                {t('إدارة البيانات', 'Manage Data')}
              </button>
            </div>
          </div>
        )}

        {/* Corrupted Storage / Read-Only Recovery Mode Banner */}
        {(recovery.readOnlyRecoveryMode || recovery.recoveredFromCorruption) &&
          persistenceStatus.status !== 'reconciliation_required' && (
          <div
            role="alert"
            className="no-print border-b border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-950 sm:px-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
                <div>
                  <span className="font-semibold">
                    {recovery.storageAvailable
                      ? t('وضع القراءة فقط للاستعادة — Read-Only Recovery Mode: ', 'Read-Only Recovery Mode: ')
                      : t('التخزين المحلي غير متاح — Storage Unavailable: ', 'Storage Unavailable: ')}
                  </span>
                  <span>
                    {(language === 'ar' ? recovery.messageAr : recovery.messageEn) ??
                      recovery.message ??
                      t(
                        'تم الحفاظ على البيانات المخزنة دون كتابة فوقها. يرجى التصدير الخام أو تأكيد الاستعادة من الإعدادات.',
                        'Original stored data was preserved untouched. Export raw data or confirm recovery in Settings.'
                      )}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleQuickRawExport}
                  className="inline-flex items-center gap-1 font-semibold text-red-900 underline hover:text-red-950 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('تصدير خام (للاستعادة)', 'Export Raw Recovery')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="font-semibold text-red-900 underline hover:text-red-950 whitespace-nowrap"
                >
                  {t('أدوات الاستعادة', 'Recovery Tools')}
                </button>
                {!recovery.readOnlyRecoveryMode && (
                  <button
                    type="button"
                    onClick={dismissRecoveryNotice}
                    className="font-semibold underline whitespace-nowrap"
                  >
                    {t('إخفاء', 'Dismiss')}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Persistence Commit & Concurrency Status Bar */}
        {(persistenceStatus.status === 'external_conflict' ||
          persistenceStatus.status === 'reconciliation_required') && (
          <div
            role="alert"
            className={`no-print border-b px-4 py-2.5 text-xs sm:px-6 ${
              persistenceStatus.status === 'reconciliation_required'
                ? 'border-red-300 bg-red-50 text-red-950'
                : 'border-amber-300 bg-amber-50 text-amber-950'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle
                  className={`h-4 w-4 shrink-0 ${
                    persistenceStatus.status === 'reconciliation_required'
                      ? 'text-red-700'
                      : 'text-amber-700'
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {persistenceStatus.status === 'reconciliation_required' && (
                    <strong>
                      {t('يلزم التحقق والمطابقة بعد نتيجة حفظ غير مؤكدة:', 'Reconciliation Required:')}{' '}
                    </strong>
                  )}
                  {language === 'ar'
                    ? persistenceStatus.messageAr
                    : persistenceStatus.messageEn}
                </span>
              </div>
              <button
                type="button"
                onClick={reloadFromStorage}
                className={`inline-flex items-center gap-1.5 rounded-md border bg-white px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                  persistenceStatus.status === 'reconciliation_required'
                    ? 'border-red-400 text-red-950 hover:bg-red-100'
                    : 'border-amber-400 text-amber-950 hover:bg-amber-100'
                }`}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {persistenceStatus.status === 'reconciliation_required'
                    ? t('إعادة التحميل والمراجعة', 'Reload & Reconcile')
                    : t('إعادة تحميل أحدث نسخة', 'Reload Latest Data')}
                </span>
              </button>
            </div>
          </div>
        )}

        {persistenceStatus.status === 'error' && (
          <div
            role="alert"
            className="no-print border-b border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900 sm:px-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                <span>
                  <strong>{t('فشل الحفظ المحلي:', 'Local Save Failed:')} </strong>
                  {language === 'ar'
                    ? persistenceStatus.messageAr
                    : persistenceStatus.messageEn}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {persistenceStatus.canRetry && (
                  <button
                    type="button"
                    onClick={retryLastFailedCommit}
                    className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-semibold text-red-900 hover:bg-red-100 whitespace-nowrap"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>{t('إعادة المحاولة', 'Retry Save')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearPersistenceStatus}
                  className="font-semibold underline whitespace-nowrap"
                >
                  {t('إغلاق', 'Dismiss')}
                </button>
              </div>
            </div>
          </div>
        )}

        {persistenceStatus.status === 'saved' && (
          <div
            role="status"
            className="no-print border-b border-emerald-200 bg-emerald-50/70 px-4 py-1.5 text-[11px] text-emerald-900 sm:px-6"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#059669]" aria-hidden="true" />
                <span>
                  {language === 'ar'
                    ? persistenceStatus.messageAr
                    : persistenceStatus.messageEn}
                </span>
              </div>
              <button
                type="button"
                onClick={clearPersistenceStatus}
                className="text-emerald-800 hover:underline whitespace-nowrap"
              >
                {t('إخفاء', 'Hide')}
              </button>
            </div>
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-7xl">{children}</div>
        </main>
      </div>
    </div>
  );
};
