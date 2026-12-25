/**
 * chart-worker-client.js — EXT-D-02：OffscreenCanvas 图表 Worker 客户端
 *
 * 把 #radar / #curve 的控制权移交给 render-worker.js（只绘制雷达图与时间曲线），
 * 对外暴露与 RadarChart / CurveChart 相同的调用方式（client.radar / client.curve），
 * 主线程不再执行图表 Canvas 2D 绘制。不支持 OffscreenCanvas / module Worker /
 * transferControlToOffscreen 的环境由 main.js 回退主线程绘制（supported() 判定）。
 */
import { dprCap } from './charts.js';

export class ChartWorkerClient {
  static supported() {
    return typeof Worker !== 'undefined'
      && typeof OffscreenCanvas !== 'undefined'
      && typeof HTMLCanvasElement !== 'undefined'
      && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';
  }

  constructor({ radarCanvas, curveCanvas, lang = 'zh', onStats = null, onError = null } = {}) {
    this.radarCanvas = radarCanvas;
    this.curveCanvas = curveCanvas;
    this.lang = lang === 'en' ? 'en' : 'zh';
    this.onStats = onStats;
    this.onError = onError;
    this.ready = false;
    this.failed = false;
    this.error = null;
    this.worker = null;
    this._sizes = { radar: { width: 240, height: 200 }, curve: { width: 240, height: 160 } };
    this._sizeAt = 0;

    const self = this;
    // 与 RadarChart 相同的可写属性接口；draw 时把累计状态发送给 Worker 平滑绘制
    this.radar = {
      values: [0, 0, 0, 0, 0, 0, 0, 0],
      ghost: [0, 0, 0, 0, 0, 0, 0, 0],
      draw(values, ghostValues, dt = 0.085) {
        if (Array.isArray(values)) {
          for (let i = 0; i < this.values.length; i++) this.values[i] = Number(values[i]) || 0;
        }
        if (Array.isArray(ghostValues)) {
          for (let i = 0; i < this.ghost.length; i++) this.ghost[i] = Number(ghostValues[i]) || 0;
        }
        self.drawRadar(this.values, this.ghost, dt);
      },
    };
    this.curve = {
      window: 60,
      draw(points = [], markers = [], now = 0) {
        self.drawCurve(points, markers, now, this.window);
      },
    };
    this._start();
  }

  _measure() {
    const measure = (canvas, fallbackW, fallbackH) => {
      try {
        const r = canvas.getBoundingClientRect();
        return {
          width: Math.max(120, Math.round(r.width || canvas.clientWidth || fallbackW)),
          height: Math.max(100, Math.round(r.height || canvas.clientHeight || fallbackH)),
        };
      } catch {
        return { width: fallbackW, height: fallbackH };
      }
    };
    this._sizes = {
      radar: measure(this.radarCanvas, 240, 200),
      curve: measure(this.curveCanvas, 240, 160),
    };
    this._sizeAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  _sizeNow() {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // 与 REV-29 一致：缓存布局尺寸，每 600ms 才重新测量一次（页面缩放/窗口变化可被跟随）
    if (!this._sizeAt || now - this._sizeAt > 600) this._measure();
    return this._sizes;
  }

  _start() {
    try {
      this._measure();
      const worker = new Worker(new URL('./render-worker.js', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onmessage = (e) => {
        const msg = e.data || {};
        if (msg.type === 'ready') this.ready = true;
        else if (msg.type === 'stats') { if (typeof this.onStats === 'function') this.onStats(msg.stats); }
        else if (msg.type === 'error') this._fail(msg.message || 'chart worker error');
      };
      worker.onerror = (e) => this._fail(String((e && e.message) || 'chart worker failed'));
      const radarOff = this.radarCanvas.transferControlToOffscreen();
      const curveOff = this.curveCanvas.transferControlToOffscreen();
      worker.postMessage({
        type: 'init', radar: radarOff, curve: curveOff, lang: this.lang, dpr: dprCap(),
      }, [radarOff, curveOff]);
    } catch (err) {
      this._fail(String((err && err.message) || err));
    }
  }

  _fail(message) {
    if (this.failed) return;
    this.failed = true;
    this.error = message;
    if (typeof this.onError === 'function') this.onError(message);
  }

  setLang(lang) {
    this.lang = lang === 'en' ? 'en' : 'zh';
    if (this.worker && !this.failed) this.worker.postMessage({ type: 'lang', lang: this.lang });
  }

  _post(msg) {
    if (!this.worker || this.failed) return;
    try { this.worker.postMessage(msg); } catch (err) { this._fail(String((err && err.message) || err)); }
  }

  drawRadar(values, ghost, dt = 0.085) {
    const size = this._sizeNow().radar;
    const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    this._post({
      type: 'radar', values: Array.isArray(values) ? values.slice() : null, ghost: Array.isArray(ghost) ? ghost.slice() : null, dt,
      opts: { width: size.width, height: size.height, dpr: dprCap(), reduceMotion: !!reduceMotion },
    });
  }

  drawCurve(points, markers, now, windowSec = 60) {
    const size = this._sizeNow().curve;
    // 曲线只绘制最近窗口内的点：主线程先截取尾部，避免高频 postMessage 传输整段历史
    const win = Math.max(5, Number(windowSec) || 60);
    const pts = [];
    for (let i = points.length - 1; i >= 0 && pts.length < 400; i--) {
      const p = points[i];
      if (p && Number.isFinite(p.t) && p.t >= now - win - 1) pts.push(p);
    }
    pts.reverse();
    const ms = [];
    for (let i = markers.length - 1; i >= 0 && ms.length < 80; i--) {
      const m = markers[i];
      if (m && Number.isFinite(m.t) && m.t >= now - win) ms.push(m);
    }
    ms.reverse();
    this._post({
      type: 'curve', points: pts, markers: ms, now, window: win,
      opts: { width: size.width, height: size.height, dpr: dprCap() },
    });
  }
}
