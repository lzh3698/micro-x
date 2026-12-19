/**
 * server.js — 零依赖静态服务器（推荐启动方式）
 * 用法：node server.js [port]
 *
 * 摄像头（getUserMedia）只能在 http://localhost 或 HTTPS 下工作，
 * 所以请不要直接用 file:// 打开 index.html。
 *
 * 特性：ETag / Last-Modified 条件请求（304）、text 资源 gzip/br 压缩（带缓存）、
 *       HEAD 请求、流错误处理、路径穿越防护。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = __dirname;
const PORT = Number(process.argv[2]) || 8765;
// EXT-G-09：可选本地访问 token（设置环境变量 MICROX_TOKEN 后生效；默认关闭保持开箱即用）
const TOKEN = process.env.MICROX_TOKEN || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.task': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

// 仅压缩文本类资源；9MB 的 wasm 运行时压缩收益低且耗时，不做即时压缩
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);
// 编码缓存：path + mtime + size → { gzip, br }，文件变更后自动失效
const encodedCache = new Map();

function etagOf(stat) {
  return `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function pickEncoding(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return null;
}

function encodedBody(filePath, stat, ext, encoding) {
  const key = `${filePath}|${stat.mtimeMs}|${stat.size}`;
  let entry = encodedCache.get(key);
  if (!entry) {
    const raw = fs.readFileSync(filePath);
    entry = {
      gzip: zlib.gzipSync(raw, { level: 6 }),
      br: zlib.brotliCompressSync(raw, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
        },
      }),
    };
    // 简单容量上限，避免极端情况下缓存无限增长
    if (encodedCache.size > 64) encodedCache.clear();
    encodedCache.set(key, entry);
  }
  return entry[encoding] || null;
}

function notModified(req, etag, mtimeMs) {
  const inm = req.headers['if-none-match'];
  if (inm) {
    // 支持逗号分隔的多个 ETag 与弱校验前缀 W/
    return inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
  }
  const ims = req.headers['if-modified-since'];
  if (ims) {
    const since = Date.parse(ims);
    if (Number.isFinite(since)) return Math.floor(mtimeMs / 1000) * 1000 <= since;
  }
  return false;
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }).end('405 Method Not Allowed');
    return;
  }

  let urlPath;
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, 'http://localhost');
    urlPath = decodeURIComponent(parsedUrl.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad Request');
    return;
  }
  if (TOKEN) {
    const cookie = String(req.headers.cookie || '');
    const m = cookie.match(/(?:^|;\s*)microx_token=([^;]+)/);
    const have = m ? decodeURIComponent(m[1]) : '';
    if (have !== TOKEN) {
      if (parsedUrl.searchParams.get('token') === TOKEN) {
        // 首次带 token 访问：写入 HttpOnly + SameSite=Strict cookie 并重定向到无 token 的同一路径
        res.writeHead(302, {
          'Set-Cookie': `microx_token=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Strict`,
          'Location': parsedUrl.pathname,
          'Cache-Control': 'no-store',
        }).end();
        return;
      }
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('403 Forbidden：需要访问令牌（启动后访问 /?token=你的令牌）');
      return;
    }
  }
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const etag = etagOf(stat);
    const lastModified = stat.mtime.toUTCString();
    const isVersioned = urlPath.startsWith('/vendor/') || urlPath.startsWith('/models/');
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': isVersioned ? 'public, max-age=3600' : 'no-cache',
      'ETag': etag,
      'Last-Modified': lastModified,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    };

    if (notModified(req, etag, stat.mtimeMs)) {
      res.writeHead(304, headers).end();
      return;
    }

    let body = null;
    let encoding = null;
    if (COMPRESSIBLE.has(ext)) {
      headers['Vary'] = 'Accept-Encoding';
      encoding = pickEncoding(req);
      if (encoding) {
        try {
          body = encodedBody(filePath, stat, ext, encoding);
          if (body) headers['Content-Encoding'] = encoding;
        } catch (e) {
          // 压缩失败时自动回退为原始内容
          body = null;
          encoding = null;
          delete headers['Content-Encoding'];
        }
      }
    }

    if (body) {
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      if (method === 'HEAD') res.end();
      else res.end(body);
      return;
    }

    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      // stat 之后文件被删除/不可读：中止响应，避免进程抛错
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`\n  端口 ${PORT} 已被占用，请关闭占用程序或换端口：node server.js 8766\n`);
    process.exitCode = 1;
    return;
  }
  console.error('[MICRO-X] 服务器错误：', err);
  process.exitCode = 1;
});

const HOST = process.env.MICROX_HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log(`\n  MICRO-X 已启动：http://localhost:${PORT}/（监听 ${HOST}）\n  按 Ctrl+C 停止\n`);
});
