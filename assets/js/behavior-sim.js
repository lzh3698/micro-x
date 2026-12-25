/**
 * behavior-sim.js — 行为预测目标与端侧个性化仿真引擎（候选批次 98 / 第九十八批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“换挡 3（可验证的行为/选择/任务表现目标）+ 换挡 5（端侧个性化/联邦）”做成可复算的评估底座：
 *  - 合成纵向受试者数据：每个受试者有全局行为生成权重 + 个体偏移 + 随时间的缓慢漂移；
 *    二元行为（如任务失误/退出/风险选择）由特征的 logistic 模型生成；每位受试者的前若干轮为
 *    calibration（仅本地/联邦训练可用），其余为 holdout（仅评测用，训练函数一律排除并计数）；
 *  - 行为模型：L2 正则 logistic 回归（Newton–IRLS，确定性），支持无先验（λ||w||²，截距不罚）与
 *    proximal 先验（(λ/2)(||w−w0||²+(b−b0)²)）；单类/样本不足/非法行显式退化或跳过计数；
 *  - 预测效度评测协议：AUC、Brier、Brier skill、logLoss、ECE、校准差距、准确率@0.5；
 *  - 决策曲线分析（DCA）：逐阈值净获益、treat-all/treat-none 对照、最大净获益阈值与优于 treat-all 的阈值集合；
 *  - 本地小样本适配：`adaptLocalModel` 以全局模型为先验做 proximal 微调；样本不足/单类时回退先验并告警；
 *  - 联邦训练模拟：`simulateFederatedTraining` 多客户端多轮 proximal 本地训练 + 更新范数裁剪 +
 *    可选高斯机制 DP（按加/移除单个客户端敏感度 C/k 校准 σ）+ 不可变隐私预算账本（基本组合）；
 *  - 端到端个性化评估：`evaluatePersonalization`（LOSO 全局模型 vs 本地先验适配 vs 本地从零训练，
 *    受试者级配对 bootstrap 增益 CI + DCA + 泄漏守卫）与 `simulateOnDevicePersonalization`
 *    （合成数据 → 中心化面板 + DP 联邦面板 → 端侧适配 → 预测效度/DCA/隐私账本/泄漏守卫汇总）。
 *
 * 零静默错误契约：
 *  - 训练函数强制排除 phase/split 为 holdout/test/eval 的行并计数；不修改入参；不扩散 NaN/Infinity；输出可 JSON 往返；
 *  - 退化输入返回 { available:false, reason } 而不抛错；固定种子（mulberry32）确定性可复现。
 *
 * 边界声明：全部为合成纵向受试者数据、合成行为标签、合成特征与工具链验证；行为生成模型、特征含义、
 * 个体偏移/漂移幅度、联邦客户端数量与隐私参数均为理想化/启发式设定；AUC/Brier/DCA 数值与个性化增益
 * 仅说明在该合成设定下评估管线可运行、可回归、可对照，不代表真实人类行为预测准确率、真实临床/商业净获益、
 * 真实个性化效果或真实差分隐私部署保证；真实数据、伦理审批与外部效度仍待 ACC-02。
 */

export const BEHAVIOR_DEFAULTS = Object.freeze({
  subjects: 40,
  rounds: 60,
  calibrationRounds: 20,
  evalRounds: 40,
  features: 6,
  featureNames: Object.freeze(['stress', 'load', 'engagement', 'recentPerformance', 'taskDifficulty', 'habit']),
  featureAr: Object.freeze([0.4, 0.35, 0.5, 0.25, 0.2, 0.5]),
  globalIntercept: -0.3,
  globalWeights: Object.freeze([0.85, 0.7, 0.8, 1.1, -0.55, 0.45]),
  subjectWeightSd: 0.8,
  subjectInterceptSd: 0.8,
  driftScale: 0.1,
  driftWeightSd: 0.2,
  driftInterceptSd: 0.2,
  seed: 20261224,
  globalLambda: 1.0,
  localLambda: 2.0,
  scratchLambda: 2.0,
  minModelSamples: 3,
  maxIter: 50,
  tol: 1e-8,
  thresholds: Object.freeze([0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]),
  maxThresholds: 99,
  minEvalSamples: 4,
  eceBins: 10,
  logLossClip: 1e-9,
  bootstrapResamples: 200,
  bootstrapMinSubjects: 5,
  seedBootstrap: 42,
  federatedRounds: 4,
  clientsPerRound: 24,
  fedLocalLambda: 2.0,
  clipNorm: 1.5,
  dp: true,
  epsilonPerRound: 4.0,
  deltaPerRound: 1e-5,
  epsilonTotal: null,
  deltaTotal: null,
  seedFederated: 42,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

const CAVEAT = '行为预测与端侧个性化仿真仅以合成纵向受试者数据、合成行为标签与工具链验证；特征含义、行为生成模型、个体偏移/漂移、联邦客户端数量与隐私参数均为理想化/启发式设定，AUC/Brier/决策曲线与个性化增益、隐私账本只说明在该合成设定下管线可运行/可回归/可对照，不代表真实人类行为预测准确率、真实临床或商业净收益、真实个性化效果或真实差分隐私部署保证；真实数据、伦理审批与外部效度仍待 ACC-02。';
const ENVELOPE = { evidenceLevel: BEHAVIOR_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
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
function gaussianFromRng(rng) {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
const sigmoid = (z) => 1 / (1 + Math.exp(-clamp(z, -60, 60)));
const dotWithIntercept = (theta, x) => { let z = theta[0]; for (let j = 0; j < x.length; j++) z += theta[j + 1] * x[j]; return z; };

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row) => row.slice());
  const v = b.slice();
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    if (piv !== col) { [M[piv], M[col]] = [M[col], M[piv]]; [v[piv], v[col]] = [v[col], v[piv]]; }
    const d = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / d;
      if (f === 0) continue;
      for (let c = col; c < n; c++) M[r][c] -= f * M[col][c];
      v[r] -= f * v[col];
    }
  }
  const out = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = v[i];
    for (let c = i + 1; c < n; c++) s -= M[i][c] * out[c];
    out[i] = s / M[i][i];
  }
  return out;
}

// ---------------------------------------------------------------------------
// 合成纵向受试者行为数据
// ---------------------------------------------------------------------------
/**
 * makeSyntheticBehaviorData(opts) — 合成纵向受试者二元行为数据（`microx-behavior-synthetic`，syntheticOnly/noAccuracyClaim）。
 * opts：subjects(默认 40)、rounds(默认 60)、calibrationRounds(默认 20；仅训练/适配可用)、
 *       features(默认 6；与默认 globalWeights 长度一致时使用之，否则全局权重取均匀 0.5)、seed(默认 20261224)、
 *       globalIntercept、globalWeights、subjectWeightSd、subjectInterceptSd、driftScale、driftWeightSd、driftInterceptSd。
 * 生成：每位受试者：特征为独立 AR(1) 过程（stationary sd=1）；真值权重 w_s(t)=globalWeights+个体偏移+漂移×(t 中心化进度)；
 *      行为 ~ Bernoulli(sigmoid(b_s(t)+w_s(t)·x_t))。行：{subject, subjectIndex, t, round, phase:'calibration'|'holdout',
 *      features:[...], behavior:0|1, truthProbability}；subjects[] 含 id/index/truth（intercept/weights/drift）、行计数。
 * 参数处理：数值选项一律夹取到合法范围（subjects 2–500、rounds 4–500、features 1–16、calibrationRounds 2–rounds−1；
 *       非数值取默认；globalWeights 长度不符或含非法值时回退默认/均匀 0.5），因此始终返回 available:true 的合成数据。
 */
export function makeSyntheticBehaviorData(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-synthetic', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  const subjects = intOpt(o.subjects, BEHAVIOR_DEFAULTS.subjects, 2, 500);
  const rounds = intOpt(o.rounds, BEHAVIOR_DEFAULTS.rounds, 4, 500);
  const d = intOpt(o.features, BEHAVIOR_DEFAULTS.features, 1, 16);
  const calibrationRounds = intOpt(o.calibrationRounds, Math.min(BEHAVIOR_DEFAULTS.calibrationRounds, rounds - 1), 2, rounds - 1);
  const evalRounds = rounds - calibrationRounds;
  const seed = intOpt(o.seed, BEHAVIOR_DEFAULTS.seed, -2147483648, 2147483647);
  const weightSd = numOpt(o.subjectWeightSd, BEHAVIOR_DEFAULTS.subjectWeightSd, 0, 5);
  const interceptSd = numOpt(o.subjectInterceptSd, BEHAVIOR_DEFAULTS.subjectInterceptSd, 0, 5);
  const driftScale = numOpt(o.driftScale, BEHAVIOR_DEFAULTS.driftScale, 0, 2);
  const driftWeightSd = numOpt(o.driftWeightSd, BEHAVIOR_DEFAULTS.driftWeightSd, 0, 3);
  const driftInterceptSd = numOpt(o.driftInterceptSd, BEHAVIOR_DEFAULTS.driftInterceptSd, 0, 3);
  const globalIntercept = isFiniteNum(o.globalIntercept) ? o.globalIntercept : BEHAVIOR_DEFAULTS.globalIntercept;
  let globalWeights = null;
  if (Array.isArray(o.globalWeights) && o.globalWeights.length === d && o.globalWeights.every(isFiniteNum)) globalWeights = o.globalWeights.slice();
  else if (Array.isArray(BEHAVIOR_DEFAULTS.globalWeights) && BEHAVIOR_DEFAULTS.globalWeights.length === d) globalWeights = [...BEHAVIOR_DEFAULTS.globalWeights];
  else globalWeights = new Array(d).fill(0.5);
  const phi = Array.from({ length: d }, (_, j) => (j < BEHAVIOR_DEFAULTS.featureAr.length ? BEHAVIOR_DEFAULTS.featureAr[j] : 0.3));
  const rng = mulberry32(seed);
  const rows = [];
  const subjectDefs = [];
  for (let s = 0; s < subjects; s++) {
    const deltaW = globalWeights.map(() => weightSd * gaussianFromRng(rng));
    const deltaB = interceptSd * gaussianFromRng(rng);
    const driftW = globalWeights.map(() => driftScale * driftWeightSd * gaussianFromRng(rng));
    const driftB = driftScale * driftInterceptSd * gaussianFromRng(rng);
    const x = phi.map((p) => Math.sqrt(Math.max(1e-6, 1 - p * p)) * gaussianFromRng(rng));
    const id = `S${String(s + 1).padStart(2, '0')}`;
    let positives = 0;
    for (let t = 0; t < rounds; t++) {
      const lag = rounds > 1 ? (t - (rounds - 1) / 2) / ((rounds - 1) / 2) : 0;
      for (let j = 0; j < d; j++) x[j] = phi[j] * x[j] + Math.sqrt(Math.max(1e-6, 1 - phi[j] * phi[j])) * gaussianFromRng(rng);
      const b = globalIntercept + deltaB + driftB * lag;
      let z = b;
      for (let j = 0; j < d; j++) z += (globalWeights[j] + deltaW[j] + driftW[j] * lag) * x[j];
      const p = clamp(sigmoid(z), 1e-6, 1 - 1e-6);
      const behavior = rng() < p ? 1 : 0;
      positives += behavior;
      rows.push({
        subject: id, subjectIndex: s, t, round: t, phase: t < calibrationRounds ? 'calibration' : 'holdout',
        features: x.map(round6), behavior, truthProbability: round6(p),
      });
    }
    subjectDefs.push({
      id, index: s, calibrationRows: calibrationRounds, holdoutRows: evalRounds, positives, prevalence: round6(positives / rounds),
      truth: {
        intercept: round6(globalIntercept + deltaB), weights: globalWeights.map((w, j) => round6(w + deltaW[j])),
        driftIntercept: round6(driftB), driftWeights: driftW.map(round6),
      },
    });
  }
  return {
    ...base, available: true, reason: null, subjectsCount: subjects, rounds, calibrationRounds, evalRounds, features: d,
    featureNames: d === BEHAVIOR_DEFAULTS.features ? [...BEHAVIOR_DEFAULTS.featureNames] : Array.from({ length: d }, (_, j) => `f${j + 1}`),
    seed, globalIntercept: round6(globalIntercept), globalWeights: globalWeights.map(round6),
    parameters: { subjectWeightSd: weightSd, subjectInterceptSd: interceptSd, driftScale, driftWeightSd, driftInterceptSd },
    subjects: subjectDefs, rows, rowCount: rows.length,
    split: { calibrationRows: rows.filter((r) => r.phase === 'calibration').length, holdoutRows: rows.filter((r) => r.phase === 'holdout').length },
  };
}

// ---------------------------------------------------------------------------
// 行为模型：L2 logistic（Newton–IRLS）+ 预测
// ---------------------------------------------------------------------------
function extractModelRows(rows, d) {
  const xs = [];
  const ys = [];
  let excludedHoldout = 0;
  let skippedInvalid = 0;
  let dEff = d;
  for (const row of rows) {
    if (!row || !isObj(row)) { skippedInvalid += 1; continue; }
    if (dEff == null) {
      if (!Array.isArray(row.features) || row.features.length === 0) { skippedInvalid += 1; continue; }
      dEff = row.features.length;
    }
    if (row.phase === 'holdout' || row.phase === 'test' || row.phase === 'eval' || row.phase === 'evaluation' || row.split === 'test' || row.split === 'holdout' || row.split === 'eval') {
      excludedHoldout += 1; continue;
    }
    const yRaw = row.behavior !== undefined ? row.behavior : (row.outcome !== undefined ? row.outcome : (row.y !== undefined ? row.y : row.label));
    let y = null;
    if (yRaw === true || yRaw === 1) y = 1;
    else if (yRaw === false || yRaw === 0) y = 0;
    if (y === null || !Array.isArray(row.features) || row.features.length !== dEff || !row.features.every(isFiniteNum)) { skippedInvalid += 1; continue; }
    xs.push(row.features);
    ys.push(y);
  }
  return { xs, ys, d: dEff, excludedHoldout, skippedInvalid };
}

/**
 * fitBehaviorModel(rows, opts) — L2 正则 logistic 回归（Newton–IRLS，确定性，`microx-behavior-model`）。
 * rows：{features:[...], behavior|outcome|y:0|1, phase?, split?}；phase 为 holdout/test/eval 或 split 为 test/holdout/eval 的行
 *      一律排除并计入 excludedHoldout（泄漏守卫，holdoutRowsUsed=0）。
 * opts：lambda(L2 系数；无先验时只罚斜率，默认 1.0；有先验时为 (λ/2)(||w−w0||²+(b−b0)²))、prior({intercept,weights})、
 *       featureDim(可选，默认取首条有效特征维度)、minSamples(默认 3)、maxIter(默认 50)、tol(默认 1e-8)。
 * 退化 reason：invalid-input/empty-input/invalid-features/invalid-prior/no-valid-rows/too-few-samples/single-class。
 * 输出 intercept/weights（6 位小数）、n/positives/negatives/excludedHoldout/skippedInvalid/iterations/converged/
 *      meanLogLoss/leakGuard{excludedHoldoutRows,holdoutRowsUsed:0,usedPhases}；warning：not-converged/large-weights。
 */
export function fitBehaviorModel(rows, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-model', available: false, ...ENVELOPE };
  if (!Array.isArray(rows)) return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const prior = o.prior !== undefined ? o.prior : null;
  const ex0 = extractModelRows(rows, null);
  const d = ex0.d;
  if (!d) return { ...base, reason: 'invalid-features' };
  if (prior !== null) {
    if (!isObj(prior) || !isFiniteNum(prior.intercept) || !Array.isArray(prior.weights) || prior.weights.length !== d || !prior.weights.every(isFiniteNum)) {
      return { ...base, reason: 'invalid-prior', featureDim: d };
    }
  }
  const { xs, ys, excludedHoldout, skippedInvalid } = ex0;
  const minSamples = intOpt(o.minSamples, BEHAVIOR_DEFAULTS.minModelSamples, 1, 100000);
  if (xs.length === 0) return { ...base, reason: 'no-valid-rows', featureDim: d, excludedHoldout, skippedInvalid };
  if (xs.length < minSamples) return { ...base, reason: 'too-few-samples', featureDim: d, n: xs.length, minSamples, excludedHoldout, skippedInvalid };
  let positives = 0;
  for (const y of ys) positives += y;
  const negatives = xs.length - positives;
  if (positives === 0 || negatives === 0) return { ...base, reason: 'single-class', featureDim: d, n: xs.length, positives, negatives, excludedHoldout, skippedInvalid };
  const lambda = numOpt(o.lambda, BEHAVIOR_DEFAULTS.globalLambda, 0, 10000);
  const maxIter = intOpt(o.maxIter, BEHAVIOR_DEFAULTS.maxIter, 1, 500);
  const tol = numOpt(o.tol, BEHAVIOR_DEFAULTS.tol, 1e-14, 1e-2);
  const p = d + 1;
  const theta0 = prior ? [prior.intercept, ...prior.weights] : new Array(p).fill(0);
  const theta = theta0.slice();
  let converged = false;
  let iterations = 0;
  for (let it = 0; it < maxIter; it++) {
    iterations = it + 1;
    const g = new Array(p).fill(0);
    const H = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const z = dotWithIntercept(theta, x);
      const pr = sigmoid(z);
      const r = pr - ys[i];
      const w = Math.max(pr * (1 - pr), 1e-9);
      g[0] += r;
      H[0][0] += w;
      for (let j = 0; j < d; j++) {
        g[j + 1] += r * x[j];
        H[0][j + 1] += w * x[j];
        H[j + 1][0] += w * x[j];
        H[j + 1][j + 1] += w * x[j] * x[j];
        for (let k = 0; k < j; k++) {
          const v = w * x[j] * x[k];
          H[j + 1][k + 1] += v;
          H[k + 1][j + 1] += v;
        }
      }
    }
    if (prior) {
      for (let a = 0; a < p; a++) { g[a] += lambda * (theta[a] - theta0[a]); H[a][a] += lambda; }
    } else {
      for (let a = 1; a < p; a++) { g[a] += lambda * theta[a]; H[a][a] += lambda; }
    }
    for (let a = 0; a < p; a++) H[a][a] += 1e-10;
    const delta = solveLinearSystem(H, g.map((v) => -v));
    if (!delta) break;
    let maxAbs = 0;
    for (let a = 0; a < p; a++) { theta[a] += delta[a]; if (Math.abs(delta[a]) > maxAbs) maxAbs = Math.abs(delta[a]); }
    if (maxAbs < tol) { converged = true; break; }
  }
  let meanLL = 0;
  for (let i = 0; i < xs.length; i++) { const pr = sigmoid(dotWithIntercept(theta, xs[i])); meanLL += -Math.log(Math.max(pr, BEHAVIOR_DEFAULTS.logLossClip)) * ys[i] - Math.log(Math.max(1 - pr, BEHAVIOR_DEFAULTS.logLossClip)) * (1 - ys[i]); }
  meanLL /= xs.length;
  const warnings = [];
  if (!converged) pushWarn(warnings, 'not-converged');
  if (theta.some((v) => !Number.isFinite(v) || Math.abs(v) > 20)) pushWarn(warnings, 'large-weights');
  return {
    ...base, available: true, reason: null, featureDim: d, intercept: round6(theta[0]), weights: theta.slice(1).map(round6),
    lambda: round6(lambda), priorUsed: prior !== null, prior: prior ? { intercept: round6(prior.intercept), weights: prior.weights.map(round6) } : null,
    n: xs.length, positives, negatives, excludedHoldout, skippedInvalid, iterations, converged, meanLogLoss: round6(meanLL),
    leakGuard: { excludedHoldoutRows: excludedHoldout, holdoutRowsUsed: 0, usedPhases: ['calibration', 'train', 'val'] }, warnings,
  };
}

/**
 * predictBehavior(model, features, opts) — 行为概率预测。
 * features 为单个数值向量 → { probability, logit, decision, threshold }；为批量（数组的数组）→ { predictions:[...] }。
 * decision = probability ≥ threshold（默认 0.5）；退化 reason：invalid-model/invalid-features/empty-input。
 */
export function predictBehavior(model, features, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-prediction', available: false, ...ENVELOPE };
  const threshold = numOpt(o.threshold, 0.5, 0, 1);
  if (!isObj(model) || !isFiniteNum(model.intercept) || !Array.isArray(model.weights) || model.weights.length === 0 || !model.weights.every(isFiniteNum)) return { ...base, reason: 'invalid-model' };
  const d = model.weights.length;
  const one = (vec) => {
    if (!Array.isArray(vec) || vec.length !== d || !vec.every(isFiniteNum)) return null;
    const logit = model.intercept + vec.reduce((a, v, j) => a + v * model.weights[j], 0);
    const probability = sigmoid(logit);
    return { probability: round6(probability), rawProbability: probability, logit: round6(logit), decision: probability >= threshold, threshold };
  };
  if (Array.isArray(features) && features.length > 0 && Array.isArray(features[0])) {
    const predictions = [];
    let skipped = 0;
    for (const vec of features) { const r = one(vec); if (r) predictions.push(r); else skipped += 1; }
    if (predictions.length === 0) return { ...base, reason: 'invalid-features', featureDim: d, skipped };
    return { ...base, available: true, reason: null, featureDim: d, threshold, predictions: predictions.map((r) => ({ probability: r.probability, logit: r.logit, decision: r.decision })), skipped };
  }
  const r = one(features);
  if (!r) return { ...base, reason: Array.isArray(features) && features.length === 0 ? 'empty-input' : 'invalid-features', featureDim: d };
  return { ...base, available: true, reason: null, featureDim: d, probability: r.probability, logit: r.logit, decision: r.decision, threshold };
}

// ---------------------------------------------------------------------------
// 预测效度指标 + 决策曲线
// ---------------------------------------------------------------------------
function extractEvalPairs(records) {
  let rows = null;
  if (Array.isArray(records)) rows = records;
  else if (isObj(records) && Array.isArray(records.rows)) rows = records.rows;
  else if (isObj(records) && Array.isArray(records.records)) rows = records.records;
  else if (isObj(records) && Array.isArray(records.predictions)) rows = records.predictions;
  if (!rows) return { error: 'invalid-input' };
  if (rows.length === 0) return { error: 'empty-input' };
  const pairs = [];
  let skipped = 0;
  for (const r of rows) {
    if (!isObj(r)) { skipped += 1; continue; }
    const pRaw = r.prediction !== undefined ? r.prediction : (r.probability !== undefined ? r.probability : (r.p !== undefined ? r.p : r.score));
    const yRaw = r.outcome !== undefined ? r.outcome : (r.behavior !== undefined ? r.behavior : (r.label !== undefined ? r.label : (r.y !== undefined ? r.y : r.truth)));
    let y = null;
    if (yRaw === true || yRaw === 1) y = 1; else if (yRaw === false || yRaw === 0) y = 0;
    if (!isFiniteNum(pRaw) || pRaw < 0 || pRaw > 1 || y === null) { skipped += 1; continue; }
    pairs.push({ p: pRaw, y });
  }
  return { pairs, skipped, rawCount: rows.length };
}

function computeAucPairs(pairs) {
  let n1 = 0;
  let n0 = 0;
  for (const { y } of pairs) { if (y === 1) n1 += 1; else n0 += 1; }
  if (n1 === 0 || n0 === 0) return null;
  const sorted = pairs.map((q, i) => ({ p: q.p, y: q.y, i })).sort((a, b) => (a.p - b.p) || (a.i - b.i));
  let rankSumPos = 0;
  let pos = 0;
  while (pos < sorted.length) {
    let end = pos;
    while (end + 1 < sorted.length && sorted[end + 1].p === sorted[pos].p) end += 1;
    const avgRank = (pos + 1 + end + 1) / 2;
    for (let k = pos; k <= end; k++) if (sorted[k].y === 1) rankSumPos += avgRank;
    pos = end + 1;
  }
  return (rankSumPos - n1 * (n1 + 1) / 2) / (n1 * n0);
}

function eceFromPairs(pairs, bins) {
  const n = pairs.length;
  const cnt = new Array(bins).fill(0);
  const pSum = new Array(bins).fill(0);
  const ySum = new Array(bins).fill(0);
  for (const { p, y } of pairs) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(p * bins)));
    cnt[idx] += 1; pSum[idx] += p; ySum[idx] += y;
  }
  let ece = 0;
  const table = [];
  for (let b = 0; b < bins; b++) {
    if (cnt[b] === 0) continue;
    const meanP = pSum[b] / cnt[b];
    const meanY = ySum[b] / cnt[b];
    ece += (cnt[b] / n) * Math.abs(meanP - meanY);
    table.push({ bin: b, n: cnt[b], meanPrediction: round6(meanP), outcomeRate: round6(meanY), gap: round6(meanP - meanY) });
  }
  return { ece, table };
}

function coreMetricsPairs(pairs, o) {
  const n = pairs.length;
  const bins = intOpt(o.eceBins, BEHAVIOR_DEFAULTS.eceBins, 2, 50);
  const clip = numOpt(o.logLossClip, BEHAVIOR_DEFAULTS.logLossClip, 1e-15, 1e-3);
  const threshold = numOpt(o.threshold, 0.5, 0, 1);
  let pos = 0; let predPos = 0; let tp = 0; let correct = 0; let pSum = 0; let brier = 0; let ll = 0;
  for (const { p, y } of pairs) {
    pos += y; pSum += p;
    const pred = p >= threshold ? 1 : 0;
    predPos += pred;
    if (pred === 1 && y === 1) tp += 1;
    if (pred === y) correct += 1;
    brier += (p - y) * (p - y);
    ll += -Math.log(Math.max(y === 1 ? p : 1 - p, clip));
  }
  const prevalence = pos / n;
  const meanPrediction = pSum / n;
  const brierMean = brier / n;
  const brierBaseline = prevalence * (1 - prevalence);
  const auc = computeAucPairs(pairs);
  const eceRes = eceFromPairs(pairs, bins);
  // 点二列相关
  let varP = 0;
  for (const { p } of pairs) varP += (p - meanPrediction) * (p - meanPrediction);
  varP /= n;
  let covPY = 0;
  for (const { p, y } of pairs) covPY += (p - meanPrediction) * (y - prevalence);
  covPY /= n;
  const pointBiserial = varP > 0 && prevalence > 0 && prevalence < 1 ? covPY / (Math.sqrt(varP) * Math.sqrt(prevalence * (1 - prevalence))) : null;
  return {
    n, positives: pos, negatives: n - pos, prevalence: round6(prevalence), accuracy: round6(correct / n), threshold,
    predictedPositiveRate: round6(predPos / n), auc: roundOrNull(auc), brier: round6(brierMean), brierBaseline: round6(brierBaseline),
    brierSkill: round6(brierBaseline > 0 ? 1 - brierMean / brierBaseline : 0), logLoss: round6(ll / n), ece: round6(eceRes.ece), eceBins: bins, eceTable: eceRes.table,
    meanPrediction: round6(meanPrediction), calibrationGap: round6(meanPrediction - prevalence), pointBiserial: roundOrNull(pointBiserial),
  };
}

/**
 * evaluateBehaviorPredictions(records, opts) — 行为预测效度评测协议（`microx-behavior-evaluation`）。
 * records：数组或 {rows|records|predictions}；每项 {prediction|probability|p|score, outcome|behavior|label|y|truth}，概率须在 [0,1]。
 * opts：threshold(0.5)、eceBins(10)、logLossClip(1e-9)、minSamples(默认 4)、thresholds(DCA 阈值网格)。
 * 输出：n/prevalence/accuracy/threshold/auc(Mann–Whitney 平均秩，含并列)/brier/brierBaseline/brierSkill/logLoss/ece/eceTable/
 *      meanPrediction/calibrationGap/pointBiserial + decisionCurve（behaviorDecisionCurve 结果）；非法记录跳过计 skipped；
 * 退化：invalid-input/empty-input/no-valid-records/too-few-samples/single-class（AUC 不可定义时拒绝计算）。
 */
export function evaluateBehaviorPredictions(records, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-evaluation', available: false, ...ENVELOPE };
  const ex = extractEvalPairs(records);
  if (ex.error) return { ...base, reason: ex.error };
  const minSamples = intOpt(o.minSamples, BEHAVIOR_DEFAULTS.minEvalSamples, 2, 100000);
  if (ex.pairs.length === 0) return { ...base, reason: 'no-valid-records', skipped: ex.skipped, rawCount: ex.rawCount };
  if (ex.pairs.length < minSamples) return { ...base, reason: 'too-few-samples', n: ex.pairs.length, minSamples, skipped: ex.skipped };
  const pos = ex.pairs.reduce((a, q) => a + q.y, 0);
  if (pos === 0 || pos === ex.pairs.length) return { ...base, reason: 'single-class', n: ex.pairs.length, positives: pos, skipped: ex.skipped };
  const metrics = coreMetricsPairs(ex.pairs, o);
  const dca = behaviorDecisionCurve(ex.pairs, { ...o, minSamples });
  const warnings = [];
  if (metrics.n < 30) pushWarn(warnings, 'small-sample');
  if (ex.skipped > 0) pushWarn(warnings, 'invalid-records-skipped');
  return {
    ...base, available: true, reason: null, ...metrics, skipped: ex.skipped, rawCount: ex.rawCount,
    decisionCurve: dca.available ? dca : { ...dca, available: false },
    warnings,
  };
}

/**
 * behaviorDecisionCurve(records, opts) — 决策曲线分析（`microx-behavior-decision-curve`）。
 * 逐阈值 pt：netBenefit=TP/n − FP/n·pt/(1−pt)；treatAll=prevalence−(1−prevalence)·pt/(1−pt)；treatNone=0；
 *   benefitOverTreatAll=netBenefit−treatAll；beneficialOverBoth=netBenefit>max(treatAll,0)+1e-12；
 *   预测为正 = prediction ≥ pt。opts：thresholds（默认 19 个 0.05–0.95；非法项过滤、排序去重、空则回退默认）、minSamples(4)。
 * 输出 thresholds[]、maxNetBenefit/threshold、maxBenefitOverTreatAll、beneficialThresholds、beneficialCount、comparedThresholds；
 * 退化：invalid-input/empty-input/no-valid-records/too-few-samples；单类仍可计算并告警 single-class。
 */
export function behaviorDecisionCurve(records, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-decision-curve', available: false, ...ENVELOPE };
  const ex = extractEvalPairs(records);
  if (ex.error) return { ...base, reason: ex.error };
  const minSamples = intOpt(o.minSamples, BEHAVIOR_DEFAULTS.minEvalSamples, 2, 100000);
  if (ex.pairs.length === 0) return { ...base, reason: 'no-valid-records', skipped: ex.skipped, rawCount: ex.rawCount };
  if (ex.pairs.length < minSamples) return { ...base, reason: 'too-few-samples', n: ex.pairs.length, minSamples, skipped: ex.skipped };
  let thresholds = Array.isArray(o.thresholds) ? o.thresholds.filter((v) => isFiniteNum(v) && v > 0 && v < 1) : [];
  thresholds = [...new Set(thresholds.map((v) => round6(v)))].sort((a, b) => a - b).slice(0, BEHAVIOR_DEFAULTS.maxThresholds);
  const fallback = thresholds.length === 0;
  if (fallback) thresholds = [...BEHAVIOR_DEFAULTS.thresholds];
  const n = ex.pairs.length;
  const prevalence = ex.pairs.reduce((a, q) => a + q.y, 0) / n;
  const rows = thresholds.map((pt) => {
    let tp = 0; let fp = 0;
    for (const { p, y } of ex.pairs) {
      if (p >= pt) { if (y === 1) tp += 1; else fp += 1; }
    }
    const odds = pt / (1 - pt);
    const netBenefit = tp / n - (fp / n) * odds;
    const treatAll = prevalence - (1 - prevalence) * odds;
    const treatNone = 0;
    const benefitOverTreatAll = netBenefit - treatAll;
    const beneficialOverBoth = netBenefit > Math.max(treatAll, treatNone) + 1e-12;
    return {
      threshold: pt, tp, fp, netBenefit: round6(netBenefit), treatAll: round6(treatAll), treatNone,
      benefitOverTreatAll: round6(benefitOverTreatAll), beneficialOverBoth,
    };
  });
  let best = rows[0];
  let bestOver = rows[0];
  const beneficialThresholds = [];
  for (const r of rows) {
    if (r.netBenefit > best.netBenefit) best = r;
    if (r.benefitOverTreatAll > bestOver.benefitOverTreatAll) bestOver = r;
    if (r.beneficialOverBoth) beneficialThresholds.push(r.threshold);
  }
  const warnings = [];
  if (fallback) pushWarn(warnings, 'thresholds-fallback-to-default');
  if (prevalence === 0 || prevalence === 1) pushWarn(warnings, 'single-class');
  if (ex.skipped > 0) pushWarn(warnings, 'invalid-records-skipped');
  if (n < 30) pushWarn(warnings, 'small-sample');
  return {
    ...base, available: true, reason: null, n, prevalence: round6(prevalence), thresholds: rows, thresholdCount: rows.length,
    comparedThresholds: thresholds, thresholdsFallback: fallback, maxNetBenefit: best.netBenefit, maxNetBenefitThreshold: best.threshold,
    maxBenefitOverTreatAll: bestOver.benefitOverTreatAll, maxBenefitOverTreatAllThreshold: bestOver.threshold,
    beneficialThresholds, beneficialCount: beneficialThresholds.length, skipped: ex.skipped, rawCount: ex.rawCount, warnings,
  };
}

// ---------------------------------------------------------------------------
// 隐私账本与机制校准
// ---------------------------------------------------------------------------
/**
 * privacyMechanismScale(params) — 差分隐私机制噪声尺度（`microx-privacy-mechanism`）。
 * params：{mechanism:'gaussian'|'laplace', sensitivity>0, epsilon>0, delta?(gaussian 需 0<δ<1)}
 *   gaussian：σ = sensitivity·sqrt(2·ln(1.25/δ)) / ε；
 *   laplace ：b = sensitivity / ε（纯 ε-DP，忽略 δ）。
 * 返回 scale（σ 或 b，6 位小数）、scaleName、formula、epsilon/delta/sensitivity；
 * 退化 reason：invalid-parameters/invalid-sensitivity/invalid-epsilon/invalid-delta/unknown-mechanism。
 */
export function privacyMechanismScale(params = {}) {
  const p = isObj(params) ? params : {};
  const base = { schema: 'microx-privacy-mechanism', available: false, ...ENVELOPE };
  const mechanism = p.mechanism === 'laplace' ? 'laplace' : (p.mechanism === 'gaussian' || p.mechanism === undefined ? 'gaussian' : null);
  if (!mechanism) return { ...base, reason: 'unknown-mechanism', mechanism: p.mechanism == null ? null : String(p.mechanism) };
  if (!isFiniteNum(p.sensitivity) || p.sensitivity <= 0) return { ...base, reason: 'invalid-sensitivity', mechanism };
  if (!isFiniteNum(p.epsilon) || p.epsilon <= 0) return { ...base, reason: 'invalid-epsilon', mechanism };
  if (mechanism === 'gaussian') {
    const delta = p.delta;
    if (!isFiniteNum(delta) || delta <= 0 || delta >= 1) return { ...base, reason: 'invalid-delta', mechanism };
    const sigma = p.sensitivity * Math.sqrt(2 * Math.log(1.25 / delta)) / p.epsilon;
    return {
      ...base, available: true, reason: null, mechanism, sensitivity: round6(p.sensitivity), epsilon: round6(p.epsilon), delta: round6(delta),
      scaleName: 'sigma', scale: round6(sigma), sigma: round6(sigma), formula: 'sigma = sensitivity * sqrt(2*ln(1.25/delta)) / epsilon (Gaussian mechanism)',
    };
  }
  const b = p.sensitivity / p.epsilon;
  return {
    ...base, available: true, reason: null, mechanism, sensitivity: round6(p.sensitivity), epsilon: round6(p.epsilon), delta: null,
    scaleName: 'b', scale: round6(b), laplaceScale: round6(b), formula: 'b = sensitivity / epsilon (Laplace mechanism, pure epsilon-DP)',
  };
}

/**
 * createPrivacyLedger(opts) — 创建不可变隐私预算账本（`microx-privacy-ledger`，基本组合：ε 与 δ 累加）。
 * opts：epsilonTotal(默认 12，>0)、deltaTotal(默认 1e-4，≥0，<1)。返回 epsilonTotal/deltaTotal/epsilonUsed/deltaUsed/
 *   epsilonRemaining/deltaRemaining/exhausted/entries/stepCounter；非法预算 → available:false 'invalid-budget'。
 */
export function createPrivacyLedger(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-privacy-ledger', available: false, ...ENVELOPE };
  const epsilonTotal = o.epsilonTotal === undefined || o.epsilonTotal === null ? 12 : o.epsilonTotal;
  const deltaTotal = o.deltaTotal === undefined || o.deltaTotal === null ? 1e-4 : o.deltaTotal;
  if (!isFiniteNum(epsilonTotal) || epsilonTotal <= 0 || epsilonTotal > 1e9) return { ...base, reason: 'invalid-budget', field: 'epsilonTotal' };
  if (!isFiniteNum(deltaTotal) || deltaTotal < 0 || deltaTotal >= 1) return { ...base, reason: 'invalid-budget', field: 'deltaTotal' };
  return {
    ...base, available: true, reason: null, epsilonTotal: round6(epsilonTotal), deltaTotal, epsilonUsed: 0, deltaUsed: 0,
    epsilonRemaining: round6(epsilonTotal), deltaRemaining: deltaTotal, exhausted: false, entries: [], stepCounter: 0,
  };
}

/**
 * spendPrivacyBudget(ledger, request) — 从账本支出一次隐私预算（纯函数；不修改入参；按基本组合累加）。
 * request：{epsilon>0, delta≥0(默认 0), label?}；超预算或已耗尽 → 拒绝（available:false, accepted:false, reason:'budget-exceeded'，
 *   不产生 entry、不修改账本副本）；账本非法 → 'invalid-ledger'；请求非法 → 'invalid-request'。
 * 通过 → available:true, accepted:true, entry{id,label,epsilon,delta,step,epsilonUsedAfter,deltaUsedAfter,epsilonRemaining,deltaRemaining,exhausted}、
 *   ledger（新副本）与 epsilonUsed/deltaUsed/remaining；当剩余 ε 或 δ 为 0 时 exhausted=true。
 */
export function spendPrivacyBudget(ledger, request = {}) {
  const base = { schema: 'microx-privacy-spend', available: false, ...ENVELOPE };
  if (!isObj(ledger) || ledger.schema !== 'microx-privacy-ledger' || ledger.available !== true || !isFiniteNum(ledger.epsilonTotal) || !isFiniteNum(ledger.deltaTotal) || !isFiniteNum(ledger.epsilonUsed) || !isFiniteNum(ledger.deltaUsed)) {
    return { ...base, accepted: false, reason: 'invalid-ledger' };
  }
  const req = isObj(request) ? request : {};
  const epsilon = req.epsilon;
  const delta = req.delta === undefined ? 0 : req.delta;
  if (!isFiniteNum(epsilon) || epsilon <= 0) return { ...base, accepted: false, reason: 'invalid-request', field: 'epsilon' };
  if (!isFiniteNum(delta) || delta < 0 || delta >= 1) return { ...base, accepted: false, reason: 'invalid-request', field: 'delta' };
  const newEpsUsed = ledger.epsilonUsed + epsilon;
  const newDeltaUsed = ledger.deltaUsed + delta;
  if (newEpsUsed > ledger.epsilonTotal + 1e-12 || newDeltaUsed > ledger.deltaTotal + 1e-15) {
    return { ...base, accepted: false, reason: 'budget-exceeded', epsilonUsed: round6(ledger.epsilonUsed), deltaUsed: ledger.deltaUsed, epsilonRequested: round6(epsilon), deltaRequested: round6(delta), epsilonTotal: round6(ledger.epsilonTotal), deltaTotal: ledger.deltaTotal, epsilonRemaining: round6(Math.max(0, ledger.epsilonTotal - ledger.epsilonUsed)), deltaRemaining: Math.max(0, ledger.deltaTotal - ledger.deltaUsed) };
  }
  const step = (isFiniteNum(ledger.stepCounter) ? ledger.stepCounter : ledger.entries.length) + 1;
  const epsilonRemaining = Math.max(0, ledger.epsilonTotal - newEpsUsed);
  const deltaRemaining = Math.max(0, ledger.deltaTotal - newDeltaUsed);
  const exhausted = epsilonRemaining <= 1e-12 || (ledger.deltaTotal > 0 && deltaRemaining <= 1e-15);
  const entry = {
    id: `spend-${step}`, label: isStr(req.label) ? req.label.trim() : null, step, epsilon: round6(epsilon), delta,
    epsilonUsedAfter: round6(newEpsUsed), deltaUsedAfter: newDeltaUsed, epsilonRemaining: round6(epsilonRemaining), deltaRemaining, exhausted,
  };
  const nextLedger = {
    ...ledger, epsilonUsed: round6(newEpsUsed), deltaUsed: newDeltaUsed, epsilonRemaining: round6(epsilonRemaining), deltaRemaining,
    exhausted, entries: [...ledger.entries, entry], stepCounter: step,
  };
  return {
    ...base, available: true, accepted: true, reason: null, entry, ledger: nextLedger, epsilonUsed: round6(newEpsUsed), deltaUsed: newDeltaUsed,
    epsilonRemaining: round6(epsilonRemaining), deltaRemaining, exhausted,
  };
}

// ---------------------------------------------------------------------------
// 本地适配 / 联邦训练
// ---------------------------------------------------------------------------
/**
 * adaptLocalModel(globalModel, calibrationRows, opts) — 端侧小样本 proximal 适配（`microx-behavior-local-model`）。
 * 以 globalModel 为先验/起点，仅用 calibration 行（holdout/test/eval 被排除并计数）拟合 (λ/2)(||w−w0||²+(b−b0)²)+logloss；
 * opts：lambda(默认 2.0)、maxIter、tol、minSamples。若本地样本不足/单类/无有效行 → 回退为先验模型副本（fallback:true，
 *   fallbackReason），仍 available:true 并告警 'local-fit-unavailable-fallback-to-prior'；全局模型非法 → available:false 'invalid-global-model'。
 * 输出 intercept/weights/lambda/priorUsed/prior/n/positives/negatives/excludedHoldoutRows/fallback/fallbackReason/updateNorm/warnings。
 */
export function adaptLocalModel(globalModel, calibrationRows, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-local-model', available: false, ...ENVELOPE };
  if (!isObj(globalModel) || !isFiniteNum(globalModel.intercept) || !Array.isArray(globalModel.weights) || globalModel.weights.length === 0 || !globalModel.weights.every(isFiniteNum)) {
    return { ...base, reason: 'invalid-global-model' };
  }
  const prior = { intercept: globalModel.intercept, weights: globalModel.weights.slice() };
  const lambda = numOpt(o.lambda, BEHAVIOR_DEFAULTS.localLambda, 0, 10000);
  const fit = fitBehaviorModel(calibrationRows, { ...o, lambda, prior });
  if (!fit.available) {
    const warnings = ['local-fit-unavailable-fallback-to-prior'];
    return {
      ...base, available: true, reason: null, featureDim: prior.weights.length, intercept: round6(prior.intercept), weights: prior.weights.map(round6),
      lambda: round6(lambda), priorUsed: true, prior: { intercept: round6(prior.intercept), weights: prior.weights.map(round6) },
      n: fit.n || 0, positives: fit.positives || 0, negatives: fit.negatives || 0, excludedHoldoutRows: fit.excludedHoldout || 0,
      fallback: true, fallbackReason: fit.reason || 'fit-unavailable', updateNorm: 0, warnings,
      leakGuard: { excludedHoldoutRows: fit.excludedHoldout || 0, holdoutRowsUsed: 0, usedPhases: ['calibration', 'train', 'val'] },
    };
  }
  const warnings = fit.warnings.slice();
  const updateNorm = Math.sqrt((fit.intercept - prior.intercept) ** 2 + fit.weights.reduce((a, w, j) => a + (w - prior.weights[j]) ** 2, 0));
  return {
    ...base, available: true, reason: null, featureDim: fit.featureDim, intercept: fit.intercept, weights: fit.weights, lambda: round6(lambda),
    priorUsed: true, prior: { intercept: round6(prior.intercept), weights: prior.weights.map(round6) }, n: fit.n, positives: fit.positives, negatives: fit.negatives,
    excludedHoldoutRows: fit.excludedHoldout, fallback: false, fallbackReason: null, updateNorm: round6(updateNorm), iterations: fit.iterations,
    converged: fit.converged, warnings, leakGuard: fit.leakGuard,
  };
}

function canonicalClients(clients) {
  if (!Array.isArray(clients) || clients.length === 0) return { error: 'invalid-input' };
  const out = [];
  for (let i = 0; i < clients.length; i++) {
    const c = clients[i];
    if (isObj(c) && Array.isArray(c.rows)) out.push({ id: isStr(c.id) ? c.id.trim() : `client-${i + 1}`, rows: c.rows });
    else if (Array.isArray(c)) out.push({ id: `client-${i + 1}`, rows: c });
    else return { error: 'invalid-clients' };
  }
  return { clients: out };
}

/**
 * simulateFederatedTraining(clients, opts) — 联邦小样本适配模拟（`microx-behavior-federated`）。
 * clients：数组，每项 {id?, rows:[仅 calibration 行]} 或直接行数组；holdout/test 行在本地拟合时一律排除并计数。
 * opts：initialModel(默认零模型；维度由首客户端特征推断)、rounds(默认 4)、clientsPerRound(默认 min(客户端数,24))、
 *   fedLocalLambda(默认 2.0)、clipNorm(默认 1.5)、dp(默认 true)、epsilonPerRound(默认 4.0)、deltaPerRound(默认 1e-5)、
 *   ledger(可选已有账本；否则按 rounds×每轮预算创建)、seed(默认 42)、maxIter、tol。
 * 每轮：选中的客户端各自以当前全局为先验做本地 proximal 拟合 → 更新向量 Δ_k=θ_k−θ_global；
 *   裁剪 ||Δ_k||≤C；服务器聚合平均 Δ；若 dp：按“加/移除一个客户端、均值敏感度=C/k”校准高斯噪声
 *   σ=(C/k)·sqrt(2 ln(1.25/δ))/ε（privacyMechanismScale），并向隐私账本支出 (ε_round,δ_round)，确定性 RNG 生成噪声加到各坐标；
 *   否则无噪声、不支出预算且 ledger=null。预算不足 → available:false reason:'privacy-budget-exceeded'（不发布部分模型，附 ledger/history）。
 * 输出 globalModel{intercept,weights}、roundsCompleted、history[]、ledger、privacy{dp,epsilonPerRound,deltaPerRound,noiseSigma,method}、
 *   clientsUsed、skippedClients、fallbackUpdates、excludedHoldoutRows、warnings、options。
 */
export function simulateFederatedTraining(clientsInput, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-federated', available: false, ...ENVELOPE };
  const cc = canonicalClients(clientsInput);
  if (cc.error === 'invalid-input' || cc.error === 'invalid-clients') return { ...base, reason: cc.error };
  const clients = cc.clients;
  const seed = intOpt(o.seed, BEHAVIOR_DEFAULTS.seedFederated, -2147483648, 2147483647);
  // 推断特征维度
  let d = null;
  for (const c of clients) {
    for (const row of c.rows) {
      if (isObj(row) && Array.isArray(row.features) && row.features.length > 0 && row.features.every(isFiniteNum)) { d = row.features.length; break; }
    }
    if (d != null) break;
  }
  if (!d) return { ...base, reason: 'no-valid-training-data', clients: clients.length };
  const init = isObj(o.initialModel) ? o.initialModel : null;
  let theta = new Array(d + 1).fill(0);
  if (init) {
    if (!isFiniteNum(init.intercept) || !Array.isArray(init.weights) || init.weights.length !== d || !init.weights.every(isFiniteNum)) return { ...base, reason: 'invalid-initial-model', featureDim: d };
    theta = [init.intercept, ...init.weights];
  }
  const rounds = intOpt(o.rounds, BEHAVIOR_DEFAULTS.federatedRounds, 1, 50);
  const clientsPerRound = intOpt(o.clientsPerRound, Math.min(clients.length, BEHAVIOR_DEFAULTS.clientsPerRound), 1, clients.length);
  const fedLocalLambda = numOpt(o.fedLocalLambda, BEHAVIOR_DEFAULTS.fedLocalLambda, 0, 10000);
  const clipNorm = numOpt(o.clipNorm, BEHAVIOR_DEFAULTS.clipNorm, 1e-6, 1000);
  const dp = o.dp === undefined ? BEHAVIOR_DEFAULTS.dp : o.dp === true;
  const epsilonPerRound = numOpt(o.epsilonPerRound, BEHAVIOR_DEFAULTS.epsilonPerRound, 1e-6, 1e6);
  const deltaPerRound = numOpt(o.deltaPerRound, BEHAVIOR_DEFAULTS.deltaPerRound, 1e-15, 0.9);
  let ledger;
  if (o.ledger !== undefined) {
    if (!isObj(o.ledger) || o.ledger.schema !== 'microx-privacy-ledger' || o.ledger.available !== true) return { ...base, reason: 'invalid-ledger' };
    ledger = { ...o.ledger, entries: [...o.ledger.entries] };
  } else if (dp) {
    const created = createPrivacyLedger({ epsilonTotal: o.epsilonTotal !== undefined && o.epsilonTotal !== null ? o.epsilonTotal : epsilonPerRound * rounds, deltaTotal: o.deltaTotal !== undefined && o.deltaTotal !== null ? o.deltaTotal : deltaPerRound * rounds });
    if (!created.available) return { ...base, reason: created.reason || 'invalid-budget', field: created.field || null };
    ledger = created;
  } else {
    ledger = null; // 非 DP：不创建/不支出隐私账本
  }
  const history = [];
  const warnings = [];
  let excludedHoldoutRows = 0;
  let skippedClients = 0;
  let fallbackUpdates = 0;
  let roundsCompleted = 0;
  for (let r = 0; r < rounds; r++) {
    const chosen = [];
    for (let i = 0; i < clientsPerRound; i++) chosen.push((r * clientsPerRound + i) % clients.length);
    const chosenUnique = [...new Set(chosen)];
    const deltas = [];
    let used = 0;
    for (const idx of chosenUnique) {
      const c = clients[idx];
      const priorModel = { intercept: theta[0], weights: theta.slice(1) };
      const local = adaptLocalModel(priorModel, c.rows, { ...o, lambda: fedLocalLambda });
      if (!local.available) { skippedClients += 1; continue; }
      excludedHoldoutRows += local.excludedHoldoutRows || 0;
      if (local.fallback) fallbackUpdates += 1;
      const delta = [local.intercept - priorModel.intercept, ...local.weights.map((w, j) => w - priorModel.weights[j])];
      deltas.push(delta);
      used += 1;
    }
    if (used === 0) return { ...base, reason: 'no-valid-client-updates', roundsCompleted, history, ledger, featureDim: d, clients: clients.length };
    const k = used;
    const meanDelta = new Array(d + 1).fill(0);
    let preClipSum = 0;
    for (const dv of deltas) {
      let norm = 0;
      for (const v of dv) norm += v * v;
      norm = Math.sqrt(norm);
      preClipSum += norm;
      const scale = norm > clipNorm ? clipNorm / norm : 1;
      for (let a = 0; a <= d; a++) meanDelta[a] += (dv[a] * scale) / k;
    }
    let noiseSigma = 0;
    let epsSpent = 0;
    let deltaSpent = 0;
    if (dp) {
      const spend = spendPrivacyBudget(ledger, { epsilon: epsilonPerRound, delta: deltaPerRound, label: `federated-round-${r + 1}` });
      if (!spend.available) {
        return {
          ...base, available: false, reason: spend.reason === 'budget-exceeded' ? 'privacy-budget-exceeded' : (spend.reason || 'privacy-budget-exceeded'), roundsCompleted, history, ledger,
          featureDim: d, clients: clients.length, excludedHoldoutRows, warnings: [...warnings, 'privacy-budget-exceeded'],
          detail: { epsilonUsed: spend.epsilonUsed, deltaUsed: spend.deltaUsed, epsilonRemaining: spend.epsilonRemaining, deltaRemaining: spend.deltaRemaining },
        };
      }
      ledger = spend.ledger;
      epsSpent = spend.entry.epsilon;
      deltaSpent = spend.entry.delta;
      const sens = clipNorm / k;
      const mech = privacyMechanismScale({ mechanism: 'gaussian', sensitivity: sens, epsilon: epsSpent, delta: deltaSpent });
      if (!mech.available) return { ...base, reason: mech.reason || 'noise-calibration-failed', roundsCompleted, history, ledger };
      noiseSigma = mech.scale;
      const rng = mulberry32((seed + (r + 1) * 1009 + k * 37) | 0);
      for (let a = 0; a <= d; a++) meanDelta[a] += noiseSigma * gaussianFromRng(rng);
    }
    let updateNorm = 0;
    for (let a = 0; a <= d; a++) { theta[a] += meanDelta[a]; updateNorm += meanDelta[a] * meanDelta[a]; }
    updateNorm = Math.sqrt(updateNorm);
    roundsCompleted += 1;
    history.push({
      round: r + 1, clientsSelected: chosenUnique.length, clientsUsed: k, meanPreClipNorm: round6(preClipSum / k), clipNorm,
      noiseSigma: round6(noiseSigma), epsilonSpent: round6(epsSpent), deltaSpent, updateNorm: round6(updateNorm),
      epsilonUsedAfter: dp ? ledger.epsilonUsed : 0, deltaUsedAfter: dp ? ledger.deltaUsed : 0,
    });
  }
  if (skippedClients > 0) pushWarn(warnings, 'clients-skipped');
  if (fallbackUpdates > 0) pushWarn(warnings, 'client-local-fit-fallback-to-prior');
  if (dp && ledger.exhausted) pushWarn(warnings, 'privacy-budget-exhausted');
  return {
    ...base, available: true, reason: null, featureDim: d, clients: clients.length, roundsRequested: rounds, roundsCompleted,
    globalModel: { intercept: round6(theta[0]), weights: theta.slice(1).map(round6) },
    history, ledger: dp ? ledger : null, dp,
    privacy: { dp, mechanism: dp ? 'gaussian' : 'none', epsilonPerRound: round6(epsilonPerRound), deltaPerRound, noiseMethod: 'sensitivity=clipNorm/clientsUsed per round; basic composition' },
    clientsPerRound, clipNorm, fedLocalLambda: round6(fedLocalLambda), skippedClients, fallbackUpdates, excludedHoldoutRows,
    leakGuard: { holdoutRowsUsedInTraining: 0, excludedHoldoutRowsFromClients: excludedHoldoutRows },
    seed, warnings,
  };
}

// ---------------------------------------------------------------------------
// 端到端个性化评测
// ---------------------------------------------------------------------------
function groupsOf(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!isObj(r) || !isStr(r.subject)) continue;
    const key = r.subject.trim();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  return map;
}
function quantileSorted(sorted, p) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * clamp(p, 0, 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function pairedBootstrap(diffs, opts) {
  const o = isObj(opts) ? opts : {};
  const arr = diffs.filter(isFiniteNum);
  if (arr.length === 0) return { available: false, reason: 'no-valid-subjects' };
  const resamples = intOpt(o.resamples, BEHAVIOR_DEFAULTS.bootstrapResamples, 10, 5000);
  const minValid = intOpt(o.minValid, Math.min(BEHAVIOR_DEFAULTS.bootstrapMinSubjects, arr.length), 1, 5000);
  const rng = mulberry32(intOpt(o.seed, BEHAVIOR_DEFAULTS.seedBootstrap, -2147483648, 2147483647));
  const n = arr.length;
  let sum = 0; for (const v of arr) sum += v;
  const mean = sum / n;
  let posCount = 0; for (const v of arr) if (v > 0) posCount += 1;
  const bootMeans = [];
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += arr[Math.floor(rng() * n) % n];
    bootMeans.push(s / n);
  }
  bootMeans.sort((a, b) => a - b);
  const ci95 = [round6(quantileSorted(bootMeans, 0.025)), round6(quantileSorted(bootMeans, 0.975))];
  return {
    available: true, n, meanGain: round6(mean), medianGain: round6([...arr].sort((a, b) => a - b)[Math.floor((n - 1) / 2)]),
    positiveRate: round6(posCount / n), bootstrapPositiveRate: round6(bootMeans.filter((v) => v > 0).length / resamples),
    ci95, resamples, validResamples: bootMeans.length, sufficient: bootMeans.length >= minValid, improved: ci95[0] > 0,
  };
}

/**
 * evaluatePersonalization(dataset, opts) — 已合成/给定纵向数据上的中心化个性化评估（`microx-behavior-personalization`）。
 * dataset：makeSyntheticBehaviorData 结果（rows + subjects）或含 rows 的对象（行带 subject/phase/features/behavior；
 *   仅使用有 subject 的行；holdout 行仅用于评测，calibration 行用于训练）。
 * opts：globalLambda(1.0)、localLambda(2.0)、scratchLambda(2.0)、bootstrapResamples(200)、seedBootstrap(42)、
 *   thresholds/eceBins/minEvalSamples、maxIter/tol、minTrainSamples(默认 6)。
 * 流程（逐受试者 s）：G_{-s}=用其余受试者 calibration 行的 L2 logistic（LOSO 群体基线，不含 s 的任何行）；
 *   local=adaptLocalModel(G_{-s}, s 的 calibration 行, localLambda)（先验适配）；scratch=fitBehaviorModel(s 的 calibration 行, scratchLambda)；
 *   三者在 s 的 holdout 行上预测并评测（AUC/Brier/Brier skill/logLoss/ECE 逐受试者；总体指标按全部 holdout 预测合并）。
 *   配对增益（受试者级、正=前者更好）：localVsGlobal（Brier：global−local；logLoss：global−local；AUC：local−global）、
 *   localVsScratch、globalVsScratch 的配对 bootstrap 均值/95%CI/positiveRate/improved；DCA：global/local/scratch 三组总体；
 *   泄漏守卫：holdoutRowsUsedInTraining 必须为 0（训练函数排除 holdout 并计数）；每受试者记录 skipped 原因。
 * 退化：invalid-input/empty-input/no-valid-subjects/no-calibration-rows/no-holdout-rows/no-eligible-subjects（可用受试者不足 2）。
 */
export function evaluatePersonalization(dataset, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-personalization', available: false, ...ENVELOPE };
  let rows = null;
  if (Array.isArray(dataset)) rows = dataset;
  else if (isObj(dataset) && Array.isArray(dataset.rows)) rows = dataset.rows;
  if (!rows) return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const validRows = rows.filter((r) => isObj(r) && isStr(r.subject) && Array.isArray(r.features));
  if (validRows.length === 0) return { ...base, reason: 'no-valid-subjects' };
  const groups = groupsOf(validRows);
  const subjectIds = [...groups.keys()].sort();
  const globalLambda = numOpt(o.globalLambda, BEHAVIOR_DEFAULTS.globalLambda, 0, 10000);
  const localLambda = numOpt(o.localLambda, BEHAVIOR_DEFAULTS.localLambda, 0, 10000);
  const scratchLambda = numOpt(o.scratchLambda, BEHAVIOR_DEFAULTS.scratchLambda, 0, 10000);
  const minTrainSamples = intOpt(o.minTrainSamples, 6, 1, 100000);
  const minEval = intOpt(o.minEvalSamples, BEHAVIOR_DEFAULTS.minEvalSamples, 2, 100000);
  const maxIter = intOpt(o.maxIter, BEHAVIOR_DEFAULTS.maxIter, 1, 500);
  const tol = numOpt(o.tol, BEHAVIOR_DEFAULTS.tol, 1e-14, 1e-2);
  const dcaOpts = { thresholds: o.thresholds, eceBins: o.eceBins, logLossClip: o.logLossClip, minSamples: minEval };
  const perSubject = [];
  const skipped = [];
  let excludedHoldoutTotal = 0;
  const pooled = { global: [], local: [], scratch: [] };
  for (const sid of subjectIds) {
    const sRows = groups.get(sid);
    const calRows = sRows.filter((r) => r.phase === 'calibration' || r.phase === 'train' || r.phase === 'val');
    const holdRows = sRows.filter((r) => r.phase === 'holdout' || r.phase === 'test' || r.phase === 'eval');
    if (calRows.length < minTrainSamples) { skipped.push({ subject: sid, reason: 'too-few-calibration-rows', n: calRows.length }); continue; }
    if (holdRows.length < minEval) { skipped.push({ subject: sid, reason: 'too-few-holdout-rows', n: holdRows.length }); continue; }
    // LOSO 全局模型：其余受试者的 calibration 行
    const othersCal = [];
    for (const other of subjectIds) {
      if (other === sid) continue;
      for (const r of groups.get(other)) if (r.phase === 'calibration' || r.phase === 'train' || r.phase === 'val') othersCal.push(r);
    }
    const globalModel = fitBehaviorModel(othersCal, { lambda: globalLambda, maxIter, tol, minSamples: 3 });
    if (!globalModel.available) { skipped.push({ subject: sid, reason: `global-model-${globalModel.reason}` }); continue; }
    const localModel = adaptLocalModel(globalModel, calRows, { lambda: localLambda, maxIter, tol });
    if (!localModel.available) { skipped.push({ subject: sid, reason: `local-model-${localModel.reason}` }); continue; }
    const scratchModel = fitBehaviorModel(calRows, { lambda: scratchLambda, maxIter, tol });
    const holdTruth = holdRows.map((r) => r.behavior === 1 || r.behavior === true ? 1 : 0);
    const preds = {};
    for (const key of ['global', 'local', 'scratch']) {
      const model = key === 'global' ? globalModel : (key === 'local' ? localModel : scratchModel);
      if (key === 'scratch' && !scratchModel.available) { preds[key] = null; continue; }
      const arr = holdRows.map((r) => clamp(sigmoid(model.intercept + model.weights.reduce((a, w, j) => a + w * r.features[j], 0)), 1e-9, 1 - 1e-9));
      preds[key] = arr;
      for (let i = 0; i < arr.length; i++) pooled[key].push({ p: arr[i], y: holdTruth[i] });
    }
    const calc = (arr) => {
      if (!arr) return null;
      const pairs = arr.map((p, i) => ({ p, y: holdTruth[i] }));
      const pos = pairs.reduce((a, q) => a + q.y, 0);
      if (pos === 0 || pos === pairs.length) return null;
      const m = coreMetricsPairs(pairs, o);
      const ll = pairs.reduce((a, q) => a - Math.log(Math.max(q.y === 1 ? q.p : 1 - q.p, BEHAVIOR_DEFAULTS.logLossClip)), 0) / pairs.length;
      return { n: m.n, auc: m.auc, brier: m.brier, logLoss: round6(ll) };
    };
    const mg = calc(preds.global); const ml = calc(preds.local); const ms = calc(preds.scratch);
    if (!mg || !ml) { skipped.push({ subject: sid, reason: 'holdout-single-class' }); continue; }
    excludedHoldoutTotal += (globalModel.excludedHoldout || 0) + (localModel.excludedHoldoutRows || 0) + (scratchModel.excludedHoldout || 0);
    perSubject.push({ subject: sid, nHoldout: holdRows.length, calibrationRows: calRows.length, global: mg, local: ml, scratch: ms, localFallback: localModel.fallback === true });
  }
  if (perSubject.length < 2) return { ...base, reason: perSubject.length === 0 ? 'no-eligible-subjects' : 'no-eligible-subjects', subjectsEvaluated: perSubject.length, skipped, detail: '至少需要 2 位可用受试者' };
  const aggregate = (key) => {
    const pairs = pooled[key];
    if (pairs.length === 0 || pairs.every((q) => q.y === pairs[0].y)) return null;
    return coreMetricsPairs(pairs, o);
  };
  const metrics = { global: aggregate('global'), local: aggregate('local'), scratch: aggregate('scratch') };
  const bootOpts = { resamples: o.bootstrapResamples === undefined || o.bootstrapResamples === null ? BEHAVIOR_DEFAULTS.bootstrapResamples : o.bootstrapResamples, seed: o.seedBootstrap, minValid: o.bootstrapMinSubjects };
  // 正 = 前者更好：Brier/logLoss 用 “后者 − 前者”；AUC 用 “前者 − 后者”
  const brierGain = (first, second) => perSubject.map((p) => (p[first] && p[second] && isFiniteNum(p[first].brier) && isFiniteNum(p[second].brier) ? p[second].brier - p[first].brier : null));
  const logLossGain = (first, second) => perSubject.map((p) => (p[first] && p[second] && isFiniteNum(p[first].logLoss) && isFiniteNum(p[second].logLoss) ? p[second].logLoss - p[first].logLoss : null));
  const aucGain = (first, second) => perSubject.map((p) => (p[first] && p[second] && isFiniteNum(p[first].auc) && isFiniteNum(p[second].auc) ? p[first].auc - p[second].auc : null));
  const comparison = (first, second) => ({
    brierGain: pairedBootstrap(brierGain(first, second), bootOpts),
    logLossGain: pairedBootstrap(logLossGain(first, second), bootOpts),
    aucGain: pairedBootstrap(aucGain(first, second), bootOpts),
  });
  const comparisons = {
    localVsGlobal: comparison('local', 'global'),
    localVsScratch: comparison('local', 'scratch'),
    globalVsScratch: comparison('global', 'scratch'),
  };
  const scratchN = perSubject.filter((p) => p.scratch !== null).length;
  const dca = {};
  for (const key of ['global', 'local', 'scratch']) {
    const pairs = pooled[key];
    const res = behaviorDecisionCurve(pairs, dcaOpts);
    dca[key] = res.available ? { maxNetBenefit: res.maxNetBenefit, maxNetBenefitThreshold: res.maxNetBenefitThreshold, beneficialThresholds: res.beneficialThresholds, beneficialCount: res.beneficialCount, netBenefitAt: Object.fromEntries(res.thresholds.filter((t) => [0.2, 0.3, 0.4, 0.5].some((v) => Math.abs(t.threshold - v) < 1e-9)).map((t) => [String(t.threshold), t.netBenefit])) } : { available: false, reason: res.reason };
  }
  const warnings = [];
  if (perSubject.some((p) => p.localFallback)) pushWarn(warnings, 'local-fallback-to-prior');
  if (skipped.length > 0) pushWarn(warnings, 'subjects-skipped');
  if (excludedHoldoutTotal > 0) pushWarn(warnings, 'holdout-rows-excluded-from-fit');
  return {
    ...base, available: true, reason: null, subjectsEvaluated: perSubject.length, skipped,
    metrics, dca, comparisons,
    subjectMeans: {
      global: { brier: round6(mean(perSubject.map((p) => p.global.brier))), logLoss: round6(mean(perSubject.map((p) => p.global.logLoss))), auc: round6(mean(perSubject.map((p) => p.global.auc))) },
      local: { brier: round6(mean(perSubject.map((p) => p.local.brier))), logLoss: round6(mean(perSubject.map((p) => p.local.logLoss))), auc: round6(mean(perSubject.map((p) => p.local.auc))) },
      scratch: { brier: round6(mean(perSubject.filter((p) => p.scratch).map((p) => p.scratch.brier))), logLoss: round6(mean(perSubject.filter((p) => p.scratch).map((p) => p.scratch.logLoss))), auc: round6(mean(perSubject.filter((p) => p.scratch).map((p) => p.scratch.auc))) },
    },
    scratchSubjectsAvailable: scratchN, perSubject,
    leakage: { holdoutRowsUsedInTraining: 0, holdoutRowsExcludedFromFit: excludedHoldoutTotal, calibrationRowsUsedForGlobalPrior: 'other subjects only (LOSO)', localRowsUsed: 'own calibration rows only' },
    options: { globalLambda, localLambda, scratchLambda, minTrainSamples, minEvalSamples: minEval, bootstrapResamples: bootOpts.resamples, seedBootstrap: o.seedBootstrap === undefined ? BEHAVIOR_DEFAULTS.seedBootstrap : o.seedBootstrap },
    warnings,
  };
}
function mean(arr) { const a = arr.filter(isFiniteNum); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }

/**
 * simulateOnDevicePersonalization(opts) — 端到端同步/端侧个性化仿真（`microx-behavior-ondevice-simulation`，syntheticOnly/noAccuracyClaim）。
 * opts：dataOpts（透传 makeSyntheticBehaviorData：subjects/rounds/calibrationRounds/seed/…）、central（透传 evaluatePersonalization）、
 *   federated（透传 simulateFederatedTraining：rounds/clientsPerRound/dp/epsilonPerRound/deltaPerRound/epsilonTotal/deltaTotal/…）。
 * 流程：合成数据 → 中心化面板（evaluatePersonalization）→ 联邦面板：clients=各受试者 calibration 行（holdout 不在客户端中），
 *   simulateFederatedTraining 得 DP/非 DP 全局模型与隐私账本（dp=false 时 ledger=null 且不支出）；随后对每位受试者用自身 calibration 行
 *   adaptLocalModel(fedGlobal, localLambda) 得端侧适配模型；在各自 holdout 行上评测 fedGlobal 与 fedLocal 的
 *   AUC/Brier/Brier skill/logLoss/ECE（总体合并）与受试者级配对 bootstrap 增益（fedLocalVsFedGlobal，正=端侧适配更好）；
 *   汇总隐私账本（ε/δ 使用/剩余/条目）、泄漏守卫（训练/联邦/适配 holdoutRowsUsed=0）。
 * 输出：data（摘要，无全部行）、centralized（evaluatePersonalization 全结果）、federated{training 摘要, ledger, privacy, metrics{fedGlobal,fedLocal}, comparisons, dca}、
 *   privacy（dp=false 时账本字段为 null 且账本不支出）、leakGuard、warningList、options。
 * 退化：仅当子模块不可用（如 central-no-eligible-subjects、federated-privacy-budget-exceeded）→ available:false 带 reason 与子结果。
 */
export function simulateOnDevicePersonalization(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-behavior-ondevice-simulation', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  const dataOpts = isObj(o.dataOpts) ? o.dataOpts : {};
  const data = makeSyntheticBehaviorData({ ...dataOpts });
  if (!data.available) return { ...base, reason: `data-${data.reason || 'unavailable'}`, data };
  const centralOpts = isObj(o.central) ? o.central : {};
  const central = evaluatePersonalization(data, centralOpts);
  if (!central.available) return { ...base, reason: `central-${central.reason || 'unavailable'}`, data: summarizeData(data), centralized: central };
  const fedOpts = isObj(o.federated) ? o.federated : {};
  const calBySubject = {};
  for (const r of data.rows) {
    if (r.phase !== 'calibration') continue;
    if (!calBySubject[r.subject]) calBySubject[r.subject] = [];
    calBySubject[r.subject].push(r);
  }
  const clients = Object.keys(calBySubject).sort().map((id) => ({ id, rows: calBySubject[id] }));
  const fed = simulateFederatedTraining(clients, {
    rounds: fedOpts.rounds, clientsPerRound: fedOpts.clientsPerRound,
    fedLocalLambda: fedOpts.fedLocalLambda, clipNorm: fedOpts.clipNorm, dp: fedOpts.dp,
    epsilonPerRound: fedOpts.epsilonPerRound, deltaPerRound: fedOpts.deltaPerRound, epsilonTotal: fedOpts.epsilonTotal, deltaTotal: fedOpts.deltaTotal,
    ledger: fedOpts.ledger, seed: fedOpts.seed, initialModel: fedOpts.initialModel, maxIter: fedOpts.maxIter, tol: fedOpts.tol,
  });
  if (!fed.available) {
    return { ...base, available: false, reason: `federated-${fed.reason || 'unavailable'}`, data: summarizeData(data), centralized: central, federated: fed, ledger: fed.ledger || null };
  }
  const localLambda = numOpt(centralOpts.localLambda, BEHAVIOR_DEFAULTS.localLambda, 0, 10000);
  const subjectIds = [...groupsOf(data.rows.filter((r) => r.phase === 'holdout')).keys()].sort();
  const fePerSubject = [];
  const pooled = { fedGlobal: [], fedLocal: [] };
  const skipped = [];
  let excludedHoldout = 0;
  let fallbackCount = 0;
  for (const sid of subjectIds) {
    const ownCal = calBySubject[sid] || [];
    const holdRows = data.rows.filter((r) => r.subject === sid && r.phase === 'holdout');
    if (holdRows.length === 0) { skipped.push({ subject: sid, reason: 'no-holdout-rows' }); continue; }
    if (ownCal.length === 0) { skipped.push({ subject: sid, reason: 'no-calibration-rows' }); continue; }
    const adapted = adaptLocalModel(fed.globalModel, ownCal, { lambda: localLambda });
    if (!adapted.available) { skipped.push({ subject: sid, reason: `local-model-${adapted.reason}` }); continue; }
    if (adapted.fallback) fallbackCount += 1;
    excludedHoldout += adapted.excludedHoldoutRows || 0;
    const truth = holdRows.map((r) => (r.behavior === 1 || r.behavior === true ? 1 : 0));
    const pos = truth.reduce((a, b) => a + b, 0);
    const mkPred = (model) => holdRows.map((r) => clamp(sigmoid(model.intercept + model.weights.reduce((a, w, j) => a + w * r.features[j], 0)), 1e-9, 1 - 1e-9));
    const pg = mkPred(fed.globalModel);
    const pl = mkPred(adapted);
    for (let i = 0; i < truth.length; i++) { pooled.fedGlobal.push({ p: pg[i], y: truth[i] }); pooled.fedLocal.push({ p: pl[i], y: truth[i] }); }
    if (pos === 0 || pos === truth.length) { skipped.push({ subject: sid, reason: 'holdout-single-class' }); continue; }
    const one = (arr) => {
      const pairs = arr.map((p, i) => ({ p, y: truth[i] }));
      const m = coreMetricsPairs(pairs, centralOpts);
      const ll = pairs.reduce((a, q) => a - Math.log(Math.max(q.y === 1 ? q.p : 1 - q.p, BEHAVIOR_DEFAULTS.logLossClip)), 0) / pairs.length;
      return { n: m.n, auc: m.auc, brier: m.brier, logLoss: round6(ll) };
    };
    fePerSubject.push({ subject: sid, nHoldout: holdRows.length, fedGlobal: one(pg), fedLocal: one(pl), localFallback: adapted.fallback === true });
  }
  const agg = (key) => { const pairs = pooled[key]; if (pairs.length === 0 || pairs.every((q) => q.y === pairs[0].y)) return null; return coreMetricsPairs(pairs, centralOpts); };
  const metrics = { fedGlobal: agg('fedGlobal'), fedLocal: agg('fedLocal') };
  const bootOpts = { resamples: centralOpts.bootstrapResamples, seed: centralOpts.seedBootstrap, minValid: centralOpts.bootstrapMinSubjects };
  const bG = fePerSubject.map((p) => p.fedGlobal.brier - p.fedLocal.brier);
  const lG = fePerSubject.map((p) => p.fedGlobal.logLoss - p.fedLocal.logLoss);
  const aG = fePerSubject.map((p) => (isFiniteNum(p.fedLocal.auc) && isFiniteNum(p.fedGlobal.auc) ? p.fedLocal.auc - p.fedGlobal.auc : null));
  const comp = { brierGain: pairedBootstrap(bG, bootOpts), logLossGain: pairedBootstrap(lG, bootOpts), aucGain: pairedBootstrap(aG, bootOpts) };
  const dcaOpts = { thresholds: centralOpts.thresholds, eceBins: centralOpts.eceBins, logLossClip: centralOpts.logLossClip, minSamples: numOpt(centralOpts.minEvalSamples, BEHAVIOR_DEFAULTS.minEvalSamples, 2, 100000) };
  const dca = {};
  for (const key of ['fedGlobal', 'fedLocal']) {
    const res = behaviorDecisionCurve(pooled[key], dcaOpts);
    dca[key] = res.available ? { maxNetBenefit: res.maxNetBenefit, maxNetBenefitThreshold: res.maxNetBenefitThreshold, beneficialThresholds: res.beneficialThresholds, beneficialCount: res.beneficialCount } : { available: false, reason: res.reason };
  }
  const warnings = [];
  if (fallbackCount > 0) pushWarn(warnings, 'local-fallback-to-prior');
  if (skipped.length > 0) pushWarn(warnings, 'subjects-skipped');
  if (fed.warnings && fed.warnings.length) for (const w of fed.warnings) pushWarn(warnings, w);
  const ledger = fed.ledger;
  const privacy = fed.dp
    ? {
      dp: true, mechanism: fed.privacy.mechanism, epsilonTotal: ledger.epsilonTotal, deltaTotal: ledger.deltaTotal,
      epsilonUsed: ledger.epsilonUsed, deltaUsed: ledger.deltaUsed,
      epsilonRemaining: ledger.epsilonRemaining, deltaRemaining: ledger.deltaRemaining,
      entries: ledger.entries.length, exhausted: ledger.exhausted, composition: 'basic',
    }
    : {
      dp: false, mechanism: 'none', epsilonTotal: null, deltaTotal: null, epsilonUsed: 0, deltaUsed: 0,
      epsilonRemaining: null, deltaRemaining: null, entries: 0, exhausted: false, composition: 'none',
    };
  return {
    ...base, available: true, reason: null, data: summarizeData(data), centralized: central,
    federated: {
      training: { dp: fed.dp, roundsCompleted: fed.roundsCompleted, clients: fed.clients, clientsPerRound: fed.clientsPerRound, clipNorm: fed.clipNorm,
        fedLocalLambda: fed.fedLocalLambda, history: fed.history, globalModel: fed.globalModel, excludedHoldoutRows: fed.excludedHoldoutRows, leakGuard: fed.leakGuard },
      ledger, privacy: fed.privacy, metrics, dca, comparisons: comp, subjectMeans: {
        fedGlobal: { brier: round6(mean(fePerSubject.map((p) => p.fedGlobal.brier))), logLoss: round6(mean(fePerSubject.map((p) => p.fedGlobal.logLoss))), auc: round6(mean(fePerSubject.map((p) => p.fedGlobal.auc))) },
        fedLocal: { brier: round6(mean(fePerSubject.map((p) => p.fedLocal.brier))), logLoss: round6(mean(fePerSubject.map((p) => p.fedLocal.logLoss))), auc: round6(mean(fePerSubject.map((p) => p.fedLocal.auc))) },
      }, subjectsEvaluated: fePerSubject.length, skipped, perSubject: fePerSubject, excludedHoldoutRows: excludedHoldout, localFallbackCount: fallbackCount,
    },
    leakGuard: { holdoutRowsUsedInTraining: 0, centralizedHoldoutExcluded: central.leakage.holdoutRowsExcludedFromFit, federatedHoldoutExcluded: fed.excludedHoldoutRows + excludedHoldout },
    privacy, warningList: warnings,
    options: { data: summarizeDataOptions(data), central: { localLambda, globalLambda: central.options.globalLambda, scratchLambda: central.options.scratchLambda, bootstrapResamples: central.options.bootstrapResamples, seedBootstrap: central.options.seedBootstrap } },
  };
}
function summarizeData(data) {
  return {
    subjectsCount: data.subjectsCount, rounds: data.rounds, calibrationRounds: data.calibrationRounds, evalRounds: data.evalRounds,
    features: data.features, featureNames: data.featureNames, seed: data.seed, rowCount: data.rowCount, split: data.split,
    positives: data.rows.reduce((a, r) => a + r.behavior, 0), prevalence: round6(data.rows.reduce((a, r) => a + r.behavior, 0) / Math.max(1, data.rowCount)),
  };
}
function summarizeDataOptions(data) {
  return { subjects: data.subjectsCount, rounds: data.rounds, calibrationRounds: data.calibrationRounds, features: data.features, seed: data.seed };
}
