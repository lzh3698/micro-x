/**
 * information.js — 信息论上限仪表盘（候选批次 95 / 第九十五批；纯 ESM，无 DOM 依赖）
 *
 * 目标：回答“哪个模态/特征/标注协议值得投入、还差多少 bits 才到人-人一致性上限”：
 *  - 熵/条件熵/互信息：离散联合分布精确值（bits）、分箱插值插件估计（等频分位或等宽，
 *    可选 Miller–Madow 偏差校正）、连续变量的 KSG k 近邻估计（算法 1，digamma 展开）；
 *  - 置换偏差校正：打乱 y 的确定性置换零分布 → 偏差估计、置换校正 MI、分位数、稳健 z 与 p 值；
 *  - 模态消融 bits：目标与全部模态联合的 MI、逐模态单独 MI、留一消融 MI（删除该模态后的联合 MI），
 *    唯一贡献 uniqueBits = max(0, full − LOO)、冗余/协同 bits 与可解释占比排行；缺失模态作为独立类别并显式告警；
 *  - 人-人一致性噪声上限：多个标注者逐条评分 → 两两一致率、机会一致率与 κ、留一共识准确率、
 *    留一共识与单个标注者的互信息上限（bits）与占比上限、条目级确定性 bootstrap 95% CI；
 *  - 仪表盘汇总：目标熵 + 逐模态置换校正 MI + 模态消融 + 可选噪声上限，输出联合 bits 与上限差距；
 *  - 合成已知联合分布采样器：二元对称信道/独立/复制（二值）、相关高斯（Box–Muller）、任意离散联合矩阵。
 *
 * 零静默错误契约：
 *  - 非对象/非法/缺失/非有限值逐条跳过并计数；不扩散 NaN/Infinity；输出可 JSON 往返；
 *  - 退化输入（空输入/无有效对/样本不足/常数变量/KSG 打结等）返回 { available:false, reason } 而不抛错；
 *  - 不修改入参；固定种子（mulberry32）确定性可复现；分箱与 KSG 的假设与限制随结果输出。
 *
 * 边界声明：全部以合成联合分布/合成样本/合成评分与工具链验证；分箱与 KSG 估计在小样本、离散打结、
 * 高维或强非线性关系下存在偏差；噪声上限是基于标注者一致性的上限代理（不是实证人类上限）；
 * 所有数值不代表真实读心、真实准确率、真实信息上限或诊断/测谎结论；真实数据待 ACC-02 合规流程。
 */

export const INFORMATION_DEFAULTS = Object.freeze({
  bins: 4,
  minBins: 2,
  maxBins: 32,
  binning: 'quantile',
  k: 3,
  minK: 1,
  maxK: 20,
  permutations: 99,
  maxPermutations: 2000,
  minSamples: 10,
  maxSamples: 20000,
  ksgMaxSamples: 2000,
  minModalities: 1,
  maxModalities: 16,
  bootstrapResamples: 200,
  bootstrapMinValid: 20,
  minRaters: 2,
  minItems: 2,
  seed: 42,
  alpha: 0.05,
  simSamples: 500,
  simSeed: 20261224,
  simMaxSamples: 100000,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

const CAVEAT = '信息论上限仪表盘（分箱/KSG MI、置换偏差校正、模态消融 bits、人-人一致性噪声上限）仅以合成联合分布/合成样本与工具链验证；分箱与 KSG 估计在小样本、离散打结、高维下存在偏差，噪声上限为标注者一致性代理，不代表真实读心、真实准确率、真实信息上限或实证人类上限；真实数据待 ACC-02。';

const LN2 = Math.LN2;
const ENVELOPE = { evidenceLevel: INFORMATION_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => {
  if (!isFiniteNum(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const roundOrNull = (v) => (isFiniteNum(v) ? round6(v) : null);
const intOpt = (v, def, lo, hi) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(Math.trunc(n), lo, hi);
};
const numOpt = (v, def, lo, hi) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(n, lo, hi);
};
const pickBinning = (v) => (v === 'equal-width' || v === 'quantile' ? v : INFORMATION_DEFAULTS.binning);
const pushWarn = (warnings, text, cap = 24) => { if (warnings.length < cap && !warnings.includes(text)) warnings.push(text); };

// ---------------------------------------------------------------------------
// 确定性 PRNG（mulberry32，显式状态；同种子完全可复现）
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = (Number(seed) | 0) || 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussianDraw(rng) {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

// ---------------------------------------------------------------------------
// digamma（ψ）与熵基础
// ---------------------------------------------------------------------------
/**
 * digamma(x)=d/dx lnΓ(x)（x>0；x≤0 或非有限返回 NaN）。用于 KSG 估计 ψ(k) − ⟨ψ(n_x+1)+ψ(n_y+1)⟩ + ψ(N)。
 * 递推提升到 x≥6 后用 Bernoulli 渐近展开；ψ(1)=−γ。
 */
export function digamma(x) {
  if (!isFiniteNum(x) || x <= 0) return NaN;
  let r = 0;
  let v = x;
  while (v < 6) { r -= 1 / v; v += 1; }
  const inv = 1 / v;
  const inv2 = inv * inv;
  r += Math.log(v) - 0.5 * inv
    - inv2 * (1 / 12 - inv2 * (1 / 120 - inv2 * (1 / 252 - inv2 * (1 / 240 - inv2 * (1 / 132 - inv2 * (691 / 32760))))));
  return r;
}

/**
 * shannonEntropy(counts) — 以计数/权重（自动归一化）计算 Shannon 熵（bits）。
 * 非有限/负数条目跳过并计数 invalidEntries；空/零质量 → available:false（zero-mass / no-valid-mass）。
 */
export function shannonEntropy(counts) {
  const base = { schema: 'microx-shannon-entropy', available: false, ...ENVELOPE };
  if (!Array.isArray(counts)) return { ...base, reason: 'invalid-input', entropyBits: 0, nats: 0, maxEntropyBits: 0, normalized: 0, categories: 0, total: 0, invalidEntries: 0 };
  if (counts.length === 0) return { ...base, reason: 'zero-mass', entropyBits: 0, nats: 0, maxEntropyBits: 0, normalized: 0, categories: 0, total: 0, invalidEntries: 0 };
  const clean = [];
  let invalidEntries = 0;
  let total = 0;
  for (const v of counts) {
    if (!isFiniteNum(v) || v < 0) { invalidEntries += 1; continue; }
    if (v > 0) { clean.push(v); total += v; }
  }
  if (clean.length === 0 || !(total > 0)) {
    return { ...base, reason: 'no-valid-mass', entropyBits: 0, nats: 0, maxEntropyBits: 0, normalized: 0, categories: 0, total: round6(total), invalidEntries };
  }
  let h = 0;
  for (const c of clean) { const p = c / total; h -= p * Math.log2(p); }
  const categories = clean.length;
  const maxEntropyBits = categories > 1 ? Math.log2(categories) : 0;
  const warnings = [];
  if (invalidEntries > 0) pushWarn(warnings, 'invalid-entries-skipped');
  return {
    ...base, available: true, entropyBits: round6(h), nats: round6(h * LN2), maxEntropyBits: round6(maxEntropyBits),
    normalized: round6(maxEntropyBits > 0 ? h / maxEntropyBits : 1), categories, total: round6(total),
    invalidEntries, warnings,
  };
}

// ---------------------------------------------------------------------------
// 离散联合分布精确互信息
// ---------------------------------------------------------------------------
function normalizeJointMatrix(joint) {
  if (!Array.isArray(joint) || joint.length === 0) return { error: 'invalid-joint' };
  let cols = -1;
  const mat = [];
  for (const row of joint) {
    if (!Array.isArray(row) || row.length === 0) return { error: 'invalid-joint' };
    if (cols === -1) cols = row.length; else if (row.length !== cols) return { error: 'invalid-joint' };
    const r = [];
    for (const v of row) {
      if (!isFiniteNum(v) || v < 0) return { error: 'invalid-joint' };
      r.push(v);
    }
    mat.push(r);
  }
  let total = 0;
  for (const r of mat) for (const v of r) total += v;
  if (!(total > 0)) return { error: 'zero-mass' };
  return { rows: mat.length, cols, mat, total };
}

/**
 * theoreticalMutualInformation(joint) — 离散联合概率表（行=P(X)，列=P(Y)，自动按总和归一化）的精确
 * H(X)/H(Y)/H(X,Y)/I(X;Y)/H(X|Y)/H(Y|X)/归一化 MI。
 */
export function theoreticalMutualInformation(joint) {
  const base = { schema: 'microx-theoretical-mi', available: false, ...ENVELOPE };
  const m = normalizeJointMatrix(joint);
  if (m.error) return { ...base, reason: m.error };
  const px = new Array(m.rows).fill(0);
  const py = new Array(m.cols).fill(0);
  for (let i = 0; i < m.rows; i++) for (let j = 0; j < m.cols; j++) { const p = m.mat[i][j] / m.total; px[i] += p; py[j] += p; }
  let hxy = 0;
  for (let i = 0; i < m.rows; i++) {
    for (let j = 0; j < m.cols; j++) {
      const p = m.mat[i][j] / m.total;
      if (p > 0) hxy -= p * Math.log2(p);
    }
  }
  let hx = 0; for (const p of px) if (p > 0) hx -= p * Math.log2(p);
  let hy = 0; for (const p of py) if (p > 0) hy -= p * Math.log2(p);
  const mi = Math.max(0, hx + hy - hxy);
  const minH = Math.min(hx, hy);
  return {
    ...base, available: true,
    miBits: round6(mi), hxBits: round6(hx), hyBits: round6(hy), jointEntropyBits: round6(hxy),
    conditionalEntropyBits: round6(Math.max(0, hxy - hy)), conditionalEntropyReverseBits: round6(Math.max(0, hxy - hx)),
    normalizedMi: round6(minH > 0 ? mi / minH : 0), uncertaintyCoefficientY: round6(hy > 0 ? mi / hy : 0),
    rows: m.rows, cols: m.cols, totalMass: round6(m.total),
  };
}

// ---------------------------------------------------------------------------
// 数值离散化（等频分位 / 等宽）+ 通用编码
// ---------------------------------------------------------------------------
/**
 * discretizeValues(values, opts) — 数值序列离散化（等频分位“quantile”默认 / “equal-width”）。
 * 分位切点：第 k 个切点取排序后下标 ceil(k·n/B)−1 的值（1-based 经验分位）；编码为“严格小于 v 的切点数”。
 * 等值切点不拆分并列值；非有限/非数值位置 code=null 并计入 missingCount；常数序列全部落入 0 号箱。
 */
export function discretizeValues(values, opts) {
  const o = isObj(opts) ? opts : {};
  const bins = intOpt(o.bins, INFORMATION_DEFAULTS.bins, INFORMATION_DEFAULTS.minBins, INFORMATION_DEFAULTS.maxBins);
  const binning = pickBinning(o.binning);
  const base = {
    schema: 'microx-discretize', available: false, ...ENVELOPE, binning, requestedBins: bins, bins: 0,
    edges: [], codes: [], validCount: 0, missingCount: 0, observedBins: 0,
  };
  if (!Array.isArray(values)) return { ...base, reason: 'invalid-input' };
  const codes = new Array(values.length).fill(null);
  const nums = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isFiniteNum(v)) nums.push(v); else codes[i] = null;
  }
  if (nums.length === 0) return { ...base, codes, missingCount: values.length, reason: 'no-numeric-values' };
  const sorted = nums.slice().sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const edges = [];
  if (binning === 'quantile') {
    for (let k = 1; k < bins; k++) {
      const idx = clamp(Math.ceil(k * sorted.length / bins) - 1, 0, sorted.length - 1);
      edges.push(sorted[idx]);
    }
  } else if (max > min) {
    for (let k = 1; k < bins; k++) edges.push(min + (max - min) * k / bins);
  }
  let validCount = 0;
  const present = new Set();
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isFiniteNum(v)) continue;
    let code = 0;
    for (let e = 0; e < edges.length; e++) { if (edges[e] < v) code += 1; else break; }
    if (code > bins - 1) code = bins - 1;
    codes[i] = code;
    present.add(code);
    validCount += 1;
  }
  return {
    ...base, available: true, bins: present.size, edges: edges.map(round6), codes, validCount,
    missingCount: values.length - validCount, observedBins: present.size, min: round6(min), max: round6(max),
  };
}

function canonLabel(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? String(round6(v) === 0 ? 0 : round6(v)) : null;
  if (typeof v === 'string') { const s = v.trim(); return s ? s : null; }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return null;
}

/**
 * 内部：编码一列为同质数值编码（bin）或类别编码（0..K−1）；缺失/非法为 null。
 * 全部有效值为有限数值且未强制 categorical → 分箱；否则按规范化标签（trim 字符串/数字/布尔）做类别。
 */
function encodeSeries(values, opts) {
  const { bins, binning, categorical } = opts;
  const n = values.length;
  let anyValid = false;
  let onlyNumericValid = true;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (isFiniteNum(v)) { anyValid = true; continue; }
    if (canonLabel(v) != null) { anyValid = true; onlyNumericValid = false; }
  }
  if (anyValid && onlyNumericValid && !categorical) {
    const disc = discretizeValues(values, { bins, binning });
    const codes = disc.codes.slice();
    return {
      codes, mode: 'binned',
      info: {
        mode: 'binned', binning, bins: disc.bins, requestedBins: disc.requestedBins, edges: disc.edges,
        observedBins: disc.observedBins, categoryCount: disc.observedBins, categories: [], missingCount: disc.missingCount, distinct: disc.observedBins,
      },
    };
  }
  const map = new Map();
  const codes = new Array(n).fill(null);
  let missing = 0;
  for (let i = 0; i < n; i++) {
    const lab = canonLabel(values[i]);
    if (lab == null) { missing += 1; continue; }
    if (!map.has(lab)) map.set(lab, map.size);
    codes[i] = map.get(lab);
  }
  const labels = [...map.keys()];
  return {
    codes, mode: anyValid ? 'categorical' : 'empty',
    info: {
      mode: anyValid ? 'categorical' : 'empty', binning: null, bins: 0, requestedBins: 0, edges: [],
      observedBins: labels.length, categoryCount: labels.length, categories: labels.slice(0, 32),
      categoriesTruncated: labels.length > 32, missingCount: missing, distinct: labels.length,
    },
  };
}

// ---------------------------------------------------------------------------
// 由编码序列计算 MI/熵（插件 + Miller–Madow）
// ---------------------------------------------------------------------------
function miFromCodes(aCodes, bCodes) {
  const n = aCodes.length;
  const aCount = new Map();
  const bCount = new Map();
  const cell = new Map();
  let valid = 0;
  let skipped = 0;
  for (let i = 0; i < n; i++) {
    const a = aCodes[i];
    const b = bCodes[i];
    if (a == null || b == null) { skipped += 1; continue; }
    valid += 1;
    const ka = typeof a + ':' + a;
    const kb = typeof b + ':' + b;
    const k = ka + '|' + kb;
    aCount.set(ka, (aCount.get(ka) || 0) + 1);
    bCount.set(kb, (bCount.get(kb) || 0) + 1);
    cell.set(k, (cell.get(k) || 0) + 1);
  }
  if (valid === 0) return { available: false, reason: 'no-valid-pairs', n: 0, skippedPairs: skipped };
  const ent = (map) => { let h = 0; for (const c of map.values()) { const p = c / valid; h -= p * Math.log2(p); } return h; };
  const hx = ent(aCount);
  const hy = ent(bCount);
  const hxy = ent(cell);
  const miBits = Math.max(0, hx + hy - hxy);
  const Kx = aCount.size;
  const Ky = bCount.size;
  const Kxy = cell.size;
  const biasEstimateBits = (Kx + Ky - Kxy - 1) / (2 * valid * LN2);
  const miBitsCorrected = Math.max(0, miBits - biasEstimateBits);
  const condBits = Math.max(0, hxy - hy);
  const condCorrected = Math.max(0, hxy - hy + (Kxy - Ky) / (2 * valid * LN2));
  const minH = Math.min(hx, hy);
  return {
    available: true, n: valid, skippedPairs: skipped,
    hxBits: round6(hx), hyBits: round6(hy), hxyBits: round6(hxy),
    miBits: round6(miBits), biasEstimateBits: round6(biasEstimateBits), miBitsCorrected: round6(miBitsCorrected),
    normalizedMi: round6(minH > 0 ? miBits / minH : 0), uncertaintyY: round6(hy > 0 ? miBits / hy : 0),
    conditionalEntropyBits: round6(condBits), conditionalEntropyCorrectedBits: round6(condCorrected),
    conditionalEntropyReverseBits: round6(Math.max(0, hxy - hx)),
    observedBinsX: Kx, observedBinsY: Ky, observedCells: Kxy,
  };
}

/**
 * mutualInformationBinned(x, y, opts) — 分箱互信息（bits），带完整熵分解与 Miller–Madow 偏差校正。
 * opts: bins(2–32, 默认 4)、binning('quantile'|'equal-width')、categorical(默认 false：全数值则分箱；
 *       字符串/布尔/混合或 categorical:true 则按类别精确计数)、biasCorrection('miller-madow'|'none')、minSamples(默认 10)。
 * 返回：miBits（插件原值）、biasEstimateBits、miBitsCorrected（M-M 校正后截断≥0；biasCorrection='none' 时等于 miBits）、
 *       hxBits/hyBits/hxyBits、conditionalEntropyBits（H(X|Y) 原值）、conditionalEntropyCorrectedBits、
 *       conditionalEntropyReverseBits、normalizedMi、uncertaintyY、observedBinsX/Y、observedCells、n、skippedPairs、bins 信息。
 */
export function mutualInformationBinned(x, y, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-mutual-information', available: false, ...ENVELOPE };
  if (!Array.isArray(x) || !Array.isArray(y)) return { ...base, reason: 'invalid-input' };
  if (x.length !== y.length) return { ...base, reason: 'length-mismatch', lengths: { x: x.length, y: y.length } };
  if (x.length === 0) return { ...base, reason: 'empty-input' };
  const bins = intOpt(o.bins, INFORMATION_DEFAULTS.bins, INFORMATION_DEFAULTS.minBins, INFORMATION_DEFAULTS.maxBins);
  const binning = pickBinning(o.binning);
  const categorical = o.categorical === true;
  const minSamples = intOpt(o.minSamples, INFORMATION_DEFAULTS.minSamples, 2, 1000000);
  const X = encodeSeries(x, { bins, binning, categorical });
  const Y = encodeSeries(y, { bins, binning, categorical });
  const core = miFromCodes(X.codes, Y.codes);
  if (!core.available) return { ...base, reason: core.reason, n: 0, skippedPairs: x.length, minSamples };
  if (core.n < minSamples) {
    return { ...base, reason: 'too-few-samples', n: core.n, skippedPairs: core.skippedPairs, minSamples, binning, bins, binningInfo: { x: X.info, y: Y.info } };
  }
  const biasCorrection = o.biasCorrection === 'none' ? 'none' : 'miller-madow';
  const miCorrected = biasCorrection === 'none' ? core.miBits : core.miBitsCorrected;
  const condCorrected = biasCorrection === 'none' ? core.conditionalEntropyBits : core.conditionalEntropyCorrectedBits;
  const warnings = [];
  if (core.observedCells > Math.max(4, core.n / 5)) pushWarn(warnings, 'sparse-contingency');
  if (core.observedBinsX < 2 || core.observedBinsY < 2) pushWarn(warnings, 'constant-variable');
  if (core.skippedPairs > 0) pushWarn(warnings, 'missing-pairs-skipped');
  if (core.n < 3 * Math.max(core.observedCells, 1)) pushWarn(warnings, 'small-sample');
  return {
    ...base, available: true,
    miBits: core.miBits, biasEstimateBits: core.biasEstimateBits, miBitsCorrected: round6(miCorrected),
    biasCorrection, hxBits: core.hxBits, hyBits: core.hyBits, hxyBits: core.hxyBits,
    conditionalEntropyBits: core.conditionalEntropyBits, conditionalEntropyCorrectedBits: round6(condCorrected),
    conditionalEntropyReverseBits: core.conditionalEntropyReverseBits,
    normalizedMi: core.normalizedMi, uncertaintyY: core.uncertaintyY,
    n: core.n, skippedPairs: core.skippedPairs, minSamples,
    observedBinsX: core.observedBinsX, observedBinsY: core.observedBinsY, observedCells: core.observedCells,
    bins, binning, categorical, binningInfo: { x: X.info, y: Y.info }, warnings,
  };
}

/**
 * conditionalEntropyBinned(x, y, opts) — 分箱条件熵 H(X|Y)（bits）及校正/反向/熵分解（字段同 mutualInformationBinned）。
 */
export function conditionalEntropyBinned(x, y, opts) {
  const res = mutualInformationBinned(x, y, opts);
  return { ...res, schema: 'microx-conditional-entropy' };
}

// ---------------------------------------------------------------------------
// KSG k 近邻互信息估计（算法 1，连续变量）
// ---------------------------------------------------------------------------
function countWithin(values, center, radius, skipIndex) {
  let count = 0;
  for (let j = 0; j < values.length; j++) {
    if (j === skipIndex) continue;
    if (Math.abs(values[j] - center) < radius) count += 1;
  }
  return count;
}

function ksgEstimate(xs, ys, k) {
  const n = xs.length;
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  if (maxX - minX === 0 || maxY - minY === 0) return { miNats: 0, tiedPoints: 0, constant: true };
  const near = new Array(k);
  const psiK = digamma(k);
  const psiN = digamma(n);
  let sum = 0;
  let tiedPoints = 0;
  for (let i = 0; i < n; i++) {
    const xi = xs[i];
    const yi = ys[i];
    let count = 0;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const dx = Math.abs(xs[j] - xi);
      const dy = Math.abs(ys[j] - yi);
      const d = dx > dy ? dx : dy;
      if (count < k) {
        let p = count;
        while (p > 0 && near[p - 1] > d) { near[p] = near[p - 1]; p -= 1; }
        near[p] = d;
        count += 1;
      } else if (d < near[k - 1]) {
        let p = k - 1;
        while (p > 0 && near[p - 1] > d) { near[p] = near[p - 1]; p -= 1; }
        near[p] = d;
      }
    }
    const kth = near[k - 1];
    if (!(kth > 1e-15)) { tiedPoints += 1; continue; }
    // KSG 算法 1：记 ε(i) 为到第 k 近邻的联合距离的 2 倍，边缘空间计数阈值为 ε(i)/2，即第 k 近邻联合距离 kth；
    // 严格小于 kth 的点数 n_x/n_y（连续无打结假设下即边缘半径 kth 内的点数）。
    const nx = countWithin(xs, xi, kth, i);
    const ny = countWithin(ys, yi, kth, i);
    sum += digamma(nx + 1) + digamma(ny + 1);
  }
  if (tiedPoints > 0) return { miNats: 0, tiedPoints, constant: false };
  return { miNats: psiK - sum / n + psiN, tiedPoints: 0, constant: false };
}

/**
 * mutualInformationKSG(x, y, opts) — KSG（Kraskov–Stögbauer–Grassberger 2004 算法 1）连续变量 MI 估计。
 * 联合空间 Chebyshev 距离取第 k 近邻半径 r_i（KSG 记号 ε_i=2r_i）；边缘空间计数阈值为 ε_i/2=r_i（严格小于）；
 * n_x/n_y 为各自边缘空间中距离严格小于 r_i 的点数；I = ψ(k) − ⟨ψ(n_x+1)+ψ(n_y+1)⟩ + ψ(N)（nats，再换算 bits）。
 * 返回 miNats（带符号原始值）、miBitsRaw（bits 原始值，可负）、miBits=max(0, miBitsRaw)；常数变量直接 0 并告警；
 * 存在零距离打结（离散/重复点，违反连续假设）→ available:false reason:'ties-detected'。
 */
export function mutualInformationKSG(x, y, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-mutual-information-ksg', available: false, ...ENVELOPE };
  if (!Array.isArray(x) || !Array.isArray(y)) return { ...base, reason: 'invalid-input' };
  if (x.length !== y.length) return { ...base, reason: 'length-mismatch', lengths: { x: x.length, y: y.length } };
  if (x.length === 0) return { ...base, reason: 'empty-input' };
  const k = intOpt(o.k, INFORMATION_DEFAULTS.k, INFORMATION_DEFAULTS.minK, INFORMATION_DEFAULTS.maxK);
  const minSamples = intOpt(o.minSamples, INFORMATION_DEFAULTS.minSamples, 2, 1000000);
  const minRequired = Math.max(minSamples, k + 2);
  const maxSamples = intOpt(o.maxSamples, INFORMATION_DEFAULTS.ksgMaxSamples, minRequired, INFORMATION_DEFAULTS.maxSamples);
  const xs = [];
  const ys = [];
  let skippedPairs = 0;
  for (let i = 0; i < x.length; i++) {
    if (isFiniteNum(x[i]) && isFiniteNum(y[i])) { xs.push(x[i]); ys.push(y[i]); } else skippedPairs += 1;
  }
  if (xs.length < minRequired) {
    return { ...base, reason: 'too-few-samples', n: xs.length, skippedPairs, k, minRequired, minSamples };
  }
  let truncated = 0;
  let usedX = xs;
  let usedY = ys;
  if (xs.length > maxSamples) {
    truncated = xs.length - maxSamples;
    usedX = xs.slice(0, maxSamples);
    usedY = ys.slice(0, maxSamples);
  }
  const n = usedX.length;
  const r = ksgEstimate(usedX, usedY, k);
  if (r.tiedPoints > 0) {
    return { ...base, reason: 'ties-detected', n, k, tiedPoints: r.tiedPoints, skippedPairs, truncated, maxSamples, minSamples, warnings: ['ksg-ties-violate-continuity-assumption'] };
  }
  const warnings = [];
  if (truncated > 0) pushWarn(warnings, 'samples-truncated');
  if (skippedPairs > 0) pushWarn(warnings, 'invalid-pairs-skipped');
  if (r.constant) pushWarn(warnings, 'constant-variable');
  const rawBits = r.miNats / LN2;
  return {
    ...base, available: true, estimator: 'ksg', k, n, skippedPairs, truncated, maxSamples, minSamples,
    miNats: round6(r.miNats), miBitsRaw: round6(rawBits), miBits: round6(Math.max(0, rawBits)),
    clamped: rawBits < 0, constantVariable: r.constant, warnings,
  };
}

// ---------------------------------------------------------------------------
// 置换偏差校正 MI
// ---------------------------------------------------------------------------
function pluginMiBitsCodes(a, b) {
  const aCount = new Map();
  const bCount = new Map();
  const cell = new Map();
  const n = a.length;
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    aCount.set(x, (aCount.get(x) || 0) + 1);
    bCount.set(y, (bCount.get(y) || 0) + 1);
    const k = x + '|' + y;
    cell.set(k, (cell.get(k) || 0) + 1);
  }
  const ent = (map) => { let h = 0; for (const c of map.values()) { const p = c / n; h -= p * Math.log2(p); } return h; };
  return Math.max(0, ent(aCount) + ent(bCount) - ent(cell));
}

/**
 * permutationBiasCorrectedMI(x, y, opts) — 置换零分布偏差校正 MI。
 * opts: method('binned' 默认 | 'ksg')、permutations(1–2000，默认 99)、seed(默认 42)、alpha(默认 0.05)、
 *       includeNull(默认 false：是否输出完整零分布)、其余透传给分箱/KSG 估计器。
 * 观测值用对应估计器的原始插件/KSG 值；每个置换打乱有效样本的 y（Fisher–Yates，确定性 RNG）重算；
 * correctedBits = max(0, observedRawBits − nullMeanBits)；pValue=(1+#{null≥obs})/(P+1)（双侧上尾）；
 * zScore=(obs−nullMean)/nullSd（nullSd=0 → null）；significant = pValue ≤ alpha。
 * 退化（空/长度不匹配/样本不足/KSG 打结）返回 available:false + reason 与 observed 详情。
 */
export function permutationBiasCorrectedMI(x, y, opts) {
  const o = isObj(opts) ? opts : {};
  const method = o.method === 'ksg' ? 'ksg' : 'binned';
  const seed = intOpt(o.seed, INFORMATION_DEFAULTS.seed, -2147483648, 2147483647);
  const permutations = intOpt(o.permutations, INFORMATION_DEFAULTS.permutations, 1, INFORMATION_DEFAULTS.maxPermutations);
  const alpha = numOpt(o.alpha, INFORMATION_DEFAULTS.alpha, 0.001, 0.5);
  const base = { schema: 'microx-mi-permutation', available: false, method, ...ENVELOPE };
  if (!Array.isArray(x) || !Array.isArray(y)) return { ...base, reason: 'invalid-input' };
  if (x.length !== y.length) return { ...base, reason: 'length-mismatch', lengths: { x: x.length, y: y.length } };
  if (x.length === 0) return { ...base, reason: 'empty-input' };
  let observed;
  let nullValues = [];
  let n = 0;
  let obsRawBits = 0;
  const rng = mulberry32(seed);
  if (method === 'ksg') {
    observed = mutualInformationKSG(x, y, o);
    if (!observed.available) return { ...base, reason: observed.reason, observed };
    const k = observed.k;
    const validX = [];
    const validY = [];
    for (let i = 0; i < x.length; i++) if (isFiniteNum(x[i]) && isFiniteNum(y[i])) { validX.push(x[i]); validY.push(y[i]); }
    const usedX = validX.slice(0, observed.n);
    const usedY = validY.slice(0, observed.n);
    n = usedX.length;
    obsRawBits = observed.miBitsRaw;
    if (observed.constantVariable) {
      nullValues = new Array(permutations).fill(0);
    } else {
      for (let p = 0; p < permutations; p++) {
        const perm = shuffleInPlace(usedY.slice(), rng);
        const r = ksgEstimate(usedX, perm, k);
        nullValues.push(r.miNats / LN2);
      }
    }
  } else {
    observed = mutualInformationBinned(x, y, o);
    if (!observed.available) return { ...base, reason: observed.reason, observed };
    const bins = intOpt(o.bins, INFORMATION_DEFAULTS.bins, INFORMATION_DEFAULTS.minBins, INFORMATION_DEFAULTS.maxBins);
    const binning = pickBinning(o.binning);
    const categorical = o.categorical === true;
    const X = encodeSeries(x, { bins, binning, categorical });
    const Y = encodeSeries(y, { bins, binning, categorical });
    const cx = [];
    const cy = [];
    for (let i = 0; i < x.length; i++) if (X.codes[i] != null && Y.codes[i] != null) { cx.push(X.codes[i]); cy.push(Y.codes[i]); }
    n = cx.length;
    obsRawBits = observed.miBits;
    for (let p = 0; p < permutations; p++) {
      const perm = shuffleInPlace(cy.slice(), rng);
      nullValues.push(pluginMiBitsCodes(cx, perm));
    }
  }
  nullValues.sort((a, b) => a - b);
  const P = nullValues.length;
  let sum = 0;
  for (const v of nullValues) sum += v;
  const mean = sum / P;
  let ss = 0;
  for (const v of nullValues) ss += (v - mean) * (v - mean);
  const sd = P > 1 ? Math.sqrt(ss / (P - 1)) : 0;
  const q95 = nullValues[clamp(Math.ceil(0.95 * P) - 1, 0, P - 1)];
  let ge = 0;
  for (const v of nullValues) if (v >= obsRawBits - 1e-12) ge += 1;
  const pValue = (1 + ge) / (P + 1);
  const correctedBits = Math.max(0, obsRawBits - mean);
  const zScore = sd > 0 ? (obsRawBits - mean) / sd : null;
  const warnings = Array.isArray(observed.warnings) ? observed.warnings.slice() : [];
  if (P < 49) pushWarn(warnings, 'few-permutations');
  if (sd === 0) pushWarn(warnings, 'degenerate-null');
  const out = {
    ...base, available: true, method, alpha, seed, permutations: P, n,
    observedBits: observed.miBits, observedRawBits: round6(obsRawBits),
    correctedBits: round6(correctedBits), biasEstimateBits: round6(mean),
    nullMeanBits: round6(mean), nullSdBits: round6(sd), nullQuantile95Bits: round6(q95),
    nullMinBits: round6(nullValues[0]), nullMaxBits: round6(nullValues[P - 1]),
    pValue: round6(pValue), zScore: roundOrNull(zScore), significant: pValue <= alpha,
    estimator: observed, warnings,
    options: {
      method, bins: observed.bins ?? null, binning: observed.binning ?? null, categorical: observed.categorical ?? null,
      k: observed.k ?? null, permutations: P, seed, alpha,
    },
  };
  if (o.includeNull === true) out.nullDistribution = nullValues.map(round6);
  return out;
}

// ---------------------------------------------------------------------------
// 模态消融 bits
// ---------------------------------------------------------------------------
function encodeWithMissing(values, opts) {
  const { bins, binning, categorical } = opts;
  let anyValid = false;
  let onlyNumericValid = true;
  for (const v of values) {
    if (isFiniteNum(v)) { anyValid = true; continue; }
    const missing = v == null || (typeof v === 'string' && v.trim() === '') || (typeof v === 'number' && !Number.isFinite(v));
    if (!missing) onlyNumericValid = false;
  }
  if (anyValid && onlyNumericValid && !categorical) {
    const disc = discretizeValues(values, { bins, binning });
    return disc.codes.map((c) => (c == null ? -1 : c));
  }
  const map = new Map();
  const codes = new Array(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    const lab = canonLabel(values[i]);
    if (lab == null) continue;
    if (!map.has(lab)) map.set(lab, map.size);
    codes[i] = map.get(lab);
  }
  return codes;
}

/**
 * modalityAblationBits(data, opts) — 模态/特征消融 bits。
 * data: 行对象数组，或 { rows, target?, modalities? }；opts: target(默认 'target')、modalities(默认首行除 target 外全部键)、
 *       bins、binning、categorical、minSamples、maxModalities(默认 16)。
 * 目标缺失的行整行跳过；模态缺失作为独立类别（-1）保留并告警。目标与数值模态按分箱编码，字符串/布尔按类别。
 * fullBits = MI(目标; 全部模态联合)，soloBits = MI(目标; 单模态)，leaveOneOutBits = MI(目标; 除该模态外的全部模态)，
 * uniqueBits = max(0, fullBits − leaveOneOutBits)，share = uniqueBits/ΣuniqueBits；均采用 Miller–Madow 校正 MI（截断≥0）。
 * totalRedundancyBits = ΣsoloBits − fullBits（正=重叠/冗余；负=协同 synergyBits）。
 */
export function modalityAblationBits(data, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-modality-ablation', available: false, ...ENVELOPE };
  let rows;
  let metaObj = null;
  if (Array.isArray(data)) rows = data;
  else if (isObj(data) && Array.isArray(data.rows)) { rows = data.rows; metaObj = data; }
  else return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const objectRows = [];
  let invalidRows = 0;
  for (const r of rows) { if (isObj(r)) objectRows.push(r); else invalidRows += 1; }
  if (objectRows.length === 0) return { ...base, reason: 'no-valid-rows', invalidRows };
  const targetKey = isStr(o.target) ? o.target.trim() : (metaObj && isStr(metaObj.target) ? metaObj.target.trim() : 'target');
  let mods = Array.isArray(o.modalities) ? o.modalities : (metaObj && Array.isArray(metaObj.modalities) ? metaObj.modalities : null);
  if (!mods) {
    const keys = [];
    for (const r of objectRows) for (const k of Object.keys(r)) if (k !== targetKey && !keys.includes(k)) keys.push(k);
    mods = keys;
  }
  const uniqMods = [];
  for (const m of mods) if (isStr(m) && !uniqMods.includes(m.trim())) uniqMods.push(m.trim());
  const maxModalities = intOpt(o.maxModalities, INFORMATION_DEFAULTS.maxModalities, 1, 64);
  if (uniqMods.length === 0) return { ...base, reason: 'no-modalities', target: targetKey };
  if (uniqMods.length > maxModalities) return { ...base, reason: 'too-many-modalities', target: targetKey, modalities: uniqMods.length, maxModalities };
  const bins = intOpt(o.bins, INFORMATION_DEFAULTS.bins, INFORMATION_DEFAULTS.minBins, INFORMATION_DEFAULTS.maxBins);
  const binning = pickBinning(o.binning);
  const categorical = o.categorical === true;
  const minSamples = intOpt(o.minSamples, INFORMATION_DEFAULTS.minSamples, 2, 1000000);
  const targetRaw = objectRows.map((r) => r[targetKey]);
  const T = encodeSeries(targetRaw, { bins, binning, categorical });
  const modCodes = uniqMods.map((m) => encodeWithMissing(objectRows.map((r) => r[m]), { bins, binning, categorical }));
  const validIdx = [];
  for (let i = 0; i < objectRows.length; i++) if (T.codes[i] != null) validIdx.push(i);
  const skippedTargetRows = objectRows.length - validIdx.length;
  if (validIdx.length === 0) return { ...base, reason: 'no-valid-target', target: targetKey, skippedRows: skippedTargetRows + invalidRows, invalidRows };
  if (validIdx.length < minSamples) {
    return { ...base, reason: 'too-few-samples', target: targetKey, n: validIdx.length, minSamples, invalidRows, skippedRows: skippedTargetRows + invalidRows };
  }
  const n = validIdx.length;
  const tc = validIdx.map((i) => T.codes[i]);
  const mc = modCodes.map((codes) => validIdx.map((i) => codes[i]));
  const combine = (indices) => {
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const parts = new Array(indices.length);
      for (let p = 0; p < indices.length; p++) parts[p] = mc[indices[p]][i];
      out[i] = parts.join(',');
    }
    return out;
  };
  const allIdx = uniqMods.map((_, i) => i);
  const full = miFromCodes(tc, combine(allIdx));
  const warnings = [];
  if (invalidRows > 0) pushWarn(warnings, 'invalid-rows-skipped');
  if (skippedTargetRows > 0) pushWarn(warnings, 'target-missing-skipped');
  if (uniqMods.length === 1) pushWarn(warnings, 'single-modality');
  if (full.observedCells > Math.max(4, n / 5)) pushWarn(warnings, 'sparse-joint');
  if (n < Math.max(20, 6 * uniqMods.length)) pushWarn(warnings, 'small-sample');
  const entries = uniqMods.map((key, m) => {
    const solo = miFromCodes(tc, mc[m]);
    const looIdx = allIdx.filter((i) => i !== m);
    const loo = looIdx.length === 0
      ? { miBits: 0, miBitsCorrected: 0, observedCells: 0, observedBinsX: 0, observedBinsY: 0 }
      : miFromCodes(tc, combine(looIdx));
    const uniqueRaw = full.miBitsCorrected - loo.miBitsCorrected;
    const distinctSet = new Set(mc[m]);
    const distinct = distinctSet.size;
    const missingCount = mc[m].filter((c) => c === -1).length;
    if (missingCount > 0) pushWarn(warnings, 'modality-missing-as-category');
    if (missingCount === n) pushWarn(warnings, `modality-all-missing:${key}`);
    if (distinct <= 1) pushWarn(warnings, `constant-modality:${key}`);
    return {
      key,
      uniqueBits: round6(Math.max(0, uniqueRaw)), ablationBitsRaw: round6(uniqueRaw), ablationBits: round6(Math.max(0, uniqueRaw)),
      soloBits: solo.miBitsCorrected, soloRawBits: solo.miBits,
      leaveOneOutBits: loo.miBitsCorrected, leaveOneOutRawBits: loo.miBits,
      share: 0, observedCategories: distinct, missingCount, missingShare: round6(missingCount / n),
    };
  });
  let sumUnique = 0;
  for (const e of entries) sumUnique += e.uniqueBits;
  for (const e of entries) e.share = round6(sumUnique > 0 ? e.uniqueBits / sumUnique : 0);
  const ranking = entries.slice().sort((a, b) => (b.uniqueBits - a.uniqueBits) || (b.soloBits - a.soloBits) || a.key.localeCompare(b.key)).map((e) => e.key);
  let sumSolo = 0;
  for (const e of entries) sumSolo += e.soloBits;
  const sumUniqueBits = round6(sumUnique);
  const totalRedundancyBits = round6(sumSolo - full.miBitsCorrected);
  const targetEntropyRaw = full.hxBits;
  const targetCorrected = Math.max(0, targetEntropyRaw + (full.observedBinsX - 1) / (2 * n * LN2));
  return {
    ...base, available: true, target: targetKey, n, invalidRows, skippedRows: skippedTargetRows + invalidRows,
    targetEntropyBits: targetEntropyRaw, targetEntropyCorrectedBits: round6(targetCorrected),
    fullBits: full.miBitsCorrected, fullRawBits: full.miBits, fullBiasEstimateBits: full.biasEstimateBits,
    sumSoloBits: round6(sumSolo), sumUniqueBits, totalRedundancyBits,
    synergyBits: round6(Math.max(0, -totalRedundancyBits)),
    modalities: entries, ranking, topModality: ranking[0] ?? null,
    bins, binning, categorical, minSamples, warnings,
  };
}

// ---------------------------------------------------------------------------
// 人-人一致性噪声上限
// ---------------------------------------------------------------------------
function canonRating(v) {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    const r = round6(v);
    return String(r === 0 ? 0 : r);
  }
  if (typeof v === 'string') { const s = v.trim(); return s ? s : null; }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return null;
}

function parseRatingItems(input) {
  let cur = input;
  let form = 'items';
  if (isObj(cur)) {
    if (Array.isArray(cur.items)) cur = cur.items;
    else if (Array.isArray(cur.annotations)) { cur = cur.annotations; form = 'long'; }
    else if (Array.isArray(cur.ratings)) cur = cur.ratings;
    else return { error: 'invalid-ratings' };
  }
  if (!Array.isArray(cur)) return { error: 'invalid-ratings' };
  if (cur.length === 0) return { items: [], empty: true, form };
  if (cur.every((v) => Array.isArray(v))) return { items: cur, form: 'items' };
  if (cur.every((v) => isObj(v) && Array.isArray(v.ratings))) return { items: cur.map((v) => v.ratings), form: 'item-objects' };
  if (cur.every((v) => isObj(v) && v.item !== undefined && v.item !== null && ('label' in v || 'value' in v || 'rating' in v))) {
    const map = new Map();
    for (const row of cur) {
      const key = typeof row.item === 'string' ? row.item : String(row.item);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row.label !== undefined ? row.label : (row.value !== undefined ? row.value : row.rating));
    }
    return { items: [...map.values()], form: 'long' };
  }
  return { error: 'invalid-ratings' };
}

function aggregateRatings(summaries) {
  let nRatings = 0;
  let pairMatches = 0;
  let pairTotal = 0;
  let looMatches = 0;
  const pooled = new Map();
  const looJoint = new Map();
  const cons = new Map();
  const rater = new Map();
  for (const s of summaries) {
    nRatings += s.n;
    pairMatches += s.pairMatches;
    pairTotal += s.pairTotal;
    for (const [lab, c] of s.counts) pooled.set(lab, (pooled.get(lab) || 0) + c);
    for (const [cLab, rLab] of s.looPairs) {
      if (cLab === rLab) looMatches += 1;
      cons.set(cLab, (cons.get(cLab) || 0) + 1);
      rater.set(rLab, (rater.get(rLab) || 0) + 1);
      const key = cLab + '\u0001' + rLab;
      looJoint.set(key, (looJoint.get(key) || 0) + 1);
    }
  }
  const pairwiseAgreement = pairTotal > 0 ? pairMatches / pairTotal : null;
  let chance = 0;
  for (const c of pooled.values()) { const p = c / nRatings; chance += p * p; }
  const kappa = chance < 1 && pairwiseAgreement != null ? (pairwiseAgreement - chance) / (1 - chance) : null;
  const H = (iter) => { let h = 0; for (const c of iter) { if (c > 0) { const p = c / nRatings; h -= p * Math.log2(p); } } return h; };
  const Hc = H(cons.values());
  const Hr = H(rater.values());
  const Hj = H(looJoint.values());
  const Kc = cons.size;
  const Kr = rater.size;
  const Kj = looJoint.size;
  const miRaw = Math.max(0, Hc + Hr - Hj);
  const bias = (Kc + Kr - Kj - 1) / (2 * nRatings * LN2);
  const miCorrected = Math.max(0, miRaw - bias);
  return {
    nRatings, pairMatches, pairTotal, pairwiseAgreement, chanceAgreement: chance, kappa,
    looConsensusAccuracy: nRatings > 0 ? looMatches / nRatings : null,
    informationCeilingBits: miRaw, informationCeilingCorrectedBits: miCorrected,
    conditionalEntropyBits: Math.max(0, Hj - Hc), raterEntropyBits: Hr, consensusEntropyBits: Hc,
    ceilingFractionRaw: Hr > 0 ? miRaw / Hr : null,
    ceilingFraction: Hr > 0 ? miCorrected / Hr : null,
    categories: new Set([...cons.keys(), ...rater.keys()]).size,
  };
}

function quantileSorted(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * clamp(p, 0, 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * estimateNoiseCeiling(ratings, opts) — 人-人一致性噪声/上限代理。
 * ratings: 条目评分数组（每项为评分数组，或 {ratings:[...]}），或长表 [{item, rater?, label|value|rating}]，
 *          或 { items:[...] } / { annotations:[...] }；标签可为字符串/数字/布尔（数字四舍五入 6 位后作类别）。
 * opts: minRaters(默认 2)、minItems(默认 2)、bootstrap(默认 true)、bootstrapResamples(默认 200)、
 *       bootstrapMinValid(默认 20)、seed(默认 42)。
 * 指标：两两一致率 pairwiseAgreement（= accuracyCeiling 单标注者相对他人的期望一致/准确上限代理）、
 *       Fleiss 式机会一致率 chanceAgreement=Σp_k²、kappa、每标注者与“其余标注者多数（留一共识，
 *       并列取该条目中先出现者）”的一致率 looConsensusAccuracy；
 *       信息上限 = 留一共识 ↔ 单个标注者 的互信息（插件值 informationCeilingBits 与 Miller–Madow 校正值
 *       informationCeilingCorrectedBits）、条件熵、标注者/共识熵、ceilingFraction = 校正 MI / 标注者熵；
 *       条目级有放回 bootstrap 的 95% 百分位 CI。
 */
export function estimateNoiseCeiling(ratings, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-noise-ceiling', available: false, ...ENVELOPE };
  const parsed = parseRatingItems(ratings);
  if (parsed.error) return { ...base, reason: 'invalid-ratings' };
  if (parsed.empty) return { ...base, reason: 'empty-input' };
  const minRaters = intOpt(o.minRaters, INFORMATION_DEFAULTS.minRaters, 2, 50);
  const minItems = intOpt(o.minItems, INFORMATION_DEFAULTS.minItems, 1, 1000000);
  const bootRes = intOpt(o.bootstrapResamples, INFORMATION_DEFAULTS.bootstrapResamples, 10, 5000);
  const bootMinValid = intOpt(o.bootstrapMinValid, INFORMATION_DEFAULTS.bootstrapMinValid, 1, 5000);
  const seed = intOpt(o.seed, INFORMATION_DEFAULTS.seed, -2147483648, 2147483647);
  const doBootstrap = o.bootstrap !== false;
  const summaries = [];
  let skippedItems = 0;
  let invalidRatings = 0;
  let tieItems = 0;
  for (const raw of parsed.items) {
    if (!Array.isArray(raw)) { skippedItems += 1; continue; }
    const rs = [];
    for (const v of raw) {
      const c = canonRating(v);
      if (c == null) invalidRatings += 1; else rs.push(c);
    }
    if (rs.length < minRaters) { skippedItems += 1; continue; }
    const counts = new Map();
    for (const r of rs) counts.set(r, (counts.get(r) || 0) + 1);
    let maxCount = 0;
    let maxLabels = 0;
    for (const c of counts.values()) {
      if (c > maxCount) { maxCount = c; maxLabels = 1; } else if (c === maxCount) maxLabels += 1;
    }
    if (maxLabels > 1) tieItems += 1;
    const n = rs.length;
    let pairMatches = 0;
    for (const c of counts.values()) pairMatches += c * (c - 1) / 2;
    const pairTotal = n * (n - 1) / 2;
    const looPairs = [];
    for (let r = 0; r < n; r++) {
      const target = rs[r];
      let bestLab = null;
      let bestCount = -1;
      for (const [lab, c] of counts) {
        const cc = c - (lab === target ? 1 : 0);
        if (cc > bestCount) { bestCount = cc; bestLab = lab; }
      }
      if (bestLab != null) looPairs.push([bestLab, target]);
    }
    summaries.push({ counts: [...counts.entries()], n, pairMatches, pairTotal, looPairs });
  }
  const itemsUsed = summaries.length;
  if (itemsUsed === 0) return { ...base, reason: 'no-valid-items', skippedItems, invalidRatings, minRaters };
  if (itemsUsed < minItems) return { ...base, reason: 'too-few-items', itemsUsed, minItems, skippedItems, invalidRatings };
  const agg = aggregateRatings(summaries);
  let bootstrap = { performed: false, resamples: bootRes, validResamples: 0, minValid: bootMinValid, seed };
  if (doBootstrap) {
    const rng = mulberry32(seed);
    const boots = [];
    for (let b = 0; b < bootRes; b++) {
      const sample = new Array(itemsUsed);
      for (let i = 0; i < itemsUsed; i++) sample[i] = summaries[Math.floor(rng() * itemsUsed) % itemsUsed];
      boots.push(aggregateRatings(sample));
    }
    const sufficient = boots.length >= bootMinValid;
    const ci = (key) => {
      if (!sufficient) return null;
      const vals = boots.map((s) => s[key]).filter(isFiniteNum).sort((a, b) => a - b);
      if (!vals.length) return null;
      return [round6(quantileSorted(vals, 0.025)), round6(quantileSorted(vals, 0.975))];
    };
    bootstrap = {
      performed: true, resamples: bootRes, validResamples: boots.length, minValid: bootMinValid, seed, sufficient,
      pairwiseAgreementCI95: ci('pairwiseAgreement'), kappaCI95: ci('kappa'), looConsensusAccuracyCI95: ci('looConsensusAccuracy'),
      informationCeilingBitsCI95: ci('informationCeilingBits'), informationCeilingCorrectedBitsCI95: ci('informationCeilingCorrectedBits'),
      ceilingFractionCI95: ci('ceilingFraction'),
    };
  }
  const warnings = [];
  if (agg.categories <= 1) pushWarn(warnings, 'single-category');
  if (itemsUsed < 10) pushWarn(warnings, 'small-sample');
  if (tieItems > 0) pushWarn(warnings, 'tie-items-first-occurrence-consensus');
  if (skippedItems > 0) pushWarn(warnings, 'items-skipped');
  if (invalidRatings > 0) pushWarn(warnings, 'invalid-ratings-skipped');
  return {
    ...base, available: true, form: parsed.form ?? 'items', itemsUsed, skippedItems, invalidRatings, tieItems,
    ratingsUsed: agg.nRatings, categories: agg.categories,
    pairwiseAgreement: round6(agg.pairwiseAgreement), chanceAgreement: round6(agg.chanceAgreement),
    kappa: roundOrNull(agg.kappa), accuracyCeiling: round6(agg.pairwiseAgreement),
    looConsensusAccuracy: round6(agg.looConsensusAccuracy),
    informationCeilingBits: round6(agg.informationCeilingBits),
    informationCeilingCorrectedBits: round6(agg.informationCeilingCorrectedBits),
    conditionalEntropyBits: round6(agg.conditionalEntropyBits),
    raterEntropyBits: round6(agg.raterEntropyBits), consensusEntropyBits: round6(agg.consensusEntropyBits),
    ceilingFraction: roundOrNull(agg.ceilingFraction), ceilingFractionRaw: roundOrNull(agg.ceilingFractionRaw),
    bootstrap, options: { minRaters, minItems, bootstrapResamples: bootRes, bootstrapMinValid: bootMinValid, seed },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 合成已知联合分布采样器
// ---------------------------------------------------------------------------
function parseSimSpec(spec, opts) {
  const o = isObj(opts) ? opts : {};
  if (typeof spec === 'string') {
    const s = spec.trim().toLowerCase();
    if (s === 'independent') return { type: 'binary', model: { type: 'binary', p: o.p === undefined ? 0.5 : o.p, errorRate: o.errorRate === undefined ? 0.5 : o.errorRate } };
    if (s === 'binary') return { type: 'binary', model: { type: 'binary', p: o.p === undefined ? 0.5 : o.p, errorRate: o.errorRate === undefined ? 0.1 : o.errorRate } };
    if (s === 'copy') return { type: 'binary', model: { type: 'binary', p: o.p === undefined ? 0.5 : o.p, errorRate: o.errorRate === undefined ? 0 : o.errorRate } };
    if (s === 'gaussian') return { type: 'gaussian', model: { type: 'gaussian', rho: o.rho === undefined ? 0.6 : o.rho } };
    if (s === 'xor') return { type: 'discrete', model: { type: 'discrete', joint: o.joint === undefined ? [[0.25, 0], [0, 0.25]] : o.joint } };
    return { error: 'unknown-model' };
  }
  if (Array.isArray(spec)) return { type: 'discrete', model: { type: 'discrete', joint: spec } };
  if (isObj(spec)) {
    if (spec.type === 'binary') return { type: 'binary', model: { type: 'binary', p: spec.p === undefined ? 0.5 : spec.p, errorRate: spec.errorRate === undefined ? 0.1 : spec.errorRate } };
    if (spec.type === 'gaussian') return { type: 'gaussian', model: { type: 'gaussian', rho: spec.rho === undefined ? 0.6 : spec.rho } };
    if (spec.type === 'discrete') return { type: 'discrete', model: { type: 'discrete', joint: spec.joint } };
    return { error: 'unknown-model' };
  }
  return { error: 'invalid-model' };
}

/**
 * simulateJointSamples(spec, opts) — 确定性合成已知联合分布样本（合成/工具链验证专用）。
 * spec: 'independent'|'copy'|'binary'|'gaussian'|'xor'，或 {type:'binary',p,errorRate} / {type:'gaussian',rho} /
 *       {type:'discrete',joint:[[...]]}，或直接传二维联合概率矩阵。opts: samples(默认 500)、seed(默认 20261224)、
 *       以及字符串/数组形式下覆盖 p/errorRate/rho/joint。
 * 返回 x/y 样本数组与 theoretical（精确 MI bits 等；高斯为正态连续理论 MI=-0.5·ln(1-ρ²)/ln2）。
 * 二值样本为 0/1 数字；离散联合样本为 0 基下标。无效 rho(|ρ|≥1)→invalid-rho；joint 非法→invalid-joint；未知类型→unknown-model。
 */
export function simulateJointSamples(spec, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-joint-samples', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  const parsed = parseSimSpec(spec, o);
  if (parsed.error) return { ...base, reason: parsed.error };
  const samples = intOpt(o.samples ?? o.n, INFORMATION_DEFAULTS.simSamples, 2, INFORMATION_DEFAULTS.simMaxSamples);
  const seed = intOpt(o.seed ?? o.simSeed, INFORMATION_DEFAULTS.simSeed, -2147483648, 2147483647);
  const rng = mulberry32(seed);
  const warnings = [];
  if (parsed.type === 'binary') {
    const p = isFiniteNum(parsed.model.p) ? clamp(parsed.model.p, 0.001, 0.999) : 0.5;
    const e0 = isFiniteNum(parsed.model.errorRate) ? parsed.model.errorRate : 0.1;
    if (e0 < 0 || e0 > 0.5) pushWarn(warnings, 'error-rate-clamped-to-0..0.5');
    const errorRate = clamp(e0, 0, 0.5);
    if (!isFiniteNum(parsed.model.p) || parsed.model.p !== p) pushWarn(warnings, 'p-clamped-to-0.001..0.999');
    const joint = [
      [(1 - p) * (1 - errorRate), (1 - p) * errorRate],
      [p * errorRate, p * (1 - errorRate)],
    ];
    const theory = theoreticalMutualInformation(joint);
    const x = new Array(samples);
    const y = new Array(samples);
    for (let i = 0; i < samples; i++) {
      const xi = rng() < p ? 1 : 0;
      const flip = rng() < errorRate;
      x[i] = xi;
      y[i] = flip ? 1 - xi : xi;
    }
    return {
      ...base, available: true, type: 'binary', samples, seed, x, y,
      parameters: { p: round6(p), errorRate: round6(errorRate) },
      theoretical: { ...theory, joint: joint.map((r) => r.map(round6)), formula: 'binary symmetric channel: I(X;Y) = 1 - H2(errorRate) bits (0<p<1)' },
      warnings,
    };
  }
  if (parsed.type === 'gaussian') {
    const rho = parsed.model.rho;
    if (!isFiniteNum(rho) || Math.abs(rho) >= 1) return { ...base, reason: 'invalid-rho', type: 'gaussian', rho: roundOrNull(rho) };
    const x = new Array(samples);
    const y = new Array(samples);
    const scale = Math.sqrt(1 - rho * rho);
    for (let i = 0; i < samples; i++) {
      const z1 = gaussianDraw(rng);
      const z2 = gaussianDraw(rng);
      x[i] = round6(z1);
      y[i] = round6(rho * z1 + scale * z2);
    }
    const miNats = -0.5 * Math.log(1 - rho * rho);
    return {
      ...base, available: true, type: 'gaussian', samples, seed, x, y,
      parameters: { rho: round6(rho) },
      theoretical: { schema: 'microx-theoretical-mi-continuous', available: true, miNats: round6(miNats), miBits: round6(miNats / LN2), rho: round6(rho), hxBits: null, hyBits: null, formula: 'bivariate normal: I(X;Y) = -0.5*ln(1-rho^2) nats' },
      warnings,
    };
  }
  // discrete joint
  const m = normalizeJointMatrix(parsed.model.joint);
  if (m.error) return { ...base, reason: m.error, type: 'discrete' };
  const theory = theoreticalMutualInformation(m.mat);
  const rowMass = new Array(m.rows).fill(0);
  for (let i = 0; i < m.rows; i++) for (let j = 0; j < m.cols; j++) rowMass[i] += m.mat[i][j];
  const rowProb = rowMass.map((v) => v / m.total);
  const x = new Array(samples);
  const y = new Array(samples);
  for (let s = 0; s < samples; s++) {
    let u = rng();
    let xi = m.rows - 1;
    let acc = 0;
    for (let i = 0; i < m.rows; i++) { acc += rowProb[i]; if (u < acc) { xi = i; break; } }
    let v = rng() * rowMass[xi];
    let yi = m.cols - 1;
    let accY = 0;
    for (let j = 0; j < m.cols; j++) { accY += m.mat[xi][j]; if (v < accY) { yi = j; break; } }
    x[s] = xi;
    y[s] = yi;
  }
  return {
    ...base, available: true, type: 'discrete', samples, seed, x, y,
    parameters: { rows: m.rows, cols: m.cols },
    theoretical: { ...theory, formula: 'exact discrete joint distribution' },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 仪表盘汇总
// ---------------------------------------------------------------------------
/**
 * buildInformationDashboard(input, opts) — 信息论上限仪表盘。
 * input: 行对象数组，或 { rows, target?, modalities?, ratings? }；opts: target、modalities、ratings（或由 input.ratings 提供）、
 *        method('binned'|'ksg'，逐模态置换校正 MI 的估计器，默认 binned)、bins、binning、categorical、k、
 *        permutations(默认 99)、seed(默认 42)、alpha(默认 0.05)、minSamples、bootstrap、bootstrapResamples。
 * 输出：target（熵/缺失/类别数）、solo（逐模态置换偏差校正 MI：observedBits/correctedBits/nullMeanBits/pValue/significant/n）、
 *       ablation（完整 modalityAblationBits 结果）、ranking/topModality、noiseCeiling（可选 ratings 的人-人一致性上限）、
 *       summary（jointBits/bestSoloCorrectedBits/bestSoloModality/sumSoloBits/totalRedundancyBits/synergyBits/
 *       noiseCeilingBits/ceilingGapBits/ceilingGapCorrectedBits/ceilingReachedPercent/ceilingExceeded）。
 * 注：solo 的置换 MI 按成对可用样本计算；ablation 将缺失模态作为独立类别；噪声上限来自独立评分明细，
 *     仅当评分条目与数据行对应同一批评分对象时 ceilingGap 才具可比性（结果内置 ceiling-comparability 告警）。
 */
export function buildInformationDashboard(input, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-information-dashboard', available: false, ...ENVELOPE };
  let rows;
  let metaObj = null;
  if (Array.isArray(input)) rows = input;
  else if (isObj(input) && Array.isArray(input.rows)) { rows = input.rows; metaObj = input; }
  else return { ...base, reason: 'invalid-input' };
  const targetKey = isStr(o.target) ? o.target.trim() : (metaObj && isStr(metaObj.target) ? metaObj.target.trim() : 'target');
  const ratingsInput = o.ratings !== undefined ? o.ratings : (metaObj && metaObj.ratings !== undefined ? metaObj.ratings : null);
  const bins = intOpt(o.bins, INFORMATION_DEFAULTS.bins, INFORMATION_DEFAULTS.minBins, INFORMATION_DEFAULTS.maxBins);
  const binning = pickBinning(o.binning);
  const categorical = o.categorical === true;
  const method = o.method === 'ksg' ? 'ksg' : 'binned';
  const permutations = intOpt(o.permutations, INFORMATION_DEFAULTS.permutations, 1, INFORMATION_DEFAULTS.maxPermutations);
  const seed = intOpt(o.seed, INFORMATION_DEFAULTS.seed, -2147483648, 2147483647);
  const alpha = numOpt(o.alpha, INFORMATION_DEFAULTS.alpha, 0.001, 0.5);
  const ablation = modalityAblationBits(input, {
    target: targetKey,
    modalities: o.modalities ?? (metaObj ? metaObj.modalities : undefined),
    bins, binning, categorical, minSamples: o.minSamples,
    maxModalities: o.maxModalities,
  });
  if (!ablation.available) return { ...base, reason: `ablation-${ablation.reason}`, ablationReason: ablation.reason, ablation };
  const objectRows = rows.filter((r) => isObj(r));
  const modKeys = ablation.modalities.map((m) => m.key);
  const targetVals = objectRows.map((r) => r[targetKey]);
  const T = encodeSeries(targetVals, { bins, binning, categorical });
  const tCounts = new Map();
  let tValid = 0;
  let tMissing = 0;
  for (const c of T.codes) { if (c == null) { tMissing += 1; continue; } tValid += 1; tCounts.set(c, (tCounts.get(c) || 0) + 1); }
  const tent = shannonEntropy([...tCounts.values()]);
  const targetInfo = {
    key: targetKey, valid: tValid, missing: tMissing, entropyBits: tent.available ? tent.entropyBits : 0,
    entropyCorrectedBits: tent.available ? round6(tent.entropyBits + (tCounts.size - 1) / (2 * Math.max(1, tValid) * LN2)) : 0,
    categories: tCounts.size, mode: T.info.mode,
  };
  const solo = {};
  for (const m of modKeys) {
    const modVals = objectRows.map((r) => r[m]);
    const perm = permutationBiasCorrectedMI(targetVals, modVals, {
      method, bins, binning, categorical, k: o.k, permutations, seed, alpha,
      minSamples: o.minSamples, maxSamples: o.maxSamples,
    });
    solo[m] = {
      available: perm.available,
      ...(perm.available ? {} : { reason: perm.reason }),
      observedBits: perm.available ? perm.observedBits : null,
      correctedBits: perm.available ? perm.correctedBits : null,
      biasEstimateBits: perm.available ? perm.biasEstimateBits : null,
      nullMeanBits: perm.available ? perm.nullMeanBits : null,
      nullSdBits: perm.available ? perm.nullSdBits : null,
      pValue: perm.available ? perm.pValue : null,
      zScore: perm.available ? perm.zScore : null,
      significant: perm.available ? perm.significant : false,
      n: perm.available ? perm.n : (perm.estimator && perm.estimator.n) || 0,
      method,
    };
  }
  let bestSoloModality = null;
  let bestSoloCorrectedBits = 0;
  for (const m of modKeys) {
    const s = solo[m];
    if (!s.available) continue;
    if (bestSoloModality == null || s.correctedBits > bestSoloCorrectedBits) { bestSoloModality = m; bestSoloCorrectedBits = s.correctedBits; }
  }
  let noiseCeiling = null;
  let noiseCeilingBits = null;
  let ceilingGapBits = null;
  let ceilingGapCorrectedBits = null;
  let ceilingReachedPercent = null;
  let ceilingExceeded = false;
  if (ratingsInput != null) {
    noiseCeiling = estimateNoiseCeiling(ratingsInput, {
      minRaters: o.minRaters, minItems: o.minItems, bootstrap: o.bootstrap,
      bootstrapResamples: o.bootstrapResamples, bootstrapMinValid: o.bootstrapMinValid, seed,
    });
    if (noiseCeiling.available) {
      noiseCeilingBits = noiseCeiling.informationCeilingBits;
      ceilingGapBits = round6(noiseCeilingBits - ablation.fullBits);
      ceilingGapCorrectedBits = round6(noiseCeiling.informationCeilingCorrectedBits - ablation.fullBits);
      ceilingReachedPercent = noiseCeilingBits > 0 ? round6((ablation.fullBits / noiseCeilingBits) * 100) : null;
      ceilingExceeded = ceilingGapBits < -1e-9;
    }
  }
  const warnings = [];
  if (noiseCeiling && noiseCeiling.available) {
    pushWarn(warnings, 'ceiling-comparability');
    if (ceilingExceeded) pushWarn(warnings, 'ceiling-exceeded');
  }
  if (!modKeys.some((m) => solo[m].available && solo[m].significant)) pushWarn(warnings, 'no-significant-modality');
  if (method === 'ksg' && (categorical || T.info.mode === 'categorical' || ablation.modalities.some((m) => m.observedCategories <= 1))) pushWarn(warnings, 'ksg-requires-continuous-numeric');
  const summary = {
    jointBits: ablation.fullBits, jointRawBits: ablation.fullRawBits,
    bestSoloModality, bestSoloCorrectedBits: round6(bestSoloCorrectedBits),
    sumSoloBits: ablation.sumSoloBits, sumUniqueBits: ablation.sumUniqueBits,
    totalRedundancyBits: ablation.totalRedundancyBits, synergyBits: ablation.synergyBits,
    noiseCeilingBits, noiseCeilingCorrectedBits: noiseCeiling && noiseCeiling.available ? noiseCeiling.informationCeilingCorrectedBits : null,
    ceilingGapBits, ceilingGapCorrectedBits, ceilingReachedPercent, ceilingExceeded,
    topModality: ablation.topModality,
  };
  return {
    ...base, available: true, target: targetInfo, solo, ablation, ranking: ablation.ranking, topModality: ablation.topModality,
    noiseCeiling, summary, warnings,
    options: { target: targetKey, modalities: modKeys, method, bins, binning, categorical, k: method === 'ksg' ? intOpt(o.k, INFORMATION_DEFAULTS.k, INFORMATION_DEFAULTS.minK, INFORMATION_DEFAULTS.maxK) : null, permutations, seed, alpha, bootstrap: o.bootstrap !== false },
  };
}
