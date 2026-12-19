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
  './assets/css/app.css',
  './assets/js/main.js',
  './assets/js/au.js',
  './assets/js/charts.js',
  './assets/js/config.js',
  './assets/js/core-worker.js',
  './assets/js/core-worker-client.js',
  './assets/js/i18n.js',
  './assets/js/demo.js',
  './assets/js/detector.js',
  './assets/js/face-engine.js',
  './assets/js/psych.js',
  './assets/js/raw-store.js',
  './assets/js/storage.js',
  './assets/js/temporal.js',
  './assets/js/plugins.js',
  './assets/js/report.js',
  './assets/js/schema.js',
  './assets/js/state.js',
  './assets/js/version.js',
  './vendor/tasks-vision/vision_bundle.js',
  './vendor/tasks-vision/wasm/vision_wasm_internal.js',
  './vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
  './vendor/tasks-vision/wasm/vision_wasm_nosimd_internal.js',
  './vendor/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm',
  './models/face_landmarker.task',
  './models/model-manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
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
