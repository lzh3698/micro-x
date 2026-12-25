/**
 * scripts/lint_dataset.mjs — 评测数据集质量门禁（ACC-02 / ACC-12 / ACC-18，第七十五批）
 *
 * 用法：
 *   node scripts/lint_dataset.mjs dataset.json [--out lint-report.json]
 *     [--min-subjects 30] [--min-au-positives 100] [--min-per-class 30]
 *     [--max-gap-sec 2] [--require-subjects] [--strict] [--fail-on-warn] [--help]
 *
 * 输入：benchmark / import_dataset / build_dataset / split_dataset 兼容的数据集 JSON
 *   { name?, version?, syntheticOnly?, subject?, subjectMeta?, frames:[{t, au, subject?}], labels:[{au, tStart, tEnd, subject?, emotion?}] }
 * 检查（输出 schema microx-dataset-quality / version 1，issues 每项 { code, severity, message, count? }）：
 *   - error：frames/labels 结构性错误（缺 t/au、时间非有限、tEnd<tStart、AU 键非法、AU 值非有限）；
 *   - warning：缺 subject（--require-subjects 时升为 error）、时间非单调、大帧间隔、AU 越界 [0,1]、
 *     标签 AU 不在帧 AU 集合、标签时间超出帧范围、重复标签、受试者数 < --min-subjects、
 *     按 AU 正例数 < --min-au-positives、各情绪类别样本 < --min-per-class、subjectMeta 缺失受试者、
 *     数据集 syntheticOnly；info：帧率估计/帧数/标签数/时间范围/情绪标签缺失等摘要信息；
 *   - readiness：readyForSplit（无 error 且所有帧/标签带 subject 且受试者≥3）、readyForDescriptiveBenchmark（无 error 且至少 1 帧 1 标签）。
 * 退出码：0 报告生成（默认）；1 当 --strict 且存在 error，或 --fail-on-warn 且存在 error/warning；2 参数/文件/结构无法解析。
 * 说明：lint 只检查数据格式与样本量风险，不代表真实准确率/公平性或标注真值；阈值参考 ACC-18，真实结论仍待合规真实数据（ACC-02）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';

const USAGE = [
  '用法：node scripts/lint_dataset.mjs dataset.json [--out lint-report.json] [选项目]',
  '  --min-subjects N       建议最少受试者数（默认 30，ACC-18）',
  '  --min-au-positives N   每个 AU 建议最少正例标签数（默认 100，ACC-18）',
  '  --min-per-class N      每个情绪类别建议最少样本数（默认 30）',
  '  --max-gap-sec X        受试者内允许的最大帧间隔秒数（默认 2）',
  '  --require-subjects     缺少 subject 视为 error（而不是 warning；按受试者划分/评测所需）',
  '  --strict               存在 error 时退出 1',
  '  --fail-on-warn         存在 error 或 warning 时退出 1（CI 质量门禁用）',
  '  --help                 显示本帮助',
].join('\n');
const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let file = null;
let outFile = null;
let minSubjects = 30;
let minAuPositives = 100;
let minPerClass = 30;
let maxGapSec = 2;
let requireSubjects = false;
let strict = false;
let failOnWarn = false;
const valueFlags = new Set(['--out', '--min-subjects', '--min-au-positives', '--min-per-class', '--max-gap-sec']);
const positiveInt = (flag, raw) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) fail(`${flag} 需要正整数（当前 ${raw}）\n${USAGE}`);
  return n;
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--require-subjects') { requireSubjects = true; continue; }
  if (a === '--strict') { strict = true; continue; }
  if (a === '--fail-on-warn') { failOnWarn = true; continue; }
  if (valueFlags.has(a)) {
    const v = args[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
    i += 1;
    if (a === '--out') { outFile = v; continue; }
    if (a === '--max-gap-sec') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) fail(`--max-gap-sec 需要正数（当前 ${v}）\n${USAGE}`);
      maxGapSec = n;
      continue;
    }
    const n = positiveInt(a, v);
    if (a === '--min-subjects') minSubjects = n;
    else if (a === '--min-au-positives') minAuPositives = n;
    else if (a === '--min-per-class') minPerClass = n;
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}\n${USAGE}`);
  } else {
    if (file) fail(`只能指定一个数据集文件（多余：${a}）\n${USAGE}`);
    file = a;
  }
}
if (!file) fail(`缺少数据集文件\n${USAGE}`);

let raw;
try { raw = readFileSync(file, 'utf8'); }
catch (err) { fail(`无法读取数据集 ${file}：${err?.message || err}`); }
let ds;
try { ds = JSON.parse(raw.replace(/^\uFEFF/, '')); }
catch (err) { fail(`数据集不是有效 JSON（${file}）：${err?.message || err}`); }
if (!ds || typeof ds !== 'object' || Array.isArray(ds) || !Array.isArray(ds.frames) || !Array.isArray(ds.labels)) {
  fail(`数据集需为包含 frames 与 labels 数组的 JSON 对象（${file}）`);
}

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const issues = [];
const addIssue = (code, severity, message, extra = {}) => issues.push({ code, severity, message, ...extra });
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const subjectOf = (item, fallback) => {
  const s = item && item.subject != null ? item.subject : fallback;
  if (s == null) return '';
  return typeof s === 'string' ? s.trim() : String(s).trim();
};
const fallbackSubject = ds.subject != null ? String(ds.subject).trim() : '';

// ---- 帧检查 ----
const frameAus = new Set();
let missingFrameSubject = 0;
let invalidFrameTime = 0;
let invalidFrameAu = 0;
let auNonFinite = 0;
let auOutOfRange = 0;
const framesBySubject = new Map();
const allSubjects = new Set();
for (let i = 0; i < ds.frames.length; i++) {
  const f = ds.frames[i];
  if (!isObj(f)) { invalidFrameTime += 1; continue; }
  const t = Number(f.t);
  if (!Number.isFinite(t)) invalidFrameTime += 1;
  if (!isObj(f.au)) { invalidFrameAu += 1; continue; }
  for (const [k, v] of Object.entries(f.au)) {
    frameAus.add(k);
    const x = Number(v);
    if (!Number.isFinite(x)) auNonFinite += 1;
    else if (x < 0 || x > 1) auOutOfRange += 1;
  }
  const s = subjectOf(f, fallbackSubject);
  if (!s) missingFrameSubject += 1;
  const key = s || '(missing)';
  allSubjects.add(key);
  if (!framesBySubject.has(key)) framesBySubject.set(key, []);
  if (Number.isFinite(t)) framesBySubject.get(key).push({ idx: i, t });
}

// 每受试者：单调性、重复时间、大间隔、帧率估计、时间范围
let nonMonotonicPairs = 0;
let duplicateFrameTimes = 0;
let largeGaps = 0;
let maxGap = 0;
const fpsPerSubject = {};
const timeRange = new Map();
for (const [subject, rows] of framesBySubject) {
  const sorted = rows.slice().sort((a, b) => a.t - b.t);
  const minT = sorted.length ? sorted[0].t : null;
  const maxT = sorted.length ? sorted[sorted.length - 1].t : null;
  timeRange.set(subject, [minT, maxT]);
  const dt = [];
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i].t - sorted[i - 1].t;
    if (d === 0) duplicateFrameTimes += 1;
    if (d > maxGapSec) { largeGaps += 1; maxGap = Math.max(maxGap, d); }
    if (d > 0) dt.push(d);
  }
  dt.sort((a, b) => a - b);
  const med = dt.length ? dt[Math.floor(dt.length / 2)] : null;
  fpsPerSubject[subject] = med != null ? round(1 / med, 2) : null;
}
// 原始顺序的非单调对（rows 保留 ds.frames 中的原始顺序）
for (const rows of framesBySubject.values()) {
  for (let i = 1; i < rows.length; i++) if (rows[i].t < rows[i - 1].t) nonMonotonicPairs += 1;
}

// ---- 标签检查 ----
let missingLabelSubject = 0;
let invalidLabelTime = 0;
let invalidLabelAu = 0;
let labelAuNotInFrames = 0;
let labelOutsideFrames = 0;
let duplicateLabels = 0;
const labelsByAu = {};
const emotionCounts = {};
const subjectSetLabels = new Set();
const labelKeys = new Set();
const labelsBySubject = new Map();
const TOL = 0.05;
for (let i = 0; i < ds.labels.length; i++) {
  const l = ds.labels[i];
  if (!isObj(l)) { invalidLabelTime += 1; continue; }
  const s = subjectOf(l, fallbackSubject);
  if (!s) missingLabelSubject += 1;
  const key = s || '(missing)';
  subjectSetLabels.add(key);
  allSubjects.add(key);
  if (!labelsBySubject.has(key)) labelsBySubject.set(key, []);
  labelsBySubject.get(key).push(l);
  const au = typeof l.au === 'string' ? l.au.trim() : '';
  const tStart = Number(l.tStart);
  const tEnd = Number(l.tEnd);
  if (!au || !/^AU\d+$/.test(au)) invalidLabelAu += 1;
  else {
    labelsByAu[au] = (labelsByAu[au] || 0) + 1;
    if (frameAus.size && !frameAus.has(au)) labelAuNotInFrames += 1;
    const dupKey = `${key}|${au}|${Math.round((Number.isFinite(tStart) ? tStart : -1) * 1000)}`;
    if (labelKeys.has(dupKey)) duplicateLabels += 1;
    labelKeys.add(dupKey);
  }
  if (!Number.isFinite(tStart) || !Number.isFinite(tEnd) || tEnd < tStart) invalidLabelTime += 1;
  else {
    const range = timeRange.get(key);
    if (range && range[0] != null && (tStart < range[0] - TOL || tEnd > range[1] + TOL)) labelOutsideFrames += 1;
  }
  const emo = typeof l.emotion === 'string' ? l.emotion.trim() : '';
  if (emo) emotionCounts[emo] = (emotionCounts[emo] || 0) + 1;
}

// ---- 受试者级计数 ----
const subjects = [...allSubjects].filter((s) => s !== '(missing)').sort();
const subjectCounts = {};
for (const s of subjects) {
  const rows = framesBySubject.get(s) || [];
  subjectCounts[s] = { frames: rows.length, labels: (labelsBySubject.get(s) || []).length };
}
const missingSubjectTotal = missingFrameSubject + missingLabelSubject;
if (missingSubjectTotal > 0) {
  const sev = requireSubjects ? 'error' : 'warning';
  addIssue('missing-subject', sev, `${missingFrameSubject} 帧、${missingLabelSubject} 条标签缺少 subject${requireSubjects ? '（--require-subjects 下为 error：无法按受试者划分/评测）' : '（按受试者划分/评测前需补齐）'}`, { count: missingSubjectTotal, frames: missingFrameSubject, labels: missingLabelSubject });
}
if (subjects.length > 0 && subjects.length < minSubjects) {
  addIssue('few-subjects', 'warning', `受试者数 ${subjects.length} < 建议 ${minSubjects}（ACC-18）：泛化结论样本不足`, { count: subjects.length, threshold: minSubjects });
}

// ---- 结构性问题 ----
if (invalidFrameTime > 0) addIssue('invalid-frame-time', 'error', `${invalidFrameTime} 帧缺少有限数值 t`, { count: invalidFrameTime });
if (invalidFrameAu > 0) addIssue('invalid-frame-au', 'error', `${invalidFrameAu} 帧缺少 au 对象`, { count: invalidFrameAu });
if (auNonFinite > 0) addIssue('au-non-finite', 'error', `${auNonFinite} 个 AU 值非有限数值`, { count: auNonFinite });
if (invalidLabelTime > 0) addIssue('invalid-label-time', 'error', `${invalidLabelTime} 条标签的 tStart/tEnd 非有限或 tEnd < tStart`, { count: invalidLabelTime });
if (invalidLabelAu > 0) addIssue('invalid-label-au', 'error', `${invalidLabelAu} 条标签的 au 不符合 AU数字 格式`, { count: invalidLabelAu });
if (!ds.frames.length) addIssue('no-frames', 'error', 'frames 为空：无法评测', { count: 0 });
if (!ds.labels.length) addIssue('no-labels', 'error', 'labels 为空：没有事件级正例', { count: 0 });
if (!frameAus.size && ds.frames.length) addIssue('no-frame-au', 'error', 'frames 中没有任何 AU 字段', { count: 0 });

// ---- 数据质量 warning ----
if (nonMonotonicPairs > 0) addIssue('non-monotonic-time', 'warning', `帧时间在原始顺序中出现 ${nonMonotonicPairs} 次倒退（检测前会排序，但导出/回放可能异常）`, { count: nonMonotonicPairs });
if (duplicateFrameTimes > 0) addIssue('duplicate-frame-times', 'warning', `同一受试者存在 ${duplicateFrameTimes} 对相同时间戳帧（重复帧）`, { count: duplicateFrameTimes });
if (largeGaps > 0) addIssue('large-frame-gap', 'warning', `帧间隔超过 ${maxGapSec}s 共 ${largeGaps} 处（最大 ${round(maxGap, 2)}s）：断流/长空洞可能影响事件边界`, { count: largeGaps, maxGapSec: round(maxGap, 2) });
if (auOutOfRange > 0) addIssue('au-out-of-range', 'warning', `${auOutOfRange} 个 AU 值超出 [0,1]（期望 blendshape 归一化值）`, { count: auOutOfRange });
if (labelAuNotInFrames > 0) addIssue('label-au-not-in-frames', 'warning', `${labelAuNotInFrames} 条标签的 AU 未出现在帧 AU 列中`, { count: labelAuNotInFrames });
if (labelOutsideFrames > 0) addIssue('label-outside-frames', 'warning', `${labelOutsideFrames} 条标签的 [tStart,tEnd] 超出该受试者帧时间范围（容差 ${TOL}s）`, { count: labelOutsideFrames });
if (duplicateLabels > 0) addIssue('duplicate-labels', 'warning', `${duplicateLabels} 条重复标签（同受试者+AU+同 tStart）`, { count: duplicateLabels });
const lowAu = Object.entries(labelsByAu).filter(([, n]) => n < minAuPositives).map(([au]) => au).sort();
if (Object.keys(labelsByAu).length && lowAu.length) {
  addIssue('few-au-positives', 'warning', `${lowAu.length} 个 AU 的正例标签数 < ${minAuPositives}（ACC-18 建议）：${lowAu.join(', ')}`, { count: lowAu.length, threshold: minAuPositives, aus: lowAu });
}
const lowClasses = Object.entries(emotionCounts).filter(([, n]) => n < minPerClass).map(([c]) => c).sort();
if (Object.keys(emotionCounts).length && lowClasses.length) {
  addIssue('few-emotion-samples', 'warning', `${lowClasses.length} 个情绪类别样本 < ${minPerClass}：${lowClasses.join(', ')}`, { count: lowClasses.length, threshold: minPerClass, classes: lowClasses });
}
if (!Object.keys(emotionCounts).length && ds.labels.length) {
  addIssue('no-emotion-labels', 'info', 'labels 未提供 emotion 字段：无法计算情绪混淆矩阵/情绪 balanced accuracy', {});
}
let subjectMetaSummary = null;
if (ds.subjectMeta != null) {
  if (!isObj(ds.subjectMeta)) {
    addIssue('invalid-subject-meta', 'warning', 'subjectMeta 需为对象映射 { subject: {...} }：当前格式无效', {});
  } else {
    const metaSubjects = Object.keys(ds.subjectMeta);
    const missingMeta = subjects.filter((s) => !(s in ds.subjectMeta));
    const extraMeta = metaSubjects.filter((s) => !allSubjects.has(s));
    subjectMetaSummary = { present: true, withMeta: subjects.length - missingMeta.length, missing: missingMeta.length, extra: extraMeta.length };
    if (missingMeta.length) addIssue('missing-subject-meta', 'warning', `${missingMeta.length}/${subjects.length} 名受试者缺少 subjectMeta：公平性分层将排除这些受试者`, { count: missingMeta.length, subjectIds: missingMeta.slice(0, 20) });
    if (extraMeta.length) addIssue('extra-subject-meta', 'info', `subjectMeta 含 ${extraMeta.length} 名不在数据集中的受试者（已忽略）`, { count: extraMeta.length });
  }
}
if (ds.syntheticOnly === true) {
  addIssue('synthetic-only', 'warning', '数据集标记 syntheticOnly=true：仅可用于工具链/冒烟，禁止作为真实准确率/泛化/公平性证据', {});
}

const errors = issues.filter((i) => i.severity === 'error');
const warnings = issues.filter((i) => i.severity === 'warning');
const infos = issues.filter((i) => i.severity === 'info');
const missingAnySubject = missingFrameSubject + missingLabelSubject;
const readyForSplit = errors.length === 0 && missingAnySubject === 0 && subjects.length >= 3;
const readyForDescriptiveBenchmark = errors.length === 0 && ds.frames.length > 0 && ds.labels.length > 0;
const gateFailed = (strict && errors.length > 0) || (failOnWarn && (errors.length + warnings.length) > 0);

const report = {
  schema: 'microx-dataset-quality',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/lint_dataset.mjs',
  source: { file: path.basename(file), bytes: Buffer.byteLength(raw, 'utf8') },
  options: { minSubjects, minAuPositives, minPerClass, maxGapSec, requireSubjects, strict, failOnWarn },
  dataset: {
    name: ds.name ?? null,
    version: ds.version ?? null,
    syntheticOnly: ds.syntheticOnly === true,
    frames: ds.frames.length,
    labels: ds.labels.length,
    subjects: subjects.length,
    frameAus: [...frameAus].sort(),
    labelAus: Object.keys(labelsByAu).sort(),
    labelsByAu: Object.fromEntries(Object.entries(labelsByAu).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    emotionCounts: Object.fromEntries(Object.entries(emotionCounts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    fpsPerSubject,
    subjectMeta: subjectMetaSummary,
  },
  readiness: {
    readyForSplit,
    reasons: [
      ...(errors.length ? [`存在 ${errors.length} 项结构 error`] : []),
      ...(missingAnySubject ? [`${missingAnySubject} 条帧/标签缺少 subject`] : []),
      ...(subjects.length < 3 ? [`受试者数 ${subjects.length} < 3（无法做 train/val/test 受试者级划分）`] : []),
    ],
    readyForDescriptiveBenchmark,
    canRunPipeline: readyForSplit,
  },
  counts: { errors: errors.length, warnings: warnings.length, infos: infos.length, total: issues.length },
  issues,
  gate: { strict, failOnWarn, failed: gateFailed, exitCode: gateFailed ? 1 : 0 },
  noAccuracyClaim: true,
  caveat: 'lint 只检查数据格式与样本量风险（阈值参考 ACC-18），不代表真实准确率/泛化/公平性或标注真值；真实结论需合规多受试者标注数据、冻结测试集与预注册分析（ACC-02）。',
};
const text = JSON.stringify(report, null, 2);
if (outFile) {
  try {
    mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    writeFileSync(outFile, text + '\n', 'utf8');
  } catch (err) {
    fail(`无法写入 ${outFile}：${err?.message || err}`);
  }
}
console.log(text);
console.error(`\n数据集质量检查：${report.dataset.frames} 帧 / ${report.dataset.labels} 标签 / ${report.dataset.subjects} 受试者 · error ${errors.length} · warning ${warnings.length} · info ${infos.length} · readyForSplit=${readyForSplit} · gate=${gateFailed ? 'FAIL' : 'PASS'}（仅格式/样本量检查，不代表真实准确率）`);
process.exit(gateFailed ? 1 : 0);
