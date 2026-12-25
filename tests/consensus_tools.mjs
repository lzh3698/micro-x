/**
 * tests/consensus_tools.mjs — 多源一致性与不确定标记回归（路线图批次 82 / 第八十四批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) CONSENSUS_CONFIG 阈值冻结与默认保守值；
 *  2) computeEventConsensus：agree（多 AU 联合 / HMM 支持 / 精修保留 / 几何一致 / 情绪原型=MLP）、partial（仅规则单源）、
 *     conflict（HMM 反对 / 精修剔除 / 几何与 blendshape 双向不一致 / 情绪与 MLP 不一致 / 伪迹）、
 *     insufficient（单 AU 弱证据 single-au-weak / 规则不可用）；temporalMode=rule 时 HMM 不可用；fastStructure 免除单 AU 弱证据；
 *     阈值/灵敏度/minPeakGate 影响；非法/空输入 fail-closed 不抛错；不修改入参；
 *  3) updateConsensusWithRefinement：partial→agree / partial→conflict(refine-removed) / null→unavailable / 非法输入安全；
 *  4) compactConsensus 与 summarizeSessionConsensus：紧凑字段、证据状态映射、等级/因子计数、旧事件跳过、空输入安全；
 *  5) schema.js：事件 consensus 合法/null/缺省兼容与非法字段中英可读错误；meta.consensusSummary 合法/非法中英错误；
 *  6) 接线静态契约：main.js 事件计算/弱化/几何快照/详情 chip、report.js 区块与导出字段、i18n 中英键（英文无中文残留）。
 * 说明：全部为合成夹具；一致性为确定性启发式交叉校验，不代表真实准确率、根因证明或诊断/测谎结论（真实阈值需 ACC-02）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONSENSUS_LEVELS, computeEventConsensus, updateConsensusWithRefinement, compactConsensus, summarizeSessionConsensus,
} from '../assets/js/consensus.js';
import { CONSENSUS_CONFIG, DETECTOR_CONFIG } from '../assets/js/config.js';
import { validateSessionExport } from '../assets/js/schema.js';
import { setLang, tr } from '../assets/js/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const near = (a, b, eps = 1e-6) => Number.isFinite(a) && Math.abs(a - b) <= eps;

try {
  // 1) 配置
  try {
    const ok = Object.isFrozen(CONSENSUS_CONFIG) && Object.isFrozen(CONSENSUS_CONFIG.levelConfidenceWeight)
      && CONSENSUS_CONFIG.hmmSupportMin === 0.55 && CONSENSUS_CONFIG.hmmOpposeMax === 0.35
      && CONSENSUS_CONFIG.geometrySupportMin === 0.25 && CONSENSUS_CONFIG.geometryBlendStrongMin === 0.35
      && CONSENSUS_CONFIG.geometryAbsentMax === 0.08 && CONSENSUS_CONFIG.emotionMinScore === 0.35
      && CONSENSUS_CONFIG.singleAuPeakFactor === 1.35 && CONSENSUS_CONFIG.weakenedConfidenceCap === 0.49
      && CONSENSUS_CONFIG.levelConfidenceWeight.agree === 1 && CONSENSUS_CONFIG.levelConfidenceWeight.partial === 0.9
      && CONSENSUS_CONFIG.levelConfidenceWeight.conflict === 0.5 && CONSENSUS_CONFIG.levelConfidenceWeight.insufficient === 0.6
      && JSON.stringify(CONSENSUS_LEVELS) === '["agree","partial","conflict","insufficient"]'
      && Object.isFrozen(CONSENSUS_LEVELS)
      && DETECTOR_CONFIG.thresholds.minPeakFloor === 0.085 && DETECTOR_CONFIG.thresholds.minPeakScale === 0.145;
    check('CONSENSUS_CONFIG 冻结且默认保守（HMM 0.55/0.35、几何 0.25/0.35/0.08、情绪 0.35、单 AU 因子 1.35、弱化上限 0.49、权重 1/0.9/0.5/0.6）；CONSENSUS_LEVELS 四级冻结', ok, JSON.stringify({ CONSENSUS_CONFIG, CONSENSUS_LEVELS }));
  } catch (err) {
    check('CONSENSUS_CONFIG', false, String(err.message || err));
  }

  // 2) computeEventConsensus 全场景
  try {
    const multi = computeEventConsensus({ aus: { AU4: 0.6, AU7: 0.45 }, peak: 0.6, jointCount: 2, jointAus: ['AU7'] }, { temporalMode: 'rule' });
    const single = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, { minPeakGate: 0.145 });
    const hmmSupport = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5, modelScore: 0.7 }, { temporalMode: 'model' });
    const hmmWeak = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5, modelScore: 0.45 }, { temporalMode: 'model' });
    const hmmOppose = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5, modelScore: 0.2 }, { temporalMode: 'model' });
    const hmmRuleMode = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5, modelScore: 0.2 }, { temporalMode: 'rule' });
    const refineKept = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, { refineKept: true });
    const refineRemoved = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5, modelScore: 0.7 }, { temporalMode: 'model', refineKept: false });
    const geoSupport = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, { geometryAvailable: true, geometryAU: 0.4 });
    const geoOpp1 = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, { geometryAvailable: true, geometryAU: 0.02 });
    const geoOpp2 = computeEventConsensus({ aus: { AU4: 0.05 }, peak: 0.05 }, { geometryAvailable: true, geometryAU: 0.4 });
    const geoWeak = computeEventConsensus({ aus: { AU4: 0.2 }, peak: 0.2 }, { geometryAvailable: true, geometryAU: 0.1 });
    const emoSupport = computeEventConsensus({ aus: { AU12: 0.6 }, peak: 0.6 }, { emotionTop: undefined, prototypeTop: { key: 'joy', score: 0.7 }, mlpTop: { key: 'joy', score: 0.6 } });
    const emoMismatch = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, { prototypeTop: { key: 'joy', score: 0.6 }, mlpTop: { key: 'anger', score: 0.55 } });
    const emoLow = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, { prototypeTop: { key: 'joy', score: 0.1 }, mlpTop: { key: 'anger', score: 0.2 } });
    const artifact = computeEventConsensus({ aus: { AU12: 0.5 }, peak: 0.5, artifact: 'blink' }, {});
    const singleWeak = computeEventConsensus({ aus: { AU4: 0.16 }, peak: 0.16 }, { minPeakGate: 0.145 });
    const singleWeakFast = computeEventConsensus({ aus: { AU4: 0.16 }, peak: 0.16, fastStructure: true }, { minPeakGate: 0.145 });
    const singleStrongLowGate = computeEventConsensus({ aus: { AU4: 0.3 }, peak: 0.3 }, { minPeakGate: 0.3 });
    const ruleUnavail = computeEventConsensus({ aus: {}, peak: 0 }, {});
    const nullEvent = computeEventConsensus(null, null);
    const rawEvent = { aus: { AU4: 0.5 }, peak: 0.5 };
    const before = JSON.stringify(rawEvent);
    computeEventConsensus(rawEvent, { modelScore: 0.9, temporalMode: 'model' });
    const ok = multi.level === 'agree' && multi.needsReview === false && multi.weakened === false && multi.suggestedDecision === 'accept'
      && multi.confidenceMultiplier === 1 && multi.primaryAu === 'AU4' && multi.supports.includes('rule') && multi.supports.includes('joint')
      && multi.factors.length === 0 && multi.conflicts.length === 0
      && single.level === 'partial' && single.needsReview === false && single.weakened === false && single.suggestedDecision === 'accept' && single.confidenceMultiplier === 0.9
      && hmmSupport.level === 'agree' && hmmSupport.supports.includes('temporal') && hmmSupport.evidence.temporal.status === 'support'
      && hmmWeak.level === 'partial' && hmmWeak.evidence.temporal.status === 'weak' && hmmWeak.weak.includes('temporal')
      && hmmOppose.level === 'conflict' && hmmOppose.needsReview === true && hmmOppose.weakened === true && hmmOppose.suggestedDecision === 'abstain'
      && hmmOppose.factors.includes('temporal-oppose') && hmmOppose.confidenceMultiplier === 0.5 && hmmOppose.conflicts.includes('temporal')
      && hmmRuleMode.level === 'partial' && hmmRuleMode.evidence.temporal.status === 'unavailable'
      && refineKept.level === 'agree' && refineKept.supports.includes('refine')
      && refineRemoved.level === 'conflict' && refineRemoved.factors.includes('refine-removed') && refineRemoved.evidence.refine.status === 'oppose'
      && geoSupport.level === 'agree' && geoSupport.supports.includes('geometry')
      && geoOpp1.level === 'conflict' && geoOpp1.factors.includes('geometry-disagree') && geoOpp2.level === 'conflict' && geoOpp2.factors.includes('geometry-disagree')
      && geoWeak.level === 'partial' && geoWeak.evidence.geometry.status === 'weak'
      && emoSupport.level === 'agree' && emoSupport.supports.includes('emotion')
      && emoMismatch.level === 'conflict' && emoMismatch.factors.includes('emotion-mismatch')
      && emoLow.level === 'partial' && emoLow.evidence.emotion.status === 'weak'
      && artifact.level === 'conflict' && artifact.factors.includes('artifact') && artifact.evidence.rule.status === 'unavailable' && artifact.confidenceMultiplier === 0.5
      && singleWeak.level === 'insufficient' && singleWeak.needsReview === true && singleWeak.weakened === true && singleWeak.suggestedDecision === 'abstain'
      && singleWeak.factors.includes('single-au-weak') && singleWeak.confidenceMultiplier === 0.6 && singleWeak.evidence.joint.status === 'weak'
      && singleWeakFast.level === 'partial' && !singleWeakFast.factors.includes('single-au-weak')
      && singleStrongLowGate.level === 'insufficient' && singleStrongLowGate.factors.includes('single-au-weak')
      && ruleUnavail.level === 'insufficient' && ruleUnavail.factors.includes('single-au-weak') === false && ruleUnavail.evidence.rule.status === 'unavailable'
      && nullEvent.level === 'insufficient' && nullEvent.evidence.rule.status === 'unavailable' && Array.isArray(nullEvent.factors)
      && JSON.stringify(rawEvent) === before && multi.schema === 'microx-consensus' && multi.version === 1 && typeof multi.note === 'string';
    if (!ok) throw new Error(JSON.stringify({ multi, single, hmmSupport, hmmWeak, hmmOppose, hmmRuleMode, refineKept, refineRemoved, geoSupport, geoOpp1, geoOpp2, geoWeak, emoSupport, emoMismatch, emoLow, artifact, singleWeak, singleWeakFast, singleStrongLowGate, ruleUnavail, nullEvent }));
    check('computeEventConsensus：多 AU→agree；单源规则→partial；HMM 支持/弱/反对（0.7/0.45/0.2）与 rule 模式不可用；精修保留/剔除；几何一致/双向不一致/弱；情绪一致/不一致/低分布；伪迹 conflict；单 AU 弱证据 0.16→insufficient（fastStructure 与 minPeakGate 0.3 分支）；规则不可用/空输入 fail-closed；不修改入参', true);
  } catch (err) {
    check('computeEventConsensus', false, String(err.message || err));
  }

  // 3) updateConsensusWithRefinement
  try {
    const base = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, {});
    const multi = computeEventConsensus({ aus: { AU4: 0.6, AU7: 0.4 }, peak: 0.6, jointCount: 2 }, {});
    const upKept = updateConsensusWithRefinement(base, true);
    const upRemoved = updateConsensusWithRefinement(base, false);
    const upMultiRemoved = updateConsensusWithRefinement(multi, false);
    const upNull = updateConsensusWithRefinement(upKept, null);
    const upUndef = updateConsensusWithRefinement(base, undefined);
    const same = updateConsensusWithRefinement(null, true);
    const bad = updateConsensusWithRefinement({ level: 'partial' }, true);
    const ok = base.level === 'partial' && upKept.level === 'agree' && upKept.supports.includes('refine') && base.level === 'partial'
      && upRemoved.level === 'conflict' && upRemoved.factors.includes('refine-removed') && upRemoved.weakened === true
      && upMultiRemoved.level === 'conflict' && upMultiRemoved.conflicts.includes('refine')
      && upNull.level === 'partial' && upNull.evidence.refine.status === 'unavailable'
      && upUndef.level === 'partial' && upUndef.evidence.refine.status === 'unavailable'
      && same === null && bad && bad.level === 'partial';
    if (!ok) throw new Error(JSON.stringify({ base: base.level, upKept: upKept.level, upRemoved, upMultiRemoved, upNull: upNull.level, upUndef: upUndef.level }));
    check('updateConsensusWithRefinement：partial+保留→agree；partial+剔除→conflict(refine-removed/weakened)；多 AU+剔除→conflict；null/undefined→refine unavailable；不修改原对象；非法输入安全', true);
  } catch (err) {
    check('updateConsensusWithRefinement', false, String(err.message || err));
  }

  // 4) compactConsensus + summarizeSessionConsensus
  try {
    const agree = computeEventConsensus({ aus: { AU4: 0.6, AU7: 0.4 }, peak: 0.6, jointCount: 2 }, {});
    const partial = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5 }, {});
    const conflict = computeEventConsensus({ aus: { AU4: 0.5 }, peak: 0.5, modelScore: 0.2 }, { temporalMode: 'model' });
    const weak = computeEventConsensus({ aus: { AU4: 0.16 }, peak: 0.16 }, { minPeakGate: 0.145 });
    const cc = compactConsensus(conflict);
    const ccNull = compactConsensus(null);
    const ccBad = compactConsensus({ level: 'bogus', factors: ['x', 5, ''], needsReview: 1, suggestedDecision: 'review', confidenceMultiplier: 'x' });
    const sum = summarizeSessionConsensus([
      { consensus: agree }, { consensus: partial }, { consensus: conflict }, { consensus: weak }, { consensus: conflict }, {},
      { consensus: { level: 'bogus' } }, null, { consensus: cc }, { consensus: compactConsensus(partial) },
    ]);
    const empty = summarizeSessionConsensus(null);
    const ok = cc && cc.schema === 'microx-consensus' && cc.level === 'conflict' && cc.needsReview === true && cc.weakened === true && cc.factors.includes('temporal-oppose')
      && cc.evidence.temporal === 'oppose' && cc.evidence.rule === 'support' && cc.evidence.refine === 'unavailable'
      && !('thresholds' in cc) && !('note' in cc)
      && ccNull === null && ccBad.level === 'insufficient' && JSON.stringify(ccBad.factors) === '["x"]' && ccBad.suggestedDecision === 'abstain'
      && ccBad.needsReview === true && ccBad.weakened === true && ccBad.confidenceMultiplier === 0.6
      && sum.schema === 'microx-consensus-summary' && sum.events === 10 && sum.withConsensus === 7
      && sum.byLevel.agree === 1 && sum.byLevel.partial === 2 && sum.byLevel.conflict === 3 && sum.byLevel.insufficient === 1
      && sum.needsReview === 4 && sum.weakened === 4
      && sum.factors.find((f) => f.factor === 'temporal-oppose').count === 3 && sum.factors.find((f) => f.factor === 'single-au-weak').count === 1
      && sum.factors[0].count >= sum.factors[sum.factors.length - 1].count
      && empty.events === 0 && empty.withConsensus === 0 && empty.byLevel.conflict === 0 && empty.factors.length === 0;
    if (!ok) throw new Error(JSON.stringify({ cc, ccBad, sum, empty }));
    check('compactConsensus：仅保留判定/因子/证据状态（无 note/thresholds），非法等级/字段规范化 fail-closed。summarizeSessionConsensus：10 事件中 7 条有效（跳过旧事件/非法等级/null），按等级 1/2/3/1、需复核 4、因子计数与排序正确，空输入安全', true);
  } catch (err) {
    check('compactConsensus + summarizeSessionConsensus', false, String(err.message || err));
  }

  // 5) schema 校验（事件 consensus + meta.consensusSummary，中英错误）
  try {
    const base = () => ({
      app: 'MICRO-X', version: '1.0.0', summary: {},
      events: [{
        startSec: 0, peak: 0.5,
        consensus: { schema: 'microx-consensus', level: 'conflict', needsReview: true, weakened: true, suggestedDecision: 'abstain', confidenceMultiplier: 0.5, primaryAu: 'AU4', factors: ['temporal-oppose'], supports: ['rule'], conflicts: ['temporal'], evidence: { temporal: 'oppose' } },
      }],
      meta: {
        config: { detector: {} },
        consensusSummary: { schema: 'microx-consensus-summary', version: 1, events: 1, withConsensus: 1, byLevel: { agree: 0, partial: 0, conflict: 1, insufficient: 0 }, needsReview: 1, weakened: 1, factors: [{ factor: 'temporal-oppose', count: 1 }] },
      },
    });
    const good = validateSessionExport(base());
    const noConsensusRaw = base(); delete noConsensusRaw.events[0].consensus; noConsensusRaw.meta.consensusSummary = null;
    const noConsensus = validateSessionExport(noConsensusRaw);
    const nullConsensusRaw = base(); nullConsensusRaw.events[0].consensus = null;
    const nullConsensus = validateSessionExport(nullConsensusRaw);
    const bad = base();
    bad.events[0].consensus.level = 'maybe'; bad.events[0].consensus.needsReview = 'yes'; bad.events[0].consensus.weakened = 1;
    bad.events[0].consensus.suggestedDecision = 'review'; bad.events[0].consensus.confidenceMultiplier = 2;
    bad.events[0].consensus.factors = ['ok', '']; bad.events[0].consensus.supports = 'rule'; bad.events[0].consensus.conflicts = [5]; bad.events[0].consensus.primaryAu = '';
    bad.events.push({ startSec: 1, peak: 0.2, consensus: 'broken' });
    bad.meta.consensusSummary.schema = 'wrong'; bad.meta.consensusSummary.byLevel.conflict = -1; bad.meta.consensusSummary.byLevel.insufficient = 1.5;
    bad.meta.consensusSummary.factors = [{ factor: 'x', count: -2 }, { factor: '', count: 1 }]; bad.meta.consensusSummary.weakened = 'x';
    const zh = validateSessionExport(bad);
    const en = validateSessionExport(bad, 'en');
    const zt = zh.errors.join(' | '); const et = en.errors.join(' | ');
    const ok = good.ok && noConsensus.ok && nullConsensus.ok
      && !zh.ok && !en.ok
      && zt.includes('events[0].consensus.level') && zt.includes('events[0].consensus.needsReview') && zt.includes('events[0].consensus.suggestedDecision')
      && zt.includes('events[0].consensus.confidenceMultiplier') && zt.includes('events[0].consensus.factors') && zt.includes('events[0].consensus.conflicts')
      && zt.includes('events[1].consensus') && zt.includes('meta.consensusSummary.schema') && zt.includes('meta.consensusSummary.byLevel.conflict')
      && zt.includes('meta.consensusSummary.factors[0]') && zt.includes('meta.consensusSummary.weakened')
      && et.includes('events[0].consensus.level must be agree, partial, conflict or insufficient')
      && et.includes('events[0].consensus.needsReview must be a boolean')
      && et.includes('events[0].consensus.suggestedDecision must be accept, abstain or null')
      && et.includes('events[0].consensus.confidenceMultiplier must be a finite number in 0–1 or null')
      && et.includes('events[1].consensus must be an object or null')
      && et.includes('meta.consensusSummary.byLevel.conflict must be a non-negative integer')
      && et.includes('meta.consensusSummary.factors[0] must be {factor: non-empty string, count: non-negative integer}')
      && !/[\u4e00-\u9fff]/.test(et);
    if (!ok) throw new Error(JSON.stringify({ good: good.errors, noC: noConsensus.errors, nullC: nullConsensus.errors, zh: zh.errors, en: en.errors }));
    check('schema 校验：事件 consensus 合法/null/缺省兼容；非法 level/布尔/建议/倍率/因子/数组/primaryAu 与 meta.consensusSummary 非法 schema/负计数/小数/因子均产生中英可读错误且英文无中文残留', true);
  } catch (err) {
    check('schema 校验 consensus', false, String(err.message || err));
  }

  // 6) 接线静态契约 + i18n 中英键
  try {
    const main = read('assets/js/main.js');
    const report = read('assets/js/report.js');
    const sw = read('sw.js');
    const idx = read('assets/js/index.js');
    setLang('zh');
    const zhTitle = tr('report.consensus.title'); const zhLevels = ['agree', 'partial', 'conflict', 'insufficient'].map((l) => tr('consensus.level.' + l)).join(',');
    const zhFactors = ['artifact', 'single-au-weak', 'temporal-oppose', 'refine-removed', 'geometry-disagree', 'emotion-mismatch'].map((f) => tr('consensus.factor.' + f)).join(',');
    setLang('en');
    const enTitle = tr('report.consensus.title'); const enNote = tr('report.consensus.note', { n: 3, agree: 1, partial: 1, conflict: 1, insufficient: 0, review: 1, weakened: 1 });
    const enLevels = ['agree', 'partial', 'conflict', 'insufficient'].map((l) => tr('consensus.level.' + l)).join(',');
    const enFactors = ['artifact', 'single-au-weak', 'temporal-oppose', 'refine-removed', 'geometry-disagree', 'emotion-mismatch'].map((f) => tr('consensus.factor.' + f)).join(',');
    setLang('zh');
    const ok = main.includes("from './consensus.js'") && main.includes('computeEventConsensus(') && main.includes('applyConsensusToReading(')
      && main.includes('state.lastGeometryAU') && main.includes('geometryToAU(frame.geometry') && main.includes('ev.consensus = consensus')
      && main.includes('ev.needsReview = consensus.needsReview') && main.includes('CONSENSUS_CONFIG.weakenedConfidenceCap')
      && main.includes("reading.selectiveDecision = 'abstain'") && main.includes("tr('consensus.level.' + ev.consensus.level")
      && report.includes('updateConsensusWithRefinement') && report.includes('compactConsensus') && report.includes('summarizeSessionConsensus')
      && report.includes('data-consensus="1"') && report.includes('consensus: consensusByEvent.get(e)') && report.includes('consensusSummary')
      && report.includes('consensus: CONSENSUS_CONFIG')
      && idx.includes("from './consensus.js'") && idx.includes('CONSENSUS_CONFIG')
      && sw.includes("./assets/js/consensus.js")
      && zhTitle === '多源一致性与不确定标记' && zhLevels === '一致,部分一致,冲突,证据不足' && zhFactors.includes('精修剔除') && zhFactors.includes('HMM 反对')
      && enTitle === 'Multi-source Consensus & Uncertainty Flags' && /heuristic/i.test(enNote) && !/[\u4e00-\u9fff]/.test(enNote)
      && enLevels === 'Agree,Partial agreement,Conflict,Insufficient evidence' && !/[\u4e00-\u9fff]/.test(enFactors) && enFactors.includes('Removed by refinement');
    if (!ok) throw new Error(JSON.stringify({ zhTitle, zhLevels, zhFactors, enTitle, enNote, enLevels, enFactors, mainOk: main.includes('computeEventConsensus'), reportOk: report.includes('data-consensus="1"') }));
    check('接线与 i18n：main.js 调用 computeEventConsensus/弱化（置信度上限、selectiveDecision=abstain、降档）/几何快照/事件详情 chip；report.js 新增 data-consensus 区块/导出 consensus 与 consensusSummary/config；index/sw 导出与预缓存；中英键完整且英文无中文残留', true);
  } catch (err) {
    check('接线与 i18n', false, String(err.message || err));
  }
} finally {
  setLang('zh');
}

console.log('\n===== 多源一致性与不确定标记回归（路线图批次 82） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
