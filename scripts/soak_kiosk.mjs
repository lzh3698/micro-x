/**
 * scripts/soak_kiosk.mjs — 展台模式短时稳定性巡检 CLI（EXT-H-06，第七十八批）
 *
 * 用法：
 *   node scripts/soak_kiosk.mjs [--base http://localhost:8765/] [--seconds 60 | --minutes 10]
 *     [--sample-sec 5] [--reset-every 0] [--reset-sec 300] [--idle-sec 0] [--attract-sec 1]
 *     [--pass-ratio 0.8] [--out soak-report.json] [--help]
 *
 * 前置：本机已启动 `node server.js 8765`，并安装 Microsoft Edge / Google Chrome（可用测试脚手架定位）。
 * 行为：无头浏览器打开 ?kiosk=1&accept=1&debug=1&resetSec=..&idleSec=..&attractSec=..，周期采样运行状态/
 *   事件数/重置次数/吸引屏/错误日志/JS 堆（支持 performance.memory 时）；--reset-every >0 时按周期主动调用
 *   kioskReset({attractSec:0})，清零前注入临时标注探针并验证访客隔离；输出 schema `microx-kiosk-soak` 报告
 *   （config/summary/checks/samples/annotationIsolation/exceptions/consoleErrors）。
 * 退出码：0 巡检通过；1 巡检未通过（报告仍输出）；2 参数错误/服务未启动/浏览器不可用。
 * 说明：仅验证无头浏览器 + 合成演示信号的短时循环（吸引屏→演示→清零→恢复、访客隔离、无未捕获异常/控制台错误）；
 *       **不替代真实展台 10 分钟/24 小时现场长稳验证**（真实浏览器/全屏/断网/休眠/摄像头场景仍需现场值守）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';
import { KIOSK_SOAK_DEFAULTS as DEFAULTS, runKioskSoak } from './lib/kiosk-soak.mjs';

const USAGE = [
  '用法：node scripts/soak_kiosk.mjs [选项]',
  `  --base URL             站点地址（默认 ${DEFAULTS.baseUrl}）`,
  `  --seconds N            巡检时长秒（默认 ${DEFAULTS.seconds}，范围 5–86400）`,
  '  --minutes N            以分钟指定时长（与 --seconds 二选一，0.1–1440）',
  `  --sample-sec N         采样间隔秒（默认 ${DEFAULTS.sampleSec}，≥0.5）`,
  '  --reset-every N        每 N 秒主动触发一次 kioskReset 并验证访客标注隔离（0 关闭，默认 0；最小 1）',
  `  --reset-sec N          URL 自动清零周期秒（默认 ${DEFAULTS.resetSec}，≥30）`,
  '  --idle-sec N           URL 空闲清零秒（0 关闭，默认 0；>0 时最小 20）',
  `  --attract-sec N        URL 吸引屏秒（默认 ${DEFAULTS.attractSec}，≥0）`,
  `  --pass-ratio X         running 采样占比通过阈值（默认 ${DEFAULTS.passRatio}，(0,1]）`,
  '  --out file.json        写入报告（stdout 仍输出同一 JSON）',
  '  --help                 显示本帮助',
  '说明：需要本机已启动 node server.js 8765；短时自动巡检不替代真实展台 10 分钟/24 小时现场长稳验证。',
].join('\n');
const fail = (msg) => { console.error(msg); process.exit(2); };
const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const valueFlags = new Set(['--base', '--seconds', '--minutes', '--sample-sec', '--reset-every', '--reset-sec', '--idle-sec', '--attract-sec', '--pass-ratio', '--out']);
const opt = { baseUrl: DEFAULTS.baseUrl, resetEverySec: DEFAULTS.resetEverySec, resetSec: DEFAULTS.resetSec, idleSec: DEFAULTS.idleSec, attractSec: DEFAULTS.attractSec, passRatio: DEFAULTS.passRatio, sampleSec: DEFAULTS.sampleSec };
let secondsRaw = null;
let minutesRaw = null;
let outFile = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (!valueFlags.has(a)) {
    if (a.startsWith('--')) fail(`未知参数 ${a}\n${USAGE}`);
    fail(`多余的位置参数 ${a}（请使用 --base/--seconds 等选项）\n${USAGE}`);
  }
  const v = args[++i];
  if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
  const num = Number(v);
  if (a === '--base') { opt.baseUrl = v; continue; }
  if (a === '--out') { outFile = v; continue; }
  if (!Number.isFinite(num)) fail(`${a} 需要数字（当前 ${v}）\n${USAGE}`);
  if (a === '--seconds') { if (num < 5 || num > 86400) fail('--seconds 需要在 5–86400 之间\n' + USAGE); secondsRaw = num; }
  else if (a === '--minutes') { if (num < 0.1 || num > 1440) fail('--minutes 需要在 0.1–1440 之间\n' + USAGE); minutesRaw = num; }
  else if (a === '--sample-sec') { if (num < 0.5) fail('--sample-sec 需要 ≥0.5\n' + USAGE); opt.sampleSec = num; }
  else if (a === '--reset-every') { if (num < 0 || (num > 0 && num < 1)) fail('--reset-every 需要 0（关闭）或 ≥1 秒\n' + USAGE); opt.resetEverySec = num; }
  else if (a === '--reset-sec') { if (num < 30) fail('--reset-sec 需要 ≥30\n' + USAGE); opt.resetSec = num; }
  else if (a === '--idle-sec') { if (num < 0 || (num > 0 && num < 20)) fail('--idle-sec 需要 0（关闭）或 ≥20\n' + USAGE); opt.idleSec = num; }
  else if (a === '--attract-sec') { if (num < 0) fail('--attract-sec 需要 ≥0\n' + USAGE); opt.attractSec = num; }
  else if (a === '--pass-ratio') { if (num <= 0 || num > 1) fail('--pass-ratio 需要在 (0,1] 之间\n' + USAGE); opt.passRatio = num; }
}
if (secondsRaw != null && minutesRaw != null) fail('--seconds 与 --minutes 只能二选一\n' + USAGE);
const seconds = minutesRaw != null ? minutesRaw * 60 : (secondsRaw != null ? secondsRaw : DEFAULTS.seconds);
if (opt.sampleSec > seconds) fail('--sample-sec 不能大于巡检时长\n' + USAGE);
opt.seconds = seconds;

let report;
try {
  report = await runKioskSoak(opt);
} catch (err) {
  fail(`展台巡检失败：${err?.message || err}`);
}
report.cli = { version: APP_VERSION, args: args.slice() };
const text = JSON.stringify(report, null, 2);
if (outFile) {
  try {
    mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    writeFileSync(outFile, text + '\n', 'utf8');
  } catch (err) {
    fail(`无法写入 ${outFile}：${err?.message || err}`);
  }
}
console.log(text);
const s = report.summary;
const failedChecks = report.checks.filter((c) => !c.ok);
console.error(`\n展台巡检：${report.passed ? 'PASS' : 'FAIL'}（时长 ${s.durationSec}s/${s.plannedSeconds}s，采样 ${s.samples} 次，running 占比 ${s.runningRatio}，重置 ${s.resetsObserved} 次（手动 ${s.manualResetsDone}）/恢复周期 ${s.recoveredResetCycles}，异常 ${s.exceptionCount}，控制台错误 ${s.consoleErrorCount}，堆 ${s.maxHeapMB == null ? '不可用' : `最大 ${s.maxHeapMB}MB/增长 ${s.heapGrowthPct}%`}${failedChecks.length ? `；未通过：${failedChecks.map((c) => `${c.id}（${c.detail}）`).join('；')}` : ''}）· 仅合成演示短时巡检，不替代 24h 现场验证`);
process.exit(report.passed ? 0 : 1);
