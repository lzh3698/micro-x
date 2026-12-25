/**
 * tests/subject_ci_tools.mjs — ACC-18 / ACC-02：受试者级 cluster bootstrap 不确定区间回归（纯 Node，合成夹具）
 *
 * 覆盖（第七十六批）：
 *  - assets/js/subject-metrics.js：subjectMetricsEstimate（micro/macro/FAR 聚合、过滤无效项）；
 *    bootstrapSubjectMetrics（确定性、估计与聚合一致、CI 有序且 [0,1]/非负、perfect 全 1、sparse 0 估计、
 *    受试者<2 不可用、重采样数下限钳制、alpha 可配、<20 受试者警告）；
 *  - scripts/subject_eval.mjs：默认不输出 metricsCI；--subject-ci/--ci-bootstrap/--ci-alpha/--ci-seed（数值选项自动开启）
 *    输出 metricsCI（estimate 与报告 micro/macro/TP·FP·FN 一致、同种子可复现、stderr 摘要含 探索性）；
 *    全对夹具 microF1 CI=[1,1]；参数负例退出 2；--help 含新选项。
 * 说明：合成夹具只验证统计工具链；区间仅探索性，不代表真实泛化/准确率/公平性结论（ACC-02）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SUBJECT_METRICS_CI_DEFAULTS,
  subjectMetricsEstimate,
  bootstrapSubjectMetrics,
} from '../assets/js/subject-metrics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'subject_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-subci-'));

// 4 受试者：2 人全检出（TP=2,FN=0），2 人全漏检（TP=0,FN=2）→ TP=4,FP=0,FN=4 → micro P=1,R=0.5,F1=0.6667；macro=(1+1+0+0)/4=0.5
const mixed = [
  { subject: 'A', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10 },
  { subject: 'B', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10 },
  { subject: 'C', TP: 0, FP: 0, FN: 2, f1: 0, durationSec: 10 },
  { subject: 'D', TP: 0, FP: 0, FN: 2, f1: 0, durationSec: 10 },
];

function buildDataset(strongSubjects) {
  const frames = [];
  const labels = [];
  for (const sub of ['S01', 'S02', 'S03', 'S04']) {
    const strong = strongSubjects.includes(sub);
    for (let i = 0; i < 150; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 2.0) ** 2) / (2 * 0.07 * 0.07));
      frames.push({ subject: sub, t, au: { AU4: strong ? 0.62 * g : 0 }, eyesClosed: 0, stability: 1, quality: 1 });
    }
    labels.push({ subject: sub, au: 'AU4', tStart: 2.0, tEnd: 2.3 });
  }
  return {
    name: 'subject-ci-probe', version: 'v1', frames, labels,
    subjectMeta: { S01: { skinTone: 'III' }, S02: { skinTone: 'III' }, S03: { skinTone: 'IV' }, S04: { skinTone: 'IV' } },
  };
}

try {
  // 1) 纯函数：估计聚合
  try {
    const e1 = subjectMetricsEstimate(mixed);
    const e2 = subjectMetricsEstimate([
      { subject: 'A', TP: 3, FP: 1, FN: 1, f1: 0.75, durationSec: 60 },
      { subject: 'B', TP: 1, FP: 0, FN: 0, f1: 1, durationSec: 20 },
      null, {}, { subject: null, TP: 9 },
    ]);
    const e3 = subjectMetricsEstimate([]);
    const e4 = subjectMetricsEstimate([{ subject: 'X', TP: 1, FP: 1, FN: 1, durationSec: 0 }]); // 无 f1 时按 TP/FP/FN 重算
    const ok = SUBJECT_METRICS_CI_DEFAULTS.bootstrap === 300 && SUBJECT_METRICS_CI_DEFAULTS.alpha === 0.05
      && SUBJECT_METRICS_CI_DEFAULTS.seed === 42 && SUBJECT_METRICS_CI_DEFAULTS.maxResamples === 2000
      && e1.subjects === 4 && e1.TP === 4 && e1.FP === 0 && e1.FN === 4 && e1.durationSec === 40
      && e1.microPrecision === 1 && e1.microRecall === 0.5 && e1.microF1 === 0.6667 && e1.macroF1 === 0.5 && e1.farPerMinute === 0
      && e2.subjects === 2 && e2.TP === 4 && e2.FP === 1 && e2.FN === 1 && e2.durationSec === 80
      && e2.microPrecision === 0.8 && e2.microRecall === 0.8 && e2.microF1 === 0.8 && e2.macroF1 === 0.875 && e2.farPerMinute === 0.75
      && e3.subjects === 0 && e3.microF1 === 0 && e3.macroF1 === 0 && e3.farPerMinute === 0
      && e4.subjects === 1 && e4.microPrecision === 0.5 && e4.microRecall === 0.5 && e4.microF1 === 0.5
      && e4.macroF1 === 0.5 && e4.farPerMinute === 0;
    if (!ok) throw new Error(JSON.stringify({ e1, e2, e3, e4 }));
    check('subjectMetricsEstimate：4 受试者混合夹具 micro P=1/R=0.5/F1=0.6667、macroF1=0.5、FAR=0；含 FP/FN 夹具 micro=0.8/macro=0.875/FAR=0.75；空输入与无效项过滤；缺 f1 时按 TP/FP/FN 重算', true);
  } catch (err) {
    check('subjectMetricsEstimate：4 受试者混合夹具 micro P=1/R=0.5/F1=0.6667、macroF1=0.5、FAR=0；含 FP/FN 夹具 micro=0.8/macro=0.875/FAR=0.75；空输入与无效项过滤；缺 f1 时按 TP/FP/FN 重算', false, String(err.message || err));
  }

  // 2) 纯函数：bootstrapSubjectMetrics 边界/确定性/不可用保护
  try {
    const b1 = bootstrapSubjectMetrics(mixed, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const b2 = bootstrapSubjectMetrics(mixed, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const bOther = bootstrapSubjectMetrics(mixed, { bootstrap: 120, seed: 99 });
    const bAlpha = bootstrapSubjectMetrics(mixed, { bootstrap: 80, seed: 11, alpha: 0.1 });
    const bClamp = bootstrapSubjectMetrics(mixed, { bootstrap: 5, seed: 11 });
    const bOne = bootstrapSubjectMetrics([mixed[0]], { bootstrap: 60 });
    const bEmpty = bootstrapSubjectMetrics([], {});
    const perfect = [
      { subject: 'P1', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10 },
      { subject: 'P2', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10 },
      { subject: 'P3', TP: 2, FP: 0, FN: 0, f1: 1, durationSec: 10 },
    ];
    const bPerfect = bootstrapSubjectMetrics(perfect, { bootstrap: 80, seed: 3 });
    const bMany = bootstrapSubjectMetrics(Array.from({ length: 20 }, (_, i) => ({ subject: `M${i}`, TP: i % 2 ? 2 : 1, FP: 0, FN: i % 2 ? 0 : 1, f1: i % 2 ? 1 : 0.5, durationSec: 10 })), { bootstrap: 50, seed: 4 });
    const m = b1.metrics;
    const inRange = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi;
    const ok = b1.available === true && b1.subjects === 4 && b1.resamples === 120 && b1.seed === 11 && b1.alpha === 0.05 && b1.ciPercent === 95
      && b1.validResamples === 120 && b1.exploratoryOnly === true && b1.method.includes('cluster bootstrap')
      && b1.estimate.subjects === 4 && b1.estimate.microF1 === 0.6667 && b1.estimate.macroF1 === 0.5
      && m && Object.keys(m).sort().join(',') === 'farPerMinute,macroF1,microF1,microPrecision,microRecall'
      && m.microF1.estimate === 0.6667 && m.macroF1.estimate === 0.5 && m.farPerMinute.estimate === 0
      && inRange(m.microF1.ciLow, 0, 1) && inRange(m.microF1.ciHigh, 0, 1) && m.microF1.ciLow <= m.microF1.ciHigh
      && inRange(m.macroF1.ciLow, 0, 1) && inRange(m.macroF1.ciHigh, 0, 1) && m.macroF1.ciLow <= m.macroF1.ciHigh
      && inRange(m.microF1.ciLow, 0, m.microF1.estimate) && inRange(m.microF1.ciHigh, m.microF1.estimate, 1)
      && inRange(m.macroF1.ciLow, 0, m.macroF1.estimate) && inRange(m.macroF1.ciHigh, m.macroF1.estimate, 1)
      && JSON.stringify(m) === JSON.stringify(b2.metrics) && b1.estimate && JSON.stringify(b1.estimate) === JSON.stringify(b2.estimate)
      && bOther.available === true && bOther.metrics.microF1.ciLow <= bOther.metrics.microF1.ciHigh
      && bAlpha.alpha === 0.1 && bAlpha.ciPercent === 90 && bAlpha.metrics.microF1.ciLow <= bAlpha.metrics.microF1.ciHigh
      && bClamp.resamples === 10 && bClamp.available === true && bClamp.validResamples === 10
      && bOne.available === false && bOne.reason === 'insufficient-subjects' && bOne.resamples === 0 && bOne.metrics === null && bOne.estimate.subjects === 1
      && bEmpty.available === false && bEmpty.subjects === 0 && bEmpty.metrics === null
      && bPerfect.available === true && bPerfect.metrics.microF1.ciLow === 1 && bPerfect.metrics.microF1.ciHigh === 1
      && bPerfect.metrics.macroF1.ciLow === 1 && bPerfect.metrics.macroF1.ciHigh === 1
      && bPerfect.metrics.microF1.estimate === 1 && bPerfect.metrics.farPerMinute.ciHigh === 0
      && b1.warnings.some((w) => w.code === 'few-subjects-ci' && w.subjects === 4 && /不能据此宣称统计显著/.test(w.message))
      && bMany.warnings.length === 0 && /探索性|不可解释为确证性/.test(b1.note);
    if (!ok) throw new Error(JSON.stringify({ b1, bOne, bEmpty, bPerfect, bManyWarn: bMany.warnings }));
    check('bootstrapSubjectMetrics：4 受试者混合夹具估计与聚合一致、CI 有序且覆盖估计、同种子完全可复现；全对夹具 CI=[1,1] 且 FAR=[0,0]；受试者<2/空输入不可用；重采样数下限钳制 10；alpha 可配；<20 受试者警告、20 人无警告', true);
  } catch (err) {
    check('bootstrapSubjectMetrics：4 受试者混合夹具估计与聚合一致、CI 有序且覆盖估计、同种子完全可复现；全对夹具 CI=[1,1] 且 FAR=[0,0]；受试者<2/空输入不可用；重采样数下限钳制 10；alpha 可配；<20 受试者警告、20 人无警告', false, String(err.message || err));
  }

  // 夹具文件
  const dsMixedFile = path.join(tmp, 'ds-mixed.json');
  fs.writeFileSync(dsMixedFile, JSON.stringify(buildDataset(['S01', 'S02'])), 'utf8');
  const dsPerfectFile = path.join(tmp, 'ds-perfect.json');
  fs.writeFileSync(dsPerfectFile, JSON.stringify(buildDataset(['S01', 'S02', 'S03', 'S04'])), 'utf8');

  // 3) CLI：混合夹具（2 人检出 2 人漏检），默认无 metricsCI；--subject-ci 与数值选项自动开启；与报告一致/可复现
  try {
    const rBase = run([dsMixedFile, '--min-group-size', '2']);
    if (rBase.status !== 0) throw new Error(`基线退出码=${rBase.status} stderr=${rBase.stderr}`);
    const dBase = JSON.parse(rBase.stdout);
    const args = [dsMixedFile, '--min-group-size', '2', '--subject-ci', '--ci-bootstrap', '100', '--ci-seed', '5', '--ci-alpha', '0.05'];
    const rCi = run(args);
    if (rCi.status !== 0) throw new Error(`--subject-ci 退出码=${rCi.status} stderr=${rCi.stderr}`);
    const dCi = JSON.parse(rCi.stdout);
    const rCi2 = run(args);
    const dCi2 = JSON.parse(rCi2.stdout);
    const rAuto = run([dsMixedFile, '--min-group-size', '2', '--ci-bootstrap', '40']);
    const dAuto = rAuto.status === 0 ? JSON.parse(rAuto.stdout) : null;
    const rDefault = run([dsMixedFile, '--min-group-size', '2', '--subject-ci']);
    const dDefault = rDefault.status === 0 ? JSON.parse(rDefault.stdout) : null;
    const ci = dCi.metricsCI || {};
    const m = ci.metrics || {};
    const ok = !('metricsCI' in dBase) && 'metricsCI' in dCi
      && dBase.subjectCount === 4 && dBase.micro.TP === 2 && dBase.micro.FP === 0 && dBase.micro.FN === 2
      && dBase.micro.f1 === 0.667 && dBase.macro.f1 === 0.5 && dBase.macro.f1 === 0.5
      && ci.available === true && ci.subjects === 4 && ci.resamples === 100 && ci.seed === 5 && ci.alpha === 0.05 && ci.ciPercent === 95
      && ci.estimate && Math.abs(ci.estimate.microF1 - dCi.micro.f1) < 0.001 && ci.estimate.macroF1 === dCi.macro.f1
      && ci.estimate.TP === dCi.micro.TP && ci.estimate.FP === dCi.micro.FP && ci.estimate.FN === dCi.micro.FN
      && m.microF1 && Math.abs(m.microF1.estimate - dCi.micro.f1) < 0.001 && m.microF1.ciLow <= m.microF1.ciHigh
      && m.microF1.ciLow >= 0 && m.microF1.ciHigh <= 1 && m.microF1.ciLow <= m.microF1.estimate && m.microF1.estimate <= m.microF1.ciHigh
      && m.macroF1 && m.macroF1.estimate === dCi.macro.f1 && m.macroF1.ciLow <= m.macroF1.ciHigh
      && m.microPrecision && m.microRecall && m.farPerMinute
      && ci.warnings.some((w) => w.code === 'few-subjects-ci') && ci.exploratoryOnly === true
      && JSON.stringify(ci) === JSON.stringify(dCi2.metricsCI)
      && dAuto && dAuto.metricsCI.available === true && dAuto.metricsCI.resamples === 40 && dAuto.metricsCI.seed === 42 && dAuto.metricsCI.alpha === 0.05
      && dDefault && dDefault.metricsCI.available === true && dDefault.metricsCI.resamples === 300 && dDefault.metricsCI.seed === 42 && dDefault.metricsCI.ciPercent === 95
      && dCi.fairness && !('inference' in dCi.fairness) && dCi.fairness.dimensions?.glasses?.inference === undefined
      && /受试者级 bootstrap 100 次/.test(rCi.stderr) && /micro F1 0\.6667 \[/.test(rCi.stderr) && /探索性/.test(rCi.stderr)
      && !JSON.stringify(dCi).includes('NaN');
    if (!ok) throw new Error(JSON.stringify({ base: { micro: dBase.micro, macro: dBase.macro, hasCi: 'metricsCI' in dBase }, ci, auto: dAuto?.metricsCI && { res: dAuto.metricsCI.resamples }, def: dDefault?.metricsCI && { res: dDefault.metricsCI.resamples }, stderr: rCi.stderr.slice(-240) }));
    check('CLI 混合夹具（2 人检出/2 人漏检）：默认无 metricsCI；--subject-ci 输出 metricsCI（estimate 与报告 micro/macro/F1=0.6667/TP·FP·FN 一致、CI 有序且覆盖估计、小样本警告、同种子可复现）；--ci-bootstrap 自动开启；单独 --subject-ci 用默认 300/42/0.05；不触发公平性 inference；stderr 含探索性摘要', true);
  } catch (err) {
    check('CLI 混合夹具（2 人检出/2 人漏检）：默认无 metricsCI；--subject-ci 输出 metricsCI（estimate 与报告 micro/macro/F1=0.6667/TP·FP·FN 一致、CI 有序且覆盖估计、小样本警告、同种子可复现）；--ci-bootstrap 自动开启；单独 --subject-ci 用默认 300/42/0.05；不触发公平性 inference；stderr 含探索性摘要', false, String(err.message || err));
  }

  // 4) CLI：全对夹具 CI 退化为 [1,1]，FAR=[0,0]
  try {
    const r = run([dsPerfectFile, '--min-group-size', '2', '--subject-ci', '--ci-bootstrap', '60', '--ci-seed', '3']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const m = d.metricsCI?.metrics || {};
    const ok = d.micro.TP === 4 && d.micro.FP === 0 && d.micro.FN === 0 && d.micro.f1 === 1 && d.macro.f1 === 1
      && d.metricsCI.available === true && d.metricsCI.resamples === 60 && d.metricsCI.seed === 3
      && m.microF1.estimate === 1 && m.microF1.ciLow === 1 && m.microF1.ciHigh === 1
      && m.macroF1.estimate === 1 && m.macroF1.ciLow === 1 && m.macroF1.ciHigh === 1
      && m.microPrecision.ciLow === 1 && m.microPrecision.ciHigh === 1 && m.microRecall.ciLow === 1 && m.microRecall.ciHigh === 1
      && m.farPerMinute.estimate === 0 && m.farPerMinute.ciLow === 0 && m.farPerMinute.ciHigh === 0
      && d.metricsCI.warnings.some((w) => w.code === 'few-subjects-ci');
    if (!ok) throw new Error(JSON.stringify({ micro: d.micro, ci: d.metricsCI }));
    check('CLI 全对夹具（4 受试者均检出）：metricsCI 可用且 estimate 与 micro/macro 一致，microF1/macroF1/microPrecision/microRecall 的 95% CI 均退化为 [1,1]，FAR/min CI 为 [0,0]', true);
  } catch (err) {
    check('CLI 全对夹具（4 受试者均检出）：metricsCI 可用且 estimate 与 micro/macro 一致，microF1/macroF1/microPrecision/microRecall 的 95% CI 均退化为 [1,1]，FAR/min CI 为 [0,0]', false, String(err.message || err));
  }

  // 5) 参数负例与 --help（并确认既有 --inference/--bootstrap 语义未被破坏）
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 170) });
    };
    expect2('--ci-bootstrap 缺值', [dsMixedFile, '--ci-bootstrap'], /--ci-bootstrap 需要参数值/);
    expect2('--ci-alpha 缺值', [dsMixedFile, '--ci-alpha'], /--ci-alpha 需要参数值/);
    expect2('--ci-seed 缺值', [dsMixedFile, '--ci-seed'], /--ci-seed 需要参数值/);
    expect2('--ci-bootstrap 低于下限', [dsMixedFile, '--ci-bootstrap', '5'], /--ci-bootstrap 需要在 10–2000 之间/);
    expect2('--ci-bootstrap 超过上限', [dsMixedFile, '--ci-bootstrap', '5000'], /--ci-bootstrap 需要在 10–2000 之间/);
    expect2('--ci-bootstrap 非整数', [dsMixedFile, '--ci-bootstrap', '20.5'], /--ci-bootstrap 需要非负整数/);
    expect2('--ci-bootstrap 非数字', [dsMixedFile, '--ci-bootstrap', 'abc'], /--ci-bootstrap 需要非负整数/);
    expect2('--ci-seed 负数', [dsMixedFile, '--ci-seed', '-1'], /--ci-seed 需要非负整数/);
    expect2('--ci-seed 超上限', [dsMixedFile, '--ci-seed', '4294967296'], /--ci-seed 需要在 0–4294967295 之间/);
    expect2('--ci-alpha=0', [dsMixedFile, '--ci-alpha', '0'], /--ci-alpha 需要 \(0,1\)/);
    expect2('--ci-alpha=1', [dsMixedFile, '--ci-alpha', '1'], /--ci-alpha 需要 \(0,1\)/);
    expect2('--ci-alpha 非数字', [dsMixedFile, '--ci-alpha', 'abc'], /--ci-alpha 需要 \(0,1\)/);
    const rInf = run([dsMixedFile, '--min-group-size', '2', '--inference', '--bootstrap', '60', '--permutations', '100', '--inference-seed', '2', '--alpha', '0.05']);
    const dInf = rInf.status === 0 ? JSON.parse(rInf.stdout) : null;
    const infOk = rInf.status === 0 && dInf.fairness?.inference?.requested === true && dInf.fairness.inference.bootstrap === 60
      && dInf.fairness.inference.permutations === 100 && dInf.fairness.inference.seed === 2
      && dInf.fairness.dimensions?.skinTone?.inference?.performed === true && !('metricsCI' in dInf);
    const help = run(['--help']);
    const helpOk = help.status === 0 && /--subject-ci/.test(help.stdout || '') && /--ci-bootstrap/.test(help.stdout || '') && /--ci-alpha/.test(help.stdout || '') && /--ci-seed/.test(help.stdout || '');
    if (bad.length || !infOk || !helpOk) throw new Error(JSON.stringify({ bad, infOk, helpOk, stderr: rInf.stderr.slice(-160) }));
    check('参数校验：--ci-bootstrap/--ci-alpha/--ci-seed 缺值/越界/非整数/非数字与非法 alpha 均退出 2；既有 --inference/--bootstrap/--alpha 公平性推断语义不变且不产生 metricsCI；--help 列出四个新选项', true);
  } catch (err) {
    check('参数校验：--ci-bootstrap/--ci-alpha/--ci-seed 缺值/越界/非整数/非数字与非法 alpha 均退出 2；既有 --inference/--bootstrap/--alpha 公平性推断语义不变且不产生 metricsCI；--help 列出四个新选项', false, String(err.message || err));
  }

  // 6) 变异基线补测：受试者数边界（恰 2 人可用）、alpha=0 回退默认、零活动受试者 F1=0 不计 NaN
  try {
    const two = [
      { subject: 'A', TP: 3, FP: 1, FN: 1, durationSec: 60, f1: 0.75 },
      { subject: 'B', TP: 2, FP: 0, FN: 2, durationSec: 60, f1: 0.6667 },
    ];
    const est = subjectMetricsEstimate(two);
    const bAlpha0 = bootstrapSubjectMetrics(two, { bootstrap: 20, alpha: 0 });
    const bDef = bootstrapSubjectMetrics(two, { bootstrap: 20 });
    const bOne = bootstrapSubjectMetrics([two[0]], { bootstrap: 20 });
    const zeroPair = [
      { subject: 'A', TP: 1, FP: 0, FN: 0, f1: 1, durationSec: 60 },
      { subject: 'B', TP: 0, FP: 0, FN: 0, durationSec: 60 },
    ];
    const zeroEst = subjectMetricsEstimate(zeroPair);
    const ok = est.subjects === 2 && est.TP === 5 && est.FP === 1 && est.FN === 3
      && est.microPrecision === 0.8333 && est.microRecall === 0.625 && est.microF1 === 0.7143
      && est.macroF1 === 0.7084 && est.farPerMinute === 0.5
      && bAlpha0.available === true && bAlpha0.alpha === 0.05 && bAlpha0.ciPercent === 95 && bAlpha0.resamples === 20
      && bAlpha0.metrics && bAlpha0.metrics.microF1 && bAlpha0.metrics.microF1.estimate === 0.7143
      && bAlpha0.metrics.microF1.ciLow <= bAlpha0.metrics.microF1.estimate && bAlpha0.metrics.microF1.ciHigh >= bAlpha0.metrics.microF1.estimate
      && bDef.available === true && bDef.resamples === 20 && bDef.alpha === 0.05
      && bOne.available === false && bOne.reason === 'insufficient-subjects' && bOne.resamples === 0 && bOne.metrics === null
      && zeroEst.subjects === 2 && zeroEst.macroF1 === 0.5 && zeroEst.microF1 === 1 && zeroEst.farPerMinute === 0;
    if (!ok) throw new Error(JSON.stringify({ est, bAlpha0: { a: bAlpha0.available, alpha: bAlpha0.alpha, ci: bAlpha0.ciPercent, m: bAlpha0.metrics && bAlpha0.metrics.microF1 }, bDef: { a: bDef.available, r: bDef.resamples, alpha: bDef.alpha }, bOne: { a: bOne.available, reason: bOne.reason }, zeroEst }));
    check('受试者级边界：恰 2 名受试者即可估计 bootstrap（available=true，n<2 才不可用）；alpha=0 回退默认 0.05/95% CI；聚合 micro/macro/FAR 精确值（0.8333/0.625/0.7143/0.7084/0.5）；TP=FP=FN=0 受试者按 F1=0 参与 macro（1 与 0 → 0.5）而非 NaN', true);
  } catch (err) {
    check('受试者级边界：恰 2 名受试者即可估计 bootstrap（available=true，n<2 才不可用）；alpha=0 回退默认 0.05/95% CI；聚合 micro/macro/FAR 精确值（0.8333/0.625/0.7143/0.7084/0.5）；TP=FP=FN=0 受试者按 F1=0 参与 macro（1 与 0 → 0.5）而非 NaN', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 受试者级 cluster bootstrap 不确定区间回归（ACC-18 / ACC-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
