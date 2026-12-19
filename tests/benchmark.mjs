/**
 * tests/benchmark.mjs — 微表情检测基准测试框架（EXT-B-02）
 *
 * 用法：
 *   node tests/benchmark.mjs                     # 使用内置合成数据集（可复现）
 *   node tests/benchmark.mjs dataset.json        # 外部数据集：{name, version, frames:[{t,au,eyesClosed,stability,quality}], labels:[{au,tStart,tEnd}]}
 * 输出：检出率、误报率、UF1、延迟等指标（JSON）+ 配置/版本信息，可作为回归基线。
 */
import { readFileSync } from 'node:fs';
import { MicroDetector } from '../assets/js/detector.js';
import { demoFrame } from '../assets/js/demo.js';
import { APP_VERSION } from '../assets/js/version.js';
import { DETECTOR_CONFIG } from '../assets/js/config.js';

const TOL = 0.35;
const file = process.argv[2];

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
  const d = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(d.frames) || !Array.isArray(d.labels)) throw new Error('数据集格式：{frames:[...], labels:[...]}');
  return { name: d.name || 'external', version: d.version || 'unknown', frames: d.frames, labels: d.labels };
}

const ds = loadDataset();
const det = new MicroDetector({ sensitivity: 1 });
const preds = [];
const t0 = performance.now();
for (const f of ds.frames) {
  const res = det.push({ t: f.t, au: f.au, eyesClosed: f.eyesClosed || 0, stability: f.stability ?? 1, quality: f.quality ?? 1 });
  for (const e of res.events) {
    if (e.type === 'macro' || e.artifact) continue;
    preds.push({ au: e.au, tStart: e.tStart, tEnd: e.tEnd, type: e.type, peak: e.activation, latencyMs: (e.tEnd - e.peakT) * 1000 });
  }
}
const elapsed = performance.now() - t0;

const usedPred = new Set();
let TP = 0;
for (const l of ds.labels) {
  const idx = preds.findIndex((p, i) => !usedPred.has(i) && p.au === l.au && Math.abs(p.tStart - l.tStart) <= TOL);
  if (idx >= 0) { usedPred.add(idx); TP++; }
}
const FP = preds.length - usedPred.size;
const FN = ds.labels.length - TP;
const precision = TP + FP ? TP / (TP + FP) : 0;
const recall = TP + FN ? TP / (TP + FN) : 0;
const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
const latencies = preds.filter((_, i) => usedPred.has(i)).map((p) => p.latencyMs).sort((a, b) => a - b);
const avgLatency = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
const report = {
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  dataset: { name: ds.name, version: ds.version, frames: ds.frames.length, labels: ds.labels.length },
  config: { sensitivity: 1, detector: DETECTOR_CONFIG },
  metrics: {
    TP, FP, FN,
    detectionRate: Number(recall.toFixed(3)),
    falseAlarmRate: Number((FP / Math.max(1, ds.frames.length / 30)).toFixed(3)),
    precision: Number(precision.toFixed(3)),
    recall: Number(recall.toFixed(3)),
    f1: Number(f1.toFixed(3)),
    avgLatencyMs: Number(avgLatency.toFixed(1)),
    runtimeMs: Number(elapsed.toFixed(1)),
  },
  predictions: preds.map((p) => ({ au: p.au, tStart: Number(p.tStart.toFixed(2)), type: p.type, peak: Number(p.peak.toFixed(3)) })),
};
console.log(JSON.stringify(report, null, 2));
// 内置合成数据集的回归基线：要求 F1 ≥ 0.8 且误报 ≤ 2
if (!file) {
  const ok = report.metrics.f1 >= 0.8 && FP <= 2;
  console.error(`\n基准回归：${ok ? 'PASS' : 'FAIL'}（F1=${report.metrics.f1}, FP=${FP}, 延迟=${report.metrics.avgLatencyMs}ms）`);
  process.exit(ok ? 0 : 1);
}
