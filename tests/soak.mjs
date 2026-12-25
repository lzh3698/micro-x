/**
 * tests/soak.mjs — EXT-H-06：展台模式短时稳定性巡检回归（纯函数 + 浏览器 + CLI，第七十八批）
 *
 * 验证：
 *  - 纯函数 evaluateSoakSamples：正常序列全部检查通过；未启动/低运行率/模式异常/重置未完成/重置后未恢复/
 *    标注探针未清除/未捕获异常/控制台错误分别触发对应失败检查；堆统计；
 *  - buildKioskSoakUrl：kiosk/accept/debug 参数与 resetSec/idleSec/attractSec 规范化；
 *  - runKioskSoak：?kiosk=1 无头浏览器合成演示短时巡检（12s、每 4s 主动清零）→ 进入 demo、运行占比达标、
 *    2 次手动重置后恢复 demo、标注探针清零隔离、无未捕获异常/控制台错误、报告结构与 caveat；
 *  - CLI：--help、参数负例（退出 2）、服务不可达（退出 2）、短时巡检 + --out 与 stdout 一致（退出 0）。
 * 说明：仅验证短时循环稳定性；不替代真实展台 10 分钟/24 小时现场长稳、真实摄像头/断网/休眠验证。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KIOSK_SOAK_DEFAULTS,
  evaluateSoakSamples,
  buildKioskSoakUrl,
  runKioskSoak,
} from '../scripts/lib/kiosk-soak.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'soak_kiosk.mjs');
const BASE = 'http://localhost:8765/';
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 30 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-soak-'));

// 1) 纯函数：正常序列与逐项失败
try {
  const good = [];
  for (let i = 0; i <= 9; i++) {
    good.push({
      elapsedSec: i, running: true, mode: 'demo', events: i, resetCount: i < 5 ? 1 : 2,
      recovering: false, attractVisible: false, errorLog: 0, heapMB: 20 + i * 0.5,
    });
  }
  const g = evaluateSoakSamples(good, { expectedManualResets: 1, manualResetsDone: 1, passRatio: 0.8, annotationIsolation: [{ cleared: true }] });
  const badSamples = [
    { elapsedSec: 0, running: false, mode: 'idle', events: 0, resetCount: 1, attractVisible: true, heapMB: 30 },
    { elapsedSec: 1, running: true, mode: 'live', events: 2, resetCount: 1, heapMB: 42 },
    { elapsedSec: 2, running: false, mode: 'idle', events: 0, resetCount: 2, attractVisible: true, heapMB: 36 },
  ];
  const b = evaluateSoakSamples(badSamples, {
    expectedManualResets: 2, manualResetsDone: 2, passRatio: 0.8,
    annotationIsolation: [{ cleared: true }, { cleared: false }],
    exceptions: ['boom'], consoleErrors: ['console boom'],
  });
  const byId = Object.fromEntries(b.checks.map((c) => [c.id, c.ok]));
  const gById = Object.fromEntries(g.checks.map((c) => [c.id, c.ok]));
  const ok = KIOSK_SOAK_DEFAULTS.baseUrl === 'http://localhost:8765/' && KIOSK_SOAK_DEFAULTS.seconds === 60 && KIOSK_SOAK_DEFAULTS.passRatio === 0.8
    && g.summary.pass === true && g.summary.failedChecks.length === 0 && g.checks.length === 8 && Object.values(gById).every(Boolean)
    && g.summary.samples === 10 && g.summary.runningRatio === 1 && g.summary.demoRunningRatio === 1
    && g.summary.resetsObserved === 1 && g.summary.resetCyclesSeen === 1 && g.summary.recoveredResetCycles === 1
    && g.summary.annotationIsolationPassed === true && g.summary.exceptionCount === 0 && g.summary.consoleErrorCount === 0
    && g.summary.maxHeapMB === 24.5 && g.summary.firstHeapMB === 20 && g.summary.lastHeapMB === 24.5 && g.summary.heapGrowthPct === 22.5
    && b.summary.pass === false && b.checks.length === 8
    && byId['started-demo'] === false && byId['run-ratio'] === false && byId['demo-mode'] === false
    && byId['resets-completed'] === false && byId['reset-recovery'] === false && byId['annotations-isolated'] === false
    && byId['no-uncaught-exceptions'] === false && byId['no-console-errors'] === false
    && b.summary.failedChecks.length === 8 && b.summary.runningRatio === 0.333 && b.summary.resetsObserved === 1
    && b.summary.recoveredResetCycles === 0 && b.summary.exceptionCount === 1 && b.summary.consoleErrorCount === 1
    && b.summary.attractSamples === 2 && b.summary.maxHeapMB === 42 && b.summary.firstHeapMB === 30 && b.summary.lastHeapMB === 36
    && b.summary.heapGrowthPct === 20 && b.summary.nonDemoRunningSamples === 1;
  const empty = evaluateSoakSamples([], {});
  const noManual = evaluateSoakSamples(good, { expectedManualResets: 0, manualResetsDone: 0, passRatio: 0.8 });
  const ok2 = empty.summary.pass === false && empty.summary.samples === 0 && empty.summary.runningRatio === 0
    && empty.summary.maxHeapMB === null && empty.summary.heapGrowthPct === null && empty.summary.failedChecks.includes('run-ratio')
    && noManual.summary.pass === true && noManual.summary.annotationIsolationPassed === true && noManual.checks.find((c) => c.id === 'annotations-isolated').ok === true;
  if (!ok || !ok2) throw new Error(JSON.stringify({ ok, ok2, g: g.summary, b: b.summary, byId, gById, empty: empty.summary }));
  check('evaluateSoakSamples 纯函数：10 条正常采样全部 8 项检查通过（运行率 1、重置 1 次并恢复、标注探针清除、堆最大 24.5MB/增长 22.5%）；3 条异常采样 8 项检查全部失败且计数精确；空输入失败；无手动重置时隔离项豁免', true);
} catch (err) {
  check('evaluateSoakSamples 纯函数：10 条正常采样全部 8 项检查通过（运行率 1、重置 1 次并恢复、标注探针清除、堆最大 24.5MB/增长 22.5%）；3 条异常采样 8 项检查全部失败且计数精确；空输入失败；无手动重置时隔离项豁免', false, String(err.message || err));
}

// 2) URL 组装
try {
  const u1 = buildKioskSoakUrl({ baseUrl: 'http://localhost:8765', resetSec: 10, idleSec: 0, attractSec: 0 });
  const u2 = buildKioskSoakUrl({ baseUrl: 'http://localhost:8765/', resetSec: 300, idleSec: 5, attractSec: 3 });
  const p1 = new URL(u1).searchParams;
  const p2 = new URL(u2).searchParams;
  const ok = u1.startsWith('http://localhost:8765/index.html?') && p1.get('kiosk') === '1' && p1.get('accept') === '1' && p1.get('debug') === '1'
    && p1.get('resetSec') === '30' && p1.get('idleSec') === '0' && p1.get('attractSec') === '0'
    && p2.get('resetSec') === '300' && p2.get('idleSec') === '20' && p2.get('attractSec') === '3';
  if (!ok) throw new Error(JSON.stringify({ u1, u2 }));
  check('buildKioskSoakUrl：基准 URL 补斜杠，固定 kiosk=1/accept=1/debug=1；resetSec 下限 30、idleSec 0 或下限 20、attractSec 可 0', true);
} catch (err) {
  check('buildKioskSoakUrl：基准 URL 补斜杠，固定 kiosk=1/accept=1/debug=1；resetSec 下限 30、idleSec 0 或下限 20、attractSec 可 0', false, String(err.message || err));
}

// 3) CLI 帮助与参数负例（不启动浏览器）
try {
  const bad = [];
  const expect2 = (label, args, re) => {
    const r = runCli(args);
    if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 170) });
  };
  expect2('无参数', [], /用法/);
  expect2('未知参数', ['--nope'], /未知参数 --nope/);
  expect2('位置参数', ['foo'], /多余的位置参数 foo/);
  expect2('--seconds 缺值', ['--seconds'], /--seconds 需要参数值/);
  expect2('--base 缺值', ['--base'], /--base 需要参数值/);
  expect2('--out 缺值', ['--seconds', '10', '--out'], /--out 需要参数值/);
  expect2('--seconds 过小', ['--seconds', '2'], /--seconds 需要在 5–86400 之间/);
  expect2('--seconds 过大', ['--seconds', '999999'], /--seconds 需要在 5–86400 之间/);
  expect2('--seconds 非数字', ['--seconds', 'abc'], /--seconds 需要数字/);
  expect2('--minutes 过小', ['--minutes', '0.01'], /--minutes 需要在 0.1–1440 之间/);
  expect2('--minutes 过大', ['--minutes', '2000'], /--minutes 需要在 0.1–1440 之间/);
  expect2('--seconds 与 --minutes 同用', ['--seconds', '10', '--minutes', '1'], /--seconds 与 --minutes 只能二选一/);
  expect2('--sample-sec 过小', ['--seconds', '10', '--sample-sec', '0.1'], /--sample-sec 需要 ≥0\.5/);
  expect2('--sample-sec 大于时长', ['--seconds', '10', '--sample-sec', '20'], /--sample-sec 不能大于巡检时长/);
  expect2('--reset-every 0.5', ['--seconds', '10', '--reset-every', '0.5'], /--reset-every 需要 0（关闭）或 ≥1 秒/);
  expect2('--reset-every 负数', ['--seconds', '10', '--reset-every', '-1'], /--reset-every 需要 0（关闭）或 ≥1 秒/);
  expect2('--reset-sec 过小', ['--seconds', '10', '--reset-sec', '10'], /--reset-sec 需要 ≥30/);
  expect2('--idle-sec 5', ['--seconds', '10', '--idle-sec', '5'], /--idle-sec 需要 0（关闭）或 ≥20/);
  expect2('--idle-sec 负数', ['--seconds', '10', '--idle-sec', '-1'], /--idle-sec 需要 0（关闭）或 ≥20/);
  expect2('--attract-sec 负数', ['--seconds', '10', '--attract-sec', '-1'], /--attract-sec 需要 ≥0/);
  expect2('--pass-ratio 0', ['--seconds', '10', '--pass-ratio', '0'], /--pass-ratio 需要在 \(0,1\] 之间/);
  expect2('--pass-ratio 1.1', ['--seconds', '10', '--pass-ratio', '1.1'], /--pass-ratio 需要在 \(0,1\] 之间/);
  expect2('服务不可达', ['--base', 'http://127.0.0.1:1/', '--seconds', '5'], /无法连接 http:\/\/127\.0\.0\.1:1\//);
  const help = runCli(['--help']);
  const helpOk = help.status === 0 && /用法/.test(help.stdout || '') && /--seconds/.test(help.stdout || '') && /--reset-every/.test(help.stdout || '') && /--pass-ratio/.test(help.stdout || '') && /不替代真实展台/.test(help.stdout || '');
  if (bad.length || !helpOk) throw new Error(JSON.stringify({ bad: bad.slice(0, 5), badCount: bad.length, helpOk }));
  check('CLI 参数校验：无参数/未知参数/位置参数/缺值/秒与分钟越界或同用/采样过大/reset-every·reset-sec·idle-sec·attract-sec·pass-ratio 非法均退出 2；服务不可达退出 2 且提示先启动服务；--help 退出 0', true);
} catch (err) {
  check('CLI 参数校验：无参数/未知参数/位置参数/缺值/秒与分钟越界或同用/采样过大/reset-every·reset-sec·idle-sec·attract-sec·pass-ratio 非法均退出 2；服务不可达退出 2 且提示先启动服务；--help 退出 0', false, String(err.message || err));
}

// 4) 真实短时展台巡检（runKioskSoak：12s，每 4s 主动清零）
try {
  const report = await runKioskSoak({ baseUrl: BASE, seconds: 12, sampleSec: 1, resetEverySec: 4, attractSec: 0, resetSec: 300, idleSec: 0, passRatio: 0.6 });
  const failed = report.checks.filter((c) => !c.ok);
  const s = report.summary;
  const ok = report.schema === 'microx-kiosk-soak' && report.version === 1 && report.tool === 'scripts/soak_kiosk.mjs' && report.appVersion
    && report.passed === true && failed.length === 0 && report.checks.length === 8
    && report.config.seconds === 12 && report.config.sampleSec === 1 && report.config.resetEverySec === 4 && report.config.attractSec === 0
    && report.config.passRatio === 0.6 && report.config.expectedManualResets === 2 && /kiosk=1/.test(report.config.url) && /accept=1/.test(report.config.url)
    && s.samples >= 8 && s.manualResetsDone === 2 && s.manualResetsExpected === 2 && s.resetsObserved >= 2 && s.resetCyclesSeen >= 2
    && s.recoveredResetCycles >= s.resetCyclesSeen && s.runningRatio >= 0.6 && s.demoRunningSamples > 0 && s.nonDemoRunningSamples === 0
    && s.exceptionCount === 0 && s.consoleErrorCount === 0 && s.annotationIsolationProbes === 2 && s.annotationIsolationPassed === true
    && report.annotationIsolation.length === 2 && report.annotationIsolation.every((x) => x.cleared === true && x.recoveredRunning === true && x.resetCount === x.beforeResetCount + 1 && x.afterResetCount === x.resetCount)
    && report.exceptions.length === 0 && report.consoleErrors.length === 0
    && report.samples.length === s.samples && report.samples.every((x) => Number.isFinite(x.elapsedSec) && typeof x.running === 'boolean' && Number.isFinite(x.resetCount))
    && report.samples.some((x) => x.heapMB == null || (Number.isFinite(x.heapMB) && x.heapMB > 0))
    && report.noSiteValidationClaim === true && /不替代真实展台 10 分钟\/24 小时现场长稳验证/.test(report.caveat) && /EXT-H-06/.test(report.caveat)
    && s.durationSec >= 11 && !JSON.stringify(report).includes('NaN');
  if (!ok) throw new Error(JSON.stringify({ passed: report.passed, failed, summary: s, config: report.config, isolation: report.annotationIsolation, exceptions: report.exceptions, consoleErrors: report.consoleErrors, sampleCount: report.samples.length }));
  check('runKioskSoak 实机短时巡检（12s、每 4s 主动清零）：无头浏览器进入 ?kiosk=1 demo 并保持运行；2 次手动清零后均恢复 demo 且标注探针被清除；8 项检查全过、无未捕获异常/控制台错误、报告结构与 caveat 完整', true);
} catch (err) {
  check('runKioskSoak 实机短时巡检（12s、每 4s 主动清零）：无头浏览器进入 ?kiosk=1 demo 并保持运行；2 次手动清零后均恢复 demo 且标注探针被清除；8 项检查全过、无未捕获异常/控制台错误、报告结构与 caveat 完整', false, String(err.message || err));
}

// 5) CLI 端到端短时巡检 + --out 一致
try {
  const outFile = path.join(tmp, 'soak-report.json');
  const r = runCli(['--base', BASE, '--seconds', '6', '--sample-sec', '1', '--reset-every', '3', '--attract-sec', '0', '--pass-ratio', '0.5', '--out', outFile]);
  if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr.slice(-500)}`);
  const d = JSON.parse(r.stdout);
  const fromFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  const ok = d.schema === 'microx-kiosk-soak' && d.passed === true && d.config.seconds === 6 && d.config.resetEverySec === 3
    && d.summary.manualResetsDone >= 1 && d.summary.annotationIsolationPassed === true
    && fromFile.schema === d.schema && fromFile.passed === d.passed && fromFile.generatedAt === d.generatedAt
    && JSON.stringify(fromFile.checks) === JSON.stringify(d.checks) && JSON.stringify(fromFile.summary) === JSON.stringify(d.summary)
    && Array.isArray(d.cli?.args) && d.cli.args.includes('--out')
    && /展台巡检：PASS/.test(r.stderr) && /不替代 24h 现场验证/.test(r.stderr) && /堆 /.test(r.stderr);
  if (!ok) throw new Error(JSON.stringify({ passed: d.passed, summary: d.summary, checks: d.checks, stderr: r.stderr.slice(-300), same: fromFile.generatedAt === d.generatedAt }));
  check('CLI 端到端短时巡检（6s、每 3s 清零、--out）：退出 0，stdout 与 --out 文件为同一报告（schema/passed/checks/summary），cli.args 记录，stderr 含 PASS 与不替代 24h 现场验证说明', true);
} catch (err) {
  check('CLI 端到端短时巡检（6s、每 3s 清零、--out）：退出 0，stdout 与 --out 文件为同一报告（schema/passed/checks/summary），cli.args 记录，stderr 含 PASS 与不替代 24h 现场验证说明', false, String(err.message || err));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 展台模式短时稳定性巡检回归（EXT-H-06） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
