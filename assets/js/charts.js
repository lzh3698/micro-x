/**
 * charts.js — 雷达图与时间曲线
 * 纯 Canvas 2D，无第三方依赖。
 */

import { EMOTIONS } from './psych.js';
import { getLang } from './i18n.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 画布 DPR 上限：默认跟随屏幕 DPR（最高 3，4K/高缩放屏更清晰），
 * 可通过全局 `window.MICROX_DPR_CAP = 1.5 | 2 | 3` 按设备性能覆盖（PERF-16）。
 */
export function dprCap() {
  const w = typeof window !== 'undefined' ? window : globalThis;
  const forced = Number(w.MICROX_DPR_CAP);
  if (Number.isFinite(forced) && forced >= 1 && forced <= 3) return forced;
  return Math.min(3, Math.max(1, w.devicePixelRatio || 1));
}

// REV-29：缓存画布尺寸，避免每次 draw 都触发布局计算；ResizeObserver 更新
const canvasRectCache = new WeakMap();
function cachedCanvasRect(canvas) {
  let rect = canvasRectCache.get(canvas);
  if (!rect) {
    rect = canvas.getBoundingClientRect();
    canvasRectCache.set(canvas, rect);
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        const next = canvas.getBoundingClientRect();
        canvasRectCache.set(canvas, { width: next.width, height: next.height });
      }).observe(canvas);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => canvasRectCache.delete(canvas));
    }
  }
  return rect;
}

function setupCanvas(canvas, forced = null) {
  // EXT-D-02：Worker 内的 OffscreenCanvas 无法 getBoundingClientRect，由主线程传入 CSS 尺寸与 DPR
  const dpr = forced && Number.isFinite(forced.dpr)
    ? Math.max(1, Math.min(3, forced.dpr))
    : dprCap();
  let w, h;
  if (forced && Number.isFinite(forced.width) && forced.width > 0 && Number.isFinite(forced.height) && forced.height > 0) {
    w = Math.max(120, Math.round(forced.width));
    h = Math.max(100, Math.round(forced.height));
  } else {
    const rect = cachedCanvasRect(canvas);
    w = Math.max(120, Math.round(rect.width));
    h = Math.max(100, Math.round(rect.height));
  }
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/* ============================================================
   RADAR
   ============================================================ */
export class RadarChart {
  constructor(canvas) {
    this.canvas = canvas;
    // 标签带形状符号：不依赖颜色也能区分情绪（UI-11）
    this.labels = EMOTIONS.map((e) => `${e.glyph || ''}${e.short}`);
    this.colors = EMOTIONS.map((e) => e.color);
    this.values = new Array(EMOTIONS.length).fill(0);
    this.ghost = new Array(EMOTIONS.length).fill(0);
    this.pulse = 0;
  }

  draw(values, ghostValues, dt = 0.085, opts = null) {
    const { ctx, w, h } = setupCanvas(this.canvas, opts);
    const labels = opts && Array.isArray(opts.labels) ? opts.labels : this.labels;
    const n = labels.length;
    const reduceMotion = (opts && typeof opts.reduceMotion === 'boolean')
      ? opts.reduceMotion
      : (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const k = reduceMotion ? 1 : 1 - Math.exp(-Math.max(0.001, dt) / 0.35);
    const kg = reduceMotion ? 1 : 1 - Math.exp(-Math.max(0.001, dt) / 0.6);

    if (values) {
      for (let i = 0; i < n; i++) this.values[i] += (clamp01(values[i] || 0) - this.values[i]) * k;
    }
    if (ghostValues) {
      for (let i = 0; i < n; i++) this.ghost[i] += (clamp01(ghostValues[i] || 0) - this.ghost[i]) * kg;
    }

    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2 + 3;
    const R = Math.max(52, Math.min(w, h) / 2 - 30);
    const angle = (i) => -Math.PI / 2 + (i * Math.PI * 2) / n;

    // 背景光晕
    const glow = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.15);
    glow.addColorStop(0, 'rgba(53,230,208,0.055)');
    glow.addColorStop(1, 'rgba(53,230,208,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.15, 0, Math.PI * 2);
    ctx.fill();

    // 网格环
    ctx.lineWidth = 1;
    for (let ring = 1; ring <= 4; ring++) {
      const r = (R * ring) / 4;
      ctx.beginPath();
      for (let i = 0; i <= n; i++) {
        const a = angle(i % n);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = ring === 4 ? 'rgba(120,170,255,0.18)' : 'rgba(120,170,255,0.09)';
      ctx.stroke();
    }

    // 轴线
    for (let i = 0; i < n; i++) {
      const a = angle(i);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
      ctx.strokeStyle = 'rgba(120,170,255,0.1)';
      ctx.stroke();
    }

    const poly = (arr, fill) => {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = Math.pow(clamp01(arr[i]), 0.72);
        const r = Math.max(1.5, R * v);
        const a = angle(i);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      if (fill) ctx.fill();
      ctx.stroke();
    };

    // 表层（虚线）
    if (this.ghost.some((v) => v > 0.015)) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(154,140,255,0.65)';
      ctx.fillStyle = 'rgba(154,140,255,0.05)';
      poly(this.ghost, true);
      ctx.restore();
    }

    // 内在（实线 + 渐变填充）
    if (this.values.some((v) => v > 0.01)) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = Math.pow(clamp01(this.values[i]), 0.72);
        const r = Math.max(1.5, R * v);
        const a = angle(i);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      g.addColorStop(0, 'rgba(53,230,208,0.34)');
      g.addColorStop(0.7, 'rgba(53,230,208,0.12)');
      g.addColorStop(1, 'rgba(53,230,208,0.03)');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = 'rgba(120,250,235,0.9)';
      ctx.shadowColor = 'rgba(53,230,208,0.55)';
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.restore();

      // 顶点
      for (let i = 0; i < n; i++) {
        const v = Math.pow(clamp01(this.values[i]), 0.72);
        const r = Math.max(1.5, R * v);
        const a = angle(i);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        ctx.beginPath();
        ctx.arc(x, y, 2.1, 0, Math.PI * 2);
        ctx.fillStyle = this.values[i] > 0.35 ? this.colors[i] : 'rgba(190,255,246,0.85)';
        ctx.shadowColor = this.colors[i];
        ctx.shadowBlur = this.values[i] > 0.35 ? 8 : 0;
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }

    // 标签
    ctx.font = '10px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < n; i++) {
      const a = angle(i);
      const lx = cx + Math.cos(a) * (R + 17);
      const ly = cy + Math.sin(a) * (R + 15);
      const active = this.values[i] > 0.3;
      ctx.fillStyle = active ? 'rgba(225,245,255,0.95)' : 'rgba(140,160,190,0.75)';
      ctx.textAlign = Math.abs(Math.cos(a)) < 0.2 ? 'center' : Math.cos(a) > 0 ? 'left' : 'right';
      ctx.fillText(labels[i], lx, ly);
      if (active) {
        const tw = ctx.measureText(labels[i]).width;
        const tx = ctx.textAlign === 'center' ? lx - tw / 2 : ctx.textAlign === 'right' ? lx - tw : lx;
        ctx.fillStyle = this.colors[i];
        ctx.fillRect(tx, ly + 8, tw, 1.5);
      }
    }
  }
}

/* ============================================================
   CURVE
   ============================================================ */
export class CurveChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.window = 60;
  }

  draw(points = [], markers = [], now = 0, opts = null) {
    const { ctx, w, h } = setupCanvas(this.canvas, opts);
    ctx.clearRect(0, 0, w, h);

    const padL = 24;
    const padR = 8;
    const padT = 24;
    const padB = 18;
    const cw = w - padL - padR;
    const ch = h - padT - padB;
    if (cw <= 10 || ch <= 10) return;

    // 会话早期自适应窗口：不足 60 秒时用已积累的时长（最小 5 秒），避免左半边长期空白
    const win = Math.min(this.window, Math.max(5, now));
    const t0 = now - win;
    const xOf = (t) => padL + clamp01((t - t0) / win) * cw;
    const yOf = (v) => padT + ch - clamp01(v / 100) * ch;

    // 网格
    ctx.lineWidth = 1;
    ctx.font = '8px "Cascadia Code", Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const levels = [0, 25, 50, 75, 100];
    for (const lv of levels) {
      const y = yOf(lv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.strokeStyle = lv === 0 ? 'rgba(120,170,255,0.16)' : 'rgba(120,170,255,0.07)';
      ctx.stroke();
      if (lv % 50 === 0) {
        ctx.fillStyle = 'rgba(120,145,180,0.45)';
        ctx.fillText(String(lv), padL - 6, y);
      }
    }

    // 时间刻度
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const x = padL + frac * cw;
      ctx.fillStyle = 'rgba(120,145,180,0.4)';
      ctx.fillText(i === 4 ? 'now' : `-${Math.round(win * (1 - frac))}s`, x, h - padB + 4);
    }

    if (points.length < 2) {
      ctx.fillStyle = 'rgba(120,145,180,0.4)';
      ctx.font = '10px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(opts?.waitingText || (getLang() === 'en' ? 'Waiting for data…' : '等待数据流…'), padL + cw / 2, padT + ch / 2);
      return;
    }

    // 裁剪
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT - 2, cw, ch + 2);
    ctx.clip();

    // 压力线
    ctx.beginPath();
    let started = false;
    for (const p of points) {
      if (p.t < t0) continue;
      const x = xOf(p.t);
      const y = yOf(p.stress || 0);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    if (started) {
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = 'rgba(255,180,84,0.5)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 泄漏面积
    ctx.beginPath();
    let firstX = null;
    let lastX = null;
    for (const p of points) {
      if (p.t < t0) continue;
      const x = xOf(p.t);
      const y = yOf(p.leak || 0);
      if (firstX == null) { ctx.moveTo(x, padT + ch); ctx.lineTo(x, y); firstX = x; }
      else ctx.lineTo(x, y);
      lastX = x;
    }
    if (firstX != null && lastX != null) {
      ctx.lineTo(lastX, padT + ch);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, padT, 0, padT + ch);
      g.addColorStop(0, 'rgba(53,230,208,0.34)');
      g.addColorStop(1, 'rgba(53,230,208,0.01)');
      ctx.fillStyle = g;
      ctx.fill();
    }

    // 泄漏线
    ctx.beginPath();
    started = false;
    for (const p of points) {
      if (p.t < t0) continue;
      const x = xOf(p.t);
      const y = yOf(p.leak || 0);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    if (started) {
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(110,250,235,0.95)';
      ctx.shadowColor = 'rgba(53,230,208,0.6)';
      ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // 事件标记
    for (const m of markers) {
      if (m.t < t0) continue;
      const x = xOf(m.t);
      const y = padT + ch;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 6);
      ctx.strokeStyle = m.color || 'rgba(120,250,235,0.8)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y - 7.5, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = m.color || 'rgba(120,250,235,0.9)';
      ctx.fill();
    }

    ctx.restore();
  }
}

/* ============================================================
   small helpers
   ============================================================ */
export function valuesOf(rows) {
  const arr = new Array(EMOTIONS.length).fill(0);
  if (!rows) return arr;
  for (const r of rows) {
    const i = EMOTIONS.findIndex((e) => e.key === r.key);
    if (i >= 0) arr[i] = r.score;
  }
  return arr;
}
