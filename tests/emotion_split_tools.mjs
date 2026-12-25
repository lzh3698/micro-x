/**
 * tests/emotion_split_tools.mjs — ACC-07 / ACC-18：情绪样本数据集受试者级固定划分与冻结测试集回归（纯 Node）
 *
 * 覆盖（全部为合成夹具，仅验证工具链）：
 *  - 12 名受试者 8 类情绪样本按 0.5/0.25/0.25 分 6/3/3；同一受试者不跨集合；
 *    独立重算 sha256(seed:subject) 排序；清单/文件 sha256、classCounts、原字段保留与警告完整；
 *  - 固定种子可复现、不同种子改变归属；train.json 可被 train_emotion_model 读取训练，
 *    test.json 可被 loso_eval 读取（3 折 LOSO）；
 *  - --verify 通过（原始数据 sha256、确定性 assignments、三个 split 文件 sha256 与内容子集）；
 *  - 篡改检测：原始数据变化、test.json 修改、assignments 改派、重算哈希后注入跨集合样本均退出 2；
 *  - 非法输入/参数：缺参、坏 JSON、缺 subject、受试者不足、非法比例、未知参数、verify 缺 dataset、
 *    verify 带位置参数均退出 2；--help 退出 0；
 *  - 小样本边界 3 人（1/1/1）与 4 人（2/1/1），以及 samples 为顶层数组的输入/verify；
 *  - 冻结消费（第七十批）：train_emotion_model 仅允许 --split-part train|val 并写入 frozenSplit 溯源，
 *    test 直接退出 2 且不写 --out；loso_eval 三个 part 均可校验评测并写入 dataset.frozenSplit 与防泄漏警告；
 *    缺值/未成对/重复/非法 part/synthetic 混用/篡改/split.part 不符/assignments 改派/classCounts 不一致均退出 2。
 * 说明：合成夹具只验证划分/冻结/校验工具链，不代表真实情绪识别准确率或泛化结论。
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPLIT = path.join(ROOT, 'scripts', 'split_emotion_dataset.mjs');
const TRAIN = path.join(ROOT, 'scripts', 'train_emotion_model.mjs');
const LOSO = path.join(ROOT, 'scripts', 'loso_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const exec = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024 });
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const EMOTIONS = ['joy', 'sadness', 'anger', 'fear', 'surprise', 'disgust', 'contempt', 'anxiety'];

function makeDataset(n = 12, perClass = 2) {
  const samples = [];
  for (let i = 1; i <= n; i++) {
    const subject = `E${String(i).padStart(2, '0')}`;
    for (let ei = 0; ei < EMOTIONS.length; ei++) {
      for (let k = 0; k < perClass; k++) {
        const au = {};
        for (let a = 1; a <= 16; a++) {
          const active = a === ((ei % 16) + 1) || a === (((ei * 3 + 1) % 16) + 1);
          au[`AU${a}`] = active ? Number((0.45 + 0.1 * (k === 0 ? 1 : -1) + 0.01 * ei).toFixed(4)) : 0.02;
        }
        samples.push({
          au,
          emotion: EMOTIONS[ei],
          subject,
          session: `sess-${i}`,
          sampleId: `${subject}-${EMOTIONS[ei]}-${k}`,
        });
      }
    }
  }
  return { name: 'emotion-split-fixture', version: 'v1', syntheticOnly: true, license: 'synthetic-fixture-only', samples };
}

function hashAssignment(subjects, seed, counts) {
  const ordered = subjects
    .map((s) => ({ s, d: createHash('sha256').update(`${seed}:${s}`, 'utf8').digest('hex') }))
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
  const out = {};
  let cur = 0;
  ['train', 'val', 'test'].forEach((part, i) => {
    for (let j = 0; j < counts[i]; j++) out[ordered[cur + j].s] = part;
    cur += counts[i];
  });
  return out;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-emo-split-'));
try {
  const dsPath = path.join(tmp, 'emotion-dataset.json');
  const ds = makeDataset(12);
  fs.writeFileSync(dsPath, JSON.stringify(ds), 'utf8');
  const splitDir = path.join(tmp, 'split');
  const splitRun = exec(SPLIT, [dsPath, '--out-dir', splitDir, '--seed', 'emo-A', '--ratios', '0.5,0.25,0.25']);
  const manifestPath = path.join(splitDir, 'manifest.json');
  const manifest = splitRun.status === 0 ? readJson(manifestPath) : null;
  const trainFile = path.join(splitDir, 'train.json');
  const valFile = path.join(splitDir, 'val.json');
  const testFile = path.join(splitDir, 'test.json');

  // 1) 主划分：12 人 → 6/3/3，不跨集合、确定性哈希、清单/文件 sha/classCounts/警告
  try {
    if (splitRun.status !== 0) throw new Error(`split 退出码=${splitRun.status} stderr=${splitRun.stderr}`);
    const train = readJson(trainFile);
    const val = readJson(valFile);
    const test = readJson(testFile);
    const allSubjects = ds.samples.map((s) => s.subject);
    const expected = hashAssignment([...new Set(allSubjects)].sort(), 'emo-A', [6, 3, 3]);
    const sets = ['train', 'val', 'test'].map((p) => manifest.splits[p].subjects.slice().sort());
    const flat = sets.flat();
    const disjoint = flat.length === 12 && new Set(flat).size === 12;
    const subjectCountsOk = sets[0].length === 6 && sets[1].length === 3 && sets[2].length === 3;
    const files = { train, val, test };
    const contentsOk = ['train', 'val', 'test'].every((p) => {
      const f = files[p];
      const entry = manifest.files[p];
      const fileSha = sha256(fs.readFileSync(path.join(splitDir, entry.file)));
      const subOk = f.samples.length === entry.samples && f.samples.every((s) => expected[s.subject] === p);
      const classOk = EMOTIONS.every((e) => f.samples.filter((s) => s.emotion === e).length === manifest.splits[p].classCounts[e]);
      return fileSha === entry.sha256 && entry.bytes === fs.statSync(path.join(splitDir, entry.file)).size
        && f.name === `emotion-split-fixture:${p}` && f.version === 'v1' && f.syntheticOnly === true && f.license === 'synthetic-fixture-only'
        && f.split?.schema === 'microx-emotion-split' && f.split?.part === p && f.split?.seed === 'emo-A'
        && f.split?.datasetSha256 === sha256(fs.readFileSync(dsPath))
        && JSON.stringify(f.split?.subjects) === JSON.stringify(setz(sets, p)) && subOk && classOk;
    });
    function setz(all, p) { return p === 'train' ? all[0] : p === 'val' ? all[1] : all[2]; }
    const manifestAssignOk = Object.keys(expected).length === 12 && Object.entries(expected).every(([s, p]) => manifest.assignments[s] === p)
      && manifest.schema === 'microx-emotion-split' && manifest.version === 1 && manifest.tool === 'scripts/split_emotion_dataset.mjs'
      && manifest.dataset.sha256 === sha256(fs.readFileSync(dsPath)) && manifest.dataset.samples === 192 && manifest.dataset.subjects === 12
      && manifest.dataRequirements.minSubjects === 30 && manifest.dataRequirements.minPerClass === 30
      && manifest.warnings.some((w) => /syntheticOnly/.test(w)) && manifest.warnings.some((w) => /受试者数 12 < ACC-18/.test(w))
      && EMOTIONS.every((e) => manifest.warnings.some((w) => w.includes(`${e} 样本 24 < ACC-07/ACC-18`)));
    const ok = subjectCountsOk && disjoint && contentsOk && manifestAssignOk
      && train.samples.length === 96 && val.samples.length === 48 && test.samples.length === 48
      && manifest.splits.train.classCounts.joy === 12 && manifest.splits.val.classCounts.joy === 6 && manifest.splits.test.classCounts.joy === 6;
    if (!ok) throw new Error(JSON.stringify({ subjectCountsOk, disjoint, contentsOk, manifestAssignOk, counts: [train.samples.length, val.samples.length, test.samples.length] }));
    check('受试者划分：12 人→6/3/3、同受试者不跨集合、确定性哈希顺序、split/清单 sha256 与 classCounts/警告完整、原字段保留', true);
  } catch (err) {
    check('受试者划分：12 人→6/3/3、同受试者不跨集合、确定性哈希顺序、split/清单 sha256 与 classCounts/警告完整、原字段保留', false, String(err.message || err));
  }

  // 2) 可复现/异种子 + 下游训练/LOSO 可读
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const dir2 = path.join(tmp, 'split-same-seed');
    const r2 = exec(SPLIT, [dsPath, '--out-dir', dir2, '--seed', 'emo-A', '--ratios', '0.5,0.25,0.25']);
    if (r2.status !== 0) throw new Error(`同种子 split 失败：${r2.status} ${r2.stderr}`);
    const m2 = readJson(path.join(dir2, 'manifest.json'));
    const same = JSON.stringify(m2.assignments) === JSON.stringify(manifest.assignments)
      && JSON.stringify(m2.files) === JSON.stringify(manifest.files)
      && JSON.stringify(m2.splits) === JSON.stringify(manifest.splits);
    const dir3 = path.join(tmp, 'split-other-seed');
    const r3 = exec(SPLIT, [dsPath, '--out-dir', dir3, '--seed', 'emo-B', '--ratios', '0.5,0.25,0.25']);
    if (r3.status !== 0) throw new Error(`异种子 split 失败：${r3.status} ${r3.stderr}`);
    const m3 = readJson(path.join(dir3, 'manifest.json'));
    const changed = JSON.stringify(m3.assignments) !== JSON.stringify(manifest.assignments)
      && JSON.stringify(m3.files) !== JSON.stringify(manifest.files);
    const modelOut = path.join(tmp, 'emotion-model.json');
    const rt = exec(TRAIN, [trainFile, '--out', modelOut, '--epochs', '5', '--hidden', '4']);
    if (rt.status !== 0) throw new Error(`train_emotion_model 读取 train.json 失败：${rt.status} ${rt.stderr}`);
    const model = readJson(modelOut);
    const losoOut = path.join(tmp, 'loso-test.json');
    const rl = exec(LOSO, [testFile, '--out', losoOut, '--epochs', '3', '--hidden', '4']);
    if (rl.status !== 0) throw new Error(`loso_eval 读取 test.json 失败：${rl.status} ${rl.stderr}`);
    const loso = readJson(losoOut);
    const ok = same && changed && model && typeof model === 'object'
      && loso.folds.length === 3 && loso.aggregate.testedSamples === 48 && loso.dataset.samples === 48 && loso.dataset.subjects === 3;
    if (!ok) throw new Error(JSON.stringify({ same, changed, modelKeys: Object.keys(model || {}), losoFolds: loso.folds?.length, aggregate: loso.aggregate }));
    check('固定种子可复现、不同种子改变归属；train.json 可训练、test.json 可作 3 折 LOSO（48 样本/3 受试者）', true);
  } catch (err) {
    check('固定种子可复现、不同种子改变归属；train.json 可训练、test.json 可作 3 折 LOSO（48 样本/3 受试者）', false, String(err.message || err));
  }

  // 3) --verify 通过 + 四类篡改拒绝
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const rv = exec(SPLIT, ['--verify', manifestPath, '--dataset', dsPath]);
    if (rv.status !== 0) throw new Error(`verify 退出码=${rv.status} stderr=${rv.stderr}`);
    const vr = JSON.parse(rv.stdout);
    const verifyOk = vr.ok === true && vr.schema === 'microx-emotion-split' && vr.seed === 'emo-A'
      && vr.dataset.sha256 === manifest.dataset.sha256 && vr.dataset.subjects === 12 && vr.dataset.samples === 192
      && vr.checks.datasetSha256 === true && vr.checks.assignmentsRecomputed === true
      && vr.checks.files.train.samples === 96 && vr.checks.files.val.samples === 48 && vr.checks.files.test.samples === 48
      && Object.values(vr.checks.files).every((f) => /^[0-9a-f]{64}$/.test(f.sha256));
    const bad = [];
    const rerun = (label, args, re) => {
      const r = exec(SPLIT, args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 240) });
    };
    // a) 原始数据变化
    const dsChanged = path.join(tmp, 'ds-changed.json');
    const changedObj = makeDataset(12);
    changedObj.samples[0].au.AU1 += 0.01;
    fs.writeFileSync(dsChanged, JSON.stringify(changedObj), 'utf8');
    rerun('原始数据变化', ['--verify', manifestPath, '--dataset', dsChanged], /数据集 sha256 与冻结清单不一致/);
    // b) test.json 修改（未重算清单哈希）
    const testObj = readJson(testFile);
    const testTampered = path.join(splitDir, 'test-tampered.json');
    const badSamples = JSON.parse(JSON.stringify(testObj.samples));
    badSamples[0].emotion = 'anger';
    fs.writeFileSync(testTampered, JSON.stringify({ ...testObj, samples: badSamples }, null, 2) + '\n', 'utf8');
    const mTestTamper = path.join(splitDir, 'manifest-test-sha-tampered.json');
    fs.writeFileSync(mTestTamper, JSON.stringify({ ...manifest, files: { ...manifest.files, test: { ...manifest.files.test, file: 'test-tampered.json' } } }, null, 2) + '\n', 'utf8');
    rerun('test.json 修改且清单哈希不符', ['--verify', mTestTamper, '--dataset', dsPath], /test-tampered\.json sha256 与冻结清单不一致/);
    // c) assignments 改派
    const assigned = JSON.parse(JSON.stringify(manifest));
    const subj = assigned.splits.test.subjects[0];
    assigned.assignments[subj] = 'train';
    const mAssign = path.join(splitDir, 'manifest-assign-tampered.json');
    fs.writeFileSync(mAssign, JSON.stringify(assigned, null, 2) + '\n', 'utf8');
    rerun('assignments 改派', ['--verify', mAssign, '--dataset', dsPath], /assignments 与确定性划分不一致/);
    // d) 重算哈希后向 test.json 注入 train 受试者样本（跨集合泄漏）
    const trainSubj = manifest.splits.train.subjects[0];
    const leakSample = JSON.parse(JSON.stringify(ds.samples.find((s) => s.subject === trainSubj)));
    const leakObj = { ...testObj, samples: [...testObj.samples, leakSample] };
    const leakBuf = Buffer.from(JSON.stringify(leakObj, null, 2) + '\n', 'utf8');
    const leakFile = path.join(splitDir, 'test-leak.json');
    fs.writeFileSync(leakFile, leakBuf);
    const mLeak = JSON.parse(JSON.stringify(manifest));
    mLeak.files.test = { ...mLeak.files.test, file: 'test-leak.json', sha256: sha256(leakBuf), bytes: leakBuf.length, samples: leakObj.samples.length };
    const mLeakPath = path.join(splitDir, 'manifest-leak-rehashed.json');
    fs.writeFileSync(mLeakPath, JSON.stringify(mLeak, null, 2) + '\n', 'utf8');
    rerun('重算哈希后跨集合注入', ['--verify', mLeakPath, '--dataset', dsPath], /test-leak\.json 内容与受试者划分不一致/);
    // e) 重算哈希后 split.part 不符
    const wrongPartObj = { ...testObj, split: { ...testObj.split, part: 'train' } };
    const wpBuf = Buffer.from(JSON.stringify(wrongPartObj, null, 2) + '\n', 'utf8');
    const wpFile = path.join(splitDir, 'test-wrong-part.json');
    fs.writeFileSync(wpFile, wpBuf);
    const mWp = JSON.parse(JSON.stringify(manifest));
    mWp.files.test = { ...mWp.files.test, file: 'test-wrong-part.json', sha256: sha256(wpBuf), bytes: wpBuf.length };
    const mWpPath = path.join(splitDir, 'manifest-wrong-part.json');
    fs.writeFileSync(mWpPath, JSON.stringify(mWp, null, 2) + '\n', 'utf8');
    rerun('重算哈希后 split.part 不符', ['--verify', mWpPath, '--dataset', dsPath], /split\.part 与它所在的 split/);
    if (!verifyOk || bad.length) throw new Error(JSON.stringify({ verifyOk, bad }));
    check('--verify 通过并输出原始数据/assignments/三文件 sha256 与内容子集校验；原始数据变化、文件篡改、assignments 改派、重算哈希后跨集合注入与 split.part 不符均退出 2', true);
  } catch (err) {
    check('--verify 通过并输出原始数据/assignments/三文件 sha256 与内容子集校验；原始数据变化、文件篡改、assignments 改派、重算哈希后跨集合注入与 split.part 不符均退出 2', false, String(err.message || err));
  }

  // 4) 非法输入/参数与 --help
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = exec(SPLIT, args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 200) });
    };
    const noSubject = makeDataset(4);
    delete noSubject.samples[3].subject;
    const pNoSub = path.join(tmp, 'no-subject.json');
    fs.writeFileSync(pNoSub, JSON.stringify(noSubject), 'utf8');
    const twoSubs = makeDataset(2);
    const pTwo = path.join(tmp, 'two-subjects.json');
    fs.writeFileSync(pTwo, JSON.stringify(twoSubs), 'utf8');
    const pBadJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(pBadJson, '{not json', 'utf8');
    expect2('缺数据集', [], /缺少数据集路径/);
    expect2('缺 --out-dir', [dsPath], /缺少 --out-dir/);
    expect2('坏 JSON', [pBadJson, '--out-dir', path.join(tmp, 'x1')], /数据集不是有效 JSON/);
    expect2('缺 subject', [pNoSub, '--out-dir', path.join(tmp, 'x2')], /samples\[3\] 缺少 subject/);
    expect2('受试者不足', [pTwo, '--out-dir', path.join(tmp, 'x3')], /至少需要 3 名受试者/);
    expect2('比例个数非法', [dsPath, '--out-dir', path.join(tmp, 'x4'), '--ratios', '0.6,0.4'], /--ratios 必须为 3 个正数/);
    expect2('比例总和不为 1', [dsPath, '--out-dir', path.join(tmp, 'x5'), '--ratios', '0.6,0.2,0.1'], /--ratios 总和必须为 1/);
    expect2('未知参数', [dsPath, '--out-dir', path.join(tmp, 'x6'), '--bogus'], /未知参数 --bogus/);
    expect2('--seed 缺值', [dsPath, '--out-dir', path.join(tmp, 'x7'), '--seed'], /--seed 需要参数值/);
    expect2('--out-dir 重复', [dsPath, '--out-dir', path.join(tmp, 'x8'), '--out-dir', path.join(tmp, 'x9')], /--out-dir 重复指定/);
    expect2('verify 缺 dataset', ['--verify', path.join(tmp, 'missing-manifest.json')], /--verify 需要同时指定 --dataset/);
    expect2('verify 带位置参数', ['--verify', manifestPath, '--dataset', dsPath, dsPath], /--verify 模式不接受位置参数/);
    expect2('verify 带 --seed', ['--verify', manifestPath, '--dataset', dsPath, '--seed', '1'], /--verify 模式不接受 --out-dir/);
    expect2('划分模式带 --dataset', [dsPath, '--out-dir', path.join(tmp, 'x10'), '--dataset', dsPath], /--dataset 仅用于 --verify 模式/);
    const help = exec(SPLIT, ['--help']);
    if (help.status !== 0 || !/--verify/.test(help.stdout || '') || !/split_emotion/.test(help.stdout || '')) bad.push({ label: '--help', status: help.status });
    if (bad.length) throw new Error(JSON.stringify(bad));
    check('非法输入/参数：缺参、坏 JSON、缺 subject、受试者不足、非法比例、未知参数、重复/缺值、verify 非法组合均退出 2；--help 退出 0', true);
  } catch (err) {
    check('非法输入/参数：缺参、坏 JSON、缺 subject、受试者不足、非法比例、未知参数、重复/缺值、verify 非法组合均退出 2；--help 退出 0', false, String(err.message || err));
  }

  // 5) 小样本边界 3 人/4 人与顶层数组输入
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const p3 = path.join(tmp, 'ds3.json');
    fs.writeFileSync(p3, JSON.stringify(makeDataset(3, 1).samples), 'utf8'); // 顶层数组输入
    const d3 = path.join(tmp, 'split3');
    const r3 = exec(SPLIT, [p3, '--out-dir', d3, '--seed', 'edge', '--ratios', '0.8,0.1,0.1']);
    if (r3.status !== 0) throw new Error(`3 人 split 失败：${r3.status} ${r3.stderr}`);
    const m3 = readJson(path.join(d3, 'manifest.json'));
    const v3 = exec(SPLIT, ['--verify', path.join(d3, 'manifest.json'), '--dataset', p3]);
    if (v3.status !== 0) throw new Error(`3 人 verify 失败：${v3.status} ${v3.stderr}`);
    const p4 = path.join(tmp, 'ds4.json');
    fs.writeFileSync(p4, JSON.stringify(makeDataset(4, 1)), 'utf8');
    const d4 = path.join(tmp, 'split4');
    const r4 = exec(SPLIT, [p4, '--out-dir', d4, '--seed', 'edge', '--ratios', '0.6,0.2,0.2']);
    if (r4.status !== 0) throw new Error(`4 人 split 失败：${r4.status} ${r4.stderr}`);
    const m4 = readJson(path.join(d4, 'manifest.json'));
    const v4 = exec(SPLIT, ['--verify', path.join(d4, 'manifest.json'), '--dataset', p4]);
    if (v4.status !== 0) throw new Error(`4 人 verify 失败：${v4.status} ${v4.stderr}`);
    const arrOut = readJson(path.join(d3, 'train.json'));
    const ok = m3.splits.train.subjects.length === 1 && m3.splits.val.subjects.length === 1 && m3.splits.test.subjects.length === 1
      && m3.splits.train.samples === 8 && m3.splits.val.samples === 8 && m3.splits.test.samples === 8
      && m3.dataset.name === 'ds3' && m3.dataset.version === 'unknown' && arrOut.split?.schema === 'microx-emotion-split'
      && m4.splits.train.subjects.length === 2 && m4.splits.val.subjects.length === 1 && m4.splits.test.subjects.length === 1
      && m4.splits.train.samples === 16 && m4.splits.val.samples === 8 && m4.splits.test.samples === 8;
    if (!ok) throw new Error(JSON.stringify({ m3: m3.splits, m4: m4.splits, arr: arrOut.name }));
    check('小样本边界：3 人按 0.8/0.1/0.1 仍为 1/1/1（顶层数组输入可用且 verify 通过）；4 人按 0.6/0.2/0.2 为 2/1/1', true);
  } catch (err) {
    check('小样本边界：3 人按 0.8/0.1/0.1 仍为 1/1/1（顶层数组输入可用且 verify 通过）；4 人按 0.6/0.2/0.2 为 2/1/1', false, String(err.message || err));
  }

  // 6) 冻结划分消费端校验：train_emotion_model 仅允许 train/val，写入 frozenSplit 溯源，test 直接退出 2 不写文件
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const manifestSha = sha256(fs.readFileSync(manifestPath));
    const modelTrainOut = path.join(tmp, 'model-frozen-train.json');
    const rt = exec(TRAIN, [trainFile, '--out', modelTrainOut, '--epochs', '5', '--hidden', '4', '--split-manifest', manifestPath, '--split-part', 'train']);
    if (rt.status !== 0) throw new Error(`train 消费 train 清单失败：${rt.status} ${rt.stderr}`);
    const mTrain = readJson(modelTrainOut);
    const fsTrain = mTrain.frozenSplit || {};
    const trainOk = fsTrain.schema === 'microx-emotion-split' && fsTrain.version === 1 && fsTrain.part === 'train' && fsTrain.verified === true
      && fsTrain.manifest === 'manifest.json' && fsTrain.manifestSha256 === manifestSha && fsTrain.seed === 'emo-A'
      && fsTrain.splitSha256 === manifest.files.train.sha256 && fsTrain.splitBytes === manifest.files.train.bytes
      && fsTrain.originalDatasetSha256 === manifest.dataset.sha256 && fsTrain.samples === 96 && fsTrain.subjects === 6
      && fsTrain.classCounts?.joy === 12 && mTrain.trainedOn?.dataSplit === 'frozen-train'
      && mTrain.trainedOn?.trainSamples === 96 - Math.max(1, Math.round(6 * 0.2)) * 16;
    const modelValOut = path.join(tmp, 'model-frozen-val.json');
    const rv = exec(TRAIN, [valFile, '--out', modelValOut, '--epochs', '5', '--hidden', '4', '--split-manifest', manifestPath, '--split-part', 'val']);
    if (rv.status !== 0) throw new Error(`train 消费 val 清单失败：${rv.status} ${rv.stderr}`);
    const mVal = readJson(modelValOut);
    const valOk = mVal.frozenSplit?.part === 'val' && mVal.frozenSplit?.splitSha256 === manifest.files.val.sha256
      && mVal.frozenSplit?.samples === 48 && mVal.frozenSplit?.subjects === 3 && mVal.frozenSplit?.classCounts?.joy === 6
      && mVal.trainedOn?.dataSplit === 'frozen-val';
    const blockedOut = path.join(tmp, 'model-frozen-test-must-not-exist.json');
    const rBlocked = exec(TRAIN, [testFile, '--out', blockedOut, '--epochs', '5', '--hidden', '4', '--split-manifest', manifestPath, '--split-part', 'test']);
    const blockedOk = rBlocked.status === 2 && /冻结 test 划分禁止用于训练\/调参/.test(rBlocked.stderr || '') && !fs.existsSync(blockedOut);
    if (!trainOk || !valOk || !blockedOk) throw new Error(JSON.stringify({ trainOk, valOk, blockedStatus: rBlocked.status, blockedStderr: (rBlocked.stderr || '').slice(0, 160), frozen: fsTrain }));
    check('train_emotion_model 消费冻结清单：train/val 校验通过并写入 frozenSplit（sha256/样本/受试者/classCounts/溯源）与 trainedOn.dataSplit；--split-part test 退出 2 且不写 --out', true);
  } catch (err) {
    check('train_emotion_model 消费冻结清单：train/val 校验通过并写入 frozenSplit（sha256/样本/受试者/classCounts/溯源）与 trainedOn.dataSplit；--split-part test 退出 2 且不写 --out', false, String(err.message || err));
  }

  // 7) loso_eval 冻结消费：test/train 均可校验评测并写入 dataset.frozenSplit 与防泄漏警告
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const manifestSha = sha256(fs.readFileSync(manifestPath));
    const outTest = path.join(tmp, 'loso-frozen-test.json');
    const rl = exec(LOSO, [testFile, '--out', outTest, '--epochs', '3', '--hidden', '4', '--split-manifest', manifestPath, '--split-part', 'test']);
    if (rl.status !== 0) throw new Error(`loso 消费 test 清单失败：${rl.status} ${rl.stderr}`);
    const rep = readJson(outTest);
    const fz = rep.dataset.frozenSplit || {};
    const testOk = fz.schema === 'microx-emotion-split' && fz.part === 'test' && fz.verified === true
      && fz.manifest === 'manifest.json' && fz.manifestSha256 === manifestSha && fz.seed === 'emo-A'
      && fz.splitSha256 === manifest.files.test.sha256 && fz.splitBytes === manifest.files.test.bytes
      && fz.originalDatasetSha256 === manifest.dataset.sha256 && fz.samples === 48 && fz.subjects === 3
      && fz.classCounts?.joy === 6 && rep.folds.length === 3 && rep.aggregate.testedSamples === 48
      && rep.dataset.samples === 48 && rep.dataset.subjects === 3
      && rep.warnings.some((w) => /冻结 test 划分上运行/.test(w)) && rep.warnings.some((w) => /不得据此再调参/.test(w));
    const outTrain = path.join(tmp, 'loso-frozen-train.json');
    const rt = exec(LOSO, [trainFile, '--out', outTrain, '--epochs', '3', '--hidden', '4', '--split-manifest', manifestPath, '--split-part', 'train']);
    if (rt.status !== 0) throw new Error(`loso 消费 train 清单失败：${rt.status} ${rt.stderr}`);
    const repT = readJson(outTrain);
    const trainOk = repT.dataset.frozenSplit?.part === 'train' && repT.dataset.frozenSplit?.splitSha256 === manifest.files.train.sha256
      && repT.dataset.frozenSplit?.samples === 96 && repT.dataset.frozenSplit?.subjects === 6 && repT.aggregate.testedSamples === 96
      && repT.folds.length === 6 && repT.warnings.some((w) => /冻结 train 划分上运行/.test(w));
    if (!testOk || !trainOk) throw new Error(JSON.stringify({ testOk, trainOk, fz, warnings: rep.warnings }));
    check('loso_eval 消费冻结清单：--split-part test（3 折/48 样本/3 受试者）与 train（6 折/96 样本/6 受试者）校验通过，dataset.frozenSplit 溯源与冻结指纹一致，并带防泄漏警告', true);
  } catch (err) {
    check('loso_eval 消费冻结清单：--split-part test（3 折/48 样本/3 受试者）与 train（6 折/96 样本/6 受试者）校验通过，dataset.frozenSplit 溯源与冻结指纹一致，并带防泄漏警告', false, String(err.message || err));
  }

  // 8) 冻结消费负例：缺值/未成对/非法 part/synthetic 混用/篡改/改派/classCounts/schema
  try {
    if (!manifest) throw new Error('前置 split 失败');
    const bad = [];
    const expect2 = (label, script, args, re) => {
      const r = exec(script, args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 200) });
    };
    const tmpOut = (n) => path.join(tmp, `neg-${n}.json`);
    expect2('train 缺 --split-part', TRAIN, [trainFile, '--out', tmpOut(1), '--split-manifest', manifestPath], /必须成对指定/);
    expect2('train 缺 --split-manifest', TRAIN, [trainFile, '--out', tmpOut(2), '--split-part', 'train'], /必须成对指定/);
    expect2('loso 缺 --split-part', LOSO, [testFile, '--out', tmpOut(3), '--split-manifest', manifestPath], /必须成对指定/);
    expect2('train --split-manifest 缺值', TRAIN, [trainFile, '--out', tmpOut(4), '--split-part', 'train', '--split-manifest'], /--split-manifest 需要参数值/);
    expect2('loso --split-manifest 缺值', LOSO, [testFile, '--out', tmpOut(5), '--split-part', 'test', '--split-manifest'], /--split-manifest 需要参数值/);
    expect2('train --split-part 重复', TRAIN, [trainFile, '--out', tmpOut(6), '--split-manifest', manifestPath, '--split-part', 'train', '--split-part', 'val'], /--split-part 重复指定/);
    expect2('loso 非法 part', LOSO, [testFile, '--out', tmpOut(7), '--split-manifest', manifestPath, '--split-part', 'holdout'], /--split-part 只能是 train\/val\/test/);
    expect2('loso synthetic 混用', LOSO, ['--synthetic', '--out', tmpOut(8), '--split-manifest', manifestPath, '--split-part', 'train'], /不能与 --synthetic 同用/);
    expect2('train synthetic 混用', TRAIN, ['--synthetic', '--out', tmpOut(9), '--split-manifest', manifestPath, '--split-part', 'train'], /不能与 --synthetic 同用/);
    expect2('train 无文件仅清单', TRAIN, ['--out', tmpOut(10), '--split-manifest', manifestPath, '--split-part', 'train'], /需要指定外部情绪数据集文件/);
    expect2('清单不存在', LOSO, [testFile, '--out', tmpOut(11), '--split-manifest', path.join(tmp, 'no-manifest.json'), '--split-part', 'test'], /无法读取情绪冻结清单/);
    const badJsonManifest = path.join(tmp, 'manifest-bad-json.json');
    fs.writeFileSync(badJsonManifest, '{bad json', 'utf8');
    expect2('清单坏 JSON', LOSO, [testFile, '--out', tmpOut(12), '--split-manifest', badJsonManifest, '--split-part', 'test'], /情绪冻结清单不是有效 JSON/);
    const wrongSchema = path.join(tmp, 'manifest-wrong-schema.json');
    fs.writeFileSync(wrongSchema, JSON.stringify({ ...manifest, schema: 'microx-dataset-split' }, null, 2) + '\n', 'utf8');
    expect2('清单 schema 不符', LOSO, [testFile, '--out', tmpOut(13), '--split-manifest', wrongSchema, '--split-part', 'test'], /schema 必须为 microx-emotion-split/);
    // 数据集与 part 不匹配（train 文件配 test 指纹）
    expect2('文件与 part 指纹不符（train 文件当 test）', LOSO, [trainFile, '--out', tmpOut(14), '--split-manifest', manifestPath, '--split-part', 'test'], /sha256 与冻结清单 files\.test\.sha256 不一致/);
    // 篡改 test.json（未重算清单哈希）
    const testObj = readJson(testFile);
    const tampered = path.join(splitDir, 'test-consumer-tampered.json');
    const tamperedSamples = JSON.parse(JSON.stringify(testObj.samples));
    tamperedSamples[0].emotion = 'anger';
    fs.writeFileSync(tampered, JSON.stringify({ ...testObj, samples: tamperedSamples }, null, 2) + '\n', 'utf8');
    expect2('篡改 test.json（未重算哈希）loso 拒绝', LOSO, [tampered, '--out', tmpOut(16), '--split-manifest', manifestPath, '--split-part', 'test'], /sha256 与冻结清单 files\.test\.sha256 不一致/);
    // 篡改 train.json（未重算清单哈希）训练脚本拒绝
    const trainObj = readJson(trainFile);
    const tamperedTrain = path.join(splitDir, 'train-consumer-tampered.json');
    const tamperedTrainSamples = JSON.parse(JSON.stringify(trainObj.samples));
    tamperedTrainSamples[0].au.AU1 += 0.01;
    fs.writeFileSync(tamperedTrain, JSON.stringify({ ...trainObj, samples: tamperedTrainSamples }, null, 2) + '\n', 'utf8');
    expect2('篡改 train.json（未重算哈希）train 拒绝', TRAIN, [tamperedTrain, '--out', tmpOut(15), '--split-manifest', manifestPath, '--split-part', 'train'], /sha256 与冻结清单 files\.train\.sha256 不一致/);
    // 篡改并重算清单 sha/bytes 但 split.part 改为 train（模拟跨集合重标）
    const wrongPart = { ...testObj, split: { ...testObj.split, part: 'train' } };
    const wpBuf = Buffer.from(JSON.stringify(wrongPart, null, 2) + '\n', 'utf8');
    const wpFile = path.join(splitDir, 'test-consumer-wrong-part.json');
    fs.writeFileSync(wpFile, wpBuf);
    const mWp = JSON.parse(JSON.stringify(manifest));
    mWp.files.test = { ...mWp.files.test, file: 'test-consumer-wrong-part.json', sha256: sha256(wpBuf), bytes: wpBuf.length };
    const mWpPath = path.join(splitDir, 'manifest-consumer-wrong-part.json');
    fs.writeFileSync(mWpPath, JSON.stringify(mWp, null, 2) + '\n', 'utf8');
    expect2('重算哈希后 split.part 不符 loso 拒绝', LOSO, [wpFile, '--out', tmpOut(17), '--split-manifest', mWpPath, '--split-part', 'test'], /split\.part.*与 --split-part test 不一致/);
    // 清单 assignments 改派（把 test 受试者改为 train）
    const mAssign = JSON.parse(JSON.stringify(manifest));
    const testSubj = mAssign.splits.test.subjects[0];
    mAssign.assignments[testSubj] = 'train';
    const mAssignPath = path.join(splitDir, 'manifest-consumer-assign.json');
    fs.writeFileSync(mAssignPath, JSON.stringify(mAssign, null, 2) + '\n', 'utf8');
    expect2('清单 assignments 改派 loso 拒绝', LOSO, [testFile, '--out', tmpOut(18), '--split-manifest', mAssignPath, '--split-part', 'test'], /assignments 中属于 train 而非冻结的 test/);
    // 清单 val 的 classCounts 被改（数据集文件与指纹均未变）
    const mValCounts = JSON.parse(JSON.stringify(manifest));
    mValCounts.splits.val.classCounts.joy += 2;
    const mValCountsPath = path.join(splitDir, 'manifest-consumer-val-counts.json');
    fs.writeFileSync(mValCountsPath, JSON.stringify(mValCounts, null, 2) + '\n', 'utf8');
    expect2('清单 val classCounts 被改 train 拒绝', TRAIN, [valFile, '--out', tmpOut(19), '--split-manifest', mValCountsPath, '--split-part', 'val'], /classCounts 与冻结清单 splits\.val\.classCounts 不一致/);
    expect2('清单 val classCounts 被改 loso 拒绝', LOSO, [valFile, '--out', tmpOut(20), '--split-manifest', mValCountsPath, '--split-part', 'val'], /classCounts 与冻结清单 splits\.val\.classCounts 不一致/);
    // 用 val 文件配 test part（受试者/指纹均不匹配）
    expect2('val 文件配 test part loso 拒绝', LOSO, [valFile, '--out', tmpOut(21), '--split-manifest', manifestPath, '--split-part', 'test'], /sha256 与冻结清单 files\.test\.sha256 不一致/);
    if (bad.length) throw new Error(JSON.stringify(bad));
    check('冻结消费负例：缺值/未成对/重复/非法 part/synthetic 混用/无文件/清单缺失坏 JSON/schema 不符/文件与 part 指纹不符/篡改后重算哈希 split.part 不符/assignments 改派/classCounts 被改均退出 2', true);
  } catch (err) {
    check('冻结消费负例：缺值/未成对/重复/非法 part/synthetic 混用/无文件/清单缺失坏 JSON/schema 不符/文件与 part 指纹不符/篡改后重算哈希 split.part 不符/assignments 改派/classCounts 被改均退出 2', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 情绪样本受试者级固定划分与冻结测试集回归（ACC-07 / ACC-18） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
