/**
 * demo-render.js — 合成演示人脸 Canvas 2D 绘制核心（主线程与 OffscreenCanvas Worker 共用）
 *
 * 纯 Canvas 2D 绘制：不访问 DOM，不依赖布局；尺寸/DPR 由调用方提供，
 * 以便 ?render=worker 时在 Worker 的 OffscreenCanvas 上复用同一套绘制路径。
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function drawDemoFaceContent(canvas, width, height, dpr, frame, watermark) {
  if (!canvas || !frame) return;
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!(w > 0 && h > 0)) return;
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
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
  ctx.fillText(watermark || 'SYNTHETIC SIGNAL · 合成演示信号', w / 2, h - 16);
  ctx.restore();
}
