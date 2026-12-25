/**
 * error-profile.js — 批次 84（第八十三批）：错误画像与最小复现流水线（纯函数，无 DOM）
 *
 * 目标：把每次评测失败变成可定位、可回归的资产：
 *  - 事件级匹配（与 subject_eval/benchmark 相同口径：同 AU、|pred.tStart − label.tStart| ≤ toleranceSec、贪心一对一）得到 TP/FP/FN 与边界偏移；
 *  - 按受试者 / AU / 情绪 / 预测事件类型 / 画质 / 头姿 / 帧率 / 事件时长聚合 FP/FN/边界误差；
 *  - 对每个错误窗口计算帧统计并给出确定性分类（label-outside-frames、single-au-weak-reject、missed-weak-activation、
 *    blink-crosstalk、head-motion、low-quality、low-fps、boundary-shift、false-alarm-other、missed-other）；
 *  - Top-K 最差受试者与最差事件；
 *  - 为高严重度错误生成**最小复现窗口**（裁剪帧段 + AU 向量 + 画质/稳定度/眨眼/头姿 + 标签 + 期望/实际 + 配置），
 *    可离线回放为回归夹具。
 *
 * 边界：全部规则为确定性启发式；合成夹具仅验证工具链能定位人为注入的漏检/误检/边界偏移，不代表真实数据结论或真实准确率；
 *       分类标签不是根因证明，真实错误分布与阈值仍需 ACC-02 合规标注数据。
 */
import { DETECTOR_CONFIG } from './config.js';
import { APP_VERSION } from './version.js';

export const ERROR_PROFILE_DEFAULTS = Object.freeze({
  toleranceSec: 0.35,
  windowPadSec: 1.0,
  maxWindowFrames: 240,
  maxRepro: 100,
  topK: 5,
  boundaryStartMs: 150,
  boundaryEndMs: 200,
  lowFps: 12,
  minQuality: 0.5,
  minStability: 0.6,
  maxHeadAngleDeg: 25,
  blinkLevel: 0.55,
  sensitivity: 1,
});

const round = (v, n = 4) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const num = (x, fb = NaN) => { const v = Number(x); return Number.isFinite(v) ? v : fb; };
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const ratio = (a, b) => (b > 0 ? a / b : 0);
const f1Of = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);
const quantileSorted = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))] : 0);
const finiteOpt = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

const cloneLabel = (l) => ({
  subject: l.subject != null && l.subject !== '' ? String(l.subject) : null,
  au: String(l.au),
  tStart: Number(l.tStart),
  tEnd: Number.isFinite(Number(l.tEnd)) ? Number(l.tEnd) : null,
  emotion: typeof l.emotion === 'string' && l.emotion ? l.emotion : null,
});
const slimPred = (p) => ({
  subject: p.subject != null && p.subject !== '' ? String(p.subject) : null,
  au: String(p.au),
  tStart: Number(p.tStart),
  tEnd: Number.isFinite(Number(p.tEnd)) ? Number(p.tEnd) : null,
  type: typeof p.type === 'string' && p.type ? p.type : 'unknown',
  peak: Number.isFinite(Number(p.peak)) ? round(Number(p.peak), 4) : null,
});

function sanitizeAu(au) {
  const out = {};
  if (!au || typeof au !== 'object') return out;
  for (const k of Object.keys(au).sort()) {
    const v = Number(au[k]);
    if (Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function subsampleEvenly(arr, max) {
  const n = arr.length;
  if (max <= 0 || n === 0) return [];
  if (n <= max) return arr.slice();
  if (max === 1) return [arr[0]];
  const out = [];
  let last = -1;
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * (n - 1)) / (max - 1));
    if (idx !== last) { out.push(arr[idx]); last = idx; }
  }
  return out;
}

/**
 * 事件级贪心一对一匹配（同 AU；双方都有 subject 时须相同；|pred.tStart − label.tStart| ≤ toleranceSec）。
 * 与 subject_eval.mjs / benchmark 的匹配口径一致（labels 顺序遍历，取首个未使用的匹配预测）。
 * @param {Array<object>} predictions
 * @param {Array<object>} labels
 * @param {{toleranceSec?:number}} [opts]
 */
export function matchEventErrors(predictions, labels, opts = {}) {
  const D = ERROR_PROFILE_DEFAULTS;
  const tol = Number.isFinite(Number(opts?.toleranceSec)) && Number(opts.toleranceSec) > 0 ? Number(opts.toleranceSec) : D.toleranceSec;
  const preds = (Array.isArray(predictions) ? predictions : []).filter((p) => p && typeof p === 'object' && typeof p.au === 'string' && p.au && Number.isFinite(Number(p.tStart)));
  const labs = (Array.isArray(labels) ? labels : []).filter((l) => l && typeof l === 'object' && typeof l.au === 'string' && l.au && Number.isFinite(Number(l.tStart)));
  const used = new Set();
  const matches = [];
  const falseNegatives = [];
  for (const l of labs) {
    let idx = -1;
    for (let i = 0; i < preds.length; i++) {
      if (used.has(i)) continue;
      const p = preds[i];
      if (p.au !== l.au) continue;
      if (p.subject != null && p.subject !== '' && l.subject != null && l.subject !== '' && String(p.subject) !== String(l.subject)) continue;
      if (Math.abs(Number(p.tStart) - Number(l.tStart)) <= tol + 1e-12) { idx = i; break; }
    }
    if (idx >= 0) { used.add(idx); matches.push({ pred: preds[idx], label: l }); } else falseNegatives.push(l);
  }
  const falsePositives = preds.filter((_, i) => !used.has(i));
  return {
    toleranceSec: tol, matches, falsePositives, falseNegatives,
    counts: { predictions: preds.length, labels: labs.length, TP: matches.length, FP: falsePositives.length, FN: falseNegatives.length },
  };
}

/**
 * 计算某事件或标签窗口（前后扩展 pad 秒）内的帧统计：帧数、FPS、画质/稳定度均值、最大眨眼、最大头姿角、
 * 目标 AU 峰值、共激活 AU（>0.7×峰值）以及标签区间内是否存在该受试者帧（hasLabelFrames）。
 * @param {Array<object>} frames 已按受试者筛选（或全量）的数据集帧
 * @param {{au?:string, tStart:number, tEnd?:number, pad?:number}} query
 * @param {object} [opts]
 */
export function summarizeWindowStats(frames, query, opts = {}) {
  const D = { ...ERROR_PROFILE_DEFAULTS, ...(opts || {}) };
  const au = query && typeof query.au === 'string' ? query.au : null;
  const pad = Number.isFinite(Number(query?.pad)) && Number(query.pad) >= 0 ? Number(query.pad) : D.windowPadSec;
  const qStart = num(query?.tStart);
  if (!Number.isFinite(qStart)) {
    return { tStart: null, tEnd: null, frameCount: 0, fps: null, meanQuality: null, meanStability: null, maxBlink: 0, maxHeadAngleDeg: 0, peakAu: 0, coActiveAus: [], hasLabelFrames: false, totalFrames: 0 };
  }
  const qEnd = Number.isFinite(Number(query?.tEnd)) ? Number(query.tEnd) : qStart;
  const lo = Math.min(qStart, qEnd) - pad;
  const hi = Math.max(qStart, qEnd) + pad;
  const all = (Array.isArray(frames) ? frames : [])
    .filter((f) => f && typeof f === 'object' && Number.isFinite(Number(f.t)))
    .sort((a, b) => Number(a.t) - Number(b.t));
  const inWin = all.filter((f) => Number(f.t) >= lo - 1e-9 && Number(f.t) <= hi + 1e-9);
  const n = inWin.length;
  const span = n >= 2 ? Number(inWin[n - 1].t) - Number(inWin[0].t) : 0;
  const fps = span > 0 ? (n - 1) / span : null;
  const quals = inWin.map((f) => num(f.quality)).filter(Number.isFinite);
  const stabs = inWin.map((f) => num(f.stability)).filter(Number.isFinite);
  const blinks = inWin.map((f) => Math.max(num(f.blink, 0), num(f.eyesClosed, 0)));
  const heads = inWin.map((f) => {
    const h = f.head && typeof f.head === 'object' ? f.head : f;
    return Math.max(Math.abs(num(h.yaw, 0)), Math.abs(num(h.pitch, 0)));
  });
  let peakAu = 0;
  const otherMax = {};
  for (const f of inWin) {
    const map = f.au && typeof f.au === 'object' ? f.au : {};
    for (const k of Object.keys(map)) {
      const x = num(map[k], 0);
      if (k === au) { if (x > peakAu) peakAu = x; } else if (x > (otherMax[k] ?? 0)) otherMax[k] = x;
    }
  }
  const coActiveAus = au && peakAu > 0 ? Object.keys(otherMax).filter((k) => otherMax[k] >= 0.7 * peakAu).sort() : [];
  const hasLabelFrames = all.some((f) => Number(f.t) >= Math.min(qStart, qEnd) - 1e-9 && Number(f.t) <= Math.max(qStart, qEnd) + 1e-9);
  return {
    tStart: round(lo, 3), tEnd: round(hi, 3), frameCount: n,
    fps: fps == null ? null : round(fps, 2),
    meanQuality: quals.length ? round(mean(quals), 4) : null,
    meanStability: stabs.length ? round(mean(stabs), 4) : null,
    maxBlink: blinks.length ? round(Math.max(...blinks), 4) : 0,
    maxHeadAngleDeg: heads.length ? round(Math.max(...heads), 2) : 0,
    peakAu: round(peakAu, 4),
    coActiveAus,
    hasLabelFrames,
    totalFrames: all.length,
  };
}

/**
 * 确定性错误分类（主类别 + 全部触发因子）。优先级：
 *  FN：label-outside-frames > single-au-weak-reject > missed-weak-activation > blink-crosstalk > head-motion > low-quality > low-fps > missed-other；
 *  FP：blink-crosstalk > head-motion > low-quality > low-fps > false-alarm-other；
 *  boundary：boundary-shift。
 * @param {{kind:'fp'|'fn'|'boundary', label?:object, pred?:object, window?:object, boundary?:object, features?:object}} input
 * @param {object} [opts]
 */
export function classifyError(input, opts = {}) {
  const D = { ...ERROR_PROFILE_DEFAULTS, ...(opts || {}) };
  const kind = input?.kind;
  const w = input?.window || {};
  const label = input?.label || null;
  const features = input?.features || {};
  const factors = [];
  if (kind === 'fn' && w.hasLabelFrames === false) factors.push('label-outside-frames');
  if (Number.isFinite(w.maxBlink) && w.maxBlink > D.blinkLevel) factors.push('blink-crosstalk');
  const headBad = (Number.isFinite(w.meanStability) && w.meanStability < D.minStability)
    || (Number.isFinite(w.maxHeadAngleDeg) && w.maxHeadAngleDeg > D.maxHeadAngleDeg);
  if (headBad) factors.push('head-motion');
  if (Number.isFinite(w.meanQuality) && w.meanQuality < D.minQuality) factors.push('low-quality');
  if (w.fps != null && Number.isFinite(w.fps) && w.fps < D.lowFps) factors.push('low-fps');
  const sens = finiteOpt(D.sensitivity, 1) > 0 ? finiteOpt(D.sensitivity, 1) : 1;
  const th = DETECTOR_CONFIG.thresholds;
  const minPeak = Math.max(th.minPeakFloor, th.minPeakScale / sens);
  const singleTh = minPeak * (DETECTOR_CONFIG.singlePeakFactor ?? 1.35);
  const singleWeakOn = features.singleWeakReject !== false;
  const peak = Number.isFinite(w.peakAu) ? w.peakAu : 0;
  if (kind === 'fn' && label) {
    if (peak < minPeak) factors.push('missed-weak-activation');
    else if (singleWeakOn && peak < singleTh && (Array.isArray(w.coActiveAus) ? w.coActiveAus.length : 0) === 0) factors.push('single-au-weak-reject');
  }
  if (kind === 'boundary') factors.push('boundary-shift');
  let category;
  if (kind === 'fn') {
    category = factors.includes('label-outside-frames') ? 'label-outside-frames'
      : factors.includes('single-au-weak-reject') ? 'single-au-weak-reject'
      : factors.includes('missed-weak-activation') ? 'missed-weak-activation'
      : factors.includes('blink-crosstalk') ? 'blink-crosstalk'
      : factors.includes('head-motion') ? 'head-motion'
      : factors.includes('low-quality') ? 'low-quality'
      : factors.includes('low-fps') ? 'low-fps'
      : 'missed-other';
  } else if (kind === 'fp') {
    category = factors.includes('blink-crosstalk') ? 'blink-crosstalk'
      : factors.includes('head-motion') ? 'head-motion'
      : factors.includes('low-quality') ? 'low-quality'
      : factors.includes('low-fps') ? 'low-fps'
      : 'false-alarm-other';
  } else {
    category = 'boundary-shift';
  }
  return { category, factors };
}

/**
 * 生成可回放的最小复现窗口：裁剪 [tStart−pad, tEnd+pad] 内该受试者帧（超 maxFrames 时等距抽稀）与重叠标签，
 * 附带期望/实际/分类与检测配置。
 * @param {object} input
 * @param {object} [opts]
 */
export function buildMinimalRepro(input, opts = {}) {
  const D = { ...ERROR_PROFILE_DEFAULTS, ...(opts || {}) };
  const src = input && typeof input === 'object' ? input : {};
  const subject = src.subject != null && src.subject !== '' ? String(src.subject) : null;
  const tStart = num(src.tStart);
  const tEnd = Number.isFinite(Number(src.tEnd)) ? Number(src.tEnd) : tStart;
  const pad = Number.isFinite(Number(src.pad)) && Number(src.pad) >= 0 ? Number(src.pad) : D.windowPadSec;
  const maxFrames = Number.isFinite(Number(src.maxFrames)) && Number(src.maxFrames) >= 1 ? Math.floor(Number(src.maxFrames)) : D.maxWindowFrames;
  const lo = (Number.isFinite(tStart) ? tStart : 0) - pad;
  const hi = (Number.isFinite(tStart) ? tEnd : 0) + pad;
  const frames = (Array.isArray(src.frames) ? src.frames : [])
    .filter((f) => f && typeof f === 'object' && Number.isFinite(Number(f.t))
      && Number(f.t) >= lo - 1e-9 && Number(f.t) <= hi + 1e-9
      && (subject == null || f.subject == null || f.subject === '' || String(f.subject) === subject))
    .sort((a, b) => Number(a.t) - Number(b.t))
    .map((f) => {
      const o = { t: Number(f.t), au: sanitizeAu(f.au) };
      for (const k of ['quality', 'stability', 'eyesClosed', 'blink']) {
        if (f[k] != null && Number.isFinite(Number(f[k]))) o[k] = Number(f[k]);
      }
      const h = f.head && typeof f.head === 'object' ? f.head : f;
      if (Number.isFinite(Number(h.yaw))) o.headYaw = Number(h.yaw);
      if (Number.isFinite(Number(h.pitch))) o.headPitch = Number(h.pitch);
      return o;
    });
  const capped = subsampleEvenly(frames, maxFrames);
  const labels = (Array.isArray(src.labels) ? src.labels : [])
    .filter((l) => l && typeof l === 'object' && Number.isFinite(Number(l.tStart))
      && (subject == null || l.subject == null || l.subject === '' || String(l.subject) === subject)
      && Number(l.tStart) <= hi + 1e-9 && (Number.isFinite(Number(l.tEnd)) ? Number(l.tEnd) : Number(l.tStart)) >= lo - 1e-9)
    .map(cloneLabel);
  return {
    schema: 'microx-error-repro',
    version: 1,
    errorId: src.errorId ?? null,
    kind: src.kind ?? null,
    category: src.category ?? null,
    subject,
    au: src.au ?? null,
    window: { startSec: round(lo, 3), endSec: round(hi, 3) },
    frameCount: capped.length,
    originalFrameCount: frames.length,
    frames: capped,
    labels,
    expected: src.expected || null,
    actual: src.actual || null,
    config: src.config || null,
    howTo: '将 frames 按 t 顺序输入 MicroDetector（config.sensitivity / config.features）即可离线回放；labels 为该窗口内重叠标注，expected/actual 对应本错误条目。',
  };
}

function bucketQuality(v) { if (v == null || !Number.isFinite(v)) return 'unknown'; return v < 0.5 ? '<0.5' : v < 0.8 ? '0.5-0.8' : '>=0.8'; }
function bucketHead(v) { if (v == null || !Number.isFinite(v)) return 'unknown'; return v < 15 ? '<15' : v <= 25 ? '15-25' : '>25'; }
function bucketFps(v, lowFps) { if (v == null || !Number.isFinite(v)) return 'unknown'; return v < lowFps ? 'low' : 'ok'; }
function bucketDuration(v) {
  if (v == null || !Number.isFinite(v)) return 'unknown';
  const d = Math.abs(v);
  return d < 0.25 ? '<0.25' : d < 0.5 ? '0.25-0.5' : d < 1 ? '0.5-1' : '>=1';
}

function buildErrorEntry(raw, ctx) {
  const { kind, pred, label, boundary } = raw;
  const C = ctx.C;
  const subject = label?.subject != null ? String(label.subject) : (pred?.subject != null && pred?.subject !== '' ? String(pred.subject) : null);
  const au = label?.au ?? pred?.au ?? null;
  const wStart = kind === 'fn' ? Number(label.tStart) : Number(pred.tStart);
  const wEndCandidate = kind === 'fn' ? label.tEnd : pred.tEnd;
  const wEnd = wEndCandidate != null && Number.isFinite(Number(wEndCandidate)) ? Number(wEndCandidate) : wStart;
  const scopedFrames = ctx.framesFor(subject);
  const windowStats = summarizeWindowStats(scopedFrames, { au, tStart: wStart, tEnd: wEnd, pad: C.windowPadSec }, { ...C, ...ctx.opts });
  const cls = classifyError({ kind, label, pred, window: windowStats, boundary, features: ctx.features }, { ...C, ...ctx.opts, sensitivity: ctx.sensitivity });
  let severity;
  if (kind === 'fn') severity = round(3 + Math.min(1, windowStats.peakAu), 4);
  else if (kind === 'fp') severity = round(2 + Math.min(1, windowStats.peakAu), 4);
  else severity = round(1 + Math.min(1, Math.abs(boundary.startErrorMs) / 1000), 4);
  const durationSec = kind === 'fn'
    ? (label.tEnd != null ? round(label.tEnd - label.tStart, 3) : null)
    : (pred.tEnd != null ? round(pred.tEnd - pred.tStart, 3) : null);
  return {
    kind, subject, au,
    emotion: label?.emotion ?? null,
    eventType: kind === 'fn' ? 'unknown' : (pred?.type ?? 'unknown'),
    category: cls.category, factors: cls.factors, severity,
    expected: kind === 'fp' ? null : cloneLabel(label),
    actual: kind === 'fn' ? null : slimPred(pred),
    boundary: kind === 'boundary' ? {
      startErrorMs: round(boundary.startErrorMs, 1),
      endErrorMs: boundary.endErrorMs == null ? null : round(boundary.endErrorMs, 1),
      absStartErrorMs: round(Math.abs(boundary.startErrorMs), 1),
      absEndErrorMs: boundary.endErrorMs == null ? null : round(Math.abs(boundary.endErrorMs), 1),
      durationErrorMs: boundary.durationErrorMs == null ? null : round(boundary.durationErrorMs, 1),
    } : null,
    window: windowStats,
    durationSec,
    _wStart: wStart,
    _wEnd: wEnd,
  };
}

/**
 * 生成 `microx-error-report`（纯函数；输入 dataset.frames/labels 与 predictions）。
 * @param {{dataset:object, predictions:Array<object>, source?:object, warnings?:string[], features?:object, sensitivity?:number}} input
 * @param {object} [opts]
 */
export function buildErrorReport(input, opts = {}) {
  const D = ERROR_PROFILE_DEFAULTS;
  const C = {
    ...D,
    toleranceSec: finiteOpt(opts?.toleranceSec, D.toleranceSec) > 0 ? finiteOpt(opts.toleranceSec, D.toleranceSec) : D.toleranceSec,
    windowPadSec: finiteOpt(opts?.windowPadSec, D.windowPadSec) >= 0 ? finiteOpt(opts.windowPadSec, D.windowPadSec) : D.windowPadSec,
    maxWindowFrames: Math.max(1, Math.floor(finiteOpt(opts?.maxWindowFrames, D.maxWindowFrames))),
    maxRepro: Math.max(0, Math.floor(finiteOpt(opts?.maxRepro, D.maxRepro))),
    topK: Math.max(1, Math.floor(finiteOpt(opts?.topK, D.topK))),
    boundaryStartMs: finiteOpt(opts?.boundaryStartMs, D.boundaryStartMs) > 0 ? finiteOpt(opts.boundaryStartMs, D.boundaryStartMs) : D.boundaryStartMs,
    boundaryEndMs: finiteOpt(opts?.boundaryEndMs, D.boundaryEndMs) > 0 ? finiteOpt(opts.boundaryEndMs, D.boundaryEndMs) : D.boundaryEndMs,
    lowFps: finiteOpt(opts?.lowFps, D.lowFps) > 0 ? finiteOpt(opts.lowFps, D.lowFps) : D.lowFps,
    minQuality: finiteOpt(opts?.minQuality, D.minQuality),
    minStability: finiteOpt(opts?.minStability, D.minStability),
    maxHeadAngleDeg: finiteOpt(opts?.maxHeadAngleDeg, D.maxHeadAngleDeg),
    blinkLevel: finiteOpt(opts?.blinkLevel, D.blinkLevel),
    sensitivity: finiteOpt(opts?.sensitivity, D.sensitivity) > 0 ? finiteOpt(opts.sensitivity, D.sensitivity) : D.sensitivity,
  };
  const ds = input?.dataset && typeof input.dataset === 'object' ? input.dataset : {};
  const framesAll = (Array.isArray(ds.frames) ? ds.frames : []).filter((f) => f && typeof f === 'object' && Number.isFinite(Number(f.t)));
  const sortedFrames = framesAll.slice().sort((a, b) => Number(a.t) - Number(b.t));
  const labels = (Array.isArray(ds.labels) ? ds.labels : [])
    .filter((l) => l && typeof l === 'object' && typeof l.au === 'string' && l.au && Number.isFinite(Number(l.tStart)))
    .map(cloneLabel);
  const preds = (Array.isArray(input?.predictions) ? input.predictions : [])
    .filter((p) => p && typeof p === 'object' && typeof p.au === 'string' && p.au && Number.isFinite(Number(p.tStart)))
    .map((p) => ({ ...p, subject: p.subject != null && p.subject !== '' ? String(p.subject) : null, au: String(p.au), tStart: Number(p.tStart), tEnd: Number.isFinite(Number(p.tEnd)) ? Number(p.tEnd) : null, type: typeof p.type === 'string' && p.type ? p.type : 'unknown', peak: Number.isFinite(Number(p.peak)) ? Number(p.peak) : null }));
  const hasFrameSubjects = sortedFrames.some((f) => f.subject != null && f.subject !== '');
  if (hasFrameSubjects) {
    let assigned = 0;
    for (const p of preds) {
      if (p.subject != null) continue;
      let best = null; let bestD = Infinity;
      for (const f of sortedFrames) {
        if (f.subject == null || f.subject === '') continue;
        const d = Math.abs(Number(f.t) - p.tStart);
        if (d < bestD - 1e-12) { bestD = d; best = f; }
      }
      if (best && bestD <= 1.0) { p.subject = String(best.subject); assigned += 1; }
    }
    if (assigned) { /* source warnings recorded below */ }
  }
  const framesFor = (subject) => (hasFrameSubjects && subject != null
    ? sortedFrames.filter((f) => String(f.subject ?? '') === String(subject))
    : sortedFrames);
  const features = input?.features && typeof input.features === 'object' ? { ...input.features } : {};
  const match = matchEventErrors(preds, labels, { toleranceSec: C.toleranceSec });
  const ctx = { C, opts, framesFor, features, sensitivity: C.sensitivity };
  const rawErrors = [];
  for (const m of match.matches) {
    const startErrorMs = (Number(m.pred.tStart) - Number(m.label.tStart)) * 1000;
    const predEnd = Number.isFinite(Number(m.pred.tEnd)) ? Number(m.pred.tEnd) : null;
    const labelEnd = Number.isFinite(Number(m.label.tEnd)) ? Number(m.label.tEnd) : null;
    const endErrorMs = predEnd != null && labelEnd != null ? (predEnd - labelEnd) * 1000 : null;
    const durErrorMs = predEnd != null && labelEnd != null ? ((predEnd - Number(m.pred.tStart)) - (labelEnd - Number(m.label.tStart))) * 1000 : null;
    const isBoundary = Math.abs(startErrorMs) > C.boundaryStartMs + 1e-9 || (endErrorMs != null && Math.abs(endErrorMs) > C.boundaryEndMs + 1e-9);
    if (isBoundary) rawErrors.push({ kind: 'boundary', pred: m.pred, label: m.label, boundary: { startErrorMs, endErrorMs, durationErrorMs: durErrorMs } });
  }
  for (const p of match.falsePositives) rawErrors.push({ kind: 'fp', pred: p, label: null, boundary: null });
  for (const l of match.falseNegatives) rawErrors.push({ kind: 'fn', pred: null, label: l, boundary: null });
  let entries = rawErrors.map((r) => buildErrorEntry(r, ctx));
  entries.sort((a, b) => (b.severity - a.severity) || (Number(a._wStart) - Number(b._wStart)) || String(a.subject ?? '').localeCompare(String(b.subject ?? '')) || String(a.au).localeCompare(String(b.au)) || a.kind.localeCompare(b.kind));
  const reproConfig = {
    sensitivity: C.sensitivity,
    features: { singleWeakReject: features.singleWeakReject !== false, jointEvidence: features.jointEvidence !== false },
    toleranceSec: C.toleranceSec,
    boundaryStartMs: C.boundaryStartMs,
    boundaryEndMs: C.boundaryEndMs,
  };
  const warnings = [];
  for (const w of (Array.isArray(input?.warnings) ? input.warnings : [])) if (typeof w === 'string' && w) warnings.push(w);
  if (hasFrameSubjects && preds.some((p) => p.subject == null)) warnings.push('部分预测无法按时间归属受试者（无邻近帧或超出 1s），将仅按 AU/时间匹配');
  let reproOmitted = 0;
  entries = entries.map((e, i) => {
    const id = `E${i + 1}`;
    const { _wStart, _wEnd, ...clean } = e;
    let repro = null;
    if (i < C.maxRepro) {
      repro = buildMinimalRepro({
        frames: framesFor(clean.subject), labels, subject: clean.subject, tStart: _wStart, tEnd: _wEnd,
        expected: clean.expected, actual: clean.actual, category: clean.category, config: reproConfig,
        errorId: id, kind: clean.kind, au: clean.au, pad: C.windowPadSec, maxFrames: C.maxWindowFrames,
      }, { ...C, ...opts });
    } else {
      reproOmitted += 1;
    }
    return { id, ...clean, repro, ...(repro ? {} : { reproOmitted: true }) };
  });
  if (reproOmitted > 0) warnings.push(`错误数超过 --max-repro（${C.maxRepro}），后 ${reproOmitted} 条未生成最小复现窗口（repro:null）`);
  if (labels.length > 0 && !labels.some((l) => l.emotion)) warnings.push('数据集标签未提供 emotion，byEmotion 画像为空');
  // ---- 汇总 ----
  const TP = match.counts.TP;
  const FP = match.counts.FP;
  const FN = match.counts.FN;
  const boundaryErrors = entries.filter((e) => e.kind === 'boundary').length;
  const precision = ratio(TP, TP + FP);
  const recall = ratio(TP, TP + FN);
  const durationBySubject = new Map();
  // 注意：使用**全部**数据集帧（非仅有效受试者）计算总时长
  const allSorted = framesAll.slice().sort((a, b) => Number(a.t) - Number(b.t));
  if (hasFrameSubjects) {
    const grouped = new Map();
    for (const f of allSorted) { const s = String(f.subject ?? ''); if (!grouped.has(s)) grouped.set(s, []); grouped.get(s).push(Number(f.t)); }
    for (const [s, arr] of grouped) durationBySubject.set(s, arr.length >= 2 ? Math.max(0, arr[arr.length - 1] - arr[0]) : 0);
  } else {
    const arr = allSorted.map((f) => Number(f.t));
    durationBySubject.set('', arr.length >= 2 ? Math.max(0, arr[arr.length - 1] - arr[0]) : 0);
  }
  let durationSec = 0;
  for (const v of durationBySubject.values()) durationSec += v;
  const boundaryAbs = entries.filter((e) => e.kind === 'boundary').map((e) => e.boundary.absStartErrorMs).sort((a, b) => a - b);
  const summary = {
    predictions: match.counts.predictions,
    labels: match.counts.labels,
    TP, FP, FN,
    boundaryErrors,
    totalErrors: FP + FN + boundaryErrors,
    micro: { precision: round(precision), recall: round(recall), f1: round(f1Of(precision, recall)) },
    durationSec: round(durationSec, 2),
    falseAlarmsPerMinute: round(ratio(FP, durationSec / 60), 3),
    boundaryStartAbsMs: {
      mean: boundaryAbs.length ? round(mean(boundaryAbs), 1) : 0,
      p95: boundaryAbs.length ? round(quantileSorted(boundaryAbs, 0.95), 1) : 0,
      max: boundaryAbs.length ? round(boundaryAbs[boundaryAbs.length - 1], 1) : 0,
    },
    errorsWithRepro: entries.filter((e) => e.repro).length,
    reproOmitted,
  };
  // ---- 画像 ----
  const subjectKeys = new Set();
  for (const l of labels) if (l.subject != null) subjectKeys.add(String(l.subject));
  for (const p of preds) if (p.subject != null) subjectKeys.add(String(p.subject));
  for (const e of entries) if (e.subject != null) subjectKeys.add(String(e.subject));
  if (!subjectKeys.size && hasFrameSubjects) for (const f of framesAll) if (f.subject != null && f.subject !== '') subjectKeys.add(String(f.subject));
  const bySubject = [...subjectKeys].sort().map((subject) => {
    const ls = labels.filter((l) => l.subject != null && String(l.subject) === subject);
    const ps = preds.filter((p) => p.subject != null && String(p.subject) === subject);
    const ms = match.matches.filter((m) => String(m.label.subject ?? m.pred.subject ?? '') === subject);
    const fps = match.falsePositives.filter((p) => p.subject != null && String(p.subject) === subject);
    const fns = match.falseNegatives.filter((l) => l.subject != null && String(l.subject) === subject);
    const bes = entries.filter((e) => e.kind === 'boundary' && e.subject === subject);
    const p = ratio(ms.length, ms.length + fps.length);
    const r = ratio(ms.length, ms.length + fns.length);
    const startErrs = ms.map((m) => Math.abs((Number(m.pred.tStart) - Number(m.label.tStart)) * 1000));
    return {
      subject, labels: ls.length, predictions: ps.length, TP: ms.length, FP: fps.length, FN: fns.length,
      boundaryErrors: bes.length, totalErrors: fps.length + fns.length + bes.length,
      microF1: round(f1Of(p, r)),
      avgAbsStartErrorMs: startErrs.length ? round(mean(startErrs), 1) : 0,
    };
  });
  const auKeys = new Set();
  for (const l of labels) auKeys.add(l.au);
  for (const p of preds) auKeys.add(p.au);
  const byAU = [...auKeys].sort().map((au) => {
    const ls = labels.filter((l) => l.au === au);
    const ps = preds.filter((p) => p.au === au);
    const ms = match.matches.filter((m) => m.label.au === au);
    const fps = match.falsePositives.filter((p) => p.au === au);
    const fns = match.falseNegatives.filter((l) => l.au === au);
    const bes = entries.filter((e) => e.kind === 'boundary' && e.au === au);
    const startErrs = ms.map((m) => Math.abs((Number(m.pred.tStart) - Number(m.label.tStart)) * 1000));
    return {
      au, labels: ls.length, predictions: ps.length, TP: ms.length, FP: fps.length, FN: fns.length, boundaryErrors: bes.length,
      fnRate: ls.length ? round(fns.length / ls.length) : null,
      fpRate: ps.length ? round(fps.length / ps.length) : null,
      avgAbsStartErrorMs: startErrs.length ? round(mean(startErrs), 1) : 0,
      categories: entries.filter((e) => e.au === au).reduce((acc, e) => { acc[e.category] = (acc[e.category] || 0) + 1; return acc; }, {}),
    };
  });
  const byEmotion = [];
  const emoLabels = labels.filter((l) => l.emotion);
  if (emoLabels.length) {
    const emoKeys = [...new Set(emoLabels.map((l) => l.emotion))].sort();
    for (const emo of emoKeys) {
      const ls = emoLabels.filter((l) => l.emotion === emo);
      const fnCount = match.falseNegatives.filter((l) => l.emotion === emo).length;
      const tpCount = match.matches.filter((m) => m.label.emotion === emo).length;
      byEmotion.push({ emotion: emo, labels: ls.length, TP: tpCount, FN: fnCount, missRate: ls.length ? round(fnCount / ls.length) : null });
    }
  }
  const byEventType = [...new Set(preds.map((p) => p.type || 'unknown'))].sort().map((type) => {
    const ps = preds.filter((p) => (p.type || 'unknown') === type);
    const fps = match.falsePositives.filter((p) => (p.type || 'unknown') === type);
    const bes = entries.filter((e) => e.kind === 'boundary' && e.actual && e.actual.type === type);
    return { type, predictions: ps.length, FP: fps.length, boundaryErrors: bes.length, errorCount: fps.length + bes.length };
  });
  const countBy = (bucketFn) => {
    const counts = {};
    for (const e of entries) { const b = bucketFn(e); counts[b] = (counts[b] || 0) + 1; }
    return Object.keys(counts).sort().map((bucket) => ({ bucket, errors: counts[bucket] }));
  };
  const profiles = {
    bySubject,
    byAU,
    byEmotion,
    byEventType,
    byQuality: countBy((e) => bucketQuality(e.window?.meanQuality)),
    byHeadPose: countBy((e) => bucketHead(e.window?.maxHeadAngleDeg)),
    byFps: countBy((e) => bucketFps(e.window?.fps, C.lowFps)),
    byDuration: countBy((e) => bucketDuration(e.durationSec)),
    byCategory: Object.entries(entries.reduce((acc, e) => { acc[e.category] = (acc[e.category] || 0) + 1; return acc; }, {}))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([category, count]) => ({ category, count })),
    byKind: { FP, FN, boundary: boundaryErrors },
  };
  const worstSubjects = bySubject.slice()
    .sort((a, b) => (b.totalErrors - a.totalErrors) || (b.FN - a.FN) || (b.FP - a.FP) || a.subject.localeCompare(b.subject))
    .slice(0, C.topK)
    .map((s, i) => ({ rank: i + 1, ...s }));
  const worstEvents = entries.slice(0, C.topK).map((e, i) => ({
    rank: i + 1, id: e.id, kind: e.kind, category: e.category, severity: e.severity,
    subject: e.subject, au: e.au, emotion: e.emotion, tStart: e.expected?.tStart ?? e.actual?.tStart ?? null,
    durationSec: e.durationSec,
  }));
  return {
    schema: 'microx-error-report',
    version: 1,
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    tool: 'scripts/error_report.mjs',
    source: input?.source && typeof input.source === 'object' ? input.source : null,
    config: {
      toleranceSec: C.toleranceSec, windowPadSec: C.windowPadSec, maxWindowFrames: C.maxWindowFrames, maxRepro: C.maxRepro,
      topK: C.topK, boundaryStartMs: C.boundaryStartMs, boundaryEndMs: C.boundaryEndMs, lowFps: C.lowFps,
      minQuality: C.minQuality, minStability: C.minStability, maxHeadAngleDeg: C.maxHeadAngleDeg, blinkLevel: C.blinkLevel,
      sensitivity: C.sensitivity,
    },
    reproConfig,
    summary,
    profiles,
    topK: { worstSubjects, worstEvents },
    errors: entries,
    warnings,
    noAccuracyClaim: true,
    caveat: '错误画像与分类标签为确定性启发式（基于窗口帧统计与阈值），不是根因证明；合成夹具仅验证能定位人为注入的漏检/误检/边界偏移并生成最小复现，不代表真实数据分布、真实准确率或诊断结论；真实错误分析与阈值需合规多受试者标注数据（ACC-02）。',
    note: '错误条目按严重度降序（FN > FP > 边界偏移；同类型按峰值或边界偏移绝对值）编号并截取前 --max-repro 条生成最小复现窗口；可用 buildMinimalRepro/repro 窗口离线回放为回归夹具。',
  };
}
