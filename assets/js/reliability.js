/**
 * reliability.js — 证据充分度/置信度的可靠性与校准工具（ACC-11）
 *
 * 说明：MICRO-X 的 reading.confidence 是启发式“证据充分度”，不是概率。
 * 本模块提供离线评估工具：在带标注的数据集上，把 (confidence, 是否正确) 配对后，
 * 计算可靠性分箱、ECE、Brier 与 Platt 缩放（logistic）参数，用于检查/校准置信度输出。
 * 无标注数据时不做任何自动校准，运行时仍使用启发式值与拒识阈值。
 */

import { getLang } from './i18n.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => clamp(v, 0, 1);

export function logit(p) {
  const q = clamp(Number(p) || 0, 1e-4, 1 - 1e-4);
  return Math.log(q / (1 - q));
}

export function sigmoid(z) {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

/** 置信度分档（拒识/低置信提示）：0=证据不足，<0.35=低置信，<0.65=中等，其余高；EXT-F-02：label 跟随 lang，同时提供 labelEn */
export function confidenceLevel(confidence, lang = 'zh') {
  const c = Number(confidence) || 0;
  const en = lang === 'en';
  if (!(c > 0)) return { level: 'insufficient', label: en ? 'Insufficient evidence' : '证据不足', labelEn: 'Insufficient evidence' };
  if (c < 0.35) return { level: 'low', label: en ? 'Low confidence' : '低置信', labelEn: 'Low confidence' };
  if (c < 0.65) return { level: 'medium', label: en ? 'Medium confidence' : '中等置信', labelEn: 'Medium confidence' };
  return { level: 'high', label: en ? 'High confidence' : '高置信', labelEn: 'High confidence' };
}

/**
 * 可靠性分箱（校准曲线）。
 * @param {Array<{confidence:number, correct:boolean|number}>} pairs
 * @param {number} [bins=10]
 * @returns {{n:number, bins:Array, ece:number, brier:number}}
 */
export function reliabilityBins(pairs, bins = 10) {
  const b = Math.max(1, bins | 0);
  const acc = Array.from({ length: b }, () => ({ count: 0, confSum: 0, correctSum: 0 }));
  let n = 0;
  let brierSum = 0;
  for (const pair of pairs || []) {
    const c = Number(pair?.confidence);
    if (!Number.isFinite(c) || c < 0 || c > 1) continue;
    const y = pair.correct === true || pair.correct === 1 || pair.correct === 'true' ? 1 : 0;
    const idx = Math.min(b - 1, Math.floor(c * b));
    acc[idx].count += 1;
    acc[idx].confSum += c;
    acc[idx].correctSum += y;
    brierSum += (c - y) ** 2;
    n += 1;
  }
  let ece = 0;
  const outBins = [];
  for (let i = 0; i < b; i++) {
    const x = acc[i];
    if (!x.count) continue;
    const meanConf = x.confSum / x.count;
    const accuracy = x.correctSum / x.count;
    ece += (x.count / n) * Math.abs(accuracy - meanConf);
    outBins.push({
      bin: i,
      lo: Number((i / b).toFixed(3)),
      hi: Number(((i + 1) / b).toFixed(3)),
      count: x.count,
      meanConfidence: Number(meanConf.toFixed(3)),
      accuracy: Number(accuracy.toFixed(3)),
      calibrationGap: Number((accuracy - meanConf).toFixed(3)),
    });
  }
  return {
    n,
    bins: outBins,
    ece: n ? Number(ece.toFixed(4)) : 0,
    brier: n ? Number((brierSum / n).toFixed(4)) : 0,
  };
}

/**
 * Platt 缩放：在标注集上拟合 P(correct | confidence) = sigmoid(a * logit(confidence) + b)。
 * 样本不足（<10）或标签全相同返回未校准的恒等/常值模型并标记 degenerate。
 */
export function fitPlattScaling(pairs, { iterations = 60, l2 = 1e-3, minSamples = 10 } = {}) {
  const rows = [];
  let pos = 0;
  for (const pair of pairs || []) {
    const c = Number(pair?.confidence);
    if (!Number.isFinite(c) || c <= 0 || c >= 1) continue;
    const y = pair.correct === true || pair.correct === 1 || pair.correct === 'true' ? 1 : 0;
    rows.push({ x: logit(c), y });
    pos += y;
  }
  const n = rows.length;
  if (n < minSamples) return { a: 1, b: 0, n, calibrated: false, degenerate: false };
  if (pos === 0 || pos === n) {
    const y = pos === n ? 1 : 0;
    return { a: 0, b: y ? 5 : -5, n, calibrated: false, degenerate: true };
  }
  let a = 1;
  let b = 0;
  for (let it = 0; it < iterations; it++) {
    let gA = -l2 * (a - 1);
    let gB = -l2 * b;
    let hAA = l2;
    let hAB = 0;
    let hBB = l2;
    for (const r of rows) {
      const p = sigmoid(a * r.x + b);
      const w = Math.max(1e-9, p * (1 - p));
      const err = p - r.y;
      gA += err * r.x;
      gB += err;
      hAA += w * r.x * r.x;
      hAB += w * r.x;
      hBB += w;
    }
    const det = hAA * hBB - hAB * hAB;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) break;
    const dA = (hBB * gA - hAB * gB) / det;
    const dB = (-hAB * gA + hAA * gB) / det;
    a -= Math.max(-1, Math.min(1, dA));
    b -= Math.max(-1, Math.min(1, dB));
    if (Math.abs(dA) + Math.abs(dB) < 1e-8) break;
  }
  // 防止病态数据导致斜率反向或爆炸
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0) return { a: 1, b: 0, n, calibrated: false, degenerate: false };
  a = clamp(a, 0, 4);
  b = clamp(b, -4, 4);
  return { a: Number(a.toFixed(4)), b: Number(b.toFixed(4)), n, calibrated: true, degenerate: false };
}

export function applyPlatt(confidence, model) {
  const p = clamp(Number(confidence) || 0, 0, 1);
  if (!model || !model.calibrated) return p;
  return clamp01(sigmoid(model.a * logit(p) + model.b));
}

/* ------------------------------------------------------------------
   批次 81（ACC-11 / EXT-B-05）：选择性预测——风险-覆盖曲线、AURC/E-AURC、
   受控拒识阈值（Clopper–Pearson 单侧错误率上界）与运行时 accept/abstain 判定。
   说明：仅当在合规标注集上拟合并在独立冻结测试集验证后，阈值才具参考意义；
   合成/小样本夹具仅验证公式与管线，不构成真实风险保证。
------------------------------------------------------------------ */

function normalizeCalibrationPairs(pairs) {
  const out = [];
  for (const p of pairs || []) {
    const c = Number(p?.confidence);
    if (!Number.isFinite(c) || c < 0 || c > 1) continue;
    out.push({ confidence: c, correct: p.correct === true || p.correct === 1 || p.correct === 'true' });
  }
  return out;
}

/**
 * 风险-覆盖曲线（selective prediction）：按置信度降序逐个接受样本，输出每个前缀的覆盖率/错误率、
 * 指定覆盖率下的风险（risk@coverage）、AURC 与 E-AURC（相对按真实正确性排序的 oracle 曲线）。
 * @param {Array<{confidence:number, correct:boolean|number}>} pairs
 * @param {{coverages?:number[], includeCurve?:boolean}} [opts]
 */
export function riskCoverageCurve(pairs, opts = {}) {
  const rows = normalizeCalibrationPairs(pairs);
  const n = rows.length;
  const wanted = (Array.isArray(opts.coverages) && opts.coverages.length ? opts.coverages : [0.5, 0.8, 0.9])
    .map(Number).filter((v) => Number.isFinite(v) && v > 0 && v <= 1);
  const coverages = wanted.length ? [...new Set(wanted)].sort((a, b) => a - b) : [0.5, 0.8, 0.9];
  if (!n) {
    return {
      available: false, n: 0, accuracy: 0, errors: 0, curve: [], riskAtCoverage: {},
      aurc: null, optimalAurc: null, eaurc: null,
      note: '无有效 (confidence, correct) 配对：无法计算风险-覆盖曲线。',
    };
  }
  const indexed = rows.map((r, i) => ({ ...r, i }));
  const sorted = indexed.slice().sort((a, b) => (b.confidence - a.confidence) || (a.i - b.i));
  const totalCorrect = rows.filter((r) => r.correct).length;
  const curve = [];
  let errors = 0;
  let aurcSum = 0;
  for (let k = 1; k <= n; k++) {
    if (!sorted[k - 1].correct) errors += 1;
    const risk = errors / k;
    aurcSum += risk;
    curve.push({
      rank: k,
      threshold: Number(sorted[k - 1].confidence.toFixed(6)),
      accepted: k,
      coverage: Number((k / n).toFixed(4)),
      errors,
      errorRate: Number(risk.toFixed(4)),
    });
  }
  const riskAtCoverage = {};
  for (const c of coverages) {
    const k = Math.min(n, Math.max(1, Math.ceil(c * n)));
    const errs = sorted.slice(0, k).filter((r) => !r.correct).length;
    riskAtCoverage[String(c)] = {
      coverage: Number((k / n).toFixed(4)),
      accepted: k,
      errors: errs,
      errorRate: Number((errs / k).toFixed(4)),
      threshold: Number(sorted[k - 1].confidence.toFixed(6)),
    };
  }
  // oracle：先接受全部正确样本再接受错误样本（仅作下界参照，实际不可知）
  let optimalSum = 0;
  for (let k = 1; k <= n; k++) optimalSum += Math.max(0, k - totalCorrect) / k;
  const aurc = Number((aurcSum / n).toFixed(4));
  const optimalAurc = Number((optimalSum / n).toFixed(4));
  return {
    available: true,
    n,
    accuracy: Number((totalCorrect / n).toFixed(4)),
    errors: n - totalCorrect,
    curve: opts.includeCurve === false ? undefined : curve,
    riskAtCoverage,
    aurc,
    optimalAurc,
    eaurc: Number((aurc - optimalAurc).toFixed(4)),
    note: '风险-覆盖：按置信度降序接受前 k 个样本，覆盖率=k/n、风险=前 k 个中错误比例；AURC 为各 k 风险均值，E-AURC=AURC−最优（oracle 按真实正确性排序）AURC；数值仅描述当前样本，不代表真实准确率或统计显著。',
  };
}

/** 二项分布单侧上界（Clopper–Pearson）：观察到 errors/n 次错误时，错误率 p 的 upper 置信上界（P(X<=errors; n, p)=1−confidence）。 */
export function binomialUpperBound(errors, n, confidence = 0.95) {
  const nn = Math.floor(Number(n));
  if (!Number.isFinite(nn) || nn <= 0) return 1;
  const k = Math.max(0, Math.min(nn, Math.floor(Number(errors) || 0)));
  const conf = Number.isFinite(Number(confidence)) ? Number(confidence) : 0.95;
  const level = clamp(conf, 1e-6, 1 - 1e-12);
  const alpha = 1 - level;
  if (k >= nn) return 1;
  if (k === 0) return clamp01(1 - Math.pow(alpha, 1 / nn));
  const cdfAt = (p) => {
    // P(X <= k; n, p)，使用逐项递推避免组合数溢出
    const q = 1 - p;
    if (!(p > 0) || !(q > 0)) return p >= 1 ? 0 : 1;
    let term = Math.exp(nn * Math.log(q));
    let sum = term;
    const ratio = p / q;
    for (let i = 0; i < k; i++) {
      term *= ((nn - i) / (i + 1)) * ratio;
      sum += term;
      if (sum > 1e6) return 1;
    }
    return Math.min(1, sum);
  };
  let lo = 0, hi = 1;
  for (let it = 0; it < 60; it++) {
    const mid = (lo + hi) / 2;
    if (cdfAt(mid) > alpha) lo = mid; else hi = mid;
  }
  return clamp01(hi);
}

/**
 * 受控拒识阈值拟合：在接受覆盖率 ≥ minCoverage 的前提下，选覆盖率最大的置信度阈值 t，
 * 使被接受样本（confidence ≥ t）的观察错误率的单侧 confidence 置信上界 ≤ targetRisk。
 * 阈值在候选置信度分组边界上评估（默认最多 500 个候选以控制大样本耗时）。
 * @param {Array<{confidence:number, correct:boolean|number}>} pairs 校准/验证集配对（不得用测试集拟合）
 * @param {{targetRisk?:number, minCoverage?:number, confidence?:number, maxCandidates?:number}} [opts]
 */
export function fitSelectiveThreshold(pairs, opts = {}) {
  const rows = normalizeCalibrationPairs(pairs);
  const n = rows.length;
  const targetRisk = Number.isFinite(Number(opts.targetRisk)) && Number(opts.targetRisk) > 0 && Number(opts.targetRisk) < 1 ? Number(opts.targetRisk) : 0.05;
  const minCoverage = Number.isFinite(Number(opts.minCoverage)) && Number(opts.minCoverage) > 0 && Number(opts.minCoverage) <= 1 ? Number(opts.minCoverage) : 0.2;
  const confidence = Number.isFinite(Number(opts.confidence)) && Number(opts.confidence) > 0 && Number(opts.confidence) < 1 ? Number(opts.confidence) : 0.95;
  const maxCandidates = Math.max(10, Math.min(5000, Math.floor(Number(opts.maxCandidates) || 500)));
  const base = {
    targetRisk, minCoverage, confidence, n,
    method: 'exact Clopper-Pearson one-sided upper bound on accepted error rate; candidate thresholds on unique confidence boundaries',
    note: '阈值必须仅在校准/验证受试者上拟合，并在独立冻结测试集上验证；小样本下置信上界保守（可能无可行阈值）。仅工具链，不构成真实风险保证或诊断结论。',
  };
  if (!n) {
    return { ...base, available: false, feasible: false, reason: 'no-valid-pairs', threshold: null, acceptedCount: 0, coverage: 0, errors: 0, errorRate: null, errorUpperBound: null, candidatesEvaluated: 0 };
  }
  const sorted = rows.map((r, i) => ({ ...r, i })).sort((a, b) => (b.confidence - a.confidence) || (a.i - b.i));
  const minK = Math.min(n, Math.max(1, Math.ceil(minCoverage * n)));
  // 候选：等置信度分组的最后一个位置（接受 threshold 会把整组并列置信度一起接受）
  const boundaries = [];
  for (let k = 1; k <= n; k++) {
    if (k === n || sorted[k].confidence !== sorted[k - 1].confidence) boundaries.push(k);
  }
  let candidates = boundaries.filter((k) => k >= minK);
  if (candidates.length > maxCandidates) {
    const sampled = [];
    for (let j = 0; j < maxCandidates; j++) sampled.push(candidates[Math.round((j * (candidates.length - 1)) / (maxCandidates - 1))]);
    candidates = [...new Set(sampled)];
  }
  let best = null;
  let evaluated = 0;
  for (const k of candidates) {
    let errs = 0;
    for (let j = 0; j < k; j++) if (!sorted[j].correct) errs += 1;
    const ub = binomialUpperBound(errs, k, confidence);
    evaluated += 1;
    if (ub <= targetRisk + 1e-12) {
      // 候选 k 升序：保留覆盖率最大的可行阈值
      best = { k, errs, ub };
    }
  }
  if (!best) {
    return {
      ...base, available: true, feasible: false, reason: 'no-feasible-threshold',
      threshold: null, acceptedCount: 0, coverage: 0, errors: 0, errorRate: null, errorUpperBound: null, candidatesEvaluated: evaluated,
      note: '在给定 targetRisk/minCoverage 与置信水平下没有可行阈值（样本不足或错误率过高）；运行时保持原置信度输出、不启用受控拒识阈值。',
    };
  }
  return {
    ...base,
    available: true,
    feasible: true,
    reason: null,
    threshold: Number(sorted[best.k - 1].confidence.toFixed(6)),
    acceptedCount: best.k,
    coverage: Number((best.k / n).toFixed(4)),
    errors: best.errs,
    errorRate: Number((best.errs / best.k).toFixed(4)),
    errorUpperBound: Number(best.ub.toFixed(4)),
    candidatesEvaluated: evaluated,
  };
}

/**
 * ACC-11 / EXT-B-05：把 Platt 校准后的置信度应用到判读对象（纯函数，不修改入参）。
 * - 校准不可用（未拟合/退化/字段非法）时原样返回；
 * - 无证据（confidence=0）保持 0 与「证据不足」拒识，不被校准“抬高”；
 * - 应用后额外保留 confidenceRaw 与 calibrated:true，便于 UI/导出区分原始证据充分度与校准值。
 */
export function calibrationStatusOf(calib) {
  const platt = calib?.platt || calib;
  const usable = !!(platt && platt.calibrated === true && Number.isFinite(platt.a) && Number.isFinite(platt.b));
  if (!usable) return 'none';
  // P0-2（F-03）：syntheticOnly 校准包只能用于工具链演示，不得当作真实概率校准
  return calib?.syntheticOnly === true ? 'synthetic' : 'real';
}

export function calibrateReadingConfidence(reading, calib) {
  if (!reading || typeof reading !== 'object') return reading;
  const platt = calib?.platt || calib;
  const status = calibrationStatusOf(calib);
  const usable = status !== 'none';
  if (!usable) return { ...reading, calibrated: false, calibrationStatus: 'none' };
  const raw = Number(reading.confidence) || 0;
  if (!(raw > 0)) return { ...reading, confidenceRaw: 0, calibrated: false, calibrationStatus: status };
  const c = applyPlatt(raw, platt);
  const info = confidenceLevel(c, getLang());
  const out = {
    ...reading,
    confidenceRaw: raw,
    confidence: Number(c.toFixed(4)),
    confidenceLevel: info.level,
    confidenceLabel: info.label,
    calibrated: true,
    calibrationStatus: status,
  };
  // 批次 81：若校准包带可行的受控拒识阈值（selective.feasible），补充 accept/abstain 决策（不改变 confidence 数值与分档）
  const sel = calib?.selective;
  if (sel && sel.feasible === true && Number.isFinite(Number(sel.threshold))) {
    const thr = Number(sel.threshold);
    // 用未四舍五入的校准值比较（避免 0.9800 四舍五入后误判为低于阈值 0.980006）
    out.selectiveDecision = c >= thr - 1e-12 ? 'accept' : 'abstain';
    out.selectiveThreshold = thr;
    out.selectiveRiskTarget = Number.isFinite(Number(sel.targetRisk)) ? Number(sel.targetRisk) : null;
    if (out.selectiveDecision === 'abstain' && typeof out.title === 'string') {
      // 不修改 confidence 数值；仅在判读对象上标注未达风险目标（UI/导出可据此提示复核）
      out.selectiveStatus = 'below-risk-threshold';
    }
  }
  return out;
}

/**
 * ACC-11 / EXT-B-05：在带标注事件上拟合置信度校准（Platt scaling）并给出校准前后可靠性分箱。
 * @param {Array<{confidence:number, correct:boolean|number}>} pairs
 * @param {{bins?:number, target?:string, generatedAt?:string}} [opts]
 */
export function fitConfidenceCalibration(pairs, opts = {}) {
  const bins = Math.max(2, Math.min(20, Math.floor(Number(opts.bins)) || 5));
  const filtered = [];
  for (const p of pairs || []) {
    const c = Number(p?.confidence);
    if (!Number.isFinite(c) || c < 0 || c > 1) continue;
    const y = p.correct === true || p.correct === 1 || p.correct === 'true';
    filtered.push({ confidence: c, correct: y });
  }
  const platt = fitPlattScaling(filtered);
  const before = reliabilityBins(filtered, bins);
  const afterPairs = filtered.map((p) => ({ confidence: applyPlatt(p.confidence, platt), correct: p.correct }));
  const after = reliabilityBins(afterPairs, bins);
  // 批次 81：在校准后置信度上计算风险-覆盖曲线/受控拒识阈值（阈值仅用于接受/拒识判定；退化校准时同样如实给出可行/不可行）
  const riskCoverage = riskCoverageCurve(afterPairs, { coverages: opts.coverages });
  const selective = fitSelectiveThreshold(afterPairs, {
    targetRisk: opts.targetRisk,
    minCoverage: opts.minCoverage,
    confidence: opts.selectiveConfidence ?? opts.selectConfidence,
  });
  return {
    schema: 'microx-confidence-calibration',
    version: 1,
    target: opts.target || 'event-validity',
    generatedAt: opts.generatedAt || new Date().toISOString(),
    platt,
    bins,
    reliability: {
      n: before.n,
      before,
      after,
      eceBefore: before.ece,
      eceAfter: after.ece,
      brierBefore: before.brier,
      brierAfter: after.brier,
      improvement: {
        ece: Number((before.ece - after.ece).toFixed(4)),
        brier: Number((before.brier - after.brier).toFixed(4)),
      },
    },
    riskCoverage,
    selective,
    note: 'Platt scaling P(event valid | reading.confidence) fitted on labeled events; applied at runtime only when platt.calibrated=true. Optional selective threshold (riskCoverage/selective) controls accept/abstain decisions on calibrated confidence; fit only on calibration/validation subjects and verify on a frozen test set. Not a lie-detection or diagnostic claim.',
  };
}

const XML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escXml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => XML_ESC[c]);

function normalizeReliabilityBins(bins) {
  if (!Array.isArray(bins)) return [];
  return bins
    .filter((b) => b && Number.isFinite(Number(b.meanConfidence)) && Number.isFinite(Number(b.accuracy)))
    .map((b) => ({
      bin: b.bin,
      lo: Number(b.lo) || 0,
      hi: Number(b.hi) || 0,
      count: Number(b.count) || 0,
      meanConfidence: clamp01(Number(b.meanConfidence)),
      accuracy: clamp01(Number(b.accuracy)),
      calibrationGap: Number(b.calibrationGap) || 0,
    }))
    .sort((a, b) => a.meanConfidence - b.meanConfidence);
}

/**
 * ACC-11 / EXT-B-05（第四十九批）：生成自包含的可靠性图 SVG（校准前/后分箱点线 + 完美校准对角线 + 图例/统计）。
 * 纯字符串输出、无脚本/外部资源；可用于离线工具导出或报告弹窗内嵌，英文模式覆盖标签与无障碍描述。
 * @param {object} pack 校准包（microx-confidence-calibration）或 { reliability: {...} }
 * @param {{width?:number,height?:number,lang?:string,title?:string}} [opts]
 * @returns {string} SVG 字符串
 */
export function reliabilityDiagramSVG(pack, opts = {}) {
  const en = opts.lang === 'en';
  const rel = pack?.reliability || pack || {};
  const before = normalizeReliabilityBins(rel.before?.bins ?? rel.before ?? []);
  const after = normalizeReliabilityBins(rel.after?.bins ?? rel.after ?? []);
  const n = Number.isFinite(Number(rel.n)) ? Number(rel.n) : (Number.isFinite(Number(pack?.platt?.n)) ? Number(pack.platt.n) : 0);
  const eceBefore = Number(rel.eceBefore ?? rel.before?.ece);
  const eceAfter = Number(rel.eceAfter ?? rel.after?.ece);
  const brierBefore = Number(rel.brierBefore ?? rel.before?.brier);
  const brierAfter = Number(rel.brierAfter ?? rel.after?.brier);
  const platt = pack?.platt || {};
  const W = Math.max(360, Math.min(1200, Math.round(Number(opts.width) || 560)));
  const H = Math.max(240, Math.min(900, Math.round(Number(opts.height) || 340)));
  const padL = 58, padR = 24, padT = 62, padB = 52;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (v) => padL + clamp01(v) * plotW;
  const yOf = (v) => padT + (1 - clamp01(v)) * plotH;
  const labels = en ? {
    title: opts.title || 'Confidence Reliability Diagram (before vs after calibration)',
    x: 'Mean confidence', y: 'Observed accuracy',
    before: 'Before calibration', after: 'After calibration',
    perfect: 'Perfect calibration', noBins: 'No reliability bins',
    alt: 'Reliability diagram: binned mean confidence versus observed accuracy before and after Platt calibration, with a perfect-calibration diagonal.',
  } : {
    title: opts.title || '置信度可靠性图（校准前 vs 校准后）',
    x: '平均置信度', y: '实际准确率',
    before: '校准前', after: '校准后',
    perfect: '完美校准', noBins: '暂无可靠性分箱',
    alt: '置信度可靠性图：Platt 校准前后分箱平均置信度与实际准确率，含完美校准对角线。',
  };
  const fmtNum = (v, digits = 4) => (Number.isFinite(v) ? String(Number(v.toFixed(digits))) : '—');
  const statParts = [
    `n=${n}`,
    `ECE ${fmtNum(eceBefore)} → ${fmtNum(eceAfter)}`,
    `Brier ${fmtNum(brierBefore)} → ${fmtNum(brierAfter)}`,
  ];
  if (Number.isFinite(Number(platt.a)) && Number.isFinite(Number(platt.b))) {
    statParts.push(`Platt a=${fmtNum(platt.a)} b=${fmtNum(platt.b)}`);
  }
  const statsText = statParts.join(' · ');
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const grid = ticks.map((tick) => {
    const x = xOf(tick), y = yOf(tick);
    const txt = tick === 0 || tick === 1 ? String(tick) : tick.toFixed(2);
    return `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${(padT + plotH).toFixed(1)}" stroke="#e5e7eb" stroke-width="1"/>`
      + `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${(padL + plotW).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-width="1"/>`
      + `<text x="${x.toFixed(1)}" y="${(padT + plotH + 18).toFixed(1)}" text-anchor="middle" font-size="10" fill="#4b5563">${txt}</text>`
      + `<text x="${(padL - 8).toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="#4b5563">${txt}</text>`;
  }).join('');
  const series = (bins, color, seriesId, legendLabel) => {
    if (!bins.length) return '';
    const pts = bins.map((b) => `${xOf(b.meanConfidence).toFixed(1)},${yOf(b.accuracy).toFixed(1)}`).join(' ');
    const circles = bins.map((b) => {
      const cx = xOf(b.meanConfidence), cy = yOf(b.accuracy);
      const tip = `${legendLabel} · ${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)}% · n=${b.count} · ${(b.meanConfidence * 100).toFixed(1)}% → ${(b.accuracy * 100).toFixed(1)}%`;
      return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${Math.min(7, 3 + Math.sqrt(Math.max(1, b.count))).toFixed(2)}" fill="${color}" fill-opacity="0.85" stroke="#ffffff" stroke-width="1.2"><title>${escXml(tip)}</title></circle>`;
    }).join('');
    return `<g data-series="${seriesId}" data-label="${escXml(legendLabel)}"><polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>${circles}</g>`;
  };
  const legendItems = [
    { color: '#d97706', label: labels.before },
    { color: '#0f766e', label: labels.after },
    { color: '#6b7280', label: labels.perfect, dash: true },
  ];
  const legendX = padL + plotW - 160;
  const legend = legendItems.map((it, idx) => {
    const y = padT + 16 + idx * 18;
    const mark = it.dash
      ? `<line x1="${legendX}" y1="${y}" x2="${legendX + 22}" y2="${y}" stroke="${it.color}" stroke-width="1.6" stroke-dasharray="4 3"/>`
      : `<line x1="${legendX}" y1="${y}" x2="${legendX + 22}" y2="${y}" stroke="${it.color}" stroke-width="2.2"/><circle cx="${legendX + 11}" cy="${y}" r="3.5" fill="${it.color}"/>`;
    return `${mark}<text x="${legendX + 28}" y="${(y + 3.5).toFixed(1)}" font-size="10" fill="#374151">${escXml(it.label)}</text>`;
  }).join('');
  const beforeSvg = series(before, '#d97706', 'before', labels.before);
  const afterSvg = series(after, '#0f766e', 'after', labels.after);
  const emptyNote = (!before.length && !after.length)
    ? `<text x="${(padL + plotW / 2).toFixed(1)}" y="${(padT + plotH / 2).toFixed(1)}" text-anchor="middle" font-size="12" fill="#6b7280">${escXml(labels.noBins)}</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escXml(labels.alt)}" data-reliability-diagram="1">`
    + `<title>${escXml(labels.title)}</title>`
    + `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff"/>`
    + `<text x="${padL}" y="24" font-size="13" font-weight="600" fill="#111827">${escXml(labels.title)}</text>`
    + `<text x="${padL}" y="43" font-size="10" fill="#4b5563">${escXml(statsText)}</text>`
    + grid
    + `<line data-series="perfect" x1="${xOf(0).toFixed(1)}" y1="${yOf(0).toFixed(1)}" x2="${xOf(1).toFixed(1)}" y2="${yOf(1).toFixed(1)}" stroke="#6b7280" stroke-width="1.6" stroke-dasharray="5 4"/>`
    + `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#9ca3af" stroke-width="1"/>`
    + beforeSvg + afterSvg + emptyNote
    + `<text x="${(padL + plotW / 2).toFixed(1)}" y="${(H - 12).toFixed(1)}" text-anchor="middle" font-size="11" fill="#374151">${escXml(labels.x)}</text>`
    + `<text transform="translate(16 ${(padT + plotH / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-size="11" fill="#374151">${escXml(labels.y)}</text>`
    + legend
    + '</svg>';
}

/** ACC-11 / EXT-B-05：校验置信度校准文件结构（?confidenceCalib= 加载与导入共用） */
export function validateConfidenceCalibration(pack, lang = 'zh') {
  const en = lang === 'en';
  const errors = [];
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return { ok: false, errors: [en ? 'not an object' : '不是对象'] };
  if (pack.schema !== 'microx-confidence-calibration') errors.push(en ? 'schema must be microx-confidence-calibration' : 'schema 必须为 microx-confidence-calibration');
  if (pack.version !== 1) errors.push(en ? 'version must be 1' : 'version 必须为 1');
  const p = pack.platt;
  if (!p || typeof p !== 'object' || Array.isArray(p)) errors.push(en ? 'missing platt object' : '缺少 platt 对象');
  else {
    if (!isNum(p.a) || p.a < 0 || p.a > 20) errors.push(en ? 'platt.a must be a finite number in 0–20' : 'platt.a 应为 0–20 的有限数字');
    if (!isNum(p.b) || p.b < -20 || p.b > 20) errors.push(en ? 'platt.b must be a finite number in -20–20' : 'platt.b 应为 -20–20 的有限数字');
    if (typeof p.calibrated !== 'boolean') errors.push(en ? 'platt.calibrated must be a boolean' : 'platt.calibrated 应为布尔值');
    if (!isNum(p.n) || p.n < 0) errors.push(en ? 'platt.n must be a non-negative finite number' : 'platt.n 应为非负有限数字');
  }
  if (pack.reliability != null) {
    const r = pack.reliability;
    if (typeof r !== 'object' || Array.isArray(r)) errors.push(en ? 'reliability must be an object' : 'reliability 不是对象');
    else {
      for (const k of ['eceBefore', 'eceAfter', 'brierBefore', 'brierAfter']) {
        if (r[k] != null && (!isNum(r[k]) || r[k] < 0)) errors.push(en ? `reliability.${k} must be a non-negative finite number` : `reliability.${k} 应为非负有限数字`);
      }
    }
  }
  // 批次 81：可选 riskCoverage / selective（旧校准包无此字段仍合法）
  if (pack.riskCoverage != null) {
    const rc = pack.riskCoverage;
    if (typeof rc !== 'object' || Array.isArray(rc)) errors.push(en ? 'riskCoverage must be an object' : 'riskCoverage 不是对象');
    else {
      if (rc.n != null && (!isNum(rc.n) || rc.n < 0)) errors.push(en ? 'riskCoverage.n must be a non-negative finite number' : 'riskCoverage.n 应为非负有限数字');
      for (const k of ['aurc', 'optimalAurc', 'eaurc']) {
        if (rc[k] != null && (!isNum(rc[k]) || rc[k] < 0)) errors.push(en ? `riskCoverage.${k} must be a non-negative finite number` : `riskCoverage.${k} 应为非负有限数字`);
      }
      if (rc.riskAtCoverage != null && (typeof rc.riskAtCoverage !== 'object' || Array.isArray(rc.riskAtCoverage))) {
        errors.push(en ? 'riskCoverage.riskAtCoverage must be an object' : 'riskCoverage.riskAtCoverage 不是对象');
      }
    }
  }
  if (pack.selective != null) {
    const s = pack.selective;
    if (typeof s !== 'object' || Array.isArray(s)) errors.push(en ? 'selective must be an object' : 'selective 不是对象');
    else {
      if (s.feasible != null && typeof s.feasible !== 'boolean') errors.push(en ? 'selective.feasible must be a boolean' : 'selective.feasible 应为布尔值');
      if (s.targetRisk != null && (!isNum(s.targetRisk) || s.targetRisk <= 0 || s.targetRisk >= 1)) errors.push(en ? 'selective.targetRisk must be a finite number in (0,1)' : 'selective.targetRisk 应为 (0,1) 的有限数字');
      if (s.minCoverage != null && (!isNum(s.minCoverage) || s.minCoverage <= 0 || s.minCoverage > 1)) errors.push(en ? 'selective.minCoverage must be a finite number in (0,1]' : 'selective.minCoverage 应为 (0,1] 的有限数字');
      if (s.confidence != null && (!isNum(s.confidence) || s.confidence <= 0 || s.confidence >= 1)) errors.push(en ? 'selective.confidence must be a finite number in (0,1)' : 'selective.confidence 应为 (0,1) 的有限数字');
      if (s.n != null && (!isNum(s.n) || s.n < 0)) errors.push(en ? 'selective.n must be a non-negative finite number' : 'selective.n 应为非负有限数字');
      if (s.threshold != null && (!isNum(s.threshold) || s.threshold < 0 || s.threshold > 1)) errors.push(en ? 'selective.threshold must be null or a finite number in 0–1' : 'selective.threshold 应为 null 或 0–1 的有限数字');
      if (s.coverage != null && (!isNum(s.coverage) || s.coverage < 0 || s.coverage > 1)) errors.push(en ? 'selective.coverage must be a finite number in 0–1' : 'selective.coverage 应为 0–1 的有限数字');
      if (s.errorUpperBound != null && (!isNum(s.errorUpperBound) || s.errorUpperBound < 0 || s.errorUpperBound > 1)) errors.push(en ? 'selective.errorUpperBound must be a finite number in 0–1' : 'selective.errorUpperBound 应为 0–1 的有限数字');
      if (s.feasible === true && (!isNum(s.threshold) || s.threshold < 0 || s.threshold > 1)) errors.push(en ? 'selective.feasible=true requires a finite threshold in 0–1' : 'selective.feasible=true 时 threshold 应为 0–1 的有限数字');
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * EXT-C-08：延迟样本分位数（p50/p95/max，毫秒）。过滤非有限值；空样本返回 n=0 与 0 值。
 * @param {number[]} samples
 * @returns {{n:number,p50:number,p95:number,max:number,mean:number}}
 */
export function percentileStats(samples) {
  const arr = (samples || []).filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!arr.length) return { n: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  const q = (p) => arr[Math.min(arr.length - 1, Math.max(0, Math.ceil(arr.length * p) - 1))];
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  return {
    n: arr.length,
    p50: Number(q(0.5).toFixed(2)),
    p95: Number(q(0.95).toFixed(2)),
    max: Number(arr[arr.length - 1].toFixed(2)),
    mean: Number(mean.toFixed(2)),
  };
}

/**
 * EXT-C-08：合并端到端延迟摘要（推理 / 呈现到渲染 / 采集到呈现 / 时间戳漂移）。
 * @param {{inference?:number[], presentToRender?:number[], captureLag?:number[], timestampDriftMs?:{current:number,maxAbs:number}}} src
 */
export function latencySummary(src = {}) {
  return {
    inferenceMs: percentileStats(src.inference),
    presentToRenderMs: percentileStats(src.presentToRender),
    captureLagMs: percentileStats(src.captureLag),
    timestampDriftMs: {
      current: Number((src.timestampDriftMs?.current || 0).toFixed(1)),
      maxAbs: Number((src.timestampDriftMs?.maxAbs || 0).toFixed(1)),
    },
  };
}

export { clamp01 };
