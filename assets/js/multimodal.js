/**
 * multimodal.js — 候选批次 87（第九十批）：多模态同步底座（纯函数，无 DOM/无外部依赖）
 *
 * 目标：把真实传感器数据到位时所需的多模态时间轴 schema、CSV/JSONL/JSON 适配器、缺失模态/时钟偏移处理
 *       与合成多模态模拟器先落地；无真实数据时也能先验证对齐/缺失/漂移逻辑。
 *
 * 规范模态（canonical modalities）：
 *   audio  { pitch, energy, speechRate, pause }        音频韵律（音高/能量/语速/停顿）
 *   gaze   { gazeX, gazeY, pupil }                     眼动/瞳孔
 *   head   { yaw, pitch, roll }                        头动/姿态（度）
 *   eda    { eda, scr }                                皮肤电（EDA/SCR）
 *   ecg    { bpm, hrv }                                心电（心率/HRV）
 *   task   { label, level }                            任务事件
 *   ema    { valence, arousal, stress }                自报 EMA
 *
 * 统一时间轴：秒（origin=0），每个模态校正后的样本按时间排序；对齐网格（默认 4 Hz）每格对每个模态取
 * tolerance 内最近样本，否则该模态为 null 并写入 missing[]（缺失显式，不静默插值/填补）。
 * 时钟偏移语义：offset>0 表示该模态记录时钟超前（原始时间戳偏大），校正后 t = 原始 t − offset。
 *
 * 边界：全部为合成夹具/导入格式验证；网格对齐与模拟器只验证 schema/缺失/偏移/确定性，
 *       不代表真实多模态同步精度、真实传感器性能、真实准确率或诊断/测谎结论（真实数据待 ACC-02）。
 */
export const MULTIMODAL_DEFAULTS = Object.freeze({
  modalities: Object.freeze(['audio', 'gaze', 'head', 'eda', 'ecg', 'task', 'ema']),
  gridRate: 4,
  minGridRate: 0.25,
  maxGridRate: 60,
  tolerance: 0.12,
  maxSamples: 50000,
  maxGridRows: 20000,
  maxClockOffset: 10,
  minCoverage: 0.5,
  highMissingRate: 0.25,
  minAnchors: 2,
  simDuration: 60,
  simRate: 8,
  simSeed: 42,
  simOffsetSeconds: 0.35,
  simMissingRate: 0.08,
  simDriftStart: 30,
  simDriftScale: 1,
});

const MODALITY_FIELDS = Object.freeze({
  audio: Object.freeze(['pitch', 'energy', 'speechRate', 'pause']),
  gaze: Object.freeze(['gazeX', 'gazeY', 'pupil']),
  head: Object.freeze(['yaw', 'pitch', 'roll']),
  eda: Object.freeze(['eda', 'scr']),
  ecg: Object.freeze(['bpm', 'hrv']),
  task: Object.freeze(['label', 'level']),
  ema: Object.freeze(['valence', 'arousal', 'stress']),
});
const TEXT_FIELDS = new Set(['label']);
const RESERVED = new Set([
  't', 'time', 'timestamp', 'modality', 'channel', 'values', 'anchor', 'marker', 'eventid',
]);
const FIELD_ALIASES = {
  pitchHz: 'pitch', pitchhz: 'pitch', f0: 'pitch',
  rms: 'energy', loudness: 'energy',
  speech_rate: 'speechRate', speechrate: 'speechRate', rate: 'speechRate',
  pauseRatio: 'pause', pause_ratio: 'pause', pauseDuration: 'pause',
  gaze_x: 'gazeX', gazeX: 'gazeX', gaze_y: 'gazeY', gazeY: 'gazeY',
  pupilSize: 'pupil', pupil_size: 'pupil', pupilDiameter: 'pupil',
  headYaw: 'yaw', head_yaw: 'yaw', headPitch: 'pitch', head_pitch: 'pitch', headRoll: 'roll', head_roll: 'roll',
  skinConductance: 'eda', edaLevel: 'eda', eda_level: 'eda', conductance: 'eda',
  heartRate: 'bpm', heart_rate: 'bpm', rmssd: 'hrv',
  event: 'label', taskLabel: 'label', task_label: 'label',
  emaValence: 'valence', emaArousal: 'arousal', emaStress: 'stress',
};
const recMessages = {
  'invalid-record': '部分记录不是对象，已跳过',
  'missing-time': '部分记录缺少可解析时间戳，已跳过',
  'unknown-modality': '部分记录 modality 不在规范模态列表中，已跳过',
  'invalid-values': '部分记录缺少该模态的有效字段值，已跳过',
  'invalid-field-values': '部分字段值非有限数值/空标签，已忽略',
  'samples-truncated': '有效样本超过 maxSamples，按时间排序后截断',
};

const round = (v, n = 6) => Number((Number.isFinite(Number(v)) ? Number(v) : 0).toFixed(n));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clampNum = (v, lo, hi, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};
const clampInt = (v, lo, hi, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fb;
};
const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const medianOf = (arr) => {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const normalizeKey = (k) => String(k).trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const CANONICAL_FIELD = {};
for (const m of Object.keys(MODALITY_FIELDS)) {
  for (const f of MODALITY_FIELDS[m]) CANONICAL_FIELD[normalizeKey(f)] = f;
}
const ALIAS_FIELD = {};
for (const [k, v] of Object.entries(FIELD_ALIASES)) ALIAS_FIELD[normalizeKey(k)] = v;

function modalityName(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  return MULTIMODAL_DEFAULTS.modalities.includes(s) ? s : null;
}

function resolveSamples(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object') {
    if (Array.isArray(input.records)) return input.records;
    if (Array.isArray(input.samples)) return input.samples;
  }
  return [];
}

function parseTimeValue(raw, unit) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    if (unit === 'ms') return { seconds: raw / 1000 };
    if (unit === 'iso') return { isoMs: raw };
    if (unit === 's') return { seconds: raw };
    return { seconds: Math.abs(raw) > 1e11 ? raw / 1000 : raw };
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return null;
    if (unit === 'iso') {
      const ms = Date.parse(s);
      return Number.isFinite(ms) ? { isoMs: ms } : null;
    }
    if (unit === 'ms' || unit === 's') {
      const n = Number(s);
      if (!Number.isFinite(n)) return null;
      return { seconds: unit === 'ms' ? n / 1000 : n };
    }
    const n = Number(s);
    if (Number.isFinite(n) && /^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) {
      return { seconds: Math.abs(n) > 1e11 ? n / 1000 : n };
    }
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return { isoMs: ms };
  }
  return null;
}

function extractValues(item, modality) {
  const allowed = new Set(MODALITY_FIELDS[modality]);
  const out = {};
  let invalidFields = 0;
  const visit = (obj, isValuesBag) => {
    for (const key of Object.keys(obj)) {
      const nk = normalizeKey(key);
      if (RESERVED.has(nk) && !isValuesBag) continue;
      const canonical = CANONICAL_FIELD[nk] || ALIAS_FIELD[nk];
      if (!canonical || !allowed.has(canonical)) continue;
      const raw = obj[key];
      if (raw == null || raw === '') continue;
      if (TEXT_FIELDS.has(canonical)) {
        const s = typeof raw === 'string' ? raw.trim() : (typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '');
        if (s) out[canonical] = s;
        else invalidFields += 1;
      } else {
        const n = typeof raw === 'number' ? raw : NaN;
        if (Number.isFinite(n)) out[canonical] = round(n, 6);
        else invalidFields += 1;
      }
    }
  };
  if (item.values && typeof item.values === 'object' && !Array.isArray(item.values)) visit(item.values, true);
  visit(item, false);
  return { values: Object.keys(out).length ? out : null, invalidFields };
}

/**
 * 规范化为长表记录 `{t, modality, values, anchor?}`；跳过非法记录并显式计数/警告。
 * @param {Array|{records?:Array,samples?:Array}} input
 * @param {{modality?:string, timeUnit?:'auto'|'s'|'ms'|'iso', maxSamples?:number}} [opts]
 */
export function normalizeMultimodalRecords(input, opts = {}) {
  const D = MULTIMODAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const raw = resolveSamples(input);
  const defaultModality = o.modality == null ? null : modalityName(o.modality);
  const timeUnit = ['auto', 's', 'ms', 'iso'].includes(o.timeUnit) ? o.timeUnit : 'auto';
  const maxSamples = clampInt(o.maxSamples, 1, 500000, D.maxSamples);
  const skipped = { invalidRecord: 0, missingTime: 0, unknownModality: 0, invalidValues: 0, invalidFieldValues: 0 };
  const tmp = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) { skipped.invalidRecord += 1; continue; }
    const modality = modalityName(item.modality ?? item.channel ?? defaultModality);
    if (!modality) { skipped.unknownModality += 1; continue; }
    const rawTime = item.t ?? item.time ?? item.timestamp;
    const parsed = parseTimeValue(rawTime, timeUnit);
    if (!parsed) { skipped.missingTime += 1; continue; }
    const ext = extractValues(item, modality);
    skipped.invalidFieldValues += ext.invalidFields;
    if (!ext.values) { skipped.invalidValues += 1; continue; }
    const anchorRaw = item.anchor ?? item.marker ?? item.eventId;
    const anchor = anchorRaw == null || anchorRaw === '' ? null : String(anchorRaw);
    tmp.push({
      ...(parsed.isoMs != null ? { isoMs: parsed.isoMs } : { seconds: parsed.seconds }),
      modality, values: ext.values, anchor, order: i,
    });
  }
  const base = {
    schema: 'microx-multimodal-records', version: 1, available: false, reason: null,
    evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    records: [], counts: {}, skipped, totalRaw: raw.length, timeUnit, timeOrigin: null,
    truncated: 0, warnings: [],
  };
  if (!raw.length) return { ...base, reason: 'empty-input' };
  if (!tmp.length) {
    const warnings = [];
    for (const [key, code] of [['invalidRecord', 'invalid-record'], ['missingTime', 'missing-time'], ['unknownModality', 'unknown-modality'], ['invalidValues', 'invalid-values']]) {
      if (skipped[key] > 0) warnings.push({ code, count: skipped[key], message: `${skipped[key]} 条记录：${recMessages[code]}` });
    }
    return { ...base, reason: 'no-valid-records', warnings };
  }
  const isoValues = tmp.filter((r) => r.isoMs != null).map((r) => r.isoMs);
  const originMs = isoValues.length ? Math.min(...isoValues) : null;
  let records = tmp.map((r) => {
    const tval = r.isoMs != null ? (r.isoMs - originMs) / 1000 : r.seconds;
    return { t: round(tval, 6), modality: r.modality, values: r.values, ...(r.anchor ? { anchor: r.anchor } : {}) };
  });
  records.sort((a, b) => (a.t - b.t) || (D.modalities.indexOf(a.modality) - D.modalities.indexOf(b.modality)));
  let truncated = 0;
  if (records.length > maxSamples) {
    truncated = records.length - maxSamples;
    records = records.slice(0, maxSamples);
  }
  const counts = {};
  const fields = {};
  for (const r of records) {
    counts[r.modality] = (counts[r.modality] || 0) + 1;
    if (!fields[r.modality]) fields[r.modality] = new Set();
    for (const k of Object.keys(r.values)) fields[r.modality].add(k);
  }
  const fieldsByModality = {};
  for (const m of Object.keys(fields)) fieldsByModality[m] = [...fields[m]].sort();
  const warnings = [];
  for (const [key, code] of [['invalidRecord', 'invalid-record'], ['missingTime', 'missing-time'], ['unknownModality', 'unknown-modality'], ['invalidValues', 'invalid-values']]) {
    if (skipped[key] > 0) warnings.push({ code, count: skipped[key], message: `${skipped[key]} 条记录：${recMessages[code]}` });
  }
  if (skipped.invalidFieldValues > 0) warnings.push({ code: 'invalid-field-values', count: skipped.invalidFieldValues, message: `${skipped.invalidFieldValues} 个字段值无效：${recMessages['invalid-field-values']}` });
  if (truncated > 0) warnings.push({ code: 'samples-truncated', count: truncated, maxSamples, message: `${truncated} 条有效记录：${recMessages['samples-truncated']}（上限 ${maxSamples}）` });
  return {
    ...base, available: true, reason: null, records, counts, fieldsByModality,
    timeOrigin: originMs != null ? new Date(originMs).toISOString() : null,
    truncated, warnings,
    caveat: '多模态记录规范化仅验证 schema 与格式适配，不保证真实传感器同步精度，不代表真实准确率或诊断/测谎结论。',
  };
}

function splitCsvLine(line, delim) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { cells.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function detectDelimiter(line) {
  const cands = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = 0;
  for (const d of cands) {
    const n = splitCsvLine(line, d).length - 1;
    if (n > bestCount) { best = d; bestCount = n; }
  }
  return best;
}

const NON_NUMERIC_COLUMNS = new Set(['modality', 'channel', 'label', 'anchor', 'marker', 'eventid']);

/**
 * 解析 CSV / JSONL / JSON 多模态表为原始记录数组（CSV 需要 time 列与 modality 列或 opts.modality）。
 * @param {string} text
 * @param {{format?:'auto'|'csv'|'jsonl'|'json', modality?:string, delimiter?:string, name?:string}} [opts]
 */
export function parseMultimodalTable(text, opts = {}) {
  const D = MULTIMODAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-multimodal-import', version: 1, available: false, reason: null,
    evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    format: null, records: [], rawCount: 0, skippedLines: 0, warnings: [],
  };
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  if (!src.trim()) return { ...base, reason: 'empty-input' };
  const ext = String(o.name || '').toLowerCase();
  let format = ['auto', 'csv', 'jsonl', 'json'].includes(o.format) ? o.format : 'auto';
  if (format === 'auto') {
    if (ext.endsWith('.jsonl') || ext.endsWith('.ndjson')) format = 'jsonl';
    else if (ext.endsWith('.csv') || ext.endsWith('.tsv')) format = 'csv';
    else if (ext.endsWith('.json')) format = 'json';
    else {
      const first = src.trim()[0];
      if (first === '[' || first === '{') {
        try { JSON.parse(src); format = 'json'; } catch { format = 'jsonl'; }
      } else format = 'csv';
    }
  }
  const defaultModality = o.modality == null ? null : modalityName(o.modality);
  if (o.modality != null && !defaultModality) return { ...base, format, reason: 'unknown-modality' };

  if (format === 'json') {
    let obj;
    try { obj = JSON.parse(src); } catch { return { ...base, format: 'json', reason: 'invalid-json' }; }
    let arr = null;
    let fileModality = null;
    if (Array.isArray(obj)) arr = obj;
    else if (obj && typeof obj === 'object' && Array.isArray(obj.records)) { arr = obj.records; fileModality = obj.modality ?? null; }
    else if (obj && typeof obj === 'object' && Array.isArray(obj.samples)) { arr = obj.samples; fileModality = obj.modality ?? null; }
    else if (obj && typeof obj === 'object' && (obj.t != null || obj.time != null || obj.timestamp != null)) arr = [obj];
    if (!arr) return { ...base, format: 'json', reason: 'invalid-json-structure' };
    if (!arr.length) return { ...base, format: 'json', reason: 'empty-input' };
    const mod = defaultModality || fileModality;
    const records = arr.map((r) => (r && typeof r === 'object' && !Array.isArray(r) && mod && (r.modality ?? r.channel) == null ? { ...r, modality: mod } : r));
    return { ...base, available: true, format: 'json', records, rawCount: arr.length };
  }

  if (format === 'jsonl') {
    const lines = src.split(/\r?\n/);
    const records = [];
    let skippedLines = 0;
    let dataLines = 0;
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      dataLines += 1;
      let obj;
      try { obj = JSON.parse(s); } catch { skippedLines += 1; continue; }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { skippedLines += 1; continue; }
      const rec = defaultModality && (obj.modality ?? obj.channel) == null ? { ...obj, modality: defaultModality } : obj;
      records.push(rec);
    }
    if (!dataLines) return { ...base, format: 'jsonl', reason: 'empty-input' };
    if (!records.length) return { ...base, format: 'jsonl', reason: 'no-valid-lines', rawCount: dataLines, skippedLines };
    const warnings = skippedLines > 0 ? [{ code: 'invalid-lines', count: skippedLines, message: `${skippedLines} 行不是有效 JSON 对象，已跳过` }] : [];
    return { ...base, available: true, format: 'jsonl', records, rawCount: dataLines, skippedLines, warnings };
  }

  // CSV / TSV
  const lines = src.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return { ...base, format: 'csv', reason: 'empty-input' };
  const delim = typeof o.delimiter === 'string' && o.delimiter.length === 1 ? o.delimiter : detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delim);
  const headerNorms = headers.map((h) => normalizeKey(h));
  const timeCol = headerNorms.findIndex((h) => ['t', 'time', 'timestamp', 'sec', 'seconds'].includes(h));
  const modalityCol = headerNorms.findIndex((h) => ['modality', 'channel'].includes(h));
  if (timeCol < 0) return { ...base, format: 'csv', reason: 'missing-time-column', headers };
  if (modalityCol < 0 && !defaultModality) return { ...base, format: 'csv', reason: 'missing-modality', headers };
  if (lines.length < 2) return { ...base, format: 'csv', reason: 'empty-input', headers };
  const records = [];
  let skippedLines = 0;
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delim);
    if (cells.every((c) => c === '')) { skippedLines += 1; continue; }
    if (cells.length !== headers.length) { skippedLines += 1; continue; }
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j];
      if (!key) continue;
      const nk = normalizeKey(key);
      let val = cells[j];
      if (NON_NUMERIC_COLUMNS.has(nk)) {
        if (nk === 'modality' || nk === 'channel') {
          const m = modalityName(val);
          obj.modality = m || val;
        } else obj[key] = val;
      } else if (val !== '' && Number.isFinite(Number(val))) val = Number(val);
      if (!(nk === 'modality' || nk === 'channel')) obj[key] = val;
    }
    if ((obj.modality ?? obj.channel) == null && defaultModality) obj.modality = defaultModality;
    records.push(obj);
  }
  if (!records.length) {
    return { ...base, format: 'csv', reason: 'no-valid-rows', headers, rawCount: lines.length - 1, skippedLines, warnings: [{ code: 'malformed-rows', count: skippedLines, message: `${skippedLines} 行列数与表头不一致或为空，已跳过` }] };
  }
  const warnings = skippedLines > 0 ? [{ code: 'malformed-rows', count: skippedLines, message: `${skippedLines} 行列数与表头不一致或为空，已跳过` }] : [];
  return { ...base, available: true, format: 'csv', records, rawCount: lines.length - 1, skippedLines, delimiter: delim, headers, warnings };
}

function asNormalized(input, opts) {
  if (input && typeof input === 'object' && input.schema === 'microx-multimodal-records') return input;
  return normalizeMultimodalRecords(input, opts);
}

/**
 * 用两模态共享的 anchor 标记估计目标模态时钟偏移：offset = median(t_target − t_ref)（正值=目标记录时钟超前）。
 * @param {Array|object} referenceInput 参考模态记录（须含 anchor 字段）
 * @param {Array|object} targetInput 目标模态记录（须含 anchor 字段）
 * @param {{minAnchors?:number, tolerance?:number, maxClockOffset?:number, modality?:string, timeUnit?:string}} [opts]
 */
export function estimateClockOffset(referenceInput, targetInput, opts = {}) {
  const D = MULTIMODAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-multimodal-clock-offset', version: 1, available: false, reason: null,
    evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    method: 'shared-anchor-median', offset: null, matches: 0, anchors: [], residualMax: null,
    tolerance: clampNum(o.tolerance, 0.001, 60, D.tolerance),
    minAnchors: clampInt(o.minAnchors, 1, 1000, D.minAnchors),
    maxClockOffset: clampNum(o.maxClockOffset, 0.1, 3600, D.maxClockOffset),
    withinTolerance: false,
  };
  const ref = asNormalized(referenceInput, { ...o, modality: o.referenceModality ?? o.modality, timeUnit: o.timeUnit });
  const tgt = asNormalized(targetInput, { ...o, modality: o.targetModality ?? o.modality, timeUnit: o.timeUnit });
  if (!ref.available) return { ...base, reason: 'no-reference-records' };
  if (!tgt.available) return { ...base, reason: 'no-target-records' };
  const collect = (recs) => {
    const map = new Map();
    for (const r of recs) if (r.anchor) {
      if (!map.has(r.anchor)) map.set(r.anchor, []);
      map.get(r.anchor).push(r.t);
    }
    const out = new Map();
    for (const [k, arr] of map) out.set(k, medianOf(arr));
    return out;
  };
  const refMap = collect(ref.records);
  const tgtMap = collect(tgt.records);
  const anchors = [...refMap.keys()].filter((k) => tgtMap.has(k)).sort();
  if (anchors.length < base.minAnchors) return { ...base, reason: 'insufficient-anchors', matches: anchors.length, anchors };
  const deltas = anchors.map((k) => tgtMap.get(k) - refMap.get(k));
  const offset = medianOf(deltas);
  const residualMax = Math.max(...deltas.map((d) => Math.abs(d - offset)));
  if (Math.abs(offset) > base.maxClockOffset + 1e-9) {
    return { ...base, reason: 'offset-out-of-range', offset: round(offset, 6), matches: anchors.length, anchors, residualMax: round(residualMax, 6) };
  }
  return {
    ...base, available: true, reason: null, offset: round(offset, 6),
    matches: anchors.length, anchors, residualMax: round(residualMax, 6),
    withinTolerance: residualMax <= base.tolerance + 1e-9,
  };
}

/**
 * 对齐为统一多模态时间轴：应用时钟偏移（t_corrected = t − offset）、排序、按 gridRate 生成网格，
 * 每格对每个模态在 tolerance 内取最近样本；缺失显式写入 row.missing，不插值/不填补。
 * @param {Array|object} input 原始记录或 normalizeMultimodalRecords 结果
 * @param {{gridRate?:number, tolerance?:number, offsets?:Record<string,number>, offset?:number, timeUnit?:string, modality?:string, duration?:number, maxSamples?:number, maxGridRows?:number}} [opts]
 */
export function alignMultimodalTimeline(input, opts = {}) {
  const D = MULTIMODAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-multimodal-timeline', version: 1, available: false, reason: null,
    evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    canonicalModalities: D.modalities.slice(), presentModalities: [], missingModalities: D.modalities.slice(),
    modalities: {}, gridRate: D.gridRate, step: round(1 / D.gridRate, 6), tolerance: D.tolerance,
    start: 0, end: 0, duration: 0, rowCount: 0, grid: [], records: [], offsets: {},
    alignment: { tolerance: D.tolerance, gridRate: D.gridRate, rowCount: 0, matchedCells: 0, missingCells: 0, totalCells: 0, missingRate: null, maxMatchedDeviation: null, withinTolerance: false },
    warnings: [],
  };
  const norm = asNormalized(input, o);
  if (!norm.available) {
    return {
      ...base, reason: norm.reason || 'no-valid-records',
      warnings: Array.isArray(norm.warnings) ? norm.warnings.slice() : [],
      records: [],
      source: { records: 0, totalRaw: norm.totalRaw || 0, truncated: 0 },
    };
  }
  const gridRate = clampNum(o.gridRate, D.minGridRate, D.maxGridRate, D.gridRate);
  const tolerance = clampNum(o.tolerance, 0.0001, 60, D.tolerance);
  const maxClockOffset = clampNum(o.maxClockOffset, 0.1, 3600, D.maxClockOffset);
  const maxGridRows = clampInt(o.maxGridRows, 1, 500000, D.maxGridRows);
  const warnings = Array.isArray(norm.warnings) ? norm.warnings.slice() : [];
  const resolvedOffsets = {};
  let invalidOffsets = 0;
  for (const m of D.modalities) resolvedOffsets[m] = 0;
  if (o.offset != null) {
    const n = Number(o.offset);
    if (Number.isFinite(n) && Math.abs(n) <= maxClockOffset) {
      for (const m of D.modalities) resolvedOffsets[m] = round(n, 6);
    } else invalidOffsets += 1;
  }
  if (o.offsets && typeof o.offsets === 'object' && !Array.isArray(o.offsets)) {
    for (const [k, v] of Object.entries(o.offsets)) {
      const m = modalityName(k);
      const n = Number(v);
      if (!m || !Number.isFinite(n) || Math.abs(n) > maxClockOffset) { invalidOffsets += 1; continue; }
      resolvedOffsets[m] = round(n, 6);
    }
  }
  if (invalidOffsets > 0) warnings.push({ code: 'invalid-offset', count: invalidOffsets, maxClockOffset, message: `${invalidOffsets} 个时钟偏移非法/超界（|offset|>${maxClockOffset}s）已忽略，按 0 处理` });
  const records = norm.records.map((r) => ({
    t: round(r.t - (resolvedOffsets[r.modality] || 0), 6),
    originalT: r.t, modality: r.modality, values: { ...r.values },
    ...(r.anchor ? { anchor: r.anchor } : {}),
  }));
  records.sort((a, b) => (a.t - b.t) || (D.modalities.indexOf(a.modality) - D.modalities.indexOf(b.modality)));
  const maxT = records.length ? records[records.length - 1].t : 0;
  const start = clampNum(o.gridStart, -1e6, 1e6, 0);
  const duration = Number.isFinite(Number(o.duration)) && Number(o.duration) >= 0
    ? Number(o.duration)
    : Math.max(0, round(maxT - start, 6));
  const end = round(start + duration, 6);
  const step = 1 / gridRate;
  let rowCount = Math.floor(duration * gridRate + 1e-9) + 1;
  let gridTruncated = 0;
  if (rowCount > maxGridRows) { gridTruncated = rowCount - maxGridRows; rowCount = maxGridRows; }
  const byModality = {};
  for (const m of D.modalities) byModality[m] = [];
  for (const r of records) byModality[r.modality].push(r);
  const nearest = (arr, t) => {
    if (!arr.length) return null;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].t < t) lo = mid + 1; else hi = mid;
    }
    let best = arr[lo];
    let bestDiff = Math.abs(best.t - t);
    if (lo > 0) {
      const left = arr[lo - 1];
      const dLeft = Math.abs(left.t - t);
      if (dLeft < bestDiff || (dLeft === bestDiff && left.t <= t)) { best = left; bestDiff = dLeft; }
    }
    return { rec: best, diff: bestDiff };
  };
  const stats = {};
  for (const m of D.modalities) {
    const arr = byModality[m];
    const fields = new Set();
    for (const r of arr) for (const k of Object.keys(r.values)) fields.add(k);
    stats[m] = {
      present: arr.length > 0, samples: arr.length, fields: [...fields].sort(),
      tMin: arr.length ? round(arr[0].t, 6) : null, tMax: arr.length ? round(arr[arr.length - 1].t, 6) : null,
      offsetApplied: resolvedOffsets[m], matchedRows: 0, missingRows: 0, coverage: 0, missingRate: 1,
      maxDeviation: null, meanDeviation: null, _sumDiff: 0,
    };
  }
  const grid = [];
  for (let i = 0; i < rowCount; i++) {
    const t = round(start + i * step, 6);
    const row = { t };
    const missing = [];
    for (const m of D.modalities) {
      const hit = nearest(byModality[m], t);
      if (hit && hit.diff <= tolerance + 1e-9) {
        row[m] = { ...hit.rec.values };
        const st = stats[m];
        st.matchedRows += 1;
        st._sumDiff += hit.diff;
        st.maxDeviation = st.maxDeviation == null ? hit.diff : Math.max(st.maxDeviation, hit.diff);
      } else {
        row[m] = null;
        missing.push(m);
      }
    }
    row.missing = missing;
    grid.push(row);
  }
  let matchedCells = 0;
  let totalCells = 0;
  let maxMatchedDeviation = 0;
  for (const m of D.modalities) {
    const st = stats[m];
    st.coverage = rowCount ? round(st.matchedRows / rowCount, 4) : 0;
    st.missingRows = rowCount - st.matchedRows;
    st.missingRate = rowCount ? round(st.missingRows / rowCount, 4) : 1;
    st.maxDeviation = st.maxDeviation == null ? null : round(st.maxDeviation, 6);
    st.meanDeviation = st.matchedRows ? round(st._sumDiff / st.matchedRows, 6) : null;
    delete st._sumDiff;
    matchedCells += st.matchedRows;
    totalCells += rowCount;
    if (st.maxDeviation != null) maxMatchedDeviation = Math.max(maxMatchedDeviation, st.maxDeviation);
  }
  const presentModalities = D.modalities.filter((m) => stats[m].present);
  const missingModalities = D.modalities.filter((m) => !stats[m].present);
  for (const m of missingModalities) warnings.push({ code: 'missing-modality', modality: m, message: `模态 ${m} 无有效样本：对齐网格中显式标记缺失（不插值/不填补）` });
  for (const m of presentModalities) {
    if (stats[m].coverage < D.minCoverage) warnings.push({ code: 'low-coverage', modality: m, coverage: stats[m].coverage, threshold: D.minCoverage, message: `模态 ${m} 网格覆盖率 ${stats[m].coverage} 低于阈值 ${D.minCoverage}` });
  }
  const missingRate = totalCells ? round((totalCells - matchedCells) / totalCells, 4) : null;
  if (missingRate != null && missingRate > D.highMissingRate) warnings.push({ code: 'high-missing-rate', missingRate, threshold: D.highMissingRate, message: `网格总缺失率 ${missingRate} 高于阈值 ${D.highMissingRate}` });
  if (gridTruncated > 0) warnings.push({ code: 'grid-truncated', count: gridTruncated, maxGridRows, message: `网格行数超过上限 ${maxGridRows}，已截断 ${gridTruncated} 行` });
  const alignment = {
    tolerance, gridRate, step: round(step, 6), rowCount,
    matchedCells, missingCells: totalCells - matchedCells, totalCells,
    missingRate,
    maxMatchedDeviation: matchedCells ? round(maxMatchedDeviation, 6) : null,
    withinTolerance: matchedCells ? maxMatchedDeviation <= tolerance + 1e-9 : true,
  };
  return {
    ...base, available: true, reason: null,
    gridRate, step: round(step, 6), tolerance, start: round(start, 6), end, duration: round(duration, 6),
    presentModalities, missingModalities, modalities: stats,
    rowCount: grid.length, grid, records, offsets: resolvedOffsets,
    alignment,
    source: {
      records: records.length, totalRaw: norm.totalRaw || records.length,
      truncated: norm.truncated || 0, skipped: norm.skipped || null, timeOrigin: norm.timeOrigin || null,
    },
    warnings,
    caveat: '多模态时间轴对齐仅验证统一 schema/偏移校正/显式缺失与确定性；网格取最近样本，不插值；合成夹具不代表真实多模态同步精度、真实准确率或诊断/测谎结论（真实数据待 ACC-02）。',
  };
}

/**
 * 与既有帧时间轴（如 benchmark/import_dataset 帧数组 [{t, au,...}]）按最近网格行合并；
 * 每帧附加 `multimodal`（各模态值）与 `missing`（缺失模态显式列表），无匹配时 multimodal=null。
 * @param {object} timeline alignMultimodalTimeline 结果
 * @param {Array|{frames?:Array}} frames 既有帧数组
 * @param {{frameTolerance?:number}} [opts]
 */
export function mergeMultimodalWithFrames(timeline, frames, opts = {}) {
  const D = MULTIMODAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const base = {
    schema: 'microx-multimodal-merged', version: 1, available: false, reason: null,
    evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    gridRate: D.gridRate, tolerance: D.tolerance, frames: [], skippedFrames: 0,
    summary: null, warnings: [],
  };
  if (!timeline || timeline.available !== true || !Array.isArray(timeline.grid) || !timeline.grid.length || !Array.isArray(timeline.canonicalModalities)) {
    return { ...base, reason: 'no-multimodal-timeline' };
  }
  const rawFrames = Array.isArray(frames) ? frames : (frames && typeof frames === 'object' && Array.isArray(frames.frames) ? frames.frames : []);
  const skipped = [];
  const valid = [];
  for (let i = 0; i < rawFrames.length; i++) {
    const f = rawFrames[i];
    if (!f || typeof f !== 'object' || Array.isArray(f)) { skipped.push(i); continue; }
    const tRaw = f.t ?? f.time;
    const t = typeof tRaw === 'number' ? tRaw : NaN;
    if (!Number.isFinite(t)) { skipped.push(i); continue; }
    valid.push({ t, order: i, frame: f });
  }
  if (!valid.length) return { ...base, reason: 'no-valid-frames', skippedFrames: rawFrames.length };
  valid.sort((a, b) => (a.t - b.t) || (a.order - b.order));
  const frameTolerance = clampNum(o.frameTolerance, 0, 3600, timeline.tolerance);
  const grid = timeline.grid;
  const canonical = timeline.canonicalModalities.slice();
  const findNearest = (t) => {
    let lo = 0;
    let hi = grid.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (grid[mid].t < t) lo = mid + 1; else hi = mid;
    }
    let best = grid[lo];
    let diff = Math.abs(best.t - t);
    if (lo > 0) {
      const dLeft = Math.abs(grid[lo - 1].t - t);
      if (dLeft < diff || (dLeft === diff && grid[lo - 1].t <= t)) { best = grid[lo - 1]; diff = dLeft; }
    }
    return { row: best, diff };
  };
  const coverage = {};
  for (const m of timeline.presentModalities) coverage[m] = 0;
  let withMultimodal = 0;
  const outFrames = [];
  for (const item of valid) {
    const hit = findNearest(item.t);
    const matched = hit.diff <= frameTolerance + 1e-9;
    let multimodal = null;
    let missing;
    if (matched) {
      withMultimodal += 1;
      multimodal = {};
      for (const m of canonical) multimodal[m] = hit.row[m] == null ? null : { ...hit.row[m] };
      missing = hit.row.missing.slice();
      for (const m of timeline.presentModalities) if (hit.row[m] != null) coverage[m] += 1;
    } else {
      missing = canonical.slice();
    }
    outFrames.push({
      ...item.frame, t: item.t, frameIndex: item.order, gridT: matched ? round(hit.row.t, 6) : null,
      multimodal, missing,
    });
  }
  const n = outFrames.length;
  const coverageByModality = {};
  for (const m of timeline.presentModalities) coverageByModality[m] = round(coverage[m] / n, 4);
  const warnings = [];
  if (skipped.length) warnings.push({ code: 'invalid-frames', count: skipped.length, message: `${skipped.length} 帧不是对象或缺少有限时间戳，已跳过` });
  if (withMultimodal < n) warnings.push({ code: 'frames-without-multimodal', count: n - withMultimodal, tolerance: frameTolerance, message: `${n - withMultimodal} 帧在 frameTolerance=${frameTolerance}s 内无匹配网格行` });
  return {
    ...base, available: true, reason: null, gridRate: timeline.gridRate, tolerance: frameTolerance,
    frames: outFrames, skippedFrames: skipped.length,
    summary: {
      frames: n, withMultimodal, withoutMultimodal: n - withMultimodal,
      coverageByModality, missingModalities: timeline.missingModalities.slice(),
      source: { rowCount: timeline.rowCount, duration: timeline.duration, tolerance: timeline.tolerance },
    },
    warnings,
    caveat: '与既有帧时间轴合并仅验证逐帧关联/缺失显式标记；不代表真实多模态融合精度或诊断/测谎结论。',
  };
}

function lcg(seed) {
  let s = (Number(seed) >>> 0);
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/**
 * 合成多模态流模拟器（确定性种子）：生成潜状态 + audio/gaze/head/eda/ecg/task/ema 记录，
 * 支持注入漂移（driftStart/driftScale）、缺失模态（missingModalities/missingRate）与时钟偏移（offsets）。
 * @param {{duration?:number, rate?:number, seed?:number, missingRate?:number, driftStart?:number, driftScale?:number,
 *          offsets?:Record<string,number>, offset?:number, missingModalities?:string[], taskTimes?:number[], emaTimes?:number[]}} [opts]
 */
export function simulateMultimodalStream(opts = {}) {
  const D = MULTIMODAL_DEFAULTS;
  const o = opts && typeof opts === 'object' ? opts : {};
  const duration = clampNum(o.duration, 2, 3600, D.simDuration);
  const rate = clampNum(o.rate, 1, 60, D.simRate);
  const seed = clampInt(o.seed, 0, 0xffffffff, D.simSeed);
  const missingRate = clampNum(o.missingRate, 0, 0.95, D.simMissingRate);
  const driftStart = clampNum(o.driftStart, 0, duration, Math.min(D.simDriftStart, duration / 2));
  const driftScale = clampNum(o.driftScale, -5, 5, D.simDriftScale);
  const warnings = [];
  const offsets = {};
  for (const m of D.modalities) offsets[m] = 0;
  if (o.offset != null) {
    const n = Number(o.offset);
    if (Number.isFinite(n) && Math.abs(n) <= D.maxClockOffset) for (const m of D.modalities) offsets[m] = round(n, 6);
    else warnings.push({ code: 'invalid-offset', message: 'offset 非法或超界，已忽略（按 0）' });
  }
  if (o.offsets && typeof o.offsets === 'object' && !Array.isArray(o.offsets)) {
    for (const [k, v] of Object.entries(o.offsets)) {
      const m = modalityName(k);
      const n = Number(v);
      if (!m || !Number.isFinite(n) || Math.abs(n) > D.maxClockOffset) {
        warnings.push({ code: 'invalid-offset', modality: String(k), message: `时钟偏移 ${k}=${v} 非法或超界，已忽略` });
        continue;
      }
      offsets[m] = round(n, 6);
    }
  }
  const missingModalities = [];
  if (Array.isArray(o.missingModalities)) {
    for (const raw of o.missingModalities) {
      const m = modalityName(raw);
      if (m && !missingModalities.includes(m)) missingModalities.push(m);
    }
  }
  const rng = lcg(seed);
  const noise = () => (rng() + rng() + rng() + rng() - 2);
  const latentAt = (t) => {
    const base = Math.sin((2 * Math.PI * t) / Math.max(8, duration / 3)) * 0.6;
    const ramp = t >= driftStart ? Math.min(1, (t - driftStart) / Math.max(1, duration * 0.25)) : 0;
    return base + ramp * driftScale;
  };
  const records = [];
  const push = (m, t, values) => {
    if (missingModalities.includes(m)) return;
    records.push({ t: round(t + offsets[m], 6), modality: m, values });
  };
  const continuousN = Math.floor(duration * rate + 1e-9) + 1;
  const truth = [];
  for (let i = 0; i < continuousN; i++) {
    const t = round(i / rate, 6);
    const L = latentAt(t);
    truth.push({ t, latent: round(L, 6) });
    const roll = (m) => m === 'task' || m === 'ema' ? false : (missingRate > 0 && rng() < missingRate);
    if (!roll('audio')) push('audio', t, {
      pitch: round(170 + 28 * L + 6 * noise(), 4),
      energy: round(clampNum(0.45 + 0.1 * L + 0.03 * noise(), 0, 5, 0.45), 4),
      speechRate: round(clampNum(4.2 + 0.45 * L + 0.25 * noise(), 0.5, 12, 4.2), 4),
      pause: round(clampNum(0.16 - 0.04 * L + 0.02 * noise(), 0, 1, 0.16), 4),
    });
    if (!roll('gaze')) push('gaze', t, {
      gazeX: round(0.5 * Math.sin(t / 3) + 0.05 * noise(), 4),
      gazeY: round(0.3 * Math.cos(t / 4) + 0.05 * noise(), 4),
      pupil: round(clampNum(3.2 + 0.55 * L + 0.12 * noise(), 1, 9, 3.2), 4),
    });
    if (!roll('head')) push('head', t, {
      yaw: round(4 * Math.sin(t / 6) + 0.8 * noise(), 4),
      pitch: round(2 * Math.sin(t / 9) + 0.6 * noise(), 4),
      roll: round(1.5 * Math.sin(t / 7) + 0.5 * noise(), 4),
    });
    if (!roll('eda')) push('eda', t, {
      eda: round(clampNum(2.0 + 0.7 * L + 0.08 * noise(), 0.1, 30, 2.0), 4),
      scr: round(clampNum(0.2 * L + 0.1 + 0.05 * noise(), 0, 2, 0.1), 4),
    });
    if (!roll('ecg')) push('ecg', t, {
      bpm: round(clampNum(68 + 8 * L + 1.5 * noise(), 30, 200, 68), 4),
      hrv: round(clampNum(46 - 5 * L + 2 * noise(), 5, 200, 46), 4),
    });
  }
  const defaultTask = [0.15, 0.5, 0.75].map((f) => round(duration * f, 6));
  const taskTimesRaw = Array.isArray(o.taskTimes) ? o.taskTimes.map(Number).filter((x) => Number.isFinite(x) && x >= 0 && x <= duration) : defaultTask;
  const taskTimes = [...new Set(taskTimesRaw.map((x) => round(x, 6)))].sort((a, b) => a - b);
  const taskLabels = ['baseline', 'stress-task', 'recovery'];
  taskTimes.forEach((t, i) => {
    const L = latentAt(t);
    push('task', t, { label: i < taskLabels.length ? taskLabels[i] : `task-${i + 1}`, level: round(clampNum(1 + 0.5 * L, 0, 10, 1), 4) });
  });
  const defaultEma = [0, 0.33, 0.66, 1].map((f) => round(duration * f, 6));
  const emaTimesRaw = Array.isArray(o.emaTimes) ? o.emaTimes.map(Number).filter((x) => Number.isFinite(x) && x >= 0 && x <= duration) : defaultEma;
  const emaTimes = [...new Set(emaTimesRaw.map((x) => round(x, 6)))].sort((a, b) => a - b);
  emaTimes.forEach((t) => {
    const L = latentAt(t);
    push('ema', t, {
      valence: round(clampNum(0.2 - 0.3 * L, -1, 1, 0.2), 4),
      arousal: round(clampNum(0.3 + 0.4 * L, 0, 1, 0.3), 4),
      stress: round(clampNum(0.3 + 0.35 * L, 0, 1, 0.3), 4),
    });
  });
  records.sort((a, b) => (a.t - b.t) || (D.modalities.indexOf(a.modality) - D.modalities.indexOf(b.modality)));
  const counts = {};
  for (const m of D.modalities) counts[m] = 0;
  for (const r of records) counts[r.modality] += 1;
  const before = truth.filter((x) => x.t < driftStart).map((x) => x.latent);
  const after = truth.filter((x) => x.t >= driftStart).map((x) => x.latent);
  const latentBefore = before.length ? meanOf(before) : 0;
  const latentAfter = after.length ? meanOf(after) : 0;
  return {
    schema: 'microx-multimodal-synthetic-stream', version: 1, available: true, reason: null,
    evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
    seed, duration: round(duration, 6), rate, missingRate, missingModalities,
    driftStart: round(driftStart, 6), driftScale, offsets,
    taskTimes, emaTimes, records, recordCount: records.length, counts,
    truth, truthSummary: {
      latentBefore: round(latentBefore, 6), latentAfter: round(latentAfter, 6),
      latentDelta: round(latentAfter - latentBefore, 6),
    },
    warnings,
    caveat: '合成多模态流仅用于验证对齐/缺失/偏移/漂移处理与确定性；潜状态与传感器读数均为合成构造，不代表真实多模态测量、真实准确率或诊断/测谎结论。',
  };
}
