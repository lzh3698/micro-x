/**
 * scripts/fps_compare.mjs — 30fps / 60fps 召回与延迟差异评估（ACC-09）
 *
 * 用法：node scripts/fps_compare.mjs [--json]
 * 说明：使用同一组高斯脉冲在不同采样率下生成帧序列，比较事件级召回、延迟、边界误差；
 * 内置合成场景仅用于量化帧率影响与冒烟，不代表真实数据准确率。
 */
import { MicroDetector } from '../assets/js/detector.js';
import { APP_VERSION } from '../assets/js/version.js';

const bursts = [
  { at: 3.0, sigma: 0.04, specs: [['AU4', 0.5], ['AU7', 0.36]] },
  { at: 5.5, sigma: 0.055, specs: [['AU12', 0.5], ['AU6', 0.38]] },
  { at: 8.0, sigma: 0.07, specs: [['AU9', 0.6], ['AU10', 0.48]] },
  { at: 10.5, sigma: 0.05, specs: [['AU1', 0.45], ['AU4', 0.3]] },
  { at: 13.0, sigma: 0.06, specs: [['AU5', 0.48], ['AU7', 0.32]] },
  { at: 15.5, sigma: 0.045, specs: [['AU12', 0.45], ['AU14', 0.32], ['AU17', 0.2]] },
];
const labels = [];
for (const b of bursts) for (const [k] of b.specs) labels.push({ au: k, tStart: b.at, tEnd: b.at + 0.3 });

function makeFrames(fps, duration = 18) {
  const frames = [];
  const n = Math.round(duration * fps);
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    const au = {};
    for (const b of bursts) {
      const g = Math.exp(-((t - b.at) ** 2) / (2 * b.sigma * b.sigma));
      if (g > 0.004) for (const [k, v] of b.specs) au[k] = Math.max(au[k] || 0, v * g);
    }
    frames.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 });
  }
  return frames;
}

function evalFps(fps) {
  const frames = makeFrames(fps);
  const det = new MicroDetector({ sensitivity: 1 });
  const preds = [];
  for (const f of frames) {
    for (const e of det.push({ t: f.t, au: f.au, eyesClosed: 0, stability: 1, quality: 1 }).events) {
      if (e.type === 'macro' || e.artifact) continue;
      preds.push({ au: e.au, tStart: e.tStart, tEnd: e.tEnd, latencyMs: (e.tEnd - e.peakT) * 1000 });
    }
  }
  const used = new Set();
  const matched = [];
  for (const l of labels) {
    const idx = preds.findIndex((p, i) => !used.has(i) && p.au === l.au && Math.abs(p.tStart - l.tStart) <= 0.35);
    if (idx >= 0) { used.add(idx); matched.push({ l, p: preds[idx] }); }
  }
  const TP = matched.length, FP = preds.length - TP, FN = labels.length - TP;
  const precision = TP + FP ? TP / (TP + FP) : 0;
  const recall = TP + FN ? TP / (TP + FN) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const lat = matched.map((m) => m.p.latencyMs).sort((a, b) => a - b);
  const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.max(0, Math.ceil(arr.length * p) - 1))] : 0);
  const boundary = matched.map((m) => Math.abs(m.p.tStart - m.l.tStart) * 1000);
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  return {
    fps,
    frames: frames.length,
    labels: labels.length,
    TP, FP, FN,
    precision: Number(precision.toFixed(3)),
    recall: Number(recall.toFixed(3)),
    f1: Number(f1.toFixed(3)),
    avgLatencyMs: Number(avg(lat).toFixed(1)),
    latencyP50Ms: Number(q(lat, 0.5).toFixed(1)),
    latencyP95Ms: Number(q(lat, 0.95).toFixed(1)),
    meanAbsBoundaryStartMs: Number(avg(boundary).toFixed(1)),
  };
}

const results = [evalFps(30), evalFps(60)];
const byFps = Object.fromEntries(results.map((r) => [String(r.fps), r]));
const report = {
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  dataset: { name: 'fps-compare-synthetic', syntheticOnly: true, labels: labels.length },
  results,
  comparison: {
    recallDelta60Minus30: Number((byFps['60'].recall - byFps['30'].recall).toFixed(3)),
    avgLatencyDeltaMs60Minus30: Number((byFps['60'].avgLatencyMs - byFps['30'].avgLatencyMs).toFixed(1)),
    p95LatencyDeltaMs60Minus30: Number((byFps['60'].latencyP95Ms - byFps['30'].latencyP95Ms).toFixed(1)),
  },
  recommendation: 'APP 已请求 60fps；若实测帧率 <40fps 会弹窗提示。低帧率下短微表情峰值会被采样削弱，请优先保证光照与 60fps 采集。',
  note: '合成数据仅用于量化帧率对同一脉冲的影响；真实准确率需真实标注集（ACC-02）。',
};

if (!process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(JSON.stringify(report));
}
const minF1 = Math.min(...results.map((r) => r.f1));
const ok = minF1 >= 0.8;
console.error(`\n帧率对比：${ok ? 'PASS' : 'FAIL'}（30fps F1=${byFps['30'].f1}, 60fps F1=${byFps['60'].f1}, 召回差=${report.comparison.recallDelta60Minus30}, 延迟差=${report.comparison.avgLatencyDeltaMs60Minus30}ms）`);
process.exit(ok ? 0 : 1);
