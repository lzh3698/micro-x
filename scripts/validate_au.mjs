/**
 * scripts/validate_au.mjs — AU 映射对照统计工具（EXT-B-03）
 * 用法：node scripts/validate_au.mjs predicted.csv reference.csv [AU4]
 * CSV 要求：首行表头包含 t,<AU>（或 AU 列名）；按最近时间对齐（容差可调）。
 * 输出：n、Pearson r、MAE、阈值化(>0.3) F1 的 JSON。
 */
import { readFileSync } from 'node:fs';

const [, , predFile, refFile, auArg = 'AU4'] = process.argv;
if (!predFile || !refFile) {
  console.error('用法：node scripts/validate_au.mjs predicted.csv reference.csv [AU4]');
  process.exit(2);
}

function readCsv(file, au) {
  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(',').map((s) => s.trim());
  const ti = head.findIndex((h) => h === 't' || h === 'time' || h.startsWith('time'));
  const ai = head.findIndex((h) => h === au);
  if (ti < 0 || ai < 0) throw new Error(`${file} 缺少列：t / ${au}`);
  return lines.slice(1).map((l) => {
    const c = l.split(',');
    return { t: Number(c[ti]), v: Number(c[ai]) };
  }).filter((r) => Number.isFinite(r.t) && Number.isFinite(r.v));
}

const pred = readCsv(predFile, auArg);
const ref = readCsv(refFile, auArg);
const tol = 0.05;
const pairs = [];
for (const r of ref) {
  let best = null, bd = Infinity;
  for (const p of pred) { const d = Math.abs(p.t - r.t); if (d < bd) { bd = d; best = p; } }
  if (best && bd <= tol) pairs.push([best.v, r.v]);
}
if (pairs.length < 3) { console.error('对齐样本不足（<3）'); process.exit(1); }
const xs = pairs.map((p) => p[0]), ys = pairs.map((p) => p[1]);
const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
let cov = 0, vx = 0, vy = 0, mae = 0;
for (let i = 0; i < pairs.length; i++) {
  cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; vy += (ys[i] - my) ** 2;
  mae += Math.abs(xs[i] - ys[i]);
}
const r = vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : 0;
const cls = (v) => v > 0.3;
let tp = 0, fp = 0, fn = 0;
for (const [p, y] of pairs) { if (cls(p) && cls(y)) tp++; else if (cls(p) && !cls(y)) fp++; else if (!cls(p) && cls(y)) fn++; }
const f1 = tp + fp + fn ? (2 * tp) / (2 * tp + fp + fn) : 0;
console.log(JSON.stringify({ au: auArg, n: pairs.length, pearsonR: Number(r.toFixed(3)), mae: Number((mae / pairs.length).toFixed(3)), threshold: 0.3, f1: Number(f1.toFixed(3)), interpretation: '工具输出；真实结论需基于合规获取的标注数据' }, null, 2));
