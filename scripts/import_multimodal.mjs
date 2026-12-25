#!/usr/bin/env node
/**
 * scripts/import_multimodal.mjs — 多模态同步底座导入与对齐 CLI（候选批次 87 / 第九十批）
 *
 * 用法：
 *   node scripts/import_multimodal.mjs input.csv|jsonl|json [选项]
 *     [--out report.json] [--format auto|csv|jsonl|json] [--modality NAME]
 *     [--grid-rate 4] [--tolerance 0.12] [--grid-start 0] [--duration X]
 *     [--offset X] [--offsets audio=0.2,gaze=-0.1]
 *     [--clock-ref file.json] [--clock-ref-modality audio] [--clock-target-modality gaze]
 *     [--min-anchors 2] [--apply-clock-offset]
 *     [--frames frames.json] [--frame-tolerance 0.12]
 *     [--max-samples 50000] [--help]
 *
 * 输入：CSV / TSV（需 time 列与 modality 列或 --modality）、JSONL 或多模态记录 JSON；
 *       规范模态 audio/gaze/head/eda/ecg/task/ema 与字段别名见 assets/js/multimodal.js。
 * 行为：
 *  - parseMultimodalTable → normalizeMultimodalRecords（无效记录/时间/模态/字段逐项计数并警告）；
 *  - estimateClockOffset（可选 --clock-ref 共享 anchor 估计目标模态时钟偏移；--apply-clock-offset 应用于对齐）；
 *  - alignMultimodalTimeline（按 gridRate 网格对齐，缺失显式 row.missing，不插值/不填补）；
 *  - mergeMultimodalWithFrames（可选 --frames 与既有帧时间轴合并）；
 *  - 记录全部非法/为空 → exit 0 + available:false/reason 与 stderr 明确不可用；
 *  - 参数/文件/JSON/结构/--frames 结构错误退出 2；stdout JSON 与 --out 一致，stderr 摘要。
 * 边界：全部为格式适配/合成夹具验证；对齐与时钟偏移估计不代表真实传感器同步精度、真实准确率或诊断/测谎结论（真实数据待 ACC-02）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  MULTIMODAL_DEFAULTS, normalizeMultimodalRecords, parseMultimodalTable,
  estimateClockOffset, alignMultimodalTimeline, mergeMultimodalWithFrames,
} from '../assets/js/multimodal.js';

const USAGE = [
  '用法：node scripts/import_multimodal.mjs input.csv|jsonl|json [选项]',
  '  --out file.json              写出导入报告（stdout 输出同一 JSON）',
  '  --format auto|csv|jsonl|json 输入格式（默认按扩展名/内容自动判断）',
  '  --modality NAME              默认模态（记录缺 modality 时使用；audio/gaze/head/eda/ecg/task/ema）',
  '  --grid-rate N                对齐网格频率 Hz（0.25–60，默认 4）',
  '  --tolerance X                网格取最近样本容差秒（0.0001–60，默认 0.12）',
  '  --grid-start X               网格起点秒（默认 0）',
  '  --duration X                 网格覆盖时长秒（默认按记录最大校正时间）',
  '  --offset X                   全局时钟偏移秒（|X|≤10；校正 t−X）',
  '  --offsets m=sec,...          按模态时钟偏移（如 audio=0.2,gaze=-0.1；|sec|≤10）',
  '  --clock-ref file.json        参考模态锚点记录（数组或 {records:[...]}，含 anchor）',
  '  --clock-ref-modality NAME    参考模态名（记录自带 modality 时可省略）',
  '  --clock-target-modality NAME 目标模态名（默认记录自带 modality 或 --modality）',
  '  --min-anchors N              偏移估计所需最少共享锚点（1–1000，默认 2）',
  '  --apply-clock-offset         把可用偏移估计应用到目标模态对齐（需 --clock-ref 与明确目标模态）',
  '  --frames file.json           与既有帧数组（[{t,...}] 或 {frames:[...]}）合并',
  '  --frame-tolerance X          帧合并最近网格容差秒（0–3600，默认同 --tolerance）',
  '  --max-samples N              规范化记录上限（1–500000，默认 50000）',
  '  --help                       显示本帮助',
  '退出码：0 完成导入/对齐（含明确不可用状态）；2 参数/文件/JSON/样本结构错误。',
].join('\n');

const fail = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }

const D = MULTIMODAL_DEFAULTS;
const MODALITIES = D.modalities;
const valueFlags = new Set([
  '--out', '--format', '--modality', '--grid-rate', '--tolerance', '--grid-start', '--duration',
  '--offset', '--offsets', '--clock-ref', '--clock-ref-modality', '--clock-target-modality',
  '--min-anchors', '--frames', '--frame-tolerance', '--max-samples',
]);
const boolFlags = new Set(['--apply-clock-offset']);
const raw = {};
const positionals = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (valueFlags.has(a)) {
    const v = args[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值`);
    raw[a.slice(2)] = v;
    i += 1;
  } else if (boolFlags.has(a)) {
    raw[a.slice(2)] = true;
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}`);
  } else {
    positionals.push(a);
  }
}
if (positionals.length !== 1) fail(`需要且只需要 1 个输入文件（当前 ${positionals.length} 个位置参数）`);
const inputFile = positionals[0];

const numOpt = (key, lo, hi, label, { integer = false } = {}) => {
  if (raw[key] == null) return null;
  const n = Number(raw[key]);
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || n < lo || n > hi) {
    fail(`${label} 需要 ${lo}–${hi}${integer ? ' 的整数' : ''}（当前 ${raw[key]}）`);
  }
  return n;
};
const modOpt = (key, label) => {
  if (raw[key] == null) return null;
  const m = String(raw[key]).trim().toLowerCase();
  if (!MODALITIES.includes(m)) fail(`${label} 不是支持的多模态规范名（支持：${MODALITIES.join('/')}；当前 ${raw[key]}）`);
  return m;
};

const formatOpt = raw.format == null ? 'auto' : String(raw.format);
if (!['auto', 'csv', 'jsonl', 'json'].includes(formatOpt)) fail(`--format 仅支持 auto/csv/jsonl/json（当前 ${raw.format}）`);
const modalityOpt = modOpt('modality', '--modality');
const gridRateOpt = numOpt('grid-rate', D.minGridRate, D.maxGridRate, '--grid-rate');
const toleranceOpt = numOpt('tolerance', 0.0001, 60, '--tolerance');
const gridStartOpt = numOpt('grid-start', -1e6, 1e6, '--grid-start');
const durationOpt = numOpt('duration', 0, 1e7, '--duration');
const offsetOpt = numOpt('offset', -D.maxClockOffset, D.maxClockOffset, '--offset');
const minAnchorsOpt = numOpt('min-anchors', 1, 1000, '--min-anchors', { integer: true }) ?? D.minAnchors;
const frameToleranceOpt = numOpt('frame-tolerance', 0, 3600, '--frame-tolerance');
const maxSamplesOpt = numOpt('max-samples', 1, 500000, '--max-samples', { integer: true }) ?? D.maxSamples;
const refModalityOpt = modOpt('clock-ref-modality', '--clock-ref-modality');
const targetModalityOpt = modOpt('clock-target-modality', '--clock-target-modality');
const parsedOffsets = {};
if (raw.offsets != null) {
  for (const piece of String(raw.offsets).split(',')) {
    const eq = piece.indexOf('=');
    if (eq <= 0 || eq === piece.length - 1) fail(`--offsets 需要 m=sec 列表（当前 ${raw.offsets}）`);
    const m = piece.slice(0, eq).trim().toLowerCase();
    const v = Number(piece.slice(eq + 1).trim());
    if (!MODALITIES.includes(m)) fail(`--offsets 含未知模态 ${m}（支持：${MODALITIES.join('/')}）`);
    if (!Number.isFinite(v) || Math.abs(v) > D.maxClockOffset) fail(`--offsets ${m} 需要 |偏移|≤${D.maxClockOffset} 秒（当前 ${piece.slice(eq + 1)}）`);
    parsedOffsets[m] = Number(v.toFixed(6));
  }
}
if (raw['apply-clock-offset'] && !raw['clock-ref']) fail('--apply-clock-offset 需要同时提供 --clock-ref');

function readJsonFile(file, label) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { fail(`无法读取${label}（${file}）：${err?.message || err}`); }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch (err) { fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`); }
}

let inputText;
try { inputText = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取输入文件（${inputFile}）：${err?.message || err}`); }
const parsed = parseMultimodalTable(inputText, { format: formatOpt, modality: modalityOpt, name: path.basename(inputFile) });
if (!parsed.available) fail(`输入文件无法解析为多模态记录（${parsed.reason}）：${inputFile}`);

let framesInput = null;
if (raw.frames) {
  const fobj = readJsonFile(raw.frames, '--frames 帧文件');
  if (Array.isArray(fobj)) framesInput = fobj;
  else if (fobj && typeof fobj === 'object' && Array.isArray(fobj.frames)) framesInput = fobj.frames;
  else fail(`--frames 需要帧数组或 {frames:[...]}（${raw.frames}）`);
}

let clockOffset = null;
let clockRefModResolved = null;
let clockTargetModResolved = null;
const offsetsUsed = { ...parsedOffsets };
let appliedClockOffset = null;
const unavailableStages = [];
if (raw['clock-ref']) {
  const refObj = readJsonFile(raw['clock-ref'], '--clock-ref 参考记录');
  const refList = Array.isArray(refObj)
    ? refObj
    : (refObj && typeof refObj === 'object' && Array.isArray(refObj.records) ? refObj.records
      : (refObj && typeof refObj === 'object' && Array.isArray(refObj.samples) ? refObj.samples : null));
  if (!refList) fail('--clock-ref 需要记录数组或 {records:[...]}/{samples:[...]}');
  const rawModality = (r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    const v = r.modality ?? r.channel;
    return v == null ? null : String(v).trim().toLowerCase();
  };
  const inferSingle = (list) => {
    const mods = new Set();
    for (const r of list) {
      const m = rawModality(r);
      if (MODALITIES.includes(m)) mods.add(m);
    }
    return mods.size === 1 ? [...mods][0] : null;
  };
  const refMod = refModalityOpt || inferSingle(refList);
  const targetMod = targetModalityOpt || modalityOpt || inferSingle(parsed.records);
  clockRefModResolved = refMod;
  clockTargetModResolved = targetMod;
  if (raw['apply-clock-offset'] && !targetMod) {
    fail('--apply-clock-offset 需要 --clock-target-modality、--modality 或输入仅含单一模态以便推断目标模态');
  }
  const filterByModality = (list, mod) => (mod
    ? list.filter((r) => { const m = rawModality(r); return !m || m === mod; })
    : list);
  clockOffset = estimateClockOffset(filterByModality(refList, refMod), filterByModality(parsed.records, targetMod), {
    ...(refMod ? { referenceModality: refMod } : {}),
    ...(targetMod ? { targetModality: targetMod } : {}),
    minAnchors: minAnchorsOpt,
    ...(toleranceOpt != null ? { tolerance: toleranceOpt } : {}),
  });
  if (clockOffset.available && raw['apply-clock-offset']) {
    offsetsUsed[targetMod] = clockOffset.offset;
    appliedClockOffset = { modality: targetMod, offset: clockOffset.offset };
  }
}

const norm = normalizeMultimodalRecords(parsed.records, {
  timeUnit: 'auto', modality: modalityOpt, maxSamples: maxSamplesOpt,
});
const timeline = alignMultimodalTimeline(norm, {
  gridRate: gridRateOpt ?? D.gridRate,
  tolerance: toleranceOpt ?? D.tolerance,
  offsets: offsetsUsed,
  ...(gridStartOpt != null ? { gridStart: gridStartOpt } : {}),
  ...(durationOpt != null ? { duration: durationOpt } : {}),
  ...(offsetOpt != null ? { offset: offsetOpt } : {}),
});
let merged = null;
if (framesInput != null) {
  const useFrameTol = frameToleranceOpt ?? toleranceOpt ?? timeline.tolerance ?? D.tolerance;
  merged = mergeMultimodalWithFrames(timeline, framesInput, { frameTolerance: useFrameTol });
}

const warnings = [];
for (const w of parsed.warnings || []) warnings.push({ stage: 'parse', ...w });
for (const w of norm.warnings || []) warnings.push({ stage: 'records', ...w });
for (const w of timeline.warnings || []) warnings.push({ stage: 'timeline', ...w });
if (merged) for (const w of merged.warnings || []) warnings.push({ stage: 'frames', ...w });
if (merged && !merged.available) {
  warnings.push({ stage: 'frames', code: 'frames-merge-unavailable', reason: merged.reason, message: `帧合并不可用（${merged.reason}）` });
}
if (clockOffset) {
  if (!clockOffset.available) {
    warnings.push({
      stage: 'clock-offset', code: 'clock-offset-unavailable', reason: clockOffset.reason,
      message: `时钟偏移估计不可用（${clockOffset.reason}），未应用估计偏移`,
    });
    unavailableStages.push({ stage: 'clock-offset', reason: clockOffset.reason });
  } else if (raw['apply-clock-offset'] && !appliedClockOffset) {
    warnings.push({ stage: 'clock-offset', code: 'clock-offset-not-applied', message: '时钟偏移估计可用但未应用（缺少目标模态）' });
  }
}
if (merged && !merged.available) unavailableStages.push({ stage: 'frames', reason: merged.reason });
const available = timeline.available === true;
const reason = available ? null : (timeline.reason || norm.reason || 'unavailable');

const report = {
  schema: 'microx-multimodal-import',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/import_multimodal.mjs',
  evidenceLevel: 'synthetic_or_reference_only',
  noAccuracyClaim: true,
  available,
  reason,
  source: {
    file: path.basename(inputFile),
    format: parsed.format,
    rawCount: parsed.rawCount ?? 0,
    skippedLines: parsed.skippedLines ?? 0,
    delimiter: parsed.delimiter ?? null,
    headers: parsed.headers ?? null,
    parseWarnings: parsed.warnings || [],
  },
  options: {
    format: formatOpt, modality: modalityOpt ?? null,
    gridRate: timeline.gridRate ?? gridRateOpt ?? D.gridRate,
    tolerance: timeline.tolerance ?? toleranceOpt ?? D.tolerance,
    gridStart: gridStartOpt ?? 0,
    duration: durationOpt,
    offset: offsetOpt,
    offsets: offsetsUsed,
    appliedClockOffset,
    clockRef: raw['clock-ref'] ? path.basename(raw['clock-ref']) : null,
    clockRefModality: clockRefModResolved,
    clockTargetModality: clockTargetModResolved,
    minAnchors: minAnchorsOpt,
    frames: raw.frames ? path.basename(raw.frames) : null,
    frameTolerance: merged ? merged.tolerance : (frameToleranceOpt ?? toleranceOpt ?? D.tolerance),
    maxSamples: maxSamplesOpt,
    applyClockOffset: raw['apply-clock-offset'] === true,
  },
  records: {
    schema: norm.schema, version: norm.version, available: norm.available, reason: norm.reason,
    totalRaw: norm.totalRaw, counts: norm.counts, timeOrigin: norm.timeOrigin,
    truncated: norm.truncated, skipped: norm.skipped, warnings: norm.warnings,
    records: norm.records,
  },
  ...(clockOffset ? { clockOffset } : {}),
  timeline,
  ...(merged ? { merged } : {}),
  unavailableStages,
  warnings,
  caveat: '多模态导入/对齐仅验证格式适配、显式缺失与时钟偏移校正；合成夹具不代表真实传感器同步精度、真实准确率或诊断/测谎结论（真实数据待 ACC-02）。',
};

const text = JSON.stringify(report, null, 2);
if (raw.out) {
  try {
    mkdirSync(path.dirname(path.resolve(raw.out)), { recursive: true });
    writeFileSync(raw.out, text + '\n', 'utf8');
  } catch (err) { fail(`无法写入 ${raw.out}：${err?.message || err}`); }
}
console.log(text);

if (!available) {
  console.error(`\n多模态导入不可用（${reason}）：原始 ${parsed.rawCount ?? 0} 条，解析跳过 ${parsed.skippedLines ?? 0} 行 ｜ 仅格式适配工具，不代表真实准确率或诊断/测谎结论`);
} else {
  const counts = MODALITIES.map((m) => `${m}:${norm.counts[m] || 0}`).join(' ');
  const al = timeline.alignment;
  const miss = timeline.missingModalities.length ? `缺失模态=[${timeline.missingModalities.join(',')}]` : '无缺失模态';
  const clockText = clockOffset
    ? (clockOffset.available ? `；时钟偏移估计=${clockOffset.offset}s（匹配锚点 ${clockOffset.matches}，残差最大 ${clockOffset.residualMax}s）=` + (appliedClockOffset ? `已应用至 ${appliedClockOffset.modality}` : '未应用') : `；时钟偏移估计不可用（${clockOffset.reason}）`)
    : '';
  const mergedText = merged ? (merged.available ? `；帧合并=${merged.summary.withMultimodal}/${merged.summary.frames}（容差 ${merged.tolerance}s）` : `；帧合并不可用（${merged.reason}）`) : '';
  console.error(`\n多模态导入对齐完成：记录 ${norm.records.length}/${parsed.rawCount ?? 0}（${counts}）；网格 ${timeline.rowCount} 行 @${timeline.gridRate}Hz（匹配 ${al.matchedCells}/${al.totalCells}，未匹配率 ${al.missingRate}，最大偏差 ${al.maxMatchedDeviation}）；${miss}${clockText}${mergedText}；告警 ${warnings.length} 条 ｜ 合成/格式适配工具，不代表真实准确率或诊断/测谎结论`);
}
process.exit(0);
