/**
 * tests/split_tools.mjs — ACC-18 / ACC-02：按受试者冻结 train/val/test 划分工具纯 Node 回归
 *
 * 覆盖：
 *  - scripts/split_dataset.mjs：12 名受试者按 0.5/0.25/0.25 分为 6/3/3，同受试者不跨集合，
 *    确定性哈希排序与比例分配、manifest/files sha256、syntheticOnly/样本量警告；
 *  - 固定种子可复现、不同种子改变归属；test.json 可直接由 tests/benchmark.mjs 读取且 sha256 对齐；
 *  - --verify：原始数据/划分文件/受试者划分/内容子集校验通过退出 0；
 *  - 篡改检测：原始数据变化、test.json 修改、assignments 改派、重算文件哈希后注入跨集合帧均退出 2；
 *  - 非法输入/参数/最小受试者与每个 split 至少 1 人的边界；--help 退出 0。
 *
 * 注意：全部为合成夹具，仅验证划分与冻结工具链，不代表任何真实数据集评测结论。
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'split_dataset.mjs');
const BENCH = path.join(ROOT, 'tests', 'benchmark.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024 });
const runBench = (file) => spawnSync(process.execPath, [BENCH, file], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024 });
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
  return { name: 'split-fixture', version: 'v1', syntheticOnly: true, frames, labels };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-split-'));
try {
  const fixture = makeDataset(12);
  const dsPath = path.join(tmp, 'dataset.json');
  fs.writeFileSync(dsPath, JSON.stringify(fixture), 'utf8');
  const dsSha = sha256(fs.readFileSync(dsPath));
  const seedA = 'split-seed-A';
  const seedB = 'split-seed-B';
  const ratiosArg = '0.5,0.25,0.25';
  const outA = path.join(tmp, 'splitA');
  let manifestA = null;

  // 1) 生成与结构
  try {
    const r = run([dsPath, '--out-dir', outA, '--seed', seedA, '--ratios', ratiosArg]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const stdoutText = r.stdout;
    const manifest = JSON.parse(stdoutText);
    manifestA = manifest;
    const manifestFile = path.join(outA, 'manifest.json');
    if (!fs.existsSync(manifestFile)) throw new Error('未写出 manifest.json');
    if (fs.readFileSync(manifestFile, 'utf8') !== stdoutText) throw new Error('manifest.json 与 stdout 不一致');
    if (manifest.schema !== 'microx-dataset-split' || manifest.version !== 1 || manifest.seed !== seedA) throw new Error('清单基本字段异常');
    if (manifest.dataset.name !== 'split-fixture' || manifest.dataset.version !== 'v1' || manifest.dataset.sha256 !== dsSha) throw new Error('原始数据集元数据/sha256 异常');
    if (manifest.dataset.frames !== 48 || manifest.dataset.labels !== 24 || manifest.dataset.subjects !== 12 || manifest.dataset.syntheticOnly !== true) throw new Error(`dataset 统计异常：${JSON.stringify(manifest.dataset)}`);
    const subjects = fixture.frames.map((f) => f.subject).filter((s, i, arr) => arr.indexOf(s) === i);
    if (Object.keys(manifest.assignments).length !== 12) throw new Error('assignments 数量异常');
    const expectedCounts = { train: 6, val: 3, test: 3 };
    const expectedFrames = { train: 24, val: 12, test: 12 };
    const expectedLabels = { train: 12, val: 6, test: 6 };
    for (const part of ['train', 'val', 'test']) {
      const sp = manifest.splits[part];
      const finfo = manifest.files[part];
      if (sp.subjects.length !== expectedCounts[part] || sp.frames !== expectedFrames[part] || sp.labels !== expectedLabels[part]) throw new Error(`${part} 统计异常：${JSON.stringify(sp)}`);
      if (finfo.file !== `${part}.json` || finfo.frames !== expectedFrames[part] || finfo.labels !== expectedLabels[part] || finfo.subjects !== expectedCounts[part]) throw new Error(`${part} files 统计异常`);
      const buf = fs.readFileSync(path.join(outA, `${part}.json`));
      if (sha256(buf) !== finfo.sha256 || buf.length !== finfo.bytes) throw new Error(`${part}.json sha256/bytes 与清单不一致`);
      const split = JSON.parse(buf.toString('utf8'));
      if (split.name !== `split-fixture:${part}` || split.split?.part !== part || split.split?.seed !== seedA || split.split?.datasetSha256 !== dsSha) throw new Error(`${part}.json split 元数据异常`);
      if (split.split?.subjects?.length !== expectedCounts[part]) throw new Error(`${part}.json split.subjects 数量异常`);
      const allowed = new Set(sp.subjects);
      if (split.frames.some((f) => !allowed.has(f.subject)) || split.frames.some((f) => manifest.assignments[f.subject] !== part)) throw new Error(`${part}.json frames 存在跨集合受试者`);
      if (split.labels.some((l) => !allowed.has(l.subject)) || split.labels.some((l) => manifest.assignments[l.subject] !== part)) throw new Error(`${part}.json labels 存在跨集合受试者`);
    }
    // 独立重算确定性顺序（sha256(`${seed}:${subject}`) 升序）并核对前 6 / 3 / 3 归属
    const ordered = subjects.slice().sort((a, b) => {
      const da = sha256(Buffer.from(`${seedA}:${a}`, 'utf8'));
      const db = sha256(Buffer.from(`${seedA}:${b}`, 'utf8'));
      return da < db ? -1 : da > db ? 1 : a < b ? -1 : a > b ? 1 : 0;
    });
    ordered.forEach((s, idx) => {
      const exp = idx < 6 ? 'train' : idx < 9 ? 'val' : 'test';
      if (manifest.assignments[s] !== exp) throw new Error(`确定性归属异常：${s} 期望 ${exp} 实际 ${manifest.assignments[s]}`);
    });
    const allSubs = Object.values(manifest.splits).flatMap((s) => s.subjects);
    if (new Set(allSubs).size !== 12 || allSubs.length !== 12) throw new Error('split subjects 存在重复/遗漏');
    if (!manifest.warnings.some((w) => /受试者数 12 < ACC-18 推荐 ≥30/.test(w)) || !manifest.warnings.some((w) => /AU4 正例事件 12 < ACC-18 推荐 ≥100/.test(w)) || !manifest.warnings.some((w) => /syntheticOnly/.test(w))) throw new Error(`警告不完整：${JSON.stringify(manifest.warnings)}`);
    if (manifest.splits.train.positivesByAu.AU4 !== 6 || manifest.splits.test.positivesByAu.AU12 !== 3) throw new Error('positivesByAu 统计异常');
    check('按受试者划分：12 人→6/3/3、同受试者不跨集合、确定性哈希排序、split 文件 sha256/清单/警告完整', true);
  } catch (err) {
    check('按受试者划分：12 人→6/3/3、同受试者不跨集合、确定性哈希排序、split 文件 sha256/清单/警告完整', false, String(err.message || err));
  }

  // 2) 固定种子可复现、不同种子改变归属；子集可被 benchmark 读取
  try {
    if (!manifestA) throw new Error('前置划分未成功');
    const outB = path.join(tmp, 'splitB');
    const outC = path.join(tmp, 'splitC');
    const rb = run([dsPath, '--out-dir', outB, '--seed', seedA, '--ratios', ratiosArg]);
    if (rb.status !== 0) throw new Error(`同种子运行失败：${rb.status} ${rb.stderr}`);
    const mb = JSON.parse(rb.stdout);
    if (JSON.stringify(mb.assignments) !== JSON.stringify(manifestA.assignments)) throw new Error('同种子 assignments 不一致');
    if (JSON.stringify(mb.files) !== JSON.stringify(manifestA.files)) throw new Error('同种子 split 文件哈希不一致');
    const rc = run([dsPath, '--out-dir', outC, '--seed', seedB, '--ratios', ratiosArg]);
    if (rc.status !== 0) throw new Error(`不同种子运行失败：${rc.status} ${rc.stderr}`);
    const mc = JSON.parse(rc.stdout);
    if (JSON.stringify(mc.assignments) === JSON.stringify(manifestA.assignments)) throw new Error('不同种子 assignments 未变化');
    for (const k of ['train', 'val', 'test']) {
      if (mc.splits[k].subjects.length !== manifestA.splits[k].subjects.length) throw new Error('不同种子保持每个 split 人数异常');
    }
    const testFile = path.join(outB, 'test.json');
    const br = runBench(testFile);
    if (br.status !== 0) throw new Error(`benchmark 读取 test.json 失败：${br.status} ${br.stderr}`);
    const rep = JSON.parse(br.stdout);
    const testSha = sha256(fs.readFileSync(testFile));
    if (rep.dataset.name !== 'split-fixture:test' || rep.dataset.version !== 'v1' || rep.dataset.sha256 !== testSha || testSha !== manifestA.files.test.sha256) throw new Error('benchmark 读取的 test 子集元数据/sha 异常');
    if (rep.dataset.frames !== 12 || rep.dataset.labels !== 6 || rep.dataset.subjectCount !== 3 || rep.dataset.subjectAware !== true) throw new Error(`benchmark 子集统计异常：${JSON.stringify(rep.dataset)}`);
    if (rep.dataset.syntheticOnly !== false) throw new Error('外部子集不应标为 syntheticOnly');
    check('固定种子可复现、不同种子改变归属；test.json 可由 benchmark 直接读取且 dataset.sha256/受试者元数据对齐', true);
  } catch (err) {
    check('固定种子可复现、不同种子改变归属；test.json 可由 benchmark 直接读取且 dataset.sha256/受试者元数据对齐', false, String(err.message || err));
  }

  // 3) --verify 正常校验
  try {
    if (!manifestA) throw new Error('前置划分未成功');
    const r = run(['--verify', path.join(outA, 'manifest.json'), '--dataset', dsPath]);
    if (r.status !== 0) throw new Error(`verify 退出码=${r.status} stderr=${r.stderr}`);
    const v = JSON.parse(r.stdout);
    const ok = v.schema === 'microx-dataset-split' && v.version === 1 && v.ok === true
      && v.dataset.sha256 === dsSha && v.dataset.subjects === 12
      && v.checks.datasetSha256 === true && v.checks.assignmentsRecomputed === true
      && v.checks.files.train.sha256 === manifestA.files.train.sha256
      && v.checks.files.val.sha256 === manifestA.files.val.sha256
      && v.checks.files.test.sha256 === manifestA.files.test.sha256
      && v.checks.files.test.frames === 12 && v.checks.files.test.labels === 6 && v.checks.files.test.subjects === 3;
    if (!ok) throw new Error(`verify 输出异常：${r.stdout}`);
    check('--verify：原始数据集 sha256、确定性 assignments、三个 split 文件 sha256 与内容子集全部通过', true);
  } catch (err) {
    check('--verify：原始数据集 sha256、确定性 assignments、三个 split 文件 sha256 与内容子集全部通过', false, String(err.message || err));
  }

  // 4) 篡改检测
  try {
    if (!manifestA) throw new Error('前置划分未成功');
    const issues = [];
    const expectFail = (label, file, re) => {
      const r = run(['--verify', file, '--dataset', label === '原始数据变化' ? path.join(tmp, 'dataset-modified.json') : dsPath]);
      if (r.status !== 2 || !re.test(r.stderr || '')) issues.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 180) });
    };
    // 4a) 原始数据变化
    const modified = makeDataset(12);
    modified.frames[0].t += 0.01;
    fs.writeFileSync(path.join(tmp, 'dataset-modified.json'), JSON.stringify(modified), 'utf8');
    expectFail('原始数据变化', path.join(outA, 'manifest.json'), /数据集 sha256 与冻结清单不一致/);
    // 4b) 划分文件被修改（哈希不一致）
    const t1 = path.join(tmp, 'tamper-file');
    fs.cpSync(outA, t1, { recursive: true });
    const test1 = readJson(path.join(t1, 'test.json'));
    test1.labels[0].tEnd += 0.2;
    fs.writeFileSync(path.join(t1, 'test.json'), JSON.stringify(test1, null, 2) + '\n', 'utf8');
    expectFail('test.json 修改', path.join(t1, 'manifest.json'), /test\.json sha256 与冻结清单不一致/);
    // 4c) assignments 被改派（确定性重算不一致）
    const t2 = path.join(tmp, 'tamper-assign');
    fs.cpSync(outA, t2, { recursive: true });
    const man2 = readJson(path.join(t2, 'manifest.json'));
    const trainSub = man2.splits.train.subjects[0];
    const testSub = man2.splits.test.subjects[0];
    const oldTrain = man2.assignments[trainSub];
    man2.assignments[trainSub] = man2.assignments[testSub];
    man2.assignments[testSub] = oldTrain;
    fs.writeFileSync(path.join(t2, 'manifest.json'), JSON.stringify(man2, null, 2) + '\n', 'utf8');
    expectFail('assignments 改派', path.join(t2, 'manifest.json'), /assignments 与确定性划分不一致/);
    // 4d) 重算 test.json 哈希但注入跨集合受试者帧（内容子集检测）
    const t3 = path.join(tmp, 'tamper-rehash');
    fs.cpSync(outA, t3, { recursive: true });
    const test3 = readJson(path.join(t3, 'test.json'));
    const leakedFrame = JSON.parse(JSON.stringify(fixture.frames.find((f) => f.subject === trainSub)));
    test3.frames.push(leakedFrame);
    const test3buf = Buffer.from(JSON.stringify(test3, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(t3, 'test.json'), test3buf);
    const man3 = readJson(path.join(t3, 'manifest.json'));
    man3.files.test.sha256 = sha256(test3buf);
    man3.files.test.bytes = test3buf.length;
    man3.files.test.frames += 1;
    fs.writeFileSync(path.join(t3, 'manifest.json'), JSON.stringify(man3, null, 2) + '\n', 'utf8');
    expectFail('重算哈希注入跨集合帧', path.join(t3, 'manifest.json'), /内容与受试者划分不一致/);
    if (issues.length) throw new Error(JSON.stringify(issues));
    check('篡改检测：原始数据变化、test.json 修改、assignments 改派、重算哈希注入跨集合帧均退出 2', true);
  } catch (err) {
    check('篡改检测：原始数据变化、test.json 修改、assignments 改派、重算哈希注入跨集合帧均退出 2', false, String(err.message || err));
  }

  // 5) 非法输入/参数退出 2 与帮助
  try {
    const bad = [];
    const expectExit2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || (re && !re.test(r.stderr || ''))) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 180) });
    };
    const writeTmp = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'); return p; };
    expectExit2('缺数据集路径', ['--out-dir', path.join(tmp, 'x1')], /缺少数据集路径/);
    expectExit2('不存在数据集', [path.join(tmp, 'no-such.json'), '--out-dir', path.join(tmp, 'x2')], /无法读取数据集/);
    expectExit2('非法 JSON', [writeTmp('bad-json.json', '{bad'), '--out-dir', path.join(tmp, 'x3')], /不是有效 JSON/);
    expectExit2('顶层数组', [writeTmp('array.json', []), '--out-dir', path.join(tmp, 'x4')], /数据集必须是 JSON 对象/);
    expectExit2('frames 空', [writeTmp('empty-frames.json', { frames: [], labels: [] }), '--out-dir', path.join(tmp, 'x5')], /frames 必须是非空数组/);
    const noFrameSub = makeDataset(4);
    delete noFrameSub.frames[0].subject;
    expectExit2('frames 缺 subject', [writeTmp('no-frame-sub.json', noFrameSub), '--out-dir', path.join(tmp, 'x6')], /frames\[0\] 缺少 subject/);
    const noLabelSub = makeDataset(4);
    delete noLabelSub.labels[0].subject;
    expectExit2('labels 缺 subject', [writeTmp('no-label-sub.json', noLabelSub), '--out-dir', path.join(tmp, 'x7')], /labels\[0\] 缺少 subject/);
    expectExit2('受试者不足 3 人', [writeTmp('two-sub.json', makeDataset(2)), '--out-dir', path.join(tmp, 'x8')], /至少需要 3 名受试者/);
    expectExit2('比例总和非 1', [dsPath, '--out-dir', path.join(tmp, 'x9'), '--ratios', '0.5,0.2,0.2'], /总和必须为 1/);
    expectExit2('比例含 0', [dsPath, '--out-dir', path.join(tmp, 'x10'), '--ratios', '0.6,0.4,0'], /3 个正数/);
    expectExit2('比例数量错误', [dsPath, '--out-dir', path.join(tmp, 'x11'), '--ratios', '0.7,0.3'], /3 个正数/);
    expectExit2('缺少 --out-dir', [dsPath], /缺少 --out-dir/);
    expectExit2('--out-dir 缺值', [dsPath, '--out-dir'], /--out-dir 需要参数值/);
    expectExit2('未知参数', [dsPath, '--out-dir', path.join(tmp, 'x12'), '--bogus', '1'], /未知参数 --bogus/);
    expectExit2('--verify 缺 --dataset', ['--verify', path.join(outA, 'manifest.json')], /--verify 需要同时指定 --dataset/);
    const help = run(['--help']);
    if (help.status !== 0 || !/--verify/.test(help.stdout) || !/--ratios/.test(help.stdout) || !/--out-dir/.test(help.stdout)) bad.push({ label: '--help', status: help.status, stderr: (help.stdout || '').slice(0, 160) });
    if (bad.length) throw new Error(JSON.stringify(bad));
    check('非法输入/参数：缺参数、坏 JSON、缺 subject、受试者不足、非法比例、未知参数、verify 缺 dataset 均退出 2；--help 退出 0', true);
  } catch (err) {
    check('非法输入/参数：缺参数、坏 JSON、缺 subject、受试者不足、非法比例、未知参数、verify 缺 dataset 均退出 2；--help 退出 0', false, String(err.message || err));
  }

  // 6) 小样本边界：3 人时每个 split 至少 1 人；4 人按 0.6/0.2/0.2 → 2/1/1
  try {
    const three = path.join(tmp, 'three.json');
    fs.writeFileSync(three, JSON.stringify(makeDataset(3)), 'utf8');
    const r3 = run([three, '--out-dir', path.join(tmp, 'split3'), '--seed', 'tiny', '--ratios', '0.8,0.1,0.1']);
    if (r3.status !== 0) throw new Error(`3 人划分失败：${r3.status} ${r3.stderr}`);
    const m3 = JSON.parse(r3.stdout);
    if (m3.splits.train.subjects.length !== 1 || m3.splits.val.subjects.length !== 1 || m3.splits.test.subjects.length !== 1) throw new Error(`3 人分配异常：${JSON.stringify(m3.splits)}`);
    if (Object.values(m3.assignments).sort().join(',') !== 'test,train,val') throw new Error('3 人归属不完整');
    const four = path.join(tmp, 'four.json');
    fs.writeFileSync(four, JSON.stringify(makeDataset(4)), 'utf8');
    const r4 = run([four, '--out-dir', path.join(tmp, 'split4'), '--seed', 'tiny4', '--ratios', '0.6,0.2,0.2']);
    if (r4.status !== 0) throw new Error(`4 人划分失败：${r4.status} ${r4.stderr}`);
    const m4 = JSON.parse(r4.stdout);
    if (m4.splits.train.subjects.length !== 2 || m4.splits.val.subjects.length !== 1 || m4.splits.test.subjects.length !== 1) throw new Error(`4 人分配异常：${JSON.stringify(m4.splits)}`);
    const v4 = run(['--verify', path.join(tmp, 'split4', 'manifest.json'), '--dataset', four]);
    if (v4.status !== 0) throw new Error(`4 人 verify 失败：${v4.status} ${v4.stderr}`);
    check('小样本边界：3 人按 0.8/0.1/0.1 仍为 1/1/1；4 人按 0.6/0.2/0.2 为 2/1/1 且 verify 通过', true);
  } catch (err) {
    check('小样本边界：3 人按 0.8/0.1/0.1 仍为 1/1/1；4 人按 0.6/0.2/0.2 为 2/1/1 且 verify 通过', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 按受试者冻结划分工具回归（ACC-18 / ACC-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
