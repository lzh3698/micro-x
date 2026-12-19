/**
 * tests/camera.mjs — 摄像头链路冒烟测试
 *
 * 用 Edge 的 fake device 模拟摄像头，验证：
 *  getUserMedia → video 播放 → 检测循环 → 无人脸时的降级提示 → 暂停/继续。
 *
 * 用法：node tests/camera.mjs
 */
import { launchBrowser } from './cdp.mjs';

const URL = 'http://localhost:8765/index.html?accept=1&camera-test=1';
const { send, evaluate, waitFor, exceptions, close } = await launchBrowser({
  prefix: 'microx-cam',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
});

await send('Page.navigate', { url: URL });
// 等页面模块就绪（按钮可用）后再点击启动，而不是固定等待
await waitFor(`!!document.querySelector('#btnStart') && !document.querySelector('#btnStart').disabled && !!window.__MX_API`, Boolean, 20000, 150);
await evaluate(`document.querySelector('#btnStart').click()`);
// 等摄像头启动、视频帧出现并至少完成一次分析帧（或有脸状态落定），超时也继续采集状态用于断言
await waitFor(
  `document.querySelector('#statusText')?.textContent.includes('实时分析') && document.querySelector('#video').videoWidth > 0 && Number(document.querySelector('#mFps').textContent) > 0`,
  Boolean,
  25000,
  200,
);

const probe = `(() => {
  const q = (s) => document.querySelector(s);
  return {
    status: q('#statusText').textContent.trim(),
    videoReady: q('#video').classList.contains('ready'),
    videoSize: [q('#video').videoWidth, q('#video').videoHeight],
    stageHidden: q('#stageEmpty').classList.contains('hide'),
    hudOn: q('#hudBottom').classList.contains('on'),
    face: q('#mFace').textContent.trim(),
    time: q('#mTime').textContent.trim(),
    fps: q('#mFps').textContent.trim(),
    liveBadge: q('#liveBadge').classList.contains('on'),
    narrative: q('#narrative').textContent.replace(/\\s+/g, ' ').trim().slice(0, 80),
    camTag: q('#camTag').textContent.trim(),
  };
})()`;

const data = await evaluate(probe);

// 暂停
await evaluate(`window.__MX_API.togglePause()`);
await waitFor(`window.__MX?.paused === true && document.querySelector('#statusText')?.textContent.includes('暂停')`, Boolean, 4000, 100);
const paused = await evaluate(`({
  status: document.querySelector('#statusText').textContent.trim(),
  paused: window.__MX.paused,
  running: window.__MX.running,
  btn: document.querySelector('#btnStart').textContent.trim(),
  liveBadge: document.querySelector('#liveBadge').classList.contains('on'),
})`);

// 继续
await evaluate(`window.__MX_API.togglePause()`);
await waitFor(`window.__MX?.paused === false && window.__MX?.running === true && document.querySelector('#statusText')?.textContent.includes('实时')`, Boolean, 5000, 100);
// 等待计时器至少走满 1 秒，验证恢复后会话时钟继续推进
await waitFor(`document.querySelector('#mTime')?.textContent !== '00:00'`, Boolean, 5000, 150);
const resumed = await evaluate(`({
  status: document.querySelector('#statusText').textContent.trim(),
  paused: window.__MX.paused,
  running: window.__MX.running,
  btn: document.querySelector('#btnStart').textContent.trim(),
  time: document.querySelector('#mTime').textContent.trim(),
})`);

// 设备断开（TEST-06）：模拟 track ended 事件，应用应自动停止会话并回到待机/就绪态
await evaluate(`(() => {
  const t = window.__MX.stream?.getVideoTracks?.()[0];
  if (t) t.dispatchEvent(new Event('ended'));
  return !!t;
})()`);
await waitFor(`window.__MX?.mode === 'idle' && window.__MX?.running === false`, Boolean, 5000, 100);
const disconnected = await evaluate(`({
  mode: window.__MX.mode,
  running: window.__MX.running,
  status: document.querySelector('#statusText').textContent.trim(),
  emptyShown: !document.querySelector('#stageEmpty').classList.contains('hide'),
  toast: document.querySelector('#toast').textContent.trim(),
})`);

const checks = [
  ['摄像头启动', data.status.includes('实时分析'), data.status],
  ['视频已播放', data.videoReady && data.videoSize[0] > 0, JSON.stringify(data.videoSize)],
  ['舞台进入运行态', data.stageHidden && data.hudOn && data.liveBadge, `${data.stageHidden}/${data.hudOn}/${data.liveBadge}`],
  ['无脸时优雅降级', data.face === '--' || data.face === '信号弱', data.face],
  ['计时推进', data.time !== '00:00', data.time],
  ['暂停生效', paused.paused && !paused.running && paused.status.includes('暂停'), JSON.stringify(paused)],
  ['继续生效', !resumed.paused && resumed.running && resumed.status.includes('实时'), JSON.stringify(resumed)],
  ['设备断开后自动停止', disconnected.mode === 'idle' && disconnected.running === false && disconnected.emptyShown === true, JSON.stringify(disconnected)],
  ['无未捕获异常', exceptions.length === 0, exceptions.join(' | ')],
];

console.log('\n===== 摄像头状态 =====');
console.log(JSON.stringify({ ...data, paused, resumed, disconnected }, null, 2));
console.log('\n===== 检查项 =====');
let pass = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ok ? '' : '→ ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);

close();
process.exit(pass === checks.length ? 0 : 1);
