/**
 * validation-stats.js — 批次 83（第八十二批）：算法改动 A/B 受试者级配对统计门禁（纯函数，无 DOM）
 *
 * 目的：任何“精度改进”必须证明不是随机波动——同一冻结评测划分上对 baseline 与 candidate
 * 两份按受试者报告配对，计算逐指标差值 Δ（candidate − baseline）、受试者级配对 bootstrap 百分位 CI、
 * 配对符号翻转置换检验（双侧）p 值、Holm/BH 多重比较校正与 improved / not-proven / regressed 判定。
 *
 * 边界：
 *  - 仅反映当前配对受试者样本下的抽样波动；受试者数少（默认 <3 警告，<2 不可用）时区间与 p 值极不稳定；
 *  - 置换检验在配对受试者 ≤12 时精确枚举 2^n 个符号翻转（p 最小 2/2^n，n=5 时无法达到 0.05），>12 时用确定性 Monte Carlo；
 *  - 多重比较校正覆盖本次比较的所有有效指标（默认 Holm；可选 BH 探索性 FDR）；
 *  - 合成夹具仅验证统计工具链，不代表真实泛化/准确率/公平性结论；不得用调参后的同一测试集反复比较宣称显著（真实数据仍待 ACC-02）。
 */
export const AB_STATS_DEFAULTS = Object.freeze({
  bootstrap: 1000,
  permutations: 2000,
  alpha: 0.05,
  seed: 42,
  minSubjects: 3,
  exactPermutationMaxN: 12,
  maxBootstrap: 5000,
  maxPermutations: 20000,
});

const round = (v, n = 4) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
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
const finiteSeed = (v, fallback) => (Number.isFinite(Number(v)) ? Math.floor(Number(v)) : fallback);
const qSorted = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];

function lcg(seed) {
  let s = (Number(seed) >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const finiteDiffs = (diffs) => {
  const raw = Array.isArray(diffs) ? diffs : [];
  const list = raw.map((x) => Number(x)).filter(Number.isFinite);
  return { list, skipped: raw.length - list.length };
};

/**
 * 配对差值的受试者级 bootstrap 百分位 CI（对差值的均值重采样）。
 * 非有限差值被忽略并计入 skipped；配对 <2 返回 available:false。
 * @param {number[]} diffs candidate − baseline 的逐受试者差值
 * @param {{bootstrap?:number, alpha?:number, seed?:number}} [opts]
 */
export function pairedBootstrapCI(diffs, opts = {}) {
  const D = AB_STATS_DEFAULTS;
  const resamples = clampInt(opts?.bootstrap, 10, D.maxBootstrap, D.bootstrap);
  const alpha = clampAlpha(opts?.alpha, D.alpha);
  const seed = finiteSeed(opts?.seed, D.seed);
  const ciPercent = Math.round((1 - alpha) * 100);
  const { list, skipped } = finiteDiffs(diffs);
  const n = list.length;
  const base = {
    n, skipped, resamples, seed, alpha, ciPercent,
    method: 'subject-level paired bootstrap (percentile CI, mean difference)',
    exploratoryOnly: true,
  };
  if (n < 2) {
    return {
      ...base, available: false, reason: 'insufficient-pairs', resamples: 0,
      estimate: n ? round(list[0]) : 0, ciLow: null, ciHigh: null,
    };
  }
  const point = mean(list);
  const rng = lcg((seed ^ 0x9e3779b9) >>> 0);
  const boots = new Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += list[Math.floor(rng() * n)];
    boots[b] = s / n;
  }
  boots.sort((a, b) => a - b);
  return {
    ...base, available: true,
    estimate: round(point), ciLow: round(qSorted(boots, alpha / 2)), ciHigh: round(qSorted(boots, 1 - alpha / 2)),
  };
}

/**
 * 配对符号翻转置换检验（双侧，H0：差值分布关于 0 对称；统计量 = 差值均值）。
 * 配对 n ≤ exactPermutationMaxN（默认 12）时精确枚举全部 2^n 种符号翻转；否则确定性 Monte Carlo（+1 校正）。
 * @param {number[]} diffs candidate − baseline 的逐受试者差值
 * @param {{permutations?:number, alpha?:number, seed?:number, exactMaxN?:number}} [opts]
 */
export function pairedPermutationTest(diffs, opts = {}) {
  const D = AB_STATS_DEFAULTS;
  const permutations = clampInt(opts?.permutations, 50, D.maxPermutations, D.permutations);
  const alpha = clampAlpha(opts?.alpha, D.alpha);
  const seed = finiteSeed(opts?.seed, D.seed);
  const maxExact = clampInt(opts?.exactMaxN, 1, 16, D.exactPermutationMaxN);
  const { list, skipped } = finiteDiffs(diffs);
  const n = list.length;
  const base = {
    n, skipped, alpha, permutations, seed,
    method: 'subject-level paired sign-flip permutation test (two-sided)',
    exploratoryOnly: true,
  };
  if (n < 1) {
    return { ...base, available: false, reason: 'no-pairs', observed: 0, pValue: null, exact: false };
  }
  const obs = mean(list);
  const threshold = Math.abs(obs) - 1e-12;
  if (n <= maxExact) {
    const total = 1 << n;
    let exceed = 0;
    for (let mask = 0; mask < total; mask++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += (mask & (1 << i)) ? -list[i] : list[i];
      if (Math.abs(s / n) >= threshold) exceed += 1;
    }
    return { ...base, available: true, exact: true, observed: round(obs), pValue: round(exceed / total, 6), exceed, total };
  }
  const rng = lcg((seed ^ 0x85ebca6b) >>> 0);
  let exceed = 0;
  for (let b = 0; b < permutations; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += rng() < 0.5 ? -list[i] : list[i];
    if (Math.abs(s / n) >= threshold) exceed += 1;
  }
  return {
    ...base, available: true, exact: false, observed: round(obs),
    pValue: round((exceed + 1) / (permutations + 1), 6), exceed, total: permutations,
  };
}

/**
 * 通用配对统计推断：pairs = [{subject, a, b}]（a=baseline，b=candidate），diffFn(rows) 返回差值统计量
 * （如 pooled microF1 差、pooled FAR 差或均值差）；对受试者做配对重采样/符号翻转（翻转即交换 a/b）。
 * @param {Array<{subject:string,a:object,b:object}>} pairs
 * @param {(rows:Array<{subject:string,a:object,b:object}>)=>number} diffFn
 * @param {{bootstrap?:number, permutations?:number, alpha?:number, seed?:number, exactMaxN?:number}} [opts]
 */
export function pairedStatisticTest(pairs, diffFn, opts = {}) {
  const D = AB_STATS_DEFAULTS;
  const resamples = clampInt(opts?.bootstrap, 10, D.maxBootstrap, D.bootstrap);
  const permutations = clampInt(opts?.permutations, 50, D.maxPermutations, D.permutations);
  const alpha = clampAlpha(opts?.alpha, D.alpha);
  const seed = finiteSeed(opts?.seed, D.seed);
  const maxExact = clampInt(opts?.exactMaxN, 1, 16, D.exactPermutationMaxN);
  const ciPercent = Math.round((1 - alpha) * 100);
  const list = Array.isArray(pairs) ? pairs.filter((p) => p && typeof p === 'object' && p.a && p.b) : [];
  const n = list.length;
  const base = {
    n, bootstrap: resamples, permutations, alpha, seed, ciPercent,
    method: {
      estimate: 'paired difference statistic (candidate − baseline)',
      ci: 'subject-level paired bootstrap (percentile CI)',
      test: 'subject-level paired sign-flip permutation test (two-sided)',
    },
    exploratoryOnly: true,
  };
  if (typeof diffFn !== 'function') {
    return { ...base, available: false, reason: 'invalid-diff-fn', estimate: null, ciLow: null, ciHigh: null, pValue: null, exact: false };
  }
  if (n < 2) {
    const only = n === 1 ? Number(diffFn(list)) : null;
    return {
      ...base, available: false, reason: 'insufficient-pairs', estimate: Number.isFinite(only) ? round(only) : null,
      ciLow: null, ciHigh: null, pValue: null, exact: false,
    };
  }
  const observed = Number(diffFn(list));
  if (!Number.isFinite(observed)) {
    return { ...base, available: false, reason: 'non-finite-statistic', estimate: null, ciLow: null, ciHigh: null, pValue: null, exact: false };
  }
  // 受试者级配对 bootstrap：同一重采样下标集同时作用于两条件（保持配对）
  const rngB = lcg((seed ^ 0x9e3779b9) >>> 0);
  const boots = [];
  for (let b = 0; b < resamples; b++) {
    const picked = new Array(n);
    for (let i = 0; i < n; i++) picked[i] = list[Math.floor(rngB() * n)];
    const val = Number(diffFn(picked));
    if (Number.isFinite(val)) boots.push(val);
  }
  if (boots.length < Math.max(10, Math.floor(resamples / 2))) {
    return { ...base, available: false, reason: 'non-finite-bootstrap', estimate: round(observed), ciLow: null, ciHigh: null, pValue: null, exact: false };
  }
  boots.sort((a, b) => a - b);
  const ciLow = qSorted(boots, alpha / 2);
  const ciHigh = qSorted(boots, 1 - alpha / 2);
  const threshold = Math.abs(observed) - 1e-12;
  let pValue;
  let exact = false;
  let exceed = 0;
  let total = 0;
  if (n <= maxExact) {
    exact = true;
    total = 1 << n;
    for (let mask = 0; mask < total; mask++) {
      const flipped = new Array(n);
      for (let i = 0; i < n; i++) {
        const p = list[i];
        flipped[i] = (mask & (1 << i)) ? { subject: p.subject, a: p.b, b: p.a } : p;
      }
      const val = Number(diffFn(flipped));
      if (Number.isFinite(val) && Math.abs(val) >= threshold) exceed += 1;
    }
    pValue = exceed / total;
  } else {
    const rngP = lcg((seed ^ 0x85ebca6b) >>> 0);
    total = permutations;
    for (let b = 0; b < permutations; b++) {
      const flipped = new Array(n);
      for (let i = 0; i < n; i++) {
        const p = list[i];
        flipped[i] = rngP() < 0.5 ? { subject: p.subject, a: p.b, b: p.a } : p;
      }
      const val = Number(diffFn(flipped));
      if (Number.isFinite(val) && Math.abs(val) >= threshold) exceed += 1;
    }
    pValue = (exceed + 1) / (permutations + 1);
  }
  return {
    ...base, available: true, exact,
    estimate: round(observed), ciLow: round(ciLow), ciHigh: round(ciHigh),
    pValue: round(pValue, 6), exceed, total,
  };
}

/**
 * 多重比较校正（保持输入顺序）：Holm–Bonferroni（FWER，默认）或 Benjamini–Hochberg（探索性 FDR）。
 * 非有限/越界 p 值按 1 处理（fail-closed）；空输入返回空数组。
 * @param {number[]} pValues
 * @param {{method?:'holm'|'bh', alpha?:number}} [opts]
 */
export function adjustPValues(pValues, opts = {}) {
  const D = AB_STATS_DEFAULTS;
  const methodKey = opts?.method === 'bh' ? 'bh' : 'holm';
  const alpha = clampAlpha(opts?.alpha, D.alpha);
  const raw = Array.isArray(pValues) ? pValues : [];
  const list = raw.map((p) => {
    const x = Number(p);
    return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 1;
  });
  const m = list.length;
  const order = list.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p || a.i - b.i);
  const adjusted = new Array(m).fill(1);
  if (methodKey === 'holm') {
    let prev = 0;
    for (let rank = 0; rank < m; rank++) {
      const { p, i } = order[rank];
      const val = Math.min(1, Math.max(prev, p * (m - rank)));
      adjusted[i] = val;
      prev = val;
    }
  } else {
    let next = 1;
    for (let rank = m - 1; rank >= 0; rank--) {
      const { p, i } = order[rank];
      const val = Math.min(1, Math.min(next, (p * m) / (rank + 1)));
      adjusted[i] = val;
      next = val;
    }
  }
  const adjustedRounded = adjusted.map((p) => round(p, 6));
  const rawRounded = list.map((p) => round(p, 6));
  return {
    method: methodKey === 'bh' ? 'benjamini-hochberg' : 'holm-bonferroni',
    methodKey, alpha, m,
    raw: rawRounded,
    adjusted: adjustedRounded,
    rejected: adjustedRounded.map((p) => p <= alpha),
    monotone: true,
    note: '校正仅覆盖本次比较中提供 p 值的指标；未预先注册的多次比较与事后挑选指标仍可能夸大显著性。',
  };
}

/**
 * 按受试者键配对不同报告的受试者行（稳定排序）。
 * 重复键只保留首条并记入 duplicates（脚本层应拒绝重复行）。
 * @param {Array<object>} baselineRows
 * @param {Array<object>} candidateRows
 * @param {string} [key='subject']
 */
export function pairSubjectsByKey(baselineRows, candidateRows, key = 'subject') {
  const norm = (rows) => {
    const map = new Map();
    const duplicates = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || typeof r !== 'object') continue;
      const k = r[key];
      if (k == null || k === '') continue;
      const s = String(k);
      if (map.has(s)) { duplicates.push(s); continue; }
      map.set(s, r);
    }
    return { map, duplicates };
  };
  const A = norm(baselineRows);
  const B = norm(candidateRows);
  const baseKeys = [...A.map.keys()].sort();
  const candKeys = [...B.map.keys()].sort();
  const matchedKeys = baseKeys.filter((k) => B.map.has(k));
  const pairs = matchedKeys.map((s) => ({ subject: s, a: A.map.get(s), b: B.map.get(s) }));
  return {
    pairs,
    matched: matchedKeys.length,
    baselineCount: baseKeys.length,
    candidateCount: candKeys.length,
    onlyBaseline: baseKeys.filter((k) => !B.map.has(k)),
    onlyCandidate: candKeys.filter((k) => !A.map.has(k)),
    duplicates: { baseline: A.duplicates, candidate: B.duplicates },
  };
}

/**
 * 逐指标配对比较 + 多重校正 + 判定。
 * metricDefs: [{ key, label, higherIsBetter=true, diffFn?, baselineFn?, candidateFn?, perSubject? }]
 *  - 普通指标：仅给 key，自动取配对行 a[key]/b[key] 的均值差与逐受试者差值；
 *  - 池化指标（如 pooled microF1 / FAR）：提供 diffFn(pairs) 与 baselineFn(pairs)/candidateFn(pairs)。
 * 判定：校正后 p ≤ alpha 且 CI 整体位于改善/恶化一侧且 |Δ| ≥ minDelta 才可判 improved/regressed；否则 not-proven。
 * 总判定：任一指标 regressed → regressed；否则任一 improved → improved；否则 not-proven。
 * @param {Array<{subject:string,a:object,b:object}>} pairs
 * @param {Array<object>} metricDefs
 * @param {object} [opts]
 */
export function comparePairedMetrics(pairs, metricDefs, opts = {}) {
  const D = AB_STATS_DEFAULTS;
  const alpha = clampAlpha(opts?.alpha, D.alpha);
  const minDelta = Number.isFinite(Number(opts?.minDelta)) && Number(opts?.minDelta) >= 0 ? Number(opts.minDelta) : 0;
  const minSubjects = clampInt(opts?.minSubjects, 2, 1000000, D.minSubjects);
  const adjust = opts?.adjust === 'bh' ? 'bh' : 'holm';
  const list = Array.isArray(pairs) ? pairs.filter((p) => p && typeof p === 'object' && p.a && p.b) : [];
  const defs = Array.isArray(metricDefs) ? metricDefs.filter((d) => d && typeof d.key === 'string') : [];
  const n = list.length;
  const base = { alpha, minDelta, minSubjects, adjust, pairs: n };
  if (n < 2) {
    return {
      ...base, available: false, reason: 'insufficient-pairs', metrics: [],
      overall: { verdict: 'not-proven', improved: [], regressed: [], notProven: [], reasons: ['insufficient-pairs'] },
      warnings: [{ code: 'insufficient-pairs', subjects: n, message: `可配对受试者 ${n} < 2，无法进行配对统计推断。` }],
      caveat: '配对受试者不足 2，未做任何统计判定。',
    };
  }
  const rawMetrics = [];
  for (const def of defs) {
    const higherIsBetter = def.higherIsBetter !== false;
    const entry = {
      key: def.key, label: def.label || def.key, higherIsBetter,
      available: false, n: 0, baselineEstimate: null, candidateEstimate: null,
      delta: null, ciLow: null, ciHigh: null, ciExcludesZero: false,
      pValue: null, pAdjusted: null, rejected: false, exact: null, verdict: 'not-proven',
    };
    let test = null;
    if (typeof def.diffFn === 'function') {
      test = pairedStatisticTest(list, def.diffFn, { ...opts, alpha });
      if (test.available) {
        entry.n = test.n;
        entry.baselineEstimate = typeof def.baselineFn === 'function' ? round(Number(def.baselineFn(list))) : null;
        entry.candidateEstimate = typeof def.candidateFn === 'function' ? round(Number(def.candidateFn(list))) : null;
        if (def.perSubjectFn && typeof def.perSubjectFn === 'function') {
          const ps = def.perSubjectFn(list);
          if (Array.isArray(ps)) entry.perSubject = ps;
        }
      }
    } else {
      const key = def.key;
      const filtered = list.filter((p) => Number.isFinite(Number(p.a?.[key])) && Number.isFinite(Number(p.b?.[key])));
      const diffFn = (rows) => mean(rows.map((p) => Number(p.b[key]) - Number(p.a[key])));
      test = pairedStatisticTest(filtered, diffFn, { ...opts, alpha });
      if (test.available) {
        entry.n = test.n;
        entry.baselineEstimate = round(mean(filtered.map((p) => Number(p.a[key]))));
        entry.candidateEstimate = round(mean(filtered.map((p) => Number(p.b[key]))));
        if (def.perSubject !== false) {
          entry.perSubject = filtered.map((p) => ({
            subject: p.subject,
            baseline: round(Number(p.a[key])),
            candidate: round(Number(p.b[key])),
            diff: round(Number(p.b[key]) - Number(p.a[key])),
          }));
        }
      }
      entry.skippedNonFinite = list.length - filtered.length;
    }
    if (test && test.available) {
      entry.available = true;
      entry.delta = test.estimate;
      entry.ciLow = test.ciLow;
      entry.ciHigh = test.ciHigh;
      entry.ciExcludesZero = (test.ciLow > 0 && test.ciHigh > 0) || (test.ciLow < 0 && test.ciHigh < 0);
      entry.pValue = test.pValue;
      entry.exact = test.exact;
      entry.test = {
        n: test.n, bootstrap: test.bootstrap, permutations: test.permutations, seed: test.seed,
        exact: test.exact, exceed: test.exceed, total: test.total, ciPercent: test.ciPercent,
      };
    } else {
      entry.reason = test ? test.reason : 'invalid-metric-def';
    }
    rawMetrics.push(entry);
  }
  const testedIdx = rawMetrics.map((m, i) => (m.available && Number.isFinite(m.pValue) ? i : -1)).filter((i) => i >= 0);
  const adj = adjustPValues(testedIdx.map((i) => rawMetrics[i].pValue), { method: adjust, alpha });
  testedIdx.forEach((idx, k) => {
    const m = rawMetrics[idx];
    m.pAdjusted = adj.adjusted[k];
    m.rejected = adj.rejected[k];
    const delta = Number(m.delta);
    const lo = Number(m.ciLow);
    const hi = Number(m.ciHigh);
    const worthwhile = Math.abs(delta) >= minDelta - 1e-12 && Math.abs(delta) > 1e-12;
    const sideOk = m.higherIsBetter ? (delta > 0 && lo > 0) : (delta < 0 && hi < 0);
    const sideBad = m.higherIsBetter ? (delta < 0 && hi < 0) : (delta > 0 && lo > 0);
    if (m.rejected && worthwhile && sideOk) m.verdict = 'improved';
    else if (m.rejected && worthwhile && sideBad) m.verdict = 'regressed';
    else m.verdict = 'not-proven';
  });
  const warnings = [];
  if (n < minSubjects) {
    warnings.push({
      code: 'few-subjects', subjects: n, minSubjects,
      message: `可配对受试者 ${n} < ${minSubjects}：配对 bootstrap 与符号翻转置换检验极不稳定（n≤12 精确置换最小双侧 p 为 2/2^n），仅作探索性参考，不得据此宣称显著改进`,
    });
  }
  const improved = rawMetrics.filter((m) => m.verdict === 'improved').map((m) => m.key);
  const regressed = rawMetrics.filter((m) => m.verdict === 'regressed').map((m) => m.key);
  const notProven = rawMetrics.filter((m) => m.verdict === 'not-proven').map((m) => m.key);
  const verdict = regressed.length ? 'regressed' : improved.length ? 'improved' : 'not-proven';
  const reasons = [];
  if (regressed.length) reasons.push(`指标退化：${regressed.join(', ')}`);
  if (improved.length) reasons.push(`指标改善：${improved.join(', ')}`);
  if (!improved.length && !regressed.length) reasons.push('无指标同时满足校正后 p≤alpha、CI 整体偏离 0 与最小实际差异');
  return {
    ...base, available: true,
    multipleComparison: adj,
    metrics: rawMetrics,
    overall: { verdict, improved, regressed, notProven, reasons },
    warnings,
    caveat: '受试者级配对统计仅对当前配对样本负责：区间/校正 p 为探索性参考，小样本或不满足随机抽样/独立性假设时不构成确证性结论；不得用测试集反复比较或事后挑选指标宣称改进；不代表真实泛化或准确率。',
  };
}
