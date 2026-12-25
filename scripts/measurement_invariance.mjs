#!/usr/bin/env node
/**
 * scripts/measurement_invariance.mjs — 测量不变性/DIF 探索性筛查 CLI（候选批次 94 / 第九十四批）
 *
 * 用法：
 *   node scripts/measurement_invariance.mjs data.json [--group-key group] [--min-group-n 8]
 *        [--min-items 3] [--alpha 0.05] [--out result.json]
 *
 * 行为：读取记录数组或 { records } / { samples }（每项 { group|device|language..., items: { item: number } }），
 * 运行 analyzeMeasurementInvariance（configural 筛选 + 锚回归 metric/scalar 联合 Wald + Holm 校正），输出组/题项/
 * 各层不变性结论/overallLevel/difItems；统计退化（空/非法记录/组或题项不足/组样本不足/无方差）exit 0 且
 * available:false + reason + stderr 明示；参数/文件/JSON/结构/写入错误 exit 2；--help/-h exit 0；
 * stdout 与 --out 逐字节一致。全部为探索性锚回归近似与工具链验证，不代表真实公平性/不变性结论；真实数据待 ACC-02。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import { INVARIANCE_DEFAULTS, analyzeMeasurementInvariance } from '../assets/js/eval-governance.js';

const USAGE = [
  '用法：node scripts/measurement_invariance.mjs data.json [选项]',
  '  测量不变性/DIF 探索性筛查（锚回归 + 联合 Wald + Holm；合成/工具链验证；不代表真实公平性/不变性结论；真实数据待 ACC-02）',
  '  data.json           记录数组或 { "records": [...] } / { "samples": [...] }；每项 { group|device|language..., items: { 题项: 数值 } }',
  '  --group-key KEY     分组键（默认 ' + INVARIANCE_DEFAULTS.groupKey + '；可设 device/language/site 等）',
  '  --min-group-n N     每组最少样本数（2–100000，默认 ' + INVARIANCE_DEFAULTS.minGroupN + '）',
  '  --min-items N       最少题项数（2–1000，默认 ' + INVARIANCE_DEFAULTS.minItems + '）',
  '  --alpha X           显著性水平（1e-6–0.5，默认 ' + INVARIANCE_DEFAULTS.alpha + '）',
  '  --out file.json     写出与 stdout 相同的 JSON',
  '  --help              显示本帮助',
  '退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const valueFlags = new Set(['--group-key', '--min-group-n', '--min-items', '--alpha', '--out']);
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
const D = INVARIANCE_DEFAULTS;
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

const groupKey = raw['group-key'] != null ? String(raw['group-key']).trim() : D.groupKey;
if (!groupKey) fail('--group-key 不能为空');
const minGroupN = intOpt('min-group-n', 2, 100000, '--min-group-n') ?? D.minGroupN;
const minItems = intOpt('min-items', 2, 1000, '--min-items') ?? D.minItems;
const alpha = floatOpt('alpha', 1e-6, 0.5, '--alpha') ?? D.alpha;
const opts = { groupKey, minGroupN, minItems, alpha };
const core = analyzeMeasurementInvariance(records, opts);
const result = {
  ...core,
  schema: 'microx-eval-governance-invariance',
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/measurement_invariance.mjs',
  source: { file: path.basename(inputFile) },
  options: opts,
};
const DEG_NOTE = '（真实数据待 ACC-02）';
if (!core.available) {
  emit(result, `\n测量不变性筛查不可用（${core.reason}）｜仅工具链/探索性锚回归，不代表真实公平性或不变性结论${DEG_NOTE}`);
}
const metricTxt = core.metric.passed ? '通过' : `未通过(${core.metric.nonInvariantItems.join(',') || 'n/a'})`;
const scalarTxt = core.scalar.passed ? '通过' : `未通过(${core.scalar.nonInvariantItems.join(',') || 'n/a'})`;
emit(result, `\n测量不变性筛查（${core.groupCount} 组 × ${core.itemCount} 题项，n=${core.n}，skipped=${core.skipped}，groupKey=${core.groupKey}，alpha=${core.design.alpha}）：configural=${core.configural.passed ? '通过' : '未通过'}；metric=${metricTxt}；scalar=${scalarTxt}；overallLevel=${core.overallLevel}；DIF 题项=${core.difItems.length ? core.difItems.join(',') : '无'} ｜探索性锚回归近似，不代表真实公平性/不变性结论${DEG_NOTE}`);
