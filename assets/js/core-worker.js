/**
 * core-worker.js — 可选 Web Worker 推理后处理管线（EXT-D-01）
 * 把关键点 → AU 映射（computeAU）→ 事件检测（MicroDetector）→ 情绪解码（decodeEmotions）
 * 放到 Worker 线程执行；主线程只需传入 landmarks/blendshapes/matrix 并接收结果用于渲染。
 * 与 core-worker-client.js 配合使用；主页面默认仍为主线程管线（可通过 ?worker=1 切换见 README）。
 */
import { computeAU } from './au.js';
import { MicroDetector } from './detector.js';
import { decodeEmotions } from './psych.js';

let detector = new MicroDetector({ sensitivity: 1 });
let calibration = null;
let temporalMode = 'rule';

function resetDetector() {
  detector = new MicroDetector({ sensitivity: detector.sensitivity, temporalMode });
  if (calibration) detector.applyCalibration(calibration);
}

self.onmessage = (e) => {
  const msg = e.data || {};
  const { id, type } = msg;
  try {
    if (type === 'init') {
      if (typeof msg.sensitivity === 'number') detector.setSensitivity(msg.sensitivity);
      if (msg.temporalMode) { temporalMode = msg.temporalMode; detector.setTemporalMode(temporalMode); }
      if (msg.calibration) { calibration = msg.calibration; detector.applyCalibration(calibration); }
      resetDetector();
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'reset') { resetDetector(); self.postMessage({ id, ok: true }); return; }
    if (type === 'calibration') {
      calibration = msg.calibration || null;
      resetDetector();
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'frame') {
      const f = msg.frame || {};
      const auData = computeAU(f.landmarks, f.blendshapes, f.matrix, f.frameSize);
      const res = detector.push({
        t: f.t, au: auData.au, eyesClosed: auData.eyesClosed || 0,
        stability: f.stability ?? 1, quality: auData.quality ?? 1,
      });
      const liveDecode = decodeEmotions(auData.au, auData.asym || {});
      self.postMessage({
        id, ok: true,
        frame: { ...auData, t: f.t },
        events: res.events,
        live: res.live,
        maxActivation: res.maxActivation,
        liveDecode,
        currentLeak: detector.currentLeak(f.t),
      });
      return;
    }
    self.postMessage({ id, ok: false, error: `未知消息类型：${type}` });
  } catch (err) {
    if (type === 'frame') resetDetector();
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
