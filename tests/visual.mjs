/**
 * tests/visual.mjs — 视觉回归基线（EXT-E-02）
 *
 * 使用无头浏览器把合成演示脸的 4 个确定性时刻渲染到 640×360 画布，
 * 再降采样为 160×90 RGB 与基线文件 tests/fixtures/visual/demo-face-baseline.json 做差分。
 * 捕捉渲染回归（网格/眼睛/嘴型/配色/光晕等明显变化），对跨机器抗锯齿差异保留容差。
 *
 * 用法：
 *   node tests/visual.mjs            # 与基线比较（需先启动 server.js 8765，或经 run-all 运行）
 *   node tests/visual.mjs --update   # 重新生成基线（确认视觉变化符合预期后执行）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'tests', 'fixtures', 'visual', 'demo-face-baseline.json');
const UPDATE = process.argv.includes('--update');
const URL = 'http://localhost:8765/index.html?accept=1&visual-test=1';
const TIMES = [0, 5.4, 9.9, 13.4];
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });

let close = () => {};
try {
  const browser = await launchBrowser({ prefix: 'microx-visual', windowSize: '1000,800' });
  close = browser.close;
  const { send, evaluate, waitFor, exceptions } = browser;
  await send('Page.navigate', { url: URL });
  await waitFor(`!!window.__MX_API`, Boolean, 20000, 150);

  // 在页面内渲染确定性帧 → 降采样 → 返回 base64 RGB
  const data = await evaluate(`(async () => {
    const { drawDemoFace, demoFrame } = await import('./assets/js/demo.js');
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;height:360px;';
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:640px;height:360px;';
    host.appendChild(canvas);
    document.body.appendChild(host);
    const small = document.createElement('canvas');
    small.width = 160; small.height = 90;
    const sctx = small.getContext('2d', { willReadFrequently: true });
    const out = [];
    for (const t of ${JSON.stringify(TIMES)}) {
      const frame = demoFrame(t);
      drawDemoFace(canvas, frame);
      sctx.drawImage(canvas, 0, 0, 160, 90);
      const px = sctx.getImageData(0, 0, 160, 90).data;
      const rgb = new Uint8Array(160 * 90 * 3);
      for (let i = 0, j = 0; i < px.length; i += 4) { rgb[j++] = px[i]; rgb[j++] = px[i + 1]; rgb[j++] = px[i + 2]; }
      let bin = '';
      for (let i = 0; i < rgb.length; i += 0x8000) bin += String.fromCharCode.apply(null, rgb.subarray(i, i + 0x8000));
      out.push({ t, b64: btoa(bin), au: frame.au });
    }
    host.remove();
    return out;
  })()`);

  check('渲染 4 个确定性演示帧', Array.isArray(data) && data.length === TIMES.length && data.every((f) => typeof f.b64 === 'string' && f.b64.length > 1000), `frames=${data?.length}`);
  const decoded = data.map((f) => ({ t: f.t, bytes: Buffer.from(f.b64, 'base64') }));
  check('降采样尺寸为 160×90 RGB', decoded.every((f) => f.bytes.length === 160 * 90 * 3), decoded.map((f) => f.bytes.length).join(','));

  // 帧间应有明显差异（表情/口型变化），避免“渲染成空白也能通过”
  let interDiff = 0;
  for (let i = 1; i < decoded.length; i++) {
    let s = 0;
    for (let k = 0; k < decoded[i].bytes.length; k++) s += Math.abs(decoded[i].bytes[k] - decoded[0].bytes[k]);
    interDiff += s / decoded[i].bytes.length;
  }
  interDiff /= decoded.length - 1;
  check('不同时刻画面存在可见差异（非空白/冻结帧）', interDiff > 0.8, `meanDiff=${interDiff.toFixed(2)}`);

  if (UPDATE) {
    fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
    fs.writeFileSync(BASELINE, JSON.stringify({
      schema: 'microx-visual-baseline/1',
      note: '合成演示脸 640x360 → 160x90 RGB 基线；仅在确认视觉变化符合预期后运行 node tests/visual.mjs --update 更新',
      width: 160, height: 90, times: TIMES,
      frames: data.map((f) => ({ t: f.t, b64: f.b64 })),
    }, null, 2), 'utf8');
    console.log(`已更新视觉基线：${BASELINE}`);
    check('视觉基线已生成', true, BASELINE);
  } else {
    const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;
    check('视觉基线文件存在且格式正确', !!base && Array.isArray(base.frames) && base.frames.length === TIMES.length, BASELINE);
    if (base) {
      let worstMean = 0, worstRatio = 0;
      for (let i = 0; i < decoded.length; i++) {
        const b = Buffer.from(base.frames[i].b64, 'base64');
        const cur = decoded[i].bytes;
        let sum = 0, changed = 0;
        const n = Math.min(b.length, cur.length);
        for (let k = 0; k < n; k++) {
          const d = Math.abs(cur[k] - b[k]);
          sum += d;
          if (d > 32) changed += 1;
        }
        const mean = sum / Math.max(1, n);
        const ratio = changed / Math.max(1, n);
        worstMean = Math.max(worstMean, mean);
        worstRatio = Math.max(worstRatio, ratio);
        check(`帧 t=${TIMES[i]}s 视觉差异在容差内`, mean <= 4 && ratio <= 0.03, `meanDiff=${mean.toFixed(2)} changedRatio=${(ratio * 100).toFixed(2)}%`);
      }
      check('整体视觉差异汇总', worstMean <= 4 && worstRatio <= 0.03, `worstMean=${worstMean.toFixed(2)} worstChanged=${(worstRatio * 100).toFixed(2)}%`);
    }
  }
  check('无未捕获异常', exceptions.length === 0, exceptions.join(' | '));
} catch (err) {
  check('视觉回归执行无异常', false, String(err?.stack || err));
} finally {
  try { close(); } catch {}
}

console.log('\n===== 视觉回归基线（EXT-E-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
