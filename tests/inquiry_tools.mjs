/**
 * tests/inquiry_tools.mjs — 候选批次 97 / 第九十七批：对话式主动探询策略引擎离线工具回归
 *
 * 8 项检查：
 *  1) 默认值冻结 + 10 题冻结问题库 + 似然规范化/修正通道（debias shift=β·L）+ EIG 手算（uniform）与退化；
 *  2) 贝叶斯更新手算（q_stress_direct yes → 后验/信息增益/预测概率）+ debias 更新 + bandit 奖励记录（纯函数/截断/退化）；
 *  3) 选题策略（eig/bandit UCB 分数手算/fixed/random 确定性/已问与重复上限/filter 剔除引导题/debias 排行/退化）；
 *  4) 事件编码（步骤→ask+answer、显式事件、skip/stop、非法事件、时间倒序、截断）+ 离线复算（面板一致/篡改检测/退化）；
 *  5) 单段合成对话（无偏/有偏/filter/debias/seed 6 MAP 翻转被控制纠正）+ Guided Probe 桥接与 active-probe 复算一致性；
 *  6) 合成对话对照（120 受试者×5 步：EIG/bandit 优于 random/fixed、偏差损害、filter/debias 回收；确定性/自定义/退化）；
 *  7) 稳健性：多 seed×策略×偏差控制下 episode→encode→replay 终态一致、后验归一/有限、非负 EIG、确定性；
 *  8) CLI 五子命令正向/退化/--out 逐字节一致/55 类非法 exit 2/--help + 接线静态契约。
 *
 * 全部为合成问题库/似然表/合成应答者与工具链验证；不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率；
 * 真实数据与偏差校准仍待 ACC-02。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as Q from '../assets/js/inquiry.js';
import * as A from '../assets/js/active-probe.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, tol = 2e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRoundtrip = (v) => same(v, clone(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const STATES = ['calm', 'stress', 'joy', 'load', 'suppressed'];
const PRIOR = [0.2, 0.2, 0.2, 0.2, 0.2];

// ---------------------------------------------------------------------------
// 1) 默认值 / 问题库 / 似然与修正通道 / EIG
// ---------------------------------------------------------------------------
try {
  const D = Q.INQUIRY_DEFAULTS;
  const QS = Q.INQUIRY_QUESTIONS;
  const frozenOk = Object.isFrozen(D) && Object.isFrozen(D.states) && Object.isFrozen(D.outcomes) && Object.isFrozen(D.prior) && Object.isFrozen(D.acquiescence)
    && Object.isFrozen(QS) && QS.every((q) => Object.isFrozen(q) && Object.isFrozen(q.likelihoods) && q.likelihoods.every((r) => Object.isFrozen(r)) && Object.isFrozen(q.outcomes))
    && same(D.states, STATES) && same(D.outcomes, ['no', 'unsure', 'yes']) && D.steps === 5 && D.subjects === 300 && D.seed === 20261224
    && same(D.prior, [0.2, 0.2, 0.2, 0.2, 0.2]) && D.likelihoodFloor === 0.02 && D.biasControl === 'none' && D.leadingThreshold === 0.3 && D.assumedBias === 0.3
    && same(D.acquiescence, [0.05, 0.10, 0.85]) && D.biasStrength === 0.6 && D.maxRepeats === 2 && D.exploration === 0.15
    && D.maxEvents === 200 && D.maxSteps === 30 && D.mismatchTolerance === 1e-4 && D.logLossClip === 1e-9 && D.eceBins === 10 && D.evidenceLevel === 'synthetic_or_toolchain_only';
  const bankIds = QS.map((q) => q.id);
  const kinds = QS.reduce((acc, q) => { acc[q.kind] = (acc[q.kind] || 0) + 1; return acc; }, {});
  const bankOk = QS.length === 10 && same(bankIds, ['q_stress_direct', 'q_leading_stress', 'q_joy_direct', 'q_leading_calm', 'q_load_direct', 'q_suppress_direct', 'q_confirm_calm', 'q_confirm_tension', 'q_body_indirect', 'q_continue_indirect'])
    && kinds.direct === 4 && kinds.confirm === 2 && kinds.leading === 2 && kinds.indirect === 2
    && QS.filter((q) => q.kind === 'leading').every((q) => q.leadingness === 0.85) && QS.filter((q) => q.kind === 'confirm').every((q) => q.leadingness === 0.2)
    && QS.filter((q) => q.kind === 'direct' || q.kind === 'indirect').every((q) => q.leadingness === 0)
    && QS.every((q) => Array.isArray(q.outcomes) && same(q.outcomes, ['no', 'unsure', 'yes']) && q.likelihoods.length === 5 && q.likelihoods.every((r) => r.length === 3 && near(r.reduce((a, b) => a + b, 0), 1, 1e-9) && r.every((v) => v >= 0)))
    && isRoundtrip(QS) && isRoundtrip(D);
  // 似然与 debias 修正通道
  const lkNone = Q.getInquiryLikelihood('q_leading_stress', { biasControl: 'none' });
  const lkFilt = Q.getInquiryLikelihood('q_leading_stress', { biasControl: 'filter' });
  const lkD6 = Q.getInquiryLikelihood('q_leading_stress', { biasControl: 'debias', assumedBias: 0.6 });
  const lkD3 = Q.getInquiryLikelihood('q_leading_stress', { biasControl: 'debias', assumedBias: 0.3 });
  const lkOk = lkNone.available && lkNone.schema === 'microx-inquiry-likelihood' && lkNone.questionId === 'q_leading_stress' && lkNone.questionKind === 'leading'
    && lkNone.leadingness === 0.85 && same(lkNone.outcomes, ['no', 'unsure', 'yes']) && lkNone.biasApplied === false && lkNone.shift === 0
    && same(lkNone.likelihoods[1], [0.02, 0.04, 0.94]) && same(lkNone.nominal[0], [0.90, 0.06, 0.04])
    && lkFilt.available && lkFilt.biasApplied === false && lkFilt.shift === 0 && same(lkFilt.likelihoods, lkNone.likelihoods)
    && lkD6.available && lkD6.biasApplied === true && near(lkD6.shift, 0.51) && near(lkD6.assumedBias, 0.6)
    && near(lkD6.likelihoods[1][0], 0.0353) && near(lkD6.likelihoods[1][1], 0.0706) && near(lkD6.likelihoods[1][2], 0.8941)
    && near(lkD6.likelihoods[0][0], 0.4665) && near(lkD6.likelihoods[0][1], 0.0804) && near(lkD6.likelihoods[0][2], 0.4531)
    && near(lkD3.shift, 0.255) && near(lkD3.likelihoods[0][0], 0.68325) && near(lkD3.likelihoods[0][1], 0.0702) && near(lkD3.likelihoods[0][2], 0.24655)
    && same(lkNone.nominal[1], [0.02, 0.04, 0.94]);
  // 手算验证修正通道公式：(1-shift)*nominal + shift*[0.05,0.10,0.85]，shift=0.51
  const handAdj0 = [0.49 * 0.90 + 0.51 * 0.05, 0.49 * 0.06 + 0.51 * 0.10, 0.49 * 0.04 + 0.51 * 0.85];
  const handOk = near(handAdj0[0], lkD6.likelihoods[0][0], 3e-6) && near(handAdj0[1], lkD6.likelihoods[0][1], 3e-6) && near(handAdj0[2], lkD6.likelihoods[0][2], 3e-6);
  // EIG（uniform 先验）逐题快照
  const eigs = {};
  for (const q of QS) {
    const e = Q.computeQuestionEig(PRIOR, q);
    eigs[q.id] = e.available ? e.eig : null;
  }
  const eigSnap = { q_stress_direct: 0.329822, q_leading_stress: 0.50469, q_joy_direct: 0.309823, q_leading_calm: 0.506406, q_load_direct: 0.326281, q_suppress_direct: 0.266352, q_confirm_calm: 0.236245, q_confirm_tension: 0.24951, q_body_indirect: 0.162863, q_continue_indirect: 0.22187 };
  const eigOk = Object.entries(eigSnap).every(([k, v]) => near(eigs[k], v, 2e-6));
  const e0 = Q.computeQuestionEig(PRIOR, 'q_stress_direct');
  const e0Ok = e0.available && e0.schema === 'microx-inquiry-eig' && e0.questionId === 'q_stress_direct' && near(e0.eig, 0.329822) && near(e0.entropyBefore, 2.321928)
    && near(e0.expectedPosteriorEntropy, 1.992106) && same(e0.outcomeProbabilities, { no: 0.426, unsure: 0.244, yes: 0.33 }) && e0.biasApplied === false && isRoundtrip(e0);
  const eObj = Q.computeQuestionEig({ calm: 0.2, stress: 0.2, joy: 0.2, load: 0.2, suppressed: 0.2 }, 'q_stress_direct');
  const eD6 = Q.computeQuestionEig(PRIOR, 'q_leading_stress', { biasControl: 'debias', assumedBias: 0.6 });
  const eD6b = Q.computeQuestionEig(PRIOR, 'q_leading_stress', { biasControl: 'debias', assumedBias: 0.3 });
  const eDebOk = near(eD6.eig, 0.136405) && eD6.biasApplied === true && near(eD6.shift, 0.51) && near(Q.computeQuestionEig(PRIOR, 'q_leading_calm', { biasControl: 'debias', assumedBias: 0.6 }).eig, 0.144213)
    && near(Q.computeQuestionEig(PRIOR, 'q_confirm_tension', { biasControl: 'debias', assumedBias: 0.6 }).eig, 0.190143)
    && near(Q.computeQuestionEig(PRIOR, 'q_stress_direct', { biasControl: 'debias', assumedBias: 0.6 }).eig, 0.329822)
    && eD6b.available && eD6b.biasApplied === true && near(eD6b.shift, 0.255);
  // 自由文本先验不影响：同上；对象式后验等价
  const objOk = eObj.available && near(eObj.eig, e0.eig) && eObj.entropyBefore === e0.entropyBefore;
  // 自定义 2 类问题 + floor 平滑 + 退化
  const cq = { id: 'c1', leadingness: 0, outcomes: ['no', 'yes'], likelihoods: [[0.9, 0.1], [0.1, 0.9]] };
  const lcq = Q.getInquiryLikelihood(cq, { states: ['a', 'b'] });
  const lcqOk = lcq.available && lcq.questionId === 'c1' && lcq.questionKind === 'custom' && same(lcq.states, ['a', 'b']) && same(lcq.likelihoods, [[0.9, 0.1], [0.1, 0.9]]);
  const cqFloor = Q.getInquiryLikelihood({ id: 'cf', likelihoods: [[1, 0], [0, 1]] }, { states: ['a', 'b'], outcomes: ['no', 'yes'], likelihoodFloor: 0.02 });
  const floorOk = cqFloor.available && near(cqFloor.likelihoods[0][0], 1.02 / 1.04) && near(cqFloor.likelihoods[0][1], 0.02 / 1.04) && cqFloor.warnings.includes('likelihood-floor-applied');
  const degOk = Q.getInquiryLikelihood('nope').reason === 'unknown-question' && Q.getInquiryLikelihood('nope').available === false
    && Q.getInquiryLikelihood(123).reason === 'invalid-question'
    && Q.getInquiryLikelihood({ id: 'bad', likelihoods: [[1, -1], [0.5, 0.5]] }).reason === 'invalid-likelihoods'
    && Q.getInquiryLikelihood({ id: 'bad2', likelihoods: [[1, 0]] }).reason === 'invalid-likelihoods'
    && Q.computeQuestionEig([-1, 2, 0, 0, 0], 'q_stress_direct').reason === 'invalid-posterior'
    && Q.computeQuestionEig('x', 'q_stress_direct').reason === 'invalid-posterior'
    && Q.computeQuestionEig(PRIOR, 'nope').reason === 'unknown-question'
    && Q.computeQuestionEig([0.5, 0.5], { id: 'bad', likelihoods: [[1, 0]] }, { states: ['a', 'b'] }).reason === 'invalid-likelihoods';
  const ok = frozenOk && bankOk && lkOk && handOk && eigOk && e0Ok && eDebOk && objOk && lcqOk && floorOk && degOk;
  check('默认值/问题库冻结 + 似然修正通道（debias β=0.6→shift 0.51：calm 行 [.4665,.0804,.4531]、stress 行 [.0353,.0706,.8941]；β=0.3→shift 0.255）+ uniform 先验 10 题 EIG 手算快照（leading_calm 0.506406/leading_stress 0.50469/stress_direct 0.329822…，debias 后 leading 降到 0.144213/0.136405）+ floor 平滑与退化', ok,
    JSON.stringify({ frozenOk, bankOk, lkOk, handOk, eigOk, e0Ok, eDebOk, objOk, lcqOk, floorOk, degOk, eigs }));
} catch (err) {
  check('默认值/问题库/似然/EIG', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 2) 贝叶斯更新 + bandit 奖励
// ---------------------------------------------------------------------------
try {
  // 手算：uniform × q_stress_direct yes 行 [.05,.80,.10,.40,.30]/和 .33 → [0.030303,0.484848,0.060606,0.242424,0.181818]
  const upd = Q.updateInquiryPosterior(PRIOR, 'q_stress_direct', 'yes');
  const updOk = upd.available && upd.schema === 'microx-inquiry-update' && upd.questionId === 'q_stress_direct' && upd.answer === 'yes' && upd.outcomeIndex === 2
    && same(upd.posterior, [0.030303, 0.484848, 0.060606, 0.242424, 0.181818]) && upd.posteriorByState.stress === 0.484848 && upd.posteriorByState.calm === 0.030303
    && near(upd.entropyBefore, 2.321928) && near(upd.entropyAfter, 1.847128) && near(upd.infoGain, 0.4748) && near(upd.predictedProbability, 0.33)
    && upd.biasApplied === false && isRoundtrip(upd);
  const updIdx = Q.updateInquiryPosterior({ calm: 0.2, stress: 0.2, joy: 0.2, load: 0.2, suppressed: 0.2 }, 'q_stress_direct', 2);
  const updIdxOk = updIdx.available && same(updIdx.posterior, upd.posterior) && updIdx.answer === 'yes' && updIdx.outcomeIndex === 2;
  // q_leading_calm yes（名义似然：[.94,.04,.90,.35,.30] 和 2.53）→ [0.371542,0.01581,0.355731,0.13834,0.118577]
  const updL = Q.updateInquiryPosterior(PRIOR, 'q_leading_calm', 'yes');
  const updLOk = updL.available && same(updL.posterior, [0.371542, 0.01581, 0.355731, 0.13834, 0.118577]) && near(updL.infoGain, 0.406641) && near(updL.predictedProbability, 0.506);
  // debias 更新：q_leading_stress yes，β=0.6（修正通道行 [.4531,.0804,.4665,.298,.260]? 按计算）
  const updD = Q.updateInquiryPosterior(PRIOR, 'q_leading_stress', 'yes', { biasControl: 'debias', assumedBias: 0.6 });
  const updN = Q.updateInquiryPosterior(PRIOR, 'q_leading_stress', 'yes');
  const updDOk = updD.available && updD.biasApplied === true && near(updD.shift, 0.51) && same(updD.posterior, [0.149301, 0.294616, 0.149301, 0.199354, 0.207427])
    && near(updD.infoGain, 0.048681) && near(updD.entropyAfter, 2.273247)
    && updN.available && updN.biasApplied === false && same(updN.posterior, [0.022599, 0.531073, 0.022599, 0.19774, 0.225989])
    && updN.posterior[1] > updD.posterior[1] + 0.2;
  // 更新退化
  const degOk = Q.updateInquiryPosterior(PRIOR, 'q_stress_direct', 'maybe').reason === 'invalid-answer'
    && Q.updateInquiryPosterior(PRIOR, 'q_stress_direct', 5).reason === 'invalid-answer'
    && Q.updateInquiryPosterior([0, 0, 0, 0, 0], 'q_stress_direct', 'yes').reason === 'invalid-posterior'
    && Q.updateInquiryPosterior(PRIOR, 'nope', 'yes').reason === 'unknown-question'
    && Q.updateInquiryPosterior(PRIOR, 'q_stress_direct', 'yes', { biasControl: 'none' }).available === true;
  // bandit 奖励记录：纯函数、均值、负奖励截断、退化
  const b0 = { counts: {}, rewardSums: {}, total: 0, history: [] };
  const b0c = clone(b0);
  const b1 = Q.recordBanditReward(b0, 'q1', 0.5);
  const b2 = Q.recordBanditReward(b1.bandit, 'q1', 0.25);
  const b3 = Q.recordBanditReward(b2.bandit, 'q2', -0.2);
  const bandOk = b1.available && same(b1.bandit.counts, { q1: 1 }) && same(b1.bandit.rewardSums, { q1: 0.5 }) && b1.bandit.total === 1 && near(b1.meanReward, 0.5) && b1.count === 1
    && same(b1.bandit.history, [{ questionId: 'q1', reward: 0.5 }]) && same(b0, b0c)
    && b2.available && same(b2.bandit.counts, { q1: 2 }) && near(b2.bandit.rewardSums.q1, 0.75) && b2.bandit.total === 2 && near(b2.meanReward, 0.375)
    && b3.available && b3.bandit.counts.q2 === 1 && b3.bandit.rewardSums.q2 === 0 && b3.bandit.total === 3 && b3.warnings.includes('negative-reward-clamped')
    && Q.recordBanditReward(b0, '', 1).reason === 'invalid-question-id' && Q.recordBanditReward(b0, 'q', NaN).reason === 'invalid-reward'
    && isRoundtrip(b3.bandit);
  const ok = updOk && updIdxOk && updLOk && updDOk && degOk && bandOk;
  check('贝叶斯更新手算：q_stress_direct yes → [0.030303,0.484848,0.060606,0.242424,0.181818]（H 2.321928→1.847128，增益 0.4748，预测概率 0.33）、索引应答/对象后验等价、q_leading_calm yes 0.406641、debias β=0.6 后验 [0.149301,…] 对比名义 [0.022599,0.531073,…]；bandit 奖励记录（0.5+0.25→均值 0.375、负奖励截断、纯函数、退化）', ok,
    JSON.stringify({ updOk, updIdxOk, updLOk, updDOk, degOk, bandOk, upd: upd.posterior, updD: updD.posterior }));
} catch (err) {
  check('贝叶斯更新 + bandit', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 3) 选题策略
// ---------------------------------------------------------------------------
try {
  // EIG 默认：uniform → q_leading_calm 0.506406；排行完整
  const sE = Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'eig' });
  const rankExpected = ['q_leading_calm', 'q_leading_stress', 'q_stress_direct', 'q_load_direct', 'q_joy_direct', 'q_suppress_direct', 'q_confirm_tension', 'q_confirm_calm', 'q_continue_indirect', 'q_body_indirect'];
  const eigOk = sE.available && sE.schema === 'microx-inquiry-selection' && sE.strategy === 'eig' && sE.questionId === 'q_leading_calm' && near(sE.eig, 0.506406) && near(sE.score, 0.506406)
    && sE.question.id === 'q_leading_calm' && sE.question.kind === 'leading' && sE.question.leadingness === 0.85 && same(sE.ranking.map((r) => r.questionId), rankExpected)
    && sE.eligibleCount === 10 && same(sE.filtered, []) && same(sE.invalid, []) && same(sE.maxReached, []) && sE.askedCountBefore === 0 && sE.biasApplied === false && isRoundtrip(sE);
  const sE2 = Q.selectInquiryQuestion(PRIOR, { askedIds: ['q_leading_calm'] }, { strategy: 'eig' });
  const sE9 = Q.selectInquiryQuestion(PRIOR, { askedIds: rankExpected.slice(0, 9) }, { strategy: 'eig' });
  const sEAll = Q.selectInquiryQuestion(PRIOR, { askedIds: rankExpected }, { strategy: 'eig' });
  const askedOk = sE2.available && sE2.questionId === 'q_leading_stress' && sE2.maxReached.includes('q_leading_calm') && sE2.ranking.length === 9
    && sE9.available && sE9.questionId === 'q_body_indirect' && sE9.eligibleCount === 1
    && sEAll.available === false && sEAll.reason === 'no-eligible-questions' && sEAll.maxReached.length === 10 && sEAll.eligibleCount === 0;
  // filter：剔除 2 道引导题 → q_stress_direct 0.329822
  const sF = Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'eig', biasControl: 'filter', leadingThreshold: 0.3 });
  const sF2 = Q.selectInquiryQuestion(PRIOR, { askedIds: ['q_stress_direct'] }, { strategy: 'eig', biasControl: 'filter' });
  const filterOk = sF.available && sF.questionId === 'q_stress_direct' && near(sF.eig, 0.329822) && same(sF.filtered, ['q_leading_stress', 'q_leading_calm']) && sF.eligibleCount === 8 && sF.biasControl === 'filter'
    && near(Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'eig', biasControl: 'filter', leadingThreshold: 0.1 }).eig, 0.329822)
    && sF2.available && sF2.questionId === 'q_load_direct' && sF2.filtered.length === 2;
  // debias：leading 题 EIG 下降 → q_stress_direct
  const sD = Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'eig', biasControl: 'debias', assumedBias: 0.6 });
  const debOk = sD.available && sD.questionId === 'q_stress_direct' && near(sD.eig, 0.329822) && sD.biasApplied === false
    && same(sD.ranking.slice(0, 4).map((r) => [r.questionId, r.eig]), [['q_stress_direct', 0.329822], ['q_load_direct', 0.326281], ['q_joy_direct', 0.309823], ['q_suppress_direct', 0.266352]]);
  // fixed：默认顺序；asked 跳过；context.fixedOrder 优先；未知顺序项忽略
  const sFix0 = Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'fixed' });
  const sFix1 = Q.selectInquiryQuestion(PRIOR, { askedIds: ['q_stress_direct'] }, { strategy: 'fixed' });
  const sFix2 = Q.selectInquiryQuestion(PRIOR, { fixedOrder: ['q_joy_direct', 'q_stress_direct'] }, { strategy: 'fixed' });
  const sFix3 = Q.selectInquiryQuestion(PRIOR, { fixedOrder: ['unknown', 'q_body_indirect', 'q_joy_direct'] }, { strategy: 'fixed' });
  const fixOk = sFix0.available && sFix0.questionId === 'q_stress_direct' && sFix0.eligibleCount === 10
    && sFix1.questionId === 'q_leading_stress' && sFix1.maxReached.includes('q_stress_direct') && sFix1.eligibleCount === 9
    && sFix2.questionId === 'q_joy_direct' && near(sFix2.score, 0.309823)
    && sFix3.questionId === 'q_body_indirect';
  // random：确定性子序列（rngState 42 → q_confirm_calm，下一状态 1831565855）
  const sR = Q.selectInquiryQuestion(PRIOR, { rngState: 42 }, { strategy: 'random', seed: 42 });
  const sR2 = Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'random', seed: 99 });
  const sREx = Q.selectInquiryQuestion(PRIOR, { rngState: 42, askedIds: ['q_confirm_calm'] }, { strategy: 'random', seed: 42 });
  const randOk = sR.available && sR.questionId === 'q_confirm_calm' && sR.index === 6 && sR.rngState === 1831565855 && sR.eligibleCount === 10
    && sR2.available && sR2.rngState !== sR.rngState && sR2.questionId === 'q_joy_direct' && sR2.rngState === 1831565912
    && sREx.available && sREx.questionId === 'q_suppress_direct' && sREx.questionId !== 'q_confirm_calm' && sREx.eligibleCount === 9
    && same(Q.selectInquiryQuestion(PRIOR, { rngState: 42 }, { strategy: 'random', seed: 42 }), sR);
  // bandit：UCB 分数手算
  const bFresh = { counts: {}, rewardSums: {}, total: 0, history: [] };
  const sB0 = Q.selectInquiryQuestion(PRIOR, { bandit: bFresh }, { strategy: 'bandit' });
  const b1 = Q.recordBanditReward(bFresh, 'q_stress_direct', 0.5).bandit;
  const sB1 = Q.selectInquiryQuestion(PRIOR, { bandit: b1, askedIds: ['q_stress_direct'] }, { strategy: 'bandit' });
  const sB1NoRepeat = Q.selectInquiryQuestion(PRIOR, { bandit: b1, askedIds: ['q_stress_direct'] }, { strategy: 'bandit', maxRepeats: 1 });
  const bonus0 = 0.15 * Math.sqrt(Math.log(2) / 1);
  const bonus1 = 0.15 * Math.sqrt(Math.log(2) / 2);
  const banditOk = sB0.available && sB0.questionId === 'q_leading_calm' && near(sB0.score, 0.506406) && near(sB0.ranking[1].score, 0.50469)
    && sB1.available && sB1.questionId === 'q_leading_calm' && near(sB1.score, 0.506406 + bonus0, 3e-6) && near(sB1.ranking[0].score, 0.506406 + bonus0, 3e-6)
    && near(sB1.ranking[1].score, 0.50469 + bonus0, 3e-6) && near(sB1.ranking[2].score, 0.5 + bonus1, 3e-6) && sB1.ranking[2].questionId === 'q_stress_direct' && sB1.ranking[2].askedCount === 1
    && near(sB1.ranking[3].score, 0.326281 + bonus0, 3e-6) && near(sB1.eig, 0.506406) && sB1.maxReached.includes('q_stress_direct') === false
    && sB1NoRepeat.available && sB1NoRepeat.maxReached.includes('q_stress_direct') && sB1NoRepeat.ranking.length === 9 && sB1NoRepeat.ranking.every((r) => r.questionId !== 'q_stress_direct');
  // 自定义 2 类问题 + 退化
  const cq = { id: 'c1', outcomes: ['no', 'yes'], likelihoods: [[0.9, 0.1], [0.1, 0.9]], leadingness: 0 };
  const sC = Q.selectInquiryQuestion([0.5, 0.5], {}, { states: ['a', 'b'], questions: [cq] });
  const degOk = Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'magic' }).reason === 'invalid-strategy'
    && Q.selectInquiryQuestion('x', {}, {}).reason === 'invalid-posterior'
    && Q.selectInquiryQuestion(PRIOR, {}, { questions: [] }).reason === 'no-questions'
    && Q.selectInquiryQuestion(PRIOR, {}, { questions: [{ id: 'x', likelihoods: [[1, 0]] }] }).reason === 'no-eligible-questions'
    && sC.available && sC.questionId === 'c1' && near(sC.eig, 0.531004) && same(sC.question.outcomes, ['no', 'yes'])
    && Q.selectInquiryQuestion(PRIOR, {}, { strategy: 'eig' }).warnings === undefined;
  const ok = eigOk && askedOk && filterOk && debOk && fixOk && randOk && banditOk && degOk;
  check('选题策略：EIG 排行与 q_leading_calm 0.506406、已问 1/9/10 题行为（no-eligible-questions）、filter 剔除 2 引导题→q_stress_direct 0.329822、debias 排行、fixed 顺序/fixedOrder/未知忽略、random seed 42→q_confirm_calm 且 rngState 1831565855（不同 seed 不同、已问排除）、bandit UCB 手算（+0.124883 冷启动奖励、0.5+0.088306、maxRepeats=1/2）、自定义 2 类与 4 类退化', ok,
    JSON.stringify({ eigOk, askedOk, filterOk, debOk, fixOk, randOk, banditOk, degOk, sB1: sB1.ranking.slice(0, 4) }));
} catch (err) {
  check('选题策略', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 4) 事件编码 + 离线复算
// ---------------------------------------------------------------------------
try {
  const ep = Q.runInquiryEpisode('stress', 'eig', { steps: 5, seed: 11 });
  // 事件编码：步骤自动展开 ask+answer
  const enc = Q.encodeInquiryEvents(ep.transcript);
  const encOk = enc.available && enc.schema === 'microx-inquiry-event-log' && enc.eventCount === 10 && same(enc.counts, { ask: 5, answer: 5, skip: 0, stop: 0 })
    && same(enc.questionCounts, { q_leading_calm: 2, q_load_direct: 2, q_suppress_direct: 2, q_leading_stress: 2, q_stress_direct: 2 })
    && same(enc.answerCounts, { yes: 2, no: 1, unsure: 2 }) && same(enc.questionsSeen, ['q_leading_calm', 'q_load_direct', 'q_suppress_direct', 'q_leading_stress', 'q_stress_direct'])
    && enc.invalidCount === 0 && enc.truncated === 0 && enc.tStart === 1 && enc.tEnd === 5 && enc.durationSec === 4 && enc.warnings.length === 0 && isRoundtrip(enc);
  const a0 = enc.events[0]; const a1 = enc.events[1];
  const evOk = a0.seq === 1 && a0.kind === 'ask' && a0.t === 1 && a0.questionId === 'q_leading_calm' && a0.questionKind === 'leading' && a0.leadingness === 0.85 && a0.step === 1 && near(a0.eigBefore, 0.506406) && near(a0.entropyBefore, 2.321928)
    && a1.seq === 2 && a1.kind === 'answer' && a1.t === 1 && a1.questionId === 'q_leading_calm' && a1.answer === 'yes' && a1.answerIndex === 2 && a1.step === 1
    && near(a1.eigBefore, 0.506406) && near(a1.infoGain, 0.406641) && near(a1.entropyAfter, 1.915287) && same(a1.posteriorAfter, [0.371542, 0.01581, 0.355731, 0.13834, 0.118577]);
  // 显式事件：ask/answer/skip/stop + stop 之后丢弃
  const epClone = clone(ep.transcript);
  const ex = Q.encodeInquiryEvents([
    { type: 'ask', questionId: 'q_stress_direct', t: 0, eigBefore: 0.329822 },
    { type: 'answer', questionId: 'q_stress_direct', answer: 'yes', t: 2, infoGain: 0.4748, posteriorAfter: { calm: 0.030303, stress: 0.484848, joy: 0.060606, load: 0.242424, suppressed: 0.181818 } },
    { type: 'skip', questionId: 'q_joy_direct', t: 3 }, { type: 'stop', t: 4 }, { type: 'ask', questionId: 'q_load_direct', t: 5 },
  ]);
  const exOk = ex.available && same(ex.counts, { ask: 1, answer: 1, skip: 1, stop: 1 }) && same(ex.questionCounts, { q_stress_direct: 2, q_joy_direct: 1 })
    && ex.droppedAfterStop === 1 && ex.warnings.includes('events-dropped-after-stop') && ex.tStart === 0 && ex.tEnd === 4 && ex.durationSec === 4
    && ex.events.length === 4 && ex.events[2].kind === 'skip' && ex.events[2].questionId === 'q_joy_direct' && ex.events[3].kind === 'stop' && ex.events[3].t === 4;
  // 非法事件/时间倒序
  const ex2 = Q.encodeInquiryEvents([null, { type: 'ask' }, { type: 'answer', questionId: 'q_stress_direct', answer: 'maybe' }, { type: 'unknown' }, { type: 'ask', questionId: 'nope' }, { type: 'ask', questionId: 'q_stress_direct', t: 5 }, { type: 'answer', questionId: 'q_stress_direct', answer: 'yes', t: 2 }]);
  const ex2Ok = ex2.available && ex2.eventCount === 2 && ex2.invalidCount === 5 && ex2.invalidEvents.length === 5 && ex2.invalidEvents[0].reason === 'invalid-event'
    && ex2.invalidEvents[1].reason === 'missing-question' && ex2.invalidEvents[2].reason === 'invalid-answer' && ex2.invalidEvents[3].reason === 'invalid-event' && ex2.invalidEvents[4].reason === 'unknown-question'
    && ex2.tStart === 2 && ex2.tEnd === 5 && ex2.warnings.includes('invalid-events-dropped') && ex2.warnings.includes('time-out-of-order')
    && ex2.events[0].kind === 'ask' && ex2.events[1].kind === 'answer' && ex2.events[1].answer === 'yes';
  // 截断
  const tr = Q.encodeInquiryEvents(ep.transcript, { maxEvents: 3 });
  const trOk = tr.available && tr.eventCount === 3 && tr.truncated === 7 && same(tr.counts, { ask: 2, answer: 1, skip: 0, stop: 0 }) && tr.warnings.includes('events-truncated') && tr.events[2].kind === 'ask' && tr.events[2].questionId === 'q_load_direct';
  // 退化
  const encDeg = Q.encodeInquiryEvents('x').reason === 'invalid-input' && Q.encodeInquiryEvents([]).reason === 'empty-input' && Q.encodeInquiryEvents({ events: [] }).reason === 'empty-input'
    && Q.encodeInquiryEvents([{ foo: 1 }]).reason === 'no-valid-events' && Q.encodeInquiryEvents([{ foo: 1 }]).invalidCount === 1 && same(ep.transcript, epClone);
  // 离线复算：transcript / 编码日志 / episode 导出
  const rep = Q.replayInquirySession(ep.transcript);
  const repOk = rep.available && rep.schema === 'microx-inquiry-replay' && rep.available && same(rep.finalPosterior, ep.finalPosterior) && rep.finalMap === 'suppressed' && rep.stepCount === 5 && rep.skippedSteps === 0
    && rep.replayOk === true && rep.mismatches.length === 0 && near(rep.priorEntropy, 2.321928) && near(rep.finalEntropy, 2.154721) && near(rep.entropyReduction, 0.167207)
    && near(rep.meanSelectedEig, 0.275072) && near(rep.totalInfoGain, 1.007762) && near(rep.meanInfoGain, 0.201552) && rep.truth === null && rep.mapCorrect === null && isRoundtrip(rep);
  const repEnc = Q.replayInquirySession(enc);
  const repEp = Q.replayInquirySession(ep);
  const repVar = repEnc.available && same(repEnc.finalPosterior, ep.finalPosterior) && repEnc.replayOk === true && repEnc.stepCount === 5
    && repEp.available && repEp.finalMap === 'suppressed' && repEp.replayOk === true && repEp.truth === 'stress' && repEp.truthIndex === 1 && repEp.mapCorrect === false;
  // 篡改检测：改后验 / 改 EIG
  const tam = ep.transcript.map((s, i) => (i === 1 ? { ...s, posteriorAfter: [0.9, 0.025, 0.025, 0.025, 0.025] } : s));
  const repTam = Q.replayInquirySession(tam);
  const tamOk = repTam.available && repTam.replayOk === false && repTam.mismatches.length === 5 && repTam.mismatches[0].seq === 4 && repTam.mismatches[0].questionId === 'q_load_direct'
    && repTam.mismatches[0].field === 'posteriorAfter.calm' && repTam.mismatches[0].recorded === 0.9 && near(repTam.mismatches[0].recomputed, 0.458355) && repTam.warnings.includes('replay-mismatch')
    && same(repTam.finalPosterior, rep.finalPosterior);
  const tamE = ep.transcript.map((s, i) => (i === 0 ? { ...s, eigBefore: 0.999 } : s));
  const repTamE = Q.replayInquirySession(tamE);
  const tamEOk = repTamE.replayOk === false && repTamE.mismatches.length === 1 && repTamE.mismatches[0].field === 'eigBefore' && repTamE.mismatches[0].recorded === 0.999 && near(repTamE.mismatches[0].recomputed, 0.506406);
  const noAns = Q.replayInquirySession({ events: [{ type: 'ask', questionId: 'q_stress_direct' }] });
  const repDeg = noAns.available === false && noAns.reason === 'no-valid-steps' && same(noAns.prior, [0.2, 0.2, 0.2, 0.2, 0.2])
    && Q.replayInquirySession(ep.transcript, { prior: [1] }).reason === 'invalid-prior'
    && Q.replayInquirySession('x').reason === 'invalid-input'
    && Q.replayInquirySession([]).reason === 'empty-input'
    && Q.replayInquirySession([null, { foo: 1 }]).reason === 'no-valid-events';
  const ok = encOk && evOk && exOk && ex2Ok && trOk && encDeg && repOk && repVar && tamOk && tamEOk && repDeg;
  check('事件编码与离线复算：步骤→10 事件（ask5/answer5、每题 2 次、答案 yes2/no1/unsure2、t 1–5）；显式 ask/answer/skip/stop（stop 后丢弃 1、skip 计数）；5 类非法事件计数、时间倒序告警；maxEvents=3 截断 7 并重建计数；replay 终态 [0.178432,0.081699,0.204355,0.155267,0.380246]/MAP suppressed/均值 EIG 0.275072/总增益 1.007762/replayOk；改后验 5 处不一致（seq4 q_load_direct posteriorAfter.calm 0.9 vs 0.458355）、改 EIG 1 处不一致；4 类退化', ok,
    JSON.stringify({ encOk, evOk, exOk, ex2Ok, trOk, encDeg, repOk, repVar, tamOk, tamEOk, repDeg }));
} catch (err) {
  check('事件编码 + 离线复算', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 5) 单段合成对话 + Guided Probe 桥接
// ---------------------------------------------------------------------------
try {
  const ep = Q.runInquiryEpisode('stress', 'eig', { steps: 5, seed: 11 });
  const epOk = ep.available && ep.schema === 'microx-inquiry-episode' && ep.truth === 'stress' && ep.truthIndex === 1 && ep.strategy === 'eig' && ep.stepsUsed === 5 && ep.requestedSteps === 5
    && same(ep.finalPosterior, [0.178432, 0.081699, 0.204355, 0.155267, 0.380246]) && ep.finalMap === 'suppressed' && ep.mapIndex === 4 && ep.correct === false
    && near(ep.finalEntropy, 2.154721) && near(ep.entropyReduction, 0.167207) && near(ep.totalInfoGain, 1.007762) && near(ep.meanInfoGain, 0.201552)
    && same(ep.transcript.map((t) => t.questionId), ['q_leading_calm', 'q_load_direct', 'q_suppress_direct', 'q_leading_stress', 'q_stress_direct'])
    && same(ep.transcript.map((t) => t.answer), ['yes', 'no', 'unsure', 'yes', 'unsure']) && near(ep.transcript[0].infoGain, 0.406641) && near(ep.transcript[0].eigBefore, 0.506406)
    && same(ep.transcript[0].posteriorAfter, [0.371542, 0.01581, 0.355731, 0.13834, 0.118577]) && ep.askedIds.length === 5 && ep.bandit.total === 5 && ep.warnings.length === 0 && isRoundtrip(ep)
    && same(Q.runInquiryEpisode('stress', 'eig', { steps: 5, seed: 11 }), ep)
    && !same(Q.runInquiryEpisode('stress', 'eig', { steps: 5, seed: 12 }).transcript, ep.transcript);
  // 有偏应答者：calm seed 11 无偏/有偏 none/filter/debias
  const c0 = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 11, biasStrength: 0 });
  const cN = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 11, biasStrength: 0.6, biasControl: 'none' });
  const cF = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 11, biasStrength: 0.6, biasControl: 'filter' });
  const cD = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 11, biasStrength: 0.6, biasControl: 'debias', assumedBias: 0.6 });
  const biasOk = c0.available && same(c0.finalPosterior, [0.636929, 0.000059, 0.347021, 0.007251, 0.00874]) && c0.finalMap === 'calm' && c0.correct === true
    && same(cN.finalPosterior, [0.392343, 0.026102, 0.391736, 0.053149, 0.13667]) && same(cN.transcript.map((t) => t.questionId), ['q_leading_calm', 'q_load_direct', 'q_suppress_direct', 'q_leading_stress', 'q_stress_direct'])
    && same(cF.finalPosterior, [0.597172, 0.00086, 0.384971, 0.0043, 0.012697]) && same(cD.finalPosterior, cF.finalPosterior) && cF.finalMap === 'calm' && cD.finalMap === 'calm'
    && cF.transcript.every((t) => t.questionKind !== 'leading') && cD.transcript.every((t) => t.questionKind !== 'leading');
  // 偏差翻转 MAP：truth calm seed 6 无偏 calm、有偏 none 误判 joy；filter/debias 纠正回 calm
  const f0 = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 6, biasStrength: 0 });
  const fN = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 6, biasStrength: 0.6, biasControl: 'none' });
  const fF = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 6, biasStrength: 0.6, biasControl: 'filter' });
  const fD = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 6, biasStrength: 0.6, biasControl: 'debias', assumedBias: 0.6 });
  const fDm = Q.runInquiryEpisode('calm', 'eig', { steps: 5, seed: 6, biasStrength: 0.6, biasControl: 'debias', assumedBias: 0.3 });
  const flipOk = f0.available && f0.correct === true && f0.finalMap === 'calm' && same(f0.finalPosterior, [0.742362, 0.000244, 0.253466, 0.000932, 0.002996])
    && fN.available && fN.correct === false && fN.finalMap === 'joy' && same(fN.finalPosterior, [0.363186, 0.000273, 0.601777, 0.014315, 0.02045])
    && fF.available && fF.correct === true && fF.finalMap === 'calm' && same(fF.finalPosterior, [0.748552, 0.000593, 0.246405, 0.000809, 0.003641])
    && fD.available && fD.correct === true && same(fD.finalPosterior, fF.finalPosterior)
    && fDm.available && fDm.correct === true && same(fDm.finalPosterior, fF.finalPosterior)
    && same(fF.transcript.map((t) => t.questionId), ['q_stress_direct', 'q_load_direct', 'q_suppress_direct', 'q_body_indirect', 'q_continue_indirect']);
  // 退化与数字索引
  const epNum = Q.runInquiryEpisode(2, 'fixed', { steps: 2, seed: 5 });
  const epDeg = Q.runInquiryEpisode('nope').reason === 'invalid-truth' && Q.runInquiryEpisode('calm', 'eig', { prior: [1] }).reason === 'invalid-prior'
    && Q.runInquiryEpisode('calm', 'magic').reason === 'invalid-strategy' && Q.runInquiryEpisode('calm', 'eig', { questions: [{ id: 'bad', likelihoods: [[1, 0]] }] }).reason === 'no-eligible-questions'
    && epNum.available && epNum.truth === 'joy' && epNum.truthIndex === 2 && epNum.stepsUsed === 2 && same(epNum.transcript.map((t) => [t.questionId, t.answer]), [['q_stress_direct', 'no'], ['q_leading_stress', 'no']]);
  // Guided Probe 桥接：8 题，似然/outcomeMap 对齐 active-probe
  const bridge = Q.buildGuidedProbeBridge();
  const bridge2 = Q.buildGuidedProbeBridge({ taskIds: ['stress', 'nback'] });
  const bridgeOk = Array.isArray(bridge) && bridge.length === 8 && bridge[0].id === 'probe:baseline' && bridge[0].sourceTaskId === 'baseline' && bridge[0].kind === 'guided-bridge'
    && bridge[0].leadingness === 0 && same(bridge[0].outcomes, ['no', 'unsure', 'yes']) && same(bridge[0].outcomeMap, { low: 'no', mid: 'unsure', high: 'yes' })
    && same(bridge[0].likelihoods[0], [0.70, 0.25, 0.05]) && bridge[0].text === '自然基线' && bridge[0].textEn === 'Natural Baseline'
    && bridge.every((q, i) => q.id === `probe:${A.ACTIVE_PROBE_TASKS[i].id}` && q.likelihoods.length === 5)
    && bridge2.length === 2 && same(bridge2.map((q) => q.id), ['probe:stress', 'probe:nback']);
  // 桥接会话 → 探询事件 → 复算，与 active-probe buildActiveProbeAnalysis 对齐
  const session = {
    prior: { calm: 0.2, stress: 0.2, joy: 0.2, load: 0.2, suppressed: 0.2 },
    steps: [
      { taskId: 'stress', outcome: 'high', tStart: 0, tEnd: 12 }, { taskId: 'nback', outcome: 'low', tStart: 12, tEnd: 27 },
      { taskId: 'joy', outcome: 'mid', tStart: 27, tEnd: 39 }, { taskId: 'suppress', outcome: 'high', tStart: 39, tEnd: 51 },
    ],
  };
  const conv = Q.encodeGuidedProbeSession(session);
  const convOk = conv.available && conv.schema === 'microx-inquiry-probe-bridge' && conv.source === 'guided-probe' && same(conv.states, STATES) && same(conv.outcomes, ['no', 'unsure', 'yes'])
    && same(conv.prior, [0.2, 0.2, 0.2, 0.2, 0.2]) && conv.questions.length === 4 && conv.events.length === 8 && conv.stepCount === 4 && conv.skippedSteps === 0 && conv.invalidSteps === 0
    && conv.events[0].type === 'ask' && conv.events[0].questionId === 'probe:stress' && conv.events[0].t === 0
    && conv.events[1].type === 'answer' && conv.events[1].questionId === 'probe:stress' && conv.events[1].t === 12 && conv.events[1].answer === 'yes';
  const rep = Q.replayInquirySession(conv);
  const ap = A.buildActiveProbeAnalysis(session, { prior: session.prior });
  const convRepOk = rep.available && rep.replayOk === true && rep.mismatches.length === 0 && rep.finalMap === 'stress' && rep.stepCount === 4 && same(rep.finalPosterior, [0.02058, 0.565172, 0.039578, 0.042216, 0.332454])
    && ap.available && ap.mapState === 'stress' && STATES.every((s, i) => near(rep.finalPosterior[i], ap.finalPosterior[s], 2e-6))
    && near(rep.steps[0].eigBefore, ap.steps[0].selectedEig, 2e-6) && near(rep.totalInfoGain, ap.totalInfoGain, 2e-5) && near(rep.meanSelectedEig, ap.meanSelectedEig, 2e-5);
  // 桥接篡改检测（记录的 eigBefore 与重算不符）
  const sessionB = { steps: [{ taskId: 'stress', outcome: 'high', tStart: 0, tEnd: 12, eigBefore: 0.5 }, { taskId: 'nback', outcome: 'low', tStart: 12, tEnd: 27 }] };
  const convB = Q.encodeGuidedProbeSession({ activeProbe: sessionB });
  const repB = Q.replayInquirySession(convB);
  const apB = A.buildActiveProbeAnalysis({ activeProbe: sessionB });
  const convTamOk = repB.available && repB.replayOk === false && repB.mismatches.length === 1 && repB.mismatches[0].field === 'eigBefore' && repB.mismatches[0].recorded === 0.5
    && apB.available && STATES.every((s, i) => near(repB.finalPosterior[i], apB.finalPosterior[s], 2e-6));
  // 桥接跳过/无效步骤与退化
  const convSkip = Q.encodeGuidedProbeSession({ steps: [{ taskId: 'stress', outcome: 'high', tStart: 0, tEnd: 12 }, { taskId: 'unknown', outcome: 'high' }, { taskId: 'joy', outcome: 'bad' }, { taskId: 'nback', outcome: 'low', skipped: true }, 5, { taskId: 'suppress', outcome: 'no', tStart: 12, tEnd: 24 }] });
  const convSkipOk = convSkip.available && convSkip.events.length === 4 && convSkip.stepCount === 2 && convSkip.skippedSteps === 3 && convSkip.invalidSteps === 1
    && same(convSkip.skipped.map((x) => x.reason), ['unknown-task', 'missing-or-invalid-outcome', 'skipped', 'invalid-step']);
  const convDeg = Q.encodeGuidedProbeSession([]).reason === 'empty-input' && Q.encodeGuidedProbeSession('x').reason === 'invalid-input' && Q.encodeGuidedProbeSession({ steps: [] }).reason === 'empty-input'
    && Q.encodeGuidedProbeSession({ steps: [{ taskId: 'stress', outcome: 'high' }] }, { prior: [1] }).reason === 'invalid-prior'
    && Q.encodeGuidedProbeSession({ steps: [{ taskId: 'unknown', outcome: 'high' }] }).reason === 'no-valid-steps';
  const ok = epOk && biasOk && flipOk && epDeg && bridgeOk && convOk && convRepOk && convTamOk && convSkipOk && convDeg;
  check('单段合成对话与桥接：episode(stress,seed11) 终态/MAP suppressed/5 步答案序列；calm seed11 有偏 none 后验偏移而 filter/debias 纠正；calm seed6 有偏 none 误判 joy→filter/debias（含假定偏差 0.3）纠正回 calm；桥接 8 题似然对齐；会话 4 步→探询事件→复算 MAP stress/终态与 buildActiveProbeAnalysis 一致（EIG/总增益同）+ 篡改 eigBefore 检出 + 跳过计数 + 退化', ok,
    JSON.stringify({ epOk, biasOk, flipOk, epDeg, bridgeOk, convOk, convRepOk, convTamOk, convSkipOk, convDeg }));
} catch (err) {
  check('单段合成对话 + Guided Probe 桥接', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 6) 合成对话对照（120 受试者 × 5 步）
// ---------------------------------------------------------------------------
try {
  const simOpts = { subjects: 120, steps: 5, seed: 20261224 };
  const sim = Q.simulateInquiryDialogue(simOpts);
  const u = sim.unbiased; const bn = sim.biased.none; const bf = sim.biased.filter; const bd = sim.biased.debias;
  const m = (x) => ({ n: x.n, accuracy: x.accuracy, brier: x.brier, brierSkill: x.brierSkill, logLoss: x.logLoss, meanFinalEntropy: x.meanFinalEntropy, meanTotalInfoGain: x.meanTotalInfoGain, ece: x.ece, meanConfidence: x.meanConfidence, calibrationGap: x.calibrationGap });
  const simOk = sim.available && sim.schema === 'microx-inquiry-simulation' && sim.syntheticOnly === true && sim.noAccuracyClaim === true && sim.evidenceLevel === 'synthetic_only'
    && sim.subjects === 120 && sim.steps === 5 && sim.seed === 20261224 && near(sim.biasStrength, 0.6) && near(sim.assumedBias, 0.6) && sim.K === 5
    && same(sim.strategies, ['eig', 'bandit', 'random', 'fixed']) && same(sim.biasControls, ['none', 'filter', 'debias'])
    && u.eig.n === 120 && u.eig.skipped === 0 && near(u.eig.accuracy, 0.725) && near(u.eig.brier, 0.417104, 2e-6) && near(u.eig.brierSkill, 0.47862) && near(u.eig.ece, 0.079755) && near(u.eig.meanFinalEntropy, 1.052061) && near(u.eig.meanTotalInfoGain, 1.499057) && near(u.eig.calibrationGap, -0.032029)
    && near(u.bandit.accuracy, 0.708333) && near(u.bandit.brier, 0.363169) && near(u.bandit.ece, 0.049393) && near(u.bandit.meanFinalEntropy, 0.962549)
    && near(u.random.accuracy, 0.625) && near(u.random.brier, 0.501244) && near(u.random.ece, 0.094208) && near(u.random.meanFinalEntropy, 1.301706)
    && near(u.fixed.accuracy, 0.591667) && near(u.fixed.brier, 0.493472) && near(u.fixed.ece, 0.072293) && near(u.fixed.meanFinalEntropy, 1.125129)
    // 无偏：EIG 与 bandit 均优于随机/固定
    && u.eig.accuracy > u.random.accuracy && u.eig.accuracy > u.fixed.accuracy && u.eig.brier < u.random.brier && u.eig.brier < u.fixed.brier
    && u.bandit.accuracy > u.random.accuracy && u.bandit.accuracy > u.fixed.accuracy && u.bandit.brier < u.random.brier && u.bandit.brier < u.fixed.brier
    // 有偏 none：EIG 准确率下降、Brier/ECE 变差
    && near(bn.eig.accuracy, 0.566667) && near(bn.eig.brier, 0.613462) && near(bn.eig.ece, 0.13829) && near(bn.eig.calibrationGap, 0.074749) && near(bn.eig.logLoss, 1.169799)
    && near(bn.bandit.accuracy, 0.566667) && near(bn.bandit.brier, 0.595502) && near(bn.random.accuracy, 0.525) && near(bn.fixed.accuracy, 0.525)
    // filter / debias 回收
    && near(bf.eig.accuracy, 0.625) && near(bf.eig.brier, 0.5171) && near(bf.eig.ece, 0.124228) && near(bf.eig.calibrationGap, 0.020548)
    && near(bf.bandit.accuracy, 0.625) && near(bf.bandit.brier, 0.491207) && near(bf.bandit.ece, 0.085924)
    && near(bd.eig.accuracy, 0.625) && near(bd.eig.brier, 0.526924) && near(bd.eig.ece, 0.090372) && near(bd.eig.calibrationGap, 0.003027) && near(bd.eig.logLoss, 0.955181)
    && near(bd.bandit.accuracy, 0.641667) && near(bd.bandit.brier, 0.44685) && near(bd.bandit.ece, 0.137029)
    && bf.eig.accuracy > bn.eig.accuracy && bf.eig.brier < bn.eig.brier && bd.eig.accuracy > bn.eig.accuracy && bd.eig.brier < bn.eig.brier && bd.eig.ece < bn.eig.ece
    // deltas 口径：正 = 前者更好
    && same(sim.deltas.eigVsRandomUnbiased, { accuracy: 0.1, brier: 0.08414, logLoss: 0.197728, meanFinalEntropy: 0.249645, ece: 0.014453 })
    && same(sim.deltas.eigVsFixedUnbiased, { accuracy: 0.133333, brier: 0.076368, logLoss: 0.078223, meanFinalEntropy: 0.073068, ece: -0.007462 })
    && same(sim.deltas.banditVsRandomUnbiased, { accuracy: 0.083333, brier: 0.138075, logLoss: 0.282219, meanFinalEntropy: 0.339157, ece: 0.044815 })
    && same(sim.deltas.banditVsFixedUnbiased, { accuracy: 0.116666, brier: 0.130303, logLoss: 0.162714, meanFinalEntropy: 0.16258, ece: 0.0229 })
    && near(sim.deltas.biasEffect.none.eig.accuracy, 0.158333) && near(sim.deltas.biasEffect.none.eig.brier, 0.196358) && near(sim.deltas.biasEffect.none.eig.ece, 0.058535)
    && near(sim.deltas.biasEffect.filter.eig.accuracy, 0.1) && near(sim.deltas.biasEffect.debias.eig.accuracy, 0.1)
    && same(sim.deltas.controlGain.eig.filter, { accuracy: 0.058333, brier: 0.096362, logLoss: 0.162963, meanFinalEntropy: 0.020536, ece: 0.014062 })
    && same(sim.deltas.controlGain.eig.debias, { accuracy: 0.058333, brier: 0.086538, logLoss: 0.214618, meanFinalEntropy: -0.002327, ece: 0.047918 })
    && near(sim.deltas.controlGain.bandit.debias.accuracy, 0.075) && near(sim.deltas.controlGain.bandit.debias.brier, 0.148652)
    && sim.warnings.length === 0 && isRoundtrip(sim);
  // 确定性 + 自定义子集 + 默认 assumedBias=biasStrength + 自定义偏差强度警告
  const sim2 = Q.simulateInquiryDialogue(simOpts);
  const detOk = same(sim, sim2);
  const sub = Q.simulateInquiryDialogue({ subjects: 20, steps: 3, seed: 7, strategies: ['eig', 'random'], biasControls: ['none', 'filter'] });
  const subOk = sub.available && same(Object.keys(sub.unbiased), ['eig', 'random']) && same(Object.keys(sub.biased), ['none', 'filter'])
    && same(Object.keys(sub.biased.filter), ['eig', 'random']) && sub.deltas.eigVsRandomUnbiased && sub.deltas.eigVsFixedUnbiased === undefined && sub.deltas.banditVsRandomUnbiased === undefined
    && same(Object.keys(sub.deltas.controlGain), ['eig', 'random']) && same(Object.keys(sub.deltas.controlGain.eig), ['filter']) && sub.unbiased.eig.n === 20 && sub.unbiased.eig.meanSteps === 3;
  const warnSim = Q.simulateInquiryDialogue({ subjects: 10, steps: 2, seed: 3, biasStrength: 0.6, assumedBias: 0.2, strategies: ['eig'], biasControls: ['none', 'debias'] });
  const warnOk = warnSim.available && warnSim.warnings.includes('assumed-bias-differs-from-true-strength') && near(warnSim.assumedBias, 0.2) && near(warnSim.biasStrength, 0.6)
    && warnSim.deltas.biasEffect.none.eig !== undefined && warnSim.deltas.controlGain.eig.debias !== undefined;
  // 退化
  const degOk = Q.simulateInquiryDialogue({ prior: [1] }).reason === 'invalid-prior' && Q.simulateInquiryDialogue({ strategies: ['magic'] }).reason === 'invalid-strategies'
    && Q.simulateInquiryDialogue({ strategies: [] }).reason === 'invalid-strategies' && Q.simulateInquiryDialogue({ biasControls: ['none', 'magic'] }).reason === 'invalid-bias-controls'
    && Q.simulateInquiryDialogue({ subjects: 5, steps: 2, strategies: ['fixed'], biasControls: ['none'] }).deltas.eigVsRandomUnbiased === undefined;
  const ok = simOk && detOk && subOk && warnOk && degOk;
  check('合成对话对照（120 受试者×5 步 seed=20261224）：无偏 eig acc 0.725/Brier 0.417104 vs bandit 0.708333/0.363169 vs random 0.625/0.501244 vs fixed 0.591667/0.493472（EIG/bandit 均更优）；有偏 none eig 0.566667/0.613462/ECE 0.13829（偏差损害 acc −0.158333、Brier −0.196358）；filter 0.625/0.5171、debias 0.625/0.526924（控制增益 acc +0.058333、Brier +0.096362/+0.086538、ECE +0.014062/+0.047918）；确定性/子集策略/assumedBias 警告/退化', ok,
    JSON.stringify({ simOk, detOk, subOk, warnOk, degOk, unbiased: { eig: m(u.eig), bandit: m(u.bandit), random: m(u.random), fixed: m(u.fixed) }, biasedNoneEig: m(bn.eig), biasedFilterEig: m(bf.eig), biasedDebiasEig: m(bd.eig) }));
} catch (err) {
  check('合成对话对照', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 7) 稳健性：多 seed×策略×偏差控制 episode→encode→replay 终态一致
// ---------------------------------------------------------------------------
try {
  let cases = 0;
  let mismatch = 0;
  let badShape = 0;
  let replayMismatch = 0;
  const strategies = ['eig', 'bandit', 'random', 'fixed'];
  for (const truth of ['calm', 'stress', 'joy', 'load']) {
    for (const strategy of strategies) {
      for (const ctrl of ['none', 'filter', 'debias']) {
        for (const seed of [1, 7, 13]) {
          const opt = { steps: 4, seed, biasStrength: ctrl === 'none' ? 0 : 0.5, biasControl: ctrl, assumedBias: 0.5 };
          const ep = Q.runInquiryEpisode(truth, strategy, opt);
          cases += 1;
          if (!ep.available) { badShape += 1; continue; }
          const sum = ep.finalPosterior.reduce((a, b) => a + b, 0);
          const allFinite = ep.finalPosterior.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0) && Number.isFinite(ep.finalEntropy) && Number.isFinite(ep.totalInfoGain) && ep.totalInfoGain >= 0;
          if (Math.abs(sum - 1) > 3e-6 || !allFinite || ep.transcript.length !== ep.stepsUsed || ep.askedIds.length !== ep.stepsUsed) badShape += 1;
          const enc = Q.encodeInquiryEvents(ep.transcript);
          if (!enc.available || enc.invalidCount !== 0 || enc.eventCount !== ep.stepsUsed * 2) { mismatch += 1; continue; }
          const rep = Q.replayInquirySession(ep, { biasControl: ctrl, assumedBias: 0.5 });
          if (!rep.available || rep.replayOk !== true || !same(rep.finalPosterior, ep.finalPosterior) || rep.truth !== truth || rep.mapCorrect !== ep.correct) replayMismatch += 1;
          const repEnc = Q.replayInquirySession(enc, { biasControl: ctrl, assumedBias: 0.5 });
          if (!repEnc.available || repEnc.replayOk !== true || !same(repEnc.finalPosterior, ep.finalPosterior)) replayMismatch += 1;
        }
      }
    }
  }
  // 额外性质：EIG∈[0,H(p)]；step 的 infoGain≥0 且不超过熵降（单次意外观测可使熵上升，infoGain 截断 0）
  let eigBoundOk = true;
  for (let seed = 1; seed <= 10; seed++) {
    const ep = Q.runInquiryEpisode('joy', 'random', { steps: 3, seed, biasStrength: 0.3 });
    for (const st of ep.transcript) {
      if (st.infoGain < -2e-6 || st.infoGain > Math.max(0, st.entropyBefore - st.entropyAfter) + 2e-6) eigBoundOk = false;
    }
    const e = Q.computeQuestionEig([0.1, 0.2, 0.3, 0.25, 0.15], 'q_leading_stress');
    if (!(e.eig >= 0 && e.eig <= e.entropyBefore + 2e-6)) eigBoundOk = false;
  }
  const ok = cases === 144 && mismatch === 0 && badShape === 0 && replayMismatch === 0 && eigBoundOk;
  check('稳健性：4 真值×4 策略×3 偏差控制×3 seed=144 段模拟全部可用、终态后验归一（误差<3e-6）/非负有限/总增益≥0，episode→encode(10 事件内 0 非法)→replay 终态逐值一致且 replayOk，直接对 transcript 复算同样一致；信息增益≥0 且 EIG≤先验熵', ok,
    JSON.stringify({ cases, mismatch, badShape, replayMismatch, eigBoundOk }));
} catch (err) {
  check('稳健性', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 8) CLI + 接线静态契约
// ---------------------------------------------------------------------------
try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-inquiry-'));
  const W = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'); return p; };
  const CLI = path.join(ROOT, 'scripts', 'inquiry_eval.mjs');
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const runJson = (args) => {
    const r = run(args);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
    return { ...r, parsed };
  };
  const fileEqual = (r, outPath) => { try { return fs.readFileSync(outPath, 'utf8') === r.stdout; } catch { return false; } };
  const FILE_EP = Q.runInquiryEpisode('stress', 'eig', { steps: 5, seed: 11 });
  const fPost = W('posterior.json', [0.2, 0.2, 0.2, 0.2, 0.2]);
  const fPostObj = W('posterior-obj.json', { posterior: { calm: 0.2, stress: 0.2, joy: 0.2, load: 0.2, suppressed: 0.2 } });
  const fPostNeg = W('posterior-neg.json', [-1, 0.5, 0.5, 0.5, 0.5]);
  const fTrans = W('transcript.json', FILE_EP.transcript);
  const fTransEnc = W('transcript-enc.json', Q.encodeInquiryEvents(FILE_EP.transcript));
  const fTamper = W('transcript-tamper.json', FILE_EP.transcript.map((s, i) => (i === 1 ? { ...s, posteriorAfter: [0.9, 0.025, 0.025, 0.025, 0.025] } : s)));
  const session = { prior: { calm: 0.2, stress: 0.2, joy: 0.2, load: 0.2, suppressed: 0.2 }, steps: [
    { taskId: 'stress', outcome: 'high', tStart: 0, tEnd: 12 }, { taskId: 'nback', outcome: 'low', tStart: 12, tEnd: 27 },
    { taskId: 'joy', outcome: 'mid', tStart: 27, tEnd: 39 }, { taskId: 'suppress', outcome: 'high', tStart: 39, tEnd: 51 },
  ] };
  const fSess = W('probe-session.json', session);
  const fProbeEmpty = W('probe-empty.json', { steps: [] });
  const fEmpty = W('empty.json', []);
  const fBad = W('bad.json', '{broken');
  const fStr = W('string.json', '"hi"');
  const fMixed = W('mixed.json', [1, 'x', null]);
  const fNoSrc = W('nosrc.json', { foo: 1 });
  const ALL10 = ['q_stress_direct', 'q_leading_stress', 'q_joy_direct', 'q_leading_calm', 'q_load_direct', 'q_suppress_direct', 'q_confirm_calm', 'q_confirm_tension', 'q_body_indirect', 'q_continue_indirect'];

  // --- 正向：simulate（与模块对照）---
  const simOut = path.join(tmp, 'o-sim.json');
  const cs = runJson(['simulate', '--subjects', '40', '--steps', '4', '--seed', '20261224', '--out', simOut]);
  const expSim = Q.simulateInquiryDialogue({ subjects: 40, steps: 4, seed: 20261224 });
  const simCliOk = cs.status === 0 && cs.parsed && cs.parsed.available && cs.parsed.schema === 'microx-inquiry-simulation' && cs.parsed.tool === 'scripts/inquiry_eval.mjs' && cs.parsed.appVersion === '1.0.0'
    && same(cs.parsed.unbiased, expSim.unbiased) && same(cs.parsed.biased, expSim.biased) && same(cs.parsed.deltas, expSim.deltas)
    && same(cs.parsed.options, { subjects: 40, steps: 4, seed: 20261224, biasStrength: 0.6 }) && cs.parsed.source.kind === 'synthetic' && fileEqual(cs, simOut)
    && /对话式探询模拟/.test(cs.stderr) && /不代表真实受试者应答行为/.test(cs.stderr);
  const cs2 = runJson(['simulate', '--subjects', '25', '--steps', '3', '--seed', '7', '--bias-strength', '0.5', '--assumed-bias', '0.5', '--strategies', 'eig,random', '--controls', 'none,filter', '--leading-threshold', '0.2', '--exploration', '0.2', '--ece-bins', '5']);
  const simCliOk2 = cs2.status === 0 && cs2.parsed && cs2.parsed.available && same(cs2.parsed.strategies, ['eig', 'random']) && same(cs2.parsed.biasControls, ['none', 'filter'])
    && cs2.parsed.eceBins === 5 && near(cs2.parsed.biasStrength, 0.5) && near(cs2.parsed.assumedBias, 0.5) && same(Object.keys(cs2.parsed.unbiased), ['eig', 'random'])
    && same(Object.keys(cs2.parsed.biased), ['none', 'filter']) && cs2.parsed.deltas.eigVsFixedUnbiased === undefined && same(Object.keys(cs2.parsed.deltas.controlGain.eig), ['filter'])
    && same(cs2.parsed.options, { subjects: 25, steps: 3, seed: 7, biasStrength: 0.5, assumedBias: 0.5, strategies: ['eig', 'random'], biasControls: ['none', 'filter'], leadingThreshold: 0.2, exploration: 0.2, eceBins: 5 });

  // --- 正向：questions ---
  const qOut = path.join(tmp, 'o-q.json');
  const cq = runJson(['questions', '--out', qOut]);
  const qOk = cq.status === 0 && cq.parsed && cq.parsed.available && cq.parsed.schema === 'microx-inquiry-question-bank' && cq.parsed.count === 10
    && same(cq.parsed.eigRanking, ['q_leading_calm', 'q_leading_stress', 'q_stress_direct', 'q_load_direct', 'q_joy_direct', 'q_suppress_direct', 'q_confirm_tension', 'q_confirm_calm', 'q_continue_indirect', 'q_body_indirect'])
    && near(cq.parsed.questions.find((x) => x.id === 'q_leading_calm').eigUniform, 0.506406) && cq.parsed.biasControl === 'none' && fileEqual(cq, qOut) && /探询问题库/.test(cq.stderr);
  const cq2 = runJson(['questions', '--bias-control', 'debias', '--assumed-bias', '0.6']);
  const qOk2 = cq2.status === 0 && cq2.parsed && cq2.parsed.available && cq2.parsed.eigRanking[0] === 'q_stress_direct' && cq2.parsed.eigRanking[8] === 'q_leading_calm' && cq2.parsed.eigRanking[9] === 'q_leading_stress'
    && near(cq2.parsed.questions.find((x) => x.id === 'q_leading_stress').eigUniform, 0.136405) && cq2.parsed.questions.find((x) => x.id === 'q_leading_stress').biasApplied === true
    && cq2.parsed.questions.find((x) => x.id === 'q_leading_stress').shift === 0.51 && cq2.parsed.assumedBias === 0.6;

  // --- 正向：ask ---
  const askOut = path.join(tmp, 'o-ask.json');
  const ca1 = runJson(['ask', '--out', askOut]);
  const askOk1 = ca1.status === 0 && ca1.parsed && ca1.parsed.available && ca1.parsed.schema === 'microx-inquiry-ask' && ca1.parsed.selection.questionId === 'q_leading_calm'
    && near(ca1.parsed.selection.eig, 0.506406) && near(ca1.parsed.selection.score, 0.506406) && ca1.parsed.update === undefined && ca1.parsed.options.strategy === 'eig' && fileEqual(ca1, askOut) && /探询选题/.test(ca1.stderr);
  const ca2 = runJson(['ask', fPost, '--answer', 'yes']);
  const askOk2 = ca2.status === 0 && ca2.parsed && ca2.parsed.available && ca2.parsed.source.kind === 'file' && ca2.parsed.selection.questionId === 'q_leading_calm'
    && ca2.parsed.update && same(ca2.parsed.update.posterior, [0.371542, 0.01581, 0.355731, 0.13834, 0.118577]) && near(ca2.parsed.update.infoGain, 0.406641) && near(ca2.parsed.update.predictedProbability, 0.506);
  const ca3 = runJson(['ask', '--question', 'q_stress_direct', '--answer', 'yes']);
  const askOk3 = ca3.status === 0 && ca3.parsed && ca3.parsed.available && ca3.parsed.selection === undefined && near(ca3.parsed.eig.eig, 0.329822) && near(ca3.parsed.eig.expectedPosteriorEntropy, 1.992106)
    && same(ca3.parsed.update.posterior, [0.030303, 0.484848, 0.060606, 0.242424, 0.181818]) && near(ca3.parsed.update.infoGain, 0.4748) && ca3.parsed.options.question === 'q_stress_direct' && /指定问题/.test(ca3.stderr);
  const ca4 = runJson(['ask', '--strategy', 'eig', '--bias-control', 'filter']);
  const askOk4 = ca4.status === 0 && ca4.parsed && ca4.parsed.available && ca4.parsed.selection.questionId === 'q_stress_direct' && same(ca4.parsed.selection.filtered, ['q_leading_stress', 'q_leading_calm']) && near(ca4.parsed.selection.eig, 0.329822);
  const ca5 = runJson(['ask', '--strategy', 'fixed', '--asked', 'q_stress_direct']);
  const askOk5 = ca5.status === 0 && ca5.parsed && ca5.parsed.available && ca5.parsed.selection.questionId === 'q_leading_stress' && ca5.parsed.selection.maxReached.includes('q_stress_direct') && ca5.parsed.selection.eligibleCount === 9;
  const ca6 = runJson(['ask', '--strategy', 'random', '--seed', '42']);
  const askOk6 = ca6.status === 0 && ca6.parsed && ca6.parsed.available && ca6.parsed.selection.questionId === 'q_confirm_calm' && ca6.parsed.selection.rngState === 1831565855;
  const ca7 = runJson(['ask', '--strategy', 'bandit']);
  const askOk7 = ca7.status === 0 && ca7.parsed && ca7.parsed.available && ca7.parsed.selection.questionId === 'q_leading_calm' && near(ca7.parsed.selection.score, 0.506406) && ca7.parsed.selection.ranking[0].banditMean !== undefined;
  const ca8 = runJson(['ask', fPostObj, '--question', 'q_leading_stress', '--bias-control', 'debias', '--assumed-bias', '0.6', '--answer', 'yes']);
  const askOk8 = ca8.status === 0 && ca8.parsed && ca8.parsed.available && near(ca8.parsed.eig.eig, 0.136405) && ca8.parsed.eig.biasApplied === true && near(ca8.parsed.eig.shift, 0.51)
    && same(ca8.parsed.update.posterior, [0.149301, 0.294616, 0.149301, 0.199354, 0.207427]) && near(ca8.parsed.update.infoGain, 0.048681);

  // --- 正向：replay / bridge ---
  const repOut = path.join(tmp, 'o-rep.json');
  const cr1 = runJson(['replay', fTrans, '--out', repOut]);
  const repCliOk = cr1.status === 0 && cr1.parsed && cr1.parsed.available && cr1.parsed.schema === 'microx-inquiry-replay' && cr1.parsed.replayOk === true && cr1.parsed.mismatches.length === 0
    && same(cr1.parsed.finalPosterior, FILE_EP.finalPosterior) && cr1.parsed.finalMap === 'suppressed' && cr1.parsed.stepCount === 5 && near(cr1.parsed.meanSelectedEig, 0.275072) && near(cr1.parsed.totalInfoGain, 1.007762)
    && same(cr1.parsed.steps.map((s) => s.questionId), ['q_leading_calm', 'q_load_direct', 'q_suppress_direct', 'q_leading_stress', 'q_stress_direct']) && fileEqual(cr1, repOut)
    && /复算一致=是/.test(cr1.stderr) && /不代表真实受试者应答行为/.test(cr1.stderr);
  const cr2 = runJson(['replay', fTransEnc]);
  const repCliOk2 = cr2.status === 0 && cr2.parsed && cr2.parsed.available && cr2.parsed.replayOk === true && same(cr2.parsed.finalPosterior, FILE_EP.finalPosterior) && cr2.parsed.stepCount === 5 && cr2.parsed.invalidCount === 0;
  const cr3 = runJson(['replay', fTamper]);
  const repCliOk3 = cr3.status === 0 && cr3.parsed && cr3.parsed.available && cr3.parsed.replayOk === false && cr3.parsed.mismatches.length === 5 && cr3.parsed.mismatches[0].field === 'posteriorAfter.calm'
    && /复算一致=否/.test(cr3.stderr) && /replay-mismatch/.test(cr3.stderr);
  const brOut = path.join(tmp, 'o-bridge.json');
  const cb1 = runJson(['bridge', fSess, '--out', brOut]);
  const bridgeCliOk = cb1.status === 0 && cb1.parsed && cb1.parsed.available && cb1.parsed.schema === 'microx-inquiry-bridge-report' && cb1.parsed.bridge.available && cb1.parsed.replay.available
    && cb1.parsed.replay.replayOk === true && cb1.parsed.replay.finalMap === 'stress' && same(cb1.parsed.replay.finalPosterior, [0.02058, 0.565172, 0.039578, 0.042216, 0.332454])
    && cb1.parsed.bridge.stepCount === 4 && cb1.parsed.bridge.questions.length === 4 && fileEqual(cb1, brOut) && /Guided Probe 桥接复算/.test(cb1.stderr);

  // --- 退化（exit 0 + available:false + stderr 不可用）---
  const d1 = runJson(['ask', '--asked', ALL10.join(',')]);
  const d2 = runJson(['ask', fPostNeg]);
  const d3 = runJson(['replay', fEmpty]);
  const d4 = runJson(['replay', fMixed]);
  const d5 = runJson(['bridge', fProbeEmpty]);
  const degenOk = d1.status === 0 && d1.parsed && d1.parsed.available === false && d1.parsed.reason === 'no-eligible-questions' && /不可用/.test(d1.stderr)
    && d2.status === 0 && d2.parsed && d2.parsed.available === false && d2.parsed.reason === 'invalid-posterior' && /不可用/.test(d2.stderr)
    && d3.status === 0 && d3.parsed && d3.parsed.available === false && d3.parsed.reason === 'empty-input' && /不可用/.test(d3.stderr)
    && d4.status === 0 && d4.parsed && d4.parsed.available === false && d4.parsed.reason === 'no-valid-events' && /不可用/.test(d4.stderr)
    && d5.status === 0 && d5.parsed && d5.parsed.available === false && d5.parsed.reason === 'bridge-empty-input' && /不可用/.test(d5.stderr);

  // --- 非法输入（exit 2 / stdout 严格为空 / stderr 含用法）---
  const invalidCases = [
    ['无参数', []], ['未知子命令', ['bogus']], ['未知参数', ['questions', '--nope']], ['重复指定 --strategy', ['ask', '--strategy', 'eig', '--strategy', 'fixed']],
    ['缺失参数值 --strategy', ['ask', '--strategy']], ['空参数值 --states', ['ask', '--states', '']], ['simulate 不支持 --strategy', ['simulate', '--strategy', 'eig']],
    ['非法 strategy', ['ask', '--strategy', 'magic']], ['非法 bias-control', ['ask', '--bias-control', 'magic']], ['非法 answer', ['ask', '--answer', 'maybe']],
    ['未知指定问题', ['ask', '--question', 'nope']], ['--states 1 个', ['ask', '--states', 'onlyone']], ['--asked 空', ['ask', '--asked', '']],
    ['--subjects 0', ['simulate', '--subjects', '0']], ['--subjects 5001', ['simulate', '--subjects', '5001']], ['--subjects abc', ['simulate', '--subjects', 'abc']],
    ['--steps 0', ['simulate', '--steps', '0']], ['--steps 31', ['simulate', '--steps', '31']], ['--steps abc', ['simulate', '--steps', 'abc']],
    ['--seed 超范围', ['simulate', '--seed', '99999999999']], ['--bias-strength 1', ['simulate', '--bias-strength', '1']], ['--bias-strength -0.1', ['simulate', '--bias-strength', '-0.1']],
    ['--assumed-bias 1.2', ['simulate', '--assumed-bias', '1.2']], ['--ece-bins 1', ['simulate', '--ece-bins', '1']], ['--ece-bins 51', ['simulate', '--ece-bins', '51']],
    ['--strategies magic', ['simulate', '--strategies', 'eig,magic']], ['--strategies 重复', ['simulate', '--strategies', 'eig,eig']], ['--strategies 空段', ['simulate', '--strategies', 'eig,,fixed']],
    ['--controls magic', ['simulate', '--controls', 'none,magic']], ['--controls 重复', ['simulate', '--controls', 'none,none']], ['--leading-threshold 1.2', ['simulate', '--leading-threshold', '1.2']],
    ['--exploration 11', ['simulate', '--exploration', '11']], ['simulate 多余位置参数', ['simulate', 'x']], ['questions 多余位置参数', ['questions', 'x']],
    ['ask 2 个位置参数', ['ask', fPost, fPost]], ['ask 同时给文件和 --prior', ['ask', fPost, '--prior', '0.2,0.2,0.2,0.2,0.2']],
    ['ask --prior 数量不符', ['ask', '--prior', '0.5,0.5']], ['ask --prior 非数', ['ask', '--prior', 'a,b,c,d,e']], ['ask --prior 负数', ['ask', '--prior', '-0.2,0.3,0.3,0.3,0.3']],
    ['ask --prior 全零', ['ask', '--prior', '0,0,0,0,0']], ['ask 文件不存在', ['ask', path.join(tmp, 'missing.json')]], ['ask JSON 语法错误', ['ask', fBad]],
    ['ask 根类型错误', ['ask', fStr]], ['ask 数组长度不符', ['ask', fMixed]], ['replay 无位置参数', ['replay']], ['replay 2 个位置参数', ['replay', fTrans, fTrans]],
    ['replay 文件不存在', ['replay', path.join(tmp, 'missing.json')]], ['replay JSON 语法错误', ['replay', fBad]], ['replay 根类型错误', ['replay', fStr]],
    ['replay 缺事件字段', ['replay', fNoSrc]], ['replay --prior 数量不符', ['replay', fTrans, '--prior', '1,1']], ['replay --prior 负数', ['replay', fTrans, '--prior', '-1,1,1,1,1']],
    ['replay --prior 全零', ['replay', fTrans, '--prior', '0,0,0,0,0']], ['replay 不支持 --ece-bins', ['replay', fTrans, '--ece-bins', '5']],
    ['bridge 无位置参数', ['bridge']], ['bridge 2 个位置参数', ['bridge', fSess, fSess]], ['bridge 文件不存在', ['bridge', path.join(tmp, 'missing.json')]],
    ['bridge JSON 语法错误', ['bridge', fBad]], ['bridge 根类型错误', ['bridge', fStr]], ['bridge 对象无步骤', ['bridge', W('probe-nosrc.json', { foo: 1 })]],
    ['bridge --prior 数量不符', ['bridge', fSess, '--prior', '1,1']], ['bridge --prior 负数', ['bridge', fSess, '--prior', '-1,1,1,1,1']],
    ['写失败 simulate', ['simulate', '--subjects', '5', '--out', tmp]], ['写失败 ask', ['ask', '--out', tmp]], ['写失败 replay', ['replay', fTrans, '--out', tmp]],
  ];
  const failedInvalid = [];
  for (const [label, args] of invalidCases) {
    const r = run(args);
    if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr))) failedInvalid.push({ label, status: r.status, stdoutLen: r.stdout.length, stderr: r.stderr.slice(0, 100) });
  }
  const invalidOk = failedInvalid.length === 0;
  const h1 = run(['--help']); const h2 = run(['-h']); const h3 = run(['replay', '--help']);
  const helpOk = h1.status === 0 && /用法：node scripts\/inquiry_eval\.mjs/.test(h1.stdout) && h1.stderr === '' && h2.status === 0 && h2.stdout === h1.stdout && h3.status === 0 && h3.stdout === h1.stdout;

  // --- 接线静态契约 ---
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const symbols = ['INQUIRY_DEFAULTS', 'INQUIRY_QUESTIONS', 'getInquiryLikelihood', 'computeQuestionEig', 'updateInquiryPosterior', 'recordBanditReward', 'selectInquiryQuestion', 'encodeInquiryEvents', 'replayInquirySession', 'runInquiryEpisode', 'simulateInquiryDialogue', 'buildGuidedProbeBridge', 'encodeGuidedProbeSession'];
  const idx = read('assets/js/index.js');
  const core = await import('../assets/js/index.js');
  const coreOk = idx.includes("from './inquiry.js'") && symbols.every((s) => idx.includes(s) && core[s] === Q[s]) && Object.keys(core).length >= 268 && Object.isFrozen(Q.INQUIRY_DEFAULTS);
  const sw = read('sw.js');
  const swOk = sw.includes("'./assets/js/inquiry.js'") && sw.indexOf("'./assets/js/inquiry.js'") < sw.indexOf("'./assets/js/calibration-drift.js'");
  const pkg = JSON.parse(read('package.json'));
  const runAllTxt = read('tests/run-all.mjs');
  const ciTxt = read('.github/workflows/ci.yml');
  const ciCovTxt = read('tests/ci_coverage.mjs');
  const coreApiTxt = read('tests/core_api.mjs');
  const apiDoc = read('docs/API.md');
  const wiringOk = pkg.scripts['inquiry:eval'] === 'node scripts/inquiry_eval.mjs'
    && runAllTxt.includes("await runNode('inquiry_tools.mjs')") && runAllTxt.includes("summary.push(['inquiry_tools.mjs'")
    && ciTxt.includes('node tests/inquiry_tools.mjs') && ciTxt.includes('Conversational active inquiry strategy tools (Node only)')
    && ciCovTxt.includes("'inquiry:eval': 'node scripts/inquiry_eval.mjs'") && ciCovTxt.includes('inquiry_tools.mjs')
    && coreApiTxt.includes("'INQUIRY_DEFAULTS'") && coreApiTxt.includes("'encodeGuidedProbeSession'")
    && apiDoc.includes('`assets/js/inquiry.js`') && apiDoc.includes('对话式主动探询策略引擎') && apiDoc.includes('INQUIRY_DEFAULTS') && apiDoc.includes('ACC-02')
    && symbols.every((s) => apiDoc.includes(s));
  const moduleSrc = read('assets/js/inquiry.js');
  const pureOk = !/document\.|window\.|localStorage|indexedDB/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));

  const ok = simCliOk && simCliOk2 && qOk && qOk2 && askOk1 && askOk2 && askOk3 && askOk4 && askOk5 && askOk6 && askOk7 && askOk8
    && repCliOk && repCliOk2 && repCliOk3 && bridgeCliOk && degenOk && invalidOk && helpOk && coreOk && swOk && wiringOk && pureOk;
  check(`CLI 五子命令（simulate/questions/ask/replay/bridge 正向 + --out 逐字节一致 + 退化 5 类 + ${invalidCases.length} 类非法 exit 2 且 stdout 为空 + --help/-h）+ 接线静态契约（index.js 13 符号/≥268 导出、sw.js 预缓存、package.json inquiry:eval、run-all、ci.yml、ci_coverage、core_api、docs/API 模块行与 CLI 节、无 DOM 依赖）`, ok,
    JSON.stringify({ simCliOk, simCliOk2, qOk, qOk2, askOk1, askOk2, askOk3, askOk4, askOk5, askOk6, askOk7, askOk8, repCliOk, repCliOk2, repCliOk3, bridgeCliOk, degenOk, helpOk, invalidOk, invalidCount: invalidCases.length, failedInvalid: failedInvalid.slice(0, 8), coreOk, swOk, wiringOk, pureOk }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
} catch (err) {
  check('CLI 五子命令 + 接线静态契约', false, String(err.stack || err));
}

console.log('\n===== 对话式主动探询策略引擎离线工具回归（候选批次 97 / 第九十七批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
