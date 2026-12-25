/**
 * tests/identifiability_tools.mjs — 候选批次 100 / 第一百批：可识别性与社会信号审计引擎回归
 *
 * 8 项检查：
 *  1) 默认值冻结 + observationDivergence 手算（TV .4、JS .124511、overlap .6、BC .912096、Hellinger² .087904；恒等/互斥/归一化/退化）+
 *     channelMutualInformation 手算（默认渠道 prior [.6,.4]：H(T) .970951、H(O) 1.570951、H(O|T) 1.295462、MI .275489 bits、normalized .283731；均匀先验 .285829；退化）；
 *  2) identifiabilityClasses（A~B/C 分离 → EC1[A,B] maxTv 0/minSep 1、EC2[C]；D/E TV .4 阈值 .2 可识别 / 阈值 .5 合并 / JS 判据；并查集链式合并；无对；退化）+
 *     simulateConflictRecords 默认快照（120 行、calm/joy/stress/load 各 30、观测计数 low 51/mid 25/high 44、前 3 行/末 2 行、确定性）+ 自定义 + 退化；
 *  3) auditIdentifiability：手算 A/B/C（EC1[A,B]/EC2[C]、H(label) 1.584963、H(label|obs) .666667、MI .918296/norm .57938、冲突质量 .666667、
 *     经验贝叶斯准确率 .666667/基线 .333333/增益 .333333）；D/E 阈值/JS/平滑；默认合成快照（歧义类 [calm,joy]/[load,stress]、MI .487941、EB .441667）；
 *     数值分箱（binEdges [0,.5,1]、自动等宽、越界夹取、非法 binEdges 回退）、排除标签/跳过/别名/退化；
 *  4) signalingChannel：默认 8 个动作分布手算（calm mask [.46,.37,.17]、stress mask [.31,.37,.32]、calm exaggerate [.714286,.285714,0]、stress exaggerate [0,.285714,.714286]、
 *     mimic 互换）；自定义渠道/成本/未知成本告警/非法成本回退/同分布 exaggerate 退化回退/退化；
 *  5) simulateSignalingGame：默认唯一纯均衡 exaggerate/mimic@[high]（收益 calm .95/stress .65/期望 .83、准确率 .64/基线 .6/增益 .04、TV .114286、leakageBits .056423）；
 *     16 条发送者策略快照（truthful/truthful .78/.5/池化 false；truthful/mimic 池化 .6/规则 mask 0；exaggerate/exaggerate .885714；mask/mimic .6@mask0 等）；
 *     高成本变体 truthful/truthful@[high] .78/.18；自定义 2 观测渠道不变量；退化；
 *  6) strategicDetectionBound：默认 bounds（baseline/Stackelberg/maximin 均 .6、strategicLeakage 0、minBayes .6、maxBayes .885714、池化策略 2 个、
 *     stackelbergStrategies 4 个、maximin 规则 [] 与对抗 truthful/truthful、worst truthful/mimic、best exaggerate/exaggerate）；perRuleWorst 快照；
 *     均匀先验变体；退化；
 *  7) deceptionBaseRateCeiling 手算（默认 PPV .5/NPV .987805/accuracy .9/alarmRate .18/falseAlarmShare .5/LR+ 9/LR− .111111；π .05 → PPV .321429；
 *     se=sp=1 → PPV 1；se=sp=0 → PPV 0/LR− null；退化字段）+ auditSocialClaim（欺骗全通过 → bounded-task-only/claimable false/告警 general-deception-claim-not-supported；
 *     非欺骗全通过 → real-data-claimable；单因失败 15 种；空声明；退化）；
 *  8) runSocialSignalAudit + renderSocialSignalReport + CLI 八子命令 + 接线静态契约（13 导出/≥294 符号、sw、package identifiability:eval、run-all、ci.yml、ci_coverage、
 *     core_api、docs/API 模块行与 CLI 节、无 DOM）。
 *
 * 全部为合成冲突记录、理想化离散信号渠道与玩具博弈枚举及工具链验证；等价类只是给定样本/分箱/阈值下混淆图的连通分量闭包，
 * 经验贝叶斯上限只是样本内拟合上限，博弈/识别上限只说明该玩具模型内的策略性表达效应，不构成真实世界可识别性、真实测谎/欺骗检测能力、
 * 真实人类情绪/负荷识别准确率、真实读心或临床/商业净收益的证明；真实数据、伦理审批与外部效度仍待 ACC-02。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as I from '../assets/js/identifiability.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, tol = 2e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRoundtrip = (v) => same(v, clone(v));
const D = I.IDENTIFIABILITY_DEFAULTS;
const STRIP = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'caveat' ? undefined : v)));
const CAV = /不代表真实人类情绪\/负荷识别准确率/;
const SYMBOLS = ['IDENTIFIABILITY_DEFAULTS', 'observationDivergence', 'channelMutualInformation', 'identifiabilityClasses', 'simulateConflictRecords', 'auditIdentifiability', 'signalingChannel', 'simulateSignalingGame', 'strategicDetectionBound', 'deceptionBaseRateCeiling', 'auditSocialClaim', 'runSocialSignalAudit', 'renderSocialSignalReport'];

// ---------------------------------------------------------------------------
// 1) 默认值 / 散度 / 渠道互信息
// ---------------------------------------------------------------------------
try {
  const frozenOk = Object.isFrozen(D) && Object.isFrozen(D.conflict) && Object.isFrozen(D.synthetic) && Object.isFrozen(D.synthetic.labels) && Object.isFrozen(D.synthetic.observations)
    && Object.isFrozen(D.synthetic.emissions) && Object.isFrozen(D.synthetic.emissions.calm) && Object.isFrozen(D.channel) && Object.isFrozen(D.channel.types)
    && Object.isFrozen(D.channel.observations) && Object.isFrozen(D.channel.prior) && Object.isFrozen(D.channel.distributions) && Object.isFrozen(D.channel.distributions.calm)
    && Object.isFrozen(D.channel.actions) && Object.isFrozen(D.channel.actionCost) && Object.isFrozen(D.baseRate) && Object.isFrozen(D.claim) && Object.isFrozen(D.game) && isRoundtrip(D);
  const defOk = D.schemaVersion === '1.0' && D.evidenceLevel === 'synthetic_or_toolchain_only'
    && same(D.conflict, { criterion: 'tv', tvThreshold: 0.2, jsThreshold: 0.05, minLabelSamples: 5, minRecords: 6, binCount: 4, smoothing: 0 })
    && same(D.synthetic.labels, ['calm', 'joy', 'stress', 'load']) && same(D.synthetic.observations, ['low', 'mid', 'high'])
    && same(D.synthetic.emissions.calm, [0.7, 0.25, 0.05]) && same(D.synthetic.emissions.joy, [0.68, 0.27, 0.05]) && same(D.synthetic.emissions.stress, [0.08, 0.27, 0.65]) && same(D.synthetic.emissions.load, [0.1, 0.25, 0.65])
    && D.synthetic.perLabel === 30 && D.synthetic.seed === 20261224
    && same(D.channel.types, ['calm', 'stress']) && same(D.channel.observations, ['low', 'mid', 'high']) && same(D.channel.prior, [0.6, 0.4])
    && same(D.channel.distributions.calm, [0.6, 0.3, 0.1]) && same(D.channel.distributions.stress, [0.1, 0.3, 0.6]) && same(D.channel.distributions.neutral, [0.4, 0.4, 0.2])
    && same(D.channel.actions, ['truthful', 'mask', 'exaggerate', 'mimic']) && D.channel.maskStrength === 0.7 && D.channel.exaggerateGain === 0.3
    && same(D.channel.actionCost, { truthful: 0, mask: 0.15, exaggerate: 0.05, mimic: 0.25 })
    && same(D.baseRate, { sensitivity: 0.9, specificity: 0.9, prevalence: 0.1 }) && same(D.claim, { chanceLevel: 0.5, requireSignalAudit: true })
    && same(D.game, { tvPoolThreshold: 1e-9, accuracyTieTolerance: 1e-12 });

  // observationDivergence 手算：[.6,.4] vs [.2,.8] → TV .4；JS = .5·(.6log2 1.5+.4log2(2/3)) + .5·(.2log2 .5+.8log2 4/3) = .124511
  const dv = I.observationDivergence([0.6, 0.4], [0.2, 0.8]);
  const jsHand = 0.5 * (0.6 * Math.log2(0.6 / 0.4) + 0.4 * Math.log2(0.4 / 0.6)) + 0.5 * (0.2 * Math.log2(0.2 / 0.4) + 0.8 * Math.log2(0.8 / 0.6));
  const bcHand = Math.sqrt(0.6 * 0.2) + Math.sqrt(0.4 * 0.8);
  const dvOk = dv.available === true && dv.schema === 'microx-observation-divergence' && dv.nCategories === 2 && dv.tv === 0.4 && dv.jsBits === 0.124511 && near(dv.jsBits, jsHand, 2e-6)
    && dv.overlap === 0.6 && dv.bhattacharyya === 0.912096 && near(dv.bhattacharyya, bcHand, 2e-6) && dv.hellingerSq === 0.087904 && dv.identical === false && dv.noAccuracyClaim === true && isRoundtrip(dv);
  const dId = I.observationDivergence([0.6, 0.4], [0.6, 0.4]);
  const dDis = I.observationDivergence([1, 0, 0], [0, 1, 0]);
  const dScale = I.observationDivergence([2, 1], [1, 1]);
  const dZero = I.observationDivergence([0.5, 0.5], [1, 0]);
  const dOk = dId.available && dId.tv === 0 && dId.jsBits === 0 && dId.overlap === 1 && dId.bhattacharyya === 1 && dId.hellingerSq === 0 && dId.identical === true
    && dDis.available && dDis.tv === 1 && dDis.jsBits === 1 && dDis.overlap === 0 && dDis.bhattacharyya === 0 && dDis.hellingerSq === 1 && dDis.identical === false
    && dScale.available && dScale.tv === 0.166667 && dScale.jsBits === 0.020721 && dScale.overlap === 0.833333 && dScale.bhattacharyya === 0.985599 && dScale.hellingerSq === 0.014401
    && dZero.available && dZero.tv === 0.5 && dZero.jsBits === 0.311278 && near(dZero.jsBits, 0.5 * (0.5 * Math.log2(0.5 / 0.75) + 0.5 * Math.log2(0.5 / 0.25)) + 0.5 * Math.log2(1 / 0.75), 2e-6)
    && dZero.overlap === 0.5 && dZero.bhattacharyya === 0.707107 && dZero.hellingerSq === 0.292893 && dZero.identical === false;
  const dvDeg = I.observationDivergence(null, []).reason === 'invalid-input' && I.observationDivergence('x', []).reason === 'invalid-input' && I.observationDivergence([], [1]).reason === 'empty-input'
    && I.observationDivergence([0.5, 0.5], [1, 0, 0]).reason === 'dim-mismatch' && I.observationDivergence([0, 0], [0.5, 0.5]).reason === 'invalid-distribution'
    && I.observationDivergence([0.5, -0.1], [0.5, 0.5]).reason === 'invalid-distribution' && I.observationDivergence([0.5, NaN], [0.5, 0.5]).reason === 'invalid-distribution'
    && I.observationDivergence([0.5, 0.5], null).reason === 'invalid-input';

  // channelMutualInformation 手算：H(T)=H(.6,.4)=.970951；marginal [.4,.3,.3] → H(O)=1.570951；H(O|T)=H(.6,.3,.1)=1.295462；MI=.275489；norm=.283731
  const ch = { calm: [0.6, 0.3, 0.1], stress: [0.1, 0.3, 0.6] };
  const mi = I.channelMutualInformation(ch, [0.6, 0.4]);
  const hC = -(0.6 * Math.log2(0.6) + 0.3 * Math.log2(0.3) + 0.1 * Math.log2(0.1));
  const miOk = mi.available === true && mi.schema === 'microx-channel-mi' && same(mi.types, ['calm', 'stress']) && same(mi.prior, [0.6, 0.4]) && same(mi.marginalObs, [0.4, 0.3, 0.3])
    && mi.typeEntropyBits === 0.970951 && near(mi.typeEntropyBits, -(0.6 * Math.log2(0.6) + 0.4 * Math.log2(0.4)), 2e-6) && mi.obsEntropyBits === 1.570951
    && mi.conditionalEntropyBits === 1.295462 && near(mi.conditionalEntropyBits, hC, 2e-6) && mi.typeGivenObsEntropyBits === 0.695462 && mi.miBits === 0.275489
    && near(mi.miBits, mi.obsEntropyBits - mi.conditionalEntropyBits, 3e-6) && mi.normalizedMi === 0.283731 && same(mi.warnings, []) && isRoundtrip(mi);
  const miU = I.channelMutualInformation(ch);
  const miArr = I.channelMutualInformation([[0.6, 0.3, 0.1], [0.1, 0.3, 0.6]], null);
  const miSame = I.channelMutualInformation([[0.6, 0.3, 0.1], [0.6, 0.3, 0.1]], [0.6, 0.4]);
  const miZero = I.channelMutualInformation([[1, 0], [0.6, 0.4]], [1, 0]);
  const miOk2 = miU.available && same(miU.prior, [0.5, 0.5]) && same(miU.marginalObs, [0.35, 0.3, 0.35]) && miU.miBits === 0.285829 && miU.normalizedMi === 0.285829 && miU.conditionalEntropyBits === 1.295462
    && miArr.available && same(miArr.types, ['type1', 'type2']) && miArr.miBits === miU.miBits
    && miSame.available && miSame.miBits === 0 && miSame.obsEntropyBits === 1.295462 && miSame.normalizedMi === 0
    && miZero.available && miZero.miBits === 0 && miZero.normalizedMi === null && same(miZero.warnings, ['zero-type-entropy', 'zero-obs-entropy']);
  const miDeg = I.channelMutualInformation(null, null).reason === 'invalid-input' && I.channelMutualInformation({}, null).reason === 'invalid-input'
    && I.channelMutualInformation([[1, 0], [0.5, 0.5, 0.5]], null).reason === 'invalid-channel' && I.channelMutualInformation([[1, -0.1], [0.5, 0.5]], null).reason === 'invalid-channel'
    && I.channelMutualInformation([[1, 0], [0.5]], null).reason === 'invalid-channel' && I.channelMutualInformation(ch, [0.5, 0.2, 0.3]).reason === 'invalid-prior'
    && I.channelMutualInformation(ch, [1, -1]).reason === 'invalid-prior' && I.channelMutualInformation(ch, [0, 0]).reason === 'invalid-prior';
  const ok = frozenOk && defOk && dvOk && dOk && dvDeg && miOk && miOk2 && miDeg;
  check('默认值冻结 + 散度手算（[.6,.4] vs [.2,.8] → TV .4、JS .124511、overlap .6、BC .912096、Hellinger² .087904；恒等 0/1/0；互斥 1/1/0/0/1；缩放归一化 [2,1] vs [1,1] → TV .166667/JS .020721；退化 8 类）+ 渠道互信息手算（默认渠道 prior [.6,.4]：H(T) .970951、H(O) 1.570951、H(O|T) 1.295462、H(T|O) .695462、MI .275489 bits、norm .283731；均匀先验 MI .285829；同分布 MI 0；退化先验 normalMI null 且告警 zero-type/obs-entropy；退化 8 类）', ok,
    JSON.stringify({ frozenOk, defOk, dvOk, dOk, dvDeg, miOk, miOk2, miDeg }));
} catch (err) {
  check('默认值 + 散度 + 互信息', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 2) 等价类 + 合成冲突记录
// ---------------------------------------------------------------------------
try {
  const pairsABC = [{ a: 'A', b: 'B', tv: 0, jsBits: 0 }, { a: 'A', b: 'C', tv: 1, jsBits: 1 }, { a: 'B', b: 'C', tv: 1, jsBits: 1 }];
  const cABC = I.identifiabilityClasses(pairsABC, ['A', 'B', 'C'], { tvThreshold: 0.2 });
  const cABCOk = cABC.available === true && cABC.schema === 'microx-identifiability-classes' && same(cABC.labels, ['A', 'B', 'C']) && cABC.pairs === 3 && cABC.criterion === 'tv' && cABC.thresholdUsed === 0.2
    && same(cABC.thresholds, { tvThreshold: 0.2, jsThreshold: 0.05 })
    && same(cABC.classes, [{ id: 'EC1', labels: ['A', 'B'], size: 2, identifiable: false, maxTv: 0, minSeparationTv: 1 }, { id: 'EC2', labels: ['C'], size: 1, identifiable: true, maxTv: 0, minSeparationTv: 1 }])
    && same(cABC.classOf, { A: 'EC1', B: 'EC1', C: 'EC2' }) && same(cABC.ambiguousClasses.map((c) => c.labels), [['A', 'B']]) && same(cABC.identifiableLabels, ['C']) && isRoundtrip(cABC);
  // 阈值：D/E TV .4、JS .124511
  const pairsDE = [{ a: 'D', b: 'E', tv: 0.4, jsBits: 0.124511 }];
  const c02 = I.identifiabilityClasses(pairsDE, ['D', 'E'], { tvThreshold: 0.2 });
  const c05 = I.identifiabilityClasses(pairsDE, ['D', 'E'], { tvThreshold: 0.5 });
  const cJs = I.identifiabilityClasses(pairsDE, ['D', 'E'], { criterion: 'js', jsThreshold: 0.1 });
  const cJs2 = I.identifiabilityClasses(pairsDE, ['D', 'E'], { criterion: 'js', jsThreshold: 0.2 });
  const thOk = c02.available && same(c02.identifiableLabels, ['D', 'E']) && c02.ambiguousClasses.length === 0 && same(c02.classes.map((c) => c.minSeparationTv), [0.4, 0.4]) && c02.classes.every((c) => c.identifiable && c.maxTv === 0)
    && c05.available && same(c05.identifiableLabels, []) && c05.ambiguousClasses.length === 1 && same(c05.classes[0], { id: 'EC1', labels: ['D', 'E'], size: 2, identifiable: false, maxTv: 0.4, minSeparationTv: null })
    && cJs.available && cJs.criterion === 'js' && cJs.thresholdUsed === 0.1 && same(cJs.identifiableLabels, ['D', 'E'])
    && cJs2.available && same(cJs2.identifiableLabels, []) && cJs2.ambiguousClasses.length === 1 && cJs2.thresholdUsed === 0.2;
  // 链式合并 A~B(tv .1)、B~C(tv .15)、A~C(tv .6) → 阈值 .2 下连通分量闭包 [A,B,C]（类内 maxTv .6、与其它类无 → minSep null）；与 D 的 tv .7
  const cChain = I.identifiabilityClasses([{ a: 'A', b: 'B', tv: 0.1, jsBits: 0.01 }, { a: 'B', b: 'C', tv: 0.15, jsBits: 0.02 }, { a: 'A', b: 'C', tv: 0.6, jsBits: 0.3 }, { a: 'C', b: 'D', tv: 0.7, jsBits: 0.4 }], ['A', 'B', 'C', 'D'], { tvThreshold: 0.2 });
  const chainOk = cChain.available && same(cChain.classes.map((c) => c.labels), [['A', 'B', 'C'], ['D']]) && cChain.classes[0].maxTv === 0.6 && cChain.classes[0].minSeparationTv === 0.7
    && cChain.classes[1].minSeparationTv === 0.7 && same(cChain.identifiableLabels, ['D']) && cChain.classes[0].identifiable === false && cChain.classes[1].size === 1;
  // 无对：全部单元素、minSep null；pairs 输入为 {pairs,labels}；未知标签对忽略；重复对去重；自环忽略
  const cNone = I.identifiabilityClasses([], ['A', 'B'], {});
  const cFromAudit = I.identifiabilityClasses({ pairs: [...pairsABC, { a: 'A', b: 'B', tv: 0.9 }, { a: 'A', b: 'Z', tv: 0 }, { a: 'A', b: 'A', tv: 0 }], labels: ['A', 'B', 'C', 'D'] }, null, {});
  const cNoneOk = cNone.available && same(cNone.classes, [{ id: 'EC1', labels: ['A'], size: 1, identifiable: true, maxTv: 0, minSeparationTv: null }, { id: 'EC2', labels: ['B'], size: 1, identifiable: true, maxTv: 0, minSeparationTv: null }]) && same(cNone.identifiableLabels, ['A', 'B'])
    && cFromAudit.available && cFromAudit.pairs === 3 && same(cFromAudit.classes.map((c) => c.labels), [['A', 'B'], ['C'], ['D']]) && same(cFromAudit.identifiableLabels, ['C', 'D']);
  const cDeg = I.identifiabilityClasses(null, ['A']).reason === 'invalid-input' && I.identifiabilityClasses('x', ['A']).reason === 'invalid-input' && I.identifiabilityClasses([], [], {}).reason === 'empty-input'
    && I.identifiabilityClasses(pairsABC, [1, 2]).reason === 'invalid-labels' && I.identifiabilityClasses([{ a: 'A', b: 'B', tv: 0.1 }], null, {}).available === true
    && same(I.identifiabilityClasses([{ a: 'A', b: 'B', tv: 0.1 }], null, {}).labels, ['A', 'B']) && I.identifiabilityClasses([{ a: 'A', b: 'B', tv: 0.1 }, { a: 'A', b: 'C' }], null, {}).ambiguousClasses.length === 1;

  // 合成冲突记录
  const rec = I.simulateConflictRecords({});
  const recOk = rec.available === true && rec.reason === null && rec.schema === 'microx-conflict-synthetic' && rec.syntheticOnly === true && rec.noAccuracyClaim === true && rec.evidenceLevel === 'synthetic_only'
    && typeof rec.caveat === 'string' && rec.caveat.includes('ACC-02') && rec.n === 120 && rec.rows.length === 120
    && same(rec.labelCounts, { calm: 30, joy: 30, stress: 30, load: 30 }) && same(rec.observationCounts, { low: 51, mid: 25, high: 44 })
    && same(rec.rows.slice(0, 3), [{ t: 0, label: 'calm', observation: 'high' }, { t: 1, label: 'calm', observation: 'low' }, { t: 2, label: 'calm', observation: 'low' }])
    && same(rec.rows[119], { t: 119, label: 'load', observation: 'high' }) && same(rec.rows[118], { t: 118, label: 'load', observation: 'high' })
    && same(rec.options, { perLabel: 30, seed: 20261224, labels: ['calm', 'joy', 'stress', 'load'], observations: ['low', 'mid', 'high'], emissions: { calm: [0.7, 0.25, 0.05], joy: [0.68, 0.27, 0.05], stress: [0.08, 0.27, 0.65], load: [0.1, 0.25, 0.65] } })
    && same(rec.warnings, []) && isRoundtrip(rec) && same(rec, I.simulateConflictRecords({}))
    && !same(I.simulateConflictRecords({ seed: 7 }).rows, rec.rows) && same(I.simulateConflictRecords({ seed: 7 }).labelCounts, rec.labelCounts);
  // 自定义标签/观测/发射与确定性
  const recC = I.simulateConflictRecords({ labels: ['x', 'y'], observations: ['a', 'b'], emissions: { x: [0.9, 0.1], y: [0.2, 0.8] }, perLabel: 10, seed: 7 });
  const recCOk = recC.available && recC.n === 20 && same(recC.labelCounts, { x: 10, y: 10 }) && Object.values(recC.observationCounts).reduce((a, b) => a + b, 0) === 20 && Object.keys(recC.observationCounts).sort().join(',') === 'a,b'
    && same(recC.options.labels, ['x', 'y']) && same(recC.options.observations, ['a', 'b']) && same(recC.options.emissions, { x: [0.9, 0.1], y: [0.2, 0.8] }) && recC.options.perLabel === 10 && recC.options.seed === 7
    && same(recC.rows.slice(0, 2).map((r) => r.label), ['x', 'x']) && [recC.rows[0].observation, recC.rows[1].observation].every((v) => v === 'a' || v === 'b')
    && same(recC, I.simulateConflictRecords({ labels: ['x', 'y'], observations: ['a', 'b'], emissions: { x: [0.9, 0.1], y: [0.2, 0.8] }, perLabel: 10, seed: 7 }));
  // 发射矩阵未归一化自动归一化（[9,1] 等价 [.9,.1]）
  const recNorm = I.simulateConflictRecords({ labels: ['x', 'y'], observations: ['a', 'b'], emissions: { x: [9, 1], y: [2, 8] }, perLabel: 10, seed: 7 });
  const recNormOk = recNorm.available && same(recNorm.rows, recC.rows) && same(recNorm.options.emissions, { x: [0.9, 0.1], y: [0.2, 0.8] });
  const recDeg = I.simulateConflictRecords({ labels: ['a'] }).reason === 'invalid-labels' && I.simulateConflictRecords({ labels: ['a', 'a'] }).reason === 'invalid-labels'
    && I.simulateConflictRecords({ labels: ['a', ''] }).reason === 'invalid-labels' && I.simulateConflictRecords({ observations: ['x'] }).reason === 'invalid-observations'
    && I.simulateConflictRecords({ observations: ['x', 'x'] }).reason === 'invalid-observations'
    && I.simulateConflictRecords({ emissions: { calm: [1, 0] } }).reason === 'invalid-emissions' && I.simulateConflictRecords({ emissions: { calm: [1, 0, 0, 0], joy: [1, 0, 0], stress: [1, 0, 0, 0], load: [1, 0, 0, 0] } }).reason === 'invalid-emissions'
    && I.simulateConflictRecords({ emissions: { calm: [1, -0.1, 0, 0], joy: [1, 0, 0, 0], stress: [1, 0, 0, 0], load: [1, 0, 0, 0] } }).reason === 'invalid-emissions'
    && I.simulateConflictRecords({ emissions: { calm: [0, 0, 0, 0], joy: [1, 0, 0, 0], stress: [1, 0, 0, 0], load: [1, 0, 0, 0] } }).reason === 'invalid-emissions'
    && I.simulateConflictRecords({ emissions: 5 }).reason === 'invalid-emissions' && I.simulateConflictRecords(5).reason === 'invalid-input' && I.simulateConflictRecords(null).available === true
    && I.simulateConflictRecords({ perLabel: 0 }).n === 4 && I.simulateConflictRecords({ perLabel: 99999 }).n === 4 * 2000;
  const ok = cABCOk && thOk && chainOk && cNoneOk && cDeg && recOk && recCOk && recNormOk && recDeg;
  check('等价类（A~B/C 分离 → EC1[A,B] maxTv 0/minSep 1、EC2[C]；D/E TV .4：阈值 .2 可识别、阈值 .5 合并 maxTv .4/minSep .4、JS 阈值 .1 可识别/.2 合并；链式 A–B–C 连通分量闭包 3 元类 maxTv .6/minSep .7；无对单元素 minSep null；去重/未知标签忽略/无标签推断；退化）+ 合成冲突记录（120 行、calm/joy/stress/load 各 30、观测计数 low 51/mid 25/high 44、row0–2 与 row118–119、确定性、自定义 [x,y]/[a,b] 20 行、未归一化发射 [9,1] 等价、退化 12 类）', ok,
    JSON.stringify({ cABCOk, thOk, chainOk, cNoneOk, cDeg, recOk, recCOk, recNormOk, recDeg }));
} catch (err) {
  check('等价类 + 合成冲突记录', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 3) 可识别性审计
// ---------------------------------------------------------------------------
try {
  const mk = (arr) => arr.flatMap(([label, obs, n]) => Array.from({ length: n }, (_, i) => ({ label, observation: obs, t: i })));
  // 手算 A/B/C：A、B 各 10 条观测 x；C 10 条观测 y
  const abc = mk([['A', 'x', 10], ['B', 'x', 10], ['C', 'y', 10]]);
  const a = I.auditIdentifiability(abc);
  const aOk = a.available === true && a.reason === null && a.schema === 'microx-identifiability-audit' && a.noAccuracyClaim === true && a.evidenceLevel === 'synthetic_or_toolchain_only'
    && typeof a.caveat === 'string' && a.caveat.includes('ACC-02') && a.n === 30 && a.nInput === 30 && a.skipped === 0 && a.observationType === 'categorical' && a.binEdges === null
    && same(a.labels, ['A', 'B', 'C']) && same(a.excludedLabels, []) && same(a.bins, ['x', 'y']) && same(a.counts, { A: [10, 0], B: [10, 0], C: [0, 10] })
    && same(a.conditionals, { A: [1, 0], B: [1, 0], C: [0, 1] })
    && a.pairs.length === 3 && same(a.confusablePairs.map((p) => [p.a, p.b]), [['A', 'B']])
    && same(a.pairs[0], { a: 'A', b: 'B', tv: 0, jsBits: 0, overlap: 1, bhattacharyya: 1, confusable: true })
    && same(a.pairs[1], { a: 'A', b: 'C', tv: 1, jsBits: 1, overlap: 0, bhattacharyya: 0, confusable: false })
    && same(a.classes, [{ id: 'EC1', labels: ['A', 'B'], size: 2, identifiable: false, maxTv: 0, minSeparationTv: 1 }, { id: 'EC2', labels: ['C'], size: 1, identifiable: true, maxTv: 0, minSeparationTv: 1 }])
    && same(a.classOf, { A: 'EC1', B: 'EC1', C: 'EC2' }) && same(a.ambiguousClasses.map((c) => c.labels), [['A', 'B']]) && same(a.identifiableLabels, ['C'])
    && same(a.labelCounts, { A: 10, B: 10, C: 10 }) && same(a.labelPrior, { A: 0.333333, B: 0.333333, C: 0.333333 })
    && a.labelEntropyBits === 1.584963 && near(a.labelEntropyBits, Math.log2(3), 2e-6) && a.conditionalEntropyBits === 0.666667 && a.mutualInformationBits === 0.918296 && a.normalizedMi === 0.57938
    && a.conflictMass === 0.666667 && a.conflictBinCount === 1 && a.obsBins.length === 2 && a.conflictBins.length === 1
    && same(a.obsBins[0], { bin: 'x', n: 20, labelCounts: { A: 10, B: 10, C: 0 }, labelPosterior: { A: 0.5, B: 0.5, C: 0 }, majorityLabel: 'A', majorityShare: 0.5, impurity: 0.5, entropyBits: 1, mixed: true })
    && same(a.obsBins[1], { bin: 'y', n: 10, labelCounts: { A: 0, B: 0, C: 10 }, labelPosterior: { A: 0, B: 0, C: 1 }, majorityLabel: 'C', majorityShare: 1, impurity: 0, entropyBits: 0, mixed: false })
    && a.empiricalBayesAccuracy === 0.666667 && a.empiricalBayesError === 0.333333 && a.majorityBaselineAccuracy === 0.333333 && a.accuracyGainOverMajority === 0.333333 && a.majorityLabelOverall === 'A'
    && same(a.thresholds, { criterion: 'tv', tvThreshold: 0.2, jsThreshold: 0.05, minLabelSamples: 5, minRecords: 6, smoothing: 0 }) && same(a.options, { binCount: 4, binEdges: null, numeric: false })
    && same(a.warnings, ['ambiguous-equivalence-class', 'conflict-bins-present']) && isRoundtrip(a) && same(a, I.auditIdentifiability(abc));

  // D/E 部分重叠：TV .4、JS .124511；阈值 .2 可识别；.5 合并；JS 判据；平滑
  const de = mk([['D', 'x', 6], ['D', 'y', 4], ['E', 'x', 2], ['E', 'y', 8]]);
  const d02 = I.auditIdentifiability(de, { tvThreshold: 0.2, minLabelSamples: 5 });
  const d05 = I.auditIdentifiability(de, { tvThreshold: 0.5 });
  const dJs = I.auditIdentifiability(de, { criterion: 'js', jsThreshold: 0.1 });
  const dSm = I.auditIdentifiability(de, { smoothing: 1 });
  const deOk = d02.available && same(d02.conditionals, { D: [0.6, 0.4], E: [0.2, 0.8] }) && same(d02.identifiableLabels, ['D', 'E']) && d02.ambiguousClasses.length === 0
    && same(d02.pairs[0], { a: 'D', b: 'E', tv: 0.4, jsBits: 0.124511, overlap: 0.6, bhattacharyya: 0.912096, confusable: false })
    && d02.labelEntropyBits === 1 && d02.conditionalEntropyBits === 0.875489 && d02.mutualInformationBits === 0.124511 && d02.normalizedMi === 0.124511
    && d02.conflictMass === 1 && d02.conflictBinCount === 2 && d02.empiricalBayesAccuracy === 0.7 && d02.empiricalBayesError === 0.3 && d02.majorityBaselineAccuracy === 0.5 && d02.accuracyGainOverMajority === 0.2
    && same(d02.conflictBins[0], { bin: 'x', n: 8, labelCounts: { D: 6, E: 2 }, labelPosterior: { D: 0.75, E: 0.25 }, majorityLabel: 'D', majorityShare: 0.75, impurity: 0.25, entropyBits: 0.811278, mixed: true })
    && same(d02.conflictBins[1], { bin: 'y', n: 12, labelCounts: { D: 4, E: 8 }, labelPosterior: { D: 0.333333, E: 0.666667 }, majorityLabel: 'E', majorityShare: 0.666667, impurity: 0.333333, entropyBits: 0.918296, mixed: true })
    && d02.warnings.length === 1 && d02.warnings[0] === 'conflict-bins-present' && d02.majorityLabelOverall === 'D'
    && d05.available && same(d05.identifiableLabels, []) && d05.ambiguousClasses.length === 1 && same(d05.classes[0], { id: 'EC1', labels: ['D', 'E'], size: 2, identifiable: false, maxTv: 0.4, minSeparationTv: null })
    && same(d05.warnings, ['ambiguous-equivalence-class', 'no-identifiable-labels', 'conflict-bins-present'])
    && dJs.available && dJs.thresholds.criterion === 'js' && same(dJs.identifiableLabels, ['D', 'E'])
    && dSm.available && same(dSm.conditionals, { D: [0.583333, 0.416667], E: [0.25, 0.75] }) && same(dSm.pairs[0], { a: 'D', b: 'E', tv: 0.333333, jsBits: 0.084295, overlap: 0.666667, bhattacharyya: 0.940898, confusable: false })
    && dSm.classes[0].minSeparationTv === 0.333333 && dSm.empiricalBayesAccuracy === 0.7 && dSm.mutualInformationBits === 0.124511 && dSm.warnings.includes('smoothing-applied') && dSm.thresholds.smoothing === 1;

  // 默认合成数据审计快照
  const rec = I.simulateConflictRecords({});
  const aud = I.auditIdentifiability(rec.rows);
  const audOk = aud.available && aud.n === 120 && same(aud.labels, ['calm', 'joy', 'load', 'stress']) && same(aud.bins, ['high', 'low', 'mid']) && aud.pairs.length === 6 && aud.confusablePairs.length === 2
    && same(aud.confusablePairs.map((p) => [p.a, p.b, p.tv, p.jsBits]), [['calm', 'joy', 0.133333, 0.04836], ['load', 'stress', 0.1, 0.025932]])
    && same(aud.classes, [{ id: 'EC1', labels: ['calm', 'joy'], size: 2, identifiable: false, maxTv: 0.133333, minSeparationTv: 0.633333 }, { id: 'EC2', labels: ['load', 'stress'], size: 2, identifiable: false, maxTv: 0.1, minSeparationTv: 0.633333 }])
    && same(aud.ambiguousClasses.map((c) => c.labels), [['calm', 'joy'], ['load', 'stress']]) && same(aud.identifiableLabels, []) && same(aud.classOf, { calm: 'EC1', joy: 'EC1', load: 'EC2', stress: 'EC2' })
    && same(aud.counts, { calm: [2, 23, 5], joy: [0, 21, 9], load: [21, 2, 7], stress: [21, 5, 4] })
    && same(aud.conditionals, { calm: [0.066667, 0.766667, 0.166667], joy: [0, 0.7, 0.3], load: [0.7, 0.066667, 0.233333], stress: [0.7, 0.166667, 0.133333] })
    && aud.labelEntropyBits === 2 && aud.conditionalEntropyBits === 1.512059 && aud.mutualInformationBits === 0.487941 && aud.normalizedMi === 0.243971
    && aud.conflictMass === 1 && aud.conflictBinCount === 3 && same(aud.obsBins.map((b) => [b.bin, b.n, b.majorityLabel, b.majorityShare, b.impurity, b.entropyBits, b.mixed]), [['high', 44, 'load', 0.477273, 0.522727, 1.22131, true], ['low', 51, 'calm', 0.45098, 0.54902, 1.556931, true], ['mid', 25, 'joy', 0.36, 0.64, 1.932238, true]])
    && aud.empiricalBayesAccuracy === 0.441667 && aud.empiricalBayesError === 0.558333 && aud.majorityBaselineAccuracy === 0.25 && aud.accuracyGainOverMajority === 0.191667
    && aud.majorityLabelOverall === 'calm' && same(aud.warnings, ['ambiguous-equivalence-class', 'no-identifiable-labels', 'conflict-bins-present']) && isRoundtrip(aud);

  // 数值分箱：P 6×.1 + 2×.9；Q 6×.7；R 3×.4 + 1×.5 → binEdges [0,.5,1]
  const numRows = [
    ...Array.from({ length: 6 }, (_, i) => ({ label: 'P', observation: 0.1 + i * 0.01 })), ...Array.from({ length: 6 }, (_, i) => ({ label: 'Q', observation: 0.7 + i * 0.01 })),
    ...Array.from({ length: 2 }, (_, i) => ({ label: 'P', observation: 0.9 + i * 0.01 })), { label: 'R', observation: 0.5 }, ...Array.from({ length: 3 }, (_, i) => ({ label: 'R', observation: 0.4 })),
  ];
  const nA = I.auditIdentifiability(numRows, { binEdges: [0, 0.5, 1], minLabelSamples: 3 });
  const nOk = nA.available && nA.observationType === 'numeric-binned' && same(nA.labels, ['P', 'Q', 'R']) && same(nA.binEdges, [0, 0.5, 1]) && same(nA.bins, ['b0', 'b1'])
    && same(nA.counts, { P: [6, 2], Q: [0, 6], R: [3, 1] }) && same(nA.conditionals, { P: [0.75, 0.25], Q: [0, 1], R: [0.75, 0.25] })
    && same(nA.classes, [{ id: 'EC1', labels: ['P', 'R'], size: 2, identifiable: false, maxTv: 0, minSeparationTv: 0.75 }, { id: 'EC2', labels: ['Q'], size: 1, identifiable: true, maxTv: 0, minSeparationTv: 0.75 }])
    && same(nA.identifiableLabels, ['Q']) && nA.labelEntropyBits === 1.530493 && nA.conditionalEntropyBits === 1.071345 && nA.mutualInformationBits === 0.459148 && nA.normalizedMi === 0.3
    && nA.empiricalBayesAccuracy === 0.666667 && nA.majorityBaselineAccuracy === 0.444444 && nA.conflictMass === 1
    && same(nA.obsBins[0], { bin: 'b0', n: 9, labelCounts: { P: 6, Q: 0, R: 3 }, labelPosterior: { P: 0.666667, Q: 0, R: 0.333333 }, majorityLabel: 'P', majorityShare: 0.666667, impurity: 0.333333, entropyBits: 0.918296, mixed: true, range: [0, 0.5] })
    && same(nA.obsBins[1], { bin: 'b1', n: 9, labelCounts: { P: 2, Q: 6, R: 1 }, labelPosterior: { P: 0.222222, Q: 0.666667, R: 0.111111 }, majorityLabel: 'Q', majorityShare: 0.666667, impurity: 0.333333, entropyBits: 1.224394, mixed: true, range: [0.5, 1] })
    && same(nA.options, { binCount: 4, binEdges: [0, 0.5, 1], numeric: true }) && same(nA.warnings, ['ambiguous-equivalence-class', 'conflict-bins-present']);
  const nAuto = I.auditIdentifiability(numRows, { binCount: 3, minLabelSamples: 3 });
  const nAutoOk = nAuto.available && same(nAuto.binEdges, [0.1, 0.37, 0.64, 0.91]) && same(nAuto.bins, ['b0', 'b1', 'b2']) && nAuto.mutualInformationBits === 1.169925 && nAuto.empiricalBayesAccuracy === 0.888889
    && same(nAuto.identifiableLabels, ['P', 'Q', 'R']) && same(nAuto.classes.map((c) => c.minSeparationTv), [0.75, 0.75, 1]) && same(nAuto.options, { binCount: 3, binEdges: null, numeric: true }) && same(nAuto.warnings, ['conflict-bins-present']);
  const nClamp = I.auditIdentifiability([...numRows, { label: 'P', observation: -1 }, { label: 'Q', observation: 5 }], { binEdges: [0, 0.5, 1], minLabelSamples: 3 });
  const nClampOk = nClamp.available && nClamp.n === 20 && nClamp.skipped === 0 && same(nClamp.counts, { P: [7, 2], Q: [0, 7], R: [3, 1] }) && nClamp.warnings.includes('out-of-range-clamped');
  const nBad = I.auditIdentifiability(numRows, { binEdges: [0, 0.5, 0.4], minLabelSamples: 3 });
  const nBadOk = nBad.available && same(nBad.binEdges, [0.1, 0.3025, 0.505, 0.7075, 0.91]) && same(nBad.options, { binCount: 4, binEdges: null, numeric: true }) && nBad.warnings.includes('invalid-bin-edges-fallback-equal-width');
  // 混合观测（字符串 + 数值）→ 字符串类别模式（数值按字符串化）；排除标签 / 跳过非法行 / 别名
  const mixedRows = [...mk([['A', '0', 5], ['B', '1', 5], ['C', 'x', 5]]), ...Array.from({ length: 5 }, () => ({ label: 'A', observation: 0 })), { label: 'A', observation: 1 }, { label: 'B', observation: 'x' }];
  const mAud = I.auditIdentifiability(mixedRows);
  const mixedOk = mAud.available && mAud.observationType === 'categorical' && same(mAud.labels, ['A', 'B', 'C']) && mAud.n === 22 && same(mAud.bins, ['0', '1', 'x'])
    && same(mAud.counts, { A: [10, 1, 0], B: [0, 5, 1], C: [0, 0, 5] }) && mAud.empiricalBayesAccuracy === 0.909091;
  const exclRows = [...abc, { label: 'Z', observation: 'z' }, { label: 'Z', observation: 'z' }];
  const exAud = I.auditIdentifiability(exclRows);
  const exclOk = exAud.available && exAud.n === 30 && exAud.nInput === 32 && same(exAud.excludedLabels, [{ label: 'Z', n: 2 }]) && exAud.warnings.includes('labels-excluded') && !exAud.labels.includes('Z') && exAud.bins.length === 2;
  const junkAud = I.auditIdentifiability([...abc, null, { label: 'A' }, { label: 'A', observation: { x: 1 } }, { label: '', observation: 'x' }]);
  const aliasAud = I.auditIdentifiability(abc.map((r, i) => (i < 5 ? { ...r, state: r.label, obs: r.observation } : { ...r, condition: r.label, signal: r.observation })));
  const junkOk = junkAud.available && junkAud.skipped === 4 && junkAud.n === 30 && aliasAud.available && aliasAud.n === 30 && same(aliasAud.classes, a.classes) && aliasAud.identifiableLabels[0] === 'C';
  // criterion 回退；退化
  const crit = I.auditIdentifiability(abc, { criterion: 'weird' });
  const critOk = crit.available && crit.thresholds.criterion === 'tv' && crit.warnings.includes('invalid-criterion-fallback-tv') && same(crit.classes, a.classes);
  const degOk = I.auditIdentifiability(null).reason === 'invalid-input' && I.auditIdentifiability([]).reason === 'empty-input' && I.auditIdentifiability([{ foo: 1 }, null]).reason === 'no-valid-records'
    && I.auditIdentifiability(mk([['A', 'x', 3]])).reason === 'too-few-labels' && I.auditIdentifiability(mk([['A', 'x', 3], ['B', 'y', 3]])).reason === 'too-few-eligible-labels'
    && I.auditIdentifiability(mk([['A', 'x', 2], ['B', 'y', 2]]), { minLabelSamples: 1, minRecords: 10 }).reason === 'too-few-records'
    && I.auditIdentifiability([{ foo: 1 }]).reason === 'no-valid-records' && I.auditIdentifiability({ rows: abc }).n === 30;
  const ok = aOk && deOk && audOk && nOk && nAutoOk && nClampOk && nBadOk && mixedOk && exclOk && junkOk && critOk && degOk;
  check('可识别性审计：A/B/C 手算（EC1[A,B]/EC2[C]、H(label) 1.584963、H(label|obs) .666667、MI .918296/norm .57938、冲突质量 .666667、冲突箱 x n20 杂质 .5/熵 1、经验贝叶斯准确率 .666667/基线 .333333/增益 .333333）；D/E TV .4/JS .124511，阈值 .2 可识别、.5 合并、JS 判据、smoothing 1 → D [.583333,.416667]/E [.25,.75]/TV .333333；默认合成数据 → 2 歧义类 [calm,joy]/[load,stress] minSep .633333、可识别 []、MI .487941、EB 上限 .441667、冲突质量 1；数值分箱 binEdges [0,.5,1] → EC1[P,R]/EC2[Q]、EB .666667、MI .459148；自动等宽 3 箱、越界夹取、非法 binEdges 回退；混合观测/排除标签 Z(n2)/跳过 4 行/别名；非法 criterion 回退；退化 7 类', ok,
    JSON.stringify({ aOk, deOk, audOk, nOk, nAutoOk, nClampOk, nBadOk, mixedOk, exclOk, junkOk, critOk, degOk }));
} catch (err) {
  check('可识别性审计', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 4) 社会信号渠道
// ---------------------------------------------------------------------------
try {
  const ch = I.signalingChannel({});
  const chOk = ch.available === true && ch.schema === 'microx-signaling-channel' && ch.noAccuracyClaim === true && same(ch.types, ['calm', 'stress']) && same(ch.observations, ['low', 'mid', 'high'])
    && same(ch.prior, [0.6, 0.4]) && same(ch.neutral, [0.4, 0.4, 0.2]) && ch.maskStrength === 0.7 && ch.exaggerateGain === 0.3 && same(ch.actionsList, ['truthful', 'mask', 'exaggerate', 'mimic'])
    && same(ch.actionCost, { truthful: 0, mask: 0.15, exaggerate: 0.05, mimic: 0.25 })
    && same(ch.distributions, { calm: [0.6, 0.3, 0.1], stress: [0.1, 0.3, 0.6], neutral: [0.4, 0.4, 0.2] }) && same(ch.actions.calm.truthful, [0.6, 0.3, 0.1])
    && same(ch.actions.calm.mask, [0.46, 0.37, 0.17]) && same(ch.actions.calm.exaggerate, [0.714286, 0.285714, 0]) && same(ch.actions.calm.mimic, [0.1, 0.3, 0.6])
    && same(ch.actions.stress.truthful, [0.1, 0.3, 0.6]) && same(ch.actions.stress.mask, [0.31, 0.37, 0.32]) && same(ch.actions.stress.exaggerate, [0, 0.285714, 0.714286]) && same(ch.actions.stress.mimic, [0.6, 0.3, 0.1])
    && same(ch.warnings, []) && isRoundtrip(ch)
    // 手算验证：calm mask = .3·[.6,.3,.1]+.7·[.4,.4,.2] = [.46,.37,.17]；calm exaggerate = norm(max(0, 1.3·qt − .3·qo)) = [.75,.3,0]/1.05 = [.714286,.285714,0]
    && near(ch.actions.calm.mask[0], 0.3 * 0.6 + 0.7 * 0.4, 2e-6) && near(ch.actions.calm.mask[2], 0.3 * 0.1 + 0.7 * 0.2, 2e-6) && near(ch.actions.calm.exaggerate[0], 0.75 / 1.05, 2e-6)
    && near(ch.actions.stress.mask[0], 0.3 * 0.1 + 0.7 * 0.4, 2e-6) && near(ch.actions.stress.exaggerate[2], 0.75 / 1.05, 2e-6)
    && near(ch.actions.calm.truthful.reduce((a, b) => a + b, 0), 1, 1e-5) && near(ch.actions.stress.exaggerate.reduce((a, b) => a + b, 0), 1, 1e-5);
  // 自定义 2 观测渠道
  const cc = I.signalingChannel({ types: ['honest', 'deceptive'], observations: ['weak', 'strong'], distributions: { honest: [0.7, 0.3], deceptive: [0.2, 0.8], neutral: [0.5, 0.5] }, prior: [0.8, 0.2], maskStrength: 0.5, exaggerateGain: 0.5, actionCost: { mask: 0.2, bogus: 0.3 } });
  const ccOk = cc.available && same(cc.types, ['honest', 'deceptive']) && same(cc.observations, ['weak', 'strong']) && same(cc.prior, [0.8, 0.2]) && same(cc.neutral, [0.5, 0.5])
    && same(cc.actionCost, { truthful: 0, mask: 0.2, exaggerate: 0.05, mimic: 0.25 }) && same(cc.warnings, ['unknown-action-cost-bogus-ignored'])
    && same(cc.actions.honest.truthful, [0.7, 0.3]) && same(cc.actions.honest.mask, [0.6, 0.4]) && same(cc.actions.honest.exaggerate, [0.95, 0.05]) && same(cc.actions.honest.mimic, [0.2, 0.8])
    && same(cc.actions.deceptive.truthful, [0.2, 0.8]) && same(cc.actions.deceptive.mask, [0.35, 0.65]) && same(cc.actions.deceptive.exaggerate, [0, 1]) && same(cc.actions.deceptive.mimic, [0.7, 0.3]);
  // 非法成本回退 + 同分布 exaggerate 退化回退 + 自定义 prior 归一化
  const badCost = I.signalingChannel({ actionCost: { mask: 2, truthful: -1, mimic: 'x' } });
  const badCostOk = badCost.available && same(badCost.actionCost, { truthful: 0, mask: 0.15, exaggerate: 0.05, mimic: 0.25 })
    && same(badCost.warnings, ['invalid-action-cost-truthful-fallback-default', 'invalid-action-cost-mask-fallback-default', 'invalid-action-cost-mimic-fallback-default']);
  // 注意：警告顺序按 truthful/mask/exaggerate/mimic 遍历 → truthful、mask、mimic；与上面数组顺序不同则用 includes 判断
  const badCostWarnOk = ['invalid-action-cost-truthful-fallback-default', 'invalid-action-cost-mask-fallback-default', 'invalid-action-cost-mimic-fallback-default'].every((w) => badCost.warnings.includes(w)) && badCost.warnings.length === 3;
  const flat = I.signalingChannel({ observations: ['a', 'b'], distributions: { calm: [0.5, 0.5], stress: [0.5, 0.5], neutral: [0.5, 0.5] } });
  const flatOk = flat.available && same(flat.actions.calm.exaggerate, [0.5, 0.5]) && same(flat.actions.stress.mask, [0.5, 0.5]) && same(flat.warnings, []);
  const priorNorm = I.signalingChannel({ prior: [3, 1] });
  const priorOk = priorNorm.available && same(priorNorm.prior, [0.75, 0.25]) && same(priorNorm.actions, ch.actions);
  const gain0 = I.signalingChannel({ exaggerateGain: 0 });
  const gain0Ok = gain0.available && same(gain0.actions.calm.exaggerate, [0.6, 0.3, 0.1]) && same(gain0.actions.stress.exaggerate, [0.1, 0.3, 0.6]);
  const degOk = I.signalingChannel({ types: ['a'] }).reason === 'invalid-types' && I.signalingChannel({ types: ['a', 'a'] }).reason === 'invalid-types' && I.signalingChannel({ types: ['a', 'b', 'c'] }).reason === 'invalid-types'
    && I.signalingChannel({ observations: ['x'] }).reason === 'invalid-observations' && I.signalingChannel({ observations: ['x', 'x'] }).reason === 'invalid-observations'
    && I.signalingChannel({ distributions: { calm: [1, 0], stress: [1, 0, 0], neutral: [1, 0] } }).reason === 'invalid-channel'
    && I.signalingChannel({ distributions: { calm: [1, 0, 0], stress: [1, 0, 0] } }).reason === 'invalid-channel'
    && I.signalingChannel({ distributions: { calm: [1, -0.2, 0], stress: [1, 0, 0], neutral: [1, 0, 0] } }).reason === 'invalid-channel'
    && I.signalingChannel({ prior: [1, -1] }).reason === 'invalid-prior' && I.signalingChannel({ prior: [1, 2, 3] }).reason === 'invalid-prior' && I.signalingChannel({ prior: [0, 0] }).reason === 'invalid-prior'
    && I.signalingChannel({ prior: 5 }).reason === 'invalid-prior' && I.signalingChannel(5).reason === 'invalid-input' && I.signalingChannel(null).available === true;
  const ok = chOk && ccOk && badCostOk && badCostWarnOk && flatOk && priorOk && gain0Ok && degOk;
  check('社会信号渠道：默认动作分布手算（calm mask [.46,.37,.17]、stress mask [.31,.37,.32]、calm exaggerate [.714286,.285714,0]、stress exaggerate [0,.285714,.714286]、mimic 互换；truthful=原分布）；自定义 honest/deceptive 2 观测（honest mask [.6,.4]/exaggerate [.95,.05]；deceptive mask [.35,.65]/exaggerate [0,1]；未知成本告警、非法成本回退默认）；同分布 exaggerate 退化回退 [.5,.5]；prior [3,1] 归一化 [.75,.25]；exaggerateGain 0 → exaggerate=truthful；退化 12 类', ok,
    JSON.stringify({ chOk, ccOk, badCostOk, badCostWarnOk, flatOk, priorOk, gain0Ok, degOk }));
} catch (err) {
  check('社会信号渠道', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 5) 信号博弈
// ---------------------------------------------------------------------------
try {
  const game = I.simulateSignalingGame({});
  const eq = game.selected;
  const gameOk = game.available === true && game.schema === 'microx-signaling-game' && game.noAccuracyClaim === true && same(game.types, ['calm', 'stress']) && same(game.observations, ['low', 'mid', 'high'])
    && same(game.prior, [0.6, 0.4]) && game.baselineAccuracy === 0.6 && same(game.actionsList, ['truthful', 'mask', 'exaggerate', 'mimic']) && same(game.actionCost, { truthful: 0, mask: 0.15, exaggerate: 0.05, mimic: 0.25 })
    && game.senderStrategies.length === 16 && game.receiverRules.length === 8 && game.pureEquilibriumCount === 1 && game.equilibria.length === 1 && same(eq, game.equilibria[0])
    && same(game.receiverRules[4], { mask: 4, alarmSet: ['high'] }) && same(game.receiverRules[0], { mask: 0, alarmSet: [] })
    && same(eq, {
      senderId: 'exaggerate/mimic', sender: { calm: 'exaggerate', stress: 'mimic' }, receiver: { mask: 4, alarmSet: ['high'] },
      senderPayoff: { calm: 0.95, stress: 0.65 }, expectedSenderPayoff: 0.83, receiverAccuracy: 0.64, baselineAccuracy: 0.6, accuracyGain: 0.04, tv: 0.114286, pooling: false, leakageBits: 0.056423,
    })
    && game.selectedAccuracyGain === 0.04 && same(game.warnings, []) && isRoundtrip(game) && same(game, I.simulateSignalingGame({}));
  // 16 条发送者策略快照（id、动作、TV、互信息、池化、最优准确率、最优规则 mask）
  const ss = game.senderStrategies;
  const sRow = (id) => ss.find((s) => s.id === id);
  const stratOk = ss.length === 16 && same(ss.map((s) => s.id), ['truthful/truthful', 'truthful/mask', 'truthful/exaggerate', 'truthful/mimic', 'mask/truthful', 'mask/mask', 'mask/exaggerate', 'mask/mimic', 'exaggerate/truthful', 'exaggerate/mask', 'exaggerate/exaggerate', 'exaggerate/mimic', 'mimic/truthful', 'mimic/mask', 'mimic/exaggerate', 'mimic/mimic'])
    && same(sRow('truthful/truthful'), { ...sRow('truthful/truthful'), index: 0, actions: { calm: 'truthful', stress: 'truthful' }, tv: 0.5, leakageBits: 0.275489, pooling: false, receiverBestMasks: [4], receiverBestRule: { mask: 4, alarmSet: ['high'] }, receiverBestAccuracy: 0.78 })
    && sRow('truthful/mask').tv === 0.29 && sRow('truthful/mask').leakageBits === 0.078015 && sRow('truthful/mask').receiverBestAccuracy === 0.668 && same(sRow('truthful/mask').receiverBestMasks, [4])
    && sRow('truthful/exaggerate').tv === 0.614286 && sRow('truthful/exaggerate').receiverBestAccuracy === 0.825714
    && sRow('truthful/mimic').tv === 0 && sRow('truthful/mimic').leakageBits === 0 && sRow('truthful/mimic').pooling === true && sRow('truthful/mimic').receiverBestAccuracy === 0.6 && same(sRow('truthful/mimic').receiverBestMasks, [0])
    && sRow('mask/truthful').tv === 0.43 && sRow('mask/truthful').receiverBestAccuracy === 0.738
    && sRow('mask/mask').tv === 0.15 && sRow('mask/mask').leakageBits === 0.026554 && sRow('mask/mask').receiverBestAccuracy === 0.626
    && sRow('mask/mimic').tv === 0.14 && sRow('mask/mimic').pooling === false && sRow('mask/mimic').receiverBestAccuracy === 0.6 && same(sRow('mask/mimic').receiverBestMasks, [0])
    && sRow('exaggerate/truthful').receiverBestAccuracy === 0.84 && sRow('exaggerate/truthful').leakageBits === 0.488924
    && sRow('exaggerate/exaggerate').tv === 0.714286 && sRow('exaggerate/exaggerate').leakageBits === 0.693536 && sRow('exaggerate/exaggerate').receiverBestAccuracy === 0.885714 && sRow('exaggerate/exaggerate').pooling === false
    && same(sRow('exaggerate/mimic').receiverBestMasks, [4]) && sRow('exaggerate/mimic').receiverBestAccuracy === 0.64 && sRow('exaggerate/mimic').tv === 0.114286 && sRow('exaggerate/mimic').leakageBits === 0.056423
    && sRow('mimic/truthful').pooling === true && sRow('mimic/truthful').receiverBestAccuracy === 0.6 && same(sRow('mimic/truthful').receiverBestMasks, [0])
    && sRow('mimic/mask').tv === 0.28 && sRow('mimic/mask').receiverBestAccuracy === 0.664 && same(sRow('mimic/mask').receiverBestMasks, [1])
    && sRow('mimic/mimic').tv === 0.5 && sRow('mimic/mimic').leakageBits === 0.275489 && sRow('mimic/mimic').receiverBestAccuracy === 0.78 && same(sRow('mimic/mimic').receiverBestMasks, [1])
    && sRow('mimic/mimic').actions.calm === 'mimic' && sRow('mimic/mimic').actions.stress === 'mimic'
    // 手算 truthful/truthful：准确率 = .36+.18+.24 = .78；TV = .5·(|.6−.1|+|.3−.3|+|.1−.6|) = .5
    && near(sRow('truthful/truthful').receiverBestAccuracy, 0.6 * 0.6 + 0.6 * 0.3 + 0.4 * 0.6, 2e-6)
    // 手算 exaggerate/exaggerate：bayes = max(.428571,0)+max(.171429,.114286)+max(0,.285714) = .885714
    && near(sRow('exaggerate/exaggerate').receiverBestAccuracy, 0.6 * 0.714286 + 0.6 * 0.285714 + 0.4 * 0.714286, 2e-5);

  // 高成本变体：mimic 1/mask .9/exaggerate .9 → 唯一均衡 truthful/truthful@[high]（收益 calm .9/stress .4、期望 .7、准确率 .78、增益 .18、TV .5、leakageBits .275489）
  const g2 = I.simulateSignalingGame({ actionCost: { mimic: 1, mask: 0.9, exaggerate: 0.9 } });
  const g2Ok = g2.available && g2.pureEquilibriumCount === 1 && same(g2.warnings, []) && same(g2.selected, {
    senderId: 'truthful/truthful', sender: { calm: 'truthful', stress: 'truthful' }, receiver: { mask: 4, alarmSet: ['high'] },
    senderPayoff: { calm: 0.9, stress: 0.4 }, expectedSenderPayoff: 0.7, receiverAccuracy: 0.78, baselineAccuracy: 0.6, accuracyGain: 0.18, tv: 0.5, pooling: false, leakageBits: 0.275489,
  });
  // 自定义 2 观测渠道（honest/deceptive）：不变量（4 条规则、16 条策略、每个均衡的接收者规则都是对应发送者策略的最优规则、发送者动作是给定规则的最优反应）
  const cg = I.simulateSignalingGame({ types: ['honest', 'deceptive'], observations: ['weak', 'strong'], distributions: { honest: [0.7, 0.3], deceptive: [0.2, 0.8], neutral: [0.5, 0.5] }, prior: [0.8, 0.2], maskStrength: 0.5, exaggerateGain: 0.5, actionCost: { mask: 0.2, bogus: 0.3 } });
  const cgOk = cg.available && same(cg.types, ['honest', 'deceptive']) && same(cg.observations, ['weak', 'strong']) && same(cg.prior, [0.8, 0.2]) && cg.receiverRules.length === 4 && cg.senderStrategies.length === 16
    && cg.pureEquilibriumCount === cg.equilibria.length && cg.equilibria.every((e) => { const s = cg.senderStrategies.find((x) => x.id === e.senderId); return s && s.receiverBestMasks.includes(e.receiver.mask) && Math.abs(e.receiverAccuracy - s.receiverBestAccuracy) <= 2e-6; })
    && cg.equilibria.every((e) => { const t0 = cg.types[0]; const t1 = cg.types[1]; const br = cg.senderStrategies.filter((s) => s.actions[t0] === e.sender[t0] && s.actions[t1] === e.sender[t1])[0]; return !!br; })
    && cg.selected && cg.selected.sender && same(Object.keys(cg.selected.sender).sort(), ['deceptive', 'honest']) && cg.equilibria.every((e) => e.receiverAccuracy >= cg.baselineAccuracy - 1e-9)
    && cg.baselineAccuracy === 0.8;
  const degOk = I.simulateSignalingGame({ prior: [1, -1] }).reason === 'invalid-prior' && I.simulateSignalingGame({ types: ['a'] }).reason === 'invalid-types' && I.simulateSignalingGame(5).available === true
    && I.simulateSignalingGame(null).available === true && I.simulateSignalingGame(null).pureEquilibriumCount === 1 && I.simulateSignalingGame({ observations: ['x'] }).reason === 'invalid-observations';
  const ok = gameOk && stratOk && g2Ok && cgOk && degOk;
  check('策略性表达/掩饰信号博弈：默认唯一纯策略纳什均衡 exaggerate/mimic@告警 [high]（发送者收益 calm .95/stress .65/期望 .83；接收者准确率 .64、基线 .6、增益 .04；TV .114286；leakageBits .056423；pooling false）；16 条策略快照（truthful/truthful .78/.5/.275489；truthful/mimic 池化 0/.6@mask0；truthful/exaggerate .825714；mask/mask .626/.15；exaggerate/exaggerate .885714/.714286/.693536；mimic/mimic .78@mask1；mask/mimic .6@mask0 非池化 TV .14）；高成本变体唯一均衡 truthful/truthful@[high]（收益 .9/.4、期望 .7、准确率 .78、增益 .18）；自定义 honest/deceptive 2 观测渠道不变量（4 规则×16 策略、均衡接收者最优、准确率≥基线 .8）；退化', ok,
    JSON.stringify({ gameOk, stratOk, g2Ok, cgOk, degOk }));
} catch (err) {
  check('信号博弈', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 6) 策略性识别上限
// ---------------------------------------------------------------------------
try {
  const b = I.strategicDetectionBound({});
  const bb = b.bounds;
  const boundsOk = b.available === true && b.schema === 'microx-detection-bound' && b.noAccuracyClaim === true && same(b.types, ['calm', 'stress']) && same(b.observations, ['low', 'mid', 'high']) && same(b.prior, [0.6, 0.4])
    && b.strategies.length === 16 && b.comparableStrategyCount === 16 && same(b.warnings, ['pooling-nullifies-detection-advantage'])
    && bb.baselineAccuracy === 0.6 && bb.stackelbergValue === 0.6 && bb.maximinValue === 0.6 && bb.strategicLeakage === 0 && bb.minBayesAccuracy === 0.6 && bb.maxBayesAccuracy === 0.885714
    && bb.poolingStrategyCount === 2 && same(bb.stackelbergStrategies, ['truthful/mimic', 'mask/mimic', 'mimic/truthful', 'mimic/exaggerate'])
    && same(bb.maximinReceiverRule, { mask: 0, alarmSet: [] }) && bb.maximinAdversary === 'truthful/truthful'
    && same(bb.worstStrategy, { id: 'truthful/mimic', actions: { calm: 'truthful', stress: 'mimic' }, tv: 0, leakageBits: 0, pooling: true })
    && same(bb.bestStrategy, { id: 'exaggerate/exaggerate', actions: { calm: 'exaggerate', stress: 'exaggerate' }, tv: 0.714286, leakageBits: 0.693536 })
    && bb.perRuleWorst.length === 8 && same(bb.perRuleWorst[0], { mask: 0, worstAccuracy: 0.6, adversary: 'truthful/truthful', alarmSet: [] }) && same(bb.perRuleWorst[1], { mask: 1, worstAccuracy: 0.171428, adversary: 'exaggerate/exaggerate', alarmSet: ['low'] })
    && same(bb.perRuleWorst[2], { mask: 2, worstAccuracy: 0.492286, adversary: 'mask/exaggerate', alarmSet: ['mid'] }) && same(bb.perRuleWorst[3], { mask: 3, worstAccuracy: 0.114286, adversary: 'exaggerate/exaggerate', alarmSet: ['low', 'mid'] })
    && same(bb.perRuleWorst[4], { mask: 4, worstAccuracy: 0.28, adversary: 'mimic/mimic', alarmSet: ['high'] }) && same(bb.perRuleWorst[5], { mask: 5, worstAccuracy: 0.423428, adversary: 'exaggerate/mask', alarmSet: ['low', 'high'] })
    && same(bb.perRuleWorst[6], { mask: 6, worstAccuracy: 0.22, adversary: 'mimic/mimic', alarmSet: ['mid', 'high'] }) && same(bb.perRuleWorst[7], { mask: 7, worstAccuracy: 0.4, adversary: 'truthful/truthful', alarmSet: ['low', 'mid', 'high'] })
    && isRoundtrip(b) && same(b, I.strategicDetectionBound({}));
  const sRow = (id) => b.strategies.find((s) => s.id === id);
  const stratOk = sRow('truthful/truthful').bayesAccuracy === 0.78 && same(sRow('truthful/truthful').bestMasks, [4]) && sRow('truthful/truthful').tv === 0.5 && sRow('truthful/truthful').leakageBits === 0.275489 && sRow('truthful/truthful').pooling === false
    && sRow('exaggerate/exaggerate').bayesAccuracy === 0.885714 && sRow('exaggerate/exaggerate').tv === 0.714286 && sRow('exaggerate/exaggerate').leakageBits === 0.693536 && sRow('exaggerate/exaggerate').pooling === false
    && sRow('truthful/mimic').bayesAccuracy === 0.6 && same(sRow('truthful/mimic').bestMasks, [0]) && sRow('truthful/mimic').pooling === true && sRow('truthful/mimic').tv === 0
    && sRow('mask/mimic').bayesAccuracy === 0.6 && same(sRow('mask/mimic').bestMasks, [0]) && sRow('mask/mimic').pooling === false && sRow('mask/mimic').tv === 0.14 && sRow('mask/mimic').leakageBits === 0.015246
    && sRow('mimic/mimic').bayesAccuracy === 0.78 && same(sRow('mimic/mimic').bestMasks, [1]) && sRow('mimic/mimic').tv === 0.5
    && sRow('truthful/exaggerate').bayesAccuracy === 0.825714 && sRow('mimic/mask').bayesAccuracy === 0.664 && same(sRow('mimic/mask').bestMasks, [1])
    && near(sRow('truthful/truthful').bayesAccuracy, 0.6 * 0.6 + 0.6 * 0.3 + 0.4 * 0.6, 2e-6) && near(sRow('exaggerate/exaggerate').bayesAccuracy, 0.6 * 0.714286 + 0.6 * 0.285714 + 0.4 * 0.714286, 2e-5);
  // 均匀先验：baseline/Stackelberg/maximin .5、池化策略 2 个（truthful/mimic 与 mimic/truthful）
  const bu = I.strategicDetectionBound({ prior: [0.5, 0.5] });
  const buOk = bu.available && same(bu.prior, [0.5, 0.5]) && bu.bounds.baselineAccuracy === 0.5 && bu.bounds.stackelbergValue === 0.5 && bu.bounds.maximinValue === 0.5 && bu.bounds.strategicLeakage === 0
    && bu.bounds.poolingStrategyCount === 2 && same(bu.bounds.stackelbergStrategies, ['truthful/mimic', 'mimic/truthful']) && same(bu.bounds.maximinReceiverRule, { mask: 0, alarmSet: [] })
    && bu.bounds.maximinAdversary === 'truthful/truthful' && same(bu.warnings, ['pooling-nullifies-detection-advantage']) && bu.bounds.minBayesAccuracy === 0.5 && bu.bounds.maxBayesAccuracy === 0.857143;
  // exaggerateGain 0：exaggerate 退化为 truthful → 最高贝叶斯准确率 .78（不再有 .885714）
  const bg0 = I.strategicDetectionBound({ exaggerateGain: 0 });
  const bg0Ok = bg0.available && bg0.bounds.maxBayesAccuracy === 0.78 && bg0.bounds.baselineAccuracy === 0.6 && bg0.bounds.stackelbergValue === 0.6 && bg0.bounds.maximinValue === 0.6 && bg0.bounds.strategicLeakage === 0
    && same(bg0.bounds.stackelbergStrategies, ['truthful/mimic', 'mask/mimic', 'exaggerate/mimic', 'mimic/truthful', 'mimic/exaggerate']) && bg0.bounds.poolingStrategyCount === 4;
  const degOk = I.strategicDetectionBound({ prior: [0, 0] }).reason === 'invalid-prior' && I.strategicDetectionBound({ types: ['x'] }).reason === 'invalid-types' && I.strategicDetectionBound(5).available === true
    && I.strategicDetectionBound(null).available === true && I.strategicDetectionBound(null).bounds.stackelbergValue === 0.6 && isRoundtrip(bu) && isRoundtrip(bg0);
  const ok = boundsOk && stratOk && buOk && bg0Ok && degOk;
  check('策略性识别上限：默认 bounds（baseline/Stackelberg/maximin 均 .6、strategicLeakage 0、minBayes .6、maxBayes .885714、池化策略 2 个、stackelbergStrategies [truthful/mimic, mask/mimic, mimic/truthful, mimic/exaggerate]、maximin 规则 [] 对抗 truthful/truthful、worst truthful/mimic、best exaggerate/exaggerate .714286/.693536）；8 条 perRuleWorst 快照（规则 [] → .6；[low] → .171428；[mid] → .492286；[high] → .28；全告警 → .4）；策略快照（truthful/truthful .78/.5/.275489；exaggerate/exaggerate .885714；mimic/mimic .78@mask1；mask/mimic 非池化 .6 TV .14）；均匀先验 → 全 .5、池化策略 [truthful/mimic, mimic/truthful]、max .857143；exaggerateGain 0 → maxBayes .78、poolingStrategyCount 4；告警 pooling-nullifies-detection-advantage；退化', ok,
    JSON.stringify({ boundsOk, stratOk, buOk, bg0Ok, degOk }));
} catch (err) {
  check('策略性识别上限', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 7) 基率上限 + 声明审计
// ---------------------------------------------------------------------------
try {
  const br = I.deceptionBaseRateCeiling({});
  const brOk = br.available === true && br.schema === 'microx-detection-base-rate' && br.noAccuracyClaim === true && br.sensitivity === 0.9 && br.specificity === 0.9 && br.prevalence === 0.1
    && br.ppv === 0.5 && near(br.ppv, (0.9 * 0.1) / (0.9 * 0.1 + 0.1 * 0.9), 2e-6) && br.npv === 0.987805 && br.accuracy === 0.9 && br.alarmRate === 0.18 && br.falseAlarmShare === 0.5 && br.falseDiscoveryRate === 0.5
    && br.truePositiveRate === 0.9 && br.falsePositiveRate === 0.1 && br.missRate === 0.1 && br.likelihoodRatioPos === 9 && br.likelihoodRatioNeg === 0.111111
    && same(br.cellProbabilities, { tp: 0.09, fp: 0.09, fn: 0.01, tn: 0.81 }) && same(br.warnings, []) && isRoundtrip(br)
    && same(br, I.deceptionBaseRateCeiling({ sensitivity: 0.9, specificity: 0.9, prevalence: 0.1 })) && I.deceptionBaseRateCeiling(null).available === true && I.deceptionBaseRateCeiling(null).ppv === 0.5;
  const br2 = I.deceptionBaseRateCeiling({ sensitivity: 0.9, specificity: 0.9, prevalence: 0.05 });
  const br3 = I.deceptionBaseRateCeiling({ sensitivity: 1, specificity: 1, prevalence: 0.1 });
  const br4 = I.deceptionBaseRateCeiling({ sensitivity: 0, specificity: 0, prevalence: 0.1 });
  const brOk2 = br2.available && br2.ppv === 0.321429 && near(br2.ppv, 0.045 / 0.14, 2e-6) && br2.npv === 0.994186 && br2.accuracy === 0.9 && br2.alarmRate === 0.14 && br2.falseAlarmShare === 0.678571
    && same(br2.cellProbabilities, { tp: 0.045, fp: 0.095, fn: 0.005, tn: 0.855 })
    && br3.available && br3.ppv === 1 && br3.npv === 1 && br3.accuracy === 1 && br3.falseAlarmShare === 0 && br3.alarmRate === 0.1 && br3.likelihoodRatioPos === null && br3.likelihoodRatioNeg === 0 && br3.warnings.length === 0
    && br4.available && br4.ppv === 0 && br4.npv === 0 && br4.accuracy === 0 && br4.alarmRate === 0.9 && br4.falseAlarmShare === 1 && br4.likelihoodRatioPos === 0 && br4.likelihoodRatioNeg === null
    && br4.warnings.length === 0;
  const brDeg = I.deceptionBaseRateCeiling({ sensitivity: 1.1 }).reason === 'invalid-parameters' && I.deceptionBaseRateCeiling({ sensitivity: 1.1 }).field === 'sensitivity'
    && I.deceptionBaseRateCeiling({ sensitivity: 'x' }).field === 'sensitivity' && I.deceptionBaseRateCeiling({ sensitivity: NaN }).field === 'sensitivity'
    && I.deceptionBaseRateCeiling({ specificity: -0.1 }).field === 'specificity' && I.deceptionBaseRateCeiling({ specificity: 'high' }).field === 'specificity'
    && I.deceptionBaseRateCeiling({ prevalence: 0 }).field === 'prevalence' && I.deceptionBaseRateCeiling({ prevalence: 1 }).field === 'prevalence' && I.deceptionBaseRateCeiling({ prevalence: -0.2 }).field === 'prevalence'
    && I.deceptionBaseRateCeiling({ prevalence: 0 }).available === false && I.deceptionBaseRateCeiling(5).available === true;

  // auditSocialClaim
  const goodDecep = { claimId: 'd1', target: 'deception', task: 'constrained-game', taskBoundaryDeclared: true, cueScope: 'multimodal', realDataVerified: true, independentTest: true, preRegistered: true, channelAudited: true, strategicGameAudited: true, claimedMetric: 0.82, ci95: [0.76, 0.88], chanceLevel: 0.5 };
  const goodState = { claimId: 's1', target: 'stress', task: 'constrained-game', cueScope: 'multimodal', realDataVerified: true, independentTest: true, preRegistered: true, channelAudited: true, strategicGameAudited: true, claimedMetric: 0.8, ci95: [0.72, 0.86] };
  const gateIds = ['task-scope', 'cue-scope', 'real-data-verified', 'independent-test', 'pre-registered', 'signal-audited', 'uncertainty'];
  const cd = I.auditSocialClaim(goodDecep, {});
  const cdOk = cd.available === true && cd.schema === 'microx-social-claim-audit' && cd.noAccuracyClaim === true && cd.claimId === 'd1' && cd.target === 'deception' && cd.isDeception === true
    && cd.support === 'bounded-task-only' && cd.claimable === false && same(cd.reasons, []) && same(cd.warnings, ['general-deception-claim-not-supported', 'verification-caller-declared'])
    && same(cd.gates.map((g) => g.id), gateIds) && cd.gates.every((g) => g.passed === true && g.reason === null) && cd.gates[2].detail.callerDeclared === true && cd.gates[6].passed === true
    && near(cd.gates[6].detail.claimedMetric, 0.82) && same(cd.options, { chanceLevel: 0.5, requireSignalAudit: true })
    && same(cd.declared, { task: 'constrained-game', taskBoundaryDeclared: true, cueScope: 'multimodal', realDataVerified: true, independentTest: true, preRegistered: true, channelAudited: true, strategicGameAudited: true, claimedMetric: 0.82, ci95: [0.76, 0.88] })
    && isRoundtrip(cd);
  const cs = I.auditSocialClaim(goodState, {});
  const csOk = cs.available && cs.isDeception === false && cs.support === 'real-data-claimable' && cs.claimable === true && same(cs.reasons, []) && same(cs.warnings, ['verification-caller-declared']) && cs.gates.every((g) => g.passed);
  const cv = (patch, opts) => I.auditSocialClaim({ ...goodDecep, ...patch }, opts);
  const vOk = cv({ task: 'unconstrained-life' }).support === 'not-supportable' && same(cv({ task: 'unconstrained-life' }).reasons, ['unconstrained-deception-not-supported'])
    && same(cv({ taskBoundaryDeclared: false }).reasons, ['task-boundary-not-declared']) && same(cv({ task: 'other' }).reasons, ['unconstrained-deception-not-supported'])
    && same(cv({ cueScope: 'face-only' }).reasons, ['face-only-insufficient']) && same(cv({ cueScope: 'thermal' }).reasons, ['cue-scope-insufficient']) && same(cv({ cueScope: undefined }).reasons, ['cue-scope-insufficient'])
    && same(cv({ realDataVerified: false }).reasons, ['real-data-unverified']) && !cv({ realDataVerified: false }).warnings.includes('verification-caller-declared')
    && same(cv({ independentTest: false }).reasons, ['evaluation-not-independent']) && same(cv({ preRegistered: false }).reasons, ['not-preregistered'])
    && same(cv({ channelAudited: false }).reasons, ['channel-not-audited']) && same(cv({ strategicGameAudited: false, channelAudited: true }).reasons, ['strategic-game-not-audited'])
    && cv({ channelAudited: false, strategicGameAudited: false }, { requireSignalAudit: false }).support === 'bounded-task-only' && cv({ channelAudited: false, strategicGameAudited: false }, { requireSignalAudit: false }).warnings.includes('signal-audit-not-required')
    && same(cv({ ci95: undefined }).reasons, ['metric-uncertain']) && same(cv({ ci95: [0.8, 0.7] }).reasons, ['metric-uncertain']) && same(cv({ ci95: [0.76] }).reasons, ['metric-uncertain'])
    && same(cv({ claimedMetric: 0.5, ci95: [0.45, 0.6] }).reasons, ['metric-not-above-chance']) && same(cv({ claimedMetric: 0.4, ci95: [0.3, 0.5] }).reasons, ['metric-not-above-chance'])
    && same(cv({ claimedMetric: 0.62, ci95: [0.48, 0.78] }).reasons, ['metric-not-significant']) && same(cv({ claimedMetric: 0.5, ci95: [0.4, 0.6] }).reasons, ['metric-not-above-chance'])
    && same(cv({ claimedMetric: 'high' }).reasons, ['metric-uncertain']) && same(cv({ claimedMetric: NaN }).reasons, ['metric-uncertain'])
    && cv({ claimedMetric: undefined, ci95: undefined }).support === 'bounded-task-only' && cv({ claimedMetric: 0.6, ci95: [0.56, 0.64] }, { chanceLevel: 0.55 }).support === 'bounded-task-only'
    && cv({ claimedMetric: 0.6, ci95: [0.54, 0.64] }, { chanceLevel: 0.55 }).reasons[0] === 'metric-not-significant' && cv({ target: 'lying' }).isDeception === true && cv({ target: 'lying' }).support === 'bounded-task-only'
    && cv({ target: 'concealment' }).isDeception === true && cv({ target: '欺骗' }).isDeception === true && cv({ target: 'DECEPTION' }).isDeception === true && cv({ target: 'stress-detection' }).isDeception === false
    && cv({ target: 'stress-detection' }).support === 'real-data-claimable'
    && I.auditSocialClaim({ ...goodState, cueScope: 'face-only' }).support === 'real-data-claimable' && I.auditSocialClaim({ ...goodState, cueScope: 'face-only' }).warnings.includes('face-only-limited')
    && I.auditSocialClaim({}, {}).support === 'not-supportable' && same(I.auditSocialClaim({}, {}).reasons, ['real-data-unverified', 'evaluation-not-independent', 'not-preregistered', 'channel-not-audited'])
    && same(I.auditSocialClaim({}, {}).warnings, []) && I.auditSocialClaim(null).reason === 'invalid-claim' && I.auditSocialClaim('x').reason === 'invalid-claim' && I.auditSocialClaim([]).reason === 'invalid-claim';
  const ok = brOk && brOk2 && brDeg && cdOk && csOk && vOk;
  check('基率上限手算（默认 se .9/sp .9/π .1 → PPV .5、NPV .987805、accuracy .9、alarmRate .18、falseAlarmShare .5、LR+ 9、LR− .111111、四格 .09/.09/.01/.81；π .05 → PPV .321429/NPV .994186/alarmRate .14/falseAlarmShare .678571；se=sp=1 → PPV 1/LR+ null；se=sp=0 → PPV 0/LR− null；退化字段 9 类）+ 社会信号/欺骗检测声明审计（欺骗全通过 → bounded-task-only/claimable false/告警 general-deception-claim-not-supported+verification-caller-declared；非欺骗全通过 → real-data-claimable/claimable true；单因失败：unconstrained/task-boundary/face-only/cue-scope/real-data/independent/preregistered/channel/strategic-game/metric-uncertain×4/metric-not-above-chance×3/metric-not-significant；requireSignalAudit false；target 别名 lying/concealment/欺骗/DECEPTION；非欺骗 face-only 告警 face-only-limited；空声明 not-supportable；退化 invalid-claim）', ok,
    JSON.stringify({ brOk, brOk2, brDeg, cdOk, csOk, vOk }));
} catch (err) {
  check('基率上限 + 声明审计', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 8) 端到端流水线 + Markdown + CLI + 接线静态契约
// ---------------------------------------------------------------------------
try {
  const mk = (arr) => arr.flatMap(([label, obs, n]) => Array.from({ length: n }, (_, i) => ({ label, observation: obs, t: i })));
  const abc = mk([['A', 'x', 10], ['B', 'x', 10], ['C', 'y', 10]]);
  const goodDecep = { claimId: 'c1', target: 'deception', task: 'constrained-game', taskBoundaryDeclared: true, cueScope: 'multimodal', realDataVerified: true, independentTest: true, preRegistered: true, channelAudited: true, strategicGameAudited: true, claimedMetric: 0.82, ci95: [0.76, 0.88], chanceLevel: 0.5 };

  // --- runSocialSignalAudit 默认
  const pipe = I.runSocialSignalAudit({});
  const s = pipe.summary;
  const pipeOk = pipe.available === true && pipe.schema === 'microx-social-signal-audit-report' && pipe.noAccuracyClaim === true && pipe.recordsSource === 'synthetic'
    && typeof pipe.caveat === 'string' && pipe.caveat.includes('ACC-02') && pipe.syntheticRecords.n === 120 && same(pipe.syntheticRecords.observationCounts, { low: 51, mid: 25, high: 44 })
    && pipe.identifiability.available && same(pipe.identifiability.ambiguousClasses.map((c) => c.labels), [['calm', 'joy'], ['load', 'stress']]) && pipe.channel.available && pipe.game.available && pipe.bound.available && pipe.baseRate.available && pipe.claimAudit.available
    && pipe.channelMi.miBits === 0.275489 && pipe.channelMi.normalizedMi === 0.283731
    && s.identifiabilityAvailable === true && same(s.ambiguousClasses, [['calm', 'joy'], ['load', 'stress']]) && same(s.identifiableLabels, []) && s.conflictMass === 1 && s.empiricalBayesAccuracy === 0.441667 && s.miBits === 0.487941
    && s.pureEquilibriumCount === 1 && same(s.selected, { senderId: 'exaggerate/mimic', sender: { calm: 'exaggerate', stress: 'mimic' }, receiver: { mask: 4, alarmSet: ['high'] }, receiverAccuracy: 0.64, accuracyGain: 0.04, pooling: false })
    && s.baselineAccuracy === 0.6 && s.stackelbergValue === 0.6 && s.maximinValue === 0.6 && s.strategicLeakage === 0 && s.ppv === 0.5 && s.falseAlarmShare === 0.5
    && s.support === 'not-supportable' && s.claimable === false && pipe.support === 'not-supportable' && pipe.claimable === false
    && same(pipe.claimAudit.reasons, ['unconstrained-deception-not-supported', 'face-only-insufficient', 'real-data-unverified', 'evaluation-not-independent', 'not-preregistered'])
    && same(pipe.warnings, ['synthetic-conflict-records', 'ambiguous-equivalence-class', 'no-identifiable-labels', 'conflict-bins-present', 'pooling-nullifies-detection-advantage', 'strategic-sender-can-pool', 'general-deception-claim-not-supported'])
    && pipe.options.claimProvided === false && same(pipe.options.baseRate, { sensitivity: 0.9, specificity: 0.9, prevalence: 0.1 }) && isRoundtrip(pipe) && same(pipe, I.runSocialSignalAudit({}));

  // 自定义选项 + 声明
  const pipeC = I.runSocialSignalAudit({ claim: goodDecep, baseRate: { sensitivity: 0.85, specificity: 0.85, prevalence: 0.05 }, channel: { prior: [0.5, 0.5] }, identifiability: { tvThreshold: 0.05 } });
  const sc = pipeC.summary;
  const pipeCOk = pipeC.available === true && pipeC.recordsSource === 'synthetic' && pipeC.options.claimProvided === true && same(pipeC.options.baseRate, { sensitivity: 0.85, specificity: 0.85, prevalence: 0.05 })
    && sc.identifiabilityAvailable === true && same(sc.ambiguousClasses, []) && same(sc.identifiableLabels, ['calm', 'joy', 'load', 'stress']) && sc.conflictMass === 1 && sc.empiricalBayesAccuracy === 0.441667 && sc.miBits === 0.487941
    && sc.pureEquilibriumCount === 1 && same(sc.selected.sender, { calm: 'exaggerate', stress: 'mimic' }) && same(sc.selected.receiver, { mask: 6, alarmSet: ['mid', 'high'] }) && sc.selected.receiverAccuracy === 0.557143 && sc.selected.accuracyGain === 0.057143
    && sc.baselineAccuracy === 0.5 && sc.stackelbergValue === 0.5 && sc.maximinValue === 0.5 && sc.strategicLeakage === 0 && sc.ppv === 0.22973 && sc.falseAlarmShare === 0.77027
    && sc.support === 'bounded-task-only' && sc.claimable === false && pipeC.support === 'bounded-task-only' && pipeC.claimable === false
    && same(pipeC.claimAudit.reasons, []) && pipeC.warnings.includes('verification-caller-declared') && pipeC.warnings.includes('general-deception-claim-not-supported') && pipeC.warnings.includes('pooling-nullifies-detection-advantage')
    && pipeC.game.selected.senderId === 'exaggerate/mimic' && pipeC.bound.bounds.maximinValue === 0.5 && pipeC.baseRate.ppv === 0.22973 && pipeC.channelMi.miBits === 0.285829;
  const pipeP = I.runSocialSignalAudit({ records: abc });
  const pipePOk = pipeP.available === true && pipeP.recordsSource === 'provided' && pipeP.syntheticRecords === null && pipeP.identifiability.available === true && pipeP.identifiability.n === 30
    && same(pipeP.summary.ambiguousClasses, [['A', 'B']]) && same(pipeP.summary.identifiableLabels, ['C']) && pipeP.summary.conflictMass === 0.666667 && pipeP.summary.empiricalBayesAccuracy === 0.666667 && pipeP.summary.miBits === 0.918296
    && same(pipeP.warnings, ['ambiguous-equivalence-class', 'conflict-bins-present', 'pooling-nullifies-detection-advantage', 'strategic-sender-can-pool', 'general-deception-claim-not-supported']) && pipeP.support === 'not-supportable';
  // 坏 records / 坏 channel / null / 非对象 / 空对象
  const pBadRec = I.runSocialSignalAudit({ records: [] });
  const pBadCh = I.runSocialSignalAudit({ channel: { types: ['a', 'b'] } });
  const pBadCh2 = I.runSocialSignalAudit({ channel: { distributions: { calm: [1, 0, 0], stress: [1] , neutral: [1, 0, 0] } } });
  const pNull = I.runSocialSignalAudit(null);
  const pBadInput = I.runSocialSignalAudit(5);
  const otherOk = pBadRec.available === true && pBadRec.identifiability.available === false && pBadRec.identifiability.reason === 'empty-input' && pBadRec.warnings.includes('identifiability-unavailable') && pBadRec.warnings.includes('identifiability-empty-input') && pBadRec.support === 'not-supportable'
    && pBadCh.available === false && pBadCh.reason === 'channel-invalid-channel' && pBadCh.channel.available === false && pBadCh.identifiability.available === true && pBadCh.support === undefined
    && pBadCh2.available === false && pBadCh2.reason === 'channel-invalid-channel' && pBadCh2.channel.field === 'stress'
    && pNull.available === true && pNull.summary.empiricalBayesAccuracy === 0.441667 && same(pNull.summary.ambiguousClasses, [['calm', 'joy'], ['load', 'stress']]) && pNull.support === 'not-supportable'
    && pBadInput.available === false && pBadInput.reason === 'invalid-input' && I.runSocialSignalAudit({ records: [{ foo: 1 }] }).identifiability.reason === 'no-valid-records'
    && I.runSocialSignalAudit({ conflictSynthetic: { labels: ['a'] } }).identifiability.reason === 'synthetic-invalid-labels' && I.runSocialSignalAudit({ conflictSynthetic: { labels: ['a'] } }).warnings.includes('identifiability-unavailable');

  // --- renderSocialSignalReport
  const md = I.renderSocialSignalReport(pipe);
  const mdCOk = I.renderSocialSignalReport(pipeC);
  const mdOk = md.available === true && md.schema === 'microx-social-signal-markdown' && md.noAccuracyClaim === true && md.markdown === md.lines.join('\n') && md.lines.length === 52 && md.lines[0] === '# 可识别性与社会信号审计报告'
    && md.markdown.includes('## 可识别性审计（观测-标签冲突 → 等价类）') && md.markdown.includes('| 等价类 | 标签 | 大小 | 可识别 | 类内 maxTV | 与其它类 minTV |')
    && md.markdown.includes('| EC1 | calm, joy | 2 | 否 | 0.133333 | 0.633333 |') && md.markdown.includes('| EC2 | load, stress | 2 | 否 | 0.1 | 0.633333 |') && md.markdown.includes('- 混淆对：calm~joy(TV=0.133333, JS=0.04836)；load~stress(TV=0.1, JS=0.025932)')
    && md.markdown.includes('## 策略性表达/掩饰信号博弈') && md.markdown.includes('- 纯策略纳什均衡数=1（发送者纯策略 16 × 接收者规则 8）；基线准确率=0.6') && md.markdown.includes('- 选中均衡：发送者 exaggerate/mimic（calm→exaggerate，stress→mimic）；接收者告警集合 [high]；准确率=0.64（增益 0.04）')
    && md.markdown.includes('## 识别上限（策略性发送者）') && md.markdown.includes('- baselineAccuracy=0.6；stackelbergValue=0.6') && md.markdown.includes('maximinValue=0.6（接收者规则 []，对抗策略 truthful/truthful）；strategicLeakage=0')
    && md.markdown.includes('## 基率上限（检测/识别指标）') && md.markdown.includes('PPV=0.5，NPV=0.987805，accuracy=0.9，alarmRate=0.18，falseAlarmShare=0.5')
    && md.markdown.includes('## 社会信号/欺骗检测声明审计') && md.markdown.includes('| 门禁 | 通过 | 原因 |') && md.markdown.includes('| task-scope | 否 | unconstrained-deception-not-supported |') && md.markdown.includes('| uncertainty | 是 | — |')
    && md.markdown.includes('- 未通过理由：unconstrained-deception-not-supported、face-only-insufficient、real-data-unverified、evaluation-not-independent、not-preregistered')
    && md.markdown.includes('## 综合结论') && md.markdown.includes('- support=not-supportable；claimable=false；告警=synthetic-conflict-records、ambiguous-equivalence-class、no-identifiable-labels、conflict-bins-present、pooling-nullifies-detection-advantage、strategic-sender-can-pool、general-deception-claim-not-supported')
    && md.markdown.includes('ACC-02') && same(I.renderSocialSignalReport(pipe), md) && isRoundtrip(md)
    && mdCOk.available && mdCOk.lines.length === 53 && mdCOk.markdown.includes('| EC1 | calm | 1 | 是 | 0 | 0.133333 |') && mdCOk.markdown.includes('- support=bounded-task-only；claimable=false')
    && mdCOk.markdown.includes('- 告警：verification-caller-declared') === false
    && I.renderSocialSignalReport(null).reason === 'invalid-report' && I.renderSocialSignalReport({ schema: 'x' }).reason === 'invalid-report' && I.renderSocialSignalReport({ schema: 'x' }).available === false && I.renderSocialSignalReport({ schema: 'x' }).markdown === undefined
    && I.renderSocialSignalReport(I.auditIdentifiability(abc)).reason === 'invalid-report';

  // --- CLI 八子命令
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-ident-'));
  const W = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'); return p; };
  const CLI = path.join(ROOT, 'scripts', 'identifiability_eval.mjs');
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const runJson = (args) => { const r = run(args); let parsed = null; try { parsed = JSON.parse(r.stdout); } catch { parsed = null; } return { ...r, parsed }; };
  const fileEqual = (r, p) => { try { return fs.readFileSync(p, 'utf8') === r.stdout; } catch { return false; } };

  // simulate
  const simOut = path.join(tmp, 'sim.json');
  const cs = runJson(['simulate', '--per-label', '10', '--seed', '3', '--out', simOut]);
  const expSim = I.simulateConflictRecords({ perLabel: 10, seed: 3 });
  const simCliOk = cs.status === 0 && cs.parsed && cs.parsed.available === true && cs.parsed.schema === 'microx-conflict-synthetic' && cs.parsed.tool === 'scripts/identifiability_eval.mjs' && cs.parsed.appVersion === '1.0.0'
    && same(cs.parsed.rows, expSim.rows) && same(cs.parsed.labelCounts, expSim.labelCounts) && same(cs.parsed.observationCounts, expSim.observationCounts) && same(cs.parsed.options, expSim.options) && cs.parsed.n === 40
    && same(cs.parsed.cliOptions, { perLabel: 10, seed: 3 }) && same(cs.parsed.source, { kind: 'synthetic', conflictSynthetic: { perLabel: 10, seed: 3 } }) && fileEqual(cs, simOut)
    && /合成观测-标签冲突记录/.test(cs.stderr) && CAV.test(cs.stderr) && /ACC-02/.test(cs.stderr);
  const csC = runJson(['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a=0.9|0.1,b=0.2|0.8', '--per-label', '10', '--seed', '7']);
  const expSimC = I.simulateConflictRecords({ labels: ['a', 'b'], observations: ['x', 'y'], emissions: { a: [0.9, 0.1], b: [0.2, 0.8] }, perLabel: 10, seed: 7 });
  const simCliOk2 = csC.status === 0 && csC.parsed && csC.parsed.available === true && same(csC.parsed.rows, expSimC.rows) && same(csC.parsed.options, expSimC.options) && csC.parsed.n === 20
    && same(csC.parsed.cliOptions, { perLabel: 10, seed: 7, labels: ['a', 'b'], observations: ['x', 'y'], emissions: { a: [0.9, 0.1], b: [0.2, 0.8] } });

  // audit
  const recsFile = W('recs.json', abc);
  const audOut = path.join(tmp, 'aud.json');
  const ca = runJson(['audit', recsFile, '--min-label-samples', '2', '--out', audOut]);
  const expAud = I.auditIdentifiability(abc, { minLabelSamples: 2 });
  const audCliOk = ca.status === 0 && ca.parsed && ca.parsed.available === true && ca.parsed.schema === 'microx-identifiability-audit' && same(ca.parsed.classes, expAud.classes) && same(ca.parsed.pairs, expAud.pairs)
    && same(ca.parsed.conditionals, expAud.conditionals) && same(ca.parsed.obsBins, expAud.obsBins) && same(ca.parsed.warnings, expAud.warnings) && ca.parsed.mutualInformationBits === 0.918296 && ca.parsed.empiricalBayesAccuracy === 0.666667
    && ca.parsed.n === 30 && same(ca.parsed.cliOptions, { identifiability: { minLabelSamples: 2 }, conflictSynthetic: null }) && same(ca.parsed.source, { kind: 'file', file: recsFile }) && fileEqual(ca, audOut)
    && /可识别性审计/.test(ca.stderr) && CAV.test(ca.stderr);
  const caSyn = runJson(['audit', '--per-label', '20', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a=0.9|0.1,b=0.2|0.8', '--criterion', 'js', '--js-threshold', '0.1']);
  const expAudSyn = I.auditIdentifiability(I.simulateConflictRecords({ perLabel: 20, labels: ['a', 'b'], observations: ['x', 'y'], emissions: { a: [0.9, 0.1], b: [0.2, 0.8] } }).rows, { criterion: 'js', jsThreshold: 0.1 });
  const audCliOk2 = caSyn.status === 0 && caSyn.parsed && caSyn.parsed.available === true && caSyn.parsed.thresholds.criterion === 'js' && caSyn.parsed.thresholds.jsThreshold === 0.1 && same(caSyn.parsed.classes, expAudSyn.classes)
    && same(caSyn.parsed.identifiableLabels, ['a', 'b']) && same(caSyn.parsed.source, { kind: 'synthetic', conflictSynthetic: { perLabel: 20, labels: ['a', 'b'], observations: ['x', 'y'], emissions: { a: [0.9, 0.1], b: [0.2, 0.8] } } })
    && caSyn.parsed.n === 40;
  const numRecs = [{ label: 'P', observation: 0.1 }, { label: 'P', observation: 0.12 }, { label: 'P', observation: 0.14 }, { label: 'Q', observation: 0.7 }, { label: 'Q', observation: 0.72 }, { label: 'Q', observation: 0.74 }];
  const caNum = runJson(['audit', W('num.json', numRecs), '--bin-edges', '0,0.5,1', '--min-label-samples', '3', '--min-records', '4']);
  const expNum = I.auditIdentifiability(numRecs, { binEdges: [0, 0.5, 1], minLabelSamples: 3, minRecords: 4 });
  const audCliOk3 = caNum.status === 0 && caNum.parsed && caNum.parsed.available === true && caNum.parsed.observationType === 'numeric-binned' && same(caNum.parsed.binEdges, [0, 0.5, 1]) && same(caNum.parsed.counts, expNum.counts)
    && same(caNum.parsed.classes, expNum.classes) && caNum.parsed.classes.every((c) => c.identifiable) && same(caNum.parsed.identifiableLabels, ['P', 'Q']) && caNum.parsed.mutualInformationBits === 1;

  // game / bound
  const gmOut = path.join(tmp, 'game.json');
  const cg = runJson(['game', '--out', gmOut]);
  const expGame = I.simulateSignalingGame({});
  const gameCliOk = cg.status === 0 && cg.parsed && cg.parsed.available === true && cg.parsed.schema === 'microx-signaling-game' && same(cg.parsed.equilibria, expGame.equilibria) && same(cg.parsed.senderStrategies, expGame.senderStrategies)
    && same(cg.parsed.receiverRules, expGame.receiverRules) && cg.parsed.pureEquilibriumCount === 1 && same(cg.parsed.cliOptions, {}) && same(cg.parsed.source, { kind: 'parameters' }) && fileEqual(cg, gmOut)
    && /信号博弈/.test(cg.stderr) && /exaggerate\/mimic/.test(cg.stderr) && CAV.test(cg.stderr);
  const cg2 = runJson(['game', '--costs', 'mimic=1,mask=0.9,exaggerate=0.9']);
  const expGame2 = I.simulateSignalingGame({ actionCost: { mimic: 1, mask: 0.9, exaggerate: 0.9 } });
  const gameCliOk2 = cg2.status === 0 && cg2.parsed && cg2.parsed.available === true && same(cg2.parsed.equilibria, expGame2.equilibria) && cg2.parsed.selected.senderId === 'truthful/truthful' && cg2.parsed.selected.receiverAccuracy === 0.78
    && same(cg2.parsed.cliOptions, { actionCost: { mimic: 1, mask: 0.9, exaggerate: 0.9 } });
  const cb = runJson(['bound', '--prior', '0.5,0.5']);
  const expBound = I.strategicDetectionBound({ prior: [0.5, 0.5] });
  const boundCliOk = cb.status === 0 && cb.parsed && cb.parsed.available === true && cb.parsed.schema === 'microx-detection-bound' && same(cb.parsed.bounds, expBound.bounds) && same(cb.parsed.strategies, expBound.strategies)
    && same(cb.parsed.warnings, expBound.warnings) && same(cb.parsed.cliOptions, { prior: [0.5, 0.5] }) && /识别上限/.test(cb.stderr) && /pooling-nullifies-detection-advantage/.test(cb.stderr);

  // base-rate
  const brOut = path.join(tmp, 'br.json');
  const cbr = runJson(['base-rate', '--sensitivity', '0.9', '--specificity', '0.9', '--prevalence', '0.1', '--out', brOut]);
  const expBr = I.deceptionBaseRateCeiling({ sensitivity: 0.9, specificity: 0.9, prevalence: 0.1 });
  const brCliOk = cbr.status === 0 && cbr.parsed && cbr.parsed.available === true && cbr.parsed.schema === 'microx-detection-base-rate' && cbr.parsed.tool === 'scripts/identifiability_eval.mjs' && cbr.parsed.appVersion === '1.0.0'
    && cbr.parsed.ppv === 0.5 && cbr.parsed.npv === 0.987805 && cbr.parsed.accuracy === 0.9 && cbr.parsed.alarmRate === 0.18 && cbr.parsed.falseAlarmShare === 0.5 && cbr.parsed.likelihoodRatioPos === 9 && cbr.parsed.likelihoodRatioNeg === 0.111111
    && same(cbr.parsed.cellProbabilities, expBr.cellProbabilities) && same(cbr.parsed.cliOptions, { sensitivity: 0.9, specificity: 0.9, prevalence: 0.1 }) && fileEqual(cbr, brOut) && /检测基率上限/.test(cbr.stderr) && CAV.test(cbr.stderr);
  const cbr2 = runJson(['base-rate', '--prevalence', '0.05']);
  const cbr3 = runJson(['base-rate']);
  const expBr3 = I.deceptionBaseRateCeiling({});
  const brCliOk2 = cbr2.status === 0 && cbr2.parsed && cbr2.parsed.available === true && cbr2.parsed.ppv === 0.321429 && cbr2.parsed.npv === 0.994186 && cbr2.parsed.alarmRate === 0.14 && cbr2.parsed.falseAlarmShare === 0.678571
    && same(cbr2.parsed.cellProbabilities, { tp: 0.045, fp: 0.095, fn: 0.005, tn: 0.855 }) && same(cbr2.parsed.cliOptions, { prevalence: 0.05 })
    && cbr3.status === 0 && cbr3.parsed && cbr3.parsed.available === true && same(cbr3.parsed.cliOptions, {}) && same(cbr3.parsed.cellProbabilities, expBr3.cellProbabilities) && cbr3.parsed.ppv === 0.5 && cbr3.parsed.accuracy === 0.9;

  // claim
  const claimGoodFile = W('claim-good.json', goodDecep);
  const claimOut = path.join(tmp, 'claim-out.json');
  const cc = runJson(['claim', claimGoodFile, '--out', claimOut]);
  const expClaim = I.auditSocialClaim(goodDecep, {});
  const claimCliOk = cc.status === 0 && cc.parsed && cc.parsed.available === true && cc.parsed.schema === 'microx-social-claim-audit' && cc.parsed.support === 'bounded-task-only' && cc.parsed.claimable === false
    && same(cc.parsed.gates, expClaim.gates) && same(cc.parsed.reasons, []) && same(cc.parsed.warnings, ['general-deception-claim-not-supported', 'verification-caller-declared']) && cc.parsed.claimId === 'c1'
    && same(cc.parsed.cliOptions, {}) && same(cc.parsed.source, { kind: 'file', file: claimGoodFile }) && fileEqual(cc, claimOut) && /声明审计/.test(cc.stderr) && /bounded-task-only/.test(cc.stderr) && CAV.test(cc.stderr);
  const claimUncFile = W('claim-unc.json', { claimId: 'c2', target: 'deception', task: 'unconstrained-life', cueScope: 'face-only', realDataVerified: false, independentTest: false, preRegistered: false, channelAudited: true, strategicGameAudited: true });
  const cc2 = runJson(['claim', claimUncFile]);
  const claimStateFile = W('claim-state.json', { claimId: 's1', target: 'stress', task: 'constrained-game', cueScope: 'face-only', realDataVerified: true, independentTest: true, preRegistered: true, channelAudited: false, strategicGameAudited: false });
  const cc3 = runJson(['claim', claimStateFile, '--require-signal-audit', 'false', '--chance-level', '0.55']);
  const claimCliOk2 = cc2.status === 0 && cc2.parsed && cc2.parsed.available === true && cc2.parsed.support === 'not-supportable' && cc2.parsed.claimable === false
    && same(cc2.parsed.reasons, ['unconstrained-deception-not-supported', 'face-only-insufficient', 'real-data-unverified', 'evaluation-not-independent', 'not-preregistered']) && /not-supportable/.test(cc2.stderr)
    && cc3.status === 0 && cc3.parsed && cc3.parsed.available === true && cc3.parsed.support === 'real-data-claimable' && cc3.parsed.claimable === true && same(cc3.parsed.reasons, [])
    && cc3.parsed.warnings.includes('face-only-limited') && cc3.parsed.warnings.includes('signal-audit-not-required') && same(cc3.parsed.cliOptions, { chanceLevel: 0.55, requireSignalAudit: false });

  // pipeline + markdown
  const pipeOut = path.join(tmp, 'pipe.json');
  const cpipe = runJson(['pipeline', '--out', pipeOut]);
  const pipeCliOk = cpipe.status === 0 && cpipe.parsed && cpipe.parsed.available === true && cpipe.parsed.schema === 'microx-social-signal-audit-report' && same(cpipe.parsed.summary, pipe.summary) && cpipe.parsed.recordsSource === 'synthetic'
    && same(cpipe.parsed.warnings, pipe.warnings) && same(cpipe.parsed.claimAudit.reasons, pipe.claimAudit.reasons) && same(cpipe.parsed.cliOptions, { identifiability: {}, conflictSynthetic: {}, channel: {}, baseRate: null, claimFile: null, claimOptions: {} })
    && same(cpipe.parsed.source, { kind: 'synthetic', conflictSynthetic: {}, claimFile: null }) && fileEqual(cpipe, pipeOut) && /端到端可识别性与社会信号审计/.test(cpipe.stderr) && CAV.test(cpipe.stderr);
  const cpipeC = runJson(['pipeline', '--per-label', '15', '--seed', '7', '--tv-threshold', '0.05', '--prior', '0.5,0.5', '--prevalence', '0.05', '--claim-file', claimGoodFile, '--out', pipeOut]);
  const expPipeC = I.runSocialSignalAudit({ conflictSynthetic: { perLabel: 15, seed: 7 }, identifiability: { tvThreshold: 0.05 }, channel: { prior: [0.5, 0.5] }, baseRate: { prevalence: 0.05 }, claim: goodDecep, claimOptions: {} });
  const pipeCliOk2 = cpipeC.status === 0 && cpipeC.parsed && cpipeC.parsed.available === true && same(cpipeC.parsed.summary, expPipeC.summary) && same(cpipeC.parsed.identifiability.classes, expPipeC.identifiability.classes)
    && same(cpipeC.parsed.claimAudit.gates, expPipeC.claimAudit.gates) && cpipeC.parsed.support === 'bounded-task-only' && cpipeC.parsed.claimable === false && cpipeC.parsed.summary.ppv === 0.321429
    && same(cpipeC.parsed.cliOptions, { identifiability: { tvThreshold: 0.05 }, conflictSynthetic: { perLabel: 15, seed: 7 }, channel: { prior: [0.5, 0.5] }, baseRate: { prevalence: 0.05 }, claimFile: claimGoodFile, claimOptions: {} })
    && same(cpipeC.parsed.source, { kind: 'synthetic', conflictSynthetic: { perLabel: 15, seed: 7 }, claimFile: claimGoodFile }) && fileEqual(cpipeC, pipeOut)
    && cpipeC.parsed.summary.selected.senderId === 'exaggerate/mimic' && cpipeC.parsed.baseRate.ppv === 0.321429;
  const cpipeF = runJson(['pipeline', recsFile, '--min-label-samples', '2']);
  const expPipeF = I.runSocialSignalAudit({ records: abc, identifiability: { minLabelSamples: 2 } });
  const pipeCliOk3 = cpipeF.status === 0 && cpipeF.parsed && cpipeF.parsed.available === true && cpipeF.parsed.recordsSource === 'provided' && same(cpipeF.parsed.summary, expPipeF.summary) && same(cpipeF.parsed.identifiability.classes, expPipeF.identifiability.classes)
    && same(cpipeF.parsed.summary.ambiguousClasses, [['A', 'B']]) && same(cpipeF.parsed.summary.identifiableLabels, ['C']) && same(cpipeF.parsed.source, { kind: 'file', file: recsFile, claimFile: null })
    && same(cpipeF.parsed.cliOptions, { identifiability: { minLabelSamples: 2 }, conflictSynthetic: {}, channel: {}, baseRate: null, claimFile: null, claimOptions: {} });
  // markdown 渲染 pipeline 文件
  const pipeFile = W('pipe-file.json', cpipe.parsed);
  const mdOut = path.join(tmp, 'md.json');
  const cmd = runJson(['markdown', pipeFile, '--out', mdOut]);
  const expMd = I.renderSocialSignalReport(cpipe.parsed);
  const mdCliOk = cmd.status === 0 && cmd.parsed && cmd.parsed.available === true && cmd.parsed.schema === 'microx-social-signal-markdown' && cmd.parsed.tool === 'scripts/identifiability_eval.mjs'
    && cmd.parsed.markdown === expMd.markdown && same(cmd.parsed.lines, expMd.lines) && cmd.parsed.lines.length === 52 && fileEqual(cmd, mdOut);
  const expMdFromPipe = I.renderSocialSignalReport(pipe);
  const mdCliOk3 = mdCliOk && cmd.parsed.markdown === expMdFromPipe.markdown && cmd.parsed.markdown.includes('# 可识别性与社会信号审计报告')
    && cmd.parsed.markdown.includes('| 等价类 | 标签 | 大小 | 可识别 | 类内 maxTV | 与其它类 minTV |') && cmd.parsed.markdown.includes('| 门禁 | 通过 | 原因 |')
    && cmd.parsed.markdown.includes('## 综合结论') && cmd.parsed.markdown.includes('- support=not-supportable；claimable=false') && cmd.parsed.markdown.includes('## 基率上限（检测/识别指标）')
    && /审计报告渲染/.test(cmd.stderr) && CAV.test(cmd.stderr);

  // 退化（exit 0 + available:false / 告警型 + stderr 明示）
  const emptyFile = W('empty.json', '[]');
  const noValidFile = W('novalid.json', [{ foo: 1 }, null]);
  const singleLabelFile = W('single.json', mk([['A', 'x', 5]]));
  const badRecFile = W('badrec.json', [{ foo: 1 }]);
  const d1 = runJson(['audit', emptyFile, '--out', path.join(tmp, 'd1.json')]);
  const d2 = runJson(['audit', noValidFile]);
  const d3 = runJson(['audit', singleLabelFile]);
  const d4 = runJson(['audit', W('fewlabel.json', mk([['A', 'x', 3], ['B', 'y', 3]]))]);
  const d5 = runJson(['pipeline', '--types', 'a,b']);
  const d6 = runJson(['pipeline', badRecFile]);
  const d7 = runJson(['claim', W('claim-empty.json', '{}')]);
  const d8 = runJson(['pipeline', '--labels', 'a,b', '--emissions', 'a=1|2|3']);
  const degenOk = d1.status === 0 && d1.parsed && d1.parsed.available === false && d1.parsed.reason === 'empty-input' && /可识别性审计不可用/.test(d1.stderr) && fileEqual(d1, path.join(tmp, 'd1.json'))
    && d2.status === 0 && d2.parsed && d2.parsed.available === false && d2.parsed.reason === 'no-valid-records' && /不可用/.test(d2.stderr)
    && d3.status === 0 && d3.parsed && d3.parsed.available === false && d3.parsed.reason === 'too-few-labels' && /不可用/.test(d3.stderr)
    && d4.status === 0 && d4.parsed && d4.parsed.available === false && d4.parsed.reason === 'too-few-eligible-labels' && /不可用/.test(d4.stderr)
    && d5.status === 0 && d5.parsed && d5.parsed.available === false && d5.parsed.reason === 'channel-invalid-channel' && /不可用/.test(d5.stderr) && d5.parsed.channel.available === false
    && d6.status === 0 && d6.parsed && d6.parsed.available === true && d6.parsed.identifiability.available === false && d6.parsed.identifiability.reason === 'no-valid-records' && d6.parsed.warnings.includes('identifiability-unavailable') && /端到端可识别性与社会信号审计/.test(d6.stderr)
    && d7.status === 0 && d7.parsed && d7.parsed.available === true && d7.parsed.support === 'not-supportable' && d7.parsed.claimable === false && /claimable=false/.test(d7.stderr)
    && d8.status === 0 && d8.parsed && d8.parsed.available === true && d8.parsed.identifiability.available === false && d8.parsed.identifiability.reason === 'synthetic-invalid-emissions'
    && d8.parsed.warnings.includes('identifiability-unavailable') && d8.parsed.warnings.includes('identifiability-synthetic-invalid-emissions');

  // 非法输入（exit 2 / stdout 空 / stderr 含用法）
  const invalidCases = [
    ['无参数', []], ['未知子命令', ['bogus']], ['未知参数', ['simulate', '--nope']], ['重复指定 --seed', ['simulate', '--seed', '1', '--seed', '2']],
    ['缺失参数值 --seed', ['simulate', '--seed']], ['空参数值 --seed', ['simulate', '--seed', '']], ['--out 后接 flag', ['simulate', '--out', '--seed']],
    ['simulate 不支持 --criterion', ['simulate', '--criterion', 'tv']], ['simulate 位置参数', ['simulate', 'x']],
    ['--per-label 0', ['simulate', '--per-label', '0']], ['--per-label 2001', ['simulate', '--per-label', '2001']], ['--per-label abc', ['simulate', '--per-label', 'abc']],
    ['--seed 超范围', ['simulate', '--seed', '99999999999']], ['--seed abc', ['simulate', '--seed', 'abc']], ['--labels 1 项', ['simulate', '--labels', 'a']],
    ['--labels 重复', ['simulate', '--labels', 'a,a']], ['--labels 空段', ['simulate', '--labels', 'a,,b']], ['--observations 1 项', ['simulate', '--observations', 'x']],
    ['--observations 重复', ['simulate', '--observations', 'x,x']], ['--emissions 无等号', ['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a0.9|0.1']],
    ['--emissions 非数', ['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a=0.9|x,b=0.2|0.8']], ['--emissions 负数', ['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a=-0.1|1.1,b=0.2|0.8']],
    ['--emissions 全零', ['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a=0|0,b=0.2|0.8']], ['--emissions 重复标签', ['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', 'a=0.9|0.1,a=0.2|0.8']],
    ['--emissions 空标签', ['simulate', '--labels', 'a,b', '--observations', 'x,y', '--emissions', '=0.9|0.1,b=0.2|0.8']],
    ['audit --criterion magic', ['audit', '--criterion', 'magic']], ['audit --tv-threshold -0.1', ['audit', '--tv-threshold', '-0.1']], ['audit --tv-threshold 1.1', ['audit', '--tv-threshold', '1.1']],
    ['audit --js-threshold -0.1', ['audit', '--js-threshold', '-0.1']], ['audit --js-threshold 2.1', ['audit', '--js-threshold', '2.1']], ['audit --min-label-samples 0', ['audit', '--min-label-samples', '0']],
    ['audit --min-records 1', ['audit', '--min-records', '1']], ['audit --bins 1', ['audit', '--bins', '1']], ['audit --bins 21', ['audit', '--bins', '21']],
    ['audit --bins abc', ['audit', '--bins', 'x']], ['audit --bin-edges 1 个', ['audit', '--bin-edges', '0']], ['audit --bin-edges 非递增', ['audit', '--bin-edges', '0,0.5,0.4']],
    ['audit --bin-edges 相等', ['audit', '--bin-edges', '0,0.5,0.5']], ['audit --bin-edges 非数', ['audit', '--bin-edges', '0,a']], ['audit --smoothing -1', ['audit', '--smoothing', '-1']],
    ['audit --smoothing abc', ['audit', '--smoothing', 'x']], ['audit --labels 自定义无 emissions', ['audit', '--labels', 'a,b']], ['audit 2 个位置参数', ['audit', recsFile, recsFile]],
    ['audit 文件不存在', ['audit', path.join(tmp, 'missing.json')]], ['audit JSON 语法错误', ['audit', W('bad.json', '{broken')]], ['audit 根类型错误 字符串', ['audit', W('str.json', '"hi"')]],
    ['audit 对象无 rows', ['audit', W('norows.json', { foo: 1 })]],
    ['game --types 1 项', ['game', '--types', 'a']], ['game --types 3 项', ['game', '--types', 'a,b,c']], ['game --types 重复', ['game', '--types', 'a,a']],
    ['game --observations 1 项', ['game', '--observations', 'x']], ['game --prior 1 项', ['game', '--prior', '0.5']], ['game --prior 负', ['game', '--prior', '1,-1']],
    ['game --prior 零和', ['game', '--prior', '0,0']], ['game --prior 非数', ['game', '--prior', 'a,b']], ['game --mask-strength 1.1', ['game', '--mask-strength', '1.1']],
    ['game --exaggerate-gain -0.1', ['game', '--exaggerate-gain', '-0.1']], ['game --costs 未知动作', ['game', '--costs', 'bad=0.1']], ['game --costs 成本 >1', ['game', '--costs', 'mask=2']],
    ['game --costs 负成本', ['game', '--costs', 'mask=-0.1']], ['game --costs 重复', ['game', '--costs', 'mask=0.1,mask=0.2']], ['game --costs 无等号', ['game', '--costs', 'mask']],
    ['game --costs 非数', ['game', '--costs', 'mask=x']], ['game 位置参数', ['game', 'x']], ['game 不支持 --nope', ['game', '--nope']],
    ['bound --prior 1 项', ['bound', '--prior', '0.5']], ['bound --types 1 项', ['bound', '--types', 'x']], ['bound 位置参数', ['bound', 'x']], ['bound 不支持 --nope', ['bound', '--nope']],
    ['base-rate --sensitivity 1.1', ['base-rate', '--sensitivity', '1.1']], ['base-rate --sensitivity -0.1', ['base-rate', '--sensitivity', '-0.1']], ['base-rate --sensitivity abc', ['base-rate', '--sensitivity', 'x']],
    ['base-rate --specificity 1.1', ['base-rate', '--specificity', '1.1']], ['base-rate --specificity -0.1', ['base-rate', '--specificity', '-0.1']],
    ['base-rate --prevalence 0', ['base-rate', '--prevalence', '0']], ['base-rate --prevalence 1', ['base-rate', '--prevalence', '1']], ['base-rate --prevalence -0.1', ['base-rate', '--prevalence', '-0.1']],
    ['base-rate --prevalence 0.1,0.2', ['base-rate', '--prevalence', '0.1,0.2']], ['base-rate --prevalence abc', ['base-rate', '--prevalence', 'x']], ['base-rate 位置参数', ['base-rate', 'x']],
    ['claim 无位置参数', ['claim']], ['claim 2 个位置参数', ['claim', claimGoodFile, claimGoodFile]], ['claim 文件不存在', ['claim', path.join(tmp, 'missing.json')]],
    ['claim JSON 语法错误', ['claim', W('cbad.json', '{broken')]], ['claim 根类型 null', ['claim', W('cnull.json', 'null')]], ['claim 根类型数组', ['claim', W('carr.json', '[1]')]],
    ['claim 根类型字符串', ['claim', W('cstr.json', '"x"')]], ['claim --chance-level 1', ['claim', claimGoodFile, '--chance-level', '1']], ['claim --chance-level -0.1', ['claim', claimGoodFile, '--chance-level', '-0.1']],
    ['claim --require-signal-audit maybe', ['claim', claimGoodFile, '--require-signal-audit', 'maybe']], ['claim 不支持 --nope', ['claim', claimGoodFile, '--nope']],
    ['pipeline 2 个位置参数', ['pipeline', recsFile, recsFile]], ['pipeline 文件不存在', ['pipeline', path.join(tmp, 'missing.json')]], ['pipeline JSON 语法错误', ['pipeline', W('pbad.json', '{broken')]],
    ['pipeline --claim-file 语法错误', ['pipeline', '--claim-file', W('pcbad.json', '{broken')]], ['pipeline --claim-file 数组', ['pipeline', '--claim-file', W('pcarr.json', '[1]')]],
    ['pipeline --claim-file 不存在', ['pipeline', '--claim-file', path.join(tmp, 'missing.json')]], ['pipeline --bins 0', ['pipeline', '--bins', '0']], ['pipeline --costs bad=0.1', ['pipeline', '--costs', 'bad=0.1']],
    ['pipeline 不支持 --nope', ['pipeline', '--nope']],
    ['markdown 无位置参数', ['markdown']], ['markdown 2 个位置参数', ['markdown', pipeFile, pipeFile]], ['markdown 文件不存在', ['markdown', path.join(tmp, 'missing.json')]],
    ['markdown JSON 语法错误', ['markdown', W('mbad.json', '{broken')]], ['markdown 声明文件非 pipeline', ['markdown', claimGoodFile]], ['markdown 记录文件非报告', ['markdown', recsFile]],
    ['markdown 数组', ['markdown', emptyFile]], ['markdown 不支持 --nope', ['markdown', pipeFile, '--nope']],
    ['simulate 写失败 --out 目录', ['simulate', '--per-label', '2', '--out', tmp]], ['audit 写失败 --out 目录', ['audit', '--per-label', '2', '--out', tmp]], ['game 写失败 --out 目录', ['game', '--out', tmp]],
    ['bound 写失败 --out 目录', ['bound', '--out', tmp]], ['base-rate 写失败 --out 目录', ['base-rate', '--out', tmp]], ['claim 写失败 --out 目录', ['claim', claimGoodFile, '--out', tmp]],
    ['pipeline 写失败 --out 目录', ['pipeline', '--per-label', '2', '--out', tmp]], ['markdown 写失败 --out 目录', ['markdown', pipeFile, '--out', tmp]],
  ];
  const failedInvalid = [];
  for (const [label, args] of invalidCases) {
    const r = run(args);
    if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr))) failedInvalid.push({ label, status: r.status, stdoutLen: r.stdout.length, stderr: r.stderr.slice(0, 100) });
  }
  const invalidOk = failedInvalid.length === 0;
  const h1 = run(['--help']); const h2 = run(['-h']); const h3 = run(['game', '--help']); const h4 = run(['pipeline', '--help']);
  const helpOk = h1.status === 0 && /用法：node scripts\/identifiability_eval\.mjs/.test(h1.stdout) && h1.stderr === '' && h2.status === 0 && h2.stdout === h1.stdout && h3.status === 0 && h3.stdout === h1.stdout && h4.status === 0 && h4.stdout === h1.stdout;

  // --- 接线静态契约
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const idx = read('assets/js/index.js');
  const core = await import('../assets/js/index.js');
  const coreOk = idx.includes("from './identifiability.js'") && SYMBOLS.every((s) => idx.includes(s) && core[s] === I[s]) && Object.keys(core).length >= 294 && Object.isFrozen(I.IDENTIFIABILITY_DEFAULTS);
  const sw = read('sw.js');
  const swOk = sw.includes("'./assets/js/identifiability.js'") && sw.indexOf("'./assets/js/identifiability.js'") < sw.indexOf("'./assets/js/calibration-drift.js'");
  const pkg = JSON.parse(read('package.json'));
  const runAllTxt = read('tests/run-all.mjs');
  const ciTxt = read('.github/workflows/ci.yml');
  const ciCovTxt = read('tests/ci_coverage.mjs');
  const coreApiTxt = read('tests/core_api.mjs');
  const apiDoc = read('docs/API.md');
  const wiringOk = pkg.scripts['identifiability:eval'] === 'node scripts/identifiability_eval.mjs'
    && runAllTxt.includes("await runNode('identifiability_tools.mjs')") && runAllTxt.includes("summary.push(['identifiability_tools.mjs'")
    && ciTxt.includes('node tests/identifiability_tools.mjs') && ciTxt.includes('Identifiability & social-signal game audit tools (Node only)')
    && ciCovTxt.includes("'identifiability:eval': 'node scripts/identifiability_eval.mjs'") && ciCovTxt.includes('identifiability_tools.mjs')
    && coreApiTxt.includes("'IDENTIFIABILITY_DEFAULTS'") && coreApiTxt.includes("'renderSocialSignalReport'")
    && apiDoc.includes('`assets/js/identifiability.js`') && apiDoc.includes('可识别性与社会信号审计引擎') && apiDoc.includes('IDENTIFIABILITY_DEFAULTS') && apiDoc.includes('ACC-02')
    && apiDoc.includes('可识别性与社会信号审计 CLI') && SYMBOLS.every((s) => apiDoc.includes(s));
  const moduleSrc = read('assets/js/identifiability.js');
  const pureOk = !/document\.|window\.|localStorage|indexedDB/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
  const cliSrc = read('scripts/identifiability_eval.mjs');
  const cliStaticOk = cliSrc.includes('可识别性与社会信号审计') && cliSrc.includes('ACC-02') && cliSrc.includes('--help/-h') && cliSrc.includes('process.exit(2)');

  const mdOkClean = mdCliOk3;
  const ok = pipeOk && pipeCOk && pipePOk && otherOk && mdOk && mdOkClean && simCliOk && simCliOk2 && audCliOk && audCliOk2 && audCliOk3 && gameCliOk && gameCliOk2 && boundCliOk && brCliOk && brCliOk2
    && claimCliOk && claimCliOk2 && pipeCliOk && pipeCliOk2 && pipeCliOk3 && degenOk && invalidOk && helpOk && coreOk && swOk && wiringOk && pureOk && cliStaticOk;
  check(`流水线 + Markdown + CLI 八子命令（simulate/audit/game/bound/base-rate/claim/pipeline/markdown 正向与模块逐值对照 + --out 逐字节一致 + 退化/告警型结论 7 类 + ${invalidCases.length} 类非法 exit 2 且 stdout 为空 + --help/-h）+ 接线静态契约（index.js 13 符号/≥294 导出、sw.js 预缓存、package.json identifiability:eval、run-all、ci.yml、ci_coverage、core_api、docs/API 模块行与 CLI 节、无 DOM 依赖）`, ok,
    JSON.stringify({ pipeOk, pipeCOk, pipePOk, otherOk, mdOk, mdCliOk, mdCliOk3, simCliOk, simCliOk2, audCliOk, audCliOk2, audCliOk3, gameCliOk, gameCliOk2, boundCliOk, brCliOk, brCliOk2, claimCliOk, claimCliOk2, pipeCliOk, pipeCliOk2, pipeCliOk3, degenOk, helpOk, invalidOk, invalidCount: invalidCases.length, failedInvalid: failedInvalid.slice(0, 8), coreOk, swOk, wiringOk, pureOk, coreCount: Object.keys(core).length }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
} catch (err) {
  check('流水线 + Markdown + CLI + 接线静态契约', false, String(err.stack || err));
}

console.log('\n===== 可识别性与社会信号审计引擎回归（候选批次 100 / 第一百批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);