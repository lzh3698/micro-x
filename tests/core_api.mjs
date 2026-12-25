/**
 * tests/core_api.mjs — EXT-D-08 / EXT-E-09：microx-core 统一出口与纯 Node 无 DOM 回归
 *
 * 验证：
 *  - `assets/js/index.js` 在无 DOM 的 Node 环境可导入，并覆盖全部纯算法/验证/公平性/校准漂移/
 *    错误码/插件/状态/schema 模块（导出面与文档一致）；
 *  - 通过统一出口可运行核心链路、插件注册/原型解码/钩子/注销、指标与验证工具、漂移与可靠性、
 *    公平性分层与展示层纯函数、错误码/后端偏好/schema/状态工具；
 *  - docs/API.md 列出统一出口及所有模块文件均存在。
 * 说明：全部为合成/夹具输入，仅验证纯模块出口与工具链，不构成真实准确率或公平性结论。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, eps = 0.002) => Math.abs(a - b) <= eps;

let core = {};
let importError = null;
try {
  core = await import('../assets/js/index.js');
} catch (err) {
  importError = err;
}

const EXPECTED_EXPORTS = [
  // au / detector / config
  'AU_DEFS', 'AU_KEYS', 'TRIGGER_AUS', 'computeAU', 'auLabel', 'avg', 'clamp01', 'MicroDetector',
  'DETECTOR_CONFIG', 'CONSENSUS_CONFIG', 'METRIC_WEIGHTS', 'TIMING_CONFIG', 'COACTIVATION_PAIRS',
  // psych / geometry / asym / gating / refine / raw-store / temporal
  'EMOTIONS', 'EMOTION_MAP', 'NEUTRAL', 'getEmotionCatalog', 'localizedEmotionLabel', 'localizedEmotionByLabel',
  'auEvidence', 'dedupeCoactivation', 'decodeEmotions', 'buildReading', 'incongruenceBetween',
  'computeStress', 'computeArousal', 'computeLoad',
  'GEOMETRY_KEYS', 'GEOMETRY_FUSION_WEIGHTS', 'computeGeometryFeatures', 'fitGeometryBaseline', 'geometryToAU', 'fuseGeometryAU',
  'DEFAULT_ASYM_KEYS', 'fitAsymBias', 'predictAsymBias', 'correctAsym', 'relativeAsym',
  'BLINK_SENSITIVE_AUS', 'ORAL_GATE_AUS', 'createGateState', 'applyPreGate', 'clamp',
  'refineSession', 'compareRefinement', 'RawFrameStore', 'TemporalHMM',
  // reliability / spotting / validation tools
  'logit', 'sigmoid', 'confidenceLevel', 'reliabilityBins', 'fitPlattScaling', 'applyPlatt',
  'calibrateReadingConfidence', 'fitConfidenceCalibration', 'reliabilityDiagramSVG',
  'validateConfidenceCalibration', 'riskCoverageCurve', 'binomialUpperBound', 'fitSelectiveThreshold',
  'percentileStats', 'latencySummary', 'spottingMetrics',
  'AU_VALIDATION_DEFAULTS', 'pearsonR', 'pearsonCi95', 'icc21', 'bootstrapAgreement', 'agreementMetrics', 'classifyAuAgreement', 'blandAltman',
  'EMOTION_VALIDATION_DEFAULTS', 'analyzeEmotionValidation', 'createEmotionModel', 'predictEmotionModel',
  'ANNOTATION_AGREEMENT_DEFAULTS', 'normalizeAnnotationLabel', 'interpretKappa', 'cohenKappa', 'bootstrapKappaCI', 'fleissKappa', 'summarizeAgreement',
  'ANNOTATION_TRUTH_DEFAULTS', 'normalizeTruthAnnotations', 'dawidSkene',
  'SUBJECT_METRICS_CI_DEFAULTS', 'subjectMetricsEstimate', 'bootstrapSubjectMetrics',
  'AB_STATS_DEFAULTS', 'pairedBootstrapCI', 'pairedPermutationTest', 'pairedStatisticTest', 'adjustPValues', 'pairSubjectsByKey', 'comparePairedMetrics',
  'ERROR_PROFILE_DEFAULTS', 'matchEventErrors', 'summarizeWindowStats', 'classifyError', 'buildMinimalRepro', 'buildErrorReport',
  'CONSENSUS_LEVELS', 'computeEventConsensus', 'updateConsensusWithRefinement', 'compactConsensus', 'summarizeSessionConsensus',
  'OOD_DEFAULTS', 'fitOodReference', 'bootstrapOodThreshold', 'evaluateOod', 'evaluateOodStratified', 'combineOodAndDrift',
  'CONFORMAL_DEFAULTS', 'conformalQuantile', 'fitConformalModel', 'conformalPredictionSet', 'evaluateConformalSets', 'updateAciAlpha', 'runAciStream',
  'MULTIMODAL_DEFAULTS', 'normalizeMultimodalRecords', 'parseMultimodalTable', 'estimateClockOffset', 'alignMultimodalTimeline', 'mergeMultimodalWithFrames', 'simulateMultimodalStream',
  'ACTIVE_PROBE_DEFAULTS', 'ACTIVE_PROBE_TASKS', 'normalizePosterior', 'posteriorEntropy',
  'expectedInformationGain', 'rankProbeTasks', 'selectNextProbeTask', 'updateProbePosterior',
  'quantizeProbeResponse', 'buildRandomizedProbePlan', 'taskEventsToTimeline',
  'simulateActiveProbe', 'buildActiveProbeAnalysis',
  'INDIVIDUALIZE_DEFAULTS', 'INDIVIDUALIZE_PARAMS', 'makeSyntheticIndividualData', 'summarizeSubjectCalibration',
  'fitHierarchicalPrior', 'shrinkSubjectParameters', 'fitIndividualizedParameters', 'predictIndividualized',
  'bootstrapPairedGain', 'evaluateIndividualization', 'simulateIndividualization',
  'LATENT_STATE_DEFAULTS', 'LATENT_STATE_MODEL', 'normalizeLatentObservations', 'createLatentStateFilter',
  'stepLatentStateFilter', 'runLatentStateFilter', 'scoreLatentStateFilter', 'simulateLatentState',
  'evaluateLatentStateFilter', 'buildLatentStateFields',
  'BLIND_PROTOCOL_DEFAULTS', 'INVARIANCE_DEFAULTS', 'VALIDITY_DEFAULTS', 'DCA_DEFAULTS', 'sha256Hex',
  'createBlindProtocol', 'verifyBlindProtocol', 'recordBlindSubmission',
  'analyzeMeasurementInvariance', 'evaluatePredictiveValidity', 'decisionCurveAnalysis',
  'buildModelDataCard', 'validateModelDataCard',
  'INFORMATION_DEFAULTS', 'theoreticalMutualInformation', 'shannonEntropy', 'digamma', 'discretizeValues',
  'mutualInformationBinned', 'conditionalEntropyBinned', 'mutualInformationKSG', 'permutationBiasCorrectedMI',
  'modalityAblationBits', 'estimateNoiseCeiling', 'simulateJointSamples', 'buildInformationDashboard',
  'FUSION_DEFAULTS', 'simulateMultimodalFusionData', 'estimateModalityReliability', 'fitFusionModels',
  'fuseLate', 'fuseIntermediate', 'detectFusionConflict', 'fusionMetrics', 'ablateFusionModalities', 'evaluateFusion',
  'INQUIRY_DEFAULTS', 'INQUIRY_QUESTIONS', 'getInquiryLikelihood', 'computeQuestionEig', 'updateInquiryPosterior',
  'recordBanditReward', 'selectInquiryQuestion', 'encodeInquiryEvents', 'replayInquirySession', 'runInquiryEpisode',
  'simulateInquiryDialogue', 'buildGuidedProbeBridge', 'encodeGuidedProbeSession',
  'BEHAVIOR_DEFAULTS', 'makeSyntheticBehaviorData', 'fitBehaviorModel', 'predictBehavior', 'evaluateBehaviorPredictions',
  'behaviorDecisionCurve', 'adaptLocalModel', 'simulateFederatedTraining', 'createPrivacyLedger', 'spendPrivacyBudget',
  'privacyMechanismScale', 'evaluatePersonalization', 'simulateOnDevicePersonalization',
  'AVATAR_DEFAULTS', 'resolveAvatarProfile', 'avatarSignalFromLatents', 'avatarCounterfactualProbe', 'makeAvatarManifest',
  'simulateAvatarSignals', 'summarizeAvatarSignals', 'twoSampleKs', 'domainMmdTest', 'auditDomainGap', 'auditSyntheticClaim',
  'runAvatarAudit', 'renderAvatarAuditReport',
  'IDENTIFIABILITY_DEFAULTS', 'observationDivergence', 'channelMutualInformation', 'identifiabilityClasses', 'simulateConflictRecords',
  'auditIdentifiability', 'signalingChannel', 'simulateSignalingGame', 'strategicDetectionBound', 'deceptionBaseRateCeiling',
  'auditSocialClaim', 'runSocialSignalAudit', 'renderSocialSignalReport',
  'ACC02_READINESS_DEFAULTS', 'INTAKE_GATE_IDS', 'hashIntakeManifest', 'normalizeIntakeManifest', 'evaluateReadinessGates',
  'auditAcc02Readiness', 'summarizeReadiness', 'renderAcc02ReadinessMarkdown', 'buildIntakeTemplate',
  // drift / fairness / delegate / errors / plugins / state / schema / version
  'CALIBRATION_DRIFT_DEFAULTS', 'CALIBRATION_DRIFT_SWEEP_DEFAULTS', 'driftDecision', 'summarizeCalibrationDrift', 'compareDriftWarnings', 'buildCalibrationDriftExport', 'sweepDriftPolicy',
  'FAIRNESS_DIMENSIONS', 'FAIRNESS_DEFAULTS', 'FAIRNESS_INFERENCE_DEFAULTS', 'stratifyFairness', 'bootstrapGroupF1CI', 'permutationGapTest',
  'FairnessReportError', 'normalizeFairnessReport', 'fairnessWarningText', 'fairnessReportModel', 'renderFairnessReportHTML',
  'normalizeDelegatePreference', 'delegateAttemptOrder', 'delegateOutcome',
  'ERROR_CODES', 'ERROR_CODES_EN', 'isErrorCode', 'describeErrorCode', 'withErrorCode', 'errorCodeForCamera', 'recordError',
  'registerPlugin', 'unregisterPlugin', 'listPlugins', 'runHook', 'pluginEmotionPrototypes',
  'HeadHistory', 'createAppState', 'createMetrics', 'createStats', 'resetSessionRuntime', 'LIMITS', 'DEFAULT_TRUNCATED',
  'validateSessionExport', 'validateBackup', 'validateCalibration', 'migrateBackup',
  'APP_VERSION', 'APP_VERSION_LABEL',
];

try {
  // 1) 统一出口面 + 无 DOM 顶层依赖
  try {
    const keys = Object.keys(core).sort();
    const expected = [...EXPECTED_EXPORTS].sort();
    const missing = expected.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !expected.includes(k));
    const ok = !importError && typeof globalThis.window === 'undefined' && typeof globalThis.document === 'undefined'
      && missing.length === 0 && extra.length === 0
      && core.APP_VERSION === '1.0.0' && core.APP_VERSION_LABEL === 'v1.0'
      && core.ERROR_CODES && Object.keys(core.ERROR_CODES).length === 15
      && core.FAIRNESS_DIMENSIONS.length === 6
      && core.AU_KEYS.length > 0;
    check('index.js 在无 DOM 的 Node 中导入成功，统一出口覆盖全部纯模块（无缺失/多余）且版本与基础常量正确', ok,
      JSON.stringify({ importError: importError?.message, exportCount: keys.length, missing, extra, hasWindow: typeof globalThis.window !== 'undefined', hasDocument: typeof globalThis.document !== 'undefined' }));
  } catch (err) {
    check('index.js 在无 DOM 的 Node 中导入成功，统一出口覆盖全部纯模块（无缺失/多余）且版本与基础常量正确', false, String(err.message || err));
  }

  // 2) 核心链路：检测器 → 情绪解码 → 判读；门控/头部历史/精修/时序模型可用
  try {
    const det = new core.MicroDetector({ sensitivity: 1 });
    let events = 0;
    for (let i = 0; i < 90; i++) {
      const t = i / 30;
      const AU4 = 0.1 + 0.5 * Math.exp(-((t - 1) ** 2) / (2 * 0.06 * 0.06));
      const out = det.push({ t, au: { AU4 }, eyesClosed: 0, stability: 1, quality: 1 });
      events += out.events.filter((e) => !e.artifact && e.type !== 'macro').length;
    }
    const dec = core.decodeEmotions({ AU12: 0.6, AU6: 0.3, AU4: 0.2 });
    const reading = core.buildReading({
      leakAU: { AU12: 0.6, AU6: 0.3 }, leakEmotion: dec, surfaceEmotion: core.decodeEmotions({}),
      incongruence: 0.2, leakStrength: 0.6, metrics: { stress: 30 }, quality: 0.9, stability: 0.9,
    });
    const gate = core.applyPreGate({ t: 0, au: { AU4: 0.2, AU12: 0.3 }, eyesClosed: 0, quality: 1, stability: 1 }, core.createGateState(), { quality: 1, stability: 1 });
    const head = new core.HeadHistory();
    head.push(1, 0.1, 0.2);
    const refined = core.refineSession([], { sensitivity: 1 });
    const hmm = new core.TemporalHMM();
    const hmmScore = hmm.score({ dur: 0.2, onset: 0.1, offset: 0.1, peak: 0.8 });
    const hmmClass = hmm.classify({ dur: 0.2, onset: 0.1, offset: 0.1, peak: 0.8, type: 'micro' });
    const ok = events >= 1 && dec.rows.length >= 8 && dec.top && typeof dec.top.key === 'string'
      && reading.title && reading.confidenceLevel === 'high' && typeof reading.body === 'string'
      && gate && gate.gate && gate.au && typeof gate.gate === 'object'
      && head.length === 1 && Array.isArray(refined.events) && refined.stats
      && typeof hmmScore === 'number' && hmmScore > 0 && hmmScore <= 1
      && hmmClass && typeof hmmClass.type === 'string' && hmmClass.score === hmmScore;
    check('核心链路：MicroDetector 合成脉冲出事件、decodeEmotions/buildReading、applyPreGate、HeadHistory、refineSession、TemporalHMM 均可运行', ok,
      JSON.stringify({ events, top: dec.top?.key, reading: reading.title, confidenceLevel: reading.confidenceLevel, gateKeys: Object.keys(gate.gate), headLen: head.length, refinedEvents: refined.events.length, hmmScore, hmmClass }));
  } catch (err) {
    check('核心链路：MicroDetector 合成脉冲出事件、decodeEmotions/buildReading、applyPreGate、HeadHistory、refineSession、TemporalHMM 均可运行', false, String(err.message || err));
  }

  // 3) 插件机制：注册 → 原型解码/本地化 → 钩子 → 注销
  try {
    const pluginName = 'core-api-plugin';
    let duplicated = false;
    core.registerPlugin({
      name: pluginName, version: '1.0.0',
      emotionPrototypes: [
        { key: 'amusement', label: '逗乐', labelEn: 'Amusement', short: '逗乐', color: '#abcdef', proto: { AU12: 1.0, AU6: 0.8 } },
        { key: 'joy', label: '冲突', proto: { AU12: 1 } },
      ],
      hooks: {
        reportSection: () => '<p data-plugin-section="ok">plugin</p>',
        transformExport: (data) => ({ ...data, pluginTouched: true }),
      },
    });
    try { core.registerPlugin({ name: pluginName, version: '1.0.0' }); } catch { duplicated = true; }
    const dec = core.decodeEmotions({ AU12: 0.7, AU6: 0.4 });
    const catalog = core.getEmotionCatalog();
    const listed = core.listPlugins().find((p) => p.name === pluginName);
    const section = core.runHook('reportSection', {});
    const transformed = core.runHook('transformExport', { a: 1 }, {});
    const enLabel = core.localizedEmotionByLabel('逗乐', 'en');
    core.unregisterPlugin(pluginName);
    const after = core.decodeEmotions({ AU12: 0.7, AU6: 0.4 });
    const ok = duplicated && listed && listed.hooks.includes('reportSection') && listed.hooks.includes('transformExport')
      && catalog.some((e) => e.key === 'amusement') && catalog.filter((e) => e.key === 'joy').length === 1
      && dec.top.key === 'amusement' && dec.rows.some((r) => r.key === 'amusement')
      && core.localizedEmotionLabel(dec.top, 'en') === 'Amusement' && enLabel === 'Amusement'
      && section.includes('data-plugin-section="ok"') && transformed.pluginTouched === true
      && !after.rows.some((r) => r.key === 'amusement') && !core.listPlugins().some((p) => p.name === pluginName);
    check('插件机制经统一出口：重复注册拒绝、插件原型参与解码与本地化且冲突 key 被过滤、reportSection/transformExport 钩子生效、注销后清除', ok,
      JSON.stringify({ duplicated, top: dec.top?.key, enLabel, listed, section, transformed, after: after.top?.key }));
  } catch (err) {
    check('插件机制经统一出口：重复注册拒绝、插件原型参与解码与本地化且冲突 key 被过滤、reportSection/transformExport 钩子生效、注销后清除', false, String(err.message || err));
  }

  // 4) 指标与验证工具：spotting、AU 一致性、情绪验证
  try {
    const sp = core.spottingMetrics([0, 1, 2, 3], [{ tStart: 0, tEnd: 1 }], [{ tStart: 0.5, tEnd: 1.5 }]);
    const pair = (i) => {
      const y = 0.1 + 0.75 * (0.5 + 0.5 * Math.sin(i * 0.21));
      return [y + 0.02 * Math.sin(i * 1.37), y];
    };
    const pairs = Array.from({ length: 40 }, (_, i) => pair(i));
    const r = core.pearsonR(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
    const icc = core.icc21(pairs);
    const agree = core.agreementMetrics(pairs, { threshold: 0.3, bootstrap: { resamples: 80, seed: 7 } });
    const status = core.classifyAuAgreement(agree).status;
    const records = [];
    for (let i = 0; i < 12; i++) {
      const base = 0.5 + i * 0.01;
      records.push({ subject: `P${i}`, occasion: 1, group: i < 6 ? 'control' : 'stress', measures: { joy: base, stress: i < 6 ? 0.2 : 0.7 } });
      records.push({ subject: `P${i}`, occasion: 2, group: i < 6 ? 'control' : 'stress', measures: { joy: base + 0.004, stress: i < 6 ? 0.22 + i * 0.01 : 0.72 + ((i * 7) % 5) * 0.04 } });
    }
    const ev = core.analyzeEmotionValidation(records, { minPairs: 5, generatedAt: '2026-12-23T00:00:00.000Z' });
    const joy = ev.testRetest?.byMeasure?.joy || {};
    const ok = sp.total === 4 && sp.positives === 2 && sp.predicted === 1 && sp.TP === 1 && sp.FP === 0 && sp.FN === 1 && sp.TN === 2
      && near(sp.precision, 1) && near(sp.recall, 0.5) && near(sp.specificity, 1) && near(sp.uf1, 2 / 3) && near(sp.uar, 0.75)
      && r > 0.99 && icc > 0.95 && agree.n === 40 && agree.bootstrap.resamples === 80 && status === 'usable'
      && ev.schema === 'microx-emotion-validation' && ev.noAccuracyClaim === true
      && joy.nPairs === 12 && joy.status === 'adequate' && joy.icc21 > 0.9 && ev.subjects === 12;
    check('验证工具经统一出口：spottingMetrics 计数/公式、Pearson/ICC/bootstrap 与 AU 可用性分级、analyzeEmotionValidation 重测信度与无准确率声明', ok,
      JSON.stringify({ sp, r, icc, status, joy: { nPairs: joy.nPairs, status: joy.status, icc21: joy.icc21 }, noAccuracyClaim: ev.noAccuracyClaim }));
  } catch (err) {
    check('验证工具经统一出口：spottingMetrics 计数/公式、Pearson/ICC/bootstrap 与 AU 可用性分级、analyzeEmotionValidation 重测信度与无准确率声明', false, String(err.message || err));
  }

  // 5) 漂移与可靠性：策略判定、汇总、提示对比、导出结构、置信度分档/校验
  try {
    let s = { strikes: 0, lastWarnAt: -99 };
    const d1 = core.driftDecision(s, 1.6, 100);
    const d2 = core.driftDecision({ strikes: d1.strikes, lastWarnAt: d1.lastWarnAt }, 1.6, 102);
    const d3 = core.driftDecision({ strikes: d2.strikes, lastWarnAt: d2.lastWarnAt }, 1.6, 104);
    const d4 = core.driftDecision({ strikes: d3.strikes, lastWarnAt: d3.lastWarnAt }, 1.6, 106);
    const drift = core.summarizeCalibrationDrift([{ t: 0, ratio: 1 }, { t: 2, ratio: 1.8 }, { t: 4, ratio: 1.8 }, { t: 6, ratio: 1.8 }]);
    const cmp = core.compareDriftWarnings([{ t: 6, ratio: 1.8 }], drift.simulatedWarnings);
    const exp = core.buildCalibrationDriftExport([{ t: 6, ratio: 1.8 }], drift.simulatedWarnings);
    const badCal = core.validateConfidenceCalibration({});
    const ok = d1.strikes === 1 && d2.strikes === 2 && d3.strikes === 0 && d3.warn === true && d3.lastWarnAt === 104
      && d4.strikes === 1 && d4.warn === false
      && drift.n === 4 && drift.durationSec === 6 && drift.simulatedWarningCount === 1
      && drift.simulatedWarnings[0].t === 6 && near(drift.simulatedWarnings[0].ratio, 1.8) && drift.finalStrikes === 0
      && cmp.consistent === true && cmp.matchedCount === 1
      && exp.policy && exp.samples.length === 1 && exp.warnings.length === 1 && exp.summary && exp.summary.n === 1
      && core.confidenceLevel(0.8).level === 'high' && core.confidenceLevel(0.5).level === 'medium'
      && core.confidenceLevel(0.2).level === 'low' && core.confidenceLevel(0).level === 'insufficient'
      && badCal.ok === false && badCal.errors.some((e) => /schema/.test(e));
    check('校准/可靠性经统一出口：driftDecision 连续 3 次触发/冷却、summarizeCalibrationDrift、compareDriftWarnings 一致性、导出结构、confidenceLevel 与校准包校验', ok,
      JSON.stringify({ d3, d4, drift: { n: drift.n, warnings: drift.simulatedWarnings, finalStrikes: drift.finalStrikes }, cmp, expKeys: Object.keys(exp), badCal }));
  } catch (err) {
    check('校准/可靠性经统一出口：driftDecision 连续 3 次触发/冷却、summarizeCalibrationDrift、compareDriftWarnings 一致性、导出结构、confidenceLevel 与校准包校验', false, String(err.message || err));
  }

  // 6) 公平性分层与展示层纯函数（合成夹具）
  try {
    const subjects = [
      { subject: 'S01', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10, avgLatencyMs: 100 },
      { subject: 'S02', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10, avgLatencyMs: 120 },
      { subject: 'S03', TP: 0, FP: 2, FN: 2, f1: 0, durationSec: 10, avgLatencyMs: 200 },
      { subject: 'S04', TP: 0, FP: 2, FN: 2, f1: 0, durationSec: 10, avgLatencyMs: 220 },
    ];
    const meta = { S01: { skinTone: 'III' }, S02: { skinTone: 'III' }, S03: { skinTone: 'IV' }, S04: { skinTone: 'IV' } };
    const f = core.stratifyFairness(subjects, meta, { minGroupSize: 2 });
    const dim = f.dimensions?.skinTone || {};
    const modelZh = core.fairnessReportModel({ fairness: f }, 'zh');
    const htmlZh = core.renderFairnessReportHTML({ fairness: f }, 'zh');
    const htmlEn = core.renderFairnessReportHTML({ fairness: f }, 'en');
    let rejected = false;
    try { core.normalizeFairnessReport({ schema: 'bad' }); } catch (err) { rejected = err instanceof core.FairnessReportError; }
    const ok = f.schema === 'microx-fairness-report' && f.available === true
      && JSON.stringify(f.dimensionsEvaluated) === JSON.stringify(['skinTone'])
      && dim.comparable === true && dim.gapFlag === true && near(dim.maxF1Gap, 1)
      && f.noGeneralizationClaim === true && f.counts?.observedGap === 1
      && modelZh.level === 'gap' && modelZh.warnings.some((w) => /观察差距|非统计显著|不等于统计显著|描述性/.test(w.text))
      && htmlZh.includes('data-banner-level="gap"') && /III/.test(htmlZh) && /IV/.test(htmlZh)
      && htmlEn.includes('data-banner-level="gap"') && /Descriptive warning/i.test(htmlEn) && /[IV]{2,}/.test(htmlEn)
      && !/[\u3400-\u9fff]/.test(htmlEn)
      && core.fairnessWarningText(f.warnings[0], 'en', f).length > 0
      && rejected;
    check('公平性审计经统一出口：stratifyFairness 合成分层差距/禁止泛化、normalize/模型/中英 HTML 无中文残留、非法输入抛 FairnessReportError', ok,
      JSON.stringify({ dims: f.dimensionsEvaluated, counts: f.counts, level: modelZh.level, gap: dim.maxF1Gap, rejected, enCjk: /[\u3400-\u9fff]/.test(htmlEn) }));
  } catch (err) {
    check('公平性审计经统一出口：stratifyFairness 合成分层差距/禁止泛化、normalize/模型/中英 HTML 无中文残留、非法输入抛 FairnessReportError', false, String(err.message || err));
  }

  // 7) 错误码/后端偏好/schema/状态工具
  try {
    const st = core.createAppState();
    const rec = core.recordError(st, 'MX-E009', 'bad import', { source: 'test' });
    const okErr = core.isErrorCode('MX-E009') && !core.isErrorCode('MX-E999')
      && core.describeErrorCode('MX-E009', 'zh') === '备份导入校验失败'
      && core.describeErrorCode('MX-E009', 'en') === 'Backup import validation failed'
      && core.withErrorCode('导入失败', 'MX-E009') === '导入失败 [MX-E009]'
      && core.withErrorCode('导入失败 [MX-E009]', 'MX-E009') === '导入失败 [MX-E009]'
      && core.errorCodeForCamera({ name: 'NotAllowedError' }) === 'MX-E001'
      && core.errorCodeForCamera({ name: 'NotFoundError' }) === 'MX-E002'
      && core.errorCodeForCamera({ name: 'NotReadableError' }) === 'MX-E003'
      && rec && rec.code === 'MX-E009' && st.errorLog.length === 1 && st.errorLog[0].source === 'test';
    const del = core.normalizeDelegatePreference('GPU') === 'gpu' && core.normalizeDelegatePreference('unknown') === 'auto'
      && JSON.stringify(core.delegateAttemptOrder('cpu')) === JSON.stringify(['CPU'])
      && JSON.stringify(core.delegateAttemptOrder('auto')) === JSON.stringify(['GPU', 'CPU'])
      && core.delegateOutcome('gpu', 'CPU').fallback === true && core.delegateOutcome('auto', 'GPU').fallback === false
      && core.delegateOutcome('cpu', 'CPU').forcedCpu === true && core.delegateOutcome('cpu', 'CPU').fallback === false;
    const badBackup = core.validateBackup({});
    const metrics = core.createMetrics();
    const stats = core.createStats();
    const ok = okErr && del && badBackup.ok === false && badBackup.errors.length >= 2
      && metrics.stress === 0 && metrics.congruence === 100 && stats.frames === 0 && typeof core.validateSessionExport === 'function'
      && typeof core.migrateBackup === 'function' && typeof core.validateCalibration === 'function';
    check('工程基础经统一出口：错误码描述/追加/摄像头映射与错误日志记录、delegate 偏好与回退判定、validateBackup 校验、metrics/stats 工厂', ok,
      JSON.stringify({ okErr, del, badBackup, errorLog: st.errorLog.length, metrics, stats }));
  } catch (err) {
    check('工程基础经统一出口：错误码描述/追加/摄像头映射与错误日志记录、delegate 偏好与回退判定、validateBackup 校验、metrics/stats 工厂', false, String(err.message || err));
  }

  // 8) 文档一致性：API 文档列出统一出口与所有模块文件存在
  try {
    const md = fs.readFileSync(path.join(ROOT, 'docs', 'API.md'), 'utf8');
    const modules = [...md.matchAll(/\|\s*`(assets\/js\/[\w.-]+\.js)`\s*\|/g)].map((m) => m[1]);
    const uniq = [...new Set(modules)];
    const missingFiles = uniq.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
    const requiredDocs = ['assets/js/index.js', 'assets/js/errors.js', 'assets/js/delegate.js', 'assets/js/state.js',
      'assets/js/temporal.js', 'assets/js/schema.js', 'assets/js/version.js', 'assets/js/spotting.js',
      'assets/js/fairness-ui.js', 'assets/js/calibration-drift.js'];
    const missingDocs = requiredDocs.filter((rel) => !uniq.includes(rel));
    const ok = uniq.length >= 25 && missingFiles.length === 0 && missingDocs.length === 0
      && /统一出口/.test(md) && /tests\/core_api\.mjs/.test(md);
    check('docs/API.md 与统一出口一致：列出 index.js 及全部纯模块行、文件存在且说明 core_api 回归', ok,
      JSON.stringify({ moduleRows: uniq.length, missingFiles, missingDocs }));
  } catch (err) {
    check('docs/API.md 与统一出口一致：列出 index.js 及全部纯模块行、文件存在且说明 core_api 回归', false, String(err.message || err));
  }

  // 9) 本地核心包元数据就绪（未发布）：private 防误发布、ESM type、exports 指向 index.js
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'js', 'package.json'), 'utf8'));
    const entry = pkg.exports && typeof pkg.exports === 'object' ? pkg.exports['.'] : null;
    const entryRel = typeof entry === 'string' ? entry : entry && entry.import;
    const entryFile = entryRel ? path.resolve(ROOT, 'assets', 'js', entryRel) : '';
    const ok = pkg.name === 'microx-core' && pkg.version === core.APP_VERSION
      && pkg.private === true && pkg.type === 'module'
      && typeof entryRel === 'string' && entryRel.replace(/^\.\//, '') === 'index.js'
      && fs.existsSync(entryFile);
    check('本地核心包元数据就绪（未发布）：assets/js/package.json 声明 microx-core、private 防误发布、type=module、exports["."] 指向 index.js 且版本与 APP_VERSION 一致', ok,
      JSON.stringify({ name: pkg.name, version: pkg.version, private: pkg.private, type: pkg.type, exports: pkg.exports, entryFile: path.relative(ROOT, entryFile), appVersion: core.APP_VERSION }));
  } catch (err) {
    check('本地核心包元数据就绪（未发布）：assets/js/package.json 声明 microx-core、private 防误发布、type=module、exports["."] 指向 index.js 且版本与 APP_VERSION 一致', false, String(err.message || err));
  }
} finally {
  // 清理插件注册，避免污染同进程后续用例（当前脚本独立进程）
  try { core.unregisterPlugin?.('core-api-plugin'); } catch {}
}

console.log('\n===== microx-core 统一出口与纯模块回归（EXT-D-08 / EXT-E-09） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
