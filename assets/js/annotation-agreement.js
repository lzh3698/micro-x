/**
 * annotation-agreement.js — EXT-B-01 / ACC-12：标注一致性统计（纯函数，无 DOM/外部依赖）
 *
 * 第七十三批（2026-12-24）新增：
 *  - normalizeAnnotationLabel(raw)：标注值归一化（真/假/不确定、true/false/unsure、是/否 等）；
 *  - interpretKappa(k)：Landis & Koch 区间解释（仅描述性，不是显著性检验）；
 *  - cohenKappa(pairs)：双标注者 Cohen's κ（观察/期望一致率、类别计数）；
 *  - bootstrapKappaCI(pairs, opts)：按条目重采样的非参数 bootstrap 百分位区间（确定性 LCG）；
 *  - fleissKappa(itemRatings, opts)：多标注者 Fleiss' κ（完整条目、固定标注者数；不完整条目排除并计数）；
 *  - summarizeAgreement(raters, opts)：多标注者汇总（两两 Cohen κ + CI、Fleiss κ、共识/分歧计数、小样本与 κ 悖论提示）。
 *
 * 边界：一致性统计只描述标注者之间的一致性，不是微表情/情绪识别准确率或临床/测谎真值；
 *       κ 受类别患病率与边际分布影响（可偏低甚至出现“高一致率低 κ”的 κ 悖论），须同时报告
 *       原始计数、置信区间与仲裁流程；真实标注一致性结论仍待合规真实数据（ACC-02）。
 */
export const ANNOTATION_AGREEMENT_DEFAULTS = Object.freeze({
  categories: Object.freeze(['true', 'false', 'unsure']),
  bootstrap: 300,
  alpha: 0.05,
  seed: 42,
  minCommonItems: 20,
  maxResamples: 2000,
});

const LABEL_MAP = Object.freeze({
  '真': 'true', 'true': 'true', 'yes': 'true', '是': 'true', 't': 'true', '1': 'true',
  '假': 'false', 'false': 'false', 'no': 'false', '否': 'false', 'f': 'false', '0': 'false',
  '不确定': 'unsure', 'unsure': 'unsure', 'uncertain': 'unsure', '?': 'unsure',
});

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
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

function lcg(seed) {
  let s = (Number(seed) >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 标注值归一化：无法识别返回空串（调用方丢弃该条并计入无效计数） */
export function normalizeAnnotationLabel(raw) {
  if (raw == null) return '';
  const s = String(raw).trim().toLowerCase();
  return LABEL_MAP[s] || '';
}

/** Landis & Koch 解释区间（仅描述性文字） */
export function interpretKappa(k) {
  if (!Number.isFinite(Number(k))) return '无法计算（无有效标注）';
  const v = Number(k);
  if (v < 0) return '差（<0）';
  if (v < 0.2) return '轻微（0–0.2）';
  if (v < 0.4) return '一般（0.2–0.4）';
  if (v < 0.6) return '中等（0.4–0.6）';
  if (v < 0.8) return '较强（0.6–0.8）';
  return '很强（0.8–1）';
}

function normalizePairs(pairs, categories) {
  const cats = new Set(categories);
  const out = [];
  for (const p of Array.isArray(pairs) ? pairs : []) {
    const aRaw = Array.isArray(p) ? p[0] : (p && typeof p === 'object' ? (p.a ?? p.raterA ?? p.x) : null);
    const bRaw = Array.isArray(p) ? p[1] : (p && typeof p === 'object' ? (p.b ?? p.raterB ?? p.y) : null);
    const a = normalizeAnnotationLabel(aRaw);
    const b = normalizeAnnotationLabel(bRaw);
    if (!a || !b || !cats.has(a) || !cats.has(b)) continue;
    out.push([a, b]);
  }
  return out;
}

/**
 * 双标注者 Cohen's κ。
 * @param {Array<[string,string]|{a:string,b:string}>} pairs
 * @param {{categories?:string[]}} [opts]
 */
export function cohenKappa(pairs, opts = {}) {
  const categories = Array.isArray(opts.categories) && opts.categories.length ? opts.categories.slice() : ANNOTATION_AGREEMENT_DEFAULTS.categories.slice();
  const rows = normalizePairs(pairs, categories);
  const n = rows.length;
  const countsA = Object.fromEntries(categories.map((c) => [c, 0]));
  const countsB = Object.fromEntries(categories.map((c) => [c, 0]));
  let agree = 0;
  for (const [a, b] of rows) {
    if (a === b) agree += 1;
    countsA[a] += 1;
    countsB[b] += 1;
  }
  if (!n) {
    return { available: false, n: 0, observedAgreement: 0, expectedAgreement: 0, cohensKappa: null, interpretation: interpretKappa(NaN), countsA, countsB };
  }
  const po = agree / n;
  const pe = categories.reduce((s, c) => s + (countsA[c] / n) * (countsB[c] / n), 0);
  const kappa = pe >= 1 ? 1 : (po - pe) / (1 - pe);
  return {
    available: true,
    n,
    observedAgreement: round(po),
    expectedAgreement: round(pe),
    cohensKappa: round(kappa),
    cohensKappaRaw: kappa,
    interpretation: interpretKappa(kappa),
    countsA,
    countsB,
  };
}

/**
 * Cohen's κ 的条目级 bootstrap 百分位置信区间（探索性；确定性 LCG）。
 * 条目数 <2 返回 available=false 与 null 边界。
 */
export function bootstrapKappaCI(pairs, opts = {}) {
  const D = ANNOTATION_AGREEMENT_DEFAULTS;
  const categories = Array.isArray(opts.categories) && opts.categories.length ? opts.categories.slice() : D.categories.slice();
  const rows = normalizePairs(pairs, categories);
  const n = rows.length;
  const resamples = clampInt(opts.bootstrap, 10, D.maxResamples, D.bootstrap);
  const alpha = clampAlpha(opts.alpha, D.alpha);
  const seed = Number.isFinite(Number(opts.seed)) ? Math.floor(Number(opts.seed)) : D.seed;
  const ciPercent = Math.round((1 - alpha) * 100);
  const base = { n, resamples, seed, alpha, ciPercent, method: 'item-level nonparametric bootstrap (percentile CI)', exploratoryOnly: true };
  if (n < 2) {
    return { ...base, available: false, resamples: 0, cohensKappa: n ? cohenKappa(rows, { categories }).cohensKappa : null, ciLow: null, ciHigh: null, validResamples: 0, note: '共同标注条目 < 2，无法估计 bootstrap 置信区间（样本不足）。' };
  }
  const kObs = cohenKappa(rows, { categories }).cohensKappaRaw;
  const rng = lcg((seed ^ 0x9e3779b9) >>> 0);
  const vals = [];
  for (let b = 0; b < resamples; b++) {
    const sample = [];
    for (let i = 0; i < n; i++) sample.push(rows[Math.floor(rng() * n)]);
    const k = cohenKappa(sample, { categories }).cohensKappaRaw;
    if (Number.isFinite(k)) vals.push(k);
  }
  vals.sort((a, b) => a - b);
  const q = (p) => vals[Math.min(vals.length - 1, Math.max(0, Math.ceil(vals.length * p) - 1))];
  return {
    ...base,
    available: true,
    cohensKappa: round(kObs),
    ciLow: round(q(alpha / 2)),
    ciHigh: round(q(1 - alpha / 2)),
    validResamples: vals.length,
    note: '条目级 bootstrap 百分位区间仅反映当前小样本下的抽样波动；κ 受类别患病率/边际分布影响，区间未校正多重比较，仅作描述性参考。',
  };
}

/**
 * 多标注者 Fleiss' κ（名义类别）。
 * @param {Array<Array<string>|{ratings:string[]}>} itemRatings 每个条目的标注数组（可含未标注者省略）
 * @param {{categories?:string[], minItems?:number}} [opts]
 * @returns 仅使用“标注者数等于最大标注者数 r”的完整条目；不完整/空条目计入 excludedIncomplete。
 */
export function fleissKappa(itemRatings, opts = {}) {
  const D = ANNOTATION_AGREEMENT_DEFAULTS;
  const categories = Array.isArray(opts.categories) && opts.categories.length ? opts.categories.slice() : D.categories.slice();
  const cats = new Set(categories);
  const list = Array.isArray(itemRatings) ? itemRatings : [];
  const normalized = list.map((item) => {
    const raw = Array.isArray(item) ? item : (item && typeof item === 'object' && Array.isArray(item.ratings) ? item.ratings : []);
    return raw.map(normalizeAnnotationLabel).filter((v) => v && cats.has(v));
  });
  const rMax = normalized.reduce((m, arr) => Math.max(m, arr.length), 0);
  const minItems = Math.max(2, clampInt(opts.minItems, 2, 100000, 2));
  if (rMax < 2) {
    return { available: false, reason: 'insufficient-raters', items: 0, excludedIncomplete: normalized.length, raters: rMax, categories, observedAgreement: 0, expectedAgreement: 0, fleissKappa: null, interpretation: interpretKappa(NaN) };
  }
  const complete = normalized.filter((arr) => arr.length === rMax);
  const excludedIncomplete = normalized.length - complete.length;
  if (complete.length < minItems) {
    return { available: false, reason: 'insufficient-complete-items', items: complete.length, excludedIncomplete, raters: rMax, categories, observedAgreement: 0, expectedAgreement: 0, fleissKappa: null, interpretation: interpretKappa(NaN) };
  }
  const totals = Object.fromEntries(categories.map((c) => [c, 0]));
  let pSum = 0;
  for (const arr of complete) {
    const counts = Object.fromEntries(categories.map((c) => [c, 0]));
    for (const v of arr) counts[v] += 1;
    let sq = 0;
    for (const c of categories) {
      totals[c] += counts[c];
      sq += counts[c] * (counts[c] - 1);
    }
    pSum += sq / (rMax * (rMax - 1));
  }
  const N = complete.length;
  const pBar = pSum / N;
  const denom = N * rMax;
  const props = Object.fromEntries(categories.map((c) => [c, totals[c] / denom]));
  const pE = categories.reduce((s, c) => s + props[c] * props[c], 0);
  const kappa = pE >= 1 ? 1 : (pBar - pE) / (1 - pE);
  return {
    available: true,
    items: N,
    excludedIncomplete,
    raters: rMax,
    categories,
    categoryProportions: Object.fromEntries(categories.map((c) => [c, round(props[c], 4)])),
    observedAgreement: round(pBar),
    expectedAgreement: round(pE),
    fleissKappa: round(kappa),
    fleissKappaRaw: kappa,
    interpretation: interpretKappa(kappa),
    note: 'Fleiss κ 假设固定标注者数且条目完整：仅使用标注者数为 r 的完整条目，不完整条目已排除并计数；结果为描述性一致性，不是准确率。',
  };
}

function mapFrom(labels) {
  const out = new Map();
  let droppedInvalid = 0;
  if (labels instanceof Map) {
    for (const [id, raw] of labels.entries()) {
      if (id == null || String(id).trim() === '') continue;
      const v = normalizeAnnotationLabel(raw);
      if (!v) { droppedInvalid += 1; continue; }
      out.set(String(id).trim(), v);
    }
  } else if (labels && typeof labels === 'object' && !Array.isArray(labels)) {
    for (const [id, raw] of Object.entries(labels)) {
      if (String(id).trim() === '') continue;
      const v = normalizeAnnotationLabel(raw);
      if (!v) { droppedInvalid += 1; continue; }
      out.set(String(id).trim(), v);
    }
  }
  return { map: out, droppedInvalid };
}

/**
 * 多标注者一致性汇总：两两 Cohen's κ（含 bootstrap CI）、Fleiss' κ、共识/分歧计数与提示。
 * @param {Array<{id?:string,name?:string,labels:Map<string,string>|Object<string,string>}>} raters
 * @param {{bootstrap?:number,alpha?:number,seed?:number,minCommonItems?:number,categories?:string[]}} [opts]
 */
export function summarizeAgreement(raters, opts = {}) {
  const D = ANNOTATION_AGREEMENT_DEFAULTS;
  const list = Array.isArray(raters) ? raters.filter((r) => r && typeof r === 'object') : [];
  const categories = Array.isArray(opts.categories) && opts.categories.length ? opts.categories.slice() : D.categories.slice();
  const bootstrap = clampInt(opts.bootstrap, 10, D.maxResamples, D.bootstrap);
  const alpha = clampAlpha(opts.alpha, D.alpha);
  const seed = Number.isFinite(Number(opts.seed)) ? Math.floor(Number(opts.seed)) : D.seed;
  const minCommonItems = Math.max(1, clampInt(opts.minCommonItems, 1, 100000, D.minCommonItems));
  const prepared = list.map((r, i) => {
    const id = String(r.id ?? r.name ?? `rater${i + 1}`);
    const { map, droppedInvalid } = mapFrom(r.labels);
    return { id, map, droppedInvalid };
  });
  const ratersOut = prepared.map((r) => {
    const counts = Object.fromEntries(categories.map((c) => [c, 0]));
    for (const v of r.map.values()) counts[v] += 1;
    return { id: r.id, items: r.map.size, droppedInvalid: r.droppedInvalid, counts };
  });

  const pairwise = [];
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const A = prepared[i], B = prepared[j];
      const ids = [...A.map.keys()].filter((id) => B.map.has(id)).sort();
      const pairs = ids.map((id) => [A.map.get(id), B.map.get(id)]);
      const stat = cohenKappa(pairs, { categories });
      const ci = bootstrapKappaCI(pairs, { categories, bootstrap, alpha, seed: seed + i * 9973 + j * 101 });
      pairwise.push({
        raterA: A.id,
        raterB: B.id,
        n: stat.n,
        observedAgreement: stat.observedAgreement,
        expectedAgreement: stat.expectedAgreement,
        cohensKappa: stat.cohensKappa,
        interpretation: stat.interpretation,
        countsA: stat.countsA,
        countsB: stat.countsB,
        ci,
      });
    }
  }

  const allIds = new Set();
  for (const r of prepared) for (const id of r.map.keys()) allIds.add(id);
  const sortedIds = [...allIds].sort();
  let complete = 0;
  let ratedByAtLeastTwo = 0;
  let unanimous = 0;
  let majority = 0;
  let tie = 0;
  let droppedAll = 0;
  const distribution = Object.fromEntries(categories.map((c) => [c, 0]));
  const fleissInput = [];
  for (const id of sortedIds) {
    const votes = [];
    for (const r of prepared) {
      if (r.map.has(id)) votes.push(r.map.get(id));
    }
    if (votes.length === prepared.length) complete += 1;
    if (votes.length >= 2) ratedByAtLeastTwo += 1;
    else { droppedAll += 1; continue; }
    fleissInput.push(votes);
    const counts = Object.fromEntries(categories.map((c) => [c, 0]));
    for (const v of votes) counts[v] += 1;
    const max = Math.max(...categories.map((c) => counts[c]));
    const top = categories.filter((c) => counts[c] === max);
    if (top.length > 1) {
      tie += 1;
    } else {
      majority += 1;
      distribution[top[0]] += 1;
      if (counts[top[0]] === votes.length) unanimous += 1;
    }
  }
  const fleiss = fleissKappa(fleissInput, { categories, minItems: 2 });

  const warnings = [];
  const smallPairs = pairwise.filter((p) => p.n < minCommonItems);
  if (smallPairs.length) {
    warnings.push({
      type: 'small-common-items',
      raters: smallPairs.map((p) => `${p.raterA}–${p.raterB}`),
      minN: Math.min(...smallPairs.map((p) => p.n)),
      threshold: minCommonItems,
      message: `两两共同标注条目不足 ${minCommonItems} 条（最少 ${Math.min(...smallPairs.map((p) => p.n))} 条）：κ 与置信区间不稳定，仅作描述性参考，不能据此宣称标注可靠`,
    });
  }
  const paradoxPairs = pairwise.filter((p) => p.n >= 2 && p.observedAgreement >= 0.8 && p.expectedAgreement >= 0.8 && p.cohensKappa != null && p.cohensKappa < 0.4);
  if (paradoxPairs.length) {
    warnings.push({
      type: 'kappa-paradox-suspected',
      raters: paradoxPairs.map((p) => `${p.raterA}–${p.raterB}`),
      message: '观察到较高一致率/期望一致率但 κ 偏低：可能存在类别患病率或边际分布偏倚（κ 悖论），请结合原始计数与置信区间解读，勿只看 κ 数值',
    });
  }
  if (tie > 0) {
    warnings.push({
      type: 'consensus-ties',
      items: tie,
      message: `${tie} 个条目多数票并列（如两位标注者意见相反）：需仲裁或第三方标注，不应自动视为共识`,
    });
  }
  if (!fleiss.available) {
    warnings.push({
      type: 'fleiss-unavailable',
      reason: fleiss.reason,
      items: fleiss.items,
      message: fleiss.reason === 'insufficient-raters'
        ? '条目标注者数不足（<2）：无法计算 Fleiss κ'
        : `标注者数为 ${fleiss.raters ?? 0} 的完整条目不足 2 条（已排除不完整条目 ${fleiss.excludedIncomplete} 条）：无法计算 Fleiss κ`,
    });
  }

  return {
    schema: 'microx-annotation-agreement',
    version: 1,
    raterCount: prepared.length,
    raters: ratersOut,
    categories,
    items: {
      union: sortedIds.length,
      complete,
      incomplete: sortedIds.length - complete,
      ratedByAtLeastTwo,
      ratedByFewerThanTwo: droppedAll,
    },
    pairwise,
    fleiss,
    consensus: {
      items: majority + tie,
      unanimous,
      majority,
      tie,
      distribution,
      unanimousFraction: majority + tie > 0 ? round(unanimous / (majority + tie), 3) : 0,
    },
    warnings,
    warningCount: warnings.length,
    config: { bootstrap, alpha, seed, minCommonItems, categories },
    noAccuracyClaim: true,
    caveat: '标注一致性统计仅描述标注者之间的一致性，不是微表情/情绪识别准确率或临床/测谎真值；κ 受类别患病率与边际分布影响，需同时报告原始计数、置信区间与仲裁流程；真实标注一致性结论待合规真实数据（ACC-02 / EXT-B-01）。',
  };
}
