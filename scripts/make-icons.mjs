/**
 * scripts/make-icons.mjs — 生成 PWA 所需的 192/512 PNG 图标（零依赖，纯 Node）
 * 用法：node scripts/make-icons.mjs
 * 输出：assets/icon-192.png、assets/icon-512.png
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'assets');
mkdirSync(OUT, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function png(size, pixelFn) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixelFn(x / size, y / size, size);
      const o = row + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeIconPixel(maskable) {
  return (u, v) => iconPixel(u, v, maskable);
}
function iconPixel(u, v, maskable = false) {
  // 背景：深蓝黑 + 轻微渐变
  let r = 7, g = 11, b = 20;
  let dx = u - 0.5, dy = v - 0.5;
  if (maskable) { dx *= 1.18; dy *= 1.18; }
  const d = Math.hypot(dx, dy);
  // 非 maskable 图标外圈透明；maskable 版本铺满整个方形以适配系统裁切
  if (!maskable && Math.max(Math.abs(dx), Math.abs(dy)) > 0.48) return [0, 0, 0, 0];
  // 眼睛轮廓：左右两条弧 + 虹膜
  const ex = dx * 2.3, ey = dy * 2.6;
  const upper = Math.abs(ey - (ex * ex * 0.9 - 0.35)) / 0.14;
  const lower = Math.abs(ey + (ex * ex * 0.9 - 0.35)) / 0.14;
  const eyeEdge = Math.min(upper, lower);
  if (Math.abs(ex) < 1.0 && eyeEdge < 1) {
    const t = Math.min(1, eyeEdge);
    r = Math.round(53 + (154 - 53) * (u));
    g = Math.round(230 + (140 - 230) * (u));
    b = Math.round(208 + (255 - 208) * (u));
    if (t > 0.55) { r = 245; g = 250; b = 255; }
  }
  if (d < 0.075) { r = 53; g = 230; b = 208; }
  else if (d < 0.115) { r = 245; g = 250; b = 255; }
  // 外发光
  if (d > 0.36 && d < 0.46) { r = Math.min(255, r + 12); g = Math.min(255, g + 18); b = Math.min(255, b + 28); }
  return [r, g, b, 255];
}

for (const [size, name, maskable] of [[192, 'icon-192.png', false], [512, 'icon-512.png', false], [512, 'icon-maskable-512.png', true]]) {
  const buf = png(size, makeIconPixel(maskable));
  writeFileSync(path.join(OUT, name), buf);
  console.log(`已生成 assets/${name} (${buf.length} bytes)`);
}
