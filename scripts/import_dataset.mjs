/**
 * scripts/import_dataset.mjs — 外部 AU 帧序列 + 事件标签 CSV/TSV → benchmark 数据集 JSON（ACC-02 数据接入）
 *
 * 用法：
 *   node scripts/import_dataset.mjs frames.csv labels.csv [--out dataset.json] [--subject S01] [--session V1]
 *     [--fps 30] [--labels-fps <fps>] [--labels-frames] [--frame-base 0|1] [--name NAME] [--adapter adapter.json] [--help]
 *
 * frames.csv（逐帧 AU；支持逗号 / 制表符 / 分号分隔，表头大小写与空格不敏感）：
 *   - 时间列：time / timestamp / t / sec / seconds（秒）；若只有 frame 列（frame / frame_id / index ...）
 *     则按 --fps 换算：t = (frame − frameBase) / fps
 *   - AU 列：AU1..AU26 或 OpenFace 风格 AU01_r / AU04_r / AU12_r（自动映射，优先 _r / _intensity）
 *   - 可选列：subject（subject_id/participant）、session（video/clip/filename/trial）、blink/eyesClosed、quality、stability
 * labels.csv（事件级标签；同样支持 CSV/TSV）：
 *   - 列：subject?、session?（含 filename/file/video/clip 等别名）、
 *     au（支持 AU4、"AU4 AU12"、"AU4+AU6"、"AU4;AU6"、裸编号 "4+6" 等）、
 *     start/end（秒；别名 tStart/tEnd、onset/offset、start_sec/end_sec）、emotion?（可选）
 *   - 帧编号表（CASME II / SAMM / SMIC 常见编码表形态）：列 OnsetFrame / StartFrame、OffsetFrame / EndFrame、
 *     ApexFrame（无 OffsetFrame 时作为近似结束）；帧→秒按 --labels-fps（默认同 --fps）与 --frame-base（默认 0）换算；
 *     若表头只用无后缀的 onset/apex/offset（部分 SAMM 导出），传 --labels-frames 强制按帧编号解释；
 *   - 标签表缺 subject 列时，先按 session/filename 匹配 frames.csv 中的受试者，再按唯一 session 回退；
 *   - emotion 常见同义词（Happiness/Sadness/Anger/Fear/Surprise/Disgust/Contempt/Neutral/Anxiety 等）
 *     归一化为应用情绪 key（joy/sadness/.../neutral），原文保留在 emotionRaw；无法确定的（如 Repression）保留原文；
 *   - 多 session 时按 frames.csv 中首次出现的顺序平铺时间轴，labels 偏移量与会话一一对应。
 * 输出：tests/benchmark.mjs / scripts/tune_params.mjs / scripts/subject_eval.mjs 可读的 JSON（stdout 或 --out）。
 * 注意：需自行确认数据集许可与伦理审批；不得再分发原始人脸帧，仅使用 AU/标签。
 * 可选 --adapter adapter.json（schema: microx-import-adapter, version: 1）：声明式列映射/单位/分隔符/情绪映射，
 *   支持非标准表头、毫秒时间（timeUnit/startUnit/endUnit/apexUnit = sec|ms|frame）、显式 AU 列与自定义 emotionMap；
 *   配置非法、引用列不存在或未知 AU/情绪目标会退出 2；适配器名称与 sha256 记录在 source.adapter。
 * 本脚本仅做格式适配与可追溯元数据记录（source.labelParsing/frameParsing/skippedReasons 等），不代表任何真实数据评测结论。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { AU_KEYS } from '../assets/js/au.js';
import { EMOTIONS } from '../assets/js/psych.js';

const USAGE = '用法：node scripts/import_dataset.mjs frames.csv labels.csv [--out dataset.json] [--subject S01] [--session V1] '
  + '[--fps 30] [--labels-fps 30] [--labels-frames] [--frame-base 0|1] [--name NAME] [--adapter adapter.json] [--help]\n'
  + '  frames.csv：逐帧 AU（CSV/TSV/分号；AU1..AU26 或 OpenFace AU04_r；time/timestamp 或 frame+--fps）。\n'
  + '  labels.csv：事件标签（start/end 秒，或 OnsetFrame/OffsetFrame/ApexFrame 帧编号，按 --labels-fps/--frame-base 换算；\n'
  + '              无后缀 onset/apex/offset 加 --labels-frames 强制按帧；au 支持 AU4、AU4 AU12、AU4+AU6、4;6；\n'
  + '              emotion 常见同义词归一化，未知原文保留）。\n'
  + '  --adapter adapter.json：声明式适配器（schema microx-import-adapter/version 1）：frames/labels 的 delimiter/columns、\n'
  + '              frames.timeUnit(sec|ms)、frames.auColumns、labels.startUnit/endUnit/apexUnit(sec|ms|frame)、labels.emotionMap；\n'
  + '              配置无效或引用列不存在退出码 2，source.adapter 记录 name/schema/version/sha256。';
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const fail = (msg) => {
  console.error(`${msg}\n${USAGE}`);
  process.exit(2);
};
const boolFlags = new Set(['--labels-frames', '--help', '-h']);
const valueFlags = new Set(['--out', '--subject', '--session', '--fps', '--name', '--labels-fps', '--frame-base', '--adapter']);
const flagVal = (name, fallback = null) => {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const v = args[i + 1];
  if (v == null || v.startsWith('--')) fail(`${name} 需要参数值`);
  return v;
};
const positive = (raw, name) => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) fail(`${name} 需要正数（收到 ${raw}）`);
  return n;
};
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    if (valueFlags.has(a)) i += 1;
    else if (!boolFlags.has(a)) fail(`未知参数 ${a}`);
    continue;
  }
  positional.push(a);
}
const [framesFile, labelsFile] = positional;
if (!framesFile || !labelsFile) fail('缺少 frames.csv 或 labels.csv');
if (positional.length > 2) fail(`多余的参数：${positional.slice(2).join(' ')}`);

const fps = positive(flagVal('--fps', '30'), '--fps');
const labelsFps = positive(flagVal('--labels-fps', String(fps)), '--labels-fps');
const frameBase = Number(flagVal('--frame-base', '0'));
if (frameBase !== 0 && frameBase !== 1) fail('--frame-base 仅支持 0 或 1');
const labelsFrames = args.includes('--labels-frames');
const subjectFlag = flagVal('--subject');
const sessionFlag = flagVal('--session');
const outFile = flagVal('--out');
const dsName = flagVal('--name');
const adapterFile = flagVal('--adapter');

/* ---------- 可选声明式适配器（--adapter，ACC-02 / EXT-B-02 数据接入） ---------- */
const AU_SET = new Set(AU_KEYS);
function loadAdapter(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { fail(`--adapter 无法读取文件：${err.message}`); }
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (err) { fail(`--adapter 不是有效 JSON：${err.message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('--adapter 配置必须是 JSON 对象');
  if (raw.schema !== 'microx-import-adapter') fail('--adapter schema 必须为 microx-import-adapter');
  if (raw.version !== 1) fail('--adapter version 必须为 1');
  if (raw.name != null && typeof raw.name !== 'string') fail('--adapter name 必须是字符串');
  const name = raw.name == null ? path.basename(file) : raw.name.trim();
  if (!name) fail('--adapter name 不能为空');
  const knownTop = new Set(['schema', 'version', 'name', 'frames', 'labels']);
  for (const k of Object.keys(raw)) if (!knownTop.has(k)) fail(`--adapter 未知顶层字段 ${k}`);
  const delimiters = new Set(['auto', ',', '\t', ';']);
  const units = new Set(['sec', 'ms', 'frame']);
  const frameColKeys = new Set(['subject', 'session', 'time', 'frame', 'eyesClosed', 'stability', 'quality']);
  const labelColKeys = new Set(['subject', 'session', 'start', 'end', 'apex', 'au', 'emotion']);
  const checkObj = (obj, where) => {
    if (obj == null) return {};
    if (typeof obj !== 'object' || Array.isArray(obj)) fail(`--adapter ${where} 必须是对象`);
    return obj;
  };
  const checkColumns = (cols, allowed, where) => {
    const src = checkObj(cols, where);
    const out = {};
    for (const [k, v] of Object.entries(src)) {
      if (!allowed.has(k)) fail(`--adapter ${where}.${k} 不是支持的列键（支持：${[...allowed].join('/')}）`);
      if (typeof v !== 'string' || !v.trim()) fail(`--adapter ${where}.${k} 必须是非空列名`);
      out[k] = v.trim();
    }
    return out;
  };
  const frames = checkObj(raw.frames, 'frames');
  const labels = checkObj(raw.labels, 'labels');
  const frameKeys = new Set(['delimiter', 'timeUnit', 'columns', 'auColumns']);
  const labelKeys = new Set(['delimiter', 'columns', 'startUnit', 'endUnit', 'apexUnit', 'emotionMap']);
  for (const k of Object.keys(frames)) if (!frameKeys.has(k)) fail(`--adapter frames 未知字段 ${k}`);
  for (const k of Object.keys(labels)) if (!labelKeys.has(k)) fail(`--adapter labels 未知字段 ${k}`);
  if (frames.delimiter != null && !delimiters.has(frames.delimiter)) fail('--adapter frames.delimiter 仅支持 auto / , / 制表符 / ;');
  if (labels.delimiter != null && !delimiters.has(labels.delimiter)) fail('--adapter labels.delimiter 仅支持 auto / , / 制表符 / ;');
  if (frames.timeUnit != null && !['sec', 'ms'].includes(frames.timeUnit)) fail('--adapter frames.timeUnit 仅支持 sec 或 ms');
  for (const key of ['startUnit', 'endUnit', 'apexUnit']) {
    if (labels[key] != null && !units.has(labels[key])) fail(`--adapter labels.${key} 仅支持 sec / ms / frame`);
  }
  const frameColumns = checkColumns(frames.columns, frameColKeys, 'frames.columns');
  const labelColumns = checkColumns(labels.columns, labelColKeys, 'labels.columns');
  const frameAu = checkColumns(frames.auColumns, AU_SET, 'frames.auColumns');
  const validEmotions = new Set([...EMOTIONS.map((e) => e.key), 'neutral']);
  const emotionMap = new Map();
  const emoObj = checkObj(labels.emotionMap, 'labels.emotionMap');
  const emoKeyOf = (rawKey) => String(rawKey || '').toLowerCase().replace(/[\s_-]+/g, '').replace(/[.!?。]+$/g, '');
  for (const [k, v] of Object.entries(emoObj)) {
    const key = emoKeyOf(k);
    if (!key) fail('--adapter labels.emotionMap 含空键');
    if (typeof v !== 'string' || !validEmotions.has(v)) fail(`--adapter labels.emotionMap["${k}"] 目标必须是已知情绪 key（${[...validEmotions].join('/')}）`);
    if (emotionMap.has(key) && emotionMap.get(key) !== v) fail(`--adapter labels.emotionMap 键冲突：${k}`);
    emotionMap.set(key, v);
  }
  return {
    schema: raw.schema, version: raw.version, name,
    sha256: createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'),
    frames: {
      delimiter: frames.delimiter || 'auto', timeUnit: frames.timeUnit || 'sec',
      columns: frameColumns, auColumns: frameAu, hasAuColumns: Object.keys(frameAu).length > 0,
    },
    labels: {
      delimiter: labels.delimiter || 'auto', columns: labelColumns,
      startUnit: labels.startUnit || 'sec', endUnit: labels.endUnit || 'sec', apexUnit: labels.apexUnit || 'sec',
      startUnitSet: labels.startUnit != null, endUnitSet: labels.endUnit != null, apexUnitSet: labels.apexUnit != null,
      emotionMap,
    },
  };
}
const adapter = adapterFile ? loadAdapter(adapterFile) : null;

/* ---------- CSV/TSV 解析（引号感知 + 分隔符自动探测） ---------- */
function detectDelimiter(line) {
  const counts = { ',': 0, '\t': 0, ';': 0 };
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') i++;
      else q = !q;
    } else if (!q && counts[ch] != null) counts[ch] += 1;
  }
  let best = ',';
  for (const d of [',', '\t', ';']) if (counts[d] > counts[best]) best = d;
  return counts[best] > 0 ? best : ',';
}
function parseCsv(text, forcedDelimiter) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) throw new Error('CSV 为空');
  const delim = forcedDelimiter && forcedDelimiter !== 'auto' ? forcedDelimiter : detectDelimiter(lines[0]);
  const splitLine = (line) => {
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
  };
  const header = splitLine(lines[0]).map((h) => h.trim());
  const rows = lines.slice(1).map((l) => {
    const cells = splitLine(l);
    const obj = {};
    header.forEach((h, i) => { obj[h] = (cells[i] ?? '').trim(); });
    return obj;
  });
  return { header, rows, delimiter: delim };
}

function normHeader(h) {
  return String(h || '').toLowerCase().replace(/\s+/g, '_');
}
function findCol(header, names) {
  const lower = header.map(normHeader);
  for (const name of names) {
    const i = lower.indexOf(name.toLowerCase());
    if (i >= 0) return header[i];
  }
  return null;
}
function resolveColumn(header, explicit, key, aliases, context) {
  if (explicit && Object.prototype.hasOwnProperty.call(explicit, key)) {
    const wanted = explicit[key];
    let idx = header.indexOf(wanted);
    if (idx < 0) idx = header.findIndex((h) => h.toLowerCase() === wanted.toLowerCase());
    if (idx < 0) fail(`${context}.${key} 指向的列 "${wanted}" 不存在（表头：${header.join(' | ')}）`);
    return header[idx];
  }
  return aliases ? findCol(header, aliases) : null;
}

/* ---------- AU 列 / 标签解析 ---------- */
function normAuKey(raw, { bare = false } = {}) {
  const s = String(raw || '').trim();
  let m = s.match(/^AU[_\s-]?(\d{1,2})(?:_(?:r|c|intensity))?$/i);
  if (!m && bare) m = s.match(/^(\d{1,2})(?:_(?:r|c|intensity))?$/i);
  if (!m) return null;
  const key = `AU${parseInt(m[1], 10)}`;
  return AU_SET.has(key) ? key : null;
}
function parseAuList(raw) {
  const out = [];
  const seen = new Set();
  for (const token of String(raw || '').split(/[,;+/|&\s]+/)) {
    const key = normAuKey(token, { bare: true });
    if (key && !seen.has(key)) { seen.add(key); out.push(key); }
  }
  return out;
}

/* ---------- 情绪标签同义词归一化（仅明确映射，未知保留原文） ---------- */
const EMOTION_SYNONYMS = new Map();
const addEmotionSyn = (key, words) => {
  for (const w of words) EMOTION_SYNONYMS.set(String(w).toLowerCase().replace(/[\s_-]+/g, ''), key);
};
for (const e of EMOTIONS) addEmotionSyn(e.key, [e.key, e.label, e.labelEn, e.short]);
addEmotionSyn('joy', ['happy', 'happiness', 'smile', 'smiling', 'amusement', '快乐', '高兴']);
addEmotionSyn('sadness', ['sad', 'sorrow', '难过']);
addEmotionSyn('anger', ['angry', 'rage', '生气']);
addEmotionSyn('fear', ['afraid', 'scared', 'fearful', '害怕']);
addEmotionSyn('surprise', ['surprised', 'astonishment', '惊奇']);
addEmotionSyn('disgust', ['disgusted', 'repulsion', '反感']);
addEmotionSyn('contempt', ['contemptuous', 'scorn', '鄙视']);
addEmotionSyn('anxiety', ['anxious', 'nervous', 'worry', 'worried', 'stressed', 'stress', '紧张']);
addEmotionSyn('neutral', ['neutrality', 'calm', 'baseline', '中性']);
function normalizeEmotion(raw) {
  const key = String(raw || '').toLowerCase().replace(/[\s_-]+/g, '').replace(/[.!?。]+$/g, '');
  if (adapter && adapter.labels.emotionMap.has(key)) return adapter.labels.emotionMap.get(key);
  return EMOTION_SYNONYMS.get(key) || null;
}

/* ---------- frames.csv ---------- */
const SUBJECT_ALIASES = ['subject', 'subject_id', 'subjectid', 'participant', 'participant_id', 'participantid', '受试者'];
const SESSION_ALIASES = ['session', 'video', 'clip', 'video_id', 'video_name', 'clip_id', 'filename', 'file_name', 'file', 'trial'];

const framesCsv = parseCsv(readFileSync(framesFile, 'utf8'), adapter?.frames.delimiter);
const frameHeader = framesCsv.header;
const fCols = adapter?.frames?.columns || {};
const frameColumn = (key, aliases) => resolveColumn(frameHeader, fCols, key, aliases, '--adapter frames.columns');
const timeCol = frameColumn('time', ['time', 'timestamp', 't', 'sec', 'seconds', 'time_sec', 'time_s']);
const frameCol = frameColumn('frame', ['frame', 'frame_id', 'frameid', 'frame_index', 'frame_no', 'framenum', 'frame_number', 'index']);
const fSubCol = frameColumn('subject', SUBJECT_ALIASES);
const fSesCol = frameColumn('session', SESSION_ALIASES);
const fBlinkCol = frameColumn('eyesClosed', ['blink', 'eyesclosed', 'eyes_closed', 'eye_closed', 'blink_score']);
const fQualCol = frameColumn('quality', ['quality', 'quality_score', 'img_quality']);
const fStabCol = frameColumn('stability', ['stability', 'stability_score']);
const framesTimeUnit = adapter?.frames?.timeUnit || 'sec';
if (!timeCol && !frameCol) throw new Error('frames.csv 缺少时间列（time/timestamp/t）或 frame 列');

// 收集 AU 列：适配器显式 auColumns 优先；否则同一 AU 优先 _r / _intensity，其次无后缀，最后 _c
const auCols = {};
if (adapter && adapter.frames.hasAuColumns) {
  for (const key of Object.keys(adapter.frames.auColumns)) {
    const col = resolveColumn(frameHeader, adapter.frames.auColumns, key, null, '--adapter frames.auColumns');
    auCols[key] = { col, score: 3 };
  }
} else {
  for (const h of frameHeader) {
    const key = normAuKey(h);
    if (!key) continue;
    const low = h.toLowerCase();
    const score = low.endsWith('_r') || low.endsWith('_intensity') ? 3 : low.endsWith('_c') ? 1 : 2;
    if (!auCols[key] || score > auCols[key].score) auCols[key] = { col: h, score };
  }
}
if (!Object.keys(auCols).length) throw new Error('frames.csv 未找到 AU 列（AU1..AU26 或 AU01_r 风格）');

const frameToSec = (frameNumber) => (Number(frameNumber) - frameBase) / fps;
const sessionOffsets = new Map();
const sessionsBySubject = new Map();
const sessionOrder = [];
let maxEnd = 0;
const frames = [];
for (const row of framesCsv.rows) {
  const subject = row[fSubCol] || subjectFlag || 'subject-unknown';
  const session = row[fSesCol] || sessionFlag || subject;
  const sessionKey = `${subject}::${session}`;
  let t = timeCol ? Number(row[timeCol]) : NaN;
  if (Number.isFinite(t) && framesTimeUnit === 'ms') t = t / 1000;
  if (!Number.isFinite(t)) t = frameCol ? frameToSec(Number(row[frameCol]) || 0) : 0;
  // 多 session 时按出现顺序平铺时间轴，避免不同视频在同一时间轴上重叠
  let offset = sessionOffsets.get(sessionKey);
  if (offset == null) {
    offset = maxEnd > 0 ? maxEnd + 1 / fps : 0;
    sessionOffsets.set(sessionKey, offset);
    sessionOrder.push(sessionKey);
    if (!sessionsBySubject.has(subject)) sessionsBySubject.set(subject, new Set());
    sessionsBySubject.get(subject).add(session);
  }
  t += offset;
  maxEnd = Math.max(maxEnd, t + 1 / fps);
  const au = {};
  for (const k of AU_KEYS) au[k] = 0;
  for (const [k, info] of Object.entries(auCols)) {
    const v = Number(row[info.col]);
    au[k] = Number.isFinite(v) ? v : 0;
  }
  const num = (col, fb) => {
    if (!col) return fb;
    const v = Number(row[col]);
    return Number.isFinite(v) ? v : fb;
  };
  frames.push({
    t: Number(t.toFixed(4)),
    au,
    eyesClosed: num(fBlinkCol, 0),
    stability: num(fStabCol, 1),
    quality: num(fQualCol, 1),
    subject,
    session,
  });
}
if (!frames.length) throw new Error('frames.csv 没有有效帧');

/* ---------- labels.csv ---------- */
const labelsCsv = parseCsv(readFileSync(labelsFile, 'utf8'), adapter?.labels.delimiter);
const lh = labelsCsv.header;
const lCols = adapter?.labels?.columns || {};
const hasLabelCol = (key) => Object.prototype.hasOwnProperty.call(lCols, key);
const labelColumn = (key, aliases) => resolveColumn(lh, lCols, key, aliases, '--adapter labels.columns');
const lSubCol = labelColumn('subject', SUBJECT_ALIASES);
const lSesCol = labelColumn('session', SESSION_ALIASES);
const lAuCol = labelColumn('au', ['au', 'action_unit', 'action_units', 'aus', 'action_unit_coding', 'au_codes']);
const lStartExplicit = hasLabelCol('start');
const lEndExplicit = hasLabelCol('end');
const lApexExplicit = hasLabelCol('apex');
const lStartCol = labelColumn('start', ['start', 'tstart', 'start_sec', 'start_time', 'start_seconds', 'onset', 'onset_sec', 'onset_time', 't_start']);
const lStartFrameCol = lStartExplicit ? null : findCol(lh, ['onsetframe', 'onset_frame', 'onset_frame_id', 'startframe', 'start_frame', 'start_frame_id', 'frame_onset', 'frame_start']);
const lEndCol = labelColumn('end', ['end', 'tend', 'end_sec', 'end_time', 'end_seconds', 'offset', 'offset_sec', 'offset_time', 't_end']);
const lEndFrameCol = lEndExplicit ? null : findCol(lh, ['offsetframe', 'offset_frame', 'offset_frame_id', 'endframe', 'end_frame', 'end_frame_id', 'frame_offset', 'frame_end']);
const lApexCol = labelColumn('apex', ['apex', 'apex_sec', 'apex_time']);
const lApexFrameCol = lApexExplicit ? null : findCol(lh, ['apexframe', 'apex_frame', 'apex_frame_id', 'frame_apex']);
const lEmoCol = labelColumn('emotion', ['emotion', 'emotion_label', 'emotion_category', 'emotion_expression', 'expression', 'label']);

const labelUnit = (key, explicitColumn) => {
  const setKey = `${key}UnitSet`;
  if (adapter?.labels?.[setKey]) return adapter.labels[`${key}Unit`];
  if (explicitColumn) return 'sec';
  return labelsFrames ? 'frame' : 'sec';
};
const startSpec = lStartCol
  ? { col: lStartCol, unit: labelUnit('start', lStartExplicit) }
  : (lStartFrameCol ? { col: lStartFrameCol, unit: 'frame' } : null);
if (!startSpec) throw new Error('labels.csv 缺少开始时间列（start/onset 秒，或 OnsetFrame/StartFrame 帧）');
const endSpec = lEndCol
  ? { col: lEndCol, unit: labelUnit('end', lEndExplicit) }
  : (lEndFrameCol ? { col: lEndFrameCol, unit: 'frame' } : null);
const apexSpec = lApexCol
  ? { col: lApexCol, unit: labelUnit('apex', lApexExplicit) }
  : (lApexFrameCol ? { col: lApexFrameCol, unit: 'frame' } : null);

const toSec = (raw, spec) => {
  const n = Number(raw);
  if (!spec || !Number.isFinite(n)) return NaN;
  if (spec.unit === 'frame') return (n - frameBase) / labelsFps;
  if (spec.unit === 'ms') return n / 1000;
  return n;
};
function resolveLabelSession(row) {
  let subject = row[lSubCol] || subjectFlag || '';
  let session = row[lSesCol] || sessionFlag || '';
  let key = null;
  if (subject && session && sessionOffsets.has(`${subject}::${session}`)) key = `${subject}::${session}`;
  if (!key && session) {
    const matches = sessionOrder.filter((k) => k.slice(k.indexOf('::') + 2) === session);
    if (matches.length === 1) key = matches[0];
  }
  if (!key && subject) {
    const set = sessionsBySubject.get(subject);
    if (set && set.size === 1) {
      const only = [...set][0];
      if (sessionOffsets.has(`${subject}::${only}`)) key = `${subject}::${only}`;
    }
  }
  if (key) {
    const sep = key.indexOf('::');
    if (!subject) subject = key.slice(0, sep);
    if (!session) session = key.slice(sep + 2);
  } else {
    if (!subject) subject = frames[0].subject;
    if (!session) {
      const set = sessionsBySubject.get(subject);
      session = set && set.size === 1 ? [...set][0] : subject;
    }
  }
  const offset = (key && sessionOffsets.get(key)) ?? sessionOffsets.get(`${subject}::${session}`) ?? 0;
  return { subject, session, offset, matched: !!key };
}

const labels = [];
const skippedReasons = { invalidStart: 0, noAu: 0 };
let skipped = 0;
let apexFallbackRows = 0;
let emotionNormalizedRows = 0;
let sessionFallbackRows = 0;
for (const row of labelsCsv.rows) {
  const ctx = resolveLabelSession(row);
  if (!ctx.matched) sessionFallbackRows += 1;
  const start = toSec(row[startSpec.col], startSpec);
  if (!Number.isFinite(start)) { skipped += 1; skippedReasons.invalidStart += 1; continue; }
  const aus = parseAuList(row[lAuCol]);
  if (!aus.length) { skipped += 1; skippedReasons.noAu += 1; continue; }
  let end = toSec(row[endSpec?.col], endSpec);
  let usedApex = false;
  if ((!Number.isFinite(end) || end <= start) && apexSpec) {
    const apex = toSec(row[apexSpec.col], apexSpec);
    if (Number.isFinite(apex) && apex > start) { end = apex; usedApex = true; }
  }
  if (!Number.isFinite(end) || end <= start) end = start + 0.2;
  if (usedApex) apexFallbackRows += 1;

  const emoRaw = lEmoCol ? String(row[lEmoCol] || '').trim() : '';
  const emoMapped = emoRaw ? normalizeEmotion(emoRaw) : null;
  if (emoRaw && emoMapped && emoMapped.toLowerCase() !== emoRaw.toLowerCase()) emotionNormalizedRows += 1;

  for (const au of aus) {
    const label = {
      au,
      tStart: Number((start + ctx.offset).toFixed(3)),
      tEnd: Number((end + ctx.offset).toFixed(3)),
      subject: ctx.subject,
      session: ctx.session,
    };
    if (emoRaw) {
      label.emotion = emoMapped || emoRaw;
      if (emoMapped && emoMapped.toLowerCase() !== emoRaw.toLowerCase()) label.emotionRaw = emoRaw;
    }
    labels.push(label);
  }
}
if (!labels.length) throw new Error('labels.csv 没有可用的事件标签');

const subjects = [...new Set(frames.map((f) => f.subject))];
const dataset = {
  name: dsName || `imported-${subjects.join('+').slice(0, 40)}`,
  version: '1',
  subject: subjects.length === 1 ? subjects[0] : subjects,
  source: {
    framesCsv: path.basename(framesFile),
    labelsCsv: path.basename(labelsFile),
    frameDelimiter: framesCsv.delimiter === '\t' ? 'tab' : framesCsv.delimiter,
    labelDelimiter: labelsCsv.delimiter === '\t' ? 'tab' : labelsCsv.delimiter,
    ...(adapter ? { adapter: { schema: adapter.schema, version: adapter.version, name: adapter.name, sha256: adapter.sha256 } } : {}),
    frameParsing: {
      timeColumn: timeCol || null, frameColumn: frameCol || null, timeUnit: framesTimeUnit,
      frameBase, fps, auSource: adapter && adapter.frames.hasAuColumns ? 'adapter' : 'auto',
    },
    auColumns: Object.fromEntries(Object.entries(auCols).map(([k, v]) => [k, v.col])),
    skippedLabels: skipped,
    skippedReasons,
    labelParsing: {
      startColumn: startSpec.col, startUnit: startSpec.unit,
      endColumn: endSpec?.col || null, endUnit: endSpec?.unit || null,
      apexColumn: apexSpec?.col || null, apexUnit: apexSpec?.unit || null,
      labelsFrames, labelsFps, frameBase,
      apexFallbackRows,
      emotionNormalizedRows,
      sessionFallbackRows,
    },
  },
  frames,
  labels,
};
const text = JSON.stringify(dataset);
if (outFile) {
  mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  writeFileSync(outFile, text, 'utf8');
  console.error(`已写入 ${outFile}`);
} else {
  console.log(text);
}
console.error(`导入完成：${frames.length} 帧 / ${labels.length} 条 AU 标签 / ${subjects.length} 个受试者；跳过 ${skipped} 条标签`);
