/**
 * scripts/annotation_agreement.mjs — 标注一致性统计（EXT-B-01 / ACC-12）
 *
 * 用法：
 *   node scripts/annotation_agreement.mjs raterA.csv raterB.csv [raterC.csv ...]
 *     [--bootstrap 300] [--alpha 0.05] [--seed 42] [--out report.json] [--help]
 *
 * 输入（每个标注者一个文件，≥2 个）：
 *   - CSV（审核工作台导出，逗号/分号/制表符分隔，自动识别表头）：需包含 事件ID / Event ID / id 与
 *     标注 / 标注(label) / Annotation / label 列；标注值支持 真/假/不确定、true/false/unsure、是/否 等；
 *   - JSON：审核工作台「导出评估集 JSON」（{ events:[{ id, annotation:{ label } }] }）、事件对象数组
 *     （{ id, label | annotation }）或 { 事件ID: 标注 } 映射；无标注/伪迹事件自动跳过。
 *
 * 输出（stdout 始终为 JSON；--out 额外写入同一 JSON，摘要写 stderr）：
 *   schema `microx-annotation-agreement`：raterCount/raters 计数、items（并集/完整/不完整/≥2 人标注）、
 *   pairwise（两两 Cohen's κ + 条目级 bootstrap 百分位 CI）、fleiss（多标注者 Fleiss' κ，仅完整条目）、
 *   consensus（一致/多数/并列计数与分布）、warnings（小样本、κ 悖论疑似、并列需仲裁、Fleiss 不可用）。
 *   仅 2 名标注者时顶层保留旧字段 n/observedAgreement/expectedAgreement/cohensKappa/interpretation/countsA/countsB。
 *   一致性统计只描述标注者间一致性，不是识别准确率或真值；真实一致性结论待 ACC-02。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  ANNOTATION_AGREEMENT_DEFAULTS as DEFAULTS,
  normalizeAnnotationLabel,
  summarizeAgreement,
} from '../assets/js/annotation-agreement.js';
import { dawidSkene } from '../assets/js/annotation-truth.js';

const USAGE = '用法：node scripts/annotation_agreement.mjs raterA.csv raterB.csv [raterC.csv ...] [--bootstrap 300] [--alpha 0.05] [--seed 42] [--truth] [--out report.json] [--help]';
const args = process.argv.slice(2);
if (!args.length) { console.error(USAGE); process.exit(2); }
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const fail = (msg, code = 2) => { console.error(msg); process.exit(code); };

let outFile = null;
let bootstrap = DEFAULTS.bootstrap;
let alpha = DEFAULTS.alpha;
let seed = DEFAULTS.seed;
let truthEnabled = false;
const files = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--truth') { truthEnabled = true; continue; }
  if (a === '--out' || a === '--bootstrap' || a === '--alpha' || a === '--seed') {
    const v = args[++i];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
    if (a === '--out') { outFile = v; continue; }
    const n = Number(v);
    if (a === '--alpha') {
      if (!Number.isFinite(n) || n <= 0 || n >= 1) fail(`--alpha 需要 (0,1) 之间的小数（例如 0.05）\n${USAGE}`);
      alpha = n;
    } else if (a === '--bootstrap') {
      if (!Number.isInteger(n) || n < 10 || n > DEFAULTS.maxResamples) fail(`--bootstrap 需要在 10–${DEFAULTS.maxResamples} 之间\n${USAGE}`);
      bootstrap = n;
    } else {
      if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) fail('--seed 需要在 0–4294967295 之间的整数\n' + USAGE);
      seed = n;
    }
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}\n${USAGE}`);
  } else {
    files.push(a);
  }
}
if (files.length < 2) fail(`至少需要两位标注者的文件\n${USAGE}`);

function parseCsvLine(line, delim) {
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
    else if (ch === delim) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function detectDelimiter(headerLine) {
  let best = ',', bestCount = -1;
  for (const d of [',', ';', '\t']) {
    const n = headerLine.split(d).length - 1;
    if (n > bestCount) { best = d; bestCount = n; }
  }
  return best;
}

const ID_HEADERS = new Set(['事件id', 'event id', 'event_id', 'eventid', 'id']);
const LABEL_HEADERS = new Set(['标注', '标注(label)', 'label', 'annotation', 'annotation label']);

function readCsv(file, text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) throw new Error('CSV 为空');
  const delim = detectDelimiter(lines[0]);
  const head = parseCsvLine(lines[0], delim).map((s) => s.trim().toLowerCase());
  const idIdx = head.findIndex((h) => ID_HEADERS.has(h));
  const labIdx = head.findIndex((h) => LABEL_HEADERS.has(h));
  if (idIdx < 0 || labIdx < 0) throw new Error(`${file} 需要包含 事件ID/Event ID/id 与 标注/label/Annotation 列`);
  const labels = new Map();
  let invalidLabels = 0;
  for (const line of lines.slice(1)) {
    const c = parseCsvLine(line, delim);
    const id = String(c[idIdx] ?? '').trim();
    const rawLabel = String(c[labIdx] ?? '').trim();
    if (!id) continue;
    if (rawLabel === '') continue;
    const norm = normalizeAnnotationLabel(rawLabel);
    if (!norm) { invalidLabels += 1; continue; }
    labels.set(id, norm);
  }
  return { labels, format: 'csv', invalidLabels };
}

function readJson(file, text) {
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (err) { throw new Error(`${file} 不是有效 JSON：${err?.message || err}`); }
  const labels = new Map();
  let invalidLabels = 0;
  const put = (id, rawLabel) => {
    if (id == null || String(id).trim() === '') return;
    if (rawLabel == null || String(rawLabel).trim() === '') return;
    const norm = normalizeAnnotationLabel(rawLabel);
    if (!norm) { invalidLabels += 1; return; }
    labels.set(String(id).trim(), norm);
  };
  if (Array.isArray(raw)) {
    for (const e of raw) {
      if (!e || typeof e !== 'object') continue;
      if (e.artifact) continue;
      const label = e.annotation && typeof e.annotation === 'object' ? e.annotation.label : (e.annotation ?? e.label);
      put(e.id ?? e.eventId ?? e.event_id, label);
    }
    return { labels, format: 'json-array', invalidLabels };
  }
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.events)) {
      for (const e of raw.events) {
        if (!e || typeof e !== 'object') continue;
        if (e.artifact) continue;
        const label = e.annotation && typeof e.annotation === 'object' ? e.annotation.label : (e.annotation ?? e.label);
        put(e.id ?? e.eventId ?? e.event_id, label);
      }
      return { labels, format: 'json-annotation-set', invalidLabels };
    }
    if (raw.labels && typeof raw.labels === 'object' && !Array.isArray(raw.labels)) {
      for (const [id, v] of Object.entries(raw.labels)) put(id, v);
      return { labels, format: 'json-labels-map', invalidLabels };
    }
    // { 事件ID: 标注 } 根映射
    for (const [id, v] of Object.entries(raw)) {
      if (v && typeof v === 'object') put(id, v.label ?? v.annotation);
      else put(id, v);
    }
    return { labels, format: 'json-map', invalidLabels };
  }
  throw new Error(`${file} 需为标注 CSV 或 JSON（评估集 events / 事件数组 / 标注映射）`);
}

function loadRater(file, index, usedIds) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (err) { fail(`无法读取标注文件 ${file}：${err?.message || err}`); }
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  let parsed;
  try {
    parsed = trimmed.startsWith('{') || trimmed.startsWith('[') ? readJson(file, text) : readCsv(file, text);
  } catch (err) {
    fail(`无法解析标注文件 ${file}：${err?.message || err}`);
  }
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  let id = base;
  let k = 2;
  while (usedIds.has(id)) { id = `${base}#${k}`; k += 1; }
  usedIds.add(id);
  return { id, file, format: parsed.format, labels: parsed.labels, invalidLabels: parsed.invalidLabels, index };
}

const usedIds = new Set();
const raters = files.map((f, i) => loadRater(f, i, usedIds));
const summary = summarizeAgreement(
  raters.map((r) => ({ id: r.id, labels: r.labels })),
  { bootstrap, alpha, seed },
);
if (summary.items.ratedByAtLeastTwo < 2) {
  fail(`有效共同标注不足（<2）：请确认至少两位标注者标注了同一批事件（并集 ${summary.items.union}，≥2 人共同标注 ${summary.items.ratedByAtLeastTwo}）`, 1);
}

// 候选批次 88（第八十七批）：可选 --truth 输出 Dawid–Skene 潜标签软真值/标注者偏差与上限估计（合成/探索性，不是真实准确率）
let truthModel = null;
if (truthEnabled) {
  const annotations = [];
  for (const r of raters) {
    for (const [itemId, label] of r.labels.entries()) annotations.push({ itemId: String(itemId), annotator: r.id, label });
  }
  truthModel = dawidSkene(annotations, { categories: ['true', 'false'] });
}

const report = {
  schema: 'microx-annotation-agreement',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/annotation_agreement.mjs',
  source: {
    raters: raters.map((r) => {
      const out = summary.raters.find((x) => x.id === r.id) || {};
      return { id: r.id, file: path.basename(r.file), format: r.format, items: out.items ?? r.labels.size, invalidLabels: (out.droppedInvalid ?? 0) + r.invalidLabels };
    }),
  },
  ...(truthModel ? { truthModel } : {}),
  ...summary,
};

// 仅 2 名标注者时保留旧版顶层字段，兼容既有读取方
if (raters.length === 2 && summary.pairwise.length === 1) {
  const p = summary.pairwise[0];
  report.n = p.n;
  report.observedAgreement = p.observedAgreement;
  report.expectedAgreement = p.expectedAgreement;
  report.cohensKappa = p.cohensKappa;
  report.interpretation = p.interpretation;
  report.countsA = p.countsA;
  report.countsB = p.countsB;
  report.ci95 = { ciLow: p.ci.ciLow, ciHigh: p.ci.ciHigh, alpha: p.ci.alpha, resamples: p.ci.resamples, available: p.ci.available };
}

const text = JSON.stringify(report, null, 2);
if (outFile) {
  try { writeFileSync(outFile, text + '\n', 'utf8'); }
  catch (err) { fail(`无法写入 ${outFile}：${err?.message || err}`); }
}
console.log(text);
const pairText = summary.pairwise.map((p) => `${p.raterA}–${p.raterB}: n=${p.n} κ=${p.cohensKappa} [${p.ci.ciLow ?? '—'}, ${p.ci.ciHigh ?? '—'}]`).join('；');
const fleissText = summary.fleiss.available
  ? `Fleiss κ=${summary.fleiss.fleissKappa}（${summary.fleiss.items} 条完整/${summary.fleiss.raters} 人）`
  : `Fleiss κ 不可用（${summary.fleiss.reason}）`;
const truthText = truthEnabled
  ? (truthModel && truthModel.available
    ? `；软真值模型（Dawid–Skene 模型估计）：${truthModel.items} 条/${truthModel.annotators} 人，${truthModel.converged ? `收敛于第 ${truthModel.iterations} 次` : '未收敛'}，估计上限 ${truthModel.ceiling.estimatedCeiling}，冲突/不可分 ${truthModel.ceiling.disputedCount} 条`
    : `；软真值模型不可用（${truthModel ? truthModel.reason : 'unknown'}）`)
  : '';
console.error(`标注一致性：${summary.raterCount} 名标注者，并集 ${summary.items.union} 条（完整 ${summary.items.complete}）· ${pairText} · ${fleissText} · 提示 ${summary.warningCount} 条${truthText}；仅描述性，不代表识别准确率`);
process.exit(0);
