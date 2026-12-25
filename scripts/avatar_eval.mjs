#!/usr/bin/env node
/**
 * scripts/avatar_eval.mjs — 数字人生成器与合成-真实域差审计 CLI（候选批次 99 / 第九十九批）
 *
 * 用法：
 *   node scripts/avatar_eval.mjs simulate [--samples 120] [--seed 20261224] [--archetype neutral|expressive|suppressed|fatigued]
 *        [--state-distribution 0.2,0.2,0.2,0.2,0.2] [--noise-scale 1] [--latent-noise-scale 1] [--latent-noise-sd 0.08]
 *        [--missing-rate 0] [--missing face=0.1,voice=0] [--drift-scale 0] [--avatar-id AV01] [--out file.json]
 *   node scripts/avatar_eval.mjs probe [--latent valence|arousal|load|engagement|suppression] [--levels -1,0,1]
 *        [--archetype calm|joy|stress|load|suppressed] [--expressiveness 1] [--out file.json]
 *   node scripts/avatar_eval.mjs gap synthetic.json real.json [--alpha 0.05] [--permutations 49] [--min-samples 8]
 *        [--max-samples 120] [--gap-seed 42] [--bandwidth X] [--out file.json]
 *   node scripts/avatar_eval.mjs claim claim.json [--out file.json]
 *   node scripts/avatar_eval.mjs audit [real.json] [--samples 120] [--seed ..] [--archetype ..] [--state-distribution ..]
 *        [--noise-scale ..] [--latent-noise-scale ..] [--latent-noise-sd ..] [--missing-rate ..] [--missing ..]
 *        [--drift-scale ..] [--avatar-id ..] [--claim-file claim.json] [--alpha ..] [--permutations ..] [--min-samples ..]
 *        [--max-samples ..] [--gap-seed ..] [--bandwidth ..] [--out file.json]
 *   node scripts/avatar_eval.mjs report audit-report.json [--out file.json]
 *
 * 行为：
 *  - simulate：生成可控潜状态→多模态信号合成数字人数据（manifest/summary/rows）；
 *  - probe：受控潜状态反事实探针（扫描单一潜维度，输出各模态干净信号与相对基准变化）；
 *  - gap：合成-真实域差审计（逐模态 KS/SMD/对数方差比/MMD² 置换检验/缺失率差 + 标签偏移 + 整体分级）；
 *  - claim：防“合成自证”声明门禁（评测是否真实数据/已核验/独立、域差审计是否通过、增益 CI、生成器溯源）；
 *  - audit：端到端审计流水线（可选 real.json + claim 文件；缺 real.json 时域差不可用并告警 real-sample-missing）；
 *  - report：把审计/域差/门禁报告 JSON 渲染为 Markdown（输出 JSON 包装含 markdown）；
 *  - 统计退化（无可比模态/样本不足/域差不可用/声明非法等）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成数字人数据、合成/代理参照样本与工具链验证；域差统计只描述样本分布差异而非完整真实域偏移度量或等价性证明；
 *       声明门禁只校验声明的来源/独立性/域差证据/不确定性/溯源字段（真实数据核验为调用方声明），不替代真实数据审核；
 *       不代表真实人类情绪/负荷识别准确率、真实临床或商业净收益、真实个性化效果或合成-真实等价；真实数据、伦理审批与外部效度仍待 ACC-02。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  AVATAR_DEFAULTS, resolveAvatarProfile, avatarSignalFromLatents, avatarCounterfactualProbe, makeAvatarManifest,
  simulateAvatarSignals, summarizeAvatarSignals, twoSampleKs, domainMmdTest, auditDomainGap, auditSyntheticClaim,
  runAvatarAudit, renderAvatarAuditReport,
} from '../assets/js/avatar-audit.js';

const D = AVATAR_DEFAULTS;
const USAGE = [
  '用法：node scripts/avatar_eval.mjs <simulate|probe|gap|claim|audit|report> [选项]',
  '  数字人生成器与合成-真实域差审计工具（合成/工具链验证；不代表真实人类情绪/负荷识别准确率、真实合成-真实等价、真实个性化效果或真实生产部署保证；真实数据待 ACC-02）',
  '  simulate [--samples 120] [--seed 20261224] [--archetype neutral|expressive|suppressed|fatigued]',
  '           [--state-distribution 0.2,0.2,0.2,0.2,0.2] [--noise-scale 1] [--latent-noise-scale 1] [--latent-noise-sd 0.08]',
  '           [--missing-rate 0] [--missing face=0.1,voice=0] [--drift-scale 0] [--avatar-id AV01] [--out file.json]',
  '  probe [--latent valence|arousal|load|engagement|suppression] [--levels -1,0,1]',
  '        [--archetype calm|joy|stress|load|suppressed] [--expressiveness 1] [--out file.json]',
  '  gap synthetic.json real.json [--alpha 0.05] [--permutations 49] [--min-samples 8] [--max-samples 120] [--gap-seed 42]',
  '      [--bandwidth X] [--out file.json]',
  '  claim claim.json [--out file.json]',
  '  audit [real.json] [--samples 120] [--seed ..] [--archetype ..] [--state-distribution ..] [--noise-scale ..]',
  '        [--latent-noise-scale ..] [--latent-noise-sd ..] [--missing-rate ..] [--missing ..] [--drift-scale ..] [--avatar-id ..]',
  '        [--claim-file claim.json] [--alpha ..] [--permutations ..] [--min-samples ..] [--max-samples ..] [--gap-seed ..]',
  '        [--bandwidth ..] [--out file.json]',
  '  report audit-report.json [--out file.json]',
  '  说明：',
  '    synthetic.json / real.json  行数组、{ "rows": [...] } 或 simulate 输出（含 rows / data.rows）；行含 features 或 modalities（face/voice/gaze/behavior 数组或 null）与可选 state',
  '    claim.json  声明对象：training{evaluation{kind,verifiedReal,independent,sourceGeneratorId,...},claimedGain,ci95,domainGap}',
  '    --state-distribution 5 个非负数（calm,joy,stress,load,suppressed）；--missing 逗号分隔的 模态=概率（0–0.9）',
  '    --samples 1–2000；--archetype（simulate/audit）neutral|expressive|suppressed|fatigued；probe 的 --archetype 为原型基准状态',
  '    --levels 为扫描维度范围内的逗号分隔数值；--out file.json 写出与 stdout 相同的 JSON；--help/-h 显示本帮助',
  '  退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
const COMMANDS = ['simulate', 'probe', 'gap', 'claim', 'audit', 'report'];
if (!COMMANDS.includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set([
  '--samples', '--seed', '--archetype', '--state-distribution', '--noise-scale', '--latent-noise-scale', '--latent-noise-sd',
  '--missing-rate', '--missing', '--drift-scale', '--avatar-id', '--latent', '--levels', '--expressiveness', '--alpha',
  '--permutations', '--min-samples', '--max-samples', '--gap-seed', '--bandwidth', '--claim-file', '--out',
]);
const raw = {};
const positionals = [];
for (let i = 1; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === '--help' || a === '-h') { writeSync(1, USAGE + '\n'); process.exit(0); }
  if (valueFlags.has(a)) {
    const v = rawArgs[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值`);
    if (Object.prototype.hasOwnProperty.call(raw, a.slice(2))) fail(`${a} 重复指定`);
    raw[a.slice(2)] = v;
    i += 1;
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}`);
  } else {
    positionals.push(a);
  }
}

const allow = (keys) => { for (const k of Object.keys(raw)) if (!keys.includes(k)) fail(`${command} 不支持选项 --${k}`); };
const intOpt = (key, lo, hi, label) => {
  if (raw[key] == null) return null;
  const text = String(raw[key]).trim();
  if (!/^-?\d+$/.test(text)) fail(`${label} 需要 ${lo}–${hi} 的整数（当前 ${raw[key]}）`);
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < lo || n > hi) fail(`${label} 需要 ${lo}–${hi} 的整数（当前 ${raw[key]}）`);
  return n;
};
const floatOpt = (key, lo, hi, label) => {
  if (raw[key] == null) return null;
  const text = String(raw[key]).trim();
  if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) fail(`${label} 需要 ${lo}–${hi} 的数值（当前 ${raw[key]}）`);
  const n = Number(text);
  if (!Number.isFinite(n) || n < lo || n > hi) fail(`${label} 需要 ${lo}–${hi} 的数值（当前 ${raw[key]}）`);
  return n;
};
const choiceOpt = (key, choices, label) => {
  if (raw[key] == null) return null;
  const v = String(raw[key]).trim();
  if (!choices.includes(v)) fail(`${label} 仅支持 ${choices.join('|')}（当前 ${raw[key]}）`);
  return v;
};
const FLOAT_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const parseFloatList = (text, label) => {
  const parts = String(text).split(',').map((s) => s.trim());
  if (parts.some((s) => !FLOAT_RE.test(s))) fail(`${label} 需要逗号分隔的数值（当前 ${text}）`);
  return parts.map(Number);
};
const parseStateDistribution = () => {
  if (raw['state-distribution'] == null) return null;
  const nums = parseFloatList(raw['state-distribution'], '--state-distribution');
  if (nums.length !== D.states.length) fail(`--state-distribution 需要 ${D.states.length} 个非负数（calm,joy,stress,load,suppressed；当前 ${nums.length} 个）`);
  if (nums.some((v) => !Number.isFinite(v) || v < 0)) fail(`--state-distribution 的分量必须为非负数值（当前 ${raw['state-distribution']}）`);
  if (!(nums.reduce((a, b) => a + b, 0) > 0)) fail(`--state-distribution 之和必须大于 0（当前 ${raw['state-distribution']}）`);
  return nums;
};
const parseMissing = () => {
  if (raw.missing == null) return null;
  const out = {};
  for (const part of String(raw.missing).split(',').map((s) => s.trim())) {
    const m = /^([a-zA-Z]+)=(.+)$/.exec(part);
    if (!m) fail(`--missing 需要 模态=概率 形式（当前 ${raw.missing}）`);
    const mod = m[1];
    if (!D.modalities.includes(mod)) fail(`--missing 的模态仅支持 ${D.modalities.join('|')}（当前 ${mod}）`);
    if (Object.prototype.hasOwnProperty.call(out, mod)) fail(`--missing 重复指定模态 ${mod}`);
    const val = Number(m[2]);
    if (!FLOAT_RE.test(m[2].trim()) || !Number.isFinite(val) || val < 0 || val > 0.9) fail(`--missing 的概率需在 0–0.9 内（当前 ${part}）`);
    out[mod] = val;
  }
  return out;
};
const writeOut = (text) => {
  if (!raw.out) return;
  try {
    mkdirSync(path.dirname(path.resolve(raw.out)), { recursive: true });
    writeFileSync(raw.out, text + '\n', 'utf8');
  } catch (err) { fail(`无法写入 ${raw.out}：${err?.message || err}`); }
};
const emit = (result, summary) => {
  const text = JSON.stringify(result, null, 2);
  writeOut(text);
  writeSync(1, text + '\n');
  writeSync(2, summary + '\n');
  process.exit(0);
};
const readJson = (inputFile, label = '输入') => {
  let text;
  try { text = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取${label} ${inputFile}：${err?.message || err}`); }
  try { return JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${inputFile}：${err?.message || err}`); }
};
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/avatar_eval.mjs' });
const DEG_NOTE = '（真实数据、伦理审批与外部效度待 ACC-02）';
const CAVEAT_LINE = '仅合成数字人数据/合成或代理参照样本与工具链验证；域差统计只描述样本分布差异而非完整真实域偏移度量或等价性证明；声明门禁只校验声明的来源/独立性/域差证据/不确定性/溯源字段（真实数据核验为调用方声明），不代表真实人类情绪/负荷识别准确率、真实合成-真实等价、真实临床或商业净收益、真实个性化效果或真实生产部署保证';
const AVATAR_CAVEAT = '数字人与域差审计（可控潜状态→多模态信号合成生成器、合成-真实分布差异检测与防“合成自证”声明门禁）仅以合成数字人数据、合成/代理参照样本与工具链验证；表达规则、原型、噪声、缺失、漂移与域差阈值均为理想化/启发式设定，域差统计只描述给定样本的分布差异而非真实世界域偏移的完整度量或等价性证明，声明门禁只校验声明的数据来源/独立性/域差证据/不确定性/生成器溯源字段（真实数据核验为调用方声明），不替代真实数据审核；不代表真实人类行为、真实情绪/负荷识别准确率、真实临床或商业净收益、真实个性化效果或合成-真实等价；真实数据、伦理审批与外部效度仍待 ACC-02。';
const ARCHETYPE_NAMES = Object.keys(D.archetypes);

const avatarOptsFromRaw = () => {
  const o = {};
  const samples = intOpt('samples', 1, 2000, '--samples') ?? 120;
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const archetype = choiceOpt('archetype', ARCHETYPE_NAMES, '--archetype');
  const stateDistribution = parseStateDistribution();
  const noiseScale = floatOpt('noise-scale', 0, 3, '--noise-scale');
  const latentNoiseScale = floatOpt('latent-noise-scale', 0, 2, '--latent-noise-scale');
  const latentNoiseSd = floatOpt('latent-noise-sd', 0, 0.5, '--latent-noise-sd');
  const missingRate = floatOpt('missing-rate', 0, 0.8, '--missing-rate');
  const missing = parseMissing();
  const driftScale = floatOpt('drift-scale', 0, 1, '--drift-scale');
  let avatarId = null;
  if (raw['avatar-id'] != null) {
    avatarId = String(raw['avatar-id']).trim();
    if (!avatarId) fail('--avatar-id 需要非空字符串');
  }
  o.samples = samples;
  if (seed != null) o.seed = seed;
  if (archetype != null) o.archetype = archetype;
  if (stateDistribution != null) o.stateDistribution = stateDistribution;
  if (noiseScale != null) o.noiseScale = noiseScale;
  if (latentNoiseScale != null) o.latentNoiseScale = latentNoiseScale;
  if (latentNoiseSd != null) o.latentNoiseSd = latentNoiseSd;
  if (missingRate != null) o.missingRate = missingRate;
  if (missing != null) o.missing = missing;
  if (driftScale != null) o.driftScale = driftScale;
  if (avatarId != null) o.avatarId = avatarId;
  return o;
};
const gapOptsFromRaw = () => {
  const o = {};
  const alpha = floatOpt('alpha', 1e-6, 0.5, '--alpha');
  const permutations = intOpt('permutations', 9, 1999, '--permutations');
  const minSamples = intOpt('min-samples', 4, 10000, '--min-samples');
  const maxSamples = intOpt('max-samples', 4, 2000, '--max-samples');
  const gapSeed = intOpt('gap-seed', -2147483648, 2147483647, '--gap-seed');
  const bandwidth = floatOpt('bandwidth', 1e-6, 1000, '--bandwidth');
  if (alpha != null) o.alpha = alpha;
  if (permutations != null) o.permutations = permutations;
  if (minSamples != null) o.minSamples = minSamples;
  if (maxSamples != null) o.maxSamples = maxSamples;
  if (gapSeed != null) o.seed = gapSeed;
  if (bandwidth != null) o.bandwidth = bandwidth;
  return o;
};
const loadRows = (file) => {
  const parsed = readJson(file, '数据集文件');
  let rows = null;
  if (Array.isArray(parsed)) rows = parsed;
  else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rows)) rows = parsed.rows;
  else if (parsed && typeof parsed === 'object' && parsed.data && Array.isArray(parsed.data.rows)) rows = parsed.data.rows;
  if (!rows) fail(`数据集结构错误 ${file}：需要行数组、{ "rows": [...] } 或含 rows 的 simulate 输出`);
  return rows;
};
const AVATAR_FLAGS = ['samples', 'seed', 'archetype', 'state-distribution', 'noise-scale', 'latent-noise-scale', 'latent-noise-sd', 'missing-rate', 'missing', 'drift-scale', 'avatar-id'];
const GAP_FLAGS = ['alpha', 'permutations', 'min-samples', 'max-samples', 'gap-seed', 'bandwidth'];

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------
if (command === 'simulate') {
  allow([...AVATAR_FLAGS, 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const avatarOpts = avatarOptsFromRaw();
  const sim = simulateAvatarSignals(avatarOpts);
  const report = { ...sim, ...meta(), source: { kind: 'synthetic' }, cliOptions: avatarOpts, caveat: AVATAR_CAVEAT };
  if (!sim.available) emit(report, `\n合成数字人生成不可用（${sim.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const sm = sim.summary.modalities;
  emit(report, `\n合成数字人信号（画像 ${sim.options.archetype}，${sim.n} 样本 × 4 模态，seed=${sim.options.seed}，configHash=${sim.manifest.configHash}）：状态分布 ${JSON.stringify(sim.stateCounts)}；缺失率 face=${sm.face.missingRate}/voice=${sm.voice.missingRate}/gaze=${sm.gaze.missingRate}/behavior=${sm.behavior.missingRate}；expressiveness=${sim.options.expressiveness}，noiseScale=${sim.options.noiseScale}，driftScale=${sim.options.driftScale}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// probe
// ---------------------------------------------------------------------------
if (command === 'probe') {
  allow(['latent', 'levels', 'archetype', 'expressiveness', 'out']);
  if (positionals.length) fail(`probe 不接受位置参数（当前 ${positionals.length} 个）`);
  const latent = choiceOpt('latent', [...D.latents], '--latent') ?? 'valence';
  const range = D.latentRanges[latent];
  let levels = null;
  if (raw.levels != null) {
    levels = parseFloatList(raw.levels, '--levels');
    if (levels.length === 0 || levels.length > 21) fail(`--levels 需要 1–21 个数值（当前 ${levels.length} 个）`);
    for (const v of levels) if (!Number.isFinite(v) || v < range[0] || v > range[1]) fail(`--levels 对 ${latent} 需要 ${range[0]}–${range[1]} 内的数值（当前 ${v}）`);
  }
  const baseState = choiceOpt('archetype', [...D.states], '--archetype');
  const expressiveness = floatOpt('expressiveness', 0.2, 2.5, '--expressiveness');
  const probeOpts = { latent };
  if (levels != null) probeOpts.levels = levels;
  if (baseState != null) probeOpts.base = D.statePrototypes[baseState];
  // --archetype 在 probe 中指原型基准状态（calm|joy|stress|load|suppressed）；expressiveness 默认 1
  const exprFinal = expressiveness ?? 1;
  probeOpts.expressiveness = exprFinal;
  const probe = avatarCounterfactualProbe(probeOpts);
  const report = { ...probe, ...meta(), source: { kind: 'parameters' }, cliOptions: { latent, levels: levels ?? null, baseState: baseState ?? 'calm', expressiveness: exprFinal }, caveat: AVATAR_CAVEAT };
  if (!probe.available) emit(report, `\n反事实探针不可用（${probe.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const dm = (m) => probe.levels.map((r) => r.deltaFromBaseline.modalityMeans[m]).join('/');
  emit(report, `\n数字人潜状态反事实探针（latent=${probe.latent}，基准 ${baseState ?? 'calm'} 原型，expressiveness=${probe.expressiveness}，levels=[${probe.levels.map((r) => r.level).join(', ')}]）：相对基准模态均值变化 face=[${dm('face')}]，voice=[${dm('voice')}]，gaze=[${dm('gaze')}]，behavior=[${dm('behavior')}]｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// gap
// ---------------------------------------------------------------------------
if (command === 'gap') {
  allow([...GAP_FLAGS, 'out']);
  if (positionals.length !== 2) fail(`gap 需要且只需要 2 个数据集 JSON 文件：synthetic.json real.json（当前 ${positionals.length} 个位置参数）`);
  const gapOpts = gapOptsFromRaw();
  const synRows = loadRows(positionals[0]);
  const realRows = loadRows(positionals[1]);
  if (synRows.length === 0 || realRows.length === 0) fail(`数据集不能为空（synthetic ${synRows.length} 行，real ${realRows.length} 行）`);
  const gap = auditDomainGap(synRows, realRows, gapOpts);
  const report = { ...gap, ...meta(), source: { kind: 'file', synthetic: positionals[0], real: positionals[1] }, cliOptions: gapOpts, caveat: AVATAR_CAVEAT };
  if (!gap.available) emit(report, `\n域差审计不可用（${gap.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const ls = gap.labelShift;
  emit(report, `\n合成-真实域差审计（合成 ${gap.nSyntheticRows} 行 / 真实参照 ${gap.nRealRows} 行，可比模态 ${gap.comparableModalities}）：整体判定 ${gap.status}（${gap.overallLevel}，acceptable=${gap.acceptable}）；max|SMD|=${gap.maxSmd}，maxKS=${gap.maxKs}，max|logVarRatio|=${gap.maxLogVarRatio}，主要差距 ${gap.dominantModality}/${gap.dominantFeature}；overall MMD ${gap.overallMmd.available ? `p=${gap.overallMmd.pValue}（significant=${gap.overallMmd.significant}）` : `不可用（${gap.overallMmd.reason}）`}；标签 TV=${ls.available ? ls.tvDistance : 'n/a'}（${ls.available ? ls.level : ls.reason}）；告警=${gap.warnings.length ? gap.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// claim
// ---------------------------------------------------------------------------
if (command === 'claim') {
  allow(['out']);
  if (positionals.length !== 1) fail(`claim 需要且只需要 1 个声明 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const parsed = readJson(positionals[0], '声明文件');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(`声明结构错误 ${positionals[0]}：需要 JSON 对象（claimId/training/evaluation/claimedGain/ci95/domainGap）`);
  const res = auditSyntheticClaim(parsed, {});
  const report = { ...res, ...meta(), source: { kind: 'file', file: positionals[0] }, cliOptions: {}, caveat: AVATAR_CAVEAT };
  if (!res.available) emit(report, `\n声明门禁不可用（${res.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n防“合成自证”声明门禁（claimId=${res.claimId ?? '—'}，metric=${res.metric ?? '—'}）：claimable=${res.claimable}，verdict=${res.verdict}；未通过理由=${res.reasons.length ? res.reasons.join(',') : '无'}；告警=${res.warnings.length ? res.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// audit
// ---------------------------------------------------------------------------
if (command === 'audit') {
  allow([...AVATAR_FLAGS, ...GAP_FLAGS, 'claim-file', 'out']);
  if (positionals.length > 1) fail(`audit 最多接受 1 个真实参照数据集 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const avatarOpts = avatarOptsFromRaw();
  const gapOpts = gapOptsFromRaw();
  const realRows = positionals.length === 1 ? loadRows(positionals[0]) : undefined;
  if (positionals.length === 1 && realRows.length === 0) fail(`真实参照数据集不能为空（${positionals[0]}）`);
  let claim = null;
  if (raw['claim-file'] != null) {
    claim = readJson(raw['claim-file'], '声明文件');
    if (!claim || typeof claim !== 'object' || Array.isArray(claim)) fail(`声明结构错误 ${raw['claim-file']}：需要 JSON 对象`);
  }
  const audit = runAvatarAudit({ avatar: avatarOpts, real: realRows, gap: gapOpts, claim: claim ?? undefined });
  const report = { ...audit, ...meta(), source: { kind: 'synthetic', realFile: positionals[0] ?? null, claimFile: raw['claim-file'] ?? null }, cliOptions: { avatar: avatarOpts, gap: gapOpts, claimFile: raw['claim-file'] ?? null }, caveat: AVATAR_CAVEAT };
  if (!audit.available) emit(report, `\n端到端审计不可用（${audit.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const g = audit.domainGap;
  emit(report, `\n端到端数字人与域差审计：gapAudited=${audit.gapAudited}${g && g.available ? `（${g.status}/${g.overallLevel}，dominant=${g.dominantModality}/${g.dominantFeature}，max|SMD|=${g.maxSmd}）` : g ? `（不可用：${g.reason}）` : '（未提供真实参照）'}；claimable=${audit.claimable}，verdict=${audit.verdict}；门禁未通过=${audit.claimAudit.reasons.length ? audit.claimAudit.reasons.join(',') : '无'}；告警=${audit.warnings.length ? audit.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------
if (command === 'report') {
  allow(['out']);
  if (positionals.length !== 1) fail(`report 需要且只需要 1 个审计/域差/门禁报告 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const parsed = readJson(positionals[0], '报告文件');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !['microx-avatar-audit-report', 'microx-avatar-domain-gap', 'microx-avatar-claim-audit'].includes(parsed.schema)) {
    fail(`报告结构错误 ${positionals[0]}：需要 schema 为 microx-avatar-audit-report | microx-avatar-domain-gap | microx-avatar-claim-audit 的对象`);
  }
  const rendered = renderAvatarAuditReport(parsed);
  const report = { ...rendered, ...meta(), source: { kind: 'file', file: positionals[0] }, cliOptions: {}, caveat: AVATAR_CAVEAT };
  if (!rendered.available) emit(report, `\n审计报告渲染不可用（${rendered.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n审计报告渲染（${parsed.schema}）：Markdown ${rendered.lines.length} 行 / ${rendered.markdown.length} 字符（表格与门禁摘要已生成）｜${CAVEAT_LINE}${DEG_NOTE}`);
}
