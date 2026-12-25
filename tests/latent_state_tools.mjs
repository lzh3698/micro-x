/**
 * tests/latent_state_tools.mjs — 多尺度潜状态粒子滤波离线工具回归（候选批次 93 / 第九十三批，纯 Node，合成/工具链验证）
 *
 * 覆盖：
 *  1) LATENT_STATE_DEFAULTS / LATENT_STATE_MODEL 冻结与一致性；simulateLatentState 默认 120 步 × 1s seed=20261224
 *     （真值/机制切换/缺失/离群首末值、确定性、种子差异、自定义参数、不可变、JSON 往返、非法选项回退/夹取）；
 *  2) normalizeLatentObservations 手算样例（乱序稳定排序、t 补齐、缺失/非有限/非对象跳过计数、values 数组、包装、
 *     截断、不可变、退化 reason）；
 *  3) createLatentStateFilter / stepLatentStateFilter 手算：初始化粒子权重/RNG；恒定观测后验均值与 50/80/95 CI；
 *     缺测步仅预测（observed:false、ESS 不变）；极端越界观测标 outlier 且不驱动后验；重采样/非重采样；
 *     纯函数不修改入参、确定性、非法状态/观测退化；
 *  4) runLatentStateFilter 默认合成序列逐时刻/最终后验精确值、重采样率/ESS/离群计数、normalize 输出回灌等价；
 *     缺测+离群混合序列不崩；全非法/空观测退化 reason；不可变/确定性；
 *  5) scoreLatentStateFilter 单次覆盖手算/非法退化；evaluateLatentStateFilter 默认 5×120×300 与自定义 2×30×150
 *     覆盖率/误差/机制后验/诊断/容差判定/确定性/选项回退夹取；
 *  6) buildLatentStateFields 紧凑字段手算、syntheticOnly 选项、退化 reason 传播、不可变/JSON 往返；
 *  7) CLI scripts/latent_state_eval.mjs simulate/filter/eval 正向与 --out 一致、模块对照、stderr 摘要；
 *     filter 退化 exit 0 + available:false/reason；56 类参数/文件/JSON/结构/写入非法 exit 2；--help/-h exit 0；
 *  8) 接线静态契约（index.js 10 符号、sw.js 预缓存、package.json `latent:eval`、run-all、ci.yml、ci_coverage、docs/API）。
 * 说明：全部为合成潜变量/合成观测与启发式状态空间工具链验证；覆盖率与误差只说明该合成设置下滤波管线近似自洽，
 *       不代表真实读心、真实情绪/负荷识别、真实准确率、现场性能或临床/测谎结论；真实数据仍待 ACC-02。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LATENT_STATE_DEFAULTS, LATENT_STATE_MODEL, normalizeLatentObservations, createLatentStateFilter,
  stepLatentStateFilter, runLatentStateFilter, scoreLatentStateFilter, simulateLatentState,
  evaluateLatentStateFilter, buildLatentStateFields,
} from '../assets/js/latent-state.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'latent_state_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-latent-state-'));
const writeFile = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text, 'utf8'); return p; };
const writeJson = (name, obj) => writeFile(name, JSON.stringify(obj));
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const near = (a, b, eps = 1e-5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const nearArr = (a, b, eps = 1e-6) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stateFinite = (st) => ['valence', 'arousal', 'load', 'engagement'].every((n) => {
  const s = st[n];
  return s && Number.isFinite(s.mean) && Number.isFinite(s.sd) && s.sd >= 0
    && Array.isArray(s.ci50) && Array.isArray(s.ci80) && Array.isArray(s.ci95)
    && s.ci95[0] <= s.ci50[0] && s.ci50[0] <= s.ci50[1] && s.ci50[1] <= s.ci95[1]
    && s.ci95[0] <= s.ci80[0] && s.ci80[0] <= s.ci80[1] && s.ci80[1] <= s.ci95[1]
    && s.ci95[0] <= s.mean && s.mean <= s.ci95[1];
});

try {
  // 1) 默认值 / 模型元数据 / 合成模拟器
  try {
    const D = LATENT_STATE_DEFAULTS;
    const M = LATENT_STATE_MODEL;
    const okDef = Object.isFrozen(D) && Object.isFrozen(D.states) && Object.isFrozen(D.observationSd)
      && Object.isFrozen(D.coverageTolerance)
      && D.states.join(',') === 'valence,arousal,load,engagement'
      && D.particleCount === 300 && D.minParticles === 50 && D.maxParticles === 2000
      && D.essThreshold === 0.5 && D.robustZ === 5 && D.defaultDt === 1 && D.minDt === 0.01 && D.maxDt === 60
      && D.maxSteps === 2000 && D.seed === 42 && D.initSd === 0.16
      && D.simSteps === 120 && D.simDt === 1 && D.simSeed === 20261224
      && D.simMissingRate === 0.08 && D.simOutlierRate === 0.02 && D.simOutlierMargin === 0.8
      && D.evalTrials === 5 && D.evalSteps === 120 && D.evalSeed === 20261224
      && D.coverageTolerance.ci50 === 0.08 && D.coverageTolerance.ci80 === 0.06 && D.coverageTolerance.ci95 === 0.04
      && D.minSteps === 5 && D.maxSimSteps === 2000 && D.minTrials === 1 && D.maxTrials === 50
      && D.evidenceLevel === 'synthetic_or_toolchain_only';
    const okModel = Object.isFrozen(M) && Object.isFrozen(M.states) && Object.isFrozen(M.bounds) && Object.isFrozen(M.regimes)
      && Object.isFrozen(M.regimes[0]) && Object.isFrozen(M.regimes[0].mean) && Object.isFrozen(M.regimes[0].switchWeights)
      && Object.isFrozen(M.timescalesSec) && Object.isFrozen(M.dynamicsSd) && Object.isFrozen(M.observationSd)
      && Object.isFrozen(M.plausibleObservationBounds) && Object.isFrozen(M.priorRegimeWeights)
      && M.states.join(',') === 'valence,arousal,load,engagement'
      && M.bounds.valence.join(',') === '-1,1' && M.bounds.arousal.join(',') === '0,1'
      && M.bounds.load.join(',') === '0,1' && M.bounds.engagement.join(',') === '0,1'
      && M.timescalesSec.valence === 18 && M.timescalesSec.arousal === 6 && M.timescalesSec.load === 36 && M.timescalesSec.engagement === 26
      && M.regimes.map((r) => r.id).join(',') === 'calm,engaged,stressed'
      && M.regimes.map((r) => r.dwellSec).join(',') === '26,22,16'
      && M.priorRegimeWeights.join(',') === '0.4,0.35,0.25' && M.initSd === 0.16
      && M.observationSd.valence === 0.2 && M.observationSd.arousal === 0.16 && M.observationSd.load === 0.18 && M.observationSd.engagement === 0.2
      && M.plausibleObservationBounds.valence.join(',') === '-2,2';

    const sim = simulateLatentState({});
    const truthOk = sim.truth.length === 120 && sim.observations.length === 120
      && sim.truth.every((r, i) => r.index === i && r.t === i && typeof r.regime === 'string'
        && ['calm', 'engaged', 'stressed'].includes(r.regime) && typeof r.regimeLabel === 'string'
        && Array.isArray(r.values) && r.values.length === 4
        && r.values[0] >= -1 && r.values[0] <= 1
        && r.values.slice(1).every((v) => v >= 0 && v <= 1))
      && sim.observations.every((o, i) => o.t === i
        && ['valence', 'arousal', 'load', 'engagement'].every((n) => o[n] === null || Number.isFinite(o[n])));
    const missOutOk = sim.observations.some((o) => o.valence === null || o.arousal === null || o.load === null || o.engagement === null)
      && sim.observations.some((o) => o.valence > 2 || o.valence < -2 || o.arousal > 1.5 || o.arousal < -0.5 || o.load > 1.5 || o.load < -0.5 || o.engagement > 1.5 || o.engagement < -0.5);
    const okFirst = same(sim.truth[0], { index: 0, t: 0, regime: 'stressed', regimeLabel: '压力', values: [-0.484896, 0.551503, 1, 0.254055] })
      && same(sim.observations[0], { t: 0, valence: -0.677414, arousal: 0.427839, load: 0.938757, engagement: 0.301593 })
      && same(sim.truth[1], { index: 1, t: 1, regime: 'calm', regimeLabel: '平静', values: [-0.503956, 0.586003, 0.976246, 0.27979] })
      && same(sim.truth[119], { index: 119, t: 119, regime: 'stressed', regimeLabel: '压力', values: [-0.134398, 0.700342, 0.422856, 0.472804] })
      && same(sim.observations[3], { t: 3, valence: -0.356912, arousal: null, load: -1.563683, engagement: 0.387478 })
      && same(sim.finalTruth, { t: 119, regime: 'stressed', values: { valence: -0.134398, arousal: 0.700342, load: 0.422856, engagement: 0.472804 } });
    const okSim = sim.available === true && sim.schema === 'microx-latent-state-synthetic'
      && sim.syntheticOnly === true && sim.noAccuracyClaim === true && sim.evidenceLevel === 'synthetic_only'
      && sim.seed === 20261224 && sim.steps === 120 && sim.dt === 1 && sim.missingRate === 0.08 && sim.outlierRate === 0.02
      && sim.outlierMargin === 0.8 && sim.regimeSwitches === 8
      && same(sim.regimeCounts, { calm: 35, engaged: 71, stressed: 14 })
      && sim.missingObservations === 35 && sim.outlierObservations === 8 && sim.missingValues === 38 && sim.outlierValues === 8
      && same(sim.options, { steps: 120, dt: 1, seed: 20261224, missingRate: 0.08, outlierRate: 0.02, outlierMargin: 0.8 })
      && sim.observationSd.valence === 0.2 && sim.observationSd.arousal === 0.16 && sim.observationSd.load === 0.18 && sim.observationSd.engagement === 0.2
      && /不代表真实/.test(sim.caveat) && /ACC-02/.test(sim.caveat)
      && truthOk && missOutOk && okFirst
      && same(sim, simulateLatentState({})) && same(JSON.parse(JSON.stringify(sim)), sim) && !hasBadNum(JSON.stringify(sim));

    const simOther = simulateLatentState({ seed: 20261225 });
    const seedChanged = !same(simOther.truth, sim.truth) && !same(simOther.observations, sim.observations);

    const opts7 = { steps: 30, seed: 7 };
    const opts7Snap = JSON.stringify(opts7);
    const sim7 = simulateLatentState(opts7);
    const okCustom = sim7.available === true && sim7.steps === 30 && sim7.seed === 7
      && sim7.regimeSwitches === 5 && same(sim7.regimeCounts, { calm: 16, engaged: 3, stressed: 11 })
      && sim7.missingObservations === 9 && sim7.outlierObservations === 2 && sim7.missingValues === 9 && sim7.outlierValues === 2
      && same(sim7, simulateLatentState({ ...opts7 })) && JSON.stringify(opts7) === opts7Snap;

    const simFallback = simulateLatentState({ steps: 1, seed: 'x', dt: -5, missingRate: 5, outlierRate: -1, particleCount: 1 });
    const okFallback = simFallback.available === true && simFallback.steps === 5 && simFallback.seed === 20261224
      && simFallback.dt === 0.1 && simFallback.missingRate === 0.95 && simFallback.outlierRate === 0
      && simFallback.truth.length === 5 && simFallback.observations.length === 5 && !hasBadNum(JSON.stringify(simFallback));
    const simNull = simulateLatentState(null);
    const simHuge = simulateLatentState({ steps: 99999, dt: 99, missingRate: -2, outlierRate: 2 });
    const okClamp = simNull.available === true && simNull.steps === 120
      && simHuge.available === true && simHuge.steps === 2000 && simHuge.dt === 10 && simHuge.missingRate === 0 && simHuge.outlierRate === 0.5
      && !hasBadNum(JSON.stringify(simHuge));

    if (!(okDef && okModel && okSim && seedChanged && okCustom && okFallback && okClamp)) {
      throw new Error(JSON.stringify({ okDef, okModel, okSim, truthOk, missOutOk, okFirst, seedChanged, okCustom, okFallback, okClamp, simMeta: { sw: sim.regimeSwitches, rc: sim.regimeCounts, mo: sim.missingObservations, oo: sim.outlierObservations, mv: sim.missingValues, ov: sim.outlierValues } }));
    }
    check('默认值与合成夹具：冻结默认/模型元数据、simulateLatentState 默认 120 步×1s seed=20261224（切换 8、calm/engaged/stressed 35/71/14、缺测 38 维/离群 8 维、首末真值/观测精确）、确定性/种子差异/自定义 30 步 seed=7/JSON 往返/不可变/非法选项回退夹取、caveat 含“不代表真实/ACC-02”', true);
  } catch (err) {
    check('默认值与合成夹具：冻结默认/模型元数据/模拟器/退化', false, String(err.message || err));
  }

  // 2) normalizeLatentObservations
  try {
    const hand = [
      { t: 2, valence: 0.5, arousal: 0.4, load: null, engagement: 0.6 },
      null,
      { t: 0.5, valence: NaN, arousal: Infinity, load: 'x', engagement: undefined },
      { valence: 0.2, arousal: 0.3, load: 0.4, engagement: 0.5 },
      'bad',
      { t: 3, values: [0.1, 0.2, 0.3, 0.4] },
      { t: 2, observations: 1 },
    ];
    const snap = JSON.stringify(hand);
    const norm = normalizeLatentObservations(hand);
    const expectedObs = [
      { t: 0.5, values: [null, null, null, null], present: [], missing: ['valence', 'arousal', 'load', 'engagement'] },
      { t: 1.5, values: [0.2, 0.3, 0.4, 0.5], present: ['valence', 'arousal', 'load', 'engagement'], missing: [] },
      { t: 2, values: [0.5, 0.4, null, 0.6], present: ['valence', 'arousal', 'engagement'], missing: ['load'] },
      { t: 2, values: [null, null, null, null], present: [], missing: ['valence', 'arousal', 'load', 'engagement'] },
      { t: 3, values: [0.1, 0.2, 0.3, 0.4], present: ['valence', 'arousal', 'load', 'engagement'], missing: [] },
    ];
    const okNorm = norm.available === true && norm.schema === 'microx-latent-state-normalized'
      && norm.noAccuracyClaim === true && norm.evidenceLevel === 'synthetic_or_toolchain_only'
      && same(norm.observations, expectedObs) && norm.steps === 5 && norm.skipped === 2 && norm.reordered === 2
      && norm.imputedTimes === 1 && norm.missingValues === 9 && norm.truncated === 0
      && norm.warnings.length === 4 && norm.warnings.some((w) => /非对象/.test(w)) && norm.warnings.some((w) => /默认步长补齐/.test(w))
      && norm.warnings.some((w) => /稳定排序/.test(w)) && JSON.stringify(hand) === snap && !hasBadNum(JSON.stringify(norm));

    const rt = normalizeLatentObservations(norm.observations);
    const okRoundtrip = rt.available === true && rt.steps === 5 && rt.reordered === 0 && rt.imputedTimes === 0
      && rt.missingValues === 9 && rt.skipped === 0
      && same(rt.observations.map((o) => ({ t: o.t, values: o.values })), norm.observations.map((o) => ({ t: o.t, values: o.values })));

    const wrapped = normalizeLatentObservations({ observations: [{ t: 0, valence: 0.1, arousal: 0.2, load: 0.3, engagement: 0.4 }] });
    const wrapped2 = normalizeLatentObservations({ samples: [{ t: 0, values: { valence: 0.1, arousal: 0.2, load: 0.3, engagement: 0.4 } }] });
    const okWrap = wrapped.available === true && wrapped.steps === 1 && wrapped.observations[0].values.join(',') === '0.1,0.2,0.3,0.4'
      && wrapped2.available === true && same(wrapped2.observations, wrapped.observations);

    const trunc = normalizeLatentObservations([
      { t: 0, valence: 0.1 }, { t: 1, valence: 0.2 }, { t: 2, valence: 0.3 },
    ], { maxSteps: 2 });
    const okTrunc = trunc.available === true && trunc.steps === 2 && trunc.truncated === 1
      && trunc.observations.map((o) => o.t).join(',') === '0,1' && trunc.warnings.some((w) => /截断 1 条/.test(w));

    const bad1 = [null, 'x', {}, { foo: 1 }].map((x) => normalizeLatentObservations(x));
    const okBad1 = bad1.every((r) => r.available === false && r.reason === 'invalid-observations' && r.observations.length === 0
      && r.steps === 0 && r.skipped === 0 && Array.isArray(r.warnings));
    const empty = normalizeLatentObservations([]);
    const emptyObj = normalizeLatentObservations({ observations: [] });
    const allBad = normalizeLatentObservations([null, 3, 'x', true]);
    const okBad2 = empty.available === false && empty.reason === 'no-observations'
      && emptyObj.available === false && emptyObj.reason === 'no-observations'
      && allBad.available === false && allBad.reason === 'no-valid-observations' && allBad.skipped === 4;
    if (!(okNorm && okRoundtrip && okWrap && okTrunc && okBad1 && okBad2)) {
      throw new Error(JSON.stringify({ okNorm, okRoundtrip, okWrap, okTrunc, okBad1, okBad2, norm, trunc }));
    }
    check('normalizeLatentObservations：手算样例（2 非对象跳过、t 缺失补齐 1.5、乱序 2 处稳定排序、缺失 9 值、values 数组/包装/截断）与回灌一致；非法/空/无有效观测 reason、不修改入参', true);
  } catch (err) {
    check('normalizeLatentObservations：归一化/排序/计数/退化', false, String(err.message || err));
  }

  // 3) createLatentStateFilter / stepLatentStateFilter
  try {
    const opts = { particleCount: 80, seed: 5 };
    const optsSnap = JSON.stringify(opts);
    const fs0 = createLatentStateFilter(opts);
    const fs0b = createLatentStateFilter({ particleCount: 80, seed: 5 });
    const okCreate = fs0.schema === 'microx-latent-state-filter-state' && fs0.available === true && fs0.particleCount === 80
      && fs0.x.length === 320 && fs0.regimes.length === 80 && fs0.weights.length === 80
      && Array.from(fs0.weights).every((w) => Math.abs(w - 0.0125) < 1e-12)
      && Number.isFinite(fs0.rngState) && fs0.lastT === null && fs0.stepIndex === 0 && fs0.resampleCount === 0
      && fs0.options.particleCount === 80 && fs0.options.seed === 5
      && same(Array.from(fs0.x), Array.from(fs0b.x)) && same(Array.from(fs0.regimes), Array.from(fs0b.regimes)) && fs0.rngState === fs0b.rngState
      && JSON.stringify(opts) === optsSnap && fs0.evidenceLevel === 'synthetic_or_toolchain_only' && fs0.noAccuracyClaim === true;
    const fsDef = createLatentStateFilter(null);
    const fsClamped = createLatentStateFilter({ particleCount: 1, seed: 'x', robustZ: 99, essThreshold: -3 });
    const okCreateOpts = fsDef.particleCount === 300 && fsDef.options.seed === 42
      && fsClamped.particleCount === 50 && fsClamped.options.robustZ === 10 && fsClamped.options.essThreshold === 0.05
      && createLatentStateFilter({ particleCount: 99999 }).particleCount === 2000;

    const s0 = stepLatentStateFilter(fs0, { t: 0, valence: 0.35, arousal: 0.45, load: 0.4, engagement: 0.6 });
    const s1 = stepLatentStateFilter(s0.state, { t: 1, valence: 0.36, arousal: 0.46, load: 0.41, engagement: 0.61 });
    const s2 = stepLatentStateFilter(s1.state, { t: 2, valence: null, arousal: null, load: null, engagement: null });
    const s3 = stepLatentStateFilter(s2.state, { t: 3, valence: 5, arousal: -5, load: 5, engagement: -5 });
    const s4 = stepLatentStateFilter(s3.state, { t: 4, valence: 0.37, arousal: 0.47, load: 0.42, engagement: 0.62 });
    const s0Again = stepLatentStateFilter(fs0, { t: 0, valence: 0.35, arousal: 0.45, load: 0.4, engagement: 0.6 });
    const okS0 = s0.available === true && s0.step.index === 1 && s0.step.t === 0 && s0.step.dt === 1
      && s0.step.observed === true && s0.step.observedStates.join(',') === 'valence,arousal,load,engagement'
      && s0.step.missingStates.length === 0 && s0.step.outlierStates.length === 0
      && s0.step.observedCount === 4 && s0.step.missingCount === 0 && s0.step.outlierCount === 0
      && s0.step.ess === 31.478033 && s0.step.essRatio === 0.393475 && s0.step.resampled === true && s0.step.weightUnderflow === false
      && same(s0.step.regimePosterior, { calm: 0.621063, engaged: 0.373494, stressed: 0.005443 }) && s0.step.mapRegime === 'calm'
      && s0.step.states.valence.mean === 0.353821 && s0.step.states.valence.sd === 0.153371
      && same(s0.step.states.valence.ci50, [0.24147, 0.480765])
      && same(s0.step.states.valence.ci80, [0.103468, 0.515679])
      && same(s0.step.states.valence.ci95, [0.071845, 0.616932])
      && s0.step.states.arousal.mean === 0.433077 && s0.step.states.arousal.sd === 0.108072
      && s0.step.states.load.mean === 0.366195 && s0.step.states.load.sd === 0.163254
      && s0.step.states.engagement.mean === 0.609503 && s0.step.states.engagement.sd === 0.191255
      && stateFinite(s0.step.states) && same(s0, s0Again) && s0.state !== fs0;
    const okS1 = s1.step.index === 2 && s1.step.observed === true && s1.step.ess === 52.634982 && s1.step.essRatio === 0.657937
      && s1.step.resampled === false && s1.step.states.valence.mean === 0.393633 && s1.step.states.valence.sd === 0.123914
      && same(s1.step.states.valence.ci95, [0.101018, 0.612724]) && s1.step.states.arousal.mean === 0.424662
      && s1.step.states.load.mean === 0.372331 && s1.step.states.engagement.mean === 0.6132 && stateFinite(s1.step.states);
    const okS2 = s2.step.index === 3 && s2.step.observed === false && s2.step.missingStates.join(',') === 'valence,arousal,load,engagement'
      && s2.step.missingCount === 4 && s2.step.outlierCount === 0 && s2.step.observedCount === 0
      && s2.step.ess === s1.step.ess && s2.step.resampled === false
      && s2.step.states.valence.mean === 0.385751 && s2.step.states.valence.sd === 0.128945
      && s2.step.states.arousal.mean === 0.427349 && s2.step.states.load.mean === 0.373641 && s2.step.states.engagement.mean === 0.606624
      && stateFinite(s2.step.states);
    const okS3 = s3.step.index === 4 && s3.step.observed === false && s3.step.outlierStates.join(',') === 'valence,arousal,load,engagement'
      && s3.step.outlierCount === 4 && s3.step.missingCount === 0 && s3.step.observedCount === 0
      && s3.step.ess === s2.step.ess && s3.step.states.valence.mean === 0.369551 && s3.step.states.valence.sd === 0.129266
      && s3.step.states.valence.mean > 0 && s3.step.states.valence.mean < 1
      && s3.step.states.arousal.mean === 0.427786 && s3.step.states.load.mean === 0.370025 && s3.step.states.engagement.mean === 0.599422
      && stateFinite(s3.step.states);
    const okS4 = s4.step.index === 5 && s4.step.observed === true && s4.step.ess === 30.804775 && s4.step.resampled === true
      && same(s4.step.regimePosterior, { calm: 0.663771, engaged: 0.302208, stressed: 0.034021 }) && s4.step.mapRegime === 'calm'
      && s4.step.states.valence.mean === 0.370428 && s4.step.states.valence.sd === 0.09372
      && s4.step.states.arousal.mean === 0.414518 && s4.step.states.load.mean === 0.380661 && s4.step.states.engagement.mean === 0.621834
      && stateFinite(s4.step.states) && !hasBadNum(JSON.stringify([s0, s1, s2, s3, s4]));

    // 纯函数：fs0 粒子数组未被任何一步修改
    const okPure = same(Array.from(fs0.x), Array.from(fs0b.x)) && same(Array.from(fs0.regimes), Array.from(fs0b.regimes))
      && same(Array.from(fs0.weights), Array.from(fs0b.weights)) && fs0.lastT === null && fs0.stepIndex === 0
      && s0.state !== fs0 && s1.state !== s0.state && !same(s0.state, s1.state);

    // 无观测（null）步、缺测 + 非有限字段、非法状态
    const fsNullStep = stepLatentStateFilter(fs0, null);
    const okNullStep = fsNullStep.available === true && fsNullStep.step.observed === false
      && fsNullStep.step.missingCount === 4 && fsNullStep.step.t === 0 && fsNullStep.step.dt === 1
      && stateFinite(fsNullStep.step.states);
    const fsNonFinite = stepLatentStateFilter(fs0, { t: 0, valence: Infinity, arousal: NaN, load: 'x', engagement: undefined });
    const okNonFinite = fsNonFinite.available === true && fsNonFinite.step.observed === false && fsNonFinite.step.missingCount === 4
      && same(fsNonFinite.step.states, fsNullStep.step.states) && !hasBadNum(JSON.stringify(fsNonFinite.step));
    const badStates = [null, {}, { ...fs0, schema: 'x' }, { ...fs0, particleCount: 10 }, { ...fs0, x: [1, 2] }, { ...fs0, weights: new Float64Array(80).fill(NaN) }];
    const okBadState = badStates.every((s) => {
      const r = stepLatentStateFilter(s, { t: 0, valence: 0.5 });
      return r.available === false && r.reason === 'invalid-filter-state' && r.state === null && r.step === null && !hasBadNum(JSON.stringify(r));
    });
    const okOverride = stepLatentStateFilter(fs0, { t: 0, valence: 0.35, arousal: 0.45, load: 0.4, engagement: 0.6 }, { robustZ: 3 }).available === true
      && stepLatentStateFilter(fs0, { t: 0, valence: 0.35, arousal: 0.45, load: 0.4, engagement: 0.6 }, { observationSd: { valence: 0.05, arousal: 0.05, load: 0.05, engagement: 0.05 } }).step.states.valence.sd < s0.step.states.valence.sd;

    if (!(okCreate && okCreateOpts && okS0 && okS1 && okS2 && okS3 && okS4 && okPure && okNullStep && okNonFinite && okBadState && okOverride)) {
      throw new Error(JSON.stringify({ okCreate, okCreateOpts, okS0, okS1, okS2, okS3, okS4, okPure, okNullStep, okNonFinite, okBadState, okOverride, s0: s0.step, s1: s1.step, s2: s2.step, s3: s3.step, s4: s4.step }));
    }
    check('createLatentStateFilter/stepLatentStateFilter：初始化 80 粒子权重 1/80 与确定性；手算恒定观测后验 valence 0.353821±0.153371、CI50/80/95；缺测步仅预测（observed:false、ESS 52.634982 不变）；极端越界观测标 outlier 且后验不跳变（0.369551）；重采样/非重采样；不修改入参、确定性、非法状态/非有限观测退化', true);
  } catch (err) {
    check('create/step 粒子滤波：手算后验/缺测/离群/纯函数/退化', false, String(err.message || err));
  }

  // 4) runLatentStateFilter
  try {
    const sim = simulateLatentState({});
    const simSnap = JSON.stringify(sim.observations);
    const opts = { seed: 20261224 };
    const optsSnap = JSON.stringify(opts);
    const fil = runLatentStateFilter(sim.observations, opts);
    const f0 = fil.steps[0];
    const ff = fil.summary.final;
    const okFirst = f0.index === 1 && f0.t === 0 && f0.dt === 1 && f0.observed === true
      && f0.ess === 10.46385 && f0.essRatio === 0.034879 && f0.resampled === true
      && same(f0.regimePosterior, { calm: 0.044223, engaged: 0.039129, stressed: 0.916647 }) && f0.mapRegime === 'stressed'
      && f0.states.valence.mean === -0.505266 && f0.states.valence.sd === 0.104455
      && same(f0.states.valence.ci50, [-0.593537, -0.485459])
      && same(f0.states.valence.ci80, [-0.595461, -0.345536])
      && same(f0.states.valence.ci95, [-0.660779, -0.233428])
      && f0.states.arousal.mean === 0.556384 && f0.states.arousal.sd === 0.149339
      && f0.states.load.mean === 0.89266 && f0.states.load.sd === 0.103921 && f0.states.load.ci95[1] === 1
      && f0.states.engagement.mean === 0.265743 && f0.states.engagement.sd === 0.149701 && stateFinite(f0.states);
    const okFinal = fil.schema === 'microx-latent-state-filter' && fil.available === true
      && fil.evidenceLevel === 'synthetic_or_toolchain_only' && fil.noAccuracyClaim === true && fil.syntheticOnly === false
      && fil.steps.length === 120 && ff.index === 120 && ff.t === 119 && ff.dt === 1 && ff.observed === true
      && ff.ess === 108.349713 && ff.essRatio === 0.361166 && ff.resampled === true && ff.weightUnderflow === false
      && same(ff.regimePosterior, { calm: 0.080167, engaged: 0.027983, stressed: 0.89185 }) && ff.mapRegime === 'stressed'
      && ff.states.valence.mean === -0.094864 && ff.states.valence.sd === 0.07863
      && same(ff.states.valence.ci50, [-0.152895, -0.048883])
      && same(ff.states.valence.ci80, [-0.203825, 0.008649])
      && same(ff.states.valence.ci95, [-0.213692, 0.083394])
      && ff.states.arousal.mean === 0.830052 && ff.states.arousal.sd === 0.091782 && same(ff.states.arousal.ci95, [0.676431, 1])
      && ff.states.load.mean === 0.571739 && ff.states.load.sd === 0.057706
      && ff.states.engagement.mean === 0.4846 && ff.states.engagement.sd === 0.07988 && stateFinite(ff.states);
    const okSummary = same({ ...fil.summary, final: undefined }, {
      steps: 120, t: 119, observedSteps: 120, missingOnlySteps: 0, outlierObservationCount: 8,
      resampledSteps: 71, resampleRate: 0.591667, meanEss: 139.248283, minEss: 10.46385, mapRegime: 'stressed', final: undefined,
    })
      && same(fil.normalization, { steps: 120, skipped: 0, reordered: 0, imputedTimes: 0, missingValues: 38, truncated: 0 })
      && fil.warnings.length === 0
      && same(fil.options, {
        particleCount: 300, essThreshold: 0.5, robustZ: 5, defaultDt: 1, seed: 20261224, initSd: 0.16,
        observationSd: { valence: 0.2, arousal: 0.16, load: 0.18, engagement: 0.2 },
        coverageTolerance: { ci50: 0.08, ci80: 0.06, ci95: 0.04 },
      })
      && /不代表真实/.test(fil.caveat) && /ACC-02/.test(fil.caveat)
      && fil.steps.every((s) => stateFinite(s.states) && s.ess >= 1 && s.ess <= 300.000001 && s.essRatio >= 0 && s.essRatio <= 1
        && s.regimePosterior && ['calm', 'engaged', 'stressed'].includes(s.mapRegime))
      && fil.steps.filter((s) => s.outlierCount > 0).length === 8
      && JSON.stringify(sim.observations) === simSnap && JSON.stringify(opts) === optsSnap && !hasBadNum(JSON.stringify(fil));

    // 确定性 / 种子差异 / normalize 输出回灌等价
    const filAgain = runLatentStateFilter(sim.observations, { seed: 20261224 });
    const filSeed2 = runLatentStateFilter(sim.observations, { seed: 20261223 });
    const norm = normalizeLatentObservations(sim.observations);
    const filNorm = runLatentStateFilter(norm.observations, { seed: 20261224 });
    const okDet = same(fil, filAgain) && !same(fil.steps, filSeed2.steps)
      && same(fil.steps, filNorm.steps) && same(fil.summary, filNorm.summary)
      && same(JSON.parse(JSON.stringify(fil)), fil);

    // 缺测 + 离群混合序列：只预测、不崩、有限
    const mixed = runLatentStateFilter([
      { t: 0, valence: 0.35, arousal: 0.45, load: 0.4, engagement: 0.6 },
      { t: 1, valence: null, arousal: null, load: null, engagement: null },
      { t: 2, valence: 5, arousal: -5, load: 5, engagement: -5 },
      { t: 3, valence: 0.3, arousal: 0.4, load: 0.35, engagement: 0.55 },
    ], { seed: 5, particleCount: 80 });
    const okMixed = mixed.available === true && mixed.steps.length === 4
      && mixed.steps[1].observed === false && mixed.steps[1].missingStates.length === 4
      && mixed.steps[2].observed === false && mixed.steps[2].outlierStates.length === 4 && mixed.steps[2].outlierCount === 4
      && mixed.steps[3].observed === true && mixed.steps.every((s) => stateFinite(s.states))
      && mixed.summary.missingOnlySteps === 2 && mixed.summary.outlierObservationCount === 4
      && !hasBadNum(JSON.stringify(mixed));

    // 退化
    const degNull = runLatentStateFilter(null);
    const degEmpty = runLatentStateFilter([]);
    const degEmptyObj = runLatentStateFilter({ observations: [] });
    const degBad = runLatentStateFilter([null, 3, 'x']);
    const okDeg = degNull.available === false && degNull.reason === 'invalid-observations' && degNull.steps.length === 0 && degNull.summary === null && degNull.caveat
      && degEmptyObj.available === false && degEmptyObj.reason === 'no-observations' && degEmptyObj.steps.length === 0 && degEmptyObj.summary === null
      && degEmpty.available === false && degEmpty.reason === 'no-observations' && degEmpty.steps.length === 0 && degEmpty.summary === null
      && degBad.available === false && degBad.reason === 'no-valid-observations' && degBad.steps.length === 0 && degBad.summary === null
      && [degNull, degEmpty, degEmptyObj, degBad].every((r) => r.schema === 'microx-latent-state-filter' && r.noAccuracyClaim === true
        && r.options && r.options.particleCount === 300 && /ACC-02/.test(r.caveat) && !hasBadNum(JSON.stringify(r)));

    if (!(okFirst && okFinal && okSummary && okDet && okMixed && okDeg)) {
      throw new Error(JSON.stringify({ okFirst, okFinal, okSummary, okDet, okMixed, okDeg, ff, f0, summary: { ...fil.summary, final: undefined } }));
    }
    check('runLatentStateFilter：默认合成序列手算首步（valence -0.505266±0.104455、CI95 [-0.660779,-0.233428]、ESS 10.46385）与终态（-0.094864±0.07863、arousal 0.830052±0.091782、load 0.571739、engagement 0.4846、ESS 108.349713）；120 步、重采样 71（0.591667）、平均 ESS 139.248283、离群 8 步/观测 8 维；normalize 输出回灌等价、确定性/种子差异、缺测+离群混合不崩、空/全非法退化 reason', true);
  } catch (err) {
    check('runLatentStateFilter：手算首末后验/诊断/回灌/混合观测/退化', false, String(err.message || err));
  }

  // 5) scoreLatentStateFilter / evaluateLatentStateFilter
  try {
    const ev = evaluateLatentStateFilter({});
    const cov = ev.coverage;
    const okEv = ev.available === true && ev.schema === 'microx-latent-state-evaluation'
      && ev.syntheticOnly === true && ev.noAccuracyClaim === true && ev.evidenceLevel === 'synthetic_only'
      && ev.trials === 5 && ev.trialsCompleted === 5 && ev.failedTrials === 0 && ev.steps === 120 && ev.dt === 1 && ev.seed === 20261224
      && ev.particleCount === 300 && ev.missingRate === 0.08 && ev.outlierRate === 0.02 && ev.calibrationOk === true
      && cov.overall.ci50.nominal === 0.5 && cov.overall.ci50.empirical === 0.48625 && cov.overall.ci50.gap === -0.01375
      && cov.overall.ci50.withinTolerance === true && cov.overall.ci50.tolerance === 0.08 && cov.overall.ci50.hits === 1167 && cov.overall.ci50.total === 2400
      && cov.overall.ci80.nominal === 0.8 && cov.overall.ci80.empirical === 0.7825 && cov.overall.ci80.gap === -0.0175
      && cov.overall.ci80.withinTolerance === true && cov.overall.ci80.tolerance === 0.06 && cov.overall.ci80.hits === 1878 && cov.overall.ci80.total === 2400
      && cov.overall.ci95.nominal === 0.95 && cov.overall.ci95.empirical === 0.928333 && cov.overall.ci95.gap === -0.021667
      && cov.overall.ci95.withinTolerance === true && cov.overall.ci95.tolerance === 0.04 && cov.overall.ci95.hits === 2228 && cov.overall.ci95.total === 2400
      && cov.byState.valence.ci50.empirical === 0.488333 && cov.byState.valence.ci80.empirical === 0.793333 && cov.byState.valence.ci95.empirical === 0.943333
      && cov.byState.arousal.ci50.empirical === 0.445 && cov.byState.arousal.ci80.empirical === 0.765 && cov.byState.arousal.ci95.empirical === 0.928333
      && cov.byState.load.ci50.empirical === 0.511667 && cov.byState.load.ci80.empirical === 0.778333 && cov.byState.load.ci95.empirical === 0.906667
      && cov.byState.engagement.ci50.empirical === 0.5 && cov.byState.engagement.ci80.empirical === 0.793333 && cov.byState.engagement.ci95.empirical === 0.935
      && ev.accuracy.overall.mae === 0.07339 && ev.accuracy.overall.rmse === 0.093917 && ev.accuracy.overall.meanPosteriorSd === 0.087217 && ev.accuracy.overall.n === 2400
      && ev.accuracy.byState.valence.mae === 0.076851 && ev.accuracy.byState.valence.rmse === 0.096633 && ev.accuracy.byState.valence.bias === -0.009956
      && ev.accuracy.byState.arousal.mae === 0.084077 && ev.accuracy.byState.load.mae === 0.063832 && ev.accuracy.byState.engagement.mae === 0.068799
      && ev.accuracy.byState.valence.n === 600 && ev.accuracy.byState.valence.meanPosteriorSd > 0
      && ev.regime.accuracy === 0.603333 && ev.regime.posteriorMassMean === 0.531323 && ev.regime.correct === 362 && ev.regime.total === 600
      && same(ev.diagnostics, { meanEss: 137.056575, resampleRate: 0.608333, missingOnlySteps: 0, outlierObservations: 44, totalSteps: 600 })
      && ev.trialsSummary.length === 5 && same(ev.trialsSummary[0], {
        trial: 1, seed: 20261224, available: true, steps: 120, coverage95: 0.95, coverage80: 0.816667, coverage50: 0.504167, mae: 0.070069, regimeAccuracy: 0.5,
      })
      && same(ev.tolerances, { ci50: 0.08, ci80: 0.06, ci95: 0.04 })
      && same(ev.options, {
        trials: 5, steps: 120, dt: 1, seed: 20261224, particleCount: 300, missingRate: 0.08, outlierRate: 0.02,
        essThreshold: 0.5, robustZ: 5, observationSd: { valence: 0.2, arousal: 0.16, load: 0.18, engagement: 0.2 },
      })
      && /不代表真实/.test(ev.caveat) && /ACC-02/.test(ev.caveat) && !hasBadNum(JSON.stringify(ev));

    const ev7a = evaluateLatentStateFilter({ trials: 2, steps: 30, particleCount: 150, seed: 7, missingRate: 0.1, outlierRate: 0.03 });
    const ev7b = evaluateLatentStateFilter({ trials: 2, steps: 30, particleCount: 150, seed: 7, missingRate: 0.1, outlierRate: 0.03 });
    const okEv7 = ev7a.available === true && ev7a.trialsCompleted === 2 && ev7a.seed === 7 && ev7a.steps === 30 && ev7a.particleCount === 150
      && ev7a.missingRate === 0.1 && ev7a.outlierRate === 0.03 && ev7a.calibrationOk === true
      && ev7a.coverage.overall.ci50.empirical === 0.508333 && ev7a.coverage.overall.ci50.hits === 122 && ev7a.coverage.overall.ci50.total === 240
      && ev7a.coverage.overall.ci80.empirical === 0.804167 && ev7a.coverage.overall.ci80.hits === 193
      && ev7a.coverage.overall.ci95.empirical === 0.933333 && ev7a.coverage.overall.ci95.hits === 224
      && ev7a.coverage.byState.valence.ci95.empirical === 0.916667 && ev7a.coverage.byState.arousal.ci95.empirical === 0.933333
      && ev7a.coverage.byState.load.ci95.empirical === 1 && ev7a.coverage.byState.engagement.ci95.empirical === 0.883333
      && ev7a.accuracy.overall.mae === 0.068464 && ev7a.accuracy.overall.rmse === 0.091037 && ev7a.accuracy.overall.meanPosteriorSd === 0.083508 && ev7a.accuracy.overall.n === 240
      && ev7a.regime.accuracy === 0.9 && ev7a.regime.posteriorMassMean === 0.778902 && ev7a.regime.correct === 54 && ev7a.regime.total === 60
      && same(ev7a.diagnostics, { meanEss: 72.725229, resampleRate: 0.516667, missingOnlySteps: 0, outlierObservations: 4, totalSteps: 60 })
      && same(ev7a.trialsSummary, [
        { trial: 1, seed: 7, available: true, steps: 30, coverage95: 0.925, coverage80: 0.808333, coverage50: 0.525, mae: 0.069429, regimeAccuracy: 0.8 },
        { trial: 2, seed: 104736, available: true, steps: 30, coverage95: 0.941667, coverage80: 0.8, coverage50: 0.491667, mae: 0.067499, regimeAccuracy: 1 },
      ])
      && ev7a.options.particleCount === 150 && ev7a.options.missingRate === 0.1 && ev7a.options.outlierRate === 0.03
      && same(ev7a, ev7b) && !same(ev7a.coverage, ev.coverage) && same(JSON.parse(JSON.stringify(ev7a)), ev7a) && !hasBadNum(JSON.stringify(ev7a));

    // 单次评分：手工统计覆盖率 + 与 ev7a 第 1 次试验一致 + 退化
    const sim7 = simulateLatentState({ steps: 30, seed: 7, missingRate: 0.1, outlierRate: 0.03 });
    const fil7 = runLatentStateFilter(sim7.observations, { seed: 7, particleCount: 150 });
    const sc7 = scoreLatentStateFilter(fil7, sim7);
    let manualHits95 = 0;
    let manualTotal = 0;
    const names = ['valence', 'arousal', 'load', 'engagement'];
    for (let i = 0; i < fil7.steps.length; i++) {
      for (let j = 0; j < 4; j++) {
        const lo = fil7.steps[i].states[names[j]].ci95[0];
        const hi = fil7.steps[i].states[names[j]].ci95[1];
        const tv = sim7.truth[i].values[j];
        manualTotal += 1;
        if (tv >= lo && tv <= hi) manualHits95 += 1;
      }
    }
    const okScore = sc7.available === true && sc7.schema === 'microx-latent-state-score'
      && sc7.stepsMatched === 30 && sc7.coverage.overall.ci95.total === 120 && sc7.coverage.overall.ci95.total === manualTotal
      && sc7.coverage.overall.ci95.hits === manualHits95 && manualHits95 === 111
      && sc7.coverage.overall.ci95.empirical === 0.925 && sc7.calibrationOk === true
      && ev7a.trialsSummary[0].coverage95 === sc7.coverage.overall.ci95.empirical
      && sc7.accuracy.overall.n === 120 && sc7.regime.total === 30 && sc7.regime.accuracy === 0.8
      && sc7.accuracy.overall.mae === 0.069429 && sc7.noAccuracyClaim === true && !hasBadNum(JSON.stringify(sc7));

    const badScore = [
      [scoreLatentStateFilter(null, sim7), 'invalid-filter-result'],
      [scoreLatentStateFilter(fil7, null), 'invalid-simulation'],
      [scoreLatentStateFilter({ ...fil7, steps: [] }, sim7), 'no-aligned-steps'],
      [scoreLatentStateFilter(fil7, { ...sim7, truth: [] }), 'no-aligned-steps'],
      [scoreLatentStateFilter(fil7, { ...sim7, truth: sim7.truth.map((r) => ({ ...r, values: [NaN, NaN, NaN, NaN] })) }), 'no-aligned-steps'],
    ];
    const okBadScore = badScore.every(([r, reason]) => r.available === false && r.reason === reason && r.schema === 'microx-latent-state-score'
      && r.noAccuracyClaim === true && !hasBadNum(JSON.stringify(r)));

    const evNull = evaluateLatentStateFilter(null);
    const evFallback = evaluateLatentStateFilter({ trials: 0, steps: -1, particleCount: 1, seed: 'x', dt: NaN, missingRate: 5, outlierRate: -1 });
    const okFallbackEv = evNull.available === true && evNull.trials === 5 && evNull.steps === 120
      && same(evNull.coverage, ev.coverage) && same(evNull.accuracy, ev.accuracy) && same(evNull.regime, ev.regime)
      && evFallback.available === true && evFallback.trials === 1 && evFallback.steps === 5 && evFallback.particleCount === 50
      && evFallback.seed === 20261224 && evFallback.dt === 1 && evFallback.missingRate === 0.95 && evFallback.outlierRate === 0
      && evFallback.trialsCompleted === 1 && evFallback.coverage.overall.ci95.total === 20 && !hasBadNum(JSON.stringify(evFallback));

    if (!(okEv && okEv7 && okScore && okBadScore && okFallbackEv)) {
      throw new Error(JSON.stringify({ okEv, okEv7, okScore, okBadScore, okFallbackEv, sc7, ev7: { cov: ev7a.coverage.overall, diag: ev7a.diagnostics }, fallback: { trials: evFallback.trials, steps: evFallback.steps, seed: evFallback.seed, dt: evFallback.dt, mr: evFallback.missingRate, or: evFallback.outlierRate } }));
    }
    check('scoreLatentStateFilter/evaluateLatentStateFilter：默认 5×120×300 合成校准覆盖率 CI50 0.48625/CI80 0.7825/CI95 0.928333 均在容差内（calibrationOk）、MAE 0.07339/meanPosteriorSd 0.087217、机制准确率 0.603333、诊断与确定性；自定义 2×30×150 seed=7（覆盖率 0.508333/0.804167/0.933333、机制 0.9）；单次评分手算覆盖 111/120=0.925 且与评估第 1 次试验一致；非法评分/选项回退夹取', true);
  } catch (err) {
    check('评分与合成校准评估：覆盖率/误差/机制/确定性与退化', false, String(err.message || err));
  }

  // 6) buildLatentStateFields
  try {
    const sim = simulateLatentState({});
    const fil = runLatentStateFilter(sim.observations, { seed: 20261224 });
    const filSnap = JSON.stringify(fil);
    const fields = buildLatentStateFields(fil);
    const okFields = fields.available === true && fields.schema === 'microx-latent-state-fields'
      && fields.evidenceLevel === 'synthetic_or_toolchain_only' && fields.noAccuracyClaim === true && fields.syntheticOnly === false
      && fields.t === 119 && fields.steps === 120 && fields.mapRegime === 'stressed'
      && same(fields.regimePosterior, { calm: 0.080167, engaged: 0.027983, stressed: 0.89185 })
      && same(fields.states.valence, {
        mean: -0.094864, sd: 0.07863, q05: -0.211369, q50: -0.102877, q95: 0.054851,
        ci50: [-0.152895, -0.048883], ci80: [-0.203825, 0.008649], ci95: [-0.213692, 0.083394],
      })
      && same(fields.states.arousal.ci95, [0.676431, 1]) && fields.states.arousal.mean === 0.830052
      && fields.states.load.mean === 0.571739 && fields.states.engagement.mean === 0.4846
      && same(fields.uncertainty, { meanSd: 0.077, maxSd: 0.091782, ess: 108.349713, essRatio: 0.361166, resampled: true })
      && same(fields.timescalesSec, { valence: 18, arousal: 6, load: 36, engagement: 26 })
      && !Object.prototype.hasOwnProperty.call(fields, 'steps_')
      && /不代表真实/.test(fields.caveat) && /ACC-02/.test(fields.caveat)
      && same(fields, buildLatentStateFields(fil)) && same(JSON.parse(JSON.stringify(fields)), fields)
      && JSON.stringify(fil) === filSnap && !hasBadNum(JSON.stringify(fields));
    const fieldsSyn = buildLatentStateFields(fil, { syntheticOnly: true });
    const okSyn = fieldsSyn.available === true && fieldsSyn.syntheticOnly === true && fieldsSyn.t === fields.t;
    const degNull = buildLatentStateFields(null);
    const degEmpty = buildLatentStateFields(runLatentStateFilter([]));
    const degFake = buildLatentStateFields({ available: true, summary: { steps: 1, final: { t: 0, states: {}, regimePosterior: {}, mapRegime: 'calm', ess: 1, essRatio: 1, resampled: false } } });
    const okDeg = degNull.available === false && degNull.reason === 'no-final-state'
      && degEmpty.available === false && degEmpty.reason === 'no-observations'
      && degFake.available === false && degFake.reason === 'invalid-final-state'
      && [degNull, degEmpty, degFake].every((r) => r.schema === 'microx-latent-state-fields' && r.noAccuracyClaim === true && /ACC-02/.test(r.caveat) && !hasBadNum(JSON.stringify(r)));
    if (!(okFields && okSyn && okDeg)) throw new Error(JSON.stringify({ okFields, okSyn, okDeg, fields }));
    check('buildLatentStateFields：紧凑可选报告/JSON 字段（t=119、4 状态 mean/sd/CI50/80/95、机制后验、uncertainty meanSd 0.077/maxSd 0.091782/ESS、timescalesSec）；syntheticOnly 选项；null/空观测/非法最终状态 reason 且不修改入参', true);
  } catch (err) {
    check('buildLatentStateFields：字段/退化/不可变', false, String(err.message || err));
  }

  // 7) CLI
  try {
    const simDefault = simulateLatentState({});
    const files = {
      obs: writeJson('observations.json', simDefault.observations),
      obsObj: writeJson('obs-obj.json', { observations: simDefault.observations.slice(0, 5) }),
      obsSamples: writeJson('obs-samples.json', { samples: simDefault.observations.slice(0, 3) }),
      empty: writeJson('empty.json', []),
      nullJson: writeFile('null.json', 'null'),
      strJson: writeFile('str.json', '"x"'),
      numJson: writeFile('num.json', '42'),
      objNoObs: writeJson('obj-no-obs.json', { foo: 1 }),
      badItems: writeJson('bad-items.json', [null, 3, 'x', true]),
      badJson: writeFile('bad.json', '{oops'),
      blocker: writeFile('blocker', 'x'),
    };
    const missing = path.join(tmp, 'missing.json');
    const simOut = path.join(tmp, 'sim.json');
    const rs = run(['simulate', '--steps', '30', '--seed', '7', '--particles', '150', '--out', simOut]);
    const js = rs.status === 0 ? JSON.parse(rs.stdout) : null;
    const sim7 = simulateLatentState({ steps: 30, seed: 7 });
    const fil7 = runLatentStateFilter(sim7.observations, { seed: 7, particleCount: 150 });
    const okSimCli = rs.status === 0 && js && js.available === true && js.schema === 'microx-latent-state-synthetic'
      && js.tool === 'scripts/latent_state_eval.mjs' && typeof js.appVersion === 'string' && js.appVersion.length > 0
      && typeof js.generatedAt === 'string' && !Number.isNaN(Date.parse(js.generatedAt))
      && same(js.source, { kind: 'synthetic' })
      && same(js.options, { steps: 30, dt: 1, seed: 7, missingRate: 0.08, outlierRate: 0.02, particleCount: 150 })
      && js.steps === 30 && js.seed === 7 && js.regimeSwitches === 5 && same(js.regimeCounts, { calm: 16, engaged: 3, stressed: 11 })
      && js.missingValues === 9 && js.outlierValues === 2
      && same(js.truth, sim7.truth) && same(js.observations, sim7.observations)
      && same(js.filter.steps, fil7.steps) && same(js.filter.summary, fil7.summary)
      && js.evaluation.available === true && js.evaluation.stepsMatched === 30
      && js.evaluation.coverage.overall.ci95.empirical === 0.866667 && js.evaluation.coverage.overall.ci95.hits === 104
      && js.evaluation.coverage.overall.ci95.total === 120 && js.evaluation.coverage.overall.ci95.withinTolerance === false
      && js.evaluation.calibrationOk === false && /ACC-02/.test(js.caveat) && /不代表真实/.test(js.caveat)
      && rs.stdout === fs.readFileSync(simOut, 'utf8') && /多尺度潜状态模拟\+滤波/.test(rs.stderr)
      && /覆盖率 50%=/.test(rs.stderr) && /校准=超容差/.test(rs.stderr)
      && /不代表真实/.test(rs.stderr) && /ACC-02/.test(rs.stderr) && !hasBadNum(rs.stdout);

    const simAutoOut = path.join(tmp, 'sim-auto.json');
    const rsa = run(['simulate', '--out', simAutoOut]);
    const jsa = rsa.status === 0 ? JSON.parse(rsa.stdout) : null;
    const okSimAuto = rsa.status === 0 && jsa && jsa.available === true
      && same(jsa.options, { steps: 120, dt: 1, seed: 20261224, missingRate: 0.08, outlierRate: 0.02, particleCount: 300 })
      && jsa.steps === 120 && jsa.regimeSwitches === 8 && same(jsa.truth, simDefault.truth) && same(jsa.observations, simDefault.observations)
      && same(jsa.filter.summary, runLatentStateFilter(simDefault.observations, { seed: 20261224 }).summary)
      && jsa.evaluation.coverage.overall.ci50.empirical === 0.504167
      && jsa.evaluation.coverage.overall.ci80.empirical === 0.816667
      && jsa.evaluation.coverage.overall.ci95.empirical === 0.95 && jsa.evaluation.calibrationOk === true
      && rsa.stdout === fs.readFileSync(simAutoOut, 'utf8') && /校准=容差内/.test(rsa.stderr) && /机制切换 8/.test(rsa.stderr);

    const filterOut = path.join(tmp, 'filter.json');
    const rf = run(['filter', files.obsObj, '--seed', '7', '--particles', '150', '--out', filterOut]);
    const jf = rf.status === 0 ? JSON.parse(rf.stdout) : null;
    const fExpected = runLatentStateFilter(simDefault.observations.slice(0, 5), { seed: 7, particleCount: 150 });
    const okFilterCli = rf.status === 0 && jf && jf.available === true && jf.schema === 'microx-latent-state-filter'
      && jf.tool === 'scripts/latent_state_eval.mjs' && jf.source.file === 'obs-obj.json'
      && same(jf.options, { seed: 7, particleCount: 150 }) && jf.steps.length === 5
      && same(jf.steps, fExpected.steps) && same(jf.summary, fExpected.summary)
      && same(jf.normalization, { steps: 5, skipped: 0, reordered: 0, imputedTimes: 0, missingValues: 2, truncated: 0 })
      && /多尺度潜状态粒子滤波（观测 5 步/.test(rf.stderr) && /终态后验 valence=/.test(rf.stderr)
      && /不代表真实/.test(rf.stderr) && /ACC-02/.test(rf.stderr)
      && rf.stdout === fs.readFileSync(filterOut, 'utf8') && !hasBadNum(rf.stdout);

    const rfSamples = run(['filter', files.obsSamples]);
    const jfs = rfSamples.status === 0 ? JSON.parse(rfSamples.stdout) : null;
    const okFilterSamples = rfSamples.status === 0 && jfs && jfs.available === true && jfs.steps.length === 3
      && jfs.source.file === 'obs-samples.json' && same(jfs.options, { seed: 42, particleCount: 300 })
      && same(jfs.steps, runLatentStateFilter(simDefault.observations.slice(0, 3), { seed: 42 }).steps);

    const evalOut = path.join(tmp, 'eval.json');
    const re = run(['eval', '--trials', '2', '--steps', '30', '--seed', '7', '--particles', '150', '--missing-rate', '0.1', '--outlier-rate', '0.03', '--out', evalOut]);
    const je = re.status === 0 ? JSON.parse(re.stdout) : null;
    const evExpected = evaluateLatentStateFilter({ trials: 2, steps: 30, seed: 7, particleCount: 150, missingRate: 0.1, outlierRate: 0.03 });
    const okEvalCli = re.status === 0 && je && je.available === true && je.schema === 'microx-latent-state-evaluation'
      && je.tool === 'scripts/latent_state_eval.mjs' && same(je.source, { kind: 'synthetic' })
      && same(je.options, { trials: 2, steps: 30, dt: 1, seed: 7, missingRate: 0.1, outlierRate: 0.03, particleCount: 150 })
      && je.trialsCompleted === 2 && je.seed === 7 && je.steps === 30 && je.particleCount === 150
      && same(je.coverage, evExpected.coverage) && same(je.accuracy, evExpected.accuracy)
      && same(je.regime, evExpected.regime) && same(je.diagnostics, evExpected.diagnostics)
      && same(je.trialsSummary, evExpected.trialsSummary) && je.calibrationOk === evExpected.calibrationOk
      && je.calibrationOk === true && je.coverage.overall.ci95.empirical === 0.933333
      && /多尺度潜状态粒子滤波评估（合成 2\/2 次/.test(re.stderr) && /校准=容差内/.test(re.stderr)
      && /不代表真实/.test(re.stderr) && /ACC-02/.test(re.stderr)
      && re.stdout === fs.readFileSync(evalOut, 'utf8') && /ACC-02/.test(je.caveat) && /不代表真实/.test(je.caveat) && !hasBadNum(re.stdout);

    // 退化：exit 0 + available:false + reason + stderr 明示
    const degCases = [
      [['filter', files.empty], 'microx-latent-state-filter', 'no-observations', /不可用（no-observations）/],
      [['filter', files.badItems], 'microx-latent-state-filter', 'no-valid-observations', /不可用（no-valid-observations）/],
    ];
    const degResults = degCases.map(([args, schema, reason, stderrRe]) => {
      const r = run(args);
      const j = r.status === 0 ? JSON.parse(r.stdout) : null;
      return {
        ok: r.status === 0 && j && j.available === false && j.reason === reason && j.schema === schema
          && Array.isArray(j.steps) && j.steps.length === 0 && j.summary === null
          && typeof j.caveat === 'string' && /不代表真实/.test(j.caveat) && /ACC-02/.test(j.caveat)
          && typeof j.options === 'object' && stderrRe.test(r.stderr) && /不代表真实/.test(r.stderr) && /ACC-02/.test(r.stderr) && !hasBadNum(r.stdout),
        info: { args, status: r.status, out: r.stdout.slice(0, 100), err: r.stderr.slice(0, 160) },
      };
    });
    const okDegCli = degResults.every((x) => x.ok);

    const invalidCases = [
      [], ['bogus'], ['--helpx'],
      ['simulate', 'extra'], ['simulate', '--bogus'], ['simulate', '--steps'], ['simulate', '--steps', '4'], ['simulate', '--steps', '2001'],
      ['simulate', '--steps', '10.5'], ['simulate', '--dt', '0.05'], ['simulate', '--dt', '10.1'], ['simulate', '--dt', 'abc'],
      ['simulate', '--seed', 'abc'], ['simulate', '--seed', '1.5'], ['simulate', '--seed', '2147483648'],
      ['simulate', '--missing-rate', '-0.1'], ['simulate', '--missing-rate', '0.96'], ['simulate', '--outlier-rate', '-0.1'], ['simulate', '--outlier-rate', '0.51'],
      ['simulate', '--particles', '49'], ['simulate', '--particles', '2001'], ['simulate', '--particles', 'abc'], ['simulate', '--trials', '2'],
      ['simulate', '--steps', '5', '--steps', '6'], ['simulate', '--out'], ['simulate', '--out', path.join(files.blocker, 'out.json')], ['simulate', '--out', tmp],
      ['filter'], ['filter', files.obs, files.obsObj], ['filter', files.obs, '--bogus'], ['filter', files.obs, '--steps', '5'],
      ['filter', files.obs, '--seed', 'abc'], ['filter', files.obs, '--particles', '49'], ['filter', files.obs, '--out'],
      ['filter', missing], ['filter', files.badJson], ['filter', files.nullJson], ['filter', files.strJson], ['filter', files.numJson],
      ['filter', files.objNoObs], ['filter', files.obs, '--out', tmp],
      ['eval', 'extra'], ['eval', '--bogus'], ['eval', '--trials', '0'], ['eval', '--trials', '51'], ['eval', '--trials', 'abc'],
      ['eval', '--steps', '4'], ['eval', '--steps', '2001'], ['eval', '--dt', '0.05'], ['eval', '--dt', 'abc'], ['eval', '--seed', 'abc'],
      ['eval', '--missing-rate', '1.5'], ['eval', '--outlier-rate', '2'], ['eval', '--particles', '2001'], ['eval', '--out'],
      ['eval', '--out', path.join(files.blocker, 'out.json')], ['eval', '--out', tmp],
    ];
    const badResults = invalidCases.map((args) => {
      const r = run(args);
      return { status: r.status, out: r.stdout, err: r.stderr, args };
    });
    const badIdx = badResults.map((r, i) => (r.status === 2 && r.out === '' && r.err.length > 0 && /用法：/.test(r.err) && /退出码/.test(r.err) ? -1 : i)).filter((i) => i >= 0);
    const okInvalid = badIdx.length === 0;
    const rHelp = run(['--help']);
    const rHelp2 = run(['simulate', '--help']);
    const rHelp3 = run(['filter', '-h']);
    const rHelp4 = run(['eval', '-h']);
    const okHelp = rHelp.status === 0 && rHelp2.status === 0 && rHelp3.status === 0 && rHelp4.status === 0
      && rHelp.stderr === '' && rHelp2.stderr === '' && rHelp3.stderr === '' && rHelp4.stderr === ''
      && rHelp.stdout === rHelp2.stdout && rHelp.stdout === rHelp3.stdout && rHelp.stdout === rHelp4.stdout
      && /多尺度潜状态粒子滤波离线工具/.test(rHelp.stdout) && /simulate \[--steps/.test(rHelp.stdout)
      && /filter observations\.json/.test(rHelp.stdout) && /eval \[--trials/.test(rHelp.stdout)
      && /退出码/.test(rHelp.stdout) && /ACC-02/.test(rHelp.stdout);

    if (!(okSimCli && okSimAuto && okFilterCli && okFilterSamples && okEvalCli && okDegCli && okInvalid && okHelp)) {
      throw new Error(JSON.stringify({
        okSimCli, okSimAuto, okFilterCli, okFilterSamples, okEvalCli, okDegCli, okInvalid, okHelp,
        badIdx: badIdx.map((i) => ({ i, args: invalidCases[i], r: { status: badResults[i].status, out: badResults[i].out.slice(0, 60), err: badResults[i].err.slice(0, 160) } })),
        deg: degResults.filter((x) => !x.ok).map((x) => x.info),
      }));
    }
    check('CLI latent_state_eval.mjs：simulate/filter/eval 正向（--out 与 stdout 逐字节一致、模块对照、默认与自定义选项、stderr 摘要与边界声明）；filter 退化 2 类 exit 0 + available:false/reason；57 类参数/文件/JSON/结构/写入非法 exit 2 + stdout 空 + 用法/退出码；--help/-h exit 0', true);
  } catch (err) {
    check('CLI latent_state_eval.mjs：正向/退化/非法与 --help', false, String(err.message || err));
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
    const scriptText = read('scripts/latent_state_eval.mjs');
    const api = read('docs/API.md');
    const symbols = [
      'LATENT_STATE_DEFAULTS', 'LATENT_STATE_MODEL', 'normalizeLatentObservations', 'createLatentStateFilter',
      'stepLatentStateFilter', 'runLatentStateFilter', 'scoreLatentStateFilter', 'simulateLatentState',
      'evaluateLatentStateFilter', 'buildLatentStateFields',
    ];
    const idxRe = /export\s*\{([^}]*)\}\s*from\s*'\.\/latent-state\.js';/.exec(idx);
    const idxSyms = idxRe ? idxRe[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
    const apiRow = (api.split(/\r?\n/).find((l) => /\|\s*`assets\/js\/latent-state\.js`\s*\|/.test(l)) || '');
    const idxCount = (idx.match(/export\s*\{/g) || []).length;
    const wiringOk = !!idxRe && idxSyms.length === symbols.length && symbols.every((s) => idxSyms.includes(s))
      && /'\.\/assets\/js\/latent-state\.js'/.test(sw)
      && pkg.scripts['latent:eval'] === 'node scripts/latent_state_eval.mjs' && fs.existsSync(SCRIPT)
      && /runNode\('latent_state_tools\.mjs'\)/.test(runAll)
      && /summary\.push\(\['latent_state_tools\.mjs', latentStateToolsCode\]\)/.test(runAll)
      && /node tests\/latent_state_tools\.mjs/.test(ci) && /Multi-scale latent state particle filter/.test(ci)
      && /'latent:eval':\s*'node scripts\/latent_state_eval\.mjs'/.test(ciCov)
      && /nodeTests\.includes\('latent_state_tools\.mjs'\)/.test(ciCov)
      && /node tests\/latent_state_tools\.mjs/.test(ciCov)
      && /from '\.\.\/assets\/js\/latent-state\.js'/.test(scriptText)
      && ['simulateLatentState', 'runLatentStateFilter', 'scoreLatentStateFilter', 'evaluateLatentStateFilter'].every((s) => scriptText.includes(s))
      && /'simulate'/.test(scriptText) && /'filter'/.test(scriptText) && /'eval'/.test(scriptText)
      && /process\.exit\(2\)/.test(scriptText) && /writeSync\(1,/.test(scriptText)
      && apiRow.length > 0 && symbols.every((s) => apiRow.includes(s))
      && /## 多尺度潜状态粒子滤波 CLI（`scripts\/latent_state_eval\.mjs`）/.test(api)
      && /node scripts\/latent_state_eval\.mjs simulate/.test(api) && /node scripts\/latent_state_eval\.mjs filter/.test(api)
      && /node scripts\/latent_state_eval\.mjs eval/.test(api) && /ACC-02/.test(apiRow);
    if (!wiringOk) {
      throw new Error(JSON.stringify({
        idxRe: !!idxRe, idxSyms, idxCount, sw: /latent-state\.js/.test(sw), pkg: pkg.scripts['latent:eval'],
        runAll: /latent_state_tools/.test(runAll), ci: /latent_state_tools/.test(ci), stepName: /Multi-scale latent state particle filter/.test(ci),
        ciCovMap: /'latent:eval':\s*'node scripts\/latent_state_eval\.mjs'/.test(ciCov), ciCovNode: /nodeTests\.includes\('latent_state_tools\.mjs'\)/.test(ciCov),
        ciCovCi: /node tests\/latent_state_tools\.mjs/.test(ciCov), scriptImport: /latent-state\.js/.test(scriptText),
        apiRowLen: apiRow.length, apiCli: /## 多尺度潜状态粒子滤波 CLI/.test(api), apiRowTail: apiRow.slice(-160),
      }));
    }
    check('接线静态契约：index.js 全部 10 符号重导出、sw.js 预缓存 latent-state.js、package.json latent:eval、run-all 清单与 summary.push、ci.yml Multi-scale latent state particle filter 步骤、ci_coverage 三处登记、docs/API 模块行（含全部符号/ACC-02）与 CLI 节', true);
  } catch (err) {
    check('接线静态契约：index/sw/package/run-all/ci/ci_coverage/docs/API', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 多尺度潜状态粒子滤波离线工具回归（候选批次 93） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
