/**
 * tests/benchmark_tools.mjs — EXT-B-02：基准框架 spotting 指标（UF1/UAR）与版本元数据回归（纯 Node）
 *
 * 覆盖：
 *  - assets/js/spotting.js 纯函数：区间端点/缺失 tEnd/空输入边界与 UF1/UAR 公式；
 *  - tests/benchmark.mjs 内置合成集：回归门槛（F1/FP/UF1/UAR）、spotting 计数一致性、
 *    模型清单版本/sha256 与数据版本写入报告；
 *  - 外部数据集：dataset.sha256、dataset.version、model 元数据、predictions 带 tEnd，
 *    且报告 UF1/UAR/spotting 与纯函数重算一致。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spottingMetrics } from '../assets/js/spotting.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = path.join(ROOT, 'tests', 'benchmark.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [BENCH, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const round = (v, n = 3) => Number(v.toFixed(n));
const near = (a, b, eps = 0.0011) => Math.abs(a - b) <= eps;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-bench-'));
try {
  // 1) 纯函数公式与边界
  try {
    const r = spottingMetrics([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [{ tStart: 2, tEnd: 4 }], [{ tStart: 3, tEnd: 5 }]);
    const single = spottingMetrics([0, 1, 2, 3, 4], [{ tStart: 2 }], [{ tStart: 2 }]);
    const empty = spottingMetrics([], [{ tStart: 1, tEnd: 2 }], [{ tStart: 1.5, tEnd: 2 }]);
    const noLabels = spottingMetrics([0, 1, 2], [], [{ tStart: 1, tEnd: 1 }]);
    const ok = r.total === 10 && r.positives === 3 && r.negatives === 7 && r.predicted === 3
      && r.TP === 2 && r.FN === 1 && r.FP === 1 && r.TN === 6
      && near(r.precision, 2 / 3) && near(r.recall, 2 / 3) && near(r.specificity, 6 / 7)
      && near(r.uf1, 4 / 6) && near(r.uar, (2 / 3 + 6 / 7) / 2)
      && single.total === 5 && single.positives === 1 && single.TP === 1 && single.uf1 === 1 && single.uar === 1
      && empty.total === 0 && empty.TP === 0 && empty.uf1 === 0 && empty.uar === 0
      && noLabels.positives === 0 && noLabels.recall === 0 && noLabels.FP === 1 && noLabels.TN === 2;
    check('spottingMetrics 纯函数：帧级 TP/FP/FN/TN、UF1=2TP/(2TP+FP+FN)、UAR=(Recall+Specificity)/2 与空输入/缺 tEnd 边界', ok, JSON.stringify({ r, single, empty, noLabels }));
  } catch (err) {
    check('spottingMetrics 纯函数：帧级 TP/FP/FN/TN、UF1=2TP/(2TP+FP+FN)、UAR=(Recall+Specificity)/2 与空输入/缺 tEnd 边界', false, String(err.message || err));
  }

  // 2) 内置合成集回归
  try {
    const r = run([]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const m = d.metrics || {};
    const sp = m.spotting || {};
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'model-manifest.json'), 'utf8'));
    const recalcUf1 = 2 * sp.TP / (2 * sp.TP + sp.FP + sp.FN);
    const recalcUar = ((sp.TP / (sp.TP + sp.FN)) + (sp.TN / (sp.TN + sp.FP))) / 2;
    const ok = r.status === 0 && m.f1 >= 0.8 && m.FP <= 2
      && Number.isFinite(m.uf1) && Number.isFinite(m.uar) && m.uf1 >= 0.5 && m.uar >= 0.7
      && sp.total === d.dataset.frames && sp.positives + sp.negatives === sp.total && sp.predicted === sp.TP + sp.FP
      && sp.TP + sp.FN === sp.positives && sp.TN + sp.FP === sp.negatives
      && near(m.uf1, recalcUf1) && near(m.uar, recalcUar)
      && d.dataset.syntheticOnly === true && d.dataset.version === '1' && d.dataset.sha256 === null
      && d.model && d.model.version === manifest.version && d.model.sha256 === manifest.sha256 && d.model.file === manifest.file
      && d.evaluation.metricDefinitions && ['uf1', 'uar', 'spottingSamples', 'detectionRate', 'falseAlarmRate'].every((k) => typeof d.evaluation.metricDefinitions[k] === 'string')
      && Array.isArray(d.predictions) && d.predictions.length > 0 && d.predictions.every((p) => Number.isFinite(p.tStart) && Number.isFinite(p.tEnd));
    check('内置合成集：F1/FP/UF1/UAR 回归门槛、spotting 帧计数与公式一致、model 版本+sha256 与 dataset.version 写入报告', ok,
      JSON.stringify({ metrics: { f1: m.f1, fp: m.FP, uf1: m.uf1, uar: m.uar, spotting: sp }, model: d.model && { version: d.model.version, sha256: d.model.sha256 }, dataset: d.dataset }));
  } catch (err) {
    check('内置合成集：F1/FP/UF1/UAR 回归门槛、spotting 帧计数与公式一致、model 版本+sha256 与 dataset.version 写入报告', false, String(err.message || err));
  }

  // 3) 外部数据集：sha256、版本、预测 tEnd 与报告指标可由纯函数重算
  try {
    const frames = [];
    const labels = [];
    for (let i = 0; i < 300; i++) {
      const t = i / 30;
      const g1 = Math.exp(-((t - 2.0) ** 2) / (2 * 0.07 * 0.07));
      const g2 = Math.exp(-((t - 5.0) ** 2) / (2 * 0.07 * 0.07));
      frames.push({ t, au: { AU4: 0.62 * g1, AU12: 0.62 * g2 }, eyesClosed: 0, stability: 1, quality: 0.95 });
    }
    labels.push({ au: 'AU4', tStart: 2.0, tEnd: 2.3, subject: 'S01' });
    labels.push({ au: 'AU12', tStart: 5.0, tEnd: 5.3, subject: 'S01' });
    const ds = { name: 'bench-probe-external', version: 'v2.3', frames, labels };
    const dsFile = path.join(tmp, 'dataset.json');
    const bytes = Buffer.from(JSON.stringify(ds), 'utf8');
    fs.writeFileSync(dsFile, bytes);
    const expectedSha = createHash('sha256').update(bytes).digest('hex');
    const r = run([dsFile]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const expect = spottingMetrics(frames.map((f) => f.t), labels, d.predictions);
    const m = d.metrics || {};
    const sp = m.spotting || {};
    const ok = d.dataset.name === 'bench-probe-external' && d.dataset.version === 'v2.3'
      && d.dataset.syntheticOnly === false && d.dataset.sha256 === expectedSha && d.dataset.subjectAware === true
      && d.model && d.model.version && d.model.sha256
      && d.evaluation.metricDefinitions.uf1 && d.evaluation.metricDefinitions.uar
      && JSON.stringify(d.predictions.every((p) => Number.isFinite(p.tEnd))) === 'true'
      && near(m.uf1, round(expect.uf1)) && near(m.uar, round(expect.uar))
      && sp.total === expect.total && sp.positives === expect.positives && sp.predicted === expect.predicted
      && sp.TP === expect.TP && sp.FP === expect.FP && sp.FN === expect.FN && sp.TN === expect.TN
      && near(sp.precision, round(expect.precision)) && near(sp.recall, round(expect.recall)) && near(sp.specificity, round(expect.specificity))
      && d.predictions.length >= 2;
    check('外部数据集：dataset.sha256/version/subjectAware 与 model 元数据写入，predictions 含 tEnd，UF1/UAR/spotting 与纯函数重算一致', ok,
      JSON.stringify({ dataset: d.dataset, model: d.model && { version: d.model.version }, uf1: m.uf1, uar: m.uar, spotting: sp, expect }));
  } catch (err) {
    check('外部数据集：dataset.sha256/version/subjectAware 与 model 元数据写入，predictions 含 tEnd，UF1/UAR/spotting 与纯函数重算一致', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 基准框架 spotting 指标与版本元数据回归（EXT-B-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
