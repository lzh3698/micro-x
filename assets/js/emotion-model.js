/**
 * emotion-model.js — 数据驱动情绪模型推理（ACC-07）
 *
 * 支持加载离线训练导出的轻量 MLP（JSON 权重）在浏览器端零依赖推理：
 *   输入 16 个 AU 强度 → 标准化 → 隐层 tanh → 8 类情绪 softmax（温度缩放校准）→ 拒识判定。
 * 未加载模型时 decodeEmotions() 仍使用可解释的启发式原型，保持向后兼容。
 * 输出结构兼容 decodeEmotions()（rows/top/max/neutral/ambiguous），并额外提供
 * rejected、entropy、margin、model:'mlp' 字段；拒识时 top 回退为“平静/未定”。
 */
import { AU_KEYS } from './au.js';
import { EMOTIONS, NEUTRAL } from './psych.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const EMOTION_MAP_LOCAL = Object.fromEntries(EMOTIONS.map((e) => [e.key, e]));

function sigmoid(z) {
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

function softmax(logits) {
  const m = Math.max(...logits);
  const ex = logits.map((v) => Math.exp(v - m));
  const s = ex.reduce((a, b) => a + b, 0) || 1;
  return ex.map((v) => v / s);
}

function forward(model, x, temperature = 1) {
  const layers = model.layers || [];
  let h = x;
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const out = new Array(layer.b.length).fill(0);
    for (let j = 0; j < layer.b.length; j++) {
      let z = layer.b[j];
      const row = layer.W[j] || [];
      for (let i = 0; i < h.length; i++) z += (row[i] || 0) * h[i];
      out[j] = li < layers.length - 1 ? Math.tanh(z) : z;
    }
    h = out;
  }
  const logits = h.map((v) => v / Math.max(0.1, temperature));
  return { probs: softmax(logits), logits };
}

/** 校验并规范化模型 JSON；非法时抛出可读错误 */
export function createEmotionModel(def) {
  if (!def || typeof def !== 'object') throw new Error('情绪模型不是对象');
  const features = Array.isArray(def.features) ? def.features : AU_KEYS;
  const classes = Array.isArray(def.classes) ? def.classes : [];
  if (!classes.length) throw new Error('情绪模型缺少 classes');
  for (const c of classes) if (!EMOTION_MAP_LOCAL[c]) throw new Error(`情绪模型包含未知类别：${c}`);
  const layers = Array.isArray(def.layers) ? def.layers : [];
  if (!layers.length) throw new Error('情绪模型缺少 layers');
  let inDim = features.length;
  layers.forEach((layer, i) => {
    if (!layer || !Array.isArray(layer.W) || !Array.isArray(layer.b)) throw new Error(`layers[${i}] 格式错误`);
    if (layer.W.length !== layer.b.length) throw new Error(`layers[${i}] W/b 行数不一致`);
    if (layer.W.some((row) => !Array.isArray(row) || row.length !== inDim)) throw new Error(`layers[${i}] 输入维度应为 ${inDim}`);
    inDim = layer.b.length;
  });
  if (inDim !== classes.length) throw new Error(`输出维度 ${inDim} 与类别数 ${classes.length} 不一致`);
  const mean = Array.isArray(def.normalization?.mean) ? def.normalization.mean : new Array(features.length).fill(0);
  const std = Array.isArray(def.normalization?.std) ? def.normalization.std : new Array(features.length).fill(1);
  const model = {
    version: def.version ?? 1,
    type: 'mlp',
    features,
    classes,
    layers,
    normalization: { mean, std },
    temperature: Number.isFinite(def.temperature) ? def.temperature : 1,
    reject: {
      minConfidence: Number.isFinite(def.reject?.minConfidence) ? def.reject.minConfidence : 0.35,
      minMargin: Number.isFinite(def.reject?.minMargin) ? def.reject.minMargin : 0.05,
    },
    trainedOn: def.trainedOn || null,
    metrics: def.metrics || null,
    calibration: def.calibration || null,
  };
  model.predict = (au) => predictEmotionModel(model, au);
  return model;
}

/** 用模型做一帧/事件的 AU → 情绪推理（含温度校准与拒识） */
export function predictEmotionModel(model, au, _asym = {}) {
  const x = model.features.map((k, i) => {
    const raw = Number(au?.[k]) || 0;
    const m = Number(model.normalization.mean[i]) || 0;
    const s = Number(model.normalization.std[i]) || 1;
    return (raw - m) / (Math.abs(s) < 1e-6 ? 1 : s);
  });
  const { probs } = forward(model, x, model.temperature || 1);
  const rows = model.classes.map((key, i) => {
    const e = EMOTION_MAP_LOCAL[key];
    return { key: e.key, label: e.label, short: e.short, color: e.color, score: clamp01(probs[i] || 0) };
  }).sort((a, b) => b.score - a.score);
  const max = rows[0]?.score || 0;
  const second = rows[1]?.score || 0;
  const margin = max - second;
  // 熵（log 以类别数为底归一化到 0–1，越大越不确定）
  let entropy = 0;
  for (const p of probs) if (p > 1e-12) entropy -= p * Math.log(p);
  entropy = clamp01(entropy / Math.log(Math.max(2, rows.length)));
  const rejected = max < model.reject.minConfidence || margin < model.reject.minMargin;
  if (rejected) {
    return {
      rows,
      top: { ...NEUTRAL, score: clamp01(1 - max) },
      max,
      neutral: true,
      rejected: true,
      ambiguous: false,
      margin,
      entropy,
      model: 'mlp',
      coactivation: [],
      modelSummary: { classes: model.classes, temperature: model.temperature, trainedOn: model.trainedOn },
    };
  }
  return {
    rows,
    top: rows[0],
    max,
    neutral: false,
    rejected: false,
    ambiguous: margin < 0.08,
    margin,
    entropy,
    model: 'mlp',
    coactivation: [],
    modelSummary: { classes: model.classes, temperature: model.temperature, trainedOn: model.trainedOn },
  };
}

export { sigmoid };
