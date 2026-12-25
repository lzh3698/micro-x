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
  // ACC-05：滚动稳健噪声（滑动 MAD）与多 AU 联合证据 / 单 AU 强证据门控
  rollingNoiseWindow: 64,       // 静息残差环比样本数（约 2s@30fps）
  rollingNoiseMinSamples: 12,   // 至少多少样本后才启用滑动 MAD
  rollingNoisePollFrames: 4,    // 每 N 个静息帧重算一次中位数/MAD
  rollingNoiseScale: 0.8,       // 滑动 MAD 进入噪声估计的系数（与旧 noiseEma 口径一致）
  singlePeakFactor: 1.35,       // 单 AU 且形态不够快时，峰值需达到 minPeak 的倍数
  jointWindowSec: 0.18,         // 其它 AU 峰值与此事件峰值的时间窗
  jointPeakRatio: 0.7,          // 其它 AU 峰值需达到 minPeak 的比例才计为协同证据
  // ACC-05：CUSUM 与多尺度（慢包络）峰值检测
  cusumDriftRatio: 0.5,         // CUSUM 漂移 k = startTh × 该比例
  cusumThresholdRatio: 2.4,     // CUSUM 触发阈值 h = startTh × 该比例
  multiscaleTau: 0.12,          // 慢包络时间常数（秒），捕捉较慢/持续的低幅变化
  multiscaleStartRatio: 1.15,   // 慢包络启动阈值 = startTh × 该比例
});

/**
 * 批次 82（第八十四批）：多源一致性与不确定标记阈值（默认保守；合成夹具验证，不代表真实数据最优阈值）
 * 来源：规则检测器（事件本身）、HMM 时序 modelScore、离线精修是否保留、几何融合 AU、情绪原型 vs MLP、联合 AU。
 * 冲突（任一来源反对/伪迹）或证据不足（规则不可用/单 AU 弱证据）→ needsReview + weakened + 建议 abstain。
 */
export const CONSENSUS_CONFIG = Object.freeze({
  hmmSupportMin: 0.55,         // modelScore ≥ 0.55 视为支持
  hmmOpposeMax: 0.35,          // modelScore ≤ 0.35 视为反对
  geometrySupportMin: 0.25,    // 几何 AU 与 blendshape 均 ≥ 0.25 视为一致支持
  geometryBlendStrongMin: 0.35, // blendshape 峰值 ≥ 0.35 而几何 ≤ geometryAbsentMax → 不一致
  geometryAbsentMax: 0.08,     // 几何 AU ≤ 0.08 视为几何未检测到
  emotionMinScore: 0.35,       // 原型/MLP 任一 top 分数 ≥ 0.35 时，情绪不一致才计为反对
  singleAuPeakFactor: 1.35,    // 单 AU 且峰值 < minPeak × 1.35 且无快速结构 → 弱证据（insufficient）
  weakenedConfidenceCap: 0.49, // conflict/insufficient 时判读置信度上限（低于“中等置信”阈值 0.65 且逼近低置信）
  levelConfidenceWeight: Object.freeze({ agree: 1, partial: 0.9, conflict: 0.5, insufficient: 0.6 }),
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
  mergeWindowSec: 0.32,    // 同一次表情的相邻 AU 事件合并窗口（ACC-08 统一口径）
});

/**
 * ACC-08：共激活冗余对——blendshape 高度相关的 AU 对同时活跃时按比例去重，
 * 避免同一肌肉动作在多 AU 原型匹配/泄漏累加中被重复计分。
 */
export const COACTIVATION_PAIRS = Object.freeze([
  Object.freeze({ keys: ['AU6', 'AU7'], redundancy: 0.35, label: '眼周收紧' }),
  Object.freeze({ keys: ['AU12', 'AU14'], redundancy: 0.25, label: '嘴角/酒窝' }),
  Object.freeze({ keys: ['AU25', 'AU26'], redundancy: 0.5, label: '张口/下颌' }),
]);
