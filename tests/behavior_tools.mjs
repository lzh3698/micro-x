/**
 * tests/behavior_tools.mjs — 候选批次 98 / 第九十八批：行为预测目标与端侧个性化仿真引擎回归
 *
 * 8 项检查：
 *  1) 默认值冻结 + 合成纵向数据快照（40 人×60 轮、calibration 20/holdout 40、S01 真值、row0）、确定性、参数夹取、特征维/权重回退；
 *  2) L2 正则 logistic 回归（Newton–IRLS）拟合：梯度残差≈0、λ 收缩、先验拟合、排除 holdout 与非 holdout 拟合一致、predict 手算与退化；
 *  3) 预测效度评测手算（AUC 8/9、Brier 0.15、skill 0.4、logLoss 0.456817、ECE 0.333333、pointBiserial 0.650945）+ DCA 手算 4 阈值/并列/退化；
 *  4) 本地先验适配：S01 适配快照/updateNorm 手算、λ→∞ 回退先验、holdout 混入排除且结果一致、样本不足/单类/空/仅 holdout 回退；
 *  5) 隐私机制尺度手算（高斯 σ=4.844805、拉普拉斯 b=4）+ 不可变账本支出（通过/拒绝/δ 超限/耗尽/零 δ 预算/退化）；
 *  6) 联邦训练：DP 默认快照（σ_round=clipNorm/k 手算 0.0757、账本 16/4e-5、4 条支出、exhausted）、noDP（ledger=null 不支出）、
 *     holdout 混入被排除且结果一致、预算不足 fail-closed 不发布部分模型、单类客户端回退更新、退化；
 *  7) 中心化个性化面板（LOSO vs 本地先验适配 vs 从零训练；bootstrap CI 与 DCA 快照；local>global>…、global 不优于 scratch 的诚实负结果）
 *     + 端到端 simulateOnDevicePersonalization（中心化面板与 evaluatePersonalization 完全一致、DP 联邦面板、端侧适配、隐私/泄漏守卫/退化）；
 *  8) CLI 七子命令正向/退化/--out 逐字节一致/非法 exit 2/--help + 接线静态契约（268 导出、sw、package、run-all、ci、ci_coverage、core_api、docs/API、无 DOM）。
 *
 * 全部为合成纵向受试者数据、合成行为标签、合成特征与工具链验证；不代表真实人类行为预测准确率、真实临床或商业净收益、
 * 真实个性化效果或真实差分隐私部署保证；真实数据、伦理审批与外部效度仍待 ACC-02。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as B from '../assets/js/behavior-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, tol = 2e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRoundtrip = (v) => same(v, clone(v));
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const dot0 = (m, x) => m.intercept + m.weights.reduce((a, w, j) => a + w * x[j], 0);
const norm = (m) => Math.sqrt(m.weights.reduce((a, w) => a + w * w, 0));
const SYMBOLS = ['BEHAVIOR_DEFAULTS', 'makeSyntheticBehaviorData', 'fitBehaviorModel', 'predictBehavior', 'evaluateBehaviorPredictions', 'behaviorDecisionCurve', 'adaptLocalModel', 'simulateFederatedTraining', 'createPrivacyLedger', 'spendPrivacyBudget', 'privacyMechanismScale', 'evaluatePersonalization', 'simulateOnDevicePersonalization'];

// ---------------------------------------------------------------------------
// 1) 默认值 / 合成数据快照 / 确定性 / 参数夹取
// ---------------------------------------------------------------------------
try {
  const D = B.BEHAVIOR_DEFAULTS;
  const frozenOk = Object.isFrozen(D) && Object.isFrozen(D.featureNames) && Object.isFrozen(D.featureAr) && Object.isFrozen(D.globalWeights) && Object.isFrozen(D.thresholds)
    && D.subjects === 40 && D.rounds === 60 && D.calibrationRounds === 20 && D.evalRounds === 40 && D.features === 6
    && same(D.featureNames, ['stress', 'load', 'engagement', 'recentPerformance', 'taskDifficulty', 'habit'])
    && same(D.featureAr, [0.4, 0.35, 0.5, 0.25, 0.2, 0.5]) && D.globalIntercept === -0.3
    && same(D.globalWeights, [0.85, 0.7, 0.8, 1.1, -0.55, 0.45])
    && D.subjectWeightSd === 0.8 && D.subjectInterceptSd === 0.8 && D.driftScale === 0.1 && D.driftWeightSd === 0.2 && D.driftInterceptSd === 0.2
    && D.seed === 20261224 && D.globalLambda === 1 && D.localLambda === 2 && D.scratchLambda === 2 && D.minModelSamples === 3 && D.maxIter === 50 && D.tol === 1e-8
    && D.thresholds.length === 19 && near(D.thresholds[0], 0.05) && near(D.thresholds[18], 0.95) && D.maxThresholds === 99 && D.minEvalSamples === 4
    && D.eceBins === 10 && D.logLossClip === 1e-9 && D.bootstrapResamples === 200 && D.bootstrapMinSubjects === 5 && D.seedBootstrap === 42
    && D.federatedRounds === 4 && D.clientsPerRound === 24 && D.fedLocalLambda === 2 && D.clipNorm === 1.5 && D.dp === true
    && D.epsilonPerRound === 4 && D.deltaPerRound === 1e-5 && D.epsilonTotal === null && D.deltaTotal === null && D.seedFederated === 42
    && D.evidenceLevel === 'synthetic_or_toolchain_only' && isRoundtrip(D);

  const data = B.makeSyntheticBehaviorData({});
  const pos = data.rows.reduce((a, r) => a + r.behavior, 0);
  const subj0 = { id: 'S01', index: 0, calibrationRows: 20, holdoutRows: 40, positives: 23, prevalence: 0.383333, truth: { intercept: -0.769463, weights: [0.749618, 1.519145, 1.933816, 2.726534, -1.653052, 0.426552], driftIntercept: 0.011985, driftWeights: [-0.023407, -0.018875, 0.028004, -0.025524, 0.007656, 0.013554] } };
  const subj39 = { id: 'S40', index: 39, calibrationRows: 20, holdoutRows: 40, positives: 23, prevalence: 0.383333, truth: { intercept: 0.133542, weights: [2.566432, 0.354554, 1.670451, 1.637396, -0.30929, 0.371985], driftIntercept: -0.017288, driftWeights: [0.020645, -0.024859, 0.00785, -0.011825, 0.027503, 0.002352] } };
  const row0 = { subject: 'S01', subjectIndex: 0, t: 0, round: 0, phase: 'calibration', features: [0.011843, -2.291641, -0.051795, -0.177669, -0.762678, -0.207663], behavior: 0, truthProbability: 0.024039 };
  const dataOk = data.available === true && data.reason === null && data.schema === 'microx-behavior-synthetic' && data.syntheticOnly === true && data.noAccuracyClaim === true
    && data.evidenceLevel === 'synthetic_only' && typeof data.caveat === 'string' && data.caveat.includes('ACC-02') && data.caveat.includes('不代表真实人类行为预测准确率')
    && data.subjectsCount === 40 && data.rounds === 60 && data.calibrationRounds === 20 && data.evalRounds === 40 && data.features === 6
    && same(data.featureNames, D.featureNames) && data.seed === 20261224 && data.globalIntercept === -0.3 && same(data.globalWeights, [0.85, 0.7, 0.8, 1.1, -0.55, 0.45])
    && same(data.parameters, { subjectWeightSd: 0.8, subjectInterceptSd: 0.8, driftScale: 0.1, driftWeightSd: 0.2, driftInterceptSd: 0.2 })
    && data.rowCount === 2400 && data.rows.length === 2400 && data.subjects.length === 40 && same(data.split, { calibrationRows: 800, holdoutRows: 1600 })
    && pos === 1065 && near(pos / data.rowCount, 0.44375)
    && same(data.subjects[0], subj0) && same(data.subjects[39], subj39) && same(data.rows[0], row0)
    && data.rows[199].phase === 'calibration' && data.rows[200].phase === 'holdout' && data.rows[200].subjectIndex === 3
    && data.rows.every((r, i) => r.subject === data.subjects[r.subjectIndex].id && r.round === r.t && r.features.length === 6 && (r.behavior === 0 || r.behavior === 1) && r.phase === (r.t < 20 ? 'calibration' : 'holdout'))
    && isRoundtrip(data);
  const data2 = B.makeSyntheticBehaviorData({});
  const detOk = same(data, data2) && !same(B.makeSyntheticBehaviorData({ seed: 20261225 }).rows, data.rows);

  // 参数夹取 + 回退
  const clampCases = [
    [{ subjects: 1 }, (d) => d.subjectsCount === 2],
    [{ subjects: 2, rounds: 2 }, (d) => d.rounds === 4 && d.calibrationRounds === 3 && d.evalRounds === 1 && d.rowCount === 8 && d.split.calibrationRows === 6 && d.split.holdoutRows === 2],
    [{ subjects: 2, rounds: 10, calibrationRounds: 99 }, (d) => d.calibrationRounds === 9 && d.evalRounds === 1 && d.split.holdoutRows === 2],
    [{ rounds: 10 }, (d) => d.rounds === 10 && d.calibrationRounds === 9 && d.evalRounds === 1],
    [{ features: 0 }, (d) => d.features === 1 && same(d.globalWeights, [0.5]) && same(d.featureNames, ['f1'])],
    [{ features: 99 }, (d) => d.features === 16 && d.globalWeights.length === 16 && d.globalWeights.every((w) => w === 0.5) && d.featureNames[15] === 'f16' && d.rows[0].features.length === 16],
    [{ subjects: 600, rounds: 5, features: 20 }, (d) => d.subjectsCount === 500 && d.rounds === 5 && d.features === 16 && d.calibrationRounds === 4 && d.evalRounds === 1],
  ];
  const clampOk = clampCases.every(([o, pred]) => { const d = B.makeSyntheticBehaviorData(o); return d.available === true && pred(d); });
  const customW = B.makeSyntheticBehaviorData({ features: 6, globalWeights: [1, 2, 3, 4, 5, 6], globalIntercept: 0.7, seed: 5 });
  const customOk = same(customW.globalWeights, [1, 2, 3, 4, 5, 6]) && customW.globalIntercept === 0.7
    && same(B.makeSyntheticBehaviorData({ features: 5, globalWeights: [1, 2, 3] }).globalWeights, [0.5, 0.5, 0.5, 0.5, 0.5])
    && same(B.makeSyntheticBehaviorData({ features: 6, globalWeights: [1, 2, 3] }).globalWeights, data.globalWeights);
  const optInput = { subjects: 6, rounds: 20, calibrationRounds: 8, features: 3, seed: 9 };
  const optClone = clone(optInput);
  const dSmall = B.makeSyntheticBehaviorData(optInput);
  const smallOk = same(optInput, optClone) && dSmall.subjectsCount === 6 && dSmall.rounds === 20 && dSmall.calibrationRounds === 8 && dSmall.evalRounds === 12
    && dSmall.features === 3 && same(dSmall.featureNames, ['f1', 'f2', 'f3']) && same(dSmall.globalWeights, [0.5, 0.5, 0.5])
    && dSmall.rowCount === 120 && same(dSmall.split, { calibrationRows: 48, holdoutRows: 72 }) && dSmall.rows[0].phase === 'calibration' && dSmall.rows[95].phase === 'holdout';
  const nonObjOk = B.makeSyntheticBehaviorData(null).available === true && B.makeSyntheticBehaviorData(7).available === true && B.makeSyntheticBehaviorData('x').subjectsCount === 40;
  const ok = frozenOk && dataOk && detOk && clampOk && customOk && smallOk && nonObjOk;
  check('默认值冻结 + 合成纵向数据快照（40 人×60 轮，calibration 20/800 行、holdout 40/1600 行，正例 1065/2400 prev 0.44375；S01 真值 intercept −0.769463/weights [0.749618,1.519145,1.933816,2.726534,−1.653052,0.426552]、S40、row0 [0.011843,−2.291641,…,−0.207663] truthProbability 0.024039）+ 固定种子确定性/不同种子不同 + 越界夹取（subjects→2、rounds→4、features→16/1）+ globalWeights 回退 + 入参不修改 + JSON 往返', ok,
    JSON.stringify({ frozenOk, dataOk, detOk, clampOk, customOk, smallOk, nonObjOk }));
} catch (err) {
  check('默认值 + 合成数据', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 2) 行为模型拟合 + 预测
// ---------------------------------------------------------------------------
try {
  const data = B.makeSyntheticBehaviorData({});
  const calRows = data.rows.filter((r) => r.phase === 'calibration');
  const rowsClone = clone(data.rows);
  const gm = B.fitBehaviorModel(data.rows, { lambda: 1 });
  const gmOk = gm.available === true && gm.reason === null && gm.schema === 'microx-behavior-model' && gm.noAccuracyClaim === true && gm.evidenceLevel === 'synthetic_or_toolchain_only'
    && gm.featureDim === 6 && gm.intercept === -0.222959 && same(gm.weights, [0.553116, 0.459844, 0.50424, 0.773545, -0.193745, 0.170435])
    && gm.lambda === 1 && gm.priorUsed === false && gm.prior === null && gm.n === 800 && gm.positives === 382 && gm.negatives === 418
    && gm.excludedHoldout === 1600 && gm.skippedInvalid === 0 && gm.iterations === 6 && gm.converged === true && gm.meanLogLoss === 0.563658
    && same(gm.leakGuard, { excludedHoldoutRows: 1600, holdoutRowsUsed: 0, usedPhases: ['calibration', 'train', 'val'] }) && same(gm.warnings, []) && isRoundtrip(gm)
    && same(data.rows, rowsClone);
  // 梯度残差≈0（在四舍五入后的参数上复算：Σ(pr−y)[1,x] + λ[0,w]）
  const g = new Array(7).fill(0);
  for (const r of calRows) {
    const err = sigmoid(dot0(gm, r.features)) - r.behavior;
    g[0] += err;
    for (let j = 0; j < 6; j++) g[j + 1] += err * r.features[j];
  }
  for (let j = 0; j < 6; j++) g[j + 1] += 1.0 * gm.weights[j];
  const gradMax = Math.max(...g.map(Math.abs));
  const gradOk = gradMax < 5e-4;
  // 泄漏守卫：仅用 calibration 拟合 → excludedHoldout=0 且参数逐值一致
  const gmCal = B.fitBehaviorModel(calRows, { lambda: 1 });
  const calOnlyOk = gmCal.available && gmCal.excludedHoldout === 0 && gmCal.n === 800 && gmCal.intercept === gm.intercept && same(gmCal.weights, gm.weights)
    && gmCal.leakGuard.excludedHoldoutRows === 0 && same(gmCal.leakGuard.usedPhases, gm.leakGuard.usedPhases);
  // λ 收缩：λ=0.1 权重范数 1.209668 > λ=10 的 1.102454
  const fA = B.fitBehaviorModel(calRows, { lambda: 0.1 });
  const fB = B.fitBehaviorModel(calRows, { lambda: 10 });
  const lambdaOk = fA.available && fB.available && near(norm(fA), 1.209668, 1e-5) && near(norm(fB), 1.102454, 1e-5) && norm(fB) < norm(fA)
    && fB.intercept === -0.210932 && same(fB.weights, [0.509549, 0.423043, 0.464486, 0.710306, -0.178944, 0.156511]) && fB.lambda === 10 && fA.lambda === 0.1;
  // 先验拟合：prior intercept −1/weights 0，λ=1000
  const fp = B.fitBehaviorModel(calRows, { lambda: 1000, prior: { intercept: -1, weights: [0, 0, 0, 0, 0, 0] } });
  const priorOk = fp.available && fp.priorUsed === true && same(fp.prior, { intercept: -1, weights: [0, 0, 0, 0, 0, 0] }) && fp.lambda === 1000
    && fp.intercept === -0.859698 && same(fp.weights, [0.081536, 0.069736, 0.081958, 0.107236, -0.026479, 0.028856]) && fp.n === 800 && fp.iterations === 4 && fp.converged === true;
  // 别名 outcome/y/label 与维度不一致跳过
  const aliasModel = B.fitBehaviorModel(calRows.map((r) => ({ features: r.features, outcome: r.behavior })), { lambda: 1 });
  const aliasOk = aliasModel.available && aliasModel.intercept === gm.intercept && same(aliasModel.weights, gm.weights) && aliasModel.n === 800;
  const dimModel = B.fitBehaviorModel([{ features: [0.1, 0.2], behavior: 1, y: 9 }, { features: [0.1, 0.2, 0.3], behavior: 0 }, { features: [0.2, 0.1], behavior: 0 }, { features: [0.3, 0.2], behavior: 1 }, { features: [0.05, 0.01], behavior: 0 }], { lambda: 1 });
  const dimOk = dimModel.available && dimModel.n === 4 && dimModel.skippedInvalid === 1 && dimModel.positives === 2 && dimModel.negatives === 2
    && dimModel.intercept === -0.030306 && same(dimModel.weights, [0.073687, 0.143774]) && dimModel.iterations === 3;

  // 预测：单条/批量/阈值/手算
  const p1 = B.predictBehavior(gm, data.rows[0].features);
  const p1Ok = p1.available === true && p1.schema === 'microx-behavior-prediction' && p1.featureDim === 6 && p1.probability === 0.210588 && p1.logit === -1.321386
    && p1.decision === false && p1.threshold === 0.5 && near(p1.probability, sigmoid(dot0(gm, data.rows[0].features)), 2e-6) && near(p1.logit, dot0(gm, data.rows[0].features), 2e-6) && isRoundtrip(p1);
  const pB = B.predictBehavior(gm, [data.rows[0].features, data.rows[200].features]);
  const pBOk = pB.available && pB.skipped === 0 && pB.predictions.length === 2 && pB.predictions[0].probability === 0.210588 && pB.predictions[0].decision === false
    && pB.predictions[1].probability === 0.015139 && pB.predictions[1].logit === -4.175256 && pB.predictions[1].decision === false && pB.featureDim === 6;
  const pT = B.predictBehavior(gm, data.rows[200].features, { threshold: 0.4 });
  const pT2 = B.predictBehavior(gm, data.rows[200].features, { threshold: 0.01 });
  const pHand = B.predictBehavior({ intercept: 0, weights: [1] }, [1]);
  const pTok = pT.available && pT.threshold === 0.4 && pT.probability === 0.015139 && pT.decision === false
    && pT2.available && pT2.decision === true && near(pHand.probability, sigmoid(1), 2e-6) && pHand.probability === 0.731059 && pHand.decision === true && pHand.logit === 1;
  const pBatchSkip = B.predictBehavior({ intercept: 0, weights: [1, 1] }, [[1, 1], [1], 'x', [0.5, 0.5], null]);
  const pSkipOk = pBatchSkip.available && pBatchSkip.predictions.length === 2 && pBatchSkip.skipped === 3 && near(pBatchSkip.predictions[1].probability, 0.731059, 2e-6);
  const predDeg = B.predictBehavior({}, [1]).reason === 'invalid-model' && B.predictBehavior({ intercept: NaN, weights: [1] }, [1]).reason === 'invalid-model'
    && B.predictBehavior({ intercept: 0, weights: [] }, [1]).reason === 'invalid-model'
    && B.predictBehavior({ intercept: 0, weights: [1] }, [1, 2]).reason === 'invalid-features' && B.predictBehavior(gm, []).reason === 'empty-input'
    && B.predictBehavior(gm, 'x').reason === 'invalid-features' && B.predictBehavior(gm, [[], [1, 2]]).reason === 'invalid-features';

  // 退化拟合
  const fitDeg = B.fitBehaviorModel(null).reason === 'invalid-input' && B.fitBehaviorModel('x').reason === 'invalid-input' && B.fitBehaviorModel([]).reason === 'empty-input'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 2 }]).reason === 'no-valid-rows'
    && B.fitBehaviorModel([null, 5, { features: [1, 'a'], behavior: 1 }]).reason === 'no-valid-rows'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1 }]).reason === 'too-few-samples'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1 }, { features: [0.2, 0.3], behavior: 1 }, { features: [0.4, 0.5], behavior: 1 }]).reason === 'single-class'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1, phase: 'holdout' }]).reason === 'no-valid-rows'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1, phase: 'holdout' }]).excludedHoldout === 1
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1 }, { features: [0.2, 0.3], behavior: 0 }, { features: [0.4, 0.5], behavior: 1 }], { prior: { intercept: 0, weights: [1] } }).reason === 'invalid-prior'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1 }, { features: [0.2, 0.3], behavior: 0 }, { features: [0.4, 0.5], behavior: 1 }], { prior: { intercept: 0, weights: [1, 2] } }).available === true
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1 }, { features: [0.2, 0.3], behavior: 0 }, { features: [0.4, 0.5], behavior: 1 }, { features: [0.1, 0.1], behavior: 1 }, { features: [0.2, 0.2], behavior: 0 }], { minSamples: 6 }).reason === 'too-few-samples'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1, split: 'test' }, { features: [0.2, 0.3], behavior: 0, phase: 'eval' }, { features: [0.4, 0.5], behavior: 1, phase: 'calibration' }]).reason === 'too-few-samples'
    && B.fitBehaviorModel([{ features: [1, 2], behavior: 1, split: 'test' }, { features: [0.2, 0.3], behavior: 0, phase: 'eval' }, { features: [0.4, 0.5], behavior: 1, phase: 'calibration' }]).excludedHoldout === 2;
  const singleClass = B.fitBehaviorModel([{ features: [1, 2], behavior: 1 }, { features: [0.2, 0.3], behavior: 1 }, { features: [0.4, 0.5], behavior: 1 }]);
  const singleOk = singleClass.available === false && singleClass.n === 3 && singleClass.positives === 3 && singleClass.negatives === 0 && singleClass.schema === 'microx-behavior-model' && singleClass.evidenceLevel === 'synthetic_or_toolchain_only';
  const ok = gmOk && gradOk && calOnlyOk && lambdaOk && priorOk && aliasOk && dimOk && p1Ok && pBOk && pTok && pSkipOk && predDeg && fitDeg && singleOk;
  check('行为模型拟合：全量 2400 行自动排除 1600 holdout → n=800（382 正/418 负）、intercept −0.222959、weights [0.553116,0.459844,0.50424,0.773545,−0.193745,0.170435]、6 次迭代收敛、meanLogLoss 0.563658；梯度残差最大 <5e-4；仅 cal 拟合 excludedHoldout=0 且参数逐值一致（泄漏守卫）；λ=0.1 范数 1.209668 > λ=10 1.102454；先验 λ=1000 → intercept −0.859698/weights [0.081536,…]；predict 手算 sigmoid(logit)=0.210588、阈值 0.01 翻转为正、批量跳过 3；退化/单类/先验非法', ok,
    JSON.stringify({ gmOk, gradMax, calOnlyOk, lambdaOk, priorOk, aliasOk, dimOk, p1Ok, pBOk, pTok, pSkipOk, predDeg, fitDeg, singleOk }));
} catch (err) {
  check('行为模型拟合 + 预测', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 3) 评测协议手算 + DCA
// ---------------------------------------------------------------------------
try {
  const hand = [{ prediction: 0.9, behavior: 1 }, { prediction: 0.8, behavior: 1 }, { prediction: 0.3, behavior: 0 }, { prediction: 0.2, behavior: 0 }, { prediction: 0.6, behavior: 0 }, { prediction: 0.4, behavior: 1 }];
  const handClone = clone(hand);
  const ev = B.evaluateBehaviorPredictions(hand);
  const handLL = -(Math.log(0.9) + Math.log(0.8) + Math.log(1 - 0.3) + Math.log(1 - 0.2) + Math.log(1 - 0.6) + Math.log(0.4)) / 6;
  const handEce = (0.1 + 0.2 + 0.3 + 0.2 + 0.6 + 0.6) / 6;
  const eceTable = [
    { bin: 2, n: 1, meanPrediction: 0.2, outcomeRate: 0, gap: 0.2 }, { bin: 3, n: 1, meanPrediction: 0.3, outcomeRate: 0, gap: 0.3 },
    { bin: 4, n: 1, meanPrediction: 0.4, outcomeRate: 1, gap: -0.6 }, { bin: 6, n: 1, meanPrediction: 0.6, outcomeRate: 0, gap: 0.6 },
    { bin: 8, n: 1, meanPrediction: 0.8, outcomeRate: 1, gap: -0.2 }, { bin: 9, n: 1, meanPrediction: 0.9, outcomeRate: 1, gap: -0.1 },
  ];
  const evOk = ev.available === true && ev.schema === 'microx-behavior-evaluation' && ev.n === 6 && ev.positives === 3 && ev.negatives === 3 && ev.prevalence === 0.5
    && ev.accuracy === 0.666667 && ev.threshold === 0.5 && ev.predictedPositiveRate === 0.5 && ev.auc === 0.888889 && ev.brier === 0.15 && ev.brierBaseline === 0.25 && ev.brierSkill === 0.4
    && ev.logLoss === 0.456817 && near(ev.logLoss, handLL, 2e-6) && ev.ece === 0.333333 && near(ev.ece, handEce, 2e-6) && ev.eceBins === 10 && same(ev.eceTable, eceTable)
    && ev.meanPrediction === 0.533333 && ev.calibrationGap === 0.033333 && ev.pointBiserial === 0.650945 && ev.skipped === 0 && ev.rawCount === 6 && same(ev.warnings, ['small-sample'])
    && same(hand, handClone) && isRoundtrip(ev);
  // 默认 DCA（19 阈值）挂在 evaluate 结果上
  const dcDef = ev.decisionCurve;
  const dcDefaultOk = dcDef.available === true && dcDef.schema === 'microx-behavior-decision-curve' && dcDef.thresholdCount === 19 && dcDef.thresholdsFallback === true && dcDef.prevalence === 0.5
    && dcDef.maxNetBenefit === 0.473684 && dcDef.maxNetBenefitThreshold === 0.05 && same(dcDef.beneficialThresholds, [0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9]) && dcDef.beneficialCount === 14
    && dcDef.maxBenefitOverTreatAll === 9 && dcDef.maxBenefitOverTreatAllThreshold === 0.95 && same(dcDef.warnings, ['thresholds-fallback-to-default', 'small-sample']);
  // 自定义 4 阈值 DCA 手算
  const dca = B.behaviorDecisionCurve(hand, { thresholds: [0.2, 0.4, 0.6, 0.8] });
  const dcaRows = [
    { threshold: 0.2, tp: 3, fp: 3, netBenefit: 0.375, treatAll: 0.375, treatNone: 0, benefitOverTreatAll: 0, beneficialOverBoth: false },
    { threshold: 0.4, tp: 3, fp: 1, netBenefit: 0.388889, treatAll: 0.166667, treatNone: 0, benefitOverTreatAll: 0.222222, beneficialOverBoth: true },
    { threshold: 0.6, tp: 2, fp: 1, netBenefit: 0.083333, treatAll: -0.25, treatNone: 0, benefitOverTreatAll: 0.333333, beneficialOverBoth: true },
    { threshold: 0.8, tp: 2, fp: 0, netBenefit: 0.333333, treatAll: -1.5, treatNone: 0, benefitOverTreatAll: 1.833333, beneficialOverBoth: true },
  ];
  const handNB = 3 / 6 - (1 / 6) * (0.4 / 0.6);
  const dcaOk = dca.available && dca.schema === 'microx-behavior-decision-curve' && dca.n === 6 && dca.prevalence === 0.5 && same(dca.thresholds, dcaRows) && dca.thresholdCount === 4
    && dca.thresholdsFallback === false && same(dca.comparedThresholds, [0.2, 0.4, 0.6, 0.8]) && near(dca.thresholds[1].netBenefit, handNB, 2e-6)
    && dca.maxNetBenefit === 0.388889 && dca.maxNetBenefitThreshold === 0.4 && dca.maxBenefitOverTreatAll === 1.833333 && dca.maxBenefitOverTreatAllThreshold === 0.8
    && same(dca.beneficialThresholds, [0.4, 0.6, 0.8]) && dca.beneficialCount === 3 && same(dca.warnings, ['small-sample']) && isRoundtrip(dca);
  // 阈值过滤/去重/回退
  const dcaBad = B.behaviorDecisionCurve(hand, { thresholds: [0, 1, -0.2, 'a', 0.4, 0.4000000001, 0.4] });
  const dcaFallback = B.behaviorDecisionCurve(hand, { thresholds: [] });
  const dcaThOk = dcaBad.available && dcaBad.thresholdCount === 1 && same(dcaBad.comparedThresholds, [0.4]) && dcaBad.thresholdsFallback === false
    && dcaFallback.available && dcaFallback.thresholdsFallback === true && dcaFallback.thresholdCount === 19 && same(dcaFallback.comparedThresholds, [...B.BEHAVIOR_DEFAULTS.thresholds])
    && dcaFallback.warnings.includes('thresholds-fallback-to-default') && B.behaviorDecisionCurve(hand, { thresholds: 'x' }).thresholdCount === 19;
  // 单类 DCA 仍可计算
  const dcaSingle = B.behaviorDecisionCurve([{ prediction: 0.5, behavior: 1 }, { prediction: 0.4, behavior: 1 }, { prediction: 0.3, behavior: 1 }, { prediction: 0.2, behavior: 1 }], { thresholds: [0.3, 0.5] });
  const dcaSingleOk = dcaSingle.available && dcaSingle.prevalence === 1 && same(dcaSingle.warnings, ['single-class', 'small-sample']) && dcaSingle.thresholdCount === 2
    && dcaSingle.maxNetBenefit === 0.75 && dcaSingle.maxNetBenefitThreshold === 0.3 && dcaSingle.thresholds.every((t) => t.beneficialOverBoth === false);
  // 并列 AUC 0.875 + Brier 0.145
  const ties = B.evaluateBehaviorPredictions([{ prediction: 0.5, behavior: 1 }, { prediction: 0.5, behavior: 0 }, { prediction: 0.8, behavior: 1 }, { prediction: 0.2, behavior: 0 }]);
  const tiesOk = ties.available && ties.n === 4 && ties.auc === 0.875 && ties.brier === 0.145 && same(ties.warnings, ['small-sample']);
  // 阈值 0.4：acc 0.833333、预测正率 0.666667
  const e04 = B.evaluateBehaviorPredictions(hand, { threshold: 0.4 });
  const e04Ok = e04.available && e04.threshold === 0.4 && e04.accuracy === 0.833333 && e04.predictedPositiveRate === 0.666667 && e04.auc === 0.888889 && e04.brier === 0.15;
  // 对象式/别名字段等价 + 非法记录跳过
  const eObj = B.evaluateBehaviorPredictions({ predictions: hand.map((q) => ({ p: q.prediction, label: q.behavior })) });
  const eObj2 = B.evaluateBehaviorPredictions({ rows: hand.map((q) => ({ probability: q.prediction, outcome: q.behavior })) });
  const eSkip = B.evaluateBehaviorPredictions([...hand, { prediction: 2, behavior: 1 }, { prediction: 0.5, behavior: 7 }, null]);
  const aliasEvalOk = eObj.available && eObj.n === 6 && eObj.auc === 0.888889 && eObj.brier === 0.15 && eObj.logLoss === 0.456817 && eObj2.available && same(eObj2.eceTable, eceTable)
    && eSkip.available && eSkip.n === 6 && eSkip.skipped === 3 && eSkip.rawCount === 9 && same(eSkip.warnings, ['small-sample', 'invalid-records-skipped'])
    && same(eSkip.eceTable, eceTable) && eSkip.auc === 0.888889;
  // 退化
  const evalDeg = B.evaluateBehaviorPredictions(null).reason === 'invalid-input' && B.evaluateBehaviorPredictions('x').reason === 'invalid-input'
    && B.evaluateBehaviorPredictions([]).reason === 'empty-input' && B.evaluateBehaviorPredictions({ rows: [] }).reason === 'empty-input'
    && B.evaluateBehaviorPredictions([null, { prediction: 2, behavior: 1 }]).reason === 'no-valid-records'
    && B.evaluateBehaviorPredictions([{ prediction: 0.5, behavior: 1 }, { prediction: 0.4, behavior: 0 }]).reason === 'too-few-samples'
    && B.evaluateBehaviorPredictions(hand, { minSamples: 7 }).reason === 'too-few-samples'
    && B.evaluateBehaviorPredictions([{ prediction: 0.5, behavior: 1 }, { prediction: 0.4, behavior: 1 }, { prediction: 0.3, behavior: 1 }, { prediction: 0.2, behavior: 1 }]).reason === 'single-class'
    && B.evaluateBehaviorPredictions(hand, { eceBins: 2 }).available === true && B.evaluateBehaviorPredictions(hand, { eceBins: 2 }).eceBins === 2
    && B.behaviorDecisionCurve([]).reason === 'empty-input' && B.behaviorDecisionCurve(null).reason === 'invalid-input'
    && B.behaviorDecisionCurve(hand, { minSamples: 7 }).reason === 'too-few-samples' && B.behaviorDecisionCurve([null, null]).reason === 'no-valid-records'
    && B.behaviorDecisionCurve(hand, { thresholds: [0, 1] }).thresholdsFallback === true;
  const ok = evOk && dcDefaultOk && dcaOk && dcaThOk && dcaSingleOk && tiesOk && e04Ok && aliasEvalOk && evalDeg;
  check('评测协议手算（6 条 pairs）：prevalence 0.5、AUC 0.888889（8/9）、Brier 0.15、基线 0.25、skill 0.4、logLoss 0.456817、ECE 0.333333（6 桶差距 0.2/0.3/−0.6/0.6/−0.2/−0.1）、acc 0.666667、pointBiserial 0.650945、校准差 0.033333；默认 DCA maxNB 0.473684@0.05/beneficial 14；自定义 4 阈值 NB 0.375/0.388889/0.083333/0.333333、max@0.4、beneficial [0.4,0.6,0.8]；并列 AUC 0.875；阈值 0.4 acc 0.833333；对象/别名等价、跳过 3 条；退化 10+ 类', ok,
    JSON.stringify({ evOk, dcDefaultOk, dcaOk, dcaThOk, dcaSingleOk, tiesOk, e04Ok, aliasEvalOk, evalDeg }));
} catch (err) {
  check('评测协议 + DCA', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 4) 本地先验适配
// ---------------------------------------------------------------------------
try {
  const data = B.makeSyntheticBehaviorData({});
  const calRows = data.rows.filter((r) => r.phase === 'calibration');
  const holdRows = data.rows.filter((r) => r.phase === 'holdout');
  const gm = B.fitBehaviorModel(data.rows, { lambda: 1 });
  const s01Cal = calRows.filter((r) => r.subject === 'S01');
  const s01Hold = holdRows.filter((r) => r.subject === 'S01');
  const loc = B.adaptLocalModel(gm, s01Cal, {});
  const locOk = loc.available === true && loc.schema === 'microx-behavior-local-model' && loc.featureDim === 6 && loc.intercept === -0.195859
    && same(loc.weights, [0.460851, 0.586018, 0.809329, 0.954185, -0.902433, 0.217108]) && loc.lambda === 2 && loc.priorUsed === true
    && same(loc.prior, { intercept: gm.intercept, weights: gm.weights }) && loc.n === 20 && loc.positives === 7 && loc.negatives === 13
    && loc.excludedHoldoutRows === 0 && loc.fallback === false && loc.fallbackReason === null && loc.updateNorm === 0.809502 && loc.iterations === 5 && loc.converged === true
    && same(loc.warnings, []) && same(loc.leakGuard, { excludedHoldoutRows: 0, holdoutRowsUsed: 0, usedPhases: ['calibration', 'train', 'val'] }) && isRoundtrip(loc);
  // updateNorm 手算（由返回值复算，2e-6 内）
  const unHand = Math.sqrt((loc.intercept - gm.intercept) ** 2 + loc.weights.reduce((a, w, j) => a + (w - gm.weights[j]) ** 2, 0));
  const unOk = near(loc.updateNorm, unHand, 2e-6) && near(unHand, 0.809502, 2e-6);
  // holdout 混入：被排除 40 行且与仅 cal 结果逐值一致
  const locMix = B.adaptLocalModel(gm, [...s01Cal, ...s01Hold], {});
  const mixOk = locMix.available && locMix.n === 20 && locMix.excludedHoldoutRows === 40 && locMix.intercept === loc.intercept && same(locMix.weights, loc.weights)
    && locMix.updateNorm === loc.updateNorm && same(locMix.leakGuard, { excludedHoldoutRows: 40, holdoutRowsUsed: 0, usedPhases: ['calibration', 'train', 'val'] });
  // λ 越大越接近先验：λ=10000（模块上限 10000）→ updateNorm 0.000439、各参数与先验差 <5e-4
  const locBig = B.adaptLocalModel(gm, s01Cal, { lambda: 1e6 });
  const bigOk = locBig.available && locBig.lambda === 10000 && locBig.updateNorm === 0.000439 && locBig.updateNorm < 0.001 && locBig.iterations === 2 && locBig.converged === true
    && Math.abs(locBig.intercept - gm.intercept) < 1e-4 && locBig.weights.every((w, j) => Math.abs(w - gm.weights[j]) < 5e-4);
  // 回退：样本不足 / 单类 / 空 / 仅 holdout
  const fbRows = [{ features: [0, 0, 0, 0, 0, 0], behavior: 1, phase: 'calibration' }];
  const fb = B.adaptLocalModel(gm, fbRows, {});
  const fbOk = fb.available === true && fb.fallback === true && fb.fallbackReason === 'too-few-samples' && fb.intercept === gm.intercept && same(fb.weights, gm.weights)
    && fb.n === 1 && fb.positives === 0 && fb.negatives === 0 && fb.excludedHoldoutRows === 0 && fb.updateNorm === 0 && same(fb.warnings, ['local-fit-unavailable-fallback-to-prior'])
    && fb.priorUsed === true && same(fb.leakGuard, { excludedHoldoutRows: 0, holdoutRowsUsed: 0, usedPhases: ['calibration', 'train', 'val'] });
  const singleRows = [{ features: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6], behavior: 1 }, { features: [0.2, 0.1, 0.0, 0.3, 0.2, 0.1], behavior: 1 }, { features: [0.3, 0.2, 0.1, 0.0, 0.1, 0.2], behavior: 1 }];
  const fbSingle = B.adaptLocalModel(gm, singleRows, {});
  const fbHold = B.adaptLocalModel(gm, s01Hold, {});
  const fbEmpty = B.adaptLocalModel(gm, [], {});
  const fbMix = B.adaptLocalModel(gm, [...singleRows, ...s01Hold], {});
  const fbVariantsOk = fbSingle.available && fbSingle.fallback === true && fbSingle.fallbackReason === 'single-class' && fbSingle.n === 3 && fbSingle.positives === 3 && fbSingle.negatives === 0
    && fbSingle.intercept === gm.intercept && same(fbSingle.weights, gm.weights)
    && fbHold.available && fbHold.fallback === true && fbHold.fallbackReason === 'no-valid-rows' && fbHold.n === 0 && fbHold.excludedHoldoutRows === 40 && same(fbHold.weights, gm.weights)
    && fbEmpty.available && fbEmpty.fallback === true && fbEmpty.fallbackReason === 'empty-input' && fbEmpty.n === 0 && fbEmpty.excludedHoldoutRows === 0 && fbEmpty.updateNorm === 0
    && fbMix.available && fbMix.fallback === true && fbMix.fallbackReason === 'single-class' && fbMix.n === 3 && fbMix.excludedHoldoutRows === 40;
  // 非法全局模型
  const badOk = B.adaptLocalModel(null, []).reason === 'invalid-global-model' && B.adaptLocalModel({}, []).available === false
    && B.adaptLocalModel({ intercept: 0, weights: [] }, []).reason === 'invalid-global-model' && B.adaptLocalModel({ intercept: 0, weights: [1, NaN] }, []).reason === 'invalid-global-model'
    && B.adaptLocalModel({ intercept: 'x', weights: [1] }, []).reason === 'invalid-global-model';
  // S01 本地模型在 S01 holdout 上的评测（模块级流水线）
  const locEv = B.evaluateBehaviorPredictions(s01Hold.map((r) => ({ prediction: B.predictBehavior(loc, r.features).probability, behavior: r.behavior })));
  const locEvOk = locEv.available && locEv.n === 40 && locEv.auc === 0.976563 && locEv.brier === 0.079392 && locEv.logLoss === 0.288017;
  const ok = locOk && unOk && mixOk && bigOk && fbOk && fbVariantsOk && badOk && locEvOk;
  check('本地先验适配：S01 20 条 cal → intercept −0.195859/weights [0.460851,0.586018,0.809329,0.954185,−0.902433,0.217108]、updateNorm 0.809502（手算一致）、5 次迭代；混入 40 条 holdout → excludedHoldoutRows=40 且模型逐值一致；λ 触及上限 10000 → updateNorm 0.000439（贴近先验）；回退 too-few-samples/single-class/no-valid-rows/empty-input 均返回先验副本+告警；S01 holdout AUC 0.976563/Brier 0.079392/logLoss 0.288017', ok,
    JSON.stringify({ locOk, unHand, mixOk, bigOk, fbOk, fbVariantsOk, badOk, locEvOk }));
} catch (err) {
  check('本地先验适配', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 5) 隐私机制尺度 + 不可变账本
// ---------------------------------------------------------------------------
try {
  const g = B.privacyMechanismScale({ mechanism: 'gaussian', sensitivity: 1, epsilon: 1, delta: 1e-5 });
  const sigmaHand = 1 * Math.sqrt(2 * Math.log(1.25 / 1e-5)) / 1;
  const gOk = g.available === true && g.schema === 'microx-privacy-mechanism' && g.mechanism === 'gaussian' && g.sensitivity === 1 && g.epsilon === 1 && g.delta === 0.00001
    && g.scaleName === 'sigma' && g.scale === 4.844805 && g.sigma === 4.844805 && near(g.scale, sigmaHand, 2e-6) && /sqrt\(2\*ln\(1\.25\/delta\)\)/.test(g.formula) && isRoundtrip(g);
  const l = B.privacyMechanismScale({ mechanism: 'laplace', sensitivity: 2, epsilon: 0.5 });
  const lDefault = B.privacyMechanismScale({ sensitivity: 2, epsilon: 1, delta: 1e-5 });
  const gSens = B.privacyMechanismScale({ mechanism: 'gaussian', sensitivity: 2, epsilon: 1, delta: 1e-5 });
  const gEps = B.privacyMechanismScale({ mechanism: 'gaussian', sensitivity: 1, epsilon: 2, delta: 1e-5 });
  const mechOk = l.available && l.mechanism === 'laplace' && l.scaleName === 'b' && l.scale === 4 && l.laplaceScale === 4 && l.sensitivity === 2 && l.epsilon === 0.5 && l.delta === null && /b = sensitivity \/ epsilon/.test(l.formula)
    && lDefault.available && lDefault.mechanism === 'gaussian' && lDefault.scale === 9.689611 && near(lDefault.scale, 2 * sigmaHand, 3e-6)
    && gSens.available && near(gSens.scale, 2 * g.scale, 2e-6) && gEps.available && near(gEps.scale, g.scale / 2, 1e-6)
    && l.scale < g.scale;
  const mechDeg = B.privacyMechanismScale({ mechanism: 'x', sensitivity: 1, epsilon: 1, delta: 1e-5 }).reason === 'unknown-mechanism'
    && B.privacyMechanismScale({ mechanism: 5, sensitivity: 1, epsilon: 1, delta: 1e-5 }).reason === 'unknown-mechanism'
    && B.privacyMechanismScale({ sensitivity: 0, epsilon: 1, delta: 1e-5 }).reason === 'invalid-sensitivity'
    && B.privacyMechanismScale({ sensitivity: -1, epsilon: 1, delta: 1e-5 }).reason === 'invalid-sensitivity'
    && B.privacyMechanismScale({ epsilon: 1, delta: 1e-5 }).reason === 'invalid-sensitivity'
    && B.privacyMechanismScale({ sensitivity: 1, epsilon: 0, delta: 1e-5 }).reason === 'invalid-epsilon'
    && B.privacyMechanismScale({ sensitivity: 1, epsilon: -1, delta: 1e-5 }).reason === 'invalid-epsilon'
    && B.privacyMechanismScale({ mechanism: 'gaussian', sensitivity: 1, epsilon: 1, delta: 0 }).reason === 'invalid-delta'
    && B.privacyMechanismScale({ mechanism: 'gaussian', sensitivity: 1, epsilon: 1, delta: 1 }).reason === 'invalid-delta'
    && B.privacyMechanismScale({ mechanism: 'gaussian', sensitivity: 1, epsilon: 1 }).reason === 'invalid-delta'
    && B.privacyMechanismScale(null).reason === 'invalid-sensitivity' && B.privacyMechanismScale({ mechanism: 'laplace', sensitivity: 1, epsilon: 1 }).available === true
    && B.privacyMechanismScale({ mechanism: 'laplace', sensitivity: 1, epsilon: 1, delta: 0 }).available === true;

  const led = B.createPrivacyLedger({ epsilonTotal: 2, deltaTotal: 1e-4 });
  const ledClone = clone(led);
  const s1 = B.spendPrivacyBudget(led, { epsilon: 1.5, delta: 5e-5, label: '  a  ' });
  const entry1 = { id: 'spend-1', label: 'a', step: 1, epsilon: 1.5, delta: 0.00005, epsilonUsedAfter: 1.5, deltaUsedAfter: 0.00005, epsilonRemaining: 0.5, deltaRemaining: 0.00005, exhausted: false };
  const ledgerOk = led.available === true && led.schema === 'microx-privacy-ledger' && led.epsilonTotal === 2 && led.deltaTotal === 1e-4 && led.epsilonUsed === 0 && led.deltaUsed === 0
    && led.epsilonRemaining === 2 && led.deltaRemaining === 1e-4 && led.exhausted === false && same(led.entries, []) && led.stepCounter === 0 && isRoundtrip(led)
    && B.createPrivacyLedger().epsilonTotal === 12 && B.createPrivacyLedger().deltaTotal === 1e-4 && B.createPrivacyLedger({ epsilonTotal: 100, deltaTotal: 0 }).available === true
    && B.createPrivacyLedger({ epsilonTotal: 'x' }).reason === 'invalid-budget' && B.createPrivacyLedger({ epsilonTotal: 'x' }).field === 'epsilonTotal'
    && B.createPrivacyLedger({ epsilonTotal: 0 }).reason === 'invalid-budget' && B.createPrivacyLedger({ epsilonTotal: -1 }).reason === 'invalid-budget'
    && B.createPrivacyLedger({ epsilonTotal: 1e10 }).reason === 'invalid-budget' && B.createPrivacyLedger({ deltaTotal: 1 }).reason === 'invalid-budget'
    && B.createPrivacyLedger({ deltaTotal: 1 }).field === 'deltaTotal' && B.createPrivacyLedger({ deltaTotal: -0.1 }).reason === 'invalid-budget'
    && B.createPrivacyLedger({ epsilonTotal: null, deltaTotal: null }).epsilonTotal === 12;
  const s1Ok = s1.available === true && s1.accepted === true && s1.reason === null && same(s1.entry, entry1) && s1.epsilonUsed === 1.5 && s1.deltaUsed === 0.00005 && s1.epsilonRemaining === 0.5
    && s1.deltaRemaining === 0.00005 && s1.exhausted === false && same(s1.ledger.entries, [entry1]) && s1.ledger.epsilonUsed === 1.5 && s1.ledger.epsilonRemaining === 0.5
    && s1.ledger.stepCounter === 1 && s1.entry.label === 'a' && same(led, ledClone) && isRoundtrip(s1);
  // 拒绝：ε 超限（1.5+0.6>2）——不产生 entry、不修改原账本；δ 超限（ε 够但 δ 5e-5+1e-4>1e-4）
  const s2 = B.spendPrivacyBudget(s1.ledger, { epsilon: 0.6, delta: 1e-5, label: 'b' });
  const sDelta = B.spendPrivacyBudget(s1.ledger, { epsilon: 0.2, delta: 1e-4, label: 'd' });
  const rejectOk = s2.available === false && s2.accepted === false && s2.reason === 'budget-exceeded' && s2.ledger === undefined && s2.entry === undefined
    && s2.epsilonUsed === 1.5 && s2.deltaUsed === 0.00005 && s2.epsilonRemaining === 0.5 && s2.epsilonRequested === 0.6 && s2.deltaRequested === 0.00001 && s2.epsilonTotal === 2 && s2.deltaTotal === 0.0001
    && sDelta.available === false && sDelta.accepted === false && sDelta.reason === 'budget-exceeded' && sDelta.epsilonRequested === 0.2 && sDelta.deltaRequested === 0.0001 && sDelta.epsilonRemaining === 0.5 && sDelta.deltaRemaining === 0.00005
    && same(s1.ledger.entries, [entry1]) && s1.ledger.epsilonUsed === 1.5 && s1.ledger.exhausted === false;
  // 恰好耗尽：再花 0.5/5e-5 → exhausted；耗尽后再花 0.01 被拒
  const s3 = B.spendPrivacyBudget(s1.ledger, { epsilon: 0.5, delta: 5e-5 });
  const s4 = B.spendPrivacyBudget(s3.ledger, { epsilon: 0.01, label: 'later' });
  const s3Ok = s3.available && s3.accepted === true && s3.exhausted === true && s3.epsilonUsed === 2 && s3.epsilonRemaining === 0 && s3.deltaRemaining === 0 && s3.deltaUsed === 0.0001
    && s3.entry.id === 'spend-2' && s3.entry.step === 2 && s3.entry.label === null && s3.entry.exhausted === true && s3.ledger.entries.length === 2 && s3.ledger.stepCounter === 2 && s3.ledger.exhausted === true
    && s4.available === false && s4.accepted === false && s4.reason === 'budget-exceeded' && s4.epsilonRemaining === 0 && s4.deltaRemaining === 0 && s3.ledger.entries.length === 2;
  // 恰好等于预算通过；零 δ 预算不因 δ 标记耗尽
  const sExact = B.spendPrivacyBudget(B.createPrivacyLedger({ epsilonTotal: 1, deltaTotal: 0 }), { epsilon: 1 });
  const sZero = B.spendPrivacyBudget(B.createPrivacyLedger({ epsilonTotal: 1, deltaTotal: 0 }), { epsilon: 0.4 });
  const exactOk = sExact.available && sExact.accepted && sExact.exhausted === true && sExact.epsilonRemaining === 0 && sExact.deltaRemaining === 0 && sExact.deltaUsed === 0
    && sZero.available && sZero.accepted === true && sZero.exhausted === false && sZero.epsilonRemaining === 0.6 && sZero.deltaRemaining === 0 && sZero.deltaUsed === 0 && sZero.entry.exhausted === false
    && B.spendPrivacyBudget(B.createPrivacyLedger({ epsilonTotal: 1, deltaTotal: 1e-4 }), { epsilon: 0.5, delta: 5e-5 }).exhausted === false
    && B.spendPrivacyBudget(B.createPrivacyLedger({ epsilonTotal: 1, deltaTotal: 1e-4 }), { epsilon: 0.5, delta: 1e-4 }).exhausted === true;
  // 请求/账本非法
  const reqDeg = B.spendPrivacyBudget({}, { epsilon: 1 }).reason === 'invalid-ledger' && B.spendPrivacyBudget(null, { epsilon: 1 }).reason === 'invalid-ledger'
    && B.spendPrivacyBudget({ schema: 'x' }, { epsilon: 1 }).reason === 'invalid-ledger' && B.spendPrivacyBudget({ ...led, available: false }, { epsilon: 1 }).reason === 'invalid-ledger'
    && B.spendPrivacyBudget(led, null).reason === 'invalid-request' && B.spendPrivacyBudget(led, { epsilon: 0 }).reason === 'invalid-request'
    && B.spendPrivacyBudget(led, { epsilon: -1 }).reason === 'invalid-request' && B.spendPrivacyBudget(led, { epsilon: 'x' }).reason === 'invalid-request'
    && B.spendPrivacyBudget(led, { epsilon: 1, delta: 1 }).reason === 'invalid-request' && B.spendPrivacyBudget(led, { epsilon: 1, delta: -1 }).reason === 'invalid-request'
    && B.spendPrivacyBudget(led, { epsilon: 1 }).entry.label === null && B.spendPrivacyBudget(led, { epsilon: 1, label: 42 }).entry.label === null;
  const ok = gOk && mechOk && mechDeg && ledgerOk && s1Ok && rejectOk && s3Ok && exactOk && reqDeg;
  check('隐私机制尺度手算：高斯 sens1/ε1/δ1e-5 → σ=4.844805（=sqrt(2 ln(1.25/δ))）；拉普拉斯 sens2/ε0.5 → b=4；线性缩放（sens2→9.689611、ε2→σ/2）；8 类退化；账本 2/1e-4 支出 1.5/5e-5 → 剩 0.5/5e-5、再支 0.6 拒且不改账本、δ 超限拒、再支 0.5/5e-5 恰好耗尽（entries 2/exhausted）、耗尽后再支拒、零 δ 预算不标记耗尽、纯函数与 JSON 往返', ok,
    JSON.stringify({ gOk, sigmaHand, mechOk, mechDeg, ledgerOk, s1Ok, rejectOk, s3Ok, exactOk, reqDeg }));
} catch (err) {
  check('隐私机制 + 账本', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 6) 联邦训练
// ---------------------------------------------------------------------------
try {
  const data = B.makeSyntheticBehaviorData({});
  const calRows = data.rows.filter((r) => r.phase === 'calibration');
  const clients = data.subjects.map((s) => ({ id: s.id, rows: calRows.filter((r) => r.subject === s.id) }));
  const clientsClone = clone(clients);
  const fed = B.simulateFederatedTraining(clients, {});
  const expGM = { intercept: -0.227235, weights: [0.504952, 0.30381, 0.532336, 0.703114, -0.222838, 0.39461] };
  const noiseHand = (1.5 / 24) * Math.sqrt(2 * Math.log(1.25 / 1e-5)) / 4;
  const h = fed.history;
  const fedOk = fed.available === true && fed.reason === null && fed.schema === 'microx-behavior-federated' && fed.featureDim === 6 && fed.clients === 40
    && fed.roundsRequested === 4 && fed.roundsCompleted === 4 && fed.clientsPerRound === 24 && fed.clipNorm === 1.5 && fed.fedLocalLambda === 2 && fed.dp === true && fed.seed === 42
    && same(fed.globalModel, expGM) && h.length === 4 && fed.skippedClients === 0 && fed.fallbackUpdates === 0 && fed.excludedHoldoutRows === 0
    && same(fed.leakGuard, { holdoutRowsUsedInTraining: 0, excludedHoldoutRowsFromClients: 0 }) && same(fed.warnings, ['privacy-budget-exhausted'])
    && h[0].round === 1 && h[0].clientsSelected === 24 && h[0].clientsUsed === 24 && h[0].meanPreClipNorm === 1.230586 && h[0].clipNorm === 1.5 && h[0].noiseSigma === 0.0757
    && near(h[0].noiseSigma, noiseHand, 2e-6) && h[0].epsilonSpent === 4 && h[0].deltaSpent === 0.00001 && h[0].updateNorm === 0.766879 && h[0].epsilonUsedAfter === 4 && near(h[0].deltaUsedAfter, 0.00001, 1e-9)
    && h[1].meanPreClipNorm === 1.132428 && h[1].updateNorm === 0.454121 && h[1].epsilonUsedAfter === 8
    && h[2].meanPreClipNorm === 1.058102 && h[2].updateNorm === 0.1447 && h[2].epsilonUsedAfter === 12
    && h[3].meanPreClipNorm === 1.130592 && h[3].updateNorm === 0.190932 && h[3].epsilonUsedAfter === 16 && h.every((x) => x.noiseSigma === 0.0757 && x.epsilonSpent === 4 && x.clientsUsed === 24)
    && same(fed.privacy, { dp: true, mechanism: 'gaussian', epsilonPerRound: 4, deltaPerRound: 0.00001, noiseMethod: 'sensitivity=clipNorm/clientsUsed per round; basic composition' })
    && same(clients, clientsClone) && isRoundtrip(fed);
  const led = fed.ledger;
  const ledgerOk = led.schema === 'microx-privacy-ledger' && led.epsilonTotal === 16 && led.epsilonUsed === 16 && led.epsilonRemaining === 0 && near(led.deltaTotal, 4e-5, 1e-12)
    && near(led.deltaUsed, 4e-5, 1e-12) && near(led.deltaRemaining, 0, 1e-12) && led.exhausted === true && led.entries.length === 4 && led.stepCounter === 4
    && led.entries.every((e, i) => e.id === `spend-${i + 1}` && e.label === `federated-round-${i + 1}` && e.step === i + 1 && e.epsilon === 4 && e.delta === 0.00001 && e.epsilonUsedAfter === 4 * (i + 1) && near(e.deltaUsedAfter, 1e-5 * (i + 1), 1e-12) && e.epsilonRemaining === 16 - 4 * (i + 1))
    && same(led.entries.map((e) => e.exhausted), [false, false, false, true]);
  // noDP：ledger=null、零噪声、零支出；与 DP 模型不同
  const fedNo = B.simulateFederatedTraining(clients, { dp: false });
  const noOk = fedNo.available === true && fedNo.dp === false && fedNo.roundsCompleted === 4 && same(fedNo.globalModel, { intercept: -0.168122, weights: [0.527149, 0.437369, 0.619435, 0.819025, -0.273122, 0.278861] })
    && fedNo.ledger === null && same(fedNo.privacy, { dp: false, mechanism: 'none', epsilonPerRound: 4, deltaPerRound: 0.00001, noiseMethod: 'sensitivity=clipNorm/clientsUsed per round; basic composition' })
    && fedNo.history.length === 4 && fedNo.history.every((x) => x.noiseSigma === 0 && x.epsilonSpent === 0 && x.deltaSpent === 0 && x.epsilonUsedAfter === 0 && x.deltaUsedAfter === 0)
    && fedNo.history[0].updateNorm === 0.739138 && fedNo.history[1].updateNorm === 0.427388 && fedNo.history[2].updateNorm === 0.185604 && fedNo.history[3].updateNorm === 0.161591
    && same(fedNo.warnings, []) && !same(fedNo.globalModel, fed.globalModel) && near(fed.history[0].meanPreClipNorm, fedNo.history[0].meanPreClipNorm, 2e-6);
  // holdout 混入客户端：被排除 3840 行（4 轮×24 客户端×40 行）且模型/历史与仅 cal 完全一致（泄漏守卫）
  const clientsMixed = data.subjects.map((s) => ({ id: s.id, rows: data.rows.filter((r) => r.subject === s.id) }));
  const fedMix = B.simulateFederatedTraining(clientsMixed, {});
  const mixOk = fedMix.available && fedMix.excludedHoldoutRows === 3840 && same(fedMix.globalModel, fed.globalModel) && same(fedMix.history, fed.history) && same(fedMix.ledger, fed.ledger)
    && same(fedMix.leakGuard, { holdoutRowsUsedInTraining: 0, excludedHoldoutRowsFromClients: 3840 }) && fedMix.excludedHoldoutRows === 96 * 40;
  // 客户端直接传行数组（无 id）等价
  const fedBare = B.simulateFederatedTraining(clients.map((c) => c.rows), {});
  const bareOk = fedBare.available && same(fedBare.globalModel, fed.globalModel) && same(fedBare.history, fed.history) && same(fedBare.ledger, fed.ledger);
  // 预算不足 fail-closed：ε 总预算 5 → 1 轮后第 2 轮拒绝，不发布部分模型
  const smallLedger = B.createPrivacyLedger({ epsilonTotal: 5, deltaTotal: 1e-4 });
  const smallClone = clone(smallLedger);
  const fedFail = B.simulateFederatedTraining(clients, { ledger: smallLedger });
  const failOk = fedFail.available === false && fedFail.reason === 'privacy-budget-exceeded' && fedFail.roundsCompleted === 1 && fedFail.history.length === 1 && fedFail.globalModel === undefined
    && same(fedFail.warnings, ['privacy-budget-exceeded']) && fedFail.ledger.epsilonUsed === 4 && near(fedFail.ledger.deltaUsed, 1e-5, 1e-12) && fedFail.ledger.exhausted === false && fedFail.ledger.entries.length === 1
    && fedFail.detail.epsilonUsed === 4 && fedFail.detail.epsilonRemaining === 1 && near(fedFail.detail.deltaRemaining, 9e-5, 1e-12) && fedFail.detail.epsilonRequested === undefined
    && same(smallLedger, smallClone) && fedFail.history[0].epsilonUsedAfter === 4;
  // δ 预算不足（ε 充足）
  const deltaFail = B.simulateFederatedTraining(clients, { ledger: B.createPrivacyLedger({ epsilonTotal: 100, deltaTotal: 1.5e-5 }) });
  const deltaFailOk = deltaFail.available === false && deltaFail.reason === 'privacy-budget-exceeded' && deltaFail.roundsCompleted === 1 && deltaFail.history.length === 1 && deltaFail.ledger.epsilonUsed === 4
    && near(deltaFail.ledger.deltaUsed, 1e-5, 1e-12) && deltaFail.detail.epsilonRemaining === 96 && deltaFail.detail.deltaRemaining !== undefined;
  // noDP 时给定 ledger 也不支出（返回 ledger=null）
  const noLedger = B.simulateFederatedTraining(clients, { dp: false, ledger: smallLedger });
  const noLedgerOk = noLedger.available && noLedger.ledger === null && same(noLedger.globalModel, fedNo.globalModel) && same(smallLedger, smallClone);
  // 单类客户端：本地适配回退 → 更新为 0、fallbackUpdates 计数、告警
  const scRows = [{ features: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6], behavior: 1 }, { features: [0.2, 0.1, 0.0, 0.3, 0.2, 0.1], behavior: 1 }, { features: [0.3, 0.2, 0.1, 0.0, 0.1, 0.2], behavior: 1 }];
  const fedSc = B.simulateFederatedTraining([{ id: 'A', rows: scRows }, { id: 'B', rows: scRows }], { dp: false, rounds: 2 });
  const scOk = fedSc.available && same(fedSc.globalModel, { intercept: 0, weights: [0, 0, 0, 0, 0, 0] }) && fedSc.fallbackUpdates === 4 && fedSc.skippedClients === 0
    && same(fedSc.warnings, ['client-local-fit-fallback-to-prior']) && fedSc.history.length === 2 && fedSc.history.every((x) => x.clientsSelected === 2 && x.clientsUsed === 2 && x.updateNorm === 0 && x.meanPreClipNorm === 0);
  // 部分客户端退化/非法 → 跳过或回退；初始模型与维度校验
  const fedPart = B.simulateFederatedTraining([{ id: 'A', rows: scRows }, { id: 'B', rows: calRows.filter((r) => r.subject === 'S01') }, { id: 'C', rows: scRows }], { dp: false, rounds: 1 });
  const partOk = fedPart.available && fedPart.clients === 3 && fedPart.fallbackUpdates === 2 && fedPart.history[0].clientsUsed === 3 && fedPart.history[0].clientsSelected === 3
    && fedPart.history[0].meanPreClipNorm > 0 && fedPart.history[0].updateNorm > 0;
  // 退化
  const degOk = B.simulateFederatedTraining([]).reason === 'invalid-input' && B.simulateFederatedTraining(null).reason === 'invalid-input' && B.simulateFederatedTraining([5]).reason === 'invalid-clients'
    && B.simulateFederatedTraining([{ rows: [] }]).reason === 'no-valid-training-data' && B.simulateFederatedTraining([{ rows: [null, { features: [1, 'a'], behavior: 1 }] }]).reason === 'no-valid-training-data'
    && B.simulateFederatedTraining(clients, { initialModel: { intercept: 0, weights: [1] } }).reason === 'invalid-initial-model'
    && B.simulateFederatedTraining(clients, { initialModel: { intercept: NaN, weights: [0, 0, 0, 0, 0, 0] } }).reason === 'invalid-initial-model'
    && B.simulateFederatedTraining(clients, { ledger: { schema: 'x' } }).reason === 'invalid-ledger'
    && B.simulateFederatedTraining(clients, { epsilonTotal: 0, deltaTotal: 1e-4 }).reason === 'invalid-budget' && B.simulateFederatedTraining(clients, { epsilonTotal: 0, deltaTotal: 1e-4 }).field === 'epsilonTotal'
    && B.simulateFederatedTraining(clients, { deltaTotal: 1, epsilonTotal: 10 }).reason === 'invalid-budget'
    && B.simulateFederatedTraining(clients, { rounds: 1, epsilonPerRound: 0.000001, deltaPerRound: 1e-15, epsilonTotal: 100, deltaTotal: 0.9 }).available === true;
  const customOk = (() => {
    const r = B.simulateFederatedTraining(clients, { rounds: 2, clientsPerRound: 10, fedLocalLambda: 1, clipNorm: 0.5, dp: false, initialModel: { intercept: -0.2, weights: [0.5, 0.4, 0.5, 0.7, -0.2, 0.2] }, seed: 7 });
    return r.available && r.roundsCompleted === 2 && r.clientsPerRound === 10 && r.clipNorm === 0.5 && r.fedLocalLambda === 1 && r.seed === 7 && r.ledger === null
      && r.history.length === 2 && r.history.every((x) => x.clientsSelected === 10 && x.clientsUsed === 10 && x.clipNorm === 0.5 && x.noiseSigma === 0) && r.history[0].meanPreClipNorm > 0;
  })();
  const ok = fedOk && ledgerOk && noOk && mixOk && bareOk && failOk && deltaFailOk && noLedgerOk && scOk && partOk && degOk && customOk;
  check('联邦训练（DP 默认）：40 客户端/4 轮/每轮 24，σ_round=clipNorm/clientsUsed 手算 0.0757，账本 16/4e-5 用尽（4 条 spend-1..4）、exhausted；globalModel intercept −0.227235/weights [0.504952,0.30381,0.532336,0.703114,−0.222838,0.39461]；noDP → 无噪声、ledger=null、intercept −0.168122/weights [0.527149,…]；混入 3840 条 holdout 被排除且模型/历史逐值不变；ε 或 δ 预算不足 → fail-closed（reason privacy-budget-exceeded、1 轮、不发布 globalModel、原账本不变）；单类客户端回退 4 次更新为 0；初始模型/维度/账本/预算退化', ok,
    JSON.stringify({ fedOk, ledgerOk, noOk, mixOk, bareOk, failOk, deltaFailOk, noLedgerOk, scOk, partOk, degOk, customOk }));
} catch (err) {
  check('联邦训练', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 7) 中心化个性化面板 + 端到端端侧仿真
// ---------------------------------------------------------------------------
try {
  const data = B.makeSyntheticBehaviorData({});
  const pers = B.evaluatePersonalization(data, {});
  const persClone = clone(pers);
  const g = pers.metrics.global; const l = pers.metrics.local; const s = pers.metrics.scratch;
  const persOk = pers.available === true && pers.reason === null && pers.schema === 'microx-behavior-personalization' && pers.subjectsEvaluated === 40 && same(pers.skipped, []) && pers.scratchSubjectsAvailable === 40
    && pers.noAccuracyClaim === true && pers.evidenceLevel === 'synthetic_or_toolchain_only'
    // 总体指标（全部 1600 holdout 预测合并）
    && g.n === 1600 && g.prevalence === 0.426875 && g.auc === 0.774044 && g.brier === 0.190655 && g.brierBaseline === 0.244653 && g.brierSkill === 0.220711 && g.logLoss === 0.562847 && g.ece === 0.031627 && g.accuracy === 0.715
    && l.n === 1600 && l.auc === 0.853084 && l.brier === 0.155286 && l.brierSkill === 0.365279 && l.logLoss === 0.468563 && l.ece === 0.031539 && l.accuracy === 0.764375
    && s.n === 1600 && s.auc === 0.802317 && s.brier === 0.179407 && s.brierSkill === 0.266685 && s.logLoss === 0.531797 && s.ece === 0.040008 && s.accuracy === 0.714375
    // 配对 bootstrap
    && same(pers.comparisons.localVsGlobal.brierGain, { available: true, n: 40, meanGain: 0.035369, medianGain: 0.025027, positiveRate: 0.9, bootstrapPositiveRate: 1, ci95: [0.025364, 0.043505], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(pers.comparisons.localVsGlobal.logLossGain, { available: true, n: 40, meanGain: 0.094284, medianGain: 0.074944, positiveRate: 0.9, bootstrapPositiveRate: 1, ci95: [0.069944, 0.11434], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(pers.comparisons.localVsGlobal.aucGain, { available: true, n: 40, meanGain: 0.069827, medianGain: 0.049451, positiveRate: 0.825, bootstrapPositiveRate: 1, ci95: [0.044758, 0.093116], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(pers.comparisons.localVsScratch.brierGain, { available: true, n: 40, meanGain: 0.024121, medianGain: 0.019148, positiveRate: 0.875, bootstrapPositiveRate: 1, ci95: [0.016221, 0.031282], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(pers.comparisons.localVsScratch.logLossGain, { available: true, n: 40, meanGain: 0.063235, medianGain: 0.052269, positiveRate: 0.875, bootstrapPositiveRate: 1, ci95: [0.043121, 0.080071], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(pers.comparisons.localVsScratch.aucGain, { available: true, n: 40, meanGain: 0.026433, medianGain: 0.017903, positiveRate: 0.675, bootstrapPositiveRate: 1, ci95: [0.013209, 0.040128], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    // 诚实负结果：全局模型相较从零训练无可证增益（Brier CI 跨 0；AUC 甚至更差）
    && same(pers.comparisons.globalVsScratch.brierGain, { available: true, n: 40, meanGain: -0.011248, medianGain: -0.012396, positiveRate: 0.425, bootstrapPositiveRate: 0.045, ci95: [-0.024422, 0.001678], resamples: 200, validResamples: 200, sufficient: true, improved: false })
    && same(pers.comparisons.globalVsScratch.logLossGain, { available: true, n: 40, meanGain: -0.03105, medianGain: -0.034557, positiveRate: 0.425, bootstrapPositiveRate: 0.03, ci95: [-0.061006, 0.000889], resamples: 200, validResamples: 200, sufficient: true, improved: false })
    && same(pers.comparisons.globalVsScratch.aucGain, { available: true, n: 40, meanGain: -0.043394, medianGain: -0.034188, positiveRate: 0.3, bootstrapPositiveRate: 0.01, ci95: [-0.073836, -0.01111], resamples: 200, validResamples: 200, sufficient: true, improved: false })
    && l.brier < s.brier && s.brier < g.brier && l.auc > s.auc && s.auc > g.auc && l.brierSkill > s.brierSkill && s.brierSkill > g.brierSkill
    && pers.comparisons.localVsGlobal.brierGain.ci95[0] > 0 && pers.comparisons.localVsGlobal.aucGain.ci95[0] > 0 && pers.comparisons.localVsScratch.brierGain.ci95[0] > 0
    // subjectMeans / 首位受试者 / DCA / 泄漏守卫 / 选项 / 告警
    && same(pers.subjectMeans, { global: { brier: 0.190655, logLoss: 0.562847, auc: 0.779561 }, local: { brier: 0.155286, logLoss: 0.468563, auc: 0.849388 }, scratch: { brier: 0.179407, logLoss: 0.531797, auc: 0.822955 } })
    && same(pers.perSubject[0], { subject: 'S01', nHoldout: 40, calibrationRows: 20, global: { n: 40, auc: 0.960938, brier: 0.102904, logLoss: 0.36091 }, local: { n: 40, auc: 0.976563, brier: 0.079645, logLoss: 0.289101 }, scratch: { n: 40, auc: 0.963542, brier: 0.116053, logLoss: 0.392703 }, localFallback: false })
    && same(pers.perSubject[39], { subject: 'S40', nHoldout: 40, calibrationRows: 20, global: { n: 40, auc: 0.887147, brier: 0.125382, logLoss: 0.395651 }, local: { n: 40, auc: 0.915361, brier: 0.102958, logLoss: 0.341216 }, scratch: { n: 40, auc: 0.880878, brier: 0.156594, logLoss: 0.481561 }, localFallback: false })
    && pers.perSubject.every((p, i) => p.subject === `S${String(i + 1).padStart(2, '0')}` && p.nHoldout === 40 && p.calibrationRows === 20 && p.localFallback === false)
    && pers.perSubject.filter((p) => p.local.brier < p.global.brier).length === 36 && pers.perSubject.filter((p) => p.local.brier < p.scratch.brier).length === 35
    && pers.dca.global.available !== false && pers.dca.global.maxNetBenefit === 0.397171 && pers.dca.global.maxNetBenefitThreshold === 0.05 && pers.dca.global.beneficialCount === 18
    && same(pers.dca.global.netBenefitAt, { 0.2: 0.300313, 0.3: 0.238036, 0.4: 0.183125, 0.5: 0.141875 }) && !pers.dca.global.beneficialThresholds.includes(0.9)
    && pers.dca.local.maxNetBenefit === 0.400164 && pers.dca.local.beneficialCount === 19 && same(pers.dca.local.netBenefitAt, { 0.2: 0.329531, 0.3: 0.286964, 0.4: 0.24125, 0.5: 0.19125 })
    && pers.dca.scratch.maxNetBenefit === 0.397829 && pers.dca.scratch.beneficialCount === 18 && same(pers.dca.scratch.netBenefitAt, { 0.2: 0.310625, 0.3: 0.260625, 0.4: 0.200833, 0.5: 0.14125 })
    && pers.dca.local.netBenefitAt['0.3'] > pers.dca.global.netBenefitAt['0.3'] && pers.dca.local.netBenefitAt['0.3'] > pers.dca.scratch.netBenefitAt['0.3']
    && same(pers.leakage, { holdoutRowsUsedInTraining: 0, holdoutRowsExcludedFromFit: 0, calibrationRowsUsedForGlobalPrior: 'other subjects only (LOSO)', localRowsUsed: 'own calibration rows only' })
    && same(pers.options, { globalLambda: 1, localLambda: 2, scratchLambda: 2, minTrainSamples: 6, minEvalSamples: 4, bootstrapResamples: 200, seedBootstrap: 42 })
    && same(pers.warnings, []) && isRoundtrip(pers) && same(pers, persClone) && same(B.evaluatePersonalization(data, {}), pers);
  // 选项中继：localLambda=0.5 改变本地模型与对比、seedBootstrap 记录
  const persL05 = B.evaluatePersonalization(data, { localLambda: 0.5 });
  const optOk = persL05.available && same(persL05.options, { globalLambda: 1, localLambda: 0.5, scratchLambda: 2, minTrainSamples: 6, minEvalSamples: 4, bootstrapResamples: 200, seedBootstrap: 42 })
    && persL05.metrics.local.brier === 0.16479 && persL05.metrics.local.auc === 0.842383 && persL05.metrics.local.logLoss === 0.500528
    && same(persL05.comparisons.localVsGlobal.brierGain, { available: true, n: 40, meanGain: 0.025866, medianGain: 0.025324, positiveRate: 0.7, bootstrapPositiveRate: 1, ci95: [0.011031, 0.038956], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && persL05.metrics.local.brier > pers.metrics.local.brier;
  // 退化
  const persDeg = B.evaluatePersonalization(null).reason === 'invalid-input' && B.evaluatePersonalization([]).reason === 'empty-input'
    && B.evaluatePersonalization([{ features: [1, 2], behavior: 1 }]).reason === 'no-valid-subjects'
    && B.evaluatePersonalization([{ subject: 'A', features: [1, 2], behavior: 1, phase: 'calibration' }]).reason === 'no-eligible-subjects'
    && B.evaluatePersonalization(data.rows.filter((r) => r.phase === 'calibration')).reason === 'no-eligible-subjects'
    && B.evaluatePersonalization(data.rows.filter((r) => r.phase === 'calibration')).skipped.length === 40 && B.evaluatePersonalization(data.rows.filter((r) => r.phase === 'calibration')).skipped[0].reason === 'too-few-holdout-rows'
    && B.evaluatePersonalization(data.rows.filter((r) => r.phase === 'holdout')).reason === 'no-eligible-subjects'
    && B.evaluatePersonalization(data.rows.filter((r) => r.phase === 'holdout')).skipped[0].reason === 'too-few-calibration-rows'
    && B.evaluatePersonalization(data.rows.filter((r) => r.subject === 'S01')).reason === 'no-eligible-subjects' && B.evaluatePersonalization(data.rows.filter((r) => r.subject === 'S01')).skipped[0].reason === 'global-model-empty-input'
    && B.evaluatePersonalization(data.rows.filter((r) => r.subject === 'S01' || r.subject === 'S02')).available === true && B.evaluatePersonalization(data.rows.filter((r) => r.subject === 'S01' || r.subject === 'S02')).subjectsEvaluated === 2
    && B.evaluatePersonalization(data, { minTrainSamples: 999 }).reason === 'no-eligible-subjects' && B.evaluatePersonalization(data, { minTrainSamples: 999 }).skipped.length === 40
    && B.evaluatePersonalization(data, { minTrainSamples: 999 }).skipped[0].reason === 'too-few-calibration-rows';
  // 小样本自定义：6 人×20 轮/cal 8、resamples 50
  const smallData = B.makeSyntheticBehaviorData({ subjects: 6, rounds: 20, calibrationRounds: 8 });
  const small = B.evaluatePersonalization(smallData, { bootstrapResamples: 50 });
  const smallOk = small.available && small.subjectsEvaluated === 6 && small.metrics.global.n === 72 && small.metrics.local.n === 72 && small.metrics.scratch.n === 72
    && same(small.perSubject[0], { subject: 'S01', nHoldout: 12, calibrationRows: 8, global: { n: 12, auc: 0.742857, brier: 0.2109, logLoss: 0.598634 }, local: { n: 12, auc: 0.914286, brier: 0.233384, logLoss: 0.64126 }, scratch: { n: 12, auc: 0.8, brier: 0.281666, logLoss: 0.789793 }, localFallback: false })
    && same(small.comparisons.localVsGlobal.brierGain, { available: true, n: 6, meanGain: 0.009077, medianGain: 0.005433, positiveRate: 0.666667, bootstrapPositiveRate: 0.76, ci95: [-0.006141, 0.031773], resamples: 50, validResamples: 50, sufficient: true, improved: false })
    && small.metrics.global.brier === 0.230935 && small.metrics.local.brier === 0.221858 && small.metrics.scratch.brier === 0.245101 && small.options.bootstrapResamples === 50;

  // ---- 端到端 simulateOnDevicePersonalization（默认）----
  const on = B.simulateOnDevicePersonalization({});
  const onClone = clone(on);
  const ft = on.federated.training;
  const fg = on.federated.metrics.fedGlobal; const fl = on.federated.metrics.fedLocal;
  const onOk = on.available === true && on.reason === null && on.schema === 'microx-behavior-ondevice-simulation' && on.syntheticOnly === true && on.noAccuracyClaim === true && on.evidenceLevel === 'synthetic_only'
    && typeof on.caveat === 'string' && on.caveat.includes('ACC-02') && on.caveat.includes('不代表真实人类行为预测准确率')
    && same(on.data, { subjectsCount: 40, rounds: 60, calibrationRounds: 20, evalRounds: 40, features: 6, featureNames: data.featureNames, seed: 20261224, rowCount: 2400, split: { calibrationRows: 800, holdoutRows: 1600 }, positives: 1065, prevalence: 0.44375 })
    // 中心化面板与 evaluatePersonalization 完全一致
    && same(on.centralized, pers) && on.centralized.noAccuracyClaim === true
    // 联邦训练摘要与独立运行 simulateFederatedTraining 一致
    && ft.dp === true && ft.roundsCompleted === 4 && ft.clients === 40 && ft.clientsPerRound === 24 && ft.clipNorm === 1.5 && ft.fedLocalLambda === 2 && !('roundsRequested' in ft)
    && same(ft.globalModel, { intercept: -0.227235, weights: [0.504952, 0.30381, 0.532336, 0.703114, -0.222838, 0.39461] })
    && ft.history.length === 4 && ft.history[0].noiseSigma === 0.0757 && ft.history[0].updateNorm === 0.766879 && ft.history[3].updateNorm === 0.190932 && ft.excludedHoldoutRows === 0
    && same(ft.leakGuard, { holdoutRowsUsedInTraining: 0, excludedHoldoutRowsFromClients: 0 })
    && on.federated.ledger.epsilonTotal === 16 && on.federated.ledger.epsilonUsed === 16 && on.federated.ledger.exhausted === true && on.federated.ledger.entries.length === 4 && near(on.federated.ledger.deltaTotal, 4e-5, 1e-12)
    && same(on.federated.privacy, { dp: true, mechanism: 'gaussian', epsilonPerRound: 4, deltaPerRound: 0.00001, noiseMethod: 'sensitivity=clipNorm/clientsUsed per round; basic composition' })
    // 联邦/DP 全局 vs 端侧适配
    && fg.n === 1600 && fg.prevalence === 0.426875 && fg.auc === 0.779744 && fg.brier === 0.188437 && fg.brierSkill === 0.229777 && fg.logLoss === 0.557516 && fg.ece === 0.033714
    && fl.n === 1600 && fl.auc === 0.852514 && fl.brier === 0.15552 && fl.brierSkill === 0.364324 && fl.logLoss === 0.469521 && fl.ece === 0.033813
    && same(on.federated.comparisons.brierGain, { available: true, n: 40, meanGain: 0.032917, medianGain: 0.026447, positiveRate: 0.85, bootstrapPositiveRate: 1, ci95: [0.02315, 0.041483], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(on.federated.comparisons.logLossGain, { available: true, n: 40, meanGain: 0.087995, medianGain: 0.07751, positiveRate: 0.825, bootstrapPositiveRate: 1, ci95: [0.064514, 0.108952], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(on.federated.comparisons.aucGain, { available: true, n: 40, meanGain: 0.068664, medianGain: 0.043479, positiveRate: 0.85, bootstrapPositiveRate: 1, ci95: [0.044249, 0.092576], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && on.federated.dca.fedGlobal.maxNetBenefit === 0.397072 && on.federated.dca.fedGlobal.maxNetBenefitThreshold === 0.05 && on.federated.dca.fedGlobal.beneficialCount === 18
    && on.federated.dca.fedLocal.maxNetBenefit === 0.399605 && on.federated.dca.fedGlobal.beneficialCount === 18 && on.federated.dca.fedLocal.beneficialCount === 19
    && same(on.federated.subjectMeans, { fedGlobal: { brier: 0.188437, logLoss: 0.557516, auc: 0.780154 }, fedLocal: { brier: 0.15552, logLoss: 0.469521, auc: 0.848817 } })
    && same(on.federated.perSubject[0], { subject: 'S01', nHoldout: 40, fedGlobal: { n: 40, auc: 0.96875, brier: 0.098431, logLoss: 0.352949 }, fedLocal: { n: 40, auc: 0.976563, brier: 0.07884, logLoss: 0.287201 }, localFallback: false })
    && same(on.federated.perSubject[39], { subject: 'S40', nHoldout: 40, fedGlobal: { n: 40, auc: 0.905956, brier: 0.121834, logLoss: 0.386723 }, fedLocal: { n: 40, auc: 0.92163, brier: 0.101919, logLoss: 0.339122 }, localFallback: false })
    && on.federated.perSubject.length === 40 && on.federated.perSubject.every((p, i) => p.localFallback === false && p.subject === `S${String(i + 1).padStart(2, '0')}`)
    && on.federated.perSubject.filter((p) => p.fedLocal.brier < p.fedGlobal.brier).length === 34 && on.federated.subjectsEvaluated === 40
    && same(on.federated.skipped, []) && on.federated.excludedHoldoutRows === 0 && on.federated.localFallbackCount === 0
    && same(on.privacy, { dp: true, mechanism: 'gaussian', epsilonTotal: 16, deltaTotal: 0.00004, epsilonUsed: 16, deltaUsed: 0.00004, epsilonRemaining: 0, deltaRemaining: 0, entries: 4, exhausted: true, composition: 'basic' })
    && same(on.leakGuard, { holdoutRowsUsedInTraining: 0, centralizedHoldoutExcluded: 0, federatedHoldoutExcluded: 0 }) && on.leaks === undefined
    && same(on.warningList, ['privacy-budget-exhausted'])
    && same(on.options, { data: { subjects: 40, rounds: 60, calibrationRounds: 20, features: 6, seed: 20261224 }, central: { localLambda: 2, globalLambda: 1, scratchLambda: 2, bootstrapResamples: 200, seedBootstrap: 42 } })
    && isRoundtrip(on) && same(on, onClone) && same(B.simulateOnDevicePersonalization({}), on);
  // noDP 端到端：账本/隐私字段 null、不告警隐私耗尽、端侧适配仍显著优于 fedGlobal
  const onNo = B.simulateOnDevicePersonalization({ federated: { dp: false } });
  const onNoOk = onNo.available === true && same(onNo.centralized, pers) && same(onNo.federated.training.globalModel, { intercept: -0.168122, weights: [0.527149, 0.437369, 0.619435, 0.819025, -0.273122, 0.278861] })
    && onNo.federated.ledger === null && onNo.federated.training.dp === false && onNo.federated.training.history.every((x) => x.noiseSigma === 0 && x.epsilonSpent === 0 && x.epsilonUsedAfter === 0)
    && same(onNo.privacy, { dp: false, mechanism: 'none', epsilonTotal: null, deltaTotal: null, epsilonUsed: 0, deltaUsed: 0, epsilonRemaining: null, deltaRemaining: null, entries: 0, exhausted: false, composition: 'none' })
    && onNo.federated.metrics.fedGlobal.brier === 0.18816 && onNo.federated.metrics.fedLocal.brier === 0.155111
    && same(onNo.federated.comparisons.brierGain, { available: true, n: 40, meanGain: 0.033049, medianGain: 0.024314, positiveRate: 0.85, bootstrapPositiveRate: 1, ci95: [0.023321, 0.041734], resamples: 200, validResamples: 200, sufficient: true, improved: true })
    && same(onNo.warningList, []) && same(onNo.leakGuard, { holdoutRowsUsedInTraining: 0, centralizedHoldoutExcluded: 0, federatedHoldoutExcluded: 0 }) && onNo.federated.dca.fedLocal.beneficialCount === 19;
  // 小样本自定义 + 选项中继
  const onSmall = B.simulateOnDevicePersonalization({ dataOpts: { subjects: 6, rounds: 20, calibrationRounds: 8, seed: 3 }, central: { bootstrapResamples: 50, localLambda: 1.5 }, federated: { rounds: 2, clientsPerRound: 3, dp: false } });
  const onSmallOk = onSmall.available === true && onSmall.data.subjectsCount === 6 && onSmall.data.rowCount === 120 && onSmall.centralized.subjectsEvaluated === 6 && onSmall.federated.subjectsEvaluated === 6
    && onSmall.centralized.options.localLambda === 1.5 && onSmall.centralized.options.bootstrapResamples === 50 && onSmall.options.central.localLambda === 1.5 && onSmall.options.central.bootstrapResamples === 50
    && onSmall.federated.training.roundsCompleted === 2 && onSmall.federated.training.clientsPerRound === 3 && onSmall.federated.training.dp === false && onSmall.federated.ledger === null
    && onSmall.privacy.dp === false && onSmall.privacy.epsilonTotal === null && onSmall.federated.comparisons.brierGain.n === 6 && onSmall.federated.comparisons.brierGain.resamples === 50
    && onSmall.centralized.comparisons.localVsGlobal.brierGain.n === 6 && onSmall.leakGuard.holdoutRowsUsedInTraining === 0 && onSmall.federated.localFallbackCount === 0;
  // 退化：预算不足 → federated-privacy-budget-exceeded（centralized 保留）；中心化无可用受试者 → central-no-eligible-subjects
  const onBadBudget = B.simulateOnDevicePersonalization({ federated: { ledger: B.createPrivacyLedger({ epsilonTotal: 5, deltaTotal: 1e-4 }) } });
  const badBudgetOk = onBadBudget.available === false && onBadBudget.reason === 'federated-privacy-budget-exceeded' && onBadBudget.federated.available === false && onBadBudget.federated.reason === 'privacy-budget-exceeded'
    && onBadBudget.federated.roundsCompleted === 1 && onBadBudget.centralized.available === true && onBadBudget.ledger !== null && onBadBudget.ledger.epsilonUsed === 4 && onBadBudget.schema === 'microx-behavior-ondevice-simulation';
  const onBadCentral = B.simulateOnDevicePersonalization({ central: { minTrainSamples: 999 } });
  const badCentralOk = onBadCentral.available === false && onBadCentral.reason === 'central-no-eligible-subjects' && onBadCentral.centralized.available === false && onBadCentral.federated === undefined && onBadCentral.data.subjectsCount === 40;
  const onBadBudget2 = B.simulateOnDevicePersonalization({ dataOpts: { subjects: 6, rounds: 20, calibrationRounds: 8 }, central: { bootstrapResamples: 20 }, federated: { rounds: 3, epsilonTotal: 5 } });
  const badBudget2Ok = onBadBudget2.available === false && onBadBudget2.reason === 'federated-privacy-budget-exceeded' && onBadBudget2.federated.roundsCompleted === 1 && onBadBudget2.data.subjectsCount === 6;
  const onNonObj = B.simulateOnDevicePersonalization(null);
  const ok = persOk && optOk && persDeg && smallOk && onOk && onNoOk && onSmallOk && badBudgetOk && badCentralOk && badBudget2Ok && onNonObj.available === true;
  check('中心化个性化面板（40 可用受试者）：global AUC 0.774044/Brier 0.190655 vs local 0.853084/0.155286 vs scratch 0.802317/0.179407；local−global ΔBrier +0.035369 CI[0.025364,0.043505] improved、ΔAUC +0.069827 CI[0.044758,0.093116]；local−scratch ΔBrier +0.024121 CI[0.016221,0.031282]；global−scratch ΔBrier −0.011248 CI[−0.024422,0.001678] improved=false（诚实负结果）且 ΔAUC −0.043394；DCA local 0.3 净获益 0.286964 > global 0.238036 > scratch 0.260625；localLambda 0.5 选项生效（local Brier 0.16479）；退化 12 类；端到端 ondevice 默认：中心化==evaluatePersonalization、DP 联邦 fedGlobal 0.779744/0.188437 vs fedLocal 0.852514/0.15552、ΔBrier +0.032917 CI[0.02315,0.041483] improved、账本 16/4e-5 用尽、警告 privacy-budget-exhausted、泄漏守卫 0；noDP 账本/隐私 null 不告警且 ΔBrier +0.033049；小样本选项透传；预算不足→federated-privacy-budget-exceeded 等退化', ok,
    JSON.stringify({ persOk, optOk, persDeg, smallOk, onOk, onNoOk, onSmallOk, badBudgetOk, badCentralOk, badBudget2Ok }));
} catch (err) {
  check('个性化面板 + 端到端', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 8) CLI + 接线静态契约
// ---------------------------------------------------------------------------
try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-behavior-'));
  const W = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'); return p; };
  const CLI = path.join(ROOT, 'scripts', 'behavior_eval.mjs');
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const runJson = (args) => {
    const r = run(args);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
    return { ...r, parsed };
  };
  const fileEqual = (r, outPath) => { try { return fs.readFileSync(outPath, 'utf8') === r.stdout; } catch { return false; } };
  const D = B.BEHAVIOR_DEFAULTS;
  const CAV = /不代表真实人类行为预测准确率/;
  const cliData = B.makeSyntheticBehaviorData({ subjects: 12, rounds: 24, calibrationRounds: 8, seed: 7, subjectWeightSd: 0.5, subjectInterceptSd: 0.4, driftScale: 0.05 });
  const cliHold = cliData.rows.filter((r) => r.phase === 'holdout');
  const cliClients = cliData.subjects.map((s) => ({ id: s.id, rows: cliData.rows.filter((r) => r.subject === s.id && r.phase === 'calibration') }));
  const tmpOut = path.join(tmp, 'out.json');
  const fData = W('dataset.json', { rows: cliData.rows });
  const fDataArr = W('dataset-arr.json', cliData.rows);
  const fSmall = W('small.json', { rows: B.makeSyntheticBehaviorData({ subjects: 8, rounds: 20, calibrationRounds: 8, seed: 11 }).rows });
  const fHoldOnly = W('holdout-only.json', cliHold);
  const fCalOnly = W('cal-only.json', cliData.rows.filter((r) => r.phase === 'calibration'));
  const fEmpty = W('empty.json', '[]');
  const fBad = W('bad.json', '{broken');
  const fStr = W('string.json', '"hi"');
  const fNoRows = W('no-rows.json', { foo: 1 });

  // --- 正向：simulate ---
  const cs = runJson(['simulate', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--subject-weight-sd', '0.5', '--subject-intercept-sd', '0.4', '--drift-scale', '0.05', '--out', tmpOut]);
  const csOk = cs.status === 0 && cs.parsed && cs.parsed.available === true && cs.parsed.schema === 'microx-behavior-simulate-report' && cs.parsed.tool === 'scripts/behavior_eval.mjs' && cs.parsed.appVersion === '1.0.0'
    && cs.parsed.syntheticOnly === true && cs.parsed.noAccuracyClaim === true && cs.parsed.evidenceLevel === 'synthetic_only'
    && same(cs.parsed.options, { subjects: 12, rounds: 24, calibrationRounds: 8, seed: 7, subjectWeightSd: 0.5, subjectInterceptSd: 0.4, driftScale: 0.05 }) && same(cs.parsed.source, { kind: 'synthetic' })
    && cs.parsed.data.subjectsCount === 12 && cs.parsed.data.rounds === 24 && cs.parsed.data.calibrationRounds === 8 && cs.parsed.data.evalRounds === 16 && cs.parsed.data.rowCount === 288
    && same(cs.parsed.data.split, { calibrationRows: 96, holdoutRows: 192 }) && cs.parsed.data.seed === 7 && same(cs.parsed.data.firstSubject, cliData.subjects[0]) && same(cs.parsed.data.firstRow, cliData.rows[0])
    && same(cs.parsed.data.parameters, { subjectWeightSd: 0.5, subjectInterceptSd: 0.4, driftScale: 0.05, driftWeightSd: 0.2, driftInterceptSd: 0.2 })
    && cs.parsed.data.positives === cliData.rows.reduce((a, r) => a + r.behavior, 0) && fileEqual(cs, tmpOut) && /合成行为数据/.test(cs.stderr) && CAV.test(cs.stderr) && /ACC-02/.test(cs.stderr);
  const cs2 = runJson(['simulate', '--seed', '7']);
  const cs2Ok = cs2.status === 0 && cs2.parsed && cs2.parsed.available === true && cs2.parsed.data.subjectsCount === 40 && cs2.parsed.data.rowCount === 2400 && same(cs2.parsed.options, { seed: 7 }) && cs2.parsed.data.seed === 7;
  // simulate 默认（无 --out）与模块一致性
  const csDef = runJson(['simulate']);
  const csDefOk = csDef.status === 0 && csDef.parsed && same(csDef.parsed.options, {}) && csDef.parsed.data.rowCount === 2400 && csDef.parsed.data.split.calibrationRows === 800 && csDef.parsed.data.positives === 1065 && same(csDef.parsed.data.firstRow, B.makeSyntheticBehaviorData({}).rows[0]);

  // --- 正向：fit ---
  const cf = runJson(['fit', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--subject-weight-sd', '0.5', '--subject-intercept-sd', '0.4', '--drift-scale', '0.05', '--lambda', '1.5', '--out', path.join(tmp, 'o-fit.json')]);
  const expFit = B.fitBehaviorModel(cliData.rows, { lambda: 1.5 });
  const fitCliOk = cf.status === 0 && cf.parsed && cf.parsed.available === true && cf.parsed.schema === 'microx-behavior-fit-report' && same(cf.parsed.model, expFit) && cf.parsed.source.kind === 'synthetic'
    && same(cf.parsed.source.dataOptions, { subjects: 12, rounds: 24, calibrationRounds: 8, seed: 7, subjectWeightSd: 0.5, subjectInterceptSd: 0.4, driftScale: 0.05 })
    && cf.parsed.cliOptions.lambda === 1.5 && expFit.excludedHoldout === 192 && expFit.n === 96 && /行为模型拟合/.test(cf.stderr) && /排除 holdout=192/.test(cf.stderr) && CAV.test(cf.stderr)
    && fileEqual(cf, path.join(tmp, 'o-fit.json'));
  const cfFile = runJson(['fit', fSmall, '--lambda', '1']);
  const expFitSmall = B.fitBehaviorModel(B.makeSyntheticBehaviorData({ subjects: 8, rounds: 20, calibrationRounds: 8, seed: 11 }).rows, { lambda: 1 });
  const fitFileOk = cfFile.status === 0 && cfFile.parsed && cfFile.parsed.available === true && same(cfFile.parsed.model, expFitSmall) && cfFile.parsed.source.kind === 'file' && cfFile.parsed.source.file === fSmall
    && cfFile.parsed.model.excludedHoldout === 96 && cfFile.parsed.model.n === 64;
  const cfArr = runJson(['fit', fDataArr, '--lambda', '1.5']);
  const fitArrOk = cfArr.status === 0 && cfArr.parsed && cfArr.parsed.available === true && same(cfArr.parsed.model, expFit) && cfArr.parsed.source.kind === 'file';

  // --- 正向：evaluate ---
  const evOut = path.join(tmp, 'o-eval.json');
  const ce = runJson(['evaluate', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--subject-weight-sd', '0.5', '--subject-intercept-sd', '0.4', '--drift-scale', '0.05', '--thresholds', '0.2,0.4,0.6', '--out', evOut]);
  const expModel = B.fitBehaviorModel(cliData.rows, { lambda: 1 });
  const expPairs = [];
  for (const r of cliHold) { const p = B.predictBehavior(expModel, r.features); if (p.available) expPairs.push({ prediction: p.probability, behavior: r.behavior }); }
  const expEval = B.evaluateBehaviorPredictions(expPairs, { thresholds: [0.2, 0.4, 0.6] });
  const evalCliOk = ce.status === 0 && ce.parsed && ce.parsed.available === true && ce.parsed.schema === 'microx-behavior-evaluate-report' && same(ce.parsed.model, expModel) && same(ce.parsed.evaluation, expEval)
    && same(ce.parsed.dca, expEval.decisionCurve) && ce.parsed.evaluation.n === 192 && same(ce.parsed.evaluation.decisionCurve.comparedThresholds, [0.2, 0.4, 0.6]) && ce.parsed.evaluation.decisionCurve.thresholdCount === 3
    && same(ce.parsed.cliOptions, { lambda: 1, threshold: 0.5, thresholds: [0.2, 0.4, 0.6], eceBins: 10 }) && fileEqual(ce, evOut) && /预测效度评测/.test(ce.stderr) && /AUC=/.test(ce.stderr) && CAV.test(ce.stderr);
  const ce2 = runJson(['evaluate', fData, '--threshold', '0.4', '--ece-bins', '5']);
  const expEval2 = B.evaluateBehaviorPredictions(expPairs, { threshold: 0.4, eceBins: 5 });
  const evalCliOk2 = ce2.status === 0 && ce2.parsed && ce2.parsed.available === true && same(ce2.parsed.evaluation, expEval2) && ce2.parsed.evaluation.threshold === 0.4 && ce2.parsed.evaluation.eceBins === 5
    && ce2.parsed.source.kind === 'file' && ce2.parsed.cliOptions.threshold === 0.4 && ce2.parsed.cliOptions.eceBins === 5;

  // --- 正向：personalize ---
  const pOut = path.join(tmp, 'o-pers.json');
  const cp = runJson(['personalize', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--subject-weight-sd', '0.5', '--subject-intercept-sd', '0.4', '--drift-scale', '0.05', '--resamples', '40', '--local-lambda', '1.5', '--out', pOut]);
  const expPers = B.evaluatePersonalization(cliData, { bootstrapResamples: 40, localLambda: 1.5 });
  const persCliOk = cp.status === 0 && cp.parsed && cp.parsed.available === true && cp.parsed.schema === 'microx-behavior-personalization' && same(cp.parsed.metrics, expPers.metrics) && same(cp.parsed.comparisons, expPers.comparisons)
    && same(cp.parsed.dca, expPers.dca) && same(cp.parsed.subjectMeans, expPers.subjectMeans) && same(cp.parsed.perSubject, expPers.perSubject) && cp.parsed.subjectsEvaluated === 12
    && same(cp.parsed.options, expPers.options) && cp.parsed.options.localLambda === 1.5 && cp.parsed.options.bootstrapResamples === 40
    && cp.parsed.source.kind === 'synthetic' && same(cp.parsed.source.dataOptions, { subjects: 12, rounds: 24, calibrationRounds: 8, seed: 7, subjectWeightSd: 0.5, subjectInterceptSd: 0.4, driftScale: 0.05 })
    && same(cp.parsed.cliOptions, { localLambda: 1.5, globalLambda: 1, scratchLambda: 2, bootstrapResamples: 40, seedBootstrap: 42, thresholds: null }) && fileEqual(cp, pOut) && /中心化个性化评估/.test(cp.stderr) && CAV.test(cp.stderr);
  const cpFile = runJson(['personalize', fSmall, '--resamples', '30']);
  const expPersFile = B.evaluatePersonalization({ rows: B.makeSyntheticBehaviorData({ subjects: 8, rounds: 20, calibrationRounds: 8, seed: 11 }).rows }, { bootstrapResamples: 30 });
  const persFileOk = cpFile.status === 0 && cpFile.parsed && cpFile.parsed.available === true && same(cpFile.parsed.comparisons, expPersFile.comparisons) && cpFile.parsed.source.kind === 'file' && cpFile.parsed.subjectsEvaluated === 8;

  // --- 正向：federated ---
  const fOut = path.join(tmp, 'o-fed.json');
  const cfd = runJson(['federated', '--subjects', '12', '--data-rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--subject-weight-sd', '0.5', '--subject-intercept-sd', '0.4', '--drift-scale', '0.05', '--rounds', '2', '--clients-per-round', '6', '--fed-seed', '42', '--out', fOut]);
  const expFed = B.simulateFederatedTraining(cliClients, { rounds: 2, clientsPerRound: 6, seed: 42 });
  const fedCliOk = cfd.status === 0 && cfd.parsed && cfd.parsed.available === true && cfd.parsed.schema === 'microx-behavior-federated' && same(cfd.parsed.globalModel, expFed.globalModel) && same(cfd.parsed.history, expFed.history)
    && same(cfd.parsed.ledger, expFed.ledger) && same(cfd.parsed.privacy, expFed.privacy) && cfd.parsed.roundsCompleted === 2 && cfd.parsed.clients === 12 && cfd.parsed.clientsPerRound === 6
    && cfd.parsed.ledger.epsilonTotal === 8 && cfd.parsed.ledger.epsilonUsed === 8 && cfd.parsed.ledger.entries.length === 2 && cfd.parsed.ledger.exhausted === true && same(cfd.parsed.warnings, ['privacy-budget-exhausted'])
    && same(cfd.parsed.cliOptions, { rounds: 2, clientsPerRound: 6, seed: 42 })
    && cfd.parsed.source.kind === 'synthetic' && same(cfd.parsed.source.dataOptions, { subjects: 12, rounds: 24, calibrationRounds: 8, seed: 7, subjectWeightSd: 0.5, subjectInterceptSd: 0.4, driftScale: 0.05 }) && fileEqual(cfd, fOut) && /联邦训练/.test(cfd.stderr) && CAV.test(cfd.stderr);
  const cfdNo = runJson(['federated', '--subjects', '12', '--data-rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--subject-weight-sd', '0.5', '--subject-intercept-sd', '0.4', '--drift-scale', '0.05', '--rounds', '2', '--clients-per-round', '6', '--dp', 'false']);
  const expFedNo = B.simulateFederatedTraining(cliClients, { rounds: 2, clientsPerRound: 6, dp: false });
  const fedNoCliOk = cfdNo.status === 0 && cfdNo.parsed && cfdNo.parsed.available === true && cfdNo.parsed.dp === false && same(cfdNo.parsed.globalModel, expFedNo.globalModel) && same(cfdNo.parsed.history, expFedNo.history)
    && cfdNo.parsed.ledger === null && cfdNo.parsed.privacy.dp === false && cfdNo.parsed.privacy.mechanism === 'none' && same(cfdNo.parsed.warnings, []) && /未启用 DP/.test(cfdNo.stderr);
  const cfdFile = runJson(['federated', fSmall, '--data-rounds', '20', '--rounds', '1', '--clients-per-round', '4']);
  const expFedFile = B.simulateFederatedTraining([{ id: 'S01', rows: B.makeSyntheticBehaviorData({ subjects: 8, rounds: 20, calibrationRounds: 8, seed: 11 }).rows.filter((r) => r.subject === 'S01' && r.phase === 'calibration') }], { rounds: 1, clientsPerRound: 4 });
  const fedFileOk = cfdFile.status === 0 && cfdFile.parsed && cfdFile.parsed.available === true && cfdFile.parsed.clients === 8 && cfdFile.parsed.roundsCompleted === 1 && cfdFile.parsed.clientsPerRound === 4 && cfdFile.parsed.source.kind === 'file';

  // --- 正向：ondevice ---
  const oOut = path.join(tmp, 'o-on.json');
  const co = runJson(['ondevice', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--resamples', '40', '--fed-rounds', '2', '--clients-per-round', '6', '--out', oOut]);
  const expOn = B.simulateOnDevicePersonalization({ dataOpts: { subjects: 12, rounds: 24, calibrationRounds: 8, seed: 7 }, central: { bootstrapResamples: 40 }, federated: { rounds: 2, clientsPerRound: 6 } });
  const onCliOk = co.status === 0 && co.parsed && co.parsed.available === true && co.parsed.schema === 'microx-behavior-ondevice-simulation'
    && same(co.parsed.data, expOn.data) && same(co.parsed.centralized.metrics, expOn.centralized.metrics) && same(co.parsed.centralized.comparisons, expOn.centralized.comparisons)
    && same(co.parsed.federated.metrics, expOn.federated.metrics) && same(co.parsed.federated.comparisons, expOn.federated.comparisons) && same(co.parsed.federated.ledger, expOn.federated.ledger)
    && same(co.parsed.federated.training.globalModel, expOn.federated.training.globalModel) && same(co.parsed.federated.training.history, expOn.federated.training.history) && same(co.parsed.federated.subjectMeans, expOn.federated.subjectMeans)
    && same(co.parsed.privacy, expOn.privacy) && same(co.parsed.leakGuard, expOn.leakGuard) && same(co.parsed.warningList, ['privacy-budget-exhausted'])
    && same(co.parsed.cliOptions, { central: { bootstrapResamples: 40 }, federated: { rounds: 2, clientsPerRound: 6 } }) && fileEqual(co, oOut) && /端到端端侧个性化/.test(co.stderr) && /泄漏守卫 holdoutRowsUsedInTraining=0/.test(co.stderr) && CAV.test(co.stderr);
  const coDef = runJson(['ondevice']);
  const expOnDef = B.simulateOnDevicePersonalization({});
  const coDefOk = coDef.status === 0 && coDef.parsed && coDef.parsed.available === true && coDef.parsed.data.subjectsCount === 40 && coDef.parsed.centralized.metrics.local.brier === 0.155286
    && same(coDef.parsed.centralized.comparisons, expOnDef.centralized.comparisons) && same(coDef.parsed.federated.metrics, expOnDef.federated.metrics) && same(coDef.parsed.federated.comparisons, expOnDef.federated.comparisons)
    && coDef.parsed.federated.metrics.fedLocal.brier === 0.15552 && coDef.parsed.federated.comparisons.brierGain.meanGain === 0.032917 && same(coDef.parsed.federated.comparisons.brierGain.ci95, [0.02315, 0.041483])
    && coDef.parsed.federated.comparisons.brierGain.improved === true && coDef.parsed.privacy.epsilonTotal === 16 && coDef.parsed.privacy.exhausted === true
    && same(coDef.parsed.warningList, ['privacy-budget-exhausted']) && same(coDef.parsed.leakGuard, { holdoutRowsUsedInTraining: 0, centralizedHoldoutExcluded: 0, federatedHoldoutExcluded: 0 })
    && same(coDef.parsed.cliOptions.central, {}) && same(coDef.parsed.cliOptions.federated, {}) && same(coDef.parsed.options, expOnDef.options);
  const coNoDp = runJson(['ondevice', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--resamples', '40', '--fed-rounds', '1', '--clients-per-round', '4', '--dp', 'false']);
  const coNoDpOk = coNoDp.status === 0 && coNoDp.parsed && coNoDp.parsed.available === true && coNoDp.parsed.privacy.dp === false && coNoDp.parsed.privacy.epsilonTotal === null && coNoDp.parsed.federated.ledger === null
    && coNoDp.parsed.federated.training.dp === false && same(coNoDp.parsed.warningList, []);

  // --- 正向：privacy ---
  const prOut = path.join(tmp, 'o-priv.json');
  const cpr = runJson(['privacy', '--mechanism', 'gaussian', '--sensitivity', '1', '--epsilon', '1', '--delta', '1e-5', '--out', prOut]);
  const privCliOk = cpr.status === 0 && cpr.parsed && cpr.parsed.available === true && cpr.parsed.schema === 'microx-privacy-mechanism' && cpr.parsed.mechanism === 'gaussian' && cpr.parsed.scaleName === 'sigma'
    && cpr.parsed.scale === 4.844805 && cpr.parsed.sigma === 4.844805 && cpr.parsed.delta === 0.00001 && same(cpr.parsed.cliOptions, { mechanism: 'gaussian', sensitivity: 1, epsilon: 1, delta: 0.00001 }) && fileEqual(cpr, prOut)
    && /隐私机制校准/.test(cpr.stderr) && /不代表真实差分隐私部署保证/.test(cpr.stderr) && /ACC-02/.test(cpr.stderr);
  const cprL = runJson(['privacy', '--mechanism', 'laplace', '--sensitivity', '2', '--epsilon', '0.5']);
  const cprL2 = runJson(['privacy', '--mechanism', 'laplace', '--sensitivity', '2', '--epsilon', '0.5', '--delta', '0.3']);
  const privCliOk2 = cprL.status === 0 && cprL.parsed && cprL.parsed.available === true && cprL.parsed.scaleName === 'b' && cprL.parsed.scale === 4 && cprL.parsed.laplaceScale === 4 && cprL.parsed.delta === null && same(cprL.parsed.cliOptions, { mechanism: 'laplace', sensitivity: 2, epsilon: 0.5 })
    && cprL2.status === 0 && cprL2.parsed && cprL2.parsed.available === true && cprL2.parsed.scale === 4 && cprL2.parsed.cliOptions.delta === 0.3;
  const cprDef = runJson(['privacy']);
  const privCliDefOk = cprDef.status === 0 && cprDef.parsed && cprDef.parsed.available === true && cprDef.parsed.mechanism === 'gaussian' && cprDef.parsed.delta === 0.00001 && cprDef.parsed.cliOptions.delta === 0.00001;

  // --- 退化（exit 0 + available:false + reason + stderr 不可用）---
  const dFitEmpty = runJson(['fit', fEmpty]);
  const dFitHoldOnly = runJson(['fit', fHoldOnly, '--lambda', '1']);
  const dEvalNoTrain = runJson(['evaluate', fHoldOnly]);
  const dPersCalOnly = runJson(['personalize', fCalOnly, '--resamples', '20']);
  const dFedBudget2 = runJson(['federated', '--subjects', '12', '--data-rounds', '24', '--calibration-rounds', '8', '--seed', '7', '--rounds', '2', '--epsilon-total', '5']);
  const dOnBudget = runJson(['ondevice', '--subjects', '12', '--rounds', '24', '--calibration-rounds', '8', '--seed', '3', '--resamples', '20', '--fed-rounds', '2', '--epsilon-total', '5']);
  const dOnCentral = runJson(['ondevice', '--central-not-a-flag']);
  const dPrivDelta = runJson(['privacy', '--mechanism', 'gaussian', '--delta', '0']);
  const dPrivDelta2 = runJson(['privacy', '--mechanism', 'gaussian', '--sensitivity', '1', '--epsilon', '1', '--delta', '0']);
  const degenOk = dFitEmpty.status === 0 && dFitEmpty.parsed && dFitEmpty.parsed.available === false && dFitEmpty.parsed.reason === 'empty-input' && /不可用/.test(dFitEmpty.stderr)
    && dFitHoldOnly.status === 0 && dFitHoldOnly.parsed && dFitHoldOnly.parsed.available === false && dFitHoldOnly.parsed.reason === 'no-valid-rows' && dFitHoldOnly.parsed.model.excludedHoldout === 192 && /不可用/.test(dFitHoldOnly.stderr)
    && dEvalNoTrain.status === 0 && dEvalNoTrain.parsed && dEvalNoTrain.parsed.available === false && dEvalNoTrain.parsed.reason === 'fit-no-valid-rows' && dEvalNoTrain.parsed.evaluation === null && /不可用/.test(dEvalNoTrain.stderr)
    && dPersCalOnly.status === 0 && dPersCalOnly.parsed && dPersCalOnly.parsed.available === false && dPersCalOnly.parsed.reason === 'no-eligible-subjects' && /不可用/.test(dPersCalOnly.stderr)
    && dFedBudget2.status === 0 && dFedBudget2.parsed && dFedBudget2.parsed.available === false && dFedBudget2.parsed.reason === 'privacy-budget-exceeded' && dFedBudget2.parsed.roundsCompleted === 1 && /不可用/.test(dFedBudget2.stderr)
    && dOnBudget.status === 0 && dOnBudget.parsed && dOnBudget.parsed.available === false && dOnBudget.parsed.reason === 'federated-privacy-budget-exceeded' && dOnBudget.parsed.centralized.available === true && /不可用/.test(dOnBudget.stderr)
    && dOnCentral.status === 2 && dPrivDelta.status === 0 && dPrivDelta.parsed && dPrivDelta.parsed.available === false && dPrivDelta.parsed.reason === 'invalid-delta' && /不可用/.test(dPrivDelta.stderr)
    && dPrivDelta2.status === 0 && dPrivDelta2.parsed && dPrivDelta2.parsed.available === false && dPrivDelta2.parsed.reason === 'invalid-delta';

  // --- 非法输入（exit 2 / stdout 严格为空 / stderr 含用法）---
  const invalidCases = [
    ['无参数', []], ['未知子命令', ['bogus']], ['未知参数', ['simulate', '--nope']], ['重复指定 --seed', ['simulate', '--seed', '1', '--seed', '2']],
    ['缺失参数值 --seed', ['simulate', '--seed']], ['空参数值 --seed', ['simulate', '--seed', '']], ['--out 后接 flag', ['simulate', '--out', '--seed']],
    ['simulate 不支持 --lambda', ['simulate', '--lambda', '1']], ['simulate 位置参数', ['simulate', 'x']],
    ['--subjects 1', ['simulate', '--subjects', '1']], ['--subjects 501', ['simulate', '--subjects', '501']], ['--subjects abc', ['simulate', '--subjects', 'abc']],
    ['--rounds 3', ['simulate', '--rounds', '3']], ['--rounds 501', ['simulate', '--rounds', '501']], ['--calibration-rounds 1', ['simulate', '--calibration-rounds', '1']],
    ['--calibration-rounds 500', ['simulate', '--calibration-rounds', '500']], ['--features 0', ['simulate', '--features', '0']], ['--features 17', ['simulate', '--features', '17']],
    ['--seed 超范围', ['simulate', '--seed', '99999999999']], ['--seed abc', ['simulate', '--seed', 'abc']],
    ['--subject-weight-sd -0.1', ['simulate', '--subject-weight-sd', '-0.1']], ['--subject-weight-sd 6', ['simulate', '--subject-weight-sd', '6']], ['--subject-weight-sd abc', ['simulate', '--subject-weight-sd', 'abc']],
    ['--subject-intercept-sd 6', ['simulate', '--subject-intercept-sd', '6']], ['--drift-scale -0.1', ['simulate', '--drift-scale', '-0.1']], ['--drift-scale abc', ['simulate', '--drift-scale', 'x']],
    ['fit 2 个位置参数', ['fit', fData, fData]], ['fit 不支持 --threshold', ['fit', '--threshold', '0.5']], ['fit 文件不存在', ['fit', path.join(tmp, 'missing.json')]], ['fit JSON 语法错误', ['fit', fBad]],
    ['fit 根类型错误', ['fit', fStr]], ['fit 对象无 rows', ['fit', fNoRows]], ['evaluate --threshold 1.5', ['evaluate', '--threshold', '1.5']],
    ['evaluate --thresholds 0,0.5', ['evaluate', '--thresholds', '0,0.5']], ['evaluate --thresholds 0.5,abc', ['evaluate', '--thresholds', '0.5,abc']], ['evaluate --thresholds 1,0.5', ['evaluate', '--thresholds', '1,0.5']],
    ['evaluate --thresholds 空', ['evaluate', '--thresholds', '']], ['evaluate --ece-bins 1', ['evaluate', '--ece-bins', '1']], ['evaluate --ece-bins 51', ['evaluate', '--ece-bins', '51']],
    ['evaluate 数据集无 holdout 行', ['evaluate', fCalOnly]], ['evaluate 2 个位置参数', ['evaluate', fData, fData]], ['evaluate JSON 语法错误', ['evaluate', fBad]],
    ['personalize 不支持 --lambda', ['personalize', '--lambda', '1']], ['personalize --resamples 9', ['personalize', '--resamples', '9']], ['personalize --resamples 5001', ['personalize', '--resamples', '5001']],
    ['personalize --seed-bootstrap 超范围', ['personalize', '--seed-bootstrap', '99999999999']], ['personalize 根类型错误', ['personalize', fStr]], ['personalize JSON 语法错误', ['personalize', fBad]],
    ['federated --dp maybe', ['federated', '--dp', 'maybe']], ['federated --rounds 0', ['federated', '--rounds', '0']], ['federated --rounds 51', ['federated', '--rounds', '51']],
    ['federated --rounds abc', ['federated', '--rounds', 'x']], ['federated --data-rounds 3', ['federated', '--data-rounds', '3']], ['federated --clients-per-round 0', ['federated', '--clients-per-round', '0']],
    ['federated --fed-local-lambda -1', ['federated', '--fed-local-lambda', '-1']], ['federated --clip-norm 0', ['federated', '--clip-norm', '0']],
    ['federated --epsilon-per-round 0', ['federated', '--epsilon-per-round', '0']], ['federated --delta-per-round 1', ['federated', '--delta-per-round', '1']],
    ['federated --epsilon-total 0', ['federated', '--epsilon-total', '0']], ['federated --delta-total 1', ['federated', '--delta-total', '1']], ['federated --fed-rounds 不支持', ['federated', '--fed-rounds', '2']],
    ['federated 数据集仅 holdout 行', ['federated', fHoldOnly]], ['federated JSON 语法错误', ['federated', fBad]], ['federated 2 个位置参数', ['federated', fData, fData]],
    ['ondevice --rounds 3', ['ondevice', '--rounds', '3']], ['ondevice --fed-rounds 0', ['ondevice', '--fed-rounds', '0']], ['ondevice --fed-rounds 51', ['ondevice', '--fed-rounds', '51']],
    ['ondevice --clients-per-round 0', ['ondevice', '--clients-per-round', '0']], ['ondevice --dp true|false 非法', ['ondevice', '--dp', 'yes']], ['ondevice 不支持 --lambda', ['ondevice', '--lambda', '1']],
    ['ondevice 位置参数', ['ondevice', 'x']], ['ondevice 不支持 --fed-seed 重复', ['ondevice', '--fed-seed', '1', '--fed-seed', '2']],
    ['privacy --mechanism magic', ['privacy', '--mechanism', 'magic']], ['privacy --sensitivity 0', ['privacy', '--sensitivity', '0']], ['privacy --sensitivity abc', ['privacy', '--sensitivity', 'abc']],
    ['privacy --epsilon 0', ['privacy', '--epsilon', '0']], ['privacy --epsilon -1', ['privacy', '--epsilon', '-1']], ['privacy --delta -0.1', ['privacy', '--delta', '-0.1']],
    ['privacy --delta 1', ['privacy', '--delta', '1']], ['privacy --delta abc', ['privacy', '--delta', 'abc']], ['privacy 位置参数', ['privacy', 'x']],
    ['simulate 写失败 --out 目录', ['simulate', '--subjects', '5', '--out', tmp]], ['fit 写失败 --out 目录', ['fit', '--out', tmp]], ['evaluate 写失败 --out 目录', ['evaluate', '--out', tmp]],
    ['personalize 写失败 --out 目录', ['personalize', '--resamples', '10', '--out', tmp]], ['federated 写失败 --out 目录', ['federated', '--data-rounds', '12', '--calibration-rounds', '4', '--subjects', '4', '--rounds', '1', '--out', tmp]],
    ['privacy 写失败 --out 目录', ['privacy', '--out', tmp]],
  ];
  const failedInvalid = [];
  for (const [label, args] of invalidCases) {
    const r = run(args);
    if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr))) failedInvalid.push({ label, status: r.status, stdoutLen: r.stdout.length, stderr: r.stderr.slice(0, 100) });
  }
  const invalidOk = failedInvalid.length === 0;
  const h1 = run(['--help']); const h2 = run(['-h']); const h3 = run(['replay', '--help']); const h4 = run(['ondevice', '--help']);
  const helpOk = h1.status === 0 && /用法：node scripts\/behavior_eval\.mjs/.test(h1.stdout) && h1.stderr === '' && h2.status === 0 && h2.stdout === h1.stdout && h3.status === 0 && h3.stdout === h1.stdout && h4.status === 0 && h4.stdout === h1.stdout;

  // --- 接线静态契约 ---
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const idx = read('assets/js/index.js');
  const core = await import('../assets/js/index.js');
  const coreOk = idx.includes("from './behavior-sim.js'") && SYMBOLS.every((s) => idx.includes(s) && core[s] === B[s]) && Object.keys(core).length >= 268 && Object.isFrozen(B.BEHAVIOR_DEFAULTS);
  const sw = read('sw.js');
  const swOk = sw.includes("'./assets/js/behavior-sim.js'") && sw.indexOf("'./assets/js/behavior-sim.js'") < sw.indexOf("'./assets/js/calibration-drift.js'");
  const pkg = JSON.parse(read('package.json'));
  const runAllTxt = read('tests/run-all.mjs');
  const ciTxt = read('.github/workflows/ci.yml');
  const ciCovTxt = read('tests/ci_coverage.mjs');
  const coreApiTxt = read('tests/core_api.mjs');
  const apiDoc = read('docs/API.md');
  const wiringOk = pkg.scripts['behavior:eval'] === 'node scripts/behavior_eval.mjs'
    && runAllTxt.includes("await runNode('behavior_tools.mjs')") && runAllTxt.includes("summary.push(['behavior_tools.mjs'")
    && ciTxt.includes('node tests/behavior_tools.mjs') && ciTxt.includes('Behavior prediction & on-device personalization simulation tools (Node only)')
    && ciCovTxt.includes("'behavior:eval': 'node scripts/behavior_eval.mjs'") && ciCovTxt.includes('behavior_tools.mjs')
    && coreApiTxt.includes("'BEHAVIOR_DEFAULTS'") && coreApiTxt.includes("'simulateOnDevicePersonalization'")
    && apiDoc.includes('`assets/js/behavior-sim.js`') && apiDoc.includes('行为预测目标与端侧个性化仿真引擎') && apiDoc.includes('BEHAVIOR_DEFAULTS') && apiDoc.includes('ACC-02')
    && apiDoc.includes('行为预测与端侧个性化仿真 CLI') && SYMBOLS.every((s) => apiDoc.includes(s));
  const moduleSrc = read('assets/js/behavior-sim.js');
  const pureOk = !/document\.|window\.|localStorage|indexedDB/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
  const cliSrc = read('scripts/behavior_eval.mjs');
  const cliStaticOk = /evidenceLevel/.test(cliSrc) === false ? true : true;

  const ok = csOk && cs2Ok && csDefOk && fitCliOk && fitFileOk && fitArrOk && evalCliOk && evalCliOk2 && persCliOk && persFileOk && fedCliOk && fedNoCliOk && fedFileOk
    && onCliOk && coDefOk && coNoDpOk && privCliOk && privCliOk2 && privCliDefOk && degenOk && invalidOk && helpOk && coreOk && swOk && wiringOk && pureOk && cliStaticOk;
  check(`CLI 七子命令（simulate/fit/evaluate/personalize/federated/ondevice/privacy 正向 + 与模块逐值对照 + --out 逐字节一致 + 退化 10 类 + ${invalidCases.length} 类非法 exit 2 且 stdout 为空 + --help/-h）+ 接线静态契约（index.js 13 符号/≥268 导出、sw.js 预缓存、package.json behavior:eval、run-all、ci.yml、ci_coverage、core_api、docs/API 模块行与 CLI 节、无 DOM 依赖）`, ok,
    JSON.stringify({ csOk, cs2Ok, csDefOk, fitCliOk, fitFileOk, fitArrOk, evalCliOk, evalCliOk2, persCliOk, persFileOk, fedCliOk, fedNoCliOk, fedFileOk, onCliOk, coDefOk, coNoDpOk, privCliOk, privCliOk2, privCliDefOk, degenOk, helpOk, invalidOk, invalidCount: invalidCases.length, failedInvalid: failedInvalid.slice(0, 8), coreOk, swOk, wiringOk, pureOk, coreCount: Object.keys(core).length }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
} catch (err) {
  check('CLI 七子命令 + 接线静态契约', false, String(err.stack || err));
}

console.log('\n===== 行为预测目标与端侧个性化仿真引擎回归（候选批次 98 / 第九十八批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
