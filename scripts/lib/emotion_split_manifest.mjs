/**
 * scripts/lib/emotion_split_manifest.mjs — 情绪样本冻结划分清单消费端校验（ACC-07 / ACC-18，第七十批）
 *
 * 供 scripts/train_emotion_model.mjs 与 scripts/loso_eval.mjs 共用的纯 Node 校验：
 *  - 读取 scripts/split_emotion_dataset.mjs 生成的 manifest.json（schema microx-emotion-split / version 1）；
 *  - 校验传入数据集字节 sha256 / bytes 与 manifest.files[part] 一致（冻结指纹）；
 *  - 校验数据集内 split 元数据（schema/part/seed/datasetSha256/subjects）与清单一致；
 *  - 校验 samples 数量、受试者集合与每名受试者的 assignments 归属，并重算 classCounts；
 *  - 防止训练脚本把冻结 test 划分当作训练/调参数据（泄漏守卫由调用方按 part 执行）。
 *
 * 失败抛出可读 Error（调用方负责退出码 2）；成功返回可写入模型/报告的 frozenSplit 溯源对象。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const EMOTION_SPLIT_SCHEMA = 'microx-emotion-split';
export const EMOTION_SPLIT_PARTS = ['train', 'val', 'test'];

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

const trimSubject = (v) => (typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNonNegInt = (v) => Number.isInteger(v) && v >= 0;

function classCountsOf(samples) {
  const out = {};
  for (const s of samples) {
    const raw = s && s.emotion != null ? String(s.emotion).trim() : '';
    const key = raw || '(missing)';
    out[key] = (out[key] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function sameCounts(a, b) {
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

export function loadEmotionSplitManifest(manifestFile) {
  let buf;
  try {
    buf = readFileSync(manifestFile);
  } catch (err) {
    throw new Error(`无法读取情绪冻结清单（${manifestFile}）：${err?.message || err}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`情绪冻结清单不是有效 JSON（${manifestFile}）：${err?.message || err}`);
  }
  if (!isObj(manifest)) throw new Error('情绪冻结清单必须是 JSON 对象');
  if (manifest.schema !== EMOTION_SPLIT_SCHEMA) throw new Error(`情绪冻结清单 schema 必须为 ${EMOTION_SPLIT_SCHEMA}`);
  if (manifest.version !== 1) throw new Error('情绪冻结清单 version 必须为 1');
  if (typeof manifest.seed !== 'string' || manifest.seed.trim() === '') throw new Error('情绪冻结清单 seed 必须是非空字符串');
  if (!isObj(manifest.ratios)) throw new Error('情绪冻结清单 ratios 缺失');
  const ratioArr = EMOTION_SPLIT_PARTS.map((s) => Number(manifest.ratios[s]));
  if (ratioArr.some((v) => !Number.isFinite(v) || v <= 0) || Math.abs(ratioArr.reduce((a, b) => a + b, 0) - 1) > 1e-6) {
    throw new Error('情绪冻结清单 ratios 必须为 3 个正数且总和为 1');
  }
  if (!isObj(manifest.dataset) || typeof manifest.dataset.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(manifest.dataset.sha256)) {
    throw new Error('情绪冻结清单 dataset.sha256 缺失或非法（需由 scripts/split_emotion_dataset.mjs 生成）');
  }
  if (!isObj(manifest.assignments)) throw new Error('情绪冻结清单 assignments 缺失');
  if (!isObj(manifest.files)) throw new Error('情绪冻结清单 files 缺失');
  if (!isObj(manifest.splits)) throw new Error('情绪冻结清单 splits 缺失');
  for (const part of EMOTION_SPLIT_PARTS) {
    const fe = manifest.files[part];
    if (!isObj(fe)) throw new Error(`情绪冻结清单 files.${part} 缺失`);
    if (typeof fe.file !== 'string' || path.basename(fe.file) !== fe.file) throw new Error(`情绪冻结清单 files.${part}.file 非法`);
    if (typeof fe.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(fe.sha256)) throw new Error(`情绪冻结清单 files.${part}.sha256 非法`);
    if (!isNonNegInt(fe.bytes)) throw new Error(`情绪冻结清单 files.${part}.bytes 非法`);
    if (!isNonNegInt(fe.samples)) throw new Error(`情绪冻结清单 files.${part}.samples 非法`);
    if (!isNonNegInt(fe.subjects)) throw new Error(`情绪冻结清单 files.${part}.subjects 非法`);
    const se = manifest.splits[part];
    if (!isObj(se) || !Array.isArray(se.subjects)) throw new Error(`情绪冻结清单 splits.${part} 缺失或 subjects 非法`);
    if (!isNonNegInt(se.samples)) throw new Error(`情绪冻结清单 splits.${part}.samples 非法`);
    if (!isObj(se.classCounts)) throw new Error(`情绪冻结清单 splits.${part}.classCounts 非法`);
    if (se.subjects.length !== fe.subjects) throw new Error(`情绪冻结清单自相矛盾：files.${part}.subjects 与 splits.${part}.subjects 数量不一致`);
  }
  return { manifest, bytes: buf };
}

export function verifyEmotionFrozenSplit({ manifestFile, part, datasetFile = '', datasetBytes, datasetParsed }) {
  if (!EMOTION_SPLIT_PARTS.includes(part)) throw new Error(`--split-part 只能是 ${EMOTION_SPLIT_PARTS.join('/')}（当前 ${part ?? '未指定'}）`);
  if (!datasetBytes || !datasetParsed) throw new Error('verifyEmotionFrozenSplit 需要 datasetBytes 与 datasetParsed');
  const { manifest, bytes: manifestBytes } = loadEmotionSplitManifest(manifestFile);
  const fileEntry = manifest.files[part];
  const splitEntry = manifest.splits[part];
  if (!isObj(datasetParsed) || !Array.isArray(datasetParsed.samples)) throw new Error('情绪数据集必须为带 samples 数组的 JSON 对象（冻结划分子集）');
  const samples = datasetParsed.samples;
  if (!samples.length) throw new Error('情绪数据集 samples 为空');

  const actualSha = sha256Hex(datasetBytes);
  if (actualSha !== fileEntry.sha256) {
    throw new Error(`情绪数据集文件${datasetFile ? ` ${path.basename(datasetFile)}` : ''} 的 sha256 与冻结清单 files.${part}.sha256 不一致（不是冻结的 ${part} 划分或文件已被修改）`);
  }
  if (datasetBytes.length !== fileEntry.bytes) {
    throw new Error(`情绪数据集文件字节数（${datasetBytes.length}）与冻结清单 files.${part}.bytes（${fileEntry.bytes}）不一致`);
  }

  const splitMeta = datasetParsed.split;
  if (!isObj(splitMeta)) throw new Error(`情绪数据集缺少 split 元数据，无法确认其为冻结划分的 ${part} 子集`);
  if (splitMeta.schema !== manifest.schema) throw new Error(`情绪数据集 split.schema（${splitMeta.schema}）与冻结清单不一致`);
  if (splitMeta.part !== part) throw new Error(`情绪数据集的 split.part（${splitMeta.part}）与 --split-part ${part} 不一致`);
  if (splitMeta.seed !== manifest.seed) throw new Error(`情绪数据集 split.seed（${splitMeta.seed}）与冻结清单 seed 不一致`);
  if (splitMeta.datasetSha256 !== manifest.dataset.sha256) throw new Error('情绪数据集 split.datasetSha256 与冻结清单原始数据 sha256 不一致');

  if (fileEntry.samples !== samples.length) throw new Error(`samples 数量（${samples.length}）与冻结清单 files.${part}.samples（${fileEntry.samples}）不一致`);
  if (splitEntry.samples !== samples.length) throw new Error(`samples 数量与冻结清单 splits.${part}.samples（${splitEntry.samples}）不一致`);

  const expectedSubjects = splitEntry.subjects.slice().sort();
  if (splitMeta.subjects != null && (!Array.isArray(splitMeta.subjects) || JSON.stringify(splitMeta.subjects) !== JSON.stringify(expectedSubjects))) {
    throw new Error(`情绪数据集 split.subjects 与冻结清单 splits.${part}.subjects 不一致`);
  }
  const actualSet = new Set();
  for (let i = 0; i < samples.length; i++) {
    const s = trimSubject(samples[i]?.subject);
    if (!s) throw new Error(`samples[${i}] 缺少 subject，无法验证冻结 ${part} 划分`);
    actualSet.add(s);
  }
  const actualSubjects = [...actualSet].sort();
  if (JSON.stringify(actualSubjects) !== JSON.stringify(expectedSubjects)) {
    throw new Error(`受试者集合与冻结清单 splits.${part}.subjects 不一致（缺少或多出受试者）`);
  }
  for (const s of actualSubjects) {
    if (manifest.assignments[s] !== part) {
      throw new Error(`受试者 ${s} 在冻结清单 assignments 中属于 ${manifest.assignments[s] ?? '未分配'} 而非冻结的 ${part}（跨集合泄漏或清单被改派）`);
    }
  }
  const counts = classCountsOf(samples);
  if (!sameCounts(counts, splitEntry.classCounts)) {
    throw new Error(`samples 的 classCounts 与冻结清单 splits.${part}.classCounts 不一致（样本被修改/替换或类别归属被改动）`);
  }

  return {
    schema: manifest.schema,
    version: manifest.version,
    part,
    verified: true,
    manifest: path.basename(manifestFile),
    manifestSha256: sha256Hex(manifestBytes),
    seed: manifest.seed,
    ratios: manifest.ratios,
    datasetName: manifest.dataset.name ?? null,
    datasetVersion: manifest.dataset.version ?? null,
    originalDatasetSha256: manifest.dataset.sha256,
    splitSha256: fileEntry.sha256,
    splitBytes: fileEntry.bytes,
    samples: samples.length,
    subjects: actualSubjects.length,
    classCounts: counts,
  };
}
