/**
 * individualize.js — 分层贝叶斯个体化离线工具（候选批次 92 / 第九十二批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“个体化阈值 / 基线 / 温度”从手工设定改为可验证的经验贝叶斯收缩（部分池化），
 * 并给出 LOSO 群体先验 + 留出测试集上的对照与配对 bootstrap 区间。
 *
 * 模型（每个受试者 3 个可收缩参数；全部为工具链定义，不代表真实被试参数）：
 *  - baseline：受试者激活分数（score）均值；原始估计 = 校准样本均值，SE = 样本标准差/√n；
 *  - threshold：两类条件分数均值中点 (m1 + m0) / 2（等方差高斯判别边界），
 *    SE 由受试者内有放回 bootstrap 估计（确定性种子；边界处保守放大）；
 *  - logTemperature：预测 p(score) = sigmoid((score − threshold) / temperature)，
 *    temperature = clamp(sp² / max(m1 − m0, ε), Tmin, Tmax)，sp² 为类内合并方差；
 *    收缩在 log 温度空间进行，预测时 temperature = exp(logTemperature)，SE 为 bootstrap。
 *  - 群体先验：每个参数用 DerSimonian–Laird 随机效应矩估计（逆方差加权均值 μ、组间方差 τ²、Q/I²）；
 *  - 收缩：posteriorMean = μ + B·(raw − μ)，B = τ² / (τ² + SE²)，
 *    posteriorSd = sqrt(B·SE² + (1−B)²·priorSe²)，并给出近似 95% 区间（正态分位）。
 *  - 若受试者原始估计不可用（单类/无分离/样本不足），退化为群体先验均值（权重 0）并明确标记。
 *
 * 防泄漏协议：
 *  - 样本 split 为 'test' 的行永不进入拟合：summarizeSubjectCalibration 明确排除并计数；
 *  - evaluateIndividualization 对每个目标受试者只用其校准样本估计个体原始参数，
 *    群体先验由“其余受试者”的校准样本拟合（leave-one-subject-out prior），
 *    目标受试者的 test 样本只用于评分；
 *  - 所有拟合都只接触非 test 行；输出的 leakGuard 记录排除计数。
 *
 * 零静默错误契约：
 *  - 非法/缺失/非有限输入逐条跳过并计数/告警；不扩散 NaN/Infinity；
 *  - 退化输入返回 { available:false, reason } 而不抛错（CLI 退出 0 并提示不可用）；
 *  - 不修改入参；输出确定性（固定种子）且可 JSON 往返。
 *
 * 边界声明：样本、似然、受试者参数与对照全部为合成/启发式夹具；收缩在合成夹具上的对照、
 * 区间与离线复算只验证工具链行为，不代表真实读心、真实个体化增益、真实准确率、
 * 现场性能、临床诊断或测谎结论；真实受试者验证与参数校准仍待 ACC-02 合规数据。
 */

export const INDIVIDUALIZE_DEFAULTS = Object.freeze({
  params: Object.freeze(['baseline', 'threshold', 'logTemperature']),
  minSubjects: 3,
  minCalibrationSamples: 4,
  minTestSamples: 2,
  minEvalSubjects: 2,
  thresholdMin: 0.05,
  thresholdMax: 0.95,
  temperatureMin: 0.1,
  temperatureMax: 2.5,
  separationFloor: 1e-3,
  varianceFloor: 1e-6,
  seFloor: 0.005,
  subjectBootstrapResamples: 40,
  subjectBootstrapMinValid: 10,
  ciAlpha: 0.05,
  bootstrapResamples: 200,
  seed: 42,
  synthSubjects: 16,
  synthCalibrationPerSubject: 15,
  synthTestPerSubject: 50,
  synthSeed: 20261224,
  synthBaselineMean: 0.45,
  synthBaselineSd: 0.11,
  synthThresholdMean: 0.4,
  synthThresholdSd: 0.12,
  synthLogTemperatureMean: Math.log(0.14),
  synthLogTemperatureSd: 0.3,
  synthScoreSd: 0.2,
  synthScoreMin: 0.01,
  synthScoreMax: 0.99,
  paramBounds: Object.freeze({
    baseline: Object.freeze([0.05, 0.95]),
    threshold: Object.freeze([0.05, 0.95]),
    temperature: Object.freeze([0.1, 2.5]),
  }),
  evidenceLevel: 'synthetic_or_toolchain_only',
});

export const INDIVIDUALIZE_PARAMS = Object.freeze([
  Object.freeze({ name: 'baseline', unit: 'score', method: 'calibration-mean', shrinkSpace: 'linear' }),
  Object.freeze({ name: 'threshold', unit: 'score', method: 'class-mean-midpoint', shrinkSpace: 'linear' }),
  Object.freeze({ name: 'logTemperature', unit: 'log(logit-scale)', method: 'log-pooled-variance-over-separation', shrinkSpace: 'log' }),
]);

const PARAM_NAMES = ['baseline', 'threshold', 'logTemperature'];
const SCHEMAS = Object.freeze({
  summary: 'microx-individualize-summary',
  prior: 'microx-individualize-prior',
  shrunk: 'microx-individualize-shrunk',
  fit: 'microx-individualize-fit',
  evaluation: 'microx-individualize-evaluation',
  simulation: 'microx-individualize-simulation',
  synthetic: 'microx-individualize-synthetic',
});

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => {
  if (!isFiniteNum(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const sigmoid = (z) => {
  if (!isFiniteNum(z)) return z > 0 ? 1 : 0;
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
};

function mulberry32(seed) {
  let a = (Number(seed) | 0) || 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rng) {
  const u = Math.max(1e-12, rng());
  const v = Math.max(1e-12, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function intOpt(v, def, lo, hi) {
  if (v == null) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < lo || n > hi) return null;
  return n;
}
function numOpt(v, def, lo, hi) {
  if (v == null) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) return null;
  return n;
}

function optionSet(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const n = (v, d) => (isFiniteNum(v) ? v : d);
  const thresholdMin = clamp(n(o.thresholdMin, INDIVIDUALIZE_DEFAULTS.thresholdMin), 0.001, 0.999);
  const thresholdMax = clamp(n(o.thresholdMax, INDIVIDUALIZE_DEFAULTS.thresholdMax), 0.001, 0.999);
  const tLo = Math.min(thresholdMin, thresholdMax);
  const tHi = Math.max(thresholdMin, thresholdMax);
  const temperatureMin = clamp(n(o.temperatureMin, INDIVIDUALIZE_DEFAULTS.temperatureMin), 0.01, 100);
  const temperatureMax = clamp(n(o.temperatureMax, INDIVIDUALIZE_DEFAULTS.temperatureMax), 0.01, 100);
  const TLo = Math.min(temperatureMin, temperatureMax);
  const THi = Math.max(temperatureMin, temperatureMax);
  return {
    thresholdMin: tLo,
    thresholdMax: tHi,
    temperatureMin: TLo,
    temperatureMax: THi,
    separationFloor: clamp(n(o.separationFloor, INDIVIDUALIZE_DEFAULTS.separationFloor), 1e-9, 0.5),
    varianceFloor: clamp(n(o.varianceFloor, INDIVIDUALIZE_DEFAULTS.varianceFloor), 1e-12, 0.1),
    seFloor: clamp(n(o.seFloor, INDIVIDUALIZE_DEFAULTS.seFloor), 1e-6, 1),
    subjectBootstrapResamples: intOpt(o.subjectBootstrapResamples, INDIVIDUALIZE_DEFAULTS.subjectBootstrapResamples, 4, 500) ?? INDIVIDUALIZE_DEFAULTS.subjectBootstrapResamples,
    subjectBootstrapMinValid: intOpt(o.subjectBootstrapMinValid, INDIVIDUALIZE_DEFAULTS.subjectBootstrapMinValid, 2, 500) ?? INDIVIDUALIZE_DEFAULTS.subjectBootstrapMinValid,
    minCalibrationSamples: intOpt(o.minCalibrationSamples, INDIVIDUALIZE_DEFAULTS.minCalibrationSamples, 2, 10000) ?? INDIVIDUALIZE_DEFAULTS.minCalibrationSamples,
    minTestSamples: intOpt(o.minTestSamples, INDIVIDUALIZE_DEFAULTS.minTestSamples, 1, 100000) ?? INDIVIDUALIZE_DEFAULTS.minTestSamples,
    minSubjects: intOpt(o.minSubjects, INDIVIDUALIZE_DEFAULTS.minSubjects, 2, 10000) ?? INDIVIDUALIZE_DEFAULTS.minSubjects,
    minEvalSubjects: intOpt(o.minEvalSubjects, INDIVIDUALIZE_DEFAULTS.minEvalSubjects, 1, 10000) ?? INDIVIDUALIZE_DEFAULTS.minEvalSubjects,
    ciAlpha: clamp(n(o.ciAlpha, INDIVIDUALIZE_DEFAULTS.ciAlpha), 0.001, 0.499),
    bootstrapResamples: intOpt(o.bootstrapResamples, INDIVIDUALIZE_DEFAULTS.bootstrapResamples, 10, 5000) ?? INDIVIDUALIZE_DEFAULTS.bootstrapResamples,
    seed: o.seed == null || !Number.isFinite(Number(o.seed)) ? INDIVIDUALIZE_DEFAULTS.seed : (Number(o.seed) | 0),
  };
}

/** 校验并规范化单条样本（不修改入参）；split==='test' 仅作留出评估标记。 */
function normalizeSample(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const subj = raw.subject;
  if (subj == null) return null;
  const subject = String(subj).trim();
  if (!subject) return null;
  const score = typeof raw.score === 'number' ? raw.score : Number.NaN;
  if (!isFiniteNum(score) || score < 0 || score > 1) return null;
  let label = raw.label;
  if (label === true) label = 1;
  else if (label === false) label = 0;
  if (label !== 0 && label !== 1) return null;
  const split = raw.split == null ? '' : String(raw.split).trim().toLowerCase();
  return { subject, score, label, split, isTest: split === 'test' };
}

function pushWarning(warnings, text, cap = 20) {
  if (warnings.length < cap) warnings.push(text);
}

function meanOf(values) {
  if (!values.length) return 0;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}
function sampleSd(values, mean) {
  const n = values.length;
  if (n < 2) return 0;
  let ss = 0;
  for (const v of values) ss += (v - mean) ** 2;
  return Math.sqrt(ss / (n - 1));
}

/** 单受试者矩估计：baseline=均值；threshold=两类均值中点；temperature=类内合并方差/类均值差。 */
function subjectMoments(rows, O) {
  const n = rows.length;
  if (!n) return { ok: false, reason: 'no-samples' };
  const pos = [];
  const neg = [];
  let sum = 0;
  for (const r of rows) {
    sum += r.score;
    if (r.label === 1) pos.push(r.score);
    else neg.push(r.score);
  }
  const baseline = sum / n;
  if (!pos.length || !neg.length) {
    return { ok: false, reason: 'single-class', n, positives: pos.length, negatives: neg.length, baseline };
  }
  const m1 = meanOf(pos);
  const m0 = meanOf(neg);
  const v1 = sampleSd(pos, m1) ** 2;
  const v0 = sampleSd(neg, m0) ** 2;
  const df = n - 2;
  const sp2 = df > 0 ? ((pos.length - 1) * v1 + (neg.length - 1) * v0) / df : 0;
  const sep = m1 - m0;
  if (!(sep > O.separationFloor)) {
    return { ok: false, reason: 'no-separation', n, positives: pos.length, negatives: neg.length, baseline, m1, m0, sp2, sep };
  }
  const threshold = clamp((m1 + m0) / 2, O.thresholdMin, O.thresholdMax);
  const tempRaw = Math.max(sp2, O.varianceFloor) / sep;
  const temperature = clamp(tempRaw, O.temperatureMin, O.temperatureMax);
  return {
    ok: true,
    n,
    positives: pos.length,
    negatives: neg.length,
    baseline,
    m1,
    m0,
    sp2,
    sep,
    threshold,
    temperature,
    logTemperature: Math.log(temperature),
  };
}

/**
 * 逐受试者从校准样本汇总原始参数估计与标准误。
 * 仅使用 split !== 'test' 的样本；test 行被排除并计入 excludedTestSamples（防泄漏）。
 * @param {Array<{subject:string|number,score:number,label:0|1,split?:string}>} samples
 * @param {object} [opts]
 */
export function summarizeSubjectCalibration(samples, opts = {}) {
  const base = {
    schema: SCHEMAS.summary,
    evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
  };
  if (!Array.isArray(samples)) {
    return { ...base, available: false, reason: 'invalid-samples', subjects: [], subjectCount: 0, excludedTestSamples: 0, skippedSamples: 0, warnings: [] };
  }
  const O = optionSet(opts);
  const warnings = [];
  const bySubject = new Map();
  let excludedTestSamples = 0;
  let skippedSamples = 0;
  let validCalibrationRows = 0;

  for (let i = 0; i < samples.length; i++) {
    const norm = normalizeSample(samples[i]);
    if (!norm) {
      skippedSamples += 1;
      pushWarning(warnings, `sample[${i}] 无效（subject/score∈[0,1]/label∈{0,1}）已跳过`);
      continue;
    }
    if (norm.isTest) {
      excludedTestSamples += 1;
      continue;
    }
    validCalibrationRows += 1;
    if (!bySubject.has(norm.subject)) bySubject.set(norm.subject, []);
    bySubject.get(norm.subject).push(norm);
  }

  if (!bySubject.size) {
    const reason = excludedTestSamples > 0 ? 'no-calibration-samples' : 'no-samples';
    return {
      ...base, available: false, reason, subjects: [], subjectCount: 0, excludedTestSamples, skippedSamples, warnings,
      leakGuard: { fitSplitsUsed: ['calibration', 'train', 'val'], testSplitExcludedFromFit: true, testSamplesUsedInFit: 0, excludedTestSamples },
    };
  }

  const fallbackSe = {
    threshold: Math.max(O.seFloor, (O.thresholdMax - O.thresholdMin) / 4),
    logTemperature: Math.max(O.seFloor, (Math.log(O.temperatureMax) - Math.log(O.temperatureMin)) / 4),
  };
  const subjects = [];
  const subjectKeys = [...bySubject.keys()].sort();
  for (let ordinal = 0; ordinal < subjectKeys.length; ordinal++) {
    const subject = subjectKeys[ordinal];
    const rows = bySubject.get(subject);
    const n = rows.length;
    const positives = rows.filter((r) => r.label === 1).length;
    const entry = {
      subject, n, positives, negatives: n - positives,
      baseline: null, threshold: null, logTemperature: null, temperature: null,
      se: { baseline: null, threshold: null, logTemperature: null },
      available: { baseline: false, threshold: false, logTemperature: false },
      reasons: {},
      atBoundary: { threshold: false, temperature: false },
      bootstrapValid: { threshold: 0, logTemperature: 0 },
      bootstrapFallback: { threshold: false, logTemperature: false },
      usable: false,
    };
    if (n < O.minCalibrationSamples) {
      entry.reasons.baseline = 'too-few-samples';
      entry.reasons.threshold = 'too-few-samples';
      entry.reasons.logTemperature = 'too-few-samples';
      subjects.push(entry);
      continue;
    }
    entry.usable = true;
    const m = subjectMoments(rows, O);
    // baseline 始终可用（均值）
    const baseMean = m.baseline;
    const baseSd = sampleSd(rows.map((r) => r.score), baseMean);
    entry.baseline = round6(baseMean);
    entry.se.baseline = round6(Math.max(O.seFloor, baseSd / Math.sqrt(n)));
    entry.available.baseline = true;
    if (!m.ok) {
      const why = m.reason || 'moments-failed';
      entry.reasons.threshold = why;
      entry.reasons.logTemperature = why;
      subjects.push(entry);
      continue;
    }
    // 受试者内非参数 bootstrap SE（有放回重抽样；固定种子；不接触 test 行）
    const subjRng = mulberry32((O.seed + ordinal * 7919 + 1) | 0);
    const repThr = [];
    const repLogT = [];
    for (let b = 0; b < O.subjectBootstrapResamples; b++) {
      const sub = new Array(n);
      for (let i = 0; i < n; i++) sub[i] = rows[Math.floor(subjRng() * n) % n];
      const mm = subjectMoments(sub, O);
      if (mm.ok) {
        repThr.push(mm.threshold);
        repLogT.push(mm.logTemperature);
      }
    }
    const seFrom = (arr, fb, name) => {
      if (arr.length < O.subjectBootstrapMinValid || arr.length < 2) {
        entry.bootstrapFallback[name] = true;
        entry.bootstrapValid[name] = arr.length;
        return fb;
      }
      const mu = meanOf(arr);
      const sd = sampleSd(arr, mu);
      entry.bootstrapValid[name] = arr.length;
      return Math.max(O.seFloor, sd);
    };
    let seThr = seFrom(repThr, fallbackSe.threshold, 'threshold');
    let seLogT = seFrom(repLogT, fallbackSe.logTemperature, 'logTemperature');
    const atThrBoundary = m.threshold <= O.thresholdMin + 1e-9 || m.threshold >= O.thresholdMax - 1e-9;
    const atTempBoundary = m.temperature <= O.temperatureMin + 1e-9 || m.temperature >= O.temperatureMax - 1e-9;
    // 边界处 bootstrap 方差易被边界粘住而低估，保守放大（防止极小 SE 主导群体均值）
    if (atThrBoundary) seThr = Math.max(seThr, fallbackSe.threshold / 2);
    if (atTempBoundary) seLogT = Math.max(seLogT, fallbackSe.logTemperature / 2);
    entry.atBoundary.threshold = atThrBoundary;
    entry.atBoundary.temperature = atTempBoundary;
    entry.threshold = round6(m.threshold);
    entry.logTemperature = round6(m.logTemperature);
    entry.temperature = round6(m.temperature);
    entry.se.threshold = round6(seThr);
    entry.se.logTemperature = round6(seLogT);
    entry.available.threshold = true;
    entry.available.logTemperature = true;
    entry.moments = { m1: round6(m.m1), m0: round6(m.m0), sp2: round6(m.sp2), sep: round6(m.sep) };
    if (entry.bootstrapFallback.threshold || entry.bootstrapFallback.logTemperature) {
      pushWarning(warnings, `subject ${subject} 的阈值/温度 bootstrap 有效重抽样不足，使用保守回退 SE`);
    }
    subjects.push(entry);
  }

  const anyUsable = subjects.some((s) => s.available.baseline);
  const printable = subjects.map((s) => ({
    subject: s.subject, n: s.n, positives: s.positives, negatives: s.negatives,
    baseline: s.baseline, threshold: s.threshold, logTemperature: s.logTemperature, temperature: s.temperature,
    se: s.se, available: s.available, reasons: s.reasons, atBoundary: s.atBoundary,
    bootstrapValid: s.bootstrapValid, bootstrapFallback: s.bootstrapFallback,
    usable: s.usable, moments: s.moments || null,
  }));
  const out = {
    ...base,
    available: anyUsable,
    subjects: printable,
    subjectCount: printable.length,
    usableSubjectCount: printable.filter((s) => s.usable).length,
    excludedTestSamples,
    skippedSamples,
    calibrationSamples: validCalibrationRows,
    warnings,
    method: {
      baseline: 'calibration-mean',
      threshold: 'class-mean-midpoint',
      logTemperature: 'log(pooled-variance / class-mean-separation)',
      se: 'subject-bootstrap (baseline analytic sd/sqrt(n))',
      bootstrapResamples: O.subjectBootstrapResamples,
      bootstrapMinValid: O.subjectBootstrapMinValid,
      minCalibrationSamples: O.minCalibrationSamples,
      thresholdBounds: [O.thresholdMin, O.thresholdMax],
      temperatureBounds: [O.temperatureMin, O.temperatureMax],
    },
    leakGuard: { fitSplitsUsed: ['calibration', 'train', 'val'], testSplitExcludedFromFit: true, testSamplesUsedInFit: 0, excludedTestSamples },
  };
  if (!anyUsable) {
    out.available = false;
    out.reason = printable.some((s) => s.usable) ? 'no-usable-subjects' : 'too-few-samples';
  }
  return out;
}

function extractSubjects(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.subjects)) return input.subjects;
  return null;
}
function roundOrNull(v) {
  return isFiniteNum(v) ? round6(v) : null;
}

/**
 * 经验贝叶斯（DerSimonian–Laird 随机效应矩估计）群体先验：每参数给出逆方差加权均值、τ²、SE、Q/I²。
 * @param {object|Array} summaries summarizeSubjectCalibration 结果或 subject 摘要数组
 * @param {object} [opts]
 */
export function fitHierarchicalPrior(summaries, opts = {}) {
  const base = {
    schema: SCHEMAS.prior,
    evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
  };
  const list = extractSubjects(summaries);
  if (!list) {
    return { ...base, available: false, reason: 'no-subject-summaries', params: {}, subjectCount: 0, warnings: [] };
  }
  const O = optionSet(opts);
  const minSubjects = Math.max(2, O.minSubjects);
  const params = {};
  const warnings = [];
  let availableCount = 0;
  for (const name of PARAM_NAMES) {
    const rows = [];
    for (const s of list) {
      if (!s || typeof s !== 'object') continue;
      if (!s.available || !s.available[name]) continue;
      const est = Number(s[name]);
      const seRaw = Number(s.se && s.se[name]);
      if (!isFiniteNum(est) || !isFiniteNum(seRaw) || seRaw <= 0) continue;
      rows.push({ subject: s.subject != null ? String(s.subject) : '', estimate: est, se: Math.max(O.seFloor, seRaw) });
    }
    const k = rows.length;
    if (k < minSubjects) {
      params[name] = {
        available: false, reason: k < 2 ? 'too-few-subjects' : 'below-min-subjects', k,
        minSubjects, mean: null, se: null, tau: null, tauSq: null, q: null, i2: null, subjects: rows.map((r) => r.subject),
      };
      continue;
    }
    let sumW = 0;
    let sumWy = 0;
    for (const r of rows) {
      const w = 1 / (r.se * r.se);
      r.w = w;
      sumW += w;
      sumWy += w * r.estimate;
    }
    const mean = sumWy / sumW;
    let q = 0;
    let sumW2 = 0;
    for (const r of rows) {
      q += r.w * (r.estimate - mean) ** 2;
      sumW2 += r.w * r.w;
    }
    const df = k - 1;
    const c = sumW - sumW2 / sumW;
    const tauSq = c > 0 ? Math.max(0, (q - df) / c) : 0;
    const tau = Math.sqrt(tauSq);
    const i2 = q > 0 ? Math.max(0, (q - df) / q) : 0;
    params[name] = {
      available: true,
      k,
      mean: round6(mean),
      se: round6(Math.sqrt(1 / sumW)),
      tau: round6(tau),
      tauSq: round6(tauSq),
      q: round6(q),
      i2: round6(i2),
      totalWeight: round6(sumW),
      subjects: rows.map((r) => r.subject),
    };
    availableCount += 1;
  }
  const missing = PARAM_NAMES.filter((nm) => !params[nm] || !params[nm].available);
  const subjectSet = new Set();
  for (const s of list) if (s && typeof s === 'object' && s.subject != null && s.available) subjectSet.add(String(s.subject));
  const out = {
    ...base,
    available: missing.length === 0,
    params,
    subjectCount: subjectSet.size,
    minSubjects,
    warnings,
    method: 'dersimonian-laird-random-effects',
  };
  if (missing.length) {
    out.reason = availableCount === 0 ? 'too-few-subjects' : `parameter-prior-unavailable:${missing.join(',')}`;
    if (availableCount === 0) pushWarning(warnings, '可用受试者不足，无法估计任何参数的群体先验');
  }
  return out;
}

/**
 * 用群体先验对每个受试者的 raw 参数做经验贝叶斯收缩（部分池化）。
 * @param {object|Array} summaries
 * @param {object} prior fitHierarchicalPrior 结果
 * @param {object} [opts]
 */
export function shrinkSubjectParameters(summaries, prior, opts = {}) {
  const base = {
    schema: SCHEMAS.shrunk,
    evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
  };
  const list = extractSubjects(summaries);
  if (!list) return { ...base, available: false, reason: 'no-subject-summaries', subjects: [], prior: prior || null, warnings: [] };
  if (!prior || typeof prior !== 'object' || !prior.params) {
    return { ...base, available: false, reason: 'invalid-prior', subjects: [], prior: null, warnings: [] };
  }
  const O = optionSet(opts);
  const z = 1.959963984540054;
  const warnings = [];
  const anyParamPrior = PARAM_NAMES.some((nm) => prior.params[nm] && prior.params[nm].available);
  if (!anyParamPrior) {
    return { ...base, available: false, reason: prior.reason || 'no-parameter-prior', subjects: [], prior, warnings };
  }
  const subjects = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const subject = s.subject != null ? String(s.subject) : '';
    const row = {
      subject,
      raw: { baseline: null, threshold: null, logTemperature: null },
      se: { baseline: null, threshold: null, logTemperature: null },
      baseline: null, threshold: null, logTemperature: null, temperature: null,
      shrinkWeights: { baseline: null, threshold: null, logTemperature: null },
      posteriorSd: { baseline: null, threshold: null, logTemperature: null },
      ci95: { baseline: null, threshold: null, logTemperature: null },
      temperatureCi95: null,
      available: { baseline: false, threshold: false, logTemperature: false },
      rawAvailable: { baseline: false, threshold: false, logTemperature: false },
      usedPriorOnly: { baseline: false, threshold: false, logTemperature: false },
    };
    for (const name of PARAM_NAMES) {
      const pr = prior.params[name];
      if (!pr || !pr.available || !isFiniteNum(pr.mean)) continue;
      const mu = pr.mean;
      const tauSq = Math.max(0, Number(pr.tauSq) || 0);
      const priorSe = Math.max(0, Number(pr.se) || 0);
      const rawOk = !!s.available && !!s.available[name] && isFiniteNum(Number(s[name])) && isFiniteNum(Number(s.se && s.se[name]));
      let shrunk;
      let weight;
      let postSd;
      let rawVal = null;
      let seVal = null;
      if (rawOk) {
        rawVal = Number(s[name]);
        seVal = Math.max(O.seFloor, Number(s.se[name]));
        weight = tauSq / (tauSq + seVal * seVal);
        if (!isFiniteNum(weight)) weight = 0;
        weight = clamp(weight, 0, 1);
        shrunk = mu + weight * (rawVal - mu);
        postSd = Math.sqrt(weight * seVal * seVal + ((1 - weight) ** 2) * priorSe * priorSe);
        row.rawAvailable[name] = true;
      } else {
        weight = 0;
        shrunk = mu;
        postSd = Math.sqrt(tauSq + priorSe * priorSe);
        row.usedPriorOnly[name] = true;
      }
      row.raw[name] = roundOrNull(rawVal);
      row.se[name] = roundOrNull(seVal);
      row[name] = round6(shrunk);
      row.shrinkWeights[name] = round6(weight);
      row.posteriorSd[name] = round6(postSd);
      row.ci95[name] = [round6(shrunk - z * postSd), round6(shrunk + z * postSd)];
      row.available[name] = true;
    }
    if (row.available.logTemperature) {
      row.temperature = round6(Math.exp(row.logTemperature));
      const lo = row.ci95.logTemperature[0];
      const hi = row.ci95.logTemperature[1];
      row.temperatureCi95 = [round6(Math.exp(lo)), round6(Math.exp(hi))];
    }
    row.complete = PARAM_NAMES.every((nm) => row.available[nm]);
    subjects.push(row);
  }
  const out = {
    ...base,
    available: subjects.some((s) => s.complete),
    subjects,
    subjectCount: subjects.length,
    prior,
    warnings,
    shrinkNote: 'posteriorMean = groupMean + B·(raw − groupMean); B = τ²/(τ²+SE²); 近似 95% 区间 = shrunk ± 1.96·posteriorSd；temperature = exp(logTemperature)',
  };
  if (!out.available) out.reason = 'no-complete-shrunk-subjects';
  return out;
}

/**
 * 一步完成：只在校准/训练/验证样本上拟合个体化参数（test 行明确排除并计数）。
 */
export function fitIndividualizedParameters(samples, opts = {}) {
  const base = {
    schema: SCHEMAS.fit,
    evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
  };
  const summary = summarizeSubjectCalibration(samples, opts);
  if (!summary.available) {
    return {
      ...base, available: false, reason: summary.reason, summary: null, prior: null, subjects: [],
      excludedTestSamples: summary.excludedTestSamples, warnings: summary.warnings,
      ...(summary.leakGuard ? { leakGuard: summary.leakGuard, testSamplesUsedInFit: 0 } : {}),
    };
  }
  const prior = fitHierarchicalPrior(summary, opts);
  if (!prior.available) {
    return {
      ...base, available: false, reason: prior.reason || 'prior-unavailable',
      summary: { method: summary.method, subjectCount: summary.subjectCount, usableSubjectCount: summary.usableSubjectCount, subjects: summary.subjects.map((s) => ({ subject: s.subject, baseline: s.baseline, threshold: s.threshold, logTemperature: s.logTemperature, available: s.available, reasons: s.reasons })) },
      prior, subjects: [], excludedTestSamples: summary.excludedTestSamples,
      warnings: [...summary.warnings, ...prior.warnings],
      leakGuard: summary.leakGuard,
    };
  }
  const shrunk = shrinkSubjectParameters(summary, prior, opts);
  if (!shrunk.available) {
    return {
      ...base, available: false, reason: shrunk.reason || 'shrink-unavailable',
      summary: { method: summary.method, subjectCount: summary.subjectCount, usableSubjectCount: summary.usableSubjectCount },
      prior, subjects: [], excludedTestSamples: summary.excludedTestSamples,
      warnings: [...summary.warnings, ...prior.warnings, ...shrunk.warnings],
      leakGuard: summary.leakGuard,
    };
  }
  const subjects = shrunk.subjects.map((s) => ({
    subject: s.subject,
    baseline: s.baseline, threshold: s.threshold, logTemperature: s.logTemperature, temperature: s.temperature,
    raw: s.raw, se: s.se, shrinkWeights: s.shrinkWeights, posteriorSd: s.posteriorSd,
    ci95: s.ci95, temperatureCi95: s.temperatureCi95,
    available: s.available, rawAvailable: s.rawAvailable, usedPriorOnly: s.usedPriorOnly, complete: s.complete,
  }));
  return {
    ...base,
    available: true,
    prior,
    subjects,
    subjectCount: subjects.length,
    completeSubjectCount: subjects.filter((s) => s.complete).length,
    excludedTestSamples: summary.excludedTestSamples,
    skippedSamples: summary.skippedSamples,
    calibrationSamples: summary.calibrationSamples,
    warnings: [...summary.warnings, ...prior.warnings, ...shrunk.warnings],
    method: summary.method,
    leakGuard: summary.leakGuard,
    fitSplitsUsed: ['calibration', 'train', 'val'],
    testSamplesUsedInFit: 0,
  };
}

/** 用个体化（或任何来源）threshold/temperature 计算激活概率 p = sigmoid((score − threshold)/temperature)。 */
export function predictIndividualized(params, score, opts = {}) {
  const src = params && typeof params === 'object' ? (params.params && typeof params.params === 'object' ? params.params : params) : null;
  if (!src) return { available: false, reason: 'invalid-params', probability: null };
  let threshold = Number(src.threshold);
  let temperature = Number(src.temperature);
  if (!isFiniteNum(temperature) && isFiniteNum(Number(src.logTemperature))) temperature = Math.exp(Number(src.logTemperature));
  if (!isFiniteNum(threshold) || !isFiniteNum(temperature) || temperature <= 0) {
    return { available: false, reason: 'invalid-params', probability: null };
  }
  const x = typeof score === 'number' ? score : Number(score);
  if (!isFiniteNum(x)) return { available: false, reason: 'invalid-score', probability: null };
  if (opts && opts.scoreBounds === true && (x < 0 || x > 1)) {
    return { available: false, reason: 'score-out-of-range', probability: null };
  }
  const z = (x - threshold) / temperature;
  const p = sigmoid(z);
  return {
    available: true,
    probability: round6(p),
    probabilityRaw: p,
    logit: round6(z),
    score: round6(x),
    threshold: round6(threshold),
    temperature: round6(temperature),
  };
}

function percentileSorted(sorted, q) {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const w = pos - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
}

/**
 * 配对 bootstrap 增益区间（按受试者重采样）。gain = base − candidate（lowerIsBetter）或 candidate − base（higherIsBetter）。
 * @param {number[]} baseValues 基线策略逐受试者指标
 * @param {number[]} candidateValues 候选策略逐受试者指标
 * @param {{resamples?:number,alpha?:number,seed?:number,higherIsBetter?:boolean}} [opts]
 */
export function bootstrapPairedGain(baseValues, candidateValues, opts = {}) {
  const O = opts && typeof opts === 'object' ? opts : {};
  const base = { available: false, gain: null, ci: null, evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel, noAccuracyClaim: true };
  if (!Array.isArray(baseValues) || !Array.isArray(candidateValues)) return { ...base, reason: 'invalid-values' };
  if (baseValues.length !== candidateValues.length) return { ...base, reason: 'length-mismatch' };
  const n = baseValues.length;
  if (!n) return { ...base, reason: 'empty-values' };
  for (let i = 0; i < n; i++) {
    if (!isFiniteNum(baseValues[i]) || !isFiniteNum(candidateValues[i])) return { ...base, reason: 'non-finite-values' };
  }
  const higherIsBetter = !!O.higherIsBetter;
  const diffs = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = higherIsBetter ? candidateValues[i] - baseValues[i] : baseValues[i] - candidateValues[i];
    diffs[i] = d;
    sum += d;
  }
  const point = sum / n;
  const resamples = intOpt(O.resamples, INDIVIDUALIZE_DEFAULTS.bootstrapResamples, 10, 5000) ?? INDIVIDUALIZE_DEFAULTS.bootstrapResamples;
  const alpha = clamp(numOpt(O.alpha, INDIVIDUALIZE_DEFAULTS.ciAlpha, 0.001, 0.499) ?? INDIVIDUALIZE_DEFAULTS.ciAlpha, 0.001, 0.499);
  const seed = O.seed == null || !Number.isFinite(Number(O.seed)) ? INDIVIDUALIZE_DEFAULTS.seed : (Number(O.seed) | 0);
  const rng = mulberry32(seed);
  const means = new Array(resamples);
  let nonPositive = 0;
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += diffs[Math.floor(rng() * n) % n];
    means[b] = s / n;
    if (means[b] <= 0) nonPositive += 1;
  }
  means.sort((a, b) => a - b);
  return {
    available: true,
    gain: round6(point),
    ci: [round6(percentileSorted(means, alpha / 2)), round6(percentileSorted(means, 1 - alpha / 2))],
    alpha, resamples, seed, n, higherIsBetter,
    bootstrapMean: round6(means.reduce((a, b) => a + b, 0) / resamples),
    positiveRate: round6(1 - nonPositive / resamples),
    degenerate: n < 2,
    evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
  };
}

function metricSet(rows, params) {
  const threshold = params.threshold;
  const temperature = params.temperature;
  const baseline = params.baseline;
  let brier = 0;
  let logLoss = 0;
  let correct = 0;
  let baseSq = 0;
  for (const r of rows) {
    const pRaw = sigmoid((r.score - threshold) / temperature);
    const p = clamp(pRaw, 1e-12, 1 - 1e-12);
    brier += (p - r.label) ** 2;
    logLoss += r.label === 1 ? -Math.log(p) : -Math.log(1 - p);
    if ((pRaw >= 0.5 ? 1 : 0) === r.label) correct += 1;
    baseSq += (r.score - baseline) ** 2;
  }
  const n = rows.length || 1;
  return {
    brier: round6(brier / n),
    logLoss: round6(logLoss / n),
    accuracy: round6(correct / n),
    baselineMse: round6(baseSq / n),
    n: rows.length,
  };
}

const METRIC_DIRECTIONS = Object.freeze({
  brier: { higherIsBetter: false },
  logLoss: { higherIsBetter: false },
  baselineMse: { higherIsBetter: false },
  accuracy: { higherIsBetter: true },
});

function meanMetric(rows, strategy) {
  const out = { subjects: rows.length };
  for (const m of Object.keys(METRIC_DIRECTIONS)) {
    let s = 0;
    for (const r of rows) s += r.metrics[strategy][m];
    out[m] = round6(rows.length ? s / rows.length : 0);
  }
  return out;
}

/**
 * LOSO 群体先验 + 留出测试集个体化评估：
 *  - 独立（independent）：仅用目标受试者自己的校准原始参数；
 *  - 分层收缩（hierarchical）：目标 raw 参数向其余受试者校准拟合的群体先验收缩；
 *  - 全局（global）：不考虑个体，直接使用 LOSO 群体先验均值。
 * test 行从不进入任何拟合；输出配对 bootstrap 区间。
 */
export function evaluateIndividualization(samples, opts = {}) {
  const base = {
    schema: SCHEMAS.evaluation,
    evidenceLevel: INDIVIDUALIZE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
  };
  if (!Array.isArray(samples)) return { ...base, available: false, reason: 'invalid-samples', subjects: [] };
  const O = optionSet(opts);
  const testBySubject = new Map();
  let skippedSamples = 0;
  let totalValidRows = 0;
  let testSamplesTotal = 0;
  for (let i = 0; i < samples.length; i++) {
    const norm = normalizeSample(samples[i]);
    if (!norm) { skippedSamples += 1; continue; }
    totalValidRows += 1;
    if (norm.isTest) {
      testSamplesTotal += 1;
      if (!testBySubject.has(norm.subject)) testBySubject.set(norm.subject, []);
      testBySubject.get(norm.subject).push(norm);
    }
  }
  if (!totalValidRows) return { ...base, available: false, reason: 'no-samples', subjects: [], skippedSamples };

  const summary = summarizeSubjectCalibration(samples, opts);
  if (!summary.available) {
    const reason = summary.reason === 'no-samples' && testSamplesTotal > 0 ? 'no-calibration-samples' : summary.reason;
    return { ...base, available: false, reason, subjects: [], skippedSamples, excludedTestSamples: summary.excludedTestSamples };
  }
  if (!testSamplesTotal) {
    return {
      ...base, available: false, reason: 'no-test-samples', subjects: [],
      excludedTestSamples: summary.excludedTestSamples, skippedSamples: summary.skippedSamples,
      testSamplesUsedInFit: 0,
      leakGuard: { fitSplitsUsed: ['calibration', 'train', 'val'], testSplitExcludedFromFit: true, testSamplesUsedInFit: 0, excludedTestSamples: summary.excludedTestSamples },
    };
  }

  const byName = new Map(summary.subjects.map((s) => [s.subject, s]));
  const skippedSubjects = [];
  const candidates = [];
  for (const [subject, testRows] of testBySubject.entries()) {
    const sum = byName.get(subject);
    if (!sum) { skippedSubjects.push({ subject, reason: 'no-calibration-samples' }); continue; }
    if (!sum.usable) { skippedSubjects.push({ subject, reason: 'too-few-calibration-samples' }); continue; }
    if (!sum.available.baseline || !sum.available.threshold || !sum.available.logTemperature) {
      const why = sum.reasons.threshold || sum.reasons.logTemperature || sum.reasons.baseline || 'raw-parameters-unavailable';
      skippedSubjects.push({ subject, reason: why });
      continue;
    }
    if (testRows.length < O.minTestSamples) { skippedSubjects.push({ subject, reason: 'too-few-test-samples' }); continue; }
    candidates.push({ subject, testRows, sum });
  }

  const perSubject = [];
  for (const { subject, testRows, sum } of candidates) {
    const others = summary.subjects.filter((s) => s.subject !== subject);
    const prior = fitHierarchicalPrior(others, opts);
    if (!prior.available) { skippedSubjects.push({ subject, reason: 'loso-prior-unavailable' }); continue; }
    const shrunkAll = shrinkSubjectParameters([sum], prior, opts);
    if (!shrunkAll.available) { skippedSubjects.push({ subject, reason: 'shrink-unavailable' }); continue; }
    const shrunk = shrunkAll.subjects[0];
    const independent = { baseline: sum.baseline, threshold: sum.threshold, temperature: sum.temperature };
    const hierarchical = { baseline: shrunk.baseline, threshold: shrunk.threshold, temperature: shrunk.temperature };
    const globalParams = {
      baseline: prior.params.baseline.mean,
      threshold: prior.params.threshold.mean,
      temperature: round6(Math.exp(prior.params.logTemperature.mean)),
      logTemperature: prior.params.logTemperature.mean,
    };
    if (!isFiniteNum(globalParams.temperature) || !(globalParams.temperature > 0)) {
      skippedSubjects.push({ subject, reason: 'loso-prior-incomplete' }); continue;
    }
    perSubject.push({
      subject,
      calibrationSamples: sum.n,
      testSamples: testRows.length,
      raw: independent,
      rawLogTemperature: sum.logTemperature,
      se: { baseline: sum.se.baseline, threshold: sum.se.threshold, logTemperature: sum.se.logTemperature },
      shrunk: hierarchical,
      shrunkLogTemperature: shrunk.logTemperature,
      priorMean: globalParams,
      shrinkWeights: shrunk.shrinkWeights,
      posteriorSd: shrunk.posteriorSd,
      ci95: shrunk.ci95,
      temperatureCi95: shrunk.temperatureCi95,
      metrics: {
        hierarchical: metricSet(testRows, hierarchical),
        independent: metricSet(testRows, independent),
        global: metricSet(testRows, globalParams),
      },
    });
  }

  if (perSubject.length < O.minEvalSubjects) {
    return {
      ...base,
      available: false,
      reason: !perSubject.length ? 'no-eligible-subjects' : 'too-few-eval-subjects',
      subjects: perSubject,
      skippedSubjects,
      skippedSamples: summary.skippedSamples,
      excludedTestSamples: summary.excludedTestSamples,
      testSamples: testSamplesTotal,
    };
  }

  const strategies = {
    hierarchical: meanMetric(perSubject, 'hierarchical'),
    independent: meanMetric(perSubject, 'independent'),
    global: meanMetric(perSubject, 'global'),
  };
  const mkComparison = (baseStrategy) => {
    const out = {};
    for (const [metric, dir] of Object.entries(METRIC_DIRECTIONS)) {
      const baseVals = perSubject.map((r) => r.metrics[baseStrategy][metric]);
      const candVals = perSubject.map((r) => r.metrics.hierarchical[metric]);
      const res = bootstrapPairedGain(baseVals, candVals, {
        resamples: O.bootstrapResamples, alpha: O.ciAlpha, seed: O.seed, higherIsBetter: dir.higherIsBetter,
      });
      out[metric] = { gain: res.gain, ci: res.ci, positiveRate: res.positiveRate, higherIsBetter: dir.higherIsBetter, available: res.available };
    }
    return out;
  };
  const comparison = { vsIndependent: mkComparison('independent'), vsGlobal: mkComparison('global') };
  const meanWeights = {};
  for (const name of PARAM_NAMES) {
    let s = 0;
    let c = 0;
    for (const r of perSubject) {
      const w = r.shrinkWeights && r.shrinkWeights[name];
      if (isFiniteNum(w)) { s += w; c += 1; }
    }
    meanWeights[name] = round6(c ? s / c : 0);
  }

  return {
    ...base,
    available: true,
    subjectCount: perSubject.length,
    candidateSubjectCount: candidates.length,
    strategies,
    comparison,
    subjects: perSubject,
    shrinkDiagnostics: { meanShrinkWeights: meanWeights },
    skippedSubjects,
    skippedSamples: summary.skippedSamples,
    excludedTestSamples: summary.excludedTestSamples,
    testSamples: testSamplesTotal,
    calibrationSamples: summary.calibrationSamples,
    leakGuard: {
      fitSplitsUsed: ['calibration', 'train', 'val'],
      testSplitExcludedFromFit: true,
      losoPriorExcludesTarget: true,
      testSamplesUsedInFit: 0,
      excludedTestSamples: summary.excludedTestSamples,
      targetCalibrationUsedForSubjectRawFit: true,
    },
    options: {
      minSubjects: O.minSubjects, minCalibrationSamples: O.minCalibrationSamples,
      minTestSamples: O.minTestSamples, minEvalSubjects: O.minEvalSubjects,
      bootstrapResamples: O.bootstrapResamples, ciAlpha: O.ciAlpha, seed: O.seed,
    },
  };
}

/**
 * 合成多受试者夹具（仅工具链冒烟/回归；不代表真实受试者或真实效应）。
 * 数据生成：baseline_i/threshold_i/logTemperature_i 从群体正态截断抽取；
 * score_ij ~ N(baseline_i, synthScoreSd) 截断到 [synthScoreMin, synthScoreMax]；
 * label_ij ~ Bernoulli(sigmoid((score_ij − threshold_i)/exp(logTemperature_i)))。
 */
export function makeSyntheticIndividualData(opts = {}) {
  const base = { schema: SCHEMAS.synthetic, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only' };
  const D = INDIVIDUALIZE_DEFAULTS;
  if (!opts || typeof opts !== 'object') return { ...base, available: false, reason: 'invalid-synthetic-options', samples: [], truth: [] };
  const subjects = intOpt(opts.subjects, D.synthSubjects, 2, 500);
  const calibrationPerSubject = intOpt(opts.calibrationPerSubject, D.synthCalibrationPerSubject, 2, 500);
  const testPerSubject = intOpt(opts.testPerSubject, D.synthTestPerSubject, 1, 1000);
  if (subjects == null || calibrationPerSubject == null || testPerSubject == null) {
    return { ...base, available: false, reason: 'invalid-synthetic-options', samples: [], truth: [] };
  }
  const seed = opts.seed == null || !Number.isFinite(Number(opts.seed)) ? D.synthSeed : (Number(opts.seed) | 0);
  const num = (v, d, lo, hi) => clamp(numOpt(v, d, lo, hi) ?? d, lo, hi);
  const bMean = num(opts.baselineMean, D.synthBaselineMean, D.paramBounds.baseline[0], D.paramBounds.baseline[1]);
  const bSd = num(opts.baselineSd, D.synthBaselineSd, 0, 1);
  const tMean = num(opts.thresholdMean, D.synthThresholdMean, D.paramBounds.threshold[0], D.paramBounds.threshold[1]);
  const tSd = num(opts.thresholdSd, D.synthThresholdSd, 0, 1);
  const ltMin = Math.log(D.paramBounds.temperature[0]);
  const ltMax = Math.log(D.paramBounds.temperature[1]);
  const ltMean = num(opts.logTemperatureMean, D.synthLogTemperatureMean, ltMin, ltMax);
  const ltSd = num(opts.logTemperatureSd, D.synthLogTemperatureSd, 0, 2);
  const scoreSd = num(opts.scoreSd, D.synthScoreSd, 1e-4, 1);
  const scoreMin = num(opts.scoreMin, D.synthScoreMin, 0, 0.5);
  const scoreMax = Math.max(scoreMin + 1e-3, num(opts.scoreMax, D.synthScoreMax, 0.5, 1));
  const rng = mulberry32(seed);
  const pad = Math.max(2, String(subjects).length);
  const samples = [];
  const truth = [];
  for (let i = 1; i <= subjects; i++) {
    const subject = `S${String(i).padStart(pad, '0')}`;
    const baseline = clamp(bMean + bSd * gaussian(rng), ...D.paramBounds.baseline);
    const threshold = clamp(tMean + tSd * gaussian(rng), ...D.paramBounds.threshold);
    const logTemperature = clamp(ltMean + ltSd * gaussian(rng), ltMin, ltMax);
    const temperature = Math.exp(logTemperature);
    truth.push({ subject, baseline: round6(baseline), threshold: round6(threshold), logTemperature: round6(logTemperature), temperature: round6(temperature) });
    const emit = (split, count) => {
      for (let j = 0; j < count; j++) {
        const score = clamp(baseline + scoreSd * gaussian(rng), scoreMin, scoreMax);
        const pTrue = sigmoid((score - threshold) / temperature);
        const label = rng() < pTrue ? 1 : 0;
        samples.push({ subject, split, score: round6(score), label });
      }
    };
    emit('calibration', calibrationPerSubject);
    emit('test', testPerSubject);
  }
  return {
    ...base,
    available: true,
    samples,
    truth,
    meta: {
      subjects, calibrationPerSubject, testPerSubject, seed,
      baselineMean: bMean, baselineSd: bSd, thresholdMean: tMean, thresholdSd: tSd,
      logTemperatureMean: round6(ltMean), logTemperatureSd: ltSd, scoreSd, scoreMin, scoreMax,
      totalSamples: samples.length,
    },
  };
}

/**
 * 合成夹具端到端模拟：生成 → 分层先验/收缩 → LOSO + 留出测试评估 → 策略与配对增益。
 */
export function simulateIndividualization(opts = {}) {
  const base = {
    schema: SCHEMAS.simulation,
    evidenceLevel: 'synthetic_only',
    syntheticOnly: true,
    noAccuracyClaim: true,
  };
  const D = INDIVIDUALIZE_DEFAULTS;
  if (!opts || typeof opts !== 'object') {
    return { ...base, available: false, reason: 'invalid-simulation-options', strategies: null, comparison: null };
  }
  const seed = opts.seed == null || !Number.isFinite(Number(opts.seed)) ? D.synthSeed : (Number(opts.seed) | 0);
  const dataOpts = {
    subjects: opts.subjects, calibrationPerSubject: opts.calibrationPerSubject, testPerSubject: opts.testPerSubject,
    seed,
    baselineMean: opts.baselineMean, baselineSd: opts.baselineSd,
    thresholdMean: opts.thresholdMean, thresholdSd: opts.thresholdSd,
    logTemperatureMean: opts.logTemperatureMean, logTemperatureSd: opts.logTemperatureSd,
    scoreSd: opts.scoreSd, scoreMin: opts.scoreMin, scoreMax: opts.scoreMax,
  };
  const data = makeSyntheticIndividualData(dataOpts);
  if (!data.available) return { ...base, available: false, reason: data.reason, strategies: null, comparison: null };
  const ev = evaluateIndividualization(data.samples, { ...opts, seed });
  if (!ev.available) {
    return {
      ...base, available: false, reason: ev.reason, subjectCount: ev.subjectCount ?? 0,
      synthetic: data.meta, strategies: ev.strategies || null, comparison: ev.comparison || null,
      leakGuard: ev.leakGuard || null,
    };
  }
  return {
    ...base,
    available: true,
    seed: data.meta.seed,
    subjects: data.meta.subjects,
    calibrationPerSubject: data.meta.calibrationPerSubject,
    testPerSubject: data.meta.testPerSubject,
    subjectCount: ev.subjectCount,
    strategies: ev.strategies,
    comparison: ev.comparison,
    shrinkDiagnostics: ev.shrinkDiagnostics,
    skippedSubjects: ev.skippedSubjects,
    excludedTestSamples: ev.excludedTestSamples,
    skippedSamples: ev.skippedSamples,
    testSamples: ev.testSamples,
    leakGuard: ev.leakGuard,
    synthetic: data.meta,
    truth: data.truth,
    evaluationOptions: ev.options,
    caveat: '合成受试者与合成样本模拟；收缩与 LOSO/bootstrap 对照仅验证工具链，不代表真实读心、真实个体化增益或准确率（真实数据待 ACC-02）。',
  };
}
