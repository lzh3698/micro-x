/**
 * tests/active_probe_tools.mjs — 主动探测引擎回归（候选批次 90 / 第九十一批，纯 Node，合成/工具链验证）
 *
 * 覆盖：
 *  1) ACTIVE_PROBE_DEFAULTS 冻结默认值；ACTIVE_PROBE_TASKS 8 项任务电池与四类范式；
 *     normalizePosterior/posteriorEntropy 均匀先验、归一化、零/非法分量计数与警告、退化 available:false+reason、不可变；
 *  2) expectedInformationGain：均匀先验手算对照、零似然 floor 平滑告警、无信息任务 EIG≈0、确定性任务 EIG=log2(5)、
 *     未知任务/非法似然 reasons；updateProbePosterior 贝叶斯更新手算、多步更新、结果索引/字符串、非法结果不改后验；
 *  3) quantizeProbeResponse 阈值/权重/别名/非法字段忽略/退化；rankProbeTasks/selectNextProbeTask 排序、并列稳定、
 *     已用排除/excludeUsed/对象任务/空任务/无效任务计数；
 *  4) buildRandomizedProbePlan 确定性随机化区组/固定顺序/截断/平衡/非法与重复任务；taskEventsToTimeline 排序/计数/
 *     截断/非法事件分类/不可变；
 *  5) simulateActiveProbe：默认合成被试上 EIG 优于随机/固定（准确率与最终熵）、确定性、JSON 往返、自定义策略/tasks、
 *     退化（非法先验/任务不足/无有效策略）；
 *  6) buildActiveProbeAnalysis：按日志离线重放一致（replayOk）、最终后验/MAP/熵/平均 EIG/信息增益、任务时间轴、
 *     与数组输入/对象包装一致、篡改检测 mismatches、跳过/无效步计数、退化原因、不可变与确定性；
 *  7) CLI scripts/active_probe_eval.mjs：plan/simulate/analyze 正向与 --out 一致、确定性、参数/文件/JSON/结构非法 exit 2、
 *     退化为 exit 0 + available:false/reason + stderr、--help exit 0；
 *  8) 接线静态契约：index.js 重导出全部 13 符号、sw.js 预缓存、package/run-all/ci.yml/ci_coverage/docs/API.md、
 *     main.js/report.js 接线存在。
 * 说明：全部为任务电池/似然表/合成被试模拟与工具链复算验证；不代表真实读心、真实准确率、真实被试效应、现场性能
 *       或诊断/测谎结论；真实数据验证仍待 ACC-02。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVE_PROBE_DEFAULTS, ACTIVE_PROBE_TASKS, normalizePosterior, posteriorEntropy,
  expectedInformationGain, rankProbeTasks, selectNextProbeTask, updateProbePosterior,
  quantizeProbeResponse, buildRandomizedProbePlan, taskEventsToTimeline,
  simulateActiveProbe, buildActiveProbeAnalysis,
} from '../assets/js/active-probe.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'active_probe_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-active-probe-'));
const writeFile = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text, 'utf8'); return p; };
const writeJson = (name, obj) => writeFile(name, JSON.stringify(obj));
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const near = (a, b, eps = 1e-5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const entropy = (arr) => -arr.reduce((s, p) => s + (p > 0 ? p * Math.log2(p) : 0), 0);
const manualEig = (p, matrix) => {
  const H = entropy(p);
  const outN = matrix[0].length;
  let expH = 0;
  const po = [];
  for (let j = 0; j < outN; j++) {
    const pj = p.reduce((s, pi, i) => s + pi * matrix[i][j], 0);
    po.push(pj);
    if (pj > 0) {
      const post = p.map((pi, i) => (pi * matrix[i][j]) / pj);
      expH += pj * entropy(post);
    }
  }
  return { eig: H - expH, po, expH, H };
};
const posterity = (obj, states) => states.map((s) => obj[s]);
const nearArr = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const uniformObj = () => normalizePosterior(null).posterior;

try {
  // 1) 默认值 / 任务电池 / 后验归一化与熵
  try {
    const D = ACTIVE_PROBE_DEFAULTS;
    const taskIds = ACTIVE_PROBE_TASKS.map((t) => t.id);
    const paradigms = new Set(ACTIVE_PROBE_TASKS.map((t) => t.paradigm));
    const okDef = Object.isFrozen(D) && Object.isFrozen(D.states) && Object.isFrozen(D.outcomes)
      && Object.isFrozen(D.responseThresholds) && Object.isFrozen(D.responseWeights) && Object.isFrozen(D.simStrategies)
      && D.states.join(',') === 'calm,stress,joy,load,suppressed' && D.outcomes.join(',') === 'low,mid,high'
      && D.maxSteps === 8 && D.adaptiveSteps === 6 && D.blocks === 1 && D.seed === 42 && D.likelihoodFloor === 0.02
      && D.eigTolerance === 1e-9 && D.responseThresholds.low === 0.34 && D.responseThresholds.high === 0.67
      && D.responseWeights.stress === 0.35 && D.responseWeights.load === 0.3 && D.responseWeights.arousal === 0.2 && D.responseWeights.maxLeak === 0.15
      && D.simSteps === 4 && D.simSubjects === 300 && D.simSeed === 20261224 && D.simStrategies.join(',') === 'eig,random,fixed'
      && D.timelineMaxEvents === 2000;
    const tasksFrozen = Object.isFrozen(ACTIVE_PROBE_TASKS) && ACTIVE_PROBE_TASKS.every((t) => Object.isFrozen(t)
      && Object.isFrozen(t.likelihoods) && D.states.every((s) => Object.isFrozen(t.likelihoods[s]) && t.likelihoods[s].length === 3
        && near(t.likelihoods[s].reduce((a, b) => a + b, 0), 1, 1e-9)));
    const okTasks = ACTIVE_PROBE_TASKS.length === 8 && taskIds.join(',') === 'baseline,stress,joy,suppress,nback,dual-task,qa-open,trust-game'
      && ['emotion-elicitation', 'cognitive-load', 'question-answering', 'game-cooperation'].every((p) => paradigms.has(p))
      && ACTIVE_PROBE_TASKS.filter((t) => t.paradigm === 'emotion-elicitation').length === 3
      && ACTIVE_PROBE_TASKS.filter((t) => t.paradigm === 'cognitive-load').length === 2
      && ACTIVE_PROBE_TASKS.find((t) => t.id === 'nback').targetState === 'load'
      && ACTIVE_PROBE_TASKS.find((t) => t.id === 'trust-game').paradigm === 'game-cooperation'
      && ACTIVE_PROBE_TASKS.find((t) => t.id === 'qa-open').paradigm === 'question-answering'
      && ACTIVE_PROBE_TASKS.every((t) => typeof t.label === 'string' && typeof t.labelEn === 'string' && Number.isFinite(t.durationSec) && t.durationSec >= 10);

    const u = normalizePosterior(null);
    const maxH = Math.log2(5);
    const okUniform = u.available === true && u.reason === null && u.uniformPrior === true && u.uniformPrior !== false
      && u.states.join(',') === 'calm,stress,joy,load,suppressed' && near(u.entropy, maxH, 1e-9) && near(u.maxEntropy, maxH, 1e-9)
      && near(u.posterior.calm, 0.2, 1e-9) && u.normalized === true && u.warnings.length === 0;

    const raw = { calm: 2, stress: 2, joy: 1, load: 0, suppressed: 0 };
    const rawSnap = JSON.stringify(raw);
    const n1 = normalizePosterior(raw);
    const hManual = entropy([0.4, 0.4, 0.2, 0, 0]);
    const okNorm = n1.available === true && n1.uniformPrior === false
      && near(n1.posterior.calm, 0.4, 1e-12) && near(n1.posterior.stress, 0.4, 1e-12) && near(n1.posterior.joy, 0.2, 1e-12)
      && n1.posterior.load === 0 && n1.posterior.suppressed === 0
      && near(n1.entropy, hManual, 1e-9) && n1.normalized === true && n1.warnings.length === 1 && n1.warnings[0].code === 'zero-posterior-entries'
      && n1.warnings[0].count === 2 && JSON.stringify(raw) === rawSnap;
    const arr = [1, 1, 1, 1, 1];
    const arrSnap = JSON.stringify(arr);
    const n2 = normalizePosterior(arr);
    const okArr = n2.available === true && n2.uniformPrior === false && n2.normalized === false && n2.warnings.length === 0
      && near(n2.entropy, maxH, 1e-9) && JSON.stringify(arr) === arrSnap;
    const mixed = normalizePosterior([1, NaN, -2, '3', 0]);
    const okMixed = mixed.available === true && near(mixed.posterior.calm, 0.25, 1e-12) && mixed.posterior.stress === 0
      && mixed.posterior.joy === 0 && near(mixed.posterior.load, 0.75, 1e-12) && mixed.posterior.suppressed === 0
      && mixed.normalized === true && mixed.warnings.some((w) => w.code === 'invalid-posterior-entries' && w.count === 2)
      && !hasBadNum(JSON.stringify(mixed));
    const bad1 = normalizePosterior({});
    const bad2 = normalizePosterior([]);
    const bad3 = normalizePosterior([NaN, Infinity, -1, 'x', 0]);
    const bad4 = normalizePosterior({ calm: 0, stress: 0, joy: 0, load: 0, suppressed: 0 });
    const okBad = [bad1, bad2, bad3, bad4].every((r) => r.available === false && r.reason === 'invalid-posterior' && r.posterior === null && r.entropy === null)
      && bad1.warnings.length === 0 && bad4.warnings.length === 0;
    const pe = posteriorEntropy(raw);
    const peU = posteriorEntropy(null);
    const peBad = posteriorEntropy({});
    const okPe = pe.available === true && near(pe.entropy, hManual, 1e-9)
      && near(pe.normalizedEntropy, hManual / maxH, 1e-9) && near(pe.maxEntropy, maxH, 1e-9) && pe.uniformPrior === false
      && peU.available === true && peU.uniformPrior === true && near(peU.normalizedEntropy, 1, 1e-9)
      && peBad.available === false && peBad.reason === 'invalid-posterior' && peBad.entropy === null && peBad.normalizedEntropy === null;
    const rt = JSON.parse(JSON.stringify(n1));
    const okRound = JSON.stringify(rt) === JSON.stringify(n1);
    if (!(okDef && tasksFrozen && okTasks && okUniform && okNorm && okArr && okMixed && okBad && okPe && okRound)) {
      throw new Error(JSON.stringify({ okDef, tasksFrozen, okTasks, okUniform, okNorm, okArr, okMixed, okBad, okPe, okRound, n1, mixed, bad1 }));
    }
    check('默认值与任务电池：ACTIVE_PROBE_DEFAULTS/ACTIVE_PROBE_TASKS 冻结、8 项任务含情绪诱发/认知负荷/问答/博弈四类范式；normalizePosterior/posteriorEntropy 均匀先验/归一化/非法分量计数/退化 reason/不可变/JSON 往返', true);
  } catch (err) {
    check('默认值与任务电池：默认值/后验归一化与熵', false, String(err.message || err));
  }

  // 2) EIG 手算 / 后验更新
  try {
    const states = ACTIVE_PROBE_DEFAULTS.states;
    const stress = ACTIVE_PROBE_TASKS.find((t) => t.id === 'stress');
    const matrix = states.map((s) => [...stress.likelihoods[s]]);
    const pUniform = [0.2, 0.2, 0.2, 0.2, 0.2];
    const me = manualEig(pUniform, matrix);
    const eig = expectedInformationGain(null, 'stress');
    const okEig = eig.available === true && eig.reason === null && eig.taskId === 'stress'
      && near(eig.eig, me.eig, 1e-9) && near(eig.entropyBefore, me.H, 1e-9) && near(eig.expectedPosteriorEntropy, me.expH, 1e-9)
      && near(eig.outcomeProbabilities.low, me.po[0], 1e-9) && near(eig.outcomeProbabilities.mid, me.po[1], 1e-9) && near(eig.outcomeProbabilities.high, me.po[2], 1e-9)
      && eig.evidenceLevel === 'synthetic_only' && eig.noAccuracyClaim === true && eig.warnings.length === 0
      && eig.outcomes.join(',') === 'low,mid,high' && eig.states.join(',') === states.join(',')
      && eig.task.label === '压力回忆' && eig.task.labelEn === 'Stress Recall' && eig.task.paradigm === 'emotion-elicitation';

    // 零似然 floor 平滑
    const zeroTask = {
      id: 'zero-task', label: '零似然', outcomes: ['a', 'b'],
      likelihoods: { calm: [1, 0], stress: [1, 0], joy: [0, 1], load: [0, 1], suppressed: [0.5, 0.5] },
    };
    const ez = expectedInformationGain(null, zeroTask);
    const floorWarn = ez.available && ez.warnings.some((w) => w.code === 'likelihood-floor-applied');
    const ez0 = expectedInformationGain(null, zeroTask, { likelihoodFloor: 0 });
    const okZeroFloor = ez.available === true && floorWarn && ez.outcomes.join(',') === 'a,b'
      && ez0.available === true && ez0.warnings.length === 0 && ez0.eig > 0;

    // 无信息与确定性任务
    const flatTask = {
      id: 'flat', outcomes: ['a', 'b'],
      likelihoods: Object.fromEntries(states.map((s) => [s, [0.5, 0.5]])),
    };
    const ef = expectedInformationGain(null, flatTask);
    const diagOut = ['o0', 'o1', 'o2', 'o3', 'o4'];
    const diagTask = {
      id: 'diag', outcomes: diagOut,
      likelihoods: Object.fromEntries(states.map((s, i) => [s, diagOut.map((_, j) => (i === j ? 1 : 0))])),
    };
    const ed = expectedInformationGain(null, diagTask, { likelihoodFloor: 0 });
    const okFlatDiag = ef.available === true && Math.abs(ef.eig) < 1e-9 && near(ef.outcomeProbabilities.a, 0.5, 1e-9) && ef.warnings.length === 0
      && ed.available === true && near(ed.eig, Math.log2(5), 1e-9) && near(ed.expectedPosteriorEntropy, 0, 1e-9)
      && diagOut.every((o) => near(ed.outcomeProbabilities[o], 0.2, 1e-9));

    const eUnknown = expectedInformationGain(null, 'no-such-task');
    const eBadLik = expectedInformationGain(null, { id: 'bad', outcomes: ['a', 'b'], likelihoods: { calm: [0.5], stress: [0.5, 0.5], joy: [0.5, 0.5], load: [0.5, 0.5], suppressed: [0.5, 0.5] } });
    const eNeg = expectedInformationGain(null, { id: 'neg', outcomes: ['a', 'b'], likelihoods: Object.fromEntries(states.map((s) => [s, [-1, 2]])) });
    const eBadPrior = expectedInformationGain({}, 'stress');
    const okEigBad = eUnknown.available === false && eUnknown.reason === 'unknown-task' && eUnknown.eig === null && eUnknown.noAccuracyClaim === true
      && eBadLik.available === false && eBadLik.reason === 'invalid-likelihoods' && eNeg.available === false && eNeg.reason === 'invalid-likelihoods'
      && eBadPrior.available === false && eBadPrior.reason === 'invalid-posterior' && eBadPrior.eig === null;

    // 后验更新：均匀先验 + stress/high
    const priorSnap = JSON.stringify(uniformObj());
    const up = updateProbePosterior(null, 'stress', 'high');
    const expectedPost = [0.05, 0.425, 0.075, 0.25, 0.2];
    const postH = entropy(expectedPost);
    const okUp = up.available === true && up.reason === null && up.taskId === 'stress' && up.outcome === 'high' && up.outcomeIndex === 2
      && nearArr(posterity(up.posterior, states), expectedPost, 1e-9)
      && near(up.entropyBefore, Math.log2(5), 1e-9) && near(up.entropyAfter, postH, 1e-9)
      && near(up.infoGain, Math.log2(5) - postH, 1e-9) && near(up.predictedProbability, 0.4, 1e-9)
      && up.warnings.length === 0 && up.evidenceLevel === 'synthetic_only' && up.noAccuracyClaim === true
      && JSON.stringify(uniformObj()) === priorSnap;

    // 第二步更新：在上一步后验上用 joy/low
    const joy = ACTIVE_PROBE_TASKS.find((t) => t.id === 'joy');
    const unnorm = states.map((s, i) => expectedPost[i] * joy.likelihoods[s][0]);
    const sumU = unnorm.reduce((a, b) => a + b, 0);
    const expectedPost2 = unnorm.map((v) => v / sumU);
    const up2 = updateProbePosterior(up.posterior, 'joy', 'low');
    const okUp2 = up2.available === true && nearArr(posterity(up2.posterior, states), expectedPost2, 1e-9)
      && near(up2.predictedProbability, sumU, 1e-9) && near(up2.infoGain, entropy(expectedPost) - entropy(expectedPost2), 1e-9)
      && near(up2.entropyBefore, entropy(expectedPost), 1e-9) && near(up2.entropyAfter, entropy(expectedPost2), 1e-9);

    // 结果按索引 / 字符串数字等价
    const upIdx = updateProbePosterior(null, 'stress', 2);
    const upStr = updateProbePosterior(null, 'stress', '2');
    const upMid = updateProbePosterior(null, 'stress', 1);
    const upMidStr = updateProbePosterior(null, 'stress', 'mid');
    const okOutcomeForms = upIdx.available && nearArr(posterity(upIdx.posterior, states), expectedPost, 1e-9)
      && upStr.available && nearArr(posterity(upStr.posterior, states), expectedPost, 1e-9)
      && upMid.available && upMidStr.available && nearArr(posterity(upMid.posterior, states), posterity(upMidStr.posterior, states), 1e-9)
      && upMid.outcome === 'mid' && upMid.outcomeIndex === 1;

    const uBadOut = updateProbePosterior(null, 'stress', 'bogus');
    const uBadOut2 = updateProbePosterior(null, 'stress', 3);
    const uBadTask = updateProbePosterior(null, 'no-such', 'low');
    const uBadPrior = updateProbePosterior({}, 'stress', 'low');
    const zeroTask2 = {
      id: 'zero2', outcomes: ['a', 'b'],
      likelihoods: { calm: [1, 0], stress: [0, 1], joy: [0, 1], load: [0, 1], suppressed: [0, 1] },
    };
    const priorOnlyCalm = { calm: 1, stress: 0, joy: 0, load: 0, suppressed: 0 };
    const uZero = updateProbePosterior(priorOnlyCalm, zeroTask2, 'b', { likelihoodFloor: 0 });
    const okUpBad = uBadOut.available === false && uBadOut.reason === 'invalid-outcome' && uBadOut.infoGain === 0
      && near(uBadOut.entropyAfter, uBadOut.entropyBefore, 1e-9) && uBadOut.posterior.calm === 0.2
      && uBadOut2.available === false && uBadOut2.reason === 'invalid-outcome'
      && uBadTask.available === false && uBadTask.reason === 'unknown-task'
      && uBadPrior.available === false && uBadPrior.reason === 'invalid-posterior'
      && uZero.available === false && uZero.reason === 'zero-evidence' && uZero.predictedProbability === 0
      && nearArr(posterity(uZero.posterior, states), [1, 0, 0, 0, 0], 1e-9);
    const rtUp = JSON.parse(JSON.stringify(up2));
    const okUpRound = JSON.stringify(rtUp) === JSON.stringify(up2);
    if (!(okEig && okZeroFloor && okFlatDiag && okEigBad && okUp && okUp2 && okOutcomeForms && okUpBad && okUpRound)) {
      throw new Error(JSON.stringify({ okEig, okZeroFloor, okFlatDiag, okEigBad, okUp, okUp2, okOutcomeForms, okUpBad, okUpRound, eig, me, up, ez, ed }));
    }
    check('EIG 与后验更新：均匀先验 EIG/结果概率/期望后验熵与手算一致；零似然 floor 平滑告警、无信息 EIG≈0、确定性 EIG=log2(5)；updateProbePosterior 贝叶斯更新/索引与字符串结果/非法结果不改后验/零证据 reason/JSON 往返', true);
  } catch (err) {
    check('EIG 与后验更新：手算对照/非法输入', false, String(err.message || err));
  }

  // 3) 响应量化 / EIG 排序与自适应选题
  try {
    const qi = { stress: 50, load: 50, arousal: 50, maxLeak: 50 };
    const qLow = quantizeProbeResponse({ stress: 0, load: 0, arousal: 0, maxLeak: 0 });
    const qMid = quantizeProbeResponse(qi);
    const qHigh = quantizeProbeResponse({ stress: 100, load: 100, arousal: 100, maxLeak: 100 });
    const qMidEdge = quantizeProbeResponse({ stress: 34, load: 34, arousal: 34, maxLeak: 34 });
    const qHighEdge = quantizeProbeResponse({ stress: 67, load: 67, arousal: 67, maxLeak: 67 });
    const okQ = qLow.available && qLow.outcome === 'low' && qLow.outcomeIndex === 0 && qLow.score === 0
      && qMid.available && qMid.outcome === 'mid' && qMid.outcomeIndex === 1 && near(qMid.score, 0.5, 1e-9)
      && near(qMid.components.stress, 0.5, 1e-9) && near(qMid.weights.stress, 0.35, 1e-9)
      && qHigh.available && qHigh.outcome === 'high' && qHigh.outcomeIndex === 2 && near(qHigh.score, 1, 1e-9)
      && qMidEdge.available && qMidEdge.outcome === 'mid' && qMidEdge.outcomeIndex === 1
      && qHighEdge.available && qHighEdge.outcome === 'high' && qHighEdge.outcomeIndex === 2;
    // 非法字段忽略、别名 leak、自定义阈值/outcomes、退化
    const qIgnore = quantizeProbeResponse({ stress: NaN, load: Infinity, arousal: undefined, leak: 50 });
    const qCustomTh = quantizeProbeResponse({ stress: 30, load: 30, arousal: 30, maxLeak: 30 }, { thresholds: { low: 0.2, high: 0.8 } });
    const qCustomOut = quantizeProbeResponse({ stress: 50, load: 50, arousal: 50, maxLeak: 50 }, { outcomes: ['a', 'b', 'c'] });
    const qCustomShort = quantizeProbeResponse({ stress: 100, load: 100, arousal: 100, maxLeak: 100 }, { outcomes: ['x', 'y'] });
    const qNone = quantizeProbeResponse({});
    const qNull = quantizeProbeResponse(null);
    const okQMore = qIgnore.available === true && qIgnore.outcome === 'mid' && near(qIgnore.score, 0.5, 1e-9)
      && qCustomTh.available === true && qCustomTh.outcome === 'mid' && qCustomTh.thresholds.low === 0.2 && qCustomTh.thresholds.high === 0.8
      && qCustomOut.available === true && qCustomOut.outcome === 'b' && qCustomOut.outcomeIndex === 1
      && qCustomShort.available === true && qCustomShort.outcome === 'y' && qCustomShort.outcomeIndex === 1
      && qNone.available === false && qNone.reason === 'no-response-metrics' && qNone.score === null
      && qNull.available === false && qNull.reason === 'no-response-metrics' && !hasBadNum(JSON.stringify([qIgnore, qNone, qNull]));

    const ranked = rankProbeTasks(null);
    const sortedOk = ranked.available === true && ranked.ranked.length === 8 && ranked.candidateCount === 8 && ranked.evaluatedCount === 8
      && ranked.ranked.every((r, i, a) => i === 0 || a[i - 1].eig >= r.eig)
      && ranked.ranked.every((r) => Number.isFinite(r.eig) && r.eig >= 0 && Number.isFinite(r.entropyBefore) && r.expectedPosteriorEntropy >= 0)
      && near(ranked.entropyBefore, Math.log2(5), 1e-9) && ranked.tieBreak === 'battery-order'
      && ranked.evidenceLevel === 'synthetic_only' && ranked.noAccuracyClaim === true && ranked.ties === 0
      && near(ranked.ranked[0].eig, expectedInformationGain(null, ranked.ranked[0].taskId).eig, 1e-9)
      && ranked.ranked[0].taskId === 'stress' && ranked.ranked[7].taskId === 'qa-open';
    const noStress = rankProbeTasks(null, { usedTaskIds: ['stress'] });
    const includeUsed = rankProbeTasks(null, { usedTaskIds: ['stress'], excludeUsed: false });
    const exTask = rankProbeTasks(null, { excludeTaskIds: ['stress', 'nback'] });
    const okRankFilters = noStress.available && noStress.ranked.length === 7 && !noStress.ranked.some((r) => r.taskId === 'stress') && noStress.candidateCount === 7
      && includeUsed.available && includeUsed.ranked.length === 8 && includeUsed.ranked.some((r) => r.taskId === 'stress')
      && exTask.available && exTask.ranked.length === 6 && !exTask.ranked.some((r) => r.taskId === 'stress' || r.taskId === 'nback');

    // 并列稳定 + 自定义任务对象 + 无效任务跳过
    const flatA = { id: 'flatA', label: 'A', outcomes: ['a', 'b'], likelihoods: Object.fromEntries(ACTIVE_PROBE_DEFAULTS.states.map((s) => [s, [0.5, 0.5]])) };
    const flatB = { id: 'flatB', label: 'B', outcomes: ['a', 'b'], likelihoods: Object.fromEntries(ACTIVE_PROBE_DEFAULTS.states.map((s) => [s, [0.5, 0.5]])) };
    const flatRank = rankProbeTasks(null, { tasks: [flatB, flatA] });
    const flatRank2 = rankProbeTasks(null, { tasks: [flatB, flatA], excludeTaskIds: ['flatB'] });
    const badRank = rankProbeTasks(null, { tasks: [null, { noid: 1 }, 'ghost', 'stress'] });
    const okTie = flatRank.available && flatRank.ranked.length === 2 && flatRank.ties === 1
      && flatRank.ranked[0].taskId === 'flatB' && flatRank.ranked[1].taskId === 'flatA'
      && near(flatRank.ranked[0].eig, 0, 1e-9) && flatRank.ranked.every((r) => Math.abs(r.eig) < 1e-9)
      && flatRank2.available && flatRank2.ranked.length === 1 && flatRank2.ranked[0].taskId === 'flatA'
      && badRank.available === true && badRank.ranked.length === 1 && badRank.ranked[0].taskId === 'stress'
      && badRank.skipped.length === 2 && badRank.warnings.some((w) => w.code === 'invalid-tasks-skipped' && w.count === 2)
      && badRank.warnings.some((w) => w.code === 'unrankable-tasks' && w.count === 1);

    const sel = selectNextProbeTask(null);
    const selUsed = selectNextProbeTask(null, { usedTaskIds: ['stress'] });
    const selAll = selectNextProbeTask(null, { usedTaskIds: ACTIVE_PROBE_TASKS.map((t) => t.id) });
    const selAllAllowed = selectNextProbeTask(null, { usedTaskIds: ACTIVE_PROBE_TASKS.map((t) => t.id), excludeUsed: false });
    const selFlat = selectNextProbeTask(null, { tasks: [flatA, flatB] });
    const selFlatUsed = selectNextProbeTask(null, { tasks: [flatA, flatB], usedTaskIds: ['flatA'] });
    const selNoTasks = selectNextProbeTask(null, { tasks: [] });
    const selBadPrior = selectNextProbeTask({}, { tasks: ['stress'] });
    const okSel = sel.available === true && sel.taskId === 'stress' && near(sel.eig, ranked.ranked[0].eig, 1e-9)
      && near(sel.entropyBefore, Math.log2(5), 1e-9) && sel.ranked.length === 8 && sel.candidateCount === 8 && sel.usedTaskIds.length === 0 && sel.excludeUsed === true
      && selUsed.available && selUsed.taskId !== 'stress' && selUsed.taskId === noStress.ranked[0].taskId && selUsed.usedTaskIds.join(',') === 'stress'
      && selAll.available === false && selAll.reason === 'no-remaining-tasks' && selAll.taskId === null
      && selAllAllowed.available === true && selAllAllowed.taskId === 'stress'
      && selFlat.available && selFlat.taskId === 'flatA' && near(selFlat.eig, 0, 1e-9)
      && selFlatUsed.available && selFlatUsed.taskId === 'flatB'
      && selNoTasks.available === false && selNoTasks.reason === 'no-tasks'
      && selBadPrior.available === false && selBadPrior.reason === 'invalid-posterior';
    if (!(okQ && okQMore && sortedOk && okRankFilters && okTie && okSel)) {
      throw new Error(JSON.stringify({ okQ, okQMore, sortedOk, okRankFilters, okTie, okSel, ranked: ranked.ranked?.map((r) => [r.taskId, r.eig]), sel: { a: sel.available, t: sel.taskId, r: sel.reason }, selUsed: { a: selUsed.available, t: selUsed.taskId, r: selUsed.reason }, flatRank: flatRank.ranked?.map((r) => [r.taskId, r.eig]), badRank: { av: badRank.available, n: badRank.ranked?.length, sk: badRank.skipped, w: badRank.warnings.map((w) => w.code) } }));
    }
    check('响应量化与 EIG 选题：quantizeProbeResponse 阈值边界/权重/非法字段忽略/别名/自定义阈值与 outcomes/退化；rankProbeTasks 降序/并列稳定/排除已用/excludeUsed/对象任务/无效任务计数；selectNextProbeTask 最高 EIG、已用耗尽 no-remaining-tasks、空任务 no-tasks、非法先验 invalid-posterior', true);
  } catch (err) {
    check('响应量化与 EIG 选题：排序/选择/退化', false, String(err.message || err));
  }

  // 4) 随机化区组计划 / 任务时间轴
  try {
    const plan = buildRandomizedProbePlan();
    const planSnap = JSON.stringify(plan);
    const planAgain = buildRandomizedProbePlan();
    const ids = ACTIVE_PROBE_TASKS.map((t) => t.id);
    const okPlan = plan.schema === 'microx-active-probe-plan' && plan.version === 1 && plan.available === true && plan.reason === null
      && plan.design === 'randomized-block' && plan.seed === 42 && plan.blocks === 1 && plan.blockSize === 8
      && plan.taskIds.join(',') === ids.join(',') && plan.totalSteps === 8 && plan.plannedSteps === 8 && plan.truncated === false
      && plan.balanced === true && plan.items.length === 8 && plan.items.every((it) => it.block === 0)
      && ids.every((id) => plan.counts[id] === 1 && plan.items.filter((it) => it.taskId === id).length === 1)
      && plan.items.every((it, i) => it.step === i && typeof it.label === 'string' && typeof it.labelEn === 'string')
      && plan.warnings.length === 0 && plan.evidenceLevel === 'synthetic_only' && plan.noAccuracyClaim === true
      && JSON.stringify(planAgain) === planSnap && JSON.stringify(JSON.parse(JSON.stringify(plan))) === planSnap;
    const seeds = [1, 2, 3, 4, 5].map((s) => buildRandomizedProbePlan({ seed: s }).items.map((it) => it.taskId).join(','));
    const okSeed = new Set(seeds).size >= 4 && seeds.every((s) => s !== ids.join(','));
    const blocks2 = buildRandomizedProbePlan({ blocks: 2, seed: 9 });
    const okBlocks = blocks2.available && blocks2.blocks === 2 && blocks2.totalSteps === 16 && blocks2.items.length === 16
      && ids.every((id) => blocks2.counts[id] === 2) && blocks2.balanced === true
      && blocks2.items.every((it, i) => it.block === Math.floor(i / 8))
      && [0, 1].every((b) => blocks2.items.filter((it) => it.block === b).map((it) => it.taskId).sort().join(',') === [...ids].sort().join(','));
    const fixed = buildRandomizedProbePlan({ design: 'fixed', tasks: ['stress', 'joy', 'baseline'], blocks: 2, seed: 7 });
    const okFixed = fixed.available && fixed.design === 'fixed' && fixed.items.map((it) => it.taskId).join(',') === 'stress,joy,baseline,stress,joy,baseline'
      && fixed.balanced === true && fixed.taskIds.join(',') === 'stress,joy,baseline';
    const trunc = buildRandomizedProbePlan({ maxSteps: 3, seed: 42 });
    const okTrunc = trunc.available && trunc.totalSteps === 8 && trunc.plannedSteps === 3 && trunc.items.length === 3 && trunc.truncated === true
      && trunc.balanced === true && trunc.warnings.some((w) => w.code === 'plan-truncated' && w.count === 5)
      && trunc.items.every((it) => it.taskId === plan.items[it.step]?.taskId);
    const dup = buildRandomizedProbePlan({ tasks: ['stress', 'stress', null, { id: 'joy', label: 'Joy!' }, 'stress'] });
    const okDup = dup.available === true && dup.taskIds.join(',') === 'stress,joy' && dup.items.length === 2
      && dup.skipped.some((s) => s.reason === 'duplicate-task') && dup.skipped.some((s) => s.reason === 'invalid-task')
      && dup.warnings.some((w) => w.code === 'invalid-tasks-skipped');
    const single = buildRandomizedProbePlan({ tasks: 'stress' });
    const emptyPlan = buildRandomizedProbePlan({ tasks: [] });
    const okPlanDeg = single.available === true && single.taskIds.join(',') === 'stress' && single.totalSteps === 1
      && emptyPlan.available === false && emptyPlan.reason === 'no-tasks' && emptyPlan.items.length === 0;

    // 任务事件时间轴
    const rawEvents = [
      { taskId: 'stress', step: 1, phase: 'start', t: 1.0 },
      { taskId: 'stress', step: 1, phase: 'end', t: 13.0, outcome: 'high' },
      { taskId: 'joy', step: 2, phase: 'end', t: 20, skipped: true },
      null,
      { taskId: '', phase: 'start', t: 0 },
      { taskId: 'stress', phase: 'bogus', t: 0 },
      { taskId: 'stress', phase: 'start', t: NaN },
      { label: 'baseline', step: 1, phase: 'start', t: '0.5' },
      { taskId: 'nback', step: 3, phase: 'end', t: 20, outcome: 'mid' },
    ];
    const evSnap = JSON.stringify(rawEvents);
    const tl = taskEventsToTimeline(rawEvents);
    const sortedTl = tl.records.every((r, i, a) => i === 0 || a[i - 1].t <= r.t);
    const okTl = tl.schema === 'microx-active-probe-timeline' && tl.available === true && tl.reason === null
      && tl.records.length === 5 && sortedTl && tl.counts.total === 5 && tl.counts.start === 2 && tl.counts.end === 3
      && tl.records.every((r) => r.modality === 'task' && r.values && typeof r.values.label === 'string' && Number.isFinite(r.values.level) && Number.isFinite(r.t))
      && tl.records[0].t === 0.5 && tl.records[0].taskId === 'baseline' && tl.records[0].phase === 'start'
      && tl.records.find((r) => r.taskId === 'stress' && r.phase === 'end').outcome === 'high'
      && tl.records.find((r) => r.taskId === 'joy' && r.phase === 'end').skipped === true
      && tl.records.find((r) => r.taskId === 'nback' && r.phase === 'end').step === 3
      && tl.skipped.invalidEvent === 1 && tl.skipped.invalidTask === 1 && tl.skipped.invalidPhase === 1 && tl.skipped.invalidTime === 1
      && tl.truncated === 0 && tl.warnings.length === 4 && rawEvents && JSON.stringify(rawEvents) === evSnap
      && tl.evidenceLevel === 'synthetic_only' && tl.noAccuracyClaim === true;
    const tlTrunc = taskEventsToTimeline(rawEvents, { maxEvents: 2 });
    const okTlTrunc = tlTrunc.available === true && tlTrunc.records.length === 2 && tlTrunc.counts.total === 2 && tlTrunc.truncated === 3
      && tlTrunc.warnings.some((w) => w.code === 'timeline-truncated' && w.count === 3);
    const tlEmpty = taskEventsToTimeline([]);
    const tlAllBad = taskEventsToTimeline([null, { taskId: '', phase: 'start', t: 0 }, { taskId: 'stress', phase: 'start', t: 'x' }]);
    const tlWrap = taskEventsToTimeline({ events: rawEvents });
    const okTlBad = tlEmpty.available === false && tlEmpty.reason === 'no-events'
      && tlAllBad.available === false && tlAllBad.reason === 'no-valid-events' && tlAllBad.counts.total === 0 && tlAllBad.warnings.length === 2
      && tlWrap.available === true && tlWrap.records.length === tl.records.length;
    if (!(okPlan && okSeed && okBlocks && okFixed && okTrunc && okDup && okPlanDeg && okTl && okTlTrunc && okTlBad)) {
      throw new Error(JSON.stringify({ okPlan, okSeed, okBlocks, okFixed, okTrunc, okDup, okPlanDeg, okTl, okTlTrunc, okTlBad, tl, tlAllBad: { av: tlAllBad.available, r: tlAllBad.reason, w: tlAllBad.warnings, sk: tlAllBad.skipped }, plan: { d: plan.design, i: plan.items?.length, w: plan.warnings } }));
    }
    check('随机化区组与任务时间轴：buildRandomizedProbePlan 确定性/同 seed 同序/不同 seed 变化/多区组平衡/固定顺序/截断告警/重复与非法任务计数/空任务 no-tasks；taskEventsToTimeline 时间排序/相位与计数/非法事件分类/截断/空与全非法退化/输入不可变', true);
  } catch (err) {
    check('随机化区组与任务时间轴：计划/时间轴', false, String(err.message || err));
  }

  // 5) 合成被试模拟器（EIG vs 随机 vs 固定）
  try {
    const sim = simulateActiveProbe();
    const simAgain = simulateActiveProbe();
    const simSnap = JSON.stringify(sim);
    const keys = Object.keys(sim.strategies);
    const countsOk = keys.every((k) => {
      const c = sim.strategies[k].taskCounts;
      const total = Object.values(c).reduce((a, b) => a + b, 0);
      return total === sim.subjects * sim.steps && Object.keys(c).length === 8 && Object.values(c).every((v) => Number.isInteger(v) && v >= 0);
    });
    const stratOk = keys.join(',') === 'eig,random,fixed' && keys.every((k) => {
      const s = sim.strategies[k];
      return Number.isFinite(s.accuracy) && s.accuracy >= 0 && s.accuracy <= 1 && Number.isInteger(s.correct) && s.correct >= 0 && s.correct <= sim.subjects
        && Number.isFinite(s.meanFinalEntropy) && s.meanFinalEntropy >= 0 && Number.isFinite(s.meanInfoGain) && s.meanInfoGain >= 0
        && Number.isFinite(s.meanSelectedEig) && s.meanSelectedEig >= 0;
    });
    const c = sim.comparison;
    const okSim = sim.schema === 'microx-active-probe-simulation' && sim.version === 1 && sim.available === true && sim.reason === null
      && sim.seed === 20261224 && sim.steps === 4 && sim.subjects === 300 && sim.states.length === 5 && sim.outcomes.join(',') === 'low,mid,high'
      && sim.prior.calm === 0.2 && sim.prior.stress === 0.2 && sim.prior.joy === 0.2 && sim.prior.load === 0.2 && sim.prior.suppressed === 0.2
      && sim.taskIds.length === 8 && sim.priorEntropy > 2.32 && sim.deterministic === true
      && sim.evidenceLevel === 'synthetic_only' && sim.noAccuracyClaim === true && /合成/.test(sim.caveat) && /不代表真实读心/.test(sim.caveat)
      && sim.warnings.length === 0 && simSnap === JSON.stringify(simAgain) && JSON.stringify(JSON.parse(simSnap)) === simSnap && !hasBadNum(simSnap)
      && stratOk && countsOk
      && sim.strategies.eig.accuracy > sim.strategies.random.accuracy
      && sim.strategies.eig.accuracy > sim.strategies.fixed.accuracy
      && sim.strategies.eig.meanFinalEntropy < sim.strategies.random.meanFinalEntropy
      && sim.strategies.eig.meanFinalEntropy < sim.strategies.fixed.meanFinalEntropy
      && c.bestAccuracy === 'eig' && c.bestEntropy === 'eig'
      && c.eigVsRandom.accuracyDelta > 0 && c.eigVsRandom.entropyReduction > 0
      && c.eigVsFixed.accuracyDelta > 0 && c.eigVsFixed.entropyReduction > 0
      && near(c.eigVsRandom.accuracyDelta, sim.strategies.eig.accuracy - sim.strategies.random.accuracy, 2e-6)
      && near(c.eigVsFixed.entropyReduction, sim.strategies.fixed.meanFinalEntropy - sim.strategies.eig.meanFinalEntropy, 2e-6);

    const simSeed = simulateActiveProbe({ seed: 1 });
    const okDiffSeed = simSeed.available && JSON.stringify(simSeed.strategies) !== JSON.stringify(sim.strategies);
    const simCustom = simulateActiveProbe({ steps: 2, subjects: 40, seed: 7, tasks: ['stress', 'joy', 'nback'], strategies: ['eig', 'fixed'] });
    const okCustom = simCustom.available === true && simCustom.steps === 2 && simCustom.subjects === 40 && simCustom.seed === 7
      && simCustom.taskIds.join(',') === 'stress,joy,nback' && Object.keys(simCustom.strategies).join(',') === 'eig,fixed'
      && simCustom.strategies.random === undefined && simCustom.comparison.eigVsRandom === null
      && simCustom.comparison.eigVsFixed && simCustom.comparison.eigVsFixed.accuracyDelta === Number((simCustom.strategies.eig.accuracy - simCustom.strategies.fixed.accuracy).toFixed(6))
      && Object.keys(simCustom.strategies.eig.taskCounts).join(',') === 'stress,joy,nback'
      && Object.values(simCustom.strategies.eig.taskCounts).reduce((a, b) => a + b, 0) === 80
      && simCustom.comparison.bestAccuracy === (simCustom.strategies.eig.accuracy >= simCustom.strategies.fixed.accuracy ? 'eig' : 'fixed');

    const simBadPrior = simulateActiveProbe({ prior: {} });
    const simOneTask = simulateActiveProbe({ tasks: ['stress'] });
    const simNoTask = simulateActiveProbe({ tasks: [] });
    const simBadStrat = simulateActiveProbe({ strategies: ['bogus'] });
    const simClamp = simulateActiveProbe({ subjects: 0, steps: 0, seed: 'x' });
    const okSimDeg = simBadPrior.available === false && simBadPrior.reason === 'invalid-posterior'
      && simOneTask.available === false && simOneTask.reason === 'insufficient-tasks' && simOneTask.warnings.length === 1
      && simNoTask.available === false && simNoTask.reason === 'insufficient-tasks'
      && simBadStrat.available === false && simBadStrat.reason === 'no-valid-strategies'
      && simClamp.available === true && simClamp.subjects === 1 && simClamp.steps === 1 && simClamp.seed === 20261224
      && !hasBadNum(JSON.stringify([simBadPrior, simOneTask, simNoTask, simBadStrat, simClamp]));
    if (!(okSim && okDiffSeed && okCustom && okSimDeg)) {
      throw new Error(JSON.stringify({ okSim, okDiffSeed, okCustom, okSimDeg, acc: { eig: sim.strategies?.eig, random: sim.strategies?.random, fixed: sim.strategies?.fixed }, cmp: sim.comparison, custom: simCustom.strategies, customCmp: simCustom.comparison, customTasks: simCustom.taskIds, deg: { a: simBadPrior.available, r: simBadPrior.reason, one: simOneTask.reason, no: simNoTask.reason, st: simBadStrat.reason, cl: { s: simClamp.subjects, st: simClamp.steps, seed: simClamp.seed } } }));
    }
    check('合成被试模拟：默认 300 被试 × 4 步确定性可复算，EIG 策略准确率与最终熵优于随机/固定（comparison 与差值一致、taskCounts 守恒）；自定义 tasks/strategies、不同 seed 差异、退化（非法先验/任务不足/无有效策略）与选项夹取；全部合成声明', true);
  } catch (err) {
    check('合成被试模拟：EIG vs 随机 vs 固定 / 退化', false, String(err.message || err));
  }

  // 6) 离线重放复算
  let replayLog = null;
  try {
    const states = ACTIVE_PROBE_DEFAULTS.states;
    const uniform = uniformObj();
    const specs = [['stress', 'high', 1, 12], ['nback', 'low', 13, 27], ['joy', 'mid', 28, 40], ['suppress', 'high', 41, 53]];
    let post = { ...uniform };
    const steps = specs.map(([taskId, outcome, tStart, tEnd], i) => {
      const eigRes = expectedInformationGain(post, taskId);
      const upd = updateProbePosterior(post, taskId, outcome);
      const rec = {
        step: i + 1, taskId, outcome, skipped: false, tStart, tEnd,
        eigBefore: eigRes.eig, entropyBefore: eigRes.entropyBefore, infoGain: upd.infoGain,
        posteriorAfter: upd.posterior, entropyAfter: upd.entropyAfter, predictedProbability: upd.predictedProbability,
        responseScore: 0.5, samples: 100, invalid: false, partial: false,
      };
      post = upd.posterior;
      return rec;
    });
    replayLog = steps;
    const session = { app: 'MICRO-X', version: 'test', summary: {}, events: [], activeProbe: { design: 'adaptive', seed: 7, prior: uniform, log: steps } };
    const sessionSnap = JSON.stringify(session);
    const an = buildActiveProbeAnalysis(session);
    const anArr = buildActiveProbeAnalysis(steps, { design: 'adaptive', seed: 7 });
    const anAgain = buildActiveProbeAnalysis(session);
    const finalH = posteriorEntropy(post);
    const expectedTimelineCounts = { start: 4, end: 4, total: 8 };
    const meanEig = steps.reduce((a, s) => a + s.eigBefore, 0) / steps.length;
    const totalGain = steps.reduce((a, s) => a + s.infoGain, 0);
    const argmaxState = states.reduce((best, s) => (post[s] > post[best] ? s : best), states[0]);
    const okAn = an.schema === 'microx-active-probe-analysis' && an.version === 1 && an.available === true && an.reason === null
      && an.design === 'adaptive' && an.seed === 7 && an.stepCount === 4 && an.steps.length === 4 && an.skippedSteps === 0 && an.skipped.length === 0
      && an.evidenceLevel === 'synthetic_or_toolchain_only' && an.noAccuracyClaim === true && /不代表真实读心/.test(an.caveat)
      // P0-4（F-05 透明度）：似然表来源/版本/指纹随分析包导出，明确是手写启发式而非实证拟合
      && an.likelihoodSource === 'heuristic-v1' && an.likelihoodVersion === 1 && /^[0-9a-f]{8}$/.test(an.likelihoodHash) && /手写启发式/.test(an.likelihoodNote)
      && an.prior.calm === 0.2 && near(an.priorEntropy, Math.log2(5), 1e-9)
      && nearArr(posterity(an.finalPosterior, states), posterity(post, states), 1e-9)
      && an.mapState === argmaxState && near(an.mapProbability, post[argmaxState], 1e-9)
      && near(an.finalEntropy, finalH.entropy, 1e-9) && near(an.entropyReduction, Math.log2(5) - finalH.entropy, 1e-9)
      && near(an.meanSelectedEig, meanEig, 1e-8) && near(an.totalInfoGain, totalGain, 1e-8) && near(an.meanInfoGain, totalGain / 4, 1e-8)
      && an.usedTaskIds.join(',') === 'stress,nback,joy,suppress' && an.recomputed === true
      && an.replayOk === true && an.mismatches.length === 0 && an.warnings.length === 0
      && an.steps.every((s, i) => s.step === i + 1 && s.taskId === specs[i][0] && s.outcome === specs[i][1]
        && s.tStart === specs[i][2] && s.tEnd === specs[i][3] && near(s.selectedEig, steps[i].eigBefore, 1e-9)
        && near(s.infoGain, steps[i].infoGain, 1e-9) && nearArr(posterity(s.posteriorAfter, states), posterity(steps[i].posteriorAfter, states), 1e-9))
      && an.taskTimeline && an.taskTimeline.available === true && an.taskTimeline.records.length === 8
      && an.taskTimeline.counts.start === expectedTimelineCounts.start && an.taskTimeline.counts.end === expectedTimelineCounts.end
      && an.taskTimeline.records.filter((r) => r.phase === 'end').map((r) => r.outcome).join(',') === 'high,low,mid,high';
    const okAnArr = anArr.available === true && anArr.replayOk === true && anArr.design === 'adaptive' && anArr.seed === 7
      && nearArr(posterity(anArr.finalPosterior, states), posterity(post, states), 1e-9) && anArr.taskTimeline.records.length === 8;
    const okAnDet = JSON.stringify(an) === JSON.stringify(anAgain) && JSON.stringify(session) === sessionSnap
      && JSON.stringify(JSON.parse(JSON.stringify(an))) === JSON.stringify(an) && !hasBadNum(JSON.stringify(an));

    // 篡改检测
    const tampered = JSON.parse(JSON.stringify(session));
    tampered.activeProbe.log[1].eigBefore += 0.25;
    tampered.activeProbe.log[1].infoGain += 0.25;
    tampered.activeProbe.log[1].posteriorAfter.calm += 0.2;
    tampered.activeProbe.log[0].entropyBefore += 0.2;
    const anBad = buildActiveProbeAnalysis(tampered);
    const badFields = new Set(anBad.mismatches.map((m) => m.field));
    const okMismatch = anBad.available === true && anBad.replayOk === false && anBad.mismatches.length >= 4
      && badFields.has('eigBefore') && badFields.has('infoGain') && badFields.has('posteriorAfter.calm') && badFields.has('entropyBefore')
      && anBad.warnings.some((w) => w.code === 'replay-mismatch' && w.count === anBad.mismatches.length);

    // 跳过 / 无效步骤
    const messy = [
      { taskId: 'stress', outcome: 'high', tStart: 1, tEnd: 12 },
      { taskId: 'joy', outcome: 'mid', tStart: 13, tEnd: 25, skipped: true },
      { taskId: 'nback', outcome: 'bogus', tStart: 26, tEnd: 40 },
      { taskId: 'trust-game', tStart: 41, tEnd: 52 },
      null,
      { taskId: 'ghost', outcome: 'low', tStart: 53, tEnd: 60 },
      { taskId: 'baseline', outcome: 'low', tStart: 61, tEnd: 70, valid: false },
    ];
    const messySnap = JSON.stringify(messy);
    const am = buildActiveProbeAnalysis(messy);
    const reasons = am.skipped.map((s) => s.reason);
    const okMessy = am.available === true && am.stepCount === 1 && am.steps[0].taskId === 'stress' && am.skippedSteps === 6
      && ['skipped', 'invalid-outcome', 'missing-outcome', 'invalid-step', 'unknown-task', 'invalid'].every((r) => reasons.includes(r))
      && am.replayOk === true && am.mismatches.length === 0 && am.warnings.some((w) => w.code === 'steps-skipped' && w.count === 6)
      && am.taskTimeline && am.taskTimeline.available === true
      && am.taskTimeline.records.some((r) => r.taskId === 'joy' && r.phase === 'end' && r.skipped === true)
      && am.taskTimeline.records.some((r) => r.taskId === 'baseline' && r.phase === 'end' && r.skipped === true)
      && JSON.stringify(messy) === messySnap;

    // 退化
    const anNoSteps = buildActiveProbeAnalysis([]);
    const anAllBad = buildActiveProbeAnalysis([null, { skipped: true }]);
    const anBadPrior = buildActiveProbeAnalysis([{ taskId: 'stress', outcome: 'low' }], { prior: {} });
    const anNull = buildActiveProbeAnalysis(null);
    const okAnDeg = anNoSteps.available === false && anNoSteps.reason === 'no-steps' && anNoSteps.stepCount === 0
      && anAllBad.available === false && anAllBad.reason === 'no-valid-steps' && anAllBad.skippedSteps === 2 && anAllBad.skipped.length === 2
      && anBadPrior.available === false && anBadPrior.reason === 'invalid-posterior'
      && anNull.available === false && anNull.reason === 'no-steps'
      && !hasBadNum(JSON.stringify([anNoSteps, anAllBad, anBadPrior, anNull]));
    if (!(okAn && okAnArr && okAnDet && okMismatch && okMessy && okAnDeg)) {
      throw new Error(JSON.stringify({ okAn, okAnArr, okAnDet, okMismatch, okMessy, okAnDeg, an: { av: an.available, r: an.reason, steps: an.stepCount, replayOk: an.replayOk, mm: an.mismatches, tl: an.taskTimeline && { av: an.taskTimeline.available, n: an.taskTimeline.records?.length, counts: an.taskTimeline.counts }, final: an.finalPosterior, exp: post }, bad: { av: anBad.available, r: anBad.available === false ? anBad.reason : null, mm: anBad.mismatches, w: anBad.warnings.map((w) => w.code) }, messy: { av: am.available, sc: am.stepCount, sk: am.skipped, reasons, w: am.warnings.map((w) => w.code), tl: am.taskTimeline && { av: am.taskTimeline.available, n: am.taskTimeline.records?.length } }, deg: { ns: [anNoSteps.available, anNoSteps.reason], all: [anAllBad.available, anAllBad.reason, anAllBad.skippedSteps], pr: [anBadPrior.available, anBadPrior.reason], nul: [anNull.available, anNull.reason] } }));
    }
    check('离线复算分析包：从初始先验重放 4 步日志（最终后验/MAP/熵下降/平均 EIG/信息增益与原日志一致、replayOk=true、任务时间轴 start/end 精确），支持数组/对象包装/会话导出结构、确定性/不可变/JSON 往返；篡改 eig/entropy/posterior/infoGain 被 mismatches+replay-mismatch 检测；跳过/无效步骤计数且仍写时间轴；空/全无效/非法先验退化 reason', true);
  } catch (err) {
    check('离线复算分析包：重放一致/篡改检测/退化', false, String(err.message || err));
  }

  // 7) CLI 正向 / 退化 / 非法
  try {
    // plan
    const planOut = path.join(tmp, 'plan.json');
    const rp = run(['plan', '--out', planOut]);
    const dp = rp.status === 0 ? JSON.parse(rp.stdout) : null;
    const okPlan = rp.status === 0 && dp && dp.available === true && dp.schema === 'microx-active-probe-plan'
      && dp.design === 'randomized-block' && dp.seed === 42 && dp.plannedSteps === 8 && dp.balanced === true
      && dp.tool === 'scripts/active_probe_eval.mjs' && typeof dp.generatedAt === 'string' && typeof dp.appVersion === 'string'
      && dp.options.design === 'randomized-block' && dp.options.blocks === 1 && dp.options.maxSteps === 0
      && fs.readFileSync(planOut, 'utf8') === rp.stdout
      && /主动探测计划/.test(rp.stderr) && /不代表真实读心/.test(rp.stderr) && !hasBadNum(rp.stdout);
    const rp2 = run(['plan']);
    const dp2 = rp2.status === 0 ? JSON.parse(rp2.stdout) : null;
    const okPlanDet = dp2 && JSON.stringify({ ...dp2, generatedAt: '' }) === JSON.stringify({ ...dp, generatedAt: '' });
    const planFixedOut = path.join(tmp, 'plan-fixed.json');
    const rpf = run(['plan', '--design', 'fixed', '--tasks', 'baseline,stress,joy', '--blocks', '2', '--max-steps', '4', '--seed', '9', '--out', planFixedOut]);
    const dpf = rpf.status === 0 ? JSON.parse(rpf.stdout) : null;
    const okPlanFixed = rpf.status === 0 && dpf && dpf.available === true && dpf.design === 'fixed' && dpf.seed === 9
      && dpf.items.map((it) => it.taskId).join(',') === 'baseline,stress,joy,baseline'
      && dpf.totalSteps === 6 && dpf.plannedSteps === 4 && dpf.truncated === true && dpf.balanced === true
      && dpf.counts.baseline === 2 && dpf.counts.stress === 1 && dpf.counts.joy === 1
      && dpf.options.design === 'fixed' && dpf.options.tasks.join(',') === 'baseline,stress,joy' && dpf.options.blocks === 2 && dpf.options.maxSteps === 4 && dpf.options.seed === 9
      && fs.readFileSync(planFixedOut, 'utf8') === rpf.stdout && !hasBadNum(rpf.stdout);

    // simulate
    const simOut = path.join(tmp, 'sim.json');
    const rs = run(['simulate', '--steps', '2', '--subjects', '30', '--seed', '7', '--tasks', 'stress,joy,nback', '--out', simOut]);
    const ds = rs.status === 0 ? JSON.parse(rs.stdout) : null;
    const okSimCli = rs.status === 0 && ds && ds.available === true && ds.schema === 'microx-active-probe-simulation'
      && ds.seed === 7 && ds.steps === 2 && ds.subjects === 30 && ds.taskIds.join(',') === 'stress,joy,nback'
      && Object.keys(ds.strategies).join(',') === 'eig,random,fixed'
      && Object.values(ds.strategies).every((s) => Object.values(s.taskCounts).reduce((a, b) => a + b, 0) === 60)
      && ds.tool === 'scripts/active_probe_eval.mjs' && ds.options.steps === 2 && ds.options.subjects === 30 && ds.options.seed === 7
      && fs.readFileSync(simOut, 'utf8') === rs.stdout
      && /主动探测模拟/.test(rs.stderr) && /不代表真实读心/.test(rs.stderr) && !hasBadNum(rs.stdout);

    // analyze（会话导出结构 + 裸步骤数组）
    const uniform = uniformObj();
    const session = { app: 'MICRO-X', version: 'test', summary: {}, events: [], activeProbe: { design: 'adaptive', seed: 7, prior: uniform, log: replayLog } };
    const sessionFile = writeJson('session.json', session);
    const anOut = path.join(tmp, 'analysis.json');
    const ra = run(['analyze', sessionFile, '--out', anOut]);
    const da = ra.status === 0 ? JSON.parse(ra.stdout) : null;
    const okAnalyze = ra.status === 0 && da && da.available === true && da.replayOk === true && da.stepCount === 4
      && da.design === 'adaptive' && da.seed === 7 && da.tool === 'scripts/active_probe_eval.mjs'
      && da.source && da.source.file === 'session.json' && da.taskTimeline.records.length === 8
      && fs.readFileSync(anOut, 'utf8') === ra.stdout
      && /主动探测离线复算/.test(ra.stderr) && /复算一致/.test(ra.stderr) && /不代表真实读心/.test(ra.stderr) && !hasBadNum(ra.stdout);
    const stepsFile = writeJson('steps.json', replayLog);
    const raArr = run(['analyze', stepsFile]);
    const daArr = raArr.status === 0 ? JSON.parse(raArr.stdout) : null;
    const okAnalyzeArr = raArr.status === 0 && daArr && daArr.available === true && daArr.replayOk === true && daArr.stepCount === 4
      && daArr.design === 'unknown' && daArr.seed === null && daArr.source.file === 'steps.json' && /复算一致/.test(raArr.stderr);

    // 退化：exit 0 + available:false + stderr 不可用
    const emptyObjFile = writeJson('empty.json', {});
    const skippedFile = writeJson('skipped.json', [{ skipped: true }, null]);
    const emptyArrFile = writeJson('emptyarr.json', []);
    const rEmpty = run(['analyze', emptyObjFile]);
    const dEmpty = rEmpty.status === 0 ? JSON.parse(rEmpty.stdout) : null;
    const rSkipped = run(['analyze', skippedFile]);
    const dSkipped = rSkipped.status === 0 ? JSON.parse(rSkipped.stdout) : null;
    const rEmptyArr = run(['analyze', emptyArrFile]);
    const dEmptyArr = rEmptyArr.status === 0 ? JSON.parse(rEmptyArr.stdout) : null;
    const okCliDeg = rEmpty.status === 0 && dEmpty && dEmpty.available === false && dEmpty.reason === 'no-steps'
      && /不可用（no-steps）/.test(rEmpty.stderr) && /不代表真实读心/.test(rEmpty.stderr) && !hasBadNum(rEmpty.stdout)
      && rSkipped.status === 0 && dSkipped && dSkipped.available === false && dSkipped.reason === 'no-valid-steps'
      && dSkipped.skippedSteps === 2 && /不可用（no-valid-steps）/.test(rSkipped.stderr) && !hasBadNum(rSkipped.stdout)
      && rEmptyArr.status === 0 && dEmptyArr && dEmptyArr.available === false && dEmptyArr.reason === 'no-steps'
      && /不可用（no-steps）/.test(rEmptyArr.stderr);

    // 非法：全部 exit 2 且 stdout 为空、stderr 含用法
    const missing = path.join(tmp, 'missing.json');
    const badJson = writeFile('bad.json', '{oops');
    const nullFile = writeFile('null.json', 'null');
    const strFile = writeFile('str.json', '"x"');
    const numFile = writeFile('num.json', '42');
    const blocker = writeFile('blocker', 'x');
    const invalidCases = [
      [], ['bogus'], ['--helpx'],
      ['plan', '--bogus'], ['plan', 'extra'], ['plan', '--blocks'], ['plan', '--blocks', '2', '--blocks', '3'],
      ['plan', '--design', 'nope'], ['plan', '--blocks', '0'], ['plan', '--blocks', '51'], ['plan', '--blocks', '2.5'], ['plan', '--blocks', 'x'],
      ['plan', '--max-steps', '-1'], ['plan', '--max-steps', '1001'], ['plan', '--max-steps', '2.5'], ['plan', '--seed', 'abc'], ['plan', '--seed', '1.5'],
      ['plan', '--tasks', 'unknown'], ['plan', '--tasks', 'stress,stress'], ['plan', '--tasks', ','], ['plan', '--tasks', 'stress,unknown'],
      ['plan', '--out'], ['plan', '--out', path.join(tmp, 'blocker', 'out.json')], ['plan', '--out', tmp],
      ['simulate', 'extra'], ['simulate', '--steps', '0'], ['simulate', '--steps', '51'], ['simulate', '--steps', 'x'],
      ['simulate', '--subjects', '0'], ['simulate', '--subjects', '20001'], ['simulate', '--subjects', '1.5'],
      ['simulate', '--tasks', 'nope'], ['simulate', '--seed', '1.5'], ['simulate', '--design', 'fixed'], ['simulate', '--out'],
      ['analyze'], ['analyze', 'a.json', 'b.json'], ['analyze', '--bogus', sessionFile], ['analyze', '--out'], ['analyze', missing],
      ['analyze', badJson], ['analyze', nullFile], ['analyze', strFile], ['analyze', numFile], ['analyze', sessionFile, '--out', tmp],
    ];
    const badResults = invalidCases.map((args) => {
      const r = run(args);
      return { code: r.status, out: r.stdout, err: r.stderr };
    });
    const badIdx = badResults.map((r, i) => (r.code === 2 && r.out === '' && r.err.length > 0 && /用法：/.test(r.err) && /退出码/.test(r.err) ? -1 : i)).filter((i) => i >= 0);
    const rHelp = run(['--help']);
    const rHelp2 = run(['simulate', '--help']);
    const rHelp3 = run(['analyze', '-h']);
    const okHelp = rHelp.status === 0 && rHelp2.status === 0 && rHelp3.status === 0 && rHelp.stdout === rHelp2.stdout && rHelp.stdout === rHelp3.stdout
      && /plan \[--design/.test(rHelp.stdout) && /simulate \[--steps/.test(rHelp.stdout) && /analyze session\.json/.test(rHelp.stdout)
      && /退出码/.test(rHelp.stdout) && rHelp.stderr === '' && rHelp2.stderr === '' && rHelp3.stderr === '';
    if (!(okPlan && okPlanDet && okPlanFixed && okSimCli && okAnalyze && okAnalyzeArr && okCliDeg && badIdx.length === 0 && okHelp)) {
      throw new Error(JSON.stringify({ okPlan, okPlanDet, okPlanFixed, okSimCli, okAnalyze, okAnalyzeArr, okCliDeg, badCount: badResults.length, badIdx: badIdx.map((i) => ({ i, args: invalidCases[i], r: badResults[i] && { code: badResults[i].code, outLen: badResults[i].out.length, err: badResults[i].err.slice(0, 160) } })), okHelp, plan: { code: rp.status, out: rp.stdout.slice(0, 120), err: rp.stderr.slice(0, 120) }, ana: { code: ra.status, err: ra.stderr.slice(0, 160), out: ra.stdout.slice(0, 100) }, deg: { empty: [rEmpty.status, rEmpty.stderr.slice(0, 100)], skipped: [rSkipped.status, rSkipped.stderr.slice(0, 100)] } }));
    }
    check('CLI active_probe_eval.mjs：plan（随机化区组/固定/截断/--out 一致/确定性）、simulate（自定义 tasks/steps/subjects/seed/--out 一致/合成声明）、analyze（会话导出与裸步骤数组离线复算一致/--out 一致）正向；空/全无效日志 exit 0 + available:false + stderr 不可用（no-steps/no-valid-steps）；45 类参数/文件/JSON/结构/写入非法均 exit 2 + stdout 空 + stderr 用法与退出码；--help/-h exit 0', true);
  } catch (err) {
    check('CLI active_probe_eval.mjs：正向/退化/非法输入', false, String(err.message || err));
  }

  // 8) 接线静态契约
  try {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const idx = read('assets/js/index.js');
    const sw = read('sw.js');
    const pkg = JSON.parse(read('package.json'));
    const runAll = read('tests/run-all.mjs');
    const ci = read('.github/workflows/ci.yml');
    const ciCov = read('tests/ci_coverage.mjs');
    const scriptText = read('scripts/active_probe_eval.mjs');
    const mainText = read('assets/js/main.js');
    const reportText = read('assets/js/report.js');
    const api = read('docs/API.md');
    const symbols = [
      'ACTIVE_PROBE_DEFAULTS', 'ACTIVE_PROBE_TASKS', 'normalizePosterior', 'posteriorEntropy',
      'expectedInformationGain', 'rankProbeTasks', 'selectNextProbeTask', 'updateProbePosterior',
      'quantizeProbeResponse', 'buildRandomizedProbePlan', 'taskEventsToTimeline',
      'simulateActiveProbe', 'buildActiveProbeAnalysis',
    ];
    const idxRe = /export\s*\{([^}]*)\}\s*from\s*'\.\/active-probe\.js';/.exec(idx);
    const idxSyms = idxRe ? idxRe[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
    const apiRow = (api.split(/\r?\n/).find((l) => /\|\s*`assets\/js\/active-probe\.js`\s*\|/.test(l)) || '');
    const ok = !!idxRe && idxSyms.length === symbols.length && symbols.every((s) => idxSyms.includes(s))
      && /'\.\/assets\/js\/active-probe\.js'/.test(sw)
      && pkg.scripts['probe:eval'] === 'node scripts/active_probe_eval.mjs' && fs.existsSync(SCRIPT)
      && /runNode\('active_probe_tools\.mjs'\)/.test(runAll) && /summary\.push\(\['active_probe_tools\.mjs', activeProbeToolsCode\]\)/.test(runAll)
      && /'active_probe_ui\.mjs'/.test(runAll)
      && /node tests\/active_probe_tools\.mjs/.test(ci) && /Active probe engine/.test(ci)
      && /'probe:eval': 'node scripts\/active_probe_eval\.mjs'/.test(ciCov) && /nodeTests\.includes\('active_probe_tools\.mjs'\)/.test(ciCov)
      && /browserTests\.includes\('active_probe_ui\.mjs'\)/.test(ciCov)
      && /from '\.\.\/assets\/js\/active-probe\.js'/.test(scriptText)
      && ['buildRandomizedProbePlan', 'simulateActiveProbe', 'buildActiveProbeAnalysis'].every((s) => scriptText.includes(s))
      && /'plan'/.test(scriptText) && /'simulate'/.test(scriptText) && /'analyze'/.test(scriptText) && /process\.exit\(2\)/.test(scriptText)
      && /from '\.\/active-probe\.js'/.test(mainText) && /function exportActiveProbePackage/.test(mainText)
      && /data-probe-export/.test(mainText) && /activeProbe:\s*\{/.test(mainText) && /chooseAdaptiveProbeKey|selectNextProbeTask/.test(mainText)
      // P0-4（F-05）：导出包含 likelihoodSource/Hash 与用户自报 selfReport（不参与后验更新）
      && /ACTIVE_PROBE_LIKELIHOOD_META/.test(mainText) && /likelihoodHash/.test(mainText) && /selfReport/.test(mainText) && /posteriorKind/.test(mainText)
      && /data-probe-self/.test(read('index.html'))
      && /from '\.\/active-probe\.js'/.test(reportText) && /activeProbe:\s*activeProbeExport/.test(reportText)
      && /microx-active-probe-export/.test(reportText) && /synthetic_or_toolchain_only/.test(reportText)
      && apiRow.length > 0 && symbols.every((s) => apiRow.includes(s));
    if (!ok) {
      throw new Error(JSON.stringify({ idxRe: !!idxRe, idxSyms, sw: /active-probe\.js/.test(sw), pkg: pkg.scripts['probe:eval'], runAll: /active_probe_tools/.test(runAll), ui: /active_probe_ui\.mjs/.test(runAll), ci: /active_probe_tools/.test(ci), ciCov: /active_probe_tools/.test(ciCov), uiCov: /active_probe_ui\.mjs/.test(ciCov), script: /process\.exit\(2\)/.test(scriptText), main: /exportActiveProbePackage/.test(mainText), report: /activeProbeExport/.test(reportText), apiRowLen: apiRow.length, apiRow: apiRow.slice(0, 200) }));
    }
    check('接线静态契约：index.js 重导出 active-probe.js 全部 13 符号；sw.js PRECACHE 含 ./assets/js/active-probe.js；package.json scripts["probe:eval"] 映射正确；tests/run-all.mjs 纳入 active_probe_tools.mjs 与 active_probe_ui.mjs；ci.yml 含 Active probe 步骤；ci_coverage 登记脚本/Node 测试/浏览器测试；main.js EIG 选题/导出/调试钩子；report.js 导出 activeProbe；docs/API.md 含 active-probe.js 模块行与 13 符号', true);
  } catch (err) {
    check('接线静态契约：index.js/sw.js/package.json/run-all/ci.yml/ci_coverage/main.js/report.js/docs/API.md', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 主动探测引擎回归（候选批次 90） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
