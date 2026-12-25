/**
 * tests/calibration_tools.mjs — ACC-11 / EXT-B-05：scripts/calibrate_confidence.mjs 纯 Node 回归
 *
 * 用合成会话 JSON + 标注集 JSON 验证：
 *  - 按 id 匹配标注事件，Platt 拟合输出 schema/计数/ECE/Brier 改善与跳过计数；
 *  - 无 id 时按 startSec 容差匹配；
 *  - 退化标注（全相同）标记 degenerate/calibrated=false 且不改变输出；
 *  - 缺参退出码 2；输出文件可被 validateConfidenceCalibration 接受；
 *  - --diagram 输出自包含可靠性图 SVG（前/后分箱点线、对角线、ECE/Brier、无脚本/外链，--lang en 英译），
 *    退化校准仍可生成；--diagram 缺值/非法 --lang 退出 2；
 *  - 批次 81：riskCoverageCurve/AURC/E-AURC/risk@coverage、Clopper–Pearson 上界、fitSelectiveThreshold 可行/不可行与
 *    calibrateReadingConfidence accept/abstain；CLI --target-risk/--min-coverage/--select-confidence 正负例；
 *    样例夹具（confidence-calibration.sample.json 不可行阈值 / selective-calibration.sample.json 可行阈值）校验与运行时决策。
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateConfidenceCalibration, riskCoverageCurve, binomialUpperBound, fitSelectiveThreshold,
  calibrateReadingConfidence, fitConfidenceCalibration,
} from '../assets/js/reliability.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'calibrate_confidence.mjs');
const results = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const test = (name, fn) => { try { results.push([name, true, String(fn() ?? '')]); } catch (e) { results.push([name, false, String(e.message || e)]); } };
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' });

const tmp = mkdtempSync(path.join(tmpdir(), 'microx-calib-'));
try {
  // 40 个事件：前 20 个 confidence=0.35（60% 正确），后 20 个 0.85（75% 正确）；原始置信度偏离真实命中率
  const session = { app: 'MICRO-X', version: '1.0.0', events: [] };
  const ann = { app: 'MICRO-X', exportVersion: 1, events: [] };
  const annNoId = { app: 'MICRO-X', exportVersion: 1, events: [] };
  let positives = 0;
  for (let i = 0; i < 40; i++) {
    const conf = i < 20 ? 0.35 : 0.85;
    const ok = i < 20 ? i < 12 : (i - 20) < 15;
    const t = Number((i * 1.5 + 0.5).toFixed(2));
    session.events.push({ id: i + 1, startSec: t, durationMs: 320, type: 'micro', aus: { AU12: 0.8 }, reading: { confidence: conf, confidenceLevel: 'high', title: 't' }, confidence: conf });
    const label = ok ? 'true' : 'false';
    if (ok) positives += 1;
    ann.events.push({ id: i + 1, startSec: t, annotation: { label } });
    annNoId.events.push({ id: null, startSec: t, annotation: { label } });
  }
  // 额外标注：伪迹、unsure、会话中不存在的事件（分别进入 skipped 计数，不进入拟合）
  ann.events.push({ id: 9001, startSec: 500, annotation: { label: 'true' }, artifact: 'blink' });
  ann.events.push({ id: 9002, startSec: 501, annotation: { label: 'unsure' } });
  ann.events.push({ id: 9999, startSec: 9999, annotation: { label: 'true' } });
  const sessionFile = path.join(tmp, 'session.json');
  const annFile = path.join(tmp, 'ann.json');
  const annNoIdFile = path.join(tmp, 'ann-noid.json');
  const outFile = path.join(tmp, 'calib.json');
  writeFileSync(sessionFile, JSON.stringify(session));
  writeFileSync(annFile, JSON.stringify(ann));
  writeFileSync(annNoIdFile, JSON.stringify(annNoId));

  test('按 id 匹配并拟合：输出 schema/计数/skipped/ECE·Brier 改善', () => {
    const r = run([sessionFile, annFile, '--out', outFile, '--bins', '5']);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    assert(/pairs=40/.test(r.stdout), `stdout 缺少摘要：${r.stdout}`);
    const pack = JSON.parse(readFileSync(outFile, 'utf8'));
    const chk = validateConfidenceCalibration(pack);
    assert(chk.ok, chk.errors.join('; '));
    assert(pack.schema === 'microx-confidence-calibration' && pack.version === 1 && pack.target === 'event-validity', '校准包头部异常');
    assert(pack.platt.calibrated === true && pack.platt.n === 40 && pack.platt.a >= 0 && Number.isFinite(pack.platt.b), `Platt 参数异常：${JSON.stringify(pack.platt)}`);
    assert(pack.source.pairs === 40 && pack.source.positives === positives && pack.source.negatives === 40 - positives, `计数异常：${JSON.stringify(pack.source)}`);
    assert(pack.source.skipped.artifact === 1 && pack.source.skipped.unlabeledOrUnsure === 1 && pack.source.skipped.unmatched === 1, `skipped 异常：${JSON.stringify(pack.source.skipped)}`);
    assert(pack.reliability.n === 40 && pack.reliability.eceAfter <= pack.reliability.eceBefore && pack.reliability.brierAfter <= pack.reliability.brierBefore, `ECE/Brier 未改善：${JSON.stringify(pack.reliability)}`);
    assert(pack.reliability.eceAfter < pack.reliability.eceBefore, `ECE 应严格下降：${pack.reliability.eceBefore} → ${pack.reliability.eceAfter}`);
    return `pairs=${pack.source.pairs}（+${positives}/-${40 - positives}）；a=${pack.platt.a} b=${pack.platt.b}；ECE ${pack.reliability.eceBefore}→${pack.reliability.eceAfter}；Brier ${pack.reliability.brierBefore}→${pack.reliability.brierAfter}；skipped=${JSON.stringify(pack.source.skipped)}`;
  });

  test('无 id 时按 startSec 容差匹配（写入 stdout 的 JSON 可直接解析）', () => {
    const r = run([sessionFile, annNoIdFile, '--bins', '5']);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    const pack = JSON.parse(r.stdout);
    assert(pack.source.pairs === 40 && pack.source.skipped.unmatched === 0, `容差匹配异常：${JSON.stringify(pack.source)}`);
    assert(pack.source.matching.includes('nearest startSec'), 'source.matching 未标注匹配策略');
    assert(validateConfidenceCalibration(pack).ok, 'stdout 输出未通过校验');
    return `无 id 标注匹配 40/40；tolSec=${pack.source.tolSec}`;
  });

  test('退化标注（全部为真）：calibrated=false、degenerate=true、校准前后指标一致且可直接输出', () => {
    const degFile = path.join(tmp, 'ann-deg.json');
    writeFileSync(degFile, JSON.stringify({ events: session.events.map((e) => ({ id: e.id, startSec: e.startSec, annotation: { label: 'true' } })) }));
    const r = run([sessionFile, degFile]);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    const pack = JSON.parse(r.stdout);
    assert(validateConfidenceCalibration(pack).ok, '退化校准包应仍为结构合法');
    assert(pack.platt.calibrated === false && pack.platt.degenerate === true, `应标记退化：${JSON.stringify(pack.platt)}`);
    assert(pack.reliability.eceAfter === pack.reliability.eceBefore && pack.reliability.brierAfter === pack.reliability.brierBefore, '退化校准不应改变 ECE/Brier');
    return `全部标签为真 → calibrated=false degenerate=true；ECE=${pack.reliability.eceAfter}`;
  });

  test('缺参/不存在文件：退出码 2 并输出用法或错误', () => {
    const a = run([]);
    assert(a.status === 2 && /用法/.test(a.stderr), `缺参退出码=${a.status} stderr=${a.stderr}`);
    const b = run([sessionFile, path.join(tmp, 'missing.json')]);
    assert(b.status === 2 && /无法读取/.test(b.stderr), `缺文件退出码=${b.status} stderr=${b.stderr}`);
    return '缺参/缺文件均退出 2';
  });

  test('--diagram 输出自包含可靠性图 SVG（校准前/后点线、完美校准线、ECE/Brier 与图例；无脚本/外链）并支持 --lang en', () => {
    const svgFile = path.join(tmp, 'reliability.svg');
    const r = run([sessionFile, annFile, '--out', outFile, '--diagram', svgFile]);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    assert(r.stdout.includes('diagram:') && r.stdout.includes('reliability.svg'), `摘要缺少 diagram：${r.stdout}`);
    const pack = JSON.parse(readFileSync(outFile, 'utf8'));
    const svg = readFileSync(svgFile, 'utf8');
    assert(svg.startsWith('<svg ') && svg.includes('data-reliability-diagram="1"'), 'SVG 根节点异常');
    assert(!/<script/i.test(svg) && !/href=/.test(svg), 'SVG 不应包含脚本或外部链接');
    assert(svg.includes('role="img"') && /aria-label="[^"]+"/.test(svg), 'SVG 缺少无障碍角色/描述');
    assert(svg.includes('data-series="perfect"'), '缺少完美校准对角线');
    assert((svg.match(/<g data-series="before"/g) || []).length === 1 && (svg.match(/<g data-series="after"/g) || []).length === 1, '缺少校准前/后序列');
    const beforeCircles = ((svg.split('<g data-series="before"')[1] || '').split('</g>')[0].match(/<circle /g) || []).length;
    const afterCircles = ((svg.split('<g data-series="after"')[1] || '').split('</g>')[0].match(/<circle /g) || []).length;
    assert(beforeCircles === pack.reliability.before.bins.length && afterCircles === pack.reliability.after.bins.length, `分箱点数异常 before=${beforeCircles}/${pack.reliability.before.bins.length} after=${afterCircles}/${pack.reliability.after.bins.length}`);
    assert(svg.includes('置信度可靠性图') && svg.includes('平均置信度') && svg.includes('实际准确率') && svg.includes('校准前') && svg.includes('校准后') && svg.includes('完美校准'), '中文标签缺失');
    assert(svg.includes(`ECE ${pack.reliability.eceBefore} → ${pack.reliability.eceAfter}`), 'SVG 缺少 ECE 文本');
    assert(svg.includes(`Brier ${pack.reliability.brierBefore} → ${pack.reliability.brierAfter}`), 'SVG 缺少 Brier 文本');
    assert(svg.includes(`Platt a=${pack.platt.a} b=${pack.platt.b}`), 'SVG 缺少 Platt 参数');
    // --lang en 且不带 --out：stdout 仍为可校验的校准包 JSON，摘要走 stderr
    const svgEnFile = path.join(tmp, 'reliability-en.svg');
    const r2 = run([sessionFile, annFile, '--diagram', svgEnFile, '--lang', 'en']);
    assert(r2.status === 0, `英文退出码=${r2.status} stderr=${r2.stderr}`);
    const pack2 = JSON.parse(r2.stdout);
    assert(validateConfidenceCalibration(pack2).ok, '英文运行 stdout 应为合法校准包 JSON');
    assert(r2.stderr.includes('diagram:') && r2.stderr.includes('reliability-en.svg') && r2.stderr.includes('lang=en'), `stderr 摘要缺少 diagram：${r2.stderr}`);
    const svgEn = readFileSync(svgEnFile, 'utf8');
    assert(svgEn.includes('Confidence Reliability Diagram') && svgEn.includes('Mean confidence') && svgEn.includes('Observed accuracy') && svgEn.includes('Before calibration') && svgEn.includes('After calibration') && svgEn.includes('Perfect calibration'), '英文标签缺失');
    assert(!/[\u4e00-\u9fff]/.test(svgEn), '英文 SVG 残留中文');
    return `SVG ${svg.length}B（before ${beforeCircles} 点 / after ${afterCircles} 点，ECE ${pack.reliability.eceBefore}→${pack.reliability.eceAfter}）；英文 ${svgEn.length}B 无中文；无脚本/外链`;
  });

  test('退化校准仍可生成可靠性图；--diagram 缺值或非法 --lang 退出 2', () => {
    const degFile = path.join(tmp, 'ann-deg-diagram.json');
    const degOut = path.join(tmp, 'deg-calib.json');
    const degSvg = path.join(tmp, 'deg.svg');
    writeFileSync(degFile, JSON.stringify({ events: session.events.map((e) => ({ id: e.id, startSec: e.startSec, annotation: { label: 'true' } })) }));
    const r = run([sessionFile, degFile, '--diagram', degSvg, '--out', degOut]);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    const svg = readFileSync(degSvg, 'utf8');
    assert(svg.startsWith('<svg ') && svg.includes('data-series="before"') && svg.includes('data-series="after"') && svg.includes('ECE '), '退化 SVG 结构不完整');
    const degPack = JSON.parse(readFileSync(degOut, 'utf8'));
    assert(degPack.platt.calibrated === false && degPack.platt.degenerate === true, '应保持退化标记');
    const miss = run([sessionFile, annFile, '--diagram']);
    assert(miss.status === 2 && /--diagram/.test(miss.stderr), `--diagram 缺值退出码=${miss.status} stderr=${miss.stderr}`);
    const badLang = run([sessionFile, annFile, '--diagram', path.join(tmp, 'x.svg'), '--lang', 'fr']);
    assert(badLang.status === 2 && /--lang/.test(badLang.stderr), `非法 --lang 退出码=${badLang.status} stderr=${badLang.stderr}`);
    return '退化校准（calibrated=false, degenerate=true）仍输出 SVG；缺 --diagram 值/非法语言退出 2';
  });

  // ---------- 批次 81：选择性预测（风险-覆盖 / AURC / Clopper–Pearson / 受控拒识阈值） ----------
  test('风险-覆盖纯函数：AURC/E-AURC/risk@coverage、Clopper–Pearson 上界与 fitSelectiveThreshold 可行/不可行', () => {
    const pairs = [];
    for (let i = 0; i < 80; i++) pairs.push({ confidence: 0.9, correct: true });
    for (let i = 0; i < 20; i++) pairs.push({ confidence: 0.3, correct: i < 10 });
    const rc = riskCoverageCurve(pairs, { coverages: [0.5, 0.8, 0.9] });
    assert(rc.available === true && rc.n === 100 && rc.accuracy === 0.9 && rc.errors === 10 && rc.curve.length === 100, 'rc 基本字段异常');
    assert(rc.riskAtCoverage['0.5'].accepted === 50 && rc.riskAtCoverage['0.5'].errorRate === 0, 'risk@50% 异常');
    assert(rc.riskAtCoverage['0.8'].accepted === 80 && rc.riskAtCoverage['0.8'].errorRate === 0, 'risk@80% 异常');
    // 80 个高置信全对 + 低置信前 10 个对/后 10 个错；置信度排序稳定 → 90% 覆盖取前 90 个 = 0 错误，阈值 0.3
    assert(rc.riskAtCoverage['0.9'].accepted === 90 && rc.riskAtCoverage['0.9'].errors === 0 && rc.riskAtCoverage['0.9'].errorRate === 0 && rc.riskAtCoverage['0.9'].threshold === 0.3, 'risk@90% 异常');
    assert(rc.curve[99].accepted === 100 && rc.curve[99].errors === 10 && rc.curve[99].errorRate === 0.1, 'curve 末尾异常');
    assert(rc.aurc === 0.0057 && rc.optimalAurc === 0.0057 && rc.eaurc === 0, `AURC 异常 ${JSON.stringify({ a: rc.aurc, o: rc.optimalAurc, e: rc.eaurc })}`);
    const empty = riskCoverageCurve([]);
    assert(empty.available === false && empty.n === 0 && empty.aurc === null && empty.curve.length === 0, '空输入异常');
    // 无并列置信度时输入顺序无关（唯一阈值下按置信度严格排序）
    const p3 = [{ confidence: 0.9, correct: true }, { confidence: 0.8, correct: false }, { confidence: 0.7, correct: true }, { confidence: 0.6, correct: false }];
    const rcRev = riskCoverageCurve(p3.slice().reverse(), { coverages: [0.5, 1] });
    const rcFwd = riskCoverageCurve(p3, { coverages: [0.5, 1] });
    assert(rcRev.aurc === rcFwd.aurc && JSON.stringify(rcRev.riskAtCoverage) === JSON.stringify(rcFwd.riskAtCoverage), '无并列置信度时乱序输入结果应一致');
    // 部分正确性（非完全可分）：手算 AURC
    const rc3 = riskCoverageCurve(p3, { coverages: [0.5, 1] });
    // k=1:0/1, k=2:1/2, k=3:1/3, k=4:2/4 → AURC=(0+0.5+0.3333+0.5)/4=0.3333；oracle：正确优先 → 0/1,0/2,1/3,2/4 → (0+0+0.3333+0.5)/4=0.2083
    assert(Math.abs(rc3.aurc - 0.3333) < 0.0002 && Math.abs(rc3.optimalAurc - 0.2083) < 0.0002 && Math.abs(rc3.eaurc - 0.125) < 0.0002, `手算 AURC 不一致 ${JSON.stringify(rc3)}`);
    assert(rc3.riskAtCoverage['0.5'].accepted === 2 && rc3.riskAtCoverage['0.5'].errorRate === 0.5 && rc3.riskAtCoverage['1'].errorRate === 0.5, 'risk@ 异常');
    // Clopper–Pearson 单侧上界
    const cp = (e, n, c = 0.95) => binomialUpperBound(e, n, c);
    assert(Math.abs(cp(0, 80) - 0.03675) < 0.0001 && Math.abs(cp(5, 20) - 0.45558) < 0.0002 && Math.abs(cp(8, 40) - 0.33203) < 0.0002, `CP 上界异常 ${[cp(0, 80), cp(5, 20), cp(8, 40)]}`);
    assert(Math.abs(cp(0, 80, 0.8) - (1 - Math.pow(0.2, 1 / 80))) < 1e-6, 'CP 置信水平可配异常');
    assert(cp(0, 0) === 1 && cp(5, 5) === 1 && cp(-3, 10) === cp(0, 10) && cp(20, 10) === 1, 'CP 边界异常');
    // fitSelectiveThreshold 可行/不可行/退化
    const fit = fitSelectiveThreshold(pairs, { targetRisk: 0.05, minCoverage: 0.2, confidence: 0.95 });
    assert(fit.available === true && fit.feasible === true && fit.threshold === 0.9 && fit.acceptedCount === 80 && fit.coverage === 0.8 && fit.errors === 0 && fit.errorRate === 0 && fit.errorUpperBound <= 0.05, `selective 可行阈值异常 ${JSON.stringify(fit)}`);
    assert(Math.abs(fit.errorUpperBound - 0.0368) < 0.0002, 'errorUpperBound 异常');
    const strict = fitSelectiveThreshold(pairs, { targetRisk: 0.01, minCoverage: 0.2, confidence: 0.95 });
    assert(strict.available === true && strict.feasible === false && strict.threshold === null && strict.reason === 'no-feasible-threshold' && strict.acceptedCount === 0 && strict.coverage === 0, `不可行阈值异常 ${JSON.stringify(strict)}`);
    const tooHighCov = fitSelectiveThreshold(pairs, { targetRisk: 0.05, minCoverage: 0.9, confidence: 0.95 });
    assert(tooHighCov.feasible === false, 'minCoverage 0.9 时应无可行阈值');
    const relax = fitSelectiveThreshold(pairs, { targetRisk: 0.2, minCoverage: 0.95, confidence: 0.8 });
    assert(relax.feasible === true && relax.coverage === 1 && relax.threshold === 0.3 && relax.errorUpperBound <= 0.2, `放宽阈值异常 ${JSON.stringify(relax)}`);
    const emptySel = fitSelectiveThreshold([], {});
    assert(emptySel.available === false && emptySel.feasible === false && emptySel.reason === 'no-valid-pairs' && emptySel.threshold === null, '空输入 selective 异常');
    const badOpts = fitSelectiveThreshold(pairs, { targetRisk: 0, minCoverage: 5, confidence: -1 });
    assert(badOpts.targetRisk === 0.05 && badOpts.minCoverage === 0.2 && badOpts.confidence === 0.95 && badOpts.feasible === true, '非法选项未回退默认值');
    return `AURC=${rc.aurc} E-AURC=${rc.eaurc}；CP 0/80=${cp(0, 80).toFixed(4)}；可行阈值=${fit.threshold}（cov=${fit.coverage}, ub=${fit.errorUpperBound}≤0.05）；不可行 targetRisk=0.01；空输入保护`;
  });

  test('CLI 选择性预测选项：--target-risk/--min-coverage/--select-confidence 影响 selective/riskCoverage 并写入摘要；缺值/越界退出 2', () => {
    const outSel = path.join(tmp, 'calib-selective.json');
    const r = run([sessionFile, annFile, '--out', outSel, '--target-risk', '0.4', '--min-coverage', '0.5', '--select-confidence', '0.8']);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    const pack = JSON.parse(readFileSync(outSel, 'utf8'));
    assert(validateConfidenceCalibration(pack).ok, '带 selective 的校准包应通过校验');
    assert(pack.selective && pack.selective.feasible === true && pack.selective.targetRisk === 0.4 && pack.selective.minCoverage === 0.5 && pack.selective.confidence === 0.8, `selective 参数/可行异常：${JSON.stringify(pack.selective)}`);
    // 40 对夹具中高置信组 15 对 5 错（错误率 0.25，80% 单侧上界 0.3665 ≤ 0.4）；把低置信组全部接受后上界超过 0.4 → 最优可行阈值为高置信校准值 0.749991，覆盖 0.5
    assert(pack.selective.coverage === 0.5 && pack.selective.acceptedCount === 20 && Math.abs(pack.selective.threshold - 0.749991) < 1e-6 && pack.selective.errorUpperBound <= 0.4 && pack.selective.errors === 5 && pack.selective.errorRate === 0.25, `selective 数值异常：${JSON.stringify(pack.selective)}`);
    // 40 对夹具：0.35 组 12 对 8 错 + 0.85 组 15 对 5 错 → 校准后 AURC=0.1292、E-AURC=0.0655（见 calibration_tools 固定夹具）
    assert(pack.riskCoverage && pack.riskCoverage.available === true && pack.riskCoverage.n === 40 && pack.riskCoverage.aurc === 0.1292 && pack.riskCoverage.eaurc === 0.0655, `riskCoverage 异常：${JSON.stringify(pack.riskCoverage && { a: pack.riskCoverage.aurc, e: pack.riskCoverage.eaurc, n: pack.riskCoverage.n })}`);
    assert(Object.keys(pack.riskCoverage.riskAtCoverage).join(',') === '0.5,0.8,0.9', 'riskAtCoverage 覆盖率键异常');
    assert(/riskCoverage: AURC=0\.1292 E-AURC=0\.0655/.test(r.stdout) && /selective: feasible threshold=/.test(r.stdout) && /targetRisk=0\.4/.test(r.stdout), `摘要缺少 riskCoverage/selective：${r.stdout}`);
    // 默认参数：现有 40 对夹具错误率过高 → 无可行阈值（仍合法输出）
    const rDef = run([sessionFile, annFile]);
    assert(rDef.status === 0, `默认退出码=${rDef.status}`);
    const pDef = JSON.parse(rDef.stdout);
    assert(pDef.selective.feasible === false && pDef.selective.reason === 'no-feasible-threshold' && pDef.selective.threshold === null, `默认应无可行的 5% 风险阈值：${JSON.stringify(pDef.selective)}`);
    assert(validateConfidenceCalibration(pDef).ok && /selective: infeasible/.test(rDef.stderr), '默认不可行分支输出/校验异常');
    const bad = [];
    const expect2 = (label, args, re) => { const rr = run(args); if (rr.status !== 2 || !re.test(rr.stderr || '')) bad.push({ label, status: rr.status, stderr: (rr.stderr || '').slice(0, 120) }); };
    expect2('--target-risk 0', [sessionFile, annFile, '--target-risk', '0'], /--target-risk/);
    expect2('--target-risk 1', [sessionFile, annFile, '--target-risk', '1'], /--target-risk/);
    expect2('--target-risk 非数字', [sessionFile, annFile, '--target-risk', 'abc'], /--target-risk/);
    expect2('--target-risk 缺值', [sessionFile, annFile, '--target-risk'], /--target-risk/);
    expect2('--min-coverage 0', [sessionFile, annFile, '--min-coverage', '0'], /--min-coverage/);
    expect2('--min-coverage >1', [sessionFile, annFile, '--min-coverage', '1.2'], /--min-coverage/);
    expect2('--min-coverage 缺值', [sessionFile, annFile, '--min-coverage'], /--min-coverage/);
    expect2('--select-confidence 0', [sessionFile, annFile, '--select-confidence', '0'], /--select-confidence/);
    expect2('--select-confidence 1', [sessionFile, annFile, '--select-confidence', '1'], /--select-confidence/);
    expect2('--select-confidence 非数字', [sessionFile, annFile, '--select-confidence', 'abc'], /--select-confidence/);
    expect2('--select-confidence 缺值', [sessionFile, annFile, '--select-confidence'], /--select-confidence/);
    const help = run(['--help']);
    assert(help.status === 0 && /--target-risk/.test(help.stdout) && /--min-coverage/.test(help.stdout) && /--select-confidence/.test(help.stdout), '--help 缺少新选项');
    assert(bad.length === 0, JSON.stringify(bad));
    return `--target-risk 0.4/--min-coverage 0.5/--select-confidence 0.8 → feasible=${pack.selective.feasible} threshold=${pack.selective.threshold} coverage=${pack.selective.coverage} ub=${pack.selective.errorUpperBound}；默认不可行；11 类非法参数退出 2`;
  });

  test('合成样例夹具与运行时决策：confidence-calibration.sample.json（不可行阈值）与 selective-calibration.sample.json（可行阈值 accept/abstain）', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const oldSample = JSON.parse(readFileSync(path.join(root, 'models', 'confidence-calibration.sample.json'), 'utf8'));
    const selSample = JSON.parse(readFileSync(path.join(root, 'models', 'selective-calibration.sample.json'), 'utf8'));
    assert(validateConfidenceCalibration(oldSample).ok, `既有样例校验失败：${validateConfidenceCalibration(oldSample).errors.join('; ')}`);
    assert(oldSample.syntheticOnly === true && oldSample.selective && oldSample.selective.feasible === false && oldSample.selective.reason === 'no-feasible-threshold', '既有样例 selective 应为不可行');
    assert(oldSample.riskCoverage && oldSample.riskCoverage.available === true && oldSample.riskCoverage.n === 60 && oldSample.riskCoverage.aurc === 0.1363, `既有样例 riskCoverage 异常：${JSON.stringify(oldSample.riskCoverage && { n: oldSample.riskCoverage.n, a: oldSample.riskCoverage.aurc })}`);
    assert(validateConfidenceCalibration(selSample).ok, `selective 样例校验失败：${validateConfidenceCalibration(selSample).errors.join('; ')}`);
    assert(selSample.syntheticOnly === true && selSample.platt.calibrated === true && selSample.platt.a === 1.5074 && selSample.platt.b === 1.2774, 'selective 样例 platt 异常');
    assert(selSample.selective.feasible === true && selSample.selective.threshold === 0.980006 && selSample.selective.coverage === 0.8333 && selSample.selective.errors === 2 && selSample.selective.errorUpperBound <= 0.08 && selSample.selective.targetRisk === 0.08, `selective 样例阈值异常：${JSON.stringify(selSample.selective)}`);
    assert(selSample.riskCoverage.available === true && selSample.riskCoverage.n === 120 && selSample.riskCoverage.aurc === 0.0851, 'selective 样例 riskCoverage 异常');
    const hi = calibrateReadingConfidence({ title: 't', body: 'b', confidence: 0.85 }, selSample);
    const lo = calibrateReadingConfidence({ title: 't', body: 'b', confidence: 0.3 }, selSample);
    const zero = calibrateReadingConfidence({ title: 't', body: 'b', confidence: 0 }, selSample);
    const oldRd = calibrateReadingConfidence({ title: 't', body: 'b', confidence: 0.85 }, oldSample);
    assert(hi.calibrated === true && hi.confidence === 0.98 && hi.selectiveDecision === 'accept' && hi.selectiveThreshold === 0.980006 && hi.selectiveRiskTarget === 0.08, `高置信应 accept：${JSON.stringify(hi)}`);
    assert(lo.calibrated === true && lo.confidence === 0.5 && lo.selectiveDecision === 'abstain' && lo.selectiveThreshold === 0.980006 && lo.selectiveStatus === 'below-risk-threshold', `低置信应 abstain：${JSON.stringify(lo)}`);
    assert(zero.confidenceRaw === 0 && zero.selectiveDecision === undefined, '无证据（confidence=0）不应给出 accept/abstain');
    assert(oldRd.selectiveDecision === undefined && oldRd.calibrated === true, '不可行阈值样例不应附加 selectiveDecision');
    // 自检：fitConfidenceCalibration 对同分布 pair 重建既有样例数值
    const p = [];
    for (let i = 0; i < 30; i++) p.push({ confidence: 0.35, correct: i < 18 });
    for (let i = 0; i < 30; i++) p.push({ confidence: 0.85, correct: i < 22 });
    const rebuilt = fitConfidenceCalibration(p, { bins: 5 });
    assert(rebuilt.platt.a === oldSample.platt.a && rebuilt.platt.b === oldSample.platt.b && rebuilt.reliability.aurc === undefined && rebuilt.riskCoverage.aurc === oldSample.riskCoverage.aurc && rebuilt.selective.feasible === false, '重建既有样例数值不一致');
    // 非法 optional 字段校验（中英）
    const badPack = JSON.parse(JSON.stringify(selSample));
    badPack.selective.feasible = 'yes'; badPack.selective.threshold = 2; badPack.selective.coverage = -1; badPack.riskCoverage.aurc = -0.2; badPack.selective.targetRisk = 1.5;
    const chkZh = validateConfidenceCalibration(badPack);
    const chkEn = validateConfidenceCalibration(badPack, 'en');
    assert(chkZh.ok === false && chkZh.errors.length >= 5 && chkEn.ok === false && chkEn.errors.some((e) => /selective\.feasible must be a boolean/.test(e)) && chkEn.errors.some((e) => /riskCoverage\.aurc/.test(e)), `optional 字段校验异常：${JSON.stringify(chkZh.errors)}`);
    return `既有样例（不可行阈值/60 对）与 selective 样例（阈值 0.980006、覆盖 0.8333、上界 0.0616≤0.08、120 对）校验通过；runtime accept(0.98≥0.980006)/abstain(0.5)/无证据不加决策/旧样例不附加；非法字段中英报错`;
  });
} finally {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 置信度校准工具回归（ACC-11 / EXT-B-05） =====');
let pass = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  → ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
