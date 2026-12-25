/**
 * fairness-ui.js — EXT-B-06 公平性审计的浏览器展示层（纯函数，无 DOM 访问）
 *
 * 输入为 scripts/subject_eval.mjs 输出的外层报告（含 fairness 字段）或 microx-fairness-report 本身；
 * 输出带明确“仅描述性、不得宣称无偏/通用”提示的 HTML 片段（所有动态文本经过转义），
 * 由 main.js 在帮助面板 #fairnessView 中渲染，语言切换时重绘。
 */
import { FAIRNESS_DIMENSIONS } from './fairness.js';
import { trIn } from './i18n.js';

export class FairnessReportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FairnessReportError';
  }
}

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const numText = (v) => (Number.isFinite(Number(v)) ? String(Number(v)) : '—');
const intText = (v) => (Number.isFinite(Number(v)) ? String(Math.round(Number(v))) : '0');

function extractReport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new FairnessReportError('fairness report must be an object');
  }
  const inner = input.fairness && typeof input.fairness === 'object' && !Array.isArray(input.fairness)
    ? input.fairness
    : input;
  if (!inner || typeof inner !== 'object' || inner.schema !== 'microx-fairness-report'
    || !inner.dimensions || typeof inner.dimensions !== 'object' || Array.isArray(inner.dimensions)) {
    throw new FairnessReportError('missing microx-fairness-report schema or dimensions');
  }
  return inner;
}

/** 校验并归一化公平性报告（兼容 subject_eval 外层报告与独立 fairness 对象） */
export function normalizeFairnessReport(input) {
  const raw = extractReport(input);
  const baseCounts = { smallSample: 0, missingMetadata: 0, observedGap: 0, insufficientGroups: 0, noMetadata: 0 };
  const counts = { ...baseCounts };
  if (raw.counts && typeof raw.counts === 'object' && !Array.isArray(raw.counts)) {
    for (const k of Object.keys(baseCounts)) {
      const n = Number(raw.counts[k]);
      counts[k] = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    }
  }
  const warnings = Array.isArray(raw.warnings) ? raw.warnings.filter((w) => w && typeof w === 'object') : [];
  const warningCount = Number.isFinite(Number(raw.warningCount)) ? Math.max(0, Math.floor(Number(raw.warningCount))) : warnings.length;
  return {
    ...raw,
    available: !!raw.available,
    counts,
    warnings,
    warningCount,
    totalSubjects: Number.isFinite(Number(raw.totalSubjects)) ? Math.max(0, Math.floor(Number(raw.totalSubjects))) : 0,
    subjectsWithMeta: Number.isFinite(Number(raw.subjectsWithMeta)) ? Math.max(0, Math.floor(Number(raw.subjectsWithMeta))) : 0,
    minGroupSize: Number.isFinite(Number(raw.minGroupSize)) ? Math.max(1, Number(raw.minGroupSize)) : 5,
    f1GapThreshold: Number.isFinite(Number(raw.f1GapThreshold)) ? Math.max(0, Number(raw.f1GapThreshold)) : 0.1,
    dimensionsEvaluated: Array.isArray(raw.dimensionsEvaluated) ? raw.dimensionsEvaluated.map(String) : Object.keys(raw.dimensions),
  };
}

function dimLabelOf(key, lang, report) {
  const fromReport = report?.dimensions?.[key];
  const def = FAIRNESS_DIMENSIONS.find((d) => d.key === key);
  if (lang === 'en') return fromReport?.labelEn || def?.labelEn || key;
  return fromReport?.label || def?.label || key;
}

function warningTypeLabel(type, lang) {
  return trIn(lang, `fairness.warningType.${type}`, {}, type);
}

/** 结构化警告转为当前语言文本（避免直接展示仅中文的 message） */
export function fairnessWarningText(w, lang = 'zh', report = null) {
  const t = (k, vars, f) => trIn(lang, k, vars, f);
  const dim = dimLabelOf(w.dimension, lang, report);
  switch (w.type) {
    case 'no-metadata':
      return t('fairness.warn.noMetadata', {}, '未提供可用的 subjectMeta：无法进行公平性分层，不能宣称无偏或通用。');
    case 'small-sample':
      return t('fairness.warn.smallSample', {
        dim, value: w.value, subjects: intText(w.subjects), min: numText(w.minGroupSize ?? report?.minGroupSize),
      }, `${dim}=${w.value} 仅 ${w.subjects} 名受试者：样本不足`);
    case 'missing-metadata': {
      const list = Array.isArray(w.subjectIds) ? w.subjectIds.map(String) : [];
      const ids = list.length > 8 ? `${list.slice(0, 8).join(', ')} … (+${list.length - 8})` : list.join(', ');
      return t('fairness.warn.missingMetadata', { n: intText(w.subjects ?? list.length), dim, ids }, `${w.subjects} 名受试者缺少 ${dim} 元数据`);
    }
    case 'insufficient-groups':
      return t('fairness.warn.insufficientGroups', { dim, min: numText(w.minGroupSize ?? report?.minGroupSize) }, `${dim} 可比较分组不足 2 组`);
    case 'observed-gap':
      return t('fairness.warn.observedGap', {
        dim, gap: numText(w.gap), worst: w.worstGroup, worstF1: numText(w.worstF1),
        best: w.bestGroup, bestF1: numText(w.bestF1), threshold: numText(w.threshold ?? report?.f1GapThreshold),
      }, `${dim} 组间 F1 差距 ${w.gap}（描述性观察，非统计显著）`);
    default:
      return String(w.message || w.type || '');
  }
}

/** 生成用于渲染/测试的视图模型（全部文本按指定语言输出，不修改全局语言） */
export function fairnessReportModel(input, lang = 'zh') {
  const report = normalizeFairnessReport(input);
  const t = (k, vars, f) => trIn(lang, k, vars, f);
  const counts = report.counts;
  const gapCount = counts.observedGap;
  const level = !report.available ? 'caution' : (gapCount > 0 ? 'gap' : (report.warningCount > 0 ? 'caution' : 'ok'));
  const bannerText = !report.available
    ? t('fairness.notAvailable', {}, '该报告未包含可用的分层元数据，无法进行公平性分层。')
    : (level === 'gap'
      ? t('fairness.banner.gap', { n: gapCount, threshold: numText(report.f1GapThreshold) }, `描述性警告：${gapCount} 个维度存在组间差距`)
      : (level === 'caution'
        ? t('fairness.banner.caution', { n: report.warningCount }, `当前有 ${report.warningCount} 条公平性提示`)
        : t('fairness.banner.ok', { n: report.warningCount }, '未触发组间差距警告；仍属描述性统计')));

  const warnings = report.warnings.map((w) => ({
    type: String(w.type || 'unknown'),
    dimension: w.dimension || null,
    typeLabel: warningTypeLabel(w.type, lang),
    text: fairnessWarningText(w, lang, report),
  }));

  const dimensions = Object.entries(report.dimensions)
    .filter(([, d]) => d && typeof d === 'object')
    .map(([key, d]) => {
      const label = dimLabelOf(key, lang, report);
      const groups = Object.entries(d.groups && typeof d.groups === 'object' ? d.groups : {})
        .map(([value, g]) => ({
          value,
          subjects: Number(g?.subjects) || 0,
          TP: Number(g?.TP) || 0, FP: Number(g?.FP) || 0, FN: Number(g?.FN) || 0,
          precision: Number(g?.precision) || 0, recall: Number(g?.recall) || 0, f1: Number(g?.f1) || 0,
          macroF1: Number(g?.macroF1) || 0, worstSubjectF1: Number(g?.worstSubjectF1) || 0,
          falseAlarmsPerMinute: Number(g?.falseAlarmsPerMinute) || 0, avgLatencyMs: Number(g?.avgLatencyMs) || 0,
          smallSample: !!g?.smallSample,
        }))
        .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
      const adequateGroups = Array.isArray(d.adequateGroups) ? d.adequateGroups.map(String) : [];
      const comparable = !!d.comparable;
      const minGroupSize = Number.isFinite(Number(d.minGroupSize)) ? Number(d.minGroupSize) : report.minGroupSize;
      const f1GapThreshold = Number.isFinite(Number(d.f1GapThreshold)) ? Number(d.f1GapThreshold) : report.f1GapThreshold;
      const summaryText = comparable
        ? t('fairness.dim.comparable', {
          groups: adequateGroups.length || groups.filter((g) => !g.smallSample).length,
          gap: numText(d.maxF1Gap), threshold: numText(f1GapThreshold), flag: !!d.gapFlag,
        }, `可比较分组：最大 F1 差距 ${d.maxF1Gap}`)
        : t('fairness.dim.incomparable', { minGroup: numText(minGroupSize), groups: groups.length }, `满足最小样本量的分组不足 2 组`);
      const rawInf = d.inference && typeof d.inference === 'object' && !Array.isArray(d.inference) ? d.inference : null;
      let inference = null;
      if (rawInf && rawInf.performed) {
        const ciGroups = Object.entries(rawInf.groups && typeof rawInf.groups === 'object' && !Array.isArray(rawInf.groups) ? rawInf.groups : {})
          .filter(([, g]) => g && typeof g === 'object')
          .map(([value, g]) => ({
            value,
            subjects: Number(g.subjects) || 0,
            f1: Number.isFinite(Number(g.observedF1)) ? Number(g.observedF1) : (Number(g.f1) || 0),
            ciLow: g.ciLow == null || !Number.isFinite(Number(g.ciLow)) ? null : Number(g.ciLow),
            ciHigh: g.ciHigh == null || !Number.isFinite(Number(g.ciHigh)) ? null : Number(g.ciHigh),
            insufficientData: !!g.insufficientData,
          }))
          .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
        const rawPair = rawInf.pair && typeof rawInf.pair === 'object' && !Array.isArray(rawInf.pair) ? rawInf.pair : null;
        const p = rawPair ? {
          worstGroup: String(rawPair.worstGroup ?? ''),
          bestGroup: String(rawPair.bestGroup ?? ''),
          worstF1: Number(rawPair.worstF1) || 0,
          bestF1: Number(rawPair.bestF1) || 0,
          observedGap: Number(rawPair.observedGap) || 0,
          pValue: rawPair.pValue == null || !Number.isFinite(Number(rawPair.pValue)) ? null : Number(rawPair.pValue),
          permutations: Number(rawPair.permutations ?? rawInf.permutations) || 0,
          alpha: Number(rawPair.alpha ?? rawInf.alpha) || 0.05,
        } : null;
        const alphaForCi = p && Number.isFinite(p.alpha) && p.alpha > 0 && p.alpha < 1 ? p.alpha : 0.05;
        const ciPercent = Number.isFinite(Number(rawInf.ciPercent)) ? Number(rawInf.ciPercent) : Math.round((1 - alphaForCi) * 100);
        const summaryText = p
          ? t('fairness.inference.summary', {
            worst: p.worstGroup, best: p.bestGroup, gap: numText(p.observedGap),
            p: p.pValue == null ? '—' : numText(p.pValue), permutations: intText(p.permutations),
            alpha: numText(p.alpha), bootstrap: intText(rawInf.bootstrap), ci: intText(ciPercent),
          }, `探索性推断：${p.worstGroup} vs ${p.bestGroup} 差距 ${p.observedGap}，置换检验 p = ${p.pValue}（未校正多重比较）`)
          : '';
        inference = {
          performed: true,
          ciGroups,
          pair: p,
          ciPercent,
          summaryText,
          caveat: t('fairness.inference.caveat', {}, '探索性统计推断仅用于提示复核方向：未做多重比较校正，小样本或合成数据下不等于确证性统计显著，不得据此宣称“无偏/通用”。'),
        };
      }
      return {
        key, label, groups, comparable, gapFlag: !!d.gapFlag,
        maxF1Gap: d.maxF1Gap, observedF1Gap: Number(d.observedF1Gap) || 0,
        minGroupSize, f1GapThreshold, summaryText,
        inference,
      };
    });

  const summaryText = t('fairness.summary', {
    total: report.totalSubjects, withMeta: report.subjectsWithMeta, dims: report.dimensionsEvaluated.length,
    minGroup: numText(report.minGroupSize), warnings: report.warningCount,
    small: counts.smallSample, missing: counts.missingMetadata, insufficient: counts.insufficientGroups, gap: gapCount,
  }, `受试者 ${report.totalSubjects} · 评估维度 ${report.dimensionsEvaluated.length} · 提示 ${report.warningCount} 条`);
  const caveat = t('fairness.caveat', {}, '仅基于现有 subjectMeta 的描述性统计，不得宣称通用或无偏。');

  return {
    available: report.available,
    level,
    bannerText,
    summaryText,
    caveat,
    counts,
    warningCount: report.warningCount,
    warnings,
    dimensions,
    report,
  };
}

/** 渲染公平性分层审计 HTML（所有动态字段转义；语言由 lang 参数决定） */
export function renderFairnessReportHTML(input, lang = 'zh') {
  const model = fairnessReportModel(input, lang);
  const t = (k, vars, f) => trIn(lang, k, vars, f);
  const warningItems = model.warnings.map((w) => `<li class="fairness-warning is-${escapeHtml(w.type)}" data-warning-type="${escapeHtml(w.type)}"${w.dimension ? ` data-dimension="${escapeHtml(w.dimension)}"` : ''}><b>${escapeHtml(w.typeLabel)}</b>: ${escapeHtml(w.text)}</li>`).join('');

  const dimSections = model.dimensions.map((dim) => {
    const rows = dim.groups.map((g) => `<tr data-fairness-group="${escapeHtml(g.value)}"${g.smallSample ? ' data-small-sample="1"' : ''}>`
      + `<td>${escapeHtml(g.value)}${g.smallSample ? ` <span class="fairness-tag">${escapeHtml(t('fairness.smallSampleTag', {}, '小样本'))}</span>` : ''}</td>`
      + `<td>${g.subjects}</td><td>${g.TP}/${g.FP}/${g.FN}</td>`
      + `<td>${numText(g.precision)}</td><td>${numText(g.recall)}</td><td>${numText(g.f1)}</td>`
      + `<td>${numText(g.falseAlarmsPerMinute)}</td><td>${numText(g.avgLatencyMs)}</td></tr>`).join('');
    const inf = dim.inference && dim.inference.performed ? dim.inference : null;
    const infRows = inf ? inf.ciGroups.map((g) => `<tr data-fairness-inference-group="${escapeHtml(g.value)}">`
      + `<td>${escapeHtml(g.value)}</td><td>${g.subjects}</td><td>${numText(g.f1)}</td>`
      + `<td>${g.ciLow == null || g.ciHigh == null ? '—' : `${numText(g.ciLow)}–${numText(g.ciHigh)}`}</td></tr>`).join('') : '';
    const infHtml = inf
      ? `<div class="fairness-inference" data-fairness-inference="1" data-fairness-inference-dim="${escapeHtml(dim.key)}" data-inference-p="${escapeHtml(inf.pair?.pValue == null ? '' : String(inf.pair.pValue))}">`
        + `<h5>${escapeHtml(t('fairness.inference.title', {}, '探索性统计推断（bootstrap 置信区间 / 置换检验）'))}</h5>`
        + (inf.summaryText ? `<p class="report-note fairness-inference-summary" data-fairness-inference-summary="1">${escapeHtml(inf.summaryText)}</p>` : '')
        + `<table class="report-table" data-fairness-inference-table="${escapeHtml(dim.key)}"><thead><tr>`
        + `<th>${escapeHtml(t('fairness.col.group', {}, '分组'))}</th><th>${escapeHtml(t('fairness.col.subjects', {}, '受试者'))}</th>`
        + `<th>${escapeHtml(t('fairness.col.f1', {}, 'F1'))}</th>`
        + `<th>${escapeHtml(t('fairness.inference.col.ci', { ci: intText(inf.ciPercent) }, `bootstrap ${inf.ciPercent}% CI`))}</th>`
        + `</tr></thead><tbody>${infRows}</tbody></table>`
        + `<p class="report-note fairness-inference-caveat" data-fairness-inference-caveat="1">${escapeHtml(inf.caveat)}</p></div>`
      : '';
    return `<div class="fairness-dim" data-fairness-dim="${escapeHtml(dim.key)}" data-gap-flag="${dim.gapFlag ? '1' : '0'}">`
      + `<h4>${escapeHtml(dim.label)}</h4>`
      + `<p class="report-note fairness-dim-note">${escapeHtml(dim.summaryText)}</p>`
      + `<table class="report-table" data-fairness-table="${escapeHtml(dim.key)}"><thead><tr>`
      + `<th>${escapeHtml(t('fairness.col.group', {}, '分组'))}</th><th>${escapeHtml(t('fairness.col.subjects', {}, '受试者'))}</th>`
      + `<th>${escapeHtml(t('fairness.col.tpFpFn', {}, 'TP/FP/FN'))}</th><th>${escapeHtml(t('fairness.col.precision', {}, '精确率'))}</th>`
      + `<th>${escapeHtml(t('fairness.col.recall', {}, '召回率'))}</th><th>${escapeHtml(t('fairness.col.f1', {}, 'F1'))}</th>`
      + `<th>${escapeHtml(t('fairness.col.far', {}, '误报/分钟'))}</th><th>${escapeHtml(t('fairness.col.latency', {}, '平均延迟(ms)'))}</th>`
      + `</tr></thead><tbody>${rows}</tbody></table>${infHtml}</div>`;
  }).join('');

  const warningsHtml = model.warnings.length
    ? `<div class="fairness-warnings-block"><h4>${escapeHtml(t('fairness.warningsTitle', { n: model.warnings.length }, `警告与限制（${model.warnings.length} 条）`))}</h4>`
      + `<ul class="fairness-warnings" data-fairness-warnings="${model.warnings.length}">${warningItems}</ul></div>`
    : '';
  const dimsHtml = model.available && model.dimensions.length
    ? `<h4>${escapeHtml(t('fairness.dimsTitle', {}, '分层指标表（micro 聚合）'))}</h4>${dimSections}`
    : '';
  const notAvail = !model.available
    ? `<p class="report-note fairness-not-available">${escapeHtml(t('fairness.notAvailable', {}, '该报告未包含可用的分层元数据。'))}</p>`
    : '';

  return `<div class="fairness-panel" data-fairness-report="1" data-banner-level="${model.level}" data-warning-count="${model.warningCount}">`
    + `<div class="fairness-banner is-${model.level}" data-fairness-banner="1">${escapeHtml(model.bannerText)}</div>`
    + `<p class="report-note fairness-summary" data-fairness-summary="1">${escapeHtml(model.summaryText)}</p>`
    + notAvail + warningsHtml + dimsHtml
    + `<p class="report-note fairness-caveat" data-fairness-caveat="1">${escapeHtml(model.caveat)}</p>`
    + '</div>';
}
