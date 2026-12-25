/**
 * ood.js — 候选批次 91（第八十八批）：OOD / 分布漂移检测（纯函数，无 DOM/无外部依赖）
 *
 * 目标：识别“没见过的人/场景/设备/通道缺失”，使状态推断更稳健。
 *  - fitOodReference(referenceSamples, opts)：从参考样本（个体校准期/训练参考分布）拟合特征均值、标准化、
 *    收缩协方差与逆协方差、各特征缺失率与参考向量子样本（确定性等距抽稀）；
 *  - bootstrapOodThreshold(model, opts)：对参考样本马氏距离做确定性自助法（bootstrap 分位阈值均值 + 百分位 CI）；
 *  - evaluateOod(currentSamples, model, opts)：当前样本逐样本马氏距离 vs 自助阈值、标准化能量距离置换检验、
 *    逐特征均值偏移 z / 标准差比 / 缺失通道 Δ，输出 status `in-distribution | ood | unavailable`、alarm、reasons、
 *    threshold/mahalanobis/energy/featureDrift/missing 与 warnings；
 *  - evaluateOodStratified(currentSamples, model, opts)：按设备/人群/场景等分层评估并汇总 alarmStrata/insufficientStrata；
 *  - combineOodAndDrift(oodResult, driftExport)：与既有校准漂移导出（calibration-drift.js buildCalibrationDriftExport）合并告警。
 *
 * 边界：全部阈值为合成夹具验证的默认启发式（马氏距离、能量距离、z、缺失率），不是真实 OOD 保证或诊断/测谎结论；
 *       无参考样本/样本不足/特征不足时明确 available:false + reason；真实分布阈值与设备/人群泛化仍待 ACC-02。
 */
export const OOD_DEFAULTS = Object.freeze({
  alpha: 0.05,
  bootstrap: 300,
  permutations: 200,
  seed: 42,
  covarianceShrinkage: 0.1,
  maxRefSamples: 300,
  maxTestSamples: 200,
  maxEnergySamples: 100,
  minRefSamples: 10,
  minTestSamples: 5,
  minFeatures: 2,
  maxFeatures: 64,
  alertOutlierFraction: 0.2,
  featureZThreshold: 3.0,
  missingDeltaThreshold: 0.2,
  minStratumSamples: 10,
});

const round = (v, n = 6) => Number((Number.isFinite(Number(v)) ? Number(v) : 0).toFixed(n));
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
const resolveSeed = (v, fb) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : fb;
};
const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const stdOf = (arr) => {
  const n = arr.length;
  if (n < 2) return 0;
  const m = meanOf(arr);
  let s = 0;
  for (const x of arr) s += (x - m) * (x - m);
  return Math.sqrt(s / (n - 1));
};
const sortedVals = (arr) => arr.slice().sort((a, b) => a - b);
const quantileSorted = (sorted, p) => {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
};
function lcg(seed) {
  let s = (Number(seed) >>> 0) || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
function subsampleEvenly(arr, max) {
  const n = arr.length;
  if (max <= 0 || n === 0) return [];
  if (max >= n) return arr.slice();
  if (max === 1) return [arr[0]];
  const out = [];
  let last = -1;
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * (n - 1)) / (max - 1));
    if (idx !== last) { out.push(arr[idx]); last = idx; }
  }
  return out;
}
function invertMatrix(mat) {
  const n = mat.length;
  if (!n) return null;
  const a = mat.map((row, i) => [...row.map((x) => (Number.isFinite(x) ? x : 0)), ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
    if (Math.abs(a[piv][col]) < 1e-12) return null;
    if (piv !== col) { const tmp = a[piv]; a[piv] = a[col]; a[col] = tmp; }
    const d = a[col][col];
    for (let j = 0; j < 2 * n; j++) a[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[col][j];
    }
  }
  const inv = a.map((row) => row.slice(n));
  for (const row of inv) for (const x of row) if (!Number.isFinite(x)) return null;
  return inv;
}
function resolveSamples(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.samples)) return input.samples;
  return [];
}
function valueAt(sample, feature) {
  if (sample == null) return NaN;
  if (Array.isArray(sample)) { const i = Number(feature); const v = Number(sample[i]); return Number.isFinite(v) ? v : NaN; }
  if (typeof sample !== 'object') return NaN;
  const v = sample[feature];
  return typeof v === 'number' || typeof v === 'string' ? (Number.isFinite(Number(v)) ? Number(v) : NaN) : NaN;
}
function resolveFeatures(raw, opts) {
  if (Array.isArray(opts?.features) && opts.features.length) return opts.features.map(String);
  const firstArray = raw.find((s) => Array.isArray(s));
  if (firstArray) return firstArray.map((_, i) => String(i));
  const keys = new Set();
  for (const s of raw) {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      for (const k of Object.keys(s)) if (Number.isFinite(Number(s[k])) && typeof s[k] !== 'boolean') keys.add(k);
    }
  }
  return [...keys].sort();
}
function vectorOf(sample, features) {
  const v = new Array(features.length);
  for (let i = 0; i < features.length; i++) v[i] = valueAt(sample, features[i]);
  return v;
}
const completeVector = (v) => v.every((x) => Number.isFinite(x));

/**
 * 从参考样本拟合 OOD 参考模型（均值/标准差/收缩协方差/逆协方差/缺失率/参考向量子样本）。
 * @param {Array<object|number[]>|{samples:Array}} referenceSamples
 * @param {{features?:string[], covarianceShrinkage?:number, maxRefSamples?:number, minRefSamples?:number, minFeatures?:number, maxFeatures?:number}} [opts]
 */
export function fitOodReference(referenceSamples, opts = {}) {
  const D = OOD_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const raw = resolveSamples(referenceSamples);
  const base = { schema: 'microx-ood-model', version: 1, method: 'gaussian reference (mean/covariance shrinkage) + empirical reference vectors', evidenceLevel: 'synthetic_or_reference_only' };
  const unavailable = (reason, extra = {}) => ({ ...base, available: false, reason, ...extra });
  const features = resolveFeatures(raw, o);
  const minFeatures = clampInt(o.minFeatures, 1, 1000, D.minFeatures);
  const maxFeatures = clampInt(o.maxFeatures, 2, 1000, D.maxFeatures);
  const minRefSamples = clampInt(o.minRefSamples, 3, 100000, D.minRefSamples);
  if (!raw.length) return unavailable('no-reference-samples', { features });
  if (features.length < minFeatures) return unavailable('too-few-features', { features });
  if (features.length > maxFeatures) return unavailable('too-many-features', { features: features.slice(0, maxFeatures), featureCount: features.length });
  const complete = [];
  const missingCounts = new Array(features.length).fill(0);
  for (const s of raw) {
    const v = vectorOf(s, features);
    for (let i = 0; i < features.length; i++) if (!Number.isFinite(v[i])) missingCounts[i] += 1;
    if (completeVector(v)) complete.push(v);
  }
  const featureMissingRates = missingCounts.map((c) => round(c / raw.length, 4));
  if (complete.length < minRefSamples) {
    return unavailable('insufficient-reference-samples', { features, totalSamples: raw.length, completeSamples: complete.length, minRefSamples, featureMissingRates });
  }
  const p = features.length;
  const mean = new Array(p).fill(0);
  for (const v of complete) for (let i = 0; i < p; i++) mean[i] += v[i];
  for (let i = 0; i < p; i++) mean[i] /= complete.length;
  const std = new Array(p).fill(0);
  const cov = Array.from({ length: p }, () => new Array(p).fill(0));
  for (const v of complete) {
    for (let i = 0; i < p; i++) {
      const di = v[i] - mean[i];
      for (let j = i; j < p; j++) cov[i][j] += di * (v[j] - mean[j]);
    }
  }
  const denom = Math.max(1, complete.length - 1);
  for (let i = 0; i < p; i++) {
    for (let j = i; j < p; j++) { cov[i][j] /= denom; cov[j][i] = cov[i][j]; }
    std[i] = Math.sqrt(Math.max(0, cov[i][i]));
  }
  const lambda = clampNum(o.covarianceShrinkage, 0, 0.95, D.covarianceShrinkage);
  const traceAvg = meanOf(Array.from({ length: p }, (_, i) => cov[i][i]));
  const covReg = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => {
    const baseVal = (1 - lambda) * cov[i][j] + (i === j ? lambda * traceAvg + 1e-8 : 0);
    return round(baseVal, 10);
  }));
  const invCov = invertMatrix(covReg);
  if (!invCov) return unavailable('singular-covariance', { features, totalSamples: raw.length, completeSamples: complete.length });
  const maxRef = clampInt(o.maxRefSamples, 2, 100000, D.maxRefSamples);
  const referenceVectors = subsampleEvenly(complete, maxRef).map((v) => v.map((x) => round(x, 8)));
  const warnings = [];
  if (complete.length < 30) warnings.push({ code: 'small-reference', completeSamples: complete.length, message: `完整参考样本仅 ${complete.length} 条（<30）：协方差/阈值不稳定，仅作探索性参考` });
  if (raw.some((s) => { const v = vectorOf(s, features); return !completeVector(v); })) warnings.push({ code: 'reference-missing-values', excludedIncomplete: raw.length - complete.length, message: `参考样本中 ${raw.length - complete.length} 条含缺失/非有限特征，已从协方差拟合中排除（仅保留缺失率统计）` });
  if (lambda > 0) warnings.push({ code: 'covariance-shrinkage', shrinkage: lambda, message: `协方差按 λ=${lambda} 向对角均值收缩并加 1e-8 对角抖动以保证可逆` });
  return {
    ...base, available: true, reason: null, features,
    totalSamples: raw.length, completeSamples: complete.length,
    minRefSamples, maxRefSamples: maxRef, featuresCount: p,
    mean: mean.map((x) => round(x, 8)), std: std.map((x) => round(x, 8)),
    covariance: cov.map((row) => row.map((x) => round(x, 8))),
    covarianceShrinkage: lambda, covReg: covReg.map((row) => row.map((x) => round(x, 8))),
    invCov: invCov.map((row) => row.map((x) => round(x, 8))),
    featureMissingRates, referenceVectors, warnings,
  };
}

function mahalanobis(vec, mean, invCov) {
  const n = vec.length;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const di = vec[i] - mean[i];
    if (di === 0) continue;
    const row = invCov[i];
    let a = 0;
    for (let j = 0; j < n; j++) a += row[j] * (vec[j] - mean[j]);
    s += di * a;
  }
  return Math.sqrt(Math.max(0, s));
}

/**
 * 参考样本马氏距离的确定性自助法阈值（重采样参考向量的分位阈值，取 bootstrap 均值与百分位 CI）。
 * @param {object} model fitOodReference 返回值（可 JSON 往返）
 * @param {{alpha?:number, bootstrap?:number, seed?:number}} [opts]
 */
export function bootstrapOodThreshold(model, opts = {}) {
  const D = OOD_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const alpha = clampNum(o.alpha, 0.001, 0.5, D.alpha);
  const bootstrap = clampInt(o.bootstrap, 10, 5000, D.bootstrap);
  const seed = resolveSeed(o.seed, D.seed);
  if (!model || model.available !== true || !Array.isArray(model.features) || !Array.isArray(model.mean) || !Array.isArray(model.invCov) || !Array.isArray(model.referenceVectors) || model.referenceVectors.length < 2) {
    return { available: false, reason: 'no-reference-model', threshold: null, alpha, bootstrap, seed, referenceSamples: 0 };
  }
  const distances = model.referenceVectors.map((v) => mahalanobis(v, model.mean, model.invCov));
  const sorted = sortedVals(distances);
  const empiricalQuantile = quantileSorted(sorted, 1 - alpha);
  const n = distances.length;
  const rng = lcg((seed ^ 0x9e3779b9) >>> 0);
  const bootQ = new Array(bootstrap);
  for (let b = 0; b < bootstrap; b++) {
    const picked = new Array(n);
    for (let i = 0; i < n; i++) picked[i] = distances[Math.floor(rng() * n)];
    bootQ[b] = quantileSorted(sortedVals(picked), 1 - alpha);
  }
  bootQ.sort((a, b) => a - b);
  const ciLow = quantileSorted(bootQ, alpha / 2);
  const ciHigh = quantileSorted(bootQ, 1 - alpha / 2);
  const threshold = meanOf(bootQ);
  return {
    available: true, threshold: round(threshold, 6), empiricalQuantile: round(empiricalQuantile, 6),
    ciLow: round(ciLow, 6), ciHigh: round(ciHigh, 6), alpha, bootstrap, seed, referenceSamples: n,
    method: 'reference Mahalanobis-distance percentile (1−alpha) with deterministic bootstrap mean + percentile CI',
  };
}

function scaleVector(vec, mean, std) {
  return vec.map((x, i) => (x - mean[i]) / Math.max(1e-6, std[i]));
}
function energyDistanceTest(refVecs, curVecs, opts) {
  const D = OOD_DEFAULTS;
  const ref = subsampleEvenly(refVecs, clampInt(opts.maxEnergySamples, 4, 1000, D.maxEnergySamples));
  const cur = subsampleEvenly(curVecs, clampInt(opts.maxEnergySamples, 4, 1000, D.maxEnergySamples));
  const permutations = clampInt(opts.permutations, 20, 5000, D.permutations);
  const alpha = clampNum(opts.alpha, 0.001, 0.5, D.alpha);
  const seed = resolveSeed(opts.seed, D.seed);
  const R = ref.length; const C = cur.length;
  if (R < 3 || C < 3) return { available: false, reason: 'insufficient-energy-samples', distance: null, pValue: null, permutations, alpha, significant: false, refSamples: R, currentSamples: C };
  const pool = ref.concat(cur);
  const N = R + C;
  const dist = Array.from({ length: N }, () => new Float64Array(N));
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      let s = 0;
      for (let k = 0; k < pool[i].length; k++) { const d = pool[i][k] - pool[j][k]; s += d * d; }
      const v = Math.sqrt(s);
      dist[i][j] = v; dist[j][i] = v;
    }
  }
  const labels = new Uint8Array(N);
  for (let i = R; i < N; i++) labels[i] = 1;
  const statistic = (lab) => {
    let cross = 0; let wRef = 0; let wCur = 0;
    for (let i = 0; i < N; i++) {
      const li = lab[i];
      for (let j = i + 1; j < N; j++) {
        const d = dist[i][j];
        if (li !== lab[j]) cross += d;
        else if (li === 0) wRef += d;
        else wCur += d;
      }
    }
    const crossMean = cross / Math.max(1, R * C);
    const refMean = wRef / Math.max(1, (R * (R - 1)) / 2);
    const curMean = wCur / Math.max(1, (C * (C - 1)) / 2);
    return 2 * crossMean - refMean - curMean;
  };
  const obs = statistic(labels);
  const rng = lcg((seed ^ 0x85ebca6b) >>> 0);
  const permLabels = labels.slice();
  let exceed = 0;
  for (let b = 0; b < permutations; b++) {
    for (let i = N - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = permLabels[i]; permLabels[i] = permLabels[j]; permLabels[j] = t;
    }
    const stat = statistic(permLabels);
    if (stat >= obs - 1e-12) exceed += 1;
  }
  const pValue = (exceed + 1) / (permutations + 1);
  return {
    available: true, distance: round(Math.max(0, obs), 6), energy: round(obs, 6), pValue: round(pValue, 6), exceed, permutations,
    alpha, significant: pValue <= alpha, refSamples: R, currentSamples: C,
    method: 'two-sample energy distance (Euclidean, standardized features) with deterministic label-permutation test',
  };
}

/**
 * 评估当前样本相对参考模型的 OOD/漂移状态。
 * @param {Array<object|number[]>|{samples:Array}} currentSamples
 * @param {object} model fitOodReference 返回值（或 JSON 往返对象）
 * @param {object} [opts]
 */
export function evaluateOod(currentSamples, model, opts = {}) {
  const D = OOD_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = { schema: 'microx-ood-evaluation', version: 1, evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true, caveat: 'OOD/分布漂移检测为合成夹具验证的启发式分布比较工具（马氏距离/能量距离/特征 z/缺失通道），不代表真实准确率、OOD 保证或诊断/测谎结论；真实阈值与设备/人群泛化仍待 ACC-02。' };
  if (!model || model.available !== true || !Array.isArray(model.features) || !Array.isArray(model.mean) || !Array.isArray(model.invCov)) {
    return { ...base, available: false, reason: 'no-reference-model', status: 'unavailable', alarm: false, reasons: [] };
  }
  const raw = resolveSamples(currentSamples);
  const minTestSamples = clampInt(o.minTestSamples, 2, 100000, D.minTestSamples);
  const alpha = clampNum(o.alpha, 0.001, 0.5, D.alpha);
  const bootstrap = clampInt(o.bootstrap, 10, 5000, D.bootstrap);
  const permutations = clampInt(o.permutations, 20, 5000, D.permutations);
  const seed = resolveSeed(o.seed, D.seed);
  const alertFraction = clampNum(o.alertOutlierFraction, 0, 1, D.alertOutlierFraction);
  const zThr = clampNum(o.featureZThreshold, 0.1, 100, D.featureZThreshold);
  const missingDelta = clampNum(o.missingDeltaThreshold, 0, 1, D.missingDeltaThreshold);
  const features = model.features;
  const p = features.length;
  if (raw.length < minTestSamples) {
    return { ...base, available: false, reason: 'insufficient-current-samples', status: 'unavailable', alarm: false, reasons: [], samples: { current: raw.length, minTestSamples }, features };
  }
  const complete = [];
  const missingCounts = new Array(p).fill(0);
  for (const s of raw) {
    const v = vectorOf(s, features);
    for (let i = 0; i < p; i++) if (!Number.isFinite(v[i])) missingCounts[i] += 1;
    if (completeVector(v)) complete.push(v);
  }
  const currentMissingRates = missingCounts.map((c) => round(c / raw.length, 4));
  const threshold = bootstrapOodThreshold(model, { alpha, bootstrap, seed });
  const completeSub = subsampleEvenly(complete, clampInt(o.maxTestSamples, 2, 100000, D.maxTestSamples));
  const scores = completeSub.map((v) => mahalanobis(v, model.mean, model.invCov));
  const outlierCount = threshold.available ? scores.filter((d) => d > threshold.threshold + 1e-12).length : 0;
  const outlierFraction = raw.length ? outlierCount / raw.length : 0;
  const unscorableFraction = raw.length ? (raw.length - complete.length) / raw.length : 0;
  const sortedScores = sortedVals(scores);
  // 逐特征漂移
  const refMean = model.mean.map(Number);
  const refStd = Array.isArray(model.std) ? model.std.map(Number) : refMean.map(() => 0);
  const refMissing = Array.isArray(model.featureMissingRates) ? model.featureMissingRates.map(Number) : new Array(p).fill(0);
  const featureDrift = features.map((f, i) => {
    const vals = raw.map((s) => valueAt(s, f)).filter(Number.isFinite);
    const cMean = meanOf(vals);
    const cStd = stdOf(vals);
    const z = (cMean - refMean[i]) / Math.max(1e-6, refStd[i]);
    const stdRatio = refStd[i] > 1e-9 ? cStd / refStd[i] : null;
    const delta = currentMissingRates[i] - refMissing[i];
    return {
      feature: f, referenceMean: round(refMean[i], 4), currentMean: round(cMean, 4), z: round(z, 3),
      referenceStd: round(refStd[i], 4), currentStd: round(cStd, 4), stdRatio: stdRatio == null ? null : round(stdRatio, 3),
      missingRateReference: round(refMissing[i], 4), missingRateCurrent: round(currentMissingRates[i], 4), missingDelta: round(delta, 4),
      flaggedMeanShift: Math.abs(z) > zThr, flaggedMissing: delta > missingDelta + 1e-12,
    };
  }).sort((a, b) => Math.abs(b.z) - Math.abs(a.z) || a.feature.localeCompare(b.feature));
  const flaggedMean = featureDrift.filter((f) => f.flaggedMeanShift).map((f) => f.feature);
  const flaggedMissing = featureDrift.filter((f) => f.flaggedMissing).map((f) => f.feature);
  const missingFlagged = flaggedMissing.length > 0 || unscorableFraction > alertFraction + 1e-12;
  // 能量距离
  let energy = { available: false, reason: 'insufficient-samples', distance: null, pValue: null, permutations, alpha, significant: false };
  if (complete.length >= 3 && Array.isArray(model.referenceVectors) && model.referenceVectors.length >= 3) {
    const refScaled = model.referenceVectors.map((v) => scaleVector(v, model.mean, refStd));
    const curScaled = complete.map((v) => scaleVector(v, model.mean, refStd));
    energy = energyDistanceTest(refScaled, curScaled, { permutations, alpha, seed, maxEnergySamples: o.maxEnergySamples });
  }
  const reasons = [];
  if (threshold.available && outlierFraction > alertFraction + 1e-12) reasons.push('sample-outliers');
  if (energy.available && energy.significant) reasons.push('energy-distance');
  if (flaggedMean.length > 0) reasons.push('feature-shift');
  if (missingFlagged) reasons.push('missing-channels');
  const alarm = reasons.length > 0;
  const status = alarm ? 'ood' : 'in-distribution';
  const warnings = [];
  if (model.completeSamples != null && Number(model.completeSamples) < 30) warnings.push({ code: 'small-reference', completeSamples: model.completeSamples, message: '参考完整样本 <30：阈值与能量检验不稳定，仅作探索性参考' });
  if (unscorableFraction > 0) warnings.push({ code: 'unscorable-current-samples', unscorable: raw.length - complete.length, fraction: round(unscorableFraction, 4), message: '部分当前样本缺失/非有限特征，无法计算马氏距离（已计入缺失通道指标）' });
  if (!energy.available) warnings.push({ code: 'energy-unavailable', reason: energy.reason, message: '能量距离检验不可用（完整当前样本不足）' });
  return {
    ...base, available: true, status, alarm, reasons,
    alpha, features, featuresCount: p,
    samples: { reference: model.completeSamples ?? model.totalSamples ?? null, current: raw.length, complete: complete.length, scorableForOutliers: completeSub.length, unscorable: raw.length - complete.length },
    threshold: {
      available: threshold.available, threshold: threshold.threshold, empiricalQuantile: threshold.empiricalQuantile,
      ciLow: threshold.ciLow, ciHigh: threshold.ciHigh, alpha, bootstrap, seed, referenceSamples: threshold.referenceSamples,
    },
    mahalanobis: {
      threshold: threshold.threshold, outlierCount, outlierFraction: round(outlierFraction, 4), alertOutlierFraction: alertFraction,
      expectedOutlierRate: alpha, completeSamples: complete.length,
      scoreSummary: scores.length ? { mean: round(meanOf(scores), 4), p95: round(quantileSorted(sortedScores, 0.95), 4), max: round(sortedScores[sortedScores.length - 1], 4) } : null,
    },
    energy,
    featureDrift,
    missing: {
      referenceMissingRates: refMissing.map((x) => round(x, 4)), currentMissingRates, flaggedFeatures: flaggedMissing,
      unscorableFraction: round(unscorableFraction, 4), alertOutlierFraction: alertFraction,
      missingDeltaThreshold: missingDelta, flagged: missingFlagged,
    },
    warnings,
  };
}

/**
 * 按样本字段（设备/人群/场景等）分层评估 OOD 并汇总告警；层内样本 < minStratumSamples 时明确 insufficient。
 * @param {Array<object>|{samples:Array}} currentSamples
 * @param {object} model
 * @param {{strataKey?:string, minStratumSamples?:number}} [opts]
 */
export function evaluateOodStratified(currentSamples, model, opts = {}) {
  const D = OOD_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const key = typeof o.strataKey === 'string' && o.strataKey ? o.strataKey : 'stratum';
  const minStratum = clampInt(o.minStratumSamples, 2, 100000, D.minStratumSamples);
  const base = { schema: 'microx-ood-stratified', version: 1, evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true, caveat: '分层 OOD 告警仅作复核提示，不是真实准确率或诊断/测谎结论；真实阈值待 ACC-02。' };
  const raw = resolveSamples(currentSamples);
  const minTestSamples = clampInt(o.minTestSamples, 2, 100000, D.minTestSamples);
  if (!model || model.available !== true) return { ...base, available: false, reason: 'no-reference-model', status: 'unavailable', alarm: false, alarmStrata: [], insufficientStrata: [], strata: [] };
  if (raw.length < minTestSamples) return { ...base, available: false, reason: 'insufficient-current-samples', status: 'unavailable', alarm: false, alarmStrata: [], insufficientStrata: [], strata: [] };
  const stratumOf = (s) => {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      const v = s[key] != null ? s[key] : (s.meta && typeof s.meta === 'object' ? s.meta[key] : null);
      if (v != null && v !== '') return String(v);
    }
    return 'unknown';
  };
  const groups = new Map();
  for (const s of raw) {
    const k = stratumOf(s);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const strata = [...groups.keys()].sort().map((stratum) => {
    const samples = groups.get(stratum);
    if (samples.length < minStratum) {
      return { stratum, samples: samples.length, available: false, status: 'insufficient', reason: 'insufficient-stratum-samples', alarm: false, reasons: [] };
    }
    const ev = evaluateOod(samples, model, { ...o, features: undefined });
    return {
      stratum, samples: samples.length, available: ev.available, status: ev.status, alarm: !!ev.alarm, reasons: ev.reasons || [],
      outlierFraction: ev.mahalanobis?.outlierFraction ?? null, energyP: ev.energy?.pValue ?? null,
      featureShiftCount: (ev.featureDrift || []).filter((f) => f.flaggedMeanShift).length,
      missingFlagged: !!ev.missing?.flagged,
    };
  });
  const overall = evaluateOod(raw, model, o);
  const alarmStrata = strata.filter((s) => s.alarm).map((s) => s.stratum);
  const insufficientStrata = strata.filter((s) => s.status === 'insufficient').map((s) => s.stratum);
  const alarm = !!overall.alarm || alarmStrata.length > 0;
  const reasons = [];
  for (const r of (overall.reasons || [])) reasons.push(`overall:${r}`);
  for (const s of strata) if (s.alarm) for (const r of s.reasons) reasons.push(`${s.stratum}:${r}`);
  const status = alarm ? 'ood' : (overall.status === 'unavailable' ? 'unavailable' : 'in-distribution');
  return {
    ...base, available: true, status, alarm, alarmStrata, insufficientStrata, reasons,
    strataKey: key, minStratumSamples: minStratum, strata,
    overall: { available: overall.available, status: overall.status, alarm: overall.alarm, reasons: overall.reasons || [], outlierFraction: overall.mahalanobis?.outlierFraction ?? null, energyP: overall.energy?.pValue ?? null },
    warnings: overall.warnings || [],
  };
}

/**
 * 与既有校准漂移监控导出合并（calibration-drift.js buildCalibrationDriftExport 的 warnings/summary）。
 * @param {object|null} oodResult evaluateOod / evaluateOodStratified 结果
 * @param {object|null} driftExport 校准漂移导出（含 warnings[] 与 summary.simulatedWarningCount）
 */
export function combineOodAndDrift(oodResult, driftExport) {
  const base = { schema: 'microx-ood-drift-combined', version: 1, evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true };
  const hasOod = !!(oodResult && typeof oodResult === 'object');
  const hasDrift = !!(driftExport && typeof driftExport === 'object');
  if (!hasOod && !hasDrift) return { ...base, available: false, reason: 'no-inputs', oodAlarm: false, driftAlarm: false, combinedAlarm: false, reasons: [], ood: null, drift: null, note: '无 OOD 或校准漂移输入，无法合并告警。' };
  const oodAlarm = hasOod && oodResult.alarm === true;
  const driftWarnings = hasDrift && Array.isArray(driftExport.warnings) ? driftExport.warnings : [];
  const sim = hasDrift && driftExport.summary && Number.isFinite(Number(driftExport.summary.simulatedWarningCount)) ? Number(driftExport.summary.simulatedWarningCount) : null;
  const simulatedWarnings = sim != null ? sim : driftWarnings.length;
  const driftAlarm = hasDrift && (driftWarnings.length > 0 || simulatedWarnings > 0);
  const reasons = [];
  if (oodAlarm) reasons.push('ood-alarm');
  if (hasOod && oodResult.available === false) reasons.push('ood-unavailable');
  if (driftAlarm) reasons.push('calibration-drift-alarm');
  return {
    ...base, available: true, oodAlarm, driftAlarm, combinedAlarm: oodAlarm || driftAlarm, reasons,
    ood: hasOod ? {
      available: oodResult.available !== false, status: oodResult.status ?? null, alarm: oodAlarm,
      reasons: Array.isArray(oodResult.reasons) ? oodResult.reasons.slice() : [],
      outlierFraction: oodResult.mahalanobis?.outlierFraction ?? null, energyP: oodResult.energy?.pValue ?? null,
      alarmStrata: Array.isArray(oodResult.alarmStrata) ? oodResult.alarmStrata.slice() : [],
    } : null,
    drift: hasDrift ? { recordedWarnings: driftWarnings.length, simulatedWarnings, alarm: driftAlarm } : null,
    note: '联合告警仅供复核参考：OOD 为分布比较启发式，校准漂移为既有监控；两者都不代表真实准确率或诊断结论。',
  };
}
