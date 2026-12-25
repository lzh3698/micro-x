/**
 * conformal.js — 候选批次 89（第八十九批）：保形预测集与在线覆盖控制（纯函数，无 DOM/无外部依赖）
 *
 * 目标：对分类/情绪/AU 状态输出“预测集”（而非单一标签）并用有限样本覆盖保证替代“看起来准”；
 *       在分布漂移下用自适应共形推断（ACI）在线调整误覆盖率 α，使经验覆盖维持目标附近且不无限放宽。
 *  - 分裂共形 LAC 非一致性分数：s_i = 1 − p_i(y_i)；阈值 q 取校准分数的 ⌈(n+1)(1−α)⌉/n 分位；
 *  - fitConformalModel(calibrationSamples, opts)：拟合校准模型（classes/alpha/scores/quantile/skipped）；
 *  - conformalQuantile(scores, alpha)：有限样本分位（k>n 时保守取 1 → 全类集）；
 *  - conformalPredictionSet(probs, model, opts)：输出预测集（成员按概率降序；空集默认回退 top-1，可 keep-empty；全类集显式标记）；
 *  - evaluateConformalSets(setsOrSamples, labels, opts)：经验覆盖、平均集合大小、空集/全类集率、逐类覆盖、Wilson 95% CI；
 *  - updateAciAlpha(alpha, covered, opts) / runAciStream(model, streamSamples, opts)：
 *      α_{t+1} = clip(α_t + γ·(α_target − 1{未覆盖}), [minAlpha, maxAlpha])；
 *      漂移下持续未覆盖 → α 下降 → 分位阈值提高 → 预测集放宽；过覆盖 → α 上升 → 收紧；α 始终有界。
 *
 * 边界：有限样本覆盖保证成立的前提是校准与测试可交换（i.i.d./可交换）；真实分布漂移/时间相关下
 *       不保证逐点覆盖，ACI 仅提供长期平均覆盖的自适应控制且依赖超参（γ、α 界）。
 *       全部阈值/合成夹具验证仅检验公式、管线与确定性，不代表真实准确率、实证覆盖或诊断/测谎结论（真实数据待 ACC-02）。
 */
export const CONFORMAL_DEFAULTS = Object.freeze({
  alpha: 0.1,
  minCalibrationSamples: 20,
  maxClasses: 64,
  maxCalibrationSamples: 5000,
  aciGamma: 0.005,
  aciMinAlpha: 0.001,
  aciMaxAlpha: 0.5,
  aciWindows: 5,
  minStreamSamples: 10,
  tolerance: 0.05,
  emptySetPolicy: 'top-1',
});

const round = (v, n = 6) => Number((Number.isFinite(Number(v)) ? Number(v) : 0).toFixed(n));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => clamp(v, 0, 1);
const clampNum = (v, lo, hi, fb) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};
const clampInt = (v, lo, hi, fb) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};
const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const sortedNums = (arr) => arr.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
function subsampleEvenly(arr, max) {
  const n = arr.length;
  if (max <= 0 || n === 0) return [];
  if (max >= n) return arr.slice();
  if (max === 1) return [arr[Math.floor((n - 1) / 2)]];
  const out = [];
  let last = -1;
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * (n - 1)) / (max - 1));
    if (idx !== last) { out.push(arr[idx]); last = idx; }
  }
  return out;
}

function resolveSamples(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.samples)) return input.samples;
  return [];
}

function resolveClasses(samples, opts) {
  if (Array.isArray(opts?.classes) && opts.classes.length) {
    return [...new Set(opts.classes.map((c) => String(c)).filter((c) => c !== ''))];
  }
  let maxLen = 0;
  let objectKeys = null;
  for (const s of samples) {
    const p = s && typeof s === 'object' && !Array.isArray(s) ? (s.probs ?? s.probabilities) : null;
    if (Array.isArray(p)) maxLen = Math.max(maxLen, p.length);
    else if (p && typeof p === 'object') {
      const keys = Object.keys(p);
      if (!objectKeys && keys.length) objectKeys = keys;
    }
  }
  if (objectKeys) return objectKeys.slice().sort();
  if (maxLen > 0) return Array.from({ length: maxLen }, (_, i) => String(i));
  return [];
}

function parseProbs(probs, classes) {
  const K = classes.length;
  if (!probs || K < 2) return null;
  const p = new Array(K);
  if (Array.isArray(probs)) {
    if (probs.length < K) return null;
    for (let i = 0; i < K; i++) p[i] = Number(probs[i]);
  } else if (typeof probs === 'object') {
    for (let i = 0; i < K; i++) p[i] = Number(probs[classes[i]]);
  } else {
    return null;
  }
  let sum = 0;
  for (let i = 0; i < K; i++) {
    if (!Number.isFinite(p[i]) || p[i] < 0) return null;
    sum += p[i];
  }
  if (!(sum > 0)) return null;
  for (let i = 0; i < K; i++) p[i] /= sum;
  return p;
}

function resolveLabelIndex(sample, classes) {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return -1;
  const raw = sample.label ?? sample.y ?? sample.truth;
  if (raw == null) return -1;
  const s = String(raw);
  const idx = classes.indexOf(s);
  if (idx >= 0) return idx;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < classes.length) return raw;
  return -1;
}

function wilsonInterval(k, n, z = 1.959963984540054) {
  if (!(n > 0)) return [0, 1];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return [round(clamp01(center - half), 4), round(clamp01(center + half), 4)];
}

/**
 * 有限样本保形分位：分数升序第 ⌈(n+1)(1−α)⌉ 个（1-based）；k>n 时返回保守上界 1（对 [0,1] 分数等价全类集）。
 * @param {number[]} scores 校准非一致性分数（任意有限值；LAC 下 ∈[0,1]）
 * @param {number} [alpha=0.1] 目标误覆盖率
 */
export function conformalQuantile(scores, alpha = CONFORMAL_DEFAULTS.alpha) {
  const D = CONFORMAL_DEFAULTS;
  const a = clampNum(alpha, 0.001, 0.5, D.alpha);
  const sorted = sortedNums(Array.isArray(scores) ? scores : []);
  const n = sorted.length;
  const base = { schema: 'microx-conformal-quantile', available: false, reason: null, quantile: null, rank: null, rankExceeds: false, n, alpha: a, targetCoverage: round(1 - a, 6) };
  if (!n) return { ...base, reason: 'no-calibration-scores' };
  const k = Math.ceil((n + 1) * (1 - a) - 1e-9);
  if (k > n) {
    return {
      ...base, available: true, quantile: 1, rank: n + 1, rankExceeds: true,
      note: '⌈(n+1)(1−α)⌉ > n：有限样本分位超出校准分数范围，保守取上界 1（LAC 下输出全类集）',
    };
  }
  const rank = Math.max(1, k);
  return { ...base, available: true, quantile: round(sorted[rank - 1], 8), rank, rankExceeds: false };
}

/**
 * 分裂共形校准（LAC：score = 1 − p_true）。
 * @param {Array<{probs:number[]|Record<string,number>, label:string|number}>|{samples:Array}} calibrationSamples
 * @param {{alpha?:number, classes?:string[], minCalibrationSamples?:number, maxClasses?:number, maxCalibrationSamples?:number}} [opts]
 */
export function fitConformalModel(calibrationSamples, opts = {}) {
  const D = CONFORMAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-conformal-model', version: 1,
    method: 'split conformal LAC (nonconformity score = 1 - p_true); finite-sample quantile ceil((n+1)(1-alpha))',
    evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
  };
  const unavailable = (reason, extra = {}) => ({
    ...base, available: false, reason, classes: [], alpha: clampNum(o.alpha, 0.001, 0.5, D.alpha),
    targetCoverage: null, calibrationSamples: 0, scores: [], quantile: null, ...extra,
  });
  const raw = resolveSamples(calibrationSamples);
  const alpha = clampNum(o.alpha, 0.001, 0.5, D.alpha);
  const maxClasses = clampInt(o.maxClasses, 2, 1000, D.maxClasses);
  const minCalibration = clampInt(o.minCalibrationSamples, 3, 100000, D.minCalibrationSamples);
  const maxCalibration = clampInt(o.maxCalibrationSamples, minCalibration, 200000, D.maxCalibrationSamples);
  const classes = resolveClasses(raw, o);
  if (!raw.length) return unavailable('no-calibration-samples', { classes, alpha });
  if (classes.length < 2) return unavailable('too-few-classes', { classes, totalSamples: raw.length });
  if (classes.length > maxClasses) return unavailable('too-many-classes', { classes: classes.slice(0, maxClasses), classCount: classes.length, totalSamples: raw.length });
  const skipped = { invalidProbabilities: 0, missingOrMismatchedLabel: 0 };
  const scores = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) { skipped.invalidProbabilities += 1; continue; }
    const p = parseProbs(s.probs ?? s.probabilities, classes);
    if (!p) { skipped.invalidProbabilities += 1; continue; }
    const idx = resolveLabelIndex(s, classes);
    if (idx < 0) { skipped.missingOrMismatchedLabel += 1; continue; }
    scores.push(round(clamp01(1 - p[idx]), 8));
  }
  scores.sort((a, b) => a - b);
  const capped = scores.length > maxCalibration ? subsampleEvenly(scores, maxCalibration) : scores;
  const token = { ...base, available: true, classes, alpha, targetCoverage: round(1 - alpha, 6), totalSamples: raw.length };
  if (capped.length < minCalibration) {
    return {
      ...token, available: false, reason: 'insufficient-calibration-samples',
      calibrationSamples: capped.length, minCalibrationSamples: minCalibration, totalSamples: raw.length,
      scores: [], quantile: null, skipped,
    };
  }
  const q = conformalQuantile(capped, alpha);
  const warnings = [];
  if (capped.length < 30) warnings.push({ code: 'small-calibration', calibrationSamples: capped.length, message: `有效校准样本仅 ${capped.length} 条（<30）：分位阈值不稳定，仅作探索性参考` });
  if (scores.length > capped.length) warnings.push({ code: 'calibration-truncated', dropped: scores.length - capped.length, maxCalibrationSamples: maxCalibration, message: `校准样本超过上限 ${maxCalibration}，已截断` });
  if (skipped.invalidProbabilities > 0) warnings.push({ code: 'invalid-probabilities', count: skipped.invalidProbabilities, message: `${skipped.invalidProbabilities} 条样本概率非法（负值/非有限/零和/长度不足），已跳过` });
  if (skipped.missingOrMismatchedLabel > 0) warnings.push({ code: 'label-mismatch', count: skipped.missingOrMismatchedLabel, message: `${skipped.missingOrMismatchedLabel} 条样本标签缺失或不在 classes 中，已跳过` });
  if (q.rankExceeds) warnings.push({ code: 'rank-exceeds', n: capped.length, alpha, message: '有限样本分位秩超出 n（样本量相对目标覆盖不足）：预测集将保守取全类集，需增加校准样本或放宽 alpha' });
  return {
    ...token, reason: null, calibrationSamples: capped.length, minCalibrationSamples: minCalibration,
    maxClasses, scores: capped, quantile: q.quantile, quantileRank: q.rank, rankExceeds: q.rankExceeds,
    skipped, warnings,
    note: '分裂共形 LAC：有限样本边缘覆盖保证 P(Y∈C(X)) ≥ 1−α 以校准/测试可交换为前提；预测集大小反映不确定性，不代表真实准确率或诊断结论。',
  };
}

/**
 * 由校准模型与当前类别概率构造保形预测集。
 * @param {number[]|Record<string,number>} probs 类别概率（自动归一化；全非负有限且和>0）
 * @param {object} model fitConformalModel 返回值（可 JSON 往返）
 * @param {{alpha?:number, emptySetPolicy?:'top-1'|'keep-empty'}} [opts]
 */
export function conformalPredictionSet(probs, model, opts = {}) {
  const D = CONFORMAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-conformal-prediction-set', version: 1, available: false, reason: null,
    classes: [], members: [], size: 0, empty: false, full: false, rawEmpty: false, fallbackToTop: false,
    noAccuracyClaim: true, evidenceLevel: 'synthetic_or_reference_only',
  };
  if (!model || model.available !== true || !Array.isArray(model.classes) || model.classes.length < 2 || !Array.isArray(model.scores) || !model.scores.length) {
    return { ...base, reason: 'no-conformal-model' };
  }
  const classes = model.classes.map(String);
  const K = classes.length;
  const alpha = clampNum(o.alpha ?? model.alpha, 0.001, 0.5, model.alpha ?? D.alpha);
  const p = parseProbs(probs, classes);
  if (!p) return { ...base, reason: 'invalid-probabilities', alpha };
  const q = conformalQuantile(model.scores, alpha);
  if (!q.available) return { ...base, reason: q.reason || 'no-calibration-scores', alpha };
  const threshold = 1 - q.quantile;
  const members = [];
  for (let i = 0; i < K; i++) {
    if (1 - p[i] <= q.quantile + 1e-9) members.push({ class: classes[i], prob: round(p[i], 6), index: i });
  }
  members.sort((a, b) => (b.prob - a.prob) || (a.index - b.index));
  let topIdx = 0;
  for (let i = 1; i < K; i++) if (p[i] > p[topIdx]) topIdx = i;
  const rawEmpty = members.length === 0;
  const policy = o.emptySetPolicy === 'keep-empty' ? 'keep-empty' : (o.emptySetPolicy === 'top-1' || o.emptySetPolicy == null ? 'top-1' : D.emptySetPolicy);
  let chosen = members;
  let fallbackToTop = false;
  if (rawEmpty && policy === 'top-1') {
    chosen = [{ class: classes[topIdx], prob: round(p[topIdx], 6), index: topIdx }];
    fallbackToTop = true;
  }
  const setClasses = chosen.map((m) => m.class);
  const size = setClasses.length;
  return {
    ...base, available: true, reason: null,
    classes: setClasses, members: chosen.map((m) => ({ class: m.class, prob: m.prob })),
    size, empty: size === 0, full: size === K, rawEmpty, fallbackToTop, emptySetPolicy: policy,
    alpha: q.alpha, targetCoverage: q.targetCoverage, quantile: q.quantile, threshold: round(threshold, 8),
    rank: q.rank, rankExceeds: q.rankExceeds,
    topClass: classes[topIdx], topProb: round(p[topIdx], 6),
    calibrationSamples: Number.isFinite(Number(model.calibrationSamples)) ? Number(model.calibrationSamples) : model.scores.length,
    allClasses: classes.slice(),
  };
}

function normalizeConformalPairs(input, labels) {
  const pairs = [];
  const push = (set, label) => {
    if (!Array.isArray(set) || label == null) return;
    pairs.push({ set: set.map(String), label: String(label) });
  };
  if (Array.isArray(input)) {
    if (Array.isArray(labels)) {
      input.forEach((item, i) => {
        const set = Array.isArray(item) ? item
          : (item && typeof item === 'object' && Array.isArray(item.classes) ? item.classes
            : (item && typeof item === 'object' && Array.isArray(item.set) ? item.set : null));
        push(set, labels[i]);
      });
    } else {
      for (const item of input) {
        if (!item || typeof item !== 'object') continue;
        const set = Array.isArray(item.set) ? item.set
          : (Array.isArray(item.classes) ? item.classes
            : (Array.isArray(item.predictionSet?.classes) ? item.predictionSet.classes : null));
        push(set, item.label ?? item.truth ?? item.y);
      }
    }
  } else if (input && typeof input === 'object' && Array.isArray(input.sets) && Array.isArray(input.labels)) {
    input.sets.forEach((item, i) => {
      const set = Array.isArray(item) ? item : (item && Array.isArray(item.classes) ? item.classes : null);
      push(set, input.labels[i]);
    });
  }
  return pairs;
}

/**
 * 评估保形预测集：经验覆盖、平均集合大小、空集/全类集率、逐类覆盖、Wilson 95% CI。
 * @param {Array<{set?:string[], classes?:string[], label?:string|number}>|Array<string[]>|{sets:Array, labels:Array}} input
 * @param {string[]|number[]} [labels] 当 input 为集合数组时对应标签
 * @param {{targetCoverage?:number, alpha?:number, tolerance?:number, classes?:string[]}} [opts]
 */
export function evaluateConformalSets(input, labels = null, opts = {}) {
  const D = CONFORMAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-conformal-evaluation', version: 1, evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
  };
  const targetCoverage = Number.isFinite(Number(o.targetCoverage)) && Number(o.targetCoverage) > 0 && Number(o.targetCoverage) <= 1
    ? Number(o.targetCoverage)
    : (Number.isFinite(Number(o.alpha)) && Number(o.alpha) > 0 && Number(o.alpha) < 1 ? 1 - Number(o.alpha) : 1 - D.alpha);
  const tolerance = clampNum(o.tolerance, 0, 1, D.tolerance);
  const pairs = normalizeConformalPairs(input, labels);
  if (!pairs.length) {
    return {
      ...base, available: false, reason: 'no-scorable-pairs', n: 0, covered: 0, coverage: null, targetCoverage: round(targetCoverage, 6),
      gap: null, absGap: null, meetsTarget: false, tolerance, withinTolerance: false, coverageCi95: null,
      averageSetSize: null, emptyCount: 0, emptyRate: null, fullCount: 0, fullRate: null, distinctClasses: 0, byClass: {},
      note: '无有效 (预测集, 标签) 配对：无法评估覆盖。',
    };
  }
  const universe = new Set();
  if (Array.isArray(o.classes)) for (const c of o.classes) universe.add(String(c));
  for (const p of pairs) {
    for (const c of p.set) universe.add(c);
    universe.add(p.label);
  }
  const K = Math.max(1, universe.size);
  let covered = 0;
  let sizeSum = 0;
  let emptyCount = 0;
  let fullCount = 0;
  const stats = new Map();
  for (const p of pairs) {
    const uniq = [...new Set(p.set)];
    const isCovered = uniq.includes(p.label);
    if (isCovered) covered += 1;
    sizeSum += uniq.length;
    if (uniq.length === 0) emptyCount += 1;
    if (uniq.length >= K) fullCount += 1;
    if (!stats.has(p.label)) stats.set(p.label, { n: 0, covered: 0 });
    const st = stats.get(p.label);
    st.n += 1;
    if (isCovered) st.covered += 1;
  }
  const n = pairs.length;
  const coverage = covered / n;
  const gap = coverage - targetCoverage;
  const byClass = {};
  for (const key of [...stats.keys()].sort()) {
    const st = stats.get(key);
    byClass[key] = { n: st.n, covered: st.covered, coverage: round(st.covered / st.n, 4) };
  }
  return {
    ...base, available: true, reason: null, n, covered,
    coverage: round(coverage, 4), targetCoverage: round(targetCoverage, 6), gap: round(gap, 4), absGap: round(Math.abs(gap), 4),
    meetsTarget: coverage >= targetCoverage - 1e-12, tolerance,
    withinTolerance: Math.abs(gap) <= tolerance + 1e-12,
    coverageCi95: wilsonInterval(covered, n),
    averageSetSize: round(sizeSum / n, 4), emptyCount, emptyRate: round(emptyCount / n, 4),
    fullCount, fullRate: round(fullCount / n, 4), distinctClasses: K, byClass,
    note: '经验覆盖描述当前有限测试样本；在可交换性成立时分裂共形提供边缘覆盖保证，非可交换/漂移下不保证；不代表真实准确率或诊断结论。',
  };
}

/**
 * ACI 单步更新：α_{t+1} = clip(α_t + γ·(α_target − 1{未覆盖}), [minAlpha, maxAlpha])。
 * 未覆盖(err=1) → α 下降 → 分位阈值提高 → 预测集放宽；覆盖(err=0) → α 上升 → 收紧。
 * @param {number} alpha 当前 α_t
 * @param {boolean|number} covered 该步是否覆盖真实标签
 * @param {{alphaTarget?:number, gamma?:number, minAlpha?:number, maxAlpha?:number}} [opts]
 */
export function updateAciAlpha(alpha, covered, opts = {}) {
  const D = CONFORMAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const alphaTarget = clampNum(o.alphaTarget ?? o.alpha, 0.001, 0.5, D.alpha);
  const gamma = clampNum(o.gamma ?? o.aciGamma, 0, 1, D.aciGamma);
  const minAlpha = clampNum(o.minAlpha, 0.001, 0.5, Math.min(D.aciMinAlpha, alphaTarget));
  const maxAlpha = Math.max(minAlpha, clampNum(o.maxAlpha, 0.001, 0.9, Math.max(D.aciMaxAlpha, minAlpha)));
  const prev = clampNum(alpha, minAlpha, maxAlpha, clamp(alphaTarget, minAlpha, maxAlpha));
  const hit = covered === true || covered === 1;
  const err = hit ? 0 : 1;
  const raw = prev + gamma * (alphaTarget - err);
  const next = clamp(raw, minAlpha, maxAlpha);
  return {
    schema: 'microx-conformal-aci-update', alpha: round(next, 8), previous: round(prev, 8),
    alphaTarget, gamma, error: err, covered: hit, clamped: Math.abs(next - raw) > 1e-12,
    delta: round(next - prev, 8), minAlpha, maxAlpha,
  };
}

/**
 * 在有序样本流上运行 ACI（自适应共形推断），返回每步 α/集合大小/覆盖、窗口覆盖与最终 α；α 始终有界。
 * @param {object} model fitConformalModel 返回值
 * @param {Array<{probs:number[]|Record<string,number>, label:string|number}>|{samples:Array}} streamSamples 按时间顺序的样本
 * @param {{alpha?:number, alpha0?:number, gamma?:number, minAlpha?:number, maxAlpha?:number, emptySetPolicy?:string, windows?:number, minStreamSamples?:number, includeSteps?:boolean}} [opts]
 */
export function runAciStream(model, streamSamples, opts = {}) {
  const D = CONFORMAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-conformal-aci-stream', version: 1, evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    method: 'adaptive conformal inference: alpha_{t+1}=clip(alpha_t+gamma*(alphaTarget-1{not covered}), [minAlpha,maxAlpha])',
  };
  if (!model || model.available !== true || !Array.isArray(model.classes) || model.classes.length < 2 || !Array.isArray(model.scores) || !model.scores.length) {
    return { ...base, available: false, reason: 'no-conformal-model', steps: [], coverage: null, coverageByWindow: [], warnings: [] };
  }
  const raw = resolveSamples(streamSamples);
  const classes = model.classes.map(String);
  const alphaTarget = clampNum(o.alpha, 0.001, 0.5, model.alpha ?? D.alpha);
  const minAlpha = clampNum(o.minAlpha, 0.001, 0.5, Math.min(D.aciMinAlpha, alphaTarget));
  const maxAlpha = Math.max(minAlpha, clampNum(o.maxAlpha, 0.001, 0.9, Math.max(D.aciMaxAlpha, minAlpha)));
  const gamma = clampNum(o.gamma ?? o.aciGamma, 0, 1, D.aciGamma);
  const initialAlpha = clampNum(o.alpha0 ?? o.initialAlpha ?? alphaTarget, minAlpha, maxAlpha, clamp(alphaTarget, minAlpha, maxAlpha));
  const minStream = clampInt(o.minStreamSamples, 1, 100000, D.minStreamSamples);
  const policy = o.emptySetPolicy === 'keep-empty' ? 'keep-empty' : 'top-1';
  const skipped = { invalidProbabilities: 0, missingOrMismatchedLabel: 0 };
  const steps = [];
  const sets = [];
  const labels = [];
  let alpha = initialAlpha;
  let skippedSamples = 0;
  let skippedIdx = 0;
  for (const s of raw) {
    skippedIdx += 1;
    if (!s || typeof s !== 'object' || Array.isArray(s)) { skipped.invalidProbabilities += 1; continue; }
    const p = parseProbs(s.probs ?? s.probabilities, classes);
    if (!p) { skipped.invalidProbabilities += 1; continue; }
    const idx = resolveLabelIndex(s, classes);
    if (idx < 0) { skipped.missingOrMismatchedLabel += 1; continue; }
    const set = conformalPredictionSet(p, model, { alpha, emptySetPolicy: policy });
    if (!set.available) { skippedSamples += 1; continue; }
    const label = classes[idx];
    const covered = set.classes.includes(label);
    const upd = updateAciAlpha(alpha, covered, { alphaTarget, gamma, minAlpha, maxAlpha });
    steps.push({
      index: steps.length, sampleIndex: skippedIdx - 1, alpha: round(alpha, 8), quantile: set.quantile, threshold: set.threshold,
      size: set.size, covered, empty: set.empty, full: set.full, rawEmpty: set.rawEmpty, fallbackToTop: set.fallbackToTop,
      nextAlpha: upd.alpha, clamped: upd.clamped,
    });
    sets.push(set.classes);
    labels.push(label);
    alpha = upd.alpha;
  }
  if (steps.length < minStream) {
    return {
      ...base, available: false, reason: 'insufficient-stream-samples',
      alphaTarget, targetCoverage: round(1 - alphaTarget, 6), gamma, minAlpha, maxAlpha, initialAlpha: round(initialAlpha, 8),
      finalAlpha: round(alpha, 8), streamSamples: raw.length, evaluated: steps.length, minStreamSamples: minStream,
      skipped, steps: [], coverageByWindow: [], warnings: [],
    };
  }
  const ev = evaluateConformalSets(sets, labels, { targetCoverage: 1 - alphaTarget, tolerance: o.tolerance, classes });
  const n = steps.length;
  const w = Math.min(clampInt(o.windows, 1, 50, D.aciWindows), n);
  const coverageByWindow = [];
  for (let wi = 0; wi < w; wi++) {
    const from = Math.floor((wi * n) / w);
    const to = Math.floor(((wi + 1) * n) / w);
    const slice = steps.slice(from, Math.max(from, to));
    if (!slice.length) continue;
    const covCount = slice.filter((x) => x.covered).length;
    coverageByWindow.push({
      window: wi, from, to: to - 1, n: slice.length,
      coverage: round(covCount / slice.length, 4),
      averageSetSize: round(meanOf(slice.map((x) => x.size)), 4),
      alphaStart: slice[0].alpha, alphaEnd: slice[slice.length - 1].nextAlpha,
    });
  }
  const alphas = steps.flatMap((x) => [x.alpha, x.nextAlpha]);
  const alphaMinObserved = Math.min(...alphas);
  const alphaMaxObserved = Math.max(...alphas);
  const alphaBounded = alphaMinObserved >= minAlpha - 1e-9 && alphaMaxObserved <= maxAlpha + 1e-9;
  const warnings = [];
  if (skipped.invalidProbabilities > 0) warnings.push({ code: 'invalid-probabilities', count: skipped.invalidProbabilities, message: `${skipped.invalidProbabilities} 条流样本概率非法，已跳过且不更新 α` });
  if (skipped.missingOrMismatchedLabel > 0) warnings.push({ code: 'label-mismatch', count: skipped.missingOrMismatchedLabel, message: `${skipped.missingOrMismatchedLabel} 条流样本标签缺失或不在 classes 中，已跳过且不更新 α` });
  if (skippedSamples > 0) warnings.push({ code: 'prediction-set-unavailable', count: skippedSamples, message: `${skippedSamples} 条流样本无法构造预测集，已跳过` });
  if (alpha <= minAlpha + 1e-9 || alpha >= maxAlpha - 1e-9) warnings.push({ code: 'alpha-at-bound', alpha: round(alpha, 8), minAlpha, maxAlpha, message: '最终 α 触及边界：预测集可能持续偏宽/偏窄，需检查漂移强度或超参' });
  if (raw.length > n) warnings.push({ code: 'stream-samples-skipped', skipped: raw.length - n, message: `流中共 ${raw.length - n} 条样本被跳过（见 skipped/warnings）` });
  return {
    ...base, available: true, reason: null,
    alphaTarget, targetCoverage: round(1 - alphaTarget, 6), gamma, minAlpha, maxAlpha,
    initialAlpha: round(initialAlpha, 8), finalAlpha: round(alpha, 8),
    streamSamples: raw.length, evaluated: n, minStreamSamples: minStream, skipped,
    coverage: ev.coverage, covered: ev.covered, coverageGap: ev.gap, meetsTarget: ev.meetsTarget,
    coverageCi95: ev.coverageCi95, averageSetSize: ev.averageSetSize,
    emptyCount: ev.emptyCount, emptyRate: ev.emptyRate, fullCount: ev.fullCount, fullRate: ev.fullRate,
    byClass: ev.byClass, coverageByWindow,
    alphaMinObserved: round(alphaMinObserved, 8), alphaMaxObserved: round(alphaMaxObserved, 8), alphaBounded,
    steps: o.includeSteps === false ? [] : steps, warnings,
    note: 'ACI 在分布漂移/模型误校准下按反馈在线调整 α 以维持长期平均覆盖；并非逐点覆盖保证，且依赖 gamma/α 边界与可评估标签流；合成夹具验证不代表真实准确率或诊断结论。',
  };
}
