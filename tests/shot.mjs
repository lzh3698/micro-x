/**
 * tests/shot.mjs — 截图（用于视觉回归检查）
 * 用法：node tests/shot.mjs [url] [out.png] [waitMs]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchBrowser, sleep } from './cdp.mjs';

const URL = process.argv[2] || 'http://localhost:8765/index.html?accept=1&demo=1&shot=1';
const OUT = process.argv[3] || 'tests/artifacts/demo.png';
const WAIT = Number(process.argv[4]) || 8000;
const VW = Number(process.argv[5]) || 1600;
const VH = Number(process.argv[6]) || 1100;
const SCROLL = process.argv[7] || '0';
const CLICK = process.argv[8] || '';
const POST_WAIT = Number(process.argv[9]) || 500;

const { send, waitFor, close } = await launchBrowser({
  prefix: 'microx-shot',
  windowSize: '1600,1100',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
await send('Emulation.setDeviceMetricsOverride', {
  width: VW, height: VH, deviceScaleFactor: 1, mobile: false,
});
await send('Page.navigate', { url: URL });
// 等页面进入可交互状态后再截图（或等到 WAIT 上限），替代盲等固定时间
await waitFor(
  `document.readyState === 'complete' && (!!window.__MX_API || performance.now() > 1500)`,
  Boolean,
  Math.max(WAIT, 6000),
  250,
);
await sleep(Math.min(WAIT, 1500));

if (CLICK) {
  const expr = CLICK.startsWith('js:')
    ? CLICK.slice(3)
    : `document.querySelector(${JSON.stringify(CLICK)})?.click()`;
  await send('Runtime.evaluate', { expression: expr });
  await sleep(POST_WAIT);
}

await send('Runtime.evaluate', {
  expression: SCROLL === 'bottom'
    ? 'window.scrollTo(0, document.body.scrollHeight)'
    : `window.scrollTo(0, ${Number(SCROLL) || 0})`,
});
await sleep(400);

const layout = await send('Runtime.evaluate', {
  expression: `JSON.stringify((() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { y: Math.round(b.y), h: Math.round(b.height), w: Math.round(b.width) }; };
    const pick = (s) => { const el = document.querySelector(s); return el ? r(el) : null; };
    return {
      viewport: [innerWidth, innerHeight],
      scrollHeight: document.body.scrollHeight,
      grid: pick('.grid'),
      stage: pick('.stage'),
      readout: pick('.readout'),
      timeline: pick('.timeline-card'),
      radar: pick('.radar-card'),
      au: pick('.au-card'),
      dock: pick('.dock'),
      video: pick('.video-wrap'),
      radarWrap: pick('.radar-wrap'),
      timelineBody: pick('.timeline-body'),
      curve: pick('.curve-wrap'),
      gridRows: getComputedStyle(document.querySelector('.grid')).gridTemplateRows,
      scrolls: {
        stage: document.querySelector('.stage').scrollHeight,
        readout: document.querySelector('.readout').scrollHeight,
        radar: document.querySelector('.radar-card').scrollHeight,
        timeline: document.querySelector('.timeline-card').scrollHeight,
        au: document.querySelector('.au-card').scrollHeight,
      },
    };
  })())`,
  returnByValue: true,
});
console.log('layout', layout.result.value);

const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
const dir = path.dirname(OUT);
mkdirSync(dir, { recursive: true });
writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
console.log('saved', OUT);

close();
process.exit(0);
