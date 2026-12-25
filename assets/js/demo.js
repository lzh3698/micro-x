/**
 * demo.js — 演示信号源、合成人脸渲染、算法自检
 *
 * 没有摄像头时，用一段可复现的 AU 时间序列驱动整条分析管线，
 * 方便验证检测、判读与可视化是否正常。
 */

import { AU_KEYS } from './au.js';
import { tr } from './i18n.js';
import { dprCap } from './charts.js';
import { drawDemoFaceContent } from './demo-render.js';
import { MicroDetector } from './detector.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

/* 确定性伪随机，保证每次演示/自检结果一致 */
function hash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

const gauss = (t, center, sigma) => Math.exp(-((t - center) ** 2) / (2 * sigma * sigma));

/* ============================================================
   演示时间线
   ============================================================ */
const BASE_KEYFRAMES = [
  { t: 0.0,  au: {} },
  { t: 4.4,  au: { AU12: 0.5, AU6: 0.2, AU25: 0.08 } },            // 礼貌、表面配合
  { t: 8.4,  au: { AU12: 0.18, AU6: 0.05 } },
  { t: 11.6, au: { AU4: 0.1, AU23: 0.14 } },                         // 克制
  { t: 15.6, au: { AU12: 0.32, AU6: 0.05, AU25: 0.06 } },            // 维持礼貌微笑
  { t: 19.2, au: { AU1: 0.12, AU4: 0.16, AU23: 0.18 } },
  { t: 23.0, au: {} },
  { t: 26.4, au: { AU12: 0.55, AU6: 0.42, AU25: 0.1 } },             // 真实愉悦
  { t: 30.0, au: {} },
];

const BURSTS = [
  { at: 5.4,  au: { AU4: 0.62, AU7: 0.52, AU23: 0.42, AU5: 0.25 }, asym: {} },              // 压住的愤怒
  { at: 9.9,  au: { AU12: 0.34, AU14: 0.5, AU17: 0.22 }, asym: { AU12: 0.42, AU14: 0.3 } }, // 轻蔑
  { at: 13.4, au: { AU9: 0.62, AU10: 0.5, AU17: 0.3 }, asym: {} },                         // 厌恶
  { at: 17.2, au: { AU1: 0.5, AU15: 0.46, AU4: 0.26 }, asym: {} },                          // 压抑悲伤
  { at: 21.0, au: { AU1: 0.42, AU2: 0.5, AU5: 0.62, AU20: 0.4, AU25: 0.4 }, asym: {} },     // 恐惧/警觉
  { at: 24.6, au: { AU12: 0.55, AU6: 0.45 }, asym: {} },                                    // 真实愉悦
  { at: 27.6, au: { AU1: 0.4, AU2: 0.45, AU5: 0.5, AU25: 0.55, AU26: 0.42 }, asym: {} },    // 惊讶
];

const LOOP = 30;

function baseAt(t) {
  const tt = ((t % LOOP) + LOOP) % LOOP;
  let a = BASE_KEYFRAMES[0];
  let b = BASE_KEYFRAMES[BASE_KEYFRAMES.length - 1];
  for (let i = 0; i < BASE_KEYFRAMES.length - 1; i++) {
    if (tt >= BASE_KEYFRAMES[i].t && tt <= BASE_KEYFRAMES[i + 1].t) {
      a = BASE_KEYFRAMES[i];
      b = BASE_KEYFRAMES[i + 1];
      break;
    }
  }
  const span = Math.max(0.001, b.t - a.t);
  const p = smoothstep((tt - a.t) / span);
  const out = Object.create(null);
  const keys = new Set([...Object.keys(a.au), ...Object.keys(b.au)]);
  for (const k of keys) {
    const va = a.au[k] || 0;
    const vb = b.au[k] || 0;
    out[k] = va + (vb - va) * p;
  }
  return out;
}

export function demoFrame(t) {
  const tt = ((t % LOOP) + LOOP) % LOOP;
  const base = baseAt(t);
  const au = Object.create(null);
  for (const k of AU_KEYS) au[k] = base[k] || 0;

  const asym = Object.create(null);
  for (const b of BURSTS) {
    const g = gauss(tt, b.at, 0.085);
    if (g < 0.005) continue;
    for (const k in b.au) au[k] = clamp01(au[k] + b.au[k] * g);
    if (b.asym) for (const k in b.asym) asym[k] = (asym[k] || 0) + b.asym[k] * g;
  }

  // 呼吸式微噪声
  for (let i = 0; i < AU_KEYS.length; i++) {
    const k = AU_KEYS[i];
    au[k] = clamp01(au[k] + (hash(i * 7.13 + Math.floor(t * 30) * 0.37) - 0.5) * 0.02);
  }

  // 眨眼
  const phase = tt % 3.7;
  const blink = gauss(phase, 1.1, 0.075) + gauss(phase, 1.32, 0.06) * 0.45;
  const eyesClosed = clamp01(blink);

  const gaze = {
    x: 0.12 + 0.2 * Math.sin(t / 3.1) + (tt > 18 && tt < 19.4 ? 0.35 : 0),
    y: 0.02 + 0.08 * Math.sin(t / 2.3),
  };

  return {
    t,
    au,
    asym,
    gaze,
    eyesClosed,
    head: { yaw: 3.2 * Math.sin(t / 5.4), pitch: 1.6 * Math.sin(t / 7.1), roll: 0.8 * Math.sin(t / 6.2) },
    quality: 0.98,
    stability: 0.96,
    synthetic: true,
  };
}

export class DemoSource {
  constructor() {
    this.origin = performance.now() / 1000;
  }
  reset() {
    this.origin = performance.now() / 1000;
  }
  tick(nowMs) {
    return demoFrame(nowMs / 1000 - this.origin);
  }
}

/* ============================================================
   合成人脸渲染
   ============================================================ */
export { drawDemoFaceContent } from './demo-render.js';

export function drawDemoFace(canvas, frame) {
  if (!canvas || !frame) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  drawDemoFaceContent(
    canvas,
    rect.width,
    rect.height,
    dprCap(),
    frame,
    tr('demo.watermark', {}, 'SYNTHETIC SIGNAL · 合成演示信号'),
  );
}

/* ============================================================
   自检
   ============================================================ */
export function runSelfTest(lang = 'zh') {
  const en = lang === 'en';
  const det = new MicroDetector({ sensitivity: 1 });
  const fps = 30;
  const t0 = 100;
  const injections = [
    { at: 2.0, au: { AU4: 0.62, AU7: 0.45, AU23: 0.35 } },
    { at: 5.0, au: { AU9: 0.6, AU10: 0.45 } },
    { at: 8.0, au: { AU12: 0.55, AU6: 0.45 } },
  ];
  const labels = [];
  for (const inj of injections) for (const k in inj.au) labels.push({ at: inj.at, au: k });

  const detected = [];
  const total = 11.5;
  const frames = Math.round(total * fps);
  for (let i = 0; i < frames; i++) {
    const local = i / fps;
    const t = t0 + local;
    const au = Object.create(null);
    for (const inj of injections) {
      const g = gauss(local, inj.at, 0.085);
      if (g > 0.004) for (const k in inj.au) au[k] = Math.max(au[k] || 0, inj.au[k] * g);
    }
    const res = det.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 });
    for (const ev of res.events) {
      if (!ev.artifact) detected.push(ev);
    }
  }

  let matched = 0;
  let latency = 0;
  // ALG-16：逐 AU 输出检出/延迟，而不是只给总数；同时列出误报的 AU 类型
  const perAu = labels.map((label) => {
    const hit = detected.find((e) => e.au === label.au && Math.abs(e.tStart - (t0 + label.at)) < 0.6);
    const ms = hit ? Math.max(0, (hit.tEnd - (t0 + label.at)) * 1000) : null;
    if (hit) {
      matched += 1;
      latency += ms;
    }
    return { au: label.au, at: label.at, hit: !!hit, ms };
  });
  const falseEvents = detected.filter(
    (e) => !labels.some((l) => l.au === e.au && Math.abs(e.tStart - (t0 + l.at)) < 0.6),
  );
  const falsePositives = falseEvents.length;
  const falseByAu = {};
  for (const e of falseEvents) falseByAu[e.au] = (falseByAu[e.au] || 0) + 1;
  const falseText = en
    ? (Object.entries(falseByAu).map(([k, v]) => `${k}×${v}`).join(', ') || 'none')
    : (Object.entries(falseByAu).map(([k, v]) => `${k}×${v}`).join('、') || '无');

  const rate = labels.length ? matched / labels.length : 0;
  const avgLatency = matched ? latency / matched : 0;
  const pass = rate >= 0.8 && falsePositives <= 2;

  const lines = en ? [
    `[Algorithm self-test] Synthetic signal ${total.toFixed(1)}s @ ${fps}fps`,
    `Injected AU events : ${labels.length}`,
    `Detected           : ${matched}  (${(rate * 100).toFixed(0)}%)`,
    `Average latency    : ${avgLatency.toFixed(0)} ms`,
    `False positives    : ${falsePositives}${falsePositives ? ` (${falseText})` : ''}`,
    ...perAu.map((p) => `  · ${p.at.toFixed(1)}s ${p.au}: ${p.hit ? `detected (+${p.ms.toFixed(0)}ms)` : 'missed'}`),
    `Result             : ${pass ? 'PASS ✓  Detection pipeline works' : 'FAIL ✗  Check thresholds or model'}`,
  ] : [
    `[算法自检] 合成信号 ${total.toFixed(1)}s @ ${fps}fps`,
    `注入 AU 事件 : ${labels.length}`,
    `成功检出     : ${matched}  (${(rate * 100).toFixed(0)}%)`,
    `平均判定延迟 : ${avgLatency.toFixed(0)} ms`,
    `区间外误报   : ${falsePositives}${falsePositives ? `（${falseText}）` : ''}`,
    ...perAu.map((p) => `  · ${p.at.toFixed(1)}s ${p.au}：${p.hit ? `检出（+${p.ms.toFixed(0)}ms）` : '漏检'}`),
    `结论         : ${pass ? 'PASS ✓  检测链路工作正常' : 'FAIL ✗  请检查阈值或模型'}`,
  ];

  return { pass, text: lines.join('\n'), matched, total: labels.length, falsePositives, avgLatency, perAu, falseByAu };
}
