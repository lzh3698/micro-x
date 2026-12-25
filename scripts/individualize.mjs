#!/usr/bin/env node
/**
 * scripts/individualize.mjs — 分层贝叶斯个体化离线工具 CLI（候选批次 92 / 第九十二批）
 *
 * 用法：
 *   node scripts/individualize.mjs simulate [--subjects 16] [--calibration 15] [--test 50]
 *        [--seed 20261224] [--resamples 200] [--out sim.json]
 *   node scripts/individualize.mjs fit samples.json [--seed 42] [--out fit.json]
 *   node scripts/individualize.mjs eval samples.json [--resamples 200] [--seed 42] [--out eval.json]
 *
 * 行为：
 *  - simulate：合成多受试者夹具 → DerSimonian–Laird 群体先验 → EB 收缩 → LOSO 留出评估与配对 bootstrap；
 *  - fit：读取样本 JSON（裸样本数组或 { samples: [...] }）→ fitIndividualizedParameters（test split 永不计入拟合）；
 *  - eval：读取样本 JSON → evaluateIndividualization（目标受试者用其余受试者拟合 LOSO 群体先验）；
 *  - 退化输入（样本不足/空样本/单类等）exit 0 且 available:false + reason 明示，并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 完全一致；stderr 摘要含边界声明。
 * 边界：全部为合成样本、启发式参数模型与工具链对照；不代表真实读心、真实个体化增益、真实准确率、
 *       现场性能或诊断/测谎结论；真实受试者验证与参数校准仍待 ACC-02 合规数据。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  INDIVIDUALIZE_DEFAULTS, simulateIndividualization, fitIndividualizedParameters,
  evaluateIndividualization,
} from '../assets/js/individualize.js';

const USAGE = [
  '用法：node scripts/individualize.mjs <simulate|fit|eval> [选项]',
  '  分层贝叶斯个体化离线工具（合成/工具链验证；不代表真实读心、真实个体化增益或真实准确率；真实数据待 ACC-02）',
  '  simulate [--subjects 16] [--calibration 15] [--test 50] [--seed 20261224] [--resamples 200] [--out file.json]',
  '  fit samples.json [--seed 42] [--resamples 40] [--out file.json]',
  '  eval samples.json [--resamples 200] [--seed 42] [--min-subjects 3] [--out file.json]',
  '  --subjects N        simulate 合成受试者数（2–500，默认 ' + INDIVIDUALIZE_DEFAULTS.synthSubjects + '）',
  '  --calibration N     simulate 每受试者校准样本数（2–500，默认 ' + INDIVIDUALIZE_DEFAULTS.synthCalibrationPerSubject + '）',
  '  --test N            simulate 每受试者留出测试样本数（1–1000，默认 ' + INDIVIDUALIZE_DEFAULTS.synthTestPerSubject + '）',
  '  --seed N            随机种子（-2147483648..2147483647；simulate 默认 20261224，fit/eval 默认 42）',
  '  --resamples N       bootstrap 重抽样次数（eval/simulate 10–5000 默认 200；fit 4–500 默认 40）',
  '  --min-subjects N    群体先验最少受试者数（2–10000，默认 3；eval 支持）',
  '  samples.json        样本 JSON：样本数组或 { "samples": [...] }；每项 { subject, score∈[0,1], label:0|1, split? }',
  '  --out file.json     写出与 stdout 相同的 JSON',
  '  --help              显示本帮助',
  '退出码：0 完成（退化输入输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['simulate', 'fit', 'eval'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set(['--subjects', '--calibration', '--test', '--seed', '--resamples', '--min-subjects', '--out']);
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

const D = INDIVIDUALIZE_DEFAULTS;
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
  // 同步写 fd 1 后退出，避免 Windows 管道下 process.exit 截断缓冲
  writeSync(1, text + '\n');
  writeSync(2, summary + '\n');
  process.exit(0);
};
const readSamples = (inputFile) => {
  let text;
  try { text = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取 ${inputFile}：${err?.message || err}`); }
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${inputFile}：${err?.message || err}`); }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.samples)) return parsed.samples;
  fail(`输入结构错误：需要样本数组或 { "samples": [...] }（当前 ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}）`);
  return [];
};

const CAVEAT_SIM = '合成受试者与合成样本模拟；收缩与 LOSO/bootstrap 对照仅验证工具链行为，不代表真实读心、真实个体化增益、真实准确率或现场性能（真实数据待 ACC-02）。';
const CAVEAT_FIT = '个体化参数仅由校准/训练/验证样本的启发式矩估计与经验贝叶斯收缩得到（test split 不参与拟合）；合成/工具链验证，不代表真实读心、真实准确率或临床/测谎结论（真实数据待 ACC-02）。';
const CAVEAT_EVAL = 'LOSO 群体先验与留出测试集对照仅验证工具链；合成/启发式模型，不代表真实个体化增益、真实读心、真实准确率或诊断/测谎结论（真实数据待 ACC-02）。';

if (command === 'simulate') {
  allow(['subjects', 'calibration', 'test', 'seed', 'resamples', 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const subjects = intOpt('subjects', 2, 500, '--subjects');
  const calibration = intOpt('calibration', 2, 500, '--calibration');
  const test = intOpt('test', 1, 1000, '--test');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const resamples = intOpt('resamples', 10, 5000, '--resamples');
  const opts = {
    subjects: subjects ?? D.synthSubjects,
    calibrationPerSubject: calibration ?? D.synthCalibrationPerSubject,
    testPerSubject: test ?? D.synthTestPerSubject,
    seed: seed ?? D.synthSeed,
    bootstrapResamples: resamples ?? D.bootstrapResamples,
  };
  const sim = simulateIndividualization(opts);
  const result = {
    ...sim,
    generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/individualize.mjs',
    options: {
      subjects: opts.subjects, calibrationPerSubject: opts.calibrationPerSubject, testPerSubject: opts.testPerSubject,
      seed: opts.seed, bootstrapResamples: opts.bootstrapResamples,
    },
    caveat: CAVEAT_SIM,
  };
  if (!sim.available) {
    emit(result, `\n分层贝叶斯个体化模拟不可用（${sim.reason}）｜仅合成/工具链验证，不代表真实读心、真实个体化增益或真实准确率（真实数据待 ACC-02）`);
  }
  const s = sim.strategies;
  const comp = sim.comparison || {};
  const gainInd = comp.vsIndependent?.brier;
  const gainGlob = comp.vsGlobal?.brier;
  const fmtGain = (g) => (g && g.available ? `${g.gain}（CI ${g.ci[0]}..${g.ci[1]}）` : '—');
  emit(result, `\n分层贝叶斯个体化模拟（合成 ${opts.subjects} 受试者 × 校准 ${opts.calibrationPerSubject} × 测试 ${opts.testPerSubject}，seed=${opts.seed}，有效 ${sim.subjectCount}）：Brier hierarchical=${s.hierarchical.brier} independent=${s.independent.brier} global=${s.global.brier}；hierarchical Brier 增益 vs independent=${fmtGain(gainInd)} vs global=${fmtGain(gainGlob)}；平均收缩权重 baseline=${sim.shrinkDiagnostics.meanShrinkWeights.baseline} threshold=${sim.shrinkDiagnostics.meanShrinkWeights.threshold} logTemperature=${sim.shrinkDiagnostics.meanShrinkWeights.logTemperature} ｜合成夹具，不代表真实读心、真实个体化增益或真实准确率（真实数据待 ACC-02）`);
}

if (command === 'fit' || command === 'eval') {
  const isFit = command === 'fit';
  if (isFit) allow(['seed', 'resamples', 'out']);
  else allow(['seed', 'resamples', 'min-subjects', 'out']);
  if (positionals.length !== 1) fail(`${command} 需要且只需要 1 个样本 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const resamples = isFit
    ? intOpt('resamples', 4, 500, '--resamples')
    : intOpt('resamples', 10, 5000, '--resamples');
  const minSubjects = isFit ? null : intOpt('min-subjects', 2, 10000, '--min-subjects');
  const samples = readSamples(inputFile);
  const resultOpts = { ...(seed != null ? { seed } : {}) };
  if (isFit) resultOpts.subjectBootstrapResamples = resamples ?? D.subjectBootstrapResamples;
  else {
    resultOpts.bootstrapResamples = resamples ?? D.bootstrapResamples;
    if (minSubjects != null) resultOpts.minSubjects = minSubjects;
  }
  const core = isFit ? fitIndividualizedParameters(samples, resultOpts) : evaluateIndividualization(samples, resultOpts);
  const result = {
    ...core,
    generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/individualize.mjs',
    source: { file: path.basename(inputFile) },
    options: {
      ...(isFit ? { subjectBootstrapResamples: resultOpts.subjectBootstrapResamples } : { bootstrapResamples: resultOpts.bootstrapResamples, minSubjects: minSubjects ?? D.minSubjects }),
      ...(seed != null ? { seed } : {}),
    },
    caveat: isFit ? CAVEAT_FIT : CAVEAT_EVAL,
  };
  if (!core.available) {
    if (isFit) emit(result, `\n分层贝叶斯个体化拟合不可用（${core.reason}）｜仅工具链，不代表真实读心或真实准确率（真实数据待 ACC-02）`);
    emit(result, `\n分层贝叶斯个体化 LOSO 评估不可用（${core.reason}）｜仅工具链，不代表真实个体化增益或真实准确率（真实数据待 ACC-02）`);
  }
  if (isFit) {
    const pr = core.prior?.params || {};
    const w = (name) => (pr[name]?.available ? pr[name].tau : '—');
    emit(result, `\n分层贝叶斯拟合：受试者 ${core.completeSubjectCount}/${core.subjectCount}（校准样本 ${core.calibrationSamples}，排除 test ${core.excludedTestSamples}，跳过 ${core.skippedSamples}）；群体先验均值/τ：baseline=${pr.baseline?.mean}/${w('baseline')} threshold=${pr.threshold?.mean}/${w('threshold')} logTemperature=${pr.logTemperature?.mean}/${w('logTemperature')} ｜工具链验证，不代表真实读心或真实准确率（真实数据待 ACC-02）`);
  }
  const sc = core.strategies;
  const ci = core.comparison?.vsIndependent?.brier?.ci;
  emit(result, `\n分层贝叶斯 LOSO 评估：有效受试者 ${core.subjectCount}（排除 test ${core.excludedTestSamples}，跳过 ${core.skippedSamples}）；Brier hierarchical=${sc.hierarchical.brier} independent=${sc.independent.brier} global=${sc.global.brier}，vs independent 配对增益=${core.comparison?.vsIndependent?.brier?.gain}${ci ? `（CI ${ci[0]}..${ci[1]}）` : ''} ｜工具链验证，不代表真实个体化增益或真实准确率（真实数据待 ACC-02）`);
}
