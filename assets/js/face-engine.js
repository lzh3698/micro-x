/**
 * face-engine.js — MediaPipe FaceLandmarker 封装
 *
 * 使用本地 vendored 的 tasks-vision 运行时与 face_landmarker.task 模型，
 * 推理完全在浏览器内完成，不依赖 CDN。
 */

import { FaceLandmarker, FilesetResolver } from '../../vendor/tasks-vision/vision_bundle.js';
import { normalizeDelegatePreference, delegateAttemptOrder, delegateOutcome } from './delegate.js';
import { getLang } from './i18n.js';

const WASM_PATH = new URL('../../vendor/tasks-vision/wasm', import.meta.url).href;
const MODEL_PATH = new URL('../../models/face_landmarker.task', import.meta.url).href;

let filesetPromise = null;
let modelHashPromise = null;
let modelManifestPromise = null;

/**
 * EXT-D-02：WebGPU 能力探测（仅评估与记录，不改变 MediaPipe 后端）。
 * 本地 vendored tasks-vision 的 delegate 仅支持 'GPU'（WebGL/WebGL2）与 'CPU'，尚无 WebGPU delegate；
 * 探测结果写入 engine.webgpu 并随 JSON meta.model.webgpu 导出，为后续切换 WebGPU 运行时留出可观测字段。
 */
export async function probeWebGpu() {
  const out = { supported: false, adapterAvailable: false, vendor: null, architecture: null, note: 'navigator.gpu unavailable' };
  try {
    if (typeof navigator === 'undefined' || !navigator.gpu) return out;
    out.supported = true;
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 1200));
    const adapter = await Promise.race([navigator.gpu.requestAdapter?.().catch(() => null), timeout]);
    if (!adapter) {
      out.note = 'navigator.gpu present but no adapter returned';
      return out;
    }
    out.adapterAvailable = true;
    try {
      const info = adapter.info || (typeof adapter.requestAdapterInfo === 'function' ? await adapter.requestAdapterInfo() : null);
      if (info) {
        out.vendor = info.vendor || null;
        out.architecture = info.architecture || null;
      }
    } catch {}
    out.note = 'WebGPU adapter available; vendored tasks-vision delegate still uses GPU=WebGL2 (WebGPU delegate not wired)';
  } catch (err) {
    out.note = `probe failed: ${err?.message || err}`;
  }
  return out;
}

/** 读取模型清单（版本/期望 SHA-256），用于完整性与版本回滚校验（EXT-B-08） */
async function getModelManifest() {
  if (!modelManifestPromise) {
    modelManifestPromise = (async () => {
      try {
        const res = await fetch(new URL('../../models/model-manifest.json', import.meta.url).href);
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    })();
  }
  return modelManifestPromise;
}

/** 计算模型文件 SHA-256，用于报告/导出的可复现性元数据 */
async function getModelHash() {
  if (!modelHashPromise) {
    modelHashPromise = (async () => {
      const res = await fetch(MODEL_PATH);
      if (!res.ok) throw new Error(`model fetch ${res.status}`);
      const buf = await res.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    })().catch(() => {
      modelHashPromise = null;
      return null;
    });
  }
  return modelHashPromise;
}

async function getFileset() {
  if (!filesetPromise) {
    filesetPromise = FilesetResolver.forVisionTasks(WASM_PATH).catch((err) => {
      filesetPromise = null;
      throw err;
    });
  }
  return filesetPromise;
}

export class FaceEngine {
  constructor(landmarker) {
    this.landmarker = landmarker;
    this.lastTs = 0;
    this.delegate = 'GPU';
    this.errorCount = 0;
    this.lastErrorAt = 0;
  }

  static async create({ onStage, numFaces = 2, delegate = 'auto' } = {}) {
    onStage?.('加载视觉运行时…');
    const fileset = await getFileset();
    const webgpuPromise = probeWebGpu();

    const options = (delegateName) => ({
      baseOptions: {
        modelAssetPath: MODEL_PATH,
        delegate: delegateName,
      },
      runningMode: 'VIDEO',
      // EXT-B-11 / EXT-G-02：默认最多检测 2 张脸；EXT-A-01 多人脸模式可请求 2~5 张
      numFaces: Math.max(1, Math.min(5, numFaces | 0 || 1)),
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    // EXT-D-02：?delegate=auto|gpu|cpu —— auto/gpu 先尝试 GPU（WebGL）失败回退 CPU；cpu 直接跳过 GPU
    const pref = normalizeDelegatePreference(delegate);
    const order = delegateAttemptOrder(pref);
    let landmarker = null;
    let delegateUsed = 'CPU';
    let lastErr = null;
    for (const d of order) {
      try {
        onStage?.(d === 'GPU' ? '加载面部模型 (GPU)…' : '加载面部模型 (CPU)…');
        landmarker = await FaceLandmarker.createFromOptions(fileset, options(d));
        delegateUsed = d;
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        console.warn(`[MICRO-X] ${d} 推理不可用：`, err);
      }
    }
    if (!landmarker) throw lastErr || new Error(getLang() === 'en' ? 'FaceLandmarker creation failed' : 'FaceLandmarker 创建失败');
    const outcome = delegateOutcome(pref, delegateUsed);

    const engine = new FaceEngine(landmarker);
    engine.delegate = delegateUsed;
    engine.delegateRequested = outcome.requested;
    engine.delegateFallback = outcome.fallback;
    engine.delegateForcedCpu = outcome.forcedCpu;
    engine.delegateAttempts = order.slice();
    engine.webgpu = await webgpuPromise;
    engine.modelAsset = 'models/face_landmarker.task';
    engine.modelHash = await getModelHash();
    const manifest = await getModelManifest();
    engine.modelVersion = manifest?.version || 'unknown';
    engine.modelExpectedHash = manifest?.sha256 || null;
    engine.modelIntegrity = !manifest?.sha256 || !engine.modelHash
      ? 'unknown'
      : (manifest.sha256 === engine.modelHash ? 'verified' : 'mismatch');
    if (engine.modelIntegrity === 'mismatch') {
      console.warn('[MICRO-X] 模型文件 SHA-256 与 models/model-manifest.json 不一致，请确认是否替换过模型');
    }
    onStage?.('模型就绪');
    return engine;
  }

  /**
   * @param {HTMLVideoElement} video
   * @param {number} tsMs 单调递增的毫秒时间戳
   */
  detect(video, tsMs) {
    if (!this.landmarker) return null;
    const ts = Math.max(tsMs, this.lastTs + 0.01);
    this.lastTs = ts;

    let res;
    try {
      res = this.landmarker.detectForVideo(video, ts);
      this.errorCount = 0;
    } catch (err) {
      this.errorCount += 1;
      const now = performance.now();
      // 限流：持续失败时不要每帧刷日志
      if (now - this.lastErrorAt > 1000) {
        this.lastErrorAt = now;
        console.warn(`[MICRO-X] detectForVideo failed (${this.errorCount} 次):`, err);
      }
      return null;
    }

    const rawFaces = res?.faceLandmarks || [];
    if (!rawFaces.length) return null;
    // EXT-B-11：返回全部人脸的包围盒/关键点/系数，由主程序决定分析主体与旁观者遮罩。
    // bbox 在此内联计算，避免 face-engine 依赖主程序模块。
    const faces = [];
    for (let i = 0; i < rawFaces.length; i++) {
      const lm = rawFaces[i];
      if (!lm || !lm.length) continue;
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const p of lm) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const w = Math.max(0, maxX - minX), h = Math.max(0, maxY - minY);
      faces.push({
        landmarks: lm,
        blendshapes: res.faceBlendshapes?.[i]?.categories || [],
        matrix: res.facialTransformationMatrixes?.[i]?.data || null,
        bbox: { minX, minY, maxX, maxY, w, h, area: w * h, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 },
      });
    }
    if (!faces.length) return null;
    // 默认主体：包围盒面积最大的人脸（主程序可依据点击/轨迹改选其它人脸）
    let best = 0, bestArea = -1;
    for (let i = 0; i < faces.length; i++) {
      if (faces[i].bbox.area > bestArea) { bestArea = faces[i].bbox.area; best = i; }
    }
    const subject = faces[best];
    return {
      faces,
      subjectIndex: best,
      landmarks: subject.landmarks,
      blendshapes: subject.blendshapes,
      matrix: subject.matrix,
      faceCount: faces.length,
    };
  }

  close() {
    try {
      this.landmarker?.close();
    } catch {}
    this.landmarker = null;
  }
}
