/**
 * consensus.js — 批次 82（第八十四批）：多源一致性与不确定标记（纯函数，无 DOM / 无状态）
 *
 * 目标：利用多路证据互相校验，冲突或证据不足时不硬给结论。
 * 对同一事件汇总：
 *  - rule（规则检测器事件本身，存在且峰值 > 0 即基础支持）；
 *  - temporal（HMM 时序 modelScore，仅 temporalMode=model 且有限时可用；≥ hmmSupportMin 支持，≤ hmmOpposeMax 反对，其余弱）；
 *  - refine（两遍精修是否保留：true 支持 / false 反对 / null 不可用）；
 *  - geometry（几何 AU 与 blendshape 峰值双向比较：均强 → 支持；强 blendshape 但几何缺失或反之 → 反对）；
 *  - emotion（情绪原型 top 与可选 MLP top：同 key 且分数达阈 → 支持；不同 key 且任一达阈 → 反对）；
 *  - joint（联合 AU：≥2 个 AU 协同 → 支持；单 AU 且峰值 < minPeak×1.35 且无快速结构 → 弱证据因子 single-au-weak）。
 *
 * 一致性等级：agree（规则 + ≥1 独立来源支持且无反对）/ partial（仅规则支持，无独立佐证亦无反对）/
 *             conflict（任一来源反对或伪迹）/ insufficient（规则不可用或单 AU 弱证据）。
 * needsReview = conflict | insufficient；weakened = needsReview；suggestedDecision = abstain（否则 accept）；
 * confidenceMultiplier 来自 CONSENSUS_CONFIG.levelConfidenceWeight。
 * 边界：阈值集中在 config.js 的 CONSENSUS_CONFIG（默认保守，合成夹具验证）；启发式交叉校验不是根因证明，
 *       不代表真实准确率或诊断/测谎结论；真实阈值需 ACC-02 合规标注数据。
 */
import { CONSENSUS_CONFIG, DETECTOR_CONFIG } from './config.js';

export const CONSENSUS_LEVELS = Object.freeze(['agree', 'partial', 'conflict', 'insufficient']);
const SOURCE_ORDER = ['rule', 'temporal', 'refine', 'geometry', 'emotion', 'joint'];
const OPPOSE_FACTOR = Object.freeze({
  temporal: 'temporal-oppose', refine: 'refine-removed', geometry: 'geometry-disagree', emotion: 'emotion-mismatch',
});
const r4 = (v) => (Number.isFinite(Number(v)) ? Number(Number(v).toFixed(4)) : null);

function finalizeConsensus(evidence, flags, primaryAu) {
  const ev = {};
  for (const k of SOURCE_ORDER) {
    const src = evidence && typeof evidence[k] === 'object' && evidence[k] ? evidence[k] : { status: 'unavailable' };
    ev[k] = { ...src, status: ['support', 'oppose', 'weak', 'unavailable'].includes(src.status) ? src.status : 'unavailable' };
  }
  const supports = SOURCE_ORDER.filter((k) => ev[k].status === 'support');
  const conflicts = SOURCE_ORDER.filter((k) => ev[k].status === 'oppose');
  const weak = SOURCE_ORDER.filter((k) => ev[k].status === 'weak');
  const unavailable = SOURCE_ORDER.filter((k) => ev[k].status === 'unavailable');
  const factors = [];
  if (flags.artifact) factors.push('artifact');
  if (flags.singleAuWeak) factors.push('single-au-weak');
  for (const s of conflicts) factors.push(OPPOSE_FACTOR[s] || `${s}-oppose`);
  let level;
  if (flags.artifact || conflicts.length > 0) level = 'conflict';
  else if (ev.rule.status !== 'support' || flags.singleAuWeak) level = 'insufficient';
  else if (supports.length >= 2) level = 'agree';
  else level = 'partial';
  const needsReview = level === 'conflict' || level === 'insufficient';
  const weakened = needsReview;
  const suggestedDecision = weakened ? 'abstain' : 'accept';
  const rawWeight = CONSENSUS_CONFIG.levelConfidenceWeight ? CONSENSUS_CONFIG.levelConfidenceWeight[level] : 1;
  const confidenceMultiplier = Number.isFinite(Number(rawWeight)) ? Number(rawWeight) : 1;
  const thresholds = {
    hmmSupportMin: CONSENSUS_CONFIG.hmmSupportMin, hmmOpposeMax: CONSENSUS_CONFIG.hmmOpposeMax,
    geometrySupportMin: CONSENSUS_CONFIG.geometrySupportMin, geometryBlendStrongMin: CONSENSUS_CONFIG.geometryBlendStrongMin,
    geometryAbsentMax: CONSENSUS_CONFIG.geometryAbsentMax, emotionMinScore: CONSENSUS_CONFIG.emotionMinScore,
    singleAuPeakFactor: CONSENSUS_CONFIG.singleAuPeakFactor, weakenedConfidenceCap: CONSENSUS_CONFIG.weakenedConfidenceCap,
  };
  return {
    schema: 'microx-consensus',
    version: 1,
    level,
    needsReview,
    weakened,
    suggestedDecision,
    confidenceMultiplier,
    primaryAu: primaryAu ?? null,
    supports,
    conflicts,
    weak,
    unavailable,
    factors,
    evidence: ev,
    thresholds,
    note: '多源一致性为确定性启发式交叉校验（规则/HMM 时序/离线精修/几何/情绪原型·MLP/联合 AU）；冲突或证据不足时建议拒识并弱化置信度；不构成根因证明、真实准确率或诊断/测谎结论。',
  };
}

/**
 * 计算单个事件的多源一致性（纯函数；不修改入参）。
 * @param {object} event 事件对象（aus/au/peak/activation/artifact/modelScore/jointCount/jointAus/emotion/fastStructure…）
 * @param {object} [context] { temporalMode, refineKept:true|false|null, geometryAvailable, geometryAU, prototypeTop, mlpTop, minPeakGate, sensitivity, primaryAu }
 */
export function computeEventConsensus(event, context = {}) {
  const cfg = CONSENSUS_CONFIG;
  const e = event && typeof event === 'object' ? event : {};
  const ctx = context && typeof context === 'object' ? context : {};
  const ausRaw = e.aus && typeof e.aus === 'object' ? e.aus : (typeof e.au === 'string' && e.au ? { [e.au]: Number(e.activation ?? e.peak ?? 0) } : {});
  const ausEntries = Object.entries(ausRaw)
    .map(([k, v]) => [String(k), Number(v)])
    .filter(([, v]) => Number.isFinite(v) && v > 0)
    .sort((a, b) => b[1] - a[1]);
  const primaryAu = typeof ctx.primaryAu === 'string' && ctx.primaryAu ? ctx.primaryAu : (ausEntries[0] ? ausEntries[0][0] : null);
  const peakRaw = Number(e.peak != null ? e.peak : (e.activation != null ? e.activation : (ausEntries[0] ? ausEntries[0][1] : 0)));
  const peak = Number.isFinite(peakRaw) ? peakRaw : 0;
  const artifact = !!e.artifact;

  const rule = artifact
    ? { status: 'unavailable', value: r4(peak), reason: 'artifact' }
    : { status: peak > 0 ? 'support' : 'unavailable', value: r4(peak) };

  let temporal = { status: 'unavailable', value: null };
  const modelScore = e.modelScore != null ? Number(e.modelScore) : NaN;
  if (Number.isFinite(modelScore) && ctx.temporalMode !== 'rule') {
    temporal = { status: modelScore >= cfg.hmmSupportMin ? 'support' : modelScore <= cfg.hmmOpposeMax ? 'oppose' : 'weak', value: r4(modelScore) };
  } else if (ctx.temporalMode === 'rule') {
    temporal.reason = 'rule-mode';
  }

  const refineKept = typeof ctx.refineKept === 'boolean' ? ctx.refineKept : null;
  const refine = refineKept === true
    ? { status: 'support', value: true }
    : refineKept === false ? { status: 'oppose', value: false } : { status: 'unavailable', value: null };

  let geometry = { status: 'unavailable', value: null };
  const gAU = ctx.geometryAU != null ? Number(ctx.geometryAU) : NaN;
  if (ctx.geometryAvailable === true && Number.isFinite(gAU)) {
    let status = 'weak';
    if (gAU >= cfg.geometrySupportMin && peak >= cfg.geometrySupportMin) status = 'support';
    else if ((peak >= cfg.geometryBlendStrongMin && gAU <= cfg.geometryAbsentMax) || (gAU >= cfg.geometrySupportMin && peak <= cfg.geometryAbsentMax)) status = 'oppose';
    geometry = { status, value: r4(gAU) };
  }

  let emotion = { status: 'unavailable', value: null };
  const proto = ctx.prototypeTop && typeof ctx.prototypeTop === 'object'
    ? ctx.prototypeTop
    : (e.emotion && typeof e.emotion === 'object' && typeof e.emotion.key === 'string' ? e.emotion : null);
  const mlp = ctx.mlpTop && typeof ctx.mlpTop === 'object' ? ctx.mlpTop : null;
  if (proto && typeof proto.key === 'string' && proto.key && mlp && typeof mlp.key === 'string' && mlp.key) {
    const ps = Number.isFinite(Number(proto.score)) ? Number(proto.score) : 0;
    const ms = Number.isFinite(Number(mlp.score)) ? Number(mlp.score) : 0;
    const val = { prototype: proto.key, model: mlp.key, prototypeScore: r4(ps), modelScore: r4(ms) };
    if (proto.key === mlp.key) emotion = { status: Math.max(ps, ms) >= cfg.emotionMinScore ? 'support' : 'weak', value: val };
    else if (Math.max(ps, ms) >= cfg.emotionMinScore) emotion = { status: 'oppose', value: val };
    else emotion = { status: 'weak', value: val };
  }

  const jointCount = Number.isFinite(Number(e.jointCount)) ? Number(e.jointCount) : 1;
  const jointAusLen = Array.isArray(e.jointAus) ? e.jointAus.length : 0;
  const active = Math.max(jointCount, ausEntries.length, jointAusLen > 0 ? jointAusLen + 1 : 0);
  const sens = Number.isFinite(Number(ctx.sensitivity)) && Number(ctx.sensitivity) > 0 ? Number(ctx.sensitivity) : 1;
  const th = DETECTOR_CONFIG.thresholds;
  const minGate = Number.isFinite(Number(ctx.minPeakGate)) && Number(ctx.minPeakGate) > 0
    ? Number(ctx.minPeakGate)
    : Math.max(th.minPeakFloor, th.minPeakScale / sens);
  const singleAuWeak = peak > 0 && active <= 1 && peak < minGate * cfg.singleAuPeakFactor && !e.fastStructure;
  const joint = active >= 2
    ? { status: 'support', value: active }
    : singleAuWeak
      ? { status: 'weak', value: active, reason: 'single-au-weak' }
      : peak > 0 ? { status: 'weak', value: active } : { status: 'unavailable', value: null };

  return finalizeConsensus({ rule, temporal, refine, geometry, emotion, joint }, { artifact, singleAuWeak }, primaryAu);
}

/**
 * 用离线精修结果更新一致性（refineKept: true 保留 / false 剔除 / null 不可用）；返回新对象，不修改入参。
 * @param {object} consensus
 * @param {boolean|null} refineKept
 */
export function updateConsensusWithRefinement(consensus, refineKept) {
  if (!consensus || typeof consensus !== 'object' || !consensus.evidence || typeof consensus.evidence !== 'object') return consensus || null;
  const kept = typeof refineKept === 'boolean' ? refineKept : null;
  const evidence = {
    ...consensus.evidence,
    refine: kept === true ? { status: 'support', value: true } : kept === false ? { status: 'oppose', value: false } : { status: 'unavailable', value: null },
  };
  const factors = Array.isArray(consensus.factors) ? consensus.factors : [];
  const flags = { artifact: factors.includes('artifact'), singleAuWeak: factors.includes('single-au-weak') };
  return finalizeConsensus(evidence, flags, consensus.primaryAu ?? null);
}

/**
 * 导出/展示用紧凑一致性字段（保留等级、判定、因子与各来源状态）。
 * @param {object} consensus
 */
export function compactConsensus(consensus) {
  if (!consensus || typeof consensus !== 'object') return null;
  const level = CONSENSUS_LEVELS.includes(consensus.level) ? consensus.level : 'insufficient';
  const needsReview = level === 'conflict' || level === 'insufficient';
  const weakened = needsReview;
  const cm = Number(consensus.confidenceMultiplier);
  const fallbackWeight = CONSENSUS_CONFIG.levelConfidenceWeight ? CONSENSUS_CONFIG.levelConfidenceWeight[level] : 1;
  const confidenceMultiplier = Number.isFinite(cm) && cm >= 0 && cm <= 1 ? cm : (Number.isFinite(Number(fallbackWeight)) ? Number(fallbackWeight) : 1);
  return {
    schema: 'microx-consensus',
    level,
    needsReview,
    weakened,
    suggestedDecision: weakened ? 'abstain' : 'accept',
    confidenceMultiplier,
    primaryAu: typeof consensus.primaryAu === 'string' && consensus.primaryAu ? consensus.primaryAu : null,
    factors: Array.isArray(consensus.factors) ? consensus.factors.filter((x) => typeof x === 'string' && x) : [],
    supports: Array.isArray(consensus.supports) ? consensus.supports.filter((x) => typeof x === 'string' && x) : [],
    conflicts: Array.isArray(consensus.conflicts) ? consensus.conflicts.filter((x) => typeof x === 'string' && x) : [],
    evidence: Object.fromEntries(SOURCE_ORDER.map((k) => [k, consensus.evidence && consensus.evidence[k] ? consensus.evidence[k].status : 'unavailable'])),
  };
}

/**
 * 汇总事件列表的多源一致性（只统计含合法 consensus 的事件）。
 * @param {Array<object>} events
 */
export function summarizeSessionConsensus(events) {
  const list = Array.isArray(events) ? events : [];
  const byLevel = { agree: 0, partial: 0, conflict: 0, insufficient: 0 };
  const factorCounts = {};
  let withConsensus = 0;
  let needsReview = 0;
  let weakened = 0;
  for (const e of list) {
    const c = e && typeof e === 'object' ? e.consensus : null;
    if (!c || typeof c !== 'object' || !CONSENSUS_LEVELS.includes(c.level)) continue;
    withConsensus += 1;
    byLevel[c.level] += 1;
    if (c.needsReview) needsReview += 1;
    if (c.weakened) weakened += 1;
    for (const f of (Array.isArray(c.factors) ? c.factors : [])) {
      if (typeof f === 'string' && f) factorCounts[f] = (factorCounts[f] || 0) + 1;
    }
  }
  const factors = Object.entries(factorCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([factor, count]) => ({ factor, count }));
  return {
    schema: 'microx-consensus-summary', version: 1,
    events: list.length, withConsensus, byLevel, needsReview, weakened, factors,
    note: '一致性计数仅统计带 consensus 字段的事件；agree/partial 不表示真实准确，conflict/insufficient 仅提示复核与拒识。',
  };
}
