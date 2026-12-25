/**
 * latent-state.js — 多尺度潜状态粒子滤波离线工具（候选批次 93 / 第九十三批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把离散情绪/认知标签升级为连续潜状态后验与不确定性传播：
 *  - 4 个连续潜状态：valence（效价 [-1,1]）、arousal（唤醒 [0,1]）、load（认知负荷 [0,1]）、
 *    engagement（参与度 [0,1]）；
 *  - 3 个离散状态机制（calm / engaged / stressed）按连续时间近似马尔可夫链切换；
 *  - 多时间尺度：各潜状态具有不同 AR(1) 时间常数（arousal 快 ~6s、valence ~18s、engagement ~26s、load 慢 ~36s），
 *    与快/中/慢机制切换共同构成“多尺度”动态；
 *  - 观测模型：各维独立高斯噪声（可用 Huber 化对数似然限制极端值影响），缺失观测（null/非有限）只做预测不更新；
 *    明显超出合理观测范围的极端值被标为离群并跳过该维似然，防止单点异常拖垮粒子权重；
 *  - 滤波：确定性种子 bootstrap 粒子滤波（SIR），系统重采样（ESS < essThreshold·N），
 *    输出逐时刻加权后验均值/标准差、50/80/95% 可信区间、机制后验与有效样本量。
 *
 * 验收与校准：
 *  - `simulateLatentState` 生成带已知真值/机制轨迹/缺失与离群观测的合成序列；
 *  - `evaluateLatentStateFilter` 在合成状态空间上重复模拟+滤波，统计名义 50/80/95% 区间经验覆盖率、
 *    MAE/RMSE/bias、机制准确率与机制后验质量；
 *  - 合成生成器与滤波器共享模型；覆盖率只说明“在该合成状态空间与参数下粒子滤波管线近似自洽”，
 *    不代表真实情绪/负荷/参与度测量或真实被试的心理状态。
 *
 * 零静默错误契约：
 *  - 非法/缺失/非有限观测逐条归一或跳过并计数；不扩散 NaN/Infinity；
 *  - 退化输入返回 { available:false, reason } 而不抛错（CLI 退出 0 并提示不可用）；
 *  - 不修改入参；固定种子确定性可复现；输出可 JSON 往返。
 *
 * 边界声明：全部为合成潜变量、合成观测与启发式状态空间模型；该模块与 CLI 仅验证多尺度滤波、
 * 不确定性传播与覆盖率统计的工具链行为，不代表真实读心、真实情绪/负荷识别、真实准确率、现场性能、
 * 临床诊断或测谎结论；真实数据、真实模型参数与外部效度仍待 ACC-02 合规数据。
 */

const STATE_NAMES = ['valence', 'arousal', 'load', 'engagement'];

export const LATENT_STATE_MODEL = Object.freeze({
  states: Object.freeze([...STATE_NAMES]),
  bounds: Object.freeze({
    valence: Object.freeze([-1, 1]),
    arousal: Object.freeze([0, 1]),
    load: Object.freeze([0, 1]),
    engagement: Object.freeze([0, 1]),
  }),
  timescalesSec: Object.freeze({ valence: 18, arousal: 6, load: 36, engagement: 26 }),
  dynamicsSd: Object.freeze({ valence: 0.16, arousal: 0.13, load: 0.14, engagement: 0.15 }),
  regimes: Object.freeze([
    Object.freeze({
      id: 'calm', label: '平静', labelEn: 'Calm',
      mean: Object.freeze({ valence: 0.2, arousal: 0.3, load: 0.25, engagement: 0.45 }),
      dwellSec: 26,
      switchWeights: Object.freeze({ engaged: 0.6, stressed: 0.4 }),
    }),
    Object.freeze({
      id: 'engaged', label: '投入', labelEn: 'Engaged',
      mean: Object.freeze({ valence: 0.5, arousal: 0.55, load: 0.55, engagement: 0.8 }),
      dwellSec: 22,
      switchWeights: Object.freeze({ calm: 0.4, stressed: 0.6 }),
    }),
    Object.freeze({
      id: 'stressed', label: '压力', labelEn: 'Stressed',
      mean: Object.freeze({ valence: -0.35, arousal: 0.8, load: 0.85, engagement: 0.3 }),
      dwellSec: 16,
      switchWeights: Object.freeze({ calm: 0.7, engaged: 0.3 }),
    }),
  ]),
  priorRegimeWeights: Object.freeze([0.4, 0.35, 0.25]),
  initSd: 0.16,
  observationSd: Object.freeze({ valence: 0.2, arousal: 0.16, load: 0.18, engagement: 0.2 }),
  plausibleObservationBounds: Object.freeze({
    valence: Object.freeze([-2, 2]),
    arousal: Object.freeze([-0.5, 1.5]),
    load: Object.freeze([-0.5, 1.5]),
    engagement: Object.freeze([-0.5, 1.5]),
  }),
});

export const LATENT_STATE_DEFAULTS = Object.freeze({
  states: LATENT_STATE_MODEL.states,
  particleCount: 300,
  minParticles: 50,
  maxParticles: 2000,
  essThreshold: 0.5,
  robustZ: 5,
  defaultDt: 1,
  minDt: 0.01,
  maxDt: 60,
  maxSteps: 2000,
  seed: 42,
  initSd: LATENT_STATE_MODEL.initSd,
  observationSd: LATENT_STATE_MODEL.observationSd,
  simSteps: 120,
  simDt: 1,
  simSeed: 20261224,
  simMissingRate: 0.08,
  simOutlierRate: 0.02,
  simOutlierMargin: 0.8,
  evalTrials: 5,
  evalSteps: 120,
  evalSeed: 20261224,
  coverageTolerance: Object.freeze({ ci50: 0.08, ci80: 0.06, ci95: 0.04 }),
  minSteps: 5,
  maxSimSteps: 2000,
  minDtOption: 0.1,
  maxDtOption: 10,
  minTrials: 1,
  maxTrials: 50,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

const SCHEMAS = Object.freeze({
  filter: 'microx-latent-state-filter',
  internal: 'microx-latent-state-filter-state',
  synthetic: 'microx-latent-state-synthetic',
  score: 'microx-latent-state-score',
  evaluation: 'microx-latent-state-evaluation',
  fields: 'microx-latent-state-fields',
});

const CAVEAT = '多尺度潜状态粒子滤波为合成潜变量/合成观测与启发式状态空间工具链；覆盖率、误差与机制后验只验证该合成设置下的滤波管线，不代表真实读心、真实情绪/负荷识别、真实准确率或现场性能（真实数据待 ACC-02）。';

const BOUNDS = STATE_NAMES.map((n) => LATENT_STATE_MODEL.bounds[n]);
const PLAUSIBLE = STATE_NAMES.map((n) => LATENT_STATE_MODEL.plausibleObservationBounds[n]);
const TAU = STATE_NAMES.map((n) => LATENT_STATE_MODEL.timescalesSec[n]);
const DYN_SD = STATE_NAMES.map((n) => LATENT_STATE_MODEL.dynamicsSd[n]);
const REGIME_IDS = LATENT_STATE_MODEL.regimes.map((r) => r.id);
const REGIME_INDEX = Object.fromEntries(REGIME_IDS.map((id, i) => [id, i]));
const REGIME_MEANS = LATENT_STATE_MODEL.regimes.map((r) => STATE_NAMES.map((n) => r.mean[n]));
const REGIME_DWELL = LATENT_STATE_MODEL.regimes.map((r) => r.dwellSec);
const REGIME_SWITCH = LATENT_STATE_MODEL.regimes.map((r) => {
  const out = [];
  for (const [id, w] of Object.entries(r.switchWeights)) {
    if (Object.prototype.hasOwnProperty.call(REGIME_INDEX, id) && Number.isFinite(w) && w > 0) out.push([REGIME_INDEX[id], w]);
  }
  const total = out.reduce((s, [, w]) => s + w, 0);
  return out.map(([idx, w]) => [idx, w / total]);
});
const PRIOR_WEIGHTS = (() => {
  const raw = LATENT_STATE_MODEL.priorRegimeWeights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const total = raw.reduce((s, w) => s + w, 0);
  return total > 0 ? raw.map((w) => w / total) : REGIME_IDS.map(() => 1 / REGIME_IDS.length);
})();

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(v, 0, 1);
const round6 = (v) => {
  if (!isFiniteNum(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const roundArr6 = (arr) => arr.map((v) => round6(v));
const intOpt = (v, def, lo, hi) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  const i = Math.trunc(n);
  return i < lo ? lo : i > hi ? hi : i;
};
const numOpt = (v, def, lo, hi) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(n, lo, hi);
};
const objOpt = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

function pushWarning(warnings, text, cap = 20) {
  if (warnings.length < cap) warnings.push(text);
}

function makeOptions(opts = {}) {
  const o = objOpt(opts);
  const obsSrc = objOpt(o.observationSd);
  const obsSd = STATE_NAMES.map((n, j) => {
    const prev = Array.isArray(o.obsSd) ? o.obsSd[j] : undefined;
    const v = obsSrc[n] ?? (typeof o.observationSd === 'number' ? o.observationSd : prev);
    return isFiniteNum(v) && v > 0 ? clamp(v, 0.01, 5) : LATENT_STATE_MODEL.observationSd[n];
  });
  return {
    particleCount: intOpt(o.particleCount ?? o.particles, LATENT_STATE_DEFAULTS.particleCount, LATENT_STATE_DEFAULTS.minParticles, LATENT_STATE_DEFAULTS.maxParticles),
    essThreshold: numOpt(o.essThreshold, LATENT_STATE_DEFAULTS.essThreshold, 0.05, 0.95),
    robustZ: numOpt(o.robustZ, LATENT_STATE_DEFAULTS.robustZ, 2, 10),
    defaultDt: numOpt(o.defaultDt, LATENT_STATE_DEFAULTS.defaultDt, 0.05, 60),
    minDt: LATENT_STATE_DEFAULTS.minDt,
    maxDt: LATENT_STATE_DEFAULTS.maxDt,
    maxSteps: intOpt(o.maxSteps, LATENT_STATE_DEFAULTS.maxSteps, 1, 100000),
    seed: intOpt(o.seed, LATENT_STATE_DEFAULTS.seed, -2147483648, 2147483647),
    initSd: numOpt(o.initSd, LATENT_STATE_DEFAULTS.initSd, 0.01, 2),
    obsSd,
    coverageTolerance: {
      ci50: numOpt(o.coverageTolerance?.ci50, LATENT_STATE_DEFAULTS.coverageTolerance.ci50, 0, 0.5),
      ci80: numOpt(o.coverageTolerance?.ci80, LATENT_STATE_DEFAULTS.coverageTolerance.ci80, 0, 0.5),
      ci95: numOpt(o.coverageTolerance?.ci95, LATENT_STATE_DEFAULTS.coverageTolerance.ci95, 0, 0.5),
    },
  };
}

// ---------------------------------------------------------------------------
// 确定性 PRNG（mulberry32 风格，状态显式存入滤波状态对象以支持分步纯函数）
// ---------------------------------------------------------------------------
function rngNext(st) {
  st.s = (st.s + 0x6d2b79f5) | 0;
  let t = st.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function rngNormal(st) {
  const u1 = Math.max(1e-12, rngNext(st));
  const u2 = rngNext(st);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function drawCategorical(st, probs) {
  const u = rngNext(st);
  let acc = 0;
  for (let i = 0; i < probs.length; i++) {
    acc += probs[i];
    if (u < acc) return i;
  }
  return probs.length - 1;
}

function transitionRegime(regime, dt, st) {
  const dwell = REGIME_DWELL[regime];
  const pStay = Math.exp(-dt / Math.max(1e-6, dwell));
  if (rngNext(st) < pStay) return regime;
  const options = REGIME_SWITCH[regime];
  if (!options.length) return regime;
  const u = rngNext(st);
  let acc = 0;
  for (let i = 0; i < options.length; i++) {
    acc += options[i][1];
    if (u < acc) return options[i][0];
  }
  return options[options.length - 1][0];
}

function predictStepConstants(dt) {
  const phi = new Array(4);
  const noiseSd = new Array(4);
  for (let j = 0; j < 4; j++) {
    const p = Math.exp(-dt / TAU[j]);
    phi[j] = p;
    noiseSd[j] = DYN_SD[j] * Math.sqrt(Math.max(0, 1 - p * p));
  }
  return { phi, noiseSd };
}

// ---------------------------------------------------------------------------
// 观测归一化
// ---------------------------------------------------------------------------
/**
 * 归一化潜状态观测序列：接受数组或 { observations: [...] } / { samples: [...] }。
 * 每项 { t?, valence?, arousal?, load?, engagement? }；非有限/缺失值保留为 null；
 * 非对象项跳过并计数；按 t 稳定排序并统计乱序；t 缺失时按默认步长补齐。
 * @param {Array|object} input
 * @param {object} [opts]
 */
export function normalizeLatentObservations(input, opts = {}) {
  const O = makeOptions(opts);
  const base = { schema: 'microx-latent-state-normalized', evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel, noAccuracyClaim: true };
  if (!Array.isArray(input) && !(input && typeof input === 'object')) {
    return { ...base, available: false, reason: 'invalid-observations', observations: [], steps: 0, skipped: 0, reordered: 0, imputedTimes: 0, missingValues: 0, truncated: 0, warnings: [] };
  }
  let raw = input;
  if (!Array.isArray(raw)) {
    if (Array.isArray(raw.observations)) raw = raw.observations;
    else if (Array.isArray(raw.samples)) raw = raw.samples;
    else {
      return { ...base, available: false, reason: 'invalid-observations', observations: [], steps: 0, skipped: 0, reordered: 0, imputedTimes: 0, missingValues: 0, truncated: 0, warnings: [] };
    }
  }
  if (!raw.length) {
    return { ...base, available: false, reason: 'no-observations', observations: [], steps: 0, skipped: 0, reordered: 0, imputedTimes: 0, missingValues: 0, truncated: 0, warnings: [] };
  }
  const warnings = [];
  const rows = [];
  let skipped = 0;
  let imputedTimes = 0;
  let missingValues = 0;
  let truncated = 0;
  let prevT = null;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped += 1;
      pushWarning(warnings, `observation[${i}] 无效（非对象）已跳过`);
      continue;
    }
    if (rows.length >= O.maxSteps) {
      truncated += 1;
      continue;
    }
    let t;
    if (isFiniteNum(item.t)) t = item.t;
    else {
      t = prevT == null ? 0 : prevT + O.defaultDt;
      imputedTimes += 1;
      pushWarning(warnings, `observation[${i}] 缺少有效时间 t，按默认步长补齐`);
    }
    prevT = t;
    const row = { t, values: new Array(4).fill(null), present: [], missing: [] };
    const srcArr = Array.isArray(item.values) ? item.values : (item.values && typeof item.values === 'object' ? item.values : null);
    for (let j = 0; j < 4; j++) {
      const name = STATE_NAMES[j];
      let v;
      if (srcArr) v = Array.isArray(srcArr) ? srcArr[j] : srcArr[name];
      else v = item[name];
      if (isFiniteNum(v)) {
        row.values[j] = v;
        row.present.push(name);
      } else {
        row.values[j] = null;
        row.missing.push(name);
        missingValues += 1;
      }
    }
    rows.push(row);
  }
  if (!rows.length) {
    return { ...base, available: false, reason: 'no-valid-observations', observations: [], steps: 0, skipped, reordered: 0, imputedTimes, missingValues, truncated, warnings };
  }
  let reordered = 0;
  for (let i = 1; i < rows.length; i++) if (rows[i].t < rows[i - 1].t) reordered += 1;
  if (reordered > 0) {
    const decorated = rows.map((r, i) => ({ r, i }));
    decorated.sort((a, b) => (a.r.t - b.r.t) || (a.i - b.i));
    rows.length = 0;
    for (const d of decorated) rows.push(d.r);
    pushWarning(warnings, `观测时间非单调，已按 t 稳定排序（${reordered} 处）`);
  }
  if (truncated > 0) pushWarning(warnings, `观测超过 maxSteps=${O.maxSteps}，截断 ${truncated} 条`);
  const observations = rows.map((r) => ({
    t: round6(r.t),
    values: r.values.map((v) => (v == null ? null : round6(v))),
    present: r.present,
    missing: r.missing,
  }));
  return {
    ...base,
    available: true,
    observations,
    steps: observations.length,
    skipped,
    reordered,
    imputedTimes,
    missingValues,
    truncated,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 粒子滤波：初始化 / 单步 / 整段
// ---------------------------------------------------------------------------
function sampleInitialParticle(st, O) {
  const r = drawCategorical(st, PRIOR_WEIGHTS);
  const vals = new Array(4);
  for (let j = 0; j < 4; j++) {
    vals[j] = clamp(REGIME_MEANS[r][j] + rngNormal(st) * O.initSd, BOUNDS[j][0], BOUNDS[j][1]);
  }
  return { r, vals };
}

/** 新建粒子滤波状态（固定种子确定性初始化，不依赖 DOM）。 */
export function createLatentStateFilter(opts = {}) {
  const O = makeOptions(opts);
  const st = { s: O.seed | 0 };
  const N = O.particleCount;
  const x = new Float64Array(N * 4);
  const regimes = new Uint8Array(N);
  const weights = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const p = sampleInitialParticle(st, O);
    regimes[i] = p.r;
    for (let j = 0; j < 4; j++) x[i * 4 + j] = p.vals[j];
    weights[i] = 1 / N;
  }
  return {
    schema: SCHEMAS.internal,
    evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    available: true,
    particleCount: N,
    x,
    regimes,
    weights,
    rngState: st.s,
    lastT: null,
    stepIndex: 0,
    resampleCount: 0,
    options: O,
  };
}

function isValidFilterState(s) {
  if (!s || typeof s !== 'object' || s.schema !== SCHEMAS.internal || s.available !== true) return false;
  if (!Number.isInteger(s.particleCount) || s.particleCount < 1) return false;
  if (!s.x || s.x.length !== s.particleCount * 4) return false;
  if (!s.regimes || s.regimes.length !== s.particleCount) return false;
  if (!s.weights || s.weights.length !== s.particleCount) return false;
  if (!Number.isFinite(s.rngState)) return false;
  for (let i = 0; i < s.weights.length; i++) if (!isFiniteNum(s.weights[i])) return false;
  return true;
}

function weightedStats(x, weights, offset, N) {
  const pairs = new Array(N);
  let mean = 0;
  for (let i = 0; i < N; i++) {
    const w = weights[i];
    const v = x[i * 4 + offset];
    pairs[i] = [v, w];
    mean += w * v;
  }
  let varAcc = 0;
  for (let i = 0; i < N; i++) {
    const d = pairs[i][0] - mean;
    varAcc += pairs[i][1] * d * d;
  }
  const sd = Math.sqrt(Math.max(0, varAcc));
  pairs.sort((a, b) => a[0] - b[0]);
  const quant = (q) => {
    if (q <= 0) return pairs[0][0];
    if (q >= 1) return pairs[N - 1][0];
    let acc = 0;
    for (let i = 0; i < N; i++) {
      acc += pairs[i][1];
      if (acc >= q) return pairs[i][0];
    }
    return pairs[N - 1][0];
  };
  const q025 = quant(0.025);
  const q05 = quant(0.05);
  const q10 = quant(0.1);
  const q25 = quant(0.25);
  const q50 = quant(0.5);
  const q75 = quant(0.75);
  const q90 = quant(0.9);
  const q95 = quant(0.95);
  const q975 = quant(0.975);
  return {
    mean: round6(mean),
    sd: round6(sd),
    q05: round6(q05), q50: round6(q50), q95: round6(q95),
    ci50: [round6(q25), round6(q75)],
    ci80: [round6(q10), round6(q90)],
    ci95: [round6(q025), round6(q975)],
  };
}

function summarizeParticles(x, regimes, weights, N) {
  const states = {};
  for (let j = 0; j < 4; j++) states[STATE_NAMES[j]] = weightedStats(x, weights, j, N);
  const reg = new Array(REGIME_IDS.length).fill(0);
  for (let i = 0; i < N; i++) reg[regimes[i]] += weights[i];
  const total = reg.reduce((s, v) => s + v, 0);
  const regimePosterior = {};
  let mapIdx = 0;
  for (let k = 0; k < REGIME_IDS.length; k++) {
    const p = total > 0 ? reg[k] / total : 1 / REGIME_IDS.length;
    regimePosterior[REGIME_IDS[k]] = round6(p);
    if (p > reg[mapIdx]) mapIdx = k;
  }
  return { states, regimePosterior, mapRegime: REGIME_IDS[mapIdx] };
}

function parseStepObservation(observation, lastT, O) {
  const item = observation && typeof observation === 'object' && !Array.isArray(observation) ? observation : null;
  let t;
  if (item && isFiniteNum(item.t)) t = item.t;
  else t = lastT == null ? 0 : lastT + O.defaultDt;
  const values = new Array(4).fill(null);
  for (let j = 0; j < 4; j++) {
    const name = STATE_NAMES[j];
    let v;
    if (item) {
      if (item.values && Array.isArray(item.values)) v = item.values[j];
      else if (item.values && typeof item.values === 'object') v = item.values[name];
      else v = item[name];
    }
    values[j] = isFiniteNum(v) ? v : null;
  }
  return { t, values };
}

/**
 * 单步粒子滤波：预测（机制切换 + 多时间尺度 AR(1) + 截断到边界）→ 稳健观测似然 → 归一化权重 → 可选系统重采样。
 * 返回新状态（不修改入参 filterState）；缺测/离群观测只预测不更新；非法状态返回 available:false + reason。
 * @param {object} filterState createLatentStateFilter 返回的状态
 * @param {object|null} observation { t?, valence?, arousal?, load?, engagement? }（可缺测）
 * @param {object} [opts]
 */
export function stepLatentStateFilter(filterState, observation, opts = {}) {
  if (!isValidFilterState(filterState)) {
    return { available: false, reason: 'invalid-filter-state', state: null, step: null, evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel, noAccuracyClaim: true };
  }
  const override = opts && typeof opts === 'object' && Object.keys(opts).length > 0;
  const O = override ? makeOptions({ ...filterState.options, ...opts }) : filterState.options;
  const N = filterState.particleCount;
  const st = { s: filterState.rngState | 0 };
  const x = new Float64Array(filterState.x);
  const regimes = new Uint8Array(filterState.regimes);
  const weights = new Float64Array(filterState.weights);

  const obs = parseStepObservation(observation, filterState.lastT, O);
  const t = obs.t;
  const dt = filterState.lastT == null ? O.defaultDt : clamp(t - filterState.lastT, O.minDt, O.maxDt);

  // 1) 预测
  const { phi, noiseSd } = predictStepConstants(dt);
  for (let i = 0; i < N; i++) {
    const r = transitionRegime(regimes[i], dt, st);
    regimes[i] = r;
    const base = i * 4;
    const mean = REGIME_MEANS[r];
    for (let j = 0; j < 4; j++) {
      const v = mean[j] + phi[j] * (x[base + j] - mean[j]) + noiseSd[j] * rngNormal(st);
      x[base + j] = clamp(v, BOUNDS[j][0], BOUNDS[j][1]);
    }
  }

  // 2) 观测有效性分类（合理范围外视为离群，不参与似然）
  const observedIdx = [];
  const outlierIdx = [];
  const missingIdx = [];
  for (let j = 0; j < 4; j++) {
    const v = obs.values[j];
    if (v == null) missingIdx.push(j);
    else if (v < PLAUSIBLE[j][0] || v > PLAUSIBLE[j][1]) outlierIdx.push(j);
    else observedIdx.push(j);
  }

  // 3) 稳健对数似然（Huber 化平方残差，避免极端但仍在合理边缘的观测压垮权重）
  let weightUnderflow = false;  if (observedIdx.length > 0) {
    const logLik = new Float64Array(N);
    let maxLog = -Infinity;
    for (let i = 0; i < N; i++) {
      let ll = 0;
      const base = i * 4;
      for (let k = 0; k < observedIdx.length; k++) {
        const j = observedIdx[k];
        const z = (obs.values[j] - x[base + j]) / O.obsSd[j];
        const az = Math.abs(z);
        ll += az <= O.robustZ ? -0.5 * z * z : -(O.robustZ * az - 0.5 * O.robustZ * O.robustZ);
      }
      logLik[i] = ll;
      if (ll > maxLog) maxLog = ll;
    }
    let total = 0;
    for (let i = 0; i < N; i++) {
      const w = weights[i] * Math.exp(logLik[i] - maxLog);
      weights[i] = Number.isFinite(w) && w > 0 ? w : 0;
      total += weights[i];
    }
    if (!(total > 0) || !Number.isFinite(total)) {
      for (let i = 0; i < N; i++) weights[i] = 1 / N;
      weightUnderflow = true;
    } else {
      for (let i = 0; i < N; i++) weights[i] /= total;
    }
  }
  let sumW = 0;
  for (let i = 0; i < N; i++) sumW += weights[i];
  if (!(sumW > 0) || !Number.isFinite(sumW)) {
    for (let i = 0; i < N; i++) weights[i] = 1 / N;
    weightUnderflow = true;
  } else {
    for (let i = 0; i < N; i++) weights[i] /= sumW;
  }
  let sumW2 = 0;
  for (let i = 0; i < N; i++) sumW2 += weights[i] * weights[i];
  const ess = sumW2 > 0 ? 1 / sumW2 : N;

  // 4) 后验摘要（重采样前加权后验）
  const posterior = summarizeParticles(x, regimes, weights, N);

  // 5) 系统重采样（仅当 ESS 低于阈值）
  const resampled = ess < O.essThreshold * N;
  let outX = x;
  let outRegimes = regimes;
  let outWeights = weights;
  if (resampled) {
    const sysX = new Float64Array(N * 4);
    const sysR = new Uint8Array(N);
    const sysW = new Float64Array(N).fill(1 / N);
    const step = 1 / N;
    const u0 = rngNext(st) * step;
    const cumulative = new Float64Array(N);
    let acc = 0;
    for (let i = 0; i < N; i++) {
      acc += weights[i];
      cumulative[i] = acc;
    }
    let idx = 0;
    for (let i = 0; i < N; i++) {
      const pos = u0 + i * step;
      while (idx < N - 1 && cumulative[idx] < pos) idx += 1;
      sysR[i] = regimes[idx];
      for (let j = 0; j < 4; j++) sysX[i * 4 + j] = x[idx * 4 + j];
    }
    outX = sysX;
    outRegimes = sysR;
    outWeights = sysW;
  }

  const stepIndex = (filterState.stepIndex || 0) + 1;
  const state = {
    schema: SCHEMAS.internal,
    evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    available: true,
    particleCount: N,
    x: outX,
    regimes: outRegimes,
    weights: outWeights,
    rngState: st.s,
    lastT: t,
    stepIndex,
    resampleCount: (filterState.resampleCount || 0) + (resampled ? 1 : 0),
    options: O,
  };
  const step = {
    index: stepIndex,
    t: round6(t),
    dt: round6(dt),
    observed: observedIdx.length > 0,
    observedStates: observedIdx.map((j) => STATE_NAMES[j]),
    missingStates: missingIdx.map((j) => STATE_NAMES[j]),
    outlierStates: outlierIdx.map((j) => STATE_NAMES[j]),
    observedCount: observedIdx.length,
    missingCount: missingIdx.length,
    outlierCount: outlierIdx.length,
    ess: round6(ess),
    essRatio: round6(ess / N),
    resampled,
    weightUnderflow,
    regimePosterior: posterior.regimePosterior,
    mapRegime: posterior.mapRegime,
    states: posterior.states,
  };
  return { available: true, state, step, evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel, noAccuracyClaim: true };
}

function publicFilterOptions(O) {
  return {
    particleCount: O.particleCount,
    essThreshold: O.essThreshold,
    robustZ: O.robustZ,
    defaultDt: O.defaultDt,
    seed: O.seed,
    initSd: O.initSd,
    observationSd: Object.fromEntries(STATE_NAMES.map((n, j) => [n, O.obsSd[j]])),
    coverageTolerance: { ...O.coverageTolerance },
  };
}

/**
 * 对整段观测运行粒子滤波，返回逐时刻后验摘要、最终后验与诊断。
 * 缺测/极端观测不崩；空/全非法/非数组观测返回 available:false + reason。
 * @param {Array|object} observations
 * @param {object} [opts]
 */
export function runLatentStateFilter(observations, opts = {}) {
  const O = makeOptions(opts);
  const base = {
    schema: SCHEMAS.filter,
    evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    syntheticOnly: false,
  };
  const norm = normalizeLatentObservations(observations, opts);
  if (!norm.available) {
    return { ...base, available: false, reason: norm.reason, steps: [], summary: null, normalization: null, options: publicFilterOptions(O), warnings: norm.warnings || [], caveat: CAVEAT };
  }
  let state = createLatentStateFilter(opts);
  const steps = [];
  const warnings = [...norm.warnings];
  let outlierObservationCount = 0;
  let missingOnlySteps = 0;
  let resampledSteps = 0;
  let essSum = 0;
  let essMin = Infinity;
  for (let i = 0; i < norm.observations.length; i++) {
    const row = norm.observations[i];
    const obs = { t: row.t, values: row.values };
    const res = stepLatentStateFilter(state, obs);
    if (!res.available) {
      return { ...base, available: false, reason: res.reason, steps: [], summary: null, normalization: null, options: publicFilterOptions(O), warnings, caveat: CAVEAT };
    }
    state = res.state;
    steps.push(res.step);
    outlierObservationCount += res.step.outlierCount;
    if (!res.step.observed) missingOnlySteps += 1;
    if (res.step.resampled) resampledSteps += 1;
    essSum += res.step.ess;
    if (res.step.ess < essMin) essMin = res.step.ess;
    if (res.step.weightUnderflow) pushWarning(warnings, `step ${res.step.index} 粒子权重下溢，已回退均匀权重`);
  }
  const last = steps[steps.length - 1];
  const summary = {
    steps: steps.length,
    t: last.t,
    final: last,
    observedSteps: steps.length - missingOnlySteps,
    missingOnlySteps,
    outlierObservationCount,
    resampledSteps,
    resampleRate: round6(resampledSteps / steps.length),
    meanEss: round6(essSum / steps.length),
    minEss: round6(essMin),
    mapRegime: last.mapRegime,
  };
  return {
    ...base,
    available: true,
    steps,
    summary,
    normalization: {
      steps: norm.steps,
      skipped: norm.skipped,
      reordered: norm.reordered,
      imputedTimes: norm.imputedTimes,
      missingValues: norm.missingValues,
      truncated: norm.truncated,
    },
    options: publicFilterOptions(O),
    warnings,
    caveat: CAVEAT,
  };
}

// ---------------------------------------------------------------------------
// 合成状态空间模拟器
// ---------------------------------------------------------------------------
/**
 * 生成带已知真值、机制切换、缺失与离群观测的合成潜状态序列。
 * 默认 120 步 × 1s、seed=20261224、缺失率 0.08、离群率 0.02。
 * @param {object} [opts]
 */
export function simulateLatentState(opts = {}) {
  const o = objOpt(opts);
  const base = {
    schema: SCHEMAS.synthetic,
    evidenceLevel: 'synthetic_only',
    syntheticOnly: true,
    noAccuracyClaim: true,
  };
  const D = LATENT_STATE_DEFAULTS;
  const steps = intOpt(o.steps ?? o.simSteps, D.simSteps, D.minSteps, D.maxSimSteps);
  const dt = numOpt(o.dt ?? o.simDt, D.simDt, D.minDtOption, D.maxDtOption);
  const seed = intOpt(o.seed ?? o.simSeed, D.simSeed, -2147483648, 2147483647);
  const missingRate = numOpt(o.missingRate ?? o.simMissingRate, D.simMissingRate, 0, 0.95);
  const outlierRate = numOpt(o.outlierRate ?? o.simOutlierRate, D.simOutlierRate, 0, 0.5);
  const outlierMargin = numOpt(o.outlierMargin ?? o.simOutlierMargin, D.simOutlierMargin, 0.1, 5);
  const obsSrc = objOpt(o.observationSd);
  const obsSd = STATE_NAMES.map((n) => {
    const v = obsSrc[n] ?? (typeof o.observationSd === 'number' ? o.observationSd : undefined);
    return isFiniteNum(v) && v > 0 ? clamp(v, 0.01, 5) : LATENT_STATE_MODEL.observationSd[n];
  });
  const O = { ...makeOptions(o), obsSd, initSd: numOpt(o.initSd, D.initSd, 0.01, 2) };
  const st = { s: seed | 0 };
  let regime = drawCategorical(st, PRIOR_WEIGHTS);
  let x = new Array(4);
  for (let j = 0; j < 4; j++) x[j] = clamp(REGIME_MEANS[regime][j] + rngNormal(st) * O.initSd, BOUNDS[j][0], BOUNDS[j][1]);
  const truth = [];
  const observations = [];
  const regimeCounts = Object.fromEntries(REGIME_IDS.map((id) => [id, 0]));
  let switches = 0;
  let missingCount = 0;
  let outlierCount = 0;
  let missingValues = 0;
  let outlierValues = 0;
  for (let k = 0; k < steps; k++) {
    if (k > 0) {
      const nextRegime = transitionRegime(regime, dt, st);
      if (nextRegime !== regime) switches += 1;
      regime = nextRegime;
      const { phi, noiseSd } = predictStepConstants(dt);
      const mean = REGIME_MEANS[regime];
      for (let j = 0; j < 4; j++) {
        x[j] = clamp(mean[j] + phi[j] * (x[j] - mean[j]) + noiseSd[j] * rngNormal(st), BOUNDS[j][0], BOUNDS[j][1]);
      }
    }
    const t = round6(k * dt);
    regimeCounts[REGIME_IDS[regime]] += 1;
    truth.push({
      index: k,
      t,
      regime: REGIME_IDS[regime],
      regimeLabel: LATENT_STATE_MODEL.regimes[regime].label,
      values: x.map((v) => round6(v)),
    });
    const row = { t };
    let rowMissing = false;
    let rowOutlier = false;
    for (let j = 0; j < 4; j++) {
      const name = STATE_NAMES[j];
      const u = rngNext(st);
      if (u < missingRate) {
        row[name] = null;
        missingValues += 1;
        rowMissing = true;
        continue;
      }
      const u2 = rngNext(st);
      if (u2 < outlierRate) {
        const hi = PLAUSIBLE[j][1] + outlierMargin + 0.6 * rngNext(st);
        const lo = PLAUSIBLE[j][0] - outlierMargin - 0.6 * rngNext(st);
        row[name] = round6(rngNext(st) < 0.5 ? hi : lo);
        outlierValues += 1;
        rowOutlier = true;
        continue;
      }
      row[name] = round6(x[j] + rngNormal(st) * obsSd[j]);
    }
    if (rowMissing) missingCount += 1;
    if (rowOutlier) outlierCount += 1;
    observations.push(row);
  }
  const finalTruth = truth[truth.length - 1];
  return {
    ...base,
    available: true,
    seed,
    steps,
    dt,
    missingRate: round6(missingRate),
    outlierRate: round6(outlierRate),
    outlierMargin: round6(outlierMargin),
    observationSd: Object.fromEntries(STATE_NAMES.map((n, j) => [n, round6(obsSd[j])])),
    truth,
    observations,
    regimeCounts,
    regimeSwitches: switches,
    missingObservations: missingCount,
    outlierObservations: outlierCount,
    missingValues,
    outlierValues,
    finalTruth: { t: finalTruth.t, regime: finalTruth.regime, values: Object.fromEntries(STATE_NAMES.map((n, j) => [n, finalTruth.values[j]])) },
    options: { steps, dt, seed, missingRate: round6(missingRate), outlierRate: round6(outlierRate), outlierMargin: round6(outlierMargin) },
    caveat: CAVEAT,
  };
}

// ---------------------------------------------------------------------------
// 评分与校准评估
// ---------------------------------------------------------------------------
function coverageBlock(hits, total, nominal, tol) {
  const empirical = total > 0 ? hits / total : null;
  const gap = empirical == null ? null : empirical - nominal;
  return {
    nominal,
    empirical: empirical == null ? null : round6(empirical),
    gap: gap == null ? null : round6(gap),
    withinTolerance: gap == null ? false : Math.abs(gap) <= tol,
    tolerance: tol,
    hits,
    total,
  };
}

function addCoverage(acc, level, hit) {
  if (!acc[level]) acc[level] = { hits: 0, total: 0 };
  acc[level].total += 1;
  if (hit) acc[level].hits += 1;
}

function emptyCov() {
  return { ci50: { hits: 0, total: 0 }, ci80: { hits: 0, total: 0 }, ci95: { hits: 0, total: 0 } };
}

function finalizeCoverage(raw, tol) {
  return {
    ci50: coverageBlock(raw.ci50.hits, raw.ci50.total, 0.5, tol.ci50),
    ci80: coverageBlock(raw.ci80.hits, raw.ci80.total, 0.8, tol.ci80),
    ci95: coverageBlock(raw.ci95.hits, raw.ci95.total, 0.95, tol.ci95),
  };
}

function scoreInternal(filterResult, simulation, O) {
  const steps = filterResult.steps;
  const truth = simulation.truth;
  const n = Math.min(steps.length, truth.length);
  const covOverallRaw = emptyCov();
  const covByStateRaw = Object.fromEntries(STATE_NAMES.map((s) => [s, emptyCov()]));
  const errAcc = Object.fromEntries(STATE_NAMES.map((s) => [s, { abs: 0, sq: 0, bias: 0, sdSum: 0, n: 0 }]));
  let regimeCorrect = 0;
  let regimeTotal = 0;
  let regimeMass = 0;
  let matched = 0;
  for (let i = 0; i < n; i++) {
    const row = truth[i];
    const step = steps[i];
    if (!row || !step || !Array.isArray(row.values)) continue;
    matched += 1;
    for (let j = 0; j < 4; j++) {
      const name = STATE_NAMES[j];
      const tv = row.values[j];
      const st = step.states[name];
      if (!isFiniteNum(tv) || !st) continue;
      const hit50 = tv >= st.ci50[0] && tv <= st.ci50[1];
      const hit80 = tv >= st.ci80[0] && tv <= st.ci80[1];
      const hit95 = tv >= st.ci95[0] && tv <= st.ci95[1];
      addCoverage(covOverallRaw, 'ci50', hit50);
      addCoverage(covOverallRaw, 'ci80', hit80);
      addCoverage(covOverallRaw, 'ci95', hit95);
      addCoverage(covByStateRaw[name], 'ci50', hit50);
      addCoverage(covByStateRaw[name], 'ci80', hit80);
      addCoverage(covByStateRaw[name], 'ci95', hit95);
      const err = st.mean - tv;
      const e = errAcc[name];
      e.abs += Math.abs(err);
      e.sq += err * err;
      e.bias += err;
      e.sdSum += st.sd;
      e.n += 1;
    }
    if (row.regime && step.mapRegime) {
      regimeTotal += 1;
      if (row.regime === step.mapRegime) regimeCorrect += 1;
      const p = step.regimePosterior?.[row.regime];
      if (isFiniteNum(p)) regimeMass += p;
    }
  }
  if (matched === 0) return { available: false, reason: 'no-aligned-steps' };
  if (covOverallRaw.ci50.total === 0) return { available: false, reason: 'no-aligned-steps' };
  const overall = finalizeCoverage(covOverallRaw, O.coverageTolerance);
  const byState = Object.fromEntries(STATE_NAMES.map((s) => [s, finalizeCoverage(covByStateRaw[s], O.coverageTolerance)]));
  const accuracyByState = {};
  let allAbs = 0;
  let allSq = 0;
  let allSd = 0;
  let allN = 0;
  for (const s of STATE_NAMES) {
    const e = errAcc[s];
    const nS = e.n;
    accuracyByState[s] = {
      mae: nS ? round6(e.abs / nS) : null,
      rmse: nS ? round6(Math.sqrt(e.sq / nS)) : null,
      bias: nS ? round6(e.bias / nS) : null,
      meanPosteriorSd: nS ? round6(e.sdSum / nS) : null,
      n: nS,
    };
    allAbs += e.abs;
    allSq += e.sq;
    allSd += e.sdSum;
    allN += nS;
  }
  const calibrationOk = overall.ci50.withinTolerance && overall.ci80.withinTolerance && overall.ci95.withinTolerance;
  return {
    available: true,
    stepsMatched: matched,
    coverage: { overall, byState },
    accuracy: {
      byState: accuracyByState,
      overall: {
        mae: allN ? round6(allAbs / allN) : null,
        rmse: allN ? round6(Math.sqrt(allSq / allN)) : null,
        meanPosteriorSd: allN ? round6(allSd / allN) : null,
        n: allN,
      },
    },
    regime: {
      accuracy: regimeTotal ? round6(regimeCorrect / regimeTotal) : null,
      posteriorMassMean: regimeTotal ? round6(regimeMass / regimeTotal) : null,
      correct: regimeCorrect,
      total: regimeTotal,
    },
    calibrationOk,
    tolerances: { ...O.coverageTolerance },
  };
}

/**
 * 将一次滤波结果与同长度合成真值对齐，计算 50/80/95% 区间覆盖率、MAE/RMSE/bias 与机制准确率。
 * @param {object} filterResult runLatentStateFilter 输出
 * @param {object} simulation simulateLatentState 输出（需含 truth）
 * @param {object} [opts]
 */
export function scoreLatentStateFilter(filterResult, simulation, opts = {}) {
  const O = makeOptions(opts);
  const base = { schema: SCHEMAS.score, evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel, noAccuracyClaim: true };
  if (!filterResult || typeof filterResult !== 'object' || !filterResult.available || !Array.isArray(filterResult.steps)) {
    return { ...base, available: false, reason: 'invalid-filter-result' };
  }
  if (!simulation || typeof simulation !== 'object' || !simulation.available || !Array.isArray(simulation.truth)) {
    return { ...base, available: false, reason: 'invalid-simulation' };
  }
  if (!filterResult.steps.length || !simulation.truth.length) {
    return { ...base, available: false, reason: 'no-aligned-steps' };
  }
  const s = scoreInternal(filterResult, simulation, O);
  if (!s.available) return { ...base, ...s };
  return { ...base, ...s };
}

/**
 * 重复模拟 + 滤波 + 评分的合成校准评估（默认 5 次 × 120 步 × 300 粒子，seed=20261224）。
 * 输出名义 50/80/95 区间总体/逐状态经验覆盖率、容差内标记、误差/机制后验质量与诊断；
 * 全部为合成状态空间工具链验证，不代表真实准确率或真实心理状态测量。
 * @param {object} [opts]
 */
export function evaluateLatentStateFilter(opts = {}) {
  const o = objOpt(opts);
  const D = LATENT_STATE_DEFAULTS;
  const trials = intOpt(o.trials ?? o.evalTrials, D.evalTrials, D.minTrials, D.maxTrials);
  const steps = intOpt(o.steps ?? o.evalSteps, D.evalSteps, D.minSteps, D.maxSimSteps);
  const dt = numOpt(o.dt, D.simDt, D.minDtOption, D.maxDtOption);
  const baseSeed = intOpt(o.seed ?? o.evalSeed, D.evalSeed, -2147483648, 2147483647);
  const missingRate = numOpt(o.missingRate ?? o.simMissingRate, D.simMissingRate, 0, 0.95);
  const outlierRate = numOpt(o.outlierRate ?? o.simOutlierRate, D.simOutlierRate, 0, 0.5);
  const outlierMargin = numOpt(o.outlierMargin ?? o.simOutlierMargin, D.simOutlierMargin, 0.1, 5);
  const filterOpts = makeOptions(o);
  const O = { ...filterOpts, coverageTolerance: filterOpts.coverageTolerance };
  const base = {
    schema: SCHEMAS.evaluation,
    evidenceLevel: 'synthetic_only',
    syntheticOnly: true,
    noAccuracyClaim: true,
  };
  const emptyCovLocal = () => ({ ci50: { hits: 0, total: 0 }, ci80: { hits: 0, total: 0 }, ci95: { hits: 0, total: 0 } });
  const overallRaw = emptyCovLocal();
  const byStateRaw = Object.fromEntries(STATE_NAMES.map((s) => [s, emptyCovLocal()]));
  const errAcc = Object.fromEntries(STATE_NAMES.map((s) => [s, { abs: 0, sq: 0, bias: 0, sdSum: 0, n: 0 }]));
  let regimeCorrect = 0;
  let regimeTotal = 0;
  let regimeMass = 0;
  let trialCount = 0;
  let failedTrials = 0;
  let totalEss = 0;
  let totalResampled = 0;
  let totalSteps = 0;
  let totalMissingSteps = 0;
  let totalOutlierObs = 0;
  const trialsSummary = [];
  for (let k = 0; k < trials; k++) {
    const trialSeed = (baseSeed + k * 104729) | 0;
    const sim = simulateLatentState({ steps, dt, seed: trialSeed, missingRate, outlierRate, outlierMargin, observationSd: o.observationSd });
    const filter = runLatentStateFilter(sim.observations, { ...o, seed: trialSeed });
    if (!filter.available) {
      failedTrials += 1;
      trialsSummary.push({ trial: k + 1, seed: trialSeed, available: false, reason: filter.reason });
      continue;
    }
    const score = scoreLatentStateFilter(filter, sim, { coverageTolerance: O.coverageTolerance });
    if (!score.available) {
      failedTrials += 1;
      trialsSummary.push({ trial: k + 1, seed: trialSeed, available: false, reason: score.reason });
      continue;
    }
    trialCount += 1;
    for (const level of ['ci50', 'ci80', 'ci95']) {
      overallRaw[level].hits += score.coverage.overall[level].hits;
      overallRaw[level].total += score.coverage.overall[level].total;
    }
    for (const s of STATE_NAMES) {
      for (const level of ['ci50', 'ci80', 'ci95']) {
        byStateRaw[s][level].hits += score.coverage.byState[s][level].hits;
        byStateRaw[s][level].total += score.coverage.byState[s][level].total;
      }
      const e = errAcc[s];
      const src = score.accuracy.byState[s];
      e.n += src.n;
      e.abs += src.mae != null ? src.mae * src.n : 0;
      e.sq += src.rmse != null ? src.rmse * src.rmse * src.n : 0;
      e.bias += src.bias != null ? src.bias * src.n : 0;
      e.sdSum += src.meanPosteriorSd != null ? src.meanPosteriorSd * src.n : 0;
    }
    regimeCorrect += score.regime.correct;
    regimeTotal += score.regime.total;
    regimeMass += score.regime.posteriorMassMean != null ? score.regime.posteriorMassMean * score.regime.total : 0;
    totalEss += filter.summary.meanEss * filter.summary.steps;
    totalResampled += filter.summary.resampledSteps;
    totalSteps += filter.summary.steps;
    totalMissingSteps += filter.summary.missingOnlySteps;
    totalOutlierObs += filter.summary.outlierObservationCount;
    trialsSummary.push({
      trial: k + 1,
      seed: trialSeed,
      available: true,
      steps: filter.summary.steps,
      coverage95: score.coverage.overall.ci95.empirical,
      coverage80: score.coverage.overall.ci80.empirical,
      coverage50: score.coverage.overall.ci50.empirical,
      mae: score.accuracy.overall.mae,
      regimeAccuracy: score.regime.accuracy,
    });
  }
  if (trialCount === 0) {
    return { ...base, available: false, reason: 'all-trials-unavailable', trials, trialsSummary, caveat: CAVEAT };
  }
  const overall = finalizeCoverage(overallRaw, O.coverageTolerance);
  const byState = Object.fromEntries(STATE_NAMES.map((s) => [s, finalizeCoverage(byStateRaw[s], O.coverageTolerance)]));
  const accuracyByState = {};
  let allAbs = 0;
  let allSq = 0;
  let allSd = 0;
  let allN = 0;
  for (const s of STATE_NAMES) {
    const e = errAcc[s];
    accuracyByState[s] = {
      mae: e.n ? round6(e.abs / e.n) : null,
      rmse: e.n ? round6(Math.sqrt(e.sq / e.n)) : null,
      bias: e.n ? round6(e.bias / e.n) : null,
      meanPosteriorSd: e.n ? round6(e.sdSum / e.n) : null,
      n: e.n,
    };
    allAbs += e.abs;
    allSq += e.sq;
    allSd += e.sdSum;
    allN += e.n;
  }
  const calibrationOk = overall.ci50.withinTolerance && overall.ci80.withinTolerance && overall.ci95.withinTolerance;
  return {
    ...base,
    available: true,
    trials,
    trialsCompleted: trialCount,
    failedTrials,
    steps,
    dt,
    seed: baseSeed,
    particleCount: O.particleCount,
    missingRate: round6(missingRate),
    outlierRate: round6(outlierRate),
    coverage: { overall, byState },
    accuracy: {
      byState: accuracyByState,
      overall: {
        mae: allN ? round6(allAbs / allN) : null,
        rmse: allN ? round6(Math.sqrt(allSq / allN)) : null,
        meanPosteriorSd: allN ? round6(allSd / allN) : null,
        n: allN,
      },
    },
    regime: {
      accuracy: regimeTotal ? round6(regimeCorrect / regimeTotal) : null,
      posteriorMassMean: regimeTotal ? round6(regimeMass / regimeTotal) : null,
      correct: regimeCorrect,
      total: regimeTotal,
    },
    diagnostics: {
      meanEss: totalSteps ? round6(totalEss / totalSteps) : null,
      resampleRate: totalSteps ? round6(totalResampled / totalSteps) : null,
      missingOnlySteps: totalMissingSteps,
      outlierObservations: totalOutlierObs,
      totalSteps,
    },
    calibrationOk,
    tolerances: { ...O.coverageTolerance },
    trialsSummary,
    options: {
      trials, steps, dt, seed: baseSeed, particleCount: O.particleCount,
      missingRate: round6(missingRate), outlierRate: round6(outlierRate),
      essThreshold: O.essThreshold, robustZ: O.robustZ,
      observationSd: Object.fromEntries(STATE_NAMES.map((n, j) => [n, round6(O.obsSd[j])])),
    },
    caveat: CAVEAT,
  };
}

// ---------------------------------------------------------------------------
// 可选事件/报告/JSON 字段（紧凑、可安全嵌入导出；不修改入参）
// ---------------------------------------------------------------------------
/**
 * 将滤波结果压缩为可选的报告/JSON 字段（最终后验均值、可信区间、机制后验与不确定性）。
 * 不包含粒子数组；无有效最终状态时返回 available:false + reason。
 * @param {object} filterResult
 * @param {object} [opts]
 */
export function buildLatentStateFields(filterResult, opts = {}) {
  const o = objOpt(opts);
  const base = {
    schema: SCHEMAS.fields,
    evidenceLevel: LATENT_STATE_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    syntheticOnly: o.syntheticOnly === true,
  };
  if (!filterResult || typeof filterResult !== 'object' || !filterResult.available || !filterResult.summary || !filterResult.summary.final) {
    return { ...base, available: false, reason: filterResult && typeof filterResult === 'object' && filterResult.reason ? filterResult.reason : 'no-final-state', caveat: CAVEAT };
  }
  const final = filterResult.summary.final;
  const states = {};
  let sdSum = 0;
  let maxSd = 0;
  for (const name of STATE_NAMES) {
    const st = final.states?.[name];
    if (!st) {
      return { ...base, available: false, reason: 'invalid-final-state', caveat: CAVEAT };
    }
    states[name] = {
      mean: st.mean, sd: st.sd, q05: st.q05, q50: st.q50, q95: st.q95,
      ci50: [...st.ci50], ci80: [...st.ci80], ci95: [...st.ci95],
    };
    sdSum += st.sd;
    if (st.sd > maxSd) maxSd = st.sd;
  }
  return {
    ...base,
    available: true,
    t: final.t,
    steps: filterResult.summary.steps,
    mapRegime: final.mapRegime,
    regimePosterior: { ...final.regimePosterior },
    states,
    uncertainty: {
      meanSd: round6(sdSum / STATE_NAMES.length),
      maxSd: round6(maxSd),
      ess: final.ess,
      essRatio: final.essRatio,
      resampled: final.resampled,
    },
    timescalesSec: { ...LATENT_STATE_MODEL.timescalesSec },
    caveat: CAVEAT,
  };
}
