/**
 * tests/fusion_tools.mjs — 候选批次 96 / 第九十六批：多模态概率融合引擎离线工具回归
 *
 * 8 项检查：
 *  1) 默认值冻结 + 晚期融合手算（log-linear/linear、权重归一与缺失重标定、先验、零概率 floor、模态包装、退化）；
 *  2) 冲突显式输出（JSD bits、归一化、MAP 一致率、反对权重、low/moderate/high/insufficient、3 模态加权与 4 状态）；
 *  3) 模态可靠性估计（手算 5 样本 Brier/技能/ECE；生成器 40/600 样本排序与权重；非法后验计数；退化）；
 *  4) 中期融合（高斯模型拟合手算均值/方差收缩/权重；对数似然与后验手算；缺失/排除/退化）；
 *  5) 合成潜状态生成器（600 样本摘要/首行快照/确定性/行结构；缺失映射与夹取；自定义状态/模态/温度/噪声；退化）；
 *  6) 指标与消融（fusionMetrics 手算 accuracy/Brier/Brier skill/logLoss/熵/ECE；ablate 手算 full/single/without/unique；退化）；
 *  7) 端到端合成评测（600 行 300/300 校准-评测切分：late 等权校准良好 ECE 0.027163；可靠性加权的过度自信负结果；线性池；中期高斯；
 *     缺失模态不崩且单模态变体跳过计数；温度失校准；退化）；
 *  8) CLI 四子命令正向/退化/--out 逐字节一致/全部非法 exit 2/--help + 接线静态契约。
 *
 * 全部为合成生成模型/合成样本夹具，仅验证融合管线与工具链；不代表真实读心、真实多模态观测分布、真实可靠性排序或真实准确率；
 * 真实数据、真实模态可靠性与外部校准仍待 ACC-02。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as F from '../assets/js/fusion.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, tol = 2e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRoundtrip = (v) => same(v, clone(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pickMetrics = (m) => ({ n: m.n, skipped: m.skipped, accuracy: m.accuracy, brier: m.brier, brierSkill: m.brierSkill, logLoss: m.logLoss, entropyBits: m.entropyBits, ece: m.ece, meanTrueProb: m.meanTrueProb, meanConfidence: m.meanConfidence });

const STATES = ['calm', 'engaged', 'stressed'];
const SIM600 = F.simulateMultimodalFusionData({ samples: 600, seed: 20261224 });
const CAL300 = SIM600.rows.slice(0, 300);
const EVAL300 = SIM600.rows.slice(300);

// ---------------------------------------------------------------------------
// 1) 默认值 + 晚期融合手算
// ---------------------------------------------------------------------------
try {
  const D = F.FUSION_DEFAULTS;
  const frozenOk = Object.isFrozen(D) && Object.isFrozen(D.states) && Object.isFrozen(D.modalities) && Object.isFrozen(D.prior)
    && Object.isFrozen(D.classMeans) && Object.isFrozen(D.classMeans.face) && Object.isFrozen(D.noiseSd) && Object.isFrozen(D.posteriorTemp)
    && same(D.states, ['calm', 'engaged', 'stressed']) && same(D.modalities, ['face', 'voice', 'gaze', 'behavior'])
    && D.mode === 'late' && D.pool === 'log-linear' && D.weightPolicy === 'equal' && D.likelihoodFloor === 0.02 && D.minWeight === 0.01
    && D.maxModalities === 16 && D.minAvailable === 1 && D.conflictLow === 0.15 && D.conflictHigh === 0.4 && D.eceBins === 10
    && D.logLossClip === 1e-9 && D.minReliabilitySamples === 5 && D.minClassSamples === 2 && D.varianceShrinkage === 0.1 && D.varianceFloor === 1e-4
    && D.samples === 600 && D.seed === 20261224 && D.missingRate === 0.1 && D.noiseScale === 1 && D.tempScale === 1
    && near(D.prior[0], 1 / 3) && D.prior.length === 3
    && same(D.classMeans.face, [-1.0, 0.2, 1.0]) && same(D.classMeans.voice, [-0.6, 0.0, 0.6]) && same(D.classMeans.gaze, [-0.45, 0.05, 0.5]) && same(D.classMeans.behavior, [-0.8, 0.05, 0.85])
    && D.noiseSd.face === 0.75 && D.noiseSd.voice === 1.05 && D.noiseSd.gaze === 1.15 && D.noiseSd.behavior === 0.9
    && D.posteriorTemp.face === 1 && D.evidenceLevel === 'synthetic_or_toolchain_only';

  // 手算：等权 2 模态 log-linear（floor 0.02 不触发）→ [0.5, 0.428571, 0.071429]
  const input = { posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2] } };
  const inClone = clone(input);
  const r = F.fuseLate(input, { likelihoodFloor: 0.02 });
  const logOk = r.available && r.schema === 'microx-multimodal-fusion' && r.mode === 'late' && r.pool === 'log-linear'
    && same(r.posterior, [0.5, 0.428571, 0.071429]) && r.map === 'calm' && r.topProb === 0.5 && near(r.margin, 0.071429)
    && near(r.entropyBits, 1.295836) && near(r.normalizedEntropy, 0.817582) && near(r.confidence, 0.182418)
    && r.prior.includes(0.333333) && r.priorIncluded === true && same(r.usedModalities, ['face', 'voice']) && same(r.missingModalities, [])
    && same(r.excludedModalities, []) && same(r.weightsBase, { face: 1, voice: 1 }) && near(r.weightsNorm.face, 0.5) && near(r.weightsNorm.voice, 0.5)
    && r.exponents.face === 1 && r.exponents.voice === 1 && r.exponentScale === 1 && r.effectiveModalities === 2 && r.likelihoodFloor === 0.02
    && r.conflict.level === 'low' && near(r.conflict.conflictBits, 0.193852) && near(r.conflict.normalizedConflict, 0.122307)
    && near(r.conflict.agreement.voteShareForFusedMap, 0.5) && near(r.conflict.agreement.oppositionWeight, 0.5)
    && same(r.conflict.agreement.opposingModalities, ['voice']) && r.warnings.length === 0 && same(input, inClone) && isRoundtrip(r);
  // 线性意见池手算：0.5·p1+0.5·p2（均匀先验）
  const rl = F.fuseLate(input, { pool: 'linear', likelihoodFloor: 0.02 });
  const linOk = rl.available && rl.pool === 'linear' && same(rl.posterior, [0.45, 0.4, 0.15]) && rl.map === 'calm'
    && near(rl.entropyBits, 1.457717) && rl.conflict.level === 'low' && near(rl.conflict.conflictBits, 0.193852);
  // 权重归一 + 缺失跳过 + 零概率 floor：[0.682076,0.266987,0.050937]
  const rw = F.fuseLate({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2], gaze: null, behavior: { available: false } } }, { weights: { face: 0.8, voice: 0.4 }, likelihoodFloor: 0.02 });
  const wOk = rw.available && same(rw.posterior, [0.682076, 0.266987, 0.050937]) && rw.map === 'calm'
    && same(rw.weightsBase, { face: 0.8, voice: 0.4 }) && near(rw.weightsNorm.face, 0.666667) && near(rw.weightsNorm.voice, 0.333333)
    && near(rw.exponents.face, 1.333333) && near(rw.exponents.voice, 0.666667) && near(rw.exponentScale, 1.666667)
    && same(rw.usedModalities, ['face', 'voice']) && same(rw.missingModalities, ['gaze', 'behavior']) && same(rw.excludedModalities, [])
    && near(rw.conflict.agreement.voteShareForFusedMap, 0.666667) && near(rw.conflict.agreement.oppositionWeight, 0.333333)
    && rw.warnings.includes('missing-modality-skipped')
    // 手算核对：α_face=4/3, α_voice=2/3
    && (() => { const p = [Math.pow(0.7, 4 / 3) * Math.pow(0.2, 2 / 3), Math.pow(0.2, 4 / 3) * Math.pow(0.6, 2 / 3), Math.pow(0.1, 4 / 3) * Math.pow(0.2, 2 / 3)]; const s = p[0] + p[1] + p[2]; return near(p[0] / s, rw.posterior[0], 3e-6) && near(p[1] / s, rw.posterior[1], 3e-6) && near(p[2] / s, rw.posterior[2], 3e-6); })();
  // 仅剩 1 个模态：α=1、后验与权重无关、冲突 insufficient
  const rs = F.fuseLate({ posteriors: { face: [0.7, 0.2, 0.1], voice: null } }, { weights: { face: 0.2, voice: 0.9 } });
  const singleOk = rs.available && same(rs.posterior, [0.7, 0.2, 0.1]) && rs.exponents.face === 1 && rs.exponentScale === 5
    && same(rs.usedModalities, ['face']) && rs.conflict.level === 'insufficient' && rs.conflict.conflictBits === 0 && rs.conflict.jsdPairs.length === 0
    && rs.conflict.warnings.includes('single-modality-conflict-unassessed') && rs.warnings.includes('missing-modality-skipped');
  // 零概率 floor：p=[1,0,0], floor 0.02 → [0.961538,0.019231,0.019231]
  const rf = F.fuseLate({ posteriors: { a: [1, 0, 0] } }, { likelihoodFloor: 0.02 });
  const floorOk = rf.available && same(rf.posterior, [0.961538, 0.019231, 0.019231]) && near(rf.entropyBits, 0.273655);
  // 自定义先验：[0.5,0.3,0.2] × [0.7,0.2,0.1] × [0.2,0.6,0.2] → [0.636364,0.327273,0.036364]
  const rp = F.fuseLate({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2] }, prior: [0.5, 0.3, 0.2] });
  const priorOk = rp.available && same(rp.prior, [0.5, 0.3, 0.2]) && same(rp.posterior, [0.636364, 0.327273, 0.036364]) && rp.map === 'calm';
  // modalities 包装 + 条目 reliability 作权重（等价于 weights face 0.8）
  const rm = F.fuseLate({ modalities: { face: { posterior: [0.7, 0.2, 0.1], reliability: 0.8 }, voice: { posterior: [0.2, 0.6, 0.2] } } }, { likelihoodFloor: 0.02 });
  const expWrap = F.fuseLate({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2] } }, { weights: { face: 0.8, voice: 1 }, likelihoodFloor: 0.02 });
  const wrapOk = rm.available && same(rm.posterior, expWrap.posterior) && same(rm.posterior, [0.436605, 0.485968, 0.077427]) && rm.map === 'engaged' && rm.weightsBase.face === 0.8 && rm.weightsBase.voice === 1;
  // 非法后验排除；全部缺失/样本不足/非法先验/空/非法输入退化
  const rbadp = F.fuseLate({ posteriors: { a: [-1, 2, 0], b: [0, 0, 0], c: [0.5, 0.5, 0] } });
  const exclOk = rbadp.available && same(rbadp.usedModalities, ['c']) && same(rbadp.excludedModalities, [{ modality: 'a', reason: 'invalid-posterior' }, { modality: 'b', reason: 'invalid-posterior' }]) && rbadp.warnings.includes('invalid-modality-excluded');
  const rabs = F.fuseLate({ posteriors: { a: [0.5, 0.5, 0], b: [0.5, 0.5, 0] } }, { minAvailable: 3 });
  const rexc = F.fuseLate({ posteriors: { a: null, b: { available: false }, c: [0, 0, 0] } });
  const degOk = rabs.available === false && rabs.reason === 'insufficient-modalities' && rabs.availableCount === 2 && rabs.minAvailable === 3
    && rexc.available === false && rexc.reason === 'no-available-modalities' && same(rexc.missingModalities, ['a', 'b'])
    && F.fuseLate('x').reason === 'invalid-input' && F.fuseLate({}).reason === 'invalid-input'
    && F.fuseLate({ posteriors: { a: [0.5, 0.5, 0] } }, { prior: [0.5, 0.5] }).reason === 'invalid-prior'
    && F.fuseLate({ posteriors: { a: [0.5, 0.5, 0] } }, { prior: [0, 0, 0] }).reason === 'invalid-prior'
    && F.fuseLate({ posteriors: { a: [0.5, 0.5], b: [0.5, 0.5], c: [0.5, 0.5] } }).reason === 'no-available-modalities'
    && F.fuseLate({ posteriors: { a: [0.5, 0.5, 0], b: [0.5, 0.5, 0], c: [0.5, 0.5, 0] } }, { maxModalities: 2 }).reason === 'too-many-modalities';
  const ok = frozenOk && logOk && linOk && wOk && singleOk && floorOk && priorOk && wrapOk && exclOk && degOk;
  check('默认值冻结 + 晚期融合手算：log-linear [0.5,0.428571,0.071429]/熵 1.295836、linear [0.45,0.4,0.15]、权重 0.8/0.4+缺失→[0.682076,0.266987,0.050937]（α=4/3,2/3 手算核对）、单模态 α=1/冲突 insufficient、零概率 floor [0.961538,…]、自定义先验、reliability 包装、非法后验排除与 8 类退化', ok,
    JSON.stringify({ frozenOk, logOk, linOk, wOk, singleOk, floorOk, priorOk, wrapOk, exclOk, degOk, r: { post: r.posterior, ent: r.entropyBits, conf: r.conflict } }));
} catch (err) {
  check('默认值 + 晚期融合手算', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 2) 冲突显式输出
// ---------------------------------------------------------------------------
try {
  const strong = F.detectFusionConflict({ posteriors: { face: [0.9, 0.05, 0.05], voice: [0.05, 0.9, 0.05] } });
  const strongOk = strong.available && strong.schema === 'microx-fusion-conflict' && strong.level === 'high'
    && near(strong.conflictBits, 0.667401) && near(strong.normalizedConflict, 0.421083) && near(strong.maxPairwiseJsDBits, 0.667401)
    && strong.normalizedConflict <= 1 && strong.mapDisagreementRate === 1 && strong.jsdPairs.length === 1
    && same(strong.jsdPairs[0], { a: 'face', b: 'voice', jsdBits: 0.667401, normalized: 0.421083, mapAgree: false })
    && strong.agreement.fusedMap === 'calm' && near(strong.agreement.voteShareForFusedMap, 0.5) && near(strong.agreement.oppositionWeight, 0.5)
    && same(strong.agreement.opposingModalities, ['voice']) && strong.agreement.mapAgreementRate === 0
    && strong.agreement.perModality.length === 2 && strong.agreement.perModality[0].modality === 'face' && strong.agreement.perModality[0].map === 'calm'
    && strong.agreement.perModality[0].topProb === 0.9 && near(strong.agreement.perModality[0].entropyBits, 0.568996)
    && strong.agreement.perModality[0].weight === 1 && strong.agreement.perModality[0].weightNorm === 0.5
    && strong.agreement.perModality[1].map === 'engaged' && same(strong.thresholds, { low: 0.15, high: 0.4 }) && strong.warnings.length === 0 && isRoundtrip(strong);
  const mild = F.detectFusionConflict({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2] } });
  const mildOk = mild.available && mild.level === 'low' && near(mild.conflictBits, 0.193852) && near(mild.normalizedConflict, 0.122307)
    && mild.agreement.opposingModalities.length === 1 && mild.agreement.opposingModalities[0] === 'voice';
  const agreeing = F.detectFusionConflict({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.6, 0.3, 0.1], gaze: [0.65, 0.25, 0.1] } });
  const agreeOk = agreeing.available && agreeing.level === 'low' && near(agreeing.conflictBits, 0.005026) && near(agreeing.normalizedConflict, 0.003171)
    && agreeing.agreement.mapAgreementRate === 1 && agreeing.jsdPairs.length === 3
    && same(agreeing.jsdPairs.map((p) => [p.a, p.b, p.jsdBits, p.normalized, p.mapAgree]), [['face', 'voice', 0.01004, 0.006334, true], ['face', 'gaze', 0.002676, 0.001688, true], ['voice', 'gaze', 0.002363, 0.001491, true]]);
  const moderate = F.detectFusionConflict({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2] } }, { conflictLow: 0.1 });
  const highCustom = F.detectFusionConflict({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2] } }, { conflictLow: 0.1, conflictHigh: 0.1 });
  const thOk = moderate.level === 'moderate' && highCustom.level === 'high' && same(moderate.thresholds, { low: 0.1, high: 0.4 });
  const one = F.detectFusionConflict({ posteriors: { face: [0.7, 0.2, 0.1], voice: null } });
  const oneOk = one.available && one.level === 'insufficient' && one.conflictBits === 0 && one.normalizedConflict === 0 && one.jsdPairs.length === 0
    && one.agreement.mapAgreementRate === 1 && one.agreement.voteShareForFusedMap === 1 && near(one.agreement.oppositionWeight, 0)
    && same(one.warnings, ['single-modality-conflict-unassessed', 'missing-modality-skipped']) && same(one.missingModalities, ['voice']);
  const four = F.detectFusionConflict({ posteriors: { a: [1, 0, 0, 0], b: [0, 1, 0, 0] }, states: ['a', 'b', 'c', 'd'], fusedPosterior: [0.5, 0.5, 0, 0] });
  const fourOk = four.available && four.K === 4 && four.level === 'high' && four.conflictBits === 1 && near(four.normalizedConflict, 0.5) && four.maxPairwiseJsDBits === 1
    && same(four.jsdPairs, [{ a: 'a', b: 'b', jsdBits: 1, normalized: 0.5, mapAgree: false }]);
  const w3 = F.detectFusionConflict({ posteriors: { a: [0.9, 0.05, 0.05], b: [0.05, 0.9, 0.05], c: [0.05, 0.05, 0.9] } }, { weights: { a: 2, b: 1, c: 1 }, fusedPosterior: [0.05, 0.05, 0.9] });
  const w3Ok = w3.available && w3.level === 'high' && near(w3.conflictBits, 0.667401) && near(w3.normalizedConflict, 0.421083) && w3.jsdPairs.length === 3
    && w3.jsdPairs.every((p) => p.jsdBits === 0.667401 && p.mapAgree === false)
    && near(w3.agreement.voteShareForFusedMap, 0.25) && near(w3.agreement.oppositionWeight, 0.75) && same(w3.agreement.opposingModalities, ['a', 'b'])
    && w3.agreement.mapAgreementRate === 0;
  const w3b = F.fuseLate({ posteriors: { a: [0.9, 0.05, 0.05], b: [0.05, 0.9, 0.05], c: [0.05, 0.05, 0.9] } }, { weights: { a: 3, b: 1, c: 1 }, minAvailable: 2 });
  const fuse3Ok = w3b.available && same(w3b.posterior, [0.941326, 0.029337, 0.029337]) && w3b.map === 'calm' && near(w3b.exponents.a, 1.8) && near(w3b.exponents.b, 0.6) && near(w3b.exponents.c, 0.6)
    && near(w3b.weightsNorm.a, 0.6) && near(w3b.weightsNorm.b, 0.2) && w3b.conflict.level === 'high' && near(w3b.conflict.conflictBits, 0.667401)
    && near(w3b.conflict.normalizedConflict, 0.421083) && near(w3b.conflict.agreement.voteShareForFusedMap, 0.6) && same(w3b.conflict.agreement.opposingModalities, ['b', 'c']);
  const degOk = F.detectFusionConflict({ posteriors: { a: null } }).reason === 'no-available-modalities'
    && F.detectFusionConflict('x').reason === 'invalid-input' && F.detectFusionConflict({}).reason === 'invalid-input'
    && F.detectFusionConflict({ posteriors: { a: [0.5, 0.5, 0], b: [0.5, 0.5, 0], c: [0.5, 0.5, 0] } }, { maxModalities: 2 }).reason === 'too-many-modalities'
    && F.detectFusionConflict({ posteriors: { a: [-1, 2, 0] } }).reason === 'no-available-modalities';
  const ok = strongOk && mildOk && agreeOk && thOk && oneOk && fourOk && w3Ok && fuse3Ok && degOk;
  check('冲突显式输出：强冲突 JSD 0.667401 bits/归一化 0.421083=high（阈值 0.15/0.4 可配 moderate/high）、低冲突 0.193852/0.122307=low、三模态一致 0.005026、单模态 insufficient、4 状态归一化 0.5、加权 3 模态反对权重 0.75 与 fuseLate 联动、缺失/非法/空/超限退化', ok,
    JSON.stringify({ strongOk, mildOk, agreeOk, thOk, oneOk, fourOk, w3Ok, fuse3Ok, degOk }));
} catch (err) {
  check('冲突显式输出', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 3) 模态可靠性估计
// ---------------------------------------------------------------------------
try {
  // 手算 5 样本：face brier 0.316 → skill = 1 − 0.316/(2/3) = 0.526；voice 仅 4 有效 <5 → too-few-samples
  const samples = [
    { state: 'calm', posteriors: { face: [0.8, 0.1, 0.1], voice: [0.5, 0.3, 0.2] } },
    { state: 'engaged', posteriors: { face: [0.1, 0.8, 0.1], voice: [0.2, 0.5, 0.3] } },
    { state: 'stressed', posteriors: { face: [0.1, 0.1, 0.8], voice: [0.1, 0.4, 0.5] } },
    { state: 'calm', posteriors: { face: [0.7, 0.2, 0.1], voice: [0.6, 0.2, 0.2] } },
    { state: 'stressed', posteriors: { face: [0.6, 0.3, 0.1], voice: null } },
  ];
  const sc = clone(samples);
  const rh = F.estimateModalityReliability(samples);
  const fh = rh.modalities.face;
  const handOk = rh.available && rh.schema === 'microx-modality-reliability' && rh.nSamples === 5 && rh.nValidTruth === 5
    && same(rh.ranking, ['face']) && near(rh.suggestedWeights.face, 0.526) && Object.keys(rh.suggestedWeights).length === 1
    && fh.available && fh.n === 5 && fh.missing === 0 && fh.invalid === 0 && fh.accuracy === 0.8 && near(fh.meanTrueProb, 0.64) && near(fh.meanConfidence, 0.74)
    && near(fh.calibrationGap, -0.06) && near(fh.brier, 0.316) && near(fh.brierBaseline, 0.666667) && near(fh.brierSkill, 0.526) && near(fh.reliability, 0.526)
    && near(fh.logLoss, 0.665738) && near(fh.entropyBits, 1.043605) && near(fh.ece, 0.3) && near(fh.suggestedWeight, 0.526) && same(fh.warnings, ['small-sample'])
    && rh.modalities.voice.available === false && rh.modalities.voice.reason === 'too-few-samples' && rh.modalities.voice.n === 4 && rh.modalities.voice.missing === 1
    && same(samples, sc) && isRoundtrip(rh);
  // 生成器 40 样本 seed=7（缺失 + 排序 + 夹取下限 0.01）
  const sim40 = F.simulateMultimodalFusionData({ samples: 40, seed: 7 });
  const r40 = F.estimateModalityReliability(sim40);
  const m40 = r40.modalities;
  const r40Ok = r40.available && same(r40.ranking, ['face', 'behavior', 'gaze', 'voice'])
    && near(r40.suggestedWeights.face, 0.354525) && near(r40.suggestedWeights.behavior, 0.228469) && near(r40.suggestedWeights.gaze, 0.108413) && r40.suggestedWeights.voice === 0.01
    && m40.face.n === 37 && m40.face.missing === 3 && near(m40.face.accuracy, 0.72973) && near(m40.face.brier, 0.430317) && near(m40.face.reliability, 0.354525) && near(m40.face.ece, 0.178518) && near(m40.face.logLoss, 0.675661)
    && m40.voice.n === 36 && m40.voice.missing === 4 && near(m40.voice.accuracy, 0.361111) && near(m40.voice.brier, 0.661012) && near(m40.voice.reliability, 0.008482) && m40.voice.suggestedWeight === 0.01
    && m40.gaze.n === 36 && m40.gaze.missing === 4 && near(m40.gaze.accuracy, 0.555556) && near(m40.gaze.brier, 0.594391) && near(m40.gaze.reliability, 0.108413) && near(m40.gaze.ece, 0.107442)
    && m40.behavior.n === 34 && m40.behavior.missing === 6 && near(m40.behavior.accuracy, 0.647059) && near(m40.behavior.brier, 0.514354) && near(m40.behavior.reliability, 0.228469) && near(m40.behavior.logLoss, 0.833881);
  // 生成器 600 样本 seed=20261224
  const r600 = F.estimateModalityReliability(SIM600);
  const r600Ok = r600.available && same(r600.ranking, ['face', 'behavior', 'voice', 'gaze'])
    && near(r600.suggestedWeights.face, 0.324365) && near(r600.suggestedWeights.behavior, 0.160592) && near(r600.suggestedWeights.voice, 0.088437) && near(r600.suggestedWeights.gaze, 0.054529)
    && r600.modalities.face.n === 539 && r600.modalities.face.missing === 61 && near(r600.modalities.face.accuracy, 0.640074)
    && near(r600.modalities.face.brier, 0.450423) && near(r600.modalities.face.ece, 0.03277) && near(r600.modalities.face.logLoss, 0.739055)
    && r600.modalities.voice.n === 536 && r600.modalities.voice.missing === 64 && r600.modalities.gaze.n === 549 && r600.modalities.behavior.n === 527
    && near(r600.modalities.behavior.accuracy, 0.540797) && near(r600.modalities.voice.accuracy, 0.494403) && near(r600.modalities.gaze.accuracy, 0.457195);
  // 非法后验计数：2 条非法（负值/零质量）被跳过，5 条有效
  const invSamples = [
    { state: 'calm', posteriors: { face: [-1, 2, 0] } }, { state: 'calm', posteriors: { face: [0, 0, 0] } },
    { state: 'calm', posteriors: { face: [0.8, 0.1, 0.1] } }, { state: 'engaged', posteriors: { face: [0.1, 0.8, 0.1] } },
    { state: 'stressed', posteriors: { face: [0.1, 0.1, 0.8] } }, { state: 'calm', posteriors: { face: [0.7, 0.2, 0.1] } },
    { state: 'engaged', posteriors: { face: [0.2, 0.6, 0.2] } },
  ];
  const ri = F.estimateModalityReliability(invSamples);
  const invOk = ri.available && ri.modalities.face.n === 5 && ri.modalities.face.invalid === 2 && ri.modalities.face.missing === 0
    && ri.modalities.face.accuracy === 1 && near(ri.modalities.face.meanTrueProb, 0.74) && near(ri.modalities.face.brier, 0.112)
    && near(ri.modalities.face.reliability, 0.832) && near(ri.modalities.face.ece, 0.26) && near(ri.modalities.face.logLoss, 0.307386)
    && near(ri.modalities.face.entropyBits, 1.058703) && near(ri.modalities.face.calibrationGap, -0.26) && ri.modalities.face.suggestedWeight === 0.832;
  // 退化
  const rf2 = F.estimateModalityReliability([{ state: 'calm', posteriors: { face: [0.8, 0.1, 0.1] } }, { state: 'engaged', posteriors: { face: [0.1, 0.8, 0.1] } }]);
  const two = F.estimateModalityReliability([{ state: 'calm', posteriors: { face: [0.8, 0.1, 0.1], voice: [0.5, 0.3, 0.2] } }, { state: 'engaged', posteriors: { face: [0.1, 0.8, 0.1], voice: [0.2, 0.5, 0.3] } }, ...Array.from({ length: 5 }, (_, i) => ({ state: STATES[i % 3], posteriors: { face: i % 2 ? [0.1, 0.8, 0.1] : [0.8, 0.1, 0.1], voice: [0.3, 0.4, 0.3] } }))], { maxModalities: 1 });
  const degOk = F.estimateModalityReliability('x').reason === 'invalid-samples' && F.estimateModalityReliability([]).reason === 'empty-input'
    && F.estimateModalityReliability([1, 2, 3]).reason === 'invalid-samples'
    && F.estimateModalityReliability([{ posteriors: { face: [1, 0, 0] } }]).reason === 'no-valid-samples'
    && F.estimateModalityReliability([{ state: 'calm' }]).reason === 'no-valid-modalities'
    && rf2.available === false && rf2.reason === 'no-valid-modalities' && rf2.modalities.face.reason === 'too-few-samples' && rf2.modalities.face.n === 2
    && two.available === false && two.reason === 'too-many-modalities' && two.modalities === 2 && two.maxModalities === 1;
  const ok = handOk && r40Ok && r600Ok && invOk && degOk;
  check('模态可靠性估计：5 样本手算 Brier 0.316/Brier skill=可靠性 0.526/ECE 0.3/voice 样本不足；生成器 40 样本排序 face>behavior>gaze>voice 与权重 0.354525/0.228469/0.108413/0.01；600 样本排序与 face 可靠性 0.324365；非法后验计数 n=5/invalid=2/可靠性 0.832；6 类退化', ok,
    JSON.stringify({ handOk, r40Ok, r600Ok, invOk, degOk, weights40: r40.suggestedWeights, weights600: r600.suggestedWeights }));
} catch (err) {
  check('模态可靠性估计', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 4) 中期融合（高斯模型拟合 + 似然融合）
// ---------------------------------------------------------------------------
try {
  const train = [
    { state: 'calm', features: { face: -1.0, voice: 0.1 } }, { state: 'calm', features: { face: -0.6, voice: -0.2 } },
    { state: 'engaged', features: { face: 0.0, voice: 0.5 } }, { state: 'engaged', features: { face: 0.4, voice: 0.1 } },
    { state: 'stressed', features: { face: 1.0, voice: 0.9 } }, { state: 'stressed', features: { face: 0.8, voice: 0.6 } },
  ];
  const tc = clone(train);
  const fit = F.fitFusionModels(train);
  const ff = fit.modalities.face; const fv = fit.modalities.voice;
  const fitOk = fit.available && fit.schema === 'microx-fusion-models' && fit.K === 3 && same(fit.ranking, ['face', 'voice'])
    && near(fit.suggestedWeights.face, 0.997395) && near(fit.suggestedWeights.voice, 0.557459) && same(train, tc) && isRoundtrip(fit)
    // 手算：×0.9 收缩 + 0.1 合并方差（0.06）→ calm/engaged 0.078、stressed 0.024；voice 0.046167/0.077667/0.046167
    && ff.available && ff.featureDim === 1 && same(ff.means, [[-0.8], [0.2], [0.9]]) && same(ff.variances, [[0.078], [0.078], [0.024]])
    && same(ff.pooledVariance, [0.06]) && same(ff.counts, [2, 2, 2]) && near(ff.classPriors[0], 0.333333) && ff.n === 6 && ff.missing === 0 && ff.invalid === 0
    && near(ff.reliability, 0.997395) && ff.accuracy === 1 && near(ff.brier, 0.001737) && near(ff.brierSkill, 0.997395) && near(ff.ece, 0.021579)
    && near(ff.logLoss, 0.02203) && near(ff.entropyBits, 0.137395) && near(ff.suggestedWeight, 0.997395) && same(ff.warnings, ['in-sample-reliability', 'small-sample'])
    && fv.available && same(fv.means, [[-0.05], [0.3], [0.75]]) && same(fv.variances, [[0.046167], [0.077667], [0.046167]])
    && same(fv.pooledVariance, [0.056667]) && near(fv.reliability, 0.557459) && near(fv.accuracy, 0.833333) && near(fv.brier, 0.295028) && near(fv.ece, 0.160667);

  // 手算中期融合：2 类模型均值 [0],[2]、方差 1；x=1.5 → ll 差 1.0 → logit 1.0 → sigmoid(1)=0.731059
  const model2 = { available: true, states: ['calm', 'engaged'], means: [[0], [2]], variances: [[1], [1]], featureDim: 1, reliability: 0.5 };
  const im = F.fuseIntermediate({ features: { face: 1.5 } }, { models: { face: model2 }, states: ['calm', 'engaged'], weights: { face: 1 } });
  const ev = im.modalityEvidence && im.modalityEvidence.face;
  const imOk = im.available && im.schema === 'microx-multimodal-fusion' && im.mode === 'intermediate' && im.likelihoodModel === 'diagonal-gaussian'
    && same(im.posterior, [0.268941, 0.731059]) && im.map === 'engaged' && im.topProb === 0.731059 && near(im.margin, 0.462117)
    && near(im.entropyBits, 0.839942) && ev && near(ev.logLikelihoods[0], -2.043939) && near(ev.logLikelihoods[1], -1.043939)
    && near(ev.logLikelihoods[1] - ev.logLikelihoods[0], 1) && same(ev.localPosterior, [0.268941, 0.731059]) && ev.localMap === 'engaged'
    && ev.localTopProb === 0.731059 && ev.featureDim === 1 && ev.modelReliability === 0.5 && same(im.exponents, { face: 1 })
    && same(im.usedModalities, ['face']) && im.conflict.level === 'insufficient' && im.warnings.length === 0 && im.conflict.warnings.includes('single-modality-conflict-unassessed') && isRoundtrip(im);
  // 两个相同模型等权 → logit 2.0 → sigmoid(2)=0.880797
  const im2 = F.fuseIntermediate({ features: { face: 1.5, voice: 1.5 } }, { models: { face: model2, voice: model2 }, states: ['calm', 'engaged'], weights: { face: 1, voice: 1 } });
  const im2Ok = im2.available && same(im2.posterior, [0.119203, 0.880797]) && same(im2.exponents, { face: 1, voice: 1 })
    && im2.conflict.level === 'low' && im2.conflict.conflictBits === 0 && im2.effectiveModalities === 2;
  // 缺失 + 权重（单模态 α=1，与权重无关）
  const im3 = F.fuseIntermediate({ features: { face: 1.5, voice: null } }, { models: { face: model2, voice: model2 }, states: ['calm', 'engaged'], weights: { face: 0.2, voice: 0.9 } });
  const im3Ok = im3.available && same(im3.posterior, [0.268941, 0.731059]) && same(im3.exponents, { face: 1 }) && near(im3.exponentScale, 5)
    && same(im3.usedModalities, ['face']) && same(im3.missingModalities, ['voice']) && im3.conflict.level === 'insufficient';
  // 模型默认 reliability 作权重；多模态权重指数 redistribution（权重 1 vs 3 → α 0.5 vs 1.5）
  const mA = { ...model2, reliability: 0.5 }; const mB = { available: true, states: ['calm', 'engaged'], means: [[0], [1]], variances: [[1], [1]], featureDim: 1, reliability: 0.5 };
  const im4 = F.fuseIntermediate({ features: { face: 1.5, voice: 0.75 } }, { models: { face: mA, voice: mB }, states: ['calm', 'engaged'], weights: { face: 1, voice: 3 } });
  // face: ll 差 = 1.0；voice 模型均值 0/1，x=0.75 → ll 差 = (0.75-0)^2? ll1-ll0 = -0.5(0.75-1)^2 + 0.5(0.75-0)^2 = (-0.03125+0.28125)=0.25；α_face=0.5，α_voice=1.5 → logit=0.5*1+1.5*0.25=0.875 → sigmoid=0.705785
  const sig = (x) => 1 / (1 + Math.exp(-x));
  const im4Ok = im4.available && near(im4.exponents.face, 0.5) && near(im4.exponents.voice, 1.5) && near(im4.posterior[1], sig(0.875), 3e-6)
    && near(im4.posterior[0], 1 - sig(0.875), 3e-6) && near(im4.modalityEvidence.voice.localPosterior[1], sig(0.25), 3e-6);
  // 排除：model-unavailable / invalid-features / model-states-mismatch / invalid-model / 缺失
  const ex1 = F.fuseIntermediate({ features: { face: 1.5 } }, { models: { face: { ...model2, available: false } }, states: ['calm', 'engaged'] });
  const ex2 = F.fuseIntermediate({ features: { face: [1.5, 0.2] } }, { models: { face: model2 }, states: ['calm', 'engaged'] });
  const ex3 = F.fuseIntermediate({ features: { face: 1.5 } }, { models: { face: model2 }, states: ['a', 'b'] });
  const ex4 = F.fuseIntermediate({ features: { face: 1.5 } }, { models: { face: { ...model2, variances: [[0], [1]] } }, states: ['calm', 'engaged'] });
  const ex5 = F.fuseIntermediate({ features: { voice: 1.5 } }, { models: { face: model2 }, states: ['calm', 'engaged'] });
  const exOk = ex1.available === false && ex1.reason === 'no-available-modalities' && same(ex1.excludedModalities, [{ modality: 'face', reason: 'model-unavailable' }])
    && ex2.reason === 'no-available-modalities' && same(ex2.excludedModalities, [{ modality: 'face', reason: 'invalid-features' }])
    && ex3.reason === 'no-available-modalities' && same(ex3.excludedModalities, [{ modality: 'face', reason: 'model-states-mismatch' }])
    && ex4.reason === 'no-available-modalities' && same(ex4.excludedModalities, [{ modality: 'face', reason: 'invalid-model' }])
    && ex5.reason === 'no-available-modalities' && same(ex5.missingModalities, ['face']);
  // 退化
  const degOk = F.fuseIntermediate('x', { models: { face: model2 } }).reason === 'invalid-input'
    && F.fuseIntermediate({ x: 1 }, { models: { face: model2 } }).reason === 'invalid-input'
    && F.fuseIntermediate({ features: { face: 1 } }, {}).reason === 'no-models'
    && F.fuseIntermediate({ features: { face: 1 } }, { models: {} }).reason === 'no-models'
    && F.fuseIntermediate({ features: { face: 1.5 }, prior: [1] }, { models: { face: model2 } }).reason === 'invalid-prior'
    && F.fuseIntermediate({ features: { face: 1.5, voice: 1.5 } }, { models: { face: model2, voice: model2 }, minAvailable: 3 }).reason === 'insufficient-modalities';
  // 高斯模型拟合生成器 40 样本 seed=7
  const sim40 = F.simulateMultimodalFusionData({ samples: 40, seed: 7 });
  const fit40 = F.fitFusionModels(sim40);
  const ff40 = fit40.modalities.face;
  const fit40Ok = fit40.available && same(fit40.ranking, ['face', 'behavior', 'gaze', 'voice'])
    && near(fit40.suggestedWeights.face, 0.412052) && near(fit40.suggestedWeights.behavior, 0.244143) && near(fit40.suggestedWeights.gaze, 0.177663) && near(fit40.suggestedWeights.voice, 0.052089)
    && same(ff40.counts, [14, 12, 11]) && ff40.n === 37 && ff40.missing === 3 && same(ff40.means, [[-0.893264], [0.479007], [0.979631]])
    && same(ff40.variances, [[0.388688], [0.599446], [0.232726]]) && near(ff40.reliability, 0.412052) && near(ff40.accuracy, 0.702703) && near(ff40.ece, 0.08054)
    && near(fit40.modalities.voice.reliability, 0.052089) && near(fit40.modalities.voice.accuracy, 0.416667) && fit40.nValidTruth === 40;
  // 拟合退化
  const trainNoStress = train.filter((r) => r.state !== 'stressed');
  const fd1 = F.fitFusionModels('x'); const fd2 = F.fitFusionModels([]); const fd3 = F.fitFusionModels([{ state: 'calm' }]);
  const fd4 = F.fitFusionModels([{ features: { face: 1 } }]); const fd5 = F.fitFusionModels(train, { prior: [1] });
  const fd6 = F.fitFusionModels(trainNoStress); const fd7 = F.fitFusionModels(train, { states: ['a', 'b', 'c'] });
  const fd8 = F.fitFusionModels([...train, { state: 'calm', features: { face: [1, 2] } }, { state: 'calm', features: { face: 'x' } }]);
  const fitDegOk = fd1.reason === 'invalid-calibration' && fd2.reason === 'empty-input' && fd3.reason === 'no-features' && fd4.reason === 'no-valid-samples'
    && fd5.reason === 'invalid-prior' && fd6.available === false && fd6.reason === 'no-valid-modalities'
    && fd6.modalities.face.reason === 'insufficient-class-samples' && same(fd6.modalities.face.counts, [2, 2, 0]) && same(fd6.modalities.face.missingClasses, [2])
    && fd7.available === false && fd7.reason === 'no-valid-samples' && fd8.available === true && fd8.modalities.face.n === 6 && fd8.modalities.face.invalid === 2
    && same(fd8.modalities.face.means, [[-0.8], [0.2], [0.9]]);
  const ok = fitOk && imOk && im2Ok && im3Ok && im4Ok && exOk && degOk && fit40Ok && fitDegOk;
  check('中期融合：高斯拟合手算均值[-0.8,0.2,0.9]/方差收缩[0.078,0.078,0.024]/合并方差 0.06、voice 0.046167/0.077667/0.046167、可靠性 0.997395/0.557459；fuseIntermediate 手算 ll[-2.043939,-1.043939]→后验[0.268941,0.731059]、双模型 sigmoid(2)=0.880797、权重指数 0.5/1.5 手算 0.875、缺失/排除(model-unavailable/invalid-features/model-states-mismatch/invalid-model)与退化、fit40 快照与 8 类退化', ok,
    JSON.stringify({ fitOk, imOk, im2Ok, im3Ok, im4Ok, exOk, degOk, fit40Ok, fitDegOk, im4: { post: im4.posterior, ex: im4.exponents } }));
} catch (err) {
  check('中期融合', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 5) 合成潜状态多模态生成器
// ---------------------------------------------------------------------------
try {
  const sim = SIM600;
  const r0 = sim.rows[0];
  const simOk = sim.available && sim.schema === 'microx-fusion-synthetic' && sim.syntheticOnly === true && sim.noAccuracyClaim === true && sim.evidenceLevel === 'synthetic_only'
    && same(sim.states, STATES) && sim.K === 3 && same(sim.modalities, ['face', 'voice', 'gaze', 'behavior']) && sim.samples === 600 && sim.seed === 20261224 && sim.rows.length === 600
    && same(sim.summary.classCounts, { calm: 202, engaged: 202, stressed: 196 })
    && same(sim.summary.missingCounts, { face: 61, voice: 64, gaze: 51, behavior: 73 })
    && same(sim.summary.missingRates, { face: 0.101667, voice: 0.106667, gaze: 0.085, behavior: 0.121667 })
    && sim.summary.completeRows === 386 && sim.summary.rowsWithAnyMissing === 214
    && near(sim.parameters.prior[0], 0.333333) && same(sim.parameters.classMeans.face, [-1, 0.2, 1]) && same(sim.parameters.noiseSd, { face: 0.75, voice: 1.05, gaze: 1.15, behavior: 0.9 })
    && same(sim.parameters.posteriorTemp, { face: 1, voice: 1, gaze: 1, behavior: 1 }) && same(sim.parameters.missingRate, { face: 0.1, voice: 0.1, gaze: 0.1, behavior: 0.1 })
    && sim.parameters.noiseScale === 1 && sim.parameters.tempScale === 1 && sim.warnings.length === 0
    && r0.index === 0 && r0.state === 'stressed' && r0.truthIndex === 2 && same(r0.posteriors.face, [0.001562, 0.159367, 0.83907])
    && r0.features.face === 1.767948 && r0.features.voice === 3.278535 && r0.features.gaze === -1.085638 && r0.features.behavior === -0.016332
    && Object.values(r0.available).every((v) => v === true) && isRoundtrip(sim);
  // 确定性 + 不同种子
  const sim2 = F.simulateMultimodalFusionData({ samples: 600, seed: 20261224 });
  const simOther = F.simulateMultimodalFusionData({ samples: 600, seed: 20261225 });
  const detOk = same(sim, sim2) && !same(sim.rows, simOther.rows);
  // 行结构：缺失模态 null；后验和为 1；特征为有限数；缺失率与摘要一致
  let structOk = true; let missingRowsSeen = 0;
  for (const row of sim.rows) {
    if (!(row.index >= 0 && typeof row.state === 'string' && row.truthIndex >= 0 && row.truthIndex < 3 && isObj(row.available) && isObj(row.posteriors) && isObj(row.features))) { structOk = false; break; }
    let anyMissing = false;
    for (const m of sim.modalities) {
      if (row.available[m]) {
        const p = row.posteriors[m];
        if (!Array.isArray(p) || p.length !== 3 || typeof row.features[m] !== 'number' || !Number.isFinite(row.features[m])) { structOk = false; break; }
        const s = p.reduce((a, b) => a + b, 0);
        if (Math.abs(s - 1) > 5e-6 || p.some((v) => v < 0)) { structOk = false; break; }
      } else {
        if (row.posteriors[m] !== null || row.features[m] !== null) { structOk = false; break; }
        anyMissing = true;
      }
    }
    if (!structOk) break;
    if (anyMissing) missingRowsSeen += 1;
  }
  structOk = structOk && missingRowsSeen === 214;
  // 缺失率映射 + 夹取 + 未知模态默认参数 + 自定义状态
  const mk = F.simulateMultimodalFusionData({ samples: 20, seed: 3, missingRate: { face: 1, voice: 0, gaze: 0.5, behavior: 0.2 } });
  const mkOk = mk.available && same(mk.summary.missingCounts, { face: 20, voice: 0, gaze: 9, behavior: 7 }) && same(mk.summary.missingRates, { face: 1, voice: 0, gaze: 0.45, behavior: 0.35 })
    && mk.summary.completeRows === 0 && mk.summary.rowsWithAnyMissing === 20 && mk.parameters.missingRate.face === 0.95 && mk.warnings.includes('missing-rate-clamped-to-0..0.95');
  const clamp = F.simulateMultimodalFusionData({ samples: 30, seed: 1, missingRate: 1.2, modalities: ['face', 'eeg'], tempScale: 0.5, noiseScale: 2 });
  const cl0 = clamp.rows[0];
  const clampOk = clamp.available && clamp.warnings.includes('missing-rate-clamped-to-0..0.95') && same(clamp.parameters.missingRate, { face: 0.95, eeg: 0.95 })
    && same(clamp.parameters.classMeans.eeg, [-0.8, 0, 0.8]) && clamp.parameters.noiseSd.eeg === 2 && clamp.parameters.noiseSd.face === 1.5
    && same(clamp.parameters.posteriorTemp, { face: 0.5, eeg: 0.5 }) && clamp.summary.completeRows === 0 && clamp.summary.missingCounts.face >= 26 && clamp.summary.missingCounts.eeg >= 26
    && cl0.posteriors.face === null && cl0.posteriors.eeg === null && cl0.available.face === false && cl0.available.eeg === false;
  const cs = F.simulateMultimodalFusionData({ samples: 10, seed: 4, states: ['low', 'mid', 'high', 'peak'], modalities: ['x', 'face'] });
  const csOk = cs.available && cs.K === 4 && same(cs.states, ['low', 'mid', 'high', 'peak']) && same(cs.parameters.classMeans.x, [-0.8, -0.266667, 0.266667, 0.8])
    && same(cs.parameters.classMeans.face, [-0.8, -0.266667, 0.266667, 0.8]) && cs.parameters.noiseSd.x === 1 && cs.parameters.noiseSd.face === 0.75 && cs.rows.length === 10;
  const tMap = F.simulateMultimodalFusionData({ samples: 6, seed: 9, modalities: ['face', 'voice'], posteriorTemp: { face: 0.5 }, tempScale: 1.5 });
  const tMapOk = tMap.available && same(tMap.parameters.posteriorTemp, { face: 0.5, voice: 1.5 });
  // 缺失率低/高样本夹取；样本数下限
  const mr2 = F.simulateMultimodalFusionData({ samples: 1, seed: 1, missingRate: -0.5, modalities: ['face'] });
  const mrOk = mr2.available && mr2.rows.length === 2 && mr2.warnings.includes('missing-rate-clamped-to-0..0.95') && mr2.parameters.missingRate.face === 0 && mr2.summary.completeRows === 2;
  // 退化
  const degOk = F.simulateMultimodalFusionData({ modalities: [] }).reason === 'invalid-modalities'
    && F.simulateMultimodalFusionData({ modalities: [1, 'face'] }).reason === 'invalid-modalities'
    && F.simulateMultimodalFusionData({ prior: [1] }).reason === 'invalid-prior'
    && F.simulateMultimodalFusionData({ classMeans: { face: [1, 2] } }).reason === 'invalid-parameters'
    && F.simulateMultimodalFusionData({ noiseSd: { face: -1 } }).reason === 'invalid-parameters'
    && F.simulateMultimodalFusionData({ modalities: Array.from({ length: 17 }, (_, i) => 'm' + i) }).reason === 'too-many-modalities';
  const ok = simOk && detOk && structOk && mkOk && clampOk && csOk && tMapOk && mrOk && degOk;
  check('合成潜状态生成器：默认 600 行摘要（calm202/engaged202/stressed196；缺失 61/64/51/73；完整 386）、首行快照、确定性、行结构与后验归一、缺失映射{face:1→20,voice:0→0,gaze:0.5→9,behavior:0.2→7}、夹取/未知模态 eeg 默认等距类均值/噪声缩放、自定义 4 状态与逐模态温度、样本下限、6 类退化', ok,
    JSON.stringify({ simOk, detOk, structOk, mkOk, clampOk, csOk, tMapOk, mrOk, degOk, summary: sim.summary }));
} catch (err) {
  check('合成潜状态生成器', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 6) 指标与模态消融（手算）
// ---------------------------------------------------------------------------
try {
  const pairs = [
    { posterior: [0.8, 0.1, 0.1], state: 'calm' }, { posterior: [0.2, 0.6, 0.2], state: 'engaged' },
    { posterior: [0.1, 0.3, 0.6], state: 'stressed' }, { posterior: [0.4, 0.4, 0.2], state: 'stressed' },
  ];
  const met = F.fusionMetrics(pairs);
  // 手算：acc 3/4；meanConf 0.6；meanTrueProb 0.55；gap −0.15；brier 0.38；baseline 2/3；skill 0.43；logLoss 0.713558；熵 1.277567；ECE 0.35
  const metOk = met.available && met.schema === 'microx-fusion-metrics' && met.n === 4 && met.skipped === 0 && met.K === 3
    && met.accuracy === 0.75 && near(met.meanTrueProb, 0.55) && near(met.meanConfidence, 0.6) && near(met.calibrationGap, -0.15)
    && near(met.brier, 0.38) && near(met.brierBaseline, 0.666667) && near(met.brierSkill, 0.43) && near(met.logLoss, 0.713558)
    && near(met.entropyBits, 1.277567) && near(met.ece, 0.35) && met.eceBins === 10 && Array.isArray(met.eceTable) && met.eceTable.length >= 2
    && same(met.warnings, ['small-sample']) && isRoundtrip(met);
  const metSkip = F.fusionMetrics([...pairs, { posterior: [-1, 2, 0], state: 'calm' }, { posterior: [0.5, 0.5, 0], state: 'unknown' }, 5]);
  const metDeg = F.fusionMetrics([{ posterior: [0.5, 0.5, 0] }]);
  const metOk2 = metSkip.available && metSkip.n === 4 && metSkip.skipped === 3 && metSkip.accuracy === met.accuracy
    && metDeg.available === false && metDeg.reason === 'no-valid-samples' && F.fusionMetrics('x').reason === 'invalid-input';

  // 消融手算：5 条记录、2 模态（b 在第 5 条缺失）
  const recs = [
    { state: 'calm', posteriors: { a: [0.9, 0.05, 0.05], b: [0.6, 0.2, 0.2] } },
    { state: 'calm', posteriors: { a: [0.8, 0.1, 0.1], b: [0.2, 0.7, 0.1] } },
    { state: 'engaged', posteriors: { a: [0.1, 0.8, 0.1], b: [0.3, 0.5, 0.2] } },
    { state: 'stressed', posteriors: { a: [0.1, 0.1, 0.8], b: [0.1, 0.2, 0.7] } },
    { state: 'stressed', posteriors: { a: [0.2, 0.2, 0.6], b: null } },
  ];
  const rc = clone(recs);
  const ab = F.ablateFusionModalities(recs, { states: STATES });
  const fu = ab.full; const sa = ab.single.a; const sb = ab.single.b;
  const abOk = ab.available && ab.schema === 'microx-fusion-ablation' && ab.mode === 'late' && ab.pool === 'log-linear' && ab.nRecords === 5 && ab.nScored === 5
    && same(ab.modalities, ['a', 'b']) && same(recs, rc) && isRoundtrip(ab)
    && same(pickMetrics(fu), { n: 5, skipped: 0, accuracy: 1, brier: 0.092523, brierSkill: 0.861215, logLoss: 0.224525, entropyBits: 0.73525, ece: 0.186201, meanTrueProb: 0.813799, meanConfidence: 0.813799 })
    && near(fu.calibrationGap, -0.186201) && fu.warnings.includes('small-sample')
    && same(pickMetrics(sa), { n: 5, skipped: 0, accuracy: 1, brier: 0.087, brierSkill: 0.8695, logLoss: 0.257123, entropyBits: 0.941146, ece: 0.22, meanTrueProb: 0.78, meanConfidence: 0.78 })
    && same(pickMetrics(sb), { n: 4, skipped: 1, accuracy: 0.75, brier: 0.475, brierSkill: 0.2875, logLoss: 0.792521, entropyBits: 1.292496, ece: 0.325, meanTrueProb: 0.5, meanConfidence: 0.625 })
    && sb.warnings.includes('variant-skipped-records')
    // 留一：without.a 等价于 single.b（4 条），without.b 等价于 single.a（5 条）
    && same(pickMetrics(ab.without.a), pickMetrics(sb)) && same(pickMetrics(ab.without.b), pickMetrics(sa))
    && same(ab.uniqueContribution.a, { accuracy: 0.25, brier: 0.382477, logLoss: 0.567996, ece: 0.138799 })
    && same(ab.uniqueContribution.b, { accuracy: 0, brier: -0.005523, logLoss: 0.032598, ece: 0.033799 })
    && same(ab.bestSingle, { modality: 'a', accuracy: 1, brier: 0.087, logLoss: 0.257123, ece: 0.22 })
    && same(ab.warnings, ['variant-skipped-records']) && ab.skippedInvalidTruth === 0 && ab.skippedByVariant === 0;
  // 单模态 + without 退化为先验：acc 0.4、brier 0.666667、熵 1.584963、meanConfidence 0.333333
  const ab1 = F.ablateFusionModalities(recs, { states: STATES, modalities: ['a'] });
  const wa = ab1.without.a;
  const ab1Ok = ab1.available && same(ab1.modalities, ['a']) && ab1.full.n === 5 && ab1.full.accuracy === 1 && near(ab1.full.brier, 0.087) && near(ab1.full.entropyBits, 0.941146)
    && wa.available && same(pickMetrics(wa), { n: 5, skipped: 0, accuracy: 0.4, brier: 0.666667, brierSkill: 0, logLoss: 1.098612, entropyBits: 1.584963, ece: 0.066667, meanTrueProb: 0.333333, meanConfidence: 0.333333 })
    && near(wa.calibrationGap, -0.066667)
    && same(ab1.uniqueContribution.a, { accuracy: 0.6, brier: 0.579667, logLoss: 0.841489, ece: -0.153333 })
    && ab1.bestSingle && ab1.bestSingle.modality === 'a';
  // 非法标注/无源行跳过计数
  const abSkip = F.ablateFusionModalities([...recs, { state: 'unknown', posteriors: { a: [0.5, 0.5, 0] } }, { state: 'calm' }, 7], { states: STATES });
  const abSkipOk = abSkip.available && abSkip.nRecords === 5 && abSkip.skippedInvalidTruth === 2 && abSkip.skippedInvalidSource === 1 && abSkip.full.n === 5;
  // 退化
  const dgOk = F.ablateFusionModalities('x').reason === 'invalid-input' && F.ablateFusionModalities([]).reason === 'empty-input'
    && F.ablateFusionModalities([{ posteriors: { a: [1, 0, 0] } }]).reason === 'no-valid-records'
    && F.ablateFusionModalities([{ state: 'calm' }]).reason === 'no-valid-records'
    && F.ablateFusionModalities([{ state: 'calm', features: { a: 1 } }], { mode: 'intermediate' }).reason === 'no-models'
    && F.ablateFusionModalities(recs, { prior: [1] }).reason === 'invalid-prior'
    && F.ablateFusionModalities(recs, { states: ['a', 'b'] }).reason === 'no-valid-records';
  const ok = metOk && metOk2 && abOk && ab1Ok && abSkipOk && dgOk;
  check('指标与模态消融手算：fusionMetrics(acc 0.75/Brier 0.38/skill 0.43/logLoss 0.713558/熵 1.277567/ECE 0.35/gap −0.15/skipped 3)；消融 full acc 1 brier 0.092523、single a 0.087、b 0.475(n4 skipped1)、without 等价 single、唯一贡献 a Δacc 0.25/Δbrier 0.382477、单模态 without=先验(acc 0.4/brier 0.666667/熵 1.584963)、非法行计数、7 类退化', ok,
    JSON.stringify({ metOk, metOk2, abOk, ab1Ok, abSkipOk, dgOk }));
} catch (err) {
  check('指标与模态消融', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 7) 端到端合成评测
// ---------------------------------------------------------------------------
try {
  const calC = clone(CAL300); const evC = clone(EVAL300);
  // 晚期：无校准、默认等权
  const lp = F.evaluateFusion(EVAL300, { mode: 'late' });
  const pm = lp.metrics;
  const lpOk = lp.available && lp.schema === 'microx-fusion-evaluation' && lp.mode === 'late' && lp.pool === 'log-linear' && lp.weightPolicy === 'equal'
    && lp.weightsSource === 'equal' && same(lp.weights, {}) && lp.calibration.used === false && lp.calibration.reliability === null && lp.calibration.models === null
    && lp.nRecords === 300 && lp.nScored === 300 && lp.skippedInvalidTruth === 0
    && pm.n === 300 && pm.skipped === 0 && pm.accuracy === 0.693333 && near(pm.meanTrueProb, 0.604661) && near(pm.meanConfidence, 0.709645)
    && near(pm.calibrationGap, 0.016311) && near(pm.brier, 0.404071) && near(pm.brierBaseline, 0.666667) && near(pm.brierSkill, 0.393893)
    && near(pm.logLoss, 0.651938) && near(pm.entropyBits, 0.912296) && near(pm.ece, 0.027163)
    && lp.warnings.includes('no-calibration-equal-weights') && !lp.warnings.includes('calibrated-from-separate-set')
    && lp.ablation && lp.ablation.full && lp.ablation.bestSingle && same(lp.ablation.bestSingle, { modality: 'face', accuracy: 0.628253, brier: 0.465714, logLoss: 0.768198, ece: 0.041781 })
    && lp.ablation.full.accuracy > lp.ablation.bestSingle.accuracy && lp.ablation.full.brier < lp.ablation.bestSingle.brier;
  const ab = lp.ablation;
  const singlesOk = ab.single.face.n === 269 && ab.single.face.skipped === 31 && ab.single.face.accuracy === 0.628253 && near(ab.single.face.brier, 0.465714) && near(ab.single.face.ece, 0.041781)
    && ab.single.voice.n === 270 && ab.single.voice.skipped === 30 && ab.single.voice.accuracy === 0.481481 && near(ab.single.voice.brier, 0.622729)
    && ab.single.gaze.n === 275 && ab.single.gaze.skipped === 25 && ab.single.gaze.accuracy === 0.454545 && near(ab.single.gaze.brier, 0.638891)
    && ab.single.behavior.n === 261 && ab.single.behavior.skipped === 39 && ab.single.behavior.accuracy === 0.501916 && near(ab.single.behavior.brier, 0.562222) && near(ab.single.behavior.ece, 0.106083);
  const withoutOk = ab.without.face.n === 299 && ab.without.face.skipped === 1 && ab.without.face.accuracy === 0.565217 && near(ab.without.face.brier, 0.516544)
    && ab.without.voice.n === 300 && ab.without.voice.accuracy === 0.67 && near(ab.without.voice.brier, 0.429644)
    && ab.without.gaze.n === 299 && ab.without.gaze.accuracy === 0.668896 && near(ab.without.gaze.brier, 0.413456)
    && ab.without.behavior.n === 300 && ab.without.behavior.accuracy === 0.63 && near(ab.without.behavior.brier, 0.461656)
    && same(ab.uniqueContribution.face, { accuracy: 0.128116, brier: 0.112473, logLoss: 0.201443, ece: 0.039406 })
    && same(ab.uniqueContribution.voice, { accuracy: 0.023333, brier: 0.025573, logLoss: 0.048875, ece: 0.019969 })
    && same(ab.uniqueContribution.gaze, { accuracy: 0.024437, brier: 0.009385, logLoss: 0.017029, ece: 0.023751 })
    && same(ab.uniqueContribution.behavior, { accuracy: 0.063333, brier: 0.057585, logLoss: 0.092813, ece: 0.042179 });
  const lpMiss = lp.missing;
  const missingOk = same(lpMiss.modalities, ['face', 'voice', 'gaze', 'behavior']) && lpMiss.rowsComplete === 194 && lpMiss.rowsAnyMissing === 106
    && same(lpMiss.byModality.face, { present: 269, missing: 31, rate: 0.103333 }) && same(lpMiss.byModality.voice, { present: 270, missing: 30, rate: 0.1 })
    && same(lpMiss.byModality.gaze, { present: 275, missing: 25, rate: 0.083333 }) && same(lpMiss.byModality.behavior, { present: 261, missing: 39, rate: 0.13 })
    && same(CAL300, calC) && same(EVAL300, evC) && isRoundtrip(lp);

  // 晚期 + 校准默认 equal：可靠性用于诊断/排序，不改变等权结果；不破坏校准
  const lc = F.evaluateFusion(EVAL300, { mode: 'late', calibration: CAL300 });
  const lcOk = lc.available && lc.calibration.used === true && lc.weightsSource === 'equal' && same(lc.weights, {}) && lc.weightPolicy === 'equal'
    && same(lc.calibration.reliability.ranking, ['face', 'behavior', 'voice', 'gaze'])
    && near(lc.calibration.reliability.suggestedWeights.face, 0.346838) && near(lc.calibration.reliability.suggestedWeights.behavior, 0.164357)
    && near(lc.calibration.reliability.suggestedWeights.voice, 0.111525) && near(lc.calibration.reliability.suggestedWeights.gaze, 0.067441)
    && near(lc.calibration.reliability.modalities.face.accuracy, 0.651852) && near(lc.calibration.reliability.modalities.face.brier, 0.435441)
    && near(lc.calibration.reliability.modalities.face.ece, 0.03778)
    && lc.metrics.accuracy === 0.693333 && near(lc.metrics.brier, 0.404071) && near(lc.metrics.ece, 0.027163)
    && lc.warnings.includes('equal-weight-policy') && lc.warnings.includes('calibrated-from-separate-set');
  // 可靠性加权（启发式）负结果：过度加权最强模态 → Brier/ECE 变差、过度自信
  const lr = F.evaluateFusion(EVAL300, { mode: 'late', calibration: CAL300, weightPolicy: 'reliability' });
  const lrOk = lr.available && lr.weightsSource === 'estimated' && lr.weightPolicy === 'reliability'
    && near(lr.weights.face, 0.346838) && near(lr.weights.behavior, 0.164357) && near(lr.weights.voice, 0.111525) && near(lr.weights.gaze, 0.067441)
    && lr.metrics.accuracy === 0.663333 && near(lr.metrics.brier, 0.458226) && near(lr.metrics.brierSkill, 0.312661) && near(lr.metrics.ece, 0.130104)
    && near(lr.metrics.calibrationGap, 0.124313) && near(lr.metrics.meanConfidence, 0.787646) && near(lr.metrics.logLoss, 0.773528) && near(lr.metrics.entropyBits, 0.685938)
    && lr.metrics.brier > lc.metrics.brier && lr.metrics.ece > lc.metrics.ece && lr.metrics.calibrationGap > lc.metrics.calibrationGap
    && lr.warnings.includes('reliability-weight-policy') && lr.warnings.includes('calibrated-from-separate-set');
  // 显式权重
  const le = F.evaluateFusion(EVAL300, { mode: 'late', weights: { face: 1, behavior: 1, voice: 1, gaze: 0.01 } });
  const leOk = le.available && le.weightsSource === 'explicit' && le.metrics.accuracy === 0.67 && near(le.metrics.brier, 0.42255) && near(le.metrics.ece, 0.091733)
    && near(le.metrics.calibrationGap, 0.087416) && near(le.metrics.meanConfidence, 0.757416) && near(le.metrics.logLoss, 0.689118) && near(le.metrics.entropyBits, 0.781821);
  // 线性意见池对照（比对数池差）
  const ll = F.evaluateFusion(EVAL300, { mode: 'late', pool: 'linear' });
  const llOk = ll.available && ll.pool === 'linear' && ll.metrics.accuracy === 0.666667 && near(ll.metrics.brier, 0.507128) && near(ll.metrics.brierSkill, 0.239308)
    && near(ll.metrics.ece, 0.196947) && ll.metrics.brier > lc.metrics.brier && ll.metrics.ece > lc.metrics.ece;

  // 中期：校准 300 行拟合高斯（默认等权贝叶斯乘积）
  const im = F.evaluateFusion(EVAL300, { mode: 'intermediate', calibration: CAL300 });
  const mm = im.metrics;
  const imOk = im.available && im.mode === 'intermediate' && im.weightPolicy === 'equal' && im.weightsSource === 'equal'
    && same(im.weights, { face: 1, voice: 1, gaze: 1, behavior: 1 }) && im.calibration.used === true
    && same(im.calibration.models.ranking, ['face', 'behavior', 'voice', 'gaze'])
    && near(im.calibration.models.suggestedWeights.face, 0.35402) && near(im.calibration.models.suggestedWeights.behavior, 0.165038)
    && near(im.calibration.models.suggestedWeights.voice, 0.117791) && near(im.calibration.models.suggestedWeights.gaze, 0.074082)
    && same(im.calibration.models.modalities.face.means[0], [-0.954144]) && same(im.calibration.models.modalities.face.variances[0], [0.651682])
    && im.nScored === 300 && mm.accuracy === 0.67 && near(mm.brier, 0.417382) && near(mm.brierSkill, 0.373927) && near(mm.ece, 0.058311)
    && near(mm.calibrationGap, 0.054027) && near(mm.meanConfidence, 0.724027) && near(mm.logLoss, 0.665893) && near(mm.entropyBits, 0.868521)
    && im.warnings.includes('in-sample-reliability') && im.warnings.includes('calibrated-from-separate-set')
    && im.ablation.bestSingle && same(im.ablation.bestSingle, { modality: 'face', accuracy: 0.64684, brier: 0.472865, logLoss: 0.783895, ece: 0.081797 })
    && im.ablation.full.accuracy > im.ablation.bestSingle.accuracy && im.ablation.full.brier < im.ablation.bestSingle.brier
    && same(im.ablation.single.face.n, 269) && same(im.ablation.single.face.skipped, 31) && im.ablation.single.face.accuracy === 0.64684 && near(im.ablation.single.face.brier, 0.472865) && near(im.ablation.single.face.ece, 0.081797)
    && im.ablation.single.voice.n === 270 && im.ablation.single.voice.skipped === 30 && im.ablation.single.voice.accuracy === 0.459259 && near(im.ablation.single.voice.brier, 0.628558) && near(im.ablation.single.voice.ece, 0.057318)
    && im.ablation.single.gaze.n === 275 && im.ablation.single.gaze.skipped === 25 && im.ablation.single.gaze.accuracy === 0.450909 && near(im.ablation.single.gaze.brier, 0.640137) && near(im.ablation.single.gaze.ece, 0.070705)
    && im.ablation.single.behavior.n === 261 && im.ablation.single.behavior.skipped === 39 && im.ablation.single.behavior.accuracy === 0.501916 && near(im.ablation.single.behavior.brier, 0.558804) && near(im.ablation.single.behavior.ece, 0.080749)
    && im.ablation.without.face.n === 299 && im.ablation.without.face.skipped === 1 && im.ablation.without.face.accuracy === 0.568562 && near(im.ablation.without.face.brier, 0.51974)
    && im.ablation.without.voice.n === 300 && im.ablation.without.voice.accuracy === 0.68 && near(im.ablation.without.voice.brier, 0.432704)
    && im.ablation.without.gaze.n === 299 && im.ablation.without.gaze.accuracy === 0.662207 && near(im.ablation.without.gaze.brier, 0.425748)
    && im.ablation.without.behavior.accuracy === 0.61 && near(im.ablation.without.behavior.brier, 0.478842)
    && same(im.ablation.uniqueContribution.face, { accuracy: 0.101438, brier: 0.102358, logLoss: 0.196166, ece: -0.018381 })
    && same(im.ablation.uniqueContribution.voice, { accuracy: -0.01, brier: 0.015322, logLoss: 0.041501, ece: -0.014522 })
    && same(im.ablation.uniqueContribution.gaze, { accuracy: 0.007793, brier: 0.008366, logLoss: 0.012611, ece: 0.015132 })
    && same(im.ablation.uniqueContribution.behavior, { accuracy: 0.06, brier: 0.06146, logLoss: 0.106687, ece: 0.023688 });
  // 中期可靠性加权负结果
  const imr = F.evaluateFusion(EVAL300, { mode: 'intermediate', calibration: CAL300, weightPolicy: 'reliability' });
  const imrOk = imr.available && imr.weightsSource === 'estimated' && near(imr.weights.face, 0.35402) && near(imr.weights.behavior, 0.165038)
    && near(imr.weights.voice, 0.117791) && near(imr.weights.gaze, 0.074082) && imr.metrics.accuracy === 0.663333 && near(imr.metrics.brier, 0.471217)
    && near(imr.metrics.ece, 0.136397) && near(imr.metrics.calibrationGap, 0.132113) && near(imr.metrics.meanConfidence, 0.795446)
    && near(imr.metrics.logLoss, 0.816345) && near(imr.metrics.entropyBits, 0.666137)
    && imr.metrics.brier > im.metrics.brier && imr.metrics.ece > im.metrics.ece && imr.metrics.calibrationGap > im.metrics.calibrationGap
    && imr.warnings.includes('reliability-weight-policy') && imr.warnings.includes('in-sample-reliability');
  // 预拟合模型直接传入 + 关闭消融
  const fit300 = F.fitFusionModels(CAL300);
  const imm = F.evaluateFusion(EVAL300, { mode: 'intermediate', models: fit300 });
  const immOk = imm.available && imm.weightsSource === 'equal' && same(imm.weights, { face: 1, voice: 1, gaze: 1, behavior: 1 })
    && imm.metrics.accuracy === im.metrics.accuracy && near(imm.metrics.brier, im.metrics.brier) && near(imm.metrics.ece, im.metrics.ece)
    && imm.warnings.includes('calibrated-from-separate-set') && imm.ablation !== null;
  const imNoAb = F.evaluateFusion(EVAL300, { mode: 'intermediate', calibration: CAL300, ablation: false });
  const imNoAbOk = imNoAb.available && imNoAb.ablation === null && imNoAb.metrics.accuracy === 0.67 && near(imNoAb.metrics.brier, 0.417382);

  // 温度失校准：temp 0.6 过度自信（gap +0.06034）、temp 1.5 自信不足（gap −0.097305）
  const simT06 = F.simulateMultimodalFusionData({ samples: 300, seed: 3, tempScale: 0.6 });
  const simT15 = F.simulateMultimodalFusionData({ samples: 300, seed: 3, tempScale: 1.5 });
  const e06 = F.evaluateFusion(simT06, { mode: 'late' });
  const e15 = F.evaluateFusion(simT15, { mode: 'late' });
  const tempOk = e06.available && e15.available && e06.metrics.accuracy === 0.743333 && near(e06.metrics.brier, 0.35017) && near(e06.metrics.ece, 0.070133)
    && near(e06.metrics.calibrationGap, 0.06034) && near(e06.metrics.meanConfidence, 0.803673)
    && e15.metrics.accuracy === 0.76 && near(e15.metrics.brier, 0.348302) && near(e15.metrics.ece, 0.098207) && near(e15.metrics.calibrationGap, -0.097305)
    && near(e15.metrics.meanConfidence, 0.662695) && e06.metrics.calibrationGap > 0 && e15.metrics.calibrationGap < 0;

  // 缺失模态全部不可用：不崩溃，优雅退化 no-valid-records；非法标注跳过
  const evAllMissing = Array.from({ length: 12 }, (_, i) => ({ state: STATES[i % 3], posteriors: { face: null, voice: null } }));
  const eMiss = F.evaluateFusion(evAllMissing, { mode: 'late' });
  const eSkip = F.evaluateFusion([...EVAL300.slice(0, 20), { state: 'unknown', posteriors: { face: [1, 0, 0] } }, { posteriors: { face: [1, 0, 0] } }, { state: 'calm' }, 5], { mode: 'late' });
  const missOk = eMiss.available === false && eMiss.reason === 'no-valid-records'
    && eSkip.available && eSkip.nRecords === 24 && eSkip.skippedInvalidTruth === 3 && eSkip.skippedInvalidSource === 1 && eSkip.nScored === 20 && eSkip.metrics.n === 20;
  // 退化
  const eLateCalBad = F.evaluateFusion(EVAL300, { mode: 'late', calibration: [] });
  const eInterCalBad = F.evaluateFusion(EVAL300, { mode: 'intermediate', calibration: CAL300.map((r) => ({ state: r.state, posteriors: r.posteriors })) });
  const degOk = F.evaluateFusion('x').reason === 'invalid-input' && F.evaluateFusion([]).reason === 'empty-input'
    && F.evaluateFusion(EVAL300, { prior: [1] }).reason === 'invalid-prior'
    && F.evaluateFusion(EVAL300, { mode: 'intermediate' }).reason === 'missing-models'
    && eLateCalBad.available === false && eLateCalBad.reason === 'invalid-calibration' && eLateCalBad.calibrationReason === 'empty-input'
    && eInterCalBad.available === false && eInterCalBad.reason === 'invalid-calibration' && eInterCalBad.calibrationReason === 'no-features'
    && F.evaluateFusion(EVAL300, { mode: 'intermediate', models: {} }).reason === 'no-models'
    && F.evaluateFusion(evAllMissing, { mode: 'intermediate', calibration: [] }).reason === 'invalid-calibration';
  const ok = lpOk && singlesOk && withoutOk && missingOk && lcOk && lrOk && leOk && llOk && imOk && imrOk && immOk && imNoAbOk && tempOk && missOk && degOk;
  check('端到端合成评测（300 校准/300 评测）：late 等权 acc 0.693333/Brier 0.404071/ECE 0.027163/gap +0.016311 校准良好；可靠性加权负结果 Brier 0.458226/ECE 0.130104/gap +0.124313 过度自信；显式权重/线性池对照；中期高斯 acc 0.67/Brier 0.417382/ECE 0.058311 与可靠性加权 0.471217/0.136397；消融 full>bestSingle、单模态跳过计数；温度 0.6/1.5 校准差距符号；全缺失优雅退化与非法行跳过', ok,
    JSON.stringify({ lpOk, singlesOk, withoutOk, missingOk, lcOk, lrOk, leOk, llOk, imOk, imrOk, immOk, imNoAbOk, tempOk, missOk, degOk, late: { acc: pm.accuracy, brier: pm.brier, ece: pm.ece }, lateRel: { brier: lr.metrics.brier, ece: lr.metrics.ece }, inter: { acc: mm.accuracy, brier: mm.brier, ece: mm.ece } }));
} catch (err) {
  check('端到端合成评测', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 8) CLI 四子命令 + 接线静态契约
// ---------------------------------------------------------------------------
try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-fusion-'));
  const W = (name, obj) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8');
    return p;
  };
  const CLI = path.join(ROOT, 'scripts', 'fusion_eval.mjs');
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const runJson = (args) => {
    const r = run(args);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
    return { ...r, parsed };
  };
  const fileEqual = (r, outPath) => { try { return fs.readFileSync(outPath, 'utf8') === r.stdout; } catch { return false; } };

  // 夹具
  const simSmall = F.simulateMultimodalFusionData({ samples: 60, seed: 7, modalities: ['face', 'voice'], missingRate: 0.15, noiseScale: 1.2, tempScale: 0.8 });
  const fSimSmall = W('sim-small.json', simSmall);
  const fCal = W('calib.json', CAL300);
  const fEval = W('eval.json', EVAL300);
  const fRecLate = W('record-late.json', { posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2], gaze: null } });
  const completeRow = EVAL300.find((r) => Object.values(r.available).every(Boolean));
  const fRecInter = W('record-inter.json', { features: completeRow.features });
  const fEmpty = W('empty.json', []);
  const fRowsEmpty = W('rows-empty.json', { rows: [] });
  const fBad = W('bad.json', '{broken');
  const fStr = W('string.json', '"hi"');
  const fMixed = W('mixed.json', [1, 2, 3]);
  const fNoSrc = W('nosrc.json', [{ state: 'calm' }, { state: 'engaged' }]);
  const fPostOnly = W('post-only.json', [{ state: 'calm', posteriors: { face: [0.8, 0.1, 0.1] } }, { state: 'engaged', posteriors: { face: [0.1, 0.8, 0.1] } }]);
  const fRecArr = W('rec-arr.json', [{ posteriors: { face: [1, 0, 0] } }]);
  const fRecFeatOnly = W('rec-feat.json', { features: { face: 1 } });
  const fRecAllNull = W('rec-all-null.json', { posteriors: { face: null, voice: { available: false } } });

  // --- 正向：simulate ---
  const simOut = path.join(tmp, 'o-sim.json');
  const cs = runJson(['simulate', '--samples', '60', '--seed', '7', '--modalities', 'face,voice', '--missing-rate', '0.15', '--noise-scale', '1.2', '--temp', '0.8', '--out', simOut]);
  // 注意：模块默认 modalities 为 4 个，这里用 --modalities face,voice 抽样子集；与模块直接抽样一致（RNG 序列按模态顺序一致）
  const simSmall2 = F.simulateMultimodalFusionData({ samples: 60, seed: 7, modalities: ['face', 'voice'], missingRate: 0.15, noiseScale: 1.2, tempScale: 0.8 });
  const simCliOk = cs.status === 0 && cs.parsed && cs.parsed.available && cs.parsed.schema === 'microx-fusion-synthetic'
    && cs.parsed.tool === 'scripts/fusion_eval.mjs' && cs.parsed.appVersion === '1.0.0' && typeof cs.parsed.generatedAt === 'string'
    && same(cs.parsed.rows, simSmall2.rows) && same(cs.parsed.summary, simSmall2.summary) && same(cs.parsed.parameters, simSmall2.parameters)
    && same(cs.parsed.options, { samples: 60, seed: 7, modalities: ['face', 'voice'], missingRate: 0.15, noiseScale: 1.2, tempScale: 0.8 })
    && cs.parsed.source.kind === 'synthetic' && fileEqual(cs, simOut) && /合成多模态数据/.test(cs.stderr) && /不代表真实读心/.test(cs.stderr);
  const csc = runJson(['simulate', '--samples', '20', '--seed', '2', '--states', 'low,mid,high,peak', '--modalities', 'face,eeg', '--missing-rate', '0.9', '--temp', '0.5']);
  const simCliOk2 = csc.status === 0 && csc.parsed && csc.parsed.available && csc.parsed.K === 4 && same(csc.parsed.states, ['low', 'mid', 'high', 'peak'])
    && same(csc.parsed.modalities, ['face', 'eeg']) && same(csc.parsed.parameters.classMeans.eeg, [-0.8, -0.266667, 0.266667, 0.8])
    && same(csc.parsed.parameters.posteriorTemp, { face: 0.5, eeg: 0.5 }) && csc.parsed.parameters.missingRate.face === 0.9 && csc.parsed.rows.length === 20;
  // 生成器自定义 states 输出回灌 eval（root states 自动识别 + --states 覆写）
  const fCustom = W('sim-custom.json', csc.parsed);
  const rcustom = runJson(['eval', fCustom]);
  const customEvalOk = rcustom.status === 0 && rcustom.parsed && rcustom.parsed.available && rcustom.parsed.K === 4 && rcustom.parsed.metrics.n === 5
    && same(rcustom.parsed.states, ['low', 'mid', 'high', 'peak']) && near(rcustom.parsed.metrics.brier, F.evaluateFusion(csc.parsed, { mode: 'late' }).metrics.brier)
    && rcustom.parsed.metrics.skipped === 15;

  // --- 正向：reliability ---
  const relOut = path.join(tmp, 'o-rel.json');
  const cRel = runJson(['reliability', fCal, '--out', relOut]);
  const expRel = F.estimateModalityReliability(CAL300);
  const relCliOk = cRel.status === 0 && cRel.parsed && cRel.parsed.available && cRel.parsed.schema === 'microx-modality-reliability'
    && same(cRel.parsed.ranking, ['face', 'behavior', 'voice', 'gaze']) && near(cRel.parsed.suggestedWeights.face, 0.346838) && near(cRel.parsed.suggestedWeights.behavior, 0.164357)
    && near(cRel.parsed.suggestedWeights.voice, 0.111525) && near(cRel.parsed.suggestedWeights.gaze, 0.067441)
    && cRel.parsed.source.rows === 300 && same(cRel.parsed.modalities, expRel.modalities) && fileEqual(cRel, relOut)
    && /模态可靠性/.test(cRel.stderr) && /仅合成|不代表真实读心/.test(cRel.stderr) && /face > behavior > voice > gaze/.test(cRel.stderr);
  const cRelSub = runJson(['reliability', fCal, '--modalities', 'face,gaze', '--min-samples', '100', '--min-weight', '0.05', '--ece-bins', '5']);
  const relSubOk = cRelSub.status === 0 && cRelSub.parsed && cRelSub.parsed.available && same(cRelSub.parsed.ranking.slice().sort(), ['face', 'gaze'])
    && cRelSub.parsed.options.modalities.length === 2 && cRelSub.parsed.modalities.face.eceBins === undefined && near(cRelSub.parsed.suggestedWeights.gaze, 0.067441);

  // --- 正向：fuse ---
  const fuseOut = path.join(tmp, 'o-fuse.json');
  const cf1 = runJson(['fuse', fRecLate, '--out', fuseOut]);
  const expF1 = F.fuseLate({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2], gaze: null } });
  const fuseCliOk = cf1.status === 0 && cf1.parsed && cf1.parsed.available && cf1.parsed.schema === 'microx-multimodal-fusion'
    && cf1.parsed.mode === 'late' && same(cf1.parsed.posterior, expF1.posterior) && cf1.parsed.map === 'calm' && cf1.parsed.conflict.level === 'low'
    && same(cf1.parsed.usedModalities, ['face', 'voice']) && same(cf1.parsed.missingModalities, ['gaze']) && cf1.parsed.source.file === fRecLate
    && same(cf1.parsed.options, { mode: 'late', pool: 'log-linear', weightPolicy: 'equal', weights: null, states: undefined, prior: undefined, likelihoodFloor: 0.02, minWeight: 0.01, minAvailable: 1 })
    && fileEqual(cf1, fuseOut) && /晚期融合/.test(cf1.stderr);
  const cf2 = runJson(['fuse', fRecLate, '--weights', 'face=0.8,voice=0.4', '--likelihood-floor', '0.02']);
  const expF2 = F.fuseLate({ posteriors: { face: [0.7, 0.2, 0.1], voice: [0.2, 0.6, 0.2], gaze: null } }, { weights: { face: 0.8, voice: 0.4 }, likelihoodFloor: 0.02 });
  const fuseCliOk2 = cf2.status === 0 && cf2.parsed && cf2.parsed.available && same(cf2.parsed.posterior, expF2.posterior) && near(cf2.parsed.posterior[0], 0.682076)
    && near(cf2.parsed.exponents.face, 1.333333) && near(cf2.parsed.exponents.voice, 0.666667) && same(cf2.parsed.options.weights, { face: 0.8, voice: 0.4 });
  const recAll4 = W('record-all4.json', { posteriors: { face: [0.62, 0.26, 0.12], behavior: [0.55, 0.32, 0.13], voice: [0.44, 0.36, 0.2], gaze: [0.38, 0.36, 0.26] } });
  const cf3 = runJson(['fuse', recAll4, '--calibration', fCal, '--weight-policy', 'reliability', '--pool', 'linear']);
  const expF3rel = F.estimateModalityReliability(CAL300);
  const expF3 = F.fuseLate({ posteriors: { face: [0.62, 0.26, 0.12], behavior: [0.55, 0.32, 0.13], voice: [0.44, 0.36, 0.2], gaze: [0.38, 0.36, 0.26] } }, { pool: 'linear', weights: expF3rel.suggestedWeights });
  const fuseCliOk3 = cf3.status === 0 && cf3.parsed && cf3.parsed.available && cf3.parsed.pool === 'linear' && same(cf3.parsed.posterior, expF3.posterior)
    && cf3.parsed.calibration && cf3.parsed.calibration.used === true && same(cf3.parsed.calibration.ranking, ['face', 'behavior', 'voice', 'gaze'])
    && near(cf3.parsed.options.weights.face, 0.346838) && near(cf3.parsed.options.weights.gaze, 0.067441);
  const cf4 = runJson(['fuse', fRecInter, '--mode', 'intermediate', '--calibration', fCal]);
  const fit300 = F.fitFusionModels(CAL300);
  const expF4 = F.fuseIntermediate({ features: completeRow.features }, { models: fit300, weights: { face: 1, voice: 1, gaze: 1, behavior: 1 } });
  const fuseCliOk4 = cf4.status === 0 && cf4.parsed && cf4.parsed.available && cf4.parsed.mode === 'intermediate' && cf4.parsed.likelihoodModel === 'diagonal-gaussian'
    && same(cf4.parsed.posterior, expF4.posterior) && same(cf4.parsed.usedModalities, ['face', 'voice', 'gaze', 'behavior'])
    && same(cf4.parsed.exponents, { face: 1, voice: 1, gaze: 1, behavior: 1 }) && cf4.parsed.calibration && same(cf4.parsed.calibration.ranking, ['face', 'behavior', 'voice', 'gaze'])
    && /中期融合/.test(cf4.stderr);
  const cf5 = runJson(['fuse', fRecInter, '--mode', 'intermediate', '--calibration', fCal, '--weights', 'face=3,voice=1,gaze=1,behavior=1']);
  const expF5 = F.fuseIntermediate({ features: completeRow.features }, { models: fit300, weights: { face: 3, voice: 1, gaze: 1, behavior: 1 } });
  const fuseCliOk5 = cf5.status === 0 && cf5.parsed && cf5.parsed.available && same(cf5.parsed.posterior, expF5.posterior) && near(cf5.parsed.exponents.face, 2) && near(cf5.parsed.exponents.voice, 0.666667)
    && near(cf5.parsed.posterior[2], 0.024992) && near(cf5.parsed.posterior[0], 0.807823) && near(cf5.parsed.exponents.gaze, 0.666667) && near(cf5.parsed.exponents.behavior, 0.666667);

  // --- 正向：eval ---
  const evOut = path.join(tmp, 'o-eval.json');
  const ce1 = runJson(['eval', fEval, '--out', evOut]);
  const expE1 = F.evaluateFusion(EVAL300, { mode: 'late' });
  const evalCliOk = ce1.status === 0 && ce1.parsed && ce1.parsed.available && ce1.parsed.schema === 'microx-fusion-evaluation'
    && same(ce1.parsed.metrics, expE1.metrics) && same(ce1.parsed.missing, expE1.missing) && near(ce1.parsed.metrics.accuracy, 0.693333)
    && same(ce1.parsed.source.file, fEval) && ce1.parsed.source.rows === 300 && same(ce1.parsed.options, { mode: 'late', pool: 'log-linear', weightPolicy: 'equal', weights: null, likelihoodFloor: 0.02, minWeight: 0.01, minAvailable: 1, eceBins: 10, ablation: true })
    && fileEqual(ce1, evOut) && /融合评测/.test(ce1.stderr) && /acc=0\.693333/.test(ce1.stderr) && /不代表真实读心/.test(ce1.stderr);
  const ce2 = runJson(['eval', fEval, '--calibration', fCal]);
  const expE2 = F.evaluateFusion(EVAL300, { mode: 'late', calibration: CAL300 });
  const evalCliOk2 = ce2.status === 0 && ce2.parsed && ce2.parsed.available && ce2.parsed.calibration.used === true && ce2.parsed.weightsSource === 'equal'
    && same(ce2.parsed.calibration.reliability.ranking, ['face', 'behavior', 'voice', 'gaze']) && near(ce2.parsed.calibration.reliability.suggestedWeights.face, 0.346838)
    && near(ce2.parsed.metrics.accuracy, 0.693333) && near(ce2.parsed.metrics.brier, 0.404071) && near(ce2.parsed.metrics.ece, 0.027163)
    && same(ce2.parsed.metrics, expE2.metrics) && ce2.parsed.options.weights === null && ce2.parsed.source.calibrationFile === fCal
    && ce2.parsed.warnings.includes('equal-weight-policy') && ce2.parsed.warnings.includes('calibrated-from-separate-set');
  const ce3 = runJson(['eval', fEval, '--calibration', fCal, '--weight-policy', 'reliability']);
  const evalCliOk3 = ce3.status === 0 && ce3.parsed && ce3.parsed.available && ce3.parsed.weightsSource === 'estimated' && ce3.parsed.weightPolicy === 'reliability'
    && near(ce3.parsed.weights.face, 0.346838) && near(ce3.parsed.metrics.accuracy, 0.663333) && near(ce3.parsed.metrics.brier, 0.458226) && near(ce3.parsed.metrics.ece, 0.130104)
    && ce3.parsed.warnings.includes('reliability-weight-policy');
  const ce4 = runJson(['eval', fEval, '--mode', 'intermediate', '--calibration', fCal]);
  const expE4 = F.evaluateFusion(EVAL300, { mode: 'intermediate', calibration: CAL300 });
  const evalCliOk4 = ce4.status === 0 && ce4.parsed && ce4.parsed.available && ce4.parsed.mode === 'intermediate' && ce4.parsed.weightsSource === 'equal'
    && near(ce4.parsed.metrics.accuracy, 0.67) && near(ce4.parsed.metrics.brier, 0.417382) && near(ce4.parsed.metrics.ece, 0.058311)
    && same(ce4.parsed.metrics, expE4.metrics) && same(ce4.parsed.calibration.models.ranking, ['face', 'behavior', 'voice', 'gaze'])
    && /中期融合评测/.test(ce4.stderr);
  const ce5 = runJson(['eval', fEval, '--mode', 'intermediate', '--calibration', fCal, '--no-ablation']);
  const evalCliOk5 = ce5.status === 0 && ce5.parsed && ce5.parsed.available && ce5.parsed.ablation === null && near(ce5.parsed.metrics.brier, 0.417382)
    && ce5.parsed.options.ablation === false && /消融已关闭/.test(ce5.stderr);
  const ce6 = runJson(['eval', fSimSmall]);
  const evalCliOk6 = ce6.status === 0 && ce6.parsed && ce6.parsed.available && ce6.parsed.metrics.n === 58 && ce6.parsed.metrics.skipped === 2
    && near(ce6.parsed.metrics.accuracy, 0.637931) && near(ce6.parsed.metrics.brier, 0.500359)
    && same(ce6.parsed.metrics, F.evaluateFusion(simSmall, { mode: 'late' }).metrics) && ce6.parsed.source.rows === 60 && same(ce6.parsed.missing.modalities, ['face', 'voice']);

  // --- 退化（exit 0 + available:false + stderr 不可用） ---
  const d1 = runJson(['reliability', fEmpty]);
  const d2 = runJson(['eval', fEmpty]);
  const d3 = runJson(['eval', fRowsEmpty]);
  const d4 = runJson(['fuse', fRecAllNull]);
  const d5 = runJson(['eval', fEval, '--mode', 'intermediate']);
  const d6 = runJson(['eval', fEval, '--calibration', fEmpty]);
  const d7 = runJson(['eval', fEval, '--mode', 'intermediate', '--calibration', fPostOnly]);
  const d8 = runJson(['fuse', W('rec-null2.json', { posteriors: { face: [0, 0, 0] } })]);
  const degenOk = d1.status === 0 && d1.parsed && d1.parsed.available === false && d1.parsed.reason === 'empty-input' && /不可用/.test(d1.stderr)
    && d2.status === 0 && d2.parsed && d2.parsed.available === false && d2.parsed.reason === 'empty-input' && /不可用/.test(d2.stderr)
    && d3.status === 0 && d3.parsed && d3.parsed.available === false && d3.parsed.reason === 'empty-input'
    && d4.status === 0 && d4.parsed && d4.parsed.available === false && d4.parsed.reason === 'no-available-modalities' && /不可用/.test(d4.stderr)
    && d5.status === 0 && d5.parsed && d5.parsed.available === false && d5.parsed.reason === 'missing-models' && /不可用/.test(d5.stderr)
    && d6.status === 0 && d6.parsed && d6.parsed.available === false && d6.parsed.reason === 'invalid-calibration' && d6.parsed.calibrationReason === 'empty-input' && /不可用/.test(d6.stderr)
    && d7.status === 0 && d7.parsed && d7.parsed.available === false && d7.parsed.reason === 'invalid-calibration' && d7.parsed.calibrationReason === 'no-features'
    && d8.status === 0 && d8.parsed && d8.parsed.available === false && d8.parsed.reason === 'no-available-modalities';

  // --help / -h
  const h1 = run(['--help']); const h2 = run(['-h']); const h3 = run(['eval', '--help']);
  const helpOk = h1.status === 0 && /用法：node scripts\/fusion_eval\.mjs/.test(h1.stdout) && h1.stderr === '' && h2.status === 0 && h2.stdout === h1.stdout && h3.status === 0 && h3.stdout === h1.stdout;

  // 非法输入（exit 2 / stdout 严格为空 / stderr 含用法）
  const fNoFeatRec = W('rec-feat.json', { features: { face: 1 } });
  const invalidCases = [
    ['无参数', []], ['未知子命令', ['bogus']], ['未知参数', ['eval', fEval, '--nope']], ['simulate 不支持 --mode', ['simulate', '--mode', 'late']],
    ['simulate 不支持 --no-ablation', ['simulate', '--no-ablation']], ['reliability 不支持 --pool', ['reliability', fCal, '--pool', 'linear']],
    ['fuse 不支持 --no-ablation', ['fuse', fRecLate, '--no-ablation']], ['重复指定 --mode', ['eval', fEval, '--mode', 'late', '--mode', 'late']],
    ['重复布尔 --no-ablation', ['eval', fEval, '--no-ablation', '--no-ablation']], ['缺失参数值 --mode', ['eval', fEval, '--mode']], ['空参数值 --states', ['simulate', '--states', '']],
    ['非法 mode', ['eval', fEval, '--mode', 'magic']], ['非法 pool', ['eval', fEval, '--pool', 'magic']], ['非法 weight-policy', ['eval', fEval, '--weight-policy', 'magic']],
    ['--samples 1', ['simulate', '--samples', '1']], ['--samples 20001', ['simulate', '--samples', '20001']], ['--samples abc', ['simulate', '--samples', 'abc']],
    ['--seed 超范围', ['simulate', '--seed', '99999999999']], ['--missing-rate 0.96', ['simulate', '--missing-rate', '0.96']], ['--missing-rate -0.1', ['simulate', '--missing-rate', '-0.1']],
    ['--noise-scale 0', ['simulate', '--noise-scale', '0']], ['--temp 6', ['simulate', '--temp', '6']], ['--states 1 个', ['simulate', '--states', 'calm']], ['--states 重复', ['simulate', '--states', 'calm,calm,engaged']],
    ['--states 空段', ['simulate', '--states', 'calm,,engaged']], ['--modalities 空段', ['simulate', '--modalities', 'face,,voice']], ['--modalities 重复', ['simulate', '--modalities', 'face,face']],
    ['simulate 多余位置参数', ['simulate', 'x']], ['reliability 无位置参数', ['reliability']], ['reliability 多个位置参数', ['reliability', fCal, fCal]],
    ['reliability --min-samples 1', ['reliability', fCal, '--min-samples', '1']], ['reliability --min-weight 2', ['reliability', fCal, '--min-weight', '2']],
    ['reliability --ece-bins 1', ['reliability', fCal, '--ece-bins', '1']], ['fuse 无位置参数', ['fuse']], ['fuse 多个位置参数', ['fuse', fRecLate, fRecLate]],
    ['fuse 记录数组', ['fuse', fRecArr]], ['fuse 记录根类型错误', ['fuse', fStr]], ['fuse late 缺 posteriors', ['fuse', fRecFeatOnly]],
    ['fuse intermediate 缺 features', ['fuse', fRecLate, '--mode', 'intermediate', '--calibration', fCal]], ['fuse intermediate 缺 calibration', ['fuse', fRecInter, '--mode', 'intermediate']],
    ['--weights 格式错误', ['fuse', fRecLate, '--weights', 'face:0.5']], ['--weights 零', ['fuse', fRecLate, '--weights', 'face=0']], ['--weights 非数', ['fuse', fRecLate, '--weights', 'face=abc']],
    ['--weights 重复', ['fuse', fRecLate, '--weights', 'face=1,face=2']], ['--weights 空', ['fuse', fRecLate, '--weights', ',']], ['--weights 过大', ['fuse', fRecLate, '--weights', 'face=2000000']],
    ['--prior 长度不符（默认 3 状态）', ['fuse', fRecLate, '--prior', '0.5,0.5']], ['--prior 负数', ['fuse', fRecLate, '--prior', '-0.1,0.6,0.5']], ['--prior 全零', ['fuse', fRecLate, '--prior', '0,0,0']],
    ['--prior 与 --states 长度不符', ['fuse', fRecLate, '--states', 'a,b', '--prior', '0.2,0.3,0.5']], ['--prior 非数', ['fuse', fRecLate, '--prior', 'a,b,c']],
    ['--likelihood-floor 0.9', ['fuse', fRecLate, '--likelihood-floor', '0.9']], ['--min-available 0', ['fuse', fRecLate, '--min-available', '0']],
    ['eval 无位置参数', ['eval']], ['eval 多个位置参数', ['eval', fEval, fEval]], ['eval 文件不存在', ['eval', path.join(tmp, 'missing.json')]], ['eval JSON 语法错误', ['eval', fBad]],
    ['eval 根类型错误', ['eval', fStr]], ['eval 行非对象', ['eval', fMixed]], ['eval 缺 posteriors 字段', ['eval', fNoSrc]], ['eval intermediate 缺 features 字段', ['eval', fPostOnly, '--mode', 'intermediate']],
    ['eval calibration 文件不存在', ['eval', fEval, '--calibration', path.join(tmp, 'nope.json')]], ['eval calibration 行非对象', ['eval', fEval, '--calibration', fMixed]],
    ['eval --ece-bins 51', ['eval', fEval, '--ece-bins', '51']], ['eval --weights 零', ['eval', fEval, '--weights', 'face=0']],
    ['reliability 文件不存在', ['reliability', path.join(tmp, 'missing.json')]], ['reliability 根类型错误', ['reliability', fStr]], ['reliability 行非对象', ['reliability', fMixed]],
    ['fuse 文件不存在', ['fuse', path.join(tmp, 'missing.json')]], ['fuse JSON 语法错误', ['fuse', fBad]],
    ['写失败 simulate', ['simulate', '--samples', '20', '--out', tmp]], ['写失败 eval', ['eval', fEval, '--out', tmp]], ['写失败 fuse', ['fuse', fRecLate, '--out', tmp]],
  ];
  const failedInvalid = [];
  for (const [label, args] of invalidCases) {
    const r = run(args);
    if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr))) failedInvalid.push({ label, status: r.status, stdoutLen: r.stdout.length, stderr: r.stderr.slice(0, 100) });
  }
  const invalidOk = failedInvalid.length === 0;

  // --- 接线静态契约 ---
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const symbols = ['FUSION_DEFAULTS', 'simulateMultimodalFusionData', 'estimateModalityReliability', 'fitFusionModels', 'fuseLate', 'fuseIntermediate', 'detectFusionConflict', 'fusionMetrics', 'ablateFusionModalities', 'evaluateFusion'];
  const idx = read('assets/js/index.js');
  const core = await import('../assets/js/index.js');
  const coreOk = idx.includes("from './fusion.js'") && symbols.every((s) => idx.includes(s) && core[s] === F[s]) && Object.keys(core).length >= 242 && Object.isFrozen(F.FUSION_DEFAULTS);
  const sw = read('sw.js');
  const swOk = sw.includes("'./assets/js/fusion.js'") && sw.indexOf("'./assets/js/fusion.js'") < sw.indexOf("'./assets/js/calibration-drift.js'");
  const pkg = JSON.parse(read('package.json'));
  const runAllTxt = read('tests/run-all.mjs');
  const ciTxt = read('.github/workflows/ci.yml');
  const ciCovTxt = read('tests/ci_coverage.mjs');
  const coreApiTxt = read('tests/core_api.mjs');
  const apiDoc = read('docs/API.md');
  const wiringOk = pkg.scripts['fusion:eval'] === 'node scripts/fusion_eval.mjs'
    && runAllTxt.includes("await runNode('fusion_tools.mjs')") && runAllTxt.includes("summary.push(['fusion_tools.mjs'")
    && ciTxt.includes('node tests/fusion_tools.mjs') && ciTxt.includes('Multimodal probabilistic fusion engine tools (Node only)')
    && ciCovTxt.includes("'fusion:eval': 'node scripts/fusion_eval.mjs'") && ciCovTxt.includes('fusion_tools.mjs')
    && coreApiTxt.includes("'FUSION_DEFAULTS'") && coreApiTxt.includes("'evaluateFusion'")
    && apiDoc.includes('`assets/js/fusion.js`') && apiDoc.includes('多模态概率融合引擎') && apiDoc.includes('FUSION_DEFAULTS') && apiDoc.includes('ACC-02')
    && symbols.every((s) => apiDoc.includes(s));
  const moduleSrc = read('assets/js/fusion.js');
  const pureOk = !/document\.|window\.|localStorage|indexedDB/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));

  const ok = simCliOk && simCliOk2 && customEvalOk && relCliOk && relSubOk && fuseCliOk && fuseCliOk2 && fuseCliOk3 && fuseCliOk4 && fuseCliOk5
    && evalCliOk && evalCliOk2 && evalCliOk3 && evalCliOk4 && evalCliOk5 && evalCliOk6 && degenOk && helpOk && invalidOk && coreOk && swOk && wiringOk && pureOk;
  check(`CLI 四子命令（simulate/reliability/fuse late+intermediate/eval late+intermediate 正向 + --out 逐字节一致 + 退化 8 类 + ${invalidCases.length} 类非法 exit 2 且 stdout 为空 + --help/-h）+ 接线静态契约（index.js 10 符号/≥242 导出、sw.js 预缓存、package.json fusion:eval、run-all、ci.yml、ci_coverage、core_api、docs/API 模块行与 CLI 节、无 DOM 依赖）`, ok,
    JSON.stringify({ simCliOk, simCliOk2, customEvalOk, relCliOk, relSubOk, fuseCliOk, fuseCliOk2, fuseCliOk3, fuseCliOk4, fuseCliOk5, evalCliOk, evalCliOk2, evalCliOk3, evalCliOk4, evalCliOk5, evalCliOk6, degenOk, helpOk, invalidOk, invalidCount: invalidCases.length, failedInvalid: failedInvalid.slice(0, 8), coreOk, swOk, wiringOk, pureOk }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
} catch (err) {
  check('CLI 四子命令 + 接线静态契约', false, String(err.stack || err));
}

console.log('\n===== 多模态概率融合引擎离线工具回归（候选批次 96 / 第九十六批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
