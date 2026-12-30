/* Exported FP05C-R1 synthetic fixture; do not replace with operational data. */
globalThis.FoodTraceSnapshot = {
  "schemaVersion": "FP05C-v1",
  "mode": "DEMONSTRATION",
  "dataLabel": "DEMONSTRATION DATA — NOT LIVE OPERATIONAL DATA",
  "source": "COMPUTED_FROM_SYNTHETIC_CSV",
  "factories": [
    {
      "factoryId": "DEMO-A",
      "sector": "TAHINI"
    },
    {
      "factoryId": "DEMO-B",
      "sector": "BAKERY"
    },
    {
      "factoryId": "DEMO-C",
      "sector": "DAIRY"
    },
    {
      "factoryId": "DEMO-D",
      "sector": "PACKAGED"
    },
    {
      "factoryId": "DEMO-E",
      "sector": "JUICE"
    }
  ],
  "imports": [
    {
      "factoryId": "DEMO-A",
      "acceptedRows": 1,
      "duplicateRows": 0,
      "fileSha256": "c87eaa168eb31f11f52f0a5fbd85e8c3e0c688d2298aab5acb5f5258325f5d3e"
    },
    {
      "factoryId": "DEMO-B",
      "acceptedRows": 1,
      "duplicateRows": 1,
      "fileSha256": "5ab78f9563db37eb28a77af1a9c2a6007d7f17647c81801814c4fc94cd3d9a37"
    },
    {
      "factoryId": "DEMO-C",
      "acceptedRows": 1,
      "duplicateRows": 0,
      "fileSha256": "03a292e5e28326584d64d8a1267a561bc2f817ea037370eefc2afeb540738c93"
    },
    {
      "factoryId": "DEMO-D",
      "acceptedRows": 1,
      "duplicateRows": 0,
      "fileSha256": "3c96242a81e594f53f26cf8e65c082d25d25f6e7b57d065f858914516e0423be"
    },
    {
      "factoryId": "DEMO-E",
      "acceptedRows": 1,
      "duplicateRows": 0,
      "fileSha256": "198f71e3cadc08d77c24cb902f7f9350ec9eb8cc22cfe6ee0e30afc3c79b444a"
    }
  ],
  "metrics": {
    "participatingFactories": 5,
    "acceptedEvidenceRows": 5,
    "duplicateImportRows": 1,
    "reviewCases": 3,
    "promptReviewCases": 2,
    "collectiveCandidateCases": 1,
    "unresolvedMappingCount": 0
  },
  "plan": {
    "status": "REVIEW_ONLY",
    "version": "FP04A-v1",
    "interventions": [
      {
        "canonicalLotId": "DEMO-LOT-1",
        "canonicalAssayId": "DEMO-ASSAY",
        "signalState": "REVIEW_COLLECTIVE_CANDIDATE",
        "reviewPriority": "PROMPT_REVIEW",
        "actions": [
          "VERIFY_ORIGINAL_LAB_REPORT",
          "CHECK_ACTUAL_LOT_EXPOSURE",
          "ASSESS_INDEPENDENCE",
          "PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST"
        ],
        "evidence": {
          "canonicalLotId": "DEMO-LOT-1",
          "canonicalAssayId": "DEMO-ASSAY",
          "state": "REVIEW_COLLECTIVE_CANDIDATE",
          "records": 2,
          "detectedRecords": 2,
          "notDetectedRecords": 0,
          "inconclusiveRecords": 0,
          "reportingFactoryCount": 2,
          "detectingFactoryCount": 2,
          "distinctDetectedLabIds": 2,
          "distinctDetectedReportKeys": 2,
          "distinctDetectedSampleIds": 2,
          "hasDistinctCandidatePair": true,
          "trust": "UNVERIFIED_IMPORT_ONLY",
          "recommendedAction": "VERIFY_LAB_REPORTS_AND_EXPOSURE"
        },
        "status": "PROPOSED_FOR_HUMAN_REVIEW"
      },
      {
        "canonicalLotId": "DEMO-LOT-2",
        "canonicalAssayId": "DEMO-ASSAY",
        "signalState": "REVIEW_MIXED_RESULTS",
        "reviewPriority": "PROMPT_REVIEW",
        "actions": [
          "VERIFY_ORIGINAL_LAB_REPORT",
          "CHECK_ACTUAL_LOT_EXPOSURE",
          "REVIEW_MIXED_SAMPLING_RESULTS",
          "PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST"
        ],
        "evidence": {
          "canonicalLotId": "DEMO-LOT-2",
          "canonicalAssayId": "DEMO-ASSAY",
          "state": "REVIEW_MIXED_RESULTS",
          "records": 2,
          "detectedRecords": 1,
          "notDetectedRecords": 1,
          "inconclusiveRecords": 0,
          "reportingFactoryCount": 2,
          "detectingFactoryCount": 1,
          "distinctDetectedLabIds": 1,
          "distinctDetectedReportKeys": 1,
          "distinctDetectedSampleIds": 1,
          "hasDistinctCandidatePair": false,
          "trust": "UNVERIFIED_IMPORT_ONLY",
          "recommendedAction": "REVIEW_MIXED_RESULTS_AND_PLAN_TESTING"
        },
        "status": "PROPOSED_FOR_HUMAN_REVIEW"
      },
      {
        "canonicalLotId": "DEMO-LOT-3",
        "canonicalAssayId": "DEMO-ASSAY",
        "signalState": "INSUFFICIENT_EVIDENCE",
        "reviewPriority": "EVIDENCE_COMPLETION",
        "actions": [
          "OBTAIN_MISSING_EVIDENCE",
          "PLAN_ADDITIONAL_TESTS_WITH_SPECIALIST"
        ],
        "evidence": {
          "canonicalLotId": "DEMO-LOT-3",
          "canonicalAssayId": "DEMO-ASSAY",
          "state": "INSUFFICIENT_EVIDENCE",
          "records": 1,
          "detectedRecords": 0,
          "notDetectedRecords": 0,
          "inconclusiveRecords": 1,
          "reportingFactoryCount": 1,
          "detectingFactoryCount": 0,
          "distinctDetectedLabIds": 0,
          "distinctDetectedReportKeys": 0,
          "distinctDetectedSampleIds": 0,
          "hasDistinctCandidatePair": false,
          "trust": "UNVERIFIED_IMPORT_ONLY",
          "recommendedAction": "OBTAIN_MORE_EVIDENCE"
        },
        "status": "PROPOSED_FOR_HUMAN_REVIEW"
      }
    ],
    "unresolvedMappingCount": 0,
    "duplicateRecords": 0,
    "dataActions": [],
    "safetyConclusion": "NOT_ASSESSED"
  },
  "unavailable": {
    "affectedProductionBatches": "NOT_CONNECTED",
    "actualExposure": "NOT_VERIFIED",
    "factoryRiskSeverity": "NOT_ASSESSED",
    "interventionImpact": "NOT_MEASURED",
    "liveApi": "NOT_CONNECTED",
    "sharingAuthorization": "NOT_IMPLEMENTED"
  },
  "traceDemo": {
    "source": "COMPUTED_FROM_SYNTHETIC_TRACE_GRAPH",
    "scope": "FICTIONAL_FACTORY_RECORDS_ONLY",
    "reviews": [
      {
        "factoryId": "DEMO-A",
        "canonicalLotId": "DEMO-LOT-1",
        "status": "RECORDED_LINKS",
        "candidateBatches": [
          {
            "batchId": "DEMO-A-BATCH-1",
            "productId": "DEMO-A-PRODUCT-1",
            "activeDistributionCount": 1
          },
          {
            "batchId": "DEMO-A-BATCH-2",
            "productId": "DEMO-A-PRODUCT-2",
            "activeDistributionCount": 1
          }
        ],
        "exposure": "NOT_VERIFIED",
        "safetyConclusion": "NOT_ASSESSED"
      },
      {
        "factoryId": "DEMO-B",
        "canonicalLotId": "DEMO-LOT-1",
        "status": "RECORDED_LINKS",
        "candidateBatches": [
          {
            "batchId": "DEMO-B-BATCH-1",
            "productId": "DEMO-B-PRODUCT-1",
            "activeDistributionCount": 1
          }
        ],
        "exposure": "NOT_VERIFIED",
        "safetyConclusion": "NOT_ASSESSED"
      },
      {
        "factoryId": "DEMO-C",
        "canonicalLotId": "DEMO-LOT-2",
        "status": "PARTIAL_LINKS",
        "candidateBatches": [
          {
            "batchId": "DEMO-C-BATCH-1",
            "productId": "DEMO-C-PRODUCT-1",
            "activeDistributionCount": 1
          }
        ],
        "exposure": "NOT_VERIFIED",
        "safetyConclusion": "NOT_ASSESSED"
      },
      {
        "factoryId": "DEMO-D",
        "canonicalLotId": "DEMO-LOT-2",
        "status": "TRACE_UNAVAILABLE",
        "candidateBatches": [],
        "exposure": "NOT_VERIFIED",
        "safetyConclusion": "NOT_ASSESSED"
      },
      {
        "factoryId": "DEMO-E",
        "canonicalLotId": "DEMO-LOT-3",
        "status": "MAPPING_REQUIRED",
        "candidateBatches": [],
        "exposure": "NOT_VERIFIED",
        "safetyConclusion": "NOT_ASSESSED"
      }
    ],
    "metrics": {
      "reviewCount": 5,
      "recordedLinkReviews": 2,
      "partialLinkReviews": 1,
      "unavailableReviews": 1,
      "mappingRequiredReviews": 1,
      "candidateBatchCount": 4
    },
    "safetyConclusion": "NOT_ASSESSED"
  }
};
