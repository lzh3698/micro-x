/**
 * tests/render.mjs — EXT-D-02：推理后端切换/回退（?delegate=）与 OffscreenCanvas Worker 图表渲染（?render=worker）
 *
 * 验证：
 *  - 假摄像头启动实时会话（加载 FaceEngine）：?delegate=cpu 直接 CPU（不标记回退、不产生 MX-E005），
 *    记录 WebGPU 能力探测字段；JSON 导出 meta.model/meta.rendering 完整且 schema 自检通过；
 *  - ?delegate=gpu：请求 GPU；若环境无 GPU 则回退 CPU 并标记 delegateFallback + MX-E005（有 GPU 时应为 GPU 且无回退）；
 *  - 演示模式 ?render=worker&delegate=bogus：未知 delegate 归一化为 auto；雷达图/曲线与合成演示人脸在 Worker 的
 *    OffscreenCanvas 上绘制（chartStats / layerStats 绘制次数增长且采样墨量 > 0），JSON 导出 meta.rendering（含 layers）与 schema 自检通过；
 *  - 实时模式 ?render=worker：叠加层 #overlay 在 Worker OffscreenCanvas 上绘制（overlayDraws/overlayInk 增长、主线程无 2D 上下文）；
 *  - OffscreenCanvas 不可用（注入脚本禁用 transferControlToOffscreen）时图表与叠加层/演示人脸均优雅回退主线程 Canvas 2D（画布有像素）。
 *
 * 用法：node tests/render.mjs（需先启动 server.js 8765 或由 tests/run-all.mjs 自动拉起）
 */
import { launchBrowser } from './cdp.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({
  prefix: 'microx-render',
  windowSize: '1280,860',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const BASE = 'http://localhost:8765/index.html';

// 实时模式（假摄像头）启动：等待模型加载完成可点击，再点击启动并等待 engine + live running
async function startLive(url) {
  await send('Page.navigate', { url });
  const ready = await waitFor(`!!window.__MX_API && !!document.querySelector('#btnStart') && !document.querySelector('#btnStart').disabled`, Boolean, 25000, 150);
  if (!ready) throw new Error('模型未在超时内加载完成，无法启动实时会话');
  await evaluate(`document.querySelector('#btnStart').click()`);
  const live = await waitFor(`!!window.__MX && window.__MX.mode === 'live' && window.__MX.running === true && !!window.__MX.engine`, Boolean, 30000, 150);
  if (!live) throw new Error(`实时会话未在超时内启动（engineError=${await evaluate(`String(window.__MX?.engineError || '')`)}）`);
}

const waitDemo = () => waitFor(
  `!!window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`,
  Boolean, 15000, 150,
);

// 拦截 Blob 下载并读取 JSON 文本
const captureJSON = () => evaluate(`(async () => {
  const captured = [];
  const origCreate = URL.createObjectURL.bind(URL);
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('#btnReport').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#reportBody [data-export="json"]').click();
    await new Promise((r) => setTimeout(r, 200));
  } finally {
    URL.createObjectURL = origCreate;
    HTMLAnchorElement.prototype.click = origClick;
  }
  const text = captured[0] ? await captured[0].text() : '';
  let json = null;
  try { json = JSON.parse(text || ''); } catch {}
  return json ? { rendering: json.meta && json.meta.rendering, model: json.meta && json.meta.model, selfCheck: json.meta && json.meta.exportSelfCheck } : null;
})()`);

try {
  // ---------- 1) ?delegate=cpu：强制 CPU，不标记回退；导出 meta.model / meta.rendering ----------
  await startLive(`${BASE}?accept=1&delegate=cpu&render=main`);
  const cpu = await evaluate(`(() => {
    const s = window.__MX, e = s.engine;
    return {
      delegate: e.delegate, requested: e.delegateRequested, fallback: e.delegateFallback, forcedCpu: e.delegateForcedCpu,
      attempts: e.delegateAttempts, webgpu: e.webgpu,
      errorCodes: (s.errorLog || []).map((x) => x.code),
      chartReq: s.chartRenderRequested, charts: s.chartRendering, chartFallback: s.chartRenderFallback,
      layerReq: s.layerRenderRequested, layers: s.layerRendering, layerFallback: s.layerRenderFallback,
      integrity: e.modelIntegrity,
    };
  })()`);
  check('?delegate=cpu 直接使用 CPU：requested=cpu、forcedCpu、不标记回退、无 MX-E005',
    cpu.delegate === 'CPU' && cpu.requested === 'cpu' && cpu.fallback === false && cpu.forcedCpu === true
    && Array.isArray(cpu.attempts) && cpu.attempts.join(',') === 'CPU' && !cpu.errorCodes.includes('MX-E005'),
    JSON.stringify(cpu));
  check('引擎记录 WebGPU 能力探测结果（supported/adapterAvailable/note）',
    cpu.webgpu && typeof cpu.webgpu === 'object' && typeof cpu.webgpu.supported === 'boolean'
    && typeof cpu.webgpu.adapterAvailable === 'boolean' && typeof cpu.webgpu.note === 'string' && cpu.webgpu.note.length > 0,
    JSON.stringify(cpu.webgpu));
  check('默认图表渲染路径为主线程（?render=main）：chartRendering=main、无回退',
    cpu.chartReq === 'main' && cpu.charts === 'main' && cpu.chartFallback === null,
    JSON.stringify({ chartReq: cpu.chartReq, charts: cpu.charts, chartFallback: cpu.chartFallback }));
  check('默认叠加层/演示人脸渲染路径为主线程（?render=main）：layerRendering=main、无回退',
    cpu.layerReq === 'main' && cpu.layers === 'main' && cpu.layerFallback === null,
    JSON.stringify({ layerReq: cpu.layerReq, layers: cpu.layers, layerFallback: cpu.layerFallback }));
  const expCpu = await captureJSON();
  check('JSON 导出记录 meta.model（delegateRequested=cpu / 无回退 / WebGPU 探测）与 meta.rendering=main，schema 自检通过',
    !!expCpu && expCpu.selfCheck && expCpu.selfCheck.ok === true
    && expCpu.model && expCpu.model.delegateRequested === 'cpu' && expCpu.model.delegateFallback === false
    && expCpu.model.delegateForcedCpu === true && expCpu.model.webgpu && typeof expCpu.model.webgpu.supported === 'boolean'
    && expCpu.rendering && expCpu.rendering.requested === 'main' && expCpu.rendering.charts === 'main'
    && expCpu.rendering.workerFailed === false && expCpu.rendering.fallback === null
    && expCpu.rendering.layers && expCpu.rendering.layers.requested === 'main'
    && expCpu.rendering.layers.rendering === 'main' && expCpu.rendering.layers.fallback === null
    && expCpu.rendering.layers.workerFailed === false,
    JSON.stringify(expCpu));
  await evaluate(`window.__MX_API.stopSession()`);

  // ---------- 2) ?delegate=gpu：请求 GPU；无 GPU 环境回退 CPU 并标记 ----------
  await startLive(`${BASE}?accept=1&delegate=gpu&render=main`);
  const gpu = await evaluate(`(() => {
    const s = window.__MX, e = s.engine;
    return {
      delegate: e.delegate, requested: e.delegateRequested, fallback: e.delegateFallback, forcedCpu: e.delegateForcedCpu,
      attempts: e.delegateAttempts, errorCodes: (s.errorLog || []).map((x) => x.code), running: s.running, frames: s.frameCount,
    };
  })()`);
  const gpuOutcomeOk = gpu.requested === 'gpu' && gpu.forcedCpu === false && gpu.attempts.join(',') === 'GPU,CPU'
    && (gpu.delegate === 'GPU'
      ? (gpu.fallback === false && !gpu.errorCodes.includes('MX-E005'))
      : (gpu.delegate === 'CPU' && gpu.fallback === true && gpu.errorCodes.includes('MX-E005')));
  check('?delegate=gpu 请求 GPU：成功则 delegate=GPU 无回退；不可用时回退 CPU 且标记 fallback + MX-E005，实时仍运行',
    gpuOutcomeOk && gpu.running === true,
    JSON.stringify(gpu));
  await evaluate(`window.__MX_API.stopSession()`);

  // ---------- 3) 演示模式 ?render=worker&delegate=bogus：Worker OffscreenCanvas 图表绘制 + 导出元数据 ----------
  await send('Page.navigate', { url: `${BASE}?accept=1&demo=1&render=worker&delegate=bogus` });
  await waitDemo();
  const workerStats = await waitFor(
    `(() => { const s = window.__MX; const st = s.chartStats; const ls = s.layerStats; return !!(st && st.radarDraws >= 8 && st.curveDraws >= 8 && st.radarInk > 0 && st.curveInk > 0 && s.layerRendering === 'worker' && ls && ls.demoDraws >= 8 && ls.demoInk > 0); })()`,
    Boolean, 12000, 200,
  );
  const worker = await evaluate(`(() => {
    const s = window.__MX;
    return {
      chartReq: s.chartRenderRequested, charts: s.chartRendering, chartFallback: s.chartRenderFallback,
      failed: s.chartRenderFailed, error: s.chartRenderError, stats: s.chartStats,
      layer: { req: s.layerRenderRequested, rendering: s.layerRendering, fallback: s.layerRenderFallback, failed: s.layerRenderFailed, error: s.layerRenderError, stats: s.layerStats },
      demoTransferred: (() => { try { return !document.querySelector('#demoFace').getContext('2d'); } catch (e) { return true; } })(),
      running: s.running, events: s.events.length,
    };
  })()`);
  check('?render=worker 在 OffscreenCanvas Worker 绘制雷达图/曲线：绘制次数增长、非空白墨量 > 0、无 Worker 错误',
    workerStats === true && worker.chartReq === 'worker' && worker.charts === 'worker' && worker.chartFallback === null
    && worker.failed === false && worker.error === null
    && worker.stats && worker.stats.radarDraws >= 8 && worker.stats.curveDraws >= 8
    && worker.stats.radarInk > 0 && worker.stats.curveInk > 0
    && worker.stats.radarW >= 120 && worker.stats.curveW >= 120 && worker.running === true,
    JSON.stringify({ workerStats, worker }));
  check('?render=worker 在 OffscreenCanvas Worker 绘制合成演示人脸：demoDraws 增长、墨量 > 0、画布已移交（主线程无 2D 上下文）',
    workerStats === true && worker.layer && worker.layer.req === 'worker' && worker.layer.rendering === 'worker'
    && worker.layer.fallback === null && worker.layer.failed === false && worker.layer.error === null
    && worker.layer.stats && worker.layer.stats.demoDraws >= 8 && worker.layer.stats.demoInk > 0
    && worker.layer.stats.demoW >= 120 && worker.layer.stats.demoH >= 100
    && worker.demoTransferred === true,
    JSON.stringify({ workerStats, layer: worker.layer, demoTransferred: worker.demoTransferred }));

  const expWorker = await captureJSON();
  check('JSON 导出记录 meta.rendering（worker 图表+叠加层统计/无失败/无回退）且 schema 自检通过',
    !!expWorker && expWorker.selfCheck && expWorker.selfCheck.ok === true
    && expWorker.rendering && expWorker.rendering.requested === 'worker' && expWorker.rendering.charts === 'worker'
    && expWorker.rendering.workerFailed === false && expWorker.rendering.fallback === null
    && expWorker.rendering.stats && expWorker.rendering.stats.radarDraws >= 8 && expWorker.rendering.stats.radarInk > 0
    && expWorker.rendering.stats.curveDraws >= 8 && expWorker.rendering.stats.curveInk > 0
    && expWorker.rendering.layers && expWorker.rendering.layers.requested === 'worker'
    && expWorker.rendering.layers.rendering === 'worker' && expWorker.rendering.layers.fallback === null
    && expWorker.rendering.layers.workerFailed === false
    && expWorker.rendering.layers.stats && expWorker.rendering.layers.stats.demoDraws >= 8
    && expWorker.rendering.layers.stats.demoInk > 0,
    JSON.stringify(expWorker));

  // ---------- 4) 实时模式 ?render=worker：叠加层 #overlay 在 OffscreenCanvas Worker 绘制 ----------
  await startLive(`${BASE}?accept=1&render=worker&delegate=cpu`);
  const overlayStats = await waitFor(
    `(() => { const s = window.__MX; const ls = s.layerStats; return !!(s.layerRendering === 'worker' && ls && ls.overlayDraws >= 6 && ls.overlayInk > 0); })()`,
    Boolean, 15000, 200,
  );
  const liveLayer = await evaluate(`(() => {
    const s = window.__MX;
    return {
      req: s.layerRenderRequested, rendering: s.layerRendering, fallback: s.layerRenderFallback,
      failed: s.layerRenderFailed, error: s.layerRenderError, stats: s.layerStats,
      running: s.running, frames: s.frameCount,
      overlayTransferred: (() => { try { return !document.querySelector('#overlay').getContext('2d'); } catch (e) { return true; } })(),
    };
  })()`);
  check('?render=worker 在 OffscreenCanvas Worker 绘制实时叠加层：overlayDraws 增长、墨量 > 0、画布已移交（主线程无 2D 上下文）',
    overlayStats === true && liveLayer.req === 'worker' && liveLayer.rendering === 'worker' && liveLayer.fallback === null
    && liveLayer.failed === false && liveLayer.error === null && liveLayer.running === true
    && liveLayer.stats && liveLayer.stats.overlayDraws >= 6 && liveLayer.stats.overlayInk > 0
    && liveLayer.stats.overlayW >= 120 && liveLayer.stats.overlayH >= 100
    && liveLayer.overlayTransferred === true,
    JSON.stringify({ overlayStats, liveLayer }));
  const expLiveWorker = await captureJSON();
  check('JSON 导出记录实时叠加层 Worker 渲染（meta.rendering.layers.rendering=worker、overlayDraws/overlayInk）且 schema 自检通过',
    !!expLiveWorker && expLiveWorker.selfCheck && expLiveWorker.selfCheck.ok === true
    && expLiveWorker.rendering && expLiveWorker.rendering.layers
    && expLiveWorker.rendering.layers.requested === 'worker' && expLiveWorker.rendering.layers.rendering === 'worker'
    && expLiveWorker.rendering.layers.fallback === null && expLiveWorker.rendering.layers.workerFailed === false
    && expLiveWorker.rendering.layers.stats && expLiveWorker.rendering.layers.stats.overlayDraws >= 6
    && expLiveWorker.rendering.layers.stats.overlayInk > 0,
    JSON.stringify(expLiveWorker));
  await evaluate(`window.__MX_API.stopSession()`);

  // ---------- 5) OffscreenCanvas 不可用时回退主线程渲染 ----------
  const injected = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => { try { Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', { value: undefined, configurable: true }); } catch (e) {} })();`,
  });
  await send('Page.navigate', { url: `${BASE}?accept=1&demo=1&render=worker&delegate=cpu` });
  await waitDemo();
  await waitFor(`window.__MX.frameCount > 5`, Boolean, 8000, 150);
  const fallback = await evaluate(`(() => {
    const s = window.__MX;
    const c = document.querySelector('#radar');
    let ink = 0, w = 0, h = 0;
    try {
      w = c.width; h = c.height;
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < d.length; i += 32) ink += d[i];
    } catch (e) { ink = -1; }
    const c2 = document.querySelector('#curve');
    let ink2 = 0;
    try {
      const ctx2 = c2.getContext('2d');
      const d2 = ctx2.getImageData(0, 0, c2.width, c2.height).data;
      for (let i = 3; i < d2.length; i += 32) ink2 += d2[i];
    } catch (e) { ink2 = -1; }
    const df = document.querySelector('#demoFace');
    let dfInk = 0, dfW = 0, dfH = 0;
    try {
      dfW = df.width; dfH = df.height;
      const dctx = df.getContext('2d');
      const dd = dctx.getImageData(0, 0, dfW, dfH).data;
      for (let i = 3; i < dd.length; i += 32) dfInk += dd[i];
    } catch (e) { dfInk = -1; }
    return {
      chartReq: s.chartRenderRequested, charts: s.chartRendering, chartFallback: s.chartRenderFallback,
      failed: s.chartRenderFailed, radar: { w, h, ink }, curveInk: ink2,
      layerReq: s.layerRenderRequested, layers: s.layerRendering, layerFallback: s.layerRenderFallback,
      layerFailed: s.layerRenderFailed, demoFace: { w: dfW, h: dfH, ink: dfInk },
      stillTransferred: typeof HTMLCanvasElement.prototype.transferControlToOffscreen,
    };
  })()`);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier });
  check('OffscreenCanvas 不可用时优雅回退主线程 Canvas 2D：chartRendering=main、fallback=offscreen-unsupported、画布有绘制像素',
    fallback.chartReq === 'worker' && fallback.charts === 'main' && fallback.chartFallback === 'offscreen-unsupported'
    && fallback.failed === false && fallback.radar.ink > 0 && fallback.curveInk > 0 && fallback.radar.w >= 120,
    JSON.stringify(fallback));
  check('OffscreenCanvas 不可用时叠加层/演示人脸同样回退主线程：layerRendering=main、layerFallback=offscreen-unsupported、演示脸画布有像素',
    fallback.layerReq === 'worker' && fallback.layers === 'main' && fallback.layerFallback === 'offscreen-unsupported'
    && fallback.layerFailed === false && fallback.demoFace.ink > 0 && fallback.demoFace.w >= 120 && fallback.demoFace.h >= 100,
    JSON.stringify(fallback));

  // MediaPipe/TFLite 在 CPU 委托初始化时会以 console.error 输出一条 INFO 日志，不属于应用错误
  const consoleErrs = consoleErrors.filter((c) => !/^INFO: Created TensorFlow Lite XNNPACK delegate/.test(c));
  const ex = [...exceptions, ...consoleErrs.map((c) => `console.error: ${c}`)];
  check('无未捕获异常', exceptions.length === 0 && consoleErrs.length === 0, ex.join(' | '));
} catch (err) {
  check('渲染/后端回归执行无异常', false, String(err?.stack || err));
} finally {
  close();
}

console.log('\n===== 推理后端切换与 OffscreenCanvas 图表渲染回归（EXT-D-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
