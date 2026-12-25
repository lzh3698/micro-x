/**
 * tests/loso_tools.mjs — ACC-07 / ACC-12 / ACC-18：情绪模型训练脚本与 LOSO 交叉验证脚本纯 Node 回归
 *
 * 验证：
 *  - scripts/train_emotion_model.mjs 重构后仍可合成冒烟（PASS、输出模型结构/metrics 正常）；
 *  - scripts/loso_eval.mjs --synthetic：8 折 LOSO、每折留出受试者不参与训练/内部验证、汇总指标与警告；
 *  - 外部数据集 JSON（4 受试者 × 8 类，含中英文情绪标签）：syntheticOnly=false、版本记录、折数与样本划分正确；
 *  - 缺 subject / 仅 1 名受试者：退出码 2 并给出可读错误；--help 退出 0。
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EMOTIONS } from '../assets/js/psych.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRAIN = path.join(ROOT, 'scripts', 'train_emotion_model.mjs');
const LOSO = path.join(ROOT, 'scripts', 'loso_eval.mjs');
const results = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const test = (name, fn) => { try { results.push([name, true, String(fn() ?? '')]); } catch (e) { results.push([name, false, String(e.message || e)]); } };
const run = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });

const tmp = mkdtempSync(path.join(tmpdir(), 'microx-loso-'));
try {
  test('重构后的 train_emotion_model.mjs --synthetic 仍冒烟通过并输出完整模型结构', () => {
    const out = path.join(tmp, 'model.json');
    const r = run(TRAIN, ['--synthetic', '--out', out]);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    assert(/情绪模型训练冒烟：PASS/.test(r.stderr), `stderr 缺少 PASS：${r.stderr}`);
    const m = JSON.parse(readFileSync(out, 'utf8'));
    assert(m.type === 'mlp' && m.classes.length === 8 && m.layers.length === 2, '模型结构异常');
    assert(m.trainedOn.syntheticOnly === true && m.trainedOn.subjectSplit === true, 'trainedOn 元数据异常');
    assert(m.metrics.valAccuracy >= 0.8 && Number.isFinite(m.metrics.valECE) && Number.isFinite(m.metrics.valNLL), `metrics 异常：${JSON.stringify(m.metrics)}`);
    return `valAccuracy=${m.metrics.valAccuracy} valECE=${m.metrics.valECE} valNLL=${m.metrics.valNLL} T=${m.temperature}`;
  });

  test('loso_eval.mjs --synthetic：8 折 LOSO、留出受试者不进入训练/内部验证、汇总指标与警告完整', () => {
    const out = path.join(tmp, 'loso-syn.json');
    const r = run(LOSO, ['--synthetic', '--epochs', '20', '--hidden', '8', '--out', out]);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    const rep = JSON.parse(readFileSync(out, 'utf8'));
    assert(rep.tool === 'scripts/loso_eval.mjs' && /leave-one-subject-out/.test(rep.protocol), '协议说明缺失');
    assert(rep.dataset.syntheticOnly === true && rep.dataset.subjects === 8 && rep.dataset.samples === 128, `数据集元数据异常：${JSON.stringify(rep.dataset)}`);
    assert(rep.folds.length === 8 && new Set(rep.folds.map((f) => f.heldOutSubject)).size === 8, '折数/留出受试者异常');
    for (const f of rep.folds) {
      assert(f.testSamples === 16 && f.trainSamples === 112, `折样本划分异常：${f.heldOutSubject} ${f.trainSamples}/${f.testSamples}`);
      assert(Array.isArray(f.internalValSubjects) && !f.internalValSubjects.includes(f.heldOutSubject), `留出受试者泄漏进内部验证集：${f.heldOutSubject} ${JSON.stringify(f.internalValSubjects)}`);
      assert(f.perClass && Object.keys(f.perClass).length === 8, '每类召回缺失');
      assert(Number.isFinite(f.ece) && f.ece >= 0 && f.nll >= 0, '指标非法');
    }
    assert(rep.aggregate.folds === 8 && rep.aggregate.testedSamples === 128, '汇总样本数异常');
    assert(rep.aggregate.accuracy >= 0.7 && rep.aggregate.macroFoldBalancedAccuracy >= 0.7, `合成集 LOSO 指标过低：${JSON.stringify(rep.aggregate)}`);
    assert(rep.aggregate.worstFold && typeof rep.aggregate.worstFold.subject === 'string' && Number.isFinite(rep.aggregate.worstFold.balancedAccuracy), 'worstFold 缺失');
    assert(rep.aggregate.perClassPooled && Object.keys(rep.aggregate.perClassPooled).length === 8, 'pooled per-class 缺失');
    assert(rep.warnings.some((w) => /合成/.test(w)) && rep.warnings.some((w) => /冻结测试集/.test(w)), `warnings 不完整：${JSON.stringify(rep.warnings)}`);
    assert(typeof rep.appVersion === 'string' && rep.config.epochs === 20 && rep.config.hidden === 8, '版本/配置元数据异常');
    return `folds=8 microAcc=${rep.aggregate.accuracy} macroBalAcc=${rep.aggregate.macroFoldBalancedAccuracy} worst=${rep.aggregate.worstFold.subject}(${rep.aggregate.worstFold.balancedAccuracy}) ECE=${rep.aggregate.ece}`;
  });

  test('外部数据集 JSON（4 受试者 × 8 类，中英文标签）：syntheticOnly=false、版本记录与按受试者折划分正确', () => {
    const samples = [];
    const subjects = ['S-A', 'S-B', 'S-C', 'S-D'];
    subjects.forEach((subject, si) => {
      EMOTIONS.forEach((e, ei) => {
        for (let j = 0; j < 3; j++) {
          const au = {};
          for (let k = 1; k <= 26; k++) au[`AU${k}`] = 0.02;
          for (const [k, w] of Object.entries(e.proto)) au[k] = Number((w * (0.65 + 0.05 * j + 0.02 * si)).toFixed(4));
          samples.push({ au, emotion: j === 0 ? e.label : e.key, subject }); // 混合中文标签与 key
        }
      });
    });
    const dsFile = path.join(tmp, 'loso-external.json');
    writeFileSync(dsFile, JSON.stringify({ name: 'loso-fixture', version: 'test-1', samples }));
    const out = path.join(tmp, 'loso-ext.json');
    const r = run(LOSO, [dsFile, '--epochs', '25', '--hidden', '8', '--out', out]);
    assert(r.status === 0, `退出码=${r.status} stderr=${r.stderr}`);
    const rep = JSON.parse(readFileSync(out, 'utf8'));
    assert(rep.dataset.syntheticOnly === false && rep.dataset.name === 'loso-fixture' && rep.dataset.version === 'test-1', `数据集元数据异常：${JSON.stringify(rep.dataset)}`);
    assert(rep.dataset.samples === 96 && rep.dataset.subjects === 4 && rep.dataset.classCounts.joy === 12, `计数异常：${JSON.stringify(rep.dataset)}`);
    assert(rep.folds.length === 4 && rep.folds.every((f) => f.trainSamples === 72 && f.testSamples === 24), '折样本数异常');
    for (const f of rep.folds) {
      for (const v of f.internalValSubjects) {
        assert(v !== f.heldOutSubject && subjects.includes(v), `内部验证受试者异常：${f.heldOutSubject} → ${f.internalValSubjects}`);
      }
      assert(f.internalValSubjects.length === 1, `4 名受试者训练集应有 1 名内部验证受试者：${JSON.stringify(f.internalValSubjects)}`);
    }
    assert(rep.aggregate.accuracy >= 0.6, `合成线性可分外部集准确率过低：${rep.aggregate.accuracy}`);
    assert(!rep.warnings.some((w) => /合成数据/.test(w)), '非合成数据不应带合成警告');
    return `4 折、每折 train=72/test=24、内部验证 1 名且不含留出者；microAcc=${rep.aggregate.accuracy} macroBalAcc=${rep.aggregate.macroFoldBalancedAccuracy} ECE=${rep.aggregate.ece}`;
  });

  test('缺 subject / 仅 1 名受试者：退出码 2 且错误可读；--help 退出 0', () => {
    const base = { samples: [{ au: { AU12: 0.9, AU6: 0.8 }, emotion: 'joy', subject: 'S1' }, { au: { AU4: 0.9, AU7: 0.8 }, emotion: 'anger', subject: 'S2' }] };
    const miss = path.join(tmp, 'missing-subject.json');
    writeFileSync(miss, JSON.stringify({ samples: [...base.samples, { au: { AU12: 0.5 }, emotion: 'joy' }] }));
    const r1 = run(LOSO, [miss]);
    assert(r1.status === 2 && /subject/.test(r1.stderr), `缺 subject 退出码=${r1.status} stderr=${r1.stderr}`);
    const one = path.join(tmp, 'one-subject.json');
    const oneSamples = [];
    for (let i = 0; i < 24; i++) oneSamples.push({ au: { AU12: 0.5 + (i % 3) * 0.1 }, emotion: 'joy', subject: 'only' });
    writeFileSync(one, JSON.stringify({ samples: oneSamples }));
    const r2 = run(LOSO, [one]);
    assert(r2.status === 2 && /至少 2 名受试者/.test(r2.stderr), `单受试者退出码=${r2.status} stderr=${r2.stderr}`);
    const help = run(LOSO, ['--help']);
    assert(help.status === 0 && /用法/.test(help.stdout), `--help 异常：${help.status} ${help.stdout}`);
    const noArgs = run(LOSO, []);
    assert(noArgs.status === 2 && /用法/.test(noArgs.stderr), `无参数应退出 2 并打印用法：${noArgs.status} ${noArgs.stderr}`);
    const missing = run(LOSO, [path.join(tmp, 'no-such-file.json')]);
    assert(missing.status === 2 && /无法读取/.test(missing.stderr), `不存在数据集退出码=${missing.status}`);
    return '缺 subject/单受试者/无参数/缺文件均退出 2；--help 退出 0';
  });
} finally {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 情绪模型训练与 LOSO 交叉验证工具回归（ACC-07 / ACC-12 / ACC-18） =====');
let pass = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  → ' + detail}`);
  if (ok) pass += 1;
}
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
