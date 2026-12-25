#!/usr/bin/env node
/**
 * scripts/blind_eval_protocol.mjs — 盲测提交协议与模型/数据卡登记表 CLI（候选批次 94 / 第九十四批）
 *
 * 用法：
 *   node scripts/blind_eval_protocol.mjs init manifest.json [--salt S] [--out protocol.json]
 *   node scripts/blind_eval_protocol.mjs verify protocol.json [--labels labels.json] [--salt S] [--out verify.json]
 *   node scripts/blind_eval_protocol.mjs submit protocol.json submission.json [--out receipt.json]
 *   node scripts/blind_eval_protocol.mjs card card-input.json [--out card.json]
 *   node scripts/blind_eval_protocol.mjs verify-card card.json [--out verification.json]
 *
 * 行为：
 *  - init：读取协议清单（含隐藏标签），输出只含加盐 SHA-256 标签承诺的盲测协议（绝不输出原始隐藏标签）；
 *  - verify：校验协议缺项/哈希/预算/标签承诺；无效/缺项 exit 2（stderr 列 issues，stdout 为空）；
 *  - submit：校验协议、预算与模型/配置/数据 SHA-256（可选 predictionSha256），通过输出确定性收据与更新协议副本；
 *    缺字段/哈希不匹配/超预算 exit 2；不修改原协议文件；
 *  - card/verify-card：构建/校验模型与数据卡登记表；合成证据等级不得声称真实数据验证；
 *  - 参数/文件/JSON/结构/写入错误 exit 2；成功 exit 0 且 stdout 与 --out 逐字节一致；--help/-h exit 0。
 * 边界：全部为协议/登记表/哈希校验工具链验证，不代表真实数据、真实预注册或真实准确率；真实盲测与真实数据仍待 ACC-02。
 */
import { readFileSync, writeFileSync, mkdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  BLIND_PROTOCOL_DEFAULTS, createBlindProtocol, verifyBlindProtocol, recordBlindSubmission,
  buildModelDataCard, validateModelDataCard,
} from '../assets/js/eval-governance.js';

const USAGE = [
  '用法：node scripts/blind_eval_protocol.mjs <init|verify|submit|card|verify-card> [选项]',
  '  盲测提交协议与模型/数据卡登记表（合成/工具链验证；不代表真实预注册或真实准确率；真实数据待 ACC-02）',
  '  init manifest.json [--salt S] [--out protocol.json]',
  '  verify protocol.json [--labels labels.json] [--salt S] [--out verify.json]',
  '  submit protocol.json submission.json [--out receipt.json]',
  '  card card-input.json [--out card.json]',
  '  verify-card card.json [--out verification.json]',
  '  --out file.json     写出与 stdout 相同的 JSON',
  '  --salt S            隐藏标签承诺盐（init/verify；默认内置合成盐）',
  '  --labels file.json  verify 时复核隐藏标签承诺（数组或 { "labels": [...] }）',
  '  --help              显示本帮助',
  '退出码：0 成功；2 参数/文件/JSON/结构/协议校验缺项/提交被拒/卡片非法/写入错误。',
].join('\n');

const fail = (msg) => { writeSync(2, `${msg}\n${USAGE}\n`); process.exit(2); };
const rawArgs = process.argv.slice(2);
if (!rawArgs.length) fail(USAGE);
if (rawArgs.includes('--help') || rawArgs.includes('-h')) { writeSync(1, USAGE + '\n'); process.exit(0); }
const command = rawArgs[0];
if (!['init', 'verify', 'submit', 'card', 'verify-card'].includes(command)) fail(`未知子命令 ${command}`);

const valueFlags = new Set(['--out', '--salt', '--labels']);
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

const allow = (keys) => {
  for (const k of Object.keys(raw)) if (!keys.includes(k)) fail(`${command} 不支持选项 --${k}`);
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
const readJson = (file, label) => {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { fail(`无法读取 ${label} ${file}：${err?.message || err}`); }
  try { return JSON.parse(text); } catch (err) { fail(`JSON 解析失败 ${label} ${file}：${err?.message || err}`); }
};
const issuesText = (issues) => (issues || []).map((it) => `${it.code}${it.field ? '@' + it.field : ''}`).join(', ') || 'unknown';
const meta = () => ({ generatedAt: new Date().toISOString(), appVersion: APP_VERSION, tool: 'scripts/blind_eval_protocol.mjs' });
const DEG_NOTE = '（真实数据待 ACC-02）';

if (command === 'init') {
  allow(['salt', 'out']);
  if (positionals.length !== 1) fail(`init 需要且只需要 1 个协议清单 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const file = positionals[0];
  const manifest = readJson(file, '协议清单');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail(`输入结构错误：协议清单需为对象（当前 ${Array.isArray(manifest) ? 'array' : manifest === null ? 'null' : typeof manifest}）`);
  const created = createBlindProtocol(manifest, { salt: raw.salt });
  if (!created.available) fail(`协议清单校验失败（${issuesText(created.issues)}）`);
  const result = {
    ...created.protocol,
    ...meta(),
    source: { file: path.basename(file) },
    options: { saltProvided: raw.salt != null, saltDefaulted: raw.salt == null, maxSubmissions: created.protocol.maxSubmissions, testItems: created.protocol.testItems },
  };
  emit(result, `\n盲测协议已登记：${result.protocolId}（testItems=${result.testItems}，maxSubmissions=${result.maxSubmissions}，labelCommitment=${result.labelCommitment.slice(0, 16)}…，隐藏标签未输出）｜仅协议/哈希工具链验证，不代表真实预注册或真实准确率${DEG_NOTE}`);
}

if (command === 'verify') {
  allow(['salt', 'labels', 'out']);
  if (positionals.length !== 1) fail(`verify 需要且只需要 1 个协议 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const file = positionals[0];
  const protocol = readJson(file, '协议');
  if (!protocol || typeof protocol !== 'object' || Array.isArray(protocol)) fail(`输入结构错误：协议需为对象（当前 ${Array.isArray(protocol) ? 'array' : protocol === null ? 'null' : typeof protocol}）`);
  let hiddenLabels;
  if (raw.labels) {
    const labelsJson = readJson(raw.labels, '标签文件');
    if (Array.isArray(labelsJson)) hiddenLabels = labelsJson;
    else if (labelsJson && typeof labelsJson === 'object' && Array.isArray(labelsJson.labels)) hiddenLabels = labelsJson.labels;
    else fail(`输入结构错误：标签文件需为数组或 { "labels": [...] }`);
  }
  const verification = verifyBlindProtocol(protocol, { hiddenLabels, salt: raw.salt });
  if (!verification.available || !verification.valid) fail(`协议校验失败（${issuesText(verification.issues)}）`);
  const result = {
    ...verification,
    ...meta(),
    source: { file: path.basename(file) },
    options: { labelsChecked: hiddenLabels != null, saltProvided: raw.salt != null },
  };
  emit(result, `\n盲测协议校验通过：${result.protocolId}（提交 ${result.submissionCount}/${result.maxSubmissions}，剩余 ${result.remainingSubmissions}，标签承诺复核=${hiddenLabels != null ? '通过' : '未提供标签'}）｜fail-closed 协议校验工具链${DEG_NOTE}`);
}

if (command === 'submit') {
  allow(['out']);
  if (positionals.length !== 2) fail(`submit 需要且只需要 2 个位置参数（协议 JSON 与提交 JSON，当前 ${positionals.length} 个）`);
  const [protocolFile, submissionFile] = positionals;
  const protocol = readJson(protocolFile, '协议');
  if (!protocol || typeof protocol !== 'object' || Array.isArray(protocol)) fail(`输入结构错误：协议需为对象（当前 ${Array.isArray(protocol) ? 'array' : protocol === null ? 'null' : typeof protocol}）`);
  const submission = readJson(submissionFile, '提交');
  if (!submission || typeof submission !== 'object' || Array.isArray(submission)) fail(`输入结构错误：提交需为对象（当前 ${Array.isArray(submission) ? 'array' : submission === null ? 'null' : typeof submission}）`);
  const receipt = recordBlindSubmission(protocol, submission);
  if (!receipt.available || !receipt.accepted) fail(`提交被拒（${receipt.reason || 'rejected'}：${issuesText(receipt.issues)}）`);
  const result = {
    ...receipt,
    ...meta(),
    source: { protocolFile: path.basename(protocolFile), submissionFile: path.basename(submissionFile) },
    options: { protocolId: protocol.protocolId, submissionIndex: receipt.submissionIndex },
  };
  emit(result, `\n盲测提交已受理：${result.protocolId} 提交 #${result.submissionIndex}（receipt=${result.receiptId.slice(0, 16)}…，剩余 ${result.remainingSubmissions}，status=${result.status}；模型/配置/数据哈希与协议一致）｜仅协议/哈希工具链验证，不代表真实准确率${DEG_NOTE}`);
}

if (command === 'card') {
  allow(['out']);
  if (positionals.length !== 1) fail(`card 需要且只需要 1 个卡片输入 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const file = positionals[0];
  const input = readJson(file, '卡片输入');
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(`输入结构错误：卡片输入需为对象（当前 ${Array.isArray(input) ? 'array' : input === null ? 'null' : typeof input}）`);
  const built = buildModelDataCard(input);
  if (!built.available || !built.valid) fail(`模型/数据卡登记校验失败（${issuesText(built.issues)}）`);
  const result = {
    schema: 'microx-eval-governance-card',
    available: true,
    ...meta(),
    source: { file: path.basename(file) },
    card: built.card,
    verification: built.verification,
    options: { cardId: built.card.cardId, evidenceLevel: built.card.evaluation.evidenceLevel, realDataStatus: built.card.evaluation.realDataStatus },
    caveat: built.caveat,
  };
  emit(result, `\n模型/数据卡登记通过：${result.card.cardId}（证据等级=${result.card.evaluation.evidenceLevel}，真实数据状态=${result.card.evaluation.realDataStatus}，模型哈希=${result.card.model.sha256.slice(0, 12)}…，数据集 ${result.card.data.datasets.length} 个）｜仅登记/一致性工具链，不代表真实数据验证${DEG_NOTE}`);
}

if (command === 'verify-card') {
  allow(['out']);
  if (positionals.length !== 1) fail(`verify-card 需要且只需要 1 个卡片 JSON 文件（当前 ${positionals.length} 个位置参数）`);
  const file = positionals[0];
  const card = readJson(file, '卡片');
  if (!card || typeof card !== 'object' || Array.isArray(card)) fail(`输入结构错误：卡片需为对象（当前 ${Array.isArray(card) ? 'array' : card === null ? 'null' : typeof card}）`);
  const verification = validateModelDataCard(card);
  if (!verification.available || !verification.valid) fail(`模型/数据卡校验失败（${issuesText(verification.issues)}）`);
  const result = {
    ...verification,
    ...meta(),
    source: { file: path.basename(file) },
    options: { cardId: card.cardId },
  };
  emit(result, `\n模型/数据卡校验通过：${result.cardId}（checks=${Object.entries(result.checks).filter(([, v]) => v === true).length}/${Object.keys(result.checks).length}）｜登记一致性工具链${DEG_NOTE}`);
}
