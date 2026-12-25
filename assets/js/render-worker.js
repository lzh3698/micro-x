/**
 * render-worker.js — EXT-D-02：雷达图/时间曲线的 OffscreenCanvas Worker 渲染
 *
 * 主线程通过 transferControlToOffscreen() 把 #radar / #curve 移交给本 Worker，
 * 复用 charts.js 的 RadarChart / CurveChart 绘制逻辑（传入尺寸/DPR，不访问 DOM），
 * 并在节流采样中回传绘制次数与非空像素墨量（ink），供诊断/回归测试确认确实在绘制。
 * 仅在 ?render=worker 且浏览器支持 OffscreenCanvas + module Worker 时启用；失败不影响分析链路。
 */
import { RadarChart, CurveChart } from './charts.js';
import { EMOTIONS } from './psych.js';

let radar = null;
let curve = null;
let radarCanvas = null;
let curveCanvas = null;
let lang = 'zh';
let lastSampleAt = 0;
const stats = { radarDraws: 0, curveDraws: 0, radarInk: 0, curveInk: 0, updatedAt: 0 };

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function radarLabels() {
  return EMOTIONS.map((e) => `${e.glyph || ''}${lang === 'en' ? (e.labelEn || e.short) : e.short}`);
}

function sampleInk(canvas) {
  try {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    if (!ctx || !w || !h) return 0;
    const data = ctx.getImageData(0, 0, w, h).data;
    let sum = 0;
    // 每 8 个像素取一个 alpha 通道，足以区分“空白画布”与“有绘制内容”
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
  stats.radarInk = radarCanvas ? sampleInk(radarCanvas) : 0;
  stats.curveInk = curveCanvas ? sampleInk(curveCanvas) : 0;
  stats.updatedAt = now;
  self.postMessage({
    type: 'stats',
    stats: {
      ...stats,
      radarW: radarCanvas ? radarCanvas.width : 0,
      radarH: radarCanvas ? radarCanvas.height : 0,
      curveW: curveCanvas ? curveCanvas.width : 0,
      curveH: curveCanvas ? curveCanvas.height : 0,
    },
  });
}

self.onmessage = (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === 'init') {
      radarCanvas = msg.radar;
      curveCanvas = msg.curve;
      lang = msg.lang === 'en' ? 'en' : 'zh';
      radar = new RadarChart(radarCanvas);
      radar.labels = radarLabels();
      curve = new CurveChart(curveCanvas);
      self.postMessage({ type: 'ready', lang, radarW: radarCanvas.width, radarH: radarCanvas.height });
    } else if (msg.type === 'lang') {
      lang = msg.lang === 'en' ? 'en' : 'zh';
      if (radar) radar.labels = radarLabels();
    } else if (msg.type === 'radar' && radar) {
      const o = msg.opts || {};
      const vals = Array.isArray(msg.values) ? msg.values : null;
      const ghost = Array.isArray(msg.ghost) ? msg.ghost : null;
      radar.draw(
        vals ? vals.map(clamp01) : null,
        ghost ? ghost.map(clamp01) : null,
        Number.isFinite(msg.dt) ? msg.dt : 0.085,
        { width: o.width, height: o.height, dpr: o.dpr, reduceMotion: !!o.reduceMotion, labels: radar.labels },
      );
      stats.radarDraws += 1;
      postStats();
    } else if (msg.type === 'curve' && curve) {
      const o = msg.opts || {};
      if (Number.isFinite(msg.window)) curve.window = msg.window;
      curve.draw(
        Array.isArray(msg.points) ? msg.points : [],
        Array.isArray(msg.markers) ? msg.markers : [],
        Number.isFinite(msg.now) ? msg.now : 0,
        {
          width: o.width, height: o.height, dpr: o.dpr,
          waitingText: lang === 'en' ? 'Waiting for data…' : '等待数据流…',
        },
      );
      stats.curveDraws += 1;
      postStats();
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
