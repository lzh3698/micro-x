/**
 * tests/emotion_tools.mjs — EXT-B-04：情绪模型/指标验证分析工具回归（纯 Node）
 *
 * 覆盖：
 *  - assets/js/emotion-validation.js：重测信度（ICC(2,1)/Pearson/MAE/bias；adequate/
 *    low-test-retest/insufficient-pairs）、重复记录均值合并告警、已知组均值/SD/均值差/Cohen's d、
 *    小样本不标大效应、无 group 时报警；
 *  - scripts/validate_emotion.mjs：默认分析 + --out 与 stdout 一致、--min-pairs/--min-group-n/
 *    --min-icc/--max-mae/--occasion 选项生效、participants 别名、错误参数退出 2、--help 退出 0。
 * 仅合成数据验证工具链，不代表真实情绪识别准确率或临床/诊断结论。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeEmotionValidation, EMOTION_VALIDATION_DEFAULTS } from '../assets/js/emotion-validation.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'validate_emotion.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-emov-'));
const near = (a, b, eps = 0.002) => Math.abs(a - b) <= eps;

function buildRecords() {
  const records = [];
  const groups = [
    { name: 'control', n: 12 },
    { name: 'stress', n: 12 },
    { name: 'pilot', n: 2 },
  ];
  let idx = 0;
  for (const g of groups) {
    for (let i = 0; i < g.n; i++, idx++) {
      const subject = `P${String(idx + 1).padStart(2, '0')}`;
      const frac = g.n > 1 ? i / (g.n - 1) : 0;
      const baseJoy = g.name === 'control' ? 0.35 + 0.2 * frac
        : g.name === 'stress' ? 0.65 + 0.2 * frac
          : 0.2 + 0.05 * i;
      const hasRare = (g.name === 'control' || g.name === 'stress') && i < 2;
      const m1 = { joy: baseJoy, stress: 0.2 + 0.6 * (((i * 7 + idx) % 11) / 10) };
      const m2 = { joy: baseJoy + 0.01 * Math.sin((idx + 1) * 1.3), stress: 0.2 + 0.6 * (((i * 3 + 5 + (idx % 3)) % 11) / 10) };
      if (hasRare) { m1.rare = baseJoy; m2.rare = baseJoy + 0.005 * Math.sin(idx * 0.7); }
      records.push({ subject, occasion: 1, group: g.name, measures: m1 });
      records.push({ subject, occasion: 2, group: g.name, measures: m2 });
    }
  }
  // 重复 (subject, occasion) 记录：应按均值合并并产生 duplicate 警告
  const dup = records.find((r) => r.subject === 'P01' && r.occasion === 1);
  records.push({ subject: 'P01', occasion: 1, group: 'control', measures: { ...dup.measures, joy: dup.measures.joy + 0.02 } });
  return records;
}
const records = buildRecords();
const dataset = {
  name: 'emotion-validation-probe', version: 'v1', syntheticOnly: true, records,
};

try {
  // 1) 纯函数：重测信度 + 重复记录合并
  try {
    const r = analyzeEmotionValidation(records, { generatedAt: '2026-12-22T00:00:00.000Z' });
    const tr = r.testRetest || {};
    const joy = tr.byMeasure?.joy || {};
    const stress = tr.byMeasure?.stress || {};
    const rare = tr.byMeasure?.rare || {};
    const dupW = (r.warnings || []).find((w) => w.type === 'duplicate-participant-occasion');
    const ok = r.schema === 'microx-emotion-validation' && r.version === 1
      && r.subjects === 26 && r.records === 52 && r.occasions.join(',') === '1,2'
      && JSON.stringify(r.measures) === JSON.stringify(['joy', 'rare', 'stress'])
      && tr.occasions.join(',') === '1,2' && tr.minPairs === 10 && tr.minIcc === 0.5 && tr.maxMae === 0.15
      && joy.nPairs === 26 && joy.status === 'adequate' && joy.icc21 > 0.9 && joy.pearsonR > 0.9 && joy.mae < 0.02 && joy.reasons.length === 0
      && stress.nPairs === 26 && stress.status === 'low-test-retest' && stress.icc21 < 0.5 && stress.mae > 0.15
      && stress.reasons.some((x) => x.startsWith('icc21<')) && stress.reasons.some((x) => x.startsWith('mae>'))
      && rare.nPairs === 4 && rare.status === 'insufficient-pairs' && rare.reasons[0] === `nPairs<${tr.minPairs}`
      && tr.counts.adequate === 1 && tr.counts.low === 1 && tr.counts.insufficient === 1
      && dupW && dupW.count === 1 && dupW.keys[0] === 'P01|1'
      && near(joy.meanOccasionA, 0.571, 0.01) && near(joy.meanOccasionB, 0.571, 0.01)
      && (r.warnings || []).some((w) => w.type === 'test-retest' && w.measure === 'stress')
      && (r.warnings || []).some((w) => w.type === 'test-retest' && w.measure === 'rare')
      && r.noAccuracyClaim === true && /不构成|不是情绪识别准确率/.test(r.caveat) && /EXT-B-04/.test(r.caveat);
    check('重测信度纯函数：重复记录均值合并、joy adequate、stress low-test-retest（ICC/MAE reasons）、rare insufficient-pairs 与计数', ok,
      JSON.stringify({ joy, stress, rare, counts: tr.counts, dupW, subjects: r.subjects, records: r.records }));
  } catch (err) {
    check('重测信度纯函数：重复记录均值合并、joy adequate、stress low-test-retest（ICC/MAE reasons）、rare insufficient-pairs 与计数', false, String(err.message || err));
  }

  // 2) 纯函数：已知组对比 + 小样本策略 + 无 group
  try {
    const r = analyzeEmotionValidation(records);
    const kg = r.knownGroups || {};
    const joy = kg.byMeasure?.joy || {};
    const g = joy.groups || {};
    const comps = joy.comparisons || [];
    const cs = comps.find((c) => c.groupA === 'control' && c.groupB === 'stress');
    const cp = comps.find((c) => c.groupA === 'control' && c.groupB === 'pilot');
    const ps = comps.find((c) => c.groupA === 'pilot' && c.groupB === 'stress');
    const smallW = (r.warnings || []).filter((w) => w.type === 'known-group-small-sample');
    const noGroupsRecords = records.map(({ group, ...rest }) => rest);
    const noG = analyzeEmotionValidation(noGroupsRecords);
    const ok = kg.occasion === 1 && kg.minGroupN === 5 && kg.available === true
      && JSON.stringify(kg.groups) === JSON.stringify(['control', 'pilot', 'stress'])
      && g.control?.n === 12 && g.stress?.n === 12 && g.pilot?.n === 2
      && cs && cs.nA === 12 && cs.nB === 12 && cs.meanDiff > 0.25 && cs.cohenD > 2
      && cs.smallSample === false && cs.observedLargeEffect === true
      && cp && cp.smallSample === true && cp.observedLargeEffect === false
      && ps && ps.smallSample === true && ps.observedLargeEffect === false
      && comps.length === 3 && kg.counts.comparisons === 7 && kg.counts.smallSampleComparisons >= 5
      && kg.counts.observedLargeEffects >= 1 && smallW.length === kg.counts.smallSampleComparisons
      && kg.byMeasure?.rare?.groups?.pilot === undefined
      && kg.byMeasure?.rare?.comparisons?.length === 1 && kg.byMeasure.rare.comparisons[0].smallSample === true
      && noG.knownGroups.available === false && (noG.warnings || []).some((w) => w.type === 'no-known-groups');
    check('已知组对比纯函数：分组均值/SD、control–stress 均值差与 Cohen\'s d>2 标大效应、pilot 小样本不标大效应、rare 仅 2 组、无 group 告警', ok,
      JSON.stringify({ kg: { groups: kg.groups, counts: kg.counts, joy: { groups: g, comps }, rare: kg.byMeasure?.rare }, smallW: smallW.length, noG: { available: noG.knownGroups.available, warnings: noG.warnings.map((w) => w.type) } }));
  } catch (err) {
    check('已知组对比纯函数：分组均值/SD、control–stress 均值差与 Cohen\'s d>2 标大效应、pilot 小样本不标大效应、rare 仅 2 组、无 group 告警', false, String(err.message || err));
  }

  const dsFile = path.join(tmp, 'emotion-dataset.json');
  fs.writeFileSync(dsFile, JSON.stringify(dataset), 'utf8');

  // 3) CLI 默认分析 + --out
  try {
    const outFile = path.join(tmp, 'out.json');
    const r = run([dsFile, '--out', outFile]);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const fromFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const ok = d.schema === 'microx-emotion-validation' && d.version === 1 && d.appVersion
      && d.dataset.name === 'emotion-validation-probe' && d.dataset.version === 'v1' && d.dataset.syntheticOnly === true && d.dataset.source === dsFile
      && d.config.minPairs === EMOTION_VALIDATION_DEFAULTS.minPairs && d.config.minGroupN === EMOTION_VALIDATION_DEFAULTS.minGroupN
      && d.config.minIcc === EMOTION_VALIDATION_DEFAULTS.minIcc && d.config.maxMae === EMOTION_VALIDATION_DEFAULTS.maxMae && d.config.knownGroupOccasion === 1
      && d.testRetest.byMeasure.joy.status === 'adequate' && d.knownGroups.byMeasure.joy.comparisons.length === 3
      && d.noAccuracyClaim === true && /描述性/.test(d.interpretation) && /ACC-02/.test(d.interpretation)
      && JSON.stringify(fromFile) === JSON.stringify(d) && /情绪验证分析/.test(r.stderr);
    check('CLI 默认分析：schema/dataset/config/结果写入 JSON，--out 文件与 stdout 一致，stderr 摘要', ok,
      JSON.stringify({ config: d.config, counts: d.testRetest.counts, knownCounts: d.knownGroups.counts, sameFile: JSON.stringify(fromFile) === JSON.stringify(d) }));
  } catch (err) {
    check('CLI 默认分析：schema/dataset/config/结果写入 JSON，--out 文件与 stdout 一致，stderr 摘要', false, String(err.message || err));
  }

  // 4) CLI 选项：--min-pairs/--min-group-n/--occasion/--max-mae/--min-icc 与 participants 别名
  try {
    const r = run([dsFile, '--min-pairs', '30', '--min-group-n', '20', '--occasion', '2']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const rMae = run([dsFile, '--max-mae', '0.001', '--min-icc', '0.99']);
    if (rMae.status !== 0) throw new Error(`MAE 退出码=${rMae.status} stderr=${rMae.stderr}`);
    const dm = JSON.parse(rMae.stdout);
    const partFile = path.join(tmp, 'participants-alias.json');
    fs.writeFileSync(partFile, JSON.stringify({ name: 'alias', version: 'v2', participants: records }), 'utf8');
    const rAlias = run([partFile]);
    if (rAlias.status !== 0) throw new Error(`别名退出码=${rAlias.status} stderr=${rAlias.stderr}`);
    const da = JSON.parse(rAlias.stdout);
    const joyM = dm.testRetest.byMeasure.joy;
    const ok = d.config.minPairs === 30 && d.config.minGroupN === 20 && d.config.knownGroupOccasion === 2
      && d.testRetest.byMeasure.joy.nPairs === 26 && d.testRetest.byMeasure.joy.status === 'insufficient-pairs'
      && d.testRetest.counts.insufficient === 3 && d.testRetest.counts.adequate === 0
      && d.knownGroups.occasion === 2 && d.knownGroups.byMeasure.joy.groups.control.n === 12
      && d.knownGroups.byMeasure.joy.comparisons.every((c) => c.smallSample === true && c.observedLargeEffect === false)
      && d.knownGroups.counts.observedLargeEffects === 0
      && dm.config.maxMae === 0.001 && dm.config.minIcc === 0.99
      && joyM.status === 'low-test-retest' && joyM.reasons.includes('mae>0.001')
      && da.dataset.name === 'alias' && da.dataset.version === 'v2' && da.subjects === 26 && da.testRetest.byMeasure.joy.status === 'adequate';
    check('CLI 选项：--min-pairs 30 全 insufficient、--min-group-n 20 全小样本且不标大效应、--occasion 2 取第二场合、--max-mae/--min-icc 生效、participants 别名兼容', ok,
      JSON.stringify({ d: { config: d.config, tr: d.testRetest.counts, kg: d.knownGroups.counts }, joyM, alias: { name: da.dataset.name, version: da.dataset.version } }));
  } catch (err) {
    check('CLI 选项：--min-pairs 30 全 insufficient、--min-group-n 20 全小样本且不标大效应、--occasion 2 取第二场合、--max-mae/--min-icc 生效、participants 别名兼容', false, String(err.message || err));
  }

  // 5) CLI 错误参数与 --help
  try {
    const emptyRec = path.join(tmp, 'empty-records.json');
    const badJson = path.join(tmp, 'bad.json');
    const noArray = path.join(tmp, 'no-array.json');
    fs.writeFileSync(emptyRec, JSON.stringify({ records: [{ subject: null }, { subject: 'X', occasion: 1, measures: { joy: 'NaN' } }] }), 'utf8');
    fs.writeFileSync(badJson, '{bad', 'utf8');
    fs.writeFileSync(noArray, JSON.stringify({ name: 'x' }), 'utf8');
    const noArgs = run([]);
    const missingFile = run([path.join(tmp, 'missing.json')]);
    const bad = run([badJson]);
    const noRecords = run([noArray]);
    const empty = run([emptyRec]);
    const badPairs = run([dsFile, '--min-pairs', '0']);
    const badGroup = run([dsFile, '--min-group-n', '0']);
    const badIcc = run([dsFile, '--min-icc', '2']);
    const badMae = run([dsFile, '--max-mae', '-1']);
    const badOcc = run([dsFile, '--occasion', 'abc']);
    const unknown = run([dsFile, '--nope']);
    const extra = run([dsFile, dsFile]);
    const help = run(['--help']);
    const ok = noArgs.status === 2 && /用法/.test(noArgs.stderr)
      && missingFile.status === 2 && /无法读取/.test(missingFile.stderr)
      && bad.status === 2 && /无法读取/.test(bad.stderr)
      && noRecords.status === 2 && /records 或 participants/.test(noRecords.stderr)
      && empty.status === 2 && /没有可分析的有效记录/.test(empty.stderr)
      && badPairs.status === 2 && /正整数/.test(badPairs.stderr)
      && badGroup.status === 2 && /正整数/.test(badGroup.stderr)
      && badIcc.status === 2 && /-1–1/.test(badIcc.stderr)
      && badMae.status === 2 && /非负/.test(badMae.stderr)
      && badOcc.status === 2 && /数字/.test(badOcc.stderr)
      && unknown.status === 2 && /未知参数/.test(unknown.stderr)
      && extra.status === 2 && /只接受一个输入文件/.test(extra.stderr)
      && help.status === 0 && /用法/.test(help.stdout) && /--min-pairs/.test(help.stdout) && /--max-mae/.test(help.stdout);
    check('参数校验：缺参/缺文件/坏 JSON/缺 records/无有效记录/非法数值选项/未知参数/多输入文件退出 2，--help 退出 0', ok,
      JSON.stringify({ noArgs: noArgs.status, missingFile: missingFile.status, bad: bad.status, noRecords: noRecords.status, empty: empty.status, badPairs: badPairs.status, badGroup: badGroup.status, badIcc: badIcc.status, badMae: badMae.status, badOcc: badOcc.status, unknown: unknown.status, extra: extra.status, help: help.status }));
  } catch (err) {
    check('参数校验：缺参/缺文件/坏 JSON/缺 records/无有效记录/非法数值选项/未知参数/多输入文件退出 2，--help 退出 0', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 情绪验证分析工具回归（EXT-B-04） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
