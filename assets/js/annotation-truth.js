/**
 * annotation-truth.js — 候选批次 88（第八十七批）：标注真值建模与上限估计（纯函数，无 DOM/无外部依赖）
 *
 * 目标：先知道“天花板在哪”，避免追不可分噪声；把多数票换成带不确定性的软真值。
 *  - normalizeTruthAnnotations(input, opts)：接受 [{itemId, annotator, label}] 或 { raters:[{id, labels: Map|{itemId:label}}] }，
 *    归一化 true/false/unsure/中文标签或自定义类别（大小写不敏感）；统计 skippedInvalid/skippedUnsure/duplicatesRemoved；
 *  - dawidSkene(input, opts)：Dawid–Skene 类 EM 潜标签聚合（类别先验 + 每标注者混淆矩阵 T[观测][真类]），
 *    输出每条目后验概率/硬标签/熵/边际/冲突标记（softTruth）、每位标注者准确率/与硬真值一致率/标签偏好偏差/混淆矩阵、
 *    多数票对照与模型化上限估计（ceiling：estimatedCeiling=平均最大后验、separableCeiling、disputedFraction 等）、
 *    不可分/冲突样本清单（conflicts，按最大后验升序）。
 *
 * 边界与诚实声明：
 *  - 纯合成/半合成工具链；estimatedCeiling 是**拟合模型下的平均最大后验概率**（软真值可达上限的模型估计），
 *    不是真实准确率、不是实证 human ceiling，也不是诊断/测谎/心理结论；真实上限需独立仲裁/真实标注验证（ACC-02）。
 *  - 标注者数少（2 人）时潜类别模型可能不可辨识；小样本（<minItems）、单一类别观测、无观测、全部 unsure 等退化输入
 *    fail-closed 返回 available:false + reason（不抛错、不扩散 NaN/Infinity）。
 */
import { normalizeAnnotationLabel } from './annotation-agreement.js';

export const ANNOTATION_TRUTH_DEFAULTS = Object.freeze({
  categories: Object.freeze(['true', 'false']),
  maxIter: 500,
  tol: 1e-6,
  priorSmoothing: 0.5,
  confusionSmoothing: 0.5,
  minItems: 5,
  minAnnotators: 2,
  conflictMaxProb: 0.6,
  conflictMargin: 0.2,
  maxConflicts: 100,
});

const round = (v, n = 4) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const clampNum = (v, lo, hi, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
};
const logSumExp = (arr) => {
  let m = -Infinity;
  for (const x of arr) if (x > m) m = x;
  if (!Number.isFinite(m)) return { logSum: -Infinity, max: 0 };
  let s = 0;
  for (const x of arr) s += Math.exp(x - m);
  return { logSum: m + Math.log(s), max: m };
};

function matchCategory(raw, categories) {
  if (raw == null) return '';
  const mapped = normalizeAnnotationLabel(raw);
  if (mapped && categories.includes(mapped)) return mapped;
  const s = String(raw).trim().toLowerCase();
  if (!s) return '';
  if (categories.includes(s)) return s;
  for (const c of categories) if (String(c).toLowerCase() === s) return c;
  return '';
}

/**
 * 归一化标注输入。重复 (itemId, annotator) 保留最后一条并计入 duplicatesRemoved；
 * 不在类别集合的标签计入 skippedUnsure（unsure/不确定）或 skippedInvalid。
 * @param {Array<object>|{raters:Array<{id:string, labels:Map|object}>}} input
 * @param {{categories?:string[]}} [opts]
 */
export function normalizeTruthAnnotations(input, opts = {}) {
  const D = ANNOTATION_TRUTH_DEFAULTS;
  const categories = Array.isArray(opts?.categories) && opts.categories.length ? opts.categories.map(String) : D.categories.slice();
  const map = new Map();
  let rawCount = 0;
  let skippedInvalid = 0;
  let skippedUnsure = 0;
  const push = (itemId, annotator, rawLabel) => {
    rawCount += 1;
    if (itemId == null || itemId === '' || annotator == null || annotator === '') { skippedInvalid += 1; return; }
    const lab = matchCategory(rawLabel, categories);
    if (!lab) {
      const norm = normalizeAnnotationLabel(rawLabel);
      const s = rawLabel == null ? '' : String(rawLabel).trim().toLowerCase();
      if (norm === 'unsure' || s === 'unsure' || s === 'uncertain' || s === '?' || String(rawLabel ?? '').trim() === '不确定') skippedUnsure += 1;
      else skippedInvalid += 1;
      return;
    }
    const key = `${String(itemId)}\u0000${String(annotator)}`;
    map.set(key, { itemId: String(itemId), annotator: String(annotator), label: lab });
  };
  if (Array.isArray(input)) {
    for (const j of input) {
      if (!j || typeof j !== 'object' || Array.isArray(j)) { rawCount += 1; skippedInvalid += 1; continue; }
      push(j.itemId ?? j.item ?? j.id ?? j.eventId ?? j.event_id ?? j.event,
        j.annotator ?? j.rater ?? j.raterId ?? j.annotatorId,
        j.label ?? j.annotation ?? j.value);
    }
  } else if (input && typeof input === 'object' && Array.isArray(input.raters)) {
    for (const r of input.raters) {
      if (!r || typeof r !== 'object') continue;
      const annotator = r.id ?? r.annotator ?? r.name ?? 'rater';
      const labels = r.labels;
      if (labels instanceof Map) {
        for (const [k, v] of labels.entries()) push(k, annotator, v && typeof v === 'object' && !Array.isArray(v) ? (v.label ?? v.annotation ?? v.value) : v);
      } else if (labels && typeof labels === 'object') {
        for (const [k, v] of Object.entries(labels)) push(k, annotator, v && typeof v === 'object' && !Array.isArray(v) ? (v.label ?? v.annotation ?? v.value) : v);
      }
    }
  }
  const observations = [...map.values()].sort((a, b) => a.itemId.localeCompare(b.itemId) || a.annotator.localeCompare(b.annotator));
  const duplicatesRemoved = Math.max(0, (rawCount - skippedInvalid - skippedUnsure) - observations.length);
  const items = new Set(observations.map((o) => o.itemId)).size;
  const annotators = new Set(observations.map((o) => o.annotator)).size;
  return {
    categories, observations, observationsCount: observations.length, items, annotators,
    rawCount, skippedInvalid, skippedUnsure, duplicatesRemoved,
  };
}

/**
 * Dawid–Skene 类潜标签 EM 聚合 + 上限/冲突估计（确定性；空/退化输入 fail-closed）。
 * @param {Array<object>|{raters:Array}} input
 * @param {object} [opts]
 * @returns {object} microx-annotation-truth-model
 */
export function dawidSkene(input, opts = {}) {
  const D = ANNOTATION_TRUTH_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const categories = Array.isArray(o.categories) && o.categories.length ? o.categories.map(String) : D.categories.slice();
  const C = categories.length;
  const maxIter = Math.floor(clampNum(o.maxIter, 1, 10000, D.maxIter));
  const tol = clampNum(o.tol, 1e-12, 0.5, D.tol);
  const priorSmoothing = clampNum(o.priorSmoothing, 0, 100, D.priorSmoothing);
  const confusionSmoothing = clampNum(o.confusionSmoothing, 0, 100, D.confusionSmoothing);
  const minItems = Math.floor(clampNum(o.minItems, 2, 100000, D.minItems));
  const minAnnotators = Math.floor(clampNum(o.minAnnotators, 1, 1000, D.minAnnotators));
  const conflictMaxProb = clampNum(o.conflictMaxProb, 0.5, 1, D.conflictMaxProb);
  const conflictMargin = clampNum(o.conflictMargin, 0, 1, D.conflictMargin);
  const maxConflicts = Math.floor(clampNum(o.maxConflicts, 1, 100000, D.maxConflicts));
  const base = {
    schema: 'microx-annotation-truth-model', version: 1,
    method: 'dawid-skene (EM; categorical latent truth + per-annotator confusion matrices)',
    categories: categories.slice(), evidenceLevel: 'synthetic_or_unlabeled_only', noAccuracyClaim: true,
    note: '潜标签软真值与上限估计是拟合模型下的统计推断，不是真实准确率或实证人类上限；真实上限需独立仲裁与合规真实标注验证（ACC-02）。',
  };
  const unavailable = (reason, norm, extra = {}) => ({
    ...base, available: false, reason,
    items: norm ? norm.items : 0, annotators: norm ? norm.annotators : 0, observations: norm ? norm.observationsCount : 0,
    rawCount: norm ? norm.rawCount : 0, skippedInvalid: norm ? norm.skippedInvalid : 0, skippedUnsure: norm ? norm.skippedUnsure : 0,
    duplicatesRemoved: norm ? norm.duplicatesRemoved : 0,
    converged: false, iterations: 0, priors: null, annotatorProfiles: [], softTruth: [], conflicts: [], conflictsOmitted: 0, ceiling: null,
    warnings: [], ...extra,
  });
  if (C < 2) return unavailable('need-at-least-two-categories', null);
  const norm = normalizeTruthAnnotations(input, { categories });
  if (norm.observationsCount === 0) return unavailable('no-observations', norm);
  if (norm.items < minItems) return unavailable('insufficient-items', norm, { minItems });
  if (norm.annotators < minAnnotators) return unavailable('insufficient-annotators', norm, { minAnnotators });
  const distinctLabels = new Set(norm.observations.map((x) => x.label));
  if (distinctLabels.size < 2) return unavailable('single-class-observations', norm);

  const itemIds = [...new Set(norm.observations.map((x) => x.itemId))].sort();
  const annotatorIds = [...new Set(norm.observations.map((x) => x.annotator))].sort();
  const itemIndex = new Map(itemIds.map((id, i) => [id, i]));
  const annIndex = new Map(annotatorIds.map((id, j) => [id, j]));
  const catIndex = new Map(categories.map((c, k) => [c, k]));
  const N = itemIds.length;
  const K = annotatorIds.length;
  const itemObs = itemIds.map(() => []);
  for (const ob of norm.observations) itemObs[itemIndex.get(ob.itemId)].push({ j: annIndex.get(ob.annotator), y: catIndex.get(ob.label), label: ob.label });
  for (const list of itemObs) list.sort((a, b) => a.j - b.j);

  let priors = new Array(C).fill(1 / C);
  let T = annotatorIds.map(() => {
    const m = Array.from({ length: C }, (_, y) => Array.from({ length: C }, (_, c) => (y === c ? 0.7 : 0.3 / Math.max(1, C - 1))));
    return m;
  });
  let q = itemIds.map(() => new Array(C).fill(1 / C));
  let converged = false;
  let iterations = 0;
  let maxDelta = 0;
  for (let it = 0; it < maxIter; it++) {
    iterations = it + 1;
    // E-step
    const newQ = new Array(N);
    for (let i = 0; i < N; i++) {
      const logp = new Array(C);
      for (let c = 0; c < C; c++) {
        let lp = Math.log(Math.max(priors[c], 1e-12));
        for (const ob of itemObs[i]) lp += Math.log(Math.max(T[ob.j][ob.y][c], 1e-12));
        logp[c] = lp;
      }
      const { logSum } = logSumExp(logp);
      const row = new Array(C);
      for (let c = 0; c < C; c++) row[c] = Math.exp(logp[c] - logSum);
      const s = row.reduce((a, b) => a + b, 0);
      for (let c = 0; c < C; c++) row[c] = s > 0 ? row[c] / s : 1 / C;
      newQ[i] = row;
    }
    maxDelta = 0;
    for (let i = 0; i < N; i++) for (let c = 0; c < C; c++) maxDelta = Math.max(maxDelta, Math.abs(newQ[i][c] - q[i][c]));
    q = newQ;
    // M-step
    const counts = new Array(C).fill(0);
    for (let i = 0; i < N; i++) for (let c = 0; c < C; c++) counts[c] += q[i][c];
    priors = counts.map((x) => (x + priorSmoothing) / (N + priorSmoothing * C));
    const newT = annotatorIds.map(() => Array.from({ length: C }, () => new Array(C).fill(0)));
    const totals = annotatorIds.map(() => new Array(C).fill(0));
    for (let i = 0; i < N; i++) {
      for (const ob of itemObs[i]) {
        for (let c = 0; c < C; c++) {
          newT[ob.j][ob.y][c] += q[i][c];
          totals[ob.j][c] += q[i][c];
        }
      }
    }
    T = annotatorIds.map((_, j) => {
      const m = Array.from({ length: C }, () => new Array(C).fill(0));
      for (let y = 0; y < C; y++) {
        for (let c = 0; c < C; c++) {
          m[y][c] = (newT[j][y][c] + confusionSmoothing) / (totals[j][c] + confusionSmoothing * C);
        }
      }
      return m;
    });
    if (maxDelta < tol) { converged = true; break; }
  }

  // 条目后验/冲突
  const softTruth = [];
  const fullConflicts = [];
  for (let i = 0; i < N; i++) {
    const probs = q[i].map((p) => round(p, 4));
    const order = q[i].map((p, c) => ({ c, p })).sort((a, b) => b.p - a.p || a.c - b.c);
    const hardC = order[0].c;
    const maxProb = order[0].p;
    const second = order[1] ? order[1].p : 0;
    const margin = maxProb - second;
    let entropy = 0;
    for (const p of q[i]) if (p > 0) entropy -= p * Math.log(p);
    const normEntropy = C > 1 ? entropy / Math.log(C) : 0;
    const reasons = [];
    if (maxProb < conflictMaxProb - 1e-12) reasons.push('low-confidence');
    if (margin < conflictMargin - 1e-12) reasons.push('close-margin');
    const disputed = reasons.length > 0;
    const labelCounts = {};
    for (const ob of itemObs[i]) labelCounts[ob.label] = (labelCounts[ob.label] || 0) + 1;
    const entry = {
      itemId: itemIds[i], probabilities: Object.fromEntries(categories.map((cat, c) => [cat, probs[c]])),
      hardLabel: categories[hardC], maxProb: round(maxProb, 4), margin: round(margin, 4),
      entropy: round(normEntropy, 4), disputed, disputeReasons: reasons,
      observations: itemObs[i].length, labels: itemObs[i].map((ob) => ({ annotator: annotatorIds[ob.j], label: ob.label })),
      labelCounts,
    };
    softTruth.push(entry);
    if (disputed) fullConflicts.push({ ...entry, _rawMax: maxProb });
  }
  fullConflicts.sort((a, b) => a._rawMax - b._rawMax || b.margin - a.margin || a.itemId.localeCompare(b.itemId));
  const conflictsOmitted = Math.max(0, fullConflicts.length - maxConflicts);
  const conflicts = fullConflicts.slice(0, maxConflicts).map(({ _rawMax, ...rest }) => rest);

  // 标注者画像
  const annotatorProfiles = annotatorIds.map((id, j) => {
    const obs = [];
    for (let i = 0; i < N; i++) for (const ob of itemObs[i]) if (ob.j === j) obs.push({ i, y: ob.y, label: ob.label });
    const n = obs.length;
    let accSum = 0;
    let hardMatch = 0;
    const labelCounts = Object.fromEntries(categories.map((c) => [c, 0]));
    for (const o2 of obs) {
      accSum += q[o2.i][o2.y];
      const order = q[o2.i].map((p, c) => ({ c, p })).sort((a, b) => b.p - a.p || a.c - b.c);
      if (order[0].c === o2.y) hardMatch += 1;
      labelCounts[o2.label] += 1;
    }
    const labelShares = Object.fromEntries(categories.map((c) => [c, n ? labelCounts[c] / n : 0]));
    let tvd = 0;
    for (let c = 0; c < C; c++) tvd += Math.abs(labelShares[categories[c]] - priors[c]);
    const biasScore = 0.5 * tvd;
    return {
      annotator: id, items: n,
      accuracy: n ? round(accSum / n, 4) : null,
      accuracyVsHardTruth: n ? round(hardMatch / n, 4) : null,
      labelDistribution: Object.fromEntries(categories.map((c) => [c, { count: labelCounts[c], share: round(labelShares[c], 4) }])),
      labelBias: round(biasScore, 4),
      confusion: Object.fromEntries(categories.map((y, yi) => [y, Object.fromEntries(categories.map((c, ci) => [c, round(T[j][yi][ci], 4)]))])),
    };
  });

  // 多数票对照与上限估计
  const majority = { unique: 0, ties: 0, matchHard: 0, posteriorSum: 0 };
  for (let i = 0; i < N; i++) {
    const counts = {};
    for (const ob of itemObs[i]) counts[ob.label] = (counts[ob.label] || 0) + 1;
    const maxCount = Math.max(...Object.values(counts));
    const top = Object.keys(counts).filter((k) => counts[k] === maxCount);
    if (top.length !== 1) { majority.ties += 1; continue; }
    majority.unique += 1;
    const cat = catIndex.get(top[0]);
    const order = q[i].map((p, c) => ({ c, p })).sort((a, b) => b.p - a.p || a.c - b.c);
    if (order[0].c === cat) majority.matchHard += 1;
    majority.posteriorSum += q[i][cat];
  }
  let maxSum = 0;
  let separableSum = 0;
  let separableCount = 0;
  for (let i = 0; i < N; i++) {
    const mx = Math.max(...q[i]);
    maxSum += mx;
    if (!softTruth[i].disputed) { separableSum += mx; separableCount += 1; }
  }
  const estimatedCeiling = N ? maxSum / N : 0;
  const disputedCount = fullConflicts.length;
  const ceiling = {
    estimatedCeiling: round(estimatedCeiling, 4),
    separableCeiling: separableCount ? round(separableSum / separableCount, 4) : null,
    separableFraction: N ? round(separableCount / N, 4) : 0,
    disputedCount, disputedFraction: N ? round(disputedCount / N, 4) : 0,
    majorityVoteCoverage: N ? round(majority.unique / N, 4) : 0,
    majorityVoteMatchHardTruth: majority.unique ? round(majority.matchHard / majority.unique, 4) : null,
    majorityVotePosteriorAccuracy: majority.unique ? round(majority.posteriorSum / majority.unique, 4) : null,
    majorityTies: majority.ties,
    note: 'estimatedCeiling = 平均最大后验概率（Dawid–Skene 拟合模型下软真值可达上限的模型估计），separableCeiling 仅统计未判冲突条目；并非真实准确率或实证人类上限。',
  };

  const warnings = [];
  if (!converged) warnings.push({ code: 'not-converged', iterations: maxIter, maxDelta: round(maxDelta, 8), message: `EM 在 ${maxIter} 次迭代内未收敛（maxDelta=${round(maxDelta, 8)}），结果仅作探索性参考` });
  if (K < 3) warnings.push({ code: 'few-annotators', annotators: K, message: '标注者 <3 人时潜类别与混淆矩阵可能不可辨识（2 人场景仅作探索性参考）' });
  if (N < 20) warnings.push({ code: 'few-items', items: N, message: `条目数 ${N} < 20：软真值与上限估计不稳定，仅作探索性参考` });
  if (disputedCount / N > 0.25) warnings.push({ code: 'many-disputed', disputed: disputedCount, fraction: round(disputedCount / N, 4), message: '冲突/不可分条目占比 >25%：说明标注噪声或类别歧义显著，应仲裁或补充标注而非追求更高拟合' });
  if (conflictsOmitted > 0) warnings.push({ code: 'conflicts-truncated', omitted: conflictsOmitted, message: `冲突条目超过 maxConflicts=${maxConflicts}，仅保留最不确定的 ${maxConflicts} 条` });

  return {
    ...base,
    available: true,
    converged,
    iterations,
    maxDelta: round(maxDelta, 8),
    items: N,
    annotators: K,
    observations: norm.observationsCount,
    rawCount: norm.rawCount,
    skippedInvalid: norm.skippedInvalid,
    skippedUnsure: norm.skippedUnsure,
    duplicatesRemoved: norm.duplicatesRemoved,
    priors: Object.fromEntries(categories.map((c, k) => [c, round(priors[k], 4)])),
    annotatorProfiles,
    softTruth,
    conflicts,
    conflictsOmitted,
    ceiling,
    warnings,
  };
}
