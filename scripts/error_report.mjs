#!/usr/bin/env node
/**
 * scripts/error_report.mjs — 错误画像与最小复现流水线（路线图批次 84 / 第八十三批）
 *
 * 用法：
 *   node scripts/error_report.mjs dataset.json [选项]
 *     [--predictions preds.json | --from-report benchmark-report.json | --from-pipeline pipeline-report.json]
 *     [--out error-report.json] [--repro-dir repro/] [--top-k 5] [--tol 0.35] [--pad 1.0]
 *     [--max-window-frames 240] [--max-repro 100] [--sens 1]
 *     [--boundary-start-ms 150] [--boundary-end-ms 200] [--low-fps 12] [--help]
 *
 * 输入：
 *  - dataset.json：{ frames:[{subject?,t,au,quality?,stability?,eyesClosed?,blink?,head?}], labels:[{subject?,au,tStart,tEnd?,emotion?}] }；
 *  - 未提供预测输入时：对每名受试者独立初始化 MicroDetector（灵敏度 --sens）在数据集帧上实时检测得到预测；
 *  - --predictions：数组或 {predictions:[...]}（[{subject?,au,tStart,tEnd?,type?,peak?,artifact?}]，artifact 与 macro 事件被排除）；
 *  - --from-report：benchmark 报告（含 predictions[]；缺 subject 的预测按最近帧时间归属受试者，±1s）；
 *  - --from-pipeline：validation_pipeline 生成的 pipeline-report.json；自动定位同目录 benchmark-test.json 并校验
 *    artifactSha256 与数据集 sha256，防止消费被篡改或错配的报告。
 *
 * 输出 schema `microx-error-report`：
 *  - summary（TP/FP/FN/边界偏移数、micro、FAR/min、边界偏移均值/p95/max、复现覆盖）；
 *  - profiles（bySubject/byAU/byEmotion/byEventType/byQuality/byHeadPose/byFps/byDuration/byCategory/byKind）；
 *  - topK（worstSubjects/worstEvents）；errors[]（每条含期望/实际/窗口统计/分类/因子/严重度/minimal repro 窗口）；
 *  - reproConfig 与 caveat/noAccuracyClaim。
 *  - --repro-dir DIR 将含 repro 的错误逐条写成可回放 JSON（DIR/<errorId>.json）。
 * 退出码：0 完成；2 参数/文件/JSON/数据集/预测格式/流水线校验错误。
 * 边界：分类为确定性启发式而非根因证明；合成夹具仅验证定位与最小复现，不代表真实数据结论或真实准确率（真实数据仍待 ACC-02）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import { MicroDetector } from '../assets/js/detector.js';
import { ERROR_PROFILE_DEFAULTS, buildErrorReport } from '../assets/js/error-profile.js';

const USAGE = [
  '用法：node scripts/error_report.mjs dataset.json [选项]',
  '  --predictions file.json  预测数组或 {predictions:[...]}（artifact/macro 事件会被排除）',
  '  --from-report file.json  benchmark 报告（含 predictions[]；缺 subject 时按最近帧时间归属受试者）',
  '  --from-pipeline file.json pipeline-report.json（自动定位并校验同目录 benchmark-test.json 与 dataset sha256）',
  '  --out file.json          写出 microx-error-report（stdout 输出同一 JSON）',
  '  --repro-dir DIR          将含最小复现窗口的错误逐条写出为 DIR/<errorId>.json 可回放 JSON',
  '  --top-k N                Top-K 最差受试者/事件（1–100，默认 5）',
  '  --tol X                  事件匹配容差秒（(0,2]，默认 0.35）',
  '  --pad X                  最小复现窗口前后扩展秒（0–10，默认 1.0）',
  '  --max-window-frames N    每个复现窗口最多保留帧数（10–1000，默认 240）',
  '  --max-repro N            生成最小复现窗口的错误数上限（0–1000，默认 100）',
  '  --sens X                 无预测输入时检测器灵敏度（0.4–2.5，默认 1）',
  '  --boundary-start-ms N    起始边界偏移阈值 ms（(0,5000]，默认 150）',
  '  --boundary-end-ms N      结束边界偏移阈值 ms（(0,5000]，默认 200）',
  '  --low-fps X              低帧率阈值（(0,120]，默认 12）',
  '  --help                   显示本帮助',
  '退出码：0 完成；2 参数/文件/JSON/数据集/预测格式/流水线校验错误。',
].join('\n');

const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }

const opt = {
  out: null, reproDir: null, predictions: null, fromReport: null, fromPipeline: null,
  topK: null, tol: null, pad: null, maxWindowFrames: null, maxRepro: null, sens: null,
  boundaryStartMs: null, boundaryEndMs: null, lowFps: null,
};
const positionals = [];
const valueFlags = new Set(['--out', '--repro-dir', '--predictions', '--from-report', '--from-pipeline', '--top-k', '--tol', '--pad', '--max-window-frames', '--max-repro', '--sens', '--boundary-start-ms', '--boundary-end-ms', '--low-fps']);
const numFlag = (flag, v, lo, hi, { integer = false, loOpen = false } = {}) => {
  const n = Number(v);
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || (loOpen ? n <= lo : n < lo) || n > hi) {
    fail(`${flag} 需要${loOpen ? '(' : '['}${lo}${hi >= 10000 ? '' : `,${hi}]`}${integer ? ' 的整数' : ''}（当前 ${v}）\n${USAGE}`);
  }
  return n;
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (valueFlags.has(a)) {
    const v = args[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
    i += 1;
    if (a === '--out') opt.out = v;
    else if (a === '--repro-dir') opt.reproDir = v;
    else if (a === '--predictions') opt.predictions = v;
    else if (a === '--from-report') opt.fromReport = v;
    else if (a === '--from-pipeline') opt.fromPipeline = v;
    else if (a === '--top-k') opt.topK = numFlag(a, v, 1, 100, { integer: true });
    else if (a === '--tol') opt.tol = numFlag(a, v, 0, 2, { loOpen: true });
    else if (a === '--pad') opt.pad = numFlag(a, v, 0, 10);
    else if (a === '--max-window-frames') opt.maxWindowFrames = numFlag(a, v, 10, 1000, { integer: true });
    else if (a === '--max-repro') opt.maxRepro = numFlag(a, v, 0, 1000, { integer: true });
    else if (a === '--sens') opt.sens = numFlag(a, v, 0.4, 2.5);
    else if (a === '--boundary-start-ms') opt.boundaryStartMs = numFlag(a, v, 0, 5000, { loOpen: true });
    else if (a === '--boundary-end-ms') opt.boundaryEndMs = numFlag(a, v, 0, 5000, { loOpen: true });
    else if (a === '--low-fps') opt.lowFps = numFlag(a, v, 0, 120, { loOpen: true });
    continue;
  }
  if (a.startsWith('--')) fail(`未知参数 ${a}\n${USAGE}`);
  positionals.push(a);
}
if (positionals.length !== 1) fail(`需要且只需要一个 dataset.json 位置参数（当前 ${positionals.length} 个）\n${USAGE}`);
const datasetFile = positionals[0];
const inputModes = [opt.predictions ? 'predictions' : null, opt.fromReport ? 'from-report' : null, opt.fromPipeline ? 'from-pipeline' : null].filter(Boolean);
if (inputModes.length > 1) fail(`--predictions / --from-report / --from-pipeline 只能指定一个（当前：${inputModes.join(', ')}）\n${USAGE}`);

const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');
function readJsonFile(file, label) {
  let raw;
  try { raw = readFileSync(file); } catch (err) { fail(`无法读取${label}（${file}）：${err?.message || err}`); }
  let obj;
  try { obj = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`); }
  return { raw, sha256: sha256Hex(raw), obj };
}

// ---- 数据集 ----
const dsRead = readJsonFile(datasetFile, '数据集');
const dataset = dsRead.obj;
if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset)) fail(`数据集必须是 JSON 对象（${datasetFile}）`);
if (!Array.isArray(dataset.frames)) fail(`数据集缺少 frames 数组（${datasetFile}）`);
if (!Array.isArray(dataset.labels)) fail(`数据集缺少 labels 数组（${datasetFile}）`);
const validLabels = dataset.labels.filter((l) => l && typeof l === 'object' && typeof l.au === 'string' && l.au && Number.isFinite(Number(l.tStart)));
if (!validLabels.length) fail(`数据集没有有效 labels（需要 au 非空字符串与有限 tStart；${datasetFile}）`);

// ---- 预测：检测器 / 预测文件 / benchmark 报告 / pipeline ----
let predictions = [];
let sourceKind = 'detector';
let source = null;
const warnings = [];

if (opt.fromPipeline) {
  const plRead = readJsonFile(opt.fromPipeline, 'pipeline 报告');
  const pl = plRead.obj;
  if (!pl || typeof pl !== 'object' || pl.schema !== 'microx-validation-pipeline') fail(`--from-pipeline 需要 schema='microx-validation-pipeline' 的 pipeline-report.json（${opt.fromPipeline}）`);
  const plDsSha = pl.dataset?.sha256 ?? null;
  if (!plDsSha || plDsSha !== dsRead.sha256) fail(`数据集 sha256（${dsRead.sha256}）与 pipeline 报告记录（${plDsSha ?? '缺失'}）不一致：拒绝使用错配/被篡改的流水线产物`);
  const step = Array.isArray(pl.steps) ? pl.steps.find((s) => s && (s.artifact === 'benchmark-test.json' || s.id === 'benchmark')) : null;
  if (!step || !step.artifact) fail('pipeline 报告中缺少 benchmark-test.json 步骤产物，无法定位预测报告');
  const benchPath = path.join(path.dirname(path.resolve(opt.fromPipeline)), step.artifact);
  const benchRead = readJsonFile(benchPath, 'benchmark 步骤产物');
  if (step.artifactSha256 && step.artifactSha256 !== benchRead.sha256) fail(`benchmark 步骤产物 sha256（${benchRead.sha256}）与 pipeline 记录（${step.artifactSha256}）不一致：拒绝使用被篡改的报告`);
  if (!benchRead.obj || !Array.isArray(benchRead.obj.predictions)) fail(`benchmark 步骤产物缺少 predictions 数组（${benchPath}）`);
  predictions = benchRead.obj.predictions;
  sourceKind = 'pipeline';
  source = {
    kind: 'pipeline',
    dataset: { file: path.basename(datasetFile), sha256: dsRead.sha256, name: dataset.name ?? null, version: dataset.version ?? null, syntheticOnly: dataset.syntheticOnly === true, frames: dataset.frames.length, labels: dataset.labels.length },
    pipeline: {
      file: path.basename(opt.fromPipeline), sha256: plRead.sha256, schema: pl.schema, version: pl.version ?? null, generatedAt: pl.generatedAt ?? null,
      datasetSha256: plDsSha, frozenTestSha256: pl.evaluation?.frozenTestSha256 ?? null,
      benchmarkArtifact: step.artifact, benchmarkArtifactSha256: step.artifactSha256 ?? benchRead.sha256,
      stepIds: Array.isArray(pl.steps) ? pl.steps.map((s) => s && s.id).filter(Boolean) : [],
    },
    predictionsSource: { kind: 'benchmark-report', file: path.basename(benchPath), sha256: benchRead.sha256, count: predictions.length },
  };
} else if (opt.fromReport) {
  const repRead = readJsonFile(opt.fromReport, '评测报告');
  const rep = repRead.obj;
  if (!rep || typeof rep !== 'object' || !Array.isArray(rep.predictions)) fail(`--from-report 需要含 predictions[] 的 benchmark 报告（${opt.fromReport}）；若为 pipeline-report.json 请改用 --from-pipeline`);
  predictions = rep.predictions;
  sourceKind = 'benchmark-report';
  source = {
    kind: 'benchmark-report',
    dataset: { file: path.basename(datasetFile), sha256: dsRead.sha256, name: dataset.name ?? null, version: dataset.version ?? null, syntheticOnly: dataset.syntheticOnly === true, frames: dataset.frames.length, labels: dataset.labels.length },
    report: {
      file: path.basename(opt.fromReport), sha256: repRead.sha256, tool: rep.tool ?? 'tests/benchmark.mjs',
      datasetFrozenSplit: rep.dataset?.frozenSplit ?? null,
      model: rep.model ? { version: rep.model.version ?? null, sha256: rep.model.sha256 ?? null } : null,
      config: rep.config ?? null,
    },
    predictionsSource: { kind: 'benchmark-report', file: path.basename(opt.fromReport), sha256: repRead.sha256, count: predictions.length },
  };
} else if (opt.predictions) {
  const pRead = readJsonFile(opt.predictions, '预测文件');
  const arr = Array.isArray(pRead.obj) ? pRead.obj : (pRead.obj && Array.isArray(pRead.obj.predictions) ? pRead.obj.predictions : null);
  if (!arr) fail(`--predictions 需要预测数组或 {predictions:[...]}（${opt.predictions}）`);
  predictions = arr;
  sourceKind = 'predictions';
  source = {
    kind: 'predictions',
    dataset: { file: path.basename(datasetFile), sha256: dsRead.sha256, name: dataset.name ?? null, version: dataset.version ?? null, syntheticOnly: dataset.syntheticOnly === true, frames: dataset.frames.length, labels: dataset.labels.length },
    predictionsSource: { kind: 'predictions', file: path.basename(opt.predictions), sha256: pRead.sha256, count: predictions.length },
  };
} else {
  // 检测器模式：与 subject_eval/benchmark 同口径，每名受试者独立初始化检测器，排除 macro 与 artifact 事件
  const sens = opt.sens ?? ERROR_PROFILE_DEFAULTS.sensitivity;
  const bySub = new Map();
  for (const f of dataset.frames) {
    if (!f || typeof f !== 'object' || !Number.isFinite(Number(f.t))) continue;
    const key = f.subject != null && f.subject !== '' ? String(f.subject) : '';
    if (!bySub.has(key)) bySub.set(key, []);
    bySub.get(key).push(f);
  }
  for (const [subj, rows] of [...bySub.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.sort((x, y) => Number(x.t) - Number(y.t));
    const det = new MicroDetector({ sensitivity: sens });
    for (const f of rows) {
      const res = det.push({ t: Number(f.t), au: f.au || {}, sides: f.sides, eyesClosed: Number.isFinite(Number(f.eyesClosed)) ? Number(f.eyesClosed) : 0, stability: Number.isFinite(Number(f.stability)) ? Number(f.stability) : 1, quality: Number.isFinite(Number(f.quality)) ? Number(f.quality) : 1 });
      for (const ev of res.events) {
        if (ev.type === 'macro' || ev.artifact) continue;
        predictions.push({ subject: subj || null, au: ev.au, tStart: ev.tStart, tEnd: ev.tEnd, peakT: ev.peakT, peak: ev.peak, type: ev.type });
      }
    }
  }
  sourceKind = 'detector';
  source = {
    kind: 'detector',
    dataset: { file: path.basename(datasetFile), sha256: dsRead.sha256, name: dataset.name ?? null, version: dataset.version ?? null, syntheticOnly: dataset.syntheticOnly === true, frames: dataset.frames.length, labels: dataset.labels.length },
    predictionsSource: { kind: 'detector', sensitivity: sens, count: predictions.length, note: '每名受试者独立初始化 MicroDetector；排除 macro 与 artifact 事件' },
  };
}

// 过滤 artifact/macro 与非法预测（计数并显式警告）
const rawPredCount = predictions.length;
let skippedArtifact = 0;
let skippedMalformed = 0;
const cleaned = [];
for (const p of predictions) {
  if (!p || typeof p !== 'object') { skippedMalformed += 1; continue; }
  if (p.artifact || p.type === 'macro') { skippedArtifact += 1; continue; }
  if (typeof p.au !== 'string' || !p.au || !Number.isFinite(Number(p.tStart))) { skippedMalformed += 1; continue; }
  cleaned.push(p);
}
if (skippedArtifact > 0) warnings.push(`已排除 ${skippedArtifact} 条 artifact/macro 预测（不纳入错误画像）`);
if (skippedMalformed > 0) warnings.push(`已忽略 ${skippedMalformed} 条格式非法预测（缺 au 或有限 tStart）`);
if (sourceKind !== 'detector' && cleaned.length === 0 && rawPredCount > 0) fail(`预测输入没有有效条目（原始 ${rawPredCount} 条，artifact/macro ${skippedArtifact}，非法 ${skippedMalformed}）`);

const report = buildErrorReport({
  dataset, predictions: cleaned, source, warnings,
  features: { singleWeakReject: true, jointEvidence: true },
  sensitivity: opt.sens ?? ERROR_PROFILE_DEFAULTS.sensitivity,
}, {
  topK: opt.topK ?? ERROR_PROFILE_DEFAULTS.topK,
  toleranceSec: opt.tol ?? ERROR_PROFILE_DEFAULTS.toleranceSec,
  windowPadSec: opt.pad ?? ERROR_PROFILE_DEFAULTS.windowPadSec,
  maxWindowFrames: opt.maxWindowFrames ?? ERROR_PROFILE_DEFAULTS.maxWindowFrames,
  maxRepro: opt.maxRepro ?? ERROR_PROFILE_DEFAULTS.maxRepro,
  sensitivity: opt.sens ?? ERROR_PROFILE_DEFAULTS.sensitivity,
  boundaryStartMs: opt.boundaryStartMs ?? ERROR_PROFILE_DEFAULTS.boundaryStartMs,
  boundaryEndMs: opt.boundaryEndMs ?? ERROR_PROFILE_DEFAULTS.boundaryEndMs,
  lowFps: opt.lowFps ?? ERROR_PROFILE_DEFAULTS.lowFps,
});

const text = JSON.stringify(report, null, 2);
if (opt.reproDir) {
  try {
    mkdirSync(path.resolve(opt.reproDir), { recursive: true });
    for (const e of report.errors) {
      if (!e.repro) continue;
      const outPath = path.join(path.resolve(opt.reproDir), `${e.id}.json`);
      writeFileSync(outPath, JSON.stringify(e.repro, null, 2) + '\n', 'utf8');
    }
  } catch (err) {
    fail(`无法写入复现目录 ${opt.reproDir}：${err?.message || err}`);
  }
}
if (opt.out) {
  try {
    mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
    writeFileSync(opt.out, text + '\n', 'utf8');
  } catch (err) {
    fail(`无法写入 ${opt.out}：${err?.message || err}`);
  }
}
console.log(text);
const s = report.summary;
const topCat = report.profiles.byCategory.slice(0, 3).map((c) => `${c.category}=${c.count}`).join(', ') || '无';
const worst = report.topK.worstSubjects[0];
console.error(`\n错误画像（${sourceKind}，${report.source?.dataset?.syntheticOnly ? '合成/未声明真实' : '外部数据集'}）：TP=${s.TP} FP=${s.FP} FN=${s.FN} 边界=${s.boundaryErrors}（共 ${s.totalErrors} 错误，micro F1=${s.micro.f1}）；分类：${topCat}；最差受试者：${worst ? `${worst.subject}(errors=${worst.totalErrors})` : '无'}；最小复现 ${s.errorsWithRepro}/${report.errors.length} 条${s.reproOmitted ? `（省略 ${s.reproOmitted}）` : ''} ｜ 启发式定位，不代表真实数据结论`);
process.exit(0);
