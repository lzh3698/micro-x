#!/usr/bin/env node
/**
 * scripts/fusion_eval.mjs — 多模态概率融合引擎离线工具 CLI（候选批次 96 / 第九十六批）
 *
 * 用法：
 *   node scripts/fusion_eval.mjs simulate [--samples 600] [--seed 20261224]
 *        [--states calm,engaged,stressed] [--modalities face,voice,gaze,behavior]
 *        [--missing-rate 0.1] [--noise-scale 1] [--temp 1] [--out file.json]
 *   node scripts/fusion_eval.mjs reliability calibration.json [--states ...] [--modalities ...]
 *        [--min-samples 5] [--min-weight 0.01] [--ece-bins 10] [--out file.json]
 *   node scripts/fusion_eval.mjs fuse record.json [--mode late|intermediate] [--calibration calib.json]
 *        [--weights face=0.8,voice=0.5] [--weight-policy equal|reliability] [--pool log-linear|linear]
 *        [--states ...] [--prior 0.3,0.3,0.4] [--likelihood-floor 0.02] [--min-weight 0.01]
 *        [--min-available 1] [--out file.json]
 *   node scripts/fusion_eval.mjs eval data.json [--mode late|intermediate] [--calibration calib.json]
 *        [--weights ...] [--weight-policy equal|reliability] [--pool log-linear|linear] [--states ...]
 *        [--prior ...] [--likelihood-floor 0.02] [--min-weight 0.01] [--min-available 1]
 *        [--ece-bins 10] [--no-ablation] [--out file.json]
 *
 * 行为：
 *  - simulate：合成 3 状态 × 4 模态（face=AU/voice=语音/gaze=眼动/behavior=行为）观测，输出 per-row posteriors+features 与缺失；
 *  - reliability：由带标签校准行 {state, posteriors:{m:[...]}} 估计逐模态准确率/Brier skill/ECE/可靠性/建议权重与排行；
 *  - fuse：单条记录融合（late=后验层 log-linear/线性意见池；intermediate=特征经校准集拟合的高斯模型 → 对数似然加权融合）；
 *  - eval：带标签评测集评测（accuracy/Brier/Brier skill/logLoss/ECE/熵）+ 模态消融（full/single[m]/without[m]/唯一贡献）；
 *    --calibration 用于 late 的可靠性估计与 intermediate 的模型拟合；--weight-policy equal 默认 / reliability 可选；
 *  - 统计退化（空/无有效模态/样本不足/缺模型/非法先验等）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成生成模型/合成样本与工具链验证；不代表真实读心、真实多模态观测分布、真实可靠性排序或真实准确率；
 *       真实数据、真实模态可靠性与外部校准仍待 ACC-02 合规流程。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  FUSION_DEFAULTS, simulateMultimodalFusionData, estimateModalityReliability, fitFusionModels,
  fuseLate, fuseIntermediate, evaluateFusion,
} from '../assets/js/fusion.js';

const USAGE = [
  '用法：node scripts/fusion_eval.mjs <simulate|reliability|fuse|eval> [选项]',
  '  多模态概率融合引擎离线工具（合成/工具链验证；不代表真实读心、真实多模态观测分布、真实可靠性排序或真实准确率；真实数据待 ACC-02）',
  '  simulate [--samples 600] [--seed 20261224] [--states calm,engaged,stressed] [--modalities face,voice,gaze,behavior]',
  '           [--missing-rate 0.1] [--noise-scale 1] [--temp 1] [--out file.json]',
  '  reliability calibration.json [--states ...] [--modalities ...] [--min-samples 5] [--min-weight 0.01] [--ece-bins 10] [--out file.json]',
  '  fuse record.json [--mode late|intermediate] [--calibration calib.json] [--weights face=0.8,voice=0.5]',
  '           [--weight-policy equal|reliability] [--pool log-linear|linear] [--states ...] [--prior 0.3,0.3,0.4]',
  '           [--likelihood-floor 0.02] [--min-weight 0.01] [--min-available 1] [--out file.json]',
  '  eval data.json [--mode late|intermediate] [--calibration calib.json] [--weights ...] [--weight-policy equal|reliability]',
  '           [--pool log-linear|linear] [--states ...] [--prior ...] [--likelihood-floor 0.02] [--min-weight 0.01]',
  '           [--min-available 1] [--ece-bins 10] [--no-ablation] [--out file.json]',
  '  说明：',
  '    calibration/data/record JSON：数组或 { "rows": [...] } / { "samples": [...] }；行对象需 state|truth|label|truthIndex 与',
  '      posteriors:{m:[...]}(late) 或 features:{m:number|[number...]}(intermediate)；fuse 的 record.json 为单个对象。',
  '    --mode          late（默认，后验层融合）或 intermediate（特征层高斯似然融合，需 --calibration 或 eval 的校准集）',
  '    --weights       逗号分隔 m=weight（正数），优先于 --weight-policy；--weight-policy equal（默认）或 reliability（启发式，可能过度自信）',
  '    --states/--prior 自定义状态名（≥2 个唯一名称）与先验（与状态数一致、非负、和>0）',
  '    --out file.json 写出与 stdout 相同的 JSON；--help/-h 显示本帮助',
  '  退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['simulate', 'reliability', 'fuse', 'eval'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set([
  '--samples', '--seed', '--states', '--modalities', '--missing-rate', '--noise-scale', '--temp', '--out',
  '--min-samples', '--min-weight', '--ece-bins', '--mode', '--calibration', '--weights', '--weight-policy',
  '--pool', '--prior', '--likelihood-floor', '--min-available',
]);
const boolFlags = new Set(['--no-ablation']);
const raw = {};
const bools = {};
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
  } else if (boolFlags.has(a)) {
    if (Object.prototype.hasOwnProperty.call(bools, a.slice(2))) fail(`${a} 重复指定`);
    bools[a.slice(2)] = true;
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}`);
  } else {
    positionals.push(a);
  }
}

const D = FUSION_DEFAULTS;
const allow = (valueKeys, boolKeysList = []) => {
  for (const k of Object.keys(raw)) if (!valueKeys.includes(k)) fail(`${command} 不支持选项 --${k}`);
  for (const k of Object.keys(bools)) if (!boolKeysList.includes(k)) fail(`${command} 不支持选项 --${k}`);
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
const choiceOpt = (key, choices, label) => {
  if (raw[key] == null) return null;
  const v = String(raw[key]).trim();
  if (!choices.includes(v)) fail(`${label} 仅支持 ${choices.join('|')}（当前 ${raw[key]}）`);
  return v;
};
const listOpt = (key, label, minLen = 1) => {
  if (raw[key] == null) return null;
  const parts = String(raw[key]).split(',').map((s) => s.trim());
  if (parts.some((s) => !s)) fail(`${label} 需要逗号分隔的非空名称（当前 ${raw[key]}）`);
  const uniq = [...new Set(parts)];
  if (uniq.length !== parts.length) fail(`${label} 存在重复名称（当前 ${raw[key]}）`);
  if (uniq.length < minLen) fail(`${label} 至少需要 ${minLen} 个名称（当前 ${raw[key]}）`);
  return uniq;
};
const statesOpt = () => {
  const s = listOpt('states', '--states', 2);
  if (s && s.length > 16) fail(`--states 最多 16 个状态（当前 ${s.length}）`);
  return s || undefined;
};
const weightsOpt = () => {
  if (raw.weights == null) return null;
  const out = {};
  for (const part of String(raw.weights).split(',')) {
    const m = /^([^=,\s]+)=([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(part.trim());
    if (!m) fail(`--weights 需要逗号分隔的 名称=正数（当前 ${raw.weights}）`);
    const w = Number(m[2]);
    if (!Number.isFinite(w) || w <= 0 || w > 1e6) fail(`--weights 中 ${m[1]} 的权重需要 (0, 1e6] 的正数（当前 ${m[2]}）`);
    if (Object.prototype.hasOwnProperty.call(out, m[1])) fail(`--weights 中 ${m[1]} 重复指定`);
    out[m[1]] = w;
  }
  if (Object.keys(out).length === 0) fail('--weights 不能为空');
  return out;
};
const priorOpt = (stateList) => {
  if (raw.prior == null) return undefined;
  const parts = String(raw.prior).split(',').map((s) => s.trim());
  const nums = parts.map((s) => (/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s) ? Number(s) : NaN));
  if (nums.some((v) => !Number.isFinite(v) || v < 0 || v > 1e6)) fail(`--prior 需要逗号分隔的非负数值（当前 ${raw.prior}）`);
  const sum = nums.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) fail(`--prior 之和必须大于 0（当前 ${raw.prior}）`);
  const expected = Array.isArray(stateList) && stateList.length >= 2 ? stateList : D.states;
  if (nums.length !== expected.length) fail(`--prior 长度（${nums.length}）必须与状态数（${expected.length}）一致`);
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
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/fusion_eval.mjs' });
const DEG_NOTE = '（真实数据待 ACC-02）';
const CAVEAT_LINE = '仅合成生成模型/合成样本与工具链验证，不代表真实读心、真实多模态观测分布、真实可靠性排序或真实准确率';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const readRowsFile = (inputFile, label = '数据文件') => {
  const parsed = readJson(inputFile, label);
  let rows = null;
  if (Array.isArray(parsed)) rows = parsed;
  else if (isObj(parsed) && Array.isArray(parsed.rows)) rows = parsed.rows;
  else if (isObj(parsed) && Array.isArray(parsed.samples)) rows = parsed.samples;
  else fail(`输入结构错误：需要行对象数组或 { "rows": [...] } / { "samples": [...] }（当前 ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}）`);
  for (const r of rows) if (!isObj(r)) fail('输入结构错误：数据行必须是对象');
  const rootStates = isObj(parsed) && Array.isArray(parsed.states) ? parsed.states : undefined;
  return { rows, rootStates, parsed };
};
const rowHasSource = (row, mode) => (mode === 'intermediate' ? isObj(row.features) || isObj(row.modalities) : isObj(row.posteriors) || isObj(row.modalities));

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------
if (command === 'simulate') {
  allow(['samples', 'seed', 'states', 'modalities', 'missing-rate', 'noise-scale', 'temp', 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const samples = intOpt('samples', 2, D.maxSamples, '--samples');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const states = statesOpt();
  const modalities = listOpt('modalities', '--modalities');
  if (modalities && modalities.length > 16) fail(`--modalities 最多 16 个（当前 ${modalities.length}）`);
  const missingRate = floatOpt('missing-rate', 0, 0.95, '--missing-rate');
  const noiseScale = floatOpt('noise-scale', 0.1, 5, '--noise-scale');
  const temp = floatOpt('temp', 0.1, 5, '--temp');
  const o = { samples: samples ?? D.samples, seed: seed ?? D.seed };
  if (states) o.states = states;
  if (modalities) o.modalities = modalities;
  if (missingRate != null) o.missingRate = missingRate;
  if (noiseScale != null) o.noiseScale = noiseScale;
  if (temp != null) o.tempScale = temp;
  const sim = simulateMultimodalFusionData(o);
  const result = { ...sim, ...meta(), source: { kind: 'synthetic' }, options: o, caveat: sim.caveat };
  if (!sim.available) emit(result, `\n合成多模态数据不可用（${sim.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const s = sim.summary;
  const miss = sim.modalities.map((m) => `${m}=${s.missingCounts[m]}/${sim.samples}`).join(' ');
  emit(result, `\n合成多模态数据（${sim.samples} 行，seed=${sim.seed}，状态 ${sim.states.join('/')}，模态 ${sim.modalities.join('/')}，缺失率 ${sim.modalities.map((m) => sim.parameters.missingRate[m]).join('/')}）：类别计数 ${Object.entries(s.classCounts).map(([k, v]) => `${k}=${v}`).join(' ')}；缺失 ${miss}；完整行 ${s.completeRows}，含缺失行 ${s.rowsWithAnyMissing}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// reliability
// ---------------------------------------------------------------------------
if (command === 'reliability') {
  allow(['states', 'modalities', 'min-samples', 'min-weight', 'ece-bins', 'out']);
  if (positionals.length !== 1) fail(`reliability 需要且只需要 1 个校准 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const { rows, rootStates } = readRowsFile(inputFile, '校准文件');
  const states = statesOpt() ?? (rootStates && rootStates.length >= 2 ? rootStates : undefined);
  const modalities = listOpt('modalities', '--modalities');
  const minSamples = intOpt('min-samples', 2, 1000000, '--min-samples');
  const minWeight = floatOpt('min-weight', 1e-6, 1, '--min-weight');
  const eceBins = intOpt('ece-bins', 2, 50, '--ece-bins');
  const o = { minSamples: minSamples ?? D.minReliabilitySamples, minWeight: minWeight ?? D.minWeight, eceBins: eceBins ?? D.eceBins };
  if (states) o.states = states;
  if (modalities) o.modalities = modalities;
  const rel = estimateModalityReliability(rows, o);
  const result = { ...rel, ...meta(), source: { kind: 'records', file: inputFile, rows: rows.length }, options: { ...o, states: rel.states || o.states, modalities: modalities ?? null }, caveat: rel.caveat };
  if (!rel.available) emit(result, `\n模态可靠性估计不可用（${rel.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(result, `\n模态可靠性（校准 ${rows.length} 行，有效标签 ${rel.nValidTruth}）：排行 ${rel.ranking.join(' > ')}；${rel.ranking.map((m) => `${m}: acc=${rel.modalities[m].accuracy} brier=${rel.modalities[m].brier} skill/可靠性=${rel.modalities[m].reliability} ECE=${rel.modalities[m].ece} 建议权重=${rel.suggestedWeights[m]}`).join('；')}｜可靠性为样本内估计，建议权重为启发式；${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// 公共：构造校准/权重/先验
// ---------------------------------------------------------------------------
const loadCalibration = () => {
  if (raw.calibration == null) return null;
  const { rows, rootStates } = readRowsFile(raw.calibration, '校准文件');
  return { rows, rootStates, file: raw.calibration };
};

// ---------------------------------------------------------------------------
// fuse
// ---------------------------------------------------------------------------
if (command === 'fuse') {
  allow(['mode', 'calibration', 'weights', 'weight-policy', 'pool', 'states', 'prior', 'likelihood-floor', 'min-weight', 'min-available', 'out']);
  if (positionals.length !== 1) fail(`fuse 需要且只需要 1 个记录 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const mode = choiceOpt('mode', ['late', 'intermediate'], '--mode') ?? 'late';
  const pool = choiceOpt('pool', ['log-linear', 'linear'], '--pool') ?? 'log-linear';
  const weightPolicy = choiceOpt('weight-policy', ['equal', 'reliability'], '--weight-policy') ?? 'equal';
  const states = statesOpt();
  const likelihoodFloor = floatOpt('likelihood-floor', 1e-12, 0.5, '--likelihood-floor');
  const minWeight = floatOpt('min-weight', 1e-6, 1, '--min-weight');
  const minAvailable = intOpt('min-available', 1, 64, '--min-available');
  const parsed = readJson(inputFile, '记录文件');
  if (!isObj(parsed)) fail(`记录结构错误：需要单个记录对象（当前 ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}）`);
  if (mode === 'late') {
    if (!isObj(parsed.posteriors) && !isObj(parsed.modalities)) fail('记录结构错误：late 模式需要对象字段 "posteriors"（或 "modalities"）');
  } else if (!isObj(parsed.features) && !isObj(parsed.modalities)) fail('记录结构错误：intermediate 模式需要对象字段 "features"（或 "modalities" 且含 features）');
  const effStates = states ?? (Array.isArray(parsed.states) ? parsed.states : undefined);
  const prior = priorOpt(effStates);
  let weights = weightsOpt();
  const cal = loadCalibration();
  const optsBase = { states: effStates, prior, likelihoodFloor: likelihoodFloor ?? D.likelihoodFloor, minWeight: minWeight ?? D.minWeight, minAvailable: minAvailable ?? D.minAvailable };
  let result;
  let calibrationFile = null;
  if (mode === 'late') {
    let reliability = null;
    if (cal) {
      calibrationFile = cal.file;
      reliability = estimateModalityReliability(cal.rows, { states: effStates ?? cal.rootStates, minWeight: optsBase.minWeight });
      if (!reliability.available) {
        const failRes = { schema: 'microx-multimodal-fusion', available: false, mode, reason: `calibration-${reliability.reason}`, calibration: { used: false, reliability }, ...meta(), source: { file: inputFile, calibrationFile }, options: optsBase, caveat: reliability.caveat };
        emit(failRes, `\n融合不可用（${failRes.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
      }
      if (!weights && weightPolicy === 'reliability') weights = { ...reliability.suggestedWeights };
    }
    result = fuseLate({ posteriors: parsed.posteriors, modalities: parsed.modalities, prior: parsed.prior, states: parsed.states }, { ...optsBase, pool, weights: weights || undefined });
    result = { ...result, calibration: reliability ? { used: true, source: 'calibration', ranking: reliability.ranking, suggestedWeights: reliability.suggestedWeights } : null };
  } else {
    if (!cal) fail('intermediate 模式需要 --calibration 校准文件（用于拟合逐模态高斯模型）');
    calibrationFile = cal.file;
    const fit = fitFusionModels(cal.rows, { states: effStates ?? cal.rootStates, prior, eceBins: D.eceBins });
    if (!fit.available) {
      emit({ schema: 'microx-multimodal-fusion', available: false, mode, reason: `calibration-${fit.reason}`, calibration: { used: false, models: fit }, ...meta(), source: { file: inputFile, calibrationFile }, options: optsBase, caveat: fit.caveat }, `\n融合不可用（calibration-${fit.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
    }
    if (!weights) weights = weightPolicy === 'reliability' ? { ...fit.suggestedWeights } : Object.fromEntries(Object.keys(fit.modalities).map((k) => [k, 1]));
    result = fuseIntermediate({ features: parsed.features, modalities: parsed.modalities, prior: parsed.prior, states: parsed.states }, { models: fit, ...optsBase, weights });
    result = { ...result, calibration: { used: true, source: 'calibration-models', ranking: fit.ranking, suggestedWeights: fit.suggestedWeights } };
  }
  const finalRes = { ...result, ...meta(), source: { file: inputFile, ...(calibrationFile ? { calibrationFile } : {}) }, options: { mode, pool, weightPolicy, weights: weights || null, ...optsBase }, caveat: result.caveat };
  if (!result.available) emit(finalRes, `\n融合不可用（${result.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(finalRes, `\n${mode === 'late' ? '晚期' : '中期'}融合：后验 [${result.posterior.join(', ')}] → MAP=${result.map}（${result.topProb}），熵 ${result.entropyBits} bits；使用模态 ${result.usedModalities.join('/')}${result.missingModalities && result.missingModalities.length ? `，缺失 ${result.missingModalities.join('/')}` : ''}；冲突等级 ${result.conflict.level}（加权 JSD ${result.conflict.conflictBits} bits，归一化 ${result.conflict.normalizedConflict}）｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// eval
// ---------------------------------------------------------------------------
if (command === 'eval') {
  allow(['mode', 'calibration', 'weights', 'weight-policy', 'pool', 'states', 'prior', 'likelihood-floor', 'min-weight', 'min-available', 'ece-bins', 'no-ablation', 'out'], ['no-ablation']);
  if (positionals.length !== 1) fail(`eval 需要且只需要 1 个评测 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const mode = choiceOpt('mode', ['late', 'intermediate'], '--mode') ?? 'late';
  const pool = choiceOpt('pool', ['log-linear', 'linear'], '--pool') ?? 'log-linear';
  const weightPolicy = choiceOpt('weight-policy', ['equal', 'reliability'], '--weight-policy') ?? 'equal';
  const states = statesOpt();
  const weights = weightsOpt();
  const likelihoodFloor = floatOpt('likelihood-floor', 1e-12, 0.5, '--likelihood-floor');
  const minWeight = floatOpt('min-weight', 1e-6, 1, '--min-weight');
  const minAvailable = intOpt('min-available', 1, 64, '--min-available');
  const eceBins = intOpt('ece-bins', 2, 50, '--ece-bins');
  const { rows, rootStates } = readRowsFile(inputFile, '评测文件');
  if (rows.length > 0 && !rows.some((r) => rowHasSource(r, mode))) {
    fail(`输入结构错误：${mode === 'late' ? 'late 模式需要行字段 "posteriors"' : 'intermediate 模式需要行字段 "features"'}（可用 "modalities" 包装）`);
  }
  const effStates = states ?? (rootStates && rootStates.length >= 2 ? rootStates : undefined);
  const prior = priorOpt(effStates);
  const cal = loadCalibration();
  const o = {
    mode, pool, weightPolicy, states: effStates, prior,
    likelihoodFloor: likelihoodFloor ?? undefined, minWeight: minWeight ?? D.minWeight, minAvailable: minAvailable ?? D.minAvailable,
    eceBins: eceBins ?? D.eceBins, ablation: !bools['no-ablation'],
  };
  if (weights) o.weights = weights;
  if (cal) o.calibration = cal.rows;
  const ev = evaluateFusion(rows, o);
  const usedWeights = weights ?? (ev.weights && Object.keys(ev.weights).length ? ev.weights : null);
  const finalRes = { ...ev, ...meta(), source: { file: inputFile, rows: rows.length, ...(cal ? { calibrationFile: cal.file } : {}) }, options: { mode, pool, weightPolicy, weights: usedWeights, ...(o.states ? { states: o.states } : {}), ...(prior ? { prior } : {}), likelihoodFloor: o.likelihoodFloor ?? D.likelihoodFloor, minWeight: o.minWeight, minAvailable: o.minAvailable, eceBins: o.eceBins, ablation: o.ablation }, caveat: ev.caveat };
  if (!ev.available) emit(finalRes, `\n融合评测不可用（${ev.reason}${ev.calibrationReason ? `：${ev.calibrationReason}` : ''}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const m = ev.metrics;
  const u = ev.ablation && ev.ablation.uniqueContribution ? Object.entries(ev.ablation.uniqueContribution).filter(([, v]) => v).map(([k, v]) => `${k}: Δacc=${v.accuracy}/Δbrier=${v.brier}`).join(' ') : '';
  emit(finalRes, `\n${mode === 'late' ? '晚期' : '中期'}融合评测（${pool}，权重策略 ${weightPolicy}/${ev.weightsSource}，评测 ${ev.nScored} 行）：acc=${m.accuracy} brier=${m.brier} skill=${m.brierSkill} ECE=${m.ece} logLoss=${m.logLoss} 熵=${m.entropyBits} bits；冲突不参与指标；${ev.ablation ? `全模态 vs 单模态最佳 ${ev.ablation.bestSingle ? `${ev.ablation.bestSingle.modality}(acc=${ev.ablation.bestSingle.accuracy}, brier=${ev.ablation.bestSingle.brier})` : '—'}；唯一贡献 ${u || '—'}` : '消融已关闭'}｜${ev.warnings.length ? `告警 ${ev.warnings.join(',')}；` : ''}${CAVEAT_LINE}${DEG_NOTE}`);
}
