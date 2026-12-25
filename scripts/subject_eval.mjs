/**
 * scripts/subject_eval.mjs — 按受试者独立评测（ACC-02 / ACC-18 的 LOSO 式报告结构）
 *
 * 用法：
 *   node scripts/subject_eval.mjs dataset.json [more.json ...] [--json]
 *     [--meta fairness.json] [--min-group-size 5]
 *     [--inference] [--bootstrap 300] [--permutations 1000] [--inference-seed 42] [--alpha 0.05]
 *     [--subject-ci] [--ci-bootstrap 300] [--ci-alpha 0.05] [--ci-seed 42]
 *   node scripts/subject_eval.mjs --dir datasets/ [--meta fairness.json] [--min-group-size 5]
 *   node scripts/subject_eval.mjs dataset.json --split-manifest split/manifest.json --split-part train|val|test
 *     （第六十八批：仅支持单个外部数据集文件；校验冻结清单并把 manifest/sha256/part 等溯源写入报告 frozenSplit）
 *
 * 每个数据集按 frames[].subject（缺省用 dataset.subject 或文件名）拆分为受试者独立序列，
 * 每个受试者单独初始化 MicroDetector（不跨受试者共享包络/基线），计算事件级
 * precision/recall/F1、FAR/min、平均/p95 判定延迟、边界误差与 per-AU F1；
 * 汇总 micro（合并 TP/FP/FN）与 macro（各受试者均值）以及最差受试者。
 * EXT-B-06：可选 subjectMeta（数据集 JSON 内 subjectMeta 或 --meta 文件）按
 * 肤色/眼镜/胡须/年龄段/性别表达/神经多样性分层，输出各组 micro 指标、小样本与
 * 缺失元数据警告、可比较分组间的观察差距警告（minGroupSize 默认 5，f1GapThreshold 默认 0.1）；
 * 仅作描述性工具链，不构成统计显著性或“通用/无偏”结论（真实分层数据仍待 ACC-02）。
 * 第七十一批（EXT-B-06）：--inference（或 --bootstrap/--permutations/--inference-seed/--alpha 任一）
 * 开启探索性统计推断：可比较维度输出各组 F1 的受试者级 bootstrap 百分位 CI 与最差/最佳组双侧
 * 受试者标签置换检验 p 值（默认 bootstrap=300、permutations=1000、alpha=0.05、seed=42），
 * 明确标注 exploratoryOnly/未做多重比较校正，不构成确证性统计显著或“无偏/通用”结论。
 * 说明：规则检测器无需训练，本脚本用于避免跨受试者时间轴污染并给出可比较的分层指标；
 * 真实模型/阈值学习仍应在训练受试者上调参、在留出受试者上评测（LOSO）。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { MicroDetector } from '../assets/js/detector.js';
import { APP_VERSION } from '../assets/js/version.js';
import { stratifyFairness } from '../assets/js/fairness.js';
import { bootstrapSubjectMetrics } from '../assets/js/subject-metrics.js';
import { verifyFrozenSplit } from './lib/split_manifest.mjs';

const USAGE = '用法：node scripts/subject_eval.mjs dataset.json [...] [--meta fairness.json] [--min-group-size 5] [--inference] [--bootstrap 300] [--permutations 1000] [--inference-seed 42] [--alpha 0.05] [--subject-ci] [--ci-bootstrap 300] [--ci-alpha 0.05] [--ci-seed 42] [--json] [--split-manifest manifest.json --split-part train|val|test]\n      node scripts/subject_eval.mjs --dir datasets/ [--meta fairness.json] [--min-group-size 5]（--split-manifest 只支持单个外部数据集文件）';
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let dir = null;
let minGroupSize = 5;
let splitManifestFile = null;
let splitPart = null;
let inferenceEnabled = false;
let bootstrapResamples = null;
let permutations = null;
let inferenceSeed = null;
let inferenceAlpha = null;
let subjectCiEnabled = false;
let ciBootstrap = null;
let ciAlpha = null;
let ciSeed = null;
const metaFiles = [];
const fileArgs = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--dir') {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error('--dir 需要目录路径\n' + USAGE); process.exit(2); }
    dir = v;
  } else if (a === '--meta') {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error('--meta 需要元数据 JSON 路径\n' + USAGE); process.exit(2); }
    metaFiles.push(v);
  } else if (a === '--min-group-size') {
    const v = Number(args[++i]);
    if (!Number.isFinite(v) || v < 1 || Math.floor(v) !== v) { console.error('--min-group-size 需要正整数\n' + USAGE); process.exit(2); }
    minGroupSize = v;
  } else if (a === '--split-manifest' || a === '--split-part') {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    if (a === '--split-manifest') splitManifestFile = v; else splitPart = v;
  } else if (a === '--inference') {
    inferenceEnabled = true;
  } else if (a === '--bootstrap' || a === '--permutations' || a === '--inference-seed' || a === '--alpha') {
    const v = args[++i];
    if (v == null || v === '' || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    if (a === '--alpha') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0 || n >= 1) { console.error('--alpha 需要 (0,1) 之间的小数（例如 0.05）\n' + USAGE); process.exit(2); }
      inferenceAlpha = n;
    } else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) { console.error(`${a} 需要非负整数\n${USAGE}`); process.exit(2); }
      if (a === '--bootstrap') {
        if (n < 10 || n > 2000) { console.error('--bootstrap 需要在 10–2000 之间\n' + USAGE); process.exit(2); }
        bootstrapResamples = n;
      } else if (a === '--permutations') {
        if (n < 50 || n > 20000) { console.error('--permutations 需要在 50–20000 之间\n' + USAGE); process.exit(2); }
        permutations = n;
      } else {
        if (n > 0xffffffff) { console.error('--inference-seed 需要在 0–4294967295 之间\n' + USAGE); process.exit(2); }
        inferenceSeed = n;
      }
    }
    inferenceEnabled = true;
  } else if (a === '--subject-ci') {
    subjectCiEnabled = true;
  } else if (a === '--ci-bootstrap' || a === '--ci-alpha' || a === '--ci-seed') {
    const v = args[++i];
    if (v == null || v === '' || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    if (a === '--ci-alpha') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0 || n >= 1) { console.error('--ci-alpha 需要 (0,1) 之间的小数（例如 0.05）\n' + USAGE); process.exit(2); }
      ciAlpha = n;
    } else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) { console.error(`${a} 需要非负整数\n${USAGE}`); process.exit(2); }
      if (a === '--ci-bootstrap') {
        if (n < 10 || n > 2000) { console.error('--ci-bootstrap 需要在 10–2000 之间\n' + USAGE); process.exit(2); }
        ciBootstrap = n;
      } else {
        if (n > 0xffffffff) { console.error('--ci-seed 需要在 0–4294967295 之间\n' + USAGE); process.exit(2); }
        ciSeed = n;
      }
    }
    subjectCiEnabled = true;
  } else if (a === '--json') {
    // 保留兼容：stdout 始终输出 JSON 报告
  } else if (a.startsWith('--')) {
    console.error(`未知参数 ${a}\n${USAGE}`);
    process.exit(2);
  } else {
    fileArgs.push(a);
  }
}
if (splitPart && !splitManifestFile) { console.error(`--split-part 需要与 --split-manifest 同时使用\n${USAGE}`); process.exit(2); }
if (splitManifestFile && !splitPart) { console.error(`--split-manifest 需要同时指定 --split-part train|val|test\n${USAGE}`); process.exit(2); }
if (splitPart && !['train', 'val', 'test'].includes(splitPart)) { console.error(`--split-part 只能是 train/val/test（当前 ${splitPart}）\n${USAGE}`); process.exit(2); }
if (splitManifestFile && (dir || fileArgs.length !== 1)) { console.error(`--split-manifest 需要且只能指定一个外部数据集文件（不支持 --dir 或多文件）\n${USAGE}`); process.exit(2); }
let files = [];
if (dir) {
  try {
    files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json')).map((f) => path.join(dir, f));
  } catch (err) {
    console.error(`无法读取目录 ${dir}：${err.message}`);
    process.exit(2);
  }
} else {
  files = fileArgs.flatMap((f) => {
    try {
      if (statSync(f).isDirectory()) return readdirSync(f).filter((x) => x.toLowerCase().endsWith('.json')).map((x) => path.join(f, x));
    } catch {}
    return [f];
  });
}
if (!files.length) {
  console.error(USAGE);
  process.exit(2);
}
const TOL = 0.35;
const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const ratio = (a, b) => (b > 0 ? a / b : 0);
const f1Of = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))];
}

function evaluateSubject(subject, frames, labels) {
  const det = new MicroDetector({ sensitivity: 1 });
  const sorted = frames.slice().sort((a, b) => a.t - b.t);
  const preds = [];
  for (const f of sorted) {
    const res = det.push({
      t: f.t, au: f.au || {}, sides: f.sides, eyesClosed: f.eyesClosed || 0,
      stability: f.stability ?? 1, quality: f.quality ?? 1,
    });
    for (const e of res.events) {
      if (e.type === 'macro' || e.artifact) continue;
      preds.push({ au: e.au, tStart: e.tStart, tEnd: e.tEnd, latencyMs: (e.tEnd - e.peakT) * 1000 });
    }
  }
  const used = new Set();
  const matched = [];
  for (const l of labels) {
    if (!l || !Number.isFinite(l.tStart)) continue;
    const idx = preds.findIndex((p, i) => !used.has(i) && p.au === l.au && Math.abs(p.tStart - l.tStart) <= TOL);
    if (idx >= 0) { used.add(idx); matched.push({ l, p: preds[idx] }); }
  }
  const TP = matched.length;
  const FP = preds.length - TP;
  const FN = labels.length - TP;
  const precision = ratio(TP, TP + FP);
  const recall = ratio(TP, TP + FN);
  const f1 = f1Of(precision, recall);
  const times = sorted.map((f) => f.t).filter(Number.isFinite);
  const durationSec = times.length ? Math.max(0, Math.max(...times) - Math.min(...times)) : 0;
  const lat = matched.map((m) => m.p.latencyMs).sort((a, b) => a - b);
  const boundary = matched.map((m) => Math.abs(m.p.tStart - m.l.tStart) * 1000);
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const aus = [...new Set([...labels.map((l) => l.au), ...preds.map((p) => p.au)])].sort();
  const perAU = {};
  for (const au of aus) {
    const lTotal = labels.filter((l) => l.au === au).length;
    const tp = matched.filter((m) => m.l.au === au).length;
    const fp = preds.filter((p) => p.au === au).length - tp;
    const fn = lTotal - tp;
    const p = ratio(tp, tp + fp), r = ratio(tp, tp + fn);
    perAU[au] = { labels: lTotal, TP: tp, FP: fp, FN: fn, precision: round(p), recall: round(r), f1: round(f1Of(p, r)) };
  }
  return {
    subject,
    frames: frames.length,
    labels: labels.length,
    durationSec: round(durationSec, 2),
    TP, FP, FN,
    precision: round(precision), recall: round(recall), f1: round(f1),
    falseAlarmsPerMinute: round(ratio(FP, durationSec / 60)),
    avgLatencyMs: round(avg(lat), 1),
    latencyP50Ms: round(quantile(lat, 0.5), 1),
    latencyP95Ms: round(quantile(lat, 0.95), 1),
    meanAbsBoundaryStartMs: round(avg(boundary), 1),
    perAU,
  };
}

const datasets = [];
let frozenSplit = null;
if (splitManifestFile) {
  const f = fileArgs[0];
  let raw;
  try {
    raw = readFileSync(f);
  } catch (err) {
    console.error(`无法读取数据集（${f}）：${err?.message || err}`);
    process.exit(2);
  }
  let d;
  try {
    d = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`数据集不是有效 JSON（${f}）：${err?.message || err}`);
    process.exit(2);
  }
  try {
    frozenSplit = verifyFrozenSplit({
      manifestFile: splitManifestFile, part: splitPart, datasetFile: f, datasetBytes: raw, datasetParsed: d,
    });
  } catch (err) {
    console.error(`冻结划分校验失败：${err?.message || err}`);
    process.exit(2);
  }
  datasets.push({ file: path.basename(f), ...d });
} else {
  for (const f of files) {
    try {
      const d = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
      if (!Array.isArray(d.frames) || !Array.isArray(d.labels)) { console.error(`跳过 ${f}：缺少 frames/labels`); continue; }
      datasets.push({ file: path.basename(f), ...d });
    } catch (err) {
      console.error(`跳过 ${f}：${err.message}`);
    }
  }
}
if (!datasets.length) { console.error('没有可用的数据集 JSON'); process.exit(1); }

// EXT-B-06：合并数据集内 subjectMeta 与 --meta 文件（后者覆盖同名字段）
const subjectMeta = {};
const metaSources = [];
function mergeSubjectMeta(obj, source) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  let used = false;
  for (const [subject, meta] of Object.entries(obj)) {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue;
    const key = String(subject);
    subjectMeta[key] = { ...(subjectMeta[key] || {}), ...meta };
    used = true;
  }
  if (used && source) metaSources.push(source);
  return used;
}
for (const d of datasets) {
  if (d.subjectMeta) mergeSubjectMeta(d.subjectMeta, `${d.name || d.file}:subjectMeta`);
}
for (const mf of metaFiles) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(mf, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`无法读取元数据 JSON（${mf}）：${err.message}`);
    process.exit(2);
  }
  const map = raw?.subjectMeta && typeof raw.subjectMeta === 'object' && !Array.isArray(raw.subjectMeta) ? raw.subjectMeta : raw;
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    console.error(`元数据 JSON 格式应为 { subject: { skinTone, glasses, ... } } 或 { subjectMeta: {...} }：${mf}`);
    process.exit(2);
  }
  if (!mergeSubjectMeta(map, path.basename(mf))) {
    console.error(`元数据 JSON 没有有效的受试者条目：${mf}`);
    process.exit(2);
  }
}

// 分流：同一数据集可能包含多个 subject；按 subject 拆分 frames/labels
const groups = new Map();
for (const d of datasets) {
  const subOfFrame = (f) => f.subject || d.subject || (d.name && !String(d.name).startsWith('imported-') ? d.name : path.basename(d.file, '.json'));
  const anySub = d.frames.some((f) => f.subject) || d.labels.some((l) => l.subject);
  if (!anySub) {
    const key = String(d.subject || path.basename(d.file, '.json'));
    groups.set(key, { frames: d.frames, labels: d.labels, file: d.file });
  } else {
    const bySub = new Map();
    for (const f of d.frames) {
      const s = String(subOfFrame(f));
      if (!bySub.has(s)) bySub.set(s, { frames: [], labels: [], file: d.file });
      bySub.get(s).frames.push(f);
    }
    for (const l of d.labels) {
      const s = String(l.subject || d.subject || subOfFrame(d.frames[0] || {}));
      if (!bySub.has(s)) bySub.set(s, { frames: [], labels: [], file: d.file });
      bySub.get(s).labels.push(l);
    }
    for (const [s, v] of bySub) {
      if (!v.frames.length || !v.labels.length) continue;
      groups.set(s, v);
    }
  }
}
const subjects = [];
for (const [subject, g] of groups) {
  if (!g.frames.length || !g.labels.length) continue;
  subjects.push(evaluateSubject(subject, g.frames, g.labels));
}
if (!subjects.length) { console.error('没有同时包含 frames 与 labels 的受试者'); process.exit(1); }

const totalTP = subjects.reduce((s, x) => s + x.TP, 0);
const totalFP = subjects.reduce((s, x) => s + x.FP, 0);
const totalFN = subjects.reduce((s, x) => s + x.FN, 0);
const microP = ratio(totalTP, totalTP + totalFP);
const microR = ratio(totalTP, totalTP + totalFN);
const macro = {
  precision: round(subjects.reduce((s, x) => s + x.precision, 0) / subjects.length),
  recall: round(subjects.reduce((s, x) => s + x.recall, 0) / subjects.length),
  f1: round(subjects.reduce((s, x) => s + x.f1, 0) / subjects.length),
  avgLatencyMs: round(subjects.reduce((s, x) => s + x.avgLatencyMs, 0) / subjects.length, 1),
  latencyP95Ms: round(subjects.reduce((s, x) => s + x.latencyP95Ms, 0) / subjects.length, 1),
};
const worst = subjects.slice().sort((a, b) => a.f1 - b.f1 || b.falseAlarmsPerMinute - a.falseAlarmsPerMinute)[0];
const inferenceOpts = inferenceEnabled
  ? {
    ...(bootstrapResamples != null ? { bootstrap: bootstrapResamples } : {}),
    ...(permutations != null ? { permutations } : {}),
    ...(inferenceSeed != null ? { seed: inferenceSeed } : {}),
    ...(inferenceAlpha != null ? { alpha: inferenceAlpha } : {}),
  }
  : null;
const fairness = stratifyFairness(subjects, subjectMeta, { minGroupSize, ...(inferenceOpts ? { inference: inferenceOpts } : {}) });
fairness.metaSources = metaSources;
const metricsCI = subjectCiEnabled
  ? bootstrapSubjectMetrics(subjects, {
    ...(ciBootstrap != null ? { bootstrap: ciBootstrap } : {}),
    ...(ciAlpha != null ? { alpha: ciAlpha } : {}),
    ...(ciSeed != null ? { seed: ciSeed } : {}),
  })
  : null;
const report = {
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  datasets: datasets.map((d) => d.name || d.file),
  ...(frozenSplit ? { frozenSplit } : {}),
  subjectCount: subjects.length,
  micro: { TP: totalTP, FP: totalFP, FN: totalFN, precision: round(microP), recall: round(microR), f1: round(f1Of(microP, microR)) },
  macro,
  worstSubject: worst ? { subject: worst.subject, f1: worst.f1, falseAlarmsPerMinute: worst.falseAlarmsPerMinute } : null,
  ...(metricsCI ? { metricsCI } : {}),
  subjects,
  fairness,
  note: '每个受试者独立初始化检测器（不跨受试者共享基线/包络）；规则检测器无训练，真实学习模型仍需按受试者 LOSO 训练/验证；公平性分层仅为基于 subjectMeta 的描述性统计，小样本/缺失元数据不得用于宣称通用或无偏。',
};
console.log(JSON.stringify(report, null, 2));
const ok = subjects.length > 0;
const fairText = fairness.available
  ? `${fairness.dimensionsEvaluated.length} 维度 / ${fairness.warningCount} 条警告（仅描述性${fairness.inference ? `；探索性推断 ${fairness.inference.performedDimensions} 维度（非确证性）` : ''}）`
  : '未提供 subjectMeta';
const frozenText = frozenSplit ? `，冻结划分=${frozenSplit.part}（已校验）` : '';
const ciText = metricsCI ? (metricsCI.available
  ? `；受试者级 bootstrap ${metricsCI.resamples} 次：micro F1 ${metricsCI.metrics.microF1.estimate} [${metricsCI.metrics.microF1.ciLow}, ${metricsCI.metrics.microF1.ciHigh}]、macro F1 [${metricsCI.metrics.macroF1.ciLow}, ${metricsCI.metrics.macroF1.ciHigh}]（${metricsCI.ciPercent}% CI，探索性）`
  : '；受试者级 bootstrap CI 不可用（受试者数 < 2）') : '';
console.error(`\n按受试者评测：${ok ? '完成' : '失败'}（${subjects.length} 名受试者，micro F1=${report.micro.f1}，macro F1=${report.macro.f1}，最差=${worst?.subject} F1=${worst?.f1}；公平性分层：${fairText}${frozenText}${ciText}）`);
process.exit(ok ? 0 : 1);
