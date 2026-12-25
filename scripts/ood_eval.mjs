#!/usr/bin/env node
/**
 * scripts/ood_eval.mjs — OOD / 分布漂移评估 CLI（候选批次 91 / 第八十八批）
 *
 * 用法：
 *   node scripts/ood_eval.mjs reference.json current.json [选项]
 *     [--out report.json] [--strata-key device] [--features AU4,AU7,AU12]
 *     [--alpha 0.05] [--bootstrap 300] [--permutations 200] [--seed 42]
 *     [--drift drift-export.json] [--help]
 *
 * 输入：reference/current 可为样本数组或 { samples: [...] }；样本为 { 特征名: 数值 } 对象或数值数组。
 * 行为：
 *  - fitOodReference(reference) → 评估 current（马氏距离+自助阈值、标准化能量距离置换、逐特征 z/标准差比/缺失通道）；
 *  - --strata-key 按样本字段（或 sample.meta[key]）分层评估并汇总 alarmStrata/insufficientStrata；
 *  - --drift 读取既有校准漂移导出（含 warnings/summary）并合并告警（combineOodAndDrift）；
 *  - 参考样本不足/特征不足/无参考分布时输出 available:false + reason（明确不可用，退出码仍 0）；
 *  - 参数/文件/JSON/样本格式错误退出 2；stdout JSON 与 --out 相同，stderr 摘要。
 * 边界：全部默认阈值为合成夹具验证的分布比较启发式；不代表真实准确率、OOD 保证或诊断/测谎结论（真实阈值待 ACC-02）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  OOD_DEFAULTS, fitOodReference, evaluateOod, evaluateOodStratified, combineOodAndDrift,
} from '../assets/js/ood.js';

const USAGE = [
  '用法：node scripts/ood_eval.mjs reference.json current.json [选项]',
  '  --out file.json          写出评估报告（stdout 输出同一 JSON）',
  '  --strata-key KEY         按样本字段（或 sample.meta[KEY]）分层评估（输出 microx-ood-stratified）',
  '  --features a,b,c         指定特征列（默认自动取数值键/数组下标）',
  '  --alpha X                显著性/告警阈值 (0,0.5]（默认 0.05）',
  '  --bootstrap N            参考马氏距离自助法重采样次数（10–5000，默认 300）',
  '  --permutations N         能量距离置换次数（20–5000，默认 200）',
  '  --seed N                 确定性随机种子（0–4294967295，默认 42）',
  '  --drift file.json        合并校准漂移导出（warnings/summary）为联合告警 combined',
  '  --help                   显示本帮助',
  '退出码：0 完成评估（含明确不可用状态）；2 参数/文件/JSON/样本格式错误。',
].join('\n');
const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const opts = { out: null, strataKey: null, features: null, alpha: null, bootstrap: null, permutations: null, seed: null, drift: null };
const flags = new Set(['--out', '--strata-key', '--features', '--alpha', '--bootstrap', '--permutations', '--seed', '--drift']);
const positionals = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (!flags.has(a)) {
    if (a.startsWith('--')) fail(`未知参数 ${a}\n${USAGE}`);
    positionals.push(a);
    continue;
  }
  const v = args[i + 1];
  if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
  i += 1;
  if (a === '--out') opts.out = v;
  else if (a === '--strata-key') opts.strataKey = v;
  else if (a === '--features') {
    const list = v.split(',').map((x) => x.trim()).filter(Boolean);
    if (list.length < 2) fail(`--features 至少需要 2 个特征名（当前 ${v}）\n${USAGE}`);
    opts.features = list;
  } else if (a === '--alpha') {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 0.5) fail(`--alpha 需要在 (0,0.5] 之间（当前 ${v}）\n${USAGE}`);
    opts.alpha = n;
  } else if (a === '--bootstrap') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 10 || n > 5000) fail(`--bootstrap 需要 10–5000 的整数（当前 ${v}）\n${USAGE}`);
    opts.bootstrap = n;
  } else if (a === '--permutations') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 20 || n > 5000) fail(`--permutations 需要 20–5000 的整数（当前 ${v}）\n${USAGE}`);
    opts.permutations = n;
  } else if (a === '--seed') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) fail(`--seed 需要 0–4294967295 的整数（当前 ${v}）\n${USAGE}`);
    opts.seed = n;
  } else if (a === '--drift') opts.drift = v;
}
if (positionals.length !== 2) fail(`需要且只需要 reference.json 与 current.json 两个位置参数（当前 ${positionals.length} 个）\n${USAGE}`);
const [refFile, curFile] = positionals;

function readSamples(file, label) {
  let raw;
  try { raw = readFileSync(file); } catch (err) { fail(`无法读取${label}（${file}）：${err?.message || err}`); }
  let obj;
  try { obj = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`); }
  let arr;
  if (Array.isArray(obj)) arr = obj;
  else if (obj && typeof obj === 'object' && Array.isArray(obj.samples)) arr = obj.samples;
  else fail(`${label}需要样本数组或 {samples:[...]}（${file}）`);
  if (!arr.length) fail(`${label}样本为空（${file}）`);
  return arr;
}
function readJsonObject(file, label) {
  let raw;
  try { raw = readFileSync(file); } catch (err) { fail(`无法读取${label}（${file}）：${err?.message || err}`); }
  let obj;
  try { obj = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(`${label}必须是 JSON 对象（${file}）`);
  return obj;
}

const refSamples = readSamples(refFile, '参考样本');
const curSamples = readSamples(curFile, '当前样本');
const evalOpts = { ...(opts.features ? { features: opts.features } : {}) };
const model = fitOodReference(refSamples, evalOpts);
const runOpts = {
  ...(opts.alpha != null ? { alpha: opts.alpha } : {}),
  ...(opts.bootstrap != null ? { bootstrap: opts.bootstrap } : {}),
  ...(opts.permutations != null ? { permutations: opts.permutations } : {}),
  ...(opts.seed != null ? { seed: opts.seed } : {}),
  ...(opts.strataKey ? { strataKey: opts.strataKey } : {}),
};
const reportSchema = opts.strataKey ? 'microx-ood-stratified' : 'microx-ood-evaluation';
let evaluation;
if (!model.available) {
  evaluation = {
    available: false, reason: model.reason || 'reference-unavailable', status: 'unavailable', alarm: false, reasons: [],
    caveat: '无可用参考分布/参考样本不足：明确不可用，不产出 OOD 告警；合成/参考分布阈值不代表真实准确率或 OOD 保证。',
    noAccuracyClaim: true,
  };
} else {
  evaluation = opts.strataKey ? evaluateOodStratified(curSamples, model, runOpts) : evaluateOod(curSamples, model, runOpts);
}
let combined = null;
if (opts.drift) {
  const drift = readJsonObject(opts.drift, '校准漂移导出');
  combined = combineOodAndDrift(evaluation, drift);
}
const modelSummary = {
  schema: model.schema, version: model.version, available: model.available, reason: model.reason ?? null,
  features: model.features || [], totalSamples: model.totalSamples ?? refSamples.length, completeSamples: model.completeSamples ?? null,
  minRefSamples: model.minRefSamples ?? null, covarianceShrinkage: model.covarianceShrinkage ?? null,
  featureMissingRates: model.featureMissingRates || null, warnings: model.warnings || [],
};
const report = {
  schema: reportSchema,
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/ood_eval.mjs',
  evidenceLevel: 'synthetic_or_reference_only',
  noAccuracyClaim: true,
  source: {
    reference: { file: path.basename(refFile), samples: refSamples.length },
    current: { file: path.basename(curFile), samples: curSamples.length },
    features: (model && Array.isArray(model.features) && model.features.length) ? model.features : (opts.features || null),
    strataKey: opts.strataKey || null,
    drift: opts.drift ? path.basename(opts.drift) : null,
    options: { alpha: runOpts.alpha ?? OOD_DEFAULTS.alpha, bootstrap: runOpts.bootstrap ?? OOD_DEFAULTS.bootstrap, permutations: runOpts.permutations ?? OOD_DEFAULTS.permutations, seed: runOpts.seed ?? OOD_DEFAULTS.seed },
  },
  model: modelSummary,
  ...evaluation,
  ...(combined ? { combined } : {}),
};
report.schema = reportSchema;
const text = JSON.stringify(report, null, 2);
if (opts.out) {
  try {
    mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    writeFileSync(opts.out, text + '\n', 'utf8');
  } catch (err) { fail(`无法写入 ${opts.out}：${err?.message || err}`); }
}
console.log(text);
const combinedText = combined ? `；联合告警=${combined.combinedAlarm ? 'YES' : 'no'}（OOD=${combined.oodAlarm ? 'Y' : 'n'}，校准漂移=${combined.driftAlarm ? 'Y' : 'n'}）` : '';
if (report.available === false) {
  console.error(`\nOOD 评估不可用（${report.reason}）：不产出告警；参考 ${refSamples.length} 条 / 当前 ${curSamples.length} 条${combinedText} ｜ 仅分布比较工具，不代表真实准确率`);
} else {
  const m = report.mahalanobis || {};
  const e = report.energy || {};
  const st = Array.isArray(report.alarmStrata) ? `；告警分层=[${report.alarmStrata.join(', ')}]；样本不足分层=[${(report.insufficientStrata || []).join(', ')}]` : '';
  console.error(`\nOOD 评估（${report.status}，alarm=${report.alarm ? 'YES' : 'no'}）：reasons=[${(report.reasons || []).join(', ')}]；马氏离群 ${m.outlierCount ?? '—'}（阈值 ${m.threshold ?? '—'}，占比 ${m.outlierFraction ?? '—'}）；能量 p=${e.pValue ?? '—'}（显著=${e.significant ? 'Y' : 'n'}）；特征偏移=${((report.featureDrift || []).filter((f) => f.flaggedMeanShift)).length}；缺失通道 flagged=${report.missing?.flagged ? 'Y' : 'n'}${st}${combinedText} ｜ 合成/参考分布启发式，不代表真实准确率或诊断结论`);
}
process.exit(0);
