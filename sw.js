/**
 * sw.js — MICRO-X Service Worker（DEP-11）
 *
 * 策略：同源 GET 采用 network-first（在线始终拿到最新文件，离线/网络失败回退缓存），
 * 避免更新版本后浏览器长期使用旧 assets；仅成功的 200 响应会被缓存。
 * 修改关键资源时请同步递增 CACHE 版本号，旧缓存在 activate 阶段清理。
 */
const CACHE = 'microx-v1.0.0';
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './assets/css/app.css',
  './assets/js/main.js',
  './assets/js/au.js',
  './assets/js/asym.js',
  './assets/js/au-validation.js',
  './assets/js/annotation-agreement.js',
  './assets/js/subject-metrics.js',
  './assets/js/validation-stats.js',
  './assets/js/error-profile.js',
  './assets/js/consensus.js',
  './assets/js/annotation-truth.js',
  './assets/js/ood.js',
  './assets/js/conformal.js',
  './assets/js/multimodal.js',
  './assets/js/active-probe.js',
  './assets/js/individualize.js',
  './assets/js/latent-state.js',
  './assets/js/state-inference.js',
  './assets/js/eval-governance.js',
  './assets/js/information.js',
  './assets/js/fusion.js',
  './assets/js/inquiry.js',
  './assets/js/behavior-sim.js',
  './assets/js/avatar-audit.js',
  './assets/js/identifiability.js',
  './assets/js/acc02-readiness.js',
  './assets/js/calibration-drift.js',
  './assets/js/charts.js',
  './assets/js/config.js',
  './assets/js/core-worker.js',
  './assets/js/core-worker-client.js',
  './assets/js/i18n.js',
  './assets/js/demo.js',
  './assets/js/detector.js',
  './assets/js/emotion-model.js',
  './assets/js/emotion-validation.js',
  './assets/js/errors.js',
  './assets/js/fairness.js',
  './assets/js/face-engine.js',
  './assets/js/gating.js',
  './assets/js/gaze.js',
  './assets/js/geometry.js',
  './assets/js/psych.js',
  './assets/js/quality.js',
  './assets/js/subject.js',
  './assets/js/multiface.js',
  './assets/js/delegate.js',
  './assets/js/chart-worker-client.js',
  './assets/js/render-worker.js',
  './assets/js/demo-render.js',
  './assets/js/overlay-render.js',
  './assets/js/fairness-ui.js',
  './assets/js/layer-worker.js',
  './assets/js/layer-worker-client.js',
  './assets/js/raw-store.js',
  './assets/js/refine.js',
  './assets/js/reliability.js',
  './assets/js/storage.js',
  './assets/js/temporal.js',
  './assets/js/plugins.js',
  './assets/js/report.js',
  './assets/js/schema.js',
  './assets/js/spotting.js',
  './assets/js/state.js',
  './assets/js/version.js',
  './vendor/tasks-vision/vision_bundle.js',
  './vendor/tasks-vision/wasm/vision_wasm_internal.js',
  './vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
  './vendor/tasks-vision/wasm/vision_wasm_nosimd_internal.js',
  './vendor/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm',
  './models/face_landmarker.task',
  './models/model-manifest.json',
  './models/confidence-calibration.sample.json',
  './models/selective-calibration.sample.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // REV-25：逐个预缓存，单个文件缺失不会导致整次 SW 安装失败；其余资源仍按 network-first 缓存
    await Promise.allSettled(PRECACHE.map((url) => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const fallback = await caches.match('./index.html');
          if (fallback) return fallback;
        }
        return new Response('离线且无缓存', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }),
  );
});
