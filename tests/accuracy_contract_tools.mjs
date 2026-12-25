/**
 * tests/accuracy_contract_tools.mjs — “精度契约”记分卡与 CI 汇总门禁回归（路线图批次 86 / 第八十六批，纯 Node）
 *
 * 覆盖：
 *  1) 默认本地运行（自动发现 mutation-full.json 基线）：microx-accuracy-contract 结构/四条契约/scorecard/violations=0；
 *     真实数据始终 real_data_unverified；mutationGate score 0.9024 / minScore 0.85 / passed / explicit 128/128 / targetMet=true；
 *  2) 确定性（两次运行剥离 generatedAt 一致）与 --out 文件与 stdout 语义一致；
 *  3) 消费 --mutation-report（quick 1.0 PASS、0.85 targetMet=true；门槛失败 score<minScore → exit 1 synthetic_fail + violations；
 *     显式高价值变异存活 → exit 1；文件不存在/非 JSON/错误 schema → exit 2）；
 *  4) 选择性风险夹具校验（--models-dir 篡改样例 feasible=false 的 selective 样例 → exit 1 violation；缺样例 → exit 2）；
 *  5) 可选报告汇总：--ab-report/--error-report/--pipeline-report 正常汇总、pipeline syntheticOnly 标记与 warning、
 *     非合成 pipeline 仍 real_data_unverified、ab regressed/unfrozen 警告；错误 schema/非法 JSON 退出 2；
 *  6) 参数/帮助 fail-closed（--help 退出 0；未知参数/缺值/位置参数退出 2）；
 *  7) 文档/静态契约（docs/精度契约.md、README 提及、无 NaN、caveat/noAccuracyClaim 与禁止事项）。
 * 说明：全部为合成夹具/报告夹具；测试仅验证记分卡与门禁语义，不代表真实准确率或真实数据验证。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'accuracy_contract.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-contract-'));
const writeJson = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8'); return p; };
const strip = (text) => { const o = JSON.parse(text); delete o.generatedAt; return JSON.stringify(o); };
const hasBadNumberLiteral = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const mutationBase = (over = {}) => ({
  schema: 'microx-mutation-report', version: 1, mode: 'limited', baseline: { ok: true, tests: {} },
  summary: { total: 1, killed: 1, survived: 0, invalid: 0, timeout: 0, scorable: 1, score: 1, minScore: 0.8, passed: true },
  results: [{ file: 'assets/js/temporal.js', id: 'assets/js/temporal.js#micro-score-invert', category: 'explicit', status: 'killed', killedBy: 'selftest.mjs' }],
  survivors: [], invalidMutants: [], ...over,
});

try {
  // 1) 默认运行（基线 mutation-full.json；CI 中先跑过变异 quick 会留下 mutation-report.json，需显式指定完整基线避免自动发现被遮蔽）
  try {
    const quickShadow = fs.existsSync(path.join(ROOT, 'mutation-report.json'));
    const r = run(quickShadow ? ['--mutation-report', path.join(ROOT, 'mutation-full.json')] : []);
    const d = r.status === 0 ? JSON.parse(r.stdout) : null;
    const mg = d?.contracts?.deterministicRegression?.mutationGate;
    const ok = r.status === 0 && d
      && d.schema === 'microx-accuracy-contract' && d.version === 1 && d.tool === 'scripts/accuracy_contract.mjs' && d.appVersion === '1.0.0'
      && d.evidenceLevel === 'synthetic_only' && d.syntheticOverall === 'synthetic_pass' && d.realDataStatus === 'real_data_unverified'
      && d.overall === 'synthetic_pass_real_data_unverified' && d.noAccuracyClaim === true && /不代表真实准确率/.test(d.caveat)
      && d.violations.length === 0 && Array.isArray(d.warnings) && d.scorecard.length === 4
      && d.contracts.zeroSilentError.status === 'synthetic_pass' && d.contracts.zeroSilentError.checks.length === 4 && d.contracts.zeroSilentError.checks.every((c) => c.ok)
      && d.contracts.selectiveRisk.status === 'synthetic_pass' && d.contracts.selectiveRisk.checks.length === 2 && d.contracts.selectiveRisk.checks.every((c) => c.ok)
      && d.contracts.selectiveRisk.targetSlot.status === 'unverified' && d.contracts.selectiveRisk.targetSlot.targetCoverage === 0.8 && d.contracts.selectiveRisk.targetSlot.maxAcceptedRisk === 0.05
      && d.contracts.deterministicRegression.status === 'synthetic_pass' && d.contracts.deterministicRegression.checks.length === 3
      && d.contracts.realDataClosure.status === 'real_data_unverified' && d.contracts.realDataClosure.items.length === 4 && d.contracts.realDataClosure.items.every((x) => x.status === 'unverified')
      && mg && mg.available === true && mg.source === 'mutation-full.json' && mg.autoDiscovered === !quickShadow && mg.score === 0.9024 && mg.minScore === 0.85
      && mg.killed === 222 && mg.survived === 24 && mg.invalid === 0 && mg.explicitKilled === 128 && mg.explicitTotal === 128
      && mg.targetScore === 0.85 && mg.targetMet === true && mg.status === 'pass' && mg.checks.every((c) => c.ok)
      && d.scorecard.map((s) => s.id).join(',') === 'zeroSilentError,selectiveRisk,deterministicRegression,realDataClosure'
      && d.scorecard[3].status === 'real_data_unverified' && d.scorecard[3].verified === 0
      && d.reports.mutation && d.reports.ab === null && d.reports.error === null && d.reports.pipeline === null
      && d.config.realDataAlwaysUnverified === true && d.config.mutationTargetScore === 0.85
      && /synthetic=synthetic_pass/.test(r.stderr) && /real_data=real_data_unverified/.test(r.stderr) && /mutation=0\.9024/.test(r.stderr) && /0\.85 目标已达/.test(r.stderr)
      && !hasBadNumberLiteral(r.stdout);
    if (!ok) throw new Error(JSON.stringify({ status: r.status, stderr: r.stderr.slice(-260), d: d && { schema: d.schema, synth: d.syntheticOverall, real: d.realDataStatus, contracts: d.contracts && Object.fromEntries(Object.entries(d.contracts).map(([k, v]) => [k, v.status])), mg, scorecard: d.scorecard, warnings: d.warnings, violations: d.violations } }));
    check('默认运行（自动发现 mutation-full.json）：microx-accuracy-contract 结构完整；合成契约三项 synthetic_pass、realDataClosure=real_data_unverified（4 项 unverified）；mutationGate score 0.9024/minScore 0.85/222 killed·24 survived·invalid 0/显式 128·128/0.85 目标已达如实标记；violations 0 且 stderr 明确声明', true);
  } catch (err) {
    check('默认运行与记分卡结构', false, String(err.message || err));
  }

  // 2) 确定性 + --out
  try {
    const out = path.join(tmp, 'scorecard.json');
    const a = run([]);
    const b = run(['--out', out]);
    const c = run([]);
    const file = JSON.parse(fs.readFileSync(out, 'utf8'));
    const ok = a.status === 0 && b.status === 0 && c.status === 0
      && strip(a.stdout) === strip(b.stdout) && strip(b.stdout) === strip(c.stdout)
      && JSON.stringify(file) === JSON.stringify(JSON.parse(b.stdout))
      && !hasBadNumberLiteral(fs.readFileSync(out, 'utf8'));
    if (!ok) throw new Error(JSON.stringify({ a: a.status, b: b.status, c: c.status, det: strip(a.stdout) === strip(c.stdout), outSame: JSON.stringify(file) === JSON.stringify(JSON.parse(b.stdout)) }));
    check('确定性与 --out：默认/--out/再次运行剥离 generatedAt 后逐字节一致；--out 文件与 stdout JSON 完全一致且无 NaN', true);
  } catch (err) {
    check('确定性与 --out', false, String(err.message || err));
  }

  // 3) 消费变异报告：quick PASS / 门槛失败 / 显式存活 / schema/文件错误
  try {
    const quick = writeJson('mut-quick.json', mutationBase());
    const rQ = run(['--mutation-report', quick]);
    const dQ = rQ.status === 0 ? JSON.parse(rQ.stdout) : null;
    const mgQ = dQ?.contracts?.deterministicRegression?.mutationGate;
    const fail = writeJson('mut-fail.json', mutationBase({ summary: { ...mutationBase().summary, score: 0.4, passed: false } }));
    const rF = run(['--mutation-report', fail]);
    const dF = rF.status === 1 ? JSON.parse(rF.stdout) : null;
    const surv = writeJson('mut-surv.json', mutationBase({ results: [{ category: 'explicit', status: 'survived', file: 'assets/js/refine.js', id: 'explicit-x' }] }));
    const rS = run(['--mutation-report', surv]);
    const dS = rS.status === 1 ? JSON.parse(rS.stdout) : null;
    const badSchema = writeJson('mut-badschema.json', { schema: 'not-mutation', summary: {} });
    const badJson = path.join(tmp, 'bad.json'); fs.writeFileSync(badJson, '{oops', 'utf8');
    const r2a = run(['--mutation-report', path.join(tmp, 'nope.json')]);
    const r2b = run(['--mutation-report', badSchema]);
    const r2c = run(['--mutation-report', badJson]);
    const ok = rQ.status === 0 && dQ && dQ.syntheticOverall === 'synthetic_pass' && mgQ && mgQ.source === 'mut-quick.json'
      && mgQ.score === 1 && mgQ.minScore === 0.8 && mgQ.targetMet === true && mgQ.explicitKilled === 1 && mgQ.explicitTotal === 1 && mgQ.status === 'pass'
      && dQ.warnings.length === 0
      && rF.status === 1 && dF && dF.syntheticOverall === 'synthetic_fail' && dF.overall === 'synthetic_fail_real_data_unverified'
      && dF.realDataStatus === 'real_data_unverified' && dF.violations.some((v) => v.contract === 'deterministicRegression' && v.check === 'mutation-gate')
      && dF.contracts.deterministicRegression.mutationGate.status === 'fail' && /违规 1 条/.test(rF.stderr)
      && rS.status === 1 && dS && dS.violations.some((v) => v.contract === 'deterministicRegression' && v.check === 'mutation-gate')
      && dS.contracts.deterministicRegression.mutationGate.explicitKilled === 0 && dS.contracts.deterministicRegression.mutationGate.explicitTotal === 1
      && r2a.status === 2 && r2b.status === 2 && r2c.status === 2;
    if (!ok) throw new Error(JSON.stringify({ quick: [rQ.status, mgQ], fail: [rF.status, dF?.violations, dF?.overall], surv: [rS.status, dS?.violations], errs: [r2a.status, r2b.status, r2c.status] }));
    check('消费变异报告：quick 合成报告 score=1≥0.8→PASS 且 targetMet=true；score=0.4<0.8→exit 1 synthetic_fail（violations 指明 mutation-gate，真实数据仍 unverified）；显式高价值变异存活→exit 1；文件不存在/非法 JSON/错误 schema→exit 2', true);
  } catch (err) {
    check('消费变异报告', false, String(err.message || err));
  }

  // 4) 选择性风险夹具校验（--models-dir 篡改/缺失）
  try {
    const dir = path.join(tmp, 'models-tamper'); fs.mkdirSync(dir, { recursive: true });
    const origSel = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'selective-calibration.sample.json'), 'utf8'));
    const origConf = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'confidence-calibration.sample.json'), 'utf8'));
    const tampered = { ...origSel, selective: { ...origSel.selective, feasible: false, threshold: null, reason: 'no-feasible-threshold' } };
    fs.writeFileSync(path.join(dir, 'selective-calibration.sample.json'), JSON.stringify(tampered, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'confidence-calibration.sample.json'), JSON.stringify(origConf, null, 2), 'utf8');
    const rT = run(['--models-dir', dir]);
    const dT = rT.status === 1 ? JSON.parse(rT.stdout) : null;
    const dirNoSyn = path.join(tmp, 'models-nosyn'); fs.mkdirSync(dirNoSyn, { recursive: true });
    fs.writeFileSync(path.join(dirNoSyn, 'selective-calibration.sample.json'), JSON.stringify({ ...origSel, syntheticOnly: false }, null, 2), 'utf8');
    fs.writeFileSync(path.join(dirNoSyn, 'confidence-calibration.sample.json'), JSON.stringify(origConf, null, 2), 'utf8');
    const rN = run(['--models-dir', dirNoSyn]);
    const dirMissing = path.join(tmp, 'models-missing'); fs.mkdirSync(dirMissing, { recursive: true });
    const rM = run(['--models-dir', dirMissing]);
    const ok = rT.status === 1 && dT && dT.syntheticOverall === 'synthetic_fail'
      && dT.violations.some((v) => v.contract === 'selectiveRisk' && v.check === 'selective-fixture')
      && dT.contracts.selectiveRisk.checks.find((c) => c.id === 'selective-fixture').ok === false
      && dT.contracts.selectiveRisk.targetSlot.status === 'unverified'
      && rN.status === 1 && dT && JSON.parse(rN.stdout).violations.some((v) => v.contract === 'selectiveRisk' && v.check === 'selective-fixture')
      && rM.status === 2;
    if (!ok) throw new Error(JSON.stringify({ tamper: [rT.status, dT?.violations], nosyn: [rN.status, rN.stdout && JSON.parse(rN.stdout).violations], missing: rM.status }));
    check('选择性风险夹具校验（--models-dir）：可行样例被篡改为不可行→exit 1 violation selectiveRisk/selective-fixture；syntheticOnly=false 同样违约；样例文件缺失→exit 2；真实风险目标位仍 unverified', true);
  } catch (err) {
    check('选择性风险夹具校验', false, String(err.message || err));
  }

  // 5) 可选报告汇总：AB/错误画像/pipeline
  try {
    const abOk = writeJson('ab-ok.json', {
      schema: 'microx-ab-comparison', version: 1, kind: 'subject-eval',
      overall: { verdict: 'improved', improved: ['microF1'], regressed: [], notProven: [] },
      pair: { matched: 8 }, frozen: { verified: true, part: 'test' }, metrics: [{ key: 'microF1' }],
    });
    const er = writeJson('error.json', {
      schema: 'microx-error-report', version: 1,
      source: { kind: 'detector', dataset: { syntheticOnly: true } },
      summary: { TP: 2, FP: 1, FN: 1, boundaryErrors: 0, totalErrors: 2, micro: { f1: 0.6667 } },
      profiles: { byCategory: [{ category: 'low-fps', count: 1 }, { category: 'blink-crosstalk', count: 1 }] },
      errors: [],
    });
    const plSyn = writeJson('pipeline-syn.json', {
      schema: 'microx-validation-pipeline', version: 1,
      dataset: { name: 'synth', sha256: 'a'.repeat(64), syntheticOnly: true },
      evaluation: { frozenTestSha256: 'b'.repeat(64) },
      steps: [{ id: 'split' }, { id: 'benchmark' }],
      testEvaluation: { micro: { f1: 0.9 } },
    });
    const out = path.join(tmp, 'consumed.json');
    const r = run(['--ab-report', abOk, '--error-report', er, '--pipeline-report', plSyn, '--out', out]);
    const d = r.status === 0 ? JSON.parse(r.stdout) : null;
    const file = JSON.parse(fs.readFileSync(out, 'utf8'));
    const okR = r.status === 0 && d && d.realDataStatus === 'real_data_unverified' && d.syntheticOverall === 'synthetic_pass'
      && d.reports.ab && d.reports.ab.overallVerdict === 'improved' && d.reports.ab.matched === 8 && d.reports.ab.frozenVerified === true && d.reports.ab.evidenceLevel === 'synthetic_or_frozen_report_only'
      && d.reports.error && d.reports.error.TP === 2 && d.reports.error.FP === 1 && d.reports.error.FN === 1 && d.reports.error.microF1 === 0.6667 && d.reports.error.syntheticOnly === true
      && d.reports.error.topCategories.length === 2 && d.reports.error.evidenceLevel === 'synthetic_or_injected_report_only'
      && d.reports.pipeline && d.reports.pipeline.syntheticOnly === true && d.reports.pipeline.evidenceLevel === 'synthetic_only'
      && d.reports.pipeline.stepIds.join(',') === 'split,benchmark' && d.reports.pipeline.microF1 === 0.9
      && d.warnings.some((w) => /pipeline-report-synthetic/.test(w)) && !d.warnings.some((w) => /ab-report/.test(w))
      && d.config.consumed && d.config.consumed.ab === true && d.config.consumed.error === true && d.config.consumed.pipeline === true
      && JSON.stringify(file) === JSON.stringify(d);
    const abReg = writeJson('ab-reg.json', {
      schema: 'microx-ab-comparison', version: 1, kind: 'subject-eval',
      overall: { verdict: 'regressed', improved: [], regressed: ['microF1'], notProven: [] },
      pair: { matched: 8 }, frozen: { verified: false }, metrics: [],
    });
    const rReg = run(['--ab-report', abReg]);
    const dReg = rReg.status === 0 ? JSON.parse(rReg.stdout) : null;
    const okReg = rReg.status === 0 && dReg.warnings.some((w) => /ab-report-regressed/.test(w)) && dReg.warnings.some((w) => /ab-report-unfrozen/.test(w))
      && dReg.reports.ab.overallVerdict === 'regressed' && dReg.reports.ab.frozenVerified === false;
    const plExt = writeJson('pipeline-ext.json', {
      schema: 'microx-validation-pipeline', version: 1,
      dataset: { name: 'real-ish', sha256: 'c'.repeat(64), syntheticOnly: false },
      evaluation: { frozenTestSha256: 'd'.repeat(64) }, steps: [{ id: 'benchmark' }], testEvaluation: { micro: { f1: 0.95 } },
    });
    const rExt = run(['--pipeline-report', plExt]);
    const dExt = rExt.status === 0 ? JSON.parse(rExt.stdout) : null;
    const okExt = rExt.status === 0 && dExt.realDataStatus === 'real_data_unverified' && dExt.overall === 'synthetic_pass_real_data_unverified'
      && dExt.reports.pipeline.syntheticOnly === false && dExt.reports.pipeline.evidenceLevel === 'external_pipeline_report_unverified'
      && dExt.warnings.some((w) => /pipeline-report-external-unverified/.test(w))
      && dExt.contracts.realDataClosure.status === 'real_data_unverified';
    const rBad = [run(['--ab-report', er]), run(['--error-report', plSyn]), run(['--pipeline-report', abOk]), run(['--ab-report', writeJson('bad-json.json', {})])];
    const ok = okR && okReg && okExt && rBad.every((x) => x.status === 2);
    if (!ok) throw new Error(JSON.stringify({ okR, reg: [rReg.status, dReg?.warnings, dReg?.reports?.ab], ext: [rExt.status, dExt?.warnings, dExt?.reports?.pipeline], bad: rBad.map((x) => x.status) }));
    check('可选报告汇总：AB 改善/错误画像/pipeline syntheticOnly=true 正确汇总并带 evidenceLevel 与 warning；AB regressed/unfrozen 产生警告；非合成 pipeline 仍 real_data_unverified（不冒充真实验证）；错误 schema/空对象 → exit 2', true);
  } catch (err) {
    check('可选报告汇总', false, String(err.message || err));
  }

  // 6) 参数与 --help fail-closed
  try {
    const rHelp = run(['--help']);
    const bad = [];
    const expect2 = (label, args) => { const r = run(args); if (r.status !== 2) bad.push({ label, status: r.status }); };
    expect2('未知参数', ['--bogus']);
    expect2('位置参数', ['foo.json']);
    expect2('--out 缺值', ['--out']);
    expect2('--mutation-report 缺值', ['--mutation-report']);
    expect2('--ab-report 缺值', ['--ab-report']);
    expect2('--models-dir 缺值', ['--models-dir']);
    expect2('--out --flag', ['--out', '--help']);
    const ok = rHelp.status === 0 && ['--mutation-report', '--ab-report', '--error-report', '--pipeline-report', '--models-dir', '--out', '退出码'].every((k) => rHelp.stdout.includes(k)) && bad.length === 0;
    if (!ok) throw new Error(JSON.stringify({ help: rHelp.status, helpText: rHelp.stdout.slice(0, 80), bad }));
    check('参数与 --help：--help 退出 0 且列出全部选项与退出码；未知参数/位置参数/缺值/选项后接 --flag 等 7 类退出 2', true);
  } catch (err) {
    check('参数与 --help', false, String(err.message || err));
  }

  // 7) 文档与静态契约
  try {
    const doc = fs.readFileSync(path.join(ROOT, 'docs', '精度契约.md'), 'utf8');
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const script = fs.readFileSync(SCRIPT, 'utf8');
    const r = run([]);
    const d = JSON.parse(r.stdout);
    const ok = /零静默错误/.test(doc) && /受控选择性风险/.test(doc) && /确定性与可回归/.test(doc) && /真实数据闭环/.test(doc)
      && /synthetic_pass/.test(doc) && /real_data_unverified/.test(doc) && /accuracy_contract\.mjs/.test(doc)
      && /禁止事项/.test(doc) && /不得把 `synthetic_pass`/.test(doc) && /ACC-02/.test(doc)
      && /accuracy_contract/.test(readme) && /精度契约/.test(readme)
      && script.includes('microx-accuracy-contract') && script.includes('real_data_unverified') && script.includes('noAccuracyClaim: true') && script.includes('targetMet')
      && d.caveat.includes('不代表真实准确率') && d.contracts.realDataClosure.note.includes('不宣称读心/测谎/诊断/绝对精确')
      && d.contracts.selectiveRisk.note.includes('syntheticOnly') && d.contracts.deterministicRegression.mutationGate.note.includes('0.85')
      && d.note.includes('real_data_unverified') && !hasBadNumberLiteral(r.stdout);
    if (!ok) throw new Error(JSON.stringify({ docOk: /精度契约/.test(doc), readmeOk: /accuracy_contract/.test(readme), caveat: d.caveat.slice(0, 60) }));
    check('文档与静态契约：docs/精度契约.md 包含四条契约/synthetic_pass/real_data_unverified/禁止事项/ACC-02；README 提及；脚本与记分卡含 noAccuracyClaim、caveat 与 0.85 目标说明且无 NaN', true);
  } catch (err) {
    check('文档与静态契约', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 精度契约记分卡与 CI 汇总门禁回归（路线图批次 86） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
