/**
 * tests/tune_tools.mjs — ACC-10：参数调优/消融脚本与检测器特征开关纯 Node 回归
 *
 * 覆盖：
 *  - scripts/tune_params.mjs 默认合成集冒烟：灵敏度网格、排序、perAU 指标、recommendedConfig；
 *  - --ablate 全套 5 个消融变体：只关闭单一开关、delta 与基线一致、联动精修特征开关；
 *  - --ablate-features 子集/别名与 --sens 组合；
 *  - 外部弱单 AU 脉冲数据集：基线按单 AU 弱证据拒绝，关闭 singleWeakReject 后检出（F1 0.667→1）；
 *  - MicroDetector / refineSession 的 features 默认全开、单独关闭与实例隔离；
 *  - 缺参/未知消融项退出码 2、--help 退出 0。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MicroDetector } from '../assets/js/detector.js';
import { refineSession } from '../assets/js/refine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'tune_params.mjs');
const FEATURES = ['cusum', 'multiscale', 'jointEvidence', 'singleWeakReject', 'rollingNoise'];
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const allTrue = (obj) => FEATURES.every((k) => obj && obj[k] === true);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const sumPerAU = (perAU, key) => Object.values(perAU || {}).reduce((s, v) => s + (Number(v[key]) || 0), 0);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-tune-'));
try {
  let baseReport = null;

  // 1) 默认合成集冒烟 + perAU + recommendedConfig
  try {
    const r = run([]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    baseReport = d;
    const perAuOk = d.results.every((res) => {
      const au = res.perAU || {};
      const keys = Object.keys(au);
      return keys.length > 0
        && sumPerAU(au, 'labels') === d.dataset.labels
        && sumPerAU(au, 'TP') === res.TP
        && sumPerAU(au, 'FP') === res.FP
        && sumPerAU(au, 'FN') === res.FN
        && keys.every((k) => au[k].precision >= 0 && au[k].precision <= 1 && au[k].recall >= 0 && au[k].recall <= 1 && au[k].f1 >= 0 && au[k].f1 <= 1)
        && au.AU12 && au.AU12.labels === 2;
    });
    const rc = d.recommendedConfig || {};
    const ok = r.status === 0
      && d.dataset && d.dataset.syntheticOnly === true && Array.isArray(d.dataset.warnings) && d.dataset.warnings.length > 0
      && d.results.length === 5 && JSON.stringify(d.search.sensitivity) === JSON.stringify([0.75, 1, 1.25, 1.5, 2])
      && allTrue(d.search.features)
      && d.best && d.best.f1 >= 0.8 && d.results.some((x) => x.sensitivity === d.best.sensitivity)
      && d.ranked.length === 5 && d.ranked[0] === d.best.sensitivity
      && perAuOk
      && rc.schema === 'microx-tune-config' && rc.version === 1 && rc.sensitivity === d.best.sensitivity
      && allTrue(rc.features) && rc.thresholds && typeof rc.thresholds.start === 'number'
      && rc.detectorConfig && rc.metrics && near(rc.metrics.f1, d.best.f1)
      && rc.applyMode === 'manual-review-only' && rc.dataset && rc.dataset.syntheticOnly === true;
    check('默认合成集：5 档灵敏度 + perAU 汇总一致 + recommendedConfig 完整（仅冒烟）', ok,
      JSON.stringify({ best: d.best, perAuOk, rcSchema: rc.schema, warnings: d.dataset?.warnings?.length }));
  } catch (err) {
    check('默认合成集：5 档灵敏度 + perAU 汇总一致 + recommendedConfig 完整（仅冒烟）', false, String(err.message || err));
  }

  // 2) --ablate 全套
  try {
    const r = run(['--ablate']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const ab = d.ablation || {};
    const variants = ab.variants || [];
    const bestBase = d.results.find((x) => x.sensitivity === d.best.sensitivity);
    const baseline = ab.baseline || {};
    const eachSingleOff = variants.length === 5 && FEATURES.every((f) => {
      const v = variants.find((x) => x.feature === f);
      return v && v.features[f] === false && FEATURES.filter((k) => k !== f).every((k) => v.features[k] === true);
    });
    const deltaOk = variants.every((v) => v.delta && ['TP', 'FP', 'FN', 'f1', 'falseAlarmsPerMinute', 'avgLatencyMs', 'refinedF1', 'rejectedSingleWeak'].every((k) => Number.isFinite(v.delta[k]))
      && near(v.delta.TP, v.TP - baseline.TP) && near(v.delta.FP, v.FP - baseline.FP) && near(v.delta.FN, v.FN - baseline.FN)
      && near(v.delta.f1, v.f1 - baseline.f1, 1e-6)
      && v.changed === Object.values(v.delta).some((x) => x !== 0)
      && v.perAU && sumPerAU(v.perAU, 'TP') === v.TP);
    const baseOk = baseline.sensitivity === d.best.sensitivity && allTrue(baseline.features)
      && baseline.TP === bestBase.TP && baseline.FP === bestBase.FP && baseline.FN === bestBase.FN && baseline.f1 === bestBase.f1
      && JSON.stringify(ab.requested) === JSON.stringify(FEATURES);
    const joint = variants.find((v) => v.feature === 'jointEvidence');
    const jointChanged = joint && joint.changed === true && joint.TP < baseline.TP && joint.refined.f1 < baseline.refined.f1;
    const ok = eachSingleOff && deltaOk && baseOk && jointChanged;
    check('--ablate：5 个变体各关闭单一开关、delta 对齐基线、jointEvidence 关闭使事件/精修指标下降', ok,
      JSON.stringify({ variants: variants.map((v) => [v.feature, v.changed, v.delta?.f1]), jointChanged, baseline: { TP: baseline.TP, f1: baseline.f1 } }));
  } catch (err) {
    check('--ablate：5 个变体各关闭单一开关、delta 对齐基线、jointEvidence 关闭使事件/精修指标下降', false, String(err.message || err));
  }

  // 3) --ablate-features 子集/别名 + --sens 组合
  try {
    const r = run(['--ablate-features', 'cusum,without-rolling-noise', '--sens', '0.75,1.5']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const ab = d.ablation || {};
    const bestBase = d.results.find((x) => x.sensitivity === d.best.sensitivity);
    const ok = d.results.length === 2 && d.search.sensitivity.join(',') === '0.75,1.5'
      && JSON.stringify(ab.requested) === JSON.stringify(['cusum', 'rollingNoise'])
      && ab.variants.length === 2
      && ab.variants.every((v) => v.sensitivity === d.best.sensitivity && v.features[v.feature] === false)
      && ab.baseline && ab.baseline.TP === bestBase.TP && ab.baseline.f1 === bestBase.f1
      && ab.unchanged.length === 2;
    check('--ablate-features 接受开关名/消融项别名并只运行子集，--sens 自定义网格生效', ok,
      JSON.stringify({ sens: d.search.sensitivity, best: d.best.sensitivity, requested: ab.requested, variants: ab.variants?.map((v) => v.feature), unchanged: ab.unchanged }));
  } catch (err) {
    check('--ablate-features 接受开关名/消融项别名并只运行子集，--sens 自定义网格生效', false, String(err.message || err));
  }

  // 4) 外部弱单 AU 脉冲数据集：--out 写文件、消融真实改变 TP/F1、精修同步受控
  try {
    const frames = [];
    for (let i = 0; i < 240; i++) {
      const t = i / 30;
      const weak = Math.exp(-((t - 2.0) ** 2) / (2 * 0.09 * 0.09));
      const strong = Math.exp(-((t - 5.0) ** 2) / (2 * 0.07 * 0.07));
      frames.push({ t, au: { AU4: 0.05 + 0.20 * weak, AU12: 0.02 + 0.60 * strong }, stability: 1, quality: 1 });
    }
    const ds = {
      name: 'probe-external', version: 'v1', frames,
      labels: [
        { au: 'AU4', tStart: 2.0, tEnd: 2.3, emotion: 'anger', subject: 'S01' },
        { au: 'AU12', tStart: 5.0, tEnd: 5.3, emotion: 'joy', subject: 'S01' },
      ],
    };
    const dsFile = path.join(tmp, 'probe-dataset.json');
    const outFile = path.join(tmp, 'nested', 'tune-report.json');
    fs.writeFileSync(dsFile, JSON.stringify(ds), 'utf8');
    const r = run([dsFile, '--sens', '1', '--ablate', '--ablate-features', 'singleWeakReject', '--out', outFile]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const fromFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const res = d.results[0];
    const ab = d.ablation || {};
    const base = ab.baseline || {};
    const variant = (ab.variants || [])[0] || {};
    const ok = d.dataset.syntheticOnly === false && Array.isArray(d.dataset.warnings) && d.dataset.warnings.length === 0
      && d.dataset.name === 'probe-external' && d.dataset.frames === 240 && d.dataset.labels === 2
      && JSON.stringify(fromFile) === JSON.stringify(d)
      && d.recommendedConfig.dataset.syntheticOnly === false && d.recommendedConfig.dataset.name === 'probe-external'
      && res && res.TP === 1 && res.FP === 0 && res.FN === 1 && near(res.f1, 0.667, 1e-6)
      && res.perAU.AU4 && res.perAU.AU4.FN === 1 && res.perAU.AU12 && res.perAU.AU12.TP === 1
      && res.refined && res.refined.TP === 1 && res.refined.events === 1 && res.rejectedSingleWeak === 1
      && base.TP === 1 && base.FN === 1 && base.rejectedSingleWeak === 1
      && variant.feature === 'singleWeakReject' && variant.features.singleWeakReject === false
      && variant.TP === 2 && variant.FP === 0 && variant.FN === 0 && near(variant.f1, 1, 1e-9)
      && variant.rejectedSingleWeak === 0 && variant.refined.TP === 2 && variant.refined.events === 2
      && near(variant.delta.TP, 1) && near(variant.delta.f1, 0.333, 1e-6) && near(variant.delta.refinedF1, 0.333, 1e-6)
      && variant.changed === true;
    check('外部弱单 AU 数据集：基线拒绝（F1=0.667），关闭 singleWeakReject 后实时/精修均检出（F1=1）且 --out 与 stdout 一致', ok,
      JSON.stringify({ base: { TP: res?.TP, FP: res?.FP, FN: res?.FN, f1: res?.f1, refined: res?.refined, rej: res?.rejectedSingleWeak }, variant: { TP: variant.TP, FP: variant.FP, FN: variant.FN, f1: variant.f1, refined: variant.refined, delta: variant.delta, changed: variant.changed }, sameFile: JSON.stringify(fromFile) === JSON.stringify(d) }));
  } catch (err) {
    check('外部弱单 AU 数据集：基线拒绝（F1=0.667），关闭 singleWeakReject 后实时/精修均检出（F1=1）且 --out 与 stdout 一致', false, String(err.message || err));
  }

  // 5) MicroDetector / refineSession 特征开关 API：默认全开、单独关闭、实例隔离
  try {
    const a = new MicroDetector();
    const b = new MicroDetector({ features: { cusum: false, rollingNoise: false } });
    const c = new MicroDetector({ features: { jointEvidence: false } });
    b.features.multiscale = false;
    const frames = [];
    for (let i = 0; i < 60; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 1.0) ** 2) / (2 * 0.09 * 0.09));
      frames.push({ t, au: { AU4: 0.05 + 0.2 * g }, stability: 1, quality: 1 });
    }
    const refDefault = refineSession(frames, { sensitivity: 1 });
    const refOff = refineSession(frames, { sensitivity: 1, features: { singleWeakReject: false } });
    const ok = allTrue(a.features)
      && b.features.cusum === false && b.features.rollingNoise === false && b.features.multiscale === false
      && b.features.jointEvidence === true && b.features.singleWeakReject === true
      && c.features.jointEvidence === false && c.features.cusum === true
      && a.features.multiscale === true
      && refDefault.events.length === 0 && refDefault.stats.rejectedSingleWeak === 1
      && refOff.events.length === 1 && refOff.stats.rejectedSingleWeak === 0 && refOff.events[0].au === 'AU4';
    check('MicroDetector/refineSession 特征开关：默认全开、可单独关闭、实例不共享；精修 singleWeakReject 关闭后保留弱事件', ok,
      JSON.stringify({ defaultFeatures: a.features, bFeatures: b.features, refDefault: refDefault.stats, refOff: refOff.stats }));
  } catch (err) {
    check('MicroDetector/refineSession 特征开关：默认全开、可单独关闭、实例不共享；精修 singleWeakReject 关闭后保留弱事件', false, String(err.message || err));
  }

  // 6) 参数错误/帮助退出码
  try {
    const badFeat = run(['--ablate-features', 'notAFeature']);
    const missingSens = run(['--sens']);
    const unknownOpt = run(['--nope']);
    const help = run(['--help']);
    const ok = badFeat.status === 2 && /未知消融项/.test(badFeat.stderr)
      && missingSens.status === 2 && /缺少 --sens/.test(missingSens.stderr)
      && unknownOpt.status === 2 && /未知参数/.test(unknownOpt.stderr)
      && help.status === 0 && /用法/.test(help.stdout) && /--ablate/.test(help.stdout);
    check('参数校验：未知消融项/缺值/未知选项退出 2，--help 退出 0 并输出用法', ok,
      JSON.stringify({ badFeat: badFeat.status, missingSens: missingSens.status, unknownOpt: unknownOpt.status, help: help.status }));
  } catch (err) {
    check('参数校验：未知消融项/缺值/未知选项退出 2，--help 退出 0 并输出用法', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 参数调优/消融工具回归（ACC-10） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
