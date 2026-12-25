#!/usr/bin/env node
/**
 * scripts/conformal_eval.mjs — 保形预测集与在线覆盖（ACI）评估 CLI（候选批次 89 / 第八十九批）
 *
 * 用法：
 *   node scripts/conformal_eval.mjs calibration.json stream.json [选项]
 *     [--out report.json] [--alpha 0.1] [--classes a,b,c]
 *     [--gamma 0.005] [--min-alpha 0.001] [--max-alpha 0.5]
 *     [--min-calibration 20] [--empty-policy top-1|keep-empty] [--help]
 *
 * 输入：calibration/stream 可为样本数组或 { samples: [...] }；
 *       样本为 { probs: [..] | {class: p}, label: class|index }。
 * 输出（microx-conformal-evaluation）：
 *   - model：分裂共形 LAC 校准（scores/quantile/classes/skipped）；
 *   - static：在流样本上的固定 α 分裂共形覆盖/平均集合大小/空集/全类集/Wilson CI；
 *   - aci：同一流样本上按顺序运行自适应共形推断（α 在线更新、窗口覆盖、α 边界）；
 *   - 校准不可用（样本不足/类别不足/全部非法）时 available:false + reason，退出码仍 0；
 *   - 参数/文件/JSON/样本格式错误退出 2；stdout JSON 与 --out 相同，stderr 摘要。
 * 边界：合成/夹具验证仅检验公式、管线与确定性；可交换性/有限样本覆盖与 ACI 长期覆盖不代表真实准确率或实证覆盖保证（真实数据待 ACC-02）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  CONFORMAL_DEFAULTS, fitConformalModel, conformalPredictionSet, evaluateConformalSets, runAciStream,
} from '../assets/js/conformal.js';

const USAGE = [
  '用法：node scripts/conformal_eval.mjs calibration.json stream.json [选项]',
  '  --out file.json          写出评估报告（stdout 输出同一 JSON）',
  '  --alpha X                目标误覆盖率 α ∈ (0,0.5]，目标覆盖 1−α（默认 0.1）',
  '  --classes a,b,c          类别名（默认从概率对象键或数组下标 0..K−1 推断）',
  '  --gamma X                ACI 步长 γ ∈ [0,1]（默认 0.005）',
  '  --min-alpha X            ACI α 下界 ∈ [0.001,0.5]（默认 0.001）',
  '  --max-alpha X            ACI α 上界 ∈ [min-alpha,0.9]（默认 0.5）',
  '  --min-calibration N      最少有效校准样本（整数 3–100000，默认 20）',
  '  --empty-policy P         空集保护：top-1（默认回退最高概率类）或 keep-empty（保留空集）',
  '  --help                   显示本帮助',
  '退出码：0 完成评估（含明确不可用状态）；2 参数/文件/JSON/样本格式错误。',
].join('\n');
const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const opts = { out: null, alpha: null, classes: null, gamma: null, minAlpha: null, maxAlpha: null, minCalibration: null, emptyPolicy: null };
const flags = new Set(['--out', '--alpha', '--classes', '--gamma', '--min-alpha', '--max-alpha', '--min-calibration', '--empty-policy']);
const positionals = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (!flags.has(a)) {
    if (a.startsWith('--')) fail(`未知参数 ${a}\n${USAGE}`);
    positionals.push(a);
    continue;
  }
  const v = args[i + 1];
  if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
  i += 1;
  if (a === '--out') opts.out = v;
  else if (a === '--classes') {
    const list = [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))];
    if (list.length < 2) fail(`--classes 至少需要 2 个不重复类别名（当前 ${v}）\n${USAGE}`);
    opts.classes = list;
  } else if (a === '--alpha') {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 0.5) fail(`--alpha 需要在 (0,0.5] 之间（当前 ${v}）\n${USAGE}`);
    opts.alpha = n;
  } else if (a === '--gamma') {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1) fail(`--gamma 需要在 [0,1] 之间（当前 ${v}）\n${USAGE}`);
    opts.gamma = n;
  } else if (a === '--min-alpha') {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0.001 || n > 0.5) fail(`--min-alpha 需要在 [0.001,0.5] 之间（当前 ${v}）\n${USAGE}`);
    opts.minAlpha = n;
  } else if (a === '--max-alpha') {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0.001 || n > 0.9) fail(`--max-alpha 需要在 [0.001,0.9] 之间（当前 ${v}）\n${USAGE}`);
    opts.maxAlpha = n;
  } else if (a === '--min-calibration') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 3 || n > 100000) fail(`--min-calibration 需要 3–100000 的整数（当前 ${v}）\n${USAGE}`);
    opts.minCalibration = n;
  } else if (a === '--empty-policy') {
    if (v !== 'top-1' && v !== 'keep-empty') fail(`--empty-policy 仅支持 top-1 或 keep-empty（当前 ${v}）\n${USAGE}`);
    opts.emptyPolicy = v;
  }
}
if (positionals.length !== 2) fail(`需要且只需要 calibration.json 与 stream.json 两个位置参数（当前 ${positionals.length} 个）\n${USAGE}`);
const [calFile, streamFile] = positionals;
if (opts.minAlpha != null && opts.maxAlpha != null && opts.maxAlpha < opts.minAlpha) {
  fail(`--max-alpha 不能小于 --min-alpha（当前 max=${opts.maxAlpha} < min=${opts.minAlpha}）\n${USAGE}`);
}

function readSamples(file, label) {
  let raw;
  try { raw = readFileSync(file); } catch (err) { fail(`无法读取${label}（${file}）：${err?.message || err}`); }
  let obj;
  try { obj = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`); }
  let arr;
  if (Array.isArray(obj)) arr = obj;
  else if (obj && typeof obj === 'object' && Array.isArray(obj.samples)) arr = obj.samples;
  else fail(`${label}需要样本数组或 {samples:[...]}（${file}）`);
  if (!arr.length) fail(`${label}样本为空（${file}）`);
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) fail(`${label}第 ${i + 1} 条样本必须为对象 {probs, label}（${file}）`);
    const probs = s.probs ?? s.probabilities;
    const isProbArray = Array.isArray(probs) && probs.length >= 2;
    const isProbObject = probs && typeof probs === 'object' && !Array.isArray(probs) && Object.keys(probs).length >= 2;
    if (!isProbArray && !isProbObject) fail(`${label}第 ${i + 1} 条样本缺少 probs 数组/对象（至少 2 类）（${file}）`);
    if ((s.label ?? s.y ?? s.truth) == null) fail(`${label}第 ${i + 1} 条样本缺少 label（${file}）`);
  }
  return arr;
}

const calSamples = readSamples(calFile, '校准样本');
const streamSamples = readSamples(streamFile, '流样本');
const alpha = opts.alpha ?? CONFORMAL_DEFAULTS.alpha;
const gamma = opts.gamma ?? CONFORMAL_DEFAULTS.aciGamma;
const minAlpha = opts.minAlpha ?? Math.min(CONFORMAL_DEFAULTS.aciMinAlpha, alpha);
const maxAlpha = opts.maxAlpha ?? Math.max(CONFORMAL_DEFAULTS.aciMaxAlpha, minAlpha, alpha);
const minCalibration = opts.minCalibration ?? CONFORMAL_DEFAULTS.minCalibrationSamples;
const emptyPolicy = opts.emptyPolicy ?? CONFORMAL_DEFAULTS.emptySetPolicy;

const model = fitConformalModel(calSamples, {
  alpha,
  ...(opts.classes ? { classes: opts.classes } : {}),
  minCalibrationSamples: minCalibration,
});

const source = {
  calibration: { file: path.basename(calFile), samples: calSamples.length },
  stream: { file: path.basename(streamFile), samples: streamSamples.length },
  options: {
    alpha, gamma: Math.min(1, Math.max(0, gamma)), minAlpha, maxAlpha, minCalibrationSamples: minCalibration,
    emptySetPolicy: emptyPolicy, classes: opts.classes || null,
  },
};
const caveat = '保形预测集/ACI 为合成夹具验证的统计工具：有限样本覆盖以校准与测试可交换为前提，ACI 仅对长期平均覆盖做自适应控制；不代表真实准确率、实证覆盖保证或诊断/测谎结论（真实数据待 ACC-02）。';

let report;
if (!model.available) {
  report = {
    schema: 'microx-conformal-evaluation', version: 1, generatedAt: new Date().toISOString(), appVersion: APP_VERSION,
    tool: 'scripts/conformal_eval.mjs', evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    available: false, reason: model.reason || 'conformal-model-unavailable',
    source,
    model: {
      schema: model.schema, available: false, reason: model.reason ?? null, classes: model.classes || [],
      alpha: model.alpha, targetCoverage: model.targetCoverage, calibrationSamples: model.calibrationSamples ?? 0,
      minCalibrationSamples: model.minCalibrationSamples ?? minCalibration, scores: [], quantile: null,
      skipped: model.skipped || null, warnings: model.warnings || [],
    },
    static: { available: false, reason: 'conformal-model-unavailable', alpha, targetCoverage: 1 - alpha, n: 0, coverage: null },
    aci: { available: false, reason: 'conformal-model-unavailable', alphaTarget: alpha, coverage: null },
    caveat,
  };
} else {
  const classes = model.classes;
  const labelClass = (raw) => {
    if (raw == null) return null;
    const s = String(raw);
    if (classes.includes(s)) return s;
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < classes.length) return classes[raw];
    return null;
  };
  const sets = [];
  const labels = [];
  const skipped = { invalidProbabilities: 0, labelMismatch: 0 };
  for (const s of streamSamples) {
    const set = conformalPredictionSet(s.probs ?? s.probabilities, model, { alpha: model.alpha, emptySetPolicy: emptyPolicy });
    if (!set.available) { skipped.invalidProbabilities += 1; continue; }
    const lc = labelClass(s.label ?? s.y ?? s.truth);
    if (lc == null) { skipped.labelMismatch += 1; continue; }
    sets.push(set.classes);
    labels.push(lc);
  }
  const ev = evaluateConformalSets(sets, labels, { targetCoverage: 1 - model.alpha, classes, tolerance: CONFORMAL_DEFAULTS.tolerance });
  const aci = runAciStream(model, streamSamples, { alpha, gamma, minAlpha, maxAlpha, emptySetPolicy: emptyPolicy });
  report = {
    schema: 'microx-conformal-evaluation', version: 1, generatedAt: new Date().toISOString(), appVersion: APP_VERSION,
    tool: 'scripts/conformal_eval.mjs', evidenceLevel: 'synthetic_or_reference_only', noAccuracyClaim: true,
    available: true, reason: null,
    source,
    model: {
      schema: model.schema, available: true, reason: null, classes, alpha: model.alpha, targetCoverage: model.targetCoverage,
      calibrationSamples: model.calibrationSamples, totalSamples: model.totalSamples, minCalibrationSamples: model.minCalibrationSamples,
      quantile: model.quantile, quantileRank: model.quantileRank, rankExceeds: model.rankExceeds,
      scoreMin: model.scores[0], scoreMax: model.scores[model.scores.length - 1],
      skipped: model.skipped, warnings: model.warnings,
    },
    static: {
      available: ev.available, reason: ev.reason ?? null, alpha: model.alpha, targetCoverage: ev.targetCoverage,
      n: ev.n, covered: ev.covered, coverage: ev.coverage, gap: ev.gap, meetsTarget: ev.meetsTarget,
      withinTolerance: ev.withinTolerance, coverageCi95: ev.coverageCi95, averageSetSize: ev.averageSetSize,
      emptyCount: ev.emptyCount, emptyRate: ev.emptyRate, fullCount: ev.fullCount, fullRate: ev.fullRate,
      skipped,
    },
    aci: {
      available: aci.available, reason: aci.reason ?? null, alphaTarget: aci.alphaTarget, targetCoverage: aci.targetCoverage,
      gamma: aci.gamma, minAlpha: aci.minAlpha, maxAlpha: aci.maxAlpha, initialAlpha: aci.initialAlpha, finalAlpha: aci.finalAlpha,
      evaluated: aci.evaluated ?? 0, coverage: aci.coverage ?? null, coverageGap: aci.coverageGap ?? null,
      meetsTarget: aci.meetsTarget ?? false, coverageCi95: aci.coverageCi95 ?? null,
      averageSetSize: aci.averageSetSize ?? null, emptyRate: aci.emptyRate ?? null, fullRate: aci.fullRate ?? null,
      byClass: aci.byClass || {}, coverageByWindow: aci.coverageByWindow || [],
      alphaMinObserved: aci.alphaMinObserved ?? null, alphaMaxObserved: aci.alphaMaxObserved ?? null,
      alphaBounded: aci.alphaBounded ?? null, skipped: aci.skipped || null, warnings: aci.warnings || [],
    },
    caveat,
  };
}

const text = JSON.stringify(report, null, 2);
if (opts.out) {
  try {
    mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    writeFileSync(opts.out, text + '\n', 'utf8');
  } catch (err) { fail(`无法写入 ${opts.out}：${err?.message || err}`); }
}
console.log(text);
if (!report.available) {
  console.error(`\n保形评估不可用（${report.reason}）：校准 ${calSamples.length} 条 / 流 ${streamSamples.length} 条 ｜ 仅合成夹具流程，不代表真实准确率或覆盖保证`);
} else {
  const m = report.model;
  const st = report.static;
  const ac = report.aci;
  console.error(`\n保形评估（可用=YES）：校准有效 ${m.calibrationSamples} 条（classes=[${m.classes.join(', ')}]，α=${m.alpha}，q=${m.quantile}${m.rankExceeds ? '，秩超界→全类集' : ''}）`);
  console.error(`  静态分裂共形：覆盖=${st.coverage}（目标 ${st.targetCoverage}，差 ${st.gap}，CI95=[${(st.coverageCi95 || []).join(', ')}]）平均集合大小=${st.averageSetSize} 空集率=${st.emptyRate} 全类集率=${st.fullRate}`);
  console.error(`  ACI：覆盖=${ac.coverage ?? '—'}（目标 ${ac.targetCoverage}，差 ${ac.coverageGap ?? '—'}），平均集合大小=${ac.averageSetSize ?? '—'}，最终 α=${ac.finalAlpha}（界 [${ac.minAlpha}, ${ac.maxAlpha}]，有界=${ac.alphaBounded ? 'Y' : 'n'}）`);
  console.error('  ｜ 仅合成夹具流程，不代表真实准确率或实证覆盖保证（真实数据待 ACC-02）');
}
process.exit(0);
