/** scripts/checksums.mjs — 生成关键资源的 SHA-256 校验和（EXT-E-06） 用法：node scripts/checksums.mjs */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = [
  'models/face_landmarker.task',
  'vendor/tasks-vision/vision_bundle.js',
  'vendor/tasks-vision/wasm/vision_wasm_internal.wasm',
  'vendor/tasks-vision/wasm/vision_wasm_internal.js',
  'vendor/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm',
  'vendor/tasks-vision/wasm/vision_wasm_nosimd_internal.js',
];
const lines = [];
for (const rel of targets) {
  try {
    const buf = readFileSync(path.join(ROOT, rel));
    const sha = createHash('sha256').update(buf).digest('hex');
    lines.push(`${sha}  ${rel}`);
  } catch (e) {
    lines.push(`# missing  ${rel}`);
  }
}
const out = path.join(ROOT, 'CHECKSUMS.sha256');
writeFileSync(out, lines.join('\n') + '\n', 'utf8');
console.log(`已写入 ${path.relative(ROOT, out)}（${lines.length} 项）`);
