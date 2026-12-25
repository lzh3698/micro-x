/**
 * tests/regress.mjs — 关键回归：镜像初始态、暂停→重置→继续、Ctrl+D、演示模式引导观察、报告
 *
 * 用法：node tests/regress.mjs
 * 前提：本地服务器已在 8765 端口运行；使用本机 Edge 无头模式。
 * 稳定性（第五十七批）：必须在 mode=demo && running=true 后才认为演示会话就绪（避免启动前 now() 误判），
 * 所有关键等待使用 mustWait 并在超时时输出页面状态，避免单步时序失败级联成多项误报。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const URL = 'http://localhost:8765/index.html?accept=1&demo=1&regress=1';
const { send, evaluate, waitFor, exceptions, close } = await launchBrowser({ prefix: 'microx-regress' });

// 强等待：超时时输出页面状态并终止，避免单步时序失败级联成多项误报
const mustWait = async (cond, label, timeout = 5000, interval = 50) => {
  const ok = await waitFor(cond, Boolean, timeout, interval);
  if (!ok) {
    let info = {};
    try {
      info = await evaluate(`(() => {
        const s = window.__MX || {};
        return { mode: s.mode, running: s.running, paused: s.paused, busy: s.busy, head: s.headHistory ? s.headHistory.length : -1, now: window.__MX_API ? window.__MX_API.now() : null, status: document.querySelector('#statusText') ? document.querySelector('#statusText').textContent : '' };
      })()`);
    } catch {}
    throw new Error(`等待失败：${label}（${JSON.stringify(info)}）`);
  }
  return true;
};

await send('Page.navigate', { url: URL });

// 等待演示会话真正运行并推进（不能只依赖 now()：演示启动前 sessionStart=0 会让 now() 偏大）
await mustWait(`window.__MX?.mode === 'demo' && window.__MX?.running === true && window.__MX_API?.now() > 1.5`, '演示会话启动并推进 > 1.5s', 25000, 150);
const ready = true;
const mirror = await evaluate(`(() => {
  const s = window.__MX;
  return {
    mirror: s.mirror,
    videoMirrored: document.querySelector('#video').classList.contains('mirrored'),
    btnOn: document.querySelector('#btnMirror').classList.contains('is-on'),
  };
})()`);

// 暂停 -> 重置 -> 继续（先确认暂停态，再重置/恢复，避免与自动启动或未完成状态竞争）
await evaluate(`window.__MX_API.togglePause()`);
await mustWait(`window.__MX?.paused === true && window.__MX?.running === false`, '进入暂停', 5000, 50);
await evaluate(`window.__MX_API.resetSession()`);
await mustWait(`window.__MX?.headHistory?.length === 0 && window.__MX?.paused === true`, '暂停中重置清空会话', 5000, 50);
const headAfterReset = await evaluate(`window.__MX.headHistory.length`);
await evaluate(`window.__MX_API.togglePause()`);
await mustWait(`window.__MX?.paused === false && window.__MX?.running === true`, '从暂停恢复演示会话', 5000, 50);
// 继续后等会话时钟推进一小段，确认时间基从 0 重新走
await mustWait(`window.__MX_API.now() > 0.25`, '恢复后会话时钟推进', 5000, 50);
const afterReset = await evaluate(`(() => ({
  now: window.__MX_API.now(),
  paused: window.__MX.paused,
  running: window.__MX.running,
  headHistoryNow: window.__MX.headHistory.length,
}))()`);

// 等重放后的第一个演示事件（5.4s 爆发）产生，供导出/报告断言使用
await mustWait(`window.__MX.events.length > 0`, '重放后首个演示事件产生', 20000, 150);
const hasEvent = true;

// Ctrl+D 不应切换模式
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, bubbles: true }))`);
await sleep(400);
const afterCtrlD = await evaluate(`window.__MX.mode`);

// 演示模式引导观察：开始 -> 结束当前段 -> 结果弹窗
await evaluate(`document.querySelector('#btnProbe').click()`);
await mustWait(`window.__MX?.probe?.active === true && !document.querySelector('#probeOverlay').hidden`, '引导观察进入第 1 段', 6000, 50);
await sleep(250);
const probeRunning = await evaluate(`(() => ({
  active: window.__MX.probe.active,
  index: window.__MX.probe.index,
  overlayVisible: !document.querySelector('#probeOverlay').hidden,
}))()`);
await evaluate(`document.querySelector('#btnProbeStop').click()`);
await mustWait(`window.__MX?.probe?.active === false && document.querySelector('#probeDialog')?.open === true`, '结束引导观察并打开结果弹窗', 6000, 50);
const probeStopped = await evaluate(`(() => ({
  active: window.__MX.probe.active,
  results: window.__MX.probe.results.length,
  dialogOpen: document.querySelector('#probeDialog').open,
  bodyText: document.querySelector('#probeBody').textContent.trim().length,
}))()`);
await evaluate(`document.querySelector('#probeDialog').close()`);

// 报告弹窗
await evaluate(`document.querySelector('#btnReport').click()`);
await mustWait(`document.querySelector('#reportDialog')?.open === true && document.querySelector('#reportBody').textContent.length > 100`, '报告弹窗打开', 5000, 50);
const report = await evaluate(`(() => ({
  open: document.querySelector('#reportDialog').open,
  qualityBlock: document.querySelector('#reportBody').textContent.includes('数据质量'),
}))()`);

// 导出回归：拦截 Blob 捕获 JSON/CSV 内容，不真正下载
const exported = await evaluate(`(async () => {
  const captured = [];
  const origCreate = URL.createObjectURL.bind(URL);
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('#btnReport').click();
    document.querySelector('[data-export="json"]').click();
    document.querySelector('[data-export="csv"]').click();
    document.querySelector('[data-export="raw"]').click();
    await new Promise((r) => setTimeout(r, 200));
  } finally {
    URL.createObjectURL = origCreate;
    HTMLAnchorElement.prototype.click = origClick;
  }
  const texts = await Promise.all(captured.map((b) => b.text()));
  const rawText = texts[2] || '';
  const rawLines = rawText.replace(/^\\uFEFF/, '').split('\\r\\n');
  let json = null;
  try { json = texts[0] ? JSON.parse(texts[0]) : null; } catch {}
  const sum = json && json.summary;
  return {
    count: texts.length,
    hasMeta: !!(json && json.meta && json.meta.model && json.meta.thresholds),
    hasLimits: !!(json && sum && sum.truncated),
    eventCount: json && json.events ? json.events.length : 0,
    jsonTimeBase: !!(sum && typeof sum.sessionDurationSec === 'number' && typeof sum.analysisDurationSec === 'number' && sum.averagesBasis === 'analysisDurationSec' && typeof sum.timeBase === 'string'),
    jsonEventsInRange: !!(json && sum && json.events.every((e) => e.startSec >= 0 && e.startSec <= sum.durationSec + 0.05)),
    csvHasArtifactCol: (texts[1] || '').includes('伪迹'),
    csvHead: (texts[1] || '').split('\\r\\n')[0],
    csvUnits: !!(texts[1] && texts[1].includes('AU_activation(0-1)') && texts[1].includes('AU_intensity(原始AU峰值,0-1)') && texts[1].includes('是否伪迹')),
    rawHead: rawLines[0] || '',
    rawValidCol: rawLines[0].split(',')[1] === 'valid' && rawLines.slice(1).filter(Boolean).length > 0 && rawLines.slice(1).filter(Boolean).every((l) => ['face', 'no-face', 'calibration'].includes(l.split(',')[1])),
    rawFaceRows: rawLines.slice(1).filter((l) => l.split(',')[1] === 'face').length,
    rawFrameValid: window.__MX.rawFrames.length > 0 && window.__MX.rawFrames.every((f) => ['face', 'no-face', 'calibration'].includes(f.valid)),
  };
})()`);
const reportText = await evaluate(`document.querySelector('#reportBody').textContent`);
const reportSections = {
  sessionDur: reportText.includes('会话时长') && reportText.includes('有效分析时长') && reportText.includes('无信号/未处理间隙'),
  avgBasis: reportText.includes('平均值按“有效分析时长”'),
  calib: reportText.includes('个体校准与检测阈值'),
};
const checks = [
  ['演示会话已推进', ready, String(ready)],
  ['镜像初始一致', mirror.mirror === true && mirror.videoMirrored === true && mirror.btnOn === true, JSON.stringify(mirror)],
  ['暂停中重置后 now >= 0', afterReset.now >= 0 && afterReset.paused === false && afterReset.running === true, JSON.stringify(afterReset)],
  ['重置清空 headHistory', headAfterReset === 0, String(headAfterReset)],
  ['Ctrl+D 不切换模式', afterCtrlD === 'demo', String(afterCtrlD)],
  ['演示模式可启动引导观察', probeRunning.active === true && probeRunning.index === 0 && probeRunning.overlayVisible === true, JSON.stringify(probeRunning)],
  ['结束引导观察后展示结果', probeStopped.active === false && probeStopped.results >= 1 && probeStopped.dialogOpen === true && probeStopped.bodyText > 20, JSON.stringify(probeStopped)],
  ['事件已产生', hasEvent === true, String(hasEvent)],
  ['报告含数据质量区块', report.open === true && report.qualityBlock === true, JSON.stringify(report)],
  ['JSON 导出含 meta/limits/事件', exported.count >= 2 && exported.hasMeta === true && exported.hasLimits === true && exported.eventCount >= 1, JSON.stringify(exported)],
  ['CSV 导出含伪迹列', exported.csvHasArtifactCol === true, exported.csvHead],
  ['CSV 区分 AU_activation / AU_intensity / 是否伪迹', exported.csvUnits === true, exported.csvHead],
  ['JSON 时长口径与事件时间基一致', exported.jsonTimeBase === true && exported.jsonEventsInRange === true, JSON.stringify(exported)],
  ['逐帧 CSV 含 valid 列且标记合法', exported.rawValidCol === true && exported.rawFrameValid === true && exported.rawFaceRows > 0, `${exported.rawHead} | face=${exported.rawFaceRows} | frameValid=${exported.rawFrameValid}`],
  ['报告含会话时长/有效分析时长/平均值口径', reportSections.sessionDur === true && reportSections.avgBasis === true, JSON.stringify(reportSections)],
  ['报告含个体校准/阈值区块', reportSections.calib === true, JSON.stringify(reportSections)],
  ['无未捕获异常', exceptions.length === 0, exceptions.join(' | ')],
];

console.log('\n===== 回归状态 =====');
console.log(JSON.stringify({ mirror, afterReset, afterCtrlD, probeRunning, probeStopped, report, exported, reportSections }, null, 2));
console.log('\n===== 检查项 =====');
let pass = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ok ? '' : '→ ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);

close();
process.exit(pass === checks.length ? 0 : 1);
