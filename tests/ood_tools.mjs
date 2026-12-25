/**
 * tests/ood_tools.mjs — OOD / 分布漂移检测回归（候选批次 91 / 第八十八批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) OOD_DEFAULTS 冻结、fitOodReference（对象/数值数组、自动/指定特征、均值/标准差/收缩协方差/逆协方差/参考向量/缺失率、
 *     JSON 往返后评估等价）；bootstrapOodThreshold 确定性/CI/不可用；
 *  2) 合成内点 vs 外点：同分布当前样本（多组种子误报可控、指定种子 in-distribution）；均值偏移、方差膨胀、同均值双峰新分布、
 *     缺失通道（半数缺失/全部缺失）逐项检出与 reasons/featureDrift/missing 断言；
 *  3) 退化保护：无参考/参考不足/特征过少过多/当前不足/无模型/常值参考模型与被测偏移/非法选项回退，不抛错无 NaN；
 *  4) 分层告警 evaluateOodStratified：clean 层 in-distribution、shifted 层 ood、rare 层 insufficient、alarmStrata/insufficientStrata/overall；
 *     缺失分层键归入 unknown；
 *  5) combineOodAndDrift：OOD/校准漂移单独与联合告警、无输入 available:false；与 calibration-drift buildCalibrationDriftExport 形状兼容；
 *  6) CLI `scripts/ood_eval.mjs`：内点/偏移评估、--out 一致、--features/--alpha/--bootstrap/--permutations/--seed、--strata-key、
 *     --drift 联合告警、小参考可用不可用（exit 0 available:false）、参数/文件/JSON/样本格式错误退出 2、--help；
 *  7) 接线静态契约（index.js 导出 6 符号、sw.js 预缓存 ood.js、脚本导入与 CLI 选项）。
 * 说明：全部为合成夹具；阈值为启发式分布比较，不代表真实准确率、OOD 保证或诊断/测谎结论（真实阈值待 ACC-02）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OOD_DEFAULTS, fitOodReference, bootstrapOodThreshold, evaluateOod, evaluateOodStratified, combineOodAndDrift,
} from '../assets/js/ood.js';
import { buildCalibrationDriftExport } from '../assets/js/calibration-drift.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ood_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 30 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-ood-'));
const writeJson = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(obj), 'utf8'); return p; };
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const near = (a, b, eps = 1e-3) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;

function lcg(seed) { let s = (Number(seed) >>> 0) || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function normal(rng) {
  let u = 0; let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const DIMS = 5;
function genSamples(seed, n, { shift = 0, scale = 1, bimodal = false, missing = null, extra = null } = {}) {
  const rng = lcg(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const z = Array.from({ length: DIMS }, () => normal(rng));
    if (bimodal) { const sign = rng() < 0.5 ? -1 : 1; z[0] = sign * 2.2; z[3] = sign * 2.0; }
    const s = {};
    for (let k = 0; k < DIMS; k++) {
      const mu = k === 0 ? 1.4 : 1;
      s[`F${k + 1}`] = Number(((z[k] * mu) * scale + (k < 2 ? shift * mu : 0)).toFixed(5));
    }
    if (missing && i % missing.every === 0) delete s[`F${missing.onIndex + 1}`];
    if (extra) Object.assign(s, extra(i));
    out.push(s);
  }
  return out;
}

const REF = genSamples(101, 200);
const CUR_IID = genSamples(202, 80);
const CUR_IID_2 = genSamples(203, 80);
const CUR_SHIFT = genSamples(303, 80, { shift: 4 });
const CUR_SCALE = genSamples(404, 80, { scale: 3 });
const CUR_BIMODAL = genSamples(505, 80, { bimodal: true });
const CUR_MISSING = genSamples(606, 80, { missing: { onIndex: 2, every: 2 } });
const CUR_ALL_MISSING = genSamples(607, 60, { missing: { onIndex: 2, every: 1 } });

try {
  // 1) 默认值 + fitOodReference + JSON 往返 + bootstrap 阈值
  try {
    const d = OOD_DEFAULTS;
    const okDef = Object.isFrozen(d) && d.alpha === 0.05 && d.bootstrap === 300 && d.permutations === 200 && d.seed === 42
      && d.covarianceShrinkage === 0.1 && d.maxRefSamples === 300 && d.maxTestSamples === 200 && d.maxEnergySamples === 100
      && d.minRefSamples === 10 && d.minTestSamples === 5 && d.minFeatures === 2 && d.maxFeatures === 64
      && d.alertOutlierFraction === 0.2 && d.featureZThreshold === 3.0 && d.missingDeltaThreshold === 0.2 && d.minStratumSamples === 10;
    const m = fitOodReference(REF);
    const m2 = fitOodReference(REF);
    const jm = JSON.parse(JSON.stringify(m));
    const evA = evaluateOod(CUR_IID, m, { bootstrap: 80, permutations: 60 });
    const evB = evaluateOod(CUR_IID, jm, { bootstrap: 80, permutations: 60 });
    const arrM = fitOodReference(Array.from({ length: 30 }, (_, i) => [i * 0.1, Math.sin(i), i % 5]));
    const subM = fitOodReference(REF, { features: ['F1', 'F3', 'F5'] });
    const t1 = bootstrapOodThreshold(m, { bootstrap: 80, seed: 5 });
    const t2 = bootstrapOodThreshold(m, { bootstrap: 80, seed: 5 });
    const ok = okDef && m.schema === 'microx-ood-model' && m.version === 1 && m.available === true && m.reason === null
      && m.features.join(',') === 'F1,F2,F3,F4,F5' && m.featuresCount === 5 && m.totalSamples === 200 && m.completeSamples === 200
      && m.mean.length === 5 && m.std.length === 5 && m.std.every((x) => x > 0.5 && x < 2)
      && m.covariance.length === 5 && m.covReg.length === 5 && m.invCov.length === 5
      && m.invCov.flat().every(Number.isFinite) && m.covReg.flat().every(Number.isFinite)
      && m.covarianceShrinkage === 0.1 && m.featureMissingRates.join(',') === '0,0,0,0,0'
      && m.referenceVectors.length === 200 && m.referenceVectors[0].length === 5
      && JSON.stringify(m) === JSON.stringify(m2)
      && JSON.stringify(evA) === JSON.stringify(evB)
      && m.warnings.some((w) => w.code === 'covariance-shrinkage')
      && arrM.available === true && arrM.features.join(',') === '0,1,2' && arrM.completeSamples === 30
      && subM.available === true && subM.features.join(',') === 'F1,F3,F5' && subM.featuresCount === 3
      && t1.available === true && JSON.stringify(t1) === JSON.stringify(t2) && t1.threshold > 0 && t1.empiricalQuantile > 0
      && t1.ciLow <= t1.ciHigh && t1.alpha === 0.05 && t1.bootstrap === 80 && t1.seed === 5 && t1.referenceSamples === 200
      && bootstrapOodThreshold(null).available === false && bootstrapOodThreshold(null).reason === 'no-reference-model';
    if (!ok) throw new Error(JSON.stringify({ m: { ok: m.available, feats: m.features, std: m.std, refLen: m.referenceVectors?.length, warn: m.warnings }, arr: arrM.available, sub: subM.available, t1, sameEv: JSON.stringify(evA) === JSON.stringify(evB) }));
    check('OOD_DEFAULTS 冻结默认值；fitOodReference 对象/数组/指定特征：均值·标准差·收缩协方差·逆协方差·参考向量·缺失率齐全，同输入确定，JSON 往返后评估逐字节等价；bootstrapOodThreshold 确定/阈值>0/CI 有序/不可用安全', true);
  } catch (err) {
    check('默认值/fitOodReference/bootstrap 阈值', false, String(err.message || err));
  }

  // 2) 同分布内点（误报可控 + 指定种子 in-distribution + 确定性）
  try {
    const m = fitOodReference(REF);
    const ev = evaluateOod(CUR_IID, m);
    const evTwin = evaluateOod(CUR_IID, m);
    let falseAlarms = 0;
    for (let s = 0; s < 6; s++) {
      const cur = genSamples(900 + s, 60);
      const e = evaluateOod(cur, m, { bootstrap: 100, permutations: 80 });
      if (e.alarm) falseAlarms += 1;
    }
    const ev2 = evaluateOod(CUR_IID_2, m);
    const ok = ev.schema === 'microx-ood-evaluation' && ev.version === 1 && ev.available === true && ev.noAccuracyClaim === true
      && ev.caveat.includes('不代表真实准确率') && ev.status === 'in-distribution' && ev.alarm === false && ev.reasons.length === 0
      && JSON.stringify(ev) === JSON.stringify(evTwin) && !hasBadNum(JSON.stringify(ev))
      && ev.mahalanobis.outlierFraction <= ev.mahalanobis.alertOutlierFraction && ev.mahalanobis.completeSamples === 80
      && ev.mahalanobis.expectedOutlierRate === 0.05 && ev.threshold.threshold > 0 && ev.threshold.ciLow <= ev.threshold.ciHigh
      && ev.energy.available === true && ev.energy.pValue > 0.05 && ev.energy.significant === false && ev.energy.distance >= 0
      && ev.missing.flagged === false && ev.missing.flaggedFeatures.length === 0 && ev.missing.unscorableFraction === 0
      && ev.featureDrift.every((f) => f.flaggedMeanShift === false)
      && ev.samples.reference === 200 && ev.samples.current === 80 && ev.samples.complete === 80
      && falseAlarms <= 1 && ev2.alarm === false;
    if (!ok) throw new Error(JSON.stringify({ st: ev.status, alarm: ev.alarm, reasons: ev.reasons, mah: ev.mahalanobis, energy: ev.energy, thr: ev.threshold, flags: ev.featureDrift.map((f) => [f.feature, f.z, f.flaggedMeanShift]), falseAlarms, ev2Alarm: ev2.alarm }));
    check('同分布内点（200 参考/80 当前）：available·status=in-distribution·alarm=false·reasons=[]；马氏离群占比≤10%、能量 p>0.05 不显著、无特征偏移/缺失告警；两次确定性一致；另 6 组同分布种子误报 ≤1（实测 ' + falseAlarms + '/6）', true);
  } catch (err) {
    check('同分布内点与误报控制', false, String(err.message || err));
  }

  // 3) 外点检测：均值偏移 / 方差膨胀 / 双峰新分布 / 缺失通道
  try {
    const m = fitOodReference(REF);
    const evShift = evaluateOod(CUR_SHIFT, m);
    const evScale = evaluateOod(CUR_SCALE, m);
    const evBi = evaluateOod(CUR_BIMODAL, m);
    const evMiss = evaluateOod(CUR_MISSING, m);
    const evAllMiss = evaluateOod(CUR_ALL_MISSING, m);
    const flaggedShift = evShift.featureDrift.filter((f) => f.flaggedMeanShift).map((f) => f.feature);
    const stdRatios = evScale.featureDrift.map((f) => f.stdRatio);
    const okShift = evShift.available && evShift.status === 'ood' && evShift.alarm === true
      && evShift.reasons.includes('sample-outliers') && evShift.reasons.includes('energy-distance') && evShift.reasons.includes('feature-shift')
      && evShift.mahalanobis.outlierFraction > 0.5 && evShift.energy.significant === true && evShift.energy.pValue <= 0.05
      && flaggedShift.includes('F1') && flaggedShift.includes('F2') && !flaggedShift.includes('F4') && !flaggedShift.includes('F5')
      && evShift.featureDrift[0].z > 3 && evShift.featureDrift[0].feature === 'F1';
    const okScale = evScale.available && evScale.status === 'ood' && evScale.alarm === true
      && (evScale.reasons.includes('sample-outliers') || evScale.reasons.includes('energy-distance'))
      && evScale.mahalanobis.outlierFraction > 0.3 && evScale.energy.significant === true
      && stdRatios.filter((r) => r > 2).length >= 4;
    const okBi = evBi.available && evBi.status === 'ood' && evBi.alarm === true
      && (evBi.reasons.includes('sample-outliers') || evBi.reasons.includes('energy-distance'))
      && evBi.energy.significant === true;
    const okMiss = evMiss.available && evMiss.status === 'ood' && evMiss.alarm === true && evMiss.reasons.includes('missing-channels')
      && evMiss.missing.flagged === true && evMiss.missing.flaggedFeatures.join(',') === 'F3'
      && near(evMiss.missing.currentMissingRates[2], 0.5, 0.01) && evMiss.missing.unscorableFraction > 0.4
      && evMiss.missing.referenceMissingRates[2] === 0 && evMiss.missing.flaggedFeatures.length === 1
      && evMiss.mahalanobis.completeSamples === 40 && evMiss.samples.unscorable === 40;
    const okAllMiss = evAllMiss.available && evAllMiss.status === 'ood' && evAllMiss.alarm === true && evAllMiss.reasons.includes('missing-channels')
      && evAllMiss.featureDrift.find((f) => f.feature === 'F3').missingDelta === 1 && evAllMiss.missing.unscorableFraction === 1
      && evAllMiss.mahalanobis.completeSamples === 0 && evAllMiss.energy.available === false;
    if (!(okShift && okScale && okBi && okMiss && okAllMiss)) throw new Error(JSON.stringify({ okShift, shift: { reasons: evShift.reasons, flags: flaggedShift, mah: evShift.mahalanobis, e: evShift.energy }, okScale, scale: { reasons: evScale.reasons, stdRatios, mah: evScale.mahalanobis, e: evScale.energy }, okBi, bi: { reasons: evBi.reasons, mah: evBi.mahalanobis, e: evBi.energy }, okMiss, miss: { reasons: evMiss.reasons, missing: evMiss.missing, mah: evMiss.mahalanobis }, okAllMiss, allMiss: { reasons: evAllMiss.reasons, mah: evAllMiss.mahalanobis, e: evAllMiss.energy } }));
    check('外点检出：均值偏移（F1/F2 shift=4σ）→ood/离群>50%/能量显著/feature-shift 含 F1·F2 且不含 F4·F5；方差膨胀 3×→离群>30%·能量显著·≥4 特征 stdRatio>2；同均值双峰新分布→能量显著·ood；缺失通道（F3 半数缺失）→missing-flagged/F3/unscorable≈0.5；全缺失 F3→complete=0·missingDelta=1·ood', true);
  } catch (err) {
    check('外点检测（均值/方差/双峰/缺失）', false, String(err.message || err));
  }

  // 4) 退化保护与常值参考
  try {
    const m = fitOodReference(REF);
    const rNoRef = fitOodReference([]);
    const rFewRef = fitOodReference(genSamples(1, 5));
    const rOneFeat = fitOodReference(Array.from({ length: 20 }, (_, i) => [i, i + 1]).map((r) => r.slice(0, 1)), { features: ['x'] });
    const rTooMany = fitOodReference(Array.from({ length: 20 }, () => Object.fromEntries(Array.from({ length: 70 }, (_, k) => [`f${k}`, k]))));
    const rMissHeavy = fitOodReference(genSamples(2, 20, { extra: () => ({ F1: null }) }));
    const evNoModel = evaluateOod(CUR_IID, null);
    const evNoRef = evaluateOod(CUR_IID, rNoRef);
    const evFewCur = evaluateOod(genSamples(3, 3), m);
    const evEmpty = evaluateOod([], m);
    const constRef = Array.from({ length: 20 }, () => ({ F1: 1, F2: 2 }));
    const mConst = fitOodReference(constRef);
    const evConstSame = evaluateOod(Array.from({ length: 10 }, () => ({ F1: 1, F2: 2 })), mConst);
    const evConstShift = evaluateOod(Array.from({ length: 10 }, () => ({ F1: 1.001, F2: 2 })), mConst);
    const optsJunk = evaluateOod(CUR_IID, m, { alpha: NaN, bootstrap: Infinity, permutations: -5, seed: -3, alertOutlierFraction: 'x', featureZThreshold: -1, missingDeltaThreshold: 99 });
    const ok = rNoRef.available === false && rNoRef.reason === 'no-reference-samples'
      && rFewRef.available === false && rFewRef.reason === 'insufficient-reference-samples' && rFewRef.completeSamples === 5 && rFewRef.minRefSamples === 10
      && rOneFeat.available === false && rOneFeat.reason === 'too-few-features'
      && rTooMany.available === false && rTooMany.reason === 'too-many-features' && rTooMany.featureCount === 70
      && rMissHeavy.available === false && rMissHeavy.reason === 'insufficient-reference-samples' && rMissHeavy.completeSamples === 0 && rMissHeavy.featureMissingRates[0] === 1
      && evNoModel.available === false && evNoModel.reason === 'no-reference-model' && evNoModel.status === 'unavailable' && evNoModel.alarm === false
      && evNoRef.available === false && evNoRef.reason === 'no-reference-model'
      && evFewCur.available === false && evFewCur.reason === 'insufficient-current-samples'
      && evEmpty.available === false && evEmpty.reason === 'insufficient-current-samples'
      && mConst.available === true && evConstSame.available === true && evConstSame.status === 'in-distribution' && evConstSame.alarm === false
      && evConstShift.available === true && evConstShift.status === 'ood' && evConstShift.alarm === true
      && evConstShift.reasons.includes('sample-outliers') && evConstShift.reasons.includes('feature-shift')
      && optsJunk.available === true && optsJunk.alpha === 0.05 && optsJunk.threshold.bootstrap === 300 && optsJunk.threshold.seed === 42
      && optsJunk.energy.permutations === 20 && optsJunk.missing.missingDeltaThreshold === 1
      && !hasBadNum(JSON.stringify(optsJunk)) && !hasBadNum(JSON.stringify(rNoRef)) && !hasBadNum(JSON.stringify(evNoModel));
    if (!ok) throw new Error(JSON.stringify({ reasons: [rNoRef.reason, rFewRef.reason, rOneFeat.reason, rTooMany.reason, rMissHeavy.reason, evNoModel.reason, evFewCur.reason], constM: mConst.available, constSame: [evConstSame.status, evConstSame.alarm], constShift: [evConstShift.status, evConstShift.reasons], junk: [optsJunk.alpha, optsJunk.threshold.bootstrap, optsJunk.threshold.seed, optsJunk.status] }));
    check('退化保护：无参考/参考不足(5<10)/单特征/70 特征/参考全缺 F1 → available:false+reason；无模型/当前 3 条/空当前 → unavailable；常值参考可用且同值 in-distribution、微偏移触发 sample-outliers+feature-shift；NaN/Infinity/负/非法选项回退默认无 NaN', true);
  } catch (err) {
    check('退化保护与常值参考', false, String(err.message || err));
  }

  // 5) 分层告警
  try {
    const m = fitOodReference(REF);
    const strata = [
      ...genSamples(707, 60, { extra: () => ({ device: 'clean' }) }),
      ...genSamples(808, 60, { shift: 4, extra: () => ({ device: 'shifted' }) }),
      ...genSamples(909, 3, { extra: () => ({ device: 'rare' }) }),
    ];
    const st = evaluateOodStratified(strata, m, { strataKey: 'device' });
    const st2 = evaluateOodStratified(strata, m, { strataKey: 'device' });
    const by = Object.fromEntries((st.strata || []).map((s) => [s.stratum, s]));
    const unknown = evaluateOodStratified(genSamples(1, 25), m, { strataKey: 'no_such_key' });
    const metaKey = evaluateOodStratified(genSamples(2, 25, { extra: (i) => ({ meta: { scene: i % 2 ? 'lab' : 'office' } }) }), m, { strataKey: 'scene' });
    const ok = st.schema === 'microx-ood-stratified' && st.version === 1 && st.available === true && st.status === 'ood' && st.alarm === true
      && JSON.stringify(st) === JSON.stringify(st2) && !hasBadNum(JSON.stringify(st))
      && st.strata.map((s) => s.stratum).join(',') === 'clean,rare,shifted'
      && by.clean && by.clean.status === 'in-distribution' && by.clean.alarm === false && by.clean.samples === 60
      && by.shifted && by.shifted.status === 'ood' && by.shifted.alarm === true && by.shifted.samples === 60 && by.shifted.reasons.includes('sample-outliers')
      && by.rare && by.rare.status === 'insufficient' && by.rare.available === false && by.rare.reason === 'insufficient-stratum-samples' && by.rare.samples === 3
      && st.alarmStrata.join(',') === 'shifted' && st.insufficientStrata.join(',') === 'rare'
      && st.overall && st.overall.available === true && st.overall.alarm === true && st.overall.status === 'ood'
      && st.reasons.some((r) => r.startsWith('shifted:')) && st.reasons.some((r) => r.startsWith('overall:'))
      && unknown.available === true && unknown.strata.length === 1 && unknown.strata[0].stratum === 'unknown' && unknown.strata[0].samples === 25
      && metaKey.available === true && metaKey.strata.map((s) => s.stratum).join(',') === 'lab,office'
      && evaluateOodStratified(strata, null, { strataKey: 'device' }).available === false
      && evaluateOodStratified(genSamples(1, 3), m, { strataKey: 'device' }).available === false;
    if (!ok) throw new Error(JSON.stringify({ st: { schema: st.schema, status: st.status, alarm: st.alarm, alarmStrata: st.alarmStrata, insuf: st.insufficientStrata, strata: st.strata }, unknown: unknown.strata, meta: metaKey.strata }));
    check('分层告警：clean 层 in-distribution、shifted 层 ood、rare 层(3<10) insufficient/available:false；alarmStrata=[shifted]、insufficientStrata=[rare]、overall alarm=true；分层结果确定性；缺失分层键归 unknown；sample.meta[key] 可取；无模型/样本不足 available:false', true);
  } catch (err) {
    check('分层告警', false, String(err.message || err));
  }

  // 6) combineOodAndDrift（含真实 calibration-drift 导出形状）
  try {
    const m = fitOodReference(REF);
    const evClean = evaluateOod(CUR_IID, m, { bootstrap: 100, permutations: 80 });
    const evOod = evaluateOod(CUR_SHIFT, m, { bootstrap: 100, permutations: 80 });
    const driftClean = { warnings: [], summary: { simulatedWarningCount: 0 } };
    const driftAlarm = { warnings: [{ t: 10, ratio: 1.8 }], summary: { simulatedWarningCount: 2 } };
    const c1 = combineOodAndDrift(evClean, driftClean);
    const c2 = combineOodAndDrift(evClean, driftAlarm);
    const c3 = combineOodAndDrift(evOod, driftClean);
    const c4 = combineOodAndDrift(null, driftAlarm);
    const c5 = combineOodAndDrift(null, null);
    const driftPack = buildCalibrationDriftExport(Array.from({ length: 16 }, (_, i) => ({ t: i * 2, ratio: i < 10 ? 1.9 : 0.8 })), []);
    const c6 = combineOodAndDrift(evClean, driftPack);
    const expectedDriftAlarm = ((driftPack.warnings || []).length > 0) || (Number(driftPack.summary?.simulatedWarningCount) || 0) > 0;
    const ok = c1.available && c1.oodAlarm === false && c1.driftAlarm === false && c1.combinedAlarm === false && c1.reasons.length === 0
      && c2.available && c2.oodAlarm === false && c2.driftAlarm === true && c2.combinedAlarm === true && c2.reasons.includes('calibration-drift-alarm')
      && c2.drift.recordedWarnings === 1 && c2.drift.simulatedWarnings === 2
      && c3.available && c3.oodAlarm === true && c3.driftAlarm === false && c3.combinedAlarm === true && c3.reasons.includes('ood-alarm')
      && c3.ood.outlierFraction > 0.5 && c3.ood.energyP <= 0.05
      && c4.available && c4.oodAlarm === false && c4.driftAlarm === true && c4.combinedAlarm === true && c4.ood === null && c4.drift.recordedWarnings === 1
      && c5.available === false && c5.reason === 'no-inputs' && c5.combinedAlarm === false && c5.ood === null && c5.drift === null
      && c6.available && c6.driftAlarm === expectedDriftAlarm && c6.combinedAlarm === (evClean.alarm || expectedDriftAlarm)
      && c6.schema === 'microx-ood-drift-combined' && c6.noAccuracyClaim === true && !hasBadNum(JSON.stringify(c6));
    if (!ok) throw new Error(JSON.stringify({ c1: c1.combinedAlarm, c2: [c2.combinedAlarm, c2.reasons, c2.drift], c3: [c3.combinedAlarm, c3.reasons, c3.ood], c4: [c4.combinedAlarm, c4.reasons], c5: [c5.available, c5.reason], c6: [c6.driftAlarm, expectedDriftAlarm], driftPackSummary: driftPack.summary }));
    check('combineOodAndDrift：OOD/漂移单独与联合告警（oodAlarm/driftAlarm/combinedAlarm/reasons/摘要）；只有漂移或只有 OOD 均可合并；双 null → available:false no-inputs；与真实 buildCalibrationDriftExport 输出形状兼容', true);
  } catch (err) {
    check('combineOodAndDrift', false, String(err.message || err));
  }

  // 7) CLI
  try {
    const fRef = writeJson('ref.json', REF);
    const fRefObj = writeJson('ref-obj.json', { samples: REF });
    const fIid = writeJson('cur_iid.json', CUR_IID);
    const fShift = writeJson('cur_shift.json', CUR_SHIFT);
    const strata = [
      ...genSamples(707, 60, { extra: () => ({ device: 'clean' }) }),
      ...genSamples(808, 60, { shift: 4, extra: () => ({ device: 'shifted' }) }),
      ...genSamples(909, 3, { extra: () => ({ device: 'rare' }) }),
    ];
    const fStrata = writeJson('cur_strata.json', strata);
    const fSmall = writeJson('ref_small.json', genSamples(1, 5));
    const fDriftClean = writeJson('drift_clean.json', { warnings: [], summary: { simulatedWarningCount: 0 } });
    const fDriftAlarm = writeJson('drift_alarm.json', { warnings: [{ t: 12, ratio: 1.9 }], summary: { simulatedWarningCount: 3 } });
    const out = path.join(tmp, 'ood-out.json');
    const rShift = run([fRefObj, fShift, '--out', out]);
    const dShift = rShift.status === 0 ? JSON.parse(rShift.stdout) : null;
    const outSame = rShift.status === 0 && JSON.stringify(JSON.parse(fs.readFileSync(out, 'utf8'))) === JSON.stringify(dShift);
    const rIid = run([fRef, fIid]);
    const dIid = rIid.status === 0 ? JSON.parse(rIid.stdout) : null;
    const rStrata = run([fRef, fStrata, '--strata-key', 'device']);
    const dStrata = rStrata.status === 0 ? JSON.parse(rStrata.stdout) : null;
    const rDrift = run([fRef, fIid, '--drift', fDriftAlarm]);
    const dDrift = rDrift.status === 0 ? JSON.parse(rDrift.stdout) : null;
    const rDriftClean = run([fRef, fShift, '--drift', fDriftClean]);
    const dDriftClean = rDriftClean.status === 0 ? JSON.parse(rDriftClean.stdout) : null;
    const rFeat = run([fRef, fIid, '--features', 'F1,F2,F3', '--alpha', '0.01', '--bootstrap', '50', '--permutations', '50', '--seed', '7']);
    const dFeat = rFeat.status === 0 ? JSON.parse(rFeat.stdout) : null;
    const rSmall = run([fSmall, fIid, '--out', path.join(tmp, 'small-out.json')]);
    const dSmall = rSmall.status === 0 ? JSON.parse(rSmall.stdout) : null;
    const bad = [];
    const expect2 = (label, args, re) => { const r = run(args); if (r.status !== 2 || (re && !re.test(r.stderr || ''))) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 120) }); };
    expect2('无参数', []);
    expect2('一个位置参数', [fRef]);
    expect2('三个位置参数', [fRef, fIid, fShift]);
    expect2('未知参数', [fRef, fIid, '--bogus'], /未知参数/);
    expect2('--out 缺值', [fRef, fIid, '--out']);
    expect2('--features 单特征', [fRef, fIid, '--features', 'F1'], /--features/);
    expect2('--alpha 0', [fRef, fIid, '--alpha', '0'], /--alpha/);
    expect2('--alpha 0.6', [fRef, fIid, '--alpha', '0.6'], /--alpha/);
    expect2('--alpha abc', [fRef, fIid, '--alpha', 'abc'], /--alpha/);
    expect2('--bootstrap 5', [fRef, fIid, '--bootstrap', '5'], /--bootstrap/);
    expect2('--bootstrap 6000', [fRef, fIid, '--bootstrap', '6000'], /--bootstrap/);
    expect2('--permutations 10', [fRef, fIid, '--permutations', '10'], /--permutations/);
    expect2('--permutations 6000', [fRef, fIid, '--permutations', '6000'], /--permutations/);
    expect2('--seed 负', [fRef, fIid, '--seed', '-1'], /--seed/);
    expect2('--seed 小数', [fRef, fIid, '--seed', '1.5'], /--seed/);
    expect2('参考文件不存在', [path.join(tmp, 'nope.json'), fIid], /无法读取参考样本/);
    const badJson = path.join(tmp, 'bad.json'); fs.writeFileSync(badJson, '{oops', 'utf8');
    expect2('非法 JSON', [badJson, fIid], /不是有效 JSON/);
    expect2('非样本对象', [writeJson('obj.json', { foo: 1 }), fIid], /需要样本数组/);
    expect2('空样本', [writeJson('empty.json', []), fIid], /样本为空/);
    expect2('drift 非法 JSON', [fRef, fIid, '--drift', badJson], /不是有效 JSON/);
    expect2('drift 非对象', [fRef, fIid, '--drift', writeJson('drift-arr.json', [])], /必须是 JSON 对象/);
    const rHelp = run(['--help']);
    const okHelp = rHelp.status === 0 && ['--out', '--strata-key', '--features', '--alpha', '--bootstrap', '--permutations', '--seed', '--drift', '退出码'].every((k) => rHelp.stdout.includes(k));
    const ok = rShift.status === 0 && dShift && dShift.schema === 'microx-ood-evaluation' && dShift.available === true && dShift.status === 'ood' && dShift.alarm === true
      && dShift.source.reference.samples === 200 && dShift.source.current.samples === 80 && dShift.source.reference.file === 'ref-obj.json'
      && Array.isArray(dShift.model.features) && dShift.model.features.join(',') === 'F1,F2,F3,F4,F5' && dShift.model.available === true
      && outSame && !hasBadNum(rShift.stdout)
      && /OOD 评估（ood，alarm=YES）/.test(rShift.stderr) && /不代表真实准确率/.test(rShift.stderr)
      && rIid.status === 0 && dIid && dIid.status === 'in-distribution' && dIid.alarm === false && dIid.reasons.length === 0
      && rStrata.status === 0 && dStrata && dStrata.schema === 'microx-ood-stratified' && dStrata.alarm === true && dStrata.alarmStrata.join(',') === 'shifted' && dStrata.insufficientStrata.join(',') === 'rare'
      && rDrift.status === 0 && dDrift && dDrift.combined && dDrift.combined.available === true && dDrift.combined.oodAlarm === false && dDrift.combined.driftAlarm === true && dDrift.combined.combinedAlarm === true
      && dDrift.source.drift === 'drift_alarm.json' && /联合告警=YES/.test(rDrift.stderr)
      && rDriftClean.status === 0 && dDriftClean && dDriftClean.combined && dDriftClean.combined.oodAlarm === true && dDriftClean.combined.driftAlarm === false && dDriftClean.combined.combinedAlarm === true
      && rFeat.status === 0 && dFeat && dFeat.features.join(',') === 'F1,F2,F3' && dFeat.alpha === 0.01 && dFeat.threshold.bootstrap === 50 && dFeat.threshold.seed === 7 && dFeat.energy.permutations === 50
      && dFeat.source.options.alpha === 0.01 && dFeat.source.options.bootstrap === 50 && dFeat.source.options.permutations === 50 && dFeat.source.options.seed === 7
      && rSmall.status === 0 && dSmall && dSmall.available === false && dSmall.reason === 'insufficient-reference-samples' && dSmall.status === 'unavailable' && dSmall.alarm === false
      && /OOD 评估不可用（insufficient-reference-samples）/.test(rSmall.stderr)
      && bad.length === 0 && okHelp;
    if (!ok) throw new Error(JSON.stringify({ shift: [rShift.status, dShift && { schema: dShift.schema, status: dShift.status, alarm: dShift.alarm, src: dShift.source, model: dShift.model }], iid: [rIid.status, dIid && { status: dIid.status, alarm: dIid.alarm, reasons: dIid.reasons }], strata: [rStrata.status, dStrata && { schema: dStrata.schema, alarm: dStrata.alarm, alarmStrata: dStrata.alarmStrata }], drift: [rDrift.status, dDrift && dDrift.combined], driftClean: [rDriftClean.status, dDriftClean && dDriftClean.combined], feat: [rFeat.status, dFeat && { f: dFeat.features, a: dFeat.alpha, th: dFeat.threshold, e: dFeat.energy }], small: [rSmall.status, dSmall && { av: dSmall.available, r: dSmall.reason }], bad, okHelp }));
    check('CLI ood_eval：偏移/内点评估、--out 与 stdout 一致、source/model 摘要、stderr 摘要；--strata-key 分层；--drift 与漂移联合告警（OOD 与漂移各单独触发）；--features/--alpha/--bootstrap/--permutations/--seed 生效并回显；小参考 exit 0 且 available:false/status unavailable/明确不可用提示；22 类非法参数/文件/JSON/样本/drift 退出 2；--help 退出 0', true);
  } catch (err) {
    check('CLI ood_eval', false, String(err.message || err));
  }

  // 8) 接线静态契约
  try {
    const idx = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'index.js'), 'utf8');
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const script = fs.readFileSync(SCRIPT, 'utf8');
    const ok = idx.includes("from './ood.js'") && ['OOD_DEFAULTS', 'fitOodReference', 'bootstrapOodThreshold', 'evaluateOod', 'evaluateOodStratified', 'combineOodAndDrift'].every((k) => idx.includes(k))
      && sw.includes("./assets/js/ood.js")
      && script.includes("from '../assets/js/ood.js'") && script.includes("'--strata-key'") && script.includes("'--drift'") && script.includes('combineOodAndDrift')
      && /microx-ood-(evaluation|stratified)/.test(script);
    if (!ok) throw new Error(JSON.stringify({ idx: idx.includes('ood.js'), sw: sw.includes('ood.js'), script: script.includes("'--strata-key'") }));
    check('接线静态契约：index.js 导出 ood 6 符号、sw.js 预缓存 ood.js、ood_eval.mjs 导入并使用 OOD 函数与 --strata-key/--drift', true);
  } catch (err) {
    check('接线静态契约', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== OOD / 分布漂移检测回归（候选批次 91） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
