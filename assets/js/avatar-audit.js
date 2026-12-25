/**
 * avatar-audit.js — 数字人生成器与合成-真实域差审计引擎（候选批次 99 / 第九十九批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“换挡 5（数据规模：可控数字人预训练 + 冷启动 + 防合成自证）”做成可复算的审计底座：
 *  - 可控潜状态 → 多模态信号的数字人生成器：5 类原型（calm/joy/stress/load/suppressed）+ 5 维连续潜状态
 *    （valence/arousal/load/engagement/suppression）→ 确定性线性表达规则（face 6 AU 代理 / voice 4 / gaze 3 / behavior 3）
 *    + 原型画像（expressiveness/noiseScale/latentNoiseScale/missing/driftScale）+ 逐模态缺失 + 时间漂移 + 确定性噪声；
 *  - 受控反事实探针：给定基准潜状态，扫描单一潜维度并输出各模态干净信号与相对基准的变化量；
 *  - 生成器指纹：对生成器配置（不含 seed/samples）做确定性 FNV-1a 哈希，作为溯源/防复用的 manifest；
 *  - 合成-真实域差审计：两样本 KS、逐特征标准化均值差 SMD、对数方差比、RBF-MMD² 确定性置换检验（含整体拼接特征）、
 *    缺失率差、标签分布 TV/JSD，按模态与整体分级（low/moderate/high/critical → pass/review/fail）并给出告警；
 *  - 防“合成自证”声明门禁：逐项校验评测数据是否为真实数据、真实数据是否经外部核验、评测是否独立（无同源生成器/
 *    同一受试者/在评测集上拟合预处理）、域差审计是否通过、增益不确定性（CI 下界>0）与合成训练数据生成器溯源；
 *  - 端到端审计流水线与 Markdown 报告渲染。
 *
 * 零静默错误契约：
 *  - 所有函数不修改入参、不扩散 NaN/Infinity、输出可 JSON 往返；固定种子（mulberry32）确定性可复现；
 *  - 退化输入返回 { available:false, reason } 而不抛错；数值选项越界一律夹取并记录在输出 options/warnings 中。
 *
 * 边界声明：全部为合成数字人生成数据、合成/代理参照样本与工具链验证；表达规则权重、状态原型、噪声、缺失、漂移、
 * 域差阈值与门禁字段均为理想化/启发式设定；KS/SMD/MMD/TV 只描述给定样本的分布差异，不构成真实世界域偏移的完备度量
 * 或等价性证明；声明门禁只检查声明的数据来源/独立性/域差证据/不确定性/生成器溯源字段（真实数据核验为调用方声明），
 * 不替代真实数据审核；不代表真实人类行为/情绪/负荷识别准确率、真实临床或商业净收益、真实个性化效果或合成-真实等价；
 * 真实数据、伦理审批与外部效度仍待 ACC-02。
 */

export const AVATAR_DEFAULTS = Object.freeze({
  generatorId: 'microx-avatar-sim',
  generatorVersion: '1.0',
  rulesVersion: 'rules-1',
  evidenceLevel: 'synthetic_or_toolchain_only',
  states: Object.freeze(['calm', 'joy', 'stress', 'load', 'suppressed']),
  latents: Object.freeze(['valence', 'arousal', 'load', 'engagement', 'suppression']),
  latentRanges: Object.freeze({ valence: Object.freeze([-1, 1]), arousal: Object.freeze([0, 1]), load: Object.freeze([0, 1]), engagement: Object.freeze([0, 1]), suppression: Object.freeze([0, 1]) }),
  modalities: Object.freeze(['face', 'voice', 'gaze', 'behavior']),
  featureNames: Object.freeze({
    face: Object.freeze(['AU1', 'AU4', 'AU6', 'AU7', 'AU12', 'AU25']),
    voice: Object.freeze(['pitchMean', 'pitchSd', 'energy', 'speechRate']),
    gaze: Object.freeze(['fixationStability', 'gazeAversion', 'pupilDilation']),
    behavior: Object.freeze(['accuracy', 'responseTime', 'riskTaking']),
  }),
  statePrototypes: Object.freeze({
    calm: Object.freeze({ valence: 0.35, arousal: 0.25, load: 0.2, engagement: 0.4, suppression: 0.05 }),
    joy: Object.freeze({ valence: 0.9, arousal: 0.65, load: 0.25, engagement: 0.75, suppression: 0.1 }),
    stress: Object.freeze({ valence: -0.65, arousal: 0.85, load: 0.65, engagement: 0.45, suppression: 0.35 }),
    load: Object.freeze({ valence: -0.25, arousal: 0.55, load: 0.9, engagement: 0.3, suppression: 0.25 }),
    suppressed: Object.freeze({ valence: -0.15, arousal: 0.6, load: 0.4, engagement: 0.5, suppression: 0.9 }),
  }),
  // 确定性线性表达规则：clean = 0.5 + expressiveness * (intercept + Σ weights_k·latent_k − 0.5)，再夹取到 [signalFloor, signalCeiling]。
  // 权重顺序 = latents（valence, arousal, load, engagement, suppression）；所有特征为 [0,1] 归一化强度/指标代理。
  rules: Object.freeze({
    face: Object.freeze({
      AU1: Object.freeze({ intercept: 0.12, weights: Object.freeze([-0.05, 0.08, 0.12, 0.02, 0.08]) }),
      AU4: Object.freeze({ intercept: 0.08, weights: Object.freeze([-0.22, 0.28, 0.3, 0.02, 0.05]) }),
      AU6: Object.freeze({ intercept: 0.06, weights: Object.freeze([0.26, 0.14, -0.05, 0.12, -0.22]) }),
      AU7: Object.freeze({ intercept: 0.1, weights: Object.freeze([-0.12, 0.22, 0.22, 0.05, 0.06]) }),
      AU12: Object.freeze({ intercept: 0.08, weights: Object.freeze([0.34, 0.1, -0.08, 0.1, -0.26]) }),
      AU25: Object.freeze({ intercept: 0.1, weights: Object.freeze([0.06, 0.16, 0.05, 0.18, -0.07]) }),
    }),
    voice: Object.freeze({
      pitchMean: Object.freeze({ intercept: 0.35, weights: Object.freeze([0.06, 0.24, 0.05, 0.08, -0.04]) }),
      pitchSd: Object.freeze({ intercept: 0.28, weights: Object.freeze([0.1, 0.26, 0.04, 0.06, -0.1]) }),
      energy: Object.freeze({ intercept: 0.4, weights: Object.freeze([0.12, 0.22, -0.04, 0.16, -0.16]) }),
      speechRate: Object.freeze({ intercept: 0.42, weights: Object.freeze([0.05, 0.1, -0.1, 0.2, -0.12]) }),
    }),
    gaze: Object.freeze({
      fixationStability: Object.freeze({ intercept: 0.55, weights: Object.freeze([0.06, -0.08, -0.22, 0.1, 0.04]) }),
      gazeAversion: Object.freeze({ intercept: 0.18, weights: Object.freeze([-0.1, 0.08, 0.22, -0.05, 0.12]) }),
      pupilDilation: Object.freeze({ intercept: 0.3, weights: Object.freeze([0.05, 0.28, 0.18, 0.06, 0.02]) }),
    }),
    behavior: Object.freeze({
      accuracy: Object.freeze({ intercept: 0.72, weights: Object.freeze([0.08, -0.04, -0.26, 0.24, 0]) }),
      responseTime: Object.freeze({ intercept: 0.35, weights: Object.freeze([-0.04, 0.06, 0.22, -0.12, 0.04]) }),
      riskTaking: Object.freeze({ intercept: 0.35, weights: Object.freeze([0.06, 0.22, -0.05, 0.05, -0.08]) }),
    }),
  }),
  signalFloor: 0.01,
  signalCeiling: 0.99,
  noiseSd: Object.freeze({ face: 0.045, voice: 0.05, gaze: 0.055, behavior: 0.06 }),
  latentNoiseSd: 0.08,
  driftDirection: Object.freeze([-0.12, 0.1, 0.15, -0.08, 0.1]),
  archetypes: Object.freeze({
    neutral: Object.freeze({ expressiveness: 1.0, noiseScale: 1.0, latentNoiseScale: 1.0, missing: Object.freeze({ face: 0, voice: 0, gaze: 0, behavior: 0 }), driftScale: 0 }),
    expressive: Object.freeze({ expressiveness: 1.25, noiseScale: 0.9, latentNoiseScale: 1.0, missing: Object.freeze({ face: 0, voice: 0, gaze: 0, behavior: 0 }), driftScale: 0.02 }),
    suppressed: Object.freeze({ expressiveness: 0.7, noiseScale: 1.05, latentNoiseScale: 1.0, missing: Object.freeze({ face: 0.1, voice: 0.05, gaze: 0.05, behavior: 0.05 }), driftScale: 0.02 }),
    fatigued: Object.freeze({ expressiveness: 0.85, noiseScale: 1.3, latentNoiseScale: 1.15, missing: Object.freeze({ face: 0.05, voice: 0.1, gaze: 0.1, behavior: 0.15 }), driftScale: 0.04 }),
  }),
  samples: 300,
  seed: 20261224,
  profileBounds: Object.freeze({ expressiveness: Object.freeze([0.2, 2.5]), noiseScale: Object.freeze([0, 3]), latentNoiseScale: Object.freeze([0, 2]), driftScale: Object.freeze([0, 1]), latentNoiseSd: Object.freeze([0, 0.5]), missingRate: Object.freeze([0, 0.8]), missing: Object.freeze([0, 0.9]) }),
  gap: Object.freeze({
    alpha: 0.05,
    permutations: 49,
    minSamples: 8,
    maxSamples: 120,
    seed: 42,
    thresholds: Object.freeze({
      smd: Object.freeze({ moderate: 0.35, high: 0.6, critical: 1.0 }),
      ks: Object.freeze({ moderate: 0.25, high: 0.35, critical: 0.55 }),
      logVarRatio: Object.freeze({ moderate: 0.35, high: 0.8, critical: 1.5 }),
      missingGap: Object.freeze({ moderate: 0.1, high: 0.25, critical: 0.5 }),
      labelTv: Object.freeze({ moderate: 0.1, high: 0.25, critical: 0.5 }),
    }),
    levels: Object.freeze(['low', 'moderate', 'high', 'critical']),
  }),
  claim: Object.freeze({ requireDomainGap: true }),
});

const CAVEAT = '数字人与域差审计（可控潜状态→多模态信号合成生成器、合成-真实分布差异检测与防“合成自证”声明门禁）仅以合成数字人数据、合成/代理参照样本与工具链验证；表达规则、原型、噪声、缺失、漂移与域差阈值均为理想化/启发式设定，域差统计只描述给定样本的分布差异而非真实世界域偏移的完整度量或等价性证明，声明门禁只校验声明的数据来源/独立性/域差证据/不确定性/生成器溯源字段（真实数据核验为调用方声明），不替代真实数据审核；不代表真实人类行为、真实情绪/负荷识别准确率、真实临床或商业净收益、真实个性化效果或合成-真实等价；真实数据、伦理审批与外部效度仍待 ACC-02。';
const ENVELOPE = { evidenceLevel: AVATAR_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
const G = AVATAR_DEFAULTS.gap;
const LEVEL_RANK = { low: 0, moderate: 1, high: 2, critical: 3 };
const LP = AVATAR_DEFAULTS.latents;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => {
  if (!isFiniteNum(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const intOpt = (v, def, lo, hi) => {
  if (v === undefined || v === null) return def;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(Math.trunc(n), lo, hi);
};
const numOpt = (v, def, lo, hi) => {
  if (v === undefined || v === null) return def;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(n, lo, hi);
};
const pushWarn = (arr, w) => { if (!arr.includes(w)) arr.push(w); };
function mulberry32(a) {
  let t = a | 0;
  return function () {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussianFromRng(rng) {
  let u = 0;
  let v = 0;
  while (u <= 1e-12) u = rng();
  v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function quantileSorted(sorted, p) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * clamp(p, 0, 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function fnv1aHex(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
const worstLevel = (levels) => {
  let w = 'low';
  for (const l of levels) if ((LEVEL_RANK[l] || 0) > LEVEL_RANK[w]) w = l;
  return w;
};
const csv = (arr) => arr.join(', ');
const fmtNum = (v) => (isFiniteNum(v) ? String(v) : '—');

// ---------------------------------------------------------------------------
// 画像 / 潜状态 / 表达规则
// ---------------------------------------------------------------------------
/**
 * resolveAvatarProfile(input) — 归一化数字人画像（`microx-avatar-profile`）。
 * input：画像名（neutral|expressive|suppressed|fatigued）或对象 {archetype?, expressiveness?, noiseScale?, latentNoiseScale?,
 *   missingRate?, missing?:{face,voice,gaze,behavior}?, driftScale?}。越界数值夹取；未知 archetype 回退 neutral 并告警。
 * 缺失概率合成：p_m = 1 − (1−archetype.missing_m)·(1−missingRate)·(1−missing_m)；输出 name/expressiveness/noiseScale/latentNoiseScale/
 *   missing{...}/driftScale/warnings。null/undefined/其他类型回退 neutral。
 */
export function resolveAvatarProfile(input) {
  const base = { schema: 'microx-avatar-profile', available: true, reason: null, ...ENVELOPE };
  const B = AVATAR_DEFAULTS.profileBounds;
  const A = AVATAR_DEFAULTS.archetypes;
  let name = 'neutral';
  let o = {};
  const warnings = [];
  if (typeof input === 'string') {
    name = input.trim();
    if (!A[name]) { warnings.push('unknown-archetype-fallback-neutral'); name = 'neutral'; }
  } else if (isObj(input)) {
    o = input;
    if (isStr(input.archetype)) {
      name = input.archetype.trim();
      if (!A[name]) { warnings.push('unknown-archetype-fallback-neutral'); name = 'neutral'; }
    } else if (input.archetype !== undefined && input.archetype !== null) {
      warnings.push('unknown-archetype-fallback-neutral');
    }
  }
  const arch = A[name];
  const expressiveness = numOpt(o.expressiveness, arch.expressiveness, B.expressiveness[0], B.expressiveness[1]);
  const noiseScale = numOpt(o.noiseScale, arch.noiseScale, B.noiseScale[0], B.noiseScale[1]);
  const latentNoiseScale = numOpt(o.latentNoiseScale, arch.latentNoiseScale, B.latentNoiseScale[0], B.latentNoiseScale[1]);
  const driftScale = numOpt(o.driftScale, arch.driftScale, B.driftScale[0], B.driftScale[1]);
  const missingRate = numOpt(o.missingRate, 0, B.missingRate[0], B.missingRate[1]);
  const missing = {};
  for (const m of AVATAR_DEFAULTS.modalities) {
    const archP = arch.missing[m] || 0;
    const optP = isObj(o.missing) ? numOpt(o.missing[m], 0, B.missing[0], B.missing[1]) : 0;
    missing[m] = round6(1 - (1 - archP) * (1 - missingRate) * (1 - optP));
  }
  return { ...base, name, expressiveness: round6(expressiveness), noiseScale: round6(noiseScale), latentNoiseScale: round6(latentNoiseScale), missing, driftScale: round6(driftScale), warnings };
}

function normalizeLatents(input, fallback) {
  // 返回 { available, latents? }；未给维度用 fallback（默认 0）补齐；非有限数→非法；越界夹取到 latentRanges。
  if (!isObj(input)) return { available: false };
  const out = {};
  for (const k of LP) {
    const lo = AVATAR_DEFAULTS.latentRanges[k][0];
    const hi = AVATAR_DEFAULTS.latentRanges[k][1];
    let raw = input[k];
    if (raw === undefined || raw === null) raw = isObj(fallback) && isFiniteNum(fallback[k]) ? fallback[k] : 0;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { available: false };
    out[k] = round6(clamp(raw, lo, hi));
  }
  return { available: true, latents: out };
}

/**
 * avatarSignalFromLatents(latents, opts) — 确定性表达规则：潜状态 → 各模态干净信号（`microx-avatar-expression`）。
 * latents：{valence∈[-1,1], arousal/load/engagement/suppression∈[0,1]}（缺省维度取 opts.baseLatents 或 0，越界夹取）。
 * opts：expressiveness（默认 1，[0.2,2.5]）、baseLatents（缺省维度回退）。规则：clean = clamp01(0.5 + e·(intercept + Σ w_k·latent_k − 0.5))，
 *   结果夹取到 [signalFloor=0.01, signalCeiling=0.99] 并保留 6 位小数。全零潜状态 → 各特征恰为 intercept 经 expressiveness 变换后的值。
 * 输出 face/voice/gaze/behavior 数组、modalityMeans、latents、expressiveness、warnings；退化 invalid-latents/invalid-expressiveness。
 */
export function avatarSignalFromLatents(latents, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-expression', available: false, ...ENVELOPE };
  if (!isObj(latents)) return { ...base, reason: 'invalid-latents' };
  if (o.expressiveness !== undefined && o.expressiveness !== null && (!Number.isFinite(Number(o.expressiveness)) || Number(o.expressiveness) < 0.2 || Number(o.expressiveness) > 2.5)) {
    return { ...base, reason: 'invalid-expressiveness' };
  }
  const e = numOpt(o.expressiveness, 1, 0.2, 2.5);
  const n = normalizeLatents(latents, o.baseLatents);
  if (!n.available) return { ...base, reason: 'invalid-latents' };
  const lv = n.latents;
  const f = AVATAR_DEFAULTS.signalFloor;
  const c = AVATAR_DEFAULTS.signalCeiling;
  const warnings = [];
  if (isObj(latents)) {
    for (const k of LP) if (latents[k] !== undefined && latents[k] !== null && isFiniteNum(latents[k])) {
      const r = AVATAR_DEFAULTS.latentRanges[k];
      if (latents[k] < r[0] || latents[k] > r[1]) { pushWarn(warnings, 'latents-clamped'); break; }
    }
  }
  const out = { latents: lv, expressiveness: round6(e), warnings };
  const means = {};
  for (const m of AVATAR_DEFAULTS.modalities) {
    const names = AVATAR_DEFAULTS.featureNames[m];
    const vals = names.map((name) => {
      const rule = AVATAR_DEFAULTS.rules[m][name];
      let raw = rule.intercept;
      for (let k = 0; k < LP.length; k++) raw += rule.weights[k] * lv[LP[k]];
      const v = clamp(0.5 + e * (raw - 0.5), f, c);
      return round6(v);
    });
    out[m] = vals;
    means[m] = round6(vals.reduce((a, v) => a + v, 0) / vals.length);
  }
  out.modalityMeans = means;
  return { ...base, available: true, reason: null, ...out };
}

/**
 * avatarCounterfactualProbe(opts) — 受控潜状态反事实探针（`microx-avatar-counterfactual`）。
 * opts：base（基准潜状态，缺省取 calm 原型）、latent（扫描维度，默认 'valence'）、levels（该维度取值数组；缺省 valence=[-1,0,1]，
 *   其余=[0,0.5,1]；越界夹取）、expressiveness（默认 1）。对每个 level 用 { ...base, [latent]: level } 调用 avatarSignalFromLatents，
 *   输出 levels[]（level、latents、face/voice/gaze/behavior、modalityMeans）与相对基准（base 在该维度的值；若基准未落在 levels 中则
 *   以 base 自身计算基准）的 deltaFromBaseline（逐模态均值差与各特征差）。退化 invalid-latent/invalid-levels/invalid-base。
 */
export function avatarCounterfactualProbe(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-counterfactual', available: false, ...ENVELOPE };
  const latent = o.latent === undefined ? 'valence' : o.latent;
  if (!LP.includes(latent)) return { ...base, reason: 'invalid-latent', latent: latent == null ? null : String(latent) };
  const r = AVATAR_DEFAULTS.latentRanges[latent];
  const baseSrc = o.base === undefined || o.base === null ? AVATAR_DEFAULTS.statePrototypes.calm : o.base;
  const baseLat = normalizeLatents(baseSrc, AVATAR_DEFAULTS.statePrototypes.calm);
  if (!baseLat.available) return { ...base, reason: 'invalid-base' };
  let levels = Array.isArray(o.levels) && o.levels.length > 0 ? o.levels.filter((v) => isFiniteNum(v)) : (latent === 'valence' ? [-1, 0, 1] : [0, 0.5, 1]);
  if (levels.length === 0) return { ...base, reason: 'invalid-levels' };
  if (levels.length > 21) levels = levels.slice(0, 21);
  const e = numOpt(o.expressiveness, 1, 0.2, 2.5);
  const baseSignal = avatarSignalFromLatents(baseLat.latents, { expressiveness: e });
  if (!baseSignal.available) return { ...base, reason: baseSignal.reason || 'invalid-base' };
  const rows = [];
  const warnings = [];
  for (const rawLevel of levels) {
    if (rawLevel < r[0] || rawLevel > r[1]) pushWarn(warnings, 'levels-clamped');
    const lv = { ...baseLat.latents, [latent]: round6(clamp(rawLevel, r[0], r[1])) };
    const sig = avatarSignalFromLatents(lv, { expressiveness: e });
    if (!sig.available) return { ...base, reason: sig.reason || 'invalid-signal' };
    rows.push({
      level: lv[latent], latents: lv, face: sig.face, voice: sig.voice, gaze: sig.gaze, behavior: sig.behavior, modalityMeans: sig.modalityMeans,
      deltaFromBaseline: {
        face: sig.face.map((v, j) => round6(v - baseSignal.face[j])), voice: sig.voice.map((v, j) => round6(v - baseSignal.voice[j])),
        gaze: sig.gaze.map((v, j) => round6(v - baseSignal.gaze[j])), behavior: sig.behavior.map((v, j) => round6(v - baseSignal.behavior[j])),
        modalityMeans: Object.fromEntries(AVATAR_DEFAULTS.modalities.map((m) => [m, round6(sig.modalityMeans[m] - baseSignal.modalityMeans[m])])),
      },
    });
  }
  return {
    ...base, available: true, reason: null, latent, levelsRange: [r[0], r[1]], expressiveness: round6(e), baseLatents: baseLat.latents,
    baseline: { face: baseSignal.face, voice: baseSignal.voice, gaze: baseSignal.gaze, behavior: baseSignal.behavior, modalityMeans: baseSignal.modalityMeans },
    levels: rows, warnings,
  };
}

// ---------------------------------------------------------------------------
// 生成器指纹 / 合成数据生成
// ---------------------------------------------------------------------------
/**
 * makeAvatarManifest(opts) — 生成器指纹（`microx-avatar-manifest`）。
 * opts 同 simulateAvatarSignals 的画象字段（archetype/expressiveness/noiseScale/latentNoiseScale/missingRate/missing/driftScale/seed）。
 * 输出 generatorId/generatorVersion/rulesVersion/configHash（FNV-1a 32 位 8 位十六进制，仅覆盖配置/规则，不覆盖 seed/samples）/
 *   rulesHash/profile/seed/states/latents/modalities/featureNames；同一配置不同 seed → configHash 相同，改变画像 → configHash 不同。
 */
export function makeAvatarManifest(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const profile = resolveAvatarProfile(o);
  const seed = intOpt(o.seed, AVATAR_DEFAULTS.seed, -2147483648, 2147483647);
  const core = {
    generatorId: AVATAR_DEFAULTS.generatorId, generatorVersion: AVATAR_DEFAULTS.generatorVersion, rulesVersion: AVATAR_DEFAULTS.rulesVersion,
    states: [...AVATAR_DEFAULTS.states], latents: [...LP], modalities: [...AVATAR_DEFAULTS.modalities], featureNames: AVATAR_DEFAULTS.featureNames,
    profile: { name: profile.name, expressiveness: profile.expressiveness, noiseScale: profile.noiseScale, latentNoiseScale: profile.latentNoiseScale, missing: profile.missing, driftScale: profile.driftScale },
  };
  const rulesCore = { rulesVersion: AVATAR_DEFAULTS.rulesVersion, rules: AVATAR_DEFAULTS.rules, statePrototypes: AVATAR_DEFAULTS.statePrototypes, driftDirection: AVATAR_DEFAULTS.driftDirection, noiseSd: AVATAR_DEFAULTS.noiseSd };
  return {
    schema: 'microx-avatar-manifest', available: true, reason: null, ...ENVELOPE,
    generatorId: AVATAR_DEFAULTS.generatorId, generatorVersion: AVATAR_DEFAULTS.generatorVersion, rulesVersion: AVATAR_DEFAULTS.rulesVersion,
    configHash: fnv1aHex(JSON.stringify(core)), rulesHash: fnv1aHex(JSON.stringify(rulesCore)), profile: core.profile, profileName: profile.name,
    seed, states: [...AVATAR_DEFAULTS.states], latents: [...LP], modalities: [...AVATAR_DEFAULTS.modalities],
    featureNames: { face: [...AVATAR_DEFAULTS.featureNames.face], voice: [...AVATAR_DEFAULTS.featureNames.voice], gaze: [...AVATAR_DEFAULTS.featureNames.gaze], behavior: [...AVATAR_DEFAULTS.featureNames.behavior] },
    warnings: profile.warnings,
  };
}

function extractRows(input) {
  if (Array.isArray(input)) return input;
  if (isObj(input) && Array.isArray(input.rows)) return input.rows;
  if (isObj(input) && isObj(input.data) && Array.isArray(input.data.rows)) return input.data.rows;
  return null;
}
function rowFeatureMap(row) {
  if (!isObj(row)) return null;
  if (isObj(row.features)) return row.features;
  if (isObj(row.modalities)) return row.modalities;
  return null;
}
function modalityVector(row, m) {
  const fm = rowFeatureMap(row);
  if (!fm) return null;
  if (isObj(row.available) && row.available[m] === false) return null;
  const v = fm[m];
  if (!Array.isArray(v) || v.length === 0 || !v.every(isFiniteNum)) return null;
  return v;
}
function nearestState(latents) {
  let best = AVATAR_DEFAULTS.states[0];
  let bestD = Infinity;
  for (const s of AVATAR_DEFAULTS.states) {
    const p = AVATAR_DEFAULTS.statePrototypes[s];
    let d = 0;
    for (const k of LP) { const span = AVATAR_DEFAULTS.latentRanges[k][1] - AVATAR_DEFAULTS.latentRanges[k][0]; const t = (latents[k] - p[k]) / (span || 1); d += t * t; }
    if (d < bestD - 1e-12) { bestD = d; best = s; }
  }
  return best;
}
function normalizeStateDistribution(input) {
  if (input === undefined || input === null) return { probs: new Array(AVATAR_DEFAULTS.states.length).fill(1 / AVATAR_DEFAULTS.states.length), valid: true };
  if (!Array.isArray(input)) return { probs: null, valid: false };
  if (input.length !== AVATAR_DEFAULTS.states.length) return { probs: null, valid: false };
  if (input.some((v) => !isFiniteNum(v) || v < 0)) return { probs: null, valid: false };
  const sum = input.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return { probs: null, valid: false };
  return { probs: input.map((v) => v / sum), valid: true };
}

function summarizeRows(rows) {
  const n = rows.length;
  const stateCounts = {};
  let missingStateCount = 0;
  const latSums = Object.fromEntries(LP.map((k) => [k, 0]));
  let latCount = 0;
  const modalities = {};
  for (const m of AVATAR_DEFAULTS.modalities) modalities[m] = { dim: 0, featureNames: [], nValid: 0, missingRate: 1, mean: [], sd: [] };
  const extra = [];
  for (const row of rows) {
    if (isObj(row) && isStr(row.state)) stateCounts[row.state] = (stateCounts[row.state] || 0) + 1; else missingStateCount += 1;
    if (isObj(row) && isObj(row.latents)) {
      let ok = true;
      for (const k of LP) if (!isFiniteNum(row.latents[k])) ok = false;
      if (ok) { for (const k of LP) latSums[k] += row.latents[k]; latCount += 1; }
    }
    for (const m of AVATAR_DEFAULTS.modalities) {
      const v = modalityVector(row, m);
      if (!v) continue;
      const mod = modalities[m];
      if (mod.dim === 0) { mod.dim = v.length; mod.featureNames = v.length === AVATAR_DEFAULTS.featureNames[m].length ? [...AVATAR_DEFAULTS.featureNames[m]] : Array.from({ length: v.length }, (_, j) => `f${j + 1}`); mod.mean = new Array(v.length).fill(0); mod.sd = new Array(v.length).fill(0); mod._sq = new Array(v.length).fill(0); }
      if (v.length !== mod.dim) continue;
      mod.nValid += 1;
      for (let j = 0; j < v.length; j++) { mod.mean[j] += v[j]; mod._sq[j] += v[j] * v[j]; }
    }
  }
  let extraWarn = [];
  for (const m of AVATAR_DEFAULTS.modalities) {
    const mod = modalities[m];
    mod.missingRate = n > 0 ? round6(1 - mod.nValid / n) : 0;
    if (mod.nValid > 0) {
      const sums = mod.mean;
      const sd = sums.map((s, j) => {
        const mean = s / mod.nValid;
        const v = Math.max(0, (mod._sq[j] - mod.nValid * mean * mean) / Math.max(1, mod.nValid - 1));
        return round6(Math.sqrt(v));
      });
      mod.mean = sums.map((s) => round6(s / mod.nValid));
      mod.sd = sd;
      if (mod.nValid < 2) pushWarn(extraWarn, `${m}:too-few-valid-rows`);
    } else pushWarn(extraWarn, `${m}:all-missing`);
    delete mod._sq;
  }
  const latents = {};
  for (const k of LP) latents[k] = latCount > 0 ? round6(latSums[k] / latCount) : null;
  return { style: 'summary', n, stateCounts, missingStateCount, modalities, latentsMean: latents, warnings: extraWarn };
}

/**
 * simulateAvatarSignals(opts) — 可控潜状态→多模态信号合成数字人生成器（`microx-avatar-synthetic`，syntheticOnly/noAccuracyClaim）。
 * opts：samples(1–5000，默认 300)、seed(默认 20261224)、archetype/expressiveness/noiseScale/latentNoiseScale/missingRate/missing/driftScale
 *   （见 resolveAvatarProfile）、latentNoiseSd(0–0.5，默认 0.08)、stateDistribution(5 个非负数，默认均匀；非法回退均匀并告警)、
 *   avatarId(默认 'AV01')、controls(可选受控样本数组：每项 {state?, latents?}，忽略 samples/stateDistribution，不加 latent 噪声/漂移，
 *   状态标签缺省用最近原型推断且无噪声与漂移，用于可控反事实数据集)。
 * 生成（普通模式，逐样本固定 RNG 次序）：按分布抽样状态 → 潜状态 = 原型 + latentNoiseSd·latentNoiseScale·N(0,1) → 夹取 →
 *   漂移 + driftScale·lag·driftDirection（lag=(t−(n−1)/2)/((n−1)/2)）→ 夹取 → clean = avatarSignalFromLatents → 逐模态先抽缺失
 *   （有效缺失概率见 resolveAvatarProfile），未缺失则逐特征加 N(0, noiseSd_m·noiseScale·profile.noiseScale) 后夹取 [floor, ceiling]。
 * 行：{t, avatarId, state, latents, clean:{face..,voice..,gaze..,behavior..}, features:{m:number[]|null}, available:{m:bool}}。
 * 输出：manifest、summary、rows、stateCounts、warnings、options；退化 invalid-input（controls 非法等）由 controls 校验给出。
 */
export function simulateAvatarSignals(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-synthetic', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  const profile = resolveAvatarProfile(o);
  const manifest = makeAvatarManifest(o);
  const warnings = [];
  for (const w of profile.warnings) pushWarn(warnings, w);
  const avatarId = isStr(o.avatarId) ? o.avatarId.trim() : 'AV01';
  const latentNoiseSd = numOpt(o.latentNoiseSd, AVATAR_DEFAULTS.latentNoiseSd, AVATAR_DEFAULTS.profileBounds.latentNoiseSd[0], AVATAR_DEFAULTS.profileBounds.latentNoiseSd[1]);
  const rng = mulberry32(intOpt(o.seed, AVATAR_DEFAULTS.seed, -2147483648, 2147483647));
  const sampleOne = (latentsIn, state, t, lag, useDrift) => {
    let lat = {};
    for (const k of LP) {
      const r = AVATAR_DEFAULTS.latentRanges[k];
      let v = clamp(latentsIn[k], r[0], r[1]);
      if (useDrift && profile.driftScale > 0 && lag !== 0) v = clamp(v + profile.driftScale * lag * AVATAR_DEFAULTS.driftDirection[LP.indexOf(k)], r[0], r[1]);
      lat[k] = round6(v);
    }
    const cleanRes = avatarSignalFromLatents(lat, { expressiveness: profile.expressiveness });
    const clean = { face: cleanRes.face, voice: cleanRes.voice, gaze: cleanRes.gaze, behavior: cleanRes.behavior };
    const features = {};
    const available = {};
    for (const m of AVATAR_DEFAULTS.modalities) {
      const missP = profile.missing[m] || 0;
      if (missP > 0 && rng() < missP) { available[m] = false; features[m] = null; continue; }
      available[m] = true;
      const sd = AVATAR_DEFAULTS.noiseSd[m] * profile.noiseScale;
      const f = AVATAR_DEFAULTS.signalFloor;
      const c = AVATAR_DEFAULTS.signalCeiling;
      features[m] = clean[m].map((v, j) => round6(clamp(v + sd * gaussianFromRng(rng), f, c)));
    }
    return { t, avatarId, state, latents: lat, clean, features, available };
  };
  const rows = [];
  if (Array.isArray(o.controls)) {
    if (o.controls.length === 0) return { ...base, reason: 'empty-controls' };
    const controls = o.controls.slice(0, 5000);
    for (let i = 0; i < controls.length; i++) {
      const ctrl = controls[i];
      if (!isObj(ctrl)) return { ...base, reason: 'invalid-controls', index: i };
      const proto = isStr(ctrl.state) && AVATAR_DEFAULTS.statePrototypes[ctrl.state] ? AVATAR_DEFAULTS.statePrototypes[ctrl.state] : (isObj(ctrl.latents) ? null : AVATAR_DEFAULTS.statePrototypes.calm);
      if (isStr(ctrl.state) && !AVATAR_DEFAULTS.statePrototypes[ctrl.state]) return { ...base, reason: 'invalid-controls', index: i, detail: 'unknown-state' };
      const src = isObj(ctrl.latents) ? { ...(proto || {}), ...ctrl.latents } : { ...proto };
      const norm = normalizeLatents(src, AVATAR_DEFAULTS.statePrototypes.calm);
      if (!norm.available) return { ...base, reason: 'invalid-controls', index: i, detail: 'invalid-latents' };
      const stateLabel = isStr(ctrl.state) && AVATAR_DEFAULTS.statePrototypes[ctrl.state] ? ctrl.state : nearestState(norm.latents);
      rows.push(sampleOne(norm.latents, stateLabel, i, 0, false));
    }
  } else {
    const samples = intOpt(o.samples, AVATAR_DEFAULTS.samples, 1, 5000);
    const dist = normalizeStateDistribution(o.stateDistribution);
    if (!dist.valid) pushWarn(warnings, 'invalid-state-distribution-fallback-uniform');
    const probs = dist.valid ? dist.probs : new Array(AVATAR_DEFAULTS.states.length).fill(1 / AVATAR_DEFAULTS.states.length);
    const cumulative = [];
    let acc = 0;
    for (const p of probs) { acc += p; cumulative.push(acc); }
    for (let i = 0; i < samples; i++) {
      const u = rng();
      let sIdx = 0;
      while (sIdx < cumulative.length - 1 && u > cumulative[sIdx]) sIdx += 1;
      const state = AVATAR_DEFAULTS.states[sIdx];
      const proto = AVATAR_DEFAULTS.statePrototypes[state];
      const lat = {};
      for (const k of LP) {
        const r = AVATAR_DEFAULTS.latentRanges[k];
        lat[k] = clamp(proto[k] + AVATAR_DEFAULTS.latentNoiseSd * profile.latentNoiseScale * gaussianFromRng(rng), r[0], r[1]);
      }
      const lag = samples > 1 ? (i - (samples - 1) / 2) / ((samples - 1) / 2) : 0;
      rows.push(sampleOne(lat, state, i, lag, true));
    }
  }
  const s = summarizeRows(rows);
  const stateCounts = s.stateCounts;
  const summary = { schema: 'microx-avatar-summary', available: true, reason: null, ...ENVELOPE, n: rows.length, stateCounts, missingStateCount: s.missingStateCount, modalities: s.modalities, latentsMean: s.latentsMean, warnings: s.warnings };
  const options = {
    samples: rows.length, seed: intOpt(o.seed, AVATAR_DEFAULTS.seed, -2147483648, 2147483647), archetype: profile.name, expressiveness: profile.expressiveness,
    noiseScale: profile.noiseScale, latentNoiseScale: profile.latentNoiseScale, latentNoiseSd: round6(latentNoiseSd), missing: profile.missing, driftScale: profile.driftScale,
    mode: Array.isArray(o.controls) ? 'controls' : 'sampled',
  };
  return {
    ...base, available: true, reason: null, manifest, rows, n: rows.length, samples: rows.length, stateCounts, summary, warnings,
    generatorId: AVATAR_DEFAULTS.generatorId, generatorVersion: AVATAR_DEFAULTS.generatorVersion, options,
  };
}

/**
 * summarizeAvatarSignals(dataset, opts) — 合成/真实多模态行的描述性摘要（`microx-avatar-summary`）。
 * dataset：行数组或 {rows}；行：{state?, latents?, features|modalities?:{modality:[...]|null}, available?}。
 * 输出 n/stateCounts/missingStateCount/modalities{modality:{dim, featureNames, nValid, missingRate, mean[], sd[]}}/latentsMean/warnings。
 * 退化：invalid-input/empty-input/no-valid-rows（没有任何行含特征映射）。
 */
export function summarizeAvatarSignals(dataset, opts = {}) {
  const base = { schema: 'microx-avatar-summary', available: false, ...ENVELOPE };
  const rows = extractRows(dataset);
  if (!rows) return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  if (!rows.some((r) => rowFeatureMap(r) !== null)) return { ...base, reason: 'no-valid-rows' };
  const s = summarizeRows(rows);
  const warnings = s.warnings.slice();
  if (s.missingStateCount > 0) pushWarn(warnings, 'state-labels-missing');
  return { schema: 'microx-avatar-summary', available: true, reason: null, ...ENVELOPE, n: s.n, stateCounts: s.stateCounts, missingStateCount: s.missingStateCount, modalities: s.modalities, latentsMean: s.latentsMean, warnings };
}

// ---------------------------------------------------------------------------
// 两样本统计：KS 与 RBF-MMD 置换检验
// ---------------------------------------------------------------------------
/**
 * twoSampleKs(a, b) — 两样本 Kolmogorov–Smirnov 统计量（`microx-avatar-ks`）。
 * a/b：有限数值数组（非数值项过滤）；KS = max_v |F_a(v) − F_b(v)|（经验 CDF，含并列）；输出 ks/maxAt/direction('a>b'|'b>a'|'equal')/nA/nB。
 * 退化：invalid-input/empty-input。
 */
export function twoSampleKs(a, b) {
  const base = { schema: 'microx-avatar-ks', available: false, ...ENVELOPE };
  if (!Array.isArray(a) || !Array.isArray(b)) return { ...base, reason: 'invalid-input' };
  const A = a.filter(isFiniteNum).sort((x, y) => x - y);
  const B = b.filter(isFiniteNum).sort((x, y) => x - y);
  if (A.length === 0 || B.length === 0) return { ...base, reason: 'empty-input' };
  const pooled = [...new Set([...A, ...B])].sort((x, y) => x - y);
  let i = 0;
  let j = 0;
  let ks = -1;
  let maxAt = pooled[0];
  let diffAtMax = 0;
  for (const v of pooled) {
    while (i < A.length && A[i] <= v) i += 1;
    while (j < B.length && B[j] <= v) j += 1;
    const d = i / A.length - j / B.length;
    if (Math.abs(d) > ks + 1e-15) { ks = Math.abs(d); maxAt = v; diffAtMax = d; }
  }
  return { ...base, available: true, reason: null, ks: round6(ks), maxAt: round6(maxAt), direction: diffAtMax > 1e-12 ? 'a>b' : (diffAtMax < -1e-12 ? 'b>a' : 'equal'), nA: A.length, nB: B.length };
}

function takeEvenly(arr, m) {
  if (arr.length <= m) return arr.map((v) => v.slice());
  const out = [];
  for (let k = 0; k < m; k++) out.push(arr[Math.floor((k * arr.length) / m)].slice());
  return out;
}

/**
 * domainMmdTest(xs, xr, opts) — 两样本 RBF-MMD² 与确定性置换检验（`microx-avatar-mmd`）。
 * xs/xr：等维有限数值向量数组；按合并样本均值/标准差逐维标准化后计算 RBF 核（宽度带宽默认 median heuristic：
 *   合并点两两欧氏距离中位数；宽为 0 时回退 1）；统计量 = biased MMD² = mean(K_SS)+mean(K_RR)−2·mean(K_SR)。
 * opts：bandwidth(>0 覆盖；默认中位数)、permutations(9–1999，默认 49)、seed(默认 42)、alpha(默认 0.05)、
 *   maxSamples(每域最多使用样本数，默认 120，按等距抽取)、minSamples(默认 4)。置换：固定 RNG Fisher–Yates 重排域标签；
 *   p=(1+count(perm≥observed))/(perm+1)，significant = p≤alpha。
 * 输出 statistic/pValue/permutations/alpha/significant/bandwidth/nSynthetic/nReal/featureDim/seed/warnings；
 * 退化：invalid-input/empty-input/dim-mismatch/too-few-samples。
 */
export function domainMmdTest(xs, xr, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-mmd', available: false, ...ENVELOPE };
  if (!Array.isArray(xs) || !Array.isArray(xr)) return { ...base, reason: 'invalid-input' };
  const X = xs.filter((v) => Array.isArray(v) && v.length > 0 && v.every(isFiniteNum));
  const Y = xr.filter((v) => Array.isArray(v) && v.length > 0 && v.every(isFiniteNum));
  if (X.length === 0 || Y.length === 0) return { ...base, reason: 'empty-input' };
  const d = X[0].length;
  if (Y[0].length !== d || X.some((v) => v.length !== d) || Y.some((v) => v.length !== d)) return { ...base, reason: 'dim-mismatch', featureDim: d };
  const minSamples = intOpt(o.minSamples, 4, 2, 100000);
  if (X.length < minSamples || Y.length < minSamples) return { ...base, reason: 'too-few-samples', nSynthetic: X.length, nReal: Y.length, minSamples, featureDim: d };
  const maxSamples = intOpt(o.maxSamples, G.maxSamples, 4, 2000);
  const S = takeEvenly(X, maxSamples);
  const R = takeEvenly(Y, maxSamples);
  const nS = S.length;
  const nR = R.length;
  const N = nS + nR;
  const mean = new Array(d).fill(0);
  for (const v of S) for (let j = 0; j < d; j++) mean[j] += v[j];
  for (const v of R) for (let j = 0; j < d; j++) mean[j] += v[j];
  for (let j = 0; j < d; j++) mean[j] /= N;
  const varP = new Array(d).fill(0);
  const P = [...S, ...R];
  for (const v of P) for (let j = 0; j < d; j++) { const t = v[j] - mean[j]; varP[j] += t * t; }
  const sd = varP.map((v) => { const s = Math.sqrt(v / Math.max(1, N - 1)); return s > 1e-9 ? s : 1; });
  const Z = P.map((v) => v.map((x, j) => (x - mean[j]) / sd[j]));
  let bandwidth = isFiniteNum(o.bandwidth) && o.bandwidth > 0 ? o.bandwidth : null;
  if (bandwidth === null) {
    const dists = [];
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) { let s = 0; const a = Z[i]; const b = Z[j]; for (let k = 0; k < d; k++) { const t = a[k] - b[k]; s += t * t; } dists.push(Math.sqrt(s)); }
    dists.sort((a, b) => a - b);
    bandwidth = dists.length ? quantileSorted(dists, 0.5) : 1;
    if (!(bandwidth > 1e-9)) bandwidth = 1;
  }
  const K = Array.from({ length: N }, () => new Float64Array(N));
  const denom = 2 * bandwidth * bandwidth;
  for (let i = 0; i < N; i++) {
    K[i][i] = 1;
    for (let j = i + 1; j < N; j++) {
      let s = 0;
      const a = Z[i]; const b = Z[j];
      for (let k = 0; k < d; k++) { const t = a[k] - b[k]; s += t * t; }
      const v = Math.exp(-s / denom);
      K[i][j] = v; K[j][i] = v;
    }
  }
  const mmdGiven = (labels) => {
    let ss = 0; let rr = 0; let sr = 0;
    for (let i = 0; i < N; i++) {
      const li = labels[i];
      const row = K[i];
      if (li === 1) {
        for (let j = 0; j < N; j++) { if (labels[j] === 1) ss += row[j]; else sr += row[j]; }
      } else {
        for (let j = 0; j < N; j++) { if (labels[j] === 0) rr += row[j]; }
      }
    }
    return ss / (nS * nS) + rr / (nR * nR) - 2 * sr / (nS * nR);
  };
  const labels = new Int32Array(N);
  for (let i = 0; i < nS; i++) labels[i] = 1;
  const observed = mmdGiven(labels);
  const permutations = intOpt(o.permutations, G.permutations, 9, 1999);
  const seed = intOpt(o.seed, G.seed, -2147483648, 2147483647);
  const alpha = numOpt(o.alpha, G.alpha, 1e-6, 0.5);
  const rng = mulberry32(seed);
  const permLabels = new Int32Array(N);
  let exceed = 0;
  for (let p = 0; p < permutations; p++) {
    permLabels.set(labels);
    for (let i = N - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = permLabels[i]; permLabels[i] = permLabels[j]; permLabels[j] = tmp;
    }
    if (mmdGiven(permLabels) >= observed - 1e-12) exceed += 1;
  }
  const pValue = (1 + exceed) / (permutations + 1);
  const warnings = [];
  if (observed < 0) pushWarn(warnings, 'negative-mmd-estimate');
  return {
    ...base, available: true, reason: null, statistic: round6(observed), pValue: round6(pValue), permutations, alpha, significant: pValue <= alpha,
    bandwidth: round6(bandwidth), nSynthetic: nS, nReal: nR, featureDim: d, standardized: true, seed, exceedCount: exceed, warnings,
  };
}

// ---------------------------------------------------------------------------
// 合成-真实域差审计
// ---------------------------------------------------------------------------
function gapLevelOf({ smdMax, ksMax, logVarRatioMax, missingGap, mmdSig }, T) {
  if (smdMax >= T.smd.critical || ksMax >= T.ks.critical || logVarRatioMax >= T.logVarRatio.critical || missingGap >= T.missingGap.critical) return 'critical';
  if (smdMax >= T.smd.high || ksMax >= T.ks.high || logVarRatioMax >= T.logVarRatio.high || missingGap >= T.missingGap.high) return 'high';
  if (smdMax >= T.smd.moderate || ksMax >= T.ks.moderate || logVarRatioMax >= T.logVarRatio.moderate || missingGap >= T.missingGap.moderate || mmdSig) return 'moderate';
  return 'low';
}
function labelTvLevel(tv, T) {
  if (tv >= T.labelTv.critical) return 'critical';
  if (tv >= T.labelTv.high) return 'high';
  if (tv >= T.labelTv.moderate) return 'moderate';
  return 'low';
}
function meanSdOf(column) {
  const n = column.length;
  if (n === 0) return { mean: 0, sd: 0 };
  let s = 0;
  for (const v of column) s += v;
  const mean = s / n;
  let q = 0;
  for (const v of column) q += (v - mean) * (v - mean);
  return { mean, sd: Math.sqrt(q / Math.max(1, n - 1)) };
}
function featureLabel(m, dim, j) {
  const names = AVATAR_DEFAULTS.featureNames[m];
  return names && names.length === dim ? names[j] : `f${j + 1}`;
}
function computeLabelShift(sRows, rRows, T, minSamples) {
  const count = (rows, key) => {
    const m = new Map();
    let labeled = 0;
    for (const row of rows) {
      const v = isObj(row) ? (isStr(row[key]) ? row[key].trim() : null) : null;
      if (v === null) continue;
      labeled += 1;
      m.set(v, (m.get(v) || 0) + 1);
    }
    return { m, labeled };
  };
  const s = count(sRows, 'state');
  const r = count(rRows, 'state');
  const keys = [...new Set([...s.m.keys(), ...r.m.keys()])].sort();
  const avail = s.labeled > 0 && r.labeled > 0 && s.labeled >= Math.min(minSamples, 2) && r.labeled >= Math.min(minSamples, 2);
  const countsS = {}; const countsR = {}; const probsS = {}; const probsR = {};
  for (const k of keys) { countsS[k] = s.m.get(k) || 0; countsR[k] = r.m.get(k) || 0; probsS[k] = s.labeled ? countsS[k] / s.labeled : 0; probsR[k] = r.labeled ? countsR[k] / r.labeled : 0; }
  if (!avail) return { available: false, reason: keys.length === 0 ? 'no-state-labels' : 'too-few-labeled-rows', keys, countsSynthetic: countsS, countsReal: countsR, nSynthetic: s.labeled, nReal: r.labeled, tvDistance: null, jsdBits: null, level: null, warning: false };
  let tv = 0; let jsd = 0;
  for (const k of keys) {
    const p = probsS[k]; const q = probsR[k]; const m = 0.5 * (p + q);
    tv += 0.5 * Math.abs(p - q);
    if (p > 0) jsd += 0.5 * p * Math.log2(p / m);
    if (q > 0) jsd += 0.5 * q * Math.log2(q / m);
  }
  tv = round6(tv); jsd = round6(Math.max(0, jsd));
  return { available: true, reason: null, keys, countsSynthetic: countsS, countsReal: countsR, probabilitiesSynthetic: Object.fromEntries(keys.map((k) => [k, round6(probsS[k])])), probabilitiesReal: Object.fromEntries(keys.map((k) => [k, round6(probsR[k])])), nSynthetic: s.labeled, nReal: r.labeled, tvDistance: tv, jsdBits: jsd, level: labelTvLevel(tv, T), warning: tv >= T.labelTv.moderate };
}
function collectModality(rows, m) {
  const vecs = [];
  let dim = null;
  let malformed = 0;
  for (const row of rows) {
    const fm = rowFeatureMap(row);
    if (!fm) { malformed += 1; continue; }
    const v = modalityVector(row, m);
    if (!v) { if (fm[m] !== undefined && fm[m] !== null && !(isObj(row.available) && row.available[m] === false)) malformed += 1; continue; }
    if (dim === null) dim = v.length;
    if (v.length !== dim) { malformed += 1; continue; }
    vecs.push(v);
  }
  return { vecs, dim, malformed };
}

/**
 * auditDomainGap(synthetic, real, opts) — 合成-真实多模态域差审计（`microx-avatar-domain-gap`）。
 * synthetic/real：行数组或 {rows}；行 {state?, features|modalities:{modality:number[]|null}, available?}（缺失模态记 null/缺键）。
 * opts：alpha(0.05)、permutations(9–1999，默认 49)、minSamples(默认 8)、maxSamples(MMD 每域最多样本，默认 120)、seed(42)、
 *   bandwidth(可选，透传 MMD)。对每个共同模态：逐特征均值/标准差、SMD（合并标准差）、对数方差比 logVarRatio=ln((varS+1e-9)/(varR+1e-9))、
 *   两样本 KS（逐特征取最大）、RBF-MMD² 置换检验、缺失率差；按阈值 T（见 AVATAR_DEFAULTS.gap.thresholds）分级：
 *   critical 若任一 critical；high 若任一 high；moderate 若任一 moderate 或 MMD 显著；否则 low。
 *   整体 MMD：拼接所有纳入模态特征（完整行）后再做 MMD 置换检验；标签分布（state）TV/JSD 与分级；缺失率汇总；
 *   overallLevel = 所有模态级别、整体 MMD 显著（→moderate）、标签级别的最大者；status：low→pass、moderate→review、high/critical→fail；
 *   acceptable = status==='pass'（仅表示在此样本/阈值下未检出中高域差，不是等价性证明）。
 * 告警：synthetic-real-mean-shift / synthetic-real-variance-shift / synthetic-real-shape-shift / synthetic-real-distribution-shift /
 *   synthetic-real-missingness-mismatch / synthetic-real-label-shift / modalities-excluded / overall-mmd-unavailable /
 *   overall-distribution-shift。退化：invalid-input/empty-input/no-valid-rows/no-comparable-modalities。
 */
export function auditDomainGap(synthetic, real, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-domain-gap', available: false, syntheticOnly: true, noAccuracyClaim: true, ...ENVELOPE };
  const sRows = extractRows(synthetic);
  const rRows = extractRows(real);
  if (!sRows || !rRows) return { ...base, reason: 'invalid-input' };
  if (sRows.length === 0 || rRows.length === 0) return { ...base, reason: 'empty-input' };
  if (!sRows.some((r) => rowFeatureMap(r) !== null) || !rRows.some((r) => rowFeatureMap(r) !== null)) return { ...base, reason: 'no-valid-rows' };
  const alpha = numOpt(o.alpha, G.alpha, 1e-6, 0.5);
  const permutations = intOpt(o.permutations, G.permutations, 9, 1999);
  const minSamples = intOpt(o.minSamples, G.minSamples, 4, 10000);
  const maxSamples = intOpt(o.maxSamples, G.maxSamples, 4, 2000);
  const seed = intOpt(o.seed, G.seed, -2147483648, 2147483647);
  const bandwidthOpt = isFiniteNum(o.bandwidth) && o.bandwidth > 0 ? o.bandwidth : null;
  const T = G.thresholds;
  const found = new Set();
  for (const row of [...sRows, ...rRows]) { const fm = rowFeatureMap(row); if (fm) for (const k of Object.keys(fm)) found.add(k); }
  const ordered = [...AVATAR_DEFAULTS.modalities.filter((m) => found.has(m)), ...[...found].filter((m) => !AVATAR_DEFAULTS.modalities.includes(m)).sort()];
  const warnings = [];
  const excludedModalities = [];
  const modalitiesOut = [];
  const missingByModality = {};
  const labelShift = computeLabelShift(sRows, rRows, T, minSamples);
  if (labelShift.available && labelShift.warning) pushWarn(warnings, 'synthetic-real-label-shift');
  for (const m of ordered) {
    const cs = collectModality(sRows, m);
    const cr = collectModality(rRows, m);
    const nS = cs.vecs.length;
    const nR = cr.vecs.length;
    const missS = round6(1 - nS / sRows.length);
    const missR = round6(1 - nR / rRows.length);
    const missingGap = round6(Math.abs(missS - missR));
    missingByModality[m] = { missingSynthetic: missS, missingReal: missR, gap: missingGap };
    if (missingGap >= T.missingGap.moderate) pushWarn(warnings, 'synthetic-real-missingness-mismatch');
    if (nS === 0 || nR === 0) { excludedModalities.push({ modality: m, reason: 'modality-all-missing-one-side', nSynthetic: nS, nReal: nR }); pushWarn(warnings, 'modalities-excluded'); continue; }
    if (cs.dim === null || cr.dim === null) { excludedModalities.push({ modality: m, reason: 'no-valid-rows', nSynthetic: nS, nReal: nR }); pushWarn(warnings, 'modalities-excluded'); continue; }
    if (cs.dim !== cr.dim) { excludedModalities.push({ modality: m, reason: 'dimension-mismatch', dimSynthetic: cs.dim, dimReal: cr.dim, nSynthetic: nS, nReal: nR }); pushWarn(warnings, 'modalities-excluded'); continue; }
    if (nS < minSamples || nR < minSamples) { excludedModalities.push({ modality: m, reason: 'too-few-samples', nSynthetic: nS, nReal: nR, minSamples }); pushWarn(warnings, 'modalities-excluded'); continue; }
    const dim = cs.dim;
    const S = cs.vecs;
    const R = cr.vecs;
    const names = Array.from({ length: dim }, (_, j) => featureLabel(m, dim, j));
    const meanS = []; const meanR = []; const sdS = []; const sdR = []; const smd = []; const logVarRatio = []; const ks = [];
    let smdMax = 0; let smdMaxFeature = names[0]; let smdMeanAbs = 0;
    let logVarRatioMax = 0; let logVarRatioMaxFeature = names[0];
    let ksMax = 0; let ksMaxFeature = names[0];
    for (let j = 0; j < dim; j++) {
      const colS = S.map((v) => v[j]);
      const colR = R.map((v) => v[j]);
      const a = meanSdOf(colS);
      const b = meanSdOf(colR);
      const pooled = Math.max(1e-9, Math.sqrt((a.sd * a.sd + b.sd * b.sd) / 2));
      const d = (a.mean - b.mean) / pooled;
      const lvr = Math.log((a.sd * a.sd + 1e-9) / (b.sd * b.sd + 1e-9));
      const k = twoSampleKs(colS, colR);
      meanS.push(round6(a.mean)); meanR.push(round6(b.mean)); sdS.push(round6(a.sd)); sdR.push(round6(b.sd));
      smd.push(round6(d)); logVarRatio.push(round6(lvr)); ks.push(round6(k.available ? k.ks : 0));
      if (Math.abs(d) > smdMax) { smdMax = Math.abs(d); smdMaxFeature = names[j]; }
      smdMeanAbs += Math.abs(d);
      if (Math.abs(lvr) > logVarRatioMax) { logVarRatioMax = Math.abs(lvr); logVarRatioMaxFeature = names[j]; }
      if ((k.available ? k.ks : 0) > ksMax) { ksMax = k.available ? k.ks : 0; ksMaxFeature = names[j]; }
    }
    smdMeanAbs /= dim;
    const mmd = domainMmdTest(S, R, { permutations, seed, alpha, maxSamples, minSamples: 4, ...(bandwidthOpt ? { bandwidth: bandwidthOpt } : {}) });
    const level = gapLevelOf({ smdMax, ksMax, logVarRatioMax, missingGap, mmdSig: !!(mmd.available && mmd.significant) }, T);
    const mWarn = [];
    if (smdMax >= T.smd.moderate) pushWarn(mWarn, 'mean-shift');
    if (logVarRatioMax >= T.logVarRatio.moderate) pushWarn(mWarn, 'variance-shift');
    if (ksMax >= T.ks.moderate) pushWarn(mWarn, 'shape-shift');
    if (mmd.available && mmd.significant) pushWarn(mWarn, 'distribution-shift');
    modalitiesOut.push({
      modality: m, featureNames: names, featureDim: dim, nSynthetic: nS, nReal: nR, missingSynthetic: missS, missingReal: missR, missingGap,
      meanSynthetic: meanS, meanReal: meanR, sdSynthetic: sdS, sdReal: sdR, smd: smd.map(round6), logVarRatio: logVarRatio.map(round6), ks: ks.map(round6),
      smdMax: round6(smdMax), smdMaxFeature, smdMeanAbs: round6(smdMeanAbs), logVarRatioMax: round6(logVarRatioMax), logVarRatioMaxFeature,
      ksMax: round6(ksMax), ksMaxFeature, mmd, level, warnings: mWarn,
    });
    if (smdMax >= T.smd.moderate) pushWarn(warnings, 'synthetic-real-mean-shift');
    if (logVarRatioMax >= T.logVarRatio.moderate) pushWarn(warnings, 'synthetic-real-variance-shift');
    if (ksMax >= T.ks.moderate) pushWarn(warnings, 'synthetic-real-shape-shift');
    if (mmd.available && mmd.significant) pushWarn(warnings, 'synthetic-real-distribution-shift');
  }
  if (modalitiesOut.length === 0) {
    return {
      ...base, reason: 'no-comparable-modalities', nSyntheticRows: sRows.length, nRealRows: rRows.length, excludedModalities, labelShift, warnings,
      thresholds: JSON.parse(JSON.stringify(T)),
    };
  }
  // 整体 MMD（所有纳入模态的完整行拼接）
  const complete = (rows) => rows.filter((row) => modalitiesOut.every((mo) => { const v = modalityVector(row, mo.modality); return v !== null && v.length === mo.featureDim; }));
  const sComp = complete(sRows).map((row) => modalitiesOut.flatMap((mo) => modalityVector(row, mo.modality)));
  const rComp = complete(rRows).map((row) => modalitiesOut.flatMap((mo) => modalityVector(row, mo.modality)));
  let overallMmd;
  if (sComp.length < 4 || rComp.length < 4) overallMmd = { available: false, reason: 'too-few-complete-rows', nSynthetic: sComp.length, nReal: rComp.length };
  else {
    const res = domainMmdTest(sComp, rComp, { permutations, seed, alpha, maxSamples, minSamples: 4, ...(bandwidthOpt ? { bandwidth: bandwidthOpt } : {}) });
    overallMmd = res.available ? res : { available: false, reason: res.reason, nSynthetic: sComp.length, nReal: rComp.length };
  }
  if (!overallMmd.available) pushWarn(warnings, 'overall-mmd-unavailable');
  if (overallMmd.available && overallMmd.significant) pushWarn(warnings, 'overall-distribution-shift');
  const overallLevel = worstLevel([
    ...modalitiesOut.map((mo) => mo.level),
    labelShift.available ? labelShift.level : 'low',
    overallMmd.available && overallMmd.significant ? 'moderate' : 'low',
  ]);
  const status = overallLevel === 'low' ? 'pass' : (overallLevel === 'moderate' ? 'review' : 'fail');
  let dominant = modalitiesOut[0];
  for (const mo of modalitiesOut) {
    const a = LEVEL_RANK[mo.level]; const b = LEVEL_RANK[dominant.level];
    if (a > b || (a === b && (mo.smdMax > dominant.smdMax || (mo.smdMax === dominant.smdMax && mo.ksMax > dominant.ksMax)))) dominant = mo;
  }
  const gaps = Object.values(missingByModality).map((v) => v.gap);
  const missingness = { byModality: missingByModality, meanAbsGap: round6(gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length)), maxGap: round6(Math.max(0, ...gaps)) };
  return {
    ...base, available: true, reason: null, nSyntheticRows: sRows.length, nRealRows: rRows.length,
    modalities: modalitiesOut, comparableModalities: modalitiesOut.length, excludedModalities,
    overallMmd, labelShift, missingness,
    maxSmd: round6(Math.max(...modalitiesOut.map((mo) => mo.smdMax))), maxKs: round6(Math.max(...modalitiesOut.map((mo) => mo.ksMax))),
    maxLogVarRatio: round6(Math.max(...modalitiesOut.map((mo) => mo.logVarRatioMax))),
    overallLevel, status, acceptable: status === 'pass', dominantModality: dominant.modality, dominantFeature: dominant.smdMaxFeature, dominantLevel: dominant.level,
    warnings, options: { alpha, permutations, maxSamples, minSamples, seed, bandwidth: bandwidthOpt ?? 'median' },
    thresholds: JSON.parse(JSON.stringify(T)),
  };
}

// ---------------------------------------------------------------------------
// 防“合成自证”声明门禁
// ---------------------------------------------------------------------------
/**
 * auditSyntheticClaim(claim, opts) — 防“合成自证”声明门禁（`microx-avatar-claim-audit`）。
 * claim：{claimId?, metric?, claimedGain?, ci95?, training:{usedSynthetic?, sourceGeneratorId?, sourceConfigHash?},
 *   evaluation:{kind:'real'|'synthetic'|..., verifiedReal?|realDataVerified?, independent?, overlapsTraining?,
 *     sourceGeneratorId?, sourceConfigHash?}, subjectOverlap?, preprocessFitOnEval?, domainGap?:{acceptable?|status?}}
 * opts：{requireDomainGap=true}。六道门禁（全部通过才 claimable=true）：
 *   1) evaluation-real-data：评测数据须 kind='real'（否则 evaluated-on-synthetic-data；kind 非 real/synthetic → evaluation-not-real-data）；
 *   2) real-data-verified：真实数据须 verifiedReal/realDataVerified=true（否则 real-data-unverified，ACC-02）；
 *   3) evaluation-independence：evaluation.independent=true 且无 subjectOverlap/preprocessFitOnEval 且训练/评测 sourceGeneratorId 不同
 *      （否则 same-generator-evaluation / subject-overlap / preprocess-leakage / evaluation-not-independent）；
 *   4) domain-gap-audit：域差审计须存在且 pass/acceptable（否则 domain-gap-unaudited / domain-gap-unavailable / domain-gap-too-large；
 *      requireDomainGap=false 时缺审计仅告警）；
 *   5) uncertainty：若声明 claimedGain 则须为有限正数且 ci95=[lo,hi] 有限、lo>0（否则 gain-uncertain / gain-not-significant）；
 *   6) provenance：若 training.usedSynthetic=true 须给出非空 training.sourceGeneratorId（否则 missing-generator-provenance；
 *      缺少 sourceConfigHash 仅告警）。
 * 输出 claimable、verdict（全部通过→real-data-claimable；未通过且评测 kind 为 synthetic/avatar-synthetic/生成器 id→synthetic-only；否则→not-claimable）、
 *   gates[{id, passed, reason, detail}]、reasons、warnings。
 * 真实数据核验为调用方声明（verifiedReal=true 时告警 verification-caller-declared）；退化 invalid-claim。
 */
export function auditSyntheticClaim(claim, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-claim-audit', available: false, ...ENVELOPE };
  if (!isObj(claim)) return { ...base, reason: 'invalid-claim' };
  const training = isObj(claim.training) ? claim.training : {};
  const evaluation = isObj(claim.evaluation) ? claim.evaluation : {};
  const warnings = [];
  const W = (w) => pushWarn(warnings, w);
  const gate = (id, passed, reason, detail) => ({ id, passed: !!passed, reason: passed ? null : reason, detail: detail ?? null });
  const kind = isStr(evaluation.kind) ? evaluation.kind.trim() : null;
  const syntheticKind = kind === 'synthetic' || kind === 'avatar-synthetic' || kind === AVATAR_DEFAULTS.generatorId;
  const evalGen = isStr(evaluation.sourceGeneratorId) ? evaluation.sourceGeneratorId.trim() : null;
  const trainGen = isStr(training.sourceGeneratorId) ? training.sourceGeneratorId.trim() : null;
  const gates = [];
  // 1) evaluation-real-data
  if (kind === 'real') gates.push(gate('evaluation-real-data', true, null, { kind }));
  else if (syntheticKind) gates.push(gate('evaluation-real-data', false, 'evaluated-on-synthetic-data', { kind }));
  else gates.push(gate('evaluation-real-data', false, 'evaluation-not-real-data', { kind }));
  // 2) real-data-verified
  const verified = evaluation.verifiedReal === true || evaluation.realDataVerified === true;
  if (verified) { gates.push(gate('real-data-verified', true, null, { callerDeclared: true })); W('verification-caller-declared'); }
  else gates.push(gate('real-data-verified', false, 'real-data-unverified', { kind }));
  // 3) evaluation-independence
  if (trainGen !== null && evalGen !== null && trainGen === evalGen) gates.push(gate('evaluation-independence', false, 'same-generator-evaluation', { sourceGeneratorId: trainGen }));
  else if (claim.subjectOverlap === true || evaluation.overlapsTraining === true) gates.push(gate('evaluation-independence', false, 'subject-overlap', null));
  else if (claim.preprocessFitOnEval === true) gates.push(gate('evaluation-independence', false, 'preprocess-leakage', null));
  else if (evaluation.independent !== true) gates.push(gate('evaluation-independence', false, 'evaluation-not-independent', { independent: evaluation.independent === undefined ? null : evaluation.independent }));
  else gates.push(gate('evaluation-independence', true, null, null));
  // 4) domain-gap-audit
  const requireGap = o.requireDomainGap !== false;
  const gap = claim.domainGap;
  if (!isObj(gap)) {
    if (requireGap) gates.push(gate('domain-gap-audit', false, 'domain-gap-unaudited', null));
    else { gates.push(gate('domain-gap-audit', true, null, { required: false })); W('domain-gap-not-required'); }
  } else if (gap.available === false) {
    gates.push(gate('domain-gap-audit', false, 'domain-gap-unavailable', { reason: gap.reason ?? null }));
  } else {
    const acceptable = gap.acceptable === true || gap.status === 'pass' || gap.verdict === 'pass';
    const level = isStr(gap.overallLevel) ? gap.overallLevel : (isStr(gap.level) ? gap.level : null);
    if (acceptable) gates.push(gate('domain-gap-audit', true, null, { status: gap.status ?? gap.verdict ?? 'pass', overallLevel: level }));
    else gates.push(gate('domain-gap-audit', false, 'domain-gap-too-large', { status: gap.status ?? gap.verdict ?? null, overallLevel: level }));
  }
  // 5) uncertainty
  const hasGain = claim.claimedGain !== undefined && claim.claimedGain !== null;
  if (!hasGain) gates.push(gate('uncertainty', true, null, { claimedGain: null }));
  else if (!isFiniteNum(claim.claimedGain) || !(claim.claimedGain > 0) || !Array.isArray(claim.ci95) || claim.ci95.length !== 2 || !claim.ci95.every(isFiniteNum) || claim.ci95[1] < claim.ci95[0]) {
    gates.push(gate('uncertainty', false, 'gain-uncertain', { claimedGain: isFiniteNum(claim.claimedGain) ? claim.claimedGain : null }));
  } else if (!(claim.ci95[0] > 0)) {
    gates.push(gate('uncertainty', false, 'gain-not-significant', { ci95: [round6(claim.ci95[0]), round6(claim.ci95[1])] }));
  } else gates.push(gate('uncertainty', true, null, { claimedGain: round6(claim.claimedGain), ci95: [round6(claim.ci95[0]), round6(claim.ci95[1])] }));
  // 6) provenance
  if (training.usedSynthetic === true) {
    if (trainGen !== null) {
      gates.push(gate('provenance', true, null, { sourceGeneratorId: trainGen }));
      if (!isStr(training.sourceConfigHash)) W('missing-config-hash');
    } else gates.push(gate('provenance', false, 'missing-generator-provenance', { usedSynthetic: true }));
  } else gates.push(gate('provenance', true, null, { usedSynthetic: false }));
  const claimable = gates.every((g) => g.passed);
  const reasons = gates.filter((g) => !g.passed).map((g) => g.reason);
  const verdict = claimable ? 'real-data-claimable' : (syntheticKind ? 'synthetic-only' : 'not-claimable');
  return {
    ...base, available: true, reason: null, claimId: isStr(claim.claimId) ? claim.claimId.trim() : null, metric: isStr(claim.metric) ? claim.metric.trim() : null,
    syntheticOnly: true, claimable, verdict, gates, reasons, warnings,
    options: { requireDomainGap: requireGap },
    declared: {
      evaluationKind: kind, verifiedReal: verified, independent: evaluation.independent === true, trainingUsedSynthetic: training.usedSynthetic === true,
      sourceGeneratorId: trainGen, evaluationSourceGeneratorId: evalGen, claimedGain: hasGain ? (isFiniteNum(claim.claimedGain) ? round6(claim.claimedGain) : null) : null,
      ci95: Array.isArray(claim.ci95) && claim.ci95.length === 2 && claim.ci95.every(isFiniteNum) ? [round6(claim.ci95[0]), round6(claim.ci95[1])] : null,
    },
  };
}

// ---------------------------------------------------------------------------
// 端到端审计流水线 + Markdown 报告
// ---------------------------------------------------------------------------
/**
 * runAvatarAudit(opts) — 端到端数字人与域差审计流水线（`microx-avatar-audit-report`，syntheticOnly/noAccuracyClaim）。
 * opts：avatar（透传 simulateAvatarSignals 选项）、syntheticRows（可选：不生成、直接用给定合成行）、real（可选：参照/真实行集，
 *   数组或 {rows}；缺省时域差审计不可用并告警 real-sample-missing）、gap（透传 auditDomainGap）、claim（可选声明字段，默认以本生成器
 *   合成评测构造）、claimOptions（透传 auditSyntheticClaim）。流程：合成数据 → manifest/summary → 域差审计（若给 real）→
 *   声明门禁（claimedGain/ci95 等保留，缺省 evaluation 为同源合成评测 → 必不 claimable）。
 * 输出 manifest/synthetic{summary,rowCount,sample[≤2 行],channelMeans}/domainGap/claimAudit/claimable/verdict/warnings/options。
 */
export function runAvatarAudit(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-avatar-audit-report', available: false, syntheticOnly: true, noAccuracyClaim: true, ...ENVELOPE };
  const avatarOpts = isObj(o.avatar) ? o.avatar : {};
  let synRows;
  if (Array.isArray(o.syntheticRows) || (isObj(o.syntheticRows) && Array.isArray(o.syntheticRows.rows))) {
    synRows = extractRows(o.syntheticRows);
    if (!synRows || synRows.length === 0) return { ...base, reason: 'empty-synthetic-rows' };
  } else {
    const sim = simulateAvatarSignals(avatarOpts);
    if (!sim.available) return { ...base, reason: sim.reason || 'simulation-failed', simulation: sim };
    synRows = sim.rows;
  }
  const manifest = makeAvatarManifest(avatarOpts);
  const summary = summarizeAvatarSignals(synRows);
  if (!summary.available) return { ...base, reason: summary.reason || 'invalid-synthetic-rows', summary };
  const warnings = [];
  const W = (w) => pushWarn(warnings, w);
  const realRows = o.real === undefined || o.real === null ? null : extractRows(o.real);
  let domainGap = null;
  if (realRows) {
    domainGap = auditDomainGap(synRows, realRows, isObj(o.gap) ? o.gap : {});
    if (!domainGap.available) { W('domain-gap-unavailable'); if (domainGap.reason) W(`domain-gap-${domainGap.reason}`); }
    else for (const w of domainGap.warnings) W(w);
  } else {
    W('real-sample-missing');
  }
  const claimIn = isObj(o.claim) ? o.claim : {};
  const trainingIn = isObj(claimIn.training) ? claimIn.training : {};
  const evalIn = isObj(claimIn.evaluation) ? claimIn.evaluation : { kind: 'synthetic', sourceGeneratorId: manifest.generatorId, sourceConfigHash: manifest.configHash, independent: false };
  const gapForClaim = claimIn.domainGap !== undefined ? claimIn.domainGap
    : (domainGap && domainGap.available ? { acceptable: domainGap.acceptable, status: domainGap.status, overallLevel: domainGap.overallLevel } : (domainGap ? { available: false, reason: domainGap.reason } : undefined));
  const mergedClaim = {
    ...claimIn,
    training: { usedSynthetic: true, sourceGeneratorId: manifest.generatorId, sourceConfigHash: manifest.configHash, ...trainingIn },
    evaluation: evalIn,
    domainGap: gapForClaim,
  };
  const claimAudit = auditSyntheticClaim(mergedClaim, isObj(o.claimOptions) ? o.claimOptions : {});
  for (const w of claimAudit.warnings) W(w);
  const channelMeans = {};
  for (const m of AVATAR_DEFAULTS.modalities) channelMeans[m] = summary.modalities[m].mean;
  return {
    ...base, available: true, reason: null, manifest, synthetic: { summary, rowCount: synRows.length, sample: synRows.slice(0, 2), channelMeans },
    domainGap, gapAudited: !!(domainGap && domainGap.available), claimAudit, claimable: claimAudit.claimable, verdict: claimAudit.verdict,
    warnings, options: { avatar: { archetype: manifest.profileName, seed: manifest.seed, profile: manifest.profile }, gap: domainGap && domainGap.available ? domainGap.options : null, claimOptions: claimAudit.options },
  };
}

/**
 * renderAvatarAuditReport(report) — 将端到端审计报告/域差报告/声明门禁报告渲染为 Markdown（`microx-avatar-audit-markdown`）。
 * report：schema 为 microx-avatar-audit-report | microx-avatar-domain-gap | microx-avatar-claim-audit 的对象；
 *   返回 {available, reason, markdown, lines}（无效输入 available:false reason:'invalid-report'）。
 * Markdown 含标题、边界声明、生成器指纹、域差逐模态表（维度/样本量/缺失率/max|SMD|/max|logVarRatio|/maxKS/MMD²/MMD p/级别）、
 *   标签偏移、整体判定与告警、声明门禁表与理由；纯字符串拼接、确定性（无时间戳）。
 */
export function renderAvatarAuditReport(report) {
  const base = { schema: 'microx-avatar-audit-markdown', available: false, ...ENVELOPE };
  if (!isObj(report) || !['microx-avatar-audit-report', 'microx-avatar-domain-gap', 'microx-avatar-claim-audit'].includes(report.schema)) return { ...base, reason: 'invalid-report' };
  const L = [];
  L.push('# 数字人与域差审计报告');
  L.push('');
  L.push(`> 边界：${isStr(report.caveat) ? report.caveat : CAVEAT}`);
  L.push('');
  if (report.schema === 'microx-avatar-audit-report') {
    const m = report.manifest || {};
    L.push('## 生成器指纹');
    L.push(`- generatorId: ${m.generatorId ?? '—'}（version ${m.generatorVersion ?? '—'}，rules ${m.rulesVersion ?? '—'}）`);
    L.push(`- configHash: ${m.configHash ?? '—'}；rulesHash: ${m.rulesHash ?? '—'}；archetype: ${m.profileName ?? '—'}；seed: ${fmtNum(m.seed)}`);
    if (report.synthetic && report.synthetic.summary) L.push(`- 合成样本: n=${report.synthetic.rowCount}；正例/状态分布: ${JSON.stringify(report.synthetic.summary.stateCounts)}`);
    L.push('');
  }
  const gap = report.schema === 'microx-avatar-domain-gap' ? report : report.domainGap;
  if (gap) {
    L.push('## 合成-真实域差审计');
    if (!gap.available) L.push(`- 状态：不可用（${gap.reason ?? 'unknown'}）`);
    else {
      L.push(`- 样本量：合成 ${gap.nSyntheticRows} 行 / 真实参照 ${gap.nRealRows} 行；整体判定：**${gap.status}**（overallLevel=${gap.overallLevel}，acceptable=${gap.acceptable}）`);
      L.push(`- 主要差距模态：${gap.dominantModality}（${gap.dominantLevel}）；最大 |SMD| 特征：${gap.dominantFeature}（max|SMD|=${gap.maxSmd}，maxKS=${gap.maxKs}，max|logVarRatio|=${gap.maxLogVarRatio}）`);
      L.push('');
      L.push('| 模态 | 维度 | n(合成/真实) | 缺失率(合成/真实) | max|SMD| | max|logVarRatio| | maxKS | MMD² | MMD p | 级别 |');
      L.push('|---|---|---|---|---|---|---|---|---|---|');
      for (const mo of gap.modalities || []) {
        L.push(`| ${mo.modality} | ${mo.featureDim} | ${mo.nSynthetic}/${mo.nReal} | ${mo.missingSynthetic}/${mo.missingReal} | ${mo.smdMax} | ${mo.logVarRatioMax} | ${mo.ksMax} | ${fmtNum(mo.mmd && mo.mmd.statistic)} | ${fmtNum(mo.mmd && mo.mmd.pValue)} | ${mo.level} |`);
      }
      L.push('');
      const om = gap.overallMmd;
      L.push(`- 整体 MMD²：${om && om.available ? `${om.statistic}（p=${om.pValue}，permutations=${om.permutations}，significant=${om.significant}）` : `不可用（${om ? om.reason : 'n/a'}）`}`);
      const ls = gap.labelShift;
      L.push(`- 标签分布：${ls && ls.available ? `TV=${ls.tvDistance}，JSD=${ls.jsdBits} bits，级别=${ls.level}（合成 n=${ls.nSynthetic}/真实 n=${ls.nReal}）` : `不可用（${ls ? ls.reason : 'n/a'}）`}`);
      L.push(`- 缺失率差：meanAbsGap=${gap.missingness ? gap.missingness.meanAbsGap : '—'}，maxGap=${gap.missingness ? gap.missingness.maxGap : '—'}`);
      if (gap.excludedModalities && gap.excludedModalities.length) L.push(`- 排除模态：${gap.excludedModalities.map((x) => `${x.modality}(${x.reason})`).join('、')}`);
      L.push(`- 告警：${gap.warnings && gap.warnings.length ? gap.warnings.join('、') : '无'}`);
      L.push('- 说明：域差统计只描述给定样本的分布差异，pass 仅表示在此样本/阈值下未检出中高域差，不是等价性证明。');
    }
    L.push('');
  }
  const ca = report.schema === 'microx-avatar-claim-audit' ? report : report.claimAudit;
  if (ca) {
    L.push('## 防“合成自证”声明门禁');
    L.push(`- claimId: ${ca.claimId ?? '—'}；metric: ${ca.metric ?? '—'}；claimable=${ca.claimable}；verdict=${ca.verdict}`);
    L.push('');
    L.push('| 门禁 | 通过 | 原因 |');
    L.push('|---|---|---|');
    for (const g of ca.gates || []) L.push(`| ${g.id} | ${g.passed ? '是' : '否'} | ${g.reason ?? '—'} |`);
    L.push('');
    L.push(`- 未通过理由：${ca.reasons && ca.reasons.length ? ca.reasons.join('、') : '无'}`);
    L.push(`- 告警：${ca.warnings && ca.warnings.length ? ca.warnings.join('、') : '无'}`);
    L.push('- 说明：门禁只校验声明的数据来源/独立性/域差证据/不确定性/生成器溯源字段（真实数据核验为调用方声明），不替代真实数据审核。');
    L.push('');
  }
  if (report.schema === 'microx-avatar-audit-report') {
    L.push(`## 综合结论`);
    L.push(`- claimable=${report.claimable}；verdict=${report.verdict}；gapAudited=${report.gapAudited}；告警=${report.warnings && report.warnings.length ? report.warnings.join('、') : '无'}`);
  }
  const markdown = L.join('\n');
  return { ...base, available: true, reason: null, markdown, lines: L };
}