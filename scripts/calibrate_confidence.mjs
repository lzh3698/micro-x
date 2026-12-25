/**
 * scripts/calibrate_confidence.mjs — ACC-11 / EXT-B-05：置信度校准离线拟合（Platt scaling + 可靠性分箱）
 *
 * 用法：
 *   node scripts/calibrate_confidence.mjs session.json annotation-set.json [--out calib.json] [--bins 5] [--tol 0.25]
 *     [--target-risk 0.05] [--min-coverage 0.2] [--select-confidence 0.95]
 *     [--diagram reliability.svg] [--lang zh|en]
 *   npm run calibrate:confidence -- session.json annotation-set.json --out models/confidence-calibration.json
 *
 * 批次 81（ACC-11 选择性预测）：校准包额外输出
 *   - riskCoverage：校准后置信度上的风险-覆盖曲线、risk@50/80/90%、AURC/E-AURC；
 *   - selective：在 coverage ≥ --min-coverage 下、被接受样本错误率单侧 Clopper–Pearson 上界（--select-confidence）
 *     ≤ --target-risk 的最大覆盖率阈值；无可行阈值时 feasible=false（运行时保持原输出、不启用受控拒识）。
 *   阈值只能在 calib/val 受试者上拟合并在独立冻结测试集上验证；合成夹具仅验证工具链。
 *
 * 输入：
 *   session.json          —— 应用导出的会话 JSON（events[] 含 id/startSec/reading.confidence）或保存会话（session.events）
 *   annotation-set.json   —— 审核工作台「导出评估集 JSON」（events[] 含 id/startSec/annotation.label: true|false|unsure）
 *
 * 校准目标：P(事件为真 | reading.confidence) —— 即当前启发式「证据充分度」与审核标注正确率之间的映射；
 *  - 仅 true/false 标注进入拟合（unsure/未标注/伪迹跳过），先按 id 匹配会话事件，缺失时用 tol 秒内最近的 startSec；
 *  - 样本 <10 或标签全相同：fitPlattScaling 返回 calibrated=false / degenerate=true，运行时不会改变输出；
 *  - 输出包含 platt(a,b,n)、校准前后可靠性分箱、ECE/Brier 与跳过计数，可直接被主程序 ?confidenceCalib= 加载；
 *  - --diagram 额外输出自包含可靠性图 SVG（校准前/后点线 + 完美校准对角线 + 图例/ECE/Brier，--lang en 可英译）；
 *  - 真实研究/对外声明仍需在合规标注集与冻结测试集上评估（见 docs/研究验证方案.md ACC-11/ACC-18/ACC-02）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fitConfidenceCalibration, validateConfidenceCalibration, reliabilityDiagramSVG } from '../assets/js/reliability.js';

const USAGE = '用法：node scripts/calibrate_confidence.mjs session.json annotation-set.json [--out calib.json] [--bins 5] [--tol 0.25] [--target-risk 0.05] [--min-coverage 0.2] [--select-confidence 0.95] [--diagram reliability.svg] [--lang zh|en]';
const args = process.argv.slice(2);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (['--out', '--bins', '--tol', '--diagram', '--lang', '--target-risk', '--min-coverage', '--select-confidence'].includes(args[i])) { i++; continue; }
  if (args[i].startsWith('--')) continue;
  positional.push(args[i]);
}
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const diagramArg = args.indexOf('--diagram');
const diagramFile = valueOf('--diagram');
if (diagramArg >= 0 && !diagramFile) { console.error('--diagram 需要输出路径，例如 --diagram reliability.svg\n' + USAGE); process.exit(2); }
const langArg = args.indexOf('--lang');
const lang = langArg >= 0 ? valueOf('--lang') : 'zh';
if (langArg >= 0 && lang !== 'zh' && lang !== 'en') { console.error('--lang 仅支持 zh 或 en\n' + USAGE); process.exit(2); }
const [sessionFile, annotationFile] = positional;
if (!sessionFile || !annotationFile) { console.error(USAGE); process.exit(2); }

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`无法读取 ${label}（${file}）：${err?.message || err}`);
    process.exit(2);
  }
}

const session = readJson(sessionFile, '会话 JSON');
const annotation = readJson(annotationFile, '标注集 JSON');
const sessionEvents = Array.isArray(session?.events) ? session.events
  : Array.isArray(session?.session?.events) ? session.session.events : null;
const annEvents = Array.isArray(annotation) ? annotation
  : Array.isArray(annotation?.events) ? annotation.events : null;
if (!sessionEvents) { console.error('会话 JSON 缺少 events 数组'); process.exit(2); }
if (!annEvents) { console.error('标注集 JSON 需包含 events 数组'); process.exit(2); }

const bins = Math.max(2, Math.min(20, Number(valueOf('--bins')) || 5));
const tolSec = Math.max(0.01, Math.min(5, Number(valueOf('--tol')) || 0.25));
const outFile = valueOf('--out');
// 批次 81：选择性预测阈值选项（严格校验，缺失/越界退出 2）
function ratioOption(flag, fallback, { allowOne = false } = {}) {
  if (!args.includes(flag)) return fallback;
  const raw = valueOf(flag);
  if (raw == null) { console.error(`${flag} 需要 (0,${allowOne ? '1' : '1)'} 之间的数值，例如 ${flag} ${fallback}\n${USAGE}`); process.exit(2); }
  const n = Number(raw);
  const okRange = Number.isFinite(n) && n > 0 && (allowOne ? n <= 1 : n < 1);
  if (!okRange) { console.error(`${flag} 需要在 (0,${allowOne ? '1' : '1)'} 之间（当前 ${raw}）\n${USAGE}`); process.exit(2); }
  return n;
}
const targetRisk = ratioOption('--target-risk', 0.05);
const minCoverage = ratioOption('--min-coverage', 0.2, { allowOne: true });
const selectiveConfidence = ratioOption('--select-confidence', 0.95);

const byId = new Map();
for (const e of sessionEvents) if (e && e.id != null) byId.set(String(e.id), e);
const skipped = { artifact: 0, unlabeledOrUnsure: 0, unmatched: 0, missingConfidence: 0 };
const pairs = [];
for (const ann of annEvents) {
  if (!ann || typeof ann !== 'object') continue;
  const label = ann.annotation?.label ?? ann.label ?? null;
  if (ann.artifact) { skipped.artifact += 1; continue; }
  if (label !== 'true' && label !== 'false') { skipped.unlabeledOrUnsure += 1; continue; }
  let ev = ann.id != null ? byId.get(String(ann.id)) : null;
  if (!ev) {
    const t = Number(ann.startSec ?? ann.tStart);
    if (Number.isFinite(t)) {
      let best = null, bestD = Infinity;
      for (const e of sessionEvents) {
        const et = Number(e?.startSec ?? e?.tStart);
        if (!Number.isFinite(et)) continue;
        const d = Math.abs(et - t);
        if (d < bestD) { bestD = d; best = e; }
      }
      if (best && bestD <= tolSec) ev = best;
    }
  }
  if (!ev) { skipped.unmatched += 1; continue; }
  const conf = Number(ev.reading?.confidence ?? ev.confidence);
  if (!Number.isFinite(conf)) { skipped.missingConfidence += 1; continue; }
  pairs.push({ confidence: conf, correct: label === 'true' });
}

const fitted = fitConfidenceCalibration(pairs, {
  bins, target: 'event-validity', targetRisk, minCoverage, selectiveConfidence,
});
const pack = {
  ...fitted,
  source: {
    tool: 'scripts/calibrate_confidence.mjs',
    sessionFile,
    annotationFile,
    sessionEvents: sessionEvents.length,
    annotationEvents: annEvents.length,
    pairs: pairs.length,
    positives: pairs.filter((p) => p.correct).length,
    negatives: pairs.filter((p) => !p.correct).length,
    skipped,
    matching: 'id first, else nearest startSec within tolSec',
    tolSec,
  },
  syntheticOnly: false,
};
const check = validateConfidenceCalibration(pack);
if (!check.ok) { console.error('内部错误：生成的校准文件未通过校验：' + check.errors.join('; ')); process.exit(1); }
const text = JSON.stringify(pack, null, 2);
if (diagramFile) {
  try {
    writeFileSync(diagramFile, reliabilityDiagramSVG(pack, { lang }) + '\n');
  } catch (err) {
    console.error(`无法写入可靠性图 ${diagramFile}：${err?.message || err}`);
    process.exit(2);
  }
}
const summary = [
  `pairs=${pack.source.pairs}（true=${pack.source.positives} / false=${pack.source.negatives}） skipped=${JSON.stringify(skipped)}`,
  `platt: a=${pack.platt.a} b=${pack.platt.b} calibrated=${pack.platt.calibrated}${pack.platt.degenerate ? ' degenerate=true' : ''} n=${pack.platt.n}`,
  `reliability: ECE ${pack.reliability.eceBefore} → ${pack.reliability.eceAfter}；Brier ${pack.reliability.brierBefore} → ${pack.reliability.brierAfter}（bins=${bins}）`,
  `riskCoverage: AURC=${pack.riskCoverage?.aurc ?? '—'} E-AURC=${pack.riskCoverage?.eaurc ?? '—'} risk@50%=${pack.riskCoverage?.riskAtCoverage?.['0.5']?.errorRate ?? '—'} risk@80%=${pack.riskCoverage?.riskAtCoverage?.['0.8']?.errorRate ?? '—'} risk@90%=${pack.riskCoverage?.riskAtCoverage?.['0.9']?.errorRate ?? '—'}`,
  `selective: ${pack.selective?.feasible ? `feasible threshold=${pack.selective.threshold} coverage=${pack.selective.coverage} errorUpperBound=${pack.selective.errorUpperBound} (targetRisk=${pack.selective.targetRisk}, confidence=${pack.selective.confidence})` : `infeasible（${pack.selective?.reason || 'no-feasible-threshold'}；targetRisk=${pack.selective?.targetRisk} minCoverage=${pack.selective?.minCoverage} confidence=${pack.selective?.confidence}）`}`,
  ...(diagramFile ? [`diagram: ${diagramFile}（lang=${lang}）`] : []),
].join('\n');
if (outFile) {
  writeFileSync(outFile, text + '\n');
  console.log(`已写入 ${outFile}\n${summary}`);
} else {
  process.stdout.write(text + '\n');
  console.error(summary);
}
process.exit(0);
