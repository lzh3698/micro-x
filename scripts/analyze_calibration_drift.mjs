/**
 * scripts/analyze_calibration_drift.mjs — EXT-B-09：校准漂移离线分析/复核工具
 *
 * 用法：
 *   node scripts/analyze_calibration_drift.mjs input.json [--out report.json]
 *     [--threshold 1.5] [--strikes 3] [--cooldown 60] [--interval 2]
 *     [--tol 0.01] [--help]
 *   node scripts/analyze_calibration_drift.mjs input.json --sweep [--out report.json]
 *     [--thresholds 1.25,1.5,1.75,2.0] [--strikes-grid 2,3,4] [--cooldowns 30,60,120,300]
 *
 * 第七十二批（EXT-B-09）：--sweep（或任一网格参数）在 阈值 × 连续次数 × 冷却时间 网格上重放同一样本，
 *   在报告 `sweep` 字段输出 `microx-calibration-drift-sweep`（48 组默认策略）：逐策略模拟提示数量/
 *   首末提示时间/超阈值占比/最长连续，轴边际 min/max/mean 与零提示策略数，基线策略对比标记；
 *   仅描述当前样本对策略参数的敏感性，不判定“最优策略”，不是真实阈值验证（仍待 ACC-02）。
 *
 * 输入支持：
 *   - 应用会话导出 JSON：meta.calibrationDrift（samples/warnings/policy）
 *   - 诊断包 JSON：calibrationDrift
 *   - 漂移日志：{ samples: [{t, ratio}|[t,ratio]|number, ...], warnings?: [...] }
 *   - 裸样本数组：[{t, ratio}|[t,ratio]|number, ...]（number 按 --interval 秒编号）
 * 输出 schema `microx-calibration-drift-analysis`：按策略重放得到比值分位数/超阈值占比/
 * 最长连续超阈值/模拟重校准提示，并在输入含 warnings 时与记录提示按时间容差对比。
 * 仅用于校准漂移复核/研究；真实用户漂移分布与阈值验证仍待 ACC-02。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  CALIBRATION_DRIFT_DEFAULTS as DEFAULTS,
  CALIBRATION_DRIFT_SWEEP_DEFAULTS as SWEEP_DEFAULTS,
  compareDriftWarnings,
  summarizeCalibrationDrift,
  sweepDriftPolicy,
} from '../assets/js/calibration-drift.js';
import { APP_VERSION } from '../assets/js/version.js';

const USAGE = '用法：node scripts/analyze_calibration_drift.mjs input.json [--out report.json] [--threshold 1.5] [--strikes 3] [--cooldown 60] [--interval 2] [--tol 0.01] [--sweep] [--thresholds 1.25,1.5,1.75,2] [--strikes-grid 2,3,4] [--cooldowns 30,60,120,300] [--help]';
const args = process.argv.slice(2);
if (!args.length) { console.error(USAGE); process.exit(2); }
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let file = null, outFile = null;
let ratioThreshold = DEFAULTS.ratioThreshold;
let warnStrikes = DEFAULTS.warnStrikes;
let warnCooldownSec = DEFAULTS.warnCooldownSec;
let checkIntervalSec = DEFAULTS.checkIntervalSec;
let toleranceSec = DEFAULTS.warningToleranceSec;
let sweepEnabled = false;
let thresholdsGrid = null;
let strikesGrid = null;
let cooldownsGrid = null;
function parseGridArg(flag, raw, kind) {
  const parts = String(raw).split(',').map((s) => s.trim());
  if (!parts.length || parts.some((s) => s === '')) { console.error(`${flag} 列表含空项\n${USAGE}`); process.exit(2); }
  if (parts.length > SWEEP_DEFAULTS.maxAxisValues) { console.error(`${flag} 最多 ${SWEEP_DEFAULTS.maxAxisValues} 个取值\n${USAGE}`); process.exit(2); }
  const nums = parts.map((s) => Number(s));
  if (nums.some((n) => !Number.isFinite(n) || n < (kind === 'strikes' ? 1 : 0) || (kind === 'strikes' && !Number.isInteger(n)))) {
    console.error(kind === 'strikes' ? `${flag} 需要正整数列表（逗号分隔）\n${USAGE}` : `${flag} 需要非负数字列表（逗号分隔）\n${USAGE}`);
    process.exit(2);
  }
  return nums;
}
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--sweep') {
    sweepEnabled = true;
    continue;
  }
  if (['--thresholds', '--strikes-grid', '--cooldowns'].includes(a)) {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    sweepEnabled = true;
    if (a === '--thresholds') thresholdsGrid = parseGridArg(a, v, 'thresholds');
    else if (a === '--strikes-grid') strikesGrid = parseGridArg(a, v, 'strikes');
    else cooldownsGrid = parseGridArg(a, v, 'cooldowns');
    continue;
  }
  if (['--out', '--threshold', '--strikes', '--cooldown', '--interval', '--tol'].includes(a)) {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    if (a === '--out') { outFile = v; continue; }
    const num = Number(v);
    if (!Number.isFinite(num)) { console.error(`${a} 需要数字\n${USAGE}`); process.exit(2); }
    if (a === '--threshold') { if (num < 0) { console.error('--threshold 需要非负数字\n' + USAGE); process.exit(2); } ratioThreshold = num; }
    else if (a === '--strikes') { if (num < 1 || Math.floor(num) !== num) { console.error('--strikes 需要正整数\n' + USAGE); process.exit(2); } warnStrikes = num; }
    else if (a === '--cooldown') { if (num < 0) { console.error('--cooldown 需要非负数字\n' + USAGE); process.exit(2); } warnCooldownSec = num; }
    else if (a === '--interval') { if (num < 0.1) { console.error('--interval 需要 ≥0.1\n' + USAGE); process.exit(2); } checkIntervalSec = num; }
    else if (a === '--tol') { if (num < 0) { console.error('--tol 需要非负数字\n' + USAGE); process.exit(2); } toleranceSec = num; }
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

let samplesRaw = null;
let warningsRaw = null;
let format = null;
if (Array.isArray(ds)) {
  samplesRaw = ds;
  format = 'samples-array';
} else if (ds && typeof ds === 'object') {
  const drift = ds?.meta?.calibrationDrift ?? ds?.calibrationDrift;
  if (drift && typeof drift === 'object' && !Array.isArray(drift)) {
    if (Array.isArray(drift.samples)) samplesRaw = drift.samples;
    if (Array.isArray(drift.warnings)) warningsRaw = drift.warnings;
    format = ds?.meta?.calibrationDrift ? 'session-export' : (ds?.noFaceData === true ? 'diagnostics' : 'calibration-drift-log');
  } else if (Array.isArray(ds.samples)) {
    samplesRaw = ds.samples;
    if (Array.isArray(ds.warnings)) warningsRaw = ds.warnings;
    else if (Array.isArray(ds.recordedWarnings)) warningsRaw = ds.recordedWarnings;
    format = 'drift-log';
  }
}
if (!Array.isArray(samplesRaw)) { console.error('输入 JSON 需要 meta.calibrationDrift.samples、calibrationDrift.samples 或 samples 数组'); process.exit(2); }

const policy = { ratioThreshold, warnStrikes, warnCooldownSec, checkIntervalSec };
const summary = summarizeCalibrationDrift(samplesRaw, policy);
if (!summary.n) { console.error('没有有效的漂移样本（需要有限 t 与 ratio，或数值数组）'); process.exit(2); }
const recordedProvided = warningsRaw !== null;
const comparison = recordedProvided
  ? compareDriftWarnings(warningsRaw, summary.simulatedWarnings, toleranceSec)
  : { available: false, toleranceSec, recordedCount: 0, simulatedCount: summary.simulatedWarningCount, matchedCount: 0, matched: [], recordedOnly: [], simulatedOnly: [], consistent: null };

let sweep = null;
if (sweepEnabled) {
  try {
    sweep = sweepDriftPolicy(samplesRaw, {
      thresholds: thresholdsGrid ?? SWEEP_DEFAULTS.thresholds,
      warnStrikes: strikesGrid ?? SWEEP_DEFAULTS.warnStrikes,
      warnCooldowns: cooldownsGrid ?? SWEEP_DEFAULTS.warnCooldowns,
      checkIntervalSec,
      baseline: { ratioThreshold, warnStrikes, warnCooldownSec },
    });
  } catch (err) {
    console.error(`策略扫描失败：${err?.message || err}`);
    process.exit(2);
  }
}

const report = {
  schema: 'microx-calibration-drift-analysis',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  source: { file, format },
  policy: summary.policy,
  summary,
  recordedWarnings: recordedProvided ? warningsRaw : null,
  comparison,
  ...(sweep ? { sweep } : {}),
  noDiagnosisClaim: true,
  interpretation: '离线校准漂移复核/研究工具：按运行时策略重放静息噪声/校准 MAD 比值并统计分位数/超阈值/模拟重校准提示；不自动改写基线，不是诊断结论；策略扫描仅描述当前样本告警数量对阈值/连续次数/冷却时间的敏感性，不判定最优策略；真实用户漂移分布与阈值验证仍待 ACC-02。',
};
const text = JSON.stringify(report, null, 2);
if (outFile) {
  try {
    writeFileSync(outFile, text + '\n');
  } catch (err) {
    console.error(`无法写入 ${outFile}：${err?.message || err}`);
    process.exit(2);
  }
}
console.log(text);
console.error(`\n校准漂移分析：${summary.n} 个样本（阈值 ${summary.policy.ratioThreshold}，连续 ${summary.policy.warnStrikes} 次，冷却 ${summary.policy.warnCooldownSec}s）· 超阈值 ${summary.aboveThresholdSamples}（${Math.round(summary.aboveThresholdFraction * 100)}%）· 最长连续 ${summary.longestAboveThresholdRun} · 模拟提示 ${summary.simulatedWarningCount}${comparison.available ? ` · 记录提示 ${comparison.recordedCount}（一致=${comparison.consistent}）` : ''}${sweep ? ` · 策略扫描 ${sweep.policyCount} 组（提示数 ${sweep.aggregate.warningCountMin}–${sweep.aggregate.warningCountMax}，零提示策略 ${sweep.aggregate.zeroWarningPolicies} 组，基线 ${sweep.baseline.simulatedWarningCount} 次）` : ''}`);
process.exit(0);
