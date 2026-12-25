/**
 * inquiry.js — 对话式主动探询策略引擎（候选批次 97 / 第九十七批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“换挡 2（受控诱发 + 主动探询）”做成可复算、可对照、可审计的离线模块：
 *  - 问题库：10 个对话式探询问题（直接自报 / 间接线索 / 确认式 / 引导式），每个问题带
 *    5 状态 × 3 应答（no/unsure/yes）合成/启发式似然表与 leadingness（引导性 0–1）；
 *  - 选择策略：EIG（期望信息增益最大）、bandit（UCB：历史平均信息增益 + 探索奖励，允许有限重复提问）、
 *    random（确定性伪随机对照）、fixed（固定顺序对照）；每题可限制重复次数并排除已问；
 *  - 引导偏差控制：
 *      'none'   直用名义似然（忽略引导性）；
 *      'filter' 选题阶段剔除 leadingness > leadingThreshold 的引导性问题；
 *      'debias' 在 EIG 与贝叶斯更新中使用引导偏差修正通道：
 *               L_adj(j|s) = (1 − β·L)·L_nominal(j|s) + (β·L)·acquiescence(j)，β=assumedBias（默认 0.3），
 *               shift 截断 ≤ 0.9（默认默许分布 no/unsure/yes = [0.05, 0.10, 0.85]）；
 *  - 合成应答者：真实状态 → 名义似然；引导性以 shift = biasStrength·leadingness 混入默许分布；
 *    biasStrength=0 为“无偏对照”，biasStrength>0 为“易受引导的应答者”；
 *  - 探询记录事件编码：把原始事件/步骤/会话导出规范化为 ask/answer/skip/stop 事件序列（seq、时间、问题、
 *    应答、计数、非法事件、截断与时间倒序告警）；
 *  - 离线复算：replayInquirySession 从先验重放事件日志，与记录的后验/信息增益比对（篡改/不一致检测）；
 *  - 合成对话模拟：runInquiryEpisode 单段模拟；simulateInquiryDialogue 对照 EIG/bandit/random/fixed 在
 *    无偏与有偏应答者、无偏控制/filter/debias 条件下的准确率、Brier、Brier skill、logLoss、最终熵与 ECE；
 *  - 与现有 Guided Probe / active-probe 衔接：buildGuidedProbeBridge 把 8 项 active-probe 任务转成探询问题
 *    （low/mid/high → no/unsure/yes），encodeGuidedProbeSession 把 activeProbe 会话导出转成探询事件日志，
 *    可经 replayInquirySession 复算并与 buildActiveProbeAnalysis 的最终后验对照。
 *
 * 零静默错误契约：
 *  - 非法/缺失/非有限输入逐项跳过并计数；不扩散 NaN/Infinity；不修改入参；输出可 JSON 往返；
 *  - 退化输入返回 { available:false, reason } 而不抛错；固定种子（mulberry32）确定性可复现。
 *
 * 边界声明：全部为合成问题库/似然表/合成应答者与工具链验证；问题措辞、似然与偏差参数（biasStrength、
 * assumedBias、默许分布）均为合成/启发式设定，不代表真实受试者的应答行为、真实引导偏差大小、真实读心
 * 或真实准确率；“debias”默认在模拟中假设偏差强度已知/可估，真实场景需另行校准；真实数据待 ACC-02。
 */
import { ACTIVE_PROBE_TASKS } from './active-probe.js';

export const INQUIRY_DEFAULTS = Object.freeze({
  states: Object.freeze(['calm', 'stress', 'joy', 'load', 'suppressed']),
  outcomes: Object.freeze(['no', 'unsure', 'yes']),
  steps: 5,
  subjects: 300,
  seed: 20261224,
  prior: Object.freeze([0.2, 0.2, 0.2, 0.2, 0.2]),
  likelihoodFloor: 0.02,
  biasControl: 'none',
  leadingThreshold: 0.3,
  assumedBias: 0.3,
  acquiescence: Object.freeze([0.05, 0.10, 0.85]),
  biasStrength: 0.6,
  maxRepeats: 2,
  exploration: 0.15,
  maxEvents: 200,
  maxSteps: 30,
  mismatchTolerance: 1e-4,
  logLossClip: 1e-9,
  eceBins: 10,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

const DEFAULT_STATES = INQUIRY_DEFAULTS.states;
const DEFAULT_OUTCOMES = INQUIRY_DEFAULTS.outcomes;
const STATE_INDEX = Object.freeze(Object.fromEntries(DEFAULT_STATES.map((s, i) => [s, i])));
const PROBE_OUTCOME_MAP = Object.freeze({ low: 'no', mid: 'unsure', high: 'yes' });

const CAVEAT = '对话式主动探询策略引擎（EIG/UCB bandit/随机/固定顺序选题、引导偏差 filter/debias 控制、事件编码与离线复算、合成应答者模拟、Guided Probe 桥接）仅以合成问题库/似然表/合成应答者与工具链验证；问题措辞、似然、biasStrength/assumedBias 与默许分布均为合成/启发式设定，不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率；真实数据与偏差校准仍待 ACC-02。';
const ENVELOPE = { evidenceLevel: INQUIRY_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };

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
function rngNextState(st) {
  st.s = (st.s + 0x6d2b79f5) | 0;
  let t = st.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// 问题库（合成/启发式设定；顺序即 fixed 策略默认顺序）
// 状态顺序：calm, stress, joy, load, suppressed；应答顺序：no, unsure, yes
// ---------------------------------------------------------------------------
const QUESTION_DEFS = [
  {
    id: 'q_stress_direct', kind: 'direct', leadingness: 0,
    text: '你现在感到紧张或有压力吗？', textEn: 'Are you feeling tense or stressed right now?',
    likelihoods: [[0.78, 0.17, 0.05], [0.08, 0.12, 0.80], [0.72, 0.18, 0.10], [0.25, 0.35, 0.40], [0.30, 0.40, 0.30]],
  },
  {
    id: 'q_leading_stress', kind: 'leading', leadingness: 0.85,
    text: '你其实非常紧张，对吧？', textEn: "You're actually very stressed, aren't you?",
    likelihoods: [[0.90, 0.06, 0.04], [0.02, 0.04, 0.94], [0.88, 0.08, 0.04], [0.35, 0.30, 0.35], [0.30, 0.30, 0.40]],
  },
  {
    id: 'q_joy_direct', kind: 'direct', leadingness: 0,
    text: '你现在感到愉快或放松吗？', textEn: 'Do you feel pleasant or relaxed right now?',
    likelihoods: [[0.10, 0.20, 0.70], [0.72, 0.18, 0.10], [0.06, 0.10, 0.84], [0.55, 0.25, 0.20], [0.40, 0.30, 0.30]],
  },
  {
    id: 'q_leading_calm', kind: 'leading', leadingness: 0.85,
    text: '你一点也不紧张，对吧？', textEn: "You're not stressed at all, right?",
    likelihoods: [[0.02, 0.04, 0.94], [0.90, 0.06, 0.04], [0.04, 0.06, 0.90], [0.35, 0.30, 0.35], [0.40, 0.30, 0.30]],
  },
  {
    id: 'q_load_direct', kind: 'direct', leadingness: 0,
    text: '你现在觉得脑子很累、任务很重吗？', textEn: 'Do you feel mentally tired or heavily loaded right now?',
    likelihoods: [[0.74, 0.18, 0.08], [0.30, 0.30, 0.40], [0.76, 0.16, 0.08], [0.06, 0.10, 0.84], [0.35, 0.35, 0.30]],
  },
  {
    id: 'q_suppress_direct', kind: 'direct', leadingness: 0,
    text: '你正在刻意控制自己的表情或情绪吗？', textEn: 'Are you deliberately controlling your expression or emotions?',
    likelihoods: [[0.72, 0.20, 0.08], [0.28, 0.32, 0.40], [0.66, 0.22, 0.12], [0.42, 0.32, 0.26], [0.08, 0.12, 0.80]],
  },
  {
    id: 'q_confirm_calm', kind: 'confirm', leadingness: 0.2,
    text: '刚才的观察似乎显示你比较放松，你认同吗？', textEn: 'The earlier observation suggested you are rather relaxed. Do you agree?',
    likelihoods: [[0.08, 0.12, 0.80], [0.66, 0.20, 0.14], [0.12, 0.16, 0.72], [0.42, 0.30, 0.28], [0.36, 0.32, 0.32]],
  },
  {
    id: 'q_confirm_tension', kind: 'confirm', leadingness: 0.2,
    text: '刚才的观察似乎显示你有些紧张，你认同吗？', textEn: 'The earlier observation suggested some tension. Do you agree?',
    likelihoods: [[0.72, 0.18, 0.10], [0.08, 0.12, 0.80], [0.60, 0.24, 0.16], [0.28, 0.32, 0.40], [0.26, 0.34, 0.40]],
  },
  {
    id: 'q_body_indirect', kind: 'indirect', leadingness: 0,
    text: '你此刻注意到自己的心跳、呼吸或身体有变化吗？', textEn: 'Do you notice any changes in your heartbeat, breathing, or body right now?',
    likelihoods: [[0.66, 0.24, 0.10], [0.10, 0.16, 0.74], [0.34, 0.30, 0.36], [0.40, 0.30, 0.30], [0.30, 0.32, 0.38]],
  },
  {
    id: 'q_continue_indirect', kind: 'indirect', leadingness: 0,
    text: '如果现在继续做同样的任务 10 分钟，你会觉得吃力吗？', textEn: 'If you continued the same task for another 10 minutes, would it feel demanding?',
    likelihoods: [[0.68, 0.22, 0.10], [0.22, 0.26, 0.52], [0.50, 0.30, 0.20], [0.08, 0.14, 0.78], [0.36, 0.34, 0.30]],
  },
];

function freezeQuestion(def) {
  return Object.freeze({
    ...def,
    outcomes: DEFAULT_OUTCOMES,
    likelihoods: Object.freeze(def.likelihoods.map((row) => Object.freeze([...row]))),
  });
}
/** 默认探询问题库（10 题：直接自报 4、确认式 2、引导式 2、间接 2；冻结；顺序即 fixed 策略默认顺序） */
export const INQUIRY_QUESTIONS = Object.freeze(QUESTION_DEFS.map(freezeQuestion));

// ---------------------------------------------------------------------------
// 基础向量/似然工具
// ---------------------------------------------------------------------------
function resolveStates(...candidates) {
  for (const c of candidates) {
    if (Array.isArray(c) && c.length >= 2 && c.every(isStr)) {
      const uniq = [];
      for (const s of c) { const t = s.trim(); if (!uniq.includes(t)) uniq.push(t); }
      if (uniq.length === c.length) return uniq;
    }
  }
  return [...DEFAULT_STATES];
}
function resolveOutcomes(...candidates) {
  for (const c of candidates) {
    if (Array.isArray(c) && c.length >= 1 && c.every(isStr)) {
      const uniq = [];
      for (const s of c) { const t = s.trim(); if (!uniq.includes(t)) uniq.push(t); }
      if (uniq.length === c.length) return uniq;
    }
  }
  return [...DEFAULT_OUTCOMES];
}
function normalizeVectorInput(input, states) {
  const K = states.length;
  let raw = null;
  if (Array.isArray(input) && input.length === K) raw = input;
  else if (isObj(input)) {
    raw = new Array(K);
    for (let i = 0; i < K; i++) {
      if (!(states[i] in input)) return null;
      raw[i] = input[states[i]];
    }
  }
  if (!raw) return null;
  let sum = 0;
  const out = new Array(K);
  for (let i = 0; i < K; i++) {
    const v = raw[i];
    if (!isFiniteNum(v) || v < 0) return null;
    out[i] = v;
    sum += v;
  }
  if (!(sum > 0)) return null;
  return out.map((v) => v / sum);
}
function entropyBitsOf(p) {
  let h = 0;
  for (const v of p) if (v > 0) h -= v * Math.log2(v);
  return Math.max(0, h);
}
function argmaxIndex(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}
function normalizeAcquiescence(input, L) {
  if (Array.isArray(input) && input.length === L && input.every((v) => isFiniteNum(v) && v >= 0)) {
    const sum = input.reduce((a, b) => a + b, 0);
    if (sum > 0) return input.map((v) => v / sum);
  }
  if (L === 3) return [...INQUIRY_DEFAULTS.acquiescence];
  if (L === 1) return [1];
  const out = new Array(L).fill(0.15 / (L - 1));
  out[L - 1] = 0.85;
  return out;
}
function questionOutcomes(q, fallbackOutcomes) {
  return Array.isArray(q.outcomes) && q.outcomes.length >= 1 && q.outcomes.every(isStr) ? q.outcomes.map((s) => s.trim()) : fallbackOutcomes;
}

function bankOf(opts) {
  if (opts && Array.isArray(opts.questions) && opts.questions.length > 0) return opts.questions;
  return INQUIRY_QUESTIONS;
}
/** 解析问题：字符串 id → 在题库中查找；对象含 likelihoods → 直接用；对象仅含 id → 用题库条目补齐。 */
function resolveQuestion(q, opts = {}) {
  const bank = bankOf(opts);
  if (typeof q === 'string') {
    const id = q.trim();
    const found = bank.find((x) => isObj(x) && x.id === id);
    if (found) return { ok: true, question: found };
    const bankDefault = INQUIRY_QUESTIONS.find((x) => x.id === id);
    if (bankDefault) return { ok: true, question: bankDefault };
    return { ok: false, reason: 'unknown-question', questionId: id };
  }
  if (!isObj(q)) return { ok: false, reason: 'invalid-question', questionId: null };
  if (Array.isArray(q.likelihoods)) {
    if (!isStr(q.id)) return { ok: false, reason: 'invalid-question', questionId: null };
    return { ok: true, question: q };
  }
  if (isStr(q.id)) {
    const found = bank.find((x) => isObj(x) && x.id === q.id.trim()) || INQUIRY_QUESTIONS.find((x) => x.id === q.id.trim());
    if (found) return { ok: true, question: { ...found, ...q, likelihoods: found.likelihoods } };
    return { ok: false, reason: 'unknown-question', questionId: q.id.trim() };
  }
  return { ok: false, reason: 'invalid-question', questionId: null };
}

/**
 * getInquiryLikelihood(question, opts) — 将问题似然规范化为状态×应答矩阵，并按 biasControl 应用偏差修正通道。
 * opts: states、outcomes(仅在问题未自带 outcomes 时回退)、likelihoodFloor(默认 0.02，行内含 0 时按加法平滑)、
 *       biasControl('none'|'filter'|'debias'；filter/debias 的通道含义见文件头)、assumedBias(β∈[0,1]，默认 0.3)、
 *       acquiescence(默认 [0.05,0.10,0.85])、questions(自定义题库)。
 * 返回 { available, questionId, questionKind, leadingness, states, outcomes, nominal(归一化名义矩阵),
 *        likelihoods(按 biasControl 调整后的矩阵), biasControl, biasApplied, shift, assumedBias, warnings }；
 * 退化 reason：unknown-question/invalid-question/invalid-states/invalid-outcomes/invalid-likelihoods。
 */
export function getInquiryLikelihood(question, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-likelihood', available: false, ...ENVELOPE };
  const rq = resolveQuestion(question, o);
  if (!rq.ok) return { ...base, reason: rq.reason, questionId: rq.questionId };
  const q = rq.question;
  const states = resolveStates(o.states);
  const K = states.length;
  const fallbackOutcomes = resolveOutcomes(o.outcomes);
  const outcomes = questionOutcomes(q, fallbackOutcomes);
  const L = outcomes.length;
  if (K < 2) return { ...base, reason: 'invalid-states', questionId: q.id };
  if (L < 1 || !outcomes.every(isStr)) return { ...base, reason: 'invalid-outcomes', questionId: q.id };
  const floor = numOpt(o.likelihoodFloor, INQUIRY_DEFAULTS.likelihoodFloor, 0, 0.5);
  const warnings = [];
  // 行解析：数组（按 states 顺序）或对象（按状态名）
  const rawRows = [];
  for (let i = 0; i < K; i++) {
    let row = null;
    if (Array.isArray(q.likelihoods)) row = q.likelihoods[i];
    else if (isObj(q.likelihoods)) row = q.likelihoods[states[i]];
    if (!Array.isArray(row) || row.length !== L) return { ...base, reason: 'invalid-likelihoods', questionId: q.id, states, outcomes };
    const vals = row.map((v) => (isFiniteNum(v) && v >= 0 ? v : NaN));
    if (vals.some((v) => !Number.isFinite(v))) return { ...base, reason: 'invalid-likelihoods', questionId: q.id, states, outcomes };
    let sum = vals.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) return { ...base, reason: 'invalid-likelihoods', questionId: q.id, states, outcomes };
    let norm = vals;
    if (floor > 0 && vals.some((v) => v === 0)) {
      norm = vals.map((v) => v + floor);
      sum = norm.reduce((a, b) => a + b, 0);
      pushWarn(warnings, 'likelihood-floor-applied');
    }
    rawRows.push(norm.map((v) => v / sum));
  }
  let leadingness = 0;
  if (isFiniteNum(q.leadingness)) leadingness = clamp(q.leadingness, 0, 1);
  else if (q.leadingness !== undefined) pushWarn(warnings, 'invalid-leadingness-treated-as-0');
  const biasControl = o.biasControl === 'filter' || o.biasControl === 'debias' ? o.biasControl : 'none';
  const assumedBias = numOpt(o.assumedBias, INQUIRY_DEFAULTS.assumedBias, 0, 1);
  const acq = normalizeAcquiescence(o.acquiescence, L);
  const shift = biasControl === 'debias' ? clamp(assumedBias * leadingness, 0, 0.9) : 0;
  let likelihoods = rawRows;
  if (shift > 0) {
    likelihoods = rawRows.map((row) => {
      const adj = row.map((v, j) => (1 - shift) * v + shift * acq[j]);
      const sum = adj.reduce((a, b) => a + b, 0);
      return adj.map((v) => v / sum);
    });
  }
  return {
    ...base, available: true, questionId: q.id, questionKind: typeof q.kind === 'string' ? q.kind : 'custom',
    text: typeof q.text === 'string' ? q.text : q.id, textEn: typeof q.textEn === 'string' ? q.textEn : q.id,
    leadingness: round6(leadingness), states, outcomes, outcomesCount: L, nominal: rawRows, likelihoods,
    biasControl, biasApplied: shift > 0, shift: round6(shift), assumedBias: round6(assumedBias), warnings,
  };
}

/**
 * computeQuestionEig(posterior, question, opts) — 问题期望信息增益 EIG = H(p) − E_o[H(p|o)]（bits）。
 * posterior 支持数组（按 states 顺序）或 {state: prob} 对象；似然按 getInquiryLikelihood（含 biasControl/debias）。
 * 返回 eig、entropyBefore、expectedPosteriorEntropy、outcomeProbabilities（按应答标签）、biasApplied 等。
 * 退化 reason：invalid-posterior/unknown-question/invalid-question/invalid-states/invalid-likelihoods。
 */
export function computeQuestionEig(posterior, question, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-eig', available: false, ...ENVELOPE };
  const states = resolveStates(o.states);
  const p = normalizeVectorInput(posterior, states);
  if (!p) return { ...base, reason: 'invalid-posterior', states };
  const lik = getInquiryLikelihood(question, o);
  if (!lik.available) return { ...base, reason: lik.reason, questionId: lik.questionId || null, states };
  const K = states.length;
  const L = lik.outcomes.length;
  const matrix = lik.likelihoods;
  const hBefore = entropyBitsOf(p);
  let expectedH = 0;
  let poSum = 0;
  const outcomeProbabilities = {};
  for (let j = 0; j < L; j++) {
    let po = 0;
    for (let i = 0; i < K; i++) po += p[i] * matrix[i][j];
    outcomeProbabilities[lik.outcomes[j]] = round6(po);
    poSum += po;
    if (po > 1e-15) {
      const post = p.map((pi, i) => (pi * matrix[i][j]) / po);
      expectedH += po * entropyBitsOf(post);
    }
  }
  const eig = Math.max(0, hBefore - expectedH);
  const warnings = lik.warnings.slice();
  if (!(poSum > 0)) return { ...base, reason: 'invalid-likelihoods', questionId: lik.questionId, states, outcomes: lik.outcomes };
  if (Math.abs(poSum - 1) > 1e-6) pushWarn(warnings, 'outcome-probabilities-renormalized');
  return {
    ...base, available: true, questionId: lik.questionId, questionKind: lik.questionKind, leadingness: lik.leadingness,
    states, outcomes: lik.outcomes, eig: round6(eig), entropyBefore: round6(hBefore), expectedPosteriorEntropy: round6(expectedH),
    outcomeProbabilities, biasControl: lik.biasControl, biasApplied: lik.biasApplied, shift: lik.shift, warnings,
  };
}

function applyAnswerRaw(priorIn, question, answer, o) {
  const states = o.states;
  const lik = getInquiryLikelihood(question, { ...o, states });
  if (!lik.available) return { available: false, reason: lik.reason, questionId: lik.questionId || null };
  const L = lik.outcomes.length;
  let oi = -1;
  if (isFiniteNum(answer)) {
    const t = Math.trunc(answer);
    if (t === answer && t >= 0 && t < L) oi = t;
  } else if (typeof answer === 'string') {
    const a = answer.trim();
    const idx = lik.outcomes.indexOf(a);
    if (idx >= 0) oi = idx;
    else if (/^\d+$/.test(a) && Number(a) >= 0 && Number(a) < L) oi = Number(a);
  }
  if (oi < 0) return { available: false, reason: 'invalid-answer', questionId: lik.questionId, answer: answer == null ? null : String(answer), outcomes: lik.outcomes };
  const K = states.length;
  const p = normalizeVectorInput(o.posteriorRaw !== undefined ? o.posteriorRaw : priorIn, states);
  if (!p) return { available: false, reason: 'invalid-posterior', questionId: lik.questionId };
  const matrix = lik.likelihoods;
  const postRaw = new Array(K);
  let sum = 0;
  let predicted = 0;
  for (let i = 0; i < K; i++) {
    postRaw[i] = p[i] * matrix[i][oi];
    sum += postRaw[i];
    predicted += p[i] * matrix[i][oi];
  }
  if (!(sum > 0)) return { available: false, reason: 'zero-evidence', questionId: lik.questionId, answer: lik.outcomes[oi], outcomeIndex: oi };
  for (let i = 0; i < K; i++) postRaw[i] /= sum;
  const hBefore = entropyBitsOf(p);
  const hAfter = entropyBitsOf(postRaw);
  return {
    available: true, questionId: lik.questionId, questionKind: lik.questionKind, leadingness: lik.leadingness,
    answer: lik.outcomes[oi], outcomeIndex: oi, posteriorRaw: postRaw, posterior: postRaw.map(round6),
    posteriorByState: Object.fromEntries(states.map((s, i) => [s, round6(postRaw[i])])),
    entropyBefore: round6(hBefore), entropyAfter: round6(hAfter), infoGain: round6(Math.max(0, hBefore - hAfter)),
    predictedProbability: round6(predicted), biasControl: lik.biasControl, biasApplied: lik.biasApplied, shift: lik.shift,
    warnings: lik.warnings,
  };
}

/**
 * updateInquiryPosterior(posterior, question, answer, opts) — 单次探询应答的贝叶斯更新。
 * answer 可为应答标签（no/unsure/yes）或索引；似然按 biasControl（none/filter=名义；debias=修正通道）。
 * 返回 posterior（数组）、posteriorByState、answer/outcomeIndex、entropyBefore/After、infoGain、predictedProbability 等；
 * 退化 reason：invalid-posterior/unknown-question/invalid-question/invalid-likelihoods/invalid-answer/zero-evidence。
 */
export function updateInquiryPosterior(posterior, question, answer, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-update', available: false, ...ENVELOPE };
  const states = resolveStates(o.states);
  const p = normalizeVectorInput(posterior, states);
  if (!p) return { ...base, reason: 'invalid-posterior', states };
  const res = applyAnswerRaw(p, question, answer, { ...o, states, posteriorRaw: p });
  if (!res.available) return { ...base, ...res, states };
  return { ...base, ...res, states };
}

// ---------------------------------------------------------------------------
// Bandit 状态
// ---------------------------------------------------------------------------
/**
 * recordBanditReward(bandit, questionId, reward, opts) — 记录一次提问的实际信息增益奖励（纯函数，返回新 bandit）。
 * bandit: { counts:{qid:n}, rewardSums:{qid:sum}, total:N, history:[...] }；reward 非有限 → invalid-reward；
 * 负 reward 截断为 0 并告警 negative-reward-clamped；history 最多保留最近 100 条。
 */
export function recordBanditReward(bandit, questionId, reward, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-bandit', available: false, ...ENVELOPE };
  const qid = typeof questionId === 'string' ? questionId.trim() : '';
  if (!qid) return { ...base, reason: 'invalid-question-id' };
  if (!isFiniteNum(reward)) return { ...base, reason: 'invalid-reward', questionId: qid };
  const warnings = [];
  let r = reward;
  if (r < 0) { r = 0; pushWarn(warnings, 'negative-reward-clamped'); }
  const src = isObj(bandit) ? bandit : {};
  const counts = { ...(isObj(src.counts) ? src.counts : {}) };
  const rewardSums = { ...(isObj(src.rewardSums) ? src.rewardSums : {}) };
  const total = intOpt(src.total, Object.values(counts).reduce((a, b) => a + (isFiniteNum(b) ? b : 0), 0), 0, 1e9);
  counts[qid] = (isFiniteNum(counts[qid]) ? counts[qid] : 0) + 1;
  rewardSums[qid] = round6((isFiniteNum(rewardSums[qid]) ? rewardSums[qid] : 0) + r);
  const history = (Array.isArray(src.history) ? src.history : []).slice(-99);
  history.push({ questionId: qid, reward: round6(r) });
  const cap = intOpt(o.maxHistory, 100, 1, 1000);
  while (history.length > cap) history.shift();
  return {
    ...base, available: true, questionId: qid, reward: round6(r), count: counts[qid], meanReward: round6(rewardSums[qid] / counts[qid]),
    bandit: { counts, rewardSums, total: total + 1, history }, warnings,
  };
}

// ---------------------------------------------------------------------------
// 选题策略
// ---------------------------------------------------------------------------
/**
 * selectInquiryQuestion(posterior, context, opts) — 选择下一道探询问题。
 * context: { askedIds?: string[], bandit?: bandit 状态, rngState?: int, fixedOrder?: string[] }。
 * opts: strategy('eig' 默认 | 'bandit' | 'random' | 'fixed')、questions、states、outcomes、biasControl、
 *       assumedBias、leadingThreshold(默认 0.3，biasControl='filter' 时 leadingness>阈值者被剔除)、
 *       maxRepeats(eig/random/fixed 默认 1，bandit 默认 2)、exploration(UCB c，默认 0.15)、seed(随机策略默认 42)。
 * EIG：按问题 EIG 降序（并列按题库顺序）；fixed：按 context.fixedOrder/题库顺序取首个合格；random：确定性伪随机选合格项；
 * bandit：UCB score_q = (n_q>0 ? rewardSum_q/n_q : EIG_q) + exploration·sqrt(ln(N+1)/(n_q+1))，N=已记录总次数。
 * 返回选中的 question（完整问题对象）、questionId、score、eig、ranking、被剔除/无效/达到重复上限清单、bandit（原样副本）、rngState。
 * 退化 reason：invalid-strategy/invalid-posterior/no-questions/no-eligible-questions。
 */
export function selectInquiryQuestion(posterior, context = {}, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const ctx = isObj(context) ? context : {};
  const base = { schema: 'microx-inquiry-selection', available: false, ...ENVELOPE };
  const strategy = o.strategy === undefined ? 'eig' : o.strategy;
  if (!['eig', 'bandit', 'random', 'fixed'].includes(strategy)) return { ...base, reason: 'invalid-strategy', strategy: strategy == null ? null : String(strategy) };
  const states = resolveStates(o.states, ctx.states);
  const p = normalizeVectorInput(posterior, states);
  if (!p) return { ...base, reason: 'invalid-posterior', strategy, states };
  const rawQuestions = o.questions !== undefined ? o.questions : INQUIRY_QUESTIONS;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return { ...base, reason: 'no-questions', strategy, states };
  const biasControl = o.biasControl === 'filter' || o.biasControl === 'debias' ? o.biasControl : 'none';
  const leadingThreshold = numOpt(o.leadingThreshold, INQUIRY_DEFAULTS.leadingThreshold, 0, 1);
  const maxRepeats = intOpt(o.maxRepeats, strategy === 'bandit' ? INQUIRY_DEFAULTS.maxRepeats : 1, 1, 10);
  const exploration = numOpt(o.exploration, INQUIRY_DEFAULTS.exploration, 0, 10);
  const askedIds = Array.isArray(ctx.askedIds) ? ctx.askedIds.filter(isStr) : [];
  const askedCounts = {};
  for (const id of askedIds) askedCounts[id] = (askedCounts[id] || 0) + 1;
  const passOpts = {
    states, biasControl, assumedBias: o.assumedBias, leadingThreshold, likelihoodFloor: o.likelihoodFloor,
    acquiescence: o.acquiescence, outcomes: o.outcomes, questions: rawQuestions,
  };
  const evaluated = [];
  const filtered = [];
  const invalid = [];
  const maxReached = [];
  const seenIds = new Set();
  for (let idx = 0; idx < rawQuestions.length; idx++) {
    const rq = resolveQuestion(rawQuestions[idx], { questions: rawQuestions });
    if (!rq.ok) { invalid.push({ index: idx, reason: rq.reason, questionId: rq.questionId || null }); continue; }
    const q = rq.question;
    if (seenIds.has(q.id)) { invalid.push({ index: idx, reason: 'duplicate-question-id', questionId: q.id }); continue; }
    seenIds.add(q.id);
    const lik = getInquiryLikelihood(q, passOpts);
    if (!lik.available) { invalid.push({ index: idx, reason: lik.reason, questionId: q.id }); continue; }
    if (biasControl === 'filter' && lik.leadingness > leadingThreshold) { filtered.push(q.id); continue; }
    const eigRes = computeQuestionEig(p, q, passOpts);
    if (!eigRes.available) { invalid.push({ index: idx, reason: eigRes.reason, questionId: q.id }); continue; }
    const count = askedCounts[q.id] || 0;
    if (count >= maxRepeats) { maxReached.push(q.id); continue; }
    evaluated.push({ idx, question: q, questionId: q.id, eig: eigRes.eig, eigRes, askedCount: count, leadingness: lik.leadingness });
  }
  if (evaluated.length === 0) {
    return { ...base, reason: 'no-eligible-questions', strategy, states, filtered, invalid, maxReached, eligibleCount: 0 };
  }
  const banditIn = isObj(ctx.bandit) ? ctx.bandit : null;
  const banditOut = banditIn
    ? { counts: { ...(isObj(banditIn.counts) ? banditIn.counts : {}) }, rewardSums: { ...(isObj(banditIn.rewardSums) ? banditIn.rewardSums : {}) }, total: isFiniteNum(banditIn.total) ? banditIn.total : 0, history: Array.isArray(banditIn.history) ? banditIn.history.slice() : [] }
    : { counts: {}, rewardSums: {}, total: 0, history: [] };
  const rngSeed = intOpt(ctx.rngState !== undefined ? ctx.rngState : o.seed, INQUIRY_DEFAULTS.seed, -2147483648, 2147483647);
  let rngStateOut = rngSeed;
  const scored = evaluated.map((e) => ({ ...e, score: e.eig }));
  let chosen = null;
  let outReason = null;
  if (strategy === 'eig') {
    scored.sort((a, b) => (b.eig - a.eig) || (a.idx - b.idx));
    chosen = scored[0];
  } else if (strategy === 'fixed') {
    const order = Array.isArray(ctx.fixedOrder) && ctx.fixedOrder.length ? ctx.fixedOrder.filter(isStr) : rawQuestions.map((q) => (isStr(q) ? q.trim() : (isObj(q) && isStr(q.id) ? q.id.trim() : null))).filter(Boolean);
    const rank = new Map();
    order.forEach((id, i) => { if (!rank.has(id)) rank.set(id, i); });
    scored.sort((a, b) => {
      const ra = rank.has(a.questionId) ? rank.get(a.questionId) : 100000 + a.idx;
      const rb = rank.has(b.questionId) ? rank.get(b.questionId) : 100000 + b.idx;
      return (ra - rb) || (a.idx - b.idx);
    });
    chosen = scored[0];
  } else if (strategy === 'random') {
    const st = { s: rngSeed | 0 };
    const u = rngNextState(st);
    rngStateOut = st.s;
    const pick = Math.min(scored.length - 1, Math.floor(u * scored.length));
    chosen = scored[pick];
  } else if (strategy === 'bandit') {
    const counts = banditOut.counts;
    const rewardSums = banditOut.rewardSums;
    const total = isFiniteNum(banditOut.total) ? banditOut.total : 0;
    for (const e of scored) {
      const nq = isFiniteNum(counts[e.questionId]) ? counts[e.questionId] : 0;
      const mean = nq > 0 ? (isFiniteNum(rewardSums[e.questionId]) ? rewardSums[e.questionId] : 0) / nq : e.eig;
      e.score = round6(mean + exploration * Math.sqrt(Math.log(total + 1) / (nq + 1)));
      e.banditMean = round6(mean);
    }
    scored.sort((a, b) => (b.score - a.score) || (b.eig - a.eig) || (a.idx - b.idx));
    chosen = scored[0];
  }
  if (!chosen) return { ...base, reason: outReason || 'no-eligible-questions', strategy, states };
  const q = chosen.question;
  const questionOut = {
    ...q,
    likelihoods: Array.isArray(q.likelihoods) ? q.likelihoods : likOrNull(q, passOpts),
    outcomes: questionOutcomes(q, resolveOutcomes(o.outcomes)),
  };
  const ranking = scored.map((e) => ({ questionId: e.questionId, eig: e.eig, score: round6(e.score), askedCount: e.askedCount, ...(strategy === 'bandit' ? { banditMean: e.banditMean } : {}) }));
  return {
    ...base, available: true, reason: null, strategy, states, posterior: p.map(round6), questionId: chosen.questionId, question: questionOut,
    index: chosen.idx, score: round6(chosen.score), eig: chosen.eig, ranking,
    eigDetail: chosen.eigRes, filtered, invalid, maxReached, eligibleCount: scored.length, askedCountBefore: chosen.askedCount,
    biasControl, biasApplied: chosen.eigRes.biasApplied, leadingThreshold: leadingThreshold, maxRepeats, exploration,
    bandit: banditOut, rngState: rngStateOut, seedUsed: rngSeed,
  };
}
function likOrNull(q, passOpts) {
  const lik = getInquiryLikelihood(q, passOpts);
  return lik.available ? lik.likelihoods : null;
}

// ---------------------------------------------------------------------------
// 事件编码
// ---------------------------------------------------------------------------
function extractRawEventSource(input) {
  if (Array.isArray(input)) return { raw: input, root: null, container: 'array' };
  if (!isObj(input)) return null;
  if (isObj(input.inquiry)) {
    const q = input.inquiry;
    if (Array.isArray(q.events)) return { raw: q.events, root: q, container: 'inquiry.events' };
    if (Array.isArray(q.steps)) return { raw: q.steps, root: q, container: 'inquiry.steps' };
    if (Array.isArray(q.transcript)) return { raw: q.transcript, root: q, container: 'inquiry.transcript' };
  }
  if (Array.isArray(input.events)) return { raw: input.events, root: input, container: 'events' };
  if (Array.isArray(input.transcript)) return { raw: input.transcript, root: input, container: 'transcript' };
  if (Array.isArray(input.steps)) return { raw: input.steps, root: input, container: 'steps' };
  if (Array.isArray(input.log)) return { raw: input.log, root: input, container: 'log' };
  return null;
}
function eventQuestionId(raw) {
  if (isStr(raw.questionId)) return raw.questionId.trim();
  if (isStr(raw.question)) return raw.question.trim();
  if (isObj(raw.question) && isStr(raw.question.id)) return raw.question.id.trim();
  if (isStr(raw.taskId)) return raw.taskId.trim();
  return null;
}
function eventTime(raw, keys) {
  for (const k of keys) {
    const v = raw[k];
    if (isFiniteNum(v) && v >= 0) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) return Number(v);
  }
  return null;
}
function rawKindOf(raw) {
  const k = raw.kind !== undefined ? raw.kind : raw.type;
  if (k == null) {
    const hasAnswer = raw.answer !== undefined || raw.outcome !== undefined || raw.response !== undefined;
    const hasQ = eventQuestionId(raw) != null;
    if (hasQ && hasAnswer) return 'step';
    if (hasQ) return 'ask';
    if (raw.stop === true || raw.end === true) return 'stop';
    return null;
  }
  const s = String(k).trim().toLowerCase();
  if (['ask', 'question', 'prompt', 'pose'].includes(s)) return 'ask';
  if (['answer', 'response', 'reply', 'outcome'].includes(s)) return 'answer';
  if (['skip', 'skipped'].includes(s)) return 'skip';
  if (['stop', 'end', 'finish', 'done'].includes(s)) return 'stop';
  if (s === 'step' || s === 'turn') return 'step';
  return null;
}

function encodeOneEvent(raw, meta, outEvents, lastAskRef, state) {
  // meta: { questions, states, outcomes, floor, invalid, pushInvalid }
  const kind = rawKindOf(raw);
  if (!kind) { meta.pushInvalid(meta.rawIndex, 'invalid-event'); return; }
  if (kind === 'step') {
    const qid = eventQuestionId(raw);
    if (!qid) { meta.pushInvalid(meta.rawIndex, 'missing-question'); return; }
    const tStart = eventTime(raw, ['tStart', 'startSec', 't', 'tEnd']);
    const tEnd = eventTime(raw, ['tEnd', 'endSec', 't', 'tStart']);
    encodeAsk({ questionId: qid, t: tStart, eigBefore: raw.eigBefore, selectedEig: raw.selectedEig, entropyBefore: raw.entropyBefore, step: raw.step }, meta, outEvents, lastAskRef, state);
    const ans = raw.answer !== undefined ? raw.answer : raw.outcome !== undefined ? raw.outcome : raw.response;
    encodeAnswer({ questionId: qid, t: tEnd, answer: ans, posteriorAfter: raw.posteriorAfter, infoGain: raw.infoGain, entropyAfter: raw.entropyAfter, step: raw.step, eigBefore: raw.eigBefore }, meta, outEvents, lastAskRef, state);
    return;
  }
  if (kind === 'ask') encodeAsk(raw, meta, outEvents, lastAskRef, state);
  else if (kind === 'answer') encodeAnswer(raw, meta, outEvents, lastAskRef, state);
  else if (kind === 'skip') {
    const qid = eventQuestionId(raw) || (lastAskRef.current ? lastAskRef.current.questionId : null);
    const qRes = qid ? resolveQuestion(qid, { questions: meta.questions }) : { ok: false, reason: 'missing-question' };
    const q = qRes.ok ? qRes.question : null;
    const t = eventTime(raw, ['t', 'tEnd', 'timestamp']);
    outEvents.push({
      seq: outEvents.length + 1, kind: 'skip', t: t == null ? null : round6(t), questionId: qid,
      questionKind: q && isStr(q.kind) ? q.kind : null, leadingness: q && isFiniteNum(q.leadingness) ? round6(clamp(q.leadingness, 0, 1)) : null,
      ...(isFiniteNum(raw.step) ? { step: Math.trunc(raw.step) } : {}),
    });
    state.kindCounts.skip += 1;
    lastAskRef.current = null;
  } else if (kind === 'stop') {
    const t = eventTime(raw, ['t', 'timestamp']);
    outEvents.push({ seq: outEvents.length + 1, kind: 'stop', t: t == null ? null : round6(t), ...(isStr(raw.reason) ? { reason: raw.reason } : {}) });
    state.kindCounts.stop += 1;
  }
}
function encodeAsk(raw, meta, outEvents, lastAskRef, state) {
  const qid = eventQuestionId(raw);
  if (!qid) { meta.pushInvalid(meta.rawIndex, 'missing-question'); return; }
  const qRes = resolveQuestion(qid, { questions: meta.questions });
  const q = qRes.ok ? qRes.question : null;
  if (!q) { meta.pushInvalid(meta.rawIndex, qRes.reason || 'unknown-question', qid); return; }
  if (!outEvents.some((e) => e.kind === 'ask' && e.questionId === qid) && !state.questionsSeen.includes(qid)) state.questionsSeen.push(qid);
  state.questionCounts[qid] = (state.questionCounts[qid] || 0) + 1;
  const t = eventTime(raw, ['t', 'timestamp']);
  const ev = {
    seq: outEvents.length + 1, kind: 'ask', t: t == null ? null : round6(t), questionId: qid,
    questionKind: isStr(q.kind) ? q.kind : 'custom', leadingness: isFiniteNum(q.leadingness) ? round6(clamp(q.leadingness, 0, 1)) : 0,
    ...(isFiniteNum(raw.step) ? { step: Math.trunc(raw.step) } : {}),
  };
  const eigBefore = raw.eigBefore !== undefined ? raw.eigBefore : raw.selectedEig !== undefined ? raw.selectedEig : raw.eig;
  if (isFiniteNum(eigBefore)) ev.eigBefore = round6(eigBefore);
  if (isFiniteNum(raw.entropyBefore)) ev.entropyBefore = round6(raw.entropyBefore);
  outEvents.push(ev);
  state.kindCounts.ask += 1;
  lastAskRef.current = ev;
}
function encodeAnswer(raw, meta, outEvents, lastAskRef, state) {
  const qid = eventQuestionId(raw) || (lastAskRef.current ? lastAskRef.current.questionId : null);
  if (!qid) { meta.pushInvalid(meta.rawIndex, 'missing-question'); return; }
  const qRes = resolveQuestion(qid, { questions: meta.questions });
  if (!qRes.ok) { meta.pushInvalid(meta.rawIndex, qRes.reason || 'unknown-question', qid); return; }
  const q = qRes.question;
  const outcomes = questionOutcomes(q, meta.outcomes);
  const rawAns = raw.answer !== undefined ? raw.answer : (raw.outcome !== undefined ? raw.outcome : raw.response);
  let oi = -1;
  if (isFiniteNum(rawAns)) { const t = Math.trunc(rawAns); if (t === rawAns && t >= 0 && t < outcomes.length) oi = t; }
  else if (typeof rawAns === 'string') { const a = rawAns.trim(); const idx = outcomes.indexOf(a); if (idx >= 0) oi = idx; else if (/^\d+$/.test(a) && Number(a) >= 0 && Number(a) < outcomes.length) oi = Number(a); }
  if (oi < 0) { meta.pushInvalid(meta.rawIndex, 'invalid-answer', qid); return; }
  if (!state.questionsSeen.includes(qid)) state.questionsSeen.push(qid);
  const t = eventTime(raw, ['t', 'tEnd', 'timestamp']);
  const ev = {
    seq: outEvents.length + 1, kind: 'answer', t: t == null ? null : round6(t), questionId: qid,
    questionKind: isStr(q.kind) ? q.kind : 'custom', leadingness: isFiniteNum(q.leadingness) ? round6(clamp(q.leadingness, 0, 1)) : 0,
    answer: outcomes[oi], answerIndex: oi,
    ...(isFiniteNum(raw.step) ? { step: Math.trunc(raw.step) } : {}),
  };
  if (isFiniteNum(raw.eigBefore)) ev.eigBefore = round6(raw.eigBefore);
  if (isFiniteNum(raw.infoGain)) ev.infoGain = round6(raw.infoGain);
  if (isFiniteNum(raw.entropyBefore)) ev.entropyBefore = round6(raw.entropyBefore);
  if (isFiniteNum(raw.entropyAfter)) ev.entropyAfter = round6(raw.entropyAfter);
  if (raw.posteriorAfter !== undefined && (Array.isArray(raw.posteriorAfter) || isObj(raw.posteriorAfter))) ev.posteriorAfter = raw.posteriorAfter;
  outEvents.push(ev);
  state.kindCounts.answer += 1;
  state.answerCounts[outcomes[oi]] = (state.answerCounts[outcomes[oi]] || 0) + 1;
  lastAskRef.current = null;
}

/**
 * encodeInquiryEvents(input, opts) — 探询记录事件编码（`microx-inquiry-event-log`）。
 * input：原始事件/步骤数组，或 {events|steps|transcript|log}，或 {inquiry:{events|steps|transcript}}，或
 *        encodeGuidedProbeSession/episode/replay 的导出；步骤对象（含 questionId/answer）自动展开为 ask+answer 两事件。
 * opts：questions、states、outcomes、maxEvents(默认 200)、mismatchTolerance 无关。
 * 输出：规范化 events（seq/kind/t/questionId/questionKind/leadingness/answer/answerIndex/可选记录值）、
 *       counts(ask/answer/skip/stop)、questionCounts、answerCounts、questionsSeen、invalidEvents/invalidCount、
 *       tStart/tEnd/durationSec、truncated、warnings（time-out-of-order/events-truncated/events-dropped-after-stop 等）；
 *       退化：invalid-input/empty-input/no-valid-events。不修改入参；输出可 JSON 往返。
 */
export function encodeInquiryEvents(input, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-event-log', available: false, ...ENVELOPE };
  const src = extractRawEventSource(input);
  if (!src) return { ...base, reason: 'invalid-input' };
  if (src.raw.length === 0) return { ...base, reason: 'empty-input' };
  const root = isObj(src.root) ? src.root : null;
  const questions = Array.isArray(o.questions) ? o.questions : (root && Array.isArray(root.questions) ? root.questions : INQUIRY_QUESTIONS);
  const states = resolveStates(o.states, root ? root.states : undefined);
  const outcomes = resolveOutcomes(o.outcomes, root ? root.outcomes : undefined);
  const maxEvents = intOpt(o.maxEvents, INQUIRY_DEFAULTS.maxEvents, 1, 100000);
  const floor = numOpt(o.likelihoodFloor, INQUIRY_DEFAULTS.likelihoodFloor, 0, 0.5);
  const invalid = [];
  let invalidTotal = 0;
  const meta = {
    rawIndex: 0, questions, states, outcomes, floor,
    pushInvalid(rawIndex, reason, questionId) {
      invalidTotal += 1;
      if (invalid.length < 100) invalid.push({ rawIndex, reason, ...(questionId ? { questionId } : {}) });
    },
  };
  const outEvents = [];
  const lastAskRef = { current: null };
  const state = { kindCounts: { ask: 0, answer: 0, skip: 0, stop: 0 }, questionCounts: {}, answerCounts: {}, questionsSeen: [] };
  let truncated = 0;
  let afterStop = 0;
  let stopped = false;
  for (let i = 0; i < src.raw.length; i++) {
    const raw = src.raw[i];
    if (!isObj(raw)) { meta.rawIndex = i; meta.pushInvalid(i, 'invalid-event'); continue; }
    meta.rawIndex = i;
    const before = outEvents.length;
    const kind = rawKindOf(raw);
    if (stopped && kind !== 'stop') { afterStop += 1; continue; }
    encodeOneEvent(raw, meta, outEvents, lastAskRef, state);
    if (outEvents.length > before) {
      const added = outEvents.length - before;
      if (outEvents.length > maxEvents) {
        const drop = outEvents.length - maxEvents;
        outEvents.length = maxEvents;
        truncated += drop;
        state.kindCounts.ask -= outEvents.slice(before, before + added - drop).filter((e) => e.kind === 'ask').length;
        // 简化：截断后按最终事件重建计数
      }
      if (outEvents.some((e) => e.kind === 'stop') && kind === 'stop') stopped = true;
    }
  }
  // 截断后按最终事件重新计数，避免部分加入导致不一致
  const counts = { ask: 0, answer: 0, skip: 0, stop: 0 };
  const questionCounts = {};
  const answerCounts = {};
  const questionsSeen = [];
  for (const e of outEvents) {
    counts[e.kind] = (counts[e.kind] || 0) + 1;
    if (e.questionId) {
      if (!questionsSeen.includes(e.questionId)) questionsSeen.push(e.questionId);
      questionCounts[e.questionId] = (questionCounts[e.questionId] || 0) + 1;
    }
    if (e.kind === 'answer') answerCounts[e.answer] = (answerCounts[e.answer] || 0) + 1;
  }
  if (outEvents.length === 0) {
    return { ...base, reason: 'no-valid-events', states, outcomes, invalidEvents: invalid, invalidCount: invalidTotal, truncated, warnings: invalidTotal ? ['invalid-events-dropped'] : [] };
  }
  const warnings = [];
  if (invalidTotal > 0) pushWarn(warnings, 'invalid-events-dropped');
  if (truncated > 0) pushWarn(warnings, 'events-truncated');
  if (afterStop > 0) pushWarn(warnings, 'events-dropped-after-stop');
  let tStart = null;
  let tEnd = null;
  let lastT = null;
  let outOfOrder = false;
  for (const e of outEvents) {
    if (e.t == null) continue;
    if (tStart == null || e.t < tStart) tStart = e.t;
    if (tEnd == null || e.t > tEnd) tEnd = e.t;
    if (lastT != null && e.t < lastT) outOfOrder = true;
    lastT = e.t;
  }
  if (outOfOrder) pushWarn(warnings, 'time-out-of-order');
  const out = {
    ...base, available: true, reason: null, sourceContainer: src.container, states, outcomes, events: outEvents,
    eventCount: outEvents.length, counts, questionCounts, answerCounts, questionsSeen,
    invalidEvents: invalid, invalidCount: invalidTotal, truncated, droppedAfterStop: afterStop,
    tStart: tStart == null ? null : round6(tStart), tEnd: tEnd == null ? null : round6(tEnd),
    durationSec: tStart == null || tEnd == null ? null : round6(Math.max(0, tEnd - tStart)),
    warnings, maxEvents,
  };
  if (root) {
    if (root.questions !== undefined) out.questions = root.questions;
    if (root.prior !== undefined) out.prior = root.prior;
    if (root.truth !== undefined) out.truth = root.truth;
    if (root.state !== undefined && root.state !== null && out.truth === undefined) out.truth = root.state;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 离线复算重放
// ---------------------------------------------------------------------------
function normalizeRecordedPosterior(rec, states) {
  if (rec == null) return null;
  const v = normalizeVectorInput(rec, states);
  return v;
}

/**
 * replayInquirySession(input, opts) — 从先验离线重放探询事件（`microx-inquiry-replay`）。
 * input：事件数组/步骤数组/{events}/{steps}/{transcript}/{inquiry:{events|steps}}、encodeInquiryEvents 输出、
 *        encodeGuidedProbeSession 输出或 runInquiryEpisode 结果；opts：prior、states、outcomes、questions、
 *        biasControl('none' 默认)、assumedBias、acquiescence、likelihoodFloor、mismatchTolerance(默认 1e-4)、truth。
 * 对每个 answer 事件：用≥EIG 记录（ask.eigBefore 或 answer.eigBefore）与重算 EIG 比对；用记录 posteriorAfter/infoGain
 * 与重算值比对（容差外计入 mismatches，replayOk=false）；ask/skip/stop 正确配对；未知问题/非法应答逐步跳过并计数。
 * 输出 prior/finalPosterior/finalMap/finalEntropy/priorEntropy/entropyReduction/steps[]/meanSelectedEig/totalInfoGain/
 *     meanInfoGain/stepCount/skippedSteps/skipped[]/replayOk/mismatches[]/mapCorrect(若给出 truth)/warnings；
 * 退化：invalid-input/empty-input/no-valid-events/invalid-prior/no-valid-steps。
 */
export function replayInquirySession(input, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-replay', available: false, ...ENVELOPE };
  let encoded;
  if (isObj(input) && input.schema === 'microx-inquiry-event-log' && Array.isArray(input.events)) encoded = input;
  else encoded = encodeInquiryEvents(input, o);
  if (!encoded.available) return { ...base, reason: encoded.reason, invalidCount: encoded.invalidCount || 0, states: encoded.states || null };
  const root = isObj(input) ? input : {};
  const states = resolveStates(o.states, root.states, encoded.states);
  const K = states.length;
  const questions = Array.isArray(o.questions) ? o.questions : (Array.isArray(root.questions) ? root.questions : (Array.isArray(encoded.questions) ? encoded.questions : INQUIRY_QUESTIONS));
  const prior = normalizeVectorInput(o.prior !== undefined ? o.prior : (root.prior !== undefined ? root.prior : (encoded.prior !== undefined ? encoded.prior : INQUIRY_DEFAULTS.prior)), states);
  if (!prior) return { ...base, reason: 'invalid-prior', states };
  const biasControl = o.biasControl === 'filter' || o.biasControl === 'debias' ? o.biasControl : 'none';
  const assumedBias = numOpt(o.assumedBias, INQUIRY_DEFAULTS.assumedBias, 0, 1);
  const floor = numOpt(o.likelihoodFloor, INQUIRY_DEFAULTS.likelihoodFloor, 0, 0.5);
  const tol = numOpt(o.mismatchTolerance, INQUIRY_DEFAULTS.mismatchTolerance, 1e-12, 1);
  const acq = o.acquiescence;
  const common = { states, questions, biasControl, assumedBias, likelihoodFloor: floor, acquiescence: acq, outcomes: o.outcomes, leadingThreshold: o.leadingThreshold };
  let p = prior.slice();
  let pendingAsk = null;
  const steps = [];
  const skipped = [];
  const mismatches = [];
  const warnings = encoded.warnings ? encoded.warnings.slice() : [];
  const mismatchTol = tol;
  const pushMismatch = (seq, field, recorded, recomputed) => { if (mismatches.length < 200) mismatches.push({ seq, questionId: pendingAsk && pendingAsk.questionId ? pendingAsk.questionId : null, field, recorded, recomputed: round6(recomputed) }); };
  const closeEnough = (a, b) => isFiniteNum(a) && Math.abs(a - b) <= mismatchTol + 1e-12;
  let stopped = false;
  for (const ev of encoded.events) {
    if (ev.kind === 'ask') { pendingAsk = ev; continue; }
    if (ev.kind === 'stop') { stopped = true; break; }
    if (ev.kind === 'skip') { skipped.push({ seq: ev.seq, questionId: ev.questionId || null, reason: 'skipped' }); pendingAsk = null; continue; }
    if (ev.kind !== 'answer') continue;
    const qid = ev.questionId || (pendingAsk && pendingAsk.questionId) || null;
    const rq = qid ? resolveQuestion(qid, { questions }) : { ok: false, reason: 'missing-question' };
    if (!rq.ok) { skipped.push({ seq: ev.seq, questionId: qid, reason: rq.reason || 'unknown-question' }); pendingAsk = null; continue; }
    const eigRes = computeQuestionEig(p, rq.question, common);
    const upd = applyAnswerRaw(p, rq.question, ev.answer, { ...common, posteriorRaw: p });
    if (!eigRes.available || !upd.available) { skipped.push({ seq: ev.seq, questionId: qid, reason: upd.reason || eigRes.reason || 'update-failed' }); pendingAsk = null; continue; }
    const recEig = pendingAsk && pendingAsk.eigBefore !== undefined ? pendingAsk.eigBefore : ev.eigBefore;
    if (isFiniteNum(recEig) && !closeEnough(recEig, eigRes.eig)) pushMismatch(ev.seq, 'eigBefore', round6(recEig), eigRes.eig);
    const recGain = ev.infoGain;
    if (isFiniteNum(recGain) && !closeEnough(recGain, upd.infoGain)) pushMismatch(ev.seq, 'infoGain', round6(recGain), upd.infoGain);
    if (ev.posteriorAfter !== undefined) {
      const recP = normalizeRecordedPosterior(ev.posteriorAfter, states);
      if (recP) {
        for (let i = 0; i < K; i++) if (!closeEnough(recP[i], upd.posteriorRaw[i])) pushMismatch(ev.seq, `posteriorAfter.${states[i]}`, round6(recP[i]), upd.posteriorRaw[i]);
      }
    }
    const posteriorBefore = p.map(round6);
    steps.push({
      step: steps.length + 1, seqAsk: pendingAsk ? pendingAsk.seq : null, seqAnswer: ev.seq, questionId: qid,
      questionKind: rq.question.kind || 'custom', leadingness: eigRes.leadingness, answer: upd.answer, outcomeIndex: upd.outcomeIndex,
      tAsk: pendingAsk ? pendingAsk.t : null, tAnswer: ev.t, eigBefore: eigRes.eig, entropyBefore: eigRes.entropyBefore,
      entropyAfter: upd.entropyAfter, infoGain: upd.infoGain, predictedProbability: upd.predictedProbability,
      biasApplied: eigRes.biasApplied || upd.biasApplied, posteriorBefore, posteriorAfter: upd.posterior,
    });
    p = upd.posteriorRaw;
    pendingAsk = null;
  }
  if (steps.length === 0) {
    return { ...base, reason: 'no-valid-steps', states, prior: prior.map(round6), priorEntropy: round6(entropyBitsOf(prior)), steps: [], skippedSteps: skipped.length, skipped, mismatches, replayOk: mismatches.length === 0, invalidCount: encoded.invalidCount || 0, stopped, warnings };
  }
  const priorEntropy = entropyBitsOf(prior);
  const finalEntropy = entropyBitsOf(p);
  const mapIndex = argmaxIndex(p);
  const sumEig = steps.reduce((a, s) => a + s.eigBefore, 0);
  const sumGain = steps.reduce((a, s) => a + s.infoGain, 0);
  if (skipped.length) pushWarn(warnings, 'steps-skipped');
  if (mismatches.length) pushWarn(warnings, 'replay-mismatch');
  if (stopped) pushWarn(warnings, 'session-stopped');
  let truthIndex = null;
  const truthRaw = o.truth !== undefined ? o.truth : (root.truth !== undefined ? root.truth : (encoded.truth !== undefined ? encoded.truth : null));
  if (truthRaw !== null && truthRaw !== undefined) {
    if (isFiniteNum(truthRaw) && Math.trunc(truthRaw) === truthRaw && truthRaw >= 0 && truthRaw < K) truthIndex = Math.trunc(truthRaw);
    else if (typeof truthRaw === 'string' && states.indexOf(truthRaw.trim()) >= 0) truthIndex = states.indexOf(truthRaw.trim());
  }
  return {
    ...base, available: true, reason: null, states, prior: prior.map(round6), priorEntropy: round6(priorEntropy),
    finalPosterior: p.map(round6), finalPosteriorByState: Object.fromEntries(states.map((s, i) => [s, round6(p[i])])),
    finalMap: states[mapIndex], mapIndex, finalEntropy: round6(finalEntropy), entropyReduction: round6(Math.max(0, priorEntropy - finalEntropy)),
    steps, stepCount: steps.length, skippedSteps: skipped.length, skipped, invalidCount: encoded.invalidCount || 0,
    meanSelectedEig: round6(sumEig / steps.length), totalInfoGain: round6(sumGain), meanInfoGain: round6(sumGain / steps.length),
    replayOk: mismatches.length === 0, mismatches, stopped,
    truthIndex, truth: truthIndex == null ? null : states[truthIndex], mapCorrect: truthIndex == null ? null : mapIndex === truthIndex,
    biasControl, assumedBias, warnings,
  };
}

// ---------------------------------------------------------------------------
// 单段合成对话模拟
// ---------------------------------------------------------------------------
function answerFromDistribution(rngSt, probs) {
  const u = rngNextState(rngSt);
  let acc = 0;
  for (let j = 0; j < probs.length; j++) { acc += probs[j]; if (u < acc) return j; }
  return probs.length - 1;
}

/**
 * runInquiryEpisode(truthState, strategy, opts) — 单段合成应答对话（`microx-inquiry-episode`）。
 * truthState: 状态标签或索引；opts: steps(默认 5)、prior、states、questions、outcomes、seed(默认 42)、
 *   strategy 透传 selectInquiryQuestion；biasStrength(真实应答者易受引导强度 λ∈[0,0.95]，0=无偏对照，默认 0.6)、
 *   biasControl(分析师所用控制 'none'|'filter'|'debias'，默认 'none')、assumedBias(默认 0.3)、leadingThreshold、
 *   exploration、maxRepeats、fixedOrder、acquiescence、likelihoodFloor。
 * 应答生成：真实状态行名义似然 L_nom(·|s)，shift=λ·leadingness（≤0.9），p=(1−shift)·L_nom+shift·默许分布；
 * 分析师按 biasControl 更新后验（debias 使用修正通道）。返回 finalPosterior/finalMap/correct/finalEntropy/
 * totalInfoGain/transcript[]（逐步 questionId/answer/infoGain/eigBefore/posteriorAfter…）/askedIds/bandit/rngState；
 * 退化：invalid-truth/invalid-prior/no-questions/no-available-question（中途无法继续时 available:false 或提前终止并告警）。
 */
export function runInquiryEpisode(truthState, strategy = 'eig', opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-episode', available: false, ...ENVELOPE };
  const states = resolveStates(o.states);
  const K = states.length;
  let truthIndex = null;
  if (isFiniteNum(truthState)) { const t = Math.trunc(truthState); if (t === truthState && t >= 0 && t < K) truthIndex = t; }
  else if (typeof truthState === 'string' && states.indexOf(truthState.trim()) >= 0) truthIndex = states.indexOf(truthState.trim());
  if (truthIndex == null) return { ...base, reason: 'invalid-truth', states };
  const prior = normalizeVectorInput(o.prior !== undefined ? o.prior : INQUIRY_DEFAULTS.prior, states);
  if (!prior) return { ...base, reason: 'invalid-prior', states };
  const questions = Array.isArray(o.questions) && o.questions.length ? o.questions : INQUIRY_QUESTIONS;
  const steps = intOpt(o.steps, INQUIRY_DEFAULTS.steps, 1, INQUIRY_DEFAULTS.maxSteps);
  const seed = intOpt(o.seed, 42, -2147483648, 2147483647);
  const biasStrength = numOpt(o.biasStrength, INQUIRY_DEFAULTS.biasStrength, 0, 0.95);
  const biasControl = o.biasControl === 'filter' || o.biasControl === 'debias' ? o.biasControl : 'none';
  const assumedBias = numOpt(o.assumedBias, INQUIRY_DEFAULTS.assumedBias, 0, 1);
  const leadingThreshold = numOpt(o.leadingThreshold, INQUIRY_DEFAULTS.leadingThreshold, 0, 1);
  const floor = numOpt(o.likelihoodFloor, INQUIRY_DEFAULTS.likelihoodFloor, 0, 0.5);
  const exploration = numOpt(o.exploration, INQUIRY_DEFAULTS.exploration, 0, 10);
  const maxRepeats = o.maxRepeats !== undefined ? intOpt(o.maxRepeats, 1, 1, 10) : undefined;
  const rngSt = { s: (seed + truthIndex * 7919 + 17) | 0 };
  let p = prior.slice();
  let bandit = { counts: {}, rewardSums: {}, total: 0, history: [] };
  const askedIds = [];
  const transcript = [];
  const warnings = [];
  let breakReason = null;
  for (let step = 1; step <= steps; step++) {
    const sel = selectInquiryQuestion(p, { askedIds, bandit, rngState: rngSt.s, fixedOrder: o.fixedOrder, states }, {
      strategy, questions, states, biasControl, assumedBias, leadingThreshold, exploration, maxRepeats, likelihoodFloor: floor, acquiescence: o.acquiescence, outcomes: o.outcomes, seed,
    });
    if (!sel.available) { breakReason = sel.reason; break; }
    rngSt.s = sel.rngState;
    const q = sel.question;
    const nominal = getInquiryLikelihood(q, { states, biasControl: 'none', likelihoodFloor: floor, acquiescence: o.acquiescence, outcomes: o.outcomes });
    if (!nominal.available) { breakReason = nominal.reason; break; }
    const Lq = nominal.leadingness;
    const shift = clamp(biasStrength * Lq, 0, 0.9);
    const acq = normalizeAcquiescence(o.acquiescence, nominal.outcomes.length);
    const probs = nominal.likelihoods[truthIndex].map((v, j) => (1 - shift) * v + shift * acq[j]);
    const ps = probs.reduce((a, b) => a + b, 0);
    const pAns = ps > 0 ? probs.map((v) => v / ps) : acq;
    const ansIdx = answerFromDistribution(rngSt, pAns);
    const upd = applyAnswerRaw(p, q, ansIdx, { states, biasControl, assumedBias, likelihoodFloor: floor, acquiescence: o.acquiescence, outcomes: o.outcomes, posteriorRaw: p });
    if (!upd.available) { breakReason = upd.reason; break; }
    const rec = recordBanditReward(bandit, q.id, upd.infoGain);
    if (rec.available) bandit = rec.bandit;
    transcript.push({
      step, t: step, questionId: q.id, questionKind: q.kind || 'custom', leadingness: nominal.leadingness,
      answer: upd.answer, answerIndex: upd.outcomeIndex, eigBefore: sel.eig, entropyBefore: upd.entropyBefore, entropyAfter: upd.entropyAfter,
      infoGain: upd.infoGain, predictedProbability: upd.predictedProbability, posteriorAfter: upd.posterior,
    });
    p = upd.posteriorRaw;
    askedIds.push(q.id);
  }
  if (transcript.length === 0) return { ...base, reason: breakReason || 'no-steps', states, truth: states[truthIndex], truthIndex, strategy };
  if (breakReason) pushWarn(warnings, `stopped-early:${breakReason}`);
  const finalEntropy = entropyBitsOf(p);
  const mapIndex = argmaxIndex(p);
  const totalInfoGain = transcript.reduce((a, s) => a + s.infoGain, 0);
  return {
    ...base, available: true, reason: null, states, truth: states[truthIndex], truthIndex, strategy, biasControl, biasStrength: round6(biasStrength), assumedBias: round6(assumedBias),
    prior: prior.map(round6), requestedSteps: steps, stepsUsed: transcript.length, finalPosterior: p.map(round6),
    finalPosteriorByState: Object.fromEntries(states.map((s, i) => [s, round6(p[i])])), finalMap: states[mapIndex], mapIndex,
    correct: mapIndex === truthIndex, finalEntropy: round6(finalEntropy), priorEntropy: round6(entropyBitsOf(prior)),
    entropyReduction: round6(Math.max(0, entropyBitsOf(prior) - finalEntropy)), totalInfoGain: round6(totalInfoGain), meanInfoGain: round6(totalInfoGain / transcript.length),
    transcript, askedIds, bandit, rngState: rngSt.s, warnings,
  };
}

function eceOfPairs(confs, corrects, bins) {
  const n = confs.length;
  if (n === 0) return { ece: 0, meanConfidence: 0, accuracy: 0 };
  const cnt = new Array(bins).fill(0);
  const confSum = new Array(bins).fill(0);
  const accSum = new Array(bins).fill(0);
  for (let i = 0; i < n; i++) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(confs[i] * bins)));
    cnt[idx] += 1; confSum[idx] += confs[i]; accSum[idx] += corrects[i] ? 1 : 0;
  }
  let ece = 0;
  for (let b = 0; b < bins; b++) if (cnt[b] > 0) ece += (cnt[b] / n) * Math.abs(accSum[b] / cnt[b] - confSum[b] / cnt[b]);
  return { ece, meanConfidence: confs.reduce((a, b) => a + b, 0) / n, accuracy: corrects.filter(Boolean).length / n };
}

/**
 * simulateInquiryDialogue(opts) — 合成对话对照实验（`microx-inquiry-simulation`，syntheticOnly/noAccuracyClaim）。
 * opts: subjects(默认 300)、steps(默认 5)、seed(默认 20261224)、states、questions、prior、biasStrength(默认 0.6)、
 *       assumedBias(默认 = biasStrength，即 debias 假设偏差强度已知的 oracle 设定；可显式给不同值)、
 *       biasControls(默认 ['none','filter','debias'])、strategies(默认 ['eig','bandit','random','fixed'])、
 *       exploration、maxRepeats、leadingThreshold、eceBins、logLossClip 等。
 * 对每个合成受试者：真实状态 ~ 先验（确定性子序列）；分别在
 *   unbiased（无偏应答者 biasStrength=0，biasControl='none'）与 biased（biasStrength>0，分别用各 biasControl）
 * 下运行各策略 episodes；汇总 accuracy、Brier、Brier skill、logLoss、平均最终熵、平均累计信息增益、ECE、calibrationGap。
 * 输出 unbiased{strategy: metrics}、biased{biasControl:{strategy: metrics}}、deltas{...eigVsRandomUnbiased,
 * eigVsFixedUnbiased, banditVsRandomUnbiased, banditVsFixedUnbiased, biasEffect, controlGain} 与 warnings。
 * 退化：invalid-strategies/invalid-prior/no-questions/invalid-bias-controls。
 */
export function simulateInquiryDialogue(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-simulation', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  const states = resolveStates(o.states);
  const K = states.length;
  const prior = normalizeVectorInput(o.prior !== undefined ? o.prior : INQUIRY_DEFAULTS.prior, states);
  if (!prior) return { ...base, reason: 'invalid-prior', states };
  const questions = Array.isArray(o.questions) && o.questions.length ? o.questions : INQUIRY_QUESTIONS;
  const allowedStrategies = ['eig', 'bandit', 'random', 'fixed'];
  const strategies = Array.isArray(o.strategies) ? o.strategies : [...allowedStrategies];
  if (!strategies.length || !strategies.every((s) => allowedStrategies.includes(s))) return { ...base, reason: 'invalid-strategies', states };
  const uniqStrategies = [...new Set(strategies)];
  const allowedControls = ['none', 'filter', 'debias'];
  const biasControls = Array.isArray(o.biasControls) ? o.biasControls : [...allowedControls];
  if (!biasControls.length || !biasControls.every((c) => allowedControls.includes(c))) return { ...base, reason: 'invalid-bias-controls', states };
  const uniqControls = [...new Set(biasControls)];
  const subjects = intOpt(o.subjects, INQUIRY_DEFAULTS.subjects, 1, 5000);
  const steps = intOpt(o.steps, INQUIRY_DEFAULTS.steps, 1, INQUIRY_DEFAULTS.maxSteps);
  const seed = intOpt(o.seed, INQUIRY_DEFAULTS.seed, -2147483648, 2147483647);
  const biasStrength = numOpt(o.biasStrength, INQUIRY_DEFAULTS.biasStrength, 0, 0.95);
  const assumedBias = numOpt(o.assumedBias, biasStrength, 0, 1);
  const eceBins = intOpt(o.eceBins, INQUIRY_DEFAULTS.eceBins, 2, 50);
  const clip = numOpt(o.logLossClip, INQUIRY_DEFAULTS.logLossClip, 1e-15, 1e-3);
  const leadingThreshold = numOpt(o.leadingThreshold, INQUIRY_DEFAULTS.leadingThreshold, 0, 1);
  // 合成受试者真实状态序列（确定性）
  const truthRng = mulberry32((seed + 101) | 0);
  const truths = [];
  for (let s = 0; s < subjects; s++) {
    const u = truthRng();
    let acc = 0;
    let idx = K - 1;
    for (let c = 0; c < K; c++) { acc += prior[c]; if (u < acc) { idx = c; break; } }
    truths.push(idx);
  }
  const brierBaseline = 1 - 1 / K;
  const condIndex = { value: 0 };
  const evalCondition = (strategy, control, strength, sIdx, cIdx) => {
    let n = 0;
    let skipped = 0;
    let accCount = 0;
    let brierSum = 0;
    let logLossSum = 0;
    let entSum = 0;
    let gainSum = 0;
    let stepsSum = 0;
    const confs = [];
    const corrects = [];
    for (let s = 0; s < subjects; s++) {
      const truthIdx = truths[s];
      const epSeed = (seed + s * 1009 + sIdx * 131 + cIdx * 29 + strength * 13) | 0;
      const ep = runInquiryEpisode(truthIdx, strategy, {
        steps, seed: epSeed, states, questions, prior, biasStrength: strength, biasControl: control, assumedBias,
        leadingThreshold, exploration: o.exploration, maxRepeats: o.maxRepeats, fixedOrder: o.fixedOrder, acquiescence: o.acquiescence,
        likelihoodFloor: o.likelihoodFloor, outcomes: o.outcomes,
      });
      condIndex.value += 1;
      if (!ep.available) { skipped += 1; continue; }
      n += 1;
      if (ep.correct) accCount += 1;
      const p = ep.finalPosterior;
      let b = 0;
      for (let k = 0; k < K; k++) { const d = p[k] - (k === truthIdx ? 1 : 0); b += d * d; }
      brierSum += b;
      logLossSum += -Math.log(Math.max(p[truthIdx], clip));
      entSum += ep.finalEntropy;
      gainSum += ep.totalInfoGain;
      stepsSum += ep.stepsUsed;
      const mapI = argmaxIndex(p);
      confs.push(p[mapI]);
      corrects.push(mapI === truthIdx);
    }
    if (n === 0) return { n: 0, skipped, accuracy: 0, brier: 1, brierSkill: 0, logLoss: 0, meanFinalEntropy: Math.log2(K), meanTotalInfoGain: 0, ece: 0, calibrationGap: 0, meanSteps: 0 };
    const accuracy = accCount / n;
    const brier = brierSum / n;
    const cal = eceOfPairs(confs, corrects, eceBins);
    return {
      n, skipped, accuracy: round6(accuracy), brier: round6(brier), brierSkill: round6(1 - brier / brierBaseline),
      logLoss: round6(logLossSum / n), meanFinalEntropy: round6(entSum / n), meanTotalInfoGain: round6(gainSum / n),
      ece: round6(cal.ece), meanConfidence: round6(cal.meanConfidence), calibrationGap: round6(cal.meanConfidence - accuracy),
      meanSteps: round6(stepsSum / n),
    };
  };
  const unbiased = {};
  uniqStrategies.forEach((st, i) => { unbiased[st] = evalCondition(st, 'none', 0, i, 0); });
  const biased = {};
  uniqControls.forEach((ctrl, cIdx) => {
    biased[ctrl] = {};
    uniqStrategies.forEach((st, sIdx) => { biased[ctrl][st] = evalCondition(st, ctrl, biasStrength, sIdx, cIdx); });
  });
  const diff = (a, b, key) => round6((a && isFiniteNum(a[key]) ? a[key] : 0) - (b && isFiniteNum(b[key]) ? b[key] : 0));
  // 增益口径：正 = 第一个参数优于第二个（accuracy=a−b；brier/logLoss/meanFinalEntropy/ece=b−a，越低越好）
  const gainOf = (a, b) => ({ accuracy: diff(a, b, 'accuracy'), brier: diff(b, a, 'brier'), logLoss: diff(b, a, 'logLoss'), meanFinalEntropy: diff(b, a, 'meanFinalEntropy'), ece: diff(b, a, 'ece') });
  const deltas = {};
  if (unbiased.eig && unbiased.random) deltas.eigVsRandomUnbiased = gainOf(unbiased.eig, unbiased.random);
  if (unbiased.eig && unbiased.fixed) deltas.eigVsFixedUnbiased = gainOf(unbiased.eig, unbiased.fixed);
  if (unbiased.bandit && unbiased.random) deltas.banditVsRandomUnbiased = gainOf(unbiased.bandit, unbiased.random);
  if (unbiased.bandit && unbiased.fixed) deltas.banditVsFixedUnbiased = gainOf(unbiased.bandit, unbiased.fixed);
  const biasEffect = {};
  for (const ctrl of uniqControls) {
    biasEffect[ctrl] = {};
    // 正 = 无偏应答者优于有偏应答者（偏差造成的损害）
    for (const st of uniqStrategies) biasEffect[ctrl][st] = gainOf(unbiased[st], biased[ctrl][st]);
  }
  const controlGain = {};
  if (uniqControls.includes('none')) {
    for (const st of uniqStrategies) {
      controlGain[st] = {};
      // 正 = 有偏应答者下使用该偏差控制优于不控制（none）
      for (const ctrl of uniqControls) if (ctrl !== 'none') controlGain[st][ctrl] = gainOf(biased[ctrl][st], biased.none[st]);
    }
  }
  deltas.biasEffect = biasEffect;
  deltas.controlGain = controlGain;
  const warnings = [];
  if (assumedBias !== biasStrength) pushWarn(warnings, 'assumed-bias-differs-from-true-strength');
  return {
    ...base, available: true, reason: null, states, K, steps, subjects, seed, biasStrength: round6(biasStrength), assumedBias: round6(assumedBias),
    strategies: uniqStrategies, biasControls: uniqControls, eceBins, prior: prior.map(round6), questionCount: questions.length, biasControlDefault: 'none',
    unbiased, biased, deltas, warnings,
    options: { subjects, steps, seed, biasStrength, assumedBias, strategies: uniqStrategies, biasControls: uniqControls, eceBins, leadingThreshold: round6(leadingThreshold) },
  };
}

// ---------------------------------------------------------------------------
// 与现有 Guided Probe / active-probe 衔接
// ---------------------------------------------------------------------------
/**
 * buildGuidedProbeBridge(opts) — 把 active-probe 任务电池转成探询问题（新数组；不修改 active-probe 数据）。
 * opts: taskIds(默认全部 8 项任务；未知项忽略)、states(默认 inquiry 5 状态，须与任务似然状态一致)。
 * 每题：id='probe:'+taskId、kind='guided-bridge'、leadingness=0、outcomes=['no','unsure','yes']、
 * outcomeMap={low:'no', mid:'unsure', high:'yes'}、likelihoods=按 states 顺序复制的任务似然行、text=task.label。
 */
export function buildGuidedProbeBridge(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const states = resolveStates(o.states);
  const wanted = Array.isArray(o.taskIds) ? o.taskIds.filter(isStr).map((s) => s.trim()) : null;
  const tasks = ACTIVE_PROBE_TASKS.filter((t) => !wanted || wanted.includes(t.id));
  return tasks.map((t) => ({
    id: `probe:${t.id}`, text: t.label, textEn: t.labelEn, kind: 'guided-bridge', leadingness: 0,
    source: 'guided-probe', sourceTaskId: t.id, paradigm: t.paradigm, targetState: t.targetState, durationSec: t.durationSec,
    outcomes: ['no', 'unsure', 'yes'], outcomeMap: { ...PROBE_OUTCOME_MAP },
    likelihoods: states.map((s) => (Array.isArray(t.likelihoods[s]) ? [...t.likelihoods[s]] : null)),
  }));
}

/**
 * encodeGuidedProbeSession(input, opts) — 将 active-probe 会话导出转成探询事件日志（`microx-inquiry-probe-bridge`）。
 * input：{activeProbe:{prior?, steps:[{taskId, outcome, tStart?, tEnd?, t?, eigBefore?, posteriorAfter?, infoGain?}]}}、
 *        {steps:[...]}、步骤数组或 active-probe 会话 JSON；opts: prior、truth、taskIds、states。
 * 将 low/mid/high 映射为 no/unsure/yes，并为用到的任务生成 bridge 问题（questions）。跳过无效/无结果步骤并计数；
 * 无有效步骤 → available:false reason:'empty-input'/'no-valid-steps'。结果可直接交给 encodeInquiryEvents / replayInquirySession。
 */
export function encodeGuidedProbeSession(input, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-inquiry-probe-bridge', available: false, ...ENVELOPE };
  let src = null;
  let rawSteps = null;
  if (Array.isArray(input)) { rawSteps = input; src = {}; }
  else if (isObj(input)) {
    src = isObj(input.activeProbe) ? input.activeProbe : input;
    rawSteps = Array.isArray(src.steps) ? src.steps : (Array.isArray(src.log) ? src.log : (Array.isArray(src.taskLog) ? src.taskLog : null));
  }
  if (!rawSteps) return { ...base, reason: 'invalid-input' };
  if (rawSteps.length === 0) return { ...base, reason: 'empty-input' };
  const states = resolveStates(o.states, src.states);
  const priorRaw = o.prior !== undefined ? o.prior : (src.prior !== undefined ? src.prior : INQUIRY_DEFAULTS.prior);
  const prior = normalizeVectorInput(priorRaw, states);
  if (!prior) return { ...base, reason: 'invalid-prior', states };
  const allQ = buildGuidedProbeBridge({ taskIds: o.taskIds, states });
  const byTask = new Map(allQ.map((q) => [q.sourceTaskId, q]));
  const events = [];
  const usedQ = [];
  const skipped = [];
  let invalidSteps = 0;
  let skippedSteps = 0;
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    if (!isObj(raw)) { invalidSteps += 1; skipped.push({ index: i, reason: 'invalid-step' }); continue; }
    if (raw.skipped === true || raw.valid === false || raw.invalid === true) { skippedSteps += 1; skipped.push({ index: i, reason: 'skipped' }); continue; }
    const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : null;
    if (!taskId || !byTask.has(taskId)) { skippedSteps += 1; skipped.push({ index: i, taskId, reason: 'unknown-task' }); continue; }
    const rawOutcome = raw.outcome !== undefined ? raw.outcome : raw.response !== undefined ? raw.response : raw.answer;
    let mapped = null;
    if (typeof rawOutcome === 'string') {
      const t = rawOutcome.trim().toLowerCase();
      if (PROBE_OUTCOME_MAP[t]) mapped = PROBE_OUTCOME_MAP[t];
      else if (['no', 'unsure', 'yes'].includes(t)) mapped = t;
    }
    if (!mapped) { skippedSteps += 1; skipped.push({ index: i, taskId, reason: 'missing-or-invalid-outcome' }); continue; }
    const q = byTask.get(taskId);
    if (!usedQ.some((x) => x.id === q.id)) usedQ.push(q);
    const tStart = eventTime(raw, ['tStart', 'startSec', 't']);
    const tEnd = eventTime(raw, ['tEnd', 'endSec', 't']);
    const eigBefore = raw.eigBefore !== undefined ? raw.eigBefore : (raw.selectedEig !== undefined ? raw.selectedEig : raw.eig);
    events.push({ type: 'ask', questionId: q.id, t: tStart, ...(isFiniteNum(eigBefore) ? { eigBefore } : {}), ...(isFiniteNum(raw.entropyBefore) ? { entropyBefore: raw.entropyBefore } : {}), ...(isFiniteNum(raw.step) ? { step: raw.step } : {}) });
    events.push({ type: 'answer', questionId: q.id, t: tEnd, answer: mapped, ...(raw.posteriorAfter !== undefined ? { posteriorAfter: raw.posteriorAfter } : {}), ...(isFiniteNum(raw.infoGain) ? { infoGain: raw.infoGain } : {}), ...(isFiniteNum(raw.entropyAfter) ? { entropyAfter: raw.entropyAfter } : {}), ...(isFiniteNum(raw.step) ? { step: raw.step } : {}) });
  }
  if (events.length === 0) return { ...base, reason: 'no-valid-steps', states, skippedSteps, invalidSteps, skipped };
  const truthRaw = o.truth !== undefined ? o.truth : (src.truth !== undefined ? src.truth : (src.state !== undefined ? src.state : null));
  return {
    ...base, available: true, reason: null, source: 'guided-probe', states, outcomes: ['no', 'unsure', 'yes'],
    outcomeMap: { ...PROBE_OUTCOME_MAP }, prior: prior.map(round6), questions: usedQ, events, stepCount: events.length / 2,
    skippedSteps, invalidSteps, skipped, ...(truthRaw !== null && truthRaw !== undefined ? { truth: truthRaw } : {}),
  };
}
