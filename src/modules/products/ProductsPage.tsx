import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Download,
  Edit3,
  Eye,
  FileJson,
  History,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useAppData } from '../../app/AppDataContext';
import { ProductImage } from '../../components/ProductImage';
import { ReasonDialog } from '../../components/ReasonDialog';
import { StatusText } from '../../components/StatusText';
import {
  CATEGORY_LABELS,
  PRODUCT_STATUS_LABELS,
  RECORD_LIFECYCLE_LABELS,
  WEIGHT_UNIT_LABELS,
} from '../../config/constants';
import { getAuditEventsForEntity } from '../../domain/auditTrail';
import { formatNutrientDisplay, hasMissingNutritionFields } from '../../domain/nutritionEngine';
import { formatValidationError } from '../../domain/validation';
import { useI18n } from '../../i18n/I18nContext';
import type {
  Ingredient,
  NutritionBasis,
  Product,
  ProductCategory,
  ProductStatus,
  WeightUnit,
} from '../../types';
import { getTodayDateOnly } from '../../utils/date';
import { buildCsvDocument, sanitizeInputText, triggerTextDownload } from '../../utils/security';

const PRESET_PRODUCT_IMAGES = [
  { labelAr: 'صورة زيت الزيتون', labelEn: 'Olive Oil Photo', url: '/src/assets/images/product_olive_oil_1795872533560.jpg' },
  { labelAr: 'صورة الألبان واللبنة', labelEn: 'Dairy / Labneh Photo', url: '/src/assets/images/product_dairy_labneh_1795872534058.jpg' },
  { labelAr: 'صورة الطحينة والمعلبات', labelEn: 'Tahini / Canned Photo', url: '/src/assets/images/product_canned_tahini_1795872532922.jpg' },
  { labelAr: 'صورة الحبوب والزعتر', labelEn: 'Grains / Zaatar Photo', url: '/src/assets/images/product_zaatar_grains_1795872533961.jpg' },
];

interface ProductFormState {
  id: string;
  productCode: string;
  nameAr: string;
  nameEn: string;
  category: ProductCategory;
  manufacturer: string;
  countryOfOrigin: string;
  description: string;
  ingredientsText: string;
  allergensText: string;
  netWeight: string;
  netWeightUnit: WeightUnit;
  storageInstructions: string;
  basis: NutritionBasis;
  energyKcal: string;
  energyKj: string;
  proteinG: string;
  carbohydratesG: string;
  totalFatG: string;
  saturatedFatG: string;
  sugarG: string;
  dietaryFiberG: string;
  sodiumMg: string;
  verifiedDensityGPerMl: string;
  qualityReferenceId: string;
  dataSource: string;
  lastVerifiedDate: string;
  imageUrl: string;
  status: ProductStatus;
  correctionReason: string;
}

function productToFormState(p?: Product): ProductFormState {
  if (!p) {
    return {
      id: '',
      productCode: '',
      nameAr: '',
      nameEn: '',
      category: 'olive_oil',
      manufacturer: '',
      countryOfOrigin: 'فلسطين',
      description: '',
      ingredientsText: '',
      allergensText: '',
      netWeight: '500',
      netWeightUnit: 'g',
      storageInstructions: '',
      basis: '100g',
      energyKcal: '',
      energyKj: '',
      proteinG: '',
      carbohydratesG: '',
      totalFatG: '',
      saturatedFatG: '',
      sugarG: '',
      dietaryFiberG: '',
      sodiumMg: '',
      verifiedDensityGPerMl: '',
      qualityReferenceId: '',
      dataSource: '',
      lastVerifiedDate: getTodayDateOnly(),
      imageUrl: '',
      status: 'active',
      correctionReason: '',
    };
  }
  return {
    id: p.id,
    productCode: p.productCode ?? '',
    nameAr: p.nameAr,
    nameEn: p.nameEn,
    category: p.category,
    manufacturer: p.manufacturer,
    countryOfOrigin: p.countryOfOrigin,
    description: p.description,
    ingredientsText: p.ingredients.map((i) => i.nameAr).join('، '),
    allergensText: p.declaredAllergens.join('، '),
    netWeight: String(p.netWeight),
    netWeightUnit: p.netWeightUnit,
    storageInstructions: p.storageInstructions,
    basis: p.nutrition.basis,
    energyKcal: p.nutrition.energyKcal !== null ? String(p.nutrition.energyKcal) : '',
    energyKj: p.nutrition.energyKj !== null ? String(p.nutrition.energyKj) : '',
    proteinG: p.nutrition.proteinG !== null ? String(p.nutrition.proteinG) : '',
    carbohydratesG: p.nutrition.carbohydratesG !== null ? String(p.nutrition.carbohydratesG) : '',
    totalFatG: p.nutrition.totalFatG !== null ? String(p.nutrition.totalFatG) : '',
    saturatedFatG: p.nutrition.saturatedFatG !== null ? String(p.nutrition.saturatedFatG) : '',
    sugarG: p.nutrition.sugarG !== null ? String(p.nutrition.sugarG) : '',
    dietaryFiberG: p.nutrition.dietaryFiberG !== null ? String(p.nutrition.dietaryFiberG) : '',
    sodiumMg: p.nutrition.sodiumMg !== null ? String(p.nutrition.sodiumMg) : '',
    verifiedDensityGPerMl:
      p.nutrition.verifiedDensityGPerMl !== null && p.nutrition.verifiedDensityGPerMl !== undefined
        ? String(p.nutrition.verifiedDensityGPerMl)
        : '',
    qualityReferenceId: p.qualityReferenceId ?? '',
    dataSource: p.dataSource,
    lastVerifiedDate: p.lastVerifiedDate ?? '',
    imageUrl: p.imageUrl ?? '',
    status: p.status,
    correctionReason: '',
  };
}

function parseNullableNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return num;
}

export const ProductsPage: React.FC = () => {
  const { db, createProduct, updateProduct, archiveProduct, restoreProduct } = useAppData();
  const { language, t } = useI18n();

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ProductCategory | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<ProductStatus | 'all'>('all');
  const [sortBy, setSortBy] = useState<'updated' | 'name' | 'kcal'>('updated');

  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingOriginalId, setEditingOriginalId] = useState<string | null>(null);
  const [formState, setFormState] = useState<ProductFormState>(() => productToFormState());
  const [formError, setFormError] = useState<string | null>(null);
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    product: Product;
    mode: 'archive' | 'restore';
  } | null>(null);

  useEffect(() => {
    if (!formOpen && !selectedProduct) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (formOpen) setFormOpen(false);
        else if (selectedProduct) setSelectedProduct(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [formOpen, selectedProduct]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = db.products.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        (p.productCode?.toLowerCase().includes(q) ?? false) ||
        p.nameAr.toLowerCase().includes(q) ||
        p.nameEn.toLowerCase().includes(q) ||
        p.manufacturer.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'name') {
        return language === 'ar'
          ? a.nameAr.localeCompare(b.nameAr, 'ar')
          : a.nameEn.localeCompare(b.nameEn, 'en');
      }
      if (sortBy === 'kcal') {
        return (b.nutrition.energyKcal ?? -1) - (a.nutrition.energyKcal ?? -1);
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [db.products, search, categoryFilter, statusFilter, sortBy, language]);

  const openCreateModal = () => {
    setEditingOriginalId(null);
    setFormState(productToFormState());
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (product: Product) => {
    setEditingOriginalId(product.id);
    setFormState(productToFormState(product));
    setFormError(null);
    setFormOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    try {
      const now = new Date().toISOString();
      const existing = editingOriginalId
        ? db.products.find((p) => p.id === editingOriginalId)
        : undefined;

      const ingredients: Ingredient[] = formState.ingredientsText
        .split(/[،,]/)
        .map((s) => sanitizeInputText(s))
        .filter(Boolean)
        .map((name, idx) => {
          const matchedExisting = existing?.ingredients.find(
            (i) => i.nameAr === name || i.nameEn === name
          );
          return matchedExisting
            ? matchedExisting
            : {
                id: `ING-${Date.now()}-${idx}`,
                nameAr: name,
                nameEn: name,
              };
        });

      const declaredAllergens = formState.allergensText
        .split(/[،,]/)
        .map((s) => sanitizeInputText(s))
        .filter(Boolean);

      const trimmedCode = sanitizeInputText(formState.productCode);
      const payload: Product = {
        id: editingOriginalId ?? sanitizeInputText(formState.id),
        ...(trimmedCode ? { productCode: trimmedCode } : {}),
        nameAr: sanitizeInputText(formState.nameAr),
        nameEn: sanitizeInputText(formState.nameEn),
        category: formState.category,
        manufacturer: sanitizeInputText(formState.manufacturer),
        countryOfOrigin: sanitizeInputText(formState.countryOfOrigin),
        description: sanitizeInputText(formState.description),
        ingredients,
        declaredAllergens,
        netWeight: Number(formState.netWeight),
        netWeightUnit: formState.netWeightUnit,
        storageInstructions: sanitizeInputText(formState.storageInstructions),
        nutrition: {
          basis: formState.basis,
          energyKcal: parseNullableNumber(formState.energyKcal),
          energyKj: parseNullableNumber(formState.energyKj),
          proteinG: parseNullableNumber(formState.proteinG),
          carbohydratesG: parseNullableNumber(formState.carbohydratesG),
          totalFatG: parseNullableNumber(formState.totalFatG),
          saturatedFatG: parseNullableNumber(formState.saturatedFatG),
          sugarG: parseNullableNumber(formState.sugarG),
          dietaryFiberG: parseNullableNumber(formState.dietaryFiberG),
          sodiumMg: parseNullableNumber(formState.sodiumMg),
          verifiedDensityGPerMl: formState.verifiedDensityGPerMl.trim()
            ? Number(formState.verifiedDensityGPerMl)
            : null,
        },
        qualityReferenceId: formState.qualityReferenceId || null,
        dataSource: sanitizeInputText(formState.dataSource),
        lastVerifiedDate: formState.lastVerifiedDate.trim() || null,
        imageUrl: formState.imageUrl.trim() || null,
        status: formState.status,
        lifecycleState:
          formState.status === 'archived'
            ? 'archived'
            : existing?.lifecycleState === 'archived'
              ? 'archived'
              : 'active',
        isDemo: false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      if (editingOriginalId) {
        updateProduct(editingOriginalId, payload, {
          correctionReason: sanitizeInputText(formState.correctionReason),
        });
      } else {
        createProduct(payload);
      }
      setFormOpen(false);
    } catch (err) {
      setFormError(
        formatValidationError(
          err,
          language,
          'تعذر حفظ بيانات المنتج. تأكد من صحة الحقول.',
          'Unable to save product. Check input values.'
        )
      );
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Product ID',
      'Name (AR)',
      'Name (EN)',
      'Category',
      'Manufacturer',
      'Net Weight',
      'Unit',
      'Basis',
      'Energy (kcal)',
      'Protein (g)',
      'Carbs (g)',
      'Fat (g)',
      'Sodium (mg)',
      'Data Source',
      'Status',
    ];
    const rows = filteredProducts.map((p) => [
      p.id,
      p.nameAr,
      p.nameEn,
      CATEGORY_LABELS[p.category][language],
      p.manufacturer,
      p.netWeight,
      p.netWeightUnit,
      p.nutrition.basis,
      p.nutrition.energyKcal ?? '',
      p.nutrition.proteinG ?? '',
      p.nutrition.carbohydratesG ?? '',
      p.nutrition.totalFatG ?? '',
      p.nutrition.sodiumMg ?? '',
      p.dataSource,
      PRODUCT_STATUS_LABELS[p.status][language],
    ]);
    triggerTextDownload(buildCsvDocument(headers, rows), `foodtrace-products-${getTodayDateOnly()}.csv`, 'text/csv;charset=utf-8');
  };

  const handleExportJson = () => {
    triggerTextDownload(
      JSON.stringify(filteredProducts, null, 2),
      `foodtrace-products-${getTodayDateOnly()}.json`,
      'application/json;charset=utf-8'
    );
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0F172A]">
              {t('سجل المنتجات الغذائية', 'Food Products Registry')}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {t(
                'إدارة كاملة للمنتجات والمكونات والحساسية والقيم الغذائية دون افتراض قيم مفقودة.',
                'Complete product management preserving unknown nutrient states without fabrication.'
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
              <span>{t('تصدير CSV', 'Export CSV')}</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('تصدير JSON', 'Export JSON')}</span>
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669] whitespace-nowrap"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('إضافة منتج جديد', 'Add Product')}</span>
            </button>
          </div>
        </div>

        {/* Search & Filters */}
        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-200 pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-2.5 start-3 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('بحث بالاسم، المعرف، أو المصنع...', 'Search name, ID, or manufacturer...')}
              aria-label={t('بحث في المنتجات', 'Search products')}
              className="w-full rounded-lg border border-slate-300 bg-white py-2 ps-9 pe-3 text-xs text-[#0F172A]"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as ProductCategory | 'all')}
            aria-label={t('تصفية حسب التصنيف', 'Filter by category')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0F172A]"
          >
            <option value="all">{t('كل التصنيفات', 'All Categories')}</option>
            {(Object.keys(CATEGORY_LABELS) as ProductCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat][language]}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ProductStatus | 'all')}
            aria-label={t('تصفية حسب الحالة', 'Filter by status')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0F172A]"
          >
            <option value="all">{t('كل الحالات', 'All Statuses')}</option>
            {(Object.keys(PRODUCT_STATUS_LABELS) as ProductStatus[]).map((st) => (
              <option key={st} value={st}>
                {PRODUCT_STATUS_LABELS[st][language]}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'updated' | 'name' | 'kcal')}
            aria-label={t('ترتيب النتائج', 'Sort products')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-[#0F172A]"
          >
            <option value="updated">{t('الأحدث تحديثًا', 'Recently Updated')}</option>
            <option value="name">{t('الترتيب الأبجدي', 'Alphabetical Name')}</option>
            <option value="kcal">{t('الطاقة (الأعلى أولًا)', 'Highest Energy (kcal)')}</option>
          </select>
        </div>
      </section>

      {/* Product Cards Grid */}
      {filteredProducts.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-700">
            {t('لا توجد منتجات مطابقة لمعايير البحث.', 'No products match the current search or filter criteria.')}
          </p>
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filteredProducts.map((product) => {
            const missingNutrition = hasMissingNutritionFields(product.nutrition);
            const tone =
              product.status === 'active'
                ? 'success'
                : product.status === 'needs_review'
                  ? 'warning'
                  : 'neutral';

            return (
              <article
                key={product.id}
                className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white"
              >
                <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                  <ProductImage
                    src={product.imageUrl}
                    alt={language === 'ar' ? product.nameAr : product.nameEn}
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="flex flex-1 flex-col justify-between p-5">
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-mono-num font-medium text-[#064E3B]">
                        {product.id}
                        {product.productCode ? ` · ${product.productCode}` : ''}
                      </span>
                      <span>{CATEGORY_LABELS[product.category][language]}</span>
                    </div>

                    <h3 className="mt-2 text-base font-semibold text-[#0F172A]">
                      {language === 'ar' ? product.nameAr : product.nameEn}
                    </h3>

                    <p className="mt-1 text-xs text-slate-500">
                      {product.manufacturer} · {product.netWeight} {product.netWeightUnit}
                      {product.isDemo ? ` · ${t('بيانات تجريبية', 'Demo')}` : ''}
                    </p>

                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <StatusText tone={tone} label={PRODUCT_STATUS_LABELS[product.status][language]} />
                      {(product.lifecycleState === 'archived' || product.status === 'archived') && (
                        <StatusText tone="neutral" label={RECORD_LIFECYCLE_LABELS.archived[language]} />
                      )}
                      {missingNutrition && (
                        <StatusText
                          tone="warning"
                          label={t('قيم غذائية ناقصة', 'Incomplete Nutrition')}
                        />
                      )}
                    </div>

                    <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-xs">
                      <div>
                        <span className="block text-slate-400">{t('الطاقة', 'Energy')}</span>
                        <span className="font-mono-num font-semibold text-[#0F172A]">
                          {formatNutrientDisplay(product.nutrition.energyKcal, 0, '—')} kcal
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-400">{t('البروتين', 'Protein')}</span>
                        <span className="font-mono-num font-semibold text-[#0F172A]">
                          {formatNutrientDisplay(product.nutrition.proteinG, 1, '—')} g
                        </span>
                      </div>
                      <div>
                        <span className="block text-slate-400">{t('الدهون', 'Fat')}</span>
                        <span className="font-mono-num font-semibold text-[#0F172A]">
                          {formatNutrientDisplay(product.nutrition.totalFatG, 1, '—')} g
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => setSelectedProduct(product)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#064E3B] hover:text-[#059669]"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('التفاصيل', 'Details')}</span>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditModal(product)}
                        aria-label={t(`تعديل ${product.nameAr}`, `Edit ${product.nameEn}`)}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#0F172A]"
                      >
                        <Edit3 className="h-4 w-4" aria-hidden="true" />
                      </button>
                      {product.lifecycleState === 'archived' || product.status === 'archived' ? (
                        <button
                          type="button"
                          onClick={() => setLifecycleTarget({ product, mode: 'restore' })}
                          aria-label={t(`استعادة ${product.nameAr}`, `Restore ${product.nameEn}`)}
                          title={t('استعادة المنتج من الأرشيف', 'Restore from Archive')}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-[#064E3B]"
                        >
                          <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setLifecycleTarget({ product, mode: 'archive' })}
                          aria-label={t(`أرشفة ${product.nameAr}`, `Archive ${product.nameEn}`)}
                          title={t('أرشفة المنتج غير الإتلافية', 'Archive Product (Non-destructive)')}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-800"
                        >
                          <Archive className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Product Detail Modal */}
      {selectedProduct && (() => {
        const liveProduct = db.products.find((p) => p.id === selectedProduct.id) ?? selectedProduct;
        const productAuditEvents = getAuditEventsForEntity(db, 'product', liveProduct.id);
        return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-detail-title"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <p className="font-mono-num text-xs font-medium text-[#059669]">
                  {liveProduct.id}
                  {liveProduct.productCode ? ` · ${t('الرمز التجاري:', 'Code:')} ${liveProduct.productCode}` : ''}
                </p>
                <h3 id="product-detail-title" className="mt-1 text-lg font-bold text-[#0F172A]">
                  {language === 'ar' ? liveProduct.nameAr : liveProduct.nameEn}
                </h3>
                <p className="text-xs text-slate-500">
                  {liveProduct.manufacturer} · {liveProduct.countryOfOrigin}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedProduct(null)}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-sm">
              {(liveProduct.lifecycleState === 'archived' || liveProduct.status === 'archived') && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                  <strong>{RECORD_LIFECYCLE_LABELS.archived[language]}</strong>
                  {liveProduct.archiveReason ? ` — ${liveProduct.archiveReason}` : ''}
                </div>
              )}
              {liveProduct.description && (
                <p className="text-slate-700">{liveProduct.description}</p>
              )}

              <div className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 sm:grid-cols-2">
                <div>
                  <span className="text-xs font-medium text-slate-500">{t('المكونات', 'Ingredients')}</span>
                  <p className="mt-1 text-xs text-[#0F172A]">
                    {selectedProduct.ingredients.length > 0
                      ? selectedProduct.ingredients.map((i) => i.nameAr).join('، ')
                      : t('غير مسجل', 'Not recorded')}
                  </p>
                </div>
                <div>
                  <span className="text-xs font-medium text-slate-500">{t('مسببات الحساسية المصرح بها', 'Declared Allergens')}</span>
                  <p className="mt-1 text-xs text-[#0F172A]">
                    {selectedProduct.declaredAllergens.length > 0
                      ? selectedProduct.declaredAllergens.join('، ')
                      : t('لا يوجد تصريح مسجل', 'None declared')}
                  </p>
                </div>
                <div>
                  <span className="text-xs font-medium text-slate-500">{t('تعليمات التخزين', 'Storage Instructions')}</span>
                  <p className="mt-1 text-xs text-[#0F172A]">
                    {selectedProduct.storageInstructions || t('غير مسجلة', 'Not recorded')}
                  </p>
                </div>
                <div>
                  <span className="text-xs font-medium text-slate-500">{t('مصدر البيانات وآخر تحقق', 'Data Source & Last Verification')}</span>
                  <p className="mt-1 text-xs text-[#0F172A]">
                    {selectedProduct.dataSource} · {selectedProduct.lastVerifiedDate ?? t('غير محدد', 'Unverified')}
                  </p>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2">
                  {t(
                    `القيم الغذائية لكل ${selectedProduct.nutrition.basis === '100g' ? '100 غرام' : '100 مل'}`,
                    `Nutritional Values per ${selectedProduct.nutrition.basis}`
                  )}
                </h4>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-200">
                      <tr>
                        <td className="p-2.5 font-medium text-slate-600">{t('الطاقة (kcal / kJ)', 'Energy (kcal / kJ)')}</td>
                        <td className="p-2.5 font-mono-num text-end">
                          {formatNutrientDisplay(selectedProduct.nutrition.energyKcal, 1, t('غير متوفر', 'N/A'))} kcal /{' '}
                          {formatNutrientDisplay(selectedProduct.nutrition.energyKj, 1, t('غير متوفر', 'N/A'))} kJ
                        </td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-medium text-slate-600">{t('البروتين', 'Protein')}</td>
                        <td className="p-2.5 font-mono-num text-end">
                          {formatNutrientDisplay(selectedProduct.nutrition.proteinG, 1, t('غير متوفر', 'N/A'))} g
                        </td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-medium text-slate-600">{t('الكربوهيدرات / السكر', 'Carbs / Sugar')}</td>
                        <td className="p-2.5 font-mono-num text-end">
                          {formatNutrientDisplay(selectedProduct.nutrition.carbohydratesG, 1, t('غير متوفر', 'N/A'))} g /{' '}
                          {formatNutrientDisplay(selectedProduct.nutrition.sugarG, 1, t('غير متوفر', 'N/A'))} g
                        </td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-medium text-slate-600">{t('الدهون الكلية / المشبعة', 'Total Fat / Saturated')}</td>
                        <td className="p-2.5 font-mono-num text-end">
                          {formatNutrientDisplay(selectedProduct.nutrition.totalFatG, 1, t('غير متوفر', 'N/A'))} g /{' '}
                          {formatNutrientDisplay(selectedProduct.nutrition.saturatedFatG, 1, t('غير متوفر', 'N/A'))} g
                        </td>
                      </tr>
                      <tr>
                        <td className="p-2.5 font-medium text-slate-600">{t('الألياف / الصوديوم', 'Fiber / Sodium')}</td>
                        <td className="p-2.5 font-mono-num text-end">
                          {formatNutrientDisplay(selectedProduct.nutrition.dietaryFiberG, 1, t('غير متوفر', 'N/A'))} g /{' '}
                          {formatNutrientDisplay(selectedProduct.nutrition.sodiumMg, 1, t('غير متوفر', 'N/A'))} mg
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              {((liveProduct.correctionHistory?.length ?? 0) > 0 || productAuditEvents.length > 0) && (
                <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 space-y-2 text-xs">
                  <h4 className="font-semibold text-[#0F172A] flex items-center gap-1.5">
                    <History className="h-3.5 w-3.5 text-[#064E3B]" aria-hidden="true" />
                    <span>{t('سجل التصحيحات والتدقيق المحلي', 'Correction & Local Audit History')}</span>
                  </h4>
                  {(liveProduct.correctionHistory ?? []).map((corr) => (
                    <div key={corr.id} className="rounded border border-slate-200 bg-white p-2">
                      <div className="font-mono-num text-[11px] text-slate-500">
                        {corr.timestamp} · {corr.actorStatus}
                      </div>
                      <div className="font-medium text-[#0F172A]">{corr.reason}</div>
                    </div>
                  ))}
                  {productAuditEvents.slice(-5).reverse().map((evt) => (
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

      {/* Create / Edit Product Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-form-title"
        >
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <h3 id="product-form-title" className="text-lg font-bold text-[#0F172A]">
                {editingOriginalId
                  ? t('تعديل بيانات المنتج الغذائي', 'Edit Food Product')
                  : t('إضافة منتج غذائي جديد', 'Create Food Product')}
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

            <form onSubmit={handleSubmit} className="mt-4 space-y-5">
              {formError && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="p-id" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('معرف المنتج الفريد *', 'Unique Product ID *')}
                  </label>
                  <input
                    id="p-id"
                    required
                    disabled={Boolean(editingOriginalId)}
                    value={formState.id}
                    onChange={(e) => setFormState({ ...formState, id: e.target.value })}
                    placeholder="PRD-OLV-010"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num disabled:bg-slate-100 disabled:text-slate-500"
                  />
                  {editingOriginalId && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {t(
                        'المعرف الداخلي ثابت بعد الإنشاء لحماية التتبع التاريخي؛ استخدم رمز المنتج التجاري للتعديل.',
                        'Internal ID is immutable once created to protect traceability; edit productCode instead.'
                      )}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="p-code" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('رمز المنتج التجاري (قابل للتعديل)', 'Business Product Code (Editable)')}
                  </label>
                  <input
                    id="p-code"
                    value={formState.productCode}
                    onChange={(e) => setFormState({ ...formState, productCode: e.target.value })}
                    placeholder="SKU-OLV-500"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
                  />
                </div>

                <div>
                  <label htmlFor="p-cat" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('التصنيف *', 'Category *')}
                  </label>
                  <select
                    id="p-cat"
                    value={formState.category}
                    onChange={(e) => {
                      const nextCat = e.target.value as ProductCategory;
                      const linkedStd = db.standards.find((s) => s.id === formState.qualityReferenceId);
                      setFormState({
                        ...formState,
                        category: nextCat,
                        qualityReferenceId:
                          linkedStd && linkedStd.category !== nextCat
                            ? ''
                            : formState.qualityReferenceId,
                      });
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    {(Object.keys(CATEGORY_LABELS) as ProductCategory[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_LABELS[cat][language]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="p-name-ar" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('اسم المنتج (بالعربية) *', 'Product Name (Arabic) *')}
                  </label>
                  <input
                    id="p-name-ar"
                    required
                    value={formState.nameAr}
                    onChange={(e) => setFormState({ ...formState, nameAr: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="p-name-en" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('اسم المنتج (بالإنجليزية) *', 'Product Name (English) *')}
                  </label>
                  <input
                    id="p-name-en"
                    required
                    value={formState.nameEn}
                    onChange={(e) => setFormState({ ...formState, nameEn: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="p-manuf" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('الشركة المصنعة *', 'Manufacturer *')}
                  </label>
                  <input
                    id="p-manuf"
                    required
                    value={formState.manufacturer}
                    onChange={(e) => setFormState({ ...formState, manufacturer: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="p-origin" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('بلد المنشأ *', 'Country of Origin *')}
                  </label>
                  <input
                    id="p-origin"
                    required
                    value={formState.countryOfOrigin}
                    onChange={(e) => setFormState({ ...formState, countryOfOrigin: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="p-weight" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('الوزن/الحجم الصافي *', 'Net Weight/Volume *')}
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="p-weight"
                      type="number"
                      step="any"
                      min="0.01"
                      required
                      value={formState.netWeight}
                      onChange={(e) => setFormState({ ...formState, netWeight: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-num"
                    />
                    <select
                      aria-label={t('وحدة القياس', 'Unit')}
                      value={formState.netWeightUnit}
                      onChange={(e) => setFormState({ ...formState, netWeightUnit: e.target.value as WeightUnit })}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                    >
                      {(Object.keys(WEIGHT_UNIT_LABELS) as WeightUnit[]).map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="p-status" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('حالة السجل', 'Record Status')}
                  </label>
                  <select
                    id="p-status"
                    value={formState.status}
                    disabled={Boolean(editingOriginalId && formState.status === 'archived')}
                    onChange={(e) => setFormState({ ...formState, status: e.target.value as ProductStatus })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs disabled:bg-slate-100"
                  >
                    {(Object.keys(PRODUCT_STATUS_LABELS) as ProductStatus[])
                      .filter((st) => st !== 'archived' || formState.status === 'archived')
                      .map((st) => (
                        <option key={st} value={st}>
                          {PRODUCT_STATUS_LABELS[st][language]}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="p-desc" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('وصف المنتج', 'Product Description')}
                </label>
                <textarea
                  id="p-desc"
                  rows={2}
                  value={formState.description}
                  onChange={(e) => setFormState({ ...formState, description: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="p-ing" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('المكونات (مفصولة بفاصلة)', 'Ingredients (comma-separated)')}
                  </label>
                  <input
                    id="p-ing"
                    value={formState.ingredientsText}
                    onChange={(e) => setFormState({ ...formState, ingredientsText: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="p-allergy" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('مسببات الحساسية المصرح بها', 'Declared Allergens')}
                  </label>
                  <input
                    id="p-allergy"
                    value={formState.allergensText}
                    onChange={(e) => setFormState({ ...formState, allergensText: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="p-storage" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('تعليمات التخزين الموثقة', 'Verified Storage Instructions')}
                </label>
                <input
                  id="p-storage"
                  value={formState.storageInstructions}
                  onChange={(e) => setFormState({ ...formState, storageInstructions: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              {/* Nutrition Section (Null-preserving) */}
              <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h4 className="text-xs font-bold text-[#0F172A]">
                      {t('القيم الغذائية (اترك الحقل فارغًا إذا كانت القيمة غير متوفرة)', 'Nutrition Values (Leave blank if unknown — never fabricate 0)')}
                    </h4>
                  </div>
                  <select
                    aria-label={t('أساس القياس الغذائي', 'Nutrition Basis')}
                    value={formState.basis}
                    onChange={(e) => setFormState({ ...formState, basis: e.target.value as NutritionBasis })}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="100g">{t('لكل 100 غرام', 'Per 100g')}</option>
                    <option value="100ml">{t('لكل 100 مل', 'Per 100ml')}</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {[
                    { key: 'energyKcal', label: 'kcal' },
                    { key: 'energyKj', label: 'kJ' },
                    { key: 'proteinG', label: t('بروتين (g)', 'Protein (g)') },
                    { key: 'carbohydratesG', label: t('كربوهيدرات (g)', 'Carbs (g)') },
                    { key: 'totalFatG', label: t('دهون (g)', 'Total Fat (g)') },
                    { key: 'saturatedFatG', label: t('مشبعة (g)', 'Sat. Fat (g)') },
                    { key: 'sugarG', label: t('سكر (g)', 'Sugar (g)') },
                    { key: 'dietaryFiberG', label: t('ألياف (g)', 'Fiber (g)') },
                    { key: 'sodiumMg', label: t('صوديوم (mg)', 'Sodium (mg)') },
                    { key: 'verifiedDensityGPerMl', label: t('كثافة g/ml', 'Density g/ml') },
                  ].map((field) => (
                    <div key={field.key}>
                      <label htmlFor={`nut-${field.key}`} className="block text-[11px] text-slate-600 mb-1">
                        {field.label}
                      </label>
                      <input
                        id={`nut-${field.key}`}
                        type="number"
                        step="any"
                        min="0"
                        value={formState[field.key as keyof ProductFormState]}
                        onChange={(e) =>
                          setFormState({ ...formState, [field.key]: e.target.value })
                        }
                        placeholder="—"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono-num"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="p-source" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('مصدر البيانات *', 'Data Source *')}
                  </label>
                  <input
                    id="p-source"
                    required
                    value={formState.dataSource}
                    onChange={(e) => setFormState({ ...formState, dataSource: e.target.value })}
                    placeholder={t('تحليل مخبري معتمد / بطاقة المصنع', 'Verified lab report / Manufacturer spec')}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="p-verified" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('تاريخ آخر تحقق', 'Last Verified Date')}
                  </label>
                  <input
                    id="p-verified"
                    type="date"
                    value={formState.lastVerifiedDate}
                    onChange={(e) => setFormState({ ...formState, lastVerifiedDate: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="p-std" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('مرجع الجودة المرتبط', 'Linked Quality Reference')}
                  </label>
                  <select
                    id="p-std"
                    value={formState.qualityReferenceId}
                    onChange={(e) => setFormState({ ...formState, qualityReferenceId: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="">{t('بدون مرجع مرتبط', 'None linked')}</option>
                    {db.standards
                      .filter(
                        (std) =>
                          std.category === formState.category &&
                          (std.lifecycleState !== 'archived' || std.id === formState.qualityReferenceId)
                      )
                      .map((std) => (
                        <option key={std.id} value={std.id}>
                          {std.referenceNumber} — {std.title} (
                          {std.verificationStatus === 'verified'
                            ? t('موثق', 'Verified')
                            : t('قيد المراجعة', 'Pending Review')}
                          {std.lifecycleState === 'archived' ? ` · ${RECORD_LIFECYCLE_LABELS.archived[language]}` : ''}
                          )
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="p-img" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('صورة المنتج', 'Product Image')}
                  </label>
                  <select
                    id="p-img"
                    value={formState.imageUrl}
                    onChange={(e) => setFormState({ ...formState, imageUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="">{t('بدون صورة (أيقونة افتراضية)', 'No Image (Fallback Tile)')}</option>
                    {PRESET_PRODUCT_IMAGES.map((img) => (
                      <option key={img.url} value={img.url}>
                        {language === 'ar' ? img.labelAr : img.labelEn}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {editingOriginalId && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <label htmlFor="p-corr-reason" className="block text-xs font-semibold text-amber-950 mb-1">
                    {t('سبب التصحيح الموثق (إلزامي لحفظ التعديل) *', 'Documented Correction Reason (Required) *')}
                  </label>
                  <input
                    id="p-corr-reason"
                    required
                    minLength={3}
                    value={formState.correctionReason}
                    onChange={(e) => setFormState({ ...formState, correctionReason: e.target.value })}
                    placeholder={t('مثال: تحديث نتائج التحليل المخبري أو رمز الصنف التجاري...', 'e.g. Updated lab analysis or business SKU...')}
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
                  {editingOriginalId ? t('حفظ التعديلات', 'Save Changes') : t('حفظ المنتج', 'Create Product')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ReasonDialog
        open={Boolean(lifecycleTarget)}
        title={
          lifecycleTarget?.mode === 'restore'
            ? t('استعادة المنتج من الأرشيف', 'Restore Product from Archive')
            : t('أرشفة المنتج غير الإتلافية', 'Archive Product (Non-Destructive)')
        }
        message={
          lifecycleTarget
            ? lifecycleTarget.mode === 'restore'
              ? t(
                  `سيتم إعادة تنشيط المنتج "${lifecycleTarget.product.nameAr}" (${lifecycleTarget.product.id}) مع حفظ سجل التدقيق التاريخي.`,
                  `Product "${lifecycleTarget.product.nameEn}" (${lifecycleTarget.product.id}) will be restored to active state while preserving full audit history.`
                )
              : (() => {
                  const linkedBatches = db.batches.filter(
                    (b) => b.productId === lifecycleTarget.product.id
                  ).length;
                  const linkedInspections = db.inspections.filter(
                    (i) => i.productId === lifecycleTarget.product.id
                  ).length;
                  return t(
                    `سيتم أرشفة المنتج "${lifecycleTarget.product.nameAr}" (${lifecycleTarget.product.id}) مع الإبقاء الكامل على معرفه التاريخي وجميع الدفعات (${linkedBatches}) والفحوصات (${linkedInspections}) المرتبطة به دون حذف.`,
                    `Product "${lifecycleTarget.product.nameEn}" (${lifecycleTarget.product.id}) will be archived while preserving its historical ID, ${linkedBatches} linked batch(es), and ${linkedInspections} inspection(s).`
                  );
                })()
            : ''
        }
        confirmLabel={
          lifecycleTarget?.mode === 'restore'
            ? t('تأكيد الاستعادة', 'Restore Product')
            : t('تأكيد الأرشفة', 'Archive Product')
        }
        tone={lifecycleTarget?.mode === 'restore' ? 'primary' : 'warning'}
        onConfirm={(reason) => {
          if (!lifecycleTarget) return;
          if (lifecycleTarget.mode === 'restore') {
            restoreProduct(lifecycleTarget.product.id, reason);
          } else {
            archiveProduct(lifecycleTarget.product.id, reason);
          }
          setLifecycleTarget(null);
        }}
        onCancel={() => setLifecycleTarget(null)}
      />
    </div>
  );
};
