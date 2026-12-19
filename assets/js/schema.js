/**
 * schema.js — 运行时 schema 校验（EXT-E-01）
 * 用于校验导出的会话 JSON、备份文件与配置对象，失败时返回可读错误列表。
 * 数据格式版本：会话导出 version/exportVersion = 1；不兼容字段通过 migrate 补默认值。
 */
export function validateSessionExport(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object') return { ok: false, errors: ['不是对象'] };
  if (obj.app !== 'MICRO-X') errors.push('app 必须为 MICRO-X');
  if (typeof obj.version !== 'string') errors.push('缺少 version');
  if (!obj.summary || typeof obj.summary !== 'object') errors.push('缺少 summary');
  if (!Array.isArray(obj.events)) errors.push('events 必须为数组');
  else {
    obj.events.forEach((e, i) => {
      if (!e || typeof e !== 'object') { errors.push(`events[${i}] 不是对象`); return; }
      if (typeof e.startSec !== 'number') errors.push(`events[${i}].startSec 应为数字`);
      if (typeof e.peak !== 'number') errors.push(`events[${i}].peak 应为数字`);
    });
  }
  if (obj.meta && obj.meta.config && !obj.meta.config.detector) errors.push('meta.config.detector 缺失');
  return { ok: errors.length === 0, errors };
}

export function validateBackup(pack) {
  const errors = [];
  if (!pack || typeof pack !== 'object') return { ok: false, errors: ['不是对象'] };
  if (pack.app !== 'MICRO-X') errors.push('app 必须为 MICRO-X');
  if (!Array.isArray(pack.profiles)) errors.push('profiles 必须为数组');
  if (!Array.isArray(pack.sessions)) errors.push('sessions 必须为数组');
  if (pack.exportVersion !== 1) errors.push(`不支持的导出格式版本：${pack.exportVersion}`);
  return { ok: errors.length === 0, errors };
}

/** 备份格式迁移入口：当前仅 v1，后续版本在此升级字段并返回新对象 */
export function migrateBackup(pack) {
  if (!pack || typeof pack !== 'object') throw new Error('备份格式不正确');
  if (pack.exportVersion == null) return { ...pack, exportVersion: 1 };
  return pack;
}
