/**
 * gating.js — 伪迹门控前置化（ACC-04）
 *
 * 在 AU 进入检测器/情绪解码之前做“去污染”，而不是等到事件结算后再标记伪迹：
 *  - 眨眼期间（及短暂恢复窗）把眼周/颧部/口角等易受眨眼串扰的 AU 拉回眨眼前基线；
 *  - 口部活动度（AU25/AU26 与口部 AU 共变）平滑后作为 oral 门控信号，交由检测器抬高
 *    口部 AU 的启动阈值并加强 oral 伪迹判定（不直接清零口部 AU，避免说话中的真实微笑被完全抹掉）；
 *  - 头动（stability）与画质（quality）用滑动 EMA 联合门控，不稳定/低画质帧把 AU 拉回基线；
 *  - 仅在可靠帧（非眨眼/非高噪声）上缓慢更新每个 AU 的静息基线。
 */

import { AU_KEYS } from './au.js';

// 非有限值按 0（门控 fail-closed：NaN 稳定性/画质 → 低信任 → AU 拉回基线）
const clamp01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};
const clamp = (v, a, b) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < a ? a : x > b ? b : x) : a;
};

// 眨眼时容易被 MediaPipe 串扰的 AU：上睑/眼睑/颧部/口角/嘴唇
export const BLINK_SENSITIVE_AUS = ['AU5', 'AU6', 'AU7', 'AU12', 'AU14', 'AU20', 'AU23', 'AU25', 'AU26'];
const BLINK_SET = new Set(BLINK_SENSITIVE_AUS);
// 受 oral 门控影响的口部触发 AU（与 detector.js 中 ORAL_AUS 对应）
export const ORAL_GATE_AUS = ['AU12', 'AU14', 'AU15', 'AU17', 'AU20', 'AU23'];

export function createGateState() {
  return {
    baseline: Object.create(null),
    init: false,
    blinkWeight: 0,
    oralLevel: 0,
    oralCoherence: 0,
    headMotionLevel: 0,
    lowQualityLevel: 0,
    lastT: null,
  };
}

function initBaseline(gate, au) {
  for (const k of AU_KEYS) gate.baseline[k] = Number.isFinite(au?.[k]) ? au[k] : 0;
  gate.init = true;
}

/**
 * 对一帧原始 AU 做前置门控。
 * @param {{au?:Object, eyesClosed?:number}} frame
 * @param {ReturnType<typeof createGateState>} gate
 * @param {{dt?:number, stability?:number, quality?:number}} ctx
 * @returns {{au:Object<string,number>, gate:{blink:number,blinkActive:boolean,oral:number,oralActive:boolean,motion:number,lowQuality:number,trust:number}}}
 */
export function applyPreGate(frame, gate, ctx = {}) {
  if (!ctx || typeof ctx !== 'object') ctx = {};
  const raw = frame && typeof frame === 'object' && frame.au && typeof frame.au === 'object' ? frame.au : {};
  if (!gate) gate = createGateState();
  if (!gate.baseline) gate.baseline = Object.create(null);
  if (!gate.init) initBaseline(gate, raw);
  const dt = clamp(Number.isFinite(ctx.dt) ? ctx.dt : 0.033, 0.001, 0.2);
  const stability = clamp01(ctx.stability == null ? 1 : ctx.stability);
  const quality = clamp01(ctx.quality == null ? 1 : ctx.quality);
  const eyesClosed = clamp01(frame && typeof frame === 'object' ? frame.eyesClosed || 0 : 0);

  // 1) 眨眼门控权重：闭眼时迅速提高，睁眼后约 0.12s 内线性回落
  if (eyesClosed > 0.45) {
    gate.blinkWeight = Math.max(gate.blinkWeight, clamp((eyesClosed - 0.3) / 0.4, 0.5, 1));
  } else {
    gate.blinkWeight = Math.max(0, gate.blinkWeight - dt / 0.12);
  }
  const blinkW = clamp01(gate.blinkWeight);
  const blinkActive = eyesClosed > 0.45 || blinkW > 0.25;

  // 2) 口部活动度：眨眼期间用门控后的 AU25/26 计算，避免眨眼的闭眼动作被误当成说话
  const mouthOpen = (raw.AU25 || 0) * 0.55 + (raw.AU26 || 0) * 0.45;
  const oralNow = clamp01((mouthOpen * 1.6) * (1 - 0.85 * blinkW));
  const oralAlpha = 1 - Math.exp(-dt / 0.4);
  gate.oralLevel += (oralNow - gate.oralLevel) * oralAlpha;
  // 共变：口部张开 + 口部触发 AU 活跃越大，越像说话/咀嚼而不是孤立微表情
  const mouthActive = Math.max(raw.AU12 || 0, raw.AU14 || 0, raw.AU15 || 0, raw.AU17 || 0, raw.AU20 || 0, raw.AU23 || 0);
  const coherenceNow = clamp01(oralNow * (0.55 + 0.45 * clamp01(mouthActive * 1.4)));
  gate.oralCoherence += (coherenceNow - gate.oralCoherence) * oralAlpha;
  const oralActive = gate.oralLevel > 0.35;

  // 3) 头动 / 画质联合门控（滑动 EMA）
  const motionNow = clamp01((0.55 - stability) / 0.35);
  const lowQNow = clamp01((0.45 - quality) / 0.3);
  const motionAlpha = 1 - Math.exp(-dt / 0.25);
  gate.headMotionLevel += (motionNow - gate.headMotionLevel) * motionAlpha;
  gate.lowQualityLevel += (lowQNow - gate.lowQualityLevel) * motionAlpha;
  const distract = Math.max(gate.headMotionLevel, gate.lowQualityLevel);
  const trust = clamp01(1 - 0.9 * distract);

  // 4) 合成门控后的 AU：眨眼/低信任帧把敏感 AU 拉回基线，其余保持原值
  const out = Object.create(null);
  const blinkKeep = 1 - 0.9 * blinkW;
  for (const k of AU_KEYS) {
    const v = Number.isFinite(raw[k]) ? raw[k] : 0;
    let gv = v;
    if (BLINK_SET.has(k) && blinkW > 0) {
      gv = gate.baseline[k] + (v - gate.baseline[k]) * blinkKeep;
    }
    if (trust < 0.999) {
      gv = gate.baseline[k] + (gv - gate.baseline[k]) * trust;
    }
    out[k] = clamp01(gv);
  }

  // 5) 可靠帧才缓慢更新基线（tau≈2s）：短时表情脉冲几乎不会污染基线
  const reliable = !blinkActive && trust > 0.6;
  if (reliable) {
    const baseAlpha = 1 - Math.exp(-dt / 2.0);
    for (const k of AU_KEYS) {
      // 用原始值更新基线，且排除明显快速偏移（超过 0.12 的突变不吸收，避免把微表情写进基线）
      if (Math.abs(raw[k] - gate.baseline[k]) < 0.12) {
        gate.baseline[k] += (raw[k] - gate.baseline[k]) * baseAlpha;
      }
    }
  }

  return {
    au: out,
    gate: {
      blink: Number(blinkW.toFixed(3)),
      blinkActive,
      oral: Number(gate.oralLevel.toFixed(3)),
      oralCoherence: Number(gate.oralCoherence.toFixed(3)),
      oralActive,
      motion: Number(gate.headMotionLevel.toFixed(3)),
      lowQuality: Number(gate.lowQualityLevel.toFixed(3)),
      trust: Number(trust.toFixed(3)),
    },
  };
}

export { clamp01, clamp };
