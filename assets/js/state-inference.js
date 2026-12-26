/**
 * state-inference.js — P0-3（F-04）：运行时后验推断适配层（灰度，?inference=1）
 *
 * 目标：把离线工具链（latent-state 粒子滤波 / conformal 预测集 / ood 漂移告警）接到运行时，
 *       让默认灰度模式下的输出从“单一标签 + 启发式置信度”扩展为
 *       “连续潜状态后验 + 预测集 + OOD 状态”；默认关闭（不传 ?inference=1 时主流程完全不变）。
 *
 * 重要边界（勿删）：
 *  - 观测映射（AU/情绪原型/启发式指标 → valence/arousal/load/engagement）是工程启发式；
 *  - 粒子滤波状态空间参数、OOD 阈值、演示用保形校准集均为合成/启发式设定（syntheticOnly=true）；
 *  - 预测集覆盖保证只在“校准集与测试可交换”前提下成立，演示用合成校准集不构成真实覆盖保证；
 *  - 输出全部带 evidenceLevel='synthetic_or_toolchain_only'、syntheticOnly=true、noAccuracyClaim=true；
 *    不代表真实读心、真实情绪/负荷识别、真实准确率、诊断或测谎结论；真实参数与外部效度待 ACC-02。
 */
import { AU_KEYS } from './au.js';
import { createLatentStateFilter, stepLatentStateFilter } from './latent-state.js';
import { fitConformalModel, conformalPredictionSet } from './conformal.js';
import { fitOodReference, evaluateOod } from './ood.js';

export const INFERENCE_DEFAULTS = Object.freeze({
  schema: 'microx-runtime-state-inference',
  version: 1,
  particleCount: 80,
  seed: 42,
  alpha: 0.1,
  classes: Object.freeze(['calm', 'engaged', 'stressed']),
  // OOD 特征：16 个 AU + 3 个启发式指标 + 画质/稳定度
  featureKeys: Object.freeze([...AU_KEYS, 'stress', 'arousal', 'load', 'quality', 'stability']),
  oodReferenceSamples: 60,
  // P0-3 调优：OOD 窗口 30 帧（约 1s@30fps）+ 每 5s 评估一次，降低把短暂表情脉冲误报为分布漂移的概率与 CPU 开销
  oodWindow: 30,
  oodMinReference: 30,
  oodMinWindow: 10,
  oodIntervalSec: 5,
  oodBootstrap: 60,
  oodPermutations: 40,
  oodMaxEnergySamples: 40,
  oodMaxTestSamples: 24,
  demoCalibrationPerClass: 30,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

export const INFERENCE_CAVEAT = '运行时后验推断为灰度工具链演示（?inference=1）：观测映射为启发式，潜状态模型参数、OOD 阈值与演示用保形校准集均为合成/启发式设定（syntheticOnly=true），预测集不构成真实覆盖保证；不代表真实读心、真实准确率、诊断或测谎结论，真实参数与外部效度仍待 ACC-02。';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => clamp(v, 0, 1);
const fin = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const r6 = (v) => (Number.isFinite(Number(v)) ? Number(Number(v).toFixed(6)) : null);

const EMOTION_VALENCE = Object.freeze({
  joy: 1.0, surprise: 0.35, sadness: -1.0, anger: -1.0, fear: -0.9,
  disgust: -0.9, contempt: -0.7, anxiety: -0.6,
});

/**
 * 把运行时一帧信息映射为潜状态空间观测。全部非有限/缺失字段返回 null（粒子滤波只预测不更新该维）。
 * @param {object} input { t?, au?, metrics?, quality?, stability?, gazeAversion?, emotionRows?, leakStrength? }
 */
export function observationFromRuntime(input) {
  const o = input && typeof input === 'object' ? input : {};
  const t = fin(o.t);
  const metrics = o.metrics && typeof o.metrics === 'object' ? o.metrics : {};
  // valence（[-1,1]）：情绪原型相对强度加权的启发式效价（正性 joy/surprise − 负性 sadness/anger/fear/disgust/contempt/anxiety）
  let valence = null;
  const rows = Array.isArray(o.emotionRows) ? o.emotionRows : [];
  if (rows.length) {
    let pos = 0;
    let neg = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const w = EMOTION_VALENCE[row.key];
      const s = Number(row.score);
      if (w == null || !Number.isFinite(s) || s <= 0) continue;
      if (w > 0) pos += w * s;
      else neg += -w * s;
    }
    if (pos + neg > 1e-9) valence = clamp((pos - neg) / Math.max(1, pos + neg), -1, 1);
  }
  const arousalRaw = fin(metrics.arousal);
  const loadRaw = fin(metrics.load);
  const arousal = arousalRaw == null ? null : clamp01(arousalRaw / 100);
  const load = loadRaw == null ? null : clamp01(loadRaw / 100);
  // engagement（[0,1]）：启发式——更多视线参与/更高稳定度 → 更高参与度
  const gazeAv = fin(o.gazeAversion ?? metrics.gazeAversion);
  const stab = fin(o.stability);
  let engagement = null;
  if (gazeAv != null || stab != null) {
    const a = gazeAv == null ? 0 : 1 - clamp01(gazeAv);
    const b = stab == null ? 0 : clamp01(stab);
    engagement = gazeAv != null && stab != null ? clamp01(0.7 * a + 0.3 * b) : clamp01(gazeAv != null ? a : b);
  }
  return { t, valence, arousal, load, engagement };
}

/** 抽取 OOD 特征对象（固定特征顺序由 INFERENCE_DEFAULTS.featureKeys 决定；缺失为 null） */
export function extractInferenceFeatures(input) {
  const o = input && typeof input === 'object' ? input : {};
  const au = o.au && typeof o.au === 'object' ? o.au : {};
  const metrics = o.metrics && typeof o.metrics === 'object' ? o.metrics : {};
  const out = {};
  for (const key of INFERENCE_DEFAULTS.featureKeys) {
    let v;
    if (key === 'stress' || key === 'arousal' || key === 'load') v = fin(metrics[key]);
    else if (key === 'quality') v = fin(o.quality);
    else if (key === 'stability') v = fin(o.stability);
    else v = fin(au[key]);
    out[key] = v == null ? null : v;
  }
  return out;
}

/**
 * 确定性合成保形校准模型（用于运行时灰度链路演示）。syntheticOnly=true，
 * 只用于验证“预测集”管线，不构成真实覆盖保证；真实校准模型需由 ACC-02 数据拟合并通过参数传入。
 */
export function createDemoConformalModel(opts = {}) {
  const O = INFERENCE_DEFAULTS;
  const classes = Array.isArray(opts.classes) && opts.classes.length >= 2 ? opts.classes.map(String) : [...O.classes];
  const K = classes.length;
  const perClass = Math.max(5, Math.floor(Number(opts.perClass) || O.demoCalibrationPerClass));
  const alpha = Number.isFinite(Number(opts.alpha)) ? Number(opts.alpha) : O.alpha;
  let state = (Number.isFinite(Number(opts.seed)) ? Math.floor(Number(opts.seed)) : O.seed) >>> 0 || 1;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const samples = [];
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < perClass; j++) {
      const pTrue = 0.5 + 0.42 * next();
      const rest = Math.max(0, 1 - pTrue);
      const probs = new Array(K).fill(0);
      probs[i] = pTrue;
      if (K === 2) {
        probs[1 - i] = rest;
      } else {
        // 其余概率按确定性权重分给其它类别
        const w = [];
        let sum = 0;
        for (let k = 0; k < K; k++) {
          if (k === i) { w.push(0); continue; }
          const x = 0.15 + next();
          w.push(x);
          sum += x;
        }
        for (let k = 0; k < K; k++) if (k !== i) probs[k] = rest * (w[k] / sum);
      }
      const tot = probs.reduce((a, b) => a + b, 0);
      samples.push({ probs: probs.map((p) => p / tot), label: classes[i] });
    }
  }
  const model = fitConformalModel(samples, { classes, alpha });
  return {
    ...model,
    syntheticOnly: true,
    source: 'synthetic-demo-calibration',
    note: '演示用合成保形校准集（syntheticOnly=true）：仅验证预测集管线，不构成真实覆盖保证；真实校准需 ACC-02 数据拟合。',
  };
}

/** 新建运行时推断引擎（灰度）。不修改入参 opts；默认使用演示用合成保形校准模型。 */
export function createRuntimeInference(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const particleCount = Math.max(50, Math.min(2000, Math.floor(Number(o.particleCount) || INFERENCE_DEFAULTS.particleCount)));
  const seed = Number.isFinite(Number(o.seed)) ? Math.floor(Number(o.seed)) : INFERENCE_DEFAULTS.seed;
  const alpha = Number.isFinite(Number(o.alpha)) ? clamp(Number(o.alpha), 0.001, 0.5) : INFERENCE_DEFAULTS.alpha;
  let conformalModel;
  let conformalSyntheticOnly = true;
  if (o.conformalModel && o.conformalModel.available === true && Array.isArray(o.conformalModel.classes) && Array.isArray(o.conformalModel.scores) && o.conformalModel.scores.length) {
    conformalModel = o.conformalModel;
    conformalSyntheticOnly = o.conformalModel.syntheticOnly !== false;
  } else {
    conformalModel = createDemoConformalModel({ alpha, seed });
  }
  return {
    schema: 'microx-runtime-state-inference-engine',
    version: 1,
    syntheticOnly: true,
    evidenceLevel: INFERENCE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    options: { particleCount, seed, alpha, oodIntervalSec: INFERENCE_DEFAULTS.oodIntervalSec, featureKeys: [...INFERENCE_DEFAULTS.featureKeys] },
    filter: createLatentStateFilter({ particleCount, seed }),
    conformalModel,
    conformalSyntheticOnly,
    oodModel: null,
    oodReferenceBuffer: [],
    recentFeatures: [],
    ood: { available: false, status: 'unavailable', reason: 'insufficient-reference', alarm: false, reasons: [] },
    lastOodAt: -Infinity,
    steps: 0,
    lastOutput: null,
  };
}

function compactStates(states) {
  const out = {};
  for (const name of ['valence', 'arousal', 'load', 'engagement']) {
    const s = states?.[name];
    if (!s) continue;
    out[name] = { mean: r6(s.mean), sd: r6(s.sd), ci50: s.ci50, ci80: s.ci80, ci95: s.ci95 };
  }
  return out;
}

/**
 * 单步运行时推断（纯函数式：返回新 engine + output，不修改入参）。
 * @param {object} engine createRuntimeInference 返回的引擎
 * @param {object} input 运行时帧输入（见 observationFromRuntime）
 * @param {object} [opts]
 */
export function stepRuntimeInference(engine, input, opts = {}) {
  const base = { schema: 'microx-runtime-state-inference-output', version: 1, available: false, reason: null, evidenceLevel: INFERENCE_DEFAULTS.evidenceLevel, syntheticOnly: true, noAccuracyClaim: true, caveat: INFERENCE_CAVEAT };
  if (!engine || engine.schema !== 'microx-runtime-state-inference-engine' || engine.version !== 1 || !engine.filter) {
    return { engine, output: { ...base, reason: 'invalid-engine' } };
  }
  const observation = observationFromRuntime(input);
  const res = stepLatentStateFilter(engine.filter, observation);
  if (!res.available) return { engine, output: { ...base, reason: res.reason || 'filter-unavailable' } };

  const regimePosterior = res.step.regimePosterior || {};
  const psRaw = conformalPredictionSet(regimePosterior, engine.conformalModel, { alpha: engine.options.alpha });
  const predictionSet = {
    available: psRaw.available === true,
    reason: psRaw.reason || null,
    classes: psRaw.classes || [],
    members: psRaw.members || [],
    size: psRaw.size || 0,
    alpha: psRaw.alpha ?? engine.options.alpha,
    targetCoverage: psRaw.targetCoverage ?? null,
    quantile: psRaw.quantile ?? null,
    full: !!psRaw.full,
    fallbackToTop: !!psRaw.fallbackToTop,
    allClasses: psRaw.allClasses || [],
    syntheticOnly: engine.conformalSyntheticOnly !== false,
  };

  // OOD：前 N 个有效帧作参考；随后每 oodIntervalSec 在最近窗口上评估（节流；失败不影响主流）
  const featureObj = extractInferenceFeatures(input);
  const validFeature = INFERENCE_DEFAULTS.featureKeys.some((k) => featureObj[k] != null);
  const tNow = observation.t != null ? observation.t : (Number.isFinite(Number(input?.t)) ? Number(input.t) : engine.steps);
  const refCap = INFERENCE_DEFAULTS.oodReferenceSamples;
  const referenceBuffer = validFeature && engine.oodReferenceBuffer.length < refCap
    ? [...engine.oodReferenceBuffer, featureObj]
    : engine.oodReferenceBuffer;
  const recent = validFeature
    ? [...engine.recentFeatures, featureObj].slice(-INFERENCE_DEFAULTS.oodWindow)
    : engine.recentFeatures;
  let oodModel = engine.oodModel;
  let ood = engine.ood;
  let lastOodAt = engine.lastOodAt;
  const shouldEval = validFeature
    && referenceBuffer.length >= INFERENCE_DEFAULTS.oodMinReference
    && recent.length >= INFERENCE_DEFAULTS.oodMinWindow
    && (!Number.isFinite(engine.lastOodAt) || tNow - engine.lastOodAt >= INFERENCE_DEFAULTS.oodIntervalSec);
  if (shouldEval) {
    try {
      if (!oodModel) {
        const fit = fitOodReference(referenceBuffer.slice(), { features: [...INFERENCE_DEFAULTS.featureKeys], maxRefSamples: refCap });
        oodModel = fit && fit.available === true ? fit : null;
      }
      if (oodModel) {
        const ev = evaluateOod(recent.slice(), oodModel, {
          seed: engine.options.seed,
          bootstrap: INFERENCE_DEFAULTS.oodBootstrap,
          permutations: INFERENCE_DEFAULTS.oodPermutations,
          maxEnergySamples: INFERENCE_DEFAULTS.oodMaxEnergySamples,
          maxTestSamples: INFERENCE_DEFAULTS.oodMaxTestSamples,
          minTestSamples: INFERENCE_DEFAULTS.oodMinWindow,
        });
        ood = {
          available: ev.available === true,
          status: ev.status || 'unavailable',
          alarm: ev.alarm === true,
          reasons: Array.isArray(ev.reasons) ? ev.reasons.slice(0, 8) : [],
          reason: ev.reason || null,
          referenceSamples: referenceBuffer.length,
          windowSamples: recent.length,
          syntheticOnly: true,
          evidenceLevel: INFERENCE_DEFAULTS.evidenceLevel,
          noAccuracyClaim: true,
        };
        lastOodAt = tNow;
      }
    } catch {
      // OOD 是附加告警，失败时保持上一次状态（不拖垮主流）
    }
  }

  const mechanism = { map: res.step.mapRegime, posterior: { ...regimePosterior } };
  const output = {
    ...base,
    available: true,
    t: r6(tNow),
    step: res.step.index,
    observation,
    mechanism,
    latent: compactStates(res.step.states),
    predictionSet,
    ood,
    ess: res.step.ess,
    observedStates: res.step.observedStates,
    missingStates: res.step.missingStates,
  };
  const nextEngine = {
    ...engine,
    filter: res.state,
    oodModel,
    oodReferenceBuffer: referenceBuffer,
    recentFeatures: recent,
    ood,
    lastOodAt,
    steps: engine.steps + 1,
    lastOutput: output,
  };
  void opts;
  return { engine: nextEngine, output };
}

/** 把运行时输出压缩成可放进事件/报告/导出的快照（只保留关键字段） */
export function compactInferenceSnapshot(output) {
  if (!output || output.available !== true) return null;
  return {
    schema: INFERENCE_DEFAULTS.schema,
    version: INFERENCE_DEFAULTS.version,
    t: output.t,
    step: output.step,
    statePosterior: {
      mechanism: { map: output.mechanism.map, posterior: output.mechanism.posterior },
      latent: output.latent,
    },
    predictionSet: {
      available: output.predictionSet.available,
      classes: output.predictionSet.classes,
      size: output.predictionSet.size,
      alpha: output.predictionSet.alpha,
      targetCoverage: output.predictionSet.targetCoverage,
      syntheticOnly: output.predictionSet.syntheticOnly,
    },
    oodStatus: output.ood?.status || 'unavailable',
    oodAlarm: output.ood?.alarm === true,
    oodReasons: Array.isArray(output.ood?.reasons) ? output.ood.reasons.slice(0, 8) : [],
    syntheticOnly: true,
    evidenceLevel: INFERENCE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    caveat: INFERENCE_CAVEAT,
  };
}

/** 报告 meta 用摘要：不含每帧大数组，只列最新后验/预测集/OOD 状态与声明 */
export function buildInferenceMeta(output) {
  if (!output || output.available !== true) {
    return { enabled: false, schema: INFERENCE_DEFAULTS.schema, version: INFERENCE_DEFAULTS.version, evidenceLevel: INFERENCE_DEFAULTS.evidenceLevel, syntheticOnly: true, noAccuracyClaim: true };
  }
  return {
    enabled: true,
    schema: INFERENCE_DEFAULTS.schema,
    version: INFERENCE_DEFAULTS.version,
    mode: 'gray-flag',
    latest: compactInferenceSnapshot(output),
    syntheticOnly: true,
    evidenceLevel: INFERENCE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    caveat: INFERENCE_CAVEAT,
  };
}
