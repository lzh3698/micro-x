#!/usr/bin/env node
/**
 * scripts/active_probe_eval.mjs — 主动探测引擎计划/模拟/离线复算 CLI（候选批次 90 / 第九十一批）
 *
 * 用法：
 *   node scripts/active_probe_eval.mjs plan [--design randomized-block|fixed] [--tasks a,b,...]
 *        [--blocks 1] [--max-steps N] [--seed 42] [--out plan.json]
 *   node scripts/active_probe_eval.mjs simulate [--steps 4] [--subjects 300] [--seed N]
 *        [--tasks a,b,...] [--out sim.json]
 *   node scripts/active_probe_eval.mjs analyze session.json [--out analysis.json]
 *
 * 行为：
 *  - plan：buildRandomizedProbePlan（确定性随机化区组/固定顺序计划）；
 *  - simulate：simulateActiveProbe（合成被试上比较 EIG / 随机 / 固定顺序策略）；
 *  - analyze：读取 JSON（主动探测日志对象或含 activeProbe 的会话导出）→ buildActiveProbeAnalysis 离线重放复算；
 *    日志为空/无有效步骤仍 exit 0 且 available:false + reason 明示；
 *  - 参数/文件/JSON/结构错误 exit 2；stdout JSON 与 --out 完全一致；stderr 摘要含边界声明。
 * 边界：全部为任务电池/似然表与合成被试模拟；不代表真实读心、真实准确率、现场性能或诊断/测谎结论（真实数据待 ACC-02）。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  ACTIVE_PROBE_DEFAULTS, ACTIVE_PROBE_TASKS, buildRandomizedProbePlan,
  simulateActiveProbe, buildActiveProbeAnalysis,
} from '../assets/js/active-probe.js';

const USAGE = [
  '用法：node scripts/active_probe_eval.mjs <plan|simulate|analyze> [选项]',
  '  plan [--design randomized-block|fixed] [--tasks a,b,...] [--blocks 1] [--max-steps N] [--seed 42] [--out file.json]',
  '  simulate [--steps 4] [--subjects 300] [--seed N] [--tasks a,b,...] [--out file.json]',
  '  analyze session.json [--out file.json]',
  '  --tasks a,b,...     任务电池子集（默认全部：' + ACTIVE_PROBE_TASKS.map((t) => t.id).join(',') + '）',
  '  --blocks N          随机化区组数（1–50，默认 1）',
  '  --max-steps N       plan 最大步数（0–1000，0=不截断）',
  '  --steps N           simulate 每被试步数（1–50，默认 4）',
  '  --subjects N        simulate 合成被试数（1–20000，默认 300）',
  '  --seed N            随机种子（有限整数，默认 42 / 模拟 20261224）',
  '  --out file.json     写出与 stdout 相同的 JSON',
  '  --help              显示本帮助',
  '退出码：0 完成（analyze 无有效步骤时输出 available:false/reason）；2 参数/文件/JSON/结构错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['plan', 'simulate', 'analyze'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set(['--design', '--tasks', '--blocks', '--max-steps', '--seed', '--steps', '--subjects', '--out']);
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

const D = ACTIVE_PROBE_DEFAULTS;
const TASK_IDS = ACTIVE_PROBE_TASKS.map((t) => t.id);
const allow = (keys) => {
  for (const k of Object.keys(raw)) if (!keys.includes(k)) fail(`${command} 不支持选项 --${k}`);
};
const intOpt = (key, lo, hi, label) => {
  if (raw[key] == null) return null;
  const text = String(raw[key]).trim();
  if (!/^-?\d+$/.test(text)) fail(`${label} 需要 ${lo}–${hi} 的整数（当前 ${raw[key]}）`);
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < lo || n > hi) fail(`${label} 需要 ${lo}–${hi} 的整数（当前 ${raw[key]}）`);
  return n;
};
const tasksOpt = () => {
  if (raw.tasks == null) return null;
  const parts = String(raw.tasks).split(',').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) fail('--tasks 需要至少一个任务 id');
  for (const id of parts) if (!TASK_IDS.includes(id)) fail(`--tasks 含未知任务 ${id}（支持：${TASK_IDS.join(',')}）`);
  if (new Set(parts).size !== parts.length) fail('--tasks 含重复任务 id');
  return parts;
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
  // 同步写 fd 1 后退出，避免 Windows 管道下 process.exit 截断 console.log 缓冲
  writeSync(1, text + '\n');
  writeSync(2, summary + '\n');
  process.exit(0);
};

if (command === 'plan') {
  allow(['design', 'tasks', 'blocks', 'max-steps', 'seed', 'out']);
  if (positionals.length) fail(`plan 不接受位置参数（当前 ${positionals.length} 个）`);
  if (raw.design != null && !['randomized-block', 'fixed'].includes(raw.design)) fail(`--design 仅支持 randomized-block/fixed（当前 ${raw.design}）`);
  const blocks = intOpt('blocks', 1, 50, '--blocks');
  const maxSteps = intOpt('max-steps', 0, 1000, '--max-steps');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const tasks = tasksOpt();
  const plan = buildRandomizedProbePlan({
    design: raw.design ?? 'randomized-block',
    tasks: tasks ?? TASK_IDS,
    blocks: blocks ?? D.blocks,
    maxSteps: maxSteps ?? 0,
    seed: seed ?? D.seed,
  });
  const result = {
    ...plan,
    generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/active_probe_eval.mjs',
    options: { design: raw.design ?? 'randomized-block', tasks: tasks ?? TASK_IDS, blocks: blocks ?? D.blocks, maxSteps: maxSteps ?? 0, seed: seed ?? D.seed },
    caveat: '主动探测计划仅表示任务顺序/区组随机化；合成/工具链验证，不代表真实读心或真实准确率（真实数据待 ACC-02）。',
  };
  if (!plan.available) {
    emit(result, `\n主动探测计划不可用（${plan.reason}）｜仅工具链，不代表真实读心或真实准确率`);
  }
  emit(result, `\n主动探测计划：design=${plan.design} seed=${plan.seed} 步数 ${plan.plannedSteps}/${plan.totalSteps} 区组 ${plan.blocks}（任务 ${plan.taskIds.length}，balanced=${plan.balanced}）｜合成/工具链验证，不代表真实读心或真实准确率`);
}

if (command === 'simulate') {
  allow(['steps', 'subjects', 'seed', 'tasks', 'out']);
  if (positionals.length) fail(`simulate 不接受位置参数（当前 ${positionals.length} 个）`);
  const steps = intOpt('steps', 1, 50, '--steps');
  const subjects = intOpt('subjects', 1, 20000, '--subjects');
  const seed = intOpt('seed', -2147483648, 2147483647, '--seed');
  const tasks = tasksOpt();
  const sim = simulateActiveProbe({
    steps: steps ?? D.simSteps, subjects: subjects ?? D.simSubjects,
    seed: seed ?? D.simSeed, tasks: tasks ?? TASK_IDS,
  });
  const result = {
    ...sim,
    generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/active_probe_eval.mjs',
    options: { steps: steps ?? D.simSteps, subjects: subjects ?? D.simSubjects, seed: seed ?? D.simSeed, tasks: tasks ?? TASK_IDS },
    caveat: '合成被试与合成似然表模拟；仅验证 EIG/随机/固定顺序策略差异，不代表真实读心、真实准确率、真实被试效应或临床/测谎结论（真实数据待 ACC-02）。',
  };
  if (!sim.available) emit(result, `\n主动探测模拟不可用（${sim.reason}）｜仅合成，不代表真实读心或真实准确率`);
  const rows = Object.entries(sim.strategies).map(([k, v]) => `${k}=acc ${v.accuracy}/熵 ${v.meanFinalEntropy}`).join('；');
  emit(result, `\n主动探测模拟（合成 ${sim.subjects} 被试 × ${sim.steps} 步，seed=${sim.seed}）：${rows}；EIG vs 随机 Δacc=${sim.comparison.eigVsRandom?.accuracyDelta ?? '—'}，EIG vs 固定 Δacc=${sim.comparison.eigVsFixed?.accuracyDelta ?? '—'} ｜合成夹具，不代表真实读心或真实准确率`);
}

// analyze
allow(['out']);
if (positionals.length !== 1) fail(`analyze 需要且只需要 1 个 JSON 文件（当前 ${positionals.length} 个位置参数）`);
const inputFile = positionals[0];
let text;
try { text = readFileSync(inputFile, 'utf8'); } catch (err) { fail(`无法读取 ${inputFile}：${err?.message || err}`); }
let parsed;
try { parsed = JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${inputFile}：${err?.message || err}`); }
if (!parsed || typeof parsed !== 'object') fail(`输入结构错误：需要 JSON 对象或步骤数组（当前 ${parsed === null ? 'null' : typeof parsed}）`);
if (Array.isArray(parsed) && parsed.some((x) => x == null || typeof x !== 'object' || Array.isArray(x))) {
  // 数组元素非法由分析器逐条跳过计数；仅当整体不是对象数组时在此报结构错误
}
const analysis = buildActiveProbeAnalysis(parsed);
const result = {
  ...analysis,
  generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/active_probe_eval.mjs',
  source: { file: path.basename(inputFile) },
};
if (!analysis.available) {
  emit(result, `\n主动探测离线复算不可用（${analysis.reason}）｜仅工具链，不代表真实读心或真实准确率`);
}
const mismatchText = analysis.replayOk ? '复算一致' : `复算不一致 ${analysis.mismatches.length} 处`;
emit(result, `\n主动探测离线复算：有效步骤 ${analysis.stepCount}（跳过 ${analysis.skippedSteps}）；最终 MAP=${analysis.mapState}（${analysis.mapProbability}）熵 ${analysis.finalEntropy}；平均 EIG ${analysis.meanSelectedEig}，${mismatchText}｜合成/工具链验证，不代表真实读心或真实准确率`);
