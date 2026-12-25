#!/usr/bin/env node
/**
 * scripts/information_eval.mjs — 信息论上限仪表盘离线工具 CLI（候选批次 95 / 第九十五批）
 *
 * 用法：
 *   node scripts/information_eval.mjs simulate [--type gaussian|binary|independent|copy|xor|discrete]
 *        [--rho 0.7] [--p 0.5] [--error-rate 0.1] [--joint '[[..],[..]]'] [--samples 500] [--seed 20261224]
 *        [--method ksg|binned] [--bins 4] [--binning quantile|equal-width] [--categorical] [--k 3]
 *        [--permutations 99] [--out file.json]
 *   node scripts/information_eval.mjs mi data.json [--x x] [--y y] [--method binned|ksg] [--bins 4]
 *        [--binning quantile|equal-width] [--categorical] [--k 3] [--permutations 99] [--seed 42]
 *        [--alpha 0.05] [--min-samples 10] [--max-samples 2000] [--out file.json]
 *   node scripts/information_eval.mjs ablate data.json [--target target] [--modalities a,b,c] [--bins 4]
 *        [--binning quantile|equal-width] [--categorical] [--min-samples 10] [--out file.json]
 *   node scripts/information_eval.mjs ceiling ratings.json [--min-raters 2] [--min-items 2] [--bootstrap 200]
 *        [--seed 42] [--out file.json]
 *   node scripts/information_eval.mjs dashboard data.json [--target target] [--modalities a,b,c]
 *        [--ratings ratings.json] [--method binned|ksg] [--bins 4] [--binning quantile|equal-width]
 *        [--categorical] [--k 3] [--permutations 99] [--seed 42] [--alpha 0.05] [--min-samples 10]
 *        [--bootstrap 200] [--out file.json]
 *
 * 行为：
 *  - simulate：合成已知联合分布样本 → 理论 MI 与分箱/KSG/置换校正估计对照（输出不包含原始样本数组）；
 *  - mi：读取数据（记录数组 [{x,y}]、{x:[],y:[]} 列式、{rows:[]} 或 {samples:[]}）→ 置换偏差校正 MI + 双估计器对照；
 *  - ablate：目标与模态列的联合 MI、逐模态单独/留一 MI、唯一贡献 bits、占比与排行；
 *  - ceiling：多条目标注者评分 → 两两一致率/κ/留一共识准确率/信息上限 bits/占比上限 + 条目 bootstrap CI；
 *  - dashboard：目标熵 + 逐模态置换校正 MI + 模态消融 + 可选人-人噪声上限 + 上限差距汇总；
 *  - 统计退化（空输入/全缺失/样本不足/KSG 打结/全非法评分等）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成联合分布/合成样本/合成评分与工具链验证；不代表真实读心、真实准确率、真实信息上限或实证人类上限；
 *       真实数据待 ACC-02 合规流程。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  INFORMATION_DEFAULTS, simulateJointSamples, mutualInformationBinned,
  mutualInformationKSG, permutationBiasCorrectedMI, shannonEntropy, modalityAblationBits,
  estimateNoiseCeiling, buildInformationDashboard,
} from '../assets/js/information.js';

const USAGE = [
  '用法：node scripts/information_eval.mjs <simulate|mi|ablate|ceiling|dashboard> [选项]',
  '  信息论上限仪表盘离线工具（合成/工具链验证；不代表真实读心、真实准确率、真实信息上限或实证人类上限；真实数据待 ACC-02）',
  '  simulate [--type gaussian|binary|independent|copy|xor|discrete] [--rho 0.7] [--p 0.5] [--error-rate 0.1]',
  '           [--joint \'[[..],[..]]\'] [--samples 500] [--seed 20261224] [--method ksg|binned] [--bins 4]',
  '           [--binning quantile|equal-width] [--categorical] [--k 3] [--permutations 99] [--out file.json]',
  '  mi data.json [--x x] [--y y] [--method binned|ksg] [--bins 4] [--binning quantile|equal-width] [--categorical]',
  '           [--k 3] [--permutations 99] [--seed 42] [--alpha 0.05] [--min-samples 10] [--max-samples 2000] [--out file.json]',
  '  ablate data.json [--target target] [--modalities a,b,c] [--bins 4] [--binning quantile|equal-width] [--categorical]',
  '           [--min-samples 10] [--out file.json]',
  '  ceiling ratings.json [--min-raters 2] [--min-items 2] [--bootstrap 200] [--seed 42] [--out file.json]',
  '  dashboard data.json [--target target] [--modalities a,b,c] [--ratings ratings.json] [--method binned|ksg]',
  '           [--bins 4] [--binning quantile|equal-width] [--categorical] [--k 3] [--permutations 99] [--seed 42]',
  '           [--alpha 0.05] [--min-samples 10] [--bootstrap 200] [--out file.json]',
  '  说明：',
  '    data.json      记录数组 [{target, m1, m2, ...}] 或 { "rows": [...] }；mi 还接受 {x:[],y:[]} 列式与 {samples:[]}',
  '    ratings.json   条目评分数组（每项为评分数组或 {ratings:[...]}）或 {items:[...]} / {annotations:[{item,rater,label}]}',
  '    --method       mi/dashboard 置换校正所用估计器（binned 默认；simulate 对 gaussian 默认 ksg，其余默认 binned）',
  '    --permutations 置换次数（1–2000，默认 ' + INFORMATION_DEFAULTS.permutations + '）；--bootstrap 条目级 bootstrap 次数（10–5000，默认 ' + INFORMATION_DEFAULTS.bootstrapResamples + '）',
  '    --out file.json 写出与 stdout 相同的 JSON',
  '    --help/-h      显示本帮助',
  '  退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['simulate', 'mi', 'ablate', 'ceiling', 'dashboard'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set([
  '--type', '--rho', '--p', '--error-rate', '--joint', '--samples', '--seed', '--method', '--bins', '--binning',
  '--k', '--permutations', '--alpha', '--min-samples', '--max-samples', '--x', '--y', '--target', '--modalities',
  '--min-raters', '--min-items', '--bootstrap', '--ratings', '--out',
]);
const boolFlags = new Set(['--categorical']);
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

const D = INFORMATION_DEFAULTS;
const allow = (valueKeys, boolKeys = []) => {
  for (const k of Object.keys(raw)) if (!valueKeys.includes(k)) fail(`${command} 不支持选项 --${k}`);
  for (const k of Object.keys(bools)) if (!boolKeys.includes(k)) fail(`${command} 不支持选项 --${k}`);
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
const listOpt = (key, label) => {
  if (raw[key] == null) return null;
  const parts = String(raw[key]).split(',').map((s) => s.trim());
  if (parts.some((s) => !s)) fail(`${label} 需要逗号分隔的非空名称（当前 ${raw[key]}）`);
  return parts;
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
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/information_eval.mjs' });
const DEG_NOTE = '（真实数据待 ACC-02）';
const CAVEAT_LINE = '仅合成联合分布/合成样本/合成评分与工具链验证，不代表真实读心、真实准确率、真实信息上限或实证人类上限';

const commonOpts = (keys) => {
  const o = {};
  if (keys.includes('bins')) { const v = intOpt('bins', D.minBins, D.maxBins, '--bins'); if (v != null) o.bins = v; }
  if (keys.includes('binning')) { const v = choiceOpt('binning', ['quantile', 'equal-width'], '--binning'); if (v != null) o.binning = v; }
  if (keys.includes('categorical') && bools.categorical) o.categorical = true;
  if (keys.includes('min-samples')) { const v = intOpt('min-samples', 2, 1000000, '--min-samples'); if (v != null) o.minSamples = v; }
  if (keys.includes('max-samples')) { const v = intOpt('max-samples', 10, D.maxSamples, '--max-samples'); if (v != null) o.maxSamples = v; }
  if (keys.includes('seed')) { const v = intOpt('seed', -2147483648, 2147483647, '--seed'); if (v != null) o.seed = v; }
  if (keys.includes('k')) { const v = intOpt('k', D.minK, D.maxK, '--k'); if (v != null) o.k = v; }
  if (keys.includes('permutations')) { const v = intOpt('permutations', 1, D.maxPermutations, '--permutations'); if (v != null) o.permutations = v; }
  if (keys.includes('alpha')) { const v = floatOpt('alpha', 0.001, 0.5, '--alpha'); if (v != null) o.alpha = v; }
  return o;
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// 记录数据：[{...}] / {rows:[...]} / {samples:[...]}；mi 还接受列式 {x:[],y:[]}
const readRows = (inputFile) => {
  const parsed = readJson(inputFile, '数据文件');
  let rows = null;
  let metaObj = null;
  if (Array.isArray(parsed)) rows = parsed;
  else if (isObj(parsed) && Array.isArray(parsed.rows)) { rows = parsed.rows; metaObj = parsed; }
  else if (isObj(parsed) && Array.isArray(parsed.samples)) { rows = parsed.samples; metaObj = parsed; }
  else fail(`输入结构错误：需要行对象数组或 { "rows": [...] }（当前 ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}）`);
  for (const r of rows) if (!isObj(r)) fail('输入结构错误：数据行必须是对象');
  return { rows, metaObj, parsed };
};

// 评级数据结构校验（允许空 → 统计退化；不允许非数组/非支持形状 → exit 2）
const readRatings = (inputFile) => {
  const parsed = readJson(inputFile, '评分文件');
  const checkItems = (items, allowLong) => {
    if (items.length === 0) return;
    const okItems = items.every((v) => Array.isArray(v));
    const okObjs = items.every((v) => isObj(v) && Array.isArray(v.ratings));
    const okLong = allowLong && items.every((v) => isObj(v) && v.item !== undefined && v.item !== null && ('label' in v || 'value' in v || 'rating' in v));
    if (!okItems && !okObjs && !okLong) fail('评分结构错误：每项须为评分数组、{ "ratings": [...] }，或长表 { "item", "rater"?, "label" }');
  };
  if (Array.isArray(parsed)) checkItems(parsed, true);
  else if (isObj(parsed) && Array.isArray(parsed.items)) checkItems(parsed.items, false);
  else if (isObj(parsed) && Array.isArray(parsed.annotations)) checkItems(parsed.annotations, true);
  else if (isObj(parsed) && Array.isArray(parsed.ratings)) checkItems(parsed.ratings, false);
  else fail('评分结构错误：需要条目数组、{ "items": [...] }、{ "annotations": [...] } 或 { "ratings": [...] }');
  return parsed;
};

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------
if (command === 'simulate') {
  allow(['type', 'rho', 'p', 'error-rate', 'joint', 'samples', 'seed', 'method', 'bins', 'binning', 'k', 'permutations', 'categorical', 'out'], ['categorical']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const type = choiceOpt('type', ['gaussian', 'binary', 'independent', 'copy', 'xor', 'discrete'], '--type') ?? 'gaussian';
  const rhoRaw = floatOpt('rho', -0.999, 0.999, '--rho');
  const pRaw = floatOpt('p', 0.001, 0.999, '--p');
  const errRaw = floatOpt('error-rate', 0, 0.5, '--error-rate');
  const samples = intOpt('samples', 2, D.simMaxSamples, '--samples');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const perms = intOpt('permutations', 1, D.maxPermutations, '--permutations');
  let spec;
  if (type === 'discrete') {
    let jointMatrix = null;
    if (raw.joint != null) {
      try { jointMatrix = JSON.parse(String(raw.joint)); } catch { fail('--joint 需要 JSON 二维数组，如 [[0.25,0],[0,0.25]]'); }
      const jointCols = Array.isArray(jointMatrix) && Array.isArray(jointMatrix[0]) ? jointMatrix[0].length : 0;
      if (!Array.isArray(jointMatrix) || jointMatrix.length === 0 || jointCols === 0
        || !jointMatrix.every((r) => Array.isArray(r) && r.length === jointCols && r.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0))) {
        fail('--joint 需要非负有限数值的等宽非空 JSON 二维矩阵');
      }
    }
    spec = { type: 'discrete', joint: jointMatrix ?? [[0.25, 0], [0, 0.25]] };
  } else spec = type;
  const o = { samples: samples ?? D.simSamples, seed: seed ?? D.simSeed };
  if (rhoRaw != null) o.rho = rhoRaw;
  if (pRaw != null) o.p = pRaw;
  if (errRaw != null) o.errorRate = errRaw;
  const sim = simulateJointSamples(spec, o);
  if (!sim.available) {
    const result = { schema: 'microx-information-simulation', available: false, reason: sim.reason, type: spec && typeof spec === 'object' ? spec.type : spec, ...meta(), options: o, caveat: sim.caveat };
    emit(result, `\n信息论模拟不可用（${result.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const isDiscrete = sim.type !== 'gaussian';
  const method = choiceOpt('method', ['ksg', 'binned'], '--method') ?? (sim.type === 'gaussian' ? 'ksg' : 'binned');
  const bins = intOpt('bins', D.minBins, D.maxBins, '--bins') ?? D.bins;
  const binning = choiceOpt('binning', ['quantile', 'equal-width'], '--binning') ?? D.binning;
  const k = intOpt('k', D.minK, D.maxK, '--k') ?? D.k;
  const permutations = perms ?? D.permutations;
  const forceCategorical = bools.categorical === true;
  const binnedOpts = { bins, binning, categorical: forceCategorical || isDiscrete };
  const binned = mutualInformationBinned(sim.x, sim.y, binnedOpts);
  const ksg = mutualInformationKSG(sim.x, sim.y, { k });
  const permOpts = { ...(method === 'ksg' ? { k } : { bins, binning, categorical: forceCategorical || isDiscrete }), permutations, seed: sim.seed };
  const permutation = permutationBiasCorrectedMI(sim.x, sim.y, { method, ...permOpts });
  const estimators = { binned, ksg, permutation };
  let marginalEntropy = null;
  if (isDiscrete) {
    const counts = new Map();
    for (const v of sim.x) counts.set(v, (counts.get(v) || 0) + 1);
    const h = shannonEntropy([...counts.values()]);
    marginalEntropy = { xBits: h.entropyBits, xCategories: counts.size };
  }
  const result = {
    schema: 'microx-information-simulation', available: true, ...meta(),
    type: sim.type, samples: sim.samples, seed: sim.seed, parameters: sim.parameters,
    theoretical: sim.theoretical, estimators,
    ...(marginalEntropy ? { marginalEntropy } : {}),
    syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only',
    source: { kind: 'synthetic', model: spec }, options: { type, ...o, method, bins: method === 'binned' ? bins : null, binning: method === 'binned' ? binning : null, k: method === 'ksg' ? k : null, permutations },
    caveat: sim.caveat,
  };
  const p = permutation.available ? permutation : null;
  emit(result, `\n信息论模拟（${sim.type}，样本 ${sim.samples}，seed=${sim.seed}）：理论 MI=${sim.theoretical.miBits} bits；分箱 MI（原值/校正）=${binned.available ? binned.miBits : '—'}/${binned.available ? binned.miBitsCorrected : '—'}；KSG=${ksg.available ? ksg.miBits : `不可用(${ksg.reason})`}；置换校正（${method}，${permutations} 次）=${p ? `${p.correctedBits} bits（偏差 ${p.biasEstimateBits}，p=${p.pValue}，${p.significant ? '显著' : '不显著'}）` : `不可用(${permutation.reason})`}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// mi
// ---------------------------------------------------------------------------
if (command === 'mi') {
  allow(['x', 'y', 'method', 'bins', 'binning', 'k', 'permutations', 'seed', 'alpha', 'min-samples', 'max-samples', 'categorical', 'out'], ['categorical']);
  if (positionals.length !== 1) fail(`mi 需要且只需要 1 个数据 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const xKey = raw.x != null ? String(raw.x).trim() : 'x';
  const yKey = raw.y != null ? String(raw.y).trim() : 'y';
  if (!xKey || !yKey) fail('--x/--y 不能为空');
  if (xKey === yKey) fail('--x 与 --y 不能相同');
  const method = choiceOpt('method', ['binned', 'ksg'], '--method') ?? 'binned';
  const opts = commonOpts(['bins', 'binning', 'categorical', 'min-samples', 'max-samples', 'seed', 'k', 'permutations', 'alpha']);
  const parsed = readJson(inputFile, '数据文件');
  let xVals = null;
  let yVals = null;
  let kind = 'records';
  if (Array.isArray(parsed)) {
    for (const r of parsed) if (!isObj(r)) fail('输入结构错误：记录数组的每一项必须是对象');
    if (parsed.length > 0) {
      const hasX = parsed.some((r) => Object.prototype.hasOwnProperty.call(r, xKey));
      const hasY = parsed.some((r) => Object.prototype.hasOwnProperty.call(r, yKey));
      if (!hasX) fail(`输入结构错误：记录中缺少 x 字段 "${xKey}"`);
      if (!hasY) fail(`输入结构错误：记录中缺少 y 字段 "${yKey}"`);
    }
    xVals = parsed.map((r) => r[xKey]);
    yVals = parsed.map((r) => r[yKey]);
  } else if (isObj(parsed) && Array.isArray(parsed.rows)) {
    for (const r of parsed.rows) if (!isObj(r)) fail('输入结构错误：rows 的每一项必须是对象');
    if (parsed.rows.length > 0) {
      if (!parsed.rows.some((r) => Object.prototype.hasOwnProperty.call(r, xKey))) fail(`输入结构错误：rows 中缺少 x 字段 "${xKey}"`);
      if (!parsed.rows.some((r) => Object.prototype.hasOwnProperty.call(r, yKey))) fail(`输入结构错误：rows 中缺少 y 字段 "${yKey}"`);
    }
    xVals = parsed.rows.map((r) => r[xKey]);
    yVals = parsed.rows.map((r) => r[yKey]);
    kind = 'rows';
  } else if (isObj(parsed) && Array.isArray(parsed[xKey]) && Array.isArray(parsed[yKey])) {
    xVals = parsed[xKey];
    yVals = parsed[yKey];
    if (xVals.length !== yVals.length) fail(`输入结构错误：列 "${xKey}"(${xVals.length}) 与 "${yKey}"(${yVals.length}) 长度不一致`);
    kind = 'columns';
  } else if (isObj(parsed) && Array.isArray(parsed.samples)) {
    for (const r of parsed.samples) if (!isObj(r)) fail('输入结构错误：samples 的每一项必须是对象');
    if (parsed.samples.length > 0) {
      if (!parsed.samples.some((r) => Object.prototype.hasOwnProperty.call(r, xKey))) fail(`输入结构错误：samples 中缺少 x 字段 "${xKey}"`);
      if (!parsed.samples.some((r) => Object.prototype.hasOwnProperty.call(r, yKey))) fail(`输入结构错误：samples 中缺少 y 字段 "${yKey}"`);
    }
    xVals = parsed.samples.map((r) => r[xKey]);
    yVals = parsed.samples.map((r) => r[yKey]);
    kind = 'samples';
  } else {
    fail('输入结构错误：需要记录数组 [{x,y}]、{ "rows": [...] }、{ "samples": [...] } 或列式 { "x": [...], "y": [...] }');
  }
  const permutation = permutationBiasCorrectedMI(xVals, yVals, { method, ...opts });
  const binned = method === 'binned' && permutation.available ? permutation.estimator : mutualInformationBinned(xVals, yVals, opts);
  const ksg = method === 'ksg' && permutation.available ? permutation.estimator : mutualInformationKSG(xVals, yVals, { k: opts.k, minSamples: opts.minSamples, maxSamples: opts.maxSamples });
  const result = {
    ...permutation, ...meta(),
    source: { kind, file: inputFile, records: xVals.length, xKey, yKey },
    options: { method, xKey, yKey, ...permutation.options, ...opts },
    estimators: { binned, ksg },
    caveat: permutation.caveat,
  };
  if (!permutation.available) {
    emit(result, `\n置换偏差校正 MI 不可用（${permutation.reason}）｜binned=${binned.available ? binned.miBits : binned.reason}｜ksg=${ksg.available ? ksg.miBits : ksg.reason}｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  emit(result, `\n置换偏差校正 MI（${method}，有效 n=${permutation.n}，${permutation.permutations} 次置换，seed=${permutation.seed}）：观测=${permutation.observedBits} bits，零分布均值=${permutation.nullMeanBits} bits（偏差），校正后=${permutation.correctedBits} bits，p=${permutation.pValue}，z=${permutation.zScore ?? '—'}，${permutation.significant ? '显著' : '不显著'}；对照 binned=${binned.available ? binned.miBits : '—'} / ksg=${ksg.available ? ksg.miBits : '—'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// ablate
// ---------------------------------------------------------------------------
if (command === 'ablate') {
  allow(['target', 'modalities', 'bins', 'binning', 'min-samples', 'categorical', 'out'], ['categorical']);
  if (positionals.length !== 1) fail(`ablate 需要且只需要 1 个数据 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const { rows, metaObj } = readRows(inputFile);
  const objectRows = rows.filter(isObj);
  if (rows.length > 0 && objectRows.length === 0) fail('输入结构错误：数据行必须是对象');
  const target = raw.target != null ? String(raw.target).trim() : (isObj(metaObj) && typeof metaObj.target === 'string' && metaObj.target.trim() ? metaObj.target.trim() : 'target');
  if (!target) fail('--target 不能为空');
  if (rows.length > 0 && !objectRows.some((r) => Object.prototype.hasOwnProperty.call(r, target))) fail(`输入结构错误：数据行中缺少目标字段 "${target}"`);
  const modalities = listOpt('modalities', '--modalities') ?? (isObj(metaObj) && Array.isArray(metaObj.modalities) ? metaObj.modalities : undefined);
  if (Array.isArray(modalities) && rows.length > 0) {
    for (const m of modalities) {
      const key = typeof m === 'string' ? m.trim() : '';
      if (!key) fail('--modalities 需要逗号分隔的非空名称');
      if (!objectRows.some((r) => Object.prototype.hasOwnProperty.call(r, key))) fail(`输入结构错误：数据行中缺少模态字段 "${key}"`);
    }
  }
  const opts = commonOpts(['bins', 'binning', 'categorical', 'min-samples']);
  if (rows.length === 0) {
    const empty = modalityAblationBits([], { target, ...opts });
    emit({ ...empty, ...meta(), source: { kind: 'rows', file: inputFile, rows: 0, target }, options: { target, ...opts }, caveat: empty.caveat }, `\n模态消融 bits 不可用（${empty.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const result0 = modalityAblationBits(rows, { target, modalities, ...opts });
  const result = { ...result0, ...meta(), source: { kind: 'rows', file: inputFile, rows: rows.length, target }, options: { target, modalities: Array.isArray(modalities) ? modalities : null, ...opts }, caveat: result0.caveat };
  if (!result0.available) {
    emit(result, `\n模态消融 bits 不可用（${result0.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  emit(result, `\n模态消融 bits（n=${result0.n}，目标熵 ${result0.targetEntropyBits} bits，联合 MI ${result0.fullBits} bits，Σ单独 ${result0.sumSoloBits} bits，冗余 ${result0.totalRedundancyBits} bits）：${result0.modalities.map((m) => `${m.key}=唯一 ${m.uniqueBits}/单独 ${m.soloBits}/占比 ${(m.share * 100).toFixed(1)}%`).join('；')}；排行 ${result0.ranking.join(' > ')}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// ceiling
// ---------------------------------------------------------------------------
if (command === 'ceiling') {
  allow(['min-raters', 'min-items', 'bootstrap', 'seed', 'out']);
  if (positionals.length !== 1) fail(`ceiling 需要且只需要 1 个评分 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const parsed = readRatings(inputFile);
  const minRaters = intOpt('min-raters', 2, 50, '--min-raters');
  const minItems = intOpt('min-items', 1, 1000000, '--min-items');
  const bootstrap = intOpt('bootstrap', 10, 5000, '--bootstrap');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const opts = { minRaters: minRaters ?? D.minRaters, minItems: minItems ?? D.minItems, bootstrapResamples: bootstrap ?? D.bootstrapResamples, seed: seed ?? D.seed };
  const result0 = estimateNoiseCeiling(parsed, opts);
  const result = { ...result0, ...meta(), source: { kind: 'ratings', file: inputFile }, options: opts, caveat: result0.caveat };
  if (!result0.available) {
    emit(result, `\n人-人一致性噪声上限不可用（${result0.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const b = result0.bootstrap;
  emit(result, `\n人-人一致性噪声上限（条目 ${result0.itemsUsed}，评分 ${result0.ratingsUsed}，类别 ${result0.categories}）：两两一致率=${result0.pairwiseAgreement}（准确率上限代理），机会一致率=${result0.chanceAgreement}，κ=${result0.kappa ?? '—'}，留一共识准确率=${result0.looConsensusAccuracy}；信息上限=${result0.informationCeilingBits} bits（校正 ${result0.informationCeilingCorrectedBits} bits），占标注者熵比例上限=${result0.ceilingFraction ?? '—'}；bootstrap（${b.resamples} 次，有效 ${b.validResamples}）一致率 CI95=${b.pairwiseAgreementCI95 ? `[${b.pairwiseAgreementCI95.join(', ')}]` : '—'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// dashboard
// ---------------------------------------------------------------------------
if (command === 'dashboard') {
  allow(['target', 'modalities', 'ratings', 'method', 'bins', 'binning', 'k', 'permutations', 'seed', 'alpha', 'min-samples', 'max-samples', 'bootstrap', 'categorical', 'out'], ['categorical']);
  if (positionals.length !== 1) fail(`dashboard 需要且只需要 1 个数据 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const { rows, metaObj } = readRows(inputFile);
  const objectRows = rows.filter(isObj);
  if (rows.length > 0 && objectRows.length === 0) fail('输入结构错误：数据行必须是对象');
  const target = raw.target != null ? String(raw.target).trim() : (isObj(metaObj) && typeof metaObj.target === 'string' && metaObj.target.trim() ? metaObj.target.trim() : 'target');
  if (!target) fail('--target 不能为空');
  if (rows.length > 0 && !objectRows.some((r) => Object.prototype.hasOwnProperty.call(r, target))) fail(`输入结构错误：数据行中缺少目标字段 "${target}"`);
  const modalities = listOpt('modalities', '--modalities') ?? (isObj(metaObj) && Array.isArray(metaObj.modalities) ? metaObj.modalities : undefined);
  if (Array.isArray(modalities) && rows.length > 0) {
    for (const m of modalities) {
      const key = typeof m === 'string' ? m.trim() : '';
      if (!key) fail('--modalities 需要逗号分隔的非空名称');
      if (!objectRows.some((r) => Object.prototype.hasOwnProperty.call(r, key))) fail(`输入结构错误：数据行中缺少模态字段 "${key}"`);
    }
  }
  const method = choiceOpt('method', ['binned', 'ksg'], '--method') ?? 'binned';
  const bootstrap = intOpt('bootstrap', 10, 5000, '--bootstrap');
  const opts = { ...commonOpts(['bins', 'binning', 'categorical', 'min-samples', 'max-samples', 'seed', 'k', 'permutations', 'alpha']), method, bootstrapResamples: bootstrap ?? D.bootstrapResamples };
  let ratingsParsed = null;
  if (raw.ratings != null) ratingsParsed = readRatings(raw.ratings);
  if (rows.length === 0) {
    const empty = buildInformationDashboard({ rows: [], target }, {});
    emit({ ...empty, ...meta(), source: { kind: 'rows', file: inputFile, rows: 0, target }, options: { target, ...opts }, caveat: empty.caveat }, `\n信息论仪表盘不可用（${empty.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const result0 = buildInformationDashboard({ rows, target, modalities }, { ...opts, ...(ratingsParsed != null ? { ratings: ratingsParsed } : {}) });
  const result = {
    ...result0, ...meta(),
    source: { kind: 'rows', file: inputFile, rows: rows.length, target, ...(raw.ratings != null ? { ratingsFile: raw.ratings } : {}) },
    options: { target, modalities: Array.isArray(modalities) ? modalities : null, ...opts, ...(ratingsParsed != null ? { ratings: raw.ratings } : {}) },
    caveat: result0.caveat,
  };
  if (!result0.available) {
    emit(result, `\n信息论仪表盘不可用（${result0.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const s = result0.summary;
  const nc = result0.noiseCeiling && result0.noiseCeiling.available ? result0.noiseCeiling : null;
  emit(result, `\n信息论仪表盘（n=${result0.ablation.n}，目标熵 ${result0.target.entropyBits} bits，bins=${opts.bins ?? D.bins}，置换 ${opts.permutations ?? D.permutations} 次）：联合 MI=${s.jointBits} bits；排行 ${result0.ranking.join(' > ')}（top=${result0.topModality}，唯一 ${s.sumUniqueBits} bits，冗余 ${s.totalRedundancyBits} bits）；逐模态置换校正 ${Object.entries(result0.solo).map(([k, v]) => `${k}=${v.available ? `${v.correctedBits}${v.significant ? '*' : ''}` : `(${v.reason})`}`).join(' ')}${nc ? `；人-人噪声上限=${nc.informationCeilingBits} bits（校正 ${nc.informationCeilingCorrectedBits}），差距=${s.ceilingGapBits} bits，达成=${s.ceilingReachedPercent}%${s.ceilingExceeded ? '（超过上限代理，仅当同一评分对象时可比）' : ''}` : ''}｜${CAVEAT_LINE}${DEG_NOTE}`);
}
