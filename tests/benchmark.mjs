/**
 * tests/benchmark.mjs — 微表情检测基准测试框架（EXT-B-02）
 *
 * 用法：
 *   node tests/benchmark.mjs                     # 使用内置合成数据集（可复现）
 *   node tests/benchmark.mjs dataset.json        # 外部数据集：{name, version, frames:[{t,au,eyesClosed,stability,quality}], labels:[{au,tStart,tEnd}]}
 *   node tests/benchmark.mjs dataset.json --split-manifest split/manifest.json --split-part test
 *                                               # 校验数据集字节与冻结清单 files.<part>.sha256、split 元数据及受试者归属，
 *                                               # 通过后在 dataset.frozenSplit 写入清单/原始数据/子集 sha256、seed、part 溯源
 * 输出：事件级 TP/FP/FN、检出率/误报率、FAR/min、precision/recall/F1、帧级 spotting UF1/UAR、
 *   延迟与边界误差、per-AU 指标、情绪指标、数据/模型版本与配置（JSON），可作为回归基线。
 */
import { readFileSync } from 'node:fs';
import { MicroDetector } from '../assets/js/detector.js';
import { decodeEmotions } from '../assets/js/psych.js';
import { APP_VERSION } from '../assets/js/version.js';
import { DETECTOR_CONFIG } from '../assets/js/config.js';
import { reliabilityBins, fitPlattScaling } from '../assets/js/reliability.js';
import { spottingMetrics } from '../assets/js/spotting.js';
import { sha256Hex, verifyFrozenSplit } from '../scripts/lib/split_manifest.mjs';

const TOL = 0.35;
const argv = process.argv.slice(2);
let file = null;
let splitManifestFile = null;
let splitPart = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--split-manifest' || a === '--split-part') {
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) { console.error(`${a} 需要参数值`); process.exit(2); }
    i += 1;
    if (a === '--split-manifest') splitManifestFile = v; else splitPart = v;
  } else if (a.startsWith('--')) {
    console.error(`未知参数 ${a}`); process.exit(2);
  } else if (!file) file = a;
  else { console.error('只能指定一个数据集文件'); process.exit(2); }
}
if (splitManifestFile && !file) { console.error('--split-manifest 需要同时指定外部数据集文件（不支持内置合成集）'); process.exit(2); }
if (splitPart && !splitManifestFile) { console.error('--split-part 需要与 --split-manifest 同时使用'); process.exit(2); }
if (splitManifestFile && !splitPart) { console.error('--split-manifest 需要同时指定 --split-part train|val|test'); process.exit(2); }
let datasetSha256 = null;
let frozenSplit = null;
let modelManifest = null;
try {
  modelManifest = JSON.parse(readFileSync(new URL('../models/model-manifest.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
} catch {
  modelManifest = null;
}

function syntheticDataset() {
  const frames = [];
  const labels = [];
  const bursts = [
    { at: 5.4, specs: [['AU4', 0.5], ['AU7', 0.35], ['AU23', 0.3]] },
    { at: 9.9, specs: [['AU12', 0.34], ['AU14', 0.5], ['AU17', 0.22]] },
    { at: 13.4, specs: [['AU9', 0.62], ['AU10', 0.5]] },
    { at: 17.2, specs: [['AU1', 0.45], ['AU4', 0.3]] },
    { at: 21.0, specs: [['AU5', 0.5], ['AU7', 0.3]] },
    { at: 24.6, specs: [['AU12', 0.5], ['AU6', 0.4]] },
  ];
  const fps = 30;
  for (let i = 0; i < 30 * fps; i++) {
    const t = i / fps;
    const au = {};
    for (const b of bursts) {
      const g = Math.exp(-((t - b.at) ** 2) / (2 * 0.085 * 0.085));
      if (g > 0.004) for (const [k, v] of b.specs) au[k] = Math.max(au[k] || 0, v * g);
    }
    frames.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 });
  }
  for (const b of bursts) for (const [au] of b.specs) labels.push({ au, tStart: b.at, tEnd: b.at + 0.3 });
  return { name: 'builtin-demo-synthetic', version: '1', frames, labels };
}

function loadDataset() {
  if (!file) return syntheticDataset();
  let raw;
  try {
    raw = readFileSync(file);
  } catch (err) {
    console.error(`无法读取数据集（${file}）：${err?.message || err}`);
    process.exit(2);
  }
  let d;
  try {
    d = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`数据集不是有效 JSON（${file}）：${err?.message || err}`);
    process.exit(2);
  }
  if (!d || !Array.isArray(d.frames) || !Array.isArray(d.labels)) {
    console.error('数据集格式：{frames:[...], labels:[...]}');
    process.exit(2);
  }
  datasetSha256 = sha256Hex(raw);
  if (splitManifestFile) {
    try {
      frozenSplit = verifyFrozenSplit({
        manifestFile: splitManifestFile, part: splitPart, datasetFile: file, datasetBytes: raw, datasetParsed: d,
      });
    } catch (err) {
      console.error(`冻结划分校验失败：${err?.message || err}`);
      process.exit(2);
    }
  }
  return { name: d.name || 'external', version: d.version || 'unknown', frames: d.frames, labels: d.labels };
}

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const ratio = (a, b) => (b > 0 ? a / b : 0);
const f1Of = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))];
}

const ds = loadDataset();
const det = new MicroDetector({ sensitivity: 1 });
const preds = [];
const t0 = performance.now();
for (const f of ds.frames) {
  const res = det.push({ t: f.t, au: f.au, eyesClosed: f.eyesClosed || 0, stability: f.stability ?? 1, quality: f.quality ?? 1 });
  for (const e of res.events) {
    if (e.type === 'macro' || e.artifact) continue;
    const emo = decodeEmotions({ [e.au]: e.activation });
    preds.push({
      au: e.au, tStart: e.tStart, tEnd: e.tEnd, type: e.type, peak: e.activation,
      latencyMs: (e.tEnd - e.peakT) * 1000,
      emotion: emo.top.key,
      emotionConfidence: emo.max,
    });
  }
}
const elapsed = performance.now() - t0;

// ACC-18：事件级匹配（同 AU 且起始时间在容差内，一对一），并记录边界误差
const usedPred = new Set();
const matched = [];
const matchedLabels = new Set();
for (let li = 0; li < ds.labels.length; li++) {
  const l = ds.labels[li];
  const idx = preds.findIndex((p, i) => !usedPred.has(i) && p.au === l.au && Math.abs(p.tStart - l.tStart) <= TOL);
  if (idx >= 0) {
    usedPred.add(idx);
    matchedLabels.add(li);
    matched.push({ label: l, pred: preds[idx] });
  }
}
const TP = matched.length;
const FP = preds.length - usedPred.size;
const FN = ds.labels.length - TP;
const precision = ratio(TP, TP + FP);
const recall = ratio(TP, TP + FN);
const f1 = f1Of(precision, recall);
const latencies = matched.map((m) => m.pred.latencyMs).sort((a, b) => a - b);
const avgLatency = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
const boundaryAbsStart = matched.map((m) => Math.abs(m.pred.tStart - m.label.tStart) * 1000);
const boundaryAbsEnd = matched.map((m) => Math.abs((m.pred.tEnd ?? m.pred.tStart) - (m.label.tEnd ?? m.label.tStart)) * 1000);
const boundarySignedStart = matched.map((m) => (m.pred.tStart - m.label.tStart) * 1000);
const allTimes = ds.frames.map((f) => f.t).filter(Number.isFinite);
const durationSec = allTimes.length ? Math.max(0, Math.max(...allTimes) - Math.min(...allTimes)) : 0;
// EXT-B-02：帧级 spotting 指标（UF1/UAR，AU 不参与；interval-level 事件指标仍见 TP/FP/FN 与 perAU）
const spotting = spottingMetrics(allTimes, ds.labels, preds);

// ACC-18：per-AU 指标
const auSet = [...new Set([...ds.labels.map((l) => l.au), ...preds.map((p) => p.au)])].sort();
const perAU = {};
for (const au of auSet) {
  const lTotal = ds.labels.filter((l) => l.au === au).length;
  const pTotal = preds.filter((p) => p.au === au).length;
  const tp = matched.filter((m) => m.label.au === au).length;
  const fp = pTotal - tp;
  const fn = lTotal - tp;
  const p = ratio(tp, tp + fp), r = ratio(tp, tp + fn);
  perAU[au] = { labels: lTotal, predictions: pTotal, TP: tp, FP: fp, FN: fn, precision: round(p), recall: round(r), f1: round(f1Of(p, r)) };
}

// ACC-18：情绪 balanced accuracy（仅当标签含 emotion 字段；内置合成集无情绪标签时为 null）
const emoLabels = ds.labels.filter((l) => l.emotion);
let emotionBalancedAccuracy = null;
let emotionCalibration = null;
const emotionConfusion = {};
if (emoLabels.length) {
  const classes = [...new Set(emoLabels.map((l) => l.emotion))];
  let recallSum = 0;
  for (const cls of classes) {
    const total = emoLabels.filter((l) => l.emotion === cls).length;
    const hits = matched.filter((m) => m.label.emotion === cls && m.pred.emotion === cls).length;
    const r = ratio(hits, total);
    recallSum += r;
    emotionConfusion[cls] = { total, hits, recall: round(r) };
  }
  emotionBalancedAccuracy = round(recallSum / classes.length);
  // ACC-11：校准曲线（可靠性分箱 + ECE/Brier）与 Platt 缩放参数
  const confPairs = matched
    .filter((m) => m.label.emotion)
    .map((m) => ({ confidence: m.pred.emotionConfidence, correct: m.pred.emotion === m.label.emotion }));
  emotionCalibration = {
    reliability: reliabilityBins(confPairs, 5),
    platt: fitPlattScaling(confPairs),
  };
}

// ACC-18：受试者信息检查（真实数据集应提供 subject 字段以支持按受试者划分/LOSO）
const subjectIds = [...new Set(ds.labels.map((l) => l.subject).filter((s) => s != null))];
const datasetWarnings = [];
if (file && !subjectIds.length) datasetWarnings.push('外部数据集未提供 labels[].subject：无法做受试者级划分/交叉验证，结果只能作为 smoke test');

const report = {
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  dataset: {
    name: ds.name, version: ds.version, frames: ds.frames.length, labels: ds.labels.length,
    durationSec: round(durationSec, 2),
    syntheticOnly: !file,
    sha256: datasetSha256,
    subjectCount: subjectIds.length,
    subjectAware: subjectIds.length > 0,
    warnings: datasetWarnings,
    ...(frozenSplit ? { frozenSplit } : {}),
  },
  model: modelManifest ? {
    name: modelManifest.name || null,
    version: modelManifest.version || null,
    file: modelManifest.file || null,
    bytes: modelManifest.bytes ?? null,
    sha256: modelManifest.sha256 || null,
    runtime: modelManifest.runtime || null,
  } : null,
  evaluation: {
    toleranceSec: TOL,
    syntheticSmokeOnly: !file,
    crossValidation: 'none (single training-free rule config; real data should use subject-level LOSO/train-val-test)',
    metricDefinitions: {
      eventMatch: 'same AU and |pred.tStart - label.tStart| <= toleranceSec, greedy one-to-one',
      detectionRate: 'event-level recall = TP / (TP + FN)',
      falseAlarmRate: 'FP / max(durationSec, 1) (legacy per-second rate)',
      falseAlarmsPerMinute: 'FP / (durationSec / 60)',
      uf1: 'frame-level spotting unweighted F1: 2*TP / (2*TP + FP + FN); frame positive if t within any label interval (all AUs), predicted positive if t within any prediction interval [tStart, tEnd]',
      uar: 'frame-level spotting unweighted average recall: (sensitivity + specificity) / 2 using the same frame-level TP/FP/FN/TN',
      spottingSamples: 'frame counts over dataset frame timestamps: total = positives + negatives, predicted = TP + FP',
      latencyMs: '(pred.tEnd - pred.peakT) * 1000; p50/p95 over matched events',
      boundaryErrorMs: '|pred - label| start/end in ms, mean and p95 over matched events',
      perAU: 'per-AU event-level precision/recall/F1',
      emotionBalancedAccuracy: 'macro recall over emotion-labeled events (null if dataset has no emotion labels)',
    },
  },
  config: { sensitivity: 1, detector: DETECTOR_CONFIG },
  metrics: {
    TP, FP, FN,
    detectionRate: round(recall),
    falseAlarmRate: round(ratio(FP, Math.max(durationSec, 1))),
    falseAlarmsPerMinute: round(ratio(FP, durationSec / 60)),
    precision: round(precision),
    recall: round(recall),
    f1: round(f1),
    uf1: round(spotting.uf1),
    uar: round(spotting.uar),
    spotting: {
      total: spotting.total, positives: spotting.positives, negatives: spotting.negatives,
      predicted: spotting.predicted, TP: spotting.TP, FP: spotting.FP, FN: spotting.FN, TN: spotting.TN,
      precision: round(spotting.precision), recall: round(spotting.recall), specificity: round(spotting.specificity),
    },
    avgLatencyMs: round(avgLatency, 1),
    latencyP50Ms: round(quantile(latencies, 0.5), 1),
    latencyP95Ms: round(quantile(latencies, 0.95), 1),
    boundaryErrorStartMs: round(boundaryAbsStart.length ? boundaryAbsStart.reduce((a, b) => a + b, 0) / boundaryAbsStart.length : 0, 1),
    boundaryErrorEndMs: round(boundaryAbsEnd.length ? boundaryAbsEnd.reduce((a, b) => a + b, 0) / boundaryAbsEnd.length : 0, 1),
    boundaryBiasStartMs: round(boundarySignedStart.length ? boundarySignedStart.reduce((a, b) => a + b, 0) / boundarySignedStart.length : 0, 1),
    boundaryErrorP95Ms: round(quantile(boundaryAbsStart.slice().sort((a, b) => a - b), 0.95), 1),
    emotionBalancedAccuracy,
    runtimeMs: round(elapsed, 1),
  },
  perAU,
  emotionConfusion: emoLabels.length ? emotionConfusion : null,
  emotionCalibration,
  predictions: preds.map((p) => ({ au: p.au, tStart: p.tStart, tEnd: p.tEnd, type: p.type, peak: Number(p.peak.toFixed(3)) })),
};
console.log(JSON.stringify(report, null, 2));
// 内置合成数据集的回归基线：要求事件级 F1 ≥ 0.8、FP ≤ 2 且帧级 spotting 指标可复现
if (!file) {
  const ok = report.metrics.f1 >= 0.8 && FP <= 2 && Number.isFinite(report.metrics.uf1) && Number.isFinite(report.metrics.uar)
    && report.metrics.uf1 >= 0.5 && report.metrics.uar >= 0.7;
  console.error(`\n基准回归：${ok ? 'PASS' : 'FAIL'}（F1=${report.metrics.f1}, FP=${FP}, UF1=${report.metrics.uf1}, UAR=${report.metrics.uar}, 延迟=${report.metrics.avgLatencyMs}ms p95=${report.metrics.latencyP95Ms}ms）`);
  process.exit(ok ? 0 : 1);
}
