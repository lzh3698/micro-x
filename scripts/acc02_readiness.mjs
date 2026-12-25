/**
 * scripts/acc02_readiness.mjs — ACC-02 真实数据接入预检 CLI（第一百零三批）
 *
 * 用法：
 *   node scripts/acc02_readiness.mjs audit <manifest.json> [--out report.json]
 *     [--min-subjects N] [--min-au-events N] [--min-emotion N] [--min-raters N] [--min-annotation-items N]
 *     [--require-ready]
 *   node scripts/acc02_readiness.mjs markdown <manifest.json> [同 audit 阈值与 --out/--require-ready]
 *   node scripts/acc02_readiness.mjs template [--study-id ID] [--out manifest.json]
 *   node scripts/acc02_readiness.mjs --help
 *
 * 说明：
 *  - audit/markdown 读取接入清单（schema microx-acc02-intake / version 1），输出预检报告（JSON 或确定性 Markdown），
 *    `--out` 与 stdout 逐字节一致；报告始终 realDataVerified=false、requiresHumanReview=true、noAccuracyClaim=true。
 *  - 默认退出码 0（报告生成，无论 intakeReady 与否）；--require-ready 时 intakeReady=false 退出 1（仍输出报告）；
 *    参数/文件/JSON/顶层类型错误退出 2 且 stdout 为空、stderr 含原因与用法。
 *  - 只做材料齐备度/格式/阈值预检，不验证伦理批件、同意书或数据来源真实性，不代表真实数据验证、真实准确率、
 *    风险保证或诊断/测谎结论。
 */
import { readFileSync, writeFileSync, writeSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import {
  ACC02_READINESS_DEFAULTS,
  auditAcc02Readiness,
  summarizeReadiness,
  renderAcc02ReadinessMarkdown,
  buildIntakeTemplate,
} from '../assets/js/acc02-readiness.js';

const USAGE = [
  '用法：',
  '  node scripts/acc02_readiness.mjs audit <manifest.json> [选项]',
  '  node scripts/acc02_readiness.mjs markdown <manifest.json> [选项]',
  '  node scripts/acc02_readiness.mjs template [--study-id ID] [--out manifest.json]',
  '  node scripts/acc02_readiness.mjs --help',
  '',
  '子命令：',
  '  audit      校验接入清单并输出 microx-acc02-readiness JSON 报告（含 14 道门禁/阻断项/清单 SHA-256）',
  '  markdown   同 audit，输出确定性 Markdown 预检报告',
  '  template   输出空白接入清单模板（占位符，须由真实项目填写；不代表真实验证）',
  '',
  '选项：',
  '  --out FILE                 写出报告（stdout 仍输出同一内容，逐字节一致）',
  '  --min-subjects N           最少受试者数门槛（默认 30）',
  '  --min-au-events N          每个 AU 最少正例事件数门槛（默认 100）',
  '  --min-emotion N            每个情绪类别最少样本数门槛（默认 30）',
  '  --min-raters N             最少独立标注者数门槛（默认 2）',
  '  --min-annotation-items N   最少共同标注条目数门槛（默认 20）',
  '  --require-ready            intakeReady=false 时退出 1（仍输出报告）；audit/markdown 可用',
  '  --study-id ID              template 用：写入 studyId（默认空）',
  '  --help, -h                 显示本帮助',
  '',
  '边界：仅核对材料字段/格式/阈值是否齐备，不验证伦理批件、同意书或数据来源真实性；report.realDataVerified 恒为 false，',
  'intakeReady=true 仅表示可提交人工伦理/数据治理复核，不代表真实数据验证、真实准确率、风险保证或诊断/测谎结论。',
].join('\n');

const fail = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail('缺少子命令');
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }

const sub = args[0];
if (!['audit', 'markdown', 'template'].includes(sub)) fail(`未知子命令 ${sub}`);

const flagSpec = {
  audit: new Set(['--out', '--min-subjects', '--min-au-events', '--min-emotion', '--min-raters', '--min-annotation-items', '--require-ready']),
  markdown: new Set(['--out', '--min-subjects', '--min-au-events', '--min-emotion', '--min-raters', '--min-annotation-items', '--require-ready']),
  template: new Set(['--out', '--study-id']),
};
const allowed = flagSpec[sub];
const valueFlags = new Set(['--out', '--min-subjects', '--min-au-events', '--min-emotion', '--min-raters', '--min-annotation-items', '--study-id']);
const opts = { out: null, requireReady: false, studyId: '', thresholds: {} };
let manifestPath = null;

const parsePositiveInt = (flag, raw) => {
  if (!/^\d+$/.test(raw) || Number(raw) < 1) fail(`${flag} 需要正整数（当前 ${raw}）`);
  return Number(raw);
};
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    if (!allowed.has(a)) fail(`未知选项 ${a}`);
    if (a === '--require-ready') { opts.requireReady = true; continue; }
    const v = args[++i];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值`);
    if (a === '--out') opts.out = v;
    else if (a === '--study-id') opts.studyId = v;
    else if (a === '--min-subjects') opts.thresholds.minSubjects = parsePositiveInt(a, v);
    else if (a === '--min-au-events') opts.thresholds.minAuPositiveEvents = parsePositiveInt(a, v);
    else if (a === '--min-emotion') opts.thresholds.minPerEmotionClass = parsePositiveInt(a, v);
    else if (a === '--min-raters') opts.thresholds.minRaters = parsePositiveInt(a, v);
    else if (a === '--min-annotation-items') opts.thresholds.minAnnotationItems = parsePositiveInt(a, v);
  } else {
    if (sub === 'template') fail(`template 不接受位置参数（${a}）`);
    if (manifestPath != null) fail(`只能提供一个清单文件（多余参数 ${a}）`);
    manifestPath = a;
  }
}

const emit = (text, outFile) => {
  if (outFile) {
    try {
      const abs = path.resolve(outFile);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, text, 'utf8');
    } catch (e) {
      fail(`无法写入输出文件 ${outFile}：${e?.message || e}`);
    }
  }
  writeSync(1, text);
};

if (sub === 'template') {
  const tpl = buildIntakeTemplate({ studyId: opts.studyId });
  const text = `${JSON.stringify(tpl, null, 2)}\n`;
  emit(text, opts.out);
  console.error('ACC-02 接入清单模板已输出（占位符，须由真实项目填写；不代表真实验证）');
  process.exit(0);
}

if (manifestPath == null) fail(`${sub} 缺少清单文件`);
let rawText;
try { rawText = readFileSync(manifestPath, 'utf8'); } catch { fail(`无法读取清单文件：${manifestPath}`); }
let manifest;
try { manifest = JSON.parse(rawText); } catch (e) { fail(`无法解析 JSON（${manifestPath}）：${e?.message || e}`); }
if (manifest == null || typeof manifest !== 'object' || Array.isArray(manifest)) fail('清单顶层必须为 JSON 对象');

const report = auditAcc02Readiness(manifest, opts.thresholds);
const summary = summarizeReadiness(report);
const blockersText = summary.blockers.length ? summary.blockers.join(', ') : '无';

if (sub === 'audit') {
  const out = {
    ...report,
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    tool: 'scripts/acc02_readiness.mjs',
    source: path.basename(manifestPath),
    cliOptions: { requireReady: opts.requireReady === true, thresholds: opts.thresholds },
  };
  emit(`${JSON.stringify(out, null, 2)}\n`, opts.out);
} else {
  const md = renderAcc02ReadinessMarkdown(report);
  if (!md.available) fail('预检报告渲染失败');
  emit(`${md.markdown}\n`, opts.out);
}

console.error(`ACC-02 接入预检：intakeReady=${report.intakeReady}，门禁 ${report.passedGates}/${report.totalGates}，realDataVerified=false（仅材料预检，不代表真实验证）；未通过：${blockersText}`);
if (opts.requireReady === true && report.intakeReady !== true) {
  console.error('--require-ready：intakeReady=false，退出 1');
  process.exit(1);
}
process.exit(0);
