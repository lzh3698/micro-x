/**
 * tests/ab_compare_tools.mjs — A/B 配对统计门禁回归（路线图批次 83 / 第八十二批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) assets/js/validation-stats.js 纯函数：pairedBootstrapCI（确定性/CI 有序/常量差/非有限过滤/样本不足/clamp）；
 *     pairedPermutationTest（≤12 精确枚举手算 p 值、全零、非有限过滤、n>12 确定性 Monte Carlo、exactMaxN 覆盖）；
 *     adjustPValues（Holm/BH 手算校正、顺序保持、非法 p 按 1 fail-closed、空输入/默认参数）；
 *     pairedStatisticTest（自定义 diffFn 配对统计/翻转交换 a·b/不可用分支）；
 *     pairSubjectsByKey（交集/单侧受试者/重复键/自定义键/空输入）；
 *     comparePairedMetrics（improved/regressed/not-proven/最小实际差异/小样本警告/非有限值跳过/池化自定义指标/多重校正）；
 *  2) scripts/compare_runs.mjs CLI：subject_eval 夹具（microF1/macroF1/FAR 全部 improved、冻结指纹一致、逐受试者差值、
 *     --out 与 stdout 一致、同种子确定性、--adjust bh、--min-delta、--gate improved/no-regression 退出码、无差异 not-proven）；
 *     loso_eval 夹具（balancedAccuracy/ece 改善、缺失指标跳过、dataset.frozenSplit 指纹）；
 *     冻结不一致/--require-frozen/未冻结警告/数据集名不一致警告/单侧受试者警告/重复受试者/匹配不足/不支持报告类型/类型不一致；
 *     非法参数与 --help 退出码；错误信息与边界。
 * 说明：全部为合成夹具，仅验证统计工具链与门禁语义，不代表真实泛化/准确率/公平性结论（真实数据仍待 ACC-02）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AB_STATS_DEFAULTS, pairedBootstrapCI, pairedPermutationTest, pairedStatisticTest,
  adjustPValues, pairSubjectsByKey, comparePairedMetrics,
} from '../assets/js/validation-stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'compare_runs.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 30 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-abcompare-'));
const near = (a, b, eps = 1e-4) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const writeJson = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8'); return p; };
const close = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

const POS_DIFFS = [0.10, 0.12, 0.08, 0.15, 0.11, 0.09, 0.13, 0.14]; // n=8 全正：精确符号翻转 p = 2/256
const NEG_DIFFS = POS_DIFFS.map((x) => -x);

try {
  // 1) 默认常量
  try {
    const ok = AB_STATS_DEFAULTS.bootstrap === 1000 && AB_STATS_DEFAULTS.permutations === 2000
      && AB_STATS_DEFAULTS.alpha === 0.05 && AB_STATS_DEFAULTS.seed === 42
      && AB_STATS_DEFAULTS.minSubjects === 3 && AB_STATS_DEFAULTS.exactPermutationMaxN === 12
      && AB_STATS_DEFAULTS.maxBootstrap === 5000 && AB_STATS_DEFAULTS.maxPermutations === 20000
      && Object.isFrozen(AB_STATS_DEFAULTS);
    check('AB_STATS_DEFAULTS：bootstrap=1000/permutations=2000/alpha=0.05/seed=42/minSubjects=3/exactPermutationMaxN=12/上限 5000·20000 且冻结', ok, JSON.stringify(AB_STATS_DEFAULTS));
  } catch (err) {
    check('AB_STATS_DEFAULTS', false, String(err.message || err));
  }

  // 2) pairedBootstrapCI
  try {
    const a = pairedBootstrapCI([0.1, 0.2, 0.3, 0.4], { bootstrap: 200, seed: 42 });
    const b = pairedBootstrapCI([0.1, 0.2, 0.3, 0.4], { bootstrap: 200, seed: 42 });
    const c1 = pairedBootstrapCI([0.5, 0.5, 0.5], { bootstrap: 50 });
    const c2 = pairedBootstrapCI([0.1, NaN, 0.3, Infinity, 0.2], { bootstrap: 100, alpha: 0.1 });
    const e = pairedBootstrapCI([]);
    const one = pairedBootstrapCI([0.3]);
    const clampLow = pairedBootstrapCI([0.1, 0.2], { bootstrap: 1 });
    const clampHigh = pairedBootstrapCI([0.1, 0.2], { bootstrap: 99999, alpha: 2 });
    const ok = a.available === true && a.n === 4 && a.estimate === 0.25 && a.ciLow <= a.ciHigh
      && a.ciLow > 0 && a.ciHigh < 0.5 && a.ciPercent === 95 && a.resamples === 200 && a.seed === 42
      && JSON.stringify(a) === JSON.stringify(b)
      && c1.available && c1.estimate === 0.5 && c1.ciLow === 0.5 && c1.ciHigh === 0.5
      && c2.available && c2.n === 3 && c2.skipped === 2 && c2.estimate === 0.2 && c2.alpha === 0.1 && c2.ciPercent === 90
      && e.available === false && e.reason === 'insufficient-pairs' && e.ciLow === null && e.ciHigh === null && e.n === 0
      && one.available === false && one.reason === 'insufficient-pairs' && one.estimate === 0.3 && one.resamples === 0
      && clampLow.resamples === 10 && clampHigh.resamples === 5000 && clampHigh.alpha === 0.05;
    if (!ok) throw new Error(JSON.stringify({ a, c1, c2, e, one, clampLow: clampLow.resamples, clampHigh: clampHigh.resamples }));
    check('pairedBootstrapCI：确定性/估计 0.25 与 CI 有序有界/常量差退化 [0.5,0.5]/非有限过滤 n=3·skipped=2/alpha 0.1/样本<2 不可用/重采样与 alpha 钳制', true);
  } catch (err) {
    check('pairedBootstrapCI', false, String(err.message || err));
  }

  // 3) pairedPermutationTest
  try {
    const p1 = pairedPermutationTest([1, 2, 3]);
    const p2 = pairedPermutationTest([1, 1, 1, 1]);
    const pz = pairedPermutationTest([0, 0, 0]);
    const p3 = pairedPermutationTest([0.1, 0.2, 0.05]);
    const pn = pairedPermutationTest([0.1, NaN, 0.3]);
    const pe = pairedPermutationTest([]);
    const bigDiffs = Array(14).fill(0.1);
    const m1 = pairedPermutationTest(bigDiffs, { permutations: 500, seed: 7 });
    const m2 = pairedPermutationTest(bigDiffs, { permutations: 500, seed: 7 });
    const forcedMC = pairedPermutationTest([1, 2, 3], { permutations: 100, seed: 3, exactMaxN: 2 });
    const ok = p1.available && p1.exact === true && p1.pValue === 0.25 && p1.exceed === 2 && p1.total === 8 && p1.observed === 2
      && p2.exact === true && p2.pValue === 0.125 && p2.exceed === 2 && p2.total === 16
      && pz.exact === true && pz.pValue === 1 && pz.exceed === 8 && pz.total === 8
      && p3.exact === true && p3.pValue === 0.25 && p3.exceed === 2 && p3.total === 8
      && pn.n === 2 && pn.skipped === 1 && pn.pValue === 0.5 && pn.exceed === 2 && pn.total === 4 && pn.exact === true
      && pe.available === false && pe.reason === 'no-pairs' && pe.pValue === null
      && m1.available === true && m1.exact === false && m1.n === 14 && m1.total === 500 && m1.pValue > 0 && m1.pValue <= 0.01
      && JSON.stringify(m1) === JSON.stringify(m2)
      && forcedMC.available === true && forcedMC.exact === false && forcedMC.total === 100 && forcedMC.pValue > 0 && forcedMC.pValue <= 1;
    if (!ok) throw new Error(JSON.stringify({ p1, p2, pz, p3, pn, pe, m1, forcedMC }));
    check('pairedPermutationTest：精确枚举手算 p（[1,2,3]→0.25、[1,1,1,1]→0.125、全零→1、混合→0.25）/非有限过滤/空输入不可用/n=14 确定性 Monte Carlo（exact:false）/exactMaxN 可覆盖', true);
  } catch (err) {
    check('pairedPermutationTest', false, String(err.message || err));
  }

  // 4) adjustPValues
  try {
    const h = adjustPValues([0.01, 0.04, 0.03], { method: 'holm', alpha: 0.05 });
    const b = adjustPValues([0.01, 0.04, 0.03], { method: 'bh', alpha: 0.05 });
    const tie = adjustPValues([0.5, 0.01, 0.5]);
    const bad = adjustPValues([NaN, -1, 2, 'x', 0.02]);
    const empty = adjustPValues([]);
    const def = adjustPValues([0.02]);
    const ok = h.method === 'holm-bonferroni' && h.methodKey === 'holm' && h.m === 3
      && near(h.adjusted[0], 0.03) && near(h.adjusted[1], 0.06) && near(h.adjusted[2], 0.06)
      && h.rejected[0] === true && h.rejected[1] === false && h.rejected[2] === false
      && b.method === 'benjamini-hochberg' && b.methodKey === 'bh'
      && near(b.adjusted[0], 0.03) && near(b.adjusted[1], 0.04) && near(b.adjusted[2], 0.04)
      && b.rejected.every(Boolean)
      && near(tie.adjusted[0], 1) && near(tie.adjusted[1], 0.03) && near(tie.adjusted[2], 1)
      && bad.m === 5 && bad.raw[0] === 1 && bad.raw[1] === 0 && bad.raw[2] === 1 && bad.raw[3] === 1 && bad.raw[4] === 0.02
      && near(bad.adjusted[1], 0) && near(bad.adjusted[4], 0.08) && bad.rejected[1] === true && bad.rejected[4] === false
      && empty.m === 0 && empty.adjusted.length === 0 && empty.rejected.length === 0
      && def.methodKey === 'holm' && near(def.adjusted[0], 0.02) && def.alpha === 0.05;
    if (!ok) throw new Error(JSON.stringify({ h, b, tie, bad, empty, def }));
    check('adjustPValues：Holm [0.01,0.04,0.03]→[0.03,0.06,0.06] 拒绝 [T,F,F]；BH→[0.03,0.04,0.04] 全拒绝；顺序保持；NaN/越界/非数字按 1（-1 钳 0）fail-closed；空输入与默认参数', true);
  } catch (err) {
    check('adjustPValues', false, String(err.message || err));
  }

  // 5) pairedStatisticTest
  try {
    const pairs = POS_DIFFS.map((d, i) => ({ subject: 'S' + i, a: { v: 0.5 }, b: { v: 0.5 + d } }));
    const diffFn = (rows) => rows.reduce((s, p) => s + (p.b.v - p.a.v), 0) / rows.length;
    const t1 = pairedStatisticTest(pairs, diffFn, { bootstrap: 200, seed: 42 });
    const t2 = pairedStatisticTest(pairs, diffFn, { bootstrap: 200, seed: 42 });
    const one = pairedStatisticTest(pairs.slice(0, 1), diffFn);
    const nanFn = pairedStatisticTest(pairs, () => NaN);
    const noFn = pairedStatisticTest(pairs, null);
    const big = pairedStatisticTest(Array.from({ length: 13 }, (_, i) => ({ subject: 'B' + i, a: { v: 0 }, b: { v: 0.2 + 0.01 * i } })), diffFn, { permutations: 100, seed: 5 });
    const ok = t1.available === true && t1.n === 8 && t1.exact === true && near(t1.estimate, 0.115) && t1.ciLow > 0 && t1.ciHigh > 0
      && t1.pValue > 0 && t1.pValue <= 0.25 && JSON.stringify(t1) === JSON.stringify(t2)
      && one.available === false && one.reason === 'insufficient-pairs'
      && nanFn.available === false && nanFn.reason === 'non-finite-statistic'
      && noFn.available === false && noFn.reason === 'invalid-diff-fn'
      && big.available === true && big.exact === false && big.total === 100 && big.n === 13;
    if (!ok) throw new Error(JSON.stringify({ t1, one, nanFn, noFn, big }));
    check('pairedStatisticTest：自定义 diffFn 配对统计均差 0.115、bootstrap CI 全正、精确符号翻转 p≤0.25、同种子确定；单配对/NaN 统计量/非法 diffFn 不可用；n=13 走确定性 Monte Carlo', true);
  } catch (err) {
    check('pairedStatisticTest', false, String(err.message || err));
  }

  // 6) pairSubjectsByKey
  try {
    const A = [{ subject: 'A', x: 1 }, { subject: 'B', x: 2 }, { subject: 'C', x: 3 }, { subject: 'A', x: 9 }, null, {}];
    const B = [{ subject: 'B', x: 5 }, { subject: 'A', x: 4 }, { subject: 'D', x: 6 }];
    const p = pairSubjectsByKey(A, B, 'subject');
    const pk = pairSubjectsByKey([{ id: 'x', v: 1 }, { id: 'y', v: 2 }], [{ id: 'y', v: 3 }], 'id');
    const em = pairSubjectsByKey([], []);
    const ok = p.matched === 2 && p.baselineCount === 3 && p.candidateCount === 3
      && JSON.stringify(p.onlyBaseline) === '["C"]' && JSON.stringify(p.onlyCandidate) === '["D"]'
      && JSON.stringify(p.duplicates.baseline) === '["A"]' && p.duplicates.candidate.length === 0
      && p.pairs.length === 2 && p.pairs[0].subject === 'A' && p.pairs[0].a.x === 1 && p.pairs[0].b.x === 4
      && p.pairs[1].subject === 'B' && p.pairs[1].a.x === 2 && p.pairs[1].b.x === 5
      && pk.matched === 1 && pk.pairs[0].subject === 'y' && pk.onlyBaseline[0] === 'x'
      && em.matched === 0 && em.pairs.length === 0 && em.onlyBaseline.length === 0 && em.onlyCandidate.length === 0;
    if (!ok) throw new Error(JSON.stringify({ p, pk, em }));
    check('pairSubjectsByKey：按 subject 求交集（matched=2，onlyBaseline=[C]/onlyCandidate=[D]）、重复键保留首条并记录、空行过滤、自定义键 id、空输入安全', true);
  } catch (err) {
    check('pairSubjectsByKey', false, String(err.message || err));
  }

  // 7) comparePairedMetrics 纯函数
  try {
    const pairOf = (scoreDiff, farDiff) => ({
      a: { score: 0.5, far: 1.0 },
      b: { score: 0.5 + scoreDiff, far: 1.0 + farDiff },
    });
    const improvedPairs = POS_DIFFS.map((d) => ({ subject: 'S' + POS_DIFFS.indexOf(d), ...pairOf(d, -d) }));
    const defs = [
      { key: 'score', label: 'score', higherIsBetter: true },
      { key: 'far', label: 'FAR', higherIsBetter: false },
    ];
    const imp = comparePairedMetrics(improvedPairs, defs, { bootstrap: 200, seed: 42, alpha: 0.05 });
    const regPairs = POS_DIFFS.map((d) => ({ subject: 'R' + POS_DIFFS.indexOf(d), ...pairOf(d, 0) }));
    const reg = comparePairedMetrics(regPairs, defs, { bootstrap: 200, seed: 42, alpha: 0.05 });
    const few = comparePairedMetrics([0, 1].map((i) => ({ subject: 'F' + i, ...pairOf([0.5, 0.6][i], -[0.5, 0.6][i]) })), defs, { bootstrap: 100, seed: 1 });
    const md = comparePairedMetrics(improvedPairs, [{ key: 'score', higherIsBetter: true }], { bootstrap: 100, seed: 1, minDelta: 0.5 });
    const flat = comparePairedMetrics(POS_DIFFS.map((_, i) => ({ subject: 'Z' + i, ...pairOf(0, 0) })), defs, { bootstrap: 100, seed: 1 });
    const nonFin = comparePairedMetrics(POS_DIFFS.map((_, i) => ({ subject: 'N' + i, a: { v: 1 }, b: { v: i === 0 ? NaN : 2 } })), [{ key: 'v', higherIsBetter: true }], { bootstrap: 100, seed: 1 });
    const singleBad = comparePairedMetrics([0, 1, 2].map((i) => ({ subject: 'Q' + i, a: { v: 1 }, b: { v: i === 0 ? 2 : NaN } })), [{ key: 'v', higherIsBetter: true }], { bootstrap: 100, seed: 1 });
    const pooledPairs = POS_DIFFS.map((d, i) => ({ subject: 'P' + i, a: { hits: 1, total: 2 }, b: { hits: 2, total: 2 } }));
    const pooled = comparePairedMetrics(pooledPairs, [{
      key: 'pooledRate', higherIsBetter: true,
      diffFn: (rows) => rows.reduce((s, p) => s + p.b.hits / p.b.total - p.a.hits / p.a.total, 0) / rows.length,
      baselineFn: (rows) => rows.reduce((s, p) => s + p.a.hits / p.a.total, 0) / rows.length,
      candidateFn: (rows) => rows.reduce((s, p) => s + p.b.hits / p.b.total, 0) / rows.length,
      perSubjectFn: (rows) => rows.map((p) => ({ subject: p.subject, diff: p.b.hits / p.b.total - p.a.hits / p.a.total })),
    }], { bootstrap: 100, seed: 1 });
    const insufficient = comparePairedMetrics([improvedPairs[0]], defs, {});
    const mImp = imp.metrics || [];
    const ok = imp.available === true && imp.overall.verdict === 'improved'
      && mImp.length === 2 && mImp.every((m) => m.available && m.verdict === 'improved' && m.rejected === true && m.ciExcludesZero === true && m.exact === true)
      && near(mImp[0].delta, 0.115) && mImp[1].delta < 0 && mImp[0].perSubject.length === 8
      && imp.multipleComparison.methodKey === 'holm' && imp.multipleComparison.m === 2
      && near(imp.multipleComparison.adjusted[0], 2 * (2 / 256)) && imp.warnings.length === 0
      && reg.available === true && reg.metrics[0].verdict === 'improved' && reg.metrics[1].verdict === 'not-proven'
      && reg.overall.verdict === 'improved'
      && few.available === true && few.overall.verdict === 'not-proven' && few.warnings.some((w) => w.code === 'few-subjects') && few.metrics.every((m) => m.verdict === 'not-proven')
      && md.metrics[0].verdict === 'not-proven' && md.overall.verdict === 'not-proven'
      && flat.available === true && flat.overall.verdict === 'not-proven' && flat.metrics.every((m) => m.delta === 0 && m.pValue === 1 && m.ciLow === 0 && m.ciHigh === 0)
      && nonFin.available === true && nonFin.metrics[0].skippedNonFinite === 1 && nonFin.metrics[0].n === 7
      && singleBad.available === true && singleBad.metrics[0].available === false && singleBad.metrics[0].reason === 'insufficient-pairs' && singleBad.overall.verdict === 'not-proven'
      && pooled.available === true && pooled.metrics[0].baselineEstimate === 0.5 && pooled.metrics[0].candidateEstimate === 1 && pooled.metrics[0].verdict === 'improved'
      && Array.isArray(pooled.metrics[0].perSubject) && pooled.metrics[0].perSubject.length === 8
      && insufficient.available === false && insufficient.reason === 'insufficient-pairs' && insufficient.metrics.length === 0;
    if (!ok) throw new Error(JSON.stringify({ imp, reg, few, md, flat, nonFin, singleBad, pooled, insufficient }));
    check('comparePairedMetrics：8 配对双指标同时改善（CI 全偏、精确 p=2/256、Holm 校正、overall improved）；混合指标方向正确；2 配对小样本警告且 not-proven；minDelta 抑制判定；零差异全 p=1；非有限值跳过；池化自定义 diffFn/估计/逐受试者；配对<2 不可用', true);
  } catch (err) {
    check('comparePairedMetrics', false, String(err.message || err));
  }

  // ---- CLI 夹具 ----
  const FROZEN = {
    schema: 'microx-dataset-split', version: 1, part: 'test', verified: true, manifest: 'split-manifest.json',
    manifestSha256: 'a'.repeat(64), originalDatasetSha256: 'b'.repeat(64), splitSha256: 'c'.repeat(64),
    seed: 42, subjects: 8,
  };
  const subjBase = (s) => ({ subject: s, frames: 300, labels: 3, durationSec: 60, TP: 1, FP: 1, FN: 1, precision: 0.5, recall: 0.5, f1: 0.5, falseAlarmsPerMinute: 1, avgLatencyMs: 100, latencyP50Ms: 90, latencyP95Ms: 150, meanAbsBoundaryStartMs: 60, perAU: {} });
  const subjCand = (s) => ({ subject: s, frames: 300, labels: 3, durationSec: 60, TP: 2, FP: 0, FN: 0, precision: 1, recall: 1, f1: 1, falseAlarmsPerMinute: 0, avgLatencyMs: 80, latencyP50Ms: 70, latencyP95Ms: 120, meanAbsBoundaryStartMs: 40, perAU: {} });
  const names8 = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'];
  const baseSubjReport = { generatedAt: '2026-12-24T00:00:00.000Z', appVersion: '1.0.0', datasets: ['ds-test.json'], frozenSplit: FROZEN, subjectCount: 8, micro: { TP: 8, FP: 8, FN: 8, f1: 0.5 }, macro: { f1: 0.5 }, subjects: names8.map(subjBase), note: 'synthetic' };
  const candSubjReport = { generatedAt: '2026-12-24T00:10:00.000Z', appVersion: '1.0.0', datasets: ['ds-test.json'], frozenSplit: FROZEN, subjectCount: 8, micro: { TP: 16, FP: 0, FN: 0, f1: 1 }, macro: { f1: 1 }, subjects: names8.map(subjCand), note: 'synthetic' };
  const baseFile = writeJson('subject-base.json', baseSubjReport);
  const candFile = writeJson('subject-cand.json', candSubjReport);

  // 8) CLI subject_eval 改善夹具：契约、统计值、指纹、--out、确定性、stderr
  try {
    const outFile = path.join(tmp, 'ab-out.json');
    const r = run([baseFile, candFile, '--bootstrap', '200', '--seed', '7', '--out', outFile]);
    const d = r.status === 0 ? JSON.parse(r.stdout) : null;
    const outD = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : null;
    const m = d ? Object.fromEntries(d.metrics.map((x) => [x.key, x])) : {};
    const r2 = run([baseFile, candFile, '--bootstrap', '200', '--seed', '7']);
    const d2 = r2.status === 0 ? JSON.parse(r2.stdout) : null;
    const strip = (o) => { if (!o) return null; const c = { ...o }; delete c.generatedAt; return JSON.stringify(c); };
    const ok = r.status === 0 && d && outD && strip(d) === strip(outD) && strip(d) === strip(d2)
      && d.schema === 'microx-ab-comparison' && d.version === 1 && d.tool === 'scripts/compare_runs.mjs' && d.kind === 'subject-eval' && d.appVersion === '1.0.0'
      && d.frozen.verified === true && d.frozen.bothPresent === true && d.frozen.part === 'test' && d.frozen.mismatches.length === 0
      && d.fingerprints.baseline.sha256 === sha256(baseFile) && d.fingerprints.candidate.sha256 === sha256(candFile)
      && d.fingerprints.baseline.dataSha256 === 'b'.repeat(64) && d.fingerprints.baseline.frozenSplit.splitSha256 === 'c'.repeat(64)
      && d.pair.matched === 8 && d.pair.onlyBaseline.length === 0 && d.pair.onlyCandidate.length === 0
      && d.config.bootstrap === 200 && d.config.permutations === 2000 && d.config.seed === 7 && d.config.alpha === 0.05 && d.config.adjust === 'holm' && d.config.ciPercent === 95
      && Object.keys(m).join(',') === 'microF1,macroF1,falseAlarmsPerMinute'
      && m.microF1.available && m.microF1.delta === 0.5 && m.microF1.ciLow === 0.5 && m.microF1.ciHigh === 0.5 && m.microF1.rejected === true && m.microF1.verdict === 'improved' && m.microF1.exact === true && m.microF1.pValue === 0.007813
      && m.microF1.baselineEstimate === 0.5 && m.microF1.candidateEstimate === 1 && m.microF1.higherIsBetter === true
      && near(m.microF1.pAdjusted, 0.023438, 1e-5)
      && m.macroF1.available && m.macroF1.delta === 0.5 && m.macroF1.verdict === 'improved' && m.macroF1.perSubject.length === 8
      && m.falseAlarmsPerMinute.available && m.falseAlarmsPerMinute.higherIsBetter === false && m.falseAlarmsPerMinute.delta === -1 && m.falseAlarmsPerMinute.ciHigh === -1 && m.falseAlarmsPerMinute.verdict === 'improved'
      && d.overall.verdict === 'improved' && d.overall.improved.length === 3 && d.overall.regressed.length === 0 && d.overall.notProven.length === 0
      && d.multipleComparison.methodKey === 'holm' && d.multipleComparison.m === 3 && d.multipleComparison.rejected.every(Boolean)
      && d.subjects.length === 8 && d.subjects[0].subject === 'S1' && d.subjects[0].diff.f1 === 0.5 && d.subjects[0].diff.falseAlarmsPerMinute === -1
      && d.subjects[0].baseline.TP === 1 && d.subjects[0].candidate.TP === 2
      && d.gate.mode === 'none' && d.gate.passed === true && d.warnings.length === 0 && /不证明真实准确率/.test(d.caveat) && /不代表真实泛化/.test(d.caveat)
      && /overall=improved/.test(r.stderr) && /配对 8 名受试者/.test(r.stderr) && /冻结=已校验\(test\)/.test(r.stderr) && /仅探索性/.test(r.stderr);
    if (!ok) throw new Error(JSON.stringify({ status: r.status, stderr: r.stderr.slice(-300), overall: d?.overall, m, frozen: d?.frozen, gate: d?.gate, warnings: d?.warnings }));
    check('CLI subject_eval 改善夹具：schema/kind/fingerprints（sha256 与冻结原数据 sha256）/冻结 test 已校验/配对 8；microF1 Δ=+0.5 CI[0.5,0.5] 精确 p=0.007813 pAdj=0.023438→improved，macroF1 +0.5、FAR −1（越低越好）均 improved，overall improved；逐受试者差值；--out 与 stdout 一致；同种子结果一致；stderr 摘要', true);
  } catch (err) {
    check('CLI subject_eval 改善夹具', false, String(err.message || err));
  }

  // 9) CLI 选项：--adjust bh、--min-delta、门禁退出码（improved / no-regression / not-proven）
  try {
    const rBh = run([baseFile, candFile, '--bootstrap', '100', '--seed', '3', '--adjust', 'bh']);
    const dBh = rBh.status === 0 ? JSON.parse(rBh.stdout) : null;
    const mBh = dBh ? Object.fromEntries(dBh.metrics.map((m) => [m.key, m])) : {};
    const rMd = run([baseFile, candFile, '--bootstrap', '100', '--seed', '3', '--min-delta', '2']);
    const dMd = rMd.status === 0 ? JSON.parse(rMd.stdout) : null;
    const rGateImpOk = run([baseFile, candFile, '--bootstrap', '100', '--seed', '3', '--gate', 'improved']);
    const dGateImpOk = rGateImpOk.status === 0 ? JSON.parse(rGateImpOk.stdout) : null;
    const rGateRegFail = run([candFile, baseFile, '--bootstrap', '100', '--seed', '3', '--gate', 'no-regression']);
    const dGateRegFail = rGateRegFail.status === 1 ? JSON.parse(rGateRegFail.stdout) : null;
    const rGateRegImproveFail = run([candFile, baseFile, '--bootstrap', '100', '--seed', '3', '--gate', 'improved']);
    const rGateImpNoProveFail = run([baseFile, baseFile, '--bootstrap', '100', '--seed', '3', '--gate', 'improved']);
    const dNoDiff = rGateImpNoProveFail.status === 1 ? JSON.parse(rGateImpNoProveFail.stdout) : null;
    const ok = rBh.status === 0 && dBh && dBh.multipleComparison.methodKey === 'bh' && near(mBh.microF1.pAdjusted, mBh.microF1.pValue, 1e-6) && dBh.overall.verdict === 'improved'
      && rMd.status === 0 && dMd && dMd.overall.verdict === 'not-proven' && dMd.metrics.every((m) => m.verdict === 'not-proven' && m.rejected === true)
      && rGateImpOk.status === 0 && dGateImpOk.gate.mode === 'improved' && dGateImpOk.gate.passed === true && /gate\(improved\)=PASS/.test(rGateImpOk.stderr)
      && rGateRegFail.status === 1 && dGateRegFail && dGateRegFail.overall.verdict === 'regressed' && dGateRegFail.overall.regressed.length === 3 && dGateRegFail.gate.mode === 'no-regression' && dGateRegFail.gate.passed === false && /gate\(no-regression\)=FAIL/.test(rGateRegFail.stderr)
      && rGateRegImproveFail.status === 1
      && rGateImpNoProveFail.status === 1 && dNoDiff && dNoDiff.overall.verdict === 'not-proven' && dNoDiff.gate.passed === false
      && dNoDiff.metrics.every((m) => m.delta === 0 && m.ciLow === 0 && m.ciHigh === 0 && m.pValue === 1 && m.verdict === 'not-proven')
      && /gate\(improved\)=FAIL/.test(rGateImpNoProveFail.stderr);
    if (!ok) throw new Error(JSON.stringify({ bh: [rBh.status, dBh?.multipleComparison, mBh.microF1], md: [rMd.status, dMd?.overall, dMd?.metrics?.map((m) => m.verdict)], gate: [rGateImpOk.status, rGateRegFail.status, rGateRegImproveFail.status, rGateImpNoProveFail.status, dGateRegFail?.overall, dNoDiff?.overall] }));
    check('CLI 选项：--adjust bh（pAdj=p）；--min-delta 2 使全部 not-proven；--gate improved 改善 PASS（0）/退化 FAIL（1）/无差异 not-proven FAIL（1）；--gate no-regression 退化 overall=regressed 3 指标 FAIL（1）；无差异报告 Δ=0/[0,0]/p=1', true);
  } catch (err) {
    check('CLI 选项（bh/min-delta/gate/无差异）', false, String(err.message || err));
  }

  // 10) CLI loso_eval 夹具 + 缺失指标跳过 + dataset.frozenSplit 指纹
  try {
    const foldBase = (s, ba) => ({ heldOutSubject: s, accuracy: 0.5, balancedAccuracy: 0.5 + ba, ece: 0.2, brier: 0.25, nll: 1.0 });
    const foldCand = (s, ba, eceDrop) => ({ heldOutSubject: s, accuracy: 0.5, balancedAccuracy: 0.5 + ba + 0.1, ece: 0.2 - eceDrop, brier: 0.25, nll: 1.0 });
    const losoFrozen = { ...FROZEN, subjects: 8 };
    const baseLoso = {
      generatedAt: '2026-12-24T01:00:00.000Z', appVersion: '1.0.0', tool: 'scripts/loso_eval.mjs',
      dataset: { name: 'emo-test', version: 'v1', file: 'emo-test.json', syntheticOnly: false, subjects: 8, frozenSplit: losoFrozen },
      config: { modelType: 'mlp', epochs: 120, hidden: 12, lr: 0.02, l2: 0.001, seed: 7 },
      folds: names8.map((s) => foldBase(s, 0)), aggregate: { folds: 8 }, warnings: [],
    };
    const candLoso = { ...baseLoso, generatedAt: '2026-12-24T01:05:00.000Z', folds: names8.map((s, i) => foldCand(s, 0, POS_DIFFS[i])) };
    const fBase = writeJson('loso-base.json', baseLoso);
    const fCand = writeJson('loso-cand.json', candLoso);
    const r = run([fBase, fCand, '--bootstrap', '100', '--seed', '5']);
    const d = r.status === 0 ? JSON.parse(r.stdout) : null;
    const m = d ? Object.fromEntries(d.metrics.map((x) => [x.key, x])) : {};
    // 注意 folds 的 accuracy/brier/nll 两侧相同 → Δ=0；balancedAccuracy 全正 +0.1；ece 全负 [-0.08..-0.15]
    const ok = r.status === 0 && d && d.kind === 'loso'
      && d.frozen.verified === true && d.frozen.part === 'test'
      && d.fingerprints.baseline.datasetName === 'emo-test' && d.fingerprints.baseline.datasetVersion === 'v1'
      && d.fingerprints.baseline.dataSha256 === 'b'.repeat(64) && d.fingerprints.baseline.config && /^[0-9a-f]{64}$/.test(d.fingerprints.baseline.config.sha256)
      && d.fingerprints.candidate.config.sha256 === d.fingerprints.baseline.config.sha256
      && Object.keys(m).join(',') === 'balancedAccuracy,accuracy,ece,brier,nll'
      && m.balancedAccuracy.available && near(m.balancedAccuracy.delta, 0.1) && m.balancedAccuracy.verdict === 'improved' && m.balancedAccuracy.exact === true
      && near(m.balancedAccuracy.pValue, 2 / 256, 1e-6) && near(m.balancedAccuracy.pAdjusted, 10 / 256, 1e-5)
      && m.brier.delta === 0 && m.nll.delta === 0 && m.brier.verdict === 'not-proven' && m.nll.verdict === 'not-proven'
      && m.accuracy.delta === 0 && m.accuracy.pValue === 1 && m.accuracy.verdict === 'not-proven'
      && m.ece.available && m.ece.higherIsBetter === false && m.ece.delta < 0 && m.ece.verdict === 'improved'
      && d.overall.verdict === 'improved' && d.overall.improved.includes('balancedAccuracy') && d.overall.improved.includes('ece')
      && d.subjects.length === 8 && near(d.subjects[0].diff.balancedAccuracy, 0.1) && d.subjects[0].diff.ece < 0
      && m.balancedAccuracy.perSubject.length === 8 && d.multipleComparison.m === 5
      && /A\/B 配对比较（loso/.test(r.stderr);
    if (!ok) throw new Error(JSON.stringify({ status: r.status, stderr: r.stderr.slice(-250), kind: d?.kind, frozen: d?.frozen, metrics: m, overall: d?.overall, fp: d?.fingerprints?.baseline }));
    check('CLI loso_eval 夹具：dataset.frozenSplit 强制一致、config sha256 指纹、指标 balancedAccuracy/accuracy/ece/brier/nll（Δ=0 判 not-proven），balancedAccuracy +0.1 与 ece 下降精确 p=2/256、Holm m=5 pAdj≈10/256→improved，overall improved，逐受试者差值', true);
  } catch (err) {
    check('CLI loso_eval 夹具', false, String(err.message || err));
  }

  // 11) 冻结/未冻结/require-frozen/数据集名/单侧受试者/重复/匹配不足/不支持类型
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 180) });
    };
    const candPartVal = writeJson('cand-part-val.json', { ...candSubjReport, frozenSplit: { ...FROZEN, part: 'val' } });
    expect2('冻结 part 不一致', [baseFile, candPartVal], /冻结划分溯源不一致（part）/);
    const candManifest = writeJson('cand-manifest.json', { ...candSubjReport, frozenSplit: { ...FROZEN, manifestSha256: 'd'.repeat(64) } });
    expect2('冻结 manifest 不一致', [baseFile, candManifest], /manifestSha256/);
    const candData = writeJson('cand-data.json', { ...candSubjReport, frozenSplit: { ...FROZEN, originalDatasetSha256: 'e'.repeat(64) } });
    expect2('冻结原始数据不一致', [baseFile, candData], /originalDatasetSha256/);
    // 未冻结：默认警告 + 仍可比较；--require-frozen 退出 2
    const noFrozenBase = writeJson('nofrozen-base.json', { ...baseSubjReport, frozenSplit: undefined });
    const noFrozenCand = writeJson('nofrozen-cand.json', { ...candSubjReport, frozenSplit: undefined });
    const rNoFrozen = run([noFrozenBase, noFrozenCand, '--bootstrap', '100', '--seed', '3']);
    const dNoFrozen = rNoFrozen.status === 0 ? JSON.parse(rNoFrozen.stdout) : null;
    const okNoFrozen = rNoFrozen.status === 0 && dNoFrozen && dNoFrozen.frozen.verified === false && dNoFrozen.frozen.bothPresent === false
      && JSON.stringify(dNoFrozen.frozen.missing) === '["baseline","candidate"]'
      && dNoFrozen.warnings.some((w) => w.code === 'unfrozen-comparison')
      && dNoFrozen.overall.verdict === 'improved' && dNoFrozen.fingerprints.baseline.dataSha256 === null;
    expect2('--require-frozen 缺冻结', [noFrozenBase, noFrozenCand, '--require-frozen'], /--require-frozen/);
    expect2('--require-frozen 单侧缺冻结', [baseFile, noFrozenCand, '--require-frozen'], /candidate/);
    // 数据集名不一致警告
    const candDs = writeJson('cand-ds.json', { ...candSubjReport, datasets: ['other.json'] });
    const rDs = run([baseFile, candDs, '--bootstrap', '100', '--seed', '3']);
    const dDs = rDs.status === 0 ? JSON.parse(rDs.stdout) : null;
    const okDs = rDs.status === 0 && dDs.warnings.some((w) => w.code === 'dataset-names-differ');
    // 单侧受试者排除 + 警告
    const candExtra = writeJson('cand-extra.json', { ...candSubjReport, subjects: [...candSubjReport.subjects, subjCand('S9')] });
    const baseExtra = writeJson('base-extra.json', { ...baseSubjReport, subjects: [...baseSubjReport.subjects, subjBase('S0')] });
    const rExtra = run([baseExtra, candExtra, '--bootstrap', '100', '--seed', '3']);
    const dExtra = rExtra.status === 0 ? JSON.parse(rExtra.stdout) : null;
    const okExtra = rExtra.status === 0 && dExtra.pair.matched === 8
      && JSON.stringify(dExtra.pair.onlyBaseline) === '["S0"]' && JSON.stringify(dExtra.pair.onlyCandidate) === '["S9"]'
      && dExtra.warnings.some((w) => w.code === 'unmatched-subjects') && dExtra.subjects.length === 8;
    // 重复受试者拒绝
    const candDup = writeJson('cand-dup.json', { ...candSubjReport, subjects: [...candSubjReport.subjects, subjCand('S1')] });
    expect2('重复受试者', [baseFile, candDup], /重复受试者行/);
    // 匹配不足
    const baseOne = writeJson('base-one.json', { ...baseSubjReport, subjects: [subjBase('S1')] });
    const candOne = writeJson('cand-one.json', { ...candSubjReport, subjects: [subjCand('S2')] });
    expect2('匹配 <2', [baseOne, candOne], /可配对受试者不足 2/);
    // 不支持报告类型 / 类型不一致
    const emptyObj = writeJson('empty.json', {});
    expect2('不支持报告类型', [emptyObj, candFile], /不支持的报告类型/);
    const benchLike = writeJson('bench-like.json', { dataset: { name: 'x' }, metrics: { f1: 0.9 } });
    expect2('benchmark 聚合报告', [benchLike, candFile], /benchmark/);
    const candLosoFile = path.join(tmp, 'loso-cand.json');
    expect2('类型不一致', [baseFile, candLosoFile], /类型不一致/);
    // 非法 JSON / 不存在文件
    const badJson = path.join(tmp, 'bad.json'); fs.writeFileSync(badJson, '{ not json', 'utf8');
    expect2('非法 JSON 报告', [badJson, candFile], /不是有效 JSON/);
    expect2('不存在报告', [path.join(tmp, 'nope.json'), candFile], /无法读取报告/);
    const ok = okNoFrozen && okDs && okExtra && bad.length === 0;
    if (!ok) throw new Error(JSON.stringify({ bad, noFrozen: rNoFrozen.status, okDs, okExtra, noFrozenJson: dNoFrozen && { frozen: dNoFrozen.frozen, warnings: dNoFrozen.warnings.map((w) => w.code) } }));
    check('CLI 冻结与输入保护：冻结 part/manifestSha256/originalDatasetSha256 不一致退出 2；未冻结默认比较且 warning(unfrozen-comparison)/dataSha256=null，--require-frozen 单侧/双侧缺失退出 2；数据集名不一致警告；单侧受试者排除并警告（matched=8）；重复受试者/匹配<2/不支持报告（含 benchmark 提示）/类型不一致/非法 JSON/不存在文件均退出 2', true);
  } catch (err) {
    check('CLI 冻结与输入保护', false, String(err.message || err));
  }

  // 12) CLI 非法参数退出 2 与 --help
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || (re && !re.test(r.stderr || ''))) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 120) });
    };
    expect2('无参数', []);
    expect2('仅一个位置参数', [baseFile]);
    expect2('三个位置参数', [baseFile, candFile, baseFile]);
    expect2('未知参数', [baseFile, candFile, '--bogus'], /未知参数/);
    expect2('--out 缺值', [baseFile, candFile, '--out']);
    expect2('--bootstrap 缺值', [baseFile, candFile, '--bootstrap'], /--bootstrap 需要参数值/);
    expect2('--bootstrap 过小', [baseFile, candFile, '--bootstrap', '5'], /--bootstrap/);
    expect2('--bootstrap 过大', [baseFile, candFile, '--bootstrap', '99999'], /--bootstrap/);
    expect2('--bootstrap 非整数', [baseFile, candFile, '--bootstrap', '10.5'], /--bootstrap/);
    expect2('--permutations 过小', [baseFile, candFile, '--permutations', '10'], /--permutations/);
    expect2('--permutations 过大', [baseFile, candFile, '--permutations', '30000'], /--permutations/);
    expect2('--seed 负数', [baseFile, candFile, '--seed', '-1'], /--seed/);
    expect2('--seed 小数', [baseFile, candFile, '--seed', '1.5'], /--seed/);
    expect2('--seed 超上限', [baseFile, candFile, '--seed', '4294967296'], /--seed/);
    expect2('--alpha 0', [baseFile, candFile, '--alpha', '0'], /--alpha/);
    expect2('--alpha 1', [baseFile, candFile, '--alpha', '1'], /--alpha/);
    expect2('--alpha 非数字', [baseFile, candFile, '--alpha', 'abc'], /--alpha/);
    expect2('--adjust 非法', [baseFile, candFile, '--adjust', 'bonferroni'], /--adjust/);
    expect2('--min-delta 负', [baseFile, candFile, '--min-delta', '-0.1'], /--min-delta/);
    expect2('--min-delta 非数字', [baseFile, candFile, '--min-delta', 'abc'], /--min-delta/);
    expect2('--min-subjects 1', [baseFile, candFile, '--min-subjects', '1'], /--min-subjects/);
    expect2('--min-subjects 小数', [baseFile, candFile, '--min-subjects', '2.5'], /--min-subjects/);
    expect2('--gate 非法', [baseFile, candFile, '--gate', 'always'], /--gate/);
    const rHelp = run(['--help']);
    const okHelp = rHelp.status === 0 && ['--out', '--bootstrap', '--permutations', '--seed', '--alpha', '--adjust', '--min-delta', '--min-subjects', '--gate', '--require-frozen', '退出码'].every((k) => rHelp.stdout.includes(k));
    const ok = bad.length === 0 && okHelp;
    if (!ok) throw new Error(JSON.stringify({ bad: bad.slice(0, 6), badCount: bad.length, okHelp }));
    check('CLI 参数 fail-closed：无参数/位置参数数量错误/未知参数/缺值/--bootstrap 5·99999·10.5/--permutations 10·30000/--seed -1·1.5·超限/--alpha 0·1·非数字/--adjust 非法/--min-delta 负·非数字/--min-subjects 1·2.5/--gate 非法 共 23 类退出 2；--help 退出 0 且列出全部选项与退出码', true);
  } catch (err) {
    check('CLI 参数 fail-closed 与 --help', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== A/B 配对统计门禁回归（路线图批次 83） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
