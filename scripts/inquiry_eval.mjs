#!/usr/bin/env node
/**
 * scripts/inquiry_eval.mjs — 对话式主动探询策略离线工具 CLI（候选批次 97 / 第九十七批）
 *
 * 用法：
 *   node scripts/inquiry_eval.mjs simulate [--subjects 300] [--steps 5] [--seed 20261224]
 *        [--bias-strength 0.6] [--assumed-bias X] [--strategies eig,bandit,random,fixed]
 *        [--controls none,filter,debias] [--leading-threshold 0.3] [--exploration 0.15] [--ece-bins 10] [--out file.json]
 *   node scripts/inquiry_eval.mjs questions [--bias-control none|filter|debias] [--assumed-bias 0.3] [--out file.json]
 *   node scripts/inquiry_eval.mjs ask [posterior.json] [--prior 0.2,0.2,0.2,0.2,0.2] [--strategy eig|bandit|random|fixed]
 *        [--question qid] [--answer no|unsure|yes] [--asked q1,q2] [--bias-control none|filter|debias]
 *        [--assumed-bias 0.3] [--leading-threshold 0.3] [--exploration 0.15] [--seed 42] [--states ...] [--out file.json]
 *   node scripts/inquiry_eval.mjs replay transcript.json [--bias-control none|filter|debias] [--assumed-bias 0.3]
 *        [--prior ...] [--states ...] [--out file.json]
 *   node scripts/inquiry_eval.mjs bridge probe-session.json [--bias-control none|filter|debias] [--assumed-bias 0.3]
 *        [--prior ...] [--states ...] [--out file.json]
 *
 * 行为：
 *  - simulate：合成受试者对照（无偏应答者 vs 有偏应答者 × none/filter/debias × eig/bandit/random/fixed）；
 *  - questions：列出默认 10 题探询问题库、uniform 先验下各题 EIG 与 leadingness；
 *  - ask：给定后验（默认均匀）用指定策略选下一题；给 --answer 时执行贝叶斯更新；给 --question 时直接对该题计算 EIG/更新；
 *  - replay：把探询记录（事件/步骤/会话导出/encode 结果）重新编码并离线复算，比较记录值（篡改/不一致检测）；
 *  - bridge：读取 active-probe / Guided Probe 会话导出 → 转成探询事件（low/mid/high → no/unsure/yes）并离线复算；
 *  - 统计退化（空/无合法步骤/非法先验/无可用问题等）exit 0 且 available:false + reason 明示并输出 stderr 提示；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；stdout JSON 与 --out 逐字节一致；stderr 摘要含边界声明。
 * 边界：全部为合成问题库/似然表/合成应答者与工具链验证；不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率；
 *       真实数据与偏差校准仍待 ACC-02 合规流程。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  INQUIRY_DEFAULTS, INQUIRY_QUESTIONS, computeQuestionEig, updateInquiryPosterior, selectInquiryQuestion,
  encodeInquiryEvents, replayInquirySession, simulateInquiryDialogue, encodeGuidedProbeSession,
} from '../assets/js/inquiry.js';

const USAGE = [
  '用法：node scripts/inquiry_eval.mjs <simulate|questions|ask|replay|bridge> [选项]',
  '  对话式主动探询策略离线工具（合成/工具链验证；不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率；真实数据待 ACC-02）',
  '  simulate [--subjects 300] [--steps 5] [--seed 20261224] [--bias-strength 0.6] [--assumed-bias X]',
  '           [--strategies eig,bandit,random,fixed] [--controls none,filter,debias] [--leading-threshold 0.3]',
  '           [--exploration 0.15] [--ece-bins 10] [--out file.json]',
  '  questions [--bias-control none|filter|debias] [--assumed-bias 0.3] [--out file.json]',
  '  ask [posterior.json] [--prior 0.2,0.2,0.2,0.2,0.2] [--strategy eig|bandit|random|fixed] [--question qid]',
  '      [--answer no|unsure|yes] [--asked q1,q2] [--bias-control none|filter|debias] [--assumed-bias 0.3]',
  '      [--leading-threshold 0.3] [--exploration 0.15] [--seed 42] [--states ...] [--out file.json]',
  '  replay transcript.json [--bias-control none|filter|debias] [--assumed-bias 0.3] [--prior ...] [--states ...] [--out file.json]',
  '  bridge probe-session.json [--bias-control none|filter|debias] [--assumed-bias 0.3] [--prior ...] [--states ...] [--out file.json]',
  '  说明：',
  '    posterior.json  后验数组 [..] 或 { "posterior": [...] | {state: p} }；--prior 为逗号分隔概率（默认 5 个均匀 0.2）',
  '    transcript.json 原始事件/步骤数组、{events}/{steps}/{transcript}、{inquiry:{events|steps}}、event-log/replay 输出',
  '    probe-session.json  active-probe 会话导出 {activeProbe:{steps:[...],prior?}}、{steps:[...]} 或步骤数组',
  '    bias-control    none（默认，直用名义似然）；filter（选题剔除 leadingness>阈值 的引导题）；debias（修正通道，assumed-bias=β）',
  '    --out file.json 写出与 stdout 相同的 JSON；--help/-h 显示本帮助',
  '  退出码：0 完成（统计退化输出 available:false + reason）；2 参数/文件/JSON/结构/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['simulate', 'questions', 'ask', 'replay', 'bridge'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set([
  '--subjects', '--steps', '--seed', '--bias-strength', '--assumed-bias', '--strategies', '--controls',
  '--leading-threshold', '--exploration', '--ece-bins', '--bias-control', '--prior', '--strategy', '--question',
  '--answer', '--asked', '--states', '--out',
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

const D = INQUIRY_DEFAULTS;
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
const listOpt = (key, label, { minLen = 1, allowed = null } = {}) => {
  if (raw[key] == null) return null;
  const parts = String(raw[key]).split(',').map((s) => s.trim());
  if (parts.some((s) => !s)) fail(`${label} 需要逗号分隔的非空值（当前 ${raw[key]}）`);
  const uniq = [...new Set(parts)];
  if (uniq.length !== parts.length) fail(`${label} 存在重复项（当前 ${raw[key]}）`);
  if (uniq.length < minLen) fail(`${label} 至少需要 ${minLen} 项（当前 ${raw[key]}）`);
  if (allowed && uniq.some((s) => !allowed.includes(s))) fail(`${label} 仅支持 ${allowed.join('|')}（当前 ${raw[key]}）`);
  return uniq;
};
const statesOpt = () => {
  const s = listOpt('states', '--states', { minLen: 2 });
  if (s && s.length > 16) fail(`--states 最多 16 个状态（当前 ${s.length}）`);
  return s || undefined;
};
const floatList = (text, label, { minCount = 1, maxCount = 16, nonnegative = false, positiveSum = false } = {}) => {
  const parts = String(text).split(',').map((s) => s.trim());
  const nums = parts.map((s) => (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s) ? Number(s) : NaN));
  if (nums.some((v) => !Number.isFinite(v))) fail(`${label} 需要逗号分隔的数值（当前 ${text}）`);
  if (nums.length < minCount || nums.length > maxCount) fail(`${label} 需要 ${minCount}–${maxCount} 个分量（当前 ${nums.length}）`);
  if (nonnegative && nums.some((v) => v < 0)) fail(`${label} 的分量必须为非负数值（当前 ${text}）`);
  if (positiveSum && !(nums.reduce((a, b) => a + b, 0) > 0)) fail(`${label} 之和必须大于 0（当前 ${text}）`);
  return nums;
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
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/inquiry_eval.mjs' });
const DEG_NOTE = '（真实数据待 ACC-02）';
const CAVEAT_LINE = '仅合成问题库/似然表/合成应答者与工具链验证，不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率';
const INQ_CAVEAT = '对话式主动探询策略引擎（EIG/UCB bandit/随机/固定顺序选题、引导偏差 filter/debias 控制、事件编码与离线复算、合成应答者模拟、Guided Probe 桥接）仅以合成问题库/似然表/合成应答者与工具链验证；问题措辞、似然、biasStrength/assumedBias 与默许分布均为合成/启发式设定，不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率；真实数据与偏差校准仍待 ACC-02。';
const biasControlOpt = () => choiceOpt('bias-control', ['none', 'filter', 'debias'], '--bias-control') ?? 'none';

// ---------------------------------------------------------------------------
// simulate
// ---------------------------------------------------------------------------
if (command === 'simulate') {
  allow(['subjects', 'steps', 'seed', 'bias-strength', 'assumed-bias', 'strategies', 'controls', 'leading-threshold', 'exploration', 'ece-bins', 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const subjects = intOpt('subjects', 1, 5000, '--subjects');
  const steps = intOpt('steps', 1, D.maxSteps, '--steps');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const biasStrength = floatOpt('bias-strength', 0, 0.95, '--bias-strength');
  const assumedBias = floatOpt('assumed-bias', 0, 1, '--assumed-bias');
  const strategies = listOpt('strategies', '--strategies', { allowed: ['eig', 'bandit', 'random', 'fixed'] });
  const controls = listOpt('controls', '--controls', { allowed: ['none', 'filter', 'debias'] });
  const leadingThreshold = floatOpt('leading-threshold', 0, 1, '--leading-threshold');
  const exploration = floatOpt('exploration', 0, 10, '--exploration');
  const eceBins = intOpt('ece-bins', 2, 50, '--ece-bins');
  const o = { subjects: subjects ?? D.subjects, steps: steps ?? D.steps, seed: seed ?? D.seed, biasStrength: biasStrength ?? D.biasStrength };
  if (assumedBias != null) o.assumedBias = assumedBias;
  if (strategies) o.strategies = strategies;
  if (controls) o.biasControls = controls;
  if (leadingThreshold != null) o.leadingThreshold = leadingThreshold;
  if (exploration != null) o.exploration = exploration;
  if (eceBins != null) o.eceBins = eceBins;
  const sim = simulateInquiryDialogue(o);
  const result = { ...sim, ...meta(), source: { kind: 'synthetic' }, options: o, caveat: sim.caveat };
  if (!sim.available) emit(result, `\n对话模拟不可用（${sim.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  const line = (label, m) => `${label}: acc=${m.accuracy} brier=${m.brier} ECE=${m.ece} 正确=${Math.round(m.accuracy * m.n)}/${m.n}`;
  const groups = sim.strategies.map((st) => line(`无偏/${st}`, sim.unbiased[st]));
  const biasedGroups = sim.biasControls.flatMap((ctrl) => sim.strategies.map((st) => line(`有偏/${ctrl}/${st}`, sim.biased[ctrl][st])));
  const d = sim.deltas;
  const deltaText = [
    d.eigVsRandomUnbiased ? `EIG−随机 Δacc=${d.eigVsRandomUnbiased.accuracy}/Δbrier=${d.eigVsRandomUnbiased.brier}` : '',
    d.eigVsFixedUnbiased ? `EIG−固定 Δacc=${d.eigVsFixedUnbiased.accuracy}/Δbrier=${d.eigVsFixedUnbiased.brier}` : '',
    d.controlGain && d.controlGain.eig ? `有偏时 EIG 控制增益 filter Δacc=${d.controlGain.eig.filter ? d.controlGain.eig.filter.accuracy : '—'}/Δbrier=${d.controlGain.eig.filter ? d.controlGain.eig.filter.brier : '—'} debias Δacc=${d.controlGain.eig.debias ? d.controlGain.eig.debias.accuracy : '—'}/Δbrier=${d.controlGain.eig.debias ? d.controlGain.eig.debias.brier : '—'}` : '',
  ].filter(Boolean).join('；');
  emit(result, `\n对话式探询模拟（${sim.subjects} 受试者 × ${sim.steps} 步，seed=${sim.seed}，真实 biasStrength=${sim.biasStrength}）：${groups.join('；')}；${biasedGroups.join('；')}；${deltaText}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// questions
// ---------------------------------------------------------------------------
if (command === 'questions') {
  allow(['bias-control', 'assumed-bias', 'out']);
  if (positionals.length) fail(`questions 不接受位置参数（当前 ${positionals.length} 个）`);
  const biasControl = biasControlOpt();
  const assumedBias = floatOpt('assumed-bias', 0, 1, '--assumed-bias') ?? D.assumedBias;
  const prior = [...D.prior];
  const items = INQUIRY_QUESTIONS.map((q) => {
    const e = computeQuestionEig(prior, q, { biasControl, assumedBias });
    return {
      id: q.id, kind: q.kind, leadingness: q.leadingness, text: q.text, textEn: q.textEn,
      outcomes: [...q.outcomes], likelihoods: q.likelihoods.map((r) => [...r]),
      eigUniform: e.available ? e.eig : null, biasApplied: e.available ? e.biasApplied : false, shift: e.available ? e.shift : null,
      outcomeProbabilities: e.available ? e.outcomeProbabilities : null,
    };
  });
  const ranked = items.slice().sort((a, b) => (b.eigUniform - a.eigUniform)).map((x) => x.id);
  const result = {
    schema: 'microx-inquiry-question-bank', available: true, states: [...D.states], outcomes: [...D.outcomes], prior, count: items.length,
    questions: items, eigRanking: ranked, biasControl, assumedBias, ...meta(), source: { kind: 'builtin' },
    options: { biasControl, assumedBias }, caveat: D.evidenceLevel ? '对话式探询问题库为合成/启发式设定；EIG 仅说明在先验与名义/修正似然下的期望信息增益，不代表真实受试者应答规律或真实准确率；真实数据待 ACC-02。' : '',
  };
  emit(result, `\n探询问题库（${items.length} 题，biasControl=${biasControl}，assumedBias=${assumedBias}）：EIG 排行 ${ranked.join(' > ')}（EIG 最高 ${ranked[0]}=${items.find((x) => x.id === ranked[0]).eigUniform} bits）；引导题：${items.filter((x) => x.leadingness > 0.3).map((x) => `${x.id}(L=${x.leadingness})`).join('、')}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// ask
// ---------------------------------------------------------------------------
if (command === 'ask') {
  allow(['prior', 'strategy', 'question', 'answer', 'asked', 'bias-control', 'assumed-bias', 'leading-threshold', 'exploration', 'seed', 'states', 'out']);
  if (positionals.length > 1) fail(`ask 最多接受 1 个后验 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  if (positionals.length === 1 && raw.prior != null) fail('ask 不能同时给后验文件和 --prior');
  const states = statesOpt() ?? [...D.states];
  const K = states.length;
  const strategy = choiceOpt('strategy', ['eig', 'bandit', 'random', 'fixed'], '--strategy') ?? 'eig';
  const biasControl = biasControlOpt();
  const assumedBias = floatOpt('assumed-bias', 0, 1, '--assumed-bias') ?? D.assumedBias;
  const leadingThreshold = floatOpt('leading-threshold', 0, 1, '--leading-threshold') ?? D.leadingThreshold;
  const exploration = floatOpt('exploration', 0, 10, '--exploration') ?? D.exploration;
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed') ?? D.seed;
  const askedIds = listOpt('asked', '--asked', { minLen: 1 }) ?? [];
  let posterior;
  if (raw.prior != null) {
    posterior = floatList(raw.prior, '--prior', { minCount: K, maxCount: K, nonnegative: true, positiveSum: true });
  } else if (positionals.length === 1) {
    const parsed = readJson(positionals[0], '后验文件');
    const srcP = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.posterior !== undefined ? parsed.posterior : null);
    if (Array.isArray(srcP)) {
      if (srcP.length !== K || srcP.some((v) => typeof v !== 'number' || !Number.isFinite(v))) fail(`后验结构错误：后验数组需要 ${K} 个有限数值（当前 ${Array.isArray(srcP) ? srcP.length + ' 项' : typeof srcP}）`);
      posterior = srcP;
    } else if (srcP && typeof srcP === 'object') {
      const obj = {};
      for (const s of states) {
        if (typeof srcP[s] !== 'number' || !Number.isFinite(srcP[s])) fail(`后验结构错误：对象式后验缺少状态 "${s}" 的有限数值`);
        obj[s] = srcP[s];
      }
      posterior = obj;
    } else {
      fail(`后验结构错误：需要后验数组或 { "posterior": [...] }（当前 ${parsed === null ? 'null' : typeof parsed}）`);
    }
  } else {
    posterior = [...D.prior];
  }
  let forcedQuestion = null;
  if (raw.question != null) {
    const qid = String(raw.question).trim();
    forcedQuestion = INQUIRY_QUESTIONS.find((q) => q.id === qid) || null;
    if (!forcedQuestion) fail(`--question 未知问题 id "${qid}"（可用：${INQUIRY_QUESTIONS.map((q) => q.id).join(', ')}）`);
  }
  const answer = choiceOpt('answer', [...D.outcomes], '--answer');
  const optsCommon = { states, biasControl, assumedBias, leadingThreshold, exploration };
  const result = {
    schema: 'microx-inquiry-ask', available: false, evidenceLevel: D.evidenceLevel, noAccuracyClaim: true, caveat: INQ_CAVEAT, ...meta(),
    source: positionals.length === 1 ? { kind: 'file', file: positionals[0] } : { kind: 'prior' },
    options: { strategy, askedIds, answer: answer ?? null, question: forcedQuestion ? forcedQuestion.id : null, biasControl, assumedBias, leadingThreshold, exploration, seed },
  };
  if (forcedQuestion) {
    const eigRes = computeQuestionEig(posterior, forcedQuestion, optsCommon);
    if (!eigRes.available) { result.reason = eigRes.reason; emit(result, `\n探询不可用（${eigRes.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`); }
    result.available = true;
    result.eig = eigRes;
    if (answer != null) {
      const upd = updateInquiryPosterior(posterior, forcedQuestion, answer, optsCommon);
      if (!upd.available) { result.available = false; result.reason = upd.reason; emit(result, `\n探询更新不可用（${upd.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`); }
      result.update = upd;
    }
    const u = result.update;
    emit(result, `\n探询（指定问题 ${forcedQuestion.id}，biasControl=${biasControl}）：EIG=${eigRes.eig} bits，H=${eigRes.entropyBefore}→期望 ${eigRes.expectedPosteriorEntropy}；${u ? `应答=${u.answer} → 后验 [${u.posterior.join(', ')}]，信息增益=${u.infoGain} bits，MAP=${states[u.posterior.indexOf(Math.max(...u.posterior))]}（${Math.max(...u.posterior)}）` : '未给 --answer，仅计算 EIG'}｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const sel = selectInquiryQuestion(posterior, { askedIds, rngState: seed, states }, { strategy, states, biasControl, assumedBias, leadingThreshold, exploration, seed });
  if (!sel.available) { result.reason = sel.reason; result.selection = sel; emit(result, `\n探询不可用（${sel.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`); }
  result.available = true;
  result.selection = sel;
  if (answer != null) {
    const upd = updateInquiryPosterior(posterior, sel.question, answer, optsCommon);
    if (!upd.available) { result.available = false; result.reason = upd.reason; emit(result, `\n探询更新不可用（${upd.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`); }
    result.update = upd;
  }
  const u = result.update;
  const pMap = u ? states[u.posterior.indexOf(Math.max(...u.posterior))] : null;
  emit(result, `\n探询选题（策略 ${strategy}，biasControl=${biasControl}${sel.biasApplied ? `，debias 修正 shift=${sel.shift}` : ''}）：选中 ${sel.questionId}（${sel.question.kind}，L=${sel.question.leadingness}），EIG=${sel.eig} bits，score=${sel.score}；${sel.filtered.length ? `已剔除引导题 ${sel.filtered.join(',')}；` : ''}${sel.maxReached.length ? `已达重复上限 ${sel.maxReached.join(',')}；` : ''}${u ? `应答=${u.answer}（预测概率 ${u.predictedProbability}）→ 后验 [${u.posterior.join(', ')}]，信息增益=${u.infoGain} bits，MAP=${pMap}（${Math.max(...u.posterior)}）` : '未给 --answer，仅选题'}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// replay
// ---------------------------------------------------------------------------
if (command === 'replay') {
  allow(['bias-control', 'assumed-bias', 'prior', 'states', 'out']);
  if (positionals.length !== 1) fail(`replay 需要且只需要 1 个探询记录 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const parsed = readJson(inputFile, '记录文件');
  if (!Array.isArray(parsed) && !(parsed && typeof parsed === 'object')) fail(`记录结构错误：需要事件/步骤数组或对象（当前 ${parsed === null ? 'null' : typeof parsed}）`);
  const states = statesOpt();
  const biasControl = biasControlOpt();
  const assumedBias = floatOpt('assumed-bias', 0, 1, '--assumed-bias') ?? D.assumedBias;
  let prior;
  if (raw.prior != null) {
    const K = states ? states.length : D.states.length;
    prior = floatList(raw.prior, '--prior', { minCount: K, maxCount: K, nonnegative: true, positiveSum: true });
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const hasSource = ['events', 'steps', 'transcript', 'log', 'inquiry'].some((k) => k in parsed)
      || ['microx-inquiry-event-log', 'microx-inquiry-probe-bridge', 'microx-inquiry-replay', 'microx-inquiry-episode'].includes(parsed.schema);
    if (!hasSource) fail('记录结构错误：对象需要 events/steps/transcript/log/inquiry 字段，或事件日志/桥接/复算/单段导出');
  }
  const opts = { biasControl, assumedBias };
  if (states) opts.states = states;
  if (prior) opts.prior = prior;
  const rep = replayInquirySession(parsed, opts);
  const result = { ...rep, ...meta(), source: { kind: 'file', file: inputFile }, options: { biasControl, assumedBias, states: states ?? null, prior: prior ?? null }, caveat: INQ_CAVEAT };
  if (!rep.available) emit(result, `\n探询复算不可用（${rep.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(result, `\n探询离线复算（biasControl=${biasControl}，assumedBias=${assumedBias}，${rep.stepCount} 步有效${rep.skippedSteps ? `，跳过 ${rep.skippedSteps}` : ''}）：先验熵 ${rep.priorEntropy} → 最终熵 ${rep.finalEntropy} bits，MAP=${rep.finalMap}（${rep.finalPosterior.reduce((a, b) => Math.max(a, b), 0)}），平均 EIG=${rep.meanSelectedEig} bits，累计信息增益=${rep.totalInfoGain} bits；复算一致=${rep.replayOk ? '是' : `否（${rep.mismatches.length} 处不一致）`}${rep.mapCorrect != null ? `；真值=${rep.truth}，MAP 正确=${rep.mapCorrect}` : ''}${rep.warnings.length ? `；告警=${rep.warnings.join(',')}` : ''}｜${CAVEAT_LINE}${DEG_NOTE}`);
}

// ---------------------------------------------------------------------------
// bridge
// ---------------------------------------------------------------------------
if (command === 'bridge') {
  allow(['bias-control', 'assumed-bias', 'prior', 'states', 'out']);
  if (positionals.length !== 1) fail(`bridge 需要且只需要 1 个 active-probe 会话 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const inputFile = positionals[0];
  const parsed = readJson(inputFile, '会话文件');
  if (!Array.isArray(parsed) && !(parsed && typeof parsed === 'object')) fail(`会话结构错误：需要步骤数组或对象（当前 ${parsed === null ? 'null' : typeof parsed}）`);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const src = parsed && typeof parsed.activeProbe === 'object' && parsed.activeProbe !== null ? parsed.activeProbe : parsed;
    const hasSteps = src && typeof src === 'object' && (Array.isArray(src.steps) || Array.isArray(src.log) || Array.isArray(src.taskLog));
    if (!hasSteps) fail('会话结构错误：需要 activeProbe.steps / steps / log / taskLog 数组');
  }
  const states = statesOpt();
  const biasControl = biasControlOpt();
  const assumedBias = floatOpt('assumed-bias', 0, 1, '--assumed-bias') ?? D.assumedBias;
  let prior;
  if (raw.prior != null) {
    const K = states ? states.length : D.states.length;
    prior = floatList(raw.prior, '--prior', { minCount: K, maxCount: K, nonnegative: true, positiveSum: true });
  }
  const convOpts = {};
  if (states) convOpts.states = states;
  if (prior) convOpts.prior = prior;
  const conv = encodeGuidedProbeSession(parsed, convOpts);
  const base = { schema: 'microx-inquiry-bridge-report', available: false, ...meta(), source: { kind: 'file', file: inputFile }, options: { biasControl, assumedBias, states: states ?? null, prior: prior ?? null }, caveat: INQ_CAVEAT };
  if (!conv.available) {
    emit({ ...base, available: false, reason: `bridge-${conv.reason}`, bridge: conv, replay: null }, `\nGuided Probe 桥接不可用（${conv.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  }
  const repOpts = { biasControl, assumedBias };
  if (states) repOpts.states = states;
  if (prior) repOpts.prior = prior;
  const rep = replayInquirySession(conv, repOpts);
  const result = { ...base, available: rep.available, reason: rep.available ? null : rep.reason, bridge: conv, replay: rep };
  if (!rep.available) emit(result, `\nGuided Probe 桥接复算不可用（${rep.reason}）｜${CAVEAT_LINE}${DEG_NOTE}`);
  emit(result, `\nGuided Probe 桥接复算（${conv.stepCount} 步，low/mid/high→no/unsure/yes，biasControl=${biasControl}）：最终熵 ${rep.finalEntropy} bits，MAP=${rep.finalMap}，后验 [${rep.finalPosterior.map((v) => v).join(', ')}]；复算一致=${rep.replayOk ? '是' : `否（${rep.mismatches.length} 处不一致）`}${conv.skippedSteps ? `；桥接跳过步骤 ${conv.skippedSteps}` : ''}｜${CAVEAT_LINE}${DEG_NOTE}`);
}
