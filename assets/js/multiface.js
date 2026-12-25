/**
 * multiface.js — 多人脸独立分析（EXT-A-01）
 *
 * 纯算法模块（无 DOM，可在 Node / 浏览器 / Worker 中运行）：
 *  - 稳定 ID 跟踪：按人脸中心距离 + 脸宽做贪心最近匹配，离开后 TTL 内回来保持同一 ID；
 *  - 每张脸独立拥有 MicroDetector、前置门控（gating）与自适应基线，互不共享事件/阈值状态；
 *  - 每张脸独立计算 AU → 门控 → 检测器事件 → 情绪解码 → 泄漏/压力/唤醒/负荷 → 判读；
 *  - 最多 maxFaces 张脸（默认 5），超出时丢弃最小人脸并计数，不串到已跟踪的人脸。
 *
 * 说明：本模块的基线是每张脸自己的自适应基线；全局个体校准（8 秒中性采样）只属于
 * 当前选定的分析主体，不会套用到其他同框者，避免把一个人的中性基线污染给另一个人。
 */

import { computeAU, AU_KEYS } from './au.js';
import { applyPreGate, createGateState } from './gating.js';
import { MicroDetector } from './detector.js';
import {
  decodeEmotions, buildReading, computeStress, computeArousal, computeLoad,
  incongruenceBetween,
} from './psych.js';
import { faceBox } from './subject.js';
import { calibrateReadingConfidence } from './reliability.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const MULTIFACE_LIMITS = Object.freeze({
  maxFaces: 5,
  ttlMs: 15000,
  matchAbsDist: 0.35,
  matchRelDist: 1.25,
  maxEventsPerTrack: 80,
  // 批次 85（第八十五批）：默认全局最优匈牙利匹配（可传 matchAlgorithm:'greedy' 回退贪心用于对照评估）
  matchAlgorithm: 'hungarian',
});

/**
 * 匈牙利算法（最小代价完美匹配；方形矩阵，O(n^3)）。
 * 仅用于多人脸关联（n = 当前人脸数 + 已有轨道数 ≤ 约 20），返回每行分配的列下标。
 */
function hungarianMinCost(cost) {
  const n = cost.length;
  if (!n) return [];
  const m = cost[0].length;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1);
  const way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(Infinity);
    const used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const ans = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) ans[p[j] - 1] = j - 1;
  return ans;
}

function round4(v) { return Number((Number(v) || 0).toFixed(4)); }

function cloneAU(au) {
  const out = Object.create(null);
  for (const k of AU_KEYS) out[k] = round4(au?.[k] || 0);
  return out;
}

function baselineSnapshot(detector) {
  const out = {};
  for (const k of AU_KEYS) {
    const base = detector?.state?.[k]?.base;
    // 自适应基线在短暂下冲时可能略低于 0；AU 强度物理范围为 0–1，快照按 0–1 夹取（导出/schema 保持同一口径）
    out[k] = round4(clamp01(Number.isFinite(base) ? base : 0));
  }
  return out;
}

function bboxOf(face) {
  const b = face?.bbox;
  if (b && Number.isFinite(b.minX) && Number.isFinite(b.minY) && Number.isFinite(b.maxX) && Number.isFinite(b.maxY)) {
    const w = Number.isFinite(b.w) ? Math.max(0, b.w) : Math.max(0, b.maxX - b.minX);
    const h = Number.isFinite(b.h) ? Math.max(0, b.h) : Math.max(0, b.maxY - b.minY);
    return {
      minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY,
      w, h,
      area: Math.max(0, Number.isFinite(b.area) ? b.area : w * h),
      cx: Number.isFinite(b.cx) ? b.cx : (b.minX + b.maxX) / 2,
      cy: Number.isFinite(b.cy) ? b.cy : (b.minY + b.maxY) / 2,
    };
  }
  const box = faceBox(face?.landmarks || []);
  return box;
}

/** 创建单条人脸轨道；每轨道一个检测器与一个门控状态（独立基线/事件） */
export function createFaceTrack(id, now, opts = {}) {
  const detector = new MicroDetector({
    sensitivity: opts.sensitivity ?? 1,
    temporalMode: opts.temporalMode === 'model' ? 'model' : 'rule',
  });
  return {
    id,
    label: id,
    num: Number(String(id).replace(/\D/g, '')) || 0,
    firstSeen: now,
    lastSeen: now,
    visible: true,
    missedFrames: 0,
    detector,
    gate: createGateState(),
    bbox: null,
    landmarks: null,
    excluded: false,
    au: Object.create(null),
    gatedAU: Object.create(null),
    auEff: Object.create(null),
    asym: Object.create(null),
    gaze: { x: 0, y: 0 },
    head: { yaw: 0, pitch: 0, roll: 0 },
    eyesClosed: 0,
    quality: 1,
    stability: 1,
    decode: decodeEmotions({}),
    surfaceAU: Object.create(null),
    surfaceAsym: Object.create(null),
    surfaceInit: false,
    surfaceDecoded: null,
    lastSurfaceDecodeAt: -1,
    reading: null,
    leak: 0,
    leakStrength: 0,
    incongruence: 0,
    liveActs: Object.create(null),
    gateInfo: null,
    metrics: {
      stress: 0, arousal: 0, load: 0, leak: 0, blinkRate: 0, gazeAversion: 0, headMotion: 0,
      congruence: 100, incongruence: 0, mask: 0,
    },
    baselineAU: baselineSnapshot(detector),
    events: [],
    eventCount: 0,
    microCount: 0,
    subtleCount: 0,
    artifactCount: 0,
    stats: {
      frames: 0, dt: 0, artifacts: 0,
      artifactCounts: { blink: 0, motion: 0, quality: 0, oral: 0 },
      stressSum: 0, leakSum: 0, congSum: 0, maxLeak: 0,
    },
    emotionCounts: {},
    nextEventId: 1,
    lastEventAt: -1,
    lastReadingAt: -1,
    newEvents: [],
    newArtifacts: [],
  };
}

export class MultiFaceAnalyzer {
  constructor(opts = {}) {
    this.maxFaces = clamp(Math.round(opts.maxFaces || MULTIFACE_LIMITS.maxFaces), 1, 5);
    this.ttlMs = Math.max(500, Number(opts.ttlMs) || MULTIFACE_LIMITS.ttlMs);
    this.sensitivity = Number.isFinite(opts.sensitivity) ? opts.sensitivity : 1;
    this.temporalMode = opts.temporalMode === 'model' ? 'model' : 'rule';
    // 批次 85：默认匈牙利全局匹配；显式 'greedy' 仅用于对照评估/旧行为诊断
    this.matchAlgorithm = opts.matchAlgorithm === 'greedy' ? 'greedy' : MULTIFACE_LIMITS.matchAlgorithm;
    this.tracks = new Map();
    this.nextTrackNum = 1;
    this.dropped = 0;
    this.lastNow = 0;
    this.confidenceCalibration = null;
  }

  /** ACC-11 / EXT-B-05：注入可选的置信度校准（仅 platt.calibrated=true 时生效），不影响检测/门控/基线 */
  setConfidenceCalibration(calib) {
    this.confidenceCalibration = calib && calib.platt?.calibrated === true ? calib : null;
  }

  reset() {
    this.tracks.clear();
    this.nextTrackNum = 1;
    this.dropped = 0;
    this.lastNow = 0;
  }

  /**
   * 切换摄像头/画面来源时清除轨道但保留编号递增，避免同一会话内新轨道复用旧 faceId。
   * （会话级重置用 reset() 一并重置编号。）
   */
  clearTracks() {
    this.tracks.clear();
    this.lastNow = 0;
  }

  /**
   * 暂停/恢复或页面重新可见后：保留轨道 ID、历史和累计统计，
   * 但重置每张脸的检测器/门控/表层基线/当前判读，避免跨时间间隙的事件串线。
   */
  resetStreams() {
    for (const track of this.tracks.values()) {
      track.detector.reset();
      track.gate = createGateState();
      track._headMotion = 0;
      track.surfaceInit = false;
      track.surfaceDecoded = null;
      track.lastSurfaceDecodeAt = -1;
      track.reading = null;
      track.leak = 0;
      track.leakStrength = 0;
      track.incongruence = 0;
      track.liveActs = Object.create(null);
      track.gateInfo = null;
      track.newEvents = [];
      track.newArtifacts = [];
      track.decode = decodeEmotions({});
      track.metrics = {
        stress: 0, arousal: 0, load: 0, leak: 0, blinkRate: 0, gazeAversion: 0, headMotion: 0,
        congruence: 100, incongruence: 0, mask: 0,
      };
    }
  }

  /** 当前保留的轨道（含 TTL 内暂时离开的轨道，visible=false） */
  list() {
    return [...this.tracks.values()].sort((a, b) => a.num - b.num);
  }

  activeCount() {
    let n = 0;
    for (const t of this.tracks.values()) if (t.visible && !t.excluded) n += 1;
    return n;
  }

  /**
   * 暂停/恢复某张脸的分析（仅分析明确同意者；被暂停的跟踪仍保留 ID/TTL，
   * 但不再运行检测器、不产生事件与判读，恢复后以全新自适应基线开始）。
   */
  setExcluded(id, excluded = true) {
    const track = this.tracks.get(id);
    if (!track) return false;
    const next = !!excluded;
    if (track.excluded === next) return true;
    track.excluded = next;
    track.detector.reset();
    track.gate = createGateState();
    track._headMotion = 0;
    track.newEvents = [];
    track.newArtifacts = [];
    track.reading = null;
    track.leak = 0;
    track.leakStrength = 0;
    track.incongruence = 0;
    track.liveActs = Object.create(null);
    track.gateInfo = null;
    track.surfaceInit = false;
    track.surfaceAU = Object.create(null);
    track.surfaceAsym = Object.create(null);
    track.surfaceDecoded = null;
    track.lastSurfaceDecodeAt = -1;
    track.decode = decodeEmotions({});
    track.metrics = {
      stress: 0, arousal: 0, load: 0, leak: 0, blinkRate: 0, gazeAversion: 0, headMotion: 0,
      congruence: 100, incongruence: 0, mask: 0,
    };
    if (next) {
      track.au = Object.create(null);
      track.gatedAU = Object.create(null);
      track.auEff = Object.create(null);
      track.asym = {};
      track.eyesClosed = 0;
    }
    return true;
  }

  _expire(now) {
    // ttlMs 以毫秒配置，轨道时间 now 为秒
    const ttlSec = this.ttlMs / 1000;
    for (const [id, track] of this.tracks) {
      if (!track.visible && now - track.lastSeen > ttlSec) this.tracks.delete(id);
    }
  }

  /**
   * 关联当前检测到的人脸与已有轨道（批次 85：默认匈牙利全局最小代价匹配；可回退贪心最近匹配）。
   * 代价 = 相对位移 + 0.4 × 绝对位移（与贪心同口径），门控（绝对/相对距离与尺寸比）不变；
   * 未匹配代价 10（大于任意允许边代价），因此优先最大化匹配数再最小化总代价。
   * 返回每个检测人脸对应的 trackId 数组（被丢弃的人脸为 null）。
   */
  _associate(faces, boxes, now) {
    const ttlSec = this.ttlMs / 1000;
    const existing = [...this.tracks.values()].filter((t) => now - t.lastSeen <= ttlSec || t.visible);
    const fCount = faces.length;
    const tCount = existing.length;
    const allowed = new Map();
    for (let fi = 0; fi < fCount; fi++) {
      const fb = boxes[fi];
      if (!fb) continue;
      for (let ti = 0; ti < tCount; ti++) {
        const tb = existing[ti].bbox;
        if (!tb) continue;
        const abs = Math.hypot(fb.cx - tb.cx, fb.cy - tb.cy);
        const rel = abs / Math.max(0.06, Math.max(fb.w, tb.w));
        // 大小差异过大（例如近处的人 vs 远处背景）降低误配概率
        const sizeRatio = Math.max(fb.w, 0.02) / Math.max(tb.w, 0.02);
        const sizeOk = sizeRatio >= 0.45 && sizeRatio <= 2.2;
        if (abs <= MULTIFACE_LIMITS.matchAbsDist && rel <= MULTIFACE_LIMITS.matchRelDist && sizeOk) {
          allowed.set(`${fi}:${ti}`, rel + abs * 0.4);
        }
      }
    }

    const faceToTrack = new Array(fCount).fill(null);
    if (this.matchAlgorithm === 'greedy') {
      const pairs = [];
      for (const [k, cost] of allowed) {
        const [fi, ti] = k.split(':').map(Number);
        pairs.push({ fi, ti, cost });
      }
      pairs.sort((a, b) => a.cost - b.cost || a.fi - b.fi || a.ti - b.ti);
      const usedFaces = new Set();
      const usedTracks = new Set();
      for (const p of pairs) {
        if (usedFaces.has(p.fi) || usedTracks.has(p.ti)) continue;
        usedFaces.add(p.fi);
        usedTracks.add(p.ti);
        faceToTrack[p.fi] = existing[p.ti].id;
      }
    } else if (fCount > 0 && tCount > 0) {
      const n = fCount + tCount;
      const BIG = 1e6;
      const UNMATCHED = 10;
      const cost = Array.from({ length: n }, () => new Array(n).fill(BIG));
      for (let fi = 0; fi < fCount; fi++) {
        cost[fi][tCount + fi] = UNMATCHED; // 人脸未匹配（自己的虚拟列）
        for (let ti = 0; ti < tCount; ti++) {
          const c = allowed.get(`${fi}:${ti}`);
          if (c != null) cost[fi][ti] = c;
        }
      }
      for (let ti = 0; ti < tCount; ti++) {
        cost[fCount + ti][ti] = 0; // 轨道未匹配（虚拟行）
        for (let k = 0; k < fCount; k++) cost[fCount + ti][tCount + k] = 0;
      }
      const assignment = hungarianMinCost(cost);
      for (let fi = 0; fi < fCount; fi++) {
        const j = assignment[fi];
        if (j != null && j >= 0 && j < tCount && allowed.has(`${fi}:${j}`)) faceToTrack[fi] = existing[j].id;
      }
    }

    // 新轨道：按人脸面积从大到小分配剩余名额；超过 maxFaces 的人脸丢弃并计数
    const unmatched = [];
    for (let fi = 0; fi < faces.length; fi++) if (faceToTrack[fi] == null) unmatched.push(fi);
    unmatched.sort((a, b) => boxes[b].area - boxes[a].area);
    for (const fi of unmatched) {
      if (this.tracks.size >= this.maxFaces) {
        this.dropped += 1;
        faceToTrack[fi] = null;
        continue;
      }
      const id = `F${this.nextTrackNum++}`;
      const track = createFaceTrack(id, now, { sensitivity: this.sensitivity, temporalMode: this.temporalMode });
      this.tracks.set(id, track);
      faceToTrack[fi] = id;
    }
    return faceToTrack;
  }

  _frameData(face, precomputed, faceIndex, opts) {
    if (precomputed && precomputed[faceIndex]) return precomputed[faceIndex];
    if (face?.frame) return face.frame;
    const width = opts.width || face?.frameSize?.width || 1280;
    const height = opts.height || face?.frameSize?.height || 720;
    return computeAU(face?.landmarks, face?.blendshapes, face?.matrix, { width, height });
  }

  _processTrack(track, face, now, dt, data, opts) {
    const auRaw = data?.au || {};
    const asym = data?.asym || {};
    let quality = clamp01(data?.quality == null ? 1 : data.quality);
    // 像素级画质为整帧共享；按与单脸管线相同的 55/45 权重并入每条轨道自己的画质
    if (Number.isFinite(opts.imgQuality)) quality = clamp01(0.55 * quality + 0.45 * clamp01(opts.imgQuality));
    // 每张脸根据自身头姿变化估计稳定度；外部显式提供时优先
    let stability = Number.isFinite(data?.stability) ? clamp01(data.stability) : null;
    if (stability == null) {
      const yaw = data?.head?.yaw || 0, pitch = data?.head?.pitch || 0;
      const prevYaw = track.head?.yaw || 0, prevPitch = track.head?.pitch || 0;
      const delta = Math.hypot(yaw - prevYaw, pitch - prevPitch) / Math.max(0.05, dt);
      const smooth = track._headMotion || 0;
      track._headMotion = smooth + (clamp01(delta / 90) - smooth) * Math.min(1, dt * 4);
      stability = clamp01(1 - track._headMotion * 0.85) * clamp01(0.4 + quality * 0.6);
    }
    track.stability = stability;
    track.quality = quality;

    const eyesClosed = clamp01(data?.eyesClosed || 0);
    const gated = applyPreGate({ au: auRaw, eyesClosed }, track.gate, { dt, stability, quality });
    const auEff = gated.au;
    track.gateInfo = gated.gate || null;

    // 每条轨道拥有自己的慢速表层基线（tau=1.8s）与表层解码，用于该轨道的掩饰指数/判读
    if (!track.surfaceInit) {
      for (const k of AU_KEYS) track.surfaceAU[k] = auEff[k] || 0;
      for (const k of Object.keys(asym)) track.surfaceAsym[k] = asym[k] || 0;
      track.surfaceInit = true;
    }
    const surfA = 1 - Math.exp(-dt / 1.8);
    for (const k of AU_KEYS) {
      const v = auEff[k] || 0;
      track.surfaceAU[k] = (track.surfaceAU[k] || 0) + (v - (track.surfaceAU[k] || 0)) * surfA;
    }
    for (const k of Object.keys(asym)) {
      const v = asym[k] || 0;
      track.surfaceAsym[k] = (track.surfaceAsym[k] || 0) + (v - (track.surfaceAsym[k] || 0)) * surfA;
    }
    if (!track.surfaceDecoded || now - (track.lastSurfaceDecodeAt ?? -1) > 0.25) {
      track.surfaceDecoded = decodeEmotions(track.surfaceAU, track.surfaceAsym);
      track.lastSurfaceDecodeAt = now;
    }
    const surface = track.surfaceDecoded || decodeEmotions(auEff, asym);
    const decode = decodeEmotions(auEff, asym);

    const det = track.detector;
    const sensitivity = Number.isFinite(opts.sensitivity) ? opts.sensitivity : this.sensitivity;
    const temporalMode = opts.temporalMode === 'model' ? 'model' : (opts.temporalMode || this.temporalMode);
    if (det.sensitivity !== sensitivity) det.setSensitivity(sensitivity);
    if (det.temporalMode !== temporalMode) det.setTemporalMode(temporalMode);
    const res = det.push({
      t: now,
      au: auEff,
      sides: data?.sides || undefined,
      eyesClosed,
      stability,
      quality,
      gate: gated.gate,
      context: { metrics: track.metrics, asym },
    });

    const leakT = det.currentLeak(now);
    const blinkRate = det.blinkRate();
    const gaze = data?.gaze || { x: 0, y: 0 };
    const head = data?.head || { yaw: 0, pitch: 0, roll: 0 };
    const gx = Math.max(0, Math.abs(gaze.x || 0) - 0.12) / 0.35;
    const gy = Math.max(0, Math.abs(gaze.y || 0) - 0.12) / 0.3;
    const yawA = Math.max(0, Math.abs(head.yaw || 0) - 15) / 30;
    const gazeAversion = clamp01(Math.max(gx, gy, yawA));
    const headMotion = clamp01(track._headMotion || 0);
    const stressT = computeStress({ au: auEff, blinkRate, gazeAversion, headMotion, stability });
    const arousalT = computeArousal({ au: auEff, emotionMax: decode.max || 0, blinkRate });
    const loadT = computeLoad({ au: auEff, gazeAversion, headMotion });
    const prevM = track.metrics || {};
    const km = Math.min(1, dt * 5), kl = Math.min(1, dt * 8), ki = Math.min(1, dt * 3);
    const prevLeak = Number(prevM.leak) || 0;
    const leak = prevLeak + (leakT - prevLeak) * kl;
    const incongT = incongruenceBetween(decode, surface, clamp01(leak / 100));
    const prevInc = Number(prevM.incongruence) || 0;
    const incongruence = prevInc + (incongT - prevInc) * ki;
    const metrics = {
      stress: (Number(prevM.stress) || 0) + (stressT - (Number(prevM.stress) || 0)) * km,
      arousal: (Number(prevM.arousal) || 0) + (arousalT - (Number(prevM.arousal) || 0)) * km,
      load: (Number(prevM.load) || 0) + (loadT - (Number(prevM.load) || 0)) * km,
      leak,
      blinkRate,
      gazeAversion,
      headMotion,
      congruence: (1 - incongruence) * 100,
      incongruence,
      mask: incongruence * 100,
    };

    track.liveActs = Object.create(null);
    for (const lv of (res.live || [])) {
      track.liveActs[lv.au] = Math.max(track.liveActs[lv.au] || 0, lv.activation);
    }

    track.newEvents = [];
    track.newArtifacts = [];
    for (const ev of res.events || []) {
      if (ev.type === 'macro') continue;
      const artifact = ev.artifact || null;
      if (artifact) {
        track.stats = track.stats || { frames: 0, dt: 0, artifacts: 0, artifactCounts: { blink: 0, motion: 0, quality: 0, oral: 0 }, stressSum: 0, leakSum: 0, congSum: 0, maxLeak: 0 };
        track.stats.artifacts += 1;
        track.artifactCount = (track.artifactCount || 0) + 1;
        if (track.stats.artifactCounts[artifact] != null) track.stats.artifactCounts[artifact] += 1;
        track.newArtifacts.push(artifact);
        if (artifact === 'blink') continue;
      }
      const evIncong = incongruenceBetween(decode, surface, clamp01(ev.activation || 0));
      const out = {
        id: track.nextEventId++,
        trackId: track.id,
        au: ev.au,
        type: ev.type,
        artifact,
        tStart: ev.tStart,
        tEnd: ev.tEnd,
        peakT: ev.peakT ?? ev.tEnd,
        dur: ev.dur,
        activation: clamp01(ev.activation || 0),
        value: clamp01(ev.value ?? ev.peak ?? 0),
        peak: ev.value,
        interval: ev.interval || null,
        uncertain: !!ev.uncertain,
        modelScore: ev.modelScore ?? null,
        matchScore: ev.matchScore,
        jointCount: ev.jointCount,
        jointAus: ev.jointAus || [],
        sideOnly: !!ev.sideOnly,
        sideEvidence: ev.sideEvidence || null,
        quality: Number.isFinite(ev.quality) ? ev.quality : quality,
        metrics: ev.metrics ? { ...ev.metrics } : { ...metrics },
        asym: ev.asym ? { ...ev.asym } : null,
        surface,
        incongruence: evIncong,
        rows: decode.rows,
        emotion: decode.top,
        neutral: decode.neutral,
        emotionKey: decode.top?.key || 'neutral',
        emotionLabel: decode.neutral ? '未定' : decode.top?.label || '未定',
        emotionLabelEn: decode.neutral ? 'Undetermined' : decode.top?.labelEn || decode.top?.label || 'Undetermined',
        reading: null,
      };
      track.events.push(out);
      if (track.events.length > MULTIFACE_LIMITS.maxEventsPerTrack) track.events.shift();
      track.newEvents.push(out);
      track.eventCount += 1;
      if (!artifact) {
        if (ev.type === 'micro') track.microCount += 1;
        else if (ev.type === 'subtle') track.subtleCount += 1;
        if (!decode.neutral && decode.top?.key) {
          track.emotionCounts[decode.top.key] = (track.emotionCounts[decode.top.key] || 0) + 1;
        }
        track.lastEventAt = now;
      }
    }

    track.bbox = bboxOf(face);
    track.au = cloneAU(auRaw);
    track.gatedAU = cloneAU(auEff);
    track.auEff = auEff;
    track.asym = asym;
    track.gaze = gaze;
    track.head = head;
    track.eyesClosed = eyesClosed;
    track.decode = decode;
    track.surfaceDecoded = surface;
    track.leak = leak;
    track.leakStrength = clamp01(metrics.leak / 100);
    track.metrics = metrics;
    track.incongruence = incongruence;
    track.baselineAU = baselineSnapshot(det);

    track.stats.frames = (track.stats.frames || 0) + 1;
    track.stats.dt = (track.stats.dt || 0) + dt;
    track.stats.stressSum += metrics.stress * dt;
    track.stats.leakSum += metrics.leak * dt;
    track.stats.congSum += metrics.congruence * dt;
    track.stats.maxLeak = Math.max(track.stats.maxLeak || 0, metrics.leak);

    if (track.newEvents.length || !track.reading || now - (track.lastReadingAt ?? -1) > 0.45) {
      track.lastReadingAt = now;
      const peakStrength = track.newEvents.reduce((m, o) => Math.max(m, o.artifact ? 0 : o.activation), 0);
      const frameIncong = track.newEvents.length ? track.newEvents[0].incongruence : incongruence;
      track.reading = calibrateReadingConfidence(buildReading({
        leakAU: auEff,
        leakEmotion: decode,
        surfaceEmotion: surface,
        incongruence: frameIncong,
        leakStrength: Math.max(peakStrength, clamp01(metrics.leak / 100)),
        metrics,
        quality,
        stability,
      }), this.confidenceCalibration);
      for (const o of track.newEvents) {
        // 事件携带其触发时刻的独立判读（不借用其他脸的读数）；掩饰指数用事件自身的峰值
        const evReading = o.artifact ? track.reading : buildReading({
          leakAU: auEff,
          leakEmotion: decode,
          surfaceEmotion: surface,
          incongruence: o.incongruence,
          leakStrength: o.activation,
          metrics,
          quality: o.quality,
          stability,
        });
        o.reading = o.artifact ? evReading : calibrateReadingConfidence(evReading, this.confidenceCalibration);
      }
    }
    return { track, eventCount: track.newEvents.length };
  }

  /**
   * 用当前帧的人脸列表更新所有轨道。
   * @param {Array<{landmarks?:Array, blendshapes?:Array, matrix?:number[]|null, bbox?:Object, frame?:Object}>} faces
   * @param {number} now 会话时间（秒）
   * @param {{width?:number,height?:number,sensitivity?:number,temporalMode?:string,precomputed?:Object<number,Object>}} [opts]
   */
  update(faces, now, opts = {}) {
    const list = Array.isArray(faces) ? faces.filter(Boolean) : [];
    const t = Number.isFinite(now) ? now : 0;
    const dt = clamp(t - (this.lastNow || t), 0.001, 0.2);
    this.lastNow = t;
    if (!list.length) {
      for (const tr of this.tracks.values()) {
        tr.visible = false;
        tr.newEvents = [];
        tr.newArtifacts = [];
        tr.landmarks = null;
      }
      this._expire(t);
      return { tracks: this.list(), assignments: [], dropped: this.dropped, visibleCount: 0 };
    }

    const boxes = list.map((f) => f.bbox || bboxOf(f));
    this._expire(t);
    const ids = this._associate(list, boxes, t);
    const seen = new Set();
    for (let i = 0; i < list.length; i++) {
      const id = ids[i];
      if (!id) continue;
      const tr = this.tracks.get(id);
      if (!tr) continue;
      seen.add(id);
      const wasHidden = !tr.visible;
      tr.visible = true;
      tr.missedFrames = 0;
      if (tr.excluded) {
        tr.bbox = boxes[i];
        tr.newEvents = [];
        tr.newArtifacts = [];
        tr.leak = 0;
        tr.leakStrength = 0;
        tr.incongruence = 0;
        tr.reading = null;
        tr.decode = decodeEmotions({});
        tr.metrics = {
          stress: 0, arousal: 0, load: 0, leak: 0, blinkRate: 0, gazeAversion: 0, headMotion: 0,
          congruence: 100, incongruence: 0, mask: 0,
        };
        tr.lastSeen = t;
        continue;
      }
      // 暂时离开超过 1 秒后回来：保留轨道 ID 与历史统计，但重置门控/检测器避免跨时间事件串线
      if (wasHidden && t - tr.lastSeen > 1.0) {
        tr.detector.reset();
        tr.gate = createGateState();
        tr._headMotion = 0;
        tr.surfaceInit = false;
        tr.surfaceDecoded = null;
        tr.lastSurfaceDecodeAt = -1;
        tr.newEvents = [];
        tr.newArtifacts = [];
        tr.reading = null;
        tr.leak = 0;
        tr.leakStrength = 0;
        tr.incongruence = 0;
        tr.liveActs = Object.create(null);
        tr.metrics.leak = 0;
      }
      tr.lastSeen = t;
      tr.bbox = boxes[i];
      tr.landmarks = Array.isArray(list[i].landmarks) ? list[i].landmarks : null;
      const data = this._frameData(list[i], opts.precomputed, i, opts);
      this._processTrack(tr, list[i], t, dt, data, opts);
    }
    for (const tr of this.tracks.values()) {
      if (!seen.has(tr.id)) {
        tr.visible = false;
        tr.missedFrames += 1;
        tr.newEvents = [];
        tr.newArtifacts = [];
        tr.landmarks = null;
      }
    }
    this._expire(t);
    return { tracks: this.list(), assignments: ids, dropped: this.dropped, visibleCount: this.activeCount() };
  }
}

/**
 * 选出主读面板焦点轨道（不改变各轨道独立分析）：
 *  - 手动指定（manualId）且可见未排除 → 固定跟随该 trackId（跨越移动/继续跟踪）；
 *  - 否则保留 previousId（若仍可见未排除）；
 *  - 否则取当前可见未排除且包围盒面积最大的人脸。
 * 返回轨道对象或 null。
 */
export function selectPrimaryTrack(tracks, opts = {}) {
  const cands = (tracks || []).filter((t) => t && t.visible && !t.excluded && t.bbox);
  if (!cands.length) return null;
  if (opts.manual && opts.manualId) {
    const hit = cands.find((t) => t.id === opts.manualId);
    if (hit) return hit;
  }
  if (opts.previousId) {
    const prev = cands.find((t) => t.id === opts.previousId);
    if (prev) return prev;
  }
  let best = cands[0];
  for (let i = 1; i < cands.length; i++) {
    const a = cands[i].bbox.area || 0;
    const b = best.bbox.area || 0;
    if (a > b + 1e-12) best = cands[i];
  }
  return best;
}

/** 导出用轨道摘要（不含检测器对象与完整逐帧数据） */
export function summarizeMultiFace(tracks, opts = {}) {
  return {
    enabled: !!opts.enabled,
    maxFaces: opts.maxFaces || MULTIFACE_LIMITS.maxFaces,
    visibleCount: (tracks || []).filter((t) => t.visible && !t.excluded).length,
    trackCount: (tracks || []).length,
    droppedFaces: opts.dropped || 0,
    primaryTrackId: opts.primaryTrackId || null,
    note: 'Per-face independent detector, adaptive baseline, gate and reading; global 8s calibration is skipped in multi-face mode.',
    tracks: (tracks || []).map((t) => {
      const st = t.stats || {};
      const dur = Math.max(0, st.dt || 0);
      return {
        id: t.id,
        visible: !!t.visible,
        excluded: !!t.excluded,
        firstSeen: Number((t.firstSeen || 0).toFixed(2)),
        lastSeen: Number((t.lastSeen || 0).toFixed(2)),
        events: t.eventCount || 0,
        micro: t.microCount || 0,
        subtle: t.subtleCount || 0,
        artifacts: t.artifactCount || 0,
        artifactCounts: st.artifactCounts || { blink: 0, motion: 0, quality: 0, oral: 0 },
        emotion: t.decode?.neutral ? null : (t.decode?.top?.label || null),
        leak: Number((t.leak || 0).toFixed(1)),
        incongruence: Number((t.incongruence || 0).toFixed(3)),
        reading: t.reading?.title || null,
        baselineAU: t.baselineAU || {},
        frames: st.frames || 0,
        durationSec: Number(dur.toFixed(1)),
        avgStress: dur > 0.5 ? Number((st.stressSum / dur).toFixed(1)) : 0,
        avgLeak: dur > 0.5 ? Number((st.leakSum / dur).toFixed(1)) : 0,
        avgCongruence: dur > 0.5 ? Number((st.congSum / dur).toFixed(1)) : 100,
        maxLeak: Number((st.maxLeak || 0).toFixed(1)),
        emotionCounts: { ...(t.emotionCounts || {}) },
      };
    }),
  };
}
