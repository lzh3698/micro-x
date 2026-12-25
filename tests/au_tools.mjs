/**
 * tests/au_tools.mjs — EXT-B-03：AU 映射对照统计工具回归（纯 Node）
 *
 * 覆盖：
 *  - assets/js/au-validation.js 纯函数：Pearson r/CI、ICC(2,1)、bootstrap 确定性区间、
 *    agreementMetrics、可用性分级（usable/limited/unusable/insufficient-data）；
 *  - 第七十七批：Bland–Altman 一致性界限 blandAltman（bias/SD/95% LoA/比例/CI/比例偏倚）及嵌套与 CLI 接线；
 *  - scripts/validate_au.mjs：旧式单 AU 位置参数兼容、--out 与 stdout 一致；
 *  - 多 AU/--au auto 与 OpenFace 列名（AU04_r/AU07_r/AU12_r ↔ AU4/AU7/AU12）自动匹配、
 *    有效 AU usable、无关 AU7 unusable、--min-samples 提高后全部 insufficient-data；
 *  - 非重叠时间轴 n=0 输出 insufficient-data；参数/文件/缺列错误退出 2、--help 退出 0。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AU_VALIDATION_DEFAULTS,
  agreementMetrics,
  classifyAuAgreement,
  bootstrapAgreement,
  blandAltman,
  pearsonR,
  pearsonCi95,
  icc21,
} from '../assets/js/au-validation.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'validate_au.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-au-'));
const near = (a, b, eps = 0.002) => Math.abs(a - b) <= eps;

function goodPair(i, n = 60) {
  const y = 0.1 + 0.75 * (0.5 + 0.5 * Math.sin(i * 0.21));
  const x = y + 0.02 * Math.sin(i * 1.37);
  return [x, y];
}

try {
  // 1) 纯函数指标与 bootstrap 确定性
  try {
    const pairs = Array.from({ length: 60 }, (_, i) => goodPair(i));
    const xs = pairs.map((p) => p[0]);
    const ys = pairs.map((p) => p[1]);
    const r = pearsonR(xs, ys);
    const icc = icc21(pairs);
    const m = agreementMetrics(pairs, { threshold: 0.3, bootstrap: { resamples: 120, seed: 7 } });
    const b1 = bootstrapAgreement(pairs, { resamples: 120, seed: 7 });
    const b2 = bootstrapAgreement(pairs, { resamples: 120, seed: 7 });
    const iccSame = icc21([[1, 1], [2, 2], [3, 3], [4, 4]]);
    const iccOpposite = icc21([[0, 1], [1, 0], [0, 1], [1, 0]]);
    const ok = r > 0.99 && icc > 0.95 && near(iccSame, 1, 0.0001) && iccOpposite < 0
      && m.n === 60 && m.pearsonR > 0.99 && m.icc21 > 0.95 && m.mae < 0.02 && m.rmse >= m.mae
      && Math.abs(m.bias) < 0.01 && m.pearsonRci95 && m.pearsonRci95[0] <= m.pearsonR && m.pearsonRci95[1] >= m.pearsonR
      && m.icc21ci95 && m.icc21ci95[0] <= m.icc21 + 0.05 && m.icc21ci95[1] >= m.icc21 - 0.05
      && m.maeCi95 && m.maeCi95[0] <= m.mae + 0.03 && m.maeCi95[1] >= m.mae - 0.01
      && JSON.stringify(b1) === JSON.stringify(b2) && m.bootstrap.resamples === 120 && m.bootstrap.seed === 7
      && m.thresholdCounts.TP + m.thresholdCounts.FP + m.thresholdCounts.FN > 0
      && near(m.thresholdF1, (2 * m.thresholdCounts.TP) / (2 * m.thresholdCounts.TP + m.thresholdCounts.FP + m.thresholdCounts.FN))
      && classifyAuAgreement(m).status === 'usable';
    check('au-validation 纯函数：Pearson r/CI、ICC(2,1)、MAE/RMSE/偏差、阈值 F1、bootstrap 确定性与 usable 分级', ok,
      JSON.stringify({ r, icc, iccSame, iccOpposite, m }));
  } catch (err) {
    check('au-validation 纯函数：Pearson r/CI、ICC(2,1)、MAE/RMSE/偏差、阈值 F1、bootstrap 确定性与 usable 分级', false, String(err.message || err));
  }

  // 2) 可用性分级阈值
  try {
    const usable = classifyAuAgreement({ n: 40, pearsonR: 0.85, icc21: 0.8, mae: 0.04 });
    const limited = classifyAuAgreement({ n: 40, pearsonR: 0.6, icc21: 0.5, mae: 0.1 });
    const bad = classifyAuAgreement({ n: 40, pearsonR: 0.4, icc21: 0.3, mae: 0.13 });
    const insufficient = classifyAuAgreement({ n: 12, pearsonR: 0.99, icc21: 0.99, mae: 0.01 });
    const ok = usable.status === 'usable' && usable.usable && !usable.unusable && usable.reasons.length === 0
      && limited.status === 'limited' && limited.usable && !limited.unusable
      && limited.reasons.includes('pearsonR<0.7') && limited.reasons.includes('icc21<0.6') && limited.reasons.includes('mae>0.08')
      && bad.status === 'unusable' && !bad.usable && bad.unusable
      && bad.reasons.includes('pearsonR<0.5') && bad.reasons.includes('icc21<0.4') && bad.reasons.includes('mae>0.12')
      && insufficient.status === 'insufficient-data' && !insufficient.usable && !insufficient.unusable && insufficient.insufficient
      && insufficient.reasons[0] === `n<${AU_VALIDATION_DEFAULTS.minSamples}`
      && classifyAuAgreement({ n: 40, pearsonR: 0.8, icc21: null, mae: 0.05 }).reasons.includes('icc21<0.4');
    check('可用性分级：usable、limited（strong 阈值未达）、unusable（最低阈值/ICC 缺失）、insufficient-data（n<minSamples）', ok,
      JSON.stringify({ usable, limited, bad, insufficient }));
  } catch (err) {
    check('可用性分级：usable、limited（strong 阈值未达）、unusable（最低阈值/ICC 缺失）、insufficient-data（n<minSamples）', false, String(err.message || err));
  }

  // 构造 CSV
  const mkRows = (header, lines) => [header, ...lines].join('\n') + '\n';
  const n = 60;
  const goodLines = [];
  for (let i = 0; i < n; i++) {
    const t = (i * 0.1).toFixed(2);
    const y4 = (0.1 + 0.75 * (0.5 + 0.5 * Math.sin(i * 0.21))).toFixed(4);
    const x4 = (Number(y4) + 0.02 * Math.sin(i * 1.37)).toFixed(4);
    const y12 = (0.12 + 0.7 * (0.5 + 0.5 * Math.cos(i * 0.17))).toFixed(4);
    const x12 = (Number(y12) + 0.018 * Math.sin(i * 0.93)).toFixed(4);
    const y7 = i % 2 ? '0.9' : '0.1';
    const x7 = (0.5 + 0.01 * Math.sin(i * 1.1)).toFixed(4);
    goodLines.push({ t, x4, y4, x12, y12, x7, y7 });
  }
  const refFile = path.join(tmp, 'ref.csv');
  const predFile = path.join(tmp, 'pred.csv');
  fs.writeFileSync(refFile, mkRows('t,AU4,AU12', goodLines.map((r) => `${r.t},${r.y4},${r.y12}`)), 'utf8');
  fs.writeFileSync(predFile, mkRows('t,AU4,AU12', goodLines.map((r) => `${r.t},${r.x4},${r.x12}`)), 'utf8');

  // 3) CLI 旧式单 AU 位置参数 + --out
  try {
    const outFile = path.join(tmp, 'report-one.json');
    const r = run([predFile, refFile, 'AU4', '--out', outFile, '--bootstrap', '100', '--seed', '7']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const fromFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const x = d.results && d.results[0];
    const ok = d.schema === 'microx-au-validation' && d.version === 1 && d.appVersion
      && Array.isArray(d.results) && d.results.length === 1 && x.au === 'AU4'
      && x.columns.predicted === 'AU4' && x.columns.reference === 'AU4'
      && x.refRows === 60 && x.predRows === 60 && x.aligned === 60 && x.matchRate === 1
      && x.status === 'usable' && x.usable === true && x.reasons.length === 0
      && x.pearsonR > 0.99 && x.icc21 > 0.95 && x.mae < 0.02 && Array.isArray(x.pearsonRci95)
      && Array.isArray(x.icc21ci95) && Array.isArray(x.maeCi95) && x.bootstrap.resamples === 100 && x.bootstrap.seed === 7
      && x.thresholdCounts && d.config.toleranceSec === 0.05 && d.config.threshold === 0.3 && d.config.minSamples === 30
      && d.summary.total === 1 && d.summary.usable === 1 && d.summary.usableAus.join(',') === 'AU4'
      && JSON.stringify(fromFile) === JSON.stringify(d) && /AU 对照/.test(r.stderr);
    check('CLI 单 AU 旧式位置参数：JSON schema/完整指标/可用性 usable、--out 与 stdout 一致、stderr 摘要', ok,
      JSON.stringify({ status: x?.status, n: x?.n, r: x?.pearsonR, icc: x?.icc21, mae: x?.mae, summary: d.summary, sameFile: JSON.stringify(fromFile) === JSON.stringify(d) }));
  } catch (err) {
    check('CLI 单 AU 旧式位置参数：JSON schema/完整指标/可用性 usable、--out 与 stdout 一致、stderr 摘要', false, String(err.message || err));
  }

  // 4) --au auto + OpenFace 列名别名 + 混入无关 AU7（unusable）
  const predOf = path.join(tmp, 'pred-openface.csv');
  const refMf = path.join(tmp, 'ref-multi.csv');
  fs.writeFileSync(predOf, mkRows('t,AU04_r,AU07_r,AU12_r', goodLines.map((r) => `${r.t},${r.x4},${r.x7},${r.x12}`)), 'utf8');
  fs.writeFileSync(refMf, mkRows('time,AU4,AU7,AU12', goodLines.map((r) => `${r.t},${r.y4},${r.y7},${r.y12}`)), 'utf8');
  try {
    const r = run([predOf, refMf, '--au', 'auto', '--min-samples', '20', '--bootstrap', '80', '--seed', '11']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const byAu = Object.fromEntries(d.results.map((x) => [x.au, x]));
    const ok = JSON.stringify(d.results.map((x) => x.au)) === JSON.stringify(['AU4', 'AU7', 'AU12'])
      && byAu.AU4.columns.predicted === 'AU04_r' && byAu.AU4.columns.reference === 'AU4' && byAu.AU4.status === 'usable'
      && byAu.AU12.columns.predicted === 'AU12_r' && byAu.AU12.columns.reference === 'AU12' && byAu.AU12.status === 'usable'
      && byAu.AU7.columns.predicted === 'AU07_r' && byAu.AU7.columns.reference === 'AU7'
      && byAu.AU7.status === 'unusable' && byAu.AU7.usable === false && byAu.AU7.unusable === true
      && byAu.AU7.reasons.includes('pearsonR<0.5') && byAu.AU7.reasons.includes('mae>0.12')
      && d.summary.total === 3 && d.summary.usable === 2 && d.summary.limited === 0 && d.summary.unusable === 1 && d.summary.insufficientData === 0
      && d.summary.usableAus.join(',') === 'AU4,AU12' && d.summary.unusableAus.join(',') === 'AU7';
    check('CLI --au auto：OpenFace 别名（AU04_r/AU07_r/AU12_r ↔ AU4/AU7/AU12）匹配、受试可用 2 个、无关 AU7 明确 unusable 并给出原因', ok,
      JSON.stringify({ order: d.results.map((x) => [x.au, x.status, x.columns, x.pearsonR, x.icc21, x.mae, x.reasons]), summary: d.summary }));
  } catch (err) {
    check('CLI --au auto：OpenFace 别名（AU04_r/AU07_r/AU12_r ↔ AU4/AU7/AU12）匹配、受试可用 2 个、无关 AU7 明确 unusable 并给出原因', false, String(err.message || err));
  }

  // 5) 明确子集、提高 min-samples 后全部 insufficient-data、非重叠时间轴 n=0
  try {
    const rSub = run([predOf, refMf, '--au', 'AU4,AU12', '--min-samples', '20', '--bootstrap', '60']);
    if (rSub.status !== 0) throw new Error(`子集退出码=${rSub.status} stderr=${rSub.stderr}`);
    const sub = JSON.parse(rSub.stdout);
    const rHigh = run([predOf, refMf, '--au', 'auto', '--min-samples', '100', '--bootstrap', '60']);
    if (rHigh.status !== 0) throw new Error(`高阈值退出码=${rHigh.status} stderr=${rHigh.stderr}`);
    const high = JSON.parse(rHigh.stdout);
    const farRef = path.join(tmp, 'ref-far.csv');
    fs.writeFileSync(farRef, mkRows('t,AU4', goodLines.map((r, i) => `${(10 + i * 0.1).toFixed(2)},${r.y4}`)), 'utf8');
    const rFar = run([predFile, farRef, 'AU4']);
    if (rFar.status !== 0) throw new Error(`非重叠退出码=${rFar.status} stderr=${rFar.stderr}`);
    const far = JSON.parse(rFar.stdout);
    const farRes = far.results[0];
    const ok = sub.results.length === 2 && sub.results.every((x) => x.status === 'usable')
      && sub.summary.usable === 2 && sub.summary.unusable === 0
      && high.results.length === 3 && high.results.every((x) => x.status === 'insufficient-data' && x.usable === false && x.insufficient === true && x.reasons[0] === 'n<100')
      && high.summary.insufficientData === 3 && high.summary.usable === 0 && high.summary.insufficientAus.join(',') === 'AU4,AU7,AU12'
      && farRes.n === 0 && farRes.aligned === 0 && farRes.matchRate === 0 && farRes.status === 'insufficient-data' && farRes.insufficient === true
      && farRes.reasons[0] === 'n<30';
    check('CLI 子集/阈值：--au AU4,AU12 仅 2 个可用；--min-samples 100 全部 insufficient-data；非重叠时间轴 n=0 归入 insufficient-data', ok,
      JSON.stringify({ sub: sub.summary, high: high.summary, far: { n: farRes.n, matchRate: farRes.matchRate, status: farRes.status, reasons: farRes.reasons } }));
  } catch (err) {
    check('CLI 子集/阈值：--au AU4,AU12 仅 2 个可用；--min-samples 100 全部 insufficient-data；非重叠时间轴 n=0 归入 insufficient-data', false, String(err.message || err));
  }

  // 6) 参数/文件/列错误退出 2；--help 退出 0
  try {
    const noShared = path.join(tmp, 'ref-au9.csv');
    fs.writeFileSync(noShared, mkRows('t,AU9', goodLines.map((r) => `${r.t},0.5`)), 'utf8');
    const missingArg = run([predFile]);
    const missingFile = run([path.join(tmp, 'pred-missing.csv'), refFile]);
    const badCol = run([predFile, refFile, '--au', 'AU9']);
    const noSharedAuto = run([predFile, noShared, '--au', 'auto']);
    const badMin = run([predFile, refFile, '--min-samples', '0']);
    const unknown = run([predFile, refFile, '--nope']);
    const badTol = run([predFile, refFile, '--tol', '-1']);
    const help = run(['--help']);
    const ok = missingArg.status === 2 && /用法/.test(missingArg.stderr)
      && missingFile.status === 2 && /无法读取/.test(missingFile.stderr)
      && badCol.status === 2 && /缺少 AU 列/.test(badCol.stderr)
      && noSharedAuto.status === 2 && /未找到可对照的 AU/.test(noSharedAuto.stderr)
      && badMin.status === 2 && /正整数/.test(badMin.stderr)
      && unknown.status === 2 && /未知参数/.test(unknown.stderr)
      && badTol.status === 2 && /正数/.test(badTol.stderr)
      && help.status === 0 && /用法/.test(help.stdout) && /--au/.test(help.stdout) && /--min-samples/.test(help.stdout);
    check('参数校验：缺文件/缺列/auto 无交集/非法 --min-samples/--tol/未知选项退出 2，--help 退出 0', ok,
      JSON.stringify({ missingArg: missingArg.status, missingFile: missingFile.status, badCol: badCol.status, noSharedAuto: noSharedAuto.status, badMin: badMin.status, unknown: unknown.status, badTol: badTol.status, help: help.status }));
  } catch (err) {
    check('参数校验：缺文件/缺列/auto 无交集/非法 --min-samples/--tol/未知选项退出 2，--help 退出 0', false, String(err.message || err));
  }

  // 7) Bland–Altman 一致性界限（第七十七批）：纯函数精确样例 + 边界 + agreementMetrics/CLI 接线
  try {
    const exact = [0.2, 0.2, 0.2, 0.2, 0.2].map((y, i) => [y + [0.1, 0.2, 0.3, 0.4, 0.5][i], y]);
    const ba = blandAltman(exact);
    const baZ = blandAltman(exact, { z: 2.5 });
    const baBadZ = blandAltman(exact, { z: 'abc' });
    const baZeroZ = blandAltman(exact, { z: 0 });
    const baOne = blandAltman([[0.5, 0.2]]);
    const baEmpty = blandAltman([]);
    const baFlat = blandAltman([[0.2, 0.2], [0.2, 0.2], [0.2, 0.2]]); // 差值全 0：SD=0、LoA=[0,0]、均值无方差
    const baOutside = blandAltman([[0.0, 0.2], [0.6, 0.4], [0.6, 0.4]]); // 差值 -0.2,0.2,0.2：bias=0.0667, sd=0.2309 → LoA [-0.3859,0.5193] 需构造外点
    const baExtreme = blandAltman([[2.0, 0.2], [0.2, 0.2], [0.2, 0.2], [0.2, 0.2], [0.2, 0.2], [0.2, 0.2]]);
    const approx = (a, b, eps = 0.001) => Math.abs(a - b) <= eps;
    const sd = Math.sqrt(0.025);
    const m = agreementMetrics(exact, { bootstrap: { resamples: 50, seed: 1 } });
    const mEmpty = agreementMetrics([], { bootstrap: false });
    const rCli = run([predFile, refFile, 'AU4', '--bootstrap', '60', '--seed', '3']);
    if (rCli.status !== 0) throw new Error(`CLI 退出码=${rCli.status} stderr=${rCli.stderr}`);
    const dCli = JSON.parse(rCli.stdout);
    const cba = dCli.results[0].blandAltman;
    const ok = ba.available === true && ba.n === 5 && approx(ba.bias, 0.3) && approx(ba.sdDiff, sd, 0.0002)
      && approx(ba.lowerLoA, 0.3 - 1.96 * sd, 0.0002) && approx(ba.upperLoA, 0.3 + 1.96 * sd, 0.0002) && ba.z === 1.96
      && ba.withinLoA === 5 && ba.outsideLoA === 0 && ba.proportionWithinLoA === 1
      && approx(ba.biasCi95[0], 0.3 - 1.96 * sd / Math.sqrt(5), 0.0002) && approx(ba.biasCi95[1], 0.3 + 1.96 * sd / Math.sqrt(5), 0.0002)
      && approx(ba.biasPercent, 150, 0.01) && approx(ba.meanRef, 0.2, 0.0001) && approx(ba.slope, 2, 0.0001) && approx(ba.intercept, -0.4, 0.0001)
      && approx(baZ.lowerLoA, 0.3 - 2.5 * sd, 0.0002) && approx(baZ.upperLoA, 0.3 + 2.5 * sd, 0.0002) && baZ.z === 2.5
      && baBadZ.z === 1.96 && approx(baBadZ.lowerLoA, ba.lowerLoA, 0.0001) && baZeroZ.z === 1.96
      && baOne.available === false && baOne.reason === 'insufficient-pairs' && baOne.n === 1 && baOne.bias === null && baOne.biasCi95 === null && baOne.proportionWithinLoA === null
      && baEmpty.available === false && baEmpty.n === 0 && baEmpty.outsideLoA === 0
      && baFlat.available === true && baFlat.sdDiff === 0 && baFlat.lowerLoA === 0 && baFlat.upperLoA === 0 && baFlat.withinLoA === 3 && baFlat.slope === null && baFlat.intercept === null && /无法估计比例偏倚/.test(baFlat.proportionalBiasNote)
      && baOutside.available === true && baOutside.n === 3 && baOutside.withinLoA === 3 && baOutside.outsideLoA === 0
      && baExtreme.available === true && baExtreme.n === 6 && baExtreme.withinLoA + baExtreme.outsideLoA === 6 && baExtreme.withinLoA >= 4 && approx(baExtreme.proportionWithinLoA, baExtreme.withinLoA / 6, 0.0002)
      && /非显著性检验/.test(ba.proportionalBiasNote) && /ACC-02/.test(ba.note)
      && m.blandAltman && m.blandAltman.available === true && m.blandAltman.n === 5 && m.blandAltman.bias === 0.3 && m.blandAltman.withinLoA === 5 && approx(m.blandAltman.sdDiff, sd, 0.0002)
      && mEmpty.blandAltman && mEmpty.blandAltman.available === false && mEmpty.blandAltman.n === 0
      && cba && cba.available === true && cba.n === dCli.results[0].aligned && cba.lowerLoA <= cba.bias && cba.bias <= cba.upperLoA
      && cba.withinLoA >= 0 && cba.withinLoA <= cba.n && cba.proportionWithinLoA >= 0 && cba.proportionWithinLoA <= 1 && /ACC-02/.test(cba.note);
    if (!ok) throw new Error(JSON.stringify({ ba, baZ, baOne, baFlat, baExtreme, mBA: m.blandAltman, mEmptyBA: mEmpty.blandAltman, cba }));
    check('Bland–Altman：精确样例 bias=0.3、sd=0.1581、LoA=[-0.0099,0.6099]、bias CI 与比例偏倚 slope=2/intercept=-0.4；z 可配且非法/0 回退 1.96；n<2 不可用；零方差保护；极端点统计自洽；agreementMetrics 嵌套与 CLI 结果字段接线', true);
  } catch (err) {
    check('Bland–Altman：精确样例 bias=0.3、sd=0.1581、LoA=[-0.0099,0.6099]、bias CI 与比例偏倚 slope=2/intercept=-0.4；z 可配且非法/0 回退 1.96；n<2 不可用；零方差保护；极端点统计自洽；agreementMetrics 嵌套与 CLI 结果字段接线', false, String(err.message || err));
  }

  // 8) 变异基线补测：Pearson r 样本对齐/短序列/零方差与 Fisher z 置信区间边界
  try {
    const rShortX = pearsonR([1, 2, 3], [1, 2, 3, 4, 5]);       // 按较短长度 n=3 截断 → 完全相关 1
    const rShortY = pearsonR([1, 2, 3, 4, 5], [1, 2, 3]);       // 反向同样 n=3
    const rTwo = pearsonR([1, 2], [2, 4]);                      // n=2 完全正相关 → 1（n<2 才返回 0）
    const rOne = pearsonR([1], [2]);
    const rConstX = pearsonR([1, 1, 1], [1, 2, 3]);             // x 零方差 → 0（不得产生 NaN）
    const rConstY = pearsonR([1, 2, 3], [1, 1, 1]);             // y 零方差 → 0
    const rNeg = pearsonR([0, 1, 2, 3], [3, 2, 1, 0]);          // 完全负相关 → -1
    const ci3 = pearsonCi95(0.5, 3);                            // n<=3 → null
    const ci2 = pearsonCi95(0.5, 2);
    const ci4 = pearsonCi95(0.5, 4);                            // 精确 Fisher z 区间
    const ci10one = pearsonCi95(1, 10);                         // |r|>=1 退化区间 [1,1]
    const ciBad = pearsonCi95(NaN, 10);
    const ok = rShortX === 1 && rShortY === 1 && rTwo === 1 && rOne === 0
      && rConstX === 0 && rConstY === 0 && Number.isFinite(rConstX) && Number.isFinite(rConstY)
      && rNeg === -1
      && ci3 === null && ci2 === null && ciBad === null
      && Array.isArray(ci4) && ci4.length === 2 && ci4[0] === -0.888 && ci4[1] === 0.987
      && Array.isArray(ci10one) && ci10one[0] === 1 && ci10one[1] === 1;
    if (!ok) throw new Error(JSON.stringify({ rShortX, rShortY, rTwo, rOne, rConstX, rConstY, rNeg, ci3, ci2, ci4, ci10one, ciBad }));
    check('Pearson r 边界：长度不等按较短序列截断（[1,2,3] vs [1..5] → 1，反向同理）、n=2 完全相关=1、n=1 返回 0、任一序列零方差返回 0 且非 NaN；pearsonCi95：n<=3/非法输入返回 null、n=4 精确 [-0.888,0.987]、|r|=1 退化 [1,1]', true);
  } catch (err) {
    check('Pearson r 边界：长度不等按较短序列截断（[1,2,3] vs [1..5] → 1，反向同理）、n=2 完全相关=1、n=1 返回 0、任一序列零方差返回 0 且非 NaN；pearsonCi95：n<=3/非法输入返回 null、n=4 精确 [-0.888,0.987]、|r|=1 退化 [1,1]', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== AU 映射对照统计工具回归（EXT-B-03） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
