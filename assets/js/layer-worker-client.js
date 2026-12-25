/**
 * layer-worker-client.js — EXT-D-02：叠加层 / 演示人脸 OffscreenCanvas Worker 客户端
 *
 * 把 #overlay 与 #demoFace 的控制权移交给 layer-worker.js；主线程只发送纯数据载荷
 * （关键点、AU、包围盒、布局尺寸/DPR、文本所需语言），不执行这两个画布的 Canvas 2D 绘制。
 * 不支持 OffscreenCanvas / module Worker / transferControlToOffscreen 时由 main.js 回退主线程绘制。
 */
import { dprCap } from './charts.js';

export class LayerWorkerClient {
  static supported() {
    return typeof Worker !== 'undefined'
      && typeof OffscreenCanvas !== 'undefined'
      && typeof HTMLCanvasElement !== 'undefined'
      && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';
  }

  constructor({
    overlayCanvas,
    demoFaceCanvas,
    getOverlaySize = null,
    overlayConfig = null,
    lang = 'zh',
    onStats = null,
    onError = null,
  } = {}) {
    this.overlayCanvas = overlayCanvas;
    this.demoFaceCanvas = demoFaceCanvas;
    this.getOverlaySize = getOverlaySize;
    this.overlayConfig = overlayConfig || { groups: [], irisSets: [] };
    this.lang = lang === 'en' ? 'en' : 'zh';
    this.onStats = onStats;
    this.onError = onError;
    this.worker = null;
    this.ready = false;
    this.failed = false;
    this.error = null;
    this.ownsOverlay = false;
    this.ownsDemo = false;
    this.lastOverlayLayout = null;
    this.lastDemoLayout = null;
    this._start();
  }

  _overlaySize() {
    let size = null;
    try {
      if (typeof this.getOverlaySize === 'function') size = this.getOverlaySize();
    } catch {
      size = null;
    }
    if (!size || !(Number(size.width) > 0) || !(Number(size.height) > 0)) {
      try {
        const r = this.overlayCanvas?.getBoundingClientRect?.();
        if (r) size = { width: r.width, height: r.height };
      } catch {
        size = null;
      }
    }
    if (!size) return null;
    const width = Number(size.width) || 0;
    const height = Number(size.height) || 0;
    if (!(width > 0 && height > 0)) return null;
    return { width, height };
  }

  _demoSize() {
    try {
      const r = this.demoFaceCanvas?.getBoundingClientRect?.();
      if (!r) return null;
      const width = Number(r.width) || 0;
      const height = Number(r.height) || 0;
      if (!(width > 0 && height > 0)) return null;
      return { width, height };
    } catch {
      return null;
    }
  }

  _start() {
    try {
      const worker = new Worker(new URL('./layer-worker.js', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onmessage = (e) => {
        const msg = e.data || {};
        if (msg.type === 'ready') this.ready = true;
        else if (msg.type === 'stats') { if (typeof this.onStats === 'function') this.onStats(msg.stats); }
        else if (msg.type === 'error') this._fail(msg.message || 'layer worker error');
      };
      worker.onerror = (e) => this._fail(String((e && e.message) || 'layer worker failed'));
      const overlayOff = this.overlayCanvas.transferControlToOffscreen();
      this.ownsOverlay = true;
      const demoOff = this.demoFaceCanvas.transferControlToOffscreen();
      this.ownsDemo = true;
      worker.postMessage({
        type: 'init',
        overlay: overlayOff,
        demo: demoOff,
        lang: this.lang,
        config: this.overlayConfig,
      }, [overlayOff, demoOff]);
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

  _post(msg) {
    if (!this.worker || this.failed) return;
    try {
      this.worker.postMessage(msg);
    } catch (err) {
      this._fail(String((err && err.message) || err));
    }
  }

  drawOverlay(payload) {
    const size = this._overlaySize();
    if (!size) return;
    const dpr = dprCap();
    this.lastOverlayLayout = {
      width: Math.max(1, Math.round(size.width * dpr)),
      height: Math.max(1, Math.round(size.height * dpr)),
    };
    this._post({ type: 'overlay', payload, layout: { width: size.width, height: size.height, dpr } });
  }

  drawNoFace() {
    const size = this._overlaySize();
    if (!size) return;
    const dpr = dprCap();
    this.lastOverlayLayout = {
      width: Math.max(1, Math.round(size.width * dpr)),
      height: Math.max(1, Math.round(size.height * dpr)),
    };
    this._post({ type: 'noFace', layout: { width: size.width, height: size.height, dpr } });
  }

  clearOverlay() {
    this._post({ type: 'clearOverlay' });
  }

  drawDemoFace(frame) {
    if (!frame) return;
    const size = this._demoSize();
    if (!size) return;
    const dpr = dprCap();
    this.lastDemoLayout = {
      width: Math.max(1, Math.round(size.width * dpr)),
      height: Math.max(1, Math.round(size.height * dpr)),
    };
    this._post({ type: 'demo', frame, layout: { width: size.width, height: size.height, dpr } });
  }

  clearDemoFace() {
    this._post({ type: 'clearDemo' });
  }

  setLang(lang) {
    this.lang = lang === 'en' ? 'en' : 'zh';
    this._post({ type: 'lang', lang: this.lang });
  }
}
