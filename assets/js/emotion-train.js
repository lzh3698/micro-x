/**
 * emotion-train.js — 离线情绪 MLP 训练与评估纯函数（ACC-07 / ACC-12 / ACC-18）
 *
 * 供 Node 脚本复用（浏览器不加载本模块）：
 *  - makeSyntheticEmotionSamples：合成原型-噪声数据集（仅冒烟/工具链验证，禁止代表真实准确率）
 *  - trainEmotionMlp：16 AU → 标准化 → tanh 隐层 → 8 类 softmax（Adam 全批量）+ 验证集温度缩放（NLL 网格）
 *  - evaluateEmotionMlp：在给定样本上评估已训练模型（accuracy / balanced accuracy / NLL / ECE / 每类召回）
 *
 * 划分规则（与 scripts/train_emotion_model.mjs 旧实现一致）：
 *  - 若样本含 subject：按受试者划分，排序后最后 20%（至少 1 个）受试者作验证集用于温度缩放；
 *  - 否则按确定性随机 80/20 划分；
 *  - 标准化与温度缩放只使用训练集/验证集，不接触留出测试受试者（LOSO 由 scripts/loso_eval.mjs 调用）。
 */
import { AU_KEYS } from './au.js';
import { EMOTIONS } from './psych.js';
import { reliabilityBins } from './reliability.js';

export const EMOTION_CLASSES = EMOTIONS.map((e) => e.key);

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 合成原型-噪声数据集（默认 6 受试者 × 8 类 × 60 条；subjects/perClass 可调，用于冒烟与 LOSO 工具测试） */
export function makeSyntheticEmotionSamples({ seed = 42, subjects = 6, perClass = 60 } = {}) {
  const rng = mulberry32(seed);
  const gauss = (sd) => {
    const u = Math.max(1e-9, rng());
    const v = Math.max(1e-9, rng());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * sd;
  };
  const subjCount = Math.max(2, subjects | 0);
  const samples = [];
  for (const e of EMOTIONS) {
    for (let i = 0; i < perClass; i++) {
      const au = {};
      for (const k of AU_KEYS) au[k] = Math.max(0, 0.02 + gauss(0.012));
      for (const [k, w] of Object.entries(e.proto)) {
        au[k] = Math.max(0, w * (0.3 + rng() * 0.75) + gauss(0.025));
      }
      // 少量随机共激活/干扰，避免模型退化为单 AU 查表
      const extraKeys = AU_KEYS.slice(0, 8);
      const flap = extraKeys[Math.floor(rng() * extraKeys.length)];
      if (rng() < 0.25) au[flap] = Math.max(au[flap] || 0, rng() * 0.2);
      samples.push({ au, emotion: e.key, subject: `syn-${i % subjCount}` });
    }
  }
  return samples;
}

/**
 * 训练轻量 MLP 并在内部验证集上做温度缩放。
 * @param {Array<{au:Object<string,number>, emotion:string, subject?:string|null}>} samples 已规范化为 key 的样本
 * @param {{epochs?:number,hidden?:number,lr?:number,l2?:number,seed?:number,datasetName?:string,syntheticOnly?:boolean,note?:string}} [opts]
 */
export function trainEmotionMlp(samples, opts = {}) {
  const all = Array.isArray(samples) ? samples.filter((s) => s && s.au && EMOTION_CLASSES.includes(s.emotion)) : [];
  if (!all.length) throw new Error('训练样本为空或 emotion 不在 8 类情绪内');
  const epochs = Math.max(5, Number(opts.epochs) | 0 || 180);
  const hidden = Math.max(2, Number(opts.hidden) | 0 || 12);
  const lr = Number(opts.lr) || 0.02;
  const l2 = Number(opts.l2) || 1e-3;
  const seed = Number(opts.seed) || 42;
  const classes = EMOTION_CLASSES.slice();
  const rng = mulberry32(seed);
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const withSubject = all.some((s) => s.subject != null);
  let train;
  let val;
  let valSubjects = [];
  if (withSubject) {
    const subjects = [...new Set(all.map((s) => s.subject).filter((x) => x != null).map(String))].sort();
    const valCount = Math.max(1, Math.round(subjects.length * 0.2));
    valSubjects = subjects.slice(-valCount);
    const valSet = new Set(valSubjects);
    train = all.filter((s) => s.subject == null || !valSet.has(String(s.subject)));
    val = all.filter((s) => s.subject != null && valSet.has(String(s.subject)));
    if (!train.length || !val.length) {
      const sh = shuffle(all);
      const cut = Math.floor(sh.length * 0.8);
      train = sh.slice(0, cut); val = sh.slice(cut);
    }
  } else {
    const sh = shuffle(all);
    const cut = Math.max(1, Math.floor(sh.length * 0.8));
    train = sh.slice(0, cut); val = sh.slice(cut);
  }

  const nIn = AU_KEYS.length;
  const nOut = classes.length;
  const toX = (s) => AU_KEYS.map((k) => Number(s.au[k]) || 0);
  const Xtr = train.map(toX);
  const ytr = train.map((s) => classes.indexOf(s.emotion));
  const Xva = val.map(toX);
  const yva = val.map((s) => classes.indexOf(s.emotion));

  // 标准化参数（仅用训练集）
  const mean = new Array(nIn).fill(0);
  const std = new Array(nIn).fill(0);
  for (const x of Xtr) for (let i = 0; i < nIn; i++) mean[i] += x[i];
  for (let i = 0; i < nIn; i++) mean[i] /= Xtr.length;
  for (const x of Xtr) for (let i = 0; i < nIn; i++) std[i] += (x[i] - mean[i]) ** 2;
  for (let i = 0; i < nIn; i++) std[i] = Math.sqrt(std[i] / Xtr.length) || 1;
  const norm = (x) => x.map((v, i) => (v - mean[i]) / std[i]);

  // 初始化网络：W1 [hidden][nIn], b1 [hidden], W2 [nOut][hidden], b2 [nOut]
  const gInit = (fanIn) => (rng() - 0.5) * 2 * Math.sqrt(6 / fanIn);
  const W1 = Array.from({ length: hidden }, () => Array.from({ length: nIn }, () => gInit(nIn)));
  const b1 = new Array(hidden).fill(0);
  const W2 = Array.from({ length: nOut }, () => Array.from({ length: hidden }, () => gInit(hidden)));
  const b2 = new Array(nOut).fill(0);

  // Adam 状态
  const params = [];
  const adamM = [];
  const adamV = [];
  function register(param) { params.push(param); adamM.push(0); adamV.push(0); }
  const regMatrix = (M) => M.forEach((row) => row.forEach((_, i) => register({ arr: row, idx: i })));
  regMatrix(W1); b1.forEach((_, i) => register({ arr: b1, idx: i }));
  regMatrix(W2); b2.forEach((_, i) => register({ arr: b2, idx: i }));
  let adamT = 0;
  const beta1 = 0.9, beta2 = 0.999, eps = 1e-8;

  function forwardOne(x, temp = 1) {
    const h = new Array(hidden);
    for (let j = 0; j < hidden; j++) {
      let z = b1[j];
      for (let i = 0; i < nIn; i++) z += W1[j][i] * x[i];
      h[j] = Math.tanh(z);
    }
    const logits = new Array(nOut);
    for (let k = 0; k < nOut; k++) {
      let z = b2[k];
      for (let j = 0; j < hidden; j++) z += W2[k][j] * h[j];
      logits[k] = z / temp;
    }
    const m = Math.max(...logits);
    const ex = logits.map((v) => Math.exp(v - m));
    const s = ex.reduce((a, b) => a + b, 0) || 1;
    return { h, logits, probs: ex.map((v) => v / s) };
  }

  const gW1 = () => Array.from({ length: hidden }, () => new Array(nIn).fill(0));
  const gb1 = () => new Array(hidden).fill(0);
  const gW2 = () => Array.from({ length: nOut }, () => new Array(hidden).fill(0));
  const gb2 = () => new Array(nOut).fill(0);

  const XtrN = Xtr.map(norm);
  for (let epoch = 0; epoch < epochs; epoch++) {
    const gw1 = gW1(), gB1 = gb1(), gw2 = gW2(), gB2 = gb2();
    for (let n = 0; n < XtrN.length; n++) {
      const x = XtrN[n];
      const y = ytr[n];
      const { h, probs } = forwardOne(x);
      const dOut = probs.slice();
      dOut[y] -= 1;
      for (let k = 0; k < nOut; k++) {
        const d = dOut[k];
        gB2[k] += d;
        for (let j = 0; j < hidden; j++) gw2[k][j] += d * h[j];
      }
      const dHid = new Array(hidden).fill(0);
      for (let j = 0; j < hidden; j++) {
        let s = 0;
        for (let k = 0; k < nOut; k++) s += W2[k][j] * dOut[k];
        dHid[j] = s * (1 - h[j] * h[j]);
      }
      for (let j = 0; j < hidden; j++) {
        const d = dHid[j];
        gB1[j] += d;
        for (let i = 0; i < nIn; i++) gw1[j][i] += d * x[i];
      }
    }
    const inv = 1 / XtrN.length;
    let pi = 0;
    const apply = (arr, idx, grad, decay) => {
      const g = grad * inv + decay * arr[idx];
      const m = beta1 * adamM[pi] + (1 - beta1) * g;
      const v = beta2 * adamV[pi] + (1 - beta2) * g * g;
      adamM[pi] = m; adamV[pi] = v;
      const mh = m / (1 - beta1 ** (adamT + 1));
      const vh = v / (1 - beta2 ** (adamT + 1));
      arr[idx] -= lr * mh / (Math.sqrt(vh) + eps);
      pi += 1;
    };
    for (let j = 0; j < hidden; j++) for (let i = 0; i < nIn; i++) apply(W1[j], i, gw1[j][i], l2);
    for (let j = 0; j < hidden; j++) apply(b1, j, gB1[j], 0);
    for (let k = 0; k < nOut; k++) for (let j = 0; j < hidden; j++) apply(W2[k], j, gw2[k][j], l2);
    for (let k = 0; k < nOut; k++) apply(b2, k, gB2[k], 0);
    adamT += 1;
  }

  // 评估 + 温度缩放校准（网格最小化验证 NLL）
  const XvaN = Xva.map(norm);
  function evaluate(temp = 1) {
    let correct = 0;
    let nll = 0;
    const pairs = [];
    for (let i = 0; i < XvaN.length; i++) {
      const { probs, logits } = forwardOne(XvaN[i], temp);
      const pred = logits.indexOf(Math.max(...logits));
      const ok = pred === yva[i];
      if (ok) correct += 1;
      nll += -Math.log(Math.max(1e-12, probs[yva[i]]));
      pairs.push({ confidence: Math.max(...probs), correct: ok });
    }
    const n = XvaN.length || 1;
    const rel = reliabilityBins(pairs, 10);
    return { accuracy: correct / n, nll: nll / n, ece: rel.ece, pairs: XvaN.length, correct };
  }
  let bestT = 1;
  let bestNll = Infinity;
  for (let ti = 0; ti <= 50; ti++) {
    const T = 0.5 + ti * 0.05;
    const ev = evaluate(T);
    if (ev.nll < bestNll) { bestNll = ev.nll; bestT = T; }
  }
  let trainCorrect = 0;
  for (let i = 0; i < XtrN.length; i++) {
    const { logits } = forwardOne(XtrN[i], 1);
    if (logits.indexOf(Math.max(...logits)) === ytr[i]) trainCorrect += 1;
  }
  const trainEval = trainCorrect / Math.max(1, XtrN.length);
  const valEval = evaluate(bestT);

  const syntheticOnly = !!opts.syntheticOnly;
  const model = {
    version: 1,
    type: 'mlp',
    features: AU_KEYS,
    classes,
    hidden,
    activation: 'tanh',
    layers: [
      { W: W1.map((r) => r.map((v) => Number(v.toFixed(6)))), b: b1.map((v) => Number(v.toFixed(6))) },
      { W: W2.map((r) => r.map((v) => Number(v.toFixed(6)))), b: b2.map((v) => Number(v.toFixed(6))) },
    ],
    normalization: { mean: mean.map((v) => Number(v.toFixed(6))), std: std.map((v) => Number(v.toFixed(6))) },
    temperature: Number(bestT.toFixed(3)),
    calibration: { method: 'temperature_grid_nll', temperature: Number(bestT.toFixed(3)), valNLL: Number(valEval.nll.toFixed(4)) },
    reject: { minConfidence: 0.35, minMargin: 0.05 },
    trainedOn: {
      name: opts.datasetName || (syntheticOnly ? 'synthetic-prototype-noise' : 'dataset'),
      syntheticOnly,
      trainSamples: Xtr.length,
      valSamples: Xva.length,
      subjectSplit: withSubject,
      epochs, hidden, seed,
    },
    metrics: {
      trainAccuracy: Number(trainEval.toFixed(4)),
      valAccuracy: Number(valEval.accuracy.toFixed(4)),
      valECE: Number(valEval.ece.toFixed(4)),
      valNLL: Number(valEval.nll.toFixed(4)),
      valCorrect: valEval.correct,
      valTotal: valEval.pairs,
    },
    note: opts.note || (syntheticOnly
      ? '合成原型-噪声数据集训练的冒烟模型，仅用于验证训练/导出/推理管线，不得当作真实情绪识别模型'
      : '由离线标注数据训练；需按受试者划分评估并记录数据来源与伦理审批'),
  };
  return {
    model, trainEval, valEval, bestT,
    split: { withSubject, valSubjects, trainSamples: Xtr.length, valSamples: Xva.length, totalSamples: all.length },
  };
}

/**
 * 在给定样本上评估已训练模型（使用模型保存的标准化与温度缩放）。
 * @param {Object} model 由 trainEmotionMlp 产出的模型 JSON
 * @param {Array<{au:Object<string,number>, emotion:string}>} samples
 */
export function evaluateEmotionMlp(model, samples) {
  const classes = Array.isArray(model?.classes) ? model.classes : EMOTION_CLASSES.slice();
  const features = Array.isArray(model?.features) && model.features.length ? model.features : AU_KEYS;
  const layers = Array.isArray(model?.layers) ? model.layers : [];
  const mean = Array.isArray(model?.normalization?.mean) ? model.normalization.mean : new Array(features.length).fill(0);
  const std = Array.isArray(model?.normalization?.std) ? model.normalization.std : new Array(features.length).fill(1);
  const temp = Math.max(0.1, Number(model?.temperature) || 1);
  const forward = (x) => {
    let h = x.map((v, i) => (v - (mean[i] || 0)) / (std[i] || 1));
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
    const logits = h.map((v) => v / temp);
    const mx = Math.max(...logits);
    const ex = logits.map((v) => Math.exp(v - mx));
    const s = ex.reduce((a, b) => a + b, 0) || 1;
    return { logits, probs: ex.map((v) => v / s) };
  };
  const perClass = {};
  for (const c of classes) perClass[c] = { total: 0, hits: 0, recall: 0 };
  const pairs = [];
  let correct = 0;
  let nll = 0;
  let n = 0;
  for (const s of samples || []) {
    const labelIdx = classes.indexOf(s?.emotion);
    if (labelIdx < 0 || !s?.au) continue;
    const x = features.map((k) => Number(s.au[k]) || 0);
    const { logits, probs } = forward(x);
    const pred = logits.indexOf(Math.max(...logits));
    const ok = pred === labelIdx;
    if (ok) correct += 1;
    const conf = Math.max(...probs);
    nll += -Math.log(Math.max(1e-12, probs[labelIdx]));
    pairs.push({ confidence: conf, correct: ok });
    perClass[classes[labelIdx]].total += 1;
    if (ok) perClass[classes[labelIdx]].hits += 1;
    n += 1;
  }
  const round4 = (v) => Number((Number.isFinite(v) ? v : 0).toFixed(4));
  let recallSum = 0;
  let recallClasses = 0;
  for (const c of classes) {
    const pc = perClass[c];
    pc.recall = pc.total ? round4(pc.hits / pc.total) : 0;
    if (pc.total) { recallSum += pc.recall; recallClasses += 1; }
  }
  const rel = reliabilityBins(pairs, Math.max(2, Math.min(10, Math.max(2, pairs.length))));
  return {
    n,
    correct,
    accuracy: n ? round4(correct / n) : 0,
    balancedAccuracy: recallClasses ? round4(recallSum / recallClasses) : 0,
    nll: n ? round4(nll / n) : 0,
    ece: rel.ece,
    brier: rel.brier,
    reliability: rel,
    perClass,
    temperature: temp,
  };
}
