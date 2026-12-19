/**
 * tests/e2e.mjs — 端到端冒烟测试（真实时间）
 *
 * 启动无头 Edge，打开 ?demo=1，运行 10 秒后读取界面状态，
 * 验证：渲染循环、事件分组、判读文案、雷达/曲线画布、弹窗。
 *
 * 用法：node tests/e2e.mjs
 * 前提：本地服务器已在 8765 端口运行。
 */

import { launchBrowser, sleep } from './cdp.mjs';

const URL = 'http://localhost:8765/index.html?accept=1&demo=1&e2e=1';
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({
  url: URL, prefix: 'microx-e2e', args: ['--disable-dev-shm-usage'],
});

// 等待演示会话真实推进到 11.5s（覆盖 5.4s 与 9.9s 两个脚本化爆发），轮询条件而非固定 sleep
const sessionNow = await waitFor(
  `(() => (window.__MX_API ? window.__MX_API.now() : 0))()`,
  (now) => (now || 0) >= 11.5,
  45000,
  250,
);
if (!(sessionNow >= 11.5)) console.log('WARN: 等待演示会话达到 11.5s 超时，继续读取当前状态');

const expr = `(() => {
  const q = (s) => document.querySelector(s);
  const chips = [...document.querySelectorAll('.event-chip')];
  return {
    status: q('#statusText').textContent.trim(),
    time: q('#mTime').textContent.trim(),
    fps: q('#mFps').textContent.trim(),
    face: q('#mFace').textContent.trim(),
    inner: q('#innerEmo').textContent.trim(),
    intensity: q('#innerIntensity').textContent.trim(),
    events: q('#eventCount').textContent.trim(),
    hudLeak: q('#hudLeak').textContent.trim(),
    hudStress: q('#hudStress').textContent.trim(),
    hudCong: q('#hudCong').textContent.trim(),
    narrative: q('#narrative').textContent.replace(/\\s+/g, ' ').trim().slice(0, 160),
    auActive: [...document.querySelectorAll('.au-item')].filter((el) => parseFloat(el.querySelector('.au-val').textContent) > 0.05).length,
    chips: chips.slice(0, 4).map((c) => c.textContent.replace(/\\s+/g, ' ').trim()),
    radar: [q('#radar').width, q('#radar').height],
    curve: [q('#curve').width, q('#curve').height],
    demoVisible: !q('#demoFace').hidden,
    emptyHidden: q('#stageEmpty').classList.contains('hide'),
    boot: window.__MX_BOOT,
    statusLog: (window.__MX_STATUS || []).map((x) => x.text + '@' + x.t),
  };
})()`;

const data = await evaluate(expr);

// 点击第一个事件卡片，检查弹窗
await evaluate(`document.querySelector('.event-chip')?.click()`);
await waitFor(`document.querySelector('#eventDialog')?.open === true && !!document.querySelector('#eventDialog .ev-detail-title b')`, Boolean, 4000, 100);
const dialog = await evaluate(`(() => {
    const d = document.querySelector('#eventDialog');
    return {
      open: d.open,
      title: d.querySelector('.ev-detail-title b')?.textContent?.trim() || '',
      auBars: d.querySelectorAll('.detail-au').length,
      hasNarrative: (d.querySelector('.ev-narrative')?.textContent || '').length > 10,
      hasThumb: !!d.querySelector('.ev-thumb-lg'),
    };
  })()`);

// 关闭详情，打开报告
await evaluate(`(() => {
    document.querySelector('#eventDialog')?.close();
    document.querySelector('#btnReport')?.click();
  })()`);
await waitFor(`document.querySelector('#reportDialog')?.open === true && document.querySelectorAll('#reportBody .report-stat').length >= 4`, Boolean, 4000, 100);
const report = await evaluate(`(() => {
    const d = document.querySelector('#reportDialog');
    const body = document.querySelector('#reportBody');
    return {
      open: d.open,
      stats: [...body.querySelectorAll('.report-stat')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
      rows: body.querySelectorAll('.report-table tbody tr').length,
      exports: [...body.querySelectorAll('[data-export]')].map((b) => b.textContent.trim()),
      note: (body.querySelector('.report-note')?.textContent || '').length > 10,
    };
  })()`);

const checks = [
  ['演示状态', data.status.includes('演示'), data.status],
  ['会话计时推进', data.time !== '00:00', data.time],
  ['FPS > 0', Number(data.fps) > 0, data.fps],
  ['事件已产生', Number((data.events.match(/\d+/) || [0])[0]) >= 2, data.events],
  ['AUPanel 有响应', data.auActive > 0, String(data.auActive)],
  ['判读文案已更新', data.narrative.length > 8, data.narrative.slice(0, 40)],
  ['雷达画布已渲染', data.radar[0] > 100 && data.radar[1] > 100, data.radar.join('x')],
  ['曲线画布已渲染', data.curve[0] > 100 && data.curve[1] > 60, data.curve.join('x')],
  ['事件详情弹窗', dialog.open === true && dialog.auBars > 0 && dialog.hasNarrative, JSON.stringify(dialog)],
  ['会话报告', report.open === true && report.stats.length >= 4 && report.rows >= 1 && report.exports.length >= 2, JSON.stringify(report)],
  ['无未捕获异常', exceptions.length === 0, exceptions.join(' | ')],
];

console.log('\n===== UI 状态 =====');
console.log(JSON.stringify(data, null, 2));
console.log('\n===== 弹窗 =====');
console.log(JSON.stringify(dialog, null, 2));
if (consoleErrors.length) console.log('\nconsole.error:\n' + consoleErrors.join('\n'));

console.log('\n===== 检查项 =====');
let pass = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ok ? '' : '→ ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);

close();
process.exit(pass === checks.length ? 0 : 1);
