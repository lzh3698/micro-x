/**
 * tests/lint_tools.mjs — ACC-02 / ACC-12 / ACC-18：评测数据集质量门禁回归（纯 Node，合成夹具）
 *
 * 覆盖（第七十五批）：
 *  - 干净数据集（4 受试者/2 AU/2 情绪类/subjectMeta 完整/非 syntheticOnly，配合阈值选项）→ 0 error 0 warning、
 *    readyForSplit 与 readyForDescriptiveBenchmark 均为 true、gate PASS、退出 0、fps/计数摘要正确；
 *  - 默认 ACC-18 阈值下的样本量警告（受试者/按 AU 正例/情绪类别不足）；
 *  - 脏数据集逐项触发：缺 subject、非单调时间、重复时间戳、大帧间隔、AU 越界、AU 非有限（error）、
 *    标签 AU 不在帧 AU、标签超出帧时间、重复标签、AU 正例不足、情绪样本不足、subjectMeta 缺失/多余、
 *    syntheticOnly；readiness.reasons 三项齐全；--strict / --fail-on-warn 退出 1 与 gate 标记；
 *  - 结构性错误数据集（非对象帧/标签、非有限 t、非法 AU 键、tEnd<tStart）→ error 列表、ready 均 false；
 *  - --out 与 stdout 一致、同输入确定性、合法数据集不同输出路径；
 *  - 参数/输入负例（缺参/缺文件/坏 JSON/缺 frames·labels/未知参数/缺值/非法正整数/非法 max-gap/多文件）退出 2，--help 退出 0。
 * 说明：lint 只检查格式与样本量风险，不代表真实准确率/公平性或标注真值（ACC-02）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'lint_dataset.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 30 * 1024 * 1024 });
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-lint-'));

function makeCleanDataset() {
  const frames = [];
  const labels = [];
  const subjectMeta = {};
  for (let si = 1; si <= 4; si++) {
    const subject = `S${String(si).padStart(2, '0')}`;
    subjectMeta[subject] = { skinTone: si % 2 ? 'III' : 'IV', glasses: si === 1 };
    for (let i = 0; i <= 60; i++) {
      const t = Number((i / 30).toFixed(4));
      frames.push({ subject, t, au: { AU4: 0.05, AU12: 0.02 }, eyesClosed: 0, stability: 1, quality: 1 });
    }
    labels.push({ subject, au: 'AU4', tStart: 0.5, tEnd: 0.8, emotion: 'joy' });
    labels.push({ subject, au: 'AU4', tStart: 1.0, tEnd: 1.3, emotion: 'anger' });
    labels.push({ subject, au: 'AU12', tStart: 0.5, tEnd: 0.8, emotion: 'joy' });
    labels.push({ subject, au: 'AU12', tStart: 1.0, tEnd: 1.3, emotion: 'anger' });
  }
  return { name: 'lint-clean-fixture', version: 'v1', syntheticOnly: false, subjectMeta, frames, labels };
}

try {
  const clean = makeCleanDataset();
  const cleanFile = path.join(tmp, 'clean.json');
  fs.writeFileSync(cleanFile, JSON.stringify(clean), 'utf8');

  // 1) 干净数据集 + 阈值选项
  try {
    const r = run([cleanFile, '--min-subjects', '3', '--min-au-positives', '5', '--min-per-class', '5']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const ok = d.schema === 'microx-dataset-quality' && d.version === 1 && d.appVersion && d.tool === 'scripts/lint_dataset.mjs'
      && d.source.file === 'clean.json' && d.options.minSubjects === 3 && d.options.minAuPositives === 5 && d.options.minPerClass === 5
      && d.options.maxGapSec === 2 && d.options.requireSubjects === false && d.options.strict === false && d.options.failOnWarn === false
      && d.dataset.name === 'lint-clean-fixture' && d.dataset.version === 'v1' && d.dataset.syntheticOnly === false
      && d.dataset.frames === 244 && d.dataset.labels === 16 && d.dataset.subjects === 4
      && d.dataset.frameAus.join(',') === 'AU12,AU4' && d.dataset.labelAus.join(',') === 'AU12,AU4'
      && d.dataset.labelsByAu.AU4 === 8 && d.dataset.labelsByAu.AU12 === 8
      && d.dataset.emotionCounts.joy === 8 && d.dataset.emotionCounts.anger === 8
      && Math.abs(d.dataset.fpsPerSubject.S01 - 30) < 0.1 && Math.abs(d.dataset.fpsPerSubject.S04 - 30) < 0.1
      && d.dataset.subjectMeta && d.dataset.subjectMeta.present === true && d.dataset.subjectMeta.withMeta === 4 && d.dataset.subjectMeta.missing === 0 && d.dataset.subjectMeta.extra === 0
      && d.readiness.readyForSplit === true && d.readiness.readyForDescriptiveBenchmark === true && d.readiness.canRunPipeline === true && d.readiness.reasons.length === 0
      && d.counts.errors === 0 && d.counts.warnings === 0 && d.counts.infos === 0 && d.counts.total === 0 && d.issues.length === 0
      && d.gate.failed === false && d.gate.exitCode === 0 && d.gate.strict === false && d.gate.failOnWarn === false
      && d.noAccuracyClaim === true && /不代表真实准确率/.test(d.caveat) && /ACC-02/.test(d.caveat)
      && /数据集质量检查：244 帧 \/ 16 标签 \/ 4 受试者 · error 0 · warning 0 · info 0 · readyForSplit=true · gate=PASS/.test(r.stderr);
    if (!ok) throw new Error(JSON.stringify(d));
    check('干净数据集（阈值 --min-subjects 3 --min-au-positives 5 --min-per-class 5）：0 error/0 warning、readyForSplit 与 readyForDescriptiveBenchmark=true、gate PASS、退出 0；fps/labelsByAu/emotionCounts/subjectMeta 摘要与声明正确', true);
  } catch (err) {
    check('干净数据集（阈值 --min-subjects 3 --min-au-positives 5 --min-per-class 5）：0 error/0 warning、readyForSplit 与 readyForDescriptiveBenchmark=true、gate PASS、退出 0；fps/labelsByAu/emotionCounts/subjectMeta 摘要与声明正确', false, String(err.message || err));
  }

  // 2) 默认 ACC-18 阈值：样本量警告 + --fail-on-warn
  try {
    const r = run([cleanFile]);
    if (r.status !== 0) throw new Error(`默认阈值退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const codes = d.issues.map((i) => i.code);
    const rFail = run([cleanFile, '--fail-on-warn']);
    const dFail = rFail.status === 1 ? JSON.parse(rFail.stdout) : null;
    const rStrict = run([cleanFile, '--strict']);
    const ok = d.counts.errors === 0 && d.counts.warnings >= 3
      && codes.includes('few-subjects') && codes.includes('few-au-positives') && codes.includes('few-emotion-samples')
      && !codes.includes('missing-subject-meta') && !codes.includes('synthetic-only')
      && d.issues.find((i) => i.code === 'few-subjects').count === 4
      && d.issues.find((i) => i.code === 'few-subjects').threshold === 30
      && d.issues.find((i) => i.code === 'few-au-positives').aus.join(',') === 'AU12,AU4'
      && d.issues.find((i) => i.code === 'few-emotion-samples').classes.join(',') === 'anger,joy'
      && d.gate.failed === false && d.gate.exitCode === 0
      && d.readiness.readyForSplit === true
      && rFail.status === 1 && dFail && dFail.gate.failed === true && dFail.gate.failOnWarn === true && dFail.gate.exitCode === 1
      && rStrict.status === 0 && JSON.parse(rStrict.stdout).gate.failed === false;
    if (!ok) throw new Error(JSON.stringify({ codes, counts: d.counts, issues: d.issues.map((i) => ({ c: i.code, s: i.severity, n: i.count })), failStatus: rFail.status, strictStatus: rStrict.status }));
    check('默认 ACC-18 阈值：4 受试者/8 正例/8 情绪样本触发 few-subjects/few-au-positives/few-emotion-samples 警告且不误报 meta/synthetic；默认退出 0，--fail-on-warn 退出 1 并标记 gate.failed，--strict 无 error 仍退出 0', true);
  } catch (err) {
    check('默认 ACC-18 阈值：4 受试者/8 正例/8 情绪样本触发 few-subjects/few-au-positives/few-emotion-samples 警告且不误报 meta/synthetic；默认退出 0，--fail-on-warn 退出 1 并标记 gate.failed，--strict 无 error 仍退出 0', false, String(err.message || err));
  }

  // 3) 脏数据集：逐项警告/错误、readiness reasons、strict / fail-on-warn
  try {
    const messy = {
      name: 'lint-messy-fixture', version: 'v1', syntheticOnly: true,
      subjectMeta: { S1: { skinTone: 'III' }, S9: { skinTone: 'IV' } },
      frames: [
        { subject: 'S1', t: 0.0, au: { AU4: 0.5 } },
        { subject: 'S1', t: 0.2, au: { AU4: 1.5 } },
        { subject: 'S1', t: 0.1, au: { AU4: 0.2 } },
        { subject: 'S1', t: 0.1, au: { AU4: 0.2 } },
        { subject: 'S1', t: 5.0, au: { AU4: 0.2, AU12: 0.1 } },
        { t: 5.1, au: { AU4: 'bad' } },
        { subject: 'S2', t: 0.0, au: { AU4: 0.1 } },
      ],
      labels: [
        { subject: 'S1', au: 'AU4', tStart: 0.0, tEnd: 0.3, emotion: 'joy' },
        { subject: 'S1', au: 'AU4', tStart: 0.0, tEnd: 0.5, emotion: 'joy' },
        { subject: 'S1', au: 'AU12', tStart: 0.2, tEnd: 0.4 },
        { subject: 'S1', au: 'AU7', tStart: 0.0, tEnd: 0.2, emotion: 'anger' },
        { subject: 'S1', au: 'AU4', tStart: 9.0, tEnd: 9.5 },
        { subject: 'S2', au: 'AU4', tStart: 0.0, tEnd: 0.2 },
      ],
    };
    const messyFile = path.join(tmp, 'messy.json');
    fs.writeFileSync(messyFile, JSON.stringify(messy), 'utf8');
    const r = run([messyFile]);
    if (r.status !== 0) throw new Error(`默认应退出 0，实际 ${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const byCode = Object.fromEntries(d.issues.map((i) => [i.code, i]));
    const expectedWarn = ['missing-subject', 'few-subjects', 'non-monotonic-time', 'duplicate-frame-times', 'large-frame-gap', 'au-out-of-range', 'label-au-not-in-frames', 'label-outside-frames', 'duplicate-labels', 'few-au-positives', 'few-emotion-samples', 'missing-subject-meta', 'extra-subject-meta', 'synthetic-only'];
    const missingCodes = expectedWarn.filter((c) => !byCode[c]);
    const reasons = d.readiness.reasons.join(' | ');
    const ok = d.counts.errors === 1 && byCode['au-non-finite'] && byCode['au-non-finite'].severity === 'error' && byCode['au-non-finite'].count === 1
      && missingCodes.length === 0
      && byCode['missing-subject'].severity === 'warning' && byCode['missing-subject'].count === 1 && byCode['missing-subject'].frames === 1 && byCode['missing-subject'].labels === 0
      && byCode['few-subjects'].count === 2
      && byCode['non-monotonic-time'].count === 1
      && byCode['duplicate-frame-times'].count === 1
      && byCode['large-frame-gap'].count === 1 && byCode['large-frame-gap'].maxGapSec === 4.8
      && byCode['au-out-of-range'].count === 1
      && byCode['label-au-not-in-frames'].count === 1
      && byCode['label-outside-frames'].count === 2
      && byCode['duplicate-labels'].count === 1
      && byCode['few-au-positives'].aus.join(',') === 'AU12,AU4,AU7'
      && byCode['few-emotion-samples'].classes.join(',') === 'anger,joy'
      && byCode['missing-subject-meta'].count === 1 && byCode['missing-subject-meta'].subjectIds.join(',') === 'S2'
      && byCode['extra-subject-meta'].severity === 'info' && byCode['extra-subject-meta'].count === 1
      && byCode['synthetic-only'].severity === 'warning'
      && d.dataset.subjects === 2 && d.readiness.readyForSplit === false && d.readiness.readyForDescriptiveBenchmark === false && d.readiness.canRunPipeline === false
      && d.readiness.reasons.length === 3 && /存在 1 项结构 error/.test(reasons) && /1 条帧\/标签缺少 subject/.test(reasons) && /受试者数 2 < 3/.test(reasons)
      && d.gate.failed === false && d.counts.errors === 1 && d.counts.warnings === expectedWarn.length - 1 && d.counts.infos === 1
      && byCode['missing-subject'].severity === 'warning';
    const rStrict = run([messyFile, '--strict']);
    const rReq = run([messyFile, '--require-subjects']);
    const rFail = run([messyFile, '--fail-on-warn']);
    const dStrict = rStrict.status === 1 ? JSON.parse(rStrict.stdout) : null;
    const dReq = rReq.status === 0 ? JSON.parse(rReq.stdout) : null;
    const reqIssue = dReq ? dReq.issues.find((i) => i.code === 'missing-subject') : null;
    const gateOk = rStrict.status === 1 && dStrict && dStrict.gate.failed === true && /gate=FAIL/.test(rStrict.stderr)
      && rReq.status === 0 && reqIssue && reqIssue.severity === 'error' && dReq.gate.failed === false && dReq.counts.errors === 2
      && rFail.status === 1 && JSON.parse(rFail.stdout).gate.failOnWarn === true;
    if (!ok || !gateOk) throw new Error(JSON.stringify({ ok, gateOk, missingCodes, counts: d.counts, readiness: d.readiness, issues: d.issues.map((i) => ({ c: i.code, s: i.severity, n: i.count })), strict: rStrict.status, req: rReq.status, reqIssue }));
    check('脏数据集：14 类警告/信息 + AU 非有限 error 全部触发且计数精确（缺 subject/2 人/非单调/重复帧/4.8s 断流/AU=1.5 越界/标签 AU7/越界标签/重复标签/正例不足/情绪不足/meta 缺失与多余/syntheticOnly）；readiness 三项原因齐全且两项 ready=false；--strict 退出 1，--require-subjects 将缺 subject 升级为 error，--fail-on-warn 退出 1', true);
  } catch (err) {
    check('脏数据集：14 类警告/信息 + AU 非有限 error 全部触发且计数精确（缺 subject/2 人/非单调/重复帧/4.8s 断流/AU=1.5 越界/标签 AU7/越界标签/重复标签/正例不足/情绪不足/meta 缺失与多余/syntheticOnly）；readiness 三项原因齐全且两项 ready=false；--strict 退出 1，--require-subjects 将缺 subject 升级为 error，--fail-on-warn 退出 1', false, String(err.message || err));
  }

  // 4) 结构性错误数据集
  try {
    const broken = {
      name: 'lint-broken-fixture',
      frames: [{ t: 'x', au: {} }, null, 5, { subject: 'S1', t: 1, au: null }],
      labels: [{ au: 'bad', tStart: 1, tEnd: 0.5 }, null, { subject: 'S1', au: 'AU4', tStart: 'x', tEnd: 2 }],
    };
    const brokenFile = path.join(tmp, 'broken.json');
    fs.writeFileSync(brokenFile, JSON.stringify(broken), 'utf8');
    const r = run([brokenFile, '--strict']);
    if (r.status !== 1) throw new Error(`--strict 应退出 1，实际 ${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const byCode = Object.fromEntries(d.issues.map((i) => [i.code, i]));
    const ok = d.counts.errors === 5 && byCode['invalid-frame-time'] && byCode['invalid-frame-time'].count === 3 && byCode['invalid-frame-time'].severity === 'error'
      && byCode['invalid-frame-au'] && byCode['invalid-frame-au'].count === 1
      && byCode['invalid-label-au'] && byCode['invalid-label-au'].count === 1
      && byCode['invalid-label-time'] && byCode['invalid-label-time'].count === 3
      && byCode['no-frame-au'] && byCode['no-frame-au'].severity === 'error'
      && d.readiness.readyForSplit === false && d.readiness.readyForDescriptiveBenchmark === false && d.readiness.canRunPipeline === false
      && d.readiness.reasons.some((s) => /结构 error/.test(s)) && d.gate.failed === true && d.gate.exitCode === 1
      && d.dataset.subjects === 1 && d.dataset.frameAus.length === 0 && d.dataset.labelAus.join(',') === 'AU4';
    if (!ok) throw new Error(JSON.stringify({ counts: d.counts, issues: d.issues, readiness: d.readiness, ds: { f: d.dataset.frames, l: d.dataset.labels, s: d.dataset.subjects, fa: d.dataset.frameAus, la: d.dataset.labelAus } }));
    check('结构性错误数据集：非对象/非有限 t 帧（3）、缺 au 对象（1）、非法 AU 键标签（1）、tEnd<tStart/非有限/非对象标签（3）、无任何帧 AU → error 计数准确、ready 两项均 false、--strict 退出 1 且 gate.failed=true', true);
  } catch (err) {
    check('结构性错误数据集：非对象/非有限 t 帧（3）、缺 au 对象（1）、非法 AU 键标签（1）、tEnd<tStart/非有限/非对象标签（3）、无任何帧 AU → error 计数准确、ready 两项均 false、--strict 退出 1 且 gate.failed=true', false, String(err.message || err));
  }

  // 5) --out 与 stdout 一致、确定性
  try {
    const outFile = path.join(tmp, 'lint-report.json');
    const args = [cleanFile, '--min-subjects', '3', '--min-au-positives', '5', '--min-per-class', '5'];
    const r1 = run([...args, '--out', outFile]);
    const r2 = run(args);
    const r3 = run([...args, '--out', outFile]);
    if (r1.status !== 0 || r2.status !== 0 || r3.status !== 0) throw new Error(`退出码 ${r1.status}/${r2.status}/${r3.status}`);
    const d1 = JSON.parse(r1.stdout); const d2 = JSON.parse(r2.stdout); const d3 = JSON.parse(r3.stdout);
    const fromFile = readJson(outFile);
    const strip = (d) => { const x = JSON.parse(JSON.stringify(d)); delete x.generatedAt; return x; };
    const ok = fromFile.schema === 'microx-dataset-quality' && JSON.stringify(strip(fromFile)) === JSON.stringify(strip(d1))
      && JSON.stringify(strip(d2)) === JSON.stringify(strip(d1)) && JSON.stringify(strip(d3)) === JSON.stringify(strip(d1))
      && !JSON.stringify(d1).includes('NaN');
    if (!ok) throw new Error(JSON.stringify({ fileKeys: Object.keys(fromFile), same: JSON.stringify(strip(fromFile)) === JSON.stringify(strip(d1)) }));
    check('--out 写出与 stdout 同内容（去除 generatedAt 后逐字段一致），同输入连续运行确定性一致且无 NaN', true);
  } catch (err) {
    check('--out 写出与 stdout 同内容（去除 generatedAt 后逐字段一致），同输入连续运行确定性一致且无 NaN', false, String(err.message || err));
  }

  // 6) 参数/输入负例与 --help
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 170) });
    };
    const noFrames = path.join(tmp, 'noframes.json');
    fs.writeFileSync(noFrames, JSON.stringify({ name: 'x', frames: [] }), 'utf8');
    const arrJson = path.join(tmp, 'array.json');
    fs.writeFileSync(arrJson, '[]', 'utf8');
    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{bad', 'utf8');
    expect2('无参数', [], /用法/);
    expect2('缺文件', [path.join(tmp, 'missing.json')], /无法读取数据集/);
    expect2('坏 JSON', [badJson], /数据集不是有效 JSON/);
    expect2('非对象/缺 labels', [arrJson], /需为包含 frames 与 labels 数组/);
    expect2('只有 frames 无 labels', [noFrames], /需为包含 frames 与 labels 数组/);
    expect2('未知参数', [cleanFile, '--bogus'], /未知参数 --bogus/);
    expect2('多余数据文件', [cleanFile, cleanFile], /只能指定一个数据集文件/);
    expect2('--out 缺值', [cleanFile, '--out'], /--out 需要参数值/);
    expect2('--min-subjects 缺值', [cleanFile, '--min-subjects'], /--min-subjects 需要参数值/);
    expect2('--min-au-positives 缺值', [cleanFile, '--min-au-positives'], /--min-au-positives 需要参数值/);
    expect2('--min-per-class 缺值', [cleanFile, '--min-per-class'], /--min-per-class 需要参数值/);
    expect2('--max-gap-sec 缺值', [cleanFile, '--max-gap-sec'], /--max-gap-sec 需要参数值/);
    expect2('--min-subjects=0', [cleanFile, '--min-subjects', '0'], /--min-subjects 需要正整数/);
    expect2('--min-subjects 小数', [cleanFile, '--min-subjects', '1.5'], /--min-subjects 需要正整数/);
    expect2('--min-subjects 非数字', [cleanFile, '--min-subjects', 'abc'], /--min-subjects 需要正整数/);
    expect2('--min-au-positives 负数', [cleanFile, '--min-au-positives', '-1'], /--min-au-positives 需要正整数/);
    expect2('--min-per-class=0', [cleanFile, '--min-per-class', '0'], /--min-per-class 需要正整数/);
    expect2('--max-gap-sec=0', [cleanFile, '--max-gap-sec', '0'], /--max-gap-sec 需要正数/);
    expect2('--max-gap-sec 负数', [cleanFile, '--max-gap-sec', '-1'], /--max-gap-sec 需要正数/);
    expect2('--max-gap-sec 非数字', [cleanFile, '--max-gap-sec', 'abc'], /--max-gap-sec 需要正数/);
    const help = run(['--help']);
    const helpOk = help.status === 0 && /用法/.test(help.stdout || '') && /--min-subjects/.test(help.stdout || '') && /--strict/.test(help.stdout || '') && /--fail-on-warn/.test(help.stdout || '') && /--require-subjects/.test(help.stdout || '') && /--max-gap-sec/.test(help.stdout || '');
    if (bad.length || !helpOk) throw new Error(JSON.stringify({ bad, helpOk }));
    check('参数/输入负例：无参数/缺文件/坏 JSON/缺 frames·labels/未知参数/多余数据文件/5 个选项缺值/非法正整数与 max-gap 均退出 2 且可读；--help 退出 0 并列出全部选项', true);
  } catch (err) {
    check('参数/输入负例：无参数/缺文件/坏 JSON/缺 frames·labels/未知参数/多余数据文件/5 个选项缺值/非法正整数与 max-gap 均退出 2 且可读；--help 退出 0 并列出全部选项', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 评测数据集质量门禁回归（ACC-02 / ACC-12 / ACC-18） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
