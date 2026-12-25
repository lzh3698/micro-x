/**
 * emotion-validation.js — EXT-B-04：情绪模型/指标验证分析（纯函数，无 DOM/外部依赖）
 *
 * 输入为结构化研究记录（每个受试者在 occasion 1/2 的 measures 数值，如 stress/joy/...），
 * 提供两层描述性统计：
 *  1) 重测信度（test-retest）：同一受试者两次 occasion 的配对，按 measure 计算
 *     nPairs、ICC(2,1)、Pearson r、MAE、bias，并按 minPairs / minIcc / maxMae 标记
 *     adequate / low-test-retest / insufficient-pairs；
 *  2) 已知组对比（known-groups）：按 group 汇总所选 occasion 的均值/标准差，并给出
 *     两两组的均值差与 Cohen's d；小样本组（n<minGroupN）标记 smallSample 且不标大效应。
 * 仅作研究流程/描述性统计工具，不计算 p 值、不构成诊断/测谎/准确率宣称；真实结论仍需
 * 预注册的刺激—反应实验、伦理审批与冻结测试集（EXT-B-04 / ACC-02）。
 */
import { icc21, pearsonR } from './au-validation.js';

export const EMOTION_VALIDATION_DEFAULTS = Object.freeze({
  occasions: Object.freeze([1, 2]),
  minPairs: 10,
  minGroupN: 5,
  minIcc: 0.5,
  maxMae: 0.15,
  knownGroupOccasion: 1,
});

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const variance = (arr) => {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1);
};
const sd = (arr) => Math.sqrt(variance(arr));

function normalizeRecords(records) {
  const collected = new Map(); // key subject|occasion -> { subject, occasion, group, measures sums/counts }
  const dupKeys = new Set();
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || rec.subject == null) continue;
    const subject = String(rec.subject);
    const occasion = Number(rec.occasion);
    if (!Number.isFinite(occasion)) continue;
    const measures = rec.measures && typeof rec.measures === 'object' && !Array.isArray(rec.measures) ? rec.measures : null;
    if (!measures) continue;
    const key = `${subject}|${occasion}`;
    let entry = collected.get(key);
    if (entry) dupKeys.add(key);
    if (!entry) {
      entry = { subject, occasion, group: rec.group != null ? String(rec.group) : null, values: {} };
      collected.set(key, entry);
    } else if (!entry.group && rec.group != null) {
      entry.group = String(rec.group);
    }
    for (const [name, raw] of Object.entries(measures)) {
      const v = Number(raw);
      if (!Number.isFinite(v)) continue;
      if (!entry.values[name]) entry.values[name] = { sum: 0, count: 0 };
      entry.values[name].sum += v;
      entry.values[name].count += 1;
    }
  }
  const rows = [];
  for (const entry of collected.values()) {
    const values = {};
    for (const [name, agg] of Object.entries(entry.values)) {
      if (agg.count > 0) values[name] = agg.sum / agg.count;
    }
    if (Object.keys(values).length) rows.push({ subject: entry.subject, occasion: entry.occasion, group: entry.group, values });
  }
  rows.sort((a, b) => a.subject.localeCompare(b.subject) || a.occasion - b.occasion);
  return { rows, duplicates: [...dupKeys].sort() };
}

/**
 * @param {Array<{subject:string|number, occasion:number, group?:string, measures?:Object<string,number>}>} records
 * @param {{occasions?:number[], minPairs?:number, minGroupN?:number, minIcc?:number, maxMae?:number, knownGroupOccasion?:number}} [opts]
 */
export function analyzeEmotionValidation(records, opts = {}) {
  const occasions = Array.isArray(opts.occasions) && opts.occasions.length >= 2
    ? opts.occasions.slice(0, 2).map(Number).filter(Number.isFinite)
    : [...EMOTION_VALIDATION_DEFAULTS.occasions];
  const [occA, occB] = occasions.length >= 2 ? occasions : [...EMOTION_VALIDATION_DEFAULTS.occasions];
  const minPairs = Math.max(1, Math.floor(Number(opts.minPairs) || EMOTION_VALIDATION_DEFAULTS.minPairs));
  const minGroupN = Math.max(1, Math.floor(Number(opts.minGroupN) || EMOTION_VALIDATION_DEFAULTS.minGroupN));
  const minIcc = Number.isFinite(Number(opts.minIcc)) ? Number(opts.minIcc) : EMOTION_VALIDATION_DEFAULTS.minIcc;
  const maxMae = Number.isFinite(Number(opts.maxMae)) ? Number(opts.maxMae) : EMOTION_VALIDATION_DEFAULTS.maxMae;
  const knownGroupOccasion = Number.isFinite(Number(opts.knownGroupOccasion))
    ? Number(opts.knownGroupOccasion)
    : EMOTION_VALIDATION_DEFAULTS.knownGroupOccasion;

  const { rows, duplicates } = normalizeRecords(records);
  const subjects = [...new Set(rows.map((r) => r.subject))].sort();
  const measureSet = new Set();
  for (const r of rows) for (const k of Object.keys(r.values)) measureSet.add(k);
  const measures = [...measureSet].sort();
  const availableOccasions = [...new Set(rows.map((r) => r.occasion))].sort((a, b) => a - b);
  const warnings = [];
  if (duplicates.length) {
    warnings.push({ type: 'duplicate-participant-occasion', count: duplicates.length, keys: duplicates, message: `${duplicates.length} 个 (受试者, occasion) 组合存在重复记录，已按均值合并` });
  }

  // 1) Test-retest（同一受试者 occA/occB 配对）
  const bySubjectOcc = new Map();
  for (const r of rows) bySubjectOcc.set(`${r.subject}|${r.occasion}`, r);
  const testRetestByMeasure = {};
  const trCounts = { adequate: 0, low: 0, insufficient: 0 };
  for (const measure of measures) {
    const pairs = [];
    for (const subject of subjects) {
      const a = bySubjectOcc.get(`${subject}|${occA}`);
      const b = bySubjectOcc.get(`${subject}|${occB}`);
      const va = a?.values?.[measure];
      const vb = b?.values?.[measure];
      if (Number.isFinite(va) && Number.isFinite(vb)) pairs.push([va, vb]);
    }
    const xs = pairs.map((p) => p[0]);
    const ys = pairs.map((p) => p[1]);
    const icc = icc21(pairs);
    const r = pairs.length >= 2 ? pearsonR(xs, ys) : 0;
    let mae = 0, bias = 0;
    for (const [x, y] of pairs) { mae += Math.abs(y - x); bias += y - x; }
    mae = pairs.length ? mae / pairs.length : 0;
    bias = pairs.length ? bias / pairs.length : 0;
    const reasons = [];
    let status;
    if (pairs.length < minPairs) {
      status = 'insufficient-pairs';
      reasons.push(`nPairs<${minPairs}`);
      trCounts.insufficient += 1;
    } else if (!Number.isFinite(icc) || icc < minIcc || mae > maxMae) {
      status = 'low-test-retest';
      if (!Number.isFinite(icc) || icc < minIcc) reasons.push(`icc21<${minIcc}`);
      if (mae > maxMae) reasons.push(`mae>${maxMae}`);
      trCounts.low += 1;
    } else {
      status = 'adequate';
      trCounts.adequate += 1;
    }
    testRetestByMeasure[measure] = {
      nPairs: pairs.length,
      icc21: icc == null ? null : round(icc),
      pearsonR: round(r),
      mae: round(mae),
      bias: round(bias),
      meanOccasionA: round(mean(xs)),
      meanOccasionB: round(mean(ys)),
      status,
      reasons,
    };
    if (status !== 'adequate') {
      warnings.push({ type: 'test-retest', measure, status, nPairs: pairs.length, reasons, message: `${measure} 重测信度 ${status}${reasons.length ? `（${reasons.join('，')}）` : ''}` });
    }
  }

  // 2) 已知组对比（occasions 中指定 occasion 的横断面）
  const occRows = rows.filter((r) => r.occasion === knownGroupOccasion);
  const groupsAvailable = [...new Set(occRows.map((r) => r.group).filter((g) => g != null && g !== ''))].sort();
  const knownGroupsByMeasure = {};
  let comparisonCount = 0, smallSampleCount = 0, largeEffectCount = 0;
  for (const measure of measures) {
    const groupMap = {};
    for (const group of groupsAvailable) {
      const vals = occRows.filter((r) => r.group === group && Number.isFinite(r.values[measure])).map((r) => r.values[measure]);
      if (!vals.length) continue;
      groupMap[group] = { n: vals.length, mean: round(mean(vals)), sd: round(sd(vals)), min: round(Math.min(...vals)), max: round(Math.max(...vals)) };
    }
    const groupNames = Object.keys(groupMap).sort();
    const comparisons = [];
    for (let i = 0; i < groupNames.length; i++) {
      for (let j = i + 1; j < groupNames.length; j++) {
        const ga = groupNames[i], gb = groupNames[j];
        const va = occRows.filter((r) => r.group === ga && Number.isFinite(r.values[measure])).map((r) => r.values[measure]);
        const vb = occRows.filter((r) => r.group === gb && Number.isFinite(r.values[measure])).map((r) => r.values[measure]);
        if (va.length < 2 || vb.length < 2) continue;
        const diff = mean(vb) - mean(va);
        const pooledVar = ((va.length - 1) * variance(va) + (vb.length - 1) * variance(vb)) / (va.length + vb.length - 2);
        const pooledSd = Math.sqrt(pooledVar);
        const d = pooledSd > 0 ? diff / pooledSd : null;
        const smallSample = va.length < minGroupN || vb.length < minGroupN;
        const observedLargeEffect = !smallSample && d != null && Math.abs(d) >= 0.5;
        if (smallSample) {
          smallSampleCount += 1;
          warnings.push({ type: 'known-group-small-sample', measure, groupA: ga, groupB: gb, nA: va.length, nB: vb.length, minGroupN, message: `${measure} ${ga} (n=${va.length}) vs ${gb} (n=${vb.length}) 存在小样本组（<${minGroupN}），仅描述不推断` });
        }
        if (observedLargeEffect) largeEffectCount += 1;
        comparisonCount += 1;
        comparisons.push({
          groupA: ga, groupB: gb, nA: va.length, nB: vb.length,
          meanA: round(mean(va)), meanB: round(mean(vb)), meanDiff: round(diff),
          cohenD: d == null ? null : round(d),
          smallSample, observedLargeEffect,
        });
      }
    }
    knownGroupsByMeasure[measure] = { groups: groupMap, comparisons };
  }
  if (!groupsAvailable.length) {
    warnings.push({ type: 'no-known-groups', message: '未提供 group 字段：无法进行已知组对比' });
  }

  return {
    schema: 'microx-emotion-validation',
    version: 1,
    generatedAt: opts.generatedAt || new Date().toISOString(),
    subjects: subjects.length,
    records: rows.length,
    occasions: availableOccasions,
    measures,
    testRetest: {
      occasions: [occA, occB],
      minPairs, minIcc, maxMae,
      byMeasure: testRetestByMeasure,
      counts: trCounts,
    },
    knownGroups: {
      occasion: knownGroupOccasion,
      minGroupN,
      available: groupsAvailable.length > 0,
      groups: groupsAvailable,
      byMeasure: knownGroupsByMeasure,
      counts: { comparisons: comparisonCount, smallSampleComparisons: smallSampleCount, observedLargeEffects: largeEffectCount },
    },
    warnings,
    warningCount: warnings.length,
    noAccuracyClaim: true,
    caveat: '本报告仅为重测信度与已知组对比的描述性统计工具，不是情绪识别准确率、心理诊断或测谎结论；未计算 p 值，小样本/多重比较下不得据此下结论；真实验证需预注册研究、伦理审批与冻结测试集（EXT-B-04 / ACC-02）。',
  };
}
