/**
 * core-worker-client.js — core-worker.js 的主线程客户端（EXT-D-01）
 *
 * 用法：
 *   const client = new CoreWorkerClient();
 *   await client.init({ sensitivity: 1, calibration, temporalMode: 'rule' });
 *   const out = await client.frame({ t, landmarks, blendshapes, matrix, frameSize });
 *   // out.frame.au / out.events / out.live / out.liveDecode / out.currentLeak
 *   client.terminate();
 */
import { getLang } from './i18n.js';

export class CoreWorkerClient {
  constructor(workerUrl = new URL('./core-worker.js', import.meta.url)) {
    if (typeof Worker === 'undefined') throw new Error(getLang() === 'en' ? 'Web Workers are not supported in this environment' : '当前环境不支持 Web Worker');
    this.worker = new Worker(workerUrl, { type: 'module' });
    this.seq = 0;
    this.pending = new Map();
    this.worker.onmessage = (e) => {
      const m = e.data || {};
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m);
      else p.reject(new Error(m.error || 'worker error'));
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || 'worker error'));
      this.pending.clear();
    };
  }

  request(type, payload = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload });
    });
  }

  init({ sensitivity = 1, calibration = null, temporalMode = 'rule' } = {}) {
    return this.request('init', { sensitivity, calibration, temporalMode });
  }

  config(payload = {}) {
    return this.request('config', payload);
  }
  setCalibration(calibration) { return this.request('calibration', { calibration }); }
  reset() { return this.request('reset'); }
  frame(frame) { return this.request('frame', { frame }); }
  terminate() { try { this.worker.terminate(); } catch {} this.pending.clear(); }
}
