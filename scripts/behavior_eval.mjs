#!/usr/bin/env node
/**
 * scripts/behavior_eval.mjs — 行为预测目标与端侧个性化仿真离线工具 CLI（候选批次 98 / 第九十八批）
 *
 * 用法：
 *   node scripts/behavior_eval.mjs simulate [--subjects 40] [--rounds 60] [--calibration-rounds 20] [--features 6]
 *        [--seed 20261224] [--subject-weight-sd 0.8] [--subject-intercept-sd 0.8] [--drift-scale 0.1] [--out file.json]
 *   node scripts/behavior_eval.mjs fit [dataset.json] [--lambda 1] [--subjects ..] [--rounds ..] [--calibration-rounds ..]
 *        [--seed ..] [--out file.json]
 *   node scripts/behavior_eval.mjs evaluate [dataset.json] [--lambda 1] [--threshold 0.5] [--thresholds 0.2,0.4,0.6]
 *        [--ece-bins 10] [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..] [--out file.json]
 *   node scripts/behavior_eval.mjs personalize [dataset.json] [--local-lambda 2] [--global-lambda 1] [--scratch-lambda 2]
 *        [--resamples 200] [--seed-bootstrap 42] [--thresholds ..] [--subjects ..] [--rounds ..] [--calibration-rounds ..]
 *        [--seed ..] [--subject-weight-sd ..] [--subject-intercept-sd ..] [--drift-scale ..] [--out file.json]
 *   node scripts/behavior_eval.mjs federated [dataset.json] [--rounds 4] [--clients-per-round 24] [--fed-local-lambda 2]
 *        [--clip-norm 1.5] [--dp true|false] [--epsilon-per-round 4] [--delta-per-round 1e-5] [--epsilon-total X]
 *        [--delta-total X] [--fed-seed 42] [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..] [--out file.json]
 *   node scripts/behavior_eval.mjs ondevice [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..]
 *        [--local-lambda 2] [--global-lambda 1] [--scratch-lambda 2] [--resamples 200] [--seed-bootstrap 42]
 *        [--fed-rounds 4] [--clients-per-round 24] [--fed-local-lambda 2] [--clip-norm 1.5] [--dp true|false]
 *        [--epsilon-per-round 4] [--delta-per-round 1e-5] [--epsilon-total X] [--delta-total X] [--fed-seed 42]
 *        [--subject-weight-sd ..] [--subject-intercept-sd ..] [--drift-scale ..] [--out file.json]
 *   node scripts/behavior_eval.mjs privacy [--mechanism gaussian|laplace] [--sensitivity 1] [--epsilon 1] [--delta 1e-5]
 *        [--out file.json]
 *
 * 行为：
 *  - simulate：生成合成纵向受试者行为数据并输出摘要与快照（受试者 0 真值、第 0 行、切分计数）；
 *  - fit：用 L2 正则 logistic 回归拟合行为模型（自动排除 holdout/test/eval 行并计数，输出泄漏守卫）；
 *  - evaluate：拟合后在 holdout 行上做预测效度评测（AUC/Brier/Brier skill/logLoss/ECE/准确率）与决策曲线 DCA；
 *  - personalize：中心化个性化面板（LOSO 全局 vs 本地先验适配 vs 本地从零训练，受试者级配对 bootstrap 增益 CI + DCA）；
 *  - federated：联邦小样本适配模拟（proximal 本地训练 + 裁剪 + 可选高斯 DP 账本）；
 *  - ondevice：端到端仿真（合成数据 → 中心化面板 + 联邦/DP 面板 → 端侧适配 → 预测效度/DCA/隐私账本/泄漏守卫汇总）；
 *  - privacy：高斯/拉普拉斯机制噪声尺度校准（敏感度/ε/δ → σ 或 b）；
 *  - 统计退化（无合法行/样本不足/单类/预算不足等）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成纵向受试者数据、合成行为标签、合成特征与工具链验证；不代表真实人类行为预测准确率、
 *       真实临床/商业净收益、真实个性化效果或真实差分隐私部署保证；真实数据、伦理审批与外部效度仍待 ACC-02。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  BEHAVIOR_DEFAULTS, makeSyntheticBehaviorData, fitBehaviorModel, predictBehavior, evaluateBehaviorPredictions,
  behaviorDecisionCurve, adaptLocalModel, simulateFederatedTraining, evaluatePersonalization,
  simulateOnDevicePersonalization, privacyMechanismScale,
} from '../assets/js/behavior-sim.js';

const USAGE = [
  '用法：node scripts/behavior_eval.mjs <simulate|fit|evaluate|personalize|federated|ondevice|privacy> [选项]',
  '  行为预测目标与端侧个性化仿真离线工具（合成/工具链验证；不代表真实人类行为预测准确率、真实临床或商业净收益、真实个性化效果或真实差分隐私部署保证；真实数据待 ACC-02）',
  '  simulate  [--subjects 40] [--rounds 60] [--calibration-rounds 20] [--features 6] [--seed 20261224]',
  '            [--subject-weight-sd 0.8] [--subject-intercept-sd 0.8] [--drift-scale 0.1] [--out file.json]',
  '  fit       [dataset.json] [--lambda 1] [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..] [--out file.json]',
  '  evaluate  [dataset.json] [--lambda 1] [--threshold 0.5] [--thresholds 0.2,0.4,0.6] [--ece-bins 10]',
  '            [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..] [--out file.json]',
  '  personalize [dataset.json] [--local-lambda 2] [--global-lambda 1] [--scratch-lambda 2] [--resamples 200]',
  '            [--seed-bootstrap 42] [--thresholds ..] [--subject-weight-sd ..] [--subject-intercept-sd ..] [--drift-scale ..]',
  '            [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..] [--out file.json]',
  '  federated [dataset.json] [--rounds 4] [--clients-per-round 24] [--fed-local-lambda 2] [--clip-norm 1.5]',
  '            [--dp true|false] [--epsilon-per-round 4] [--delta-per-round 1e-5] [--epsilon-total X] [--delta-total X]',
  '            [--fed-seed 42] [--subjects ..] [--data-rounds 60] [--calibration-rounds ..] [--seed ..] [--out file.json]',
  '  ondevice  [--subjects ..] [--rounds ..] [--calibration-rounds ..] [--seed ..] [--local-lambda 2] [--global-lambda 1]',
  '            [--scratch-lambda 2] [--resamples 200] [--seed-bootstrap 42] [--fed-rounds 4] [--clients-per-round 24]',
  '            [--fed-local-lambda 2] [--clip-norm 1.5] [--dp true|false] [--epsilon-per-round 4] [--delta-per-round 1e-5]',
  '            [--epsilon-total X] [--delta-total X] [--fed-seed 42] [--subject-weight-sd ..] [--subject-intercept-sd ..]',
  '            [--drift-scale ..] [--out file.json]',
  '  privacy   [--mechanism gaussian|laplace] [--sensitivity 1] [--epsilon 1] [--delta 1e-5] [--out file.json]',
  '  说明：',
  '    dataset.json    行数组，或 { "rows": [...] }（行含 subject/phase/features/behavior；无文件时用默认合成数据）',
  '    evaluate        只在 phase/split 为 holdout/test/eval 的行上评测；拟合自动排除这些行（泄漏守卫）',
  '    federated       有 subject 时按受试者分组为客户端（仅 calibration 行）；否则全部行作为单一客户端',
  '    --thresholds    逗号分隔的 DCA 阈值（0–1 之间）；--dp true|false；--out file.json 写出与 stdout 相同的 JSON',
  '    --help/-h       显示本帮助',
  '  退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
const COMMANDS = ['simulate', 'fit', 'evaluate', 'personalize', 'federated', 'ondevice', 'privacy'];
if (!COMMANDS.includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set([
  '--subjects', '--rounds', '--calibration-rounds', '--features', '--seed', '--subject-weight-sd', '--subject-intercept-sd',
  '--drift-scale', '--lambda', '--threshold', '--thresholds', '--ece-bins', '--local-lambda', '--global-lambda',
  '--scratch-lambda', '--resamples', '--seed-bootstrap', '--clients-per-round', '--fed-local-lambda', '--clip-norm',
  '--dp', '--epsilon-per-round', '--delta-per-round', '--epsilon-total', '--delta-total', '--fed-seed', '--fed-rounds', '--data-rounds',
  '--mechanism', '--sensitivity', '--epsilon', '--delta', '--out',
]);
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

const D = BEHAVIOR_DEFAULTS;
const allow = (keys) => { for (const k of Object.keys(raw)) if (!keys.includes(k)) fail(`${command} 不支持选项 --${k}`); };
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
const choiceOpt = (key, choices, label) => {
  if (raw[key] == null) return null;
  const v = String(raw[key]).trim();
  if (!choices.includes(v)) fail(`${label} 仅支持 ${choices.join('|')}（当前 ${raw[key]}）`);
  return v;
};
const thresholdsOpt = () => {
  if (raw.thresholds == null) return null;
  const parts = String(raw.thresholds).split(',').map((s) => s.trim());
  if (parts.some((s) => !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s))) fail(`--thresholds 需要逗号分隔的 0–1 数值（当前 ${raw.thresholds}）`);
  const nums = parts.map(Number);
  if (nums.some((v) => !Number.isFinite(v) || v <= 0 || v >= 1)) fail(`--thresholds 的每个阈值必须在 (0,1) 内（当前 ${raw.thresholds}）`);
  return nums;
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
const readJson = (inputFile, label = '输入') => {
  let text;
  try { text = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取${label} ${inputFile}：${err?.message || err}`); }
  try { return JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${inputFile}：${err?.message || err}`); }
};
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/behavior_eval.mjs' });
const DEG_NOTE = '（真实数据待 ACC-02）';
const CAVEAT_LINE = '仅合成纵向受试者数据/合成行为标签/合成特征与工具链验证，不代表真实人类行为预测准确率、真实临床或商业净收益、真实个性化效果或真实差分隐私部署保证';
const BEHAVIOR_CAVEAT = '行为预测与端侧个性化仿真仅以合成纵向受试者数据、合成行为标签与工具链验证；特征含义、行为生成模型、个体偏移/漂移、联邦客户端数量与隐私参数均为理想化/启发式设定，AUC/Brier/决策曲线与个性化增益、隐私账本只说明在该合成设定下管线可运行/可回归/可对照，不代表真实人类行为预测准确率、真实临床或商业净收益、真实个性化效果或真实差分隐私部署保证；真实数据、伦理审批与外部效度仍待 ACC-02。';

// 数据生成选项（仅收集显式给出的 flag）
const DATA_KEYS = ['subjects', 'rounds', 'calibration-rounds', 'features', 'seed', 'subject-weight-sd', 'subject-intercept-sd', 'drift-scale'];
const dataOptsFromRaw = (roundsKey = 'rounds') => {
  const o = {};
  const subjects = intOpt('subjects', 2, 500, '--subjects');
  const rounds = intOpt(roundsKey, 4, 500, `--${roundsKey}`);
  const cal = intOpt('calibration-rounds', 2, 499, '--calibration-rounds');
  const features = intOpt('features', 1, 16, '--features');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const wSd = floatOpt('subject-weight-sd', 0, 5, '--subject-weight-sd');
  const bSd = floatOpt('subject-intercept-sd', 0, 5, '--subject-intercept-sd');
  const drift = floatOpt('drift-scale', 0, 2, '--drift-scale');
  if (subjects != null) o.subjects = subjects;
  if (rounds != null) o.rounds = rounds;
  if (cal != null) o.calibrationRounds = cal;
  if (features != null) o.features = features;
  if (seed != null) o.seed = seed;
  if (wSd != null) o.subjectWeightSd = wSd;
  if (bSd != null) o.subjectInterceptSd = bSd;
  if (drift != null) o.driftScale = drift;
  return o;
};
const loadDataset = (file) => {
  const parsed = readJson(file, '数据集文件');
  let rows = null;
  if (Array.isArray(parsed)) rows = parsed;
  else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rows)) rows = parsed.rows;
  else if (parsed && typeof parsed === 'object' && parsed.data && Array.isArray(parsed.data.rows)) rows = parsed.data.rows;
  if (!rows) fail(`数据集结构错误 ${file}：需要行数组或 { "rows": [...] }`);
  return rows;
};
const summarizeData = (data) => ({
  subjectsCount: data.subjectsCount, rounds: data.rounds, calibrationRounds: data.calibrationRounds, evalRounds: data.evalRounds,
  features: data.features, featureNames: data.featureNames, seed: data.seed, rowCount: data.rowCount, split: data.split,
  positives: data.rows.reduce((a, r) => a + r.behavior, 0),
  prevalence: Math.round((data.rows.reduce((a, r) => a + r.behavior, 0) / Math.max(1, data.rowCount)) * 1e6) / 1e6,
  parameters: data.parameters, globalIntercept: data.globalIntercept, globalWeights: data.globalWeights,
});
const makeData = (roundsKey = 'rounds') => {
  const dataOpts = dataOptsFromRaw(roundsKey);
  const data = makeSyntheticBehaviorData(dataOpts);
  return { data, dataOpts };
};
const isHoldoutRow = (r) => r && typeof r === 'object' && (['holdout', 'test', 'eval', 'evaluation'].includes(r.phase) || ['holdout', 'test', 'eval'].includes(r.split));

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------
if (command === 'simulate') {
  allow([...DATA_KEYS, 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const { data, dataOpts } = makeData();
  const summary = summarizeData(data);
  const report = {
    schema: 'microx-behavior-simulate-report', available: data.available, reason: data.reason, syntheticOnly: true, noAccuracyClaim: true,
    evidenceLevel: 'synthetic_only', data: { ...summary, firstSubject: data.subjects[0], firstRow: data.rows[0] },
    ...meta(), source: { kind: 'synthetic' }, options: dataOpts, caveat: BEHAVIOR_CAVEAT,
  };
  emit(report, `\n合成行为数据（${summary.subjectsCount} 受试者 × ${summary.rounds} 轮，calibration ${summary.calibrationRounds} 行/人 [共 ${summary.split.calibrationRows}]，holdout ${summary.evalRounds} 行/人 [共 ${summary.split.holdoutRows}]，特征 ${summary.features}，seed=${summary.seed}）：正例 ${summary.positives}/${summary.rowCount}（prev=${summary.prevalence}）｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// fit
// ---------------------------------------------------------------------------
if (command === 'fit') {
  allow([...DATA_KEYS, 'lambda', 'out']);
  if (positionals.length > 1) fail(`fit 最多接受 1 个数据集 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const lambda = floatOpt('lambda', 0, 10000, '--lambda');
  const opts = {};
  if (lambda != null) opts.lambda = lambda;
  let rows; let source;
  if (positionals.length === 1) {
    rows = loadDataset(positionals[0]);
    source = { kind: 'file', file: positionals[0] };
  } else {
    const { data, dataOpts } = makeData();
    rows = data.rows;
    source = { kind: 'synthetic', dataOptions: dataOpts };
  }
  const model = fitBehaviorModel(rows, opts);
  const report = {
    schema: 'microx-behavior-fit-report', available: model.available, reason: model.reason, model, syntheticOnly: true, noAccuracyClaim: true,
    ...meta(), source, cliOptions: { lambda: lambda ?? D.globalLambda }, caveat: BEHAVIOR_CAVEAT,
  };
  if (!model.available) emit(report, `\n行为模型拟合不可用（${model.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n行为模型拟合（L2 logistic，λ=${model.lambda}）：n=${model.n}（正例 ${model.positives} / 负例 ${model.negatives}），排除 holdout=${model.excludedHoldout}，跳过非法=${model.skippedInvalid}，intercept=${model.intercept}，weights=[${model.weights.join(', ')}]，迭代=${model.iterations}，收敛=${model.converged}，meanLogLoss=${model.meanLogLoss}${model.warnings.length ? `，告警=${model.warnings.join(',')}` : ''}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// evaluate
// ---------------------------------------------------------------------------
if (command === 'evaluate') {
  allow([...DATA_KEYS, 'lambda', 'threshold', 'thresholds', 'ece-bins', 'out']);
  if (positionals.length > 1) fail(`evaluate 最多接受 1 个数据集 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const lambda = floatOpt('lambda', 0, 10000, '--lambda');
  const threshold = floatOpt('threshold', 0, 1, '--threshold');
  const thresholds = thresholdsOpt();
  const eceBins = intOpt('ece-bins', 2, 50, '--ece-bins');
  let rows; let source;
  if (positionals.length === 1) {
    rows = loadDataset(positionals[0]);
    source = { kind: 'file', file: positionals[0] };
  } else {
    const { data, dataOpts } = makeData();
    rows = data.rows;
    source = { kind: 'synthetic', dataOptions: dataOpts };
  }
  const fitOpts = {};
  if (lambda != null) fitOpts.lambda = lambda;
  const model = fitBehaviorModel(rows, fitOpts);
  const holdRows = rows.filter(isHoldoutRow);
  if (holdRows.length === 0) fail(`数据集没有可用于评测的 holdout/test/eval 行（${source.kind === 'file' ? source.file : '合成数据'}）`);
  const reportBase = {
    schema: 'microx-behavior-evaluate-report', syntheticOnly: true, noAccuracyClaim: true, ...meta(), source,
    cliOptions: { lambda: lambda ?? D.globalLambda, threshold: threshold ?? 0.5, thresholds: thresholds ?? null, eceBins: eceBins ?? D.eceBins }, caveat: BEHAVIOR_CAVEAT,
  };
  if (!model.available) {
    emit({ ...reportBase, available: false, reason: `fit-${model.reason}`, model, evaluation: null, dca: null }, `\n预测效度评测不可用（fit-${model.reason}：无可用训练行或退化）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const evalOpts = {};
  if (threshold != null) evalOpts.threshold = threshold;
  if (thresholds) evalOpts.thresholds = thresholds;
  if (eceBins != null) evalOpts.eceBins = eceBins;
  const pairs = [];
  for (const r of holdRows) {
    if (!r || typeof r !== 'object' || !Array.isArray(r.features)) continue;
    const pred = predictBehavior(model, r.features);
    if (!pred.available) continue;
    pairs.push({ prediction: pred.probability, behavior: r.behavior !== undefined ? r.behavior : r.outcome });
  }
  const evaluation = evaluateBehaviorPredictions(pairs, evalOpts);
  const report = { ...reportBase, available: evaluation.available, reason: evaluation.available ? null : evaluation.reason, model, evaluation, dca: evaluation.decisionCurve || null };
  if (!evaluation.available) emit(report, `\n预测效度评测不可用（${evaluation.reason}；holdout 有效记录 ${pairs.length}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const ev = evaluation;
  const dc = ev.decisionCurve && ev.decisionCurve.available ? ev.decisionCurve : null;
  emit(report, `\n预测效度评测（holdout 有效记录 n=${ev.n}，prev=${ev.prevalence}）：AUC=${ev.auc}，Brier=${ev.brier}（基线 ${ev.brierBaseline}，skill=${ev.brierSkill}），logLoss=${ev.logLoss}，ECE=${ev.ece}，acc=${ev.accuracy}@${ev.threshold}，r=${ev.pointBiserial}${dc ? `；DCA 最大净获益=${dc.maxNetBenefit}@${dc.maxNetBenefitThreshold}，优于 treat-all 阈值 ${dc.beneficialCount}/${dc.thresholdCount}` : ''}${ev.warnings.length ? `；告警=${ev.warnings.join(',')}` : ''}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// personalize
// ---------------------------------------------------------------------------
if (command === 'personalize') {
  allow([...DATA_KEYS, 'local-lambda', 'global-lambda', 'scratch-lambda', 'resamples', 'seed-bootstrap', 'thresholds', 'out']);
  if (positionals.length > 1) fail(`personalize 最多接受 1 个数据集 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const localLambda = floatOpt('local-lambda', 0, 10000, '--local-lambda');
  const globalLambda = floatOpt('global-lambda', 0, 10000, '--global-lambda');
  const scratchLambda = floatOpt('scratch-lambda', 0, 10000, '--scratch-lambda');
  const resamples = intOpt('resamples', 10, 5000, '--resamples');
  const seedBootstrap = intOpt('seed-bootstrap', -2147483648, 2147483647, '--seed-bootstrap');
  const thresholds = thresholdsOpt();
  const opt = {};
  if (localLambda != null) opt.localLambda = localLambda;
  if (globalLambda != null) opt.globalLambda = globalLambda;
  if (scratchLambda != null) opt.scratchLambda = scratchLambda;
  if (resamples != null) opt.bootstrapResamples = resamples;
  if (seedBootstrap != null) opt.seedBootstrap = seedBootstrap;
  if (thresholds) opt.thresholds = thresholds;
  let dataset; let dataOpts = null; let source;
  if (positionals.length === 1) {
    const rows = loadDataset(positionals[0]);
    dataset = { rows };
    source = { kind: 'file', file: positionals[0] };
  } else {
    const made = makeData();
    dataset = made.data;
    dataOpts = made.dataOpts;
    source = { kind: 'synthetic', dataOptions: dataOpts };
  }
  const pers = evaluatePersonalization(dataset, opt);
  const report = {
    ...pers, syntheticOnly: true, ...meta(), source, cliOptions: {
      localLambda: localLambda ?? D.localLambda, globalLambda: globalLambda ?? D.globalLambda, scratchLambda: scratchLambda ?? D.scratchLambda,
      bootstrapResamples: resamples ?? D.bootstrapResamples, seedBootstrap: seedBootstrap ?? D.seedBootstrap, thresholds: thresholds ?? null,
    }, caveat: BEHAVIOR_CAVEAT,
  };
  if (!pers.available) emit(report, `\n中心化个性化评估不可用（${pers.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const mg = pers.metrics.global; const ml = pers.metrics.local; const ms = pers.metrics.scratch;
  const lg = pers.comparisons.localVsGlobal.brierGain; const ls = pers.comparisons.localVsScratch.brierGain;
  const fmt = (m) => (m ? `AUC=${m.auc}/Brier=${m.brier}/logLoss=${m.logLoss}/ECE=${m.ece}` : '不可用');
  emit(report, `\n中心化个性化评估（${pers.subjectsEvaluated} 位可用受试者${pers.skipped.length ? `，跳过 ${pers.skipped.length}` : ''}）：global ${fmt(mg)}；local ${fmt(ml)}；scratch ${fmt(ms)}；local−global ΔBrier=${lg.meanGain} CI95=[${lg.ci95[0]}, ${lg.ci95[1]}] improved=${lg.improved}；local−scratch ΔBrier=${ls.meanGain} CI95=[${ls.ci95[0]}, ${ls.ci95[1]}] improved=${ls.improved}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// federated
// ---------------------------------------------------------------------------
const fedOptsFromRaw = (kind = 'federated') => {
  // federated 子命令：--rounds 指联邦轮次；ondevice 子命令：--rounds 指合成数据轮数，--fed-rounds 指联邦轮次
  const roundsKey = kind === 'federated' ? 'rounds' : 'fed-rounds';
  const o = {};
  const rounds = intOpt(roundsKey, 1, 50, `--${roundsKey}`);
  const cpr = intOpt('clients-per-round', 1, 500, '--clients-per-round');
  const fll = floatOpt('fed-local-lambda', 0, 10000, '--fed-local-lambda');
  const clip = floatOpt('clip-norm', 1e-3, 1000, '--clip-norm');
  const dp = choiceOpt('dp', ['true', 'false'], '--dp');
  const eps = floatOpt('epsilon-per-round', 1e-6, 1e6, '--epsilon-per-round');
  const del = floatOpt('delta-per-round', 1e-15, 0.9, '--delta-per-round');
  const epsT = floatOpt('epsilon-total', 1e-6, 1e9, '--epsilon-total');
  const delT = floatOpt('delta-total', 0, 0.9, '--delta-total');
  const seed = intOpt('fed-seed', -2147483648, 2147483647, '--fed-seed');
  if (rounds != null) o.rounds = rounds;
  if (cpr != null) o.clientsPerRound = cpr;
  if (fll != null) o.fedLocalLambda = fll;
  if (clip != null) o.clipNorm = clip;
  if (dp != null) o.dp = dp === 'true';
  if (eps != null) o.epsilonPerRound = eps;
  if (del != null) o.deltaPerRound = del;
  if (epsT != null) o.epsilonTotal = epsT;
  if (delT != null) o.deltaTotal = delT;
  if (seed != null) o.seed = seed;
  return o;
};
const clientsFromRows = (rows) => {
  const map = new Map();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const key = typeof r.subject === 'string' && r.subject.trim() ? r.subject.trim() : 'all';
    if (isHoldoutRow(r)) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  if (map.size === 0) return [];
  if (map.size === 1 && map.has('all')) return [{ id: 'all', rows: map.get('all') }];
  return [...map.keys()].sort().map((id) => ({ id, rows: map.get(id) }));
};
const fedSummary = (fed) => {
  const led = fed.ledger;
  const ledText = fed.dp && led ? `ε ${led.epsilonUsed}/${led.epsilonTotal}，δ ${led.deltaUsed}/${led.deltaTotal}，条目=${led.entries.length}，exhausted=${led.exhausted}` : '未启用 DP，不支出隐私账本';
  return `联邦训练（dp=${fed.dp}，轮次=${fed.roundsCompleted}/${fed.roundsRequested ?? '?'}，客户端=${fed.clients}，每轮=${fed.clientsPerRound}，clipNorm=${fed.clipNorm}，fedLocalLambda=${fed.fedLocalLambda}）：${ledText}${fed.globalModel ? `；globalModel intercept=${fed.globalModel.intercept} weights=[${fed.globalModel.weights.join(', ')}]` : ''}${fed.skippedClients ? `；跳过客户端=${fed.skippedClients}` : ''}${fed.fallbackUpdates ? `；本地回退=${fed.fallbackUpdates}` : ''}${fed.excludedHoldoutRows ? `；排除 holdout 行=${fed.excludedHoldoutRows}` : ''}${fed.warnings && fed.warnings.length ? `；告警=${fed.warnings.join(',')}` : ''}`;
};

if (command === 'federated') {
  allow([...DATA_KEYS.filter((k) => k !== 'rounds'), 'data-rounds', 'rounds', 'clients-per-round', 'fed-local-lambda', 'clip-norm', 'dp', 'epsilon-per-round', 'delta-per-round', 'epsilon-total', 'delta-total', 'fed-seed', 'out']);
  if (positionals.length > 1) fail(`federated 最多接受 1 个数据集 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const fedOpt = fedOptsFromRaw('federated');
  let clients; let source; let dataOpts = null;
  if (positionals.length === 1) {
    const rows = loadDataset(positionals[0]);
    clients = clientsFromRows(rows);
    source = { kind: 'file', file: positionals[0] };
  } else {
    const made = makeData('data-rounds');
    clients = clientsFromRows(made.data.rows);
    dataOpts = made.dataOpts;
    source = { kind: 'synthetic', dataOptions: dataOpts };
  }
  if (clients.length === 0) fail(`数据集中没有可用于联邦训练的 calibration 行（${source.kind === 'file' ? source.file : '合成数据'}）`);
  const fed = simulateFederatedTraining(clients, fedOpt);
  const report = { ...fed, syntheticOnly: true, ...meta(), source, cliOptions: fedOpt, caveat: BEHAVIOR_CAVEAT };
  if (!fed.available) emit(report, `\n联邦训练不可用（${fed.reason}；已完成 ${fed.roundsCompleted || 0} 轮）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n${fedSummary(fed)}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// ondevice
// ---------------------------------------------------------------------------
if (command === 'ondevice') {
  allow([...DATA_KEYS, 'local-lambda', 'global-lambda', 'scratch-lambda', 'resamples', 'seed-bootstrap', 'thresholds', 'fed-rounds', 'clients-per-round', 'fed-local-lambda', 'clip-norm', 'dp', 'epsilon-per-round', 'delta-per-round', 'epsilon-total', 'delta-total', 'fed-seed', 'out']);
  if (positionals.length) fail(`ondevice 不接受位置参数（当前 ${positionals.length} 个）`);
  const dataOpts = dataOptsFromRaw();
  const centralOpts = {};
  const localLambda = floatOpt('local-lambda', 0, 10000, '--local-lambda');
  const globalLambda = floatOpt('global-lambda', 0, 10000, '--global-lambda');
  const scratchLambda = floatOpt('scratch-lambda', 0, 10000, '--scratch-lambda');
  const resamples = intOpt('resamples', 10, 5000, '--resamples');
  const seedBootstrap = intOpt('seed-bootstrap', -2147483648, 2147483647, '--seed-bootstrap');
  const thresholds = thresholdsOpt();
  if (localLambda != null) centralOpts.localLambda = localLambda;
  if (globalLambda != null) centralOpts.globalLambda = globalLambda;
  if (scratchLambda != null) centralOpts.scratchLambda = scratchLambda;
  if (resamples != null) centralOpts.bootstrapResamples = resamples;
  if (seedBootstrap != null) centralOpts.seedBootstrap = seedBootstrap;
  if (thresholds) centralOpts.thresholds = thresholds;
  const fedOpt = fedOptsFromRaw('ondevice');
  const on = simulateOnDevicePersonalization({ dataOpts, central: centralOpts, federated: fedOpt });
  const report = { ...on, ...meta(), source: { kind: 'synthetic', dataOptions: dataOpts }, cliOptions: { central: centralOpts, federated: fedOpt }, caveat: BEHAVIOR_CAVEAT };
  if (!on.available) emit(report, `\n端到端端侧个性化仿真不可用（${on.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const cg = on.centralized.comparisons.localVsGlobal.brierGain; const cs = on.centralized.comparisons.localVsScratch.brierGain;
  const fb = on.federated.comparisons.brierGain;
  const pr = on.privacy;
  const prText = pr.dp ? `ε ${pr.epsilonUsed}/${pr.epsilonTotal}，δ ${pr.deltaUsed}/${pr.deltaTotal}，条目=${pr.entries}，exhausted=${pr.exhausted}` : '未启用 DP（不支出账本）';
  emit(report, `\n端到端端侧个性化（${on.data.subjectsCount} 受试者 × ${on.data.rounds} 轮，calibration ${on.data.calibrationRounds} / holdout ${on.data.evalRounds}）：中心化 local−global ΔBrier=${cg.meanGain} CI95=[${cg.ci95[0]}, ${cg.ci95[1]}] improved=${cg.improved}，local−scratch ΔBrier=${cs.meanGain} improved=${cs.improved}；联邦/DP 端侧 fedLocal−fedGlobal ΔBrier=${fb.meanGain} CI95=[${fb.ci95[0]}, ${fb.ci95[1]}] improved=${fb.improved}；隐私账本 ${prText}；泄漏守卫 holdoutRowsUsedInTraining=${on.leakGuard.holdoutRowsUsedInTraining}${on.warningList.length ? `；告警=${on.warningList.join(',')}` : ''}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// privacy
// ---------------------------------------------------------------------------
if (command === 'privacy') {
  allow(['mechanism', 'sensitivity', 'epsilon', 'delta', 'out']);
  if (positionals.length) fail(`privacy 不接受位置参数（当前 ${positionals.length} 个）`);
  const mechanism = choiceOpt('mechanism', ['gaussian', 'laplace'], '--mechanism') ?? 'gaussian';
  const sensitivity = floatOpt('sensitivity', 1e-12, 1e9, '--sensitivity') ?? 1;
  const epsilon = floatOpt('epsilon', 1e-12, 1e9, '--epsilon') ?? 1;
  const delta = raw.delta != null ? floatOpt('delta', 0, 0.999999, '--delta') : (mechanism === 'gaussian' ? 1e-5 : null);
  const params = { mechanism, sensitivity, epsilon };
  if (delta != null) params.delta = delta;
  const scale = privacyMechanismScale(params);
  const report = { ...scale, syntheticOnly: true, ...meta(), source: { kind: 'parameters' }, cliOptions: params, caveat: BEHAVIOR_CAVEAT };
  if (!scale.available) emit(report, `\n隐私机制校准不可用（${scale.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n隐私机制校准（${scale.mechanism}）：sensitivity=${scale.sensitivity}，ε=${scale.epsilon}${scale.delta != null ? `，δ=${scale.delta}` : ''} → ${scale.scaleName}=${scale.scale}（${scale.formula}）｜仅机制公式/工具链验证，不代表真实差分隐私部署保证；真实数据待 ACC-02`);
}
