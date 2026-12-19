/**
 * demo.js — 演示信号源、合成人脸渲染、算法自检
 *
 * 没有摄像头时，用一段可复现的 AU 时间序列驱动整条分析管线，
 * 方便验证检测、判读与可视化是否正常。
 */

import { AU_KEYS } from './au.js';
import { dprCap } from './charts.js';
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
export function drawDemoFace(canvas, frame) {
  if (!canvas || !frame) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = dprCap();
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);

  const au = frame.au || {};
  const F = Math.min(w * 0.3, h * 0.33);
  const cx = w / 2;
  const cy = h * 0.49;
  const yaw = ((frame.head?.yaw || 0) * Math.PI) / 180;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(F, F);

  // PERF-03：光晕渐变与静态路径（头部轮廓/耳朵）按画布尺寸与侧移档位缓存，
  // 不再每帧重建 createRadialGradient 与数十条贝塞尔路径；只重绘动态的眼/眉/嘴。
  const off = Math.sin(yaw) * 0.12;
  const bucket = Math.round(off * 50); // ~0.02 的侧移量化，减少缓存重建
  if (!canvas.__mxHalo) {
    const halo = ctx.createRadialGradient(0, -0.1, 0.1, 0, 0, 1.7);
    halo.addColorStop(0, 'rgba(53,230,208,0.10)');
    halo.addColorStop(1, 'rgba(53,230,208,0)');
    canvas.__mxHalo = halo;
  }
  if (!canvas.__mxStatic || canvas.__mxStatic.w !== w || canvas.__mxStatic.h !== h || canvas.__mxStatic.bucket !== bucket) {
    const facePath = new Path2D();
    facePath.moveTo(off * 0.3, -1.2);
    facePath.bezierCurveTo(0.72 + off, -1.22, 1.0 + off, -0.6, 0.99 + off, 0.02);
    facePath.bezierCurveTo(0.97 + off, 0.72, 0.58 + off * 0.6, 1.14, 0, 1.26);
    facePath.bezierCurveTo(-0.58 + off * 0.6, 1.14, -0.97 + off, 0.72, -0.99 + off, 0.02);
    facePath.bezierCurveTo(-1.0 + off, -0.6, -0.72 + off, -1.22, off * 0.3, -1.2);
    const earPath = new Path2D();
    earPath.ellipse(-1.02 + off, 0.05, 0.10, 0.20, 0, 0, Math.PI * 2);
    earPath.moveTo(1.12 + off, 0.05);
    earPath.ellipse(1.02 + off, 0.05, 0.10, 0.20, 0, 0, Math.PI * 2);
    canvas.__mxStatic = { w, h, bucket, facePath, earPath };
  }
  const paths = canvas.__mxStatic;

  // 光晕
  ctx.fillStyle = canvas.__mxHalo;
  ctx.beginPath();
  ctx.arc(0, -0.1, 1.7, 0, Math.PI * 2);
  ctx.fill();

  // 头部轮廓（带一点 3D 侧移）+ 耳朵（复用缓存 Path2D）
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(53,230,208,0.55)';
  ctx.shadowBlur = 0.035;
  ctx.lineWidth = 0.014;
  ctx.strokeStyle = 'rgba(120,245,232,0.82)';
  ctx.stroke(paths.facePath);
  ctx.globalAlpha = 0.5;
  ctx.stroke(paths.earPath);
  ctx.globalAlpha = 1;

  // ---- 眼睛 ----
  const eyeOpen = clamp01(0.95 + 0.55 * (au.AU5 || 0) - 0.6 * (au.AU7 || 0) - 0.95 * (frame.eyesClosed || 0) + 0.18 * (au.AU6 || 0));
  const gazeX = (frame.gaze?.x || 0) * 0.06;
  const gazeY = (frame.gaze?.y || 0) * 0.035;

  function eye(ex, mirror) {
    const ew = 0.27;
    const eh = 0.115 * (0.12 + eyeOpen);
    ctx.save();
    ctx.translate(ex + off, -0.2);
    ctx.beginPath();
    ctx.moveTo(-ew, 0);
    ctx.quadraticCurveTo(0, -eh * 2.1, ew, 0);
    ctx.quadraticCurveTo(0, eh * 2.1, -ew, 0);
    ctx.closePath();
    ctx.fillStyle = 'rgba(6,18,26,0.75)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(140,250,240,0.75)';
    ctx.lineWidth = 0.012;
    ctx.stroke();

    if (eyeOpen > 0.12) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(-ew, 0);
      ctx.quadraticCurveTo(0, -eh * 2.1, ew, 0);
      ctx.quadraticCurveTo(0, eh * 2.1, -ew, 0);
      ctx.clip();
      const ix = gazeX * (mirror ? -1 : 1);
      const iy = gazeY;
      ctx.beginPath();
      ctx.arc(ix, iy, 0.085, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(53,230,208,0.85)';
      ctx.shadowColor = 'rgba(53,230,208,0.9)';
      ctx.shadowBlur = 0.06;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ix, iy, 0.034, 0, Math.PI * 2);
      ctx.fillStyle = '#031014';
      ctx.shadowBlur = 0;
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }
  eye(-0.4, true);
  eye(0.4, false);

  // ---- 眉毛 ----
  const browLift = 0.16 * (au.AU2 || 0) + 0.1 * (au.AU1 || 0) - 0.1 * (au.AU4 || 0);
  const browInnerDrop = -0.09 * (au.AU1 || 0) + 0.1 * (au.AU4 || 0);
  const browTilt = 0.05 * (au.AU4 || 0);
  function brow(side) {
    const bx = side * 0.42 + off;
    const by = -0.56 - browLift;
    const inner = -side * 0.26;
    const outer = side * 0.3;
    ctx.beginPath();
    ctx.moveTo(bx + outer, by - 0.015 + browTilt);
    ctx.quadraticCurveTo(bx + side * 0.02, by - 0.075, bx + inner, by + browInnerDrop);
    ctx.strokeStyle = 'rgba(150,250,242,0.9)';
    ctx.lineWidth = 0.024;
    ctx.stroke();
  }
  brow(-1);
  brow(1);

  // ---- 鼻子 ----
  const noseRaise = 0.05 * (au.AU9 || 0);
  ctx.beginPath();
  ctx.moveTo(off * 0.5 - 0.02, -0.3);
  ctx.quadraticCurveTo(off * 0.5 - 0.07, 0.1, off * 0.5 + 0.02, 0.2 - noseRaise);
  ctx.quadraticCurveTo(off * 0.5 + 0.1, 0.25 - noseRaise, off * 0.5 + 0.14, 0.2 - noseRaise);
  ctx.strokeStyle = 'rgba(130,240,230,0.6)';
  ctx.lineWidth = 0.014;
  ctx.stroke();

  if ((au.AU9 || 0) > 0.08) {
    ctx.globalAlpha = Math.min(1, (au.AU9 || 0) * 2);
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(off * 0.5 + s * 0.03, 0.02);
      ctx.quadraticCurveTo(off * 0.5 + s * 0.11, -0.02, off * 0.5 + s * 0.14, -0.09);
      ctx.strokeStyle = 'rgba(166,217,92,0.8)';
      ctx.lineWidth = 0.012;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // ---- 嘴 ----
  const smile = (au.AU12 || 0);
  const asymSmile = (frame.asym?.AU12 || 0);
  const frown = au.AU15 || 0;
  const open = clamp01((au.AU26 || 0) * 0.55 + (au.AU25 || 0) * 0.35);
  const press = au.AU23 || 0;
  const mouthW = 0.48 + 0.12 * smile - 0.06 * press;
  const cornerY = 0.56 - 0.14 * smile + 0.11 * frown - 0.04 * (au.AU17 || 0);
  const midY = cornerY + 0.045 + open * 0.22;
  const lipUp = 0.045 * (au.AU10 || 0);

  ctx.beginPath();
  ctx.moveTo(-mouthW + off, cornerY - asymSmile * 0.05);
  ctx.quadraticCurveTo(off, midY - lipUp, mouthW + off, cornerY + asymSmile * 0.05);
  ctx.quadraticCurveTo(off, midY + 0.11 + open * 0.22, -mouthW + off, cornerY - asymSmile * 0.05);
  ctx.closePath();
  ctx.fillStyle = 'rgba(8,20,28,0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,250,242,0.85)';
  ctx.lineWidth = 0.016;
  ctx.stroke();

  // 唇线
  ctx.beginPath();
  ctx.moveTo(-mouthW + off, cornerY - asymSmile * 0.05);
  ctx.quadraticCurveTo(off, midY - lipUp, mouthW + off, cornerY + asymSmile * 0.05);
  ctx.strokeStyle = 'rgba(90,230,220,0.55)';
  ctx.lineWidth = 0.008;
  ctx.stroke();

  // ---- 颧部 / 酒窝 ----
  if ((au.AU6 || 0) > 0.06 || smile > 0.15) {
    ctx.globalAlpha = Math.min(1, 0.3 + smile * 0.7);
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(off + s * (mouthW + 0.08), cornerY + 0.08, 0.14, -0.9, 0.9);
      ctx.strokeStyle = 'rgba(53,230,208,0.5)';
      ctx.lineWidth = 0.009;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // ---- 下巴 ----
  if ((au.AU17 || 0) > 0.1) {
    ctx.beginPath();
    ctx.arc(off, 1.0, 0.09, 0.15, Math.PI - 0.15);
    ctx.strokeStyle = 'rgba(53,230,208,0.45)';
    ctx.lineWidth = 0.01;
    ctx.stroke();
  }

  // 面部中线
  ctx.globalAlpha = 0.18;
  ctx.beginPath();
  ctx.moveTo(off * 0.5, -1.1);
  ctx.lineTo(off * 0.5, 1.05);
  ctx.strokeStyle = 'rgba(53,230,208,0.7)';
  ctx.lineWidth = 0.006;
  ctx.setLineDash([0.04, 0.05]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  ctx.restore();

  // 说明文字
  ctx.save();
  ctx.font = '10px "Cascadia Code", Consolas, monospace';
  ctx.fillStyle = 'rgba(120,200,200,0.55)';
  ctx.textAlign = 'center';
  ctx.fillText('SYNTHETIC SIGNAL · 合成演示信号', w / 2, h - 16);
  ctx.restore();
}

/* ============================================================
   自检
   ============================================================ */
export function runSelfTest() {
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
  const falseText = Object.entries(falseByAu).map(([k, v]) => `${k}×${v}`).join('、') || '无';

  const rate = labels.length ? matched / labels.length : 0;
  const avgLatency = matched ? latency / matched : 0;
  const pass = rate >= 0.8 && falsePositives <= 2;

  const lines = [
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
