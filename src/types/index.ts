export type Language = 'ar' | 'en';

export type PageRoute =
  | 'home'
  | 'dashboard'
  | 'products'
  | 'batches'
  | 'nutrition'
  | 'quality'
  | 'storage'
  | 'assistant'
  | 'manufacturing'
  | 'reports'
  | 'settings';

export type ProductCategory =
  | 'olive_oil'
  | 'dairy'
  | 'juices'
  | 'canned_food'
  | 'grains_legumes'
  | 'bakery'
  | 'agricultural'
  | 'other';

export type WeightUnit = 'g' | 'kg' | 'mg' | 'ml' | 'l';

export type NutritionBasis = '100g' | '100ml';

export type ProductStatus = 'active' | 'draft' | 'archived' | 'needs_review';

export type RecordLifecycleState = 'active' | 'archived' | 'voided' | 'superseded';

export interface CorrectionChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface CorrectionRecord {
  id: string;
  timestamp: string;
  reason: string;
  actorStatus: 'local_unverified';
  changes: CorrectionChange[];
  notes?: string;
}

export type VerificationStatus = 'verified' | 'pending_review' | 'unverified';

export interface Ingredient {
  id: string;
  nameAr: string;
  nameEn: string;
  percentage?: number | null;
  origin?: string;
}

export interface NutrientProfile {
  basis: NutritionBasis;
  energyKcal: number | null;
  energyKj: number | null;
  proteinG: number | null;
  carbohydratesG: number | null;
  totalFatG: number | null;
  saturatedFatG: number | null;
  sugarG: number | null;
  dietaryFiberG: number | null;
  sodiumMg: number | null;
  /** Optional verified density (g/ml) required strictly when converting mass <-> volume */
  verifiedDensityGPerMl?: number | null;
}

export interface Product {
  id: string;
  productCode?: string;
  nameAr: string;
  nameEn: string;
  category: ProductCategory;
  manufacturer: string;
  countryOfOrigin: string;
  description: string;
  ingredients: Ingredient[];
  declaredAllergens: string[];
  netWeight: number;
  netWeightUnit: WeightUnit;
  storageInstructions: string;
  nutrition: NutrientProfile;
  qualityReferenceId: string | null;
  dataSource: string;
  lastVerifiedDate: string | null;
  imageUrl: string | null;
  status: ProductStatus;
  lifecycleState?: 'active' | 'archived';
  previousStatusBeforeArchive?: Exclude<ProductStatus, 'archived'>;
  archivedAt?: string | null;
  archiveReason?: string;
  correctionHistory?: CorrectionRecord[];
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BatchQualityStatus =
  | 'pending_review'
  | 'passed'
  | 'conditional'
  | 'failed'
  | 'missing_data';

export type BatchUnit = WeightUnit | 'units' | 'cartons';

export interface ExactDecimalQuantity {
  raw: string;
  canonicalText: string;
  unit: BatchUnit;
  decimalScale: number;
  atomicValue: string;
}

export interface DistributionRecord {
  id: string;
  destination: string;
  quantityDistributed: number;
  quantityDistributedExact?: ExactDecimalQuantity;
  unit: BatchUnit;
  dispatchDate: string;
  notes?: string;
  lifecycleState?: 'active' | 'voided' | 'superseded';
  supersededByDistributionId?: string | null;
  voidedAt?: string | null;
  voidReason?: string;
  correctionReason?: string;
  correctedAt?: string | null;
}

export interface Batch {
  id: string;
  batchNumber: string;
  productId: string;
  productionDate: string;
  expirationDate: string | null;
  quantityProduced: number;
  quantityProducedExact?: ExactDecimalQuantity;
  unit: BatchUnit;
  rawMaterialLots: string[];
  productionLocation: string;
  qualityStatus: BatchQualityStatus;
  inspectionNotes?: string;
  distributionRecords: DistributionRecord[];
  lifecycleState?: 'active' | 'archived';
  archivedAt?: string | null;
  archiveReason?: string;
  correctionHistory?: CorrectionRecord[];
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ExpiryStatus =
  | 'valid'
  | 'expiring_soon'
  | 'expired'
  | 'missing_expiry'
  | 'invalid_dates';

export interface QualityCriterion {
  id: string;
  titleAr: string;
  titleEn: string;
  requirement: string;
  isMandatory: boolean;
}

export type IssuingOrganization =
  | 'PSI'
  | 'Codex'
  | 'FAO'
  | 'WHO'
  | 'Manufacturer'
  | 'Other';

export interface StandardReference {
  id: string;
  title: string;
  issuingOrganization: IssuingOrganization;
  referenceNumber: string;
  category: ProductCategory;
  sourceUrl: string;
  publicationDate: string | null;
  verificationStatus: VerificationStatus;
  requirements: QualityCriterion[];
  notes?: string;
  lifecycleState?: 'active' | 'archived';
  archivedAt?: string | null;
  archiveReason?: string;
  correctionHistory?: CorrectionRecord[];
  isDemo?: boolean;
}

export type InspectionChecklistOutcome = 'pass' | 'fail' | 'not_checked' | 'na';

export interface CorrectiveAction {
  id: string;
  description: string;
  owner: string;
  dueDate: string | null;
  status: 'open' | 'in_progress' | 'closed';
  notes?: string;
  closureEvidence?: string;
  closedAt?: string | null;
  closedBy?: string;
  verifiedReinspectionId?: string | null;
  resolutionReference?: string;
}

export interface QualityInspection {
  id: string;
  batchId: string | null;
  productId: string;
  standardReferenceId: string | null;
  inspectionDate: string;
  inspectorName: string;
  hygieneCheck: InspectionChecklistOutcome;
  packagingCheck: InspectionChecklistOutcome;
  storageObservation: InspectionChecklistOutcome;
  labelCompleteness: InspectionChecklistOutcome;
  traceabilityCompleteness: InspectionChecklistOutcome;
  labTestSummary: string;
  overallStatus: BatchQualityStatus;
  verificationState:
    | 'user_recorded'
    | 'missing_evidence'
    | 'verified_reference'
    | 'pending_professional_review';
  notes: string;
  correctiveActions: CorrectiveAction[];
  lifecycleState?: 'active' | 'voided' | 'superseded';
  voidedAt?: string | null;
  voidReason?: string;
  supersededByInspectionId?: string | null;
  correctionHistory?: CorrectionRecord[];
  isDemo?: boolean;
  createdAt: string;
}

export interface StorageInstruction {
  id: string;
  productId: string;
  temperatureRange: string;
  humidityRange: string;
  lightAndPackagingNotes: string;
  referenceSource: string;
  verificationStatus: VerificationStatus;
  lastUpdated: string;
  lifecycleState?: 'active' | 'archived';
  archivedAt?: string | null;
  archiveReason?: string;
  correctionHistory?: CorrectionRecord[];
  isDemo?: boolean;
}

export interface NutritionCalculationItemInput {
  id: string;
  product: Product;
  quantity: number;
  unit: WeightUnit;
}

export interface NutrientBreakdown {
  energyKcal: number | null;
  energyKj: number | null;
  proteinG: number | null;
  carbohydratesG: number | null;
  totalFatG: number | null;
  saturatedFatG: number | null;
  sugarG: number | null;
  dietaryFiberG: number | null;
  sodiumMg: number | null;
}

export interface NutritionCalculation {
  ok: boolean;
  errorCode?:
    | 'NEGATIVE_OR_ZERO_QUANTITY'
    | 'INCOMPATIBLE_UNIT_WITHOUT_DENSITY'
    | 'MISSING_NUTRITION_DATA'
    | 'EMPTY_RECIPE';
  errorMessageAr?: string;
  errorMessageEn?: string;
  total: NutrientBreakdown;
  perServing: NutrientBreakdown;
  servingsCount: number;
  missingFields: (keyof NutrientBreakdown)[];
  dataSources: string[];
  hasEstimatedOrPartialData: boolean;
}

export interface ApplicationSettings {
  language: Language;
  expiryWarningDays: number;
  manufacturingVideoPath: string;
  organizationName: string;
  demoModeEnabled: boolean;
}

export type PersistenceErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'QUOTA_EXCEEDED'
  | 'SECURITY_ERROR'
  | 'SERIALIZATION_FAILED'
  | 'READ_FAILED'
  | 'WRITE_FAILED'
  | 'INVALID_JSON'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'CORRUPTED_SCHEMA'
  | 'BACKUP_PRESERVATION_FAILED'
  | 'EXTERNAL_MODIFICATION_DETECTED'
  | 'OPERATIONAL_RECORDS_PROTECTED'
  | 'IMPORT_CONFIRMATION_REQUIRED'
  | 'RECOVERY_MODE_READ_ONLY'
  | 'UNKNOWN_COMMIT_OUTCOME'
  | 'EMPTY_PAYLOAD'
  | 'INVALID_ENVELOPE'
  | 'REVISION_OVERFLOW';

export interface StorageEnvelope {
  storageFormatVersion: number;
  revision: number;
  database: FoodTraceDatabase;
  integrityMetadata?: {
    fingerprint: string;
    timestamp: string;
    serializedBytes: number;
  };
}

export interface PersistenceSuccess<T> {
  ok: true;
  data: T;
  revision: number;
  fingerprint: string;
  serializedBytes: number;
  timestamp: string;
}

export interface PersistenceFailure {
  ok: false;
  code: PersistenceErrorCode;
  messageAr: string;
  messageEn: string;
  cause?: unknown;
}

export type PersistenceResult<T> = PersistenceSuccess<T> | PersistenceFailure;

export type StorageRecoveryMode =
  | 'none'
  | 'invalid_json'
  | 'unsupported_schema_version'
  | 'corrupted_schema'
  | 'storage_unavailable';

export interface StorageRecoveryInfo {
  recoveredFromCorruption: boolean;
  readOnlyRecoveryMode: boolean;
  recoveryMode: StorageRecoveryMode;
  storageAvailable: boolean;
  rawStoredDataPreserved: boolean;
  corruptedTimestamp?: string;
  detectedSchemaVersion?: number;
  backupPreservationFailed?: boolean;
  message?: string;
  messageAr?: string;
  messageEn?: string;
}

export interface BackupImportCounts {
  products: number;
  batches: number;
  standards: number;
  inspections: number;
  storageInstructions: number;
  auditEvents: number;
}

export interface BackupImportPreview {
  valid: boolean;
  errorCode?: PersistenceErrorCode;
  errorMessageAr?: string;
  errorMessageEn?: string;
  sourceSchemaVersion?: number;
  incomingCounts?: BackupImportCounts;
  existingCounts: BackupImportCounts;
  existingHasOperationalData: boolean;
  requiresReplacementConfirmation: boolean;
  conflicts: {
    duplicateProductIds: string[];
    duplicateBatchIds: string[];
    duplicateBatchNumbers: string[];
    duplicateStandardIds: string[];
    duplicateInspectionIds: string[];
    existingOperationalCount: number;
    existingAuditEventsCount: number;
  };
}

export interface PersistenceStatusState {
  status:
    | 'idle'
    | 'saved'
    | 'error'
    | 'external_conflict'
    | 'reconciliation_required'
    | 'storage_unavailable'
    | 'recovery_read_only';
  code?: PersistenceErrorCode;
  messageAr?: string;
  messageEn?: string;
  timestamp?: string;
  canRetry?: boolean;
}

export type AuditEntityType =
  | 'product'
  | 'batch'
  | 'distribution'
  | 'inspection'
  | 'corrective_action'
  | 'standard'
  | 'storage_instruction'
  | 'settings'
  | 'database'
  | 'material_lot'
  | 'material_inspection';

export type AuditOperationType =
  | 'create'
  | 'correct'
  | 'archive'
  | 'restore'
  | 'void'
  | 'supersede'
  | 'ca_update'
  | 'settings_update'
  | 'demo_load'
  | 'demo_clear'
  | 'backup_import'
  | 'reset_blocked'
  | 'recovery_reset'
  | 'recovery_replace';

export interface AuditEvent {
  id: string;
  timestamp: string;
  entityType: AuditEntityType;
  entityId: string;
  operationType: AuditOperationType;
  actorStatus: 'local_unverified';
  actorLabel: string;
  reason?: string;
  changes?: CorrectionChange[];
  schemaVersion: number;
}

export interface MigrationMetadata {
  migratedFromVersion?: number;
  migratedAt?: string;
  hasLegacyRecordsWithoutCompleteAudit?: boolean;
}

export interface FoodTraceDatabase {
  schemaVersion: number;
  products: Product[];
  batches: Batch[];
  standards: StandardReference[];
  inspections: QualityInspection[];
  storageInstructions: StorageInstruction[];
  settings: ApplicationSettings;
  auditTrail?: AuditEvent[];
  migrationMetadata?: MigrationMetadata;
}
