/**
 * core-worker.js — 可选 Web Worker 推理后处理管线（EXT-D-01）
 *
 * 通过 `?worker=1` 启用：主线程完成拍照/关键点/门控/几何融合/基线扣除后，
 * 把逐帧准备数据发到 Worker，由 Worker 线程执行：
 *   MicroDetector.push（事件检测/左右通道/伪迹/CUSUM/滚动噪声）
 *   → decodeEmotions（情绪解码）→ currentLeak / blinkRate / 漂移比。
 * 结果回传主线程用于事件分组、指标与渲染；主线程只保留渲染与轻量状态更新。
 * 失败（不支持 Worker、模块加载/消息异常）时主流程自动回退主线程检测器。
 *
 * 兼容旧版 `frame` 消息（直接传 landmarks/blendshapes/matrix，由 Worker 调 computeAU）。
 */
import { computeAU, TRIGGER_AUS } from './au.js';
import { MicroDetector } from './detector.js';
import { decodeEmotions } from './psych.js';

let detector = new MicroDetector({ sensitivity: 1 });
let calibration = null;
let temporalMode = 'rule';
let sensitivity = 1;

function applyConfig(msg = {}) {
  if (typeof msg.sensitivity === 'number' && Number.isFinite(msg.sensitivity)) {
    sensitivity = msg.sensitivity;
    detector.setSensitivity(sensitivity);
  }
  if (msg.temporalMode) {
    temporalMode = msg.temporalMode === 'model' ? 'model' : 'rule';
    detector.setTemporalMode(temporalMode);
  }
  if (msg.calibration !== undefined) calibration = msg.calibration || null;
}

function resetDetector() {
  detector = new MicroDetector({ sensitivity, temporalMode });
  if (calibration) detector.applyCalibration(calibration);
}

function driftRatio() {
  if (!calibration?.au) return null;
  let sum = 0, n = 0;
  for (const key of TRIGGER_AUS) {
    const mad = calibration.au[key]?.mad || 0;
    const s = detector.state?.[key];
    if (mad > 0.004 && s && Number.isFinite(s.noiseEma)) {
      const est = Math.max(s.rollMad || 0, s.noiseEma || 0);
      sum += est / mad;
      n += 1;
    }
  }
  return n ? sum / n : null;
}

self.onmessage = (e) => {
  const msg = e.data || {};
  const { id, type } = msg;
  try {
    if (type === 'init') {
      applyConfig(msg);
      resetDetector();
      self.postMessage({ id, ok: true, role: 'worker', temporalMode, sensitivity });
      return;
    }
    if (type === 'config') {
      // 不重置包络，只同步灵敏度/时序模式/校准（与主线程 setSensitivity/applyCalibration 语义一致）
      applyConfig(msg);
      if (msg.calibration) detector.applyCalibration(calibration);
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'calibration') {
      calibration = msg.calibration || null;
      if (calibration) detector.applyCalibration(calibration);
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'reset') {
      resetDetector();
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'frame') {
      const f = msg.frame || {};
      if (f.prepared) {
        const res = detector.push({
          t: f.t,
          au: f.au || {},
          sides: f.sides || undefined,
          eyesClosed: f.eyesClosed || 0,
          stability: f.stability ?? 1,
          quality: f.quality ?? 1,
          gate: f.gate || undefined,
          context: f.context || undefined,
        });
        const liveDecode = decodeEmotions(f.auEff || f.au || {}, f.asym || {});
        self.postMessage({
          id, ok: true,
          events: res.events,
          live: res.live,
          maxActivation: res.maxActivation,
          liveDecode,
          currentLeak: detector.currentLeak(f.t),
          blinkRate: detector.blinkRate(),
          driftRatio: driftRatio(),
        });
        return;
      }
      // 旧版兼容：Worker 内直接由关键点计算 AU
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
        blinkRate: detector.blinkRate(),
        driftRatio: driftRatio(),
      });
      return;
    }
    self.postMessage({ id, ok: false, error: `Unknown message type: ${type}` });
  } catch (err) {
    if (type === 'frame') resetDetector();
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
