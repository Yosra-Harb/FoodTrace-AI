import type {
  ApplicationSettings,
  BatchQualityStatus,
  ExpiryStatus,
  IssuingOrganization,
  PageRoute,
  ProductCategory,
  ProductStatus,
  RecordLifecycleState,
  WeightUnit,
} from '../types';

export const SCHEMA_VERSION = 2;
export const MAX_SUPPORTED_SCHEMA_VERSION = 2;
export const STORAGE_KEY = 'foodtrace_ai_db_v1';
export const STORAGE_REVISION_KEY = 'foodtrace_ai_db_revision_v2';
export const CORRUPTED_BACKUP_KEY_PREFIX = 'foodtrace_ai_corrupted_';
export const PRE_REPLACE_BACKUP_KEY_PREFIX = 'foodtrace_ai_pre_replace_';
export const DEFAULT_EXPIRY_WARNING_DAYS = 30;
export const DEFAULT_VIDEO_PATH = '/videos/food-manufacturing.mp4';
export const MAX_BACKUP_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB

export const DEFAULT_SETTINGS: ApplicationSettings = {
  language: 'ar',
  expiryWarningDays: DEFAULT_EXPIRY_WARNING_DAYS,
  manufacturingVideoPath: DEFAULT_VIDEO_PATH,
  organizationName: 'اتحاد الصناعات الغذائية الفلسطينية — نموذج أولي',
  demoModeEnabled: true,
};

export const CATEGORY_LABELS: Record<ProductCategory, { ar: string; en: string }> = {
  olive_oil: { ar: 'زيت الزيتون', en: 'Olive Oil' },
  dairy: { ar: 'الألبان ومشتقاتها', en: 'Dairy & Derivatives' },
  juices: { ar: 'العصائر والمشروبات', en: 'Juices & Beverages' },
  canned_food: { ar: 'المعلبات', en: 'Canned Foods' },
  grains_legumes: { ar: 'الحبوب والبقوليات', en: 'Grains & Legumes' },
  bakery: { ar: 'المخبوزات', en: 'Bakery Products' },
  agricultural: { ar: 'منتجات زراعية', en: 'Agricultural Products' },
  other: { ar: 'منتجات غذائية أخرى', en: 'Other Food Products' },
};

export const WEIGHT_UNIT_LABELS: Record<WeightUnit, { ar: string; en: string }> = {
  g: { ar: 'غرام (g)', en: 'Grams (g)' },
  kg: { ar: 'كيلوغرام (kg)', en: 'Kilograms (kg)' },
  mg: { ar: 'ملليغرام (mg)', en: 'Milligrams (mg)' },
  ml: { ar: 'ملليلتر (ml)', en: 'Milliliters (ml)' },
  l: { ar: 'لتر (L)', en: 'Liters (L)' },
};

export const PRODUCT_STATUS_LABELS: Record<ProductStatus, { ar: string; en: string }> = {
  active: { ar: 'نشط وموثق', en: 'Active' },
  draft: { ar: 'مسودة', en: 'Draft' },
  needs_review: { ar: 'يتطلب مراجعة', en: 'Needs Review' },
  archived: { ar: 'مؤرشف', en: 'Archived' },
};

export const RECORD_LIFECYCLE_LABELS: Record<RecordLifecycleState, { ar: string; en: string }> = {
  active: { ar: 'نشط', en: 'Active' },
  archived: { ar: 'مؤرشف', en: 'Archived' },
  voided: { ar: 'ملغى مرجعيًا', en: 'Voided' },
  superseded: { ar: 'مُستبدل بمراجعة أحدث', en: 'Superseded' },
};

export const QUALITY_STATUS_LABELS: Record<BatchQualityStatus, { ar: string; en: string }> = {
  pending_review: { ar: 'قيد المراجعة الفنية', en: 'Pending Technical Review' },
  passed: { ar: 'مطابق للمعايير المسجلة', en: 'Recorded Criteria Met' },
  conditional: { ar: 'مقبول بشروط / متابعة', en: 'Conditional / Follow-up' },
  failed: { ar: 'ملاحظة جودة / غير مطابق', en: 'Quality Issue Recorded' },
  missing_data: { ar: 'بيانات فحص ناقصة', en: 'Missing Inspection Data' },
};

export const EXPIRY_STATUS_LABELS: Record<ExpiryStatus, { ar: string; en: string }> = {
  valid: { ar: 'ضمن مدة الصلاحية المسجلة', en: 'Within Recorded Shelf Life' },
  expiring_soon: { ar: 'يقترب من الانتهاء', en: 'Approaching Expiry' },
  expired: { ar: 'منتهي الصلاحية المسجلة', en: 'Recorded Expiry Passed' },
  missing_expiry: { ar: 'تاريخ الانتهاء غير مسجل', en: 'Expiry Date Missing' },
  invalid_dates: { ar: 'تواريخ غير صالحة', en: 'Invalid Date Sequence' },
};

export const ISSUING_ORG_LABELS: Record<IssuingOrganization, { ar: string; en: string }> = {
  PSI: { ar: 'مؤسسة المواصفات والمقاييس الفلسطينية (PSI)', en: 'Palestine Standards Institution (PSI)' },
  Codex: { ar: 'هيئة الدستور الغذائي (Codex Alimentarius)', en: 'Codex Alimentarius' },
  FAO: { ar: 'منظمة الأغذية والزراعة (FAO)', en: 'FAO' },
  WHO: { ar: 'منظمة الصحة العالمية (WHO)', en: 'WHO' },
  Manufacturer: { ar: 'وثائق المصنع المعتمدة', en: 'Verified Manufacturer Documentation' },
  Other: { ar: 'مرجع فني آخر', en: 'Other Technical Reference' },
};

export const NAVIGATION_ITEMS: Array<{
  route: PageRoute;
  labelAr: string;
  labelEn: string;
}> = [
  { route: 'home', labelAr: 'الصفحة الرئيسية', labelEn: 'Home' },
  { route: 'dashboard', labelAr: 'لوحة التحكم', labelEn: 'Dashboard' },
  { route: 'products', labelAr: 'المنتجات الغذائية', labelEn: 'Products' },
  { route: 'batches', labelAr: 'تتبع دفعات الإنتاج', labelEn: 'Batch Tracking' },
  { route: 'nutrition', labelAr: 'الحاسبة الغذائية', labelEn: 'Nutrition Calculator' },
  { route: 'quality', labelAr: 'الجودة والمواصفات', labelEn: 'Quality & Standards' },
  { route: 'storage', labelAr: 'الصلاحية والتخزين', labelEn: 'Shelf Life & Storage' },
  { route: 'assistant', labelAr: 'المساعد الذكي', labelEn: 'Smart Assistant' },
  { route: 'manufacturing', labelAr: 'مراحل التصنيع', labelEn: 'Manufacturing Process' },
  { route: 'reports', labelAr: 'التقارير', labelEn: 'Reports' },
  { route: 'settings', labelAr: 'الإعدادات', labelEn: 'Settings' },
];

export const MANUFACTURING_STAGES_CONFIG = [
  {
    step: 1,
    titleAr: 'استلام المواد الخام',
    titleEn: 'Raw Material Receiving',
    descAr: 'تسجيل أرقام تشغيلات الموردين، فحص الشهادات الأولية، والتأكد من سلامة النقل والاستلام.',
    descEn: 'Recording supplier lot numbers, initial documentation checks, and transport condition inspection.',
    checkpointAr: 'توثيق رقم تشغيلة المادة الخام',
    checkpointEn: 'Raw material lot documentation',
  },
  {
    step: 2,
    titleAr: 'فحص الجودة الأولي',
    titleEn: 'Initial Quality Inspection',
    descAr: 'تقييم الخصائص الحسية والفيزيائية الأولية وعزل أي مواد تتطلب مراجعة مخبرية.',
    descEn: 'Evaluating initial physical/sensory attributes and isolating materials awaiting lab review.',
    checkpointAr: 'سجل القبول الأولي أو الفحص المخبري',
    checkpointEn: 'Initial acceptance or laboratory record',
  },
  {
    step: 3,
    titleAr: 'التجهيز والتنظيف',
    titleEn: 'Preparation & Cleaning',
    descAr: 'الفرز والغسل والتنظيف وفق اشتراطات النظافة الصحية للخطوط الإنتاجية.',
    descEn: 'Sorting, washing, and sanitization aligned with production line hygiene checklists.',
    checkpointAr: 'قائمة التحقق من النظافة قبل التشغيل',
    checkpointEn: 'Pre-operation hygiene checklist',
  },
  {
    step: 4,
    titleAr: 'التصنيع والمعالجة',
    titleEn: 'Processing & Manufacturing',
    descAr: 'العمليات الحرارية أو العصر البارد أو المزج أو التخمير حسب نوع المنتج الغذائي.',
    descEn: 'Thermal processing, cold pressing, blending, or fermentation specific to the product type.',
    checkpointAr: 'تسجيل ظروف التشغيل والوقت والحرارة',
    checkpointEn: 'Recording time, temperature, and line parameters',
  },
  {
    step: 5,
    titleAr: 'فحص المنتج',
    titleEn: 'Product Inspection',
    descAr: 'أخذ عينات من الدفعة ومراجعة النتائج المسجلة ومقارنتها بالمعايير الموثقة.',
    descEn: 'Batch sampling and comparing recorded results against documented standard references.',
    checkpointAr: 'اعتماد سجل فحص الدفعة',
    checkpointEn: 'Batch inspection record verification',
  },
  {
    step: 6,
    titleAr: 'التعبئة والتغليف',
    titleEn: 'Packaging & Labeling',
    descAr: 'التعبئة في عبوات مطابقة وتثبيت رقم الدفعة وتاريخ الإنتاج والانتهاء وبطاقة البيانات.',
    descEn: 'Filling approved containers and applying batch code, production/expiry dates, and product label.',
    checkpointAr: 'فحص التغليف واكتمال الملصق والتتبع',
    checkpointEn: 'Packaging, label, and traceability check',
  },
  {
    step: 7,
    titleAr: 'التخزين والتوزيع',
    titleEn: 'Storage & Distribution',
    descAr: 'حفظ المنتج في ظروف التخزين الموثقة وتوثيق مسارات التوزيع مع مراقبة الصلاحية.',
    descEn: 'Storing under verified conditions and logging distribution routes with expiry monitoring.',
    checkpointAr: 'مراقبة الصلاحية وسجل التوزيع',
    checkpointEn: 'Shelf-life monitoring and dispatch log',
  },
] as const;

export const KCAL_TO_KJ_FACTOR = 4.184;
