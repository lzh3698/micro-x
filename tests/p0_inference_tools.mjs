/**
 * tests/p0_inference_tools.mjs — P0-3 / P0-5 / P0-6 回归（纯 Node，合成工具链演示）
 *
 * 覆盖：
 *  1) state-inference.js：观测映射/特征抽取/演示保形模型/粒子滤波+预测集+OOD 灰度引擎（确定性、非法输入退化、
 *     OOD 告警、compactInferenceSnapshot/buildInferenceMeta 形状与 syntheticOnly/noAccuracyClaim 声明）；
 *  2) schema：meta.stateInference 与 event.stateInference 合法/非法校验（中英可读错误）；
 *  3) 接线静态契约：main.js ?inference=1 灰度、report.js 区块/导出、state.js 会话重置、sw.js 预缓存、i18n 键；
 *  4) P0-6 claim_guard.mjs：当前仓库 PASS；注入违规文案的临时根目录 FAIL（exit 1）；非法参数 exit 2；
 *  5) P0-5 acc02_dryrun.mjs：干跑成功（合成输入、readiness 预期未就绪、工件写全）、无 --out 仅输出、非法参数 exit 2。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  INFERENCE_DEFAULTS, INFERENCE_CAVEAT, observationFromRuntime, extractInferenceFeatures,
  createDemoConformalModel, createRuntimeInference, stepRuntimeInference, compactInferenceSnapshot, buildInferenceMeta,
} from '../assets/js/state-inference.js';
import { validateSessionExport } from '../assets/js/schema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, eps = 1e-6) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const run = (scriptRel, args = [], cwd = ROOT) => spawnSync(process.execPath, [path.join(cwd, scriptRel), ...args], { cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-p0-'));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const copy = (srcRel, dstDir, dstRel = srcRel) => {
  const dst = path.join(dstDir, dstRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(path.join(ROOT, srcRel), dst);
};

const framesFor = () => {
  const out = [];
  for (let i = 0; i < 70; i++) {
    const t = Number((i * 0.25).toFixed(3));
    const high = i >= 36;
    const au = {};
    for (const k of ['AU1', 'AU2', 'AU4', 'AU5', 'AU6', 'AU7', 'AU9', 'AU10', 'AU12', 'AU14', 'AU15', 'AU17', 'AU20', 'AU23', 'AU25', 'AU26']) {
      au[k] = high ? 0.9 : Number((0.05 + 0.002 * (i % 3)).toFixed(4));
    }
    out.push({
      t, au,
      metrics: high ? { stress: 80, arousal: 85, load: 75 } : { stress: 20, arousal: 25 + (i % 5), load: 15 },
      quality: 0.9, stability: 0.9, gazeAversion: high ? 0.7 : 0.2,
      emotionRows: high ? [{ key: 'anger', score: 0.8 }, { key: 'fear', score: 0.5 }] : [{ key: 'joy', score: 0.2 }],
    });
  }
  return out;
};

try {
  // 1) 纯适配层
  try {
    const obs = observationFromRuntime({
      t: 1.5, metrics: { arousal: 60, load: 30, gazeAversion: 0.2 }, stability: 0.8,
      emotionRows: [{ key: 'joy', score: 0.8 }, { key: 'anger', score: 0.2 }],
    });
    const obsMissing = observationFromRuntime({ metrics: {} });
    const okObs = obs.t === 1.5 && near(obs.valence, 0.6) && near(obs.arousal, 0.6) && near(obs.load, 0.3) && near(obs.engagement, 0.8)
      && obsMissing.valence === null && obsMissing.arousal === null && obsMissing.load === null && obsMissing.engagement === null
      && observationFromRuntime(null).valence === null;
    const feat = extractInferenceFeatures({ au: { AU12: 0.5 }, metrics: { stress: 40, arousal: 20 }, quality: 0.8, stability: 0.9 });
    const okFeat = INFERENCE_DEFAULTS.featureKeys.length === 21 && Object.keys(feat).length === 21 && feat.AU12 === 0.5 && feat.stress === 40 && feat.quality === 0.8 && feat.AU23 === null;
    const cm1 = createDemoConformalModel();
    const cm2 = createDemoConformalModel();
    const okCm = cm1.available === true && cm1.syntheticOnly === true && cm1.classes.join(',') === 'calm,engaged,stressed'
      && cm1.calibrationSamples === 90 && JSON.stringify(cm1) === JSON.stringify(cm2) && /不构成真实覆盖保证/.test(cm1.note);
    const eng1 = createRuntimeInference();
    const engBad = stepRuntimeInference({ schema: 'wrong' }, { t: 0 });
    const okEng = eng1.syntheticOnly === true && eng1.noAccuracyClaim === true && eng1.filter.available === true
      && eng1.conformalSyntheticOnly === true && eng1.options.particleCount === 80 && eng1.steps === 0
      && engBad.output.available === false && engBad.output.reason === 'invalid-engine';
    // 反馈 OOD 色：前 36 帧低幅参考，后 34 帧高幅+高指标 → 应触发 OOD/告警
    const runSeq = () => {
      let eng = createRuntimeInference();
      const outs = [];
      for (const f of framesFor()) {
        const step = stepRuntimeInference(eng, f);
        eng = step.engine;
        outs.push(step.output);
      }
      return { eng, outs };
    };
    const seqA = runSeq();
    const seqB = runSeq();
    const last = seqA.eng.lastOutput;
    const lat = last.latent;
    const postSum = Object.values(last.mechanism.posterior).reduce((a, b) => a + b, 0);
    const okSeq = seqA.eng.steps === 70 && last.available === true && last.syntheticOnly === true && last.noAccuracyClaim === true && last.evidenceLevel === 'synthetic_or_toolchain_only'
      && ['calm', 'engaged', 'stressed'].includes(last.mechanism.map) && near(postSum, 1, 1e-4)
      && ['valence', 'arousal', 'load', 'engagement'].every((k) => lat[k] && Number.isFinite(lat[k].mean) && Number.isFinite(lat[k].sd) && Array.isArray(lat[k].ci95) && lat[k].ci95.length === 2)
      && last.predictionSet.available === true && last.predictionSet.classes.length >= 1 && last.predictionSet.syntheticOnly === true
      && last.ood.available === true && ['in-distribution', 'ood'].includes(last.ood.status) && last.ood.syntheticOnly === true
      && /不代表真实读心/.test(INFERENCE_CAVEAT) && !/:\s*(NaN|Infinity|-Infinity)\b/.test(JSON.stringify(seqA.outs));
    const oodLast = last.ood;
    const okOod = oodLast.status === 'ood' && oodLast.alarm === true && Array.isArray(oodLast.reasons) && oodLast.reasons.length >= 1 && oodLast.referenceSamples === INFERENCE_DEFAULTS.oodReferenceSamples && oodLast.windowSamples === INFERENCE_DEFAULTS.oodWindow;
    const okDet = JSON.stringify(seqA.outs) === JSON.stringify(seqB.outs) && JSON.stringify(seqA.eng.lastOutput) === JSON.stringify(seqB.eng.lastOutput);
    // 全缺失/非有限输入退化但不抛错
    let engMask = createRuntimeInference();
    const stepMask = stepRuntimeInference(engMask, { t: 1, au: null, metrics: null, quality: NaN, stability: Infinity, emotionRows: null });
    const okMask = stepMask.output.available === true && stepMask.output.observation.valence === null && stepMask.output.ood.status === 'unavailable'
      && stepMask.output.predictionSet.available === true && !/NaN|Infinity/.test(JSON.stringify(stepMask.output));
    // 自定义真实形状校准模型（syntheticOnly:false 仅测试接线）
    const custom = { ...cm1, syntheticOnly: false };
    const engCustom = createRuntimeInference({ conformalModel: custom });
    const okCustom = engCustom.conformalSyntheticOnly === false && JSON.stringify(engCustom.conformalModel) === JSON.stringify(custom);
    const snap = compactInferenceSnapshot(last);
    const meta = buildInferenceMeta(last);
    const metaOff = buildInferenceMeta(null);
    const okSnap = snap && snap.schema === 'microx-runtime-state-inference' && snap.syntheticOnly === true && snap.noAccuracyClaim === true
      && snap.predictionSet && snap.statePosterior && snap.oodStatus === last.ood.status && snap.oodAlarm === last.ood.alarm
      && meta.enabled === true && meta.syntheticOnly === true && meta.noAccuracyClaim === true && meta.latest.oodStatus === last.ood.status
      && metaOff.enabled === false && metaOff.syntheticOnly === true && metaOff.noAccuracyClaim === true
      && compactInferenceSnapshot(null) === null;
    check('state-inference 适配层：观测/特征映射、演示保形模型确定性、灰度引擎 70 步确定性后验+预测集+OOD 告警、缺失输入退化、自定义校准模型接线、快照/meta 形状', okObs && okFeat && okCm && okEng && okSeq && okOod && okDet && okMask && okCustom && okSnap,
      JSON.stringify({ okObs, okFeat, okCm, okEng, okSeq, okOod, okDet, okMask, okCustom, okSnap, ood: oodLast }));
  } catch (err) {
    check('state-inference 适配层', false, String(err?.stack || err));
  }

  // 2) schema 校验（stateInference 事件/元数据）
  try {
    const base = () => ({
      app: 'MICRO-X', version: '1.0.0', summary: {},
      events: [{ startSec: 0, peak: 0.1, stateInference: { schema: 'microx-runtime-state-inference', version: 1, oodStatus: 'in-distribution', oodAlarm: false, predictionSet: { available: true, classes: ['calm'], size: 1 } } }],
      meta: { config: { detector: {} }, stateInference: { enabled: true, schema: 'microx-runtime-state-inference', version: 1, mode: 'gray-flag', syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_or_toolchain_only', latest: { oodStatus: 'in-distribution' } } },
    });
    const good = validateSessionExport(base());
    const off = base(); off.events[0].stateInference = null; off.meta.stateInference = { enabled: false, syntheticOnly: true, noAccuracyClaim: true };
    const bad = base();
    bad.events[0].stateInference.oodStatus = 'bogus'; bad.events[0].stateInference.oodAlarm = 'yes';
    bad.meta.stateInference.enabled = 'true'; bad.meta.stateInference.latest = [];
    const zh = validateSessionExport(bad); const en = validateSessionExport(bad, 'en');
    const zt = zh.errors.join(' | '); const et = en.errors.join(' | ');
    const ok = good.ok && validateSessionExport(off).ok && !zh.ok && !en.ok
      && zt.includes('events[0].stateInference.oodStatus') && zt.includes('events[0].stateInference.oodAlarm') && zt.includes('meta.stateInference.enabled') && zt.includes('meta.stateInference.latest')
      && et.includes('events[0].stateInference.oodStatus must be in-distribution, ood, unavailable or insufficient') && et.includes('meta.stateInference.latest must be an object or null') && !/[\u4e00-\u9fff]/.test(et);
    check('schema：事件 stateInference 与 meta.stateInference 合法/缺省兼容、非法值中英可读错误', ok, JSON.stringify({ good: good.errors, zh: zh.errors, en: en.errors }));
  } catch (err) {
    check('schema：stateInference 字段校验', false, String(err?.stack || err));
  }

  // 3) 接线静态契约
  try {
    const main = read('assets/js/main.js');
    const report = read('assets/js/report.js');
    const stateJs = read('assets/js/state.js');
    const sw = read('sw.js');
    const i18n = read('assets/js/i18n.js');
    const schema = read('assets/js/schema.js');
    const pkg = JSON.parse(read('package.json'));
    const ok = /const INFERENCE_MODE = new URLSearchParams\(location\.search\)\.get\('inference'\) === '1'/.test(main)
      && /from '\.\/state-inference\.js'/.test(main) && /function maybeStepInference/.test(main) && /if \(INFERENCE_MODE\) maybeStepInference\(now, frame, auEff\)/.test(main)
      && /ev\.stateInference = snap/.test(main) && /elementById|createRuntimeInference\(\{ seed: 42 \}\)/.test(main) && /state\.stateInference = res\.output/.test(main)
      && /buildInferenceMeta\(state\.stateInference\)/.test(report) && /data-state-inference="1"/.test(report) && /stateInference: e\.stateInference \|\| null/.test(report)
      && /inference: null/.test(stateJs) && /stateInference: null/.test(stateJs) && /state\.inference = null;/.test(stateJs) && /state\.stateInference = null;/.test(stateJs)
      && /'\.\/assets\/js\/state-inference\.js'/.test(sw)
      && /'report\.inference\.title': '运行时后验推断/.test(i18n) && /'report\.inference\.title': 'Runtime Posterior Inference/.test(i18n)
      && /'infer\.chip': '后验·灰度演示'/.test(i18n) && /'infer\.chipTitle': \(p\) =>/.test(i18n)
      && /const inferChip = \$\('#inferChip'\)/.test(main) && /function updateInferChip/.test(main) && /inferChip\.hidden = false/.test(main)
      && /id="inferChip"/.test(read('index.html')) && /data-i18n="infer\.chip"/.test(read('index.html'))
      && /meta\.stateInference != null\) validateStateInferenceMeta/.test(schema)
      && pkg.scripts['acc02:dryrun'] === 'node scripts/acc02_dryrun.mjs' && pkg.scripts['claim:guard'] === 'node scripts/claim_guard.mjs'
      && fs.existsSync(path.join(ROOT, 'scripts/acc02_dryrun.mjs')) && fs.existsSync(path.join(ROOT, 'scripts/claim_guard.mjs'));
    check('接线静态契约：main.js ?inference=1 灰度后验（默认关闭）/事件快照、report.js 区块与 meta、state.js 重置、sw.js 预缓存、i18n 键、schema 校验、package 脚本', ok,
      JSON.stringify({ INFERENCE_MODE: /const INFERENCE_MODE/.test(main), maybe: /function maybeStepInference/.test(main), report: /data-state-inference/.test(report), sw: /state-inference\.js/.test(sw), pkg: { dryrun: pkg.scripts['acc02:dryrun'], claim: pkg.scripts['claim:guard'] } }));
  } catch (err) {
    check('接线静态契约', false, String(err?.stack || err));
  }

  // 4) P0-6 claim_guard
  try {
    const cur = run('scripts/claim_guard.mjs');
    let curReport = null; try { curReport = JSON.parse(cur.stdout); } catch {}
    const okCur = cur.status === 0 && curReport && curReport.ok === true && curReport.violations.length === 0
      && curReport.invariants.every((x) => x.ok === true) && curReport.scanned.length === 4;
    // 违规注入（临时根目录）：复制所需文件并在 README 注入正向断言
    const badRoot = path.join(tmp, 'bad-root');
    for (const rel of ['index.html', 'assets/js/i18n.js', 'assets/js/psych.js', 'README.md', 'docs/模型卡.md', 'accuracy-scorecard.json']) copy(rel, path.join(badRoot, path.dirname(rel)), path.basename(rel));
    fs.appendFileSync(path.join(badRoot, 'README.md'), '\n我们可以精准读心，准确率高达 99%。\n', 'utf8');
    const badRun = run('scripts/claim_guard.mjs', ['--root', badRoot]);
    let badReport = null; try { badReport = JSON.parse(badRun.stdout); } catch {}
    const okBad = badRun.status === 1 && badReport && badReport.ok === false && badReport.violations.length >= 2
      && badReport.violations.some((v) => v.file === 'README.md' && v.rule === 'zh-mindread-positive')
      && badReport.violations.some((v) => v.rule === 'zh-accuracy-number');
    // 否定句不误报（“我们不代表真实读心，准确率 xx% 仅…”）
    const negRoot = path.join(tmp, 'neg-root');
    for (const rel of ['index.html', 'assets/js/i18n.js', 'assets/js/psych.js', 'README.md', 'docs/模型卡.md', 'accuracy-scorecard.json']) copy(rel, path.join(negRoot, path.dirname(rel)), path.basename(rel));
    fs.appendFileSync(path.join(negRoot, 'README.md'), '\n本工具不代表真实读心，也不宣称可以精准测谎；合成通过不等于真实精度。\n', 'utf8');
    const negRun = run('scripts/claim_guard.mjs', ['--root', negRoot]);
    const okNeg = negRun.status === 0;
    // 缺不变量：模型卡缺失 → FAIL
    fs.rmSync(path.join(badRoot, 'accuracy-scorecard.json'));
    const invRun = run('scripts/claim_guard.mjs', ['--root', badRoot]);
    let invReport = null; try { invReport = JSON.parse(invRun.stdout); } catch {}
    const okInv = invRun.status === 1 && invReport && invReport.invariants.some((x) => x.id === 'scorecard-no-accuracy-claim' && x.ok === false);
    const help = run('scripts/claim_guard.mjs', ['--help']);
    const badArg = run('scripts/claim_guard.mjs', ['--nope']);
    const okMisc = help.status === 0 && badArg.status === 2;
    check('P0-6 claim_guard：当前仓库 0 违规且 4 项不变量通过；注入“精准读心/准确率 99%”临时根目录 exit 1 且命中规则；否定/边界声明不误报；缺记分卡不变量失败；--help/非法参数', okCur && okBad && okNeg && okInv && okMisc,
      JSON.stringify({ cur: { status: cur.status, ok: curReport?.ok, v: curReport?.violations?.length, inv: curReport?.invariants?.map((x) => [x.id, x.ok]) }, bad: { status: badRun.status, v: badReport?.violations?.map((v) => v.rule) }, neg: negRun.status, inv: { status: invRun.status, inv: invReport?.invariants?.map((x) => [x.id, x.ok]) }, help: help.status, badArg: badArg.status }));
  } catch (err) {
    check('P0-6 claim_guard', false, String(err?.stack || err));
  }

  // 5) P0-5 acc02_dryrun
  try {
    const outDir = path.join(tmp, 'dryrun-out');
    const r1 = run('scripts/acc02_dryrun.mjs', ['--out', outDir]);
    let rep1 = null; try { rep1 = JSON.parse(r1.stdout); } catch {}
    const expectedFiles = ['session.json', 'annotations.json', 'multimodal-sim.json', 'intake-manifest.json', 'readiness-report.json', 'gap-list.md'];
    const filesOk = expectedFiles.every((f) => fs.existsSync(path.join(outDir, f)));
    const ok1 = r1.status === 0 && rep1 && rep1.schema === 'microx-acc02-dryrun' && rep1.ok === true && rep1.syntheticOnly === true
      && rep1.noAccuracyClaim === true && rep1.realDataVerified === false && rep1.requiresHumanReview === true
      && rep1.steps.length === 4 && rep1.steps.every((s) => s.ok === true) && rep1.steps.find((s) => s.id === 'readiness-audit')?.expectedNotReady === true
      && rep1.readiness.intakeReady === false && rep1.readiness.totalGates === 14 && rep1.readiness.passedGates < 14
      && rep1.readiness.gaps.length === rep1.readiness.failedGates.length && rep1.readiness.gaps.length > 0 && rep1.gapList.length === rep1.readiness.gaps.length
      && rep1.artifacts.outDir === outDir && rep1.written && rep1.written.length >= 6 && filesOk
      && /不代表真实数据验证/.test(rep1.caveat) && /readiness 预期未就绪/.test(rep1.gapListMd || '');
    const gapMd = fs.readFileSync(path.join(outDir, 'gap-list.md'), 'utf8');
    const okGap = /# ACC-02 干跑缺口清单/.test(gapMd) && /- \[ \] \*\*/.test(gapMd);
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'intake-manifest.json'), 'utf8'));
    const okManifest = manifest.schema === 'microx-acc02-intake' && manifest.studyId === 'dryrun-synthetic-only';
    const r2 = run('scripts/acc02_dryrun.mjs');
    let rep2 = null; try { rep2 = JSON.parse(r2.stdout); } catch {}
    const ok2 = r2.status === 0 && rep2 && rep2.ok === true && rep2.written === undefined && rep2.artifacts.outDir === null && rep2.readiness.intakeReady === false;
    const rBad = run('scripts/acc02_dryrun.mjs', ['--out']);
    const rBad2 = run('scripts/acc02_dryrun.mjs', ['--bogus']);
    const rHelp = run('scripts/acc02_dryrun.mjs', ['--help']);
    const ok3 = rBad.status === 2 && rBad2.status === 2 && rHelp.status === 0;
    check('P0-5 acc02_dryrun：合成输入干跑 4 步全 ok、工件写全、readiness 14 门禁预期未就绪且缺口清单一致；无 --out 仅输出 JSON；--out 缺值/未知参数 exit 2/--help exit 0', ok1 && okGap && okManifest && ok2 && ok3,
      JSON.stringify({ status: r1.status, rep1: rep1 && { ok: rep1.ok, steps: rep1.steps, readiness: { ready: rep1.readiness?.intakeReady, passed: rep1.readiness?.passedGates, total: rep1.readiness?.totalGates, gaps: rep1.readiness?.gaps?.length }, filesOk, written: rep1.written }, r2: { status: r2.status, ok: rep2?.ok, outDir: rep2?.artifacts?.outDir }, bad: [rBad.status, rBad2.status, rHelp.status], stderr: (r1.stderr || '').slice(0, 240) }));
  } catch (err) {
    check('P0-5 acc02_dryrun', false, String(err?.stack || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== P0-3/P0-5/P0-6 回归（运行时后验灰度 / ACC-02 干跑 / 文案声明守卫） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
