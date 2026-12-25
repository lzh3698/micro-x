#!/usr/bin/env node
/**
 * scripts/accuracy_contract.mjs — “精度契约”与 CI 汇总门禁（路线图批次 86 / 第八十六批）
 *
 * 把路线图第 0 节四条契约落成可执行检查并汇总为统一“精度记分卡”（microx-accuracy-contract）：
 *  1) 零静默错误：内部探针（computeAU/检测器/离线精修/情绪与门控对抗输入不抛错、不扩散 NaN/Infinity、坏帧不毒化后续）；
 *  2) 受控选择性风险：合成夹具 models/selective-calibration.sample.json（可行阈值/覆盖率/错误率上界）与
 *     models/confidence-calibration.sample.json（默认 5% 目标不可行、threshold=null）字段一致性；风险-覆盖真实目标位仅占位未验证；
 *  3) 确定性与可回归：检测器/离线精修同输入逐字节确定性 + 变异测试报告门槛（score ≥ 报告 minScore、passed=true、invalid=0、
 *     显式高价值变异全部杀死；同时如实标记是否达到 0.85 路线图目标）；可选消费 A/B、错误画像、pipeline 报告；
 *  4) 真实数据闭环：始终标记 real_data_unverified（合成夹具/演示信号/注入变异不能冒充真实准确率）。
 *
 * 用法：node scripts/accuracy_contract.mjs [选项]
 *   --mutation-report FILE   指定变异测试报告（默认自动查找 mutation-report.json，其次 mutation-full.json）
 *   --ab-report FILE         可选：消费 microx-ab-comparison 报告（schema 校验，仅汇总，不冒充真实效果）
 *   --error-report FILE      可选：消费 microx-error-report 报告（schema 校验，仅汇总）
 *   --pipeline-report FILE   可选：消费 microx-validation-pipeline 报告（schema 校验，记录 syntheticOnly 与冻结 test 指纹）
 *   --models-dir DIR         校准样例目录（默认 models/；测试可指向临时夹具）
 *   --out FILE               写出记分卡 JSON（stdout 输出同一 JSON）
 *   --help                   显示本帮助
 * 退出码：0 合成契约全部通过且真实数据明确未验证；1 合成契约违约（stdout 仍输出记分卡与 violations）；2 参数/文件/JSON/schema 错误。
 * 边界：本脚本只证明“代码侧合成契约”，绝不构成真实准确率、风险保证、现场性能或诊断/测谎结论（真实数据仍待 ACC-02）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../assets/js/version.js';
import { computeAU } from '../assets/js/au.js';
import { MicroDetector } from '../assets/js/detector.js';
import { refineSession } from '../assets/js/refine.js';
import { decodeEmotions, buildReading } from '../assets/js/psych.js';
import { applyPreGate, createGateState } from '../assets/js/gating.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = [
  '用法：node scripts/accuracy_contract.mjs [选项]',
  '  --mutation-report FILE   指定变异测试报告（默认自动查找 mutation-report.json，其次 mutation-full.json）',
  '  --ab-report FILE         可选：汇总 A/B 配对比较报告（microx-ab-comparison）',
  '  --error-report FILE      可选：汇总错误画像报告（microx-error-report）',
  '  --pipeline-report FILE   可选：汇总离线验证流水线报告（microx-validation-pipeline）',
  '  --models-dir DIR         校准样例目录（默认 models/）',
  '  --out FILE               写出记分卡 JSON（stdout 输出同一 JSON）',
  '  --help                   显示本帮助',
  '退出码：0 合成契约通过（真实数据未验证）；1 合成契约违约；2 参数/输入/schema 错误。',
].join('\n');
const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) {
  // 无参数为正常本地/CI 运行（自动发现变异报告）
}
const opts = { mutationReport: null, abReport: null, errorReport: null, pipelineReport: null, modelsDir: null, out: null };
const flags = new Set(['--mutation-report', '--ab-report', '--error-report', '--pipeline-report', '--models-dir', '--out']);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (!flags.has(a)) fail(`未知参数 ${a}\n${USAGE}`);
  const v = args[i + 1];
  if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
  i += 1;
  if (a === '--mutation-report') opts.mutationReport = v;
  else if (a === '--ab-report') opts.abReport = v;
  else if (a === '--error-report') opts.errorReport = v;
  else if (a === '--pipeline-report') opts.pipelineReport = v;
  else if (a === '--models-dir') opts.modelsDir = v;
  else if (a === '--out') opts.out = v;
}

const readJson = (file, label) => {
  let raw;
  try { raw = readFileSync(file); } catch (err) { fail(`无法读取${label}（${file}）：${err?.message || err}`); }
  let obj;
  try { obj = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`); }
  return { obj, bytes: raw.length };
};
const finitePaths = (v, p = '', out = [], depth = 0) => {
  if (out.length > 30 || depth > 14) return out;
  if (typeof v === 'number') { if (!Number.isFinite(v)) out.push(`${p || 'root'}=${v}`); }
  else if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) finitePaths(v[i], `${p}[${i}]`, out, depth + 1); }
  else if (v && typeof v === 'object') { for (const k of Object.keys(v)) finitePaths(v[k], p ? `${p}.${k}` : k, out, depth + 1); }
  return out;
};

// ---------------- 契约 1：零静默错误（内部探针） ----------------
function probe(id, title, fn) {
  try {
    const r = fn();
    if (r && typeof r === 'object' && 'ok' in r) return { id, title, ok: !!r.ok, detail: String(r.detail ?? '') };
    return { id, title, ok: r !== false, detail: typeof r === 'string' ? r : '' };
  } catch (err) {
    return { id, title, ok: false, detail: `抛出异常：${err?.message || err}` };
  }
}
const zeroChecks = [];
zeroChecks.push(probe('computeAU-adversarial', 'computeAU 对 null/NaN/Infinity 关键点与 blendshape 不抛错且输出全有限', () => {
  const badLm = Array.from({ length: 478 }, () => ({ x: NaN, y: Infinity, z: 0 }));
  const r1 = computeAU(null, null, null, null);
  const r2 = computeAU(badLm, [{ categoryName: 'mouthSmileLeft', score: NaN }, { categoryName: 'jawOpen', score: Infinity }], [1, 0, 0, 0, 1, 0, 0, 0, 1], { width: 0, height: 0 });
  const bad = [...finitePaths(r1, 'null').map((x) => `null:${x}`), ...finitePaths(r2, 'bad').map((x) => `bad:${x}`)];
  return { ok: bad.length === 0, detail: bad.slice(0, 3).join(', ') || '输出全有限' };
}));
zeroChecks.push(probe('detector-bad-frames', '检测器 NaN 时间戳/NaN AU/NaN 质量/negative 帧不抛错、不产 NaN、不毒化后续真实脉冲', () => {
  const det = new MicroDetector({ sensitivity: 1 });
  det.push({ t: NaN, au: { AU4: NaN, AU7: Infinity } });
  det.push({ t: 1.0, au: { AU4: NaN, AU12: -Infinity }, eyesClosed: NaN, stability: NaN, quality: NaN });
  let threwNull = false;
  try { det.push(null); } catch { threwNull = true; }
  const events = [];
  for (let i = 0; i < 150; i++) {
    const t = i / 30;
    const g = Math.exp(-((t - 2.5) ** 2) / (2 * 0.07 * 0.07));
    const res = det.push({ t, au: { AU4: 0.62 * g, AU7: 0.42 * g }, eyesClosed: 0, stability: 1, quality: 1 });
    for (const e of res.events || []) if (e.type !== 'macro' && !e.artifact) events.push(e);
  }
  const bad = finitePaths(events, 'events');
  const hit = events.some((e) => e.au === 'AU4');
  return { ok: bad.length === 0 && hit, detail: bad.slice(0, 3).join(', ') || `bad 帧后仍检出 ${events.length} 条事件${threwNull ? '（null 帧抛错）' : ''}` };
}));
zeroChecks.push(probe('refine-adversarial', '离线精修跳过 NaN 时间戳、消毒 Infinity AU、不抛错且事件/统计全有限', () => {
  const frames = [];
  for (let i = 0; i < 180; i++) {
    const t = i / 30;
    const g = Math.exp(-((t - 2.5) ** 2) / (2 * 0.075 * 0.075));
    frames.push({ t, valid: 'face', au: { AU4: 0.62 * g, AU7: 0.42 * g }, quality: 1, stability: 1, blink: 0 });
  }
  frames.push({ t: NaN, valid: 'face', au: { AU4: NaN } });
  frames.push({ t: 1.2, valid: 'face', au: { AU4: Infinity, AU7: -Infinity }, quality: NaN, stability: NaN, blink: NaN });
  const r = refineSession(frames, { sensitivity: 1 });
  const bad = finitePaths(r, 'refine');
  return { ok: bad.length === 0 && r.events.length > 0 && r.stats.faceFrames === 181, detail: bad.slice(0, 3).join(', ') || `事件 ${r.events.length}，faceFrames=${r.stats.faceFrames}` };
}));
zeroChecks.push(probe('psych-gating-adversarial', 'decodeEmotions/buildReading/applyPreGate 对 NaN/Infinity/null 不抛错且输出全有限', () => {
  const d = decodeEmotions({ AU4: NaN, AU12: Infinity, AU6: -5 });
  const r = buildReading({ leakAU: { AU4: NaN }, leakEmotion: d, surfaceEmotion: null, incongruence: 0, leakStrength: 0, metrics: { stress: NaN }, quality: NaN, stability: NaN });
  const g = applyPreGate({ au: { AU4: NaN, AU12: Infinity }, eyesClosed: NaN }, createGateState(), { dt: 0.033, stability: NaN, quality: NaN });
  const gNull = applyPreGate({ au: { AU4: 0.2 }, eyesClosed: 0 }, createGateState(), null);
  const bad = [...finitePaths(d, 'decode'), ...finitePaths(r, 'reading'), ...finitePaths(g, 'gate'), ...finitePaths(gNull, 'gateNull')];
  return { ok: bad.length === 0, detail: bad.slice(0, 3).join(', ') || '全有限' };
}));

// ---------------- 契约 2：受控选择性风险（合成夹具一致性 + 真实目标位占位） ----------------
const modelsDir = path.resolve(opts.modelsDir || path.join(ROOT, 'models'));
const selectiveChecks = [];
const loadFixture = (name, label) => {
  const p = path.join(modelsDir, name);
  return readJson(p, label).obj;
};
const selFixtures = {};
try {
  selFixtures.selective = loadFixture('selective-calibration.sample.json', '选择性校准样例');
  selFixtures.confidence = loadFixture('confidence-calibration.sample.json', '置信度校准样例');
} catch (err) {
  fail(String(err?.message || err));
}
selectiveChecks.push(probe('selective-fixture', 'selective-calibration.sample.json：syntheticOnly=true、可行阈值、覆盖率≥minCoverage、错误率上界≤targetRisk、AURC/E-AURC 有限', () => {
  const d = selFixtures.selective; const s = d.selective || {}; const rc = d.riskCoverage || {};
  const ok = d.schema === 'microx-confidence-calibration' && d.syntheticOnly === true
    && s.feasible === true && Number.isFinite(s.threshold) && s.threshold > 0 && s.threshold <= 1
    && s.coverage >= s.minCoverage && Number.isFinite(s.errorUpperBound) && s.errorUpperBound <= s.targetRisk + 1e-12
    && s.errors <= s.acceptedCount && s.coverage <= 1
    && rc.available === true && Number.isFinite(rc.aurc) && Number.isFinite(rc.eaurc) && rc.eaurc >= 0 && rc.aurc >= 0
    && rc.riskAtCoverage && [0.5, 0.8, 0.9].every((k) => rc.riskAtCoverage[k] && Number.isFinite(rc.riskAtCoverage[k].errorRate));
  return { ok, detail: `threshold=${s.threshold}, coverage=${s.coverage}/${s.minCoverage}, errorUpperBound=${s.errorUpperBound}≤${s.targetRisk}, AURC=${rc.aurc}, E-AURC=${rc.eaurc}` };
}));
selectiveChecks.push(probe('confidence-fixture', 'confidence-calibration.sample.json：syntheticOnly=true、默认 5% 目标不可行（threshold=null/no-feasible-threshold）、riskCoverage 可用', () => {
  const d = selFixtures.confidence; const s = d.selective || {}; const rc = d.riskCoverage || {};
  const ok = d.schema === 'microx-confidence-calibration' && d.syntheticOnly === true
    && s.feasible === false && s.reason === 'no-feasible-threshold' && s.threshold === null
    && rc.available === true && Number.isFinite(rc.aurc) && Number.isFinite(rc.eaurc)
    && rc.riskAtCoverage && [0.5, 0.8, 0.9].every((k) => rc.riskAtCoverage[k] && Number.isFinite(rc.riskAtCoverage[k].errorRate));
  return { ok, detail: `feasible=${s.feasible}, reason=${s.reason}, threshold=${s.threshold}, AURC=${rc.aurc}` };
}));
const riskTargetSlot = {
  contract: '受控选择性风险',
  targetCoverage: 0.8,
  maxAcceptedRisk: 0.05,
  status: 'unverified',
  evidenceLevel: 'none',
  reason: '真实风险-覆盖目标位需 ACC-02 合规校准/验证受试者拟合阈值并在独立冻结测试集重新评估；合成样例仅验证管线（syntheticOnly=true），不能作为风险保证。',
};

// ---------------- 契约 3：确定性与可回归 ----------------
const detChecks = [];
const makeStream = () => {
  const out = [];
  for (let i = 0; i < 150; i++) {
    const t = i / 30;
    const g = Math.exp(-((t - 2.5) ** 2) / (2 * 0.07 * 0.07));
    out.push({ t, au: { AU4: 0.62 * g, AU7: 0.42 * g }, eyesClosed: 0, stability: 1, quality: 1 });
  }
  return out;
};
detChecks.push(probe('detector-determinism', '检测器同输入两次运行事件序列逐字节一致且全有限', () => {
  const runDet = () => {
    const det = new MicroDetector({ sensitivity: 1 });
    const evs = [];
    for (const f of makeStream()) for (const e of (det.push(f).events || [])) if (e.type !== 'macro') evs.push(e);
    return { json: JSON.stringify(evs), n: evs.length };
  };
  const a = runDet(); const b = runDet();
  return { ok: a.n > 0 && a.json === b.json, detail: `events=${a.n}, identical=${a.json === b.json}` };
}));
detChecks.push(probe('refine-determinism', '离线精修同输入两次运行事件与统计逐字节一致且全有限', () => {
  const frames = makeStream().map((f) => ({ ...f, valid: 'face', blink: 0 }));
  const a = JSON.stringify(refineSession(frames, { sensitivity: 1 }));
  const b = JSON.stringify(refineSession(frames, { sensitivity: 1 }));
  return { ok: a === b && JSON.parse(a).events.length > 0 && finitePaths(JSON.parse(a)).length === 0, detail: `events=${JSON.parse(a).events.length}, identical=${a === b}` };
}));

let mutationFile = opts.mutationReport;
let mutationAuto = false;
if (!mutationFile) {
  const candidates = ['mutation-report.json', 'mutation-full.json'].map((f) => path.join(ROOT, f));
  for (const c of candidates) {
    try { if (readFileSync(c)) { mutationFile = c; mutationAuto = true; break; } } catch { /* next */ }
  }
}
let mutationGate = null;
if (!mutationFile) {
  mutationGate = {
    available: false, source: 'missing', status: 'fail', score: null, minScore: null, targetScore: 0.85,
    checks: [{ id: 'report-present', ok: false, detail: '未找到 mutation-report.json 或 mutation-full.json；请先运行变异门禁（npm run mutation -- --quick --out mutation-report.json）' }],
  };
  detChecks.push({ id: 'mutation-gate', title: '变异测试门禁：报告可用、score ≥ 报告 minScore、invalid=0、显式高价值变异全杀死', ok: false, detail: '缺少变异测试报告' });
} else {
  const m = readJson(mutationFile, '变异测试报告').obj;
  if (!m || typeof m !== 'object' || m.schema !== 'microx-mutation-report') fail(`变异测试报告 schema 非 microx-mutation-report（${mutationFile}）`);
  const s = m.summary && typeof m.summary === 'object' ? m.summary : {};
  const results = Array.isArray(m.results) ? m.results : [];
  const explicit = results.filter((r) => r && r.category === 'explicit');
  const explicitKilled = explicit.filter((r) => r && (r.status === 'killed' || r.status === 'timeout')).length;
  const checks = [
    { id: 'baseline-ok', ok: !(m.baseline && m.baseline.ok === false), detail: `baseline=${m.baseline ? (m.baseline.skipped ? 'skipped' : m.baseline.ok) : 'n/a'}` },
    { id: 'score-threshold', ok: Number.isFinite(s.score) && Number.isFinite(s.minScore) && s.score >= s.minScore && s.passed === true,
      detail: `score=${s.score} ≥ minScore=${s.minScore}（passed=${s.passed}）` },
    { id: 'no-invalid-mutants', ok: s.invalid === 0 && (s.invalidMutants ?? 0) === 0, detail: `invalid=${s.invalid ?? 0}` },
    { id: 'explicit-high-value-killed', ok: explicit.length > 0 && explicitKilled === explicit.length, detail: `${explicitKilled}/${explicit.length} 显式变异被杀死` },
  ];
  const ok = checks.every((c) => c.ok);
  const relSource = path.relative(ROOT, path.resolve(mutationFile));
  const sourceName = relSource && !relSource.startsWith('..') && !path.isAbsolute(relSource)
    ? relSource.replace(/\\/g, '/') : path.basename(mutationFile);
  mutationGate = {
    available: true, source: sourceName, autoDiscovered: mutationAuto,
    schema: m.schema, version: m.version ?? null, mode: m.mode ?? null,
    score: Number.isFinite(s.score) ? s.score : null, minScore: Number.isFinite(s.minScore) ? s.minScore : null,
    killed: s.killed ?? null, survived: s.survived ?? null, invalid: s.invalid ?? null, scorable: s.scorable ?? null,
    explicitKilled, explicitTotal: explicit.length,
    targetScore: 0.85, targetMet: Number.isFinite(s.score) && s.score >= 0.85,
    status: ok ? 'pass' : 'fail', checks,
    note: '变异门禁以报告自身 minScore 为硬门槛（quick 默认 0.8 / full 默认 0.85，第一百零二批起锁定长期目标）；路线图长期目标 0.85 单列 targetMet，未达目标如实标记为基线差距而非隐瞒。',
  };
  detChecks.push({
    id: 'mutation-gate', title: '变异测试门禁：score ≥ minScore、passed=true、invalid=0、显式高价值变异全部杀死（并标记 0.85 目标位）',
    ok, detail: checks.map((c) => `${c.id}:${c.ok ? 'ok' : 'FAIL'}(${c.detail})`).join('; ') + `; targetMet=${mutationGate.targetMet}`,
  });
}

// ---------------- 可选消费报告（统一记分卡汇总；不改变真实数据未验证状态） ----------------
const warnings = [];
const consumed = { mutation: mutationGate, ab: null, error: null, pipeline: null };
if (opts.abReport) {
  const ab = readJson(opts.abReport, 'A/B 报告').obj;
  if (!ab || ab.schema !== 'microx-ab-comparison') fail(`A/B 报告 schema 非 microx-ab-comparison（${opts.abReport}）`);
  consumed.ab = {
    schema: ab.schema, version: ab.version ?? null, kind: ab.kind ?? null,
    overallVerdict: ab.overall?.verdict ?? null, improved: ab.overall?.improved || [], regressed: ab.overall?.regressed || [],
    matched: ab.pair?.matched ?? null, frozenVerified: ab.frozen?.verified === true, frozenPart: ab.frozen?.part ?? null,
    evidenceLevel: 'synthetic_or_frozen_report_only',
    note: 'A/B 报告仅汇总结论；配对统计不代表真实泛化，冻结指纹仅证明报告溯源一致。',
  };
  if (ab.overall?.verdict === 'regressed') warnings.push('ab-report-regressed：A/B 报告 overall=regressed（门禁应阻止该变更上线）');
  if (ab.frozen?.verified !== true) warnings.push('ab-report-unfrozen：A/B 报告缺少已校验冻结指纹，结论仅探索性');
}
if (opts.errorReport) {
  const er = readJson(opts.errorReport, '错误画像报告').obj;
  if (!er || er.schema !== 'microx-error-report') fail(`错误画像报告 schema 非 microx-error-report（${opts.errorReport}）`);
  consumed.error = {
    schema: er.schema, version: er.version ?? null,
    syntheticOnly: er.source?.dataset?.syntheticOnly === true || er.source?.dataset?.syntheticOnly == null,
    sourceKind: er.source?.kind ?? null,
    TP: er.summary?.TP ?? null, FP: er.summary?.FP ?? null, FN: er.summary?.FN ?? null, boundaryErrors: er.summary?.boundaryErrors ?? null,
    totalErrors: er.summary?.totalErrors ?? null, microF1: er.summary?.micro?.f1 ?? null,
    topCategories: (er.profiles?.byCategory || []).slice(0, 5),
    evidenceLevel: 'synthetic_or_injected_report_only',
    note: '错误画像分类为启发式定位，不代表真实数据错误分布或根因证明。',
  };
}
if (opts.pipelineReport) {
  const pl = readJson(opts.pipelineReport, 'pipeline 报告').obj;
  if (!pl || pl.schema !== 'microx-validation-pipeline') fail(`pipeline 报告 schema 非 microx-validation-pipeline（${opts.pipelineReport}）`);
  const syntheticOnly = pl.dataset?.syntheticOnly === true;
  consumed.pipeline = {
    schema: pl.schema, version: pl.version ?? null,
    datasetName: pl.dataset?.name ?? null, datasetSha256: pl.dataset?.sha256 ?? null, syntheticOnly,
    frozenTestSha256: pl.evaluation?.frozenTestSha256 ?? null,
    stepIds: Array.isArray(pl.steps) ? pl.steps.map((s) => s && s.id).filter(Boolean) : [],
    microF1: pl.testEvaluation?.micro?.f1 ?? null,
    evidenceLevel: syntheticOnly ? 'synthetic_only' : 'external_pipeline_report_unverified',
    note: syntheticOnly ? 'pipeline 报告声明 syntheticOnly=true：仅工具链合成验证，严禁作为真实准确率。' : '即使 pipeline 报告非合成，本记分卡仍不将其视为合规真实数据验证（真实数据门槛需预先注册的 ACC-02 合规数据与冻结测试集）。',
  };
  if (syntheticOnly) warnings.push('pipeline-report-synthetic：pipeline 报告为合成数据，仅用于工具链验证');
  else warnings.push('pipeline-report-external-unverified：外部 pipeline 报告未经本契约合规审查，仍标记 real_data_unverified');
}

// ---------------- 汇总记分卡 ----------------
const probesOk = zeroChecks.every((c) => c.ok);
const selectiveOk = selectiveChecks.every((c) => c.ok);
const detOk = detChecks.every((c) => c.ok);
const violations = [];
for (const c of zeroChecks) if (!c.ok) violations.push({ contract: 'zeroSilentError', check: c.id, detail: c.detail });
for (const c of selectiveChecks) if (!c.ok) violations.push({ contract: 'selectiveRisk', check: c.id, detail: c.detail });
for (const c of detChecks) if (!c.ok) violations.push({ contract: 'deterministicRegression', check: c.id, detail: c.detail });
const syntheticOverall = violations.length === 0 ? 'synthetic_pass' : 'synthetic_fail';
const realDataStatus = 'real_data_unverified';

const contracts = {
  zeroSilentError: {
    id: 'zeroSilentError', title: '零静默错误（不抛错、不扩散 NaN/Infinity、坏帧不毒化后续、fail-closed）',
    status: probesOk ? 'synthetic_pass' : 'synthetic_fail', evidenceLevel: 'synthetic_only',
    checks: zeroChecks, note: '仅在合成/对抗注入输入上验证代码不变量；不代表真实数据上无错误。',
  },
  selectiveRisk: {
    id: 'selectiveRisk', title: '受控选择性风险（风险-覆盖/AURC/受控拒识阈值）',
    status: selectiveOk ? 'synthetic_pass' : 'synthetic_fail', evidenceLevel: 'synthetic_only',
    checks: selectiveChecks, targetSlot: riskTargetSlot,
    note: '合成夹具仅验证风险-覆盖/受控拒识公式与管线（syntheticOnly=true）；真实风险上界与覆盖率目标位未验证。',
  },
  deterministicRegression: {
    id: 'deterministicRegression', title: '确定性与可回归（同输入逐字节确定性 + 变异测试门禁）',
    status: detOk ? 'synthetic_pass' : 'synthetic_fail', evidenceLevel: 'synthetic_only',
    checks: detChecks, mutationGate,
    note: '确定性仅针对当前代码与合成输入；变异门禁证明测试有效性而非真实准确率。',
  },
  realDataClosure: {
    id: 'realDataClosure', title: '真实数据闭环（ACC-02 合规数据、外部效度、真实现场）',
    status: realDataStatus, evidenceLevel: 'none',
    items: [
      { id: 'ACC-02-annotated-data', label: 'ACC-02 合规真实标注数据（AU/情绪/受试者级冻结划分）', status: 'unverified' },
      { id: 'external-validity', label: '真实 AU/情绪/人群/设备外部效度（ICC/Bland–Altman/UF1/UAR/ECE/公平性）', status: 'unverified' },
      { id: 'field-performance', label: '真实摄像头/低端移动设备/多人现场/24h 展台长稳性能', status: 'unverified' },
      { id: 'preregistered-analysis', label: '预注册分析、冻结测试集与独立审查', status: 'unverified' },
    ],
    note: '真实数据闭环尚未建立：任何合成夹具、演示信号、注入变异或模拟轨迹都不能替代真实外部验证；产品口径保持“行为线索提示器”，不宣称读心/测谎/诊断/绝对精确。',
  },
};
const scorecard = [
  { id: 'zeroSilentError', contract: '零静默错误', status: contracts.zeroSilentError.status, evidenceLevel: 'synthetic_only', checks: zeroChecks.length, failed: zeroChecks.filter((c) => !c.ok).length },
  { id: 'selectiveRisk', contract: '受控选择性风险', status: contracts.selectiveRisk.status, evidenceLevel: 'synthetic_only', checks: selectiveChecks.length, failed: selectiveChecks.filter((c) => !c.ok).length, targetSlot: { coverage: riskTargetSlot.targetCoverage, maxAcceptedRisk: riskTargetSlot.maxAcceptedRisk, status: riskTargetSlot.status } },
  { id: 'deterministicRegression', contract: '确定性与可回归', status: contracts.deterministicRegression.status, evidenceLevel: 'synthetic_only', checks: detChecks.length, failed: detChecks.filter((c) => !c.ok).length, mutationScore: mutationGate.score, mutationMinScore: mutationGate.minScore, mutationTargetMet: mutationGate.targetMet },
  { id: 'realDataClosure', contract: '真实数据闭环', status: realDataStatus, evidenceLevel: 'none', items: contracts.realDataClosure.items.length, verified: 0 },
];
const report = {
  schema: 'microx-accuracy-contract',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/accuracy_contract.mjs',
  evidenceLevel: 'synthetic_only',
  syntheticOverall,
  realDataStatus,
  overall: `${syntheticOverall}_${realDataStatus}`,
  contracts,
  scorecard,
  violations,
  warnings,
  reports: consumed,
  config: {
    modelsDir: path.relative(ROOT, modelsDir).replace(/\\/g, '/') || '.',
    mutationReport: mutationGate.available ? mutationGate.source : null,
    mutationTargetScore: 0.85,
    riskCoverageTargetSlot: { coverage: riskTargetSlot.targetCoverage, maxAcceptedRisk: riskTargetSlot.maxAcceptedRisk, status: riskTargetSlot.status },
    realDataAlwaysUnverified: true,
    consumed: { ab: !!opts.abReport, error: !!opts.errorReport, pipeline: !!opts.pipelineReport },
  },
  caveat: '本记分卡只汇总代码侧合成契约（合成夹具/演示信号/注入变异/模拟轨迹），不代表真实准确率、真实风险保证、真实现场性能或诊断/测谎结论；realDataClosure 始终标记 real_data_unverified，严禁将 synthetic_pass 对外表述为真实精度。真实结论需 ACC-02 合规数据、预注册分析与独立冻结测试集。',
  noAccuracyClaim: true,
  note: 'CI 门禁：合成契约任一失败（违规项见 violations）退出 1；真实数据未验证（real_data_unverified）为既定事实不导致失败但始终显式标记。',
};
if (finitePaths(report, 'scorecard').length > 0) fail(`记分卡出现非有限数值：${finitePaths(report, 'scorecard').slice(0, 3).join(', ')}`);
const text = JSON.stringify(report, null, 2);
if (opts.out) {
  try {
    mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    writeFileSync(opts.out, text + '\n', 'utf8');
  } catch (err) { fail(`无法写入 ${opts.out}：${err?.message || err}`); }
}
console.log(text);
const m = mutationGate && mutationGate.available ? `mutation=${mutationGate.score}（minScore=${mutationGate.minScore}，0.85 目标${mutationGate.targetMet ? '已达' : '未达'}，显式 ${mutationGate.explicitKilled}/${mutationGate.explicitTotal}）` : 'mutation=未运行';
console.error(`\n精度契约记分卡：synthetic=${syntheticOverall}，real_data=${realDataStatus}；零静默错误=${contracts.zeroSilentError.status}；选择性风险=${contracts.selectiveRisk.status}；确定性可回归=${contracts.deterministicRegression.status}；${m}；违规 ${violations.length} 条${violations.length ? '：' + violations.map((v) => `${v.contract}/${v.check}`).join(', ') : ''} ｜ 仅代码侧合成契约，不代表真实准确率`);
process.exit(violations.length ? 1 : 0);
