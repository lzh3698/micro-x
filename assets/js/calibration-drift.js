/**
 * calibration-drift.js — EXT-B-09：校准漂移记录、策略判定与离线汇总（纯函数，无 DOM/外部依赖）
 *
 * 运行时策略与 main.js 共用：静息噪声/校准 MAD 比值 > ratioThreshold（默认 1.5）时
 * strikes+1，否则 strikes-1（不低于 0）；strikes 达到 warnStrikes（默认 3）且距上次提示
 * 超过 warnCooldownSec（默认 60s）时触发重新校准提示并清零 strikes；不自动改写基线。
 * 本模块提供：
 *  - driftDecision(prev, ratio, now, opts)：单次判定（主线程/Worker 共用）
 *  - summarizeCalibrationDrift(samples, opts)：按时间排序重放策略，给出比值分位数、超阈值
 *    样本占比、最长连续超阈值、模拟提示列表与最终 strikes
 *  - compareDriftWarnings(recorded, simulated, tolSec)：运行时记录提示 vs 离线重放对比
 *  - buildCalibrationDriftExport(samples, warnings, opts)：导出/诊断包统一结构
 *  - sweepDriftPolicy(samples, opts)（第七十二批）：在阈值×连续次数×冷却时间网格上重放同一样本，
 *    汇总告警数量对各策略参数的敏感性（只描述当前样本，不判定“最优策略”，不是真实阈值验证）
 * 仅用于校准漂移复核/研究，不是诊断；真实用户漂移分布与阈值验证仍待 ACC-02。
 */
export const CALIBRATION_DRIFT_DEFAULTS = Object.freeze({
  ratioThreshold: 1.5,
  warnStrikes: 3,
  warnCooldownSec: 60,
  checkIntervalSec: 2,
  maxSamples: 1800,
  maxWarnings: 50,
  warningToleranceSec: 0.01,
});

/** 策略灵敏度扫描默认网格（第七十二批，EXT-B-09）：阈值 4 × 连续次数 3 × 冷却 4 = 48 组策略 */
export const CALIBRATION_DRIFT_SWEEP_DEFAULTS = Object.freeze({
  thresholds: Object.freeze([1.25, 1.5, 1.75, 2.0]),
  warnStrikes: Object.freeze([2, 3, 4]),
  warnCooldowns: Object.freeze([30, 60, 120, 300]),
  maxAxisValues: 12,
  maxPolicies: 400,
});

const round = (v, n = 4) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const finiteOr = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

function resolvePolicy(opts = {}) {
  return {
    ratioThreshold: Math.max(0, finiteOr(opts.ratioThreshold, CALIBRATION_DRIFT_DEFAULTS.ratioThreshold)),
    warnStrikes: Math.max(1, Math.floor(finiteOr(opts.warnStrikes, CALIBRATION_DRIFT_DEFAULTS.warnStrikes))),
    warnCooldownSec: Math.max(0, finiteOr(opts.warnCooldownSec, CALIBRATION_DRIFT_DEFAULTS.warnCooldownSec)),
    checkIntervalSec: Math.max(0.1, finiteOr(opts.checkIntervalSec, CALIBRATION_DRIFT_DEFAULTS.checkIntervalSec)),
  };
}

function normalizeWarnings(list) {
  const out = [];
  for (const w of Array.isArray(list) ? list : []) {
    const t = Array.isArray(w) ? Number(w[0]) : Number(w?.t);
    const ratioRaw = Array.isArray(w) ? w[1] : (w?.ratio ?? w?.r);
    if (!Number.isFinite(t)) continue;
    out.push({ t, ratio: Number.isFinite(Number(ratioRaw)) ? Number(ratioRaw) : null });
  }
  return out.sort((a, b) => a.t - b.t);
}

function normalizeSamples(samples, sampleIntervalSec) {
  const rows = [];
  for (const [idx, s] of (Array.isArray(samples) ? samples : []).entries()) {
    let t, ratio;
    if (Array.isArray(s)) {
      t = Number(s[0]);
      ratio = Number(s[1]);
    } else if (s && typeof s === 'object') {
      t = Number(s.t);
      ratio = Number(s.ratio ?? s.r);
    } else {
      t = idx * sampleIntervalSec;
      ratio = Number(s);
    }
    if (!Number.isFinite(t) || !Number.isFinite(ratio)) continue;
    rows.push({ t, ratio });
  }
  return rows.sort((a, b) => a.t - b.t);
}

/**
 * 单次漂移判定。prev: { strikes, lastWarnAt }；返回 { strikes, warn, lastWarnAt }。
 * 非有限 ratio/now 不改变状态且不提示。
 */
export function driftDecision(prev = {}, ratio, now, opts = {}) {
  const policy = resolvePolicy(opts);
  const prevStrikes = Math.max(0, Math.floor(finiteOr(prev?.strikes, 0)));
  const prevWarnAt = finiteOr(prev?.lastWarnAt, -99);
  const r = Number(ratio);
  const t = Number(now);
  if (!Number.isFinite(r) || !Number.isFinite(t)) {
    return { strikes: prevStrikes, warn: false, lastWarnAt: prevWarnAt };
  }
  let strikes = r > policy.ratioThreshold ? prevStrikes + 1 : Math.max(0, prevStrikes - 1);
  let warn = false;
  let lastWarnAt = prevWarnAt;
  if (strikes >= policy.warnStrikes && t - prevWarnAt > policy.warnCooldownSec) {
    warn = true;
    lastWarnAt = t;
    strikes = 0;
  }
  return { strikes, warn, lastWarnAt };
}

/**
 * 离线汇总/重放漂移样本。
 * @param {Array<{t:number, ratio:number}|[number,number]|number>} samples
 * @param {{ratioThreshold?:number,warnStrikes?:number,warnCooldownSec?:number,checkIntervalSec?:number}} [opts]
 */
export function summarizeCalibrationDrift(samples, opts = {}) {
  const policy = resolvePolicy(opts);
  const rows = normalizeSamples(samples, policy.checkIntervalSec);
  const ratios = rows.map((r) => r.ratio);
  const sorted = ratios.slice().sort((a, b) => a - b);
  const pct = (q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))] : 0);
  let strikes = 0;
  let lastWarnAt = -99;
  let above = 0;
  let longestRun = 0;
  let currentRun = 0;
  const simulatedWarnings = [];
  for (const row of rows) {
    if (row.ratio > policy.ratioThreshold) {
      above += 1;
      currentRun += 1;
      if (currentRun > longestRun) longestRun = currentRun;
    } else {
      currentRun = 0;
    }
    const d = driftDecision({ strikes, lastWarnAt }, row.ratio, row.t, policy);
    strikes = d.strikes;
    lastWarnAt = d.lastWarnAt;
    if (d.warn) simulatedWarnings.push({ t: row.t, ratio: row.ratio });
  }
  const n = rows.length;
  const sum = ratios.reduce((a, b) => a + b, 0);
  return {
    policy,
    n,
    durationSec: n ? round(rows[n - 1].t - rows[0].t, 2) : 0,
    ratio: {
      min: round(n ? Math.min(...ratios) : 0),
      mean: round(n ? sum / n : 0),
      p50: round(pct(0.5)),
      p95: round(pct(0.95)),
      max: round(n ? Math.max(...ratios) : 0),
    },
    aboveThresholdSamples: above,
    aboveThresholdFraction: round(n ? above / n : 0, 3),
    longestAboveThresholdRun: longestRun,
    finalStrikes: strikes,
    lastWarningAt: lastWarnAt > -50 ? lastWarnAt : null,
    simulatedWarnings,
    simulatedWarningCount: simulatedWarnings.length,
  };
}

/**
 * 对齐运行时记录的重校准提示与离线模拟提示（按时间容差一对一贪心匹配）。
 */
export function compareDriftWarnings(recorded, simulated, tolSec = CALIBRATION_DRIFT_DEFAULTS.warningToleranceSec) {
  const rec = normalizeWarnings(recorded);
  const sim = normalizeWarnings(simulated);
  const tol = Math.max(0, finiteOr(tolSec, CALIBRATION_DRIFT_DEFAULTS.warningToleranceSec));
  const usedSim = new Set();
  const matched = [];
  const recordedOnly = [];
  for (const r of rec) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < sim.length; i++) {
      if (usedSim.has(i)) continue;
      const d = Math.abs(sim[i].t - r.t);
      if (d <= tol && d < bestD) { best = i; bestD = d; }
    }
    if (best >= 0) { usedSim.add(best); matched.push({ recorded: r, simulated: sim[best], deltaSec: round(sim[best].t - r.t, 3) }); }
    else recordedOnly.push(r);
  }
  const simulatedOnly = sim.filter((_, i) => !usedSim.has(i));
  return {
    available: true,
    toleranceSec: tol,
    recordedCount: rec.length,
    simulatedCount: sim.length,
    matchedCount: matched.length,
    matched,
    recordedOnly,
    simulatedOnly,
    consistent: recordedOnly.length === 0 && simulatedOnly.length === 0,
  };
}

/** 导出 JSON / 诊断包统一结构 */
export function buildCalibrationDriftExport(samples = [], warnings = [], opts = {}) {
  const policy = resolvePolicy(opts);
  const sampleList = Array.isArray(samples) ? samples.slice() : [];
  const warningList = Array.isArray(warnings) ? warnings.slice() : [];
  return {
    policy,
    samples: sampleList,
    warnings: warningList,
    summary: summarizeCalibrationDrift(sampleList, policy),
  };
}

function sanitizeSweepAxis(values, { min, integer, fallback }) {
  const list = Array.isArray(values) ? values : (values == null ? [] : [values]);
  const out = [];
  for (const v of list) {
    if (v == null || v === '' || typeof v === 'boolean') continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min) continue;
    if (integer && !Number.isInteger(n)) continue;
    out.push(n);
  }
  const uniq = [...new Set(out)].sort((a, b) => a - b);
  return uniq.length ? uniq : fallback.slice();
}

/**
 * 校准漂移策略灵敏度扫描：在 阈值 × 连续次数 × 冷却时间 网格上逐个重放同一样本，
 * 汇总各策略的模拟重校准提示数量与轴边际范围。只描述当前样本对策略参数的敏感性，
 * 未使用真实漂移/误报标签，不能据此选定“最优”策略或声称真实阈值验证（待 ACC-02）。
 * @param {Array<{t:number, ratio:number}|[number,number]|number>} samples
 * @param {{thresholds?:number[], warnStrikes?:number[], warnCooldowns?:number[], checkIntervalSec?:number,
 *          baseline?:{ratioThreshold:number,warnStrikes:number,warnCooldownSec:number},
 *          maxAxisValues?:number, maxPolicies?:number}} [opts]
 */
export function sweepDriftPolicy(samples, opts = {}) {
  const D = CALIBRATION_DRIFT_SWEEP_DEFAULTS;
  const maxAxis = Math.max(1, Math.min(50, Math.floor(finiteOr(opts.maxAxisValues, D.maxAxisValues))));
  const maxPolicies = Math.max(1, Math.floor(finiteOr(opts.maxPolicies, D.maxPolicies)));
  const thresholds = sanitizeSweepAxis(opts.thresholds ?? D.thresholds, { min: 0, integer: false, fallback: D.thresholds });
  const strikes = sanitizeSweepAxis(opts.warnStrikes ?? D.warnStrikes, { min: 1, integer: true, fallback: D.warnStrikes });
  const cooldowns = sanitizeSweepAxis(opts.warnCooldowns ?? D.warnCooldowns, { min: 0, integer: false, fallback: D.warnCooldowns });
  if ([thresholds.length, strikes.length, cooldowns.length].some((n) => n > maxAxis)) {
    throw new RangeError(`策略扫描单轴取值最多 ${maxAxis} 个（当前 ${thresholds.length}/${strikes.length}/${cooldowns.length}）`);
  }
  const product = thresholds.length * strikes.length * cooldowns.length;
  if (product > maxPolicies) throw new RangeError(`策略扫描组合数 ${product} 超过上限 ${maxPolicies}`);
  const checkIntervalSec = Math.max(0.1, finiteOr(opts.checkIntervalSec, CALIBRATION_DRIFT_DEFAULTS.checkIntervalSec));
  const baselineRaw = opts.baseline && typeof opts.baseline === 'object' && !Array.isArray(opts.baseline) ? opts.baseline : null;
  const baseline = baselineRaw ? {
    ratioThreshold: Math.max(0, finiteOr(baselineRaw.ratioThreshold, CALIBRATION_DRIFT_DEFAULTS.ratioThreshold)),
    warnStrikes: Math.max(1, Math.floor(finiteOr(baselineRaw.warnStrikes, CALIBRATION_DRIFT_DEFAULTS.warnStrikes))),
    warnCooldownSec: Math.max(0, finiteOr(baselineRaw.warnCooldownSec, CALIBRATION_DRIFT_DEFAULTS.warnCooldownSec)),
  } : null;
  const baseSummary = summarizeCalibrationDrift(samples, { ...(baseline || {}), checkIntervalSec });

  const policies = [];
  for (const ratioThreshold of thresholds) {
    for (const warnStrikes of strikes) {
      for (const warnCooldownSec of cooldowns) {
        const sum = summarizeCalibrationDrift(samples, { ratioThreshold, warnStrikes, warnCooldownSec, checkIntervalSec });
        const isBaseline = !!baseline && ratioThreshold === baseline.ratioThreshold
          && warnStrikes === baseline.warnStrikes && warnCooldownSec === baseline.warnCooldownSec;
        policies.push({
          ratioThreshold,
          warnStrikes,
          warnCooldownSec,
          simulatedWarningCount: sum.simulatedWarningCount,
          firstWarningAt: sum.simulatedWarningCount ? sum.simulatedWarnings[0].t : null,
          lastWarningAt: sum.lastWarningAt,
          aboveThresholdSamples: sum.aboveThresholdSamples,
          aboveThresholdFraction: sum.aboveThresholdFraction,
          longestAboveThresholdRun: sum.longestAboveThresholdRun,
          finalStrikes: sum.finalStrikes,
          ...(isBaseline ? { baseline: true } : {}),
        });
      }
    }
  }

  const counts = policies.map((p) => p.simulatedWarningCount);
  const axisSummary = (key, values) => values.map((k) => {
    const ws = policies.filter((p) => p[key] === k).map((p) => p.simulatedWarningCount);
    const sum = ws.reduce((a, b) => a + b, 0);
    return {
      [key]: k,
      policies: ws.length,
      warningsMin: ws.length ? Math.min(...ws) : 0,
      warningsMax: ws.length ? Math.max(...ws) : 0,
      warningsMean: ws.length ? round(sum / ws.length, 3) : 0,
      zeroWarningPolicies: ws.filter((w) => w === 0).length,
    };
  });
  const baselineRow = baseline ? policies.find((p) => p.baseline) || null : null;
  const baselineOut = baseline ? {
    ...baseline,
    inGrid: !!baselineRow,
    simulatedWarningCount: baselineRow
      ? baselineRow.simulatedWarningCount
      : summarizeCalibrationDrift(samples, { ...baseline, checkIntervalSec }).simulatedWarningCount,
  } : null;

  return {
    schema: 'microx-calibration-drift-sweep',
    version: 1,
    n: baseSummary.n,
    durationSec: baseSummary.durationSec,
    checkIntervalSec,
    axes: { ratioThreshold: thresholds, warnStrikes: strikes, warnCooldownSec: cooldowns },
    policyCount: policies.length,
    baseline: baselineOut,
    policies,
    aggregate: {
      warningCountMin: counts.length ? Math.min(...counts) : 0,
      warningCountMax: counts.length ? Math.max(...counts) : 0,
      warningCountMean: counts.length ? round(counts.reduce((a, b) => a + b, 0) / counts.length, 3) : 0,
      zeroWarningPolicies: policies.filter((p) => p.simulatedWarningCount === 0).length,
      alertingPolicies: policies.filter((p) => p.simulatedWarningCount > 0).length,
    },
    byThreshold: axisSummary('ratioThreshold', thresholds),
    byWarnStrikes: axisSummary('warnStrikes', strikes),
    byWarnCooldownSec: axisSummary('warnCooldownSec', cooldowns),
    noOptimalPolicyClaim: true,
    caveat: '策略扫描只描述当前记录样本上阈值/连续次数/冷却时间的告警数量敏感性：未使用真实漂移/误报标签，不能据此选定“最优”策略或声称真实验证；实际阈值需基于真实用户漂移分布、最小样本量与预注册分析（ACC-02 / EXT-B-09）。',
  };
}
