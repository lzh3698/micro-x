/**
 * face-engine.js — MediaPipe FaceLandmarker 封装
 *
 * 使用本地 vendored 的 tasks-vision 运行时与 face_landmarker.task 模型，
 * 推理完全在浏览器内完成，不依赖 CDN。
 */

import { FaceLandmarker, FilesetResolver } from '../../vendor/tasks-vision/vision_bundle.js';

const WASM_PATH = new URL('../../vendor/tasks-vision/wasm', import.meta.url).href;
const MODEL_PATH = new URL('../../models/face_landmarker.task', import.meta.url).href;

let filesetPromise = null;
let modelHashPromise = null;
let modelManifestPromise = null;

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

  static async create({ onStage, numFaces = 2 } = {}) {
    onStage?.('加载视觉运行时…');
    const fileset = await getFileset();

    const options = (delegate) => ({
      baseOptions: {
        modelAssetPath: MODEL_PATH,
        delegate,
      },
      runningMode: 'VIDEO',
      // EXT-B-11 / EXT-G-02：最多检测 2 张脸，只分析主体（最大人脸），但可感知旁观者并提示
      numFaces: Math.max(1, Math.min(5, numFaces | 0 || 1)),
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    let landmarker;
    let delegate = 'GPU';
    try {
      onStage?.('加载面部模型 (GPU)…');
      landmarker = await FaceLandmarker.createFromOptions(fileset, options('GPU'));
    } catch (err) {
      console.warn('[MICRO-X] GPU 推理不可用，回退 CPU：', err);
      onStage?.('GPU 不可用，回退 CPU…');
      delegate = 'CPU';
      landmarker = await FaceLandmarker.createFromOptions(fileset, options('CPU'));
    }

    const engine = new FaceEngine(landmarker);
    engine.delegate = delegate;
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

    const faces = res?.faceLandmarks || [];
    if (!faces.length) return null;
    // 主体选择：取包围盒面积最大的人脸；其余人脸只用于计数与旁观者提示，不输出其 AU/事件
    let best = 0;
    let bestArea = -1;
    for (let i = 0; i < faces.length; i++) {
      const lm = faces[i];
      if (!lm || !lm.length) continue;
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const p of lm) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const area = (maxX - minX) * (maxY - minY);
      if (area > bestArea) { bestArea = area; best = i; }
    }
    const landmarks = faces[best];
    if (!landmarks || !landmarks.length) return null;

    return {
      landmarks,
      blendshapes: res.faceBlendshapes?.[best]?.categories || [],
      matrix: res.facialTransformationMatrixes?.[best]?.data || null,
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
