import React, { useMemo, useState } from 'react';
import { Download, FileJson, Printer, Search } from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { CATEGORY_LABELS } from '../../config/constants';
import { buildReportData, type ReportType } from '../../domain/reportBuilder';
import { useI18n } from '../../i18n/I18nContext';
import type { ProductCategory } from '../../types';
import { getTodayDateOnly } from '../../utils/date';
import { buildCsvDocument, triggerTextDownload } from '../../utils/security';

export const ReportsPage: React.FC = () => {
  const { db } = useAppData();
  const { language, t } = useI18n();

  const [reportType, setReportType] = useState<ReportType>('inventory');
  const [categoryFilter, setCategoryFilter] = useState<ProductCategory | 'all'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');

  const reportData = useMemo(
    () =>
      buildReportData(db, {
        reportType,
        categoryFilter,
        dateFrom,
        dateTo,
        search,
        language,
      }),
    [db, reportType, categoryFilter, dateFrom, dateTo, search, language]
  );

  const reportTabs: Array<{ id: ReportType; ar: string; en: string }> = [
    { id: 'inventory', ar: 'جرد المنتجات', en: 'Product Inventory' },
    { id: 'batches', ar: 'دفعات الإنتاج', en: 'Production Batches' },
    { id: 'expiry', ar: 'مراقبة الصلاحية', en: 'Expiry Monitoring' },
    { id: 'quality', ar: 'فحوصات الجودة', en: 'Quality Inspections' },
    { id: 'nutrition', ar: 'القيم الغذائية', en: 'Nutritional Data' },
    { id: 'missing_docs', ar: 'النواقص والتوثيق', en: 'Missing Documentation' },
  ];

  const handleExportCsv = () => {
    triggerTextDownload(
      buildCsvDocument(reportData.headers, reportData.rows),
      `foodtrace-report-${reportType}-${getTodayDateOnly()}.csv`,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    const payload = {
      reportType,
      generatedAt: new Date().toISOString(),
      headers: reportData.headers,
      rows: reportData.rows,
    };
    triggerTextDownload(
      JSON.stringify(payload, null, 2),
      `foodtrace-report-${reportType}-${getTodayDateOnly()}.json`,
      'application/json;charset=utf-8'
    );
  };

  return (
    <div className="space-y-6">
      {/* Report Type & Exports */}
      <section className="no-print rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('التقارير والتحليلات الصناعية', 'Industrial Reports & Exports')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'تصدير CSV محمي من حقن صيغ الجداول، وتصدير JSON، وطباعة نظيفة بصيغة PDF.',
                'Formula-injection safe CSV export, JSON export, and clean print-to-PDF layout.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تصدير CSV', 'Export CSV')}</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تصدير JSON', 'Export JSON')}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669]"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('طباعة / حفظ PDF', 'Print / Save PDF')}</span>
            </button>
          </div>
        </div>

        {/* Report Selector Tabs */}
        <div className="flex flex-wrap gap-1.5 border-t border-slate-200 pt-4">
          {reportTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setReportType(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                reportType === tab.id
                  ? 'bg-[#064E3B] text-white'
                  : 'border border-slate-200 bg-[#F8FAFC] text-slate-700 hover:border-[#059669]'
              }`}
            >
              {language === 'ar' ? tab.ar : tab.en}
            </button>
          ))}
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 start-3 h-4 w-4 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('بحث في التقرير...', 'Search report...')}
              aria-label={t('بحث في التقرير', 'Search report')}
              className="w-full rounded-lg border border-slate-300 bg-white py-2 ps-9 pe-3 text-xs"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as ProductCategory | 'all')}
            aria-label={t('التصنيف', 'Category')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">{t('كل التصنيفات', 'All Categories')}</option>
            {(Object.keys(CATEGORY_LABELS) as ProductCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat][language]}
              </option>
            ))}
          </select>
          <input
            type="date"
            aria-label={t('من تاريخ', 'From date')}
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="date"
            aria-label={t('إلى تاريخ', 'To date')}
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
        </div>
      </section>

      {/* Printable Report Table */}
      <section className="print-container overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 bg-[#F8FAFC] px-5 py-3 flex items-center justify-between text-xs">
          <span className="font-semibold text-[#0F172A]">
            FoodTrace AI —{' '}
            {language === 'ar'
              ? reportTabs.find((x) => x.id === reportType)?.ar
              : reportTabs.find((x) => x.id === reportType)?.en}
          </span>
          <span className="font-mono-num text-slate-500">
            {t('السجلات:', 'Rows:')} {reportData.rows.length} · {getTodayDateOnly()}
          </span>
        </div>

        {reportData.rows.length === 0 ? (
          <p className="p-10 text-center text-sm text-slate-500">
            {t('لا توجد بيانات مطابقة لهذا التقرير.', 'No matching records for this report.')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b border-slate-200 bg-white text-slate-600">
                <tr>
                  {reportData.headers.map((h, i) => (
                    <th key={i} className="p-3 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {reportData.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50/70">
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="p-3 text-[#0F172A]">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
