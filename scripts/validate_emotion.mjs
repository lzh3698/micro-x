/**
 * scripts/validate_emotion.mjs — EXT-B-04：情绪模型/指标验证分析工具（test-retest + 已知组对比）
 *
 * 用法：
 *   node scripts/validate_emotion.mjs dataset.json [--out report.json]
 *     [--min-pairs 10] [--min-group-n 5] [--min-icc 0.5] [--max-mae 0.15]
 *     [--occasion 1] [--help]
 *
 * 输入 JSON：
 *   { "name": "...", "version": "...", "syntheticOnly": true,
 *     "records": [ { "subject": "P01", "occasion": 1, "group": "control", "measures": { "stress": 35, "joy": 0.62 } },
 *                  { "subject": "P01", "occasion": 2, "group": "control", "measures": { "stress": 38, "joy": 0.58 } } ] }
 *   （也接受顶层 `participants` 字段；同一 subject+occasion 重复记录按均值合并并告警）
 *
 * 输出 schema `microx-emotion-validation`：testRetest（occasions 默认 1/2：nPairs、ICC(2,1)、Pearson r、
 * MAE、bias 与 adequate/low-test-retest/insufficient-pairs）与 knownGroups（指定 occasion 的分组均值/SD、
 * 两两均值差与 Cohen's d、smallSample 标记；仅描述性，不计算 p 值）。
 * 这是研究流程工具，不是情绪识别准确率/诊断/测谎声明；真实验证仍需预注册实验与合规数据。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { EMOTION_VALIDATION_DEFAULTS as DEFAULTS, analyzeEmotionValidation } from '../assets/js/emotion-validation.js';
import { APP_VERSION } from '../assets/js/version.js';

const USAGE = '用法：node scripts/validate_emotion.mjs dataset.json [--out report.json] [--min-pairs 10] [--min-group-n 5] [--min-icc 0.5] [--max-mae 0.15] [--occasion 1] [--help]';
const args = process.argv.slice(2);
if (!args.length) { console.error(USAGE); process.exit(2); }
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let file = null, outFile = null;
let minPairs = DEFAULTS.minPairs;
let minGroupN = DEFAULTS.minGroupN;
let minIcc = DEFAULTS.minIcc;
let maxMae = DEFAULTS.maxMae;
let occasion = DEFAULTS.knownGroupOccasion;
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (['--out', '--min-pairs', '--min-group-n', '--min-icc', '--max-mae', '--occasion'].includes(a)) {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    if (a === '--out') outFile = v;
    else {
      const num = Number(v);
      if (a === '--min-pairs') { if (!Number.isFinite(num) || num < 1 || Math.floor(num) !== num) { console.error('--min-pairs 需要正整数\n' + USAGE); process.exit(2); } minPairs = num; }
      else if (a === '--min-group-n') { if (!Number.isFinite(num) || num < 1 || Math.floor(num) !== num) { console.error('--min-group-n 需要正整数\n' + USAGE); process.exit(2); } minGroupN = num; }
      else if (a === '--min-icc') { if (!Number.isFinite(num) || num < -1 || num > 1) { console.error('--min-icc 需要 -1–1 的数字\n' + USAGE); process.exit(2); } minIcc = num; }
      else if (a === '--max-mae') { if (!Number.isFinite(num) || num < 0) { console.error('--max-mae 需要非负数字\n' + USAGE); process.exit(2); } maxMae = num; }
      else if (a === '--occasion') { if (!Number.isFinite(num)) { console.error('--occasion 需要数字\n' + USAGE); process.exit(2); } occasion = num; }
    }
  } else if (a.startsWith('--')) {
    console.error(`未知参数 ${a}\n${USAGE}`);
    process.exit(2);
  } else {
    positional.push(a);
  }
}
if (!positional.length) { console.error(USAGE); process.exit(2); }
file = positional[0];
if (positional.length > 1) { console.error(`只接受一个输入文件，多余参数：${positional.slice(1).join(' ')}\n${USAGE}`); process.exit(2); }

let ds;
try {
  ds = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
} catch (err) {
  console.error(`无法读取 ${file}：${err?.message || err}`);
  process.exit(2);
}
if (!ds || typeof ds !== 'object' || Array.isArray(ds)) { console.error('数据集 JSON 必须是对象'); process.exit(2); }
const records = Array.isArray(ds.records) ? ds.records : Array.isArray(ds.participants) ? ds.participants : null;
if (!records) { console.error('数据集 JSON 需要 records 或 participants 数组'); process.exit(2); }

const report = analyzeEmotionValidation(records, { minPairs, minGroupN, minIcc, maxMae, knownGroupOccasion: occasion });
if (!report.measures.length) { console.error('没有可分析的有效记录（需要 subject、occasion 与数值 measures）'); process.exit(2); }
const full = {
  ...report,
  appVersion: APP_VERSION,
  dataset: {
    name: ds.name || null,
    version: ds.version || 'unknown',
    syntheticOnly: !!ds.syntheticOnly,
    source: file,
  },
  config: { minPairs, minGroupN, minIcc, maxMae, knownGroupOccasion: occasion },
  interpretation: '仅描述性统计工具输出（重测 ICC/Pearson/MAE 与已知组 Cohen\'s d，不计算 p 值）；不是情绪识别准确率、诊断或测谎结论；真实验证需预注册研究、伦理审批与冻结测试集（EXT-B-04 / ACC-02）。',
};
const text = JSON.stringify(full, null, 2);
if (outFile) {
  try {
    writeFileSync(outFile, text + '\n');
  } catch (err) {
    console.error(`无法写入 ${outFile}：${err?.message || err}`);
    process.exit(2);
  }
}
console.log(text);
const tr = report.testRetest;
const kg = report.knownGroups;
console.error(`\n情绪验证分析：${report.subjects} 名受试者 / ${report.measures.length} 个指标；重测 adequate=${tr.counts.adequate} low=${tr.counts.low} insufficient=${tr.counts.insufficient}；已知组对比 ${kg.counts.comparisons} 组（小样本 ${kg.counts.smallSampleComparisons}，大效应 ${kg.counts.observedLargeEffects}）；警告 ${report.warningCount} 条（仅描述性）`);
process.exit(0);
