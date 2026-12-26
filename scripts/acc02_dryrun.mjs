/**
 * scripts/acc02_dryrun.mjs — P0-5（F-01）ACC-02 采集/标注/打包/预检干跑（纯 Node，无浏览器）
 *
 * 目的：在不伪造真实数据的前提下，用现有组件走通“会话导出 → 标注集一致性 → 多模态规范模拟 →
 *       接入清单模板 → readiness 14 道门禁审计 → 缺口清单”全流程，提前暴露打包/字段/门禁缺口。
 *
 * 重要：全部输入为合成样例/空白模板（syntheticOnly=true），readiness 预检必然未就绪（intakeReady=false），
 *       产出的缺口清单用于准备真实 ACC-02 材料；不代表真实数据验证、真实准确率或伦理审批。
 *
 * 用法：node scripts/acc02_dryrun.mjs [--out DIR] [--json] [--help]
 *   默认仅向 stdout 输出 JSON 摘要；--out DIR 时同时写出全部干跑工件（session/annotations/multimodal/
 *   intake-manifest/readiness-report/gap-list.md）。
 * 退出码：0 干跑流程完整执行；2 参数/文件/写入错误。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../assets/js/version.js';
import { validateSessionExport } from '../assets/js/schema.js';
import { summarizeAgreement } from '../assets/js/annotation-agreement.js';
import { simulateMultimodalStream, MULTIMODAL_DEFAULTS } from '../assets/js/multimodal.js';
import {
  auditAcc02Readiness, summarizeReadiness, renderAcc02ReadinessMarkdown, buildIntakeTemplate,
} from '../assets/js/acc02-readiness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = [
  '用法：node scripts/acc02_dryrun.mjs [--out DIR] [--json] [--help]',
  '',
  '选项：',
  '  --out DIR   写出干跑工件到 DIR（session.json / annotations.json / multimodal-sim.json / intake-manifest.json / readiness-report.json / gap-list.md）',
  '  --json      保持 stdout 输出 JSON 摘要（默认行为，兼容 CI）',
  '  --help, -h  显示本帮助',
  '',
  '说明：干跑输入为 samples/demo-session.json、合成多模态流与空白接入清单模板（syntheticOnly=true），',
  '      readiness 审计预期未就绪（intakeReady=false）；仅验证库/脚本/字段/门禁链路，不代表真实数据验证。',
].join('\n');
const fail = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(2); };
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let outDir = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json') continue;
  if (a === '--out') {
    const v = args[++i];
    if (!v || v.startsWith('--')) fail('--out 需要目录参数');
    outDir = path.resolve(v);
    continue;
  }
  fail(`未知参数：${a}`);
}

const steps = [];
const artifacts = {};
let sessionOk = false;
let annotationOk = false;
let multimodalOk = false;
let templateOk = false;
let report = null;

try {
  // 1) 会话导出（合成样例）→ schema 校验
  const sessionPath = path.join(ROOT, 'samples/demo-session.json');
  const session = JSON.parse(readFileSync(sessionPath, 'utf8'));
  const sessionCheck = validateSessionExport(session);
  sessionOk = sessionCheck.ok === true;
  steps.push({ id: 'session-export', ok: sessionOk, detail: `events=${Array.isArray(session.events) ? session.events.length : 0}`, errors: sessionCheck.errors.slice(0, 5) });
  artifacts.session = session;

  // 2) 标注集（两合成标注者，含少量有意分歧）→ 一致性统计
  const events = Array.isArray(session.events) ? session.events : [];
  const labelsA = {};
  const labelsB = {};
  const items = [];
  events.forEach((e, i) => {
    const id = `evt-${String(e.id ?? i + 1)}`;
    const a = i % 4 === 0 ? 'false' : 'true';
    const b = i % 7 === 0 ? 'false' : 'true';
    labelsA[id] = a;
    labelsB[id] = b;
    items.push({ itemId: id, raterId: 'dryrun-rater-a', label: a });
    items.push({ itemId: id, raterId: 'dryrun-rater-b', label: b });
  });
  const agreement = summarizeAgreement(
    [{ id: 'dryrun-rater-a', labels: labelsA }, { id: 'dryrun-rater-b', labels: labelsB }],
    { categories: ['true', 'false', 'unsure'], bootstrap: 30 },
  );
  annotationOk = items.length > 0 && Array.isArray(agreement.raters);
  const annotationSet = {
    schema: 'microx-annotation-set', version: 1, syntheticOnly: true,
    note: '干跑用合成标注集：由 samples/demo-session.json 事件派生，两名合成标注者，含少量有意分歧；不得当作真实标注。',
    items, agreement,
  };
  artifacts.annotations = annotationSet;
  steps.push({ id: 'annotation-set', ok: annotationOk, detail: `items=${items.length}, raters=${agreement.raterCount}`, warnings: (agreement.warnings || []).slice(0, 5) });

  // 3) 多模态规范模拟（syntheticOnly）→ 记录数与缺失摘要
  const sim = simulateMultimodalStream({ duration: 12, rate: 4, seed: 7 });
  multimodalOk = sim.available === true && sim.recordCount > 0;
  const multimodalSim = {
    schema: 'microx-acc02-dryrun-multimodal', version: 1, syntheticOnly: true,
    modalities: [...MULTIMODAL_DEFAULTS.modalities],
    recordCount: sim.recordCount, counts: sim.counts, truthSummary: sim.truthSummary || null,
    warnings: sim.warnings || [], caveat: sim.caveat || null,
    note: '干跑用合成多模态流（时长 12s、4Hz、seed=7），仅验证统一时间轴/缺失结构可被采集端产出并记录；不代表真实传感器数据。',
  };
  artifacts.multimodal = multimodalSim;
  steps.push({ id: 'multimodal-sim', ok: multimodalOk, detail: `records=${sim.recordCount}, modalities=${multimodalSim.modalities.length}` });

  // 4) 接入清单模板（空白占位，不伪造真实材料）→ readiness 审计 + Markdown + 缺口清单
  const manifest = buildIntakeTemplate({ studyId: 'dryrun-synthetic-only' });
  templateOk = manifest && manifest.schema === 'microx-acc02-intake';
  artifacts.manifest = manifest;
  report = auditAcc02Readiness(manifest);
  const summary = summarizeReadiness(report);
  const md = renderAcc02ReadinessMarkdown(report);
  const gaps = (report.gates || []).filter((g) => g.passed !== true).map((g) => ({
    id: g.id, title: g.title || '', reasons: Array.isArray(g.reasons) ? g.reasons : [],
  }));
  const gapLines = [
    '# ACC-02 干跑缺口清单（自动生成，合成输入）',
    '',
    `- 干跑时间：${new Date().toISOString()}`,
    `- 证据级别：synthetic_only；realDataVerified=false；requiresHumanReview=true`,
    `- 接入清单：空白模板（studyId=dryrun-synthetic-only）；readiness 预期未就绪`,
    `- 门禁：${report.passedGates}/${report.totalGates} 通过；intakeReady=${report.intakeReady}`,
    '',
    '## 未通过门禁（真实项目需逐项补齐）',
    '',
    ...gaps.map((g) => `- [ ] **${g.id}**（${g.title}）：${g.reasons.join(', ') || '未通过'}`),
    '',
    '## 说明',
    '',
    report.caveat || summary.caveat || '',
    '',
  ];
  const gapListMd = gapLines.join('\n');
  steps.push({ id: 'readiness-audit', ok: report.available !== false, detail: `intakeReady=${report.intakeReady}, gates=${report.passedGates}/${report.totalGates}`, expectedNotReady: report.intakeReady === false });
  artifacts.readinessReport = report;
  artifacts.gapListMd = gapListMd;

  if (outDir) {
    try {
      mkdirSync(outDir, { recursive: true });
      const w = (name, content) => {
        const abs = path.join(outDir, name);
        const text = typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;
        writeFileSync(abs, text, 'utf8');
      };
      w('session.json', session);
      w('annotations.json', annotationSet);
      w('multimodal-sim.json', multimodalSim);
      w('intake-manifest.json', manifest);
      w('readiness-report.json', report);
      w('gap-list.md', gapListMd);
      artifacts.outDir = outDir;
      artifacts.written = readdirSync(outDir).sort();
    } catch (e) {
      fail(`无法写出干跑工件到 ${outDir}：${e?.message || e}`);
    }
  }

  const okSteps = steps.every((s) => s.ok === true);
  const out = {
    schema: 'microx-acc02-dryrun', version: 1,
    generatedAt: new Date().toISOString(), app: 'MICRO-X', appVersion: APP_VERSION,
    tool: 'scripts/acc02_dryrun.mjs',
    syntheticOnly: true, evidenceLevel: 'synthetic_only', noAccuracyClaim: true,
    realDataVerified: false, requiresHumanReview: true,
    ok: okSteps,
    steps,
    readiness: {
      intakeReady: report.intakeReady === true,
      passedGates: report.passedGates, totalGates: report.totalGates,
      failedGates: report.failedGates || gaps.map((g) => g.id),
      gaps,
    },
    artifacts: {
      session: { schema: 'microx-session-export', events: events.length, syntheticOnly: true },
      annotations: { items: items.length, raters: agreement.raterCount, syntheticOnly: true },
      multimodal: { recordCount: sim.recordCount, modalities: multimodalSim.modalities.length, syntheticOnly: true },
      manifest: { schema: manifest.schema, studyId: manifest.studyId, template: true },
      outDir: outDir || null, written: artifacts.written || [],
    },
    gapList: gaps,
    caveat: 'ACC-02 干跑仅用合成会话样例、合成标注、合成多模态流与空白接入清单模板验证“导出→标注→打包→门禁审计→缺口清单”链路；readiness 必然未就绪（intakeReady=false），realDataVerified 恒为 false；不代表真实数据验证、真实准确率、伦理审批或诊断/测谎结论。',
  };
  if (outDir) out.written = artifacts.written;
  if (outDir) out.gapListMd = gapListMd;
  console.log(JSON.stringify(out, null, 2));
  console.error(`ACC-02 干跑完成：steps ${steps.filter((s) => s.ok).length}/${steps.length} ok；readiness ${report.passedGates}/${report.totalGates}（intakeReady=${report.intakeReady}，预期未就绪）；缺口 ${gaps.length} 项${outDir ? `；工件已写入 ${outDir}` : ''}`);
  process.exit(0);
} catch (err) {
  console.error(`ACC-02 干跑失败：${err?.message || err}\n${USAGE}`);
  void existsSync;
  process.exit(2);
}
