/**
 * tests/frozen_split_tools.mjs — ACC-18 / ACC-02：冻结测试集消费端校验与调参防泄漏守卫回归（纯 Node）
 *
 * 覆盖（全部为合成夹具，仅验证工具链）：
 *  - tests/benchmark.mjs --split-manifest/--split-part：冻结 test 校验通过并写入 dataset.frozenSplit 溯源
 *    （manifestSha256、seed、ratios、原始数据/split sha256、frames/labels/subjects）；不带参数行为不变；
 *  - scripts/tune_params.mjs --split-manifest/--split-part：train/val 可调参并写入 dataset.frozenSplit 与
 *    recommendedConfig.dataset.frozenSplit，--out 与 stdout 一致；
 *  - 冻结测试集守卫：tune_params 对 --split-part test 直接退出 2，不输出报告、不写 --out；
 *  - CLI 非法组合/缺失参数/文件不匹配/篡改 split 文件均退出 2；
 *  - 清单内容篡改：schema/version、frames 计数、split.subjects、assignments 改派、重算哈希后 split.part 不符均退出 2；
 *  - scripts/subject_eval.mjs（第六十八批）--split-manifest/--split-part：冻结 test 校验通过、报告 frozenSplit 溯源与
 *    受试者名单对齐且无参数行为不变；非法组合/缺值/目录/多文件/不匹配 part/篡改文件/未知参数退出 2；--help 退出 0。
 * 说明：合成夹具只证明冻结校验/防泄漏管线工作，不代表真实数据集指标或真实调参结论。
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPLIT = path.join(ROOT, 'scripts', 'split_dataset.mjs');
const TUNE = path.join(ROOT, 'scripts', 'tune_params.mjs');
const BENCH = path.join(ROOT, 'tests', 'benchmark.mjs');
const SUBJ = path.join(ROOT, 'scripts', 'subject_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const exec = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024 });
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function makeDataset(n = 12) {
  const frames = [];
  const labels = [];
  for (let i = 1; i <= n; i++) {
    const subject = `S${String(i).padStart(2, '0')}`;
    for (let k = 0; k < 4; k++) {
      frames.push({
        t: Number((i + k * 0.1).toFixed(2)),
        au: { AU4: k === 1 ? 0.8 : 0.05, AU12: k === 2 ? 0.7 : 0.02 },
        eyesClosed: 0, stability: 1, quality: 0.95, subject,
      });
    }
    labels.push({ au: 'AU4', tStart: Number((i + 0.1).toFixed(2)), tEnd: Number((i + 0.3).toFixed(2)), subject, emotion: i % 2 ? 'anger' : 'joy' });
    labels.push({ au: 'AU12', tStart: Number((i + 0.2).toFixed(2)), tEnd: Number((i + 0.4).toFixed(2)), subject });
  }
  return { name: 'guard-fixture', version: 'v1', syntheticOnly: true, frames, labels };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-guard-'));
try {
  const dsPath = path.join(tmp, 'dataset.json');
  fs.writeFileSync(dsPath, JSON.stringify(makeDataset(12)), 'utf8');
  const splitDir = path.join(tmp, 'split');
  const splitRun = exec(SPLIT, [dsPath, '--out-dir', splitDir, '--seed', 'guard-A', '--ratios', '0.5,0.25,0.25']);
  const manifestPath = path.join(splitDir, 'manifest.json');
  const manifest = splitRun.status === 0 ? readJson(manifestPath) : null;
  const manifestSha = manifest ? sha256(fs.readFileSync(manifestPath)) : null;
  const testFile = path.join(splitDir, 'test.json');
  const valFile = path.join(splitDir, 'val.json');
  const trainFile = path.join(splitDir, 'train.json');

  // 1) benchmark 消费冻结 test
  try {
    if (splitRun.status !== 0) throw new Error(`前置 split 失败：${splitRun.status} ${splitRun.stderr}`);
    const r = exec(BENCH, [testFile, '--split-manifest', manifestPath, '--split-part', 'test']);
    if (r.status !== 0) throw new Error(`benchmark 退出码=${r.status} stderr=${r.stderr}`);
    const rep = JSON.parse(r.stdout);
    const fsMeta = rep.dataset.frozenSplit;
    const ok = fsMeta && fsMeta.schema === 'microx-dataset-split' && fsMeta.version === 1
      && fsMeta.part === 'test' && fsMeta.verified === true
      && fsMeta.manifest === 'manifest.json' && fsMeta.manifestSha256 === manifestSha
      && fsMeta.seed === 'guard-A' && fsMeta.ratios?.train === 0.5 && fsMeta.ratios?.val === 0.25 && fsMeta.ratios?.test === 0.25
      && fsMeta.originalDatasetSha256 === manifest.dataset.sha256
      && fsMeta.splitSha256 === manifest.files.test.sha256
      && fsMeta.frames === 12 && fsMeta.labels === 6 && fsMeta.subjects === 3
      && fsMeta.datasetName === 'guard-fixture' && fsMeta.datasetVersion === 'v1'
      && rep.dataset.sha256 === manifest.files.test.sha256 && rep.dataset.subjectAware === true && rep.dataset.subjectCount === 3
      && rep.metrics && Array.isArray(rep.predictions);
    if (!ok) throw new Error(`frozenSplit/报告字段异常：${JSON.stringify({ frozenSplit: fsMeta, dataset: rep.dataset })}`);
    const r0 = exec(BENCH, [testFile]);
    if (r0.status !== 0) throw new Error(`无 split 参数 benchmark 失败：${r0.status}`);
    const rep0 = JSON.parse(r0.stdout);
    if ('frozenSplit' in rep0.dataset) throw new Error('未指定 --split-manifest 时不应出现 frozenSplit');
    check('benchmark 冻结 test 校验：--split-manifest/--split-part 通过并写入 dataset.frozenSplit 溯源；无参数行为不变', true);
  } catch (err) {
    check('benchmark 冻结 test 校验：--split-manifest/--split-part 通过并写入 dataset.frozenSplit 溯源；无参数行为不变', false, String(err.message || err));
  }

  // 2) tune_params 消费冻结 train / val
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const outFile = path.join(tmp, 'tune-val.json');
    const r = exec(TUNE, [valFile, '--split-manifest', manifestPath, '--split-part', 'val', '--sens', '1', '--out', outFile]);
    if (r.status !== 0) throw new Error(`tune val 退出码=${r.status} stderr=${r.stderr}`);
    const rep = JSON.parse(r.stdout);
    const fsMeta = rep.dataset.frozenSplit;
    const saved = readJson(outFile);
    const ok = fsMeta && fsMeta.part === 'val' && fsMeta.verified === true && fsMeta.manifestSha256 === manifestSha
      && fsMeta.splitSha256 === manifest.files.val.sha256 && fsMeta.originalDatasetSha256 === manifest.dataset.sha256
      && fsMeta.seed === 'guard-A' && fsMeta.frames === 12 && fsMeta.labels === 6 && fsMeta.subjects === 3
      && rep.recommendedConfig?.dataset?.frozenSplit?.part === 'val' && rep.recommendedConfig?.dataset?.frozenSplit?.verified === true
      && rep.dataset.syntheticOnly === false && Array.isArray(rep.results) && rep.results.length === 1
      && rep.results[0].sensitivity === 1 && JSON.stringify(saved) === JSON.stringify(rep);
    if (!ok) throw new Error(`tune val 报告异常：${JSON.stringify({ dataset: rep.dataset, best: rep.best, results: rep.results?.length })}`);
    const rt = exec(TUNE, [trainFile, '--split-manifest', manifestPath, '--split-part', 'train', '--sens', '1']);
    if (rt.status !== 0) throw new Error(`tune train 退出码=${rt.status} stderr=${rt.stderr}`);
    const repT = JSON.parse(rt.stdout);
    if (repT.dataset.frozenSplit?.part !== 'train' || repT.dataset.frozenSplit?.splitSha256 !== manifest.files.train.sha256 || repT.dataset.frozenSplit?.verified !== true) {
      throw new Error(`tune train frozenSplit 异常：${JSON.stringify(repT.dataset.frozenSplit)}`);
    }
    check('tune_params 冻结 train/val 可调参并写入 dataset.frozenSplit 与 recommendedConfig.dataset.frozenSplit，--out 与 stdout 一致', true);
  } catch (err) {
    check('tune_params 冻结 train/val 可调参并写入 dataset.frozenSplit 与 recommendedConfig.dataset.frozenSplit，--out 与 stdout 一致', false, String(err.message || err));
  }

  // 3) tune_params 冻结测试集守卫
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const badOut = path.join(tmp, 'tune-test-should-not-exist.json');
    const r = exec(TUNE, [testFile, '--split-manifest', manifestPath, '--split-part', 'test', '--sens', '1', '--ablate', '--out', badOut]);
    if (r.status !== 2) throw new Error(`--split-part test 应退出 2，实际 ${r.status} stderr=${r.stderr}`);
    if (!/冻结测试集/.test(r.stderr) || !/禁止用于调参/.test(r.stderr)) throw new Error(`stderr 未说明冻结测试集禁止调参：${r.stderr}`);
    if (String(r.stdout || '').trim() !== '') throw new Error('拒绝时不应输出调优报告到 stdout');
    if (fs.existsSync(badOut)) throw new Error('拒绝时不应写出 --out 文件');
    check('冻结测试集守卫：tune_params --split-part test 直接退出 2、不输出报告且不写 --out', true);
  } catch (err) {
    check('冻结测试集守卫：tune_params --split-part test 直接退出 2、不输出报告且不写 --out', false, String(err.message || err));
  }

  // 4) CLI 非法组合/缺失参数/不匹配/篡改 split 文件
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const bad = [];
    const expect2 = (label, script, args, re) => {
      const r = exec(script, args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 200) });
    };
    const tamperedVal = path.join(tmp, 'val-tampered.json');
    const valObj = readJson(valFile);
    valObj.frames[0].t += 0.01;
    fs.writeFileSync(tamperedVal, JSON.stringify(valObj, null, 2) + '\n', 'utf8');

    expect2('bench part=val 用在 test 文件', BENCH, [testFile, '--split-manifest', manifestPath, '--split-part', 'val'], /files\.val\.sha256 不一致/);
    expect2('bench part=test 用在 val 文件', BENCH, [valFile, '--split-manifest', manifestPath, '--split-part', 'test'], /files\.test\.sha256 不一致/);
    expect2('bench 非法 part', BENCH, [testFile, '--split-manifest', manifestPath, '--split-part', 'bogus'], /--split-part 只能是 train\/val\/test/);
    expect2('bench 只有 --split-part', BENCH, [testFile, '--split-part', 'test'], /--split-part 需要与 --split-manifest 同时使用/);
    expect2('bench 只有 --split-manifest', BENCH, [testFile, '--split-manifest', manifestPath], /--split-manifest 需要同时指定 --split-part/);
    expect2('bench --split-manifest 无数据集', BENCH, ['--split-manifest', manifestPath, '--split-part', 'test'], /需要同时指定外部数据集文件/);
    expect2('bench --split-manifest 缺值', BENCH, [testFile, '--split-manifest'], /--split-manifest 需要参数值/);
    expect2('bench 清单不存在', BENCH, [testFile, '--split-manifest', path.join(tmp, 'nope.json'), '--split-part', 'test'], /无法读取冻结清单/);
    expect2('bench 未知参数', BENCH, [testFile, '--bogus'], /未知参数 --bogus/);
    expect2('tune 只有 --split-part', TUNE, [valFile, '--split-part', 'val', '--sens', '1'], /--split-part 需要与 --split-manifest 同时使用/);
    expect2('tune 只有 --split-manifest', TUNE, [valFile, '--split-manifest', manifestPath, '--sens', '1'], /--split-manifest 需要同时指定 --split-part/);
    expect2('tune 非法 part', TUNE, [valFile, '--split-manifest', manifestPath, '--split-part', 'bogus', '--sens', '1'], /--split-part 只能是 train\/val\/test/);
    expect2('tune 内置合成集不支持清单', TUNE, ['--split-manifest', manifestPath, '--split-part', 'val'], /只能用于外部数据集文件/);
    expect2('tune --split-manifest 缺值', TUNE, [valFile, '--split-part', 'val', '--sens', '1', '--split-manifest'], /缺少 --split-manifest 的参数值/);
    expect2('tune 篡改 val 文件', TUNE, [tamperedVal, '--split-manifest', manifestPath, '--split-part', 'val', '--sens', '1'], /files\.val\.sha256 不一致/);
    if (bad.length) throw new Error(JSON.stringify(bad));
    check('CLI 校验：benchmark/tune 非法组合、缺失参数、不匹配 part、清单不存在、未知参数、篡改 split 文件均退出 2', true);
  } catch (err) {
    check('CLI 校验：benchmark/tune 非法组合、缺失参数、不匹配 part、清单不存在、未知参数、篡改 split 文件均退出 2', false, String(err.message || err));
  }

  // 5) 清单内容篡改检测（通过 benchmark 消费端触发）
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const bad2 = [];
    const writeManifest = (name, patch) => {
      const copy = JSON.parse(JSON.stringify(manifest));
      patch(copy);
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(copy, null, 2) + '\n', 'utf8');
      return p;
    };
    const expectManifestFail = (label, manifestFile, datasetFile, re) => {
      const r = exec(BENCH, [datasetFile, '--split-manifest', manifestFile, '--split-part', 'test']);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad2.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 220) });
    };
    expectManifestFail('schema 篡改', writeManifest('m-bad-schema.json', (m) => { m.schema = 'other'; }), testFile, /冻结清单 schema 必须为 microx-dataset-split/);
    expectManifestFail('version 篡改', writeManifest('m-bad-version.json', (m) => { m.version = 2; }), testFile, /冻结清单 version 必须为 1/);
    expectManifestFail('files.test.frames 计数篡改', writeManifest('m-bad-count.json', (m) => { m.files.test.frames += 1; }), testFile, /files\.test\.frames/);
    expectManifestFail('splits.test.subjects 删除受试者', writeManifest('m-bad-subjects.json', (m) => { m.splits.test.subjects = m.splits.test.subjects.slice(1); }), testFile, /split\.subjects 与冻结清单 splits\.test\.subjects 不一致/);
    expectManifestFail('assignments 改派受试者', writeManifest('m-bad-assign.json', (m) => {
      const s = m.splits.test.subjects[0];
      m.assignments[s] = 'train';
    }), testFile, /assignments 中属于 train 而非冻结的 test/);

    // 重算文件哈希但把 split.part 改为 train：哈希通过后仍被 split.part 检测拦截
    const wrongPartFile = path.join(tmp, 'test-wrong-part.json');
    const wrongPartObj = readJson(testFile);
    wrongPartObj.split.part = 'train';
    const wrongBuf = Buffer.from(JSON.stringify(wrongPartObj, null, 2) + '\n', 'utf8');
    fs.writeFileSync(wrongPartFile, wrongBuf);
    const manifestRehash = writeManifest('m-rehash-wrong-part.json', (m) => {
      m.files.test.sha256 = sha256(wrongBuf);
      m.files.test.bytes = wrongBuf.length;
    });
    expectManifestFail('重算哈希后 split.part 不符', manifestRehash, wrongPartFile, /split\.part.*与 --split-part test 不一致/);

    if (bad2.length) throw new Error(JSON.stringify(bad2));
    check('清单内容篡改：schema/version、frames 计数、split.subjects、assignments 改派、重算哈希后 split.part 不符均退出 2', true);
  } catch (err) {
    check('清单内容篡改：schema/version、frames 计数、split.subjects、assignments 改派、重算哈希后 split.part 不符均退出 2', false, String(err.message || err));
  }

  // 6) subject_eval 消费冻结 test（第六十八批）
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const r = exec(SUBJ, [testFile, '--split-manifest', manifestPath, '--split-part', 'test']);
    if (r.status !== 0) throw new Error(`subject_eval 退出码=${r.status} stderr=${r.stderr}`);
    const rep = JSON.parse(r.stdout);
    const fsMeta = rep.frozenSplit;
    const expectedSubs = manifest.splits.test.subjects.slice().sort();
    const actualSubs = rep.subjects.map((s) => s.subject).sort();
    const ok = fsMeta && fsMeta.schema === 'microx-dataset-split' && fsMeta.version === 1
      && fsMeta.part === 'test' && fsMeta.verified === true
      && fsMeta.manifest === 'manifest.json' && fsMeta.manifestSha256 === manifestSha
      && fsMeta.seed === 'guard-A' && fsMeta.ratios?.test === 0.25 && fsMeta.ratios?.train === 0.5
      && fsMeta.originalDatasetSha256 === manifest.dataset.sha256
      && fsMeta.splitSha256 === manifest.files.test.sha256
      && fsMeta.frames === 12 && fsMeta.labels === 6 && fsMeta.subjects === 3
      && fsMeta.datasetName === 'guard-fixture' && fsMeta.datasetVersion === 'v1'
      && rep.subjectCount === 3 && JSON.stringify(actualSubs) === JSON.stringify(expectedSubs)
      && rep.micro && Number.isFinite(rep.micro.f1) && rep.fairness && rep.worstSubject
      && /冻结划分=test/.test(r.stderr || '');
    if (!ok) throw new Error(`subject_eval frozenSplit/报告异常：${JSON.stringify({ frozenSplit: fsMeta, subjectCount: rep.subjectCount, subs: actualSubs, stderr: r.stderr })}`);
    const r0 = exec(SUBJ, [testFile]);
    if (r0.status !== 0) throw new Error(`subject_eval 无 split 参数失败：${r0.status} ${r0.stderr}`);
    const rep0 = JSON.parse(r0.stdout);
    if ('frozenSplit' in rep0) throw new Error('subject_eval 未指定 --split-manifest 时不应出现 frozenSplit');
    check('subject_eval 冻结 test 校验：--split-manifest/--split-part 通过、报告 frozenSplit 溯源且受试者名单对齐；无参数行为不变', true);
  } catch (err) {
    check('subject_eval 冻结 test 校验：--split-manifest/--split-part 通过、报告 frozenSplit 溯源且受试者名单对齐；无参数行为不变', false, String(err.message || err));
  }

  // 7) subject_eval CLI 校验与 --help（第六十八批）
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const bad3 = [];
    const expect2 = (label, args, re) => {
      const r = exec(SUBJ, args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad3.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 220) });
    };
    const tamperedEvalVal = path.join(tmp, 'eval-val-tampered.json');
    const evalValObj = readJson(valFile);
    evalValObj.frames[0].t += 0.01;
    fs.writeFileSync(tamperedEvalVal, JSON.stringify(evalValObj, null, 2) + '\n', 'utf8');
    expect2('只有 --split-part', [testFile, '--split-part', 'test'], /--split-part 需要与 --split-manifest 同时使用/);
    expect2('只有 --split-manifest', [testFile, '--split-manifest', manifestPath], /--split-manifest 需要同时指定 --split-part/);
    expect2('非法 part', [testFile, '--split-manifest', manifestPath, '--split-part', 'bogus'], /--split-part 只能是 train\/val\/test/);
    expect2('--split-manifest 缺值', [testFile, '--split-part', 'test', '--split-manifest'], /--split-manifest 需要参数值/);
    expect2('--split-part 缺值', [testFile, '--split-manifest', manifestPath, '--split-part'], /--split-part 需要参数值/);
    expect2('--dir 不支持冻结清单', ['--dir', splitDir, '--split-manifest', manifestPath, '--split-part', 'test'], /需要且只能指定一个外部数据集文件/);
    expect2('多文件不支持冻结清单', [testFile, valFile, '--split-manifest', manifestPath, '--split-part', 'test'], /需要且只能指定一个外部数据集文件/);
    expect2('无数据集', ['--split-manifest', manifestPath, '--split-part', 'test'], /需要且只能指定一个外部数据集文件/);
    expect2('文件与 part 不匹配', [testFile, '--split-manifest', manifestPath, '--split-part', 'val'], /files\.val\.sha256 不一致/);
    expect2('篡改 split 文件', [tamperedEvalVal, '--split-manifest', manifestPath, '--split-part', 'val'], /files\.val\.sha256 不一致/);
    expect2('清单不存在', [testFile, '--split-manifest', path.join(tmp, 'nope.json'), '--split-part', 'test'], /无法读取冻结清单/);
    expect2('未知参数', [testFile, '--bogus'], /未知参数 --bogus/);
    const help = exec(SUBJ, ['--help']);
    if (help.status !== 0 || !/--split-manifest/.test(help.stdout || '') || !/--split-part/.test(help.stdout || '')) {
      bad3.push({ label: '--help', status: help.status, stdout: (help.stdout || '').slice(0, 200) });
    }
    if (bad3.length) throw new Error(JSON.stringify(bad3));
    check('subject_eval CLI 校验：非法组合/缺值、--dir/多文件/无数据集、part 不匹配、篡改文件、清单不存在、未知参数均退出 2；--help 退出 0', true);
  } catch (err) {
    check('subject_eval CLI 校验：非法组合/缺值、--dir/多文件/无数据集、part 不匹配、篡改文件、清单不存在、未知参数均退出 2；--help 退出 0', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 冻结测试集消费端校验与调参防泄漏守卫回归（ACC-18 / ACC-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
