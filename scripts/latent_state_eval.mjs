#!/usr/bin/env node
/**
 * scripts/latent_state_eval.mjs — 多尺度潜状态粒子滤波离线工具 CLI（候选批次 93 / 第九十三批）
 *
 * 用法：
 *   node scripts/latent_state_eval.mjs simulate [--steps 120] [--dt 1] [--seed 20261224]
 *        [--missing-rate 0.08] [--outlier-rate 0.02] [--particles 300] [--out sim.json]
 *   node scripts/latent_state_eval.mjs filter observations.json [--seed 42] [--particles 300] [--out filter.json]
 *   node scripts/latent_state_eval.mjs eval [--trials 5] [--steps 120] [--dt 1] [--seed 20261224]
 *        [--missing-rate 0.08] [--outlier-rate 0.02] [--particles 300] [--out eval.json]
 *
 * 行为：
 *  - simulate：合成潜能状态/机制切换/缺失与离群观测 → 粒子滤波 → 单次真值覆盖率与误差评分；
 *  - filter：读取观测 JSON（数组或 { observations: [...] } / { samples: [...] }）→ runLatentStateFilter；
 *  - eval：重复模拟 + 滤波 + 评分，汇总名义 50/80/95% 区间覆盖率、误差、机制后验与诊断；
 *  - 退化输入（空观测/全非法观测）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成潜变量/合成观测与启发式状态空间工具链；不代表真实读心、真实情绪/负荷识别、
 *       真实准确率、现场性能或临床/测谎结论；真实数据与外部效度仍待 ACC-02 合规数据。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  LATENT_STATE_DEFAULTS, simulateLatentState, runLatentStateFilter,
  scoreLatentStateFilter, evaluateLatentStateFilter,
} from '../assets/js/latent-state.js';

const USAGE = [
  '用法：node scripts/latent_state_eval.mjs <simulate|filter|eval> [选项]',
  '  多尺度潜状态粒子滤波离线工具（合成/工具链验证；不代表真实读心、真实情绪/负荷识别或真实准确率；真实数据待 ACC-02）',
  '  simulate [--steps 120] [--dt 1] [--seed 20261224] [--missing-rate 0.08] [--outlier-rate 0.02] [--particles 300] [--out file.json]',
  '  filter observations.json [--seed 42] [--particles 300] [--out file.json]',
  '  eval [--trials 5] [--steps 120] [--dt 1] [--seed 20261224] [--missing-rate 0.08] [--outlier-rate 0.02] [--particles 300] [--out file.json]',
  '  --steps N           simulate/eval 步数（5–2000，默认 ' + LATENT_STATE_DEFAULTS.simSteps + '）',
  '  --dt X              simulate/eval 步长秒（0.1–10，默认 ' + LATENT_STATE_DEFAULTS.simDt + '）',
  '  --seed N            随机种子（-2147483648..2147483647；simulate/eval 默认 ' + LATENT_STATE_DEFAULTS.simSeed + '，filter 默认 ' + LATENT_STATE_DEFAULTS.seed + '）',
  '  --missing-rate X    每状态观测缺失率（0–0.95，默认 ' + LATENT_STATE_DEFAULTS.simMissingRate + '）',
  '  --outlier-rate X    每状态观测离群率（0–0.5，默认 ' + LATENT_STATE_DEFAULTS.simOutlierRate + '）',
  '  --particles N       粒子数（50–2000，默认 ' + LATENT_STATE_DEFAULTS.particleCount + '）',
  '  --trials N          eval 模拟重复次数（1–50，默认 ' + LATENT_STATE_DEFAULTS.evalTrials + '）',
  '  observations.json   观测 JSON：数组或 { "observations": [...] } / { "samples": [...] }；',
  '                      每项 { t?, valence?, arousal?, load?, engagement? }，缺失/非有限值按缺测处理',
  '  --out file.json     写出与 stdout 相同的 JSON',
  '  --help              显示本帮助',
  '退出码：0 完成（退化输入输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['simulate', 'filter', 'eval'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set(['--steps', '--dt', '--seed', '--missing-rate', '--outlier-rate', '--particles', '--trials', '--out']);
const raw = {};
const positionals = [];
for (let i = 1; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === '--help' || a === '-h') { writeSync(1, USAGE + '\n'); process.exit(0); }
  if (valueFlags.has(a)) {
    const v = rawArgs[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值`);
    if (Object.prototype.hasOwnProperty.call(raw, a.slice(2))) fail(`${a} 重复指定`);
    raw[a.slice(2)] = v;
    i += 1;
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}`);
  } else {
    positionals.push(a);
  }
}

const D = LATENT_STATE_DEFAULTS;
const allow = (keys) => {
  for (const k of Object.keys(raw)) if (!keys.includes(k)) fail(`${command} 不支持选项 --${k}`);
};
const intOpt = (key, lo, hi, label) => {
  if (raw[key] == null) return null;
  const text = String(raw[key]).trim();
  if (!/^-?\d+$/.test(text)) fail(`${label} 需要 ${lo}–${hi} 的整数（当前 ${raw[key]}）`);
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < lo || n > hi) fail(`${label} 需要 ${lo}–${hi} 的整数（当前 ${raw[key]}）`);
  return n;
};
const floatOpt = (key, lo, hi, label) => {
  if (raw[key] == null) return null;
  const text = String(raw[key]).trim();
  if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) fail(`${label} 需要 ${lo}–${hi} 的数值（当前 ${raw[key]}）`);
  const n = Number(text);
  if (!Number.isFinite(n) || n < lo || n > hi) fail(`${label} 需要 ${lo}–${hi} 的数值（当前 ${raw[key]}）`);
  return n;
};
const writeOut = (text) => {
  if (!raw.out) return;
  try {
    mkdirSync(path.dirname(path.resolve(raw.out)), { recursive: true });
    writeFileSync(raw.out, text + '\n', 'utf8');
  } catch (err) { fail(`无法写入 ${raw.out}：${err?.message || err}`); }
};
const emit = (result, summary) => {
  const text = JSON.stringify(result, null, 2);
  writeOut(text);
  writeSync(1, text + '\n');
  writeSync(2, summary + '\n');
  process.exit(0);
};
const readObservations = (inputFile) => {
  let text;
  try { text = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取 ${inputFile}：${err?.message || err}`); }
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${inputFile}：${err?.message || err}`); }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.observations)) return parsed.observations;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.samples)) return parsed.samples;
  fail(`输入结构错误：需要观测数组或 { "observations": [...] } / { "samples": [...] }（当前 ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}）`);
  return [];
};

const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/latent_state_eval.mjs' });
const DEG_NOTE = '（真实数据待 ACC-02）';

if (command === 'simulate') {
  allow(['steps', 'dt', 'seed', 'missing-rate', 'outlier-rate', 'particles', 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const steps = intOpt('steps', 5, 2000, '--steps') ?? D.simSteps;
  const dt = floatOpt('dt', 0.1, 10, '--dt') ?? D.simDt;
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed') ?? D.simSeed;
  const missingRate = floatOpt('missing-rate', 0, 0.95, '--missing-rate') ?? D.simMissingRate;
  const outlierRate = floatOpt('outlier-rate', 0, 0.5, '--outlier-rate') ?? D.simOutlierRate;
  const particles = intOpt('particles', 50, 2000, '--particles') ?? D.particleCount;
  const sim = simulateLatentState({ steps, dt, seed, missingRate, outlierRate });
  const filter = runLatentStateFilter(sim.observations, { seed, particleCount: particles });
  const score = filter.available ? scoreLatentStateFilter(filter, sim) : { available: false, reason: filter.reason };
  const ok = sim.available && filter.available && score.available;
  const result = {
    ...sim,
    ...meta(),
    available: ok,
    ...(ok ? {} : { reason: filter.reason || score.reason || sim.reason || 'simulation-unavailable' }),
    filter,
    evaluation: score,
    source: { kind: 'synthetic' },
    options: { steps, dt, seed, missingRate, outlierRate, particleCount: particles },
    caveat: sim.caveat,
  };
  if (!ok) {
    emit(result, `\n多尺度潜状态模拟/滤波不可用（${result.reason}）｜仅合成/工具链验证，不代表真实读心、真实情绪识别或真实准确率${DEG_NOTE}`);
  }
  const cov = score.coverage.overall;
  emit(result, `\n多尺度潜状态模拟+滤波（合成 ${steps} 步 × dt=${dt}，seed=${seed}，粒子 ${particles}）：机制切换 ${sim.regimeSwitches}（${Object.entries(sim.regimeCounts).map(([k, v]) => `${k}=${v}`).join(' ')}），缺测 ${sim.missingValues} 维/离群 ${sim.outlierValues} 维；覆盖率 50%=${cov.ci50.empirical} 80%=${cov.ci80.empirical} 95%=${cov.ci95.empirical}（校准=${score.calibrationOk ? '容差内' : '超容差'}）；MAE=${score.accuracy.overall.mae} RMSE=${score.accuracy.overall.rmse} 机制准确率=${score.regime.accuracy} ｜合成潜变量/启发式状态空间，不代表真实读心、真实情绪/负荷识别或真实准确率${DEG_NOTE}`);
}

if (command === 'filter') {
  allow(['seed', 'particles', 'out']);
  if (positionals.length !== 1) fail(`filter 需要且只需要 1 个观测 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed') ?? D.seed;
  const particles = intOpt('particles', 50, 2000, '--particles') ?? D.particleCount;
  const samples = readObservations(inputFile);
  const core = runLatentStateFilter(samples, { seed, particleCount: particles });
  const result = {
    ...core,
    ...meta(),
    source: { file: path.basename(inputFile) },
    options: { seed, particleCount: particles },
  };
  if (!core.available) {
    emit(result, `\n多尺度潜状态滤波不可用（${core.reason}）｜仅合成/工具链验证，不代表真实读心、真实情绪识别或真实准确率${DEG_NOTE}`);
  }
  const fin = core.summary.final;
  const fmtState = (s) => `${s}=${fin.states[s].mean}±${fin.states[s].sd}`;
  emit(result, `\n多尺度潜状态粒子滤波（观测 ${core.summary.steps} 步，seed=${seed}，粒子 ${particles}）：终态后验 ${['valence', 'arousal', 'load', 'engagement'].map(fmtState).join(' ')}；MAP 机制=${core.summary.mapRegime}（${Object.entries(fin.regimePosterior).map(([k, v]) => `${k}=${v}`).join(' ')}）；重采样率=${core.summary.resampleRate} 平均ESS=${core.summary.meanEss} 缺测步=${core.summary.missingOnlySteps} 离群维=${core.summary.outlierObservationCount} ｜仅工具链/启发式模型，不代表真实读心、真实情绪/负荷识别或真实准确率${DEG_NOTE}`);
}

if (command === 'eval') {
  allow(['trials', 'steps', 'dt', 'seed', 'missing-rate', 'outlier-rate', 'particles', 'out']);
  if (positionals.length) fail(`eval 不接受位置参数（当前 ${positionals.length} 个）`);
  const trials = intOpt('trials', 1, 50, '--trials') ?? D.evalTrials;
  const steps = intOpt('steps', 5, 2000, '--steps') ?? D.evalSteps;
  const dt = floatOpt('dt', 0.1, 10, '--dt') ?? D.simDt;
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed') ?? D.evalSeed;
  const missingRate = floatOpt('missing-rate', 0, 0.95, '--missing-rate') ?? D.simMissingRate;
  const outlierRate = floatOpt('outlier-rate', 0, 0.5, '--outlier-rate') ?? D.simOutlierRate;
  const particles = intOpt('particles', 50, 2000, '--particles') ?? D.particleCount;
  const core = evaluateLatentStateFilter({ trials, steps, dt, seed, missingRate, outlierRate, particleCount: particles });
  const result = {
    ...core,
    ...meta(),
    source: { kind: 'synthetic' },
    options: { trials, steps, dt, seed, missingRate, outlierRate, particleCount: particles },
  };
  if (!core.available) {
    emit(result, `\n多尺度潜状态粒子滤波评估不可用（${core.reason}）｜仅合成/工具链验证，不代表真实读心、真实情绪识别或真实准确率${DEG_NOTE}`);
  }
  const cov = core.coverage.overall;
  emit(result, `\n多尺度潜状态粒子滤波评估（合成 ${core.trialsCompleted}/${core.trials} 次 × ${steps} 步 × 粒子 ${particles}，seed=${seed}）：覆盖率 50%=${cov.ci50.empirical} 80%=${cov.ci80.empirical} 95%=${cov.ci95.empirical}（gap ${cov.ci50.gap}/${cov.ci80.gap}/${cov.ci95.gap}，校准=${core.calibrationOk ? '容差内' : '超容差'}）；MAE=${core.accuracy.overall.mae} RMSE=${core.accuracy.overall.rmse} 平均后验SD=${core.accuracy.overall.meanPosteriorSd}；机制准确率=${core.regime.accuracy} 机制后验质量=${core.regime.posteriorMassMean}；平均ESS=${core.diagnostics.meanEss} 重采样率=${core.diagnostics.resampleRate} 离群观测=${core.diagnostics.outlierObservations} ｜仅合成状态空间/工具链验证，不代表真实读心、真实准确率或真实心理状态测量${DEG_NOTE}`);
}
