/**
 * fairness.js — EXT-B-06 公平性分层评测（纯函数，无 DOM/外部依赖）
 *
 * 在按受试者评测结果（subjects: [{ subject, TP, FP, FN, precision, recall, f1, durationSec, avgLatencyMs, ... }]）
 * 上按可选 subjectMeta 维度（肤色/眼镜/胡须/年龄段/性别表达/神经多样性）聚合 micro 指标，
 * 标记小样本分组、缺失元数据与可比较分组间的观察差距；不做确证性统计显著性结论，不宣称“无偏/通用”。
 * 第七十一批（EXT-B-06）：可选 inference 开启探索性统计推断——bootstrapGroupF1CI（受试者级 bootstrap
 * 百分位 CI）与 permutationGapTest（双侧受试者标签置换检验），仅在 opts.inference 开启时计算并写入
 * dimensions[dim].inference / inference 汇总；明确标注 exploratoryOnly、未做多重比较校正，不等于统计显著。
 */
export const FAIRNESS_DIMENSIONS = Object.freeze([
  { key: 'skinTone', label: '肤色（Fitzpatrick）', labelEn: 'Skin tone (Fitzpatrick)' },
  { key: 'glasses', label: '眼镜/遮挡', labelEn: 'Glasses / occlusion' },
  { key: 'facialHair', label: '胡须', labelEn: 'Facial hair' },
  { key: 'ageGroup', label: '年龄段', labelEn: 'Age group' },
  { key: 'genderExpression', label: '性别表达', labelEn: 'Gender expression' },
  { key: 'neurodiversity', label: '神经多样性', labelEn: 'Neurodiversity' },
]);

export const FAIRNESS_DEFAULTS = Object.freeze({ minGroupSize: 5, f1GapThreshold: 0.1 });

/** 探索性统计推断默认参数（第七十一批）：仅作描述性/探索性提示，不做确证性显著性结论 */
export const FAIRNESS_INFERENCE_DEFAULTS = Object.freeze({ bootstrap: 300, permutations: 1000, alpha: 0.05, seed: 42 });

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const ratio = (a, b) => (b > 0 ? a / b : 0);
const f1Of = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const clampInt = (v, lo, hi, fallback) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
};
const clampAlpha = (v, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n >= 1) return fallback;
  return n;
};
/** 确定性 LCG（避免依赖外部随机源，保证报告可复现） */
function lcg(seed) {
  let s = (Number(seed) >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function microF1Of(list) {
  const TP = list.reduce((s, x) => s + (Number(x.TP) || 0), 0);
  const FP = list.reduce((s, x) => s + (Number(x.FP) || 0), 0);
  const FN = list.reduce((s, x) => s + (Number(x.FN) || 0), 0);
  return f1Of(ratio(TP, TP + FP), ratio(TP, TP + FN));
}

/**
 * 分组 F1 的受试者级非参数 bootstrap 百分位置信区间（探索性）。
 * 以受试者为重采样单位（组内受试者有放回抽取，再合并 TP/FP/FN 计算 micro F1）；
 * 受试者 < 2 的组返回 insufficientData=true 且 CI 为 null。
 */
export function bootstrapGroupF1CI(subjects, opts = {}) {
  const list = Array.isArray(subjects) ? subjects.filter((s) => s && s.subject != null) : [];
  const resamples = clampInt(opts.bootstrap, 10, 2000, FAIRNESS_INFERENCE_DEFAULTS.bootstrap);
  const alpha = clampAlpha(opts.alpha, FAIRNESS_INFERENCE_DEFAULTS.alpha);
  const seed = Number.isFinite(Number(opts.seed)) ? Math.floor(Number(opts.seed)) : FAIRNESS_INFERENCE_DEFAULTS.seed;
  const observedF1 = microF1Of(list);
  const base = {
    subjects: list.length, resamples, seed, alpha, observedF1: round(observedF1, 4),
    method: 'subject-level nonparametric bootstrap (percentile CI)',
    exploratoryOnly: true,
  };
  if (list.length < 2) {
    return { ...base, resamples: 0, ciLow: null, ciHigh: null, validResamples: 0, insufficientData: true,
      note: '该组受试者 < 2，无法估计受试者级 bootstrap 置信区间（样本不足）。' };
  }
  const rng = lcg((seed ^ 0x9e3779b9) >>> 0);
  const vals = [];
  for (let b = 0; b < resamples; b++) {
    const picked = [];
    for (let i = 0; i < list.length; i++) picked.push(list[Math.floor(rng() * list.length)]);
    vals.push(microF1Of(picked));
  }
  vals.sort((a, b) => a - b);
  const q = (p) => vals[Math.min(vals.length - 1, Math.max(0, Math.ceil(vals.length * p) - 1))];
  return {
    ...base,
    ciLow: round(q(alpha / 2), 4),
    ciHigh: round(q(1 - alpha / 2), 4),
    validResamples: vals.length,
    insufficientData: false,
    note: '受试者级 bootstrap 百分位区间仅反映当前小样本下的抽样波动，未校正多重比较，不等同于确证性统计显著。',
  };
}

/**
 * 两组 F1 差距的双侧受试者标签置换检验（探索性）。
 * 统计量 = |F1(A) − F1(B)|（micro F1，按当前受试者-入选次数合并 TP/FP/FN）；
 * 零分布：合并两组受试者后随机重新分配固定大小的两组标签；p = (1 + exceed) / (permutations + 1)。
 */
export function permutationGapTest(groupA, groupB, opts = {}) {
  const a = Array.isArray(groupA) ? groupA.filter((s) => s && s.subject != null) : [];
  const b = Array.isArray(groupB) ? groupB.filter((s) => s && s.subject != null) : [];
  const permutations = clampInt(opts.permutations, 50, 20000, FAIRNESS_INFERENCE_DEFAULTS.permutations);
  const alpha = clampAlpha(opts.alpha, FAIRNESS_INFERENCE_DEFAULTS.alpha);
  const seed = Number.isFinite(Number(opts.seed)) ? Math.floor(Number(opts.seed)) : FAIRNESS_INFERENCE_DEFAULTS.seed;
  const f1A = microF1Of(a);
  const f1B = microF1Of(b);
  const observedGap = Math.abs(f1A - f1B);
  const base = {
    groupA: { subjects: a.length, f1: round(f1A, 4) },
    groupB: { subjects: b.length, f1: round(f1B, 4) },
    observedGap: round(observedGap, 4),
    permutations, seed, alpha,
    method: 'two-sided subject-label permutation test',
    exploratoryOnly: true,
    multiplicityAdjusted: false,
  };
  if (!a.length || !b.length) {
    return { ...base, permutations: 0, exceed: 0, pValue: null, insufficientData: true,
      note: '任一组无受试者，无法进行置换检验（样本不足）。' };
  }
  const pooled = a.concat(b);
  const nA = a.length;
  const n = pooled.length;
  const rng = lcg((seed ^ 0x85ebca6b) >>> 0);
  let exceed = 0;
  for (let p = 0; p < permutations; p++) {
    const idx = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
    }
    const permA = [];
    const permB = [];
    for (let i = 0; i < n; i++) {
      if (i < nA) permA.push(pooled[idx[i]]); else permB.push(pooled[idx[i]]);
    }
    const d = Math.abs(microF1Of(permA) - microF1Of(permB));
    if (d >= observedGap - 1e-12) exceed += 1;
  }
  const pValue = (1 + exceed) / (permutations + 1);
  return {
    ...base,
    exceed,
    pValue: round(pValue, 4),
    pValueRaw: pValue,
    insufficientData: false,
    note: '标签置换检验为探索性近似（未做多重比较校正、未考虑受试者内事件相关性）；p 值小不代表确证性统计显著或临床/公平性结论。',
  };
}

function valuesOf(raw) {
  const arr = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const v of arr) {
    if (v == null) continue;
    if (typeof v === 'boolean') out.push(v ? 'yes' : 'no');
    else if (typeof v === 'number' && Number.isFinite(v)) out.push(String(v));
    else if (typeof v === 'string' && v.trim()) out.push(v.trim());
  }
  return [...new Set(out)];
}

function summarizeGroup(list, minGroupSize) {
  const TP = list.reduce((s, x) => s + (Number(x.TP) || 0), 0);
  const FP = list.reduce((s, x) => s + (Number(x.FP) || 0), 0);
  const FN = list.reduce((s, x) => s + (Number(x.FN) || 0), 0);
  const p = ratio(TP, TP + FP);
  const r = ratio(TP, TP + FN);
  const durationSec = list.reduce((s, x) => s + (Number(x.durationSec) || 0), 0);
  const f1s = list.map((x) => Number(x.f1) || 0);
  const latency = TP > 0
    ? list.reduce((s, x) => s + (Number(x.avgLatencyMs) || 0) * (Number(x.TP) || 0), 0) / TP
    : avg(list.map((x) => Number(x.avgLatencyMs) || 0));
  const subjects = list.length;
  return {
    subjects,
    subjectIds: list.map((x) => String(x.subject)).sort(),
    labels: TP + FN,
    TP, FP, FN,
    precision: round(p),
    recall: round(r),
    f1: round(f1Of(p, r)),
    macroF1: round(avg(f1s)),
    worstSubjectF1: round(f1s.length ? Math.min(...f1s) : 0),
    falseAlarmsPerMinute: round(ratio(FP, durationSec / 60)),
    avgLatencyMs: round(latency, 1),
    smallSample: subjects < minGroupSize,
  };
}

/**
 * 按 subjectMeta 分层汇总。
 * @param {Array<object>} subjects 按受试者评测结果（至少含 subject/TP/FP/FN/f1/durationSec/avgLatencyMs）
 * @param {Object<string, object>} [subjectMeta] { S01: { skinTone, glasses, facialHair, ageGroup, genderExpression, neurodiversity } }
 * @param {{minGroupSize?:number, f1GapThreshold?:number, inference?:boolean|{bootstrap?:number, permutations?:number, alpha?:number, seed?:number}}} [opts]
 *   inference 开启后（默认关闭，保持既有输出不变）为可比较维度附加探索性统计推断：
 *   各组 F1 的受试者级 bootstrap CI 与最差/最佳组的双侧受试者标签置换检验 p 值（未做多重比较校正）。
 */
export function stratifyFairness(subjects, subjectMeta = {}, opts = {}) {
  const list = Array.isArray(subjects) ? subjects.filter((s) => s && s.subject != null) : [];
  const minGroupSize = Math.max(1, Math.floor(Number(opts.minGroupSize) || FAIRNESS_DEFAULTS.minGroupSize));
  const f1GapThreshold = Number.isFinite(Number(opts.f1GapThreshold))
    ? Math.max(0, Number(opts.f1GapThreshold))
    : FAIRNESS_DEFAULTS.f1GapThreshold;
  const inferenceOpts = opts.inference === true ? {} : (opts.inference && typeof opts.inference === 'object' && !Array.isArray(opts.inference) ? opts.inference : null);
  const inferenceCfg = inferenceOpts ? {
    bootstrap: clampInt(inferenceOpts.bootstrap, 10, 2000, FAIRNESS_INFERENCE_DEFAULTS.bootstrap),
    permutations: clampInt(inferenceOpts.permutations, 50, 20000, FAIRNESS_INFERENCE_DEFAULTS.permutations),
    alpha: clampAlpha(inferenceOpts.alpha, FAIRNESS_INFERENCE_DEFAULTS.alpha),
    seed: Number.isFinite(Number(inferenceOpts.seed)) ? Math.floor(Number(inferenceOpts.seed)) : FAIRNESS_INFERENCE_DEFAULTS.seed,
  } : null;
  let inferencePerformedDimensions = 0;
  const rawMeta = subjectMeta?.subjectMeta && typeof subjectMeta.subjectMeta === 'object' && !Array.isArray(subjectMeta.subjectMeta)
    ? subjectMeta.subjectMeta
    : subjectMeta;
  const metaMap = new Map();
  if (rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)) {
    for (const [k, v] of Object.entries(rawMeta)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) metaMap.set(String(k), v);
    }
  }
  const warnings = [];
  const counts = { smallSample: 0, missingMetadata: 0, observedGap: 0, insufficientGroups: 0, noMetadata: 0 };
  const dimensions = {};
  const evaluated = [];
  const metaSubjects = new Set();
  for (const s of list) {
    const meta = metaMap.get(String(s.subject));
    if (meta && FAIRNESS_DIMENSIONS.some((d) => valuesOf(meta[d.key]).length > 0)) metaSubjects.add(String(s.subject));
  }

  for (const dim of FAIRNESS_DIMENSIONS) {
    const groupMap = new Map();
    const missing = [];
    let withDim = 0;
    for (const s of list) {
      const id = String(s.subject);
      const meta = metaMap.get(id);
      const vals = meta ? valuesOf(meta[dim.key]) : [];
      if (!vals.length) { missing.push(id); continue; }
      withDim += 1;
      for (const v of vals) {
        if (!groupMap.has(v)) groupMap.set(v, []);
        groupMap.get(v).push(s);
      }
    }
    if (!groupMap.size) continue;

    const groups = {};
    const dimWarnings = [];
    for (const value of [...groupMap.keys()].sort()) {
      const g = summarizeGroup(groupMap.get(value), minGroupSize);
      groups[value] = g;
      if (g.smallSample) {
        const w = {
          type: 'small-sample', dimension: dim.key, value, subjects: g.subjects, minGroupSize,
          message: `${dim.key}=${value} 仅 ${g.subjects} 名受试者（< ${minGroupSize}）：样本不足，不对该组下结论`,
        };
        dimWarnings.push(w);
        counts.smallSample += 1;
      }
    }
    if (missing.length && withDim > 0) {
      const w = {
        type: 'missing-metadata', dimension: dim.key, subjects: missing.length, subjectIds: missing,
        message: `${missing.length} 名受试者缺少 ${dim.key} 元数据，已从该维度分组中排除`,
      };
      dimWarnings.push(w);
      counts.missingMetadata += 1;
    }

    const allF1 = Object.values(groups).map((g) => g.f1);
    const observedF1Gap = round((allF1.length ? Math.max(...allF1) - Math.min(...allF1) : 0));
    const adequate = Object.entries(groups).filter(([, g]) => g.subjects >= minGroupSize);
    const comparable = adequate.length >= 2;
    let maxF1Gap = null;
    let gapFlag = false;
    let worstPair = null;
    let bestPair = null;
    if (comparable) {
      const pairs = adequate.slice().sort((a, b) => a[1].f1 - b[1].f1 || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      const worst = pairs[0];
      const best = pairs[pairs.length - 1];
      worstPair = worst;
      bestPair = best;
      maxF1Gap = round(best[1].f1 - worst[1].f1);
      if (maxF1Gap >= f1GapThreshold) {
        gapFlag = true;
        const w = {
          type: 'observed-gap', dimension: dim.key, gap: maxF1Gap, threshold: f1GapThreshold,
          worstGroup: worst[0], bestGroup: best[0], worstF1: worst[1].f1, bestF1: best[1].f1,
          message: `观察到 ${dim.key} 组间 F1 差距 ${maxF1Gap}（${worst[0]} ${worst[1].f1} vs ${best[0]} ${best[1].f1}，阈值 ${f1GapThreshold}）；这是描述性观察，不等于统计显著，需扩大样本并复核失败样例`,
        };
        dimWarnings.push(w);
        counts.observedGap += 1;
      }
    } else {
      const w = {
        type: 'insufficient-groups', dimension: dim.key, adequateGroups: adequate.map(([v]) => v), minGroupSize,
        message: `${dim.key} 满足最小样本量（≥${minGroupSize}）的分组不足 2 组：不做组间差异比较`,
      };
      dimWarnings.push(w);
      counts.insufficientGroups += 1;
    }

    let inference = null;
    if (inferenceCfg) {
      if (comparable) {
        const groupCI = {};
        const adequateSorted = adequate.slice().sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        adequateSorted.forEach(([value], idx) => {
          groupCI[value] = bootstrapGroupF1CI(groupMap.get(value), { ...inferenceCfg, seed: inferenceCfg.seed + idx * 9973 });
        });
        const perm = permutationGapTest(groupMap.get(worstPair[0]), groupMap.get(bestPair[0]), { ...inferenceCfg, seed: inferenceCfg.seed + 7919 });
        const comparisons = (adequate.length * (adequate.length - 1)) / 2;
        inference = {
          performed: true,
          alpha: inferenceCfg.alpha,
          bootstrap: inferenceCfg.bootstrap,
          permutations: inferenceCfg.permutations,
          seed: inferenceCfg.seed,
          ciPercent: Math.round((1 - inferenceCfg.alpha) * 100),
          comparisons,
          multiplicityAdjusted: false,
          exploratoryOnly: true,
          method: 'subject-level bootstrap percentile CI + two-sided subject-label permutation test',
          pair: {
            worstGroup: worstPair[0], bestGroup: bestPair[0],
            worstF1: round(worstPair[1].f1, 4), bestF1: round(bestPair[1].f1, 4),
            observedGap: round(maxF1Gap, 4), pValue: perm.pValue, exceed: perm.exceed,
            permutations: perm.permutations, alpha: inferenceCfg.alpha,
            exploratoryOnly: true, multiplicityAdjusted: false,
          },
          groups: groupCI,
          note: '探索性统计推断（bootstrap 区间与置换检验）未做多重比较校正，仅用于提示复核方向，不等于确证性统计显著，也不得据此宣称“无偏”或“通用”；真实结论需合规多受试者分层数据与预注册分析。',
        };
        inferencePerformedDimensions += 1;
      } else {
        inference = {
          performed: false,
          reason: 'insufficient-groups',
          alpha: inferenceCfg.alpha,
          bootstrap: inferenceCfg.bootstrap,
          permutations: inferenceCfg.permutations,
          seed: inferenceCfg.seed,
          note: '满足最小样本量的分组不足 2 组，未进行探索性统计推断。',
        };
      }
    }

    dimensions[dim.key] = {
      key: dim.key,
      label: dim.label,
      labelEn: dim.labelEn,
      evaluated: true,
      subjectsWithMeta: withDim,
      missingMetadataSubjects: missing,
      groups,
      groupCount: Object.keys(groups).length,
      adequateGroups: adequate.map(([v]) => v).sort(),
      comparable,
      observedF1Gap,
      maxF1Gap,
      gapFlag,
      f1GapThreshold,
      minGroupSize,
      warnings: dimWarnings,
      ...(inference ? { inference } : {}),
    };
    evaluated.push(dim.key);
    warnings.push(...dimWarnings);
  }

  const available = evaluated.length > 0;
  if (!available) {
    const w = {
      type: 'no-metadata',
      message: '未提供可用的 subjectMeta（肤色/眼镜/胡须/年龄段/性别表达/神经多样性）：无法进行公平性分层，不能宣称无偏或通用',
    };
    warnings.push(w);
    counts.noMetadata = 1;
  }
  return {
    schema: 'microx-fairness-report',
    version: 1,
    available,
    dimensionsRequested: FAIRNESS_DIMENSIONS.map((d) => d.key),
    dimensionsEvaluated: evaluated,
    totalSubjects: list.length,
    subjectsWithMeta: metaSubjects.size,
    minGroupSize,
    f1GapThreshold,
    dimensions,
    ...(inferenceCfg ? {
      inference: {
        requested: true,
        performedDimensions: inferencePerformedDimensions,
        bootstrap: inferenceCfg.bootstrap,
        permutations: inferenceCfg.permutations,
        alpha: inferenceCfg.alpha,
        seed: inferenceCfg.seed,
        multiplicityAdjusted: false,
        exploratoryOnly: true,
        caveat: '探索性统计推断仅用于提示复核方向：未做多重比较校正、未建模受试者内事件相关性，小样本或合成数据下不可解释为确证性统计显著，亦不得据此宣称“无偏/通用”。',
      },
    } : {}),
    warnings,
    warningCount: warnings.length,
    counts,
    noGeneralizationClaim: true,
    caveat: '公平性分层仅基于现有 subjectMeta 的描述性统计；小样本、缺失元数据或合成数据不得用于宣称“通用”“无偏”或真实准确率，组间差异也不等于统计显著；真实结论需合规多受试者分层数据与预注册分析（EXT-B-06 / ACC-02）。',
  };
}
