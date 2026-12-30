import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Calculator,
  ChevronDown,
  ClipboardCheck,
  Factory,
  Globe,
  Layers,
  Package,
  Play,
  QrCode,
  ThermometerSnowflake,
} from 'lucide-react';
import { useAppData } from '../app/AppDataContext';
import { ProductImage } from '../components/ProductImage';
import { useI18n } from '../i18n/I18nContext';
import type { PageRoute } from '../types';

interface LandingPageProps {
  onNavigate: (route: PageRoute) => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({ onNavigate }) => {
  const { updateSettings } = useAppData();
  const { language, isRtl, t } = useI18n();
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const ArrowIcon = isRtl ? ArrowLeft : ArrowRight;

  const toggleLanguage = () => {
    updateSettings({ language: language === 'ar' ? 'en' : 'ar' });
  };

  const capabilities: Array<{
    num: string;
    titleAr: string;
    titleEn: string;
    descAr: string;
    descEn: string;
    route: PageRoute;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      num: '01',
      titleAr: 'إدارة ملفات المنتجات الغذائية',
      titleEn: 'Food Product Catalog & Specs',
      descAr: 'توثيق المكونات، مسببات الحساسية، مصادر البيانات، والقيم الغذائية لكل 100غ أو 100مل مع الحفاظ على دقة الحقول الناقصة.',
      descEn: 'Document ingredients, allergens, data sources, and per-100g/100ml nutrition while preserving missing-field transparency.',
      route: 'products',
      Icon: Package,
    },
    {
      num: '02',
      titleAr: 'تتبع دفعات الإنتاج ورموز QR',
      titleEn: 'Production Batch & QR Traceability',
      descAr: 'تسجيل أرقام التشغيلات، تواريخ الإنتاج والانتهاء، المواد الخام، وسجلات التوزيع مع إصدار رمز QR قابل للطباعة.',
      descEn: 'Track batch numbers, production/expiry dates, raw material lots, and distribution logs with printable QR references.',
      route: 'batches',
      Icon: QrCode,
    },
    {
      num: '03',
      titleAr: 'الحاسبة الغذائية والوصفات',
      titleEn: 'Precision Nutrition Calculator',
      descAr: 'حساب تناسبي دقيق للكميات والوصفات متعددة المكونات مع تحويل الطاقة بين kcal و kJ ومنع التحويل غير الموثق.',
      descEn: 'Proportional single-item and multi-ingredient recipe calculations with exact 4.184 kJ factor and density safeguards.',
      route: 'nutrition',
      Icon: Calculator,
    },
    {
      num: '04',
      titleAr: 'الجودة والمواصفات المرجعية',
      titleEn: 'Quality & Standard References',
      descAr: 'تنظيم فحوصات النظافة والتعبئة والتتبع وربطها بمراجع PSI وCodex وFAO وWHO والإجراءات التصحيحية.',
      descEn: 'Structure hygiene, packaging, and traceability inspections linked to PSI, Codex, FAO, WHO references and corrective actions.',
      route: 'quality',
      Icon: ClipboardCheck,
    },
    {
      num: '05',
      titleAr: 'مراقبة الصلاحية والتخزين',
      titleEn: 'Shelf Life & Storage Control',
      descAr: 'احتساب الأيام المتبقية بدقة التواريخ المجردة مع تنبيهات قابلة للتخصيص وعرض تحذيرات نقص التوثيق.',
      descEn: 'Date-only remaining days calculation with configurable expiry alerts and verified product-specific storage guidance.',
      route: 'storage',
      Icon: ThermometerSnowflake,
    },
    {
      num: '06',
      titleAr: 'المساعد المعرفي وتقارير المصنع',
      titleEn: 'Knowledge Assistant & Reports',
      descAr: 'استعلام ذكي مستند إلى السجلات الفعلية مع إسناد المصادر، وتقارير قابلة للطباعة والتصدير الآمن.',
      descEn: 'Record-grounded smart retrieval with source citations, printable PDF reports, and formula-safe CSV exports.',
      route: 'assistant',
      Icon: Bot,
    },
  ];

  const sectors = [
    {
      titleAr: 'زيت الزيتون والمعاصر',
      titleEn: 'Olive Oil & Presses',
      descAr: 'تتبع مواسم القطف، المعاصر، أرقام التشغيلات، والعبوات الداكنة.',
      descEn: 'Harvest season, press lot, batch numbering, and light-protected bottling tracking.',
      img: '/src/assets/images/product_olive_oil_1795872533560.jpg',
    },
    {
      titleAr: 'الألبان ومشتقاتها',
      titleEn: 'Dairy & Derivatives',
      descAr: 'مراقبة الصلاحية القصيرة، سلسلة التبريد، وتصريحات مسببات الحساسية.',
      descEn: 'Short shelf-life monitoring, cold-chain logs, and allergen declarations.',
      img: '/src/assets/images/product_dairy_labneh_1795872534058.jpg',
    },
    {
      titleAr: 'المعلبات والطحينة',
      titleEn: 'Canned Foods & Tahini',
      descAr: 'فحص إحكام الإغلاق، بيانات الطاقة والدهون، وسجلات المستودعات.',
      descEn: 'Seal integrity checks, nutrient profiling, and warehouse dispatch logs.',
      img: '/src/assets/images/product_canned_tahini_1795872532922.jpg',
    },
    {
      titleAr: 'الحبوب والمنتجات الزراعية',
      titleEn: 'Grains & Agricultural',
      descAr: 'توثيق الفريكة والزعتر والحبوب المجففة واكتمال البطاقة البيانية.',
      descEn: 'Freekeh, zaatar, and dried grain documentation with label completeness checks.',
      img: '/src/assets/images/product_zaatar_grains_1795872533961.jpg',
    },
  ];

  const faqs = [
    {
      qAr: 'هل تعتمد المنصة على بيانات مخترعة أو شهادات جاهزة؟',
      qEn: 'Does the platform fabricate nutrition facts or issue safety certificates?',
      aAr: 'لا. تعتمد FoodTrace AI على مبدأ التوثيق القائم على الأدلة؛ فكل قيمة ناقصة تبقى بوضع "غير متوفر"، كما تعرض المنصة بوضوح عندما تكون البيانات تجريبية، ولا تصدر شهادات مطابقة رسمية تلقائيًا دون مراجعة المختص والجهات المختصة.',
      aEn: 'No. FoodTrace AI follows an evidence-based approach: missing nutrients stay marked as unavailable, demo data is explicitly labeled, and the platform never issues automated food-safety certifications.',
    },
    {
      qAr: 'كيف يتم حساب القيم الغذائية ومراعاة الكتلة والحجم؟',
      qEn: 'How are nutritional calculations and mass/volume units handled?',
      aAr: 'تُحسب القيم تناسبيًا من مرجع 100 غرام أو 100 مل باستخدام عامل 4.184 لتحويل kcal إلى kJ، ولا يُسمح بالتحويل بين الكتلة والحجم إلا إذا أدخل المصنع قيمة كثافة موثقة للمنتج.',
      aEn: 'Values scale proportionally from 100g or 100ml baselines using 4.184 kJ/kcal. Mass-to-volume conversion is blocked unless a verified density value is entered.',
    },
    {
      qAr: 'أين تُخزن البيانات في هذا النموذج الأولي؟',
      qEn: 'Where is data stored in this prototype?',
      aAr: 'تُخزن البيانات محليًا في المتصفح مع إمكانية تصدير واستيراد نسخ احتياطية بصيغة JSON، وقد صُممت طبقة المستودعات (Repository) بحيث يسهل ربطها لاحقًا بقاعدة بيانات PostgreSQL وخادم آمن للإنتاج الفعلي.',
      aEn: 'Data is persisted locally in browser storage with validated JSON backup export/import, backed by a clean repository abstraction ready for future PostgreSQL and secure backend integration.',
    },
    {
      qAr: 'هل تعمل المنصة باللغتين العربية والإنجليزية؟',
      qEn: 'Does the platform support both Arabic RTL and English LTR?',
      aAr: 'نعم، العربية هي اللغة الافتراضية مع دعم كامل لاتجاه RTL، ويمكن التبديل إلى الإنجليزية (LTR) في أي وقت من شريط الرأس أو صفحة الإعدادات.',
      aEn: 'Yes, Arabic RTL is the default experience and you can switch seamlessly to English LTR from the header or Settings page.',
    },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 py-3.5 sm:px-6 lg:px-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="text-lg font-bold tracking-tight text-[#064E3B] whitespace-nowrap shrink-0"
          >
            FoodTrace AI
          </button>

          {/* Zone 2: 4–5 concise single-line navigation links */}
          <nav
            aria-label={t('روابط الصفحة الرئيسية', 'Landing Navigation')}
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            <a
              href="#capabilities"
              className="hover:text-[#064E3B] transition-colors whitespace-nowrap shrink-0"
            >
              {t('الإمكانيات', 'Capabilities')}
            </a>
            <a
              href="#sectors"
              className="hover:text-[#064E3B] transition-colors whitespace-nowrap shrink-0"
            >
              {t('القطاعات', 'Sectors')}
            </a>
            <button
              type="button"
              onClick={() => onNavigate('manufacturing')}
              className="hover:text-[#064E3B] transition-colors whitespace-nowrap shrink-0"
            >
              {t('مراحل التصنيع', 'Process')}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('products')}
              className="hover:text-[#064E3B] transition-colors whitespace-nowrap shrink-0"
            >
              {t('المنتجات', 'Products')}
            </button>
            <a
              href="#faq"
              className="hover:text-[#064E3B] transition-colors whitespace-nowrap shrink-0"
            >
              {t('الأسئلة الشائعة', 'FAQ')}
            </a>
          </nav>

          {/* Zone 3: 1 primary CTA action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="rounded-lg bg-[#064E3B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#059669] transition-colors whitespace-nowrap shrink-0"
            >
              {t('ابدأ استخدام المنصة', 'Launch Platform')}
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
          <div className="grid grid-cols-1 items-stretch gap-10 lg:grid-cols-12">
            <div className="flex flex-col justify-center lg:col-span-6">
              <p className="text-xs font-semibold tracking-wide text-[#059669]">
                {t(
                  'جودة موثوقة، تتبع ذكي، وغذاء أكثر أمانًا',
                  'Trusted Quality, Smart Traceability, Safer Food'
                )}
              </p>

              <h1
                className="mt-3 text-3xl font-bold leading-tight text-[#0F172A] sm:text-4xl lg:text-[2.65rem]"
                style={{ textWrap: 'balance' }}
              >
                {t(
                  'نحو صناعة غذائية فلسطينية أكثر ذكاءً وجودة',
                  'Toward a Smarter, Higher-Quality Palestinian Food Industry'
                )}
              </h1>

              <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600">
                {t(
                  'منصة رقمية متكاملة تساعد المصانع والمنتجين على إدارة معلومات المنتجات الغذائية، وتتبع دفعات الإنتاج، وحساب القيم الغذائية، ومتابعة الجودة باستخدام تقنيات تحليل البيانات والأدوات الذكية.',
                  'An integrated digital platform helping factories and producers manage food product records, trace production batches, calculate nutritional values, and monitor quality with structured data analytics.'
                )}
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onNavigate('dashboard')}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#064E3B] px-5 py-3 text-sm font-semibold text-white hover:bg-[#059669] transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{t('ابدأ استخدام المنصة', 'Launch Platform')}</span>
                  <ArrowIcon className="h-4 w-4" aria-hidden="true" />
                </button>
                <a
                  href="#capabilities"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-[#0F172A] hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{t('استكشف إمكانيات النظام', 'Explore System Capabilities')}</span>
                </a>
                <button
                  type="button"
                  onClick={toggleLanguage}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-3 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Globe className="h-3.5 w-3.5 text-[#059669]" aria-hidden="true" />
                  <span>{language === 'ar' ? 'English' : 'العربية'}</span>
                </button>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200 pt-5 text-xs text-slate-500">
                <span>{t('تصميم جاهز للقطاع الصناعي', 'Built for Food Manufacturing')}</span>
                <span aria-hidden="true">·</span>
                <span>{t('دعم كامل للعربية RTL', 'Full Arabic RTL & English LTR')}</span>
                <span aria-hidden="true">·</span>
                <span>{t('توثيق قائم على الأدلة', 'Evidence-Based Quality Records')}</span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-72 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 sm:h-96 lg:h-full lg:min-h-[420px]">
                <ProductImage
                  src="/src/assets/images/hero_food_facility_1795872533038.jpg"
                  alt={t(
                    'منشأة تصنيع غذائي ومختبر ضبط جودة حديث في فلسطين',
                    'Modern food manufacturing line and quality laboratory'
                  )}
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0F172A]/85 via-[#0F172A]/40 to-transparent p-5 text-white">
                  <p className="text-xs font-medium text-[#D4A853]">
                    {t('نظام تتبع وجودة رقمي', 'Digital Traceability & Quality System')}
                  </p>
                  <p className="mt-1 text-sm font-medium text-white/95">
                    {t(
                      'ربط خطوط الإنتاج بسجلات الدفعات والفحص المخبري وبيانات التغذية',
                      'Connecting production lines with batch logs, inspection records, and nutrition data'
                    )}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* 4-column summary strip below hero split */}
          <div className="mt-10 grid grid-cols-1 gap-4 border-t border-slate-200 pt-8 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4">
              <p className="text-xs font-medium text-slate-500">
                {t('حسابات التغذية', 'Nutrition Engine')}
              </p>
              <p className="mt-1 text-base font-semibold text-[#0F172A] tabular-nums">
                100g / 100ml · 4.184 kJ
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {t('حفظ الدقة الداخلية ومنع التحويل دون كثافة موثقة', 'Full internal precision with density safeguards')}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4">
              <p className="text-xs font-medium text-slate-500">
                {t('تتبع الدفعات', 'Batch Traceability')}
              </p>
              <p className="mt-1 text-base font-semibold text-[#0F172A]">
                {t('رموز QR وتواريخ مجردة', 'Printable QR & Date-Only')}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {t('تجنب أخطاء المناطق الزمنية مع تنبيهات صلاحية مرنة', 'Timezone-safe expiry alerts and lot links')}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4">
              <p className="text-xs font-medium text-slate-500">
                {t('المواصفات المرجعية', 'Standard References')}
              </p>
              <p className="mt-1 text-base font-semibold text-[#0F172A]">
                PSI · Codex · FAO · WHO
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {t('فصل واضح بين نتائج الفحص والأدلة المفقودة', 'Clear separation of inspection vs. verified evidence')}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4">
              <p className="text-xs font-medium text-slate-500">
                {t('جاهزية التقارير', 'Export & Reporting')}
              </p>
              <p className="mt-1 text-base font-semibold text-[#0F172A]">
                CSV · JSON · Print-to-PDF
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {t('تصدير محمي من حقن الصيغ وطباعة نظيفة', 'Formula-injection safe exports and print views')}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Capabilities Section */}
      <section id="capabilities" className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold text-[#059669]">
            {t('قدرات المنصة التشغيلية', 'Operational Capabilities')}
          </p>
          <h2 className="mt-2 text-2xl font-bold text-[#0F172A] sm:text-3xl">
            {t('وحدات مترابطة لإدارة الجودة والتتبع الغذائي', 'Connected Modules for Food Quality & Traceability')}
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-600">
            {t(
              'كل وحدة تعمل باستقلالية مع تكامل كامل عبر مستودع بيانات موحد ومخططات تحقق صارمة.',
              'Each module operates independently while sharing a unified validated repository.'
            )}
          </p>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {capabilities.map((cap) => {
            const Icon = cap.Icon;
            return (
              <button
                key={cap.num}
                type="button"
                onClick={() => onNavigate(cap.route)}
                className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 text-start transition-colors hover:border-[#059669]"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono-num text-xs font-semibold text-[#D4A853]">
                      {cap.num}
                    </span>
                    <Icon
                      className="h-5 w-5 text-slate-400 group-hover:text-[#059669] transition-colors"
                      aria-hidden="true"
                    />
                  </div>
                  <h3 className="mt-4 text-base font-semibold text-[#0F172A]">
                    {language === 'ar' ? cap.titleAr : cap.titleEn}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    {language === 'ar' ? cap.descAr : cap.descEn}
                  </p>
                </div>
                <span className="mt-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#064E3B] group-hover:text-[#059669]">
                  <span>{t('فتح الوحدة', 'Open Module')}</span>
                  <ArrowIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Supported Sectors */}
      <section id="sectors" className="border-y border-slate-200 bg-white py-14">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold text-[#059669]">
                {t('القطاعات المستهدفة', 'Supported Industrial Sectors')}
              </p>
              <h2 className="mt-2 text-2xl font-bold text-[#0F172A] sm:text-3xl">
                {t('مصممة لخصوصية التصنيع الغذائي الفلسطيني', 'Tailored for Palestinian Food Manufacturing')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('products')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 whitespace-nowrap"
            >
              {t('استعراض سجل المنتجات', 'Browse Product Registry')}
            </button>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {sectors.map((sec, idx) => (
              <div
                key={idx}
                className="overflow-hidden rounded-xl border border-slate-200 bg-[#F8FAFC]"
              >
                <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                  <ProductImage
                    src={sec.img}
                    alt={language === 'ar' ? sec.titleAr : sec.titleEn}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="p-4">
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    {language === 'ar' ? sec.titleAr : sec.titleEn}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                    {language === 'ar' ? sec.descAr : sec.descEn}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Manufacturing Process & Video Preview Section */}
      <section className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 items-center gap-8 rounded-xl border border-slate-200 bg-white p-6 lg:grid-cols-12 lg:p-8">
          <div className="lg:col-span-6">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#059669]">
              <Factory className="h-4 w-4" aria-hidden="true" />
              <span>{t('سير العمل الصناعي', 'Manufacturing Workflow')}</span>
            </div>
            <h2 className="mt-2 text-2xl font-bold text-[#0F172A]">
              {t('توثيق مراحل التصنيع من المواد الخام حتى التوزيع', 'Documenting Every Stage from Raw Materials to Dispatch')}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              {t(
                'تستعرض صفحة مراحل التصنيع سبع محطات توضيحية مترابطة مع نقاط فحص الجودة والتعبئة، إضافة إلى مشغل فيديو مدمج لعرض خطوط الإنتاج التعريفي.',
                'Explore seven configurable production stages with quality checkpoints alongside a dedicated responsive video player for facility walkthroughs.'
              )}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => onNavigate('manufacturing')}
                className="inline-flex items-center gap-2 rounded-lg bg-[#064E3B] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#059669] whitespace-nowrap"
              >
                <Play className="h-4 w-4" aria-hidden="true" />
                <span>{t('استعراض مراحل التصنيع والفيديو', 'View Process & Video Player')}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-[#0F172A] hover:bg-slate-50 whitespace-nowrap"
              >
                <Layers className="h-4 w-4" aria-hidden="true" />
                <span>{t('التقارير التحليلية', 'View Reports')}</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative aspect-video overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
              <ProductImage
                src="/src/assets/images/video_poster_manufacturing_1795872535030.jpg"
                alt={t('معاينة فيديو مراحل التصنيع الغذائي', 'Food manufacturing process video poster')}
                className="h-full w-full object-cover opacity-90"
              />
              <div className="absolute inset-0 flex items-center justify-center bg-slate-900/35">
                <button
                  type="button"
                  onClick={() => onNavigate('manufacturing')}
                  className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-semibold text-[#0F172A] shadow-sm hover:bg-slate-100"
                >
                  <Play className="h-4 w-4 text-[#064E3B]" aria-hidden="true" />
                  <span>{t('فتح صفحة مراحل التصنيع', 'Open Manufacturing Page')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ Section */}
      <section id="faq" className="border-t border-slate-200 bg-white py-14">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="text-center">
            <p className="text-xs font-semibold text-[#059669]">
              {t('الأسئلة الشائعة', 'Frequently Asked Questions')}
            </p>
            <h2 className="mt-2 text-2xl font-bold text-[#0F172A]">
              {t('مبادئ الدقة والموثوقية في FoodTrace AI', 'Accuracy & Reliability Principles in FoodTrace AI')}
            </h2>
          </div>

          <div className="mt-8 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-[#F8FAFC]">
            {faqs.map((item, index) => {
              const isOpen = openFaq === index;
              return (
                <div key={index} className="p-5">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : index)}
                    className="flex w-full items-center justify-between gap-4 text-start font-semibold text-[#0F172A]"
                  >
                    <span className="text-sm sm:text-base">
                      {language === 'ar' ? item.qAr : item.qEn}
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                  {isOpen && (
                    <p className="mt-3 text-sm leading-relaxed text-slate-600">
                      {language === 'ar' ? item.aAr : item.aEn}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-[#0F172A] py-10 text-slate-300">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-6 px-4 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <div>
            <p className="text-base font-bold text-white">FoodTrace AI</p>
            <p className="mt-1 text-xs text-slate-400">
              {t(
                'جودة موثوقة، تتبع ذكي، وغذاء أكثر أمانًا · نموذج صناعي أولي للقطاع الغذائي الفلسطيني',
                'Trusted Quality, Smart Traceability, Safer Food · Industrial Prototype for Palestinian Food Manufacturing'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-5 text-xs">
            <button type="button" onClick={() => onNavigate('dashboard')} className="hover:text-white">
              {t('لوحة التحكم', 'Dashboard')}
            </button>
            <button type="button" onClick={() => onNavigate('products')} className="hover:text-white">
              {t('المنتجات', 'Products')}
            </button>
            <button type="button" onClick={() => onNavigate('batches')} className="hover:text-white">
              {t('الدفعات', 'Batches')}
            </button>
            <button type="button" onClick={() => onNavigate('nutrition')} className="hover:text-white">
              {t('الحاسبة الغذائية', 'Calculator')}
            </button>
            <button type="button" onClick={() => onNavigate('settings')} className="hover:text-white">
              {t('الإعدادات', 'Settings')}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
