/**
 * layer-worker.js — EXT-D-02：叠加层 / 合成演示人脸的 OffscreenCanvas Worker 渲染
 *
 * 主线程通过 transferControlToOffscreen() 把 #overlay 与 #demoFace 移交给本 Worker；
 * 主线程只发送纯数据载荷（关键点、AU、包围盒、布局尺寸/DPR），Worker 复用
 * overlay-render.js / demo-render.js 的同一套 Canvas 2D 绘制函数并回传绘制次数与墨量统计。
 * 仅在 ?render=worker 且浏览器支持 OffscreenCanvas + module Worker + transferControlToOffscreen 时启用。
 */
import { drawDemoFaceContent } from './demo-render.js';
import { paintOverlay, paintNoFace } from './overlay-render.js';
import { setLang, tr } from './i18n.js';

let overlayCanvas = null;
let demoCanvas = null;
let overlayConfig = { groups: [], irisSets: [] };
let lang = 'zh';
let lastSampleAt = 0;
const stats = {
  overlayDraws: 0,
  demoDraws: 0,
  noFaceDraws: 0,
  overlayInk: 0,
  demoInk: 0,
  overlayW: 0,
  overlayH: 0,
  demoW: 0,
  demoH: 0,
  updatedAt: 0,
};

function sampleInk(canvas) {
  try {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    if (!ctx || !w || !h) return 0;
    const data = ctx.getImageData(0, 0, w, h).data;
    let sum = 0;
    for (let i = 3; i < data.length; i += 32) sum += data[i];
    return sum;
  } catch {
    return 0;
  }
}

function postStats(force = false) {
  const now = Date.now();
  if (!force && now - lastSampleAt < 350) return;
  lastSampleAt = now;
  stats.overlayInk = overlayCanvas ? sampleInk(overlayCanvas) : 0;
  stats.demoInk = demoCanvas ? sampleInk(demoCanvas) : 0;
  stats.overlayW = overlayCanvas ? overlayCanvas.width : 0;
  stats.overlayH = overlayCanvas ? overlayCanvas.height : 0;
  stats.demoW = demoCanvas ? demoCanvas.width : 0;
  stats.demoH = demoCanvas ? demoCanvas.height : 0;
  stats.updatedAt = now;
  self.postMessage({ type: 'stats', stats: { ...stats } });
}

function prepare(canvas, layout) {
  if (!canvas) return null;
  const width = Number(layout?.width) || 0;
  const height = Number(layout?.height) || 0;
  if (!(width > 0 && height > 0)) return null;
  const rawDpr = Number(layout?.dpr);
  const dpr = Number.isFinite(rawDpr) && rawDpr >= 1 && rawDpr <= 3 ? rawDpr : 1;
  const pw = Math.max(1, Math.round(width * dpr));
  const ph = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height, dpr };
}

function clearCanvas(canvas) {
  if (!canvas) return;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  } catch {}
}

self.onmessage = (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      overlayCanvas = msg.overlay || null;
      demoCanvas = msg.demo || null;
      overlayConfig = msg.config && Array.isArray(msg.config.groups)
        ? msg.config
        : { groups: [], irisSets: [] };
      lang = msg.lang === 'en' ? 'en' : 'zh';
      setLang(lang);
      self.postMessage({ type: 'ready', lang });
    } else if (msg.type === 'lang') {
      lang = msg.lang === 'en' ? 'en' : 'zh';
      setLang(lang);
    } else if (msg.type === 'overlay' && overlayCanvas) {
      const view = prepare(overlayCanvas, msg.layout);
      if (!view) return;
      const payload = { ...(msg.payload || {}), width: view.width, height: view.height };
      paintOverlay(view.ctx, payload, overlayConfig);
      stats.overlayDraws += 1;
      postStats();
    } else if (msg.type === 'noFace' && overlayCanvas) {
      const view = prepare(overlayCanvas, msg.layout);
      if (!view) return;
      paintNoFace(view.ctx, { width: view.width, height: view.height });
      stats.overlayDraws += 1;
      stats.noFaceDraws += 1;
      postStats();
    } else if (msg.type === 'demo' && demoCanvas) {
      const view = prepare(demoCanvas, msg.layout);
      if (!view) return;
      drawDemoFaceContent(
        demoCanvas,
        view.width,
        view.height,
        view.dpr,
        msg.frame,
        tr('demo.watermark', {}, 'SYNTHETIC SIGNAL · 合成演示信号'),
      );
      stats.demoDraws += 1;
      postStats();
    } else if (msg.type === 'clearOverlay') {
      clearCanvas(overlayCanvas);
    } else if (msg.type === 'clearDemo') {
      clearCanvas(demoCanvas);
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
