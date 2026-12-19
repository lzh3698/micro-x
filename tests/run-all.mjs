/**
 * tests/run-all.mjs — 一键运行全部自动化测试
 *
 * 用法：node tests/run-all.mjs（或 npm run test:browser）
 * - 先跑纯算法自检 tests/selftest.mjs（不需要服务器/浏览器）
 * - 若 http://localhost:8765/ 未启动，则自动在本进程内拉起 server.js 并在结束时关闭（TEST-03）
 * - 依次运行 diag / e2e / camera / regress / calibration，任一失败则退出码为 1
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'http://localhost:8765/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function serverUp() {
  try {
    const r = await fetch(BASE, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

function runNode(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tests', file)], { cwd: ROOT, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

let server = null;
const summary = [];
try {
  const schemaCode = await runNode('schema_selftest.mjs');
  summary.push(['schema_selftest.mjs', schemaCode]);
  const selfCode = await runNode('selftest.mjs');
  summary.push(['selftest.mjs', selfCode]);
  const goldenCode = await runNode('golden.mjs');
  summary.push(['golden.mjs', goldenCode]);
  const propCode = await runNode('property.mjs');
  summary.push(['property.mjs', propCode]);

  if (!(await serverUp())) {
    console.log('\n[run-all] 本地服务器未运行，自动启动 server.js 8765 …');
    server = spawn(process.execPath, [path.join(ROOT, 'server.js'), '8765'], { cwd: ROOT, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      if (await serverUp()) { up = true; break; }
    }
    if (!up) throw new Error('自动启动 server.js 失败（端口 8765 可能被占用）');
  }

  for (const file of ['diag.mjs', 'e2e.mjs', 'a11y.mjs', 'camera.mjs', 'regress.mjs', 'calibration.mjs']) {
    console.log(`\n========== ${file} ==========`);
    const code = await runNode(file);
    summary.push([file, code]);
  }
} catch (err) {
  console.error('[run-all] 错误：', err?.message || err);
  summary.push(['runner', 1]);
} finally {
  if (server) {
    try { server.kill(); } catch {}
  }
}

console.log('\n========== 汇总 ==========');
let failed = 0;
for (const [name, code] of summary) {
  console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${name}`);
  if (code !== 0) failed += 1;
}
console.log(`\n${summary.length - failed}/${summary.length} 个测试脚本通过`);
process.exit(failed ? 1 : 0);
