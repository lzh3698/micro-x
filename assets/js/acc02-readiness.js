/**
 * acc02-readiness.js — ACC-02 真实数据接入预检（纯函数，无 DOM/外部依赖）
 *
 * 目的：在取得合规真实数据后，用一份“接入清单”（schema microx-acc02-intake / version 1）集中核对
 * 研究标识、知情同意、伦理审批、去标识、数据许可、留存期限、真实数据来源、数据指纹与规模、
 * 样本量门槛、标注包、预注册、受试者级冻结划分、剔除记录与数据治理人工复核等 14 道门禁，
 * 给出结构化的“是否可进入人工复核”预检报告。
 *
 * 边界（重要）：
 *  - 本模块只核对字段是否齐备、格式与阈值是否满足；**不验证**伦理批件真伪、同意书真实性、数据来源合法性，
 *    也**不构成**真实数据验证、真实准确率、风险保证或诊断/测谎结论；`realDataVerified` 恒为 false，
 *    `requiresHumanReview` 恒为 true。
 *  - `intakeReady=true` 仅表示“材料在结构与阈值上齐备，可提交人工伦理/数据治理复核”，不是“真实验证完成”。
 *  - 清单字段由项目方声明；不得用合成/夹具数据冒充真实数据（`dataset.syntheticOnly` 必须显式为 false，
 *    `dataset.fixtureOnly` 不得为 true）。
 */

import { sha256Hex } from './eval-governance.js';

export const ACC02_READINESS_DEFAULTS = Object.freeze({
  schema: 'microx-acc02-readiness',
  version: 1,
  intakeSchema: 'microx-acc02-intake',
  intakeVersion: 1,
  summarySchema: 'microx-acc02-readiness-summary',
  markdownSchema: 'microx-acc02-readiness-markdown',
  evidenceLevel: 'synthetic_or_toolchain_only',
  thresholds: Object.freeze({
    minSubjects: 30,
    minAuPositiveEvents: 100,
    minPerEmotionClass: 30,
    minRaters: 2,
    minAnnotationItems: 20,
  }),
  limits: Object.freeze({
    maxRetentionDays: 3650,
  }),
  gateIds: Object.freeze([
    'manifest-identity',
    'consent',
    'ethics-approval',
    'deidentification',
    'data-license',
    'retention',
    'real-data-source',
    'dataset-provenance',
    'sample-size',
    'annotation-package',
    'preregistration',
    'frozen-split',
    'exclusions-discipline',
    'governance-review',
  ]),
  caveat: 'ACC-02 接入预检只核对材料字段是否齐备、格式与阈值是否满足，不验证伦理批件/同意书/数据来源的真实性，也不构成真实数据验证、真实准确率、风险保证或诊断/测谎结论；realDataVerified 恒为 false，intakeReady=true 仅表示可提交人工伦理/数据治理复核。',
});

export const INTAKE_GATE_IDS = ACC02_READINESS_DEFAULTS.gateIds;

const HASH_RE = /^[0-9a-f]{64}$/i;
const PLACEHOLDER_RE = /^(tbd|todo|pending|none|n\/a|na|null|unknown|待定|未知|待补|xxx+)$/i;

const GATE_TITLES = Object.freeze({
  'manifest-identity': '研究标识与清单版本',
  'consent': '知情同意记录',
  'ethics-approval': '伦理审批',
  'deidentification': '去标识与原始帧',
  'data-license': '数据许可与使用范围',
  'retention': '留存期限',
  'real-data-source': '真实数据来源声明（非合成/非夹具）',
  'dataset-provenance': '数据集指纹与规模字段',
  'sample-size': '样本量门槛',
  'annotation-package': '标注包与一致性报告',
  'preregistration': '预注册与哈希',
  'frozen-split': '受试者级冻结划分',
  'exclusions-discipline': '剔除记录纪律',
  'governance-review': '数据治理人工复核',
});

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const isNonEmptyStr = (v) => isStr(v) && v.trim().length > 0;
const isMeaningful = (v) => isNonEmptyStr(v) && !PLACEHOLDER_RE.test(v.trim());
const str = (v) => (isStr(v) ? v.trim() : '');
const intOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && Number.isInteger(n) ? n : null;
};
const numOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const normalizeHash = (v) => {
  const s = str(v).toLowerCase().replace(/^sha256:/, '');
  return HASH_RE.test(s) ? s : '';
};
const parseDateMs = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (!isStr(v) || !v.trim()) return null;
  const ms = Date.parse(v.trim());
  return Number.isFinite(ms) ? ms : null;
};
const stringList = (v) => (Array.isArray(v) ? v.map((x) => String(x == null ? '' : x).trim()).filter((x) => x.length > 0) : null);

function canonicalize(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(canonicalize);
  const out = {};
  for (const k of Object.keys(v).sort()) {
    if (v[k] !== undefined) out[k] = canonicalize(v[k]);
  }
  return out;
}

function normalizeCountsMap(obj) {
  if (!isObj(obj)) return null;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k).trim();
    if (!key) continue;
    out[key] = numOrNull(v);
  }
  return Object.keys(out).length ? out : {};
}

/**
 * 清单归一化（只保留本模块认识的字段；未知字段忽略，保证哈希只覆盖规范字段）。
 * @param {object} input 待审计的接入清单
 * @returns {{available:boolean, reason?:string, schema:string, issues:Array, warnings:Array, manifest:object|null}}
 */
export function normalizeIntakeManifest(input) {
  const base = {
    schema: 'microx-acc02-intake-normalization', version: 1,
    evidenceLevel: ACC02_READINESS_DEFAULTS.evidenceLevel, noAccuracyClaim: true,
    available: false, reason: 'invalid-manifest', issues: [], warnings: [], manifest: null,
  };
  if (!isObj(input)) return base;
  const issues = [];
  const warnings = [];
  const d = isObj(input.dataUse) ? input.dataUse : null;
  const ds = isObj(input.dataset) ? input.dataset : null;
  const an = isObj(input.annotations) ? input.annotations : null;
  const pr = isObj(input.preregistration) ? input.preregistration : null;
  const sp = isObj(input.split) ? input.split : null;
  const rv = isObj(input.review) ? input.review : null;
  for (const [name, val] of [['dataUse', d], ['dataset', ds], ['annotations', an], ['preregistration', pr], ['split', sp], ['review', rv]]) {
    if (!val) issues.push({ code: `missing-${name}`, field: name, message: `缺少 ${name} 对象（按空对象处理）` });
  }
  const du = d || {};
  const dset = ds || {};
  const ann = an || {};
  const pre = pr || {};
  const spl = sp || {};
  const rev = rv || {};
  const schema = str(input.schema);
  const version = intOrNull(input.version);
  if (schema !== ACC02_READINESS_DEFAULTS.intakeSchema) {
    issues.push({ code: 'schema-mismatch', field: 'schema', message: `schema 应为 ${ACC02_READINESS_DEFAULTS.intakeSchema}` });
  }
  if (version !== ACC02_READINESS_DEFAULTS.intakeVersion) {
    issues.push({ code: 'version-unsupported', field: 'version', message: `version 应为 ${ACC02_READINESS_DEFAULTS.intakeVersion}` });
  }
  const subjectIds = Array.isArray(dset.subjectIds) ? dset.subjectIds.map((x) => String(x == null ? '' : x).trim()) : null;
  if (subjectIds && subjectIds.some((x) => !x)) warnings.push('subject-ids-empty-entry');
  const raters = Array.isArray(ann.raters) ? ann.raters.map((r) => (isObj(r) ? {
    id: str(r.id), independent: r.independent === true, items: intOrNull(r.items),
  } : { id: '', independent: false, items: null })) : [];
  const exclusions = Array.isArray(input.exclusions) ? input.exclusions.map((e) => (isObj(e) ? {
    subject: str(e.subject),
    reason: str(e.reason),
    beforeFreeze: e.beforeFreeze === true,
    documentedAfterFreeze: e.documentedAfterFreeze === true,
  } : { subject: '', reason: '', beforeFreeze: false, documentedAfterFreeze: false })) : [];
  const manifest = {
    schema,
    version,
    studyId: str(input.studyId),
    protocolVersion: str(input.protocolVersion),
    title: str(input.title),
    dataUse: {
      consentVersion: str(du.consentVersion),
      consentObtained: du.consentObtained === true,
      consentObtainedAt: str(du.consentObtainedAt),
      ethicsApprovalId: str(du.ethicsApprovalId),
      ethicsApproved: du.ethicsApproved === true,
      ethicsApprovedAt: str(du.ethicsApprovedAt),
      deidentified: du.deidentified === true,
      rawFaceFramesRetained: du.rawFaceFramesRetained === true,
      dataUseScope: str(du.dataUseScope),
      license: str(du.license),
      retentionDays: intOrNull(du.retentionDays),
    },
    dataset: {
      name: str(dset.name),
      sha256: normalizeHash(dset.sha256),
      syntheticOnly: dset.syntheticOnly !== false,
      fixtureOnly: dset.fixtureOnly === true,
      subjects: intOrNull(dset.subjects),
      subjectIds,
      frames: intOrNull(dset.frames),
      labels: intOrNull(dset.labels),
      auKeys: stringList(dset.auKeys),
      auPositiveEvents: normalizeCountsMap(dset.auPositiveEvents),
      emotionCounts: normalizeCountsMap(dset.emotionCounts),
    },
    annotations: {
      raters,
      items: intOrNull(ann.items),
      agreementReportSha256: normalizeHash(ann.agreementReportSha256),
      adjudicated: ann.adjudicated === true,
      adjudicationMethod: str(ann.adjudicationMethod),
    },
    preregistration: {
      registrationId: str(pre.registrationId),
      hash: normalizeHash(pre.hash),
      frozenAt: str(pre.frozenAt),
    },
    split: {
      manifestSha256: normalizeHash(spl.manifestSha256),
      seed: spl.seed === 0 ? '0' : str(spl.seed),
      frozen: spl.frozen === true,
      parts: stringList(spl.parts) || [],
      subjectDisjoint: spl.subjectDisjoint === true,
      testFrozenAt: str(spl.testFrozenAt),
    },
    exclusions,
    review: {
      reviewedBy: str(rev.reviewedBy),
      reviewerRole: str(rev.reviewerRole),
      reviewedAt: str(rev.reviewedAt),
    },
  };
  return {
    ...base,
    available: true,
    reason: null,
    issues,
    warnings,
    manifest,
  };
}

/**
 * 规范化清单的 SHA-256（十六进制 64 位）；非法输入返回 null。
 * 只覆盖规范字段（未知字段被忽略；对象键顺序无关；数组顺序保留）。
 */
export function hashIntakeManifest(input) {
  const norm = normalizeIntakeManifest(input);
  if (!norm.available || !norm.manifest) return null;
  return sha256Hex(JSON.stringify(canonicalize(norm.manifest)));
}

function resolveThresholds(opts) {
  const out = { ...ACC02_READINESS_DEFAULTS.thresholds };
  const o = isObj(opts) ? opts : {};
  const warnings = [];
  for (const k of Object.keys(out)) {
    if (o[k] === undefined || o[k] === null) continue;
    const n = Number(o[k]);
    if (Number.isFinite(n) && Number.isInteger(n) && n >= 1) {
      if (n !== out[k]) { out[k] = n; warnings.push(`threshold-overridden:${k}`); }
    } else {
      warnings.push(`invalid-threshold-ignored:${k}`);
    }
  }
  return { thresholds: out, warnings };
}

const gate = (id, reasons, detail = null) => ({ id, title: GATE_TITLES[id], passed: reasons.length === 0, reasons, detail });

/**
 * 逐条评估 14 道 ACC-02 接入门禁（对原始清单或规范化清单均可）。
 * @param {object} input 接入清单
 * @param {object} [opts] 可覆盖 minSubjects/minAuPositiveEvents/minPerEmotionClass/minRaters/minAnnotationItems
 * @returns {{available:boolean, schema:string, thresholds:object, gates:Array, passedGates:number, failedGates:string[], intakeReady:boolean, warnings:string[]}}
 */
export function evaluateReadinessGates(input, opts = {}) {
  const norm = normalizeIntakeManifest(input);
  const { thresholds: T, warnings: tWarnings } = resolveThresholds(opts);
  if (!norm.available || !norm.manifest) {
    return {
      available: false, reason: norm.reason || 'invalid-manifest', schema: ACC02_READINESS_DEFAULTS.schema,
      thresholds: T, gates: [], passedGates: 0, failedGates: [], intakeReady: false,
      warnings: [...tWarnings],
    };
  }
  const m = norm.manifest;
  const du = m.dataUse;
  const ds = m.dataset;
  const an = m.annotations;
  const pre = m.preregistration;
  const spl = m.split;
  const g = [];

  // 1) manifest-identity
  {
    const r = [];
    if (m.schema !== ACC02_READINESS_DEFAULTS.intakeSchema) r.push('schema-mismatch');
    if (m.version !== ACC02_READINESS_DEFAULTS.intakeVersion) r.push('version-unsupported');
    if (!isMeaningful(m.studyId)) r.push('missing-study-id');
    if (!isMeaningful(m.protocolVersion)) r.push('missing-protocol-version');
    g.push(gate('manifest-identity', r, { schema: m.schema || null, version: m.version, studyId: m.studyId || null, protocolVersion: m.protocolVersion || null }));
  }
  // 2) consent
  {
    const r = [];
    if (du.consentObtained !== true) r.push('consent-not-obtained');
    if (!isMeaningful(du.consentVersion)) r.push('missing-consent-version');
    if (parseDateMs(du.consentObtainedAt) == null) r.push('invalid-consent-date');
    g.push(gate('consent', r, { consentVersion: du.consentVersion || null, consentObtainedAt: du.consentObtainedAt || null }));
  }
  // 3) ethics-approval
  {
    const r = [];
    if (du.ethicsApproved !== true) r.push('ethics-not-approved');
    if (!isMeaningful(du.ethicsApprovalId)) r.push('missing-ethics-approval-id');
    if (du.ethicsApprovedAt && parseDateMs(du.ethicsApprovedAt) == null) r.push('invalid-ethics-date');
    g.push(gate('ethics-approval', r, { ethicsApprovalId: du.ethicsApprovalId || null, ethicsApprovedAt: du.ethicsApprovedAt || null }));
  }
  // 4) deidentification
  {
    const r = [];
    if (du.deidentified !== true) r.push('not-deidentified');
    if (du.rawFaceFramesRetained === true) r.push('raw-face-frames-retained');
    g.push(gate('deidentification', r, { deidentified: du.deidentified === true, rawFaceFramesRetained: du.rawFaceFramesRetained === true }));
  }
  // 5) data-license
  {
    const r = [];
    if (!isMeaningful(du.license)) r.push('missing-data-license');
    if (!isMeaningful(du.dataUseScope)) r.push('missing-data-use-scope');
    g.push(gate('data-license', r, { license: du.license || null, dataUseScope: du.dataUseScope || null }));
  }
  // 6) retention
  {
    const r = [];
    const maxDays = ACC02_READINESS_DEFAULTS.limits.maxRetentionDays;
    if (du.retentionDays == null || !Number.isInteger(du.retentionDays)) r.push('invalid-retention-days');
    else if (du.retentionDays < 0 || du.retentionDays > maxDays) r.push('retention-out-of-range');
    g.push(gate('retention', r, { retentionDays: du.retentionDays, maxRetentionDays: maxDays }));
  }
  // 7) real-data-source（fail-closed：未显式声明 syntheticOnly=false 即视作非真实来源）
  {
    const r = [];
    if (ds.syntheticOnly !== false) r.push('synthetic-data-not-acc02');
    if (ds.fixtureOnly === true) r.push('fixture-data-not-acc02');
    if (!HASH_RE.test(ds.sha256)) r.push('invalid-dataset-sha256');
    g.push(gate('real-data-source', r, { syntheticOnly: ds.syntheticOnly, fixtureOnly: ds.fixtureOnly, sha256Valid: HASH_RE.test(ds.sha256) }));
  }
  // 8) dataset-provenance
  {
    const r = [];
    if (!isMeaningful(ds.name)) r.push('missing-dataset-name');
    if (!(Number.isInteger(ds.frames) && ds.frames > 0)) r.push('invalid-frame-count');
    if (!(Number.isInteger(ds.labels) && ds.labels > 0)) r.push('invalid-label-count');
    if (!(Number.isInteger(ds.subjects) && ds.subjects > 0)) r.push('invalid-subject-count');
    if (Array.isArray(ds.subjectIds)) {
      if (ds.subjectIds.some((x) => !x)) r.push('invalid-subject-id');
      if (new Set(ds.subjectIds).size !== ds.subjectIds.length) r.push('duplicate-subject-id');
      if (Number.isInteger(ds.subjects) && ds.subjectIds.length !== ds.subjects) r.push('subject-count-mismatch');
    }
    g.push(gate('dataset-provenance', r, { name: ds.name || null, frames: ds.frames, labels: ds.labels, subjects: ds.subjects, subjectIdsListed: Array.isArray(ds.subjectIds) }));
  }
  // 9) sample-size
  {
    const r = [];
    if (!(Number.isInteger(ds.subjects) && ds.subjects >= T.minSubjects)) r.push(`too-few-subjects(<${T.minSubjects})`);
    const auVals = ds.auPositiveEvents ? Object.values(ds.auPositiveEvents) : null;
    if (!auVals || auVals.length === 0) r.push('missing-au-positive-events');
    else if (auVals.some((v) => !(Number.isFinite(v) && v >= T.minAuPositiveEvents))) r.push(`au-positive-events-below-${T.minAuPositiveEvents}`);
    const emVals = ds.emotionCounts ? Object.values(ds.emotionCounts) : null;
    if (!emVals || emVals.length === 0) r.push('missing-emotion-counts');
    else if (emVals.some((v) => !(Number.isFinite(v) && v >= T.minPerEmotionClass))) r.push(`emotion-class-below-${T.minPerEmotionClass}`);
    g.push(gate('sample-size', r, { subjects: ds.subjects, minSubjects: T.minSubjects, minAuPositiveEvents: T.minAuPositiveEvents, minPerEmotionClass: T.minPerEmotionClass }));
  }
  // 10) annotation-package
  {
    const r = [];
    if (an.raters.length < T.minRaters) r.push(`too-few-raters(<${T.minRaters})`);
    if (an.raters.some((x) => !isMeaningful(x.id))) r.push('invalid-rater-id');
    const ids = an.raters.map((x) => x.id).filter((x) => x.length > 0);
    if (new Set(ids).size !== ids.length) r.push('duplicate-rater-id');
    if (an.raters.some((x) => x.independent !== true)) r.push('raters-not-independent');
    if (!(Number.isInteger(an.items) && an.items >= T.minAnnotationItems)) r.push(`too-few-annotation-items(<${T.minAnnotationItems})`);
    if (!HASH_RE.test(an.agreementReportSha256)) r.push('missing-agreement-report');
    if (an.adjudicated !== true) r.push('adjudication-not-complete');
    else if (!isMeaningful(an.adjudicationMethod)) r.push('missing-adjudication-method');
    g.push(gate('annotation-package', r, { raters: an.raters.length, minRaters: T.minRaters, items: an.items, minAnnotationItems: T.minAnnotationItems, agreementReport: HASH_RE.test(an.agreementReportSha256), adjudicated: an.adjudicated }));
  }
  // 11) preregistration
  {
    const r = [];
    if (!isMeaningful(pre.registrationId)) r.push('missing-registration-id');
    if (!HASH_RE.test(pre.hash)) r.push('invalid-preregistration-hash');
    if (parseDateMs(pre.frozenAt) == null) r.push('invalid-preregistration-date');
    g.push(gate('preregistration', r, { registrationId: pre.registrationId || null, hashValid: HASH_RE.test(pre.hash), frozenAt: pre.frozenAt || null }));
  }
  // 12) frozen-split
  {
    const r = [];
    if (!HASH_RE.test(spl.manifestSha256)) r.push('invalid-split-manifest-sha256');
    if (!isMeaningful(spl.seed)) r.push('missing-split-seed');
    if (spl.frozen !== true) r.push('split-not-frozen');
    const parts = new Set(spl.parts.map((x) => x.toLowerCase()));
    if (!(parts.has('train') && parts.has('val') && parts.has('test'))) r.push('missing-split-parts');
    if (spl.subjectDisjoint !== true) r.push('split-subjects-not-disjoint');
    if (parseDateMs(spl.testFrozenAt) == null) r.push('invalid-test-freeze-date');
    g.push(gate('frozen-split', r, { manifestSha256Valid: HASH_RE.test(spl.manifestSha256), seed: spl.seed || null, frozen: spl.frozen, parts: spl.parts, subjectDisjoint: spl.subjectDisjoint, testFrozenAt: spl.testFrozenAt || null }));
  }
  // 13) exclusions-discipline
  {
    const r = [];
    for (const e of m.exclusions) {
      if (!isMeaningful(e.subject) || !isMeaningful(e.reason)) { r.push('invalid-exclusion-entry'); break; }
    }
    if (m.exclusions.some((e) => isMeaningful(e.subject) && isMeaningful(e.reason) && e.beforeFreeze !== true && e.documentedAfterFreeze !== true)) {
      r.push('undocumented-post-freeze-exclusion');
    }
    g.push(gate('exclusions-discipline', r, { count: m.exclusions.length, postFreezeDocumented: m.exclusions.filter((e) => e.documentedAfterFreeze && e.beforeFreeze !== true).length }));
  }
  // 14) governance-review（人工复核签署；不替代真实伦理审查）
  {
    const r = [];
    if (!isMeaningful(m.review.reviewedBy)) r.push('missing-reviewer');
    if (!isMeaningful(m.review.reviewerRole)) r.push('missing-reviewer-role');
    if (parseDateMs(m.review.reviewedAt) == null) r.push('invalid-review-date');
    g.push(gate('governance-review', r, { reviewedBy: m.review.reviewedBy || null, reviewerRole: m.review.reviewerRole || null, reviewedAt: m.review.reviewedAt || null }));
  }

  const failedGates = g.filter((x) => !x.passed).map((x) => x.id);
  const passedGates = g.length - failedGates.length;
  return {
    available: true, reason: null, schema: ACC02_READINESS_DEFAULTS.schema,
    thresholds: T, gates: g, passedGates, failedGates,
    intakeReady: g.length === INTAKE_GATE_IDS.length && failedGates.length === 0,
    warnings: [...tWarnings],
  };
}

/**
 * 完整接入预检：规范化 → 14 道门禁 → 哈希/阻断项/声明。
 * 返回值 `realDataVerified` 恒为 false、`requiresHumanReview` 恒为 true；`intakeReady` 仅表示可提交人工复核。
 */
export function auditAcc02Readiness(input, opts = {}) {
  const norm = normalizeIntakeManifest(input);
  const base = {
    schema: ACC02_READINESS_DEFAULTS.schema,
    version: ACC02_READINESS_DEFAULTS.version,
    evidenceLevel: ACC02_READINESS_DEFAULTS.evidenceLevel,
    noAccuracyClaim: true,
    realDataVerified: false,
    requiresHumanReview: true,
    caveat: ACC02_READINESS_DEFAULTS.caveat,
    note: '本报告为 ACC-02 真实数据接入的“材料齐备度预检”，intakeReady=true 仅表示可提交人工伦理/数据治理复核；不代表真实数据验证完成、真实准确率、风险保证或诊断/测谎结论。',
  };
  if (!norm.available || !norm.manifest) {
    const { thresholds } = resolveThresholds(opts);
    return {
      ...base, available: false, reason: norm.reason || 'invalid-manifest', status: 'unavailable',
      intakeReady: false, studyId: null, protocolVersion: null, datasetName: null, manifestSha256: null,
      totalGates: INTAKE_GATE_IDS.length, passedGates: 0, failedGates: [], blockers: [norm.reason || 'invalid-manifest'],
      gates: [], thresholds, warnings: [], normalizationIssues: [],
    };
  }
  const ev = evaluateReadinessGates(norm.manifest, opts);
  const failed = ev.gates.filter((x) => !x.passed);
  const blockers = [];
  for (const x of failed) for (const r of x.reasons) blockers.push(`${x.id}:${r}`);
  const warnings = [...norm.warnings, ...ev.warnings];
  if (norm.manifest.exclusions.some((e) => e.beforeFreeze !== true && e.documentedAfterFreeze === true)) warnings.push('post-freeze-exclusion-documented');
  return {
    ...base,
    available: true,
    reason: ev.intakeReady ? null : 'readiness-gates-failed',
    status: ev.intakeReady ? 'ready-for-human-review' : 'not-ready',
    intakeReady: ev.intakeReady,
    studyId: norm.manifest.studyId || null,
    protocolVersion: norm.manifest.protocolVersion || null,
    datasetName: norm.manifest.dataset.name || null,
    manifestSha256: hashIntakeManifest(norm.manifest),
    totalGates: ev.gates.length,
    passedGates: ev.passedGates,
    failedGates: ev.failedGates,
    blockers,
    gates: ev.gates,
    thresholds: ev.thresholds,
    warnings,
    normalizationIssues: norm.issues,
  };
}

/** 报告摘要（独立于完整 gate 明细的紧凑视图）；非法报告返回 available:false。 */
export function summarizeReadiness(report) {
  const base = {
    schema: ACC02_READINESS_DEFAULTS.summarySchema, version: 1,
    evidenceLevel: ACC02_READINESS_DEFAULTS.evidenceLevel, noAccuracyClaim: true,
    realDataVerified: false, requiresHumanReview: true,
    available: false, reason: 'invalid-report',
  };
  if (!isObj(report) || report.schema !== ACC02_READINESS_DEFAULTS.schema || !Array.isArray(report.gates)) return base;
  return {
    ...base, available: true, reason: null,
    studyId: report.studyId ?? null,
    protocolVersion: report.protocolVersion ?? null,
    datasetName: report.datasetName ?? null,
    manifestSha256: report.manifestSha256 ?? null,
    status: report.status ?? 'unavailable',
    intakeReady: report.intakeReady === true,
    totalGates: report.totalGates ?? report.gates.length,
    passedGates: report.passedGates ?? report.gates.filter((g) => g && g.passed === true).length,
    failedGates: Array.isArray(report.failedGates) ? report.failedGates.slice() : report.gates.filter((g) => !g || g.passed !== true).map((g) => g && g.id),
    blockers: Array.isArray(report.blockers) ? report.blockers.slice() : [],
    warnings: Array.isArray(report.warnings) ? report.warnings.slice() : [],
  };
}

/** 确定性 Markdown 报告（中文）；仅接受 microx-acc02-readiness 报告。 */
export function renderAcc02ReadinessMarkdown(report) {
  const base = { schema: ACC02_READINESS_DEFAULTS.markdownSchema, version: 1, available: false, reason: 'invalid-report', lines: [], markdown: '', lineCount: 0 };
  if (!isObj(report) || report.schema !== ACC02_READINESS_DEFAULTS.schema || !Array.isArray(report.gates)) return base;
  const lines = [];
  lines.push('# ACC-02 真实数据接入预检报告');
  lines.push('');
  lines.push('> 边界：本报告只核对接入材料字段是否齐备、格式与阈值是否满足；不验证伦理批件/同意书/数据来源真实性，不代表真实数据验证完成、真实准确率、风险保证或诊断/测谎结论。');
  lines.push('');
  lines.push('## 概要');
  lines.push(`- 研究标识：${report.studyId ?? '（缺失）'}（协议版本：${report.protocolVersion ?? '（缺失）'}）`);
  lines.push(`- 数据集：${report.datasetName ?? '（缺失）'}`);
  lines.push(`- 清单指纹（SHA-256）：${report.manifestSha256 ?? '（不可用）'}`);
  lines.push(`- 门禁通过：${report.passedGates}/${report.totalGates}`);
  lines.push(`- 预检结论：${report.intakeReady === true ? '材料齐备，可提交人工伦理/数据治理复核（intakeReady=true）' : '未就绪（intakeReady=false，存在阻断项）'}`);
  lines.push(`- 状态：${report.status ?? 'unavailable'}`);
  lines.push(`- 真实数据验证（realDataVerified）：${report.realDataVerified === true ? 'true' : 'false（恒为 false）'}`);
  lines.push(`- 需要人工复核（requiresHumanReview）：${report.requiresHumanReview === true ? 'true' : 'false'}`);
  lines.push(`- 证据级别：${report.evidenceLevel ?? ACC02_READINESS_DEFAULTS.evidenceLevel}`);
  lines.push('');
  lines.push(`## 门禁结果（${report.passedGates}/${report.totalGates}）`);
  lines.push('| 门禁 | 标题 | 结果 | 未通过原因 |');
  lines.push('|---|---|---|---|');
  for (const g of report.gates) {
    const title = String((g && g.title) || (g && g.id) || '').replace(/\|/g, '\\|');
    const reasons = g && Array.isArray(g.reasons) && g.reasons.length ? g.reasons.join(', ') : '—';
    lines.push(`| ${g && g.id ? g.id : ''} | ${title} | ${g && g.passed === true ? '通过' : '未通过'} | ${reasons} |`);
  }
  lines.push('');
  lines.push('## 阻断项');
  const blockers = Array.isArray(report.blockers) ? report.blockers : [];
  if (blockers.length === 0) lines.push('- 无（intakeReady=true 仍需人工伦理/数据治理复核，不代表真实数据验证完成）');
  else for (const b of blockers) lines.push(`- ${b}`);
  lines.push('');
  lines.push('## 声明');
  lines.push(report.caveat || ACC02_READINESS_DEFAULTS.caveat);
  const markdown = lines.join('\n');
  return { ...base, available: true, reason: null, lines, markdown, lineCount: lines.length };
}

/** 生成空白 ACC-02 接入清单模板（占位符，须由真实项目逐项填写；每次返回全新对象）。 */
export function buildIntakeTemplate(opts = {}) {
  const o = isObj(opts) ? opts : {};
  return {
    schema: ACC02_READINESS_DEFAULTS.intakeSchema,
    version: ACC02_READINESS_DEFAULTS.intakeVersion,
    studyId: isStr(o.studyId) ? o.studyId.trim() : '',
    protocolVersion: '',
    title: '',
    templateNote: 'ACC-02 数据接收清单模板：所有字段须由真实项目填写，不得用占位符/合成数据或夹具冒充真实数据；本模板不代表真实验证。',
    dataUse: {
      consentVersion: '',
      consentObtained: false,
      consentObtainedAt: '',
      ethicsApprovalId: '',
      ethicsApproved: false,
      ethicsApprovedAt: '',
      deidentified: false,
      rawFaceFramesRetained: false,
      dataUseScope: '',
      license: '',
      retentionDays: null,
    },
    dataset: {
      name: '',
      sha256: '',
      syntheticOnly: true,
      fixtureOnly: false,
      subjects: null,
      subjectIds: null,
      frames: null,
      labels: null,
      auKeys: [],
      auPositiveEvents: {},
      emotionCounts: {},
    },
    annotations: {
      raters: [],
      items: null,
      agreementReportSha256: '',
      adjudicated: false,
      adjudicationMethod: '',
    },
    preregistration: { registrationId: '', hash: '', frozenAt: '' },
    split: { manifestSha256: '', seed: '', frozen: false, parts: ['train', 'val', 'test'], subjectDisjoint: false, testFrozenAt: '' },
    exclusions: [],
    review: { reviewedBy: '', reviewerRole: '', reviewedAt: '' },
  };
}
