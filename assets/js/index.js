/**
 * core index — microx-core 纯算法/纯函数统一出口（EXT-D-08 / EXT-E-09）
 * 无 DOM 依赖，可在浏览器、Web Worker、Node.js 22+ 中导入。
 * 覆盖：特征/AU/检测/情绪/几何/门控/精修/时序、验证与公平性工具、
 * 校准与可靠性、插件机制、错误码、纯状态与 schema 工具。
 * 界面层请直接使用 assets/js/main.js（浏览器入口）。
 */
export { AU_DEFS, AU_KEYS, TRIGGER_AUS, computeAU, auLabel, avg, clamp01 } from './au.js';
export { MicroDetector } from './detector.js';
export {
  EMOTIONS, EMOTION_MAP, NEUTRAL, getEmotionCatalog, localizedEmotionLabel, localizedEmotionByLabel,
  auEvidence, dedupeCoactivation, decodeEmotions, buildReading, incongruenceBetween,
  computeStress, computeArousal, computeLoad,
} from './psych.js';
export { DETECTOR_CONFIG, CONSENSUS_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG, COACTIVATION_PAIRS } from './config.js';
export {
  GEOMETRY_KEYS, GEOMETRY_FUSION_WEIGHTS, computeGeometryFeatures,
  fitGeometryBaseline, geometryToAU, fuseGeometryAU,
} from './geometry.js';
export {
  DEFAULT_ASYM_KEYS, fitAsymBias, predictAsymBias, correctAsym, relativeAsym,
} from './asym.js';
export {
  BLINK_SENSITIVE_AUS, ORAL_GATE_AUS, createGateState, applyPreGate, clamp,
} from './gating.js';
export { refineSession, compareRefinement } from './refine.js';
export { RawFrameStore } from './raw-store.js';
export { TemporalHMM } from './temporal.js';
export {
  logit, sigmoid, confidenceLevel, reliabilityBins, fitPlattScaling, applyPlatt,
  calibrateReadingConfidence, fitConfidenceCalibration, reliabilityDiagramSVG,
  validateConfidenceCalibration, riskCoverageCurve, binomialUpperBound, fitSelectiveThreshold,
  percentileStats, latencySummary,
} from './reliability.js';
export { spottingMetrics } from './spotting.js';
export {
  AU_VALIDATION_DEFAULTS, pearsonR, pearsonCi95, icc21,
  bootstrapAgreement, agreementMetrics, classifyAuAgreement, blandAltman,
} from './au-validation.js';
export { EMOTION_VALIDATION_DEFAULTS, analyzeEmotionValidation } from './emotion-validation.js';
export {
  ANNOTATION_AGREEMENT_DEFAULTS, normalizeAnnotationLabel, interpretKappa,
  cohenKappa, bootstrapKappaCI, fleissKappa, summarizeAgreement,
} from './annotation-agreement.js';
export {
  ANNOTATION_TRUTH_DEFAULTS, normalizeTruthAnnotations, dawidSkene,
} from './annotation-truth.js';
export {
  SUBJECT_METRICS_CI_DEFAULTS, subjectMetricsEstimate, bootstrapSubjectMetrics,
} from './subject-metrics.js';
export {
  AB_STATS_DEFAULTS, pairedBootstrapCI, pairedPermutationTest, pairedStatisticTest,
  adjustPValues, pairSubjectsByKey, comparePairedMetrics,
} from './validation-stats.js';
export {
  ERROR_PROFILE_DEFAULTS, matchEventErrors, summarizeWindowStats, classifyError,
  buildMinimalRepro, buildErrorReport,
} from './error-profile.js';
export {
  CONSENSUS_LEVELS, computeEventConsensus, updateConsensusWithRefinement,
  compactConsensus, summarizeSessionConsensus,
} from './consensus.js';
export {
  OOD_DEFAULTS, fitOodReference, bootstrapOodThreshold, evaluateOod, evaluateOodStratified, combineOodAndDrift,
} from './ood.js';
export {
  CONFORMAL_DEFAULTS, conformalQuantile, fitConformalModel, conformalPredictionSet,
  evaluateConformalSets, updateAciAlpha, runAciStream,
} from './conformal.js';
export {
  MULTIMODAL_DEFAULTS, normalizeMultimodalRecords, parseMultimodalTable,
  estimateClockOffset, alignMultimodalTimeline, mergeMultimodalWithFrames, simulateMultimodalStream,
} from './multimodal.js';
export {
  ACTIVE_PROBE_DEFAULTS, ACTIVE_PROBE_TASKS, normalizePosterior, posteriorEntropy,
  expectedInformationGain, rankProbeTasks, selectNextProbeTask, updateProbePosterior,
  quantizeProbeResponse, buildRandomizedProbePlan, taskEventsToTimeline,
  simulateActiveProbe, buildActiveProbeAnalysis,
} from './active-probe.js';
export {
  INDIVIDUALIZE_DEFAULTS, INDIVIDUALIZE_PARAMS, makeSyntheticIndividualData, summarizeSubjectCalibration,
  fitHierarchicalPrior, shrinkSubjectParameters, fitIndividualizedParameters, predictIndividualized,
  bootstrapPairedGain, evaluateIndividualization, simulateIndividualization,
} from './individualize.js';
export {
  LATENT_STATE_DEFAULTS, LATENT_STATE_MODEL, normalizeLatentObservations, createLatentStateFilter,
  stepLatentStateFilter, runLatentStateFilter, scoreLatentStateFilter, simulateLatentState,
  evaluateLatentStateFilter, buildLatentStateFields,
} from './latent-state.js';
export {
  BLIND_PROTOCOL_DEFAULTS, INVARIANCE_DEFAULTS, VALIDITY_DEFAULTS, DCA_DEFAULTS, sha256Hex,
  createBlindProtocol, verifyBlindProtocol, recordBlindSubmission,
  analyzeMeasurementInvariance, evaluatePredictiveValidity, decisionCurveAnalysis,
  buildModelDataCard, validateModelDataCard,
} from './eval-governance.js';
export {
  INFORMATION_DEFAULTS, theoreticalMutualInformation, shannonEntropy, digamma, discretizeValues,
  mutualInformationBinned, conditionalEntropyBinned, mutualInformationKSG, permutationBiasCorrectedMI,
  modalityAblationBits, estimateNoiseCeiling, simulateJointSamples, buildInformationDashboard,
} from './information.js';
export {
  FUSION_DEFAULTS, simulateMultimodalFusionData, estimateModalityReliability, fitFusionModels,
  fuseLate, fuseIntermediate, detectFusionConflict, fusionMetrics, ablateFusionModalities, evaluateFusion,
} from './fusion.js';
export {
  INQUIRY_DEFAULTS, INQUIRY_QUESTIONS, getInquiryLikelihood, computeQuestionEig, updateInquiryPosterior,
  recordBanditReward, selectInquiryQuestion, encodeInquiryEvents, replayInquirySession, runInquiryEpisode,
  simulateInquiryDialogue, buildGuidedProbeBridge, encodeGuidedProbeSession,
} from './inquiry.js';
export {
  BEHAVIOR_DEFAULTS, makeSyntheticBehaviorData, fitBehaviorModel, predictBehavior, evaluateBehaviorPredictions,
  behaviorDecisionCurve, adaptLocalModel, simulateFederatedTraining, createPrivacyLedger, spendPrivacyBudget,
  privacyMechanismScale, evaluatePersonalization, simulateOnDevicePersonalization,
} from './behavior-sim.js';
export {
  AVATAR_DEFAULTS, resolveAvatarProfile, avatarSignalFromLatents, avatarCounterfactualProbe, makeAvatarManifest,
  simulateAvatarSignals, summarizeAvatarSignals, twoSampleKs, domainMmdTest, auditDomainGap, auditSyntheticClaim,
  runAvatarAudit, renderAvatarAuditReport,
} from './avatar-audit.js';
export {
  IDENTIFIABILITY_DEFAULTS, observationDivergence, channelMutualInformation, identifiabilityClasses, simulateConflictRecords,
  auditIdentifiability, signalingChannel, simulateSignalingGame, strategicDetectionBound, deceptionBaseRateCeiling,
  auditSocialClaim, runSocialSignalAudit, renderSocialSignalReport,
} from './identifiability.js';
export {
  ACC02_READINESS_DEFAULTS, INTAKE_GATE_IDS, hashIntakeManifest, normalizeIntakeManifest, evaluateReadinessGates,
  auditAcc02Readiness, summarizeReadiness, renderAcc02ReadinessMarkdown, buildIntakeTemplate,
} from './acc02-readiness.js';
export { createEmotionModel, predictEmotionModel } from './emotion-model.js';
export {
  CALIBRATION_DRIFT_DEFAULTS, CALIBRATION_DRIFT_SWEEP_DEFAULTS, driftDecision, summarizeCalibrationDrift,
  compareDriftWarnings, buildCalibrationDriftExport, sweepDriftPolicy,
} from './calibration-drift.js';
export {
  FAIRNESS_DIMENSIONS, FAIRNESS_DEFAULTS, FAIRNESS_INFERENCE_DEFAULTS, stratifyFairness,
  bootstrapGroupF1CI, permutationGapTest,
} from './fairness.js';
export {
  FairnessReportError, normalizeFairnessReport, fairnessWarningText,
  fairnessReportModel, renderFairnessReportHTML,
} from './fairness-ui.js';
export {
  normalizeDelegatePreference, delegateAttemptOrder, delegateOutcome,
} from './delegate.js';
export {
  ERROR_CODES, ERROR_CODES_EN, isErrorCode, describeErrorCode,
  withErrorCode, errorCodeForCamera, recordError,
} from './errors.js';
export { registerPlugin, unregisterPlugin, listPlugins, runHook, pluginEmotionPrototypes } from './plugins.js';
export {
  HeadHistory, createAppState, createMetrics, createStats, resetSessionRuntime, LIMITS, DEFAULT_TRUNCATED,
} from './state.js';
export {
  validateSessionExport, validateBackup, validateCalibration, migrateBackup,
} from './schema.js';
export { APP_VERSION, APP_VERSION_LABEL } from './version.js';
