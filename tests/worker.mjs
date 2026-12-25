/**
 * tests/worker.mjs — EXT-D-01：?worker=1 Web Worker 后处理管线回归
 *
 * 用演示模式验证：检测器/情绪解码/泄漏计算在 Worker 线程执行，主线程收到结果后
 * 正常产生事件与读数；Worker 指标写入 state（workerApplied/workerDropped/workerFailed）。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const allExceptions = [];
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({ prefix: 'microx-worker', windowSize: '1200,800' });

try {
  await send('Page.navigate', { url: 'http://localhost:8765/index.html?accept=1&demo=1&worker=1&worker-test=1' });
  await waitFor(`!!window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 8000, 100);
  await waitFor(`window.__MX.workerApplied > 10`, Boolean, 8000, 100);
  const boot = await evaluate(`(() => {
    const s = window.__MX;
    return {
      enabled: s.workerEnabled, failed: s.workerFailed, applied: s.workerApplied, dropped: s.workerDropped,
      client: !!s.workerClient, active: !!s.workerInFlight || s.workerApplied > 0,
    };
  })()`);
  check('EXT-D-01 ?worker=1 启用并收到 Worker 结果', boot.enabled === true && boot.failed === false && boot.applied > 10 && boot.client === true, JSON.stringify(boot));

  await sleep(2500);
  const mid = await evaluate(`(() => {
    const s = window.__MX;
    return { applied: s.workerApplied, dropped: s.workerDropped, frames: s.frameCount, liveTop: s.liveDecode && s.liveDecode.top && s.liveDecode.top.key, lastMs: s.workerLastMs };
  })()`);
  check('Worker 持续处理帧并更新读数', mid.applied > boot.applied && mid.frames > 0 && typeof mid.liveTop === 'string' && mid.lastMs >= 0, JSON.stringify(mid));

  // 演示模式有脚本化爆发（约 5.4s 起产生事件）
  const hasEvents = await waitFor(`window.__MX.events.length > 0`, Boolean, 12000, 200);
  const ev = await evaluate(`(() => {
    const s = window.__MX;
    return {
      events: s.events.length, statsEvents: s.stats.events,
      aus: [...new Set(s.events.map((e) => e.au))],
      hasDecode: s.events.every((e) => !!e.emotion && !!e.reading),
      workerApplied: s.workerApplied, dropped: s.workerDropped,
    };
  })()`);
  check('Worker 模式产生完整事件（含情绪解码与判读）', hasEvents === true && ev.events > 0 && ev.statsEvents > 0 && ev.hasDecode === true && ev.aus.length > 0, JSON.stringify(ev));

  // 暂停后不再应用在途结果，继续后恢复
  await evaluate(`window.__MX_API.togglePause()`);
  await sleep(350);
  const pausedApplied = await evaluate(`window.__MX.workerApplied`);
  await sleep(400);
  const pausedApplied2 = await evaluate(`window.__MX.workerApplied`);
  await evaluate(`window.__MX_API.togglePause()`);
  await sleep(600);
  const resumedApplied = await evaluate(`window.__MX.workerApplied`);
  check('暂停期间不应用 Worker 结果，恢复后继续', pausedApplied === pausedApplied2 && resumedApplied > pausedApplied2, JSON.stringify({ pausedApplied, pausedApplied2, resumedApplied }));

  const ex = [...exceptions, ...consoleErrors.map((c) => `console.error: ${c}`)];
  allExceptions.push(...ex);
  check('无未捕获异常', exceptions.length === 0 && consoleErrors.length === 0, ex.join(' | '));
} catch (err) {
  check('Worker 回归执行无异常', false, String(err?.stack || err));
} finally {
  close();
}

console.log('\n===== Web Worker 后处理回归（EXT-D-01） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
