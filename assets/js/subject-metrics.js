/**
 * subject-metrics.js — ACC-18 / ACC-02：按受试者指标的 cluster bootstrap 不确定区间（纯函数，无 DOM，第七十六批）
 *
 * 以**受试者为重采样单位**（cluster bootstrap）：对每名受试者独立评测结果（TP/FP/FN/f1/durationSec…）
 * 有放回重采样 N 名受试者，重算 micro precision/recall/F1（合并 TP/FP/FN）、macro F1（受试者 F1 均值）
 * 与 FAR/min（合并 FP/合并时长），给出百分位区间；确定性 LCG 保证同种子可复现。
 * 边界：仅反映当前受试者样本下的抽样波动，未校正多重比较；受试者数少（<20）时区间很不稳定；
 *       合成夹具仅验证工具链，不代表真实泛化/准确率/公平性结论（真实数据仍待 ACC-02）。
 */
export const SUBJECT_METRICS_CI_DEFAULTS = Object.freeze({
  bootstrap: 300,
  alpha: 0.05,
  seed: 42,
  maxResamples: 2000,
});

const round = (v, n = 4) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const ratio = (a, b) => (b > 0 ? a / b : 0);
const f1Of = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);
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

function cleanSubjects(perSubject) {
  return (Array.isArray(perSubject) ? perSubject : []).filter((s) => s && typeof s === 'object' && s.subject != null);
}

/**
 * 聚合给定受试者列表的 micro/macro/FAR 估计（不做重采样）。
 * @param {Array<{subject:string, TP?:number, FP?:number, FN?:number, f1?:number, durationSec?:number}>} perSubject
 */
export function subjectMetricsEstimate(perSubject) {
  const list = cleanSubjects(perSubject);
  const n = list.length;
  const TP = list.reduce((s, x) => s + (Number(x.TP) || 0), 0);
  const FP = list.reduce((s, x) => s + (Number(x.FP) || 0), 0);
  const FN = list.reduce((s, x) => s + (Number(x.FN) || 0), 0);
  const durationSec = list.reduce((s, x) => s + (Number(x.durationSec) || 0), 0);
  const microPrecision = ratio(TP, TP + FP);
  const microRecall = ratio(TP, TP + FN);
  const microF1 = f1Of(microPrecision, microRecall);
  const f1s = list.map((x) => {
    if (Number.isFinite(Number(x.f1))) return Number(x.f1);
    const p = ratio(Number(x.TP) || 0, (Number(x.TP) || 0) + (Number(x.FP) || 0));
    const r = ratio(Number(x.TP) || 0, (Number(x.TP) || 0) + (Number(x.FN) || 0));
    return f1Of(p, r);
  });
  const macroF1 = f1s.length ? f1s.reduce((a, b) => a + b, 0) / f1s.length : 0;
  return {
    subjects: n,
    TP, FP, FN,
    durationSec: round(durationSec, 3),
    microPrecision: round(microPrecision),
    microRecall: round(microRecall),
    microF1: round(microF1),
    macroF1: round(macroF1),
    farPerMinute: round(ratio(FP, durationSec / 60), 3),
  };
}

/**
 * 受试者级 cluster bootstrap 百分位区间。
 * @param {Array<object>} perSubject 每名受试者的 TP/FP/FN/f1/durationSec 等
 * @param {{bootstrap?:number, alpha?:number, seed?:number}} [opts]
 */
export function bootstrapSubjectMetrics(perSubject, opts = {}) {
  const D = SUBJECT_METRICS_CI_DEFAULTS;
  const list = cleanSubjects(perSubject);
  const n = list.length;
  const resamples = clampInt(opts.bootstrap, 10, D.maxResamples, D.bootstrap);
  const alpha = clampAlpha(opts.alpha, D.alpha);
  const seed = Number.isFinite(Number(opts.seed)) ? Math.floor(Number(opts.seed)) : D.seed;
  const ciPercent = Math.round((1 - alpha) * 100);
  const estimate = subjectMetricsEstimate(list);
  const base = {
    subjects: n, resamples, seed, alpha, ciPercent,
    method: 'subject-level cluster bootstrap (percentile CI)',
    exploratoryOnly: true,
  };
  if (n < 2) {
    return {
      ...base, available: false, reason: 'insufficient-subjects', resamples: 0, estimate,
      metrics: null,
      note: '受试者数 < 2，无法估计受试者级 cluster bootstrap 置信区间（样本不足）。',
    };
  }
  const rng = lcg((seed ^ 0x9e3779b9) >>> 0);
  const samples = {
    microF1: [], microPrecision: [], microRecall: [], macroF1: [], farPerMinute: [],
  };
  for (let b = 0; b < resamples; b++) {
    const picked = [];
    for (let i = 0; i < n; i++) picked.push(list[Math.floor(rng() * n)]);
    const est = subjectMetricsEstimate(picked);
    samples.microF1.push(est.microF1);
    samples.microPrecision.push(est.microPrecision);
    samples.microRecall.push(est.microRecall);
    samples.macroF1.push(est.macroF1);
    samples.farPerMinute.push(est.farPerMinute);
  }
  const ciOf = (arr, point) => {
    const sorted = arr.slice().sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
    return { estimate: round(point), ciLow: round(q(alpha / 2)), ciHigh: round(q(1 - alpha / 2)) };
  };
  const metrics = {
    microF1: ciOf(samples.microF1, estimate.microF1),
    microPrecision: ciOf(samples.microPrecision, estimate.microPrecision),
    microRecall: ciOf(samples.microRecall, estimate.microRecall),
    macroF1: ciOf(samples.macroF1, estimate.macroF1),
    farPerMinute: ciOf(samples.farPerMinute, estimate.farPerMinute),
  };
  const warnings = [];
  if (n < 20) {
    warnings.push({
      code: 'few-subjects-ci',
      subjects: n,
      message: `受试者数 ${n} < 20：受试者级 cluster bootstrap 区间很不稳定（离散重采样可能退化为单点），仅作探索性参考，不能据此宣称统计显著`,
    });
  }
  return {
    ...base,
    available: true,
    estimate,
    metrics,
    validResamples: resamples,
    warnings,
    note: '受试者级 cluster bootstrap 百分位区间只反映当前受试者样本下的抽样波动（未校正多重比较、未建模受试者内事件相关性）；小样本/合成数据不可解释为确证性统计显著或真实泛化结论。',
  };
}
