/**
 * scripts/split_dataset.mjs — 按受试者固定 train/val/test 划分并冻结测试集（ACC-18 / ACC-02）
 *
 * 用法：
 *   node scripts/split_dataset.mjs dataset.json --out-dir split/ [--seed 42] [--ratios 0.6,0.2,0.2]
 *   node scripts/split_dataset.mjs --verify split/manifest.json --dataset dataset.json
 *
 * 输入 dataset.json：与 tests/benchmark.mjs 相同的外部数据集格式
 *   { name, version, frames:[{t,au,eyesClosed,stability,quality,subject?}], labels:[{au,tStart,tEnd,subject?,emotion?}] }
 *   （导入器 scripts/import_dataset.mjs 已为每帧/每条标签写入 subject）
 *
 * 规则（ACC-18）：
 *  - 以受试者为最小划分单位：同一受试者的全部帧与标签只进入一个 split，禁止同一受试者跨集合；
 *    因此输入每条 frame/label 都必须带非空 subject（缺失直接退出 2，不能用随机按帧划分替代）。
 *  - 划分顺序由 sha256(`${seed}:${subject}`) 的十六进制摘要决定（与输入顺序无关、可复现）；
 *    split 人数按 ratios 取整并为每个 split 至少保留 1 名受试者（至少需要 3 名受试者）。
 *  - 输出 out-dir/train.json、val.json、test.json 与 manifest.json；清单记录原始数据集
 *    sha256、seed、ratios、受试者→split 映射、各 split 统计与每个 split 文件 sha256
 *    （test.json 的 sha256 即冻结测试集指纹）。
 *  - --verify 重算确定性划分、核对原始数据集 sha256、各 split 文件 sha256 与内容子集，
 *    检测数据漂移、划分篡改或受试者泄漏；通过退出 0，不一致退出 2。
 *
 * 说明：输出均为外部数据工具链。合成夹具只验证划分/冻结/校验逻辑；真实数据仍需合规获取、
 *       伦理审批与预注册，当前仓库不内置任何真实人脸/标注数据（ACC-02 保持进行中）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION } from '../assets/js/version.js';

const USAGE = [
  '用法：node scripts/split_dataset.mjs dataset.json --out-dir split/ [--seed 42] [--ratios 0.6,0.2,0.2]',
  '      node scripts/split_dataset.mjs --verify split/manifest.json --dataset dataset.json',
  '说明：按受试者固定 train/val/test 划分并冻结 test.json SHA-256；每条帧/标签必须带 subject；',
  '      输出 manifest.json 记录原始数据 sha256、seed、assignments 与各 split 文件 sha256；--verify 校验篡改/泄漏。',
].join('\n');
const SCHEMA = 'microx-dataset-split';
const SPLITS = ['train', 'val', 'test'];
const VALUE_FLAGS = new Set(['--out-dir', '--seed', '--ratios', '--verify', '--dataset']);

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

const parsed = { flags: {}, positional: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (VALUE_FLAGS.has(a)) {
    const v = args[i + 1];
    if (v == null || v.startsWith('--') || v.trim() === '') fail(`${a} 需要参数值\n${USAGE}`);
    if (parsed.flags[a] != null) fail(`${a} 重复指定`);
    parsed.flags[a] = v;
    i += 1;
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}\n${USAGE}`);
  } else {
    parsed.positional.push(a);
  }
}
const flagValue = (name) => parsed.flags[name] ?? null;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const round4 = (v) => Math.round(v * 10000) / 10000;
const trimSubject = (v) => (typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()));

function readJsonFile(file, label) {
  let buf;
  try {
    buf = readFileSync(file);
  } catch (err) {
    fail(`无法读取${label}（${file}）：${err?.message || err}`);
  }
  let data;
  try {
    data = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    fail(`${label}不是有效 JSON（${file}）：${err?.message || err}`);
  }
  return { buf, data };
}

function parseRatios(text) {
  const parts = String(text).split(',').map((s) => s.trim());
  const values = parts.map((s) => (s === '' ? NaN : Number(s)));
  if (values.length !== 3 || values.some((v) => !Number.isFinite(v) || v <= 0)) {
    fail('--ratios 必须为 3 个正数且总和为 1（例如 0.6,0.2,0.2）');
  }
  const sum = values.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-6) fail(`--ratios 总和必须为 1（当前 ${round4(sum)}）`);
  return values;
}

function validateDataset(raw, file) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`数据集必须是 JSON 对象（${file}）`);
  if (!Array.isArray(raw.frames) || raw.frames.length === 0) fail('数据集 frames 必须是非空数组');
  if (!Array.isArray(raw.labels)) fail('数据集 labels 必须是数组');
  const frames = raw.frames;
  const labels = raw.labels;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || typeof f !== 'object' || Array.isArray(f)) fail(`frames[${i}] 必须是对象`);
    if (!trimSubject(f.subject)) fail(`frames[${i}] 缺少 subject（无法做受试者级划分；请先用 import_dataset.mjs 导入或补齐受试者 ID）`);
  }
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i];
    if (!l || typeof l !== 'object' || Array.isArray(l)) fail(`labels[${i}] 必须是对象`);
    if (!trimSubject(l.subject)) fail(`labels[${i}] 缺少 subject（无法做受试者级划分以避免泄漏）`);
  }
  const subjectSet = new Set();
  for (const f of frames) subjectSet.add(trimSubject(f.subject));
  for (const l of labels) subjectSet.add(trimSubject(l.subject));
  const subjects = [...subjectSet].sort();
  if (subjects.length < 3) fail(`受试者级 train/val/test 至少需要 3 名受试者（当前 ${subjects.length} 名）`);
  return { frames, labels, subjects };
}

function allocateCounts(n, ratios) {
  let counts = ratios.map((r) => Math.max(1, Math.floor(n * r)));
  let sum = counts.reduce((a, b) => a + b, 0);
  while (sum > n) {
    let idx = -1;
    for (let i = 0; i < 3; i++) if (counts[i] > 1 && (idx < 0 || counts[i] > counts[idx])) idx = i;
    if (idx < 0) break;
    counts[idx] -= 1;
    sum -= 1;
  }
  while (sum < n) {
    let idx = 0;
    let bestRem = -1;
    for (let i = 0; i < 3; i++) {
      const rem = n * ratios[i] - counts[i];
      if (rem > bestRem + 1e-9 || (Math.abs(rem - bestRem) <= 1e-9 && ratios[i] > ratios[idx])) {
        bestRem = rem;
        idx = i;
      }
    }
    counts[idx] += 1;
    sum += 1;
  }
  return counts;
}

function assignmentFor(subjects, seed, ratios) {
  const ordered = subjects
    .map((subject) => ({ subject, digest: createHash('sha256').update(`${seed}:${subject}`, 'utf8').digest('hex') }))
    .sort((a, b) => (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0));
  const counts = allocateCounts(ordered.length, ratios);
  const assignments = {};
  let cursor = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < counts[i]; j++) assignments[ordered[cursor + j].subject] = SPLITS[i];
    cursor += counts[i];
  }
  const sorted = {};
  for (const s of subjects.slice().sort()) sorted[s] = assignments[s];
  return sorted;
}

function positivesByAu(labels) {
  const out = {};
  for (const l of labels) {
    const au = l && l.au != null ? String(l.au).trim() : '';
    if (!au) continue;
    out[au] = (out[au] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function buildWarnings(datasetMeta, totals) {
  const warnings = [];
  if (datasetMeta.syntheticOnly) warnings.push('数据集标记为 syntheticOnly：仅用于划分/冻结工具链与回归冒烟，禁止作为真实准确率证据');
  if (datasetMeta.subjects < 30) warnings.push(`受试者数 ${datasetMeta.subjects} < ACC-18 推荐 ≥30`);
  const lowAu = Object.entries(totals).filter(([, n]) => n < 100);
  for (const [au, n] of lowAu) warnings.push(`${au} 正例事件 ${n} < ACC-18 推荐 ≥100`);
  warnings.push('该清单只固定受试者归属与冻结测试集指纹；真实数据采集需合规许可/伦理审批，评测结论需附样本量、失败样例与改动门禁（ACC-02/ACC-18）');
  return warnings;
}

function subsetBySplit(items, assignments, split) {
  return items.filter((item) => assignments[trimSubject(item.subject)] === split);
}

function splitData(raw, meta, datasetSha, datasetFile, outDir, seed, ratios) {
  const assignments = assignmentFor(meta.subjects, seed, ratios);
  const bySplit = {};
  for (const split of SPLITS) {
    const frames = subsetBySplit(meta.frames, assignments, split);
    const labels = subsetBySplit(meta.labels, assignments, split);
    const subjects = meta.subjects.filter((s) => assignments[s] === split);
    bySplit[split] = { frames, labels, subjects, positivesByAu: positivesByAu(labels) };
  }
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : path.basename(datasetFile, '.json');
  const version = raw.version != null ? raw.version : 'unknown';
  mkdirSync(outDir, { recursive: true });
  const files = {};
  const written = {};
  for (const split of SPLITS) {
    const part = bySplit[split];
    const splitObj = {
      ...raw,
      name: `${name}:${split}`,
      version,
      frames: part.frames,
      labels: part.labels,
      split: {
        schema: SCHEMA,
        version: 1,
        name,
        part: split,
        seed,
        ratios: { train: ratios[0], val: ratios[1], test: ratios[2] },
        datasetSha256: datasetSha,
        subjects: part.subjects,
      },
    };
    const text = JSON.stringify(splitObj, null, 2) + '\n';
    const buf = Buffer.from(text, 'utf8');
    const fileName = `${split}.json`;
    writeFileSync(path.join(outDir, fileName), buf);
    const digest = sha256(buf);
    files[split] = { file: fileName, sha256: digest, bytes: buf.length, frames: part.frames.length, labels: part.labels.length, subjects: part.subjects.length };
    written[split] = { text, digest };
  }
  const allTotals = positivesByAu(meta.labels);
  const datasetMeta = {
    name, version, file: path.basename(datasetFile), sha256: datasetSha,
    syntheticOnly: raw.syntheticOnly === true,
    frames: meta.frames.length, labels: meta.labels.length, subjects: meta.subjects.length,
    positivesByAu: allTotals,
  };
  const manifest = {
    schema: SCHEMA,
    version: 1,
    generatedAt: new Date().toISOString(),
    tool: 'scripts/split_dataset.mjs',
    appVersion: APP_VERSION,
    seed,
    ratios: { train: ratios[0], val: ratios[1], test: ratios[2] },
    strategy: 'subject-level assignment ordered by sha256(`${seed}:${subject}`); all frames and labels of a subject stay in exactly one split; test.json is frozen by sha256',
    dataset: datasetMeta,
    assignments,
    splits: Object.fromEntries(SPLITS.map((s) => [s, {
      subjects: bySplit[s].subjects,
      frames: bySplit[s].frames.length,
      labels: bySplit[s].labels.length,
      positivesByAu: bySplit[s].positivesByAu,
    }])),
    files,
    dataRequirements: { minSubjects: 30, minEventsPerAu: 100 },
    warnings: buildWarnings(datasetMeta, allTotals),
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  const manifestPath = path.join(outDir, 'manifest.json');
  writeFileSync(manifestPath, manifestText, 'utf8');
  return { manifest, manifestText, manifestPath };
}

function verifySplit(manifestPath, datasetFile) {
  const { data: manifest } = readJsonFile(manifestPath, '冻结清单');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('冻结清单必须是 JSON 对象');
  if (manifest.schema !== SCHEMA) fail(`清单 schema 必须为 ${SCHEMA}`);
  if (manifest.version !== 1) fail('清单 version 必须为 1');
  if (typeof manifest.seed !== 'string' || manifest.seed.trim() === '') fail('清单 seed 必须是非空字符串');
  const ratios = manifest.ratios;
  if (!ratios || typeof ratios !== 'object' || Array.isArray(ratios)) fail('清单 ratios 缺失');
  const ratioArr = SPLITS.map((s) => Number(ratios[s]));
  if (ratioArr.some((v) => !Number.isFinite(v) || v <= 0) || Math.abs(ratioArr.reduce((a, b) => a + b, 0) - 1) > 1e-6) {
    fail('清单 ratios 必须为 3 个正数且总和为 1');
  }
  const { buf, data: raw } = readJsonFile(datasetFile, '数据集');
  const meta = validateDataset(raw, datasetFile);
  const datasetSha = sha256(buf);
  if (manifest.dataset?.sha256 !== datasetSha) fail('数据集 sha256 与冻结清单不一致（原始数据已变化或文件不对应）');
  const expected = assignmentFor(meta.subjects, manifest.seed, ratioArr);
  const actual = manifest.assignments;
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) fail('清单 assignments 缺失');
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  const sameKeys = actualKeys.length === expectedKeys.length && actualKeys.every((k, i) => k === expectedKeys[i]);
  if (!sameKeys) fail('清单 assignments 受试者集合与数据集不一致（可能遗漏或多余受试者）');
  for (const s of expectedKeys) {
    if (actual[s] !== expected[s]) fail(`清单 assignments 与确定性划分不一致（受试者 ${s} 被改为 ${actual[s]}，应为 ${expected[s]}）`);
  }
  const baseDir = path.dirname(path.resolve(manifestPath));
  const files = manifest.files;
  if (!files || typeof files !== 'object') fail('清单 files 缺失');
  const checks = {
    datasetSha256: true,
    assignmentsRecomputed: true,
    files: {},
  };
  for (const split of SPLITS) {
    const entry = files[split];
    if (!entry || typeof entry.file !== 'string' || path.basename(entry.file) !== entry.file) fail(`清单 files.${split}.file 非法`);
    const splitPath = path.join(baseDir, entry.file);
    let bufSplit;
    try {
      bufSplit = readFileSync(splitPath);
    } catch (err) {
      fail(`无法读取 ${entry.file}（${splitPath}）：${err?.message || err}`);
    }
    const digest = sha256(bufSplit);
    if (digest !== entry.sha256) fail(`${entry.file} sha256 与冻结清单不一致（划分文件被修改/篡改）`);
    let parsed;
    try {
      parsed = JSON.parse(bufSplit.toString('utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      fail(`${entry.file} 不是有效 JSON：${err?.message || err}`);
    }
    const expectFrames = subsetBySplit(meta.frames, expected, split);
    const expectLabels = subsetBySplit(meta.labels, expected, split);
    const expectSubjects = meta.subjects.filter((s) => expected[s] === split);
    if (!parsed || !Array.isArray(parsed.frames) || !Array.isArray(parsed.labels)) fail(`${entry.file} 缺少 frames/labels 数组`);
    if (JSON.stringify(parsed.frames) !== JSON.stringify(expectFrames)) fail(`${entry.file} 内容与受试者划分不一致（frames 不一致或存在跨集合泄漏）`);
    if (JSON.stringify(parsed.labels) !== JSON.stringify(expectLabels)) fail(`${entry.file} 内容与受试者划分不一致（labels 不一致或存在跨集合泄漏）`);
    if (JSON.stringify(parsed.split?.subjects) !== JSON.stringify(expectSubjects)) fail(`${entry.file} split.subjects 与清单划分不一致`);
    if (parsed.split?.datasetSha256 !== datasetSha) fail(`${entry.file} 的 split.datasetSha256 与原始数据不一致`);
    checks.files[split] = { sha256: digest, frames: expectFrames.length, labels: expectLabels.length, subjects: expectSubjects.length };
  }
  return {
    schema: SCHEMA,
    version: 1,
    ok: true,
    tool: 'scripts/split_dataset.mjs',
    manifest: path.basename(manifestPath),
    dataset: { file: path.basename(datasetFile), sha256: datasetSha, subjects: meta.subjects.length },
    seed: manifest.seed,
    ratios: manifest.ratios,
    checks,
  };
}

try {
  const verifyPath = flagValue('--verify');
  const datasetFlag = flagValue('--dataset');
  if (verifyPath) {
    if (!datasetFlag) fail('--verify 需要同时指定 --dataset dataset.json');
    if (parsed.positional.length > 0) fail('--verify 模式不接受位置参数（请使用 --dataset 指定原始数据集）');
    if (flagValue('--out-dir') || flagValue('--ratios') || flagValue('--seed')) fail('--verify 模式不接受 --out-dir/--seed/--ratios');
    const result = verifySplit(verifyPath, datasetFlag);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exit(0);
  }
  if (datasetFlag) fail('--dataset 仅用于 --verify 模式；划分模式请使用位置参数 dataset.json');
  const datasetFile = parsed.positional[0];
  if (!datasetFile) fail(`缺少数据集路径\n${USAGE}`);
  if (parsed.positional.length > 1) fail('只能指定一个数据集文件');
  const outDir = flagValue('--out-dir');
  if (!outDir) fail(`缺少 --out-dir <输出目录>\n${USAGE}`);
  const seed = flagValue('--seed') ?? '42';
  if (seed.trim() === '') fail('--seed 不能为空');
  const ratios = parseRatios(flagValue('--ratios') ?? '0.6,0.2,0.2');
  const { buf, data: raw } = readJsonFile(datasetFile, '数据集');
  const meta = validateDataset(raw, datasetFile);
  const datasetSha = sha256(buf);
  const out = splitData(raw, meta, datasetSha, datasetFile, outDir, seed, ratios);
  process.stdout.write(out.manifestText);
  process.exit(0);
} catch (err) {
  console.error(err?.message || String(err));
  process.exit(2);
}
