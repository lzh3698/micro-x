/**
 * delegate.js — 推理后端偏好与回退判定（EXT-D-02 纯函数部分）
 *
 * - ?delegate=cpu / gpu / auto（默认 auto；未知值回退 auto）
 * - delegateAttemptOrder：cpu 仅 CPU；auto/gpu 先尝试 GPU（WebGL/WebGL2）再回退 CPU
 * - delegateOutcome：统一给出 requested / delegate / fallback / forcedCpu，写入 engine 与导出 meta.model
 */

/** 规范化 URL/调用方传入的推理后端偏好：仅接受 cpu / gpu / auto，其余回退 auto */
export function normalizeDelegatePreference(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'cpu' || v === 'gpu' || v === 'auto' ? v : 'auto';
}

/** 创建 FaceLandmarker 时的 delegate 尝试顺序（GPU=MediaPipe 的 WebGL/WebGL2 后端，不是 WebGPU） */
export function delegateAttemptOrder(pref) {
  const p = normalizeDelegatePreference(pref);
  return p === 'cpu' ? ['CPU'] : ['GPU', 'CPU'];
}

/**
 * 根据偏好与实际使用的 backend 计算回退结果。
 * @param {string} pref CPU/GPU/auto 偏好
 * @param {'GPU'|'CPU'} used 实际创建成功的 MediaPipe delegate
 */
export function delegateOutcome(pref, used) {
  const requested = normalizeDelegatePreference(pref);
  const delegate = used === 'GPU' ? 'GPU' : 'CPU';
  let fallback = false;
  if (requested === 'auto') fallback = delegate === 'CPU';
  else if (requested === 'gpu') fallback = delegate !== 'GPU';
  return { requested, delegate, fallback, forcedCpu: requested === 'cpu' };
}
