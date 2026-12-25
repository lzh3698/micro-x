/**
 * scripts/validation_pipeline.mjs — 一键离线验证流水线（ACC-12 / ACC-18 / ACC-10 / EXT-B-06）
 *
 * 用法：
 *   node scripts/validation_pipeline.mjs dataset.json --out-dir validation-run/
 *     [--seed 42] [--ratios 0.6,0.2,0.2] [--meta fairness.json] [--min-group-size 5]
 *     [--sens 0.75,1,1.25,1.5,2] [--skip-tune] [--help]
 *
 * 步骤（全部调用仓库内既有工具，不重复实现算法）：
 *   1) split     scripts/split_dataset.mjs        按受试者固定划分 train/val/test 并冻结 test.json 指纹
 *   2) evaluate  scripts/subject_eval.mjs         test 划分 + 冻结清单校验 → 按受试者 micro/macro/最差 + 公平性分层
 *   3) benchmark tests/benchmark.mjs              test 划分 + 冻结清单校验 → 事件级/帧级 UF1·UAR/per-AU 指标
 *   4) tune      scripts/tune_params.mjs          train 划分 + 冻结清单校验 → 灵敏度网格/推荐配置（禁止 test 调参）
 * 产物（全部位于 --out-dir）：
 *   split/train.json、split/val.json、split/test.json、split/manifest.json、
 *   test-eval.json、benchmark-test.json、tune-report.json（--skip-tune 时不生成）、pipeline-report.json
 * 溯源：pipeline-report.json（schema microx-validation-pipeline）记录数据集 sha256、划分清单与各步骤
 *   退出码/耗时/产物 sha256/摘要，并显式标注「仅 holdout test 评测、调参仅用 train、noTuningOnTest=true」。
 *
 * 说明：流水线只自动执行既有离线工具链并汇编溯源；合成夹具或单次运行不代表真实准确率/泛化/公平性结论；
 *       真实结论需合规多受试者标注数据、预注册分析与冻结测试集（ACC-02 / ACC-12 / ACC-18）。
 *       退出码：0 全部成功；2 参数/输入或 split 失败；1 后续步骤失败（错误信息含失败步骤 stderr 摘要）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../assets/js/version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = [
  '用法：node scripts/validation_pipeline.mjs dataset.json --out-dir validation-run/ [选项]',
  '  --out-dir DIR          输出目录（必需；每次运行请使用独立目录）',
  '  --seed STR             受试者划分种子（默认 42）',
  '  --ratios a,b,c         train/val/test 受试者比例（默认 0.6,0.2,0.2，和必须为 1）',
  '  --meta file.json       传给 subject_eval 的公平性元数据（可选）',
  '  --min-group-size N     公平性最小分组（默认 5）',
  '  --sens a,b,c           tune 灵敏度网格（默认 0.75,1,1.25,1.5,2）',
  '  --skip-tune            跳过 tune 步骤（不生成 tune-report.json）',
  '  --help                 显示本帮助',
  '说明：按受试者划分→冻结 test 仅用于最终评测→仅在 train 上网格搜索/给出推荐配置；',
  '      不自动改写 config.js；真实标注集与真实指标仍待 ACC-02。',
].join('\n');
const fail = (msg, code = 2) => { console.error(msg); process.exit(code); };
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

const args = process.argv.slice(2);
if (!args.length) fail(USAGE);
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
let datasetArg = null;
let outDirArg = null;
let seed = '42';
let ratios = '0.6,0.2,0.2';
let metaArg = null;
let minGroupSize = 5;
let sensArg = '0.75,1,1.25,1.5,2';
let skipTune = false;
const valueFlags = new Set(['--out-dir', '--seed', '--ratios', '--meta', '--min-group-size', '--sens']);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--skip-tune') { skipTune = true; continue; }
  if (valueFlags.has(a)) {
    const v = args[i + 1];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
    i += 1;
    if (a === '--out-dir') outDirArg = v;
    else if (a === '--seed') seed = v;
    else if (a === '--ratios') ratios = v;
    else if (a === '--meta') metaArg = v;
    else if (a === '--min-group-size') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) fail(`--min-group-size 需要正整数（当前 ${v}）\n${USAGE}`);
      minGroupSize = n;
    } else if (a === '--sens') {
      const vals = v.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
      if (!vals.length || vals.some((x) => !Number.isFinite(x) || x < 0.4 || x > 2.5)) fail(`--sens 需要 0.4–2.5 的逗号分隔列表（当前 ${v}）\n${USAGE}`);
      sensArg = v.split(',').map((s) => s.trim()).filter(Boolean).join(',');
    }
  } else if (a.startsWith('--')) {
    fail(`未知参数 ${a}\n${USAGE}`);
  } else {
    if (datasetArg) fail(`只能指定一个数据集文件（多余：${a}）\n${USAGE}`);
    datasetArg = a;
  }
}
if (!datasetArg) fail(`缺少数据集文件\n${USAGE}`);
if (!outDirArg) fail(`缺少 --out-dir 输出目录\n${USAGE}`);
if (seed.trim() === '') fail('--seed 不能为空');
{
  const parts = ratios.split(',').map((s) => s.trim());
  const vals = parts.map(Number);
  if (parts.length !== 3 || vals.some((v) => !Number.isFinite(v) || v <= 0) || Math.abs(vals.reduce((a, b) => a + b, 0) - 1) > 1e-6) {
    fail(`--ratios 必须为 3 个正数且总和为 1（当前 ${ratios}）\n${USAGE}`);
  }
}

const datasetFile = path.resolve(datasetArg);
let datasetBytes;
try {
  if (!statSync(datasetFile).isFile()) fail(`数据集不是文件：${datasetArg}`);
  datasetBytes = readFileSync(datasetFile);
} catch (err) {
  fail(`无法读取数据集 ${datasetArg}：${err?.message || err}`);
}
let datasetParsed;
try { datasetParsed = JSON.parse(datasetBytes.toString('utf8').replace(/^\uFEFF/, '')); }
catch (err) { fail(`数据集不是有效 JSON（${datasetArg}）：${err?.message || err}`); }
if (!datasetParsed || !Array.isArray(datasetParsed.frames) || !Array.isArray(datasetParsed.labels)) {
  fail('数据集需包含 frames 与 labels 数组（由 import_dataset.mjs / build_dataset.mjs 生成）');
}
const datasetSha = sha256(datasetBytes);

let metaFile = null;
if (metaArg) {
  metaFile = path.resolve(metaArg);
  if (!existsSync(metaFile)) fail(`--meta 文件不存在：${metaArg}`);
}

const outDir = path.resolve(outDirArg);
const splitDir = path.join(outDir, 'split');
const manifestPath = path.join(splitDir, 'manifest.json');
const trainFile = path.join(splitDir, 'train.json');
const valFile = path.join(splitDir, 'val.json');
const testFile = path.join(splitDir, 'test.json');
const stepsOut = [];
const relForLog = (p) => {
  const rel = path.relative(outDir, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : p;
};

function runStep(id, label, scriptRel, childArgs, artifactRel = null) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [path.join(ROOT, scriptRel), ...childArgs], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 600000,
  });
  const durationMs = Date.now() - started;
  const exitCode = typeof r.status === 'number' ? r.status : 1;
  const entry = {
    id, label, script: scriptRel,
    args: childArgs.map((a) => relForLog(a)),
    exitCode, durationMs,
    stdoutSha256: sha256(Buffer.from(r.stdout || '', 'utf8')),
    stderrTail: String(r.stderr || '').trim().split(/\r?\n/).slice(-4).join('\n'),
  };
  return { entry, stdout: r.stdout || '', stderr: r.stderr || '', exitCode, artifactRel };
}

function failStep(id, res, extra = '') {
  const msg = `步骤 ${id} 失败（退出码 ${res.exitCode}）${extra ? `：${extra}` : ''}\n${res.stderr.trim().split(/\r?\n/).slice(-12).join('\n')}`;
  console.error(msg);
  process.exit(id === 'split' ? 2 : 1);
}

try {
  mkdirSync(outDir, { recursive: true });
  mkdirSync(splitDir, { recursive: true });
} catch (err) {
  fail(`无法创建输出目录 ${outDirArg}：${err?.message || err}`);
}

// 1) split：按受试者固定划分 + 冻结清单
const splitArgs = [datasetFile, '--out-dir', splitDir, '--seed', seed, '--ratios', ratios];
const splitRes = runStep('split', '受试者级固定划分 train/val/test 并冻结 test.json', 'scripts/split_dataset.mjs', splitArgs);
if (splitRes.exitCode !== 0) failStep('split', splitRes);
if (!existsSync(manifestPath) || !existsSync(trainFile) || !existsSync(testFile)) failStep('split', splitRes, '未生成 manifest/train/test 文件');
const manifestBytes = readFileSync(manifestPath);
const manifest = readJson(manifestPath);
stepsOut.push({ ...splitRes.entry, artifact: 'split/manifest.json', artifactSha256: sha256(manifestBytes) });

// 2) subject_eval：仅冻结 test 划分 + 公平性分层
const subjectArgs = [testFile, '--split-manifest', manifestPath, '--split-part', 'test', '--min-group-size', String(minGroupSize)];
if (metaFile) subjectArgs.push('--meta', metaFile);
const subjectRes = runStep('evaluate', '冻结 test 划分子受试者评测与公平性分层', 'scripts/subject_eval.mjs', subjectArgs);
if (subjectRes.exitCode !== 0) failStep('evaluate', subjectRes);
let evalReport;
try { evalReport = JSON.parse(subjectRes.stdout); }
catch (err) { failStep('evaluate', subjectRes, `输出不是有效 JSON：${err?.message || err}`); }
const evalPath = path.join(outDir, 'test-eval.json');
const evalText = JSON.stringify(evalReport, null, 2) + '\n';
writeFileSync(evalPath, evalText, 'utf8');
stepsOut.push({
  ...subjectRes.entry, artifact: 'test-eval.json', artifactSha256: sha256(Buffer.from(evalText, 'utf8')),
  summary: {
    subjectCount: evalReport.subjectCount,
    micro: evalReport.micro,
    macro: evalReport.macro,
    worstSubject: evalReport.worstSubject,
    fairness: {
      available: !!evalReport.fairness?.available,
      dimensionsEvaluated: evalReport.fairness?.dimensionsEvaluated || [],
      warningCount: evalReport.fairness?.warningCount ?? null,
      metaSources: evalReport.fairness?.metaSources || [],
    },
    frozenSplitPart: evalReport.frozenSplit?.part ?? null,
    frozenSplitVerified: evalReport.frozenSplit?.verified === true,
    frozenSplitSha256: evalReport.frozenSplit?.splitSha256 ?? null,
  },
});

// 3) benchmark：仅冻结 test 划分
const benchArgs = [testFile, '--split-manifest', manifestPath, '--split-part', 'test'];
const benchRes = runStep('benchmark', '冻结 test 划分事件级/帧级基准指标', 'tests/benchmark.mjs', benchArgs);
if (benchRes.exitCode !== 0) failStep('benchmark', benchRes);
let benchReport;
try { benchReport = JSON.parse(benchRes.stdout); }
catch (err) { failStep('benchmark', benchRes, `输出不是有效 JSON：${err?.message || err}`); }
const benchPath = path.join(outDir, 'benchmark-test.json');
const benchText = JSON.stringify(benchReport, null, 2) + '\n';
writeFileSync(benchPath, benchText, 'utf8');
stepsOut.push({
  ...benchRes.entry, artifact: 'benchmark-test.json', artifactSha256: sha256(Buffer.from(benchText, 'utf8')),
  summary: {
    TP: benchReport.metrics?.TP ?? null, FP: benchReport.metrics?.FP ?? null, FN: benchReport.metrics?.FN ?? null,
    precision: benchReport.metrics?.precision ?? null, recall: benchReport.metrics?.recall ?? null, f1: benchReport.metrics?.f1 ?? null,
    uf1: benchReport.metrics?.uf1 ?? null, uar: benchReport.metrics?.uar ?? null,
    falseAlarmsPerMinute: benchReport.metrics?.falseAlarmsPerMinute ?? null,
    avgLatencyMs: benchReport.metrics?.avgLatencyMs ?? null,
    subjectCount: benchReport.dataset?.subjectCount ?? null,
    frozenSplitPart: benchReport.dataset?.frozenSplit?.part ?? null,
    frozenSplitVerified: benchReport.dataset?.frozenSplit?.verified === true,
  },
});

// 4) tune：仅 train 划分（禁止冻结 test 调参）
let tuneSummary = null;
if (!skipTune) {
  const tuneArgs = [trainFile, '--split-manifest', manifestPath, '--split-part', 'train', '--sens', sensArg];
  const tuneRes = runStep('tune', '仅 train 划分灵敏度网格与推荐配置（不写回 config.js）', 'scripts/tune_params.mjs', tuneArgs);
  if (tuneRes.exitCode !== 0) failStep('tune', tuneRes);
  let tuneReport;
  try { tuneReport = JSON.parse(tuneRes.stdout); }
  catch (err) { failStep('tune', tuneRes, `输出不是有效 JSON：${err?.message || err}`); }
  const tunePath = path.join(outDir, 'tune-report.json');
  const tuneText = JSON.stringify(tuneReport, null, 2) + '\n';
  writeFileSync(tunePath, tuneText, 'utf8');
  tuneSummary = {
    best: tuneReport.best || null,
    recommendedConfig: tuneReport.recommendedConfig ? {
      schema: tuneReport.recommendedConfig.schema,
      sensitivity: tuneReport.recommendedConfig.sensitivity,
      preset: tuneReport.recommendedConfig.preset,
      features: tuneReport.recommendedConfig.features,
      metrics: tuneReport.recommendedConfig.metrics,
      applyMode: tuneReport.recommendedConfig.applyMode,
      datasetSplitPart: tuneReport.recommendedConfig.dataset?.frozenSplit?.part ?? null,
      datasetSplitSha256: tuneReport.recommendedConfig.dataset?.frozenSplit?.splitSha256 ?? null,
    } : null,
    tunePart: tuneReport.dataset?.frozenSplit?.part ?? null,
    tuneVerified: tuneReport.dataset?.frozenSplit?.verified === true,
  };
  stepsOut.push({
    ...tuneRes.entry, artifact: 'tune-report.json', artifactSha256: sha256(Buffer.from(tuneText, 'utf8')),
    summary: tuneSummary,
  });
}

const subjects = [...new Set(datasetParsed.labels.map((l) => l && l.subject).filter((s) => s != null).map(String))].sort();
const report = {
  schema: 'microx-validation-pipeline',
  version: 1,
  generatedAt: new Date().toISOString(),
  appVersion: APP_VERSION,
  tool: 'scripts/validation_pipeline.mjs',
  config: {
    seed, ratios, minGroupSize,
    sens: skipTune ? null : sensArg.split(',').map(Number),
    skipTune,
    metaFile: metaFile ? path.basename(metaFile) : null,
  },
  dataset: {
    file: path.basename(datasetFile),
    sha256: datasetSha,
    name: datasetParsed.name ?? null,
    version: datasetParsed.version ?? null,
    frames: datasetParsed.frames.length,
    labels: datasetParsed.labels.length,
    subjects: subjects.length,
    syntheticOnly: datasetParsed.syntheticOnly === true,
  },
  split: {
    manifest: 'split/manifest.json',
    manifestSha256: sha256(manifestBytes),
    seed: manifest.seed,
    ratios: manifest.ratios,
    assignments: manifest.assignments,
    splits: manifest.splits,
    files: manifest.files,
  },
  evaluation: {
    mode: 'holdout-test-only',
    testPart: 'test',
    tunePart: skipTune ? null : 'train',
    noTuningOnTest: true,
    frozenTestSha256: manifest.files?.test?.sha256 ?? null,
    tuningGuard: 'tune_params --split-part test 拒绝执行；流水线仅对 train 调参，test 仅用于 subject_eval/benchmark 最终评测',
  },
  testEvaluation: stepsOut.find((s) => s.id === 'evaluate')?.summary || null,
  testBenchmark: stepsOut.find((s) => s.id === 'benchmark')?.summary || null,
  trainTuning: tuneSummary,
  steps: stepsOut,
  noAccuracyClaim: true,
  caveat: '流水线只自动执行既有离线工具链（按受试者划分→冻结 test 最终评测→仅在 train 网格搜索）并汇编溯源；合成夹具或单次运行不代表真实准确率/泛化/公平性结论；真实结论需合规多受试者标注数据、预注册分析与冻结测试集（ACC-02 / ACC-12 / ACC-18）。',
};
const reportText = JSON.stringify(report, null, 2) + '\n';
writeFileSync(path.join(outDir, 'pipeline-report.json'), reportText, 'utf8');
console.log(reportText);
console.error(`\n验证流水线：${stepsOut.map((s) => s.id).join('→')} 完成（test 受试者 ${evalReport.subjectCount}，micro F1=${evalReport.micro?.f1}，benchmark F1=${benchReport.metrics?.f1} UF1=${benchReport.metrics?.uf1} UAR=${benchReport.metrics?.uar}${tuneSummary ? `，train 推荐灵敏度=${tuneSummary.best?.sensitivity}（${tuneSummary.best?.preset}）` : ''}）· 产物目录 ${outDirArg} · 仅描述性/离线流水线，不代表真实准确率`);
process.exit(0);
