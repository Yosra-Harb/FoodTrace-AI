import { QualityStateProtectionError } from './batchTransactionService';
import type { InspectionChecklistOutcome } from '../../src/types';

export const INTERNAL_MATERIAL_POLICY_VERSION = '2026.1' as const;
export const INTERNAL_POLICY_PROVENANCE = 'internal_application_policy' as const;
export const NO_SUITABLE_POLICY_PROVENANCE = 'no_suitable_policy' as const;

export const INTERNAL_MATERIAL_POLICY_DISCLAIMER_AR =
  'تنبيه: تعتمد هذه السياسة الداخلية للتحقق المبدئي على قواعد التطبيق الداخلية فقط، ولا تمثل مواصفة تنظيمية رسمية أو شهادة سلامة غذائية.';
export const INTERNAL_MATERIAL_POLICY_DISCLAIMER_EN =
  'Notice: This versioned internal receiving inspection policy enforces application-level checks only and is NOT an official regulatory standard or food safety certification.';

export type MaterialPolicyProvenance =
  | typeof INTERNAL_POLICY_PROVENANCE
  | typeof NO_SUITABLE_POLICY_PROVENANCE;

export type RequirementKind = 'policy_mandatory' | 'supplemental';

export type MandatoryCheckFieldName =
  | 'visualAndPhysicalCheck'
  | 'packagingAndSealCheck'
  | 'storageAndTemperatureCheck'
  | 'documentationAndCoaCheck'
  | 'traceabilityLabelCheck';

export const ALL_MANDATORY_MATERIAL_CHECK_FIELDS: readonly MandatoryCheckFieldName[] = Object.freeze([
  'visualAndPhysicalCheck',
  'packagingAndSealCheck',
  'storageAndTemperatureCheck',
  'documentationAndCoaCheck',
  'traceabilityLabelCheck',
] as const);

export interface InternalPolicyRequirementDefinition {
  id: string;
  domain: 'visual_physical' | 'coa_documentation';
  title: string;
  acceptanceCriteria: string;
  mandatory: true;
}

export interface InternalMaterialInspectionPolicy {
  policyId: string;
  policyVersion: string;
  category: string;
  policyProvenance: typeof INTERNAL_POLICY_PROVENANCE;
  isOfficialRegulatoryStandard: false;
  certifiesFoodSafety: false;
  disclaimerAr: string;
  disclaimerEn: string;
  mandatoryCheckFields: readonly MandatoryCheckFieldName[];
  mandatoryRequirements: readonly InternalPolicyRequirementDefinition[];
}

export interface PolicyRequirementCandidate {
  id: string;
  title?: string;
  acceptanceCriteria?: string;
  mandatory?: boolean;
  requirementKind?: RequirementKind;
  outcome: InspectionChecklistOutcome;
  evidenceNote?: string;
  policyId?: string | null;
  policyVersion?: string | null;
  policyProvenance?: MaterialPolicyProvenance;
}

export interface CanonicalPolicyRequirementRecord {
  id: string;
  title: string;
  acceptanceCriteria: string;
  mandatory: boolean;
  requirementKind: RequirementKind;
  outcome: InspectionChecklistOutcome;
  evidenceNote?: string;
  policyId: string | null;
  policyVersion: string | null;
  policyProvenance: MaterialPolicyProvenance;
}

export interface InternalInspectionPolicyAssessment {
  policyId: string | null;
  policyVersion: string | null;
  policyProvenance: MaterialPolicyProvenance;
  isOfficialRegulatoryStandard: false;
  certifiesFoodSafety: false;
  appliedCategory: string;
  requiresReviewDueToMissingPolicy: boolean;
  mandatoryRequirementIds: string[];
  mandatoryRequirements: CanonicalPolicyRequirementRecord[];
  supplementalRequirements: CanonicalPolicyRequirementRecord[];
  disclaimerAr: string;
  disclaimerEn: string;
}

export type PolicyResolutionResult =
  | {
      found: true;
      policy: InternalMaterialInspectionPolicy;
    }
  | {
      found: false;
      reason: 'NO_SUITABLE_POLICY';
      category: string;
      policyProvenance: typeof NO_SUITABLE_POLICY_PROVENANCE;
      isOfficialRegulatoryStandard: false;
      certifiesFoodSafety: false;
    };

const FORBIDDEN_INHERITED_REGISTRY_KEYS = new Set<string>([
  'constructor',
  '__proto__',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

function isInheritedPrototypeKey(candidate: string): boolean {
  const trimmed = candidate.trim();
  const normalized = trimmed.toLowerCase();
  if (!trimmed) return false;
  return (
    FORBIDDEN_INHERITED_REGISTRY_KEYS.has(normalized) ||
    Object.prototype.hasOwnProperty.call(Object.prototype, trimmed) ||
    Object.prototype.hasOwnProperty.call(Object.prototype, normalized)
  );
}

function buildCategoryPolicy(
  category: string,
  policyId: string,
  visualCriteria: string,
  coaCriteria: string
): InternalMaterialInspectionPolicy {
  return Object.freeze({
    policyId,
    policyVersion: INTERNAL_MATERIAL_POLICY_VERSION,
    category,
    policyProvenance: INTERNAL_POLICY_PROVENANCE,
    isOfficialRegulatoryStandard: false as const,
    certifiesFoodSafety: false as const,
    disclaimerAr: INTERNAL_MATERIAL_POLICY_DISCLAIMER_AR,
    disclaimerEn: INTERNAL_MATERIAL_POLICY_DISCLAIMER_EN,
    mandatoryCheckFields: ALL_MANDATORY_MATERIAL_CHECK_FIELDS,
    mandatoryRequirements: Object.freeze([
      Object.freeze({
        id: `${policyId}-VIS`,
        domain: 'visual_physical' as const,
        title: `Internal visual and physical receiving check (${category})`,
        acceptanceCriteria: visualCriteria,
        mandatory: true as const,
      }),
      Object.freeze({
        id: `${policyId}-COA`,
        domain: 'coa_documentation' as const,
        title: `Internal supplier COA and lot label match (${category})`,
        acceptanceCriteria: coaCriteria,
        mandatory: true as const,
      }),
    ]),
  });
}

const RAW_POLICIES_MAP: Record<string, InternalMaterialInspectionPolicy> = Object.assign(
  Object.create(null) as Record<string, InternalMaterialInspectionPolicy>,
  {
    seeds: buildCategoryPolicy(
      'seeds',
      'INT-MAT-SEEDS-V1',
      'Clean dry seeds free from pests, mold, moisture clumping, and foreign matter',
      'Supplier COA and lot number match incoming seed container labels'
    ),
    grains_legumes: buildCategoryPolicy(
      'grains_legumes',
      'INT-MAT-GRAINS-V1',
      'Dry intact grains/legumes with no insect damage, moisture spoilage, or foreign matter',
      'Supplier COA and lot identity match incoming bag/silo labels'
    ),
    olive_oil: buildCategoryPolicy(
      'olive_oil',
      'INT-MAT-OILS-V1',
      'Sealed food-grade oil containers with normal clarity/aroma and intact tamper seals',
      'Supplier lot COA and extraction/lot label match container markings'
    ),
    dairy: buildCategoryPolicy(
      'dairy',
      'INT-MAT-DAIRY-V1',
      'Intact chilled/sealed dairy ingredient packaging with no off-odor or leakage',
      'Supplier COA and cold-chain lot documentation match container labels'
    ),
    bakery: buildCategoryPolicy(
      'bakery',
      'INT-MAT-BAKERY-V1',
      'Dry uncontaminated baking ingredients with intact packaging seals',
      'Supplier COA and lot traceability match incoming container labels'
    ),
    juices: buildCategoryPolicy(
      'juices',
      'INT-MAT-JUICES-V1',
      'Intact aseptic/chilled concentrate packaging with no swelling or leaks',
      'Supplier COA and lot number match container labels'
    ),
    agricultural: buildCategoryPolicy(
      'agricultural',
      'INT-MAT-AGRI-V1',
      'Sound agricultural raw material free from rot, pests, and soil contamination',
      'Supplier origin/lot documentation matches incoming consignment labels'
    ),
    spices: buildCategoryPolicy(
      'spices',
      'INT-MAT-SPICES-V1',
      'Dry aromatic spices free from clumping, pests, and foreign debris',
      'Supplier COA and lot number match incoming spice packaging'
    ),
    sweeteners: buildCategoryPolicy(
      'sweeteners',
      'INT-MAT-SWEET-V1',
      'Clean un-caked sweetener with intact moisture-barrier packaging',
      'Supplier COA and lot number match container labels'
    ),
    nuts: buildCategoryPolicy(
      'nuts',
      'INT-MAT-NUTS-V1',
      'Clean dry kernels free from mold, rancidity, and insect infestation',
      'Supplier COA and lot number match container labels'
    ),
    packaging: buildCategoryPolicy(
      'packaging',
      'INT-MAT-PKG-V1',
      'Clean undamaged food-contact packaging free from odor or contamination',
      'Supplier compliance declaration and lot code match pallet labels'
    ),
  }
);

/**
 * Server-controlled, versioned internal receiving inspection policy registry.
 * Null-prototype frozen map preventing prototype chain lookups (`constructor`,
 * `__proto__`, `toString`, etc.) and requiring explicit review for unmapped categories.
 */
export const INTERNAL_MATERIAL_INSPECTION_POLICIES: Readonly<
  Record<string, InternalMaterialInspectionPolicy>
> = Object.freeze(RAW_POLICIES_MAP);

export function resolveInternalMaterialInspectionPolicy(
  rawCategory: string | null | undefined
): PolicyResolutionResult {
  if (typeof rawCategory === 'string' && isInheritedPrototypeKey(rawCategory)) {
    throw new QualityStateProtectionError(
      `تصنيف المادة "${rawCategory.trim()}" يمثل خاصية كائن موروثة غير مصرح بها في سجل السياسات.`,
      `Inherited prototype property key "${rawCategory.trim()}" is forbidden in the internal inspection policy registry.`
    );
  }

  const normalized = typeof rawCategory === 'string' ? rawCategory.trim().toLowerCase() : '';
  const policy =
    normalized && Object.hasOwn(INTERNAL_MATERIAL_INSPECTION_POLICIES, normalized)
      ? INTERNAL_MATERIAL_INSPECTION_POLICIES[normalized]
      : undefined;

  if (!policy) {
    return {
      found: false,
      reason: 'NO_SUITABLE_POLICY',
      category: normalized || 'unknown',
      policyProvenance: NO_SUITABLE_POLICY_PROVENANCE,
      isOfficialRegulatoryStandard: false,
      certifiesFoodSafety: false,
    };
  }

  return {
    found: true,
    policy,
  };
}

export function assertNoCallerPolicyTampering(rawInput: unknown): void {
  if (typeof rawInput !== 'object' || rawInput === null) {
    return;
  }
  const record = rawInput as Record<string, unknown>;
  for (const forbiddenField of [
    'policyOverride',
    'skipMandatoryChecks',
    'skipMandatoryRequirements',
    'skipPolicyValidation',
    'allowOptionalChecks',
    'weakenedRequirements',
    'bypassPolicy',
    'officialStandardCode',
    'regulatoryApproval',
  ]) {
    if (forbiddenField in record && record[forbiddenField] !== undefined) {
      throw new QualityStateProtectionError(
        `لا يمكن تجاوز أو إضعاف سياسة الفحص الداخلية عبر الحقل "${forbiddenField}".`,
        `Caller-supplied policy bypass/weakening field "${forbiddenField}" is forbidden; internal inspection policies are strictly server-controlled.`
      );
    }
  }
}

export function validateAndEnforceMaterialInspectionPolicy(params: {
  requirements: PolicyRequirementCandidate[];
  policyResolution: PolicyResolutionResult;
  requestedPolicyId?: string;
  requestedPolicyVersion?: string;
}): {
  assessment: InternalInspectionPolicyAssessment;
  enforcedRequirements: CanonicalPolicyRequirementRecord[];
} {
  const { requirements, policyResolution, requestedPolicyId, requestedPolicyVersion } = params;

  // Defense in depth: TypeScript types are erased at runtime. Reject malformed
  // requirement evidence even when this policy is invoked outside the Zod service boundary.
  if (!Array.isArray(requirements)) {
    throw new QualityStateProtectionError('قائمة متطلبات الفحص غير صالحة.', 'Inspection requirements must be an array.');
  }
  for (const req of requirements) {
    if (!req || typeof req !== 'object' || typeof req.id !== 'string' ||
        !['pass', 'fail', 'not_checked', 'na'].includes(req.outcome) ||
        (req.requirementKind !== undefined && req.requirementKind !== 'policy_mandatory' && req.requirementKind !== 'supplemental') ||
        (req.mandatory !== undefined && typeof req.mandatory !== 'boolean') ||
        (req.title !== undefined && typeof req.title !== 'string') ||
        (req.acceptanceCriteria !== undefined && typeof req.acceptanceCriteria !== 'string') ||
        (req.evidenceNote !== undefined && typeof req.evidenceNote !== 'string') ||
        (req.policyProvenance !== undefined && req.policyProvenance !== INTERNAL_POLICY_PROVENANCE && req.policyProvenance !== NO_SUITABLE_POLICY_PROVENANCE)) {
      throw new QualityStateProtectionError('بيانات متطلب الفحص غير صالحة.', 'Invalid inspection requirement evidence or metadata.');
    }
  }

  // Reject duplicate requirement IDs & inherited prototype IDs upfront
  const seenNormalizedIds = new Set<string>();
  for (const req of requirements) {
    const trimmedId = req.id.trim();
    if (!trimmedId) {
      throw new QualityStateProtectionError(
        'معرف متطلب الفحص مطلوب ولا يمكن أن يكون فارغًا.',
        'Inspection requirement ID must be a non-empty string.'
      );
    }
    if (isInheritedPrototypeKey(trimmedId)) {
      throw new QualityStateProtectionError(
        `معرف متطلب الفحص "${trimmedId}" يمثل خاصية كائن موروثة غير مسموح بها.`,
        `Inherited prototype property key "${trimmedId}" cannot be used as an inspection requirement ID.`
      );
    }
    const lowerKey = trimmedId.toLowerCase();
    if (seenNormalizedIds.has(lowerKey)) {
      throw new QualityStateProtectionError(
        `معرف متطلب الفحص "${trimmedId}" مكرر داخل نفس سجل الفحص.`,
        `Duplicate requirement ID "${trimmedId}" within inspection requirements.`
      );
    }
    seenNormalizedIds.add(lowerKey);
  }

  if (!policyResolution.found) {
    if (requestedPolicyId !== undefined || requestedPolicyVersion !== undefined) {
      throw new QualityStateProtectionError(
        `لا توجد سياسة فحص داخلية مناسبة لتصنيف المادة "${policyResolution.category}"؛ لا يمكن فرض معرف سياسة مخصص.`,
        `No suitable internal inspection policy exists for raw material category "${policyResolution.category}"; caller-supplied policy selection is rejected.`
      );
    }

    const mandatoryRequirements: CanonicalPolicyRequirementRecord[] = [];
    const supplementalRequirements: CanonicalPolicyRequirementRecord[] = [];

    for (const req of requirements) {
      const trimmedId = req.id.trim();
      const isSupplemental = req.requirementKind === 'supplemental';

      if (req.policyId !== undefined && req.policyId !== null) {
        throw new QualityStateProtectionError(
          `لا يمكن ربط المتطلب "${trimmedId}" بمعرف سياسة "${req.policyId}" عند عدم وجود سياسة مناسبة.`,
          `Requirement "${trimmedId}" cannot reference policyId "${req.policyId}" when no suitable internal policy exists.`
        );
      }
      if (req.policyVersion !== undefined && req.policyVersion !== null) {
        throw new QualityStateProtectionError(
          `لا يمكن ربط المتطلب "${trimmedId}" بإصدار سياسة "${req.policyVersion}" عند عدم وجود سياسة مناسبة.`,
          `Requirement "${trimmedId}" cannot reference policyVersion "${req.policyVersion}" when no suitable internal policy exists.`
        );
      }
      if (req.policyProvenance && req.policyProvenance !== NO_SUITABLE_POLICY_PROVENANCE) {
        throw new QualityStateProtectionError(
          `مصدر السياسة المرفق في المتطلب "${trimmedId}" لا يطابق عدم وجود سياسة مناسبة.`,
          `Requirement "${trimmedId}" policyProvenance contradicts no_suitable_policy resolution.`
        );
      }

      if (isSupplemental) {
        if (req.mandatory === true) {
          throw new QualityStateProtectionError(
            `المتطلب التكميلي "${trimmedId}" يجب أن يُحفظ كمتطلب غير إلزامي منفصل.`,
            `Supplemental requirement "${trimmedId}" must not declare mandatory=true.`
          );
        }
        const title = req.title?.trim() ?? '';
        const criteria = req.acceptanceCriteria?.trim() ?? '';
        if (title.length < 2 || criteria.length < 3) {
          throw new QualityStateProtectionError(
            `يلزم توثيق عنوان ومعايير قبول المتطلب التكميلي "${trimmedId}".`,
            `Supplemental requirement "${trimmedId}" requires explicit title and acceptanceCriteria.`
          );
        }
        supplementalRequirements.push({
          id: trimmedId,
          title,
          acceptanceCriteria: criteria,
          mandatory: false,
          requirementKind: 'supplemental',
          outcome: req.outcome,
          ...(req.evidenceNote?.trim() ? { evidenceNote: req.evidenceNote.trim() } : {}),
          policyId: null,
          policyVersion: null,
          policyProvenance: NO_SUITABLE_POLICY_PROVENANCE,
        });
      } else {
        if (req.mandatory === false) {
          throw new QualityStateProtectionError(
            `لا يمكن إضعاف متطلب الفحص الإلزامي "${trimmedId}" بتعيين mandatory=false.`,
            `Mandatory inspection requirement "${trimmedId}" cannot be weakened with mandatory=false.`
          );
        }
        const title = req.title?.trim() || `Unmapped review requirement (${trimmedId})`;
        const criteria =
          req.acceptanceCriteria?.trim() ||
          `Manual QA review required: no internal policy registered for category "${policyResolution.category}"`;
        mandatoryRequirements.push({
          id: trimmedId,
          title,
          acceptanceCriteria: criteria,
          mandatory: true,
          requirementKind: 'policy_mandatory',
          outcome: req.outcome,
          ...(req.evidenceNote?.trim() ? { evidenceNote: req.evidenceNote.trim() } : {}),
          policyId: null,
          policyVersion: null,
          policyProvenance: NO_SUITABLE_POLICY_PROVENANCE,
        });
      }
    }

    if (mandatoryRequirements.length === 0) {
      throw new QualityStateProtectionError(
        'يجب أن يتضمن الفحص متطلبات مراجعة إلزامية ولا يمكن استبدالها بمتطلبات تكميلية فقط.',
        'Inspection cannot replace mandatory review checks with supplemental-only items.'
      );
    }

    const enforcedRequirements = [...mandatoryRequirements, ...supplementalRequirements];

    return {
      assessment: {
        policyId: null,
        policyVersion: null,
        policyProvenance: NO_SUITABLE_POLICY_PROVENANCE,
        isOfficialRegulatoryStandard: false,
        certifiesFoodSafety: false,
        appliedCategory: policyResolution.category,
        requiresReviewDueToMissingPolicy: true,
        mandatoryRequirementIds: mandatoryRequirements.map((r) => r.id),
        mandatoryRequirements,
        supplementalRequirements,
        disclaimerAr: INTERNAL_MATERIAL_POLICY_DISCLAIMER_AR,
        disclaimerEn: INTERNAL_MATERIAL_POLICY_DISCLAIMER_EN,
      },
      enforcedRequirements,
    };
  }

  // Mapped category with server-owned canonical policy
  const policy = policyResolution.policy;

  if (requestedPolicyId !== undefined && requestedPolicyId.trim() !== policy.policyId) {
    throw new QualityStateProtectionError(
      `معرف سياسة الفحص "${requestedPolicyId}" لا يطابق السياسة المعتمدة من الخادم (${policy.policyId}).`,
      `Caller-supplied policyId "${requestedPolicyId}" does not match server policy "${policy.policyId}" for category "${policy.category}".`
    );
  }
  if (
    requestedPolicyVersion !== undefined &&
    requestedPolicyVersion.trim() !== policy.policyVersion
  ) {
    throw new QualityStateProtectionError(
      `إصدار سياسة الفحص "${requestedPolicyVersion}" لا يطابق الإصدار المعتمد من الخادم (${policy.policyVersion}).`,
      `Caller-supplied policyVersion "${requestedPolicyVersion}" does not match active server policy version "${policy.policyVersion}".`
    );
  }

  const canonicalById = new Map<string, InternalPolicyRequirementDefinition>(
    policy.mandatoryRequirements.map((r) => [r.id, r])
  );
  const canonicalLowerById = new Map<string, InternalPolicyRequirementDefinition>(
    policy.mandatoryRequirements.map((r) => [r.id.toLowerCase(), r])
  );

  const matchedMandatoryById = new Map<string, CanonicalPolicyRequirementRecord>();
  const supplementalRequirements: CanonicalPolicyRequirementRecord[] = [];

  for (const req of requirements) {
    const trimmedId = req.id.trim();
    if (req.policyProvenance && req.policyProvenance !== INTERNAL_POLICY_PROVENANCE) {
      throw new QualityStateProtectionError(
        `مصدر السياسة المرفق في المتطلب "${trimmedId}" لا يطابق مصدر السياسة المحسوب من الخادم.`,
        `Requirement "${trimmedId}" policyProvenance contradicts server-resolved policy provenance.`
      );
    }
    if (req.policyId !== undefined && req.policyId !== policy.policyId) {
      throw new QualityStateProtectionError(
        `معرف السياسة المرفق في المتطلب "${trimmedId}" لا يطابق السياسة المعتمدة من الخادم (${policy.policyId}).`,
        `Requirement "${trimmedId}" policyId contradicts server-resolved policy "${policy.policyId}".`
      );
    }
    if (req.policyVersion !== undefined && req.policyVersion !== policy.policyVersion) {
      throw new QualityStateProtectionError(
        `إصدار السياسة المرفق في المتطلب "${trimmedId}" لا يطابق الإصدار المعتمد من الخادم (${policy.policyVersion}).`,
        `Requirement "${trimmedId}" policyVersion contradicts server-resolved policy version "${policy.policyVersion}".`
      );
    }

    const canonical = canonicalById.get(trimmedId);
    if (canonical) {
      if (req.requirementKind === 'supplemental') {
        throw new QualityStateProtectionError(
          `لا يمكن تصنيف متطلب السياسة الإلزامي "${canonical.id}" كمتطلب تكميلي.`,
          `Server-mandated policy requirement "${canonical.id}" cannot be downgraded to requirementKind="supplemental".`
        );
      }
      if (req.mandatory === false) {
        throw new QualityStateProtectionError(
          `لا يمكن إضعاف متطلب الفحص الإلزامي "${canonical.id}" بتعيين mandatory=false.`,
          `Mandatory policy requirement "${canonical.id}" cannot be downgraded with mandatory=false.`
        );
      }
      if (req.title !== undefined && req.title.trim() !== canonical.title) {
        throw new QualityStateProtectionError(
          `عنوان متطلب السياسة الإلزامي "${canonical.id}" مملوك للخادم ولا يمكن تعديله أو استبداله.`,
          `Mandatory policy requirement "${canonical.id}" title is server-owned and cannot be altered or substituted.`
        );
      }
      if (
        req.acceptanceCriteria !== undefined &&
        req.acceptanceCriteria.trim() !== canonical.acceptanceCriteria
      ) {
        throw new QualityStateProtectionError(
          `معايير قبول المتطلب الإلزامي "${canonical.id}" مملوكة للخادم ولا يمكن تعديلها.`,
          `Acceptance criteria for mandatory policy requirement "${canonical.id}" are server-owned and cannot be altered.`
        );
      }

      matchedMandatoryById.set(canonical.id, {
        id: canonical.id,
        title: canonical.title,
        acceptanceCriteria: canonical.acceptanceCriteria,
        mandatory: true,
        requirementKind: 'policy_mandatory',
        outcome: req.outcome,
        ...(req.evidenceNote?.trim() ? { evidenceNote: req.evidenceNote.trim() } : {}),
        policyId: policy.policyId,
        policyVersion: policy.policyVersion,
        policyProvenance: INTERNAL_POLICY_PROVENANCE,
      });
      continue;
    }

    // Reject case-variant attempts against canonical policy requirement IDs
    const caseCollision = canonicalLowerById.get(trimmedId.toLowerCase());
    if (caseCollision) {
      throw new QualityStateProtectionError(
        `معرف متطلب السياسة "${trimmedId}" يجب أن يطابق المعرف الرسمي "${caseCollision.id}" تمامًا.`,
        `Requirement ID "${trimmedId}" must match canonical server policy ID "${caseCollision.id}" exactly.`
      );
    }

    // Any non-canonical ID MUST be explicitly identified as supplemental;
    // otherwise it is an unauthorized substituted/generic mandatory requirement.
    if (req.requirementKind !== 'supplemental') {
      throw new QualityStateProtectionError(
        `متطلب الفحص "${trimmedId}" غير معتمد كمتطلب إلزامي ضمن السياسة "${policy.policyId}"؛ لا يمكن استبدال المتطلبات الإلزامية المحددة في الخادم.`,
        `Substituted or unrecognized mandatory requirement ID "${trimmedId}" is forbidden under policy "${policy.policyId}"; only exact canonical server requirement IDs are permitted for mandatory checks, and extra checks must be explicitly marked requirementKind="supplemental".`
      );
    }

    if (req.mandatory === true) {
      throw new QualityStateProtectionError(
        `المتطلب التكميلي "${trimmedId}" لا يمكن أن يعلن mandatory=true أو يحل محل متطلبات السياسة.`,
        `Supplemental inspection requirement "${trimmedId}" must have mandatory=false and cannot masquerade as a server-owned policy mandatory requirement.`
      );
    }

    const suppTitle = req.title?.trim() ?? '';
    const suppCriteria = req.acceptanceCriteria?.trim() ?? '';
    if (suppTitle.length < 2 || suppCriteria.length < 3) {
      throw new QualityStateProtectionError(
        `يلزم توثيق عنوان ومعايير قبول المتطلب التكميلي "${trimmedId}".`,
        `Supplemental inspection requirement "${trimmedId}" requires explicit title and acceptanceCriteria.`
      );
    }

    supplementalRequirements.push({
      id: trimmedId,
      title: suppTitle,
      acceptanceCriteria: suppCriteria,
      mandatory: false,
      requirementKind: 'supplemental',
      outcome: req.outcome,
      ...(req.evidenceNote?.trim() ? { evidenceNote: req.evidenceNote.trim() } : {}),
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      policyProvenance: INTERNAL_POLICY_PROVENANCE,
    });
  }

  // Ensure EVERY independent mandatory policy requirement ID is present (no omissions or consolidation)
  const missingMandatoryIds = policy.mandatoryRequirements
    .filter((canonical) => !matchedMandatoryById.has(canonical.id))
    .map((canonical) => canonical.id);

  if (missingMandatoryIds.length > 0) {
    throw new QualityStateProtectionError(
      `متطلبات السياسة الإلزامية المفقودة في الفحص: ${missingMandatoryIds.join('، ')}؛ لا يمكن دمجها أو استبدالها بمتطلب واحد.`,
      `Missing required canonical policy requirement ID(s) for policy "${policy.policyId}": ${missingMandatoryIds.join(', ')}. One requirement cannot omit or replace multiple independent mandatory policy requirements.`
    );
  }

  // Server-owned canonical order
  const mandatoryRequirements = policy.mandatoryRequirements.map(
    (canonical) => matchedMandatoryById.get(canonical.id)!
  );
  const enforcedRequirements = [...mandatoryRequirements, ...supplementalRequirements];

  return {
    assessment: {
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      policyProvenance: INTERNAL_POLICY_PROVENANCE,
      isOfficialRegulatoryStandard: false,
      certifiesFoodSafety: false,
      appliedCategory: policy.category,
      requiresReviewDueToMissingPolicy: false,
      mandatoryRequirementIds: mandatoryRequirements.map((r) => r.id),
      mandatoryRequirements,
      supplementalRequirements,
      disclaimerAr: policy.disclaimerAr,
      disclaimerEn: policy.disclaimerEn,
    },
    enforcedRequirements,
  };
}
