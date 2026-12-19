/**
 * state.js — 应用状态工厂与重置入口（CODE-02）
 *
 * 把原先散落在 main.js 的 100+ 字段全局 state 收拢为集中定义：
 *  - createMetrics / createStats：派生指标与统计的初始值（单一来源）
 *  - HeadHistory：头部姿态环形缓冲（PERF-17）
 *  - resetSessionRuntime(state)：一次清空所有“属于当前会话/时间基”的数组、对象与标量；
 *    时钟字段（sessionStart 等）由 main.js 的 resetAnalysisData 负责，以保持暂停/重置语义。
 * 这样新增会话级字段时只需改这一处，避免再出现 P0-01/P0-02 式遗漏。
 */
import { EMOTIONS } from './psych.js';
import { MicroDetector } from './detector.js';
import { RawFrameStore } from './raw-store.js';

/** 内存/导出上限：超过后置位 truncated，避免静默截断 */
export const LIMITS = Object.freeze({
  events: 300,
  rawFrames: 30000,
  snapshots: 18,
  curve: 600,
  // 与事件缓存上限一致（PERF-09）：每条被保留的事件都有对应卡片
  chips: 300,
});

export const DEFAULT_TRUNCATED = () => ({ events: false, rawFrames: false, snapshots: false, curve: false });

export function createMetrics() {
  return {
    stress: 0, arousal: 0, load: 0, mask: 0, leak: 0,
    congruence: 100, incongruence: 0, blinkRate: 0, gazeAversion: 0,
  };
}

export function createStats() {
  return {
    dt: 0, frames: 0, events: 0, micro: 0, subtle: 0, artifacts: 0,
    artifactCounts: { blink: 0, motion: 0, quality: 0, oral: 0 },
    emotionCounts: {}, stressSum: 0, leakSum: 0, congSum: 0, maxLeak: 0,
  };
}

/** 头部姿态历史：固定容量列式环形缓冲（Float64/Float32），避免每帧创建对象 + shift 搬移 */
const HEAD_HISTORY_CAP = 128;
export class HeadHistory {
  constructor() { this.reset(); }
  reset() {
    this.t = new Float64Array(HEAD_HISTORY_CAP);
    this.yaw = new Float32Array(HEAD_HISTORY_CAP);
    this.pitch = new Float32Array(HEAD_HISTORY_CAP);
    this.start = 0;
    this.size = 0;
  }
  get length() { return this.size; }
  push(t, yaw, pitch) {
    let pos;
    if (this.size === HEAD_HISTORY_CAP) {
      pos = this.start;
      this.start = (this.start + 1) % HEAD_HISTORY_CAP;
    } else {
      pos = (this.start + this.size) % HEAD_HISTORY_CAP;
      this.size += 1;
    }
    this.t[pos] = t;
    this.yaw[pos] = yaw;
    this.pitch[pos] = pitch;
  }
  /** 丢弃早于 now-1.6s 的记录，并返回 yaw/pitch 标准化运动量（0-1） */
  motion(now) {
    while (this.size > 0 && this.t[this.start] < now - 1.6) {
      this.start = (this.start + 1) % HEAD_HISTORY_CAP;
      this.size -= 1;
    }
    if (this.size <= 5) return 0;
    let my = 0;
    let mp = 0;
    for (let i = 0; i < this.size; i++) {
      const idx = (this.start + i) % HEAD_HISTORY_CAP;
      my += this.yaw[idx];
      mp += this.pitch[idx];
    }
    my /= this.size;
    mp /= this.size;
    let vy = 0;
    let vp = 0;
    for (let i = 0; i < this.size; i++) {
      const idx = (this.start + i) % HEAD_HISTORY_CAP;
      vy += (this.yaw[idx] - my) ** 2;
      vp += (this.pitch[idx] - mp) ** 2;
    }
    const stdYaw = Math.sqrt(vy / this.size);
    const stdPitch = Math.sqrt(vp / this.size);
    return clamp01Local(stdYaw / 9 + stdPitch / 7);
  }
}

const clamp01Local = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 创建全局 state 初始值。字段按用途分组：
 *  media/engine、calibration/probe、session clock、frame、detector/events、metrics/stats、demo。
 */
export function createAppState() {
  return {
    // engine & media
    engine: null,
    enginePromise: null,
    engineError: null,
    stream: null,
    mode: 'idle', // idle | live | demo
    running: false,
    paused: false,
    busy: false,
    sessionToken: 0,
    raf: 0,
    lastTick: 0,
    lastVideoTime: -1,
    fps: 0,
    fpsFrames: 0,
    fpsAt: 0,
    capture: null,
    lowFpsTimer: 0,
    inferenceError: false,
    inferenceErrorShown: false,
    mirror: true,
    facingMode: 'user',
    sensitivity: 1,
    pauseAt: 0,
    hiddenAt: 0,
    truncated: DEFAULT_TRUNCATED(),

    // calibration / probe / raw frames
    calibration: null,
    calib: { active: false, start: 0, duration: 8, samples: [], tick: 0 },
    probe: { active: false, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0 },
    rawFrames: new RawFrameStore(LIMITS.rawFrames),

    // session clock / timers
    sessionStart: 0,
    stopAt: 0,
    lastIngestAt: 0,
    lastNoFaceRawAt: -1,
    lastRender: 0,
    lastCurveAt: 0,
    lastCurveDraw: 0,
    lastSurfaceDecode: -1,
    lastThumbAt: 0,
    lastEventAt: 0,
    missingSince: 0,
    noFaceHandled: false,
    faceSeen: false,
    frameCount: 0,
    faceCount: 0,
    maxFaceCount: 0,
    bystanderWarned: false,
    droppedFrames: 0,
    latencySamples: [],
    annotations: {},
    gazeBaseline: { x: 0, y: 0 },
    clipClips: new Map(),

    // frame
    frameAU: {},
    asym: {},
    gaze: { x: 0, y: 0 },
    head: { yaw: 0, pitch: 0, roll: 0 },
    quality: 1,
    imgQuality: null,
    lastImgQualityAt: -1,
    lastQualityWarnAt: -99,
    stability: 1,
    headMotion: 0,
    headHistory: new HeadHistory(),
    surfaceAU: {},
    surfaceAsym: {},
    surfaceInit: false,
    surfaceDecoded: null,
    liveDecode: null,
    liveScores: new Array(EMOTIONS.length).fill(0),
    inner: new Array(EMOTIONS.length).fill(0),
    liveActs: {},
    auPeak: {},

    // detector & events
    detector: new MicroDetector(),
    events: [],
    pendingGroups: [],
    nextGroupId: 1,
    nextEventId: 1,
    markers: [],
    snapshots: [],
    thumbEpoch: 0,
    reading: null,
    leakAU: {},
    leakEmotion: null,
    leakStrength: 0,

    metrics: createMetrics(),
    curve: [],
    stats: createStats(),

    // storage / replay / presets（EXT-A / EXT-E-05）
    profileId: 'default',
    preset: 'balanced',
    temporalMode: 'rule',
    replay: { active: false, playing: false, frames: [], idx: 0, timer: 0, speed: 1, title: '' },

    // demo
    demoSource: null,
    demoTimer: 0,
  };
}

/**
 * 统一重置入口：清空所有带时间戳/属于当前会话的运行时数据（不动 DOM、不动时钟、不改 mode）。
 * main.js 的 resetAnalysisData 在调用本函数后再重置 sessionStart 等时钟字段并刷新 UI。
 */
export function resetSessionRuntime(state) {
  state.events = [];
  state.markers = [];
  state.pendingGroups = [];
  state.thumbEpoch = (state.thumbEpoch || 0) + 1;
  state.snapshots = [];
  state.curve = [];
  state.rawFrames.clear();
  state.nextEventId = 1;
  state.nextGroupId = 1;
  state.inner = new Array(EMOTIONS.length).fill(0);
  state.reading = null;
  state.leakAU = {};
  state.leakEmotion = null;
  state.leakStrength = 0;
  state.surfaceAU = {};
  state.surfaceAsym = {};
  state.surfaceInit = false;
  state.surfaceDecoded = null;
  state.liveDecode = null;
  state.liveScores = new Array(EMOTIONS.length).fill(0);
  state.liveActs = {};
  state.auPeak = {};
  state.frameAU = {};
  state.asym = {};
  state.latencySamples = [];
  state.annotations = {};
  state.faceCount = 0;
  state.maxFaceCount = 0;
  state.bystanderWarned = false;
  state.droppedFrames = 0;
  for (const blob of state.clipClips?.values?.() || []) { void blob; }
  state.clipClips = new Map();
  state.gaze = { x: 0, y: 0 };
  state.head = { yaw: 0, pitch: 0, roll: 0 };
  state.quality = 1;
  state.imgQuality = null;
  state.lastImgQualityAt = -1;
  state.stability = 1;
  state.headMotion = 0;
  state.headHistory.reset();
  state.metrics = createMetrics();
  state.stats = createStats();
  state.truncated = DEFAULT_TRUNCATED();
}
