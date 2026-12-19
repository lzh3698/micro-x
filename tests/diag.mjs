/**
 * tests/diag.mjs — 定位用：附着后导航，逐秒观察状态变化。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const URL = 'http://localhost:8765/index.html?accept=1&demo=1&diag=1';
const { send, waitFor, exceptions, close } = await launchBrowser({ prefix: 'microx-diag' });

await send('Page.navigate', { url: URL });
await waitFor(`!!window.__MX_API && window.__MX_API.now() > 0.2`, Boolean, 15000, 150);
await sleep(400);

const probe = `(() => {
  const q = (s) => document.querySelector(s);
  const s = window.__MX || {};
  return {
    status: q('#statusText')?.textContent?.trim() || '',
    time: q('#mTime')?.textContent?.trim() || '',
    events: q('#eventCount')?.textContent?.trim() || '',
    mode: s.mode, running: s.running, paused: s.paused,
    hasDemo: !!s.demoSource, sessionT: window.__MX_API ? window.__MX_API.now() : null,
    perf: Math.round(performance.now()),
    frames: s.frameCount, statEvents: s.stats?.events,
  };
})()`;

const samples = [];
for (let i = 0; i < 8; i++) {
  const r = await send('Runtime.evaluate', { expression: probe, returnByValue: true });
  samples.push(r.result.value);
  console.log(i + 's', JSON.stringify(r.result.value));
  await sleep(1000);
}

const log = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__MX_STATUS || [])', returnByValue: true });
console.log('\nSTATUS LOG:', log.result.value);
console.log('\nEXCEPTIONS:', exceptions.length ? exceptions.join('\n') : 'none');

// TEST-07：诊断脚本同样给出明确断言，退出码可用于 CI
const last = samples[samples.length - 1] || {};
const first = samples[0] || {};
const checks = [
  ['演示模式已启动', samples.some((s) => s.mode === 'demo' && s.running === true), JSON.stringify({ mode: last.mode, running: last.running })],
  ['会话计时持续推进', samples.filter((s) => typeof s.sessionT === 'number').every((s, i, a) => i === 0 || s.sessionT >= a[i - 1].sessionT - 0.05) && (last.sessionT || 0) > (first.sessionT || 0), `${first.sessionT} -> ${last.sessionT}`],
  ['帧计数持续增长', (last.frames || 0) > (first.frames || 0), `${first.frames} -> ${last.frames}`],
  ['事件链路产生事件', (last.statEvents || 0) >= 1, String(last.statEvents)],
  ['状态日志记录 demo 状态', String(log.result.value).includes('"kind":"demo"'), String(log.result.value).slice(0, 160)],
  ['无未捕获异常', exceptions.length === 0, exceptions.join(' | ')],
];
let pass = 0;
console.log('\n===== 诊断检查项 =====');
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ok ? '' : '→ ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);

close();
process.exit(pass === checks.length ? 0 : 1);
