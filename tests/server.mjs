/**
 * tests/server.mjs — 服务端自动化回归（REV-09/10/11/12/34）
 *
 * 不依赖 Edge，直接用 Node http 请求临时 server.js 实例：
 *  - token 模式下畸形 Cookie 不会让进程崩溃（返回 403）
 *  - 首次带 token 访问 302 重定向保留其余查询参数
 *  - .md/.txt 以正确 Content-Type 下发并启用压缩协商
 *  - 受限部署拒绝 tests/scripts 等目录与点文件
 *
 * 用法：node tests/server.mjs
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 's3cret-token';
const port = await freePort();

function request(reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

const server = spawn(process.execPath, [path.join(ROOT, 'server.js'), String(port)], {
  cwd: ROOT,
  stdio: 'ignore',
  env: { ...process.env, MICROX_TOKEN: TOKEN, MICROX_HOST: '127.0.0.1' },
});

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });

try {
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await request('/index.html');
      if (r.status === 403) { up = true; break; }
    } catch {}
    await sleep(150);
  }
  if (!up) throw new Error('测试用 server.js 未能在预期时间内启动');

  // 1. 首次带 token：302 且保留 query
  const redirect = await request('/index.html?token=' + TOKEN + '&demo=1&debug=1');
  const setCookie = String(redirect.headers['set-cookie'] || '');
  check('REV-10 token 重定向保留其他查询参数',
    redirect.status === 302 && redirect.headers.location === '/index.html?demo=1&debug=1' && /microx_token=/.test(setCookie),
    `status=${redirect.status} location=${redirect.headers.location}`);

  // 2. 畸形 Cookie：403 且进程存活
  const malformed = await request('/docs/API.md', { headers: { Cookie: 'microx_token=%E0%A4%A' } });
  check('REV-09 畸形 Cookie 返回 403 而不崩溃', malformed.status === 403, `status=${malformed.status}`);

  const cookie = `microx_token=${encodeURIComponent(TOKEN)}`;
  const alive = await request('/', { headers: { Cookie: cookie } });
  check('REV-09 畸形 Cookie 之后服务器仍存活', alive.status === 200, `status=${alive.status}`);

  // 3. .md Content-Type + 可压缩
  const md = await request('/docs/API.md', { headers: { Cookie: cookie, 'Accept-Encoding': 'identity' } });
  check('REV-11 .md 以 text/markdown 下发',
    md.status === 200 && /^text\/markdown;\s*charset=utf-8/i.test(String(md.headers['content-type'] || '')) && md.body.length > 0,
    `status=${md.status} type=${md.headers['content-type']}`);

  const mdGzip = await request('/docs/API.md', { headers: { Cookie: cookie, 'Accept-Encoding': 'gzip' } });
  check('REV-11 .md 支持 gzip 压缩协商',
    mdGzip.status === 200 && mdGzip.headers['content-encoding'] === 'gzip' && String(mdGzip.headers.vary || '').includes('Accept-Encoding'),
    `encoding=${mdGzip.headers['content-encoding']} vary=${mdGzip.headers.vary}`);

  // 4. 受限部署目录/点文件拦截
  const blockedTests = await request('/tests/selftest.mjs', { headers: { Cookie: cookie } });
  const blockedScripts = await request('/scripts/make-deploy.mjs', { headers: { Cookie: cookie } });
  const blockedDot = await request('/.gitignore', { headers: { Cookie: cookie } });
  check('REV-12 受限部署拒绝 tests/scripts/点文件',
    blockedTests.status === 403 && blockedScripts.status === 403 && blockedDot.status === 403,
    `tests=${blockedTests.status} scripts=${blockedScripts.status} dot=${blockedDot.status}`);

  // 5. HEAD 正常
  const head = await request('/docs/API.md', { method: 'HEAD', headers: { Cookie: cookie, 'Accept-Encoding': 'identity' } });
  check('HEAD 请求返回头且无正文', head.status === 200 && head.body.length === 0, `status=${head.status} body=${head.body.length}`);

  // 6. 错误 token 返回 403
  const wrong = await request('/index.html?token=wrong');
  check('错误 token 返回 403', wrong.status === 403, `status=${wrong.status}`);
} catch (err) {
  check('测试执行无异常', false, String(err?.message || err));
} finally {
  try { server.kill(); } catch {}
}

console.log('\n===== 服务端回归 =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
