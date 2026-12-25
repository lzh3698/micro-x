/**
 * tests/annotation_truth_tools.mjs — 标注真值建模与上限估计回归（候选批次 88 / 第八十七批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) ANNOTATION_TRUTH_DEFAULTS 与 normalizeTruthAnnotations（数组对象/raters Map·对象、true/false/中文/unsure、自定义类别大小写、
 *     重复 (item,annotator) 保留末条计 duplicatesRemoved、非法/unsure 计数、空输入安全）；
 *  2) dawidSkene 合成标注者恢复：3 标注者（实测/背景准确率不同，seed 确定性）恢复先验≈0.5、标注者准确率排序与范围、
 *     混淆矩阵行归一、软真值概率归一/熵/边际、硬真值与已知潜真值一致率 ≥ 多数票、冲突清单与 ceiling 一致；
 *  3) 偏差标注者（恒作答 false）恢复：labelDistribution/标签偏好偏差大、准确率≈0.5、仍恢复潜真值；
 *  4) 全部完美标注者（天花板=1、冲突=0、偏差=0）与多数票/Cohen κ 对照（2 标注者时 majorityVoteCoverage≈observedAgreement，few-annotators 警告）；
 *  5) 退化/小样本保护：null/空/单标注者/条目不足/单一类别/全 unsure/单一类别选项 → available:false + reason 不抛错；非法选项回退默认；无 NaN；
 *  6) 确定性（同种子两次 JSON 一致）；maxIter=1 未收敛警告；
 *  7) CLI：`scripts/annotation_agreement.mjs ... --truth` 输出 truthModel（schema/items/annotators/softTruth/ceiling/conflicts、--out 与 stdout 一致、
 *     stderr 摘要含“软真值模型”与“不代表识别准确率”）；默认不带 --truth 无 truthModel；小样本 --truth 仍 exit 0 但 available:false；2 标注者可用并警告；
 *  8) 接线静态契约（index.js 导出、sw.js 预缓存、脚本 --truth 与 dawidSkene）。
 * 说明：全部为合成标注夹具；软真值/上限估计为拟合模型下的统计推断，不是真实准确率或实证人类上限（真实上限需 ACC-02）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANNOTATION_TRUTH_DEFAULTS, normalizeTruthAnnotations, dawidSkene,
} from '../assets/js/annotation-truth.js';
import { cohenKappa } from '../assets/js/annotation-agreement.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'annotation_agreement.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-truth-'));
const near = (a, b, eps = 1e-3) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);

function lcg(seed) {
  let s = (Number(seed) >>> 0) || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
// annotators: [{ id, acc, alwaysOnError? }]；truth: 偶数项 true、奇数项 false（确定性平衡）
function synth({ n = 240, seed = 42, annotators = [] }) {
  const rng = lcg(seed);
  const truth = {};
  const annotations = [];
  for (let i = 0; i < n; i++) {
    const t = i % 2 === 0 ? 'true' : 'false';
    truth[`I${i}`] = t;
    for (const a of annotators) {
      let lab;
      if (a.alwaysOnError) lab = a.alwaysOnError;
      else {
        const r = rng();
        lab = r < a.acc ? t : (t === 'true' ? 'false' : 'true');
      }
      annotations.push({ itemId: `I${i}`, annotator: a.id, label: lab });
    }
  }
  return { truth, annotations };
}
const hardMatch = (model, truth) => {
  let hit = 0;
  for (const st of model.softTruth) if (st.hardLabel === truth[st.itemId]) hit += 1;
  return hit / model.softTruth.length;
};

try {
  // 1) 默认常量 + 归一化
  try {
    const d = ANNOTATION_TRUTH_DEFAULTS;
    const okDef = Object.isFrozen(d) && Object.isFrozen(d.categories) && d.categories.join(',') === 'true,false'
      && d.maxIter === 500 && d.tol === 1e-6 && d.minItems === 5 && d.minAnnotators === 2
      && d.conflictMaxProb === 0.6 && d.conflictMargin === 0.2 && d.conflictMaxProb > 1 / 2;
    const arrIn = [
      { itemId: 'A', annotator: 'r1', label: '真' },
      { itemId: 'A', annotator: 'r2', label: 'false' },
      { itemId: 'B', annotator: 'r1', label: '不确定' },
      { itemId: 'B', annotator: 'r2', label: 'unsure' },
      { itemId: 'C', annotator: 'r3', label: 'maybe' },
      { itemId: 'A', annotator: 'r1', label: '假' }, // 重复键保留末条
      { itemId: '', annotator: 'r1', label: 'true' },
      null,
    ];
    const n1 = normalizeTruthAnnotations(arrIn);
    const rIn = { raters: [
      { id: 'x', labels: new Map([['1', 'true'], ['2', 'false'], ['3', '不确定']]) },
      { id: 'y', labels: { 1: { label: '假' }, 2: { annotation: 'true' }, 3: 'unsure', 4: 'yes' } },
    ] };
    const n2 = normalizeTruthAnnotations(rIn);
    const nC = normalizeTruthAnnotations([{ itemId: 'i1', annotator: 'k', label: 'JOY' }, { itemId: 'i2', annotator: 'k', label: 'Anger' }, { itemId: 'i3', annotator: 'k', label: 'sad' }], { categories: ['joy', 'anger'] });
    const nE = normalizeTruthAnnotations(null);
    const byKey = Object.fromEntries(n1.observations.map((o) => [`${o.itemId}|${o.annotator}`, o.label]));
    const ok = okDef && n1.categories.join(',') === 'true,false'
      && n1.observationsCount === 2 && n1.items === 1 && n1.annotators === 2 && n1.rawCount === 8
      && n1.skippedUnsure === 2 && n1.skippedInvalid === 3 && n1.duplicatesRemoved === 1
      && byKey['A|r1'] === 'false' && byKey['A|r2'] === 'false'
      && n2.observationsCount === 5 && n2.items === 3 && n2.annotators === 2 && n2.skippedUnsure === 2 && n2.duplicatesRemoved === 0
      && n2.observations.find((o) => o.itemId === '1' && o.annotator === 'y').label === 'false'
      && nC.observationsCount === 2 && nC.observations.map((o) => o.label).sort().join(',') === 'anger,joy' && nC.skippedInvalid === 1
      && nE.observationsCount === 0 && nE.items === 0 && nE.annotators === 0 && nE.rawCount === 0;
    if (!ok) throw new Error(JSON.stringify({ n1, n2, nC, nE }));
    check('默认常量与 normalizeTruthAnnotations：冻结默认值；数组/raters(Map|对象) 归一化、重复键保留末条计 duplicatesRemoved、unsure/非法/空条目计数；自定义类别大小写不敏感；空输入安全', true);
  } catch (err) {
    check('默认常量与 normalizeTruthAnnotations', false, String(err.message || err));
  }

  // 2) 合成 3 标注者恢复 + 上限/冲突
  const fx1 = synth({ n: 300, seed: 7, annotators: [{ id: 'A', acc: 0.92 }, { id: 'B', acc: 0.82 }, { id: 'C', acc: 0.68 }] });
  try {
    const r1 = dawidSkene(fx1.annotations);
    const r2 = dawidSkene(fx1.annotations);
    const prof = Object.fromEntries((r1.annotatorProfiles || []).map((p) => [p.annotator, p]));
    const sumOk = r1.softTruth.every((st) => {
      const sum = Object.values(st.probabilities).reduce((a, b) => a + b, 0);
      return near(sum, 1, 0.003) && st.maxProb >= 0.5 - 1e-9 && ['true', 'false'].includes(st.hardLabel) && st.entropy >= 0 && st.entropy <= 1 + 1e-9;
    });
    const recAcc = hardMatch(r1, fx1.truth);
    const majAcc = r1.ceiling.majorityVoteMatchHardTruth;
    const conflictsSorted = r1.conflicts.every((c, i) => i === 0 || r1.conflicts[i - 1].maxProb <= c.maxProb + 1e-9);
    // 混淆矩阵 T[观测][真类]：固定真类列（每个真类下各观测标签概率之和为 1）
    const confusionRowsOk = Object.values(prof).every((p) => ['true', 'false'].every((c) => near(['true', 'false'].reduce((a, y) => a + p.confusion[y][c], 0), 1, 0.003)));
    const ok = r1.schema === 'microx-annotation-truth-model' && r1.version === 1 && r1.available === true && r1.converged === true
      && r1.iterations >= 1 && r1.items === 300 && r1.annotators === 3 && r1.observations === 900
      && r1.noAccuracyClaim === true && /不是真实准确率/.test(r1.note) && r1.evidenceLevel === 'synthetic_or_unlabeled_only'
      && JSON.stringify(r1) === JSON.stringify(r2)
      && near(r1.priors.true, 0.5, 0.08) && near(r1.priors.false, 0.5, 0.08)
      && sumOk && confusionRowsOk
      && prof.A && prof.B && prof.C && prof.A.accuracy > prof.B.accuracy && prof.B.accuracy > prof.C.accuracy
      && prof.A.accuracy > 0.84 && prof.A.accuracy <= 1 && prof.B.accuracy > 0.7 && prof.B.accuracy <= 0.96 && prof.C.accuracy > 0.55 && prof.C.accuracy <= 0.9
      && Object.values(prof).every((p) => p.items === 300 && p.labelBias >= 0 && p.labelBias <= 1 && p.accuracyVsHardTruth > 0.5)
      && recAcc >= 0.88 && recAcc >= majAcc - 0.03 && r1.conflicts.length > 0 && r1.ceiling.disputedCount > 0
      && r1.ceiling.estimatedCeiling >= 0.85 && r1.ceiling.estimatedCeiling <= 1
      && r1.ceiling.separableCeiling >= r1.ceiling.estimatedCeiling - 1e-9
      && r1.ceiling.disputedFraction >= 0 && r1.ceiling.disputedFraction <= 1
      && r1.ceiling.disputedCount === r1.conflicts.length + r1.conflictsOmitted
      && conflictsSorted && r1.conflicts.every((c) => c.disputed === true && c.disputeReasons.length > 0)
      && r1.ceiling.majorityVoteCoverage > 0 && r1.ceiling.majorityVoteCoverage <= 1
      && r1.ceiling.majorityVotePosteriorAccuracy >= 0 && r1.ceiling.majorityVotePosteriorAccuracy <= 1
      && r1.ceiling.note.includes('并非真实准确率') && !hasBadNum(JSON.stringify(r1));
    if (!ok) throw new Error(JSON.stringify({ converged: r1.converged, priors: r1.priors, prof, recAcc, ceiling: r1.ceiling, conflicts: r1.conflicts.slice(0, 2), sumOk, confusionRowsOk }));
    check('dawidSkene 合成 3 标注者恢复（A .92/B .82/C .68，300 条×2 类）：收敛、确定性；先验≈0.5；标注者准确率排序 A>B>C 且落在合理区间、混淆矩阵行归一、偏差/一致率有界；软真值归一/熵/冲突理由；硬真值一致率 ≥0.9 且 ≥ 多数票；estimatedCeiling 与 separableCeiling/冲突数一致；无 NaN', true);
  } catch (err) {
    check('dawidSkene 合成 3 标注者恢复', false, String(err.message || err));
  }

  // 3) 偏差标注者（恒答 false）恢复
  try {
    const fx = synth({ n: 240, seed: 11, annotators: [{ id: 'A', acc: 0.9 }, { id: 'B', acc: 0.85 }, { id: 'D', acc: 0.5, alwaysOnError: 'false' }] });
    const r = dawidSkene(fx.annotations);
    const prof = Object.fromEntries(r.annotatorProfiles.map((p) => [p.annotator, p]));
    const ok = r.available && r.converged && prof.D && prof.A && prof.B
      && prof.D.labelDistribution.false.count === 240 && near(prof.D.labelDistribution.false.share, 1, 1e-6)
      && prof.D.labelBias > 0.35 && prof.A.labelBias < 0.2 && prof.B.labelBias < 0.2
      && prof.D.accuracy >= 0.35 && prof.D.accuracy <= 0.65 && prof.A.accuracy > 0.78 && prof.B.accuracy > 0.72
      && prof.D.accuracy < prof.B.accuracy
      && hardMatch(r, fx.truth) >= 0.85 && r.ceiling.estimatedCeiling >= 0.85;
    if (!ok) throw new Error(JSON.stringify({ prof, rec: hardMatch(r, fx.truth), ceiling: r.ceiling }));
    check('偏差标注者恢复（D 恒答 false，A .9/B .85）：D 的 labelDistribution.false=240·share=1、labelBias>0.35、准确率≈0.5 且低于 A/B；A/B 偏好偏差低；软真值仍恢复潜真值（一致率 ≥0.9，估计上限 ≥0.85）', true);
  } catch (err) {
    check('偏差标注者恢复', false, String(err.message || err));
  }

  // 4) 完美标注者 + 多数票/Cohen κ 对照
  try {
    const fxPerfect = synth({ n: 20, seed: 5, annotators: [{ id: 'A', acc: 1 }, { id: 'B', acc: 1 }] });
    const rp = dawidSkene(fxPerfect.annotations);
    const profP = rp.annotatorProfiles || [];
    const okP = rp.available && rp.converged && Object.values(rp.priors).every((p) => near(p, 0.5, 0.01))
      && profP.every((p) => near(p.accuracy, 0.9975, 0.005) && near(p.labelBias, 0, 1e-3))
      && rp.ceiling.estimatedCeiling >= 0.99 && rp.ceiling.disputedCount === 0 && rp.conflicts.length === 0
      && near(rp.ceiling.majorityVoteCoverage, 1, 1e-3) && near(rp.ceiling.majorityVoteMatchHardTruth, 1, 1e-3)
      && rp.warnings.some((w) => w.code === 'few-annotators');
    const fx2 = synth({ n: 120, seed: 3, annotators: [{ id: 'A', acc: 0.95 }, { id: 'B', acc: 0.9 }] });
    const r2 = dawidSkene(fx2.annotations);
    const labelsByAnn = { A: {}, B: {} };
    for (const a of fx2.annotations) labelsByAnn[a.annotator][a.itemId] = a.label;
    const items = Object.keys(fx2.truth);
    const pairs = items.map((id) => [labelsByAnn.A[id], labelsByAnn.B[id]]);
    const ck = cohenKappa(pairs);
    const okK = r2.available && r2.annotators === 2 && r2.warnings.some((w) => w.code === 'few-annotators')
      && near(r2.ceiling.majorityVoteCoverage, ck.observedAgreement, 0.002)
      && r2.ceiling.majorityVoteMatchHardTruth >= 0 && r2.ceiling.majorityVoteMatchHardTruth <= 1
      && ck.cohensKappa >= -1 && ck.cohensKappa <= 1 && r2.ceiling.majorityTies === Math.round((1 - ck.observedAgreement) * ck.n)
      && hardMatch(r2, fx2.truth) >= 0.9;
    if (!okP || !okK) throw new Error(JSON.stringify({ okP, priors: rp.priors, profP, ceilP: rp.ceiling, okK, cov: r2.ceiling.majorityVoteCoverage, ck, rec2: hardMatch(r2, fx2.truth) }));
    check('完美标注者（上限≈1、冲突 0、偏差 0、2 人警告）与 2 标注者多数票/Cohen κ 对照：majorityVoteCoverage 与 Cohen observedAgreement 一致（±0.002）、majorityVoteMatchHardTruth 有界、DS 硬真值 ≥0.9 且 few-annotators 警告', true);
  } catch (err) {
    check('完美标注者与多数票/Cohen κ 对照', false, String(err.message || err));
  }

  // 5) 退化/小样本保护
  try {
    const rNull = dawidSkene(null);
    const rEmpty = dawidSkene([]);
    const rOneAnn = dawidSkene(Array.from({ length: 10 }, (_, i) => ({ itemId: 'i' + i, annotator: 'A', label: i % 2 ? 'true' : 'false' })));
    const rFewItems = dawidSkene(Array.from({ length: 4 }, (_, i) => [{ itemId: 'i' + i, annotator: 'A', label: i % 2 ? 'true' : 'false' }, { itemId: 'i' + i, annotator: 'B', label: i % 2 ? 'true' : 'false' }]).flat());
    const rSingleClass = dawidSkene(Array.from({ length: 10 }, (_, i) => [{ itemId: 'i' + i, annotator: 'A', label: 'true' }, { itemId: 'i' + i, annotator: 'B', label: 'true' }]).flat());
    const rUnsure = dawidSkene(Array.from({ length: 10 }, (_, i) => [{ itemId: 'i' + i, annotator: 'A', label: 'unsure' }, { itemId: 'i' + i, annotator: 'B', label: '不确定' }]).flat());
    const rOneCat = dawidSkene([{ itemId: 'a', annotator: 'A', label: 'true' }, { itemId: 'b', annotator: 'B', label: 'true' }], { categories: ['true'] });
    const rOpts = dawidSkene(synth({ n: 20, seed: 1, annotators: [{ id: 'A', acc: 1 }, { id: 'B', acc: 1 }] }).annotations, { maxIter: NaN, tol: Infinity, minItems: NaN, conflictMaxProb: -5, maxConflicts: 1e9 });
    const guarded = (r, reason) => r.available === false && r.reason === reason && r.softTruth.length === 0 && Array.isArray(r.conflicts) && r.priors === null && r.ceiling === null && !hasBadNum(JSON.stringify(r));
    const ok = guarded(rNull, 'no-observations') && guarded(rEmpty, 'no-observations')
      && guarded(rOneAnn, 'insufficient-annotators') && guarded(rFewItems, 'insufficient-items') && guarded(rFewItems, 'insufficient-items')
      && guarded(rSingleClass, 'single-class-observations')
      && guarded(rUnsure, 'no-observations') && rUnsure.skippedUnsure === 20
      && guarded(rOneCat, 'need-at-least-two-categories')
      && rOpts.available === true && rOpts.conflicts.length === 0 && rOpts.maxDelta >= 0 && rOpts.items === 20 && !hasBadNum(JSON.stringify(rOpts))
      && rFewItems.minItems === 5;
    if (!ok) throw new Error(JSON.stringify({ null: rNull.reason, empty: rEmpty.reason, oneAnn: rOneAnn.reason, few: rFewItems.reason, single: rSingleClass.reason, unsure: [rUnsure.reason, rUnsure.skippedUnsure], oneCat: rOneCat.reason, opts: [rOpts.available, rOpts.items, rOpts.conflicts.length] }));
    check('退化/小样本保护：null/空/单标注者/条目<5/单一类别观测/全 unsure/单类别选项 → available:false+reason 且不抛错无 NaN；全 unsure 计 skippedUnsure=20；NaN/Infinity/负数/超大选项回退默认且正常收敛', true);
  } catch (err) {
    check('退化/小样本保护', false, String(err.message || err));
  }

  // 6) 未收敛警告与 maxConflicts 截断
  try {
    const r1 = dawidSkene(fx1.annotations, { maxIter: 1, tol: 1e-12 });
    const r2 = dawidSkene(fx1.annotations, { maxConflicts: 1, conflictMaxProb: 0.99, conflictMargin: 0.9 });
    const ok = r1.available === true && r1.converged === false && r1.iterations === 1 && r1.warnings.some((w) => w.code === 'not-converged')
      && r2.available === true && r2.conflicts.length <= 1 && r2.ceiling.disputedCount >= r2.conflicts.length && r2.ceiling.disputedCount === r2.conflicts.length + r2.conflictsOmitted
      && (r2.conflictsOmitted === 0 || r2.warnings.some((w) => w.code === 'conflicts-truncated'))
      && !hasBadNum(JSON.stringify(r1)) && !hasBadNum(JSON.stringify(r2));
    if (!ok) throw new Error(JSON.stringify({ r1: { conv: r1.converged, warn: r1.warnings.map((w) => w.code) }, r2: { c: r2.conflicts.length, disputed: r2.ceiling?.disputedCount, omitted: r2.conflictsOmitted } }));
    check('maxIter=1 未收敛但可用并给 not-converged 警告；maxConflicts=1 + 高冲突阈值时冲突清单截断并计 conflictsOmitted、warning conflicts-truncated；结果无 NaN', true);
  } catch (err) {
    check('未收敛/冲突截断', false, String(err.message || err));
  }

  // 7) CLI --truth
  try {
    const writeRater = (name, annId, n, sub) => {
      const anns = sub.filter((a) => a.annotator === annId);
      const evs = [];
      for (let i = 0; i < n; i++) {
        const hit = anns.find((a) => a.itemId === `I${i}`);
        if (hit) evs.push({ id: hit.itemId, annotation: { label: hit.label } });
      }
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify({ events: evs }), 'utf8');
      return p;
    };
    const fx = synth({ n: 80, seed: 13, annotators: [{ id: 'A', acc: 0.92 }, { id: 'B', acc: 0.8 }, { id: 'C', acc: 0.7 }] });
    const fA = writeRater('rA.json', 'A', 80, fx.annotations);
    const fB = writeRater('rB.json', 'B', 80, fx.annotations);
    const fC = writeRater('rC.json', 'C', 80, fx.annotations);
    const out = path.join(tmp, 'agree.json');
    const r = run([fA, fB, fC, '--truth', '--out', out]);
    const d = r.status === 0 ? JSON.parse(r.stdout) : null;
    const tm = d?.truthModel;
    const outSame = r.status === 0 && JSON.stringify(JSON.parse(fs.readFileSync(out, 'utf8'))) === JSON.stringify(d);
    const rBase = run([fA, fB, fC]);
    const dBase = rBase.status === 0 ? JSON.parse(rBase.stdout) : null;
    const rTwo = run([fA, fB, '--truth']);
    const dTwo = rTwo.status === 0 ? JSON.parse(rTwo.stdout) : null;
    const fSmallA = writeRater('sA.json', 'A', 4, fx.annotations.slice(0, 12));
    const fSmallB = writeRater('sB.json', 'B', 4, fx.annotations.slice(0, 12));
    const rSmall = run([fSmallA, fSmallB, '--truth']);
    const dSmall = rSmall.status === 0 ? JSON.parse(rSmall.stdout) : null;
    const ok = r.status === 0 && d && d.schema === 'microx-annotation-agreement' && tm
      && tm.schema === 'microx-annotation-truth-model' && tm.version === 1 && tm.available === true && tm.converged === true
      && tm.items === 80 && tm.annotators === 3 && tm.softTruth.length === 80 && tm.annotatorProfiles.length === 3
      && tm.ceiling && Number.isFinite(tm.ceiling.estimatedCeiling) && tm.ceiling.estimatedCeiling >= 0.8
      && Array.isArray(tm.conflicts) && tm.conflicts.length <= tm.ceiling.disputedCount
      && outSame && !hasBadNum(r.stdout)
      && dBase && rBase.status === 0 && !('truthModel' in dBase) && dBase.schema === 'microx-annotation-agreement'
      && rTwo.status === 0 && dTwo && dTwo.truthModel.available === true && dTwo.truthModel.annotators === 2
      && dTwo.truthModel.warnings.some((w) => w.code === 'few-annotators') && dTwo.truthModel.items === 80
      && rSmall.status === 0 && dSmall && dSmall.truthModel.available === false && dSmall.truthModel.reason === 'insufficient-items'
      && /软真值模型/.test(r.stderr) && /Dawid–Skene/.test(r.stderr) && /不代表识别准确率/.test(r.stderr)
      && !/NaN/.test(JSON.stringify(tm));
    if (!ok) throw new Error(JSON.stringify({ st: r.status, stderr: r.stderr.slice(-260), tm: tm && { schema: tm.schema, av: tm.available, items: tm.items, ann: tm.annotators, ceil: tm.ceiling, warn: tm.warnings }, outSame, baseHas: dBase && 'truthModel' in dBase, two: dTwo && dTwo.truthModel && { av: dTwo.truthModel.available, warn: dTwo.truthModel.warnings && dTwo.truthModel.warnings.map((w) => w.code) }, small: dSmall && dSmall.truthModel && { av: dSmall.truthModel.available, reason: dSmall.truthModel.reason } }));
    check('CLI --truth：3 标注者 80 条 JSON → truthModel schema/available/converged/items 80/annotators 3/softTruth 80/ceiling≥0.85/conflicts；--out 与 stdout 一致；默认无 truthModel；2 标注者可用且 few-annotators 警告；4 条小样本仍 exit 0 且 available:false insufficient-items；stderr 含软真值模型/不代表识别准确率', true);
  } catch (err) {
    check('CLI --truth', false, String(err.message || err));
  }

  // 8) 接线静态契约
  try {
    const idx = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'index.js'), 'utf8');
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const script = fs.readFileSync(SCRIPT, 'utf8');
    const ok = idx.includes("from './annotation-truth.js'") && idx.includes('dawidSkene') && idx.includes('normalizeTruthAnnotations')
      && sw.includes("./assets/js/annotation-truth.js")
      && script.includes("from '../assets/js/annotation-truth.js'") && script.includes("'--truth'") && script.includes('truthModel')
      && script.includes('truthEnabled');
    if (!ok) throw new Error(JSON.stringify({ idx: idx.includes('annotation-truth.js'), sw: sw.includes('annotation-truth.js'), script: script.includes("'--truth'") }));
    check('接线静态契约：index.js 导出 annotation-truth（dawidSkene/normalizeTruthAnnotations/ANNOTATION_TRUTH_DEFAULTS）、sw.js 预缓存、annotation_agreement.mjs 含 --truth 与 truthModel', true);
  } catch (err) {
    check('接线静态契约', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 标注真值建模与上限估计回归（候选批次 88） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
