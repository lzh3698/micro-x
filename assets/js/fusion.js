/**
 * fusion.js — 多模态概率融合引擎（候选批次 96 / 第九十六批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“换挡 1（多模态观测）”的架构落地为可复算、可校准、可消融的离线工具：
 *  - 晚期融合（decision-level）：各模态输出状态后验 → 权重归一投票/加权对数池（log-linear，带零概率 floor）
 *    或线性意见池（linear），先验可配置；缺失模态自动跳过并在使用模态间重标定权重（平均指数=1）；
 *  - 中期融合（feature-level）：由带标签校准特征拟合逐模态对角高斯类条件模型（方差收缩+下限）→
 *    逐模态高斯对数似然 × 权重指数 + 先验 → 后验；缺失/无模型/维度不符模态显式跳过；
 *  - 模态可靠性估计：由带标签样本的后验计算准确率、真实类概率、Brier/Brier skill（相对均匀基线）、
 *    对数损失、熵、ECE、校准差距 → 可靠性 [0,1] 与建议权重（max(可靠性, 下限)）；
 *  - 冲突显式输出：逐对 Jensen–Shannon 散度（bits）加权平均、MAP 一致率、对融合 MAP 的反对权重、
 *    low/moderate/high/insufficient 等级与逐对明细；
 *  - 合成潜状态模拟器：3 状态（calm/engaged/stressed）× 4 模态（face/voice/gaze/behavior，对应 AU/语音/眼动/行为）
 *    的已知生成模型（高斯类条件特征 + 名义后验 + 逐模态缺失），用于后验校准、缺失不崩与模态消融验证；
 *  - 评测与消融：准确率、Brier/Brier skill、对数损失、ECE、平均熵；全模态/单模态/留一模态对照与唯一贡献；
 *    `evaluateFusion` 支持从校准集估计权重/拟合模型并对评测集评测。
 *
 * 零静默错误契约：
 *  - 非有限/非法/缺失后验或特征逐项跳过并计数；不扩散 NaN/Infinity；不修改入参；输出可 JSON 往返；
 *  - 退化输入（空/无有效模态/模态数不足/样本不足/缺模型/非法先验等）返回 { available:false, reason } 而不抛错；
 *  - 固定种子（mulberry32）确定性可复现；权重与阈值随结果显式输出。
 *
 * 边界声明：全部以合成生成模型/合成样本与工具链验证；生成模型的高斯独立同分布假设是理想化设定，
 * 不代表真实面部/语音/眼动/行为观测的联合分布、真实可靠性排序或真实准确率；融合后验校准只说明在该合成
 * 设定下管线自洽；真实数据、真实模态可靠性与外部校准仍待 ACC-02 合规流程。
 */

const pick = (obj, key, def) => (obj && obj[key] !== undefined ? obj[key] : def);

const BASE_CLASS_MEANS = Object.freeze({
  face: Object.freeze([-1.0, 0.2, 1.0]),
  voice: Object.freeze([-0.6, 0.0, 0.6]),
  gaze: Object.freeze([-0.45, 0.05, 0.5]),
  behavior: Object.freeze([-0.8, 0.05, 0.85]),
});
const BASE_NOISE_SD = Object.freeze({ face: 0.75, voice: 1.05, gaze: 1.15, behavior: 0.9 });
const BASE_POSTERIOR_TEMP = Object.freeze({ face: 1, voice: 1, gaze: 1, behavior: 1 });

export const FUSION_DEFAULTS = Object.freeze({
  states: Object.freeze(['calm', 'engaged', 'stressed']),
  modalities: Object.freeze(['face', 'voice', 'gaze', 'behavior']),
  mode: 'late',
  pool: 'log-linear',
  weightPolicy: 'equal',
  likelihoodFloor: 0.02,
  minWeight: 0.01,
  maxModalities: 16,
  minAvailable: 1,
  conflictLow: 0.15,
  conflictHigh: 0.4,
  eceBins: 10,
  logLossClip: 1e-9,
  minReliabilitySamples: 5,
  minClassSamples: 2,
  varianceShrinkage: 0.1,
  varianceFloor: 1e-4,
  minSamples: 2,
  maxSamples: 20000,
  samples: 600,
  seed: 20261224,
  missingRate: 0.1,
  noiseScale: 1,
  tempScale: 1,
  prior: Object.freeze([1 / 3, 1 / 3, 1 / 3]),
  classMeans: BASE_CLASS_MEANS,
  noiseSd: BASE_NOISE_SD,
  posteriorTemp: BASE_POSTERIOR_TEMP,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

const CAVEAT = '多模态概率融合引擎（晚期 log-linear/线性意见池、中期对角高斯似然融合、可靠性估计、JSD/MAP 冲突、合成潜状态模拟器与消融评测）仅以合成生成模型/合成样本与工具链验证；高斯独立同分布与名义后验是理想化设定，不代表真实面部/语音/眼动/行为观测分布、真实可靠性排序、真实读心或真实准确率；真实数据、真实模态可靠性与外部校准仍待 ACC-02。';
const ENVELOPE = { evidenceLevel: FUSION_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
const LN2 = Math.LN2;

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
const pushWarn = (warnings, text, cap = 24) => { if (warnings.length < cap && !warnings.includes(text)) warnings.push(text); };

// 确定性 PRNG（mulberry32；与 latent-state.js 同风格）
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

// ---------------------------------------------------------------------------
// 基础向量工具
// ---------------------------------------------------------------------------
function softmaxLogits(logits) {
  const n = logits.length;
  let max = -Infinity;
  for (const l of logits) if (l > max) max = l;
  if (!Number.isFinite(max)) return null;
  const out = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) { const e = Math.exp(logits[i] - max); out[i] = e; sum += e; }
  if (!(sum > 0)) return null;
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}

function normalizePosteriorVec(vec, K) {
  if (!Array.isArray(vec) || vec.length !== K) return null;
  let sum = 0;
  const out = new Array(K);
  for (let i = 0; i < K; i++) {
    const v = vec[i];
    if (!isFiniteNum(v) || v < 0) return null;
    out[i] = v;
    sum += v;
  }
  if (!(sum > 0)) return null;
  for (let i = 0; i < K; i++) out[i] /= sum;
  return out;
}

function entropyBitsOf(p) {
  let h = 0;
  for (const v of p) if (v > 0) h -= v * Math.log2(v);
  return Math.max(0, h);
}

function jsdBits(p, q) {
  const m = p.map((v, i) => (v + q[i]) / 2);
  return Math.max(0, entropyBitsOf(m) - 0.5 * (entropyBitsOf(p) + entropyBitsOf(q)));
}

function argmaxFirst(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}

function resolveStates(...candidates) {
  for (const c of candidates) {
    if (Array.isArray(c) && c.length >= 2 && c.every(isStr)) {
      const uniq = [];
      for (const s of c) { const t = s.trim(); if (!uniq.includes(t)) uniq.push(t); }
      if (uniq.length === c.length) return uniq;
    }
  }
  return [...FUSION_DEFAULTS.states];
}

function resolvePrior(input, K) {
  if (input === undefined || input === null) return new Array(K).fill(1 / K);
  if (!Array.isArray(input) || input.length !== K) return null;
  let sum = 0;
  const out = new Array(K);
  for (let i = 0; i < K; i++) {
    if (!isFiniteNum(input[i]) || input[i] < 0) return null;
    out[i] = input[i];
    sum += input[i];
  }
  if (!(sum > 0)) return null;
  return out.map((v) => v / sum);
}

function truthIndexOf(sample, states) {
  if (!isObj(sample)) return null;
  const K = states.length;
  for (const key of ['state', 'truth', 'label', 'truthIndex']) {
    if (!(key in sample)) continue;
    const v = sample[key];
    if (key === 'truthIndex' && isFiniteNum(v)) {
      const t = Math.trunc(v);
      if (t === v && t >= 0 && t < K) return t;
      return null;
    }
    if (isFiniteNum(v)) { const t = Math.trunc(v); return t === v && t >= 0 && t < K ? t : null; }
    if (typeof v === 'string') { const i = states.indexOf(v.trim()); if (i >= 0) return i; }
  }
  return null;
}

/** 从记录中提取模态后验映射：支持 {posteriors:{m: [...]|{posterior,...}}} 或 {modalities:{m: [...]|{posterior,...}}}。 */
function extractPosteriorMap(record) {
  if (!isObj(record)) return null;
  if (isObj(record.posteriors)) return record.posteriors;
  if (isObj(record.modalities)) {
    const out = {};
    for (const [k, v] of Object.entries(record.modalities)) {
      if (Array.isArray(v)) out[k] = v;
      else if (isObj(v)) out[k] = v;
      else out[k] = null;
    }
    return out;
  }
  return null;
}

function extractFeatureMap(record) {
  if (!isObj(record)) return null;
  if (isObj(record.features)) return record.features;
  if (isObj(record.modalities)) {
    const out = {};
    for (const [k, v] of Object.entries(record.modalities)) {
      if (Array.isArray(v)) out[k] = null;
      else if (isObj(v) && v.features !== undefined) out[k] = v.features;
      else out[k] = null;
    }
    return out;
  }
  return null;
}

function normalizeEntry(entry) {
  if (entry == null) return { missing: true, reason: 'missing' };
  if (Array.isArray(entry)) return { missing: false, posterior: entry, weight: undefined };
  if (isObj(entry)) {
    if (entry.available === false) return { missing: true, reason: 'missing' };
    if (entry.posterior == null) return { missing: true, reason: 'missing' };
    const w = entry.weight !== undefined ? entry.weight : entry.reliability;
    return { missing: false, posterior: entry.posterior, weight: w };
  }
  return { missing: false, posterior: entry, weight: undefined };
}

function sanitizeWeight(v, minWeight) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return { weight: 1, adjusted: true };
  if (n < minWeight) return { weight: minWeight, adjusted: true };
  return { weight: n, adjusted: false };
}

function normalizeBaseWeights(used, optsWeights, entryWeights, minWeight) {
  const n = used.length;
  const base = new Array(n);
  const adjusted = [];
  for (let i = 0; i < n; i++) {
    const name = used[i].name;
    let raw = optsWeights && optsWeights[name] !== undefined ? optsWeights[name] : entryWeights[i];
    if (raw === undefined) raw = 1;
    const s = sanitizeWeight(raw, minWeight);
    base[i] = s.weight;
    if (s.adjusted) adjusted.push(name);
  }
  let W = 0;
  for (const w of base) W += w;
  const beta = base.map((w) => w / W);
  const scale = n / W; // 平均指数 = 1；缺失模态后在使用模态间重标定
  const alpha = base.map((w) => w * scale);
  return { base, beta, alpha, scale, adjusted };
}

function vecToFeatures(v, dim) {
  let arr;
  if (isFiniteNum(v)) arr = [v];
  else if (Array.isArray(v)) arr = v;
  else return null;
  if (!arr.length) return null;
  if (dim != null && arr.length !== dim) return null;
  for (const x of arr) if (!isFiniteNum(x)) return null;
  return arr;
}

// ---------------------------------------------------------------------------
// 后验质量指标 / 校准
// ---------------------------------------------------------------------------
function eceOf(confidences, corrects, bins) {
  const n = confidences.length;
  const cnt = new Array(bins).fill(0);
  const confSum = new Array(bins).fill(0);
  const accSum = new Array(bins).fill(0);
  for (let i = 0; i < n; i++) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(confidences[i] * bins)));
    cnt[idx] += 1;
    confSum[idx] += confidences[i];
    accSum[idx] += corrects[i] ? 1 : 0;
  }
  let ece = 0;
  const table = [];
  for (let b = 0; b < bins; b++) {
    if (cnt[b] === 0) continue;
    const acc = accSum[b] / cnt[b];
    const conf = confSum[b] / cnt[b];
    ece += (cnt[b] / n) * Math.abs(acc - conf);
    table.push({ bin: b, n: cnt[b], accuracy: round6(acc), confidence: round6(conf), gap: round6(acc - conf) });
  }
  return { ece, table };
}

function computePosteriorMetrics(posteriors, truths, states, opts = {}) {
  const n = posteriors.length;
  const K = states.length;
  const bins = intOpt(opts.eceBins, FUSION_DEFAULTS.eceBins, 2, 50);
  const clip = numOpt(opts.logLossClip, FUSION_DEFAULTS.logLossClip, 1e-15, 1e-3);
  let hits = 0;
  let trueProbSum = 0;
  let confSum = 0;
  let brierSum = 0;
  let logLossSum = 0;
  let entropySum = 0;
  const confs = new Array(n);
  const corrects = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = posteriors[i];
    const truth = truths[i];
    const m = argmaxFirst(p);
    const hit = m === truth;
    if (hit) hits += 1;
    trueProbSum += p[truth];
    confSum += p[m];
    let b = 0;
    for (let k = 0; k < K; k++) { const d = p[k] - (k === truth ? 1 : 0); b += d * d; }
    brierSum += b;
    logLossSum += -Math.log(Math.max(p[truth], clip));
    entropySum += entropyBitsOf(p);
    confs[i] = p[m];
    corrects[i] = hit;
  }
  const accuracy = hits / n;
  const meanConfidence = confSum / n;
  const brier = brierSum / n;
  const brierBaseline = 1 - 1 / K;
  const { ece, table } = eceOf(confs, corrects, bins);
  return {
    n, accuracy: round6(accuracy), meanTrueProb: round6(trueProbSum / n), meanConfidence: round6(meanConfidence),
    calibrationGap: round6(meanConfidence - accuracy), brier: round6(brier), brierBaseline: round6(brierBaseline),
    brierSkill: round6(1 - brier / brierBaseline), logLoss: round6(logLossSum / n), entropyBits: round6(entropySum / n),
    ece: round6(ece), eceBins: bins, eceTable: table,
  };
}

/**
 * fusionMetrics(pairs, opts) — 对若干 {posterior, truth|state|truthIndex} 计算融合后验指标。
 * 返回 accuracy、meanTrueProb、meanConfidence、calibrationGap(=meanConfidence−accuracy)、
 * brier / brierBaseline(=1−1/K) / brierSkill、logLoss(nats, clip 下限)、平均后验 entropyBits、ECE(等宽置信分箱)。
 * 非法对逐条跳过并计入 skipped；无有效对 → available:false reason:'no-valid-samples'。
 */
export function fusionMetrics(pairs, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-fusion-metrics', available: false, ...ENVELOPE };
  if (!Array.isArray(pairs)) return { ...base, reason: 'invalid-input' };
  const states = resolveStates(o.states);
  const K = states.length;
  const posteriors = [];
  const truths = [];
  let skipped = 0;
  for (const item of pairs) {
    if (!isObj(item)) { skipped += 1; continue; }
    const t = truthIndexOf(item, states);
    const p = normalizePosteriorVec(item.posterior, K);
    if (t == null || p == null) { skipped += 1; continue; }
    posteriors.push(p);
    truths.push(t);
  }
  if (posteriors.length === 0) return { ...base, reason: 'no-valid-samples', skipped, states, K };
  const m = computePosteriorMetrics(posteriors, truths, states, o);
  const warnings = [];
  if (m.n < 20) pushWarn(warnings, 'small-sample');
  return { ...base, available: true, states, K, skipped, ...m, warnings };
}

/**
 * estimateModalityReliability(samples, opts) — 由带标签样本估计逐模态可靠性。
 * samples: 数组或 {samples}/{rows}；每项 { state|truth|label|truthIndex, posteriors:{m:[...]} 或 modalities:{m:[...]|{posterior}} }。
 * opts: states、modalities（默认取样本中出现过的全部模态）、minSamples(默认 5)、minWeight(默认 0.01)、eceBins、logLossClip。
 * 逐模态：准确率、真实类概率、平均置信度、calibrationGap、Brier/Brier skill（相对均匀基线）、对数损失、平均熵、ECE；
 * reliability = clamp(Brier skill, 0, 1)；suggestedWeights[m] = max(reliability, minWeight)。缺失与非法后验分别计数。
 * 退化：invalid-samples/empty-input/no-valid-samples/no-valid-modalities；单模态样本不足时该模态 available:false reason 保留。
 */
export function estimateModalityReliability(samples, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-modality-reliability', available: false, ...ENVELOPE };
  let rows = null;
  if (Array.isArray(samples)) rows = samples;
  else if (isObj(samples) && Array.isArray(samples.samples)) rows = samples.samples;
  else if (isObj(samples) && Array.isArray(samples.rows)) rows = samples.rows;
  if (!rows) return { ...base, reason: 'invalid-samples' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const states = resolveStates(o.states, isObj(samples) ? samples.states : undefined);
  const K = states.length;
  const minSamples = intOpt(o.minSamples, FUSION_DEFAULTS.minReliabilitySamples, 2, 1000000);
  const minWeight = numOpt(o.minWeight, FUSION_DEFAULTS.minWeight, 1e-6, 1);
  const validObjects = rows.filter(isObj);
  if (validObjects.length === 0) return { ...base, reason: 'invalid-samples' };
  let modNames = Array.isArray(o.modalities) ? o.modalities.filter(isStr).map((s) => s.trim()) : null;
  if (!modNames || modNames.length === 0) {
    const set = [];
    for (const r of validObjects) {
      const map = extractPosteriorMap(r);
      if (!map) continue;
      for (const k of Object.keys(map)) if (!set.includes(k)) set.push(k);
    }
    modNames = set;
  }
  modNames = [...new Set(modNames)];
  if (modNames.length === 0) return { ...base, reason: 'no-valid-modalities', states, K, nSamples: rows.length };
  const maxMod = intOpt(o.maxModalities, FUSION_DEFAULTS.maxModalities, 1, 64);
  if (modNames.length > maxMod) return { ...base, reason: 'too-many-modalities', states, K, modalities: modNames.length, maxModalities: maxMod };

  // 预提取每行的真实标签与后验映射
  const prepared = [];
  for (const r of rows) {
    if (!isObj(r)) continue;
    const truth = truthIndexOf(r, states);
    if (truth == null) continue;
    const map = extractPosteriorMap(r);
    if (!map) continue;
    prepared.push({ truth, map });
  }
  if (prepared.length === 0) return { ...base, reason: 'no-valid-samples', states, K, nSamples: rows.length };

  const modalities = {};
  const availableNames = [];
  for (const name of modNames) {
    const posts = [];
    const truths = [];
    let missing = 0;
    let invalid = 0;
    for (const s of prepared) {
      const entry = normalizeEntry(s.map[name]);
      if (entry.missing) { missing += 1; continue; }
      const p = normalizePosteriorVec(entry.posterior, K);
      if (!p) { invalid += 1; continue; }
      posts.push(p);
      truths.push(s.truth);
    }
    if (posts.length === 0) {
      modalities[name] = { available: false, reason: 'no-valid-samples', n: 0, missing, invalid, states, K };
      continue;
    }
    if (posts.length < minSamples) {
      modalities[name] = { available: false, reason: 'too-few-samples', n: posts.length, missing, invalid, minSamples, states, K };
      continue;
    }
    const m = computePosteriorMetrics(posts, truths, states, o);
    const reliability = clamp(m.brierSkill, 0, 1);
    modalities[name] = {
      available: true, states, K, n: m.n, missing, invalid, accuracy: m.accuracy, meanTrueProb: m.meanTrueProb,
      meanConfidence: m.meanConfidence, calibrationGap: m.calibrationGap, brier: m.brier, brierBaseline: m.brierBaseline,
      brierSkill: m.brierSkill, reliability: round6(reliability), logLoss: m.logLoss, entropyBits: m.entropyBits,
      ece: m.ece, suggestedWeight: round6(Math.max(reliability, minWeight)), warnings: m.n < 20 ? ['small-sample'] : [],
    };
    availableNames.push(name);
  }
  if (availableNames.length === 0) {
    return { ...base, reason: 'no-valid-modalities', states, K, nSamples: rows.length, modalities, ranking: [], suggestedWeights: {} };
  }
  const ranking = availableNames.slice().sort((a, b) => (modalities[b].reliability - modalities[a].reliability) || (modalities[b].accuracy - modalities[a].accuracy) || a.localeCompare(b));
  const suggestedWeights = {};
  for (const name of ranking) suggestedWeights[name] = modalities[name].suggestedWeight;
  return {
    ...base, available: true, states, K, nSamples: rows.length, nValidTruth: prepared.length, modalities, ranking, suggestedWeights,
    options: { minSamples, minWeight, eceBins: intOpt(o.eceBins, FUSION_DEFAULTS.eceBins, 2, 50) },
  };
}

// ---------------------------------------------------------------------------
// 冲突显式输出
// ---------------------------------------------------------------------------
/**
 * detectFusionConflict(input, opts) — 模态间冲突。
 * input: { posteriors:{m:[...]|{posterior}}, weights?, states?, priors? } 或 { modalities:{...} }；
 *        opts.fusedPosterior/opts.fusedMap 可传入融合后验（不传则用权重线性平均的 MAP）。
 * 输出：逐对 JSD(bits) 与加权平均 conflictBits、normalizedConflict=conflictBits/log2(K)（截断 [0,1]）、
 *       MAP 一致率 mapDisagreementRate、对融合 MAP 的 voteShareForFusedMap/oppositionWeight/opposingModalities、
 *       等级 level：low(<conflictLow) / moderate([low,high)) / high(>=high)；仅 1 个有效模态 → 'insufficient'。
 * 缺失/非法模态排除；无有效模态 → available:false reason:'no-available-modalities'。
 */
export function detectFusionConflict(input, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-fusion-conflict', available: false, ...ENVELOPE };
  if (!isObj(input)) return { ...base, reason: 'invalid-input' };
  const states = resolveStates(pick(o, 'states', undefined), input.states);
  const K = states.length;
  const source = isObj(input.posteriors) ? input.posteriors : (isObj(input.modalities) ? input.modalities : null);
  if (!source) return { ...base, reason: 'invalid-input' };
  const minWeight = numOpt(o.minWeight, FUSION_DEFAULTS.minWeight, 1e-6, 1);
  const low = numOpt(o.conflictLow, FUSION_DEFAULTS.conflictLow, 0, 1);
  const high = Math.max(low, numOpt(o.conflictHigh, FUSION_DEFAULTS.conflictHigh, 0, 1));
  const maxMod = intOpt(o.maxModalities, FUSION_DEFAULTS.maxModalities, 1, 64);
  const names = Object.keys(source);
  if (names.length > maxMod) return { ...base, reason: 'too-many-modalities', modalities: names.length, maxModalities: maxMod };
  const entries = [];
  const missingModalities = [];
  const excludedModalities = [];
  for (const name of names) {
    const entry = normalizeEntry(source[name]);
    if (entry.missing) { missingModalities.push(name); continue; }
    const p = normalizePosteriorVec(entry.posterior, K);
    if (!p) { excludedModalities.push({ modality: name, reason: 'invalid-posterior' }); continue; }
    let rawW = o.weights && o.weights[name] !== undefined ? o.weights[name] : entry.weight;
    const s = sanitizeWeight(rawW === undefined ? 1 : rawW, minWeight);
    entries.push({ name, p, w: s.weight });
  }
  if (entries.length === 0) return { ...base, reason: 'no-available-modalities', states, K, missingModalities, excludedModalities };
  const totalW = entries.reduce((a, e) => a + e.w, 0);
  const perModality = entries.map((e) => {
    const m = argmaxFirst(e.p);
    return { modality: e.name, map: states[m], mapIndex: m, topProb: round6(e.p[m]), entropyBits: round6(entropyBitsOf(e.p)), weight: round6(e.w), weightNorm: round6(e.w / totalW) };
  });
  // 融合 MAP 参照：优先使用显式传入的融合后验，否则用加权平均（线性意见池）
  let fusedPosterior = null;
  if (Array.isArray(o.fusedPosterior)) fusedPosterior = normalizePosteriorVec(o.fusedPosterior, K);
  if (!fusedPosterior) {
    const mix = new Array(K).fill(0);
    for (const e of entries) for (let k = 0; k < K; k++) mix[k] += (e.w / totalW) * e.p[k];
    fusedPosterior = mix;
  }
  const fusedMapIndex = argmaxFirst(fusedPosterior);
  const fusedMap = states[fusedMapIndex];
  let voteShare = 0;
  const opposing = [];
  for (const e of entries) {
    if (states[argmaxFirst(e.p)] === fusedMap) voteShare += e.w / totalW;
    else opposing.push(e.name);
  }
  const jsdPairs = [];
  let pairWeightTotal = 0;
  let pairWeightedSum = 0;
  let pairWeightAgree = 0;
  let maxJsd = 0;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      const jbits = jsdBits(a.p, b.p);
      const wp = a.w * b.w;
      const agree = states[argmaxFirst(a.p)] === states[argmaxFirst(b.p)];
      pairWeightTotal += wp;
      pairWeightedSum += wp * jbits;
      if (agree) pairWeightAgree += wp;
      if (jbits > maxJsd) maxJsd = jbits;
      jsdPairs.push({ a: a.name, b: b.name, jsdBits: round6(jbits), normalized: round6(K > 1 ? jbits / Math.log2(K) : 0), mapAgree: agree });
    }
  }
  const conflictBits = pairWeightTotal > 0 ? pairWeightedSum / pairWeightTotal : 0;
  const mapAgreementRate = pairWeightTotal > 0 ? pairWeightAgree / pairWeightTotal : 1;
  const normalizedConflict = K > 1 ? clamp(conflictBits / Math.log2(K), 0, 1) : 0;
  const warnings = [];
  let level;
  if (entries.length < 2) {
    level = 'insufficient';
    pushWarn(warnings, 'single-modality-conflict-unassessed');
  } else if (normalizedConflict >= high) level = 'high';
  else if (normalizedConflict >= low) level = 'moderate';
  else level = 'low';
  for (const m of missingModalities) pushWarn(warnings, 'missing-modality-skipped');
  for (const ex of excludedModalities) pushWarn(warnings, 'invalid-modality-excluded');
  return {
    ...base, available: true, states, K, level, conflictBits: round6(conflictBits), normalizedConflict: round6(normalizedConflict),
    maxPairwiseJsDBits: round6(maxJsd), jsdPairs,
    mapDisagreementRate: round6(1 - mapAgreementRate),
    agreement: {
      modalities: entries.map((e) => e.name), fusedMap, fusedMapIndex,
      voteShareForFusedMap: round6(voteShare), oppositionWeight: round6(1 - voteShare), opposingModalities: opposing,
      mapAgreementRate: round6(mapAgreementRate), perModality,
    },
    thresholds: { low, high }, missingModalities, excludedModalities, warnings,
  };
}

// ---------------------------------------------------------------------------
// 晚期融合（后验层）
// ---------------------------------------------------------------------------
/**
 * fuseLate(input, opts) — 晚期融合：各模态状态后验 → 融合后验 + 冲突。
 * input: { posteriors:{m: [...]|{posterior,weight?,reliability?,available?}}, prior?, states? } 或 { modalities:{...} }。
 * opts: pool('log-linear' 默认 | 'linear')、weights(模态名→正权重，默认取条目 reliability/weight，否则 1)、
 *       prior(长度=状态数、非负、和>0；缺省均匀)、states、likelihoodFloor(默认 0.02)、minAvailable(默认 1)、
 *       conflictLow/conflictHigh、minWeight(默认 0.01)。
 * 权重：base w_m（缺失模态跳过）→ β_m=w_m/Σw（冲突/线性池）、平均指数为 1 的 α_m=β_m·nUsed（对数池）：
 *   log P(s) ∝ log prior(s) + Σ_m α_m·log(max(p_m(s), floor))；缺失模态后重标定，仅剩 1 个模态时 α=1。
 *   linear: P(s) ∝ prior(s)·Σ_m β_m·p_m(s)。
 * 返回 available:false：invalid-input/invalid-prior/no-available-modalities/insufficient-modalities。
 */
export function fuseLate(input, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-multimodal-fusion', available: false, mode: 'late', ...ENVELOPE };
  if (!isObj(input)) return { ...base, reason: 'invalid-input' };
  const states = resolveStates(pick(o, 'states', undefined), input.states);
  const K = states.length;
  const source = isObj(input.posteriors) ? input.posteriors : (isObj(input.modalities) ? input.modalities : null);
  if (!source) return { ...base, reason: 'invalid-input' };
  const prior = resolvePrior(pick(o, 'prior', pick(input, 'prior', undefined)), K);
  if (!prior) return { ...base, reason: 'invalid-prior', states, K };
  const names = Object.keys(source);
  const maxMod = intOpt(o.maxModalities, FUSION_DEFAULTS.maxModalities, 1, 64);
  if (names.length > maxMod) return { ...base, reason: 'too-many-modalities', states, K, modalities: names.length, maxModalities: maxMod };
  const floor = numOpt(o.likelihoodFloor, FUSION_DEFAULTS.likelihoodFloor, 1e-12, 0.5);
  const minWeight = numOpt(o.minWeight, FUSION_DEFAULTS.minWeight, 1e-6, 1);
  const minAvailable = intOpt(o.minAvailable, FUSION_DEFAULTS.minAvailable, 1, 64);
  const pool = o.pool === 'linear' ? 'linear' : 'log-linear';
  const used = [];
  const entryWeights = [];
  const missingModalities = [];
  const excludedModalities = [];
  for (const name of names) {
    const entry = normalizeEntry(source[name]);
    if (entry.missing) { missingModalities.push(name); continue; }
    const p = normalizePosteriorVec(entry.posterior, K);
    if (!p) { excludedModalities.push({ modality: name, reason: 'invalid-posterior' }); continue; }
    used.push({ name, p });
    entryWeights.push(entry.weight);
  }
  if (used.length === 0) return { ...base, reason: 'no-available-modalities', states, K, pool, prior, missingModalities, excludedModalities };
  if (used.length < minAvailable) return { ...base, reason: 'insufficient-modalities', states, K, pool, prior, usedModalities: used.map((u) => u.name), availableCount: used.length, minAvailable, missingModalities, excludedModalities };
  const usedNames = used.map((u) => u.name);
  const nw = normalizeBaseWeights(used, o.weights, entryWeights, minWeight);
  const warnings = [];
  for (const m of nw.adjusted) pushWarn(warnings, `weight-adjusted:${m}`);
  if (missingModalities.length) pushWarn(warnings, 'missing-modality-skipped');
  if (excludedModalities.length) pushWarn(warnings, 'invalid-modality-excluded');
  let posterior;
  if (pool === 'linear') {
    const mix = new Array(K).fill(0);
    for (let i = 0; i < used.length; i++) for (let k = 0; k < K; k++) mix[k] += nw.beta[i] * used[i].p[k];
    const logits = [];
    for (let k = 0; k < K; k++) logits.push(Math.log(prior[k]) + Math.log(Math.max(mix[k], 1e-300)));
    posterior = softmaxLogits(logits);
  } else {
    const logits = new Array(K).fill(0);
    for (let k = 0; k < K; k++) logits[k] = Math.log(prior[k]);
    for (let i = 0; i < used.length; i++) {
      for (let k = 0; k < K; k++) logits[k] += nw.alpha[i] * Math.log(Math.max(used[i].p[k], floor));
    }
    posterior = softmaxLogits(logits);
  }
  if (!posterior) return { ...base, reason: 'fusion-failed', states, K, pool, prior };
  const mapIndex = argmaxFirst(posterior);
  const sorted = posterior.slice().sort((a, b) => b - a);
  const h = entropyBitsOf(posterior);
  const weightsBase = {};
  const weightsNorm = {};
  const exponents = {};
  usedNames.forEach((name, i) => { weightsBase[name] = round6(nw.base[i]); weightsNorm[name] = round6(nw.beta[i]); exponents[name] = round6(nw.alpha[i]); });
  const conflict = detectFusionConflict(
    { posteriors: Object.fromEntries(used.map((u) => [u.name, u.p])), states },
    { weights: Object.fromEntries(usedNames.map((name, i) => [name, nw.base[i]])), states, fusedPosterior: posterior, conflictLow: o.conflictLow, conflictHigh: o.conflictHigh, minWeight },
  );
  return {
    ...base, available: true, states, K, pool, prior: prior.map(round6), priorIncluded: true,
    posterior: posterior.map(round6), map: states[mapIndex], mapIndex, topProb: round6(posterior[mapIndex]),
    margin: round6(sorted[0] - sorted[1]), entropyBits: round6(h), normalizedEntropy: round6(h / Math.log2(K)),
    confidence: round6(1 - h / Math.log2(K)), usedModalities: usedNames, missingModalities, excludedModalities,
    weightsBase, weightsNorm, exponents, exponentScale: round6(nw.scale), effectiveModalities: used.length,
    likelihoodFloor: floor, conflict, warnings,
  };
}

// ---------------------------------------------------------------------------
// 中期融合（特征/似然层，对角高斯）
// ---------------------------------------------------------------------------
function gaussianLogLikelihood(vec, mean, variance) {
  const d = vec.length;
  let ll = 0;
  for (let j = 0; j < d; j++) {
    const v = variance[j];
    const diff = vec[j] - mean[j];
    ll += -0.5 * (Math.log(2 * Math.PI * v) + (diff * diff) / v);
  }
  return ll;
}

function extractCalibrationRows(calibration) {
  if (Array.isArray(calibration)) return calibration;
  if (isObj(calibration) && Array.isArray(calibration.rows)) return calibration.rows;
  if (isObj(calibration) && Array.isArray(calibration.samples)) return calibration.samples;
  return null;
}

/**
 * fitFusionModels(calibration, opts) — 由带标签特征拟合逐模态对角高斯类条件模型（中期融合用）。
 * calibration: 行数组或 {rows}/{samples}；每项 { state|truth|label|truthIndex, features:{m: number|[number...]} }。
 * opts: states、modalities(默认样本中出现的特征键)、prior(评估可靠性用；默认均匀)、varianceShrinkage(默认 0.1)、
 *       varianceFloor(默认 1e-4)、minClassSamples(默认 2)、minWeight、eceBins、logLossClip。
 * 每类每维：均值、样本方差；方差向类内合并方差收缩：(1−λ)·var_c + λ·pooledVar，再取 max(·, floor)。
 * 用拟合模型在训练校准行上计算后验质量（均匀先验或 opts.prior）→ reliability=clamp(Brier skill,0,1)（样本内，告警 in-sample-reliability）。
 * 返回 { available, states, K, modalities:{m:{available, reason?, featureDim, means, variances, pooledVariance, counts, classPriors, reliability, accuracy, ...}}, ranking, suggestedWeights, ... }。
 */
export function fitFusionModels(calibration, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-fusion-models', available: false, ...ENVELOPE };
  const rows = extractCalibrationRows(calibration);
  if (!rows) return { ...base, reason: 'invalid-calibration' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const states = resolveStates(pick(o, 'states', undefined), isObj(calibration) ? calibration.states : undefined);
  const K = states.length;
  const prior = resolvePrior(o.prior, K);
  if (!prior) return { ...base, reason: 'invalid-prior', states, K };
  const minClassSamples = intOpt(o.minClassSamples, FUSION_DEFAULTS.minClassSamples, 1, 10000);
  const shrinkage = numOpt(o.varianceShrinkage, FUSION_DEFAULTS.varianceShrinkage, 0, 0.95);
  const floor = numOpt(o.varianceFloor, FUSION_DEFAULTS.varianceFloor, 1e-12, 1);
  const minWeight = numOpt(o.minWeight, FUSION_DEFAULTS.minWeight, 1e-6, 1);
  const validObjects = rows.filter(isObj);
  if (validObjects.length === 0) return { ...base, reason: 'invalid-calibration', states, K };
  let modNames = Array.isArray(o.modalities) ? o.modalities.filter(isStr).map((s) => s.trim()) : null;
  if (!modNames || modNames.length === 0) {
    const set = [];
    for (const r of validObjects) {
      const fm = extractFeatureMap(r);
      if (!fm) continue;
      for (const k of Object.keys(fm)) if (!set.includes(k)) set.push(k);
    }
    modNames = set;
  }
  modNames = [...new Set(modNames)];
  if (modNames.length === 0) return { ...base, reason: 'no-features', states, K };
  const maxMod = intOpt(o.maxModalities, FUSION_DEFAULTS.maxModalities, 1, 64);
  if (modNames.length > maxMod) return { ...base, reason: 'too-many-modalities', states, K, modalities: modNames.length, maxModalities: maxMod };
  const prepared = [];
  for (const r of rows) {
    if (!isObj(r)) continue;
    const truth = truthIndexOf(r, states);
    if (truth == null) continue;
    const fm = extractFeatureMap(r);
    if (!fm) continue;
    prepared.push({ truth, fm });
  }
  if (prepared.length === 0) return { ...base, reason: 'no-valid-samples', states, K };

  const modalities = {};
  const availableNames = [];
  for (const name of modNames) {
    let dim = null;
    let missing = 0;
    let invalid = 0;
    const samples = [];
    for (const s of prepared) {
      const raw = s.fm[name];
      if (raw == null) { missing += 1; continue; }
      const vec = vecToFeatures(raw, dim);
      if (!vec) { invalid += 1; continue; }
      if (dim == null) dim = vec.length;
      samples.push({ truth: s.truth, vec });
    }
    const counts = new Array(K).fill(0);
    for (const s of samples) counts[s.truth] += 1;
    if (samples.length === 0) {
      modalities[name] = { available: false, reason: 'no-valid-samples', n: 0, missing, invalid, states, K };
      continue;
    }
    const missingClasses = [];
    for (let c = 0; c < K; c++) if (counts[c] < minClassSamples) missingClasses.push(c);
    if (missingClasses.length > 0) {
      modalities[name] = { available: false, reason: 'insufficient-class-samples', n: samples.length, counts, missingClasses, minClassSamples, missing, invalid, states, K };
      continue;
    }
    const means = [];
    const variances = [];
    const pooledNum = new Array(dim).fill(0);
    let pooledDen = 0;
    for (let c = 0; c < K; c++) {
      const rowsC = samples.filter((s) => s.truth === c);
      const mean = new Array(dim).fill(0);
      for (const s of rowsC) for (let d = 0; d < dim; d++) mean[d] += s.vec[d];
      for (let d = 0; d < dim; d++) mean[d] /= rowsC.length;
      const variance = new Array(dim).fill(0);
      for (const s of rowsC) for (let d = 0; d < dim; d++) { const diff = s.vec[d] - mean[d]; variance[d] += diff * diff; }
      for (let d = 0; d < dim; d++) { variance[d] /= (rowsC.length - 1); pooledNum[d] += (rowsC.length - 1) * variance[d]; }
      pooledDen += (rowsC.length - 1);
      means.push(mean);
      variances.push(variance);
    }
    const pooledVariance = pooledNum.map((v) => v / Math.max(1, pooledDen));
    const finalVariances = variances.map((vc) => vc.map((v, d) => Math.max(floor, (1 - shrinkage) * v + shrinkage * pooledVariance[d])));
    // 样本内后验质量（校准可靠性）
    const posts = [];
    const truths = [];
    for (const s of samples) {
      const logits = new Array(K);
      for (let c = 0; c < K; c++) logits[c] = Math.log(prior[c]) + gaussianLogLikelihood(s.vec, means[c], finalVariances[c]);
      const p = softmaxLogits(logits);
      if (p) { posts.push(p); truths.push(s.truth); }
    }
    const m = computePosteriorMetrics(posts, truths, states, o);
    const reliability = clamp(m.brierSkill, 0, 1);
    modalities[name] = {
      available: true, modality: name, states, K, featureDim: dim, means: means.map((r) => r.map(round6)),
      variances: finalVariances.map((r) => r.map(round6)), pooledVariance: pooledVariance.map(round6),
      counts, classPriors: counts.map((c) => round6(c / samples.length)), n: samples.length, missing, invalid,
      reliability: round6(reliability), accuracy: m.accuracy, meanTrueProb: m.meanTrueProb, meanConfidence: m.meanConfidence,
      calibrationGap: m.calibrationGap, brier: m.brier, brierBaseline: m.brierBaseline, brierSkill: m.brierSkill,
      logLoss: m.logLoss, entropyBits: m.entropyBits, ece: m.ece,
      suggestedWeight: round6(Math.max(reliability, minWeight)),
      warnings: ['in-sample-reliability', ...(m.n < 20 ? ['small-sample'] : [])],
    };
    availableNames.push(name);
  }
  if (availableNames.length === 0) {
    return { ...base, reason: 'no-valid-modalities', states, K, nRows: rows.length, nValidTruth: prepared.length, modalities, ranking: [], suggestedWeights: {} };
  }
  const ranking = availableNames.slice().sort((a, b) => (modalities[b].reliability - modalities[a].reliability) || (modalities[b].accuracy - modalities[a].accuracy) || a.localeCompare(b));
  const suggestedWeights = {};
  for (const name of ranking) suggestedWeights[name] = modalities[name].suggestedWeight;
  return {
    ...base, available: true, states, K, nRows: rows.length, nValidTruth: prepared.length, prior: prior.map(round6),
    modalities, ranking, suggestedWeights,
    options: { minClassSamples, varianceShrinkage: shrinkage, varianceFloor: floor, minWeight, eceBins: intOpt(o.eceBins, FUSION_DEFAULTS.eceBins, 2, 50) },
  };
}

function resolveModelMap(models) {
  if (!isObj(models)) return null;
  if (isObj(models.modalities)) return models.modalities;
  return models;
}

/**
 * fuseIntermediate(input, opts) — 中期融合：特征经逐模态对角高斯模型 → 对数似然 → 加权对数池 + 先验 → 后验 + 冲突。
 * input: { features:{m: number|[number...]|null}, prior?, states? }。
 * opts: models（fitFusionModels 结果或其 modalities 映射，必需）、weights(默认取各模型 reliability)、prior、states、
 *       minAvailable(默认 1)、conflictLow/conflictHigh、minWeight。
 * 逐模态：ll_c = −0.5·Σ_d[ln(2π·var_cd) + (x_d−mean_cd)²/var_cd]；局部后验 softmax(log prior + ll) 用于冲突；
 * 融合 logits_c = log prior_c + Σ_m α_m·ll_mc（α 规则同 fuseLate：Σα=使用模态数）；仅剩 1 个模态时即该模态局部后验。
 * 跳过：缺失(features[m]==null)、model-unavailable、feature-dim-mismatch、invalid-features；无可用 → no-available-modalities；
 *      缺模型 → no-models；缺失/非法先验 → invalid-prior。
 */
export function fuseIntermediate(input, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-multimodal-fusion', available: false, mode: 'intermediate', ...ENVELOPE };
  if (!isObj(input)) return { ...base, reason: 'invalid-input' };
  const features = isObj(input.features) ? input.features : null;
  if (!features) return { ...base, reason: 'invalid-input' };
  const models = resolveModelMap(o.models);
  if (!models) return { ...base, reason: 'no-models' };
  const modelNames = Object.keys(models);
  if (modelNames.length === 0) return { ...base, reason: 'no-models' };
  const firstAvail = modelNames.map((k) => models[k]).find((m) => isObj(m) && m.available !== false && Array.isArray(m.states));
  const states = resolveStates(pick(o, 'states', undefined), input.states, firstAvail ? firstAvail.states : undefined);
  const K = states.length;
  const prior = resolvePrior(pick(o, 'prior', pick(input, 'prior', undefined)), K);
  if (!prior) return { ...base, reason: 'invalid-prior', states, K };
  const minWeight = numOpt(o.minWeight, FUSION_DEFAULTS.minWeight, 1e-6, 1);
  const minAvailable = intOpt(o.minAvailable, FUSION_DEFAULTS.minAvailable, 1, 64);
  const maxMod = intOpt(o.maxModalities, FUSION_DEFAULTS.maxModalities, 1, 64);
  if (modelNames.length > maxMod) return { ...base, reason: 'too-many-modalities', states, K, modalities: modelNames.length, maxModalities: maxMod };
  const missingModalities = [];
  const excludedModalities = [];
  const used = [];
  const entryWeights = [];
  for (const name of modelNames) {
    const model = models[name];
    const raw = features[name];
    if (raw == null) { missingModalities.push(name); continue; }
    if (!isObj(model) || model.available === false || !Array.isArray(model.means) || !Array.isArray(model.variances)) {
      excludedModalities.push({ modality: name, reason: 'model-unavailable' });
      continue;
    }
    if (!Array.isArray(model.states) || model.states.length !== K || model.states.some((s, i) => s !== states[i]) || model.means.length !== K || model.variances.length !== K) {
      excludedModalities.push({ modality: name, reason: 'model-states-mismatch' });
      continue;
    }
    const dim = Array.isArray(model.means[0]) ? model.means[0].length : 0;
    const vec = vecToFeatures(raw, dim || null);
    if (!vec || !dim) { excludedModalities.push({ modality: name, reason: 'invalid-features' }); continue; }
    const ll = new Array(K);
    let ok = true;
    for (let c = 0; c < K; c++) {
      const mean = model.means[c];
      const variance = model.variances[c];
      if (!Array.isArray(mean) || !Array.isArray(variance) || mean.length !== dim || variance.length !== dim || !variance.every((v) => isFiniteNum(v) && v > 0) || !mean.every(isFiniteNum)) { ok = false; break; }
      ll[c] = gaussianLogLikelihood(vec, mean, variance);
    }
    if (!ok) { excludedModalities.push({ modality: name, reason: 'invalid-model' }); continue; }
    const localLogits = ll.map((l, c) => Math.log(prior[c]) + l);
    const localPosterior = softmaxLogits(localLogits);
    if (!localPosterior) { excludedModalities.push({ modality: name, reason: 'invalid-model' }); continue; }
    const rawW = o.weights && o.weights[name] !== undefined ? o.weights[name] : (model.reliability !== undefined ? model.reliability : 1);
    const s = sanitizeWeight(rawW, minWeight);
    used.push({ name, ll, localPosterior, model, weightAdjusted: s.adjusted });
    entryWeights.push(s.weight);
  }
  if (used.length === 0) return { ...base, reason: 'no-available-modalities', states, K, prior, missingModalities, excludedModalities };
  if (used.length < minAvailable) return { ...base, reason: 'insufficient-modalities', states, K, prior, usedModalities: used.map((u) => u.name), availableCount: used.length, minAvailable, missingModalities, excludedModalities };
  const usedNames = used.map((u) => u.name);
  const nw = normalizeBaseWeights(used, o.weights, entryWeights, minWeight);
  const warnings = [];
  for (const m of nw.adjusted) pushWarn(warnings, `weight-adjusted:${m}`);
  if (missingModalities.length) pushWarn(warnings, 'missing-modality-skipped');
  if (excludedModalities.length) pushWarn(warnings, 'invalid-modality-excluded');
  const logits = new Array(K).fill(0);
  for (let c = 0; c < K; c++) logits[c] = Math.log(prior[c]);
  for (let i = 0; i < used.length; i++) for (let c = 0; c < K; c++) logits[c] += nw.alpha[i] * used[i].ll[c];
  const posterior = softmaxLogits(logits);
  if (!posterior) return { ...base, reason: 'fusion-failed', states, K, prior };
  const mapIndex = argmaxFirst(posterior);
  const sorted = posterior.slice().sort((a, b) => b - a);
  const h = entropyBitsOf(posterior);
  const modalityEvidence = {};
  const weightsBase = {};
  const weightsNorm = {};
  const exponents = {};
  usedNames.forEach((name, i) => {
    const u = used[i];
    const lm = argmaxFirst(u.localPosterior);
    modalityEvidence[name] = {
      logLikelihoods: u.ll.map(round6), localPosterior: u.localPosterior.map(round6), localMap: states[lm],
      localTopProb: round6(u.localPosterior[lm]), localEntropyBits: round6(entropyBitsOf(u.localPosterior)),
      featureDim: u.model.featureDim, modelReliability: round6(u.model.reliability || 0),
    };
    weightsBase[name] = round6(nw.base[i]);
    weightsNorm[name] = round6(nw.beta[i]);
    exponents[name] = round6(nw.alpha[i]);
  });
  const conflict = detectFusionConflict(
    { posteriors: Object.fromEntries(used.map((u) => [u.name, u.localPosterior])), states },
    { weights: Object.fromEntries(usedNames.map((name, i) => [name, nw.base[i]])), states, fusedPosterior: posterior, conflictLow: o.conflictLow, conflictHigh: o.conflictHigh, minWeight },
  );
  return {
    ...base, available: true, states, K, likelihoodModel: 'diagonal-gaussian', prior: prior.map(round6), priorIncluded: true,
    posterior: posterior.map(round6), map: states[mapIndex], mapIndex, topProb: round6(posterior[mapIndex]),
    margin: round6(sorted[0] - sorted[1]), entropyBits: round6(h), normalizedEntropy: round6(h / Math.log2(K)),
    confidence: round6(1 - h / Math.log2(K)), usedModalities: usedNames, missingModalities, excludedModalities,
    modalityEvidence, weightsBase, weightsNorm, exponents, exponentScale: round6(nw.scale), effectiveModalities: used.length,
    conflict, warnings,
  };
}

// ---------------------------------------------------------------------------
// 合成潜状态多模态数据生成器
// ---------------------------------------------------------------------------
/**
 * simulateMultimodalFusionData(opts) — 确定性合成 3 状态 × 4 模态（AU/语音/眼动/行为代理）观测。
 * 每行：真实状态 ~ prior；各模态独立缺失（missingRate 数值或按模态映射，0–0.95）或生成
 *       x ~ N(classMeans[m][state], (noiseSd[m]*noiseScale)^2)（保留 6 位小数）；
 *       名义后验 softmax(log prior + logN(x; classMeans[m][c], sd_m²)/posteriorTemp[m])（6 位小数）。
 * opts: states(默认 calm/engaged/stressed；自定义时未知模态用等距类均值 [-0.8..0.8])、modalities(默认 face/voice/gaze/behavior)、
 *       samples(2–20000，默认 600)、seed(默认 20261224)、missingRate、noiseScale(0.1–5)、tempScale 或 posteriorTemp(0.1–5)、
 *       prior、classMeans、noiseSd。行结构 {index, state, truthIndex, available:{m}, posteriors:{m:[...]|null}, features:{m:number|null}}。
 * 返回合成摘要（classCounts/missingCounts/missingRates/completeRows）与 generativeParameters；syntheticOnly/noAccuracyClaim。
 * 退化：invalid-states/invalid-modalities/invalid-prior/invalid-parameters/samples<2。
 */
export function simulateMultimodalFusionData(opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-fusion-synthetic', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  const states = resolveStates(o.states);
  const K = states.length;
  const rawMods = Array.isArray(o.modalities) ? o.modalities : [...FUSION_DEFAULTS.modalities];
  const modalities = [];
  for (const m of rawMods) { if (!isStr(m)) return { ...base, reason: 'invalid-modalities' }; const t = m.trim(); if (!modalities.includes(t)) modalities.push(t); }
  if (modalities.length === 0) return { ...base, reason: 'invalid-modalities' };
  const maxMod = intOpt(o.maxModalities, FUSION_DEFAULTS.maxModalities, 1, 64);
  if (modalities.length > maxMod) return { ...base, reason: 'too-many-modalities', modalities: modalities.length, maxModalities: maxMod };
  const samples = intOpt(pick(o, 'samples', pick(o, 'n', undefined)), FUSION_DEFAULTS.samples, 2, FUSION_DEFAULTS.maxSamples);
  const seed = intOpt(o.seed, FUSION_DEFAULTS.seed, -2147483648, 2147483647);
  const prior = resolvePrior(o.prior, K);
  if (!prior) return { ...base, reason: 'invalid-prior', states, K };
  const noiseScale = numOpt(o.noiseScale, FUSION_DEFAULTS.noiseScale, 0.1, 5);
  const tempInput = o.posteriorTemp !== undefined ? o.posteriorTemp : o.tempScale;
  const globalTemp = isFiniteNum(tempInput) ? clamp(tempInput, 0.1, 5) : (isFiniteNum(o.tempScale) ? clamp(o.tempScale, 0.1, 5) : 1);
  const defaultMeans = (name) => {
    if (BASE_CLASS_MEANS[name] && BASE_CLASS_MEANS[name].length === K) return [...BASE_CLASS_MEANS[name]];
    if (K === 1) return [0];
    return Array.from({ length: K }, (_, c) => -0.8 + 1.6 * c / (K - 1));
  };
  const classMeans = {};
  const noiseSd = {};
  const posteriorTemp = {};
  const warnings = [];
  const customMeans = isObj(o.classMeans) ? o.classMeans : null;
  const customNoise = isObj(o.noiseSd) ? o.noiseSd : null;
  for (const m of modalities) {
    const cm = customMeans && customMeans[m] !== undefined ? customMeans[m] : defaultMeans(m);
    if (!Array.isArray(cm) || cm.length !== K || !cm.every(isFiniteNum)) return { ...base, reason: 'invalid-parameters', parameter: `classMeans.${m}`, states, K };
    classMeans[m] = cm.slice();
    const nsRaw = customNoise && customNoise[m] !== undefined ? customNoise[m] : (BASE_NOISE_SD[m] !== undefined ? BASE_NOISE_SD[m] : 1);
    if (!isFiniteNum(nsRaw) || nsRaw <= 0) return { ...base, reason: 'invalid-parameters', parameter: `noiseSd.${m}`, states, K };
    noiseSd[m] = clamp(nsRaw * noiseScale, 1e-4, 100);
    let t = globalTemp;
    if (isObj(tempInput) && tempInput[m] !== undefined) t = isFiniteNum(tempInput[m]) ? clamp(tempInput[m], 0.1, 5) : globalTemp;
    posteriorTemp[m] = t;
  }
  const missingRate = {};
  for (const m of modalities) {
    let r;
    if (isFiniteNum(o.missingRate)) r = o.missingRate;
    else if (isObj(o.missingRate) && isFiniteNum(o.missingRate[m])) r = o.missingRate[m];
    else r = FUSION_DEFAULTS.missingRate;
    if (r < 0 || r > 0.95) { pushWarn(warnings, 'missing-rate-clamped-to-0..0.95'); r = clamp(r, 0, 0.95); }
    missingRate[m] = r;
  }
  const rng = mulberry32(seed);
  const rows = [];
  const classCounts = new Array(K).fill(0);
  const missingCounts = {};
  for (const m of modalities) missingCounts[m] = 0;
  let completeRows = 0;
  const logSqrt2Pi = 0.5 * Math.log(2 * Math.PI);
  for (let i = 0; i < samples; i++) {
    let u = rng();
    let truth = K - 1;
    let acc = 0;
    for (let c = 0; c < K; c++) { acc += prior[c]; if (u < acc) { truth = c; break; } }
    classCounts[truth] += 1;
    const row = { index: i, state: states[truth], truthIndex: truth, available: {}, posteriors: {}, features: {} };
    let allPresent = true;
    for (const m of modalities) {
      if (rng() < missingRate[m]) {
        row.available[m] = false;
        row.posteriors[m] = null;
        row.features[m] = null;
        missingCounts[m] += 1;
        allPresent = false;
        continue;
      }
      const sd = noiseSd[m];
      const xRaw = classMeans[m][truth] + sd * gaussianDraw(rng);
      const x = round6(xRaw);
      const logits = new Array(K);
      const t = posteriorTemp[m];
      for (let c = 0; c < K; c++) {
        const diff = xRaw - classMeans[m][c];
        logits[c] = Math.log(prior[c]) + (-logSqrt2Pi - Math.log(sd) - 0.5 * (diff * diff) / (sd * sd)) / t;
      }
      const post = softmaxLogits(logits);
      row.available[m] = true;
      row.features[m] = x;
      row.posteriors[m] = post ? post.map(round6) : null;
    }
    if (allPresent) completeRows += 1;
    rows.push(row);
  }
  const missingRates = {};
  for (const m of modalities) missingRates[m] = round6(missingCounts[m] / samples);
  const classCountsObj = {};
  states.forEach((s, c) => { classCountsObj[s] = classCounts[c]; });
  return {
    ...base, available: true, states, K, modalities, samples, seed, rows,
    parameters: {
      prior: prior.map(round6), classMeans: Object.fromEntries(modalities.map((m) => [m, classMeans[m].map(round6)])),
      noiseSd: Object.fromEntries(modalities.map((m) => [m, round6(noiseSd[m])])),
      posteriorTemp: Object.fromEntries(modalities.map((m) => [m, round6(posteriorTemp[m])])),
      missingRate: Object.fromEntries(modalities.map((m) => [m, round6(missingRate[m])])), noiseScale, tempScale: globalTemp,
    },
    summary: { classCounts: classCountsObj, missingCounts, missingRates, completeRows, rowsWithAnyMissing: samples - completeRows },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 模态消融与评测
// ---------------------------------------------------------------------------
function filterSourceRecord(record, mode, allowed) {
  if (mode === 'intermediate') {
    const fm = extractFeatureMap(record) || {};
    const features = {};
    for (const m of allowed) if (Object.prototype.hasOwnProperty.call(fm, m)) features[m] = fm[m];
    return { ...record, features };
  }
  const map = extractPosteriorMap(record) || {};
  const posteriors = {};
  for (const m of allowed) if (Object.prototype.hasOwnProperty.call(map, m)) posteriors[m] = map[m];
  return { ...record, posteriors };
}

function runFusionOnRecord(record, config) {
  const input = config.mode === 'intermediate'
    ? { features: extractFeatureMap(record) || {}, prior: config.prior, states: config.states }
    : { posteriors: extractPosteriorMap(record) || {}, prior: config.prior, states: config.states };
  const common = {
    states: config.states, prior: config.prior, weights: config.weights, pool: config.pool,
    likelihoodFloor: config.likelihoodFloor, minAvailable: config.minAvailable, conflictLow: config.conflictLow,
    conflictHigh: config.conflictHigh, minWeight: config.minWeight, models: config.mode === 'intermediate' ? config.models : undefined,
  };
  return config.mode === 'intermediate' ? fuseIntermediate(input, common) : fuseLate(input, common);
}

function ablateCore(validRows, config) {
  const mode = config.mode;
  const states = config.states;
  const sourceOf = (r) => (mode === 'intermediate' ? extractFeatureMap(r) : extractPosteriorMap(r)) || {};
  const modalitySet = [];
  for (const r of validRows) {
    const src = sourceOf(r.__row);
    for (const k of Object.keys(src)) if (!modalitySet.includes(k)) modalitySet.push(k);
  }
  let mods = Array.isArray(config.modalities) && config.modalities.length
    ? config.modalities.filter(isStr).map((s) => s.trim()).filter((s, i, a) => a.indexOf(s) === i)
    : modalitySet;
  if (mode === 'intermediate' && Array.isArray(config.modelNames) && config.modelNames.length) {
    // 以特征中出现的模态为准；若特征里完全没有任何键（退化）则保留模型名列表用于报告
    if (mods.length === 0) mods = config.modelNames.slice();
  }
  const evaluateVariant = (name, allowed) => {
    const posts = [];
    const truths = [];
    let skipped = 0;
    if (allowed.length === 0) {
      for (const r of validRows) { posts.push(config.prior); truths.push(r.__truth); }
    } else {
      for (const r of validRows) {
        const rec = filterSourceRecord(r.__row, mode, allowed);
        const res = runFusionOnRecord(rec, config);
        if (res.available) { posts.push(normalizePosteriorVec(res.posterior, states.length)); truths.push(r.__truth); }
        else skipped += 1;
      }
    }
    if (posts.length === 0) return { available: false, reason: 'no-valid-records', n: 0, skipped, states, K: states.length };
    const m = computePosteriorMetrics(posts, truths, states, config);
    const warnings = [];
    if (m.n < 20) pushWarn(warnings, 'small-sample');
    if (skipped > 0) pushWarn(warnings, 'variant-skipped-records');
    return { available: true, variant: name, n: m.n, skipped, ...m, warnings };
  };
  const full = evaluateVariant('full', mods);
  const single = {};
  const without = {};
  for (const m of mods) {
    single[m] = evaluateVariant(`single:${m}`, [m]);
    without[m] = evaluateVariant(`without:${m}`, mods.filter((x) => x !== m));
  }
  const uniqueContribution = {};
  for (const m of mods) {
    if (full.available && without[m].available) {
      uniqueContribution[m] = {
        accuracy: round6(full.accuracy - without[m].accuracy), brier: round6(without[m].brier - full.brier),
        logLoss: round6(without[m].logLoss - full.logLoss), ece: round6(without[m].ece - full.ece),
      };
    } else uniqueContribution[m] = null;
  }
  let bestSingle = null;
  for (const m of mods) {
    const s = single[m];
    if (!s.available) continue;
    if (!bestSingle || s.brier < bestSingle.brier || (s.brier === bestSingle.brier && s.accuracy > bestSingle.accuracy)) {
      bestSingle = { modality: m, accuracy: s.accuracy, brier: s.brier, logLoss: s.logLoss, ece: s.ece };
    }
  }
  return { modalities: mods, full, single, without, uniqueContribution, bestSingle };
}

/**
 * ablateFusionModalities(records, opts) — 模态消融：全模态 full / 单模态 single[m] / 留一模态 without[m] 的融合指标。
 * records: 行数组或 {rows}；每项需 state|truth|label|truthIndex 与 posteriors(late) 或 features(intermediate)。
 * opts: mode('late' 默认|'intermediate')、pool、weights、models(intermediate 必需)、prior、states、likelihoodFloor、
 *       modalities(可选限定集合)、minAvailable、conflictLow/High、minWeight、eceBins、logLossClip。
 * variants 缺失该模态的记录被跳过并计入 skipped；without 仅剩 0 模态时退化为先验本身。
 * uniqueContribution[m] = full − without[m]（accuracy 正=提升；brier/logLoss/ece 取 without−full 正=全模态更好）。
 * 退化：invalid-input/empty-input/no-valid-records/no-valid-truth/no-modalities；intermediate 缺模型 → 各 variant 不可用而 full 不可用。
 */
export function ablateFusionModalities(records, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-fusion-ablation', available: false, ...ENVELOPE };
  let rows = null;
  if (Array.isArray(records)) rows = records;
  else if (isObj(records) && Array.isArray(records.rows)) rows = records.rows;
  else if (isObj(records) && Array.isArray(records.samples)) rows = records.samples;
  if (!rows) return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const mode = o.mode === 'intermediate' ? 'intermediate' : 'late';
  const states = resolveStates(pick(o, 'states', undefined), isObj(records) ? records.states : undefined);
  const K = states.length;
  const prior = resolvePrior(o.prior, K);
  if (!prior) return { ...base, reason: 'invalid-prior', states, K };
  if (mode === 'intermediate') {
    const mm = resolveModelMap(o.models);
    if (!mm || Object.keys(mm).length === 0) return { ...base, reason: 'no-models', mode, states, K };
  }
  const validRows = [];
  let skippedInvalidTruth = 0;
  let skippedInvalidSource = 0;
  for (const r of rows) {
    if (!isObj(r)) { skippedInvalidTruth += 1; continue; }
    const t = truthIndexOf(r, states);
    if (t == null) { skippedInvalidTruth += 1; continue; }
    const src = mode === 'intermediate' ? extractFeatureMap(r) : extractPosteriorMap(r);
    if (!src) { skippedInvalidSource += 1; continue; }
    validRows.push({ __row: r, __truth: t });
  }
  if (validRows.length === 0) return { ...base, reason: 'no-valid-records', mode, states, K, skippedInvalidTruth, skippedInvalidSource };
  const config = {
    mode, states, prior, pool: o.pool === 'linear' ? 'linear' : 'log-linear', weights: isObj(o.weights) ? o.weights : undefined,
    models: mode === 'intermediate' ? resolveModelMap(o.models) : undefined, modelNames: mode === 'intermediate' ? Object.keys(resolveModelMap(o.models) || {}) : [],
    modalities: Array.isArray(o.modalities) ? o.modalities : undefined, likelihoodFloor: o.likelihoodFloor, minAvailable: o.minAvailable,
    conflictLow: o.conflictLow, conflictHigh: o.conflictHigh, minWeight: o.minWeight, eceBins: intOpt(o.eceBins, FUSION_DEFAULTS.eceBins, 2, 50),
    logLossClip: numOpt(o.logLossClip, FUSION_DEFAULTS.logLossClip, 1e-15, 1e-3),
  };
  const core = ablateCore(validRows, config);
  if (!core.full.available) return { ...base, reason: core.full.reason || 'no-valid-records', mode, states, K, full: core.full, nRecords: validRows.length, nScored: validRows.length, skippedInvalidTruth, skippedInvalidSource };
  const warnings = [];
  for (const m of core.modalities) {
    const s = core.single[m];
    if (s.available && s.skipped > 0) pushWarn(warnings, 'variant-skipped-records');
  }
  return {
    ...base, available: true, mode, pool: config.pool, states, K, prior: prior.map(round6), nRecords: validRows.length,
    nScored: core.full.n, skippedInvalidTruth, skippedInvalidSource, skippedByVariant: core.full.skipped,
    modalities: core.modalities, full: core.full, single: core.single, without: core.without,
    uniqueContribution: core.uniqueContribution, bestSingle: core.bestSingle, warnings,
  };
}

/**
 * evaluateFusion(records, opts) — 融合评测入口（晚期/中期）。
 * records: 带标签评测行（数组或 {rows}）；opts: mode、pool、calibration（带标签校准行，可选）、weights（显式，优先于其他策略）、
 *   weightPolicy('equal' 默认 | 'reliability')、models（intermediate 可直接给）、prior、states、likelihoodFloor、ablation(默认 true)、
 *   modalities、minAvailable、minWeight、eceBins、logLossClip、varianceShrinkage、varianceFloor、minClassSamples、minSamples。
 * 权重策略：
 *  - 显式 weights → 原样使用（weightsSource:'explicit'）；
 *  - 默认 weightPolicy:'equal' → 融合指数等权（已校准独立证据的贝叶斯乘积）；若有 calibration，
 *    仍会估计可靠性（late）或拟合高斯模型（intermediate）供排序/诊断/可选加权，weightsSource:'equal'；
 *  - weightPolicy:'reliability' → 使用 reliability.suggestedWeights 或拟合模型 reliability 作为权重
 *    （weightsSource:'estimated'；启发式：可能对已校准后验重复计入信息量而过度自信，合成对照见测试/文档）。
 * 返回 weights、weightsSource、calibration(used/reliability/models)、metrics(=full)、ablation、missing 统计与 warnings；
 * 退化：invalid-input/empty-input/no-valid-records/invalid-calibration/calibration-<reason>/missing-models/no-models/invalid-prior。
 */
export function evaluateFusion(records, opts) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-fusion-evaluation', available: false, ...ENVELOPE };
  let rows = null;
  if (Array.isArray(records)) rows = records;
  else if (isObj(records) && Array.isArray(records.rows)) rows = records.rows;
  else if (isObj(records) && Array.isArray(records.samples)) rows = records.samples;
  if (!rows) return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const mode = o.mode === 'intermediate' ? 'intermediate' : 'late';
  const states = resolveStates(pick(o, 'states', undefined), isObj(records) ? records.states : undefined);
  const K = states.length;
  const prior = resolvePrior(o.prior, K);
  if (!prior) return { ...base, reason: 'invalid-prior', mode, states, K };
  const pool = o.pool === 'linear' ? 'linear' : 'log-linear';
  const weightPolicy = o.weightPolicy === 'reliability' ? 'reliability' : 'equal';
  const explicitWeights = isObj(o.weights);
  const minWeight = numOpt(o.minWeight, FUSION_DEFAULTS.minWeight, 1e-6, 1);
  const calibrationInput = o.calibration;
  let weights = explicitWeights ? { ...o.weights } : {};
  let weightsSource = explicitWeights ? 'explicit' : 'equal';
  let reliability = null;
  let models = null;
  let calibrated = false;
  const warnings = [];
  if (mode === 'late') {
    if (calibrationInput !== null && calibrationInput !== undefined) {
      reliability = estimateModalityReliability(calibrationInput, {
        states, modalities: o.modalities, minSamples: o.minSamples, minWeight, eceBins: o.eceBins, logLossClip: o.logLossClip,
      });
      if (!reliability.available) {
        return { ...base, reason: 'invalid-calibration', calibrationReason: reliability.reason, calibration: { used: false, reliability }, mode, states, K };
      }
      calibrated = true;
      if (!explicitWeights) {
        if (weightPolicy === 'reliability') { weights = { ...reliability.suggestedWeights }; weightsSource = 'estimated'; pushWarn(warnings, 'reliability-weight-policy'); }
        else pushWarn(warnings, 'equal-weight-policy');
      }
    } else if (!explicitWeights) {
      pushWarn(warnings, 'no-calibration-equal-weights');
    }
  } else {
    if (o.models !== undefined) {
      const mm = resolveModelMap(o.models);
      if (!mm || Object.keys(mm).length === 0) return { ...base, reason: 'no-models', mode, states, K };
      models = isObj(o.models) && o.models.schema === 'microx-fusion-models' ? o.models : { modalities: mm };
      calibrated = isObj(o.models) && o.models.schema === 'microx-fusion-models';
      if (!explicitWeights) {
        if (weightPolicy === 'reliability') { weightsSource = 'model-reliability'; pushWarn(warnings, 'reliability-weight-policy'); }
        else { weights = Object.fromEntries(Object.keys(mm).map((k) => [k, 1])); weightsSource = 'equal'; }
      }
    } else if (calibrationInput !== null && calibrationInput !== undefined) {
      const fit = fitFusionModels(calibrationInput, {
        states, modalities: o.modalities, prior: o.prior, varianceShrinkage: o.varianceShrinkage, varianceFloor: o.varianceFloor,
        minClassSamples: o.minClassSamples, minWeight, eceBins: o.eceBins, logLossClip: o.logLossClip,
      });
      if (!fit.available) return { ...base, reason: 'invalid-calibration', calibrationReason: fit.reason, calibration: { used: false, models: fit }, mode, states, K };
      models = fit;
      calibrated = true;
      reliability = {
        schema: 'microx-modality-reliability', available: true, source: 'fitted-models-in-sample', suggestedWeights: { ...fit.suggestedWeights },
        ranking: fit.ranking.slice(), modalities: Object.fromEntries(fit.ranking.map((m) => [m, {
          available: true, accuracy: fit.modalities[m].accuracy, brier: fit.modalities[m].brier, brierSkill: fit.modalities[m].brierSkill,
          reliability: fit.modalities[m].reliability, ece: fit.modalities[m].ece, suggestedWeight: fit.modalities[m].suggestedWeight,
          calibrationGap: fit.modalities[m].calibrationGap, logLoss: fit.modalities[m].logLoss, entropyBits: fit.modalities[m].entropyBits,
        }])),
      };
      if (!explicitWeights) {
        if (weightPolicy === 'reliability') { weights = { ...fit.suggestedWeights }; weightsSource = 'estimated'; pushWarn(warnings, 'reliability-weight-policy'); }
        else { weights = Object.fromEntries(Object.keys(fit.modalities).map((k) => [k, 1])); weightsSource = 'equal'; }
      }
      pushWarn(warnings, 'in-sample-reliability');
    } else {
      return { ...base, reason: 'missing-models', mode, states, K };
    }
  }
  const ablate = ablateFusionModalities(rows, {
    mode, pool, weights, models: models || undefined, prior, states, likelihoodFloor: o.likelihoodFloor, modalities: o.modalities,
    minAvailable: o.minAvailable, conflictLow: o.conflictLow, conflictHigh: o.conflictHigh, minWeight, eceBins: o.eceBins, logLossClip: o.logLossClip,
  });
  if (!ablate.available) {
    return { ...base, reason: ablate.reason === 'no-models' ? 'no-models' : ablate.reason, mode, pool, states, K, weights, weightsSource, calibration: { used: calibrated, reliability, models }, ablationReason: ablate.reason, warnings };
  }
  // 缺失统计（对有效标注行）
  const sourceOf = (r) => (mode === 'intermediate' ? extractFeatureMap(r) : extractPosteriorMap(r)) || {};
  const modSet = ablate.modalities.slice();
  const byModality = {};
  for (const m of modSet) byModality[m] = { present: 0, missing: 0, rate: 0 };
  let rowsComplete = 0;
  let rowsAnyMissing = 0;
  for (const r of rows) {
    if (!isObj(r) || truthIndexOf(r, states) == null) continue;
    const src = sourceOf(r);
    let anyMissing = false;
    for (const m of modSet) {
      if (src[m] == null) { byModality[m].missing += 1; anyMissing = true; } else byModality[m].present += 1;
    }
    if (anyMissing) rowsAnyMissing += 1; else rowsComplete += 1;
  }
  for (const m of modSet) { const tot = byModality[m].present + byModality[m].missing; byModality[m].rate = tot > 0 ? round6(byModality[m].missing / tot) : 0; }
  if (calibrated) pushWarn(warnings, 'calibrated-from-separate-set');
  const ablationOut = o.ablation === false ? null : {
    full: ablate.full, single: ablate.single, without: ablate.without, uniqueContribution: ablate.uniqueContribution, bestSingle: ablate.bestSingle,
    skippedInvalidTruth: ablate.skippedInvalidTruth, skippedInvalidSource: ablate.skippedInvalidSource,
  };
  const optionsOut = {
    mode, pool, weightPolicy, prior: prior.map(round6), states, likelihoodFloor: o.likelihoodFloor !== undefined ? o.likelihoodFloor : FUSION_DEFAULTS.likelihoodFloor,
    minWeight, eceBins: intOpt(o.eceBins, FUSION_DEFAULTS.eceBins, 2, 50), ablation: o.ablation !== false,
  };
  return {
    ...base, available: true, mode, pool, weightPolicy, states, K, prior: prior.map(round6), nRecords: rows.length, nScored: ablate.full.n,
    skippedInvalidTruth: ablate.skippedInvalidTruth, skippedInvalidSource: ablate.skippedInvalidSource,
    weights, weightsSource, calibration: { used: calibrated, reliability, models },
    metrics: ablate.full, ablation: ablationOut, missing: { byModality, rowsComplete, rowsAnyMissing, modalities: modSet },
    options: optionsOut, warnings, ...(models ? { models: { schema: 'microx-fusion-models', available: true, states, K, ranking: models.ranking, suggestedWeights: models.suggestedWeights, modalities: models.modalities } } : {}),
  };
}
