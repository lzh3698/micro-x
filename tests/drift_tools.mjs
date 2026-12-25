/**
 * tests/drift_tools.mjs — EXT-B-09：校准漂移策略/离线分析/导出结构回归（纯 Node）
 *
 * 覆盖：
 *  - assets/js/calibration-drift.js：driftDecision（阈值/连续计数/冷却/非法值）、
 *    summarizeCalibrationDrift（分位数/超阈值占比/最长连续/模拟提示/空输入/数值数组）、
 *    compareDriftWarnings、buildCalibrationDriftExport；
 *  - assets/js/schema.js：meta.calibrationDrift 校验（合法/非法/中文与英文错误/旧导出兼容）；
 *  - scripts/analyze_calibration_drift.mjs：会话导出/诊断包/裸日志/数组输入、记录提示一致性对比、
 *    --threshold/--strikes/--cooldown/--interval/--tol/--out，错误参数退出 2、--help 退出 0；
 *  - 第七十二批：sweepDriftPolicy 策略灵敏度扫描（默认 4×3×4=48 组、基线对比、逐行与 summarize 一致、
 *    轴边际汇总、去重/排序/兜底、基线不在网格、上限保护）与 CLI --sweep/--thresholds/--strikes-grid/--cooldowns。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CALIBRATION_DRIFT_DEFAULTS as DEFAULTS,
  CALIBRATION_DRIFT_SWEEP_DEFAULTS as SWEEP_DEFAULTS,
  driftDecision,
  summarizeCalibrationDrift,
  compareDriftWarnings,
  buildCalibrationDriftExport,
  sweepDriftPolicy,
} from '../assets/js/calibration-drift.js';
import { validateSessionExport } from '../assets/js/schema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'analyze_calibration_drift.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-drift-'));
const near = (a, b, eps = 0.001) => Math.abs(a - b) <= eps;

try {
  // 1) driftDecision：阈值、连续计数、冷却与非法值
  try {
    let s = { strikes: 0, lastWarnAt: -99 };
    const d1 = driftDecision(s, 1.2, 100);
    const d2 = driftDecision({ strikes: d1.strikes, lastWarnAt: d1.lastWarnAt }, 1.6, 102);
    const d3 = driftDecision({ strikes: d2.strikes, lastWarnAt: d2.lastWarnAt }, 1.6, 104);
    const d4 = driftDecision({ strikes: d3.strikes, lastWarnAt: d3.lastWarnAt }, 1.6, 106);
    const d5 = driftDecision({ strikes: d4.strikes, lastWarnAt: d4.lastWarnAt }, 1.6, 108);
    const d6 = driftDecision({ strikes: d5.strikes, lastWarnAt: d5.lastWarnAt }, 1.6, 170);
    const d7 = driftDecision({ strikes: d6.strikes, lastWarnAt: d6.lastWarnAt }, 1.6, 172);
    const d8 = driftDecision({ strikes: d7.strikes, lastWarnAt: d7.lastWarnAt }, 1.6, 174);
    const inv = driftDecision({ strikes: 2, lastWarnAt: 50 }, NaN, 200);
    const custom = driftDecision({ strikes: 0, lastWarnAt: -99 }, 1.2, 10, { ratioThreshold: 1.1, warnStrikes: 1, warnCooldownSec: 0 });
    // 批次 80 变异门禁：冷却期内连续超阈值达到 warnStrikes 仍不得触发（strikes 保留，冷却后再触发）
    const w1 = driftDecision({ strikes: 0, lastWarnAt: 106 }, 1.6, 108);
    const w2 = driftDecision({ strikes: w1.strikes, lastWarnAt: w1.lastWarnAt }, 1.6, 110);
    const w3 = driftDecision({ strikes: w2.strikes, lastWarnAt: w2.lastWarnAt }, 1.6, 112);
    const w4 = driftDecision({ strikes: w3.strikes, lastWarnAt: w3.lastWarnAt }, 1.6, 170);
    const ok = w1.strikes === 1 && w2.strikes === 2 && w3.strikes === 3 && w3.warn === false && w3.lastWarnAt === 106
      && w4.warn === true && w4.strikes === 0 && w4.lastWarnAt === 170
      && d1.strikes === 0 && !d1.warn
      && d2.strikes === 1 && d3.strikes === 2 && d4.strikes === 0 && d4.warn === true && d4.lastWarnAt === 106
      && d5.strikes === 1 && !d5.warn
      && d6.strikes === 2 && !d6.warn && d7.strikes === 0 && d7.warn === true && d7.lastWarnAt === 172
      && d8.strikes === 1 && !d8.warn
      && inv.strikes === 2 && inv.warn === false && inv.lastWarnAt === 50
      && custom.warn === true && custom.strikes === 0 && custom.lastWarnAt === 10;
    check('driftDecision：>1.5 连续 3 次触发并清零 strikes、60s 冷却内（含冷却期达阈值）不再触发、冷却后再次触发、NaN 不改状态、阈值可配', ok,
      JSON.stringify({ d1, d2, d3, d4, d5, d6, d7, d8, inv, custom, w1, w2, w3, w4 }));
  } catch (err) {
    check('driftDecision：>1.5 连续 3 次触发并清零 strikes、60s 冷却内不再触发、冷却后再次触发、NaN 不改状态、阈值可配', false, String(err.message || err));
  }

  // 2) summarizeCalibrationDrift：统计/重放/空输入/数值数组
  try {
    const samples = [
      { t: 0, ratio: 1.0 }, { t: 2, ratio: 1.2 }, { t: 4, ratio: 1.8 }, { t: 6, ratio: 2.0 },
      { t: 8, ratio: 1.9 }, { t: 10, ratio: 0.9 }, { t: 12, ratio: 1.6 }, { t: 14, ratio: 1.5 },
    ];
    const r = summarizeCalibrationDrift(samples);
    const empty = summarizeCalibrationDrift([]);
    const numeric = summarizeCalibrationDrift([1, 1.8, 1.8, 1.8], { checkIntervalSec: 2 });
    const custom = summarizeCalibrationDrift(samples, { ratioThreshold: 1.2, warnStrikes: 2, warnCooldownSec: 5 });
    const ok = r.n === 8 && r.durationSec === 14 && near(r.ratio.min, 0.9) && near(r.ratio.max, 2) && near(r.ratio.mean, 1.4875)
      && near(r.ratio.p50, 1.5) && near(r.ratio.p95, 2)
      && r.aboveThresholdSamples === 4 && near(r.aboveThresholdFraction, 0.5) && r.longestAboveThresholdRun === 3
      && r.simulatedWarningCount === 1 && r.simulatedWarnings[0].t === 8 && near(r.simulatedWarnings[0].ratio, 1.9)
      && r.finalStrikes === 0 && r.lastWarningAt === 8
      && r.policy.ratioThreshold === 1.5 && r.policy.warnStrikes === 3 && r.policy.warnCooldownSec === 60 && r.policy.checkIntervalSec === 2
      && empty.n === 0 && empty.durationSec === 0 && empty.ratio.max === 0 && empty.simulatedWarningCount === 0 && Number.isFinite(empty.aboveThresholdFraction)
      && numeric.n === 4 && numeric.simulatedWarningCount === 1 && numeric.simulatedWarnings[0].t === 6
      && custom.policy.ratioThreshold === 1.2 && custom.policy.warnStrikes === 2 && custom.policy.warnCooldownSec === 5
      && custom.simulatedWarningCount === 2 && custom.longestAboveThresholdRun === 3;
    check('summarizeCalibrationDrift：n/时长/比值 min-mean-p50-p95-max、超阈值占比、最长连续、模拟提示与空输入/数值数组/自定义策略', ok,
      JSON.stringify({ r, empty, numeric, custom: { policy: custom.policy, simulated: custom.simulatedWarnings } }));
  } catch (err) {
    check('summarizeCalibrationDrift：n/时长/比值 min-mean-p50-p95-max、超阈值占比、最长连续、模拟提示与空输入/数值数组/自定义策略', false, String(err.message || err));
  }

  // 3) compareDriftWarnings + buildCalibrationDriftExport
  try {
    const sim = [{ t: 8, ratio: 1.9 }];
    const same = compareDriftWarnings([{ t: 8, ratio: 1.9 }], sim);
    const tolOk = compareDriftWarnings([{ t: 8.005 }], sim, 0.01);
    const tolBad = compareDriftWarnings([{ t: 8.005 }], sim, 0.001);
    const mixed = compareDriftWarnings([{ t: 8 }, { t: 50 }], sim);
    const exp = buildCalibrationDriftExport([{ t: 8, ratio: 1.9 }], [{ t: 8, ratio: 1.9 }]);
    const ok = same.available && same.consistent === true && same.matchedCount === 1 && same.recordedOnly.length === 0 && same.simulatedOnly.length === 0
      && tolOk.consistent === true && tolBad.consistent === false && tolBad.matchedCount === 0 && tolBad.recordedOnly.length === 1 && tolBad.simulatedOnly.length === 1
      && mixed.consistent === false && mixed.matchedCount === 1 && mixed.recordedOnly.length === 1
      && exp.policy.ratioThreshold === 1.5 && exp.samples.length === 1 && exp.warnings.length === 1
      && exp.summary.n === 1 && exp.summary.simulatedWarningCount === 0 && exp.summary.finalStrikes === 1;
    check('compareDriftWarnings：时间容差一对一匹配、consistent/recordedOnly/simulatedOnly；buildCalibrationDriftExport 统一导出结构', ok,
      JSON.stringify({ same, tolOk, tolBad, mixed, exp }));
  } catch (err) {
    check('compareDriftWarnings：时间容差一对一匹配、consistent/recordedOnly/simulatedOnly；buildCalibrationDriftExport 统一导出结构', false, String(err.message || err));
  }

  // 4) schema：meta.calibrationDrift 可选校验（中英错误）
  try {
    const base = () => ({ app: 'MICRO-X', version: '1.0.0', summary: {}, events: [], meta: { config: { detector: {} } } });
    const oldExp = validateSessionExport(base());
    const good = base();
    good.meta.calibrationDrift = buildCalibrationDriftExport([{ t: 8, ratio: 1.9 }], [{ t: 8, ratio: 1.9 }]);
    const okExp = validateSessionExport(good);
    const bad = base();
    bad.meta.calibrationDrift = { policy: { ratioThreshold: -1, warnStrikes: 'x' }, samples: [{ t: -1, ratio: 'bad' }], warnings: [{ t: -2, ratio: -3 }], summary: { n: -1 } };
    const badZh = validateSessionExport(bad);
    const badEn = validateSessionExport(bad, 'en');
    const nonArray = base();
    nonArray.meta.calibrationDrift = { samples: 'oops', warnings: {} };
    const na = validateSessionExport(nonArray, 'en');
    const ok = oldExp.ok === true && okExp.ok === true
      && badZh.ok === false && badZh.errors.length >= 6 && badZh.errors.some((e) => /meta\.calibrationDrift\.samples\[0\]\.ratio/.test(e) && /非负/.test(e))
      && badEn.ok === false && badEn.errors.some((e) => /meta\.calibrationDrift\.samples\[0\]\.ratio must be a non-negative finite number/.test(e))
      && na.ok === false && na.errors.some((e) => /samples must be an array/.test(e)) && na.errors.some((e) => /warnings must be an array/.test(e));
    check('schema meta.calibrationDrift：旧导出/合法结构通过，非法 policy/samples/warnings/summary 给中/英文可读错误', ok,
      JSON.stringify({ oldOk: oldExp.ok, goodOk: okExp.ok, badZh: badZh.errors, badEn: badEn.errors.slice(0, 3), na: na.errors }));
  } catch (err) {
    check('schema meta.calibrationDrift：旧导出/合法结构通过，非法 policy/samples/warnings/summary 给中/英文可读错误', false, String(err.message || err));
  }

  const samples = [
    { t: 0, ratio: 1.0 }, { t: 2, ratio: 1.2 }, { t: 4, ratio: 1.8 }, { t: 6, ratio: 2.0 },
    { t: 8, ratio: 1.9 }, { t: 10, ratio: 0.9 }, { t: 12, ratio: 1.6 }, { t: 14, ratio: 1.5 },
  ];
  const sessionFile = path.join(tmp, 'session.json');
  const diagFile = path.join(tmp, 'diag.json');
  const logFile = path.join(tmp, 'log.json');
  fs.writeFileSync(sessionFile, JSON.stringify({ app: 'MICRO-X', version: '1.0.0', meta: { calibrationDrift: { policy: { ratioThreshold: 1.5, warnStrikes: 3, warnCooldownSec: 60, checkIntervalSec: 2 }, samples, warnings: [{ t: 8, ratio: 1.9 }], summary: {} } } }), 'utf8');
  fs.writeFileSync(diagFile, JSON.stringify({ app: 'MICRO-X', noFaceData: true, calibrationDrift: { policy: {}, samples, warnings: [{ t: 8, ratio: 1.9 }] } }), 'utf8');
  fs.writeFileSync(logFile, JSON.stringify({ samples, warnings: [{ t: 8, ratio: 1.9 }] }), 'utf8');

  // 5) CLI：会话导出 + --out / 诊断包 / 裸日志 / 自定义策略
  try {
    const outFile = path.join(tmp, 'report.json');
    const r = run([sessionFile, '--out', outFile]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const fromFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const rDiag = run([diagFile]);
    if (rDiag.status !== 0) throw new Error(`诊断退出码=${rDiag.status} stderr=${rDiag.stderr}`);
    const dd = JSON.parse(rDiag.stdout);
    const rLog = run([logFile]);
    if (rLog.status !== 0) throw new Error(`日志退出码=${rLog.status} stderr=${rLog.stderr}`);
    const dl = JSON.parse(rLog.stdout);
    const rCustom = run([logFile, '--threshold', '1.2', '--strikes', '2', '--cooldown', '5', '--tol', '0.001']);
    if (rCustom.status !== 0) throw new Error(`自定义退出码=${rCustom.status} stderr=${rCustom.stderr}`);
    const dc = JSON.parse(rCustom.stdout);
    const ok = d.schema === 'microx-calibration-drift-analysis' && d.version === 1 && d.appVersion
      && d.source.format === 'session-export' && d.source.file === sessionFile
      && d.policy.ratioThreshold === DEFAULTS.ratioThreshold && d.policy.warnStrikes === DEFAULTS.warnStrikes && d.policy.warnCooldownSec === DEFAULTS.warnCooldownSec
      && d.summary.n === 8 && d.summary.aboveThresholdSamples === 4 && d.summary.longestAboveThresholdRun === 3
      && d.summary.simulatedWarningCount === 1 && d.summary.simulatedWarnings[0].t === 8
      && d.recordedWarnings.length === 1 && d.comparison.available === true && d.comparison.consistent === true && d.comparison.matchedCount === 1
      && d.noDiagnosisClaim === true && /ACC-02/.test(d.interpretation)
      && JSON.stringify(fromFile) === JSON.stringify(d) && /校准漂移分析/.test(r.stderr)
      && dd.source.format === 'diagnostics' && dd.comparison.consistent === true && dd.summary.n === 8
      && dl.source.format === 'drift-log' && dl.comparison.consistent === true
      && dc.policy.ratioThreshold === 1.2 && dc.policy.warnStrikes === 2 && dc.policy.warnCooldownSec === 5
      && dc.policy.checkIntervalSec === 2 && dc.summary.longestAboveThresholdRun === 3
      && dc.summary.simulatedWarningCount >= 2 && dc.comparison.available === true && dc.comparison.consistent === false;
    check('CLI 会话导出/诊断包/漂移日志：schema/来源/摘要/记录提示一致、--out 与 stdout 一致、自定义 --threshold/--strikes/--cooldown/--tol 生效', ok,
      JSON.stringify({ d: { format: d.source.format, policy: d.policy, summary: { n: d.summary.n, above: d.summary.aboveThresholdSamples, run: d.summary.longestAboveThresholdRun, warns: d.summary.simulatedWarningCount }, cmp: d.comparison }, diag: { format: dd.source.format, consistent: dd.comparison.consistent }, log: { format: dl.source.format, consistent: dl.comparison.consistent }, custom: { policy: dc.policy, summary: dc.summary, cmp: dc.comparison } }));
  } catch (err) {
    check('CLI 会话导出/诊断包/漂移日志：schema/来源/摘要/记录提示一致、--out 与 stdout 一致、自定义 --threshold/--strikes/--cooldown/--tol 生效', false, String(err.stack || err));
  }

  // 6) CLI 数组输入 + 基础参数错误/帮助
  try {
    const arrFile = path.join(tmp, 'samples-array.json');
    const arrObjFile = path.join(tmp, 'samples-obj.json');
    const badJson = path.join(tmp, 'bad.json');
    const noSamples = path.join(tmp, 'nosamples.json');
    const invalidSamples = path.join(tmp, 'invalid.json');
    fs.writeFileSync(arrFile, JSON.stringify([1, 1.8, 1.8, 1.8]), 'utf8');
    fs.writeFileSync(arrObjFile, JSON.stringify({ samples: [1, 1.8, 1.8, 1.8] }), 'utf8');
    fs.writeFileSync(badJson, '{bad', 'utf8');
    fs.writeFileSync(noSamples, JSON.stringify({ name: 'x' }), 'utf8');
    fs.writeFileSync(invalidSamples, JSON.stringify({ samples: [{ t: 'x', ratio: 'bad' }] }), 'utf8');
    const rArr = run([arrFile, '--interval', '2']);
    if (rArr.status !== 0) throw new Error(`数组退出码=${rArr.status} stderr=${rArr.stderr}`);
    const da = JSON.parse(rArr.stdout);
    const rObj = run([arrObjFile, '--interval', '2']);
    if (rObj.status !== 0) throw new Error(`对象数组退出码=${rObj.status} stderr=${rObj.stderr}`);
    const dobj = JSON.parse(rObj.stdout);
    const noArgs = run([]);
    const missingFile = run([path.join(tmp, 'missing.json')]);
    const bad = run([badJson]);
    const no = run([noSamples]);
    const invalid = run([invalidSamples]);
    const badThr = run([sessionFile, '--threshold', '-1']);
    const badStr = run([sessionFile, '--strikes', '0']);
    const badCool = run([sessionFile, '--cooldown', '-1']);
    const badInt = run([sessionFile, '--interval', '0']);
    const badTol = run([sessionFile, '--tol', '-1']);
    const unknown = run([sessionFile, '--nope']);
    const extra = run([sessionFile, sessionFile]);
    const help = run(['--help']);
    const ok = da.source.format === 'samples-array' && da.summary.n === 4 && da.summary.simulatedWarningCount === 1 && da.summary.simulatedWarnings[0].t === 6 && da.comparison.available === false
      && dobj.source.format === 'drift-log' && dobj.summary.n === 4 && dobj.comparison.available === false
      && noArgs.status === 2 && /用法/.test(noArgs.stderr)
      && missingFile.status === 2 && /无法读取/.test(missingFile.stderr)
      && bad.status === 2 && /无法读取/.test(bad.stderr)
      && no.status === 2 && /需要 meta\.calibrationDrift\.samples/.test(no.stderr)
      && invalid.status === 2 && /没有有效的漂移样本/.test(invalid.stderr)
      && badThr.status === 2 && /非负/.test(badThr.stderr)
      && badStr.status === 2 && /正整数/.test(badStr.stderr)
      && badCool.status === 2 && /非负/.test(badCool.stderr)
      && badInt.status === 2 && /≥0\.1/.test(badInt.stderr)
      && badTol.status === 2 && /非负/.test(badTol.stderr)
      && unknown.status === 2 && /未知参数/.test(unknown.stderr)
      && extra.status === 2 && /只接受一个输入文件/.test(extra.stderr)
      && help.status === 0 && /用法/.test(help.stdout) && /--threshold/.test(help.stdout) && /--tol/.test(help.stdout);
    check('CLI 裸数组/对象数组输入（--interval 编号、comparison.available=false）与参数校验（缺参/缺文件/坏 JSON/无样本/非法数值/未知参数/多文件退出 2，--help 退出 0）', ok,
      JSON.stringify({ arr: { format: da.source.format, n: da.summary.n, warns: da.summary.simulatedWarningCount, cmp: da.comparison.available }, obj: { format: dobj.source.format, cmp: dobj.comparison.available }, statuses: { noArgs: noArgs.status, missingFile: missingFile.status, bad: bad.status, no: no.status, invalid: invalid.status, badThr: badThr.status, badStr: badStr.status, badCool: badCool.status, badInt: badInt.status, badTol: badTol.status, unknown: unknown.status, extra: extra.status, help: help.status } }));
  } catch (err) {
    check('CLI 裸数组/对象数组输入（--interval 编号、comparison.available=false）与参数校验（缺参/缺文件/坏 JSON/无样本/非法数值/未知参数/多文件退出 2，--help 退出 0）', false, String(err.stack || err));
  }

  // 7) 策略灵敏度扫描纯函数：默认 48 组、基线对比、逐行与 summarize 一致、轴边际、去重兜底、上限保护
  try {
    const sw1 = sweepDriftPolicy(samples, { baseline: { ratioThreshold: 1.5, warnStrikes: 3, warnCooldownSec: 60 } });
    const sw2 = sweepDriftPolicy(samples, { baseline: { ratioThreshold: 1.5, warnStrikes: 3, warnCooldownSec: 60 } });
    const rowsMatchSummarize = sw1.policies.every((p) => {
      const s = summarizeCalibrationDrift(samples, { ratioThreshold: p.ratioThreshold, warnStrikes: p.warnStrikes, warnCooldownSec: p.warnCooldownSec, checkIntervalSec: 2 });
      return p.simulatedWarningCount === s.simulatedWarningCount
        && p.firstWarningAt === (s.simulatedWarningCount ? s.simulatedWarnings[0].t : null)
        && p.lastWarningAt === s.lastWarningAt
        && p.aboveThresholdSamples === s.aboveThresholdSamples
        && p.longestAboveThresholdRun === s.longestAboveThresholdRun
        && p.finalStrikes === s.finalStrikes;
    });
    const counts = sw1.policies.map((p) => p.simulatedWarningCount);
    const baseRows = sw1.policies.filter((p) => p.baseline === true);
    const t2Rows = sw1.policies.filter((p) => p.ratioThreshold === 2);
    const axisOk = sw1.byThreshold.length === 4 && sw1.byThreshold.every((x) => x.policies === 12)
      && sw1.byWarnStrikes.length === 3 && sw1.byWarnStrikes.every((x) => x.policies === 16)
      && sw1.byWarnCooldownSec.length === 4 && sw1.byWarnCooldownSec.every((x) => x.policies === 12)
      && Math.abs(sw1.byThreshold.reduce((a, x) => a + x.warningsMean * x.policies, 0) / 48 - sw1.aggregate.warningCountMean) <= 0.01
      && sw1.byThreshold.some((x) => x.zeroWarningPolicies > 0) && sw1.byWarnStrikes.some((x) => x.policies === 16)
      && sw1.byWarnStrikes.every((x) => x.warningsMin >= sw1.aggregate.warningCountMin && x.warningsMax <= sw1.aggregate.warningCountMax);
    const ok = SWEEP_DEFAULTS.thresholds.length === 4 && SWEEP_DEFAULTS.warnStrikes.length === 3 && SWEEP_DEFAULTS.warnCooldowns.length === 4
      && SWEEP_DEFAULTS.maxAxisValues === 12 && SWEEP_DEFAULTS.maxPolicies === 400
      && sw1.schema === 'microx-calibration-drift-sweep' && sw1.version === 1 && sw1.n === 8 && sw1.durationSec === 14 && sw1.checkIntervalSec === 2
      && JSON.stringify(sw1.axes) === JSON.stringify({ ratioThreshold: [1.25, 1.5, 1.75, 2], warnStrikes: [2, 3, 4], warnCooldownSec: [30, 60, 120, 300] })
      && sw1.policyCount === 48 && sw1.policies.length === 48 && rowsMatchSummarize
      && sw1.baseline && sw1.baseline.inGrid === true && sw1.baseline.simulatedWarningCount === 1 && sw1.baseline.ratioThreshold === 1.5
      && baseRows.length === 1 && baseRows[0].ratioThreshold === 1.5 && baseRows[0].warnStrikes === 3 && baseRows[0].warnCooldownSec === 60 && baseRows[0].simulatedWarningCount === 1
      && sw1.aggregate.warningCountMin === Math.min(...counts) && sw1.aggregate.warningCountMax === Math.max(...counts)
      && sw1.aggregate.zeroWarningPolicies === counts.filter((n) => n === 0).length
      && sw1.aggregate.alertingPolicies === counts.filter((n) => n > 0).length
      && sw1.aggregate.zeroWarningPolicies + sw1.aggregate.alertingPolicies === 48
      && sw1.aggregate.warningCountMax >= 1 && sw1.aggregate.zeroWarningPolicies >= 12
      && t2Rows.length === 12 && t2Rows.every((p) => p.simulatedWarningCount === 0)
      && sw1.noOptimalPolicyClaim === true && /不能据此选定/.test(sw1.caveat) && /ACC-02/.test(sw1.caveat)
      && axisOk && JSON.stringify(sw1) === JSON.stringify(sw2);
    // 清洗/去重/排序/兜底/基线不在网格
    const custom = sweepDriftPolicy(samples, { thresholds: [2, 1.5, 1.5, 'bad', -1, null], warnStrikes: [3, 3, 0, 2.5, 4], warnCooldowns: [60, 30, -5, 30], baseline: { ratioThreshold: 1.5, warnStrikes: 3, warnCooldownSec: 60 } });
    const customOk = JSON.stringify(custom.axes) === JSON.stringify({ ratioThreshold: [1.5, 2], warnStrikes: [3, 4], warnCooldownSec: [30, 60] })
      && custom.policyCount === 8 && custom.baseline.inGrid === true && custom.baseline.simulatedWarningCount === 1
      && custom.policies.filter((p) => p.baseline === true).length === 1;
    const fallback = sweepDriftPolicy(samples, { thresholds: [], warnStrikes: [0, 2.5, NaN], warnCooldowns: null });
    const fallbackOk = fallback.policyCount === 48 && fallback.baseline === null && fallback.policies.every((p) => p.baseline === undefined);
    // 基线不在网格：仍给出基线策略的模拟提示数但 inGrid=false
    const baseOff = sweepDriftPolicy(samples, { thresholds: [1.5], warnStrikes: [3], warnCooldowns: [60], baseline: { ratioThreshold: 9, warnStrikes: 1, warnCooldownSec: 0 } });
    const baseOffSummary = summarizeCalibrationDrift(samples, { ratioThreshold: 9, warnStrikes: 1, warnCooldownSec: 0 });
    const baseOffOk = baseOff.policyCount === 1 && baseOff.baseline && baseOff.baseline.inGrid === false
      && baseOff.baseline.simulatedWarningCount === baseOffSummary.simulatedWarningCount
      && baseOff.policies.every((p) => p.baseline === undefined);
    // 空样本仍可扫描，全部 0 提示
    const emptySweep = sweepDriftPolicy([], { baseline: { ratioThreshold: 1.5, warnStrikes: 3, warnCooldownSec: 60 } });
    const emptyOk = emptySweep.n === 0 && emptySweep.policyCount === 48 && emptySweep.aggregate.warningCountMax === 0
      && emptySweep.aggregate.zeroWarningPolicies === 48 && emptySweep.baseline.simulatedWarningCount === 0;
    // 上限保护
    let axisErr = '', prodErr = '';
    try { sweepDriftPolicy(samples, { thresholds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] }); } catch (e) { axisErr = String(e.message || e); }
    try {
      sweepDriftPolicy(samples, { thresholds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], warnStrikes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], warnCooldowns: [10, 20, 30] });
    } catch (e) { prodErr = String(e.message || e); }
    const limitOk = /单轴取值最多 12 个/.test(axisErr) && /组合数 432 超过上限 400/.test(prodErr);
    if (!ok || !customOk || !fallbackOk || !baseOffOk || !emptyOk || !limitOk) throw new Error(JSON.stringify({ ok, customOk, fallbackOk, baseOffOk, emptyOk, limitOk, axisErr, prodErr, aggregate: sw1.aggregate, axisOk, rowsMatchSummarize }));
    check('sweepDriftPolicy 纯函数：默认 48 组策略、逐行与 summarizeCalibrationDrift 一致、基线对比唯一标记、轴边际汇总自洽、去重/排序/兜底、基线不在网格、空样本、单轴与组合数上限抛错、同输入确定性', true);
  } catch (err) {
    check('sweepDriftPolicy 纯函数：默认 48 组策略、逐行与 summarizeCalibrationDrift 一致、基线对比唯一标记、轴边际汇总自洽、去重/排序/兜底、基线不在网格、空样本、单轴与组合数上限抛错、同输入确定性', false, String(err.message || err));
  }

  // 8) CLI --sweep/--thresholds/--strikes-grid/--cooldowns 与参数校验
  try {
    const plain = run([sessionFile]);
    if (plain.status !== 0) throw new Error(`默认运行失败：${plain.status} ${plain.stderr}`);
    const dPlain = JSON.parse(plain.stdout);
    const rSweep = run([sessionFile, '--sweep']);
    if (rSweep.status !== 0) throw new Error(`--sweep 退出码=${rSweep.status} stderr=${rSweep.stderr}`);
    const ds = JSON.parse(rSweep.stdout);
    const sw = ds.sweep || {};
    const sweepOk = !('sweep' in dPlain) && ds.schema === 'microx-calibration-drift-analysis' && ds.summary.simulatedWarningCount === 1
      && sw.schema === 'microx-calibration-drift-sweep' && sw.policyCount === 48 && sw.policies.length === 48
      && sw.baseline && sw.baseline.inGrid === true && sw.baseline.simulatedWarningCount === 1
      && sw.baseline.ratioThreshold === 1.5 && sw.baseline.warnStrikes === 3 && sw.baseline.warnCooldownSec === 60
      && sw.axes.ratioThreshold.join(',') === '1.25,1.5,1.75,2' && sw.axes.warnStrikes.join(',') === '2,3,4' && sw.axes.warnCooldownSec.join(',') === '30,60,120,300'
      && sw.aggregate.warningCountMax >= 1 && sw.aggregate.zeroWarningPolicies >= 12 && sw.noOptimalPolicyClaim === true && /ACC-02/.test(sw.caveat)
      && /策略扫描 48 组/.test(rSweep.stderr) && /基线 1 次/.test(rSweep.stderr)
      && ds.comparison.available === true && ds.comparison.consistent === true;
    const sweepOut = path.join(tmp, 'sweep-report.json');
    const rCustom = run([logFile, '--thresholds', '1.25,1.5,1.75', '--strikes-grid', '2,3', '--cooldowns', '30,60', '--out', sweepOut]);
    if (rCustom.status !== 0) throw new Error(`自定义扫描退出码=${rCustom.status} stderr=${rCustom.stderr}`);
    const dc = JSON.parse(rCustom.stdout);
    const dcFile = JSON.parse(fs.readFileSync(sweepOut, 'utf8'));
    const customOk = dc.sweep && dc.sweep.axes.ratioThreshold.join(',') === '1.25,1.5,1.75' && dc.sweep.axes.warnStrikes.join(',') === '2,3'
      && dc.sweep.axes.warnCooldownSec.join(',') === '30,60' && dc.sweep.policyCount === 12 && dc.sweep.policies.length === 12
      && dc.sweep.baseline.inGrid === true && dc.sweep.baseline.simulatedWarningCount === 1
      && dc.sweep.policies.filter((p) => p.baseline === true).length === 1
      && JSON.stringify(dcFile) === JSON.stringify(dc) && !('sweep' in JSON.parse(run([logFile]).stdout));
    // 无 --sweep 但给网格参数自动开启；重复/乱序去重排序；单值网格保持基线
    const rAuto = run([sessionFile, '--thresholds', '1.75,1.5,1.75', '--strikes-grid', '3', '--cooldowns', '60']);
    const da = rAuto.status === 0 ? JSON.parse(rAuto.stdout) : null;
    const autoOk = !!da && da.sweep && da.sweep.axes.ratioThreshold.join(',') === '1.5,1.75' && da.sweep.policyCount === 2
      && da.sweep.baseline.inGrid === true && da.sweep.baseline.simulatedWarningCount === 1
      && da.sweep.policies.filter((p) => p.baseline === true).length === 1
      && da.summary.simulatedWarningCount === 1;
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 180) });
    };
    expect2('--thresholds 缺值', [sessionFile, '--thresholds'], /--thresholds 需要参数值/);
    expect2('--strikes-grid 缺值', [sessionFile, '--strikes-grid'], /--strikes-grid 需要参数值/);
    expect2('--cooldowns 缺值', [sessionFile, '--cooldowns'], /--cooldowns 需要参数值/);
    expect2('--thresholds 非数字', [sessionFile, '--thresholds', '1.5,abc'], /--thresholds 需要非负数字列表/);
    expect2('--thresholds 负数', [sessionFile, '--thresholds', '1.5,-1'], /--thresholds 需要非负数字列表/);
    expect2('--thresholds 空项', [sessionFile, '--thresholds', '1.5,,2'], /--thresholds 列表含空项/);
    expect2('--strikes-grid 0', [sessionFile, '--strikes-grid', '0,3'], /--strikes-grid 需要正整数列表/);
    expect2('--strikes-grid 小数', [sessionFile, '--strikes-grid', '2.5,3'], /--strikes-grid 需要正整数列表/);
    expect2('--cooldowns 负数', [sessionFile, '--cooldowns', '-1,60'], /--cooldowns 需要非负数字列表/);
    expect2('--thresholds 超过单轴上限', [sessionFile, '--thresholds', '1,2,3,4,5,6,7,8,9,10,11,12,13'], /--thresholds 最多 12 个取值/);
    expect2('组合数超过上限', [sessionFile, '--thresholds', '1,2,3,4,5,6,7,8,9,10,11,12', '--strikes-grid', '1,2,3,4,5,6,7,8,9,10,11,12', '--cooldowns', '1,2,3'], /策略扫描组合数 432 超过上限 400/);
    const help = run(['--help']);
    const helpOk = help.status === 0 && /--sweep/.test(help.stdout || '') && /--thresholds/.test(help.stdout || '') && /--strikes-grid/.test(help.stdout || '') && /--cooldowns/.test(help.stdout || '');
    if (!sweepOk || !customOk || !autoOk || bad.length || !helpOk) throw new Error(JSON.stringify({ sweepOk, customOk, autoOk, bad, helpOk, stderr: rSweep.stderr.slice(-240) }));
    check('CLI 策略扫描：默认运行不输出 sweep；--sweep 输出 48 组策略/基线对比/摘要与 stderr 提示；--thresholds/--strikes-grid/--cooldowns 自定义网格并自动开启、--out 与 stdout 一致、乱序去重；缺值/非数字/负数/空项/小数/单轴与组合数越界均退出 2；--help 含新选项', true);
  } catch (err) {
    check('CLI 策略扫描：默认运行不输出 sweep；--sweep 输出 48 组策略/基线对比/摘要与 stderr 提示；--thresholds/--strikes-grid/--cooldowns 自定义网格并自动开启、--out 与 stdout 一致、乱序去重；缺值/非数字/负数/空项/小数/单轴与组合数越界均退出 2；--help 含新选项', false, String(err.message || err));
  }

  // 11) 变异基线补测：warningToleranceSec 默认 0.01s 与提示匹配容差边界
  try {
    const rec = [{ t: 10, ratio: 1.6 }];
    const cIn = compareDriftWarnings(rec, [{ t: 10.009, ratio: 1.6 }]);
    const cEdge = compareDriftWarnings(rec, [{ t: 10.01, ratio: 1.6 }]);
    const cOver = compareDriftWarnings(rec, [{ t: 10.0105, ratio: 1.6 }]);
    const cFar = compareDriftWarnings(rec, [{ t: 10.02, ratio: 1.6 }]);
    const ok = DEFAULTS.warningToleranceSec === 0.01
      && cIn.matchedCount === 1 && cIn.consistent === true && cIn.toleranceSec === 0.01
      && cEdge.matchedCount === 1 && cEdge.consistent === true
      && cOver.matchedCount === 0 && cOver.consistent === false && cOver.toleranceSec === 0.01
      && cOver.recordedOnly.length === 1 && cOver.simulatedOnly.length === 1 && cOver.matched.length === 0
      && cFar.matchedCount === 0 && cFar.consistent === false;
    if (!ok) throw new Error(JSON.stringify({ tol: DEFAULTS.warningToleranceSec, cIn, cEdge, cOver, cFar }));
    check('漂移提示匹配容差：CALIBRATION_DRIFT_DEFAULTS.warningToleranceSec=0.01；|Δt|=0.009/0.01 均匹配一致，0.0105（>0.01）与 0.02 不匹配（matchedCount=0、consistent=false，分别计入 recordedOnly/simulatedOnly）', true);
  } catch (err) {
    check('漂移提示匹配容差：CALIBRATION_DRIFT_DEFAULTS.warningToleranceSec=0.01；|Δt|=0.009/0.01 均匹配一致，0.0105（>0.01）与 0.02 不匹配（matchedCount=0、consistent=false，分别计入 recordedOnly/simulatedOnly）', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 校准漂移离线分析工具回归（EXT-B-09） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
