/**
 * config.js — 核心算法阈值、权重与时间常数集中配置（CODE-05）
 * 报告/JSON 导出会带上本配置，便于复现当时的检测口径。
 * 注意：检测器阈值会随灵敏度变化，导出时同时给出 detector.thresholds 的实际值。
 */
export const DETECTOR_CONFIG = Object.freeze({
  thresholds: Object.freeze({
    startMin: 0.048,
    startScale: 0.085,
    endMin: 0.026,
    endScale: 0.045,
    minPeakFloor: 0.085,
    minPeakScale: 0.145,
    minDur: 0.05,
    microDur: 0.5,
    subtleDur: 0.95,
  }),
  fastTau: 0.065,        // 快速包络时间常数默认值（秒）
  // EXT-C-09：按 AU 配置不同的快速包络时间常数（眼周/眉间更快，嘴角/下颌稍慢）
  tauByAu: Object.freeze({
    AU1: 0.075, AU2: 0.075, AU4: 0.055, AU5: 0.06, AU6: 0.075, AU7: 0.055,
    AU9: 0.06, AU10: 0.06, AU12: 0.07, AU14: 0.07, AU15: 0.07, AU17: 0.085,
    AU20: 0.06, AU23: 0.07,
  }),
  baseTau: 0.9,          // Holt 基线 level 时间常数
  trendTau: 1.6,         // Holt 基线 trend 时间常数
  trendClamp: 1.2,       // trend 绝对值上限
  noiseStartK: 3.2,      // 个体 MAD → 开始阈值系数
  noisePeakK: 4.2,       // 个体 MAD → 最小峰值系数
  noiseStartCap: 0.24,   // MAD 对开始阈值的上限
  noisePeakCap: 0.4,     // MAD 对最小峰值的上限
  quietSec: 0.09,        // 回落后静默多久结算（秒）
  maxExcursionSec: 1.6,  // 单次偏移最长持续时间
  dtMin: 0.008,
  // ALG-03：不再把 5–8fps 的真实 dt 静默 clamp 成 0.12s；允许按真实帧间隔计算包络，
  // 超过 dtResetSec 才视为掉帧重置（低帧率下事件可靠性仍会下降，UI 会给出低帧率提示）。
  dtMax: 0.45,
  dtResetSec: 0.5,
  minStability: 0.25,
  // ALG-01：微表情除总时长外还需满足快速起落结构（onset 短、回落快、上升速率足够）
  fastOnsetMax: 0.16,    // 从开始到峰值的最长时间（秒）
  fastOffsetMax: 0.18,   // 从峰值回落到结束的最长时间（秒）
  fastRiseRate: 3.0,     // 峰值激活 / onset（每秒），慢升慢降不判为 micro
});

export const METRIC_WEIGHTS = Object.freeze({
  stress: Object.freeze({
    brow: 0.3, lip: 0.2, eye: 0.16, blink: 0.14, gaze: 0.1, motion: 0.05, stability: 0.05, scale: 1.25,
    browGain: 1.25, lipGain: 1.3, eyeGain: 1.1, blinkBase: 24, blinkSpan: 22,
  }),
  arousal: Object.freeze({
    emotion: 0.4, eye: 0.22, blink: 0.2, jaw: 0.18, eyeDiv: 0.7, jawDiv: 0.65, blinkDiv: 36,
  }),
  load: Object.freeze({
    AU4: 0.34, AU7: 0.24, AU23: 0.16, gaze: 0.14, motion: 0.12, scale: 1.2,
    AU4Gain: 1.5, AU7Gain: 1.4, AU23Gain: 1.5,
  }),
});

export const TIMING_CONFIG = Object.freeze({
  surfaceTauSec: 1.8,      // 表层情绪慢速均值
  innerDecaySec: 6,        // 内在情绪记忆衰减
  leakDecaySec: 8,         // 泄漏强度回落
  radarTauSec: 0.35,
  radarGhostTauSec: 0.6,
  curveWindowSec: 60,
  thumbIntervalSec: 0.45,
  curveIntervalSec: 0.15,
  groupWindowSec: 0.42,    // 事件分组确认延迟
});
