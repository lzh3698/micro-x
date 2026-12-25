/**
 * scripts/tune_params.mjs — 参数自动调优 / 消融脚本（ACC-10）
 *
 * 用法：
 *   node scripts/tune_params.mjs                          # 内置合成场景（仅冒烟/回归）
 *   node scripts/tune_params.mjs dataset.json             # 外部标注数据集（推荐：按受试者划分）
 *   node scripts/tune_params.mjs dataset.json --sens 0.75,1,1.25,1.5,2
 *   node scripts/tune_params.mjs --ablate                 # 对最佳灵敏度运行全部消融变体
 *   node scripts/tune_params.mjs dataset.json --ablate --ablate-features cusum,multiscale
 *   node scripts/tune_params.mjs dataset.json --out tune-report.json
 *   node scripts/tune_params.mjs split/val.json --split-manifest split/manifest.json --split-part val
 *     （第六十七批：--split-manifest/--split-part 校验数据集确为冻结划分并写入 dataset.frozenSplit 溯源；
 *       --split-part test 直接拒绝，冻结测试集只能用于最终 benchmark 评测，禁止用于调参/消融）
 *
 * 搜索：灵敏度网格（阈值随灵敏度按 DETECTOR_CONFIG 公式缩放），对每个候选计算：
 *   事件级 TP/FP/FN/precision/recall/F1、每分钟误报数、平均/p95 判定延迟、边界误差、
 *   单 AU 弱证据拒绝数、per-AU 指标，以及离线精修（ACC-14）相对实时事件的一致率。
 * 消融：--ablate 对最佳灵敏度依次关闭 cusum / multiscale / jointEvidence /
 *   singleWeakReject / rollingNoise（可用 --ablate-features 限定子集），输出每项指标相对
 *   全开基线的变化；推荐配置写入 JSON（含推荐的灵敏度/预设/全部开关/阈值与数据集元信息），
 *   只供审阅与复现，不自动改写 config.js。
 * 输出：可复现 JSON（含候选排序、推荐预设、recommendedConfig 与按需 ablation）；
 *   内置合成集仅用于冒烟，不得当作真实准确率；真实阈值/权重学习仍待 ACC-02 标注集。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { MicroDetector } from '../assets/js/detector.js';
import { DETECTOR_CONFIG } from '../assets/js/config.js';
import { APP_VERSION } from '../assets/js/version.js';
import { refineSession, compareRefinement } from '../assets/js/refine.js';
import { verifyFrozenSplit } from './lib/split_manifest.mjs';

const FEATURE_NAMES = ['cusum', 'multiscale', 'jointEvidence', 'singleWeakReject', 'rollingNoise'];
const DEFAULT_FEATURES = Object.fromEntries(FEATURE_NAMES.map((k) => [k, true]));
const ABLATIONS = [
  { id: 'without-cusum', feature: 'cusum', label: '关闭 CUSUM 累积启动证据' },
  { id: 'without-multiscale', feature: 'multiscale', label: '关闭慢包络多尺度检测' },
  { id: 'without-joint-evidence', feature: 'jointEvidence', label: '关闭多 AU 联合证据（检测器与精修）' },
  { id: 'without-single-weak-reject', feature: 'singleWeakReject', label: '关闭单 AU 弱证据拒绝（检测器与精修）' },
  { id: 'without-rolling-noise', feature: 'rollingNoise', label: '关闭滚动残差稳健噪声（MAD）' },
];
const TOL = 0.35;
const PRESET_BY_SENS = { 0.75: 'low', 1: 'balanced', 1.5: 'high' };

function usage() {
  return [
    '用法：node scripts/tune_params.mjs [dataset.json] [选项]',
    '  --sens a,b,c            灵敏度网格（0.4–2.5，默认 0.75,1,1.25,1.5,2）',
    '  --ablate                对最佳灵敏度运行全部消融变体',
    '  --ablate-features list  只运行指定消融项（逗号分隔：' + FEATURE_NAMES.join(',') + '）',
    '  --out file.json         将报告写入文件（stdout 仍输出 JSON）',
    '  --split-manifest file   校验数据集是冻结清单 split/ 中的划分并记录 dataset.frozenSplit',
    '  --split-part train|val  与 --split-manifest 同时使用；test 为冻结测试集，禁止用于调参/消融（退出 2）',
    '  --help                  显示本帮助',
  ].join('\n');
}

function fail(msg) {
  console.error(msg);
  process.exit(2);
}

const args = process.argv.slice(2);
let file = null;
let sensList = [0.75, 1.0, 1.25, 1.5, 2.0];
let ablate = false;
let ablateFeatureList = null;
let outFile = null;
let splitManifestFile = null;
let splitPart = null;
let wantHelp = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { wantHelp = true; continue; }
  if (a === '--ablate') { ablate = true; continue; }
  if (a === '--sens' || a === '--ablate-features' || a === '--out' || a === '--split-manifest' || a === '--split-part') {
    const val = args[i + 1];
    if (!val || val.startsWith('--')) fail(`缺少 ${a} 的参数值\n${usage()}`);
    i += 1;
    if (a === '--sens') {
      const vals = [...new Set(val.split(',').map(Number).filter((v) => Number.isFinite(v) && v >= 0.4 && v <= 2.5))];
      if (!vals.length) fail(`--sens 需要 0.4–2.5 的灵敏度列表，例如 --sens 0.75,1,1.25\n${usage()}`);
      sensList = vals;
    } else if (a === '--ablate-features') {
      const feats = [];
      for (const raw of val.split(',').map((x) => x.trim()).filter(Boolean)) {
        const def = ABLATIONS.find((x) => x.feature === raw || x.id === raw);
        if (!def) fail(`未知消融项 ${raw}；可选：${FEATURE_NAMES.join(', ')}\n${usage()}`);
        feats.push(def.feature);
      }
      if (!feats.length) fail(`--ablate-features 至少需要一个消融项\n${usage()}`);
      ablateFeatureList = [...new Set(feats)];
      ablate = true;
    } else if (a === '--split-manifest') {
      splitManifestFile = val;
    } else if (a === '--split-part') {
      splitPart = val;
    } else {
      outFile = path.resolve(val);
    }
    continue;
  }
  if (a.startsWith('--')) fail(`未知参数 ${a}\n${usage()}`);
  if (file) fail(`只能指定一个数据集文件：已指定 ${file}，又收到 ${a}`);
  file = a;
}

if (wantHelp) {
  console.log(usage());
  process.exit(0);
}
if (splitManifestFile && !splitPart) fail(`--split-manifest 需要同时指定 --split-part train|val\n${usage()}`);
if (splitPart && !splitManifestFile) fail(`--split-part 需要与 --split-manifest 同时使用\n${usage()}`);
if (splitManifestFile && !file) fail(`--split-manifest 只能用于外部数据集文件（内置合成调优场景不支持）\n${usage()}`);
if (splitPart && !['train', 'val', 'test'].includes(splitPart)) fail(`--split-part 只能是 train/val/test（当前 ${splitPart}）\n${usage()}`);
if (splitPart === 'test') fail('冻结测试集（--split-part test）禁止用于调参/消融；请改用 train/val 或 LOSO 训练折，test 仅用于最终 benchmark 评测');

function round3(v) {
  return Number(v.toFixed(3));
}

function ratio(num, den) {
  return den ? num / den : 0;
}

function syntheticDataset() {
  // 多尺度场景：快微表情、稍慢细微表情、低幅脉冲与口部说话干扰，便于比较灵敏度权衡
  const frames = [];
  const labels = [];
  const bursts = [
    { at: 4.0, sigma: 0.05, specs: [['AU4', 0.45], ['AU7', 0.32]] },
    { at: 7.0, sigma: 0.08, specs: [['AU12', 0.48], ['AU6', 0.36]] },
    { at: 10.0, sigma: 0.11, specs: [['AU9', 0.6], ['AU10', 0.48]] },
    { at: 13.0, sigma: 0.06, specs: [['AU1', 0.42], ['AU4', 0.28]] },
    { at: 16.0, sigma: 0.07, specs: [['AU12', 0.20], ['AU14', 0.18]] },
    { at: 19.0, sigma: 0.09, specs: [['AU5', 0.48], ['AU7', 0.30]] },
  ];
  const fps = 30;
  for (let i = 0; i < 26 * fps; i++) {
    const t = i / fps;
    const au = {};
    for (const b of bursts) {
      const g = Math.exp(-((t - b.at) ** 2) / (2 * b.sigma * b.sigma));
      if (g > 0.004) for (const [k, v] of b.specs) au[k] = Math.max(au[k] || 0, v * g);
    }
    // 静息期加入小幅自然抖动，避免“零噪声”理想化
    const jitter = 0.012 * Math.sin(i * 1.3) + 0.008 * Math.sin(i * 0.41);
    au.AU4 = Math.max(0, (au.AU4 || 0) + 0.03 + jitter);
    frames.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 });
  }
  for (const b of bursts) for (const [k] of b.specs) labels.push({ au: k, tStart: b.at, tEnd: b.at + 0.3 });
  return { name: 'tune-synthetic-multiscale', version: '1', frames, labels };
}

function loadDataset() {
  if (!file) return syntheticDataset();
  let raw;
  try {
    raw = readFileSync(file);
  } catch (err) {
    fail(`无法读取数据集 ${file}：${err?.message || err}`);
  }
  let d;
  try {
    d = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    fail(`无法读取数据集 ${file}：${err?.message || err}`);
  }
  if (!d || !Array.isArray(d.frames) || !Array.isArray(d.labels)) fail('数据集格式：{frames:[...], labels:[...]}');
  let frozenSplit = null;
  if (splitManifestFile) {
    try {
      frozenSplit = verifyFrozenSplit({
        manifestFile: splitManifestFile, part: splitPart, datasetFile: file, datasetBytes: raw, datasetParsed: d,
      });
    } catch (err) {
      fail(`冻结划分校验失败：${err?.message || err}`);
    }
  }
  return { name: d.name || 'external', version: d.version || 'unknown', frames: d.frames, labels: d.labels, frozenSplit };
}

const ds = loadDataset();
const times = ds.frames.map((f) => f.t).filter(Number.isFinite);
const durationSec = times.length ? Math.max(0, Math.max(...times) - Math.min(...times)) : 1;
const syntheticOnly = !file;
const datasetWarnings = syntheticOnly
  ? ['内置合成调优场景仅用于冒烟/回归；真实参数必须在标注集（按受试者划分）上学习并冻结测试集']
  : [];

function perAuMetrics(labels, preds, matched) {
  const auSet = [...new Set([...labels.map((l) => l.au), ...preds.map((p) => p.au)])].sort();
  const perAU = {};
  for (const au of auSet) {
    const labelsN = labels.filter((l) => l.au === au).length;
    const predsN = preds.filter((p) => p.au === au).length;
    const tp = matched.filter((m) => m.label.au === au).length;
    const fp = predsN - tp;
    const fn = labelsN - tp;
    const p = ratio(tp, tp + fp);
    const r = ratio(tp, tp + fn);
    perAU[au] = {
      labels: labelsN, preds: predsN, TP: tp, FP: fp, FN: fn,
      precision: round3(p), recall: round3(r), f1: round3(ratio(2 * p * r, p + r)),
    };
  }
  return perAU;
}

function evaluate(sensitivity, features = DEFAULT_FEATURES) {
  const det = new MicroDetector({ sensitivity, features });
  const preds = [];
  const t0 = performance.now();
  for (const f of ds.frames) {
    const res = det.push({
      t: f.t, au: f.au, sides: f.sides, eyesClosed: f.eyesClosed || 0,
      stability: f.stability ?? 1, quality: f.quality ?? 1,
    });
    for (const e of res.events) {
      if (e.type === 'macro' || e.artifact) continue;
      preds.push({
        au: e.au, tStart: e.tStart, tEnd: e.tEnd, type: e.type, peak: e.activation,
        latencyMs: (e.tEnd - e.peakT) * 1000,
      });
    }
  }
  const runtimeMs = performance.now() - t0;
  const used = new Set();
  const matched = [];
  for (let li = 0; li < ds.labels.length; li++) {
    const l = ds.labels[li];
    const idx = preds.findIndex((p, i) => !used.has(i) && p.au === l.au && Math.abs(p.tStart - l.tStart) <= TOL);
    if (idx >= 0) { used.add(idx); matched.push({ label: l, pred: preds[idx] }); }
  }
  const TP = matched.length;
  const FP = preds.length - TP;
  const FN = ds.labels.length - TP;
  const precision = ratio(TP, TP + FP);
  const recall = ratio(TP, TP + FN);
  const f1 = ratio(2 * precision * recall, precision + recall);
  const lat = matched.map((m) => m.pred.latencyMs).sort((a, b) => a - b);
  const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.max(0, Math.ceil(arr.length * p) - 1))] : 0);
  const startErr = matched.map((m) => Math.abs(m.pred.tStart - m.label.tStart) * 1000);
  const refined = refineSession(ds.frames, { sensitivity, features });
  const refinedPred = refined.events;
  const usedRef = new Set();
  let rTP = 0;
  for (const l of ds.labels) {
    const i = refinedPred.findIndex((p, j) => !usedRef.has(j) && p.au === l.au && Math.abs(p.tStart - l.tStart) <= TOL);
    if (i >= 0) { usedRef.add(i); rTP += 1; }
  }
  const rP = ratio(rTP, refinedPred.length);
  const rR = ratio(rTP, ds.labels.length);
  const rF1 = ratio(2 * rP * rR, rP + rR);
  const cmp = compareRefinement(preds, refinedPred);
  return {
    sensitivity,
    preset: PRESET_BY_SENS[sensitivity] || 'custom',
    thresholds: det.thresholds,
    TP, FP, FN,
    precision: round3(precision),
    recall: round3(recall),
    f1: round3(f1),
    falseAlarmsPerMinute: round3(ratio(FP, Math.max(durationSec / 60, 1e-9))),
    avgLatencyMs: Number((lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : 0).toFixed(1)),
    latencyP95Ms: Number(q(lat, 0.95).toFixed(1)),
    meanAbsStartBoundaryMs: Number((startErr.length ? startErr.reduce((a, b) => a + b, 0) / startErr.length : 0).toFixed(1)),
    rejectedSingleWeak: det.rejectedSingleWeak || 0,
    perAU: perAuMetrics(ds.labels, preds, matched),
    refined: {
      events: refinedPred.length, TP: rTP,
      precision: round3(rP), recall: round3(rR), f1: round3(rF1),
      agreement: cmp,
    },
    runtimeMs: Number(runtimeMs.toFixed(1)),
  };
}

const results = sensList.map((s) => evaluate(s));
// 排序：F1 优先，其次 F1 相近时每分钟误报更少、延迟更低
const ranked = results.slice().sort((a, b) => b.f1 - a.f1 || a.falseAlarmsPerMinute - b.falseAlarmsPerMinute || a.avgLatencyMs - b.avgLatencyMs);
const best = ranked[0];

function ablationReport(baseline) {
  const wanted = ablateFeatureList
    ? ABLATIONS.filter((a) => ablateFeatureList.includes(a.feature))
    : ABLATIONS.slice();
  const variants = wanted.map((def) => {
    const features = { ...DEFAULT_FEATURES, [def.feature]: false };
    const r = evaluate(baseline.sensitivity, features);
    const delta = {
      TP: r.TP - baseline.TP,
      FP: r.FP - baseline.FP,
      FN: r.FN - baseline.FN,
      f1: round3(r.f1 - baseline.f1),
      falseAlarmsPerMinute: round3(r.falseAlarmsPerMinute - baseline.falseAlarmsPerMinute),
      avgLatencyMs: Number((r.avgLatencyMs - baseline.avgLatencyMs).toFixed(1)),
      refinedF1: round3(r.refined.f1 - baseline.refined.f1),
      rejectedSingleWeak: r.rejectedSingleWeak - baseline.rejectedSingleWeak,
    };
    const changed = Object.values(delta).some((v) => v !== 0);
    return {
      id: def.id,
      feature: def.feature,
      label: def.label,
      features,
      sensitivity: baseline.sensitivity,
      TP: r.TP, FP: r.FP, FN: r.FN,
      precision: r.precision, recall: r.recall, f1: r.f1,
      falseAlarmsPerMinute: r.falseAlarmsPerMinute,
      avgLatencyMs: r.avgLatencyMs,
      latencyP95Ms: r.latencyP95Ms,
      rejectedSingleWeak: r.rejectedSingleWeak,
      refined: r.refined,
      perAU: r.perAU,
      delta,
      changed,
    };
  });
  return {
    sensitivity: baseline.sensitivity,
    requested: wanted.map((a) => a.feature),
    baseline: {
      sensitivity: baseline.sensitivity,
      features: { ...DEFAULT_FEATURES },
      TP: baseline.TP, FP: baseline.FP, FN: baseline.FN,
      precision: baseline.precision, recall: baseline.recall, f1: baseline.f1,
      falseAlarmsPerMinute: baseline.falseAlarmsPerMinute,
      avgLatencyMs: baseline.avgLatencyMs,
      rejectedSingleWeak: baseline.rejectedSingleWeak,
      refined: baseline.refined,
      perAU: baseline.perAU,
    },
    variants,
    unchanged: variants.filter((v) => !v.changed).map((v) => v.feature),
  };
}

const ts = new Date().toISOString();
const datasetMeta = {
  name: ds.name, version: ds.version, frames: ds.frames.length, labels: ds.labels.length,
  durationSec: Number(durationSec.toFixed(2)), syntheticOnly,
  warnings: datasetWarnings,
  ...(ds.frozenSplit ? { frozenSplit: ds.frozenSplit } : {}),
};
const report = {
  generatedAt: ts,
  appVersion: APP_VERSION,
  dataset: datasetMeta,
  search: {
    sensitivity: sensList,
    toleranceSec: TOL,
    features: { ...DEFAULT_FEATURES },
    detectorConfig: DETECTOR_CONFIG,
  },
  results,
  ranked: ranked.map((r) => r.sensitivity),
  best: { sensitivity: best.sensitivity, preset: best.preset, f1: best.f1, falseAlarmsPerMinute: best.falseAlarmsPerMinute },
  recommendedConfig: {
    schema: 'microx-tune-config',
    version: 1,
    generatedAt: ts,
    appVersion: APP_VERSION,
    dataset: datasetMeta,
    sensitivity: best.sensitivity,
    preset: best.preset,
    features: { ...DEFAULT_FEATURES },
    thresholds: best.thresholds,
    detectorConfig: DETECTOR_CONFIG,
    metrics: {
      f1: best.f1, precision: best.precision, recall: best.recall,
      falseAlarmsPerMinute: best.falseAlarmsPerMinute,
      avgLatencyMs: best.avgLatencyMs, latencyP95Ms: best.latencyP95Ms,
      refinedF1: best.refined.f1,
    },
    applyMode: 'manual-review-only',
    note: '仅输出可复现候选配置，不自动改写 config.js；应用前需在按受试者划分的真实标注集上训练并冻结测试集验证。',
  },
  note: '结果依赖数据集与阈值公式；合成集/F1=1 不代表真实准确率。每次阈值/权重改动应附真实数据对比与失败样例。',
};
if (ablate) report.ablation = ablationReport(best);

const json = JSON.stringify(report, null, 2);
if (outFile) {
  try {
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, json + '\n', 'utf8');
  } catch (err) {
    fail(`无法写入 --out 文件 ${outFile}：${err.message}`);
  }
}
console.log(json);

if (syntheticOnly) {
  const ablationOk = !ablate || report.ablation.variants.length > 0;
  const ok = Number.isFinite(best.f1) && best.f1 >= 0.8 && ablationOk;
  const ablateNote = ablate ? `；消融 ${report.ablation.variants.length} 项（${report.ablation.variants.map((v) => `${v.feature}:${v.delta.f1 >= 0 ? '+' : ''}${v.delta.f1}`).join(' ')}）` : '';
  console.error(`\n调优脚本冒烟：${ok ? 'PASS' : 'FAIL'}（最佳灵敏度=${best.sensitivity}（${best.preset}），F1=${best.f1}，FAR/min=${best.falseAlarmsPerMinute}${ablateNote}）`);
  process.exit(ok ? 0 : 1);
}
