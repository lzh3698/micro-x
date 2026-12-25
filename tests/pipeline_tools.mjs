/**
 * tests/pipeline_tools.mjs — ACC-12 / ACC-18：一键离线验证流水线回归（纯 Node，合成夹具）
 *
 * 覆盖（第七十四批）：
 *  - 合成 8 受试者基准数据集 + --meta 公平性元数据 → validation_pipeline.mjs 全流程（split→evaluate→benchmark→tune）；
 *    产物齐全、pipeline-report.json 溯源（数据集 sha256/清单 sha256/步骤退出码·耗时·产物 sha256·摘要）、
 *    test 仅用于 subject_eval/benchmark、tune 仅用 train、frozenSplit 指纹一致、公平性 metaSources 生效；
 *  - --skip-tune 跳过调参且不生成 tune-report.json；
 *  - 同种子两次运行 substantive 结果一致（assignments/test 指纹/指标/推荐配置）；
 *  - 参数与输入负例（缺参/未知参数/缺文件/坏 JSON/缺 frames-labels/非法 ratios·min-group-size·sens/缺 --meta 文件）退出 2；
 *  - split 步骤失败（受试者不足/缺 subject）退出 2 并给出失败步骤与 stderr 摘要、不写 pipeline-report.json；--help 退出 0。
 * 说明：全部为合成夹具，仅验证流水线编排与溯源，不代表真实准确率/泛化/公平性结论（真实数据仍待 ACC-02）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'validation_pipeline.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 40 * 1024 * 1024 });
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-pipe-'));

function makeDataset(n = 8) {
  const frames = [];
  const labels = [];
  const subjectMeta = {};
  for (let si = 0; si < n; si++) {
    const subject = `S${String(si + 1).padStart(2, '0')}`;
    subjectMeta[subject] = { skinTone: si % 2 === 0 ? 'III' : 'IV', glasses: si % 3 === 0 };
    for (let i = 0; i < 180; i++) {
      const t = i / 30;
      const g1 = Math.exp(-((t - 2.0) ** 2) / (2 * 0.07 * 0.07));
      const g2 = Math.exp(-((t - 5.0) ** 2) / (2 * 0.07 * 0.07));
      frames.push({ subject, t, au: { AU4: 0.62 * g1, AU12: 0.62 * g2 }, eyesClosed: 0, stability: 1, quality: 1 });
    }
    labels.push({ subject, au: 'AU4', tStart: 2.0, tEnd: 2.3 });
    labels.push({ subject, au: 'AU12', tStart: 5.0, tEnd: 5.3 });
  }
  return {
    name: 'pipeline-fixture', version: 'v1', syntheticOnly: true, license: 'synthetic-fixture-only',
    subjectMeta, frames, labels,
  };
}

try {
  const ds = makeDataset(8);
  const dsFile = path.join(tmp, 'dataset.json');
  fs.writeFileSync(dsFile, JSON.stringify(ds), 'utf8');
  const dsSha = sha256(fs.readFileSync(dsFile));
  const metaFile = path.join(tmp, 'meta.json');
  fs.writeFileSync(metaFile, JSON.stringify({ subjectMeta: ds.subjectMeta }), 'utf8');

  // 1) 全流程
  let baseReport = null;
  const out1 = path.join(tmp, 'run-full');
  try {
    const r = run([dsFile, '--out-dir', out1, '--seed', 'pipe-A', '--ratios', '0.5,0.25,0.25', '--meta', metaFile, '--min-group-size', '1', '--sens', '0.75,1']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const need = ['split/manifest.json', 'split/train.json', 'split/val.json', 'split/test.json', 'test-eval.json', 'benchmark-test.json', 'tune-report.json', 'pipeline-report.json'];
    const missing = need.filter((f) => !fs.existsSync(path.join(out1, f)));
    if (missing.length) throw new Error(`缺少产物：${missing.join(',')}`);
    const rep = readJson(path.join(out1, 'pipeline-report.json'));
    baseReport = rep;
    const manifest = readJson(path.join(out1, 'split', 'manifest.json'));
    const evalRep = readJson(path.join(out1, 'test-eval.json'));
    const benchRep = readJson(path.join(out1, 'benchmark-test.json'));
    const tuneRep = readJson(path.join(out1, 'tune-report.json'));
    const manifestSha = sha256(fs.readFileSync(path.join(out1, 'split', 'manifest.json')));
    const stepById = Object.fromEntries(rep.steps.map((s) => [s.id, s]));
    const testSubjects = manifest.splits.test.subjects.slice().sort();
    const stepsOk = rep.steps.length === 4 && rep.steps.map((s) => s.id).join(',') === 'split,evaluate,benchmark,tune'
      && rep.steps.every((s) => s.exitCode === 0 && Number.isFinite(s.durationMs) && s.durationMs >= 0
        && /^[0-9a-f]{64}$/.test(s.stdoutSha256) && /^[0-9a-f]{64}$/.test(s.artifactSha256 || '')
        && s.artifact && fs.existsSync(path.join(out1, s.artifact))
        && s.artifactSha256 === sha256(fs.readFileSync(path.join(out1, s.artifact))));
    const splitOk = rep.schema === 'microx-validation-pipeline' && rep.version === 1 && rep.appVersion && rep.tool === 'scripts/validation_pipeline.mjs'
      && rep.config.seed === 'pipe-A' && rep.config.ratios === '0.5,0.25,0.25' && rep.config.minGroupSize === 1
      && rep.config.skipTune === false && rep.config.metaFile === 'meta.json' && rep.config.sens.join(',') === '0.75,1'
      && rep.dataset.file === 'dataset.json' && rep.dataset.sha256 === dsSha && rep.dataset.name === 'pipeline-fixture'
      && rep.dataset.version === 'v1' && rep.dataset.frames === 1440 && rep.dataset.labels === 16 && rep.dataset.subjects === 8
      && rep.dataset.syntheticOnly === true
      && rep.split.manifest === 'split/manifest.json' && rep.split.manifestSha256 === manifestSha
      && rep.split.seed === 'pipe-A' && Object.keys(rep.split.assignments).length === 8
      && rep.split.splits.train.subjects.length === 4 && rep.split.splits.val.subjects.length === 2 && rep.split.splits.test.subjects.length === 2
      && rep.split.files.test.sha256 === manifest.files.test.sha256 && rep.split.files.train.sha256 === manifest.files.train.sha256;
    const evalOk = rep.evaluation.mode === 'holdout-test-only' && rep.evaluation.testPart === 'test' && rep.evaluation.tunePart === 'train'
      && rep.evaluation.noTuningOnTest === true && rep.evaluation.frozenTestSha256 === manifest.files.test.sha256
      && /禁止|拒绝/.test(rep.evaluation.tuningGuard)
      && stepById.evaluate.summary.frozenSplitPart === 'test' && stepById.evaluate.summary.frozenSplitVerified === true
      && stepById.evaluate.summary.frozenSplitSha256 === manifest.files.test.sha256
      && stepById.evaluate.summary.subjectCount === 2 && stepById.evaluate.summary.micro.f1 === 1
      && stepById.evaluate.summary.fairness.available === true && stepById.evaluate.summary.fairness.metaSources.includes('meta.json')
      && stepById.evaluate.summary.fairness.dimensionsEvaluated.includes('skinTone')
      && evalRep.frozenSplit.part === 'test' && evalRep.frozenSplit.verified === true && evalRep.frozenSplit.splitSha256 === manifest.files.test.sha256
      && evalRep.subjectCount === 2 && JSON.stringify(evalRep.subjects.map((s) => s.subject).sort()) === JSON.stringify(testSubjects)
      && evalRep.fairness.available === true && evalRep.fairness.metaSources.includes('meta.json')
      && rep.testEvaluation.frozenSplitPart === 'test' && rep.testEvaluation.frozenSplitSha256 === manifest.files.test.sha256;
    const benchOk = stepById.benchmark.summary.frozenSplitPart === 'test' && stepById.benchmark.summary.frozenSplitVerified === true
      && stepById.benchmark.summary.subjectCount === 2 && stepById.benchmark.summary.f1 === benchRep.metrics.f1
      && stepById.benchmark.summary.uf1 === benchRep.metrics.uf1 && stepById.benchmark.summary.uar === benchRep.metrics.uar
      && stepById.benchmark.summary.TP === benchRep.metrics.TP && stepById.benchmark.summary.FP === benchRep.metrics.FP
      && benchRep.metrics.f1 === 1 && benchRep.metrics.FP === 0 && Number.isFinite(benchRep.metrics.uf1) && Number.isFinite(benchRep.metrics.uar)
      && benchRep.dataset.frozenSplit.part === 'test' && benchRep.dataset.frozenSplit.verified === true
      && benchRep.dataset.frozenSplit.splitSha256 === manifest.files.test.sha256
      && rep.testBenchmark.f1 === benchRep.metrics.f1 && rep.testBenchmark.uf1 === benchRep.metrics.uf1;
    const tuneOk = stepById.tune.summary.tunePart === 'train' && stepById.tune.summary.tuneVerified === true
      && stepById.tune.summary.best && [0.75, 1].includes(stepById.tune.summary.best.sensitivity)
      && stepById.tune.summary.recommendedConfig.schema === 'microx-tune-config'
      && ['low', 'balanced', 'high'].includes(stepById.tune.summary.recommendedConfig.preset)
      && stepById.tune.summary.recommendedConfig.applyMode === 'manual-review-only'
      && stepById.tune.summary.recommendedConfig.datasetSplitPart === 'train'
      && stepById.tune.summary.recommendedConfig.datasetSplitSha256 === manifest.files.train.sha256
      && stepById.tune.summary.recommendedConfig.features && Object.values(stepById.tune.summary.recommendedConfig.features).every((v) => v === true)
      && tuneRep.dataset.frozenSplit.part === 'train' && tuneRep.dataset.frozenSplit.verified === true
      && tuneRep.dataset.frozenSplit.splitSha256 === manifest.files.train.sha256
      && tuneRep.recommendedConfig.dataset.frozenSplit.part === 'train'
      && tuneRep.recommendedConfig.sensitivity === stepById.tune.summary.best.sensitivity
      && rep.trainTuning.best.f1 === stepById.tune.summary.best.f1;
    const tailOk = rep.noAccuracyClaim === true && /不代表真实准确率/.test(rep.caveat) && /ACC-02/.test(rep.caveat)
      && /验证流水线：split→evaluate→benchmark→tune 完成/.test(r.stderr) && /仅描述性/.test(r.stderr)
      && r.stdout.trim().startsWith('{') && JSON.parse(r.stdout).schema === 'microx-validation-pipeline';
    if (!(stepsOk && splitOk && evalOk && benchOk && tuneOk && tailOk)) throw new Error(JSON.stringify({ stepsOk, splitOk, evalOk, benchOk, tuneOk, tailOk, steps: rep.steps.map((s) => ({ id: s.id, exit: s.exitCode, artifact: s.artifact })), tuneSummary: rep.trainTuning }));
    check('全流程：split→evaluate→benchmark→tune 全部成功；产物齐全且步骤产物 sha256 一致；test 仅用于 subject_eval/benchmark（frozenSplit 指纹一致）、tune 仅用 train（推荐配置写入且 applyMode=manual-review-only）；公平性 --meta 生效；溯源/声明/摘要完整', true);
  } catch (err) {
    check('全流程：split→evaluate→benchmark→tune 全部成功；产物齐全且步骤产物 sha256 一致；test 仅用于 subject_eval/benchmark（frozenSplit 指纹一致）、tune 仅用 train（推荐配置写入且 applyMode=manual-review-only）；公平性 --meta 生效；溯源/声明/摘要完整', false, String(err.message || err));
  }

  // 2) --skip-tune
  try {
    const out2 = path.join(tmp, 'run-skip');
    const r = run([dsFile, '--out-dir', out2, '--seed', 'pipe-B', '--skip-tune']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const rep = readJson(path.join(out2, 'pipeline-report.json'));
    const ok = rep.config.skipTune === true && rep.config.sens === null && rep.trainTuning === null && rep.evaluation.tunePart === null
      && rep.steps.map((s) => s.id).join(',') === 'split,evaluate,benchmark'
      && fs.existsSync(path.join(out2, 'benchmark-test.json')) && !fs.existsSync(path.join(out2, 'tune-report.json'))
      && /split→evaluate→benchmark 完成/.test(r.stderr) && rep.dataset.sha256 === dsSha;
    if (!ok) throw new Error(JSON.stringify({ config: rep.config, steps: rep.steps.map((s) => s.id), eval: rep.evaluation, tune: rep.trainTuning, stderr: r.stderr.slice(-200) }));
    check('--skip-tune：只执行 split→evaluate→benchmark，三步成功、不生成 tune-report.json，config.sens/trainTuning/evaluation.tunePart 为 null，stderr 摘要正确', true);
  } catch (err) {
    check('--skip-tune：只执行 split→evaluate→benchmark，三步成功、不生成 tune-report.json，config.sens/trainTuning/evaluation.tunePart 为 null，stderr 摘要正确', false, String(err.message || err));
  }

  // 3) 同种子确定性（不同输出目录）
  try {
    if (!baseReport) throw new Error('前置全流程失败');
    const out3 = path.join(tmp, 'run-full-repeat');
    const r = run([dsFile, '--out-dir', out3, '--seed', 'pipe-A', '--ratios', '0.5,0.25,0.25', '--meta', metaFile, '--min-group-size', '1', '--sens', '0.75,1']);
    if (r.status !== 0) throw new Error(`重复退出码=${r.status} stderr=${r.stderr}`);
    const rep2 = readJson(path.join(out3, 'pipeline-report.json'));
    const ok = JSON.stringify(rep2.split.assignments) === JSON.stringify(baseReport.split.assignments)
      && JSON.stringify(rep2.split.files) === JSON.stringify(baseReport.split.files)
      && rep2.split.files.test.sha256 === baseReport.split.files.test.sha256
      && JSON.stringify(rep2.testEvaluation.micro) === JSON.stringify(baseReport.testEvaluation.micro)
      && JSON.stringify(rep2.testBenchmark) === JSON.stringify(baseReport.testBenchmark)
      && rep2.trainTuning.best.sensitivity === baseReport.trainTuning.best.sensitivity
      && rep2.trainTuning.best.preset === baseReport.trainTuning.best.preset
      && JSON.stringify(rep2.trainTuning.recommendedConfig.features) === JSON.stringify(baseReport.trainTuning.recommendedConfig.features)
      && JSON.stringify(rep2.trainTuning.recommendedConfig.metrics) === JSON.stringify(baseReport.trainTuning.recommendedConfig.metrics)
      && rep2.dataset.sha256 === baseReport.dataset.sha256;
    if (!ok) throw new Error(JSON.stringify({ a: baseReport.split.files, b: rep2.split.files, ma: baseReport.testEvaluation, mb: rep2.testEvaluation, ta: baseReport.trainTuning, tb: rep2.trainTuning }));
    check('同种子两次运行（不同输出目录）：受试者 assignments 与 split 文件 sha256、test 指纹、micro 指标、benchmark 摘要、train 推荐配置与指标完全一致（可复现）', true);
  } catch (err) {
    check('同种子两次运行（不同输出目录）：受试者 assignments 与 split 文件 sha256、test 指纹、micro 指标、benchmark 摘要、train 推荐配置与指标完全一致（可复现）', false, String(err.message || err));
  }

  // 4) 参数/输入负例
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 180) });
    };
    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{bad', 'utf8');
    const noFrames = path.join(tmp, 'noframes.json');
    fs.writeFileSync(noFrames, JSON.stringify({ name: 'x', frames: [] }), 'utf8');
    const out = (n) => path.join(tmp, `neg-${n}`);
    expect2('无参数', [], /用法/);
    expect2('缺 --out-dir', [dsFile], /缺少 --out-dir/);
    expect2('缺数据集', ['--out-dir', out(1)], /缺少数据集文件/);
    expect2('多余位置参数', [dsFile, dsFile, '--out-dir', out(2)], /只能指定一个数据集文件/);
    expect2('未知参数', [dsFile, '--out-dir', out(3), '--bogus'], /未知参数 --bogus/);
    expect2('--out-dir 缺值', [dsFile, '--out-dir'], /--out-dir 需要参数值/);
    expect2('--seed 缺值', [dsFile, '--out-dir', out(4), '--seed'], /--seed 需要参数值/);
    expect2('--ratios 缺值', [dsFile, '--out-dir', out(5), '--ratios'], /--ratios 需要参数值/);
    expect2('--meta 缺值', [dsFile, '--out-dir', out(6), '--meta'], /--meta 需要参数值/);
    expect2('--min-group-size 缺值', [dsFile, '--out-dir', out(7), '--min-group-size'], /--min-group-size 需要参数值/);
    expect2('--sens 缺值', [dsFile, '--out-dir', out(8), '--sens'], /--sens 需要参数值/);
    expect2('--seed 空串', [dsFile, '--out-dir', out(9), '--seed', '   '], /--seed 不能为空/);
    expect2('--ratios 总和不为一', [dsFile, '--out-dir', out(10), '--ratios', '0.6,0.2,0.1'], /--ratios 必须为 3 个正数且总和为 1/);
    expect2('--ratios 个数不对', [dsFile, '--out-dir', out(11), '--ratios', '0.6,0.4'], /--ratios 必须为 3 个正数且总和为 1/);
    expect2('--ratios 含 0', [dsFile, '--out-dir', out(12), '--ratios', '0.8,0.2,0'], /--ratios 必须为 3 个正数且总和为 1/);
    expect2('--min-group-size=0', [dsFile, '--out-dir', out(13), '--min-group-size', '0'], /--min-group-size 需要正整数/);
    expect2('--min-group-size 小数', [dsFile, '--out-dir', out(14), '--min-group-size', '1.5'], /--min-group-size 需要正整数/);
    expect2('--sens 越界', [dsFile, '--out-dir', out(15), '--sens', '0.1,1'], /--sens 需要 0\.4–2\.5/);
    expect2('--sens 非数字', [dsFile, '--out-dir', out(16), '--sens', 'abc'], /--sens 需要 0\.4–2\.5/);
    expect2('数据集不存在', [path.join(tmp, 'missing-ds.json'), '--out-dir', out(17)], /无法读取数据集/);
    expect2('数据集坏 JSON', [badJson, '--out-dir', out(18)], /数据集不是有效 JSON/);
    expect2('数据集缺 labels', [noFrames, '--out-dir', out(19)], /需包含 frames 与 labels 数组/);
    expect2('--meta 文件不存在', [dsFile, '--out-dir', out(20), '--meta', path.join(tmp, 'nope.json')], /--meta 文件不存在/);
    const help = run(['--help']);
    const helpOk = help.status === 0 && /用法/.test(help.stdout || '') && /--out-dir/.test(help.stdout || '') && /--skip-tune/.test(help.stdout || '') && /--meta/.test(help.stdout || '') && /--sens/.test(help.stdout || '');
    if (bad.length || !helpOk) throw new Error(JSON.stringify({ bad, helpOk }));
    check('参数/输入负例：无参数/缺必需项/多余数据文件/未知参数/6 个选项缺值/空 seed/非法 ratios·min-group-size·sens/数据集缺失·坏 JSON·缺字段/--meta 缺失均退出 2 且可读；--help 退出 0', true);
  } catch (err) {
    check('参数/输入负例：无参数/缺必需项/多余数据文件/未知参数/6 个选项缺值/空 seed/非法 ratios·min-group-size·sens/数据集缺失·坏 JSON·缺字段/--meta 缺失均退出 2 且可读；--help 退出 0', false, String(err.message || err));
  }

  // 5) split 步骤失败转发（受试者不足 / 缺 subject）与不写报告
  try {
    const outA = path.join(tmp, 'fail-two-subjects');
    const dsTwo = makeDataset(2);
    const dsTwoFile = path.join(tmp, 'ds-two.json');
    fs.writeFileSync(dsTwoFile, JSON.stringify(dsTwo), 'utf8');
    const r1 = run([dsTwoFile, '--out-dir', outA]);
    const dsNoSub = makeDataset(3);
    delete dsNoSub.frames[0].subject;
    delete dsNoSub.labels[0].subject;
    const dsNoSubFile = path.join(tmp, 'ds-nosub.json');
    fs.writeFileSync(dsNoSubFile, JSON.stringify(dsNoSub), 'utf8');
    const outB = path.join(tmp, 'fail-no-subject');
    const r2 = run([dsNoSubFile, '--out-dir', outB]);
    const ok = r1.status === 2 && /步骤 split 失败（退出码 2）/.test(r1.stderr) && /至少需要 3 名受试者/.test(r1.stderr)
      && !fs.existsSync(path.join(outA, 'pipeline-report.json'))
      && r2.status === 2 && /步骤 split 失败（退出码 2）/.test(r2.stderr) && /缺少 subject/.test(r2.stderr)
      && !fs.existsSync(path.join(outB, 'pipeline-report.json'));
    if (!ok) throw new Error(JSON.stringify({ r1: { status: r1.status, stderr: r1.stderr.slice(-300) }, r2: { status: r2.status, stderr: r2.stderr.slice(-300) }, a: fs.existsSync(path.join(outA, 'pipeline-report.json')), b: fs.existsSync(path.join(outB, 'pipeline-report.json')) }));
    check('split 步骤失败转发：受试者不足（2 人）或缺 subject 时退出 2，stderr 含「步骤 split 失败（退出码 2）」与 split 脚本原因，且不写出 pipeline-report.json', true);
  } catch (err) {
    check('split 步骤失败转发：受试者不足（2 人）或缺 subject 时退出 2，stderr 含「步骤 split 失败（退出码 2）」与 split 脚本原因，且不写出 pipeline-report.json', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 一键离线验证流水线回归（ACC-12 / ACC-18） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
