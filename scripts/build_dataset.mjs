/**
 * scripts/build_dataset.mjs — 审核标注 → 评测数据集 JSON（ACC-12 验证闭环）
 *
 * 用法：
 *   node scripts/build_dataset.mjs raw.csv annotation-set.json > dataset.json
 *   可选参数：--subject 受试者ID（默认 subject-unknown） --include-unsure
 *
 * 输入：
 *   raw.csv              —— 应用内「导出逐帧 AU」CSV（time_s,valid,AU1..AU26,quality,stability,...,blink）
 *   annotation-set.json  —— 审核工作台「导出评估集 JSON」/ 标注导出格式
 *     { events:[{ id, startSec, durationMs, au:[...], emotion, artifact, annotation:{label} }] }
 *
 * 输出：tests/benchmark.mjs 可读取的数据集 JSON：
 *   { name, version, subject, frames:[{t,au,eyesClosed,stability,quality}], labels:[{au,tStart,tEnd,subject,emotion?,annotationLabel}] }
 *  - 仅保留 annotation.label = 'true' 的事件作为事件级正例（--include-unsure 额外保留 unsure）；
 *  - 每个标注事件按其 au 列表拆成每条 AU 标签（与 benchmark 的事件级匹配口径一致）；
 *  - raw.csv 只保留 valid=face 的行；no-face/calibration 行不进入检测输入（时间轴空洞保留为帧间隔）。
 * 注意：真实评测仍必须按受试者划分/留一交叉验证（见 docs/研究验证方案.md ACC-18）；标注标签不等于临床真值。
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flagValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const [rawFile, annotationFile] = positional;
if (!rawFile || !annotationFile) {
  console.error('用法：node scripts/build_dataset.mjs raw.csv annotation-set.json [--subject ID] [--include-unsure] > dataset.json');
  process.exit(2);
}
const subject = flagValue('--subject', 'subject-unknown');
const includeUnsure = args.includes('--include-unsure');

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function loadRawFrames(file) {
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const head = parseCsvLine(lines[0]).map((s) => s.trim());
  const idx = Object.fromEntries(head.map((h, i) => [h, i]));
  const timeIdx = idx.time_s ?? idx.t;
  const validIdx = idx.valid;
  if (timeIdx == null) throw new Error('raw.csv 缺少 time_s/t 列');
  const auCols = head.filter((h) => /^AU\d+$/.test(h));
  if (!auCols.length) throw new Error('raw.csv 缺少 AU 列（请使用「导出逐帧 AU」）');
  const frames = [];
  for (const line of lines.slice(1)) {
    const c = parseCsvLine(line);
    const valid = validIdx != null ? (c[validIdx] || 'face').trim() : 'face';
    if (valid !== 'face') continue;
    const t = Number(c[timeIdx]);
    if (!Number.isFinite(t)) continue;
    const au = {};
    for (const k of auCols) {
      const v = Number(c[idx[k]]);
      au[k] = Number.isFinite(v) ? v : 0;
    }
    const num = (name, fallback) => {
      const i = idx[name];
      if (i == null) return fallback;
      const v = Number(c[i]);
      return Number.isFinite(v) ? v : fallback;
    };
    frames.push({
      t,
      au,
      eyesClosed: num('blink', 0),
      stability: num('stability', 1),
      quality: num('quality', 1),
    });
  }
  return frames;
}

function loadLabels(file) {
  const pack = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const events = Array.isArray(pack.events) ? pack.events : Array.isArray(pack) ? pack : null;
  if (!events) throw new Error('annotation-set JSON 需包含 events 数组');
  const labels = [];
  const skipped = { nonPositive: 0, artifact: 0, missingTime: 0 };
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    const label = e.annotation?.label || e.label || null;
    if (e.artifact) { skipped.artifact += 1; continue; }
    if (label !== 'true' && !(includeUnsure && label === 'unsure')) { skipped.nonPositive += 1; continue; }
    const tStart = Number(e.startSec ?? e.tStart);
    if (!Number.isFinite(tStart)) { skipped.missingTime += 1; continue; }
    const durSec = Number.isFinite(Number(e.durationMs)) ? Number(e.durationMs) / 1000 : (Number.isFinite(Number(e.dur)) ? Number(e.dur) : 0.3);
    const tEnd = tStart + Math.max(0.05, durSec);
    const aus = Array.isArray(e.au) ? e.au : Object.keys(e.activation || e.aus || {});
    for (const au of aus) {
      if (!/^AU\d+$/.test(au)) continue;
      labels.push({
        au,
        tStart: Number(tStart.toFixed(3)),
        tEnd: Number(tEnd.toFixed(3)),
        subject,
        eventId: e.id ?? null,
        annotationLabel: label,
        ...(e.emotion ? { emotion: e.emotion } : {}),
      });
    }
  }
  return { labels, skipped, totalEvents: events.length };
}

const frames = loadRawFrames(rawFile);
const { labels, skipped, totalEvents } = loadLabels(annotationFile);
if (!frames.length) throw new Error('raw.csv 中没有 valid=face 的帧');
if (!labels.length) throw new Error('标注集中没有可用于正例的事件标签（label=true；可加 --include-unsure）');

const dataset = {
  name: `annotated-${subject}`,
  version: '1',
  subject,
  source: { rawCsv: rawFile.split(/[\\/]/).pop(), annotationSet: annotationFile.split(/[\\/]/).pop(), totalEvents, skipped },
  frames,
  labels,
};
console.log(JSON.stringify(dataset));
console.error(`已构建数据集：${frames.length} 帧（face），${labels.length} 条 AU 事件标签（来自 ${totalEvents} 条标注事件；跳过 非正例=${skipped.nonPositive} 伪迹=${skipped.artifact} 缺时间=${skipped.missingTime}）`);
