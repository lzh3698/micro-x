/**
 * detector.js — 微表情事件检测
 *
 * 思路：
 *  1. 对每个触发型 AU 维护一条快速包络（fast）与一条慢速基线（base）。
 *  2. 当 fast − base 超过阈值时开启一次"偏移（excursion）"。
 *  3. 偏移回落或超时后结算：用「起落速度 + 持续时间 + 峰值」判定它是
 *     微表情（≤500ms）、细微表情（≤950ms）还是普通宏观表情。
 *  4. 眨眼、头部晃动、画面质量差会被标记为伪迹，避免污染统计。
 *
 * 该实现只依赖 AU 时间序列，因此也能在演示模式下用合成信号驱动。
 */

import { TRIGGER_AUS } from './au.js';
import { DETECTOR_CONFIG as CFG, COACTIVATION_PAIRS } from './config.js';
import { TemporalHMM } from './temporal.js';

// 数值钳制：NaN/非数值回退到下界，±Infinity 分别落到下/上界（不向事件/状态传播非有限值）
const clamp = (v, a, b) => {
  const x = Number(v);
  if (!Number.isFinite(x)) return Number.isNaN(x) ? a : (x > 0 ? b : a);
  return x < a ? a : x > b ? b : x;
};
const fin01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};

const EMPTY = () => ({
  base: null,
  trend: 0,
  noise: 0,
  noiseEma: 0,
  fast: null,
  active: false,
  start: 0,
  baseAtStart: 0,
  peak: 0,
  peakT: 0,
  peakFast: 0,
  lastAbove: 0,
  qualitySum: 0,
  frames: 0,
  oralSum: 0,
  oralFrames: 0,
  stabilitySum: 0,
  stabilityMin: 1,
  stabilityFrames: 0,
  peakMetrics: null,
  peakAsym: null,
  lastPeak: 0,
  lastEnd: -1,
  lastPeakT: 0,
  // ACC-05：滚动稳健噪声（静息残差环）与滑动 MAD
  actRing: null,
  rollIndex: 0,
  rollCount: 0,
  rollMad: 0,
  rollPoll: 0,
  // ACC-05：慢包络（多尺度）与 CUSUM 累积量
  slow: null,
  slowPeak: 0,
  cusum: 0,
  cusumPeak: 0,
});

// EXT-C-07：与说话/咀嚼/吞咽相关的口部 AU
const ORAL_AUS = new Set(['AU12', 'AU14', 'AU15', 'AU17', 'AU20', 'AU23', 'AU25', 'AU26']);
const oralSignal = (au) => clamp(((au.AU25 || 0) * 0.55 + (au.AU26 || 0) * 0.45) * 1.6, 0, 1);

/** ACC-05：微表情快升慢降模板的匹配分（0–1，仅作为证据输出，不直接改变事件类型） */
function templateMatchScore(onset, offset, riseRate) {
  const c01 = (v) => clamp(v, 0, 1);
  const riseScore = c01(1 - onset / 0.18) * 0.4;
  const fallScore = c01(1 - Math.abs(offset - 0.08) / 0.16) * 0.3;
  const rateScore = c01(riseRate / 6) * 0.3;
  return c01(riseScore + fallScore + rateScore);
}

// ACC-16：左右通道独立的检测（仅当调用方提供 frame.sides 时启用，保持旧输入/合成自检行为不变）
const PAIRED_SIDE_AUS = ['AU2', 'AU4', 'AU5', 'AU6', 'AU7', 'AU9', 'AU10', 'AU12', 'AU14', 'AU15', 'AU20', 'AU23'];
const MAIN_CHANNELS = TRIGGER_AUS.map((key) => ({ stateKey: key, baseKey: key, side: null }));
const SIDE_CHANNELS = [];
for (const key of PAIRED_SIDE_AUS) {
  if (!TRIGGER_AUS.includes(key)) continue;
  SIDE_CHANNELS.push({ stateKey: `${key}:L`, baseKey: key, side: 'left' });
  SIDE_CHANNELS.push({ stateKey: `${key}:R`, baseKey: key, side: 'right' });
}
const ALL_STATE_KEYS = [...TRIGGER_AUS, ...SIDE_CHANNELS.map((c) => c.stateKey)];
const baseKeyOf = (stateKey) => (stateKey.includes(':') ? stateKey.split(':')[0] : stateKey);

export class MicroDetector {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 1;
    this.temporalModel = opts.temporalModel || new TemporalHMM();
    this.temporalMode = opts.temporalMode || 'rule';
    // ACC-10：离线调优/消融开关（默认全部开启，运行时行为不变）
    const f = opts.features || {};
    this.features = {
      cusum: f.cusum !== false,
      multiscale: f.multiscale !== false,
      jointEvidence: f.jointEvidence !== false,
      singleWeakReject: f.singleWeakReject !== false,
      rollingNoise: f.rollingNoise !== false,
    };
    this.reset();
  }

  /** 切换时序判定模式：'rule' 规则（默认）或 'model' 轻量 HMM 打分 */
  setTemporalMode(mode) {
    this.temporalMode = mode === 'model' ? 'model' : 'rule';
  }

  setSensitivity(v) {
    this.sensitivity = clamp(Number(v) || 1, 0.4, 2.5);
  }

  /**
   * 应用个体中性基线。
   * @param {{au:Object<string,{median:number,mad:number}>}} cal
   */
  applyCalibration(cal) {
    if (!cal || !cal.au) return;
    this.calibration = cal;
    this._applyCalibrationState(cal);
    // ACC-15：校准后先预热 0.35s，让包络稳定，避免首帧偏差直接触发假事件
    this.warmupLeft = 0.35;
  }

  _applyCalibrationState(cal) {
    if (!cal || !cal.au) return;
    for (const stateKey of ALL_STATE_KEYS) {
      const key = baseKeyOf(stateKey);
      const c = cal.au[key];
      if (!c) continue;
      const s = this.state[stateKey];
      if (!s) continue;
      const median = Number.isFinite(c.median) ? c.median : 0;
      const mad = Number.isFinite(c.mad) ? c.mad : 0;
      s.base = median;
      s.fast = median;
      s.trend = 0;
      s.noise = mad;
      s.noiseEma = mad;
    }
  }

  get thresholds() {
    const s = this.sensitivity;
    const t = CFG.thresholds;
    return {
      start: Math.max(t.startMin, t.startScale / s),
      end: Math.max(t.endMin, t.endScale / s),
      minPeak: Math.max(t.minPeakFloor, t.minPeakScale / s),
      minDur: t.minDur,
      microDur: t.microDur,
      subtleDur: t.subtleDur,
    };
  }

  reset() {
    this.state = Object.create(null);
    for (const k of ALL_STATE_KEYS) this.state[k] = EMPTY();
    this.lastT = null;
    this.nextId = 1;
    this.blinkPhase = 'open';
    this.blinkClosedAt = 0;
    this.blinkTimes = [];
    this.lastLive = [];
    this.recentEvents = [];
    this.rejectedSingleWeak = 0;
    this.warmupLeft = 0.35;
    // REV-02：reset() 不再丢失个体校准；存在校准时自动重放，避免无脸/暂停/切换后基线被抹掉
    if (this.calibration) this._applyCalibrationState(this.calibration);
  }

  /** 眨眼检测：AU43 高 → 低 记一次 */
  _updateBlink(t, eyesClosed) {
    if (eyesClosed > 0.55 && this.blinkPhase === 'open') {
      this.blinkPhase = 'closed';
      this.blinkClosedAt = t;
    } else if (eyesClosed < 0.3 && this.blinkPhase === 'closed') {
      this.blinkPhase = 'open';
      const d = t - this.blinkClosedAt;
      if (d > 0.04 && d < 0.7) {
        this.blinkTimes.push(this.blinkClosedAt);
      }
    }
    while (this.blinkTimes.length && this.blinkTimes[0] < t - 60) this.blinkTimes.shift();
  }

  blinkRate() {
    const n = this.blinkTimes.length;
    if (n < 2) return 0;
    const span = Math.max(8, this.lastT - this.blinkTimes[0]);
    return (n / span) * 60;
  }

  nearBlink(t, tol = 0.22) {
    // REV-16：眨眼尚未重新睁开时不会进入 blinkTimes，需同时检查当前闭合区间，
    // 否则在闭眼期间就完成结算的短偏移会漏标 blink。
    if (this.blinkPhase === 'closed' && this.blinkClosedAt) {
      const d = t - this.blinkClosedAt;
      if (d >= -tol && d <= 0.5) return true;
    }
    for (let i = this.blinkTimes.length - 1; i >= 0; i--) {
      if (Math.abs(this.blinkTimes[i] - t) <= tol) return true;
      if (this.blinkTimes[i] < t - 2) break;
    }
    return false;
  }

  /**
   * 输入一帧。
   * @param {{
   *   t:number, au:Object<string, number>, eyesClosed?:number,
   *   stability?:number, quality?:number,
   *   context?: {metrics?:Object, asym?:Object}
   * }} frame
   * @returns {{
   *   events: Array<{
   *     id:number, au:string, activation:number, value:number,
   *     tStart:number, tEnd:number, dur:number, peakT:number,
   *     type:'micro'|'subtle'|'macro', artifact:'blink'|'quality'|'motion'|null,
   *     quality:number, metrics:Object|null, asym:Object|null
   *   }>,
   *   live: Array<{au:string, activation:number, dur:number, peak:number}>,
   *   maxActivation:number
   * }}
   */
  push(frame) {
    // 对抗输入防护（零静默错误契约）：非对象帧或非有限时间戳直接忽略，且不更新 lastT，避免坏帧毒化后续有效帧
    if (!frame || typeof frame !== 'object') return { events: [], live: [], maxActivation: 0 };
    const t = Number(frame.t);
    if (!Number.isFinite(t)) return { events: [], live: [], maxActivation: 0 };
    const au = frame.au && typeof frame.au === 'object' ? frame.au : {};
    const sides = frame.sides && typeof frame.sides === 'object' ? frame.sides : null;
    // 稳定性/画质非有限按 0（fail-closed：不会启动新偏移，已在途偏移会因低稳定度/低画质记伪迹）
    const stability = frame.stability == null ? 1 : fin01(frame.stability);
    const quality = frame.quality == null ? 1 : fin01(frame.quality);
    const eyesClosed = fin01(frame.eyesClosed == null ? 0 : frame.eyesClosed);
    const context = frame.context && typeof frame.context === 'object' ? frame.context : null;
    const gateCtx = frame.gate && typeof frame.gate === 'object' ? frame.gate : null;
    const oralGateLevel = gateCtx?.oralActive ? clamp(Number(gateCtx.oral) || 0, 0, 1) : 0;
    this._updateBlink(t, eyesClosed);

    if (this.lastT == null) {
      this._prime(t, au, sides);
      this.lastT = t;
      return { events: [], live: [], maxActivation: 0 };
    }

    let dt = t - this.lastT;
    this.lastT = t;
    if (!(dt > 0) || dt > CFG.dtResetSec) {
      // 掉帧 / 切后台：重置包络，避免错误事件
      this._prime(t, au, sides);
      this.warmupLeft = 0.35;
      return { events: [], live: [], maxActivation: 0 };
    }
    dt = clamp(dt, CFG.dtMin, CFG.dtMax);
    const warmingUp = (this.warmupLeft || 0) > 0;
    if (warmingUp) this.warmupLeft = Math.max(0, this.warmupLeft - dt);

    const th = this.thresholds;
    const events = [];
    const live = [];
    const sideEvents = [];
    let maxActivation = 0;
    const channels = sides ? MAIN_CHANNELS.concat(SIDE_CHANNELS) : MAIN_CHANNELS;

    for (const ch of channels) {
      const key = ch.stateKey;
      const baseKey = ch.baseKey;
      const isSide = !!ch.side;
      const s = this.state[key];
      // AU 强度消毒：非有限按 0、越界钳制到 [0,1]（与 computeAU 的 clamp01 语义一致，避免 Infinity 产生 Infinity riseRate/区间）
      const rawV = isSide ? (sides?.[baseKey]?.[ch.side] ?? au[baseKey] ?? 0) : (au[baseKey] ?? 0);
      const v = fin01(rawV);

      if (s.base == null) {
        s.base = v;
        s.trend = 0;
        s.fast = v;
        s.slow = v;
        continue;
      }

      // ALG-02：快速包络时间常数按实际帧间隔自适应（下限 30ms，上限 fastTau=65ms），
      // 避免 30fps 下 65ms 时间常数让 100ms 左右的短脉冲被明显削弱，同时 60fps 仍保持平滑。
      const tauBase = (CFG.tauByAu && CFG.tauByAu[baseKey]) || CFG.fastTau;
      const tauFast = Math.min(tauBase, Math.max(0.03, dt * (tauBase / CFG.fastTau)));
      const aFast = 1 - Math.exp(-dt / tauFast);
      s.fast += (v - s.fast) * aFast;

      // Holt 双指数平滑（level + trend）：缓慢的表情变化会被趋势项吸收，
      // 只有快于基线预测的突变才会产生激活，避免把"慢慢变大的微笑"误判成微表情。
      const pred = s.base + s.trend * dt;
      const err = v - pred;
      const aL = 1 - Math.exp(-dt / CFG.baseTau);
      const aT = 1 - Math.exp(-dt / CFG.trendTau);
      const prevBase = s.base;
      s.base = pred + aL * err;
      s.trend = (1 - aT) * s.trend + aT * ((s.base - prevBase) / Math.max(dt, 1e-3));
      s.trend = Math.max(-CFG.trendClamp, Math.min(CFG.trendClamp, s.trend));
      s.base = Math.max(-0.05, Math.min(1.05, s.base));

      // ACC-05：慢包络（多尺度）——捕捉上升较慢或持续时间较长的低幅变化
      const tauSlow = CFG.multiscaleTau ?? 0.12;
      if (s.slow == null) s.slow = v;
      if (this.features.multiscale) s.slow += (v - s.slow) * (1 - Math.exp(-dt / tauSlow));

      const act = s.fast - s.base;
      const actSlow = s.slow - s.base;
      // ACC-05：个体噪声改为三源取大：校准时 MAD、慢速漂移 EMA、静息残差滑动 MAD（稳健分位数）。
      // 校准值保持不被改写，滑动 MAD 只在静息期统计，对偶发尖峰不敏感。
      const rollingNoise = this.features.rollingNoise ? (s.rollMad || 0) * (CFG.rollingNoiseScale ?? 0.8) : 0;
      const noise = Math.max(s.noise || 0, Math.abs(s.noiseEma || 0) * 0.8, rollingNoise);
      const startTh = Math.max(th.start, Math.min(CFG.noiseStartCap, noise * CFG.noiseStartK));
      const minPeakTh = Math.max(th.minPeak, Math.min(CFG.noisePeakCap, noise * CFG.noisePeakK));
      if (!isSide && act > maxActivation) maxActivation = act;

      if (!s.active) {
        // EXT-C-03：静息期缓慢更新噪声漂移估计（限制在 0–0.3 之间）
        s.noiseEma = Math.max(0, Math.min(0.3, (s.noiseEma || 0) * 0.995 + Math.abs(act) * 0.005));
        // ACC-05：把静息残差 act 写入固定长度环，周期性计算中位数与 MAD（1.4826×MAD）
        const winLen = CFG.rollingNoiseWindow || 64;
        if (!s.actRing) s.actRing = new Float32Array(winLen);
        s.actRing[s.rollIndex] = act;
        s.rollIndex = (s.rollIndex + 1) % s.actRing.length;
        if (s.rollCount < s.actRing.length) s.rollCount += 1;
        s.rollPoll = (s.rollPoll || 0) + 1;
        if (s.rollCount >= (CFG.rollingNoiseMinSamples || 12) && (s.rollPoll % (CFG.rollingNoisePollFrames || 4) === 0 || s.rollMad === 0)) {
          const arr = Array.from(s.actRing.subarray(0, s.rollCount)).sort((a, b) => a - b);
          const med = arr[Math.floor(arr.length / 2)];
          const devs = arr.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
          s.rollMad = clamp((devs[Math.floor(devs.length / 2)] || 0) * 1.4826, 0, 0.3);
        }
        // ALG-05：启动只看相对激活量 act = fast - base（已含噪声自适应阈值），
        // 不再叠加绝对的 s.fast > 0.09：避免基线低、真实微动被绝对值门槛误挡，
        // 也避免高基线 AU 的语义混淆。
        // ACC-05：CUSUM 累积（对持续高于漂移 k 的残差累加，达到 h 后与快包络一起参与启动判定）
        const cusumK = startTh * (CFG.cusumDriftRatio ?? 0.5);
        if (this.features.cusum) {
          s.cusum = Math.max(0, Math.min(1, (s.cusum || 0) + (act - cusumK)));
          if (s.cusum > (s.cusumPeak || 0)) s.cusumPeak = s.cusum;
        }

        // ACC-04：口部活动度高时抬高口部 AU 的启动阈值，减少说话/咀嚼引发的口部误报
        const startThEff = ORAL_AUS.has(baseKey) ? startTh * (1 + 0.35 * oralGateLevel) : startTh;
        const fastCross = act > startThEff;
        const cusumCross = this.features.cusum && act > th.end && s.cusum >= startThEff * (CFG.cusumThresholdRatio ?? 2.4);
        const slowCross = this.features.multiscale && actSlow > startThEff * (CFG.multiscaleStartRatio ?? 1.15) && act > th.end * 0.5;
        if (!warmingUp && (fastCross || cusumCross || slowCross) && stability > CFG.minStability) {
          s.active = true;
          s.start = t;
          s.baseAtStart = s.base;
          s.peak = Math.max(0, act);
          s.slowPeak = Math.max(0, actSlow);
          s.peakT = t;
          s.peakFast = s.fast;
          s.lastAbove = t;
          s.qualitySum = quality;
          s.frames = 1;
          s.oralSum = oralSignal(au);
          s.oralFrames = 1;
          s.stabilitySum = stability;
          s.stabilityMin = stability;
          s.stabilityFrames = 1;
          s.peakMetrics = context?.metrics ? { ...context.metrics } : null;
          s.peakAsym = context?.asym ? { ...context.asym } : null;
        }
      } else {
        const peakAct = s.fast - s.baseAtStart;
        s.frames += 1;
        s.qualitySum += quality;
        s.oralSum += oralSignal(au);
        s.oralFrames += 1;
        s.slowPeak = Math.max(s.slowPeak || 0, s.slow - s.baseAtStart);
        s.stabilitySum += stability;
        s.stabilityMin = Math.min(s.stabilityMin, stability);
        s.stabilityFrames += 1;
        if (peakAct > s.peak) {
          s.peak = peakAct;
          s.peakT = t;
          s.peakFast = s.fast;
          s.peakMetrics = context?.metrics ? { ...context.metrics } : null;
          s.peakAsym = context?.asym ? { ...context.asym } : null;
        }
        if (act > th.end) s.lastAbove = t;

        const quietFor = t - s.lastAbove;
        const tooLong = t - s.start > CFG.maxExcursionSec;
        if (quietFor >= CFG.quietSec || tooLong) {
          s.active = false;
          // 记录刚结算偏移的峰值/时间，供后续事件的联合证据与左右证据读取
          s.lastPeak = s.peak;
          s.lastEnd = s.lastAbove;
          s.lastPeakT = s.peakT;
          const dur = Math.max(0, s.lastAbove - s.start);
          if (s.peak >= minPeakTh && dur >= th.minDur) {
            // ALG-01：onset / apex / offset 结构。除总时长 ≤ microDur 外，
            // 还要求上升够快（onset 短 + 上升速率足够），慢升慢降的 400ms 表情降级为 subtle。
            const onset = Math.max(0, s.peakT - s.start);
            const offset = Math.max(0, s.lastAbove - s.peakT);
            const riseRate = s.peak / Math.max(0.02, onset);
            const fastStructure = onset <= CFG.fastOnsetMax && offset <= CFG.fastOffsetMax && riseRate >= CFG.fastRiseRate;
            // ACC-05：多 AU 联合证据；单 AU 且形态不快时要求更强的峰值，抑制孤立抖动误报
            const jointAus = this._jointAus(key, s.peakT, minPeakTh);
            const jointCount = 1 + jointAus.length;
            const matchScore = templateMatchScore(onset, offset, riseRate);
            const singleWeak = this.features.singleWeakReject && jointCount <= 1 && !fastStructure && s.peak < minPeakTh * (CFG.singlePeakFactor ?? 1.35);
            if (singleWeak) this.rejectedSingleWeak = (this.rejectedSingleWeak || 0) + 1;
            if (!singleWeak) {
            let type = dur <= th.microDur && fastStructure ? 'micro' : dur <= th.subtleDur ? 'subtle' : 'macro';
            const avgQ = s.frames ? s.qualitySum / s.frames : quality;
            // EXT-C-02：可选时序模型模式（规则判定作为 fallback；模型分数始终作为证据输出）
            let modelScore = null;
            try {
              const feat = { onset, offset, dur, riseRate, peak: s.peak, activation: s.peak, type };
              if (this.temporalMode === 'model' && this.temporalModel?.classify) {
                const out = this.temporalModel.classify(feat);
                if (out && out.type) type = out.type;
                modelScore = out?.score ?? null;
              } else if (this.temporalModel?.score) {
                modelScore = this.temporalModel.score(feat);
              }
            } catch {
              // 模型异常时保持规则结果
            }
            // EXT-C-10：弱事件/低画质事件给出峰值区间与不确定标记，而不是单点确定结论
            const lo = Math.max(0, s.peak * (1 - 0.18 - 0.25 * Math.min(1, onset / 0.2)));
            const hi = Math.min(1, s.peak * 1.12 + 0.01);
            const interval = [Number(lo.toFixed(3)), Number(hi.toFixed(3))];
            const uncertain = s.peak < minPeakTh * 1.35 || avgQ < 0.55 || dur < th.minDur + 0.03;
            const oralAvg = s.oralFrames ? s.oralSum / s.oralFrames : 0;
            // REV-16：运动伪迹看偏移期间的最小/平均稳定度，而不是结算帧的瞬时值
            const minStability = s.stabilityFrames ? s.stabilityMin : stability;
            const avgStability = s.stabilityFrames ? s.stabilitySum / s.stabilityFrames : stability;
            const artifact =
              this.nearBlink(s.start, 0.25) ? 'blink' :
              this.nearBlink(s.lastAbove, 0.25) ? 'blink' :
              avgQ < 0.3 ? 'quality' :
              (minStability < 0.35 || avgStability < 0.45) ? 'motion' :
              (ORAL_AUS.has(baseKey) && dur >= 0.12 && (oralAvg > 0.5 || (oralGateLevel > 0 && oralAvg > 0.35))) ? 'oral' : null;
            const ev = {
              id: this.nextId++,
              au: baseKey,
              side: ch.side || null,
              activation: clamp(s.peak, 0, 1),
              value: clamp(s.peakFast, 0, 1),
              tStart: s.start,
              tEnd: s.lastAbove,
              dur,
              peakT: s.peakT,
              onset,
              offset,
              riseRate,
              interval,
              uncertain,
              modelScore: modelScore == null ? null : Number(modelScore.toFixed(3)),
              type,
              artifact,
              quality: avgQ,
              metrics: s.peakMetrics,
              asym: s.peakAsym,
              oralGate: oralGateLevel || null,
              matchScore: Number(matchScore.toFixed(3)),
              jointCount,
              jointAus,
              cusumPeak: Number((s.cusumPeak || 0).toFixed(3)),
              slowPeak: Number(Math.max(0, s.slowPeak || 0).toFixed(3)),
            };
            if (isSide) {
              // 侧通道事件先暂存：若主通道也在同一偏移中触发，则由主事件携带 sideEvidence，避免重复事件
              sideEvents.push(ev);
            } else {
              ev.sideEvidence = this._sideEvidence(baseKey, t);
              events.push(ev);
              this.recentEvents.push(ev);
              if (this.recentEvents.length > 120) this.recentEvents.shift();
            }
            }
          }
          s.start = 0;
          s.peak = 0;
          s.frames = 0;
          s.oralSum = 0;
          s.oralFrames = 0;
          s.stabilitySum = 0;
          s.stabilityMin = 1;
          s.stabilityFrames = 0;
          s.peakMetrics = null;
          s.peakAsym = null;
          s.cusum = 0;
          s.cusumPeak = 0;
          s.slowPeak = 0;
        }
      }

      if (s.active && !isSide) {
        live.push({
          au: baseKey,
          activation: Math.max(0, s.fast - s.base),
          dur: t - s.start,
          peak: s.peak,
        });
      }
    }

    // ACC-16：单侧激活弱到主通道未开启偏移时，允许侧通道事件作为主事件进入事件流（sideOnly）
    for (const se of sideEvents) {
      const main = this.state[se.au];
      const mainEmitted = events.some((e) => !e.side && e.au === se.au && Math.abs(e.tEnd - se.tEnd) < 0.45);
      if (mainEmitted || (main && main.active)) continue;
      se.sideOnly = true;
      se.sideEvidence = this._sideEvidence(se.au, t);
      events.push(se);
      this.recentEvents.push(se);
      if (this.recentEvents.length > 120) this.recentEvents.shift();
    }

    live.sort((a, b) => b.activation - a.activation);
    this.lastLive = live;
    return { events, live, maxActivation };
  }

  /** ACC-05：找出在峰值附近协同激活的其它 AU（不含自身 AU 的左右通道），作为联合证据 */
  _jointAus(selfStateKey, peakT, minPeakTh) {
    if (!this.features.jointEvidence) return [];
    const out = new Set();
    const selfBase = baseKeyOf(selfStateKey);
    for (const stateKey of ALL_STATE_KEYS) {
      if (stateKey === selfStateKey) continue;
      const baseKey = baseKeyOf(stateKey);
      if (baseKey === selfBase) continue;
      const o = this.state[stateKey];
      if (!o) continue;
      let peak = 0;
      let pT = 0;
      if (o.active) {
        peak = o.peak || 0;
        pT = o.peakT || 0;
      } else if (o.lastEnd >= 0 && Math.abs((o.lastEnd || 0) - peakT) <= 0.3) {
        peak = o.lastPeak || 0;
        pT = o.lastPeakT || 0;
      }
      if (peak >= minPeakTh * (CFG.jointPeakRatio ?? 0.7) && Math.abs(pT - peakT) <= (CFG.jointWindowSec ?? 0.18)) {
        out.add(baseKey);
      }
    }
    return [...out];
  }

  /** 汇总某一 AU 左右通道的峰值证据（当前偏移的峰值或 0.2s 内刚结算的峰值） */
  _sideEvidence(key, t) {
    if (!PAIRED_SIDE_AUS.includes(key)) return null;
    const l = this.state[`${key}:L`];
    const r = this.state[`${key}:R`];
    const peakOf = (s) => {
      if (!s) return 0;
      if (s.active) return s.peak || 0;
      if (s.lastEnd >= 0 && t - s.lastEnd <= 0.2) return s.lastPeak || 0;
      return 0;
    };
    const leftPeak = peakOf(l);
    const rightPeak = peakOf(r);
    if (Math.max(leftPeak, rightPeak) <= 0.001) return null;
    return { [key]: { leftPeak: Number(leftPeak.toFixed(3)), rightPeak: Number(rightPeak.toFixed(3)) } };
  }

  _prime(t, au, sides = null) {
    for (const stateKey of ALL_STATE_KEYS) {
      const baseKey = baseKeyOf(stateKey);
      const side = stateKey.includes(':') ? (stateKey.endsWith(':L') ? 'left' : 'right') : null;
      const s = this.state[stateKey];
      const v = side ? (sides?.[baseKey]?.[side] ?? au[baseKey] ?? 0) : (au[baseKey] || 0);
      s.base = v;
      s.trend = 0;
      s.fast = v;
      s.active = false;
      s.peak = 0;
      s.start = 0;
      s.noiseEma = s.noise || 0;
      s.oralSum = 0;
      s.oralFrames = 0;
      s.stabilitySum = 0;
      s.stabilityMin = 1;
      s.stabilityFrames = 0;
      s.peakMetrics = null;
      s.peakAsym = null;
      s.slow = v;
      s.slowPeak = 0;
      s.cusum = 0;
      s.cusumPeak = 0;
      s.lastPeak = 0;
      s.lastEnd = -1;
      s.lastPeakT = 0;
      s.actRing = null;
      s.rollIndex = 0;
      s.rollCount = 0;
      s.rollMad = 0;
      s.rollPoll = 0;
    }
  }

  /**
   * 最近一小段时间的综合激活（用于"泄漏"瞬时值）。
   * ALG-06：多个 AU 同时泄漏时按加权和累加，再用饱和曲线映射到 0-100，
   * 既保留“多 AU 同时出现比单 AU 更强”的语义，又避免直接 max 导致的相同读数与硬跳变。
   */
  currentLeak(now) {
    const eventByAu = Object.create(null);
    let eventSum = 0;
    for (const ev of this.recentEvents) {
      if (ev.artifact) continue;
      const age = now - ev.tEnd;
      if (age > 6) continue;
      const decay = Math.exp(-age / 2.4);
      const w = ev.type === 'micro' ? 1 : ev.type === 'subtle' ? 0.72 : 0.4;
      const contribution = ev.activation * decay * w * 100;
      eventSum += contribution;
      eventByAu[ev.au] = (eventByAu[ev.au] || 0) + contribution;
    }
    // ACC-08：共激活冗余对（如 AU6↔AU7）同时出现时按比例扣除重复量，避免泄漏被重复计分
    for (const pair of COACTIVATION_PAIRS) {
      const [a, b] = pair.keys;
      const va = eventByAu[a] || 0;
      const vb = eventByAu[b] || 0;
      if (va > 0 && vb > 0) eventSum -= Math.min(va, vb) * pair.redundancy;
    }
    const liveByAu = Object.create(null);
    let liveSum = 0;
    for (const lv of this.lastLive) {
      const contribution = Math.min(1, lv.activation * 2.2) * 100;
      liveSum += contribution;
      liveByAu[lv.au] = (liveByAu[lv.au] || 0) + contribution;
    }
    for (const pair of COACTIVATION_PAIRS) {
      const [a, b] = pair.keys;
      const va = liveByAu[a] || 0;
      const vb = liveByAu[b] || 0;
      if (va > 0 && vb > 0) liveSum -= Math.min(va, vb) * pair.redundancy;
    }
    eventSum = Math.max(0, eventSum);
    liveSum = Math.max(0, liveSum);
    // 饱和曲线：单 AU 与旧版量级接近，多 AU 叠加时上限仍为 100
    const raw = Math.max(eventSum, liveSum);
    return clamp(100 * (1 - Math.exp(-raw / 65)), 0, 100);
  }
}
