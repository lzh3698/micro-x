/**
 * scripts/validate_au.mjs — AU 映射对照统计工具（EXT-B-03）
 *
 * 用法：
 *   node scripts/validate_au.mjs predicted.csv reference.csv [AU4]
 *   node scripts/validate_au.mjs predicted.csv reference.csv --au AU4,AU12
 *   node scripts/validate_au.mjs predicted.csv reference.csv --au auto
 *     [--tol 0.05] [--threshold 0.3] [--min-samples 30]
 *     [--bootstrap 300] [--seed 20261222] [--out report.json] [--help]
 *
 * CSV 要求：首行表头含 `t`/`time*` 时间列与 AU 列；支持 `AU4`、`AU04`、`AU04_r`、`AU04_c`
 * 等 OpenFace 风格列名自动匹配；按参考行在 `--tol` 秒内找最近预测行对齐。
 * 每个 AU 输出 n、Pearson r 及 Fisher 95% CI、ICC(2,1) 及 bootstrap 95% CI、MAE/RMSE/偏差
 * （含 MAE bootstrap CI）、阈值化 precision/recall/F1，以及可用性分级：
 *   insufficient-data（n < minSamples） / unusable（低于最低可用阈值） /
 *   limited（可用但未达 strong 阈值） / usable（达到 strong 阈值）。
 * 全部为统计工具输出；真实 FACS/OpenFace 对照结论仍需合规数据与冻结测试集（ACC-02）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  AU_VALIDATION_DEFAULTS as DEFAULTS,
  agreementMetrics,
  classifyAuAgreement,
} from '../assets/js/au-validation.js';
import { APP_VERSION } from '../assets/js/version.js';

const USAGE = [
  '用法：node scripts/validate_au.mjs predicted.csv reference.csv [AU4]',
  '      node scripts/validate_au.mjs predicted.csv reference.csv --au AU4,AU12',
  '      node scripts/validate_au.mjs predicted.csv reference.csv --au auto',
  '选项：--au list|auto  --tol 0.05  --threshold 0.3  --min-samples 30',
  '      --bootstrap 300  --seed 20261222  --out report.json  --help',
].join('\n');

const args = process.argv.slice(2);
if (!args.length) { console.error(USAGE); process.exit(2); }
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let predFile = null, refFile = null, auSpec = null, outFile = null;
let tol = DEFAULTS.toleranceSec;
let threshold = DEFAULTS.threshold;
let minSamples = DEFAULTS.minSamples;
let bootstrapResamples = DEFAULTS.bootstrapResamples;
let bootstrapSeed = DEFAULTS.bootstrapSeed;
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (['--au', '--tol', '--threshold', '--min-samples', '--bootstrap', '--seed', '--out'].includes(a)) {
    const v = args[++i];
    if (!v || v.startsWith('--')) { console.error(`${a} 需要参数值\n${USAGE}`); process.exit(2); }
    if (a === '--au') auSpec = v;
    else if (a === '--out') outFile = v;
    else {
      const num = Number(v);
      if (a === '--tol') { if (!Number.isFinite(num) || num <= 0) { console.error('--tol 需要正数\n' + USAGE); process.exit(2); } tol = num; }
      else if (a === '--threshold') { if (!Number.isFinite(num) || num < 0 || num > 1) { console.error('--threshold 需要 0–1\n' + USAGE); process.exit(2); } threshold = num; }
      else if (a === '--min-samples') { if (!Number.isFinite(num) || num < 1 || Math.floor(num) !== num) { console.error('--min-samples 需要正整数\n' + USAGE); process.exit(2); } minSamples = num; }
      else if (a === '--bootstrap') { if (!Number.isFinite(num) || num < 50) { console.error('--bootstrap 需要 ≥50 的整数\n' + USAGE); process.exit(2); } bootstrapResamples = Math.min(2000, Math.floor(num)); }
      else if (a === '--seed') { if (!Number.isFinite(num)) { console.error('--seed 需要整数\n' + USAGE); process.exit(2); } bootstrapSeed = num >>> 0; }
    }
  } else if (a.startsWith('--')) {
    console.error(`未知参数 ${a}\n${USAGE}`);
    process.exit(2);
  } else {
    positional.push(a);
  }
}
if (positional.length < 2) { console.error(USAGE); process.exit(2); }
[predFile, refFile] = positional;
if (!auSpec && positional[2]) auSpec = positional[2];
if (!auSpec) auSpec = 'AU4';

function readCsv(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`无法读取${label}（${file}）：${err?.message || err}`);
    process.exit(2);
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) { console.error(`${label}为空：${file}`); process.exit(2); }
  const head = lines[0].split(',').map((s) => s.trim());
  const ti = head.findIndex((h) => h === 't' || h.toLowerCase() === 'time' || h.toLowerCase().startsWith('time'));
  if (ti < 0) { console.error(`${file} 缺少列：t / time`); process.exit(2); }
  const rows = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const t = Number(cells[ti]);
    if (Number.isFinite(t)) rows.push({ t, cells });
  }
  return { file, head, rows };
}

function normalizeAuName(name) {
  const m = /^AU0?(\d{1,2})(?:_[rc])?$/i.exec(String(name).trim());
  return m ? `AU${Number(m[1])}` : null;
}

function candidatesForAu(au) {
  const m = /^AU0?(\d{1,2})$/i.exec(String(au).trim());
  if (!m) return [String(au).trim()];
  const n = String(Number(m[1]));
  const pad = n.padStart(2, '0');
  return [`AU${n}`, `AU${pad}`, `AU${pad}_r`, `AU${pad}_c`, `AU${n}_r`, `AU${n}_c`];
}

function findColumn(head, au) {
  const cands = candidatesForAu(au).map((s) => s.toLowerCase());
  for (const cand of cands) {
    const idx = head.findIndex((h) => h.toLowerCase() === cand);
    if (idx >= 0) return { index: idx, column: head[idx] };
  }
  return null;
}

function autoAuList(pred, ref) {
  const mapOf = (head) => {
    const map = new Map();
    head.forEach((h) => {
      const au = normalizeAuName(h);
      if (au && !map.has(au)) map.set(au, h);
    });
    return map;
  };
  const pm = mapOf(pred.head);
  const rm = mapOf(ref.head);
  return [...pm.keys()].filter((k) => rm.has(k)).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
}

const pred = readCsv(predFile, '预测 CSV');
const ref = readCsv(refFile, '参考 CSV');

const auList = String(auSpec).toLowerCase() === 'auto' || String(auSpec).toLowerCase() === 'all'
  ? autoAuList(pred, ref)
  : [...new Set(String(auSpec).split(',').map((s) => s.trim()).filter(Boolean).map((s) => normalizeAuName(s) || s))];
if (!auList.length) { console.error('未找到可对照的 AU（--au auto 需要两份 CSV 存在可匹配的 AU 列）'); process.exit(2); }

function seriesOf(csv, colIdx) {
  const out = [];
  for (const r of csv.rows) {
    const v = Number(r.cells[colIdx]);
    if (Number.isFinite(v)) out.push({ t: r.t, v });
  }
  return out;
}

const results = [];
for (const au of auList) {
  const pc = findColumn(pred.head, au);
  const rc = findColumn(ref.head, au);
  if (!pc) { console.error(`预测 CSV 缺少 AU 列：${au}（候选：${candidatesForAu(au).join('/')}）`); process.exit(2); }
  if (!rc) { console.error(`参考 CSV 缺少 AU 列：${au}（候选：${candidatesForAu(au).join('/')}）`); process.exit(2); }
  const predSeries = seriesOf(pred, pc.index);
  const refSeries = seriesOf(ref, rc.index);
  const pairs = [];
  for (const r of refSeries) {
    let best = null, bd = Infinity;
    for (const p of predSeries) {
      const d = Math.abs(p.t - r.t);
      if (d < bd) { bd = d; best = p; }
    }
    if (best && bd <= tol) pairs.push([best.v, r.v]);
  }
  const m = agreementMetrics(pairs, { threshold, bootstrap: { resamples: bootstrapResamples, seed: bootstrapSeed } });
  const cls = classifyAuAgreement(m, { minSamples });
  results.push({
    au,
    columns: { predicted: pc.column, reference: rc.column },
    refRows: refSeries.length,
    predRows: predSeries.length,
    aligned: m.n,
    matchRate: Number((ratioOf(m.n, refSeries.length)).toFixed(3)),
    ...m,
    status: cls.status,
    usable: cls.usable,
    unusable: cls.unusable,
    insufficient: cls.insufficient,
    reasons: cls.reasons,
  });
}
function ratioOf(a, b) { return b > 0 ? a / b : 0; }

const summary = {
  total: results.length,
  usable: results.filter((r) => r.status === 'usable').length,
  limited: results.filter((r) => r.status === 'limited').length,
  unusable: results.filter((r) => r.status === 'unusable').length,
  insufficientData: results.filter((r) => r.status === 'insufficient-data').length,
  usableAus: results.filter((r) => r.status === 'usable').map((r) => r.au),
  limitedAus: results.filter((r) => r.status === 'limited').map((r) => r.au),
  unusableAus: results.filter((r) => r.status === 'unusable').map((r) => r.au),
  insufficientAus: results.filter((r) => r.status === 'insufficient-data').map((r) => r.au),
};
const report = {
  schema: 'microx-au-validation',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  files: { predicted: predFile, reference: refFile },
  config: {
    toleranceSec: tol,
    threshold,
    minSamples,
    bootstrap: { resamples: bootstrapResamples, seed: bootstrapSeed },
    criteria: { usable: DEFAULTS.usable, strong: DEFAULTS.strong },
  },
  results,
  summary,
  interpretation: '统计工具输出；可用性分级基于样本量与一致性阈值，仅用于工程复核；真实 AU 校准结论需基于合规获取的 FACS/OpenFace 对照数据与冻结测试集（ACC-02），不得用合成样本宣称真实 AU 准确率。',
};
const text = JSON.stringify(report, null, 2);
if (outFile) {
  try {
    writeFileSync(outFile, text + '\n');
  } catch (err) {
    console.error(`无法写入 ${outFile}：${err?.message || err}`);
    process.exit(2);
  }
}
console.log(text);
console.error(`\nAU 对照：${results.map((r) => `${r.au}=${r.status}${r.n ? `(n=${r.n}, r=${r.pearsonR}, icc=${r.icc21}, mae=${r.mae})` : ''}`).join('；')}`);
process.exit(0);
