/**
 * tests/run-all.mjs — 一键运行全部自动化测试
 *
 * 用法：node tests/run-all.mjs（或 npm run test:browser）
 * - 先跑纯算法自检 tests/selftest.mjs 与核心统一出口 tests/core_api.mjs（不需要服务器/浏览器）
 * - 若 http://localhost:8765/ 未启动，则自动在本进程内拉起 server.js 并在结束时关闭（TEST-03）
 * - 依次运行 diag / e2e / camera / regress / calibration / visual / rev 等脚本，任一失败则退出码为 1
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'http://localhost:8765/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function serverUp() {
  try {
    const r = await fetch(BASE, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

function runNode(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tests', file)], { cwd: ROOT, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code ?? 1));
    child.on('error', () => resolve(1));
  });
}

let server = null;
const summary = [];
try {
  const schemaCode = await runNode('schema_selftest.mjs');
  summary.push(['schema_selftest.mjs', schemaCode]);
  const selfCode = await runNode('selftest.mjs');
  summary.push(['selftest.mjs', selfCode]);
  const coreApiCode = await runNode('core_api.mjs');
  summary.push(['core_api.mjs', coreApiCode]);
  const goldenCode = await runNode('golden.mjs');
  summary.push(['golden.mjs', goldenCode]);
  const propCode = await runNode('property.mjs');
  summary.push(['property.mjs', propCode]);
  const stressCode = await runNode('stress.mjs');
  summary.push(['stress.mjs', stressCode]);
  const benchmarkToolsCode = await runNode('benchmark_tools.mjs');
  summary.push(['benchmark_tools.mjs', benchmarkToolsCode]);
  const auToolsCode = await runNode('au_tools.mjs');
  summary.push(['au_tools.mjs', auToolsCode]);
  const emotionToolsCode = await runNode('emotion_tools.mjs');
  summary.push(['emotion_tools.mjs', emotionToolsCode]);
  const driftToolsCode = await runNode('drift_tools.mjs');
  summary.push(['drift_tools.mjs', driftToolsCode]);
  const serverCode = await runNode('server.mjs');
  summary.push(['server.mjs', serverCode]);
  const dsToolsCode = await runNode('dataset_tools.mjs');
  summary.push(['dataset_tools.mjs', dsToolsCode]);
  const annotationToolsCode = await runNode('annotation_tools.mjs');
  summary.push(['annotation_tools.mjs', annotationToolsCode]);
  const pipelineToolsCode = await runNode('pipeline_tools.mjs');
  summary.push(['pipeline_tools.mjs', pipelineToolsCode]);
  const lintToolsCode = await runNode('lint_tools.mjs');
  summary.push(['lint_tools.mjs', lintToolsCode]);
  const subjectCiToolsCode = await runNode('subject_ci_tools.mjs');
  summary.push(['subject_ci_tools.mjs', subjectCiToolsCode]);
  const adversarialCode = await runNode('adversarial.mjs');
  summary.push(['adversarial.mjs', adversarialCode]);
  const fuzzCoreCode = await runNode('fuzz_core.mjs');
  summary.push(['fuzz_core.mjs', fuzzCoreCode]);
  const parityCode = await runNode('parity.mjs');
  summary.push(['parity.mjs', parityCode]);
  const fairnessToolsCode = await runNode('fairness_tools.mjs');
  summary.push(['fairness_tools.mjs', fairnessToolsCode]);
  const calibToolsCode = await runNode('calibration_tools.mjs');
  summary.push(['calibration_tools.mjs', calibToolsCode]);
  const losoToolsCode = await runNode('loso_tools.mjs');
  summary.push(['loso_tools.mjs', losoToolsCode]);
  const splitToolsCode = await runNode('split_tools.mjs');
  summary.push(['split_tools.mjs', splitToolsCode]);
  const emotionSplitToolsCode = await runNode('emotion_split_tools.mjs');
  summary.push(['emotion_split_tools.mjs', emotionSplitToolsCode]);
  const frozenSplitToolsCode = await runNode('frozen_split_tools.mjs');
  summary.push(['frozen_split_tools.mjs', frozenSplitToolsCode]);
  const reproCode = await runNode('reproduce.mjs');
  summary.push(['reproduce.mjs', reproCode]);
  const tuneToolsCode = await runNode('tune_tools.mjs');
  summary.push(['tune_tools.mjs', tuneToolsCode]);
  const mutationRunnerCode = await runNode('mutation_runner.mjs');
  summary.push(['mutation_runner.mjs', mutationRunnerCode]);
  const abCompareToolsCode = await runNode('ab_compare_tools.mjs');
  summary.push(['ab_compare_tools.mjs', abCompareToolsCode]);
  const errorReportToolsCode = await runNode('error_report_tools.mjs');
  summary.push(['error_report_tools.mjs', errorReportToolsCode]);
  const consensusToolsCode = await runNode('consensus_tools.mjs');
  summary.push(['consensus_tools.mjs', consensusToolsCode]);
  const multifaceAdversarialCode = await runNode('multiface_adversarial.mjs');
  summary.push(['multiface_adversarial.mjs', multifaceAdversarialCode]);
  const accuracyContractToolsCode = await runNode('accuracy_contract_tools.mjs');
  summary.push(['accuracy_contract_tools.mjs', accuracyContractToolsCode]);
  const annotationTruthToolsCode = await runNode('annotation_truth_tools.mjs');
  summary.push(['annotation_truth_tools.mjs', annotationTruthToolsCode]);
  const oodToolsCode = await runNode('ood_tools.mjs');
  summary.push(['ood_tools.mjs', oodToolsCode]);
  const conformalToolsCode = await runNode('conformal_tools.mjs');
  summary.push(['conformal_tools.mjs', conformalToolsCode]);
  const multimodalToolsCode = await runNode('multimodal_tools.mjs');
  summary.push(['multimodal_tools.mjs', multimodalToolsCode]);
  const activeProbeToolsCode = await runNode('active_probe_tools.mjs');
  summary.push(['active_probe_tools.mjs', activeProbeToolsCode]);
  const individualizeToolsCode = await runNode('individualize_tools.mjs');
  summary.push(['individualize_tools.mjs', individualizeToolsCode]);
  const latentStateToolsCode = await runNode('latent_state_tools.mjs');
  summary.push(['latent_state_tools.mjs', latentStateToolsCode]);
  const evalGovernanceToolsCode = await runNode('eval_governance_tools.mjs');
  summary.push(['eval_governance_tools.mjs', evalGovernanceToolsCode]);
  const informationToolsCode = await runNode('information_tools.mjs');
  summary.push(['information_tools.mjs', informationToolsCode]);
  const fusionToolsCode = await runNode('fusion_tools.mjs');
  summary.push(['fusion_tools.mjs', fusionToolsCode]);
  const inquiryToolsCode = await runNode('inquiry_tools.mjs');
  summary.push(['inquiry_tools.mjs', inquiryToolsCode]);
  const behaviorToolsCode = await runNode('behavior_tools.mjs');
  summary.push(['behavior_tools.mjs', behaviorToolsCode]);
  const avatarToolsCode = await runNode('avatar_tools.mjs');
  summary.push(['avatar_tools.mjs', avatarToolsCode]);
  const identifiabilityToolsCode = await runNode('identifiability_tools.mjs');
  summary.push(['identifiability_tools.mjs', identifiabilityToolsCode]);
  const acc02ReadinessToolsCode = await runNode('acc02_readiness_tools.mjs');
  summary.push(['acc02_readiness_tools.mjs', acc02ReadinessToolsCode]);
  const p0InferenceToolsCode = await runNode('p0_inference_tools.mjs');
  summary.push(['p0_inference_tools.mjs', p0InferenceToolsCode]);
  const ciCoverageCode = await runNode('ci_coverage.mjs');
  summary.push(['ci_coverage.mjs', ciCoverageCode]);

  if (!(await serverUp())) {
    console.log('\n[run-all] 本地服务器未运行，自动启动 server.js 8765 …');
    server = spawn(process.execPath, [path.join(ROOT, 'server.js'), '8765'], { cwd: ROOT, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      if (await serverUp()) { up = true; break; }
    }
    if (!up) throw new Error('自动启动 server.js 失败（端口 8765 可能被占用）');
  }

  for (const file of ['diag.mjs', 'e2e.mjs', 'a11y.mjs', 'camera.mjs', 'regress.mjs', 'calibration.mjs', 'visual.mjs', 'worker.mjs', 'multiface.mjs', 'i18n.mjs', 'render.mjs', 'confidence.mjs', 'consensus_ui.mjs', 'rev.mjs', 'fairness_ui.mjs', 'active_probe_ui.mjs', 'state_inference_ui.mjs', 'soak.mjs']) {
    console.log(`\n========== ${file} ==========`);
    const code = await runNode(file);
    summary.push([file, code]);
  }
} catch (err) {
  console.error('[run-all] 错误：', err?.message || err);
  summary.push(['runner', 1]);
} finally {
  if (server) {
    try { server.kill(); } catch {}
  }
}

console.log('\n========== 汇总 ==========');
let failed = 0;
for (const [name, code] of summary) {
  console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${name}`);
  if (code !== 0) failed += 1;
}
console.log(`\n${summary.length - failed}/${summary.length} 个测试脚本通过`);
process.exit(failed ? 1 : 0);
