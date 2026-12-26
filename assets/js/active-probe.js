/**
 * active-probe.js — 候选批次 90（第九十一批）：主动探测引擎（纯函数，无 DOM/无外部依赖）
 *
 * 目标：把固定四段 Guided Probe 扩展为可配置任务电池/提问范式（情绪诱发、认知负荷、问答、博弈/合作），
 *       用后验熵 / 期望信息增益（EIG）自适应选题，支持随机化区组、任务事件写入时间轴、
 *       导出可离线复算的分析包，并以合成被试模拟器对照 EIG / 随机 / 固定顺序策略。
 *
 * 潜状态（默认 5 个，合成/受控任务状态，不是临床或真实读心结论）：
 *   calm（平静）、stress（压力）、joy（愉悦）、load（认知负荷）、suppressed（克制/掩饰）
 * 观测结果（默认 3 档）：low / mid / high
 *
 * 数学约定：
 *   - 后验 p 为归一化概率分布；熵以 bits 计 H(p) = -Σ p_i log2 p_i。
 *   - EIG(p, task) = H(p) − Σ_o P(o) H(p | o) = I(S; O | task)，按 outcome 离散求和。
 *   - 后验更新 p_i' ∝ p_i · P(o | task, state=i)；零概率由 likelihoodFloor 平滑并记录 warning。
 *   - 随机化使用确定性 LCG（同 seed 同结果，可复算）；所有输出可 JSON 往返、无 NaN/Infinity。
 *
 * 边界：全部为任务电池/似然表与合成被试模拟验证；任务范式、似然、阈值均为合成/启发式设定，
 *       不代表真实读心、真实准确率、临床/测谎结论或真实被试效应；真实数据验证仍待 ACC-02。
 */
export const ACTIVE_PROBE_DEFAULTS = Object.freeze({
  states: Object.freeze(['calm', 'stress', 'joy', 'load', 'suppressed']),
  outcomes: Object.freeze(['low', 'mid', 'high']),
  maxSteps: 8,
  adaptiveSteps: 6,
  blocks: 1,
  seed: 42,
  likelihoodFloor: 0.02,
  eigTolerance: 1e-9,
  responseThresholds: Object.freeze({ low: 0.34, high: 0.67 }),
  responseWeights: Object.freeze({ stress: 0.35, load: 0.30, arousal: 0.20, maxLeak: 0.15 }),
  simSteps: 4,
  simSubjects: 300,
  simSeed: 20261224,
  simStrategies: Object.freeze(['eig', 'random', 'fixed']),
  timelineMaxEvents: 2000,
});

const TASK_DEFS = [
  {
    id: 'baseline', label: '自然基线', labelEn: 'Natural Baseline',
    paradigm: 'baseline', paradigmEn: 'Baseline', targetState: 'calm', durationSec: 10,
    likelihoods: {
      calm: [0.70, 0.25, 0.05],
      stress: [0.20, 0.40, 0.40],
      joy: [0.35, 0.45, 0.20],
      load: [0.25, 0.45, 0.30],
      suppressed: [0.40, 0.40, 0.20],
    },
  },
  {
    id: 'stress', label: '压力回忆', labelEn: 'Stress Recall',
    paradigm: 'emotion-elicitation', paradigmEn: 'Emotion Elicitation', targetState: 'stress', durationSec: 12,
    likelihoods: {
      calm: [0.65, 0.25, 0.10],
      stress: [0.05, 0.10, 0.85],
      joy: [0.50, 0.35, 0.15],
      load: [0.20, 0.30, 0.50],
      suppressed: [0.25, 0.35, 0.40],
    },
  },
  {
    id: 'joy', label: '愉悦回忆', labelEn: 'Joyful Memory',
    paradigm: 'emotion-elicitation', paradigmEn: 'Emotion Elicitation', targetState: 'joy', durationSec: 12,
    likelihoods: {
      calm: [0.55, 0.30, 0.15],
      stress: [0.45, 0.35, 0.20],
      joy: [0.05, 0.10, 0.85],
      load: [0.40, 0.40, 0.20],
      suppressed: [0.25, 0.35, 0.40],
    },
  },
  {
    id: 'suppress', label: '克制观察', labelEn: 'Suppression Watch',
    paradigm: 'emotion-elicitation', paradigmEn: 'Emotion Elicitation', targetState: 'suppressed', durationSec: 12,
    likelihoods: {
      calm: [0.60, 0.30, 0.10],
      stress: [0.15, 0.25, 0.60],
      joy: [0.20, 0.30, 0.50],
      load: [0.25, 0.35, 0.40],
      suppressed: [0.05, 0.20, 0.75],
    },
  },
  {
    id: 'nback', label: '认知负荷·倒减', labelEn: 'Cognitive Load · Serial Subtraction',
    paradigm: 'cognitive-load', paradigmEn: 'Cognitive Load', targetState: 'load', durationSec: 15,
    likelihoods: {
      calm: [0.65, 0.25, 0.10],
      stress: [0.30, 0.35, 0.35],
      joy: [0.50, 0.35, 0.15],
      load: [0.05, 0.10, 0.85],
      suppressed: [0.30, 0.35, 0.35],
    },
  },
  {
    id: 'dual-task', label: '认知负荷·双任务', labelEn: 'Cognitive Load · Dual Task',
    paradigm: 'cognitive-load', paradigmEn: 'Cognitive Load', targetState: 'load', durationSec: 15,
    likelihoods: {
      calm: [0.60, 0.30, 0.10],
      stress: [0.30, 0.40, 0.30],
      joy: [0.45, 0.35, 0.20],
      load: [0.05, 0.15, 0.80],
      suppressed: [0.30, 0.40, 0.30],
    },
  },
  {
    id: 'qa-open', label: '问答·开放题', labelEn: 'Question Answering · Open Prompt',
    paradigm: 'question-answering', paradigmEn: 'Question Answering', targetState: null, durationSec: 10,
    likelihoods: {
      calm: [0.33, 0.34, 0.33],
      stress: [0.30, 0.36, 0.34],
      joy: [0.35, 0.35, 0.30],
      load: [0.30, 0.35, 0.35],
      suppressed: [0.32, 0.35, 0.33],
    },
  },
  {
    id: 'trust-game', label: '博弈·分配决策', labelEn: 'Game · Allocation Decision',
    paradigm: 'game-cooperation', paradigmEn: 'Game / Cooperation', targetState: 'suppressed', durationSec: 12,
    likelihoods: {
      calm: [0.45, 0.40, 0.15],
      stress: [0.20, 0.40, 0.40],
      joy: [0.40, 0.40, 0.20],
      load: [0.25, 0.40, 0.35],
      suppressed: [0.10, 0.30, 0.60],
    },
  },
];

function deepFreezeTask(def) {
  const lik = {};
  for (const state of Object.keys(def.likelihoods)) lik[state] = Object.freeze([...def.likelihoods[state]]);
  return Object.freeze({ ...def, likelihoods: Object.freeze(lik) });
}

/** 默认任务电池（冻结；顺序即固定顺序策略顺序） */
export const ACTIVE_PROBE_TASKS = Object.freeze(TASK_DEFS.map(deepFreezeTask));
const TASK_BY_ID = new Map(ACTIVE_PROBE_TASKS.map((t) => [t.id, t]));

// P0-4（F-05 透明度）：标注似然表来源/版本/指纹，导出包与离线分析可追溯；避免把手写启发式后验误读为实证结果
function fnv1aHex(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
export const ACTIVE_PROBE_LIKELIHOOD_META = Object.freeze({
  source: 'heuristic-v1',
  version: 1,
  hash: fnv1aHex(JSON.stringify(ACTIVE_PROBE_TASKS.map((t) => ({ id: t.id, outcomes: ACTIVE_PROBE_DEFAULTS.outcomes, likelihoods: t.likelihoods })))),
  note: '似然表为手写启发式设定（非真实数据拟合），仅用于主动探测工具链/合成验证；真实任务标签拟合前不得当作实证后验。',
});

const D = ACTIVE_PROBE_DEFAULTS;
const EPS = 1e-12;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const r6 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : 0; };
const r9 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 1e9) / 1e9 : 0; };
const r12 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 1e12) / 1e12 : 0; };
const clampInt = (v, lo, hi, dflt) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
};

/** 确定性 LCG（与项目其他合成模块同风格；仅用于随机化顺序与合成被试） */
function createRng(seed) {
  let s = Number(seed);
  if (!Number.isFinite(s)) s = D.seed;
  let state = (Math.floor(Math.abs(s)) ^ 0x9e3779b9) >>> 0;
  if (state === 0) state = 0x1a2b3c4d;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function shuffled(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function normalizeStates(states) {
  if (!Array.isArray(states) || !states.length) return [...D.states];
  const out = [];
  for (const s of states) if (typeof s === 'string' && s && !out.includes(s)) out.push(s);
  return out.length ? out : [...D.states];
}
function normalizeOutcomes(outcomes) {
  if (!Array.isArray(outcomes) || !outcomes.length) return [...D.outcomes];
  const out = [];
  for (const s of outcomes) if (typeof s === 'string' && s && !out.includes(s)) out.push(s);
  return out.length ? out : [...D.outcomes];
}

function entropyOfProbArray(p) {
  let h = 0;
  for (const v of p) if (v > 0) h -= v * Math.log2(v);
  return h < 0 && h > -1e-12 ? 0 : h;
}

function posteriorObject(p, states) {
  const o = {};
  for (let i = 0; i < states.length; i++) o[states[i]] = r12(p[i]);
  return o;
}

/**
 * 归一化后验/先验。`input == null` 表示未指定分布，返回状态集上的均匀先验（uniformPrior:true）；
 * 显式但非法的输入（空对象/零和/非有限/负值且无有效项/长度不符）返回 available:false + reason。
 */
export function normalizePosterior(input, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const states = normalizeStates(o.states);
  const maxEntropy = r12(Math.log2(states.length));
  const base = {
    available: false, reason: null, states, posterior: null, entropy: null, maxEntropy,
    normalized: false, uniformPrior: false, warnings: [],
  };
  if (!Array.isArray(states) || !states.length) return { ...base, reason: 'no-states', maxEntropy: 0 };
  if (input == null) {
    const p = states.map(() => 1 / states.length);
    return {
      ...base, available: true, uniformPrior: true, posterior: posteriorObject(p, states),
      entropy: r12(entropyOfProbArray(p)), normalized: true,
    };
  }
  let values = null;
  let ignored = 0;
  if (Array.isArray(input)) {
    if (input.length !== states.length) return { ...base, reason: 'invalid-posterior' };
    values = input.map((v, i) => {
      if (v == null) return 0;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) { ignored += 1; return 0; }
      return n;
    });
  } else if (typeof input === 'object') {
    values = states.map((s) => {
      const v = input[s];
      if (v == null) return 0;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) { ignored += 1; return 0; }
      return n;
    });
  } else {
    return { ...base, reason: 'invalid-posterior' };
  }
  const sum = values.reduce((a, b) => a + b, 0);
  const warnings = [];
  if (ignored > 0) warnings.push({ code: 'invalid-posterior-entries', count: ignored, message: `${ignored} 个后验分量非有限或为负，已置 0 并归一化` });
  if (!Number.isFinite(sum) || sum <= 0) return { ...base, reason: 'invalid-posterior', warnings };
  const p = values.map((v) => v / sum);
  const supplied = values.filter((v) => v > 0).length;
  if (supplied < states.length && ignored === 0) {
    warnings.push({ code: 'zero-posterior-entries', count: states.length - supplied, message: `${states.length - supplied} 个状态后验为 0（不静默补均匀）` });
  }
  return {
    ...base, available: true, posterior: posteriorObject(p, states),
    entropy: r12(entropyOfProbArray(p)), normalized: supplied < states.length || ignored > 0, warnings,
  };
}

/** 后验熵（bits）与归一化熵（0..1） */
export function posteriorEntropy(posterior, opts = {}) {
  const n = normalizePosterior(posterior, opts);
  if (!n.available) return { available: false, reason: n.reason, states: n.states, entropy: null, maxEntropy: n.maxEntropy, normalizedEntropy: null, posterior: null, warnings: n.warnings || [] };
  return {
    available: true, reason: null, states: n.states, posterior: n.posterior,
    entropy: n.entropy, maxEntropy: n.maxEntropy,
    normalizedEntropy: n.maxEntropy > 0 ? r12(n.entropy / n.maxEntropy) : 0,
    uniformPrior: !!n.uniformPrior, warnings: n.warnings || [],
  };
}

function resolveTaskSpec(task, states, outcomesOverride, opts = {}) {
  let obj = null;
  let rawId = null;
  if (typeof task === 'string') {
    rawId = task;
    obj = TASK_BY_ID.get(task) || null;
  } else if (task && typeof task === 'object' && !Array.isArray(task)) {
    rawId = typeof task.id === 'string' && task.id ? task.id : (typeof task.key === 'string' && task.key ? task.key : null);
    const preset = rawId ? TASK_BY_ID.get(rawId) : null;
    obj = preset ? { ...preset, ...task, likelihoods: task.likelihoods ?? preset.likelihoods } : task;
  }
  if (!obj) return { ok: false, reason: 'unknown-task', taskId: rawId };
  const id = rawId || (typeof obj.id === 'string' && obj.id ? obj.id : null);
  if (!id) return { ok: false, reason: 'invalid-task', taskId: null };
  const outcomes = Array.isArray(outcomesOverride) && outcomesOverride.length
    ? normalizeOutcomes(outcomesOverride)
    : (Array.isArray(obj.outcomes) && obj.outcomes.length ? normalizeOutcomes(obj.outcomes) : [...D.outcomes]);
  const lik = obj.likelihoods ?? obj.emission ?? null;
  const floor = Number.isFinite(Number(opts.likelihoodFloor))
    ? clamp(Number(opts.likelihoodFloor), 0, 0.5) : D.likelihoodFloor;
  const matrix = [];
  let floorApplied = 0;
  for (let i = 0; i < states.length; i++) {
    let row = null;
    if (Array.isArray(lik)) row = lik[i];
    else if (lik && typeof lik === 'object') row = lik[states[i]];
    if (!Array.isArray(row) || row.length < outcomes.length) return { ok: false, reason: 'invalid-likelihoods', taskId: id };
    const vals = outcomes.map((_, j) => {
      const n = Number(row[j]);
      return Number.isFinite(n) && n >= 0 ? n : NaN;
    });
    if (vals.some((v) => !Number.isFinite(v))) return { ok: false, reason: 'invalid-likelihoods', taskId: id };
    let sum = vals.reduce((a, b) => a + b, 0);
    if (!(sum > 0) || !Number.isFinite(sum)) return { ok: false, reason: 'invalid-likelihoods', taskId: id };
    let norm = vals;
    if (floor > 0 && vals.some((v) => v === 0)) {
      norm = vals.map((v) => v + floor);
      sum = norm.reduce((a, b) => a + b, 0);
      floorApplied += 1;
    }
    matrix.push(norm.map((v) => v / sum));
  }
  return {
    ok: true, taskId: id, task: obj, states, outcomes, matrix,
    label: typeof obj.label === 'string' ? obj.label : id,
    labelEn: typeof obj.labelEn === 'string' ? obj.labelEn : id,
    paradigm: typeof obj.paradigm === 'string' ? obj.paradigm : 'custom',
    paradigmEn: typeof obj.paradigmEn === 'string' ? obj.paradigmEn : (typeof obj.paradigm === 'string' ? obj.paradigm : 'custom'),
    targetState: typeof obj.targetState === 'string' ? obj.targetState : null,
    durationSec: Number.isFinite(Number(obj.durationSec)) ? Number(obj.durationSec) : null,
    floorApplied,
  };
}

function posteriorArray(normalized) {
  return normalized.states.map((s) => Number(normalized.posterior[s]));
}

/** 期望信息增益 EIG(p, task) = H(p) − E_o[H(p|o)]（bits） */
export function expectedInformationGain(posterior, task, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const states = normalizeStates(o.states);
  const norm = normalizePosterior(posterior, { states });
  if (!norm.available) {
    return {
      available: false, reason: norm.reason || 'invalid-posterior', taskId: typeof task === 'string' ? task : (task?.id || null),
      eig: null, entropyBefore: null, expectedPosteriorEntropy: null, outcomeProbabilities: null,
      states, outcomes: null, warnings: norm.warnings || [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
    };
  }
  const spec = resolveTaskSpec(task, states, o.outcomes, o);
  if (!spec.ok) {
    return {
      available: false, reason: spec.reason, taskId: spec.taskId, eig: null,
      entropyBefore: norm.entropy, expectedPosteriorEntropy: null, outcomeProbabilities: null,
      states, outcomes: null, warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
    };
  }
  const p = posteriorArray(norm);
  const { outcomes, matrix } = spec;
  const probs = [];
  let expectedH = 0;
  for (let j = 0; j < outcomes.length; j++) {
    const po = p.reduce((acc, pi, i) => acc + pi * matrix[i][j], 0);
    probs.push(po);
    if (po > EPS) {
      const post = p.map((pi, i) => (pi * matrix[i][j]) / po);
      expectedH += po * entropyOfProbArray(post);
    }
  }
  let eig = entropyOfProbArray(p) - expectedH;
  if (eig < 0 && eig > -D.eigTolerance) eig = 0;
  if (eig < 0) eig = 0;
  const outcomeProbabilities = {};
  for (let j = 0; j < outcomes.length; j++) outcomeProbabilities[outcomes[j]] = r12(probs[j]);
  const warnings = [];
  if (spec.floorApplied > 0) warnings.push({ code: 'likelihood-floor-applied', count: spec.floorApplied, message: `${spec.floorApplied} 行似然含 0，已按 likelihoodFloor=${o.likelihoodFloor ?? D.likelihoodFloor} 平滑` });
  return {
    available: true, reason: null, taskId: spec.taskId,
    task: { id: spec.taskId, label: spec.label, labelEn: spec.labelEn, paradigm: spec.paradigm, paradigmEn: spec.paradigmEn, targetState: spec.targetState, durationSec: spec.durationSec },
    eig: r12(eig), entropyBefore: r12(entropyOfProbArray(p)), expectedPosteriorEntropy: r12(expectedH),
    outcomeProbabilities, states, outcomes, warnings,
    evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
}

function candidateTaskIds(tasksOpt) {
  const raw = tasksOpt == null ? ACTIVE_PROBE_TASKS : tasksOpt;
  const arr = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray(raw.tasks) ? raw.tasks : [raw]);
  const list = [];
  const skipped = [];
  for (const item of arr) {
    const id = typeof item === 'string' ? item : (item && typeof item === 'object' && typeof item.id === 'string' ? item.id : null);
    if (!id) { skipped.push({ reason: 'invalid-task', index: skipped.length }); continue; }
    if (!list.includes(id)) list.push(item);
  }
  return { list, skipped };
}

/** 对所有候选任务按 EIG 降序排名（并列按任务电池顺序/传入顺序稳定排序） */
export function rankProbeTasks(posterior, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const states = normalizeStates(o.states);
  const norm = normalizePosterior(posterior, { states });
  if (!norm.available) {
    return { available: false, reason: norm.reason || 'invalid-posterior', ranked: [], entropyBefore: null, candidateCount: 0, skipped: [], warnings: norm.warnings || [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true };
  }
  const { list, skipped } = candidateTaskIds(o.tasks);
  const exclude = new Set();
  for (const id of (Array.isArray(o.excludeTaskIds) ? o.excludeTaskIds : [])) if (typeof id === 'string') exclude.add(id);
  if (o.excludeUsed !== false && Array.isArray(o.usedTaskIds)) for (const id of o.usedTaskIds) if (typeof id === 'string') exclude.add(id);
  const candidates = list.filter((item) => {
    const id = typeof item === 'string' ? item : item.id;
    return !exclude.has(id);
  });
  const ranked = [];
  const warnings = [];
  let invalid = 0;
  candidates.forEach((item, index) => {
    const res = expectedInformationGain(norm.posterior, item, { ...o, states });
    if (!res.available) { invalid += 1; return; }
    ranked.push({
      taskId: res.taskId, task: res.task, eig: res.eig, entropyBefore: res.entropyBefore,
      expectedPosteriorEntropy: res.expectedPosteriorEntropy, outcomeProbabilities: res.outcomeProbabilities,
      order: index,
    });
    if (res.warnings?.length) warnings.push(...res.warnings);
  });
  ranked.sort((a, b) => (b.eig - a.eig) || (a.order - b.order));
  let ties = 0;
  for (let i = 1; i < ranked.length; i++) if (Math.abs(ranked[i].eig - ranked[i - 1].eig) <= 1e-12) ties += 1;
  if (skipped.length) warnings.push({ code: 'invalid-tasks-skipped', count: skipped.length, message: `${skipped.length} 个任务定义无效，已跳过` });
  if (invalid) warnings.push({ code: 'unrankable-tasks', count: invalid, message: `${invalid} 个任务无法计算 EIG，已跳过` });
  const base = {
    available: true, reason: null, ranked, entropyBefore: norm.entropy, states: norm.states,
    candidateCount: candidates.length, evaluatedCount: ranked.length, ties, tieBreak: 'battery-order',
    skipped, warnings, evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
  if (!ranked.length) {
    const hadTasks = list.length > 0;
    return {
      ...base, available: false,
      reason: hadTasks && candidates.length === 0 ? 'no-remaining-tasks' : 'no-tasks',
    };
  }
  return base;
}

/** 自适应选择下一个任务（默认排除 usedTaskIds 中已用任务；全用完返回 no-remaining-tasks） */
export function selectNextProbeTask(posterior, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const used = Array.isArray(o.usedTaskIds) ? o.usedTaskIds.filter((x) => typeof x === 'string') : [];
  const excludeUsed = o.excludeUsed !== false;
  const rankedRes = rankProbeTasks(posterior, {
    states: o.states, outcomes: o.outcomes, tasks: o.tasks,
    excludeUsed, usedTaskIds: used, excludeTaskIds: o.excludeTaskIds, likelihoodFloor: o.likelihoodFloor,
  });
  if (!rankedRes.available) {
    return {
      available: false, reason: rankedRes.reason, taskId: null, task: null, eig: null,
      entropyBefore: rankedRes.entropyBefore, expectedPosteriorEntropy: null, ranked: [],
      usedTaskIds: used, excludeUsed, candidateCount: rankedRes.candidateCount || 0,
      warnings: rankedRes.warnings || [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
    };
  }
  const top = rankedRes.ranked[0];
  return {
    available: true, reason: null, taskId: top.taskId, task: top.task, eig: top.eig,
    entropyBefore: top.entropyBefore, expectedPosteriorEntropy: top.expectedPosteriorEntropy,
    outcomeProbabilities: top.outcomeProbabilities, ranked: rankedRes.ranked,
    usedTaskIds: used, excludeUsed, candidateCount: rankedRes.candidateCount,
    ties: rankedRes.ties, skipped: rankedRes.skipped, warnings: rankedRes.warnings,
    evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
}

function outcomeIndexFrom(outcome, outcomes) {
  if (typeof outcome === 'number') {
    return Number.isInteger(outcome) && outcome >= 0 && outcome < outcomes.length ? outcome : -1;
  }
  if (typeof outcome === 'string') {
    const s = outcome.trim();
    if (!s) return -1;
    const idx = outcomes.indexOf(s);
    if (idx >= 0) return idx;
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return Number.isInteger(n) && n >= 0 && n < outcomes.length ? n : -1;
    }
  }
  return -1;
}

/** 贝叶斯后验更新：p_i' ∝ p_i · P(outcome | task, state=i) */
export function updateProbePosterior(posterior, task, outcome, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const states = normalizeStates(o.states);
  const norm = normalizePosterior(posterior, { states });
  if (!norm.available) {
    return { available: false, reason: norm.reason || 'invalid-posterior', taskId: typeof task === 'string' ? task : (task?.id || null), outcome: outcome ?? null, posterior: null, entropyBefore: null, entropyAfter: null, infoGain: null, predictedProbability: null, warnings: norm.warnings || [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true };
  }
  const spec = resolveTaskSpec(task, states, o.outcomes, o);
  if (!spec.ok) {
    return { available: false, reason: spec.reason, taskId: spec.taskId, outcome: outcome ?? null, posterior: null, entropyBefore: norm.entropy, entropyAfter: null, infoGain: null, predictedProbability: null, warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true };
  }
  const oi = outcomeIndexFrom(outcome, spec.outcomes);
  if (oi < 0) {
    return { available: false, reason: 'invalid-outcome', taskId: spec.taskId, outcome: outcome ?? null, outcomeIndex: null, posterior: norm.posterior, entropyBefore: norm.entropy, entropyAfter: norm.entropy, infoGain: 0, predictedProbability: null, states: spec.states, outcomes: spec.outcomes, warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true };
  }
  const p = posteriorArray(norm);
  const unnorm = p.map((pi, i) => pi * spec.matrix[i][oi]);
  const sum = unnorm.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) {
    return { available: false, reason: 'zero-evidence', taskId: spec.taskId, outcome: spec.outcomes[oi], outcomeIndex: oi, posterior: norm.posterior, entropyBefore: norm.entropy, entropyAfter: norm.entropy, infoGain: 0, predictedProbability: 0, states: spec.states, outcomes: spec.outcomes, warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true };
  }
  const post = unnorm.map((v) => v / sum);
  const hBefore = entropyOfProbArray(p);
  const hAfter = entropyOfProbArray(post);
  let infoGain = hBefore - hAfter;
  if (infoGain < 0 && infoGain > -1e-9) infoGain = 0;
  const warnings = [];
  if (spec.floorApplied > 0) warnings.push({ code: 'likelihood-floor-applied', count: spec.floorApplied, message: `${spec.floorApplied} 行似然含 0，已按 likelihoodFloor 平滑` });
  return {
    available: true, reason: null, taskId: spec.taskId,
    task: { id: spec.taskId, label: spec.label, labelEn: spec.labelEn, paradigm: spec.paradigm, targetState: spec.targetState },
    outcome: spec.outcomes[oi], outcomeIndex: oi, states: spec.states, outcomes: spec.outcomes,
    posterior: posteriorObject(post, spec.states),
    entropyBefore: r12(hBefore), entropyAfter: r12(hAfter), infoGain: r12(Math.max(0, infoGain)),
    predictedProbability: r12(sum), logLikelihood: r12(Math.log2(sum)),
    warnings, evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
}

/** 将单段观测指标量化为离散结果（low/mid/high）；全部非有限/缺失返回 available:false */
export function quantizeProbeResponse(metrics, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const m = metrics && typeof metrics === 'object' ? metrics : {};
  const weights = o.weights && typeof o.weights === 'object' ? o.weights : D.responseWeights;
  const thresholds = o.thresholds && typeof o.thresholds === 'object' ? o.thresholds : D.responseThresholds;
  const lo = Number.isFinite(Number(thresholds.low)) ? clamp(Number(thresholds.low), 0, 1) : D.responseThresholds.low;
  const hiRaw = Number.isFinite(Number(thresholds.high)) ? clamp(Number(thresholds.high), 0, 1) : D.responseThresholds.high;
  const hi = Math.max(lo, hiRaw);
  const rawLeak = m.maxLeak != null ? m.maxLeak : m.leak;
  const fields = { stress: m.stress, load: m.load, arousal: m.arousal, maxLeak: rawLeak };
  const components = {};
  let num = 0;
  let den = 0;
  for (const key of ['stress', 'load', 'arousal', 'maxLeak']) {
    const v = fields[key];
    if (v == null) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    const w = Number.isFinite(Number(weights[key])) && Number(weights[key]) > 0 ? Number(weights[key]) : 0;
    if (w <= 0) continue;
    const norm = clamp(n / 100, 0, 1);
    components[key] = r6(norm);
    num += w * norm;
    den += w;
  }
  if (!(den > 0)) {
    return { available: false, reason: 'no-response-metrics', outcome: null, outcomeIndex: null, score: null, thresholds: { low: lo, high: hi }, components: {}, states: null, outcomes: [...D.outcomes], warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true };
  }
  const score = clamp(num / den, 0, 1);
  const outcomes = normalizeOutcomes(o.outcomes);
  // 量化档位固定按 3 档 low/mid/high 语义映射；自定义 outcomes 时索引仍为 0/1/2（越界时夹取）
  const rawIdx = score < lo ? 0 : (score < hi ? 1 : 2);
  const idx = Math.min(rawIdx, outcomes.length - 1);
  const outcome = outcomes[idx];
  return {
    available: true, reason: null, outcome, outcomeIndex: idx,
    score: r6(score), thresholds: { low: lo, high: hi }, components, weights: { ...weights },
    outcomes, states: null, warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
}

/** 随机化区组 / 固定顺序任务计划（确定性 seed；同 seed 同计划） */
export function buildRandomizedProbePlan(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const design = o.design === 'fixed' ? 'fixed' : 'randomized-block';
  const seed = Number.isFinite(Number(o.seed)) ? Math.floor(Number(o.seed)) : D.seed;
  const blocks = clampInt(o.blocks, 1, 50, D.blocks);
  const maxSteps = clampInt(o.maxSteps, 0, 1000, 0);
  const base = {
    schema: 'microx-active-probe-plan', version: 1, available: false, reason: null,
    design, seed, blocks, blockSize: 0, taskIds: [], items: [], totalSteps: 0, plannedSteps: 0,
    maxSteps, truncated: false, balanced: false, counts: {}, skipped: [], warnings: [],
    evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
  const rawTasks = o.tasks == null ? ACTIVE_PROBE_TASKS.map((t) => t.id) : o.tasks;
  const arr = Array.isArray(rawTasks) ? rawTasks : [rawTasks];
  const taskIds = [];
  const meta = new Map();
  const skipped = [];
  for (const item of arr) {
    let id = null;
    let obj = null;
    if (typeof item === 'string') {
      id = item;
      obj = TASK_BY_ID.get(item) || null;
    } else if (item && typeof item === 'object' && typeof item.id === 'string') {
      id = item.id;
      const preset = TASK_BY_ID.get(id);
      obj = preset ? { ...preset, ...item } : item;
    }
    if (!id) { skipped.push({ reason: 'invalid-task' }); continue; }
    if (taskIds.includes(id)) { skipped.push({ reason: 'duplicate-task', taskId: id }); continue; }
    taskIds.push(id);
    meta.set(id, obj || { id, label: id, labelEn: id, paradigm: 'custom', paradigmEn: 'custom', durationSec: null });
  }
  if (!taskIds.length) return { ...base, reason: 'no-tasks', skipped };
  const rng = createRng(seed);
  const items = [];
  for (let b = 0; b < blocks; b++) {
    const order = design === 'randomized-block' ? shuffled(taskIds, rng) : [...taskIds];
    for (const id of order) {
      const m = meta.get(id);
      items.push({
        step: items.length,
        block: b,
        taskId: id,
        label: typeof m.label === 'string' ? m.label : id,
        labelEn: typeof m.labelEn === 'string' ? m.labelEn : id,
        paradigm: typeof m.paradigm === 'string' ? m.paradigm : 'custom',
        durationSec: Number.isFinite(Number(m.durationSec)) ? Number(m.durationSec) : null,
      });
    }
  }
  const totalSteps = items.length;
  let planned = maxSteps > 0 ? items.slice(0, maxSteps) : items;
  const truncated = planned.length < items.length;
  const counts = {};
  for (const id of taskIds) counts[id] = 0;
  for (const it of planned) counts[it.taskId] = (counts[it.taskId] || 0) + 1;
  const vals = Object.values(counts);
  const balanced = vals.length > 0 && (Math.max(...vals) - Math.min(...vals) <= 1);
  const warnings = [];
  if (truncated) warnings.push({ code: 'plan-truncated', count: items.length - planned.length, maxSteps, message: `计划截断为前 ${planned.length}/${items.length} 步` });
  if (skipped.length) warnings.push({ code: 'invalid-tasks-skipped', count: skipped.length, message: `${skipped.length} 个无效/重复任务已跳过` });
  return {
    ...base, available: true, reason: null, blockSize: taskIds.length, taskIds, items: planned,
    totalSteps, plannedSteps: planned.length, maxSteps, truncated, balanced, counts, skipped, warnings,
  };
}

/** 任务事件 → 统一多模态时间轴（task 模态：label=任务，level=步序号）；可被 multimodal.normalizeMultimodalRecords 消费 */
export function taskEventsToTimeline(events, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const raw = Array.isArray(events) ? events : (events && typeof events === 'object' ? (Array.isArray(events.events) ? events.events : (Array.isArray(events.taskEvents) ? events.taskEvents : [])) : []);
  const maxEvents = clampInt(o.maxEvents, 1, D.timelineMaxEvents, D.timelineMaxEvents);
  const base = {
    schema: 'microx-active-probe-timeline', version: 1, available: false, reason: null,
    records: [], counts: { start: 0, end: 0, total: 0 }, skipped: { invalidEvent: 0, invalidTime: 0, invalidTask: 0, invalidPhase: 0 },
    truncated: 0, warnings: [], evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
  };
  if (!raw.length) return { ...base, reason: 'no-events' };
  const tmp = [];
  raw.forEach((ev, order) => {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) { base.skipped.invalidEvent += 1; return; }
    const taskId = typeof ev.taskId === 'string' && ev.taskId ? ev.taskId : (typeof ev.label === 'string' && ev.label ? ev.label : null);
    if (!taskId) { base.skipped.invalidTask += 1; return; }
    const phase = String(ev.phase ?? 'end').toLowerCase();
    if (phase !== 'start' && phase !== 'end') { base.skipped.invalidPhase += 1; return; }
    const tRaw = ev.t ?? ev.tSec ?? ev.timeSec;
    const t = Number(tRaw);
    if (tRaw == null || !Number.isFinite(t) || t < 0) { base.skipped.invalidTime += 1; return; }
    const stepRaw = Number(ev.step);
    const step = Number.isFinite(stepRaw) && stepRaw >= 1 ? Math.floor(stepRaw) : 1;
    const rec = {
      t: r6(t), modality: 'task', values: { label: taskId, level: step },
      phase, taskId, step, order,
    };
    if (ev.outcome != null) rec.outcome = String(ev.outcome);
    if (ev.skipped === true) rec.skipped = true;
    tmp.push(rec);
  });
  if (!tmp.length) {
    const warnings = [];
    if (base.skipped.invalidTask) warnings.push({ code: 'invalid-task-events', count: base.skipped.invalidTask, message: `${base.skipped.invalidTask} 条任务事件缺少 taskId` });
    if (base.skipped.invalidTime) warnings.push({ code: 'invalid-time-events', count: base.skipped.invalidTime, message: `${base.skipped.invalidTime} 条任务事件时间无效` });
    return { ...base, reason: 'no-valid-events', warnings };
  }
  tmp.sort((a, b) => (a.t - b.t) || ((a.phase === b.phase) ? (a.step - b.step) : (a.phase === 'start' ? -1 : 1)) || (a.order - b.order));
  let records = tmp.map(({ order, ...rest }) => rest);
  let truncated = 0;
  if (records.length > maxEvents) {
    truncated = records.length - maxEvents;
    records = records.slice(0, maxEvents);
  }
  const counts = { start: 0, end: 0, total: records.length };
  for (const r of records) counts[r.phase] += 1;
  const warnings = [];
  const s = base.skipped;
  if (s.invalidEvent) warnings.push({ code: 'invalid-task-events', count: s.invalidEvent, message: `${s.invalidEvent} 条任务事件不是对象` });
  if (s.invalidTask) warnings.push({ code: 'invalid-task-events', count: s.invalidTask, message: `${s.invalidTask} 条任务事件缺少 taskId` });
  if (s.invalidTime) warnings.push({ code: 'invalid-time-events', count: s.invalidTime, message: `${s.invalidTime} 条任务事件时间无效` });
  if (s.invalidPhase) warnings.push({ code: 'invalid-phase-events', count: s.invalidPhase, message: `${s.invalidPhase} 条任务事件 phase 非法` });
  if (truncated) warnings.push({ code: 'timeline-truncated', count: truncated, maxEvents, message: `时间轴截断为前 ${records.length}/${tmp.length} 条` });
  return { ...base, available: true, reason: null, records, counts, truncated, warnings };
}

function argmaxInfo(p, states) {
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i] > p[best]) best = i;
  return { state: states[best], index: best, probability: r12(p[best]) };
}

function sampleCategorical(probs, u) {
  let acc = 0;
  for (let i = 0; i < probs.length; i++) {
    acc += probs[i];
    if (u < acc) return i;
  }
  return probs.length - 1;
}

/**
 * 合成被试模拟器：在同一潜状态/同一结果抽样流下比较 eig / random / fixed 三种选题策略。
 * 仅验证算法排序与模拟工具链，不代表真实被试反应或读心准确率。
 */
export function simulateActiveProbe(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const states = normalizeStates(o.states);
  const outcomes = normalizeOutcomes(o.outcomes);
  const steps = clampInt(o.steps, 1, 50, D.simSteps);
  const subjects = clampInt(o.subjects, 1, 20000, D.simSubjects);
  const seed = Number.isFinite(Number(o.seed)) ? Math.floor(Number(o.seed)) : D.simSeed;
  const priorNorm = normalizePosterior(o.prior == null ? null : o.prior, { states });
  const base = {
    schema: 'microx-active-probe-simulation', version: 1, available: false, reason: null,
    seed, steps, subjects, states, outcomes, prior: null, taskIds: [], strategies: {},
    comparison: null, deterministic: true, evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
    caveat: '合成被试与合成似然表模拟；仅验证 EIG/随机/固定顺序策略差异，不代表真实读心准确率、真实被试效应或临床/测谎结论。',
    warnings: [],
  };
  if (!priorNorm.available) return { ...base, reason: priorNorm.reason || 'invalid-prior', warnings: priorNorm.warnings || [] };
  const rawTasks = o.tasks == null ? ACTIVE_PROBE_TASKS.map((t) => t.id) : o.tasks;
  const arr = Array.isArray(rawTasks) ? rawTasks : [rawTasks];
  const specs = [];
  const taskIds = [];
  for (const item of arr) {
    const spec = resolveTaskSpec(item, states, outcomes, o);
    if (!spec.ok) continue;
    if (taskIds.includes(spec.taskId)) continue;
    taskIds.push(spec.taskId);
    specs.push(spec);
  }
  if (taskIds.length < 2) return { ...base, reason: 'insufficient-tasks', warnings: [{ code: 'insufficient-tasks', count: taskIds.length, message: '模拟对照至少需要 2 个有效任务' }] };
  const requested = Array.isArray(o.strategies) && o.strategies.length ? o.strategies : [...D.simStrategies];
  const strategies = [];
  for (const s of requested) if (['eig', 'random', 'fixed'].includes(s) && !strategies.includes(s)) strategies.push(s);
  if (!strategies.length) return { ...base, reason: 'no-valid-strategies', warnings: [] };
  const priorArr = states.map((s) => Number(priorNorm.posterior[s]));
  const priorH = entropyOfProbArray(priorArr);
  const acc = {};
  for (const s of strategies) acc[s] = { correct: 0, sumFinalH: 0, sumInfoGain: 0, sumEig: 0, taskCounts: Object.fromEntries(taskIds.map((id) => [id, 0])) };
  for (let subj = 0; subj < subjects; subj++) {
    const trueRng = createRng((seed ^ Math.imul(subj + 1, 0x85ebca6b)) >>> 0);
    const trueIdx = sampleCategorical(priorArr, trueRng());
    for (const strat of strategies) {
      // 同一被试、同一策略下使用同一结果均匀数流（按 subject 固定种子），使比较耦合更公平
      const outcomeRng = createRng((seed ^ Math.imul(subj + 1, 0xc2b2ae35) ^ 0x51ed270b) >>> 0);
      const choiceRng = createRng((seed ^ Math.imul(subj + 1, 0x27d4eb2f) ^ 0x165667b1) >>> 0);
      let p = [...priorArr];
      const used = new Set();
      let sumEig = 0;
      for (let st = 0; st < steps; st++) {
        let spec = null;
        if (strat === 'fixed') {
          spec = specs[st % specs.length];
          const eigRes = expectedInformationGain(posteriorObject(p, states), spec.taskId, { states, outcomes });
          if (eigRes.available) sumEig += eigRes.eig;
        } else {
          let remaining = specs.filter((x) => !used.has(x.taskId));
          if (!remaining.length) { used.clear(); remaining = specs; }
          if (strat === 'eig') {
            const sel = selectNextProbeTask(posteriorObject(p, states), { states, outcomes, tasks: remaining.map((x) => x.taskId), excludeUsed: false });
            if (sel.available) {
              sumEig += sel.eig;
              spec = specs.find((x) => x.taskId === sel.taskId) || remaining[0];
            } else {
              spec = remaining[0];
            }
          } else {
            const pick = Math.floor(choiceRng() * remaining.length);
            spec = remaining[Math.min(remaining.length - 1, pick)];
            const eigRes = expectedInformationGain(posteriorObject(p, states), spec.taskId, { states, outcomes });
            if (eigRes.available) sumEig += eigRes.eig;
          }
        }
        used.add(spec.taskId);
        const u = outcomeRng();
        const oi = sampleCategorical(spec.matrix[trueIdx], u);
        const unnorm = p.map((pi, i) => pi * spec.matrix[i][oi]);
        const sum = unnorm.reduce((a, b) => a + b, 0);
        p = sum > 0 ? unnorm.map((v) => v / sum) : p;
        acc[strat].taskCounts[spec.taskId] = (acc[strat].taskCounts[spec.taskId] || 0) + 1;
      }
      const best = argmaxInfo(p, states);
      if (best.index === trueIdx) acc[strat].correct += 1;
      const h = entropyOfProbArray(p);
      acc[strat].sumFinalH += h;
      acc[strat].sumInfoGain += Math.max(0, priorH - h);
      acc[strat].sumEig += sumEig;
    }
  }
  const out = {};
  for (const s of strategies) {
    const a = acc[s];
    out[s] = {
      accuracy: r6(a.correct / subjects),
      correct: a.correct,
      meanFinalEntropy: r6(a.sumFinalH / subjects),
      meanInfoGain: r6(a.sumInfoGain / subjects),
      meanSelectedEig: r6(a.sumEig / subjects),
      taskCounts: a.taskCounts,
    };
  }
  const roundDelta = (a, b) => ({
    accuracyDelta: r6((out[a]?.accuracy ?? 0) - (out[b]?.accuracy ?? 0)),
    entropyReduction: r6((out[b]?.meanFinalEntropy ?? 0) - (out[a]?.meanFinalEntropy ?? 0)),
  });
  const comparison = {
    eigVsRandom: out.eig && out.random ? roundDelta('eig', 'random') : null,
    eigVsFixed: out.eig && out.fixed ? roundDelta('eig', 'fixed') : null,
    bestAccuracy: Object.keys(out).sort((a, b) => (out[b].accuracy - out[a].accuracy) || (out[a].meanFinalEntropy - out[b].meanFinalEntropy) || (a < b ? -1 : 1))[0] || null,
    bestEntropy: Object.keys(out).sort((a, b) => (out[a].meanFinalEntropy - out[b].meanFinalEntropy) || (out[b].accuracy - out[a].accuracy) || (a < b ? -1 : 1))[0] || null,
  };
  return {
    ...base, available: true, reason: null, prior: posteriorObject(priorArr, states),
    priorEntropy: r12(priorH), taskIds, strategies: out, comparison,
    warnings: priorNorm.warnings || [],
  };
}

/**
 * 主动探测分析包（可离线复算）：从任务步骤日志从初始先验重放 EIG/后验更新，
 * 校验记录的 EIG/后验是否与重算一致（mismatches / replayOk），并生成任务事件时间轴。
 * 输入：{ design?, seed?, prior?, states?, outcomes?, steps:[{taskId, outcome, tStart?, tEnd?, t?, step?, eigBefore?, posteriorAfter?, skipped?}] }
 * 或完整会话导出对象（自动取 activeProbe/steps/log/taskLog）。
 */
export function buildActiveProbeAnalysis(input, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const src = (input && typeof input === 'object' && !Array.isArray(input) ? (input.activeProbe && typeof input.activeProbe === 'object' && !Array.isArray(input.activeProbe) ? input.activeProbe : input) : {});
  const rawSteps = Array.isArray(input) ? input
    : (Array.isArray(src.steps) ? src.steps : (Array.isArray(src.log) ? src.log : (Array.isArray(src.taskLog) ? src.taskLog : [])));
  const states = normalizeStates(o.states || src.states);
  const outcomes = normalizeOutcomes(o.outcomes || src.outcomes);
  const priorInput = o.prior !== undefined ? o.prior : (src.prior !== undefined ? src.prior : null);
  const priorNorm = normalizePosterior(priorInput, { states });
  const base = {
    schema: 'microx-active-probe-analysis', version: 1, available: false, reason: null,
    design: typeof o.design === 'string' ? o.design : (typeof src.design === 'string' ? src.design : 'unknown'),
    seed: Number.isFinite(Number(o.seed)) ? Math.floor(Number(o.seed)) : (Number.isFinite(Number(src.seed)) ? Math.floor(Number(src.seed)) : null),
    states, outcomes, prior: null, steps: [], stepCount: 0, skippedSteps: 0, finalPosterior: null,
    mapState: null, mapProbability: null, finalEntropy: null, priorEntropy: null, entropyReduction: null,
    meanSelectedEig: null, totalInfoGain: null, meanInfoGain: null, usedTaskIds: [],
    taskTimeline: null, recomputed: true, replayOk: null, mismatches: [],
    skipped: [], warnings: [], evidenceLevel: 'synthetic_or_toolchain_only', noAccuracyClaim: true,
    likelihoodSource: ACTIVE_PROBE_LIKELIHOOD_META.source, likelihoodVersion: ACTIVE_PROBE_LIKELIHOOD_META.version,
    likelihoodHash: ACTIVE_PROBE_LIKELIHOOD_META.hash, likelihoodNote: ACTIVE_PROBE_LIKELIHOOD_META.note,
    caveat: '主动探测分析包仅重放任务选择/离散观测/后验更新并校验可复算性；似然表与观测量化均为合成/启发式设定，不代表真实读心、真实准确率、诊断或测谎结论；真实数据验证仍待 ACC-02。',
  };
  if (!priorNorm.available) return { ...base, reason: priorNorm.reason || 'invalid-prior', warnings: priorNorm.warnings || [] };
  if (!rawSteps.length) return { ...base, reason: 'no-steps', prior: priorNorm.posterior, priorEntropy: priorNorm.entropy };
  let p = states.map((s) => Number(priorNorm.posterior[s]));
  const priorEntropy = entropyOfProbArray(p);
  const evaluated = [];
  const timelineEvents = [];
  const usedTaskIds = [];
  const mismatches = [];
  const skipped = [];
  const warnings = [];
  let skippedSteps = 0;
  const mismatchTol = Number.isFinite(Number(o.mismatchTolerance)) ? Math.abs(Number(o.mismatchTolerance)) : 1e-4;
  const pushMismatch = (stepIdx, field, recorded, recomputed) => {
    if (mismatches.length < 200) mismatches.push({ step: stepIdx, field, recorded, recomputed });
  };
  const closeEnough = (a, b) => Math.abs(Number(a) - Number(b)) <= mismatchTol;
  rawSteps.forEach((raw, rawIdx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { skippedSteps += 1; skipped.push({ index: rawIdx, reason: 'invalid-step' }); return; }
    const taskRaw = typeof raw.taskId === 'string' ? raw.taskId : (raw.task && typeof raw.task === 'object' ? raw.task : raw.task);
    const tEnd = Number.isFinite(Number(raw.tEnd ?? raw.endSec ?? raw.t)) ? Number(raw.tEnd ?? raw.endSec ?? raw.t) : null;
    const tStart = Number.isFinite(Number(raw.tStart ?? raw.startSec)) ? Number(raw.tStart ?? raw.startSec) : null;
    const stepNoRaw = Number(raw.step);
    const stepNo = Number.isFinite(stepNoRaw) && stepNoRaw >= 1 ? Math.floor(stepNoRaw) : (evaluated.length + 1);
    // 即便该段被跳过/无效，有合法时间时也写入任务时间轴（标记 skipped），便于复核任务事件
    const stepMarkedSkipped = raw.skipped === true || raw.valid === false || raw.invalid === true;
    if (typeof taskRaw === 'string' && taskRaw && tEnd != null && tEnd >= 0) {
      if (tStart != null && tStart >= 0 && tStart <= tEnd) timelineEvents.push({ taskId: taskRaw, step: stepNo, phase: 'start', t: tStart, ...(stepMarkedSkipped ? { skipped: true } : {}) });
      timelineEvents.push({ taskId: taskRaw, step: stepNo, phase: 'end', t: tEnd, ...(raw.outcome != null ? { outcome: raw.outcome } : {}), ...(stepMarkedSkipped ? { skipped: true } : {}) });
    }
    if (raw.skipped === true || raw.valid === false || raw.invalid === true) { skippedSteps += 1; skipped.push({ index: rawIdx, taskId: typeof taskRaw === 'string' ? taskRaw : null, reason: raw.skipped === true ? 'skipped' : 'invalid' }); return; }
    if (raw.outcome == null) { skippedSteps += 1; skipped.push({ index: rawIdx, taskId: typeof taskRaw === 'string' ? taskRaw : null, reason: 'missing-outcome' }); return; }
    const spec = resolveTaskSpec(taskRaw, states, outcomes, o);
    if (!spec.ok) { skippedSteps += 1; skipped.push({ index: rawIdx, reason: spec.reason }); return; }
    const oi = outcomeIndexFrom(raw.outcome, spec.outcomes);
    if (oi < 0) { skippedSteps += 1; skipped.push({ index: rawIdx, taskId: spec.taskId, reason: 'invalid-outcome' }); return; }
    const eigRes = expectedInformationGain(posteriorObject(p, states), spec.taskId, { states, outcomes: spec.outcomes, likelihoodFloor: o.likelihoodFloor });
    const upd = updateProbePosterior(posteriorObject(p, states), spec.taskId, raw.outcome, { states, outcomes: spec.outcomes, likelihoodFloor: o.likelihoodFloor });
    if (!eigRes.available || !upd.available) { skippedSteps += 1; skipped.push({ index: rawIdx, taskId: spec.taskId, reason: upd.reason || eigRes.reason || 'update-failed' }); return; }
    const pBefore = posteriorObject(p, states);
    // 校验日志中记录值（如果提供）
    const recEig = raw.eigBefore ?? raw.selectedEig ?? raw.eig;
    if (recEig != null && Number.isFinite(Number(recEig)) && !closeEnough(recEig, eigRes.eig)) pushMismatch(rawIdx, 'eigBefore', Number(recEig), eigRes.eig);
    const recEntropyBefore = raw.entropyBefore;
    if (recEntropyBefore != null && Number.isFinite(Number(recEntropyBefore)) && !closeEnough(recEntropyBefore, eigRes.entropyBefore)) pushMismatch(rawIdx, 'entropyBefore', Number(recEntropyBefore), eigRes.entropyBefore);
    if (raw.posteriorAfter && typeof raw.posteriorAfter === 'object') {
      for (const s of states) {
        const rv = Number(raw.posteriorAfter[s]);
        if (Number.isFinite(rv) && !closeEnough(rv, upd.posterior[s])) pushMismatch(rawIdx, `posteriorAfter.${s}`, rv, upd.posterior[s]);
      }
    }
    const recInfoGain = raw.infoGain;
    if (recInfoGain != null && Number.isFinite(Number(recInfoGain)) && !closeEnough(recInfoGain, upd.infoGain)) pushMismatch(rawIdx, 'infoGain', Number(recInfoGain), upd.infoGain);
    evaluated.push({
      rawIndex: rawIdx, step: stepNo, taskId: spec.taskId,
      label: spec.label, labelEn: spec.labelEn, paradigm: spec.paradigm, paradigmEn: spec.paradigmEn,
      outcome: spec.outcomes[oi], outcomeIndex: oi,
      tStart: tStart != null && tStart >= 0 ? r6(tStart) : null, tEnd: tEnd != null && tEnd >= 0 ? r6(tEnd) : null,
      selectedEig: eigRes.eig, entropyBefore: eigRes.entropyBefore, entropyAfter: upd.entropyAfter,
      infoGain: upd.infoGain, predictedProbability: upd.predictedProbability,
      posteriorBefore: pBefore, posteriorAfter: upd.posterior,
    });
    if (!usedTaskIds.includes(spec.taskId)) usedTaskIds.push(spec.taskId);
    p = states.map((s) => Number(upd.posterior[s]));
  });
  const timeline = taskEventsToTimeline(timelineEvents);
  base.taskTimeline = timeline.available ? timeline : { ...timeline, records: [] };
  if (!evaluated.length) {
    return {
      ...base, available: false, reason: 'no-valid-steps', prior: priorNorm.posterior, priorEntropy: r12(priorEntropy),
      skippedSteps, skipped, mismatches, warnings: [...(priorNorm.warnings || []), ...(timeline.warnings || [])],
      usedTaskIds, replayOk: mismatches.length === 0,
    };
  }
  const finalH = entropyOfProbArray(p);
  const best = argmaxInfo(p, states);
  const sumEig = evaluated.reduce((a, s) => a + s.selectedEig, 0);
  const sumGain = evaluated.reduce((a, s) => a + s.infoGain, 0);
  if (skippedSteps) warnings.push({ code: 'steps-skipped', count: skippedSteps, message: `${skippedSteps} 个步骤被跳过（跳过/无效/缺少结果），仅对有效步骤重放` });
  if (mismatches.length) warnings.push({ code: 'replay-mismatch', count: mismatches.length, message: `重放与记录值有 ${mismatches.length} 处不一致（容差 ${mismatchTol}）` });
  if (priorNorm.warnings?.length) warnings.push(...priorNorm.warnings);
  if (timeline.warnings?.length) warnings.push(...timeline.warnings);
  return {
    ...base, available: true, reason: null, prior: posteriorObject(states.map((s) => Number(priorNorm.posterior[s])), states),
    priorEntropy: r12(priorEntropy), steps: evaluated, stepCount: evaluated.length,
    skippedSteps, skipped, finalPosterior: posteriorObject(p, states),
    mapState: best.state, mapProbability: best.probability, finalEntropy: r12(finalH),
    entropyReduction: r12(Math.max(0, priorEntropy - finalH)),
    meanSelectedEig: r12(sumEig / evaluated.length), totalInfoGain: r12(sumGain),
    meanInfoGain: r12(sumGain / evaluated.length), usedTaskIds,
    recomputed: true, replayOk: mismatches.length === 0, mismatches,
    skipped, warnings,
  };
}
