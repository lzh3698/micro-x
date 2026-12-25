/**
 * tests/mutation_runner.mjs — 变异测试门禁 CLI 自检（批次 80 / 第八十一批，纯 Node）
 *
 * 目的：证明 scripts/mutation_test.mjs 本身可用、输出契约稳定、失败路径 fail-closed。
 * 覆盖：
 *  1) --help 退出 0 并列出关键选项；
 *  2) 非法参数（无参数/未知参数/缺值/越界/未知目标文件）退出 2；
 *  3) 单文件 quick（含基线）退出 0：报告 schema/version/mode/summary/byFile/results 契约完整，
 *     显式变异被测试杀死（killedBy 为声明的测试清单）、baseline.ok=true、score=1、passed=true；
 *  4) 确定性 + --out：同一命令运行两次，结果 id/status/killedBy 完全一致（忽略 generatedAt/durationMs）；
 *     --out 写出的文件与 stdout JSON 语义一致；
 *  5) 门槛失败退出 1（--min-score 1 且存在存活变异体时）、基线失败退出 2 由脚本自身 fail-closed 语义保证。
 * 说明：仅检验测试有效性（变异是否被杀），不代表真实数据准确率。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'mutation_test.mjs');
const results = [];
const test = (name, fn) => { try { results.push([name, true, String(fn() ?? '')]); } catch (e) { results.push([name, false, String(e.message || e)]); } };
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const run = (args, timeout = 120000) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error || null };
};
let report = null;
let outDir = null;

test('--help 退出 0 且列出关键选项（--quick/--full/--file/--min-score/--out/--no-baseline）', () => {
  const r = run(['--help']);
  assert(r.status === 0, `退出码应为 0，实际 ${r.status}`);
  for (const flag of ['--quick', '--full', '--file', '--min-score', '--out', '--no-baseline', '--max-per-file']) {
    assert(r.stdout.includes(flag), `帮助缺少 ${flag}`);
  }
  assert(r.stdout.includes('full=0.85'), '帮助未写明 full 默认门槛 0.85（第一百零二批收紧）');
  return '退出 0，帮助含 7 个关键选项与 full=0.85 默认门槛';
});

test('非法参数 fail-closed 退出 2（无参数/未知参数/缺值/越界/未知目标文件）', () => {
  const cases = [
    [[], '无参数'],
    [['--bogus'], '未知参数'],
    [['--max-per-file'], '缺值'],
    [['--max-per-file', '0'], 'max-per-file=0'],
    [['--min-score', '1.5'], 'min-score>1'],
    [['--min-score', '0'], 'min-score=0'],
    [['--min-score', 'abc'], 'min-score 非数字'],
    [['--file', 'assets/js/nope.js'], '未知目标文件'],
  ];
  const bad = [];
  for (const [args, label] of cases) {
    const r = run(args);
    if (r.status !== 2) bad.push(`${label}: exit=${r.status}`);
  }
  assert(bad.length === 0, bad.join('; '));
  return `${cases.length} 类非法参数均退出 2`;
});

test('单文件 quick（含基线）契约完整：schema/version/baseline.ok/summary/byFile/results 且显式变异被杀死', () => {
  const r = run(['--file', 'assets/js/temporal.js', '--max-per-file', '1']);
  assert(r.status === 0, `退出码应为 0，实际 ${r.status}；stderr=${r.stderr.slice(-300)}`);
  let rep;
  try { rep = JSON.parse(r.stdout); } catch (e) { throw new Error(`stdout 非 JSON：${e.message}`); }
  report = rep;
  assert(rep.schema === 'microx-mutation-report' && rep.version === 1, 'schema/version 不符');
  assert(rep.mode === 'limited' && rep.config.maxPerFile === 1 && rep.config.minScore === 0.8 && rep.config.baseline === true, `config 不符：${JSON.stringify(rep.config)}`);
  assert(rep.config.files.length === 1 && rep.config.files[0] === 'assets/js/temporal.js', 'config.files 不符');
  assert(rep.baseline && rep.baseline.ok === true && rep.baseline.tests['selftest.mjs'] && rep.baseline.tests['selftest.mjs'].exitCode === 0, 'baseline 记录缺失或失败');
  assert(rep.summary.targets === 1 && rep.summary.total === 1 && rep.summary.killed === 1 && rep.summary.survived === 0 && rep.summary.invalid === 0 && rep.summary.timeout === 0, `summary 计数不符：${JSON.stringify(rep.summary)}`);
  assert(rep.summary.score === 1 && rep.summary.thresholdPassed === true && rep.summary.passed === true, 'summary 判定不符');
  const bf = rep.byFile['assets/js/temporal.js'];
  assert(bf && bf.total === 1 && bf.killed === 1 && bf.survived === 0 && bf.invalid === 0 && bf.score === 1 && bf.candidatesGenerated >= 2 && bf.candidatesRun === 1, `byFile 不符：${JSON.stringify(bf)}`);
  assert(Array.isArray(rep.results) && rep.results.length === 1, 'results 长度不符');
  const res = rep.results[0];
  assert(res.id === 'assets/js/temporal.js#micro-score-invert' && res.category === 'explicit' && res.status === 'killed' && res.killedBy === 'selftest.mjs', `result 不符：${JSON.stringify(res)}`);
  assert(Array.isArray(rep.survivors) && rep.survivors.length === 0 && Array.isArray(rep.invalidMutants) && rep.invalidMutants.length === 0, 'survivors/invalidMutants 应为空');
  assert(typeof rep.note === 'string' && rep.note.includes('不代表真实数据准确率'), '缺少诚实声明 note');
  assert(r.stderr.includes('PASS'), 'stderr 摘要缺少 PASS');
  return 'quick 1/1 killed=1 score=1 baseline.ok=true；显式变异被杀于 selftest.mjs';
});

test('确定性与 --out：两次运行结果一致（忽略 generatedAt/durationMs），--out 文件与 stdout 语义相同', () => {
  outDir = mkdtempSync(path.join(os.tmpdir(), 'microx-mutation-selftest-'));
  const outFile = path.join(outDir, 'report.json');
  const a = run(['--file', 'assets/js/temporal.js', '--max-per-file', '1', '--no-baseline']);
  const b = run(['--file', 'assets/js/temporal.js', '--max-per-file', '1', '--no-baseline', '--out', outFile]);
  assert(a.status === 0 && b.status === 0, `退出码 ${a.status}/${b.status}`);
  assert(existsSync(outFile), '--out 文件未写出');
  const strip = (text) => {
    const rep = JSON.parse(text);
    delete rep.generatedAt;
    rep.results = (rep.results || []).map((x) => ({ ...x, durationMs: undefined }));
    if (rep.baseline?.tests) for (const k of Object.keys(rep.baseline.tests)) delete rep.baseline.tests[k].durationMs;
    return JSON.stringify(rep);
  };
  const sa = strip(a.stdout);
  const sb = strip(b.stdout);
  const so = strip(readFileSync(outFile, 'utf8'));
  assert(sa === sb, '两次运行结果不一致（非确定性）');
  assert(sb === so, '--out 文件与 stdout 不一致');
  assert(JSON.parse(b.stdout).baseline.skipped === true && JSON.parse(b.stdout).baseline.ok === null, '--no-baseline 应记录 skipped');
  return '两次运行剥离时间字段后完全一致；--out 与 stdout 一致';
});

test('门槛失败 exit 1 与基线失败 exit 2 的 fail-closed 分支存在（源码级契约）', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  assert(/const minScore = minScoreOverride \?\? \(mode === 'full' \? 0\.85 : 0\.8\);/.test(src), '缺少 full 默认门槛 0.85 / quick 0.8');
  assert(/const passed = invalid === 0 && scorable > 0 && score >= minScore;/.test(src), '缺少门槛判定');
  assert(/exitCode = passed \? 0 : 1;/.test(src), '缺少未达标退出 1');
  assert(/exitCode = 2;/.test(src) && /基线测试失败/.test(src), '缺少基线失败退出 2');
  assert(/status: 'invalid'/.test(src) && /node --check/.test(src), '缺少语法非法变异排除逻辑');
  assert(/process\.exit\(2\)/.test(src), '缺少参数错误退出 2');
  return '门槛未达标→1、基线失败→2、语法非法→invalid 不参与评分';
});

if (outDir) { try { rmSync(outDir, { recursive: true, force: true }); } catch {} }

console.log('\n===== 变异测试门禁 CLI 自检（批次 80） =====');
let pass = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  —  ${detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
