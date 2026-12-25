/**
 * tests/multimodal_tools.mjs — 多模态同步底座回归（候选批次 87 / 第九十批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) MULTIMODAL_DEFAULTS 冻结默认值；parseMultimodalTable CSV(BOM/别名)/JSONL/JSON 自动与显式格式、非法行计数；
 *     normalizeMultimodalRecords 字段别名、无效记录/时间/模态/字段跳过计数与警告、ms/ISO 时间、确定性、
 *     不修改入参、JSON 往返等价、maxSamples 截断；
 *  2) estimateClockOffset：共享 anchor 中位数估计、残差/withinTolerance、离群 anchor 稳健但残差暴露、
 *     对象包装/顺序无关/JSON 往返、退化（无参考/无目标/锚点不足/偏移越界/非法选项回退）；
 *  3) alignMultimodalTimeline：时钟偏移校正（统一秒网格、缺失模态显式 null+missing、不插值）、未校正时低覆盖告警、
 *     合成多模态流对齐/稀疏模态低覆盖/高缺失率、网格截断/时长/起点、非法选项回退、确定性、退化 available:false；
 *  4) mergeMultimodalWithFrames：既有帧与网格关联、未匹配/非法帧显式计数、对象包装、frameTolerance 默认/夹取/越界、
 *     缺失模态显式、确定性、退化；
 *  5) simulateMultimodalStream：默认种子确定性、计数/时序/字段/有限性、不同种子差异、缺失模态、时钟偏移与
 *     非法偏移警告、任务/EMA 时间点与夹取、漂移注入汇总；
 *  6) CLI scripts/import_multimodal.mjs 正向：CSV 导入+--out 一致、选项/摘要、JSONL+--modality/--offset/--duration/
 *     --max-samples、--offsets、--frames、--clock-ref/--apply-clock-offset（显式/推断）与未应用对照；
 *  7) CLI 退化与非法：全部无效记录 exit 0 + available:false/reason、时钟估计不可用、帧合并不可用、
 *     参数/文件/JSON/结构/样本格式非法 exit 2、--help exit 0；
 *  8) 接线静态契约：index.js 导出 7 符号、sw.js 预缓存 multimodal.js、CLI 导入与选项、package/run-all/CI。
 * 说明：全部为格式适配/合成夹具验证；对齐与时钟偏移估计不代表真实传感器同步精度、真实准确率或诊断/测谎结论。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MULTIMODAL_DEFAULTS, normalizeMultimodalRecords, parseMultimodalTable,
  estimateClockOffset, alignMultimodalTimeline, mergeMultimodalWithFrames, simulateMultimodalStream,
} from '../assets/js/multimodal.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'import_multimodal.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-multimodal-'));
const writeFile = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text, 'utf8'); return p; };
const writeJson = (name, obj) => writeFile(name, JSON.stringify(obj));
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const near = (a, b, eps = 1e-3) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCsv = (headers, rows) => [headers.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
const M = MULTIMODAL_DEFAULTS.modalities;
const CANON = ['audio', 'gaze', 'head', 'eda', 'ecg', 'task', 'ema'];
const KEY_SETS = {
  audio: 'energy,pause,pitch,speechRate', gaze: 'gazeX,gazeY,pupil', head: 'pitch,roll,yaw',
  eda: 'eda,scr', ecg: 'bpm,hrv', task: 'label,level', ema: 'arousal,stress,valence',
};

try {
  // 1) 默认值 / 解析 / 规范化
  try {
    const D = MULTIMODAL_DEFAULTS;
    const okDef = Object.isFrozen(D) && Object.isFrozen(D.modalities)
      && D.modalities.join(',') === CANON.join(',') && D.gridRate === 4 && D.minGridRate === 0.25 && D.maxGridRate === 60
      && D.tolerance === 0.12 && D.maxSamples === 50000 && D.maxGridRows === 20000 && D.maxClockOffset === 10
      && D.minCoverage === 0.5 && D.highMissingRate === 0.25 && D.minAnchors === 2
      && D.simDuration === 60 && D.simRate === 8 && D.simSeed === 42 && D.simOffsetSeconds === 0.35
      && D.simMissingRate === 0.08 && D.simDriftStart === 30 && D.simDriftScale === 1;
    const csv = '\uFEFFt,modality,pitch,energy,speech_rate,pauseDuration\n0.0,audio,170,0.45,4.2,0.16\n0.25,audio,171,0.46,4.3,0.15\n0.5,audio,170.5,0.44,4.25,0.155\n';
    const pc = parseMultimodalTable(csv, { format: 'auto', name: 'demo.csv' });
    const nc = normalizeMultimodalRecords(pc.records);
    const nc2 = normalizeMultimodalRecords(pc.records);
    const okCsv = pc.available === true && pc.format === 'csv' && pc.delimiter === ',' && pc.rawCount === 3 && pc.skippedLines === 0
      && pc.headers.join(',') === 't,modality,pitch,energy,speech_rate,pauseDuration'
      && nc.available === true && nc.schema === 'microx-multimodal-records' && nc.reason === null && nc.totalRaw === 3
      && nc.records.length === 3 && nc.counts.audio === 3 && nc.timeOrigin === null && nc.truncated === 0
      && JSON.stringify(nc.records[0]) === JSON.stringify({ t: 0, modality: 'audio', values: { pitch: 170, energy: 0.45, speechRate: 4.2, pause: 0.16 } })
      && nc.records[2].t === 0.5 && nc.records[2].values.speechRate === 4.25 && nc.warnings.length === 0
      && JSON.stringify(nc) === JSON.stringify(nc2) && JSON.stringify(JSON.parse(JSON.stringify(nc))) === JSON.stringify(nc);
    // JSONL：自动检测、非法行计数、默认模态
    const jsonl = '{"t":0,"modality":"gaze","gaze_x":0.10,"pupilSize":3.2}\nnot json\n[1,2]\n{"t":0.5,"modality":"gaze","gazeX":0.11,"pupil":3.3}\n';
    const pj = parseMultimodalTable(jsonl, { format: 'auto', name: 'd.jsonl' });
    const pjNoMod = parseMultimodalTable('{"t":0,"gaze_x":0.1}\n{"t":0.5,"gaze_x":0.2}\n', { format: 'jsonl', modality: 'gaze' });
    const nj = normalizeMultimodalRecords(pj.records);
    const okJsonl = pj.available === true && pj.format === 'jsonl' && pj.rawCount === 4 && pj.skippedLines === 2
      && pj.records.length === 2 && pj.warnings.length === 1 && pj.warnings[0].code === 'invalid-lines' && pj.warnings[0].count === 2
      && nj.available === true && nj.records.length === 2 && nj.records[0].values.gazeX === 0.1 && nj.records[0].values.pupil === 3.2
      && nj.records[1].t === 0.5 && nj.records[1].values.gazeX === 0.11
      && pjNoMod.available === true && pjNoMod.records[0].modality === 'gaze' && pjNoMod.records[1].modality === 'gaze';
    // JSON：数组 / {records} / {samples} / 单对象 / 自动检测
    const jarr = parseMultimodalTable('[{"t":0,"modality":"audio","pitch":170}]', { format: 'auto' });
    const jobj = parseMultimodalTable('{"records":[{"t":0,"modality":"audio","pitch":170},{"t":1,"modality":"ecg","bpm":68}]}', { format: 'json' });
    const jsonlAuto = parseMultimodalTable('{"t":0,"modality":"audio","pitch":170}\n{"t":1,"modality":"audio","pitch":171}\n', { format: 'auto' });
    const jone = parseMultimodalTable('{"t":2,"modality":"audio","pitch":170,"timestamp":999}', { format: 'json' });
    const okJson = jarr.available && jarr.format === 'json' && jarr.records.length === 1 && jarr.records[0].pitch === 170
      && jobj.available && jobj.records.length === 2 && jobj.records[1].bpm === 68
      && jsonlAuto.available && jsonlAuto.format === 'jsonl' && jsonlAuto.records.length === 2
      && jone.available && jone.records.length === 1 && jone.records[0].t === 2;
    // JSON 别名（values 袋与顶层键）与 {samples} 输入
    const aliasRaw = { samples: [
      { t: 1, modality: 'audio', values: { pitchHz: 170, rms: 0.5, speech_rate: 4.2, pauseDuration: 0.16 } },
      { t: 2, modality: 'gaze', gaze_x: 0.1, pupilSize: 3.2, headYaw: 3 },
      { t: 3, modality: 'ecg', heartRate: 68, rmssd: 46 },
      { t: 4, modality: 'task', event: 'baseline', level: 1 },
      { t: 5, modality: 'ema', emaValence: 0.2, emaStress: 0.3 },
      { t: 6, modality: 'eda', skinConductance: 2.1, scr: 0.2 },
    ] };
    const aliasSnap = JSON.stringify(aliasRaw);
    const na = normalizeMultimodalRecords(aliasRaw);
    const okAlias = na.available === true && na.records.length === 6 && JSON.stringify(aliasRaw) === aliasSnap
      && JSON.stringify(na.records[0].values) === JSON.stringify({ pitch: 170, energy: 0.5, speechRate: 4.2, pause: 0.16 })
      && na.records[1].values.gazeX === 0.1 && na.records[1].values.pupil === 3.2 && !('headYaw' in na.records[1].values)
      && na.records[2].values.bpm === 68 && na.records[2].values.hrv === 46
      && na.records[3].values.label === 'baseline' && na.records[3].values.level === 1
      && na.records[4].values.valence === 0.2 && na.records[4].values.stress === 0.3
      && na.records[5].values.eda === 2.1 && na.records[5].values.scr === 0.2;
    // 无效记录 / 时间 / 模态 / 字段逐项计数
    const invalid = [
      null, 'str', { t: 0, modality: 'unknown' }, { t: 'notime', modality: 'audio', pitch: 170 },
      { t: 0.1, modality: 'audio', pitch: 'high' }, { t: 0.2, modality: 'audio' },
      { t: 0.3, modality: 'audio', pitch: 170, energy: NaN }, { t: 0.4, modality: 'audio', pitch: 170, extra: 'x' },
    ];
    const ni = normalizeMultimodalRecords(invalid);
    const okInvalid = ni.available === true && ni.records.length === 2 && ni.records[0].t === 0.3 && ni.records[1].t === 0.4
      && ni.records[0].values.pitch === 170 && !('energy' in ni.records[0].values) && ni.counts.audio === 2
      && ni.skipped.invalidRecord === 2 && ni.skipped.missingTime === 1 && ni.skipped.unknownModality === 1
      && ni.skipped.invalidValues === 2 && ni.skipped.invalidFieldValues === 2
      && ni.warnings.map((w) => w.code + ':' + w.count).join(',') === 'invalid-record:2,missing-time:1,unknown-modality:1,invalid-values:2,invalid-field-values:2'
      && !hasBadNum(JSON.stringify(ni));
    // 无有效记录 / 空输入
    const none = normalizeMultimodalRecords([{ t: 0, modality: 'bogus' }]);
    const empty = normalizeMultimodalRecords([]);
    const okNone = none.available === false && none.reason === 'no-valid-records' && none.records.length === 0
      && none.skipped.unknownModality === 1 && none.warnings.length === 1 && none.warnings[0].code === 'unknown-modality'
      && empty.available === false && empty.reason === 'empty-input' && empty.warnings.length === 0;
    // 时间单位 / ISO / 截断 / 不可变
    const iso = normalizeMultimodalRecords([
      { t: '2026-01-01T00:00:01.000Z', modality: 'audio', pitch: 170 },
      { timestamp: '2026-01-01T00:00:02.500Z', modality: 'audio', pitch: 171 },
    ]);
    const ms = normalizeMultimodalRecords([{ t: 1500, modality: 'audio', pitch: 170 }], { timeUnit: 'ms' });
    const truncRaw = Array.from({ length: 10 }, (_, i) => ({ t: i, modality: 'audio', pitch: 170 + i }));
    const truncSnap = JSON.stringify(truncRaw);
    const trunc = normalizeMultimodalRecords({ records: truncRaw }, { maxSamples: 4 });
    const okTime = iso.available === true && iso.timeOrigin === '2026-01-01T00:00:01.000Z'
      && iso.records.map((r) => r.t).join(',') === '0,1.5'
      && ms.available === true && ms.records[0].t === 1.5
      && trunc.available === true && trunc.records.length === 4 && trunc.totalRaw === 10 && trunc.truncated === 6
      && trunc.warnings.length === 1 && trunc.warnings[0].code === 'samples-truncated' && trunc.warnings[0].count === 6
      && JSON.stringify(truncRaw) === truncSnap;
    // 解析退化/报错 reason
    const pf = {
      empty: parseMultimodalTable('', { format: 'auto' }).reason,
      noTime: parseMultimodalTable('a,b\n1,2', { format: 'csv' }).reason,
      noMod: parseMultimodalTable('t,pitch\n0,170', { format: 'csv' }).reason,
      badMod: parseMultimodalTable('t,pitch\n0,170', { format: 'csv', modality: 'bogus' }).reason,
      badJson: parseMultimodalTable('{oops', { format: 'json' }).reason,
      badShape: parseMultimodalTable('{"foo":1}', { format: 'json' }).reason,
      noLines: parseMultimodalTable('nope\n[1]\n', { format: 'jsonl' }).reason,
      badRows: parseMultimodalTable('t,modality,pitch\n0,audio,170\n0.5,audio\nbad,row,extra,cols\n', { format: 'csv' }),
      headerOnly: parseMultimodalTable('t,modality,pitch\n', { format: 'csv' }).reason,
    };
    const okParseBad = pf.empty === 'empty-input' && pf.noTime === 'missing-time-column' && pf.noMod === 'missing-modality'
      && pf.badMod === 'unknown-modality' && pf.badJson === 'invalid-json' && pf.badShape === 'invalid-json-structure'
      && pf.noLines === 'no-valid-lines' && pf.headerOnly === 'empty-input'
      && pf.badRows.available === true && pf.badRows.records.length === 1 && pf.badRows.skippedLines === 2
      && pf.badRows.warnings[0].code === 'malformed-rows' && pf.badRows.warnings[0].count === 2;
    if (!(okDef && okCsv && okJsonl && okJson && okAlias && okInvalid && okNone && okTime && okParseBad)) {
      throw new Error(JSON.stringify({ okDef, okCsv, okJsonl, okJson, okAlias, okInvalid, okNone, okTime, okParseBad, ni: { skipped: ni.skipped, warn: ni.warnings, recs: ni.records }, pf: { ...pf, badRows: pf.badRows && pf.badRows.warnings } }));
    }
    check('MULTIMODAL_DEFAULTS 冻结；CSV(BOM/别名)/JSONL/JSON 自动与显式解析、非法行计数；规范化别名/数值/文本字段、无效记录·时间·模态·字段逐项跳过计数与警告、无有效记录/空输入明确 available:false；ms/ISO 时间、maxSamples 截断、不修改入参、JSON 往返等价；解析失败 reason 齐全', true);
  } catch (err) {
    check('MULTIMODAL_DEFAULTS 冻结；CSV(BOM/别名)/JSONL/JSON 自动与显式解析、非法行计数；规范化别名/数值/文本字段、无效记录·时间·模态·字段逐项跳过计数与警告、无有效记录/空输入明确 available:false；ms/ISO 时间、maxSamples 截断、不修改入参、JSON 往返等价；解析失败 reason 齐全', false, String(err.message || err));
  }

  // 2) estimateClockOffset
  try {
    const ref = [1, 3, 5, 7, 9].map((t, i) => ({ t, modality: 'audio', anchor: `A${i + 1}`, pitch: 170 + i }));
    const tgt = [1.36, 3.35, 5.34, 7.36, 9.35].map((t, i) => ({ t, modality: 'gaze', anchor: `A${i + 1}`, gazeX: 0.1 * i }));
    const snap = JSON.stringify([ref, tgt]);
    const o1 = estimateClockOffset(ref, tgt, { referenceModality: 'audio', targetModality: 'gaze', minAnchors: 3, tolerance: 0.05 });
    const o1b = estimateClockOffset(ref, tgt, { referenceModality: 'audio', targetModality: 'gaze', minAnchors: 3, tolerance: 0.05 });
    const oWrap = estimateClockOffset({ records: ref.slice().reverse() }, { samples: tgt.slice().reverse() }, { referenceModality: 'audio', targetModality: 'gaze', minAnchors: 3, tolerance: 0.05 });
    const ok1 = o1.schema === 'microx-multimodal-clock-offset' && o1.version === 1 && o1.available === true && o1.reason === null
      && o1.method === 'shared-anchor-median' && o1.offset === 0.35 && o1.matches === 5
      && o1.anchors.join(',') === 'A1,A2,A3,A4,A5' && o1.residualMax === 0.01 && o1.withinTolerance === true
      && o1.tolerance === 0.05 && o1.minAnchors === 3 && o1.maxClockOffset === 10
      && o1.evidenceLevel === 'synthetic_or_reference_only' && o1.noAccuracyClaim === true
      && JSON.stringify(o1) === JSON.stringify(o1b) && JSON.stringify(o1) === JSON.stringify(oWrap)
      && JSON.stringify(JSON.parse(JSON.stringify(o1))) === JSON.stringify(o1) && JSON.stringify([ref, tgt]) === snap;
    const tgtOut = tgt.map((r, i) => (i === 4 ? { ...r, t: 10.35 } : r));
    const o2 = estimateClockOffset(ref, tgtOut, { referenceModality: 'audio', targetModality: 'gaze', tolerance: 0.05 });
    const ok2 = o2.available === true && o2.offset === 0.36 && o2.matches === 5 && o2.residualMax === 0.99 && o2.withinTolerance === false;
    const rEmpty = estimateClockOffset([], tgt, { referenceModality: 'audio', targetModality: 'gaze' });
    const tEmpty = estimateClockOffset(ref, [], { referenceModality: 'audio', targetModality: 'gaze' });
    const rBad = estimateClockOffset([1, 2, 3], tgt, { targetModality: 'gaze' });
    const oFew = estimateClockOffset(ref, tgt.slice(0, 1), { referenceModality: 'audio', targetModality: 'gaze' });
    const oNoShared = estimateClockOffset(ref, tgt.map((r, i) => ({ ...r, anchor: `B${i}` })), { referenceModality: 'audio', targetModality: 'gaze' });
    const oFar = estimateClockOffset(ref, tgt.map((r) => ({ ...r, t: Number((r.t + 50).toFixed(6)) })), { referenceModality: 'audio', targetModality: 'gaze' });
    const oNeg = estimateClockOffset(ref, tgt.map((r) => ({ ...r, t: Number((r.t - 50).toFixed(6)) })), { referenceModality: 'audio', targetModality: 'gaze' });
    const okDeg = rEmpty.available === false && rEmpty.reason === 'no-reference-records'
      && tEmpty.available === false && tEmpty.reason === 'no-target-records'
      && rBad.available === false && rBad.reason === 'no-reference-records'
      && oFew.available === false && oFew.reason === 'insufficient-anchors' && oFew.matches === 1 && oFew.anchors.join(',') === 'A1'
      && oNoShared.available === false && oNoShared.reason === 'insufficient-anchors' && oNoShared.matches === 0 && oNoShared.anchors.length === 0
      && oFar.available === false && oFar.reason === 'offset-out-of-range' && near(oFar.offset, 50.35, 1e-6) && oFar.matches === 5 && oFar.anchors.length === 5
      && oNeg.available === false && oNeg.reason === 'offset-out-of-range' && near(oNeg.offset, -49.65, 1e-6) && oNeg.withinTolerance === false;
    const oJunk = estimateClockOffset(ref, tgt, { referenceModality: 'audio', targetModality: 'gaze', minAnchors: -5, tolerance: NaN, maxClockOffset: 'x' });
    const okJunk = oJunk.available === true && oJunk.offset === 0.35 && oJunk.minAnchors === 1 && oJunk.tolerance === 0.12
      && oJunk.maxClockOffset === 10 && oJunk.residualMax === 0.01 && !hasBadNum(JSON.stringify(oJunk))
      && !hasBadNum(JSON.stringify(oFew)) && !hasBadNum(JSON.stringify(oFar));
    if (!(ok1 && ok2 && okDeg && okJunk)) {
      throw new Error(JSON.stringify({ ok1, ok2, okDeg, okJunk, o1, o2, rEmpty: rEmpty.reason, tEmpty: tEmpty.reason, rBad: rBad.reason, oFew: { a: oFew.available, r: oFew.reason, m: oFew.matches, an: oFew.anchors }, oNoShared: { r: oNoShared.reason, m: oNoShared.matches }, oFar: { r: oFar.reason, off: oFar.offset, m: oFar.matches }, oNeg: { r: oNeg.reason, off: oNeg.offset, wt: oNeg.withinTolerance }, oJunk }));
    }
    check('estimateClockOffset：5 共享 anchor 中位数 offset=0.35、residualMax=0.01、withinTolerance=true、锚点排序、{records}/{samples}/倒序等价、确定性、JSON 往返、不修改入参；离群 anchor 仍得 offset=0.36 但 residualMax=0.99/withinTolerance=false；无参考/无目标/全非法/1 锚点不足/零共享锚点/±50s 偏移越界均 available:false+reason 且无 NaN；非法选项回退默认', true);
  } catch (err) {
    check('estimateClockOffset', false, String(err.message || err));
  }

  // 3) alignMultimodalTimeline
  try {
    const recsA = Array.from({ length: 5 }, (_, i) => ({ t: i * 0.5 + 0.35, modality: 'audio', pitch: 170 + i }));
    const recsG = Array.from({ length: 5 }, (_, i) => ({ t: i * 0.5, modality: 'gaze', gazeX: 0.1 * i }));
    const two = [...recsA, ...recsG];
    const ca = alignMultimodalTimeline(two, { gridRate: 2, tolerance: 0.12, offsets: { audio: 0.35 } });
    const ca2 = alignMultimodalTimeline(two, { gridRate: 2, tolerance: 0.12, offsets: { audio: 0.35 } });
    const uc = alignMultimodalTimeline(two, { gridRate: 2, tolerance: 0.12 });
    const okCorr = ca.schema === 'microx-multimodal-timeline' && ca.version === 1 && ca.available === true && ca.reason === null
      && ca.rowCount === 5 && ca.grid.length === 5 && ca.gridRate === 2 && ca.step === 0.5 && ca.tolerance === 0.12
      && ca.start === 0 && ca.end === 2 && ca.duration === 2
      && ca.presentModalities.join(',') === 'audio,gaze' && ca.missingModalities.join(',') === 'head,eda,ecg,task,ema'
      && ca.alignment.matchedCells === 10 && ca.alignment.missingCells === 25 && ca.alignment.totalCells === 35
      && ca.alignment.missingRate === 0.7143 && ca.alignment.maxMatchedDeviation === 0 && ca.alignment.withinTolerance === true
      && ca.modalities.audio.coverage === 1 && ca.modalities.gaze.coverage === 1 && ca.modalities.audio.matchedRows === 5
      && ca.grid[0].audio.pitch === 170 && ca.grid[4].audio.pitch === 174 && ca.grid[4].gaze.gazeX === 0.4
      && ca.grid[0].ecg === null && ca.grid[0].missing.join(',') === 'head,eda,ecg,task,ema'
      && ca.grid[2].head === null && ca.modalities.ecg.present === false && ca.modalities.ecg.samples === 0
      && ca.modalities.ecg.matchedRows === 0 && ca.modalities.ecg.coverage === 0 && ca.modalities.ecg.missingRows === 5
      && ca.warnings.length === 6 && ca.warnings.slice(0, 5).every((w) => w.code === 'missing-modality')
      && ca.warnings[5].code === 'high-missing-rate' && ca.offsets.audio === 0.35 && ca.offsets.gaze === 0
      && JSON.stringify(ca) === JSON.stringify(ca2) && JSON.stringify(JSON.parse(JSON.stringify(ca))) === JSON.stringify(ca) && !hasBadNum(JSON.stringify(ca));
    const okUncorr = uc.available === true && uc.alignment.matchedCells === 5 && uc.alignment.missingRate === 0.8571
      && uc.modalities.audio.coverage === 0 && uc.modalities.audio.matchedRows === 0 && uc.modalities.audio.missingRows === 5
      && uc.modalities.audio.maxDeviation === null && uc.modalities.audio.meanDeviation === null && uc.modalities.gaze.coverage === 1
      && uc.grid[0].audio === null && uc.grid[0].gaze.gazeX === 0
      && uc.warnings.filter((w) => w.code === 'missing-modality').length === 5
      && uc.warnings.some((w) => w.code === 'low-coverage' && w.modality === 'audio' && w.coverage === 0)
      && uc.warnings.some((w) => w.code === 'high-missing-rate');
    // 合成多模态流：偏移校正 + 缺失模态 ecg + 漂移
    const sim = simulateMultimodalStream({ duration: 12, rate: 8, seed: 7, missingRate: 0, offsets: { audio: 0.35, gaze: -0.2, task: 0.1, ema: -0.05 }, missingModalities: ['ecg'], driftStart: 6, driftScale: 1.2 });
    const simAlignOpts = { gridRate: 8, tolerance: 0.12, offsets: { audio: 0.35, gaze: -0.2, task: 0.1, ema: -0.05 } };
    const al = alignMultimodalTimeline(sim.records, simAlignOpts);
    const alNorm = alignMultimodalTimeline(normalizeMultimodalRecords(sim.records), simAlignOpts);
    const al2 = alignMultimodalTimeline(sim.records, simAlignOpts);
    const okSimAlign = al.available === true && al.rowCount === 97 && al.grid.length === 97 && al.step === 0.125 && al.end === 12
      && al.presentModalities.join(',') === 'audio,gaze,head,eda,task,ema' && al.missingModalities.join(',') === 'ecg'
      && al.alignment.matchedCells === 398 && al.alignment.totalCells === 679 && al.alignment.missingRate === 0.4138
      && al.alignment.maxMatchedDeviation === 0.085 && al.alignment.withinTolerance === true
      && al.modalities.audio.coverage === 1 && al.modalities.gaze.coverage === 1 && al.modalities.head.coverage === 1 && al.modalities.eda.coverage === 1
      && al.modalities.task.coverage === 0.0412 && al.modalities.ema.coverage === 0.0619 && al.modalities.ecg.present === false
      && al.grid[0].ecg === null && al.grid[0].task === null && al.grid[0].missing.join(',') === 'ecg,task'
      && al.grid[0].audio.pitch === 174.1505 && al.grid[0].ema.valence === 0.2
      && Object.keys(al.grid[0].head).sort().join(',') === 'pitch,roll,yaw'
      && al.warnings.map((w) => w.code).join(',') === 'missing-modality,low-coverage,low-coverage,high-missing-rate'
      && al.warnings[1].modality === 'task' && al.warnings[2].modality === 'ema'
      && al.source.records === sim.records.length && al.source.totalRaw === sim.records.length
      && JSON.stringify(al) === JSON.stringify(al2) && JSON.stringify(al) === JSON.stringify(alNorm) && !hasBadNum(JSON.stringify(al));
    // 起点/时长/网格截断
    const shifted = alignMultimodalTimeline(two, { gridRate: 2, tolerance: 0.12, offsets: { audio: 0.35 }, gridStart: 0.5, duration: 1 });
    const okWindow = shifted.available === true && shifted.start === 0.5 && shifted.end === 1.5 && shifted.duration === 1
      && shifted.rowCount === 3 && shifted.grid.map((g) => g.t).join(',') === '0.5,1,1.5'
      && shifted.alignment.matchedCells === 6 && shifted.alignment.missingRate === 0.7143;
    const truncGrid = alignMultimodalTimeline(two, { gridRate: 2, tolerance: 0.12, offsets: { audio: 0.35 }, maxGridRows: 3 });
    const okTrunc = truncGrid.available === true && truncGrid.rowCount === 3 && truncGrid.grid.length === 3
      && truncGrid.warnings.some((w) => w.code === 'grid-truncated' && w.count === 2 && w.maxGridRows === 3);
    // 退化与非法选项回退
    const aEmpty = alignMultimodalTimeline(null, {});
    const aNone = alignMultimodalTimeline([{ t: 0, modality: 'bogus' }], {});
    const junk = alignMultimodalTimeline(two, { gridRate: NaN, tolerance: 'x', gridStart: 'bad', duration: -1, offset: 'bad', offsets: { audio: NaN, gaze: 50 } });
    const okDeg = aEmpty.available === false && aEmpty.reason === 'empty-input' && aEmpty.schema === 'microx-multimodal-timeline'
      && aEmpty.grid.length === 0 && aEmpty.missingModalities.length === 7 && aEmpty.alignment.withinTolerance === false
      && aNone.available === false && aNone.reason === 'no-valid-records' && aNone.warnings.some((w) => w.code === 'unknown-modality')
      && junk.available === true && junk.gridRate === 4 && junk.tolerance === 0.12 && junk.start === 0 && near(junk.end, 2.35, 1e-6)
      && junk.rowCount === 10 && junk.grid.length === 10 && Object.values(junk.offsets).every((v) => v === 0)
      && junk.offsets.audio === 0 && junk.offsets.gaze === 0
      && junk.warnings.find((w) => w.code === 'invalid-offset').count === 3 && !hasBadNum(JSON.stringify(junk))
      && !hasBadNum(JSON.stringify(aEmpty)) && !hasBadNum(JSON.stringify(aNone));
    if (!(okCorr && okUncorr && okSimAlign && okWindow && okTrunc && okDeg)) {
      throw new Error(JSON.stringify({ okCorr, okUncorr, okSimAlign, okWindow, okTrunc, okDeg, al: { rowCount: al.rowCount, matched: al.alignment.matchedCells, mr: al.alignment.missingRate, maxDev: al.alignment.maxMatchedDeviation, taskCov: al.modalities.task.coverage, emaCov: al.modalities.ema.coverage, warns: al.warnings.map((w) => w.code + ':' + (w.modality || '')), g0: { ecg: al.grid[0].ecg, task: al.grid[0].task, miss: al.grid[0].missing, pitch: al.grid[0].audio.pitch, ema: al.grid[0].ema } }, uc: { matched: uc.alignment.matchedCells, mr: uc.alignment.missingRate, cov: uc.modalities.audio.coverage, warns: uc.warnings.map((w) => w.code + ':' + (w.modality || '')) }, shifted: { start: shifted.start, end: shifted.end, ts: shifted.grid.map((g) => g.t), matched: shifted.alignment.matchedCells }, junk: { gr: junk.gridRate, tol: junk.tolerance, end: junk.end, rc: junk.rowCount, offs: junk.offsets, w: junk.warnings }, aEmpty: { av: aEmpty.available, r: aEmpty.reason, grid: aEmpty.grid.length, mm: aEmpty.missingModalities.length }, aNone: { av: aNone.available, r: aNone.reason, w: aNone.warnings } }));
    }
    check('alignMultimodalTimeline：时钟偏移校正后 audio/gaze 全覆盖（matched=10/35、missingRate=0.7143、缺失模态显式 null+missing、maxDeviation=0、withinTolerance）；未校正 audio 覆盖 0 并 low-coverage 告警；合成流 97 行/398 格匹配/缺失 ecg 告警/任务与 EMA 稀疏 low-coverage/0.085 偏差；gridStart+duration 窗口与 maxGridRows 截断告警；非法选项回退、空/全非法 available:false、无 NaN', true);
  } catch (err) {
    check('alignMultimodalTimeline', false, String(err.message || err));
  }
  // 4) mergeMultimodalWithFrames
  try {
    const recs = [
      { t: 0, modality: 'audio', pitch: 170, energy: 0.5 },
      { t: 0.5, modality: 'audio', pitch: 171, energy: 0.5 },
      { t: 1, modality: 'audio', pitch: 172, energy: 0.5 },
      { t: 0, modality: 'gaze', gazeX: 0.1, gazeY: 0.2, pupil: 3 },
      { t: 0.5, modality: 'gaze', gazeX: 0.15, gazeY: 0.2, pupil: 3.1 },
      { t: 1, modality: 'gaze', gazeX: 0.2, gazeY: 0.2, pupil: 3.2 },
    ];
    const tl = alignMultimodalTimeline(recs, { gridRate: 2, tolerance: 0.12 });
    const framesIn = [
      { t: 0.5, frame: 2 }, { t: 0, frame: 1, au: { AU4: 0.1 } }, null, { t: 1.0, frame: 3 },
      { t: 1.75, frame: 4 }, { frame: 5 }, { t: Number.NaN, frame: 6 }, { t: '0.25', frame: 7 },
    ];
    const framesSnap = JSON.stringify(framesIn);
    const mg = mergeMultimodalWithFrames(tl, framesIn);
    const mg2 = mergeMultimodalWithFrames(tl, framesIn);
    const out = mg.frames || [];
    const cov = mg.summary && mg.summary.coverageByModality;
    const canonicalMissing = 'head,eda,ecg,task,ema';
    const okDefault = mg.schema === 'microx-multimodal-merged' && mg.version === 1 && mg.available === true && mg.reason === null
      && mg.gridRate === 2 && mg.tolerance === 0.12 && mg.skippedFrames === 4
      && out.length === 4 && mg.summary.frames === 4 && mg.summary.withMultimodal === 3 && mg.summary.withoutMultimodal === 1
      && out.map((f) => f.t).join(',') === '0,0.5,1,1.75' && out.map((f) => f.frameIndex).join(',') === '1,0,3,4'
      && out.map((f) => f.gridT).join(',') === '0,0.5,1,'
      && out[0].frame === 1 && JSON.stringify(out[0].au) === '{"AU4":0.1}'
      && JSON.stringify(out[0].multimodal.audio) === '{"pitch":170,"energy":0.5}'
      && JSON.stringify(out[0].multimodal.gaze) === '{"gazeX":0.1,"gazeY":0.2,"pupil":3}'
      && out[0].multimodal.head === null && out[0].multimodal.task === null && out[0].multimodal.ema === null
      && out[0].missing.join(',') === canonicalMissing && out[2].multimodal.audio.pitch === 172 && out[2].multimodal.gaze.gazeX === 0.2
      && out[2].missing.join(',') === canonicalMissing
      && out[3].gridT === null && out[3].multimodal === null && out[3].missing.join(',') === CANON.join(',')
      && cov.audio === 0.75 && cov.gaze === 0.75 && Object.keys(cov).join(',') === 'audio,gaze'
      && mg.summary.missingModalities.join(',') === canonicalMissing
      && mg.summary.source.rowCount === 3 && mg.summary.source.duration === 1 && mg.summary.source.tolerance === 0.12
      && mg.warnings.length === 2 && mg.warnings[0].code === 'invalid-frames' && mg.warnings[0].count === 4
      && mg.warnings[1].code === 'frames-without-multimodal' && mg.warnings[1].count === 1
      && mg.evidenceLevel === 'synthetic_or_reference_only' && mg.noAccuracyClaim === true
      && JSON.stringify(mg) === JSON.stringify(mg2) && JSON.stringify(JSON.parse(JSON.stringify(mg))) === JSON.stringify(mg)
      && JSON.stringify(framesIn) === framesSnap && !hasBadNum(JSON.stringify(mg));
    const mgWide = mergeMultimodalWithFrames(tl, framesIn, { frameTolerance: 0.8 });
    const okWide = mgWide.available === true && mgWide.tolerance === 0.8 && mgWide.skippedFrames === 4
      && mgWide.summary.withMultimodal === 4 && mgWide.summary.withoutMultimodal === 0
      && mgWide.summary.coverageByModality.audio === 1 && mgWide.summary.coverageByModality.gaze === 1
      && mgWide.frames[3].gridT === 1 && mgWide.frames[3].multimodal !== null
      && mgWide.frames[3].missing.join(',') === canonicalMissing
      && mgWide.warnings.length === 1 && mgWide.warnings[0].code === 'invalid-frames';
    const wrap = mergeMultimodalWithFrames(tl, { frames: [{ t: 0.5, frame: 9 }] });
    const okWrap = wrap.available === true && wrap.tolerance === 0.12 && wrap.summary.frames === 1 && wrap.summary.withMultimodal === 1
      && wrap.frames[0].frame === 9 && wrap.frames[0].gridT === 0.5 && wrap.warnings.length === 0;
    const negTol = mergeMultimodalWithFrames(tl, [{ t: 0.75, frame: 1 }], { frameTolerance: -5 });
    const bigTol = mergeMultimodalWithFrames(tl, [{ t: 0.75, frame: 1 }], { frameTolerance: 99999 });
    const nanTol = mergeMultimodalWithFrames(tl, [{ t: 0.5, frame: 1 }], { frameTolerance: 'x' });
    const okTol = negTol.available === true && negTol.tolerance === 0 && negTol.summary.withMultimodal === 0
      && negTol.summary.withoutMultimodal === 1 && negTol.summary.coverageByModality.audio === 0
      && negTol.frames[0].gridT === null
      && bigTol.available === true && bigTol.tolerance === 3600 && bigTol.summary.withMultimodal === 1 && bigTol.frames[0].gridT === 0.5
      && nanTol.available === true && nanTol.tolerance === 0.12 && nanTol.summary.withMultimodal === 1 && nanTol.frames[0].gridT === 0.5
      && mergeMultimodalWithFrames(tl, [{ t: 0, time: 99 }]).frames[0].gridT === 0;
    const noTl = mergeMultimodalWithFrames(null, framesIn);
    const badTl = mergeMultimodalWithFrames(alignMultimodalTimeline(null, {}), framesIn);
    const emptyFrames = mergeMultimodalWithFrames(tl, []);
    const badFrames = mergeMultimodalWithFrames(tl, [null, {}, { t: 'x' }]);
    const okDeg = noTl.available === false && noTl.reason === 'no-multimodal-timeline' && noTl.schema === 'microx-multimodal-merged'
      && badTl.available === false && badTl.reason === 'no-multimodal-timeline'
      && emptyFrames.available === false && emptyFrames.reason === 'no-valid-frames' && emptyFrames.skippedFrames === 0
      && badFrames.available === false && badFrames.reason === 'no-valid-frames' && badFrames.skippedFrames === 3
      && !hasBadNum(JSON.stringify(badFrames)) && !hasBadNum(JSON.stringify(badTl));
    if (!(okDefault && okWide && okWrap && okTol && okDeg)) {
      throw new Error(JSON.stringify({ okDefault, okWide, okWrap, okTol, okDeg, mg: { tol: mg.tolerance, skipped: mg.skippedFrames, sum: mg.summary, warn: mg.warnings, frames: out.map((f) => ({ t: f.t, fi: f.frameIndex, gridT: f.gridT, frame: f.frame, miss: f.missing, mm: f.multimodal && Object.keys(f.multimodal) })), f0: out[0] }, mgWide: { tol: mgWide.tolerance, sum: mgWide.summary, w: mgWide.warnings, f3: mgWide.frames[3] }, wrap: { sum: wrap.summary, w: wrap.warnings, fr: wrap.frames }, negTol: { tol: negTol.tolerance, sum: negTol.summary, f: negTol.frames[0] }, bigTol: { tol: bigTol.tolerance, sum: bigTol.summary, f: bigTol.frames[0] }, nanTol: { tol: nanTol.tolerance, sum: nanTol.summary } }));
    }
    check('mergeMultimodalWithFrames：既有帧按最近网格关联（4 有效帧 3 匹配/1 未匹配，输出按 t 排序并保留 frameIndex 与原始字段）；matched 帧 multimodal 含 audio/gaze 值、缺失模态 null+missing、未匹配帧 multimodal=null+全 7 模态缺失；summary=frames/withMultimodal/coverageByModality(.75/.75)/source；非法帧跳过=4 与 frames-without-multimodal 警告；frameTolerance=0.8 全匹配；{frames} 包装、t 优先于 time；容差夹取 0/3600、非法回退 .12；无时间轴/全非法帧 available:false+reason、确定性、不修改入参、无 NaN', true);
  } catch (err) {
    check('mergeMultimodalWithFrames：既有帧关联、缺失显式、容差夹取、退化保护', false, String(err.message || err));
  }

  // 5) simulateMultimodalStream
  try {
    const simDef = simulateMultimodalStream();
    const expectedCounts = { audio: 448, gaze: 443, head: 429, eda: 452, ecg: 442, task: 3, ema: 4 };
    const sortedOK = simDef.records.every((r, i) => i === 0 || r.t >= simDef.records[i - 1].t);
    const fieldsOK = simDef.records.every((r) => Object.keys(r.values).sort().join(',') === KEY_SETS[r.modality]
      && Number.isFinite(r.t) && Object.entries(r.values).every(([k, v]) => (k === 'label' ? typeof v === 'string' && v.length > 0 : Number.isFinite(v))));
    const okDef = simDef.schema === 'microx-multimodal-synthetic-stream' && simDef.version === 1 && simDef.available === true && simDef.reason === null
      && simDef.evidenceLevel === 'synthetic_only' && simDef.noAccuracyClaim === true && simDef.seed === 42
      && simDef.duration === 60 && simDef.rate === 8 && simDef.missingRate === 0.08 && simDef.missingModalities.length === 0
      && Object.values(simDef.offsets).every((v) => v === 0) && simDef.recordCount === simDef.records.length
      && Object.keys(expectedCounts).every((m) => simDef.counts[m] === expectedCounts[m]) && simDef.records.length === 2221
      && simDef.truth.length === 481 && simDef.taskTimes.join(',') === '9,30,45' && simDef.emaTimes.join(',') === '0,19.8,39.6,60'
      && near(simDef.truthSummary.latentBefore, 0.127308) && near(simDef.truthSummary.latentAfter, 0.622183)
      && near(simDef.truthSummary.latentDelta, 0.494876) && simDef.warnings.length === 0
      && sortedOK && fieldsOK && simDef.caveat.includes('不代表真实') && simDef.caveat.includes('合成构造')
      && !hasBadNum(JSON.stringify(simDef)) && JSON.stringify(JSON.parse(JSON.stringify(simDef))) === JSON.stringify(simDef);
    const taskRecords = simDef.records.filter((r) => r.modality === 'task');
    const emaRecords = simDef.records.filter((r) => r.modality === 'ema');
    const okLabels = taskRecords.map((r) => r.values.label).join(',') === 'baseline,stress-task,recovery'
      && emaRecords.every((r) => Number.isFinite(r.values.valence) && r.values.arousal >= 0 && r.values.valence >= -1 && r.values.valence <= 1);
    // 确定性与不同种子
    const d1 = simulateMultimodalStream({ duration: 10, rate: 4, seed: 123 });
    const d2 = simulateMultimodalStream({ duration: 10, rate: 4, seed: 123 });
    const d3 = simulateMultimodalStream({ duration: 10, rate: 4, seed: 124 });
    const okDet = JSON.stringify(d1) === JSON.stringify(d2) && JSON.stringify(d1) !== JSON.stringify(d3)
      && d1.recordCount === 197 && near(d1.truthSummary.latentDelta, 0.369122);
    // 缺失模态
    const miss = simulateMultimodalStream({ duration: 10, rate: 4, seed: 123, missingRate: 0, missingModalities: ['eda', 'ema'] });
    const missCounts = { audio: 41, gaze: 41, head: 41, eda: 0, ecg: 41, task: 3, ema: 0 };
    const okMiss = miss.available === true && miss.missingModalities.join(',') === 'eda,ema' && miss.recordCount === 167
      && Object.keys(missCounts).every((m) => miss.counts[m] === missCounts[m])
      && [...new Set(miss.records.map((r) => r.modality))].join(',') === 'audio,gaze,head,ecg,task'
      && miss.truth.length === 41 && miss.warnings.length === 0;
    // 有效时钟偏移与非法偏移警告
    const offOk = simulateMultimodalStream({ duration: 2, rate: 1, seed: 5, missingRate: 0, offsets: { audio: 0.5, gaze: -0.25 } });
    const offAudio = offOk.records.filter((r) => r.modality === 'audio').map((r) => r.t);
    const offGaze = offOk.records.filter((r) => r.modality === 'gaze').map((r) => r.t);
    const offBad = simulateMultimodalStream({ duration: 2, rate: 1, seed: 5, missingRate: 0, offset: 99, offsets: { audio: 50, bogus: 1, gaze: 0.2 } });
    const okOff = offOk.available === true && offOk.recordCount === 22 && offOk.counts.audio === 3 && offOk.counts.gaze === 3
      && offOk.offsets.audio === 0.5 && offOk.offsets.gaze === -0.25 && offOk.offsets.ema === 0
      && offAudio.join(',') === '0.5,1.5,2.5' && offGaze.join(',') === '-0.25,0.75,1.75'
      && offOk.warnings.length === 0
      && offBad.available === true && offBad.offsets.gaze === 0.2 && offBad.offsets.audio === 0 && offBad.offsets.head === 0
      && offBad.warnings.length === 3 && offBad.warnings.every((w) => w.code === 'invalid-offset')
      && offBad.warnings.filter((w) => w.modality === 'audio').length === 1 && offBad.warnings.filter((w) => w.modality === 'bogus').length === 1
      && !hasBadNum(JSON.stringify(offBad));
    // 自定义任务/EMA 时间点（去重、越界过滤）与数值夹取
    const times = simulateMultimodalStream({ duration: 10, rate: 2, seed: 3, missingRate: 0, taskTimes: [1, 1, 5, 20, -1, 'x'], emaTimes: [0, 9.99, 11] });
    const timesTasks = times.records.filter((r) => r.modality === 'task');
    const okTimes = times.available === true && times.taskTimes.join(',') === '1,5' && times.emaTimes.join(',') === '0,9.99'
      && times.counts.task === 2 && times.counts.ema === 2 && timesTasks.length === 2
      && timesTasks.map((r) => r.values.label).join(',') === 'baseline,stress-task'
      && timesTasks.every((r) => Number.isFinite(r.values.level))
      && times.recordCount === times.records.length && !hasBadNum(JSON.stringify(times));
    const clampSim = simulateMultimodalStream({ duration: 1, rate: 0.01, seed: 1, missingRate: -5 });
    const okClamp = clampSim.duration === 2 && clampSim.rate === 1 && clampSim.missingRate === 0 && clampSim.truth.length === 3
      && clampSim.recordCount === 22 && clampSim.counts.audio === 3 && clampSim.counts.task === 3 && clampSim.counts.ema === 4
      && clampSim.warnings.length === 0;
    // 漂移注入
    const noDrift = simulateMultimodalStream({ duration: 16, rate: 4, seed: 5, missingRate: 0, driftStart: 8, driftScale: 0 });
    const posDrift = simulateMultimodalStream({ duration: 16, rate: 4, seed: 5, missingRate: 0, driftStart: 4, driftScale: 2 });
    const negDrift = simulateMultimodalStream({ duration: 16, rate: 4, seed: 5, missingRate: 0, driftStart: 4, driftScale: -2 });
    const okDrift = Math.abs(noDrift.truthSummary.latentDelta) <= 1e-9
      && near(posDrift.truthSummary.latentDelta, 1.147993) && near(negDrift.truthSummary.latentDelta, -2.15813)
      && posDrift.truthSummary.latentBefore === negDrift.truthSummary.latentBefore
      && posDrift.truthSummary.latentDelta > 1 && negDrift.truthSummary.latentDelta < -1;
    if (!(okDef && okLabels && okDet && okMiss && okOff && okTimes && okClamp && okDrift)) {
      throw new Error(JSON.stringify({ okDef, okLabels, okDet, okMiss, okOff, okTimes, okClamp, okDrift, def: { rc: simDef.recordCount, counts: simDef.counts, tt: simDef.truthSummary, task: simDef.taskTimes, ema: simDef.emaTimes, sortedOK, fieldsOK }, d1: { rc: d1.recordCount, tt: d1.truthSummary }, miss: { rc: miss.recordCount, counts: miss.counts, mods: [...new Set(miss.records.map((r) => r.modality))] }, offOk: { rc: offOk.recordCount, counts: offOk.counts, offs: offOk.offsets, offAudio, offGaze }, offBad: { offs: offBad.offsets, w: offBad.warnings }, times: { tt: times.taskTimes, et: times.emaTimes, counts: times.counts, tasks: timesTasks }, clampSim: { dur: clampSim.duration, rate: clampSim.rate, mr: clampSim.missingRate, n: clampSim.recordCount, counts: clampSim.counts }, drift: { no: noDrift.truthSummary, pos: posDrift.truthSummary, neg: negDrift.truthSummary } }));
    }
    check('simulateMultimodalStream 默认（seed42/60s/8Hz）：records=2221、truth=481、各模态计数确定、任务/EMA 时间点 [9,30,45]/[0,19.8,39.6,60]、字段集合正确且有限、按时间排序、latentDelta≈0.494876、无警告、JSON 往返；同种子确定/异种子不同；missingModalities 去掉 eda/ema（167 条、0 计数）；时钟偏移写入 records.t 且非法偏移 3 条警告；taskTimes/emaTimes 过滤去重；duration/rate/missingRate 夹取；driftScale 0→Δ≈0、+2→1.147993、-2→-2.15813', true);
  } catch (err) {
    check('simulateMultimodalStream：确定性、缺失模态、时钟偏移、漂移注入与夹取', false, String(err.message || err));
  }
  // 6) CLI 正向
  try {
    const headers = ['t', 'modality', 'anchor', 'pitch', 'energy', 'speechRate', 'pause', 'gazeX', 'gazeY', 'pupil', 'bpm', 'hrv'];
    const csvRows = [
      [0, 'audio', 'A1', 170, 0.45, 4.2, 0.16, '', '', '', '', ''],
      [0, 'gaze', '', '', '', '', '', 0.1, 0.2, 3.2, '', ''],
      [0.5, 'audio', 'A2', 171, 0.46, 4.3, 0.15, '', '', '', '', ''],
      [0.5, 'gaze', '', '', '', '', '', 0.15, 0.2, 3.3, '', ''],
      [1, 'audio', 'A3', 172, 0.47, 4.4, 0.14, '', '', '', '', ''],
      [1, 'gaze', '', '', '', '', '', 0.2, 0.2, 3.4, '', ''],
      [1, 'ecg', '', '', '', '', '', '', '', '', 68, 46],
    ];
    const sessionFile = writeFile('session.csv', '\uFEFF' + toCsv(headers, csvRows) + '\n');
    const outSession = path.join(tmp, 'out-session.json');
    const rS = run([sessionFile, '--grid-rate', '2', '--tolerance', '0.12', '--out', outSession]);
    const dS = rS.status === 0 ? JSON.parse(rS.stdout) : null;
    const outSame = rS.status === 0 && fs.existsSync(outSession)
      && JSON.stringify(JSON.parse(fs.readFileSync(outSession, 'utf8'))) === JSON.stringify(dS);
    const okSession = rS.status === 0 && dS && dS.schema === 'microx-multimodal-import' && dS.version === 1
      && dS.tool === 'scripts/import_multimodal.mjs' && dS.appVersion === '1.0.0'
      && dS.evidenceLevel === 'synthetic_or_reference_only' && dS.noAccuracyClaim === true
      && dS.available === true && dS.reason === null && Array.isArray(dS.unavailableStages) && dS.unavailableStages.length === 0
      && !('clockOffset' in dS) && !('merged' in dS)
      && dS.source.file === 'session.csv' && dS.source.format === 'csv' && dS.source.rawCount === 7 && dS.source.skippedLines === 0
      && dS.source.delimiter === ',' && dS.source.headers.length === 12 && dS.source.parseWarnings.length === 0
      && dS.options.format === 'auto' && dS.options.modality === null && dS.options.gridRate === 2 && dS.options.tolerance === 0.12
      && dS.options.gridStart === 0 && dS.options.duration === null && dS.options.offset === null
      && JSON.stringify(dS.options.offsets) === '{}' && dS.options.appliedClockOffset === null
      && dS.options.clockRef === null && dS.options.clockRefModality === null && dS.options.clockTargetModality === null
      && dS.options.minAnchors === 2 && dS.options.frames === null && dS.options.frameTolerance === 0.12
      && dS.options.maxSamples === 50000 && dS.options.applyClockOffset === false
      && dS.records.schema === 'microx-multimodal-records' && dS.records.available === true && dS.records.reason === null
      && dS.records.totalRaw === 7 && dS.records.records.length === 7 && dS.records.truncated === 0 && dS.records.timeOrigin === null
      && dS.records.counts.audio === 3 && dS.records.counts.gaze === 3 && dS.records.counts.ecg === 1 && !('head' in dS.records.counts)
      && JSON.stringify(dS.records.skipped) === JSON.stringify({ invalidRecord: 0, missingTime: 0, unknownModality: 0, invalidValues: 0, invalidFieldValues: 0 })
      && dS.records.warnings.length === 0
      && dS.timeline.schema === 'microx-multimodal-timeline' && dS.timeline.available === true && dS.timeline.rowCount === 3
      && dS.timeline.gridRate === 2 && dS.timeline.tolerance === 0.12
      && dS.timeline.presentModalities.join(',') === 'audio,gaze,ecg' && dS.timeline.missingModalities.join(',') === 'head,eda,task,ema'
      && dS.timeline.alignment.matchedCells === 7 && dS.timeline.alignment.missingCells === 14 && dS.timeline.alignment.totalCells === 21
      && dS.timeline.alignment.missingRate === 0.6667 && dS.timeline.alignment.maxMatchedDeviation === 0 && dS.timeline.alignment.withinTolerance === true
      && JSON.stringify(dS.timeline.grid[0].audio) === '{"pitch":170,"energy":0.45,"speechRate":4.2,"pause":0.16}'
      && JSON.stringify(dS.timeline.grid[0].gaze) === '{"gazeX":0.1,"gazeY":0.2,"pupil":3.2}'
      && dS.timeline.grid[0].ecg === null && dS.timeline.grid[0].missing.join(',') === 'head,eda,ecg,task,ema'
      && dS.timeline.grid[1].audio.pitch === 171 && dS.timeline.grid[2].audio.pitch === 172
      && JSON.stringify(dS.timeline.grid[2].ecg) === '{"bpm":68,"hrv":46}' && dS.timeline.grid[2].missing.join(',') === 'head,eda,task,ema'
      && dS.timeline.warnings.map((w) => w.code).join(',') === 'missing-modality,missing-modality,missing-modality,missing-modality,low-coverage,high-missing-rate'
      && dS.timeline.warnings[4].modality === 'ecg' && dS.timeline.warnings[4].coverage === 0.3333
      && dS.warnings.length === 6 && dS.warnings.every((w) => w.stage === 'timeline')
      && outSame && !hasBadNum(rS.stdout) && /多模态导入对齐完成/.test(rS.stderr) && /记录 7\/7/.test(rS.stderr)
      && /未匹配率 0.6667/.test(rS.stderr) && /不代表真实准确率/.test(rS.stderr);

    const gazeJsonl = [
      JSON.stringify({ t: 0.2, gaze_x: 0.1, pupilSize: 3.2 }),
      JSON.stringify({ t: 0.7, gazeX: 0.15, pupil: 3.3 }),
      JSON.stringify({ t: 1.2, gazeX: 0.2, pupil: 3.4 }),
    ].join('\n') + '\n';
    const gazeFile = writeFile('gaze.jsonl', gazeJsonl);
    const rG = run([gazeFile, '--format', 'jsonl', '--modality', 'gaze', '--grid-rate', '2', '--tolerance', '0.3', '--duration', '1', '--offset', '0.2', '--max-samples', '10']);
    const dG = rG.status === 0 ? JSON.parse(rG.stdout) : null;
    const okG = rG.status === 0 && dG && dG.available === true && dG.source.format === 'jsonl' && dG.source.rawCount === 3
      && dG.source.skippedLines === 0 && dG.source.file === 'gaze.jsonl'
      && dG.options.format === 'jsonl' && dG.options.modality === 'gaze' && dG.options.gridRate === 2 && dG.options.tolerance === 0.3
      && dG.options.duration === 1 && dG.options.offset === 0.2 && dG.options.gridStart === 0 && dG.options.maxSamples === 10
      && JSON.stringify(dG.options.offsets) === '{}' && dG.records.records.length === 3 && dG.records.counts.gaze === 3
      && dG.timeline.rowCount === 3 && dG.timeline.duration === 1 && dG.timeline.grid.map((g) => g.t).join(',') === '0,0.5,1'
      && dG.timeline.presentModalities.join(',') === 'gaze' && dG.timeline.missingModalities.join(',') === 'audio,head,eda,ecg,task,ema'
      && dG.timeline.alignment.matchedCells === 3 && dG.timeline.alignment.totalCells === 21 && dG.timeline.alignment.missingRate === 0.8571
      && dG.timeline.alignment.maxMatchedDeviation === 0 && dG.timeline.modalities.gaze.meanDeviation === 0
      && JSON.stringify(dG.timeline.grid[0].gaze) === '{"gazeX":0.1,"pupil":3.2}'
      && JSON.stringify(dG.timeline.grid[1].gaze) === '{"gazeX":0.15,"pupil":3.3}'
      && JSON.stringify(dG.timeline.grid[2].gaze) === '{"gazeX":0.2,"pupil":3.4}'
      && dG.timeline.grid[0].missing.join(',') === 'audio,head,eda,ecg,task,ema'
      && dG.timeline.warnings.filter((w) => w.code === 'missing-modality').length === 6
      && dG.timeline.warnings.some((w) => w.code === 'high-missing-rate') && !hasBadNum(rG.stdout)
      && dG.unavailableStages.length === 0;

    const rOff = run([gazeFile, '--format', 'jsonl', '--modality', 'gaze', '--grid-rate', '2', '--tolerance', '0.3', '--duration', '1', '--offsets', 'gaze=0.2']);
    const dOff = rOff.status === 0 ? JSON.parse(rOff.stdout) : null;
    const okOff = rOff.status === 0 && dOff && dOff.available === true && JSON.stringify(dOff.options.offsets) === '{"gaze":0.2}'
      && dOff.options.offset === null && dOff.timeline.alignment.matchedCells === 3 && dOff.timeline.modalities.gaze.coverage === 1
      && dOff.records.records.length === 3 && !hasBadNum(rOff.stdout);
    const rMax = run([gazeFile, '--format', 'jsonl', '--modality', 'gaze', '--grid-rate', '2', '--tolerance', '0.3', '--duration', '1', '--offset', '0.2', '--max-samples', '2']);
    const dMax = rMax.status === 0 ? JSON.parse(rMax.stdout) : null;
    const okMax = rMax.status === 0 && dMax && dMax.available === true && dMax.options.maxSamples === 2
      && dMax.records.records.length === 2 && dMax.records.totalRaw === 3 && dMax.records.truncated === 1 && dMax.records.counts.gaze === 2
      && dMax.records.warnings.length === 1 && dMax.records.warnings[0].code === 'samples-truncated' && dMax.records.warnings[0].count === 1
      && dMax.warnings.some((w) => w.stage === 'records' && w.code === 'samples-truncated')
      && dMax.timeline.rowCount === 3 && dMax.timeline.alignment.matchedCells === 2 && dMax.timeline.modalities.gaze.coverage === 0.6667
      && dMax.timeline.grid[2].gaze === null && dMax.timeline.grid[2].missing.includes('gaze') && !hasBadNum(rMax.stdout);

    const framesCli = writeJson('frames-cli.json', { frames: [{ t: 0, frame: 1 }, { t: 0.5, frame: 2 }, { t: 3, frame: 3 }, null] });
    const rF = run([gazeFile, '--format', 'jsonl', '--modality', 'gaze', '--grid-rate', '2', '--tolerance', '0.3', '--duration', '1', '--offset', '0.2', '--frames', framesCli, '--frame-tolerance', '0.1']);
    const dF = rF.status === 0 ? JSON.parse(rF.stdout) : null;
    const okF = rF.status === 0 && dF && dF.available === true && dF.options.frames === 'frames-cli.json' && dF.options.frameTolerance === 0.1
      && dF.merged && dF.merged.available === true && dF.merged.tolerance === 0.1 && dF.merged.skippedFrames === 1
      && dF.merged.summary.frames === 3 && dF.merged.summary.withMultimodal === 2 && dF.merged.summary.withoutMultimodal === 1
      && dF.merged.summary.coverageByModality.gaze === 0.6667
      && dF.merged.summary.source.rowCount === 3 && dF.merged.summary.source.duration === 1 && dF.merged.summary.source.tolerance === 0.3
      && dF.merged.frames.length === 3 && dF.merged.frames.map((f) => f.frameIndex).join(',') === '0,1,2'
      && dF.merged.frames[0].gridT === 0 && dF.merged.frames[1].gridT === 0.5
      && dF.merged.frames[2].gridT === null && dF.merged.frames[2].multimodal === null && dF.merged.frames[2].missing.length === 7
      && JSON.stringify(dF.merged.frames[0].multimodal.gaze) === '{"gazeX":0.1,"pupil":3.2}'
      && dF.merged.frames[0].missing.join(',') === 'audio,head,eda,ecg,task,ema'
      && dF.merged.warnings.map((w) => w.code).join(',') === 'invalid-frames,frames-without-multimodal'
      && dF.merged.warnings[0].count === 1 && dF.merged.warnings[1].count === 1
      && dF.warnings.some((w) => w.stage === 'frames' && w.code === 'invalid-frames')
      && dF.unavailableStages.length === 0 && !hasBadNum(rF.stdout);

    const times = [0, 0.5, 1, 1.5, 2];
    const clkMixed = [];
    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      clkMixed.push({ t, modality: 'audio', anchor: `A${i + 1}`, pitch: 170 + i, energy: 0.45 });
      clkMixed.push({ t: Number((t + 0.35).toFixed(6)), modality: 'gaze', anchor: `A${i + 1}`, gazeX: 0.1 * i, gazeY: 0.2, pupil: 3 + i * 0.1 });
    }
    const clkInputFile = writeJson('clk-input.json', clkMixed);
    const clkRefFile = writeJson('clk-ref.json', { records: clkMixed.filter((r) => r.modality === 'audio') });
    const clkBase = ['--grid-rate', '2', '--tolerance', '0.12', '--clock-ref', clkRefFile];
    const rClk = run([clkInputFile, ...clkBase, '--clock-ref-modality', 'audio', '--clock-target-modality', 'gaze', '--apply-clock-offset']);
    const dClk = rClk.status === 0 ? JSON.parse(rClk.stdout) : null;
    const okClk = rClk.status === 0 && dClk && dClk.available === true && dClk.unavailableStages.length === 0
      && dClk.clockOffset && dClk.clockOffset.schema === 'microx-multimodal-clock-offset' && dClk.clockOffset.available === true
      && dClk.clockOffset.method === 'shared-anchor-median' && dClk.clockOffset.offset === 0.35 && dClk.clockOffset.matches === 5
      && dClk.clockOffset.anchors.join(',') === 'A1,A2,A3,A4,A5' && dClk.clockOffset.residualMax === 0
      && dClk.clockOffset.withinTolerance === true && dClk.clockOffset.tolerance === 0.12 && dClk.clockOffset.minAnchors === 2
      && dClk.options.clockRef === 'clk-ref.json' && dClk.options.clockRefModality === 'audio' && dClk.options.clockTargetModality === 'gaze'
      && dClk.options.applyClockOffset === true && JSON.stringify(dClk.options.offsets) === '{"gaze":0.35}'
      && JSON.stringify(dClk.options.appliedClockOffset) === '{"modality":"gaze","offset":0.35}'
      && dClk.timeline.rowCount === 5 && dClk.timeline.end === 2 && dClk.timeline.presentModalities.join(',') === 'audio,gaze'
      && dClk.timeline.missingModalities.join(',') === 'head,eda,ecg,task,ema'
      && dClk.timeline.alignment.matchedCells === 10 && dClk.timeline.alignment.totalCells === 35 && dClk.timeline.alignment.missingRate === 0.7143
      && dClk.timeline.modalities.audio.coverage === 1 && dClk.timeline.modalities.gaze.coverage === 1
      && dClk.timeline.grid.map((g) => g.t).join(',') === '0,0.5,1,1.5,2'
      && JSON.stringify(dClk.timeline.grid[0].audio) === '{"pitch":170,"energy":0.45}'
      && JSON.stringify(dClk.timeline.grid[0].gaze) === '{"gazeX":0,"gazeY":0.2,"pupil":3}'
      && dClk.timeline.grid[4].audio.pitch === 174 && dClk.timeline.grid[4].gaze.gazeX === 0.4
      && dClk.timeline.warnings.filter((w) => w.code === 'missing-modality').length === 5
      && !dClk.timeline.warnings.some((w) => w.code === 'low-coverage') && !hasBadNum(rClk.stdout)
      && /时钟偏移估计=0.35s/.test(rClk.stderr) && /已应用至 gaze/.test(rClk.stderr) && /匹配锚点 5/.test(rClk.stderr);

    const rNoApply = run([clkInputFile, ...clkBase, '--clock-ref-modality', 'audio', '--clock-target-modality', 'gaze']);
    const dNoApply = rNoApply.status === 0 ? JSON.parse(rNoApply.stdout) : null;
    const okNoApply = rNoApply.status === 0 && dNoApply && dNoApply.available === true && dNoApply.clockOffset.available === true
      && dNoApply.clockOffset.offset === 0.35 && JSON.stringify(dNoApply.options.offsets) === '{}' && dNoApply.options.appliedClockOffset === null
      && dNoApply.timeline.alignment.matchedCells === 5 && dNoApply.timeline.alignment.missingRate === 0.8571
      && dNoApply.timeline.modalities.gaze.coverage === 0 && dNoApply.timeline.grid[0].gaze === null
      && dNoApply.timeline.warnings.some((w) => w.code === 'low-coverage' && w.modality === 'gaze')
      && /时钟偏移估计=0.35s/.test(rNoApply.stderr) && /未应用/.test(rNoApply.stderr);

    const clkGazeOnlyFile = writeJson('clk-gaze.json', clkMixed.filter((r) => r.modality === 'gaze'));
    const rInfer = run([clkGazeOnlyFile, '--grid-rate', '2', '--tolerance', '0.12', '--clock-ref', clkRefFile, '--apply-clock-offset']);
    const dInfer = rInfer.status === 0 ? JSON.parse(rInfer.stdout) : null;
    const okInfer = rInfer.status === 0 && dInfer && dInfer.available === true && dInfer.clockOffset.available === true && dInfer.clockOffset.offset === 0.35
      && dInfer.options.clockRefModality === 'audio' && dInfer.options.clockTargetModality === 'gaze'
      && JSON.stringify(dInfer.options.offsets) === '{"gaze":0.35}' && JSON.stringify(dInfer.options.appliedClockOffset) === '{"modality":"gaze","offset":0.35}'
      && dInfer.timeline.presentModalities.join(',') === 'gaze' && dInfer.timeline.missingModalities.join(',') === 'audio,head,eda,ecg,task,ema'
      && dInfer.timeline.alignment.matchedCells === 5 && dInfer.timeline.alignment.totalCells === 35 && dInfer.timeline.alignment.missingRate === 0.8571
      && dInfer.timeline.modalities.gaze.coverage === 1 && dInfer.timeline.grid[4].gaze.gazeX === 0.4
      && dInfer.timeline.warnings.filter((w) => w.code === 'missing-modality').length === 6 && !hasBadNum(rInfer.stdout);

    if (!(okSession && outSame && okG && okOff && okMax && okF && okClk && okNoApply && okInfer)) {
      throw new Error(JSON.stringify({ okSession, outSame, okG, okOff, okMax, okF, okClk, okNoApply, okInfer,
        S: rS.status === 0 ? { schema: dS.schema, src: dS.source, opt: dS.options, rec: { n: dS.records.records?.length, c: dS.records.counts, sk: dS.records.skipped, w: dS.records.warnings }, tl: { rc: dS.timeline.rowCount, pres: dS.timeline.presentModalities, miss: dS.timeline.missingModalities, al: dS.timeline.alignment, w: dS.timeline.warnings, g0: dS.timeline.grid[0], g2: dS.timeline.grid[2] }, w: dS.warnings } : rS.stderr,
        G: rG.status === 0 ? { opt: dG.options, tl: { rc: dG.timeline.rowCount, pres: dG.timeline.presentModalities, miss: dG.timeline.missingModalities, al: dG.timeline.alignment, grid: dG.timeline.grid, w: dG.timeline.warnings } } : rG.stderr,
        Off: rOff.status === 0 ? dOff.options : rOff.stderr, Max: rMax.status === 0 ? { opt: dMax.options, rec: dMax.records, tl: { al: dMax.timeline.alignment, cov: dMax.timeline.modalities.gaze.coverage, g2: dMax.timeline.grid[2] } } : rMax.stderr,
        F: rF.status === 0 ? { opt: dF.options, merged: dF.merged && { tol: dF.merged.tolerance, sk: dF.merged.skippedFrames, sum: dF.merged.summary, fr: dF.merged.frames, w: dF.merged.warnings }, stag: dF.unavailableStages } : rF.stderr,
        Clk: rClk.status === 0 ? { clock: dClk.clockOffset, opt: dClk.options, tl: { rc: dClk.timeline.rowCount, pres: dClk.timeline.presentModalities, al: dClk.timeline.alignment, cov: [dClk.timeline.modalities.audio.coverage, dClk.timeline.modalities.gaze.coverage], g0: dClk.timeline.grid[0], g4: dClk.timeline.grid[4], w: dClk.timeline.warnings } } : rClk.stderr,
        NoApply: rNoApply.status === 0 ? { off: dNoApply.options.offsets, app: dNoApply.options.appliedClockOffset, al: dNoApply.timeline.alignment, cov: dNoApply.timeline.modalities.gaze.coverage, g0: dNoApply.timeline.grid[0], w: dNoApply.timeline.warnings } : rNoApply.stderr,
        Infer: rInfer.status === 0 ? { clock: dInfer.clockOffset, opt: dInfer.options, tl: { pres: dInfer.timeline.presentModalities, miss: dInfer.timeline.missingModalities, al: dInfer.timeline.alignment, cov: dInfer.timeline.modalities.gaze.coverage, g4: dInfer.timeline.grid[4] } } : rInfer.stderr }));
    }
    check('CLI import_multimodal 正向：CSV 7 记录→3 行网格（matched 7/21、missingRate=0.6667、ecg low-coverage、audio/gaze/ecg 值正确、--out 与 stdout 一致、stderr 摘要/边界声明）；JSONL+--format/--modality/--offset(0.2)/--duration(1)/--max-samples(10) 对齐 3 行；--offsets gaze=0.2 等价；--max-samples 2 截断 1 条并告警；--frames 合并 2/3 匹配+跳过 1 帧；--clock-ref/--apply-clock-offset 显式估计 0.35 并校正 gaze（matched 10/35、gaze 覆盖 1）；同输入未应用时 gaze 覆盖 0 并 low-coverage；仅 gaze 输入自动推断参考 audio/目标 gaze 并应用', true);
  } catch (err) {
    check('CLI import_multimodal 正向（CSV/JSONL/选项/帧合并/时钟偏移估计与应用）', false, String(err.message || err));
  }
  // 7) CLI 退化与非法输入
  try {
    const gazeRec = writeJson('g.json', [{ t: 0, modality: 'gaze', gazeX: 0.1 }, { t: 1, modality: 'gaze', gazeX: 0.2 }]);
    // 全部记录非法：exit 0 + available:false
    const allBadFile = writeJson('allbad.json', [{ t: 0, modality: 'bogus' }, { t: 'x', modality: 'audio' }]);
    const rBad = run([allBadFile]);
    const dBad = rBad.status === 0 ? JSON.parse(rBad.stdout) : null;
    const okAllBad = rBad.status === 0 && dBad && dBad.available === false && dBad.reason === 'no-valid-records'
      && dBad.records.available === false && dBad.records.reason === 'no-valid-records' && dBad.records.records.length === 0
      && JSON.stringify(dBad.records.skipped) === JSON.stringify({ invalidRecord: 0, missingTime: 1, unknownModality: 1, invalidValues: 0, invalidFieldValues: 0 })
      && dBad.records.warnings.map((w) => w.code).join(',') === 'missing-time,unknown-modality'
      && dBad.timeline.available === false && dBad.timeline.reason === 'no-valid-records' && dBad.timeline.rowCount === 0 && dBad.timeline.grid.length === 0
      && dBad.timeline.missingModalities.length === 7 && dBad.unavailableStages.length === 0
      && dBad.warnings.map((w) => w.stage + ':' + w.code).join(',') === 'records:missing-time,records:unknown-modality,timeline:missing-time,timeline:unknown-modality'
      && /多模态导入不可用（no-valid-records）/.test(rBad.stderr) && /不代表真实准确率/.test(rBad.stderr) && !hasBadNum(rBad.stdout);
    // 时钟偏移估计不可用：锚点不足 / 目标无记录 / 偏移越界（exit 0，timeline 仍可用）
    const ref1 = writeJson('ref1.json', [{ t: 0, modality: 'audio', anchor: 'A1', pitch: 170 }]);
    const rFew = run([gazeRec, '--clock-ref', ref1]);
    const dFew = rFew.status === 0 ? JSON.parse(rFew.stdout) : null;
    const okFew = rFew.status === 0 && dFew && dFew.available === true && dFew.clockOffset && dFew.clockOffset.available === false
      && dFew.clockOffset.reason === 'insufficient-anchors' && dFew.clockOffset.matches === 0
      && JSON.stringify(dFew.unavailableStages) === '[{"stage":"clock-offset","reason":"insufficient-anchors"}]'
      && dFew.warnings.some((w) => w.stage === 'clock-offset' && w.code === 'clock-offset-unavailable' && w.reason === 'insufficient-anchors')
      && dFew.timeline.available === true && dFew.timeline.rowCount === 5
      && /时钟偏移估计不可用（insufficient-anchors）/.test(rFew.stderr) && !hasBadNum(rFew.stdout);
    const rNoTgt = run([gazeRec, '--clock-ref', ref1, '--clock-target-modality', 'audio', '--apply-clock-offset']);
    const dNoTgt = rNoTgt.status === 0 ? JSON.parse(rNoTgt.stdout) : null;
    const okNoTgt = rNoTgt.status === 0 && dNoTgt && dNoTgt.available === true && dNoTgt.clockOffset.available === false
      && dNoTgt.clockOffset.reason === 'no-target-records' && JSON.stringify(dNoTgt.options.appliedClockOffset) === 'null'
      && JSON.stringify(dNoTgt.options.offsets) === '{}' && dNoTgt.options.applyClockOffset === true
      && dNoTgt.unavailableStages.some((s) => s.stage === 'clock-offset' && s.reason === 'no-target-records')
      && /时钟偏移估计不可用（no-target-records）/.test(rNoTgt.stderr) && dNoTgt.timeline.available === true;
    const ref2 = writeJson('ref2.json', [{ t: 0, modality: 'audio', anchor: 'A1', pitch: 170 }, { t: 10, modality: 'audio', anchor: 'A2', pitch: 171 }]);
    const farFile = writeJson('far.json', [{ t: 50, modality: 'gaze', anchor: 'A1', gazeX: 0.1 }, { t: 60, modality: 'gaze', anchor: 'A2', gazeX: 0.2 }]);
    const rFar = run([farFile, '--clock-ref', ref2, '--apply-clock-offset']);
    const dFar = rFar.status === 0 ? JSON.parse(rFar.stdout) : null;
    const okFar = rFar.status === 0 && dFar && dFar.available === true && dFar.clockOffset.available === false
      && dFar.clockOffset.reason === 'offset-out-of-range' && dFar.clockOffset.offset === 50 && dFar.clockOffset.matches === 2
      && JSON.stringify(dFar.options.appliedClockOffset) === 'null' && JSON.stringify(dFar.options.offsets) === '{}'
      && dFar.unavailableStages.some((s) => s.stage === 'clock-offset' && s.reason === 'offset-out-of-range')
      && /时钟偏移估计不可用（offset-out-of-range）/.test(rFar.stderr) && dFar.timeline.available === true && !hasBadNum(rFar.stdout);
    // 帧合并不可用：全非法帧 / 空帧 / 无匹配帧
    const rFBad = run([gazeRec, '--frames', writeJson('fb.json', [{}, null])]);
    const dFBad = rFBad.status === 0 ? JSON.parse(rFBad.stdout) : null;
    const okFBad = rFBad.status === 0 && dFBad && dFBad.available === true && dFBad.merged && dFBad.merged.available === false
      && dFBad.merged.reason === 'no-valid-frames' && dFBad.merged.skippedFrames === 2 && dFBad.merged.frames.length === 0
      && JSON.stringify(dFBad.unavailableStages) === '[{"stage":"frames","reason":"no-valid-frames"}]'
      && dFBad.warnings.some((w) => w.stage === 'frames' && w.code === 'frames-merge-unavailable' && w.reason === 'no-valid-frames')
      && Array.isArray(dFBad.merged.warnings) && dFBad.merged.warnings.length === 0
      && /帧合并不可用（no-valid-frames）/.test(rFBad.stderr) && !hasBadNum(rFBad.stdout);
    const rFEmpty = run([gazeRec, '--frames', writeJson('fe.json', [])]);
    const dFEmpty = rFEmpty.status === 0 ? JSON.parse(rFEmpty.stdout) : null;
    const okFEmpty = rFEmpty.status === 0 && dFEmpty && dFEmpty.merged.available === false && dFEmpty.merged.reason === 'no-valid-frames'
      && dFEmpty.merged.skippedFrames === 0 && dFEmpty.unavailableStages.length === 1 && dFEmpty.unavailableStages[0].stage === 'frames'
      && /帧合并不可用（no-valid-frames）/.test(rFEmpty.stderr);
    const rFNoMatch = run([gazeRec, '--frames', writeJson('fn.json', [{ t: 50, frame: 1 }])]);
    const dFNoMatch = rFNoMatch.status === 0 ? JSON.parse(rFNoMatch.stdout) : null;
    const okFNoMatch = rFNoMatch.status === 0 && dFNoMatch && dFNoMatch.merged.available === true
      && dFNoMatch.merged.summary.frames === 1 && dFNoMatch.merged.summary.withMultimodal === 0 && dFNoMatch.merged.summary.withoutMultimodal === 1
      && dFNoMatch.merged.frames[0].gridT === null && dFNoMatch.merged.frames[0].multimodal === null
      && dFNoMatch.merged.warnings.length === 1 && dFNoMatch.merged.warnings[0].code === 'frames-without-multimodal' && dFNoMatch.merged.warnings[0].count === 1
      && dFNoMatch.unavailableStages.length === 0 && /帧合并=0\/1（容差 0\.12s）/.test(rFNoMatch.stderr);
    // 各种非法参数 / 文件 / 结构：全部 exit 2 且 stdout 为空
    const missing = path.join(tmp, 'does-not-exist.json');
    const emptyCsv = writeFile('empty.csv', '');
    const badJson = writeFile('bad.json', '{oops');
    const badShape = writeFile('shape.json', '{"foo":1}');
    const csvNoTime = writeFile('notime.csv', 'x,pitch\n0,170\n');
    const csvNoMod = writeFile('nomod.csv', 't,pitch\n0,170\n');
    const jsonlNoLines = writeFile('nolines.jsonl', 'nope\n[1]\n');
    const gate = gazeRec;
    const invalidCases = [
      [], ['--bogus', gate], [gate, gate], [gate, '--grid-rate'], [gate, '--grid-rate', '--tolerance', '0.1'], [missing],
      [emptyCsv], [badJson], [badShape], [csvNoTime], [csvNoMod], [jsonlNoLines, '--format', 'jsonl'],
      [gate, '--format', 'xml'], [gate, '--modality', 'bogus'], [gate, '--grid-rate', '0'], [gate, '--grid-rate', '61'], [gate, '--grid-rate', 'abc'],
      [gate, '--tolerance', '0'], [gate, '--tolerance', '61'], [gate, '--tolerance', 'x'], [gate, '--grid-start', 'x'], [gate, '--duration', '-1'],
      [gate, '--offset', '11'], [gate, '--offset', '-11'], [gate, '--offsets', 'audio'], [gate, '--offsets', 'audio='],
      [gate, '--offsets', 'bogus=1'], [gate, '--offsets', 'audio=11'], [gate, '--offsets', 'audio=abc'],
      [gate, '--min-anchors', '0'], [gate, '--min-anchors', '2.5'], [gate, '--min-anchors', 'x'],
      [gate, '--max-samples', '0'], [gate, '--max-samples', '2.5'], [gate, '--max-samples', 'x'],
      [gate, '--frame-tolerance', '-1'], [gate, '--frame-tolerance', '3601'],
      [gate, '--clock-ref-modality', 'bogus'], [gate, '--clock-target-modality', 'bogus'],
      [gate, '--apply-clock-offset'], [gate, '--clock-ref', missing], [gate, '--clock-ref', badJson], [gate, '--clock-ref', badShape],
      [gate, '--frames', missing], [gate, '--frames', badJson], [gate, '--frames', badShape],
      [writeJson('mixed.json', [{ t: 0, modality: 'gaze', anchor: 'A1', gazeX: 0.1 }, { t: 0, modality: 'audio', anchor: 'A1', pitch: 170 }]), '--clock-ref', ref1, '--apply-clock-offset'],
    ];
    const badResults = invalidCases.map((args) => {
      const r = run(args);
      return { code: r.status, out: r.stdout, err: r.stderr };
    });
    const badIdx = badResults.map((r, i) => (r.code === 2 && r.out === '' && r.err.length > 0 && /用法：/.test(r.err) ? -1 : i)).filter((i) => i >= 0);
    const rHelp = run(['--help']);
    const rHelpFlag = run([gate, '-h']);
    const okHelp = rHelp.status === 0 && rHelpFlag.status === 0 && rHelp.stdout === rHelpFlag.stdout
      && /--clock-ref/.test(rHelp.stdout) && /--apply-clock-offset/.test(rHelp.stdout) && /--frames/.test(rHelp.stdout) && /退出码/.test(rHelp.stdout)
      && rHelp.stderr === '';
    if (!(okAllBad && okFew && okNoTgt && okFar && okFBad && okFEmpty && okFNoMatch && badResults.length === 47 && badIdx.length === 0 && okHelp)) {
      throw new Error(JSON.stringify({ okAllBad, okFew, okNoTgt, okFar, okFBad, okFEmpty, okFNoMatch, badLen: badResults.length, badIdx: badIdx.map((i) => ({ i, args: invalidCases[i], r: badResults[i] && { code: badResults[i].code, outLen: badResults[i].out.length, err: badResults[i].err.slice(-120) } })), okHelp,
        allBad: { av: dBad?.available, r: dBad?.reason, rec: dBad?.records, tl: dBad && { av: dBad.timeline.available, r: dBad.timeline.reason, rc: dBad.timeline.rowCount, mm: dBad.timeline.missingModalities.length }, w: dBad?.warnings },
        few: { c: dFew?.clockOffset, un: dFew?.unavailableStages, w: dFew?.warnings?.map((w) => w.code), stderr: rFew.stderr.slice(-200) },
        noTgt: { c: dNoTgt?.clockOffset, opt: dNoTgt && { app: dNoTgt.options.appliedClockOffset, offs: dNoTgt.options.offsets, apply: dNoTgt.options.applyClockOffset }, un: dNoTgt?.unavailableStages },
        far: { c: dFar?.clockOffset, opt: dFar && { app: dFar.options.appliedClockOffset, offs: dFar.options.offsets }, un: dFar?.unavailableStages },
        fBad: { m: dFBad?.merged && { av: dFBad.merged.available, r: dFBad.merged.reason, sk: dFBad.merged.skippedFrames, n: dFBad.merged.frames.length, w: dFBad.merged.warnings }, un: dFBad?.unavailableStages, w: dFBad?.warnings, stderr: rFBad.stderr.slice(-200) },
        fEmpty: { un: dFEmpty?.unavailableStages, r: dFEmpty?.merged.reason, sk: dFEmpty?.merged.skippedFrames, stderr: rFEmpty.stderr.slice(-160) },
        fNoMatch: { sum: dFNoMatch?.merged?.summary, w: dFNoMatch?.merged?.warnings, fr: dFNoMatch?.merged?.frames, un: dFNoMatch?.unavailableStages, stderr: rFNoMatch.stderr.slice(-200) }, help: { code: rHelp.status, err: rHelp.stderr.slice(0, 80) } }));
    }
    check('CLI import_multimodal 退化：全非法记录 exit 0 + available:false(reason=no-valid-records)+stderr 不可用提示；时钟偏移不可用（锚点不足/目标无记录/偏移越界 +50s）→ unavailableStages.clock-offset+告警+stderr 且 timeline 仍可用、不应用；帧合并不可用（全非法/空帧 no-valid-frames、无匹配帧 0/1 available:true+frames-without-multimodal）→ unavailableStages.frames+告警+stderr；47 类参数/文件/JSON/结构/选项/样本非法均 exit 2 且 stdout 空、stderr 含用法；--help/-h exit 0', true);
  } catch (err) {
    check('CLI import_multimodal 退化与非法输入', false, String(err.message || err));
  }

  // 8) 接线静态契约
  try {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const idx = read('assets/js/index.js');
    const sw = read('sw.js');
    const pkg = JSON.parse(read('package.json'));
    const runAll = read('tests/run-all.mjs');
    const ci = read('.github/workflows/ci.yml');
    const ciCov = read('tests/ci_coverage.mjs');
    const scriptText = read('scripts/import_multimodal.mjs');
    const api = read('docs/API.md');
    const symbols = ['MULTIMODAL_DEFAULTS', 'normalizeMultimodalRecords', 'parseMultimodalTable', 'estimateClockOffset', 'alignMultimodalTimeline', 'mergeMultimodalWithFrames', 'simulateMultimodalStream'];
    const idxRe = /export\s*\{([^}]*)\}\s*from\s*'\.\/multimodal\.js';/.exec(idx);
    const idxSyms = idxRe ? idxRe[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
    const apiRow = (api.split(/\r?\n/).find((l) => /\|\s*`assets\/js\/multimodal\.js`\s*\|/.test(l)) || '');
    const ok = !!idxRe && symbols.every((s) => idxSyms.includes(s)) && idxSyms.length === symbols.length
      && /'\.\/assets\/js\/multimodal\.js'/.test(sw)
      && pkg.scripts['import:multimodal'] === 'node scripts/import_multimodal.mjs' && fs.existsSync(SCRIPT)
      && /runNode\('multimodal_tools\.mjs'\)/.test(runAll) && /summary\.push\(\['multimodal_tools\.mjs', multimodalToolsCode\]\)/.test(runAll)
      && /node tests\/multimodal_tools\.mjs/.test(ci) && /Multimodal synchronization/.test(ci)
      && /'import:multimodal': 'node scripts\/import_multimodal\.mjs'/.test(ciCov) && /nodeTests\.includes\('multimodal_tools\.mjs'\)/.test(ciCov)
      && /from '\.\.\/assets\/js\/multimodal\.js'/.test(scriptText)
      && ['normalizeMultimodalRecords', 'parseMultimodalTable', 'estimateClockOffset', 'alignMultimodalTimeline', 'mergeMultimodalWithFrames'].every((s) => scriptText.includes(s))
      && /'--apply-clock-offset'/.test(scriptText) && /'--clock-ref'/.test(scriptText) && /'--frames'/.test(scriptText)
      && /process\.exit\(2\)/.test(scriptText)
      && apiRow.length > 0 && symbols.every((s) => apiRow.includes(s));
    if (!ok) {
      throw new Error(JSON.stringify({ idxRe: !!idxRe, idxSyms, sw: /multimodal\.js/.test(sw), pkg: pkg.scripts['import:multimodal'], runAll: /multimodal_tools/.test(runAll), ci: /multimodal_tools/.test(ci), ciCov: /multimodal_tools/.test(ciCov), apiRowLen: apiRow.length }));
    }
    check('接线静态契约：assets/js/index.js 重导出 multimodal.js 全部 7 符号；sw.js PRECACHE 含 ./assets/js/multimodal.js；scripts/import_multimodal.mjs 存在并导入模块 5 函数+关键选项+fail-closed exit(2)；package.json scripts["import:multimodal"] 映射正确；tests/run-all.mjs 纳入 runNode/summary；.github/workflows/ci.yml 含 Multimodal 步骤；tests/ci_coverage.mjs 登记脚本与 Node 测试；docs/API.md 含 multimodal.js 模块行并列出 7 符号', true);
  } catch (err) {
    check('接线静态契约：index.js/sw.js/package.json/run-all/ci.yml/ci_coverage/docs/API.md', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 多模态同步底座回归（候选批次 87） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
