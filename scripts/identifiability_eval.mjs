#!/usr/bin/env node
/**
 * scripts/identifiability_eval.mjs — 可识别性与社会信号审计 CLI（候选批次 100 / 第一百批）
 *
 * 用法：
 *   node scripts/identifiability_eval.mjs simulate [--per-label 30] [--seed 20261224] [--labels calm,joy,stress,load]
 *        [--observations low,mid,high] [--out file.json]
 *   node scripts/identifiability_eval.mjs audit [records.json] [--criterion tv|js] [--tv-threshold 0.2] [--js-threshold 0.05]
 *        [--min-label-samples 5] [--min-records 6] [--bins 4] [--bin-edges 0,0.5,1] [--smoothing 0]
 *        [--per-label 30] [--seed ..] [--labels ..] [--observations ..] [--out file.json]
 *   node scripts/identifiability_eval.mjs game [--types calm,stress] [--observations low,mid,high] [--prior 0.6,0.4]
 *        [--mask-strength 0.7] [--exaggerate-gain 0.3] [--costs truthful=0,mask=0.15,exaggerate=0.05,mimic=0.25] [--out file.json]
 *   node scripts/identifiability_eval.mjs bound [同 game 渠道选项] [--out file.json]
 *   node scripts/identifiability_eval.mjs base-rate [--sensitivity 0.9] [--specificity 0.9] [--prevalence 0.1] [--out file.json]
 *   node scripts/identifiability_eval.mjs claim claim.json [--chance-level 0.5] [--require-signal-audit true|false] [--out file.json]
 *   node scripts/identifiability_eval.mjs pipeline [records.json] [audit 选项] [simulate 选项] [game 选项] [base-rate 选项]
 *        [--claim-file claim.json] [--chance-level 0.5] [--require-signal-audit true|false] [--out file.json]
 *   node scripts/identifiability_eval.mjs markdown report.json [--out file.json]
 *
 * 行为：
 *  - simulate：按发射矩阵生成合成观测-标签冲突记录（默认 calm/joy 与 stress/load 两对混淆）；
 *  - audit：观测-标签冲突可识别性审计（P(obs|label) 两两 TV/JS/重叠；阈值混淆图连通分量=等价类；冲突箱/冲突质量/熵/MI/经验贝叶斯上限）；
 *  - game：策略性表达/掩饰信号博弈（枚举纯发送者策略 × 纯接收者规则，列出纯策略纳什均衡、收益、准确率、TV/互信息/池化）；
 *  - bound：策略性发送者识别上限（Stackelberg/minBayes 池化值与 maximin 纯规则值）；
 *  - base-rate：检测指标基率上限（敏感度/特异度/流行率 → PPV/NPV/准确率/误报占比）；
 *  - claim：社会信号/欺骗检测声明审计（七门禁；欺骗类最高 bounded-task-only，永不 real-data-claimable）；
 *  - pipeline：端到端审计（可识别性 + 渠道/博弈/上限 + 基率 + 声明审计；records.json 缺省时用合成冲突记录）；
 *  - markdown：把 pipeline 报告 JSON 渲染为 Markdown（输出 JSON 包装含 markdown/lines）；
 *  - 统计退化（非法/空/无有效记录/标签不足/无有效参数等）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成冲突记录、理想化离散信号渠道与玩具博弈枚举及工具链验证；等价类只是给定样本/分箱/阈值下混淆图的连通分量闭包，
 *       经验贝叶斯上限只是样本内拟合上限，博弈/识别上限只说明该玩具模型内的策略性表达效应；不代表真实世界可识别性、
 *       真实测谎/欺骗检测能力、真实人类情绪/负荷识别准确率、真实读心或临床/商业净收益；真实数据、伦理审批与外部效度仍待 ACC-02。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  IDENTIFIABILITY_DEFAULTS, observationDivergence, channelMutualInformation, identifiabilityClasses, simulateConflictRecords,
  auditIdentifiability, signalingChannel, simulateSignalingGame, strategicDetectionBound, deceptionBaseRateCeiling,
  auditSocialClaim, runSocialSignalAudit, renderSocialSignalReport,
} from '../assets/js/identifiability.js';

const D = IDENTIFIABILITY_DEFAULTS;
const ACTIONS = D.channel.actions;
const USAGE = [
  '用法：node scripts/identifiability_eval.mjs <simulate|audit|game|bound|base-rate|claim|pipeline|markdown> [选项]',
  '  可识别性与社会信号审计工具（合成冲突记录/理想化渠道/玩具博弈与工具链验证；不代表真实世界可识别性、真实测谎/欺骗检测能力、真实人类情绪/负荷识别准确率或真实读心；真实数据待 ACC-02）',
  '  simulate [--per-label 30] [--seed 20261224] [--labels calm,joy,stress,load] [--observations low,mid,high]',
  '           [--emissions calm=0.7|0.25|0.05,joy=0.68|0.27|0.05,...] [--out file.json]',
  '  audit [records.json] [--criterion tv|js] [--tv-threshold 0.2] [--js-threshold 0.05] [--min-label-samples 5] [--min-records 6]',
  '        [--bins 4] [--bin-edges 0,0.5,1] [--smoothing 0] [--per-label 30] [--seed ..] [--labels ..] [--observations ..]',
  '        [--emissions label=v1|v2,...] [--out file.json]',
  '  game [--types calm,stress] [--observations low,mid,high] [--prior 0.6,0.4] [--mask-strength 0.7] [--exaggerate-gain 0.3]',
  '       [--costs truthful=0,mask=0.15,exaggerate=0.05,mimic=0.25] [--out file.json]',
  '  bound [同 game 渠道选项] [--out file.json]',
  '  base-rate [--sensitivity 0.9] [--specificity 0.9] [--prevalence 0.1] [--out file.json]',
  '  claim claim.json [--chance-level 0.5] [--require-signal-audit true|false] [--out file.json]',
  '  pipeline [records.json] [audit 选项] [simulate 选项] [game 选项] [base-rate 选项] [--claim-file claim.json] [--chance-level 0.5]',
  '           [--require-signal-audit true|false] [--out file.json]',
  '  markdown report.json [--out file.json]',
  '  说明：',
  '    records.json  数组或 { "rows": [...] }：行 {label|state, observation|obs}（观测为字符串类别或有限数值；数值可分箱）',
  '    claim.json    声明对象：target/task/taskBoundaryDeclared/cueScope/realDataVerified/independentTest/preRegistered/channelAudited/strategicGameAudited/claimedMetric/ci95',
  '    --labels/--observations/--types 逗号分隔且不得重复；--emissions 为 标签=v1|v2|...（行和>0；用自定义标签/观测时须同时给出全部标签的行）',
  '    --bin-edges 为递增数值边界（≥2 个）；--costs 为 动作=成本（0–1）',
  '    --out file.json 写出与 stdout 相同的 JSON；--help/-h 显示本帮助',
  '  退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
const COMMANDS = ['simulate', 'audit', 'game', 'bound', 'base-rate', 'claim', 'pipeline', 'markdown'];
if (!COMMANDS.includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set([
  '--per-label', '--seed', '--labels', '--observations', '--emissions', '--criterion', '--tv-threshold', '--js-threshold', '--min-label-samples',
  '--min-records', '--bins', '--bin-edges', '--smoothing', '--types', '--prior', '--mask-strength', '--exaggerate-gain', '--costs',
  '--sensitivity', '--specificity', '--prevalence', '--chance-level', '--require-signal-audit', '--claim-file', '--out',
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
const FLOAT_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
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
  if (!FLOAT_RE.test(text)) fail(`${label} 需要 ${lo}–${hi} 的数值（当前 ${raw[key]}）`);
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
const listOpt = (key, label, minLen = 1) => {
  if (raw[key] == null) return null;
  const parts = String(raw[key]).split(',').map((s) => s.trim());
  if (parts.some((s) => !s)) fail(`${label} 需要逗号分隔的非空值（当前 ${raw[key]}）`);
  const uniq = [...new Set(parts)];
  if (uniq.length !== parts.length) fail(`${label} 存在重复项（当前 ${raw[key]}）`);
  if (uniq.length < minLen) fail(`${label} 至少需要 ${minLen} 项（当前 ${raw[key]}）`);
  return uniq;
};
const floatList = (key, label) => {
  if (raw[key] == null) return null;
  const parts = String(raw[key]).split(',').map((s) => s.trim());
  if (parts.some((s) => !FLOAT_RE.test(s))) fail(`${label} 需要逗号分隔的数值（当前 ${raw[key]}）`);
  return parts.map(Number);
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
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/identifiability_eval.mjs' });
const DEG_NOTE = '（真实数据、伦理审批与外部效度待 ACC-02）';
const CAVEAT_LINE = '仅合成冲突记录/理想化离散信号渠道/玩具博弈枚举与工具链验证；等价类只是给定样本、分箱与阈值下混淆图的连通分量闭包，经验贝叶斯上限只是样本内拟合上限，博弈与识别上限只说明该玩具模型内的策略性表达效应，不构成真实世界可识别性、真实测谎/欺骗检测能力或真实读心，不代表真实人类情绪/负荷识别准确率、真实临床或商业净收益、真实个性化效果或真实生产部署保证';
const IDENT_CAVEAT = '可识别性与社会信号审计仅以合成冲突记录、理想化离散信号渠道与玩具博弈枚举及工具链验证；观测分箱、阈值、平滑、渠道分布、动作成本、先验与声明门禁字段均为理想化/启发式设定；等价类只是给定样本与阈值下混淆图的连通分量闭包，经验贝叶斯准确率只是给定观测分箱的样本内拟合上限，博弈与识别上限只说明该玩具模型内的策略性表达效应，不构成真实世界可识别性、真实测谎/欺骗识别能力、真实读心或临床/商业净收益的证明；不代表真实人类情绪/负荷识别准确率、真实欺骗检测能力或真实合成-真实等价；真实数据、伦理审批与外部效度仍待 ACC-02。';
const loadRows = (file) => {
  const parsed = readJson(file, '记录文件');
  let rows = null;
  if (Array.isArray(parsed)) rows = parsed;
  else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rows)) rows = parsed.rows;
  else if (parsed && typeof parsed === 'object' && parsed.data && Array.isArray(parsed.data.rows)) rows = parsed.data.rows;
  if (!rows) fail(`记录结构错误 ${file}：需要行数组、{ "rows": [...] } 或含 rows 的输出`);
  return rows;
};

const SYN_FLAGS = ['per-label', 'seed', 'labels', 'observations', 'emissions'];
const AUDIT_FLAGS = ['criterion', 'tv-threshold', 'js-threshold', 'min-label-samples', 'min-records', 'bins', 'bin-edges', 'smoothing'];
const CHANNEL_FLAGS = ['types', 'observations', 'prior', 'mask-strength', 'exaggerate-gain', 'costs'];
const BASE_FLAGS = ['sensitivity', 'specificity', 'prevalence'];
const CLAIM_FLAGS = ['chance-level', 'require-signal-audit', 'claim-file'];

const emissionsOptFromRaw = () => {
  if (raw.emissions == null) return null;
  const out = {};
  for (const part of String(raw.emissions).split(',').map((s) => s.trim())) {
    const m = /^([^=|]+)=(.+)$/.exec(part);
    if (!m) fail(`--emissions 需要 标签=v1|v2|... 形式（当前 ${raw.emissions}）`);
    const label = m[1].trim();
    if (!label) fail(`--emissions 的标签不能为空（当前 ${part}）`);
    if (Object.prototype.hasOwnProperty.call(out, label)) fail(`--emissions 重复指定标签 ${label}`);
    const vals = m[2].split('|').map((s) => s.trim());
    if (vals.some((s) => !FLOAT_RE.test(s))) fail(`--emissions 的分量必须为数值（当前 ${part}）`);
    const nums = vals.map(Number);
    if (nums.some((v) => !Number.isFinite(v) || v < 0)) fail(`--emissions 的分量必须为非负数值（当前 ${part}）`);
    if (!(nums.reduce((a, b) => a + b, 0) > 0)) fail(`--emissions 的行和必须大于 0（当前 ${part}）`);
    out[label] = nums;
  }
  return out;
};
const syntheticOptsFromRaw = () => {
  const o = {};
  const perLabel = intOpt('per-label', 1, 2000, '--per-label');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const labels = listOpt('labels', '--labels', 2);
  const observations = listOpt('observations', '--observations', 2);
  const emissions = emissionsOptFromRaw();
  if (perLabel != null) o.perLabel = perLabel;
  if (seed != null) o.seed = seed;
  if (labels != null) o.labels = labels;
  if (observations != null) o.observations = observations;
  if (emissions != null) o.emissions = emissions;
  return o;
};
const auditOptsFromRaw = () => {
  const o = {};
  const criterion = choiceOpt('criterion', ['tv', 'js'], '--criterion');
  const tvThreshold = floatOpt('tv-threshold', 0, 1, '--tv-threshold');
  const jsThreshold = floatOpt('js-threshold', 0, 2, '--js-threshold');
  const minLabelSamples = intOpt('min-label-samples', 1, 100000, '--min-label-samples');
  const minRecords = intOpt('min-records', 2, 100000, '--min-records');
  const bins = intOpt('bins', 2, 20, '--bins');
  const smoothing = floatOpt('smoothing', 0, 10, '--smoothing');
  let binEdges = null;
  if (raw['bin-edges'] != null) {
    binEdges = floatList('bin-edges', '--bin-edges');
    if (binEdges.length < 2) fail(`--bin-edges 至少需要 2 个递增数值（当前 ${raw['bin-edges']}）`);
    for (let i = 0; i < binEdges.length; i++) if (!Number.isFinite(binEdges[i]) || (i > 0 && binEdges[i] <= binEdges[i - 1])) fail(`--bin-edges 必须为严格递增的有限数值（当前 ${raw['bin-edges']}）`);
  }
  if (criterion != null) o.criterion = criterion;
  if (tvThreshold != null) o.tvThreshold = tvThreshold;
  if (jsThreshold != null) o.jsThreshold = jsThreshold;
  if (minLabelSamples != null) o.minLabelSamples = minLabelSamples;
  if (minRecords != null) o.minRecords = minRecords;
  if (bins != null) o.binCount = bins;
  if (binEdges != null) o.binEdges = binEdges;
  if (smoothing != null) o.smoothing = smoothing;
  return o;
};
const channelOptsFromRaw = () => {
  const o = {};
  const types = listOpt('types', '--types', 2);
  if (types != null) {
    if (types.length !== 2) fail(`--types 需要恰好 2 个类型（当前 ${types.length} 个）`);
    o.types = types;
  }
  const observations = listOpt('observations', '--observations', 2);
  if (observations != null) o.observations = observations;
  if (raw.prior != null) {
    const prior = floatList('prior', '--prior');
    if (prior.length !== 2) fail(`--prior 需要恰好 2 个非负数（当前 ${raw.prior}）`);
    if (prior.some((v) => !Number.isFinite(v) || v < 0) || !(prior[0] + prior[1] > 0)) fail(`--prior 需要 2 个非负数且和大于 0（当前 ${raw.prior}）`);
    o.prior = prior;
  }
  const maskStrength = floatOpt('mask-strength', 0, 1, '--mask-strength');
  const exaggerateGain = floatOpt('exaggerate-gain', 0, 1, '--exaggerate-gain');
  if (maskStrength != null) o.maskStrength = maskStrength;
  if (exaggerateGain != null) o.exaggerateGain = exaggerateGain;
  if (raw.costs != null) {
    const costs = {};
    for (const part of String(raw.costs).split(',').map((s) => s.trim())) {
      const m = /^([a-zA-Z]+)=(.+)$/.exec(part);
      if (!m) fail(`--costs 需要 动作=成本 形式（当前 ${raw.costs}）`);
      const act = m[1];
      if (!ACTIONS.includes(act)) fail(`--costs 的动作仅支持 ${ACTIONS.join('|')}（当前 ${act}）`);
      if (Object.prototype.hasOwnProperty.call(costs, act)) fail(`--costs 重复指定动作 ${act}`);
      const val = Number(m[2]);
      if (!FLOAT_RE.test(m[2].trim()) || !Number.isFinite(val) || val < 0 || val > 1) fail(`--costs 的成本需在 0–1 内（当前 ${part}）`);
      costs[act] = val;
    }
    o.actionCost = costs;
  }
  return o;
};
const baseRateOptsFromRaw = () => {
  const o = {};
  const sensitivity = floatOpt('sensitivity', 0, 1, '--sensitivity');
  const specificity = floatOpt('specificity', 0, 1, '--specificity');
  const prevalence = raw.prevalence != null ? floatList('prevalence', '--prevalence')[0] : null;
  if (raw.prevalence != null) {
    const arr = floatList('prevalence', '--prevalence');
    if (arr.length !== 1 || !Number.isFinite(arr[0]) || arr[0] <= 0 || arr[0] >= 1) fail(`--prevalence 需要 (0,1) 内的数值（当前 ${raw.prevalence}）`);
  }
  if (sensitivity != null) o.sensitivity = sensitivity;
  if (specificity != null) o.specificity = specificity;
  if (prevalence != null) o.prevalence = prevalence;
  return o;
};
const claimOptsFromRaw = () => {
  const o = {};
  const chance = floatOpt('chance-level', 0, 0.99, '--chance-level');
  const req = choiceOpt('require-signal-audit', ['true', 'false'], '--require-signal-audit');
  if (chance != null) o.chanceLevel = chance;
  if (req != null) o.requireSignalAudit = req === 'true';
  return o;
};
const hasAny = (flags) => flags.some((f) => raw[f] != null);

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------
if (command === 'simulate') {
  allow([...SYN_FLAGS, 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const synOpts = syntheticOptsFromRaw();
  const sim = simulateConflictRecords(synOpts);
  const report = { ...sim, ...meta(), source: { kind: 'synthetic', conflictSynthetic: synOpts }, cliOptions: synOpts, caveat: IDENT_CAVEAT };
  if (!sim.available) emit(report, `\n合成冲突记录生成不可用（${sim.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n合成观测-标签冲突记录（${sim.n} 行；标签 ${sim.options.labels.join('/')}；观测 ${sim.options.observations.join('/')}；观测计数 ${JSON.stringify(sim.observationCounts)}；perLabel=${sim.options.perLabel}，seed=${sim.options.seed}）｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// audit
// ---------------------------------------------------------------------------
if (command === 'audit') {
  allow([...AUDIT_FLAGS, ...SYN_FLAGS, 'out']);
  if (positionals.length > 1) fail(`audit 最多接受 1 个记录 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const identOpts = auditOptsFromRaw();
  let rows; let source; let synOpts = null;
  if (positionals.length === 1) {
    rows = loadRows(positionals[0]);
    source = { kind: 'file', file: positionals[0] };
  } else {
    synOpts = syntheticOptsFromRaw();
    const sim = simulateConflictRecords(synOpts);
    if (!sim.available) fail(`合成冲突记录参数非法（${sim.reason}${sim.label ? `：${sim.label}` : ''}）`);
    rows = sim.rows;
    source = { kind: 'synthetic', conflictSynthetic: synOpts };
  }
  const audit = auditIdentifiability(rows, identOpts);
  const report = { ...audit, ...meta(), source, cliOptions: { identifiability: identOpts, conflictSynthetic: synOpts }, caveat: IDENT_CAVEAT };
  if (!audit.available) emit(report, `\n可识别性审计不可用（${audit.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n可识别性审计（n=${audit.n}，标签 ${audit.labels.join(',')}，排除标签 ${audit.excludedLabels.length}，观测类型=${audit.observationType}）：等价类 ${audit.classes.map((c) => `${c.id}:${c.labels.join('~')}${c.identifiable ? '' : '(歧义)'}`).join(' | ')}；可识别标签=${audit.identifiableLabels.join(',') || '无'}；混淆对 ${audit.confusablePairs.length}；冲突质量=${audit.conflictMass}；H(label)=${audit.labelEntropyBits} bits，MI=${audit.mutualInformationBits} bits；经验贝叶斯准确率上限=${audit.empiricalBayesAccuracy}（基线 ${audit.majorityBaselineAccuracy}）；告警=${audit.warnings.length ? audit.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// game
// ---------------------------------------------------------------------------
if (command === 'game') {
  allow([...CHANNEL_FLAGS, 'out']);
  if (positionals.length) fail(`game 不接受位置参数（当前 ${positionals.length} 个）`);
  const chOpts = channelOptsFromRaw();
  const game = simulateSignalingGame(chOpts);
  const report = { ...game, ...meta(), source: { kind: 'parameters' }, cliOptions: chOpts, caveat: IDENT_CAVEAT };
  if (!game.available) emit(report, `\n信号博弈不可用（${game.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const sel = game.selected;
  emit(report, `\n策略性表达/掩饰信号博弈（类型 ${game.types.join(' / ')}，观测 ${game.observations.join(' / ')}，先验 [${game.prior.join(', ')}]，基线准确率 ${game.baselineAccuracy}）：纯策略纳什均衡 ${game.pureEquilibriumCount} 个；${sel ? `选中 ${sel.senderId}（${Object.entries(sel.sender).map(([k, v]) => `${k}→${v}`).join('，')}）｜接收者告警 [${sel.receiver.alarmSet.join(', ')}]｜准确率 ${sel.receiverAccuracy}（增益 ${sel.accuracyGain}）｜发送者收益 ${JSON.stringify(sel.senderPayoff)}｜TV ${sel.tv}，pooling=${sel.pooling}` : '无纯策略均衡（需混合策略）'}；告警=${game.warnings.length ? game.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// bound
// ---------------------------------------------------------------------------
if (command === 'bound') {
  allow([...CHANNEL_FLAGS, 'out']);
  if (positionals.length) fail(`bound 不接受位置参数（当前 ${positionals.length} 个）`);
  const chOpts = channelOptsFromRaw();
  const bound = strategicDetectionBound(chOpts);
  const report = { ...bound, ...meta(), source: { kind: 'parameters' }, cliOptions: chOpts, caveat: IDENT_CAVEAT };
  if (!bound.available) emit(report, `\n识别上限不可用（${bound.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const b = bound.bounds;
  emit(report, `\n策略性发送者识别上限（先验 [${bound.prior.join(', ')}]）：baseline=${b.baselineAccuracy}，Stackelberg=${b.stackelbergValue}（池化策略 ${b.stackelbergStrategies.length} 个：${b.stackelbergStrategies.join(', ')}），maximin=${b.maximinValue}（接收者规则 [${b.maximinReceiverRule.alarmSet.join(', ')}]），strategicLeakage=${b.strategicLeakage}；最高 Bayes 准确率=${b.maxBayesAccuracy}（${b.bestStrategy ? b.bestStrategy.id : '—'}）；池化策略数=${b.poolingStrategyCount}；告警=${bound.warnings.length ? bound.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// base-rate
// ---------------------------------------------------------------------------
if (command === 'base-rate') {
  allow([...BASE_FLAGS, 'out']);
  if (positionals.length) fail(`base-rate 不接受位置参数（当前 ${positionals.length} 个）`);
  const brOpts = baseRateOptsFromRaw();
  const br = deceptionBaseRateCeiling(brOpts);
  const report = { ...br, ...meta(), source: { kind: 'parameters' }, cliOptions: brOpts, caveat: IDENT_CAVEAT };
  if (!br.available) emit(report, `\n基率上限不可用（${br.reason}${br.field ? `：${br.field}` : ''}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n检测基率上限（sensitivity=${br.sensitivity}，specificity=${br.specificity}，prevalence=${br.prevalence}）：PPV=${br.ppv ?? '—'}，NPV=${br.npv ?? '—'}，accuracy=${br.accuracy}，alarmRate=${br.alarmRate}，falseAlarmShare=${br.falseAlarmShare ?? '—'}，LR+=${br.likelihoodRatioPos ?? '—'}，LR−=${br.likelihoodRatioNeg ?? '—'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// claim
// ---------------------------------------------------------------------------
if (command === 'claim') {
  allow(['chance-level', 'require-signal-audit', 'out']);
  if (positionals.length !== 1) fail(`claim 需要且只需要 1 个声明 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const parsed = readJson(positionals[0], '声明文件');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(`声明结构错误 ${positionals[0]}：需要 JSON 对象（target/task/cueScope/realDataVerified/independentTest/preRegistered/channelAudited/strategicGameAudited/claimedMetric/ci95）`);
  const cOpts = claimOptsFromRaw();
  const res = auditSocialClaim(parsed, cOpts);
  const report = { ...res, ...meta(), source: { kind: 'file', file: positionals[0] }, cliOptions: cOpts, caveat: IDENT_CAVEAT };
  if (!res.available) emit(report, `\n声明审计不可用（${res.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n社会信号/欺骗检测声明审计（claimId=${res.claimId ?? '—'}，target=${res.target ?? '—'}，isDeception=${res.isDeception}）：support=${res.support}，claimable=${res.claimable}；未通过=${res.reasons.length ? res.reasons.join(',') : '无'}；告警=${res.warnings.length ? res.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// pipeline
// ---------------------------------------------------------------------------
if (command === 'pipeline') {
  allow([...AUDIT_FLAGS, ...SYN_FLAGS, ...CHANNEL_FLAGS, ...BASE_FLAGS, ...CLAIM_FLAGS, 'out']);
  if (positionals.length > 1) fail(`pipeline 最多接受 1 个记录 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const identOpts = auditOptsFromRaw();
  const synOpts = syntheticOptsFromRaw();
  const chOpts = channelOptsFromRaw();
  const brOpts = baseRateOptsFromRaw();
  const cOpts = claimOptsFromRaw();
  let records; let source;
  if (positionals.length === 1) { records = loadRows(positionals[0]); source = { kind: 'file', file: positionals[0], claimFile: raw['claim-file'] ?? null }; }
  else source = { kind: 'synthetic', conflictSynthetic: synOpts, claimFile: raw['claim-file'] ?? null };
  let claim = null;
  if (raw['claim-file'] != null) {
    claim = readJson(raw['claim-file'], '声明文件');
    if (!claim || typeof claim !== 'object' || Array.isArray(claim)) fail(`声明结构错误 ${raw['claim-file']}：需要 JSON 对象`);
  }
  const audit = runSocialSignalAudit({ records, conflictSynthetic: hasAny(SYN_FLAGS) ? synOpts : {}, identifiability: identOpts, channel: chOpts, baseRate: hasAny(BASE_FLAGS) ? brOpts : undefined, claim: claim ?? undefined, claimOptions: cOpts });
  const report = { ...audit, ...meta(), source, cliOptions: { identifiability: identOpts, conflictSynthetic: hasAny(SYN_FLAGS) ? synOpts : {}, channel: chOpts, baseRate: hasAny(BASE_FLAGS) ? brOpts : null, claimFile: raw['claim-file'] ?? null, claimOptions: cOpts }, caveat: IDENT_CAVEAT };
  if (!audit.available) emit(report, `\n端到端可识别性与社会信号审计不可用（${audit.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const s = audit.summary;
  emit(report, `\n端到端可识别性与社会信号审计（recordsSource=${audit.recordsSource}）：歧义等价类=${s.ambiguousClasses.length ? s.ambiguousClasses.map((l) => l.join('~')).join(' | ') : '无'}（可识别标签 ${s.identifiableLabels.length} 个）；冲突质量=${s.conflictMass ?? 'n/a'}，经验贝叶斯上限=${s.empiricalBayesAccuracy ?? 'n/a'}；博弈纯策略均衡=${s.pureEquilibriumCount ?? 'n/a'}（选中 ${s.selected ? `${s.selected.senderId}@准确率 ${s.selected.receiverAccuracy}` : '无'}）；识别上限 baseline=${s.baselineAccuracy ?? 'n/a'}，Stackelberg=${s.stackelbergValue ?? 'n/a'}，maximin=${s.maximinValue ?? 'n/a'}，strategicLeakage=${s.strategicLeakage ?? 'n/a'}；基率 PPV=${s.ppv ?? 'n/a'}，falseAlarmShare=${s.falseAlarmShare ?? 'n/a'}；support=${s.support}，claimable=${audit.claimable}；告警=${audit.warnings.length ? audit.warnings.join(',') : '无'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// markdown
// ---------------------------------------------------------------------------
if (command === 'markdown') {
  allow(['out']);
  if (positionals.length !== 1) fail(`markdown 需要且只需要 1 个 pipeline 报告 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const parsed = readJson(positionals[0], '报告文件');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema !== 'microx-social-signal-audit-report') {
    fail(`报告结构错误 ${positionals[0]}：需要 schema 为 microx-social-signal-audit-report 的对象（pipeline 输出）`);
  }
  const rendered = renderSocialSignalReport(parsed);
  const report = { ...rendered, ...meta(), source: { kind: 'file', file: positionals[0] }, cliOptions: {}, caveat: IDENT_CAVEAT };
  if (!rendered.available) emit(report, `\n审计报告渲染不可用（${rendered.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(report, `\n审计报告渲染（microx-social-signal-audit-report）：Markdown ${rendered.lines.length} 行 / ${rendered.markdown.length} 字符（等价类表/博弈均衡/识别上限/基率上限/声明门禁）｜${CAVEAT_LINE}${DEG_NOTE}`);
}