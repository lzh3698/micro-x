/**
 * tests/calibration.mjs — 校准回归：完成（注入样本）/ 跳过沿用旧基线 / headHistory 清空
 *
 * 用法：node tests/calibration.mjs
 * 前提：本地服务器已在 8765 端口运行；使用 Edge fake camera。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const URL = 'http://localhost:8765/index.html?accept=1&calibration-test=1';
const { send, evaluate, waitFor, exceptions, close } = await launchBrowser({
  prefix: 'microx-cal',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

await send('Page.navigate', { url: URL });
await waitFor(`!!document.querySelector('#btnStart') && !document.querySelector('#btnStart').disabled && !!window.__MX_API`, Boolean, 20000, 150);
await evaluate(`document.querySelector('#btnStart').click()`);
// 等首次自动校准开始并结束（fake camera 无脸 → 沿用自适应基线），替代固定 10.5s sleep
await waitFor(`window.__MX?.mode === 'live' && window.__MX?.calib?.active === true`, Boolean, 10000, 100);
await waitFor(`window.__MX?.calib?.active === false && !!window.__MX?.detector`, Boolean, 15000, 150);
await sleep(200);

const inject = `(() => {
  const s = window.__MX;
  const keys = ['AU1','AU2','AU4','AU5','AU6','AU7','AU9','AU10','AU12','AU14','AU15','AU17','AU20','AU23','AU25','AU26'];
  const au = {}; for (const k of keys) au[k] = 0.12;
  s.calib.samples = Array.from({ length: 90 }, () => ({ au: { ...au }, quality: 0.9 }));
  return s.calib.samples.length;
})()`;

await evaluate(`document.querySelector('#btnCalib').click()`);
await waitFor(`window.__MX?.calib?.active === true`, Boolean, 3000, 50);
const injected = await evaluate(inject);
await waitFor(`window.__MX?.calib?.active === false && !!window.__MX?.calibration`, Boolean, 15000, 150);
const afterComplete = await evaluate(`(() => {
  const s = window.__MX;
  return {
    calibActive: s.calib.active,
    hasCal: !!s.calibration,
    au4: s.calibration ? s.calibration.au.AU4.median : null,
    au25: s.calibration ? s.calibration.au.AU25.median : null,
    detectorBaseAU4: s.detector.state.AU4.base,
    headHistory: s.headHistory.length,
    mTime: document.querySelector('#mTime').textContent.trim(),
    layers: s.calibration?.layers?.buckets ? Object.fromEntries(Object.entries(s.calibration.layers.buckets).map(([k, v]) => [k, v.samples])) : null,
    asymModel: !!s.calibration?.asymModel?.keys,
  };
})()`);

await evaluate(`document.querySelector('#btnCalib').click()`);
await waitFor(`window.__MX?.calib?.active === true`, Boolean, 3000, 50);
const injected2 = await evaluate(inject);
await sleep(200);
await evaluate(`document.querySelector('#btnSkipCalib').click()`);
await waitFor(`window.__MX?.calib?.active === false`, Boolean, 3000, 50);
const afterSkip = await evaluate(`(() => {
  const s = window.__MX;
  return {
    hasCal: !!s.calibration,
    au4: s.calibration ? s.calibration.au.AU4.median : null,
    active: s.calib.active,
    toast: document.querySelector('#toast').textContent.trim(),
  };
})()`);

const checks = [
  ['准备样本已注入', injected === 90, String(injected)],
  ['校准完成并保存全部 AU', afterComplete.calibActive === false && afterComplete.hasCal === true && Math.abs(afterComplete.au4 - 0.12) < 1e-6 && Math.abs(afterComplete.au25 - 0.12) < 1e-6, JSON.stringify(afterComplete)],
  ['detector base 应用校准', Math.abs(afterComplete.detectorBaseAU4 - 0.12) < 1e-6, String(afterComplete.detectorBaseAU4)],
  ['校准后 headHistory 清空', afterComplete.headHistory === 0, String(afterComplete.headHistory)],
  ['ACC-06 分层中性基线生成', !!afterComplete.layers && afterComplete.layers.closed_centered === 90, JSON.stringify(afterComplete.layers)],
  ['ACC-16 头姿偏置模型随校准导出', afterComplete.asymModel === true, String(afterComplete.asymModel)],
  ['跳过校准保留旧基线', injected2 === 90 && afterSkip.hasCal === true && Math.abs(afterSkip.au4 - 0.12) < 1e-6 && afterSkip.active === false, JSON.stringify(afterSkip)],
  ['无未捕获异常', exceptions.length === 0, exceptions.join(' | ')],
];

console.log('\n===== 校准回归 =====');
console.log(JSON.stringify({ afterComplete, afterSkip }, null, 2));
console.log('\n===== 检查项 =====');
let pass = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ok ? '' : '→ ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);

close();
process.exit(pass === checks.length ? 0 : 1);
