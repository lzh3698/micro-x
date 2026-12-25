/**
 * tests/cdp.mjs — 浏览器自动化共享脚手架（TEST-09）
 *
 * 统一处理：浏览器路径探测（MICROX_EDGE / EDGE / BROWSER 环境变量 + 常见安装路径）、
 * 动态空闲调试端口（TEST-04，避免 9333–9338 固定端口冲突）、Node 版本/WebSocket 检查（TEST-02）、
 * CDP attach、evaluate、异常/console.error 收集、条件轮询 waitFor（TEST-05）与清理。
 * 仍不引入任何 npm 依赖，仅使用 Node.js 22+ 内置模块与全局 WebSocket。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser() {
  const env = process.env.MICROX_EDGE || process.env.EDGE || process.env.BROWSER;
  if (env) {
    if (!existsSync(env)) throw new Error(`环境变量指定的浏览器不存在：${env}`);
    return env;
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft\\Edge\\Application\\msedge.exe') : '',
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe') : '',
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  const hit = candidates.filter(Boolean).find((p) => existsSync(p));
  if (!hit) {
    throw new Error('找不到 Microsoft Edge / Google Chrome。请安装其中之一，或设置环境变量 MICROX_EDGE 指向浏览器可执行文件。');
  }
  return hit;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

/**
 * 启动无头浏览器并 attach 到页面，返回 CDP 工具集。
 * @param {{url?:string, args?:string[], windowSize?:string, prefix?:string, timeoutMs?:number}} [opts]
 */
export async function launchBrowser(opts = {}) {
  if (typeof WebSocket === 'undefined') {
    throw new Error(`当前 Node.js ${process.version} 不支持内置 WebSocket；运行浏览器测试需要 Node.js 22 或更高版本。`);
  }
  const { url = 'about:blank', args = [], windowSize = '1440,1000', prefix = 'microx', timeoutMs = 30000 } = opts;
  // 自动化测试环境直接注入 accept=1，等效于用户在同意弹窗点击“我已知晓并同意”
  let pageUrl = url;
  if (pageUrl.startsWith('http') && pageUrl.includes('/index.html') && !/[?&]accept=/.test(pageUrl)) {
    pageUrl += (pageUrl.includes('?') ? '&' : '?') + 'accept=1';
  }
  const browser = findBrowser();
  const port = await freePort();
  const profile = mkdtempSync(path.join(tmpdir(), `${prefix}-`));
  const edge = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${windowSize}`,
    ...args,
    pageUrl,
  ], { stdio: 'ignore' });

  let ws = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try { ws?.close(); } catch {}
    // Windows 下只结束启动器会残留 crashpad/renderer/GPU 子进程（累积后拖慢后续测试），
    // 因此在启动器仍存活时用 taskkill /T /F 终止整棵进程树，再清理临时用户目录。
    if (process.platform === 'win32' && edge.pid) {
      try { spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch {}
    }
    try { edge.kill(); } catch {}
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  process.on('exit', close);

  // 等待 DevTools 调试端口与页面 target 就绪
  const deadline = Date.now() + timeoutMs;
  let target = null;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      target = pages.find((t) => t.url.includes('index.html')) || pages[0] || null;
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) {
    close();
    throw new Error(`无法连接浏览器调试端口（${port}）：${browser}`);
  }

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('连接浏览器调试 WebSocket 失败')), { once: true });
  });

  let msgId = 0;
  const pending = new Map();
  const exceptions = [];
  const consoleErrors = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      exceptions.push(`${d.text} ${d.exception?.description || ''}`.trim());
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
    }
  });

  const send = (method, params = {}) => {
    const id = ++msgId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(`eval error: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r.result?.value;
  };

  /** 轮询条件直到 predicate(value) 为真或超时；返回最后一次值（超时返回 null 可选） */
  const waitFor = async (expression, predicate = Boolean, waitMs = 15000, intervalMs = 150) => {
    const end = Date.now() + waitMs;
    let last;
    while (Date.now() < end) {
      try { last = await evaluate(expression); } catch { last = undefined; }
      if (predicate(last)) return last;
      await sleep(intervalMs);
    }
    return undefined;
  };

  await send('Runtime.enable');
  await send('Page.enable');

  return { browser, port, send, evaluate, waitFor, exceptions, consoleErrors, close, ws, edge };
}
