import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  ClipboardList,
  Clock,
  FileWarning,
  Package,
  QrCode,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAppData } from '../app/AppDataContext';
import { CATEGORY_LABELS } from '../config/constants';
import { computeDashboardMetrics, type DashboardFilter } from '../domain/dashboardMetrics';
import { useI18n } from '../i18n/I18nContext';
import type { PageRoute, ProductCategory } from '../types';

interface DashboardPageProps {
  onNavigate: (route: PageRoute) => void;
}

const CHART_COLORS = ['#064E3B', '#059669', '#D4A853', '#0F172A', '#64748B', '#D97706', '#DC2626'];

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate }) => {
  const { db } = useAppData();
  const { language, t } = useI18n();

  const [filter, setFilter] = useState<DashboardFilter>({
    category: 'all',
    dateFrom: '',
    dateTo: '',
  });

  const metrics = useMemo(
    () =>
      computeDashboardMetrics(
        db.products,
        db.batches,
        db.inspections,
        db.settings.expiryWarningDays,
        filter,
        language,
        undefined,
        db.standards
      ),
    [db.products, db.batches, db.inspections, db.standards, db.settings.expiryWarningDays, filter, language]
  );

  const isEmpty = db.products.length === 0 && db.batches.length === 0;

  const kpiCards = [
    {
      label: t('إجمالي المنتجات المسجلة', 'Total Registered Products'),
      value: metrics.totalProducts,
      Icon: Package,
      tone: 'neutral' as const,
      route: 'products' as PageRoute,
    },
    {
      label: t('إجمالي دفعات الإنتاج', 'Total Production Batches'),
      value: metrics.totalBatches,
      Icon: QrCode,
      tone: 'neutral' as const,
      route: 'batches' as PageRoute,
    },
    {
      label: t('الدفعات النشطة (ضمن الصلاحية)', 'Active Batches'),
      value: metrics.activeBatches,
      Icon: BarChart3,
      tone: 'success' as const,
      route: 'batches' as PageRoute,
    },
    {
      label: t('دفعات تقترب من الانتهاء', 'Batches Approaching Expiry'),
      value: metrics.expiringSoonBatches,
      Icon: Clock,
      tone: metrics.expiringSoonBatches > 0 ? ('warning' as const) : ('neutral' as const),
      route: 'storage' as PageRoute,
    },
    {
      label: t('دفعات منتهية الصلاحية المسجلة', 'Expired Batches'),
      value: metrics.expiredBatches,
      Icon: AlertTriangle,
      tone: metrics.expiredBatches > 0 ? ('danger' as const) : ('neutral' as const),
      route: 'storage' as PageRoute,
    },
    {
      label: t('مراجعات جودة معلقة', 'Pending Quality Reviews'),
      value: metrics.pendingQualityReviews,
      Icon: ClipboardList,
      tone: metrics.pendingQualityReviews > 0 ? ('warning' as const) : ('neutral' as const),
      route: 'quality' as PageRoute,
    },
    {
      label: t('ملاحظات جودة مسجلة', 'Recorded Quality Issues'),
      value: metrics.recordedQualityIssues,
      Icon: ShieldAlert,
      tone: metrics.recordedQualityIssues > 0 ? ('danger' as const) : ('neutral' as const),
      route: 'quality' as PageRoute,
    },
    {
      label: t('منتجات تنقصها بيانات تغذية', 'Missing Nutrition Profiles'),
      value: metrics.productsWithMissingNutrition,
      Icon: FileWarning,
      tone: metrics.productsWithMissingNutrition > 0 ? ('warning' as const) : ('neutral' as const),
      route: 'products' as PageRoute,
    },
  ];

  const toneBorderClass = {
    neutral: 'border-slate-200',
    success: 'border-emerald-200',
    warning: 'border-amber-200',
    danger: 'border-red-200',
  };

  const toneValueClass = {
    neutral: 'text-[#0F172A]',
    success: 'text-[#064E3B]',
    warning: 'text-amber-700',
    danger: 'text-red-700',
  };

  return (
    <div className="space-y-6">
      {/* Header & Filter Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('مؤشرات التشغيل والجودة الفعلية', 'Live Operational & Quality Indicators')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'تُحسب جميع الأرقام والرسوم البيانية مباشرة من السجلات المخزنة دون أي قيم عشوائية.',
                'All metrics and charts are computed deterministically from stored records.'
              )}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 lg:w-auto">
            <div>
              <label htmlFor="dash-category" className="block text-xs font-medium text-slate-600 mb-1">
                {t('التصنيف الغذائي', 'Product Category')}
              </label>
              <select
                id="dash-category"
                value={filter.category}
                onChange={(e) =>
                  setFilter((prev) => ({
                    ...prev,
                    category: e.target.value as ProductCategory | 'all',
                  }))
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0F172A]"
              >
                <option value="all">{t('جميع التصنيفات', 'All Categories')}</option>
                {(Object.keys(CATEGORY_LABELS) as ProductCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat][language]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="dash-from" className="block text-xs font-medium text-slate-600 mb-1">
                {t('من تاريخ إنتاج', 'From Production Date')}
              </label>
              <input
                id="dash-from"
                type="date"
                value={filter.dateFrom}
                onChange={(e) => setFilter((prev) => ({ ...prev, dateFrom: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0F172A]"
              />
            </div>

            <div>
              <label htmlFor="dash-to" className="block text-xs font-medium text-slate-600 mb-1">
                {t('إلى تاريخ إنتاج', 'To Production Date')}
              </label>
              <input
                id="dash-to"
                type="date"
                value={filter.dateTo}
                onChange={(e) => setFilter((prev) => ({ ...prev, dateTo: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0F172A]"
              />
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={() => setFilter({ category: 'all', dateFrom: '', dateTo: '' })}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('إعادة ضبط', 'Reset')}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Empty State */}
      {isEmpty ? (
        <section className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <Package className="mx-auto h-10 w-10 text-slate-400" aria-hidden="true" />
          <h3 className="mt-3 text-base font-semibold text-[#0F172A]">
            {t('لا توجد سجلات منتجات أو دفعات حتى الآن', 'No Product or Batch Records Yet')}
          </h3>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            {t(
              'ابدأ بإضافة أول منتج غذائي أو تحميل البيانات التجريبية التوضيحية من صفحة الإعدادات.',
              'Add your first food product or load demonstration records from Settings.'
            )}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('products')}
              className="rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669]"
            >
              {t('إضافة منتج غذائي', 'Add Food Product')}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {t('إعدادات البيانات', 'Data Settings')}
            </button>
          </div>
        </section>
      ) : (
        <>
          {(metrics.unsupportedPassedBatches > 0 ||
            metrics.conflictingQualityBatches > 0 ||
            metrics.blockedOrConflictingInspections > 0) && (
            <section
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
                    {t(
                      `تنبيه اتساق الجودة: توجد ${metrics.conflictingQualityBatches} دفعة/دفعات تتطلب مراجعة أدلة أو تعارضات (منها ${metrics.unsupportedPassedBatches} باعتماد غير مدعوم)، و${metrics.blockedOrConflictingInspections} سجل/سجلات فحص متعارضة.`,
                      `Quality Integrity Notice: ${metrics.conflictingQualityBatches} batch(es) require evidence/conflict review (${metrics.unsupportedPassedBatches} unsupported "passed") and ${metrics.blockedOrConflictingInspections} inspection(s) have consistency conflicts.`
                    )}
                  </p>
                  <p className="mt-0.5 text-[11px] text-amber-900">
                    {t(
                      'لا تُحتسب السجلات المتعارضة أو غير المكتملة كفحوصات مطابقة، وتبقى السجلات المخزنة محفوظة للمراجعة.',
                      'Conflicting or incomplete approvals are excluded from valid passing metrics while stored records remain preserved for review.'
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('quality')}
                className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                {t('مراجعة الجودة', 'Review Quality')}
              </button>
            </section>
          )}

          {(metrics.archivedProductsCount > 0 ||
            metrics.archivedBatchesCount > 0 ||
            metrics.voidedInspectionsCount > 0) && (
            <section className="rounded-xl border border-slate-200 bg-[#F8FAFC] px-4 py-3 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <span>
                {t(
                  `السجلات المؤرشفة / المبطلة (محفوظة في الأرشيف التاريخي ومستبعدة من المؤشرات النشطة): منتجات ${metrics.archivedProductsCount} · دفعات ${metrics.archivedBatchesCount} · فحوصات ${metrics.voidedInspectionsCount}`,
                  `Historical Archived / Voided Records (preserved in history, excluded from active KPIs): Products ${metrics.archivedProductsCount} · Batches ${metrics.archivedBatchesCount} · Inspections ${metrics.voidedInspectionsCount}`
                )}
              </span>
            </section>
          )}

          {/* 8 KPI Cards */}
          <section aria-label={t('المؤشرات الرئيسية', 'Key Indicators')}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {kpiCards.map((kpi, index) => {
                const Icon = kpi.Icon;
                return (
                  <button
                    key={index}
                    type="button"
                    onClick={() => onNavigate(kpi.route)}
                    className={`flex flex-col justify-between rounded-xl border bg-white p-5 text-start transition-colors hover:border-[#059669] ${toneBorderClass[kpi.tone]}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-600">{kpi.label}</span>
                      <Icon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    </div>
                    <p
                      className={`mt-3 font-mono-num text-2xl font-bold tabular-nums ${toneValueClass[kpi.tone]}`}
                    >
                      {kpi.value}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Charts Grid */}
          <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Chart 1: Products by Category */}
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('المنتجات حسب التصنيف الغذائي', 'Products by Category')}
              </h3>
              {metrics.productsByCategory.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500">
                  {t('لا توجد منتجات مطابقة للتصفية الحالية.', 'No products match the selected filter.')}
                </p>
              ) : (
                <div className="mt-4 h-64 w-full" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.productsByCategory}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Bar dataKey="count" name={t('العدد', 'Count')} fill="#064E3B" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 2: Batch Production Trends */}
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('اتجاه دفعات الإنتاج حسب الشهر', 'Batch Production Trends by Month')}
              </h3>
              {metrics.batchTrendsByMonth.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500">
                  {t('لا توجد دفعات مطابقة للتصفية الحالية.', 'No batches match the selected filter.')}
                </p>
              ) : (
                <div className="mt-4 h-64 w-full" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.batchTrendsByMonth}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Bar dataKey="count" name={t('عدد الدفعات', 'Batches')} fill="#059669" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 3: Expiry Status Distribution */}
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('توزيع حالة الصلاحية للدفعات', 'Batch Expiry Status Distribution')}
              </h3>
              {metrics.expiryDistribution.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500">
                  {t('لا توجد دفعات لعرض التوزيع.', 'No batches available for expiry breakdown.')}
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 items-center gap-4 sm:grid-cols-2">
                  <div className="h-56 w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={metrics.expiryDistribution}
                          dataKey="count"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={45}
                          outerRadius={78}
                          paddingAngle={2}
                        >
                          {metrics.expiryDistribution.map((entry, idx) => {
                            const color =
                              entry.status === 'expired'
                                ? '#DC2626'
                                : entry.status === 'expiring_soon'
                                  ? '#D97706'
                                  : entry.status === 'valid'
                                    ? '#059669'
                                    : '#64748B';
                            return <Cell key={idx} fill={color} />;
                          })}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <ul className="space-y-2 text-xs">
                    {metrics.expiryDistribution.map((item) => (
                      <li key={item.status} className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                        <span className="text-slate-700">{item.name}</span>
                        <span className="font-mono-num font-semibold text-[#0F172A] tabular-nums">
                          {item.count}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Chart 4: Recorded Quality Inspection Results */}
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('توزيع فحوصات الجودة المتسقة والمعلقة', 'Consistent & Pending Quality Inspection Results')}
              </h3>
              <p className="mt-1 text-[11px] text-slate-500">
                {t(
                  'سجلات مسجلة ومفحوصة للاتساق المنطقي فقط؛ لا تمثل شهادة سلامة غذائية أو موافقة تداول.',
                  'Consistency-checked records only; does not represent food safety certification or commercial release.'
                )}
              </p>
              {metrics.qualityInspectionDistribution.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500">
                  {t('لم يتم تسجيل فحوصات جودة مطابقة.', 'No matching quality inspection records.')}
                </p>
              ) : (
                <div className="mt-4 h-56 w-full" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.qualityInspectionDistribution} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Bar dataKey="count" name={t('السجلات', 'Records')} radius={[0, 4, 4, 0]}>
                        {metrics.qualityInspectionDistribution.map((_, idx) => (
                          <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 5: Product Quantities by Batch */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('الكميات المنتجة حسب رقم الدفعة', 'Product Quantities by Batch')}
              </h3>
              {metrics.quantitiesByBatch.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500">
                  {t('لا توجد دفعات لعرض الكميات.', 'No batches available for quantity chart.')}
                </p>
              ) : (
                <div className="mt-4 h-64 w-full" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.quantitiesByBatch}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="batchNumber" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Bar dataKey="quantity" name={t('الكمية', 'Quantity')} fill="#D4A853" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
