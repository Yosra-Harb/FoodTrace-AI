import React, { useMemo, useState } from 'react';
import { AlertCircle, Calculator, Download, Plus, Trash2 } from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { WEIGHT_UNIT_LABELS } from '../../config/constants';
import {
  calculateRecipeNutrition,
  calculateSingleProductNutrition,
  formatNutrientDisplay,
} from '../../domain/nutritionEngine';
import { useI18n } from '../../i18n/I18nContext';
import type { NutrientBreakdown, NutritionCalculationItemInput, WeightUnit } from '../../types';
import { getTodayDateOnly } from '../../utils/date';
import { buildCsvDocument, triggerTextDownload } from '../../utils/security';

interface RecipeRow {
  id: string;
  productId: string;
  quantity: string;
  unit: WeightUnit;
}

const NUTRIENT_LABELS: Array<{ key: keyof NutrientBreakdown; labelAr: string; labelEn: string; unit: string }> = [
  { key: 'energyKcal', labelAr: 'الطاقة (kcal)', labelEn: 'Energy (kcal)', unit: 'kcal' },
  { key: 'energyKj', labelAr: 'الطاقة (kJ)', labelEn: 'Energy (kJ)', unit: 'kJ' },
  { key: 'proteinG', labelAr: 'البروتين', labelEn: 'Protein', unit: 'g' },
  { key: 'carbohydratesG', labelAr: 'الكربوهيدرات', labelEn: 'Carbohydrates', unit: 'g' },
  { key: 'totalFatG', labelAr: 'الدهون الكلية', labelEn: 'Total Fat', unit: 'g' },
  { key: 'saturatedFatG', labelAr: 'الدهون المشبعة', labelEn: 'Saturated Fat', unit: 'g' },
  { key: 'sugarG', labelAr: 'السكريات', labelEn: 'Sugars', unit: 'g' },
  { key: 'dietaryFiberG', labelAr: 'الألياف الغذائية', labelEn: 'Dietary Fiber', unit: 'g' },
  { key: 'sodiumMg', labelAr: 'الصوديوم', labelEn: 'Sodium', unit: 'mg' },
];

export const NutritionCalculatorPage: React.FC = () => {
  const { db } = useAppData();
  const { language, t } = useI18n();

  const [mode, setMode] = useState<'single' | 'recipe'>('single');

  // Single product state
  const [singleProductId, setSingleProductId] = useState<string>(db.products[0]?.id ?? '');
  const [singleQty, setSingleQty] = useState<string>('100');
  const [singleUnit, setSingleUnit] = useState<WeightUnit>(
    db.products[0]?.nutrition.basis === '100ml' ? 'ml' : 'g'
  );

  // Multi-ingredient recipe state
  const [servingsCount, setServingsCount] = useState<string>('4');
  const [recipeRows, setRecipeRows] = useState<RecipeRow[]>(() =>
    db.products.slice(0, 2).map((p, idx) => ({
      id: `ROW-${idx}`,
      productId: p.id,
      quantity: '100',
      unit: p.nutrition.basis === '100ml' ? 'ml' : 'g',
    }))
  );

  const productMap = useMemo(() => new Map(db.products.map((p) => [p.id, p])), [db.products]);
  const activeSingleProductId = productMap.has(singleProductId)
    ? singleProductId
    : db.products[0]?.id ?? '';

  const calculationResult = useMemo(() => {
    if (db.products.length === 0) {
      return null;
    }
    if (mode === 'single') {
      const product = productMap.get(activeSingleProductId) ?? db.products[0];
      if (!product) return null;
      return calculateSingleProductNutrition({
        id: 'single',
        product,
        quantity: Number(singleQty),
        unit: singleUnit,
      });
    }

    const inputs: NutritionCalculationItemInput[] = [];
    for (const row of recipeRows) {
      const prod = productMap.get(row.productId) ?? db.products[0];
      if (!prod) continue;
      inputs.push({
        id: row.id,
        product: prod,
        quantity: Number(row.quantity),
        unit: row.unit,
      });
    }
    return calculateRecipeNutrition(inputs, Number(servingsCount));
  }, [db.products, mode, productMap, activeSingleProductId, singleQty, singleUnit, recipeRows, servingsCount]);

  const handleAddRecipeRow = () => {
    const fallbackProd = db.products[0];
    if (!fallbackProd) return;
    setRecipeRows((prev) => [
      ...prev,
      {
        id: `ROW-${Date.now()}`,
        productId: fallbackProd.id,
        quantity: '100',
        unit: fallbackProd.nutrition.basis === '100ml' ? 'ml' : 'g',
      },
    ]);
  };

  const handleExportCsv = () => {
    if (!calculationResult || !calculationResult.ok) return;
    const headers = ['Nutrient', 'Unit', 'Total Recipe/Serving', 'Per Serving'];
    const rows = NUTRIENT_LABELS.map((n) => [
      language === 'ar' ? n.labelAr : n.labelEn,
      n.unit,
      formatNutrientDisplay(calculationResult.total[n.key], 2, 'N/A'),
      formatNutrientDisplay(calculationResult.perServing[n.key], 2, 'N/A'),
    ]);
    triggerTextDownload(
      buildCsvDocument(headers, rows),
      `foodtrace-nutrition-calc-${getTodayDateOnly()}.csv`,
      'text/csv;charset=utf-8'
    );
  };

  if (db.products.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <Calculator className="mx-auto h-10 w-10 text-slate-400" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium text-slate-700">
          {t('لا توجد منتجات مسجلة لإجراء الحسابات الغذائية.', 'No products registered for nutrition calculation.')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Mode Switch */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('الحاسبة الغذائية الدقيقة', 'Precision Nutrition Calculator')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'تحويل الطاقة بمعامل 1 kcal = 4.184 kJ · حفظ القيم المجهولة دون استبدالها بالصفر · التحويل بين الكتلة والحجم يتطلب كثافة موثقة.',
                'Energy conversion 1 kcal = 4.184 kJ · Unknown nutrients remain null · Mass/volume conversion requires verified density.'
              )}
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setMode('single')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'single' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-slate-600 hover:text-[#0F172A]'
              }`}
            >
              {t('حساب منتج واحد', 'Single Product')}
            </button>
            <button
              type="button"
              onClick={() => setMode('recipe')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'recipe' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-slate-600 hover:text-[#0F172A]'
              }`}
            >
              {t('وصفة متعددة المكونات', 'Multi-Ingredient Recipe')}
            </button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Inputs Panel */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5 space-y-4">
          {mode === 'single' ? (
            <>
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {t('بيانات الحصة والمنتج', 'Product & Serving Input')}
              </h3>
              <div>
                <label htmlFor="calc-prod" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('اختر المنتج الغذائي', 'Select Food Product')}
                </label>
                <select
                  id="calc-prod"
                  value={activeSingleProductId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSingleProductId(nextId);
                    const p = productMap.get(nextId);
                    if (p) {
                      setSingleUnit(p.nutrition.basis === '100ml' ? 'ml' : 'g');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  {db.products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {language === 'ar' ? p.nameAr : p.nameEn} ({p.nutrition.basis})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="calc-qty" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('كمية الحصة', 'Serving Quantity')}
                  </label>
                  <input
                    id="calc-qty"
                    type="number"
                    step="any"
                    value={singleQty}
                    onChange={(e) => setSingleQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
                  />
                </div>
                <div>
                  <label htmlFor="calc-unit" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('وحدة القياس', 'Measurement Unit')}
                  </label>
                  <select
                    id="calc-unit"
                    value={singleUnit}
                    onChange={(e) => setSingleUnit(e.target.value as WeightUnit)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    {(Object.keys(WEIGHT_UNIT_LABELS) as WeightUnit[]).map((u) => (
                      <option key={u} value={u}>
                        {WEIGHT_UNIT_LABELS[u][language]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#0F172A]">
                  {t('مكونات الوصفة', 'Recipe Ingredients')}
                </h3>
                <button
                  type="button"
                  onClick={handleAddRecipeRow}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('إضافة مكون', 'Add Ingredient')}</span>
                </button>
              </div>

              <div className="space-y-3">
                {recipeRows.map((row, idx) => (
                  <div
                    key={row.id}
                    className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-500">
                        {t(`مكون #${idx + 1}`, `Ingredient #${idx + 1}`)}
                      </span>
                      {recipeRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setRecipeRows((prev) => prev.filter((r) => r.id !== row.id))
                          }
                          aria-label={t('إزالة المكون', 'Remove ingredient')}
                          className="text-slate-400 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <select
                      aria-label={t('اختيار المنتج', 'Select product')}
                      value={productMap.has(row.productId) ? row.productId : db.products[0]?.id ?? ''}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        const p = productMap.get(nextId);
                        setRecipeRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id
                              ? {
                                  ...r,
                                  productId: nextId,
                                  unit: p?.nutrition.basis === '100ml' ? 'ml' : 'g',
                                }
                              : r
                          )
                        );
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      {db.products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {language === 'ar' ? p.nameAr : p.nameEn}
                        </option>
                      ))}
                    </select>

                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="any"
                        aria-label={t('الكمية', 'Quantity')}
                        value={row.quantity}
                        onChange={(e) =>
                          setRecipeRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, quantity: e.target.value } : r))
                          )
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono-num"
                      />
                      <select
                        aria-label={t('الوحدة', 'Unit')}
                        value={row.unit}
                        onChange={(e) =>
                          setRecipeRows((prev) =>
                            prev.map((r) =>
                              r.id === row.id ? { ...r, unit: e.target.value as WeightUnit } : r
                            )
                          )
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        {(Object.keys(WEIGHT_UNIT_LABELS) as WeightUnit[]).map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <label htmlFor="calc-servings" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('عدد الحصص الناتجة', 'Number of Servings')}
                </label>
                <input
                  id="calc-servings"
                  type="number"
                  min="1"
                  step="1"
                  value={servingsCount}
                  onChange={(e) => setServingsCount(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
                />
              </div>
            </>
          )}
        </section>

        {/* Results Panel */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {t('نتائج التحليل الغذائي المحسوبة', 'Calculated Nutritional Breakdown')}
            </h3>
            {calculationResult?.ok && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('تصدير النتائج CSV', 'Export Results CSV')}</span>
              </button>
            )}
          </div>

          {!calculationResult ? null : !calculationResult.ok ? (
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-900">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {language === 'ar'
                  ? calculationResult.errorMessageAr
                  : calculationResult.errorMessageEn}
              </span>
            </div>
          ) : (
            <>
              {calculationResult.hasEstimatedOrPartialData && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                  <span>
                    {t(
                      'توجد حقول غذائية غير متوفرة في بيانات المصدر أو تم اشتقاق kJ من kcal. القيم المفقودة تبقى "غير متوفر" ولا تُستبدل بالصفر.',
                      'Some nutrient fields are unavailable in source records (or kJ was derived from kcal). Unknown values stay marked unavailable and are never coerced to zero.'
                    )}
                  </span>
                </div>
              )}

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="border-b border-slate-200 bg-[#F8FAFC] text-slate-600">
                    <tr>
                      <th className="p-3 text-start font-semibold">{t('العنصر الغذائي', 'Nutrient')}</th>
                      <th className="p-3 text-end font-semibold">
                        {mode === 'single' ? t('للكمية المحددة', 'For Serving') : t('إجمالي الوصفة', 'Total Recipe')}
                      </th>
                      {mode === 'recipe' && (
                        <th className="p-3 text-end font-semibold">
                          {t(`لكل حصة (÷ ${calculationResult.servingsCount})`, `Per Serving (÷ ${calculationResult.servingsCount})`)}
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {NUTRIENT_LABELS.map((item) => {
                      const totalVal = calculationResult.total[item.key];
                      const perVal = calculationResult.perServing[item.key];
                      const missingText = t('غير متوفر', 'Unavailable');
                      return (
                        <tr key={item.key}>
                          <td className="p-3 font-medium text-[#0F172A]">
                            {language === 'ar' ? item.labelAr : item.labelEn}
                          </td>
                          <td className="p-3 text-end font-mono-num tabular-nums font-semibold text-[#064E3B]">
                            {totalVal !== null
                              ? `${formatNutrientDisplay(totalVal, 1, missingText)} ${item.unit}`
                              : missingText}
                          </td>
                          {mode === 'recipe' && (
                            <td className="p-3 text-end font-mono-num tabular-nums text-slate-700">
                              {perVal !== null
                                ? `${formatNutrientDisplay(perVal, 1, missingText)} ${item.unit}`
                                : missingText}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-3 text-[11px] leading-relaxed text-slate-600 space-y-1">
                <p>
                  <span className="font-semibold text-slate-700">{t('مصادر البيانات:', 'Data Sources:')} </span>
                  {calculationResult.dataSources.join(' · ')}
                </p>
                <p>
                  {t(
                    'تنويه تنظيمي: لا تنتج هذه الحاسبة بطاقة غذائية ملزمة قانونيًا دون تحليل مخبري معتمد ومراجعة فنية متخصصة.',
                    'Compliance Note: This calculator does not produce a legally compliant nutrition label without verified laboratory data and professional review.'
                  )}
                </p>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
