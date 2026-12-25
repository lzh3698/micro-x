#!/usr/bin/env node
/**
 * scripts/predictive_validity.mjs — 纵向预测效度与决策曲线（DCA）离线分析 CLI（候选批次 94 / 第九十四批）
 *
 * 用法：
 *   node scripts/predictive_validity.mjs records.json [--horizon-key horizon] [--bootstrap 200] [--seed 42]
 *        [--ece-bins 10] [--min-samples 20] [--thresholds 0.05,0.1,...] [--out result.json]
 *
 * 行为：读取记录数组或 { records } / { samples }（每项 { prediction∈[0,1], outcome:0|1, horizon? }），
 * 运行 evaluatePredictiveValidity（AUC+bootstrap CI、Brier/Brier skill、ECE、相关、逻辑重校准截距/斜率、按 horizon 分层）
 * 与 decisionCurveAnalysis（逐阈值净获益、treat-all/treat-none、bootstrap CI、最优阈值与获益范围）；
 * 统计退化（空/非法记录/样本不足/单类结局等）exit 0 且 available:false + reason + stderr 明示；
 * 参数/文件/JSON/结构/写入错误 exit 2；--help/-h exit 0；stdout 与 --out 逐字节一致。
 * 全部为合成/工具链统计管线验证，不代表真实读心、真实临床净获益或真实准确率；真实数据待 ACC-02。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import { VALIDITY_DEFAULTS, DCA_DEFAULTS, evaluatePredictiveValidity, decisionCurveAnalysis } from '../assets/js/eval-governance.js';

const USAGE = [
  '用法：node scripts/predictive_validity.mjs records.json [选项]',
  '  纵向预测效度与决策曲线（DCA）离线分析（合成/工具链验证；不代表真实临床净获益或真实准确率；真实数据待 ACC-02）',
  '  records.json           记录数组或 { "records": [...] } / { "samples": [...] }；每项 { prediction∈[0,1], outcome:0|1, horizon? }',
  '  --horizon-key KEY      纵向分层键（默认 horizon）',
  '  --bootstrap N          bootstrap 重抽样次数（10–5000，默认 ' + VALIDITY_DEFAULTS.bootstrapResamples + '）',
  '  --seed N               随机种子（-2147483648..2147483647，默认 ' + VALIDITY_DEFAULTS.seed + '）',
  '  --ece-bins N           ECE 分箱数（2–100，默认 ' + VALIDITY_DEFAULTS.eceBins + '）',
  '  --min-samples N        最少样本数（2–1000000，默认 ' + VALIDITY_DEFAULTS.minSamples + '）',
  '  --thresholds LIST      DCA 阈值逗号分隔（每个 ∈ (0,1)；默认 0.05–0.95 网格）',
  '  --out file.json        写出与 stdout 相同的 JSON',
  '  --help                 显示本帮助',
  '退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const valueFlags = new Set(['--horizon-key', '--bootstrap', '--seed', '--ece-bins', '--min-samples', '--thresholds', '--out']);
const raw = {};
const positionals = [];
for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === '--help' || a === '-h') { writeSync(1, USAGE + '\n'); process.exit(0); }
  if (valueFlags.has(a)) {
    const v = rawArgs[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值`);
    if (Object.prototype.hasOwnProperty.call(raw, a.slice(2))) fail(`${a} 重复指定`);
    raw[a.slice(2)] = v;
    i += 1;
  } else if (a.startsWith('--')) fail(`未知参数 ${a}`);
  else positionals.push(a);
}
if (positionals.length !== 1) fail(`需要且只需要 1 个数据 JSON 文件（当前 ${positionals.length} 个位置参数）`);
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
  writeSync(1, text + '\n');
  writeSync(2, summary + '\n');
  process.exit(0);
};
const inputFile = positionals[0];
let text;
try { text = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取 ${inputFile}：${err?.message || err}`); }
let parsed;
try { parsed = JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${inputFile}：${err?.message || err}`); }
let records;
if (Array.isArray(parsed)) records = parsed;
else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.records)) records = parsed.records;
else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.samples)) records = parsed.samples;
else fail(`输入结构错误：需要记录数组或 { "records": [...] } / { "samples": [...] }（当前 ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}）`);

const horizonKey = raw['horizon-key'] != null ? String(raw['horizon-key']).trim() : 'horizon';
if (!horizonKey) fail('--horizon-key 不能为空');
const bootstrapResamples = intOpt('bootstrap', 10, 5000, '--bootstrap') ?? VALIDITY_DEFAULTS.bootstrapResamples;
const seed = intOpt('seed', -2147483648, 2147483647, '--seed') ?? VALIDITY_DEFAULTS.seed;
const eceBins = intOpt('ece-bins', 2, 100, '--ece-bins') ?? VALIDITY_DEFAULTS.eceBins;
const minSamples = intOpt('min-samples', 2, 1000000, '--min-samples') ?? VALIDITY_DEFAULTS.minSamples;
let thresholds;
if (raw.thresholds != null) {
  const parts = String(raw.thresholds).split(',').map((s) => s.trim());
  if (!parts.length || parts.some((s) => s === '')) fail('--thresholds 需为逗号分隔的 (0,1) 数值');
  thresholds = parts.map((s) => {
    if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) fail(`--thresholds 含非法数值 ${s}`);
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0 || n >= 1) fail(`--thresholds 每个阈值需在 (0,1)（当前 ${s}）`);
    return n;
  });
}
const optsValidity = { horizonKey, bootstrapResamples, seed, eceBins, minSamples };
const optsDca = { horizonKey, bootstrapResamples, seed, minSamples, thresholds };
const validity = evaluatePredictiveValidity(records, optsValidity);
const dca = decisionCurveAnalysis(records, optsDca);
const ok = validity.available && dca.available;
const result = {
  schema: 'microx-predictive-validity-dca',
  available: ok,
  ...(ok ? {} : { reason: validity.reason || dca.reason || 'analysis-unavailable' }),
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/predictive_validity.mjs',
  source: { file: path.basename(inputFile) },
  predictiveValidity: validity,
  decisionCurve: dca,
  options: {
    horizonKey, bootstrapResamples, seed, eceBins, minSamples,
    thresholds: thresholds || [...DCA_DEFAULTS.thresholds],
  },
  caveat: validity.caveat || dca.caveat,
};
const DEG_NOTE = '（真实数据待 ACC-02）';
if (!ok) {
  emit(result, `\n预测效度/DCA 分析不可用（${result.reason}）｜仅合成/工具链统计管线验证，不代表真实读心、真实临床净获益或真实准确率${DEG_NOTE}`);
}
const v = validity;
const ci = v.aucCi95 && Array.isArray(v.aucCi95.ci) ? `[${v.aucCi95.ci[0]},${v.aucCi95.ci[1]}]` : '—';
const d = dca.summary;
emit(result, `\n纵向预测效度与决策曲线（n=${v.n}，事件率=${v.eventRate}，horizons=${v.horizons.length}）：AUC=${v.auc} CI95=${ci}；Brier=${v.brier}（skill=${v.brierSkill}）ECE=${v.ece}；重校准截距=${v.calibration.intercept} 斜率=${v.calibration.slope}；DCA 最优阈值=${d.optimalThreshold} 最大净获益=${d.maxNetBenefit}，优于 treat-all/零的阈值数=${d.beneficialOverBothCount}（范围 ${d.rangeBeneficialOverBoth ? d.rangeBeneficialOverBoth.join('..') : '无'}）；离群/跳过记录=${v.skipped} ｜仅合成/工具链统计管线验证，不代表真实读心、真实临床净获益或真实准确率${DEG_NOTE}`);
