/**
 * tests/ci_coverage.mjs — 工程治理回归（纯 Node，无浏览器）
 *
 * 目的：防止新增纯 Node 测试只接入 run-all 而漏掉 GitHub Actions CI，或 package.json 脚本指向不存在文件。
 * 检查：
 *  1) package.json 所有 script 中引用的 node 目标文件存在；新增的 benchmark/validate:au/validate:emotion/
 *     analyze:drift/fairness/check:ci 入口映射正确；
 *  2) tests/run-all.mjs 的 Node 测试列表与浏览器测试列表可解析、文件全部存在、互不重叠且无重复；
 *  3) run-all 中每个 Node-only 测试（含 core_api/calibration_tools/loso_tools/split_tools/emotion_split_tools/frozen_split_tools/ci_coverage）都出现在 .github/workflows/ci.yml；
 *     浏览器测试不误入 CI；Node 22/24 矩阵与 benchmark 报告 artifact 配置仍在。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const pkg = JSON.parse(read('package.json'));
const pkgText = JSON.stringify(pkg);
void pkgText;
const scripts = pkg.scripts || {};
const runAll = read('tests/run-all.mjs');
const ci = read('.github/workflows/ci.yml');

// 解析 run-all.mjs 中 Node 测试（runNode('x.mjs')）与浏览器测试数组
const nodeTests = [...runAll.matchAll(/runNode\('([^']+\.mjs)'\)/g)].map((m) => m[1]);
const browserMatch = runAll.match(/for \(const file of \[([^\]]+)\]\)/);
const browserTests = browserMatch ? [...browserMatch[1].matchAll(/'([^']+\.mjs)'/g)].map((m) => m[1]) : [];
const ciTests = [...ci.matchAll(/run:\s*node\s+tests\/([\w.-]+\.mjs)/g)].map((m) => m[1]);

try {
  // 1) package.json 脚本目标存在 + 新入口映射
  const scriptTargetIssues = [];
  for (const [name, cmd] of Object.entries(scripts)) {
    if (typeof cmd !== 'string') { scriptTargetIssues.push(`${name}: 非字符串`); continue; }
    const m = /^node\s+([^\s>]+\.m?js)\b/.exec(cmd.trim());
    if (!m) continue;
    if (!fs.existsSync(path.join(ROOT, m[1]))) scriptTargetIssues.push(`${name} → 缺少 ${m[1]}`);
  }
  const expectScripts = {
    benchmark: 'node tests/benchmark.mjs',
    'validate:au': 'node scripts/validate_au.mjs',
    'validate:emotion': 'node scripts/validate_emotion.mjs',
    agreement: 'node scripts/annotation_agreement.mjs',
    pipeline: 'node scripts/validation_pipeline.mjs',
    'lint:dataset': 'node scripts/lint_dataset.mjs',
    'soak:kiosk': 'node scripts/soak_kiosk.mjs',
    'analyze:drift': 'node scripts/analyze_calibration_drift.mjs',
    fairness: 'node scripts/subject_eval.mjs',
    'split:data': 'node scripts/split_dataset.mjs',
    'split:emotion': 'node scripts/split_emotion_dataset.mjs',
    'check:frozen': 'node tests/frozen_split_tools.mjs',
    'check:ci': 'node tests/ci_coverage.mjs',
    'test:core': 'node tests/core_api.mjs',
    mutation: 'node scripts/mutation_test.mjs',
    'ab:compare': 'node scripts/compare_runs.mjs',
    'error:report': 'node scripts/error_report.mjs',
    'accuracy:contract': 'node scripts/accuracy_contract.mjs',
    'ood:eval': 'node scripts/ood_eval.mjs',
    'conformal:eval': 'node scripts/conformal_eval.mjs',
    'import:multimodal': 'node scripts/import_multimodal.mjs',
    'probe:eval': 'node scripts/active_probe_eval.mjs',
    individualize: 'node scripts/individualize.mjs',
    'latent:eval': 'node scripts/latent_state_eval.mjs',
    'blind:eval': 'node scripts/blind_eval_protocol.mjs',
    invariance: 'node scripts/measurement_invariance.mjs',
    validity: 'node scripts/predictive_validity.mjs',
    'info:eval': 'node scripts/information_eval.mjs',
    'fusion:eval': 'node scripts/fusion_eval.mjs',
    'inquiry:eval': 'node scripts/inquiry_eval.mjs',
    'behavior:eval': 'node scripts/behavior_eval.mjs',
    'avatar:eval': 'node scripts/avatar_eval.mjs',
    'identifiability:eval': 'node scripts/identifiability_eval.mjs',
    'acc02:readiness': 'node scripts/acc02_readiness.mjs',
  };
  const mappingOk = Object.entries(expectScripts).every(([k, v]) => scripts[k] === v);
  check('package.json scripts：所有 node 目标文件存在；benchmark / validate:au / validate:emotion / agreement / pipeline / lint:dataset / soak:kiosk / analyze:drift / fairness / split:data / split:emotion / check:frozen / check:ci / test:core / mutation / ab:compare / error:report / accuracy:contract / ood:eval / conformal:eval / import:multimodal / probe:eval / individualize / latent:eval / blind:eval / invariance / validity / info:eval / fusion:eval / inquiry:eval / behavior:eval / avatar:eval / identifiability:eval / acc02:readiness 入口映射正确',
    scriptTargetIssues.length === 0 && mappingOk,
    JSON.stringify({ scriptTargetIssues, mapping: Object.fromEntries(Object.keys(expectScripts).map((k) => [k, scripts[k]])) }));
} catch (err) {
  check('package.json scripts：所有 node 目标文件存在；benchmark / validate:au / validate:emotion / agreement / pipeline / lint:dataset / soak:kiosk / analyze:drift / fairness / split:data / split:emotion / check:frozen / check:ci / test:core / mutation / ab:compare / error:report / accuracy:contract / ood:eval / conformal:eval / import:multimodal / probe:eval / individualize / latent:eval / blind:eval / invariance / validity / info:eval / fusion:eval / inquiry:eval / behavior:eval / avatar:eval / identifiability:eval / acc02:readiness 入口映射正确', false, String(err.message || err));
}

try {
  // 2) run-all 测试列表完整、存在、互不重叠、无重复
  const missingFiles = [...nodeTests, ...browserTests].filter((f) => !fs.existsSync(path.join(ROOT, 'tests', f)));
  const nodeDup = nodeTests.filter((f, i) => nodeTests.indexOf(f) !== i);
  const browserDup = browserTests.filter((f, i) => browserTests.indexOf(f) !== i);
  const overlap = nodeTests.filter((f) => browserTests.includes(f));
  const ok = nodeTests.length >= 21 && browserTests.length >= 14
    && missingFiles.length === 0 && nodeDup.length === 0 && browserDup.length === 0 && overlap.length === 0
    && nodeTests.includes('core_api.mjs') && nodeTests.includes('calibration_tools.mjs') && nodeTests.includes('loso_tools.mjs') && nodeTests.includes('split_tools.mjs') && nodeTests.includes('emotion_split_tools.mjs') && nodeTests.includes('frozen_split_tools.mjs') && nodeTests.includes('ci_coverage.mjs')
    && nodeTests.includes('fairness_tools.mjs') && nodeTests.includes('annotation_tools.mjs') && nodeTests.includes('pipeline_tools.mjs') && nodeTests.includes('lint_tools.mjs') && nodeTests.includes('subject_ci_tools.mjs')
    && nodeTests.includes('adversarial.mjs') && nodeTests.includes('fuzz_core.mjs') && nodeTests.includes('parity.mjs') && nodeTests.includes('mutation_runner.mjs') && nodeTests.includes('ab_compare_tools.mjs') && nodeTests.includes('error_report_tools.mjs') && nodeTests.includes('consensus_tools.mjs') && nodeTests.includes('multiface_adversarial.mjs') && nodeTests.includes('accuracy_contract_tools.mjs') && nodeTests.includes('annotation_truth_tools.mjs') && nodeTests.includes('ood_tools.mjs') && nodeTests.includes('conformal_tools.mjs') && nodeTests.includes('multimodal_tools.mjs') && nodeTests.includes('active_probe_tools.mjs') && nodeTests.includes('individualize_tools.mjs') && nodeTests.includes('latent_state_tools.mjs') && nodeTests.includes('eval_governance_tools.mjs') && nodeTests.includes('information_tools.mjs') && nodeTests.includes('fusion_tools.mjs') && nodeTests.includes('inquiry_tools.mjs') && nodeTests.includes('behavior_tools.mjs') && nodeTests.includes('avatar_tools.mjs') && nodeTests.includes('identifiability_tools.mjs') && nodeTests.includes('acc02_readiness_tools.mjs')
    && browserTests.includes('consensus_ui.mjs') && browserTests.includes('rev.mjs') && browserTests.includes('multiface.mjs') && browserTests.includes('fairness_ui.mjs') && browserTests.includes('soak.mjs') && browserTests.includes('active_probe_ui.mjs');
  check('run-all.mjs 测试清单：Node/浏览器列表可解析、文件均存在、无重复且互不重叠（Node ≥21、浏览器 ≥14，含 core_api/annotation_tools/pipeline_tools/lint_tools/subject_ci_tools/adversarial/fuzz_core/parity/mutation_runner/ab_compare_tools/error_report_tools/consensus_tools/multiface_adversarial/accuracy_contract_tools/annotation_truth_tools/ood_tools/conformal_tools/multimodal_tools/active_probe_tools/individualize_tools/latent_state_tools/eval_governance_tools/information_tools/fusion_tools/inquiry_tools/behavior_tools/avatar_tools/identifiability_tools/fairness_tools/split_tools/emotion_split_tools/frozen_split_tools/fairness_ui/active_probe_ui/soak）',
    ok, JSON.stringify({ nodeCount: nodeTests.length, browserCount: browserTests.length, missingFiles, nodeDup, browserDup, overlap }));
} catch (err) {
  check('run-all.mjs 测试清单：Node/浏览器列表可解析、文件均存在、无重复且互不重叠（Node ≥21、浏览器 ≥14，含 core_api/fairness_tools/split_tools/emotion_split_tools/frozen_split_tools/fairness_ui/individualize_tools/latent_state_tools/eval_governance_tools/information_tools/fusion_tools/inquiry_tools/behavior_tools/avatar_tools/identifiability_tools）', false, String(err.message || err));
}

try {
  // 3) CI 覆盖 run-all 的所有 Node-only 测试，且不误含浏览器测试
  const missingInCi = nodeTests.filter((f) => !ciTests.includes(f));
  const browserInCi = browserTests.filter((f) => ciTests.includes(f));
  const duplicateCi = ciTests.filter((f, i) => ciTests.indexOf(f) !== i);
  const ok = nodeTests.length > 0 && missingInCi.length === 0 && browserInCi.length === 0 && duplicateCi.length === 0;
  check('.github/workflows/ci.yml 覆盖所有 run-all Node-only 测试（含 annotation_tools/pipeline_tools/lint_tools/subject_ci_tools/adversarial/fuzz_core/parity/mutation_runner/ab_compare_tools/error_report_tools/consensus_tools/multiface_adversarial/accuracy_contract_tools/annotation_truth_tools/ood_tools/conformal_tools/multimodal_tools/active_probe_tools/individualize_tools/latent_state_tools/eval_governance_tools/information_tools/fusion_tools/inquiry_tools/behavior_tools/avatar_tools/identifiability_tools/calibration_tools/loso_tools/split_tools/emotion_split_tools/frozen_split_tools/ci_coverage），浏览器测试不误入 CI、无重复步骤',
    ok, JSON.stringify({ missingInCi, browserInCi, duplicateCi, ciTests }));
} catch (err) {
  check('.github/workflows/ci.yml 覆盖所有 run-all Node-only 测试（含 annotation_tools/pipeline_tools/lint_tools/subject_ci_tools/adversarial/fuzz_core/parity/mutation_runner/ab_compare_tools/error_report_tools/consensus_tools/multiface_adversarial/accuracy_contract_tools/annotation_truth_tools/ood_tools/conformal_tools/multimodal_tools/active_probe_tools/individualize_tools/latent_state_tools/eval_governance_tools/information_tools/fusion_tools/inquiry_tools/behavior_tools/avatar_tools/identifiability_tools/calibration_tools/loso_tools/split_tools/emotion_split_tools/frozen_split_tools/ci_coverage），浏览器测试不误入 CI、无重复步骤', false, String(err.message || err));
}

try {
  // 4) CI 关键配置与必需步骤仍在
  const ok = /node-version:\s*\[22,\s*24\]/.test(ci)
    && /actions\/upload-artifact@v4/.test(ci) && /benchmark-report\.json/.test(ci)
    && /node tests\/benchmark\.mjs > benchmark-report\.json/.test(ci)
    && ['node tests/selftest.mjs', 'node tests/ci_coverage.mjs', 'node tests/split_tools.mjs', 'node tests/emotion_split_tools.mjs', 'node tests/frozen_split_tools.mjs', 'node tests/annotation_tools.mjs', 'node tests/pipeline_tools.mjs', 'node tests/lint_tools.mjs', 'node tests/subject_ci_tools.mjs', 'node tests/adversarial.mjs', 'node tests/fuzz_core.mjs', 'node tests/parity.mjs', 'node tests/mutation_runner.mjs', 'node tests/ab_compare_tools.mjs', 'node tests/error_report_tools.mjs', 'node tests/consensus_tools.mjs', 'node tests/multiface_adversarial.mjs', 'node tests/accuracy_contract_tools.mjs', 'node tests/annotation_truth_tools.mjs', 'node tests/ood_tools.mjs', 'node tests/conformal_tools.mjs', 'node tests/multimodal_tools.mjs', 'node tests/active_probe_tools.mjs', 'node tests/individualize_tools.mjs', 'node tests/latent_state_tools.mjs', 'node tests/eval_governance_tools.mjs', 'node tests/information_tools.mjs', 'node tests/fusion_tools.mjs', 'node tests/inquiry_tools.mjs', 'node tests/behavior_tools.mjs', 'node tests/avatar_tools.mjs', 'node tests/identifiability_tools.mjs', 'node tests/acc02_readiness_tools.mjs'].every((cmd) => ci.includes(cmd))
    && /node scripts\/accuracy_contract\.mjs --mutation-report mutation-report\.json/.test(ci) && /accuracy-scorecard\.json/.test(ci)
    && /node scripts\/mutation_test\.mjs --quick/.test(ci) && /mutation-report\.json/.test(ci)
    && /run-all\.mjs/.test(ci);
  check('CI 配置：Node 22/24 矩阵、benchmark 报告 artifact、selftest/annotation_tools/pipeline_tools/lint_tools/subject_ci_tools/adversarial/fuzz_core/parity/mutation_runner/变异 quick 门禁/abc/accuracy_contract 记分卡/ab_compare_tools/error_report_tools/consensus_tools/multiface_adversarial/accuracy_contract_tools/annotation_truth_tools/ood_tools/conformal_tools/multimodal_tools/active_probe_tools/individualize_tools/latent_state_tools/eval_governance_tools/information_tools/fusion_tools/inquiry_tools/behavior_tools/avatar_tools/identifiability_tools/calibration_tools/loso_tools/split_tools/emotion_split_tools/frozen_split_tools/ci_coverage 步骤与本地 run-all 说明保留',
    ok, JSON.stringify({ matrix: /node-version:\s*\[22,\s*24\]/.test(ci), artifact: /upload-artifact@v4/.test(ci), steps: ciTests.length }));
} catch (err) {
  check('CI 配置：Node 22/24 矩阵、benchmark 报告 artifact、selftest/calibration_tools/loso_tools/split_tools/emotion_split_tools/frozen_split_tools/ci_coverage/individualize_tools/latent_state_tools/eval_governance_tools/information_tools/fusion_tools/inquiry_tools/behavior_tools/avatar_tools/identifiability_tools 步骤与本地 run-all 说明保留', false, String(err.message || err));
}

console.log('\n===== CI 覆盖与脚本入口自检 =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
