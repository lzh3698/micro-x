/**
 * scripts/lib/split_manifest.mjs — 冻结划分清单消费端校验（ACC-18 / ACC-02，第六十七批）
 *
 * 供 tests/benchmark.mjs 与 scripts/tune_params.mjs 共用的纯 Node 校验：
 *  - 读取 scripts/split_dataset.mjs 生成的 manifest.json（schema microx-dataset-split / version 1）；
 *  - 校验传入数据集字节 sha256 与 manifest.files[part].sha256 一致（冻结指纹）；
 *  - 校验数据集内 split 元数据（schema/part/seed/datasetSha256/subjects）与清单一致；
 *  - 校验 frames/labels 数量与清单一致、受试者集合等于 manifest.splits[part].subjects；
 *  - 校验每名受试者在 manifest.assignments 中确实属于 part（检测跨集合泄漏/改派）。
 *
 * 失败抛出可读 Error（调用方负责退出码 2）；成功返回可写入报告的 frozenSplit 溯源对象。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const SPLIT_SCHEMA = 'microx-dataset-split';
export const SPLIT_PARTS = ['train', 'val', 'test'];

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

const trimSubject = (v) => (typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim()));

export function loadSplitManifest(manifestFile) {
  let buf;
  try {
    buf = readFileSync(manifestFile);
  } catch (err) {
    throw new Error(`无法读取冻结清单（${manifestFile}）：${err?.message || err}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`冻结清单不是有效 JSON（${manifestFile}）：${err?.message || err}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('冻结清单必须是 JSON 对象');
  if (manifest.schema !== SPLIT_SCHEMA) throw new Error(`冻结清单 schema 必须为 ${SPLIT_SCHEMA}`);
  if (manifest.version !== 1) throw new Error('冻结清单 version 必须为 1');
  if (typeof manifest.seed !== 'string' || manifest.seed.trim() === '') throw new Error('冻结清单 seed 必须是非空字符串');
  if (!manifest.ratios || typeof manifest.ratios !== 'object' || Array.isArray(manifest.ratios)) throw new Error('冻结清单 ratios 缺失');
  if (!manifest.dataset || typeof manifest.dataset !== 'object' || typeof manifest.dataset.sha256 !== 'string' || !manifest.dataset.sha256) {
    throw new Error('冻结清单 dataset.sha256 缺失（需由 scripts/split_dataset.mjs 生成）');
  }
  if (!manifest.assignments || typeof manifest.assignments !== 'object' || Array.isArray(manifest.assignments)) throw new Error('冻结清单 assignments 缺失');
  if (!manifest.files || typeof manifest.files !== 'object') throw new Error('冻结清单 files 缺失');
  if (!manifest.splits || typeof manifest.splits !== 'object') throw new Error('冻结清单 splits 缺失');
  return { manifest, bytes: buf };
}

export function verifyFrozenSplit({ manifestFile, part, datasetFile = '', datasetBytes, datasetParsed }) {
  if (!SPLIT_PARTS.includes(part)) throw new Error(`--split-part 只能是 ${SPLIT_PARTS.join('/')}（当前 ${part ?? '未指定'}）`);
  if (!datasetBytes || !datasetParsed) throw new Error('verifyFrozenSplit 需要 datasetBytes 与 datasetParsed');
  const { manifest, bytes: manifestBytes } = loadSplitManifest(manifestFile);
  const fileEntry = manifest.files[part];
  if (!fileEntry || typeof fileEntry !== 'object') throw new Error(`冻结清单 files.${part} 缺失`);
  if (typeof fileEntry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(fileEntry.sha256)) throw new Error(`冻结清单 files.${part}.sha256 非法`);
  const splitEntry = manifest.splits[part];
  if (!splitEntry || typeof splitEntry !== 'object' || !Array.isArray(splitEntry.subjects)) throw new Error(`冻结清单 splits.${part} 缺失或 subjects 非法`);
  if (!Array.isArray(datasetParsed.frames) || !Array.isArray(datasetParsed.labels)) throw new Error('数据集必须包含 frames/labels 数组');

  const actualSha = sha256Hex(datasetBytes);
  if (actualSha !== fileEntry.sha256) {
    throw new Error(`数据集文件${datasetFile ? ` ${path.basename(datasetFile)}` : ''} 的 sha256 与冻结清单 files.${part}.sha256 不一致（不是冻结的 ${part} 划分或文件已被修改）`);
  }

  const splitMeta = datasetParsed.split;
  if (!splitMeta || typeof splitMeta !== 'object') throw new Error(`数据集缺少 split 元数据，无法确认其为冻结划分的 ${part} 子集`);
  if (splitMeta.schema !== manifest.schema) throw new Error(`数据集 split.schema（${splitMeta.schema}）与冻结清单不一致`);
  if (splitMeta.part !== part) throw new Error(`数据集的 split.part（${splitMeta.part}）与 --split-part ${part} 不一致`);
  if (splitMeta.seed !== manifest.seed) throw new Error(`数据集 split.seed（${splitMeta.seed}）与冻结清单 seed 不一致`);
  if (splitMeta.datasetSha256 !== manifest.dataset.sha256) throw new Error('数据集 split.datasetSha256 与冻结清单原始数据 sha256 不一致');

  if (fileEntry.frames !== datasetParsed.frames.length) throw new Error(`frames 数量（${datasetParsed.frames.length}）与冻结清单 files.${part}.frames（${fileEntry.frames}）不一致`);
  if (fileEntry.labels !== datasetParsed.labels.length) throw new Error(`labels 数量（${datasetParsed.labels.length}）与冻结清单 files.${part}.labels（${fileEntry.labels}）不一致`);
  if (splitEntry.frames !== datasetParsed.frames.length) throw new Error(`frames 数量与冻结清单 splits.${part}.frames（${splitEntry.frames}）不一致`);
  if (splitEntry.labels !== datasetParsed.labels.length) throw new Error(`labels 数量与冻结清单 splits.${part}.labels（${splitEntry.labels}）不一致`);

  const expectedSubjects = splitEntry.subjects.slice().sort();
  if (splitMeta.subjects && JSON.stringify(splitMeta.subjects) !== JSON.stringify(expectedSubjects)) {
    throw new Error(`数据集 split.subjects 与冻结清单 splits.${part}.subjects 不一致`);
  }
  const actualSet = new Set();
  for (const f of datasetParsed.frames) {
    const s = trimSubject(f?.subject);
    if (!s) throw new Error(`frames 存在缺少 subject 的记录，无法验证冻结 ${part} 划分`);
    actualSet.add(s);
  }
  for (const l of datasetParsed.labels) {
    const s = trimSubject(l?.subject);
    if (!s) throw new Error(`labels 存在缺少 subject 的记录，无法验证冻结 ${part} 划分`);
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
    frames: datasetParsed.frames.length,
    labels: datasetParsed.labels.length,
    subjects: actualSubjects.length,
  };
}
