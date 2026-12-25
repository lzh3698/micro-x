/**
 * tests/conformal_tools.mjs — 保形预测集与在线覆盖（ACI）回归（候选批次 89 / 第八十九批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) CONFORMAL_DEFAULTS 冻结；conformalQuantile 有限样本秩公式（含 ⌈(n+1)(1−α)⌉ 与 k>n 保守取 1）；
 *     fitConformalModel 对象/数组概率、指定/自动 classes、跳过计数、确定性、不修改入参、JSON 往返后预测集等价、截断与秩超界警告；
 *  2) conformalPredictionSet 手算用例：阈值=1−q、成员按概率降序、并列稳定、空集默认回退 top-1 与 keep-empty、
 *     全类集标记、概率自动归一化、非法概率/无模型明确不可用；
 *  3) 交换样本经验覆盖回归（合成 3 类 softmax）：目标 0.9 下覆盖率在容差内、平均集合集大小 <2、Wilson CI 覆盖经验值、逐类覆盖；
 *  4) evaluateConformalSets 手算/空集/全类集/重复类去重/不可用；拟合与流退化保护、非法选项回退且无 NaN/Infinity；
 *  5) updateAciAlpha 公式/上下界/γ=0/非法输入；runAciStream 退化与跳过计数；
 *  6) 注入漂移（前后段交换类 0/1 概率）下：静态分裂共形覆盖崩溃，ACI 在过渡期后把覆盖率拉回目标附近、
 *     平均集合大小有界（未无限放宽为全类集）、α 始终在 [minAlpha,maxAlpha] 内、确定性可复现、γ=0 退化为静态；
 *  7) CLI `scripts/conformal_eval.mjs`：干净/漂移流、--out 与 stdout 一致、--alpha/--gamma/--min-alpha/--max-alpha/--min-calibration/
 *     --empty-policy/--classes、小样本与全非法概率 exit 0 不可用、24+ 类非法输入 exit 2、--help；
 *  8) 接线静态契约（index.js 导出 7 符号、sw.js 预缓存 conformal.js、CLI 导入/选项、package.json conformal:eval、CI 步骤）。
 * 说明：全部为合成夹具；有限样本覆盖以可交换性为前提，ACI 仅控制长期平均覆盖；不代表真实准确率、实证覆盖保证或诊断/测谎结论。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONFORMAL_DEFAULTS, conformalQuantile, fitConformalModel, conformalPredictionSet,
  evaluateConformalSets, updateAciAlpha, runAciStream,
} from '../assets/js/conformal.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'conformal_eval.mjs');
const checks = [];
const check = (name, fn) => {
  try {
    const detail = fn();
    if (typeof detail === 'string' && detail.startsWith('FAIL:')) checks.push({ name, ok: false, detail: detail.slice(5) });
    else checks.push({ name, ok: true, detail: '' });
  } catch (err) {
    checks.push({ name, ok: false, detail: String(err?.stack || err?.message || err) });
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const near = (a, b, eps = 1e-6) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);

function lcg(seed) { let s = (Number(seed) >>> 0) || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function softmax(z) {
  const m = Math.max(...z);
  const e = z.map((x) => Math.exp(x - m));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / sum);
}
const K = 3;
/** 合成 3 类样本：先抽真实类 y，再围绕 y 构造 logits 与 softmax 概率；swap=true 时交换类 0/1 的 logits（注入条件分布漂移） */
function genOne(rng, { swap = false, names = null } = {}) {
  const y = Math.floor(rng() * K);
  const noise = () => rng() + rng() + rng() + rng() - 2;
  const logits = [0, 1, 2].map((k) => (k === y ? 1.3 : 0) + noise() * 1.2);
  if (swap) { const t = logits[0]; logits[0] = logits[1]; logits[1] = t; }
  return { probs: softmax(logits), label: names ? names[y] : y };
}
function genSamples(seed, n, opts = {}) {
  const rng = lcg(seed);
  const out = [];
  for (let i = 0; i < n; i++) out.push(genOne(rng, opts));
  return out;
}
function genDriftStream(seed, cleanN, driftN) {
  const rng = lcg(seed);
  const out = [];
  for (let i = 0; i < cleanN; i++) out.push(genOne(rng));
  for (let i = 0; i < driftN; i++) out.push(genOne(rng, { swap: true }));
  return out;
}
const CAL = genSamples(12345, 300);
const TEST_CLEAN = genSamples(54321, 1000);
const STREAM_DRIFT = genDriftStream(999, 200, 800);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-conformal-'));
const writeJson = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(obj), 'utf8'); return p; };
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 40 * 1024 * 1024 });

// 1) 默认值、分位、拟合、JSON 往返、跳过与警告
check('CONFORMAL_DEFAULTS 冻结默认值；conformalQuantile 有限样本秩（含 ⌈(n+1)(1−α)⌉ 与 k>n 保守取 1）；fitConformalModel 对象/数组概率、跳过计数、确定性、不修改入参、JSON 往返后预测集等价、截断与秩超界警告', () => {
  const D = CONFORMAL_DEFAULTS;
  assert(Object.isFrozen(D), 'DEFAULTS not frozen');
  assert(D.alpha === 0.1 && D.minCalibrationSamples === 20 && D.maxClasses === 64 && D.maxCalibrationSamples === 5000
    && D.aciGamma === 0.005 && D.aciMinAlpha === 0.001 && D.aciMaxAlpha === 0.5 && D.aciWindows === 5
    && D.minStreamSamples === 10 && D.tolerance === 0.05 && D.emptySetPolicy === 'top-1', 'defaults mismatch: ' + JSON.stringify(D));

  const qEmpty = conformalQuantile([], 0.1);
  assert(qEmpty.available === false && qEmpty.reason === 'no-calibration-scores' && qEmpty.quantile === null && qEmpty.n === 0, 'qEmpty');
  const q1 = conformalQuantile([0.1, 0.2, 0.3, 0.4, 0.5], 0.2);
  assert(q1.available && q1.n === 5 && q1.rank === 5 && near(q1.quantile, 0.5) && q1.rankExceeds === false && near(q1.targetCoverage, 0.8), 'q1 ' + JSON.stringify(q1));
  const q2 = conformalQuantile([0.1, 0.2, 0.3, 0.4, 0.5], 0.1);
  assert(q2.available && q2.n === 5 && q2.rank === 6 && q2.quantile === 1 && q2.rankExceeds === true, 'q2 ' + JSON.stringify(q2));
  const q3 = conformalQuantile(Array.from({ length: 9 }, (_, i) => Number(((i + 1) / 10).toFixed(2))), 0.1);
  assert(q3.available && q3.rank === 9 && q3.rankExceeds === false && near(q3.quantile, 0.9), 'q3 ' + JSON.stringify(q3));
  const qJunk = conformalQuantile([1, 'x', NaN, Infinity, -Infinity], 9);
  assert(qJunk.available && qJunk.n === 1 && qJunk.alpha === 0.5 && qJunk.rank === 1 && qJunk.quantile === 1 && qJunk.rankExceeds === false, 'qJunk ' + JSON.stringify(qJunk));

  const handObj = Array.from({ length: 20 }, () => ({ probs: { a: 0.6, b: 0.3, c: 0.1 }, label: 'a' }));
  const handSnap = JSON.stringify(handObj);
  const mObj = fitConformalModel(handObj, { alpha: 0.1 });
  assert(mObj.available === true && mObj.classes.join(',') === 'a,b,c' && mObj.calibrationSamples === 20 && mObj.scores.length === 20
    && mObj.scores.every((x) => near(x, 0.4, 1e-8)) && near(mObj.quantile, 0.4, 1e-8) && mObj.quantileRank === 19 && mObj.rankExceeds === false, 'mObj ' + JSON.stringify(mObj));
  assert(JSON.stringify(handObj) === handSnap, 'input mutated');
  assert(mObj.warnings.some((w) => w.code === 'small-calibration'), 'missing small-calibration warning');
  const mObj2 = fitConformalModel(handObj, { alpha: 0.1 });
  assert(JSON.stringify(mObj) === JSON.stringify(mObj2), 'non-deterministic fit');

  const handArr = Array.from({ length: 25 }, () => ({ probs: [0.7, 0.3], label: 0 }));
  const mArr = fitConformalModel(handArr, { classes: ['x', 'y'] });
  assert(mArr.available && mArr.classes.join(',') === 'x,y' && mArr.calibrationSamples === 25 && near(mArr.quantile, 0.3, 1e-8), 'mArr');

  const mix = [
    ...Array.from({ length: 20 }, () => ({ probs: { a: 0.6, b: 0.3, c: 0.1 }, label: 'a' })),
    { probs: { a: -0.1, b: 0.6, c: 0.5 }, label: 'a' },
    { probs: { a: 0, b: 0, c: 0 }, label: 'a' },
    { probs: [0.5, 0.5], label: 0 },
    { probs: { a: 0.5, b: 0.3, c: 0.2 }, label: 'zzz' },
    { probs: { a: 0.5, b: 0.3, c: 0.2 } },
  ];
  const mMix = fitConformalModel(mix, { classes: ['a', 'b', 'c'] });
  assert(mMix.available && mMix.calibrationSamples === 20 && mMix.skipped.invalidProbabilities === 3 && mMix.skipped.missingOrMismatchedLabel === 2, 'mix skipped ' + JSON.stringify(mMix.skipped));
  assert(mMix.warnings.some((w) => w.code === 'invalid-probabilities') && mMix.warnings.some((w) => w.code === 'label-mismatch'), 'mix warnings');

  const mRank = fitConformalModel(handObj, { alpha: 0.01 });
  assert(mRank.available && mRank.rankExceeds === true && mRank.quantile === 1 && mRank.warnings.some((w) => w.code === 'rank-exceeds'), 'rankExceeds ' + JSON.stringify(mRank));

  const varied = Array.from({ length: 40 }, (_, i) => {
    const step = i % 5;
    return { probs: [0.5 + step * 0.05, 0.3, 0.2 - step * 0.05], label: 0 };
  });
  const mTrunc = fitConformalModel(varied, { classes: ['a', 'b', 'c'], maxCalibrationSamples: 20, minCalibrationSamples: 10 });
  assert(mTrunc.available && mTrunc.calibrationSamples === 20 && mTrunc.warnings.some((w) => w.code === 'calibration-truncated' && w.dropped === 20), 'trunc ' + JSON.stringify(mTrunc.warnings));
  assert(mTrunc.quantile >= 0.3 - 1e-8 && mTrunc.quantile <= 0.5 + 1e-8, 'trunc quantile ' + mTrunc.quantile);

  const mJson = JSON.parse(JSON.stringify(mObj));
  const probe = [0.45, 0.4, 0.15];
  const setA = conformalPredictionSet(probe, mObj);
  const setB = conformalPredictionSet(probe, mJson);
  assert(JSON.stringify(setA) === JSON.stringify(setB), 'JSON roundtrip not equivalent');
  assert(!hasBadNum(JSON.stringify(mObj)) && !hasBadNum(JSON.stringify(setA)), 'bad num in model/set');
});

// 2) 预测集行为（手算阈值/空集/全类集/非法输入）
check('conformalPredictionSet：阈值 1−q 成员判定、按概率降序与并列稳定、空集默认回退 top-1 与 keep-empty、全类集标记、概率归一化、非法概率/无模型明确不可用', () => {
  const cal = Array.from({ length: 20 }, () => ({ probs: [0.4, 0.35, 0.25], label: 0 }));
  const model = fitConformalModel(cal, { classes: ['a', 'b', 'c'], alpha: 0.1 });
  assert(model.available && near(model.quantile, 0.6, 1e-8), 'model prep ' + JSON.stringify(model));
  const s1 = conformalPredictionSet([0.45, 0.4, 0.15], model);
  assert(s1.available && s1.classes.join(',') === 'a,b' && s1.size === 2 && s1.empty === false && s1.full === false && s1.rawEmpty === false && s1.fallbackToTop === false, 's1 ' + JSON.stringify(s1));
  assert(s1.members[0].class === 'a' && near(s1.members[0].prob, 0.45, 1e-6) && near(s1.threshold, 0.4, 1e-8) && near(s1.quantile, 0.6, 1e-8) && s1.topClass === 'a' && near(s1.topProb, 0.45, 1e-6) && s1.targetCoverage === 0.9 && s1.emptySetPolicy === 'top-1', 's1 fields');
  const tie = conformalPredictionSet([0.45, 0.45, 0.1], model);
  assert(tie.classes.join(',') === 'a,b' && tie.topClass === 'a', 'tie ' + JSON.stringify(tie.classes));
  const sEmptyDefault = conformalPredictionSet([0.38, 0.33, 0.29], model);
  assert(sEmptyDefault.available && sEmptyDefault.rawEmpty === true && sEmptyDefault.empty === false && sEmptyDefault.fallbackToTop === true
    && sEmptyDefault.classes.join(',') === 'a' && sEmptyDefault.size === 1, 'empty default ' + JSON.stringify(sEmptyDefault));
  const sEmptyKeep = conformalPredictionSet([0.38, 0.33, 0.29], model, { emptySetPolicy: 'keep-empty' });
  assert(sEmptyKeep.rawEmpty === true && sEmptyKeep.empty === true && sEmptyKeep.fallbackToTop === false && sEmptyKeep.classes.length === 0 && sEmptyKeep.size === 0 && sEmptyKeep.emptySetPolicy === 'keep-empty', 'empty keep');
  const sNorm = conformalPredictionSet([4.5, 4, 1.5], model);
  assert(sNorm.classes.join(',') === 'a,b', 'unnormalized');
  const sObj = conformalPredictionSet({ a: 0.45, b: 0.4, c: 0.15 }, model);
  assert(sObj.classes.join(',') === 'a,b', 'object probs');
  const sFull = conformalPredictionSet([0.4, 0.35, 0.25], model, { alpha: 0.01 });
  assert(sFull.available && sFull.rankExceeds === true && sFull.quantile === 1 && sFull.full === true && sFull.size === 3
    && sFull.classes.join(',') === 'a,b,c' && sFull.empty === false && near(sFull.threshold, 0, 1e-9), 'full ' + JSON.stringify(sFull));
  for (const [bad, label] of [[[0.8, -0.1, 0.3], 'negative'], [[0, 0, 0], 'zero-sum'], [[0.5, 0.5], 'short'], [null, 'null'], ['x', 'string'], [[NaN, 0.5, 0.5], 'NaN']]) {
    const s = conformalPredictionSet(bad, model);
    assert(s.available === false && s.reason === 'invalid-probabilities' && s.classes.length === 0 && s.size === 0, 'invalid ' + label + ' ' + JSON.stringify(s));
    assert(!hasBadNum(JSON.stringify(s)), 'bad num invalid ' + label);
  }
  const sNo = conformalPredictionSet([0.5, 0.3, 0.2], null);
  assert(sNo.available === false && sNo.reason === 'no-conformal-model', 'no model');
  const sUnavail = conformalPredictionSet([0.5, 0.3, 0.2], { available: false });
  assert(sUnavail.available === false && sUnavail.reason === 'no-conformal-model', 'unavailable model');
});

// 3) 交换样本覆盖回归
check('交换样本（合成 3 类 softmax）分裂共形覆盖：目标 0.9 下经验覆盖率在容差内、平均集合大小 <2、空集率 0、Wilson CI 包住经验值、逐类覆盖与口径一致；α 增大时集合单调不增', () => {
  const model = fitConformalModel(CAL, { alpha: 0.1 });
  assert(model.available && model.classes.join(',') === '0,1,2' && model.calibrationSamples === 300 && model.rankExceeds === false && model.quantile > 0.4 && model.quantile < 0.9, 'model ' + JSON.stringify({ q: model.quantile, cls: model.classes, n: model.calibrationSamples }));
  const sets = TEST_CLEAN.map((s) => conformalPredictionSet(s.probs, model));
  assert(sets.every((s) => s.available && s.size >= 1 && s.size <= 3), 'all sets available');
  const ev = evaluateConformalSets(sets.map((s) => s.classes), TEST_CLEAN.map((s) => s.label), { targetCoverage: 0.9, classes: model.classes });
  assert(ev.available && ev.n === 1000 && ev.covered >= 860 && ev.coverage <= 0.95, 'coverage out of range ' + JSON.stringify({ c: ev.coverage, cov: ev.covered }));
  assert(ev.withinTolerance === true && ev.absGap <= 0.05 + 1e-12, 'not within tolerance ' + JSON.stringify({ gap: ev.gap }));
  assert(ev.averageSetSize > 1 && ev.averageSetSize < 2, 'avg size ' + ev.averageSetSize);
  assert(ev.emptyCount === 0 && ev.emptyRate === 0, 'empty rate');
  assert(Array.isArray(ev.coverageCi95) && ev.coverageCi95.length === 2 && ev.coverageCi95[0] <= ev.coverage && ev.coverageCi95[1] >= ev.coverage, 'Wilson CI ' + JSON.stringify(ev.coverageCi95));
  assert(ev.distinctClasses === 3 && Object.keys(ev.byClass).sort().join(',') === '0,1,2', 'byClass keys');
  assert(Object.values(ev.byClass).reduce((a, b) => a + b.n, 0) === 1000, 'byClass n sum');
  assert(Object.values(ev.byClass).every((b) => b.coverage >= 0.78 && b.coverage <= 0.99), 'byClass coverage ' + JSON.stringify(ev.byClass));
  const evObjInput = evaluateConformalSets(sets.map((s, i) => ({ classes: s.classes, label: TEST_CLEAN[i].label })), null, { targetCoverage: 0.9, classes: model.classes });
  assert(evObjInput.available && evObjInput.coverage === ev.coverage && evObjInput.averageSetSize === ev.averageSetSize, 'object input mismatch');
  const model2 = fitConformalModel(CAL, { alpha: 0.2 });
  assert(model2.quantile <= model.quantile + 1e-12, 'quantile monotonic');
  const sets2 = TEST_CLEAN.map((s) => conformalPredictionSet(s.probs, model2));
  const avg2 = evaluateConformalSets(sets2.map((s) => s.classes), TEST_CLEAN.map((s) => s.label), { targetCoverage: 0.8, classes: model2.classes });
  assert(avg2.available && avg2.averageSetSize <= ev.averageSetSize + 1e-12 && avg2.coverage < ev.coverage, 'alpha=0.2 should be tighter/lower coverage ' + JSON.stringify({ a: avg2.coverage, b: ev.coverage, s2: avg2.averageSetSize, s1: ev.averageSetSize }));
});

// 4) 评估手算/退化保护/非法选项
check('evaluateConformalSets 手算/空集/全类集/重复去重/不可用；fitConformalModel 与 runAciStream 退化保护（无样本/类别不足/过多/样本不足/全部非法/无模型/流不足）及非法选项回退无 NaN；跳过样本计数', () => {
  const empty = evaluateConformalSets([], []);
  assert(empty.available === false && empty.reason === 'no-scorable-pairs' && empty.coverage === null && empty.coverageCi95 === null && empty.n === 0, 'empty eval');
  const empty2 = evaluateConformalSets([{ foo: 1 }], null);
  assert(empty2.available === false && empty2.reason === 'no-scorable-pairs', 'invalid pairs eval');
  const ev = evaluateConformalSets([['a'], ['a', 'b'], ['c']], ['a', 'b', 'a'], { targetCoverage: 0.9 });
  assert(ev.available && ev.n === 3 && ev.covered === 2 && near(ev.coverage, 0.6667, 1e-4) && near(ev.averageSetSize, 1.3333, 1e-4)
    && ev.emptyCount === 0 && ev.meetsTarget === false && ev.withinTolerance === false && ev.distinctClasses === 3, 'hand eval ' + JSON.stringify(ev));
  assert(ev.byClass.a.n === 2 && ev.byClass.a.covered === 1 && near(ev.byClass.a.coverage, 0.5, 1e-4) && ev.byClass.b.n === 1 && ev.byClass.b.covered === 1, 'hand byClass');
  assert(ev.coverageCi95[0] < ev.coverage && ev.coverageCi95[1] > ev.coverage, 'hand CI');
  const evEmptySets = evaluateConformalSets([['a'], []], ['a', 'b'], { targetCoverage: 0.5 });
  assert(evEmptySets.covered === 1 && near(evEmptySets.coverage, 0.5, 1e-4) && evEmptySets.emptyCount === 1 && near(evEmptySets.emptyRate, 0.5, 1e-4) && near(evEmptySets.averageSetSize, 0.5, 1e-4), 'empty sets eval ' + JSON.stringify(evEmptySets));
  const evFull = evaluateConformalSets([['a', 'b'], ['a', 'b']], ['a', 'b'], { targetCoverage: 0.9, classes: ['a', 'b'] });
  assert(evFull.covered === 2 && evFull.coverage === 1 && evFull.fullCount === 2 && evFull.fullRate === 1 && evFull.withinTolerance === false, 'full eval ' + JSON.stringify(evFull));
  const evDup = evaluateConformalSets([['a', 'a']], ['a'], { classes: ['a', 'b'] });
  assert(evDup.covered === 1 && near(evDup.averageSetSize, 1, 1e-6) && evDup.fullCount === 0, 'dup eval');
  const evJunk = evaluateConformalSets([{ set: ['a'], label: 'a' }, null, { set: 'bad', label: 'a' }], null, { targetCoverage: 7, tolerance: 'x' });
  assert(evJunk.available && evJunk.n === 1 && evJunk.coverage === 1 && near(evJunk.targetCoverage, 0.9, 1e-6) && evJunk.tolerance === 0.05 && !hasBadNum(JSON.stringify(evJunk)), 'junk eval');

  assert(fitConformalModel([]).reason === 'no-calibration-samples', 'no cal reason');
  const oneClass = fitConformalModel([{ probs: { only: 1 }, label: 'only' }]);
  assert(oneClass.available === false && oneClass.reason === 'too-few-classes', 'too-few-classes');
  const tooMany = fitConformalModel(Array.from({ length: 20 }, () => ({ probs: [0.4, 0.3, 0.2, 0.1], label: 0 })), { classes: ['a', 'b', 'c', 'd'], maxClasses: 3, minCalibrationSamples: 3 });
  assert(tooMany.available === false && tooMany.reason === 'too-many-classes' && tooMany.classCount === 4, 'too-many-classes ' + JSON.stringify(tooMany));
  const insuf = fitConformalModel(Array.from({ length: 5 }, () => ({ probs: [0.6, 0.3, 0.1], label: 0 })), { classes: ['a', 'b', 'c'] });
  assert(insuf.available === false && insuf.reason === 'insufficient-calibration-samples' && insuf.calibrationSamples === 5 && insuf.minCalibrationSamples === 20, 'insufficient ' + JSON.stringify(insuf));
  const allBad = fitConformalModel(Array.from({ length: 20 }, () => ({ probs: [-1, 2], label: 0 })), { minCalibrationSamples: 5 });
  assert(allBad.available === false && allBad.reason === 'insufficient-calibration-samples' && allBad.skipped.invalidProbabilities === 20, 'allBad ' + JSON.stringify(allBad));
  const hand = Array.from({ length: 20 }, () => ({ probs: [0.6, 0.3, 0.1], label: 0 }));
  const junkFit = fitConformalModel(hand, { alpha: NaN, minCalibrationSamples: 'x', maxCalibrationSamples: null, maxClasses: 'no', classes: null });
  assert(junkFit.available && junkFit.alpha === 0.1 && junkFit.calibrationSamples === 20 && !hasBadNum(JSON.stringify(junkFit)), 'junk fit');
  const aMax = fitConformalModel(hand, { alpha: 2 });
  assert(aMax.available && aMax.alpha === 0.5 && aMax.targetCoverage === 0.5, 'alpha clamp max');
  const aZero = fitConformalModel(hand, { alpha: -1 });
  assert(aZero.available && aZero.alpha === 0.001 && aZero.rankExceeds === true && aZero.quantile === 1, 'alpha clamp min ' + JSON.stringify({ a: aZero.alpha, re: aZero.rankExceeds }));

  const mGood = fitConformalModel(hand, { classes: ['a', 'b', 'c'] });
  const aciNo = runAciStream(mGood, STREAM_DRIFT, {});
  assert(aciNo.available && aciNo.evaluated === 1000, 'aci baseline');
  const aciNull = runAciStream(null, STREAM_DRIFT, {});
  assert(aciNull.available === false && aciNull.reason === 'no-conformal-model' && Array.isArray(aciNull.steps) && aciNull.steps.length === 0, 'aci no model');
  const aciEmpty = runAciStream(mGood, []);
  assert(aciEmpty.available === false && aciEmpty.reason === 'insufficient-stream-samples' && aciEmpty.evaluated === 0, 'aci empty stream');
  const aciShort = runAciStream(mGood, STREAM_DRIFT.slice(0, 5));
  assert(aciShort.available === false && aciShort.reason === 'insufficient-stream-samples' && aciShort.evaluated === 5 && aciShort.minStreamSamples === 10, 'aci short stream');
  const mixed = [
    ...STREAM_DRIFT.slice(0, 12),
    { probs: [-1, 2, 0], label: 0 },
    { probs: [0.5, 0.3, 0.2], label: 'zzz' },
    { probs: [0.5, 0.3, 0.2] },
  ];
  const aciMix = runAciStream(mGood, mixed, { minStreamSamples: 5, includeSteps: false });
  assert(aciMix.available && aciMix.evaluated === 12 && aciMix.streamSamples === 15 && aciMix.skipped.invalidProbabilities === 1 && aciMix.skipped.missingOrMismatchedLabel === 2, 'aci mixed ' + JSON.stringify(aciMix.skipped));
  assert(aciMix.warnings.some((w) => w.code === 'invalid-probabilities') && aciMix.warnings.some((w) => w.code === 'label-mismatch') && aciMix.warnings.some((w) => w.code === 'stream-samples-skipped'), 'aci mixed warnings');
  assert(Array.isArray(aciMix.steps) && aciMix.steps.length === 0, 'includeSteps false');
  const aciJunkOpts = runAciStream(mGood, STREAM_DRIFT.slice(0, 50), { alpha: NaN, gamma: 'x', minAlpha: null, maxAlpha: undefined, windows: 'z', alpha0: NaN, minStreamSamples: 'q' });
  assert(aciJunkOpts.available && near(aciJunkOpts.alphaTarget, 0.1, 1e-9) && near(aciJunkOpts.gamma, 0.005, 1e-9) && aciJunkOpts.minAlpha >= 0.001 && aciJunkOpts.evaluated === 50 && !hasBadNum(JSON.stringify(aciJunkOpts)), 'aci junk opts ' + JSON.stringify({ a: aciJunkOpts.alphaTarget, g: aciJunkOpts.gamma, m: aciJunkOpts.minAlpha }));
});

// 5) ACI 单步更新
check('updateAciAlpha：覆盖→α 上升（收紧）、未覆盖→α 下降（放宽）、上下界夹紧、γ=0 不变、默认参数与非法输入回退（无 NaN）', () => {
  const u1 = updateAciAlpha(0.1, true, { alphaTarget: 0.1, gamma: 0.05, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(near(u1.alpha, 0.105, 1e-8) && u1.error === 0 && u1.covered === true && near(u1.delta, 0.005, 1e-8) && u1.clamped === false, 'u1 ' + JSON.stringify(u1));
  const u2 = updateAciAlpha(0.1, false, { alphaTarget: 0.1, gamma: 0.05, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(near(u2.alpha, 0.055, 1e-8) && u2.error === 1 && u2.covered === false && near(u2.delta, -0.045, 1e-8) && u2.clamped === false, 'u2 ' + JSON.stringify(u2));
  const uMin = updateAciAlpha(0.002, false, { alphaTarget: 0.1, gamma: 0.05, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(uMin.alpha === 0.001 && uMin.clamped === true && near(uMin.delta, -0.001, 1e-8), 'uMin ' + JSON.stringify(uMin));
  const uMax = updateAciAlpha(0.499, true, { alphaTarget: 0.1, gamma: 0.05, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(uMax.alpha === 0.5 && uMax.clamped === true, 'uMax ' + JSON.stringify(uMax));
  const uZero = updateAciAlpha(0.1, false, { alphaTarget: 0.1, gamma: 0, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(uZero.alpha === 0.1 && uZero.clamped === false && near(uZero.delta, 0, 1e-9), 'gamma 0');
  const uDef = updateAciAlpha(0.1, false);
  assert(near(uDef.alpha, 0.0955, 1e-8) && near(uDef.gamma, 0.005, 1e-9) && near(uDef.alphaTarget, 0.1, 1e-9) && uDef.minAlpha === 0.001 && uDef.maxAlpha === 0.5, 'defaults ' + JSON.stringify(uDef));
  const uNum = updateAciAlpha(0.1, 1, { alphaTarget: 0.1, gamma: 0.05, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(uNum.covered === true && near(uNum.alpha, 0.105, 1e-8), 'covered=1');
  const uStr = updateAciAlpha(0.1, 'yes', { alphaTarget: 0.1, gamma: 0.05, minAlpha: 0.001, maxAlpha: 0.5 });
  assert(uStr.covered === false && near(uStr.alpha, 0.055, 1e-8), 'covered non-boolean');
  const uJunk = updateAciAlpha(NaN, false, { alphaTarget: 'bad', gamma: Infinity, minAlpha: NaN, maxAlpha: 'x' });
  assert(Number.isFinite(uJunk.alpha) && uJunk.alpha >= 0.001 && uJunk.alpha <= 0.5 && uJunk.covered === false && !hasBadNum(JSON.stringify(uJunk)), 'junk ' + JSON.stringify(uJunk));
  const uCross = updateAciAlpha(0.2, false, { alphaTarget: 0.05, gamma: 0.5, minAlpha: 0.01, maxAlpha: 0.5 });
  assert(uCross.alpha === 0.01 && uCross.clamped === true, 'minAlpha > alphaTarget allowed & clamp ' + JSON.stringify(uCross));
});

// 6) 漂移下 ACI
check('ACI 注入漂移（前 200 条正常 + 后 800 条类 0/1 概率交换）：静态分裂共形覆盖崩溃（<0.62）而 ACI 过渡后维持目标附近（尾段窗口 ≥0.87、总体 ≥0.84）、平均集合大小有界（≤2.85<3 类）、α 有界且下降适应、γ=0 退化为静态、确定性可复现、逐步字段有限', () => {
  const model = fitConformalModel(CAL, { alpha: 0.1 });
  assert(model.available, 'model');
  const staticSets = STREAM_DRIFT.map((s) => conformalPredictionSet(s.probs, model, { alpha: 0.1 }));
  const staticEv = evaluateConformalSets(staticSets.map((s) => s.classes), STREAM_DRIFT.map((s) => s.label), { targetCoverage: 0.9, classes: model.classes });
  assert(staticEv.available && staticEv.coverage < 0.62, 'static drift coverage expected to collapse, got ' + staticEv.coverage);
  assert(staticEv.averageSetSize < 1.5, 'static avg size ' + staticEv.averageSetSize);
  const aciOpts = { alpha: 0.1, gamma: 0.003, minAlpha: 0.001, maxAlpha: 0.5 };
  const aci = runAciStream(model, STREAM_DRIFT, aciOpts);
  assert(aci.available && aci.evaluated === 1000 && aci.targetCoverage === 0.9 && near(aci.alphaTarget, 0.1, 1e-9) && near(aci.gamma, 0.003, 1e-9), 'aci meta ' + JSON.stringify({ av: aci.available, ev: aci.evaluated, t: aci.targetCoverage }));
  assert(aci.coverage >= 0.84 && aci.coverage <= 0.93, 'aci overall coverage ' + aci.coverage);
  assert(aci.coverage - staticEv.coverage >= 0.3, 'aci improvement too small ' + (aci.coverage - staticEv.coverage));
  assert(aci.averageSetSize >= 2 && aci.averageSetSize <= 2.85, 'aci avg size ' + aci.averageSetSize);
  assert(aci.fullRate >= 0.3 && aci.fullRate <= 0.8, 'aci fullRate ' + aci.fullRate);
  assert(aci.emptyRate === 0 && aci.emptyCount === 0, 'aci empty rate');
  assert(aci.alphaBounded === true && aci.alphaMinObserved >= 0.001 - 1e-9 && aci.alphaMaxObserved <= 0.5 + 1e-9, 'alpha bounded ' + JSON.stringify({ min: aci.alphaMinObserved, max: aci.alphaMaxObserved }));
  assert(aci.finalAlpha < 0.01 && aci.finalAlpha < aci.initialAlpha && near(aci.initialAlpha, 0.1, 1e-9), 'final alpha adapt ' + JSON.stringify({ f: aci.finalAlpha, i: aci.initialAlpha }));
  assert(Array.isArray(aci.coverageByWindow) && aci.coverageByWindow.length === 5, 'windows len');
  const w = aci.coverageByWindow;
  assert(w[0].coverage >= 0.85, 'clean window coverage ' + w[0].coverage);
  const trailing = w.slice(2);
  assert(trailing.every((x) => x.coverage >= 0.87 && x.coverage <= 0.97), 'trailing window coverage ' + JSON.stringify(trailing));
  assert(trailing.reduce((a, x) => a + x.coverage, 0) / trailing.length >= 0.88, 'trailing mean coverage');
  assert(trailing.every((x) => x.averageSetSize <= 2.9 && x.averageSetSize >= 2.5), 'trailing sizes ' + JSON.stringify(trailing.map((x) => x.averageSetSize)));
  assert(Array.isArray(aci.steps) && aci.steps.length === 1000, 'steps len');
  const step0 = aci.steps[0];
  assert(near(step0.alpha, 0.1, 1e-9) && step0.size >= 1 && step0.size <= 3 && Number.isFinite(step0.nextAlpha) && Number.isFinite(step0.quantile), 'step0 ' + JSON.stringify(step0));
  assert(aci.steps.every((x) => x.alpha >= 0.001 - 1e-9 && x.alpha <= 0.5 + 1e-9 && x.nextAlpha >= 0.001 - 1e-9 && x.nextAlpha <= 0.5 + 1e-9 && x.size >= 0 && x.size <= 3), 'steps bounds');
  assert(aci.steps.some((x) => x.full === true) && aci.steps.some((x) => x.covered === false), 'expected full/error steps');
  assert(!hasBadNum(JSON.stringify(aci)), 'bad num in aci');
  const aciAgain = runAciStream(model, STREAM_DRIFT, aciOpts);
  assert(JSON.stringify(aci) === JSON.stringify(aciAgain), 'aci non-deterministic');
  const aciNoSteps = runAciStream(model, STREAM_DRIFT, { ...aciOpts, includeSteps: false });
  assert(aciNoSteps.available && aciNoSteps.steps.length === 0 && aciNoSteps.coverage === aci.coverage && aciNoSteps.averageSetSize === aci.averageSetSize, 'includeSteps false');
  const aciStatic = runAciStream(model, STREAM_DRIFT, { alpha: 0.1, gamma: 0, minAlpha: 0.001, maxAlpha: 0.5, includeSteps: false });
  assert(aciStatic.available && near(aciStatic.coverage, staticEv.coverage, 0.001) && near(aciStatic.averageSetSize, staticEv.averageSetSize, 0.001), 'gamma=0 should equal static ' + JSON.stringify({ a: aciStatic.coverage, s: staticEv.coverage, sa: aciStatic.averageSetSize, ss: staticEv.averageSetSize }));
});

// 7) CLI
check('CLI conformal_eval：干净流静态覆盖在容差内 + ACI 可用、--out 与 stdout 一致、--classes 类别名、选项回显与生效、漂移流静态崩溃而 ACI 恢复、小样本/全非法概率 exit 0 明确 available:false、36 类非法输入 exit 2、--help 退出 0', () => {
  const fCal = writeJson('cal.json', { samples: CAL });
  const fClean = writeJson('stream-clean.json', TEST_CLEAN);
  const fDrift = writeJson('stream-drift.json', STREAM_DRIFT);
  const names = ['neutral', 'happy', 'sad'];
  const calNamed = genSamples(12345, 300, { names });
  const cleanNamed = genSamples(54321, 1000, { names });
  const fCalNamed = writeJson('cal-named.json', calNamed);
  const fCleanNamed = writeJson('stream-named.json', cleanNamed);
  const fSmall = writeJson('cal-small.json', CAL.slice(0, 5));
  const fBadProbs = writeJson('cal-badprobs.json', Array.from({ length: 10 }, () => ({ probs: [0.8, -0.1, 0.3], label: 0 })));

  const rClean = run([fCal, fClean]);
  assert(rClean.status === 0 && rClean.stdout.length > 100, 'rClean status ' + rClean.status + ' err=' + rClean.stderr);
  const dClean = JSON.parse(rClean.stdout);
  assert(dClean.schema === 'microx-conformal-evaluation' && dClean.available === true && dClean.tool === 'scripts/conformal_eval.mjs' && dClean.noAccuracyClaim === true && dClean.evidenceLevel === 'synthetic_or_reference_only', 'rClean meta');
  assert(dClean.source.calibration.samples === 300 && dClean.source.stream.samples === 1000 && dClean.source.calibration.file === 'cal.json', 'rClean source');
  assert(dClean.model.available === true && dClean.model.classes.join(',') === '0,1,2' && dClean.model.calibrationSamples === 300 && Number.isFinite(dClean.model.quantile) && dClean.model.quantileRank === 271, 'rClean model ' + JSON.stringify({ c: dClean.model.classes, q: dClean.model.quantile, r: dClean.model.quantileRank }));
  assert(dClean.static.available === true && dClean.static.n === 1000 && dClean.static.targetCoverage === 0.9 && dClean.static.coverage >= 0.86 && dClean.static.coverage <= 0.95 && dClean.static.withinTolerance === true, 'rClean static ' + JSON.stringify({ c: dClean.static.coverage, g: dClean.static.gap }));
  assert(dClean.aci.available === true && dClean.aci.evaluated === 1000 && dClean.aci.gamma === 0.005 && dClean.aci.minAlpha === 0.001 && dClean.aci.maxAlpha === 0.5 && dClean.aci.alphaBounded === true && dClean.aci.coverage >= 0.82 && dClean.aci.coverage <= 0.96, 'rClean aci ' + JSON.stringify({ cov: dClean.aci.coverage, f: dClean.aci.finalAlpha, b: dClean.aci.alphaBounded }));
  assert(!hasBadNum(rClean.stdout), 'bad num rClean');
  assert(/保形评估（可用=YES）/.test(rClean.stderr) && /静态分裂共形/.test(rClean.stderr) && /ACI/.test(rClean.stderr) && /不代表真实准确率/.test(rClean.stderr) && /classes=\[0, 1, 2\]/.test(rClean.stderr), 'rClean stderr: ' + rClean.stderr);

  const outPath = path.join(tmp, 'out-clean.json');
  const rOut = run([fCal, fClean, '--out', outPath]);
  assert(rOut.status === 0 && fs.existsSync(outPath), 'rOut');
  assert(fs.readFileSync(outPath, 'utf8').trim() === rOut.stdout.trim(), '--out differs from stdout');
  const dOut = JSON.parse(rOut.stdout);
  assert(dOut.static.coverage === dClean.static.coverage && dOut.aci.coverage === dClean.aci.coverage && dOut.model.quantile === dClean.model.quantile, 'CLI not deterministic across runs');

  const out2 = path.join(tmp, 'out-opts.json');
  const rOpts = run([fCal, fClean, '--alpha', '0.2', '--gamma', '0.003', '--min-alpha', '0.002', '--max-alpha', '0.4', '--min-calibration', '10', '--empty-policy', 'keep-empty', '--out', out2]);
  assert(rOpts.status === 0, 'rOpts status ' + rOpts.status + ' ' + rOpts.stderr);
  const dOpts = JSON.parse(rOpts.stdout);
  assert(dOpts.source.options.alpha === 0.2 && dOpts.source.options.gamma === 0.003 && dOpts.source.options.minAlpha === 0.002 && dOpts.source.options.maxAlpha === 0.4 && dOpts.source.options.minCalibrationSamples === 10 && dOpts.source.options.emptySetPolicy === 'keep-empty', 'rOpts source ' + JSON.stringify(dOpts.source.options));
  assert(dOpts.model.alpha === 0.2 && dOpts.model.targetCoverage === 0.8 && dOpts.static.alpha === 0.2 && dOpts.static.targetCoverage === 0.8, 'rOpts model/static');
  assert(dOpts.aci.alphaTarget === 0.2 && dOpts.aci.targetCoverage === 0.8 && dOpts.aci.gamma === 0.003 && dOpts.aci.minAlpha === 0.002 && dOpts.aci.maxAlpha === 0.4 && dOpts.aci.alphaBounded === true, 'rOpts aci ' + JSON.stringify({ at: dOpts.aci.alphaTarget, tc: dOpts.aci.targetCoverage, g: dOpts.aci.gamma, mn: dOpts.aci.minAlpha, mx: dOpts.aci.maxAlpha }));
  assert(fs.readFileSync(out2, 'utf8').trim() === rOpts.stdout.trim(), 'rOpts out mismatch');
  assert(dOpts.static.averageSetSize <= dClean.static.averageSetSize + 1e-12 && dOpts.static.coverage < dClean.static.coverage, 'alpha=0.2 should tighten vs 0.1');

  const rDrift = run([fCal, fDrift, '--alpha', '0.1', '--gamma', '0.003']);
  assert(rDrift.status === 0, 'rDrift status ' + rDrift.status + ' ' + rDrift.stderr);
  const dDrift = JSON.parse(rDrift.stdout);
  assert(dDrift.available && dDrift.static.available && dDrift.aci.available, 'rDrift available');
  assert(dDrift.static.coverage < 0.62 && dDrift.static.n === 1000, 'rDrift static ' + dDrift.static.coverage);
  assert(dDrift.aci.coverage >= 0.84 && dDrift.aci.coverage - dDrift.static.coverage >= 0.3 && dDrift.aci.averageSetSize <= 2.9 && dDrift.aci.finalAlpha < 0.01 && dDrift.aci.alphaBounded === true, 'rDrift aci ' + JSON.stringify({ c: dDrift.aci.coverage, s: dDrift.static.coverage, sz: dDrift.aci.averageSetSize, f: dDrift.aci.finalAlpha }));
  assert(dDrift.aci.coverageByWindow.length === 5 && dDrift.aci.coverageByWindow.slice(2).every((x) => x.coverage >= 0.87), 'rDrift windows ' + JSON.stringify(dDrift.aci.coverageByWindow));
  assert(!hasBadNum(rDrift.stdout) && /ACI/.test(rDrift.stderr) && /不代表真实准确率/.test(rDrift.stderr), 'rDrift stderr');

  const fCalC = writeJson('cal-classes.json', CAL.map((s) => ({ probs: s.probs, label: names[s.label] })));
  const rClasses = run([fCalNamed, fCleanNamed, '--classes', 'neutral,happy,sad']);
  assert(rClasses.status === 0, 'rClasses status ' + rClasses.status + ' ' + rClasses.stderr);
  const dClasses = JSON.parse(rClasses.stdout);
  assert(dClasses.model.classes.join(',') === 'neutral,happy,sad' && dClasses.source.options.classes.join(',') === 'neutral,happy,sad', 'rClasses classes ' + JSON.stringify(dClasses.model.classes));
  assert(dClasses.static.available && dClasses.static.coverage >= 0.86 && dClasses.static.coverage <= 0.95 && dClasses.aci.available, 'rClasses metrics ' + JSON.stringify({ c: dClasses.static.coverage, a: dClasses.aci.coverage }));
  void fCalC;

  const rSmall = run([fSmall, fClean]);
  assert(rSmall.status === 0, 'rSmall status ' + rSmall.status);
  const dSmall = JSON.parse(rSmall.stdout);
  assert(dSmall.available === false && dSmall.reason === 'insufficient-calibration-samples' && dSmall.model.available === false && dSmall.model.calibrationSamples === 5 && dSmall.static.available === false && dSmall.static.reason === 'conformal-model-unavailable' && dSmall.aci.available === false, 'rSmall ' + JSON.stringify({ a: dSmall.available, r: dSmall.reason, m: dSmall.model }));
  assert(!hasBadNum(rSmall.stdout) && /保形评估不可用/.test(rSmall.stderr) && /insufficient-calibration-samples/.test(rSmall.stderr) && /不代表真实准确率/.test(rSmall.stderr), 'rSmall stderr');
  const rBadProbs = run([fBadProbs, fClean]);
  assert(rBadProbs.status === 0, 'rBadProbs status');
  const dBadProbs = JSON.parse(rBadProbs.stdout);
  assert(dBadProbs.available === false && dBadProbs.reason === 'insufficient-calibration-samples' && dBadProbs.model.skipped.invalidProbabilities === 10 && !hasBadNum(rBadProbs.stdout), 'rBadProbs ' + JSON.stringify(dBadProbs.model.skipped));

  const rHelp = run(['--help']);
  const okHelp = rHelp.status === 0 && ['--out', '--alpha', '--classes', '--gamma', '--min-alpha', '--max-alpha', '--min-calibration', '--empty-policy', '退出码'].every((k) => rHelp.stdout.includes(k));

  const badJson = path.join(tmp, 'bad.json'); fs.writeFileSync(badJson, '{oops', 'utf8');
  const emptyArr = writeJson('empty-arr.json', []);
  const notSamples = writeJson('not-samples.json', { foo: 1 });
  const badSampleShape = writeJson('bad-sample.json', [1, 2]);
  const missingProbs = writeJson('missing-probs.json', [{ label: 0 }]);
  const oneClassProbs = writeJson('one-class.json', [{ probs: [0.5], label: 0 }]);
  const missingLabel = writeJson('missing-label.json', [{ probs: [0.5, 0.5] }]);
  const outDir = path.join(tmp, 'outdir'); fs.mkdirSync(outDir);
  const bad = [];
  const expect2 = (name, args, re) => {
    const r = run(args);
    if (r.status !== 2 || !re.test(r.stderr)) bad.push(`${name}: status=${r.status} stderr=${String(r.stderr).slice(0, 80)}`);
  };
  expect2('无参数', [], /用法/);
  expect2('缺 stream 位置参数', [fCal], /两个位置参数/);
  expect2('多位置参数', [fCal, fClean, fClean], /两个位置参数/);
  expect2('未知参数', [fCal, fClean, '--bogus'], /未知参数/);
  expect2('--alpha 缺值', [fCal, fClean, '--alpha'], /需要参数值/);
  expect2('--alpha 被下一标志截断', [fCal, fClean, '--alpha', '--gamma', '0.1'], /需要参数值/);
  expect2('--alpha 0', [fCal, fClean, '--alpha', '0'], /--alpha/);
  expect2('--alpha 0.6', [fCal, fClean, '--alpha', '0.6'], /--alpha/);
  expect2('--alpha 非数', [fCal, fClean, '--alpha', 'abc'], /--alpha/);
  expect2('--gamma -0.1', [fCal, fClean, '--gamma', '-0.1'], /--gamma/);
  expect2('--gamma 1.5', [fCal, fClean, '--gamma', '1.5'], /--gamma/);
  expect2('--min-alpha 0.0001', [fCal, fClean, '--min-alpha', '0.0001'], /--min-alpha/);
  expect2('--min-alpha 0.6', [fCal, fClean, '--min-alpha', '0.6'], /--min-alpha/);
  expect2('--max-alpha 0.0005', [fCal, fClean, '--max-alpha', '0.0005'], /--max-alpha/);
  expect2('--max-alpha 0.95', [fCal, fClean, '--max-alpha', '0.95'], /--max-alpha/);
  expect2('--max-alpha < --min-alpha', [fCal, fClean, '--min-alpha', '0.2', '--max-alpha', '0.1'], /不能小于/);
  expect2('--min-calibration 2', [fCal, fClean, '--min-calibration', '2'], /--min-calibration/);
  expect2('--min-calibration 1.5', [fCal, fClean, '--min-calibration', '1.5'], /--min-calibration/);
  expect2('--classes 不足 2 类', [fCal, fClean, '--classes', 'onlyone'], /--classes/);
  expect2('--classes 重复类', [fCal, fClean, '--classes', 'a,a'], /--classes/);
  expect2('--empty-policy 非法', [fCal, fClean, '--empty-policy', 'random'], /--empty-policy/);
  expect2('--out 缺值', [fCal, fClean, '--out'], /需要参数值/);
  expect2('校准文件不存在', [path.join(tmp, 'nope.json'), fClean], /无法读取校准样本/);
  expect2('流文件不存在', [fCal, path.join(tmp, 'nope.json')], /无法读取流样本/);
  expect2('校准非法 JSON', [badJson, fClean], /不是有效 JSON/);
  expect2('流非法 JSON', [fCal, badJson], /不是有效 JSON/);
  expect2('校准非样本顶层', [notSamples, fClean], /需要样本数组/);
  expect2('流非样本顶层', [fCal, notSamples], /需要样本数组/);
  expect2('空校准数组', [emptyArr, fClean], /样本为空/);
  expect2('空流数组', [fCal, emptyArr], /样本为空/);
  expect2('校准样本非对象', [badSampleShape, fClean], /必须为对象/);
  expect2('流样本非对象', [fCal, badSampleShape], /必须为对象/);
  expect2('样本缺 probs', [missingProbs, fClean], /缺少 probs/);
  expect2('单类 probs', [oneClassProbs, fClean], /至少 2 类/);
  expect2('样本缺 label', [missingLabel, fClean], /缺少 label/);
  expect2('--out 指向目录', [fCal, fClean, '--out', outDir], /无法写入/);
  assert(bad.length === 0, 'invalid-input cases: ' + bad.join(' || '));
  assert(okHelp, '--help failed');
  return '';
});

// 8) 接线静态契约
check('接线静态契约：index.js 导出 conformal 7 符号、sw.js 预缓存 conformal.js、conformal_eval.mjs 导入并使用模块函数与选项、package.json 含 conformal:eval、ci.yml 含 conformal_tools.mjs', () => {
  const idx = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'index.js'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const script = fs.readFileSync(SCRIPT, 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const symbols = ['CONFORMAL_DEFAULTS', 'conformalQuantile', 'fitConformalModel', 'conformalPredictionSet', 'evaluateConformalSets', 'updateAciAlpha', 'runAciStream'];
  const ok = idx.includes("from './conformal.js'") && symbols.every((k) => idx.includes(k))
    && sw.includes("./assets/js/conformal.js")
    && script.includes("from '../assets/js/conformal.js'") && ['fitConformalModel', 'conformalPredictionSet', 'evaluateConformalSets', 'runAciStream'].every((k) => script.includes(k))
    && ['--gamma', '--min-alpha', '--max-alpha', '--min-calibration', '--empty-policy', '--classes'].every((f) => script.includes(f))
    && pkg.scripts && pkg.scripts['conformal:eval'] === 'node scripts/conformal_eval.mjs'
    && /\n\s*- name: Conformal prediction & online coverage tools[^\n]*\n\s*run: node tests\/conformal_tools\.mjs/.test(ci);
  if (!ok) throw new Error(JSON.stringify({ idx: idx.includes('conformal.js'), sw: sw.includes('conformal.js'), script: script.includes('conformal.js'), pkg: pkg.scripts?.['conformal:eval'], ci: ci.includes('tests/conformal_tools.mjs') }));
});

console.log('\n===== 保形预测集与在线覆盖（ACI）回归（候选批次 89） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(pass === checks.length ? 0 : 1);
