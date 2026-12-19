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
import { DETECTOR_CONFIG as CFG } from './config.js';
import { TemporalHMM } from './temporal.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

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
  peakMetrics: null,
  peakAsym: null,
});

// EXT-C-07：与说话/咀嚼/吞咽相关的口部 AU
const ORAL_AUS = new Set(['AU12', 'AU14', 'AU15', 'AU17', 'AU20', 'AU23', 'AU25', 'AU26']);
const oralSignal = (au) => clamp(((au.AU25 || 0) * 0.55 + (au.AU26 || 0) * 0.45) * 1.6, 0, 1);

export class MicroDetector {
  constructor(opts = {}) {
    this.sensitivity = opts.sensitivity ?? 1;
    this.temporalModel = opts.temporalModel || new TemporalHMM();
    this.temporalMode = opts.temporalMode || 'rule';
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
    for (const key of TRIGGER_AUS) {
      const c = cal.au[key];
      if (!c) continue;
      const s = this.state[key];
      if (!s) continue;
      s.base = c.median;
      s.fast = c.median;
      s.trend = 0;
      s.noise = c.mad || 0;
      s.noiseEma = c.mad || 0;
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
    for (const k of TRIGGER_AUS) this.state[k] = EMPTY();
    this.lastT = null;
    this.nextId = 1;
    this.blinkPhase = 'open';
    this.blinkClosedAt = 0;
    this.blinkTimes = [];
    this.lastLive = [];
    this.recentEvents = [];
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
    const t = frame.t;
    const au = frame.au || {};
    const stability = frame.stability == null ? 1 : frame.stability;
    const quality = frame.quality == null ? 1 : frame.quality;
    const context = frame.context || null;
    this._updateBlink(t, frame.eyesClosed || 0);

    if (this.lastT == null) {
      this._prime(t, au);
      this.lastT = t;
      return { events: [], live: [], maxActivation: 0 };
    }

    let dt = t - this.lastT;
    this.lastT = t;
    if (!(dt > 0) || dt > CFG.dtResetSec) {
      // 掉帧 / 切后台：重置包络，避免错误事件
      this._prime(t, au);
      return { events: [], live: [], maxActivation: 0 };
    }
    dt = clamp(dt, CFG.dtMin, CFG.dtMax);

    const th = this.thresholds;
    const events = [];
    const live = [];
    let maxActivation = 0;

    for (const key of TRIGGER_AUS) {
      const s = this.state[key];
      const v = au[key] || 0;

      if (s.base == null) {
        s.base = v;
        s.trend = 0;
        s.fast = v;
        continue;
      }

      // ALG-02：快速包络时间常数按实际帧间隔自适应（下限 30ms，上限 fastTau=65ms），
      // 避免 30fps 下 65ms 时间常数让 100ms 左右的短脉冲被明显削弱，同时 60fps 仍保持平滑。
      const tauBase = (CFG.tauByAu && CFG.tauByAu[key]) || CFG.fastTau;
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

      const act = s.fast - s.base;
      // 个体噪声 + 慢速漂移跟踪（EXT-C-03）：静息期以 0.995/0.005 的缓慢 EMA 吸收环境噪声变化，
      // 阈值取校准 MAD 与漂移估计的较大者；漂移不会改变校准值，只是保守抬高/维持阈值。
      const noise = Math.max(s.noise || 0, Math.abs(s.noiseEma || 0) * 0.8);
      const startTh = Math.max(th.start, Math.min(CFG.noiseStartCap, noise * CFG.noiseStartK));
      const minPeakTh = Math.max(th.minPeak, Math.min(CFG.noisePeakCap, noise * CFG.noisePeakK));
      if (act > maxActivation) maxActivation = act;

      if (!s.active) {
        // EXT-C-03：静息期缓慢更新噪声漂移估计（限制在 0–0.3 之间）
        s.noiseEma = Math.max(0, Math.min(0.3, (s.noiseEma || 0) * 0.995 + Math.abs(act) * 0.005));
        // ALG-05：启动只看相对激活量 act = fast - base（已含噪声自适应阈值），
        // 不再叠加绝对的 s.fast > 0.09：避免基线低、真实微动被绝对值门槛误挡，
        // 也避免高基线 AU 的语义混淆。
        if (act > startTh && stability > CFG.minStability) {
          s.active = true;
          s.start = t;
          s.baseAtStart = s.base;
          s.peak = Math.max(0, act);
          s.peakT = t;
          s.peakFast = s.fast;
          s.lastAbove = t;
          s.qualitySum = quality;
          s.frames = 1;
          s.oralSum = oralSignal(au);
          s.oralFrames = 1;
          s.peakMetrics = context?.metrics ? { ...context.metrics } : null;
          s.peakAsym = context?.asym ? { ...context.asym } : null;
        }
      } else {
        const peakAct = s.fast - s.baseAtStart;
        s.frames += 1;
        s.qualitySum += quality;
        s.oralSum += oralSignal(au);
        s.oralFrames += 1;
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
          const dur = Math.max(0, s.lastAbove - s.start);
          if (s.peak >= minPeakTh && dur >= th.minDur) {
            // ALG-01：onset / apex / offset 结构。除总时长 ≤ microDur 外，
            // 还要求上升够快（onset 短 + 上升速率足够），慢升慢降的 400ms 表情降级为 subtle。
            const onset = Math.max(0, s.peakT - s.start);
            const offset = Math.max(0, s.lastAbove - s.peakT);
            const riseRate = s.peak / Math.max(0.02, onset);
            const fastStructure = onset <= CFG.fastOnsetMax && offset <= CFG.fastOffsetMax && riseRate >= CFG.fastRiseRate;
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
            const artifact =
              this.nearBlink(s.start, 0.25) ? 'blink' :
              this.nearBlink(s.lastAbove, 0.25) ? 'blink' :
              avgQ < 0.3 ? 'quality' :
              stability < 0.35 ? 'motion' :
              (ORAL_AUS.has(key) && oralAvg > 0.5 && dur >= 0.15) ? 'oral' : null;
            const ev = {
              id: this.nextId++,
              au: key,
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
            };
            events.push(ev);
            this.recentEvents.push(ev);
            if (this.recentEvents.length > 120) this.recentEvents.shift();
          }
          s.start = 0;
          s.peak = 0;
          s.frames = 0;
          s.oralSum = 0;
          s.oralFrames = 0;
          s.peakMetrics = null;
          s.peakAsym = null;
        }
      }

      if (s.active) {
        live.push({
          au: key,
          activation: Math.max(0, s.fast - s.base),
          dur: t - s.start,
          peak: s.peak,
        });
      }
    }

    live.sort((a, b) => b.activation - a.activation);
    this.lastLive = live;
    return { events, live, maxActivation };
  }

  _prime(t, au) {
    for (const key of TRIGGER_AUS) {
      const s = this.state[key];
      const v = au[key] || 0;
      s.base = v;
      s.trend = 0;
      s.fast = v;
      s.active = false;
      s.peak = 0;
      s.start = 0;
      s.noiseEma = s.noise || 0;
      s.oralSum = 0;
      s.oralFrames = 0;
      s.peakMetrics = null;
      s.peakAsym = null;
    }
  }

  /**
   * 最近一小段时间的综合激活（用于"泄漏"瞬时值）。
   * ALG-06：多个 AU 同时泄漏时按加权和累加，再用饱和曲线映射到 0-100，
   * 既保留“多 AU 同时出现比单 AU 更强”的语义，又避免直接 max 导致的相同读数与硬跳变。
   */
  currentLeak(now) {
    let eventSum = 0;
    for (const ev of this.recentEvents) {
      if (ev.artifact) continue;
      const age = now - ev.tEnd;
      if (age > 6) continue;
      const decay = Math.exp(-age / 2.4);
      const w = ev.type === 'micro' ? 1 : ev.type === 'subtle' ? 0.72 : 0.4;
      eventSum += ev.activation * decay * w * 100;
    }
    let liveSum = 0;
    for (const lv of this.lastLive) {
      liveSum += Math.min(1, lv.activation * 2.2) * 100;
    }
    // 饱和曲线：单 AU 与旧版量级接近，多 AU 叠加时上限仍为 100
    const raw = Math.max(eventSum, liveSum);
    return clamp(100 * (1 - Math.exp(-raw / 65)), 0, 100);
  }
}
