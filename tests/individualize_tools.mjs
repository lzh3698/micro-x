/**
 * tests/individualize_tools.mjs — 分层贝叶斯个体化离线工具回归（候选批次 92 / 第九十二批，纯 Node，合成/工具链验证）
 *
 * 覆盖：
 *  1) INDIVIDUALIZE_DEFAULTS/INDIVIDUALIZE_PARAMS 冻结；makeSyntheticIndividualData 默认 16 受试者 × (15 校准 + 50 测试)、
 *     参数边界/确定性/种子差异/不可变/非法选项退化；
 *  2) summarizeSubjectCalibration 手算矩估计（baseline 均值、threshold 两类均值中点、temperature 类内合并方差/分离度）、
 *     受试者内 bootstrap SE 与边界保守放大、单类/样本不足/非法行跳过、test split 永不进入拟合与 invariance；
 *  3) fitHierarchicalPrior DerSimonian–Laird 手算（加权均值/Q/τ²/I²/SE）、同质 τ²=0 边界、受试者不足/非法摘要退化；
 *     shrinkSubjectParameters 手算权重/后验均值/后验 SD/95% CI/log 温度回变换、原始估计缺失时先验回退、非法先验退化；
 *     fitIndividualizedParameters 端到端、test 排除一致性（与剔除 test 行后拟合一致）、退化 reason；
 *  4) predictIndividualized 手算 sigmoid 概率/logit、嵌套 params、logTemperature 回退、scoreBounds 与非法参数/分数退化；
 *  5) bootstrapPairedGain 常数差值手算 gain/CI、lower/higher-is-better 方向、确定性/reproducibility、n=1 degenerate、非法输入退化；
 *  6) evaluateIndividualization 默认合成夹具 LOSO 对照数值与配对 bootstrap CI、手算 LOSO 先验排除目标受试者、
 *     翻转目标 test 标签只改变评估指标不改变拟合（防泄漏）、缺校准/缺测试/受试者不足/最小测试数不足退化、非法行跳过；
 *  7) simulateIndividualization 默认合成模拟（hierarchical 优于 independent/global、CI 下界 >0）、确定性/JSON 往返、
 *     自定义参数、收缩权重诊断、leakGuard、退化原因、选项不可变；
 *  8) CLI scripts/individualize.mjs simulate/fit/eval 正向与 --out 一致、确定性、退化 exit 0 + available:false/reason + stderr、
 *     45+ 类参数/文件/JSON/结构/写入非法 exit 2 + stdout 空 + 用法/退出码、--help/-h exit 0；
 *     接线静态契约（index.js 全部 11 符号、sw.js 预缓存、package.json/run-all/ci.yml/ci_coverage/docs/API.md）。
 * 说明：全部为合成受试者/合成样本/启发式矩估计与工具链验证；不代表真实读心、真实个体化增益、真实准确率、
 *       现场性能或诊断/测谎结论；真实受试者验证与参数校准仍待 ACC-02 合规数据。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INDIVIDUALIZE_DEFAULTS, INDIVIDUALIZE_PARAMS, summarizeSubjectCalibration,
  fitHierarchicalPrior, shrinkSubjectParameters, fitIndividualizedParameters,
  predictIndividualized, bootstrapPairedGain, evaluateIndividualization,
  makeSyntheticIndividualData, simulateIndividualization,
} from '../assets/js/individualize.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'individualize.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-individualize-'));
const writeFile = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text, 'utf8'); return p; };
const writeJson = (name, obj) => writeFile(name, JSON.stringify(obj));
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const near = (a, b, eps = 1e-5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const nearArr = (a, b, eps = 1e-5) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const round6 = (v) => { const r = Math.round(v * 1e6) / 1e6; return r === 0 ? 0 : r; };
const fakeSummary = (subject, value, se) => ({
  subject,
  available: { baseline: true, threshold: true, logTemperature: true },
  baseline: value, threshold: value, logTemperature: value,
  se: { baseline: se, threshold: se, logTemperature: se },
});

try {
  // 1) 默认值 / 参数元数据 / 合成夹具
  try {
    const D = INDIVIDUALIZE_DEFAULTS;
    const okDef = Object.isFrozen(D) && Object.isFrozen(D.params) && Object.isFrozen(D.paramBounds)
      && Object.isFrozen(D.paramBounds.baseline) && Object.isFrozen(D.paramBounds.threshold) && Object.isFrozen(D.paramBounds.temperature)
      && D.params.join(',') === 'baseline,threshold,logTemperature'
      && D.minSubjects === 3 && D.minCalibrationSamples === 4 && D.minTestSamples === 2 && D.minEvalSubjects === 2
      && D.thresholdMin === 0.05 && D.thresholdMax === 0.95 && D.temperatureMin === 0.1 && D.temperatureMax === 2.5
      && D.separationFloor === 1e-3 && D.varianceFloor === 1e-6 && D.seFloor === 0.005
      && D.subjectBootstrapResamples === 40 && D.subjectBootstrapMinValid === 10
      && D.ciAlpha === 0.05 && D.bootstrapResamples === 200 && D.seed === 42
      && D.synthSubjects === 16 && D.synthCalibrationPerSubject === 15 && D.synthTestPerSubject === 50 && D.synthSeed === 20261224
      && D.synthBaselineMean === 0.45 && D.synthBaselineSd === 0.11 && D.synthThresholdMean === 0.4 && D.synthThresholdSd === 0.12
      && near(D.synthLogTemperatureMean, Math.log(0.14), 1e-12) && D.synthLogTemperatureSd === 0.3
      && D.synthScoreSd === 0.2 && D.synthScoreMin === 0.01 && D.synthScoreMax === 0.99
      && D.paramBounds.baseline.join(',') === '0.05,0.95' && D.paramBounds.threshold.join(',') === '0.05,0.95'
      && D.paramBounds.temperature.join(',') === '0.1,2.5' && D.evidenceLevel === 'synthetic_or_toolchain_only';
    const paramsOk = Object.isFrozen(INDIVIDUALIZE_PARAMS) && INDIVIDUALIZE_PARAMS.length === 3
      && INDIVIDUALIZE_PARAMS.every((p) => Object.isFrozen(p) && typeof p.name === 'string' && typeof p.unit === 'string' && typeof p.method === 'string' && typeof p.shrinkSpace === 'string')
      && INDIVIDUALIZE_PARAMS.map((p) => p.name).join(',') === 'baseline,threshold,logTemperature'
      && INDIVIDUALIZE_PARAMS[0].shrinkSpace === 'linear' && INDIVIDUALIZE_PARAMS[2].shrinkSpace === 'log';

    const data = makeSyntheticIndividualData({});
    const truthOk = data.truth.length === 16 && data.truth.every((t) => /^S\d{2}$/.test(t.subject)
      && Number.isFinite(t.baseline) && t.baseline >= 0.05 && t.baseline <= 0.95
      && Number.isFinite(t.threshold) && t.threshold >= 0.05 && t.threshold <= 0.95
      && Number.isFinite(t.logTemperature) && t.logTemperature >= Math.log(0.1) && t.logTemperature <= Math.log(2.5)
      && Number.isFinite(t.temperature) && t.temperature >= 0.1 && t.temperature <= 2.5
      && near(t.temperature, Math.exp(t.logTemperature), 1e-4));
    const samplesOk = data.samples.length === 1040 && data.samples.filter((s) => s.split === 'calibration').length === 240
      && data.samples.filter((s) => s.split === 'test').length === 800
      && new Set(data.samples.map((s) => s.subject)).size === 16
      && data.samples.every((s) => typeof s.subject === 'string' && Number.isFinite(s.score) && s.score >= 0 && s.score <= 1
        && (s.label === 0 || s.label === 1) && (s.split === 'calibration' || s.split === 'test'));
    const okSynth = data.available === true && data.schema === 'microx-individualize-synthetic' && data.syntheticOnly === true
      && data.noAccuracyClaim === true && data.evidenceLevel === 'synthetic_only' && truthOk && samplesOk
      && data.meta.subjects === 16 && data.meta.calibrationPerSubject === 15 && data.meta.testPerSubject === 50
      && data.meta.seed === 20261224 && data.meta.totalSamples === 1040 && same(data, makeSyntheticIndividualData({}))
      && !hasBadNum(JSON.stringify(data)) && same(JSON.parse(JSON.stringify(data)), data);

    const seedDiff = makeSyntheticIndividualData({ seed: 20261225 });
    const seedChanged = seedDiff.truth[0].baseline !== data.truth[0].baseline || seedDiff.samples[0].score !== data.samples[0].score;

    const customOpts = { subjects: 4, calibrationPerSubject: 6, testPerSubject: 5, seed: 11 };
    const customSnap = JSON.stringify(customOpts);
    const custom = makeSyntheticIndividualData(customOpts);
    const okCustom = custom.available === true && custom.truth.length === 4 && custom.samples.length === 44
      && custom.samples.filter((s) => s.split === 'test').length === 20 && custom.meta.seed === 11
      && JSON.stringify(customOpts) === customSnap && same(custom, makeSyntheticIndividualData({ ...customOpts }));

    const badList = [
      null, 'x', 42, { subjects: 1 }, { subjects: 501 }, { subjects: 'x' }, { subjects: 2.5 },
      { calibrationPerSubject: 1 }, { calibrationPerSubject: 501 }, { testPerSubject: 0 }, { testPerSubject: 1001 },
      { subjects: -2 }, { subjects: 2, calibrationPerSubject: 2, testPerSubject: 1, seed: 'x' },
    ];
    const bads = badList.map((o, i) => {
      const r = makeSyntheticIndividualData(o);
      if (i === badList.length - 1) return r.available === true && r.meta.seed === 20261224 && Number.isFinite(r.samples[0].score);
      return r.available === false && r.reason === 'invalid-synthetic-options' && Array.isArray(r.samples) && r.samples.length === 0
        && Array.isArray(r.truth) && r.truth.length === 0 && r.syntheticOnly === true && r.noAccuracyClaim === true;
    });
    if (!(okDef && paramsOk && okSynth && seedChanged && okCustom && bads.every(Boolean))) {
      throw new Error(JSON.stringify({ okDef, paramsOk, okSynth, truthOk, samplesOk, seedChanged, okCustom, bads, meta: data.meta }));
    }
    check('默认值与合成夹具：INDIVIDUALIZE_DEFAULTS/INDIVIDUALIZE_PARAMS 冻结、默认 16 受试者 × (15 校准 + 50 测试)、truth 参数边界、确定性/种子差异/不可变/JSON 往返、非法选项退化 reason', true);
  } catch (err) {
    check('默认值与合成夹具：冻结默认值/参数元数据/合成数据/退化', false, String(err.message || err));
  }

  // 2) 逐受试者矩估计 / 受试者内 bootstrap SE / test 排除
  try {
    const handRows = [
      { subject: 'A', score: 0.05, label: 0, split: 'calibration' },
      { subject: 'A', score: 0.3, label: 0, split: 'calibration' },
      { subject: 'A', score: 0.55, label: 0, split: 'calibration' },
      { subject: 'A', score: 0.25, label: 1, split: 'calibration' },
      { subject: 'A', score: 0.5, label: 1, split: 'calibration' },
      { subject: 'A', score: 0.75, label: 1, split: 'calibration' },
      { subject: 'A', score: 0.01, label: 1, split: 'test' },
      { subject: 'A', score: 0.99, label: 0, split: 'test' },
      { subject: 'C', score: 0.05, label: 0, split: 'calibration' },
      { subject: 'C', score: 0.3, label: 0, split: 'calibration' },
      { subject: 'C', score: 0.55, label: 0, split: 'calibration' },
      { subject: 'C', score: 0.25, label: 0, split: 'calibration' },
      { subject: 'C', score: 0.5, label: 0, split: 'calibration' },
      { subject: 'C', score: 0.75, label: 0, split: 'calibration' },
      { subject: 'D', score: 0.4, label: 1, split: 'calibration' },
      { subject: 'D', score: 0.6, label: 0, split: 'calibration' },
      null,
      { subject: '', score: 0.5, label: 1 },
      { subject: 'E', score: NaN, label: 1 },
      { subject: 'E', score: 1.2, label: 1 },
      { subject: 'E', score: 0.5, label: 2 },
      { subject: 'E', score: '0.5', label: 1 },
      { subject: 'E', score: -0.1, label: 0 },
    ];
    const snapHand = () => JSON.stringify(handRows, (k, v) => (typeof v === 'number' && Number.isNaN(v) ? '__NaN__' : v));
    const snap = snapHand();
    const sum = summarizeSubjectCalibration(handRows);
    const A = sum.subjects.find((s) => s.subject === 'A');
    const C = sum.subjects.find((s) => s.subject === 'C');
    const Dd = sum.subjects.find((s) => s.subject === 'D');
    const okA = A && A.n === 6 && A.positives === 3 && A.negatives === 3 && A.usable === true
      && A.baseline === 0.4 && near(A.se.baseline, 0.101653, 1e-6)
      && A.threshold === 0.4 && A.temperature === 0.3125 && near(A.logTemperature, -1.163151, 1e-6)
      && A.se.threshold === 0.086801 && A.se.logTemperature === 0.728975
      && same(A.available, { baseline: true, threshold: true, logTemperature: true })
      && same(A.reasons, {}) && same(A.atBoundary, { threshold: false, temperature: false })
      && A.bootstrapValid.threshold === 35 && A.bootstrapValid.logTemperature === 35
      && A.bootstrapFallback.threshold === false && A.bootstrapFallback.logTemperature === false
      && same(A.moments, { m1: 0.5, m0: 0.3, sp2: 0.0625, sep: 0.2 });
    const okC = C && C.n === 6 && C.positives === 0 && C.negatives === 6 && C.usable === true
      && C.baseline === 0.4 && near(C.se.baseline, 0.101653, 1e-6) && C.threshold === null && C.temperature === null
      && C.logTemperature === null && C.se.threshold === null && C.se.logTemperature === null
      && same(C.available, { baseline: true, threshold: false, logTemperature: false })
      && C.reasons.threshold === 'single-class' && C.reasons.logTemperature === 'single-class' && C.bootstrapValid.threshold === 0;
    const okD = Dd && Dd.n === 2 && Dd.usable === false && Dd.baseline === null && Dd.threshold === null
      && same(Dd.available, { baseline: false, threshold: false, logTemperature: false })
      && Dd.reasons.baseline === 'too-few-samples' && Dd.reasons.threshold === 'too-few-samples';
    const okSum = sum.available === true && sum.schema === 'microx-individualize-summary' && sum.subjectCount === 3
      && sum.usableSubjectCount === 2 && sum.excludedTestSamples === 2 && sum.skippedSamples === 7
      && sum.calibrationSamples === 14 && sum.warnings.length === 7 && sum.noAccuracyClaim === true
      && sum.subjects.map((s) => s.subject).join(',') === 'A,C,D'
      && sum.method.baseline === 'calibration-mean' && sum.method.threshold === 'class-mean-midpoint'
      && sum.method.bootstrapResamples === 40 && sum.method.bootstrapMinValid === 10
      && sum.leakGuard.fitSplitsUsed.join(',') === 'calibration,train,val' && sum.leakGuard.testSplitExcludedFromFit === true
      && sum.leakGuard.testSamplesUsedInFit === 0 && sum.leakGuard.excludedTestSamples === 2
      && snapHand() === snap && handRows.some((r) => r && r.subject === 'E' && typeof r.score === 'number' && Number.isNaN(r.score))
      && !hasBadNum(JSON.stringify(sum));

    // 剔除 test 行后 A 的估计与 SE 完全一致，仅计数变化
    const calOnlyRows = handRows.filter((r) => r && r.split !== 'test');
    const sumCal = summarizeSubjectCalibration(calOnlyRows);
    const ACal = sumCal.subjects.find((s) => s.subject === 'A');
    const okInv = same(A, ACal) && sumCal.excludedTestSamples === 0 && sumCal.skippedSamples === 6
      && sum.excludedTestSamples === 2 && snapHand() === snap;

    // 边界处保守 SE 放大：温度落在下界 0.1
    const boundaryRows = [
      { subject: 'B', score: 0.2, label: 0 }, { subject: 'B', score: 0.3, label: 0 },
      { subject: 'B', score: 0.7, label: 1 }, { subject: 'B', score: 0.8, label: 1 },
    ];
    const sumB = summarizeSubjectCalibration(boundaryRows);
    const B = sumB.subjects[0];
    const fallbackLogT = (Math.log(2.5) - Math.log(0.1)) / 4;
    const okB = sumB.available === true && B && B.temperature === 0.1 && near(B.logTemperature, Math.log(0.1), 1e-6)
      && near(B.se.logTemperature, round6(fallbackLogT / 2), 1e-9)
      && B.atBoundary.temperature === true && B.atBoundary.threshold === false
      && B.bootstrapValid.threshold === 35 && B.bootstrapFallback.threshold === false
      && near(B.threshold, 0.5, 1e-9) && B.se.threshold === 0.028507;

    const badSums = [
      summarizeSubjectCalibration(null), summarizeSubjectCalibration({}), summarizeSubjectCalibration('x'),
    ];
    const okBad1 = badSums.every((r) => r.available === false && r.reason === 'invalid-samples' && r.subjects.length === 0
      && r.subjectCount === 0 && r.excludedTestSamples === 0 && r.skippedSamples === 0 && Array.isArray(r.warnings));
    const emptySum = summarizeSubjectCalibration([]);
    const testOnlySum = summarizeSubjectCalibration(handRows.filter((r) => r && r.split === 'test'));
    const fewSum = summarizeSubjectCalibration(handRows.filter((r) => r && r.subject === 'D'));
    const okBad2 = emptySum.available === false && emptySum.reason === 'no-samples'
      && testOnlySum.available === false && testOnlySum.reason === 'no-calibration-samples' && testOnlySum.excludedTestSamples === 2
      && fewSum.available === false && fewSum.reason === 'too-few-samples' && fewSum.subjectCount === 1 && fewSum.usableSubjectCount === 0;
    if (!(okA && okC && okD && okSum && okInv && okB && okBad1 && okBad2)) {
      throw new Error(JSON.stringify({ okA, okC, okD, okSum, okInv, okB, okBad1, okBad2, A, C, D: Dd, B }));
    }
    check('summarizeSubjectCalibration：手算矩估计（baseline 0.4/threshold 0.4/temperature 0.3125/logTemperature -1.163151）、bootstrap SE 与边界放大、单类/样本不足/非法行计数、test split 永不进入拟合且结果不变、退化 reason、不可变', true);
  } catch (err) {
    check('summarizeSubjectCalibration：手算矩估计/bootstrap SE/test 排除/退化', false, String(err.message || err));
  }

  // 3) DerSimonian–Laird 先验 / EB 收缩 / 端到端拟合
  try {
    const prior3 = fitHierarchicalPrior([fakeSummary('A', 0.3, 0.1), fakeSummary('B', 0.6, 0.1), fakeSummary('C', 0.9, 0.1)]);
    const pb = prior3.params.baseline;
    const okPrior3 = prior3.available === true && prior3.schema === 'microx-individualize-prior'
      && prior3.method === 'dersimonian-laird-random-effects' && prior3.subjectCount === 3
      && pb.available === true && pb.k === 3 && pb.mean === 0.6 && near(pb.se, 0.057735, 1e-6)
      && pb.tau === 0.282843 && pb.tauSq === 0.08 && pb.q === 18 && pb.i2 === 0.888889
      && pb.totalWeight === 300 && pb.subjects.join(',') === 'A,B,C'
      && ['threshold', 'logTemperature'].every((n) => prior3.params[n].available === true && prior3.params[n].mean === 0.6
        && prior3.params[n].tauSq === 0.08 && same(prior3.params[n].subjects, ['A', 'B', 'C']))
      && prior3.warnings.length === 0 && prior3.noAccuracyClaim === true && !hasBadNum(JSON.stringify(prior3));

    const priorHom = fitHierarchicalPrior([fakeSummary('A', 1, 1), fakeSummary('B', 2, 1), fakeSummary('C', 3, 1)]);
    const ph = priorHom.params.baseline;
    const okHom = priorHom.available === true && ph.mean === 2 && ph.se === 0.57735 && ph.tauSq === 0 && ph.tau === 0
      && ph.q === 2 && ph.i2 === 0 && round6(priorHom.params.logTemperature.mean) === 2;

    const priorTwo = fitHierarchicalPrior([fakeSummary('A', 0.3, 0.1), fakeSummary('B', 0.6, 0.1)]);
    const priorOne = fitHierarchicalPrior([fakeSummary('A', 0.3, 0.1)]);
    const okPriorBad = priorTwo.available === false && priorTwo.reason === 'too-few-subjects'
      && priorTwo.params.baseline.available === false && priorTwo.params.baseline.reason === 'below-min-subjects'
      && priorTwo.params.baseline.k === 2 && priorTwo.params.baseline.mean === null
      && priorOne.available === false && priorOne.reason === 'too-few-subjects' && priorOne.params.baseline.reason === 'too-few-subjects'
      && fitHierarchicalPrior(null).available === false && fitHierarchicalPrior(null).reason === 'no-subject-summaries'
      && fitHierarchicalPrior([]).available === false && fitHierarchicalPrior([]).reason === 'too-few-subjects'
      && fitHierarchicalPrior([{ subject: 'A', available: { baseline: true }, baseline: NaN, se: { baseline: 0 } }]).available === false;

    // 异质先验收缩手算
    const shr = shrinkSubjectParameters([fakeSummary('A', 0.3, 0.1)], prior3);
    const a = shr.subjects[0];
    const priorSe = 0.057735;
    const z = 1.959963984540054;
    const expectedPostSd = Math.sqrt((8 / 9) * 0.01 + (1 / 9) ** 2 * priorSe * priorSe);
    const okShrink = shr.available === true && shr.schema === 'microx-individualize-shrunk' && shr.subjectCount === 1
      && shr.subjects.length === 1 && a.subject === 'A' && a.complete === true && a.baseline === 0.333333
      && a.threshold === 0.333333 && a.logTemperature === 0.333333 && a.temperature === 1.395612
      && a.shrinkWeights.baseline === 0.888889 && a.shrinkWeights.threshold === 0.888889 && a.shrinkWeights.logTemperature === 0.888889
      && a.posteriorSd.baseline === 0.094499 && nearArr(a.ci95.baseline, [0.148119, 0.518548], 1e-6)
      && nearArr(a.ci95.threshold, [0.148119, 0.518548], 1e-6)
      && nearArr(a.temperatureCi95, [1.159651, 1.679587], 1e-6)
      && near(expectedPostSd, a.posteriorSd.baseline, 2e-6)
      && same(a.raw, { baseline: 0.3, threshold: 0.3, logTemperature: 0.3 })
      && same(a.se, { baseline: 0.1, threshold: 0.1, logTemperature: 0.1 })
      && same(a.available, { baseline: true, threshold: true, logTemperature: true })
      && same(a.rawAvailable, { baseline: true, threshold: true, logTemperature: true })
      && same(a.usedPriorOnly, { baseline: false, threshold: false, logTemperature: false })
      && typeof shr.shrinkNote === 'string' && /posteriorMean/.test(shr.shrinkNote) && same(shr.prior, prior3)
      && !hasBadNum(JSON.stringify(shr));

    // 同质 τ²=0 → 权重 0（完全池化到先验均值）
    const shrinkHom = shrinkSubjectParameters([fakeSummary('A', 1, 1)], priorHom);
    const hom = shrinkHom.subjects[0];
    const homSe = 0.57735;
    const okShrinkHom = shrinkHom.available === true && hom.baseline === 2 && hom.shrinkWeights.baseline === 0
      && hom.posteriorSd.baseline === homSe
      && nearArr(hom.ci95.baseline, [round6(2 - z * homSe), round6(2 + z * homSe)], 1e-5)
      && hom.raw.baseline === 1 && hom.se.baseline === 1;

    // 原始估计不可用（单类/样本不足）→ 先验回退，权重 0，usedPriorOnly 标记
    const partial = { subject: 'B', available: { baseline: true }, baseline: 0.4, se: { baseline: 0.1 } };
    const shrinkFallback = shrinkSubjectParameters([partial], prior3);
    const fb = shrinkFallback.subjects[0];
    const fbSd = Math.sqrt(0.08 + priorSe * priorSe);
    const okFallback = shrinkFallback.available === true && fb.complete === true
      && fb.baseline === 0.422222 && fb.shrinkWeights.baseline === 0.888889
      && fb.raw.threshold === null && fb.raw.logTemperature === null && fb.threshold === 0.6 && fb.logTemperature === 0.6
      && fb.temperature === 1.822119 && fb.shrinkWeights.threshold === 0 && fb.shrinkWeights.logTemperature === 0
      && fb.usedPriorOnly.baseline === false && fb.usedPriorOnly.threshold === true && fb.usedPriorOnly.logTemperature === true
      && fb.rawAvailable.baseline === true && fb.rawAvailable.threshold === false
      && fb.available.threshold === true && near(fb.posteriorSd.threshold, round6(fbSd), 1e-6)
      && nearArr(fb.ci95.threshold, [round6(0.6 - z * fbSd), round6(0.6 + z * fbSd)], 1e-5) && !hasBadNum(JSON.stringify(shrinkFallback));

    const shrinkBad = [
      shrinkSubjectParameters(null, prior3), shrinkSubjectParameters([fakeSummary('A', 0.3, 0.1)], null),
      shrinkSubjectParameters([fakeSummary('A', 0.3, 0.1)], {}),
    ];
    const shrinkBad2 = shrinkSubjectParameters([fakeSummary('A', 0.3, 0.1)], priorOne);
    const okShrinkBad = shrinkBad[0].available === false && shrinkBad[0].reason === 'no-subject-summaries'
      && shrinkBad[1].available === false && shrinkBad[1].reason === 'invalid-prior'
      && shrinkBad[2].available === false && shrinkBad[2].reason === 'invalid-prior'
      && shrinkBad2.available === false && shrinkBad2.reason === 'too-few-subjects';

    // 端到端 fit：默认合成样本
    const data = makeSyntheticIndividualData({});
    const samplesSnap = JSON.stringify(data.samples);
    const fit = fitIndividualizedParameters(data.samples);
    const s01 = fit.subjects.find((s) => s.subject === 'S01');
    const s10 = fit.subjects.find((s) => s.subject === 'S10');
    const okFit = fit.available === true && fit.schema === 'microx-individualize-fit' && fit.subjectCount === 16
      && fit.completeSubjectCount === 16 && fit.calibrationSamples === 240 && fit.excludedTestSamples === 800
      && fit.skippedSamples === 0 && fit.testSamplesUsedInFit === 0 && fit.fitSplitsUsed.join(',') === 'calibration,train,val'
      && fit.leakGuard.testSplitExcludedFromFit === true && fit.leakGuard.testSamplesUsedInFit === 0 && fit.leakGuard.excludedTestSamples === 800
      && fit.prior.available === true && fit.prior.method === 'dersimonian-laird-random-effects'
      && fit.prior.params.baseline.k === 16 && fit.prior.params.threshold.k === 15 && fit.prior.params.logTemperature.k === 15
      && fit.subjects.length === 16 && s01 && s01.complete === true && s01.available.baseline === true && s01.available.threshold === true
      && s01.available.logTemperature === true && s01.rawAvailable.threshold === true && s01.usedPriorOnly.threshold === false
      && s01.raw.baseline === 0.440231 && s01.raw.threshold === 0.412829 && s01.se.baseline === 0.056717
      && s01.se.threshold === 0.044006 && s01.se.logTemperature === 0.243299 && s01.shrinkWeights.baseline === 0.77454
      && s01.shrinkWeights.threshold === 0.869034 && s01.shrinkWeights.logTemperature === 0
      && s01.baseline === 0.44962 && s01.threshold === 0.415437 && s01.temperature === 0.129306
      && s10 && s10.rawAvailable.baseline === true && s10.rawAvailable.threshold === false && s10.rawAvailable.logTemperature === false
      && s10.usedPriorOnly.threshold === true && s10.usedPriorOnly.logTemperature === true && s10.available.threshold === true
      && s10.complete === true && s10.threshold === fit.prior.params.threshold.mean
      && fit.subjects.every((s) => s.complete === true && Object.values(s.available).every(Boolean)
        && ['baseline', 'threshold', 'logTemperature'].every((n) => typeof s.shrinkWeights[n] === 'number'
          && s.shrinkWeights[n] >= 0 && s.shrinkWeights[n] <= 1 && Array.isArray(s.ci95[n]) && s.ci95[n].length === 2
          && s.ci95[n][0] <= s.ci95[n][1]))
      && JSON.stringify(data.samples) === samplesSnap && !hasBadNum(JSON.stringify(fit));

    // test 行永不参与拟合：剔除 test 后的拟合结果（除计数）与全量完全一致
    const fitCal = fitIndividualizedParameters(data.samples.filter((s) => s.split !== 'test'));
    const okFitInv = fitCal.available === true && fitCal.excludedTestSamples === 0
      && same(fitCal.subjects, fit.subjects) && same(fitCal.prior, fit.prior)
      && fitCal.calibrationSamples === 240 && fitCal.completeSubjectCount === 16;

    const testOnly = data.samples.filter((s) => s.split === 'test');
    const fitNull = fitIndividualizedParameters(null);
    const fitEmpty = fitIndividualizedParameters([]);
    const fitTestOnly = fitIndividualizedParameters(testOnly);
    const fitHand = fitIndividualizedParameters(handRowsForFit());
    const okFitBad = fitNull.available === false && fitNull.reason === 'invalid-samples'
      && fitEmpty.available === false && fitEmpty.reason === 'no-samples'
      && fitTestOnly.available === false && fitTestOnly.reason === 'no-calibration-samples' && fitTestOnly.excludedTestSamples === 800
      && fitTestOnly.leakGuard.testSplitExcludedFromFit === true && fitTestOnly.leakGuard.testSamplesUsedInFit === 0
      && fitHand.available === false && fitHand.reason === 'too-few-subjects'
      && !hasBadNum(JSON.stringify([fitNull, fitEmpty, fitTestOnly, fitHand]));

    if (!(okPrior3 && okHom && okPriorBad && okShrink && okShrinkHom && okFallback && okShrinkBad && okFit && okFitInv && okFitBad)) {
      throw new Error(JSON.stringify({ okPrior3, okHom, okPriorBad, okShrink, okShrinkHom, okFallback, okShrinkBad, okFit, okFitInv, okFitBad, a, hom, fb, s01, s10 }));
    }
    check('fitHierarchicalPrior/shrinkSubjectParameters/fitIndividualizedParameters：DerSimonian–Laird 手算均值 0.6/τ²=0.08/SE 0.057735、同质 τ²=0 权重 0、异质收缩 0.333333/权重 0.888889/CI、先验回退权重 0、非法退化；端到端 16 受试者 240 校准/排除 800 test、剔除 test 后拟合一致、退化 reason', true);
  } catch (err) {
    check('分层先验/EB 收缩/端到端拟合：手算与防泄漏一致性', false, String(err.message || err));
  }

  // 4) predictIndividualized
  try {
    const pm = { threshold: 0.5, temperature: 0.25 };
    const pmSnap = JSON.stringify(pm);
    const p1 = predictIndividualized(pm, 0.75);
    const p2 = predictIndividualized(pm, 0.5);
    const p3 = predictIndividualized({ params: { threshold: 0.4, temperature: 2 } }, 0.4);
    const p4 = predictIndividualized({ threshold: 0.5, logTemperature: Math.log(0.25) }, 0.75);
    const p5 = predictIndividualized(pm, 1.2);
    const p6 = predictIndividualized(pm, 1.2, { scoreBounds: true });
    const p7 = predictIndividualized(pm, 0.75, null);
    const okPos = p1.available === true && p1.probability === 0.731059 && near(p1.probabilityRaw, 1 / (1 + Math.exp(-1)), 1e-12)
      && p1.logit === 1 && p1.score === 0.75 && p1.threshold === 0.5 && p1.temperature === 0.25
      && p2.available === true && p2.probability === 0.5 && p2.logit === 0
      && p3.available === true && p3.probability === 0.5 && p3.logit === 0
      && p4.available === true && p4.probability === 0.731059 && near(p4.probabilityRaw, p1.probabilityRaw, 1e-12)
      && p5.available === true && near(p5.probability, round6(1 / (1 + Math.exp(-2.8))), 1e-6)
      && p6.available === false && p6.reason === 'score-out-of-range' && p6.probability === null
      && p7.available === true && p7.probability === 0.731059 && JSON.stringify(pm) === pmSnap;

    const badParams = [null, {}, { threshold: 0.5 }, { threshold: 0.5, temperature: 0 }, { threshold: 0.5, temperature: -1 },
      { threshold: NaN, temperature: 1 }, { threshold: Infinity, temperature: 1 }, { threshold: 0.5, temperature: 'abc' }];
    const okBadParams = badParams.every((pr) => {
      const r = predictIndividualized(pr, 0.5);
      return r.available === false && r.reason === 'invalid-params' && r.probability === null && !hasBadNum(JSON.stringify(r));
    });
    const badScores = [NaN, Infinity, -Infinity, 'abc', undefined, {}];
    const okBadScores = badScores.every((x) => {
      const r = predictIndividualized(pm, x);
      return r.available === false && r.reason === 'invalid-score' && r.probability === null && !hasBadNum(JSON.stringify(r));
    });
    if (!(okPos && okBadParams && okBadScores)) throw new Error(JSON.stringify({ okPos, okBadParams, okBadScores, p1, p5, p6 }));
    check('predictIndividualized：sigmoid((0.75−0.5)/0.25)=0.731059/logit 1、嵌套 params 与 logTemperature 回退、scoreBounds 越界退化、非法参数/分数 available:false+reason 且不扩散 NaN', true);
  } catch (err) {
    check('predictIndividualized：概率/logit/回退与非法退化', false, String(err.message || err));
  }

  // 5) bootstrapPairedGain
  try {
    const baseArrays = [[0.5, 0.5, 0.5], [0.5, 0.6]];
    const snap = JSON.stringify(baseArrays);
    const lo = bootstrapPairedGain([0.5, 0.5, 0.5], [0.25, 0.25, 0.25]);
    const hi = bootstrapPairedGain([0.5, 0.6], [0.6, 0.7], { higherIsBetter: true });
    const loReverse = bootstrapPairedGain([0.5, 0.6], [0.6, 0.7]);
    const mixedArgs = [[0.3, 0.2, 0.4, 0.5, 0.35], [0.28, 0.22, 0.33, 0.49, 0.3]];
    const mixedBase = bootstrapPairedGain(...mixedArgs);
    const mixedAgain = bootstrapPairedGain(...mixedArgs);
    const mixedOpts = bootstrapPairedGain(...mixedArgs, { resamples: 501, alpha: 0.1, seed: 9 });
    const mixedOptsAgain = bootstrapPairedGain(...mixedArgs, null);
    const single = bootstrapPairedGain([0.5], [0.4]);
    const okPos = lo.available === true && lo.gain === 0.25 && nearArr(lo.ci, [0.25, 0.25], 0)
      && lo.positiveRate === 1 && lo.n === 3 && lo.resamples === 200 && lo.seed === 42 && lo.alpha === 0.05
      && lo.higherIsBetter === false && lo.degenerate === false && lo.noAccuracyClaim === true
      && lo.evidenceLevel === 'synthetic_or_toolchain_only'
      && hi.available === true && hi.gain === 0.1 && nearArr(hi.ci, [0.1, 0.1], 0) && hi.higherIsBetter === true && hi.positiveRate === 1
      && loReverse.available === true && loReverse.gain === -0.1 && nearArr(loReverse.ci, [-0.1, -0.1], 0)
      && mixedBase.available === true && mixedBase.gain === 0.026 && mixedBase.ci[0] <= mixedBase.ci[1]
      && same(mixedBase, mixedAgain) && mixedOpts.available === true && mixedOpts.resamples === 501 && mixedOpts.alpha === 0.1 && mixedOpts.seed === 9
      && mixedOpts.gain === 0.026 && mixedOpts.ci[0] <= mixedOpts.ci[1] && mixedOpts.positiveRate >= 0 && mixedOpts.positiveRate <= 1
      && same(mixedOptsAgain, bootstrapPairedGain(...mixedArgs, { seed: 42 }))
      && single.available === true && single.gain === 0.1 && single.n === 1 && single.degenerate === true
      && same(baseArrays, JSON.parse(snap)) && !hasBadNum(JSON.stringify([lo, hi, mixedBase, mixedOpts, single]));

    const badBoot = [
      [null, null, 'invalid-values'], [[1, 2], 'x', 'invalid-values'], [[1, 2], [1], 'length-mismatch'],
      [[], [], 'empty-values'], [[1, NaN], [1, 2], 'non-finite-values'], [[1, 2], [1, Infinity], 'non-finite-values'],
      [[1, 'x'], [1, 2], 'non-finite-values'],
    ];
    const okBad = badBoot.every(([b, c, reason]) => {
      const r = bootstrapPairedGain(b, c);
      return r.available === false && r.reason === reason && r.gain === null && r.ci === null && r.noAccuracyClaim === true;
    });
    if (!(okPos && okBad)) throw new Error(JSON.stringify({ okPos, okBad, lo, hi, mixedBase, mixedOpts, single }));
    check('bootstrapPairedGain：常数差值手算 gain 0.25/CI[0.25,0.25]/positiveRate 1、higher-is-better 方向、混合配对均值 0.026、种子确定性/自定义 resamples/alpha、n=1 degenerate、非法输入 reason 且不抛错', true);
  } catch (err) {
    check('bootstrapPairedGain：配对增益/CI/方向/确定性与非法退化', false, String(err.message || err));
  }

  // 6) evaluateIndividualization：LOSO / 防泄漏 / 退化
  try {
    const data = makeSyntheticIndividualData({});
    const samplesSnap = JSON.stringify(data.samples);
    const ev = evaluateIndividualization(data.samples, { seed: 20261224 });
    const sc = ev.strategies;
    const cmp = ev.comparison;
    const okEv = ev.available === true && ev.schema === 'microx-individualize-evaluation'
      && ev.subjectCount === 15 && ev.candidateSubjectCount === 15 && ev.testSamples === 800
      && ev.excludedTestSamples === 800 && ev.calibrationSamples === 240 && ev.skippedSamples === 0
      && ev.skippedSubjects.length === 1 && ev.skippedSubjects[0].subject === 'S10' && ev.skippedSubjects[0].reason === 'no-separation'
      && sc.hierarchical.subjects === 15 && sc.hierarchical.brier === 0.177787 && sc.hierarchical.logLoss === 0.529077
      && sc.hierarchical.baselineMse === 0.037143 && sc.hierarchical.accuracy === 0.733333
      && sc.independent.brier === 0.185441 && sc.independent.logLoss === 0.548221 && sc.independent.accuracy === 0.733333
      && sc.global.brier === 0.1906 && sc.global.logLoss === 0.561416 && sc.global.baselineMse === 0.047712 && sc.global.accuracy === 0.709333
      && cmp.vsIndependent.brier.gain === 0.007654 && nearArr(cmp.vsIndependent.brier.ci, [0.002083, 0.013359], 1e-6)
      && cmp.vsIndependent.brier.positiveRate === 1 && cmp.vsIndependent.brier.higherIsBetter === false
      && cmp.vsIndependent.logLoss.gain === 0.019143 && nearArr(cmp.vsIndependent.logLoss.ci, [0.004334, 0.033453], 1e-6)
      && cmp.vsIndependent.accuracy.higherIsBetter === true && cmp.vsIndependent.baselineMse.higherIsBetter === false
      && cmp.vsGlobal.brier.gain === 0.012813 && nearArr(cmp.vsGlobal.brier.ci, [-0.004429, 0.035266], 1e-6)
      && cmp.vsGlobal.logLoss.gain === 0.032339 && nearArr(cmp.vsGlobal.logLoss.ci, [-0.013266, 0.089326], 1e-6)
      && cmp.vsGlobal.baselineMse.gain === 0.010569 && nearArr(cmp.vsGlobal.baselineMse.ci, [0.004551, 0.017475], 1e-6)
      && cmp.vsGlobal.accuracy.gain === 0.024 && cmp.vsGlobal.accuracy.higherIsBetter === true
      && same(ev.shrinkDiagnostics.meanShrinkWeights, { baseline: 0.81875, threshold: 0.882096, logTemperature: 0.211249 })
      && same(ev.leakGuard, {
        fitSplitsUsed: ['calibration', 'train', 'val'], testSplitExcludedFromFit: true, losoPriorExcludesTarget: true,
        testSamplesUsedInFit: 0, excludedTestSamples: 800, targetCalibrationUsedForSubjectRawFit: true,
      })
      && ev.options.seed === 20261224 && ev.options.bootstrapResamples === 200 && ev.options.minSubjects === 3
      && ev.options.minCalibrationSamples === 4 && ev.options.minTestSamples === 2 && ev.options.minEvalSubjects === 2 && ev.options.ciAlpha === 0.05
      && ev.noAccuracyClaim === true && ev.evidenceLevel === 'synthetic_or_toolchain_only'
      && JSON.stringify(data.samples) === samplesSnap && !hasBadNum(JSON.stringify(ev));

    // 手算 LOSO：S01 的群体先验只由其余 15 名受试者拟合
    const optsSame = { seed: 20261224 };
    const sum = summarizeSubjectCalibration(data.samples, optsSame);
    const sumS01 = sum.subjects.find((s) => s.subject === 'S01');
    const priorOthers = fitHierarchicalPrior(sum.subjects.filter((s) => s.subject !== 'S01'), optsSame);
    const manualShrink = shrinkSubjectParameters([sumS01], priorOthers, optsSame).subjects[0];
    const actualS01 = ev.subjects.find((s) => s.subject === 'S01');
    const okLoso = actualS01 && same(actualS01.raw, {
      baseline: manualShrink.raw.baseline, threshold: manualShrink.raw.threshold,
      temperature: round6(Math.exp(manualShrink.raw.logTemperature)),
    })
      && same(actualS01.shrunk, {
        baseline: manualShrink.baseline, threshold: manualShrink.threshold, temperature: manualShrink.temperature,
      })
      && actualS01.shrunkLogTemperature === manualShrink.logTemperature
      && same(actualS01.priorMean, {
        baseline: priorOthers.params.baseline.mean, threshold: priorOthers.params.threshold.mean,
        temperature: round6(Math.exp(priorOthers.params.logTemperature.mean)), logTemperature: priorOthers.params.logTemperature.mean,
      })
      && same(actualS01.se, { baseline: sumS01.se.baseline, threshold: sumS01.se.threshold, logTemperature: sumS01.se.logTemperature })
      && same(actualS01.shrinkWeights, manualShrink.shrinkWeights) && same(actualS01.posteriorSd, manualShrink.posteriorSd)
      && same(actualS01.ci95, manualShrink.ci95) && same(actualS01.temperatureCi95, manualShrink.temperatureCi95)
      && actualS01.calibrationSamples === 15 && actualS01.testSamples === 50
      && actualS01.raw.baseline === 0.440231 && actualS01.raw.threshold === 0.412829
      && actualS01.shrunk.baseline === 0.449636 && actualS01.shrunk.threshold === 0.41755 && actualS01.shrunk.temperature === 0.126937
      && same(actualS01.priorMean, { baseline: 0.48386, threshold: 0.447274, temperature: 0.138437, logTemperature: -1.977339 })
      && same(actualS01.shrinkWeights, { baseline: 0.784422, threshold: 0.86293, logTemperature: 0.441734 })
      && actualS01.metrics.hierarchical.brier === 0.176296 && actualS01.metrics.independent.brier === 0.179696
      && actualS01.metrics.global.brier === 0.165951 && actualS01.metrics.hierarchical.n === 50;

    // 翻转 S01 的 test 标签：拟合参数/先验/权重/CI 不变，仅评估指标变化（证明 test 行不参与任何拟合）
    const flipped = data.samples.map((r) => (r.split === 'test' && r.subject === 'S01' ? { ...r, label: 1 - r.label } : r));
    const evFlip = evaluateIndividualization(flipped, optsSame);
    const flipS01 = evFlip.subjects.find((s) => s.subject === 'S01');
    const fitKeys = ['raw', 'se', 'shrunk', 'shrunkLogTemperature', 'priorMean', 'shrinkWeights', 'posteriorSd', 'ci95', 'temperatureCi95'];
    const okFlip = evFlip.available === true && flipS01
      && fitKeys.every((k) => same(flipS01[k], actualS01[k]))
      && flipS01.metrics.hierarchical.brier === 0.491836 && flipS01.metrics.independent.brier === 0.510077
      && flipS01.metrics.hierarchical.brier !== actualS01.metrics.hierarchical.brier
      && flipS01.metrics.hierarchical.accuracy === 0.24 && !same(flipS01.metrics, actualS01.metrics)
      && evFlip.excludedTestSamples === 800 && evFlip.leakGuard.testSamplesUsedInFit === 0;

    // 追加无校准受试者的 test 行 + 非法行：跳过计数、测试样本纳入评估排除、不污染其他受试者拟合
    const augmented = [
      ...data.samples,
      { subject: 'T01', score: 0.2, label: 1, split: 'test' },
      { subject: 'T01', score: 0.8, label: 0, split: 'test' },
      { subject: 'T01', score: 0.5, label: 1, split: 'test' },
      null, { subject: 'B', score: NaN, label: 1, split: 'calibration' },
    ];
    const evAug = evaluateIndividualization(augmented, optsSame);
    const augS01 = evAug.subjects.find((s) => s.subject === 'S01');
    const okAug = evAug.available === true && evAug.subjectCount === 15 && evAug.candidateSubjectCount === 15
      && evAug.excludedTestSamples === 803 && evAug.testSamples === 803 && evAug.skippedSamples === 2
      && evAug.skippedSubjects.some((s) => s.subject === 'T01' && s.reason === 'no-calibration-samples')
      && evAug.skippedSubjects.some((s) => s.subject === 'S10' && s.reason === 'no-separation')
      && same(augS01.shrunk, actualS01.shrunk) && same(augS01.priorMean, actualS01.priorMean)
      && same(augS01.shrinkWeights, actualS01.shrinkWeights) && !hasBadNum(JSON.stringify(evAug));

    // 确定性/自定义种子
    const ev7a = evaluateIndividualization(data.samples, { seed: 7, bootstrapResamples: 50, minSubjects: 3 });
    const ev7b = evaluateIndividualization(data.samples, { seed: 7, bootstrapResamples: 50, minSubjects: 3 });
    const okDet = ev7a.available === true && same(ev7a, ev7b) && !same(ev7a.strategies, ev.strategies)
      && ev7a.subjectCount === 15 && ev7a.strategies.hierarchical.brier === 0.178091
      && ev7a.strategies.independent.brier === 0.185441 && ev7a.strategies.global.brier === 0.190355
      && ev7a.comparison.vsIndependent.brier.gain === 0.00735 && nearArr(ev7a.comparison.vsIndependent.brier.ci, [0.002459, 0.013036], 1e-6)
      && ev7a.options.bootstrapResamples === 50 && ev7a.options.seed === 7 && same(JSON.parse(JSON.stringify(ev7a)), ev7a);

    const testOnly = data.samples.filter((s) => s.split === 'test');
    const calOnly = data.samples.filter((s) => s.split !== 'test');
    const evBad = evaluateIndividualization(null);
    const evEmpty = evaluateIndividualization([]);
    const evTestOnly = evaluateIndividualization(testOnly);
    const evNoTest = evaluateIndividualization(calOnly);
    const evHighMinEval = evaluateIndividualization(data.samples, { minEvalSubjects: 20 });
    const evNoEligible = evaluateIndividualization(data.samples, { minTestSamples: 51 });
    const evLosoFail = evaluateIndividualization(data.samples, { minSubjects: 100 });
    const okDeg = evBad.available === false && evBad.reason === 'invalid-samples'
      && evEmpty.available === false && evEmpty.reason === 'no-samples'
      && evTestOnly.available === false && evTestOnly.reason === 'no-calibration-samples' && evTestOnly.excludedTestSamples === 800
      && evNoTest.available === false && evNoTest.reason === 'no-test-samples' && evNoTest.excludedTestSamples === 0
      && evNoTest.leakGuard.testSplitExcludedFromFit === true && evNoTest.leakGuard.testSamplesUsedInFit === 0
      && evHighMinEval.available === false && evHighMinEval.reason === 'too-few-eval-subjects' && evHighMinEval.subjects.length === 15
      && evNoEligible.available === false && evNoEligible.reason === 'no-eligible-subjects' && evNoEligible.skippedSubjects.length === 16
      && evNoEligible.skippedSubjects.filter((s) => s.reason === 'too-few-test-samples').length === 15
      && evLosoFail.available === false && evLosoFail.reason === 'no-eligible-subjects'
      && evLosoFail.skippedSubjects.length === 16
      && evLosoFail.skippedSubjects.filter((s) => s.reason === 'loso-prior-unavailable').length === 15
      && evLosoFail.skippedSubjects.some((s) => s.subject === 'S10' && s.reason === 'no-separation')
      && !hasBadNum(JSON.stringify([evBad, evEmpty, evTestOnly, evNoTest, evHighMinEval, evNoEligible, evLosoFail]));

    if (!(okEv && okLoso && okFlip && okAug && okDet && okDeg)) {
      throw new Error(JSON.stringify({ okEv, okLoso, okFlip, okAug, okDet, okDeg, actualS01, flipS01, ev7a: ev7a.strategies, deg: { high: [evHighMinEval.reason, evHighMinEval.subjects && evHighMinEval.subjects.length], noElig: evNoEligible.skippedSubjects && evNoEligible.skippedSubjects.slice(-2), loso: evLosoFail.skippedSubjects && evLosoFail.skippedSubjects[0] } }));
    }
    check('evaluateIndividualization：默认 LOSO Brier 0.177787 vs independent 0.185441/global 0.1906、配对增益 0.007654 CI[0.002083,0.013359]；手算 LOSO 先验仅用其余受试者；翻转目标 test 标签拟合字段完全不变仅指标变化；缺校准/缺测试/最小评估数/最小测试数/先验不足退化 reason；非法行跳过且不污染拟合', true);
  } catch (err) {
    check('evaluateIndividualization：LOSO 先验/防泄漏校验/退化', false, String(err.message || err));
  }

  // 7) simulateIndividualization
  try {
    const sim = simulateIndividualization({});
    const s = sim.strategies;
    const c = sim.comparison;
    const simAgain = simulateIndividualization({});
    const okSim = sim.available === true && sim.schema === 'microx-individualize-simulation' && sim.syntheticOnly === true
      && sim.noAccuracyClaim === true && sim.evidenceLevel === 'synthetic_only' && sim.seed === 20261224
      && sim.subjects === 16 && sim.calibrationPerSubject === 15 && sim.testPerSubject === 50 && sim.subjectCount === 15
      && sim.skippedSubjects.length === 1 && sim.skippedSubjects[0].subject === 'S10' && sim.skippedSubjects[0].reason === 'no-separation'
      && sim.excludedTestSamples === 800 && sim.testSamples === 800 && sim.skippedSamples === 0
      && s.hierarchical.brier === 0.177787 && s.hierarchical.logLoss === 0.529077 && s.hierarchical.baselineMse === 0.037143 && s.hierarchical.accuracy === 0.733333
      && s.independent.brier === 0.185441 && s.independent.logLoss === 0.548221 && s.global.brier === 0.1906 && s.global.logLoss === 0.561416
      && s.hierarchical.brier < s.independent.brier && s.hierarchical.brier < s.global.brier
      && s.hierarchical.logLoss < s.independent.logLoss && s.hierarchical.logLoss < s.global.logLoss
      && c.vsIndependent.brier.gain === 0.007654 && nearArr(c.vsIndependent.brier.ci, [0.002083, 0.013359], 1e-6) && c.vsIndependent.brier.ci[0] > 0
      && c.vsIndependent.logLoss.gain === 0.019143 && nearArr(c.vsIndependent.logLoss.ci, [0.004334, 0.033453], 1e-6) && c.vsIndependent.logLoss.ci[0] > 0
      && c.vsGlobal.brier.gain === 0.012813 && c.vsGlobal.brier.gain > 0
      && c.vsGlobal.baselineMse.gain === 0.010569 && nearArr(c.vsGlobal.baselineMse.ci, [0.004551, 0.017475], 1e-6) && c.vsGlobal.baselineMse.ci[0] > 0
      && same(sim.shrinkDiagnostics.meanShrinkWeights, { baseline: 0.81875, threshold: 0.882096, logTemperature: 0.211249 })
      && Object.values(sim.shrinkDiagnostics.meanShrinkWeights).every((w) => Number.isFinite(w) && w >= 0 && w <= 1)
      && same(sim.leakGuard, {
        fitSplitsUsed: ['calibration', 'train', 'val'], testSplitExcludedFromFit: true, losoPriorExcludesTarget: true,
        testSamplesUsedInFit: 0, excludedTestSamples: 800, targetCalibrationUsedForSubjectRawFit: true,
      })
      && same(sim.evaluationOptions, {
        minSubjects: 3, minCalibrationSamples: 4, minTestSamples: 2, minEvalSubjects: 2,
        bootstrapResamples: 200, ciAlpha: 0.05, seed: 20261224,
      })
      && sim.synthetic.subjects === 16 && sim.synthetic.totalSamples === 1040 && sim.synthetic.seed === 20261224
      && sim.truth.length === 16 && /ACC-02/.test(sim.caveat) && /不代表真实/.test(sim.caveat)
      && same(sim, simAgain) && same(JSON.parse(JSON.stringify(sim)), sim) && !hasBadNum(JSON.stringify(sim));

    const customOpts = { subjects: 10, calibrationPerSubject: 12, testPerSubject: 30, seed: 123, bootstrapResamples: 50 };
    const customSnap = JSON.stringify(customOpts);
    const cs = simulateIndividualization(customOpts);
    const csAgain = simulateIndividualization({ ...customOpts });
    const csSeed2 = simulateIndividualization({ ...customOpts, seed: 124 });
    const cW = cs.available ? cs.shrinkDiagnostics.meanShrinkWeights : null;
    const okCustom = cs.available === true && cs.seed === 123 && cs.subjects === 10 && cs.calibrationPerSubject === 12
      && cs.testPerSubject === 30 && cs.subjectCount === 10 && cs.skippedSubjects.length === 0
      && cs.excludedTestSamples === 300 && cs.testSamples === 300 && cs.synthetic.totalSamples === 420
      && cs.evaluationOptions.seed === 123 && cs.evaluationOptions.bootstrapResamples === 50
      && cs.strategies.hierarchical.brier === 0.184006 && cs.strategies.independent.brier === 0.189772
      && cs.strategies.global.brier === 0.184996 && cs.strategies.hierarchical.brier < cs.strategies.independent.brier
      && cs.strategies.hierarchical.logLoss === 0.544254 && cs.strategies.independent.logLoss === 0.561508
      && cs.strategies.hierarchical.logLoss < cs.strategies.independent.logLoss && cs.strategies.hierarchical.logLoss < cs.strategies.global.logLoss
      && cW && ['baseline', 'threshold', 'logTemperature'].every((n) => Number.isFinite(cW[n]) && cW[n] >= 0 && cW[n] <= 1)
      && same(cs, csAgain) && JSON.stringify(customOpts) === customSnap
      && csSeed2.available === true && !same(cs.strategies, csSeed2.strategies) && csSeed2.seed === 124
      && !hasBadNum(JSON.stringify([cs, csSeed2]));

    const simNull = simulateIndividualization(null);
    const simBadOpt = simulateIndividualization({ subjects: 1 });
    const simTwo = simulateIndividualization({ subjects: 2 });
    const simTwoTiny = simulateIndividualization({ subjects: 2, calibrationPerSubject: 2, testPerSubject: 2 });
    const okSimBad = simNull.available === false && simNull.reason === 'invalid-simulation-options'
      && simNull.strategies === null && simNull.comparison === null
      && simBadOpt.available === false && simBadOpt.reason === 'invalid-synthetic-options'
      && simTwo.available === false && simTwo.reason === 'no-eligible-subjects' && simTwo.strategies === null
      && simTwo.comparison === null && simTwo.synthetic && simTwo.synthetic.subjects === 2
      && simTwoTiny.available === false && simTwoTiny.reason === 'too-few-samples'
      && simTwoTiny.strategies === null && simTwoTiny.comparison === null
      && !hasBadNum(JSON.stringify([simNull, simBadOpt, simTwo, simTwoTiny]));
    if (!(okSim && okCustom && okSimBad)) {
      throw new Error(JSON.stringify({ okSim, okCustom, okSimBad, sim: { available: sim.available, seed: sim.seed, subjectCount: sim.subjectCount, strategies: sim.strategies, comparison: sim.comparison, diag: sim.shrinkDiagnostics, evalOpts: sim.evaluationOptions }, cs: { available: cs.available, reason: cs.reason, subjectCount: cs.subjectCount, strategies: cs.strategies, diag: cs.shrinkDiagnostics }, bad: { simNull, simBadOpt, simTwo, simTwoTiny } }));
    }
    check('simulateIndividualization：默认合成模拟 16 受试者/有效 15（S10 no-separation）、hierarchical 0.177787 优于 independent 0.185441 与 global 0.1906、Brier/LogLoss 配对 CI 下界 >0、收缩权重与 leakGuard、确定性/JSON 往返；自定义 10×12×30 seed=123、种子变化、退化 reason', true);
  } catch (err) {
    check('simulateIndividualization：默认/自定义合成模拟、确定性、退化', false, String(err.message || err));
  }

  // 8) CLI 与接线静态契约
  try {
    const data = makeSyntheticIndividualData({});
    const files = {
      samples: writeJson('samples.json', data.samples),
      sampleObj: writeJson('sampleobj.json', { samples: data.samples }),
      testOnly: writeJson('testonly.json', data.samples.filter((s) => s.split === 'test')),
      empty: writeJson('empty.json', []),
      nullJson: writeFile('null.json', 'null'),
      strJson: writeFile('str.json', '"x"'),
      numJson: writeFile('num.json', '42'),
      objNoSamples: writeJson('objnosamples.json', { foo: 1 }),
      badJson: writeFile('bad.json', '{oops'),
      blocker: writeFile('blocker', 'x'),
    };
    const missing = path.join(tmp, 'missing.json');
    const simOut = path.join(tmp, 'sim.json');
    const rs = run(['simulate', '--subjects', '10', '--calibration', '12', '--test', '30', '--seed', '123', '--resamples', '50', '--out', simOut]);
    const js = rs.status === 0 ? JSON.parse(rs.stdout) : null;
    const simCustom = simulateIndividualization({ subjects: 10, calibrationPerSubject: 12, testPerSubject: 30, seed: 123, bootstrapResamples: 50 });
    const okSimCli = rs.status === 0 && js && js.available === true && js.schema === 'microx-individualize-simulation'
      && js.tool === 'scripts/individualize.mjs' && typeof js.appVersion === 'string' && js.appVersion.length > 0
      && typeof js.generatedAt === 'string' && !Number.isNaN(Date.parse(js.generatedAt))
      && /合成受试者与合成样本模拟/.test(js.caveat) && /ACC-02/.test(js.caveat)
      && same(js.options, { subjects: 10, calibrationPerSubject: 12, testPerSubject: 30, seed: 123, bootstrapResamples: 50 })
      && same(js.strategies, simCustom.strategies) && same(js.comparison, simCustom.comparison)
      && same(js.shrinkDiagnostics, simCustom.shrinkDiagnostics) && js.subjectCount === 10 && js.seed === 123
      && JSON.stringify(js.truth) === JSON.stringify(simCustom.truth)
      && rs.stdout === fs.readFileSync(simOut, 'utf8') && /分层贝叶斯个体化模拟/.test(rs.stderr)
      && /不代表真实读心/.test(rs.stderr) && /ACC-02/.test(rs.stderr) && !hasBadNum(rs.stdout);

    const simAutoFile = path.join(tmp, 'sim-auto.json');
    const rsa = run(['simulate', '--out', simAutoFile]);
    const jsa = rsa.status === 0 ? JSON.parse(rsa.stdout) : null;
    const simModule = simulateIndividualization({});
    const okSimAuto = rsa.status === 0 && jsa && jsa.available === true
      && same(jsa.options, { subjects: 16, calibrationPerSubject: 15, testPerSubject: 50, seed: 20261224, bootstrapResamples: 200 })
      && same(jsa.strategies, simModule.strategies) && same(jsa.comparison, simModule.comparison)
      && rsa.stdout === fs.readFileSync(simAutoFile, 'utf8') && /有效 15/.test(rsa.stderr);

    const fitOut = path.join(tmp, 'fit.json');
    const rf = run(['fit', files.samples, '--seed', '7', '--resamples', '40', '--out', fitOut]);
    const jf = rf.status === 0 ? JSON.parse(rf.stdout) : null;
    const fitExpected = fitIndividualizedParameters(data.samples, { seed: 7, subjectBootstrapResamples: 40 });
    const okFitCli = rf.status === 0 && jf && jf.available === true && jf.schema === 'microx-individualize-fit'
      && jf.tool === 'scripts/individualize.mjs' && jf.source.file === 'samples.json'
      && same(jf.options, { subjectBootstrapResamples: 40, seed: 7 })
      && jf.subjectCount === 16 && jf.completeSubjectCount === 16 && jf.calibrationSamples === 240
      && jf.excludedTestSamples === 800 && jf.testSamplesUsedInFit === 0 && jf.skippedSamples === 0
      && same(jf.subjects, fitExpected.subjects) && same(jf.prior, fitExpected.prior)
      && /个体化参数仅由校准/.test(jf.caveat) && /不代表真实读心/.test(jf.caveat)
      && rf.stdout === fs.readFileSync(fitOut, 'utf8') && /分层贝叶斯拟合/.test(rf.stderr)
      && /排除 test 800/.test(rf.stderr) && /不代表真实读心/.test(rf.stderr) && /ACC-02/.test(rf.stderr) && !hasBadNum(rf.stdout);

    const fitObj = run(['fit', files.sampleObj]);
    const jfo = fitObj.status === 0 ? JSON.parse(fitObj.stdout) : null;
    const okFitObj = fitObj.status === 0 && jfo && jfo.available === true && jfo.source.file === 'sampleobj.json'
      && jfo.subjectCount === 16 && same(jfo.subjects, fitIndividualizedParameters(data.samples).subjects)
      && same(jfo.options, { subjectBootstrapResamples: 40 });

    const evalOut = path.join(tmp, 'eval.json');
    const re = run(['eval', files.sampleObj, '--resamples', '50', '--seed', '7', '--min-subjects', '3', '--out', evalOut]);
    const je = re.status === 0 ? JSON.parse(re.stdout) : null;
    const evalExpected = evaluateIndividualization(data.samples, { bootstrapResamples: 50, seed: 7, minSubjects: 3 });
    const okEvalCli = re.status === 0 && je && je.available === true && je.schema === 'microx-individualize-evaluation'
      && je.tool === 'scripts/individualize.mjs' && je.source.file === 'sampleobj.json'
      && same(je.options, { bootstrapResamples: 50, minSubjects: 3, seed: 7 })
      && je.subjectCount === 15 && je.excludedTestSamples === 800
      && je.strategies.hierarchical.brier === 0.178091 && je.comparison.vsIndependent.brier.gain === 0.00735
      && nearArr(je.comparison.vsIndependent.brier.ci, [0.002459, 0.013036], 1e-6)
      && same(je.strategies, evalExpected.strategies) && same(je.comparison, evalExpected.comparison)
      && same(je.subjects, evalExpected.subjects)
      && /LOSO 群体先验与留出测试集对照/.test(je.caveat) && /不代表真实个体化增益/.test(je.caveat)
      && re.stdout === fs.readFileSync(evalOut, 'utf8') && /分层贝叶斯 LOSO 评估/.test(re.stderr)
      && /有效受试者 15/.test(re.stderr) && /不代表真实个体化增益/.test(re.stderr) && /ACC-02/.test(re.stderr) && !hasBadNum(re.stdout);

    // 退化：exit 0 + available:false + reason + stderr 明示（stdout 仍为合法 JSON）
    const degCases = [
      [['simulate', '--subjects', '2'], 'microx-individualize-simulation', 'no-eligible-subjects', /不可用（no-eligible-subjects）/],
      [['fit', files.testOnly], 'microx-individualize-fit', 'no-calibration-samples', /不可用（no-calibration-samples）/],
      [['fit', files.empty], 'microx-individualize-fit', 'no-samples', /不可用（no-samples）/],
      [['eval', files.testOnly], 'microx-individualize-evaluation', 'no-calibration-samples', /不可用（no-calibration-samples）/],
      [['eval', files.empty], 'microx-individualize-evaluation', 'no-samples', /不可用（no-samples）/],
    ];
    const degResults = degCases.map(([args, schema, reason, stderrRe]) => {
      const r = run(args);
      const j = r.status === 0 ? JSON.parse(r.stdout) : null;
      return {
        ok: r.status === 0 && j && j.available === false && j.reason === reason && j.schema === schema
          && typeof j.caveat === 'string' && /不代表真实/.test(j.caveat) && /ACC-02/.test(j.caveat)
          && stderrRe.test(r.stderr) && /不代表真实/.test(r.stderr) && /ACC-02/.test(r.stderr) && !hasBadNum(r.stdout),
        info: { args, status: r.status, out: r.stdout.slice(0, 100), err: r.stderr.slice(0, 160) },
      };
    });
    const okDegCli = degResults.every((x) => x.ok);

    const invalidCases = [
      [], ['bogus'], ['--helpx'],
      ['simulate', 'extra'], ['simulate', '--bogus'], ['simulate', '--subjects'], ['simulate', '--subjects', '1'], ['simulate', '--subjects', '501'],
      ['simulate', '--subjects', '2.5'], ['simulate', '--subjects', 'x'], ['simulate', '--subjects', '2', '--subjects', '3'],
      ['simulate', '--calibration', '1'], ['simulate', '--calibration', '501'], ['simulate', '--test', '0'], ['simulate', '--test', '1001'],
      ['simulate', '--seed', 'abc'], ['simulate', '--seed', '1.5'], ['simulate', '--seed', '2147483648'],
      ['simulate', '--resamples', '9'], ['simulate', '--resamples', '5001'], ['simulate', '--out'],
      ['simulate', '--out', path.join(files.blocker, 'out.json')], ['simulate', '--out', tmp],
      ['fit'], ['fit', files.samples, files.sampleObj], ['fit', files.samples, '--bogus'], ['fit', files.samples, '--seed', 'x'],
      ['fit', files.samples, '--resamples', '3'], ['fit', files.samples, '--resamples', '501'], ['fit', files.samples, '--min-subjects', '3'],
      ['fit', files.samples, '--out'], ['fit', missing], ['fit', files.badJson], ['fit', files.nullJson],
      ['fit', files.strJson], ['fit', files.numJson], ['fit', files.objNoSamples], ['fit', files.samples, '--out', tmp],
      ['eval'], ['eval', files.samples, files.sampleObj], ['eval', files.samples, '--bogus'], ['eval', files.samples, '--min-subjects', '1'],
      ['eval', files.samples, '--min-subjects', '10001'], ['eval', files.samples, '--resamples', '9'], ['eval', files.samples, '--resamples', '5001'],
      ['eval', files.samples, '--out'], ['eval', missing], ['eval', files.badJson], ['eval', files.nullJson],
      ['eval', files.strJson], ['eval', files.numJson], ['eval', files.objNoSamples], ['eval', files.samples, '--out', tmp],
    ];
    const badResults = invalidCases.map((args) => {
      const r = run(args);
      return { status: r.status, out: r.stdout, err: r.stderr, args };
    });
    const badIdx = badResults.map((r, i) => (r.status === 2 && r.out === '' && r.err.length > 0 && /用法：/.test(r.err) && /退出码/.test(r.err) ? -1 : i)).filter((i) => i >= 0);
    const okInvalid = badIdx.length === 0;
    const rHelp = run(['--help']);
    const rHelp2 = run(['simulate', '--help']);
    const rHelp3 = run(['fit', '-h']);
    const rHelp4 = run(['eval', '-h']);
    const okHelp = rHelp.status === 0 && rHelp2.status === 0 && rHelp3.status === 0 && rHelp4.status === 0
      && rHelp.stderr === '' && rHelp2.stderr === '' && rHelp3.stderr === '' && rHelp4.stderr === ''
      && rHelp.stdout === rHelp2.stdout && rHelp.stdout === rHelp3.stdout && rHelp.stdout === rHelp4.stdout
      && /simulate \[--subjects/.test(rHelp.stdout) && /fit samples\.json/.test(rHelp.stdout)
      && /eval samples\.json/.test(rHelp.stdout) && /退出码/.test(rHelp.stdout) && /分层贝叶斯个体化离线工具/.test(rHelp.stdout);

    // 接线静态契约
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const idx = read('assets/js/index.js');
    const sw = read('sw.js');
    const pkg = JSON.parse(read('package.json'));
    const runAll = read('tests/run-all.mjs');
    const ci = read('.github/workflows/ci.yml');
    const ciCov = read('tests/ci_coverage.mjs');
    const scriptText = read('scripts/individualize.mjs');
    const api = read('docs/API.md');
    const symbols = [
      'INDIVIDUALIZE_DEFAULTS', 'INDIVIDUALIZE_PARAMS', 'makeSyntheticIndividualData', 'summarizeSubjectCalibration',
      'fitHierarchicalPrior', 'shrinkSubjectParameters', 'fitIndividualizedParameters', 'predictIndividualized',
      'bootstrapPairedGain', 'evaluateIndividualization', 'simulateIndividualization',
    ];
    const idxRe = /export\s*\{([^}]*)\}\s*from\s*'\.\/individualize\.js';/.exec(idx);
    const idxSyms = idxRe ? idxRe[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
    const apiRow = (api.split(/\r?\n/).find((l) => /\|\s*`assets\/js\/individualize\.js`\s*\|/.test(l)) || '');
    const wiringOk = !!idxRe && idxSyms.length === symbols.length && symbols.every((s) => idxSyms.includes(s))
      && /'\.\/assets\/js\/individualize\.js'/.test(sw)
      && pkg.scripts.individualize === 'node scripts/individualize.mjs' && fs.existsSync(SCRIPT)
      && /runNode\('individualize_tools\.mjs'\)/.test(runAll)
      && /summary\.push\(\['individualize_tools\.mjs', individualizeToolsCode\]\)/.test(runAll)
      && /node tests\/individualize_tools\.mjs/.test(ci) && /Individualized hierarchical calibration/.test(ci)
      && /individualize:\s*'node scripts\/individualize\.mjs'/.test(ciCov)
      && /nodeTests\.includes\('individualize_tools\.mjs'\)/.test(ciCov)
      && /node tests\/individualize_tools\.mjs/.test(ciCov)
      && /from '\.\.\/assets\/js\/individualize\.js'/.test(scriptText)
      && ['simulateIndividualization', 'fitIndividualizedParameters', 'evaluateIndividualization'].every((s) => scriptText.includes(s))
      && /'simulate'/.test(scriptText) && /'fit'/.test(scriptText) && /'eval'/.test(scriptText)
      && /process\.exit\(2\)/.test(scriptText) && /writeSync\(1,/.test(scriptText)
      && apiRow.length > 0 && symbols.every((s) => apiRow.includes(s))
      && /## 个体化离线工具 CLI（`scripts\/individualize\.mjs`）/.test(api)
      && /node scripts\/individualize\.mjs simulate/.test(api) && /node scripts\/individualize\.mjs fit/.test(api)
      && /node scripts\/individualize\.mjs eval/.test(api) && /ACC-02/.test(apiRow);

    if (!(okSimCli && okSimAuto && okFitCli && okFitObj && okEvalCli && okDegCli && okInvalid && okHelp && wiringOk)) {
      throw new Error(JSON.stringify({
        okSimCli, okSimAuto, okFitCli, okFitObj, okEvalCli, okDegCli, okInvalid, okHelp, wiringOk,
        badIdx: badIdx.map((i) => ({ i, args: invalidCases[i], r: { status: badResults[i].status, out: badResults[i].out.slice(0, 60), err: badResults[i].err.slice(0, 160) } })),
        deg: degResults.filter((x) => !x.ok).map((x) => x.info),
        wiring: { idxRe: !!idxRe, idxSyms, sw: /individualize\.js/.test(sw), pkg: pkg.scripts.individualize, runAll: /individualize_tools/.test(runAll), ci: /individualize_tools/.test(ci), stepName: /Individualized hierarchical calibration/.test(ci), ciCovMap: /individualize:\s*'node scripts\/individualize\.mjs'/.test(ciCov), ciCovNode: /nodeTests\.includes\('individualize_tools\.mjs'\)/.test(ciCov), ciCovCi: /node tests\/individualize_tools\.mjs/.test(ciCov), scriptImport: /individualize\.js/.test(scriptText), apiRowLen: apiRow.length, apiCli: /## 个体化离线工具 CLI/.test(api), apiRowTail: apiRow.slice(-120) },
      }));
    }
    check('CLI individualize.mjs：simulate/fit/eval 正向、默认与自定义参数、--out 与 stdout 完全一致、模块对照一致、stderr 摘要与边界声明；5 类退化 exit 0 + available:false/reason；53 类参数/文件/JSON/结构/写入非法 exit 2 + stdout 空 + 用法/退出码；--help/-h exit 0；接线静态契约（index.js 11 符号/sw.js/package.json/run-all/ci.yml/ci_coverage/API 模块行与 CLI 节）', true);
  } catch (err) {
    check('CLI individualize.mjs：正向/退化/非法输入与接线静态契约', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

function handRowsForFit() {
  return [
    { subject: 'A', score: 0.05, label: 0 },
    { subject: 'A', score: 0.3, label: 0 },
    { subject: 'A', score: 0.55, label: 0 },
    { subject: 'A', score: 0.25, label: 1 },
    { subject: 'A', score: 0.5, label: 1 },
    { subject: 'A', score: 0.75, label: 1 },
    { subject: 'C', score: 0.1, label: 0 }, { subject: 'C', score: 0.2, label: 0 },
    { subject: 'C', score: 0.8, label: 1 }, { subject: 'C', score: 0.9, label: 1 },
  ];
}

console.log('\n===== 分层贝叶斯个体化离线工具回归（候选批次 92） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
