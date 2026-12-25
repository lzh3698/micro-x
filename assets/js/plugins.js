/**
 * plugins.js — 轻量插件机制（EXT-E-10）
 *
 * 允许在不修改核心代码的情况下扩展：情绪原型（proto）、报告附加区块（reportSection）、
 * 导出前置变换（transformExport）。插件需声明 name + version，注册时校验。
 * 用法（第三方脚本）：
 *   import { registerPlugin } from './assets/js/plugins.js';
 *   registerPlugin({ name: 'my-plugin', version: '1.0.0', hooks: { reportSection(state) { return '<p>...</p>'; } } });
 */
import { getLang } from './i18n.js';

const registry = new Map();
const pm = (zh, en) => (getLang() === 'en' ? en : zh);

export function registerPlugin(plugin) {
  if (!plugin || typeof plugin !== 'object') throw new Error(pm('插件必须是对象', 'Plugin must be an object'));
  const name = String(plugin.name || '').trim();
  const version = String(plugin.version || '').trim();
  if (!name || !version) throw new Error(pm('插件必须包含 name 与 version', 'Plugin must include name and version'));
  if (registry.has(name)) throw new Error(pm(`插件 ${name} 已注册`, `Plugin ${name} is already registered`));
  if (plugin.hooks && typeof plugin.hooks !== 'object') throw new Error(pm('插件 hooks 必须是对象', 'Plugin hooks must be an object'));
  registry.set(name, Object.freeze({ ...plugin, name, version }));
  return true;
}

export function unregisterPlugin(name) {
  return registry.delete(name);
}

export function listPlugins() {
  return [...registry.values()].map((p) => ({ name: p.name, version: p.version, hooks: Object.keys(p.hooks || {}) }));
}

/** 依次执行某个 hook；单个插件抛错不会中断主流程，错误写入 console.warn */
export function runHook(hookName, payload, fallback = undefined) {
  let result = fallback;
  for (const p of registry.values()) {
    const fn = p.hooks?.[hookName];
    if (typeof fn !== 'function') continue;
    try {
      const out = fn(payload, { name: p.name, version: p.version });
      if (out !== undefined) result = out;
    } catch (err) {
      console.warn(pm(`[MICRO-X] 插件 ${p.name} 的 ${hookName} 执行失败：`, `[MICRO-X] Plugin ${p.name} failed in hook ${hookName}:`), err);
    }
  }
  return result;
}

/** 合并插件提供的自定义情绪原型（附加到内置 8 类之后）
 * 已接入 getEmotionCatalog() / decodeEmotions() / localizedEmotionByLabel()：
 * 无效键、内置/neutral 冲突项由 getEmotionCatalog() 过滤。 */
export function pluginEmotionPrototypes() {
  const out = [];
  for (const p of registry.values()) {
    for (const emo of p.emotionPrototypes || []) {
      if (emo && emo.key && emo.proto) out.push(emo);
    }
  }
  return out;
}
