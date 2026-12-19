/**
 * core index — microx-core 纯算法出口（EXT-D-08 / EXT-E-09）
 * 无 DOM 依赖，可在浏览器、Web Worker、Node.js 22+ 中导入。
 * 界面层请直接使用 assets/js/main.js（浏览器入口）。
 */
export { AU_DEFS, AU_KEYS, TRIGGER_AUS, computeAU, auLabel } from './au.js';
export { MicroDetector } from './detector.js';
export {
  EMOTIONS, EMOTION_MAP, decodeEmotions, buildReading, incongruenceBetween,
  computeStress, computeArousal, computeLoad,
} from './psych.js';
export { DETECTOR_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG } from './config.js';
export { RawFrameStore } from './raw-store.js';
export { TemporalHMM } from './temporal.js';
export { registerPlugin, unregisterPlugin, listPlugins, runHook, pluginEmotionPrototypes } from './plugins.js';
export { HeadHistory, createAppState, createMetrics, createStats, resetSessionRuntime, LIMITS } from './state.js';
export { validateSessionExport, validateBackup, migrateBackup } from './schema.js';
export { APP_VERSION, APP_VERSION_LABEL } from './version.js';
