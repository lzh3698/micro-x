/**
 * au-validation.js — EXT-B-03 AU 映射对照统计（纯函数，无 DOM/外部依赖）
 *
 * 在按时间对齐的 (predicted, reference) AU 强度对上计算：
 *  - Pearson r 及 Fisher z 95% 置信区间；
 *  - ICC(2,1)（双向混合效应、绝对一致、单测量）及确定性 bootstrap 95% 区间；
 *  - MAE / RMSE / 偏差（predicted − reference）及 MAE bootstrap 95% 区间；
 *  - Bland–Altman 一致性界限（第七十七批：bias、差值 SD、95% LoA = bias ± 1.96·SD、LoA 内比例、
 *    bias 的 95% CI、差值对均值的回归斜率/截距以提示比例偏倚）；
 *  - 阈值化（默认 >0.3）precision/recall/F1；
 *  - 可用性分级：insufficient-data / unusable / limited / usable（阈值可配置，仅在达到
 *    minSamples 后才判定；合成样本或小样本不得用于宣称真实 AU 校准）。
 */
export const AU_VALIDATION_DEFAULTS = Object.freeze({
  minSamples: 30,
  threshold: 0.3,
  toleranceSec: 0.05,
  bootstrapResamples: 300,
  bootstrapSeed: 20261222,
  usable: Object.freeze({ pearsonR: 0.5, icc21: 0.4, mae: 0.12 }),
  strong: Object.freeze({ pearsonR: 0.7, icc21: 0.6, mae: 0.08 }),
});

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const ratio = (a, b) => (b > 0 ? a / b : 0);

/** Pearson 相关系数；样本不足或任一侧零方差返回 0（与旧工具口径兼容）。 */
export function pearsonR(xs, ys) {
  const n = Math.min((xs || []).length, (ys || []).length);
  if (n < 2) return 0;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += Number(xs[i]) || 0; my += Number(ys[i]) || 0; }
  mx /= n; my /= n;
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (Number(xs[i]) || 0) - mx;
    const dy = (Number(ys[i]) || 0) - my;
    cov += dx * dy; vx += dx * dx; vy += dy * dy;
  }
  if (!(vx > 0) || !(vy > 0)) return 0;
  return cov / Math.sqrt(vx * vy);
}

/** Fisher z 变换的 Pearson r 95% 置信区间；n<=3 或 r 非有限返回 null。 */
export function pearsonCi95(r, n) {
  if (!Number.isFinite(r) || !Number.isFinite(n) || n <= 3) return null;
  if (Math.abs(r) >= 1) return [Number(r.toFixed(3)), Number(r.toFixed(3))];
  const z = Math.atanh(r);
  const se = 1 / Math.sqrt(n - 3);
  return [round(Math.tanh(z - 1.96 * se)), round(Math.tanh(z + 1.96 * se))];
}

/** ICC(2,1)：双向混合效应、绝对一致、单测量；n<2 或分母退化返回 null。 */
export function icc21(pairs) {
  const rows = (pairs || []).filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  const n = rows.length;
  const k = 2;
  if (n < 2) return null;
  let grand = 0;
  for (const [x, y] of rows) grand += x + y;
  grand /= n * k;
  const rowMeans = rows.map(([x, y]) => (x + y) / 2);
  const colMeans = [0, 0];
  for (const [x, y] of rows) { colMeans[0] += x; colMeans[1] += y; }
  colMeans[0] /= n; colMeans[1] /= n;
  let ssRows = 0, ssCols = 0, ssTotal = 0;
  for (const rm of rowMeans) ssRows += k * (rm - grand) ** 2;
  for (const cm of colMeans) ssCols += n * (cm - grand) ** 2;
  for (const [x, y] of rows) ssTotal += (x - grand) ** 2 + (y - grand) ** 2;
  const ssErr = Math.max(0, ssTotal - ssRows - ssCols);
  const dfRows = n - 1;
  const dfCols = k - 1;
  const dfErr = (n - 1) * (k - 1);
  const msRows = ssRows / dfRows;
  const msCols = ssCols / dfCols;
  const msErr = ssErr / dfErr;
  const den = msRows + (k - 1) * msErr + k * (msCols - msErr) / n;
  if (!Number.isFinite(den) || Math.abs(den) < 1e-12) return null;
  const icc = (msRows - msErr) / den;
  return Number.isFinite(icc) ? icc : null;
}

function lcg(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function percentile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))];
}

function ci95(values) {
  const arr = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!arr.length) return null;
  return [round(percentile(arr, 0.025)), round(percentile(arr, 0.975))];
}

/**
 * 确定性 bootstrap（固定 LCG 种子）估计 ICC(2,1) / MAE / Pearson r 的 95% 百分位区间。
 * @param {Array<[number,number]>} pairs
 */
export function bootstrapAgreement(pairs, opts = {}) {
  const rows = (pairs || []).filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  const resamples = Math.max(50, Math.min(2000, Math.floor(Number(opts.resamples) || AU_VALIDATION_DEFAULTS.bootstrapResamples)));
  const seed = Number.isFinite(Number(opts.seed)) ? (Number(opts.seed) >>> 0) : AU_VALIDATION_DEFAULTS.bootstrapSeed;
  const n = rows.length;
  if (n < 3) return { resamples, seed, n, icc21Ci95: null, maeCi95: null, pearsonRCi95: null };
  const rand = lcg(seed);
  const iccs = [], maes = [], rs = [];
  for (let b = 0; b < resamples; b++) {
    const sample = [];
    let mae = 0;
    for (let i = 0; i < n; i++) {
      const p = rows[Math.floor(rand() * n)];
      sample.push(p);
      mae += Math.abs(p[0] - p[1]);
    }
    maes.push(mae / n);
    const icc = icc21(sample);
    if (Number.isFinite(icc)) iccs.push(icc);
    rs.push(pearsonR(sample.map((p) => p[0]), sample.map((p) => p[1])));
  }
  return { resamples, seed, n, icc21Ci95: ci95(iccs), maeCi95: ci95(maes), pearsonRCi95: ci95(rs) };
}

/**
 * Bland–Altman 一致性分析（EXT-B-03，第七十七批）。
 * 差值 d = predicted − reference；bias = mean(d)；SD = 样本标准差（n−1）；95% LoA = bias ± z·SD（默认 z=1.96）。
 * 另给出 bias 的正态近似 95% CI、LoA 内样本数与比例、以及差值对均值（(pred+ref)/2）的 OLS 斜率/截距
 * （仅提示可能存在的比例偏倚，不做显著性检验）。n<2 返回 available:false。
 * @param {Array<[number,number]>} pairs
 * @param {{z?:number}} [opts]
 */
export function blandAltman(pairs, opts = {}) {
  const rows = (pairs || []).filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  const n = rows.length;
  const zRaw = Number(opts.z);
  const z = Number.isFinite(zRaw) && zRaw > 0 && zRaw <= 10 ? zRaw : 1.96;
  if (n < 2) {
    return {
      available: false, reason: 'insufficient-pairs', n, bias: null, biasCi95: null, sdDiff: null,
      lowerLoA: null, upperLoA: null, z, withinLoA: 0, outsideLoA: n, proportionWithinLoA: null,
      biasPercent: null, slope: null, intercept: null,
      note: '有效配对 < 2，无法估计 Bland–Altman 一致性界限。',
    };
  }
  const diffs = rows.map(([p, y]) => p - y);
  const means = rows.map(([p, y]) => (p + y) / 2);
  const refs = rows.map(([, y]) => y);
  const bias = diffs.reduce((a, b) => a + b, 0) / n;
  const variance = diffs.reduce((s, d) => s + (d - bias) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const lower = bias - z * sd;
  const upper = bias + z * sd;
  const within = diffs.filter((d) => d >= lower - 1e-12 && d <= upper + 1e-12).length;
  const meanRef = refs.reduce((a, b) => a + b, 0) / n;
  const seBias = sd / Math.sqrt(n);
  const mMean = means.reduce((a, b) => a + b, 0) / n;
  let varM = 0, covMD = 0;
  for (let i = 0; i < n; i++) {
    varM += (means[i] - mMean) ** 2;
    covMD += (means[i] - mMean) * (diffs[i] - bias);
  }
  const slope = varM > 1e-12 ? covMD / varM : null;
  const intercept = slope == null ? null : bias - slope * mMean;
  return {
    available: true,
    n,
    bias: round(bias, 4),
    biasCi95: [round(bias - 1.96 * seBias, 4), round(bias + 1.96 * seBias, 4)],
    sdDiff: round(sd, 4),
    lowerLoA: round(lower, 4),
    upperLoA: round(upper, 4),
    z,
    withinLoA: within,
    outsideLoA: n - within,
    proportionWithinLoA: round(within / n, 4),
    biasPercent: Math.abs(meanRef) > 1e-9 ? round((bias / meanRef) * 100, 3) : null,
    meanRef: round(meanRef, 4),
    slope: slope == null ? null : round(slope, 4),
    intercept: intercept == null ? null : round(intercept, 4),
    proportionalBiasNote: slope == null ? '均值方差为 0，无法估计比例偏倚斜率' : '斜率仅描述差值随均值变化的趋势（非显著性检验）；|slope| 较大提示可能存在比例偏倚，需结合散点图与临床/研究阈值判断',
    note: 'Bland–Altman 界限假定差值近似正态且方差齐性；小样本/合成数据仅验证工具链，不代表真实 AU 一致性结论（ACC-02）。',
  };
}

/**
 * 汇总一对 AU 序列的对照指标。
 * @param {Array<[number,number]>} pairs [predicted, reference]
 * @param {{threshold?:number, bootstrap?:boolean|{resamples?:number,seed?:number}, blandAltman?:{z?:number}}} [opts]
 */
export function agreementMetrics(pairs, opts = {}) {
  const rows = (pairs || []).filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  const n = rows.length;
  const xs = rows.map((p) => p[0]);
  const ys = rows.map((p) => p[1]);
  const threshold = Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : AU_VALIDATION_DEFAULTS.threshold;
  const r = pearsonR(xs, ys);
  const icc = icc21(rows);
  let mae = 0, mse = 0, bias = 0;
  let tp = 0, fp = 0, fn = 0;
  const cls = (v) => v > threshold;
  for (const [p, y] of rows) {
    const d = p - y;
    mae += Math.abs(d);
    mse += d * d;
    bias += d;
    if (cls(p) && cls(y)) tp += 1;
    else if (cls(p) && !cls(y)) fp += 1;
    else if (!cls(p) && cls(y)) fn += 1;
  }
  const boot = opts.bootstrap === false
    ? null
    : bootstrapAgreement(rows, typeof opts.bootstrap === 'object' && opts.bootstrap ? opts.bootstrap : {});
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  return {
    n,
    pearsonR: round(r),
    pearsonRci95: pearsonCi95(r, n),
    icc21: icc == null ? null : round(icc),
    icc21ci95: boot ? boot.icc21Ci95 : null,
    mae: round(ratio(mae, n)),
    maeCi95: boot ? boot.maeCi95 : null,
    rmse: round(Math.sqrt(ratio(mse, n))),
    bias: round(ratio(bias, n)),
    threshold,
    thresholdPrecision: round(precision),
    thresholdRecall: round(recall),
    thresholdF1: round(ratio(2 * tp, 2 * tp + fp + fn)),
    thresholdCounts: { TP: tp, FP: fp, FN: fn },
    blandAltman: blandAltman(rows, opts.blandAltman && typeof opts.blandAltman === 'object' ? opts.blandAltman : {}),
    bootstrap: boot ? { resamples: boot.resamples, seed: boot.seed } : null,
  };
}

/**
 * 可用性分级：先判样本量，再判最低可用阈值（usable），最后判更强阈值（strong -> limited）。
 * @param {ReturnType<typeof agreementMetrics>} metrics
 * @param {{minSamples?:number, usable?:object, strong?:object}} [opts]
 */
export function classifyAuAgreement(metrics, opts = {}) {
  const minSamples = Math.max(1, Math.floor(Number(opts.minSamples) || AU_VALIDATION_DEFAULTS.minSamples));
  const usableC = { ...AU_VALIDATION_DEFAULTS.usable, ...(opts.usable || {}) };
  const strongC = { ...AU_VALIDATION_DEFAULTS.strong, ...(opts.strong || {}) };
  const n = Number(metrics?.n) || 0;
  const reasons = [];
  let status;
  if (n < minSamples) {
    status = 'insufficient-data';
    reasons.push(`n<${minSamples}`);
  } else {
    const r = metrics?.pearsonR;
    const icc = metrics?.icc21;
    const mae = metrics?.mae;
    if (!Number.isFinite(r) || r < usableC.pearsonR) reasons.push(`pearsonR<${usableC.pearsonR}`);
    if (!Number.isFinite(icc) || icc < usableC.icc21) reasons.push(`icc21<${usableC.icc21}`);
    if (!Number.isFinite(mae) || mae > usableC.mae) reasons.push(`mae>${usableC.mae}`);
    if (reasons.length) {
      status = 'unusable';
    } else {
      const strongReasons = [];
      if (r < strongC.pearsonR) strongReasons.push(`pearsonR<${strongC.pearsonR}`);
      if (icc < strongC.icc21) strongReasons.push(`icc21<${strongC.icc21}`);
      if (mae > strongC.mae) strongReasons.push(`mae>${strongC.mae}`);
      if (strongReasons.length) {
        status = 'limited';
        reasons.push(...strongReasons);
      } else {
        status = 'usable';
      }
    }
  }
  return {
    status,
    usable: status === 'usable' || status === 'limited',
    unusable: status === 'unusable',
    insufficient: status === 'insufficient-data',
    reasons,
    criteria: { minSamples, usable: usableC, strong: strongC },
  };
}
