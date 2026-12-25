/**
 * tests/information_tools.mjs — 候选批次 95 / 第九十五批：信息论上限仪表盘离线工具回归
 *
 * 8 项检查：
 *  1) 默认值冻结、digamma、Shannon 熵、精确离散联合分布 MI 与退化；
 *  2) 分箱 MI / 条件熵 / 离散化（等频分位与等宽）、Miller–Madow 校正、缺失与退化；
 *  3) KSG kNN 互信息（手算 n=4 k=1 → 1/3 nats；相关高斯贴近理论；常数/打结/截断/跳过/退化）；
 *  4) 置换偏差校正 MI（复制/独立/相关高斯/离散；确定性；includeNull；alpha；退化）；
 *  5) 模态消融 bits（冗余、唯一贡献、协同 XOR、联合两比特、缺失作为类别、跳过计数、退化）；
 *  6) 人-人一致性噪声上限（手算 3×3、长表等价、非法评分、平局、单类别、bootstrap 确定性、退化）；
 *  7) 合成已知分布采样器与仪表盘汇总（理论 MI 对照、弱模态+强人-人上限未超限、超限告警、KSG/分箱、缺失、退化）；
 *  8) CLI 五子命令正向/退化/--out 一致/约 80 类非法 exit 2/--help + 接线静态契约。
 *
 * 全部为合成联合分布/合成样本/合成评分夹具，仅验证信息论估计与工具链；不代表真实读心、真实准确率、
 * 真实信息上限或实证人类上限；真实数据待 ACC-02。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as I from '../assets/js/information.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, tol = 2e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRoundtrip = (v) => same(v, clone(v));

// 合成夹具：相关高斯（rho=0.7, n=600 与 n=300）与独立样本
const GAUSS600 = I.simulateJointSamples('gaussian', { rho: 0.7, samples: 600, seed: 42 });
const GAUSS300 = I.simulateJointSamples('gaussian', { rho: 0.7, samples: 300, seed: 42 });

// ---------------------------------------------------------------------------
// 1) 默认值 / digamma / 熵 / 精确离散 MI
// ---------------------------------------------------------------------------
try {
  const D = I.INFORMATION_DEFAULTS;
  const frozenOk = Object.isFrozen(D) && Object.isFrozen(I.INFORMATION_DEFAULTS)
    && D.bins === 4 && D.minBins === 2 && D.maxBins === 32 && D.binning === 'quantile'
    && D.k === 3 && D.minK === 1 && D.maxK === 20 && D.permutations === 99 && D.maxPermutations === 2000
    && D.minSamples === 10 && D.ksgMaxSamples === 2000 && D.maxModalities === 16
    && D.bootstrapResamples === 200 && D.bootstrapMinValid === 20 && D.minRaters === 2 && D.minItems === 2
    && D.seed === 42 && D.alpha === 0.05 && D.simSamples === 500 && D.simSeed === 20261224
    && D.evidenceLevel === 'synthetic_or_toolchain_only' && D.schema === undefined;
  const digOk = near(I.digamma(1), -0.5772156649, 1e-9) && near(I.digamma(2) - I.digamma(1), 1, 1e-12)
    && near(I.digamma(5) - I.digamma(4), 0.25, 1e-12) && near(I.digamma(100), Math.log(100) - 1 / 200 - 1 / 120000, 1e-7)
    && Number.isNaN(I.digamma(0)) && Number.isNaN(I.digamma(-2)) && Number.isNaN(I.digamma(NaN)) && Number.isNaN(I.digamma(Infinity));
  const e1 = I.shannonEntropy([1, 1]);
  const e2 = I.shannonEntropy([3, 1]);
  const e3 = I.shannonEntropy([1, 1, 1, 1]);
  const e4 = I.shannonEntropy([2, 0, 0]);
  const e5 = I.shannonEntropy([1, -1, 'x', NaN]);
  const e6 = I.shannonEntropy([]);
  const e7 = I.shannonEntropy([0, 0]);
  const e8 = I.shannonEntropy('abc');
  const entOk = e1.available && e1.entropyBits === 1 && e1.nats === 0.693147 && e1.normalized === 1 && e1.categories === 2
    && e2.available && near(e2.entropyBits, 0.811278) && near(e2.normalized, 0.811278)
    && e3.entropyBits === 2 && e3.categories === 4 && e3.maxEntropyBits === 2
    && e4.available && e4.entropyBits === 0 && e4.categories === 1 && e4.normalized === 1
    && e5.available && e5.entropyBits === 0 && e5.invalidEntries === 3 && e5.warnings.includes('invalid-entries-skipped')
    && e6.available === false && e6.reason === 'zero-mass' && e7.available === false && e7.reason === 'no-valid-mass'
    && e8.available === false && e8.reason === 'invalid-input';
  const rawJoint = clone([[0.5, 0.25], [0, 0.25]]);
  const th = I.theoreticalMutualInformation(rawJoint);
  const thScaled = I.theoreticalMutualInformation([[5, 2.5], [0, 2.5]]);
  const thCopy = I.theoreticalMutualInformation([[0.5, 0], [0, 0.5]]);
  const thInd = I.theoreticalMutualInformation([[0.25, 0.25], [0.25, 0.25]]);
  const thRow = I.theoreticalMutualInformation([[0.3, 0.7]]);
  const thBad1 = I.theoreticalMutualInformation([]);
  const thBad2 = I.theoreticalMutualInformation([[1, -1]]);
  const thBad3 = I.theoreticalMutualInformation([[1, 2], [3]]);
  const thBad4 = I.theoreticalMutualInformation([[0, 0], [0, 0]]);
  const miOk = th.available && th.schema === 'microx-theoretical-mi' && th.noAccuracyClaim === true && th.evidenceLevel === 'synthetic_or_toolchain_only'
    && near(th.miBits, 0.311278) && near(th.hxBits, 0.811278) && near(th.hyBits, 1) && near(th.jointEntropyBits, 1.5)
    && near(th.conditionalEntropyBits, 0.5) && near(th.conditionalEntropyReverseBits, 0.688722)
    && near(th.normalizedMi, 0.383689) && near(th.uncertaintyCoefficientY, 0.311278) && th.rows === 2 && th.cols === 2 && th.totalMass === 1
    && same(rawJoint, [[0.5, 0.25], [0, 0.25]])
    && near(thScaled.miBits, th.miBits) && near(thScaled.hxBits, th.hxBits) && thScaled.totalMass === 10
    && thCopy.miBits === 1 && thCopy.normalizedMi === 1 && thInd.miBits === 0
    && thRow.miBits === 0 && thRow.hxBits === 0 && near(thRow.hyBits, 0.881291) && thRow.conditionalEntropyBits === 0
    && thBad1.available === false && thBad1.reason === 'invalid-joint' && thBad2.reason === 'invalid-joint'
    && thBad3.reason === 'invalid-joint' && thBad4.reason === 'zero-mass';
  const ok = frozenOk && digOk && entOk && miOk && isRoundtrip(th) && isRoundtrip(e2);
  check('默认值冻结 + digamma（ψ(1)=−γ/递推/大参数/非法 NaN）+ Shannon 熵（bits/归一化/非法条目/零质量）+ 精确离散联合 MI（非对称手算/缩放不变/独立与退化）', ok,
    JSON.stringify({ frozenOk, digOk, entOk, miOk, th: { mi: th.miBits, cond: th.conditionalEntropyBits, norm: th.normalizedMi }, e2: { h: e2.entropyBits, norm: e2.normalized } }));
} catch (err) {
  check('默认值冻结 + digamma + Shannon 熵 + 精确离散联合 MI', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 2) 分箱 MI / 条件熵 / 离散化
// ---------------------------------------------------------------------------
try {
  // 与 theory 非对称联合 (a,c)=20,(a,d)=10,(b,c)=0,(b,d)=10 完全一致（n=40）
  const x = [...Array(30).fill('a'), ...Array(10).fill('b')];
  const y = [...Array(20).fill('c'), ...Array(20).fill('d')];
  const rx = clone(x); const ry = clone(y);
  const m = I.mutualInformationBinned(x, y);
  const mNone = I.mutualInformationBinned(x, y, { biasCorrection: 'none' });
  const c = I.conditionalEntropyBinned(x, y);
  const mOk = m.available && m.schema === 'microx-mutual-information' && m.noAccuracyClaim === true
    && near(m.miBits, 0.311278) && near(m.hxBits, 0.811278) && m.hyBits === 1 && near(m.hxyBits, 1.5)
    && m.biasEstimateBits === 0 && near(m.miBitsCorrected, 0.311278) && m.biasCorrection === 'miller-madow'
    && near(m.conditionalEntropyBits, 0.5) && near(m.conditionalEntropyCorrectedBits, 0.5 + 1 / (80 * Math.LN2), 2e-6)
    && near(m.conditionalEntropyReverseBits, 0.688722) && near(m.normalizedMi, 0.383689) && near(m.uncertaintyY, 0.311278)
    && m.n === 40 && m.skippedPairs === 0 && m.observedBinsX === 2 && m.observedBinsY === 2 && m.observedCells === 3
    && m.categorical === false && m.binningInfo.x.mode === 'categorical' && same(m.binningInfo.x.categories, ['a', 'b'])
    && same(m.binningInfo.y.categories, ['c', 'd']) && m.warnings.length === 0
    && mNone.miBitsCorrected === mNone.miBits && mNone.conditionalEntropyCorrectedBits === mNone.conditionalEntropyBits
    && c.schema === 'microx-conditional-entropy' && c.available && near(c.conditionalEntropyBits, 0.5) && c.miBits === m.miBits
    && same(x, rx) && same(y, ry) && isRoundtrip(m) && isRoundtrip(c);
  // 稀疏 2×2 独立表 (3,2,2,3) n=10：M-M 偏差可负/校正公式精确
  const x1 = [...Array(5).fill('a'), ...Array(5).fill('b')];
  const y1 = ['c', 'c', 'c', 'd', 'd', 'c', 'c', 'd', 'd', 'd'];
  const sp = I.mutualInformationBinned(x1, y1, { categorical: true });
  const mmBias = (2 + 2 - 4 - 1) / (2 * 10 * Math.LN2);
  const spOk = sp.available && sp.n === 10 && sp.observedCells === 4 && near(sp.biasEstimateBits, mmBias)
    && near(sp.miBitsCorrected, Math.max(0, sp.miBits - mmBias)) && sp.warnings.includes('small-sample')
    && sp.observedBinsX === 2;
  // 偏移常数验证（消除舍入猜测）
  const dq = I.discretizeValues([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, null, NaN], { bins: 4 });
  const dw = I.discretizeValues([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, null, NaN], { bins: 4, binning: 'equal-width' });
  const dconst = I.discretizeValues([5, 5, 5], { bins: 4 });
  const dempty = I.discretizeValues(['a', 'b'], { bins: 4 });
  const dbad = I.discretizeValues('abc', { bins: 4 });
  const discOk = dq.available && dq.binning === 'quantile' && same(dq.edges, [3, 5, 8])
    && same(dq.codes, [0, 0, 0, 1, 1, 2, 2, 2, 3, 3, null, null]) && dq.validCount === 10 && dq.missingCount === 2 && dq.bins === 4 && dq.requestedBins === 4
    && dw.available && dw.binning === 'equal-width' && same(dw.edges, [3.25, 5.5, 7.75])
    && same(dw.codes, [0, 0, 0, 1, 1, 2, 2, 3, 3, 3, null, null])
    && dconst.available && dconst.observedBins === 1 && same(dconst.codes, [0, 0, 0])
    && dempty.available === false && dempty.reason === 'no-numeric-values' && same(dempty.codes, [null, null])
    && dbad.available === false && dbad.reason === 'invalid-input';
  // 数值分箱 gaussian 300（4 分位箱）快照
  const gb = I.mutualInformationBinned(GAUSS300.x, GAUSS300.y, { bins: 4 });
  const gbOk = gb.available && near(gb.miBits, 0.358944) && near(gb.biasEstimateBits, -0.02164) && near(gb.miBitsCorrected, 0.380584)
    && gb.n === 300 && gb.binningInfo.x.mode === 'binned' && gb.binningInfo.x.bins === 4 && gb.binningInfo.x.edges.length === 3
    && gb.miBitsCorrected <= GAUSS300.theoretical.miBits + 0.05;
  // 缺失对/常数/退化
  const xm = [1, 2, null, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const ym = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const mm = I.mutualInformationBinned(xm, ym, { bins: 2 });
  const mconst = I.mutualInformationBinned([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], { bins: 2 });
  const mfew = I.mutualInformationBinned([1, 2, 3], [1, 2, 3]);
  const mempty = I.mutualInformationBinned([], []);
  const mlen = I.mutualInformationBinned([1, 2], [1]);
  const minv = I.mutualInformationBinned('a', [1]);
  const mnull = I.mutualInformationBinned([null, undefined, NaN, ''], [1, 2, 3, 4]);
  const degOk = mm.available && mm.n === 11 && mm.skippedPairs === 1 && mm.warnings.includes('missing-pairs-skipped')
    && mconst.available && mconst.miBits === 0 && mconst.warnings.includes('constant-variable')
    && mfew.available === false && mfew.reason === 'too-few-samples' && mfew.n === 3 && mfew.minSamples === 10
    && mempty.reason === 'empty-input' && mlen.reason === 'length-mismatch' && minv.reason === 'invalid-input' && mnull.reason === 'no-valid-pairs';
  const ok = mOk && spOk && discOk && gbOk && degOk;
  check('分箱 MI/条件熵：类别精确计数手算、Miller–Madow 偏差与校正公式、离散化等频/等宽/常数/无切分、相关高斯分箱快照、缺失/常数/样本不足/空/错长/全缺失退化', ok,
    JSON.stringify({ mOk, spOk, discOk, gbOk, degOk, m: { mi: m.miBits, corr: m.miBitsCorrected, condCorr: m.conditionalEntropyCorrectedBits }, sp: { mi: sp.miBits, bias: sp.biasEstimateBits, corr: sp.miBitsCorrected } }));
} catch (err) {
  check('分箱 MI/条件熵/离散化', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 3) KSG kNN 互信息
// ---------------------------------------------------------------------------
try {
  // 手算 n=4, k=1：点 (0,0),(1,0),(0,1),(4,4) → I = ψ(1) − (1/4)Σ[ψ(n_x+1)+ψ(n_y+1)] + ψ(4) = 1/3 nats
  const hand = I.mutualInformationKSG([0, 1, 0, 4], [0, 0, 1, 4], { k: 1, minSamples: 4 });
  const handOk = hand.available && hand.schema === 'microx-mutual-information-ksg' && hand.estimator === 'ksg' && hand.n === 4 && hand.k === 1
    && near(hand.miNats, 1 / 3) && near(hand.miBits, (1 / 3) / Math.LN2) && hand.clamped === false && hand.constantVariable === false && hand.warnings.length === 0;
  // 相关高斯 n=600 k=3 → 贴近理论 0.485715 bits
  const rk = clone(GAUSS600.x); const rky = clone(GAUSS600.y);
  const k600 = I.mutualInformationKSG(GAUSS600.x, GAUSS600.y, { k: 3 });
  const k600Ok = k600.available && k600.n === 600 && k600.k === 3 && near(k600.miBits, 0.486218, 2e-6)
    && near(k600.miNats, 0.486218 * Math.LN2, 2e-6) && Math.abs(k600.miBits - GAUSS600.theoretical.miBits) < 0.01
    && same(GAUSS600.x, rk) && same(GAUSS600.y, rky) && isRoundtrip(k600);
  // 负相关高斯 rho=-0.6 n=500 k=3（理论 0.321928 bits）
  const g2 = I.simulateJointSamples('gaussian', { rho: -0.6, samples: 500, seed: 7 });
  const k2 = I.mutualInformationKSG(g2.x, g2.y, { k: 3 });
  const k2Ok = k2.available && near(g2.theoretical.miBits, 0.321928) && Math.abs(k2.miBits - 0.321928) < 0.06 && Math.abs(k2.miBits - 0.369806) < 2e-6;
  // 独立高斯 rho=0 n=400 k=3 → 原始值应接近 0
  const g3 = I.simulateJointSamples('gaussian', { rho: 0, samples: 400, seed: 9 });
  const k3 = I.mutualInformationKSG(g3.x, g3.y, { k: 3 });
  const k3Ok = g3.theoretical.miBits === 0 && k3.available && near(k3.miBitsRaw, 0.020517, 2e-6) && Math.abs(k3.miBitsRaw) < 0.08;
  // 常数变量 → 0 bits 且告警
  const kconst = I.mutualInformationKSG([0, 1, 0, 4, 2, 3], [5, 5, 5, 5, 5, 5], { k: 1, minSamples: 4 });
  const kconstOk = kconst.available && kconst.miNats === 0 && kconst.miBits === 0 && kconst.constantVariable === true && kconst.warnings.includes('constant-variable');
  // 打结（离散重复点）→ ties-detected 退化
  const kties = I.mutualInformationKSG([1, 2, 1, 2, 1, 2, 1, 2, 1, 2], [1, 1, 2, 2, 1, 1, 2, 2, 1, 2], { k: 1 });
  const ktiesOk = kties.available === false && kties.reason === 'ties-detected' && kties.tiedPoints === 10 && kties.warnings.includes('ksg-ties-violate-continuity-assumption');
  // 截断与跳过缺失
  const g4 = I.simulateJointSamples('gaussian', { rho: 0.5, samples: 30, seed: 3 });
  const ktr = I.mutualInformationKSG(g4.x, g4.y, { k: 3, maxSamples: 20 });
  const ktrOk = ktr.available && ktr.n === 20 && ktr.truncated === 10 && ktr.maxSamples === 20 && near(ktr.miBits, 0.335824) && ktr.warnings.includes('samples-truncated');
  const gx = g4.x.slice(0, 25); const gy = g4.y.slice(0, 25);
  gx[0] = NaN; gy[1] = null; gx[2] = 'x';
  const ksk = I.mutualInformationKSG(gx, gy, { k: 3 });
  const kskOk = ksk.available && ksk.n === 22 && ksk.skippedPairs === 3 && ksk.warnings.includes('invalid-pairs-skipped') && near(ksk.miBits, 0.167586);
  // 退化
  const kfew = I.mutualInformationKSG([1, 2, 3, 4, 5], [2, 1, 4, 3, 5], { k: 3 });
  const kempty = I.mutualInformationKSG([], []);
  const klen = I.mutualInformationKSG([1, 2], [1]);
  const kinv = I.mutualInformationKSG(null, [1]);
  const kclamp = I.mutualInformationKSG(GAUSS600.x.slice(0, 40), GAUSS600.y.slice(0, 40), { k: 999 });
  const degOk = kfew.available === false && kfew.reason === 'too-few-samples' && kfew.n === 5 && kfew.minRequired === 10
    && kempty.reason === 'empty-input' && klen.reason === 'length-mismatch' && kinv.reason === 'invalid-input'
    && kclamp.available && kclamp.k === 20 && kclamp.n === 40;
  const ok = handOk && k600Ok && k2Ok && k3Ok && kconstOk && ktiesOk && ktrOk && kskOk && degOk;
  check('KSG kNN 互信息：n=4 k=1 手算 1/3 nats→0.480898 bits；相关高斯 n=600 k=3 实测 0.486218 贴近理论 0.485715（差<0.01）；负相关/独立；常数 0；打结 ties-detected；截断/跳过缺失；k 夹取与退化', ok,
    JSON.stringify({ hand: { nats: hand.miNats, bits: hand.miBits }, k600: { nats: k600.miNats, bits: k600.miBits, theory: GAUSS600.theoretical.miBits }, k2: k2.miBits, k3: k3.miBitsRaw, ktr: ktr.miBits, ksk: ksk.miBits, degOk }));
} catch (err) {
  check('KSG kNN 互信息', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 4) 置换偏差校正 MI
// ---------------------------------------------------------------------------
try {
  // 复制（完全相关）n=300 seed=7：MI≈1 bit，置换后≈0，p=1/100
  const cp = I.simulateJointSamples('copy', { samples: 300, seed: 7 });
  const pc = I.permutationBiasCorrectedMI(cp.x, cp.y, { categorical: true, permutations: 99, seed: 42 });
  const pc2 = I.permutationBiasCorrectedMI(cp.x, cp.y, { categorical: true, permutations: 99, seed: 42 });
  const copyOk = pc.available && pc.schema === 'microx-mi-permutation' && pc.method === 'binned' && pc.n === 300 && pc.permutations === 99
    && near(pc.observedBits, 0.997947) && near(pc.nullMeanBits, 0.002662) && near(pc.correctedBits, 0.995285)
    && near(pc.biasEstimateBits, pc.nullMeanBits) && near(pc.nullSdBits, 0.003807) && near(pc.nullQuantile95Bits, 0.009976)
    && near(pc.nullMinBits, 0.000006) && near(pc.nullMaxBits, 0.021179)
    && near(pc.correctedBits, Math.max(0, pc.observedRawBits - pc.nullMeanBits)) && pc.observedRawBits === pc.observedBits
    && pc.pValue === 0.01 && near(pc.zScore, 261.462399, 2e-5) && pc.significant === true && pc.alpha === 0.05
    && pc.nullDistribution === undefined && pc.estimator && pc.estimator.schema === 'microx-mutual-information'
    && pc.options.method === 'binned' && pc.options.categorical === true && pc.options.seed === 42 && same(pc, pc2) && isRoundtrip(pc);
  // 独立 n=500 seed=42 → 观测与校正接近 0、不显著（honest p>0.05）
  const ind = I.simulateJointSamples('independent', { samples: 500, seed: 42 });
  const pi = I.permutationBiasCorrectedMI(ind.x, ind.y, { categorical: true, permutations: 99, seed: 42 });
  const indOk = pi.available && near(pi.observedBits, 0.002995) && near(pi.nullMeanBits, 0.001202) && near(pi.correctedBits, 0.001793)
    && near(pi.nullSdBits, 0.001794) && pi.pValue === 0.12 && near(pi.zScore, 0.999694)
    && pi.significant === false && pi.correctedBits < 0.01 && pi.nullMeanBits < 0.01;
  // 相关高斯 n=600：分箱置换校正（99 次，p=0.01）与 KSG 置换校正（39 次，p=0.025，few-permutations 告警）
  const pb = I.permutationBiasCorrectedMI(GAUSS600.x, GAUSS600.y, { method: 'binned', bins: 4, permutations: 99, seed: 42 });
  const pk = I.permutationBiasCorrectedMI(GAUSS600.x, GAUSS600.y, { method: 'ksg', k: 3, permutations: 39, seed: 42 });
  const gOk = pb.available && near(pb.observedBits, 0.327856) && near(pb.nullMeanBits, 0.011343) && near(pb.correctedBits, 0.316513)
    && near(pb.nullSdBits, 0.006048) && pb.pValue === 0.01 && near(pb.zScore, 52.333339, 2e-5) && pb.significant === true
    && pk.available && pk.method === 'ksg' && pk.n === 600 && near(pk.observedBits, 0.486218) && near(pk.nullMeanBits, 0.000406)
    && near(pk.correctedBits, 0.485812) && near(pk.nullSdBits, 0.051983) && pk.pValue === 0.025 && near(pk.zScore, 9.345579, 2e-5)
    && pk.significant === true && pk.warnings.includes('few-permutations') && pk.estimator.miBits === pk.observedBits;
  // includeNull / alpha / 不同 seed / 确定性
  const incl = I.permutationBiasCorrectedMI(cp.x, cp.y, { categorical: true, permutations: 9, seed: 42, includeNull: true, alpha: 0.01 });
  const qIndex = Math.min(9 - 1, Math.max(0, Math.ceil(0.95 * 9) - 1));
  const inclSorted = incl.nullDistribution.slice().sort((a, b) => a - b);
  const modOk = incl.available && incl.permutations === 9 && incl.nullDistribution.length === 9 && near(incl.nullQuantile95Bits, inclSorted[qIndex])
    && incl.pValue === 0.1 && incl.alpha === 0.01 && incl.significant === false && incl.warnings.includes('few-permutations')
    && !pc.warnings.includes('few-permutations');
  const diffSeed = I.permutationBiasCorrectedMI(cp.x, cp.y, { categorical: true, permutations: 9, seed: 43 });
  const seedOk = diffSeed.available && !same(incl.nullDistribution, diffSeed.nullDistribution) && diffSeed.options.seed === 43;
  // 退化
  const d1 = I.permutationBiasCorrectedMI([1, 2, 3], [1, 2, 3], { categorical: true });
  const d2 = I.permutationBiasCorrectedMI([1, 2, 1, 2, 1, 2, 1, 2, 1, 2], [1, 1, 2, 2, 1, 1, 2, 2, 1, 2], { method: 'ksg', k: 1 });
  const d3 = I.permutationBiasCorrectedMI([], []);
  const d4 = I.permutationBiasCorrectedMI([1], [1, 2]);
  const d5 = I.permutationBiasCorrectedMI('x', []);
  const degOk = d1.available === false && d1.reason === 'too-few-samples' && d1.observed && d1.observed.reason === 'too-few-samples'
    && d2.available === false && d2.reason === 'ties-detected' && d2.method === 'ksg' && d2.observed.reason === 'ties-detected'
    && d3.reason === 'empty-input' && d4.reason === 'length-mismatch' && d5.reason === 'invalid-input';
  const ok = copyOk && indOk && gOk && modOk && seedOk && degOk;
  check('置换偏差校正 MI：复制(≈1 bit, 偏差 0.002662, 校正 0.995285, p=0.01)、独立(校正≈0, p=0.12 不显著)、相关高斯分箱(p=0.01)与 KSG(p=0.025, 校正 0.485812 贴近理论)、includeNull/alpha/换种子/确定性、样本不足/打结/空/错长/非法退化', ok,
    JSON.stringify({ copyOk, indOk, gOk, modOk, seedOk, degOk, copy: { obs: pc.observedBits, corr: pc.correctedBits, p: pc.pValue }, ind: { obs: pi.observedBits, corr: pi.correctedBits, p: pi.pValue }, ksg: { obs: pk.observedBits, corr: pk.correctedBits, p: pk.pValue } }));
} catch (err) {
  check('置换偏差校正 MI', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 5) 模态消融 bits
// ---------------------------------------------------------------------------
try {
  // 完全冗余：target 交替 A/B，m1=m2=target，m3 与 target 独立（周期 3）
  const rows = [];
  for (let i = 0; i < 300; i++) {
    const yv = i % 2 === 0 ? 'A' : 'B';
    rows.push({ target: yv, m1: yv, m2: yv, m3: i % 3 === 0 ? 'p' : 'q' });
  }
  const rowsClone = clone(rows);
  const ab = I.modalityAblationBits(rows, { target: 'target', modalities: ['m1', 'm2', 'm3'] });
  const byKey = Object.fromEntries(ab.modalities.map((m) => [m.key, m]));
  const redOk = ab.available && ab.schema === 'microx-modality-ablation' && ab.noAccuracyClaim === true && ab.target === 'target'
    && ab.n === 300 && ab.invalidRows === 0 && ab.skippedRows === 0 && ab.targetEntropyBits === 1 && near(ab.targetEntropyCorrectedBits, 1.002404)
    && near(ab.fullBits, 0.997596) && ab.fullRawBits === 1 && near(ab.sumSoloBits, 1.997596) && ab.sumUniqueBits === 0
    && near(ab.totalRedundancyBits, 1) && ab.synergyBits === 0 && same(ab.ranking, ['m1', 'm2', 'm3']) && ab.topModality === 'm1'
    && near(byKey.m1.uniqueBits, 0) && near(byKey.m1.soloBits, 0.997596) && byKey.m1.soloRawBits === 1 && near(byKey.m1.leaveOneOutBits, 0.997596)
    && byKey.m1.share === 0 && byKey.m1.observedCategories === 2 && byKey.m1.missingCount === 0
    && near(byKey.m3.soloBits, 0.002404) && byKey.m3.soloRawBits === 0 && near(byKey.m3.leaveOneOutBits, 0.997596) && byKey.m3.uniqueBits === 0
    && ab.warnings.length === 0 && same(rows, rowsClone) && isRoundtrip(ab);
  // 联合两比特：目标 4 类 = (m1, m2)，m3 独立
  const rowsD = [];
  for (let i = 0; i < 400; i++) {
    const t = Math.floor(i / 100);
    rowsD.push({ target: `T${t}`, m1: t >> 1 ? 'hi' : 'lo', m2: t & 1 ? 'one' : 'zero', m3: ['u', 'v', 'w'][i % 3] });
  }
  const abD = I.modalityAblationBits(rowsD, { target: 'target', modalities: ['m1', 'm2', 'm3'] });
  const dKey = Object.fromEntries(abD.modalities.map((m) => [m.key, m]));
  const disjointOk = abD.available && abD.n === 400 && abD.targetEntropyBits === 2 && near(abD.targetEntropyCorrectedBits, 2.00541)
    && near(abD.fullBits, 1.99459) && abD.fullRawBits === 2 && near(abD.sumSoloBits, 2.007349) && near(abD.sumUniqueBits, 1.978144)
    && near(abD.totalRedundancyBits, 0.012759) && abD.synergyBits === 0
    && near(dKey.m1.uniqueBits, 0.989072) && near(dKey.m2.uniqueBits, 0.989072) && dKey.m3.uniqueBits === 0
    && near(dKey.m1.soloBits, 0.998197) && dKey.m1.soloRawBits === 1 && near(dKey.m1.leaveOneOutBits, 1.005518) && near(dKey.m1.leaveOneOutRawBits, 1.000108)
    && near(dKey.m1.share, 0.5) && near(dKey.m2.share, 0.5) && dKey.m3.share === 0 && near(dKey.m3.soloBits, 0.010955)
    && near(dKey.m3.leaveOneOutBits, 1.99459) && dKey.m1.observedCategories === 2 && dKey.m3.observedCategories === 3
    && same(abD.ranking, ['m1', 'm2', 'm3']) && abD.topModality === 'm1';
  // XOR 协同：单独 MI≈0，联合 MI≈1
  const rowsX = [];
  for (let i = 0; i < 400; i++) {
    const m1 = i % 2 === 0 ? 'x' : 'y';
    const m2 = Math.floor(i / 2) % 2 === 0 ? 'p' : 'q';
    rowsX.push({ target: m1 === 'x' ? m2 : (m2 === 'p' ? 'q' : 'p'), m1, m2 });
  }
  const abX = I.modalityAblationBits({ rows: rowsX, target: 'target', modalities: ['m1', 'm2'] });
  const xKey = Object.fromEntries(abX.modalities.map((m) => [m.key, m]));
  const xorOk = abX.available && near(abX.fullBits, 0.998197) && abX.fullRawBits === 1 && near(abX.sumSoloBits, 0.003606) && near(abX.sumUniqueBits, 1.992788)
    && near(abX.totalRedundancyBits, -0.994591) && near(abX.synergyBits, 0.994591)
    && near(xKey.m1.uniqueBits, 0.996394) && near(xKey.m2.uniqueBits, 0.996394) && near(xKey.m1.soloBits, 0.001803) && xKey.m1.soloRawBits === 0
    && near(xKey.m1.leaveOneOutBits, 0.001803) && near(xKey.m1.share, 0.5) && same(abX.ranking, ['m1', 'm2']) && abX.topModality === 'm1';
  // 缺失与跳过计数（直接模块可含非对象行）
  const rowsSkip = [null, 5, { target: 'A', m: 'p' }, { target: null, m: 'q' }, { target: 'B', m: null }, ...Array.from({ length: 10 }, (_, i) => ({ target: i % 2 ? 'A' : 'B', m: i % 2 ? 'p' : 'q' }))];
  const abS = I.modalityAblationBits(rowsSkip, { target: 'target', modalities: ['m'], minSamples: 5 });
  const skipOk = abS.available && abS.n === 12 && abS.invalidRows === 2 && abS.skippedRows === 3 && near(abS.fullBits, 0.939888)
    && abS.modalities[0].missingCount === 1 && abS.modalities[0].missingShare === 0.083333 && abS.modalities[0].observedCategories === 3
    && near(abS.modalities[0].uniqueBits, 0.939888) && same(abS.warnings, ['invalid-rows-skipped', 'target-missing-skipped', 'single-modality', 'small-sample', 'modality-missing-as-category']);
  // 全部缺失模态 → constant-modality + modality-all-missing，unique 0
  const rowsAllMissing = rows.map((r) => ({ ...r, m3: null }));
  const abM = I.modalityAblationBits(rowsAllMissing, { target: 'target', modalities: ['m1', 'm3'] });
  const missKey = Object.fromEntries(abM.modalities.map((m) => [m.key, m]));
  const missOk = abM.available && missKey.m3.missingCount === 300 && missKey.m3.missingShare === 1 && missKey.m3.uniqueBits === 0
    && abM.warnings.includes('modality-all-missing:m3') && abM.warnings.includes('constant-modality:m3') && abM.warnings.includes('modality-missing-as-category');
  // 列配置由 meta 对象提供 + 数值模态分箱
  const rowsNum = rowsD.map((r, i) => ({ ...r, num: (r.m1 === 'hi' ? 10 : -10) + (i % 7) * 0.3 }));
  const abMeta = I.modalityAblationBits({ rows: rowsNum, target: 'target', modalities: ['num', 'm3'] });
  const abOpts = I.modalityAblationBits(rowsNum, { target: 'target', modalities: ['num', 'm3'] });
  const metaOk = abMeta.available && same(abMeta.modalities, abOpts.modalities) && same(abMeta.ranking, abOpts.ranking)
    && abMeta.modalities[0].key === 'num' && abMeta.modalities[0].uniqueBits > 0.9;
  // 退化
  const d1 = I.modalityAblationBits([]);
  const d2 = I.modalityAblationBits([1, 2, 3]);
  const d3 = I.modalityAblationBits([{ target: 'A' }, { target: 'B' }], { target: 'target' });
  const d4 = I.modalityAblationBits(rows, { target: 'target', modalities: ['m1', 'm2', 'm3'], maxModalities: 2 });
  const d5 = I.modalityAblationBits(rows, { target: 'nope', modalities: ['m1'] });
  const d6 = I.modalityAblationBits([...Array(5)].map((_, i) => ({ target: i % 2, m: i % 3 })), { target: 'target' });
  const d7 = I.modalityAblationBits('x');
  const degOk = d1.available === false && d1.reason === 'empty-input' && d2.reason === 'no-valid-rows' && d2.invalidRows === 3
    && d3.reason === 'no-modalities' && d4.reason === 'too-many-modalities' && d4.modalities === 3 && d4.maxModalities === 2
    && d5.reason === 'no-valid-target' && d6.reason === 'too-few-samples' && d6.n === 5 && d7.reason === 'invalid-input';
  const ok = redOk && disjointOk && xorOk && skipOk && missOk && metaOk && degOk;
  check('模态消融 bits：完全冗余(full 0.997596/Σ单独 1.997596/唯一 0/冗余 1)、联合两比特(唯一各 0.989072/占比各 0.5/噪声唯一 0)、XOR 协同(solo≈0/full 0.998197/协同 0.994591)、缺失作为类别与跳过计数、全缺失告警、meta 配置等价、7 类退化', ok,
    JSON.stringify({ redOk, disjointOk, xorOk, skipOk, missOk, metaOk, degOk }));
} catch (err) {
  check('模态消融 bits', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 6) 人-人一致性噪声上限
// ---------------------------------------------------------------------------
try {
  const ratings = [['A', 'A', 'A'], ['A', 'A', 'B'], ['A', 'B', 'B']];
  const rc = clone(ratings);
  const c = I.estimateNoiseCeiling(ratings, { bootstrapResamples: 50, seed: 42, minItems: 2 });
  const c2 = I.estimateNoiseCeiling(ratings, { bootstrapResamples: 50, seed: 42, minItems: 2 });
  const handOk = c.available && c.schema === 'microx-noise-ceiling' && c.noAccuracyClaim === true && c.form === 'items'
    && c.itemsUsed === 3 && c.skippedItems === 0 && c.invalidRatings === 0 && c.tieItems === 0 && c.ratingsUsed === 9 && c.categories === 2
    && near(c.pairwiseAgreement, 0.555556) && near(c.chanceAgreement, 0.555556) && c.kappa === 0 && c.accuracyCeiling === c.pairwiseAgreement
    && near(c.looConsensusAccuracy, 0.555556) && near(c.informationCeilingBits, 0.06991) && near(c.informationCeilingCorrectedBits, 0.06991)
    && near(c.conditionalEntropyBits, 0.848386) && near(c.raterEntropyBits, 0.918296) && near(c.consensusEntropyBits, 0.503258)
    && near(c.ceilingFraction, 0.07613) && near(c.ceilingFractionRaw, 0.07613) && same(c.warnings, ['small-sample'])
    && c.bootstrap.performed === true && c.bootstrap.resamples === 50 && c.bootstrap.validResamples === 50 && c.bootstrap.sufficient === true
    && same(c.bootstrap.pairwiseAgreementCI95, [0.333333, 0.95]) && same(c.bootstrap.kappaCI95, [-0.5, 0.357143])
    && same(c.bootstrap.looConsensusAccuracyCI95, [0.222222, 0.975]) && same(c.bootstrap.informationCeilingBitsCI95, [0, 0.31976])
    && same(c.bootstrap.informationCeilingCorrectedBitsCI95, [0, 0.31976]) && same(c.bootstrap.ceilingFractionCI95, [0, 0.322639])
    && same(c, c2) && same(ratings, rc) && isRoundtrip(c);
  // 长表/对象形式等价
  const long = { annotations: [
    { item: 'i1', rater: 'r1', label: 'A' }, { item: 'i1', rater: 'r2', label: 'A' }, { item: 'i1', rater: 'r3', label: 'A' },
    { item: 'i2', rater: 'r1', label: 'A' }, { item: 'i2', rater: 'r2', label: 'A' }, { item: 'i2', rater: 'r3', label: 'B' },
    { item: 'i3', rater: 'r1', label: 'A' }, { item: 'i3', rater: 'r2', label: 'B' }, { item: 'i3', rater: 'r3', label: 'B' },
  ] };
  const cLong = I.estimateNoiseCeiling(long, { bootstrapResamples: 50, seed: 42, minItems: 2 });
  const cItems = I.estimateNoiseCeiling({ items: ratings }, { bootstrapResamples: 50, seed: 42, minItems: 2 });
  const cRatingsArr = I.estimateNoiseCeiling({ ratings: ratings }, { bootstrapResamples: 50, seed: 42, minItems: 2 });
  const cObjItems = I.estimateNoiseCeiling(ratings.map((r) => ({ ratings: r })), { bootstrapResamples: 50, seed: 42, minItems: 2 });
  const formOk = cLong.form === 'long' && cItems.form === 'items' && cRatingsArr.form === 'items' && cObjItems.form === 'item-objects'
    && same(cLong.bootstrap, c.bootstrap) && same(cItems.bootstrap, c.bootstrap) && same(cRatingsArr.bootstrap, c.bootstrap) && same(cObjItems.bootstrap, c.bootstrap)
    && cLong.pairwiseAgreement === c.pairwiseAgreement && cLong.informationCeilingBits === c.informationCeilingBits && cItems.itemsUsed === 3 && cObjItems.itemsUsed === 3;
  // 非法评分与跳过条目
  const cInv = I.estimateNoiseCeiling([['A', 'A', null], ['B', null], ['A', 'B', '']], { minRaters: 2, minItems: 1, bootstrap: false });
  const invOk = cInv.available && cInv.itemsUsed === 2 && cInv.skippedItems === 1 && cInv.invalidRatings === 3 && cInv.tieItems === 1
    && cInv.ratingsUsed === 4 && cInv.pairwiseAgreement === 0.5 && cInv.chanceAgreement === 0.625 && near(cInv.kappa, -0.333333)
    && near(cInv.looConsensusAccuracy, 0.5) && near(cInv.informationCeilingBits, 0.122556) && near(cInv.ceilingFraction, 0.151066)
    && cInv.bootstrap.performed === false && cInv.bootstrap.validResamples === 0
    && same(cInv.warnings, ['small-sample', 'tie-items-first-occurrence-consensus', 'items-skipped', 'invalid-ratings-skipped']);
  // 平局：2 标注者互相反对 → 一致率 0、κ=-1，但留一共识（即对方）与评分者完全互信息=1 bit（依赖≠正确，见边界说明）
  const cTie = I.estimateNoiseCeiling([['A', 'B']], { minRaters: 2, minItems: 1, bootstrap: false });
  const tieOk = cTie.available && cTie.tieItems === 1 && cTie.pairwiseAgreement === 0 && cTie.chanceAgreement === 0.5 && cTie.kappa === -1
    && cTie.looConsensusAccuracy === 0 && cTie.informationCeilingBits === 1 && near(cTie.informationCeilingCorrectedBits, 0.639326) && near(cTie.ceilingFraction, 0.639326)
    && cTie.warnings.includes('tie-items-first-occurrence-consensus');
  // 单类别
  const cOne = I.estimateNoiseCeiling([['A', 'A'], ['A', 'A'], ['A', 'A']], { minItems: 2, bootstrap: false });
  const oneOk = cOne.available && cOne.pairwiseAgreement === 1 && cOne.chanceAgreement === 1 && cOne.kappa === null && cOne.informationCeilingBits === 0
    && cOne.informationCeilingCorrectedBits === 0 && cOne.ceilingFraction === null && cOne.raterEntropyBits === 0 && cOne.warnings.includes('single-category');
  // 数值评分规范化（四舍五入 6 位后作类别）
  const cNum = I.estimateNoiseCeiling([[0.1, 0.1, 0.2], [0.5, 0.5, 0.5], [0.9, 0.9, 0.8]], { minItems: 2, bootstrap: false });
  const numOk = cNum.available && near(cNum.pairwiseAgreement, 0.555556) && near(cNum.kappa, 0.419355) && near(cNum.informationCeilingBits, 1.584963)
    && cNum.categories === 5 && near(cNum.informationCeilingCorrectedBits, 1.424663) && near(cNum.raterEntropyBits, 2.19716)
    && near(cNum.ceilingFractionRaw, 0.721369) && near(cNum.ceilingFraction, 0.648411);
  // 退化
  const d1 = I.estimateNoiseCeiling([]);
  const d2 = I.estimateNoiseCeiling([1, 2, 3]);
  const d3 = I.estimateNoiseCeiling([['A', 'A'], ['A']]);
  const d4 = I.estimateNoiseCeiling([['A', 'A']]);
  const d5 = I.estimateNoiseCeiling('x');
  const d6 = I.estimateNoiseCeiling([['A', null], [null, 'B']]);
  const degOk = d1.available === false && d1.reason === 'empty-input' && d2.reason === 'invalid-ratings' && d5.reason === 'invalid-ratings'
    && d3.reason === 'too-few-items' && d3.itemsUsed === 1 && d4.reason === 'too-few-items' && d6.reason === 'no-valid-items' && d6.skippedItems === 2;
  const ok = handOk && formOk && invOk && tieOk && oneOk && numOk && degOk;
  check('人-人一致性噪声上限：3×3 手算(一致率 0.555556/κ=0/留一共识 0.555556/信息上限 0.06991 bits/占比 0.07613)+bootstrap 确定性 CI、长表/对象形式等价、非法评分与跳过计数、平局 κ=-1 与依赖≠正确、单类别 κ=null、数值标签、6 类退化', ok,
    JSON.stringify({ handOk, formOk, invOk, tieOk, oneOk, numOk, degOk, c: { agree: c.pairwiseAgreement, kappa: c.kappa, info: c.informationCeilingBits, frac: c.ceilingFraction } }));
} catch (err) {
  check('人-人一致性噪声上限', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 7) 合成采样器 + 仪表盘
// ---------------------------------------------------------------------------
try {
  // 合成采样器
  const cp = I.simulateJointSamples('copy', { samples: 200, seed: 7 });
  const cp2 = I.simulateJointSamples('copy', { samples: 200, seed: 7 });
  const ind = I.simulateJointSamples('independent', { samples: 200, seed: 7 });
  const bin = I.simulateJointSamples({ type: 'binary', p: 0.4, errorRate: 0.1 }, { samples: 200, seed: 7 });
  const binB = I.simulateJointSamples({ type: 'binary', p: 0.4, errorRate: 0.1 }, { samples: 200, seed: 8 });
  const gauss = I.simulateJointSamples('gaussian', { rho: 0.7, samples: 600, seed: 42 });
  const gaussBad = I.simulateJointSamples({ type: 'gaussian', rho: 1.2 }, { samples: 10, seed: 1 });
  const gauss0 = I.simulateJointSamples({ type: 'gaussian', rho: 0 }, { samples: 50, seed: 1 });
  const joint = [[0.3, 0.05], [0.1, 0.2], [0.25, 0.1]];
  const sd = I.simulateJointSamples({ type: 'discrete', joint }, { samples: 2000, seed: 123 });
  const sd2 = I.simulateJointSamples({ type: 'discrete', joint }, { samples: 2000, seed: 123 });
  const sdb = I.mutualInformationBinned(sd.x, sd.y, { categorical: true });
  const sdp = I.permutationBiasCorrectedMI(sd.x, sd.y, { categorical: true, permutations: 99, seed: 123 });
  const clampSim = I.simulateJointSamples({ type: 'binary', p: 2, errorRate: 0.9 }, { samples: 20, seed: 1 });
  const simOk = cp.available && cp.syntheticOnly === true && cp.noAccuracyClaim === true && cp.evidenceLevel === 'synthetic_only'
    && cp.type === 'binary' && cp.theoretical.miBits === 1 && same(cp.x, cp.y) && cp.x.length === 200 && same(cp, cp2) && isRoundtrip(cp)
    && ind.theoretical.miBits === 0 && ind.parameters.p === 0.5 && ind.parameters.errorRate === 0.5 && ind.x.some((v, i) => v !== ind.y[i])
    && near(bin.theoretical.miBits, 0.512458) && near(bin.theoretical.hxBits, 0.970951) && near(bin.theoretical.hyBits, 0.981454)
    && bin.parameters.p === 0.4 && bin.parameters.errorRate === 0.1 && same(bin.theoretical.joint, [[0.54, 0.06], [0.04, 0.36]])
    && same(bin.x.slice(0, 12), [1, 0, 0, 0, 0, 1, 0, 1, 1, 1, 1, 1]) && !same(bin.x, binB.x) && !same(bin.y, binB.y)
    && gauss.available && gauss.type === 'gaussian' && gauss.samples === 600 && gauss.x.length === 600 && same(gauss.x, GAUSS600.x) && same(gauss.y, GAUSS600.y)
    && near(gauss.theoretical.miNats, 0.336672) && near(gauss.theoretical.miBits, 0.485715) && gauss.theoretical.hxBits === null
    && gaussBad.available === false && gaussBad.reason === 'invalid-rho' && gauss0.theoretical.miBits === 0
    && sd.available && sd.type === 'discrete' && sd.x.length === 2000 && sd.y.length === 2000 && same(sd.x, sd2.x) && same(sd.y, sd2.y)
    && sd.theoretical.miBits === I.theoreticalMutualInformation(joint).miBits && near(sd.theoretical.miBits, 0.149402)
    && sdb.available && near(sdb.miBits, 0.143067) && near(sdb.miBitsCorrected, 0.143788) && near(sdb.miBits, sd.theoretical.miBits, 0.02)
    && sdp.available && near(sdp.correctedBits, 0.142282) && sdp.pValue === 0.01 && sdp.significant === true
    && clampSim.available && clampSim.parameters.p === 0.999 && clampSim.parameters.errorRate === 0.5
    && same(clampSim.warnings, ['error-rate-clamped-to-0..0.5', 'p-clamped-to-0.001..0.999'])
    && I.simulateJointSamples('unknown').reason === 'unknown-model' && I.simulateJointSamples({ type: 'gaussian', rho: 0.5 }).type === 'gaussian'
    && I.simulateJointSamples([[0.5, 0], [0, 0.5]], { samples: 20, seed: 1 }).theoretical.miBits === 1
    && I.simulateJointSamples({ type: 'discrete', joint: [[0.5], [0.2, 0.3]] }).reason === 'invalid-joint'
    && I.simulateJointSamples({ type: 'discrete', joint: [[0, 0], [0, 0]] }).reason === 'zero-mass'
    && I.simulateJointSamples(123).reason === 'invalid-model';

  // 仪表盘：完全冗余模态 + 强人-人一致性（未超限）
  const rowsW = [];
  for (let i = 0; i < 120; i++) {
    const target = i % 2 === 0 ? 'A' : 'B';
    const k = i % 20;
    const m1 = (target === 'A' ? (k < 14) : (k < 6)) ? 'x' : 'y';
    rowsW.push({ target, m1 });
  }
  const ratingsStrong = [];
  for (let i = 0; i < 12; i++) {
    const lab = i % 2 === 0 ? 'A' : 'B';
    ratingsStrong.push([lab, lab, i === 4 ? (lab === 'A' ? 'B' : 'A') : lab]);
  }
  const dashW = I.buildInformationDashboard({ rows: rowsW, target: 'target', modalities: ['m1'], ratings: ratingsStrong }, { permutations: 39, seed: 42, bootstrapResamples: 40 });
  const dashWOpts = I.buildInformationDashboard(rowsW, { target: 'target', modalities: ['m1'], ratings: ratingsStrong, permutations: 39, seed: 42, bootstrapResamples: 40 });
  const sW = dashW.summary;
  const dashWOk = dashW.available && dashW.schema === 'microx-information-dashboard' && dashW.noAccuracyClaim === true
    && same(dashW.summary, dashWOpts.summary) && same(dashW.solo, dashWOpts.solo) && same(dashW.warnings, dashWOpts.warnings)
    && dashW.target.key === 'target' && dashW.target.valid === 120 && dashW.target.missing === 0 && dashW.target.entropyBits === 1 && dashW.target.categories === 2 && dashW.target.mode === 'categorical'
    && near(sW.jointBits, 0.12472) && near(sW.jointRawBits, 0.118709) && sW.bestSoloModality === 'm1' && near(sW.bestSoloCorrectedBits, 0.111472)
    && near(sW.sumSoloBits, 0.12472) && near(sW.sumUniqueBits, 0.12472) && sW.totalRedundancyBits === 0 && sW.synergyBits === 0
    && sW.noiseCeilingBits === 0.843001 && sW.noiseCeilingCorrectedBits === 0.843001 && near(sW.ceilingGapBits, 0.718281)
    && near(sW.ceilingGapCorrectedBits, 0.718281) && near(sW.ceilingReachedPercent, 14.794763) && sW.ceilingExceeded === false && sW.topModality === 'm1'
    && near(sW.ceilingGapBits, sW.noiseCeilingBits - sW.jointBits) && near(sW.jointBits, dashW.ablation.fullBits)
    && dashW.solo.m1.available && dashW.solo.m1.method === 'binned' && near(dashW.solo.m1.observedBits, 0.118709) && near(dashW.solo.m1.correctedBits, 0.111472)
    && near(dashW.solo.m1.biasEstimateBits, 0.007237) && dashW.solo.m1.pValue === 0.025 && dashW.solo.m1.significant === true && dashW.solo.m1.n === 120
    && same(dashW.warnings, ['ceiling-comparability']) && dashW.noiseCeiling && dashW.noiseCeiling.available
    && near(dashW.noiseCeiling.pairwiseAgreement, 0.944444) && near(dashW.noiseCeiling.kappa, 0.888545)
    && near(dashW.noiseCeiling.informationCeilingBits, 0.843001) && near(dashW.noiseCeiling.ceilingFraction, 0.844883)
    && same(dashW.noiseCeiling.bootstrap.pairwiseAgreementCI95, [0.833333, 1]) && same(dashW.ranking, ['m1']) && isRoundtrip(dashW);

  // 仪表盘：强联合信息超过弱人-人上限 → ceiling-exceeded 告警 + 算术一致
  const rowsR = [];
  for (let i = 0; i < 120; i++) rowsR.push({ target: i % 2 === 0 ? 'A' : 'B', face: i % 2 === 0 ? 'A' : 'B', voice: i % 2 === 0 ? 'A' : 'B', noise: i % 3 === 0 ? 'p' : 'q' });
  const ratingsWeak = [['A', 'A', 'B'], ['A', 'A', 'A'], ['B', 'B', 'A'], ['A', 'B', 'B']];
  const dashR = I.buildInformationDashboard({ rows: rowsR, target: 'target', modalities: ['face', 'voice', 'noise'] }, { permutations: 39, bootstrapResamples: 50, seed: 42, ratings: ratingsWeak });
  const sR = dashR.summary;
  const dashROk = dashR.available && near(sR.jointBits, 0.993989) && sR.jointRawBits === 1 && sR.bestSoloModality === 'face' && near(sR.bestSoloCorrectedBits, 0.994617)
    && near(sR.sumSoloBits, 1.993989) && sR.sumUniqueBits === 0 && near(sR.totalRedundancyBits, 1) && sR.synergyBits === 0
    && sR.noiseCeilingBits === 0.010246 && near(sR.noiseCeilingCorrectedBits, 0.070358) && near(sR.ceilingGapBits, -0.983743)
    && near(sR.ceilingGapCorrectedBits, -0.923631) && sR.ceilingReachedPercent === 9701.239508 && sR.ceilingExceeded === true
    && near(sR.ceilingGapBits, sR.noiseCeilingBits - sR.jointBits) && dashR.topModality === 'face' && same(dashR.ranking, ['face', 'voice', 'noise'])
    && same(dashR.warnings, ['ceiling-comparability', 'ceiling-exceeded'])
    && dashR.solo.face.significant === true && dashR.solo.voice.significant === true && dashR.solo.noise.significant === false
    && dashR.solo.noise.correctedBits === 0 && dashR.solo.noise.observedBits === 0;

  // 仪表盘：缺失模态 → solo 按成对可用样本（48），ablation 保留全部行（60）并把缺失当类别
  const rowsMiss = [];
  for (let i = 0; i < 60; i++) {
    const yv = i % 2 === 0 ? 'A' : 'B';
    rowsMiss.push({ target: yv, m1: yv, m2: yv, m3: i % 5 === 0 ? null : (i % 3 === 0 ? 'p' : 'q') });
  }
  const dashM = I.buildInformationDashboard(rowsMiss, { target: 'target', modalities: ['m1', 'm2', 'm3'], permutations: 19, seed: 5 });
  const m3 = dashM.ablation.modalities.find((m) => m.key === 'm3');
  const dashMOk = dashM.available && dashM.ablation.n === 60 && dashM.solo.m3.n === 48 && dashM.solo.m3.available && dashM.solo.m1.n === 60
    && m3.missingCount === 12 && m3.missingShare === 0.2 && dashM.ablation.warnings.includes('modality-missing-as-category')
    && dashM.summary.jointBits > 0.95 && dashM.summary.noiseCeilingBits === null && dashM.summary.ceilingGapBits === null && dashM.noiseCeiling === null;

  // 仪表盘：KSG 数值模态 + 分箱数值模态
  const rowsG = GAUSS300.x.map((x, i) => ({ target: x, m: GAUSS300.y[i] }));
  const dashG = I.buildInformationDashboard(rowsG, { target: 'target', modalities: ['m'], method: 'ksg', k: 3, permutations: 19, seed: 42 });
  const dashGB = I.buildInformationDashboard(rowsG, { target: 'target', modalities: ['m'], method: 'binned', bins: 4, permutations: 39, seed: 42 });
  const dashGOk = dashG.available && dashG.solo.m.available && dashG.solo.m.method === 'ksg' && near(dashG.solo.m.observedBits, 0.541864)
    && near(dashG.solo.m.correctedBits, 0.540605) && dashG.solo.m.pValue === 0.05 && dashG.solo.m.significant === true && dashG.solo.m.n === 300
    && near(dashG.summary.bestSoloCorrectedBits, 0.540605) && Math.abs(dashG.solo.m.correctedBits - GAUSS300.theoretical.miBits) < 0.07
    && dashG.target.mode === 'binned' && dashG.target.categories === 4
    && dashGB.available && dashGB.solo.m.method === 'binned' && near(dashGB.solo.m.observedBits, 0.358944) && near(dashGB.solo.m.correctedBits, 0.337472)
    && near(dashGB.summary.jointBits, 0.380584) && near(dashGB.summary.jointRawBits, 0.358944) && dashGB.warnings.length === 0;

  // 仪表盘退化
  const dg1 = I.buildInformationDashboard([]);
  const dg2 = I.buildInformationDashboard({ rows: [], target: 'target' });
  const dg3 = I.buildInformationDashboard([{ target: 'A' }, { target: 'B' }, { target: 'A' }], { target: 'target' });
  const dg4 = I.buildInformationDashboard('x');
  const dg5 = I.buildInformationDashboard(rowsR, { target: 'target', modalities: ['face'], ratings: [{ foo: 1 }], bootstrapResamples: 20 });
  const degOk = dg1.available === false && dg1.reason === 'ablation-empty-input' && dg2.reason === 'ablation-empty-input' && dg2.ablationReason === 'empty-input'
    && dg3.reason === 'ablation-no-modalities' && dg4.reason === 'invalid-input'
    && dg5.available === true && dg5.noiseCeiling && dg5.noiseCeiling.available === false && dg5.noiseCeiling.reason === 'invalid-ratings'
    && dg5.summary.noiseCeilingBits === null && dg5.summary.ceilingGapBits === null;

  const ok = simOk && dashWOk && dashROk && dashMOk && dashGOk && degOk;
  check('合成采样器（copy/independent/binary 理论 0.512458 与样本快照、gaussian 理论、discrete 3×2 理论 0.149402 与样本/置换、选项夹取与未知/非法模型）+ 仪表盘（弱模态+强人-人上限 0.843→差距 0.718 未超限；强模态弱上限→ceiling-exceeded；缺失模态成对样本 vs 消融保留；KSG/分箱数值；5 类退化）', ok,
    JSON.stringify({ simOk, dashWOk, dashROk, dashMOk, dashGOk, degOk, weak: dashW.summary, exceeded: { gap: sR.ceilingGapBits, reached: sR.ceilingReachedPercent } }));
} catch (err) {
  check('合成采样器 + 仪表盘', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 8) CLI 五子命令 + 接线静态契约
// ---------------------------------------------------------------------------
try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-info-'));
  const W = (name, obj) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8');
    return p;
  };
  const CLI = path.join(ROOT, 'scripts', 'information_eval.mjs');
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const runJson = (args) => {
    const r = run(args);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
    return { ...r, parsed };
  };
  const fileEqual = (r, outPath) => {
    try { return fs.readFileSync(outPath, 'utf8') === r.stdout; } catch { return false; }
  };

  // 夹具
  const miRecords = GAUSS300.x.map((x, i) => ({ x, y: GAUSS300.y[i] }));
  const fMi = W('mi.json', miRecords);
  const fCols = W('cols.json', { x: GAUSS300.x, y: GAUSS300.y });
  const discSrc = I.simulateJointSamples({ type: 'binary', p: 0.5, errorRate: 0.4 }, { samples: 300, seed: 5 });
  const fDisc = W('disc.json', discSrc.x.map((x, i) => ({ x: String(x), y: String(discSrc.y[i]) })));
  const rowsAb = [];
  for (let i = 0; i < 120; i++) { const t = i % 2 === 0 ? 'A' : 'B'; rowsAb.push({ target: t, face: t, voice: t, noise: i % 3 === 0 ? 'p' : 'q' }); }
  const fAb = W('ablate.json', rowsAb);
  const fAbEmpty = W('ablate-empty.json', []);
  const fAbOnlyTarget = W('ablate-only-target.json', [{ target: 'A' }, { target: 'B' }]);
  const fAbNullTarget = W('ablate-null-target.json', [{ target: null, face: 'p' }, { target: null, face: 'q' }]);
  const fRatings = W('ratings.json', [['A', 'A', 'A'], ['A', 'A', 'B'], ['A', 'B', 'B'], ['B', 'B', 'B']]);
  const fRatingsEmpty = W('ratings-empty.json', []);
  const fRatingsBad = W('ratings-bad.json', [1, 2, 3]);
  const fRatingsOneRater = W('ratings-one.json', [['A'], ['B'], ['A']]);
  const fMiEmpty = W('mi-empty.json', []);
  const fMiNull = W('mi-null.json', [{ x: null, y: null }, { x: null, y: 1 }]);
  const fColsMismatch = W('cols-mismatch.json', { x: [1, 2], y: [1] });
  const fBadJson = W('bad.json', '{broken');
  const fStringJson = W('string.json', '"hello"');
  const fMixedRows = W('mixed.json', [1, 2, 3]);

  // --- 正向：simulate gaussian / copy / discrete ---
  const simOut = path.join(tmp, 'sim-out.json');
  const rs = runJson(['simulate', '--type', 'gaussian', '--rho', '0.7', '--samples', '300', '--seed', '42', '--permutations', '19', '--out', simOut]);
  const simP = rs.parsed;
  const expSimPerm = I.permutationBiasCorrectedMI(GAUSS300.x, GAUSS300.y, { method: 'ksg', k: 3, permutations: 19, seed: 42 });
  const simOk1 = rs.status === 0 && simP && simP.available === true && simP.schema === 'microx-information-simulation'
    && simP.appVersion === '1.0.0' && typeof simP.generatedAt === 'string' && simP.tool === 'scripts/information_eval.mjs'
    && simP.type === 'gaussian' && simP.samples === 300 && simP.seed === 42 && simP.x === undefined && simP.y === undefined
    && simP.syntheticOnly === true && simP.noAccuracyClaim === true && simP.evidenceLevel === 'synthetic_only'
    && near(simP.theoretical.miBits, 0.485715) && simP.estimators.binned.available && near(simP.estimators.binned.miBits, 0.358944)
    && simP.estimators.ksg.available && near(simP.estimators.ksg.miBits, 0.541864)
    && simP.estimators.permutation.available && simP.estimators.permutation.method === 'ksg' && simP.estimators.permutation.permutations === 19
    && near(simP.estimators.permutation.correctedBits, expSimPerm.correctedBits) && simP.estimators.permutation.pValue === expSimPerm.pValue
    && simP.options.method === 'ksg' && fileEqual(rs, simOut) && /仅合成|不代表真实读心/.test(rs.stderr);
  const rc = runJson(['simulate', '--type', 'copy', '--samples', '120', '--seed', '3', '--permutations', '19']);
  const copyCliOk = rc.status === 0 && rc.parsed && rc.parsed.available && rc.parsed.type === 'binary' && rc.parsed.theoretical.miBits === 1
    && rc.parsed.estimators.permutation.available && rc.parsed.estimators.permutation.correctedBits > 0.9 && rc.parsed.estimators.permutation.pValue === 0.05
    && rc.parsed.estimators.permutation.significant === true && near(rc.parsed.estimators.binned.miBits, 0.999198)
    && rc.parsed.estimators.ksg.available === false && rc.parsed.estimators.ksg.reason === 'ties-detected';
  const rd = runJson(['simulate', '--type', 'discrete', '--joint', '[[0.3,0.05],[0.1,0.2],[0.25,0.1]]', '--samples', '600', '--seed', '123', '--permutations', '19']);
  const discCliOk = rd.status === 0 && rd.parsed && rd.parsed.available && rd.parsed.type === 'discrete' && near(rd.parsed.theoretical.miBits, 0.149402)
    && rd.parsed.estimators.binned.available === true && rd.parsed.estimators.binned.categorical === true && rd.parsed.estimators.binned.miBits > 0.12
    && rd.parsed.estimators.permutation.method === 'binned' && rd.parsed.estimators.permutation.permutations === 19 && rd.parsed.marginalEntropy && rd.parsed.marginalEntropy.xCategories === 3
    && rd.parsed.estimators.ksg.available === false && rd.parsed.estimators.ksg.reason === 'ties-detected';
  const rx = runJson(['simulate', '--type', 'independent', '--samples', '160', '--seed', '42', '--permutations', '19']);
  const indCliOk = rx.status === 0 && rx.parsed && rx.parsed.available && rx.parsed.theoretical.miBits === 0 && rx.parsed.type === 'binary'
    && rx.parsed.estimators.binned.categorical === true && rx.parsed.estimators.permutation.correctedBits < 0.05;

  // --- 正向：mi binned / ksg / categorical ---
  const miOut = path.join(tmp, 'mi-out.json');
  const rm = runJson(['mi', fMi, '--permutations', '39', '--seed', '42', '--out', miOut]);
  const expMiB = I.permutationBiasCorrectedMI(GAUSS300.x, GAUSS300.y, { permutations: 39, seed: 42 });
  const miOk1 = rm.status === 0 && rm.parsed && rm.parsed.available && rm.parsed.schema === 'microx-mi-permutation' && rm.parsed.method === 'binned'
    && rm.parsed.permutations === 39 && rm.parsed.seed === 42 && rm.parsed.n === 300 && near(rm.parsed.correctedBits, expMiB.correctedBits)
    && near(rm.parsed.correctedBits, 0.337472) && rm.parsed.pValue === expMiB.pValue && rm.parsed.significant === expMiB.significant
    && rm.parsed.appVersion === '1.0.0' && rm.parsed.source.kind === 'records' && rm.parsed.source.records === 300 && rm.parsed.source.xKey === 'x' && rm.parsed.source.yKey === 'y'
    && rm.parsed.estimators.binned.available && near(rm.parsed.estimators.binned.miBits, 0.358944)
    && rm.parsed.estimators.ksg.available && near(rm.parsed.estimators.ksg.miBits, 0.541864) && fileEqual(rm, miOut)
    && rm.parsed.caveat && rm.parsed.noAccuracyClaim === true && rm.parsed.source.file === fMi;
  const rmk = runJson(['mi', fCols, '--method', 'ksg', '--k', '3', '--permutations', '9', '--seed', '42', '--out', path.join(tmp, 'mi-ksg.json')]);
  const expMiK = I.permutationBiasCorrectedMI(GAUSS300.x, GAUSS300.y, { method: 'ksg', k: 3, permutations: 9, seed: 42 });
  const miOk2 = rmk.status === 0 && rmk.parsed && rmk.parsed.available && rmk.parsed.method === 'ksg' && rmk.parsed.permutations === 9
    && near(rmk.parsed.observedBits, 0.541864) && near(rmk.parsed.correctedBits, expMiK.correctedBits) && rmk.parsed.source.kind === 'columns'
    && rmk.parsed.options.method === 'ksg' && rmk.parsed.options.k === 3 && rmk.parsed.estimators.binned.available && near(rmk.parsed.estimators.binned.miBits, 0.358944)
    && fileEqual(rmk, path.join(tmp, 'mi-ksg.json'));
  const rmd = runJson(['mi', fDisc, '--categorical', '--permutations', '19', '--seed', '42']);
  const expMiD = I.permutationBiasCorrectedMI(discSrc.x.map(String), discSrc.y.map(String), { categorical: true, permutations: 19, seed: 42 });
  const miOk3 = rmd.status === 0 && rmd.parsed && rmd.parsed.available && rmd.parsed.options.categorical === true
    && near(rmd.parsed.correctedBits, expMiD.correctedBits) && near(rmd.parsed.observedBits, expMiD.observedBits)
    && rmd.parsed.estimators.binned.available && rmd.parsed.estimators.ksg.available === false;
  const rmrow = runJson(['mi', fMi, '--x', 'x', '--y', 'y', '--permutations', '9', '--seed', '7', '--min-samples', '50', '--max-samples', '200']);
  const miOk4 = rmrow.status === 0 && rmrow.parsed && rmrow.parsed.available && rmrow.parsed.permutations === 9 && rmrow.parsed.seed === 7
    && near(rmrow.parsed.observedBits, 0.358944) && rmrow.parsed.estimators.ksg.maxSamples === 200;

  // --- 退化：mi / ablate / ceiling / dashboard（exit 0 + available:false） ---
  const dm1 = runJson(['mi', fMiEmpty]);
  const dm2 = runJson(['mi', fMiNull]);
  const da1 = runJson(['ablate', fAbEmpty]);
  const da2 = runJson(['ablate', fAbOnlyTarget, '--target', 'target']);
  const da3 = runJson(['ablate', fAbNullTarget, '--target', 'target', '--modalities', 'face']);
  const dc1 = runJson(['ceiling', fRatingsEmpty]);
  const dc2 = runJson(['ceiling', fRatingsOneRater, '--bootstrap', '20']);
  const dd1 = runJson(['dashboard', fAbEmpty, '--target', 'target']);
  const dd2 = runJson(['dashboard', fAbOnlyTarget, '--target', 'target']);
  const degenOk = dm1.status === 0 && dm1.parsed && dm1.parsed.available === false && dm1.parsed.reason === 'empty-input' && dm1.parsed.estimators.binned.reason === 'empty-input'
    && dm2.status === 0 && dm2.parsed && dm2.parsed.available === false && dm2.parsed.reason === 'no-valid-pairs'
    && da1.status === 0 && da1.parsed && da1.parsed.available === false && da1.parsed.reason === 'empty-input' && /不可用/.test(da1.stderr)
    && da2.status === 0 && da2.parsed && da2.parsed.available === false && da2.parsed.reason === 'no-modalities'
    && da3.status === 0 && da3.parsed && da3.parsed.available === false && da3.parsed.reason === 'no-valid-target'
    && dc1.status === 0 && dc1.parsed && dc1.parsed.available === false && dc1.parsed.reason === 'empty-input' && /不可用/.test(dc1.stderr)
    && dc2.status === 0 && dc2.parsed && dc2.parsed.available === false && dc2.parsed.reason === 'no-valid-items' && dc2.parsed.skippedItems === 3
    && dd1.status === 0 && dd1.parsed && dd1.parsed.available === false && dd1.parsed.reason === 'ablation-empty-input' && /不可用/.test(dd1.stderr)
    && dd2.status === 0 && dd2.parsed && dd2.parsed.available === false && dd2.parsed.reason === 'ablation-no-modalities';
  // mi empty 空数组 → empty-input
  const dm0 = runJson(['mi', fMiEmpty]);
  void dm0;

  // --- 正向：ablate / ceiling / dashboard ---
  const abOut = path.join(tmp, 'ablate-out.json');
  const rab = runJson(['ablate', fAb, '--target', 'target', '--modalities', 'face,voice,noise', '--out', abOut]);
  const expAb = I.modalityAblationBits(rowsAb, { target: 'target', modalities: ['face', 'voice', 'noise'] });
  const abCliOk = rab.status === 0 && rab.parsed && rab.parsed.available && rab.parsed.schema === 'microx-modality-ablation'
    && near(rab.parsed.fullBits, expAb.fullBits) && near(rab.parsed.fullBits, 0.993989) && rab.parsed.topModality === 'face'
    && same(rab.parsed.ranking, expAb.ranking) && same(rab.parsed.modalities, expAb.modalities) && rab.parsed.source.rows === 120
    && rab.parsed.source.target === 'target' && same(rab.parsed.options.modalities, ['face', 'voice', 'noise']) && fileEqual(rab, abOut)
    && /模态消融 bits/.test(rab.stderr) && rab.parsed.appVersion === '1.0.0';
  const rabAuto = runJson(['ablate', fAb, '--target', 'target']);
  const abAutoOk = rabAuto.status === 0 && rabAuto.parsed && rabAuto.parsed.available && same(rabAuto.parsed.ranking, ['face', 'voice', 'noise'])
    && rabAuto.parsed.options.modalities === null && same(rabAuto.parsed.modalities, expAb.modalities);
  const rabMeta = runJson(['ablate', W('ablate-meta.json', { rows: rowsAb, target: 'target', modalities: ['face', 'noise'] })]);
  const abMetaOk = rabMeta.status === 0 && rabMeta.parsed && rabMeta.parsed.available && rabMeta.parsed.target === 'target'
    && same(rabMeta.parsed.ranking, ['face', 'noise']) && rabMeta.parsed.modalities.length === 2;
  const ceilOut = path.join(tmp, 'ceil-out.json');
  const rce = runJson(['ceiling', fRatings, '--bootstrap', '50', '--seed', '42', '--out', ceilOut]);
  const expCe = I.estimateNoiseCeiling([['A', 'A', 'A'], ['A', 'A', 'B'], ['A', 'B', 'B'], ['B', 'B', 'B']], { bootstrapResamples: 50, seed: 42 });
  const ceilCliOk = rce.status === 0 && rce.parsed && rce.parsed.available && rce.parsed.schema === 'microx-noise-ceiling'
    && near(rce.parsed.pairwiseAgreement, 0.666667) && near(rce.parsed.kappa, 0.333333) && near(rce.parsed.informationCeilingBits, 0.093285)
    && near(rce.parsed.informationCeilingCorrectedBits, 0.153397) && near(rce.parsed.ceilingFraction, 0.153397)
    && same(rce.parsed.bootstrap.pairwiseAgreementCI95, [0.333333, 0.833333]) && same(rce.parsed.bootstrap, expCe.bootstrap)
    && rce.parsed.source.file === fRatings && same(rce.parsed.options, { minRaters: 2, minItems: 2, bootstrapResamples: 50, seed: 42 })
    && fileEqual(rce, ceilOut) && /两两一致率/.test(rce.stderr) && rce.parsed.ratingsUsed === 12 && rce.parsed.itemsUsed === 4;
  const rceLong = runJson(['ceiling', W('ratings-long.json', { annotations: [
    { item: 'i1', rater: 'r1', label: 'A' }, { item: 'i1', rater: 'r2', label: 'A' }, { item: 'i1', rater: 'r3', label: 'A' },
    { item: 'i2', rater: 'r1', label: 'A' }, { item: 'i2', rater: 'r2', label: 'A' }, { item: 'i2', rater: 'r3', label: 'B' },
    { item: 'i3', rater: 'r1', label: 'A' }, { item: 'i3', rater: 'r2', label: 'B' }, { item: 'i3', rater: 'r3', label: 'B' },
    { item: 'i4', rater: 'r1', label: 'B' }, { item: 'i4', rater: 'r2', label: 'B' }, { item: 'i4', rater: 'r3', label: 'B' },
  ] }), '--bootstrap', '50', '--seed', '42']);
  const ceilLongOk = rceLong.status === 0 && rceLong.parsed && rceLong.parsed.available && rceLong.parsed.form === 'long'
    && rceLong.parsed.itemsUsed === 4 && rceLong.parsed.pairwiseAgreement === expCe.pairwiseAgreement && rceLong.parsed.kappa === expCe.kappa;
  const dashOut = path.join(tmp, 'dash-out.json');
  const rdash = runJson(['dashboard', fAb, '--target', 'target', '--modalities', 'face,voice,noise', '--ratings', fRatings, '--permutations', '39', '--bootstrap', '50', '--seed', '42', '--out', dashOut]);
  const expDash = I.buildInformationDashboard({ rows: rowsAb, target: 'target', modalities: ['face', 'voice', 'noise'] }, { ratings: [['A', 'A', 'A'], ['A', 'A', 'B'], ['A', 'B', 'B'], ['B', 'B', 'B']], permutations: 39, bootstrapResamples: 50, seed: 42 });
  const dashCliOk = rdash.status === 0 && rdash.parsed && rdash.parsed.available && rdash.parsed.schema === 'microx-information-dashboard'
    && same(rdash.parsed.summary, expDash.summary) && same(rdash.parsed.solo, expDash.solo) && same(rdash.parsed.warnings, expDash.warnings)
    && near(rdash.parsed.summary.jointBits, 0.993989) && near(rdash.parsed.summary.noiseCeilingBits, 0.093285)
    && rdash.parsed.source.ratingsFile === fRatings && rdash.parsed.source.file === fAb && fileEqual(rdash, dashOut) && /信息论仪表盘/.test(rdash.stderr);
  const rdashNoRat = runJson(['dashboard', fAb, '--target', 'target', '--modalities', 'face,noise', '--permutations', '19', '--seed', '5']);
  const dashCliOk2 = rdashNoRat.status === 0 && rdashNoRat.parsed && rdashNoRat.parsed.available && rdashNoRat.parsed.noiseCeiling === null
    && rdashNoRat.parsed.summary.noiseCeilingBits === null && rdashNoRat.parsed.summary.ceilingGapBits === null && same(rdashNoRat.parsed.ranking, ['face', 'noise']);

  // --help/-h
  const h1 = run(['--help']);
  const h2 = run(['-h']);
  const h3 = run(['mi', '--help']);
  const helpOk = h1.status === 0 && /用法：node scripts\/information_eval\.mjs/.test(h1.stdout) && h1.stderr === ''
    && h2.status === 0 && h2.stdout === h1.stdout && h3.status === 0 && h3.stdout === h1.stdout;

  // 非法输入（exit 2 / stdout 严格为空 / stderr 含错误信息与用法）
  const badPath = path.join(tmp, 'missing.json');
  const invalidCases = [
    ['无参数', []],
    ['未知子命令', ['bogus']],
    ['未知参数 mi', ['mi', fMi, '--nope']],
    ['未知参数 simulate', ['simulate', '--nope', '1']],
    ['布尔参数带值', ['mi', fMi, '--categorical=1']],
    ['ceiling 不支持 --bins', ['ceiling', fRatings, '--bins', '4']],
    ['ablate 不支持 --permutations', ['ablate', fAb, '--permutations', '9']],
    ['simulate 不支持 --target', ['simulate', '--target', 'x']],
    ['缺失参数值 mi --x', ['mi', '--x']],
    ['缺失参数值 ablate --target', ['ablate', fAb, '--target']],
    ['空参数值 --target', ['ablate', fAb, '--target', '']],
    ['重复指定 --method', ['mi', fMi, '--method', 'ksg', '--method', 'binned']],
    ['重复指定 --x', ['mi', fMi, '--x', 'x', '--x', 'y']],
    ['重复布尔 --categorical', ['ablate', fAb, '--categorical', '--categorical']],
    ['非法 method', ['mi', fMi, '--method', 'magic']],
    ['dashboard 非法 method', ['dashboard', fAb, '--target', 'target', '--method', 'magic']],
    ['非法 binning', ['ablate', fAb, '--binning', 'bad']],
    ['simulate 非法 type', ['simulate', '--type', 'magic']],
    ['--x 与 --y 相同', ['mi', fMi, '--x', 'x', '--y', 'x']],
    ['缺 x 字段', ['mi', fMi, '--x', 'zzz']],
    ['缺 y 字段', ['mi', fMi, '--y', 'zzz']],
    ['--bins 1', ['mi', fMi, '--bins', '1']],
    ['--bins 33', ['ablate', fAb, '--bins', '33']],
    ['--bins abc', ['ablate', fAb, '--bins', 'abc']],
    ['--permutations 0', ['mi', fMi, '--permutations', '0']],
    ['--permutations 2001', ['mi', fMi, '--permutations', '2001']],
    ['--permutations 1.5', ['mi', fMi, '--permutations', '1.5']],
    ['--seed 超范围', ['mi', fMi, '--seed', '99999999999']],
    ['--seed abc', ['ceiling', fRatings, '--seed', 'abc']],
    ['--alpha 0.0001', ['mi', fMi, '--alpha', '0.0001']],
    ['--alpha 0.6', ['mi', fMi, '--alpha', '0.6']],
    ['--k 0', ['mi', fMi, '--method', 'ksg', '--k', '0']],
    ['--k 21', ['mi', fMi, '--method', 'ksg', '--k', '21']],
    ['--min-samples 1', ['mi', fMi, '--min-samples', '1']],
    ['--max-samples 5', ['mi', fMi, '--max-samples', '5']],
    ['--min-samples 1 ablate', ['ablate', fAb, '--min-samples', '1']],
    ['--modalities 空段', ['ablate', fAb, '--target', 'target', '--modalities', 'face,,voice']],
    ['--min-raters 1', ['ceiling', fRatings, '--min-raters', '1']],
    ['--min-items 0', ['ceiling', fRatings, '--min-items', '0']],
    ['--bootstrap 5', ['ceiling', fRatings, '--bootstrap', '5']],
    ['--bootstrap 6000', ['ceiling', fRatings, '--bootstrap', '6000']],
    ['dashboard --bootstrap 5', ['dashboard', fAb, '--target', 'target', '--bootstrap', '5']],
    ['dashboard --permutations 0', ['dashboard', fAb, '--target', 'target', '--permutations', '0']],
    ['simulate rho 1', ['simulate', '--rho', '1']],
    ['simulate rho -1.2', ['simulate', '--rho', '-1.2']],
    ['simulate p 0', ['simulate', '--type', 'binary', '--p', '0']],
    ['simulate p 1.2', ['simulate', '--type', 'binary', '--p', '1.2']],
    ['simulate error-rate 0.6', ['simulate', '--error-rate', '0.6']],
    ['simulate error-rate -0.1', ['simulate', '--error-rate', '-0.1']],
    ['simulate samples 1', ['simulate', '--samples', '1']],
    ['simulate samples 100001', ['simulate', '--samples', '100001']],
    ['simulate method 非法', ['simulate', '--method', 'magic']],
    ['simulate k 0', ['simulate', '--k', '0']],
    ['simulate permutations 0', ['simulate', '--permutations', '0']],
    ['simulate bins 33', ['simulate', '--bins', '33']],
    ['simulate joint 非法 JSON', ['simulate', '--type', 'discrete', '--joint', 'notjson']],
    ['simulate joint 负数', ['simulate', '--type', 'discrete', '--joint', '[[1,-1]]']],
    ['simulate joint 非矩阵', ['simulate', '--type', 'discrete', '--joint', '{"a":1}']],
    ['simulate joint 锯齿', ['simulate', '--type', 'discrete', '--joint', '[[1],[1,2]]']],
    ['simulate joint 空', ['simulate', '--type', 'discrete', '--joint', '[]']],
    ['缺少位置参数 mi', ['mi']],
    ['缺少位置参数 ablate', ['ablate']],
    ['缺少位置参数 ceiling', ['ceiling']],
    ['缺少位置参数 dashboard', ['dashboard']],
    ['多余位置参数 mi', ['mi', fMi, fMi]],
    ['多余位置参数 simulate', ['simulate', 'extra']],
    ['文件不存在 mi', ['mi', badPath]],
    ['文件不存在 ablate', ['ablate', badPath]],
    ['文件不存在 ceiling', ['ceiling', badPath]],
    ['文件不存在 dashboard', ['dashboard', badPath]],
    ['ratings 文件不存在', ['dashboard', fAb, '--target', 'target', '--ratings', badPath]],
    ['JSON 语法错误 mi', ['mi', fBadJson]],
    ['JSON 语法错误 ablate', ['ablate', fBadJson]],
    ['JSON 语法错误 ceiling', ['ceiling', fBadJson]],
    ['JSON 语法错误 dashboard', ['dashboard', fBadJson]],
    ['JSON 根类型错误 mi', ['mi', fStringJson]],
    ['JSON 根类型错误 ablate', ['ablate', fStringJson]],
    ['JSON 根类型错误 ceiling', ['ceiling', fStringJson]],
    ['JSON 根类型错误 dashboard', ['dashboard', fStringJson]],
    ['mi 记录非对象', ['mi', fMixedRows]],
    ['ablate 行非对象', ['ablate', fMixedRows]],
    ['mi 列长度不一致', ['mi', fColsMismatch]],
    ['ablate 缺目标字段', ['ablate', fAb, '--target', 'nope']],
    ['ablate 缺模态字段', ['ablate', fAb, '--target', 'target', '--modalities', 'nope']],
    ['dashboard 缺目标字段', ['dashboard', fAb, '--target', 'nope']],
    ['dashboard 缺模态字段', ['dashboard', fAb, '--target', 'target', '--modalities', 'nope']],
    ['评分结构错误', ['ceiling', fRatingsBad]],
    ['dashboard 评分结构错误', ['dashboard', fAb, '--target', 'target', '--modalities', 'face', '--ratings', fRatingsBad]],
    ['ratings 根类型错误', ['ceiling', fStringJson]],
    ['写失败 mi', ['mi', fMi, '--out', tmp]],
    ['写失败 ablate', ['ablate', fAb, '--target', 'target', '--out', tmp]],
    ['写失败 dashboard', ['dashboard', fAb, '--target', 'target', '--out', tmp]],
  ];
  const failedInvalid = [];
  for (const [label, args] of invalidCases) {
    const r = run(args);
    if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr) && r.stderr.trim().length > 0)) {
      failedInvalid.push({ label, status: r.status, stdoutLen: r.stdout.length, stderr: r.stderr.slice(0, 120) });
    }
  }
  const invalidOk = failedInvalid.length === 0;

  // --- 接线静态契约 ---
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const idx = read('assets/js/index.js');
  const core = await import('../assets/js/index.js');
  const symbols = ['INFORMATION_DEFAULTS', 'theoreticalMutualInformation', 'shannonEntropy', 'digamma', 'discretizeValues',
    'mutualInformationBinned', 'conditionalEntropyBinned', 'mutualInformationKSG', 'permutationBiasCorrectedMI',
    'modalityAblationBits', 'estimateNoiseCeiling', 'simulateJointSamples', 'buildInformationDashboard'];
  const coreOk = idx.includes("from './information.js'") && symbols.every((s) => idx.includes(s) && core[s] === I[s])
    && Object.keys(core).length >= 232 && I.INFORMATION_DEFAULTS && Object.isFrozen(I.INFORMATION_DEFAULTS);
  const sw = read('sw.js');
  const swOk = sw.includes("'./assets/js/information.js'") && sw.indexOf("'./assets/js/information.js'") < sw.indexOf("'./assets/js/calibration-drift.js'");
  const pkg = JSON.parse(read('package.json'));
  const runAllTxt = read('tests/run-all.mjs');
  const ciTxt = read('.github/workflows/ci.yml');
  const ciCovTxt = read('tests/ci_coverage.mjs');
  const coreApiTxt = read('tests/core_api.mjs');
  const apiDoc = read('docs/API.md');
  const wiringOk = pkg.scripts['info:eval'] === 'node scripts/information_eval.mjs'
    && runAllTxt.includes("await runNode('information_tools.mjs')") && runAllTxt.includes("summary.push(['information_tools.mjs'")
    && ciTxt.includes('node tests/information_tools.mjs') && ciTxt.includes('Information-theoretic upper-bound dashboard tools (Node only)')
    && ciCovTxt.includes("'info:eval': 'node scripts/information_eval.mjs'") && ciCovTxt.includes('information_tools.mjs')
    && coreApiTxt.includes("'INFORMATION_DEFAULTS'") && coreApiTxt.includes("'buildInformationDashboard'")
    && apiDoc.includes('`assets/js/information.js`') && apiDoc.includes('信息论上限仪表盘') && apiDoc.includes('INFORMATION_DEFAULTS')
    && apiDoc.includes('ACC-02') && symbols.every((s) => apiDoc.includes(s));
  const moduleSrc = read('assets/js/information.js');
  const pureOk = !/document\.|window\.|localStorage|indexedDB/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));

  const ok = simOk1 && copyCliOk && discCliOk && indCliOk && miOk1 && miOk2 && miOk3 && miOk4 && degenOk && abCliOk && abAutoOk && abMetaOk
    && ceilCliOk && ceilLongOk && dashCliOk && dashCliOk2 && helpOk && invalidOk && coreOk && swOk && wiringOk && pureOk;
  check(`CLI 五子命令（simulate 三模型/mi 记录·列式·KSG·类别/ablate/ceiling/dashboard 正向 + --out 逐字节一致 + 退化 9 类 + ${invalidCases.length} 类非法 exit 2 且 stdout 为空 + --help/-h）+ 接线静态契约（index.js 13 符号/≥232 导出、sw.js 预缓存、package.json info:eval、run-all、ci.yml、ci_coverage、core_api、docs/API 模块行与 CLI 节、无 DOM 依赖）`, ok,
    JSON.stringify({ simOk1, copyCliOk, discCliOk, indCliOk, miOk1, miOk2, miOk3, miOk4, degenOk, abCliOk, abAutoOk, abMetaOk, ceilCliOk, ceilLongOk, dashCliOk, dashCliOk2, helpOk, invalidOk, invalidCount: invalidCases.length, failedInvalid: failedInvalid.slice(0, 8), coreOk, swOk, wiringOk, pureOk }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
} catch (err) {
  check('CLI 五子命令 + 接线静态契约', false, String(err.stack || err));
}

console.log('\n===== 信息论上限仪表盘离线工具回归（候选批次 95 / 第九十五批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
