/**
 * tests/acc02_readiness_tools.mjs — ACC-02 真实数据接入预检工具回归（第一百零三批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  - assets/js/acc02-readiness.js：默认值/门禁清单/模板、完整合成夹具 14/14 门禁通过（intakeReady=true 但
 *    realDataVerified 恒为 false、requiresHumanReview=true）、14 道门禁逐条单因失败矩阵（含原因码与阻断项）、
 *    阈值覆盖与非法阈值回退、规范化/哈希确定性（未知字段忽略、键序无关、语义变更改哈希、非对象退化）、
 *    summarizeReadiness 与确定性 Markdown 渲染；
 *  - scripts/acc02_readiness.mjs：audit/markdown/template 正向、--out 与 stdout 逐字节一致、阈值选项、
 *    --require-ready 退出码 1（仍输出报告）、默认不因未就绪失败（退出 0）、模板审计未就绪、
 *    参数/文件/JSON/顶层类型错误退出 2 且 stdout 为空、--help 退出 0；
 *  - 接线静态契约：package.json acc02:readiness、index.js 9 符号重导出、sw.js 预缓存、run-all、ci.yml、docs/API.md、路线图、README。
 * 说明：夹具为合成测试数据（dummy 研究 ID/哈希），只验证工具链与声明边界；不代表真实伦理审批、真实数据验证或准确率结论。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACC02_READINESS_DEFAULTS,
  INTAKE_GATE_IDS,
  hashIntakeManifest,
  normalizeIntakeManifest,
  evaluateReadinessGates,
  auditAcc02Readiness,
  summarizeReadiness,
  renderAcc02ReadinessMarkdown,
  buildIntakeTemplate,
} from '../assets/js/acc02-readiness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'acc02_readiness.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-acc02-'));
const H = (c) => c.repeat(64);
const clone = (x) => JSON.parse(JSON.stringify(x));

// 合成测试夹具（dummy 研究/伦理/哈希；不是真实人类数据）
function makeCleanManifest() {
  return {
    schema: 'microx-acc02-intake', version: 1,
    studyId: 'TEST-FIXTURE-STUDY-001', protocolVersion: 'v1.0-test-fixture',
    title: 'synthetic test fixture only (not real human data)',
    dataUse: {
      consentVersion: 'ICF-v1.0', consentObtained: true, consentObtainedAt: '2026-12-01T00:00:00.000Z',
      ethicsApprovalId: 'TEST-FIXTURE-IRB-001', ethicsApproved: true, ethicsApprovedAt: '2026-11-20T00:00:00.000Z',
      deidentified: true, rawFaceFramesRetained: false,
      dataUseScope: 'research-only-test-fixture', license: 'CC-BY-4.0-TEST-FIXTURE', retentionDays: 365,
    },
    dataset: {
      name: 'fixture-dataset', sha256: H('a'), syntheticOnly: false, fixtureOnly: false,
      subjects: 30, frames: 3600, labels: 240,
      subjectIds: Array.from({ length: 30 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`),
      auKeys: ['AU4', 'AU12'], auPositiveEvents: { AU4: 120, AU12: 150 }, emotionCounts: { joy: 40, stress: 40 },
    },
    annotations: {
      raters: [{ id: 'R1', independent: true, items: 60 }, { id: 'R2', independent: true, items: 60 }],
      items: 60, agreementReportSha256: H('b'), adjudicated: true, adjudicationMethod: 'third-rater-consensus',
    },
    preregistration: { registrationId: 'TEST-FIXTURE-PREREG-001', hash: H('c'), frozenAt: '2026-12-05T00:00:00.000Z' },
    split: { manifestSha256: H('d'), seed: '42', frozen: true, parts: ['train', 'val', 'test'], subjectDisjoint: true, testFrozenAt: '2026-12-10T00:00:00.000Z' },
    exclusions: [{ subject: 'S99', reason: 'withdrawn-before-freeze', beforeFreeze: true }],
    review: { reviewedBy: 'Test Reviewer', reviewerRole: 'data-governance', reviewedAt: '2026-12-12T00:00:00.000Z' },
  };
}

function reverseKeys(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(reverseKeys);
  const out = {};
  for (const k of Object.keys(v).reverse()) out[k] = reverseKeys(v[k]);
  return out;
}

const cleanPath = path.join(tmp, 'clean-fixture.json');
fs.writeFileSync(cleanPath, JSON.stringify(makeCleanManifest(), null, 2), 'utf8');

try {
  // 1) 默认值/门禁清单/模板
  try {
    const D = ACC02_READINESS_DEFAULTS;
    const tpl = buildIntakeTemplate({ studyId: 'TEST-TPL-001' });
    const tpl2 = buildIntakeTemplate();
    tpl.dataUse.consentVersion = 'mutated-in-test';
    const tpl3 = buildIntakeTemplate();
    const ta = auditAcc02Readiness(buildIntakeTemplate({ studyId: 'T' }));
    const expectedFailed = INTAKE_GATE_IDS.filter((id) => id !== 'exclusions-discipline');
    const ok = Object.isFrozen(D) && Object.isFrozen(D.thresholds) && Object.isFrozen(D.limits) && Object.isFrozen(D.gateIds)
      && D.schema === 'microx-acc02-readiness' && D.version === 1 && D.intakeSchema === 'microx-acc02-intake' && D.intakeVersion === 1
      && D.evidenceLevel === 'synthetic_or_toolchain_only'
      && D.thresholds.minSubjects === 30 && D.thresholds.minAuPositiveEvents === 100 && D.thresholds.minPerEmotionClass === 30
      && D.thresholds.minRaters === 2 && D.thresholds.minAnnotationItems === 20 && D.limits.maxRetentionDays === 3650
      && INTAKE_GATE_IDS.length === 14 && INTAKE_GATE_IDS[0] === 'manifest-identity' && INTAKE_GATE_IDS[6] === 'real-data-source' && INTAKE_GATE_IDS[13] === 'governance-review'
      && /realDataVerified/.test(D.caveat) && /不构成真实数据验证/.test(D.caveat)
      && tpl.schema === 'microx-acc02-intake' && tpl.version === 1 && tpl.studyId === 'TEST-TPL-001' && tpl2.studyId === ''
      && tpl2.dataUse.consentObtained === false && tpl2.dataUse.deidentified === false && tpl2.dataUse.rawFaceFramesRetained === false
      && tpl2.dataset.syntheticOnly === true && tpl2.dataset.fixtureOnly === false && tpl2.dataset.subjects === null
      && Array.isArray(tpl2.annotations.raters) && tpl2.annotations.raters.length === 0 && tpl2.annotations.adjudicated === false
      && tpl2.split.parts.join(',') === 'train,val,test' && tpl2.split.frozen === false && Array.isArray(tpl2.exclusions) && tpl2.exclusions.length === 0
      && tpl3.dataUse.consentVersion === '' && tpl2.templateNote.includes('模板') && JSON.stringify(buildIntakeTemplate()) === JSON.stringify(tpl2)
      && ta.available === true && ta.intakeReady === false && ta.status === 'not-ready' && ta.reason === 'readiness-gates-failed'
      && ta.totalGates === 14 && ta.passedGates === 1 && ta.failedGates.length === 13
      && JSON.stringify([...ta.failedGates].sort()) === JSON.stringify([...expectedFailed].sort())
      && ta.gates.find((g) => g.id === 'real-data-source').reasons.includes('synthetic-data-not-acc02')
      && ta.blockers.includes('manifest-identity:missing-protocol-version') && ta.realDataVerified === false && ta.requiresHumanReview === true
      && ta.noAccuracyClaim === true && ta.evidenceLevel === 'synthetic_or_toolchain_only';
    if (!ok) throw new Error(JSON.stringify({ D, tpl2, ta: { intakeReady: ta.intakeReady, passed: ta.passedGates, failed: ta.failedGates, blockers: ta.blockers.slice(0, 5) } }));
    check('默认值/门禁清单/模板：冻结默认阈值（30/100/30/2/20、留存上限 3650 天）、14 道门禁 ID 顺序固定、caveat 明示不构成真实数据验证；buildIntakeTemplate 返回全新占位清单（syntheticOnly=true、全 boolean false、raters/exclusions 为空、parts=[train,val,test]）；模板审计 available=true、intakeReady=false、13 道门禁未通过（exclusions-discipline 空列表通过）、realDataVerified=false/requiresHumanReview=true', true);
  } catch (err) {
    check('默认值/门禁清单/模板（合成夹具）', false, String(err.message || err));
  }

  // 2) 完整合成夹具：14/14 门禁通过、哈希与确定性
  try {
    const m = makeCleanManifest();
    const r1 = auditAcc02Readiness(m);
    const r2 = auditAcc02Readiness(m);
    const r3 = auditAcc02Readiness(JSON.parse(JSON.stringify(m)));
    const ok = r1.available === true && r1.intakeReady === true && r1.status === 'ready-for-human-review' && r1.reason === null
      && r1.totalGates === 14 && r1.passedGates === 14 && r1.failedGates.length === 0 && r1.blockers.length === 0
      && r1.gates.length === 14 && r1.gates.every((g) => g.passed === true && g.reasons.length === 0 && typeof g.title === 'string')
      && r1.gates.map((g) => g.id).join(',') === INTAKE_GATE_IDS.join(',')
      && r1.studyId === 'TEST-FIXTURE-STUDY-001' && r1.protocolVersion === 'v1.0-test-fixture' && r1.datasetName === 'fixture-dataset'
      && /^[0-9a-f]{64}$/.test(r1.manifestSha256) && r1.manifestSha256 === hashIntakeManifest(m)
      && r1.realDataVerified === false && r1.requiresHumanReview === true && r1.noAccuracyClaim === true
      && r1.evidenceLevel === 'synthetic_or_toolchain_only' && /不构成真实数据验证/.test(r1.caveat)
      && r1.thresholds.minSubjects === 30 && r1.warnings.length === 0
      && JSON.stringify(r1) === JSON.stringify(r2) && JSON.stringify(r1) === JSON.stringify(r3)
      && normalizeIntakeManifest(m).available === true && normalizeIntakeManifest(m).issues.length === 0;
    if (!ok) throw new Error(JSON.stringify({ intakeReady: r1.intakeReady, failed: r1.failedGates, blockers: r1.blockers, sha: r1.manifestSha256, det: JSON.stringify(r1) === JSON.stringify(r2) }));
    check('完整合成夹具：14/14 门禁通过、intakeReady=true、status=ready-for-human-review、blockers 为空；realDataVerified 恒为 false、requiresHumanReview=true、noAccuracyClaim=true；manifestSha256 为 64 位小写 hex 且等于 hashIntakeManifest；同输入/JSON 往返审计报告逐字节确定性一致', true);
  } catch (err) {
    check('完整合成夹具：14/14 门禁通过与哈希/确定性', false, String(err.message || err));
  }

  // 3) 14 道门禁逐条单因失败矩阵
  try {
    const cases = [
      ['manifest-identity', 'schema-mismatch', (m) => { m.schema = 'other'; }],
      ['manifest-identity', 'version-unsupported', (m) => { m.version = 2; }],
      ['manifest-identity', 'missing-study-id', (m) => { m.studyId = 'TBD'; }],
      ['manifest-identity', 'missing-protocol-version', (m) => { m.protocolVersion = ''; }],
      ['consent', 'consent-not-obtained', (m) => { m.dataUse.consentObtained = false; }],
      ['consent', 'missing-consent-version', (m) => { m.dataUse.consentVersion = '待定'; }],
      ['consent', 'invalid-consent-date', (m) => { m.dataUse.consentObtainedAt = 'not-a-date'; }],
      ['ethics-approval', 'ethics-not-approved', (m) => { m.dataUse.ethicsApproved = false; }],
      ['ethics-approval', 'missing-ethics-approval-id', (m) => { m.dataUse.ethicsApprovalId = '  '; }],
      ['ethics-approval', 'invalid-ethics-date', (m) => { m.dataUse.ethicsApprovedAt = 'bad-date'; }],
      ['deidentification', 'not-deidentified', (m) => { m.dataUse.deidentified = false; }],
      ['deidentification', 'raw-face-frames-retained', (m) => { m.dataUse.rawFaceFramesRetained = true; }],
      ['data-license', 'missing-data-license', (m) => { m.dataUse.license = ''; }],
      ['data-license', 'missing-data-use-scope', (m) => { m.dataUse.dataUseScope = 'TBD'; }],
      ['retention', 'retention-out-of-range', (m) => { m.dataUse.retentionDays = -1; }],
      ['retention', 'retention-out-of-range', (m) => { m.dataUse.retentionDays = 5000; }],
      ['retention', 'invalid-retention-days', (m) => { m.dataUse.retentionDays = 1.5; }],
      ['real-data-source', 'synthetic-data-not-acc02', (m) => { m.dataset.syntheticOnly = true; }],
      ['real-data-source', 'synthetic-data-not-acc02', (m) => { delete m.dataset.syntheticOnly; }],
      ['real-data-source', 'fixture-data-not-acc02', (m) => { m.dataset.fixtureOnly = true; }],
      ['real-data-source', 'invalid-dataset-sha256', (m) => { m.dataset.sha256 = 'abc'; }],
      ['dataset-provenance', 'missing-dataset-name', (m) => { m.dataset.name = ''; }],
      ['dataset-provenance', 'invalid-frame-count', (m) => { m.dataset.frames = 0; }],
      ['dataset-provenance', 'invalid-label-count', (m) => { m.dataset.labels = 0; }],
      ['dataset-provenance', 'invalid-subject-count', (m) => { m.dataset.subjects = 0; }],
      ['dataset-provenance', 'invalid-subject-id', (m) => { m.dataset.subjectIds[0] = ' '; }],
      ['dataset-provenance', 'duplicate-subject-id', (m) => { m.dataset.subjectIds[1] = m.dataset.subjectIds[0]; }],
      ['dataset-provenance', 'subject-count-mismatch', (m) => { m.dataset.subjectIds.pop(); }],
      ['sample-size', 'too-few-subjects(<30)', (m) => { m.dataset.subjects = 29; m.dataset.subjectIds.pop(); }],
      ['sample-size', 'au-positive-events-below-100', (m) => { m.dataset.auPositiveEvents.AU4 = 99; }],
      ['sample-size', 'missing-au-positive-events', (m) => { m.dataset.auPositiveEvents = {}; }],
      ['sample-size', 'emotion-class-below-30', (m) => { m.dataset.emotionCounts.joy = 29; }],
      ['sample-size', 'missing-emotion-counts', (m) => { delete m.dataset.emotionCounts; }],
      ['annotation-package', 'too-few-raters(<2)', (m) => { m.annotations.raters = [m.annotations.raters[0]]; }],
      ['annotation-package', 'invalid-rater-id', (m) => { m.annotations.raters[0].id = ''; }],
      ['annotation-package', 'duplicate-rater-id', (m) => { m.annotations.raters[1].id = m.annotations.raters[0].id; }],
      ['annotation-package', 'raters-not-independent', (m) => { m.annotations.raters[0].independent = false; }],
      ['annotation-package', 'too-few-annotation-items(<20)', (m) => { m.annotations.items = 19; }],
      ['annotation-package', 'missing-agreement-report', (m) => { m.annotations.agreementReportSha256 = 'xyz'; }],
      ['annotation-package', 'adjudication-not-complete', (m) => { m.annotations.adjudicated = false; }],
      ['annotation-package', 'missing-adjudication-method', (m) => { m.annotations.adjudicationMethod = ''; }],
      ['preregistration', 'missing-registration-id', (m) => { m.preregistration.registrationId = ''; }],
      ['preregistration', 'invalid-preregistration-hash', (m) => { m.preregistration.hash = 'abc'; }],
      ['preregistration', 'invalid-preregistration-date', (m) => { m.preregistration.frozenAt = 'yesterday-ish'; }],
      ['frozen-split', 'invalid-split-manifest-sha256', (m) => { m.split.manifestSha256 = ''; }],
      ['frozen-split', 'missing-split-seed', (m) => { m.split.seed = ''; }],
      ['frozen-split', 'split-not-frozen', (m) => { m.split.frozen = false; }],
      ['frozen-split', 'missing-split-parts', (m) => { m.split.parts = ['train', 'test']; }],
      ['frozen-split', 'split-subjects-not-disjoint', (m) => { m.split.subjectDisjoint = false; }],
      ['frozen-split', 'invalid-test-freeze-date', (m) => { m.split.testFrozenAt = 'bad'; }],
      ['exclusions-discipline', 'invalid-exclusion-entry', (m) => { m.exclusions = [{ subject: 'S99', reason: '', beforeFreeze: true }]; }],
      ['exclusions-discipline', 'undocumented-post-freeze-exclusion', (m) => { m.exclusions = [{ subject: 'S99', reason: 'post-hoc', beforeFreeze: false }]; }],
      ['governance-review', 'missing-reviewer', (m) => { m.review.reviewedBy = ''; }],
      ['governance-review', 'missing-reviewer-role', (m) => { m.review.reviewerRole = 'TBD'; }],
      ['governance-review', 'invalid-review-date', (m) => { m.review.reviewedAt = 'nope'; }],
    ];
    const bad = [];
    const gateSet = new Set();
    for (const [gateId, reason, mutate] of cases) {
      const m = makeCleanManifest();
      mutate(m);
      const r = auditAcc02Readiness(m);
      const g = r.gates.find((x) => x.id === gateId);
      const blocker = r.blockers.find((b) => b.startsWith(`${gateId}:`));
      if (!(r.available === true && r.intakeReady === false && r.status === 'not-ready' && r.reason === 'readiness-gates-failed'
        && Array.isArray(r.failedGates) && r.failedGates.includes(gateId)
        && g && g.passed === false && g.reasons.some((x) => x.includes(reason))
        && blocker && blocker.includes(reason) && r.passedGates === 14 - r.failedGates.length)) {
        bad.push({ gateId, reason, failed: r.failedGates, gateReasons: g && g.reasons, blocker });
      }
      gateSet.add(gateId);
    }
    // 已记录的冻结后剔除可放行但产生 warning
    const post = makeCleanManifest();
    post.exclusions = [{ subject: 'S99', reason: 'post-freeze-data-error', beforeFreeze: false, documentedAfterFreeze: true }];
    const rPost = auditAcc02Readiness(post);
    const okPost = rPost.intakeReady === true && rPost.warnings.includes('post-freeze-exclusion-documented');
    // 未记录 beforeFreeze 的普通剔除（beforeFreeze 缺省 false 且未 documented）也应拦截
    const postUndoc = makeCleanManifest();
    postUndoc.exclusions = [{ subject: 'S99', reason: 'no-flag', beforeFreeze: false }];
    const okUndoc = auditAcc02Readiness(postUndoc).failedGates.includes('exclusions-discipline');
    const ok = bad.length === 0 && gateSet.size === 14 && okPost && okUndoc;
    if (!ok) throw new Error(JSON.stringify({ badCount: bad.length, bad: bad.slice(0, 5), coveredGates: gateSet.size, okPost, okUndoc }));
    check(`14 道门禁单因失败矩阵（${cases.length} 个变异场景 + 已记录/未记录冻结后剔除）：每个场景 intakeReady=false、对应门禁未通过且原因码/阻断项正确、passedGates 与 failedGates 自洽；已记录的冻结后剔除放行并产生 post-freeze-exclusion-documented 告警`, true);
  } catch (err) {
    check('14 道门禁单因失败矩阵（合成夹具）', false, String(err.message || err));
  }

  // 4) 阈值覆盖、非法阈值回退与 evaluateReadinessGates 直调
  try {
    const m = makeCleanManifest();
    const rSubject = auditAcc02Readiness(m, { minSubjects: 31 });
    const rExact = auditAcc02Readiness(m, { minSubjects: 30 });
    const rAu = auditAcc02Readiness(m, { minAuPositiveEvents: 121 });
    const rEmo = auditAcc02Readiness(m, { minPerEmotionClass: 41 });
    const rRat = auditAcc02Readiness(m, { minRaters: 3 });
    const rAnn = auditAcc02Readiness(m, { minAnnotationItems: 61 });
    const rBad = auditAcc02Readiness(m, { minSubjects: 0, minRaters: -2, minAnnotationItems: 'abc', minAuPositiveEvents: 1.5 });
    const ev = evaluateReadinessGates(m, { minSubjects: 40 });
    const ok = rSubject.intakeReady === false && rSubject.failedGates.join(',') === 'sample-size'
      && rSubject.gates.find((g) => g.id === 'sample-size').reasons.includes('too-few-subjects(<31)')
      && rSubject.thresholds.minSubjects === 31 && rSubject.warnings.includes('threshold-overridden:minSubjects')
      && rExact.intakeReady === true && rExact.thresholds.minSubjects === 30 && !rExact.warnings.includes('threshold-overridden:minSubjects')
      && rAu.intakeReady === false && rAu.gates.find((g) => g.id === 'sample-size').reasons.includes('au-positive-events-below-121')
      && rEmo.intakeReady === false && rEmo.gates.find((g) => g.id === 'sample-size').reasons.includes('emotion-class-below-41')
      && rRat.intakeReady === false && rRat.gates.find((g) => g.id === 'annotation-package').reasons.includes('too-few-raters(<3)') && rRat.failedGates.join(',') === 'annotation-package'
      && rAnn.intakeReady === false && rAnn.gates.find((g) => g.id === 'annotation-package').reasons.includes('too-few-annotation-items(<61)') && rAnn.failedGates.join(',') === 'annotation-package'
      && rBad.intakeReady === true && rBad.thresholds.minSubjects === 30 && rBad.thresholds.minRaters === 2 && rBad.thresholds.minAnnotationItems === 20 && rBad.thresholds.minAuPositiveEvents === 100
      && rBad.warnings.includes('invalid-threshold-ignored:minSubjects') && rBad.warnings.includes('invalid-threshold-ignored:minRaters') && rBad.warnings.includes('invalid-threshold-ignored:minAnnotationItems') && rBad.warnings.includes('invalid-threshold-ignored:minAuPositiveEvents')
      && ev.available === true && ev.intakeReady === false && ev.failedGates.join(',') === 'sample-size' && ev.thresholds.minSubjects === 40 && ev.gates.length === 14 && ev.passedGates === 13;
    if (!ok) throw new Error(JSON.stringify({ rSubject: { ready: rSubject.intakeReady, failed: rSubject.failedGates, warnings: rSubject.warnings }, rAu: rAu.failedGates, rRat: rRat.failedGates, rAnn: rAnn.failedGates, rBad: { ready: rBad.intakeReady, th: rBad.thresholds, w: rBad.warnings }, ev: { ready: ev.intakeReady, failed: ev.failedGates } }));
    check('阈值与选项：minSubjects 31 触发 too-few-subjects(<31)、30 原值通过；minAuPositiveEvents 121/minPerEmotionClass 41/minRaters 3/minAnnotationItems 61 各触发对应原因码；非法阈值（0/-2/abc/1.5）回退默认并告警 invalid-threshold-ignored:<key>；evaluateReadinessGates 直调返回 14 门禁/13 通过/1 失败与覆盖阈值', true);
  } catch (err) {
    check('阈值与选项（合成夹具）', false, String(err.message || err));
  }

  // 5) 规范化与哈希：未知字段忽略/键序无关/语义变更/非对象退化
  try {
    const m = makeCleanManifest();
    const baseHash = hashIntakeManifest(m);
    const withExtra = makeCleanManifest();
    withExtra.extraUnknown = { nested: [1, 2, 3] };
    withExtra.dataUse.extraNote = 'ignored';
    const reversed = reverseKeys(makeCleanManifest());
    const renamed = makeCleanManifest();
    renamed.studyId = 'TEST-FIXTURE-STUDY-002';
    const changedFrames = makeCleanManifest();
    changedFrames.dataset.frames += 1;
    const upperHash = makeCleanManifest();
    upperHash.dataset.sha256 = `sha256:${H('A').toUpperCase()}`;
    const n = normalizeIntakeManifest(m);
    n.manifest.dataset.subjectIds.push('X');
    n.manifest.dataUse.license = 'mutated';
    const rawStill = makeCleanManifest();
    // 非法/非对象退化
    const nBad = normalizeIntakeManifest(null);
    const nArr = normalizeIntakeManifest([]);
    const nShape = normalizeIntakeManifest({ schema: 'x', version: 9, dataUse: 'bad' });
    const auditBad = auditAcc02Readiness(null);
    const evBad = evaluateReadinessGates(undefined);
    const ok = /^[0-9a-f]{64}$/.test(baseHash)
      && hashIntakeManifest(withExtra) === baseHash && JSON.stringify(auditAcc02Readiness(withExtra)) === JSON.stringify(auditAcc02Readiness(m))
      && hashIntakeManifest(reversed) === baseHash && JSON.stringify(auditAcc02Readiness(reversed)) === JSON.stringify(auditAcc02Readiness(m))
      && hashIntakeManifest(renamed) !== baseHash && hashIntakeManifest(changedFrames) !== baseHash
      && hashIntakeManifest(upperHash) === baseHash
      && hashIntakeManifest(null) === null && hashIntakeManifest([]) === null && hashIntakeManifest('x') === null && hashIntakeManifest(42) === null
      && n.available === true && n.manifest !== m && n.manifest.dataset.subjectIds !== m.dataset.subjectIds && n.manifest.exclusions !== m.exclusions
      && rawStill.dataUse.license === 'CC-BY-4.0-TEST-FIXTURE' && m.dataUse.license === 'CC-BY-4.0-TEST-FIXTURE'
      && nBad.available === false && nBad.reason === 'invalid-manifest' && nBad.manifest === null && nBad.issues.length === 0
      && nArr.available === false && nArr.reason === 'invalid-manifest'
      && nShape.available === true && nShape.issues.some((i) => i.code === 'schema-mismatch') && nShape.issues.some((i) => i.code === 'version-unsupported') && nShape.issues.some((i) => i.code === 'missing-dataset') && nShape.issues.some((i) => i.code === 'missing-annotations')
      && nShape.manifest.dataset.syntheticOnly === true && nShape.manifest.dataset.subjectIds === null && nShape.manifest.dataUse.consentObtained === false
      && auditBad.available === false && auditBad.reason === 'invalid-manifest' && auditBad.intakeReady === false && auditBad.status === 'unavailable' && auditBad.totalGates === 14 && auditBad.passedGates === 0 && auditBad.gates.length === 0 && auditBad.blockers.join(',') === 'invalid-manifest' && auditBad.realDataVerified === false && auditBad.requiresHumanReview === true
      && evBad.available === false && evBad.intakeReady === false && evBad.gates.length === 0;
    if (!ok) throw new Error(JSON.stringify({ baseHash, extraSame: hashIntakeManifest(withExtra) === baseHash, revSame: hashIntakeManifest(reversed) === baseHash, renamedDiff: hashIntakeManifest(renamed) !== baseHash, framesDiff: hashIntakeManifest(changedFrames) !== baseHash, upperSame: hashIntakeManifest(upperHash) === baseHash, nBad, nShapeIssues: nShape.issues, auditBad: { a: auditBad.available, r: auditBad.reason, b: auditBad.blockers } }));
    check('规范化与哈希：未知字段被忽略（哈希/报告不变）、对象键序反转哈希与报告不变、语义字段变更改变哈希、sha256: 前缀/大写自动规范为小写 hex；规范化返回深拷贝不共享引用且不修改入参；null/数组置灰 available=false、非对象审计 available=false/blockers=[invalid-manifest]/realDataVerified=false；schema/version/缺段 issues 完整', true);
  } catch (err) {
    check('规范化与哈希（合成夹具）', false, String(err.message || err));
  }

  // 6) summarizeReadiness 与确定性 Markdown
  try {
    const r = auditAcc02Readiness(makeCleanManifest());
    const f = auditAcc02Readiness(buildIntakeTemplate({ studyId: 'T' }));
    const s = summarizeReadiness(r);
    const sf = summarizeReadiness(f);
    const badS = summarizeReadiness(null);
    const badS2 = summarizeReadiness({ schema: 'microx-acc02-readiness', gates: 'nope' });
    const md1 = renderAcc02ReadinessMarkdown(r);
    const md2 = renderAcc02ReadinessMarkdown(r);
    const mdf = renderAcc02ReadinessMarkdown(f);
    const badMd = renderAcc02ReadinessMarkdown(null);
    const badMd2 = renderAcc02ReadinessMarkdown({ schema: 'other', gates: [] });
    const mdText = md1.markdown;
    const ok = s.available === true && s.schema === 'microx-acc02-readiness-summary' && s.intakeReady === true && s.status === 'ready-for-human-review'
      && s.totalGates === 14 && s.passedGates === 14 && s.failedGates.length === 0 && s.blockers.length === 0 && s.manifestSha256 === r.manifestSha256
      && s.realDataVerified === false && s.requiresHumanReview === true && s.noAccuracyClaim === true && s.evidenceLevel === 'synthetic_or_toolchain_only'
      && sf.available === true && sf.intakeReady === false && sf.failedGates.length === 13 && sf.blockers.length >= 13 && sf.blockers.includes('consent:consent-not-obtained')
      && badS.available === false && badS.reason === 'invalid-report' && badS2.available === false
      && md1.available === true && md1.schema === 'microx-acc02-readiness-markdown' && JSON.stringify(md1) === JSON.stringify(md2)
      && Array.isArray(md1.lines) && md1.markdown === md1.lines.join('\n') && md1.lineCount === md1.lines.length && md1.lineCount > 35
      && md1.lines[0] === '# ACC-02 真实数据接入预检报告' && mdText.includes('TEST-FIXTURE-STUDY-001') && mdText.includes('14/14')
      && mdText.includes('| 门禁 | 标题 | 结果 | 未通过原因 |') && mdText.includes('| real-data-source |') && mdText.includes('预检结论：材料齐备')
      && mdText.includes('真实数据验证（realDataVerified）：false') && mdText.includes('需要人工复核（requiresHumanReview）：true')
      && mdText.includes('## 阻断项') && mdText.includes('## 声明') && mdText.includes('不代表真实数据验证') && !/realDataVerified）：true/.test(mdText)
      && mdf.available === true && mdf.markdown.includes('1/14') && mdf.markdown.includes('未通过') && mdf.markdown.includes('consent:consent-not-obtained') && mdf.markdown.includes('intakeReady=false')
      && badMd.available === false && badMd.reason === 'invalid-report' && badMd.lines.length === 0 && badMd.markdown === '' && badMd.lineCount === 0 && badMd2.available === false;
    if (!ok) throw new Error(JSON.stringify({ s, sf: { ready: sf.intakeReady, fg: sf.failedGates.length, b: sf.blockers.length }, mdLineCount: md1.lineCount, mdHead: md1.lines.slice(0, 6), mdfHead: mdf.lines.slice(0, 4), badMd }));
    check('摘要与 Markdown：summarizeReadiness 透传状态/门禁/阻断项/哈希并恒标 realDataVerified=false；非法报告 available=false；Markdown 确定性（两次相同、markdown=lines.join、行数自洽）、首行标题/门禁表/14/14/阻断项/声明与 caveat；未就绪模板报告含 1/14 与 consent:consent-not-obtained；非法报告 available=false/空输出', true);
  } catch (err) {
    check('摘要与 Markdown（合成夹具）', false, String(err.message || err));
  }

  // 7) CLI 正向：audit/markdown/template、--out 逐字节一致、阈值、--require-ready
  try {
    const bad = [];
    const rAudit = run(['audit', cleanPath]);
    let d = null;
    try { d = JSON.parse(rAudit.stdout); } catch { /* handled below */ }
    if (!(rAudit.status === 0 && d && d.schema === 'microx-acc02-readiness' && d.available === true && d.intakeReady === true
      && d.realDataVerified === false && d.requiresHumanReview === true && d.noAccuracyClaim === true && d.evidenceLevel === 'synthetic_or_toolchain_only'
      && d.gates.length === 14 && d.passedGates === 14 && d.tool === 'scripts/acc02_readiness.mjs' && d.appVersion === '1.0.0'
      && d.source === 'clean-fixture.json' && Number.isFinite(Date.parse(d.generatedAt)) && d.cliOptions.requireReady === false
      && JSON.stringify(d.cliOptions.thresholds) === '{}' && rAudit.stdout.endsWith('\n')
      && /intakeReady=true/.test(rAudit.stderr) && /门禁 14\/14/.test(rAudit.stderr) && /realDataVerified=false/.test(rAudit.stderr) && /不代表真实验证/.test(rAudit.stderr))) {
      bad.push({ step: 'audit-default', status: rAudit.status, stderr: rAudit.stderr.slice(0, 200), d: d && { schema: d.schema, ready: d.intakeReady, gates: d.gates && d.gates.length } });
    }
    const outJson = path.join(tmp, 'report.json');
    const rOut = run(['audit', cleanPath, '--out', outJson]);
    const outText = fs.existsSync(outJson) ? fs.readFileSync(outJson, 'utf8') : '';
    const strip = (text) => { try { const x = JSON.parse(text); delete x.generatedAt; return JSON.stringify(x); } catch { return 'PARSE_FAIL'; } };
    if (!(rOut.status === 0 && rOut.stdout === outText && strip(rOut.stdout) === strip(rAudit.stdout) && outText.endsWith('\n'))) bad.push({ step: 'audit-out', status: rOut.status, same: rOut.stdout === outText });

    const rThr = run(['audit', cleanPath, '--min-subjects', '31']);
    const dThr = JSON.parse(rThr.stdout || '{}');
    if (!(rThr.status === 0 && dThr.intakeReady === false && dThr.failedGates.join(',') === 'sample-size' && dThr.thresholds.minSubjects === 31 && dThr.cliOptions.thresholds.minSubjects === 31
      && dThr.gates.find((g) => g.id === 'sample-size').reasons.includes('too-few-subjects(<31)') && /intakeReady=false/.test(rThr.stderr) && /sample-size:too-few-subjects\(<31\)/.test(rThr.stderr))) {
      bad.push({ step: 'audit-threshold', status: rThr.status, stderr: rThr.stderr.slice(0, 200), d: dThr.failedGates });
    }
    const rReqFail = run(['audit', cleanPath, '--min-subjects', '31', '--require-ready']);
    let dReq = null;
    try { dReq = JSON.parse(rReqFail.stdout); } catch { /* handled below */ }
    if (!(rReqFail.status === 1 && dReq && dReq.intakeReady === false && /--require-ready/.test(rReqFail.stderr) && /退出 1/.test(rReqFail.stderr))) bad.push({ step: 'audit-require-ready-fail', status: rReqFail.status, stderr: rReqFail.stderr.slice(0, 200) });
    const rReqOk = run(['audit', cleanPath, '--require-ready']);
    if (!(rReqOk.status === 0 && JSON.parse(rReqOk.stdout || '{}').intakeReady === true)) bad.push({ step: 'audit-require-ready-ok', status: rReqOk.status });

    const rMd = run(['markdown', cleanPath]);
    if (!(rMd.status === 0 && rMd.stdout.startsWith('# ACC-02 真实数据接入预检报告\n') && rMd.stdout.includes('14/14') && rMd.stdout.includes('TEST-FIXTURE-STUDY-001')
      && rMd.stdout.endsWith('\n') && /intakeReady=true/.test(rMd.stderr) && /realDataVerified=false/.test(rMd.stderr))) {
      bad.push({ step: 'markdown', status: rMd.status, head: rMd.stdout.slice(0, 80), stderr: rMd.stderr.slice(0, 160) });
    }
    const outMd = path.join(tmp, 'report.md');
    const rMdOut = run(['markdown', cleanPath, '--out', outMd]);
    const mdText = fs.existsSync(outMd) ? fs.readFileSync(outMd, 'utf8') : '';
    if (!(rMdOut.status === 0 && rMdOut.stdout === mdText && mdText === rMd.stdout)) bad.push({ step: 'markdown-out', status: rMdOut.status });

    const tplFile = path.join(tmp, 'template.json');
    const rTpl = run(['template', '--study-id', 'TEST-TPL-002', '--out', tplFile]);
    const tplText = fs.existsSync(tplFile) ? fs.readFileSync(tplFile, 'utf8') : '';
    let tpl = null;
    try { tpl = JSON.parse(rTpl.stdout); } catch { /* handled below */ }
    if (!(rTpl.status === 0 && rTpl.stdout === tplText && tpl && tpl.schema === 'microx-acc02-intake' && tpl.version === 1 && tpl.studyId === 'TEST-TPL-002'
      && tpl.dataset.syntheticOnly === true && /模板/.test(rTpl.stderr))) bad.push({ step: 'template', status: rTpl.status, tpl: tpl && { schema: tpl.schema, studyId: tpl.studyId } });
    const rTplAudit = run(['audit', tplFile]);
    const dTpl = JSON.parse(rTplAudit.stdout || '{}');
    if (!(rTplAudit.status === 0 && dTpl.intakeReady === false && dTpl.gates.length === 14 && dTpl.gates.find((g) => g.id === 'real-data-source').reasons.includes('synthetic-data-not-acc02'))) bad.push({ step: 'template-audit', status: rTplAudit.status, ready: dTpl.intakeReady });
    const rTplReq = run(['audit', tplFile, '--require-ready']);
    if (!(rTplReq.status === 1 && JSON.parse(rTplReq.stdout || '{}').intakeReady === false)) bad.push({ step: 'template-require-ready', status: rTplReq.status });
    const rTplMdReq = run(['markdown', tplFile, '--require-ready']);
    if (!(rTplMdReq.status === 1 && rTplMdReq.stdout.includes('未通过') && rTplMdReq.stdout.includes('1/14') && rTplMdReq.stdout.includes('consent:consent-not-obtained'))) bad.push({ step: 'template-markdown-require-ready', status: rTplMdReq.status });
    if (bad.length) throw new Error(JSON.stringify(bad));
    check('CLI 正向：audit 默认退出 0 并输出报告（schema/14 门禁/intakeReady/tool/appVersion/source/generatedAt/cliOptions，stderr 摘要含 realDataVerified=false 与「不代表真实验证」）；--out 与 stdout 逐字节一致且两次运行剥离 generatedAt 后相同；--min-subjects 31 触发 sample-size 失败；--require-ready 未就绪退出 1（仍输出报告）、就绪退出 0；markdown 与 --out 逐字节一致；template --study-id/--out 生成占位清单，审计结果未就绪且含 synthetic-data-not-acc02，markdown --require-ready 退出 1', true);
  } catch (err) {
    check('CLI 正向（audit/markdown/template/--out/--require-ready 合成夹具）', false, String(err.message || err));
  }

  // 8) CLI 负例 + --help + 接线静态契约
  try {
    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{bad json', 'utf8');
    const arrJson = path.join(tmp, 'arr.json');
    fs.writeFileSync(arrJson, '[1,2,3]', 'utf8');
    const nullJson = path.join(tmp, 'null.json');
    fs.writeFileSync(nullJson, 'null', 'utf8');
    const strJson = path.join(tmp, 'str.json');
    fs.writeFileSync(strJson, '"hello"', 'utf8');
    const negCases = [
      [[], '无参数'], [['bogus'], '未知子命令'], [['audit'], 'audit 缺清单'], [['markdown'], 'markdown 缺清单'], [['template', 'x.json'], 'template 位置参数'],
      [['audit', cleanPath, '--bogus'], 'audit 未知选项'], [['markdown', cleanPath, '--nope'], 'markdown 未知选项'], [['template', '--bogus'], 'template 未知选项'], [['template', '--require-ready'], 'template 不支持 --require-ready'],
      [['audit', cleanPath, '--out'], '--out 缺值'], [['audit', cleanPath, '--min-subjects'], '阈值缺值'], [['audit', cleanPath, '--min-subjects', '0'], '阈值 0'], [['audit', cleanPath, '--min-subjects', '-1'], '阈值为负'], [['audit', cleanPath, '--min-au-events', 'abc'], '阈值非数字'], [['audit', cleanPath, '--min-emotion', '1.5'], '阈值小数'], [['markdown', cleanPath, '--min-raters', '0'], '--min-raters 0'], [['audit', cleanPath, '--min-annotation-items', 'x'], '--min-annotation-items 非数字'],
      [['audit', path.join(tmp, 'missing.json')], '文件不存在'], [['markdown', path.join(tmp, 'missing.json')], 'markdown 文件不存在'], [['audit', badJson], '坏 JSON'], [['audit', arrJson], '顶层数组'], [['audit', nullJson], '顶层 null'], [['audit', strJson], '顶层字符串'], [['template', '--study-id'], '--study-id 缺值'], [['template', '--out'], 'template --out 缺值'], [['audit', cleanPath, cleanPath], '多余位置参数'],
    ];
    const bad = [];
    for (const [args, label] of negCases) {
      const r = run(args);
      if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr))) bad.push({ label, status: r.status, outLen: (r.stdout || '').length, err: (r.stderr || '').slice(0, 90) });
    }
    const rHelp = run(['--help']);
    const rSubHelp = run(['audit', '--help']);
    const helpOk = rHelp.status === 0 && rSubHelp.status === 0
      && /audit/.test(rHelp.stdout) && /markdown/.test(rHelp.stdout) && /template/.test(rHelp.stdout)
      && /--min-subjects/.test(rHelp.stdout) && /--min-au-events/.test(rHelp.stdout) && /--min-emotion/.test(rHelp.stdout) && /--min-raters/.test(rHelp.stdout) && /--min-annotation-items/.test(rHelp.stdout)
      && /--require-ready/.test(rHelp.stdout) && /--study-id/.test(rHelp.stdout) && /--out/.test(rHelp.stdout) && /realDataVerified/.test(rHelp.stdout);
    // 接线静态契约
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const indexSrc = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'index.js'), 'utf8');
    const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const runAllSrc = fs.readFileSync(path.join(ROOT, 'tests', 'run-all.mjs'), 'utf8');
    const ciSrc = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const apiDoc = fs.readFileSync(path.join(ROOT, 'docs', 'API.md'), 'utf8');
    const roadmapDoc = fs.readFileSync(path.join(ROOT, 'docs', '精度与读心能力路线图.md'), 'utf8');
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const exportNames = ['ACC02_READINESS_DEFAULTS', 'INTAKE_GATE_IDS', 'hashIntakeManifest', 'normalizeIntakeManifest', 'evaluateReadinessGates', 'auditAcc02Readiness', 'summarizeReadiness', 'renderAcc02ReadinessMarkdown', 'buildIntakeTemplate'];
    const wiringOk = pkg.scripts && pkg.scripts['acc02:readiness'] === 'node scripts/acc02_readiness.mjs'
      && indexSrc.includes("from './acc02-readiness.js'") && exportNames.every((n) => indexSrc.includes(n))
      && swSrc.includes("'./assets/js/acc02-readiness.js'") && /PRECACHE/.test(swSrc)
      && runAllSrc.includes("runNode('acc02_readiness_tools.mjs')")
      && ciSrc.includes('node tests/acc02_readiness_tools.mjs')
      && apiDoc.includes('acc02-readiness.js') && apiDoc.includes('acc02_readiness.mjs')
      && roadmapDoc.includes('第一百零三批') && readme.includes('acc02:readiness');
    const ok = bad.length === 0 && helpOk && wiringOk;
    if (!ok) throw new Error(JSON.stringify({ badCount: bad.length, bad: bad.slice(0, 6), helpOk, wiringOk }));
    check(`CLI 负例与接线：${negCases.length} 类非法输入（无/未知子命令、未知/不支持选项、缺值、阈值 0/负数/非数字/小数、缺文件、坏 JSON、顶层数组/null/字符串、多余位置参数）全部退出 2 且 stdout 为空、stderr 含用法；--help 与子命令 --help 退出 0 列出全部子命令/选项/边界声明；package.json acc02:readiness、index.js 9 符号重导出、sw.js 预缓存、run-all、ci.yml、docs/API.md、路线图、README 接线齐全`, true);
  } catch (err) {
    check('CLI 负例与接线静态契约', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== ACC-02 真实数据接入预检工具回归（第一百零三批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
