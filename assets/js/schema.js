/**
 * schema.js — 运行时 schema 校验（EXT-E-01 / EXT-F-02）
 * 用于校验导出的会话 JSON、备份文件与配置对象，失败时返回可读错误列表。
 * 数据格式版本：会话导出 version/exportVersion = 1；不兼容字段通过 migrate 补默认值。
 * 第二参数 lang='en' 时错误列表输出英文，默认 'zh' 保持既有中文文案。
 */
const msg = (lang, zh, en) => (lang === 'en' ? en : zh);

export function validateSessionExport(obj, lang = 'zh') {
  const errors = [];
  if (!obj || typeof obj !== 'object') return { ok: false, errors: [msg(lang, '不是对象', 'not an object')] };
  if (obj.app !== 'MICRO-X') errors.push(msg(lang, 'app 必须为 MICRO-X', 'app must be MICRO-X'));
  if (typeof obj.version !== 'string') errors.push(msg(lang, '缺少 version', 'missing version'));
  if (!obj.summary || typeof obj.summary !== 'object') errors.push(msg(lang, '缺少 summary', 'missing summary'));
  if (!Array.isArray(obj.events)) errors.push(msg(lang, 'events 必须为数组', 'events must be an array'));
  else {
    obj.events.forEach((e, i) => {
      if (!e || typeof e !== 'object') { errors.push(msg(lang, `events[${i}] 不是对象`, `events[${i}] must be an object`)); return; }
      if (typeof e.startSec !== 'number') errors.push(msg(lang, `events[${i}].startSec 应为数字`, `events[${i}].startSec must be a number`));
      if (typeof e.peak !== 'number') errors.push(msg(lang, `events[${i}].peak 应为数字`, `events[${i}].peak must be a number`));
      // EXT-A-01：多人脸事件归属字段（可选；单脸导出为 null 或缺省）
      if (e.faceId != null && (typeof e.faceId !== 'string' || !e.faceId)) errors.push(msg(lang, `events[${i}].faceId 应为非空字符串`, `events[${i}].faceId must be a non-empty string`));
      if (e.trackId != null && (typeof e.trackId !== 'string' || !e.trackId)) errors.push(msg(lang, `events[${i}].trackId 应为非空字符串`, `events[${i}].trackId must be a non-empty string`));
      // ACC-11 / EXT-B-05：置信度原始值与是否已校准（可选）
      if (e.confidenceRaw != null && !inUnit(e.confidenceRaw)) errors.push(msg(lang, `events[${i}].confidenceRaw 应为 0–1 的有限数字`, `events[${i}].confidenceRaw must be a finite number in 0–1`));
      if (e.confidenceCalibrated != null && typeof e.confidenceCalibrated !== 'boolean') errors.push(msg(lang, `events[${i}].confidenceCalibrated 应为布尔值`, `events[${i}].confidenceCalibrated must be a boolean`));
      // P0-2（F-03）：置信度校准语义（none=未校准启发式；synthetic=合成样例校准；real=非合成校准包）
      if (e.calibrationStatus != null && !['none', 'synthetic', 'real'].includes(e.calibrationStatus)) errors.push(msg(lang, `events[${i}].calibrationStatus 应为 none、synthetic 或 real`, `events[${i}].calibrationStatus must be none, synthetic or real`));
      if (e.confidenceSemantics != null && !['calibrated-probability', 'uncalibrated-heuristic'].includes(e.confidenceSemantics)) errors.push(msg(lang, `events[${i}].confidenceSemantics 应为 calibrated-probability 或 uncalibrated-heuristic`, `events[${i}].confidenceSemantics must be calibrated-probability or uncalibrated-heuristic`));
      // 批次 81：可选受控拒识决策（accept/abstain 或 null）与阈值（0–1 或 null）
      if (e.selectiveDecision != null && e.selectiveDecision !== 'accept' && e.selectiveDecision !== 'abstain') errors.push(msg(lang, `events[${i}].selectiveDecision 应为 accept、abstain 或 null`, `events[${i}].selectiveDecision must be accept, abstain or null`));
      if (e.selectiveThreshold != null && !inUnit(e.selectiveThreshold)) errors.push(msg(lang, `events[${i}].selectiveThreshold 应为 0–1 的有限数字或 null`, `events[${i}].selectiveThreshold must be a finite number in 0–1 or null`));
      // 批次 82：可选多源一致性字段（旧导出/旧会话可缺省或 null）
      if (e.consensus != null) {
        const c = e.consensus;
        if (typeof c !== 'object' || Array.isArray(c)) {
          errors.push(msg(lang, `events[${i}].consensus 应为对象或 null`, `events[${i}].consensus must be an object or null`));
        } else {
          if (!['agree', 'partial', 'conflict', 'insufficient'].includes(c.level)) errors.push(msg(lang, `events[${i}].consensus.level 应为 agree、partial、conflict 或 insufficient`, `events[${i}].consensus.level must be agree, partial, conflict or insufficient`));
          if (typeof c.needsReview !== 'boolean') errors.push(msg(lang, `events[${i}].consensus.needsReview 应为布尔值`, `events[${i}].consensus.needsReview must be a boolean`));
          if (typeof c.weakened !== 'boolean') errors.push(msg(lang, `events[${i}].consensus.weakened 应为布尔值`, `events[${i}].consensus.weakened must be a boolean`));
          if (c.suggestedDecision != null && c.suggestedDecision !== 'accept' && c.suggestedDecision !== 'abstain') errors.push(msg(lang, `events[${i}].consensus.suggestedDecision 应为 accept、abstain 或 null`, `events[${i}].consensus.suggestedDecision must be accept, abstain or null`));
          if (c.confidenceMultiplier != null && !inUnit(c.confidenceMultiplier)) errors.push(msg(lang, `events[${i}].consensus.confidenceMultiplier 应为 0–1 的有限数字或 null`, `events[${i}].consensus.confidenceMultiplier must be a finite number in 0–1 or null`));
          if (c.factors != null && (!Array.isArray(c.factors) || c.factors.some((f) => typeof f !== 'string' || !f))) errors.push(msg(lang, `events[${i}].consensus.factors 应为非空字符串数组`, `events[${i}].consensus.factors must be an array of non-empty strings`));
          if (c.supports != null && (!Array.isArray(c.supports) || c.supports.some((f) => typeof f !== 'string' || !f))) errors.push(msg(lang, `events[${i}].consensus.supports 应为非空字符串数组`, `events[${i}].consensus.supports must be an array of non-empty strings`));
          if (c.conflicts != null && (!Array.isArray(c.conflicts) || c.conflicts.some((f) => typeof f !== 'string' || !f))) errors.push(msg(lang, `events[${i}].consensus.conflicts 应为非空字符串数组`, `events[${i}].consensus.conflicts must be an array of non-empty strings`));
          if (c.primaryAu != null && (typeof c.primaryAu !== 'string' || !c.primaryAu)) errors.push(msg(lang, `events[${i}].consensus.primaryAu 应为非空字符串或 null`, `events[${i}].consensus.primaryAu must be a non-empty string or null`));
        }
      }
      // P0-3（F-04）：可选 stateInference 快照（仅 ?inference=1 灰度模式；旧导出缺省/null 兼容）
      if (e.stateInference != null) {
        const si = e.stateInference;
        if (typeof si !== 'object' || Array.isArray(si)) {
          errors.push(msg(lang, `events[${i}].stateInference 应为对象或 null`, `events[${i}].stateInference must be an object or null`));
        } else {
          if (si.oodStatus != null && !['in-distribution', 'ood', 'unavailable', 'insufficient'].includes(si.oodStatus)) errors.push(msg(lang, `events[${i}].stateInference.oodStatus 应为 in-distribution、ood、unavailable 或 insufficient`, `events[${i}].stateInference.oodStatus must be in-distribution, ood, unavailable or insufficient`));
          if (si.oodAlarm != null && typeof si.oodAlarm !== 'boolean') errors.push(msg(lang, `events[${i}].stateInference.oodAlarm 应为布尔值`, `events[${i}].stateInference.oodAlarm must be a boolean`));
          if (si.predictionSet != null && (typeof si.predictionSet !== 'object' || Array.isArray(si.predictionSet))) errors.push(msg(lang, `events[${i}].stateInference.predictionSet 应为对象或 null`, `events[${i}].stateInference.predictionSet must be an object or null`));
        }
      }
    });
  }
  if (obj.meta && obj.meta.config && !obj.meta.config.detector) errors.push(msg(lang, 'meta.config.detector 缺失', 'meta.config.detector is missing'));
  if (obj.meta && obj.meta.multiFace != null) validateMultiFaceMeta(obj.meta.multiFace, errors, lang);
  if (obj.meta && obj.meta.confidenceCalibration != null) validateConfidenceCalibrationMeta(obj.meta.confidenceCalibration, errors, lang);
  // EXT-B-09（第五十五批）：校准漂移记录（可选；旧导出无此字段保持兼容）
  if (obj.meta && obj.meta.calibrationDrift != null) validateCalibrationDriftMeta(obj.meta.calibrationDrift, errors, lang);
  // EXT-D-02（第六十一批）：图表与叠加层/演示人脸的 Worker 渲染元数据（可选；旧导出无此字段保持兼容）
  if (obj.meta && obj.meta.rendering != null) validateRenderingMeta(obj.meta.rendering, errors, lang);
  // 批次 82：多源一致性汇总（可选；旧导出无此字段保持兼容）
  if (obj.meta && obj.meta.consensusSummary != null) validateConsensusSummaryMeta(obj.meta.consensusSummary, errors, lang);
  // P0-3（F-04）：?inference=1 灰度运行时后验推断摘要（可选；旧导出缺省保持兼容）
  if (obj.meta && obj.meta.stateInference != null) validateStateInferenceMeta(obj.meta.stateInference, errors, lang);
  return { ok: errors.length === 0, errors };
}

/** P0-3（F-04）：校验可选 meta.stateInference（灰度运行时后验推断摘要；中英可读错误） */
function validateStateInferenceMeta(si, errors, lang = 'zh') {
  if (typeof si !== 'object' || si === null || Array.isArray(si)) {
    errors.push(msg(lang, 'meta.stateInference 应为对象或 null', 'meta.stateInference must be an object or null'));
    return;
  }
  if (si.enabled != null && typeof si.enabled !== 'boolean') errors.push(msg(lang, 'meta.stateInference.enabled 应为布尔值', 'meta.stateInference.enabled must be a boolean'));
  if (si.syntheticOnly != null && typeof si.syntheticOnly !== 'boolean') errors.push(msg(lang, 'meta.stateInference.syntheticOnly 应为布尔值', 'meta.stateInference.syntheticOnly must be a boolean'));
  if (si.noAccuracyClaim != null && typeof si.noAccuracyClaim !== 'boolean') errors.push(msg(lang, 'meta.stateInference.noAccuracyClaim 应为布尔值', 'meta.stateInference.noAccuracyClaim must be a boolean'));
  if (si.evidenceLevel != null && typeof si.evidenceLevel !== 'string') errors.push(msg(lang, 'meta.stateInference.evidenceLevel 应为字符串', 'meta.stateInference.evidenceLevel must be a string'));
  if (si.latest != null && (typeof si.latest !== 'object' || Array.isArray(si.latest))) errors.push(msg(lang, 'meta.stateInference.latest 应为对象或 null', 'meta.stateInference.latest must be an object or null'));
}

/** 批次 82：可选 meta.consensusSummary 校验（等级计数非负整数、因子数组；中英可读错误） */
function validateConsensusSummaryMeta(cs, errors, lang) {
  if (typeof cs !== 'object' || cs === null || Array.isArray(cs)) {
    errors.push(msg(lang, 'meta.consensusSummary 应为对象', 'meta.consensusSummary must be an object'));
    return;
  }
  if (cs.schema != null && cs.schema !== 'microx-consensus-summary') errors.push(msg(lang, 'meta.consensusSummary.schema 应为 microx-consensus-summary', 'meta.consensusSummary.schema must be microx-consensus-summary'));
  if (!cs.byLevel || typeof cs.byLevel !== 'object' || Array.isArray(cs.byLevel)) {
    errors.push(msg(lang, 'meta.consensusSummary.byLevel 应为对象', 'meta.consensusSummary.byLevel must be an object'));
  } else {
    for (const k of ['agree', 'partial', 'conflict', 'insufficient']) {
      const v = cs.byLevel[k];
      if (!Number.isInteger(v) || v < 0) errors.push(msg(lang, `meta.consensusSummary.byLevel.${k} 应为非负整数`, `meta.consensusSummary.byLevel.${k} must be a non-negative integer`));
    }
  }
  for (const k of ['events', 'withConsensus', 'needsReview', 'weakened']) {
    if (cs[k] != null && (!Number.isInteger(cs[k]) || cs[k] < 0)) errors.push(msg(lang, `meta.consensusSummary.${k} 应为非负整数`, `meta.consensusSummary.${k} must be a non-negative integer`));
  }
  if (cs.factors != null) {
    if (!Array.isArray(cs.factors)) errors.push(msg(lang, 'meta.consensusSummary.factors 应为数组', 'meta.consensusSummary.factors must be an array'));
    else cs.factors.forEach((f, i) => {
      if (!f || typeof f !== 'object' || typeof f.factor !== 'string' || !f.factor || !Number.isInteger(f.count) || f.count < 0) {
        errors.push(msg(lang, `meta.consensusSummary.factors[${i}] 应为 {factor:非空字符串,count:非负整数}`, `meta.consensusSummary.factors[${i}] must be {factor: non-empty string, count: non-negative integer}`));
      }
    });
  }
}

/** EXT-D-02：校验 meta.rendering（图表 charts 与叠加层 layers 的渲染路径、回退/失败与统计） */
function validateRenderingMeta(r, errors, lang = 'zh') {
  if (typeof r !== 'object' || Array.isArray(r)) {
    errors.push(msg(lang, 'meta.rendering 不是对象', 'meta.rendering must be an object'));
    return;
  }
  const checkCommon = (d, prefix) => {
    if (typeof d !== 'object' || Array.isArray(d)) {
      errors.push(msg(lang, `${prefix} 不是对象`, `${prefix} must be an object`));
      return;
    }
    if (typeof d.requested !== 'string') errors.push(msg(lang, `${prefix}.requested 应为字符串`, `${prefix}.requested must be a string`));
    if (d.fallback != null && typeof d.fallback !== 'string') errors.push(msg(lang, `${prefix}.fallback 应为字符串或 null`, `${prefix}.fallback must be a string or null`));
    if (d.workerFailed != null && typeof d.workerFailed !== 'boolean') errors.push(msg(lang, `${prefix}.workerFailed 应为布尔值`, `${prefix}.workerFailed must be a boolean`));
    if (d.error != null && typeof d.error !== 'string') errors.push(msg(lang, `${prefix}.error 应为字符串或 null`, `${prefix}.error must be a string or null`));
  };
  checkCommon(r, 'meta.rendering');
  if (r.charts != null && typeof r.charts !== 'string') errors.push(msg(lang, 'meta.rendering.charts 应为字符串', 'meta.rendering.charts must be a string'));
  if (r.rendering != null && typeof r.rendering !== 'string') errors.push(msg(lang, 'meta.rendering.rendering 应为字符串', 'meta.rendering.rendering must be a string'));
  checkStats(r.stats, 'meta.rendering.stats', errors, lang);
  if (r.layers != null) {
    checkCommon(r.layers, 'meta.rendering.layers');
    if (typeof r.layers.rendering !== 'string') errors.push(msg(lang, 'meta.rendering.layers.rendering 应为字符串', 'meta.rendering.layers.rendering must be a string'));
    checkStats(r.layers.stats, 'meta.rendering.layers.stats', errors, lang);
  }
}

function checkStats(s, prefix, errors, lang = 'zh') {
  if (s == null) return;
  if (typeof s !== 'object' || Array.isArray(s)) {
    errors.push(msg(lang, `${prefix} 不是对象`, `${prefix} must be an object`));
    return;
  }
  for (const [k, v] of Object.entries(s)) {
    if (k === 'updatedAt') {
      if (!isFiniteNum(v) || v < 0) errors.push(msg(lang, `${prefix}.updatedAt 应为非负有限数字`, `${prefix}.updatedAt must be a non-negative finite number`));
      continue;
    }
    if (typeof v === 'number' && Number.isFinite(v)) continue;
    errors.push(msg(lang, `${prefix}.${k} 应为有限数字`, `${prefix}.${k} must be a finite number`));
  }
}

/** EXT-B-09：校验 meta.calibrationDrift（policy/samples/warnings/summary） */
function validateCalibrationDriftMeta(d, errors, lang = 'zh') {
  if (typeof d !== 'object' || Array.isArray(d)) { errors.push(msg(lang, 'meta.calibrationDrift 不是对象', 'meta.calibrationDrift must be an object')); return; }
  if (d.policy != null) {
    if (typeof d.policy !== 'object' || Array.isArray(d.policy)) errors.push(msg(lang, 'meta.calibrationDrift.policy 不是对象', 'meta.calibrationDrift.policy must be an object'));
    else {
      for (const k of ['ratioThreshold', 'warnStrikes', 'warnCooldownSec', 'checkIntervalSec']) {
        if (d.policy[k] != null && (!isFiniteNum(d.policy[k]) || d.policy[k] < 0)) {
          errors.push(msg(lang, `meta.calibrationDrift.policy.${k} 应为非负有限数字`, `meta.calibrationDrift.policy.${k} must be a non-negative finite number`));
        }
      }
    }
  }
  if (d.samples != null) {
    if (!Array.isArray(d.samples)) errors.push(msg(lang, 'meta.calibrationDrift.samples 必须为数组', 'meta.calibrationDrift.samples must be an array'));
    else {
      if (d.samples.length > 2000) errors.push(msg(lang, 'meta.calibrationDrift.samples 数量超出上限', 'meta.calibrationDrift.samples exceeds the limit'));
      d.samples.slice(0, 2000).forEach((s, i) => {
        if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push(msg(lang, `meta.calibrationDrift.samples[${i}] 不是对象`, `meta.calibrationDrift.samples[${i}] must be an object`)); return; }
        if (!isFiniteNum(s.t) || s.t < 0) errors.push(msg(lang, `meta.calibrationDrift.samples[${i}].t 应为非负有限数字`, `meta.calibrationDrift.samples[${i}].t must be a non-negative finite number`));
        if (!isFiniteNum(s.ratio) || s.ratio < 0) errors.push(msg(lang, `meta.calibrationDrift.samples[${i}].ratio 应为非负有限数字`, `meta.calibrationDrift.samples[${i}].ratio must be a non-negative finite number`));
      });
    }
  }
  if (d.warnings != null) {
    if (!Array.isArray(d.warnings)) errors.push(msg(lang, 'meta.calibrationDrift.warnings 必须为数组', 'meta.calibrationDrift.warnings must be an array'));
    else {
      if (d.warnings.length > 500) errors.push(msg(lang, 'meta.calibrationDrift.warnings 数量超出上限', 'meta.calibrationDrift.warnings exceeds the limit'));
      d.warnings.slice(0, 500).forEach((w, i) => {
        if (!w || typeof w !== 'object' || Array.isArray(w)) { errors.push(msg(lang, `meta.calibrationDrift.warnings[${i}] 不是对象`, `meta.calibrationDrift.warnings[${i}] must be an object`)); return; }
        if (!isFiniteNum(w.t) || w.t < 0) errors.push(msg(lang, `meta.calibrationDrift.warnings[${i}].t 应为非负有限数字`, `meta.calibrationDrift.warnings[${i}].t must be a non-negative finite number`));
        if (w.ratio != null && (!isFiniteNum(w.ratio) || w.ratio < 0)) errors.push(msg(lang, `meta.calibrationDrift.warnings[${i}].ratio 应为非负有限数字`, `meta.calibrationDrift.warnings[${i}].ratio must be a non-negative finite number`));
      });
    }
  }
  if (d.summary != null) {
    if (typeof d.summary !== 'object' || Array.isArray(d.summary)) errors.push(msg(lang, 'meta.calibrationDrift.summary 不是对象', 'meta.calibrationDrift.summary must be an object'));
    else {
      for (const k of ['n', 'aboveThresholdSamples', 'longestAboveThresholdRun', 'simulatedWarningCount']) {
        if (d.summary[k] != null && (!isFiniteNum(d.summary[k]) || d.summary[k] < 0)) {
          errors.push(msg(lang, `meta.calibrationDrift.summary.${k} 应为非负有限数字`, `meta.calibrationDrift.summary.${k} must be a non-negative finite number`));
        }
      }
    }
  }
}

/** ACC-11 / EXT-B-05：校验 meta.confidenceCalibration（加载状态与 Platt 参数；未加载时仅记录 loaded=false） */
function validateConfidenceCalibrationMeta(cc, errors, lang = 'zh') {
  if (typeof cc !== 'object' || Array.isArray(cc)) { errors.push(msg(lang, 'meta.confidenceCalibration 不是对象', 'meta.confidenceCalibration must be an object')); return; }
  if (cc.loaded != null && typeof cc.loaded !== 'boolean') errors.push(msg(lang, 'meta.confidenceCalibration.loaded 应为布尔值', 'meta.confidenceCalibration.loaded must be a boolean'));
  if (cc.calibrated != null && typeof cc.calibrated !== 'boolean') errors.push(msg(lang, 'meta.confidenceCalibration.calibrated 应为布尔值', 'meta.confidenceCalibration.calibrated must be a boolean'));
  if (cc.calibrationStatus != null && !['none', 'synthetic', 'real'].includes(cc.calibrationStatus)) errors.push(msg(lang, 'meta.confidenceCalibration.calibrationStatus 应为 none、synthetic 或 real', 'meta.confidenceCalibration.calibrationStatus must be none, synthetic or real'));
  if (cc.loaded === false) {
    if (cc.error != null && typeof cc.error !== 'string') errors.push(msg(lang, 'meta.confidenceCalibration.error 应为字符串', 'meta.confidenceCalibration.error must be a string'));
    return;
  }
  for (const k of ['a', 'b']) {
    if (cc[k] != null && !isFiniteNum(cc[k])) errors.push(msg(lang, `meta.confidenceCalibration.${k} 应为有限数字`, `meta.confidenceCalibration.${k} must be a finite number`));
  }
  if (cc.n != null && (!isFiniteNum(cc.n) || cc.n < 0)) errors.push(msg(lang, 'meta.confidenceCalibration.n 应为非负有限数字', 'meta.confidenceCalibration.n must be a non-negative finite number'));
  for (const k of ['eceBefore', 'eceAfter', 'brierBefore', 'brierAfter']) {
    if (cc[k] != null && (!isFiniteNum(cc[k]) || cc[k] < 0)) errors.push(msg(lang, `meta.confidenceCalibration.${k} 应为非负有限数字`, `meta.confidenceCalibration.${k} must be a non-negative finite number`));
  }
  // 批次 81：可选受控拒识摘要字段
  if (cc.selectiveFeasible != null && typeof cc.selectiveFeasible !== 'boolean') errors.push(msg(lang, 'meta.confidenceCalibration.selectiveFeasible 应为布尔值', 'meta.confidenceCalibration.selectiveFeasible must be a boolean'));
  for (const k of ['selectiveThreshold', 'selectiveTargetRisk', 'selectiveCoverage', 'selectiveErrorUpperBound', 'riskAurc', 'riskEaurc']) {
    if (cc[k] != null && !isFiniteNum(cc[k])) errors.push(msg(lang, `meta.confidenceCalibration.${k} 应为有限数字或 null`, `meta.confidenceCalibration.${k} must be a finite number or null`));
  }
}

/** EXT-A-01：校验 meta.multiFace 多人脸轨道摘要（导出/导入自检共用） */
function validateMultiFaceMeta(mf, errors, lang = 'zh') {
  if (typeof mf !== 'object' || Array.isArray(mf)) { errors.push(msg(lang, 'meta.multiFace 不是对象', 'meta.multiFace must be an object')); return; }
  if (typeof mf.enabled !== 'boolean') errors.push(msg(lang, 'meta.multiFace.enabled 应为布尔值', 'meta.multiFace.enabled must be a boolean'));
  // 未启用多人脸时导出仅写 { enabled: false }，不强制其余字段
  if (mf.enabled === false) return;
  if (!isFiniteNum(mf.maxFaces) || mf.maxFaces < 1 || mf.maxFaces > 5) errors.push(msg(lang, 'meta.multiFace.maxFaces 应为 1–5 的有限数字', 'meta.multiFace.maxFaces must be a finite number in 1–5'));
  for (const k of ['visibleCount', 'trackCount', 'droppedFaces']) {
    if (mf[k] != null && (!isFiniteNum(mf[k]) || mf[k] < 0)) errors.push(msg(lang, `meta.multiFace.${k} 应为非负有限数字`, `meta.multiFace.${k} must be a non-negative finite number`));
  }
  if (mf.primaryTrackId != null && typeof mf.primaryTrackId !== 'string') errors.push(msg(lang, 'meta.multiFace.primaryTrackId 应为字符串', 'meta.multiFace.primaryTrackId must be a string'));
  if (mf.tracks == null) return;
  if (!Array.isArray(mf.tracks)) { errors.push(msg(lang, 'meta.multiFace.tracks 必须为数组', 'meta.multiFace.tracks must be an array')); return; }
  if (mf.tracks.length > 64) errors.push(msg(lang, 'meta.multiFace.tracks 数量超出上限', 'meta.multiFace.tracks exceeds the limit'));
  mf.tracks.forEach((t, j) => {
    const p = `meta.multiFace.tracks[${j}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) { errors.push(msg(lang, `${p} 不是对象`, `${p} must be an object`)); return; }
    if (typeof t.id !== 'string' || !t.id) errors.push(msg(lang, `${p}.id 缺失`, `${p}.id is missing`));
    if (t.excluded != null && typeof t.excluded !== 'boolean') errors.push(msg(lang, `${p}.excluded 应为布尔值`, `${p}.excluded must be a boolean`));
    if (t.visible != null && typeof t.visible !== 'boolean') errors.push(msg(lang, `${p}.visible 应为布尔值`, `${p}.visible must be a boolean`));
    for (const f of ['firstSeen', 'lastSeen', 'leak', 'incongruence', 'frames', 'durationSec', 'avgStress', 'avgLeak', 'avgCongruence', 'maxLeak']) {
      if (t[f] != null && !isFiniteNum(t[f])) errors.push(msg(lang, `${p}.${f} 应为有限数字`, `${p}.${f} must be a finite number`));
    }
    for (const f of ['events', 'micro', 'subtle', 'artifacts']) {
      if (t[f] != null && (!isFiniteNum(t[f]) || t[f] < 0)) errors.push(msg(lang, `${p}.${f} 应为非负有限数字`, `${p}.${f} must be a non-negative finite number`));
    }
    if (t.baselineAU != null) {
      if (typeof t.baselineAU !== 'object' || Array.isArray(t.baselineAU)) errors.push(msg(lang, `${p}.baselineAU 不是对象`, `${p}.baselineAU must be an object`));
      else {
        for (const [k, v] of Object.entries(t.baselineAU)) {
          if (!/^AU\d+$/.test(k)) errors.push(msg(lang, `${p}.baselineAU 含非法 AU 键：${String(k).slice(0, 20)}`, `${p}.baselineAU contains an invalid AU key: ${String(k).slice(0, 20)}`));
          else if (!inUnit(v)) errors.push(msg(lang, `${p}.baselineAU.${k} 应为 0–1 的有限数字`, `${p}.baselineAU.${k} must be a finite number in 0–1`));
        }
      }
    }
  });
}

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const inUnit = (v) => isFiniteNum(v) && v >= 0 && v <= 1;

/**
 * 校验单个校准对象（REV-21）：median/mad 必须是 0–1 的有限数字。
 * 防止备份中的字符串/NaN/负数污染 effectiveAU 与检测器阈值。
 */
export function validateCalibration(cal, lang = 'zh') {
  const errors = [];
  if (cal == null) return errors;
  if (typeof cal !== 'object' || Array.isArray(cal)) return [msg(lang, 'calibration 不是对象', 'calibration must be an object')];
  if (cal.au != null) {
    if (typeof cal.au !== 'object' || Array.isArray(cal.au)) {
      errors.push(msg(lang, 'calibration.au 不是对象', 'calibration.au must be an object'));
    } else {
      for (const [key, entry] of Object.entries(cal.au)) {
        if (!/^AU\d+$/.test(key)) { errors.push(msg(lang, `calibration.au 含非法 AU 键：${String(key).slice(0, 20)}`, `calibration.au contains an invalid AU key: ${String(key).slice(0, 20)}`)); continue; }
        if (!entry || typeof entry !== 'object') { errors.push(msg(lang, `calibration.au.${key} 不是对象`, `calibration.au.${key} must be an object`)); continue; }
        if (!inUnit(entry.median)) errors.push(msg(lang, `calibration.au.${key}.median 应为 0–1 的有限数字`, `calibration.au.${key}.median must be a finite number in 0–1`));
        if (!inUnit(entry.mad)) errors.push(msg(lang, `calibration.au.${key}.mad 应为 0–1 的有限数字`, `calibration.au.${key}.mad must be a finite number in 0–1`));
      }
    }
  }
  if (cal.samples != null && (!isFiniteNum(cal.samples) || cal.samples < 0 || cal.samples > 100000)) {
    errors.push(msg(lang, 'calibration.samples 应为非负有限数字', 'calibration.samples must be a non-negative finite number'));
  }
  if (cal.duration != null && (!isFiniteNum(cal.duration) || cal.duration <= 0 || cal.duration > 3600)) {
    errors.push(msg(lang, 'calibration.duration 应为合理的正数', 'calibration.duration must be a reasonable positive number'));
  }
  return errors;
}

function validateSessionRecord(s, i, lang = 'zh') {
  const errors = [];
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [msg(lang, `sessions[${i}] 不是对象`, `sessions[${i}] must be an object`)];
  if (typeof s.id !== 'string' || !s.id) errors.push(msg(lang, `sessions[${i}].id 缺失`, `sessions[${i}].id is missing`));
  if (!s.summary || typeof s.summary !== 'object' || Array.isArray(s.summary)) errors.push(msg(lang, `sessions[${i}].summary 不是对象`, `sessions[${i}].summary must be an object`));
  if (s.events != null) {
    if (!Array.isArray(s.events)) errors.push(msg(lang, `sessions[${i}].events 必须为数组`, `sessions[${i}].events must be an array`));
    else {
      if (s.events.length > 20000) errors.push(msg(lang, `sessions[${i}].events 数量超出上限`, `sessions[${i}].events exceeds the limit`));
      s.events.forEach((e, j) => {
        if (!e || typeof e !== 'object') { errors.push(msg(lang, `sessions[${i}].events[${j}] 不是对象`, `sessions[${i}].events[${j}] must be an object`)); return; }
        if (!isFiniteNum(e.tStart) || !isFiniteNum(e.peak)) errors.push(msg(lang, `sessions[${i}].events[${j}] 数值字段非法`, `sessions[${i}].events[${j}] has invalid numeric fields`));
      });
    }
  }
  if (s.replayFrames != null) {
    if (!Array.isArray(s.replayFrames)) errors.push(msg(lang, `sessions[${i}].replayFrames 必须为数组`, `sessions[${i}].replayFrames must be an array`));
    else {
      if (s.replayFrames.length > 50000) errors.push(msg(lang, `sessions[${i}].replayFrames 数量超出上限`, `sessions[${i}].replayFrames exceeds the limit`));
      s.replayFrames.forEach((f, j) => {
        if (!f || typeof f !== 'object' || !isFiniteNum(f.t) || !f.au || typeof f.au !== 'object') {
          errors.push(msg(lang, `sessions[${i}].replayFrames[${j}] 结构非法`, `sessions[${i}].replayFrames[${j}] has an invalid structure`));
        }
      });
    }
  }
  if (s.curve != null) {
    if (!Array.isArray(s.curve)) errors.push(msg(lang, `sessions[${i}].curve 必须为数组`, `sessions[${i}].curve must be an array`));
    else if (s.curve.length > 50000) errors.push(msg(lang, `sessions[${i}].curve 数量超出上限`, `sessions[${i}].curve exceeds the limit`));
  }
  if (s.markers != null && !Array.isArray(s.markers)) errors.push(msg(lang, `sessions[${i}].markers 必须为数组`, `sessions[${i}].markers must be an array`));
  return errors;
}

export function validateBackup(pack, lang = 'zh') {
  const errors = [];
  if (!pack || typeof pack !== 'object') return { ok: false, errors: [msg(lang, '不是对象', 'not an object')] };
  if (pack.app !== 'MICRO-X') errors.push(msg(lang, 'app 必须为 MICRO-X', 'app must be MICRO-X'));
  if (!Array.isArray(pack.profiles)) errors.push(msg(lang, 'profiles 必须为数组', 'profiles must be an array'));
  if (!Array.isArray(pack.sessions)) errors.push(msg(lang, 'sessions 必须为数组', 'sessions must be an array'));
  if (pack.exportVersion !== 1) errors.push(msg(lang, `不支持的导出格式版本：${pack.exportVersion}`, `Unsupported export format version: ${pack.exportVersion}`));
  if (Array.isArray(pack.profiles)) {
    if (pack.profiles.length > 200) errors.push(msg(lang, 'profiles 数量超出上限', 'profiles exceeds the limit'));
    pack.profiles.forEach((p, i) => {
      if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(msg(lang, `profiles[${i}] 不是对象`, `profiles[${i}] must be an object`)); return; }
      if (typeof p.id !== 'string' || !p.id) errors.push(msg(lang, `profiles[${i}].id 缺失`, `profiles[${i}].id is missing`));
      if (p.name != null && typeof p.name !== 'string') errors.push(msg(lang, `profiles[${i}].name 应为字符串`, `profiles[${i}].name must be a string`));
      for (const e of validateCalibration(p.calibration, lang)) errors.push(`profiles[${i}].${e}`);
    });
  }
  if (Array.isArray(pack.sessions)) {
    if (pack.sessions.length > 2000) errors.push(msg(lang, 'sessions 数量超出上限', 'sessions exceeds the limit'));
    pack.sessions.forEach((s, i) => errors.push(...validateSessionRecord(s, i, lang)));
  }
  return { ok: errors.length === 0, errors };
}

/** 备份格式迁移入口：当前仅 v1，后续版本在此升级字段并返回新对象 */
export function migrateBackup(pack, lang = 'zh') {
  if (!pack || typeof pack !== 'object') throw new Error(msg(lang, '备份格式不正确', 'Invalid backup file format'));
  if (pack.exportVersion == null) return { ...pack, exportVersion: 1 };
  return pack;
}
