#!/usr/bin/env node
/**
 * scripts/compare_runs.mjs — 算法改动 A/B 配对统计门禁（路线图批次 83 / 第八十二批）
 *
 * 用法：
 *   node scripts/compare_runs.mjs baseline.json candidate.json [选项]
 *     [--out ab.json] [--bootstrap 1000] [--permutations 2000] [--seed 42] [--alpha 0.05]
 *     [--adjust holm|bh] [--min-delta 0] [--min-subjects 3]
 *     [--gate none|no-regression|improved] [--require-frozen] [--help]
 *
 * 输入：同一冻结 part 上 baseline 与 candidate 两次评测报告（按受试者配对）：
 *  - subject_eval 报告（subjects[] 含 subject/TP/FP/FN/f1/durationSec/falseAlarmsPerMinute）：
 *      指标 microF1（合并 TP/FP/FN）、macroF1（受试者 f1 均值）、falseAlarmsPerMinute（合并 FP/时长）；
 *  - loso_eval 报告（folds[] 含 heldOutSubject/accuracy/balancedAccuracy/ece/brier/nll）：
 *      留出受试者 balancedAccuracy/accuracy（越大越好）与 ece/brier/nll（越小越好）。
 *  - benchmark 报告仅有聚合指标、无按受试者行：不支持配对比较（退出 2 并提示改用 subject_eval）。
 *
 * 统计：逐指标 Δ = candidate − baseline；受试者级配对 bootstrap 百分位 CI；配对符号翻转置换检验（双侧；
 * 配对 n ≤12 精确枚举 2^n，否则确定性 Monte Carlo）；Holm（默认）/BH 多重比较校正；判定
 * improved / not-proven / regressed（需校正后 p≤alpha 且 95% CI 整体偏离 0 且 |Δ|≥min-delta）。
 * 汇总判定：任一指标 regressed → regressed；否则任一 improved → improved；否则 not-proven。
 * 冻结门禁：两份报告都含 frozenSplit 时要求 part/manifestSha256/originalDatasetSha256/splitSha256 完全一致，
 * 不一致退出 2；缺 frozenSplit 时报告 warning 且 verdict 仅探索性（--require-frozen 时退出 2）。
 * 退出码：0 完成且门禁通过；1 门禁未通过（--gate 指定时）；2 参数/输入/冻结校验/报告类型错误。
 * 边界：仅验证同一配对样本上的统计工具链，不代表真实泛化/准确率；禁止用测试集反复调参或事后挑选指标宣称改进。
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  AB_STATS_DEFAULTS, comparePairedMetrics, pairSubjectsByKey,
} from '../assets/js/validation-stats.js';

const USAGE = [
  '用法：node scripts/compare_runs.mjs baseline.json candidate.json [选项]',
  '  --out file.json          写出 A/B 比较报告（stdout 输出同一 JSON）',
  '  --bootstrap N            配对受试者级 bootstrap 次数（10–5000，默认 1000）',
  '  --permutations N         配对符号翻转置换次数（50–20000，默认 2000；配对 ≤12 时精确枚举 2^n）',
  '  --seed N                 确定性随机种子（0–4294967295，默认 42）',
  '  --alpha X                显著性水平 (0,1)（默认 0.05）',
  '  --adjust holm|bh         多重比较校正（默认 holm；bh 为探索性 FDR）',
  '  --min-delta X            最小实际差异 |Δ|（≥0，默认 0；低于该值一律 not-proven）',
  '  --min-subjects N         小样本警告阈值（整数 ≥2，默认 3）',
  '  --gate none|no-regression|improved  门禁模式（默认 none；no-regression：regressed 退出 1；improved：非 improved 退出 1）',
  '  --require-frozen         要求两份报告均含已校验 frozenSplit 且一致，否则退出 2',
  '  --help                   显示本帮助',
  '退出码：0 完成且门禁通过；1 门禁未通过；2 参数/输入/冻结校验/报告类型错误。',
].join('\n');

const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }

let outFile = null;
let bootstrap = null;
let permutations = null;
let seed = null;
let alpha = null;
let adjust = null;
let minDelta = null;
let minSubjects = null;
let gateMode = 'none';
let requireFrozen = false;
const positionals = [];
const takeValue = (i, flag) => {
  const v = args[i + 1];
  if (v == null || v === '' || v.startsWith('--')) fail(`${flag} 需要参数值\n${USAGE}`);
  return v;
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--require-frozen') { requireFrozen = true; continue; }
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (a === '--out' || a === '--bootstrap' || a === '--permutations' || a === '--seed' || a === '--alpha'
    || a === '--adjust' || a === '--min-delta' || a === '--min-subjects' || a === '--gate') {
    const v = takeValue(i, a);
    i += 1;
    if (a === '--out') outFile = v;
    else if (a === '--bootstrap') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 10 || n > AB_STATS_DEFAULTS.maxBootstrap) fail(`--bootstrap 需要 10–${AB_STATS_DEFAULTS.maxBootstrap} 的整数（当前 ${v}）\n${USAGE}`);
      bootstrap = n;
    } else if (a === '--permutations') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 50 || n > AB_STATS_DEFAULTS.maxPermutations) fail(`--permutations 需要 50–${AB_STATS_DEFAULTS.maxPermutations} 的整数（当前 ${v}）\n${USAGE}`);
      permutations = n;
    } else if (a === '--seed') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) fail(`--seed 需要 0–4294967295 的整数（当前 ${v}）\n${USAGE}`);
      seed = n;
    } else if (a === '--alpha') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0 || n >= 1) fail(`--alpha 需要在 (0,1) 之间（当前 ${v}）\n${USAGE}`);
      alpha = n;
    } else if (a === '--adjust') {
      if (v !== 'holm' && v !== 'bh') fail(`--adjust 只能是 holm 或 bh（当前 ${v}）\n${USAGE}`);
      adjust = v;
    } else if (a === '--min-delta') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) fail(`--min-delta 需要 ≥0 的有限数（当前 ${v}）\n${USAGE}`);
      minDelta = n;
    } else if (a === '--min-subjects') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 2 || n > 100000) fail(`--min-subjects 需要 ≥2 的整数（当前 ${v}）\n${USAGE}`);
      minSubjects = n;
    } else if (a === '--gate') {
      if (!['none', 'no-regression', 'improved'].includes(v)) fail(`--gate 只能是 none / no-regression / improved（当前 ${v}）\n${USAGE}`);
      gateMode = v;
    }
    continue;
  }
  if (a.startsWith('--')) fail(`未知参数 ${a}\n${USAGE}`);
  positionals.push(a);
}
if (positionals.length !== 2) fail(`需要且只需要 baseline.json 与 candidate.json 两个位置参数（当前 ${positionals.length} 个）\n${USAGE}`);

const D = AB_STATS_DEFAULTS;
const cfg = {
  bootstrap: bootstrap ?? D.bootstrap,
  permutations: permutations ?? D.permutations,
  seed: seed ?? D.seed,
  alpha: alpha ?? D.alpha,
  adjust: adjust ?? 'holm',
  minDelta: minDelta ?? 0,
  minSubjects: minSubjects ?? D.minSubjects,
  gate: gateMode,
  exactPermutationMaxN: D.exactPermutationMaxN,
};

const round = (v, n = 4) => Number((Number.isFinite(v) ? v : 0).toFixed(n));
const ratio = (a, b) => (b > 0 ? a / b : 0);
const f1Of = (p, r) => (p + r > 0 ? (2 * p * r) / (p + r) : 0);
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const num = (x, fallback = NaN) => { const v = Number(x); return Number.isFinite(v) ? v : fallback; };
const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');

function readReport(file) {
  let raw;
  try { raw = readFileSync(file); } catch (err) { fail(`无法读取报告（${file}）：${err?.message || err}`); }
  let rep;
  try { rep = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { fail(`报告不是有效 JSON（${file}）：${err?.message || err}`); }
  if (!rep || typeof rep !== 'object' || Array.isArray(rep)) fail(`报告必须是 JSON 对象（${file}）`);
  return { raw, rep, sha256: sha256Hex(raw) };
}

function detectKind(rep, file) {
  if (Array.isArray(rep.subjects) && rep.subjects.some((s) => s && typeof s === 'object' && s.subject != null && ('TP' in s || 'FP' in s || 'FN' in s))) return 'subject-eval';
  if (Array.isArray(rep.folds) && rep.folds.some((f) => f && typeof f === 'object' && (f.heldOutSubject != null || f.subject != null))) return 'loso';
  return fail(`不支持的报告类型（${file}）：仅支持 subject_eval 按受试者报告（subjects[] 含 subject 与 TP/FP/FN）或 loso_eval 报告（folds[] 含 heldOutSubject）；benchmark 报告仅有聚合指标、缺少按受试者行，请先用 scripts/subject_eval.mjs --split-manifest ... --split-part ... 生成按受试者报告`);
}

function normalizeSubjectEval(rep, file) {
  const rows = [];
  const skipped = [];
  for (const s of rep.subjects) {
    if (!s || typeof s !== 'object' || s.subject == null || s.subject === '') { skipped.push('missing-subject'); continue; }
    const subject = String(s.subject);
    const TP = num(s.TP); const FP = num(s.FP); const FN = num(s.FN);
    if (![TP, FP, FN].every(Number.isFinite)) { skipped.push(subject); continue; }
    let f1 = num(s.f1);
    if (!Number.isFinite(f1)) {
      const p = num(s.precision, ratio(TP, TP + FP));
      const r = num(s.recall, ratio(TP, TP + FN));
      f1 = f1Of(p, r);
    }
    const durationSec = num(s.durationSec, 0);
    let far = num(s.falseAlarmsPerMinute);
    if (!Number.isFinite(far)) far = ratio(FP, durationSec / 60);
    if (![f1, far, durationSec].every(Number.isFinite)) { skipped.push(subject); continue; }
    rows.push({ subject, TP, FP, FN, f1: round(f1), falseAlarmsPerMinute: round(far), durationSec: round(durationSec, 3) });
  }
  if (!rows.length) fail(`subject_eval 报告没有可用的受试者行（${file}）`);
  return { rows, skipped };
}

const LOSO_METRICS = [
  { key: 'balancedAccuracy', label: '留出受试者 balanced accuracy（macro recall）', higherIsBetter: true },
  { key: 'accuracy', label: '留出受试者 accuracy', higherIsBetter: true },
  { key: 'ece', label: 'ECE（期望校准误差，越低越好）', higherIsBetter: false },
  { key: 'brier', label: 'Brier 分数（越低越好）', higherIsBetter: false },
  { key: 'nll', label: 'NLL 负对数似然（越低越好）', higherIsBetter: false },
];
function normalizeLoso(rep, file) {
  const rows = [];
  for (const f of rep.folds) {
    if (!f || typeof f !== 'object') continue;
    const subject = f.heldOutSubject ?? f.subject ?? f.held;
    if (subject == null || subject === '') continue;
    const row = { subject: String(subject) };
    for (const m of LOSO_METRICS) row[m.key] = num(f[m.key]);
    rows.push(row);
  }
  if (!rows.length) fail(`loso_eval 报告没有可用的留出受试者 folds（${file}）`);
  return { rows };
}

function extractFrozen(rep) {
  const f = rep.frozenSplit || (rep.dataset && rep.dataset.frozenSplit) || null;
  return f && typeof f === 'object' ? f : null;
}
function fingerprint(file, info, rep, kind) {
  const frozen = extractFrozen(rep);
  const dataset = rep.dataset && typeof rep.dataset === 'object' ? rep.dataset : null;
  const config = rep.config && typeof rep.config === 'object' ? rep.config : null;
  return {
    file: path.basename(file),
    sha256: info.sha256,
    kind,
    tool: typeof rep.tool === 'string' ? rep.tool : (kind === 'subject-eval' ? 'scripts/subject_eval.mjs' : 'scripts/loso_eval.mjs'),
    generatedAt: typeof rep.generatedAt === 'string' ? rep.generatedAt : null,
    appVersion: typeof rep.appVersion === 'string' ? rep.appVersion : null,
    datasets: Array.isArray(rep.datasets) ? rep.datasets : (dataset ? [dataset.name || dataset.file || null].filter(Boolean) : null),
    datasetName: dataset?.name ?? null,
    datasetVersion: dataset?.version ?? null,
    dataSha256: frozen?.originalDatasetSha256 ?? frozen?.splitSha256 ?? dataset?.sha256 ?? null,
    model: rep.model && typeof rep.model === 'object' ? { name: rep.model.name ?? null, version: rep.model.version ?? null, sha256: rep.model.sha256 ?? null } : null,
    config: config ? { sha256: sha256Hex(Buffer.from(JSON.stringify(config), 'utf8')), config } : null,
    frozenSplit: frozen ? {
      part: frozen.part ?? null,
      verified: frozen.verified === true,
      manifest: frozen.manifest ?? null,
      manifestSha256: frozen.manifestSha256 ?? null,
      originalDatasetSha256: frozen.originalDatasetSha256 ?? null,
      splitSha256: frozen.splitSha256 ?? null,
      seed: frozen.seed ?? null,
      subjects: frozen.subjects ?? null,
    } : null,
  };
}

// ---- 读取与校验输入 ----
const baseFile = positionals[0];
const candFile = positionals[1];
const baseInfo = readReport(baseFile);
const candInfo = readReport(candFile);
const baseKind = detectKind(baseInfo.rep, baseFile);
const candKind = detectKind(candInfo.rep, candFile);
if (baseKind !== candKind) fail(`两份报告类型不一致：baseline=${baseKind}，candidate=${candKind}（必须同为 subject-eval 或 loso）`);

const fpBase = fingerprint(baseFile, baseInfo, baseInfo.rep, baseKind);
const fpCand = fingerprint(candFile, candInfo, candInfo.rep, candKind);

// ---- 冻结划分门禁 ----
const fb = fpBase.frozenSplit;
const fc = fpCand.frozenSplit;
const mismatches = [];
let frozen;
if (fb && fc) {
  for (const k of ['part', 'manifestSha256', 'originalDatasetSha256', 'splitSha256']) {
    if (fb[k] !== fc[k]) mismatches.push(k);
  }
  if (fb.verified !== true || fc.verified !== true) mismatches.push('verified');
  if (mismatches.length) {
    fail(`冻结划分溯源不一致（${mismatches.join(', ')}）：两份报告不是同一冻结 part/同一数据/同一清单，拒绝进行 A/B 比较\nbaseline: ${JSON.stringify(fb)}\ncandidate: ${JSON.stringify(fc)}`);
  }
  frozen = { required: requireFrozen, bothPresent: true, verified: true, part: fb.part, mismatches: [], baseline: fb, candidate: fc };
} else {
  const missing = [!fb ? 'baseline' : null, !fc ? 'candidate' : null].filter(Boolean);
  if (requireFrozen) {
    fail(`--require-frozen：两份报告都必须含已校验的 frozenSplit 溯源（请用 --split-manifest/--split-part 运行 subject_eval / loso_eval），当前缺失：${missing.join(', ')}`);
  }
  frozen = { required: false, bothPresent: false, verified: false, part: null, mismatches: [], missing };
}

// ---- 归一化并按受试者配对 ----
let baseRows; let candRows; let metricDefs; let subjectSummary;
if (baseKind === 'subject-eval') {
  const nb = normalizeSubjectEval(baseInfo.rep, baseFile);
  const nc = normalizeSubjectEval(candInfo.rep, candFile);
  baseRows = nb.rows; candRows = nc.rows;
  const pooled = (which, kind) => (pairs) => {
    let TP = 0; let FP = 0; let FN = 0; let dur = 0;
    for (const p of pairs) {
      const x = p[which] || {};
      TP += Number(x.TP) || 0; FP += Number(x.FP) || 0; FN += Number(x.FN) || 0; dur += Number(x.durationSec) || 0;
    }
    if (kind === 'microF1') return f1Of(ratio(TP, TP + FP), ratio(TP, TP + FN));
    return ratio(FP, dur / 60);
  };
  metricDefs = [
    {
      key: 'microF1', label: 'micro F1（事件级合并 TP/FP/FN）', higherIsBetter: true,
      diffFn: (pairs) => pooled('b', 'microF1')(pairs) - pooled('a', 'microF1')(pairs),
      baselineFn: pooled('a', 'microF1'), candidateFn: pooled('b', 'microF1'),
    },
    {
      key: 'macroF1', label: 'macro F1（受试者事件 F1 均值）', higherIsBetter: true,
      diffFn: (pairs) => mean(pairs.map((p) => Number(p.b.f1) - Number(p.a.f1))),
      baselineFn: (pairs) => mean(pairs.map((p) => Number(p.a.f1))),
      candidateFn: (pairs) => mean(pairs.map((p) => Number(p.b.f1))),
      perSubjectFn: (pairs) => pairs.map((p) => ({ subject: p.subject, baseline: round(p.a.f1), candidate: round(p.b.f1), diff: round(p.b.f1 - p.a.f1) })),
    },
    {
      key: 'falseAlarmsPerMinute', label: 'FAR/min（误报/分钟，合并 FP / 总时长）', higherIsBetter: false,
      diffFn: (pairs) => pooled('b', 'far')(pairs) - pooled('a', 'far')(pairs),
      baselineFn: pooled('a', 'far'), candidateFn: pooled('b', 'far'),
    },
  ];
  subjectSummary = (pairs) => pairs.map((p) => ({
    subject: p.subject,
    baseline: { TP: p.a.TP, FP: p.a.FP, FN: p.a.FN, f1: p.a.f1, falseAlarmsPerMinute: p.a.falseAlarmsPerMinute, durationSec: p.a.durationSec },
    candidate: { TP: p.b.TP, FP: p.b.FP, FN: p.b.FN, f1: p.b.f1, falseAlarmsPerMinute: p.b.falseAlarmsPerMinute, durationSec: p.b.durationSec },
    diff: { f1: round(p.b.f1 - p.a.f1), falseAlarmsPerMinute: round(p.b.falseAlarmsPerMinute - p.a.falseAlarmsPerMinute) },
  }));
} else {
  const nb = normalizeLoso(baseInfo.rep, baseFile);
  const nc = normalizeLoso(candInfo.rep, candFile);
  baseRows = nb.rows; candRows = nc.rows;
  const pre = pairSubjectsByKey(baseRows, candRows, 'subject');
  metricDefs = LOSO_METRICS.filter((m) => pre.pairs.filter((p) => Number.isFinite(Number(p.a?.[m.key])) && Number.isFinite(Number(p.b?.[m.key]))).length >= 2)
    .map((m) => ({ key: m.key, label: m.label, higherIsBetter: m.higherIsBetter }));
  subjectSummary = (pairs) => pairs.map((p) => {
    const b = {}; const c = {}; const d = {};
    for (const m of metricDefs) {
      const va = Number(p.a[m.key]); const vb = Number(p.b[m.key]);
      if (Number.isFinite(va) && Number.isFinite(vb)) { b[m.key] = round(va); c[m.key] = round(vb); d[m.key] = round(vb - va); }
    }
    return { subject: p.subject, baseline: b, candidate: c, diff: d };
  });
}

const paired = pairSubjectsByKey(baseRows, candRows, 'subject');
if (paired.duplicates.baseline.length || paired.duplicates.candidate.length) {
  fail(`报告存在重复受试者行（按 subject 配对要求唯一）：baseline=[${paired.duplicates.baseline.join(', ')}] candidate=[${paired.duplicates.candidate.join(', ')}]`);
}
if (paired.matched < 2) {
  fail(`可配对受试者不足 2（baseline ${paired.baselineCount} / candidate ${paired.candidateCount} / 匹配 ${paired.matched}），无法进行配对统计比较`);
}
if (!metricDefs.length) fail('两份报告没有共同的可用数值指标（loso 需含 accuracy/balancedAccuracy/ece/brier/nll 中至少一个且至少 2 名匹配受试者）');

// ---- 统计比较 ----
const comparison = comparePairedMetrics(paired.pairs, metricDefs, {
  bootstrap: cfg.bootstrap, permutations: cfg.permutations, seed: cfg.seed, alpha: cfg.alpha,
  adjust: cfg.adjust, minDelta: cfg.minDelta, minSubjects: cfg.minSubjects,
});
const overall = comparison.overall;
const warnings = [...comparison.warnings];
if (!frozen.bothPresent) {
  warnings.push({
    code: 'unfrozen-comparison', missing: frozen.missing,
    message: '至少一份报告缺少 frozenSplit 溯源：无法确认两者在同一冻结 part/同一数据上评测，结论仅作探索性参考（可用 --require-frozen 强制要求，或使用 --split-manifest/--split-part 重新评测）',
  });
}
if (paired.onlyBaseline.length || paired.onlyCandidate.length) {
  warnings.push({
    code: 'unmatched-subjects', onlyBaseline: paired.onlyBaseline, onlyCandidate: paired.onlyCandidate,
    message: `仅出现在单侧报告的受试者已排除出配对比较：baseline 独有 [${paired.onlyBaseline.join(', ')}]，candidate 独有 [${paired.onlyCandidate.join(', ')}]`,
  });
}
const dsB = JSON.stringify(fpBase.datasets || []);
const dsC = JSON.stringify(fpCand.datasets || []);
if ((fpBase.datasets || fpCand.datasets) && dsB !== dsC) {
  warnings.push({ code: 'dataset-names-differ', baseline: fpBase.datasets, candidate: fpCand.datasets, message: '两份报告声明的数据集名称不一致，请确认比较的是同一数据版本' });
}
if (comparison.metrics.some((m) => m.skippedNonFinite > 0)) {
  warnings.push({ code: 'non-finite-metric-values', message: '部分受试者的指标值缺失或非有限，已从对应指标的配对计算中排除（见各指标 skippedNonFinite）' });
}
const gatePassed = gateMode === 'no-regression' ? overall.verdict !== 'regressed'
  : gateMode === 'improved' ? overall.verdict === 'improved' : true;

const report = {
  schema: 'microx-ab-comparison',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/compare_runs.mjs',
  kind: baseKind,
  fingerprints: { baseline: fpBase, candidate: fpCand },
  frozen,
  pair: {
    basis: 'subject',
    matched: paired.matched,
    baselineSubjects: paired.baselineCount,
    candidateSubjects: paired.candidateCount,
    onlyBaseline: paired.onlyBaseline,
    onlyCandidate: paired.onlyCandidate,
  },
  config: {
    ...cfg,
    ciPercent: Math.round((1 - cfg.alpha) * 100),
    method: {
      delta: 'candidate − baseline（逐指标方向见 higherIsBetter）',
      ci: 'subject-level paired bootstrap (percentile CI)',
      test: 'subject-level paired sign-flip permutation test (two-sided; exact 2^n when n ≤ exactPermutationMaxN)',
      multipleComparison: comparison.multipleComparison.method,
    },
  },
  metrics: comparison.metrics,
  multipleComparison: comparison.multipleComparison,
  overall,
  subjects: subjectSummary(paired.pairs),
  warnings,
  gate: { mode: gateMode, passed: gatePassed },
  caveat: `${comparison.caveat} 冻结指纹仅证明报告声明的划分溯源一致，不证明真实准确率；合成夹具不代表真实泛化；判定需在独立冻结测试集与预先注册配置下解读。`,
  note: 'A/B 配对统计门禁（路线图批次 83 / 第八十二批）：同一冻结 part、同一受试者配对下比较 baseline 与 candidate；不用于调参或挑选指标。',
};

const text = JSON.stringify(report, null, 2);
if (outFile) {
  try {
    mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    writeFileSync(outFile, text + '\n', 'utf8');
  } catch (err) {
    fail(`无法写入 ${outFile}：${err?.message || err}`);
  }
}
console.log(text);
const sumText = comparison.metrics.map((m) => (m.available
  ? `${m.key} Δ=${m.delta >= 0 ? '+' : ''}${m.delta} [${m.ciLow}, ${m.ciHigh}] pAdj=${m.pAdjusted} → ${m.verdict}`
  : `${m.key} 不可用（${m.reason}）`)).join('；');
console.error(`\nA/B 配对比较（${baseKind}，配对 ${paired.matched} 名受试者${paired.matched < cfg.minSubjects ? '，小样本' : ''}，校正=${cfg.adjust}，α=${cfg.alpha}）：overall=${overall.verdict}${gateMode !== 'none' ? `，gate(${gateMode})=${gatePassed ? 'PASS' : 'FAIL'}` : ''}；${sumText}；冻结=${frozen.verified ? `已校验(${frozen.part})` : '未校验/缺失'}${warnings.length ? `；警告 ${warnings.length} 条` : ''} ｜ 仅探索性统计，不代表真实准确率`);
process.exit(gateMode !== 'none' && !gatePassed ? 1 : 0);
