/**
 * scripts/loso_eval.mjs — 情绪模型按受试者留一交叉验证（ACC-07 / ACC-12 / ACC-18）
 *
 * 用法：
 *   node scripts/loso_eval.mjs emotion_dataset.json [--epochs 60 --hidden 12 --seed 42 --lr 0.02 --l2 0.001] [--out report.json]
 *   node scripts/loso_eval.mjs split_emotion/test.json --out report.json \
 *        --split-manifest split_emotion/manifest.json --split-part train|val|test
 *   node scripts/loso_eval.mjs --synthetic [--epochs 60 ...]      # 合成工具链冒烟（8 受试者；不代表真实准确率）
 *
 * 冻结划分消费（第七十批，ACC-07 / ACC-18）：--split-manifest/--split-part 必须成对指定，
 *   复用 scripts/lib/emotion_split_manifest.mjs 校验文件字节 sha256/bytes、split 元数据、样本数、受试者集合、
 *   assignments 归属与 classCounts（检出篡改/改派/跨集合泄漏），通过后在报告 dataset.frozenSplit 写入溯源。
 *   三个 part 均可评测（评测不训练最终模型）；冻结 test 划分推荐用于最终报告，不得据此再调参/选模型。
 *   --split-manifest/--split-part 不能与 --synthetic 同用。
 *
 * 输入：{ samples: [ { au: {AU1..AU26}, emotion: 'joy'|'愉悦'|..., subject: 'S01' } ] }（或数组）
 * 协议：LOSO —— 每次留出 1 名受试者的全部样本作为冻结测试集；训练集的标准化、MLP 权重与
 *       温度缩放（内部验证受试者，来自训练集）都不接触该留出受试者。输出每折与汇总的
 *       accuracy / balanced accuracy / NLL / ECE / Brier / 每类召回 / 最差受试者。
 * 说明：真实数据上指标才可用于研究报告；合成数据只验证 LOSO 工具链与可复现性；改动门禁与
 *       样本量/伦理要求见 docs/研究验证方案.md（ACC-18）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { EMOTIONS } from '../assets/js/psych.js';
import { APP_VERSION } from '../assets/js/version.js';
import { makeSyntheticEmotionSamples, trainEmotionMlp, evaluateEmotionMlp } from '../assets/js/emotion-train.js';
import { verifyEmotionFrozenSplit } from './lib/emotion_split_manifest.mjs';

const USAGE = [
  '用法：node scripts/loso_eval.mjs emotion_dataset.json [--out report.json --epochs 60 --hidden 12 --seed 42 --lr 0.02 --l2 0.001] 或 --synthetic',
  '      node scripts/loso_eval.mjs split/test.json --out report.json --split-manifest split/manifest.json --split-part train|val|test',
  '说明：--split-manifest/--split-part 校验冻结情绪划分（sha256/受试者归属/classCounts）并写入 dataset.frozenSplit；',
  '      冻结 test 划分仅用于最终报告，不得据此再调参/选模型；--split-part 不能与 --synthetic 同用。',
].join('\n');
const args = process.argv.slice(2);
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
  if (hits.length > 1) { console.error(`${name} 重复指定\n${USAGE}`); process.exit(2); }
  if (!hits.length) return '';
  const v = args[hits[0] + 1];
  if (v == null || v.startsWith('--') || v.trim() === '') { console.error(`${name} 需要参数值\n${USAGE}`); process.exit(2); }
  return v;
}
if (flag('--help') || flag('-h')) { console.log(USAGE); process.exit(0); }
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && valueFlags.has(args[i - 1])));
const synthetic = flag('--synthetic');
if (!file && !synthetic) { console.error(USAGE); process.exit(2); }
if (file && synthetic) { console.error('不能同时指定外部数据集与 --synthetic'); process.exit(2); }
const splitManifest = pairedFlagValue('--split-manifest');
const splitPart = pairedFlagValue('--split-part');
if (splitManifest || splitPart) {
  if (synthetic) { console.error('--split-manifest/--split-part 不能与 --synthetic 同用（冻结清单只适用于外部情绪数据集）'); process.exit(2); }
  if (!splitManifest || !splitPart) { console.error('--split-manifest 与 --split-part 必须成对指定'); process.exit(2); }
  if (!['train', 'val', 'test'].includes(splitPart)) { console.error(`--split-part 只能是 train/val/test（当前 ${splitPart}）`); process.exit(2); }
}
const epochs = Math.max(5, Number(evalArg('--epochs', 60)) | 0);
const hidden = Math.max(2, Number(evalArg('--hidden', 12)) | 0);
const lr = Number(evalArg('--lr', 0.02)) || 0.02;
const l2 = Number(evalArg('--l2', 1e-3)) || 1e-3;
const seed = Number(evalArg('--seed', 42)) || 42;
const outFile = evalArg('--out', '');

const labelToKey = Object.fromEntries(EMOTIONS.flatMap((e) => [[e.key, e.key], [e.label, e.key], [e.short, e.key], [e.labelEn || e.key, e.key]]));

function loadSamples() {
  if (synthetic) {
    return { samples: makeSyntheticEmotionSamples({ seed, subjects: 8, perClass: 16 }), name: 'synthetic-prototype-noise-loso', version: 'synthetic', frozenSplit: null };
  }
  let rawBuf;
  try { rawBuf = readFileSync(file); }
  catch (err) { console.error(`无法读取数据集（${file}）：${err?.message || err}`); process.exit(2); }
  let raw;
  try { raw = JSON.parse(rawBuf.toString('utf8').replace(/^\uFEFF/, '')); }
  catch (err) { console.error(`无法读取数据集（${file}）：${err?.message || err}`); process.exit(2); }
  let frozenSplit = null;
  if (splitManifest) {
    try {
      frozenSplit = verifyEmotionFrozenSplit({ manifestFile: splitManifest, part: splitPart, datasetFile: file, datasetBytes: rawBuf, datasetParsed: raw });
    } catch (err) {
      console.error(`冻结情绪划分校验失败：${err?.message || err}`);
      process.exit(2);
    }
  }
  const list = Array.isArray(raw) ? raw : raw.samples;
  if (!Array.isArray(list) || !list.length) { console.error('数据集需包含非空 samples 数组'); process.exit(2); }
  const out = [];
  const skipped = { invalid: 0, missingSubject: 0 };
  for (const s of list) {
    const key = labelToKey[s?.emotion] || labelToKey[String(s?.emotion || '').trim()];
    if (!key || !s?.au) { skipped.invalid += 1; continue; }
    if (s.subject == null || String(s.subject).trim() === '') { skipped.missingSubject += 1; continue; }
    const au = {};
    for (const k of Object.keys(s.au)) au[k] = Number(s.au[k]) || 0;
    out.push({ au, emotion: key, subject: String(s.subject).trim() });
  }
  if (skipped.missingSubject > 0) {
    console.error(`LOSO 需要每个样本都带 subject（缺失 ${skipped.missingSubject} 条）；请补充受试者 ID 后重试（不能按样本随机划分替代）`);
    process.exit(2);
  }
  if (out.length < 24) { console.error(`有效样本过少（${out.length}，跳过 ${skipped.invalid}）；至少需要 24 条且 ≥2 名受试者`); process.exit(2); }
  return { samples: out, name: raw?.name || path.basename(file), version: raw?.version || 'unknown', file: file, frozenSplit };
}

const loaded = loadSamples();
const samples = loaded.samples;
const subjects = [...new Set(samples.map((s) => String(s.subject)))].sort();
if (subjects.length < 2) { console.error(`LOSO 需要至少 2 名受试者（当前 ${subjects.length} 名）`); process.exit(2); }

const round4 = (v) => Number((Number.isFinite(v) ? v : 0).toFixed(4));
const folds = [];
for (let fi = 0; fi < subjects.length; fi++) {
  const held = subjects[fi];
  const trainAll = samples.filter((s) => s.subject !== held);
  const test = samples.filter((s) => s.subject === held);
  const trained = trainEmotionMlp(trainAll, {
    epochs, hidden, lr, l2, seed: seed + fi,
    datasetName: `${loaded.name}#LOSO-fold-${held}`, syntheticOnly: synthetic,
    note: `LOSO fold model (held-out subject ${held}); temperature scaling uses internal validation subjects only`,
  });
  const testEval = evaluateEmotionMlp(trained.model, test);
  folds.push({
    heldOutSubject: held,
    trainSamples: trainAll.length,
    internalValSubjects: trained.split.valSubjects,
    internalValSamples: trained.split.valSamples,
    testSamples: test.length,
    accuracy: testEval.accuracy,
    balancedAccuracy: testEval.balancedAccuracy,
    nll: testEval.nll,
    ece: testEval.ece,
    brier: testEval.brier,
    temperature: trained.model.temperature,
    internalValAccuracy: round4(trained.valEval.accuracy),
    perClass: testEval.perClass,
    _correct: testEval.correct,
    _n: testEval.n,
  });
}

// 汇总：micro（合并全部留出样本）与 macro（各折均值 + 最差受试者）
const totalN = folds.reduce((a, f) => a + f._n, 0);
const totalCorrect = folds.reduce((a, f) => a + f._correct, 0);
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const worst = folds.slice().sort((a, b) => a.balancedAccuracy - b.balancedAccuracy)[0];
const classKeys = EMOTIONS.map((e) => e.key);
const perClassPooled = {};
for (const k of classKeys) {
  let total = 0, hits = 0;
  for (const f of folds) { total += f.perClass[k]?.total || 0; hits += f.perClass[k]?.hits || 0; }
  if (total > 0) perClassPooled[k] = { total, hits, recall: round4(hits / total) };
}
const pooledRecall = Object.values(perClassPooled).map((c) => c.recall);
const counts = {};
for (const k of classKeys) counts[k] = samples.filter((s) => s.emotion === k).length;
const warnings = [];
if (synthetic) warnings.push('合成数据（synthetic-prototype-noise）仅验证 LOSO 工具链与可复现性，不代表真实人脸/真实情绪泛化；禁止作为真实准确率对外报告');
if (loaded.frozenSplit) {
  if (loaded.frozenSplit.part === 'test') {
    warnings.push('本次评测在冻结 test 划分上运行（清单 SHA-256 校验通过）：仅用于最终报告，不得据此再调参、选模型或反复试跑（防测试集泄漏）');
  } else {
    warnings.push(`本次评测在冻结 ${loaded.frozenSplit.part} 划分上运行（清单 SHA-256 校验通过）；最终泛化报告应使用 --split-part test`);
  }
}
warnings.push('温度缩放使用训练集内部验证受试者（每折不接触留出受试者）；真实研究还应预先固定配置与冻结测试集，并记录数据许可/伦理审批与失败样例');
const cleanFolds = folds.map(({ _correct, _n, ...rest }) => rest);
const report = {
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/loso_eval.mjs',
  protocol: 'leave-one-subject-out (LOSO): each fold holds out all samples of one subject as an untouched test set; normalization, MLP weights and temperature scaling are fit only on the remaining subjects',
  dataset: {
    name: loaded.name, version: loaded.version, file: loaded.file ? path.basename(loaded.file) : null,
    syntheticOnly: synthetic, samples: samples.length, subjects: subjects.length, classCounts: counts,
    ...(loaded.frozenSplit ? { frozenSplit: loaded.frozenSplit } : {}),
  },
  config: { modelType: 'mlp-16au-tanh-8class-softmax', epochs, hidden, lr, l2, seed },
  folds: cleanFolds,
  aggregate: {
    folds: folds.length,
    testedSamples: totalN,
    accuracy: totalN ? round4(totalCorrect / totalN) : 0,
    macroFoldAccuracy: round4(mean(folds.map((f) => f.accuracy))),
    macroFoldBalancedAccuracy: round4(mean(folds.map((f) => f.balancedAccuracy))),
    pooledBalancedAccuracy: round4(mean(pooledRecall)),
    nll: round4(mean(folds.map((f) => f.nll))),
    ece: round4(mean(folds.map((f) => f.ece))),
    brier: round4(mean(folds.map((f) => f.brier))),
    worstFold: { subject: worst.heldOutSubject, balancedAccuracy: worst.balancedAccuracy, accuracy: worst.accuracy },
    perClassPooled: perClassPooled,
  },
  warnings,
  note: 'LOSO 指标只在与数据版本、配置和代码版本绑定时可比较；不得用合成数据或单次划分代表真实准确率。',
};
const text = JSON.stringify(report, null, 2);
const summary = [
  `subjects=${subjects.length} samples=${samples.length} folds=${folds.length}${synthetic ? '（合成工具链冒烟）' : ''}`,
  `micro accuracy=${report.aggregate.accuracy} · macro fold balanced accuracy=${report.aggregate.macroFoldBalancedAccuracy} · worst=${worst.heldOutSubject} (${worst.balancedAccuracy})`,
  `ECE=${report.aggregate.ece} · NLL=${report.aggregate.nll} · Brier=${report.aggregate.brier}`,
].join('\n');
if (outFile) {
  mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  writeFileSync(outFile, text + '\n', 'utf8');
  console.log(`已写入 ${outFile}\n${summary}`);
} else {
  process.stdout.write(text + '\n');
  console.error(summary);
}
process.exit(0);
