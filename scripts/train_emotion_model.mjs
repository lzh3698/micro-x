/**
 * scripts/train_emotion_model.mjs — 离线训练轻量情绪模型（ACC-07）
 *
 * 用法：
 *   node scripts/train_emotion_model.mjs --synthetic --out models/emotion-model.sample.json
 *   node scripts/train_emotion_model.mjs emotion_dataset.json --out models/emotion-model.json --epochs 200 --hidden 12
 *   node scripts/train_emotion_model.mjs split_emotion/train.json --out models/emotion-model.json \
 *        --split-manifest split_emotion/manifest.json --split-part train
 *
 * 数据集格式（真实数据推荐按受试者划分）：
 *   { samples: [ { au: {AU1..AU26}, emotion: 'joy' | '愉悦', subject?: 'S01' } ] }
 * 或数组。训练：16 AU → 标准化 → 隐层 tanh MLP → 8 类 softmax（Adam 全批量）；
 * 若存在 subject 字段则按受试者留出验证集；否则按确定性随机 80/20 划分。
 * 校准：在验证集上用温度缩放（网格搜索最小化 NLL），并输出验证集准确率/ECE/NLL。
 *
 * 冻结划分消费（第七十批，ACC-07 / ACC-18）：
 *   --split-manifest manifest.json --split-part train|val 必须成对指定，复用
 *   scripts/lib/emotion_split_manifest.mjs 校验文件字节 sha256/bytes、split 元数据、样本数、受试者集合、
 *   assignments 归属与 classCounts（检出篡改/改派/跨集合泄漏），通过后在模型 JSON 写入 frozenSplit 溯源。
 *   冻结 test 划分禁止用于训练/调参：--split-part test 直接退出 2 且不写 --out（防测试集泄漏）；
 *   最终评测请使用 scripts/loso_eval.mjs --split-manifest ... --split-part test。
 *   --split-manifest/--split-part 不能与 --synthetic 同用。
 *
 * 注意：--synthetic 仅用于冒烟/管线演示，不得把合成模型当作真实情绪识别模型。
 * 核心训练/评估逻辑已抽取到 assets/js/emotion-train.js，供 scripts/loso_eval.mjs 等复用。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { EMOTIONS } from '../assets/js/psych.js';
import { makeSyntheticEmotionSamples, trainEmotionMlp } from '../assets/js/emotion-train.js';
import { verifyEmotionFrozenSplit } from './lib/emotion_split_manifest.mjs';

const USAGE = [
  '用法：node scripts/train_emotion_model.mjs --synthetic --out models/emotion-model.sample.json',
  '      node scripts/train_emotion_model.mjs emotion_dataset.json --out model.json [--epochs 180 --hidden 12 --seed 42 --lr 0.02 --l2 0.001]',
  '      node scripts/train_emotion_model.mjs split/train.json --out model.json --split-manifest split/manifest.json --split-part train|val',
  '说明：--split-manifest/--split-part 校验冻结情绪划分（sha256/受试者归属/classCounts）并写入 frozenSplit；',
  '      --split-part test 禁止训练（防测试集泄漏）直接退出 2；最终评测用 scripts/loso_eval.mjs --split-part test。',
].join('\n');
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const fail = (message) => { console.error(message); process.exit(2); };
const valueFlags = new Set(['--out', '--epochs', '--hidden', '--seed', '--lr', '--l2', '--split-manifest', '--split-part']);
const evalArg = (name, fallback) => {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : fallback;
};
const flag = (name) => args.includes(name);
function pairedFlagValue(name) {
  const hits = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name) hits.push(i);
  if (hits.length > 1) fail(`${name} 重复指定\n${USAGE}`);
  if (!hits.length) return '';
  const v = args[hits[0] + 1];
  if (v == null || v.startsWith('--') || v.trim() === '') fail(`${name} 需要参数值\n${USAGE}`);
  return v;
}
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && valueFlags.has(args[i - 1])));
const synthetic = flag('--synthetic') || !file;
const splitManifest = pairedFlagValue('--split-manifest');
const splitPart = pairedFlagValue('--split-part');
if (splitManifest || splitPart) {
  if (synthetic) fail('--split-manifest/--split-part 需要指定外部情绪数据集文件，且不能与 --synthetic 同用');
  if (!splitManifest || !splitPart) fail('--split-manifest 与 --split-part 必须成对指定');
  if (!['train', 'val', 'test'].includes(splitPart)) fail(`--split-part 只能是 train/val/test（当前 ${splitPart}）`);
  if (splitPart === 'test') {
    fail('冻结 test 划分禁止用于训练/调参（防测试集泄漏）：train_emotion_model 只允许 --split-part train|val；最终评测请用 scripts/loso_eval.mjs --split-part test');
  }
}
const epochs = Math.max(5, Number(evalArg('--epochs', 180)) | 0);
const hidden = Math.max(2, Number(evalArg('--hidden', 12)) | 0);
const lr = Number(evalArg('--lr', 0.02)) || 0.02;
const l2 = Number(evalArg('--l2', 1e-3)) || 1e-3;
const seed = Number(evalArg('--seed', 42)) || 42;
const outFile = evalArg('--out', '');
const labelToKey = Object.fromEntries(EMOTIONS.flatMap((e) => [[e.key, e.key], [e.label, e.key], [e.short, e.key], [e.labelEn || e.key, e.key]]));

function loadSamples() {
  if (synthetic) return { samples: makeSyntheticEmotionSamples({ seed, subjects: 6, perClass: 60 }), frozenSplit: null };
  let rawBuf;
  try { rawBuf = readFileSync(file); }
  catch (err) { fail(`无法读取情绪数据集（${file}）：${err?.message || err}`); }
  let raw;
  try { raw = JSON.parse(rawBuf.toString('utf8').replace(/^\uFEFF/, '')); }
  catch (err) { fail(`情绪数据集不是有效 JSON（${file}）：${err?.message || err}`); }
  let frozenSplit = null;
  if (splitManifest) {
    try {
      frozenSplit = verifyEmotionFrozenSplit({ manifestFile: splitManifest, part: splitPart, datasetFile: file, datasetBytes: rawBuf, datasetParsed: raw });
    } catch (err) {
      fail(`冻结情绪划分校验失败：${err?.message || err}`);
    }
  }
  const list = Array.isArray(raw) ? raw : raw.samples;
  if (!Array.isArray(list) || !list.length) fail('数据集需包含非空 samples 数组');
  const out = [];
  let skipped = 0;
  for (const s of list) {
    const key = labelToKey[s?.emotion] || labelToKey[String(s?.emotion || '').trim()];
    if (!key || !s?.au) { skipped += 1; continue; }
    const au = {};
    for (const k of Object.keys(s.au)) au[k] = Number(s.au[k]) || 0;
    out.push({ au, emotion: key, subject: s.subject != null ? String(s.subject) : null });
  }
  if (out.length < 24) fail(`有效样本过少（${out.length}，跳过 ${skipped}）；每类建议 ≥30 条`);
  if (skipped) console.error(`已跳过 ${skipped} 条无效样本`);
  return { samples: out, frozenSplit };
}

let loaded;
try { loaded = loadSamples(); } catch (err) { fail(err?.message || String(err)); }
const all = loaded.samples;
const { model, trainEval, valEval, bestT } = trainEmotionMlp(all, {
  epochs, hidden, lr, l2, seed,
  datasetName: synthetic ? 'synthetic-prototype-noise' : path.basename(file),
  syntheticOnly: synthetic,
});
if (loaded.frozenSplit) {
  model.frozenSplit = loaded.frozenSplit;
  model.trainedOn.dataSplit = `frozen-${loaded.frozenSplit.part}`;
}
const text = JSON.stringify(model, null, 2);
if (outFile) {
  mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  writeFileSync(outFile, text + '\n', 'utf8');
  console.error(`已写入 ${outFile}`);
} else {
  console.log(text);
}
console.error(`训练完成：train=${(trainEval * 100).toFixed(1)}% val=${(valEval.accuracy * 100).toFixed(1)}% ECE=${valEval.ece} T=${bestT.toFixed(2)}（${synthetic ? '合成冒烟' : path.basename(file)}${loaded.frozenSplit ? ` · frozen-${loaded.frozenSplit.part}` : ''}）`);
if (synthetic) {
  const ok = valEval.accuracy >= 0.8;
  console.error(`情绪模型训练冒烟：${ok ? 'PASS' : 'FAIL'}`);
  process.exit(ok ? 0 : 1);
}
process.exit(0);
