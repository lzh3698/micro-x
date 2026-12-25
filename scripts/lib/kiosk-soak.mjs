/**
 * scripts/lib/kiosk-soak.mjs — 展台模式短时稳定性巡检（EXT-H-06，第七十八批）
 *
 * 供 scripts/soak_kiosk.mjs（CLI）与 tests/soak.mjs（浏览器回归）共用：
 *  - evaluateSoakSamples(samples, opts)：纯函数，按采样序列计算运行率/重置恢复/检查项
 *    （started-demo、run-ratio、demo-mode、resets-completed、reset-recovery）；
 *  - runKioskSoak(opts)：用无头浏览器打开 ?kiosk=1&accept=1&debug=1&attractSec=..&resetSec=..&idleSec=..，
 *    每 sampleSec 采样运行状态/事件数/重置次数/吸引屏/错误日志/JS 堆（若浏览器支持 performance.memory），
 *    可按 resetEverySec 主动触发 kioskReset（清零前注入临时标注探针验证访客隔离），
 *    汇总为 schema `microx-kiosk-soak` 报告。
 * 边界：只验证无头浏览器 + 合成演示信号下的短时循环稳定性（吸引屏→演示→清零→恢复、访客隔离、无未捕获异常）；
 *       **不替代真实展台 10 分钟/24 小时现场长稳验证、真实摄像头、断网离线启动、休眠/大屏检查**；
 *       实测内存/FPS 与阈值判断仍需现场值守记录（EXT-H-06 / ACC-02）。
 */
import { APP_VERSION } from '../../assets/js/version.js';
import { sleep, launchBrowser } from '../../tests/cdp.mjs';

export const KIOSK_SOAK_DEFAULTS = Object.freeze({
  baseUrl: 'http://localhost:8765/',
  seconds: 60,
  sampleSec: 5,
  resetEverySec: 0,
  resetSec: 300,
  idleSec: 0,
  attractSec: 1,
  passRatio: 0.8,
  minSeconds: 5,
  maxSeconds: 86400,
});

const round = (v, n = 3) => Number((Number.isFinite(v) ? v : 0).toFixed(n));

/**
 * 纯函数：根据采样序列评估展台巡检是否通过。
 * @param {Array<{elapsedSec:number, running:boolean, mode:string|null, events:number, resetCount:number,
 *   recovering?:boolean, attractVisible?:boolean, heapMB?:number|null}>} samples
 * @param {{expectedManualResets?:number, passRatio?:number, plannedSeconds?:number}} [opts]
 */
export function evaluateSoakSamples(samples, opts = {}) {
  const rows = (Array.isArray(samples) ? samples : []).filter((s) => s && typeof s === 'object');
  const passRatio = Number.isFinite(Number(opts.passRatio)) && Number(opts.passRatio) > 0 && Number(opts.passRatio) <= 1
    ? Number(opts.passRatio) : KIOSK_SOAK_DEFAULTS.passRatio;
  const expectedManualResets = Math.max(0, Math.floor(Number(opts.expectedManualResets) || 0));
  const n = rows.length;
  const runningSamples = rows.filter((s) => s.running === true).length;
  const demoRunningSamples = rows.filter((s) => s.running === true && s.mode === 'demo').length;
  const nonDemoRunning = rows.filter((s) => s.running === true && s.mode !== 'demo').length;
  const runningRatio = n ? round(runningSamples / n, 3) : 0;
  const demoRunningRatio = n ? round(demoRunningSamples / n, 3) : 0;
  const recoveringSamples = rows.filter((s) => s.recovering === true).length;
  const attractSamples = rows.filter((s) => s.attractVisible === true).length;
  const maxEvents = rows.reduce((m, s) => Math.max(m, Number(s.events) || 0), 0);
  const initialResets = n ? (Number(rows[0].resetCount) || 0) : 0;
  const finalResets = n ? (Number(rows[n - 1].resetCount) || 0) : 0;
  const resetsObserved = Math.max(0, finalResets - initialResets);
  const manualResetsDone = Math.max(0, Math.floor(Number(opts.manualResetsDone) || 0));

  // 每个新增 resetCount 周期之后是否恢复 running（同一 resetCount 的后续采样出现 running=true）
  const resetCounts = [...new Set(rows.map((s) => Number(s.resetCount) || 0))].filter((c) => c > initialResets).sort((a, b) => a - b);
  let recoveredResetCycles = 0;
  for (const c of resetCounts) {
    const idx = rows.findIndex((s) => (Number(s.resetCount) || 0) === c);
    if (idx >= 0 && rows.slice(idx).some((s) => s.running === true && (Number(s.resetCount) || 0) >= c)) recoveredResetCycles += 1;
  }
  const heaps = rows.map((s) => (Number.isFinite(Number(s.heapMB)) && s.heapMB != null ? Number(s.heapMB) : null)).filter((v) => v != null);
  const maxHeapMB = heaps.length ? round(Math.max(...heaps), 2) : null;
  const firstHeapMB = heaps.length ? heaps[0] : null;
  const lastHeapMB = heaps.length ? heaps[heaps.length - 1] : null;
  const heapGrowthPct = heaps.length >= 2 && firstHeapMB > 0 ? round(((lastHeapMB - firstHeapMB) / firstHeapMB) * 100, 1) : null;
  const errorLogMax = rows.reduce((m, s) => Math.max(m, Number(s.errorLog) || 0), 0);
  const exceptions = Array.isArray(opts.exceptions) ? opts.exceptions : [];
  const consoleErrors = Array.isArray(opts.consoleErrors) ? opts.consoleErrors : [];
  const annotationIsolation = Array.isArray(opts.annotationIsolation) ? opts.annotationIsolation : [];

  const checks = [];
  checks.push({
    id: 'started-demo', ok: demoRunningSamples > 0,
    detail: `demo+running 采样 ${demoRunningSamples}/${n}`,
  });
  checks.push({
    id: 'run-ratio', ok: n > 0 && runningRatio >= passRatio,
    detail: `running 占比 ${runningRatio}（阈值 ${passRatio}，采样 ${runningSamples}/${n}）`,
  });
  checks.push({
    id: 'demo-mode', ok: demoRunningSamples > 0 && nonDemoRunning === 0,
    detail: `running 时 mode!==demo 的采样 ${nonDemoRunning} 个`,
  });
  checks.push({
    id: 'resets-completed', ok: resetsObserved >= expectedManualResets,
    detail: `观察到 resetCount 增量 ${resetsObserved}（期望≥${expectedManualResets}），初始 ${initialResets} → 最终 ${finalResets}`,
  });
  checks.push({
    id: 'reset-recovery', ok: resetCounts.length === 0 || recoveredResetCycles >= resetCounts.length,
    detail: `重置周期恢复 ${recoveredResetCycles}/${resetCounts.length}`,
  });
  checks.push({
    id: 'annotations-isolated', ok: manualResetsDone === 0 || (annotationIsolation.length === manualResetsDone && annotationIsolation.every((x) => x.cleared === true)),
    detail: `清零前标注探针清除 ${annotationIsolation.filter((x) => x.cleared === true).length}/${manualResetsDone}`,
  });
  checks.push({
    id: 'no-uncaught-exceptions', ok: exceptions.length === 0,
    detail: `页面未捕获异常 ${exceptions.length} 条${exceptions.length ? `：${exceptions.slice(0, 2).join(' | ')}` : ''}`,
  });
  checks.push({
    id: 'no-console-errors', ok: consoleErrors.length === 0,
    detail: `console.error ${consoleErrors.length} 条${consoleErrors.length ? `：${consoleErrors.slice(0, 2).join(' | ')}` : ''}`,
  });
  const failedChecks = checks.filter((c) => !c.ok).map((c) => c.id);
  const last = rows[n - 1] || null;
  return {
    checks,
    summary: {
      samples: n,
      plannedSeconds: Number(opts.plannedSeconds) || null,
      durationSec: n ? round(Number(last.elapsedSec) || 0, 2) : 0,
      runningSamples,
      runningRatio,
      demoRunningSamples,
      demoRunningRatio,
      nonDemoRunningSamples: nonDemoRunning,
      recoveringSamples,
      attractSamples,
      maxEvents,
      initialResets,
      finalResets,
      resetsObserved,
      manualResetsExpected: expectedManualResets,
      manualResetsDone,
      resetCyclesSeen: resetCounts.length,
      recoveredResetCycles,
      annotationIsolationProbes: annotationIsolation.length,
      annotationIsolationPassed: manualResetsDone === 0 || (annotationIsolation.length === manualResetsDone && annotationIsolation.every((x) => x.cleared === true)),
      errorLogMax,
      maxHeapMB,
      firstHeapMB,
      lastHeapMB,
      heapGrowthPct,
      exceptionCount: exceptions.length,
      consoleErrorCount: consoleErrors.length,
      passRatio,
      pass: failedChecks.length === 0,
      failedChecks,
    },
  };
}

function normalizeBase(baseUrl) {
  const s = String(baseUrl || KIOSK_SOAK_DEFAULTS.baseUrl).trim();
  return s.endsWith('/') ? s : `${s}/`;
}

/** 组装展台巡检 URL（所有参数走 URL 规则；resetSec≥30、idleSec 0 或 ≥20、attractSec≥0） */
export function buildKioskSoakUrl(opts = {}) {
  const base = normalizeBase(opts.baseUrl);
  const q = new URLSearchParams();
  q.set('kiosk', '1');
  q.set('accept', '1');
  q.set('debug', '1');
  q.set('resetSec', String(Math.max(30, Number(opts.resetSec) || KIOSK_SOAK_DEFAULTS.resetSec)));
  q.set('idleSec', String(Number(opts.idleSec) > 0 ? Math.max(20, Number(opts.idleSec)) : 0));
  q.set('attractSec', String(Math.max(0, Number.isFinite(Number(opts.attractSec)) ? Number(opts.attractSec) : KIOSK_SOAK_DEFAULTS.attractSec)));
  return `${base}index.html?${q.toString()}`;
}

const SNAPSHOT_EXPR = `(() => {
  const s = window.__MX || {};
  const k = window.__MX_KIOSK || null;
  const attract = document.querySelector('#kioskAttract');
  const mem = (typeof performance !== 'undefined' && performance.memory) ? performance.memory : null;
  return {
    running: s.running === true,
    mode: s.mode || null,
    events: Array.isArray(s.events) ? s.events.length : 0,
    resetCount: k && k.state ? (Number(k.state.resetCount) || 0) : 0,
    recovering: !!(k && k.state && k.state.recovering),
    attractVisible: !!(attract && !attract.hidden),
    annotations: s.annotations ? Object.keys(s.annotations).length : 0,
    errorLog: Array.isArray(s.errorLog) ? s.errorLog.length : 0,
    errorLogLastCodes: Array.isArray(s.errorLog) ? s.errorLog.slice(-3).map((e) => e && e.code).filter(Boolean) : [],
    heapMB: mem && Number.isFinite(mem.usedJSHeapSize) ? Number((mem.usedJSHeapSize / 1048576).toFixed(2)) : null,
  };
})()`;

/**
 * 运行展台短时巡检（需要本机 http://localhost:8765 已启动，且已安装 Edge/Chrome）。
 * @param {object} [opts] 见 KIOSK_SOAK_DEFAULTS；另可传 resetEverySec（>0 时按此周期主动触发清零并验证标注探针清除）
 */
export async function runKioskSoak(opts = {}) {
  const cfg = {
    baseUrl: normalizeBase(opts.baseUrl),
    seconds: Math.min(KIOSK_SOAK_DEFAULTS.maxSeconds, Math.max(1, Number(opts.seconds) || KIOSK_SOAK_DEFAULTS.seconds)),
    sampleSec: Math.max(0.5, Number(opts.sampleSec) || KIOSK_SOAK_DEFAULTS.sampleSec),
    resetEverySec: Math.max(0, Number(opts.resetEverySec) || 0),
    resetSec: Math.max(30, Number(opts.resetSec) || KIOSK_SOAK_DEFAULTS.resetSec),
    idleSec: Number(opts.idleSec) > 0 ? Math.max(20, Number(opts.idleSec)) : 0,
    attractSec: Math.max(0, Number.isFinite(Number(opts.attractSec)) ? Number(opts.attractSec) : KIOSK_SOAK_DEFAULTS.attractSec),
    passRatio: Number.isFinite(Number(opts.passRatio)) && Number(opts.passRatio) > 0 && Number(opts.passRatio) <= 1 ? Number(opts.passRatio) : KIOSK_SOAK_DEFAULTS.passRatio,
  };
  const url = buildKioskSoakUrl(cfg);
  try {
    const head = await fetch(cfg.baseUrl, { signal: AbortSignal.timeout(2500) });
    if (!head) throw new Error('no response');
  } catch {
    throw new Error(`无法连接 ${cfg.baseUrl}：请先启动本地服务（node server.js 8765）后再运行展台巡检`);
  }
  const browser = await launchBrowser({ prefix: 'microx-soak', args: ['--enable-precise-memory-info'], timeoutMs: 30000 });
  const { send, evaluate, waitFor, exceptions, consoleErrors, close } = browser;
  const samples = [];
  const annotationIsolation = [];
  let manualResetsDone = 0;
  let finalSnapshot = null;
  const startedAt = Date.now();
  try {
    await send('Page.navigate', { url });
    const ready = await waitFor(`!!window.__MX && !!window.__MX_KIOSK && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 25000, 150);
    if (!ready) {
      let diag = null;
      try { diag = await evaluate(SNAPSHOT_EXPR); } catch {}
      throw new Error(`展台模式未在 25s 内进入 demo 运行态：${JSON.stringify(diag)}`);
    }
    const startedWall = Date.now();
    let nextResetAt = cfg.resetEverySec > 0 ? cfg.resetEverySec : Infinity;
    let nextSampleAt = 0;
    const deadline = startedWall + cfg.seconds * 1000;
    const pushSample = async () => {
      const snap = await evaluate(SNAPSHOT_EXPR);
      const elapsedSec = round((Date.now() - startedWall) / 1000, 2);
      samples.push({ elapsedSec, ...snap });
      return snap;
    };
    await pushSample();
    nextSampleAt = cfg.sampleSec;
    while (Date.now() < deadline) {
      const elapsed = (Date.now() - startedWall) / 1000;
      if (elapsed >= nextResetAt && cfg.seconds - elapsed >= 1.2) {
        // 清零前注入临时标注探针，调用 kioskReset({attractSec:0})，等待重新进入 demo 且探针被清除
        const beforeReset = await evaluate(`(() => {
          const s = window.__MX;
          const before = Number(window.__MX_KIOSK.state.resetCount) || 0;
          s.annotations = Object.assign({}, s.annotations || {}, { __soak_probe: { label: 'true', note: 'soak-probe' } });
          window.__MX_KIOSK.reset({ attractSec: 0 });
          return { beforeResetCount: before, afterResetCount: Number(window.__MX_KIOSK.state.resetCount) || 0 };
        })()`);
        manualResetsDone += 1;
        const recovered = await evaluate(`new Promise((resolve) => {
          const t0 = Date.now();
          const tick = () => {
            const s = window.__MX || {};
            const k = window.__MX_KIOSK;
            const cleared = Object.keys(s.annotations || {}).length === 0;
            const running = s.mode === 'demo' && s.running === true;
            if ((running && cleared) || Date.now() - t0 > 4000) {
              resolve({ cleared, running, resetCount: k?.state?.resetCount ?? 0, mode: s.mode || null, elapsedMs: Date.now() - t0 });
              return;
            }
            setTimeout(tick, 80);
          };
          tick();
        })`);
        annotationIsolation.push({ cleared: recovered.cleared === true, recoveredRunning: recovered.running === true, beforeResetCount: beforeReset.beforeResetCount, afterResetCount: beforeReset.afterResetCount, resetCount: recovered.resetCount, elapsedMs: recovered.elapsedMs });
        // 主动清零后重新计时段采样
        await pushSample();
        nextResetAt += cfg.resetEverySec;
        continue;
      }
      if (elapsed >= nextSampleAt) {
        await pushSample();
        nextSampleAt += cfg.sampleSec;
      }
      await sleep(Math.min(200, Math.max(50, Math.floor(cfg.sampleSec * 1000 / 4))));
    }
    // 结束前补一次最终状态（记录最终 resetCount/errorLog/heap）
    await sleep(Math.min(800, cfg.sampleSec * 1000));
    finalSnapshot = await evaluate(SNAPSHOT_EXPR);
    samples.push({ elapsedSec: round((Date.now() - startedWall) / 1000, 2), ...finalSnapshot });
  } finally {
    try { close(); } catch {}
  }
  const evalOpts = {
    expectedManualResets: manualResetsDone,
    manualResetsDone,
    passRatio: cfg.passRatio,
    plannedSeconds: cfg.seconds,
    exceptions: [...exceptions],
    consoleErrors: [...consoleErrors],
    annotationIsolation,
  };
  const { checks, summary } = evaluateSoakSamples(samples, evalOpts);
  const actualSeconds = round((Date.now() - startedAt) / 1000, 2);
  return {
    schema: 'microx-kiosk-soak',
    version: 1,
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    tool: 'scripts/soak_kiosk.mjs',
    config: { ...cfg, url, actualSeconds, expectedManualResets: manualResetsDone },
    summary,
    checks,
    passed: summary.pass === true,
    samples,
    annotationIsolation,
    exceptions: evalOpts.exceptions,
    consoleErrors: evalOpts.consoleErrors,
    noSiteValidationClaim: true,
    caveat: '本巡检仅用无头浏览器 + 合成演示信号验证短时展台循环（吸引屏→演示→清零→恢复、访客隔离、无未捕获异常/控制台错误）；不替代真实展台 10 分钟/24 小时现场长稳验证、真实摄像头、断网离线启动与休眠/全屏/大屏检查；内存/FPS 仅作记录，不代表长期趋势（EXT-H-06 / ACC-02）。',
  };
}
