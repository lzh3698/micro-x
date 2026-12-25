/**
 * errors.js — 用户可读错误码（EXT-E-04）
 *
 * 错误码集中定义，UI toast 末尾追加 `[MX-EXXX]` 便于用户搜索
 * `docs/错误码.md`，诊断包导出最近的 codedErrors（不含任何人脸或逐帧数据）。
 * 本地单机版不发送任何崩溃/遥测数据。
 */
export const ERROR_CODES = Object.freeze({
  'MX-E001': '摄像头权限被拒绝（NotAllowedError）',
  'MX-E002': '未找到摄像头（NotFoundError）',
  'MX-E003': '摄像头被占用/启动失败',
  'MX-E004': '模型/运行时加载失败',
  'MX-E005': 'GPU 推理不可用，已回退 CPU',
  'MX-E006': '连续推理异常（errorCount ≥ 3）',
  'MX-E007': '摄像头断开/被系统回收（track ended）',
  'MX-E008': '本地存储（IndexedDB）不可用/读写失败',
  'MX-E009': '备份导入校验失败',
  'MX-E010': '截图生成失败',
  'MX-E011': '片段录制不可用/启动失败',
  'MX-E012': '服务端需要访问令牌（MICRO-X_TOKEN）',
  'MX-E013': '内存压力过高，已降级（关闭缩略图并提前抽稀逐帧缓存）',
  'MX-E014': '列表/情绪模型加载失败，已回退默认实现',
  'MX-E015': '图形上下文丢失（WebGL context lost）',
});

export const ERROR_CODES_EN = Object.freeze({
  'MX-E001': 'Camera permission denied (NotAllowedError)',
  'MX-E002': 'No camera found (NotFoundError)',
  'MX-E003': 'Camera busy / failed to start',
  'MX-E004': 'Model / runtime failed to load',
  'MX-E005': 'GPU inference unavailable; fell back to CPU',
  'MX-E006': 'Repeated inference errors (errorCount ≥ 3)',
  'MX-E007': 'Camera disconnected or reclaimed by the system (track ended)',
  'MX-E008': 'Local storage (IndexedDB) unavailable / read-write failed',
  'MX-E009': 'Backup import validation failed',
  'MX-E010': 'Snapshot generation failed',
  'MX-E011': 'Clip recording unavailable / failed to start',
  'MX-E012': 'Server requires an access token (MICRO-X_TOKEN)',
  'MX-E013': 'High memory pressure; degraded (thumbnails disabled and per-frame cache decimated)',
  'MX-E014': 'List / emotion model failed to load; fell back to default implementation',
  'MX-E015': 'Graphics context lost (WebGL context lost)',
});

export function isErrorCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_CODES, code);
}

export function describeErrorCode(code, lang = 'zh') {
  if (!isErrorCode(code)) return null;
  return lang === 'en' ? ERROR_CODES_EN[code] : ERROR_CODES[code];
}

/** 给用户提示追加错误码（已包含则原样返回） */
export function withErrorCode(message, code) {
  const msg = String(message ?? '');
  if (!isErrorCode(code) || msg.includes(`[${code}]`)) return msg;
  return `${msg} [${code}]`;
}

export function errorCodeForCamera(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'MX-E001';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'MX-E002';
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'OverconstrainedError') return 'MX-E003';
  return 'MX-E003';
}

export function recordError(state, code, message, extra = {}) {
  if (!isErrorCode(code)) return null;
  const entry = {
    code,
    message: String(message ?? ''),
    at: new Date().toISOString(),
    mode: state?.mode || 'idle',
    ...extra,
  };
  if (state) {
    if (!Array.isArray(state.errorLog)) state.errorLog = [];
    state.errorLog.push(entry);
    if (state.errorLog.length > 50) state.errorLog.shift();
  }
  return entry;
}
