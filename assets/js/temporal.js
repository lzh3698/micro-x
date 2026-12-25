/**
 * temporal.js — 可选轻量时序模型（EXT-C-02）
 *
 * 一个手工设定转移概率的 4 状态 HMM 风格打分器：idle → rise → apex → fall → idle。
 * 不是训练得到的深度模型，但把“起落速度/顶点保持/回落对称”纳入统一时序评分，
 * 可在规则模式与模型模式之间切换；模型模式仍输出 `modelScore` 作为可解释证据，
 * 无模型/模型异常时规则判定继续生效（可解释 fallback）。
 */
import { DETECTOR_CONFIG as CFG } from './config.js';

const clamp01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};
const numOr = (v, fallback) => (v != null && Number.isFinite(Number(v)) ? Number(v) : fallback);

export class TemporalHMM {
  constructor(opts = {}) {
    this.threshold = opts.threshold != null && Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : 0.55;
  }

  /** 由事件结构特征估计“快速起落”的时序似然（0-1）；null/非有限特征按安全默认值处理，不抛错不产 NaN */
  score(ev) {
    const e = ev && typeof ev === 'object' ? ev : {};
    const dur = Math.max(0.0001, numOr(e.dur, 0.1));
    const onset = Math.max(0, numOr(e.onset, dur * 0.4));
    const offset = Math.max(0, numOr(e.offset, dur * 0.4));
    const peak = numOr(e.peak, numOr(e.activation, 0));
    const riseRate = Math.max(0, numOr(e.riseRate, peak / Math.max(0.02, onset)));

    // 状态转移近似：rise 快、fall 快、总时长适中 → 时序路径概率高
    const onsetScore = clamp01(1 - onset / Math.max(0.05, CFG.fastOnsetMax * 1.6));
    const offsetScore = clamp01(1 - offset / Math.max(0.05, CFG.fastOffsetMax * 1.8));
    const rateScore = clamp01(riseRate / Math.max(1, CFG.fastRiseRate * 1.4));
    const durScore = dur <= CFG.thresholds.microDur
      ? clamp01(1 - Math.max(0, dur - 0.08) / 0.6)
      : clamp01(1 - (dur - CFG.thresholds.microDur) / Math.max(0.05, CFG.thresholds.subtleDur - CFG.thresholds.microDur));
    const peakScore = clamp01(peak / 0.35);
    // 手工状态权重（可被外部模型替换）
    const s = 0.24 * onsetScore + 0.18 * offsetScore + 0.24 * rateScore + 0.22 * durScore + 0.12 * peakScore;
    return clamp01(s);
  }

  /** 模型模式分类：快速结构且总分达到阈值才判 micro，其余按总时长降级；null/非有限 dur 按 0 处理 */
  classify(ev) {
    const e = ev && typeof ev === 'object' ? ev : {};
    const score = this.score(e);
    const dur = numOr(e.dur, 0);
    const th = CFG.thresholds;
    if (dur > th.subtleDur) return { type: 'macro', score };
    if (dur <= th.microDur && score >= this.threshold) return { type: 'micro', score };
    if (e.type === 'micro') return { type: 'subtle', score };
    return { type: e.type || 'subtle', score };
  }
}
