/**
 * scripts/annotation_agreement.mjs — 双人标注一致性（Cohen's κ）计算工具（EXT-B-01）
 * 用法：node scripts/annotation_agreement.mjs raterA.csv raterB.csv
 * 输入：两位标注者分别从审核工作台导出的评估集 CSV（需包含“事件ID”与“标注”列，或 id/label 列）。
 * 输出：有效共同标注数、观察一致率、Cohen's κ 与解释。
 */
import { readFileSync } from 'node:fs';

const [, , fileA, fileB] = process.argv;
if (!fileA || !fileB) {
  console.error('用法：node scripts/annotation_agreement.mjs raterA.csv raterB.csv');
  process.exit(2);
}

function readCsv(file) {
  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const parse = (line) => {
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const head = parse(lines[0]).map((s) => s.trim().toLowerCase());
  const idIdx = head.findIndex((h) => h === '事件id' || h === 'id' || h === 'event_id');
  const labIdx = head.findIndex((h) => h === '标注' || h === 'label' || h === 'annotation');
  if (idIdx < 0 || labIdx < 0) throw new Error(`${file} 需要包含 事件ID/id 与 标注/label 列`);
  const map = new Map();
  for (const l of lines.slice(1)) {
    const c = parse(l);
    const id = (c[idIdx] || '').trim();
    const lab = (c[labIdx] || '').trim().toLowerCase();
    const norm = { '真': 'true', '假': 'false', '不确定': 'unsure', 'true': 'true', 'false': 'false', 'unsure': 'unsure' }[lab] || '';
    if (id && norm) map.set(id, norm);
  }
  return map;
}

const a = readCsv(fileA);
const b = readCsv(fileB);
const ids = [...a.keys()].filter((id) => b.has(id));
if (ids.length < 2) { console.error('有效共同标注不足（<2）：请确认两位标注者标注了同一批事件'); process.exit(1); }
const cats = ['true', 'false', 'unsure'];
let agree = 0;
const ca = Object.fromEntries(cats.map((c) => [c, 0]));
const cb = Object.fromEntries(cats.map((c) => [c, 0]));
for (const id of ids) {
  const x = a.get(id), y = b.get(id);
  if (x === y) agree++;
  ca[x]++; cb[y]++;
}
const n = ids.length;
const po = agree / n;
const pe = cats.reduce((s, c) => s + (ca[c] / n) * (cb[c] / n), 0);
const kappa = pe >= 1 ? 1 : (po - pe) / (1 - pe);
const level = kappa < 0 ? '差（<0）' : kappa < 0.2 ? '轻微（0–0.2）' : kappa < 0.4 ? '一般（0.2–0.4）' : kappa < 0.6 ? '中等（0.4–0.6）' : kappa < 0.8 ? '较强（0.6–0.8）' : '很强（0.8–1）';
console.log(JSON.stringify({ n, observedAgreement: Number(po.toFixed(3)), expectedAgreement: Number(pe.toFixed(3)), cohensKappa: Number(kappa.toFixed(3)), interpretation: level, countsA: ca, countsB: cb }, null, 2));
